import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createBridge } from '../../../glance-github/github-bridge.mjs';

const require = createRequire(import.meta.url);
const desktopDir = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const mcpScript = path.join(desktopDir, 'workbench-mcp.mjs');
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8')).version;
const memory = require('../../account-memory.js');
const planner = require('../../patrol-planner.js');
const { saveAccountRepoMeta } = require('../../account-repo-meta.js');
const { AuditLog } = require('../../audit-log.js');
const {
  AiTraceStore, writeRuntimeDiagnostics, emptyRuntimeDiagnostics, emptyPolicy,
} = require('../../ai-trace.js');

const FIXED_NOW = '2026-12-19T00:00:00.000Z';
const BOUND_ACCOUNT_ERROR = '当前工作台未绑定有效账号或已因切号停服，已拒绝读取账号数据';
const EXPECTED_TOOLS = [
  'workbench_add_guardrail',
  'workbench_create_work_order',
  'workbench_get_ai_trace_detail',
  'workbench_get_audit_log',
  'workbench_get_diagnostics',
  'workbench_get_guardrails_and_rules',
  'workbench_list_ai_traces',
  'workbench_list_parts_catalog',
  'workbench_list_repos_meta',
  'workbench_list_work_orders',
  'workbench_save_part_catalog_item',
  'workbench_search_parts',
];

const SECRET_VALUES = [
  'MCPBEARERSECRET1234567890',
  'MCPGHP1234567890ABCDEFGHIJKLMN',
  'MCPAPISECRET1234567890',
  'MCPTRACESK1234567890abcdef',
];

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-outbound-mcp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function listFilesRecursive(root, base = root) {
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, base));
    else out.push(path.relative(base, full).replaceAll('\\', '/'));
  }
  return out.sort();
}

function startMcpClient(userDataDir) {
  const env = { ...process.env, WORKBENCH_USER_DATA: userDataDir };
  delete env.WORKBENCH_SESSION_TOKEN;
  const child = spawn(process.execPath, [mcpScript], {
    cwd: desktopDir,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdoutBuffer = '';
  let stderr = '';
  let seq = 0;
  let exited = false;
  const pending = new Map();
  const unexpected = [];

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  function settleMessage(message) {
    if (!message || typeof message !== 'object') {
      unexpected.push(message);
      return;
    }
    if (message.id === undefined || message.id === null) {
      unexpected.push(message);
      return;
    }
    const waiter = pending.get(message.id);
    if (!waiter) {
      unexpected.push(message);
      return;
    }
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    waiter.resolve(message);
  }

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = stdoutBuffer.slice(0, newline).trim();
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (line) {
        try {
          settleMessage(JSON.parse(line));
        } catch {
          unexpected.push({ malformed: line });
        }
      }
      newline = stdoutBuffer.indexOf('\n');
    }
  });

  child.once('error', (error) => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    pending.clear();
  });
  child.once('exit', (code, signal) => {
    exited = true;
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`MCP exited before response (code=${code}, signal=${signal}) stderr=${stderr}`));
    }
    pending.clear();
  });

  function request(method, params = {}) {
    seq += 1;
    const id = seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP request timeout: ${method}; stderr=${stderr}`));
      }, 15000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  function notify(method, params = {}) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  function close() {
    return new Promise((resolve) => {
      if (exited) {
        resolve({ code: 0, signal: null });
        return;
      }
      const timer = setTimeout(() => {
        child.kill();
      }, 5000);
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
      child.stdin.end();
    });
  }

  return { request, notify, close, unexpected, stderr: () => stderr };
}

async function callTool(client, name, args = {}) {
  const message = await client.request('tools/call', { name, arguments: args });
  if (message.error) return { error: message.error };
  const text = message.result?.content?.[0]?.text;
  assert.equal(typeof text, 'string', `${name} should return text content`);
  return { text, data: JSON.parse(text) };
}

function assertNoSecrets(text, label) {
  for (const secret of SECRET_VALUES) {
    assert.equal(String(text).includes(secret), false, `${label} leaked ${secret}`);
  }
}

test('PR06 real private repository flags survive bridge normalization into both MCP views', async t => {
  const dir = scratch(t);
  const owner = 'synthetic';
  const rows = [
    { id: 1010, name: 'synthetic-private', private: true },
    { id: 1011, name: 'synthetic-public', private: false },
  ].map(repo => ({ ...repo, description: 'synthetic', html_url: `https://github.com/${owner}/${repo.name}` }));
  const bridge = createBridge({ initialOwner: owner, runGhJson: async args => {
    assert.match(args[1], /^user\/repos\?/);
    return rows;
  } });
  const normalized = await bridge.loadAllRepos();
  assert.equal(normalized.find(repo => repo.id === '1010').isPrivate, true, 'a real private input must not normalize to public');
  assert.deepEqual(new Map(normalized.map(repo => [repo.id, repo.visibilityLabel])), new Map([['1010', '私有'], ['1011', '公开']]));
  memory.writeReposIndex(dir, '101', normalized);
  writeRuntimeDiagnostics(dir, {
    ...emptyRuntimeDiagnostics(APP_VERSION), appPid: process.pid, appRunning: true,
    account: { bound: true, accountId: '101', owner, stopped: false },
  });
  const client = startMcpClient(dir);
  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fixture', version: '1.0.0' } });
    assert.equal(init.error, undefined);
    client.notify('notifications/initialized');
    const result = await callTool(client, 'workbench_list_repos_meta');
    assert.equal(result.error, undefined);
    for (const [id, isPrivate] of [['1010', true], ['1011', false]]) {
      const key = 'repo:' + id;
      assert.equal(result.data.items.find(item => item.repoKey === key)?.isPrivate, isPrivate);
      assert.equal(result.data.byRepo[key]?.isPrivate, isPrivate);
    }
  } finally { await client.close(); }
});

