import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const memory = require('../../account-memory.js');
const planner = require('../../patrol-planner.js');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-m36-catalog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function createPartsJob(dir, repo, part, nowIso) {
  const result = await planner.createPartIntegrationJob({
    userDataDir: dir,
    accountId: 101,
    repo,
    repoMeta: {},
    part,
    goal: '接入用于图表展示',
    gateLevel: 'standard',
    now: () => new Date(nowIso),
  });
  assert.ok(result.job.id);
  return result.job;
}

test('M3.6 P-005/P-006 reject with markPartAvoid keeps manual note, appends tagged reason and removes only current repo adoption', async (t) => {
  const dir = scratch(t);
  memory.savePartCatalogItem(dir, 101, {
    fullName: 'owner/kit',
    url: 'https://github.com/owner/kit',
    description: 'chart kit',
    language: 'TypeScript',
    licenseName: 'MIT License',
    safeLicense: true,
    stance: 'preferred',
    tags: ['charts'],
    note: '手工备注：仅评估暗色主题',
    adoptedInRepos: ['repo:1010', 'repo:2020'],
  });
  const job = await createPartsJob(
    dir,
    { id: '1010', name: 'alpha' },
    { fullName: 'owner/kit', url: 'https://github.com/owner/kit', licenseName: 'MIT License', stance: 'preferred' },
    '2026-12-18T02:00:00.000Z',
  );
  const updated = planner.updateMaintenanceJob({
    userDataDir: dir,
    accountId: 101,
    jobId: job.id,
    status: 'rejected',
    feedbackNote: 'SSR 渲染会崩溃',
    markPartAvoid: true,
    now: () => new Date('2026-12-19T08:30:00.000Z'),
  });
  assert.equal(updated.jobs.find((entry) => entry.id === job.id).status, 'rejected');
  assert.equal(updated.jobs.find((entry) => entry.id === job.id).feedback.note, 'SSR 渲染会崩溃');
  const catalog = memory.readAccountMemory(dir, 101).parts.items;
  const entry = catalog.find((item) => item.fullName === 'owner/kit');
  assert.ok(entry);
  assert.equal(entry.stance, 'avoid');
  assert.equal(entry.note, '手工备注：仅评估暗色主题\n[打回淘汰 2026-12-19] SSR 渲染会崩溃');
  assert.deepEqual(entry.adoptedInRepos, ['repo:2020']);

  // A second rejection for another repo with the same reason must not duplicate the appended reason.
  const secondJob = await createPartsJob(
    dir,
    { id: '2020', name: 'beta' },
    { fullName: 'owner/kit', url: 'https://github.com/owner/kit', licenseName: 'MIT License', stance: 'avoid' },
    '2026-12-19T09:00:00.000Z',
  );
  planner.updateMaintenanceJob({
    userDataDir: dir,
    accountId: 101,
    jobId: secondJob.id,
    status: 'rejected',
    feedbackNote: 'SSR 渲染会崩溃',
    markPartAvoid: true,
    now: () => new Date('2026-12-20T01:00:00.000Z'),
  });
  const entryAfterSecond = memory.readAccountMemory(dir, 101).parts.items.find((item) => item.fullName === 'owner/kit');
  assert.equal((entryAfterSecond.note.match(/SSR 渲染会崩溃/g) || []).length, 1);
  assert.deepEqual(entryAfterSecond.adoptedInRepos, []);

  // Over 1000 chars: the newest rejection record is preserved intact while old note is truncated.
  const longOld = '旧备注'.repeat(330);
  memory.savePartCatalogItem(dir, 101, {
    fullName: 'owner/long-note',
    url: 'https://github.com/owner/long-note',
    stance: 'preferred',
    note: longOld,
    adoptedInRepos: ['repo:3030'],
  });
  const thirdJob = await createPartsJob(
    dir,
    { id: '3030', name: 'gamma' },
    { fullName: 'owner/long-note', url: 'https://github.com/owner/long-note', licenseName: 'MIT', stance: 'preferred' },
    '2026-12-20T02:00:00.000Z',
  );
  const reason = `必须保留的完整打回原因-${'R'.repeat(120)}`;
  planner.updateMaintenanceJob({
    userDataDir: dir,
    accountId: 101,
    jobId: thirdJob.id,
    status: 'rejected',
    feedbackNote: reason,
    markPartAvoid: true,
    now: () => new Date('2026-12-21T03:00:00.000Z'),
  });
  const longEntry = memory.readAccountMemory(dir, 101).parts.items.find((item) => item.fullName === 'owner/long-note');
  assert.ok(longEntry.note.length <= 1000);
  assert.equal(longEntry.note.endsWith(`[打回淘汰 2026-12-21] ${reason}`), true);
  assert.equal(longEntry.note.startsWith('旧备注'), true);
  assert.deepEqual(longEntry.adoptedInRepos, []);
});

