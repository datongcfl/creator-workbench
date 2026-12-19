import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createBridge, startBridgeServer } from '../../glance-github/github-bridge.mjs';

// Historical integration cases are preserved byte-for-byte in
// docs/archive/gate-engine-v1.2.4.test.txt. Current Beta intentionally cannot
// execute models, MCP, or remote writes. These tests retain the pure decision,
// exact-SHA, pagination, cache, read-session, and rejection contracts without
// switching policy off to make historical success assertions pass.
const require = createRequire(import.meta.url);
const { AgentEngine } = require('../agent-engine.js');
const betaPolicy = require('../beta-policy.js');
const { DualGateEngine, enforceVerdictInvariant } = require('../dual-gate-engine.js');
const { AuditLog } = require('../audit-log.js');
const { WriteGateway, ALLOWED_WRITE_ACTIONS } = require('../write-guard.js');

const roles = ['架构守门员', '红队挑刺官', '工程实用官'];
const completeReviewers = () => roles.map(role => ({ role, ok: true, stance: 'approve', bullets: ['合成评审意见'] }));
const decision = patch => enforceVerdictInvariant({ reviewers: completeReviewers(), expectedCount: 3,
  expectedRoles: roles, synthesis: { verdict: 'pass' }, ...patch });

for (const [label, patch, expected] of [
  ['complete independent seats', {}, 'pass'],
  ['only one seat', { reviewers: completeReviewers().slice(0, 1) }, 'incomplete'],
  ['duplicate roles', { reviewers: [0, 1, 2].map(() => completeReviewers()[0]) }, 'incomplete'],
  ['empty role and bullets', { reviewers: [completeReviewers()[0], { role: '', ok: true, bullets: [] }] }, 'incomplete'],
  ['failed chair', { chairError: 'synthetic chair failure' }, 'incomplete'],
  ['unparsed plain text', { synthesis: null, rawChairText: '普通文本，不是决议结构' }, 'incomplete'],
  ['rejecting seat', { reviewers: completeReviewers().map((r, i) => ({ ...r, stance: i === 1 ? 'reject' : r.stance })) }, 'block'],
]) test(`pure historical governance remains: ${label}`, () => {
  const result = decision(patch);
  assert.equal(result.verdict, expected);
  assert.equal(result.canAuthorizeMerge, expected === 'pass');
  assert.equal(result.status, expected === 'block' ? 'blocked' : expected === 'pass' ? 'complete' : 'incomplete');
});

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-current-contract-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const detail = { owner: 'owner', repo: 'demo', number: 12, kind: 'pr', title: 'Small change',
  body: 'Synthetic text', state: 'OPEN', mergeable: 'MERGEABLE', additions: 2, deletions: 1,
  changedFiles: 1, comments: [], labels: [], files: [], author: 'sample', headRefOid: 'sha-one' };

test('M1 model entry points require real configuration and keep writes and MCP disabled', async t => {
  assert.equal(betaPolicy.readOnly, true);
  assert.equal(betaPolicy.allowModels, true);
  assert.equal(betaPolicy.allowGitHubWrites, false);
  assert.equal(betaPolicy.allowMcp, false);
  const engine = new AgentEngine(temp(t));
  assert.ok(Array.isArray(engine.detectLocalClis()));
  await assert.rejects(engine.callProvider({ kind: 'api', baseUrl: 'http://example.com/v1' }, 'review', 'synthetic'), /Base URL/);
  await assert.rejects(engine.callCliProvider({ command: 'not-a-real-cli' }, 'review', 'synthetic'), /未找到可执行命令/);
  const ordinary = await engine.reviewInboxItem(detail, false);
  assert.equal(ordinary.mode, 'rule');
  const forced = await engine.reviewInboxItem(detail, true);
  assert.equal(forced.mode, 'rule', 'forceAi without a configured provider stays on local rules');
  assert.match(forced.aiError, /未配置默认模型或本机 CLI/);
  assert.throws(() => engine.getMcpConfig(), /未启用 MCP/);
});

test('current gate execution cannot authorize from disabled seats, including old special prompts', async t => {
  const dir = temp(t);
  const engine = new AgentEngine(dir);
  engine.saveModelProvider({ id: 'synthetic', kind: 'cli', name: 'Synthetic disabled engine',
    preset: 'custom', command: 'not-a-real-cli', args: [], setAsActive: true });
  const gate = new DualGateEngine(dir, engine);
  for (const topic of ['complete single', 'CASE_SINGLE_ONE_ROLE', 'CASE_SINGLE_DUPLICATE_ROLE',
    'CASE_SINGLE_EMPTY_ROLE', 'CASE_CHAIR_FAIL', 'CASE_REASONING_ONLY', 'CASE_PLAIN_TEXT', 'CASE_REJECT', 'CASE_SLOW_ABORT']) {
    const record = await gate.runGate({ topic, domainPack: 'github', gate: 'post', mode: 'single',
      targetRepo: 'demo', targetInboxItem: { repo: 'demo', number: 12, kind: 'pr' },
      targetHeadSha: 'sha-one', leadProviderId: 'synthetic' });
    assert.equal(record.status, 'incomplete', topic);
    assert.equal(record.verdict, 'incomplete', topic);
    assert.equal(record.canAuthorizeMerge, false, topic);
    assert.equal(gate.checkMergeAuthorization({ repo: 'demo', number: 12, headSha: 'sha-one' }).allowed, false);
  }
  assert.equal(gate.activeRun, null);
});

