import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AgentEngine } = require('../agent-engine.js');
const { DualGateEngine } = require('../dual-gate-engine.js');

function startMockApiServer() {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    calls.push(body);

    const sys = String(body.messages?.[0]?.content || '');
    const usr = String(body.messages?.[1]?.content || '');

    let message = { content: '' };

    if (sys.includes('主 Agent') || sys.includes('裁判')) {
      message = {
        content: JSON.stringify({
          verdict: 'pass',
          verdictLabel: '放行',
          consensus: 'Mock 多方一致同意当前方案',
          tradeoff: '保持轻量接口，不增加外部依赖',
          steps: ['确认改动范围', '运行离线测试', '合并主分支'],
          handoffPrompt: '按决议落地并运行测试',
        }),
      };
    } else if (usr.includes('CASE_REASONING_ONLY')) {
      message = {
        content: '',
        reasoning_content:
          '深度思考模型结论：此改动未包含单元测试，建议补齐后再合并。',
      };
    } else if (usr.includes('CASE_REJECT')) {
      message = {
        content: JSON.stringify({
          stance: 'reject',
          bullets: ['存在明确安全漏洞，不允许直接放行'],
          keyConcern: '输入未做边界校验',
        }),
      };
    } else if (usr.includes('CASE_PLAIN_TEXT')) {
      message = {
        content: '1. 当前方案思路清晰\n2. 建议补充边界超时测试后再上线',
      };
    } else {
      message = {
        content: JSON.stringify({
          stance: 'approve',
          bullets: ['结构清晰', '无明显风险'],
          keyConcern: '注意保持向后兼容',
        }),
      };
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message }] }));
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        calls,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function createTempSetup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-gate-test-'));
  const cliLogPath = path.join(dir, 'cli-calls.jsonl');
  const mockCliPath = path.join(dir, 'mock-cli.js');

  const mockCliSource = `
const fs = require('fs');
const logPath = process.env.MOCK_CLI_LOG;
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  fs.appendFileSync(logPath, JSON.stringify({ cwd: process.cwd(), len: input.length }) + '\\n');
  if (input.includes('CASE_SLOW_ABORT')) {
    setTimeout(() => {
      process.stdout.write('too late');
      process.exit(0);
    }, 15000);
    return;
  }
  if (input.includes('CASE_PLAIN_TEXT')) {
    process.stdout.write('第一条建议：保持精简\\n第二条建议：补充边界校验');
    return;
  }
  if (input.includes('单引擎多视角把关官')) {
    process.stdout.write(JSON.stringify({
      reviewers: [
        { role: '架构守门员', stance: 'approve', bullets: ['架构边界清晰'], keyConcern: '保持解耦' },
        { role: '红队挑刺官', stance: 'warn', bullets: ['注意超时保护'], keyConcern: '防止进程残留' },
        { role: '工程实用官', stance: 'approve', bullets: ['改动体量克制'], keyConcern: '易维护' }
      ],
      dispute: { hasDispute: false, title: '', sideALabel: '', sideA: '', sideBLabel: '', sideB: '' },
      verdict: 'conditional',
      verdictLabel: '有条件放行',
      consensus: '单引擎 1 次合并完成多视角初筛',
      tradeoff: '省额优先，关键改动建议人工复核',
      steps: ['确认要点', '动手修改', '跑测试'],
      handoffPrompt: '按单引擎决议落地'
    }));
    return;
  }
  process.stdout.write(JSON.stringify({
    stance: 'approve',
    bullets: ['本机 CLI 审阅通过'],
    keyConcern: '保持无硬编码'
  }));
});
`;
  fs.writeFileSync(mockCliPath, mockCliSource, 'utf8');
  process.env.MOCK_CLI_LOG = cliLogPath;

  return {
    dir,
    cliLogPath,
    mockCliPath,
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    },
  };
}