test('real stdio workbench MCP exposes exactly 12 tools (9 read-only + 3 gated local actions), reads account memory offline and rejects stopped accounts', async (t) => {
  const dir = scratch(t);

  // Seed account 101 memory in the same on-disk format the workbench uses.
  memory.savePatrolPolicy(dir, 101, 'repo:1010', {
    enabled: true,
    scopes: ['deps', 'hygiene'],
    cadenceDays: 7,
    verifyCommands: ['npm test'],
    notes: 'contract',
  });
  memory.savePatrolPolicy(dir, 101, 'repo:1011', {
    enabled: false,
    scopes: ['deps'],
    cadenceDays: 14,
    verifyCommands: [],
    notes: 'disabled contract for union test',
  });
  memory.saveRepoGuardrail(dir, 101, 'repo:1010', { rule: 'Do not break public API', source: 'manual' });
  memory.savePatrolRule(dir, 101, {
    repoKey: 'repo:1010', category: 'hygiene', fingerprint: '*', action: 'ignore', reason: 'skip docs noise',
  });
  memory.savePartCatalogItem(dir, 101, {
    fullName: 'owner/kit',
    url: 'https://github.com/owner/kit',
    description: `Markdown kit apiKey=${SECRET_VALUES[2]}`,
    language: 'TypeScript',
    licenseName: 'MIT License',
    safeLicense: true,
    stance: 'preferred',
    tags: ['markdown'],
    note: 'my preferred kit',
  });
  const jobResult = await planner.createManualWorkOrder({
    userDataDir: dir,
    accountId: 101,
    repo: { id: '1010', name: 'alpha' },
    repoMeta: { 'repo:1010': { status: 'active' } },
    category: 'feature',
    priority: 'P1',
    gateLevel: 'standard',
    title: 'Synthetic work order',
    rationale: `Background Bearer ${SECRET_VALUES[0]}`,
    proposedSteps: ['step one'],
    provider: null,
    now: () => new Date(FIXED_NOW),
  });
  assert.ok(jobResult.job.id);

  saveAccountRepoMeta(dir, '101', 'repo:1010', {
    note: `Account note apiKey=${SECRET_VALUES[2]}`,
    status: 'active',
  });
  const audit = new AuditLog(path.join(dir, 'audit-accounts', '101'));
  audit.append({
    action: 'create_issue', owner: 'octocat', repo: 'alpha', ok: false, blocked: true, detail: 'read-only Beta',
  });

  AiTraceStore.appendTrace(dir, {
    id: 'tr_mcp_test_1',
    taskType: 'patrol_plan',
    taskLabel: 'AI 维护规划',
    accountId: '101',
    repoKey: 'repo:1010',
    repoName: 'alpha',
    providerId: 'cli_codex',
    providerName: 'OpenAI Codex CLI',
    providerKind: 'cli',
    providerTarget: 'codex exec -s read-only',
    status: 'ok',
    startedAt: '2026-12-19T00:00:00.000Z',
    finishedAt: '2026-12-19T00:00:04.000Z',
    durationMs: 4000,
    systemPromptPreview: `system sk-${SECRET_VALUES[3]}`,
    inputSummary: `input Bearer ${SECRET_VALUES[0]}`,
    rawOutput: `raw ghp_${SECRET_VALUES[1]}`,
    stderrPreview: `stderr apiKey=${SECRET_VALUES[2]}`,
    parsedSummary: '已生成 1 条工单',
    error: null,
  });
  AiTraceStore.appendTrace(dir, {
    id: 'tr_machine_mcp_1',
    taskType: 'model_test',
    taskLabel: '引擎连通测试',
    accountId: null,
    repoKey: null,
    repoName: '',
    providerId: 'p1',
    providerName: 'DeepSeek',
    providerKind: 'api',
    providerTarget: 'https://api.deepseek.com / deepseek-chat',
    status: 'ok',
    startedAt: '2026-12-19T00:01:00.000Z',
    finishedAt: '2026-12-19T00:01:01.000Z',
    durationMs: 1000,
    systemPromptPreview: 'sys',
    inputSummary: 'input',
    rawOutput: 'OK',
    stderrPreview: '',
    parsedSummary: '回复 OK',
    error: null,
  });

  const activeDiagnostics = {
    ...emptyRuntimeDiagnostics(APP_VERSION),
    appVersion: APP_VERSION,
    appRunning: true,
    policy: emptyPolicy(),
    account: { bound: true, accountId: '101', owner: 'octocat', stopped: false },
    models: {
      activeId: 'cli_codex',
      activeName: 'OpenAI Codex CLI',
      activeKind: 'cli',
      callsToday: 1,
      dailyLimit: 40,
      lastPatrolAt: null,
      readError: null,
      providers: [{
        id: 'cli_codex',
        name: 'OpenAI Codex CLI',
        kind: 'cli',
        preset: 'codex',
        model: 'codex-cli',
        command: 'codex',
        target: 'codex exec -s read-only',
        hasKey: true,
      }],
    },
    memorySummary: {
      managedRepoCount: 1,
      activeJobCount: 1,
      guardrailCount: 1,
      activeRuleCount: 1,
      partsCatalogCount: 1,
      baselineCapturedAt: null,
    },
    recentErrors: [{
      at: '2026-12-19T00:00:00.000Z',
      source: 'test',
      message: `diagnostic Bearer ${SECRET_VALUES[0]} apiKey=${SECRET_VALUES[2]}`,
    }],
  };
  writeRuntimeDiagnostics(dir, activeDiagnostics);

  const beforeFiles = listFilesRecursive(dir);
  assert.equal(beforeFiles.some((name) => name.endsWith('.bridge-session-token')), false);
  const client = startMcpClient(dir);
  try {
    const init = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'outbound-mcp-test', version: '1.0.0' },
    });
    assert.equal(init.error, undefined);
    assert.equal(init.result.serverInfo.name, 'creator-workbench-mcp');
    assert.equal(init.result.serverInfo.version, APP_VERSION);
    assert.deepEqual(init.result.capabilities, { tools: {} });
    client.notify('notifications/initialized', {});
    assert.deepEqual(await client.request('ping', {}), { jsonrpc: '2.0', id: 2, result: {} });

    const list = await client.request('tools/list', {});
    assert.equal(list.error, undefined);
    const tools = list.result.tools;
    assert.equal(tools.length, 12);
    assert.deepEqual(tools.map((tool) => tool.name).sort(), EXPECTED_TOOLS);
    for (const tool of tools) {
      assert.equal(typeof tool.description, 'string');
      assert.ok(tool.description.length > 10);
      assert.equal(tool.inputSchema?.type, 'object');
    }
    for (const forbidden of ['workbench_save_repo_note', 'workbench_get_gate_history']) {
      assert.equal(tools.some((tool) => tool.name === forbidden), false);
    }

    const outputs = [];
    const diagnostics = await callTool(client, 'workbench_get_diagnostics');
    assert.equal(diagnostics.error, undefined);
    outputs.push(diagnostics.text);
    assert.equal(diagnostics.data.version, 1);
    assert.equal(diagnostics.data.appRunning, true);
    assert.equal(diagnostics.data.policy.readOnly, true);
    assert.equal(diagnostics.data.policy.allowMcp, false);
    assert.equal(diagnostics.data.policy.allowOutboundReadOnlyMcp, true);
    assert.deepEqual(diagnostics.data.account, { bound: true, accountId: '101', owner: 'octocat', stopped: false });
    assert.equal(diagnostics.data.models.activeId, 'cli_codex');
    assert.equal(diagnostics.data.mcp.serverName, 'creator-workbench-mcp');
    assert.equal(diagnostics.data.mcp.serverVersion, APP_VERSION);
    assert.equal(diagnostics.data.mcp.readOnly, true);
    assert.equal(diagnostics.data.mcp.toolCount, 12);
    assert.equal(diagnostics.data.mcp.readOnlyToolCount, 9);
    assert.equal(diagnostics.data.mcp.localActionToolCount, 3);
    assert.equal(diagnostics.data.mcpLocalActionsEnabled, false);
    assert.equal(diagnostics.data.snapshotStatus, 'ok');
    assert.equal(diagnostics.data.snapshotNotice, null);

    const traceList = await callTool(client, 'workbench_list_ai_traces', { limit: 30 });
    assert.equal(traceList.error, undefined);
    outputs.push(traceList.text);
    assert.equal(traceList.data.accountId, '101');
    assert.equal(traceList.data.parseErrorCount, 0);
    assert.deepEqual(traceList.data.items.map((item) => item.id), ['tr_machine_mcp_1', 'tr_mcp_test_1']);
    assert.equal(traceList.data.items.some((item) => Object.hasOwn(item, 'rawOutput')), false);
    const traceListNoMachine = await callTool(client, 'workbench_list_ai_traces', { includeMachine: false });
    assert.deepEqual(traceListNoMachine.data.items.map((item) => item.id), ['tr_mcp_test_1']);

    const traceDetail = await callTool(client, 'workbench_get_ai_trace_detail', { id: 'tr_mcp_test_1' });
    assert.equal(traceDetail.error, undefined);
    outputs.push(traceDetail.text);
    assert.equal(traceDetail.data.accountId, '101');
    assert.equal(traceDetail.data.trace.id, 'tr_mcp_test_1');
    assert.equal(traceDetail.data.trace.taskType, 'patrol_plan');
    assert.equal(traceDetail.data.trace.providerName, 'OpenAI Codex CLI');
    assert.match(traceDetail.data.trace.rawOutput, /\[REDACTED\]/);
    assert.match(traceDetail.data.trace.stderrPreview, /\[REDACTED\]/);
    assert.equal(traceDetail.data.trace.inputSummary.includes('MCPBEARERSECRET'), false);
    assert.equal(traceDetail.data.trace.systemPromptPreview.includes('MCPTRACESK'), false);
    assert.equal(traceDetail.data.trace.rawOutput.includes('MCPGHP1234567890ABCDEFGHIJKLMN'), false);

    const workOrders = await callTool(client, 'workbench_list_work_orders', {});
    assert.equal(workOrders.error, undefined);
    outputs.push(workOrders.text);
    assert.equal(workOrders.data.accountId, '101');
    assert.equal(workOrders.data.totalCount, 1);
    assert.equal(workOrders.data.count, 1);
    assert.equal(workOrders.data.items[0].title, 'Synthetic work order');
    assert.match(workOrders.data.items[0].rationale, /\[REDACTED\]/);
    assert.equal(workOrders.data.items[0].generatedBy.mode, 'rule');
    const manualOrders = await callTool(client, 'workbench_list_work_orders', { origin: 'manual' });
    assert.equal(manualOrders.data.count, 1);
    assert.equal(manualOrders.data.items[0].origin, 'manual');
    const patrolOrders = await callTool(client, 'workbench_list_work_orders', { origin: 'patrol' });
    assert.equal(patrolOrders.data.count, 0);
    const badOrigin = await callTool(client, 'workbench_list_work_orders', { origin: 'bogus' });
    assert.ok(badOrigin.error);

    const guardrails = await callTool(client, 'workbench_get_guardrails_and_rules', {});
    assert.equal(guardrails.error, undefined);
    outputs.push(guardrails.text);
    assert.equal(guardrails.data.accountId, '101');
    assert.ok(guardrails.data.guardrails.byRepo['repo:1010'].some((entry) => entry.rule === 'Do not break public API'));
    assert.ok(guardrails.data.rules.some((rule) => rule.reason === 'skip docs noise'));
    assert.equal(guardrails.data.counts.guardrailCount, 1);
    assert.equal(guardrails.data.counts.ruleCount, 1);
    const scopedGuardrails = await callTool(client, 'workbench_get_guardrails_and_rules', { repoKey: 'repo:1010' });
    assert.equal(scopedGuardrails.data.counts.guardrailCount, 1);
    assert.equal(scopedGuardrails.data.counts.ruleCount, 1);
    assert.ok(scopedGuardrails.data.guardrails.byRepo['repo:1010']);
    const otherGuardrails = await callTool(client, 'workbench_get_guardrails_and_rules', { repoKey: 'repo:1011' });
    assert.equal(otherGuardrails.data.counts.guardrailCount, 0);
    assert.equal(otherGuardrails.data.counts.ruleCount, 0);
    assert.deepEqual(otherGuardrails.data.guardrails.byRepo, {});

    const parts = await callTool(client, 'workbench_list_parts_catalog', {});
    assert.equal(parts.error, undefined);
    outputs.push(parts.text);
    assert.equal(parts.data.accountId, '101');
    assert.equal(parts.data.totalCount, 1);
    assert.equal(parts.data.items[0].fullName, 'owner/kit');
    assert.equal(parts.data.items[0].stance, 'preferred');
    assert.match(parts.data.items[0].description, /\[REDACTED\]/);

    const repos = await callTool(client, 'workbench_list_repos_meta', {});
    assert.equal(repos.error, undefined);
    outputs.push(repos.text);
    assert.equal(repos.data.accountId, '101');
    assert.equal(repos.data.count, 2);
    const repo1010 = repos.data.items.find((entry) => entry.repoKey === 'repo:1010');
    const repo1011 = repos.data.items.find((entry) => entry.repoKey === 'repo:1011');
    assert.ok(repo1010 && repo1011);
    assert.equal(repo1010.status, 'active');
    assert.equal(repo1010.policy.enabled, true);
    assert.equal(repo1011.policy.enabled, false);
    assert.equal(repo1011.note, undefined);
    assert.equal(repos.data.byRepo['repo:1010'].status, 'active');
    assert.equal(repos.data.byRepo['repo:1010'].policy.enabled, true);
    assert.match(repo1010.note, /\[REDACTED\]/);
    assert.equal(repo1010.note.includes('MCPAPISECRET'), false);
    const managedRepos = await callTool(client, 'workbench_list_repos_meta', { onlyManaged: true });
    assert.equal(managedRepos.data.count, 1);
    assert.equal(managedRepos.data.items[0].repoKey, 'repo:1010');
    assert.equal(managedRepos.data.items[0].policy.enabled, true);
    const disabledRepos = await callTool(client, 'workbench_list_repos_meta', { query: 'disabled contract' });
    assert.equal(disabledRepos.data.count, 1);
    assert.equal(disabledRepos.data.items[0].repoKey, 'repo:1011');

    const auditLog = await callTool(client, 'workbench_get_audit_log', { limit: 20 });
    assert.equal(auditLog.error, undefined);
    outputs.push(auditLog.text);
    assert.equal(auditLog.data.accountId, '101');
    assert.equal(auditLog.data.count, 1);
    assert.equal(auditLog.data.items[0].action, 'create_issue');
    assert.equal(auditLog.data.items[0].blocked, true);
    assert.equal(auditLog.data.readError, null);

    for (const text of outputs) assertNoSecrets(text, 'MCP tool response');
    assert.deepEqual(client.unexpected, []);
    assert.deepEqual(listFilesRecursive(dir), beforeFiles, 'read-only MCP calls must not modify or create files');
    assert.equal(fs.existsSync(path.join(dir, '.bridge-session-token')), false);
    assert.equal(client.stderr().trim(), '');
  } finally {
    const exit = await client.close();
    assert.equal(exit.code, 0);
  }

  // Simulate an account switch stop: every account-scoped tool must refuse.
  writeRuntimeDiagnostics(dir, {
    ...activeDiagnostics,
    account: { bound: true, accountId: '101', owner: 'octocat', stopped: true },
  });
  const stoppedClient = startMcpClient(dir);
  try {
    await stoppedClient.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'outbound-mcp-test', version: '1.0.0' },
    });
    const diagnostics = await callTool(stoppedClient, 'workbench_get_diagnostics');
    assert.equal(diagnostics.error, undefined);
    assert.deepEqual(diagnostics.data.account, { bound: false, accountId: null, owner: '', stopped: true });
    assert.equal(diagnostics.data.memorySummary.managedRepoCount, 0);
    assert.equal(diagnostics.data.memorySummary.activeJobCount, 0);
    assert.equal(diagnostics.data.memorySummary.partsCatalogCount, 0);

    const calls = [
      ['workbench_list_ai_traces', {}],
      ['workbench_get_ai_trace_detail', { id: 'tr_mcp_test_1' }],
      ['workbench_list_work_orders', {}],
      ['workbench_get_guardrails_and_rules', {}],
      ['workbench_list_parts_catalog', {}],
      ['workbench_list_repos_meta', {}],
      ['workbench_get_audit_log', {}],
    ];
    for (const [name, args] of calls) {
      const message = await stoppedClient.request('tools/call', { name, arguments: args });
      assert.equal(message.result, undefined, `${name} must not return data after account stop`);
      assert.equal(message.error?.message, BOUND_ACCOUNT_ERROR, name);
      assertNoSecrets(JSON.stringify(message), `stopped ${name}`);
    }
    assert.deepEqual(stoppedClient.unexpected, []);
  } finally {
    const exit = await stoppedClient.close();
    assert.equal(exit.code, 0);
  }
});

