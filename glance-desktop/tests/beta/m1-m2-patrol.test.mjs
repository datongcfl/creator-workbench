import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import http from 'node:http';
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

const writeFakeCli = (dir, name, scriptBody) => {
  if (process.platform === 'win32') {
    const shim = path.join(dir, `${name}.cmd`);
    const entry = path.join(dir, 'node_modules', name, 'bin', `${name}.js`);
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, scriptBody);
    fs.writeFileSync(shim, `@"%~dp0node_modules\\${name}\\bin\\${name}.js" %*\r\n`);
    return shim;
  }
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${scriptBody}\n`);
  fs.chmodSync(file, 0o755);
  return file;
};

const cliCaptureScript = (capturePath, output) => [
  "const fs = require('node:fs');",
  "let input = '';",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (chunk) => { input += chunk; });",
  "process.stdin.on('end', () => {",
  `  fs.writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd() }));`,
  `  process.stdout.write(${JSON.stringify(output)});`,
  '});',
].join('\n');

// ---------------------------------------------------------------------------
// M1: policy, CLI presets, safe spawn and credential storage
// ---------------------------------------------------------------------------

test('M1 policy and agy preset enable model planning while keeping writes and MCP disabled', () => {
  assert.equal(Object.isFrozen(betaPolicy), true);
  assert.deepEqual({ ...betaPolicy }, {
    readOnly: true,
    allowGitHubWrites: false,
    allowModels: true,
    allowDualGate: false,
    allowMcp: false,
    allowOutboundReadOnlyMcp: true,
    allowOutboundLocalMcpActions: true,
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
  const baselinePruned = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  assert.equal(baselinePruned.findingFingerprints[planner.fingerprintFinding('repo:301', 'bugfix', fA)], undefined);
  assert.ok(baselinePruned.findingFingerprints[planner.fingerprintFinding('repo:301', 'bugfix', fB)]);
  const activeA = result.jobs.find((job) => job.title === '修复 A' && job.status === 'ready');
  assert.ok(activeA);
  planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: '301',
    jobId: activeA.id,
    status: 'dismissed',
    now: () => new Date('2026-12-18T05:30:00.000Z'),
  });
  result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '301',
    report: reportOf([fA]),
    repos,
    repoMeta,
    now: () => new Date('2026-12-18T06:00:00.000Z'),
  });
  const regeneratedA = result.jobs.find((job) => job.title === '修复 A' && job.status === 'ready');
  assert.ok(regeneratedA);
  assert.equal(regeneratedA.delta, 'new');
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
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].status, 'accepted');
  assert.equal(result.deltaSummary.candidateCount, 0);
  result = await run(8 * 24 * 60);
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
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs.some((job) => job.status === 'ready'), false);
  result = await run(8 * 24);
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
    now: () => new Date(baseNow + (8 * 24 + 0.5) * 3600000),
  });

  let captured = null;
  const provider = { id: 'p-ai', name: 'Synthetic Planner' };
  const aiResult = await run(8 * 24 + 1, {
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
// Review regression coverage (Blockers, Majors and Nits)
// ---------------------------------------------------------------------------

test('M1 CLI handles early stdin close without EPIPE crash and caps output at 2MB', async (t) => {
  const engine = new AgentEngine(scratch(t));
  const exitDir = scratch(t, 'wb-cli-exit-');
  const exitShim = writeFakeCli(exitDir, 'agy', 'process.exit(0);');
  const baseProvider = {
    kind: 'cli',
    preset: 'agy',
    name: 'Exit CLI',
    command: exitShim,
    args: ['--mode', 'plan'],
  };
  await assert.rejects(
    engine.callCliProvider(baseProvider, 'SYSTEM', 'X'.repeat(512 * 1024)),
    /未返回有效输出|退出码/,
  );

  const floodDir = scratch(t, 'wb-cli-flood-');
  const floodShim = writeFakeCli(floodDir, 'agy', [
    "const chunk = 'A'.repeat(64 * 1024);",
    'for (let i = 0; i < 40; i += 1) process.stdout.write(chunk);',
    'setTimeout(() => {}, 5000);',
  ].join('\n'));
  await assert.rejects(
    engine.callCliProvider({ ...baseProvider, command: floodShim }, 'SYSTEM', 'USER'),
    /2MB/,
  );
});

test('M1 CLI forces read-only flags and aligns detection with safe resolution', async (t) => {
  const engine = new AgentEngine(scratch(t));
  const codexDir = scratch(t, 'wb-cli-codex-');
  const codexCapture = path.join(codexDir, 'capture.json');
  const codexShim = writeFakeCli(codexDir, 'codex', cliCaptureScript(codexCapture, 'CODEX_OK'));
  const codexReply = await engine.callCliProvider({
    kind: 'cli',
    preset: 'codex',
    name: 'Fake Codex',
    command: codexShim,
    args: ['-s', 'danger-full-access', '--sandbox=workspace-write'],
  }, 'SYSTEM', 'USER');
  assert.equal(codexReply, 'CODEX_OK');
  const codexCaptured = JSON.parse(fs.readFileSync(codexCapture, 'utf8'));
  const sandboxIndex = codexCaptured.args.indexOf('-s');
  assert.ok(sandboxIndex >= 0);
  assert.equal(codexCaptured.args[sandboxIndex + 1], 'read-only');
  assert.equal(codexCaptured.args.includes('danger-full-access'), false);
  assert.equal(codexCaptured.args.some((arg) => arg === '--sandbox' || arg.startsWith('--sandbox=')), false);

  const agyDir = scratch(t, 'wb-cli-agy-');
  const agyCapture = path.join(agyDir, 'capture.json');
  const agyShim = writeFakeCli(agyDir, 'agy', cliCaptureScript(agyCapture, 'AGY_OK'));
  const agyReply = await engine.callCliProvider({
    kind: 'cli',
    preset: 'custom',
    name: 'Fake Antigravity',
    command: agyShim,
    args: ['--mode=build', '-p'],
  }, 'SYSTEM', 'USER');
  assert.equal(agyReply, 'AGY_OK');
  assert.deepEqual(JSON.parse(fs.readFileSync(agyCapture, 'utf8')).args, ['--mode', 'plan', '--output-format', 'text', '-p']);

  if (process.platform === 'win32') {
    const binDir = scratch(t, 'wb-path-');
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') || 'PATH';
    const originalPath = process.env[pathKey];
    t.after(() => { process.env[pathKey] = originalPath; });
    const shim = path.join(binDir, 'agy.cmd');
    fs.writeFileSync(shim, '@echo off\r\n"C:\\tools\\agy.exe" %*\r\n');
    process.env[pathKey] = `${binDir};${originalPath}`;
    assert.equal(engine.detectLocalClis().some((item) => item.preset === 'agy'), false);
    const entry = path.join(binDir, 'node_modules', 'agy', 'bin', 'agy.js');
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, 'process.stdout.write("ok");');
    fs.writeFileSync(shim, '@"%~dp0node_modules\\agy\\bin\\agy.js" %*\r\n');
    const detected = engine.detectLocalClis().find((item) => item.preset === 'agy');
    assert.ok(detected);
    assert.equal(fs.realpathSync.native(detected.resolvedPath).toLowerCase(), fs.realpathSync.native(shim).toLowerCase());
  }
});

test('M1 cloud callProvider forbids redirects and validates model input', async (t) => {
  const engine = new AgentEngine(scratch(t));
  for (const bad of [null, 'text', []]) {
    assert.throws(() => engine.saveModelProvider(bad), /模型配置参数无效/);
  }
  const baseProvider = {
    id: 'p-cloud',
    kind: 'api',
    name: 'Synthetic Cloud',
    baseUrl: 'https://api.example.com/v1',
    model: 'demo',
    apiKey: 'sk-synthetic',
  };
  let redirected = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/chat/completions') {
      res.writeHead(302, { Location: `http://127.0.0.1:${server.address().port}/redirected` });
      res.end();
      return;
    }
    redirected += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'SHOULD_NOT_FOLLOW' } }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  await assert.rejects(
    engine.callProvider({ ...baseProvider, baseUrl: `http://127.0.0.1:${port}/v1` }, 'SYSTEM', 'USER'),
  );
  assert.equal(redirected, 0);

  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let seenInit = null;
  globalThis.fetch = async (_url, init) => {
    seenInit = init;
    return { ok: false, status: 502, text: async () => 'bad gateway' };
  };
  await assert.rejects(engine.callProvider(baseProvider, 'SYSTEM', 'USER'), /模型接口返回 502/);
  assert.equal(seenInit.redirect, 'error');
});

