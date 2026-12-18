import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const stateFile = dir => join(dir, 'fixture-state');
export const legacyNoteFile = dir => join(dir, 'repo-meta.json');
export const legacyNoteMarker = 'SYNTHETIC_OLD_ANONYMOUS_NOTE';
export const alphaRepo = 'alpha-only-repo';
export const betaRepo = 'beta-only-repo';
export const starOnlyRepo = 'synthetic/star-only-repo';
export const smokeMetaKey = 'repo:3017';
export const scopedMetaDir = dir => join(dir, 'repo-meta-accounts');
export const scopedMetaFile = dir => join(scopedMetaDir(dir), '101.json');
export const damagedScopedMeta = '{ ordinary damaged repository metadata';
export const scopedMetaRow = { note: 'synthetic preserved scoped note', localPath: '/synthetic/not-opened', status: 'maintaining' };

export const legacyNoteContents = JSON.stringify({ [`repo:${alphaRepo}`]: { note: legacyNoteMarker, pinned: true } });
export const damagedModelFile = dir => join(dir, 'ai-models.json');
export const damagedModelMarker = 'DEMO7';
export const damagedModelContents = `{"apiKey": ${damagedModelMarker}}`;

export function createFakeGh(dir) {
  return async args => {
    if (args.length === 1 && args[0] === '--version') return 'gh version 2.99.0 (synthetic)';
    const state = readFileSync(stateFile(dir), 'utf8').trim();
    if (state === 'not-logged-in') throw Object.assign(new Error('Synthetic CLI error'), { stderr: 'To get started with GitHub CLI, please run: gh auth login' });
    if (!['empty', 'star-only', 'populated', 'switched'].includes(state)) {
      throw new Error('Synthetic GitHub offline');
    }
    const [subcommand, endpoint] = args;
    if (subcommand === 'auth' && endpoint === 'status') return 'Logged in to github.com as synthetic-beta';
    if (subcommand === 'api') {
      const identity = state === 'switched' ? { id: 202, login: 'synthetic-second' } : { id: 101, login: 'synthetic-beta' };
      if (endpoint === 'user') {
        if (state === 'star-only') await sleep(250);
        return JSON.stringify(identity);
      }
      if (endpoint?.startsWith('user/repos?')) {
        if (state === 'empty') return '[]';
        if (state === 'star-only') throw new Error('Synthetic repository source unavailable');
        const name = state === 'switched' ? betaRepo : alphaRepo;
        return JSON.stringify([{ id: identity.id * 10, owner: { id: identity.id }, name, description: 'Synthetic repo',
          private: true, html_url: `https://github.com/${identity.login}/${name}`, updated_at: '2026-01-01T00:00:00Z' }]);
      }
      if (/^users\/(synthetic-beta|synthetic-second)\/(starred|events)\?/.test(endpoint)) {
        if (state === 'star-only' && endpoint.includes('/starred?')) return JSON.stringify([{ id: 3017, full_name: starOnlyRepo, html_url: `https://github.com/${starOnlyRepo}` }]);
        return '[]';
      }
      if (endpoint?.startsWith('search/issues?')) return JSON.stringify({ items: [], total_count: 0 });
    }
    if (subcommand === 'search' && endpoint === 'repos') return '[]';
    throw new Error('Command not provided by synthetic fixture');
  };
}
