import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createBridge } from '../../../glance-github/github-bridge.mjs';

const require = createRequire(import.meta.url);
const core = require('../../parts-search-core.js');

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

test('M3.6 parts search core splits multi-word queries into independent tokens instead of an exact phrase', () => {
  const built = core.buildPartsSearchUrl({ query: 'dashboard charts', language: 'TypeScript', starsMin: 100 });
  assert.deepEqual(built.tokens, ['dashboard', 'charts']);
  assert.equal(built.raw.includes('"'), false);
  assert.equal(built.raw.includes('dashboard charts'), true);
  assert.equal(decodeURIComponent(built.encoded), built.raw);
  assert.match(built.apiPath, /^search\/repositories\?q=/);
  assert.match(built.apiPath, /&sort=stars&order=desc&per_page=12$/);
  assert.equal(built.raw.includes('is:public'), true);
  assert.equal(built.raw.includes('archived:false'), true);
  assert.equal(built.raw.includes('language:TypeScript'), true);
  assert.equal(built.raw.includes('stars:>=100'), true);
  assert.equal(built.raw.includes('%22'), false);
});

test('M3.6 parts search core dedupes language terms and strips qualifier injection', () => {
  const built = core.buildPartsSearchQuery({
    query: 'TypeScript dashboard charts is:private org:foo user:bar repo:evil/x stars:>1 language:JavaScript fork:only archived:true "quoted"',
    language: 'TypeScript',
    starsMin: 100,
  });
  assert.deepEqual(built.tokens, ['dashboard', 'charts', 'quoted']);
  const lower = built.raw.toLowerCase();
  assert.equal((lower.match(/typescript/g) || []).length, 1);
  for (const injected of ['is:private', 'org:foo', 'user:bar', 'repo:evil', 'stars:>1', 'language:javascript', 'fork:only', 'archived:true']) {
    assert.equal(lower.includes(injected), false, `injected qualifier leaked: ${injected}`);
  }
  assert.equal(built.raw.includes('"'), false);
  assert.equal(built.raw.includes('is:public'), true);
  assert.equal(built.raw.includes('archived:false'), true);
  assert.equal(built.raw.includes('language:TypeScript'), true);

  const noLang = core.buildPartsSearchQuery({ query: 'markdown editor', language: '文档', starsMin: 0 });
  assert.equal(noLang.raw.includes('language:'), false);
  assert.equal(noLang.raw.includes('stars:>='), false);
  assert.equal(core.cleanLanguage('language:rust'), 'rust');
  assert.equal(core.cleanLanguage('通用'), '');
});

test('M3.6 parts search ladder downgrades 100 -> 20 -> 0, accumulates public-only rows and stops once enough', async () => {
  const calls = [];
  const responses = [
    {
      items: [
        repoRow('high-star'),
        repoRow('private-one', { private: true }),
        repoRow('internal-one', { visibility: 'internal' }),
        repoRow('missing-flag', { private: undefined }),
        repoRow('bad-url', { html_url: 'https://example.invalid/owner/bad-url' }),
      ],
    },
    { items: [repoRow('mid-star', { stargazers_count: 40 }), repoRow('dup-high', { full_name: 'owner/high-star' })] },
    { items: [repoRow('low-star', { stargazers_count: 3 })] },
  ];
  const result = await core.searchPartsWithLadder({
    runGhJson: async (args, options) => {
      calls.push({ args, options });
      return responses[calls.length - 1];
    },
    query: 'dashboard charts',
    language: 'TypeScript',
    minStars: 100,
    timeoutMs: 10000,
  });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].options.timeoutMs, 10000);
  assert.match(decodeURIComponent(calls[0].args[1]), /stars:>=100/);
  assert.match(decodeURIComponent(calls[1].args[1]), /stars:>=20/);
  assert.equal(decodeURIComponent(calls[2].args[1]).includes('stars:>='), false);
  assert.equal(result.starFloorUsed, 0);
  assert.deepEqual(result.items.map((item) => item.fullName), ['owner/high-star', 'owner/mid-star', 'owner/low-star']);
  assert.ok(result.items.every((item) => item.url.startsWith('https://github.com/owner/')));

  // Mainstream query: first tier yields >=3 valid public rows, only one gh call is made.
  let singleCalls = 0;
  const single = await core.searchPartsWithLadder({
    runGhJson: async () => {
      singleCalls += 1;
      return { items: [repoRow('a'), repoRow('b'), repoRow('c'), repoRow('d')] };
    },
    query: 'dashboard charts',
    language: 'TypeScript',
    minStars: 100,
  });
  assert.equal(singleCalls, 1);
  assert.equal(single.starFloorUsed, 100);
  assert.equal(single.items.length, 4);
  assert.deepEqual(core.starTiersFor(100), [100, 20, 0]);
  assert.deepEqual(core.starTiersFor(20), [20, 0]);
  assert.deepEqual(core.starTiersFor(0), [100, 20, 0]);
  assert.equal(core.normalizePublicRepo(repoRow('ok')).fullName, 'owner/ok');
  assert.equal(core.normalizePublicRepo(repoRow('bad', { private: 'false' })), null);
  assert.equal(core.normalizePublicRepo(repoRow('bad2', { visibility: 'public ' })), null);
  assert.equal(core.normalizePublicRepo(repoRow('bad3', { html_url: 'http://github.com/owner/bad3' })), null);
});