test('M2 AI planning injects active rules and filters hidden AI jobs without swallowing findings', async (t) => {
  const userData = scratch(t);
  const repos = [{ id: 701, name: 'alpha' }];
  const repoMeta = { 'repo:701': { status: 'active' } };
  enablePolicy(userData, '701', 701, { scopes: ['bugfix'] });
  const f1 = finding({ repo: 'alpha', id: 'p0-ai-1', title: '修复一', reason: '原因一' });
  const f2 = finding({ repo: 'alpha', id: 'p0-ai-2', title: '修复二', reason: '原因二' });
  const f3 = finding({ repo: 'alpha', id: 'p0-ai-3', title: '修复三', reason: '原因三' });
  const fp3 = planner.fingerprintFinding('repo:701', 'bugfix', f3);
  const baseMs = Date.parse('2026-12-18T00:00:00.000Z');
  memory.savePatrolRule(userData, '701', {
    id: 'snooze-ai',
    repoKey: 'repo:701',
    category: 'bugfix',
    fingerprint: fp3,
    action: 'snooze',
    until: new Date(baseMs + 7 * 24 * 3600 * 1000).toISOString(),
    reason: 'AI 也要遵守暂缓',
  });
  let capturedPrompt = null;
  const result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '701',
    report: reportOf([f1, f2, f3]),
    repos,
    repoMeta,
    useAi: true,
    provider: { id: 'p-ai', name: 'Synthetic AI' },
    now: () => new Date(baseMs),
    callProvider: async (_p, _s, userPrompt, _maxTokens, signal) => {
      capturedPrompt = userPrompt;
      assert.ok(signal instanceof AbortSignal);
      return JSON.stringify({
        jobs: [
          { repoKey: 'repo:701', category: 'bugfix', priority: 'P1', title: '修复一', rationale: 'AI 解释一' },
          { repoKey: 'repo:701', category: 'bugfix', priority: 'P1', title: '修复三', rationale: 'AI 尝试恢复已暂缓项' },
        ],
      });
    },
  });
  assert.ok(capturedPrompt.includes('生效降噪规则'));
  assert.ok(capturedPrompt.includes(fp3));
  assert.ok(capturedPrompt.includes('AI 也要遵守暂缓'));
  assert.equal(result.aiUsed, true);
  const titles = result.jobs.map((job) => job.title);
  assert.ok(titles.includes('修复一'));
  assert.ok(titles.includes('修复二'));
  assert.equal(titles.includes('修复三'), false);
  assert.ok(result.deltaSummary.suppressedCount >= 1);
});

