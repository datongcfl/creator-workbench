const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readJson, writeJson, isRecord, renameWithRetry } = require('./guarded-json');

const TASK_TYPES = Object.freeze([
  'patrol_plan',
  'patrol_summary',
  'parts_search_terms',
  'parts_eval',
  'inbox_review',
  'model_test',
]);

const TRACE_STATUSES = Object.freeze(['ok', 'fallback', 'error', 'aborted']);

const LIMITS = Object.freeze({
  systemPromptPreview: 1000,
  inputSummary: 4000,
  rawOutput: 8000,
  stderrPreview: 2000,
  parsedSummary: 500,
  error: 1000,
  providerTarget: 300,
});

const MAX_TRACE_BYTES = 1024 * 1024;
const MAX_TRACE_ENTRIES = 120;
const TRIM_KEEP_ENTRIES = 60;

const ACCOUNT_ID_RE = /^[1-9][0-9]*$/;
const REPO_KEY_RE = /^repo:[1-9][0-9]*$/;

function redactSensitiveText(value, maxLen = 8000) {
  let text = value == null ? '' : String(value);
  const patterns = [
    [/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, '[REDACTED]'],
    [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/gi, '[REDACTED]'],
    [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/gi, '[REDACTED]'],
    [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/gi, '[REDACTED]'],
    [/\bAIza[A-Za-z0-9_-]{20,}\b/gi, '[REDACTED]'],
    [/((?:api[_-]?key|session[_-]?token|write[_-]?token|authorization)\s*[:=]\s*["']?)[^\s"',;]{8,}/gi, '$1[REDACTED]'],
  ];
  for (const [pattern, replacement] of patterns) {
    text = text.replace(pattern, replacement);
  }
  if (Number.isSafeInteger(maxLen) && maxLen >= 0 && text.length > maxLen) {
    return `${text.slice(0, maxLen)}…（已截断）`;
  }
  return text;
}

function requireAccountId(accountId) {
  const id = typeof accountId === 'number' && Number.isSafeInteger(accountId)
    ? String(accountId)
    : String(accountId ?? '').trim();
  if (!ACCOUNT_ID_RE.test(id)) throw new Error('账号 ID 无效，已拒绝访问 AI 调用轨迹');
  return id;
}

function accountTracesPath(userDataDir, accountId) {
  const id = requireAccountId(accountId);
  return path.join(userDataDir, 'workbench-memory-accounts', id, 'ai-traces.jsonl');
}

function machineTracesPath(userDataDir) {
  return path.join(userDataDir, 'ai-traces-machine.jsonl');
}

function clipRedacted(value, limit) {
  return redactSensitiveText(value, limit);
}

function normalizeTraceEntry(entry) {
  if (!isRecord(entry)) throw new Error('AI 调用轨迹条目无效');
  const taskType = TASK_TYPES.includes(entry.taskType) ? entry.taskType : null;
  if (!taskType) throw new Error('AI 调用轨迹任务类型无效');
  const status = TRACE_STATUSES.includes(entry.status) ? entry.status : null;
  if (!status) throw new Error('AI 调用轨迹状态无效');
  const startedAt = typeof entry.startedAt === 'string' && entry.startedAt ? entry.startedAt : new Date().toISOString();
  const finishedAt = typeof entry.finishedAt === 'string' && entry.finishedAt ? entry.finishedAt : startedAt;
  const durationMs = Number.isFinite(Number(entry.durationMs))
    ? Math.max(0, Math.round(Number(entry.durationMs)))
    : Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt) || 0);
  const rawAccountId = entry.accountId == null || entry.accountId === ''
    ? null
    : requireAccountId(entry.accountId);
  const id = typeof entry.id === 'string' && /^tr_[A-Za-z0-9_]{4,80}$/.test(entry.id)
    ? entry.id
    : `tr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const text = (value, key) => clipRedacted(value == null ? '' : value, LIMITS[key]);
  const repoKey = typeof entry.repoKey === 'string' && REPO_KEY_RE.test(entry.repoKey) ? entry.repoKey : null;
  return {
    id,
    taskType,
    taskLabel: clipRedacted(entry.taskLabel || taskType, 120),
    accountId: rawAccountId,
    repoKey,
    repoName: clipRedacted(entry.repoName || '', 160),
    providerId: clipRedacted(entry.providerId || '', 128) || null,
    providerName: clipRedacted(entry.providerName || '', 160) || null,
    providerKind: entry.providerKind === 'cli' || entry.providerKind === 'api' ? entry.providerKind : null,
    providerTarget: clipRedacted(entry.providerTarget || '', LIMITS.providerTarget) || '',
    status,
    startedAt,
    finishedAt,
    durationMs,
    systemPromptPreview: text(entry.systemPromptPreview, 'systemPromptPreview'),
    inputSummary: text(entry.inputSummary, 'inputSummary'),
    rawOutput: text(entry.rawOutput, 'rawOutput'),
    stderrPreview: text(entry.stderrPreview, 'stderrPreview'),
    parsedSummary: text(entry.parsedSummary, 'parsedSummary'),
    error: entry.error == null || entry.error === '' ? null : clipRedacted(entry.error, LIMITS.error),
  };
}

function toTraceSummary(entry) {
  const normalized = entry && entry.taskType && entry.status ? normalizeTraceEntry(entry) : entry;
  return {
    id: normalized.id,
    taskType: normalized.taskType,
    taskLabel: normalized.taskLabel,
    accountId: normalized.accountId,
    repoKey: normalized.repoKey,
    repoName: normalized.repoName,
    providerId: normalized.providerId,
    providerName: normalized.providerName,
    providerKind: normalized.providerKind,
    providerTarget: normalized.providerTarget,
    status: normalized.status,
    startedAt: normalized.startedAt,
    finishedAt: normalized.finishedAt,
    durationMs: normalized.durationMs,
    parsedSummary: normalized.parsedSummary,
    error: normalized.error,
  };
}

function readTraceFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return { entries: [], parseErrorCount: 0, bytes: 0 };
    throw err;
  }
  const entries = [];
  let parseErrorCount = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (!isRecord(parsed) || !TASK_TYPES.includes(parsed.taskType) || !TRACE_STATUSES.includes(parsed.status)) {
        parseErrorCount += 1;
        continue;
      }
      entries.push(parsed);
    } catch {
      parseErrorCount += 1;
    }
  }
  return { entries, parseErrorCount, bytes: Buffer.byteLength(raw, 'utf8') };
}

function atomicWriteTraceFile(file, entries) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  const payload = entries.map((entry) => JSON.stringify(entry)).join('\n') + (entries.length ? '\n' : '');
  try {
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    renameWithRetry(temp, file);
  } finally {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch {
      // Preserve the primary error.
    }
  }
}

function traceFileFor(userDataDir, accountId) {
  return accountId == null ? machineTracesPath(userDataDir) : accountTracesPath(userDataDir, accountId);
}

const AiTraceStore = {
  appendTrace(userDataDir, entry) {
    const normalized = normalizeTraceEntry(entry);
    const file = traceFileFor(userDataDir, normalized.accountId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = `${JSON.stringify(normalized)}\n`;
    fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
    const after = readTraceFile(file);
    if (after.bytes > MAX_TRACE_BYTES || after.entries.length > MAX_TRACE_ENTRIES) {
      const kept = after.entries.slice(-TRIM_KEEP_ENTRIES).map((item) => {
        try {
          return normalizeTraceEntry(item);
        } catch {
          return item;
        }
      });
      atomicWriteTraceFile(file, kept);
    }
    return toTraceSummary(normalized);
  },

  listTraces(userDataDir, options = {}) {
    const {
      accountId = null,
      limit = 30,
      taskType = null,
      status = null,
      includeMachine = true,
    } = options || {};
    const files = [];
    if (accountId != null && accountId !== '') files.push(accountTracesPath(userDataDir, accountId));
    if (includeMachine) files.push(machineTracesPath(userDataDir));
    const entries = [];
    let parseErrorCount = 0;
    for (const file of files) {
      const result = readTraceFile(file);
      entries.push(...result.entries);
      parseErrorCount += result.parseErrorCount;
    }
    const filtered = entries.filter((entry) => {
      if (taskType && entry.taskType !== taskType) return false;
      if (status && entry.status !== status) return false;
      return true;
    });
    filtered.sort((a, b) => {
      const ta = Date.parse(a.startedAt) || 0;
      const tb = Date.parse(b.startedAt) || 0;
      return tb - ta;
    });
    const max = Math.max(1, Math.min(200, Number.isSafeInteger(Number(limit)) ? Number(limit) : 30));
    return {
      items: filtered.slice(0, max).map((entry) => {
        try {
          return toTraceSummary(entry);
        } catch {
          return entry;
        }
      }),
      parseErrorCount,
    };
  },

  getTraceDetail(userDataDir, id, options = {}) {
    const traceId = String(id || '').trim();
    if (!traceId) return null;
    const { accountId = null, includeMachine = true } = options || {};
    const files = [];
    if (accountId != null && accountId !== '') files.push(accountTracesPath(userDataDir, accountId));
    if (includeMachine) files.push(machineTracesPath(userDataDir));
    for (const file of files) {
      const { entries } = readTraceFile(file);
      const found = entries.find((entry) => entry.id === traceId);
      if (found) {
        try {
          return normalizeTraceEntry(found);
        } catch {
          return found;
        }
      }
    }
    return null;
  },
};

const DIAGNOSTICS_VERSION = 1;

const POLICY_KEYS = Object.freeze([
  'readOnly',
  'allowGitHubWrites',
  'allowModels',
  'allowDualGate',
  'allowMcp',
  'allowOutboundReadOnlyMcp',
]);

function isIsoOrNull(value) {
  return value === null || (typeof value === 'string' && !Number.isNaN(Date.parse(value)));
}

function isNonNegativeInt(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function hasOnlyKeys(value, allowed) {
  const keys = Object.keys(value);
  return keys.length <= allowed.length && keys.every((key) => allowed.includes(key));
}

function validDiagnostics(value) {
  if (!isRecord(value)) return false;
  if (!hasOnlyKeys(value, [
    'version', 'updatedAt', 'appVersion', 'appRunning', 'policy', 'account',
    'models', 'memorySummary', 'recentErrors',
  ])) return false;
  if (value.version !== DIAGNOSTICS_VERSION) return false;
  if (typeof value.updatedAt !== 'string' || Number.isNaN(Date.parse(value.updatedAt))) return false;
  if (typeof value.appVersion !== 'string' || !value.appVersion || value.appVersion.length > 80) return false;
  if (typeof value.appRunning !== 'boolean') return false;
  if (!isRecord(value.policy) || !hasOnlyKeys(value.policy, POLICY_KEYS)) return false;
  if (!POLICY_KEYS.every((key) => typeof value.policy[key] === 'boolean')) return false;
  const account = value.account;
  if (!isRecord(account) || !hasOnlyKeys(account, ['bound', 'accountId', 'owner', 'stopped'])) return false;
  if (typeof account.bound !== 'boolean' || typeof account.stopped !== 'boolean') return false;
  if (account.accountId !== null && (typeof account.accountId !== 'string' || !ACCOUNT_ID_RE.test(account.accountId))) return false;
  if (typeof account.owner !== 'string' || account.owner.length > 100) return false;
  if (account.stopped && (account.bound || account.accountId !== null || account.owner !== '')) return false;

  const models = value.models;
  if (!isRecord(models) || !hasOnlyKeys(models, [
    'activeId', 'activeName', 'activeKind', 'callsToday', 'dailyLimit',
    'lastPatrolAt', 'readError', 'providers',
  ])) return false;
  if (models.activeId !== null && (typeof models.activeId !== 'string' || models.activeId.length > 128)) return false;
  if (models.activeName !== null && (typeof models.activeName !== 'string' || models.activeName.length > 160)) return false;
  if (models.activeKind !== null && models.activeKind !== 'api' && models.activeKind !== 'cli') return false;
  if (!isNonNegativeInt(models.callsToday) || !isNonNegativeInt(models.dailyLimit)) return false;
  if (!isIsoOrNull(models.lastPatrolAt)) return false;
  if (models.readError !== null && (typeof models.readError !== 'string' || models.readError.length > 1000)) return false;
  if (!Array.isArray(models.providers) || models.providers.length > 50) return false;
  for (const provider of models.providers) {
    if (!isRecord(provider) || !hasOnlyKeys(provider, [
      'id', 'name', 'kind', 'preset', 'model', 'command', 'target', 'hasKey',
    ])) return false;
    if (typeof provider.id !== 'string' || !provider.id || provider.id.length > 128) return false;
    if (typeof provider.name !== 'string' || provider.name.length > 160) return false;
    if (provider.kind !== 'api' && provider.kind !== 'cli') return false;
    if (typeof provider.preset !== 'string' || provider.preset.length > 80) return false;
    if (typeof provider.model !== 'string' || provider.model.length > 160) return false;
    if (typeof provider.command !== 'string' || provider.command.length > 200) return false;
    if (typeof provider.target !== 'string' || provider.target.length > 300) return false;
    if (typeof provider.hasKey !== 'boolean') return false;
  }

  const memory = value.memorySummary;
  if (!isRecord(memory) || !hasOnlyKeys(memory, [
    'managedRepoCount', 'activeJobCount', 'guardrailCount', 'activeRuleCount',
    'partsCatalogCount', 'baselineCapturedAt',
  ])) return false;
  for (const key of ['managedRepoCount', 'activeJobCount', 'guardrailCount', 'activeRuleCount', 'partsCatalogCount']) {
    if (!isNonNegativeInt(memory[key])) return false;
  }
  if (!isIsoOrNull(memory.baselineCapturedAt)) return false;

  if (!Array.isArray(value.recentErrors) || value.recentErrors.length > 20) return false;
  for (const entry of value.recentErrors) {
    if (!isRecord(entry) || !hasOnlyKeys(entry, ['at', 'source', 'message'])) return false;
    if (typeof entry.at !== 'string' || Number.isNaN(Date.parse(entry.at))) return false;
    if (typeof entry.source !== 'string' || !entry.source || entry.source.length > 80) return false;
    if (typeof entry.message !== 'string' || entry.message.length > 500) return false;
  }
  return true;
}

function runtimeDiagnosticsPath(userDataDir) {
  return path.join(userDataDir, 'runtime-diagnostics.json');
}

function emptyPolicy() {
  return {
    readOnly: true,
    allowGitHubWrites: false,
    allowModels: true,
    allowDualGate: false,
    allowMcp: false,
    allowOutboundReadOnlyMcp: true,
  };
}

function emptyMemorySummary() {
  return {
    managedRepoCount: 0,
    activeJobCount: 0,
    guardrailCount: 0,
    activeRuleCount: 0,
    partsCatalogCount: 0,
    baselineCapturedAt: null,
  };
}

function emptyRuntimeDiagnostics(appVersion = '') {
  return {
    version: DIAGNOSTICS_VERSION,
    updatedAt: new Date().toISOString(),
    appVersion: String(appVersion || 'unknown').slice(0, 80),
    appRunning: true,
    policy: emptyPolicy(),
    account: { bound: false, accountId: null, owner: '', stopped: false },
    models: {
      activeId: null,
      activeName: null,
      activeKind: null,
      callsToday: 0,
      dailyLimit: 0,
      lastPatrolAt: null,
      readError: null,
      providers: [],
    },
    memorySummary: emptyMemorySummary(),
    recentErrors: [],
  };
}

function readRuntimeDiagnostics(userDataDir) {
  const file = runtimeDiagnosticsPath(userDataDir);
  try {
    return readJson(file, null, validDiagnostics);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function writeRuntimeDiagnostics(userDataDir, diagnostics) {
  const copy = {
    ...diagnostics,
    version: DIAGNOSTICS_VERSION,
    updatedAt: new Date().toISOString(),
    policy: { ...emptyPolicy(), ...(diagnostics?.policy || {}) },
    account: {
      bound: Boolean(diagnostics?.account?.bound),
      accountId: diagnostics?.account?.accountId == null ? null : String(diagnostics.account.accountId),
      owner: String(diagnostics?.account?.owner || ''),
      stopped: Boolean(diagnostics?.account?.stopped),
    },
    memorySummary: { ...emptyMemorySummary(), ...(diagnostics?.memorySummary || {}) },
    recentErrors: Array.isArray(diagnostics?.recentErrors) ? diagnostics.recentErrors : [],
  };
  const redacted = JSON.parse(JSON.stringify(copy, (key, val) => {
    if (key === 'providers' || key === 'recentErrors') return val;
    return typeof val === 'string' ? redactSensitiveText(val, 4000) : val;
  }));
  if (redacted.account.stopped) {
    redacted.account = { bound: false, accountId: null, owner: '', stopped: true };
    redacted.memorySummary = emptyMemorySummary();
  }
  if (!validDiagnostics(redacted)) throw new Error('运行态诊断快照结构无效，已拒绝写入');
  const file = runtimeDiagnosticsPath(userDataDir);
  // writeJson validates the existing file before replacing it. A corrupt
  // diagnostics file must not block startup, so move it aside once.
  try {
    readJson(file, null, validDiagnostics);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      try { fs.renameSync(file, `${file}.corrupt.bak`); } catch { /* best effort */ }
    }
  }
  writeJson(file, redacted, validDiagnostics);
  return redacted;
}

module.exports = {
  redactSensitiveText,
  toTraceSummary,
  AiTraceStore,
  TASK_TYPES,
  TRACE_STATUSES,
  LIMITS,
  MAX_TRACE_BYTES,
  MAX_TRACE_ENTRIES,
  TRIM_KEEP_ENTRIES,
  accountTracesPath,
  machineTracesPath,
  runtimeDiagnosticsPath,
  DIAGNOSTICS_VERSION,
  validDiagnostics,
  emptyRuntimeDiagnostics,
  emptyPolicy,
  emptyMemorySummary,
  readRuntimeDiagnostics,
  writeRuntimeDiagnostics,
  requireAccountId,
};
