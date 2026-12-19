import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentEngine } from '../../agent-engine.js';
import { createBridge } from '../../../glance-github/github-bridge.mjs';
import { validateBridgePayload } from '../../dashboard-data.js';

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-beta-mock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('legacy external MCP helpers and dormant engine parts search are removed while self-check stays', (t) => {
  const engine = new AgentEngine(scratch(t));
  for (const name of ['huntParts', 'getMcpConfig', 'saveMcpServer', 'deleteMcpServer', 'probeMcpServer', 'callMcpTool']) {
    assert.equal(name in engine, false, name);
  }
  assert.equal(typeof engine.probeWorkbenchMcp, 'function');
  assert.equal(typeof engine.getOutboundMcpSnippet, 'function');
});

test('stale and truncated patrol preserve last successful patrol time', async (t) => {
  const engine = new AgentEngine(scratch(t));
  engine.writeUsage({ date: new Date().toISOString().slice(0, 10), calls: 0, lastPatrolAt: '2026-01-01T00:00:00Z' });
  await engine.runDeepPatrol({ stale: true }, false);
  await engine.runDeepPatrol({ truncated: true }, false);
  assert.equal(engine.readUsage().lastPatrolAt, '2026-01-01T00:00:00Z');
});

test('parts payload validation rejects malformed data and distinguishes genuine empty from valid results', () => {
  for (const bad of [{}, { effectiveQuery: 'markdown' }, { effectiveQuery: 'markdown', items: 'bad' }, { effectiveQuery: 'markdown', items: [null] }]) {
    assert.throws(() => validateBridgePayload('parts', bad), /数据格式错误/);
  }
  assert.deepEqual(validateBridgePayload('parts', { effectiveQuery: 'markdown', items: [] }), { effectiveQuery: 'markdown', items: [] });
  const result = validateBridgePayload('parts', {
    effectiveQuery: 'markdown',
    items: [{
      fullName: 'sample/component',
      url: 'https://example.invalid/component',
      description: 'Example',
      language: 'JavaScript',
      stars: 1,
      starsText: '1',
      updatedText: '刚刚',
      licenseName: 'MIT',
      safeLicense: true,
      activeRecently: true,
      alreadyStarred: false,
    }],
  });
  assert.equal(result.items[0].fullName, 'sample/component');
  assert.equal(result.items[0].description, 'Example');
  assert.throws(() => validateBridgePayload('parts', { effectiveQuery: 'markdown', items: [{}] }), /数据格式错误/);
});

test('malformed upstream parts data must not be converted to a genuine empty collection', async () => {
  let calls = 0;
  const bridge = createBridge({ initialOwner: 'sample', runGhJson: async (args) => {
    if (!String(args[1] || '').startsWith('search/repositories?')) return [];
    return ++calls === 1 ? null : { items: [] };
  } });
  await assert.rejects(bridge.searchParts({ query: 'markdown' }), /配件列表格式错误/);
  const genuinelyEmpty = createBridge({ initialOwner: 'sample', runGhJson: async (args) => {
    if (String(args[1] || '').startsWith('search/repositories?')) return { items: [] };
    return [];
  } });
  assert.deepEqual((await genuinelyEmpty.searchParts({ query: 'markdown' })).items, []);
});
