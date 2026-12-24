import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = dirname(desktopDir);
const outPath = join(desktopDir, 'src', 'generated', 'build-info.json');

function runGit(args) {
  try {
    return execFileSync('git', ['-C', repoRoot, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
  } catch {
    return '';
  }
}

function readPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(desktopDir, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export function collectBuildInfo() {
  const version = readPackageVersion();
  const commitFull = runGit(['rev-parse', 'HEAD']).toLowerCase();
  const isFullSha = /^[a-f0-9]{40}$/.test(commitFull);
  const commit = isFullSha ? commitFull.slice(0, 7) : 'unknown';
  const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']) || 'unknown';
  const statusOutput = runGit(['status', '--porcelain']);
  const dirty = statusOutput.length > 0;
  const builtAt = new Date().toISOString();

  return {
    version,
    commit,
    commitFull: isFullSha ? commitFull : '',
    branch,
    dirty,
    builtAt,
  };
}

export function writeBuildInfo(targetPath = outPath) {
  const info = collectBuildInfo();
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, JSON.stringify(info, null, 2) + '\n', 'utf8');
  return info;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const info = writeBuildInfo();
  console.log(`Generated build-info.json: v${info.version} · ${info.commit}${info.dirty ? ' (dirty)' : ''}`);
}
