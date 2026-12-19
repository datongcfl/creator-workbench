import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { once } from 'node:events';
import { createBridge, startBridgeServer } from '../../../glance-github/github-bridge.mjs';
import { assertInboxRevision, decodeBridgeResponse, loadDashboardData } from '../../dashboard-data.js';
import { scanLocalRepository } from '../../repo-local-scanner.js';

const ok = (json) => ({ ok: true, status: 200, json });
const missing = { ok: false, status: 502, json: { error: 'synthetic offline' } };
const date = '2026-12-18T00:00:00Z';
const repo = (id, name, isPrivate = false) => ({ id, name, url: 'https://github.com/synthetic/' + name,
  description: 'fixture', updatedAt: date, updatedText: '刚刚', isPrivate });
const row = (kind, number) => ({ id: `${kind}:current#${number}`, repo: 'current', kind, number,
  title: 'fixture', url: `https://github.com/synthetic/current/${kind}/${number}`, updatedAt: date });
const inbox = { totalCount: 99, prCount: 1, issueCount: 1, returnedCount: 2,
  prTotalCount: 55, issueTotalCount: 44, truncated: true, items: [row('pr', 3), row('issue', 5)], fetchedAt: date };
const repositoryResponse = { count: 2, items: [repo('31', 'current'), repo('32', 'private', true)], fetchedAt: date };
const snapshotInput = {
  '/api/summary': ok({ owner: 'synthetic', totalRepos: 80, publicCount: 79, privateCount: 1, recentStarsCount: 18, latestUpdate: '旧' }),
  '/api/repos': ok(repositoryResponse),
  '/api/stars': ok({ count: 0, items: [] }),
  '/api/activity': ok({ featured: [repo('111', 'outdated')], events: [] }),
  '/api/inbox': ok(inbox),
};
const read = (overrides = {}) => async route => ({ ...snapshotInput, ...overrides })[route.split('?')[0]];

test('one validated dashboard snapshot derives repository, highlight, and patrol data from the same repo and inbox rows', async () => {
  const out = await loadDashboardData(read());
  assert.equal(out.summary.totalRepos, out.repos.items.length);
  assert.deepEqual([out.summary.publicCount, out.summary.privateCount, out.summary.recentStarsCount], [1, 1, 0]);
  assert.deepEqual(out.activity.featured.map(item => item.id), out.repos.items.map(item => item.id));
  assert.equal(out.patrol.totalRepos, out.repos.items.length);
  assert.equal(out.patrol.openPrs + out.patrol.openIssues, out.inbox.items.length);
  assert.equal(out.patrol.sourceTruncated, true);
  assert.equal(out.patrol.returnedFindingsCount, out.patrol.findings.length);
});

test('dashboard never lifts an unrelated successful summary into failed repo counts, or makes a failed input an empty patrol', async () => {
  const unavailable = await loadDashboardData(read({ '/api/repos': missing }));
  assert.equal(unavailable.summary.owner, 'synthetic');
  assert.equal(unavailable.summary.totalRepos, null);
  assert.equal(unavailable.summary.publicCount, null);
  assert.equal(unavailable.summary.privateCount, null);
  assert.deepEqual(unavailable.activity.featured, []);
  assert.equal(unavailable.patrol, null);
  assert.ok(unavailable.patrolError);
  const absentInbox = await loadDashboardData(read({ '/api/inbox': missing }));
  assert.equal(absentInbox.patrol, null);
  assert.ok(absentInbox.patrolError);
  const honestEmpty = await loadDashboardData(read({
    '/api/repos': ok({ count: 0, items: [], fetchedAt: date }),
    '/api/inbox': ok({ totalCount: 0, returnedCount: 0, prCount: 0, issueCount: 0, items: [], fetchedAt: date }),
  }));
  assert.equal(honestEmpty.patrol.totalRepos, 0);
  assert.deepEqual(honestEmpty.patrol.findings, []);
});

