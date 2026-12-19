const { createHmac, timingSafeEqual } = require('node:crypto');
const BRIDGE_PROTOCOL = 'creator-workbench-read-only-beta/1';
const BRIDGE_HOST = '127.0.0.1';
const BRIDGE_PORT = 4782;
const BRIDGE_BASE = `http://${BRIDGE_HOST}:${BRIDGE_PORT}`;
const proof = (token) => createHmac('sha256', token).update(`${BRIDGE_PROTOCOL}\n${BRIDGE_BASE}`).digest();
function readyMessage(token, address) {
  if (!token || address?.address !== BRIDGE_HOST || address?.port !== BRIDGE_PORT) return null;
  return { type: 'workbench-bridge-ready', protocol: BRIDGE_PROTOCOL, proof: proof(token).toString('hex') };
}
function isBridgeReady(message, token) {
  return Boolean(token && message?.type === 'workbench-bridge-ready' && message.protocol === BRIDGE_PROTOCOL &&
    typeof message.proof === 'string' && /^[a-f0-9]{64}$/.test(message.proof) &&
    timingSafeEqual(Buffer.from(message.proof, 'hex'), proof(token)));
}
const stopProof = (token) => createHmac('sha256', token).update(`${BRIDGE_PROTOCOL}\naccount-stopped`).digest();
function accountStoppedMessage(token) {
  if (!token) return null;
  return { type: 'workbench-bridge-account-stopped', protocol: BRIDGE_PROTOCOL, proof: stopProof(token).toString('hex') };
}
function isAccountStoppedMessage(message, token) {
  return Boolean(token && message?.type === 'workbench-bridge-account-stopped' && message.protocol === BRIDGE_PROTOCOL &&
    typeof message.proof === 'string' && /^[a-f0-9]{64}$/.test(message.proof) &&
    timingSafeEqual(Buffer.from(message.proof, 'hex'), stopProof(token)));
}
function accountVerificationMessage(token, result) {
  if (!token || typeof result?.verified !== 'boolean') return null;
  const accountId = result.verified ? result.accountId : null;
  const owner = result.verified ? result.owner : null;
  if (result.verified && (typeof accountId !== 'string' || !/^[1-9][0-9]*$/.test(accountId) ||
      typeof owner !== 'string' || !/^[A-Za-z0-9-]+$/.test(owner))) return null;
  const payload = [result.verified, accountId, owner];
  const signature = createHmac('sha256', token).update(BRIDGE_PROTOCOL + '\naccount-verification\n' + JSON.stringify(payload)).digest('hex');
  return { type: 'workbench-bridge-account-verification', protocol: BRIDGE_PROTOCOL, verified: result.verified, accountId, owner, proof: signature };
}
function isAccountVerificationMessage(message, token) {
  if (!message || message.type !== 'workbench-bridge-account-verification' || message.protocol !== BRIDGE_PROTOCOL ||
      typeof message.proof !== 'string' || !/^[a-f0-9]{64}$/.test(message.proof)) return false;
  const expected = accountVerificationMessage(token, message);
  return Boolean(expected && timingSafeEqual(Buffer.from(message.proof, 'hex'), Buffer.from(expected.proof, 'hex')));
}
function startupError(code) {
  if (code === 'EADDRINUSE') return new Error(`工作台端口 ${BRIDGE_PORT} 已被占用。请退出旧版工作台或关闭占用该端口的程序后重试。未连接该程序。`);
  if (code === 'ENOENT') return new Error('未找到 Node.js 24。请安装 Node.js 24，在新开的 PowerShell 中运行 node --version 确认 PATH 可用，再重新启动工作台。');
  const diagnostic = ['PROTOCOL_MISMATCH', 'BRIDGE_START_TIMEOUT', 'BRIDGE_EXITED'].includes(code) ? code : 'BRIDGE_START_FAILED';
  return Object.assign(new Error('未能启动当前会话的只读 Beta 桥接服务。请退出旧版工作台、在 PowerShell 中运行 node --version 检查 Node.js 24 后重试。'), { code: diagnostic });
}
function waitForBridgeReady(child, token, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onError);
      error ? reject(error) : resolve();
    }
    function onMessage(message) {
      if (isAccountStoppedMessage(message, token) || isAccountVerificationMessage(message, token)) return;
      if (message?.type === 'workbench-bridge-start-error') return finish(startupError(message.code || 'BIND_FAILED'));
      finish(isBridgeReady(message, token) ? null : startupError('PROTOCOL_MISMATCH'));
    }
    function onExit() { finish(startupError('BRIDGE_EXITED')); }
    function onError(err) { finish(startupError(err?.code || 'BRIDGE_START_FAILED')); }
    const timer = setTimeout(() => finish(startupError('BRIDGE_START_TIMEOUT')), timeoutMs);
    child.on('message', onMessage).once('exit', onExit).once('error', onError);
  });
}
module.exports = { accountVerificationMessage, isAccountVerificationMessage, accountStoppedMessage, isAccountStoppedMessage, startupError, BRIDGE_PROTOCOL, BRIDGE_HOST, BRIDGE_PORT, BRIDGE_BASE, readyMessage, isBridgeReady, waitForBridgeReady };
