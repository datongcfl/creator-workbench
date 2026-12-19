#!/usr/bin/env node
// M3.6 developer-only end-to-end verification for workbench-mcp.mjs.
// Not packaged by scripts/package-win.mjs (which only copies top-level app files).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const desktopDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const mcpScript = path.join(desktopDir, 'workbench-mcp.mjs');
const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const memory = require('../account-memory.js');
const { saveAccountRepoMeta } = require('../account-repo-meta.js');
const {
  writeRuntimeDiagnostics, emptyRuntimeDiagnostics, emptyPolicy,
} = require('../ai-trace.js');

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
const LOCAL_TOOLS = [
  'workbench_save_part_catalog_item',
  'workbench_create_work_order',
  'workbench_add_guardrail',
];
const BOUND_ACCOUNT_ERROR = '当前工作台未绑定有效账号或已因切号停服，已拒绝读取账号数据';
const LOCAL_DISABLED_ERROR = 'MCP 本地动作授权未开启：请在桌面端「接入 → 边界与数据」开启后重试';

const startedAt = Date.now();
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-mcp-e2e-'));
let child = null;
let stepNo = 0;

function step(label) {
  stepNo += 1;
  console.log(`[${String(stepNo).padStart(2, '0')}] ${label}`);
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

function startClient(userDataDir) {
  const env = { ...process.env, WORKBENCH_USER_DATA: userDataDir };
  delete env.WORKBENCH_SESSION_TOKEN;
  delete env.WORKBENCH_WRITE_TOKEN;
  child = spawn(process.execPath, [mcpScript], {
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
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = stdoutBuffer.slice(0, newline).trim();
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (line) {
        try {
          const message = JSON.parse(line);
          if (!message || message.id === undefined || message.id === null) unexpected.push(message);
          else {
            const waiter = pending.get(message.id);
            if (!waiter) unexpected.push(message);
            else {
              pending.delete(message.id);
              clearTimeout(waiter.timer);
              waiter.resolve(message);
            }
          }
        } catch {
          unexpected.push({ malformed: line });
        }
      }
      newline = stdoutBuffer.indexOf('\n');
    }
  });
  child.once('error', (err) => {
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(err); }
    pending.clear();
  });
  child.once('exit', (code, signal) => {
    exited = true;
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`MCP exited early (code=${code}, signal=${signal}) stderr=${stderr}`));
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
      }, 10000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
  function notify(method, params = {}) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }
  function close() {
    return new Promise((resolve) => {
      if (exited) { resolve({ code: 0, signal: null }); return; }
      const timer = setTimeout(() => child.kill(), 5000);
      child.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
      child.stdin.end();
    });
  }
  return { request, notify, close, unexpected, stderr: () => stderr };
}

async function callTool(client, name, args = {}) {
  const message = await client.request('tools/call', { name, arguments: args });
  if (message.error) return { error: message.error };
  const text = message.result?.content?.[0]?.text;
  assert.equal(typeof text, 'string', `${name} must return text content`);
  return { text, data: JSON.parse(text) };
}

async function expectToolError(client, name, args, pattern) {
  const message = await client.request('tools/call', { name, arguments: args });
  assert.equal(message.result, undefined, `${name} must be rejected`);
  assert.match(message.error?.message || '', pattern, name);
  return message.error.message;
}

