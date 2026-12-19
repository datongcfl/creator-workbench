import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  redactSensitiveText,
  AiTraceStore,
  accountTracesPath,
  machineTracesPath,
  runtimeDiagnosticsPath,
  readRuntimeDiagnostics,
  writeRuntimeDiagnostics,
  validDiagnostics,
  emptyRuntimeDiagnostics,
  emptyMemorySummary,
  emptyPolicy,
  requireAccountId,
  LIMITS,
  MAX_TRACE_ENTRIES,
  TRIM_KEEP_ENTRIES,
} = require('../../ai-trace.js');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-ai-trace-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SECRET_FRAGMENTS = [
  'BEARERTOKENSECRET123456',
  'SECRET1234567890abcdef',
  'GHPSECRET1234567890ABCDEFGH',
  'SECRET1234567890ABCDEFGHIJKLMN',
  'SySECRET1234567890ABCDEFGHIJKLMN',
  'APIKEYSECRET12345',
  'SESSIONTOKEN12345',
  'WRITETOKEN12345',
  'AUTHTOKEN12345',
];

const SECRETS = [
  'Bearer BEARERTOKENSECRET123456',
  'sk-SECRET1234567890abcdef',
  'pk-SECRET1234567890abcdef',
  'rk-SECRET1234567890abcdef',
  'ghp_GHPSECRET1234567890ABCDEFGH',
  'github_pat_SECRET1234567890ABCDEFGHIJKLMN',
  'AIzaSySECRET1234567890ABCDEFGHIJKLMN',
  'apiKey=APIKEYSECRET12345',
  'session_token=SESSIONTOKEN12345',
  'write_token=WRITETOKEN12345',
  'authorization: AUTHTOKEN12345',
];

function assertNoFragment(text, fragments = SECRET_FRAGMENTS, label = 'text') {
  for (const fragment of fragments) {
    assert.equal(String(text).includes(fragment), false, `${label} leaked ${fragment}`);
  }
}

test('redactSensitiveText replaces every secret pattern and truncates with the required suffix', () => {
  const input = `模型输出：${SECRETS.join(' | ')} | 结尾中文`;
  const redacted = redactSensitiveText(input, 8000);
  assertNoFragment(redacted);
  assert.match(redacted, /\[REDACTED\]/);
  assert.match(redacted, /结尾中文/);
  assert.equal(redacted.includes('github_pat_SECRET'), false);
  assert.equal(redactSensitiveText('abcdefghijklmnopqrstuvwxyz', 10), 'abcdefghij…（已截断）');
  const shortened = redactSensitiveText('x'.repeat(1500), 1000);
  assert.equal(shortened.length, '…（已截断）'.length + 1000);
  assert.ok(shortened.endsWith('…（已截断）'));
});

