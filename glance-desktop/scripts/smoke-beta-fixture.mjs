import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const stateFile = dir => join(dir, 'fixture-state');
export const identityGate = dir => join(dir, 'fixture-hold-identity');
export const identityHeld = dir => join(dir, 'fixture-held-identity');
export const legacyAuditFile = dir => join(dir, 'github-audit-log.jsonl');
export const legacyAuditContents = '{"action":"synthetic historical audit"}\r\n';
export const legacyNoteFile = dir => join(dir, 'repo-meta.json');
export const legacyNoteMarker = 'SYNTHETIC_OLD_ANONYMOUS_NOTE';
export const legacyNoteBackup = 'Synthetic legacy backup left byte-for-byte intact.\r\n';
export const unselectedLegacyMarker = 'SYNTHETIC_UNSELECTED_NOTE';
export const s05Repo = 's05-only-repo';
export const s05RepoKey = 'repo:1025';
export const secondaryRepo = 'alpha-second-repo';
export const alphaRepo = 'alpha-only-repo';
export const betaRepo = 'beta-only-repo';
export const starOnlyRepo = 'synthetic/star-only-repo';
export const syntheticPartName = 'synthetic-oss/dark-markdown-kit';
export const syntheticPart = {
  full_name: syntheticPartName,
  description: 'Synthetic dark markdown editor kit for smoke coverage',
  language: 'TypeScript',
  stargazers_count: 321,
  pushed_at: '2026-12-01T00:00:00Z',
  license: { key: 'mit', name: 'MIT License' },
  html_url: `https://github.com/${syntheticPartName}`,
  visibility: 'public',
  private: false,
};
export const smokeMetaKey = 'repo:3017';
export const scopedMetaDir = dir => join(dir, 'repo-meta-accounts');
export const scopedMetaFile = dir => join(scopedMetaDir(dir), '101.json');
export const damagedScopedMeta = '{ ordinary damaged repository metadata';
export const scopedMetaRow = { note: 'synthetic preserved scoped note', localPath: '/synthetic/not-opened', status: 'maintaining' };

export const legacyNoteContents = JSON.stringify({
  [`repo:${alphaRepo}`]: { note: legacyNoteMarker, localPath: '/synthetic/legacy-dir', status: 'active', pinned: true },
  [`repo:${secondaryRepo}`]: { note: unselectedLegacyMarker },
  'repo:no-personal-match': { note: 'Do not recover this anonymous row' },
  'star:synthetic/star-only-repo': { note: 'Old starred-project entry is not a personal repository' },
});
export const damagedModelFile = dir => join(dir, 'ai-models.json');
export const damagedModelMarker = 'DEMO7';
export const damagedModelContents = `{"apiKey": ${damagedModelMarker}}`;

