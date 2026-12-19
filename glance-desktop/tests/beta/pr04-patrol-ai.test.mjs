import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createAiTaskRegistry } from '../../ai-task-registry.js';
import { AgentEngine } from '../../agent-engine.js';
import { loadDashboardData } from '../../dashboard-data.js';
import { AiTraceStore } from '../../ai-trace.js';
import { publicJobProjection, savePatrolPolicy } from '../../account-memory.js';

const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-pr04-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const immediate = () => new Promise(resolve => setImmediate(resolve));

test('PR04 one remaining reservation lets only one of ten attempts reach the loopback model across two engines', async t => {
  const dir = scratch(t);
  const first = new AgentEngine(dir);
  const second = new AgentEngine(dir);
  first.writeModelsConfig({ providers: [], dailyLimit: 5 });
  const starting = first.readUsage();
  first.writeUsage({ ...starting, calls: 4, lastPatrolAt: '2026-12-01T00:00:00Z' });
  let arrived = 0;
  let release = () => {};
  let received;
  const hit = new Promise(resolve => { received = resolve; });
  const server = createServer((req, res) => {
    arrived++;
    req.resume();
    received();
    release = () => res.end('{"choices":[{"message":{"content":"synthetic response"}}]}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const provider = { kind: 'api', baseUrl: `http://127.0.0.1:${server.address().port}`, model: 'synthetic', apiKey: 'synthetic-test-string' };
  const all = Promise.allSettled(Array.from({ length: 10 }, (_, i) =>
    (i % 2 ? first : second).callProvider(provider, 'local synthetic input', 'local synthetic only', 20)));
  await hit;
  await immediate();
  assert.equal(second.readUsage().calls, 5, 'the last slot is reserved before the first response returns');
  const savedTime = second.recordPatrolTime();
  release();
  const results = await all;
  assert.equal(arrived, 1);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.ok(results.filter(item => item.status === 'rejected').every(item => item.reason.code === 'AI_QUOTA_EXHAUSTED'));
  assert.equal(first.readUsage().calls, 5, 'completing the request never consumes the same slot again');
  assert.equal(first.readUsage().lastPatrolAt, savedTime, 'quota reservation cannot erase patrol metadata');
});

test('PR06 CLI reserves one final slot before spawn, then old-day usage does not carry across UTC dates', async t => {
  const dir = scratch(t);
  const first = new AgentEngine(dir);
  const second = new AgentEngine(dir);
  first.writeModelsConfig({ providers: [], dailyLimit: 5 });
  const starting = first.readUsage();
  const priorPatrol = '2026-12-01T00:00:00Z';
  first.writeUsage({ ...starting, calls: 4, lastPatrolAt: priorPatrol });

  const fixture = join(dir, 'synthetic-cli.cjs');
  const arrivals = join(dir, 'cli-arrivals.txt');
  writeFileSync(fixture, [
    "const fs = require('node:fs');",
    "fs.appendFileSync(process.argv[2], 'spawned');",
    "process.stdin.resume();",
    "process.stdin.on('end', () => process.stdout.write('synthetic local result'));",
  ].join(' '));
  const provider = { kind: 'cli', preset: 'custom', command: process.execPath, args: [fixture, arrivals] };
  const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) =>
    (i % 2 ? first : second).callProvider(provider, 'synthetic system', 'synthetic data')));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.ok(results.filter(result => result.status === 'rejected').every(result => result.reason.code === 'AI_QUOTA_EXHAUSTED'));
  assert.equal(readFileSync(arrivals, 'utf8'), 'spawned', 'only one child really started');
  assert.equal(second.readUsage().calls, 5);

  first.writeUsage({ date: '2000-01-01', calls: 5, lastPatrolAt: priorPatrol });
  assert.equal(await second.callProvider(provider, '', 'next UTC date'), 'synthetic local result');
  assert.equal(first.readUsage().date, new Date().toISOString().slice(0, 10));
  assert.equal(first.readUsage().calls, 1);
  assert.equal(first.readUsage().lastPatrolAt, priorPatrol);
});

