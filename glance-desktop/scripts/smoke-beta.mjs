import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBuildInfo } from './gen-build-info.mjs';
import { runCatalogDraftSmoke } from './smoke-catalog-draft.mjs';
import { legacyAuditFile, legacyAuditContents, damagedModelContents, damagedModelFile, legacyNoteContents, legacyNoteFile, legacyNoteBackup, stateFile, damagedScopedMeta, scopedMetaDir, scopedMetaFile } from './smoke-beta-fixture.mjs';

const options = process.argv.slice(2);
const linuxHeadless = options.length === 1 && options[0] === '--linux-headless' && process.platform === 'linux';
if (options.length !== 0 && !linuxHeadless) throw new Error('Usage: npm run smoke:beta [-- --linux-headless (Linux only)]');
const project = fileURLToPath(new URL('../', import.meta.url));
const buildInfoPath = join(project, 'src', 'generated', 'build-info.json');
writeBuildInfo(buildInfoPath);
const smokeBuildInfo = JSON.parse(readFileSync(buildInfoPath, 'utf8'));
assert.match(smokeBuildInfo.version, /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/, 'build-info.json must have a valid semver version');
assert.match(smokeBuildInfo.commit, /^[a-f0-9]{7}$/, 'build-info.json must have a valid 7-char commit SHA');
const electron = createRequire(import.meta.url)('electron');
const dir = mkdtempSync(join(tmpdir(), 'workbench-beta-smoke-'));
try {
  writeFileSync(stateFile(dir), 'offline');
  writeFileSync(damagedModelFile(dir), damagedModelContents);
  writeFileSync(legacyNoteFile(dir), legacyNoteContents);
  writeFileSync(legacyNoteFile(dir) + '.bak', legacyNoteBackup);
  writeFileSync(legacyAuditFile(dir), legacyAuditContents);
  mkdirSync(scopedMetaDir(dir));
  writeFileSync(scopedMetaFile(dir), damagedScopedMeta);
  const env = { ...process.env, WORKBENCH_BETA_SMOKE_DIR: dir, WORKBENCH_BETA_SMOKE_NODE: process.execPath };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'GH_TOKEN', 'GITHUB_TOKEN', 'GITHUB_OWNER', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'WORKBENCH_SESSION_TOKEN', 'WORKBENCH_WRITE_TOKEN']) delete env[key];

  delete env.WORKBENCH_BETA_ACCESS_RESTART;
  async function launch(stage, marker) {
    const child = spawn(electron, [project, '--beta-smoke', ...(linuxHeadless ? ['--ozone-platform=headless'] : [])], {
      env: { ...env, ...(stage ? { WORKBENCH_BETA_ACCESS_RESTART: stage } : {}) }, stdio: ['ignore', 'pipe', 'inherit'],
    });
    let tail = '';
    let passed = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      process.stdout.write(chunk);
      const text = tail + chunk;
      passed ||= text.includes(marker);
      tail = text.slice(-64);
    });
    const timer = setTimeout(() => { console.error('BETA_SMOKE_TIMEOUT'); child.kill(); }, 55_000);
    try {
      const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      if (code !== 0 || !passed) throw new Error('BETA_SMOKE_INCOMPLETE: ' + marker);
    } finally { clearTimeout(timer); }
  }
  await launch(null, 'BETA_SMOKE_PASSED:');
  writeFileSync(stateFile(dir), 'switched');
  await launch('202', 'BETA_ACCESS_RESTART_PASSED:202');
  writeFileSync(stateFile(dir), 'populated');
  await launch('101', 'BETA_ACCESS_RESTART_PASSED:101');
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
}

await runCatalogDraftSmoke(linuxHeadless);
