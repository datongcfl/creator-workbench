const { app, BrowserWindow, WebContentsView, dialog, ipcMain, nativeTheme, shell, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { createAiTaskRegistry } = require('./ai-task-registry');
const { AgentEngine } = require('./agent-engine');
const { AuditLog } = require('./audit-log');
const beta = require('./beta-policy');
const { canonicalId, pickFolderForAccount } = require('./account-session');
const { readAccountRepoMeta, saveAccountRepoMeta, commitLegacyRepoMeta } = require('./account-repo-meta');
const {
  readAccountMemory, publicWorkspaceSnapshot, savePatrolPolicy, savePatrolRule, saveRepoGuardrail,
  readMemoryFile, savePartCatalogItem, writeReposIndex, isValidRepoKey, GATE_LEVELS, StorageReadError,
} = require('./account-memory');
const {
  generatePatrolJobs, updateMaintenanceJob, createPartIntegrationJob, createManualWorkOrder,
} = require('./patrol-planner');
const { huntPartsWithMemory } = require('./parts-advisor');
const { readLegacyRepoMeta, previewLegacyRepoMeta, planLegacyRepoMeta, requireTrustedPersonalRepos } = require('./legacy-repo-meta-recovery');
const { withUserPrefs } = require('./local-preferences');
const { recoverStaleLocks } = require('./guarded-json');
const { assertInboxRevision, decodeBridgeResponse, loadDashboardData, validateBridgePayload } = require('./dashboard-data');
const { BRIDGE_BASE, isAccountStoppedMessage, isAccountVerificationMessage, waitForBridgeReady } = require('./bridge-startup');
const { firstRunNotice } = require('./first-run-status');
const { isTrustedRenderer } = require('./ipc-session');
const { isBetaInvokeAllowed, betaSchedulePatch } = require('./beta-ipc');
const { getBuildInfo, checkRepoVersion } = require('./check-repo-version');
const {
  AiTraceStore, redactSensitiveText, toTraceSummary, writeRuntimeDiagnostics,
  emptyPolicy, emptyMemorySummary, TASK_TYPES, TRACE_STATUSES, readRuntimeDiagnostics,
} = require('./ai-trace');
const APP_VERSION = app.getVersion();
const { launchVSCode, isSafeLocalDirectory } = require('./local-launch');
const { isGitHubUrl, isOAuthPopupUrl, isSafeExternalUrl, resolveNavigationAction } = require('./url-policy');
const { readBetaSettings, readBoundMcpAuthorization, saveBoundMcpAuthorization, saveBetaSettings } = require('./beta-settings');
const { effectiveMcpAuthorization } = require('./access-boundary');
const { createDebouncedTask } = require('./debounced-task');
const { createPatrolScheduler } = require('./patrol-scheduler');
const {
  VALID_THEMES,
  isDarkOnlyTheme,
  resolveEffectiveColorMode,
  normalizeLightModeTheme,
} = require('./theme-registry');

const BRIDGE_SESSION_TOKEN = crypto.randomBytes(24).toString('hex');
const GLANCE_DIR = path.resolve(__dirname, '..', 'glance-github');
const RENDERER_INDEX = path.join(__dirname, 'dist-renderer', 'index.html');

let currentOwner = '';
let currentAccountId = null;
let accountVerified = false;
let verificationEpoch = 0;
let accountStopped = false;
let repoMetaReadyAccountId = null;
let legacyRecoveryPreview = null;
let githubHome = 'https://github.com';
const aiTasks = createAiTaskRegistry({ onChange: emitAiActivity });
const partsSearchCache = new Map();
const PARTS_SEARCH_CACHE_TTL_MS = 3 * 60 * 1000;
const PARTS_SEARCH_CACHE_MAX = 30;
let cachedRepos = { accountId: null, byKey: new Map() };
let repoReadVersion = 0;
let runtimeRecentErrors = [];

const TOP_BAR_HEIGHT = 48;
const SPLITTER_WIDTH = 6;

const spawnedChildren = [];
let mainWindow = null;
let githubView = null;
let agentEngine = null;
let patrolScheduler = null;
let backgroundError = null;

const VALID_FONTS = ['sans', 'wenkai', 'serif', 'mono'];
const VALID_SCALES = ['sm', 'md', 'lg'];
const VALID_LAYOUTS = ['card', 'compact'];
const VALID_DENSITIES = ['compact', 'default', 'comfortable'];
const VALID_SURFACES = ['card', 'flat'];
const VALID_SORTS = ['updated', 'stars', 'noted', 'name'];

const DEFAULT_UI_PREFS = {
  themeSlug: 'neutral',
  colorMode: 'dark',
  fontPreset: 'sans',
  fontScale: 'md',
  listLayout: 'card',
  density: 'default',
  surfaceStyle: 'card',
  sortBy: 'updated',
  overviewCols: 3,
};

let prefsReadError = null;
let quitting = false;
let prefs = {
  mode: 'split',
  splitWidth: 460,
  ...DEFAULT_UI_PREFS,
};

const betaSmokeRequested = process.argv.includes('--beta-smoke');
const suppliedSmokeDir = betaSmokeRequested ? process.env.WORKBENCH_BETA_SMOKE_DIR : undefined;
const betaSmokeDir = suppliedSmokeDir && path.isAbsolute(suppliedSmokeDir) &&
  path.basename(suppliedSmokeDir).startsWith('workbench-beta-smoke-') && fs.existsSync(path.join(suppliedSmokeDir, 'fixture-state'))
  ? suppliedSmokeDir : null;
if (betaSmokeDir) {
  app.setPath('userData', betaSmokeDir);
  app.setPath('sessionData', betaSmokeDir);
}
let isSmokeMode = false;
let githubLoading = false;
let rightHost = 'github';

function getPrefsPath() {
  return path.join(app.getPath('userData'), 'workbench-prefs.json');
}


function loadPrefs() {
  try {
    const parsed = withUserPrefs(getPrefsPath());
    prefsReadError = null;
    if (parsed && ['overview', 'split', 'github'].includes(parsed.mode)) {
      prefs.mode = parsed.mode;
    }
    if (parsed && typeof parsed.splitWidth === 'number' && Number.isFinite(parsed.splitWidth)) {
      prefs.splitWidth = parsed.splitWidth;
    }
    if (parsed && VALID_THEMES.includes(parsed.themeSlug)) {
      prefs.themeSlug = parsed.themeSlug;
    }
    if (parsed && ['dark', 'light'].includes(parsed.colorMode)) {
      prefs.colorMode = parsed.colorMode;
    }
    if (parsed && VALID_FONTS.includes(parsed.fontPreset)) {
      prefs.fontPreset = parsed.fontPreset;
    }
    if (parsed && VALID_SCALES.includes(parsed.fontScale)) {
      prefs.fontScale = parsed.fontScale;
    }
    if (parsed && VALID_LAYOUTS.includes(parsed.listLayout)) {
      prefs.listLayout = parsed.listLayout;
    }
    if (parsed && VALID_DENSITIES.includes(parsed.density)) {
      prefs.density = parsed.density;
    }
    if (parsed && VALID_SURFACES.includes(parsed.surfaceStyle)) {
      prefs.surfaceStyle = parsed.surfaceStyle;
    }
    if (parsed && VALID_SORTS.includes(parsed.sortBy)) {
      prefs.sortBy = parsed.sortBy;
    }
    if (parsed && (parsed.overviewCols === 2 || parsed.overviewCols === 3)) {
      prefs.overviewCols = parsed.overviewCols;
    }
  } catch (err) {
    prefsReadError = err.message;
  }
}

function savePrefs() {
  if (isSmokeMode) return;
  try {
    withUserPrefs(getPrefsPath(), prefs);
    prefsReadError = null;
  } catch {
    prefsReadError = '界面设置保存失败，原文件未改动；请检查本地数据目录权限或磁盘空间。';
  }
}

const savePrefsSoon = createDebouncedTask(savePrefs, 250);

function getEffectiveColorMode() {
  return resolveEffectiveColorMode(prefs.themeSlug, prefs.colorMode);
}

function applyColorMode() {
  const effective = getEffectiveColorMode();
  nativeTheme.themeSource = effective;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(effective === 'dark' ? '#111113' : '#ffffff');
  }
  if (githubView && !githubView.webContents.isDestroyed()) {
    githubView.setBackgroundColor(effective === 'dark' ? '#0d1117' : '#ffffff');
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureBridgeService() {
  // Never send a session token to an unknown process on the fixed port.
  const bridgeScript = path.join(GLANCE_DIR, 'github-bridge.mjs');
  if (!fs.existsSync(bridgeScript) || !fs.existsSync(RENDERER_INDEX)) {
    throw new Error('工作台文件不完整。请重新解压完整的 Beta 包；从源码运行时请先按 README 安装依赖并构建前端。');
  }
  const child = spawn(/node(\.exe)?$/i.test(path.basename(process.execPath)) ? process.execPath : 'node', [bridgeScript, ...(betaSmokeDir ? ['--beta-smoke'] : [])], {
    cwd: GLANCE_DIR,
    env: { ...process.env, WORKBENCH_USER_DATA: app.getPath('userData'), WORKBENCH_SESSION_TOKEN: BRIDGE_SESSION_TOKEN },
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let bridgeStderrTail = '';
  const onBridgeStderr = (chunk) => {
    bridgeStderrTail = (bridgeStderrTail + String(chunk)).slice(-1024);
  };
  if (child.stderr) {
    child.stderr.on('data', onBridgeStderr);
    child.stderr.on('error', () => {});
  }
  spawnedChildren.push(child);
  child.on('error', () => {}); // Startup listener reports errors; absorb late errors during cleanup.
  let bridgeReady = false;
  let stopQueued = false;
  let verificationQueued = null;
  child.on('message', (message) => {
    if (isAccountStoppedMessage(message, BRIDGE_SESSION_TOKEN)) {
      if (bridgeReady) stopForAccountChange();
      else stopQueued = true;
    } else if (isAccountVerificationMessage(message, BRIDGE_SESSION_TOKEN)) {
      if (bridgeReady) applyAccountVerification(message);
      else verificationQueued = message;
    }
  });
  try {
    await waitForBridgeReady(child, BRIDGE_SESSION_TOKEN);
  } catch (err) {
    if (bridgeStderrTail && err && typeof err === 'object') err.bridgeStderrTail = bridgeStderrTail;
    throw err;
  }
  bridgeReady = true;
  if (child.stderr) {
    child.stderr.removeListener('data', onBridgeStderr);
    child.stderr.resume();
  }
  if (stopQueued) stopForAccountChange();
  else if (verificationQueued) applyAccountVerification(verificationQueued);
  child.once('exit', () => {
    if (!quitting) {
      if (betaSmokeDir) { console.error('BETA_SMOKE_FAILED: synthetic bridge exited'); app.exit(1); }
      else {
        dialog.showErrorBox('只读 Beta 桥接服务已退出', '为避免连接未知服务，工作台将退出。请重启工作台。');
        app.quit();
      }
    }
  });
}

function updateBridgeOwner(owner) {
  if (accountStopped) return;
  if (typeof owner === 'string' && /^[A-Za-z0-9-]+$/.test(owner) && currentOwner !== owner) {
    currentOwner = owner;
    githubHome = `https://github.com/${owner}`;
    refreshRuntimeDiagnostics();
    pushState();
  }
}

function applyAccountVerification({ verified, accountId, owner }) {
  if (accountStopped || quitting) return;
  verificationEpoch++;
  if (verified && currentAccountId && currentAccountId !== accountId) {
    stopForAccountChange();
    return;
  }
  if (verified && currentAccountId !== accountId) {
    currentAccountId = accountId;
    partsSearchCache.clear();
    if (cachedRepos.accountId !== accountId) cachedRepos = { accountId: null, byKey: new Map() };
  }
  const changed = accountVerified !== verified || (verified && currentOwner !== owner);
  accountVerified = verified;
  if (verified && currentOwner !== owner) updateBridgeOwner(owner);
  else if (changed) {
    refreshRuntimeDiagnostics();
    pushState();
  }
}

function stopForAccountChange() {
  if (accountStopped) return;
  accountStopped = true;
  accountVerified = false;
  repoMetaReadyAccountId = null;
  legacyRecoveryPreview = null;
  currentOwner = '';
  currentAccountId = null;
  partsSearchCache.clear();
  cachedRepos = { accountId: null, byKey: new Map() };
  githubHome = 'https://github.com';
  runtimeRecentErrors = [];
  abortAllAiRuns();
  patrolScheduler?.stop();
  refreshRuntimeDiagnostics();
  pushState();
}

function providerKindOf(provider) {
  return provider && provider.kind === 'cli' ? 'cli' : (provider ? 'api' : null);
}

function providerTargetOf(provider) {
  if (!provider) return '';
  if (provider.kind === 'cli') {
    const args = Array.isArray(provider.args) ? provider.args : [];
    return [provider.command || '', ...args].join(' ').trim();
  }
  return [provider.baseUrl || '', provider.model || ''].filter(Boolean).join(' / ');
}

function addRecentRuntimeError(source, message) {
  const entry = {
    at: new Date().toISOString(),
    source: redactSensitiveText(source || 'runtime', 80),
    message: redactSensitiveText(message || '未知错误', 500),
  };
  runtimeRecentErrors = [...runtimeRecentErrors, entry].slice(-20);
}

function buildRuntimeDiagnostics(overrides = {}) {
  const userDataDir = app.getPath('userData');
  const stopped = Boolean(accountStopped);
  const accountId = stopped || !accountVerified ? null : currentAccountId;
  const bound = Boolean(accountId && !stopped);
  let models = {
    activeId: null,
    activeName: null,
    activeKind: null,
    callsToday: 0,
    dailyLimit: 0,
    lastPatrolAt: null,
    readError: null,
    providers: [],
  };
  const errors = [...runtimeRecentErrors];
  try {
    const pub = agentEngine.getPublicModelConfig();
    const active = pub.providers.find((p) => p.id === pub.activeId) || null;
    models = {
      activeId: pub.activeId || null,
      activeName: active?.name || null,
      activeKind: active?.kind || null,
      callsToday: Number.isSafeInteger(pub.callsToday) && pub.callsToday >= 0 ? pub.callsToday : 0,
      dailyLimit: Number.isSafeInteger(pub.dailyLimit) && pub.dailyLimit >= 0 ? pub.dailyLimit : 0,
      lastPatrolAt: pub.lastPatrolAt || null,
      readError: pub.readError ? redactSensitiveText(pub.readError, 1000) : null,
      providers: (pub.providers || []).slice(0, 50).map((p) => ({
        id: redactSensitiveText(p.id, 128),
        name: redactSensitiveText(p.name || '', 160),
        kind: p.kind === 'cli' ? 'cli' : 'api',
        preset: redactSensitiveText(p.preset || '', 80),
        model: redactSensitiveText(p.model || '', 160),
        command: redactSensitiveText(p.command || '', 200),
        target: redactSensitiveText(
          p.kind === 'cli'
            ? [p.command || '', ...(Array.isArray(p.args) ? p.args : [])].join(' ').trim()
            : [p.baseUrl || '', p.model || ''].filter(Boolean).join(' / '),
          300,
        ),
        hasKey: Boolean(p.hasKey),
      })),
    };
  } catch (err) {
    models.readError = redactSensitiveText(err?.message || '模型配置读取失败', 1000);
  }

  let memorySummary = emptyMemorySummary();
  if (bound) {
    try {
      const memory = readAccountMemory(userDataDir, accountId);
      const policies = memory.policies?.byRepo || {};
      const jobs = memory.jobs?.jobs || [];
      const rules = memory.rules?.rules || [];
      const guardrails = memory.guardrails || { global: [], byRepo: {} };
      const nowMs = Date.now();
      let guardrailCount = 0;
      for (const entry of guardrails.global || []) if (entry?.active) guardrailCount += 1;
      for (const list of Object.values(guardrails.byRepo || {})) {
        for (const entry of Array.isArray(list) ? list : []) if (entry?.active) guardrailCount += 1;
      }
      const activeRuleCount = rules.filter((rule) => {
        if (!rule || rule.action !== 'snooze') return Boolean(rule);
        const until = Date.parse(rule.until);
        return !Number.isFinite(until) || until > nowMs;
      }).length;
      const baselineCapturedAt = typeof memory.baseline?.capturedAt === 'string' &&
        !Number.isNaN(Date.parse(memory.baseline.capturedAt))
        ? memory.baseline.capturedAt
        : null;
      memorySummary = {
        managedRepoCount: Object.values(policies).filter((p) => p && p.enabled).length,
        activeJobCount: jobs.filter((job) => job && (job.status === 'ready' || job.status === 'dispatched')).length,
        guardrailCount,
        activeRuleCount,
        partsCatalogCount: Array.isArray(memory.parts?.items) ? memory.parts.items.length : 0,
        baselineCapturedAt,
      };
    } catch (err) {
      errors.push({
        at: new Date().toISOString(),
        source: 'memorySummary',
        message: redactSensitiveText(err?.message || '账号记忆摘要读取失败', 500),
      });
    }
  }

  let mcpLocalActionsEnabled = false;
  try {
    mcpLocalActionsEnabled = readBoundMcpAuthorization(userDataDir, accountId);
  } catch (err) {
    errors.push({
      at: new Date().toISOString(),
      source: 'betaSettings',
      message: redactSensitiveText(err?.message || '本地巡检设置读取失败', 500),
    });
  }

  return {
    appVersion: APP_VERSION,
    appPid: process.pid,
    appRunning: overrides.appRunning !== undefined ? overrides.appRunning : !quitting,
    policy: { ...emptyPolicy(), ...beta },
    mcpLocalActionsEnabled: stopped ? false : mcpLocalActionsEnabled,
    account: stopped
      ? { bound: false, accountId: null, owner: '', stopped: true }
      : { bound, accountId: accountId || null, owner: bound ? currentOwner : '', stopped: false },
    models,
    memorySummary: stopped ? emptyMemorySummary() : memorySummary,
    recentErrors: errors.slice(-20),
  };
}

function refreshRuntimeDiagnostics(overrides = {}) {
  try {
    const diagnostics = buildRuntimeDiagnostics(overrides);
    if (accountStopped) {
      diagnostics.account = { bound: false, accountId: null, owner: '', stopped: true };
      diagnostics.memorySummary = emptyMemorySummary();
    }
    writeRuntimeDiagnostics(app.getPath('userData'), diagnostics);
  } catch (err) {
    console.error('运行态诊断快照写入失败:', err?.message || err);
  }
}

function emitAiActivity(payload) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('workbench:ai-activity', payload);
  }
}

function beginAiRun({ taskType, taskLabel, initialStepLabel = taskLabel, provider = null, accountId = null, repoKey = null, repoName = '' }) {
  return aiTasks.start({
    taskType,
    taskLabel,
    stepLabel: initialStepLabel,
    providerId: provider?.id || null,
    providerName: provider?.name || null,
    providerKind: providerKindOf(provider),
    accountId: accountId || null,
    repoKey: repoKey || null,
    repoName: repoName || '',
  });
}

function updateAiRunStep(runId, stepLabel) {
  aiTasks.step(runId, redactSensitiveText(stepLabel || '', 160));
}

function finishAiRun(runId, latestTrace = null) {
  const trace = (!accountStopped && !quitting && latestTrace) ? toTraceSummary(latestTrace) : null;
  aiTasks.finish(runId, trace);
}

function abortAllAiRuns() {
  aiTasks.clear();
}

function runTrackedAiTask(options, task) {
  const {
    taskType,
    taskLabel,
    initialStepLabel,
    provider = null,
    accountId = null,
    repoKey = null,
    repoName = '',
    scanBatchId = null,
    scanCheckedAt = null,
    fallbackCode = 'AI_TASK_FAILED',
    fallbackError = 'AI 任务失败',
    trace = true,
    resolveLatestTrace = null,
    onError = null,
  } = options;
  const traceRec = trace ? makeTraceRecorder({ taskType, taskLabel, provider, accountId, repoKey, repoName, scanBatchId, scanCheckedAt }) : null;
  const run = beginAiRun({ taskType, taskLabel, initialStepLabel, provider, accountId, repoKey, repoName });
  const startedAt = new Date().toISOString();
  const accountStopError = (err) => Boolean(accountStopped || err?.code === 'GH_ACCOUNT_CHANGED');
  const userCancelError = (err) => run.controller.signal.aborted || err?.code === 'AI_RUN_CANCELLED';
  const cancelled = () => Object.assign(new Error('已中止本轮调用'), { code: 'AI_RUN_CANCELLED' });
  const resolveTrace = async (result, err) => {
    if (typeof resolveLatestTrace === 'function') {
      try {
        return await resolveLatestTrace(result, err);
      } catch {
        return traceRec ? traceRec.getLatest() : null;
      }
    }
    return traceRec ? traceRec.getLatest() : null;
  };
  const finish = (latest = null) => {
    finishAiRun(run.id, latest);
    refreshRuntimeDiagnostics();
  };
  return (async () => {
    try {
      const result = await task({
        run,
        signal: run.controller.signal,
        isCancelled: () => Boolean(accountStopped || quitting),
        updateStep: (label) => updateAiRunStep(run.id, label),
        traceRec,
        record: traceRec ? traceRec.record : null,
      });
      if (accountStopped || quitting) throw accountChangedError();
      if (userCancelError()) throw cancelled();
      finish(await resolveTrace(result, null));
      return result;
    } catch (err) {
      if (typeof onError === 'function') {
        try { onError(err); } catch { /* ignore */ }
      }
      if (traceRec && !traceRec.getLatest()) {
        try {
          await traceRec.record({
            taskType,
            taskLabel,
            status: accountStopError(err) || userCancelError(err) ? 'aborted' : 'error',
            startedAt,
            finishedAt: new Date().toISOString(),
            durationMs: 0,
            error: redactSensitiveText(err?.message || fallbackError, 1000),
          });
        } catch { /* ignore */ }
      }
      finish(await resolveTrace(undefined, err));
      if (accountStopError(err)) {
        stopForAccountChange();
        throw toSerializableIpcError(accountChangedError(), fallbackCode);
      }
      throw toSerializableIpcError(userCancelError(err) ? cancelled() : err, fallbackCode);
    }
  })();
}

function refreshReposIndex(accountId, repos) {
  if (!accountId || accountStopped || quitting) return;
  try {
    writeReposIndex(app.getPath('userData'), accountId, repos);
  } catch (err) {
    addRecentRuntimeError('reposIndex', err?.message || '仓库索引写入失败');
  }
}

function cacheAccountRepos(accountId, repos) {
  if (!accountId || !Array.isArray(repos)) return;
  const byKey = new Map();
  for (const repo of repos) {
    if (!repo || typeof repo !== 'object') continue;
    const id = repo.id;
    const idOk = (Number.isSafeInteger(id) && id > 0) || (typeof id === 'string' && /^[1-9][0-9]*$/.test(id));
    if (!idOk) continue;
    byKey.set(`repo:${id}`, repo);
  }
  cachedRepos = { accountId, byKey };
}

function getCachedAccountRepo(accountId, repoKey) {
  if (!accountId || !repoKey || cachedRepos.accountId !== accountId) return null;
  return cachedRepos.byKey.get(repoKey) || null;
}

function publishRepoProjection(accountId, payload, version) {
  if (!accountVerified || accountId !== currentAccountId || accountStopped || quitting ||
      version !== repoReadVersion || !payload || payload.stale || payload.partial || payload.truncated) return;
  cacheAccountRepos(accountId, payload.items);
  refreshReposIndex(accountId, payload.items);
}

function partsSearchCacheKey(accountId, query, searchTerms, language, repoKey) {
  if (!accountId) return null;
  return JSON.stringify([accountId, repoKey, query, searchTerms, language]);
}

function getCachedPartsSearch(key) {
  if (!key) return null;
  const hit = partsSearchCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at >= PARTS_SEARCH_CACHE_TTL_MS) {
    partsSearchCache.delete(key);
    return null;
  }
  partsSearchCache.delete(key);
  partsSearchCache.set(key, hit);
  return hit.data;
}

function setCachedPartsSearch(key, data) {
  if (!key) return;
  if (partsSearchCache.size >= PARTS_SEARCH_CACHE_MAX) {
    const oldestKey = partsSearchCache.keys().next().value;
    if (oldestKey !== undefined) partsSearchCache.delete(oldestKey);
  }
  partsSearchCache.set(key, { at: Date.now(), data });
}

function makeTraceRecorder(defaults) {
  let latest = null;
  const record = async (payload = {}) => {
    const provider = payload.provider || defaults.provider || null;
    const nowIso = new Date().toISOString();
    const entry = {
      taskType: payload.taskType || defaults.taskType,
      scanBatchId: payload.scanBatchId || defaults.scanBatchId,
      scanCheckedAt: payload.scanCheckedAt || defaults.scanCheckedAt,
      taskLabel: payload.taskLabel || defaults.taskLabel,
      accountId: payload.accountId !== undefined ? payload.accountId : defaults.accountId,
      repoKey: payload.repoKey !== undefined ? payload.repoKey : (defaults.repoKey ?? null),
      repoName: payload.repoName !== undefined ? payload.repoName : (defaults.repoName ?? ''),
      providerId: payload.providerId !== undefined ? payload.providerId : (provider?.id ?? defaults.providerId ?? null),
      providerName: payload.providerName !== undefined ? payload.providerName : (provider?.name ?? defaults.providerName ?? null),
      providerKind: payload.providerKind !== undefined ? payload.providerKind : (provider ? providerKindOf(provider) : (defaults.providerKind ?? null)),
      providerTarget: payload.providerTarget !== undefined ? payload.providerTarget : (provider ? providerTargetOf(provider) : (defaults.providerTarget ?? '')),
      status: payload.status || 'ok',
      startedAt: payload.startedAt || nowIso,
      finishedAt: payload.finishedAt || nowIso,
      durationMs: Number.isFinite(Number(payload.durationMs)) ? Number(payload.durationMs) : 0,
      systemPromptPreview: payload.systemPromptPreview || '',
      inputSummary: payload.inputSummary || '',
      rawOutput: payload.rawOutput || '',
      stderrPreview: payload.stderrPreview || '',
      parsedSummary: payload.parsedSummary || '',
      error: payload.error ?? null,
    };
    const summary = AiTraceStore.appendTrace(app.getPath('userData'), entry);
    latest = summary;
    if (entry.status !== 'ok') {
      addRecentRuntimeError(entry.taskType, entry.error || `AI 任务已降级：${entry.taskLabel}`);
    }
    refreshRuntimeDiagnostics();
    return summary;
  };
  return { record, getLatest: () => latest };
}

function resolveAiProvider(providerId) {
  if (providerId == null || providerId === '') return agentEngine.getActiveProvider();
  if (typeof providerId !== 'string' || !providerId.trim() || providerId.trim().length > 128) {
    throw new Error('指定的 AI 引擎无效');
  }
  const provider = agentEngine.getProviderById(providerId.trim());
  if (!provider) throw new Error('指定的 AI 引擎不存在，请刷新接入列表后重试');
  return provider;
}
function stoppedReply() {
  return { ok: false, status: 409, json: { code: 'GH_ACCOUNT_CHANGED' } };
}
const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));
function toSerializableIpcError(error, fallbackCode = 'MEMORY_OPERATION_FAILED') {
  const raw = String(error?.message || '本地操作失败');
  if (/^[A-Z][A-Z0-9_]*\|/.test(raw)) {
    const wrapped = new Error(raw);
    wrapped.code = raw.slice(0, raw.indexOf('|'));
    return wrapped;
  }
  const code = error?.code === 'CONFIG_READ_FAILED' || error instanceof StorageReadError
    ? 'CONFIG_READ_FAILED'
    : error?.code === 'UNSAFE_LOCAL_PATH'
      ? 'UNSAFE_LOCAL_PATH'
      : ['STORAGE_BUSY', 'STORAGE_COMMITTED_LOCK_ERROR', 'STORAGE_LOCK_ERROR', 'STORAGE_WRITE_UNCERTAIN',
        'AI_RUN_CANCELLED', 'AI_QUOTA_EXHAUSTED', 'PART_NOTE_CONFLICT', 'PART_CATALOG_CONFLICT'].includes(error?.code)
        ? error.code
        : fallbackCode;
  const wrapped = new Error(`${code}|${raw}`);
  wrapped.code = code;
  return wrapped;
}
async function bridgeJsonRaw(pathname, method = 'GET', body = undefined, { signal = AbortSignal.timeout(12000) } = {}) {
  if (accountStopped) return stoppedReply();
  const headers = { 'X-Workbench-Session-Token': BRIDGE_SESSION_TOKEN };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BRIDGE_BASE}${pathname}`, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
    signal, redirect: 'error',
  });
  const decoded = await decodeBridgeResponse(res, signal);
  if (decoded.json?.code === 'GH_ACCOUNT_CHANGED') stopForAccountChange();
  return accountStopped ? stoppedReply() : decoded;
}
async function bridgeJson(pathname, method = 'GET', body = undefined, options = {}) {
  const { ok, status, json } = await bridgeJsonRaw(pathname, method, body, options);
  if (!ok) throw new Error(status === 403 ? '该操作在当前只读会话中不可用' : firstRunNotice(json?.code).title);
  return json;
}
const taskReadOpts = (signal) => signal
  ? { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) } : undefined;
function admittedAccountId() {
  if (accountStopped || quitting) throw new Error(`GH_ACCOUNT_CHANGED|${firstRunNotice('GH_ACCOUNT_CHANGED').title}`);
  if (!accountVerified || !currentAccountId) throw new Error('正在确认 GitHub CLI 账号，请重试同步');
  return currentAccountId;
}
async function confirmTaskAccount(accountId, signal) {
  signal.throwIfAborted();
  if (await checkedAccountId(signal) !== accountId) {
    throw new Error(`GH_ACCOUNT_CHANGED|${firstRunNotice('GH_ACCOUNT_CHANGED').title}`);
  }
  signal.throwIfAborted();
}
async function checkedAccountId(signal) {
  const epoch = verificationEpoch;
  try {
    const session = await bridgeJson('/api/whoami', 'GET', undefined, taskReadOpts(signal));
    const id = canonicalId(session?.accountId);
    const owner = typeof session?.owner === 'string' && /^[A-Za-z0-9-]+$/.test(session.owner) ? session.owner : null;
    if (accountStopped || !id || !owner) throw new Error('GitHub CLI 账号未能核验，暂不可访问仓库备注与本地路径');
    if (currentAccountId && currentAccountId !== id) {
      stopForAccountChange();
      throw new Error('GH_ACCOUNT_CHANGED|GitHub CLI 账号已变更，已停止同步');
    }
    // Do not let a delayed HTTP reply override a newer bridge verification result.
    if (epoch === verificationEpoch) applyAccountVerification({ verified: true, accountId: id, owner });
    if (!accountVerified) throw new Error('正在确认 GitHub CLI 账号，请重试同步');
    return id;
  } catch (error) {
    if (!signal?.aborted && epoch === verificationEpoch) applyAccountVerification({ verified: false });
    throw error;
  }
}

async function readLegacyRecoveryInputs() {
  const scope = await bridgeJson('/api/recovery-owned-repos');
  const accountId = canonicalId(scope?.accountId);
  if (accountStopped || !accountId || typeof scope?.owner !== 'string' || !/^[A-Za-z0-9-]+$/.test(scope.owner) ||
      scope.truncated !== false || !Array.isArray(scope.items)) {
    throw new Error('无法确认完整的个人仓库列表，未读取或恢复旧备注。请稍后重试预览。');
  }
  requireTrustedPersonalRepos(scope.items);
  const dir = app.getPath('userData');
  return { dir, accountId, owner: scope.owner, repos: scope.items, legacy: readLegacyRepoMeta(dir),
    current: readAccountRepoMeta(dir, accountId) };
}

function clampSplitWidth(requested, contentWidth) {
  const maxW = Math.max(380, Math.min(680, Math.floor(contentWidth * 0.52)));
  return Math.max(380, Math.min(maxW, Math.round(requested)));
}

function layoutViews() {
  if (!mainWindow || mainWindow.isDestroyed() || !githubView) return;
  const [w, h] = mainWindow.getContentSize();
  const bodyH = Math.max(0, h - TOP_BAR_HEIGHT);

  if (prefs.mode === 'overview') {
    githubView.setVisible(false);
  } else if (prefs.mode === 'github') {
    rightHost = 'github';
    githubView.setVisible(true);
    githubView.setBounds({ x: 0, y: TOP_BAR_HEIGHT, width: w, height: bodyH });
  } else if (rightHost === 'panel') {
    githubView.setVisible(false);
  } else {
    const sw = clampSplitWidth(prefs.splitWidth, w);
    prefs.splitWidth = sw;
    githubView.setVisible(true);
    const rightX = sw + SPLITTER_WIDTH;
    githubView.setBounds({
      x: rightX,
      y: TOP_BAR_HEIGHT,
      width: Math.max(0, w - rightX),
      height: bodyH,
    });
  }
}

let accessEpoch = 0;
function pushState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = githubView && !githubView.webContents.isDestroyed() ? githubView.webContents : null;
  const navHist = wc ? wc.navigationHistory : null;
  mainWindow.webContents.send('workbench:state', {
    backgroundError,
    mode: prefs.mode,
    splitWidth: prefs.splitWidth,
    themeSlug: prefs.themeSlug,
    colorMode: prefs.colorMode,
    fontPreset: prefs.fontPreset,
    fontScale: prefs.fontScale,
    listLayout: prefs.listLayout,
    density: prefs.density,
    surfaceStyle: prefs.surfaceStyle,
    sortBy: prefs.sortBy,
    overviewCols: prefs.overviewCols,
    owner: currentOwner,
    accountId: accountStopped || !accountVerified ? null : currentAccountId,
    accessEpoch,
    accountNotice: accountStopped ? firstRunNotice('GH_ACCOUNT_CHANGED') : null,
    prefsReadError,
    githubHome,
    rightHost,
    // Do not keep the old CLI-directed repository path/title in desktop state after a stop.
    // The independently signed-in GitHub web view and its navigation are not reset.
    url: !accountStopped && wc ? wc.getURL() || githubHome : githubHome,
    title: !accountStopped && wc ? wc.getTitle() : '',
    canGoBack: navHist ? navHist.canGoBack() : false,
    canGoForward: navHist ? navHist.canGoForward() : false,
    loading: githubLoading,
  });
}

function openInGitHub(url) {
  if (!githubView || githubView.webContents.isDestroyed()) return;
  rightHost = 'github';
  if (prefs.mode === 'overview') {
    prefs.mode = 'split';
    savePrefs();
  }
  layoutViews();
  githubView.webContents.loadURL(url);
  pushState();
}

function attachShortcuts(wc) {
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.control && !input.shift && !input.alt) {
      if (input.key === '1') {
        event.preventDefault();
        prefs.mode = 'overview';
        savePrefs();
        layoutViews();
        pushState();
      } else if (input.key === '2') {
        event.preventDefault();
        prefs.mode = 'split';
        savePrefs();
        layoutViews();
        pushState();
      } else if (input.key === '3') {
        event.preventDefault();
        prefs.mode = 'github';
        savePrefs();
        layoutViews();
        pushState();
      } else if (input.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (prefs.mode === 'github') {
          prefs.mode = 'split';
          savePrefs();
          layoutViews();
          pushState();
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.focus();
          mainWindow.webContents.send('workbench:focus-search');
        }
      } else if (input.key === ',') {
        event.preventDefault();
        if (prefs.mode === 'github') {
          prefs.mode = 'split';
          savePrefs();
          layoutViews();
          pushState();
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.focus();
          mainWindow.webContents.send('workbench:toggle-appearance');
        }
      }
    } else if (input.alt && !input.control && !input.shift) {
      if (input.key === 'ArrowLeft' && githubView && githubView.webContents.navigationHistory.canGoBack()) {
        event.preventDefault();
        githubView.webContents.navigationHistory.goBack();
      } else if (input.key === 'ArrowRight' && githubView && githubView.webContents.navigationHistory.canGoForward()) {
        event.preventDefault();
        githubView.webContents.navigationHistory.goForward();
      }
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#111113',
    autoHideMenuBar: true,
    title: 'GitHub 工作台',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  if (betaSmokeDir) mainWindow.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
  mainWindow.loadFile(RENDERER_INDEX);

  githubView = new WebContentsView({
    webPreferences: {
      partition: 'persist:github',
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (betaSmokeDir) githubView.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
  githubView.setBackgroundColor('#0d1117');

  const guardGithubNav = (event, url, _isInPlace, isMainFrame = true) => {
    const action = resolveNavigationAction(url, isMainFrame);
    if (!action.preventDefault) return;
    event.preventDefault();
    if (action.openExternal) void shell.openExternal(url).catch(() => {});
  };
  githubView.webContents.on('will-navigate', guardGithubNav);
  githubView.webContents.on('will-redirect', guardGithubNav);
  githubView.webContents.session.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write');
  });

  const rawUa = githubView.webContents.getUserAgent();
  const cleanUa = rawUa
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(/\sglance-github-workbench\/[^\s]+/g, '');
  githubView.webContents.setUserAgent(cleanUa);

  githubView.webContents.setWindowOpenHandler(({ url }) => {
    if (isOAuthPopupUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        },
      };
    }
    if (isGitHubUrl(url)) {
      githubView.webContents.loadURL(url);
      return { action: 'deny' };
    }
    if (isSafeExternalUrl(url)) void shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  githubView.webContents.on('did-start-loading', () => {
    githubLoading = true;
    pushState();
  });
  githubView.webContents.on('did-stop-loading', () => {
    githubLoading = false;
    pushState();
  });
  githubView.webContents.on('did-navigate', pushState);
  githubView.webContents.on('did-navigate-in-page', pushState);
  githubView.webContents.on('page-title-updated', pushState);

  mainWindow.contentView.addChildView(githubView);

  attachShortcuts(mainWindow.webContents);
  attachShortcuts(githubView.webContents);

  mainWindow.on('focus', () => {
    if (!betaSmokeDir && currentOwner && !accountStopped) void checkedAccountId().catch(() => {});
  });
  mainWindow.on('resize', () => {
    layoutViews();
    pushState();
  });
  mainWindow.on('maximize', () => {
    layoutViews();
    pushState();
  });
  mainWindow.on('unmaximize', () => {
    layoutViews();
    pushState();
  });

  layoutViews();
  githubView.webContents.loadURL(betaSmokeDir ? 'about:blank' : githubHome);
  pushState();
}

function registerIpc() {
  const trusted = (event) => isTrustedRenderer(event, mainWindow, RENDERER_INDEX);
  const requireAccountRepo = async (repoKey, signal) => {
    signal?.throwIfAborted();
    if (!isValidRepoKey(repoKey)) throw new Error('目标仓库 ID 无效');
    const accountId = currentAccountId || await checkedAccountId();
    const cached = getCachedAccountRepo(accountId, repoKey);
    if (cached) return cached;
    const version = ++repoReadVersion;
    const reposPayload = validateBridgePayload('repos', await bridgeJson('/api/repos?scope=all', 'GET', undefined, taskReadOpts(signal)));
    signal?.throwIfAborted();
    if (accountStopped || quitting) throw new Error(`GH_ACCOUNT_CHANGED|${firstRunNotice('GH_ACCOUNT_CHANGED').title}`);
    publishRepoProjection(accountId, reposPayload, version);
    const repo = reposPayload.items.find((item) => `repo:${item.id}` === repoKey);
    if (!repo) throw new Error('目标仓库不属于当前账号');
    return repo;
  };
  const accountChangedError = () => new Error(`GH_ACCOUNT_CHANGED|${firstRunNotice('GH_ACCOUNT_CHANGED').title}`);
  const on = (channel, callback) => ipcMain.on(channel, (event, ...args) => {
    if (trusted(event)) callback(event, ...args);
  });
  const handle = (channel, callback) => ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('仅可信桌面会话可访问本地工作台');
    if (!isBetaInvokeAllowed(channel)) throw new Error('当前只读 Beta 未启用该本地能力');
    return callback(event, ...args);
  });
  on('workbench:set-mode', (_ev, mode) => {
    if (!['overview', 'split', 'github'].includes(mode)) return;
    prefs.mode = mode;
    if (mode === 'github') rightHost = 'github';
    savePrefs();
    layoutViews();
    pushState();
  });

  on('workbench:set-right-host', (_ev, host) => {
    if (!['github', 'panel'].includes(host)) return;
    if (rightHost === host) return;
    rightHost = host;
    layoutViews();
    pushState();
  });

  on('workbench:set-split-width', (_ev, width) => {
    if (typeof width !== 'number' || !Number.isFinite(width) || !mainWindow) return;
    const [w] = mainWindow.getContentSize();
    prefs.splitWidth = clampSplitWidth(width, w);
    savePrefsSoon.schedule();
    layoutViews();
    pushState();
  });

  on('workbench:set-theme', (_ev, slug) => {
    if (!VALID_THEMES.includes(slug)) return;
    prefs.themeSlug = slug;
    savePrefs();
    applyColorMode();
    pushState();
  });

  on('workbench:set-color-mode', (_ev, mode) => {
    if (!['dark', 'light'].includes(mode)) return;
    prefs.colorMode = mode;
    if (mode === 'light') {
      prefs.themeSlug = normalizeLightModeTheme(prefs.themeSlug);
    }
    savePrefs();
    applyColorMode();
    pushState();
  });

  on('workbench:update-prefs', (_ev, patch) => {
    if (!patch || typeof patch !== 'object') return;
    if (VALID_THEMES.includes(patch.themeSlug)) prefs.themeSlug = patch.themeSlug;
    if (['dark', 'light'].includes(patch.colorMode)) prefs.colorMode = patch.colorMode;
    if (patch.colorMode === 'light' && isDarkOnlyTheme(prefs.themeSlug)) {
      prefs.themeSlug = normalizeLightModeTheme(prefs.themeSlug);
    }
    if (VALID_FONTS.includes(patch.fontPreset)) prefs.fontPreset = patch.fontPreset;
    if (VALID_SCALES.includes(patch.fontScale)) prefs.fontScale = patch.fontScale;
    if (VALID_LAYOUTS.includes(patch.listLayout)) prefs.listLayout = patch.listLayout;
    if (VALID_DENSITIES.includes(patch.density)) prefs.density = patch.density;
    if (VALID_SURFACES.includes(patch.surfaceStyle)) prefs.surfaceStyle = patch.surfaceStyle;
    if (VALID_SORTS.includes(patch.sortBy)) prefs.sortBy = patch.sortBy;
    if (patch.overviewCols === 2 || patch.overviewCols === 3) prefs.overviewCols = patch.overviewCols;
    savePrefs();
    applyColorMode();
    pushState();
  });

  on('workbench:reset-ui-prefs', () => {
    Object.assign(prefs, DEFAULT_UI_PREFS);
    savePrefs();
    applyColorMode();
    pushState();
  });

  on('workbench:nav-back', () => {
    if (githubView && githubView.webContents.navigationHistory.canGoBack()) {
      githubView.webContents.navigationHistory.goBack();
    }
  });

  on('workbench:nav-forward', () => {
    if (githubView && githubView.webContents.navigationHistory.canGoForward()) {
      githubView.webContents.navigationHistory.goForward();
    }
  });

  on('workbench:nav-reload', () => {
    if (githubView && !githubView.webContents.isDestroyed()) {
      githubView.webContents.reload();
    }
  });

  on('workbench:open-github-url', (_ev, url) => {
    if (typeof url === 'string' && isGitHubUrl(url)) {
      openInGitHub(url);
    }
  });

  on('workbench:open-external', () => {
    if (githubView && !githubView.webContents.isDestroyed()) {
      const current = githubView.webContents.getURL() || githubHome;
      if (isSafeExternalUrl(current)) void shell.openExternal(current).catch(() => {});
    }
  });

  on('workbench:request-state', () => {
    pushState();
  });

  handle('workbench:get-repo-meta', async () => {
    repoMetaReadyAccountId = null;
    const accountId = await checkedAccountId();
    const map = readAccountRepoMeta(app.getPath('userData'), accountId);
    repoMetaReadyAccountId = accountId;
    return map;
  });
  handle('workbench:save-repo-meta', async (_ev, repoKey, patch) => {
    const accountId = await checkedAccountId();
    if (repoMetaReadyAccountId !== accountId) throw new Error('仓库备注尚未成功加载，暂不能保存');
    try { return saveAccountRepoMeta(app.getPath('userData'), accountId, repoKey, patch); }
    catch (err) {
      if (err.code === 'CONFIG_READ_FAILED') {
        repoMetaReadyAccountId = null;
        const wrapped = new Error(`CONFIG_READ_FAILED|${err.message}`);
        wrapped.code = err.code;
        throw wrapped;
      }
      throw err;
    }
  });

  handle('workbench:preview-legacy-repo-meta', async () => {
    legacyRecoveryPreview = null;
    const inputs = await readLegacyRecoveryInputs();
    const preview = previewLegacyRepoMeta(inputs);
    legacyRecoveryPreview = { revision: preview.revision, accountId: inputs.accountId };
    return { ...preview, owner: inputs.owner };
  });
  handle('workbench:confirm-legacy-repo-meta', async (_ev, revision, claim) => {
    const preview = legacyRecoveryPreview;
    legacyRecoveryPreview = null;
    if (!preview || revision !== preview.revision) throw new Error('请重新查看预览后确认');
    const inputs = await readLegacyRecoveryInputs();
    if (accountStopped || preview.accountId !== inputs.accountId) throw new Error('CLI 账号无法确认，未恢复旧备注');
    const rows = planLegacyRepoMeta({ ...inputs, revision, claims: [claim] });
    const map = commitLegacyRepoMeta(inputs.dir, inputs.accountId, rows);
    repoMetaReadyAccountId = inputs.accountId;
    return map;
  });
  handle('workbench:show-local-data-folder', () => shell.openPath(app.getPath('userData')));

  handle('workbench:pick-folder', (_ev, defaultPath) => pickFolderForAccount(checkedAccountId, () => {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    return dialog.showOpenDialog(mainWindow, {
      title: '选择本地项目文件夹',
      defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : app.getPath('home'),
      properties: ['openDirectory'],
    });
  }));

  handle('workbench:open-folder', async (_ev, folderPath) => {
    await checkedAccountId();
    if (!isSafeLocalDirectory(folderPath)) return '仅允许打开已存在的本地目录';
    return shell.openPath(folderPath);
  });

  handle('workbench:open-vscode', async (_ev, folderPath) => {
    await checkedAccountId();
    if (typeof folderPath !== 'string' || !folderPath) return false;
    return launchVSCode(folderPath);
  });

  handle('workbench:load-dashboard-data', (event, forceRefresh, requestId) => readDashboard(forceRefresh, (source, payload) => {
    if (source === 'repos' && Number.isSafeInteger(requestId) && trusted(event)) {
      event.sender.send('workbench:dashboard-repos', { requestId, data: payload });
    }
  }));
  handle('workbench:get-inbox', async () => validateBridgePayload('inbox', await bridgeJson('/api/inbox')));

  handle('workbench:get-inbox-detail', (_ev, { repo, number, kind }) => {
    const qs = new URLSearchParams({
      repo: String(repo || ''),
      number: String(number || ''),
      kind: String(kind || 'pr'),
    });
    return bridgeJson(`/api/inbox/detail?${qs.toString()}`);
  });

  handle('workbench:review-inbox-item', async (_ev, params) => {
    const { repo, number, kind, forceAi, providerId, rowVersion } = params || {};
    const qs = new URLSearchParams({
      repo: String(repo || ''),
      number: String(number || ''),
      kind: String(kind || 'pr'),
    });
    const readDetail = async (signal) => {
      const detail = await bridgeJson(`/api/inbox/detail?${qs.toString()}`, 'GET', undefined, taskReadOpts(signal));
      signal?.throwIfAborted();
      assertInboxRevision(rowVersion, detail);
      return detail;
    };
    try {
      if (!forceAi) {
        const detail = await readDetail();
        const review = await agentEngine.reviewInboxItem(detail, false);
        return { detail, review };
      }
      const accountId = admittedAccountId();
      const provider = providerId === null ? null : resolveAiProvider(providerId);
      const taskLabel = `AI 审片 #${number ?? ''}`;
      const repoName = String(repo || '').slice(0, 160);
      return await runTrackedAiTask({
        taskType: 'inbox_review',
        taskLabel,
        initialStepLabel: '正在核对账号与审片版本',
        provider,
        accountId,
        repoName,
        fallbackCode: 'INBOX_REVIEW_FAILED',
        fallbackError: 'AI 审片失败',
      }, async ({ signal, isCancelled, record, updateStep }) => {
        await confirmTaskAccount(accountId, signal);
        const detail = await readDetail(signal);
        updateStep('正在生成审片复核');
        const review = await agentEngine.reviewInboxItem(detail, true, {
          provider, accountId, repoName, onTrace: record, signal, isCancelled,
        });
        return { detail, review };
      });
    } catch (err) {
      if (accountStopped || err?.code === 'GH_ACCOUNT_CHANGED') {
        stopForAccountChange();
        throw toSerializableIpcError(accountChangedError(), 'INBOX_REVIEW_FAILED');
      }
      throw toSerializableIpcError(err, 'INBOX_REVIEW_FAILED');
    }
  });

  handle('workbench:run-patrol', async (_ev, deep, forceRefresh, providerId) => {
    try {
      if (accountStopped || quitting) throw accountChangedError();
      const patrolPath = forceRefresh ? '/api/patrol?refresh=1' : '/api/patrol';
      const readPatrol = async (signal) =>
        validateBridgePayload('patrol', await bridgeJson(patrolPath, 'GET', undefined, taskReadOpts(signal)));
      if (!deep) return agentEngine.runDeepPatrol(await readPatrol(), false);
      const accountId = admittedAccountId();
      const provider = providerId === null ? null : resolveAiProvider(providerId);
      const userDataDir = app.getPath('userData');
      return await runTrackedAiTask({
        taskType: 'patrol_summary',
        taskLabel: 'AI 巡检总结',
        initialStepLabel: '正在读取巡检批次',
        provider,
        accountId,
        fallbackCode: 'PATROL_DEEP_FAILED',
        trace: false,
        resolveLatestTrace: async (result) => {
          if (!result?.traceId) return null;
          try {
            return AiTraceStore.getTraceDetail(userDataDir, result.traceId, { accountId, includeMachine: true });
          } catch {
            return null;
          }
        },
      }, async ({ signal, isCancelled, updateStep }) => {
        await confirmTaskAccount(accountId, signal);
        const patrolData = await readPatrol(signal);
        signal.throwIfAborted();
        updateStep('正在生成巡检总结');
        return agentEngine.runDeepPatrol(patrolData, true, { accountId, provider, signal, isCancelled });
      });
    } catch (err) {
      if (accountStopped || err?.code === 'GH_ACCOUNT_CHANGED') {
        stopForAccountChange();
        throw toSerializableIpcError(accountChangedError(), 'PATROL_DEEP_FAILED');
      }
      throw toSerializableIpcError(err, 'PATROL_DEEP_FAILED');
    }
  });

  handle('workbench:hunt-parts', async (_ev, params) => {
    try {
      if (accountStopped || quitting) throw accountChangedError();
      if (!isPlainObject(params)) throw new Error('配件搜索参数无效');
      const allowed = new Set(['query', 'repoContext', 'useAi', 'repoKey', 'providerId', 'includeRuleBaseline']);
      if (Object.keys(params).some((key) => !allowed.has(key))) throw new Error('配件搜索参数无效');
      if (typeof params.query !== 'string' || !params.query.trim()) throw new Error('请输入要找的配件关键词');
      if (params.query.trim().length > 120) throw new Error('搜索关键词不能超过 120 字');
      if (Object.hasOwn(params, 'useAi') && typeof params.useAi !== 'boolean') throw new Error('配件搜索参数无效');
      if (Object.hasOwn(params, 'includeRuleBaseline') && typeof params.includeRuleBaseline !== 'boolean') throw new Error('配件搜索参数无效');
      const useAi = params.useAi === true;
      let repoContext = null;
      if (params.repoContext != null) {
        if (!isPlainObject(params.repoContext)) throw new Error('配件搜索仓库上下文无效');
        const contextKeys = new Set(['name', 'description', 'language', 'repoKey']);
        if (Object.keys(params.repoContext).some((key) => !contextKeys.has(key))) {
          throw new Error('配件搜索仓库上下文无效');
        }
        repoContext = {};
        for (const key of ['name', 'description', 'language', 'repoKey']) {
          if (!Object.hasOwn(params.repoContext, key)) continue;
          if (typeof params.repoContext[key] !== 'string') throw new Error('配件搜索仓库上下文无效');
          repoContext[key] = params.repoContext[key];
        }
        if (repoContext.repoKey && !isValidRepoKey(repoContext.repoKey)) throw new Error('目标仓库 ID 无效');
      }
      let repoKey = params.repoKey == null || params.repoKey === '' ? null : params.repoKey;
      if (repoKey !== null) {
        if (typeof repoKey !== 'string' || !isValidRepoKey(repoKey)) throw new Error('目标仓库 ID 无效');
        if (repoContext?.repoKey && repoContext.repoKey !== repoKey) throw new Error('目标仓库 ID 不一致');
      } else if (repoContext?.repoKey) {
        repoKey = repoContext.repoKey;
      }
      const userDataDir = app.getPath('userData');
      const prepare = async (signal) => {
        if (!repoKey) return repoContext;
        const repo = await requireAccountRepo(repoKey, signal);
        return {
          repoKey,
          name: (repo.name || '').slice(0, 160),
          language: (repo.language || '').slice(0, 60),
          description: (repo.description || '').slice(0, 300),
        };
      };
      const runHunt = ({ accountId, context, repoMeta, provider = null, ai = null, withModel = false }) => huntPartsWithMemory({
        userDataDir,
        accountId,
        query: params.query.trim(),
        repoKey,
        repoContext: context,
        repoMeta,
        useAi: withModel,
        provider,
        callProvider: withModel
          ? (p, systemPrompt, userPrompt, maxTokens, signal) =>
              agentEngine.callProvider(p, systemPrompt, userPrompt, maxTokens, signal)
          : null,
        onStep: withModel && ai ? (label) => ai.updateStep(label) : null,
        onTrace: withModel && ai ? ai.record : null,
        signal: ai ? ai.signal : null,
        searchBridge: async ({ query, searchTerms, language }) => {
          const cacheKey = partsSearchCacheKey(accountId, query, searchTerms, language, repoKey);
          const cached = getCachedPartsSearch(cacheKey);
          if (cached) return cached;
          const timeout = AbortSignal.timeout(25000);
          const raw = await bridgeJson('/api/parts/search', 'POST', {
            query, searchTerms, ...(language ? { language } : {}),
          }, { signal: ai ? AbortSignal.any([ai.signal, timeout]) : timeout });
          if (accountStopped || quitting) throw accountChangedError();
          ai?.signal.throwIfAborted();
          const validated = validateBridgePayload('parts', raw);
          setCachedPartsSearch(cacheKey, validated);
          return validated;
        },
        isCancelled: ai ? ai.isCancelled : () => Boolean(accountStopped || quitting),
      });
      if (!useAi) {
        const context = await prepare();
        const accountId = currentAccountId || await checkedAccountId();
        const result = await runHunt({ accountId, context, repoMeta: readAccountRepoMeta(userDataDir, accountId) });
        if (accountStopped || quitting) throw accountChangedError();
        refreshRuntimeDiagnostics();
        return result;
      }
      const accountId = admittedAccountId();
      const provider = params.providerId === null ? null : resolveAiProvider(params.providerId);
      return await runTrackedAiTask({
        taskType: 'parts_search_terms',
        taskLabel: 'AI 配件选型',
        initialStepLabel: '正在核对账号与配件目标',
        provider,
        accountId,
        repoKey,
        repoName: getCachedAccountRepo(accountId, repoKey)?.name ?? '',
        fallbackCode: 'PARTS_HUNT_FAILED',
        fallbackError: '配件 AI 选型失败',
      }, async (ai) => {
        await confirmTaskAccount(accountId, ai.signal);
        const context = await prepare(ai.signal);
        const repoMeta = readAccountRepoMeta(userDataDir, accountId);
        const input = { accountId, context, repoMeta, provider, ai };
        let ruleBaseline;
        if (params.includeRuleBaseline) {
          ai.updateStep('正在准备规则检索候选');
          ruleBaseline = await runHunt(input);
        }
        ai.signal.throwIfAborted();
        ai.updateStep('步骤 1/2：提炼 GitHub 检索词');
        try {
          const answer = await runHunt({ ...input, withModel: true });
          return ruleBaseline ? { ...answer, ruleBaseline } : answer;
        } catch (error) {
          ai.signal.throwIfAborted();
          if (!ruleBaseline || ai.isCancelled()) throw error;
          return { ...ruleBaseline, ruleBaseline, aiError: redactSensitiveText(error?.message || 'AI 选型失败', 300) };
        }
      });
    } catch (err) {
      if (accountStopped || err?.code === 'GH_ACCOUNT_CHANGED') {
        stopForAccountChange();
        throw toSerializableIpcError(accountChangedError(), 'PARTS_HUNT_FAILED');
      }
      throw toSerializableIpcError(err, 'PARTS_HUNT_FAILED');
    }
  });

  handle('workbench:get-parts-catalog', async () => {
    try {
      const accountId = await checkedAccountId();
      return readMemoryFile(app.getPath('userData'), accountId, 'parts').items;
    } catch (err) {
      throw toSerializableIpcError(err, 'MEMORY_READ_FAILED');
    }
  });

  handle('workbench:save-part-catalog-item', async (_ev, input) => {
    try {
      if (accountStopped || quitting) throw accountChangedError();
      if (!isPlainObject(input)) throw new Error('配件库条目无效');
      const allowed = new Set([
        'deleteFullName', 'fullName', 'url', 'description', 'language', 'licenseName',
        'safeLicense', 'stance', 'tags', 'note', 'expectedNote', 'expectedFields', 'adoptedInRepos',
      ]);
      if (Object.keys(input).some((key) => !allowed.has(key))) throw new Error('配件库包含不支持的字段');
      if (!Object.hasOwn(input, 'expectedFields') &&
          (Object.hasOwn(input, 'tags') || Object.hasOwn(input, 'note') !== Object.hasOwn(input, 'expectedNote'))) {
        throw new Error('编辑配件必须关联实际改动字段的起点，请重新打开编辑');
      }
      const accountId = await checkedAccountId();
      if (accountStopped || quitting) throw accountChangedError();
      const saved = savePartCatalogItem(app.getPath('userData'), accountId, input);
      refreshRuntimeDiagnostics();
      return saved;
    } catch (err) {
      if (accountStopped || err?.code === 'GH_ACCOUNT_CHANGED') {
        stopForAccountChange();
        throw toSerializableIpcError(accountChangedError(), 'PARTS_SAVE_FAILED');
      }
      throw toSerializableIpcError(err, 'PARTS_SAVE_FAILED');
    }
  });

  handle('workbench:create-part-job', async (_ev, params) => {
    try {
      if (accountStopped || quitting) throw accountChangedError();
      if (!isPlainObject(params)) throw new Error('配件接入工单参数无效');
      const allowed = new Set(['repoKey', 'part', 'goal', 'gateLevel']);
      if (Object.keys(params).some((key) => !allowed.has(key))) throw new Error('配件接入工单包含不支持的字段');
      if (!isValidRepoKey(params.repoKey)) throw new Error('目标仓库 ID 无效');
      if (!isPlainObject(params.part)) throw new Error('选定配件无效');
      const partAllowed = new Set(['fullName', 'url', 'licenseName', 'stance']);
      if (Object.keys(params.part).some((key) => !partAllowed.has(key))) throw new Error('选定配件包含不支持的字段');
      const goal = params.goal == null ? '' : params.goal;
      if (typeof goal !== 'string' || goal.length > 1000) throw new Error('接入目标不能超过 1000 字');
      const gateLevel = params.gateLevel == null || params.gateLevel === '' ? 'standard' : params.gateLevel;
      if (!GATE_LEVELS.includes(gateLevel)) throw new Error('把关等级无效，仅支持 light、standard、strict');
      const accountId = await checkedAccountId();
      const repo = await requireAccountRepo(params.repoKey);
      if (accountStopped || quitting) throw accountChangedError();
      const userDataDir = app.getPath('userData');
      const repoMeta = readAccountRepoMeta(userDataDir, accountId);
      if (repoMeta?.[params.repoKey]?.status === 'archived') throw new Error('已归档仓库不可新建工单');
      const result = await createPartIntegrationJob({
        userDataDir,
        accountId,
        repo,
        repoMeta,
        part: params.part,
        goal,
        gateLevel,
        provider: agentEngine.getActiveProvider(),
        getProviderById: (providerId) => agentEngine.getProviderById(providerId),
        isCancelled: () => Boolean(accountStopped || quitting),
      });
      if (accountStopped || quitting) throw accountChangedError();
      refreshRuntimeDiagnostics();
      return result;
    } catch (err) {
      if (accountStopped || err?.code === 'GH_ACCOUNT_CHANGED') {
        stopForAccountChange();
        throw toSerializableIpcError(accountChangedError(), 'PART_JOB_FAILED');
      }
      throw toSerializableIpcError(err, 'PART_JOB_FAILED');
    }
  });

  handle('workbench:create-work-order', async (_ev, params) => {
    try {
      if (accountStopped || quitting) throw accountChangedError();
      if (!isPlainObject(params)) throw new Error('新建工单参数无效');
      const allowed = new Set([
        'repoKey', 'category', 'priority', 'gateLevel', 'title', 'rationale',
        'proposedSteps', 'preferredProviderId',
      ]);
      if (Object.keys(params).some((key) => !allowed.has(key))) throw new Error('新建工单包含不支持的字段');
      if (!isValidRepoKey(params.repoKey)) throw new Error('目标仓库 ID 无效');
      if (typeof params.title !== 'string' || !params.title.trim()) throw new Error('工单标题不能为空');
      if (params.rationale != null && typeof params.rationale !== 'string') throw new Error('工单背景说明无效');
      if (params.proposedSteps != null && (!Array.isArray(params.proposedSteps) || params.proposedSteps.some((step) => typeof step !== 'string'))) {
        throw new Error('验收步骤格式无效');
      }
      if (params.preferredProviderId != null && typeof params.preferredProviderId !== 'string') {
        throw new Error('指定执行 Agent 无效');
      }
      const accountId = await checkedAccountId();
      const repo = await requireAccountRepo(params.repoKey);
      if (accountStopped || quitting) throw accountChangedError();
      const userDataDir = app.getPath('userData');
      const repoMeta = readAccountRepoMeta(userDataDir, accountId);
      if (repoMeta?.[params.repoKey]?.status === 'archived') throw new Error('已归档仓库不可新建工单');
      const result = await createManualWorkOrder({
        userDataDir,
        accountId,
        repo,
        repoMeta,
        category: params.category,
        priority: params.priority,
        gateLevel: params.gateLevel == null || params.gateLevel === '' ? 'standard' : params.gateLevel,
        title: params.title,
        rationale: params.rationale == null ? '' : params.rationale,
        proposedSteps: params.proposedSteps == null ? [] : params.proposedSteps,
        preferredProviderId: params.preferredProviderId == null ? null : params.preferredProviderId,
        provider: agentEngine.getActiveProvider(),
        getProviderById: (providerId) => agentEngine.getProviderById(providerId),
        isCancelled: () => Boolean(accountStopped || quitting),
      });
      if (accountStopped || quitting) throw accountChangedError();
      refreshRuntimeDiagnostics();
      return result;
    } catch (err) {
      if (accountStopped || err?.code === 'GH_ACCOUNT_CHANGED') {
        stopForAccountChange();
        throw toSerializableIpcError(accountChangedError(), 'WORK_ORDER_FAILED');
      }
      throw toSerializableIpcError(err, 'WORK_ORDER_FAILED');
    }
  });

  let accessRevision = 0;
  const currentBetaConfig = () => {
    const config = agentEngine.getPublicModelConfig();
    let betaSettings = null;
    let betaError = null;
    try {
      betaSettings = readBetaSettings(app.getPath('userData'), config.autoPatrolHours);
    } catch (err) {
      betaError = err?.message || '本地巡检设置读取失败，原文件未改动';
    }
    const dir = app.getPath('userData');
    const accountId = accountStopped || !accountVerified ? null : currentAccountId;
    let mcpAuthorizationStatus = accountStopped ? 'stopped' : accountId ? 'off' : 'pending';
    if (accountId) {
      try {
        const diskGrant = readBoundMcpAuthorization(dir, accountId);
        const diagnostics = readRuntimeDiagnostics(dir);
        const liveGrant = diagnostics?.appPid === process.pid && diagnostics?.account?.accountId === accountId &&
          effectiveMcpAuthorization(dir, diagnostics, beta);
        mcpAuthorizationStatus = liveGrant ? 'authorized' : diskGrant ? 'unavailable' : 'off';
      } catch {
        mcpAuthorizationStatus = 'unavailable';
      }
    }
    return {
      ...config,
      accessRevision: ++accessRevision,
      cliAccountId: accountId,
      cliOwner: accountId ? currentOwner : null,
      mcpAuthorizationStatus,
      autoPatrolHours: betaSettings ? betaSettings.autoPatrolHours : config.autoPatrolHours,
      mcpLocalActionsEnabled: mcpAuthorizationStatus === 'authorized',
      ...(beta.allowModels ? {} : { providers: [], activeId: null }),
      readError: [config.readError, betaError].filter(Boolean).join('；') || null,
    };
  };
  const publishAccessChange = () => {
    accessEpoch++;
    pushState();
  };
  handle('workbench:get-model-config', currentBetaConfig);

  handle('workbench:save-model-provider', (_ev, provider) => {
    try {
      agentEngine.saveModelProvider(provider);
      refreshRuntimeDiagnostics();
      publishAccessChange();
      return currentBetaConfig();
    } catch (err) {
      throw toSerializableIpcError(err, 'MODEL_CONFIG_FAILED');
    }
  });

  handle('workbench:delete-model-provider', (_ev, id) => {
    try {
      agentEngine.deleteModelProvider(id);
      refreshRuntimeDiagnostics();
      publishAccessChange();
      return currentBetaConfig();
    } catch (err) {
      throw toSerializableIpcError(err, 'MODEL_CONFIG_FAILED');
    }
  });

  handle('workbench:set-active-model', (_ev, id) => {
    try {
      agentEngine.setActiveModel(id);
      refreshRuntimeDiagnostics();
      publishAccessChange();
      return currentBetaConfig();
    } catch (err) {
      throw toSerializableIpcError(err, 'MODEL_CONFIG_FAILED');
    }
  });

  handle('workbench:test-model-provider', async (_ev, id) => {
    const provider = typeof id === 'string' ? agentEngine.getProviderById(id) : null;
    const userDataDir = app.getPath('userData');
    try {
      return await runTrackedAiTask({
        taskType: 'model_test',
        taskLabel: provider ? `测通模型：${provider.name}` : '模型测通',
        provider,
        fallbackCode: 'MODEL_TEST_FAILED',
        trace: false,
        onError: (err) => addRecentRuntimeError('model_test', err?.message || '模型测通失败'),
        resolveLatestTrace: async (result) => {
          if (!result?.traceId) return null;
          try {
            return AiTraceStore.getTraceDetail(userDataDir, result.traceId, {
              accountId: null,
              includeMachine: true,
            });
          } catch {
            return null;
          }
        },
      }, async ({ signal }) => {
        const result = await agentEngine.testProvider(id, { signal });
        if (!result.ok) addRecentRuntimeError('model_test', result.error || '模型测通失败');
        return result;
      });
    } catch (err) {
      throw toSerializableIpcError(err, 'MODEL_TEST_FAILED');
    }
  });

  handle('workbench:update-agent-settings', async (_ev, patch) => {
    const next = betaSchedulePatch(patch);
    const dir = app.getPath('userData');
    if (Object.hasOwn(next, 'mcpLocalActionsEnabled')) {
      const accountId = await checkedAccountId();
      if (accountStopped || quitting || !accountVerified || currentAccountId !== accountId) throw accountChangedError();
      saveBoundMcpAuthorization(dir, accountId, next.mcpLocalActionsEnabled);
    }
    if (Object.hasOwn(next, 'autoPatrolHours')) saveBetaSettings(dir, { autoPatrolHours: next.autoPatrolHours });
    if (Object.hasOwn(next, 'dailyLimit')) agentEngine.updateAgentSettings({ dailyLimit: next.dailyLimit });
    refreshRuntimeDiagnostics();
    publishAccessChange();
    return currentBetaConfig();
  });

  handle('workbench:cancel-ai-run', (_ev, runId) => {
    if (runId !== undefined && runId !== null && runId !== '') {
      if (typeof runId !== 'string' || runId.length > 100) throw new Error('AI 运行 ID 无效');
      return aiTasks.cancel(runId);
    }
    return aiTasks.cancel();
  });

  handle('workbench:detect-local-clis', () => agentEngine.detectLocalClis());

  handle('workbench:get-patrol-workspace', async () => {
    try {
      const accountId = await checkedAccountId();
      const memory = readAccountMemory(app.getPath('userData'), accountId);
      return publicWorkspaceSnapshot(memory);
    } catch (err) {
      throw toSerializableIpcError(err, 'MEMORY_READ_FAILED');
    }
  });

  handle('workbench:save-patrol-policy', async (_ev, repoKey, patch) => {
    try {
      const accountId = await checkedAccountId();
      const saved = savePatrolPolicy(app.getPath('userData'), accountId, repoKey, patch);
      refreshRuntimeDiagnostics();
      return saved;
    } catch (err) {
      throw toSerializableIpcError(err, 'INVALID_INPUT');
    }
  });

  handle('workbench:save-patrol-rule', async (_ev, ruleInput) => {
    try {
      const accountId = await checkedAccountId();
      const saved = savePatrolRule(app.getPath('userData'), accountId, ruleInput);
      refreshRuntimeDiagnostics();
      return saved;
    } catch (err) {
      throw toSerializableIpcError(err, 'INVALID_INPUT');
    }
  });

  handle('workbench:save-repo-guardrail', async (_ev, repoKey, guardrailInput) => {
    try {
      const accountId = await checkedAccountId();
      const saved = saveRepoGuardrail(app.getPath('userData'), accountId, repoKey, guardrailInput);
      refreshRuntimeDiagnostics();
      return saved;
    } catch (err) {
      throw toSerializableIpcError(err, 'INVALID_INPUT');
    }
  });

  handle('workbench:generate-patrol-jobs', async (_ev, params) => {
    try {
      const options = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
      const allowed = new Set(['forceRefresh', 'useAi', 'repoKey', 'providerId', 'defaultProviderId']);
      if (Object.keys(options).some((key) => !allowed.has(key))) {
        throw new Error('维护单生成参数无效');
      }
      for (const key of ['providerId', 'defaultProviderId']) {
        if (Object.hasOwn(options, key) && options[key] != null && typeof options[key] !== 'string') throw new Error('指定的 AI 引擎无效');
      }
      const forceRefresh = Boolean(options.forceRefresh);
      const useAi = Boolean(options.useAi);
      const policyRepoKey = options.repoKey == null || options.repoKey === '' ? null : String(options.repoKey);
      if (policyRepoKey && !isValidRepoKey(policyRepoKey)) throw new Error('目标仓库 ID 无效');
      const userDataDir = app.getPath('userData');
      const accountId = useAi ? admittedAccountId() : await checkedAccountId();
      const repoMetaAtAdmission = readAccountRepoMeta(userDataDir, accountId);
      const policies = readAccountMemory(userDataDir, accountId).policies.byRepo;
      const assignments = Object.fromEntries(Object.entries(policies)
        .map(([repoKey, policy]) => [repoKey, policy.preferredProviderId || null]));
      const selected = Object.entries(policies).filter(([repoKey, policy]) =>
        policy.enabled && repoMetaAtAdmission[repoKey]?.status !== 'archived');
      const preferredId = policyRepoKey ? assignments[policyRepoKey]
        : (selected.length === 1 ? assignments[selected[0][0]] : null);
      const modelSnapshot = agentEngine.readModelsConfig();
      const byId = (id) => id ? modelSnapshot.providers.find(item => item.id === id) || null : null;
      const chooseBound = (id) => {
        if (id === null) return null;
        if (id === undefined || id === '') return agentEngine.selectActiveProvider(modelSnapshot);
        if (typeof id !== 'string' || !id.trim() || id.trim().length > 128) throw new Error('指定的 AI 引擎无效');
        const selectedProvider = byId(id.trim());
        if (!selectedProvider) throw new Error('指定的 AI 引擎不存在，请刷新接入列表后重试');
        return selectedProvider;
      };
      const provider = options.providerId ? chooseBound(options.providerId)
        : (byId(preferredId) || chooseBound(options.defaultProviderId));
      const assignedProviders = new Map(modelSnapshot.providers.map(({ id, name }) => [id, { id, name }]));
      const runGenerate = async (ai = null) => {
        if (ai) await confirmTaskAccount(accountId, ai.signal);
        const snapshot = await readDashboard(forceRefresh, undefined, ai?.signal);
        if (accountStopped || quitting) throw accountChangedError();
        ai?.signal.throwIfAborted();
        const { patrol: report, repos: reposPayload } = snapshot;
        if (!report || !reposPayload) throw new Error(snapshot.patrolError || '无法确认本次巡检数据');
        ai?.updateStep('正在整理巡检发现与维护工单');
        const result = await generatePatrolJobs({
          userDataDir, accountId, report, repos: reposPayload.items,
          repoMeta: readAccountRepoMeta(userDataDir, accountId),
          policyRepoKey, useAi, provider,
          assignedProviderIds: useAi ? assignments : null,
          getProviderById: (providerId) => useAi ? (assignedProviders.get(providerId) || null) : agentEngine.getProviderById(providerId),
          callProvider: (p, systemPrompt, userPrompt, maxTokens, signal) =>
            agentEngine.callProvider(p, systemPrompt, userPrompt, maxTokens, signal),
          onTrace: ai ? trace => ai.record({ ...trace, scanBatchId: report.batchId, scanCheckedAt: report.checkedAt }) : null,
          signal: ai ? ai.signal : null,
          isCancelled: ai ? ai.isCancelled : () => Boolean(accountStopped || quitting),
        });
        if (accountStopped || quitting) throw accountChangedError();
        if (!policyRepoKey && !result.report.stale && !(result.report.sourceTruncated ?? result.report.truncated)) {
          try { agentEngine.recordPatrolTime(); }
          catch (err) { console.error('记录巡检时间失败:', err?.message || err); }
        }
        return {
          snapshot, report: result.report, deltaSummary: result.deltaSummary, jobs: result.jobs,
          jobCounts: result.jobCounts, generatedAt: useAi ? new Date().toISOString() : null, aiUsed: result.aiUsed,
          providerId: result.providerId ?? provider?.id ?? null, providerName: result.providerName,
          providerKind: result.providerKind ?? providerKindOf(provider), aiSummary: result.aiSummary ?? null,
          aiRawReply: result.aiRawReply ?? null, durationMs: result.durationMs ?? 0, traceId: result.traceId ?? null,
          aiError: result.aiError,
        };
      };
      if (useAi) return await runTrackedAiTask({
        taskType: 'patrol_plan',
        taskLabel: 'AI 维护规划',
        initialStepLabel: '正在读取巡检批次与核对账号',
        provider,
        accountId,
        repoKey: policyRepoKey,
        repoName: getCachedAccountRepo(accountId, policyRepoKey)?.name ?? '',
        fallbackCode: 'PATROL_GENERATE_FAILED',
        fallbackError: 'AI 维护规划失败',
      }, runGenerate);
      const result = await runGenerate();
      refreshRuntimeDiagnostics();
      return result;
    } catch (err) {
      throw toSerializableIpcError(err, 'PATROL_GENERATE_FAILED');
    }
  });

  handle('workbench:update-maintenance-job', async (_ev, jobId, patch) => {
    try {
      if (accountStopped || quitting) throw accountChangedError();
      const accountId = await checkedAccountId();
      if (!isPlainObject(patch)) throw new Error('工单更新参数无效');
      const allowed = new Set(['status', 'feedbackNote', 'promoteToGuardrail', 'markPartAvoid']);
      if (Object.keys(patch).some((key) => !allowed.has(key))) throw new Error('工单更新包含不支持的字段');
      if (Object.hasOwn(patch, 'markPartAvoid') && typeof patch.markPartAvoid !== 'boolean') {
        throw new Error('工单更新参数无效');
      }
      if (accountStopped || quitting) throw accountChangedError();
      const updated = updateMaintenanceJob({
        userDataDir: app.getPath('userData'),
        accountId,
        jobId,
        status: patch.status,
        feedbackNote: patch.feedbackNote,
        promoteToGuardrail: Boolean(patch.promoteToGuardrail),
        markPartAvoid: Boolean(patch.markPartAvoid),
      });
      refreshRuntimeDiagnostics();
      return updated;
    } catch (err) {
      if (accountStopped || err?.code === 'GH_ACCOUNT_CHANGED') {
        stopForAccountChange();
        throw toSerializableIpcError(accountChangedError(), 'JOB_UPDATE_FAILED');
      }
      throw toSerializableIpcError(err, 'JOB_UPDATE_FAILED');
    }
  });

  handle('workbench:get-outbound-mcp-info', () => agentEngine.getOutboundMcpSnippet());

  handle('workbench:probe-workbench-mcp', () => agentEngine.probeWorkbenchMcp());

  handle('workbench:get-ai-traces', async (_ev, params = {}) => {
    try {
      if (!isPlainObject(params)) throw new Error('过程记录查询参数无效');
      const allowed = new Set(['limit', 'taskType', 'status']);
      if (Object.keys(params).some((key) => !allowed.has(key))) throw new Error('过程记录查询参数无效');
      const limit = params.limit == null ? 30 : params.limit;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error('过程记录查询条数无效');
      const taskType = params.taskType == null || params.taskType === '' ? null : params.taskType;
      if (taskType !== null && !TASK_TYPES.includes(taskType)) throw new Error('过程记录任务类型无效');
      const status = params.status == null || params.status === '' ? null : params.status;
      if (status !== null && !TRACE_STATUSES.includes(status)) throw new Error('过程记录状态无效');
      let accountId = accountStopped ? null : currentAccountId;
      if (!accountStopped && accountId === null) {
        try { accountId = await checkedAccountId(); } catch { accountId = null; }
      }
      return AiTraceStore.listTraces(app.getPath('userData'), {
        accountId,
        limit,
        taskType,
        status,
        includeMachine: true,
      });
    } catch (err) {
      throw toSerializableIpcError(err, 'TRACE_READ_FAILED');
    }
  });

  handle('workbench:get-ai-trace-detail', async (_ev, id) => {
    try {
      if (typeof id !== 'string' || !id.trim() || id.trim().length > 100) {
        throw new Error('过程记录 ID 无效');
      }
      let accountId = accountStopped ? null : currentAccountId;
      if (!accountStopped && accountId === null) {
        try { accountId = await checkedAccountId(); } catch { accountId = null; }
      }
      return AiTraceStore.getTraceDetail(app.getPath('userData'), id.trim(), {
        accountId,
        includeMachine: true,
      });
    } catch (err) {
      throw toSerializableIpcError(err, 'TRACE_READ_FAILED');
    }
  });

  handle('workbench:get-audit-log', async (_ev, { limit, repo } = {}) => {
    const id = await checkedAccountId();
    const result = new AuditLog(path.join(app.getPath('userData'), 'audit-accounts', id)).read(limit, repo);
    return { ...result, notice: '仅显示当前账号已绑定的本地记录，不含未绑定会话的安全事件；本地 JSONL 可被本机用户修改，不是防篡改凭证。' };
  });

  handle('workbench:get-build-info', () => getBuildInfo());
  handle('workbench:check-repo-version', () => checkRepoVersion());
}

