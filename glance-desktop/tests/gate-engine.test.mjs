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
const { WriteGateway, ALLOWED_WRITE_ACTIONS } = require('../write-guard.js');
const mcpClient = require('../mcp-client.js');
import { createBridge, startBridgeServer } from '../../glance-github/github-bridge.mjs';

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
  if (input.includes('CASE_SINGLE_DUPLICATE_ROLE')) {
    process.stdout.write(JSON.stringify({
      reviewers: [
        { role: '架构守门员', stance: 'approve', bullets: ['重复视角 1'], keyConcern: '无' },
        { role: '架构守门员', stance: 'approve', bullets: ['重复视角 2'], keyConcern: '无' },
        { role: '架构守门员', stance: 'approve', bullets: ['重复视角 3'], keyConcern: '无' }
      ],
      verdict: 'pass',
      verdictLabel: '放行',
      consensus: '三个重复视角假装完整',
      tradeoff: '无',
      steps: ['直接合并'],
      handoffPrompt: '直接合并'
    }));
    return;
  }
  if (input.includes('CASE_SINGLE_EMPTY_ROLE')) {
    process.stdout.write(JSON.stringify({
      reviewers: [
        { role: '架构守门员', stance: 'approve', bullets: ['有效'], keyConcern: '无' },
        { role: '', stance: 'approve', bullets: ['缺角色名'], keyConcern: '无' },
        { role: '工程实用官', stance: 'approve', bullets: [], keyConcern: '空要点' }
      ],
      verdict: 'pass',
      verdictLabel: '放行',
      consensus: '缺角色名与空要点',
      tradeoff: '无',
      steps: ['直接合并'],
      handoffPrompt: '直接合并'
    }));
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

  // 14. Single-engine 3 duplicate perspectives or empty role/bullets -> MUST be incomplete, NOT pass
  const dupRoleRecord = await gateEngine.runGate({
    domainPack: 'github',
    gate: 'pre',
    mode: 'single',
    topic: 'CASE_SINGLE_DUPLICATE_ROLE',
    contextText: '摘要',
    leadProviderId: 'mock_cli',
  });
  assert.equal(dupRoleRecord.verdict, 'incomplete', '3 duplicate roles must never pass');
  assert.equal(dupRoleRecord.status, 'incomplete');
  assert.equal(dupRoleRecord.canAuthorizeMerge, false);
  assert.match(dupRoleRecord.verdictLabel, /缺少独立视角/);

  const emptyRoleRecord = await gateEngine.runGate({
    domainPack: 'github',
    gate: 'pre',
    mode: 'single',
    topic: 'CASE_SINGLE_EMPTY_ROLE',
    contextText: '摘要',
    leadProviderId: 'mock_cli',
  });
  assert.equal(emptyRoleRecord.verdict, 'incomplete', 'Missing role or empty bullets must never pass');
  assert.equal(emptyRoleRecord.canAuthorizeMerge, false);
});

