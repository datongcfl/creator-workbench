import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const memory = require('../../account-memory.js');
const planner = require('../../patrol-planner.js');
const { huntPartsWithMemory } = require('../../parts-advisor.js');
const { AgentEngine } = require('../../agent-engine.js');
const { AiTraceStore, accountTracesPath, machineTracesPath } = require('../../ai-trace.js');

const FIXED_NOW = '2026-12-19T00:00:00.000Z';
const provider = {
  id: 'cli_codex',
  name: 'OpenAI Codex CLI',
  kind: 'cli',
  command: 'codex',
  args: ['exec', '-s', 'read-only'],
};

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-m4-observability-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const fakeScan = async () => ({
  manifests: ['package.json'],
  dependencies: ['marked@^1.0.0', 'react@^19.0.0'],
  scripts: ['test'],
  git: { available: false, dirtyCount: 0, commits: [] },
});

const partRow = (fullName) => ({
  fullName,
  url: `https://github.com/${fullName}`,
  description: `${fullName} description`,
  language: 'TypeScript',
  stars: 123,
  starsText: '123',
  updatedText: '刚刚',
  licenseName: 'MIT License',
  safeLicense: true,
  activeRecently: true,
  alreadyStarred: null,
  starState: 'unknown',
});

function seedPatrolContract(dir) {
  memory.savePatrolPolicy(dir, 101, 'repo:1010', {
    enabled: true,
    scopes: ['deps', 'bugfix', 'feature', 'hygiene'],
    cadenceDays: 7,
    preferredProviderId: null,
    verifyCommands: ['npm test'],
  });
}

