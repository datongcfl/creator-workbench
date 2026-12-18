import test from 'node:test';
import assert from 'node:assert/strict';
import { patrolPresentation } from '../../renderer/src/data-status.mjs';
import { startupError } from '../../bridge-startup.js';
test('failed new patrol retains old data but says failure, not completed scan', () => {
  const state=patrolPresentation({findings:[],checkedAt:'2026-01-01T00:00:00Z'},false,'synthetic outage');
  assert.equal(state.state,'failed');
  assert.equal(state.title,'本次巡检失败，保留上次结果');
  assert.equal(state.description,'synthetic outage');
});
test('missing Node instructions name the matching dependency command', () => {
  const text=startupError('ENOENT').message;
  assert.match(text,/node --version/);
  assert.doesNotMatch(text,/git --version/);
});
