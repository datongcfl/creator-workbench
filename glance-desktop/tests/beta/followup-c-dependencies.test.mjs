import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { scanLocalRepository } from '../../repo-local-scanner.js';
import { savePatrolPolicy } from '../../account-memory.js';
import { generatePatrolJobs } from '../../patrol-planner.js';
import { huntPartsWithMemory } from '../../parts-advisor.js';

const gitRunner = async () => '';
const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-followup-c-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repoDir = join(dir, 'repo'); mkdirSync(repoDir);
  return { dir, repoDir };
};
const scanRepository = path => scanLocalRepository(path, { gitRunner });
const repoKey = 'repo:201';
const repo = { id: 201, name: 'dependency-fixture' };
const report = { checkedAt: '2026-12-20T00:00:00.000Z', findings: [] };
const patrol = async (dir, repoDir, extra = {}) => {
  savePatrolPolicy(dir, '61', repoKey, { enabled: true, scopes: ['deps'] });
  return generatePatrolJobs({ userDataDir: dir, accountId: '61', repos: [repo],
    repoMeta: { [repoKey]: { localPath: repoDir } }, report, scanRepository, ...extra });
};
const dependencies = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [`dep-${String(i + 1).padStart(2, '0')}`, '1']));
const npmManifest = (repoDir, n, extras = {}) => writeFileSync(join(repoDir, 'package.json'), JSON.stringify({ name: 'fixture', dependencies: dependencies(n), ...extras }));

test('R07 TOML uses only real dependency array values, not quoted inline comments or other values', async (t) => {
  const { dir, repoDir } = scratch(t);
  const toml = [
    '[project] # comment after table header',
    'name = "fixture"',
    'description = """',
    'dependencies = ["not-a-dependency"]',
    '[tool.poetry.dependencies]',
    'not-a-table = "1"',
    '"""',
    'dependencies = [ # "fake-on-start"',
    '  "requests>=2", # "fake-on-line" and ]',
    '  "demo @ https://example.invalid/sample#sha256=abc",',
    '  "pydantic[email]>=2; python_version >= \'3.10\'",',
    '  \'literal @ https://example.invalid/a#fragment\',',
    '  "uvicorn[standard]>=0.1", # "fake-extra"',
    '] # "fake-on-close"',
    '[tool.poetry.dependencies] # mixed supported manifests',
    'python = "^3.12"',
    'packaging = "^24"',
  ].join('\n');
  writeFileSync(join(repoDir, 'pyproject.toml'), toml);
  const scan = await scanRepository(repoDir);
  assert.deepEqual(scan.dependencies, ['requests>=2', 'demo @ https://example.invalid/sample#sha256=abc',
    "pydantic[email]>=2; python_version >= '3.10'", 'literal @ https://example.invalid/a#fragment',
    'uvicorn[standard]>=0.1', 'packaging']);
  const { jobs } = await patrol(dir, repoDir);
  const job = jobs.find(job => job.category === 'deps');
  assert.match(job.rationale, /requests>=2/);
  assert.doesNotMatch(job.rationale, /fake-|not-a-|python\^/);
});

for (const n of [39, 40, 41, 45]) {
  test(`R08 ${n} known declarations: true total and sample caps agree in scanner, work order, handoff and AI`, async t => {
    const { dir, repoDir } = scratch(t);
    npmManifest(repoDir, n, { devDependencies: { 'dep-01': '1' } });
    const scan = await scanRepository(repoDir);
    assert.equal(scan.dependencyTotal, n);
    assert.equal(scan.dependencies.length, Math.min(n, 40), 'dedupe before bounding sample');
    assert.equal(scan.truncated, n > 40);
    const prompts = [];
    const provider = { id: 'synthetic', name: 'Synthetic', kind: 'api' };
    const { jobs } = await patrol(dir, repoDir, { useAi: true, provider, callProvider: async (_p, _system, input) => {
      prompts.push(input);
      return '{"jobs":[]}';
    } });
    assert.equal(prompts.length, 1);
    const job = jobs.find(job => job.category === 'deps');
    assert.match(job.title, new RegExp(`${n} 项`));
    assert.match(job.rationale, new RegExp(`共识别 ${n} 项.*列出 10 项`));
    assert.match(job.brief.contextSummary, new RegExp(`共识别 ${n} 项.*列出 30 项`));
    assert.match(job.brief.handoffPrompt, new RegExp(`共识别 ${n} 项.*列出 30 项`));
    assert.match(prompts[0], new RegExp(`共识别 ${n} 项.*列出 20 项`));
    const depLine = prompts[0].split('\n').find(line => line.includes('依赖摘要'));
    assert.doesNotMatch(depLine, /dep-21/);
  });
}

test('R08 skipped/invalid manifests keep unknown total; Parts AI shares counting wording without sending extra names', async t => {
  const { dir, repoDir } = scratch(t);
  npmManifest(repoDir, 45);
  writeFileSync(join(repoDir, 'pyproject.toml'), Buffer.alloc(65537, ' '));
  const scan = await scanRepository(repoDir);
  assert.equal(scan.truncated, true);
  assert.equal(scan.dependencyTotal, null);
  assert.equal(scan.dependencies.length, 40);
  writeFileSync(join(repoDir, 'pyproject.toml'), '[project]\ndependencies = ["not-closed"\n');
  assert.equal((await scanRepository(repoDir)).dependencyTotal, null, 'malformed targeted manifest cannot create an exact total');
  const { jobs } = await patrol(dir, repoDir);
  const workOrder = jobs.find(job => job.category === 'deps');
  assert.match(workOrder.title, /已读取 40 项/);
  assert.match(workOrder.rationale, /已读取 40 项，结果已截断/);
  assert.match(workOrder.brief.handoffPrompt, /已读取 40 项，结果已截断/);
  assert.doesNotMatch(workOrder.rationale, /共(?:识别|声明) 40/);
  const inputs = [];
  const result = await huntPartsWithMemory({
    userDataDir: dir, accountId: '61', query: '测试依赖推荐', repoKey,
    repoContext: { name: repo.name, localPath: repoDir }, scanRepository,
    useAi: true, provider: { id: 'synthetic', name: 'Synthetic', kind: 'api' },
    callProvider: async (_p, _system, input) => {
      inputs.push(input);
      return inputs.length === 1 ? '{"searchTerms":"test dependency"}' : '{"evaluations":[]}';
    },
    searchBridge: async () => ({ effectiveQuery: 'fixture', items: [{ fullName: 'owner/candidate', description: 'public fixture' }] }),
  });
  assert.equal(inputs.length, 2);
  assert.match(result.localContextSummary, /已读取 40 项，结果已截断/);
  for (const input of inputs) {
    assert.match(input, /已读取 40 项，结果已截断.*列出 20 项/);
    assert.doesNotMatch(input, /dep-21|pyproject\.toml/);
  }
});

test('R08 a ready rule work order refreshes its real total on the same 40-name sample without duplicating the job', async t => {
  const { dir, repoDir } = scratch(t);
  npmManifest(repoDir, 40);
  const before = (await patrol(dir, repoDir)).jobs.find(job => job.category === 'deps');
  assert.match(before.title, /40 项/);
  npmManifest(repoDir, 45);
  const result = (await patrol(dir, repoDir)).jobs.filter(job => job.category === 'deps');
  assert.equal(result.length, 1);
  assert.equal(result[0].id, before.id);
  assert.match(result[0].title, /45 项/);
  assert.match(result[0].rationale, /共识别 45 项，列出 10 项/);
  assert.match(result[0].brief.handoffPrompt, /共识别 45 项，列出 30 项/);
});
