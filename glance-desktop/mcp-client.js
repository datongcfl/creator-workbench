const { spawn, execFileSync } = require('child_process');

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

const KNOWN_MCP_COMMANDS = [
  {
    id: 'mcp-server-github',
    name: 'GitHub 官方 MCP',
    command: 'mcp-server-github',
    args: [],
    desc: '读写 GitHub 仓库、PR、Issue 与代码检索',
  },
  {
    id: 'playwright-mcp',
    name: 'Playwright 浏览器 MCP',
    command: 'playwright-mcp',
    args: [],
    desc: '自动化操作浏览器页面、截图与表单测试',
  },
  {
    id: 'chrome-devtools-mcp',
    name: 'Chrome DevTools MCP',
    command: 'chrome-devtools-mcp',
    args: [],
    desc: '网页调试、DOM 检查、网络与性能分析',
  },
  {
    id: 'steppage-mcp',
    name: 'Steppage MCP',
    command: 'steppage-mcp',
    args: [],
    desc: '多步骤页面操作与自动化辅助',
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl 网页抓取',
    command: 'firecrawl',
    args: ['mcp'],
    desc: '网页抓取、全站爬取与 Markdown 提取',
  },
];

function findExecutable(cmd) {
  const probe = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const out = execFileSync(probe, [cmd], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2500,
    });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

function detectLocalMcpCandidates() {
  const found = [];
  for (const item of KNOWN_MCP_COMMANDS) {
    const resolved = findExecutable(item.command);
    if (resolved) {
      found.push({
        ...item,
        resolvedPath: resolved,
      });
    }
  }
  return found;
}

function createRpcFramer(onMessage) {
  let buffer = Buffer.alloc(0);

  return (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);

    while (buffer.length > 0) {
      const headerMatch = buffer.toString('utf8', 0, Math.min(buffer.length, 256));
      if (/^Content-Length:\s*\d+/i.test(headerMatch)) {
        const sepIdx = buffer.indexOf('\r\n\r\n');
        const sepLen = sepIdx >= 0 ? 4 : 2;
        const altIdx = sepIdx >= 0 ? sepIdx : buffer.indexOf('\n\n');
        if (altIdx < 0) return;
        const header = buffer.slice(0, altIdx).toString('utf8');
        const lenMatch = header.match(/Content-Length:\s*(\d+)/i);
        if (!lenMatch) {
          buffer = buffer.slice(altIdx + sepLen);
          continue;
        }
        const bodyLen = Number(lenMatch[1]);
        const totalEnd = altIdx + sepLen + bodyLen;
        if (buffer.length < totalEnd) return;
        const bodyText = buffer.slice(altIdx + sepLen, totalEnd).toString('utf8');
        buffer = buffer.slice(totalEnd);
        try {
          onMessage(JSON.parse(bodyText));
        } catch {
          // Ignore malformed JSON chunk
        }
      } else {
        const nlIdx = buffer.indexOf('\n');
        if (nlIdx < 0) return;
        const line = buffer.slice(0, nlIdx).toString('utf8').trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!line || !line.startsWith('{')) continue;
        try {
          onMessage(JSON.parse(line));
        } catch {
          // Ignore non-JSON log lines on stdout
        }
      }
    }
  };
}

function runMcpSession(serverConfig, actionFn, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const command = String(serverConfig.command || '').trim();
    const args = Array.isArray(serverConfig.args) ? serverConfig.args.map(String) : [];
    const extraEnv = serverConfig.env && typeof serverConfig.env === 'object' ? serverConfig.env : {};

    if (!command) {
      reject(new Error('MCP 命令不能为空'));
      return;
    }

    const useShell = process.platform === 'win32';
    const spawnCmd =
      useShell && /\s/.test(command) && !command.startsWith('"') ? `"${command}"` : command;
    const finalArgs = useShell
      ? args.map((a) => (/\s/.test(a) && !a.startsWith('"') ? `"${a}"` : a))
      : args;

    const child = spawn(spawnCmd, finalArgs, {
      env: { ...process.env, ...extraEnv },
      windowsHide: true,
      shell: useShell,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    let reqId = 1;
    const pending = new Map();
    let stderrTail = '';

    const timer = setTimeout(() => {
      finish(new Error(`MCP 连接超时 (${timeoutMs}ms)${stderrTail ? `: ${stderrTail.slice(0, 160)}` : ''}`));
    }, timeoutMs);

    function finish(err, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const { rej } of pending.values()) {
        try {
          rej(err || new Error('MCP 会话已关闭'));
        } catch {
          // Ignore
        }
      }
      pending.clear();
      try {
        child.stdin?.end();
      } catch {
        // Ignore
      }
      killProcessTree(child);
      try {
        child.unref();
      } catch {
        // Ignore
      }
      if (err) reject(err);
      else resolve(result);
    }

    function sendRequest(method, params = {}) {
      return new Promise((res, rej) => {
        const id = reqId++;
        pending.set(id, { res, rej });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    }

    function sendNotification(method, params = {}) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    }

    const feed = createRpcFramer((msg) => {
      if (msg && msg.id !== undefined && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) {
          rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          res(msg.result);
        }
      }
    });

    child.stdout.on('data', feed);
    child.stderr.on('data', (d) => {
      stderrTail = `${stderrTail}${d.toString('utf8')}`.slice(-400);
    });
    child.on('error', (err) => finish(err));
    child.on('exit', (code) => {
      if (!settled) {
        finish(new Error(`MCP 进程提前退出 (code ${code})${stderrTail ? `: ${stderrTail.slice(0, 160)}` : ''}`));
      }
    });

    (async () => {
      const initResult = await sendRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'creator-workbench', version: '1.1.0' },
      });
      sendNotification('notifications/initialized', {});
      const out = await actionFn({ sendRequest, initResult });
      finish(null, out);
    })().catch((err) => finish(err));
  });
}

async function probeMcpServer(serverConfig) {
  const start = Date.now();
  try {
    const out = await runMcpSession(serverConfig, async ({ sendRequest, initResult }) => {
      const toolsRes = await sendRequest('tools/list', {});
      const tools = Array.isArray(toolsRes?.tools) ? toolsRes.tools : [];
      return {
        ok: true,
        latencyMs: Date.now() - start,
        serverInfo: initResult?.serverInfo || null,
        toolCount: tools.length,
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description || '',
        })),
      };
    });
    return out;
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      toolCount: 0,
      tools: [],
      error: err?.message || 'MCP 探测失败',
    };
  }
}

async function callMcpTool(serverConfig, toolName, toolArgs = {}, timeoutMs = 12000) {
  return runMcpSession(
    serverConfig,
    async ({ sendRequest }) => {
      return sendRequest('tools/call', { name: toolName, arguments: toolArgs });
    },
    timeoutMs,
  );
}

module.exports = {
  findExecutable,
  detectLocalMcpCandidates,
  probeMcpServer,
  callMcpTool,
};
