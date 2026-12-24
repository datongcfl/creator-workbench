import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const desktop = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const read = (name) => fs.readFileSync(path.join(desktop, name), 'utf8');
const scratch = (t, prefix = 'wb-m3-') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const memory = require('../../account-memory.js');
const planner = require('../../patrol-planner.js');
const { huntPartsWithMemory } = require('../../parts-advisor.js');
const { isBetaInvokeAllowed } = require('../../beta-ipc.js');

const FIXED_NOW = '2026-12-19T00:00:00.000Z';
const laterNow = (seconds = 60) => () => new Date(Date.parse(FIXED_NOW) + seconds * 1000);

const partRow = (fullName, extra = {}) => ({
  fullName,
  url: `https://github.com/${fullName}`,
  description: `${fullName} description`,
  language: 'TypeScript',
  stars: 123,
  starsText: '123',
  updatedText: '刚刚',
  licenseName: 'MIT License',
  safeLicense: true,
  activeRecently: true,
  alreadyStarred: null,
  starState: 'unknown',
  ...extra,
});

const catalogInput = (fullName, extra = {}) => ({
  fullName,
  url: `https://github.com/${fullName}`,
  description: `${fullName} 简介`,
  language: 'TypeScript',
  licenseName: 'MIT License',
  safeLicense: true,
  stance: 'watch',
  note: '',
  ...extra,
});

const saveCatalog = (userData, fullName, extra = {}, now = FIXED_NOW) => memory.savePartCatalogItem(
  userData,
  101,
  catalogInput(fullName, extra),
  { now: () => new Date(now) },
);

const fakeScan = async () => ({
  manifests: ['package.json'],
  dependencies: ['marked@^1.0.0', '@scope/pkg@2.0.0'],
  scripts: ['test'],
  git: { available: false, dirtyCount: 0, commits: [] },
});

const enableContract = (userData, repoId, patch = {}) => memory.savePatrolPolicy(
  userData,
  101,
  `repo:${repoId}`,
  {
    enabled: true,
    scopes: ['deps', 'bugfix', 'feature', 'hygiene'],
    verifyCommands: ['npm test'],
    preferredProviderId: 'p1',
    ...patch,
  },
);

const oldM2Job = {
  id: 'job_old_m2',
  fingerprint: 'fp-old-m2',
  repoKey: 'repo:1010',
  repoName: 'alpha',
  category: 'hygiene',
  priority: 'P2',
  delta: 'new',
  title: '旧 M2 工单',
  rationale: '兼容旧数据',
  assignedProviderId: null,
  assignedProviderName: null,
  status: 'ready',
  brief: {
    contextSummary: '',
    proposedSteps: [],
    guardrailsApplied: [],
    verifyCommands: [],
    handoffPrompt: '# 维护交接单',
  },
  feedback: null,
  createdAt: FIXED_NOW,
  updatedAt: FIXED_NOW,
};

test('M3 account memory parts catalog validates, merges case-insensitively, caps and deletes', (t) => {
  const userData = scratch(t);
  assert.equal(memory.FILES.parts.file, 'parts-catalog.json');
  assert.equal(memory.MAX_PARTS, 300);

  const first = saveCatalog(userData, 'Owner/Repo', {
    stance: 'preferred',
    tags: ['Markdown'],
    note: '轻量',
  });
  assert.equal(first.length, 1);
  assert.equal(first[0].fullName, 'Owner/Repo');
  assert.equal(first[0].createdAt, FIXED_NOW);
  const diskFile = memory.memoryFilePath(userData, 101, 'parts');
  assert.equal(JSON.parse(fs.readFileSync(diskFile, 'utf8')).items[0].stance, 'preferred');

  const merged = saveCatalog(userData, 'owner/repo', {
    stance: 'watch',
    tags: ['markdown', 'editor'],
    note: '更新备注',
    adoptedInRepos: ['repo:1010'],
  }, '2026-12-19T00:01:00.000Z');
  assert.equal(merged.length, 1);
  assert.equal(merged[0].fullName, 'Owner/Repo');
  assert.equal(merged[0].createdAt, FIXED_NOW);
  assert.equal(merged[0].updatedAt, '2026-12-19T00:01:00.000Z');
  assert.equal(merged[0].stance, 'watch');
  assert.deepEqual(merged[0].tags, ['markdown', 'editor']);
  assert.deepEqual(merged[0].adoptedInRepos, ['repo:1010']);
  assert.equal(memory.readAccountMemory(userData, 101).parts.items.length, 1);

  const mergedAgain = saveCatalog(userData, 'OWNER/REPO', {
    stance: 'preferred',
    adoptedInRepos: ['repo:1010', 'repo:1011'],
  }, '2026-12-19T00:02:00.000Z');
  assert.deepEqual(mergedAgain[0].adoptedInRepos, ['repo:1010', 'repo:1011']);
  assert.deepEqual(mergedAgain[0].tags, ['markdown', 'editor']);
  assert.equal(mergedAgain[0].createdAt, FIXED_NOW);

  const clearedTags = saveCatalog(userData, 'OWNER/REPO', { tags: [] }, '2026-12-19T00:02:30.000Z');
  assert.deepEqual(clearedTags[0].tags, []);
  assert.throws(() => saveCatalog(userData, 'owner/repo', { tags: 'react' }), /配件标签无效/);
  assert.throws(() => saveCatalog(userData, 'owner/repo', { tags: null }), /配件标签无效/);
  assert.throws(() => saveCatalog(userData, 'owner/repo', { tags: 123 }), /配件标签无效/);
  assert.throws(() => saveCatalog(userData, 'owner/repo', { tags: [1] }), /配件标签无效/);
  assert.throws(() => saveCatalog(userData, 'owner/repo', { adoptedInRepos: 'repo:1010' }), /已采用仓库列表无效/);
  assert.throws(() => saveCatalog(userData, 'owner/repo', { adoptedInRepos: null }), /已采用仓库列表无效/);

  assert.throws(() => saveCatalog(userData, 'bad-name'), /配件仓库名无效/);
  assert.throws(() => saveCatalog(userData, 'owner/repo', { url: 'http://github.com/owner/repo' }), /https:\/\/github\.com/);
  assert.throws(() => saveCatalog(userData, 'owner/repo', { url: 'https://example.com/owner/repo' }), /https:\/\/github\.com/);
  assert.throws(() => saveCatalog(userData, 'owner/repo', { stance: 'favorite' }), /配件定位无效/);

  const deleted = memory.savePartCatalogItem(userData, 101, { deleteFullName: 'OWNER/REPO' });
  assert.deepEqual(deleted, []);
  assert.deepEqual(memory.readMemoryFile(userData, 101, 'parts').items, []);

  const fullItems = Array.from({ length: 300 }, (_, index) => ({
    fullName: `owner/repo-${index}`,
    url: `https://github.com/owner/repo-${index}`,
    description: '',
    language: '',
    licenseName: '',
    safeLicense: false,
    stance: 'watch',
    tags: [],
    note: '',
    adoptedInRepos: [],
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
  }));
  memory.writeMemoryFile(userData, 101, 'parts', { version: 1, items: fullItems });
  assert.throws(() => saveCatalog(userData, 'owner/overflow'), /300 条上限/);
  assert.equal(memory.readMemoryFile(userData, 101, 'parts').items.length, 300);
});