test('MCP diagnostics distinguishes a missing snapshot and a corrupt snapshot instead of reporting running or account stop', async (t) => {
  const missingDir = scratch(t);
  const missingClient = startMcpClient(missingDir);
  try {
    await missingClient.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'outbound-mcp-missing-test', version: '1.0.0' },
    });
    const diagnostics = await callTool(missingClient, 'workbench_get_diagnostics');
    assert.equal(diagnostics.error, undefined);
    assert.equal(diagnostics.data.appRunning, false);
    assert.equal(diagnostics.data.snapshotStatus, 'missing');
    assert.match(diagnostics.data.snapshotNotice, /尚未生成/);
    assert.equal(diagnostics.data.mcp.toolCount, 12);
    const trace = await missingClient.request('tools/call', { name: 'workbench_list_ai_traces', arguments: {} });
    assert.equal(trace.error?.message, BOUND_ACCOUNT_ERROR);
  } finally {
    const exit = await missingClient.close();
    assert.equal(exit.code, 0);
  }

  const corruptDir = scratch(t);
  fs.writeFileSync(path.join(corruptDir, 'runtime-diagnostics.json'), '{broken diagnostics', 'utf8');
  const corruptClient = startMcpClient(corruptDir);
  try {
    await corruptClient.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'outbound-mcp-corrupt-test', version: '1.0.0' },
    });
    const diagnostics = await callTool(corruptClient, 'workbench_get_diagnostics');
    assert.equal(diagnostics.error, undefined);
    assert.equal(diagnostics.data.appRunning, false);
    assert.equal(diagnostics.data.snapshotStatus, 'corrupt');
    assert.match(diagnostics.data.snapshotNotice, /损坏/);
    assert.equal(diagnostics.data.snapshotNotice.includes('切号'), false);
    assert.equal(diagnostics.data.mcp.toolCount, 12);
  } finally {
    const exit = await corruptClient.close();
    assert.equal(exit.code, 0);
  }
});

