import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dependencyOverview, MAX_MANIFEST_BYTES, scanLocalRepository } from '../../repo-local-scanner.js';
import { savePatrolPolicy } from '../../account-memory.js';
import { generatePatrolJobs } from '../../patrol-planner.js';
import { huntPartsWithMemory } from '../../parts-advisor.js';

const accountId = '809';
const repoKey = 'repo:401';
const repos = [{ id: 401, name: 's05-synthetic' }];
const report = { checkedAt: '2026-12-20T00:00:00.000Z', findings: [] };
const scan = path => scanLocalRepository(path, { gitRunner: async () => '' });

function fixture(t, manifests) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-s05-toml-'));
  const localPath = join(dir, 'repository');
  mkdirSync(localPath);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, contents] of Object.entries(manifests)) writeFileSync(join(localPath, name), contents);
  savePatrolPolicy(dir, accountId, repoKey, { enabled: true, scopes: ['deps'] });
  return {
    dir, localPath,
    scan: () => scan(localPath),
    patrol: (extra = {}) => generatePatrolJobs({ userDataDir: dir, accountId, repos, report,
      repoMeta: { [repoKey]: { localPath } }, scanRepository: scan, ...extra }),
    async partsSummary() {
      const result = await huntPartsWithMemory({ userDataDir: dir, accountId, repoKey, query: 'synthetic search',
        repoContext: { name: repos[0].name, localPath }, scanRepository: scan,
        searchBridge: async () => ({ effectiveQuery: 'synthetic search', items: [] }) });
      return result.localContextSummary;
    },
  };
}

const equivalent = [
  {
    file: 'pyproject.toml', packageName: 'python-fixture', expected: ['requests', 'httpx'],
    control: '[project]\nname = "python-fixture"\ndependencies = ["requests", "httpx"]\n',
    alternative: 'project.name = "python-fixture"\nproject.dependencies = ["requests", "httpx"]\n',
  },
  {
    file: 'Cargo.toml', packageName: 'rust-fixture', expected: ['serde'],
    control: '[package]\nname = "rust-fixture"\nversion = "1.0.0"\n[dependencies]\nserde = "1"\n',
    alternative: '[package]\nname = "rust-fixture"\nversion = "1.0.0"\n[dependencies] # production crates\nserde = "1"\n',
  },
];

for (const { file, packageName, expected, control, alternative } of equivalent) {
  test(`S05 ${file} equivalent declarations have identical names, total, rule work order and parts summary`, async t => {
    const checked = [];
    for (const text of [control, alternative]) {
      const repo = fixture(t, { [file]: text });
      const local = await repo.scan();
      const plan = await repo.patrol();
      const jobs = plan.jobs.filter(job => job.category === 'deps');
      checked.push({ dependencies: local.dependencies, total: local.dependencyTotal, truncated: local.truncated,
        packageName: local.packageName, jobCount: jobs.length,
        title: jobs[0]?.title, rationale: jobs[0]?.rationale, context: jobs[0]?.brief.contextSummary,
        handoff: jobs[0]?.brief.handoffPrompt, summary: await repo.partsSummary() });
      assert.equal(readFileSync(join(repo.localPath, file), 'utf8'), text, 'scanner is read-only');
    }
    assert.deepEqual(checked[0].dependencies, expected);
    assert.equal(checked[0].total, expected.length);
    assert.equal(checked[0].packageName, packageName);
    assert.equal(checked[0].jobCount, 1);
    assert.match(checked[0].rationale, new RegExp(`共识别 ${expected.length} 项`));
    assert.match(checked[0].summary, new RegExp(`${expected.length} 项依赖`));
    assert.deepEqual(checked[1], checked[0], 'different valid syntax must not create a false zero/no-job result');
  });
}

