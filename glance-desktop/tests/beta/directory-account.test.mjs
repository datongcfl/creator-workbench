import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { pickFolderForAccount } from '../../account-session.js';
import { createBridge, startBridgeServer } from '../../../glance-github/github-bridge.mjs';

const A = { id: 101, login: 'alpha-synthetic' };
const B = { id: 202, login: 'beta-synthetic' };

async function setup(t) {
  const token = 'directory-operation-synthetic-session';
  let identity = A;
  let ghUserCalls = 0;
  let accountStops = 0;
  const bridge = createBridge({ userDataDir: '', sessionToken: token, onAccountStopped: () => { accountStops++; },
    runGhRaw: async args => {
      assert.deepEqual(args.slice(0, 2), ['api', 'user']);
      ghUserCalls++;
      return JSON.stringify(identity);
    }
  });
  const server = startBridgeServer(bridge, { host: '127.0.0.1', port: 0, sessionToken: token, autoWarmup: false });
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const check = async () => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/whoami`, {
      headers: { 'X-Workbench-Session-Token': token }
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error('Synthetic verification rejected'), { code: data.code });
    return data.accountId;
  };
  return { check, switchAccount: () => { identity = B; }, calls: () => ghUserCalls, stops: () => accountStops };
}

test('one completed directory selection makes exactly two CLI identity calls, one per local boundary', async t => {
  const { check, calls } = await setup(t);
  const folder = await pickFolderForAccount(check, async () => {
    assert.equal(calls(), 1);
    return { canceled: false, filePaths: ['/synthetic/chosen-directory'] };
  });
  assert.equal(folder, '/synthetic/chosen-directory');
  assert.equal(calls(), 2, 'no extra gh api user for the identity-only response');
});

test('a changed CLI identity between opening and receiving the dialog result is still refused', async t => {
  const { check, calls, switchAccount, stops } = await setup(t);
  await assert.rejects(pickFolderForAccount(check, async () => {
    switchAccount();
    return { canceled: false, filePaths: ['/synthetic/chosen-directory'] };
  }), { code: 'GH_ACCOUNT_CHANGED' });
  await assert.rejects(check(), { code: 'GH_ACCOUNT_CHANGED' });
  assert.equal(calls(), 2);
  assert.equal(stops(), 1);
});

test('cancelling the directory picker makes one verification without returning a path', async t => {
  const { check, calls } = await setup(t);
  assert.equal(await pickFolderForAccount(check, async () => ({ canceled: true, filePaths: [] })), null);
  assert.equal(calls(), 1);
});