test('M3 validJob accepts old M2 jobs and rejects invalid WorkOrder extensions', () => {
  assert.equal(memory.validJob(oldM2Job), true);
  assert.deepEqual(memory.normalizeJobDefaults(oldM2Job), {
    ...oldM2Job,
    origin: 'patrol',
    gateLevel: 'standard',
    partRef: null,
    generatedBy: null,
  });
  const validPartRef = {
    fullName: 'synthetic-oss/dark-markdown-kit',
    url: 'https://github.com/synthetic-oss/dark-markdown-kit',
    licenseName: 'MIT License',
    stance: null,
  };
  const extended = {
    ...oldM2Job,
    origin: 'parts',
    gateLevel: 'strict',
    partRef: validPartRef,
  };
  assert.equal(memory.validJob(extended), true);
  assert.equal(memory.validJob({ ...oldM2Job, origin: 'other' }), false);
  assert.equal(memory.validJob({ ...oldM2Job, gateLevel: 'extreme' }), false);
  assert.equal(memory.validJob({ ...oldM2Job, partRef: { ...validPartRef, url: 'https://example.com/a/b' } }), false);
  assert.equal(memory.validJob({ ...oldM2Job, partRef: { ...validPartRef, fullName: 'bad' } }), false);
  assert.equal(memory.validJob({ ...oldM2Job, partRef: { ...validPartRef, stance: 'favorite' } }), false);
  assert.equal(memory.validJob({ ...oldM2Job, partRef: { ...validPartRef, extra: true } }), false);
  const validGeneratedBy = {
    mode: 'ai',
    providerName: 'OpenAI Codex CLI',
    providerKind: 'cli',
    traceId: 'tr_test_1',
  };
  assert.equal(memory.validJob({ ...oldM2Job, generatedBy: validGeneratedBy }), true);
  assert.equal(memory.validJob({ ...oldM2Job, generatedBy: { mode: 'rule', providerName: null, providerKind: null, traceId: null } }), true);
  assert.equal(memory.validJob({ ...oldM2Job, generatedBy: { ...validGeneratedBy, mode: 'other' } }), false);
  assert.equal(memory.validJob({ ...oldM2Job, generatedBy: { ...validGeneratedBy, providerKind: 'web' } }), false);
  assert.equal(memory.validJob({ ...oldM2Job, generatedBy: { ...validGeneratedBy, traceId: 123 } }), false);
  assert.equal(memory.validJob({ ...oldM2Job, generatedBy: { ...validGeneratedBy, extra: true } }), false);
});

test('M3 parts advisor keeps rule search zero-model, annotates catalog and local deps, and sorts stances', async (t) => {
  const userData = scratch(t);
  const repoDir = path.join(userData, 'local-alpha');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({
    name: 'alpha',
    dependencies: { marked: '^1.0.0', '@scope/pkg': '2.0.0' },
  }));
  saveCatalog(userData, 'synthetic-oss/dark-markdown-kit', { stance: 'preferred' });
  saveCatalog(userData, 'third/kit', { stance: 'watch' });
  saveCatalog(userData, 'bad-org/risky-kit', { stance: 'avoid', note: 'SSR 会崩，不要直接接' });

  let providerCalls = 0;
  const payloads = [];
  const result = await huntPartsWithMemory({
    userDataDir: userData,
    accountId: 101,
    query: 'markdown',
    repoKey: 'repo:1010',
    repoContext: { name: 'alpha', language: 'TypeScript', description: 'demo' },
    repoMeta: { 'repo:1010': { localPath: repoDir, status: 'active' } },
    useAi: false,
    provider: { id: 'p1', name: 'Should Not Be Called' },
    callProvider: async () => { providerCalls += 1; return '{}'; },
    searchBridge: async (payload) => {
      payloads.push(payload);
      return {
        effectiveQuery: 'markdown',
        items: [
          partRow('bad-org/risky-kit'),
          partRow('third/kit'),
          partRow('synthetic-oss/dark-markdown-kit'),
          partRow('dep-owner/marked'),
          partRow('scope/pkg'),
        ],
      };
    },
  });
  assert.equal(providerCalls, 0);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].searchTerms, '');
  assert.equal(result.mode, 'rule');
  assert.match(result.localContextSummary, /package\.json/);
  assert.match(result.localContextSummary, /2 项依赖/);
  assert.deepEqual(result.items.map((item) => item.fullName), [
    'synthetic-oss/dark-markdown-kit',
    'third/kit',
    'dep-owner/marked',
    'scope/pkg',
    'bad-org/risky-kit',
  ]);
  assert.equal(result.items[0].catalogEntry.stance, 'preferred');
  assert.equal(result.items[1].catalogEntry.stance, 'watch');
  assert.equal(result.items[2].alreadyInDeps, true);
  assert.equal(result.items[3].alreadyInDeps, true);
  assert.equal(result.items[1].alreadyInDeps, false);
  assert.equal(result.items[4].catalogEntry.stance, 'avoid');
  assert.match(result.items[4].caution, /SSR 会崩/);
  assert.equal(result.aiError, null);
});

