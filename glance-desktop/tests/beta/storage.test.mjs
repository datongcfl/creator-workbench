import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson, writeJson } from '../../guarded-json.js';
import { AgentEngine } from '../../agent-engine.js';
import { validRepoMeta, storeRepoMeta } from '../../storage-schema.js';
import { withUserPrefs } from '../../local-preferences.js';
function scratch(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-beta-unit-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }
for (const content of ['{ ordinary truncated JSON', '[]', '{"sample":5}']) {
  test('invalid note remains intact: ' + content, (t) => {
    const file = path.join(scratch(t), 'repo-meta.json'); fs.writeFileSync(file, content);
    assert.throws(() => readJson(file, {}, validRepoMeta), /原文件未改动/);
    assert.throws(() => writeJson(file, {}, validRepoMeta), /\.bak/);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
    assert.equal(fs.existsSync(file + '.bak'), false);
  });
}
for (const content of ['{ damaged JSON', '{"providers":"wrong"}', 'null']) {
  test('invalid model settings survive update and provider delete: ' + content, (t) => {
    const dir = scratch(t), file = path.join(dir, 'ai-models.json'); fs.writeFileSync(file, content);
    const engine = new AgentEngine(dir);
    assert.match(engine.getPublicModelConfig().readError, /读取失败/);
    assert.throws(() => engine.updateAgentSettings({ dailyLimit: 20 }), /原文件未改动/);
    assert.throws(() => engine.deleteModelProvider('sample'), /原文件未改动/);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  });
}
test('valid old note retains extra fields and produces backup', (t) => {
  const file = path.join(scratch(t), 'repo-meta.json');
  const before = JSON.stringify({ sample: { note: 'old', pinned: true, extra: 'keep' } });
  fs.writeFileSync(file, before);
  const map = readJson(file, {}, validRepoMeta); map.sample.note = 'new'; writeJson(file, map, validRepoMeta);
  assert.equal(fs.readFileSync(file + '.bak', 'utf8'), before);
  assert.equal(readJson(file, {}, validRepoMeta).sample.extra, 'keep');
  assert.equal(fs.readdirSync(path.dirname(file)).some((n) => n.endsWith('.tmp')), false);
});
test('updating legacy plaintext model settings fails closed without copying credentials', (t) => {
  const dir = scratch(t), file = path.join(dir, 'ai-models.json');
  const before = { activeId: 'demo', providers: [{ id: 'demo', kind: 'api', apiKey: 'synthetic-key', model: 'synthetic-model' }], oldExtension: { keep: true } };
  const bytes = JSON.stringify(before);
  fs.writeFileSync(file, bytes);
  assert.throws(() => new AgentEngine(dir).updateAgentSettings({ dailyLimit: 20 }), /历史明文凭据/);
  assert.equal(fs.readFileSync(file, 'utf8'), bytes);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).providers, before.providers);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).oldExtension, before.oldExtension);
  assert.equal(fs.existsSync(file + '.bak'), false);
});
test('updating protected model settings retains provider, extension, settings and protected backup', (t) => {
  const dir = scratch(t), file = path.join(dir, 'ai-models.json');
  const storage = { encryptString: text => Buffer.from('enc:' + text), decryptString: buf => buf.toString().slice(4) };
  const before = { activeId: 'demo', providers: [{ id: 'demo', kind: 'api', apiKeyEncrypted: Buffer.from('enc:synthetic-key').toString('base64'), model: 'synthetic-model' }], oldExtension: { keep: true } };
  fs.writeFileSync(file, JSON.stringify(before));
  new AgentEngine(dir, '', '', { safeStorage: storage }).updateAgentSettings({ dailyLimit: 20 });
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(after.dailyLimit, 20);
  assert.deepEqual(after.providers, before.providers);
  assert.deepEqual(after.oldExtension, before.oldExtension);
  assert.equal(fs.readFileSync(file + '.bak', 'utf8'), JSON.stringify(before));
  assert.equal(fs.readFileSync(file, 'utf8').includes('synthetic-key'), false);
  assert.equal(fs.readFileSync(file + '.bak', 'utf8').includes('synthetic-key'), false);
});
test('appearance save rejects damaged preferences and gives recovery path', (t) => {
  const file = path.join(scratch(t), 'workbench-prefs.json');
  for (const invalid of ['{ damaged JSON', '{"themeSlug":5}']) {
    fs.writeFileSync(file, invalid);
    assert.throws(() => withUserPrefs(file), /原文件未改动/);
    assert.throws(() => withUserPrefs(file, { themeSlug: 'stone' }), /workbench-prefs\.json\.bak/);
    assert.equal(fs.readFileSync(file, 'utf8'), invalid);
  }
});
test('valid appearance change retains old fields and previous bytes', (t) => {
  const file = path.join(scratch(t), 'workbench-prefs.json'), before = '{"themeSlug":"neutral","extraFormat":"preserve"}';
  fs.writeFileSync(file, before); withUserPrefs(file, { themeSlug: 'stone' });
  assert.deepEqual(withUserPrefs(file), { themeSlug: 'stone', extraFormat: 'preserve' });
  assert.equal(fs.readFileSync(file + '.bak', 'utf8'), before);
});
test('a status-only editor save lands on disk', (t) => {
  const file = path.join(scratch(t), 'repo-meta.json');
  storeRepoMeta(file, 'repo:sample', { note: '', localPath: '', status: 'maintaining' });
  assert.equal(readJson(file, {}, validRepoMeta)['repo:sample'].status, 'maintaining');
});
test('malformed old model settings keep both files and expose only a safe recovery notice', (t) => {
  const dir = scratch(t), file = path.join(dir, 'ai-models.json');
  const synthetic = '{"apiKey": DEMO7}', originalBackup = '{"providers":[]}';
  fs.writeFileSync(file, synthetic); fs.writeFileSync(file + '.bak', originalBackup);
  const engine = new AgentEngine(dir);
  const model = engine.getPublicModelConfig();
  assert.match(model.readError, /ai-models\.json\.bak/);
  assert.doesNotMatch(JSON.stringify(model), /DEMO7|Unexpected token|SyntaxError|at JSON\.parse/);
  assert.throws(() => engine.updateAgentSettings({ dailyLimit: 20 }), (err) => {
    assert.match(err.message, /原文件未改动.*ai-models\.json\.bak/);
    assert.doesNotMatch(err.message, /DEMO7|Unexpected token|SyntaxError|at JSON\.parse/);
    assert.equal(err.cause, undefined);
    return true;
  });
  assert.equal(fs.readFileSync(file, 'utf8'), synthetic);
  assert.equal(fs.readFileSync(file + '.bak', 'utf8'), originalBackup);
});
test('notes and appearance errors share safe user-facing storage reasons', (t) => {
  const dir = scratch(t), content = '{"x": DEMO7}';
  const notes = path.join(dir, 'repo-meta.json');
  const prefs = path.join(dir, 'workbench-prefs.json');
  for (const [file, update] of [[notes, () => storeRepoMeta(notes, 'repo:synthetic', { note: 'new' })], [prefs, () => withUserPrefs(prefs, { themeSlug: 'stone' })]]) {
    fs.writeFileSync(file, content);
    assert.throws(update, (err) => {
      assert.match(err.message, /原文件未改动/);
      assert.ok(err.message.includes(file + '.bak'));
      assert.doesNotMatch(err.message, /DEMO7|Unexpected token|SyntaxError|at JSON\.parse/);
      return true;
    });
    assert.equal(fs.readFileSync(file, 'utf8'), content);
    assert.equal(fs.existsSync(file + '.bak'), false);
  }
});
