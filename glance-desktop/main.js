const { app, BrowserWindow, WebContentsView, dialog, ipcMain, nativeTheme, shell, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { AgentEngine } = require('./agent-engine');
const { DualGateEngine } = require('./dual-gate-engine');
const { AuditLog } = require('./audit-log');
const { WriteGateway } = require('./write-guard');
const beta = require('./beta-policy');
const { canonicalId, pickFolderForAccount } = require('./account-session');
const { readAccountRepoMeta, saveAccountRepoMeta, commitLegacyRepoMeta } = require('./account-repo-meta');
const {
  readAccountMemory, publicWorkspaceSnapshot, savePatrolPolicy, savePatrolRule, saveRepoGuardrail,
  readMemoryFile, savePartCatalogItem, isValidRepoKey, GATE_LEVELS, StorageReadError,
} = require('./account-memory');
const {
  generatePatrolJobs, updateMaintenanceJob, createPartIntegrationJob, createManualWorkOrder,
} = require('./patrol-planner');
const { huntPartsWithMemory } = require('./parts-advisor');
const { readLegacyRepoMeta, previewLegacyRepoMeta, planLegacyRepoMeta, requireTrustedPersonalRepos } = require('./legacy-repo-meta-recovery');
const { withUserPrefs } = require('./local-preferences');
const { decodeBridgeResponse, loadDashboardData, validateBridgePayload } = require('./dashboard-data');
const { BRIDGE_BASE, isAccountStoppedMessage, waitForBridgeReady } = require('./bridge-startup');
const { firstRunNotice } = require('./first-run-status');
const { isTrustedRenderer } = require('./ipc-session');
const { isBetaInvokeAllowed, betaSchedulePatch } = require('./beta-ipc');
const { launchVSCode, isSafeLocalDirectory } = require('./local-launch');
const { isGitHubUrl, isOAuthPopupUrl, isSafeExternalUrl, resolveNavigationAction } = require('./url-policy');
const { readBetaSettings, saveBetaSettings } = require('./beta-settings');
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
let accountStopped = false;
let repoMetaReadyAccountId = null;
let legacyRecoveryPreview = null;
let githubHome = 'https://github.com';

const TOP_BAR_HEIGHT = 48;
const SPLITTER_WIDTH = 6;

const spawnedChildren = [];
let mainWindow = null;
let githubView = null;
let agentEngine = null;
let dualGateEngine = null;
let writeGateway = null;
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
  child.on('message', (message) => {
    if (!isAccountStoppedMessage(message, BRIDGE_SESSION_TOKEN)) return;
    if (bridgeReady) stopForAccountChange();
    else stopQueued = true;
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
    pushState();
  }
}

function stopForAccountChange() {
  if (accountStopped) return;
  accountStopped = true;
  repoMetaReadyAccountId = null;
  legacyRecoveryPreview = null;
  currentOwner = '';
  githubHome = 'https://github.com';
  writeGateway = null;
  patrolScheduler?.stop();
  pushState();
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
async function bridgeJson(pathname, method = 'GET', body = undefined) {
  const { ok, status, json } = await bridgeJsonRaw(pathname, method, body);
  if (!ok) throw new Error(status === 403 ? '该操作在当前只读会话中不可用' : firstRunNotice(json?.code).title);
  return json;
}
async function checkedAccountId() {
  const session = await bridgeJson('/api/whoami');
  const id = canonicalId(session?.accountId);
  if (accountStopped || !id) throw new Error('GitHub CLI 账号未能核验，暂不可访问仓库备注与本地路径');
  updateBridgeOwner(session.owner);
  return id;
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
    accountNotice: accountStopped ? firstRunNotice('GH_ACCOUNT_CHANGED') : null,
    prefsReadError,
    githubHome,
    rightHost,
    url: wc ? wc.getURL() || githubHome : githubHome,
    title: wc ? wc.getTitle() : '',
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
  const requireAccountRepo = async (repoKey) => {
    if (!isValidRepoKey(repoKey)) throw new Error('目标仓库 ID 无效');
    const reposPayload = validateBridgePayload('repos', await bridgeJson('/api/repos?scope=all'));
    if (accountStopped || quitting) throw new Error(`GH_ACCOUNT_CHANGED|${firstRunNotice('GH_ACCOUNT_CHANGED').title}`);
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

  handle('workbench:load-dashboard-data', async (event, forceRefresh, requestId) => {
    const data = await loadDashboardData(bridgeJsonRaw, Boolean(forceRefresh), {
      publicDiagnostics: true,
      onSource: (source, payload) => {
        if (!accountStopped && source === 'repos' && Number.isSafeInteger(requestId) && trusted(event)) {
          event.sender.send('workbench:dashboard-repos', { requestId, data: payload });
        }
      },
    });
    if (!accountStopped && data.summary) updateBridgeOwner(data.summary.owner);
    return accountStopped ? { ...data, state: 'failed', dataError: firstRunNotice('GH_ACCOUNT_CHANGED').title,
      connectionNotice: firstRunNotice('GH_ACCOUNT_CHANGED'), summary: null, repos: null, stars: null, activity: null, inbox: null } : data;
  });
  handle('workbench:get-inbox', async () => validateBridgePayload('inbox', await bridgeJson('/api/inbox')));

  handle('workbench:get-inbox-detail', (_ev, { repo, number, kind }) => {
    const qs = new URLSearchParams({
      repo: String(repo || ''),
      number: String(number || ''),
      kind: String(kind || 'pr'),
    });
    return bridgeJson(`/api/inbox/detail?${qs.toString()}`);
  });

  handle('workbench:review-inbox-item', async (_ev, { repo, number, kind, forceAi }) => {
    const qs = new URLSearchParams({
      repo: String(repo || ''),
      number: String(number || ''),
      kind: String(kind || 'pr'),
    });
    const detail = await bridgeJson(`/api/inbox/detail?${qs.toString()}`);
    const review = await agentEngine.reviewInboxItem(detail, Boolean(forceAi));
    return { detail, review };
  });

  const getWriteGateway = async () => {
    const id = await checkedAccountId();
    if (!writeGateway) {
      writeGateway = new WriteGateway({
        dualGateEngine,
        auditLog: new AuditLog(path.join(app.getPath('userData'), 'audit-accounts', id)),
        getOwner: () => currentOwner,
        allowWrites: beta.allowGitHubWrites,
      });
    }
    return writeGateway;
  };

  async function executeMainBridgeWrite(request, pathname, buildPayload) {
    const gw = await getWriteGateway();
    const auth = gw.authorize(request);
    if (!auth.allowed) {
      const auditError = gw.safeAppendAudit({
        action: request.action,
        owner: currentOwner,
        repo: String(request.repo || request.fullName || ''),
        number: request.number ?? null,
        kind: request.kind || null,
        headSha: String(request.expectedHeadSha || ''),
        gateRecordId: String(request.gateRecordId || ''),
        ok: false,
        blocked: true,
        error: auth.reason,
        detail: request.detail || '主进程写入网关拦截',
      });
      throw new Error(auth.reason + (auditError ? '；本地日志未能记录：' + auditError : ''));
    }

    const gateRecordId = String(auth.gateRecordId || request.gateRecordId || '');
    const payload = buildPayload(auth);
    let raw;
    try {
      raw = await bridgeJsonRaw(pathname, 'POST', payload);
    } catch (err) {
      gw.safeAppendAudit({
        action: request.action,
        owner: currentOwner,
        repo: String(request.repo || request.fullName || ''),
        number: request.number ?? null,
        kind: request.kind || null,
        headSha: String(request.expectedHeadSha || ''),
        gateRecordId,
        ok: false,
        blocked: false,
        error: err?.message || '本地桥连接失败',
        detail: request.detail || '',
      });
      throw err;
    }

    if (!raw.ok) {
      const msg = raw.json?.error || `Bridge HTTP ${raw.status}`;
      if (!raw.json?.auditedByBridge) {
        gw.safeAppendAudit({
          action: request.action,
          owner: currentOwner,
          repo: String(request.repo || request.fullName || ''),
          number: request.number ?? null,
          kind: request.kind || null,
          headSha: String(request.expectedHeadSha || ''),
          gateRecordId,
          ok: false,
          blocked: raw.status === 403,
          error: msg,
          detail: request.detail || '',
        });
      }
      throw new Error(msg);
    }

    if (!raw.json?.auditedByBridge) {
      const auditErr = gw.safeAppendAudit({
        action: request.action,
        owner: raw.json?.owner || currentOwner,
        repo: String(request.repo || request.fullName || ''),
        number: request.number ?? null,
        kind: request.kind || null,
        headSha: raw.json?.headSha || String(request.expectedHeadSha || ''),
        gateRecordId,
        ok: true,
        blocked: false,
        url: raw.json?.url || '',
        detail: raw.json?.auditDetail || request.detail || '',
      });
      return {
        ...raw.json,
        auditRecorded: !auditErr,
        ...(auditErr
          ? { auditWarning: `远端写入已成功，但本地审计日志写入失败（请勿重复点击）：${auditErr}` }
          : {}),
      };
    }

    return raw.json;
  }

  handle('workbench:approve-inbox-item', (_ev, params) => {
    const isPr = params?.kind === 'pr';
    return executeMainBridgeWrite(
      {
        action: isPr ? 'pr_merge' : 'issue_close',
        repo: params?.repo,
        number: params?.number,
        kind: params?.kind || 'issue',
        expectedHeadSha: params?.expectedHeadSha,
        gateRecordId: params?.gateRecordId,
        detail: params?.comment ? String(params.comment).slice(0, 160) : '',
      },
      '/api/inbox/approve',
      (auth) => ({
        ...params,
        ...(isPr
          ? {
              expectedHeadSha: auth.headSha || params?.expectedHeadSha,
              gateRecordId: auth.gateRecordId || params?.gateRecordId,
            }
          : {}),
      }),
    );
  });

  handle('workbench:reject-inbox-item', (_ev, params) => {
    const isPr = params?.kind === 'pr';
    return executeMainBridgeWrite(
      {
        action: isPr ? 'pr_reject' : 'issue_reject',
        repo: params?.repo,
        number: params?.number,
        kind: params?.kind || 'pr',
        detail: `${params?.closeItem ? '[已关闭] ' : ''}${String(params?.reason || '').slice(0, 160)}`,
      },
      '/api/inbox/reject',
      () => params,
    );
  });

  handle('workbench:run-patrol', async (_ev, deep, forceRefresh) => {
    const patrolPath = forceRefresh ? '/api/patrol?refresh=1' : '/api/patrol';
    const patrolData = validateBridgePayload('patrol', await bridgeJson(patrolPath));
    return agentEngine.runDeepPatrol(patrolData, Boolean(deep));
  });

  handle('workbench:create-github-issue', (_ev, params) =>
    executeMainBridgeWrite(
      {
        action: 'issue_create',
        repo: params?.repo,
        kind: 'issue',
        title: params?.title,
        detail: String(params?.title || '').slice(0, 160),
      },
      '/api/issues/create',
      () => params,
    ),
  );

  handle('workbench:hunt-parts', async (_ev, params) => {
    try {
      if (accountStopped || quitting) throw accountChangedError();
      if (!isPlainObject(params)) throw new Error('配件搜索参数无效');
      const allowed = new Set(['query', 'repoContext', 'useAi', 'repoKey']);
      if (Object.keys(params).some((key) => !allowed.has(key))) throw new Error('配件搜索参数无效');
      if (typeof params.query !== 'string' || !params.query.trim()) throw new Error('请输入要找的配件关键词');
      if (params.query.trim().length > 120) throw new Error('搜索关键词不能超过 120 字');
      if (Object.hasOwn(params, 'useAi') && typeof params.useAi !== 'boolean') throw new Error('配件搜索参数无效');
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
      if (repoKey) {
        const repo = await requireAccountRepo(repoKey);
        repoContext = {
          ...(repoContext || {}),
          repoKey,
          name: (repoContext?.name || repo.name || '').slice(0, 160),
          language: (repoContext?.language || repo.language || '').slice(0, 60),
          description: (repoContext?.description || repo.description || '').slice(0, 300),
        };
      }
      const accountId = await checkedAccountId();
      const userDataDir = app.getPath('userData');
      const repoMeta = readAccountRepoMeta(userDataDir, accountId);
      const provider = useAi ? agentEngine.getActiveProvider() : null;
      const result = await huntPartsWithMemory({
        userDataDir,
        accountId,
        query: params.query.trim(),
        repoKey,
        repoContext,
        repoMeta,
        useAi,
        provider,
        callProvider: useAi
          ? (p, systemPrompt, userPrompt, maxTokens, signal) =>
              agentEngine.callProvider(p, systemPrompt, userPrompt, maxTokens, signal)
          : null,
        searchBridge: async ({ query, searchTerms, language }) => {
          const raw = await bridgeJson('/api/parts/search', 'POST', {
            query,
            searchTerms,
            ...(language ? { language } : {}),
          });
          if (accountStopped || quitting) throw accountChangedError();
          return validateBridgePayload('parts', raw);
        },
        isCancelled: () => Boolean(accountStopped || quitting),
      });
      if (accountStopped || quitting) throw accountChangedError();
      return result;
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
        'safeLicense', 'stance', 'tags', 'note', 'adoptedInRepos',
      ]);
      if (Object.keys(input).some((key) => !allowed.has(key))) throw new Error('配件库包含不支持的字段');
      const accountId = await checkedAccountId();
      if (accountStopped || quitting) throw accountChangedError();
      return savePartCatalogItem(app.getPath('userData'), accountId, input);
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
      return result;
    } catch (err) {
      if (accountStopped || err?.code === 'GH_ACCOUNT_CHANGED') {
        stopForAccountChange();
        throw toSerializableIpcError(accountChangedError(), 'WORK_ORDER_FAILED');
      }
      throw toSerializableIpcError(err, 'WORK_ORDER_FAILED');
    }
  });

  handle('workbench:toggle-star-part', (_ev, params) => {
    const action = params?.star ? 'repo_star' : 'repo_unstar';
    return executeMainBridgeWrite(
      {
        action,
        fullName: params?.fullName,
        repo: String(params?.fullName || ''),
        detail: params?.star ? 'Star 收藏开源配件' : '取消 Star',
      },
      '/api/parts/star',
      () => params,
    );
  });

  const currentBetaConfig = () => {
    const config = agentEngine.getPublicModelConfig();
    let betaSettings = null;
    let betaError = null;
    try {
      betaSettings = readBetaSettings(app.getPath('userData'), config.autoPatrolHours);
    } catch (err) {
      betaError = err?.message || '本地巡检设置读取失败，原文件未改动';
    }
    return {
      ...config,
      autoPatrolHours: betaSettings ? betaSettings.autoPatrolHours : config.autoPatrolHours,
      ...(beta.allowModels ? {} : { providers: [], activeId: null }),
      readError: [config.readError, betaError].filter(Boolean).join('；') || null,
    };
  };
  handle('workbench:get-model-config', currentBetaConfig);

  handle('workbench:save-model-provider', (_ev, provider) => {
    try {
      agentEngine.saveModelProvider(provider);
      return currentBetaConfig();
    } catch (err) {
      throw toSerializableIpcError(err, 'MODEL_CONFIG_FAILED');
    }
  });

  handle('workbench:delete-model-provider', (_ev, id) => {
    try {
      agentEngine.deleteModelProvider(id);
      return currentBetaConfig();
    } catch (err) {
      throw toSerializableIpcError(err, 'MODEL_CONFIG_FAILED');
    }
  });

  handle('workbench:set-active-model', (_ev, id) => {
    try {
      agentEngine.setActiveModel(id);
      return currentBetaConfig();
    } catch (err) {
      throw toSerializableIpcError(err, 'MODEL_CONFIG_FAILED');
    }
  });

  handle('workbench:test-model-provider', (_ev, id) =>
    agentEngine.testProvider(id),
  );

  handle('workbench:update-agent-settings', (_ev, patch) => {
    const next = betaSchedulePatch(patch);
    if (Object.hasOwn(next, 'autoPatrolHours')) {
      saveBetaSettings(app.getPath('userData'), { autoPatrolHours: next.autoPatrolHours });
    }
    if (Object.hasOwn(next, 'dailyLimit')) {
      agentEngine.updateAgentSettings({ dailyLimit: next.dailyLimit });
    }
    return currentBetaConfig();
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
      return savePatrolPolicy(app.getPath('userData'), accountId, repoKey, patch);
    } catch (err) {
      throw toSerializableIpcError(err, 'INVALID_INPUT');
    }
  });

  handle('workbench:save-patrol-rule', async (_ev, ruleInput) => {
    try {
      const accountId = await checkedAccountId();
      return savePatrolRule(app.getPath('userData'), accountId, ruleInput);
    } catch (err) {
      throw toSerializableIpcError(err, 'INVALID_INPUT');
    }
  });

  handle('workbench:save-repo-guardrail', async (_ev, repoKey, guardrailInput) => {
    try {
      const accountId = await checkedAccountId();
      return saveRepoGuardrail(app.getPath('userData'), accountId, repoKey, guardrailInput);
    } catch (err) {
      throw toSerializableIpcError(err, 'INVALID_INPUT');
    }
  });

  handle('workbench:generate-patrol-jobs', async (_ev, params) => {
    try {
      const options = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
      const allowed = new Set(['forceRefresh', 'useAi', 'repoKey']);
      if (Object.keys(options).some((key) => !allowed.has(key))) {
        throw new Error('维护单生成参数无效');
      }
      const forceRefresh = Boolean(options.forceRefresh);
      const useAi = Boolean(options.useAi);
      const policyRepoKey = options.repoKey == null || options.repoKey === '' ? null : String(options.repoKey);
      if (policyRepoKey && !isValidRepoKey(policyRepoKey)) throw new Error('目标仓库 ID 无效');
      const accountId = await checkedAccountId();
      const userDataDir = app.getPath('userData');
      const [rawPatrol, rawRepos] = await Promise.all([
        bridgeJson(forceRefresh ? '/api/patrol?refresh=1' : '/api/patrol'),
        bridgeJson(forceRefresh ? '/api/repos?scope=all&refresh=1' : '/api/repos?scope=all'),
      ]);
      const report = validateBridgePayload('patrol', rawPatrol);
      const reposPayload = validateBridgePayload('repos', rawRepos);
      if (accountStopped) throw new Error(firstRunNotice('GH_ACCOUNT_CHANGED').title);
      const repoMeta = readAccountRepoMeta(userDataDir, accountId);
      const memory = readAccountMemory(userDataDir, accountId);
      const policies = memory.policies.byRepo;
      let preferredId = null;
      if (policyRepoKey && policies[policyRepoKey]?.preferredProviderId) {
        preferredId = policies[policyRepoKey].preferredProviderId;
      } else {
        const managed = Object.entries(policies).filter(([repoKey, policy]) =>
          policy.enabled && repoMeta[repoKey]?.status !== 'archived');
        if (managed.length === 1 && managed[0][1].preferredProviderId) {
          preferredId = managed[0][1].preferredProviderId;
        }
      }
      const provider = (preferredId && agentEngine.getProviderById(preferredId)) || agentEngine.getActiveProvider();
      const result = await generatePatrolJobs({
        userDataDir,
        accountId,
        report,
        repos: reposPayload.items,
        repoMeta,
        policyRepoKey,
        useAi,
        provider,
        getProviderById: (providerId) => agentEngine.getProviderById(providerId),
        callProvider: (p, systemPrompt, userPrompt, maxTokens, signal) =>
          agentEngine.callProvider(p, systemPrompt, userPrompt, maxTokens, signal),
        isCancelled: () => Boolean(accountStopped || quitting),
      });
      if (accountStopped || quitting) {
        throw new Error(`GH_ACCOUNT_CHANGED|${firstRunNotice('GH_ACCOUNT_CHANGED').title}`);
      }
      if (!policyRepoKey && !result.report.stale && !(result.report.sourceTruncated ?? result.report.truncated)) {
        try {
          agentEngine.recordPatrolTime();
        } catch (err) {
          console.error('记录巡检时间失败:', err?.message || err);
        }
      }
      return {
        report: result.report,
        deltaSummary: result.deltaSummary,
        jobs: result.jobs,
        aiUsed: result.aiUsed,
        providerName: result.providerName,
        aiError: result.aiError,
      };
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
      return updateMaintenanceJob({
        userDataDir: app.getPath('userData'),
        accountId,
        jobId,
        status: patch.status,
        feedbackNote: patch.feedbackNote,
        promoteToGuardrail: Boolean(patch.promoteToGuardrail),
        markPartAvoid: Boolean(patch.markPartAvoid),
      });
    } catch (err) {
      if (accountStopped || err?.code === 'GH_ACCOUNT_CHANGED') {
        stopForAccountChange();
        throw toSerializableIpcError(accountChangedError(), 'JOB_UPDATE_FAILED');
      }
      throw toSerializableIpcError(err, 'JOB_UPDATE_FAILED');
    }
  });

  handle('workbench:get-mcp-config', () => agentEngine.getMcpConfig());

  handle('workbench:save-mcp-server', (_ev, server) =>
    agentEngine.saveMcpServer(server),
  );

  handle('workbench:delete-mcp-server', (_ev, id) =>
    agentEngine.deleteMcpServer(id),
  );

  handle('workbench:probe-mcp-server', (_ev, id) =>
    agentEngine.probeMcpServer(id),
  );

  handle('workbench:call-mcp-tool', (_ev, { id, toolName, args }) =>
    agentEngine.callMcpTool(id, toolName, args),
  );

  handle('workbench:probe-workbench-mcp', () => agentEngine.probeWorkbenchMcp());

  // V1.2 Universal Dual-Gate Engine IPC Handlers
  handle('workbench:get-repo-context', (_ev, repo) => {
    const qs = new URLSearchParams({ repo: String(repo || '') });
    return bridgeJson(`/api/repo/context?${qs.toString()}`);
  });

  const requireDualGate = () => {
    if (!dualGateEngine) throw new Error('只读 Beta 未启用双门 AI 引擎');
    return dualGateEngine;
  };

  handle('workbench:get-gate-config', () => requireDualGate().getConfig());

  handle('workbench:run-gate', (_ev, params) =>
    requireDualGate().runGate(params, (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('workbench:gate-progress', progress);
      }
    }),
  );

  handle('workbench:abort-gate', (_ev, runId) => requireDualGate().abortRun(runId));

  handle('workbench:save-gate-decision', (_ev, { recordId, disputeChoice }) =>
    requireDualGate().saveDecision(recordId, disputeChoice),
  );

  handle('workbench:delete-gate-history', (_ev, recordId) =>
    requireDualGate().deleteHistory(recordId),
  );

  handle('workbench:get-audit-log', async (_ev, { limit, repo } = {}) => {
    const id = await checkedAccountId();
    const result = new AuditLog(path.join(app.getPath('userData'), 'audit-accounts', id)).read(limit, repo);
    return { ...result, notice: '仅显示当前账号已绑定的本地记录，不含未绑定会话的安全事件；本地 JSONL 可被本机用户修改，不是防篡改凭证。' };
  });
}