test('Follow-up B R03 actual loopback model receives only the disclosed fictional parts input', async t => {
  const dir = scratch(t);
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ endpoint: req.url, method: req.method, body: JSON.parse(body) });
    const answer = requests.length === 1
      ? { searchTerms: 'fictional markdown kit' }
      : { evaluations: [{ fullName: 'synthetic/part-candidate', fitScore: 84, fitReason: '合成对照', caution: '' }] };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { AgentEngine } = require('../../agent-engine.js');
  const engine = new AgentEngine(dir, '', '', { safeStorage: null });
  const model = {
    id: 'loopback', name: 'Synthetic Loopback', kind: 'api', model: 'fixture',
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'placeholder-for-local-fixture-only',
  };
  saveCatalog(dir, 'synthetic/part-avoid', { stance: 'avoid', note: 'SYNTHETIC_AVOID_NOTE' });
  saveCatalog(dir, 'synthetic/part-candidate', { stance: 'preferred', note: 'SYNTHETIC_CATALOG_NOTE' });
  memory.saveRepoGuardrail(dir, 101, 'repo:1010', { rule: 'SYNTHETIC_RULE' });
  const queries = [];
  const options = {
    userDataDir: dir, accountId: 101, query: '测试合成找配件请求', repoKey: 'repo:1010',
    repoContext: { name: 'SYNTHETIC_TARGET', description: 'SYNTHETIC_DESCRIPTION', language: 'TypeScript',
      localPath: '/synthetic/MUST_NOT_SEND_PATH', source: 'SYNTHETIC_SOURCE_NOT_SENT' },
    scanRepository: async () => ({ dependencies: ['SYNTHETIC_DEP@1.0'], git: { dirtyCount: 7 } }),
    provider: model, callProvider: engine.callProvider.bind(engine),
    searchBridge: async args => {
      queries.push(args);
      return { effectiveQuery: args.searchTerms || 'fixture', items: [partRow('synthetic/part-candidate')] };
    },
  };
  const rule = await huntPartsWithMemory({ ...options, useAi: false });
  assert.equal(rule.mode, 'rule');
  assert.equal(requests.length, 0, 'normal search never reaches even the available loopback model');
  assert.deepEqual(queries[0], { query: '测试合成找配件请求', searchTerms: '', language: 'TypeScript' });

  const ai = await huntPartsWithMemory({ ...options, useAi: true });
  assert.equal(ai.mode, 'ai');
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(r => [r.endpoint, r.method, r.body.model]), [
    ['/v1/chat/completions', 'POST', 'fixture'], ['/v1/chat/completions', 'POST', 'fixture'],
  ]);
  const prompts = requests.map(req => req.body.messages.find(message => message.role === 'user').content);
  for (const prompt of prompts) {
    for (const marker of ['测试合成找配件请求', 'SYNTHETIC_TARGET', 'TypeScript', 'SYNTHETIC_DESCRIPTION', 'SYNTHETIC_DEP']) {
      assert.ok(prompt.includes(marker), marker);
    }
    assert.doesNotMatch(prompt, /MUST_NOT_SEND_PATH|SYNTHETIC_SOURCE_NOT_SENT|placeholder-for-local-fixture-only/);
  }
  assert.match(prompts[0], /synthetic\/part-avoid（SYNTHETIC_AVOID_NOTE）/);
  assert.doesNotMatch(prompts[0], /SYNTHETIC_RULE|SYNTHETIC_CATALOG_NOTE/);
  assert.match(prompts[1], /SYNTHETIC_RULE/);
  assert.match(prompts[1], /synthetic\/part-candidate/);
  assert.match(prompts[1], /"catalogStance":"preferred","catalogNote":"SYNTHETIC_CATALOG_NOTE"/);
  assert.doesNotMatch(prompts[1], /SYNTHETIC_AVOID_NOTE/);
  assert.deepEqual(queries[1], { query: '测试合成找配件请求', searchTerms: 'fictional markdown kit', language: 'TypeScript' });
});