test('pure stored authorization remains tied to the exact reviewed SHA', t => {
  const dir = temp(t);
  const gate = new DualGateEngine(dir, new AgentEngine(dir));
  gate.writeHistory([{ id: 'synthetic-gate', gate: 'post', status: 'complete', verdict: 'pass',
    canAuthorizeMerge: true, targetRepo: 'demo', targetInboxItem: { repo: 'demo', number: 12, kind: 'pr' },
    targetHeadSha: 'sha-one' }]);
  assert.equal(gate.checkMergeAuthorization({ repo: 'demo', number: 12, headSha: 'sha-one' }).allowed, true);
  assert.equal(gate.checkMergeAuthorization({ repo: 'demo', number: 12, headSha: 'sha-two' }).allowed, false);
  assert.equal(gate.checkMergeAuthorization({ repo: 'other', number: 12, headSha: 'sha-one' }).allowed, false);
  assert.equal(gate.checkMergeAuthorization({ repo: 'demo', number: 13, headSha: 'sha-one' }).allowed, false);
  assert.equal(gate.checkMergeAuthorization({ repo: 'demo', number: 12, headSha: '' }).allowed, false);
});

test('corrupt model/history reports errors and local audit does not hide malformed lines', t => {
  const dir = temp(t);
  fs.writeFileSync(path.join(dir, 'ai-models.json'), '{bad json');
  fs.writeFileSync(path.join(dir, 'gate-history.json'), '{bad json');
  const engine = new AgentEngine(dir);
  const gate = new DualGateEngine(dir, engine);
  assert.ok(engine.getPublicModelConfig().readError);
  assert.ok(gate.getConfig().readError);
  const audit = new AuditLog(dir);
  audit.append({ action: 'synthetic_event', owner: 'owner', repo: 'demo', ok: false, blocked: true });
  fs.appendFileSync(audit.logPath, 'NOT_JSON\n');
  const result = audit.read(20);
  assert.equal(result.items.length, 1);
  assert.ok(result.readError);
  assert.equal(fs.readFileSync(path.join(dir, 'ai-models.json'), 'utf8'), '{bad json');
  assert.equal(fs.readFileSync(path.join(dir, 'gate-history.json'), 'utf8'), '{bad json');
});

test('standalone outbound MCP speaks read-only stdio without creating hidden local records', async t => {
  const dir = temp(t);
  const { code, stdout, stderr } = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve(import.meta.dirname, '..', 'workbench-mcp.mjs')], {
      env: { ...process.env, WORKBENCH_USER_DATA: dir }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', c => { stdout += c; });
    child.stderr.on('data', c => { stderr += c; });
    child.once('error', reject);
    child.once('close', code => resolve({ code, stdout, stderr }));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'gate-engine-test', version: '1' } } }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
    child.stdin.end();
  });
  assert.equal(code, 0, stderr);
  const messages = stdout.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const init = messages.find(message => message.id === 1);
  const list = messages.find(message => message.id === 2);
  assert.ok(init?.result?.serverInfo?.name);
  assert.equal(list?.result?.tools?.length, 12);
  assert.deepEqual(fs.readdirSync(dir), [], 'read-only MCP must not create local records before a request');
});

test('Beta write gateway never invokes executors even when the caller requests writes', async t => {
  const dir = temp(t);
  let calls = 0;
  for (const allowWrites of [false, true]) {
    const gateway = new WriteGateway({ auditLog: new AuditLog(dir), allowWrites });
    for (const action of ALLOWED_WRITE_ACTIONS) {
      await assert.rejects(gateway.executeWrite({ action, repo: 'demo', fullName: 'owner/demo',
        number: 12, expectedHeadSha: 'sha-one', title: 'Synthetic' }, async () => { calls++; return { ok: true }; }), /只读/);
    }
  }
  assert.equal(calls, 0);
});

function item(n) { return { number: n, title: `PR ${n}`, html_url: `https://github.com/owner/demo/pull/${n}`,
  repository_url: 'https://api.github.com/repos/owner/demo', user: { login: 'owner' },
  created_at: '2026-12-16T00:00:00.000Z', updated_at: '2026-12-17T08:00:00.000Z', comments: 0 }; }