function authorizeFixtureCatalog(dir) {
  require('../../beta-settings').saveBoundMcpAuthorization(dir, '101', true);
  writeRuntimeDiagnostics(dir, {
    ...emptyRuntimeDiagnostics(APP_VERSION), appPid: process.pid, appRunning: true,
    account: { bound: true, accountId: '101', owner: 'synthetic-catalog', stopped: false },
    mcpLocalActionsEnabled: true,
  });
}
async function startCatalogMcp(t, dir) {
  const client = startMcpClient(dir);
  t.after(() => client.close());
  const reply = await client.request('initialize', {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fixture-catalog', version: '1' },
  });
  assert.equal(reply.error, undefined);
  client.notify('notifications/initialized');
  return client;
}
const catalogFixture = (name, note, extra = {}) => ({
  fullName: 'synthetic/' + name, url: 'https://github.com/synthetic/' + name, stance: 'watch', note, ...extra,
});
const saveCatalogTool = (client, name, note, extra) =>
  callTool(client, 'workbench_save_part_catalog_item', catalogFixture(name, note, extra));
const readPart = (dir, name, account = 101) => memory.readMemoryFile(dir, account, 'parts').items
  .find(item => item.fullName.toLowerCase() === ('synthetic/' + name).toLowerCase());
const catalogPath = dir => path.join(dir, 'workbench-memory-accounts', '101', 'parts-catalog.json');

async function holdCatalogTransaction(t, dir) {
  const release = path.join(dir, 'allow-catalog-transaction');
  const fixture = `
const fs = require('node:fs');
const { withAccountMemoryWrite } = require('./account-memory');
withAccountMemoryWrite(process.argv[1], 101, () => {
  process.send('locked');
  const until = Date.now() + 7000;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  while (!fs.existsSync(process.argv[2])) {
    if (Date.now() >= until) throw new Error('synthetic contention timed out');
    Atomics.wait(wait, 0, 0, 10);
  }
});`;
  const holder = spawn(process.execPath, ['-e', fixture, dir, release], {
    cwd: desktopDir, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
  });
  const done = new Promise(resolve => holder.once('exit', resolve));
  t.after(() => { if (holder.exitCode === null) holder.kill(); return done; });
  await new Promise((resolve, reject) => {
    holder.once('message', value => value === 'locked' ? resolve() : reject(new Error('unexpected lock signal')));
    holder.once('error', reject);
    holder.once('exit', code => reject(new Error('fixture exited before acquiring the lock: '+code)));
  });
  return async () => { fs.writeFileSync(release, 'go'); assert.equal(await done, 0); fs.rmSync(release); };
}

test('Follow-up A R01 two stdio MCP processes keep both same-key appends after a third save and restart', { timeout: 30000 }, async t => {
  const dir = scratch(t);
  authorizeFixtureCatalog(dir);
  memory.savePartCatalogItem(dir, 202, catalogFixture('shared', 'other account only'));
  const left = await startCatalogMcp(t, dir);
  const right = await startCatalogMcp(t, dir);
  for (let i = 0; i < 4; i++) {
    const name = i === 0 ? 'shared' : 'shared-' + i;
    memory.savePartCatalogItem(dir, 101, catalogFixture(name, 'seed'));
    const release = await holdCatalogTransaction(t, dir);
    let completed = false;
    const calls = Promise.all([
      saveCatalogTool(left, name, 'left'),
      saveCatalogTool(right, name, 'right', { fullName: 'Synthetic/' + name.toUpperCase() }),
    ]).finally(() => { completed = true; });
    await new Promise(resolve => setTimeout(resolve, 250));
    const stillWaiting = !completed;
    await release();
    assert.ok(stillWaiting, 'both real callers are blocked behind the existing account writer');
    const results = await calls;
    for (const response of results) {
      assert.equal(response.error, undefined);
      assert.equal(response.data.saved, true);
    }
    assert.deepEqual(new Set(readPart(dir, name).note.split('\n')), new Set(['seed', 'left', 'right']));
    assert.ok(results.some(r => r.data.item.note === readPart(dir, name).note),
      'the final writer must return exactly the note it committed');
    const third = await saveCatalogTool(left, name, 'third');
    assert.equal(third.error, undefined);
    assert.equal(third.data.item.note, readPart(dir, name).note);
    assert.deepEqual(new Set(readPart(dir, name).note.split('\n')), new Set(['seed', 'left', 'right', 'third']));
  }
  assert.equal((await left.close()).code, 0);
  assert.equal((await right.close()).code, 0);
  const restarted = await startCatalogMcp(t, dir);
  const catalog = await callTool(restarted, 'workbench_list_parts_catalog', {});
  assert.equal(catalog.error, undefined);
  assert.equal(catalog.data.items.length, 4);
  for (const entry of catalog.data.items) {
    assert.deepEqual(new Set(entry.note.split('\n')), new Set(['seed', 'left', 'right', 'third']));
  }
  assert.equal(readPart(dir, 'shared', 202).note, 'other account only');
});