test('M2 unmatched AI jobs use title fingerprints and wildcard ignore blocks them', async (t) => {
  const userData = scratch(t);
  const repos = [{ id: 702, name: 'alpha' }];
  const repoMeta = { 'repo:702': { status: 'active' } };
  enablePolicy(userData, '702', 702, { scopes: ['bugfix'] });
  const baseMs = Date.parse('2026-12-18T00:00:00.000Z');
  const result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '702',
    report: reportOf([]),
    repos,
    repoMeta,
    useAi: true,
    provider: { id: 'p-ai', name: 'Synthetic AI' },
    now: () => new Date(baseMs),
    callProvider: async () => JSON.stringify({
      jobs: [
        { repoKey: 'repo:702', category: 'bugfix', priority: 'P2', title: 'AI 补充一', rationale: '新发现一' },
        { repoKey: 'repo:702', category: 'bugfix', priority: 'P2', title: ' ai   补充一 ', rationale: '重复标题' },
        { repoKey: 'repo:702', category: 'bugfix', priority: 'P2', title: 'AI 补充二', rationale: '新发现二' },
      ],
    }),
  });
  assert.equal(result.aiUsed, true);
  assert.equal(result.jobs.length, 2);
  const first = result.jobs.find((job) => job.title === 'AI 补充一');
  const second = result.jobs.find((job) => job.title === 'AI 补充二');
  assert.ok(first && second);
  assert.notEqual(first.fingerprint, second.fingerprint);

  const ignoredData = scratch(t);
  enablePolicy(ignoredData, '703', 703, { scopes: ['bugfix'] });
  memory.savePatrolRule(ignoredData, '703', {
    id: 'ignore-all-ai',
    repoKey: 'repo:703',
    category: 'bugfix',
    fingerprint: '*',
    action: 'ignore',
    until: null,
    reason: '整类忽略',
  });
  const ignored = await planner.generatePatrolJobs({
    userDataDir: ignoredData,
    accountId: '703',
    report: reportOf([finding({ repo: 'alpha', id: 'p0-ignored-ai' })]),
    repos: [{ id: 703, name: 'alpha' }],
    repoMeta: { 'repo:703': { status: 'active' } },
    useAi: true,
    provider: { id: 'p-ai', name: 'Synthetic AI' },
    now: () => new Date(baseMs),
    callProvider: async () => JSON.stringify({
      jobs: [{ repoKey: 'repo:703', category: 'bugfix', priority: 'P1', title: 'AI 新告警', rationale: '应被规则拦截' }],
    }),
  });
  assert.equal(ignored.jobs.length, 0);
  assert.equal(ignored.aiUsed, false);
  assert.match(ignored.aiError, /未返回可用/);
  assert.ok(ignored.deltaSummary.suppressedCount >= 1);
});

