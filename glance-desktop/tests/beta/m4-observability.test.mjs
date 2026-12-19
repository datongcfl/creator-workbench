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
