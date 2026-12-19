import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const policy = require('./beta-policy.js');
if (!policy.allowOutboundReadOnlyMcp) {
  process.stderr.write('当前版本未启用对外只读诊断 MCP；未读取本地工作台数据。\n');
  process.exit(1);
}

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const { readJson, renameWithRetry } = require('./guarded-json.js');
const { readAccountRepoMeta } = require('./account-repo-meta.js');
const { effectiveMcpAuthorization } = require('./access-boundary.js');
const {
  readMemoryFile,
  indexedRepoPrivacy,
  writeMemoryFile,
  readAccountMemory,
  savePartCatalogItem,
  saveRepoGuardrail,
  isValidRepoKey,
  isValidGuardrailKey,
  isValidFullName,
  isValidPartUrl,
  PART_STANCES,
  GATE_LEVELS,
  SCOPES,
  PRIORITIES,
} = require('./account-memory.js');
const { createPartIntegrationJob, createManualWorkOrder } = require('./patrol-planner.js');
const { scanLocalRepository } = require('./repo-local-scanner.js');
const { dependencyNames } = require('./parts-advisor.js');
const partsSearchCore = require('./parts-search-core.js');
const { AuditLog } = require('./audit-log.js');
const {
  AiTraceStore,
  TASK_TYPES,
  TRACE_STATUSES,
  redactSensitiveText,
  runtimeDiagnosticsPath,
  validDiagnostics,
  emptyRuntimeDiagnostics,
} = require('./ai-trace.js');

let PACKAGE_VERSION = 'unknown';
try {
  PACKAGE_VERSION = require('./package.json').version || PACKAGE_VERSION;
} catch {
  try {
    PACKAGE_VERSION = require('../app/package.json').version || PACKAGE_VERSION;
  } catch {
    // A standalone copy without either package manifest cannot identify its build version.
  }
}

const ACCOUNT_ID_RE = /^[1-9][0-9]*$/;
const REPO_KEY_RE = /^repo:[1-9][0-9]*$/;
const BOUND_ACCOUNT_ERROR = '当前工作台未绑定有效账号或已因切号停服，已拒绝读取账号数据';
const LOCAL_ACTION_DISABLED_ERROR = 'MCP 本地动作授权未开启：请在桌面端「接入 → 边界与数据」开启后重试';
const MCP_ACTION_LOG_MAX_BYTES = 512 * 1024;
const MCP_ACTION_LOG_MAX_ENTRIES = 200;
const MCP_ACTION_LOG_KEEP_ENTRIES = 100;

function resolveUserDataDir() {
  if (process.env.WORKBENCH_USER_DATA) {
    return process.env.WORKBENCH_USER_DATA;
  }
  const appName = 'glance-github-workbench';
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), appName);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), appName);
}

const USER_DATA_DIR = resolveUserDataDir();

const SENSITIVE_KEY_RE = /^(?:api[_-]?key|api[_-]?key[_-]?encrypted|authorization|session[_-]?token|write[_-]?token|token|password|secret|client[_-]?secret)$/i;

function redactDeep(value) {
  if (typeof value === 'string') return redactSensitiveText(value, 20000);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(key)) continue;
      out[key] = redactDeep(item);
    }
    return out;
  }
  return value;
}

function readDiagnosticsSnapshot() {
  const missingNotice = '运行态诊断快照尚未生成：工作台可能尚未启动，或 WORKBENCH_USER_DATA 指向了未初始化的数据目录。';
  try {
    const parsed = readJson(runtimeDiagnosticsPath(USER_DATA_DIR), null, validDiagnostics);
    if (parsed) return { diagnostics: parsed, status: 'ok', notice: null };
  } catch (err) {
    if (err?.code === 'CONFIG_READ_FAILED') {
      return {
        diagnostics: emptyRuntimeDiagnostics(PACKAGE_VERSION),
        status: 'corrupt',
        notice: '运行态诊断快照文件损坏或结构无效，已拒绝读取；请重启工作台，或检查并备份 runtime-diagnostics.json。',
      };
    }
    if (err?.code !== 'ENOENT') throw err;
  }
  return {
    diagnostics: emptyRuntimeDiagnostics(PACKAGE_VERSION),
    status: 'missing',
    notice: missingNotice,
  };
}

function resolveBoundAccountId() {
  let diagnostics;
  try {
    diagnostics = readJson(runtimeDiagnosticsPath(USER_DATA_DIR), null, validDiagnostics);
  } catch {
    throw new Error(BOUND_ACCOUNT_ERROR);
  }
  if (!diagnostics || !diagnostics.account ||
      diagnostics.account.stopped === true ||
      diagnostics.account.bound !== true ||
      typeof diagnostics.account.accountId !== 'string' ||
      !ACCOUNT_ID_RE.test(diagnostics.account.accountId)) {
    throw new Error(BOUND_ACCOUNT_ERROR);
  }
  return diagnostics.account.accountId;
}