test('M2 async AI generation merges concurrent updates and cancellation prevents writes', async (t) => {
  const baseMs = Date.parse('2026-12-18T00:00:00.000Z');
  const baseIso = new Date(baseMs).toISOString();
  const makeStarted = () => {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
  };

  // A: concurrent accept + guardrail during AI wait must be preserved.
  const userData = scratch(t);
  enablePolicy(userData, '801', 801, { scopes: ['bugfix'] });
  const repos = [{ id: 801, name: 'alpha' }];
  const repoMeta = { 'repo:801': { status: 'active' } };
  const f = finding({ repo: 'alpha', id: 'p0-concurrent', title: '并发修复' });
  const pre = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '801',
    report: reportOf([f]),
    repos,
    repoMeta,
    now: () => new Date(baseMs),
  });
  const jobId = pre.jobs[0].id;
  const startedA = makeStarted();
  let releaseA;
  const gateA = new Promise((resolve) => { releaseA = resolve; });
  const pendingA = planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '801',
    report: reportOf([f]),
    repos,
    repoMeta,
    useAi: true,
    provider: { id: 'p-ai', name: 'Synthetic AI' },
    now: () => new Date(baseMs + 3600000),
    callProvider: async () => {
      startedA.resolve();
      await gateA;
      return JSON.stringify({
        jobs: [{ repoKey: 'repo:801', category: 'bugfix', priority: 'P1', title: '并发修复', rationale: 'AI 生成' }],
      });
    },
  });
  await startedA.promise;
  planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: '801',
    jobId,
    status: 'accepted',
    feedbackNote: '并发完成',
    now: () => new Date(baseMs + 30 * 60000),
  });
  memory.saveRepoGuardrail(userData, '801', 'repo:801', { rule: '并发红线' });
  releaseA();
  const resultA = await pendingA;
  assert.equal(resultA.jobs.length, 1);
  assert.equal(resultA.jobs[0].status, 'accepted');
  assert.equal(memory.readMemoryFile(userData, '801', 'jobs').jobs[0].status, 'accepted');
  assert.equal(memory.readMemoryFile(userData, '801', 'guardrails').byRepo['repo:801'][0].rule, '并发红线');

  // B: concurrent ignore rule + dismiss must win over stale generation snapshot.
  const userDataB = scratch(t);
  enablePolicy(userDataB, '802', 802, { scopes: ['bugfix'] });
  const reposB = [{ id: 802, name: 'alpha' }];
  const repoMetaB = { 'repo:802': { status: 'active' } };
  const fB = finding({ repo: 'alpha', id: 'p0-concurrent-b', title: '并发忽略' });
  const preB = await planner.generatePatrolJobs({
    userDataDir: userDataB,
    accountId: '802',
    report: reportOf([fB]),
    repos: reposB,
    repoMeta: repoMetaB,
    now: () => new Date(baseMs),
  });
  const startedB = makeStarted();
  let releaseB;
  const gateB = new Promise((resolve) => { releaseB = resolve; });
  const pendingB = planner.generatePatrolJobs({
    userDataDir: userDataB,
    accountId: '802',
    report: reportOf([fB]),
    repos: reposB,
    repoMeta: repoMetaB,
    useAi: true,
    provider: { id: 'p-ai', name: 'Synthetic AI' },
    now: () => new Date(baseMs + 3600000),
    callProvider: async () => {
      startedB.resolve();
      await gateB;
      return JSON.stringify({
        jobs: [{ repoKey: 'repo:802', category: 'bugfix', priority: 'P1', title: '并发忽略', rationale: 'AI 生成' }],
      });
    },
  });
  await startedB.promise;
  memory.savePatrolRule(userDataB, '802', {
    id: 'concurrent-ignore',
    repoKey: 'repo:802',
    category: 'bugfix',
    fingerprint: '*',
    action: 'ignore',
    until: null,
    reason: '并发忽略',
  });
  planner.updateMaintenanceJob({
    userDataDir: userDataB,
    accountId: '802',
    jobId: preB.jobs[0].id,
    status: 'dismissed',
    now: () => new Date(baseMs + 30 * 60000),
  });
  releaseB();
  const resultB = await pendingB;
  assert.equal(resultB.jobs.length, 1);
  assert.equal(resultB.jobs[0].status, 'dismissed');
  assert.equal(memory.readMemoryFile(userDataB, '802', 'rules').rules.length, 1);
  assert.equal(memory.readMemoryFile(userDataB, '802', 'jobs').jobs[0].status, 'dismissed');
  assert.ok(resultB.deltaSummary.suppressedCount >= 1);

  // C: account switch/cancellation during AI wait must abort and write nothing.
  const userDataC = scratch(t);
  enablePolicy(userDataC, '803', 803, { scopes: ['bugfix'] });
  const reposC = [{ id: 803, name: 'alpha' }];
  const repoMetaC = { 'repo:803': { status: 'active' } };
  const fC = finding({ repo: 'alpha', id: 'p0-cancel-old', title: '取消前旧项' });
  const preC = await planner.generatePatrolJobs({
    userDataDir: userDataC,
    accountId: '803',
    report: reportOf([fC]),
    repos: reposC,
    repoMeta: repoMetaC,
    now: () => new Date(baseIso),
  });
  const jobsPath = memory.memoryFilePath(userDataC, '803', 'jobs');
  const baselinePath = memory.memoryFilePath(userDataC, '803', 'baseline');
  const jobsBefore = fs.readFileSync(jobsPath, 'utf8');
  const baselineBefore = fs.readFileSync(baselinePath, 'utf8');
  let cancelled = false;
  const startedC = makeStarted();
  let capturedSignal = null;
  const pendingC = planner.generatePatrolJobs({
    userDataDir: userDataC,
    accountId: '803',
    report: reportOf([finding({ repo: 'alpha', id: 'p0-cancel-new', title: '取消新增项' })]),
    repos: reposC,
    repoMeta: repoMetaC,
    useAi: true,
    provider: { id: 'p-ai', name: 'Synthetic AI' },
    isCancelled: () => cancelled,
    now: () => new Date(baseMs + 2 * 3600000),
    callProvider: async (_p, _s, _u, _m, signal) => {
      capturedSignal = signal;
      startedC.resolve();
      await new Promise((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener('abort', resolve, { once: true });
      });
      return JSON.stringify({
        jobs: [{ repoKey: 'repo:803', category: 'bugfix', priority: 'P1', title: '取消新增项', rationale: '不应写入' }],
      });
    },
  });
  await startedC.promise;
  cancelled = true;
  await new Promise((resolve, reject) => {
    if (capturedSignal.aborted) { resolve(); return; }
    const timer = setTimeout(() => reject(new Error('cancellation signal was not aborted')), 2000);
    capturedSignal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
  await assert.rejects(pendingC, (err) => {
    assert.equal(err.code, 'GH_ACCOUNT_CHANGED');
    assert.match(err.message, /^GH_ACCOUNT_CHANGED\|/);
    return true;
  });
  assert.equal(fs.readFileSync(jobsPath, 'utf8'), jobsBefore);
  assert.equal(fs.readFileSync(baselinePath, 'utf8'), baselineBefore);
  assert.equal(preC.jobs.length, 1);
});

