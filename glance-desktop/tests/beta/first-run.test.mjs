import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createBridge } from '../../../glance-github/github-bridge.mjs';
const require = createRequire(import.meta.url);
const { loadDashboardData } = require('../../dashboard-data.js');
const { startupError } = require('../../bridge-startup.js');
const { classifyGhFailure, publicBridgeFailure } = require('../../first-run-status.js');
const { firstSyncState } = await import('../../renderer/src/first-sync-state.mjs');
const failedCommand = (fields = {}) => Object.assign(new Error('raw outside error: DO_NOT_SHOW'), fields);
test('missing Node has an actionable safe startup error while port collision keeps its own action', () => {
  assert.match(startupError('ENOENT').message, /未找到 Node\.js 24/);
  assert.match(startupError('EADDRINUSE').message, /端口 4782 已被占用/);
  assert.doesNotMatch(startupError('DO_NOT_SHOW').message, /DO_NOT_SHOW/);
});
test('only positive gh login evidence produces a login prompt; generic 403 does not', () => {
  const missing = classifyGhFailure(failedCommand({ code: 'ENOENT' }));
  const login = classifyGhFailure(failedCommand({ stderr: 'To get started with GitHub CLI, please run: gh auth login\nDO_NOT_SHOW' }));
  const forbidden = classifyGhFailure(failedCommand({ stderr: 'gh: HTTP 403\nDO_NOT_SHOW' }));
  const invalid = classifyGhFailure(failedCommand({ stderr: 'gh: HTTP 401\nDO_NOT_SHOW' }));
  assert.equal(publicBridgeFailure(missing).code, 'GH_NOT_INSTALLED');
  assert.equal(publicBridgeFailure(login).code, 'GH_NOT_LOGGED_IN');
  assert.equal(publicBridgeFailure(forbidden).code, 'GH_UNAVAILABLE');
  assert.equal(publicBridgeFailure(invalid).code, 'GH_AUTH_REJECTED');
  for (const err of [missing, login, forbidden, invalid, failedCommand()]) {
    assert.doesNotMatch(JSON.stringify(publicBridgeFailure(err)), /DO_NOT_SHOW|raw outside error/);
  }
});
test('first read login failure is recoverable and is not cached as a real zero', async () => {
  let online = false, identityCalls = 0;
  const bridge = createBridge({ initialOwner: '', runGhRaw: async (args) => {
    if (args[1] === 'user') {
      identityCalls++;
      if (!online) throw failedCommand({ stderr: 'To get started with GitHub CLI, please run: gh auth login' });
      return JSON.stringify({ id: 101, login: 'synthetic' });
    }
    return '[]';
  } });
  const blocked = await Promise.allSettled([bridge.loadAllReposMeta(), bridge.loadAllReposMeta()]);
  assert.equal(identityCalls, 1);
  assert.ok(blocked.every((x) => x.status === 'rejected' && publicBridgeFailure(x.reason).code === 'GH_NOT_LOGGED_IN'));
  online = true;
  assert.deepEqual((await bridge.loadAllReposMeta()).data.items, []);
});
test('first sync keeps failed, stale, partial, and truly empty distinct', async () => {
  const response = (json) => ({ ok: true, status: 200, json });
  const body = { code: 'GH_NOT_LOGGED_IN', error: 'DO_NOT_SHOW' };
  const failed = await loadDashboardData(async () => ({ ok: false, status: 503, json: body }), false, { publicDiagnostics: true });
  assert.equal(failed.state, 'failed');
  assert.equal(failed.connectionNotice.code, 'GH_NOT_LOGGED_IN');
  assert.match(failed.connectionNotice.message, /网页.*CLI/);
  assert.doesNotMatch(JSON.stringify(failed), /DO_NOT_SHOW/);
  assert.equal(firstSyncState('failed', null), 'unavailable');
  assert.equal(firstSyncState('loading', null), 'loading');
  assert.equal(firstSyncState('loading', 0), 'loading');
  assert.equal(firstSyncState('complete', 0), 'empty');
  assert.equal(firstSyncState('complete', 2), 'ready');
  assert.equal(firstSyncState('stale', 2), 'stale');
  assert.equal(firstSyncState('partial', 0), 'partial');
  const partial = await loadDashboardData(async (route) => route.startsWith('/api/repos')
    ? response({ count: 0, items: [] }) : { ok: false, status: 503, json: body }, false, { publicDiagnostics: true });
  assert.equal(partial.state, 'partial');
  assert.deepEqual(partial.repos.items, []);
});

test('public cached and partial payloads never echo outside diagnostic text', async () => {
  const out = await loadDashboardData(async (route) => route.startsWith('/api/repos')
    ? { ok: true, status: 200, json: { count: 0, items: [], stale: true, staleError: 'DO_NOT_SHOW', partial: true, partialError: 'DO_NOT_SHOW' } }
    : { ok: false, status: 503, json: { error: 'DO_NOT_SHOW' } }, false, { publicDiagnostics: true });
  assert.equal(out.state, 'stale');
  assert.doesNotMatch(JSON.stringify(out), /DO_NOT_SHOW/);
  assert.match(out.dataError, /仓库.*历史缓存/);
});
