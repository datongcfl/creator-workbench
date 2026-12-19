import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const desktopDir = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const mcpScript = path.join(desktopDir, 'workbench-mcp.mjs');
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
  'workbench_get_ai_trace_detail',
  'workbench_get_audit_log',
  'workbench_get_diagnostics',
  'workbench_get_guardrails_and_rules',
  'workbench_list_ai_traces',
  'workbench_list_parts_catalog',
  'workbench_list_repos_meta',
  'workbench_list_work_orders',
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

test('real stdio workbench MCP exposes exactly 8 read-only tools, reads account memory offline and rejects stopped accounts', async (t) => {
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
    ...emptyRuntimeDiagnostics('1.2.5-beta.3'),
    appVersion: '1.2.5-beta.3',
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
    assert.equal(init.result.serverInfo.version, '1.2.5-beta.3');
    assert.deepEqual(init.result.capabilities, { tools: {} });
    client.notify('notifications/initialized', {});
    assert.deepEqual(await client.request('ping', {}), { jsonrpc: '2.0', id: 2, result: {} });

    const list = await client.request('tools/list', {});
    assert.equal(list.error, undefined);
    const tools = list.result.tools;
    assert.equal(tools.length, 8);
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
    assert.equal(diagnostics.data.mcp.serverVersion, '1.2.5-beta.3');
    assert.equal(diagnostics.data.mcp.readOnly, true);
    assert.equal(diagnostics.data.mcp.toolCount, 8);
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
    assert.equal(diagnostics.data.mcp.toolCount, 8);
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
    assert.equal(diagnostics.data.mcp.toolCount, 8);
  } finally {
    const exit = await corruptClient.close();
    assert.equal(exit.code, 0);
  }
});
