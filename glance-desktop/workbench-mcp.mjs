import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const policy = require('./beta-policy.js');
if (!policy.allowOutboundReadOnlyMcp) {
  process.stderr.write('当前版本未启用对外只读诊断 MCP；未读取本地工作台数据。\n');
  process.exit(1);
}

const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { readJson } = require('./guarded-json.js');
const { readAccountRepoMeta } = require('./account-repo-meta.js');
const { readMemoryFile, readAccountMemory } = require('./account-memory.js');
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

let PACKAGE_VERSION = '1.2.5-beta.3';
try {
  PACKAGE_VERSION = require('./package.json').version || PACKAGE_VERSION;
} catch {
  try {
    PACKAGE_VERSION = require('../app/package.json').version || PACKAGE_VERSION;
  } catch {
    // Keep the fallback when package.json is not shipped beside the MCP script.
  }
}

const ACCOUNT_ID_RE = /^[1-9][0-9]*$/;
const REPO_KEY_RE = /^repo:[1-9][0-9]*$/;
const BOUND_ACCOUNT_ERROR = '当前工作台未绑定有效账号或已因切号停服，已拒绝读取账号数据';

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

function parseLimit(value, fallback, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(max, Math.trunc(n)));
}

const TOOLS = [
  {
    name: 'workbench_get_diagnostics',
    description: 'Read the redacted runtime diagnostics snapshot (policy, account binding state, active model, memory summary, recent errors).',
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
    description: 'Read local repository notes, statuses, pinned flags, bound local folder paths and managed patrol policies for the bound account.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional keyword filter over repo key, note, local path, status and policy' },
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
];

function assertRepoKey(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !REPO_KEY_RE.test(value.trim())) {
    throw new Error('repoKey 必须为 repo:<正整数> 格式');
  }
  return value.trim();
}

async function executeTool(name, args = {}) {
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};

  if (name === 'workbench_get_diagnostics') {
    const snapshot = readDiagnosticsSnapshot();
    return {
      ...snapshot.diagnostics,
      appRunning: snapshot.status === 'ok' ? snapshot.diagnostics.appRunning : false,
      snapshotStatus: snapshot.status,
      snapshotNotice: snapshot.notice,
      mcp: {
        serverName: 'creator-workbench-mcp',
        serverVersion: PACKAGE_VERSION,
        readOnly: true,
        toolCount: TOOLS.length,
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
    const repoKeys = new Set([...Object.keys(byRepo), ...Object.keys(policiesByRepo)]);
    const q = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
    const entries = [...repoKeys]
      .map((repoKey) => ({
        repoKey,
        ...(byRepo[repoKey] || {}),
        policy: policiesByRepo[repoKey] || null,
      }))
      .filter((entry) => !onlyManaged || (entry.policy && entry.policy.enabled === true))
      .filter((entry) => {
        if (!q) return true;
        const haystack = [
          entry.repoKey,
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