export function createFakeGh(dir) {
  return async args => {
    if (args.length === 1 && args[0] === '--version') return 'gh version 2.99.0 (synthetic)';
    const state = readFileSync(stateFile(dir), 'utf8').trim();
    if (state === 'not-logged-in') throw Object.assign(new Error('Synthetic CLI error'), { stderr: 'To get started with GitHub CLI, please run: gh auth login' });
    if (!['empty', 'star-only', 'populated', 'recreated', 'duplicate-repo-id', 'duplicate-repo-name', 'slow-owned', 'lagging-repositories', 'switched', 'queue-one', 'queue-one-updated', 'queue-two', 'inbox-offline', 's05-toml', 'ui-audit', 'ui-activity-failure'].includes(state)) {
      throw new Error('Synthetic GitHub offline');
    }
    const queueState = ['queue-one', 'queue-one-updated', 'queue-two', 'ui-audit', 'ui-activity-failure'].includes(state);
    const revisedQueueItem = state === 'queue-one-updated';
    const inboxFixture = (number) => ({
      title: `synthetic queue item ${number}${revisedQueueItem ? ' updated' : ''}`,
      updatedAt: revisedQueueItem ? '2026-12-02T00:00:00Z' : '2026-12-01T00:00:00Z',
      headRefOid: (revisedQueueItem ? '987abcd' : '1234abc') + '0'.repeat(33),
    });
    const [subcommand, endpoint] = args;
    if (subcommand === 'auth' && endpoint === 'status') return 'Logged in to github.com as synthetic-beta';
    if (queueState && ['pr', 'issue'].includes(subcommand) && endpoint === 'view') {
      const number = Number(args[2]);
      return JSON.stringify({ number, state: 'OPEN', ...inboxFixture(number),
        body: `synthetic detail body #${number}`, comments: [], files: [], author: { login: 'synthetic-beta' } });
    }
    if (subcommand === 'api') {
      const identity = state === 'switched' ? { id: 202, login: 'synthetic-second' } : { id: 101, login: 'synthetic-beta' };
      if (endpoint === 'user') {
        if (existsSync(identityGate(dir))) {
          writeFileSync(identityHeld(dir), 'holding a synthetic identity read');
          const deadline = Date.now() + 4000;
          while (existsSync(identityGate(dir)) && Date.now() < deadline) await sleep(25);
        }
        if (state === 'star-only') await sleep(250);
        return JSON.stringify(identity);
      }
      if (endpoint?.startsWith('user/repos?')) {
        if (state === 'empty') return '[]';
        if (state === 'star-only') throw new Error('Synthetic repository source unavailable');
        if (state === 'lagging-repositories') {
          await sleep(650);
          throw new Error('Synthetic delayed repository source failure');
        }
        const name = state === 'switched' ? betaRepo : alphaRepo;
        if (state === 'slow-owned') await sleep(1500);
        const row = (id, name) => ({ id, owner: { id: identity.id }, name, description: (name === alphaRepo || name === secondaryRepo) ? '暂无简介' : 'Synthetic repo',
          private: true, html_url: `https://github.com/${identity.login}/${name}`, updated_at: '2026-01-01T00:00:00Z' });
        return JSON.stringify([row(identity.id * 10 + (state === 'recreated' ? 2 : 0), name),
          ...(state === 'switched' ? [] : [row(1011, secondaryRepo)]),
          ...(state === 's05-toml' ? [row(Number(s05RepoKey.slice(5)), s05Repo)] : []),
          ...(state === 'duplicate-repo-id' ? [row(1011, 'different-name-same-id')] : []),
          ...(state === 'duplicate-repo-name' ? [row(1012, secondaryRepo.toUpperCase())] : [])]);
      }
      if (/^users\/(synthetic-beta|synthetic-second)\/(starred|events)\?/.test(endpoint)) {
        if (state === 'ui-activity-failure' && endpoint.includes('/events?')) {
          await sleep(650);
          throw new Error('Synthetic activity source unavailable');
        }
        if (state === 'star-only' && endpoint.includes('/starred?')) return JSON.stringify([{ id: 3017, full_name: starOnlyRepo, html_url: `https://github.com/${starOnlyRepo}` }]);
        return '[]';
      }
      if (queueState && endpoint?.endsWith('/readme')) return '{}';
      if (endpoint?.startsWith('search/issues?')) {
        if (state === 'inbox-offline') throw new Error('Synthetic inbox source unavailable');
        const query = new URLSearchParams(endpoint.slice(endpoint.indexOf('?') + 1)).get('q') || '';
        const kind = query.includes('is:pr') ? 'pr' : 'issue';
        const numbers = (state === 'queue-one' || revisedQueueItem) && kind === 'pr' ? [21] : ['queue-two', 'ui-audit', 'ui-activity-failure'].includes(state) ? (kind === 'pr' ? [31] : [32]) : [];
        const repoUrl = `https://github.com/${identity.login}/${alphaRepo}`;
        return JSON.stringify({ total_count: numbers.length, items: numbers.map(number => ({
          number, title: inboxFixture(number).title, updated_at: inboxFixture(number).updatedAt,
          repository_url: `https://api.github.com/repos/${identity.login}/${alphaRepo}`,
          html_url: `${repoUrl}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`,
        })) });
      }
      if (endpoint?.startsWith('search/repositories?')) {
        return JSON.stringify({ items: ['populated', 'ui-audit'].includes(state) ? [syntheticPart] : [] });
      }
    }
    throw new Error('Command not provided by synthetic fixture');
  };
}