test('WriteGateway V1.2.2 unified authorization & non-fatal local audit failure', async () => {
  const setup = createTempSetup();
  try {
    const agentEngine = new AgentEngine(setup.dir);
    const gateEngine = new DualGateEngine(setup.dir, agentEngine);
    const audit = new AuditLog(setup.dir);

    // 1. Read-only mode blocks all 7 write actions
    const readOnlyGw = new WriteGateway({
      dualGateEngine: gateEngine,
      auditLog: audit,
      getOwner: () => 'owner',
      allowWrites: false,
    });
    for (const action of ALLOWED_WRITE_ACTIONS) {
      await assert.rejects(
        readOnlyGw.executeWrite(
          { action, repo: 'demo', fullName: 'owner/demo', number: 1, title: 't', expectedHeadSha: 'sha1' },
          async () => ({ ok: true }),
        ),
        /只读保护模式/,
      );
    }

    // 2. Normal mode: unauthorized pr_merge blocked, authorized pr_merge with failing disk audit still succeeds with auditWarning
    gateEngine.writeHistory([
      {
        id: 'gate_ok_1',
        gate: 'post',
        status: 'complete',
        verdict: 'pass',
        canAuthorizeMerge: true,
        targetRepo: 'demo',
        targetInboxItem: { repo: 'demo', number: 7, kind: 'pr', headRefOid: 'sha_ok_7' },
        targetHeadSha: 'sha_ok_7',
      },
    ]);

    const failingAudit = {
      append() {
        throw new Error('ENOSPC: no space left on device');
      },
    };
    const gw = new WriteGateway({
      dualGateEngine: gateEngine,
      auditLog: failingAudit,
      getOwner: () => 'owner',
    });

    let remoteCalled = 0;
    const mergeRes = await gw.executeWrite(
      {
        action: 'pr_merge',
        repo: 'demo',
        number: 7,
        kind: 'pr',
        expectedHeadSha: 'sha_ok_7',
      },
      async () => {
        remoteCalled += 1;
        return { owner: 'owner', headSha: 'sha_ok_7', url: 'https://github.com/owner/demo/pull/7' };
      },
    );
    assert.equal(remoteCalled, 1);
    assert.equal(mergeRes.ok, true);
    assert.equal(mergeRes.auditRecorded, false);
    assert.match(mergeRes.auditWarning, /远端写入已成功/);
    assert.match(mergeRes.auditWarning, /请勿重复点击/);

    // 3. Remote failure + failing disk audit must surface original remote error, not audit error
    await assert.rejects(
      gw.executeWrite(
        { action: 'issue_create', repo: 'demo', title: 'Test' },
        async () => {
          throw new Error('GitHub 502 Bad Gateway');
        },
      ),
      /GitHub 502 Bad Gateway/,
    );
  } finally {
    setup.cleanup();
  }
});