test('Follow-up A rejects an explicit desktop note from a stale draft without changing any catalog data', async t => {
  const dir = scratch(t);
  authorizeFixtureCatalog(dir);
  const client = await startCatalogMcp(t, dir);
  const name = 'desktop-conflict';
  memory.savePartCatalogItem(dir, 101, catalogFixture(name, 'initial note', { tags: ['original'] }));
  const expectedNote = readPart(dir, name).note;
  const appended = await saveCatalogTool(client, name, 'next line');
  assert.equal(appended.error, undefined);
  assert.equal(appended.data.item.note, 'initial note\nnext line');
  const bytes = fs.readFileSync(catalogPath(dir));
  const backup = fs.readFileSync(catalogPath(dir) + '.bak');
  assert.throws(() => memory.savePartCatalogItem(dir, 101,
    catalogFixture(name, 'older draft text', { expectedNote, tags: ['stale-tags'] })),
  (err) => err.code === 'PART_NOTE_CONFLICT');
  assert.deepEqual(fs.readFileSync(catalogPath(dir)), bytes);
  assert.deepEqual(fs.readFileSync(catalogPath(dir) + '.bak'), backup);
  assert.deepEqual(readPart(dir, name).tags, ['original']);

  const metadataOnly = catalogFixture(name, undefined, { tags: ['new-tags'] });
  delete metadataOnly.note;
  memory.savePartCatalogItem(dir, 101, metadataOnly);
  assert.deepEqual(readPart(dir, name).tags, ['new-tags']);
  assert.equal(readPart(dir, name).note, appended.data.item.note);
  memory.savePartCatalogItem(dir, 101, catalogFixture(name, '', { expectedNote: appended.data.item.note }));
  assert.equal(readPart(dir, name).note, '', 'current draft may explicitly clear a note');
});

test('Follow-up A R02 MCP cap is all-or-nothing at exact, one-short and full lengths', async t => {
  const dir = scratch(t);
  authorizeFixtureCatalog(dir);
  const client = await startCatalogMcp(t, dir);
  for (const [name, total, addition] of [['exact', 995, 'abcd'], ['short', 996, 'abcd'], ['full', 1000, 'a'], ['separator', 999, 'a']]) {
    const seed = '界'.repeat(total);
    memory.savePartCatalogItem(dir, 101, catalogFixture(name, seed));
    const primary = fs.readFileSync(catalogPath(dir));
    const backup = fs.existsSync(catalogPath(dir) + '.bak') ? fs.readFileSync(catalogPath(dir) + '.bak') : null;
    const response = await saveCatalogTool(client, name, addition);
    if (name === 'exact') {
      assert.equal(response.error, undefined);
      assert.equal(response.data.saved, true);
      assert.equal(response.data.item.note, seed + '\n' + addition);
      assert.equal(readPart(dir, name).note.length, 1000);
    } else {
      assert.match(response.error?.message ?? '', /1000.*(?:未追加|未保存|保留)/);
      assert.deepEqual(fs.readFileSync(catalogPath(dir)), primary, 'failed append changes no catalog bytes');
      if (backup) assert.deepEqual(fs.readFileSync(catalogPath(dir) + '.bak'), backup);
      else assert.equal(fs.existsSync(catalogPath(dir) + '.bak'), false);
      assert.equal(readPart(dir, name).note, seed);
    }
  }
});

test('Follow-up A R02 full entries are explicit no-ops, substrings append, and replace stays explicit', async t => {
  const dir = scratch(t);
  authorizeFixtureCatalog(dir);
  const client = await startCatalogMcp(t, dir);
  const seed = '完整前缀文本\r\nblock A\r\nblock B';
  memory.savePartCatalogItem(dir, 101, catalogFixture('entry', seed));
  const before = fs.readFileSync(catalogPath(dir));
  const duplicate = await saveCatalogTool(client, 'entry', 'block A\nblock B');
  assert.equal(duplicate.error, undefined);
  assert.equal(duplicate.data.saved, false);
  assert.equal(duplicate.data.noteStatus, 'unchanged');
  assert.equal(duplicate.data.item.note, seed);
  assert.deepEqual(fs.readFileSync(catalogPath(dir)), before);
  assert.equal(fs.existsSync(catalogPath(dir) + '.bak'), false, 'a pure duplicate does not write a backup either');

  const substring = await saveCatalogTool(client, 'entry', '前缀');
  assert.equal(substring.error, undefined);
  assert.equal(substring.data.saved, true);
  assert.equal(substring.data.noteStatus, 'appended');
  assert.equal(substring.data.item.note, seed + '\n前缀');
  const duplicateWithStance = await saveCatalogTool(client, 'entry', '前缀', { stance: 'preferred' });
  assert.equal(duplicateWithStance.data.saved, true, 'stance change actually saved');
  assert.equal(duplicateWithStance.data.noteStatus, 'unchanged', 'no note change reported separately');
  assert.equal(duplicateWithStance.data.item.note, substring.data.item.note);

  const replaced = await saveCatalogTool(client, 'entry', '人工明确替换', { appendNote: false });
  assert.equal(replaced.error, undefined);
  assert.equal(replaced.data.noteStatus, 'replaced');
  assert.equal(replaced.data.item.note, '人工明确替换');
  const cleared = await saveCatalogTool(client, 'entry', '', { appendNote: false });
  assert.equal(cleared.error, undefined);
  assert.equal(cleared.data.item.note, '', 'explicit replacement may still clear a note');
  assert.equal(readPart(dir, 'entry').note, '');

  memory.savePartCatalogItem(dir, 101, catalogFixture('full-dup', 'x'.repeat(1000)));
  const fullDup = await saveCatalogTool(client, 'full-dup', 'x'.repeat(1000));
  assert.equal(fullDup.error, undefined, 'full but already present is not an overflow');
  assert.equal(fullDup.data.saved, false);
  assert.equal(fullDup.data.noteStatus, 'unchanged');
});

