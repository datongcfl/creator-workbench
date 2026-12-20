import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { portableBuildInfo, portableLabel, verifyPortableArchive, verifyPortableBinding } from './portable-manifest.mjs';

assert(process.platform === 'win32' && process.arch === 'x64' && process.env.GITHUB_ACTIONS === 'true',
  'The packaged-portable lifecycle test must run on an isolated Windows Actions runner.');
const [outputArg, expectedCommit, evidenceArg, ...extra] = process.argv.slice(2);
assert(outputArg && expectedCommit && evidenceArg && extra.length === 0, 'Usage: verify-win-package.mjs <package-dir> <expected-commit> <evidence-file>');
const desktop = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(desktop, 'package-lock.json'), 'utf8'));
const expected = portableBuildInfo({ version: pkg.version, commit: expectedCommit,
  electronVersion: lock.packages['node_modules/electron'].version, platform: 'win32-x64' });
const output = resolve(outputArg);
const evidence = resolve(evidenceArg);
assert(!existsSync(evidence), 'Write evidence to a new file.');
const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
verifyPortableBinding(manifest, expected);
const archive = join(output, portableLabel(expected) + '.zip');
await verifyPortableArchive(archive, manifest);

assert(isAbsolute(process.env.RUNNER_TEMP || ''), 'An isolated runner temp directory is required.');
const scratch = mkdtempSync(join(process.env.RUNNER_TEMP, 'wb-portable-verify-'));
const profile = join(scratch, 'synthetic-profile');
const ghConfig = join(scratch, 'empty-gh');
const appData = join(scratch, 'appdata');
for (const dir of [profile, ghConfig, appData]) mkdirSync(dir);
const pwsh = execFileSync('where.exe', ['pwsh.exe'], { encoding: 'utf8' }).trim().split(/\r?\n/)[0];
assert(isAbsolute(pwsh), 'PowerShell executable was not located.');
const shell = (args, env) => execFileSync(pwsh, ['-NoProfile', '-NonInteractive', ...args], {
  env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', timeout: 70000, windowsHide: true,
});

const tomlFixture = join(scratch, 'synthetic-toml');
mkdirSync(tomlFixture);
writeFileSync(join(tomlFixture, 'pyproject.toml'), 'project.dependencies = ["requests", "httpx"]\n');
writeFileSync(join(tomlFixture, 'Cargo.toml'), '[dependencies] # production crates\nserde = "1"\n');
const tomlRunner = join(scratch, 'verify-extracted-scanner.cjs');
writeFileSync(tomlRunner, [
  "'use strict';",
  "const assert = require('node:assert/strict');",
  "const { createRequire } = require('node:module');",
  "const { join, dirname } = require('node:path');",
  "const [scanner, fixture] = process.argv.slice(2);",
  "const localRequire = createRequire(scanner);",
  "assert.equal(localRequire.resolve('smol-toml'), join(dirname(scanner), 'node_modules', 'smol-toml', 'dist', 'index.cjs'));",
  "localRequire(scanner).scanLocalRepository(fixture, { gitRunner: async () => '' }).then(result => {",
  "  assert.deepEqual(result.dependencies, ['requests', 'httpx', 'serde']);",
  "  assert.equal(result.dependencyTotal, 3);",
  "  assert.equal(result.truncated, false);",
  "  console.log('PACKAGED_TOML_SCAN_PASSED');",
  "}).catch(error => { console.error(error); process.exitCode = 1; });",
].join('\n'));

