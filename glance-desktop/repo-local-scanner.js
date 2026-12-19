const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { isSafeLocalDirectory } = require('./local-launch');
const { resolveSafeCommand } = require('./process-utils');

const execFileAsync = promisify(execFile);
const MAX_MANIFEST_BYTES = 64 * 1024;
const GIT_TIMEOUT_MS = 3000;
const MAX_DEPENDENCIES = 40;
const MAX_STATUS_LINES = 20;
const MAX_COMMITS = 5;
const isRecord = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function unsafePathError() {
  const error = new Error('UNSAFE_LOCAL_PATH|仅允许扫描已存在的本机目录（拒绝相对路径、普通文件与 UNC 网络路径）');
  error.code = 'UNSAFE_LOCAL_PATH';
  return error;
}

function readTextIfSmall(file, maxBytes = MAX_MANIFEST_BYTES) {
  try {
    const stats = fs.lstatSync(file);
    if (stats.isSymbolicLink() || !stats.isFile()) return { text: null, tooLarge: false, symlink: stats.isSymbolicLink() };
    if (stats.size > maxBytes) return { text: null, tooLarge: true, symlink: false };
    return { text: fs.readFileSync(file, 'utf8'), tooLarge: false, symlink: false };
  } catch {
    return { text: null, tooLarge: false, symlink: false };
  }
}

function parsePackageJson(text, deps) {
  let pkg;
  try { pkg = JSON.parse(text); } catch { return { name: null, scripts: [], error: 'package.json 不是有效 JSON' }; }
  if (!isRecord(pkg)) return { name: null, scripts: [], error: 'package.json 结构无效' };
  const name = typeof pkg.name === 'string' && pkg.name.trim() ? pkg.name.trim().slice(0, 120) : null;
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    if (!isRecord(pkg[field])) continue;
    for (const [dep, version] of Object.entries(pkg[field])) {
      if (!/^[A-Za-z0-9@._/-]+$/.test(dep)) continue;
      deps.push(`${dep}@${String(version || '').slice(0, 40)}`);
    }
  }
  const scripts = isRecord(pkg.scripts) ? Object.keys(pkg.scripts).filter((key) => /^[\w:-]{1,40}$/.test(key)).slice(0, 20) : [];
  return { name, scripts, error: null };
}

function parsePyproject(text, deps) {
  let name = null;
  let section = '';
  let inProjectDeps = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      section = header[1].trim().toLowerCase();
      inProjectDeps = false;
      continue;
    }
    if (section === 'project' || section === 'tool.poetry') {
      const nameMatch = /^name\s*=\s*["']([^"']+)["']/.exec(line);
      if (nameMatch && !name) name = nameMatch[1].trim().slice(0, 120);
    }
    if (section === 'project') {
      const structural = line.replace(/(["']).*?\1/g, '');
      if (/^dependencies\s*=\s*\[/.test(line)) inProjectDeps = !structural.includes(']');
      if (inProjectDeps || /^dependencies\s*=\s*\[/.test(line)) {
        for (const match of line.matchAll(/["']([A-Za-z0-9_.-]+(?:\[[^\]]+\])?[^"']*)["']/g)) {
          deps.push(match[1].trim().slice(0, 120));
        }
        if (inProjectDeps && structural.includes(']')) inProjectDeps = false;
      }
    } else if (section === 'tool.poetry.dependencies') {
      const depMatch = /^([A-Za-z0-9_.-]+)\s*=/.exec(line);
      if (depMatch && depMatch[1].toLowerCase() !== 'python') deps.push(depMatch[1]);
    }
  }
  return { name, scripts: [], error: null };
}

function parseCargoToml(text, deps) {
  let name = null;
  let section = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      section = header[1].trim().toLowerCase();
      continue;
    }
    if (section === 'package') {
      const nameMatch = /^name\s*=\s*["']([^"']+)["']/.exec(line);
      if (nameMatch && !name) name = nameMatch[1].trim().slice(0, 120);
    }
    if (['dependencies', 'dev-dependencies', 'build-dependencies'].includes(section)) {
      const depMatch = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
      if (depMatch) deps.push(depMatch[1]);
    }
  }
  return { name, scripts: [], error: null };
}

async function defaultGitRunner(args, cwd) {
  const launch = resolveSafeCommand('git', args);
  const { stdout } = await execFileAsync(launch.command, launch.args, {
    cwd,
    env: { ...process.env, ...launch.env },
    shell: false,
    windowsHide: true,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_MANIFEST_BYTES,
    encoding: 'utf8',
  });
  return String(stdout || '');
}

async function scanLocalRepository(localPath, { gitRunner = defaultGitRunner, now = () => new Date() } = {}) {
  if (!isSafeLocalDirectory(localPath)) throw unsafePathError();

  const manifests = [];
  const notes = [];
  const dependencies = [];
  const scripts = [];
  let packageName = null;
  let truncated = false;

  const manifestReaders = [
    ['package.json', parsePackageJson],
    ['pyproject.toml', parsePyproject],
    ['Cargo.toml', parseCargoToml],
  ];
  for (const [filename, parser] of manifestReaders) {
    const { text, tooLarge, symlink } = readTextIfSmall(path.join(localPath, filename));
    if (symlink) {
      notes.push(`${filename} 是符号链接，已跳过`);
      continue;
    }
    if (tooLarge) {
      notes.push(`${filename} 超过 64KB，已跳过`);
      truncated = true;
      continue;
    }
    if (text === null) continue;
    manifests.push(filename);
    const before = dependencies.length;
    const parsed = parser(text, dependencies);
    if (parsed.name && !packageName) packageName = parsed.name;
    if (parsed.error) notes.push(parsed.error);
    for (const script of parsed.scripts || []) if (!scripts.includes(script)) scripts.push(script);
    if (dependencies.length === before && !parsed.error) notes.push(`${filename} 未声明可识别的依赖`);
  }
  if (dependencies.length > MAX_DEPENDENCIES) {
    dependencies.length = MAX_DEPENDENCIES;
    truncated = true;
  }
  const uniqueDeps = [...new Set(dependencies)];

  const git = { available: false, dirtyCount: 0, statusLines: [], commits: [], error: null };
  try {
    const statusOut = await gitRunner(['status', '--porcelain'], localPath);
    const lines = String(statusOut || '').split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean);
    git.available = true;
    git.dirtyCount = lines.length;
    git.statusLines = lines.slice(0, MAX_STATUS_LINES).map((line) => line.slice(0, 200));
  } catch (err) {
    git.error = typeof err?.message === 'string' ? err.message.slice(0, 200) : 'git status 不可用';
  }
  try {
    const logOut = await gitRunner(['log', '-n', String(MAX_COMMITS), '--oneline'], localPath);
    const commits = String(logOut || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    git.available = true;
    git.commits = commits.slice(0, MAX_COMMITS).map((line) => line.slice(0, 200));
    if (git.error) git.error = null;
  } catch (err) {
    if (!git.available) {
      git.error = typeof err?.message === 'string' ? err.message.slice(0, 200) : 'git 摘要不可用';
    }
  }

  return {
    localPath,
    packageName,
    manifests,
    dependencies: uniqueDeps,
    scripts,
    git,
    notes,
    truncated,
    scannedAt: now().toISOString(),
  };
}

module.exports = {
  MAX_MANIFEST_BYTES,
  GIT_TIMEOUT_MS,
  scanLocalRepository,
  defaultGitRunner,
  unsafePathError,
};
