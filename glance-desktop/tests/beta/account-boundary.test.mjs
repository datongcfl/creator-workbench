import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridge } from '../../../glance-github/github-bridge.mjs';
import { loadDashboardData } from '../../dashboard-data.js';
const A = { id: 101, login: 'alpha' }; const B = { id: 202, login: 'beta' };
const change = { code: 'GH_ACCOUNT_CHANGED' };
const repo = (who, id = 701) => ({ id, name: 'same-short-name', owner: { id: who.id }, private: true, html_url: `https://example.invalid/${who.login}/same-short-name`, updated_at: '2026-01-01T00:00:00Z' });
function fixture() {
  let identity = A;
  let deferredResult;
  const bridge = createBridge({ initialOwner: '', runGhRaw: async () => JSON.stringify(identity), runGhJson: async () => deferredResult ? deferredResult() : [repo(identity)] });
  return { bridge, setIdentity: val => { identity = val; }, setResult: fn => { deferredResult = fn; } };
}
test('changed CLI account blocks cached reads and requires a new bridge, not an in-place switch', async () => {
  const { bridge, setIdentity } = fixture();
  const before = await bridge.withAccountRead(() => bridge.loadAllReposMeta());
  assert.equal(before.data.items[0].id, '701');
  assert.equal(bridge.cache.size, 1);
  setIdentity(B);
  await assert.rejects(bridge.withAccountRead(() => bridge.loadAllReposMeta()), change);
  assert.equal(bridge.cache.size, 0);
  setIdentity(A);
  await assert.rejects(bridge.withAccountRead(() => bridge.loadAllReposMeta()), change);
});
test('account change while ordinary fetch is in flight drops result and cannot repopulate cache', async () => {
  const { bridge, setIdentity, setResult } = fixture();
  let release, began;
  const waiting = new Promise((resolve) => { release = resolve; });
  const start = new Promise((resolve) => { began = resolve; });
  setResult(async () => { began(); await waiting; return [repo(A)]; });
  const old = bridge.withAccountRead(() => bridge.loadAllReposMeta());
  const rejection = assert.rejects(old, change);
  await start;
  setIdentity(B);
  await assert.rejects(bridge.withAccountRead(() => bridge.loadAllReposMeta()), change);
  release(); await rejection;
  assert.equal(bridge.cache.size, 0);
});
test('a returned owned-repo row with another stable owner ID is never rendered', async () => {
  const { bridge, setResult } = fixture();
  setResult(() => [repo(B, 801)]);
  await assert.rejects(bridge.withAccountRead(() => bridge.loadAllReposMeta()), change);
  assert.equal(bridge.cache.size, 0);
});
test('dashboard account-stop result suppresses every concurrent successful payload', async () => {
  const ok = json => ({ ok: true, status: 200, json });
  const out = await loadDashboardData(async (route) => route.startsWith('/api/inbox')
    ? { ok: false, status: 409, json: { code: 'GH_ACCOUNT_CHANGED' } }
    : route.startsWith('/api/repos') ? ok({ count: 1, items: [{ id: '701', name: 'sample', url: 'https://example.invalid/sample', isPrivate: false }] })
      : ok({}), false, { publicDiagnostics: true });
  assert.equal(out.connectionNotice.code, 'GH_ACCOUNT_CHANGED');
  assert.equal(out.state, 'failed');
  assert.equal(out.repos, null);
});
test('the same outstanding read rechecks identity before returning, even without another request', async () => {
  const { bridge, setIdentity, setResult } = fixture();
  let release, began;
  const waiting = new Promise((resolve) => { release = resolve; });
  const start = new Promise((resolve) => { began = resolve; });
  setResult(async () => { began(); await waiting; return [repo(A)]; });
  const old = bridge.withAccountRead(() => bridge.loadAllReposMeta());
  const rejection = assert.rejects(old, change);
  await start; setIdentity(B); release(); await rejection;
  assert.equal(bridge.cache.size, 0);
});
test('unverified ownership is refused without asserting an account switch, and retry can recover', async () => {
  const { bridge, setResult } = fixture();
  setResult(() => [{ ...repo(A), owner: undefined }]);
  await assert.rejects(bridge.withAccountRead(() => bridge.loadAllReposMeta()), { code: 'GH_UNAVAILABLE' });
  setResult(() => [repo(A)]);
  assert.equal((await bridge.withAccountRead(() => bridge.loadAllReposMeta())).data.items[0].id, '701');
});
test('an unattended refresh notifies its host only once when it discovers a changed account', async () => {
  let identity = A, notices = 0;
  const bridge = createBridge({ initialOwner: '', onAccountStopped: () => { notices++; },
    runGhRaw: async () => JSON.stringify(identity), runGhJson: async () => [repo(A)] });
  await bridge.withAccountRead(() => bridge.loadAllReposMeta());
  identity = B;
  const checks = await Promise.allSettled([bridge.withAccountRead(() => bridge.refreshAll()), bridge.withAccountRead(() => bridge.refreshAll())]);
  assert.ok(checks.every((result) => result.status === 'rejected' && result.reason.code === 'GH_ACCOUNT_CHANGED'));
  assert.equal(bridge.cache.size, 0);
  assert.equal(notices, 1);
});

test('old-note matching re-reads the personal scope without trusting or replacing dashboard cache', async () => {
  const { bridge, setResult } = fixture();
  assert.equal((await bridge.withAccountRead(() => bridge.loadAllReposMeta())).data.items[0].id, '701');
  setResult(() => [repo(A, 702)]);
  const fresh = await bridge.withAccountRead(() => bridge.loadAllReposMeta({ freshOnly: true }));
  assert.equal(fresh.data.items[0].id, '702');
  assert.equal((await bridge.withAccountRead(() => bridge.loadAllReposMeta())).data.items[0].id, '701');
  setResult(() => { throw new Error('Synthetic personal repositories unavailable'); });
  await assert.rejects(bridge.withAccountRead(() => bridge.loadAllReposMeta({ freshOnly: true })), /Synthetic personal/);
});
