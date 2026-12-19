import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createBridge, startBridgeServer } from '../../../glance-github/github-bridge.mjs';

const require = createRequire(import.meta.url);
const desktop = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const read = (name) => fs.readFileSync(path.join(desktop, name), 'utf8');
const scratch = (t, prefix = 'wb-m12-') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const betaPolicy = require('../../beta-policy.js');
const { SAFE_WINDOWS_SHIMS } = require('../../process-utils.js');
const { AgentEngine, KNOWN_CLI_TEMPLATES } = require('../../agent-engine.js');
const { AuditLog } = require('../../audit-log.js');
const { WriteGateway, ALLOWED_WRITE_ACTIONS } = require('../../write-guard.js');
const memory = require('../../account-memory.js');
const scanner = require('../../repo-local-scanner.js');
const planner = require('../../patrol-planner.js');

const finding = (overrides = {}) => ({
  id: 'p0-audit-alpha',
  repo: 'alpha',
  priority: 'P0',
  title: '修复安全问题',
  reason: '巡检规则发现安全问题，需要修复并回归。',
  suggestion: '核查依赖版本并补充回归测试。',
  ...overrides,
});
const reportOf = (findings, extra = {}) => ({
  checkedAt: '2026-12-18T00:00:00.000Z',
  stale: false,
  sourceTruncated: false,
  truncated: false,
  findings,
  ...extra,
});
const enablePolicy = (userData, accountId, repoId, patch = {}) => memory.savePatrolPolicy(
  userData,
  accountId,
  `repo:${repoId}`,
  {
    enabled: true,
    scopes: ['deps', 'bugfix', 'feature', 'hygiene'],
    verifyCommands: ['npm test'],
    ...patch,
  },
);

// ---------------------------------------------------------------------------
// M1: policy, CLI presets, safe spawn and credential storage
// ---------------------------------------------------------------------------

test('M1 policy and agy preset enable model planning while keeping writes and MCP disabled', () => {
  assert.equal(Object.isFrozen(betaPolicy), true);
  assert.deepEqual({ ...betaPolicy }, {
    readOnly: true,
    allowGitHubWrites: false,
    allowModels: true,
    allowMcp: false,
  });
  assert.equal(SAFE_WINDOWS_SHIMS.has('agy'), true);
  const agy = KNOWN_CLI_TEMPLATES[0];
  assert.deepEqual(agy, {
    preset: 'agy',
    name: 'Google Antigravity CLI',
    command: 'agy',
    args: ['--mode', 'plan', '--output-format', 'text', '-p'],
    model: 'antigravity-cli',
    desc: '复用本机已登录的 Antigravity CLI（只读规划模式，免额外 API 费）',
  });
  const agentSource = read('agent-engine.js');
  assert.ok(agentSource.includes(
    "const isAgy = provider.preset === 'agy' || /\\bagy(\\.exe|\\.cmd)?$/i.test(provider.command);",
  ));
  assert.ok(agentSource.includes("spawnArgs.push('--output-format', 'text');"));
  assert.ok(agentSource.includes("spawnArgs.push('-p');"));
  assert.ok(agentSource.includes('child.stdin.write(fullPrompt);'));
  assert.ok(agentSource.includes('killProcessTree(child);'));
  for (const file of ['process-utils.js', 'agent-engine.js', 'repo-local-scanner.js']) {
    const source = read(file);
    assert.match(source, /shell:\s*false/);
    assert.doesNotMatch(source, /shell:\s*true/);
  }
});

test('M1 agy CLI receives safe plan arguments, stdin prompt and sandbox cwd', async (t) => {
  const dir = scratch(t, 'wb-agy-');
  const capture = path.join(dir, 'capture.json');
  const scriptBody = [
    "const fs = require('node:fs');",
    "let input = '';",
    "process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (chunk) => { input += chunk; });",
    "process.stdin.on('end', () => {",
    `  fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd() }));`,
    "  process.stdout.write('AGY_PLAN_OK');",
    '});',
  ].join('\n');
  let command;
  if (process.platform === 'win32') {
    const shim = path.join(dir, 'agy.cmd');
    const entry = path.join(dir, 'node_modules', 'agy', 'bin', 'agy.js');
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, scriptBody);
    fs.writeFileSync(shim, '@"%~dp0node_modules\\agy\\bin\\agy.js" %*\r\n');
    command = shim;
  } else {
    command = path.join(dir, 'agy');
    fs.writeFileSync(command, `#!/usr/bin/env node\n${scriptBody}\n`);
    fs.chmodSync(command, 0o755);
  }
  const userData = scratch(t, 'wb-agy-data-');
  const engine = new AgentEngine(userData);
  const provider = {
    kind: 'cli',
    preset: 'custom',
    name: 'Fake Antigravity',
    command,
    args: ['--mode', 'plan', '-p'],
  };
  const reply = await engine.callCliProvider(provider, 'SYSTEM RULES', 'USER CONTEXT');
  assert.equal(reply, 'AGY_PLAN_OK');
  const captured = JSON.parse(fs.readFileSync(capture, 'utf8'));
  assert.deepEqual(captured.args, ['--mode', 'plan', '--output-format', 'text', '-p']);
  assert.match(captured.input, /SYSTEM RULES/);
  assert.match(captured.input, /USER CONTEXT/);
  assert.equal(path.resolve(captured.cwd) === path.resolve(process.cwd()), false);
  assert.equal(fs.existsSync(captured.cwd), true);
  assert.equal(engine.readUsage().calls, 1);
});