test('M3.6 savePartCatalogItem validates removeAdoptedRepos and keeps union semantics', (t) => {
  const dir = scratch(t);
  memory.savePartCatalogItem(dir, 101, {
    fullName: 'owner/kit',
    url: 'https://github.com/owner/kit',
    stance: 'preferred',
    adoptedInRepos: ['repo:1010', 'repo:2020'],
  });
  assert.throws(
    () => memory.savePartCatalogItem(dir, 101, { fullName: 'owner/kit', removeAdoptedRepos: ['bad'] }),
    /待移除的已采用仓库 ID 无效/,
  );
  const items = memory.savePartCatalogItem(dir, 101, {
    fullName: 'owner/kit',
    adoptedInRepos: ['repo:3030', 'repo:1010'],
    removeAdoptedRepos: ['repo:1010'],
  });
  assert.deepEqual(items[0].adoptedInRepos, ['repo:2020', 'repo:3030']);
});

test('M3.6 generatedBy mode mcp is accepted for stored jobs while invalid modes stay rejected', async (t) => {
  const dir = scratch(t);
  const job = await createPartsJob(
    dir,
    { id: '1010', name: 'alpha' },
    { fullName: 'owner/kit', url: 'https://github.com/owner/kit', licenseName: 'MIT', stance: 'watch' },
    '2026-12-19T00:00:00.000Z',
  );
  const mcpJob = {
    ...job,
    generatedBy: { mode: 'mcp', providerName: 'External MCP Agent', providerKind: null, traceId: null },
  };
  memory.writeMemoryFile(dir, 101, 'jobs', { version: 1, jobs: [mcpJob] });
  const reloaded = memory.readAccountMemory(dir, 101).jobs.jobs;
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].generatedBy.mode, 'mcp');
  assert.equal(reloaded[0].generatedBy.providerName, 'External MCP Agent');
  assert.equal(memory.validGeneratedBy(mcpJob.generatedBy), true);
  assert.equal(memory.validGeneratedBy({ ...mcpJob.generatedBy, mode: 'robot' }), false);
  assert.throws(
    () => memory.writeMemoryFile(dir, 101, 'jobs', {
      version: 1,
      jobs: [{ ...mcpJob, generatedBy: { ...mcpJob.generatedBy, mode: 'robot' } }],
    }),
  );
});

test('M3.6 PatrolPane exposes active/history tabs, MCP source badges and feedback notes', () => {
  const patrol = fs.readFileSync(
    fileURLToPath(new URL('../../renderer/src/components/PatrolPane.tsx', import.meta.url)),
    'utf8',
  );
  const jobCard = fs.readFileSync(
    fileURLToPath(new URL('../../renderer/src/components/PatrolJobCard.tsx', import.meta.url)),
    'utf8',
  );
  const patrolUi = fs.readFileSync(
    fileURLToPath(new URL('../../renderer/src/components/patrol-ui.ts', import.meta.url)),
    'utf8',
  );
  assert.match(patrol, /jobListMode/);
  assert.match(patrol, /'active' \| 'history'/);
  assert.match(patrol, /data-testid="patrol-jobs-active-tab"/);
  assert.match(patrol, /data-testid="patrol-jobs-history-tab"/);
  assert.match(patrol, /accepted.*rejected.*dismissed/s);
  assert.match(jobCard, /data-testid=\{mode === 'history' \? 'patrol-history-job-card' : 'patrol-job-card'\}/);
  assert.match(jobCard, /data-testid="patrol-job-feedback-note"/);
  assert.match(jobCard, /data-testid="patrol-reject-note"/);
  assert.match(jobCard, /data-testid="patrol-reject-promote"/);
  assert.match(jobCard, /data-testid="patrol-reject-avoid"/);
  assert.match(jobCard, /job\.feedback\?\.note/);
  assert.match(jobCard, /保留原备注并追加打回原因，同时移出本仓库采用记录/);
  assert.match(patrolUi, /generatedBy\?\.mode === 'mcp'/);
  assert.match(patrolUi, /MCP · /);

  const parts = fs.readFileSync(
    fileURLToPath(new URL('../../renderer/src/components/PartsHunterPane.tsx', import.meta.url)),
    'utf8',
  );
  assert.match(parts, /曾采用仓库（当前已标淘汰）/);
  assert.match(parts, /testId="parts-tab-find"/);
  assert.match(parts, /testId="parts-tab-catalog"/);
  assert.match(parts, /data-testid="parts-retry-ai-btn"/);
});

test('M3.6 desktop parts cache and dashboard repo cache are wired to the real dashboard payload shape', () => {
  const main = fs.readFileSync(fileURLToPath(new URL('../../main.js', import.meta.url)), 'utf8');
  assert.match(main, /const partsSearchCache = new Map\(\);/);
  assert.match(main, /const PARTS_SEARCH_CACHE_TTL_MS = 3 \* 60 \* 1000;/);
  assert.match(main, /publishRepoProjection\(currentAccountId, data\.repos, version\);/);
  assert.match(main, /version !== repoReadVersion[\s\S]*?cacheAccountRepos\(accountId, payload\.items\);/);
  assert.match(main, /refreshReposIndex\(accountId, payload\.items\);/);
  assert.match(main, /const cached = getCachedAccountRepo\(accountId, repoKey\);/);
  assert.match(main, /const cached = getCachedPartsSearch\(cacheKey\);/);
  assert.match(main, /setCachedPartsSearch\(cacheKey, validated\);/);
  assert.match(main, /partsSearchCache\.clear\(\);/);
});
