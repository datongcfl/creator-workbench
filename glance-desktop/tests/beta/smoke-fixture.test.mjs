import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createFakeGh } from '../../scripts/smoke-beta-fixture.mjs';

test('synthetic gh distinguishes no connectivity from successful empty responses', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-beta-test-'));
  try {
    const setPhase = phase => writeFileSync(join(dir, 'fixture-state'), phase);
    const gh = createFakeGh(dir);
    const repos = ['api', 'user/repos?affiliation=owner'];
    const identity = ['api', 'user', '--jq', '.login'];
    setPhase('offline');
    assert.match(await gh(['--version']), /synthetic/);
    await assert.rejects(gh(repos), /offline/i);
    await assert.rejects(gh(identity), /offline/i);
    setPhase('empty');
    assert.deepEqual(JSON.parse(await gh(repos)), []);
    assert.deepEqual(JSON.parse(await gh(['api', 'search/issues?q=synthetic'])), { items: [], total_count: 0 });
    assert.deepEqual(JSON.parse(await gh(identity)), { id: 101, login: 'synthetic-beta' });
    await assert.rejects(gh(['version']), /not provided/i);
    setPhase('offline');
    await assert.rejects(gh(repos), /offline/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