test('M1 keeps four GitHub write routes and WriteGateway blocked with zero gh writes', async (t) => {
  const dir = scratch(t);
  let ghCalls = 0;
  const bridge = createBridge({
    initialOwner: 'owner',
    auditLog: new AuditLog(dir),
    allowWrites: true,
    runGhRaw: async () => {
      ghCalls += 1;
      throw new Error('gh must not be called for denied writes');
    },
  });
  const server = startBridgeServer(bridge, {
    host: '127.0.0.1',
    port: 0,
    sessionToken: 'synthetic-session',
    autoWarmup: false,
  });
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const routes = [
    ['/api/inbox/approve', { repo: 'demo', number: 12, kind: 'pr', expectedHeadSha: 'sha-one' }],
    ['/api/inbox/reject', { repo: 'demo', number: 12, kind: 'pr', reason: 'Synthetic' }],
    ['/api/issues/create', { repo: 'demo', title: 'Synthetic' }],
    ['/api/parts/star', { fullName: 'owner/demo', star: true }],
  ];
  for (const [endpoint, body] of routes) {
    const response = await fetch(base + endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Workbench-Session-Token': 'synthetic-session',
      },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 403, endpoint);
  }
  assert.equal(ghCalls, 0);

  const gateway = new WriteGateway({
    auditLog: new AuditLog(dir),
    allowWrites: true,
    dualGateEngine: { checkMergeAuthorization: () => ({ allowed: true }) },
  });
  let executed = 0;
  for (const action of ALLOWED_WRITE_ACTIONS) {
    await assert.rejects(
      gateway.executeWrite({
        action,
        repo: 'demo',
        fullName: 'owner/demo',
        number: 12,
        expectedHeadSha: 'sha-one',
        title: 'Synthetic',
      }, async () => {
        executed += 1;
        return { ok: true };
      }),
      /只读/,
    );
  }
  assert.equal(executed, 0);
});

test('M1 cloud provider keys persist as safeStorage ciphertext without plaintext leakage', (t) => {
  const dir = scratch(t);
  const fakeStorage = {
    encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buf) => {
      const value = buf.toString('utf8');
      if (!value.startsWith('enc:')) throw new Error('bad ciphertext');
      return value.slice(4);
    },
  };
  const engine = new AgentEngine(dir, 'http://127.0.0.1:4782', '', { safeStorage: fakeStorage });
  const config = engine.saveModelProvider({
    id: 'p-m1',
    kind: 'api',
    name: 'Synthetic API',
    baseUrl: 'https://api.example.com/v1',
    model: 'synthetic-model',
    apiKey: 'sk-m1-secret-value',
    setAsActive: true,
  });
  assert.equal(config.activeId, 'p-m1');
  assert.equal(JSON.stringify(config).includes('sk-m1-secret-value'), false);
  const raw = fs.readFileSync(path.join(dir, 'ai-models.json'), 'utf8');
  const stored = JSON.parse(raw);
  assert.equal(raw.includes('sk-m1-secret-value'), false);
  assert.equal(stored.providers[0].apiKey, undefined);
  assert.ok(stored.providers[0].apiKeyEncrypted);
  assert.equal(engine.readModelsConfig().providers[0].apiKey, 'sk-m1-secret-value');
  assert.throws(() => engine.saveModelProvider({
    id: 'bad',
    kind: 'api',
    name: 'Bad',
    baseUrl: 'http://api.example.com/v1',
    model: 'm',
    apiKey: 'k',
  }), /Base URL/);
});

// ---------------------------------------------------------------------------
// M2: account memory isolation and corruption protection
// ---------------------------------------------------------------------------