test('patrol planner preserves non-JSON raw reply and generated trace on fallback, and surfaces summary plus trace-generatedBy on success', async (t) => {
  const dir = scratch(t);
  seedPatrolContract(dir);
  const repo = { id: '1010', name: 'alpha' };
  const repoMeta = { 'repo:1010': { status: 'active' } };
  const report = {
    checkedAt: FIXED_NOW,
    stale: false,
    sourceTruncated: false,
    truncated: false,
    findings: [{
      repo: 'alpha',
      title: '修复依赖升级后的构建问题',
      reason: '依赖版本落后且构建警告累积',
      suggestion: '核对依赖并补充回归测试',
      priority: 'P1',
    }],
  };
  assert.match(planner.buildAiSystemPrompt(), /"summary"/);
  assert.match(planner.buildAiSystemPrompt(), /"jobs"/);

  const rawChinese = '这是一段中文规划原文，不是严格 JSON。\n建议先升级 marked，再运行 npm test 验证。';
  const fallbackTraces = [];
  const fallback = await planner.generatePatrolJobs({
    userDataDir: dir,
    accountId: 101,
    report,
    repos: [repo],
    repoMeta,
    useAi: true,
    provider,
    callProvider: async () => rawChinese,
    scanRepository: fakeScan,
    now: () => new Date(FIXED_NOW),
    onTrace: async (payload) => {
      fallbackTraces.push(payload);
      return { id: 'tr_patrol_fallback_1' };
    },
  });
  assert.equal(fallback.aiUsed, false);
  assert.equal(fallback.aiSummary, null);
  assert.equal(fallback.aiRawReply, rawChinese);
  assert.match(fallback.aiError, /AI 维护规划失败，已回退规则工单/);
  assert.equal(fallback.providerId, 'cli_codex');
  assert.equal(fallback.providerName, 'OpenAI Codex CLI');
  assert.equal(fallback.providerKind, 'cli');
  assert.equal(fallback.traceId, 'tr_patrol_fallback_1');
  assert.equal(typeof fallback.durationMs, 'number');
  assert.equal(fallbackTraces.length, 1);
  assert.equal(fallbackTraces[0].taskType, 'patrol_plan');
  assert.equal(fallbackTraces[0].status, 'fallback');
  assert.equal(fallbackTraces[0].rawOutput, rawChinese);
  assert.match(fallbackTraces[0].parsedSummary, /已回退规则工单；模型原话/);
  assert.ok(fallbackTraces[0].systemPromptPreview.includes('L0 只读维护规划'));
  assert.ok(fallbackTraces[0].inputSummary.includes('repo:1010'));
  assert.equal(fallbackTraces[0].stderrPreview, '');
  assert.ok(fallbackTraces[0].error);
  for (const job of fallback.jobs) {
    assert.deepEqual(job.generatedBy, { mode: 'rule', providerName: null, providerKind: null, traceId: null });
  }

  const rawSuccess = JSON.stringify({
    summary: '建议优先完成依赖升级，并补充自动化回归验证。',
    jobs: [{
      repoKey: 'repo:1010',
      category: 'deps',
      priority: 'P1',
      title: 'AI 依赖升级工单',
      rationale: 'AI 基于扫描上下文判断依赖升级应优先处理',
      proposedSteps: ['升级 marked 到稳定版', '执行 npm test 验证无回归'],
      contextSummary: '依赖清单显示 marked 版本落后，需要先做回归验证。',
    }],
  });
  const successTraces = [];
  const success = await planner.generatePatrolJobs({
    userDataDir: dir,
    accountId: 101,
    report,
    repos: [repo],
    repoMeta,
    useAi: true,
    provider,
    callProvider: async () => rawSuccess,
    scanRepository: fakeScan,
    now: () => new Date(FIXED_NOW),
    onTrace: async (payload) => {
      successTraces.push(payload);
      return { id: 'tr_patrol_ok_1' };
    },
  });
  assert.equal(success.aiUsed, true);
  assert.equal(success.aiSummary, '建议优先完成依赖升级，并补充自动化回归验证。');
  assert.equal(success.aiRawReply, null);
  assert.equal(success.aiError, null);
  assert.equal(success.providerId, 'cli_codex');
  assert.equal(success.providerName, 'OpenAI Codex CLI');
  assert.equal(success.providerKind, 'cli');
  assert.equal(success.traceId, 'tr_patrol_ok_1');
  assert.equal(typeof success.durationMs, 'number');
  assert.equal(successTraces.length, 1);
  assert.equal(successTraces[0].status, 'ok');
  assert.equal(successTraces[0].rawOutput, rawSuccess);
  assert.equal(successTraces[0].error, null);
  assert.match(successTraces[0].parsedSummary, /已生成 1 条 AI 工单：建议优先完成依赖升级/);
  const aiJob = success.jobs.find((job) => job.title === 'AI 依赖升级工单');
  assert.ok(aiJob);
  assert.deepEqual(aiJob.generatedBy, {
    mode: 'ai',
    providerName: 'OpenAI Codex CLI',
    providerKind: 'cli',
    traceId: 'tr_patrol_ok_1',
  });
  assert.deepEqual(aiJob.brief.proposedSteps, ['升级 marked 到稳定版', '执行 npm test 验证无回归']);
  const ruleJob = success.jobs.find((job) => job.source !== 'ai' && job.title !== 'AI 依赖升级工单');
  if (ruleJob) {
    assert.equal(ruleJob.generatedBy.mode, 'rule');
  }

  const legacyTraces = [];
  const legacy = await planner.generatePatrolJobs({
    userDataDir: dir,
    accountId: 101,
    report: { ...report, checkedAt: '2026-12-20T00:00:00.000Z' },
    repos: [repo],
    repoMeta,
    useAi: true,
    provider,
    callProvider: async () => JSON.stringify({
      jobs: [{
        repoKey: 'repo:1010',
        category: 'hygiene',
        priority: 'P2',
        title: '旧格式工单',
        rationale: '仅包含 jobs 的兼容输出',
        proposedSteps: ['检查文档'],
      }],
    }),
    scanRepository: fakeScan,
    now: () => new Date('2026-12-20T00:00:00.000Z'),
    onTrace: async (payload) => {
      legacyTraces.push(payload);
      return { id: 'tr_patrol_legacy_1' };
    },
  });
  assert.equal(legacy.aiUsed, true);
  assert.equal(legacy.aiSummary, null);
  assert.equal(legacy.traceId, 'tr_patrol_legacy_1');
  assert.equal(legacyTraces[0].status, 'ok');
});

