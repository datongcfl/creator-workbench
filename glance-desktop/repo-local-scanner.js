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
    if (stats.isSymbolicLink() || !stats.isFile()) return { text: null, tooLarge: false, symlink: stats.isSymbolicLink(), readError: !stats.isSymbolicLink() };
    if (stats.size > maxBytes) return { text: null, tooLarge: true, symlink: false };
    return { text: fs.readFileSync(file, 'utf8'), tooLarge: false, symlink: false };
  } catch (err) {
    return { text: null, readError: err?.code !== 'ENOENT', tooLarge: false, symlink: false };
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

// This is a scanner for PEP 621 project.dependencies and Poetry's existing
// dependency table, not a TOML/configuration validator. The lexer keeps strings
// intact so quotes, brackets, and # inside them cannot create keys or comments.
function tomlLogicalLines(text) {
  const lines = [[]];
  let index = 0;
  const escapes = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
  while (index < text.length) {
    const head = text[index];
    if (head === '\n') { lines.push([]); index++; continue; }
    if (/[ \t\r]/.test(head)) { index++; continue; }
    if (head === '#') {
      const end = text.indexOf('\n', index);
      index = end < 0 ? text.length : end;
      continue;
    }
    const line = lines.at(-1);
    if (head === '"' || head === "'") {
      const triple = head.repeat(3);
      const multiline = text.startsWith(triple, index);
      index += multiline ? 3 : 1;
      if (multiline && text.startsWith('\r\n', index)) index += 2;
      else if (multiline && text[index] === '\n') index++;
      let value = '';
      let closed = false;
      let valid = true;
      while (index < text.length) {
        const ch = text[index++];
        if (ch === head) {
          if (!multiline) { closed = true; break; }
          if (text.startsWith(head.repeat(2), index)) {
            index += 2;
            for (let extra = 0; extra < 2 && text[index] === head; extra++, index++) value += head;
            closed = true;
            break;
          }
        }
        if (!multiline && (ch === '\n' || ch === '\r')) { index--; break; }
        if (ch !== '\\' || head !== '"') { value += ch; continue; }
        const code = text[index];
        if (Object.hasOwn(escapes, code)) { value += escapes[code]; index++; continue; }
        if (code === 'u' || code === 'U') {
          const size = code === 'u' ? 4 : 8;
          const raw = text.slice(index + 1, index + 1 + size);
          const point = raw.length === size && /^[0-9A-Fa-f]+$/.test(raw) ? parseInt(raw, 16) : -1;
          if (point >= 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)) {
            value += String.fromCodePoint(point);
            index += size + 1;
            continue;
          }
        }
        if (multiline) {
          const continuation = /^[ \t\r]*\n[\s]*/.exec(text.slice(index));
          if (continuation) { index += continuation[0].length; continue; }
        }
        valid = false;
        if (code !== '\n' && code !== '\r') index++;
      }
      line.push({ kind: closed && valid ? 'string' : 'invalid', value });
    } else if ('[]{}=,.'.includes(head)) {
      line.push({ kind: 'symbol', value: head });
      index++;
    } else {
      const start = index++;
      while (index < text.length && !/[\s#"'[\]{}=,.]/.test(text[index])) index++;
      line.push({ kind: 'bare', value: text.slice(start, index) });
    }
  }
  return lines;
}

function parsePyproject(text, deps) {
  let name = null;
  let section = '';
  let array = null;
  let ignoredDepth = 0;
  let error = null;
  const isSymbol = (token, value) => token?.kind === 'symbol' && token.value === value;
  const isKey = (token) => token?.kind === 'bare' || token?.kind === 'string';
  const invalidArray = () => { error = 'pyproject.toml 的项目依赖数组未能完整读取'; array = null; };
  const nestingDelta = (tokens) => tokens.reduce((depth, token) => {
    if (token.kind !== 'symbol') return depth;
    if (token.value === '[' || token.value === '{') return depth + 1;
    if (token.value === ']' || token.value === '}') return depth - 1;
    return depth;
  }, 0);
  for (const line of tomlLogicalLines(text)) {
    if (!line.length) continue;
    if (ignoredDepth > 0) {
      ignoredDepth += nestingDelta(line);
      continue;
    }
    let tokens = line;
    if (!array) {
      if (isSymbol(line[0], '[')) {
        section = '';
        const path = line.slice(1, -1);
        if (isSymbol(line.at(-1), ']') && path.length % 2 === 1 &&
            path.every((token, i) => i % 2 === 0 ? isKey(token) : isSymbol(token, '.'))) {
          const keys = path.filter((_, i) => i % 2 === 0).map(token => token.value);
          if (keys.length === 1 && keys[0] === 'project') section = 'project';
          if (keys[0] === 'tool' && keys[1] === 'poetry') {
            if (keys.length === 2) section = 'tool.poetry';
            if (keys.length === 3 && keys[2] === 'dependencies') section = 'tool.poetry.dependencies';
          }
        }
        continue;
      }
      if (!isKey(line[0]) || !isSymbol(line[1], '=')) continue;
      const key = line[0].value;
      if ((section === 'project' || section === 'tool.poetry') && key === 'name' && line[2]?.kind === 'string' && !name) {
        name = line[2].value.trim().slice(0, 120);
      }
      if (section === 'tool.poetry.dependencies' && /^[A-Za-z0-9_.-]+$/.test(key) && key.toLowerCase() !== 'python') {
        deps.push(key);
      }
      if (section !== 'project' || key !== 'dependencies') {
        ignoredDepth = nestingDelta(line.slice(2));
        continue;
      }
      if (!isSymbol(line[2], '[')) { invalidArray(); continue; }
      array = { entries: [], valueNext: true };
      tokens = line.slice(3);
    }
    for (const [i, token] of tokens.entries()) {
      if (isSymbol(token, ']')) {
        if (i !== tokens.length - 1) invalidArray();
        else { deps.push(...array.entries); array = null; }
        break;
      }
      if (array.valueNext && token.kind === 'string' && /^[A-Za-z0-9_.-]+/.test(token.value.trim())) {
        array.entries.push(token.value.trim().slice(0, 120));
        array.valueNext = false;
      } else if (!array.valueNext && isSymbol(token, ',')) {
        array.valueNext = true;
      } else {
        invalidArray();
        break;
      }
    }
  }
  if (array) invalidArray();
  return { name, scripts: [], error };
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
  let incomplete = false;

  const manifestReaders = [
    ['package.json', parsePackageJson],
    ['pyproject.toml', parsePyproject],
    ['Cargo.toml', parseCargoToml],
  ];
  for (const [filename, parser] of manifestReaders) {
    const { text, tooLarge, symlink, readError } = readTextIfSmall(path.join(localPath, filename));
    if (symlink) {
      incomplete = true;
      notes.push(`${filename} 是符号链接，已跳过`);
      continue;
    }
    if (tooLarge) {
      notes.push(`${filename} 超过 64KB，已跳过`);
      incomplete = true;
      continue;
    }
    if (readError) {
      notes.push(filename + ' 无法读取，已跳过');
      incomplete = true;
    }
    if (text === null) continue;
    manifests.push(filename);
    const before = dependencies.length;
    const parsed = parser(text, dependencies);
    if (parsed.name && !packageName) packageName = parsed.name;
    if (parsed.error) {
      notes.push(parsed.error);
      incomplete = true;
    }
    for (const script of parsed.scripts || []) if (!scripts.includes(script)) scripts.push(script);
    if (dependencies.length === before && !parsed.error) notes.push(`${filename} 未声明可识别的依赖`);
  }
  const uniqueDeps = [...new Set(dependencies)];
  const dependencyTotal = incomplete ? null : uniqueDeps.length;
  const truncated = incomplete || uniqueDeps.length > MAX_DEPENDENCIES;

  const git = { available: false, dirtyCount: null, statusLines: [], commits: [], error: null, historyAvailable: false, historyError: null };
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
    git.historyAvailable = true;
    git.commits = commits.slice(0, MAX_COMMITS).map((line) => line.slice(0, 200));
  } catch (err) {
    git.historyError = typeof err?.message === 'string' ? err.message.slice(0, 200) : 'git 提交历史不可用';
  }

  return {
    localPath,
    packageName,
    manifests,
    dependencies: uniqueDeps.slice(0, MAX_DEPENDENCIES),
    dependencyTotal,
    scripts,
    git,
    notes,
    truncated,
    scannedAt: now().toISOString(),
  };
}

// One count contract for work orders, handoff text and bounded model input.
// Older callers can provide a complete list, but an explicitly truncated or
// incomplete input cannot infer a total from its visible sample.
function dependencyOverview(scan, limit) {
  const dependencies = Array.isArray(scan?.dependencies) ? scan.dependencies : [];
  const sample = dependencies.slice(0, limit);
  const total = Number.isSafeInteger(scan?.dependencyTotal) && scan.dependencyTotal >= dependencies.length
    ? scan.dependencyTotal
    : (scan?.dependencyTotal === undefined && !scan?.truncated && Array.isArray(scan?.dependencies)
        ? dependencies.length : null);
  if (!scan) return { total: null, limited: false, label: '未读取', detail: '未读取本地依赖', list: '未读取' };
  const label = total === null ? `已读取 ${dependencies.length} 项，结果已截断` : `${total} 项`;
  const limited = (total ?? dependencies.length) > sample.length;
  const detail = (total === null ? label : `共识别 ${total} 项`)
    + (limited ? `，列出 ${sample.length} 项` : '');
  return { total, limited, label, detail, list: sample.join('、') || (total === null ? '无可确认样本' : '无') };
}

module.exports = {
  MAX_MANIFEST_BYTES,
  GIT_TIMEOUT_MS,
  scanLocalRepository,
  dependencyOverview,
  defaultGitRunner,
  unsafePathError,
};