test('M2 account memory is isolated per account and leaves legacy repo meta untouched', async (t) => {
  const userData = scratch(t);
  const legacyDir = path.join(userData, 'repo-meta-accounts');
  fs.mkdirSync(legacyDir, { recursive: true });
  const legacyFile = path.join(legacyDir, '101.json');
  const legacyBytes = '{"repo:101":{"note":"legacy-bytes-keep"}}';
  fs.writeFileSync(legacyFile, legacyBytes);

  enablePolicy(userData, 101, 101, {
    scopes: ['deps', 'bugfix'],
    cadenceDays: 14,
    preferredProviderId: 'cli_agy',
    notes: 'alpha-only',
  });
  memory.savePatrolRule(userData, 101, {
    id: 'rule-101',
    repoKey: 'repo:101',
    category: 'hygiene',
    fingerprint: '*',
    action: 'ignore',
    until: null,
    reason: 'hygiene noise',
  });
  memory.saveRepoGuardrail(userData, 101, 'repo:101', {
    id: 'gr-101',
    rule: '不要改动数据库 schema',
    source: 'manual',
  });
  const generated = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '101',
    report: reportOf([finding({ repo: 'alpha' })]),
    repos: [{ id: 101, name: 'alpha' }],
    repoMeta: { 'repo:101': { status: 'active' } },
    now: () => new Date('2026-12-18T00:00:00.000Z'),
  });
  assert.equal(generated.jobs.length, 1);

  assert.equal(memory.accountMemoryDir(userData, '101'), path.join(userData, 'workbench-memory-accounts', '101'));
  assert.notEqual(memory.accountMemoryDir(userData, '101'), memory.accountMemoryDir(userData, '202'));
  const snapshot101 = memory.publicWorkspaceSnapshot(memory.readAccountMemory(userData, 101));
  assert.equal(snapshot101.policies['repo:101'].notes, 'alpha-only');
  assert.equal(snapshot101.rules.length, 1);
  assert.equal(snapshot101.guardrails.byRepo['repo:101'][0].rule, '不要改动数据库 schema');
  assert.equal(snapshot101.jobs.length, 1);
  assert.equal(snapshot101.baselineCapturedAt, '2026-12-18T00:00:00.000Z');

  const otherMemory = memory.readAccountMemory(userData, 202);
  const snapshot202 = memory.publicWorkspaceSnapshot(otherMemory);
  assert.deepEqual(snapshot202.policies, {});
  assert.deepEqual(snapshot202.rules, []);
  assert.deepEqual(snapshot202.guardrails, { global: [], byRepo: {} });
  assert.deepEqual(snapshot202.jobs, []);
  assert.equal(snapshot202.baselineCapturedAt, null);

  const otherGenerated = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '202',
    report: reportOf([finding({ repo: 'alpha' })]),
    repos: [{ id: 101, name: 'alpha' }],
    repoMeta: { 'repo:101': { status: 'active' } },
    now: () => new Date('2026-12-18T00:00:00.000Z'),
  });
  assert.equal(otherGenerated.jobs.length, 0);

  enablePolicy(userData, 202, 202, { scopes: ['deps'] });
  const snapshot101Again = memory.publicWorkspaceSnapshot(memory.readAccountMemory(userData, 101));
  assert.equal(snapshot101Again.policies['repo:101'].notes, 'alpha-only');
  assert.equal(snapshot101Again.policies['repo:202'], undefined);
  assert.equal(snapshot101Again.jobs.length, 1);
  assert.equal(fs.readFileSync(legacyFile, 'utf8'), legacyBytes);
  assert.equal(fs.existsSync(`${legacyFile}.bak`), false);
  assert.equal(fs.existsSync(path.join(userData, 'workbench-memory-accounts', '101', 'patrol-policies.json')), true);
  assert.equal(fs.existsSync(path.join(userData, 'workbench-memory-accounts', '202', 'patrol-policies.json')), true);
});