test('parts advisor emits two step traces, preserves raw non-JSON replies and surfaces summary on valid JSON', async (t) => {
  const dir = scratch(t);
  const baseOptions = {
    userDataDir: dir,
    accountId: 101,
    query: 'Markdown 编辑器',
    repoKey: 'repo:1010',
    repoContext: { name: 'alpha', language: 'TypeScript', description: 'demo app' },
    repoMeta: { 'repo:1010': { localPath: 'C:/demo/alpha', status: 'active' } },
    useAi: true,
    provider,
    scanRepository: fakeScan,
  };

  // Step 1 non-JSON fallback keeps the complete Chinese raw reply.
  const rawChinese = '我先看看你的需求，建议直接搜索轻量 Markdown 编辑器。';
  const step1Traces = [];
  const step1Steps = [];
  const fallback = await huntPartsWithMemory({
    ...baseOptions,
    callProvider: async () => rawChinese,
    searchBridge: async (payload) => ({ effectiveQuery: payload.searchTerms || payload.query, items: [partRow('owner/kit')] }),
    onStep: async (label) => { step1Steps.push(label); },
    onTrace: async (payload) => {
      step1Traces.push(payload);
      return { id: 'tr_parts_terms_fallback' };
    },
  });
  assert.equal(fallback.mode, 'rule');
  assert.equal(fallback.aiRawReply, rawChinese);
  assert.equal(fallback.aiSummary, null);
  assert.match(fallback.aiError, /AI 选型增强失败，已回退规则检索/);
  assert.equal(fallback.providerName, 'OpenAI Codex CLI');
  assert.equal(fallback.providerKind, 'cli');
  assert.equal(fallback.traceId, 'tr_parts_terms_fallback');
  assert.equal(typeof fallback.durationMs, 'number');
  assert.deepEqual(step1Steps, ['步骤 1/2：提炼 GitHub 检索词']);
  assert.equal(step1Traces.length, 1);
  assert.equal(step1Traces[0].taskType, 'parts_search_terms');
  assert.equal(step1Traces[0].taskLabel, '步骤 1/2：提炼 GitHub 检索词');
  assert.equal(step1Traces[0].status, 'fallback');
  assert.equal(step1Traces[0].rawOutput, rawChinese);
  assert.match(step1Traces[0].parsedSummary, /已回退规则检索；模型原话/);
  assert.ok(step1Traces[0].error);
  assert.equal(String(step1Traces[0].accountId), '101');
  assert.equal(step1Traces[0].repoKey, 'repo:1010');
  assert.equal(step1Traces[0].providerKind, 'cli');
  assert.equal(fallback.items.length, 1);

  // Step 2 non-JSON fallback keeps step 1 ok and preserves step 2 raw reply.
  const steps2 = [];
  const traces2 = [];
  let step2Call = 0;
  const rawStep2Chinese = '候选 owner/kit 看起来合适，但这段也不是 JSON。';
  const step2Fallback = await huntPartsWithMemory({
    ...baseOptions,
    callProvider: async () => {
      step2Call += 1;
      return step2Call === 1 ? JSON.stringify({ searchTerms: 'markdown editor' }) : rawStep2Chinese;
    },
    searchBridge: async (payload) => ({ effectiveQuery: payload.searchTerms || payload.query, items: [partRow('owner/kit')] }),
    onStep: async (label) => { steps2.push(label); },
    onTrace: async (payload) => {
      traces2.push(payload);
      return { id: payload.taskType === 'parts_search_terms' ? 'tr_parts_terms_ok' : 'tr_parts_eval_fallback' };
    },
  });
  assert.equal(step2Call, 2);
  assert.equal(step2Fallback.mode, 'rule');
  assert.equal(step2Fallback.aiRawReply, rawStep2Chinese);
  assert.match(step2Fallback.aiError, /已回退规则标注/);
  assert.equal(step2Fallback.traceId, 'tr_parts_eval_fallback');
  assert.deepEqual(steps2, ['步骤 1/2：提炼 GitHub 检索词', '步骤 2/2：结合本地依赖评估 1 个候选']);
  assert.equal(traces2.length, 2);
  assert.equal(traces2[0].taskType, 'parts_search_terms');
  assert.equal(traces2[0].status, 'ok');
  assert.equal(traces2[0].parsedSummary, '检索词: markdown editor');
  assert.equal(traces2[1].taskType, 'parts_eval');
  assert.equal(traces2[1].taskLabel, '步骤 2/2：结合本地依赖评估 1 个候选');
  assert.equal(traces2[1].status, 'fallback');
  assert.equal(traces2[1].rawOutput, rawStep2Chinese);
  assert.match(traces2[1].parsedSummary, /已回退规则标注；模型原话/);
  assert.ok(traces2[1].error);

  // Step 1 + step 2 valid JSON expose aiSummary and both trace summaries.
  const steps3 = [];
  const traces3 = [];
  const rawEval = JSON.stringify({
    summary: '推荐 owner/kit，适配 Markdown 渲染需求，接入难度低。',
    evaluations: [{
      fullName: 'owner/kit',
      fitScore: 92,
      fitReason: 'TypeScript 实现且近一年持续维护，与当前仓库技术栈匹配。',
      caution: '',
      difficulty: '低',
    }],
  });
  let call3 = 0;
  const success = await huntPartsWithMemory({
    ...baseOptions,
    callProvider: async () => {
      call3 += 1;
      return call3 === 1 ? JSON.stringify({ searchTerms: 'markdown editor' }) : rawEval;
    },
    searchBridge: async (payload) => ({ effectiveQuery: payload.searchTerms || payload.query, items: [partRow('owner/kit')] }),
    onStep: async (label) => { steps3.push(label); },
    onTrace: async (payload) => {
      traces3.push(payload);
      return { id: payload.taskType === 'parts_search_terms' ? 'tr_parts_terms_ok' : 'tr_parts_eval_ok' };
    },
  });
  assert.equal(call3, 2);
  assert.equal(success.mode, 'ai');
  assert.equal(success.providerId, 'cli_codex');
  assert.equal(success.providerName, 'OpenAI Codex CLI');
  assert.equal(success.providerKind, 'cli');
  assert.equal(success.aiSummary, '推荐 owner/kit，适配 Markdown 渲染需求，接入难度低。');
  assert.equal(success.aiRawReply, null);
  assert.equal(success.aiError, null);
  assert.equal(success.traceId, 'tr_parts_eval_ok');
  assert.equal(typeof success.durationMs, 'number');
  assert.equal(success.items[0].fitScore, 92);
  assert.match(success.items[0].fitReason, /TypeScript 实现/);
  assert.deepEqual(steps3, ['步骤 1/2：提炼 GitHub 检索词', '步骤 2/2：结合本地依赖评估 1 个候选']);
  assert.equal(traces3.length, 2);
  assert.equal(traces3[0].status, 'ok');
  assert.equal(traces3[0].parsedSummary, '检索词: markdown editor');
  assert.equal(traces3[1].status, 'ok');
  assert.equal(traces3[1].parsedSummary, '已评估 1 个候选：推荐 owner/kit，适配 Markdown 渲染需求，接入难度低。');
  assert.equal(traces3[1].rawOutput, rawEval);
  assert.equal(traces3[1].error, null);
});