function requireLocalActionAuth() {
  if (policy.allowOutboundLocalMcpActions !== true) {
    throw new Error('当前发行策略未启用 MCP 本地动作');
  }
  const snapshot = readDiagnosticsSnapshot();
  const diagnostics = snapshot.diagnostics;
  if (snapshot.status !== 'ok' || !diagnostics.account ||
      diagnostics.account.stopped === true ||
      diagnostics.account.bound !== true ||
      typeof diagnostics.account.accountId !== 'string' ||
      !ACCOUNT_ID_RE.test(diagnostics.account.accountId)) {
    throw new Error(BOUND_ACCOUNT_ERROR);
  }
  if (!effectiveMcpAuthorization(USER_DATA_DIR, diagnostics, policy)) {
    throw new Error(LOCAL_ACTION_DISABLED_ERROR);
  }
  return diagnostics.account.accountId;
}

function parseLimit(value, fallback, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(max, Math.trunc(n)));
}

function clip(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function mcpActionsLogPath(accountId) {
  if (!ACCOUNT_ID_RE.test(String(accountId || ''))) throw new Error('账号 ID 无效');
  return path.join(USER_DATA_DIR, 'workbench-memory-accounts', String(accountId), 'mcp-actions.jsonl');
}

function readMcpActionEntries(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) entries.push(parsed);
    } catch {
      // Skip corrupt audit lines; audit must never break local actions.
    }
  }
  return entries;
}

function atomicWriteActionsLog(file, entries) {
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
    try { if (fs.existsSync(temp)) fs.unlinkSync(temp); } catch { /* preserve primary error */ }
  }
}