function startPatrolScheduler() {
  patrolScheduler = createPatrolScheduler({
    intervalMs: 30 * 60 * 1000,
    isBlocked: () => Boolean(accountStopped || quitting),
    getEngine: () => agentEngine,
    readSettings: (hours) => readBetaSettings(app.getPath('userData'), hours),
    fetchPatrol: () => bridgeJson('/api/patrol'),
    validatePatrol: (value) => validateBridgePayload('patrol', value),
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
  dualGateEngine = beta.allowDualGate ? new DualGateEngine(userDataDir, agentEngine, BRIDGE_BASE, BRIDGE_SESSION_TOKEN) : null;
  loadPrefs();
  nativeTheme.themeSource = getEffectiveColorMode();
  registerIpc();
  try {
    await ensureBridgeService();
  } catch (err) {
    if (err && err.bridgeStderrTail) console.error('Bridge startup stderr:', err.bridgeStderrTail);
    if (betaSmokeDir) { console.error('BETA_SMOKE_FAILED:', err.message); app.exit(1); }
    else { dialog.showErrorBox('无法启动只读 Beta', err.message); app.quit(); }
    return;
  }
  createWindow();
  applyColorMode();
  if (!isSmokeMode) {
    startPatrolScheduler();
  }

  if (betaSmokeDir) {
    try {
      const { runBetaSmoke } = await import('./scripts/smoke-beta-driver.mjs');
      await runBetaSmoke(mainWindow, betaSmokeDir);
      app.quit();
    } catch (err) {
      console.error('BETA_SMOKE_FAILED:', err.message);
      app.exit(1);
    }
  }
});

app.on('before-quit', () => {
  quitting = true;
  patrolScheduler?.stop();
  patrolScheduler = null;
  savePrefsSoon.flush();
  try {
    fs.rmSync(path.join(app.getPath('userData'), '.bridge-session-token'), { force: true });
  } catch {
    // Ignore token cleanup errors
  }
  try {
    dualGateEngine?.abortRun();
  } catch {
    // Ignore abort cleanup errors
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