test('M2 AI timeout aborts the provider AbortSignal', async (t) => {
  const userData = scratch(t);
  enablePolicy(userData, '804', 804, { scopes: ['bugfix'] });
  let capturedSignal = null;
  const result = await planner.generatePatrolJobs({
    userDataDir: userData,
    accountId: '804',
    report: reportOf([finding({ repo: 'alpha', id: 'p0-timeout-signal' })]),
    repos: [{ id: 804, name: 'alpha' }],
    repoMeta: { 'repo:804': { status: 'active' } },
    useAi: true,
    provider: { id: 'p-ai', name: 'Synthetic AI' },
    aiTimeoutMs: 20,
    now: () => new Date('2026-12-18T00:00:00.000Z'),
    callProvider: (_p, _s, _u, _m, signal) => {
      capturedSignal = signal;
      return new Promise(() => {});
    },
  });
  assert.equal(result.aiUsed, false);
  assert.match(result.aiError, /超时/);
  assert.ok(capturedSignal);
  assert.equal(capturedSignal.aborted, true);
  assert.equal(result.jobs.length, 1);
});

test('M2 terminal suppression covers scanner-deps and dirty fingerprint stays stable', async (t) => {
  const day = 24 * 3600 * 1000;
  const baseMs = Date.parse('2026-12-18T00:00:00.000Z');
  const userData = scratch(t);
  enablePolicy(userData, '901', 901, { scopes: ['deps'] });
  const depsScan = async () => ({
    manifests: ['package.json'],
    dependencies: ['react@19.0.0'],
    git: { available: false, dirtyCount: 0, statusLines: [], commits: [] },
  });
  const depsBase = {
    userDataDir: userData,
    accountId: '901',
    report: reportOf([]),
    repos: [{ id: 901, name: 'alpha' }],
    repoMeta: { 'repo:901': { status: 'active', localPath: 'C:\\synthetic\\repo-901' } },
    scanRepository: depsScan,
  };
  let result = await planner.generatePatrolJobs({ ...depsBase, now: () => new Date(baseMs) });
  assert.equal(result.jobs.length, 1);
  const depsJob = result.jobs[0];
  planner.updateMaintenanceJob({
    userDataDir: userData,
    accountId: '901',
    jobId: depsJob.id,
    status: 'accepted',
    feedbackNote: '已升级',
    now: () => new Date(baseMs + 60000),
  });
  result = await planner.generatePatrolJobs({ ...depsBase, now: () => new Date(baseMs + 120000) });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].status, 'accepted');
  assert.equal(result.deltaSummary.candidateCount, 0);
  result = await planner.generatePatrolJobs({ ...depsBase, now: () => new Date(baseMs + 8 * day) });
  assert.equal(result.jobs.length, 2);
  const renewed = result.jobs.find((job) => job.id !== depsJob.id);
  assert.equal(renewed.status, 'ready');
  assert.equal(renewed.delta, 'recurring');

  const userData2 = scratch(t);
  enablePolicy(userData2, '902', 902, { scopes: ['hygiene'] });
  let statusLines = [' M a.ts'];
  const dirtyScan = async () => ({
    manifests: [],
    dependencies: [],
    git: { available: true, dirtyCount: statusLines.length, statusLines: [...statusLines], commits: [] },
  });
  const dirtyBase = {
    userDataDir: userData2,
    accountId: '902',
    report: reportOf([]),
    repos: [{ id: 902, name: 'alpha' }],
    repoMeta: { 'repo:902': { status: 'active', localPath: 'C:\\synthetic\\repo-902' } },
    scanRepository: dirtyScan,
  };
  result = await planner.generatePatrolJobs({ ...dirtyBase, now: () => new Date(baseMs) });
  assert.equal(result.jobs.length, 1);
  const dirtyJob = result.jobs[0];
  planner.updateMaintenanceJob({
    userDataDir: userData2,
    accountId: '902',
    jobId: dirtyJob.id,
    status: 'dismissed',
    now: () => new Date(baseMs + 60000),
  });
  memory.savePatrolRule(userData2, '902', {
    id: 'dirty-snooze',
    repoKey: 'repo:902',
    category: 'hygiene',
    fingerprint: dirtyJob.fingerprint,
    action: 'snooze',
    until: new Date(baseMs + 7 * day).toISOString(),
    reason: '暂缓脏树',
  });
  statusLines = [' M a.ts', '?? b.ts'];
  result = await planner.generatePatrolJobs({ ...dirtyBase, now: () => new Date(baseMs + 2 * 3600000) });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs.some((job) => job.status === 'ready'), false);
  assert.equal(result.deltaSummary.suppressedCount, 1);
});