test('S05 complete TOML distinguishes comments, strings, literal dotted spelling, and real dependency declarations', async t => {
  const repo = fixture(t, {
    'pyproject.toml': [
      '"project.dependencies" = ["not-the-project-table"]',
      'project.name = "quoted.fixture"',
      'project."dependencies" = [',
      "  'example @ https://example.invalid/wheel#fragment', # \"bogus\"",
      '  "another>=1",',
      '] # not part of a dependency',
      '[tool.poetry.dependencies]',
      'python = "^3.12"',
      'poetry-dep = { version = "1" }',
    ].join('\n'),
    'Cargo.toml': [
      '[package]',
      'name = "rust-fixture"',
      'description = """',
      '[dependencies]',
      'bogus = "1"',
      '"""',
      '[dependencies] # production',
      '"quoted-crate" = { version = "1", features = ["derive"] } # \"decoy\"',
      '[dev-dependencies]',
      'dev_crate = "1"',
      '[build-dependencies.build-crate]',
      'version = "2"',
    ].join('\n'),
  });
  const local = await repo.scan();
  assert.deepEqual(local.dependencies, [
    'example @ https://example.invalid/wheel#fragment', 'another>=1', 'poetry-dep',
    'quoted-crate', 'dev_crate', 'build-crate',
  ]);
  assert.equal(local.dependencyTotal, 6);
  assert.equal(local.truncated, false);
  const jobs = (await repo.patrol()).jobs;
  assert.match(jobs[0].rationale, /共识别 6 项/);
  assert.doesNotMatch(jobs[0].rationale, /bogus|decoy|not-the-project-table/);
});

test('S05 malformed or unsupported dependency values expose unknown scope, without inventing dependency jobs', async t => {
  const cases = [
    ['malformed Python document', 'pyproject.toml', '[project]\ndependencies = ["valid-entry"]\n[tool.invalid\n'],
    ['malformed Cargo document', 'Cargo.toml', '[dependencies]\nserde = "1"\nserde = "2"\n'],
    ['wrong TOML structural type Python', 'pyproject.toml', '[project]\ndependencies = "not-an-array"\n'],
    ['wrong TOML structural type Cargo', 'Cargo.toml', 'dependencies = ["not-a-table"]\n'],
    ['dynamic Python declaration', 'pyproject.toml', '[project]\nname = "dynamic-fixture"\ndynamic = ["dependencies"]\n'],
    ['invalid Cargo package table shape', 'Cargo.toml', 'package = "not-a-table"\n'],
    ['unsupported Cargo target scope', 'Cargo.toml', `[target.'cfg(windows)'.dependencies]\nwinapi = "1"\n`],
    ['referenced Cargo workspace dependency', 'Cargo.toml', '[dependencies]\nserde = { workspace = true }\n'],
  ];
  for (const [label, file, contents] of cases) {
    const repo = fixture(t, { [file]: contents });
    const local = await repo.scan();
    assert.equal(local.dependencyTotal, null, label);
    assert.equal(local.truncated, true, label);
    assert.deepEqual(local.dependencies, [], label);
    assert.match(local.notes.join(' '), /未知/, label);
    assert.match(dependencyOverview(local, 10).detail, /依赖范围未知/, label);
    assert.match(await repo.partsSummary(), /依赖范围未知/, label);
    const plan = await repo.patrol();
    assert.equal(plan.jobs.filter(job => job.category === 'deps').length, 0, label);
    assert.equal(plan.deltaSummary.unknownDependencyRepoCount, 1, label);
  }
});

