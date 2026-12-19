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
  extractNodeEntryFromCmdShim,
  SAFE_WINDOWS_SHIMS,
};