test('M2 corrupted memory fails closed with CONFIG_READ_FAILED and preserves bytes and backup', (t) => {
  const userData = scratch(t);
  const dir = memory.accountMemoryDir(userData, '101');
  fs.mkdirSync(dir, { recursive: true });
  const cases = [
    ['101', 'patrol-policies.json', '{ damaged JSON'],
    ['102', 'maintenance-jobs.json', JSON.stringify({ version: 1, jobs: [{ id: 'bad-shape' }] })],
  ];
  for (const [accountId, fileName, original] of cases) {
    const accountDir = memory.accountMemoryDir(userData, accountId);
    fs.mkdirSync(accountDir, { recursive: true });
    const file = path.join(accountDir, fileName);
    const backup = '{"version":1,"byRepo":{}}';
    fs.writeFileSync(file, original);
    fs.writeFileSync(`${file}.bak`, backup);
    assert.throws(() => memory.readMemoryFile(userData, accountId, fileName === 'patrol-policies.json' ? 'policies' : 'jobs'), (err) => {
      assert.equal(err.code, 'CONFIG_READ_FAILED');
      assert.equal(err instanceof memory.StorageReadError, true);
      assert.match(err.message, /原文件未改动/);
      assert.ok(err.message.includes(`${file}.bak`));
      assert.doesNotMatch(err.message, /Unexpected token|SyntaxError/);
      return true;
    });
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), backup);
    assert.equal(fs.readdirSync(accountDir).some((name) => name.endsWith('.tmp')), false);
  }
  assert.throws(
    () => memory.savePatrolPolicy(userData, '101', 'repo:101', { enabled: true }),
    (err) => err.code === 'CONFIG_READ_FAILED',
  );
  assert.equal(fs.readFileSync(path.join(dir, 'patrol-policies.json'), 'utf8'), '{ damaged JSON');
  assert.equal(fs.readFileSync(path.join(dir, 'patrol-policies.json.bak'), 'utf8'), '{"version":1,"byRepo":{}}');
  assert.deepEqual(memory.readMemoryFile(userData, '202', 'policies'), { version: 1, byRepo: {} });

  const main = read('main.js');
  const start = main.indexOf('function toSerializableIpcError');
  const end = main.indexOf('async function bridgeJsonRaw');
  assert.ok(start >= 0 && end > start);
  const helper = main.slice(start, end);
  assert.match(helper, /CONFIG_READ_FAILED/);
  assert.match(helper, /UNSAFE_LOCAL_PATH/);
  assert.match(helper, /\$\{code\}\|\$\{raw\}/);
});

// ---------------------------------------------------------------------------
// M2: local read-only scanner safety
// ---------------------------------------------------------------------------

test('M2 local scanner rejects unsafe paths and reads manifests and git summary read-only', async (t) => {
  const dir = scratch(t);
  const plainFile = path.join(dir, 'plain.txt');
  fs.writeFileSync(plainFile, 'plain');
  for (const unsafe of ['relative/path', plainFile, '\\\\server\\share\\repo', '//server/share/repo']) {
    await assert.rejects(
      scanner.scanLocalRepository(unsafe, {
        gitRunner: async () => { throw new Error('git must not run for unsafe paths'); },
      }),
      (err) => {
        assert.equal(err.code, 'UNSAFE_LOCAL_PATH');
        assert.match(err.message, /^UNSAFE_LOCAL_PATH\|/);
        return true;
      },
    );
  }

  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  const pkg = {
    name: 'demo-repo',
    dependencies: { react: '^19.0.0', '@astryxdesign/core': '^0.7.27' },
    devDependencies: { vite: '^8.0.0' },
    scripts: { test: 'node --test', build: 'vite build' },
  };
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify(pkg, null, 2));
  fs.writeFileSync(
    path.join(repoDir, 'pyproject.toml'),
    '[project]\nname = "demo-py"\ndependencies = [\n  "requests>=2",\n  "pydantic>=2",\n]\n',
  );
  fs.writeFileSync(
    path.join(repoDir, 'Cargo.toml'),
    '[package]\nname = "demo-rs"\n\n[dependencies]\nserde = "1"\n',
  );
  const snapshot = () => Object.fromEntries(
    fs.readdirSync(repoDir).sort().map((name) => [name, fs.readFileSync(path.join(repoDir, name), 'utf8')]),
  );
  const before = snapshot();
  const calls = [];
  const result = await scanner.scanLocalRepository(repoDir, {
    gitRunner: async (args, cwd) => {
      calls.push([[...args], cwd]);
      if (args[0] === 'status') return ' M src/app.ts\n?? temp.txt\n';
      if (args[0] === 'log') return 'abc123 recent commit\ndef456 older commit\n';
      throw new Error('unexpected git arguments');
    },
    now: () => new Date('2026-12-18T00:00:00.000Z'),
  });
  assert.equal(result.packageName, 'demo-repo');
  assert.deepEqual(result.manifests, ['package.json', 'pyproject.toml', 'Cargo.toml']);
  for (const dep of ['react@^19.0.0', '@astryxdesign/core@^0.7.27', 'vite@^8.0.0', 'requests>=2', 'pydantic>=2', 'serde']) {
    assert.ok(result.dependencies.includes(dep), `missing dependency ${dep}`);
  }
  assert.deepEqual(result.scripts, ['test', 'build']);
  assert.equal(result.git.available, true);
  assert.equal(result.git.dirtyCount, 2);
  assert.deepEqual(result.git.statusLines, [' M src/app.ts', '?? temp.txt']);
  assert.deepEqual(result.git.commits, ['abc123 recent commit', 'def456 older commit']);
  assert.deepEqual(calls, [
    [['status', '--porcelain'], repoDir],
    [['log', '-n', '5', '--oneline'], repoDir],
  ]);
  assert.equal(result.scannedAt, '2026-12-18T00:00:00.000Z');
  assert.deepEqual(snapshot(), before);
});