test('M3 parts advisor AI flow extracts terms, evaluates only real bridge repos, and falls back on empty terms', async (t) => {
  const userData = scratch(t);
  const payloads = [];
  const prompts = [];
  let calls = 0;
  const result = await huntPartsWithMemory({
    userDataDir: userData,
    accountId: 101,
    query: '暗色 markdown 编辑器',
    repoKey: 'repo:1010',
    repoContext: { name: 'alpha', language: 'TypeScript', description: 'demo' },
    repoMeta: { 'repo:1010': { localPath: '/synthetic/alpha' } },
    useAi: true,
    provider: { id: 'p1', name: 'Demo Provider' },
    scanRepository: fakeScan,
    callProvider: async (_provider, systemPrompt, userPrompt) => {
      calls += 1;
      prompts.push({ systemPrompt, userPrompt });
      if (calls === 1) return JSON.stringify({ searchTerms: 'markdown editor' });
      return JSON.stringify({
        evaluations: [
          { fullName: 'owner/alpha-kit', fitScore: 72, fitReason: '适合当前 React 技术栈', caution: '', difficulty: '高' },
          { fullName: 'owner/beta-kit', fitScore: 91, fitReason: '更轻量', caution: '需确认暗色主题变量', difficulty: 'extreme' },
        ],
      });
    },
    searchBridge: async (payload) => {
      payloads.push(payload);
      return {
        effectiveQuery: payload.searchTerms || 'markdown editor',
        items: [partRow('owner/alpha-kit'), partRow('owner/beta-kit')],
      };
    },
  });
  assert.equal(calls, 2);
  assert.equal(payloads[0].searchTerms, 'markdown editor');
  assert.match(prompts[0].systemPrompt, /只读/);
  assert.match(prompts[1].systemPrompt, /difficulty/);
  assert.match(prompts[1].userPrompt, /owner\/alpha-kit/);
  assert.equal(result.mode, 'ai');
  assert.equal(result.providerName, 'Demo Provider');
  assert.deepEqual(result.items.map((item) => item.fullName), ['owner/beta-kit', 'owner/alpha-kit']);
  assert.equal(result.items[0].fitScore, 91);
  assert.equal(result.items[0].fitReason, '更轻量');
  assert.equal(result.items[0].caution, '需确认暗色主题变量');
  assert.equal(result.items[0].difficulty, '低');
  assert.equal(result.items[1].fitScore, 72);
  assert.equal(result.items[1].difficulty, '高');
  assert.match(result.localContextSummary, /2 项依赖/);

  const fallbackPayloads = [];
  let fallbackCalls = 0;
  const fallback = await huntPartsWithMemory({
    userDataDir: userData,
    accountId: 101,
    query: '罕见小部件',
    repoKey: 'repo:1010',
    useAi: true,
    provider: { id: 'p1', name: 'Demo Provider' },
    scanRepository: fakeScan,
    callProvider: async () => {
      fallbackCalls += 1;
      if (fallbackCalls === 1) return JSON.stringify({ searchTerms: 'rare-widget-term' });
      return JSON.stringify({
        evaluations: [{ fullName: 'owner/real-kit', fitScore: 88, fitReason: '真实命中', caution: '' }],
      });
    },
    searchBridge: async (payload) => {
      fallbackPayloads.push(payload);
      if (payload.searchTerms) return { effectiveQuery: payload.searchTerms, items: [] };
      return { effectiveQuery: 'rare widget', items: [partRow('owner/real-kit')] };
    },
  });
  assert.deepEqual(fallbackPayloads.map((payload) => payload.searchTerms), ['rare-widget-term', '']);
  assert.equal(fallback.mode, 'ai');
  assert.equal(fallback.items[0].fullName, 'owner/real-kit');
  assert.equal(fallback.items[0].fitScore, 88);
});

test('M3 parts advisor drops hallucinated repositories and falls back when only fake evaluations remain', async (t) => {
  const userData = scratch(t);
  let calls = 0;
  const result = await huntPartsWithMemory({
    userDataDir: userData,
    accountId: 101,
    query: 'markdown 编辑器',
    useAi: true,
    provider: { id: 'p1', name: 'Demo' },
    scanRepository: fakeScan,
    callProvider: async () => {
      calls += 1;
      if (calls === 1) return JSON.stringify({ searchTerms: 'markdown editor' });
      return JSON.stringify({
        evaluations: [
          { fullName: 'fake/hallucinated', fitScore: 100, fitReason: '编造仓库', caution: '' },
          { fullName: 'owner/real-kit', fitScore: 80, fitReason: '真实仓库', caution: '' },
        ],
      });
    },
    searchBridge: async () => ({ effectiveQuery: 'markdown editor', items: [partRow('owner/real-kit')] }),
  });
  assert.equal(result.mode, 'ai');
  assert.deepEqual(result.items.map((item) => item.fullName), ['owner/real-kit']);
  assert.equal(result.items.some((item) => item.fullName === 'fake/hallucinated'), false);
  assert.equal(result.items[0].fitScore, 80);

  let fakeOnlyCalls = 0;
  const fakeOnly = await huntPartsWithMemory({
    userDataDir: userData,
    accountId: 101,
    query: 'markdown 编辑器',
    useAi: true,
    provider: { id: 'p1', name: 'Demo' },
    scanRepository: fakeScan,
    callProvider: async () => {
      fakeOnlyCalls += 1;
      if (fakeOnlyCalls === 1) return JSON.stringify({ searchTerms: 'markdown editor' });
      return JSON.stringify({
        evaluations: [{ fullName: 'fake/hallucinated', fitScore: 100, fitReason: '编造仓库', caution: '' }],
      });
    },
    searchBridge: async () => ({ effectiveQuery: 'markdown editor', items: [partRow('owner/real-kit')] }),
  });
  assert.equal(fakeOnly.mode, 'rule');
  assert.match(fakeOnly.aiError, /回退规则标注/);
  assert.deepEqual(fakeOnly.items.map((item) => item.fullName), ['owner/real-kit']);
  assert.equal(fakeOnly.items[0].fitScore, undefined);
});

test('M3 parts advisor aborts timed-out AI calls and degrades to rule annotations', async (t) => {
  const userData = scratch(t);
  let capturedSignal = null;
  const result = await huntPartsWithMemory({
    userDataDir: userData,
    accountId: 101,
    query: 'markdown',
    useAi: true,
    provider: { id: 'p1', name: 'Slow' },
    scanRepository: fakeScan,
    aiTimeoutMs: 25,
    callProvider: async (_provider, _system, _user, _tokens, signal) => {
      capturedSignal = signal;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted by timeout')));
      });
    },
    searchBridge: async () => ({ effectiveQuery: 'markdown', items: [partRow('owner/real-kit')] }),
  });
  assert.ok(capturedSignal);
  assert.equal(capturedSignal.aborted, true);
  assert.equal(result.mode, 'rule');
  assert.match(result.aiError, /超时|回退规则检索/);
  assert.deepEqual(result.items.map((item) => item.fullName), ['owner/real-kit']);
  assert.equal(result.items[0].fitScore, undefined);
});

