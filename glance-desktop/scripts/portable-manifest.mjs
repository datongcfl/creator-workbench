import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';

export const portableFields = ['version', 'commit', 'electronVersion', 'platform'];
const versionPattern = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*)?$/;
const shaPattern = /^[a-f0-9]{40}$/;

export function portableBuildInfo(value) {
  assert.match(value.version, versionPattern, 'invalid application version');
  assert.match(value.commit, shaPattern, 'a full lowercase commit SHA is required');
  assert.match(value.electronVersion, versionPattern, 'invalid Electron version');
  assert.equal(value.platform, 'win32-x64', 'not a Windows x64 package');
  return Object.fromEntries(portableFields.map(key => [key, value[key]]));
}

export function portableLabel(info) {
  const { version, commit } = portableBuildInfo(info);
  return `CreatorWorkbench-${version}-${commit.slice(0, 12)}-win-x64`;
}

export function verifyPortableBinding(external, inside) {
  assert.deepEqual(portableBuildInfo(external), portableBuildInfo(inside), 'package metadata does not match the expected build');
}

export async function archiveSha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function verifyPortableArchive(path, manifest) {
  const archive = portableLabel(manifest) + '.zip';
  assert.equal(manifest.archive, archive, 'archive name does not match version/commit');
  assert.equal(basename(path), archive, 'unexpected archive path');
  assert.match(manifest.sha256, /^[a-f0-9]{64}$/, 'invalid archive checksum');
  assert.equal(await archiveSha256(path), manifest.sha256, 'archive checksum mismatch');
}