test('AI planning upgrades an existing ready rule job with AI body and generatedBy, while a later rule scan preserves AI attribution', async (t) => {
  const dir = scratch(t);
  seedPatrolContract(dir);
  const repo = { id: '1010', name: 'alpha' };
  const repoMeta = { 'repo:1010': { status: 'active' } };
  const report = {
    checkedAt: FIXED_NOW,
    stale: false,
    sourceTruncated: false,
    truncated: false,
    findings: [{
      repo: 'alpha',
      title: '修复依赖升级后的构建问题',
      reason: '依赖版本落后且构建警告累积',
      suggestion: '核对依赖并补充回归测试',
      priority: 'P1',
    }],
  };
  const ruleResult = await planner.generatePatrolJobs({
    userDataDir: dir,
    accountId: 101,
    report,
    repos: [repo],
    repoMeta,
    useAi: false,
    scanRepository: fakeScan,
    now: () => new Date(FIXED_NOW),
  });
  const ruleJob = ruleResult.jobs.find((job) => job.title === '修复依赖升级后的构建问题');
  assert.ok(ruleJob);
  assert.equal(ruleJob.status, 'ready');
  assert.equal(ruleJob.generatedBy.mode, 'rule');
  const fingerprint = ruleJob.fingerprint;
  const category = ruleJob.category;

  const rawAi = JSON.stringify({
    summary: 'AI 认为该维护项应升级并优先处理。',
    jobs: [{
      repoKey: 'repo:1010',
      category,
      priority: 'P0',
      title: ruleJob.title,
      rationale: 'AI 升级后的工单背景说明',
      proposedSteps: ['AI 步骤一', 'AI 步骤二'],
      contextSummary: 'AI 上下文摘要：依赖落后且构建告警累积。',
    }],
  });
  const aiResult = await planner.generatePatrolJobs({
    userDataDir: dir,
    accountId: 101,
    report,
    repos: [repo],
    repoMeta,
    useAi: true,
    provider,
    callProvider: async () => rawAi,
    scanRepository: fakeScan,
    now: () => new Date('2026-12-19T00:01:00.000Z'),
    onTrace: async () => ({ id: 'tr_upgrade_ai_1' }),
  });
  assert.equal(aiResult.aiUsed, true);
  const upgraded = aiResult.jobs.find((job) => job.fingerprint === fingerprint);
  assert.ok(upgraded);
  assert.equal(upgraded.id, ruleJob.id);
  assert.equal(upgraded.title, ruleJob.title);
  assert.equal(upgraded.rationale, 'AI 升级后的工单背景说明');
  assert.equal(upgraded.priority, 'P0');
  assert.deepEqual(upgraded.brief.proposedSteps, ['AI 步骤一', 'AI 步骤二']);
  assert.match(upgraded.brief.contextSummary, /AI 上下文摘要/);
  assert.ok(upgraded.brief.handoffPrompt.includes('AI 升级后的工单背景说明'));
  assert.deepEqual(upgraded.generatedBy, {
    mode: 'ai',
    providerName: 'OpenAI Codex CLI',
    providerKind: 'cli',
    traceId: 'tr_upgrade_ai_1',
  });

  const ruleAgain = await planner.generatePatrolJobs({
    userDataDir: dir,
    accountId: 101,
    report,
    repos: [repo],
    repoMeta,
    useAi: false,
    scanRepository: fakeScan,
    now: () => new Date('2026-12-19T00:02:00.000Z'),
  });
  const preserved = ruleAgain.jobs.find((job) => job.fingerprint === fingerprint);
  assert.ok(preserved);
  assert.equal(preserved.rationale, 'AI 升级后的工单背景说明');
  assert.deepEqual(preserved.brief.proposedSteps, ['AI 步骤一', 'AI 步骤二']);
  assert.equal(preserved.generatedBy.mode, 'ai');
  assert.equal(preserved.generatedBy.traceId, 'tr_upgrade_ai_1');
});

