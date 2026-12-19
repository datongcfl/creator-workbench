const { spawn } = require('child_process');
const { killProcessTree, resolveSafeCommand } = require('./process-utils');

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

    let launch;
    try {
      launch = resolveSafeCommand(command, args);
    } catch (err) {
      reject(err);
      return;
    }

    const childEnv = { ...process.env, ...extraEnv, ...launch.env };
    // Never forward the bridge session token to MCP child processes.
    delete childEnv.WORKBENCH_SESSION_TOKEN;
    const child = spawn(launch.command, launch.args, {
      env: childEnv,
      windowsHide: true,
      shell: false,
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

module.exports = {
  createRpcFramer,
  runMcpSession,
};
