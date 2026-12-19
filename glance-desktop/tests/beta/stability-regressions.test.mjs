import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createDebouncedTask } from '../../debounced-task.js';
import { renameWithRetry } from '../../guarded-json.js';
import { createAccountSession } from '../../account-session.js';
import { AgentEngine } from '../../agent-engine.js';
import { createBridge, startBridgeServer } from '../../../glance-github/github-bridge.mjs';

const read = (name) => fs.readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const scratch = (t, prefix = 'wb-stability-') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('force refresh propagates through summary, activity and patrol endpoints', async (t) => {
  const token = 'refresh-synthetic-token';
  let offline = false;
  const repoRow = {
    id: 1,
    name: 'sample',
    description: 'sample description',
    private: false,
    owner: { id: 101 },
    updated_at: '2026-01-01T00:00:00Z',
    html_url: 'https://example.invalid/sample',
  };
  const bridge = createBridge({
    initialOwner: 'sample',
    sessionToken: token,
    cacheTtlMs: 10 * 60 * 1000,
    runGhRaw: async () => JSON.stringify({ id: 101, login: 'sample' }),
    runGhJson: async (args) => {
      const target = args[1] || '';
      if (offline) throw new Error('synthetic offline');
      if (target.startsWith('user/repos')) return [repoRow];
      if (target.startsWith('users/sample/events')) return [];
      if (target.startsWith('search/issues')) return { total_count: 0, items: [] };
      if (target.includes('/starred')) return [];
      return [];
    },
  });
  const server = startBridgeServer(bridge, { host: '127.0.0.1', port: 0, sessionToken: token, autoWarmup: false });
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (route) => {
    const res = await fetch(base + route, { headers: { 'X-Workbench-Session-Token': token } });
    assert.equal(res.status, 200, route);
    return res.json();
  };

  await get('/api/summary?includeStars=0&refresh=1');
  await get('/api/activity?refresh=1');
  await get('/api/patrol?refresh=1');

  offline = true;
  assert.equal((await get('/api/repos?refresh=1')).stale, true);
  assert.equal((await get('/api/inbox?refresh=1')).stale, true);
  assert.equal((await get('/api/activity?refresh=1')).stale, true);

  offline = false;
  assert.equal((await get('/api/summary?includeStars=0&refresh=1')).stale, false);
  assert.equal((await get('/api/activity?refresh=1')).stale, false);
  assert.equal((await get('/api/patrol?refresh=1')).stale, false);
});

test('manual patrol refresh is wired from renderer through preload and main', () => {
  assert.match(read('preload.js'), /runPatrol: \(deep, forceRefresh = false, providerId\) => ipcRenderer\.invoke\('workbench:run-patrol', deep, Boolean\(forceRefresh\), providerId\)/);
  assert.match(read('main.js'), /workbench:run-patrol[\s\S]*?forceRefresh \? '\/api\/patrol\?refresh=1' : '\/api\/patrol'/);
  const pane = read('renderer/src/components/PatrolPane.tsx');
  assert.match(pane, /runPatrol\(false, false\)/);
  assert.match(pane, /runGenerate\(false, true\)/);
  assert.match(pane, /runGenerate\(true, true\)/);
  assert.match(read('preload.js'), /generatePatrolJobs: \(params\) => ipcRenderer\.invoke\('workbench:generate-patrol-jobs', params\)/);
  assert.match(read('main.js'), /workbench:generate-patrol-jobs/);
});

test('patrol separates source truncation from the 24-row findings display cap', async (t) => {
  const repos = Array.from({ length: 30 }, (_, i) => ({
    id: i + 1,
    name: `repo-${i}`,
    description: '',
    private: false,
    stargazers_count: 0,
    updated_at: '2026-01-01T00:00:00Z',
    html_url: `https://example.invalid/r-${i}`,
  }));
  const bridge = createBridge({
    initialOwner: 'sample',
    now: () => Date.parse('2026-01-03T00:00:00Z'),
    runGhJson: async (args) => {
      if (args[1]?.startsWith('user/repos?')) return repos;
      if (args[1]?.startsWith('search/issues?')) return { total_count: 0, items: [] };
      return [];
    },
  });
  const report = await bridge.buildPatrolReport();
  assert.equal(report.findings.length, 24);
  assert.equal(report.totalFindingsCount, 30);
  assert.equal(report.findingsTruncated, true);
  assert.equal(report.sourceTruncated, false);
  assert.equal(report.truncated, true);

  const dir = scratch(t);
  const engine = new AgentEngine(dir);
  const today = new Date().toISOString().slice(0, 10);
  engine.writeUsage({ date: today, calls: 0, lastPatrolAt: '2026-01-01T00:00:00Z' });
  await engine.runDeepPatrol(report, false);
  const recorded = engine.readUsage().lastPatrolAt;
  assert.notEqual(recorded, '2026-01-01T00:00:00Z');
  await engine.runDeepPatrol({ ...report, sourceTruncated: true, findingsTruncated: false, truncated: true }, false);
  assert.equal(engine.readUsage().lastPatrolAt, recorded);
});