test('S05 true zero differs from unknown; known samples survive another unreadable manifest', async t => {
  const complete = fixture(t, { 'pyproject.toml': '[project]\nname = "empty-python"\ndynamic = ["version"]\ndependencies = []\n',
    'Cargo.toml': '[package]\nname = "empty-rust"\nversion = "1.0.0"\n[dependencies]\n' });
  const local = await complete.scan();
  assert.equal(local.dependencyTotal, 0);
  assert.equal(local.truncated, false);
  assert.match(await complete.partsSummary(), /0 项依赖/);
  const zero = await complete.patrol();
  assert.equal(zero.deltaSummary.unknownDependencyRepoCount, 0);
  assert.equal(zero.jobs.filter(job => job.category === 'deps').length, 0);
  const partial = fixture(t, { 'pyproject.toml': Buffer.alloc(MAX_MANIFEST_BYTES + 1, ' '),
    'Cargo.toml': '[dependencies] # confirmed sample\nserde = "1"\n' });
  const actual = await partial.scan();
  assert.equal(actual.dependencyTotal, null);
  assert.equal(actual.truncated, true);
  assert.deepEqual(actual.dependencies, ['serde']);
  const plan = await partial.patrol();
  assert.equal(plan.deltaSummary.unknownDependencyRepoCount, 1);
  const job = plan.jobs.find(job => job.category === 'deps');
  assert.match(job.rationale, /已读取 1 项，结果已截断.*依赖范围未知.*serde/);
  assert.match(job.brief.handoffPrompt, /依赖范围未知/);
  assert.match(await partial.partsSummary(), /已读取 1 项.*依赖范围未知/);
});

test('S05 TOML decodes UTF-8 and CRLF; an invalid byte sequence is incomplete rather than empty', async t => {
  const file = 'pyproject.toml';
  const valid = fixture(t, { [file]: '\ufeffproject.dependencies = ["visible-dep"] # 注释\r\n' });
  const first = await valid.scan();
  assert.deepEqual(first.dependencies, ['visible-dep']);
  assert.equal(first.dependencyTotal, 1);
  const invalid = fixture(t, { [file]: Buffer.concat([
    Buffer.from('[project]\nname = "'), Buffer.from([0xff]), Buffer.from('"\ndependencies = []\n'),
  ]) });
  assert.equal((await invalid.scan()).dependencyTotal, null);
  assert.match(await invalid.partsSummary(), /依赖范围未知/);
});

test('S05 real upgraded scans keep existing work-order IDs for legacy declaration order', async t => {
  for (const [file, manifest, originalOrder] of [
    ['Cargo.toml', '[build-dependencies]\ncc = "1"\n[dependencies]\nserde = "1"\n', ['cc', 'serde']],
    ['pyproject.toml', [
      '[project.urls]', 'Home = "https://example.invalid"',
      '[tool.formatter]', 'description = """', '[project]', '"""',
      '[tool.poetry.dependencies]', 'packaging = "1"',
      '[project]', 'name = "mixed"', 'dependencies = ["requests"]',
    ].join('\n'), ['packaging', 'requests']],
    ['pyproject.toml', [
      '[tool.formatter]', 'label = "metadata before both actual groups"',
      '[project]', 'name = "mixed"', 'dependencies = ["requests"]',
      '[tool.poetry.dependencies]', 'packaging = "1"',
    ].join('\n'), ['requests', 'packaging']],
  ]) {
    const repo = fixture(t, { [file]: manifest });
    // One existing rule work order from the original scanner's observed
    // projection. The second planning run uses the real upgraded scanner.
    const before = (await repo.patrol({ scanRepository: async () => ({
      manifests: [file], dependencies: originalOrder, dependencyTotal: originalOrder.length, truncated: false,
    }) })).jobs.filter(job => job.category === 'deps');
    assert.equal(before.length, 1);
    const after = (await repo.patrol()).jobs.filter(job => job.category === 'deps');
    assert.deepEqual(after.map(job => job.id), [before[0].id], 'unchanged manifest must not create a second rule work order on upgrade');
    assert.equal(after[0].rationale, before[0].rationale, 'do not rewrite the existing source ordering');
    assert.deepEqual((await repo.scan()).dependencies, originalOrder);
  }
});