test('M3 parts advisor cancels immediately and mid-call with GH_ACCOUNT_CHANGED', async (t) => {
  const userData = scratch(t);
  let bridgeCalls = 0;
  await assert.rejects(
    huntPartsWithMemory({
      userDataDir: userData,
      accountId: 101,
      query: 'markdown',
      useAi: false,
      isCancelled: () => true,
      searchBridge: async () => { bridgeCalls += 1; return { effectiveQuery: 'markdown', items: [] }; },
    }),
    (err) => err.code === 'GH_ACCOUNT_CHANGED' && /GH_ACCOUNT_CHANGED/.test(err.message),
  );
  assert.equal(bridgeCalls, 0);

  let cancelled = false;
  let signalSeen = null;
  const pending = huntPartsWithMemory({
    userDataDir: userData,
    accountId: 101,
    query: 'markdown',
    useAi: true,
    provider: { id: 'p1', name: 'Slow' },
    aiTimeoutMs: 3000,
    isCancelled: () => cancelled,
    callProvider: async (_provider, _system, _user, _tokens, signal) => {
      signalSeen = signal;
      setTimeout(() => { cancelled = true; }, 20);
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted by cancel')));
      });
    },
    searchBridge: async () => ({ effectiveQuery: 'markdown', items: [partRow('owner/real-kit')] }),
  });
  await assert.rejects(pending, (err) => err.code === 'GH_ACCOUNT_CHANGED');
  assert.equal(signalSeen.aborted, true);
});

test('M3 createPartIntegrationJob injects guardrails, verify commands, deps and avoid warning with active dedupe', async (t) => {
  const userData = scratch(t);
  const repoDir = path.join(userData, 'local-alpha');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ dependencies: { marked: '^1.0.0' } }));
  enableContract(userData, 1010);
  memory.saveRepoGuardrail(userData, 101, 'repo:1010', { rule: '不要改动数据库 schema', source: 'manual' });
  const avoid = catalogInput('bad-org/risky-kit', { stance: 'avoid', note: 'SSR 会崩' });
  saveCatalog(userData, avoid.fullName, avoid);
  const repo = { id: '1010', name: 'alpha' };
  const repoMeta = { 'repo:1010': { localPath: repoDir, status: 'active' } };
  const part = {
    fullName: avoid.fullName,
    url: avoid.url,
    licenseName: avoid.licenseName,
    stance: 'avoid',
  };
  const first = await planner.createPartIntegrationJob({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    part,
    goal: '接入暗色 Markdown 预览',
    gateLevel: 'strict',
    provider: { id: 'p1', name: 'Preferred Agent' },
    now: () => new Date(FIXED_NOW),
  });
  assert.equal(first.deduplicated, false);
  assert.equal(first.jobs.length, 1);
  const job = first.job;
  assert.equal(job.origin, 'parts');
  assert.equal(job.gateLevel, 'strict');
  assert.equal(job.category, 'feature');
  assert.equal(job.priority, 'P1');
  assert.equal(job.repoKey, 'repo:1010');
  assert.equal(job.partRef.fullName, avoid.fullName);
  assert.equal(job.partRef.stance, 'avoid');
  assert.equal(job.assignedProviderId, 'p1');
  assert.equal(job.assignedProviderName, 'Preferred Agent');
  assert.ok(job.brief.guardrailsApplied.includes('不要改动数据库 schema'));
  assert.deepEqual(job.brief.verifyCommands, ['npm test']);
  assert.match(job.brief.contextSummary, /避坑警告/);
  assert.match(job.brief.contextSummary, /SSR 会崩/);
  assert.match(job.brief.contextSummary, /本地清单：package\.json/);
  assert.match(job.brief.contextSummary, /依赖摘要（1 项）/);
  assert.match(job.brief.handoffPrompt, /# 配件接入交接单/);
  assert.match(job.brief.handoffPrompt, /## 选定开源配件/);
  assert.match(job.brief.handoffPrompt, /严格把关（strict）/);
  assert.match(job.brief.handoffPrompt, /不要改动数据库 schema/);
  assert.match(job.brief.handoffPrompt, /npm test/);
  assert.match(job.brief.handoffPrompt, /避坑警告/);

  const second = await planner.createPartIntegrationJob({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    part,
    goal: '接入暗色 Markdown 预览并补充测试',
    gateLevel: 'light',
    provider: { id: 'p1', name: 'Preferred Agent' },
    now: laterNow(120),
  });
  assert.equal(second.deduplicated, true);
  assert.equal(second.job.id, job.id);
  assert.equal(second.jobs.length, 1);
  assert.equal(second.job.gateLevel, 'light');
  assert.match(second.job.title, /补充测试/);
  assert.match(second.job.rationale, /补充测试/);
  assert.match(second.job.brief.contextSummary, /补充测试/);
  assert.match(second.job.brief.handoffPrompt, /原型探索（light）/);
  assert.match(second.job.brief.handoffPrompt, /补充测试/);
  assert.equal(second.job.updatedAt, '2026-12-19T00:02:00.000Z');
});

test('M3 createManualWorkOrder creates all gate levels with guardrails, verify commands and handoff labels', async (t) => {
  const userData = scratch(t);
  const repoDir = path.join(userData, 'local-alpha');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ dependencies: { marked: '^1.0.0' } }));
  enableContract(userData, 1010);
  memory.saveRepoGuardrail(userData, 101, 'repo:1010', { rule: '保持 API 兼容', source: 'manual' });
  const repo = { id: '1010', name: 'alpha' };
  const repoMeta = { 'repo:1010': { localPath: repoDir, status: 'active' } };
  const labels = { light: '原型探索（light）', standard: '常规把关（standard）', strict: '严格把关（strict）' };
  for (const gateLevel of ['light', 'standard', 'strict']) {
    const result = await planner.createManualWorkOrder({
      userDataDir: userData,
      accountId: 101,
      repo,
      repoMeta,
      category: gateLevel === 'light' ? 'feature' : 'bugfix',
      priority: gateLevel === 'strict' ? 'P0' : 'P1',
      gateLevel,
      title: `开发任务-${gateLevel}`,
      rationale: '人工拆单背景',
      proposedSteps: ['补充回归测试', '运行验收命令'],
      provider: { id: 'p1', name: 'Preferred Agent' },
      now: () => new Date(FIXED_NOW),
    });
    assert.equal(result.deduplicated, false);
    assert.equal(result.job.origin, 'manual');
    assert.equal(result.job.gateLevel, gateLevel);
    assert.equal(result.job.partRef, null);
    assert.ok(result.job.brief.guardrailsApplied.includes('保持 API 兼容'));
    assert.deepEqual(result.job.brief.verifyCommands, ['npm test']);
    assert.match(result.job.brief.contextSummary, /package\.json/);
    assert.match(result.job.brief.handoffPrompt, /# 开发交接单/);
    assert.ok(result.job.brief.handoffPrompt.includes(labels[gateLevel]));
    assert.match(result.job.brief.handoffPrompt, /保持 API 兼容/);
    assert.match(result.job.brief.handoffPrompt, /npm test/);
  }
  const before = memory.readMemoryFile(userData, 101, 'jobs').jobs.length;
  const duplicate = await planner.createManualWorkOrder({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    category: 'feature',
    priority: 'P1',
    gateLevel: 'light',
    title: '开发任务-light',
    rationale: '重复提交',
    provider: { id: 'p1', name: 'Preferred Agent' },
    now: laterNow(60),
  });
  assert.equal(duplicate.deduplicated, true);
  assert.equal(memory.readMemoryFile(userData, 101, 'jobs').jobs.length, before);
});

