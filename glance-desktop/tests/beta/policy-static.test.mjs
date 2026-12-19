import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source = (name) => fs.readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
test('fixed Beta policy disables GitHub writes and MCP while enabling safe model use', () => {
  const policy = source('beta-policy.js');
  assert.match(policy, /Object\.freeze/);
  assert.match(policy, /readOnly: true/);
  assert.match(policy, /allowGitHubWrites: false/);
  assert.match(policy, /allowMcp: false/);
  assert.match(policy, /allowOutboundReadOnlyMcp: true/);
  assert.match(policy, /allowModels: true/);
  assert.match(policy, /allowDualGate: false/);
  assert.doesNotMatch(policy, /process\.env/);
  const agent = source('agent-engine.js');
  assert.doesNotMatch(agent, /beta\.allowMcp|async huntParts\(|readMcpServers|writeMcpServers/);
  assert.match(agent, /async probeWorkbenchMcp\(/);
  const main = source('main.js');
  for (const channel of ['get-mcp-config', 'save-mcp-server', 'delete-mcp-server', 'probe-mcp-server', 'call-mcp-tool']) {
    assert.doesNotMatch(main, new RegExp(`handle\\('workbench:${channel}'`));
  }
  const mcpClient = source('mcp-client.js');
  assert.match(mcpClient, /function createRpcFramer/);
  assert.match(mcpClient, /function runMcpSession/);
  assert.doesNotMatch(mcpClient, /KNOWN_MCP_COMMANDS|detectLocalMcpCandidates|probeMcpServer|callMcpTool|findExecutable/);
  assert.equal(fs.existsSync(new URL('../../write-guard.js', import.meta.url)), false);
  const bridge = source('../glance-github/github-bridge.mjs');
  assert.match(bridge, /const WRITE_PATHS = new Set\(/);
  assert.match(bridge, /if \(WRITE_PATHS\.has\(reqUrl\.pathname\)\)[\s\S]*?auditDeniedWriteRequest[\s\S]*?code: 'WRITE_FORBIDDEN'/);
  assert.match(bridge, /const enforceSessionToken = true/);
});
test('all desktop IPC uses a trusted top-frame wrapper', () => {
  const main = source('main.js');
  assert.equal((main.match(/ipcMain\.handle\(/g) || []).length, 1);
  assert.equal((main.match(/ipcMain\.on\(/g) || []).length, 1);
  assert.match(main, /isTrustedRenderer\(event, mainWindow, RENDERER_INDEX\)/);
  assert.match(source('ipc-session.js'), /event\.senderFrame !== window\.webContents\.mainFrame/);
  assert.match(source('ipc-session.js'), /fs\.realpathSync\.native\(fileURLToPath\(url\)\)/);
  assert.match(source('ipc-session.js'), /actual === expected/);
});
test('standalone outbound MCP gates on the dedicated read-only policy before local record resolution', () => {
  const mcp = source('workbench-mcp.mjs');
  const gate = mcp.indexOf('policy.allowOutboundReadOnlyMcp');
  assert.ok(gate >= 0 && gate < mcp.indexOf('const USER_DATA_DIR'));
  assert.match(mcp, /process\.exit\(1\)/);
  assert.doesNotMatch(mcp, /WORKBENCH_SESSION_TOKEN/);
  assert.doesNotMatch(mcp, /saveAccountRepoMeta/);
  assert.doesNotMatch(mcp, /workbench_save_repo_note/);
  assert.doesNotMatch(mcp, /workbench_get_gate_history/);
});

test('Beta guard logging does not append to the separate legacy audit archive', () => {
  const main = source('main.js');
  const bridge = source('../glance-github/github-bridge.mjs');
  assert.doesNotMatch(main, /new AuditLog\(path.join\(userDataDir, 'audit-beta-safety'\)\)/);
  assert.match(bridge, /new AuditLog\(join\(userDataDir, 'audit-beta-safety'\)\)/);
});