test('M3.6 bridge caches parts search for 3 minutes and clears it when the account stops', async () => {
  let clock = 1_000_000;
  let identity = { id: 101, login: 'sample' };
  let searchCalls = 0;
  const bridge = createBridge({
    initialOwner: 'sample',
    now: () => clock,
    runGhRaw: async () => JSON.stringify(identity),
    runGhJson: async (args) => {
      if (String(args[1] || '').startsWith('search/repositories?')) {
        searchCalls += 1;
        return { items: [repoRow('one'), repoRow('two'), repoRow('three')] };
      }
      if (String(args[1] || '').startsWith('users/sample/starred')) return [];
      throw new Error(`unexpected mocked command: ${args.join(' ')}`);
    },
  });
  assert.deepEqual(await bridge.verifyAccount(), { id: '101', login: 'sample' });

  const first = await bridge.searchParts({ query: 'dashboard charts', language: 'TypeScript' });
  assert.equal(searchCalls, 1);
  assert.equal(first.items.length, 3);
  const second = await bridge.searchParts({ query: 'dashboard charts', language: 'TypeScript' });
  assert.equal(searchCalls, 1, 'cache hit must not call GitHub again');
  assert.deepEqual(second.items.map((item) => item.fullName), first.items.map((item) => item.fullName));

  // Within the 3-minute TTL the cache still holds.
  clock += 179_000;
  await bridge.searchParts({ query: 'dashboard charts', language: 'TypeScript' });
  assert.equal(searchCalls, 1);

  // Past the TTL the next search goes back to GitHub.
  clock += 2_000;
  await bridge.searchParts({ query: 'dashboard charts', language: 'TypeScript' });
  assert.equal(searchCalls, 2);

  // Switching the pinned account stops the session and clears the parts cache.
  identity = { id: 202, login: 'other' };
  await assert.rejects(bridge.verifyAccount(), { code: 'GH_ACCOUNT_CHANGED' });
  await bridge.searchParts({ query: 'dashboard charts', language: 'TypeScript' });
  assert.equal(searchCalls, 3, 'account stop must clear the parts search cache');
});

test('M3.6 parts search route post-checks identity after work and refuses stopped accounts', async () => {
  let identity = { id: 101, login: 'sample' };
  const bridge = createBridge({
    initialOwner: '',
    runGhRaw: async () => JSON.stringify(identity),
    runGhJson: async (args) => {
      if (String(args[1] || '').startsWith('search/repositories?')) return { items: [repoRow('one'), repoRow('two'), repoRow('three')] };
      if (String(args[1] || '').startsWith('users/sample/starred')) return [];
      throw new Error(`unexpected mocked command: ${args.join(' ')}`);
    },
  });
  assert.deepEqual(await bridge.verifyAccount(), { id: '101', login: 'sample' });
  identity = { id: 202, login: 'other' };
  await assert.rejects(
    bridge.withAccountPartsRead(() => bridge.searchParts({ query: 'dashboard charts', language: 'TypeScript' })),
    { code: 'GH_ACCOUNT_CHANGED' },
  );
  assert.equal(bridge.cache.size, 0);
  await assert.rejects(
    bridge.withAccountPartsRead(() => bridge.searchParts({ query: 'dashboard charts', language: 'TypeScript' })),
    { code: 'GH_ACCOUNT_CHANGED' },
  );
});
