import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createBridge } from '../../../glance-github/github-bridge.mjs';

const require = createRequire(import.meta.url);
const core = require('../../parts-search-core.js');
const memory = require('../../account-memory.js');
const planner = require('../../patrol-planner.js');
const processUtils = require('../../process-utils.js');
const { AgentEngine } = require('../../agent-engine.js');

function scratch(t, prefix = 'wb-m36-fixes-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const repoRow = (name, fields = {}) => ({
  full_name: `owner/${name}`,
  description: `description for ${name}`,
  language: 'TypeScript',
  stargazers_count: 1200,
  pushed_at: '2026-12-01T00:00:00Z',
  license: { key: 'mit', name: 'MIT License' },
  html_url: `https://github.com/owner/${name}`,
  private: false,
  visibility: 'public',
  ...fields,
});

const provider = {
  id: 'cli_codex',
  name: 'OpenAI Codex CLI',
  kind: 'cli',
  command: 'codex',
  args: ['exec', '-s', 'read-only'],
};

const waitForAbort = (signal) => new Promise((resolve) => {
  if (signal.aborted) { resolve(); return; }
  signal.addEventListener('abort', resolve, { once: true });
});

test('M3.6 beta settings accepts legacy files without mcpLocalActionsEnabled and migrates on save', (t) => {
  const { readBetaSettings, saveBetaSettings } = require('../../beta-settings.js');
  const dir = scratch(t);
  const file = path.join(dir, 'beta-settings.json');

  fs.writeFileSync(file, '{"autoPatrolHours":0}');
  assert.deepEqual(readBetaSettings(dir), { autoPatrolHours: 0, mcpLocalActionsEnabled: false });
  assert.deepEqual(saveBetaSettings(dir, { autoPatrolHours: 168 }), { autoPatrolHours: 168, mcpLocalActionsEnabled: false });

  fs.writeFileSync(file, '{"autoPatrolHours":24}');
  assert.deepEqual(readBetaSettings(dir), { autoPatrolHours: 24, mcpLocalActionsEnabled: false });
  const saved = saveBetaSettings(dir, { mcpLocalActionsEnabled: true });
  assert.deepEqual(saved, { autoPatrolHours: 24, mcpLocalActionsEnabled: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), saved);
  assert.deepEqual(readBetaSettings(dir), saved);
});

