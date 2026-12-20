import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { archiveSha256, portableBuildInfo, portableLabel } from './portable-manifest.mjs';

assert(process.platform === 'win32' && process.arch === 'x64', 'Run this build on Windows x64.');
assert(process.argv.length === 3, 'Usage: npm run package:win -- <new-output-directory>');
const desktop = dirname(dirname(fileURLToPath(import.meta.url)));
const root = dirname(desktop);
const destination = resolve(process.argv[2]);
assert(!existsSync(destination), 'Use a new output directory.');
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
assert(!git('status', '--porcelain'), 'Package only from a clean, committed checkout.');
const commit = git('rev-parse', 'HEAD');
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(desktop, 'package-lock.json'), 'utf8'));
const require = createRequire(import.meta.url);
const electron = require('electron');
const electronVersion = require('electron/package.json').version;
assert.equal(electronVersion, lock.packages['node_modules/electron'].version);
assert.equal(basename(electron), 'electron.exe');
assert.equal(lock.version, pkg.version);
assert.equal(lock.packages[''].version, pkg.version);
const manifest = portableBuildInfo({ version: pkg.version, commit, electronVersion, platform: 'win32-x64' });
const label = portableLabel(manifest);
const scratch = mkdtempSync(join(tmpdir(), 'workbench-package-'));
const stage = join(scratch, label);
try {
  execFileSync(process.execPath, [join(desktop, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
    cwd: desktop, stdio: 'inherit',
  });
  cpSync(dirname(electron), stage, { recursive: true });
  // PowerShell Compress-Archive rejects timestamps before 1980 (Electron's dist
  // files carry the 1980-01-01 UTC zip epoch, which is 1979 in negative UTC offsets).
  const normalizedTime = new Date();
  const normalizeTree = (entry) => {
    try {
      if (lstatSync(entry).isSymbolicLink()) return;
      utimesSync(entry, normalizedTime, normalizedTime);
      if (lstatSync(entry).isDirectory()) {
        for (const child of readdirSync(entry)) normalizeTree(join(entry, child));
      }
    } catch {
      // Best-effort: only fixes archive timestamp compatibility.
    }
  };
  normalizeTree(stage);
  const resources = join(stage, 'resources');
  rmSync(join(resources, 'default_app.asar'), { force: true });
  const app = join(resources, 'app');
  const appDesktop = join(resources, 'glance-desktop');
  const appBridge = join(resources, 'glance-github');
  for (const dir of [app, appDesktop, appBridge]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version, main: 'boot.cjs' }));
  writeFileSync(join(app, 'boot.cjs'), "require('../glance-desktop/main.js');\n");
  for (const filename of readdirSync(desktop)) {
    if (/\.(js|cjs)$/.test(filename)) cpSync(join(desktop, filename), join(appDesktop, filename));
  }
  // Portable main/stdio code needs only this locked CommonJS parser, not the
  // renderer toolchain or a system language/runtime installed by the user.
  const tomlEntry = require.resolve('smol-toml');
  const tomlSource = dirname(dirname(tomlEntry));
  const toml = JSON.parse(readFileSync(join(tomlSource, 'package.json'), 'utf8'));
  assert.equal(toml.version, pkg.dependencies['smol-toml']);
  assert.equal(toml.version, lock.packages['node_modules/smol-toml'].version);
  assert.equal(toml.license, 'BSD-3-Clause');
  assert.deepEqual(Object.keys(toml.dependencies || {}), []);
  const outToml = join(appDesktop, 'node_modules', 'smol-toml');
  mkdirSync(join(outToml, 'dist'), { recursive: true });
  cpSync(tomlEntry, join(outToml, 'dist', basename(tomlEntry)));
  for (const file of ['package.json', 'LICENSE']) cpSync(join(tomlSource, file), join(outToml, file));
  cpSync(join(desktop, 'workbench-mcp.mjs'), join(appDesktop, 'workbench-mcp.mjs'));
  cpSync(join(desktop, 'dist-renderer'), join(appDesktop, 'dist-renderer'), { recursive: true });
  cpSync(join(root, 'glance-github', 'github-bridge.mjs'), join(appBridge, 'github-bridge.mjs'));
  cpSync(join(root, 'docs', 'BETA-WINDOWS.md'), join(stage, 'BETA-WINDOWS.md'));
  writeFileSync(join(stage, 'build-info.json'), JSON.stringify(manifest, null, 2) + '\n');

  const archive = join(scratch, label + '.zip');
  execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    'Compress-Archive -LiteralPath $env:WORKBENCH_STAGE -DestinationPath $env:WORKBENCH_ZIP -ErrorAction Stop',
  ], {
    env: { ...process.env, WORKBENCH_STAGE: stage, WORKBENCH_ZIP: archive },
    stdio: 'inherit',
  });
  const sha256 = await archiveSha256(archive);
  mkdirSync(destination, { recursive: true });
  cpSync(archive, join(destination, basename(archive)), { errorOnExist: true, force: false });
  writeFileSync(join(destination, 'manifest.json'), JSON.stringify({
    ...manifest, archive: basename(archive), sha256,
  }, null, 2) + '\n');
  console.log(`${basename(archive)}  SHA256 ${sha256}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
