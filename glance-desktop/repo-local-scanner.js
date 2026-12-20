const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify, TextDecoder } = require('node:util');
const { parse: parseToml } = require('smol-toml');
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

function readTextIfSmall(file, strictUtf8 = false, maxBytes = MAX_MANIFEST_BYTES) {
  try {
    const stats = fs.lstatSync(file);
    if (stats.isSymbolicLink() || !stats.isFile()) return { text: null, tooLarge: false, symlink: stats.isSymbolicLink(), readError: !stats.isSymbolicLink() };
    if (stats.size > maxBytes) return { text: null, tooLarge: true, symlink: false };
    const bytes = fs.readFileSync(file);
    if (bytes.length > maxBytes) return { text: null, tooLarge: true, symlink: false };
    const text = strictUtf8 ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : bytes.toString('utf8');
    return { text, tooLarge: false, symlink: false };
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

const isTomlTable = value => isRecord(value) &&
  (Object.getPrototypeOf(value) === null || Object.getPrototypeOf(value) === Object.prototype);
const manifestName = value => typeof value === 'string' ? value.trim().slice(0, 120) || null : null;
const poetrySpec = value => (typeof value === 'string' && value.trim() !== '') || isTomlTable(value) ||
  (Array.isArray(value) && value.length > 0 && value.every(isTomlTable));
const cargoFields = ['dependencies', 'dev-dependencies', 'build-dependencies'];
const hasCargoDependencyTable = value => isTomlTable(value) && cargoFields.some(key => Object.hasOwn(value, key));

const TOML_PARSE_OPTIONS = { maxDepth: 128, integersAsBigInt: true };

// Object.keys enumerates array-index-shaped TOML keys before all other
// keys. Recover declaration positions only when order cannot come from the
// parsed tree. Structural splitting never interprets a key or a value.
function tomlSpans(text, inline, consume) {
  const outer = inline ? 1 : 0;
  let depth = 0;
  let quote = '';
  let start = inline ? 1 : 0;
  let separator = -1;
  const flush = end => {
    consume(text.slice(start, end), separator < 0 ? -1 : separator - start);
    start = end + 1;
    separator = -1;
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quote) {
      if (quote[0] === '"' && char === '\\') { index++; continue; }
      if (text.startsWith(quote, index)) {
        index += quote.length - 1;
        if (quote.length === 3) {
          for (let extra = 0; extra < 2 && text[index + 1] === quote[0]; extra++) index++;
        }
        quote = '';
      }
      continue;
    }
    if (char === '#') {
      const newline = text.indexOf('\n', index);
      if (newline < 0) break;
      index = newline - 1;
      continue;
    }
    if (char === '"' || char === "'") {
      const triple = char.repeat(3);
      quote = text.startsWith(triple, index) ? triple : char;
      index += quote.length - 1;
      continue;
    }
    if (depth === outer) {
      if (char === '=' && separator < 0) separator = index;
      if (inline ? char === ',' || char === '}' : char === '\n') flush(index);
    }
    if (char === '[' || char === '{') depth++;
    else if (char === ']' || char === '}') depth--;
    if (inline && char === '}' && depth === 0) return;
  }
  if (!inline && start < text.length) flush(text.length);
}

function tomlPath(probe, header) {
  // smol-toml resolves quoted, escaped and dotted keys to the actual path.
  let table = parseToml(probe, TOML_PARSE_OPTIONS);
  const path = [];
  while (true) {
    if (header && Array.isArray(table) && table.length === 1) table = table[0];
    if (!isTomlTable(table)) return !header && table === 0n ? path : null;
    const keys = Object.keys(table);
    if (keys.length === 0) return header ? path : null;
    if (keys.length !== 1) return null;
    path.push(keys[0]);
    table = table[keys[0]];
  }
}

const isPrefix = (a, b) => a.length <= b.length && a.every((key, index) => key === b[index]);
const indexedKey = key => /^(?:0|[1-9]\d*)$/.test(key) && Number(key) < 0xffffffff;

function declarationPositions(text, scopes) {
  let activeTable = [];
  let ordinal = 0;
  const wanted = scopes.map(({ id, path, names }) =>
    ({ id, path, names: new Set(names), positions: new Map() }));
  const remember = path => {
    for (const scope of wanted) {
      if (!isPrefix(scope.path, path) || path.length <= scope.path.length) continue;
      const name = path[scope.path.length];
      if (scope.names.has(name) && !scope.positions.has(name)) scope.positions.set(name, ordinal++);
    }
  };
  const assignment = (prefix, source, separator) => {
    if (separator < 0 || !wanted.some(scope => isPrefix(prefix, scope.path))) return;
    const key = tomlPath(source.slice(0, separator + 1) + ' 0', false);
    if (!key) return;
    const path = [...prefix, ...key];
    remember(path);
    const value = source.slice(separator + 1).trimStart();
    if (value.startsWith('{') && wanted.some(scope => isPrefix(path, scope.path))) {
      tomlSpans(value, true, (field, equals) => assignment(path, field, equals));
    }
  };
  try {
    // The entire manifest was already parsed; probes only identify paths in
    // actual statements, not potentially misleading text from their values.
    tomlSpans(text, false, (statement, separator) => {
      if (statement.trimStart().startsWith('[')) {
        activeTable = tomlPath(statement, true);
        if (activeTable) remember(activeTable);
      } else if (activeTable) assignment(activeTable, statement, separator);
    });
  } catch { return null; }
  if (!wanted.every(scope => scope.positions.size === scope.names.size)) return null;
  return new Map(wanted.map(scope => [scope.id, scope.positions]));
}

function readTomlManifest(text, deps, filename, extract) {
  let doc;
  try {
    doc = parseToml(text, TOML_PARSE_OPTIONS);
  } catch {
    return { name: null, scripts: [], error: `${filename} 无法完整解析，依赖范围未知` };
  }
  // Parse TOML once for both formats; the extractors only know their project
  // schemas. Never run a build backend, Cargo or a dependency resolver.
  const { name, errors } = extract(doc, deps);
  return { name, scripts: [], error: errors.length ? `${filename} ${errors.join('；')}，依赖范围未知` : null };
}

function parsePyproject(text, deps) {
  return readTomlManifest(text, deps, 'pyproject.toml', ({ project, tool }, result) => {
    const errors = [];
    const projectDeps = [];
    const poetryDeps = [];
    const poetry = tool?.poetry;
    if (project !== undefined && !isTomlTable(project)) errors.push('项目声明不是表');
    if (poetry !== undefined && !isTomlTable(poetry)) errors.push('Poetry 项目声明不是表');

    const dynamic = project?.dynamic;
    const malformedDynamic = dynamic !== undefined &&
      (!Array.isArray(dynamic) || !dynamic.every(field => typeof field === 'string'));
    const dynamicDependencies = !malformedDynamic && dynamic?.includes('dependencies');
    const dynamicOptional = !malformedDynamic && dynamic?.includes('optional-dependencies');
    if (malformedDynamic) errors.push('项目的动态字段格式无效');
    if (dynamicDependencies || dynamicOptional) errors.push('动态依赖尚未展开');

    const requirements = project?.dependencies;
    if (requirements !== undefined && !dynamicDependencies && !malformedDynamic) {
      if (!Array.isArray(requirements)) errors.push('项目依赖不是字符串数组');
      else {
        let invalidRequirement = false;
        for (const requirement of requirements) {
          const safe = typeof requirement === 'string' ? requirement.trim() : '';
          if (/^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?(?=[\s\[<>=!~@;]|$)/.test(safe)) {
            projectDeps.push(safe.slice(0, 120));
          } else invalidRequirement = true;
        }
        if (invalidRequirement) errors.push('部分项目依赖无法识别');
      }
    }

    const poetryDependencies = poetry?.dependencies;
    if (poetryDependencies !== undefined) {
      if (!isTomlTable(poetryDependencies)) errors.push('Poetry 依赖不是表');
      else {
        let invalidPoetry = false;
        for (const [name, spec] of Object.entries(poetryDependencies)) {
          if (name.toLowerCase() === 'python') continue;
          if (/^[A-Za-z0-9_.-]+$/.test(name) && poetrySpec(spec)) poetryDeps.push(name);
          else invalidPoetry = true;
        }
        if (invalidPoetry) errors.push('部分 Poetry 依赖无法识别');
      }
    }
    if (poetryDeps.some(indexedKey) || (projectDeps.length && poetryDeps.length)) {
      const positions = declarationPositions(text, [
        { id: 'project', path: ['project'], names: projectDeps.length ? ['dependencies'] : [] },
        { id: 'poetry', path: ['tool', 'poetry', 'dependencies'], names: poetryDeps },
      ]);
      if (!positions) errors.push('无法核对项目依赖的声明顺序');
      else {
        const order = positions.get('poetry');
        poetryDeps.sort((a, b) => order.get(a) - order.get(b));
        if (order.get(poetryDeps[0]) < positions.get('project').get('dependencies')) {
          result.push(...poetryDeps, ...projectDeps);
        } else result.push(...projectDeps, ...poetryDeps);
      }
    } else result.push(...projectDeps, ...poetryDeps);
    return { name: manifestName(project?.name) ?? manifestName(poetry?.name), errors };
  });
}

function parseCargoToml(text, deps) {
  return readTomlManifest(text, deps, 'Cargo.toml', (doc, result) => {
    const errors = [];
    let invalidSpec = false;
    let inherited = false;
    const declarations = [];
    if (doc.package !== undefined && !isTomlTable(doc.package)) errors.push('package 声明不是表');
    // Existing rule-work-order fingerprints are based on the observed
    // dependency sequence. Keep the order of the original Cargo tables.
    for (const [field, table] of Object.entries(doc)) {
      if (!cargoFields.includes(field)) continue;
      if (!isTomlTable(table)) { errors.push(`${field} 不是依赖表`); continue; }
      for (const [name, spec] of Object.entries(table)) {
        if (isTomlTable(spec) && spec.workspace === true) { inherited = true; continue; }
        const recognized = typeof spec === 'string' ? Boolean(spec.trim()) : isTomlTable(spec) &&
          ['version', 'path', 'git'].some(key => typeof spec[key] === 'string' && spec[key].trim());
        if (/^[A-Za-z0-9_-]+$/.test(name) && recognized) declarations.push({ field, name });
        else invalidSpec = true;
      }
    }
    if (declarations.some(({ name }) => indexedKey(name))) {
      const positions = declarationPositions(text, cargoFields.map(field => ({
        id: field, path: [field], names: declarations.filter(entry => entry.field === field).map(entry => entry.name),
      })));
      if (!positions) errors.push('无法核对 Cargo 依赖的声明顺序');
      else {
        const position = entry => positions.get(entry.field).get(entry.name);
        result.push(...declarations.sort((a, b) => position(a) - position(b)).map(entry => entry.name));
      }
    } else result.push(...declarations.map(entry => entry.name));
    if (invalidSpec) errors.push('部分 Cargo 依赖无法识别');
    // Targets and other members are not expanded by this local package scan.
    const members = doc.workspace?.members;
    if (doc.workspace !== undefined && !isTomlTable(doc.workspace) ||
        members !== undefined && !Array.isArray(members)) errors.push('workspace 声明无法读取');
    if (inherited || (Array.isArray(members) && members.length > 0)) {
      errors.push('workspace 依赖尚未展开');
    }
    if (doc.target !== undefined && !isTomlTable(doc.target)) errors.push('目标平台声明不是表');
    if (isTomlTable(doc.target) && Object.values(doc.target).some(hasCargoDependencyTable)) {
      errors.push('目标平台依赖尚未展开');
    }
    return { name: manifestName(doc.package?.name), errors };
  });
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
    const { text, tooLarge, symlink, readError } = readTextIfSmall(path.join(localPath, filename), filename.endsWith('.toml'));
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
  const label = total === null ? `已读取 ${dependencies.length} 项，结果已截断（依赖范围未知）` : `${total} 项`;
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