test('M3.6 gated local actions stay read-only by default and allow only append catalog, ready work orders and new guardrails when enabled', async (t) => {
  const dir = scratch(t);
  const LOCAL_DISABLED = 'MCP 本地动作授权未开启：请在桌面端「接入 → 边界与数据」开启后重试';

  memory.savePartCatalogItem(dir, 101, {
    fullName: 'owner/kit',
    url: 'https://github.com/owner/kit',
    description: 'kit',
    language: 'TypeScript',
    licenseName: 'MIT License',
    safeLicense: true,
    stance: 'preferred',
    tags: ['charts'],
    note: '用户手工备注：必须保留',
    adoptedInRepos: ['repo:1010'],
  });
  memory.writeReposIndex(dir, 101, [
    { id: 1010, name: 'alpha', language: 'TypeScript', private: false, description: 'alpha repo' },
    { id: 1011, name: 'beta', language: 'JavaScript', private: false, description: 'beta repo' },
  ]);
  saveAccountRepoMeta(dir, '101', 'repo:1010', { status: 'active' });
  saveAccountRepoMeta(dir, '101', 'repo:1011', { status: 'archived' });
  memory.saveRepoGuardrail(dir, 101, 'repo:1010', { rule: '原有红线：禁止破坏公共 API', source: 'manual' });

  const baseDiagnostics = {
    ...emptyRuntimeDiagnostics(APP_VERSION),
    appVersion: APP_VERSION,
    appPid: process.pid,
    appRunning: true,
    policy: emptyPolicy(),
    account: { bound: true, accountId: '101', owner: 'octocat', stopped: false },
    mcpLocalActionsEnabled: false,
  };
  writeRuntimeDiagnostics(dir, baseDiagnostics);

  const client = startMcpClient(dir);
  try {
    const init = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'outbound-mcp-local-actions-test', version: '1.0.0' },
    });
    assert.equal(init.error, undefined);
    const list = await client.request('tools/list', {});
    assert.equal(list.result.tools.length, 12);

    const writeCalls = [
      ['workbench_save_part_catalog_item', { fullName: 'owner/new-kit', url: 'https://github.com/owner/new-kit', stance: 'watch' }],
      ['workbench_create_work_order', { repoKey: 'repo:1010', origin: 'manual', category: 'feature', priority: 'P1', title: 'MCP 工单' }],
      ['workbench_add_guardrail', { scope: 'global', rule: 'MCP 红线' }],
    ];
    for (const [name, args] of writeCalls) {
      const message = await client.request('tools/call', { name, arguments: args });
      assert.equal(message.result, undefined, `${name} must be rejected while disabled`);
      assert.equal(message.error?.message, LOCAL_DISABLED, name);
    }
    const logPath = path.join(dir, 'workbench-memory-accounts', '101', 'mcp-actions.jsonl');
    assert.equal(fs.existsSync(logPath), false, 'disabled attempts must not write action audit entries');

    // Enable at runtime without restarting the MCP process.
    require('../../beta-settings').saveBoundMcpAuthorization(dir, '101', true);
    writeRuntimeDiagnostics(dir, { ...baseDiagnostics, mcpLocalActionsEnabled: true });
    const enabledDiag = await callTool(client, 'workbench_get_diagnostics');
    assert.equal(enabledDiag.error, undefined);
    assert.equal(enabledDiag.data.mcpLocalActionsEnabled, true);
    assert.equal(enabledDiag.data.mcp.readOnly, false);
    assert.equal(enabledDiag.data.mcp.toolCount, 12);

    const savedExisting = await callTool(client, 'workbench_save_part_catalog_item', {
      fullName: 'owner/kit',
      url: 'https://github.com/owner/kit',
      stance: 'watch',
      note: '外部 Agent 新增备注',
      caller: 'MCP Agent A',
    });
    assert.equal(savedExisting.error, undefined);
    assert.equal(savedExisting.data.saved, true);
    assert.equal(savedExisting.data.item.note, '用户手工备注：必须保留\n外部 Agent 新增备注');
    assert.equal(savedExisting.data.item.stance, 'watch');
    assert.deepEqual(savedExisting.data.item.adoptedInRepos, ['repo:1010']);

    for (const blank of ['', '   ']) {
      const blankNote = await callTool(client, 'workbench_save_part_catalog_item', {
        fullName: 'owner/kit',
        url: 'https://github.com/owner/kit',
        stance: 'watch',
        note: blank,
        caller: 'MCP Agent A',
      });
      assert.equal(blankNote.error, undefined);
      assert.equal(blankNote.data.item.note, '用户手工备注：必须保留\n外部 Agent 新增备注', 'blank note in default append mode must preserve the existing note');
    }

    const savedNew = await callTool(client, 'workbench_save_part_catalog_item', {
      fullName: 'owner/new-kit',
      url: 'https://github.com/owner/new-kit',
      stance: 'watch',
      tags: ['charts'],
      note: '新增条目',
      caller: 'MCP Agent A',
    });
    assert.equal(savedNew.error, undefined);
    assert.equal(savedNew.data.saved, true);
    assert.equal(savedNew.data.item.fullName, 'owner/new-kit');

    const deleteAttempt = await callTool(client, 'workbench_save_part_catalog_item', { deleteFullName: 'owner/kit' });
    assert.equal(deleteAttempt.error?.message, 'MCP 本地动作禁止删除配件库条目');
    const catalogAfterDelete = await callTool(client, 'workbench_list_parts_catalog', {});
    assert.equal(catalogAfterDelete.data.totalCount, 2);

    const partsOrder = await callTool(client, 'workbench_create_work_order', {
      repoKey: 'repo:1010',
      origin: 'parts',
      part: { fullName: 'owner/new-kit', url: 'https://github.com/owner/new-kit', licenseName: 'MIT License', stance: 'watch' },
      goal: '接入图表',
      caller: 'MCP Agent A',
    });
    assert.equal(partsOrder.error, undefined);
    assert.equal(partsOrder.data.created, true);
    assert.equal(partsOrder.data.job.status, 'ready');
    assert.equal(partsOrder.data.job.origin, 'parts');
    assert.deepEqual(partsOrder.data.job.generatedBy, {
      mode: 'mcp', providerName: 'MCP Agent A', providerKind: null, traceId: null,
    });
    assert.equal(partsOrder.data.job.partRef.fullName, 'owner/new-kit');
    assert.equal(typeof partsOrder.data.job.brief.handoffPrompt, 'string');
    assert.ok(partsOrder.data.job.brief.handoffPrompt.length > 0);

    const manualOrder = await callTool(client, 'workbench_create_work_order', {
      repoKey: 'repo:1010',
      origin: 'manual',
      category: 'feature',
      priority: 'P1',
      title: 'MCP 手工工单',
      rationale: '背景',
      proposedSteps: ['步骤一'],
      caller: 'MCP Agent B',
    });
    assert.equal(manualOrder.error, undefined);
    assert.equal(manualOrder.data.created, true);
    assert.equal(manualOrder.data.job.status, 'ready');
    assert.equal(manualOrder.data.job.generatedBy.mode, 'mcp');
    assert.equal(manualOrder.data.job.generatedBy.providerName, 'MCP Agent B');
    assert.ok(manualOrder.data.job.brief.handoffPrompt.length > 0);

    const badStatus = await callTool(client, 'workbench_create_work_order', {
      repoKey: 'repo:1010', origin: 'manual', category: 'feature', priority: 'P1', title: 'x', status: 'accepted',
    });
    assert.match(badStatus.error?.message || '', /不支持的字段/);
    const unknownRepo = await callTool(client, 'workbench_create_work_order', {
      repoKey: 'repo:9999', origin: 'manual', category: 'feature', priority: 'P1', title: 'x',
    });
    assert.match(unknownRepo.error?.message || '', /未知仓库/);
    const archivedRepo = await callTool(client, 'workbench_create_work_order', {
      repoKey: 'repo:1011', origin: 'manual', category: 'feature', priority: 'P1', title: 'x',
    });
    assert.match(archivedRepo.error?.message || '', /已归档仓库/);

    const orders = await callTool(client, 'workbench_list_work_orders', {});
    assert.equal(orders.data.totalCount, 2);
    assert.ok(orders.data.items.every((job) => job.status === 'ready'));
    assert.ok(orders.data.items.every((job) => job.generatedBy.mode === 'mcp'));

    const jobsBeforeDispatch = memory.readMemoryFile(dir, '101', 'jobs');
    jobsBeforeDispatch.jobs.find((job) => job.id === manualOrder.data.job.id).status = 'dispatched';
    memory.writeMemoryFile(dir, '101', 'jobs', jobsBeforeDispatch);
    const dedupedOrder = await callTool(client, 'workbench_create_work_order', {
      repoKey: 'repo:1010',
      origin: 'manual',
      category: 'feature',
      priority: 'P1',
      title: 'MCP 手工工单',
      rationale: '背景',
      proposedSteps: ['步骤一'],
      caller: 'MCP Agent C',
    });
    assert.equal(dedupedOrder.error, undefined);
    assert.equal(dedupedOrder.data.deduplicated, true);
    assert.equal(dedupedOrder.data.job.status, 'dispatched', 'dedupe must not downgrade an active dispatched work order');
    assert.equal(dedupedOrder.data.job.generatedBy.mode, 'mcp');
    assert.equal(dedupedOrder.data.job.generatedBy.providerName, 'MCP Agent B', 'dedupe must keep the original attribution');
    const jobsAfterDedupe = memory.readMemoryFile(dir, '101', 'jobs');
    assert.equal(jobsAfterDedupe.jobs.length, 2);
    const storedDispatched = jobsAfterDedupe.jobs.find((job) => job.id === manualOrder.data.job.id);
    assert.equal(storedDispatched.status, 'dispatched');
    assert.equal(storedDispatched.generatedBy.providerName, 'MCP Agent B');

    const added = await callTool(client, 'workbench_add_guardrail', {
      scope: 'repo:1010', rule: 'MCP 新增红线：禁止引入 GPL 依赖', caller: 'MCP Agent A',
    });
    assert.equal(added.error, undefined);
    assert.equal(added.data.added, true);
    assert.equal(added.data.entry.source, 'mcp');
    assert.equal(added.data.entry.active, true);
    const addedGlobal = await callTool(client, 'workbench_add_guardrail', {
      scope: 'global', rule: 'MCP 全局红线：不得执行远端写入',
    });
    assert.equal(addedGlobal.error, undefined);
    assert.equal(addedGlobal.data.added, true);
    assert.equal(addedGlobal.data.entry.source, 'mcp');

    const guard = await callTool(client, 'workbench_get_guardrails_and_rules', {});
    const repoRules = guard.data.guardrails.byRepo['repo:1010'];
    assert.ok(repoRules.some((entry) => entry.rule === '原有红线：禁止破坏公共 API' && entry.source === 'manual' && entry.active));
    assert.ok(repoRules.some((entry) => entry.rule === 'MCP 新增红线：禁止引入 GPL 依赖' && entry.source === 'mcp'));
    assert.ok(guard.data.guardrails.global.some((entry) => entry.rule === 'MCP 全局红线：不得执行远端写入' && entry.source === 'mcp'));

    const badGuardDisable = await callTool(client, 'workbench_add_guardrail', { scope: 'repo:1010', rule: 'x', active: false });
    assert.match(badGuardDisable.error?.message || '', /仅允许新增/);
    const badGuardScope = await callTool(client, 'workbench_add_guardrail', { scope: 'repo:9999', rule: 'x' });
    assert.match(badGuardScope.error?.message || '', /未知仓库/);

    const logLines = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.ok(logLines.some((entry) => entry.tool === 'workbench_save_part_catalog_item' && entry.ok === true && entry.target === 'owner/new-kit' && entry.caller === 'MCP Agent A'));
    assert.ok(logLines.some((entry) => entry.tool === 'workbench_create_work_order' && entry.ok === true && entry.repoKey === 'repo:1010' && entry.caller === 'MCP Agent A'));
    assert.ok(logLines.some((entry) => entry.tool === 'workbench_add_guardrail' && entry.ok === true && entry.target === 'MCP 新增红线：禁止引入 GPL 依赖'));
    assert.ok(logLines.some((entry) => entry.tool === 'workbench_save_part_catalog_item' && entry.ok === false && /禁止删除/.test(entry.error || '')));
    assert.ok(logLines.some((entry) => entry.tool === 'workbench_create_work_order' && entry.ok === false && /未知仓库/.test(entry.error || '')));
    for (const entry of logLines) {
      assert.equal(typeof entry.id, 'string');
      assert.equal(typeof entry.at, 'string');
      assert.equal(Object.hasOwn(entry, 'repoKey'), true);
      assert.equal(Object.hasOwn(entry, 'error'), true);
    }

    const stored = memory.readAccountMemory(dir, 101);
    assert.equal(stored.parts.items.length, 2);
    assert.equal(stored.jobs.jobs.length, 2);
    assert.equal(fs.existsSync(path.join(dir, '.bridge-session-token')), false);
    const countBeforeStop = logLines.length;

    // Revocation on disk is effective even before the derived snapshot is republished.
    require('../../beta-settings').saveBoundMcpAuthorization(dir, '101', false);
    const revoked = await callTool(client, 'workbench_get_diagnostics');
    assert.equal(revoked.data.mcpLocalActionsEnabled, false);
    assert.equal(revoked.data.mcp.readOnly, true);
    const rejectedAfterRevocation = await client.request('tools/call', {
      name: 'workbench_add_guardrail', arguments: { scope: 'global', rule: 'must not be added after revocation' },
    });
    assert.equal(rejectedAfterRevocation.error?.message, LOCAL_DISABLED);
    assert.equal(fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).length, countBeforeStop);
    require('../../beta-settings').saveBoundMcpAuthorization(dir, '101', true);

    // Account switch stop rejects every account-scoped read and local action.
    writeRuntimeDiagnostics(dir, {
      ...baseDiagnostics,
      mcpLocalActionsEnabled: true,
      account: { bound: true, accountId: '101', owner: 'octocat', stopped: true },
    });
    const stoppedCalls = [
      ['workbench_save_part_catalog_item', { fullName: 'owner/kit', url: 'https://github.com/owner/kit', stance: 'watch', note: '停服后' }],
      ['workbench_create_work_order', { repoKey: 'repo:1010', origin: 'manual', category: 'feature', priority: 'P1', title: '停服后' }],
      ['workbench_add_guardrail', { scope: 'global', rule: '停服后' }],
      ['workbench_list_parts_catalog', {}],
    ];
    for (const [name, args] of stoppedCalls) {
      const message = await client.request('tools/call', { name, arguments: args });
      assert.equal(message.result, undefined, `${name} must be rejected after account stop`);
      assert.equal(message.error?.message, BOUND_ACCOUNT_ERROR, name);
    }
    const linesAfterStop = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/);
    assert.equal(linesAfterStop.length, countBeforeStop, 'stopped account actions must not append audit entries');
    assert.deepEqual(client.unexpected, []);
  } finally {
    const exit = await client.close();
    assert.equal(exit.code, 0);
  }
});

