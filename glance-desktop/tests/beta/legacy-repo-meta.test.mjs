import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readLegacyRepoMeta, previewLegacyRepoMeta, planLegacyRepoMeta } from '../../legacy-repo-meta-recovery.js';
const fixture = () => ({ accountId: 11, legacy: { 'repo:hello': { note: 'old', status: 'active' }, 'star:other/hello': { note: 'unowned' }, 'repo:nowhere': { note: 'orphan' }, 'repo:bad': { note: 5 } }, repos: [{ id: '31', name: 'Hello' }, { id: '32', name: 'bad' }], current: {} });
const claim = { legacyKey: 'repo:hello', repoKey: 'repo:31' };
test('only explicit confirmation proposes a unique matching personal repository', () => {
  const f = fixture();
  const preview = previewLegacyRepoMeta(f);
  assert.deepEqual(preview.candidates.map(({legacyKey, repoKey}) => ({legacyKey, repoKey})), [claim]);
  assert.equal(preview.skipped.length, 3);
  assert.throws(() => planLegacyRepoMeta({ ...f, revision: preview.revision, claims: [] }));
  assert.deepEqual(planLegacyRepoMeta({ ...f, revision: preview.revision, claims: [claim] }), [{ repoKey: 'repo:31', fields: { note: 'old', status: 'active' } }]);
});
test('changed accounts, matches, source notes, conflicts and claims are refused', () => {
  const f = fixture();
  const { revision } = previewLegacyRepoMeta(f);
  const original = { ...f, revision, claims: [claim] };
  for (const update of [
    { accountId: 12 }, { repos: [{ id: '45', name: 'Hello' }] },
    { legacy: { ...f.legacy, 'repo:hello': { note: 'changed' } } },
    { current: { 'repo:31': { pinned: false } } },
    { claims: [claim, claim] }, { claims: [{ ...claim, repoKey: 'repo:99' }] },
  ]) assert.throws(() => planLegacyRepoMeta({ ...original, ...update }));
});
test('ambiguous old or new casing and existing records never become candidates', () => {
  const f = fixture();
  for (const update of [
    { legacy: { ...f.legacy, 'repo:HELLO': { note: 'another' } } },
    { current: { 'repo:31': { note: 'keep' } } },
  ]) assert.deepEqual(previewLegacyRepoMeta({ ...f, ...update }).candidates, []);
});
test('source read and plan leave legacy bytes untouched', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-preview-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'repo-meta.json');
  const bytes = Buffer.from('{ "repo:hello": { "note": "old", "localPath": "synthetic", "pinned": true } }\r\n');
  fs.writeFileSync(file, bytes);
  const f = { ...fixture(), legacy: readLegacyRepoMeta(dir) };
  const { revision } = previewLegacyRepoMeta(f);
  assert.deepEqual(planLegacyRepoMeta({ ...f, revision, claims: [claim] })[0].fields, { note: 'old', localPath: 'synthetic', pinned: true });
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.deepEqual(fs.readdirSync(dir), ['repo-meta.json']);
});

test('a damaged legacy source is never imported and its original backup stays intact', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-damaged-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'repo-meta.json');
  const bytes = Buffer.from('{ invalid synthetic note');
  const backup = Buffer.from('{ "repo:hello": { "note": "backup" } }\r\n');
  fs.writeFileSync(file, bytes);
  fs.writeFileSync(file + '.bak', backup);
  assert.throws(() => readLegacyRepoMeta(dir), err => err.code === 'CONFIG_READ_FAILED' && /repo-meta\.json\.bak/.test(err.message));
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.deepEqual(fs.readFileSync(file + '.bak'), backup);
});

test('a full personal list with any duplicate ID or folded name is untrusted, even off the selected row', () => {
  const legacy = { 'repo:hello': { note: 'old' } };
  const repos = [{ id: '11', name: 'hello' }, { id: '12', name: 'other' }, { id: '13', name: 'another' }];
  const f = { accountId: 101, legacy, repos, current: {} };
  const preview = previewLegacyRepoMeta(f);
  const claims = [{ legacyKey: 'repo:hello', repoKey: 'repo:11' }];
  const intended = [{ repoKey: 'repo:11', fields: { note: 'old' } }];
  assert.deepEqual(planLegacyRepoMeta({ ...f, revision: preview.revision, claims }), intended);
  for (const duplicate of [{ id: '12', name: 'not-the-selected-repo' }, { id: '15', name: 'OtHeR' }]) {
    // Simulate adjacent pages repeating an unrelated row with no truncation signal.
    const untrusted = { ...f, repos: [repos[0], repos[1], duplicate, repos[2]] };
    assert.throws(() => previewLegacyRepoMeta(untrusted), /清单不稳定.*重试/);
    assert.throws(() => planLegacyRepoMeta({ ...untrusted, revision: preview.revision, claims }), /清单不稳定.*重试/);
  }
});