test('GitHub Bridge V1.2.2 atomic SHA merge, 31-item pagination, and stale-cache honesty', async () => {
  const ghRawCalls = [];
  let mergeShouldFailMismatch = false;
  let nowMs = new Date('2026-12-17T10:00:00.000Z').getTime();
  let upstreamFail = false;
  let prTotal = 31;

  const makeSearchItem = (kind, idx) => ({
    number: idx,
    title: `${kind.toUpperCase()} Item ${idx}`,
    html_url: `https://github.com/owner/demo/${kind === 'pr' ? 'pull' : 'issues'}/${idx}`,
    repository_url: 'https://api.github.com/repos/owner/demo',
    user: { login: 'owner' },
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: `2026-12-17T0${Math.min(9, idx % 10)}:00:00.000Z`,
    comments: idx % 3,
  });

  const bridgeSetup = createTempSetup();
  const bridgeAgent = new AgentEngine(bridgeSetup.dir);
  const bridgeGate = new DualGateEngine(bridgeSetup.dir, bridgeAgent);
  bridgeGate.writeHistory([
    {
      id: 'gate_ok_5',
      gate: 'post',
      status: 'complete',
      verdict: 'pass',
      canAuthorizeMerge: true,
      targetRepo: 'demo',
      targetInboxItem: { repo: 'demo', number: 5, kind: 'pr', headRefOid: 'sha_expected_123' },
      targetHeadSha: 'sha_expected_123',
    },
  ]);

  const bridge = createBridge({
    initialOwner: 'owner',
    dualGateEngine: bridgeGate,
    auditLog: new AuditLog(bridgeSetup.dir),
    cacheTtlMs: 60_000,
    inboxPageSize: 30,
    inboxMaxPages: 5,
    reposPageSize: 30,
    reposMaxPages: 5,
    now: () => nowMs,
    runGhRaw: async (args) => {
      ghRawCalls.push(args);
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({ headRefOid: 'sha_expected_123', state: 'OPEN', url: 'https://github.com/owner/demo/pull/5' });
      }
      if (args[0] === 'pr' && args[1] === 'merge') {
        if (mergeShouldFailMismatch) {
          throw new Error('Head commit sha_expected_123 does not match remote');
        }
        return 'Merged';
      }
      if (args[0] === 'pr' && args[1] === 'comment') {
        return 'Commented';
      }
      if (args[0] === 'api') {
        if (upstreamFail) {
          throw new Error('GitHub API 503 Service Unavailable');
        }
        const endpoint = String(args[1] || '');
        if (endpoint.startsWith('user/repos')) {
          return JSON.stringify([
            {
              name: 'demo',
              description: 'Demo repo',
              private: false,
              language: 'TypeScript',
              stargazers_count: 5,
              updated_at: '2026-12-17T09:00:00.000Z',
              html_url: 'https://github.com/owner/demo',
            },
          ]);
        }
        if (endpoint.startsWith('search/issues')) {
          const isPr = endpoint.includes('is%3Apr');
          const pageMatch = endpoint.match(/[?&]page=(\d+)/);
          const page = pageMatch ? Number(pageMatch[1]) : 1;
          if (!isPr) {
            return JSON.stringify({ total_count: 0, incomplete_results: false, items: [] });
          }
          const start = (page - 1) * 30;
          const count = Math.max(0, Math.min(30, prTotal - start));
          const items = Array.from({ length: count }, (_, i) => makeSearchItem('pr', start + i + 1));
          return JSON.stringify({ total_count: prTotal, incomplete_results: false, items });
        }
      }
      return '{}';
    },
  });

  // 1. Atomic SHA merge: mismatch fails immediately without squash fallback or orphan comment
  mergeShouldFailMismatch = true;
  await assert.rejects(
    bridge.approveInboxItem({
      repo: 'demo',
      number: 5,
      kind: 'pr',
      comment: 'LGTM',
      expectedHeadSha: 'sha_expected_123',
    }),
    /does not match/,
  );
  assert.equal(
    ghRawCalls.filter((a) => a[0] === 'pr' && a[1] === 'merge').length,
    1,
    'Head SHA mismatch must NOT retry with --squash',
  );
  assert.equal(
    ghRawCalls.filter((a) => a[0] === 'pr' && a[1] === 'comment').length,
    0,
    'Failed merge must NOT leave orphan comment',
  );

  // 2. Atomic SHA merge success passes --match-head-commit and posts comment afterwards
  ghRawCalls.length = 0;
  mergeShouldFailMismatch = false;
  const okMerge = await bridge.approveInboxItem({
    repo: 'demo',
    number: 5,
    kind: 'pr',
    comment: 'LGTM',
    expectedHeadSha: 'sha_expected_123',
  });
  assert.equal(okMerge.ok, true);
  const mergeCall = ghRawCalls.find((a) => a[0] === 'pr' && a[1] === 'merge');
  assert.ok(mergeCall.includes('--match-head-commit'));
  assert.ok(mergeCall.includes('sha_expected_123'));
  assert.equal(ghRawCalls.filter((a) => a[0] === 'pr' && a[1] === 'comment').length, 1);

  // 3. 31-item pagination returns all 31 items
  const inbox31 = await bridge.loadInbox();
  assert.equal(inbox31.items.length, 31);
  assert.equal(inbox31.returnedCount, 31);
  assert.equal(inbox31.totalCount, 31);
  assert.equal(inbox31.truncated, false);
  assert.equal(inbox31.stale, false);

  // 4. Stale cache honesty: after TTL expires and upstream fails, checkedAt stays T0 and stale=true
  const patrolT0 = await bridge.buildPatrolReport();
  assert.equal(patrolT0.stale, false);
  assert.equal(patrolT0.checkedAt, '2026-12-17T10:00:00.000Z');

  nowMs += 120_000; // advance 2 minutes past 60s TTL
  upstreamFail = true;
  const patrolT1 = await bridge.buildPatrolReport();
  assert.equal(patrolT1.stale, true);
  assert.match(patrolT1.staleError, /503/);
  assert.equal(
    patrolT1.checkedAt,
    '2026-12-17T10:00:00.000Z',
    'Stale fallback must preserve original fetchedAt instead of faking current time',
  );

  // 5. Truncation disclosure when total_count exceeds maxPages * pageSize
  const cappedBridge = createBridge({
    initialOwner: 'owner',
    inboxPageSize: 30,
    inboxMaxPages: 1,
    runGhRaw: async (args) => {
      const endpoint = String(args[1] || '');
      if (endpoint.includes('is%3Apr')) {
        return JSON.stringify({
          total_count: 35,
          incomplete_results: false,
          items: Array.from({ length: 30 }, (_, i) => makeSearchItem('pr', i + 1)),
        });
      }
      return JSON.stringify({ total_count: 0, incomplete_results: false, items: [] });
    },
  });
  const cappedInbox = await cappedBridge.loadInbox();
  assert.equal(cappedInbox.returnedCount, 30);
  assert.equal(cappedInbox.totalCount, 35);
  assert.equal(cappedInbox.truncated, true);
  assert.match(cappedInbox.truncationWarning, /35/);

  // 6. GatePane UI completion notice does not unconditionally report success
  const gatePaneSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '..', 'renderer', 'src', 'components', 'GatePane.tsx'),
    'utf8',
  );
  assert.match(gatePaneSrc, /formatGateCompletionNotice/);
  assert.match(gatePaneSrc, /把关未完成：/);
  assert.match(gatePaneSrc, /把关已阻断：/);
  bridgeSetup.cleanup();
});