let dashboardSequence = 0;
async function readDashboard(forceRefresh, onSource, signal) {
  signal?.throwIfAborted();
  const batchSequence = ++dashboardSequence;
  const version = ++repoReadVersion;
  const read = signal ? (route, method, body, opts) => bridgeJsonRaw(route, method, body,
    { signal: AbortSignal.any([signal, opts.signal]) }) : bridgeJsonRaw;
  const data = await loadDashboardData(read, Boolean(forceRefresh), {
    publicDiagnostics: true,
    onSource: (source, payload) => {
      if (version === repoReadVersion && !accountStopped && accountVerified) onSource?.(source, payload);
    },
  });
  signal?.throwIfAborted();
  // Owner and data must come from the currently verified account, not a delayed batch.
  if (data.repos && version === repoReadVersion) {
    if (!accountVerified && !data.repos.stale) {
      try { await checkedAccountId(signal); } catch { /* Do not publish until CLI verification succeeds. */ }
    }
    publishRepoProjection(currentAccountId, data.repos, version);
  }
  if (accountStopped) return { ...data, batchSequence, state: 'failed', dataError: firstRunNotice('GH_ACCOUNT_CHANGED').title,
    connectionNotice: firstRunNotice('GH_ACCOUNT_CHANGED'), summary: null, repos: null, stars: null,
    activity: null, inbox: null, patrol: null };
  return { ...data, batchSequence };
}