test('AiTraceStore redacts all persisted fields, caps field sizes and keeps account/machine files isolated', (t) => {
  const dir = scratch(t);
  const startedAt = '2026-12-19T00:00:00.000Z';
  const finishedAt = '2026-12-19T00:00:04.210Z';
  const secretPayload = `${SECRETS.join(' ')} ${'长'.repeat(12000)}`;
  const summary = AiTraceStore.appendTrace(dir, {
    id: 'tr_test_101_1',
    taskType: 'patrol_plan',
    taskLabel: `AI 维护规划 ${SECRETS[1]}`,
    accountId: '101',
    repoKey: 'repo:1010',
    repoName: 'alpha',
    providerId: 'cli_codex',
    providerName: 'OpenAI Codex CLI',
    providerKind: 'cli',
    providerTarget: `codex exec -s read-only ${SECRETS[7]}`,
    status: 'ok',
    startedAt,
    finishedAt,
    durationMs: 4210,
    systemPromptPreview: secretPayload,
    inputSummary: secretPayload,
    rawOutput: secretPayload,
    stderrPreview: secretPayload,
    parsedSummary: secretPayload,
    error: `调用失败 ${SECRETS[0]}`,
  });
  assert.equal(summary.id, 'tr_test_101_1');
  assert.equal(summary.accountId, '101');
  assert.equal(summary.providerKind, 'cli');
  assert.equal(Object.hasOwn(summary, 'rawOutput'), false);
  assert.equal(Object.hasOwn(summary, 'inputSummary'), false);
  assertNoFragment(JSON.stringify(summary));

  const file = accountTracesPath(dir, '101');
  assert.ok(file.endsWith(path.join('workbench-memory-accounts', '101', 'ai-traces.jsonl')));
  const rawFile = fs.readFileSync(file, 'utf8');
  assertNoFragment(rawFile);
  assert.match(rawFile, /\[REDACTED\]/);
  const stored = JSON.parse(rawFile.trim());
  for (const key of ['systemPromptPreview', 'inputSummary', 'rawOutput', 'stderrPreview', 'parsedSummary', 'error', 'providerTarget', 'taskLabel']) {
    assert.ok(typeof stored[key] === 'string');
    assert.ok(stored[key].endsWith('…（已截断）') || stored[key].includes('[REDACTED]') || stored[key].length < 200, key);
  }
  assert.ok(stored.systemPromptPreview.length <= LIMITS.systemPromptPreview + '…（已截断）'.length);
  assert.ok(stored.inputSummary.length <= LIMITS.inputSummary + '…（已截断）'.length);
  assert.ok(stored.rawOutput.length <= LIMITS.rawOutput + '…（已截断）'.length);
  assert.ok(stored.stderrPreview.length <= LIMITS.stderrPreview + '…（已截断）'.length);
  assert.ok(stored.parsedSummary.length <= LIMITS.parsedSummary + '…（已截断）'.length);
  assert.ok(stored.error.length <= LIMITS.error + '…（已截断）'.length);

  AiTraceStore.appendTrace(dir, {
    id: 'tr_test_202_1',
    taskType: 'parts_eval',
    taskLabel: '配件适配评估',
    accountId: '202',
    repoKey: 'repo:2020',
    repoName: 'other',
    providerId: 'p2',
    providerName: 'DeepSeek',
    providerKind: 'api',
    providerTarget: 'https://api.example / deepseek-chat',
    status: 'ok',
    startedAt: '2026-12-19T00:02:00.000Z',
    finishedAt: '2026-12-19T00:02:01.000Z',
    durationMs: 1000,
    systemPromptPreview: 's',
    inputSummary: 'i',
    rawOutput: 'r',
    stderrPreview: '',
    parsedSummary: '已评估 1 个候选',
    error: null,
  });
  AiTraceStore.appendTrace(dir, {
    id: 'tr_machine_1',
    taskType: 'model_test',
    taskLabel: '引擎连通测试',
    accountId: null,
    repoKey: null,
    repoName: '',
    providerId: 'p2',
    providerName: 'DeepSeek',
    providerKind: 'api',
    providerTarget: 'https://api.example / deepseek-chat',
    status: 'ok',
    startedAt: '2026-12-19T00:03:00.000Z',
    finishedAt: '2026-12-19T00:03:01.000Z',
    durationMs: 900,
    systemPromptPreview: 's',
    inputSummary: 'i',
    rawOutput: 'OK',
    stderrPreview: '',
    parsedSummary: '回复 OK',
    error: null,
  });
  assert.equal(fs.readFileSync(machineTracesPath(dir), 'utf8').trim().split(/\r?\n/).length, 1);
  assert.equal(fs.readFileSync(accountTracesPath(dir, '202'), 'utf8').trim().split(/\r?\n/).length, 1);

  const account101 = AiTraceStore.listTraces(dir, { accountId: '101', includeMachine: true, limit: 30 });
  assert.deepEqual(account101.items.map((item) => item.id), ['tr_machine_1', 'tr_test_101_1']);
  assert.equal(account101.parseErrorCount, 0);
  assert.equal(account101.items.some((item) => item.id === 'tr_test_202_1'), false);
  assert.equal(account101.items.some((item) => Object.hasOwn(item, 'rawOutput')), false);
  const account101NoMachine = AiTraceStore.listTraces(dir, { accountId: '101', includeMachine: false });
  assert.deepEqual(account101NoMachine.items.map((item) => item.id), ['tr_test_101_1']);
  const account202 = AiTraceStore.listTraces(dir, { accountId: '202', includeMachine: false });
  assert.deepEqual(account202.items.map((item) => item.id), ['tr_test_202_1']);

  assert.equal(AiTraceStore.getTraceDetail(dir, 'tr_test_202_1', { accountId: '101', includeMachine: false }), null);
  const detail101 = AiTraceStore.getTraceDetail(dir, 'tr_test_101_1', { accountId: '101', includeMachine: false });
  assert.equal(detail101.id, 'tr_test_101_1');
  assert.ok(detail101.rawOutput.length > 0);
  assertNoFragment(JSON.stringify(detail101));
  const machineDetail = AiTraceStore.getTraceDetail(dir, 'tr_machine_1', { accountId: '101', includeMachine: true });
  assert.equal(machineDetail.taskType, 'model_test');
  assert.equal(machineDetail.rawOutput, 'OK');

  fs.appendFileSync(file, 'NOT_JSON\n', 'utf8');
  const corrupted = AiTraceStore.listTraces(dir, { accountId: '101', includeMachine: false });
  assert.equal(corrupted.parseErrorCount, 1);
  assert.equal(corrupted.items.length, 1);

  assert.throws(() => requireAccountId('101/../202'), /账号 ID 无效/);
  assert.throws(() => requireAccountId('0'), /账号 ID 无效/);
  assert.throws(() => accountTracesPath(dir, '../202'), /账号 ID 无效/);
  assert.throws(() => AiTraceStore.appendTrace(dir, {
    taskType: 'patrol_plan', status: 'ok', accountId: '101/../202', startedAt, finishedAt,
  }), /账号 ID 无效/);
  assert.throws(() => AiTraceStore.appendTrace(dir, {
    taskType: 'unknown_task', status: 'ok', accountId: '101',
  }), /任务类型无效/);
});