// ---------------------------------------------------------------------------
// M2: patrol planner, delta baseline, jobs, reduction and feedback loop
// ---------------------------------------------------------------------------

test('M2 archived repositories do not produce maintenance jobs', async (t) => {
  const userData = scratch(t);
  const repos = [{ id: 101, name: 'alpha' }, { id: 102, name: 'archived-repo' }];
  const repoMeta = {
    'repo:101': { status: 'active' },
    'repo:102': { status: 'archived' },
  };
  enablePolicy(userData, '101', 101, { scopes: ['bugfix'] });
  enablePolicy(userData, '101', 102, { scopes: ['bugfix'] });
  const result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '101',
    report: reportOf([
      finding({ repo: 'alpha', id: 'p0-alpha' }),
      finding({ repo: 'archived-repo', id: 'p1-archived', priority: 'P1', title: '旧 bug' }),
    ]),
    repos,
    repoMeta,
    now: () => new Date('2026-12-18T00:00:00.000Z'),
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].repoKey, 'repo:101');
  assert.equal(result.jobs[0].category, 'bugfix');
  assert.equal(result.deltaSummary.archivedSkippedCount, 1);
  assert.equal(result.deltaSummary.managedRepoCount, 1);
});

test('M2 snooze hides findings until expiry while ignore stays hidden and rules can be restored', async (t) => {
  const userData = scratch(t);
  const repos = [{ id: 201, name: 'alpha' }];
  const repoMeta = { 'repo:201': { status: 'active' } };
  enablePolicy(userData, '201', 201, { scopes: ['bugfix'] });
  const f = finding({ repo: 'alpha', id: 'p0-snooze' });
  const fp = planner.fingerprintFinding('repo:201', 'bugfix', f);
  const day = 24 * 60 * 60 * 1000;
  const baseMs = Date.parse('2026-12-18T00:00:00.000Z');

  memory.savePatrolRule(userData, '201', {
    id: 'snooze-1',
    repoKey: 'repo:201',
    category: 'bugfix',
    fingerprint: fp,
    action: 'snooze',
    until: new Date(baseMs + day).toISOString(),
    reason: '暂缓 7 天',
  });
  let result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '201',
    report: reportOf([f]),
    repos,
    repoMeta,
    now: () => new Date(baseMs),
  });
  assert.equal(result.jobs.length, 0);
  assert.equal(result.deltaSummary.suppressedCount, 1);

  result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '201',
    report: reportOf([f]),
    repos,
    repoMeta,
    now: () => new Date(baseMs + 2 * day),
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].fingerprint, fp);
  assert.equal(result.deltaSummary.suppressedCount, 0);

  enablePolicy(userData, '202', 201, { scopes: ['bugfix'] });
  memory.savePatrolRule(userData, '202', {
    id: 'ignore-1',
    repoKey: 'repo:201',
    category: 'bugfix',
    fingerprint: '*',
    action: 'ignore',
    until: null,
    reason: '忽略此类',
  });
  result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '202',
    report: reportOf([f]),
    repos,
    repoMeta,
    now: () => new Date(baseMs + 90 * day),
  });
  assert.equal(result.jobs.length, 0);
  assert.equal(result.deltaSummary.suppressedCount, 1);
  const remainingRules = memory.savePatrolRule(userData, '202', { deleteId: 'ignore-1' });
  assert.deepEqual(remainingRules, []);
  result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '202',
    report: reportOf([f]),
    repos,
    repoMeta,
    now: () => new Date(baseMs + 90 * day),
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].status, 'ready');
});

