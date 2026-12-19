const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function killProcessTree(child) {
  if (!child) return;
  try {
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
  } catch {
    // Ignore stream destroy error
  }
  try {
    if (process.platform === 'win32' && child.pid) {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 3000,
      });
    }
  } catch {
    // Ignore taskkill error
  }
  try {
    child.kill('SIGKILL');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignore kill error
    }
  }
}

// Only known CLI / MCP command shims may be resolved through a wrapper file.
const SAFE_WINDOWS_SHIMS = new Set([
  'agy', 'codex', 'claude', 'gemini', 'aider', 'ollama',
  'firecrawl', 'mcp-server-github', 'playwright-mcp', 'chrome-devtools-mcp', 'steppage-mcp',
]);

function selectExecutableCandidate(candidates, platform = process.platform) {
  const list = (Array.isArray(candidates) ? candidates : [])
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  if (platform !== 'win32') return list[0] || null;
  const exe = list.find((candidate) => /\.exe$/i.test(candidate));
  if (exe) return exe;
  return list.find((candidate) => {
    if (!/\.(?:cmd|bat)$/i.test(candidate)) return false;
    const stem = path.win32.basename(candidate).replace(/\.(?:cmd|bat)$/i, '').toLowerCase();
    return SAFE_WINDOWS_SHIMS.has(stem);
  }) || null;
}

function findExecutable(cmd) {
  const raw = String(cmd || '').trim();
  if (!raw) return null;
  if (path.isAbsolute(raw)) {
    try {
      if (fs.statSync(raw).isFile()) return raw;
    } catch {
      return null;
    }
    return null;
  }
  if (/[\\/]/.test(raw)) return null;
  const probe = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const out = execFileSync(probe, [raw], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2500,
      windowsHide: true,
      shell: false,
    });
    return selectExecutableCandidate(out.split(/\r?\n/), process.platform);
  } catch {
    return null;
  }
}

function extractNodeEntryFromCmdShim(shimPath) {
  let text;
  try {
    text = fs.readFileSync(shimPath, 'utf8');
  } catch {
    return null;
  }
  if (text.length > 64 * 1024) return null;
  const pattern = /(?:%~dp0|%dp0%)\\?([^"\r\n]+?\.(?:m?js|cjs))/gi;
  const realShimDir = fs.realpathSync(path.dirname(shimPath));
  const allowedRoots = [
    path.join(realShimDir, 'node_modules'),
    path.join(path.dirname(realShimDir), 'node_modules'),
  ].map((root) => root.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '') + '/');
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const relative = match[1].trim().replace(/\\/g, '/');
    if (!relative) continue;
    const target = path.resolve(path.dirname(shimPath), relative);
    let realTarget;
    try {
      realTarget = fs.realpathSync(target);
      if (!fs.statSync(realTarget).isFile()) continue;
    } catch {
      continue;
    }
    const normalized = realTarget.replace(/\\/g, '/').toLowerCase();
    if (!allowedRoots.some((root) => normalized.startsWith(root))) continue;
    return target;
  }
  return null;
}

function nativeAllowedRootsForShim(shimPath) {
  const realShimDir = fs.realpathSync(path.dirname(shimPath));
  return [
    path.join(realShimDir, 'node_modules'),
    path.join(path.dirname(realShimDir), 'node_modules'),
  ].map((root) => root.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '') + '/');
}

function isWithinAllowedRoots(realTarget, allowedRoots) {
  const normalized = realTarget.replace(/\\/g, '/').toLowerCase();
  return allowedRoots.some((root) => normalized.startsWith(root));
}

