import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { BRIDGE_HOST, BRIDGE_PORT, accountStoppedMessage, isAccountStoppedMessage, readyMessage, waitForBridgeReady } from '../../bridge-startup.js';
const address = { address: BRIDGE_HOST, port: BRIDGE_PORT };
function child(message) {
  const fake = new EventEmitter();
  queueMicrotask(() => fake.emit('message', message));
  return fake;
}
test('current session and protocol admit the bound loopback listener', async () => {
  assert.equal(readyMessage('demo', { ...address, port: 4783 }), null);
  await waitForBridgeReady(child(readyMessage('current-test-session', address)), 'current-test-session');
});
test('old version or previous session is not ready', async () => {
  const message = readyMessage('previous-test-session', address);
  await assert.rejects(waitForBridgeReady(child(message), 'new-test-session'), { code: 'PROTOCOL_MISMATCH' });
  await assert.rejects(waitForBridgeReady(child({ ...message, protocol: 'retired' }), 'previous-test-session'), { code: 'PROTOCOL_MISMATCH' });
});
test('occupied port and silent startup fail with useful diagnostics', async () => {
  await assert.rejects(waitForBridgeReady(child({ type: 'workbench-bridge-start-error', code: 'EADDRINUSE' }), 'test'), /端口 4782 已被占用/);
  await assert.rejects(waitForBridgeReady(new EventEmitter(), 'test', 15), { code: 'BRIDGE_START_TIMEOUT' });
});

test('background account-stop notice is bound to the same verified session and is distinct from readiness', () => {
  const stop = accountStoppedMessage('current-test-session');
  assert.equal(isAccountStoppedMessage(stop, 'current-test-session'), true);
  assert.equal(isAccountStoppedMessage(stop, 'previous-test-session'), false);
  assert.equal(isAccountStoppedMessage(readyMessage('current-test-session', address), 'current-test-session'), false);
});
