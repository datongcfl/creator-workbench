import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridge } from '../../../glance-github/github-bridge.mjs';
import { validateBridgePayload } from '../../dashboard-data.js';

const star = (n, stars = 12000) => ({ id: n, full_name: `sample/component-${n}`, description: 'sample',
  language: 'JavaScript', stargazers_count: stars, html_url: `https://example.invalid/component-${n}` });
const part = (n) => ({ full_name: `sample/component-${n}`, description: 'sample', language: 'JavaScript',
  stargazers_count: 1000, pushed_at: '2026-01-01T00:00:00Z', license: { key: 'mit', name: 'MIT' },
  html_url: `https://github.com/sample/component-${n}`, private: false, visibility: 'public' });

for (const oldFails of [false, true]) {
  test(`a superseded ${oldFails ? 'failed' : 'successful'} stars read retains the newer failed refresh status`, async () => {
    let resolveOld, rejectOld, calls = 0;
    const bridge = createBridge({ initialOwner: 'sample', runGhJson: async () => {
      calls += 1;
      if (calls === 1) return new Promise((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
      if (calls === 2) return [star(2)];
      throw new Error('current refresh offline');
    } });
    const first = bridge.loadStarsMeta({ forceRefresh: true });
    await Promise.resolve(); await Promise.resolve();
    const second = await bridge.loadStarsMeta({ forceRefresh: true });
    const latest = await bridge.loadStarsMeta({ forceRefresh: true });
    assert.equal(latest.stale, true);
    if (oldFails) rejectOld(new Error('obsolete failure')); else resolveOld([star(1)]);
    const returned = await first;
    assert.equal(returned.superseded, true);
    assert.equal(returned.stale, true);
    assert.equal(returned.staleError, 'current refresh offline');
    assert.equal(returned.fetchedAt, second.fetchedAt);
    assert.equal(returned.data.items[0].id, '2');
    assert.equal((await bridge.loadStarsMeta()).stale, true);
  });
}

test('star cap uses one lookahead row, retains numeric stars and never declares the 61st item unstarred', async () => {
  let starsCount = 61;
  const bridge = createBridge({ initialOwner: 'sample', runGhJson: async (args) => {
    if (String(args[1] || '').startsWith('search/repositories?')) return { items: [part(61), part(1), part(90)] };
    if (args.join(' ').includes('/starred')) {
      assert.match(args[1], /per_page=61$/);
      return Array.from({ length: starsCount }, (_, i) => star(i + 1));
    }
    return [];
  } });
  const stars = await bridge.loadStarsMeta();
  assert.equal(stars.data.items.length, 60);
  assert.equal(stars.data.items[0].stars, 12000);
  assert.equal(stars.data.truncated, true);
  const summary = await bridge.loadSummary();
  assert.equal(summary.starsTruncated, true);
  assert.equal(summary.truncated, true);
  assert.match(summary.truncationWarning, /星标.*60/);
  const results = await bridge.searchParts({ query: 'component' });
  assert.equal(results.items[0].alreadyStarred, null);
  assert.equal(results.items[1].alreadyStarred, true);
  assert.equal(results.items[2].alreadyStarred, null);
  assert.equal(results.truncated, true);
  assert.match(results.truncationWarning, /收藏状态未完整核验/);
  starsCount = 60;
  const complete = await bridge.loadStarsMeta({ forceRefresh: true });
  assert.equal(complete.data.truncated, false);
  const known = await bridge.searchParts({ query: 'component' });
  assert.equal(known.items[0].alreadyStarred, false);
  assert.equal(known.truncated, false);
});

test('unavailable star membership does not turn a valid public parts search into a failed search or false negative', async () => {
  const bridge = createBridge({ initialOwner: 'sample', runGhJson: async (args) => {
    if (String(args[1] || '').startsWith('search/repositories?')) return { items: [part(1), part(2), part(3)] };
    throw new Error('stars temporarily unavailable');
  } });
  const results = await bridge.searchParts({ query: 'component' });
  assert.equal(results.items.length, 3);
  assert.ok(results.items.every((item) => item.alreadyStarred === null));
  assert.equal(results.truncated, true);
});


test('a stale star cache does not assert either positive or negative current membership', async () => {
  let offline = false;
  const bridge = createBridge({ initialOwner: 'sample', runGhJson: async (args) => {
    if (String(args[1] || '').startsWith('search/repositories?')) return { items: [part(1), part(2), part(3)] };
    if (offline) throw new Error('stars offline');
    return [star(1)];
  } });
  await bridge.loadStarsMeta();
  offline = true;
  await bridge.loadStarsMeta({ forceRefresh: true });
  const result = await bridge.searchParts({ query: 'component' });
  assert.ok(result.items.every((item) => item.alreadyStarred === null));
  assert.equal(result.truncated, true);
});

test('a 30-finding patrol identifies its 24-row display cap and preserves total counts', async () => {
  const repos = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, name: `repo-${i}`, description: '',
    private: false, stargazers_count: 0, updated_at: '2026-01-01T00:00:00Z', html_url: `https://example.invalid/r-${i}` }));
  const bridge = createBridge({ initialOwner: 'sample', now: () => Date.parse('2026-01-03T00:00:00Z'), runGhJson: async (args) => {
    if (args[1]?.startsWith('user/repos?')) return repos;
    if (args[1]?.startsWith('search/issues?')) return { total_count: 0, items: [] };
    return [];
  } });
  const report = await bridge.buildPatrolReport();
  assert.equal(report.findings.length, 24);
  assert.equal(report.totalFindingsCount, 30);
  assert.equal(report.returnedFindingsCount, 24);
  assert.equal(report.truncated, true);
  assert.match(report.truncationWarning, /前 24 条（共 30 条）/);
  assert.doesNotThrow(() => validateBridgePayload('patrol', report));
});