test('M2 baseline fingerprints enforce cap and rule save overwrites same scope tuple', (t) => {
  const candidates = Array.from({ length: 620 }, (_, index) => ({
    fingerprint: `fp-${index}`,
    priority: index < 5 ? 'P0' : index < 100 ? 'P1' : 'P2',
  }));
  const baseline = planner.buildBaselineFingerprints({}, candidates, '2026-12-18T00:00:00.000Z');
  assert.equal(Object.keys(baseline).length, 500);
  assert.ok(baseline['fp-0']);
  assert.ok(baseline['fp-4']);
  assert.equal(baseline['fp-619'], undefined);
  const meta = { firstSeenAt: '2026-12-18T00:00:00.000Z', lastSeenAt: '2026-12-18T00:00:00.000Z', priority: 'P2' };
  const tooMany = {
    version: 1,
    capturedAt: '2026-12-18T00:00:00.000Z',
    findingFingerprints: Object.fromEntries(Array.from({ length: 501 }, (_, index) => [`f${index}`, meta])),
    openInboxIds: [],
  };
  assert.equal(memory.validBaseline(tooMany), false);
  tooMany.findingFingerprints = Object.fromEntries(Object.entries(tooMany.findingFingerprints).slice(0, 500));
  assert.equal(memory.validBaseline(tooMany), true);

  const userData = scratch(t);
  const first = memory.savePatrolRule(userData, '1001', {
    id: 'rule-overwrite',
    repoKey: 'repo:1001',
    category: 'bugfix',
    fingerprint: 'fp-same',
    action: 'snooze',
    until: '2026-12-25T00:00:00.000Z',
    reason: 'first',
  });
  assert.equal(first.length, 1);
  const createdAt = first[0].createdAt;
  const second = memory.savePatrolRule(userData, '1001', {
    repoKey: 'repo:1001',
    category: 'bugfix',
    fingerprint: 'fp-same',
    action: 'ignore',
    until: null,
    reason: 'second',
  });
  assert.equal(second.length, 1);
  assert.equal(second[0].id, 'rule-overwrite');
  assert.equal(second[0].action, 'ignore');
  assert.equal(second[0].reason, 'second');
  assert.equal(second[0].createdAt, createdAt);
});