test('Git status failure is unknown even when Git log is readable; known clean status remains zero', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-pr03-git-'));
  try {
    const failure = await scanLocalRepository(dir, {
      gitRunner: async ([subcommand]) => {
        if (subcommand === 'status') throw new Error('synthetic status timeout');
        return 'abcd fixture\n';
      },
    });
    assert.equal(failure.git.available, false);
    assert.equal(failure.git.dirtyCount, null);
    assert.equal(failure.git.historyAvailable, true);
    assert.deepEqual(failure.git.commits, ['abcd fixture']);
    assert.match(failure.git.error, /status timeout/);
    const clean = await scanLocalRepository(dir, {
      gitRunner: async ([subcommand]) => {
        if (subcommand === 'log') throw new Error('synthetic history unavailable');
        return '';
      },
    });
    assert.equal(clean.git.available, true);
    assert.equal(clean.git.dirtyCount, 0);
    assert.equal(clean.git.historyAvailable, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a real bridge dashboard sync reads one owned-repo batch and keeps healthy activity if repo retrieval entirely fails', async t => {
  const token = 'synthetic-pr03-test-session';
  let repoReads = 0;
  let activityReads = 0;
  let failRepositories = true;
  const bridge = createBridge({
    initialOwner: 'synthetic', sessionToken: token,
    runGhRaw: async () => JSON.stringify({ id: 101, login: 'synthetic' }),
    runGhJson: async ([, route]) => {
      if (route.startsWith('user/repos?')) {
        repoReads++;
        if (failRepositories) throw new Error('isolated repo outage');
        return [{ id: 31, owner: { id: 101 }, name: 'current', private: false,
          html_url: 'https://github.com/synthetic/current', description: 'fixture', updated_at: date }];
      }
      if (route.startsWith('users/synthetic/events?')) {
        activityReads++;
        return [];
      }
      if (route.startsWith('search/issues?')) return { total_count: 0, items: [] };
      return [];
    },
  });
  const server = startBridgeServer(bridge, { host: '127.0.0.1', port: 0, sessionToken: token, autoWarmup: false });
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const http = async (route, _method, _body, { signal }) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      headers: { 'X-Workbench-Session-Token': token }, signal,
    });
    return decodeBridgeResponse(res, signal);
  };
  const failed = await loadDashboardData(http, true);
  assert.equal(repoReads, 1, 'summary, activity and patrol cannot independently reread the repo batch');
  assert.equal(activityReads, 1);
  assert.equal(failed.summary.owner, 'synthetic');
  assert.equal(failed.summary.totalRepos, null);
  assert.deepEqual(failed.activity.events, []);
  assert.equal(failed.repos, null);
  assert.equal(failed.patrol, null);
  failRepositories = false;
  const fresh = await loadDashboardData(http, true);
  assert.equal(repoReads, 2);
  assert.equal(activityReads, 2);
  assert.equal(fresh.summary.totalRepos, 1);
  assert.equal(fresh.activity.featured[0].name, 'current');
  assert.equal(fresh.patrol.totalRepos, 1);
});

test('inbox revision must match before preview or AI review and cannot be assumed when timestamp is unavailable', () => {
  const expected = { title: 'one', updatedAt: '2026-12-18T00:00:00Z', headRefOid: 'a'.repeat(40) };
  assert.doesNotThrow(() => assertInboxRevision(expected, { ...expected, updatedAt: '2026-12-18T00:00:00.000+00:00' }));
  assert.doesNotThrow(() => assertInboxRevision({ title: expected.title, updatedAt: expected.updatedAt }, expected));
  for (const changed of [
    { ...expected, title: 'different title' },
    { ...expected, updatedAt: '2026-12-18T00:00:01Z' },
    { ...expected, headRefOid: 'b'.repeat(40) },
    { ...expected, headRefOid: undefined },
    { ...expected, updatedAt: '' },
    { ...expected, updatedAt: 'unknown' },
  ]) {
    assert.throws(() => assertInboxRevision(expected, changed), /请刷新审片队列/);
  }
  assert.throws(() => assertInboxRevision(null, expected), /请刷新审片队列/);
  assert.throws(() => assertInboxRevision({ ...expected, updatedAt: '' }, { ...expected, updatedAt: '' }), /请刷新审片队列/);
});
