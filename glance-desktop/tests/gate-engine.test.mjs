import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AgentEngine } = require('../agent-engine.js');
const { DualGateEngine } = require('../dual-gate-engine.js');
const { AuditLog } = require('../audit-log.js');
const mcpClient = require('../mcp-client.js');

function startMockApiServer() {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    calls.push(body);

    const sys = String(body.messages?.[0]?.content || '');
    const usr = String(body.messages?.[1]?.content || '');

    if (usr.includes('CASE_CHAIR_FAIL') && (sys.includes('主 Agent') || sys.includes('裁判'))) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Mock chair failure');
      return;
    }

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
  const hungMcpPath = path.join(dir, 'hung-mcp.js');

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
  if (input.includes('CASE_SINGLE_ONE_ROLE')) {
    process.stdout.write(JSON.stringify({
      reviewers: [
        { role: '架构守门员', stance: 'approve', bullets: ['仅返回一个视角却声称放行'], keyConcern: '缺少另外两个视角' }
      ],
      verdict: 'pass',
      verdictLabel: '放行',
      consensus: '假装完整',
      tradeoff: '无',
      steps: ['直接合并'],
      handoffPrompt: '直接合并'
    }));
    return;
  }
  if (input.includes('单引擎多视角把关官')) {
    process.stdout.write(JSON.stringify({
      reviewers: [
        { role: '架构守门员', stance: 'approve', bullets: ['架构边界清晰'], keyConcern: '保持解耦' },
        { role: '红队挑刺官', stance: 'approve', bullets: ['边界校验完备'], keyConcern: '无' },
        { role: '工程实用官', stance: 'approve', bullets: ['改动体量克制'], keyConcern: '易维护' }
      ],
      dispute: { hasDispute: false, title: '', sideALabel: '', sideA: '', sideBLabel: '', sideB: '' },
      verdict: 'pass',
      verdictLabel: '放行',
      consensus: '单引擎 1 次合并完成 3 视角审查',
      tradeoff: '省额优先',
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
  fs.writeFileSync(hungMcpPath, 'setInterval(() => {}, 10000);', 'utf8');
  process.env.MOCK_CLI_LOG = cliLogPath;

  return {
    dir,
    cliLogPath,
    mockCliPath,
    hungMcpPath,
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

test('DualGateEngine V1.2.1 governance & universal offline suite (0 real quota)', async (t) => {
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

  // 1 & 2. Single-engine complete 3 perspectives -> 1 call, empty sandbox cwd, verdict pass
  const singleRecord = await gateEngine.runGate({
    domainPack: 'github',
    gate: 'pre',
    mode: 'single',
    enableRound2: true,
    topic: '测试单引擎完整 3 视角 1 次合并把关',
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
  assert.equal(singleRecord.status, 'complete');
  assert.equal(singleRecord.verdict, 'pass');
  assert.equal(singleRecord.canAuthorizeMerge, true);

  // 3. Single-engine incomplete (only 1 perspective returned + "verdict":"pass") -> MUST be incomplete, NOT pass
  const incompleteSingle = await gateEngine.runGate({
    domainPack: 'github',
    gate: 'pre',
    mode: 'single',
    topic: 'CASE_SINGLE_ONE_ROLE',
    contextText: '摘要',
    leadProviderId: 'mock_cli',
  });
  assert.equal(incompleteSingle.verdict, 'incomplete', '1/3 perspectives must never pass');
  assert.equal(incompleteSingle.status, 'incomplete');
  assert.equal(incompleteSingle.canAuthorizeMerge, false);
  assert.match(incompleteSingle.verdictLabel, /未完成/);

  // 4. Add Mock API for multi-engine + PR review + chair-failure tests
  agentEngine.saveModelProvider({
    id: 'mock_api',
    kind: 'api',
    name: 'Mock API',
    preset: 'custom',
    baseUrl: api.baseUrl,
    model: 'mock-model',
    apiKey: 'test-key-1234',
    setAsActive: true,
  });

  // 5. Ordinary PR click MUST NOT exfiltrate to active cloud model; only forceAi=true calls API
  const callsBeforeClick = api.calls.length;
  const prDetail = {
    owner: 'owner',
    kind: 'pr',
    repo: 'demo-repo',
    number: 12,
    title: 'Fix auth check',
    body: 'Sensitive PR body that must not leave machine on ordinary click',
    state: 'OPEN',
    mergeable: 'MERGEABLE',
    additions: 10,
    deletions: 2,
    changedFiles: 1,
    files: [{ path: 'src/auth.ts', additions: 10, deletions: 2 }],
    comments: [],
    labels: [],
    headRefName: 'fix/auth',
    headRefOid: 'sha1111111111111111111111111111111111111',
    baseRefName: 'main',
    author: 'dev',
    updatedAt: new Date().toISOString(),
    url: 'https://github.com/owner/demo-repo/pull/12',
    readmeSnippet: 'Secret README',
  };
  const ruleOnlyReview = await agentEngine.reviewInboxItem(prDetail, false);
  assert.equal(ruleOnlyReview.mode, 'rule');
  assert.equal(api.calls.length, callsBeforeClick, 'Ordinary PR click must make 0 AI calls');

  const explicitAiReview = await agentEngine.reviewInboxItem(prDetail, true);
  assert.equal(explicitAiReview.mode, 'ai');
  assert.equal(api.calls.length, callsBeforeClick + 1, 'Explicit AI review should make 1 AI call');

  // 6. Cross-engine complete post-gate bound to headSha -> canAuthorizeMerge = true
  const callsBeforeMulti = api.calls.length;
  const cliCountBeforeMulti = readCliLogs(setup.cliLogPath).length;
  const crossPostRecord = await gateEngine.runGate({
    domainPack: 'github',
    gate: 'post',
    mode: 'cross',
    enableRound2: false,
    targetRepo: 'demo-repo',
    targetInboxItem: {
      repo: 'demo-repo',
      number: 12,
      kind: 'pr',
      url: prDetail.url,
      title: prDetail.title,
      headRefOid: prDetail.headRefOid,
    },
    targetHeadSha: prDetail.headRefOid,
    topic: '审查 PR #12',
    contextText: 'PR diff',
    leadProviderId: 'mock_api',
    reviewerProviderIds: ['mock_cli', 'mock_api'],
  });
  assert.equal(readCliLogs(setup.cliLogPath).length - cliCountBeforeMulti, 1);
  assert.equal(api.calls.length - callsBeforeMulti, 2);
  assert.equal(crossPostRecord.reviewers.length, 2);
  assert.equal(crossPostRecord.status, 'complete');
  assert.equal(crossPostRecord.verdict, 'pass');
  assert.equal(crossPostRecord.canAuthorizeMerge, true);

  // 7. Merge authorization check: exact SHA passes, drifted SHA or missing PR blocks
  const okAuth = gateEngine.checkMergeAuthorization({
    repo: 'demo-repo',
    number: 12,
    headSha: prDetail.headRefOid,
  });
  assert.equal(okAuth.allowed, true);
  assert.equal(okAuth.gateRecordId, crossPostRecord.id);

  const driftedAuth = gateEngine.checkMergeAuthorization({
    repo: 'demo-repo',
    number: 12,
    headSha: 'sha2222222222222222222222222222222222222',
  });
  assert.equal(driftedAuth.allowed, false);
  assert.match(driftedAuth.reason, /提交已变更/);

  // 8. Cross-engine chair failure -> MUST be incomplete, NOT "已完成多方评审"
  const chairFailRecord = await gateEngine.runGate({
    domainPack: 'github',
    gate: 'post',
    mode: 'cross',
    enableRound2: false,
    targetRepo: 'demo-repo',
    targetInboxItem: {
      repo: 'demo-repo',
      number: 13,
      kind: 'pr',
      url: 'https://github.com/owner/demo-repo/pull/13',
      title: 'PR 13',
      headRefOid: 'sha3333',
    },
    targetHeadSha: 'sha3333',
    topic: 'CASE_CHAIR_FAIL',
    contextText: 'PR diff',
    leadProviderId: 'mock_api',
    reviewerProviderIds: ['mock_cli', 'mock_api'],
  });
  assert.equal(chairFailRecord.verdict, 'incomplete');
  assert.equal(chairFailRecord.status, 'incomplete');
  assert.equal(chairFailRecord.canAuthorizeMerge, false);
  assert.match(chairFailRecord.verdictLabel, /未完成/);
  assert.doesNotMatch(chairFailRecord.consensus, /已完成多方评审/);

  const chairFailMergeAuth = gateEngine.checkMergeAuthorization({
    repo: 'demo-repo',
    number: 13,
    headSha: 'sha3333',
  });
  assert.equal(chairFailMergeAuth.allowed, false);

  // 9. Reasoning-model & plain-text fallback
  const reasoningReply = await agentEngine.callProvider(
    {
      id: 'mock_api',
      kind: 'api',
      name: 'Mock Reasoning API',
      baseUrl: api.baseUrl,
      model: 'deepseek-reasoner',
      apiKey: 'test-key-1234',
    },
    '你是评审',
    'CASE_REASONING_ONLY',
  );
  assert.match(reasoningReply, /深度思考模型结论/);

  const plainRecord = await gateEngine.runGate({
    domainPack: 'github',
    gate: 'pre',
    mode: 'single',
    topic: 'CASE_PLAIN_TEXT',
    contextText: '',
    leadProviderId: 'mock_cli',
  });
  assert.ok(plainRecord.consensus.includes('保持精简'));
  assert.equal(plainRecord.verdict, 'incomplete');
  assert.equal(plainRecord.canAuthorizeMerge, false);

  // 10. Reject stance blocks pass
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
  assert.equal(rejectRecord.verdict, 'block');
  assert.equal(rejectRecord.canAuthorizeMerge, false);

  // 11. Honest read errors on corrupted config/history & AuditLog read/write
  const corruptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-corrupt-'));
  try {
    fs.writeFileSync(path.join(corruptDir, 'ai-models.json'), '{bad json', 'utf8');
    fs.writeFileSync(path.join(corruptDir, 'gate-history.json'), '{bad json', 'utf8');
    const corruptAgent = new AgentEngine(corruptDir);
    const corruptGate = new DualGateEngine(corruptDir, corruptAgent);
    assert.ok(corruptAgent.getPublicModelConfig().readError, 'Corrupted ai-models.json must report readError');
    assert.ok(corruptGate.getConfig().readError, 'Corrupted gate-history.json must report readError');

    const audit = new AuditLog(corruptDir);
    audit.append({
      action: 'pr_merge',
      owner: 'owner',
      repo: 'demo-repo',
      number: 12,
      kind: 'pr',
      headSha: 'abc1234',
      gateRecordId: crossPostRecord.id,
      ok: true,
      url: prDetail.url,
    });
    fs.appendFileSync(audit.logPath, 'CORRUPT_LINE\n', 'utf8');
    const auditRead = audit.read(20);
    assert.equal(auditRead.items.length, 1);
    assert.equal(auditRead.items[0].headSha, 'abc1234');
    assert.ok(auditRead.readError, 'Corrupted audit log line must surface readError');
  } finally {
    fs.rmSync(corruptDir, { recursive: true, force: true });
  }

  // 12. MCP clean exit on stdin close + hung MCP timeout termination
  const mcpPath = path.resolve(import.meta.dirname, '..', 'workbench-mcp.mjs');
  const mcpExitCode = await new Promise((resolve) => {
    const child = spawn(process.execPath, [mcpPath], {
      env: { ...process.env, WORKBENCH_USER_DATA: setup.dir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.on('exit', (code) => resolve(code));
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })}\n`,
    );
    setTimeout(() => child.stdin.end(), 120);
  });
  assert.equal(mcpExitCode, 0, 'workbench-mcp.mjs must exit cleanly with code 0 when stdin closes');

  await assert.rejects(
    mcpClient.callMcpTool(
      { command: process.execPath, args: [setup.hungMcpPath] },
      'ping',
      {},
      1500,
    ),
  );

  // 13. Abort cleanup on slow CLI
  const slowPromise = gateEngine.runGate({
    domainPack: 'github',
    gate: 'pre',
    mode: 'single',
    topic: 'CASE_SLOW_ABORT',
    contextText: '',
    leadProviderId: 'mock_cli',
  });
  setTimeout(() => gateEngine.abortRun(), 150);
  await assert.rejects(slowPromise, /已中止/);
});