test('V1.2.3 refresh honesty, cache anti-regression, and bridge unified write authorization', async () => {
  const setup = createTempSetup();
  let upstreamFail = false;
  let ghWriteCalls = 0;
  let releaseSlowFetch;
  let slowMode = false;
  let fetchCount = 0;

  const makeItem = (idx) => ({
    number: idx,
    title: `PR ${idx}`,
    html_url: `https://github.com/owner/demo/pull/${idx}`,
    repository_url: 'https://api.github.com/repos/owner/demo',
    user: { login: 'owner' },
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: '2026-12-17T08:00:00.000Z',
    comments: 0,
  });

  const agentEngine = new AgentEngine(setup.dir);
  const gateEngine = new DualGateEngine(setup.dir, agentEngine);
  const audit = new AuditLog(setup.dir);
  gateEngine.writeHistory([
    {
      id: 'gate_ok_9',
      gate: 'post',
      status: 'complete',
      verdict: 'pass',
      canAuthorizeMerge: true,
      targetRepo: 'demo',
      targetInboxItem: { repo: 'demo', number: 9, kind: 'pr', headRefOid: 'sha_ok_9' },
      targetHeadSha: 'sha_ok_9',
    },
  ]);

  const bridge = createBridge({
    initialOwner: 'owner',
    dualGateEngine: gateEngine,
    auditLog: audit,
    writeToken: 'secret-token-123',
    requireToken: true,
    runGhRaw: async (args) => {
      if (args[0] === 'pr' && (args[1] === 'merge' || args[1] === 'comment' || args[1] === 'close')) {
        ghWriteCalls += 1;
        return 'ok';
      }
      if (args[0] === 'issue') {
        ghWriteCalls += 1;
        return 'https://github.com/owner/demo/issues/99';
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({ headRefOid: 'sha_ok_9', state: 'OPEN', url: 'https://github.com/owner/demo/pull/9' });
      }
      if (args[0] === 'api') {
        const endpoint = String(args[1] || '');
        if (endpoint.startsWith('user/starred/')) {
          ghWriteCalls += 1;
          return '';
        }
        if (upstreamFail) {
          throw new Error('GitHub 503 Upstream Error');
        }
        if (endpoint.startsWith('user/repos')) {
          return JSON.stringify([
            {
              name: 'demo',
              description: 'Demo',
              private: false,
              language: 'TypeScript',
              stargazers_count: 1,
              updated_at: '2026-12-17T08:00:00.000Z',
              html_url: 'https://github.com/owner/demo',
            },
          ]);
        }
        if (endpoint.startsWith('users/owner/starred') || endpoint.startsWith('users/owner/events')) {
          return JSON.stringify([]);
        }
        if (endpoint.startsWith('search/issues')) {
          if (!endpoint.includes('is%3Apr')) {
            return JSON.stringify({ total_count: 0, incomplete_results: false, items: [] });
          }
          fetchCount += 1;
          const callNum = fetchCount;
          if (slowMode && callNum === 1) {
            await new Promise((resolve) => {
              releaseSlowFetch = resolve;
            });
            return JSON.stringify({
              total_count: 8,
              incomplete_results: false,
              items: Array.from({ length: 8 }, (_, i) => makeItem(i + 1)),
            });
          }
          return JSON.stringify({
            total_count: 9,
            incomplete_results: false,
            items: Array.from({ length: 9 }, (_, i) => makeItem(i + 1)),
          });
        }
      }
      return '{}';
    },
  });

  // 1. Slow stale request (8 items) resolving AFTER newer forceRefresh (9 items) MUST NOT overwrite 9-item cache
  slowMode = true;
  const slowInboxPromise = bridge.loadInbox();
  await new Promise((r) => setTimeout(r, 20));
  const fastInbox = await bridge.loadInbox({ forceRefresh: true });
  assert.equal(fastInbox.items.length, 9);
  assert.equal(bridge.cache.get('inbox').data.items.length, 9);

  releaseSlowFetch();
  await slowInboxPromise;
  const afterSlow = await bridge.loadInbox();
  assert.equal(afterSlow.items.length, 9, 'Late 8-item response must never overwrite newer 9-item cache');
  assert.equal(bridge.cache.get('inbox').data.items.length, 9);
  slowMode = false;

  // 2. HTTP server checks: /api/refresh failure -> 502 + ok:false, write routes -> unified 403 guards
  const server = startBridgeServer(bridge, {
    host: '127.0.0.1',
    port: 0,
    writeToken: 'secret-token-123',
    requireWriteToken: true,
    autoWarmup: false,
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Warm up all caches, then fail upstream and call /api/refresh (with session token)
    const warmRes = await fetch(`${baseUrl}/api/refresh`, {
      headers: { 'X-Workbench-Session-Token': 'secret-token-123' },
    });
    assert.equal(warmRes.status, 200);
    const warmJson = await warmRes.json();
    assert.equal(warmJson.ok, true);

    upstreamFail = true;
    const failRefreshRes = await fetch(`${baseUrl}/api/refresh`, {
      headers: { 'X-Workbench-Session-Token': 'secret-token-123' },
    });
    assert.equal(failRefreshRes.status, 502, 'Failed /api/refresh with warm cache must return HTTP 502');
    const failRefreshJson = await failRefreshRes.json();
    assert.equal(failRefreshJson.ok, false);
    assert.equal(failRefreshJson.stale, true);
    assert.ok(failRefreshJson.errors.length > 0);
    upstreamFail = false;

    // All 4 HTTP write routes without token -> 403 and 0 gh write calls
    const writeRoutes = [
      ['/api/inbox/approve', { repo: 'demo', number: 9, kind: 'pr', expectedHeadSha: 'sha_ok_9' }],
      ['/api/inbox/reject', { repo: 'demo', number: 9, kind: 'pr', reason: 'no' }],
      ['/api/issues/create', { repo: 'demo', title: 'Test' }],
      ['/api/parts/star', { fullName: 'owner/demo', star: true }],
    ];
    for (const [route, body] of writeRoutes) {
      const res = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 403, `${route} without token must return 403`);
    }

    // Cross-origin Origin header -> 403
    const corsRes = await fetch(`${baseUrl}/api/issues/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
        'X-Workbench-Write-Token': 'secret-token-123',
      },
      body: JSON.stringify({ repo: 'demo', title: 'Evil' }),
    });
    assert.equal(corsRes.status, 403, 'Cross-origin POST to bridge write route must be rejected');

    // Valid token + unapproved/drifted PR -> 403 by shared DualGateEngine
    const driftedRes = await fetch(`${baseUrl}/api/inbox/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Workbench-Write-Token': 'secret-token-123',
      },
      body: JSON.stringify({ repo: 'demo', number: 9, kind: 'pr', expectedHeadSha: 'sha_drifted' }),
    });
    assert.equal(driftedRes.status, 403, 'Drifted SHA must be blocked at bridge HTTP write route');
    assert.equal(ghWriteCalls, 0, 'Blocked requests must execute 0 gh write commands');

    // Valid token + approved PR + matching SHA -> 200
    const okRes = await fetch(`${baseUrl}/api/inbox/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Workbench-Write-Token': 'secret-token-123',
      },
      body: JSON.stringify({ repo: 'demo', number: 9, kind: 'pr', expectedHeadSha: 'sha_ok_9' }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(ghWriteCalls, 1);

    // Read-only bridge (allowWrites: false) blocks all 4 write routes even with valid token
    const roBridge = createBridge({
      initialOwner: 'owner',
      dualGateEngine: gateEngine,
      auditLog: audit,
      allowWrites: false,
      writeToken: 'secret-token-123',
      requireToken: true,
      runGhRaw: async () => {
        ghWriteCalls += 99;
        return '';
      },
    });
    const roServer = startBridgeServer(roBridge, {
      host: '127.0.0.1',
      port: 0,
      writeToken: 'secret-token-123',
      requireWriteToken: true,
      autoWarmup: false,
    });
    await new Promise((resolve) => roServer.once('listening', resolve));
    const roPort = roServer.address().port;
    try {
      for (const [route, body] of writeRoutes) {
        const res = await fetch(`http://127.0.0.1:${roPort}${route}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Workbench-Write-Token': 'secret-token-123',
          },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 403, `Read-only bridge must block ${route}`);
      }
      assert.equal(ghWriteCalls, 1);
    } finally {
      await new Promise((resolve) => roServer.close(resolve));
    }

    // App.tsx routes dashboard reads via IPC, surfaces inboxError, and never falls back to 0
    const appSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'renderer', 'src', 'App.tsx'),
      'utf8',
    );
    assert.doesNotMatch(appSrc, /http:\/\/127\.0\.0\.1:4782/);
    assert.match(appSrc, /loadDashboardData/);
    assert.match(appSrc, /inboxError/);
    assert.match(appSrc, /刷新未完全成功/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    setup.cleanup();
  }
});