test('deep patrol refuses missing accountId and keeps patrol content out of machine traces', async (t) => {
  const dir = scratch(t);
  const engine = new AgentEngine(dir);
  engine.callProvider = async () => '重点建议：先处理 alpha 的 P0 巡检项。';
  const patrolData = {
    stale: true,
    batchId: '9876aa00-5500-4422-bb55-12345678aaac',
    checkedAt: '2026-12-18T04:00:00.000Z',
    findings: [{ priority: 'P0', repo: 'alpha', title: 'private title', reason: 'private reason' }],
  };
  await assert.rejects(() => engine.runDeepPatrol(patrolData, true), /缺少有效账号 ID/);
  assert.equal(fs.existsSync(machineTracesPath(dir)), false);
  await assert.rejects(() => engine.runDeepPatrol(patrolData, true, { accountId: 'bad', provider }), /账号 ID 无效/);
  assert.equal(fs.existsSync(machineTracesPath(dir)), false);
  const result = await engine.runDeepPatrol(patrolData, true, { accountId: '101', provider });
  assert.equal(result.aiSummary, '重点建议：先处理 alpha 的 P0 巡检项。');
  assert.ok(result.traceId);
  assert.equal(fs.existsSync(machineTracesPath(dir)), false);
  const accountFile = accountTracesPath(dir, '101');
  assert.equal(fs.existsSync(accountFile), true);
  const stored = fs.readFileSync(accountFile, 'utf8');
  assert.match(stored, /patrol_summary/);
  assert.match(stored, /"accountId":"101"/);
  const trace = AiTraceStore.getTraceDetail(dir, result.traceId, { accountId: '101', includeMachine: false });
  assert.equal(trace.scanBatchId, patrolData.batchId);
  assert.equal(trace.scanCheckedAt, patrolData.checkedAt);
  assert.ok(Number.isFinite(Date.parse(trace.finishedAt)));
  assert.equal(stored.includes('ai-traces-machine'), false);
});

