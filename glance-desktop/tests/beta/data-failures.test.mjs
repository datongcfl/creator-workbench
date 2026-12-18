import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeBridgeResponse, loadDashboardData } from '../../dashboard-data.js';
import { patrolPresentation } from '../../renderer/src/data-status.mjs';
const ok = (json) => ({ ok: true, status: 200, json });
const fail = (message) => ({ ok: false, status: 502, json: { error: message } });
const fixtures = {
  '/api/summary': { owner: 'sample', totalRepos: 1, publicCount: 1, privateCount: 0, recentStarsCount: null, latestUpdate: '未知' },
  '/api/repos': { count: 1, items: [{ id: '701', name: 'sample', url: 'https://example.invalid/sample', isPrivate: false }] },
  '/api/stars': { count: 0, items: [] },
  '/api/activity': { featured: [], events: [] },
  '/api/inbox': { totalCount: 0, prCount: 0, issueCount: 0, returnedCount: 0, items: [] },
};
const key = (route) => route.split('?')[0];
const valid = (route) => ok(fixtures[key(route)]);
const reader = (failures = {}) => async (route) => failures[key(route)] || valid(route);
test('only stars failure preserves repositories and makes stars unknown', async () => {
  const result = await loadDashboardData(reader({ '/api/stars': fail('stars unavailable') }));
  assert.equal(result.repos.items[0].name, 'sample');
  assert.equal(result.stars, null);
  assert.match(result.dataError, /stars unavailable/);
  assert.equal(result.state, 'partial');
});
test('inbox failure is unknown, not zero; valid zero remains zero', async () => {
  const result = await loadDashboardData(reader({ '/api/inbox': fail('inbox unavailable') }));
  assert.equal(result.inbox, null);
  assert.match(result.inboxError, /inbox unavailable/);
  assert.equal((await loadDashboardData(reader())).inbox.totalCount, 0);
});
test('initial stale data retains its source timestamp', async () => {
  const json = { count: 0, items: [], stale: true, fetchedAt: '2026-01-01T00:00:00Z', staleError: 'offline', truncated: true };
  const result = await loadDashboardData(reader({ '/api/stars': ok(json) }));
  assert.equal(result.state, 'stale');
  assert.equal(result.stars.fetchedAt, json.fetchedAt);
  assert.match(result.dataError, /offline/);
});
test('first patrol failure and incomplete empty reports never claim healthy', () => {
  assert.equal(patrolPresentation(null, false, 'offline').state, 'failed');
  assert.equal(patrolPresentation(null, true, null).state, 'loading');
  for (const flags of [{ stale: true }, { truncated: true }]) assert.notEqual(patrolPresentation({ findings: [], ...flags }, false, null).state, 'complete');
  assert.equal(patrolPresentation({ findings: [] }, false, null).state, 'complete');
});
test('HTTP 200 empty object, null and wrong field types are not successes', async () => {
  const bad = { '/api/summary': null, '/api/repos': {}, '/api/stars': { items: {} }, '/api/activity': {}, '/api/inbox': { totalCount: '0', items: [] } };
  const result = await loadDashboardData(async (route) => ok(bad[key(route)]));
  assert.equal(result.state, 'failed');
  for (const source of ['summary', 'repos', 'stars', 'activity', 'inbox']) assert.equal(result[source], null);
  assert.match(result.inboxError, /inbox/);
});
test('a genuine empty repository and inbox response is successful', async () => {
  const result = await loadDashboardData(reader({ '/api/repos': ok({ count: 0, items: [] }) }));
  assert.equal(result.state, 'complete');
  assert.equal(result.inbox.totalCount, 0);
  assert.deepEqual(result.repos.items, []);
});
test('repository results precede independent stars timeout, and retry succeeds', async () => {
  const events = [], retried = [];
  let slow = true, starsSignal;
  const read = async (route, _method, _body, { signal } = {}) => {
    if (!slow) retried.push(route);
    if (key(route) === '/api/stars' && slow) {
      starsSignal = signal;
      signal?.addEventListener('abort', () => events.push('stars-aborted'), { once: true });
      return new Promise(() => {});
    }
    return valid(route);
  };
  const result = await loadDashboardData(read, false, { deadlines: { stars: 30 }, onSource: (source) => events.push(source) });
  assert.deepEqual(events, ['repos', 'stars-aborted']);
  assert.equal(result.state, 'partial');
  assert.match(result.dataError, /stars.*超时/);
  assert.equal(starsSignal.aborted, true);
  assert.equal(result.repos.items[0].name, 'sample');
  slow = false;
  const retry = await loadDashboardData(read, true, { deadlines: { stars: 30 } });
  assert.equal(retry.state, 'complete');
  assert.deepEqual(retry.stars.items, []);
  assert.equal(retried.length, 5);
  assert.ok(retried.every((route) => new URL(route, 'http://mock.invalid').searchParams.get('refresh') === '1'));
});
test('invalid JSON body on HTTP 200 fails explicitly', async () => {
  const result = await loadDashboardData(async (route) => key(route) === '/api/inbox'
    ? decodeBridgeResponse({ ok: true, status: 200, json: () => JSON.parse('{truncated') })
    : valid(route));
  assert.equal(result.inbox, null);
  assert.match(result.inboxError, /响应不是有效 JSON/);
  assert.equal(result.state, 'partial');
});
test('valid repository and star records with absent or null text metadata are searchable', async () => {
  const missing = { id: '701', name: 'sample', url: 'https://example.invalid/sample', isPrivate: false };
  const nullable = { ...missing, id: '702', name: 'sample-2', description: null, language: null };
  const complete = { ...missing, id: '703', name: 'sample-3', description: 'Chart project', language: 'JavaScript' };
  const star = { id: '704', fullName: 'sample/component', url: 'https://example.invalid/component', starsText: '1', description: null };
  let early;
  const out = await loadDashboardData(reader({
    '/api/repos': ok({ count: 3, items: [missing, nullable, complete] }),
    '/api/activity': ok({ featured: [nullable], events: [] }),
    '/api/stars': ok({ count: 1, items: [star] }),
  }), false, { onSource: (_source, payload) => { early = payload; } });
  assert.equal(out.state, 'complete');
  assert.equal(out.repos.items.length, 3);
  for (const row of [...early.items, ...out.repos.items, ...out.activity.featured, ...out.stars.items]) {
    assert.equal(typeof row.description, 'string');
    assert.equal(typeof row.language, 'string');
    assert.doesNotThrow(() => row.description.toLowerCase() + row.language.toLowerCase());
  }
  assert.equal(out.repos.items[2].description, 'Chart project');
  assert.equal(out.repos.items[2].language, 'JavaScript');
});