test('inbox totals and patrol display counts reject self-contradictory and hidden-truncation payloads', () => {
  const item = { id: 'pr:sample#1', kind: 'pr', repo: 'sample', number: 1, title: 'sample', url: 'https://example.invalid/p' };
  const inbox = { totalCount: 1, returnedCount: 1, prCount: 1, issueCount: 0, items: [item] };
  for (const bad of [
    { ...inbox, totalCount: 0 }, { ...inbox, totalCount: 0, truncated: true }, { ...inbox, totalCount: 2 }, { ...inbox, returnedCount: 0 },
    { ...inbox, prCount: 0, issueCount: 1 }, { ...inbox, prTotalCount: 0 }, { ...inbox, prTotalCount: 2, issueTotalCount: 1 },
  ]) assert.throws(() => validateBridgePayload('inbox', bad), /数据格式错误/);
  assert.doesNotThrow(() => validateBridgePayload('inbox', inbox));
  assert.doesNotThrow(() => validateBridgePayload('inbox', { ...inbox, totalCount: 2, truncated: true }));
  const report = { checkedAt: '2026-01-01T00:00:00Z', totalRepos: 0, openPrs: 0, openIssues: 0, urgentCount: 0,
    findings: [{ id: 'f1', title: 'sample' }], returnedFindingsCount: 1, totalFindingsCount: 1 };
  assert.throws(() => validateBridgePayload('patrol', { ...report, returnedFindingsCount: 2 }), /数据格式错误/);
  assert.throws(() => validateBridgePayload('patrol', { ...report, totalFindingsCount: 2 }), /数据格式错误/);
});

test('PR06 the bridge returns real PR and Issue subtotals from mixed and Issue-only pages', async () => {
  let prPresent = true;
  const bridge = createBridge({ initialOwner: 'sample', runGhJson: async args => {
    const endpoint = args[1] || '';
    if (endpoint.startsWith('user/repos?')) return [{
      id: 1, name: 'owned', description: 'spec', private: true,
      html_url: 'https://github.com/sample/owned', updated_at: '2026-12-01T00:00:00Z',
    }];
    const query = new URLSearchParams(endpoint.split('?')[1]).get('q') || '';
    if (!endpoint.startsWith('search/issues?')) throw new Error('unexpected fixture read: ' + endpoint);
    const pr = query.includes('is:pr');
    const items = !pr || prPresent ? [{
      number: pr ? 7 : 9, title: pr ? 'synthetic PR' : 'synthetic Issue', updated_at: '2026-12-01T00:00:00Z',
      repository_url: 'https://api.github.com/repos/sample/owned', html_url: 'https://github.com/sample/owned/' + (pr ? 'pull/7' : 'issues/9'),
    }] : [];
    return { total_count: items.length, items };
  } });
  const mixed = await bridge.loadInbox({ forceRefresh: true });
  assert.equal(mixed.issueCount, 1, 'the Issue subtotal must reflect actually returned Issue rows');
  assert.deepEqual([mixed.prCount, mixed.totalCount, mixed.returnedCount], [1, 2, 2]);
  assert.doesNotThrow(() => validateBridgePayload('inbox', mixed));
  prPresent = false;
  const onlyIssue = await bridge.loadInbox({ forceRefresh: true });
  assert.deepEqual([onlyIssue.prCount, onlyIssue.issueCount, onlyIssue.totalCount], [0, 1, 1]);
  assert.doesNotThrow(() => validateBridgePayload('inbox', onlyIssue));
});