function findPackageRootFromEntry(entryPath, expectedNames) {
  let dir = path.dirname(entryPath);
  for (let depth = 0; depth < 6; depth += 1) {
    const pkgFile = path.join(dir, 'package.json');
    try {
      if (fs.statSync(pkgFile).isFile()) {
        const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
        if (pkg && expectedNames.includes(String(pkg.name || ''))) return dir;
      }
    } catch {
      // Keep walking up until the package root is found.
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function codexNativeTriples() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  return [triple];
}

// Reserved per-CLI native resolvers. npm wrappers for Rust/Go binaries launch
// the real .exe through bin/*.js, which can create a visible console window on
// Windows; resolving the native binary lets windowsHide apply to it directly.
const NATIVE_CLI_RESOLVERS = {
  codex({ packageRoot, nodeModulesDir, allowedRoots }) {
    const candidates = [packageRoot];
    const scopeDir = nodeModulesDir ? path.join(nodeModulesDir, '@openai') : null;
    if (scopeDir) {
      try {
        for (const name of fs.readdirSync(scopeDir)) {
          if (/^codex-win32-/i.test(name)) candidates.push(path.join(scopeDir, name));
        }
      } catch {
        // Sibling native packages are optional.
      }
    }
    for (const root of candidates) {
      for (const triple of codexNativeTriples()) {
        const exeCandidates = [
          path.join(root, 'vendor', triple, 'bin', 'codex.exe'),
          path.join(root, 'vendor', triple, 'codex', 'bin', 'codex.exe'),
          path.join(root, 'vendor', triple, 'codex', 'codex.exe'),
          path.join(root, 'vendor', triple, 'codex.exe'),
        ];
        for (const exe of exeCandidates) {
          let realExe;
          try {
            realExe = fs.realpathSync(exe);
            if (!fs.statSync(realExe).isFile()) continue;
          } catch {
            continue;
          }
          if (!isWithinAllowedRoots(realExe, allowedRoots)) continue;
          const vendorPathDirs = [
            path.join(root, 'vendor', triple, 'codex-path'),
            path.join(root, 'vendor', triple, 'bin'),
            path.join(root, 'vendor', triple, 'path'),
            path.join(root, 'vendor', triple, 'codex'),
          ].filter((dir) => {
            try { return fs.statSync(dir).isDirectory(); } catch { return false; }
          });
          const env = {};
          if (vendorPathDirs.length) {
            env.PATH = [...vendorPathDirs, process.env.PATH || ''].filter(Boolean).join(path.delimiter);
          }
          return { nativeExe: realExe, env };
        }
      }
    }
    return null;
  },
  claude() { return null; },
  gemini() { return null; },
  agy() { return null; },
};

function nodeModulesDirForPackageRoot(packageRoot) {
  const parentDir = path.dirname(packageRoot);
  return path.basename(parentDir).startsWith('@') ? path.dirname(parentDir) : parentDir;
}

function resolveKnownNativeCliFromShim(shimPath, stem) {
  if (process.platform !== 'win32') return null;
  const name = String(stem || '').toLowerCase();
  if (!SAFE_WINDOWS_SHIMS.has(name)) return null;
  const resolver = NATIVE_CLI_RESOLVERS[name];
  if (typeof resolver !== 'function') return null;
  let allowedRoots;
  try {
    allowedRoots = nativeAllowedRootsForShim(shimPath);
  } catch {
    return null;
  }
  const entry = extractNodeEntryFromCmdShim(shimPath);
  if (!entry) return null;
  const expectedNames = name === 'codex'
    ? ['@openai/codex', 'codex']
    : [name];
  const packageRoot = findPackageRootFromEntry(entry, expectedNames);
  if (!packageRoot) return null;
  const nodeModulesDir = nodeModulesDirForPackageRoot(packageRoot);
  try {
    return resolver({ packageRoot, nodeModulesDir, allowedRoots, entryPath: entry });
  } catch {
    return null;
  }
}

function resolveSafeCommand(command, args = []) {
  const raw = String(command || '').trim();
  if (!raw) throw new Error('命令不能为空');
  const resolved = findExecutable(raw);
  if (!resolved) throw new Error(`未找到可执行命令：${raw}`);
  if (/\.(?:cmd|bat)$/i.test(resolved)) {
    if (process.platform !== 'win32') throw new Error('拒绝在当前平台启动批处理包装命令');
    const stem = path.basename(resolved).replace(/\.(?:cmd|bat)$/i, '').toLowerCase();
    if (!SAFE_WINDOWS_SHIMS.has(stem)) {
      throw new Error('出于安全原因，拒绝启动未列入白名单的批处理包装命令');
    }
    const native = resolveKnownNativeCliFromShim(resolved, stem);
    if (native) {
      return {
        command: native.nativeExe,
        args: [...args],
        env: native.env || {},
        resolvedPath: native.nativeExe,
      };
    }
    const entry = extractNodeEntryFromCmdShim(resolved);
    if (!entry) {
      throw new Error('无法安全解析批处理包装命令的 Node 入口，已拒绝启动');
    }
    return {
      command: process.execPath,
      args: [entry, ...args],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      resolvedPath: resolved,
    };
  }
  if (/\.ps1$/i.test(resolved)) {
    throw new Error('出于安全原因，拒绝启动 PowerShell 包装脚本');
  }
  return { command: resolved, args: [...args], env: {}, resolvedPath: resolved };
}

module.exports = {
  killProcessTree,
  findExecutable,
  selectExecutableCandidate,
  resolveSafeCommand,
  resolveKnownNativeCliFromShim,
  nodeModulesDirForPackageRoot,
  extractNodeEntryFromCmdShim,
  SAFE_WINDOWS_SHIMS,
};