function readCliLogs(cliLogPath) {
  if (!fs.existsSync(cliLogPath)) return [];
  return fs
    .readFileSync(cliLogPath, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test('DualGateEngine universal offline suite (0 real quota)', async (t) => {
  const setup = createTempSetup();
  const api = await startMockApiServer();
  const expectedSandbox = path.join(os.tmpdir(), 'wb-cli-sandbox');

  t.after(async () => {
    await api.close();
    setup.cleanup();
  });

  const agentEngine = new AgentEngine(setup.dir);
  agentEngine.saveModelProvider({
    id: 'mock_cli',
    kind: 'cli',
    name: 'Mock CLI',
    preset: 'custom',
    command: process.execPath,
    args: [setup.mockCliPath],
    model: 'mock-cli',
    setAsActive: true,
  });

  const gateEngine = new DualGateEngine(setup.dir, agentEngine);

  // 1 & 2. Single-engine 1-call consolidation + empty sandbox cwd isolation
  const singleRecord = await gateEngine.runGate({
    domainPack: 'github',
    gate: 'pre',
    mode: 'single',
    enableRound2: true, // Even if passed true, single mode must consolidate to 1 call
    topic: '测试单引擎 1 次合并把关',
    contextText: 'README 摘要',
    leadProviderId: 'mock_cli',
  });

  const cliLogsAfterSingle = readCliLogs(setup.cliLogPath);
  assert.equal(cliLogsAfterSingle.length, 1, 'Single-engine mode must make exactly 1 CLI call');
  assert.equal(
    path.resolve(cliLogsAfterSingle[0].cwd),
    path.resolve(expectedSandbox),
    'CLI process cwd must be isolated to empty wb-cli-sandbox directory',
  );
  assert.equal(singleRecord.reviewers.length, 3);
  assert.equal(singleRecord.verdict, 'conditional');

  // 3. Multi-engine (2 distinct providers: Mock API + Mock CLI, enableRound2: false)
  agentEngine.saveModelProvider({
    id: 'mock_api',
    kind: 'api',
    name: 'Mock API',
    preset: 'custom',
    baseUrl: api.baseUrl,
    model: 'mock-model',
    apiKey: 'test-key-1234',
    setAsActive: false,
  });

  const callsBeforeMulti = api.calls.length;
  const cliCountBeforeMulti = readCliLogs(setup.cliLogPath).length;

  const crossRecord = await gateEngine.runGate({
    domainPack: 'github',
    gate: 'pre',
    mode: 'cross',
    enableRound2: false,
    topic: '测试跨家 2 引擎不重复空转',
    contextText: '仓库上下文',
    leadProviderId: 'mock_api',
    reviewerProviderIds: ['mock_cli', 'mock_api'],
  });

  const apiCallsInCross = api.calls.length - callsBeforeMulti;
  const cliCallsInCross = readCliLogs(setup.cliLogPath).length - cliCountBeforeMulti;
  assert.equal(cliCallsInCross, 1, 'Mock CLI reviewer should be called once');
  assert.equal(apiCallsInCross, 2, 'Mock API should be called once as reviewer and once as lead');
  assert.equal(crossRecord.reviewers.length, 2, 'Must not duplicate providers to pad 3 seats');
  assert.equal(crossRecord.verdict, 'pass');

  const usageAfterMulti = agentEngine.readUsage();
  assert.equal(usageAfterMulti.calls, 4, 'Usage counter must record all 4 calls without race loss');

  // 4a. Reasoning-model reasoning_content fallback
  const reasoningProvider = {
    id: 'mock_api',
    kind: 'api',
    name: 'Mock Reasoning API',
    baseUrl: api.baseUrl,
    model: 'deepseek-reasoner',
    apiKey: 'test-key-1234',
  };
  const reasoningReply = await agentEngine.callProvider(
    reasoningProvider,
    '你是评审',
    'CASE_REASONING_ONLY',
  );
  assert.match(reasoningReply, /深度思考模型结论/);

  // 4b. Non-JSON plain text fallback in single-engine mode (never empty card)
  const plainRecord = await gateEngine.runGate({
    domainPack: 'github',
    gate: 'pre',
    mode: 'single',
    topic: 'CASE_PLAIN_TEXT',
    contextText: '',
    leadProviderId: 'mock_cli',
  });
  assert.ok(plainRecord.consensus.includes('保持精简'), 'Plain-text reply must be preserved');
  assert.equal(plainRecord.verdict, 'conditional');

  // 5. Fail-Closed invariant: reviewer reject must block pass verdict even if chair says pass
  const rejectRecord = await gateEngine.runGate({
    domainPack: 'github',
    gate: 'post',
    mode: 'cross',
    enableRound2: false,
    topic: 'CASE_REJECT',
    contextText: 'PR diff',
    leadProviderId: 'mock_api',
    reviewerProviderIds: ['mock_api', 'mock_cli'],
  });
  assert.notEqual(rejectRecord.verdict, 'pass', 'Reject stance must prevent pass verdict');
  assert.equal(rejectRecord.verdict, 'block');

  // 6. Abort cleanup
  const slowPromise = gateEngine.runGate({
    domainPack: 'github',
    gate: 'pre',
    mode: 'single',
    topic: 'CASE_SLOW_ABORT',
    contextText: '',
    leadProviderId: 'mock_cli',
  });
  setTimeout(() => {
    gateEngine.abortRun();
  }, 150);
  await assert.rejects(slowPromise, /已中止/);
});
