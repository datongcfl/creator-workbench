import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readAccountRepoMeta, saveAccountRepoMeta } from '../../account-repo-meta.js';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-meta-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('same repository separates account notes; different repository IDs stay separate', (t) => {
  const dir = fixture(t);
  saveAccountRepoMeta(dir, '11', 'repo:102', { note: 'account 11, shared name' });
  saveAccountRepoMeta(dir, 11, 'repo:103', { note: 'account 11, another shared name' });
  saveAccountRepoMeta(dir, '12', 'repo:102', { note: 'account 12, shared name' });
  assert.deepEqual(readAccountRepoMeta(dir, '11'), {
    'repo:102': { note: 'account 11, shared name' },
    'repo:103': { note: 'account 11, another shared name' },
  });
  assert.deepEqual(readAccountRepoMeta(dir, 12), { 'repo:102': { note: 'account 12, shared name' } });
  const prior = fs.readFileSync(path.join(dir, 'repo-meta-accounts', '12.json'));
  saveAccountRepoMeta(dir, 12, 'repo:102', { note: 'revised' });
  assert.deepEqual(fs.readFileSync(path.join(dir, 'repo-meta-accounts', '12.json.bak')), prior);
});
test('anonymous notes remain unadopted and byte-for-byte unchanged', (t) => {
  const dir = fixture(t);
  const legacy = path.join(dir, 'repo-meta.json');
  const bytes = Buffer.from('{ "repo:shared-name": { "note": "old" } }\r\n');
  fs.writeFileSync(legacy, bytes);
  assert.deepEqual(readAccountRepoMeta(dir, '11'), {});
  saveAccountRepoMeta(dir, '11', 'repo:102', { status: 'maintaining' });
  assert.deepEqual(fs.readFileSync(legacy), bytes);
  assert.equal(fs.existsSync(legacy + '.bak'), false);
});
test('invalid or absent account and noncanonical repository keys fail before storage', (t) => {
  const dir = fixture(t);
  for (const account of [undefined, null, '01', '', 0, -2, ' 12', '12.5', Number.MAX_SAFE_INTEGER + 1, 'other']) {
    assert.throws(() => readAccountRepoMeta(dir, account), /账号/);
    assert.throws(() => saveAccountRepoMeta(dir, account, 'repo:123', { note: 'x' }), /账号/);
  }
  for (const key of ['repo:short-name', 'repo:01', 'repo:0', 'other:123']) {
    assert.throws(() => saveAccountRepoMeta(dir, 11, key, { note: 'x' }), /仓库/);
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});
test('damaged namespaced notes fail closed on read and save without replacement', (t) => {
  const dir = fixture(t), accountDir = path.join(dir, 'repo-meta-accounts');
  fs.mkdirSync(accountDir);
  const file = path.join(accountDir, '11.json');
  const bytes = Buffer.from('{ "repo:shared-name": { "note": "not an ID" } }');
  fs.writeFileSync(file, bytes);
  assert.throws(() => readAccountRepoMeta(dir, 11), /文件结构无效/);
  assert.throws(() => saveAccountRepoMeta(dir, 11, 'repo:1', { note: 'x' }), /文件结构无效/);
  assert.deepEqual(fs.readFileSync(file), bytes);
});

test('partial note and pin patches merge in either order and preserve unknown stored fields', (t) => {
  const dir = fixture(t);
  const accountDir = path.join(dir, 'repo-meta-accounts');
  fs.mkdirSync(accountDir);
  fs.writeFileSync(path.join(accountDir, '11.json'), JSON.stringify({ 'repo:102': { note: 'old', localPath: 'synthetic', status: 'maintaining', legacyExtra: { old: true } } }));
  const result = saveAccountRepoMeta(dir, 11, 'repo:102', { pinned: true });
  assert.deepEqual(result['repo:102'], { note: 'old', localPath: 'synthetic', status: 'maintaining', legacyExtra: { old: true }, pinned: true });
  saveAccountRepoMeta(dir, 11, 'repo:102', { note: 'new' });
  saveAccountRepoMeta(dir, 11, 'repo:103', { note: 'new' });
  saveAccountRepoMeta(dir, 11, 'repo:103', { pinned: true });
  assert.equal(readAccountRepoMeta(dir, 11)['repo:102'].pinned, true);
  assert.deepEqual(readAccountRepoMeta(dir, 11)['repo:103'], { note: 'new', pinned: true });
});

test('explicit field clears preserve other fields; invalid patches leave file and backup unchanged', (t) => {
  const dir = fixture(t);
  saveAccountRepoMeta(dir, 11, 'repo:102', { note: 'x', localPath: 'synthetic', status: 'maintaining', pinned: true });
  saveAccountRepoMeta(dir, 11, 'repo:102', { note: '', status: null, pinned: false });
  assert.deepEqual(readAccountRepoMeta(dir, 11)['repo:102'], { localPath: 'synthetic' });
  const file = path.join(dir, 'repo-meta-accounts', '11.json');
  const original = fs.readFileSync(file), backup = fs.readFileSync(file + '.bak');
  for (const patch of [undefined, null, [], { extra: 'x' }, { note: 0 }, { pinned: 'false' }, { status: 1 }]) {
    assert.throws(() => saveAccountRepoMeta(dir, 11, 'repo:102', patch));
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(fs.readFileSync(file + '.bak'), backup);
  }
});

test('explicit recovery atomically adds selected rows, never replaces existing rows or their backups', async (t) => {
  const { commitLegacyRepoMeta } = await import('../../account-repo-meta.js');
  const dir = fixture(t);
  saveAccountRepoMeta(dir, '11', 'repo:102', { note: 'new and independent' });
  const file = path.join(dir, 'repo-meta-accounts', '11.json');
  fs.writeFileSync(file + '.bak', 'previous backup bytes');
  const before = fs.readFileSync(file);
  assert.throws(() => commitLegacyRepoMeta(dir, '11', [
    { repoKey: 'repo:202', fields: { note: 'first selected row' } },
    { repoKey: 'repo:102', fields: { note: 'must not replace' } },
  ]), /已有|冲突/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(fs.readdirSync(path.dirname(file)).length, 2);
  assert.deepEqual(commitLegacyRepoMeta(dir, '11', [{ repoKey: 'repo:202', fields: { note: 'confirmed', pinned: true } }]), {
    'repo:102': { note: 'new and independent' }, 'repo:202': { note: 'confirmed', pinned: true },
  });
  assert.equal(fs.readFileSync(file + '.bak', 'utf8'), 'previous backup bytes');
  const backup = fs.readdirSync(path.dirname(file)).find(name => /^11\.json\.recovery-.+\.bak$/.test(name));
  assert.deepEqual(fs.readFileSync(path.join(path.dirname(file), backup)), before);
});