test('scheduler ignores late failures after account stop or quit and honors sourceTruncated fallback', async () => {
  const { createPatrolScheduler } = await import('../../patrol-scheduler.js');
  let blocked = false;
  let errors = [];
  let pushes = 0;
  let recorded = 0;
  const engine = {
    readModelsConfig: () => { throw new Error('rule-only scheduler must not read model configuration'); },
    readUsage: () => ({ lastPatrolAt: '2000-01-01T00:00:00.000Z' }),
    recordPatrolTime: () => { recorded += 1; },
  };
  const base = {
    isBlocked: () => blocked,
    getEngine: () => engine,
    readSettings: () => ({ autoPatrolHours: 1 }),
    validatePatrol: (value) => value,
    setBackgroundError: (value) => errors.push(value),
    pushState: () => { pushes += 1; },
  };
  let mode = 'blocked-error';
  const scheduler = createPatrolScheduler({
    ...base,
    fetchPatrol: async () => {
      if (mode === 'blocked-error') { blocked = true; throw new Error('GH_ACCOUNT_CHANGED'); }
      if (mode === 'legacy-truncated') return { stale: false, truncated: true };
      if (mode === 'explicit-source') return { stale: false, truncated: true, sourceTruncated: false };
      return { stale: false, truncated: false };
    },
  });

  await scheduler.tick();
  assert.equal(errors.length, 0);
  assert.equal(pushes, 0);
  assert.equal(recorded, 0);

  blocked = false;
  mode = 'legacy-truncated';
  await scheduler.tick();
  assert.equal(recorded, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /部分或历史数据/);
  assert.equal(pushes, 1);

  mode = 'explicit-source';
  await scheduler.tick();
  assert.equal(recorded, 1);
  assert.equal(errors[1], null);
  assert.equal(pushes, 2);
});

test('scheduler guards account stop and quit and clears its timer', () => {
  const main = read('main.js');
  const scheduler = read('patrol-scheduler.js');
  assert.match(main, /isBlocked: \(\) => Boolean\(accountStopped \|\| quitting\)/);
  assert.match(main, /startPatrolScheduler/);
  assert.match(scheduler, /if \(isBlocked\(\)\) return;/);
  assert.match(scheduler, /const sourceTruncated = report\.sourceTruncated \?\? report\.truncated;/);
  assert.match(scheduler, /!report\.stale && !sourceTruncated/);
  assert.match(scheduler, /\} catch \{[\s\S]*?if \(isBlocked\(\)\) return;[\s\S]*?setBackgroundError/);
  assert.match(main, /app\.on\('before-quit'[\s\S]*?patrolScheduler\?\.stop\(\)[\s\S]*?patrolScheduler = null/);
});

test('dragging the splitter debounces disk writes and flushes pending width on quit', async (t) => {
  let writes = 0;
  const task = createDebouncedTask(() => { writes += 1; }, 20);
  for (let i = 0; i < 50; i += 1) task.schedule();
  assert.equal(writes, 0);
  assert.equal(task.pending, true);
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.equal(writes, 1);
  for (let i = 0; i < 5; i += 1) task.schedule();
  task.flush();
  assert.equal(writes, 2);
  assert.equal(task.pending, false);
  task.schedule();
  task.cancel();
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(writes, 2);
  const main = read('main.js');
  assert.match(main, /prefs\.splitWidth = clampSplitWidth\(width, w\);\s*savePrefsSoon\.schedule\(\);/);
  assert.match(main, /savePrefsSoon\.flush\(\);/);
});

test('guarded JSON rename retries transient Windows lock errors and preserves permanent failures', () => {
  let attempts = 0;
  const waits = [];
  renameWithRetry('from', 'to', {
    retries: 3,
    rename: () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error('busy');
        err.code = attempts === 1 ? 'EBUSY' : 'EPERM';
        throw err;
      }
    },
    wait: (ms) => waits.push(ms),
  });
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [25, 50]);

  let permanentAttempts = 0;
  assert.throws(() => renameWithRetry('from', 'to', {
    rename: () => {
      permanentAttempts += 1;
      const err = new Error('permanent');
      err.code = 'EIO';
      throw err;
    },
    wait: () => {},
  }), /permanent/);
  assert.equal(permanentAttempts, 1);
});

test('concurrent account reads share the in-flight pre-check while each post-check starts fresh', async () => {
  let calls = 0;
  let releasePre;
  const gate = new Promise((resolve) => { releasePre = resolve; });
  let first = true;
  const session = createAccountSession(async () => {
    calls += 1;
    if (first) {
      first = false;
      await gate;
    }
    return { id: 101, login: 'alpha' };
  });
  let workStarted = 0;
  const work = async () => {
    workStarted += 1;
    await new Promise((resolve) => setImmediate(resolve));
    return 'ok';
  };
  const reads = Array.from({ length: 5 }, () => session.read(work));
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(workStarted, 0);
  assert.equal(calls, 1);
  releasePre();
  const results = await Promise.all(reads);
  assert.deepEqual(results, ['ok', 'ok', 'ok', 'ok', 'ok']);
  assert.ok(calls > 1 && calls <= 6, `expected shared pre-check then fresh post-checks, got ${calls}`);
});

test('account change during work is caught by a post-check started after completion', async () => {
  let identity = { id: 101, login: 'alpha' };
  let calls = 0;
  const session = createAccountSession(async () => {
    calls += 1;
    return identity;
  });
  await assert.rejects(
    session.read(async () => {
      identity = { id: 202, login: 'beta' };
    }),
    (err) => err.code === 'GH_ACCOUNT_CHANGED',
  );
  assert.equal(calls, 2);
  assert.throws(() => session.assertActive(), (err) => err.code === 'GH_ACCOUNT_CHANGED');
});