test('V1.2.4 bridge read session auth, full write audit coverage, and App inbox error honesty', async () => {
  const setup = createTempSetup();
  let commentFail = false;
  let issueCreateFail = false;

  const agentEngine = new AgentEngine(setup.dir);
  const gateEngine = new DualGateEngine(setup.dir, agentEngine);
  const audit = new AuditLog(setup.dir);
  gateEngine.writeHistory([
    {
      id: 'gate_ok_10',
      gate: 'post',
      status: 'complete',
      verdict: 'pass',
      canAuthorizeMerge: true,
      targetRepo: 'demo',
      targetInboxItem: { repo: 'demo', number: 10, kind: 'pr', headRefOid: 'sha_ok_10' },
      targetHeadSha: 'sha_ok_10',
    },
  ]);

  const bridge = createBridge({
    initialOwner: 'owner',
    dualGateEngine: gateEngine,
    auditLog: audit,
    sessionToken: 'sess-secret-v124',
    requireSessionToken: true,
    runGhRaw: async (args) => {
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({ headRefOid: 'sha_ok_10', state: 'OPEN', url: 'https://github.com/owner/demo/pull/10' });
      }
      if (args[0] === 'pr' && args[1] === 'merge') {
        return 'Merged';
      }
      if (args[0] === 'pr' && args[1] === 'comment') {
        if (commentFail) throw new Error('Comment rate limit 403');
        return 'Commented';
      }
      if (args[0] === 'issue' && args[1] === 'create') {
        if (issueCreateFail) throw new Error('GitHub 500 Issue Create Error');
        return 'https://github.com/owner/demo/issues/101';
      }
      if (args[0] === 'api') {
        const endpoint = String(args[1] || '');
        if (endpoint.startsWith('user/repos')) return JSON.stringify([]);
        if (endpoint.startsWith('users/owner/starred') || endpoint.startsWith('users/owner/events')) {
          return JSON.stringify([]);
        }
        if (endpoint.startsWith('search/issues')) {
          return JSON.stringify({ total_count: 0, incomplete_results: false, items: [] });
        }
      }
      return '{}';
    },
  });

  const server = startBridgeServer(bridge, {
    host: '127.0.0.1',
    port: 0,
    sessionToken: 'sess-secret-v124',
    requireSessionToken: true,
    autoWarmup: false,
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. All read routes require session token and omit Access-Control-Allow-Origin
    const readPaths = [
      '/api/whoami',
      '/api/summary',
      '/api/repos',
      '/api/stars',
      '/api/activity',
      '/api/inbox',
      '/api/patrol',
      '/api/refresh',
    ];
    for (const p of readPaths) {
      const noTokenRes = await fetch(`${baseUrl}${p}`);
      assert.equal(noTokenRes.status, 403, `${p} without session token must return 403`);
      assert.equal(noTokenRes.headers.get('access-control-allow-origin'), null);
    }

    // 2. Cross-origin GET & OPTIONS blocked even with valid token
    const crossGetRes = await fetch(`${baseUrl}/api/repos`, {
      headers: {
        Origin: 'https://evil.example',
        'X-Workbench-Session-Token': 'sess-secret-v124',
      },
    });
    assert.equal(crossGetRes.status, 403);
    const optRes = await fetch(`${baseUrl}/api/repos`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(optRes.status, 403);

    // 3. Valid session token without Origin succeeds on read routes
    for (const p of ['/api/summary', '/api/repos', '/api/inbox']) {
      const okReadRes = await fetch(`${baseUrl}${p}`, {
        headers: { 'X-Workbench-Session-Token': 'sess-secret-v124' },
      });
      assert.equal(okReadRes.status, 200, `${p} with valid session token must succeed`);
    }

    // 4. Full write audit coverage across 5 outcomes
    // (a) Missing token on POST /api/issues/create -> 403 + blocked audit
    const aRes = await fetch(`${baseUrl}/api/issues/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'demo', title: 'No token issue' }),
    });
    assert.equal(aRes.status, 403);

    // (b) Cross-origin POST /api/parts/star -> 403 + blocked audit
    const bRes = await fetch(`${baseUrl}/api/parts/star`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
        'X-Workbench-Session-Token': 'sess-secret-v124',
      },
      body: JSON.stringify({ fullName: 'owner/demo', star: true }),
    });
    assert.equal(bRes.status, 403);

    // (c) Drifted SHA on POST /api/inbox/approve -> 403 + blocked audit
    const cRes = await fetch(`${baseUrl}/api/inbox/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Workbench-Session-Token': 'sess-secret-v124',
      },
      body: JSON.stringify({ repo: 'demo', number: 10, kind: 'pr', expectedHeadSha: 'sha_bad' }),
    });
    assert.equal(cRes.status, 403);

    // (d) Merge success + commentWarning -> 200 + auditedByBridge + comment failure recorded in audit detail
    commentFail = true;
    const dRes = await fetch(`${baseUrl}/api/inbox/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Workbench-Session-Token': 'sess-secret-v124',
      },
      body: JSON.stringify({
        repo: 'demo',
        number: 10,
        kind: 'pr',
        comment: 'Merge it',
        expectedHeadSha: 'sha_ok_10',
      }),
    });
    assert.equal(dRes.status, 200);
    const dJson = await dRes.json();
    assert.equal(dJson.auditedByBridge, true);
    assert.match(dJson.commentWarning, /附带评论发送失败/);
    commentFail = false;

    // (e) Remote issue create failure -> 500 + auditedByBridge + failed audit entry
    issueCreateFail = true;
    const eRes = await fetch(`${baseUrl}/api/issues/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Workbench-Session-Token': 'sess-secret-v124',
      },
      body: JSON.stringify({ repo: 'demo', title: 'Remote fail issue' }),
    });
    assert.equal(eRes.status, 500);
    const eJson = await eRes.json();
    assert.equal(eJson.auditedByBridge, true);
    issueCreateFail = false;

    const auditRead = audit.read(20);
    assert.equal(auditRead.items.length, 5, 'All 5 write outcomes must be recorded in audit log');
    assert.equal(auditRead.items[0].action, 'issue_create');
    assert.equal(auditRead.items[0].ok, false);
    assert.equal(auditRead.items[0].blocked, false);
    assert.match(auditRead.items[0].error, /500/);

    assert.equal(auditRead.items[1].action, 'pr_merge');
    assert.equal(auditRead.items[1].ok, true);
    assert.match(auditRead.items[1].detail, /附带评论失败/);

    assert.equal(auditRead.items[2].action, 'pr_merge');
    assert.equal(auditRead.items[2].blocked, true);

    assert.equal(auditRead.items[3].action, 'repo_star');
    assert.equal(auditRead.items[3].blocked, true);

    assert.equal(auditRead.items[4].action, 'issue_create');
    assert.equal(auditRead.items[4].blocked, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    setup.cleanup();
  }
});