test('M2 baseline marks new and recurring jobs and refuses overwrite on truncated or stale reports', async (t) => {
  const userData = scratch(t);
  const repos = [{ id: 301, name: 'alpha' }];
  const repoMeta = { 'repo:301': { status: 'active' } };
  enablePolicy(userData, '301', 301, { scopes: ['bugfix'] });
  const fA = finding({ repo: 'alpha', id: 'p0-a', title: '修复 A', reason: 'A 原因' });
  const fB = finding({ repo: 'alpha', id: 'p1-b', title: '修复 B', reason: 'B 原因', priority: 'P1' });
  const baselinePath = memory.memoryFilePath(userData, '301', 'baseline');
  const t1 = '2026-12-18T00:00:00.000Z';

  let result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '301',
    report: reportOf([fA]),
    repos,
    repoMeta,
    now: () => new Date(t1),
  });
  assert.equal(result.deltaSummary.newCount, 1);
  assert.equal(result.deltaSummary.recurringCount, 0);
  assert.equal(result.deltaSummary.baselineUpdated, true);
  assert.equal(result.jobs[0].delta, 'new');
  const baselineAfterFirst = fs.readFileSync(baselinePath, 'utf8');
  assert.equal(JSON.parse(baselineAfterFirst).capturedAt, t1);

  planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: '301',
    jobId: result.jobs[0].id,
    status: 'dismissed',
    now: () => new Date('2026-12-18T01:00:00.000Z'),
  });

  result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '301',
    report: reportOf([fA, fB], { sourceTruncated: true }),
    repos,
    repoMeta,
    now: () => new Date('2026-12-18T02:00:00.000Z'),
  });
  assert.equal(result.deltaSummary.baselineUpdated, false);
  assert.equal(result.deltaSummary.baselineCapturedAt, t1);
  assert.equal(fs.readFileSync(baselinePath, 'utf8'), baselineAfterFirst);
  const jobA = result.jobs.find((job) => job.title === '修复 A' && job.status === 'ready');
  const jobB = result.jobs.find((job) => job.title === '修复 B');
  assert.equal(jobA.delta, 'recurring');
  assert.equal(jobB.delta, 'new');

  result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '301',
    report: reportOf([fA, fB], { stale: true }),
    repos,
    repoMeta,
    now: () => new Date('2026-12-18T02:30:00.000Z'),
  });
  assert.equal(result.deltaSummary.baselineUpdated, false);
  assert.equal(result.deltaSummary.baselineCapturedAt, t1);
  assert.equal(fs.readFileSync(baselinePath, 'utf8'), baselineAfterFirst);

  const t3 = '2026-12-18T03:00:00.000Z';
  result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '301',
    report: reportOf([fA, fB]),
    repos,
    repoMeta,
    now: () => new Date(t3),
  });
  assert.equal(result.deltaSummary.baselineUpdated, true);
  assert.equal(result.deltaSummary.baselineCapturedAt, t3);
  const baselineFinal = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  assert.equal(baselineFinal.capturedAt, t3);
  assert.ok(baselineFinal.findingFingerprints[planner.fingerprintFinding('repo:301', 'bugfix', fA)]);
  assert.ok(baselineFinal.findingFingerprints[planner.fingerprintFinding('repo:301', 'bugfix', fB)]);

  planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: '301',
    jobId: jobB.id,
    status: 'dismissed',
    now: () => new Date('2026-12-18T04:00:00.000Z'),
  });
  result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '301',
    report: reportOf([fB]),
    repos,
    repoMeta,
    now: () => new Date('2026-12-18T05:00:00.000Z'),
  });
  const regeneratedB = result.jobs.find((job) => job.title === '修复 B' && job.status === 'ready');
  assert.equal(regeneratedB.delta, 'recurring');
  assert.equal(result.deltaSummary.recurringCount, 1);
  assert.equal(result.deltaSummary.newCount, 0);
});

test('M2 active fingerprints never create duplicate ready or dispatched jobs', async (t) => {
  const userData = scratch(t);
  const repos = [{ id: 401, name: 'alpha' }];
  const repoMeta = { 'repo:401': { status: 'active' } };
  enablePolicy(userData, '401', 401, { scopes: ['bugfix'] });
  const f = finding({ repo: 'alpha', id: 'p0-dedupe' });
  const run = (minute) => planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '401',
    report: reportOf([f]),
    repos,
    repoMeta,
    now: () => new Date(Date.parse('2026-12-18T00:00:00.000Z') + minute * 60000),
  });

  let result = await run(0);
  assert.equal(result.jobs.length, 1);
  const firstId = result.jobs[0].id;
  assert.equal(result.jobs[0].status, 'ready');
  result = await run(1);
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].id, firstId);

  planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: '401',
    jobId: firstId,
    status: 'dispatched',
    now: () => new Date('2026-12-18T00:02:00.000Z'),
  });
  result = await run(3);
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].id, firstId);
  assert.equal(result.jobs[0].status, 'dispatched');

  planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: '401',
    jobId: firstId,
    status: 'accepted',
    feedbackNote: '已完成并验证',
    now: () => new Date('2026-12-18T00:04:00.000Z'),
  });
  result = await run(5);
  assert.equal(result.jobs.length, 2);
  const nextJob = result.jobs.find((job) => job.id !== firstId);
  assert.equal(nextJob.status, 'ready');
  assert.equal(nextJob.delta, 'recurring');
});