test('S01 compares every intentionally edited field inside the write transaction and rejects the whole stale patch', async t => {
  const dir = scratch(t);
  authorizeFixtureCatalog(dir);
  const client = await startCatalogMcp(t, dir);
  const name = 's01-atomic-conflict';
  const fullName = 'synthetic/' + name;
  const seed = { stance: 'watch', tags: ['original'], note: 'initial' };
  memory.savePartCatalogItem(dir, 101, catalogFixture(name, seed.note, { ...seed, description: 'unchanged metadata' }));
  const external = await saveCatalogTool(client, name, undefined, { stance: 'avoid', tags: ['external'] });
  assert.equal(external.error, undefined);
  assert.equal(external.data.saved, true);
  assert.deepEqual(readPart(dir, name), external.data.item);
  const bytes = fs.readFileSync(catalogPath(dir));
  const backup = fs.readFileSync(catalogPath(dir) + '.bak');
  const editor = { fullName, stance: 'preferred', tags: ['older draft'], note: 'sibling change', expectedFields: { ...seed } };
  assert.throws(() => memory.savePartCatalogItem(dir, 101, editor),
    err => err.code === 'PART_CATALOG_CONFLICT' && /定位、标签/.test(err.message));
  assert.deepEqual(fs.readFileSync(catalogPath(dir)), bytes);
  assert.deepEqual(fs.readFileSync(catalogPath(dir) + '.bak'), backup);
  assert.deepEqual(readPart(dir, name), external.data.item);

  // A patch with just the note is independent of the current stance and tags.
  memory.savePartCatalogItem(dir, 101, { fullName, expectedFields: { note: seed.note }, note: 'note only' });
  const final = readPart(dir, name);
  assert.equal(final.note, 'note only');
  assert.equal(final.stance, 'avoid');
  assert.deepEqual(final.tags, ['external']);
  assert.equal(final.description, 'unchanged metadata');
  assert.equal(final.createdAt, external.data.item.createdAt);
  for (const invalid of [
    { expectedFields: {}, stance: 'preferred' },
    { expectedFields: { tags: ['external'] }, stance: 'preferred' },
    { expectedFields: { stance: 'avoid' }, stance: 'preferred', description: 'should not be part of edit' },
    { expectedFields: { stance: 'avoid', private: true }, stance: 'preferred' },
    { expectedFields: { stance: 'avoid' }, deleteFullName: fullName },
  ]) assert.throws(() => memory.savePartCatalogItem(dir, 101, { fullName, ...invalid }), /编辑|配件字段/);
  assert.deepEqual(readPart(dir, name), final);
});