test('S05 numeric keys use verified TOML source order among ordinary keys without duplicating older work orders', async t => {
  const ordered = ['11', 'ordinary', '2', 'ordinary-last'];
  const cases = [
    ['pyproject.toml', [
      '[tool.poetry.urls]', 'Home = "https://example.invalid"',
      '[tool.unrelated]', 'details = """', '[tool.poetry.dependencies]', '"2" = "bogus"', '"""',
      '[tool.poetry.dependencies] # "2" = "not a key"',
      '"11" = "1"', 'ordinary = "^1" # "2" = "ignored"', "'2' = '1'", 'ordinary-last = "3"',
    ].join('\n')],
    ['Cargo.toml', [
      '[package]', 'name = "synthetic-numbered"', 'version = "0.1.0"',
      '[package.metadata.scope]', 'fake = """', '[dependencies]', '2 = "not a dependency"', '"""',
      '[dependencies] # scoped', '11 = "1"', 'ordinary = "1"', '2 = "1"', 'ordinary-last = "3"',
    ].join('\n')],
  ];
  for (const [file, manifest] of cases) {
    const repo = fixture(t, { [file]: manifest });
    const prior = (await repo.patrol({ scanRepository: async () => ({
      manifests: [file], dependencies: ordered, dependencyTotal: ordered.length, truncated: false,
    }) })).jobs.find(job => job.category === 'deps');
    const result = await repo.scan();
    assert.deepEqual(result.dependencies, ordered);
    assert.equal(result.dependencyTotal, ordered.length);
    const jobs = (await repo.patrol()).jobs.filter(job => job.category === 'deps');
    assert.deepEqual(jobs.map(job => job.id), [prior.id], 'numeric JSON property enumeration is not legacy source order');
    assert.equal(jobs[0].rationale, prior.rationale);
  }
});

test('S05 numeric ordering respects verified dotted, nested-table and inline scope rather than raw key spelling', async t => {
  const cases = [
    ['Cargo.toml', '[dependencies."11"]\nversion = "1"\n[dependencies.middle]\nversion = "1"\n[dependencies."2"]\nversion = "1"\n'],
    ['Cargo.toml', 'dependencies = { "11" = { version = "1", features = [ "x,y" ] }, middle = "1", 2 = "1" }\n'],
    ['pyproject.toml', 'tool.poetry.dependencies."11" = "1"\ntool.poetry.dependencies.middle = { version = "1" }\ntool.poetry.dependencies."2" = "1"\n'],
    ['pyproject.toml', 'tool = { poetry = { dependencies = { "11" = "1", middle = "1", "2" = "1" } } }\n'],
  ];
  for (const [file, manifest] of cases) {
    const repo = fixture(t, { [file]: manifest });
    const result = await repo.scan();
    assert.deepEqual(result.dependencies, ['11', 'middle', '2']);
    assert.equal(result.dependencyTotal, 3);
    assert.equal(result.truncated, false);
  }
});

test('S05 real changes inside the capped dependency sample still create a new work-order ID', async t => {
  const keys = Array.from({ length: 45 }, (_, i) => 'sample-' + String(i + 1).padStart(2, '0'));
  const content = names => '[dependencies]\n' + names.map(name => name + ' = "1"').join('\n');
  const repo = fixture(t, { 'Cargo.toml': content(keys) });
  const first = (await repo.patrol()).jobs.filter(job => job.category === 'deps');
  assert.equal(first.length, 1);
  keys[0] = 'changed-first-dependency';
  writeFileSync(join(repo.localPath, 'Cargo.toml'), content(keys));
  const scan = await repo.scan();
  assert.equal(scan.dependencyTotal, 45);
  assert.equal(scan.dependencies.length, 40);
  assert.equal(scan.dependencies[0], 'changed-first-dependency');
  const next = (await repo.patrol()).jobs.filter(job => job.category === 'deps');
  assert.equal(next.length, 2);
  assert.ok(next.some(job => job.id === first[0].id && job.rationale === first[0].rationale));
  assert.ok(next.some(job => job.id !== first[0].id && job.rationale.includes('changed-first-dependency')));
});