test('M2 rejection guardrail flows into next handoff and AI user prompt with recent feedback', async (t) => {
  const userData = scratch(t);
  const repos = [{ id: 501, name: 'alpha' }];
  const repoMeta = { 'repo:501': { status: 'active' } };
  enablePolicy(userData, '501', 501, { scopes: ['bugfix'], verifyCommands: ['npm test'] });
  const f = finding({ repo: 'alpha', id: 'p0-guardrail' });
  const guardrailText = '不要改动数据库 schema';
  const baseNow = Date.parse('2026-12-18T00:00:00.000Z');
  const run = (hours, extra = {}) => planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '501',
    report: reportOf([f]),
    repos,
    repoMeta,
    now: () => new Date(baseNow + hours * 3600000),
    ...extra,
  });

  let result = await run(0);
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].brief.handoffPrompt.includes(guardrailText), false);
  assert.match(result.jobs[0].brief.handoffPrompt, /npm test/);

  const rejected = planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: '501',
    jobId: result.jobs[0].id,
    status: 'rejected',
    feedbackNote: guardrailText,
    promoteToGuardrail: true,
    now: () => new Date(baseNow + 3600000),
  });
  assert.equal(rejected.jobs[0].status, 'rejected');
  assert.equal(rejected.jobs[0].feedback.note, guardrailText);
  assert.equal(rejected.guardrails.byRepo['repo:501'].length, 1);
  assert.equal(rejected.guardrails.byRepo['repo:501'][0].rule, guardrailText);
  assert.equal(rejected.guardrails.byRepo['repo:501'][0].source, 'rejected-feedback');
  const storedGuardrails = memory.readMemoryFile(userData, '501', 'guardrails');
  assert.equal(storedGuardrails.byRepo['repo:501'][0].rule, guardrailText);

  result = await run(2);
  assert.equal(result.jobs.length, 2);
  const nextJob = result.jobs.find((job) => job.status === 'ready');
  assert.ok(nextJob.brief.guardrailsApplied.includes(guardrailText));
  assert.ok(nextJob.brief.handoffPrompt.includes(guardrailText));
  assert.match(nextJob.brief.handoffPrompt, /npm test/);

  planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: '501',
    jobId: nextJob.id,
    status: 'dismissed',
    now: () => new Date(baseNow + 2.5 * 3600000),
  });

  let captured = null;
  const provider = { id: 'p-ai', name: 'Synthetic Planner' };
  const aiResult = await run(3, {
    useAi: true,
    provider,
    callProvider: async (p, systemPrompt, userPrompt, maxTokens) => {
      captured = { provider: p, systemPrompt, userPrompt, maxTokens };
      return JSON.stringify({
        jobs: [{
          repoKey: 'repo:501',
          category: 'bugfix',
          priority: 'P1',
          title: 'AI 聚焦修复',
          rationale: '依据真实巡检上下文修复安全项',
          proposedSteps: ['复核改动', '运行测试'],
          contextSummary: '仓库上下文与验收命令',
        }],
      });
    },
  });
  assert.ok(captured);
  assert.equal(captured.provider.id, 'p-ai');
  assert.equal(captured.maxTokens, 1400);
  assert.ok(captured.systemPrompt.includes(planner.ANTI_TOOL_GUARD));
  assert.match(captured.userPrompt, /最近 5 条被打回/);
  assert.ok(captured.userPrompt.includes(guardrailText));
  assert.ok(captured.userPrompt.length <= planner.AI_PROMPT_MAX_CHARS);
  assert.equal(aiResult.aiUsed, true);
  assert.equal(aiResult.aiError, null);
  assert.equal(aiResult.providerName, 'Synthetic Planner');
  const aiJob = aiResult.jobs.find((job) => job.title === 'AI 聚焦修复');
  assert.ok(aiJob);
  assert.ok(aiJob.brief.guardrailsApplied.includes(guardrailText));
  assert.ok(aiJob.brief.handoffPrompt.includes(guardrailText));
  assert.match(aiJob.brief.handoffPrompt, /npm test/);
});

test('M2 AI user prompt is capped at 6000 characters while retaining guardrails', () => {
  const bigRule = '保持只读且绝不修改生产数据库'.repeat(50);
  const repoContexts = Array.from({ length: 12 }, (_, index) => ({
    repoKey: `repo:${index + 1}`,
    repoName: `repo-${index + 1}`,
    status: 'active',
    localPath: 'C:\\safe\\repo',
    notes: '仓库备注'.repeat(300),
    policy: { scopes: ['deps', 'bugfix'], verifyCommands: ['npm test'] },
    scan: {
      manifests: ['package.json'],
      dependencies: Array.from({ length: 20 }, (__, depIndex) => `dep-${depIndex}@1.0.0`),
      git: { available: true, dirtyCount: 3, commits: ['abc commit', 'def commit', 'ghi commit'] },
    },
  }));
  const candidates = Array.from({ length: 16 }, (_, index) => ({
    repoKey: `repo:${index + 1}`,
    category: 'deps',
    priority: 'P2',
    fingerprint: `fp-${index}`,
    title: '维护项'.repeat(40),
    rationale: '原因说明'.repeat(120),
  }));
  const prompt = planner.buildAiUserPrompt({
    nowIso: '2026-12-18T00:00:00.000Z',
    repoContexts,
    candidates,
    guardrails: {
      global: [{ id: 'g1', rule: bigRule, source: 'manual', active: true, createdAt: '2026-12-18T00:00:00.000Z' }],
      byRepo: {},
    },
    recentRejected: [],
  });
  assert.ok(prompt.length <= planner.AI_PROMPT_MAX_CHARS, `prompt too long: ${prompt.length}`);
  assert.ok(prompt.length > 5000, 'expected a long prompt to exercise truncation');
  assert.match(prompt, /内容已截断/);
  assert.ok(prompt.includes(bigRule));
});