test('M2 scanner parses pyproject extras and rejects symlinked manifests', async (t) => {
  const dir = scratch(t);
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  fs.writeFileSync(
    path.join(repoDir, 'pyproject.toml'),
    '[project]\nname = "extras-py"\ndependencies = [\n  "pydantic[email]>=2.0",\n  "uvicorn[standard]>=0.1",\n  "httpx>=0.27",\n]\n',
  );
  const result = await scanner.scanLocalRepository(repoDir, { gitRunner: async () => '' });
  assert.ok(result.dependencies.includes('pydantic[email]>=2.0'));
  assert.ok(result.dependencies.includes('uvicorn[standard]>=0.1'));
  assert.ok(result.dependencies.includes('httpx>=0.27'));

  const linkRepo = path.join(dir, 'link-repo');
  fs.mkdirSync(linkRepo);
  const target = path.join(dir, 'outside-package.json');
  fs.writeFileSync(target, JSON.stringify({ name: 'outside', dependencies: { leaked: '1.0.0' } }));
  try {
    fs.symlinkSync(target, path.join(linkRepo, 'package.json'), 'file');
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'UNKNOWN') {
      t.skip('symlink creation not permitted on this machine');
      return;
    }
    throw err;
  }
  const linked = await scanner.scanLocalRepository(linkRepo, { gitRunner: async () => '' });
  assert.deepEqual(linked.manifests, []);
  assert.equal(linked.dependencies.includes('leaked@1.0.0'), false);
  assert.ok(linked.notes.some((note) => note.includes('符号链接')));
});