test('reviewInboxItem aborts the provider signal and never persists an ok trace after cancellation', async (t) => {
  const dir = scratch(t);
  const engine = new AgentEngine(dir);
  const detail = {
    kind: 'pr',
    number: 12,
    title: 'Add feature',
    author: 'octocat',
    repo: 'alpha',
    owner: 'octocat',
    body: 'body',
    files: [{ path: 'src/a.js', additions: 3, deletions: 1 }],
    changedFiles: 1,
    additions: 3,
    deletions: 1,
    mergeable: 'MERGEABLE',
    comments: [],
  };
  let seenSignal = null;
  let releaseStart;
  const started = new Promise((resolve) => { releaseStart = resolve; });
  engine.callProvider = (p, s, u, m, signal) => new Promise((resolve, reject) => {
    seenSignal = signal;
    releaseStart();
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  let cancelled = false;
  const traces = [];
  const pending = engine.reviewInboxItem(detail, true, {
    provider,
    accountId: '101',
    isCancelled: () => cancelled,
    onTrace: async (payload) => {
      traces.push(payload);
      return { id: 'tr_review_abort_1' };
    },
  });
  await started;
  assert.ok(seenSignal && typeof seenSignal.aborted === 'boolean');
  assert.equal(seenSignal.aborted, false);
  cancelled = true;
  await assert.rejects(pending, /GH_ACCOUNT_CHANGED|已中止/);
  assert.equal(traces.length, 1);
  assert.equal(traces[0].status, 'aborted');
  assert.notEqual(traces[0].status, 'ok');
  assert.ok(seenSignal.aborted);

  let called = 0;
  engine.callProvider = async () => { called += 1; return '{}'; };
  await assert.rejects(
    engine.reviewInboxItem(detail, true, {
      provider,
      accountId: '101',
      isCancelled: () => true,
      onTrace: async (payload) => {
        traces.push(payload);
        return { id: 'tr_review_cancel_pre_1' };
      },
    }),
    /GH_ACCOUNT_CHANGED|已中止/,
  );
  assert.equal(called, 0);
  assert.equal(traces[traces.length - 1].status, 'aborted');
});

test('MCP self-check reports failure when diagnostics snapshot is missing, strips bridge token and keeps only self-check core', async (t) => {
  const dir = scratch(t);
  const engine = new AgentEngine(dir);
  const result = await engine.probeWorkbenchMcp();
  assert.equal(result.toolCount, 12);
  assert.equal(result.diagnosticsOk, false);
  assert.equal(result.ok, false);
  const mcpClientText = fs.readFileSync(path.join(process.cwd(), 'mcp-client.js'), 'utf8');
  assert.match(mcpClientText, /delete childEnv\.WORKBENCH_SESSION_TOKEN/);
  assert.match(mcpClientText, /function createRpcFramer/);
  assert.match(mcpClientText, /function runMcpSession/);
  assert.doesNotMatch(mcpClientText, /KNOWN_MCP_COMMANDS|detectLocalMcpCandidates|probeMcpServer|callMcpTool|findExecutable/);
});

test('M3.5 review regressions keep split trace drawer inside wb-body, lift AI activity to App and guard stop semantics', () => {
  const css = fs.readFileSync(path.join(process.cwd(), 'renderer/src/styles/app.css'), 'utf8');
  assert.match(css, /\.wb-pane \{[^}]*position: relative;/);
  assert.match(css, /\.wb-ai-trace-overlay \{[^}]*position: absolute;[^}]*inset: 0;/);
  assert.match(css, /\.wb-ai-trace-drawer \{[^}]*width: min\(640px, 100%\);/);
  const app = fs.readFileSync(path.join(process.cwd(), 'renderer/src/App.tsx'), 'utf8');
  assert.match(app, /const \[aiActivity, setAiActivity\]/);
  assert.match(app, /window\.workbenchAPI\.onAiActivity\(\(payload: AiActivityPayload\)/);
  assert.match(app, /setAiActivity\(\{ activeRun: null, activeRuns: \[\], latestTrace: null \}\)/);
  assert.match(app, /<PatrolPane[\s\S]*?aiActivity=\{aiActivity\}/);
  const bar = fs.readFileSync(path.join(process.cwd(), 'renderer/src/components/AiEngineBar.tsx'), 'utf8');
  assert.match(bar, /aiActivity\?: AiActivityPayload/);
  assert.match(bar, /aiActivity\.activeRuns \?\? \(aiActivity\.activeRun/);
  const main = fs.readFileSync(path.join(process.cwd(), 'main.js'), 'utf8');
  assert.match(main, /function finishAiRun\(runId, latestTrace = null\)/);
  assert.match(main, /aiTasks\.finish\(runId, trace\);/);
  assert.match(main, /const trace = \(!accountStopped && !quitting && latestTrace\) \? toTraceSummary\(latestTrace\) : null;/);
  const smoke = fs.readFileSync(path.join(process.cwd(), 'scripts/smoke-beta-driver.mjs'), 'utf8');
  assert.match(smoke, /await waitFor\(activate\('分屏'\), 'M4 split-mode control before trace drawer check'\)/);
  assert.match(smoke, /M4 split layout active before trace drawer check/);
  assert.match(smoke, /M4 split-mode trace drawer stays inside visible \.wb-body/);
  assert.match(smoke, /M4 overview control after split trace and live board checks/);
  assert.match(smoke, /M4 split-mode CLI live activity banner/);
  assert.match(smoke, /M4 CLI live activity survives patrol tab unmount/);
  assert.match(smoke, /M4 split-mode cloud live activity banner/);
  assert.match(smoke, /M4 latest CLI trace summary after run finishes/);
  const patrol = fs.readFileSync(path.join(process.cwd(), 'renderer/src/components/PatrolPane.tsx'), 'utf8');
  assert.match(patrol, /: report\?\.aiSummary/);
  assert.match(patrol, /aiSummary: report\.aiSummary/);
  assert.doesNotMatch(patrol, /report\?\.aiSummary && !aiConclusion/, 'one shared AI conclusion renderer');
  const parts = fs.readFileSync(path.join(process.cwd(), 'renderer/src/components/PartsHunterPane.tsx'), 'utf8');
  assert.match(parts, /AI 选型已回退规则检索/);
  assert.match(parts, /result\.mode === 'ai'/);
  const inbox = fs.readFileSync(path.join(process.cwd(), 'renderer/src/components/InboxPane.tsx'), 'utf8');
  assert.match(inbox, /review\.aiRawReply/);
  assert.match(inbox, /review\.providerKind/);
});