test('M3 accepted parts jobs update catalog adoptedInRepos while preserving existing stance', async (t) => {
  const userData = scratch(t);
  enableContract(userData, 1010);
  saveCatalog(userData, 'bad-org/risky-kit', { stance: 'avoid', note: 'SSR 会崩' });
  const repo = { id: '1010', name: 'alpha' };
  const repoMeta = { 'repo:1010': { status: 'active' } };

  const fresh = await planner.createPartIntegrationJob({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    part: { fullName: 'fresh/part-kit', url: 'https://github.com/fresh/part-kit', licenseName: 'MIT', stance: null },
    now: () => new Date(FIXED_NOW),
  });
  const freshAccepted = planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: 101,
    jobId: fresh.job.id,
    status: 'accepted',
    now: () => new Date(FIXED_NOW),
  });
  const freshEntry = freshAccepted.partsCatalog.find((item) => item.fullName === 'fresh/part-kit');
  assert.ok(freshEntry);
  assert.equal(freshEntry.stance, 'preferred');
  assert.deepEqual(freshEntry.adoptedInRepos, ['repo:1010']);
  assert.equal(freshAccepted.jobs.find((job) => job.id === fresh.job.id).status, 'accepted');
  assert.equal(memory.readMemoryFile(userData, 101, 'parts').items.find((item) => item.fullName === 'fresh/part-kit').stance, 'preferred');

  const avoid = await planner.createPartIntegrationJob({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    part: { fullName: 'bad-org/risky-kit', url: 'https://github.com/bad-org/risky-kit', licenseName: 'MIT', stance: 'avoid' },
    now: () => new Date(FIXED_NOW),
  });
  const avoidAccepted = planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: 101,
    jobId: avoid.job.id,
    status: 'accepted',
    now: () => new Date(FIXED_NOW),
  });
  const avoidEntry = avoidAccepted.partsCatalog.find((item) => item.fullName === 'bad-org/risky-kit');
  assert.equal(avoidEntry.stance, 'avoid');
  assert.deepEqual(avoidEntry.adoptedInRepos, ['repo:1010']);
});

test('M3 rejected parts jobs persist guardrail and avoid feedback before terminal state and surface write failures', async (t) => {
  const userData = scratch(t);
  const repo = { id: '1010', name: 'alpha' };
  const repoMeta = { 'repo:1010': { status: 'active' } };
  const created = await planner.createPartIntegrationJob({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    part: { fullName: 'bad-org/new-kit', url: 'https://github.com/bad-org/new-kit', licenseName: 'MIT', stance: null },
    now: () => new Date(FIXED_NOW),
  });
  const rejected = planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: 101,
    jobId: created.job.id,
    status: 'rejected',
    feedbackNote: 'SSR 会崩，别用',
    promoteToGuardrail: true,
    markPartAvoid: true,
    now: () => new Date(FIXED_NOW),
  });
  assert.equal(rejected.jobs.find((job) => job.id === created.job.id).status, 'rejected');
  assert.ok(rejected.guardrails.byRepo['repo:1010'].some((entry) => entry.rule === 'SSR 会崩，别用'));
  const entry = rejected.partsCatalog.find((item) => item.fullName === 'bad-org/new-kit');
  assert.ok(entry);
  assert.equal(entry.stance, 'avoid');
  assert.equal(entry.note, 'SSR 会崩，别用');
  assert.equal(memory.readMemoryFile(userData, 101, 'parts').items.find((item) => item.fullName === 'bad-org/new-kit').stance, 'avoid');

  const userData2 = scratch(t);
  const second = await planner.createPartIntegrationJob({
    userDataDir: userData2,
    accountId: 101,
    repo,
    repoMeta,
    part: { fullName: 'bad-org/fail-kit', url: 'https://github.com/bad-org/fail-kit', licenseName: 'MIT', stance: null },
    now: () => new Date(FIXED_NOW),
  });
  const originalRename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (String(to).endsWith('maintenance-jobs.json')) {
      const error = new Error('synthetic job write failure');
      error.code = 'EIO';
      throw error;
    }
    return originalRename.call(fs, from, to);
  };
  try {
    assert.throws(() => planner.updateMaintenanceJob({
      userDataDir: userData2,
      accountId: 101,
      jobId: second.job.id,
      status: 'rejected',
      feedbackNote: '写盘失败也要留下反馈',
      promoteToGuardrail: true,
      markPartAvoid: true,
      now: () => new Date(FIXED_NOW),
    }), (err) => {
      assert.equal(err.code, 'STORAGE_WRITE_UNCERTAIN');
      assert.match(err.message, /已保存.*未能确认全部保存/);
      assert.equal(err.cause?.code, 'EIO');
      assert.match(err.cause?.message, /synthetic job write failure/);
      return true;
    });
  } finally {
    fs.renameSync = originalRename;
  }
  const storedJob = memory.readMemoryFile(userData2, 101, 'jobs').jobs.find((job) => job.id === second.job.id);
  assert.equal(storedJob.status, 'ready');
  const storedPart = memory.readMemoryFile(userData2, 101, 'parts').items.find((item) => item.fullName === 'bad-org/fail-kit');
  assert.equal(storedPart.stance, 'avoid');
  assert.equal(storedPart.note, '写盘失败也要留下反馈');
  const storedGuardrails = memory.readMemoryFile(userData2, 101, 'guardrails');
  assert.ok(storedGuardrails.byRepo['repo:1010'].some((entry) => entry.rule === '写盘失败也要留下反馈'));
});

