import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { recoverStaleLocks, withFileLock, writeJson } = require('../../guarded-json');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lock-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function deadPid() {
  const child = spawn(process.execPath, ['-e', '']);
  const pid = child.pid;
  await new Promise((resolve) => child.once('exit', resolve));
  return pid;
}
function writeOwner(dir, owner) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify(owner));
}

test('recoverStaleLocks removes locks and gates left by a killed writer', async (t) => {
  const dir = scratch(t), file = path.join(dir, 'state.json');
  const pid = await deadPid();
  writeJson(file, { before: true });
  writeOwner(file + '.write-lock', { pid, token: 'dead-lock' });
  writeOwner(file + '.write-lock.gate', { pid, token: 'dead-gate' });
  assert.throws(() => withFileLock(file, () => assert.fail('blocked by dead lock'), { timeoutMs: 120 }), /写入锁/);
  const result = recoverStaleLocks(dir);
  assert.deepEqual(result, { gatesRemoved: 1, locksRemoved: 1 });
  assert.equal(fs.existsSync(file + '.write-lock'), false);
  assert.equal(fs.existsSync(file + '.write-lock.gate'), false);
  writeJson(file, { after: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { after: true });
});

test('recoverStaleLocks removes aged legacy empty gates and unowned locks only', (t) => {
  const dir = scratch(t), file = path.join(dir, 'state.json');
  fs.writeFileSync(file, '{"old":true}');
  const gate = file + '.write-lock.gate';
  const lock = file + '.write-lock';
  fs.mkdirSync(gate); fs.mkdirSync(lock);
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(gate, old, old); fs.utimesSync(lock, old, old);
  assert.deepEqual(recoverStaleLocks(dir), { gatesRemoved: 1, locksRemoved: 1 });
  assert.equal(fs.existsSync(gate), false);
  assert.equal(fs.existsSync(lock), false);
  // Fresh empty directories may belong to a live writer; never guess.
  fs.mkdirSync(gate); fs.mkdirSync(lock);
  assert.deepEqual(recoverStaleLocks(dir), { gatesRemoved: 0, locksRemoved: 0 });
  assert.equal(fs.existsSync(gate), true);
  assert.equal(fs.existsSync(lock), true);
});

test('recoverStaleLocks never removes live ownership or unknown directory contents', (t) => {
  const dir = scratch(t), file = path.join(dir, 'state.json');
  writeOwner(file + '.write-lock', { pid: process.pid, token: 'live' });
  writeOwner(file + '.write-lock.gate', { pid: process.pid, token: 'live-gate' });
  assert.deepEqual(recoverStaleLocks(dir), { gatesRemoved: 0, locksRemoved: 0 });
  assert.equal(fs.existsSync(file + '.write-lock'), true);
  assert.equal(fs.existsSync(file + '.write-lock.gate'), true);
  fs.rmSync(file + '.write-lock', { recursive: true });
  fs.rmSync(file + '.write-lock.gate', { recursive: true });
  writeOwner(file + '.write-lock', { pid: 1, token: 'dead' });
  fs.writeFileSync(path.join(file + '.write-lock', 'unexpected.txt'), 'keep');
  assert.deepEqual(recoverStaleLocks(dir), { gatesRemoved: 0, locksRemoved: 0 });
  assert.equal(fs.readFileSync(path.join(file + '.write-lock', 'unexpected.txt'), 'utf8'), 'keep');
});

test('normal writer releases both the lock and coordinator gate after saving', (t) => {
  const dir = scratch(t), file = path.join(dir, 'state.json');
  writeJson(file, { first: true });
  withFileLock(file, () => {
    writeJson(file, { second: true });
    const lockOwner = JSON.parse(fs.readFileSync(file + '.write-lock/owner.json', 'utf8'));
    assert.equal(lockOwner.pid, process.pid);
    assert.match(lockOwner.token, /^[0-9a-f]{32}$/);
  });
  assert.equal(fs.existsSync(file + '.write-lock'), false);
  assert.equal(fs.existsSync(file + '.write-lock.gate'), false);
});