test('M3.6 bridge searchParts forwards explicit searchTerms for Chinese queries and keeps fallback cache keys distinct', async () => {
  let clock = 1_000_000;
  const calls = [];
  const bridge = createBridge({
    initialOwner: 'sample',
    now: () => clock,
    runGhRaw: async () => JSON.stringify({ id: 101, login: 'sample' }),
    runGhJson: async (args) => {
      const apiPath = String(args[1] || '');
      if (apiPath.startsWith('search/repositories?')) {
        calls.push(decodeURIComponent(apiPath));
        return { items: [repoRow('one'), repoRow('two'), repoRow('three')] };
      }
      if (apiPath.startsWith('users/sample/starred')) return [];
      throw new Error(`unexpected mocked command: ${args.join(' ')}`);
    },
  });
  assert.deepEqual(await bridge.verifyAccount(), { id: '101', login: 'sample' });

  const aiResult = await bridge.searchParts({
    query: '工作台面板',
    searchTerms: 'markdown editor',
    language: 'TypeScript',
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /markdown editor/);
  assert.equal(calls[0].includes('dashboard workbench'), false);
  assert.equal(aiResult.effectiveQuery, 'markdown editor');

  const fallbackResult = await bridge.searchParts({
    query: '工作台面板',
    searchTerms: '   ',
    language: 'TypeScript',
  });
  assert.equal(calls.length, 2, 'empty searchTerms fallback must not hit the AI-terms cache entry');
  assert.match(calls[1], /dashboard workbench/);
  assert.equal(calls[1].includes('markdown editor'), false);
  assert.notEqual(fallbackResult.effectiveQuery, aiResult.effectiveQuery);
});

test('M3.6 parts search rejects qualifier-only input without calling GitHub and drops the unused qualifier constant', async () => {
  assert.equal(Object.hasOwn(core, 'SEARCH_QUALIFIERS'), false);
  assert.throws(
    () => core.buildPartsSearchQuery({ query: 'is:private org:foo', language: 'TypeScript', starsMin: 100 }),
    /请输入有效的配件关键词/,
  );
  let calls = 0;
  await assert.rejects(
    core.searchPartsWithLadder({
      runGhJson: async () => { calls += 1; return { items: [] }; },
      query: 'is:private org:foo',
      language: 'TypeScript',
      minStars: 100,
    }),
    /请输入有效的配件关键词/,
  );
  assert.equal(calls, 0);
});

test('M3.6 nodeModulesDirForPackageRoot handles both scoped and unscoped packages', () => {
  assert.equal(
    processUtils.nodeModulesDirForPackageRoot(path.join('root', 'node_modules', '@openai', 'codex')),
    path.join('root', 'node_modules'),
  );
  assert.equal(
    processUtils.nodeModulesDirForPackageRoot(path.join('root', 'node_modules', 'codex')),
    path.join('root', 'node_modules'),
  );
});

test('M3.6 planner persists optional generatedBy in one write and keeps dispatched dedupe attribution', async (t) => {
  const dir = scratch(t);
  const mcpByA = { mode: 'mcp', providerName: 'Agent A', providerKind: null, traceId: null };
  const createdPart = await planner.createPartIntegrationJob({
    userDataDir: dir,
    accountId: 101,
    repo: { id: '1010', name: 'alpha' },
    repoMeta: {},
    part: { fullName: 'owner/kit', url: 'https://github.com/owner/kit', licenseName: 'MIT', stance: 'watch' },
    goal: '接入图表',
    generatedBy: mcpByA,
  });
  assert.equal(createdPart.deduplicated, false);
  assert.deepEqual(createdPart.job.generatedBy, mcpByA);
  const storedPart = memory.readMemoryFile(dir, 101, 'jobs');
  assert.deepEqual(storedPart.jobs.find((job) => job.id === createdPart.job.id).generatedBy, mcpByA);

  const mcpByB = { mode: 'mcp', providerName: 'Agent B', providerKind: null, traceId: null };
  const createdManual = await planner.createManualWorkOrder({
    userDataDir: dir,
    accountId: 101,
    repo: { id: '1010', name: 'alpha' },
    repoMeta: {},
    category: 'feature',
    priority: 'P1',
    gateLevel: 'standard',
    title: 'MCP 原子工单',
    rationale: '背景',
    proposedSteps: ['步骤一'],
    generatedBy: mcpByB,
  });
  assert.equal(createdManual.deduplicated, false);
  assert.deepEqual(createdManual.job.generatedBy, mcpByB);
  const jobsFile = memory.memoryFilePath(dir, 101, 'jobs');
  assert.equal(JSON.parse(fs.readFileSync(jobsFile, 'utf8')).jobs.find((job) => job.id === createdManual.job.id).generatedBy.mode, 'mcp');

  const before = memory.readMemoryFile(dir, 101, 'jobs');
  before.jobs.find((job) => job.id === createdManual.job.id).status = 'dispatched';
  memory.writeMemoryFile(dir, 101, 'jobs', before);

  const deduped = await planner.createManualWorkOrder({
    userDataDir: dir,
    accountId: 101,
    repo: { id: '1010', name: 'alpha' },
    repoMeta: {},
    category: 'feature',
    priority: 'P1',
    gateLevel: 'standard',
    title: 'MCP 原子工单',
    rationale: '背景',
    proposedSteps: ['步骤一'],
    generatedBy: { mode: 'mcp', providerName: 'Agent C', providerKind: null, traceId: null },
  });
  assert.equal(deduped.deduplicated, true);
  assert.equal(deduped.job.status, 'dispatched');
  assert.deepEqual(deduped.job.generatedBy, mcpByB);
  const after = memory.readMemoryFile(dir, 101, 'jobs');
  assert.equal(after.jobs.length, 2);
  const stored = after.jobs.find((job) => job.id === createdManual.job.id);
  assert.equal(stored.status, 'dispatched');
  assert.deepEqual(stored.generatedBy, mcpByB);
});

test('M3.6 main wiring centralizes AI cancellation, account stop and trace contract in runTrackedAiTask', () => {
  const main = fs.readFileSync(new URL('../../main.js', import.meta.url), 'utf8');
  const block = (start, end) => {
    const from = main.indexOf(start);
    const to = main.indexOf(end, from + start.length);
    assert.ok(from >= 0 && to > from, `missing block ${start}`);
    return main.slice(from, to);
  };
  const tracked = block('function runTrackedAiTask(', 'function refreshReposIndex(');
  assert.match(tracked, /isCancelled: \(\) => Boolean\(accountStopped \|\| quitting\)/);
  assert.match(tracked, /signal: run\.controller\.signal/);
  assert.doesNotMatch(tracked, /isCancelled: \(\) => Boolean\([^)]*(?:signal|controller)/);
  assert.match(tracked, /finishAiRun\(run\.id, latest\)/);
  assert.match(tracked, /refreshRuntimeDiagnostics\(\)/);
  assert.match(tracked, /status: accountStopError\(err\) \|\| userCancelError\(err\) \? 'aborted' : 'error'/);
  assert.doesNotMatch(tracked, /AI_RUN_CANCELLED[^\n]*\n[^\n]*stopForAccountChange/);
  assert.doesNotMatch(tracked, /stopForAccountChange\(\)[^\n]*AI_RUN_CANCELLED/);
  const hunt = block("handle('workbench:hunt-parts'", "handle('workbench:get-parts-catalog'");
  const review = block("handle('workbench:review-inbox-item'", "handle('workbench:run-patrol'");
  const patrol = block("handle('workbench:run-patrol'", "handle('workbench:hunt-parts'");
  const generate = block("handle('workbench:generate-patrol-jobs'", "handle('workbench:update-maintenance-job'");
  for (const [name, source] of [['hunt', hunt], ['review', review], ['patrol', patrol], ['generate', generate]]) {
    assert.match(source, /runTrackedAiTask\(/, `${name} must use runTrackedAiTask`);
    assert.doesNotMatch(source, /beginAiRun\(|finishAiRun\(|makeTraceRecorder\(|updateAiRunStep\(/, `${name} must not manage AI lifecycle directly`);
    assert.doesNotMatch(source, /isCancelled: \(\) => Boolean\([^)]*(?:signal|controller)/, `${name} must not mix user signal into isCancelled`);
    assert.doesNotMatch(source, /AI_RUN_CANCELLED[^\n]*\n[^\n]*stopForAccountChange/, `${name} must not stop for user cancellation`);
    assert.doesNotMatch(source, /stopForAccountChange\(\)[^\n]*AI_RUN_CANCELLED/, `${name} must not stop for user cancellation`);
  }
  assert.match(hunt, /AbortSignal\.timeout\(25000\)/);
  assert.match(review, /fallbackCode: 'INBOX_REVIEW_FAILED'/);
  assert.match(patrol, /fallbackCode: 'PATROL_DEEP_FAILED'/);
  assert.match(hunt, /fallbackCode: 'PARTS_HUNT_FAILED'/);
  assert.match(generate, /fallbackCode: 'PATROL_GENERATE_FAILED'/);
});

test('M3.6 reviewInboxItem and runDeepPatrol distinguish user signal cancellation from account switch', async (t) => {
  const dir = scratch(t);
  const detail = {
    kind: 'pr', number: 12, title: 'Add feature', author: 'octocat', repo: 'alpha', owner: 'octocat',
    body: 'body', files: [{ path: 'src/a.js', additions: 3, deletions: 1 }],
    changedFiles: 1, additions: 3, deletions: 1, mergeable: 'MERGEABLE', comments: [],
  };

  const reviewEngine = new AgentEngine(dir);
  let reviewSignal = null;
  let releaseReview;
  const reviewStarted = new Promise((resolve) => { releaseReview = resolve; });
  reviewEngine.callProvider = (_p, _s, _u, _m, signal) => new Promise((_resolve, reject) => {
    reviewSignal = signal;
    releaseReview();
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  const reviewAc = new AbortController();
  const reviewTraces = [];
  const pendingReview = reviewEngine.reviewInboxItem(detail, true, {
    provider,
    accountId: '101',
    signal: reviewAc.signal,
    onTrace: async (payload) => { reviewTraces.push(payload); return { id: 'tr_review_signal' }; },
  });
  await reviewStarted;
  reviewAc.abort();
  await assert.rejects(pendingReview, (err) => err.code === 'AI_RUN_CANCELLED' && /^AI_RUN_CANCELLED\|/.test(err.message));
  assert.equal(reviewSignal.aborted, true);
  assert.equal(reviewTraces.length, 1);
  assert.equal(reviewTraces[0].status, 'aborted');

  await assert.rejects(
    reviewEngine.reviewInboxItem(detail, true, { provider, accountId: '101', isCancelled: () => true }),
    (err) => err.code === 'GH_ACCOUNT_CHANGED',
  );

  const patrolEngine = new AgentEngine(dir);
  let patrolSignal = null;
  let releasePatrol;
  const patrolStarted = new Promise((resolve) => { releasePatrol = resolve; });
  patrolEngine.callProvider = (_p, _s, _u, _m, signal) => new Promise((_resolve, reject) => {
    patrolSignal = signal;
    releasePatrol();
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  const patrolAc = new AbortController();
  const pendingPatrol = patrolEngine.runDeepPatrol({ stale: true, findings: [] }, true, {
    accountId: '101',
    provider,
    signal: patrolAc.signal,
  });
  await patrolStarted;
  patrolAc.abort();
  await assert.rejects(pendingPatrol, (err) => err.code === 'AI_RUN_CANCELLED');
  assert.equal(patrolSignal.aborted, true);

  await assert.rejects(
    patrolEngine.runDeepPatrol({ stale: true, findings: [] }, true, { accountId: '101', provider, isCancelled: () => true }),
    (err) => err.code === 'GH_ACCOUNT_CHANGED',
  );
});

test('M3.6 generatePatrolJobs user signal cancellation throws AI_RUN_CANCELLED and writes nothing', async (t) => {
  const dir = scratch(t);
  memory.savePatrolPolicy(dir, '803', 'repo:803', {
    enabled: true,
    scopes: ['bugfix'],
    verifyCommands: ['npm test'],
  });
  const report = {
    checkedAt: '2026-12-18T00:00:00.000Z',
    stale: false,
    sourceTruncated: false,
    truncated: false,
    findings: [{
      id: 'p0-cancel-signal',
      repo: 'alpha',
      priority: 'P0',
      title: '取消新增项',
      reason: '巡检规则发现安全问题，需要修复并回归。',
      suggestion: '核查依赖版本并补充回归测试。',
    }],
  };
  const ac = new AbortController();
  let providerSignal = null;
  let releaseStart;
  const started = new Promise((resolve) => { releaseStart = resolve; });
  const pending = planner.generatePatrolJobs({
    userDataDir: dir,
    accountId: '803',
    report,
    repos: [{ id: 803, name: 'alpha' }],
    repoMeta: { 'repo:803': { status: 'active' } },
    useAi: true,
    provider: { id: 'p-ai', name: 'Synthetic AI' },
    signal: ac.signal,
    now: () => new Date('2026-12-19T00:00:00.000Z'),
    callProvider: async (_p, _s, _u, _m, signal) => {
      providerSignal = signal;
      releaseStart();
      await waitForAbort(signal);
      return JSON.stringify({
        jobs: [{ repoKey: 'repo:803', category: 'bugfix', priority: 'P1', title: '取消新增项', rationale: '不应写入' }],
      });
    },
  });
  await started;
  ac.abort();
  await assert.rejects(pending, (err) => err.code === 'AI_RUN_CANCELLED' && /^AI_RUN_CANCELLED\|/.test(err.message));
  assert.equal(providerSignal.aborted, true);
  assert.equal(fs.existsSync(memory.memoryFilePath(dir, '803', 'jobs')), false);
  assert.equal(fs.existsSync(memory.memoryFilePath(dir, '803', 'baseline')), false);
});