test('M3 micro-fixes keep policy-scoped baseline untouched and stale patrol time unrecorded', async (t) => {
  const userData = scratch(t);
  const repos = [{ id: 301, name: 'alpha' }];
  const repoMeta = { 'repo:301': { status: 'active' } };
  enableContract(userData, 301, { scopes: ['bugfix'] });
  const before = {
    version: 1,
    capturedAt: '2026-12-01T00:00:00.000Z',
    findingFingerprints: {
      'old-fp': { firstSeenAt: '2026-12-01T00:00:00.000Z', lastSeenAt: '2026-12-01T00:00:00.000Z', priority: 'P2' },
    },
    openInboxIds: [],
  };
  memory.writeMemoryFile(userData, 101, 'baseline', before);
  const result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: 101,
    report: { checkedAt: FIXED_NOW, stale: false, sourceTruncated: false, truncated: false, findings: [] },
    repos,
    repoMeta,
    policyRepoKey: 'repo:301',
    scanRepository: async () => ({ manifests: [], dependencies: [], git: { available: false, dirtyCount: 0, commits: [] } }),
    now: () => new Date(FIXED_NOW),
  });
  assert.equal(result.deltaSummary.baselineUpdated, false);
  assert.equal(result.deltaSummary.baselineCapturedAt, before.capturedAt);
  assert.deepEqual(memory.readMemoryFile(userData, 101, 'baseline'), before);

  const staleResult = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: 101,
    report: { checkedAt: FIXED_NOW, stale: true, sourceTruncated: false, truncated: false, findings: [] },
    repos,
    repoMeta,
    scanRepository: async () => ({ manifests: [], dependencies: [], git: { available: false, dirtyCount: 0, commits: [] } }),
    now: () => new Date(FIXED_NOW),
  });
  assert.equal(staleResult.deltaSummary.baselineUpdated, false);
  assert.deepEqual(memory.readMemoryFile(userData, 101, 'baseline'), before);
  const main = read('main.js');
  assert.match(main, /if \(!policyRepoKey && !result\.report\.stale && !\(result\.report\.sourceTruncated \?\? result\.report\.truncated\)\)/);
  const bridge = fs.readFileSync(path.resolve(desktop, '..', 'glance-github', 'github-bridge.mjs'), 'utf8');
  assert.doesNotMatch(bridge, /DualGateEngine|dual-gate-engine/);
  assert.doesNotMatch(bridge, /beta\.allowModels && userDataDir/);
});

test('M3 active dedupe refreshes submitted WorkOrder fields and providers', async (t) => {
  const userData = scratch(t);
  enableContract(userData, 1010, { preferredProviderId: null });
  const repo = { id: '1010', name: 'alpha' };
  const repoMeta = { 'repo:1010': { status: 'active' } };
  const part = { fullName: 'fresh/part-kit', url: 'https://github.com/fresh/part-kit', licenseName: 'MIT', stance: null };
  const firstPart = await planner.createPartIntegrationJob({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    part,
    goal: '初版目标',
    gateLevel: 'light',
    provider: { id: 'p1', name: 'Agent One' },
    now: () => new Date(FIXED_NOW),
  });
  const secondPart = await planner.createPartIntegrationJob({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    part,
    goal: '严格目标',
    gateLevel: 'strict',
    provider: { id: 'p2', name: 'Agent Two' },
    now: laterNow(60),
  });
  assert.equal(secondPart.deduplicated, true);
  assert.equal(secondPart.job.id, firstPart.job.id);
  assert.equal(secondPart.job.gateLevel, 'strict');
  assert.match(secondPart.job.title, /严格目标/);
  assert.match(secondPart.job.rationale, /严格目标/);
  assert.equal(secondPart.job.assignedProviderId, 'p2');
  assert.equal(secondPart.job.assignedProviderName, 'Agent Two');
  assert.match(secondPart.job.brief.handoffPrompt, /严格把关（strict）/);
  assert.match(secondPart.job.brief.handoffPrompt, /严格目标/);
  assert.equal(secondPart.job.updatedAt, '2026-12-19T00:01:00.000Z');

  const firstManual = await planner.createManualWorkOrder({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    category: 'feature',
    priority: 'P2',
    gateLevel: 'light',
    title: '统一开发标题',
    rationale: '初版背景',
    proposedSteps: ['旧步骤'],
    provider: { id: 'p1', name: 'Agent One' },
    now: () => new Date(FIXED_NOW),
  });
  const secondManual = await planner.createManualWorkOrder({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    category: 'feature',
    priority: 'P0',
    gateLevel: 'strict',
    title: '统一开发标题',
    rationale: '更新背景',
    proposedSteps: ['新步骤'],
    provider: { id: 'p2', name: 'Agent Two' },
    now: laterNow(120),
  });
  assert.equal(secondManual.deduplicated, true);
  assert.equal(secondManual.job.id, firstManual.job.id);
  assert.equal(secondManual.job.gateLevel, 'strict');
  assert.equal(secondManual.job.priority, 'P0');
  assert.equal(secondManual.job.rationale, '更新背景');
  assert.equal(secondManual.job.assignedProviderId, 'p2');
  assert.equal(secondManual.job.assignedProviderName, 'Agent Two');
  assert.deepEqual(secondManual.job.brief.proposedSteps, ['新步骤']);
  assert.match(secondManual.job.brief.handoffPrompt, /严格把关（strict）/);
  assert.match(secondManual.job.brief.handoffPrompt, /更新背景/);
  assert.match(secondManual.job.brief.handoffPrompt, /新步骤/);
});