async function main() {
  const userDataDir = scratch;
  const logPath = path.join(userDataDir, 'workbench-memory-accounts', '101', 'mcp-actions.jsonl');

  step('Seed isolated account memory and runtime diagnostics');
  memory.savePartCatalogItem(userDataDir, 101, {
    fullName: 'owner/kit',
    url: 'https://github.com/owner/kit',
    description: 'chart kit',
    language: 'TypeScript',
    licenseName: 'MIT License',
    safeLicense: true,
    stance: 'preferred',
    tags: ['charts'],
    note: '用户手工备注：必须保留',
    adoptedInRepos: ['repo:1010'],
  });
  memory.writeReposIndex(userDataDir, 101, [
    { id: 1010, name: 'alpha', language: 'TypeScript', private: false, description: 'alpha repo' },
    { id: 1011, name: 'beta', language: 'JavaScript', private: false, description: 'beta repo' },
  ]);
  saveAccountRepoMeta(userDataDir, '101', 'repo:1010', { status: 'active' });
  saveAccountRepoMeta(userDataDir, '101', 'repo:1011', { status: 'archived' });
  memory.saveRepoGuardrail(userDataDir, 101, 'repo:1010', { rule: '原有红线：禁止破坏公共 API', source: 'manual' });
  const baseDiagnostics = {
    ...emptyRuntimeDiagnostics(pkg.version),
    appVersion: pkg.version,
    appPid: process.pid,
    appRunning: true,
    policy: emptyPolicy(),
    account: { bound: true, accountId: '101', owner: 'octocat', stopped: false },
    mcpLocalActionsEnabled: false,
  };
  writeRuntimeDiagnostics(userDataDir, baseDiagnostics);

  const client = startClient(userDataDir);
  const init = await client.request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'm3.6-verify-mcp-e2e', version: '1.0.0' },
  });
  assert.equal(init.error, undefined);
  client.notify('notifications/initialized', {});

  step('Verify tools/list exposes 12 tools (9 read-only + 3 gated local actions)');
  const list = await client.request('tools/list', {});
  const tools = list.result.tools;
  assert.equal(tools.length, 12);
  assert.deepEqual(tools.map((tool) => tool.name).sort(), EXPECTED_TOOLS);
  for (const tool of tools) {
    assert.equal(tool.inputSchema?.type, 'object', tool.name);
    assert.ok(tool.description.length > 10, tool.name);
  }
  assert.equal(tools.filter((tool) => LOCAL_TOOLS.includes(tool.name)).length, 3);

  step('Default read-only mode: diagnostics and all 9 read-only tools stay usable');
  const beforeReadFiles = listFilesRecursive(userDataDir);
  const diag = await callTool(client, 'workbench_get_diagnostics');
  assert.equal(diag.error, undefined);
  assert.equal(diag.data.mcpLocalActionsEnabled, false);
  assert.equal(diag.data.mcp.readOnly, true);
  assert.equal(diag.data.mcp.toolCount, 12);
  assert.equal(diag.data.mcp.readOnlyToolCount, 9);
  assert.equal(diag.data.mcp.localActionToolCount, 3);
  const traces = await callTool(client, 'workbench_list_ai_traces', {});
  assert.equal(traces.data.accountId, '101');
  assert.deepEqual(traces.data.items, []);
  await expectToolError(client, 'workbench_get_ai_trace_detail', {}, /id 必须是非空字符串/);
  const orders = await callTool(client, 'workbench_list_work_orders', {});
  assert.equal(orders.data.totalCount, 0);
  const guardrails = await callTool(client, 'workbench_get_guardrails_and_rules', {});
  assert.equal(guardrails.data.counts.guardrailCount, 1);
  const catalog = await callTool(client, 'workbench_list_parts_catalog', {});
  assert.equal(catalog.data.totalCount, 1);
  const repos = await callTool(client, 'workbench_list_repos_meta', {});
  assert.equal(repos.data.count, 2);
  assert.equal(repos.data.byRepo['repo:1010'].name, 'alpha');
  assert.equal(repos.data.byRepo['repo:1010'].language, 'TypeScript');
  const audit = await callTool(client, 'workbench_get_audit_log', {});
  assert.equal(audit.data.readError, null);
  // workbench_search_parts is dispatched read-only; invalid input is rejected before any GitHub call.
  await expectToolError(client, 'workbench_search_parts', { query: '' }, /query 必须为 1~120 字的字符串/);
  assert.deepEqual(listFilesRecursive(userDataDir), beforeReadFiles, 'read-only calls must not write files');

  step('Local actions are rejected by default without writing audit records');
  for (const [name, args] of [
    ['workbench_save_part_catalog_item', { fullName: 'owner/new-kit', url: 'https://github.com/owner/new-kit', stance: 'watch' }],
    ['workbench_create_work_order', { repoKey: 'repo:1010', origin: 'manual', category: 'feature', priority: 'P1', title: 'MCP 工单' }],
    ['workbench_add_guardrail', { scope: 'global', rule: 'MCP 红线' }],
  ]) {
    const message = await client.request('tools/call', { name, arguments: args });
    assert.equal(message.result, undefined);
    assert.equal(message.error?.message, LOCAL_DISABLED_ERROR, name);
  }
  assert.equal(fs.existsSync(logPath), false);

  step('Enable local actions at runtime without restarting the MCP process');
  require('../beta-settings').saveBoundMcpAuthorization(userDataDir, '101', true);
  writeRuntimeDiagnostics(userDataDir, { ...baseDiagnostics, mcpLocalActionsEnabled: true });
  const enabledDiag = await callTool(client, 'workbench_get_diagnostics');
  assert.equal(enabledDiag.data.mcpLocalActionsEnabled, true);
  assert.equal(enabledDiag.data.mcp.readOnly, false);

  step('Catalog local action appends notes, keeps adopted repos and forbids deletion');
  const savedExisting = await callTool(client, 'workbench_save_part_catalog_item', {
    fullName: 'owner/kit', url: 'https://github.com/owner/kit', stance: 'watch',
    note: '外部 Agent 新增备注', caller: 'MCP Agent A',
  });
  assert.equal(savedExisting.error, undefined);
  assert.equal(savedExisting.data.item.note, '用户手工备注：必须保留\n外部 Agent 新增备注');
  assert.deepEqual(savedExisting.data.item.adoptedInRepos, ['repo:1010']);
  const savedNew = await callTool(client, 'workbench_save_part_catalog_item', {
    fullName: 'owner/new-kit', url: 'https://github.com/owner/new-kit', stance: 'watch',
    tags: ['charts'], note: '新增条目', caller: 'MCP Agent A',
  });
  assert.equal(savedNew.data.saved, true);
  await expectToolError(client, 'workbench_save_part_catalog_item', { deleteFullName: 'owner/kit' }, /禁止删除配件库条目/);
  assert.equal((await callTool(client, 'workbench_list_parts_catalog', {})).data.totalCount, 2);

  step('Work-order local action creates ready L0 drafts only and rejects terminal or archived targets');
  const partsOrder = await callTool(client, 'workbench_create_work_order', {
    repoKey: 'repo:1010', origin: 'parts',
    part: { fullName: 'owner/new-kit', url: 'https://github.com/owner/new-kit', licenseName: 'MIT License', stance: 'watch' },
    goal: '接入图表', caller: 'MCP Agent A',
  });
  assert.equal(partsOrder.error, undefined);
  assert.equal(partsOrder.data.job.status, 'ready');
  assert.equal(partsOrder.data.job.origin, 'parts');
  assert.deepEqual(partsOrder.data.job.generatedBy, {
    mode: 'mcp', providerName: 'MCP Agent A', providerKind: null, traceId: null,
  });
  assert.ok(partsOrder.data.job.brief.handoffPrompt.length > 0);
  const manualOrder = await callTool(client, 'workbench_create_work_order', {
    repoKey: 'repo:1010', origin: 'manual', category: 'feature', priority: 'P1',
    title: 'MCP 手工工单', rationale: '背景', proposedSteps: ['步骤一'], caller: 'MCP Agent B',
  });
  assert.equal(manualOrder.data.job.status, 'ready');
  assert.equal(manualOrder.data.job.generatedBy.mode, 'mcp');
  await expectToolError(client, 'workbench_create_work_order', {
    repoKey: 'repo:1010', origin: 'manual', category: 'feature', priority: 'P1', title: 'x', status: 'accepted',
  }, /不支持的字段/);
  await expectToolError(client, 'workbench_create_work_order', {
    repoKey: 'repo:9999', origin: 'manual', category: 'feature', priority: 'P1', title: 'x',
  }, /未知仓库/);
  await expectToolError(client, 'workbench_create_work_order', {
    repoKey: 'repo:1011', origin: 'manual', category: 'feature', priority: 'P1', title: 'x',
  }, /已归档仓库/);
  const storedOrders = await callTool(client, 'workbench_list_work_orders', {});
  assert.equal(storedOrders.data.totalCount, 2);
  assert.ok(storedOrders.data.items.every((job) => job.status === 'ready' && job.generatedBy.mode === 'mcp'));

  step('Guardrail local action only appends active mcp guardrails and preserves user rules');
  const addedRepo = await callTool(client, 'workbench_add_guardrail', {
    scope: 'repo:1010', rule: 'MCP 新增红线：禁止引入 GPL 依赖', caller: 'MCP Agent A',
  });
  assert.equal(addedRepo.error, undefined);
  assert.equal(addedRepo.data.entry.source, 'mcp');
  assert.equal(addedRepo.data.entry.active, true);
  const addedGlobal = await callTool(client, 'workbench_add_guardrail', { scope: 'global', rule: 'MCP 全局红线：不得执行远端写入' });
  assert.equal(addedGlobal.data.added, true);
  const guardAfter = await callTool(client, 'workbench_get_guardrails_and_rules', {});
  assert.ok(guardAfter.data.guardrails.byRepo['repo:1010'].some((entry) => entry.rule === '原有红线：禁止破坏公共 API' && entry.source === 'manual' && entry.active));
  await expectToolError(client, 'workbench_add_guardrail', { scope: 'repo:1010', rule: 'x', active: false }, /仅允许新增/);
  await expectToolError(client, 'workbench_add_guardrail', { scope: 'repo:9999', rule: 'x' }, /未知仓库/);

  step('Audit log records successful and rejected local actions with account isolation');
  const entries = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.ok(entries.some((entry) => entry.tool === 'workbench_save_part_catalog_item' && entry.ok === true && entry.target === 'owner/new-kit'));
  assert.ok(entries.some((entry) => entry.tool === 'workbench_create_work_order' && entry.ok === true && entry.repoKey === 'repo:1010'));
  assert.ok(entries.some((entry) => entry.tool === 'workbench_add_guardrail' && entry.ok === true && entry.target === 'MCP 新增红线：禁止引入 GPL 依赖'));
  assert.ok(entries.some((entry) => entry.tool === 'workbench_save_part_catalog_item' && entry.ok === false && /禁止删除/.test(entry.error || '')));
  assert.ok(entries.some((entry) => entry.tool === 'workbench_create_work_order' && entry.ok === false && /未知仓库/.test(entry.error || '')));
  for (const entry of entries) {
    assert.equal(typeof entry.id, 'string');
    assert.equal(typeof entry.at, 'string');
    assert.equal(Object.hasOwn(entry, 'repoKey'), true);
    assert.equal(Object.hasOwn(entry, 'error'), true);
  }
  const accountRoots = fs.readdirSync(path.join(userDataDir, 'workbench-memory-accounts'));
  assert.deepEqual(accountRoots, ['101']);
  assert.equal(fs.existsSync(path.join(userDataDir, '.bridge-session-token')), false);

  step('Account switch stop rejects reads and local actions and stops appending audit entries');
  const auditCountBeforeStop = entries.length;
  writeRuntimeDiagnostics(userDataDir, {
    ...baseDiagnostics,
    mcpLocalActionsEnabled: true,
    account: { bound: true, accountId: '101', owner: 'octocat', stopped: true },
  });
  for (const [name, args] of [
    ['workbench_save_part_catalog_item', { fullName: 'owner/kit', url: 'https://github.com/owner/kit', stance: 'watch', note: '停服后' }],
    ['workbench_create_work_order', { repoKey: 'repo:1010', origin: 'manual', category: 'feature', priority: 'P1', title: '停服后' }],
    ['workbench_add_guardrail', { scope: 'global', rule: '停服后' }],
    ['workbench_list_parts_catalog', {}],
    ['workbench_search_parts', { query: 'dashboard charts' }],
  ]) {
    const message = await client.request('tools/call', { name, arguments: args });
    assert.equal(message.result, undefined, name);
    assert.equal(message.error?.message, BOUND_ACCOUNT_ERROR, name);
  }
  const linesAfterStop = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/);
  assert.equal(linesAfterStop.length, auditCountBeforeStop);

  assert.deepEqual(client.unexpected, []);
  const exit = await client.close();
  assert.equal(exit.code, 0);
  assert.equal(client.stderr().trim(), '');
  child = null;

  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 15000, `verify-mcp-e2e must finish within 15s (took ${elapsed}ms)`);
  console.log(`PASS verify-mcp-e2e: 12 tools, read-only default, gated local actions, audit log, stop isolation (${elapsed}ms)`);
}

try {
  await main();
} catch (err) {
  console.error(`FAIL verify-mcp-e2e: ${err?.stack || err}`);
  process.exitCode = 1;
} finally {
  if (child && !child.killed) {
    try { child.kill(); } catch { /* ignore cleanup */ }
  }
  try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* ignore cleanup */ }
}
