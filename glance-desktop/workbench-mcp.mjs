import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
if (!require('./beta-policy.js').allowMcp) {
  process.stderr.write('只读 Beta 首发未启用 MCP；未读取本地工作台数据。\n');
  process.exit(1);
}

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { readAccountRepoMeta, saveAccountRepoMeta } = require('./account-repo-meta.js');
const { readJson } = require('./guarded-json.js');
const { AuditLog } = require('./audit-log.js');

const BRIDGE_BASE = process.env.WORKBENCH_BRIDGE_URL || 'http://127.0.0.1:4782';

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
const GATE_HISTORY_PATH = path.join(USER_DATA_DIR, 'gate-history.json');

function readGateHistory() {
  return readJson(GATE_HISTORY_PATH, [], (value) => Array.isArray(value));
}

function readBridgeSessionToken() {
  const fromEnv = String(
    process.env.WORKBENCH_SESSION_TOKEN || process.env.WORKBENCH_WRITE_TOKEN || '',
  ).trim();
  if (fromEnv) return fromEnv;
  try {
    return fs.readFileSync(path.join(USER_DATA_DIR, '.bridge-session-token'), 'utf8').trim();
  } catch {
    return '';
  }
}

async function bridgeJson(pathname, method = 'GET', body = undefined) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const token = readBridgeSessionToken();
  if (token) {
    headers['X-Workbench-Session-Token'] = token;
  }
  const res = await fetch(`${BRIDGE_BASE}${pathname}`, {
    method,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json?.error || `Workbench bridge returned HTTP ${res.status}`);
  }
  return json;
}

async function currentAccountId() {
  const who = await bridgeJson('/api/whoami');
  const id = typeof who?.accountId === 'string'
    ? who.accountId
    : Number.isSafeInteger(who?.accountId) && who.accountId > 0
      ? String(who.accountId)
      : '';
  if (!/^[1-9][0-9]*$/.test(id)) throw new Error('无法确认当前绑定的 GitHub 账号 ID');
  return id;
}

const TOOLS = [
  {
    name: 'workbench_get_summary',
    description: 'Get the authenticated GitHub user summary, repository counts, and star counts from Creator Workbench.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workbench_list_repos',
    description: 'List GitHub repositories merged with the user local notes, status, pinned flags, and bound local folder paths.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['all', 'public', 'private'], description: 'Filter repository visibility' },
        query: { type: 'string', description: 'Optional keyword filter matching name, description, language, or note' },
      },
    },
  },
  {
    name: 'workbench_get_inbox',
    description: 'List all open Pull Requests and Issues awaiting review across the user GitHub repositories.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workbench_get_patrol',
    description: 'Run repository health patrol and return prioritized P0/P1/P2 findings across all repositories.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workbench_search_parts',
    description: 'Search GitHub for active, high-star open-source component/library candidates matching a requirement.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Requirement or keywords to search for on GitHub' },
      },
      required: ['query'],
    },
  },
  {
    name: 'workbench_save_repo_note',
    description: 'Save a note, status, or pinned flag for a repository in Creator Workbench.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository name (without owner)' },
        note: { type: 'string', description: 'Short note about purpose or current progress' },
        status: { type: 'string', enum: ['active', 'maintaining', 'shipped', 'archived'] },
        pinned: { type: 'boolean', description: 'Pin repository to the top of the workbench' },
      },
      required: ['repo'],
    },
  },
  {
    name: 'workbench_get_gate_history',
    description: 'Read approved or recent Dual-Gate review decision cards (pre-gate plans and post-gate audits) from Creator Workbench.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum number of decision records to return (default 5)' },
        repo: { type: 'string', description: 'Optional repository name filter' },
      },
    },
  },
  {
    name: 'workbench_get_audit_log',
    description: 'Read reconcilable GitHub write audit records for the currently bound account from Creator Workbench.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum number of audit records to return (default 20)' },
        repo: { type: 'string', description: 'Optional repository name filter' },
      },
    },
  },
];

