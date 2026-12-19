import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentEngine } from '../../agent-engine.js';
function scratch(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-beta-mock-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }
test('ordinary parts search calls mocked bridge only even with configured provider', async (t) => {
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, 'ai-models.json'), JSON.stringify({ activeId: 'demo', providers: [{ id: 'demo', kind: 'api', apiKey: 'synthetic-key' }] }));
  const engine = new AgentEngine(dir, 'http://synthetic.invalid', 'synthetic-session');
  let calls = 0; engine.callProvider = async () => { calls++; throw new Error('unexpected provider'); };
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'http://synthetic.invalid/api/parts/search');
    const body = JSON.parse(init.body);
    assert.equal(body.searchTerms, '');
    assert.equal(body.query, 'markdown');
    return { ok: true, status: 200, json: async () => ({ effectiveQuery: 'markdown', items: [{ fullName: 'sample/component', url: 'https://example.invalid/component', stars: 1, starsText: '1', updatedText: '刚刚', licenseName: 'MIT', safeLicense: true, activeRecently: true, alreadyStarred: false }] }) };
  };
  assert.equal((await engine.huntParts('markdown', { name: 'synthetic', description: 'synthetic context' })).mode, 'rule');
  assert.equal(calls, 0);
});
test('stale and truncated patrol preserve last successful patrol time', async (t) => {
  const engine = new AgentEngine(scratch(t));
  engine.writeUsage({ date: new Date().toISOString().slice(0, 10), calls: 0, lastPatrolAt: '2026-01-01T00:00:00Z' });
  await engine.runDeepPatrol({ stale: true }, false);
  await engine.runDeepPatrol({ truncated: true }, false);
  assert.equal(engine.readUsage().lastPatrolAt, '2026-01-01T00:00:00Z');
});
test('parts search rejects bad HTTP 200 payloads and distinguishes genuine empty from valid results', async (t) => {
  const engine = new AgentEngine(scratch(t), 'http://synthetic.invalid');
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const withResponse = (body) => { globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => body }); };
  for (const bad of [{}, { effectiveQuery: 'markdown' }, { effectiveQuery: 'markdown', items: 'bad' }, { effectiveQuery: 'markdown', items: [null] }]) {
    withResponse(bad);
    await assert.rejects(engine.huntParts('markdown'), /数据格式错误/);
  }
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('truncated'); } });
  await assert.rejects(engine.huntParts('markdown'), /有效 JSON/);
  withResponse({ effectiveQuery: 'markdown', items: [] });
  assert.deepEqual(await engine.huntParts('markdown'), { mode: 'rule', effectiveQuery: 'markdown', items: [] });
  withResponse({ effectiveQuery: 'markdown', items: [{ fullName: 'sample/component', url: 'https://example.invalid/component', description: 'Example', language: 'JavaScript', stars: 1, starsText: '1', updatedText: '刚刚', licenseName: 'MIT', safeLicense: true, activeRecently: true, alreadyStarred: false }] });
  const result = await engine.huntParts('markdown');
  assert.equal(result.items[0].fullName, 'sample/component');
  assert.equal(result.items[0].difficulty, '低');
});
test('parts body read times out independently and a subsequent search still works', async (t) => {
  const engine = new AgentEngine(scratch(t), 'http://synthetic.invalid');
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const empty = { effectiveQuery: 'markdown', items: [] };
  let signal;
  let timer;
  t.after(() => clearTimeout(timer));
  globalThis.fetch = async (_url, options) => {
    signal = options.signal;
    return { ok: true, status: 200, json: () => new Promise((resolve) => { timer = setTimeout(() => resolve(empty), 120); }) };
  };
  await assert.rejects(engine.huntParts('markdown', null, { timeoutMs: 20 }), /读取超时/);
  assert.equal(signal.aborted, true);
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => empty });
  assert.deepEqual((await engine.huntParts('markdown')).items, []);
});
test('malformed upstream parts data must not be converted to a genuine empty collection', async () => {
  const { createBridge } = await import('../../../glance-github/github-bridge.mjs');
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