function startPatrolScheduler() {
  patrolScheduler = createPatrolScheduler({
    intervalMs: 30 * 60 * 1000,
    isBlocked: () => Boolean(accountStopped || quitting),
    getEngine: () => agentEngine,
    // Current patrol settings are independent of the optional model configuration.
    readSettings: () => readBetaSettings(app.getPath('userData')),
    fetchPatrol: async () => {
      const accountId = await checkedAccountId();
      const dashboard = await readDashboard(true);
      if (!accountVerified || currentAccountId !== accountId || accountStopped || quitting || !dashboard.patrol) {
        throw new Error(dashboard.patrolError || '无法确认定时巡检数据或账号');
      }
      const report = validateBridgePayload('patrol', dashboard.patrol);
      // Publish the whole verified batch, not an independent patrol view with mismatched repository counts.
      if (dashboard.batchSequence === dashboardSequence && mainWindow && !mainWindow.isDestroyed() &&
          !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('workbench:scheduled-dashboard', dashboard);
      }
      return report;
    },
    setBackgroundError: (value) => { backgroundError = value; },
    pushState,
  });
  patrolScheduler.start();
  return patrolScheduler;
}

app.whenReady().then(async () => {
  if (betaSmokeRequested && !betaSmokeDir) { console.error('BETA_SMOKE_FAILED: fixture directory required'); app.exit(2); return; }
  isSmokeMode = Boolean(betaSmokeDir);
  const userDataDir = app.getPath('userData');
  // The live token stays in process memory; no token file is created.
  try { fs.mkdirSync(userDataDir, { recursive: true }); }
  catch { dialog.showErrorBox('无法打开本地数据目录', '请检查目录权限后重试；原数据未改动。'); app.quit(); return; }
  // Reclaim write locks orphaned by a killed/crashed earlier instance before
  // this process reads or saves any guarded JSON (never blocks startup).
  try { recoverStaleLocks(userDataDir); } catch { /* scavenging is best effort */ }
  let safeStorageImpl = null;
  try {
    const available = typeof safeStorage.isAsyncEncryptionAvailable === 'function'
      ? await safeStorage.isAsyncEncryptionAvailable()
      : safeStorage.isEncryptionAvailable();
    if (available) safeStorageImpl = safeStorage;
  } catch {
    safeStorageImpl = null;
  }
  agentEngine = new AgentEngine(userDataDir, BRIDGE_BASE, BRIDGE_SESSION_TOKEN, { safeStorage: safeStorageImpl });
  loadPrefs();
  nativeTheme.themeSource = getEffectiveColorMode();
  registerIpc();
  refreshRuntimeDiagnostics();
  try {
    await ensureBridgeService();
  } catch (err) {
    if (err && err.bridgeStderrTail) console.error('Bridge startup stderr:', err.bridgeStderrTail);
    if (betaSmokeDir) { console.error('BETA_SMOKE_FAILED:', err.message); app.exit(1); }
    else { dialog.showErrorBox('无法启动只读 Beta', err.message); app.quit(); }
    return;
  }
  try {
    await checkedAccountId();
  } catch {
    refreshRuntimeDiagnostics();
  }
  createWindow();
  applyColorMode();
  if (!isSmokeMode) {
    startPatrolScheduler();
  }

  if (betaSmokeDir) {
    try {
      const { runBetaSmoke, runAccessRestartSmoke } = await import('./scripts/smoke-beta-driver.mjs');
      const restartAccount = process.env.WORKBENCH_BETA_ACCESS_RESTART;
      if (process.env.WORKBENCH_BETA_UI_EVIDENCE_DIR) {
        const { runUiEvidence } = await import('./scripts/smoke-ui-driver.mjs');
        await runUiEvidence(mainWindow, betaSmokeDir, process.env.WORKBENCH_BETA_UI_EVIDENCE_DIR);
      } else if (restartAccount === '101' || restartAccount === '202') await runAccessRestartSmoke(mainWindow, betaSmokeDir, restartAccount);
      else await runBetaSmoke(mainWindow, betaSmokeDir, (provider, task) => runTrackedAiTask({
        taskType: 'model_test', taskLabel: provider.name, provider,
      }, task), () => (patrolScheduler || startPatrolScheduler()).tick());
      app.quit();
    } catch (err) {
      console.error('BETA_SMOKE_FAILED:', err.message);
      app.exit(1);
    }
  }
});

app.on('before-quit', () => {
  quitting = true;
  abortAllAiRuns();
  patrolScheduler?.stop();
  patrolScheduler = null;
  savePrefsSoon.flush();
  refreshRuntimeDiagnostics({ appRunning: false });
  try {
    fs.rmSync(path.join(app.getPath('userData'), '.bridge-session-token'), { force: true });
  } catch {
    // Ignore token cleanup errors
  }
  for (const child of spawnedChildren) {
    try {
      if (!child.killed) child.kill();
    } catch {
      // Ignore cleanup errors
    }
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