test('M3 archived repositories are rejected by planner and main handlers', async (t) => {
  const userData = scratch(t);
  const repo = { id: '1010', name: 'alpha' };
  const repoMeta = { 'repo:1010': { status: 'archived' } };
  await assert.rejects(planner.createPartIntegrationJob({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    part: { fullName: 'fresh/part-kit', url: 'https://github.com/fresh/part-kit', licenseName: 'MIT', stance: null },
    now: () => new Date(FIXED_NOW),
  }), /已归档仓库不可新建工单/);
  await assert.rejects(planner.createManualWorkOrder({
    userDataDir: userData,
    accountId: 101,
    repo,
    repoMeta,
    category: 'feature',
    priority: 'P1',
    gateLevel: 'light',
    title: '归档仓库工单',
    now: () => new Date(FIXED_NOW),
  }), /已归档仓库不可新建工单/);
  const main = read('main.js');
  const needle = "if (repoMeta?.[params.repoKey]?.status === 'archived') throw new Error('已归档仓库不可新建工单');";
  assert.equal(main.split(needle).length - 1, 2);
});

test('M4 39 invoke channels and onAiActivity are symmetric across beta-ipc, preload, main and types, while legacy MCP, dual-gate and write IPC are removed', () => {
  const betaText = read('beta-ipc.js');
  const setSlice = betaText.slice(betaText.indexOf('const invokeChannels = new Set(['), betaText.indexOf('].map((name)'));
  const betaChannels = [...setSlice.matchAll(/'([a-z0-9-]+)'/g)].map((match) => match[1]);
  const betaSet = new Set(betaChannels);
  assert.equal(betaChannels.length, 39);
  assert.equal(betaSet.size, 39);
  for (const channel of ['cancel-ai-run', 'get-parts-catalog', 'save-part-catalog-item', 'create-part-job', 'create-work-order']) {
    assert.equal(betaSet.has(channel), true, channel);
  }
  for (const channel of ['get-ai-traces', 'get-ai-trace-detail', 'get-outbound-mcp-info', 'probe-workbench-mcp', 'get-build-info', 'check-repo-version']) {
    assert.equal(betaSet.has(channel), true, channel);
  }

  const preloadText = read('preload.js');
  const preloadChannels = [...preloadText.matchAll(/ipcRenderer\.invoke\('workbench:([^']+)'/g)].map((match) => match[1]);
  assert.equal(preloadChannels.length, 39);
  assert.deepEqual(new Set(preloadChannels), betaSet);
  assert.match(preloadText, /ipcRenderer\.on\('workbench:ai-activity'/);
  assert.match(preloadText, /onAiActivity:/);

  const mainText = read('main.js');
  const mainChannels = [...mainText.matchAll(/handle\('workbench:([^']+)'/g)].map((match) => match[1]);
  for (const channel of betaSet) assert.ok(mainChannels.includes(channel), `main missing ${channel}`);
  const disabledChannels = mainChannels.filter((channel) => !betaSet.has(channel));
  assert.equal(disabledChannels.length, 0);
  for (const channel of ['get-mcp-config', 'save-mcp-server', 'delete-mcp-server', 'probe-mcp-server', 'call-mcp-tool',
    'get-repo-context', 'get-gate-config', 'run-gate', 'abort-gate', 'save-gate-decision', 'delete-gate-history',
    'approve-inbox-item', 'reject-inbox-item', 'create-github-issue', 'toggle-star-part']) {
    assert.equal(mainChannels.includes(channel), false, channel);
    assert.equal(isBetaInvokeAllowed(`workbench:${channel}`), false, channel);
  }
  assert.match(mainText, /webContents\.send\('workbench:ai-activity'/);

  const preloadMethods = [...preloadText.matchAll(/^  ([A-Za-z0-9_]+):/gm)].map((match) => match[1]);
  const typesText = read('renderer/src/types.ts');
  const apiSlice = typesText.slice(typesText.indexOf('export interface WorkbenchAPI'), typesText.indexOf('declare global'));
  const typeMethods = [...apiSlice.matchAll(/^  ([A-Za-z0-9_]+):/gm)].map((match) => match[1]);
  assert.equal(preloadMethods.length, 58);
  assert.equal(typeMethods.length, 58);
  assert.deepEqual(new Set(preloadMethods), new Set(typeMethods));
  assert.ok(typeMethods.includes('onScheduledDashboard'));
  assert.match(preloadText, /onScheduledDashboard: \(callback\) => \{[\s\S]*?ipcRenderer\.on\('workbench:scheduled-dashboard', listener\);[\s\S]*?ipcRenderer\.removeListener\('workbench:scheduled-dashboard', listener\)/);
  assert.equal(mainText.split("webContents.send('workbench:scheduled-dashboard'").length - 1, 1);
  assert.equal(isBetaInvokeAllowed('workbench:scheduled-dashboard'), false, 'notification does not expose any new IPC call');
  for (const method of ['cancelAiRun', 'getPartsCatalog', 'savePartCatalogItem', 'createPartJob', 'createWorkOrder', 'getAiTraces', 'getAiTraceDetail', 'getOutboundMcpInfo', 'probeWorkbenchMcp', 'getBuildInfo', 'checkRepoVersion', 'onAiActivity']) {
    assert.ok(typeMethods.includes(method), method);
  }
  for (const channel of ['hunt-parts', 'update-maintenance-job', 'get-parts-catalog', 'save-part-catalog-item', 'create-part-job', 'create-work-order', 'get-ai-traces', 'get-ai-trace-detail', 'get-outbound-mcp-info', 'probe-workbench-mcp', 'get-build-info', 'check-repo-version']) {
    const start = mainText.indexOf(`handle('workbench:${channel}'`);
    assert.ok(start >= 0, channel);
  }
});
