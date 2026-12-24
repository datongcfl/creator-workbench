import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const desktopDir = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const read = (name) => fs.readFileSync(path.join(desktopDir, name), 'utf8');
const { isBetaInvokeAllowed } = require('../../beta-ipc.js');

test('M4 IPC surface has exactly 39 invoke channels, no dormant handlers and onAiActivity symmetric across beta-ipc, preload, main and types', () => {
  const betaText = read('beta-ipc.js');
  const setSlice = betaText.slice(betaText.indexOf('const invokeChannels = new Set(['), betaText.indexOf('].map((name)'));
  const betaChannels = [...setSlice.matchAll(/'([a-z0-9-]+)'/g)].map((match) => match[1]);
  const betaSet = new Set(betaChannels);
  assert.equal(betaChannels.length, 39);
  assert.equal(betaSet.size, 39);
  for (const channel of ['cancel-ai-run', 'get-ai-traces', 'get-ai-trace-detail', 'get-outbound-mcp-info', 'probe-workbench-mcp', 'get-build-info', 'check-repo-version']) {
    assert.equal(betaSet.has(channel), true, channel);
    assert.equal(isBetaInvokeAllowed(`workbench:${channel}`), true, channel);
  }

  const preloadText = read('preload.js');
  const preloadChannels = [...preloadText.matchAll(/ipcRenderer\.invoke\('workbench:([^']+)'/g)].map((match) => match[1]);
  assert.equal(preloadChannels.length, 39);
  assert.deepEqual(new Set(preloadChannels), betaSet);
  assert.match(preloadText, /ipcRenderer\.on\('workbench:ai-activity', listener\)/);
  assert.match(preloadText, /onAiActivity: \(callback\) => \{[\s\S]*?ipcRenderer\.removeListener\('workbench:ai-activity', listener\)/);

  const mainText = read('main.js');
  const mainChannels = [...mainText.matchAll(/handle\('workbench:([^']+)'/g)].map((match) => match[1]);
  for (const channel of betaSet) assert.ok(mainChannels.includes(channel), `main missing ${channel}`);
  assert.equal(mainText.split("webContents.send('workbench:ai-activity'").length - 1, 1);
  assert.match(mainText, /function emitAiActivity\(payload\)/);
  assert.match(mainText, /beginAiRun\(/);
  assert.match(mainText, /finishAiRun\(/);

  const disabledChannels = mainChannels.filter((channel) => !betaSet.has(channel));
  assert.equal(disabledChannels.length, 0);
  for (const channel of [
    'get-mcp-config', 'save-mcp-server', 'delete-mcp-server', 'probe-mcp-server', 'call-mcp-tool',
    'get-repo-context', 'get-gate-config', 'run-gate', 'abort-gate', 'save-gate-decision', 'delete-gate-history',
    'approve-inbox-item', 'reject-inbox-item', 'create-github-issue', 'toggle-star-part',
  ]) {
    assert.equal(mainChannels.includes(channel), false, channel);
    assert.equal(isBetaInvokeAllowed(`workbench:${channel}`), false, channel);
  }

  const preloadMethods = [...preloadText.matchAll(/^  ([A-Za-z0-9_]+):/gm)].map((match) => match[1]);
  const typesText = read('renderer/src/types.ts');
  const apiSlice = typesText.slice(typesText.indexOf('export interface WorkbenchAPI'), typesText.indexOf('declare global'));
  const typeMethods = [...apiSlice.matchAll(/^  ([A-Za-z0-9_]+):/gm)].map((match) => match[1]);
  assert.equal(preloadMethods.length, 58);
  assert.equal(typeMethods.length, 58);
  assert.deepEqual(new Set(preloadMethods), new Set(typeMethods));
  assert.ok(typeMethods.includes('onScheduledDashboard'));
  assert.match(preloadText, /onScheduledDashboard: \(callback\) => \{[\s\S]*?ipcRenderer\.on\('workbench:scheduled-dashboard', listener\);[\s\S]*?ipcRenderer\.removeListener\('workbench:scheduled-dashboard', listener\)/);
  assert.equal(mainText.split("webContents.send('workbench:scheduled-dashboard'").length - 1, 1);
  assert.equal(isBetaInvokeAllowed('workbench:scheduled-dashboard'), false, 'notification does not expose any new IPC call');
  for (const method of ['onAiActivity', 'cancelAiRun', 'getAiTraces', 'getAiTraceDetail', 'getOutboundMcpInfo', 'probeWorkbenchMcp', 'getBuildInfo', 'checkRepoVersion']) {
    assert.ok(typeMethods.includes(method), method);
  }
  for (const method of ['getMcpConfig', 'saveMcpServer', 'deleteMcpServer', 'probeMcpServer', 'callMcpTool', 'runGate', 'abortGate', 'saveGateDecision', 'deleteGateHistory']) {
    assert.equal(preloadMethods.includes(method), false, method);
    assert.equal(typeMethods.includes(method), false, method);
  }
  assert.match(typesText, /onAiActivity: \(callback: \(payload: AiActivityPayload\) => void\) => \(\) => void;/);
});