test('AiTraceStore trims to the latest 60 entries after exceeding 120 entries', (t) => {
  const dir = scratch(t);
  const base = Date.parse('2026-01-01T00:00:00.000Z');
  for (let i = 0; i < MAX_TRACE_ENTRIES + 1; i += 1) {
    const stamp = new Date(base + i * 1000).toISOString();
    AiTraceStore.appendTrace(dir, {
      id: `tr_cap_${String(i).padStart(3, '0')}`,
      taskType: 'patrol_plan',
      taskLabel: '容量测试',
      accountId: '101',
      repoKey: null,
      repoName: '',
      providerId: null,
      providerName: null,
      providerKind: null,
      providerTarget: '',
      status: 'ok',
      startedAt: stamp,
      finishedAt: stamp,
      durationMs: 0,
      systemPromptPreview: '',
      inputSummary: '',
      rawOutput: '',
      stderrPreview: '',
      parsedSummary: `entry ${i}`,
      error: null,
    });
  }
  const file = accountTracesPath(dir, '101');
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  assert.equal(lines.length, TRIM_KEEP_ENTRIES);
  const ids = lines.map((line) => JSON.parse(line).id);
  assert.equal(ids[0], `tr_cap_${String(MAX_TRACE_ENTRIES + 1 - TRIM_KEEP_ENTRIES).padStart(3, '0')}`);
  assert.equal(ids[ids.length - 1], `tr_cap_${String(MAX_TRACE_ENTRIES).padStart(3, '0')}`);
  const leftovers = fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
  const listed = AiTraceStore.listTraces(dir, { accountId: '101', includeMachine: false, limit: 200 });
  assert.equal(listed.items.length, TRIM_KEEP_ENTRIES);
  assert.equal(listed.items[0].id, `tr_cap_${String(MAX_TRACE_ENTRIES).padStart(3, '0')}`);
});