const run = name => {
  const unpack = join(scratch, name);
  // Pass names through the environment so Unicode/space paths are not reinterpreted by the shell.
  shell(['-Command', "Expand-Archive -LiteralPath $env:WORKBENCH_ZIP -DestinationPath $env:WORKBENCH_UNPACK -ErrorAction Stop"],
    { WORKBENCH_ZIP: archive, WORKBENCH_UNPACK: unpack });
  assert.deepEqual(readdirSync(unpack), [portableLabel(expected)], 'unexpected portable package root');
  const stage = join(unpack, portableLabel(expected));
  const inside = JSON.parse(readFileSync(join(stage, 'build-info.json'), 'utf8'));
  verifyPortableBinding(manifest, inside);
  for (const file of ['electron.exe', 'BETA-WINDOWS.md', 'resources/app/boot.cjs', 'resources/app/package.json',
    'resources/glance-desktop/main.js', 'resources/glance-desktop/preload.js',
    'resources/glance-desktop/dist-renderer/index.html', 'resources/glance-github/github-bridge.mjs']) {
    assert(lstatSync(join(stage, file)).isFile(), 'required packaged file missing: ' + file);
  }
  const tomlModule = join(stage, 'resources/glance-desktop/node_modules/smol-toml');
  assert.deepEqual(readdirSync(tomlModule).sort(), ['LICENSE', 'dist', 'package.json']);
  assert.deepEqual(readdirSync(join(tomlModule, 'dist')), ['index.cjs']);
  assert.equal(JSON.parse(readFileSync(join(tomlModule, 'package.json'), 'utf8')).version, pkg.dependencies['smol-toml']);
  assert.match(readFileSync(join(tomlModule, 'LICENSE'), 'utf8'), /Redistribution and use/);
  const bundledApp = JSON.parse(readFileSync(join(stage, 'resources/app/package.json'), 'utf8'));
  assert.equal(bundledApp.version, expected.version, 'packaged app.json version differs from the manifest');

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GH_|GITHUB_TOKEN$|WORKBENCH_|ELECTRON_|NODE_OPTIONS$|PATH$)/i.test(key)));
  Object.assign(env, {
    Path: [dirname(process.execPath), join(process.env.SystemRoot, 'System32')].join(';'),
    GH_CONFIG_DIR: ghConfig, APPDATA: appData, LOCALAPPDATA: appData, USERPROFILE: scratch, HOME: scratch,
    WORKBENCH_VERIFY_EXE: join(stage, 'electron.exe'),
    WORKBENCH_VERIFY_PROFILE: profile,
    WORKBENCH_VERIFY_VERSION: expected.version,
  });
  // Do not reintroduce inherited tokens or actual GitHub CLI via the test process.
  const launched = execFileSync(pwsh, ['-NoProfile', '-NonInteractive', '-File', join(desktop, 'scripts/check-win-portable-launch.ps1')], {
    env, encoding: 'utf8', timeout: 70000, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  assert.match(launched, /PACKAGED_WINDOW_OPEN_AND_CLOSE_PASSED/);
  // The extracted Electron runtime resolves the extracted scanner's packaged
  // dependency, not the CI source tree's node_modules.
  const scanner = join(stage, 'resources/glance-desktop/repo-local-scanner.js');
  const scanned = execFileSync(join(stage, 'electron.exe'), [tomlRunner, scanner, tomlFixture], {
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 15000, windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  assert.match(scanned, /PACKAGED_TOML_SCAN_PASSED/);
  console.log('PACKAGED_TOML_SCAN_PASSED:' + name);

  return unpack;
};
try {
  const first = run('initial-extraction');
  // An existing synthetic local file survives a same-version relocation and removing both extracted directories.
  const retained = join(profile, 'workbench-prefs.json');
  const prefs = JSON.stringify({ mode: 'split', splitWidth: 380 });
  writeFileSync(retained, prefs);
  const second = run('中文 路径');
  const afterRelocation = readFileSync(retained, 'utf8');
  const relocatedPrefs = JSON.parse(afterRelocation);
  assert.equal(relocatedPrefs.mode, 'split', 'relocated startup lost the existing display mode');
  assert.equal(relocatedPrefs.splitWidth, 380, 'relocated startup lost the existing split width');
  for (const unpack of [first, second]) rmSync(unpack, { recursive: true, force: false, maxRetries: 3, retryDelay: 200 });
  assert(!existsSync(first) && !existsSync(second), 'portable directories were not removed');
  assert.equal(readFileSync(retained, 'utf8'), afterRelocation, 'removing extracted copies changed the profile');
  mkdirSync(dirname(evidence), { recursive: true });
  writeFileSync(evidence, JSON.stringify({
    ...manifest, nodeVersion: process.versions.node,
    checks: ['archiveSha256', 'manifestAndBuildInfo', 'windowOpenAndClose',
      'unicodeSpacePathOpenAndClose', 'sameVersionRelocationPreservesSyntheticProfile',
      'extractedTomlScanInBothPaths',
      'removingExtractedCopiesPreservesSyntheticProfile'],
    notVerified: ['physicalWindows', 'realGitHubAccounts', 'crossVersionMigration', 'publicRelease'],
  }, null, 2) + '\n', { flag: 'wx' });
  console.log('WINDOWS_PORTABLE_VERIFICATION_PASSED');
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