test('PR04 failed and cancelled outbound attempts count, while preflight or prior cancellation send nothing', async t => {
  const engine = new AgentEngine(scratch(t));
  let arrivals = 0;
  let secondArrived;
  const waiting = new Promise(resolve => { secondArrived = resolve; });
  const server = createServer((req, res) => {
    arrivals++;
    req.resume();
    if (arrivals === 1) { res.writeHead(503); res.end('synthetic unavailable'); }
    else secondArrived();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const provider = { kind: 'api', baseUrl: `http://127.0.0.1:${server.address().port}`, model: 'synthetic', apiKey: 'synthetic-test-string' };
  await assert.rejects(engine.callProvider(provider, '', ''), /503/);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(engine.callProvider(provider, '', '', 10, aborted.signal), /已中止/);
  await assert.rejects(engine.callProvider({ ...provider, baseUrl: 'file:///invalid' }, '', ''), /Base URL/);
  const later = new AbortController();
  const outcome = assert.rejects(engine.callProvider(provider, '', '', 10, later.signal), /已中止/);
  await waiting;
  later.abort();
  await outcome;
  assert.equal(arrivals, 2);
  assert.equal(engine.readUsage().calls, 2);
});

test('PR04 running tasks have isolated cancellation, steps, engines and termination', async () => {
  const events = [];
  let ids = 0;
  const registry = createAiTaskRegistry({ id: () => 'sample-' + ++ids, onChange: event => events.push(event) });
  const first = registry.start({ taskLabel: 'one', providerName: 'first engine', stepLabel: 'prepare' });
  const second = registry.start({ taskLabel: 'two', providerName: 'second engine', stepLabel: 'run' });
  assert.deepEqual(registry.snapshot().activeRuns.map(run => [run.id, run.providerName, run.status]),
    [['sample-1', 'first engine', 'running'], ['sample-2', 'second engine', 'running']]);
  assert.deepEqual(registry.cancel(first.id), { cancelled: true, count: 1 });
  assert.deepEqual(registry.cancel(first.id), { cancelled: false, count: 0 });
  assert.equal(first.controller.signal.aborted, true);
  assert.equal(second.controller.signal.aborted, false);
  assert.equal(registry.step(first.id, 'unexpected late update'), false);
  assert.equal(registry.step(second.id, 'still running'), true);
  assert.equal(registry.finish(first.id, { id: 'trace-one', status: 'aborted' }), true);
  assert.equal(registry.snapshot().activeRuns[0].stepLabel, 'still running');
  assert.equal(registry.snapshot().latestTrace.id, 'trace-one');
  registry.clear();
  assert.equal(second.controller.signal.aborted, true);
  assert.equal(registry.finish(second.id, { id: 'late-cross-account' }), false);
  assert.deepEqual(events.at(-1), { activeRuns: [], activeRun: null, latestTrace: null });
});

test('PR06 ending either concurrent task first leaves the other independently cancellable', () => {
  for (const finishFirst of [0, 1]) {
    let seq = 0;
    const registry = createAiTaskRegistry({ id: () => 'synthetic-' + ++seq });
    const tasks = [registry.start({ taskLabel: 'A', providerName: 'engine A' }),
      registry.start({ taskLabel: 'B', providerName: 'engine B' })];
    assert.equal(registry.finish(tasks[finishFirst].id, { id: 'done' }), true);
    const remaining = tasks[1 - finishFirst];
    assert.deepEqual(registry.snapshot().activeRuns.map(run => run.id), [remaining.id]);
    assert.equal(remaining.controller.signal.aborted, false);
    registry.cancel(remaining.id);
    assert.equal(remaining.controller.signal.aborted, true);
    assert.equal(tasks[finishFirst].controller.signal.aborted, false);
  }
});

test('PR04 more than 24 raw rules survive as a scan result without consult of contracts or models', async () => {
  const repos = Array.from({ length: 31 }, (_, i) => ({
    id: String(i + 1), name: 'repo-' + i, isPrivate: true, description: '暂无简介',
    url: 'https://github.com/test/repo-' + i, updatedAt: '2026-12-01T00:00:00Z',
  }));
  const snapshot = await loadDashboardData(async route => ({
    status: 200, ok: true,
    json: ({
      '/api/summary': { owner: 'test', totalRepos: 31, publicCount: 0, privateCount: 31, latestUpdate: '', recentStarsCount: null },
      '/api/repos': { items: repos, count: repos.length },
      '/api/stars': { items: [], count: 0 },
      '/api/activity': { featured: [], events: [] },
      '/api/inbox': { items: [], prCount: 0, issueCount: 0, returnedCount: 0, totalCount: 0 },
    })[route.split('?')[0]],
  }));
  assert.equal(snapshot.patrol.findings.length, 31);
  assert.equal(snapshot.patrol.returnedFindingsCount, 31);
  assert.equal(snapshot.patrol.findingsTruncated, false);
  assert.ok(snapshot.patrol.batchId);
});

test('PR04 job stages count the whole persisted collection without taking dismissed or rejected as completed', () => {
  const jobs = [...Array.from({ length: 101 }, () => ({ status: 'ready', createdAt: '2026-12-02T00:00:00Z' })),
    { status: 'dispatched', createdAt: '2026-12-03T00:00:00Z' },
    { status: 'accepted', createdAt: '2026-12-02T00:00:00Z' },
    { status: 'rejected', createdAt: '2026-12-02T00:00:00Z' },
    { status: 'dismissed', createdAt: '2026-12-02T00:00:00Z' }];
  const projected = publicJobProjection(jobs);
  assert.equal(projected.jobs.length, 100);
  assert.deepEqual(projected.jobCounts, { ready: 101, dispatched: 1, accepted: 1 });
});

test('PR04 patrol result history records scan and generation times with account scope intact', t => {
  const dir = scratch(t);
  const scanBatchId = '9876aa00-5500-4422-bb55-12345678aaab';
  const scanCheckedAt = '2026-12-01T00:00:00Z';
  const finishedAt = '2026-12-01T00:00:59Z';
  const saved = AiTraceStore.appendTrace(dir, {
    accountId: '101', taskType: 'patrol_plan', status: 'ok', scanBatchId, scanCheckedAt, finishedAt,
    parsedSummary: 'Synthetic result',
  });
  const list = AiTraceStore.listTraces(dir, { accountId: '101' }).items;
  assert.equal(list[0].scanBatchId, scanBatchId);
  assert.equal(list[0].scanCheckedAt, scanCheckedAt);
  assert.equal(list[0].finishedAt, finishedAt);
  assert.equal(AiTraceStore.getTraceDetail(dir, saved.id, { accountId: '101' }).scanBatchId, scanBatchId);
  assert.deepEqual(AiTraceStore.listTraces(dir, { accountId: '202' }).items, []);
});

test('PR04 atomic contract toggle intents apply to latest saved scopes across overlapping windows', t => {
  const dir = scratch(t);
  const ids = ['101', 'repo:7'];
  const start = savePatrolPolicy(dir, ...ids, { enabled: true, scopes: ['deps'] });
  assert.deepEqual(start['repo:7'].scopes, ['deps']);
  savePatrolPolicy(dir, ...ids, { toggleScope: 'feature' });
  savePatrolPolicy(dir, ...ids, { toggleScope: 'hygiene' });
  const latest = savePatrolPolicy(dir, ...ids, { toggleScope: 'feature', cadenceDays: 14 });
  assert.deepEqual(latest['repo:7'].scopes, ['deps', 'hygiene']);
  assert.equal(latest['repo:7'].cadenceDays, 14);
  assert.throws(() => savePatrolPolicy(dir, ...ids, { toggleScope: 'deps', scopes: [] }), /修改|范围|无效/);
});