function appendMcpAction(accountId, record) {
  const file = mcpActionsLogPath(accountId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const entry = {
    id: `mcp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    at: new Date().toISOString(),
    tool: clip(record.tool, 80),
    caller: clip(record.caller || 'External MCP Agent', 160),
    repoKey: typeof record.repoKey === 'string' && REPO_KEY_RE.test(record.repoKey) ? record.repoKey : null,
    target: clip(record.target, 300),
    ok: record.ok === true,
    error: record.error ? clip(redactSensitiveText(record.error, 500), 500) : null,
  };
  const line = `${JSON.stringify(entry)}\n`;
  fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
  const stat = fs.statSync(file);
  let entries = readMcpActionEntries(file);
  if (entries.length > MCP_ACTION_LOG_MAX_ENTRIES || stat.size > MCP_ACTION_LOG_MAX_BYTES) {
    entries = entries.slice(-MCP_ACTION_LOG_KEEP_ENTRIES);
    while (entries.length > 1 && Buffer.byteLength(entries.map((e) => JSON.stringify(e)).join('\n'), 'utf8') > MCP_ACTION_LOG_MAX_BYTES) {
      entries.shift();
    }
    atomicWriteActionsLog(file, entries);
  }
  return entry;
}

async function withLocalActionAudit(accountId, tool, input, work) {
  const caller = clip(input?.caller || 'External MCP Agent', 160);
  try {
    const result = await work();
    const meta = result && typeof result === 'object' ? result.auditMeta || {} : {};
    appendMcpAction(accountId, {
      tool,
      caller,
      repoKey: meta.repoKey || null,
      target: meta.target || '',
      ok: true,
      error: null,
    });
    if (result && typeof result === 'object' && 'auditMeta' in result) {
      const { auditMeta, ...rest } = result;
      return rest;
    }
    return result;
  } catch (err) {
    const meta = err && typeof err === 'object' ? err.auditMeta || {} : {};
    try {
      appendMcpAction(accountId, {
        tool,
        caller,
        repoKey: meta.repoKey || (typeof input?.repoKey === 'string' && REPO_KEY_RE.test(input.repoKey) ? input.repoKey : null),
        target: meta.target || (typeof input?.fullName === 'string' ? input.fullName : (typeof input?.scope === 'string' ? input.scope : '')),
        ok: false,
        error: err?.message || '本地动作失败',
      });
    } catch { /* audit failure must not hide the action error */ }
    throw err;
  }
}

const TOOLS = [
  {
    name: 'workbench_get_diagnostics',
    description: 'Read the redacted runtime diagnostics snapshot (policy, account binding state, MCP local action authorization, active model, memory summary, recent errors).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'workbench_list_ai_traces',
    description: 'List recent redacted AI call traces for the currently bound account (summaries only, newest first).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum entries to return (1-100, default 30)' },
        taskType: { type: 'string', enum: [...TASK_TYPES], description: 'Optional task type filter' },
        status: { type: 'string', enum: [...TRACE_STATUSES], description: 'Optional status filter' },
        includeMachine: { type: 'boolean', description: 'Include machine-level model test traces (default true)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_get_ai_trace_detail',
    description: 'Read one complete redacted AI call trace (input summary, prompt preview, raw output, stderr, error) for the bound account.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Trace ID returned by workbench_list_ai_traces' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_list_work_orders',
    description: 'List unified maintenance work orders from the bound account local memory (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Optional work order status filter' },
        repoKey: { type: 'string', description: 'Optional repository key filter, e.g. repo:123' },
        category: { type: 'string', enum: ['deps', 'bugfix', 'feature', 'hygiene'], description: 'Optional category filter' },
        origin: { type: 'string', enum: ['patrol', 'parts', 'manual'], description: 'Optional work order origin filter' },
        limit: { type: 'number', description: 'Maximum entries to return (1-300, default 100)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_get_guardrails_and_rules',
    description: 'Read active repository guardrails and noise-suppression rules from the bound account local memory.',
    inputSchema: {
      type: 'object',
      properties: {
        repoKey: { type: 'string', description: 'Optional repository key filter, e.g. repo:123 (includes global guardrails and wildcard rules)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_list_parts_catalog',
    description: 'List the bound account personal open-source parts catalog (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional case-insensitive filter on fullName, description, tags or note' },
        stance: { type: 'string', enum: ['preferred', 'watch', 'avoid'], description: 'Optional stance filter' },
        limit: { type: 'number', description: 'Maximum entries to return (1-300, default 100)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_list_repos_meta',
    description: 'Read repository index metadata (name/language), local notes, statuses, pinned flags, bound local folder paths and managed patrol policies for the bound account.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional keyword filter over repo key, name, language, note, local path, status and policy' },
        onlyManaged: { type: 'boolean', description: 'Only return repositories whose managed patrol contract is enabled' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_get_audit_log',
    description: 'Read local audited GitHub write attempts for the bound account (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum records to return (1-100, default 20)' },
        repo: { type: 'string', description: 'Optional repository name filter' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_search_parts',
    description: 'Search public GitHub repositories for reusable open-source parts using the shared read-only parts search core (no GitHub writes, no bridge token).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search need or technical keywords (1-120 chars)' },
        repoKey: { type: 'string', description: 'Optional target repository key, e.g. repo:123' },
        language: { type: 'string', description: 'Optional primary language filter' },
        minStars: { type: 'number', description: 'Optional minimum stars (default ladder starts at 100)' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_save_part_catalog_item',
    description: 'Local action (requires explicit desktop authorization): create or update a personal parts catalog entry. Deletion is permanently forbidden; existing notes are preserved and appended by default.',
    inputSchema: {
      type: 'object',
      properties: {
        fullName: { type: 'string', description: 'owner/repo' },
        url: { type: 'string', description: 'https://github.com/owner/repo' },
        description: { type: 'string' },
        language: { type: 'string' },
        licenseName: { type: 'string' },
        safeLicense: { type: 'boolean' },
        stance: { type: 'string', enum: [...PART_STANCES] },
        tags: { type: 'array', items: { type: 'string' } },
        note: { type: 'string' },
        appendNote: { type: 'boolean', description: 'Preserve existing note and append new note (default true)' },
        removeAdoptedRepos: { type: 'array', items: { type: 'string' } },
        caller: { type: 'string' },
      },
      required: ['fullName', 'url', 'stance'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_create_work_order',
    description: 'Local action (requires explicit desktop authorization): create a new ready L0 proposal work order for a known, non-archived repository. Terminal status changes are permanently forbidden.',
    inputSchema: {
      type: 'object',
      properties: {
        repoKey: { type: 'string', description: 'Known repository key from repos-index.json, e.g. repo:123' },
        origin: { type: 'string', enum: ['parts', 'manual'] },
        gateLevel: { type: 'string', enum: [...GATE_LEVELS] },
        caller: { type: 'string' },
        part: {
          type: 'object',
          properties: {
            fullName: { type: 'string' },
            url: { type: 'string' },
            licenseName: { type: 'string' },
            stance: { type: 'string', enum: [...PART_STANCES] },
          },
          required: ['fullName', 'url'],
        },
        goal: { type: 'string' },
        category: { type: 'string', enum: [...SCOPES] },
        priority: { type: 'string', enum: [...PRIORITIES] },
        title: { type: 'string' },
        rationale: { type: 'string' },
        proposedSteps: { type: 'array', items: { type: 'string' } },
      },
      required: ['repoKey', 'origin'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_add_guardrail',
    description: 'Local action (requires explicit desktop authorization): add a new maintenance guardrail (source=mcp). Deleting or disabling existing guardrails is permanently forbidden.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', description: 'global or repo:<id>' },
        rule: { type: 'string', description: 'Guardrail text (1-500 chars)' },
        caller: { type: 'string' },
      },
      required: ['scope', 'rule'],
      additionalProperties: false,
    },
  },
];

const LOCAL_ACTION_TOOLS = new Set([
  'workbench_save_part_catalog_item',
  'workbench_create_work_order',
  'workbench_add_guardrail',
]);
const READ_ONLY_TOOL_COUNT = TOOLS.length - LOCAL_ACTION_TOOLS.size;

function assertRepoKey(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !REPO_KEY_RE.test(value.trim())) {
    throw new Error('repoKey 必须为 repo:<正整数> 格式');
  }
  return value.trim();
}

function assertAllowedKeys(input, allowed, errorMessage) {
  const keys = Object.keys(input || {});
  if (keys.some((key) => !allowed.includes(key))) throw new Error(errorMessage);
}

async function ghApiJson(args, options = {}) {
  const timeoutMs = Number(options?.timeoutMs) > 0 ? Number(options.timeoutMs) : 10000;
  const { stdout } = await execFileAsync('gh', args, {
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
    env: { ...process.env, GH_HOST: 'github.com' },
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  try { return JSON.parse(stdout); }
  catch { throw new Error('GitHub 返回不是有效 JSON'); }
}

function partCatalogView(entry) {
  if (!entry) return null;
  return {
    fullName: entry.fullName,
    stance: entry.stance,
    note: entry.note,
    tags: [...entry.tags],
    adoptedInRepos: [...entry.adoptedInRepos],
  };
}

async function executeSearchParts(input) {
  const accountId = resolveBoundAccountId();
  assertAllowedKeys(input, ['query', 'repoKey', 'language', 'minStars'], 'workbench_search_parts 包含不支持的字段');
  if (typeof input.query !== 'string' || !input.query.trim() || input.query.trim().length > 120) {
    throw new Error('query 必须为 1~120 字的字符串');
  }
  const repoKey = assertRepoKey(input.repoKey);
  if (input.language !== undefined && (typeof input.language !== 'string' || input.language.length > 60)) {
    throw new Error('language 无效');
  }
  let minStars = 100;
  if (input.minStars !== undefined) {
    if (!Number.isFinite(Number(input.minStars)) || Number(input.minStars) < 0 || Number(input.minStars) > 1000000) {
      throw new Error('minStars 无效');
    }
    minStars = Math.floor(Number(input.minStars));
  }
  const memory = readAccountMemory(USER_DATA_DIR, accountId);
  const catalogItems = Array.isArray(memory.parts?.items) ? memory.parts.items : [];
  const catalogMap = new Map(catalogItems.map((item) => [item.fullName.toLowerCase(), item]));
  const indexItems = Array.isArray(memory.reposIndex?.items) ? memory.reposIndex.items : [];
  const indexEntry = repoKey ? indexItems.find((item) => item.repoKey === repoKey) || null : null;
  const language = (typeof input.language === 'string' && input.language.trim())
    ? input.language.trim()
    : (indexEntry?.language || '');

  let depNames = new Set();
  if (repoKey) {
    const repoMeta = readAccountRepoMeta(USER_DATA_DIR, accountId) || {};
    const localPath = typeof repoMeta?.[repoKey]?.localPath === 'string' ? repoMeta[repoKey].localPath.trim() : '';
    if (localPath) {
      try {
        const scan = await scanLocalRepository(localPath);
        depNames = dependencyNames(Array.isArray(scan?.dependencies) ? scan.dependencies : []);
      } catch {
        // Local scan is best-effort; search still works without dependency annotations.
      }
    }
  }

  const ladder = await partsSearchCore.searchPartsWithLadder({
    runGhJson: ghApiJson,
    query: input.query.trim(),
    searchTerms: input.query.trim(),
    language,
    minStars,
    timeoutMs: 10000,
  });
  const effectiveQuery = ladder.effectiveQuery || input.query.trim();
  const items = ladder.items.map((item) => {
    const entry = catalogMap.get(item.fullName.toLowerCase()) || null;
    const repoName = item.fullName.split('/')[1]?.toLowerCase() || '';
    const alreadyInDeps = (repoName ? depNames.has(repoName) : false) || depNames.has(`@${item.fullName.toLowerCase()}`);
    return {
      fullName: item.fullName,
      description: item.description,
      language: item.language,
      stars: item.stars,
      starsText: item.starsText,
      updatedText: item.updatedText,
      activeRecently: item.activeRecently,
      licenseName: item.licenseName,
      safeLicense: item.safeLicense,
      url: item.url,
      alreadyInDeps,
      catalogEntry: partCatalogView(entry),
    };
  });
  const truncated = items.length >= 12;
  return {
    accountId,
    effectiveQuery,
    starFloorUsed: ladder.starFloorUsed,
    count: items.length,
    items,
    truncated,
    truncationWarning: truncated ? '配件检索仅显示前 12 项' : null,
  };
}

async function executeLocalAction(name, input) {
  const accountId = requireLocalActionAuth();
  const isCancelled = () => {
    try { return requireLocalActionAuth() !== accountId; } catch { return true; }
  };
  return withLocalActionAudit(accountId, name, input, async () => {
    if (name === 'workbench_save_part_catalog_item') {
      if (Object.hasOwn(input, 'deleteFullName')) {
        throw new Error('MCP 本地动作禁止删除配件库条目');
      }
      assertAllowedKeys(input, [
        'fullName', 'url', 'description', 'language', 'licenseName', 'safeLicense',
        'stance', 'tags', 'note', 'appendNote', 'removeAdoptedRepos', 'caller',
      ], '配件库本地动作包含不支持的字段');
      if (typeof input.fullName !== 'string' || !isValidFullName(input.fullName.trim())) {
        throw new Error('配件仓库名无效');
      }
      if (typeof input.url !== 'string' || !isValidPartUrl(input.url)) {
        throw new Error('配件仓库链接必须为 https://github.com/...');
      }
      if (!PART_STANCES.includes(input.stance)) throw new Error('stance 无效');
      if (Object.hasOwn(input, 'appendNote') && typeof input.appendNote !== 'boolean') {
        throw new Error('appendNote 必须为布尔值');
      }
      const fullName = input.fullName.trim();
      const envelope = readMemoryFile(USER_DATA_DIR, accountId, 'parts');
      const existing = (envelope.items || []).find((item) => item.fullName.toLowerCase() === fullName.toLowerCase()) || null;
      const payload = { ...input };
      delete payload.caller;
      delete payload.appendNote;
      if (Object.hasOwn(payload, 'note') && typeof payload.note !== 'string') throw new Error('配件备注无效');
      if (input.appendNote !== false && typeof payload.note === 'string') {
        if (!payload.note.trim()) {
          // Default append mode must never wipe an existing manual note with an empty update.
          delete payload.note;
        } else {
          const newNote = payload.note.trim();
          const oldNote = existing?.note?.trim() || '';
          if (oldNote) {
            if (oldNote.includes(newNote)) {
              payload.note = oldNote;
            } else {
              const room = 1000 - oldNote.length - 1;
              payload.note = room > 0 ? `${oldNote}\n${newNote.slice(0, room)}` : oldNote;
            }
          } else {
            payload.note = newNote;
          }
        }
      }
      if (Object.hasOwn(input, 'removeAdoptedRepos')) {
        if (!Array.isArray(input.removeAdoptedRepos) || input.removeAdoptedRepos.some((key) => !isValidRepoKey(key))) {
          throw new Error('removeAdoptedRepos 必须为 repo:<id> 数组');
        }
      }
      const items = savePartCatalogItem(USER_DATA_DIR, accountId, payload);
      const item = items.find((entry) => entry.fullName.toLowerCase() === fullName.toLowerCase()) || null;
      return {
        accountId,
        saved: true,
        item,
        totalCount: items.length,
        auditMeta: { repoKey: null, target: fullName },
      };
    }

    if (name === 'workbench_create_work_order') {
      assertAllowedKeys(input, [
        'repoKey', 'origin', 'gateLevel', 'caller', 'part', 'goal',
        'category', 'priority', 'title', 'rationale', 'proposedSteps',
      ], '工单本地动作包含不支持的字段；禁止修改已有工单状态或标记终态');
      const repoKey = assertRepoKey(input.repoKey);
      if (!repoKey) throw new Error('repoKey 为必填项');
      if (input.origin !== 'parts' && input.origin !== 'manual') throw new Error('origin 仅支持 parts 或 manual');
      const gateLevel = input.gateLevel === undefined ? 'standard' : input.gateLevel;
      if (!GATE_LEVELS.includes(gateLevel)) throw new Error('把关等级无效，仅支持 light、standard、strict');
      const index = readMemoryFile(USER_DATA_DIR, accountId, 'reposIndex');
      const repoItem = (index.items || []).find((item) => item.repoKey === repoKey) || null;
      if (!repoItem) throw new Error('未知仓库：repoKey 不存在于当前账号的 repos-index.json');
      const repoMeta = readAccountRepoMeta(USER_DATA_DIR, accountId) || {};
      if (repoMeta?.[repoKey]?.status === 'archived') throw new Error('已归档仓库不可新建工单');
      const repo = { id: repoItem.id, name: repoItem.name };
      const memory = readAccountMemory(USER_DATA_DIR, accountId);
      const policyByRepo = memory.policies?.byRepo?.[repoKey] || null;
      const caller = clip(input.caller || 'External MCP Agent', 160) || 'External MCP Agent';
      const generatedBy = { mode: 'mcp', providerName: caller, providerKind: null, traceId: null };
      let result;
      if (input.origin === 'parts') {
        if (!input.part || typeof input.part !== 'object' || Array.isArray(input.part)) {
          throw new Error('origin=parts 时必须提供 part 对象');
        }
        assertAllowedKeys(input.part, ['fullName', 'url', 'licenseName', 'stance'], '选定配件包含不支持的字段');
        const goal = input.goal == null ? '' : input.goal;
        if (typeof goal !== 'string' || goal.length > 1000) throw new Error('接入目标不能超过 1000 字');
        result = await createPartIntegrationJob({
          userDataDir: USER_DATA_DIR,
          accountId,
          repo,
          repoMeta,
          part: input.part,
          goal,
          gateLevel,
          provider: null,
          getProviderById: null,
          generatedBy,
          isCancelled,
        });
      } else {
        const rationale = input.rationale == null ? '' : input.rationale;
        if (typeof rationale !== 'string') throw new Error('工单背景说明无效');
        result = await createManualWorkOrder({
          userDataDir: USER_DATA_DIR,
          accountId,
          repo,
          repoMeta,
          category: input.category,
          priority: input.priority,
          gateLevel,
          title: input.title,
          rationale,
          proposedSteps: input.proposedSteps,
          preferredProviderId: policyByRepo?.preferredProviderId || null,
          generatedBy,
          isCancelled,
        });
      }
      return {
        accountId,
        created: true,
        deduplicated: Boolean(result.deduplicated),
        job: result.job,
        auditMeta: { repoKey, target: result.job.id },
      };
    }

    if (name === 'workbench_add_guardrail') {
      assertAllowedKeys(input, ['scope', 'rule', 'caller'], '红线本地动作仅允许新增，禁止删除或停用已有红线');
      if (typeof input.scope !== 'string' || !isValidGuardrailKey(input.scope.trim())) {
        throw new Error('scope 必须为 global 或 repo:<id>');
      }
      const scope = input.scope.trim();
      if (scope !== 'global') {
        const index = readMemoryFile(USER_DATA_DIR, accountId, 'reposIndex');
        if (!(index.items || []).some((item) => item.repoKey === scope)) {
          throw new Error('未知仓库：scope 不存在于当前账号的 repos-index.json');
        }
      }
      if (typeof input.rule !== 'string' || !input.rule.trim() || input.rule.trim().length > 500) {
        throw new Error('rule 必须为 1~500 字的字符串');
      }
      const rule = input.rule.trim();
      const saved = saveRepoGuardrail(USER_DATA_DIR, accountId, scope, {
        rule,
        source: 'mcp',
        active: true,
      });
      const list = scope === 'global' ? saved.global : (saved.byRepo?.[scope] || []);
      const entry = [...list].reverse().find((item) => item.rule === rule && item.source === 'mcp') || null;
      return {
        accountId,
        added: true,
        scope,
        entry,
        guardrails: saved,
        auditMeta: { repoKey: scope === 'global' ? null : scope, target: rule },
      };
    }

    throw new Error(`Unknown local action: ${name}`);
  });
}

async function executeTool(name, args = {}) {
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};

  if (name === 'workbench_get_diagnostics') {
    const snapshot = readDiagnosticsSnapshot();
    const localEnabled = snapshot.status === 'ok' && effectiveMcpAuthorization(USER_DATA_DIR, snapshot.diagnostics, policy);
    return {
      ...snapshot.diagnostics,
      appRunning: snapshot.status === 'ok' ? snapshot.diagnostics.appRunning : false,
      snapshotStatus: snapshot.status,
      snapshotNotice: snapshot.notice,
      mcpLocalActionsEnabled: localEnabled,
      mcp: {
        serverName: 'creator-workbench-mcp',
        serverVersion: PACKAGE_VERSION,
        readOnly: !localEnabled,
        toolCount: TOOLS.length,
        readOnlyToolCount: READ_ONLY_TOOL_COUNT,
        localActionToolCount: LOCAL_ACTION_TOOLS.size,
      },
    };
  }

  if (name === 'workbench_list_ai_traces') {
    const accountId = resolveBoundAccountId();
    const taskType = input.taskType == null || input.taskType === '' ? null : input.taskType;
    if (taskType !== null && !TASK_TYPES.includes(taskType)) throw new Error('taskType 无效');
    const status = input.status == null || input.status === '' ? null : input.status;
    if (status !== null && !TRACE_STATUSES.includes(status)) throw new Error('status 无效');
    if (input.includeMachine !== undefined && typeof input.includeMachine !== 'boolean') {
      throw new Error('includeMachine 必须为布尔值');
    }
    const result = AiTraceStore.listTraces(USER_DATA_DIR, {
      accountId,
      limit: parseLimit(input.limit, 30, 100),
      taskType,
      status,
      includeMachine: input.includeMachine !== false,
    });
    return { accountId, ...result };
  }

  if (name === 'workbench_get_ai_trace_detail') {
    const accountId = resolveBoundAccountId();
    if (typeof input.id !== 'string' || !input.id.trim()) throw new Error('id 必须是非空字符串');
    const detail = AiTraceStore.getTraceDetail(USER_DATA_DIR, input.id.trim(), {
      accountId,
      includeMachine: true,
    });
    if (!detail) throw new Error('未找到该 AI 调用轨迹');
    return { accountId, trace: detail };
  }

  if (name === 'workbench_list_work_orders') {
    const accountId = resolveBoundAccountId();
    const repoKey = assertRepoKey(input.repoKey);
    const status = typeof input.status === 'string' && input.status.trim() ? input.status.trim() : null;
    const category = typeof input.category === 'string' && input.category.trim() ? input.category.trim() : null;
    if (category !== null && !['deps', 'bugfix', 'feature', 'hygiene'].includes(category)) {
      throw new Error('category 无效');
    }
    const origin = typeof input.origin === 'string' && input.origin.trim() ? input.origin.trim() : null;
    if (origin !== null && !['patrol', 'parts', 'manual'].includes(origin)) {
      throw new Error('origin 无效');
    }
    const envelope = readMemoryFile(USER_DATA_DIR, accountId, 'jobs');
    const all = Array.isArray(envelope.jobs) ? envelope.jobs : [];
    const filtered = all
      .filter((job) => !status || job.status === status)
      .filter((job) => !repoKey || job.repoKey === repoKey)
      .filter((job) => !category || job.category === category)
      .filter((job) => !origin || (job.origin || 'patrol') === origin)
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
    const limit = parseLimit(input.limit, 100, 300);
    return {
      accountId,
      totalCount: all.length,
      count: filtered.length,
      items: filtered.slice(0, limit),
    };
  }

  if (name === 'workbench_get_guardrails_and_rules') {
    const accountId = resolveBoundAccountId();
    const repoKey = assertRepoKey(input.repoKey);
    const memory = readAccountMemory(USER_DATA_DIR, accountId);
    let guardrails = memory.guardrails || { global: [], byRepo: {} };
    let rules = Array.isArray(memory.rules?.rules) ? memory.rules.rules : [];
    if (repoKey) {
      const global = Array.isArray(guardrails.global) ? guardrails.global : [];
      const repoGuardrails = Array.isArray(guardrails.byRepo?.[repoKey]) ? guardrails.byRepo[repoKey] : [];
      guardrails = {
        global,
        byRepo: repoGuardrails.length ? { [repoKey]: repoGuardrails } : {},
      };
      rules = rules.filter((rule) => rule && (rule.repoKey === repoKey || rule.repoKey === '*'));
    }
    let guardrailCount = 0;
    for (const entry of guardrails.global || []) if (entry?.active) guardrailCount += 1;
    for (const list of Object.values(guardrails.byRepo || {})) {
      for (const entry of Array.isArray(list) ? list : []) if (entry?.active) guardrailCount += 1;
    }
    return {
      accountId,
      guardrails,
      rules,
      counts: {
        guardrailCount,
        ruleCount: rules.length,
      },
    };
  }

  if (name === 'workbench_list_parts_catalog') {
    const accountId = resolveBoundAccountId();
    const envelope = readMemoryFile(USER_DATA_DIR, accountId, 'parts');
    const all = Array.isArray(envelope.items) ? envelope.items : [];
    const stance = typeof input.stance === 'string' && input.stance.trim() ? input.stance.trim() : null;
    if (stance !== null && !['preferred', 'watch', 'avoid'].includes(stance)) {
      throw new Error('stance 无效');
    }
    const q = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
    const filtered = all
      .filter((item) => !stance || item.stance === stance)
      .filter((item) => {
        if (!q) return true;
        const haystack = [
          item.fullName,
          item.description,
          item.note,
          ...(Array.isArray(item.tags) ? item.tags : []),
        ].join('\n').toLowerCase();
        return haystack.includes(q);
      });
    const limit = parseLimit(input.limit, 100, 300);
    return {
      accountId,
      totalCount: all.length,
      count: filtered.length,
      items: filtered.slice(0, limit),
    };
  }

  if (name === 'workbench_list_repos_meta') {
    const accountId = resolveBoundAccountId();
    if (input.onlyManaged !== undefined && typeof input.onlyManaged !== 'boolean') {
      throw new Error('onlyManaged 必须为布尔值');
    }
    const onlyManaged = input.onlyManaged === true;
    const byRepo = readAccountRepoMeta(USER_DATA_DIR, accountId) || {};
    const policies = readMemoryFile(USER_DATA_DIR, accountId, 'policies');
    const policiesByRepo = policies && policies.byRepo && typeof policies.byRepo === 'object' ? policies.byRepo : {};
    const index = readMemoryFile(USER_DATA_DIR, accountId, 'reposIndex');
    const indexByRepo = new Map((index.items || []).map((item) => [item.repoKey, item]));
    const repoKeys = new Set([...Object.keys(byRepo), ...Object.keys(policiesByRepo), ...indexByRepo.keys()]);
    const q = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
    const entries = [...repoKeys]
      .map((repoKey) => {
        const indexed = indexByRepo.get(repoKey) || null;
        return {
          repoKey,
          ...(indexed ? {
            id: indexed.id,
            name: indexed.name,
            language: indexed.language,
            isPrivate: indexedRepoPrivacy(index, indexed),
            description: indexed.description,
          } : {}),
          ...(byRepo[repoKey] || {}),
          policy: policiesByRepo[repoKey] || null,
        };
      })
      .filter((entry) => !onlyManaged || (entry.policy && entry.policy.enabled === true))
      .filter((entry) => {
        if (!q) return true;
        const haystack = [
          entry.repoKey,
          entry.name,
          entry.language,
          entry.description,
          entry.note,
          entry.localPath,
          entry.status,
          entry.policy ? JSON.stringify(entry.policy) : '',
        ].join('\n').toLowerCase();
        return haystack.includes(q);
      });
    return {
      accountId,
      count: entries.length,
      items: entries,
      byRepo: Object.fromEntries(entries.map((entry) => {
        const { repoKey, ...meta } = entry;
        return [repoKey, meta];
      })),
    };
  }

  if (name === 'workbench_get_audit_log') {
    const accountId = resolveBoundAccountId();
    const limit = parseLimit(input.limit, 20, 100);
    const repo = typeof input.repo === 'string' ? input.repo : '';
    const result = new AuditLog(path.join(USER_DATA_DIR, 'audit-accounts', accountId)).read(limit, repo);
    return {
      accountId,
      count: result.totalCount,
      items: result.items,
      totalCount: result.totalCount,
      readError: result.readError,
      logPath: result.logPath,
      notice: '仅显示当前账号已绑定的本地记录，不含未绑定会话的安全事件；本地 JSONL 可被本机用户修改，不是防篡改凭证。',
    };
  }

  if (name === 'workbench_search_parts') {
    return executeSearchParts(input);
  }

  if (LOCAL_ACTION_TOOLS.has(name)) {
    return executeLocalAction(name, input);
  }

  throw new Error(`Unknown tool: ${name}`);
}

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  if (!msg || typeof msg !== 'object' || msg.id === undefined || msg.id === null) {
    // Notifications such as notifications/initialized have no id and no response.
    return;
  }

  try {
    if (msg.method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'creator-workbench-mcp', version: PACKAGE_VERSION },
        },
      });
    } else if (msg.method === 'ping') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
    } else if (msg.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } });
    } else if (msg.method === 'tools/call') {
      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments || {};
      if (!TOOLS.some((tool) => tool.name === toolName)) {
        throw new Error(`Unknown tool: ${toolName}`);
      }
      const data = redactDeep(await executeTool(toolName, toolArgs));
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        },
      });
    } else {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      });
    }
  } catch (err) {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32000, message: redactSensitiveText(err?.message || 'Internal error', 1000) },
    });
  }
});

rl.on('close', () => process.exit(0));
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