test('M2 review regressions are wired in main, renderer and CLI boundaries', () => {
  const main = read('main.js');
  for (const channel of ['save-model-provider', 'delete-model-provider', 'set-active-model']) {
    const start = main.indexOf(`handle('workbench:${channel}'`);
    const end = main.indexOf('});', start);
    assert.ok(start >= 0 && end > start, `${channel} handler missing`);
    assert.match(main.slice(start, end), /return currentBetaConfig\(\)/);
  }
  assert.match(main, /agentEngine\.recordPatrolTime\(\)/);
  assert.match(main, /isCancelled: \(\) => Boolean\(accountStopped \|\| quitting\)/);
  assert.match(main, /callProvider: \(p, systemPrompt, userPrompt, maxTokens, signal\) =>/);
  assert.match(main, /repoMeta\[repoKey\]\?\.status !== 'archived'/);
  assert.doesNotMatch(main, /DualGateEngine|dualGateEngine|dual-gate-engine/);
  const agent = read('agent-engine.js');
  assert.match(agent, /child\.stdin\.on\('error', \(\) => \{\}\)/);
  assert.match(agent, /redirect: 'error'/);
  assert.match(agent, /resolveSafeCommand\(item\.command, item\.args\)/);
  assert.match(agent, /if \(isCodex\)[\s\S]*?spawnArgs\.push\('-s', 'read-only'\)/);
  assert.match(agent, /if \(isAgy\)[\s\S]*?spawnArgs\.push\('--mode', 'plan'\)/);
  const app = read('renderer/src/App.tsx');
  assert.match(app, /activeProvider\.hasKey === true/);
  const parts = read('renderer/src/components/PartsHunterPane.tsx');
  assert.doesNotMatch(parts, /label="AI 选型增强"/);
  assert.match(parts, /规则检索公开仓库/);
  const modelPane = read('renderer/src/components/ModelSettingsPane.tsx');
  assert.match(modelPane, /Error invoking remote method/);
  assert.match(modelPane, /mountedRef/);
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
