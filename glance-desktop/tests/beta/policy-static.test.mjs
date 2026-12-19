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
  assert.match(policy, /allowModels: true/);
  assert.match(policy, /allowDualGate: false/);
  assert.doesNotMatch(policy, /process\.env/);
  assert.match(source('write-guard.js'), /beta\.allowGitHubWrites && allowWrites === true/);
  const bridge = source('../glance-github/github-bridge.mjs');
  assert.match(bridge, /if \(!beta\.allowGitHubWrites\)[\s\S]*?new WriteAuthorizationError[\s\S]*?throw error/);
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
test('standalone MCP exits before local record resolution', () => {
  const mcp = source('workbench-mcp.mjs');
  const gate = mcp.indexOf("require('./beta-policy.js').allowMcp");
  assert.ok(gate >= 0 && gate < mcp.indexOf('const USER_DATA_DIR'));
  assert.match(mcp, /process\.exit\(1\)/);
});

test('Beta guard logging does not append to the separate legacy audit archive', () => {
  const main = source('main.js');
  const bridge = source('../glance-github/github-bridge.mjs');
  assert.doesNotMatch(main, /new AuditLog\(path.join\(userDataDir, 'audit-beta-safety'\)\)/);
  assert.match(bridge, /new AuditLog\(join\(userDataDir, 'audit-beta-safety'\)\)/);
});
