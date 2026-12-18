import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridge } from '../../../glance-github/github-bridge.mjs';
test('successful repository summary survives an independent stars failure', async () => {
  const bridge = createBridge({ initialOwner: 'sample', runGhJson: async (args) => {
    if (args.join(' ').includes('/starred')) throw new Error('stars unavailable');
    return [{ name: 'sample', private: false, updated_at: '2026-01-01T00:00:00Z' }];
  } });
  const result = await bridge.loadSummary();
  assert.equal(result.totalRepos, 1);
  assert.equal(result.recentStarsCount, null);
  assert.equal(result.partial, true);
});
function fixture() {
  let now = Date.parse('2026-01-01T00:00:00Z'), offline = false;
  return { bridge: createBridge({ initialOwner: 'sample', now: () => now, cacheTtlMs: 10, runGhJson: async (args) => {
    if (offline && !args.join(' ').includes('/events')) throw new Error('ordinary repo network failure');
    return [];
  } }), offline: (next) => { offline = next; }, advance: () => { now += 100; } };
}
test('failed refresh keeps cache stale even on a follow-up read within TTL', async () => {
  const { bridge, offline } = fixture();
  const a = await bridge.loadAllReposMeta();
  offline(true);
  assert.equal((await bridge.loadAllReposMeta({ forceRefresh: true })).stale, true);
  const b = await bridge.loadAllReposMeta();
  assert.equal(b.stale, true);
  assert.equal(b.fetchedAt, a.fetchedAt);
});
test('activity cannot relabel stale repository data as fresh', async () => {
  const { bridge, offline, advance } = fixture();
  const a = await bridge.loadActivityMeta(); advance(); offline(true);
  const b = await bridge.loadActivityMeta({ forceRefresh: true });
  assert.equal(b.stale, true);
  assert.equal(b.fetchedAt, a.fetchedAt);
});
test('a subsequent successful refresh clears stale mark', async () => {
  const { bridge, offline } = fixture(); await bridge.loadAllReposMeta(); offline(true);
  assert.equal((await bridge.loadAllReposMeta({ forceRefresh: true })).stale, true);
  offline(false);
  assert.equal((await bridge.loadAllReposMeta({ forceRefresh: true })).stale, false);
  assert.equal((await bridge.loadAllReposMeta()).stale, false);
});
test('bad upstream collection is not a successful zero', async () => {
  const bridge = createBridge({ initialOwner: 'sample', runGhJson: async () => ({}) });
  await assert.rejects(bridge.loadAllReposMeta(), /仓库列表格式错误/);
  await assert.rejects(bridge.loadInbox(), /收件箱列表或数量格式错误/);
  await assert.rejects(bridge.loadStarsMeta(), /星标列表格式错误/);
});
