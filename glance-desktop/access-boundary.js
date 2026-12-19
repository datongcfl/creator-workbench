const { readBoundMcpAuthorization } = require('./beta-settings');

function liveProcess(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

function effectiveMcpAuthorization(dataDir, diagnostics, policy) {
  const account = diagnostics?.account;
  if (policy.allowOutboundLocalMcpActions !== true || diagnostics?.appRunning !== true ||
      account?.stopped === true || account?.bound !== true ||
      diagnostics.mcpLocalActionsEnabled !== true || !liveProcess(diagnostics.appPid)) return false;
  try { return readBoundMcpAuthorization(dataDir, account.accountId); }
  catch { return false; }
}

module.exports = { effectiveMcpAuthorization };