test('runtime diagnostics redacts secrets and clears account binding plus memory summary after account stop', (t) => {
  const dir = scratch(t);
  const active = {
    ...emptyRuntimeDiagnostics('1.2.5-beta.3'),
    appRunning: true,
    policy: emptyPolicy(),
    account: { bound: true, accountId: '101', owner: 'octocat', stopped: false },
    models: {
      activeId: 'p1',
      activeName: 'DeepSeek',
      activeKind: 'api',
      callsToday: 2,
      dailyLimit: 40,
      lastPatrolAt: null,
      readError: null,
      providers: [{
        id: 'p1',
        name: 'DeepSeek',
        kind: 'api',
        preset: 'deepseek',
        model: 'deepseek-chat',
        command: '',
        target: `https://api.deepseek.com / deepseek-chat ${SECRETS[1]}`,
        hasKey: true,
      }],
    },
    memorySummary: {
      managedRepoCount: 2,
      activeJobCount: 3,
      guardrailCount: 4,
      activeRuleCount: 1,
      partsCatalogCount: 5,
      baselineCapturedAt: '2026-12-01T00:00:00.000Z',
    },
    recentErrors: [{
      at: '2026-12-19T00:00:00.000Z',
      source: 'patrol_plan',
      message: `失败：${SECRETS[0]} ${SECRETS[7]} ${SECRETS[6]}`,
    }],
  };
  writeRuntimeDiagnostics(dir, active);
  const file = runtimeDiagnosticsPath(dir);
  const raw = fs.readFileSync(file, 'utf8');
  assertNoFragment(raw);
  assert.match(raw, /\[REDACTED\]/);
  const stored = readRuntimeDiagnostics(dir);
  assert.equal(validDiagnostics(stored), true);
  assert.equal(stored.version, 1);
  assert.equal(stored.policy.allowOutboundReadOnlyMcp, true);
  assert.equal(stored.policy.allowMcp, false);
  assert.deepEqual(stored.account, { bound: true, accountId: '101', owner: 'octocat', stopped: false });
  assert.equal(stored.memorySummary.managedRepoCount, 2);
  assert.equal(stored.memorySummary.partsCatalogCount, 5);

  const stopped = writeRuntimeDiagnostics(dir, {
    ...stored,
    account: { bound: true, accountId: '101', owner: 'octocat', stopped: true },
    memorySummary: {
      managedRepoCount: 9,
      activeJobCount: 9,
      guardrailCount: 9,
      activeRuleCount: 9,
      partsCatalogCount: 9,
      baselineCapturedAt: '2026-12-01T00:00:00.000Z',
    },
    recentErrors: [{ at: '2026-12-19T00:01:00.000Z', source: 'account', message: '切换账号停服' }],
  });
  assert.deepEqual(stopped.account, { bound: false, accountId: null, owner: '', stopped: true });
  assert.deepEqual(stopped.memorySummary, emptyMemorySummary());
  const after = readRuntimeDiagnostics(dir);
  assert.deepEqual(after.account, { bound: false, accountId: null, owner: '', stopped: true });
  assert.deepEqual(after.memorySummary, emptyMemorySummary());
  const stoppedRaw = fs.readFileSync(file, 'utf8');
  assert.equal(stoppedRaw.includes('octocat'), false);
  assert.equal(after.account.accountId, null);

  fs.writeFileSync(file, '{broken diagnostics', 'utf8');
  const recovered = writeRuntimeDiagnostics(dir, active);
  assert.equal(validDiagnostics(recovered), true);
  assert.equal(fs.existsSync(`${file}.corrupt.bak`), true);
  assert.equal(validDiagnostics(readRuntimeDiagnostics(dir)), true);
});
