import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { archiveSha256, portableBuildInfo, portableLabel, verifyPortableArchive, verifyPortableBinding } from '../../scripts/portable-manifest.mjs';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'));
const expected = {
  version: pkg.version, commit: '0123456789abcdef'.repeat(2) + '01234567',
  electronVersion: lock.packages['node_modules/electron'].version, platform: 'win32-x64',
};

test('PR06 the source version, npm lock, and both smoke entry names agree', () => {
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes('当前源码候选版本为 `' + pkg.version + '`'), 'README candidate version matches package');
  assert.equal(pkg.scripts.smoke, pkg.scripts['smoke:beta']);
  assert.match(pkg.scripts['smoke:beta'], /^node scripts\/smoke-beta\.mjs$/);
  const docs = readFileSync(new URL('../../../docs/BETA-WINDOWS.md', import.meta.url), 'utf8');
  assert.match(docs, /`npm run smoke` 是 `npm run smoke:beta` 的兼容别名/);
  assert.doesNotMatch(docs, /历史全功能测试/);
});

test('PR06 malformed, changed, or mismatched portable candidates fail before extraction', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-portable-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = portableLabel(expected) + '.zip';
  const archive = join(dir, name);
  writeFileSync(archive, 'synthetic exact bytes; no extraction in this test');
  const manifest = { ...portableBuildInfo(expected), archive: name, sha256: await archiveSha256(archive) };
  await verifyPortableArchive(archive, manifest);
  assert.doesNotThrow(() => verifyPortableBinding(manifest, expected));
  for (const [field, bad] of Object.entries({
    version: '9.9.1', commit: '0'.repeat(40), electronVersion: '80.1.0', platform: 'linux',
  })) assert.throws(() => verifyPortableBinding(manifest, { ...expected, [field]: bad }), assert.AssertionError);
  assert.throws(() => portableBuildInfo({ ...expected, commit: 'short' }), /full lowercase commit/);
  await assert.rejects(verifyPortableArchive(archive, { ...manifest, archive: '../fake.zip' }), /archive name/);
  await assert.rejects(verifyPortableArchive(archive, { ...manifest, sha256: 'f'.repeat(64) }), /checksum mismatch/);
  writeFileSync(archive, 'changed synthetic bytes');
  await assert.rejects(verifyPortableArchive(archive, manifest), /checksum mismatch/);
});