test('M2 AI failures, invalid payloads and timeouts fall back to rule jobs with aiError', async (t) => {
  const userData = scratch(t);
  const repos = [{ id: 601, name: 'alpha' }];
  const repoMeta = { 'repo:601': { status: 'active' } };
  enablePolicy(userData, '601', 601, { scopes: ['bugfix'], verifyCommands: ['npm test'] });
  const f = finding({ repo: 'alpha', id: 'p0-ai-fallback' });
  const base = {
    userDataDir: userData,
    accountId: '601',
    report: reportOf([f]),
    repos,
    repoMeta,
    useAi: true,
    provider: { id: 'p-broken', name: 'Broken Provider' },
  };
  const time = (hours) => () => new Date(Date.parse('2026-12-18T00:00:00.000Z') + hours * 3600000);

  const thrown = await planner.generatePatrolJobs({
    ...base,
    now: time(0),
    callProvider: async () => { throw new Error('provider exploded'); },
  });
  assert.equal(thrown.aiUsed, false);
  assert.match(thrown.aiError, /provider exploded/);
  assert.equal(thrown.jobs.length, 1);
  assert.equal(thrown.jobs[0].status, 'ready');
  assert.match(thrown.jobs[0].brief.handoffPrompt, /npm test/);
  assert.match(thrown.jobs[0].brief.handoffPrompt, /只读边界/);

  const invalid = await planner.generatePatrolJobs({
    ...base,
    now: time(1),
    callProvider: async () => 'not a json object',
  });
  assert.equal(invalid.aiUsed, false);
  assert.match(invalid.aiError, /JSON/);
  assert.equal(invalid.jobs.length, 1);

  const timedOut = await planner.generatePatrolJobs({
    ...base,
    now: time(2),
    aiTimeoutMs: 20,
    callProvider: () => new Promise(() => {}),
  });
  assert.equal(timedOut.aiUsed, false);
  assert.match(timedOut.aiError, /超时/);
  assert.equal(timedOut.jobs.length, 1);

  const noProvider = await planner.generatePatrolJobs({
    ...base,
    provider: null,
    now: time(3),
    callProvider: async () => { throw new Error('should not be called'); },
  });
  assert.equal(noProvider.aiUsed, false);
  assert.match(noProvider.aiError, /未配置默认模型或本机 CLI/);
  assert.equal(noProvider.jobs.length, 1);
});

// ---------------------------------------------------------------------------
// Packaging closure
// ---------------------------------------------------------------------------

test('M2 runtime modules are reachable from main.js and included in packaging set', () => {
  const rootFiles = fs.readdirSync(desktop).filter((name) => /\.(js|cjs)$/.test(name));
  for (const name of ['account-memory.js', 'repo-local-scanner.js', 'patrol-planner.js']) {
    assert.ok(rootFiles.includes(name), `${name} should be a root runtime module`);
  }
  const resolveLocal = (fromFile, spec) => {
    const base = path.resolve(path.dirname(fromFile), spec);
    const candidates = [base, `${base}.js`, `${base}.cjs`, `${base}.json`, path.join(base, 'index.js')];
    return candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) || null;
  };
  const seen = new Set();
  const queue = [path.join(desktop, 'main.js')];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const source = fs.readFileSync(file, 'utf8');
    const pattern = /\brequire\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;
    let match;
    while ((match = pattern.exec(source)) !== null) {
      const resolved = resolveLocal(file, match[1]);
      assert.ok(resolved, `${path.basename(file)} requires missing ${match[1]}`);
      queue.push(resolved);
    }
  }
  const reachableNames = new Set([...seen].map((file) => path.basename(file)));
  for (const name of ['account-memory.js', 'repo-local-scanner.js', 'patrol-planner.js']) {
    assert.ok(reachableNames.has(name), `${name} should be reachable from main.js`);
  }
  const packageWin = read('scripts/package-win.mjs');
  assert.ok(packageWin.includes('for (const filename of readdirSync(desktop))'));
  assert.ok(packageWin.includes('if (/\\.(js|cjs)$/.test(filename)) cpSync(join(desktop, filename), join(appDesktop, filename));'));
});