function readFixture({ total = 31, now = () => Date.now(), fail = () => false, pages = 5 } = {}) {
  return createBridge({ initialOwner: 'owner', now, inboxPageSize: 30, inboxMaxPages: pages, cacheTtlMs: 60_000,
    runGhRaw: async args => {
      const endpoint = String(args[1] || '');
      if (args[0] !== 'api') throw new Error('unexpected non-read command');
      if (endpoint === 'user') return JSON.stringify({ id: 101, login: 'owner' });
      if (fail()) throw new Error('GitHub 503 synthetic read failure');
      if (endpoint.startsWith('user/repos')) return JSON.stringify([{ id: 1001, owner: { id: 101, login: 'owner' },
        name: 'demo', description: 'Synthetic', private: false, language: 'JS', stargazers_count: 5,
        updated_at: '2026-12-17T08:00:00.000Z', html_url: 'https://github.com/owner/demo' }]);
      if (endpoint.startsWith('users/owner/starred') || endpoint.startsWith('users/owner/events')) return '[]';
      if (endpoint.startsWith('search/issues')) {
        if (!endpoint.includes('is%3Apr')) return JSON.stringify({ total_count: 0, incomplete_results: false, items: [] });
        const page = Number(endpoint.match(/[?&]page=(\d+)/)?.[1] || 1);
        const start = (page - 1) * 30;
        return JSON.stringify({ total_count: total, incomplete_results: false,
          items: Array.from({ length: Math.max(0, Math.min(30, total - start)) }, (_, i) => item(start + i + 1)) });
      }
      throw new Error(`unexpected read endpoint: ${endpoint}`);
    } });
}

test('historical pagination and stale-cache claims remain independently testable', async () => {
  let time = Date.parse('2026-12-17T10:00:00Z');
  let offline = false;
  const bridge = readFixture({ now: () => time, fail: () => offline });
  const inbox = await bridge.loadInbox();
  assert.equal(inbox.items.length, 31);
  assert.equal(inbox.returnedCount, 31);
  assert.equal(inbox.totalCount, 31);
  assert.equal(inbox.truncated, false);
  const first = await bridge.buildPatrolReport();
  assert.equal(first.stale, false);
  time += 120_000;
  offline = true;
  const fallback = await bridge.buildPatrolReport();
  assert.equal(fallback.stale, true);
  assert.equal(fallback.checkedAt, first.checkedAt);
  assert.ok(fallback.staleError);
  const capped = await readFixture({ total: 35, pages: 1 }).loadInbox();
  assert.equal(capped.returnedCount, 30);
  assert.equal(capped.totalCount, 35);
  assert.equal(capped.truncated, true);
  assert.match(capped.truncationWarning, /35/);
});

test('read routes require a session and valid synthetic identity reads succeed', async t => {
  const bridge = readFixture();
  const server = startBridgeServer(bridge, { host: '127.0.0.1', port: 0,
    sessionToken: 'synthetic-session', autoWarmup: false });
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const endpoint of ['/api/whoami', '/api/summary', '/api/repos', '/api/stars', '/api/activity', '/api/inbox', '/api/patrol', '/api/refresh']) {
    const denied = await fetch(base + endpoint);
    assert.equal(denied.status, 403, endpoint);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
  }
  for (const endpoint of ['/api/summary', '/api/repos', '/api/inbox']) {
    const result = await fetch(base + endpoint, { headers: { 'X-Workbench-Session-Token': 'synthetic-session' } });
    assert.equal(result.status, 200, endpoint);
  }
});

test('existing write routes stay refused by Beta and never run real or mock gh writes', async t => {
  const dir = temp(t);
  let calls = 0;
  const bridge = createBridge({ initialOwner: 'owner', auditLog: new AuditLog(dir), allowWrites: true,
    runGhRaw: async () => { calls++; throw new Error('should never call gh for denied write'); } });
  const server = startBridgeServer(bridge, { host: '127.0.0.1', port: 0,
    sessionToken: 'synthetic-session', autoWarmup: false });
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const routes = [
    ['/api/inbox/approve', { repo: 'demo', number: 12, kind: 'pr', expectedHeadSha: 'sha-one' }],
    ['/api/inbox/reject', { repo: 'demo', number: 12, kind: 'pr', reason: 'Synthetic' }],
    ['/api/issues/create', { repo: 'demo', title: 'Synthetic' }],
    ['/api/parts/star', { fullName: 'owner/demo', star: true }],
  ];
  for (const [endpoint, body] of routes) {
    const response = await fetch(base + endpoint, { method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Workbench-Session-Token': 'synthetic-session' }, body: JSON.stringify(body) });
    assert.equal(response.status, 403, endpoint);
  }
  assert.equal(calls, 0);
  const logs = new AuditLog(dir).read(20);
  assert.equal(logs.items.length, routes.length);
  assert.ok(logs.items.every(row => row.blocked && !row.ok));
});