async function executeTool(name, args = {}) {
  if (name === 'workbench_get_summary') {
    const [summary, inbox] = await Promise.all([
      bridgeJson('/api/summary'),
      bridgeJson('/api/inbox'),
    ]);
    return { ...summary, openPrs: inbox.prCount, openIssues: inbox.issueCount };
  }

  if (name === 'workbench_list_repos') {
    const scope = ['all', 'public', 'private'].includes(args.scope) ? args.scope : 'all';
    const [data, accountId] = await Promise.all([
      bridgeJson(`/api/repos?scope=${scope}`),
      currentAccountId(),
    ]);
    const meta = readAccountRepoMeta(USER_DATA_DIR, accountId);
    const q = String(args.query || '').trim().toLowerCase();
    const merged = (data.items || [])
      .map((r) => ({
        ...r,
        localMeta: r && r.id ? meta[`repo:${r.id}`] || null : null,
      }))
      .filter((r) => {
        if (!q) return true;
        const note = r.localMeta?.note || '';
        return (
          String(r.name || '').toLowerCase().includes(q) ||
          String(r.description || '').toLowerCase().includes(q) ||
          String(r.language || '').toLowerCase().includes(q) ||
          note.toLowerCase().includes(q)
        );
      });
    return { count: merged.length, items: merged };
  }

  if (name === 'workbench_get_inbox') {
    return bridgeJson('/api/inbox');
  }

  if (name === 'workbench_get_patrol') {
    return bridgeJson('/api/patrol');
  }

  if (name === 'workbench_search_parts') {
    return bridgeJson('/api/parts/search', 'POST', { query: String(args.query || '') });
  }

  if (name === 'workbench_save_repo_note') {
    const repo = String(args.repo || '').trim();
    if (!repo) throw new Error('repo is required');
    const [accountId, data] = await Promise.all([
      currentAccountId(),
      bridgeJson('/api/repos?scope=all'),
    ]);
    const matches = (data.items || []).filter((r) => r && r.name === repo);
    if (matches.length !== 1) throw new Error('未找到唯一匹配的仓库，未保存本地备注');
    const repoId = String(matches[0].id || '');
    if (!/^[1-9][0-9]*$/.test(repoId)) throw new Error('仓库缺少稳定 ID，未保存本地备注');
    const repoKey = `repo:${repoId}`;
    const patch = {};
    if (args.note !== undefined) patch.note = String(args.note);
    if (args.status !== undefined) {
      if (!['active', 'maintaining', 'shipped', 'archived'].includes(args.status)) {
        throw new Error('无效的仓库状态');
      }
      patch.status = args.status;
    }
    if (args.pinned !== undefined) patch.pinned = Boolean(args.pinned);
    const updated = saveAccountRepoMeta(USER_DATA_DIR, accountId, repoKey, patch);
    return { ok: true, repo, repoKey, localMeta: updated[repoKey] || null };
  }

  if (name === 'workbench_get_gate_history') {
    const limit = Math.max(1, Math.min(20, Number(args.limit) || 5));
    const repoFilter = String(args.repo || '').trim().toLowerCase();
    const list = readGateHistory().filter((r) =>
      repoFilter ? String(r.targetRepo || '').toLowerCase() === repoFilter : true,
    );
    return { count: list.length, items: list.slice(0, limit) };
  }

  if (name === 'workbench_get_audit_log') {
    const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
    const accountId = await currentAccountId();
    const result = new AuditLog(path.join(USER_DATA_DIR, 'audit-accounts', accountId))
      .read(limit, args.repo || '');
    return { count: result.totalCount, items: result.items, readError: result.readError };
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

  if (msg.id === undefined) {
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
          serverInfo: { name: 'creator-workbench-mcp', version: '1.2.1' },
        },
      });
    } else if (msg.method === 'ping') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
    } else if (msg.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } });
    } else if (msg.method === 'tools/call') {
      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments || {};
      const data = await executeTool(toolName, toolArgs);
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
      error: { code: -32000, message: err?.message || 'Internal error' },
    });
  }
});

rl.on('close', () => process.exit(0));
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