for (const [field, start, newer, attempted, message] of [
  ['stance', 'watch', 'avoid', 'preferred', /定位/],
  ['tags', ['original'], ['newer'], ['draft'], /标签/],
  ['note', 'initial', 'later', 'older editor', /备注/],
]) {
  test(`S01 an independent stale ${field} rejects even when no other field conflicts`, async t => {
    const dir = scratch(t);
    authorizeFixtureCatalog(dir);
    const client = await startCatalogMcp(t, dir);
    const name = 's01-one-' + field;
    const seed = { stance: 'watch', tags: ['original'], note: 'initial', [field]: start };
    memory.savePartCatalogItem(dir, 101, catalogFixture(name, seed.note, seed));
    const extra = field === 'note' ? { appendNote: false } : { [field]: newer };
    const later = await saveCatalogTool(client, name, field === 'note' ? newer : undefined, extra);
    assert.equal(later.data.saved, true);
    assert.deepEqual(later.data.item[field], newer);
    assert.throws(() => memory.savePartCatalogItem(dir, 101, {
      fullName: 'synthetic/' + name, [field]: attempted, expectedFields: { [field]: start },
    }), err => err.code === (field === 'note' ? 'PART_NOTE_CONFLICT' : 'PART_CATALOG_CONFLICT') && message.test(err.message));
    assert.deepEqual(readPart(dir, name), later.data.item);
  });
}

test('Follow-up A R01 100 same-record rounds: two real stdio writers, both receipts and a fresh process agree', { timeout: 60000 }, async t => {
  const dir = scratch(t);
  authorizeFixtureCatalog(dir);
  const name = 'r01-one-hundred';
  const left = await startCatalogMcp(t, dir);
  const right = await startCatalogMcp(t, dir);
  const noteLines = i => [`seed-${i}`, `left-${i}`, `right-${i}`];
  for (let i = 0; i < 100; i++) {
    const [seed, l, r] = noteLines(i);
    const reset = await saveCatalogTool(left, name, seed, { appendNote: false });
    assert.equal(reset.error, undefined);
    assert.equal(reset.data.item.note, seed);
    const results = await Promise.all([saveCatalogTool(left, name, l), saveCatalogTool(right, name, r)]);
    for (const response of results) {
      assert.equal(response.error, undefined);
      assert.equal(response.data.saved, true);
      assert.equal(response.data.noteStatus, 'appended');
    }
    const note = readPart(dir, name).note;
    assert.deepEqual(new Set(note.split('\n')), new Set([seed, l, r]), `lost append in round ${i}`);
    assert.ok(results.some(result => result.data.item.note === note), 'the actual final writer must return the exact final state');
  }
  assert.equal((await left.close()).code, 0);
  assert.equal((await right.close()).code, 0);
  const restarted = await startCatalogMcp(t, dir);
  const reported = await callTool(restarted, 'workbench_list_parts_catalog', {});
  const final = reported.data.items.find(item => item.fullName === 'synthetic/' + name);
  assert.equal(final.note, readPart(dir, name).note);
  assert.deepEqual(new Set(final.note.split('\n')), new Set(noteLines(99)));
});

test('S02 MCP whole-line comparison matches LF, CRLF, and legacy bare CR without rewriting stored separators', async t => {
  const dir = scratch(t);
  authorizeFixtureCatalog(dir);
  const client = await startCatalogMcp(t, dir);
  for (const [name, separator] of [['lf', '\n'], ['crlf', '\r\n'], ['bare-cr', '\r']]) {
    const fixture = 's02-dedupe-' + name;
    const raw = ['line one', 'line two!', 'line three'].join(separator);
    const older = await saveCatalogTool(client, fixture, 'older test note');
    assert.equal(older.data.saved, true);
    const seeded = await saveCatalogTool(client, fixture, raw, { appendNote: false });
    assert.equal(seeded.data.saved, true);
    assert.equal(readPart(dir, fixture).note, raw);
    const previous = fs.readFileSync(catalogPath(dir));
    const backup = fs.readFileSync(catalogPath(dir) + '.bak');
    for (const repeated of ['line one', 'line two!\nline three']) {
      const outcome = await saveCatalogTool(client, fixture, repeated);
      assert.equal(outcome.data.saved, false, name + ': whole existing line or group must not be appended');
      assert.equal(outcome.data.noteStatus, 'unchanged');
      assert.equal(outcome.data.item.note, raw);
      assert.deepEqual(fs.readFileSync(catalogPath(dir)), previous);
      assert.deepEqual(fs.readFileSync(catalogPath(dir) + '.bak'), backup);
    }
    const append = await saveCatalogTool(client, fixture, 'line four');
    assert.equal(append.data.saved, true);
    assert.equal(append.data.noteStatus, 'appended');
    assert.equal(append.data.item.note, raw + '\nline four', 'a true append keeps all old separator bytes');
  }
  const trailing = 's02-trailing-cr';
  const seeded = await saveCatalogTool(client, trailing, 'first\r\r', { appendNote: false });
  assert.equal(seeded.data.item.note, 'first\r\r');
  const append = await saveCatalogTool(client, trailing, 'next');
  assert.equal(append.data.item.note, 'first\r\rnext', 'append does not turn a pre-existing bare CR boundary into CRLF');
});

test('S03 no note-only or guarded tag edit renormalizes retained accepted catalog tag strings', async t => {
  const dir = scratch(t);
  const fullName = 'synthetic/s03-legacy-literal-tags';
  const user = 101;
  const legacy = [' dark mode ', 'client,server', 'two\r\nlines'];
  memory.savePartCatalogItem(dir, user, catalogFixture('s03-legacy-literal-tags', 'original note'));
  const before = readPart(dir, 's03-legacy-literal-tags');
  memory.writeMemoryFile(dir, user, 'parts', { version: 1, items: [{ ...before, tags: legacy }] });
  memory.savePartCatalogItem(dir, user, { fullName, note: 'only note', expectedFields: { note: before.note } });
  assert.deepEqual(readPart(dir, 's03-legacy-literal-tags').tags, legacy);
  memory.savePartCatalogItem(dir, user, {
    fullName, tags: [...legacy, ' new literal '], expectedFields: { tags: legacy },
  });
  const after = readPart(dir, 's03-legacy-literal-tags');
  assert.deepEqual(after.tags, [...legacy, 'new literal']);
  assert.equal(after.note, 'only note');
});
