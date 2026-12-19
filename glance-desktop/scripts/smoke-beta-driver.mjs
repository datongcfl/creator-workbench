import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { legacyAuditFile, legacyAuditContents, alphaRepo, betaRepo, damagedModelContents, damagedModelFile, damagedModelMarker, legacyNoteContents, legacyNoteBackup, legacyNoteFile, legacyNoteMarker, unselectedLegacyMarker, secondaryRepo, stateFile, damagedScopedMeta, scopedMetaFile, scopedMetaRow, smokeMetaKey, starOnlyRepo, syntheticPart } from './smoke-beta-fixture.mjs';

const condition = (state, text) => `(() => {
  const pane = document.querySelector('[data-testid="beta-first-sync"]');
  return pane?.dataset.state === ${JSON.stringify(state)} && (!${JSON.stringify(text)} || pane.textContent.includes(${JSON.stringify(text)}));
})()`;
const activate = label => `(() => {
  const item = [...document.querySelectorAll('button,[role="radio"]')]
    .find(el => (el.textContent.trim() === ${JSON.stringify(label)} || el.getAttribute('aria-label') === ${JSON.stringify(label)} || el.querySelector('.wb-kpi-label')?.textContent === ${JSON.stringify(label)}) && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getClientRects().length > 0);
  if (!item) return false;
  item.click();
  return true;
})()`;

export async function runBetaSmoke(mainWindow, dir) {
  const { webContents } = mainWindow;
  async function waitFor(script, label) {
    const deadline = Date.now() + 14_000;
    while (Date.now() < deadline) {
      if (webContents.isDestroyed()) break;
      if (!webContents.isLoadingMainFrame() && await webContents.executeJavaScript(script)) return;
      await sleep(100);
    }
    throw new Error(`Beta smoke: ${label} not observed`);
  }

  const memoryDir = join(dir, 'workbench-memory-accounts', '101');
  const policiesFile = join(memoryDir, 'patrol-policies.json');
  const rulesFile = join(memoryDir, 'patrol-rules.json');
  const guardrailsFile = join(memoryDir, 'repo-guardrails.json');
  const jobsFile = join(memoryDir, 'maintenance-jobs.json');
  const partsCatalogFile = join(memoryDir, 'parts-catalog.json');
  const diagnosticsFile = join(dir, 'runtime-diagnostics.json');
  const readJsonFile = (file) => JSON.parse(readFileSync(file, 'utf8'));
  async function waitForDisk(check, label) {
    const deadline = Date.now() + 14_000;
    while (Date.now() < deadline) {
      try {
        if (check()) return;
      } catch {
        // File may not exist yet while the IPC write is in flight.
      }
      await sleep(100);
    }
    throw new Error(`Beta smoke: ${label} not observed on disk`);
  }

  await waitFor(condition('unavailable', 'GitHub 数据暂不可用'), 'first-use offline status and actionable message');
  assert.equal(await webContents.executeJavaScript(condition('empty', 'CLI 账号个人名下没有仓库')), false);
  writeFileSync(stateFile(dir), 'not-logged-in');
  await waitFor(activate('重试同步'), 'retry control');
  await waitFor(condition('unavailable', 'gh auth login --hostname github.com'), 'CLI login command after an explicit unauthenticated response');
  await waitFor(condition('unavailable', '网页登录与 CLI 登录分开'), 'separate website and CLI sessions');
  writeFileSync(stateFile(dir), 'empty');
  await waitFor(activate('重试同步'), 'retry after synthetic CLI login');
  await waitFor(condition('empty', 'CLI 账号个人名下没有仓库'), 'successful empty state after reconnect');
  await waitFor(activate('接入'), 'access center control');
  await waitFor(activate('边界与数据'), 'boundary and data tab');
  await waitFor(`(() => {
    const policy = document.querySelector('[data-testid="beta-policy-readonly"]');
    return Boolean(policy && policy.textContent.includes('只读 Beta：云模型、本机 CLI 与对外只读诊断 MCP 已开放；GitHub 业务写入、双门自动执行与外部第三方 MCP 仍关闭。'));
  })()`, 'M4 read-only Beta boundary policy');
  await waitFor(`(() => {
    const pane = document.querySelector('.wb-models-pane');
    const config = document.querySelector('[data-testid="outbound-mcp-config"]');
    const tools = [...document.querySelectorAll('.wb-ai-mcp-tool-row code')].map(el => el.textContent.trim());
    return Boolean(pane && config
      && config.textContent.includes('mcpServers')
      && config.textContent.includes('workbench-mcp.mjs')
      && config.textContent.includes('WORKBENCH_USER_DATA')
      && !config.textContent.includes('WORKBENCH_SESSION_TOKEN')
      && tools.length === 8
      && tools.includes('workbench_get_diagnostics')
      && tools.includes('workbench_get_ai_trace_detail')
      && pane.textContent.includes('纯只读 · 8 工具'));
  })()`, 'outbound read-only MCP config with 8 tools');
  assert.equal(await webContents.executeJavaScript(`(() => {
    const config = document.querySelector('[data-testid="outbound-mcp-config"]');
    return Boolean(config && (config.textContent.includes('WORKBENCH_SESSION_TOKEN') || /ghp_|github_pat_|Bearer[ ]/.test(config.textContent)));
  })()`), false, 'outbound MCP config must not contain bridge tokens or credentials');
  await waitFor(activate('自检只读 MCP'), 'outbound read-only MCP self-check button');
  await waitFor(`(() => {
    const result = document.querySelector('[data-testid="outbound-mcp-probe-result"]');
    return Boolean(result && result.textContent.includes('自检通过')
      && result.textContent.includes('工具 8 个')
      && result.textContent.includes('诊断快照正常')
      && result.textContent.includes('workbench_get_diagnostics')
      && result.textContent.includes('workbench_list_ai_traces'));
  })()`, 'outbound read-only MCP self-check passes with 8 tools and diagnostics');
  await waitForDisk(() => {
    const diagnostics = readJsonFile(diagnosticsFile);
    return diagnostics.version === 1
      && diagnostics.appVersion === '1.2.5-beta.3'
      && diagnostics.appRunning === true
      && diagnostics.policy?.readOnly === true
      && diagnostics.policy?.allowOutboundReadOnlyMcp === true
      && diagnostics.policy?.allowMcp === false
      && diagnostics.policy?.allowGitHubWrites === false
      && diagnostics.account?.stopped === false;
  }, 'M4 runtime diagnostics snapshot');
  const diagnosticsRaw = readFileSync(diagnosticsFile, 'utf8');
  assert.equal(diagnosticsRaw.includes('apiKeyEncrypted'), false, 'diagnostics must not contain encrypted key material');
  assert.equal(diagnosticsRaw.includes('WORKBENCH_SESSION_TOKEN'), false, 'diagnostics must not contain session token names');
  assert.equal(existsSync(join(dir, '.bridge-session-token')), false, 'outbound read-only MCP must never write a bridge session token file');
  await waitFor(`(() => {
    const pane = document.querySelector('.wb-models-pane');
    return Boolean(pane && pane.textContent.includes('ai-models.json.bak'));
  })()`, 'damaged model settings recovery notice');
  assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(damagedModelMarker)})`), false, 'synthetic file content must not reach the screen');
  assert.equal(readFileSync(damagedModelFile(dir), 'utf8'), damagedModelContents);
  await waitFor(activate('仓库'), 'repository view');
  const noCreate = `!Array.from(document.querySelectorAll('a,button')).some(el => el.textContent.includes('新建仓库') || el.textContent.includes('新建 GitHub 仓库') || (el.getAttribute('aria-label') || '').includes('新建仓库'))`;
  assert.equal(await webContents.executeJavaScript(noCreate), true, 'split has no repository creation action');
  await waitFor(activate('概览'), 'overview control');
  await waitFor(`document.querySelector('[data-testid="beta-first-sync"]')?.closest('.wb-overview') != null`, 'overview layout');
  assert.equal(await webContents.executeJavaScript(noCreate), true, 'overview has no repository creation action');
  writeFileSync(stateFile(dir), 'star-only');
  await waitFor(activate('星标'), 'stars filter');
  await waitFor(activate('同步 GitHub 数据'), 'sync only usable stars source');
  const metaStatus = (phase, controlsDisabled) => `(() => {
    const heading = document.querySelector('[data-testid="beta-repo-meta"]');
    const card = [...document.querySelectorAll('.wb-repo-card-inner')].find(el => el.textContent.includes(${JSON.stringify(starOnlyRepo)}));
    const controls = card && [...card.querySelectorAll('button')].filter(el => ['备注与目录','置顶仓库','取消置顶'].includes(el.getAttribute('aria-label')));
    return Boolean(heading?.dataset.metaState === ${JSON.stringify(phase)} && controls?.length === 2 &&
      controls.every(el => (el.disabled || el.getAttribute('aria-disabled') === 'true') === ${JSON.stringify(controlsDisabled)}));
  })()`;
  await waitFor(metaStatus('loading', true), 'star card visible, metadata pending, edit and pin disabled');
  await waitFor(metaStatus('failed', true), 'star card still visible, failed metadata keeps edit and pin disabled');
  assert.equal(readFileSync(scopedMetaFile(dir), 'utf8'), damagedScopedMeta);
  writeFileSync(scopedMetaFile(dir), JSON.stringify({ [smokeMetaKey]: scopedMetaRow }));
  await waitFor(activate('重试加载仓库备注'), 'retry scoped metadata without requiring repository source');
  await waitFor(metaStatus('ready', false), 'successful metadata recovery enables actions');
  await waitForDisk(() => {
    const diagnostics = readJsonFile(diagnosticsFile);
    return diagnostics.account?.bound === true
      && diagnostics.account?.accountId === '101'
      && diagnostics.account?.stopped === false;
  }, 'M4 runtime diagnostics bound account after account-scoped read');
  await waitFor(activate('置顶仓库'), 'pin through UI');
  await waitFor(`document.querySelector('button[aria-label="取消置顶"]') != null`, 'pin result returned');
  assert.deepEqual(JSON.parse(readFileSync(scopedMetaFile(dir), 'utf8'))[smokeMetaKey], { ...scopedMetaRow, pinned: true });

  writeFileSync(scopedMetaFile(dir), damagedScopedMeta);
  await waitFor(activate('取消置顶'), 'unpin triggers save during simulated mid-session config corruption');
  await waitFor(metaStatus('failed', true), 'save config read failure switches metadata UI to failed and disables controls');
  assert.equal(readFileSync(scopedMetaFile(dir), 'utf8'), damagedScopedMeta);
  writeFileSync(scopedMetaFile(dir), JSON.stringify({ [smokeMetaKey]: { ...scopedMetaRow, pinned: true } }));
  await waitFor(activate('重试加载仓库备注'), 'retry metadata after mid-session read failure');
  await waitFor(metaStatus('ready', false), 'mid-session retry returns metadata UI to ready');
  assert.equal(JSON.parse(readFileSync(scopedMetaFile(dir), 'utf8'))[smokeMetaKey].pinned, true);

  writeFileSync(stateFile(dir), 'populated');
  await waitFor(activate('全部'), 'owned repositories filter');
  await waitFor(activate('同步 GitHub 数据'), 'sync populated first account');
  await waitFor(`document.querySelector('[data-testid="beta-first-sync"]')?.textContent.includes(${JSON.stringify(alphaRepo)})`, 'first CLI account repository');
  assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(legacyNoteMarker)})`), false);
  await waitFor(activate('巡检'), 'M2 patrol view');
  await waitFor(`(() => {
    const bar = document.querySelector('[data-testid="ai-engine-bar"]');
    const log = document.querySelector('[data-testid="ai-process-log-button"]');
    const banner = document.querySelector('[data-testid="patrol-no-managed-banner"]');
    return Boolean(bar
      && bar.textContent.includes('当前 AI 引擎')
      && (bar.querySelector('[data-testid="ai-engine-select"]') || bar.textContent.includes('尚未接入 AI 引擎'))
      && log && log.textContent.includes('过程记录')
      && banner
      && banner.textContent.includes('尚未开启任何仓库的托管契约，AI 维护规划只会针对已开启契约的非归档仓库生成工单')
      && banner.textContent.includes('前往开启托管契约'));
  })()`, 'M4 patrol AiEngineBar and zero-managed-repo guidance');
  await waitFor(`(() => {
    const text = document.body.textContent;
    return text.includes('维护工单') && text.includes('托管契约') && text.includes('红线与降噪')
      && text.includes('立即扫描（规则）') && text.includes('AI 生成维护单') && text.includes('新增变化')
      && !text.includes('本次巡检失败') && !text.includes('本地维护记忆读取失败')
      && (text.includes('上次扫描：') || text.includes('缓存时间'));
  })()`, 'M2 patrol workspace loaded without errors');

  // The drawer check must run in the default split layout, not the overview layout
  // used above for repository metadata assertions.
  await waitFor(activate('分屏'), 'M4 split-mode control before trace drawer check');
  await waitFor(`(() => {
    const body = document.querySelector('.wb-body');
    const splitter = document.querySelector('.wb-splitter');
    return Boolean(body && splitter && !splitter.classList.contains('is-hidden')
      && body.getBoundingClientRect().width < window.innerWidth * 0.6);
  })()`, 'M4 split layout active before trace drawer check');

  // Blocker 1 regression: in default split mode the native githubView covers the right
  // side of the window, so the trace drawer must stay inside the left .wb-pane.
  await waitFor(`(() => {
    const btn = document.querySelector('[data-testid="ai-process-log-button"]');
    if (!btn || btn.getClientRects().length === 0) return false;
    btn.click();
    return true;
  })()`, 'M4 split-mode process log button');
  await waitFor(`(() => {
    const drawer = document.querySelector('[data-testid="ai-trace-drawer"]');
    const overlay = drawer?.closest('.wb-ai-trace-overlay');
    const body = document.querySelector('.wb-body');
    const pane = drawer?.closest('.wb-pane');
    if (!drawer || !overlay || !body || !pane) return false;
    const d = drawer.getBoundingClientRect();
    const b = body.getBoundingClientRect();
    const p = pane.getBoundingClientRect();
    const style = getComputedStyle(overlay);
    return style.position === 'absolute'
      && d.width > 0 && d.height > 0
      && d.left >= b.left - 1 && d.right <= b.right + 1
      && d.top >= b.top - 1 && d.bottom <= b.bottom + 1
      && d.left >= p.left - 1 && d.right <= p.right + 1
      && d.top >= p.top - 1 && d.bottom <= p.bottom + 1;
  })()`, 'M4 split-mode trace drawer stays inside visible .wb-body');
  await waitFor(`(() => {
    const drawer = document.querySelector('[data-testid="ai-trace-drawer"]');
    const btn = drawer && [...drawer.querySelectorAll('button')].find(el => el.textContent.trim() === '关闭');
    if (!btn) return false;
    btn.click();
    return true;
  })()`, 'M4 split-mode trace drawer close clicked');
  await waitFor(`(() => !document.querySelector('[data-testid="ai-trace-drawer"]'))()`, 'M4 split-mode trace drawer closes');

  // Major 5 regression: live AI activity is owned by App and must survive the tab
  // unmounting its pane. Events use the same workbench:ai-activity channel as main.
  const activityStartedAt = new Date().toISOString();
  webContents.send('workbench:ai-activity', {
    activeRun: {
      id: 'smoke-cli-run',
      taskType: 'patrol_summary',
      taskLabel: 'AI 巡检总结',
      stepLabel: '步骤 1/2：整理巡检重点',
      providerId: 'smoke-cli',
      providerName: 'Codex CLI',
      providerKind: 'cli',
      accountId: '101',
      repoKey: null,
      repoName: '',
      startedAt: activityStartedAt,
    },
    latestTrace: null,
  });
  await waitFor(`(() => {
    const banner = document.querySelector('[data-testid="ai-activity-banner"]');
    return Boolean(banner
      && banner.textContent.includes('AI 执行中：Codex CLI（本机 CLI）')
      && banner.textContent.includes('步骤 1/2：整理巡检重点')
      && banner.textContent.includes('已耗时'));
  })()`, 'M4 split-mode CLI live activity banner');
  await waitFor(activate('仓库'), 'M4 leave patrol tab while CLI AI run is active');
  await waitFor(`!document.querySelector('[data-testid="ai-activity-banner"]')`, 'M4 patrol live banner unmounts with tab');
  await waitFor(activate('巡检'), 'M4 return to patrol tab while CLI AI run is active');
  await waitFor(`(() => {
    const banner = document.querySelector('[data-testid="ai-activity-banner"]');
    return Boolean(banner
      && banner.textContent.includes('AI 执行中：Codex CLI（本机 CLI）')
      && banner.textContent.includes('步骤 1/2：整理巡检重点'));
  })()`, 'M4 CLI live activity survives patrol tab unmount');

  webContents.send('workbench:ai-activity', {
    activeRun: {
      id: 'smoke-api-run',
      taskType: 'inbox_review',
      taskLabel: 'AI 审片复核',
      stepLabel: '步骤 2/2：生成复核结论',
      providerId: 'smoke-api',
      providerName: '云端模型',
      providerKind: 'api',
      accountId: '101',
      repoKey: null,
      repoName: '',
      startedAt: new Date().toISOString(),
    },
    latestTrace: null,
  });
  await waitFor(`(() => {
    const banner = document.querySelector('[data-testid="ai-activity-banner"]');
    return Boolean(banner
      && banner.textContent.includes('AI 执行中：云端模型（云端 API）')
      && banner.textContent.includes('步骤 2/2：生成复核结论'));
  })()`, 'M4 split-mode cloud live activity banner');

  const activityFinishedAt = new Date().toISOString();
  webContents.send('workbench:ai-activity', {
    activeRun: null,
    latestTrace: {
      id: 'tr_smoke_cli_latest',
      taskType: 'patrol_summary',
      taskLabel: 'AI 巡检总结',
      accountId: '101',
      repoKey: null,
      repoName: '',
      providerId: 'smoke-cli',
      providerName: 'Codex CLI',
      providerKind: 'cli',
      providerTarget: 'codex exec',
      status: 'ok',
      startedAt: activityStartedAt,
      finishedAt: activityFinishedAt,
      durationMs: 1234,
      parsedSummary: 'synthetic live board trace',
      error: null,
    },
  });
  await waitFor(`(() => {
    const latest = document.querySelector('.wb-ai-latest-trace');
    return Boolean(latest
      && latest.textContent.includes('最近：成功 · AI 巡检总结')
      && !document.querySelector('[data-testid="ai-activity-banner"]'));
  })()`, 'M4 latest CLI trace summary after run finishes');

  await waitFor(activate('概览'), 'M4 overview control after split trace and live board checks');
  await waitFor(`document.querySelector('.wb-overview-shell') != null`, 'M4 overview layout restored');

  // M2 real interaction chain: enable contracts -> generate rule jobs -> verify disk -> reject/snooze -> rescan without resurrection.
  await waitFor(activate('前往开启托管契约'), 'M4 zero-managed banner opens contracts tab');
  const enableContract = name => `(() => {
    const card = [...document.querySelectorAll('.wb-repo-card-inner')].find(el => el.querySelector('.wb-repo-title')?.textContent.trim() === ${JSON.stringify(name)});
    const btn = card && [...card.querySelectorAll('button')].find(el => el.textContent.trim() === '开启维护');
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`;
  await waitFor(enableContract(alphaRepo), 'enable alpha contract');
  await waitForDisk(() => readJsonFile(policiesFile).byRepo?.['repo:1010']?.enabled === true, 'alpha contract');
  await waitFor(enableContract(secondaryRepo), 'enable secondary contract');
  await waitForDisk(() => readJsonFile(policiesFile).byRepo?.['repo:1011']?.enabled === true, 'secondary contract');
  await waitFor(activate('维护工单'), 'patrol jobs tab');
  await waitFor(activate('立即扫描（规则）'), 'rule scan button');
  const alphaTitle = `${alphaRepo} 缺少中文简介`;
  const secondaryTitle = `${secondaryRepo} 缺少中文简介`;
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(alphaTitle)}));
    return Boolean(card && card.textContent.includes('规则生成')
      && [...card.querySelectorAll('button')].some(el => el.textContent.trim() === '展开详情 / 预览交接单'));
  })()`, 'rule job shown in UI with generatedBy badge and expand control');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    return jobs.some(job => job.title === alphaTitle && job.status === 'ready') &&
      jobs.some(job => job.title === secondaryTitle && job.status === 'ready');
  }, 'rule jobs');
  const initialJobs = readJsonFile(jobsFile).jobs;
  const alphaFingerprint = initialJobs.find(job => job.title === alphaTitle).fingerprint;
  const secondaryFingerprint = initialJobs.find(job => job.title === secondaryTitle).fingerprint;
  const alphaJob = initialJobs.find(job => job.title === alphaTitle);
  assert.ok(alphaJob?.brief, 'generated rule job must include a brief');
  assert.ok(alphaJob.brief.contextSummary, 'generated brief must include contextSummary');
  assert.ok(alphaJob.brief.proposedSteps.length > 0, 'generated brief must include proposedSteps');
  assert.ok(alphaJob.brief.handoffPrompt, 'generated brief must include handoffPrompt');
  const cardButton = (title, label) => `(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(title)}));
    const btn = card && [...card.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)});
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`;
  await waitFor(cardButton(alphaTitle, '展开详情 / 预览交接单'), 'M4 expand job brief control');
  await waitFor(`(() => {
    const detail = document.querySelector(${JSON.stringify(`[data-testid="job-brief-${alphaJob.id}"]`)});
    if (!detail) return false;
    const text = detail.textContent;
    return text.includes('上下文分析')
      && text.includes('建议步骤')
      && text.includes('已应用红线')
      && text.includes('验收命令')
      && text.includes('完整交接单原文')
      && text.includes(${JSON.stringify(alphaJob.brief.contextSummary)})
      && text.includes(${JSON.stringify(alphaJob.brief.proposedSteps[0])})
      && text.includes(${JSON.stringify(alphaJob.brief.handoffPrompt)});
  })()`, 'M4 expanded job brief shows contextSummary, proposedSteps and full handoff prompt');
  await waitFor(cardButton(alphaTitle, '收起详情'), 'M4 collapse job brief control');
  await waitFor(cardButton(alphaTitle, '打回 / 记红线'), 'open reject form');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(alphaTitle)}));
    const input = card?.querySelector('input[placeholder="写下你否决的原因或必须遵守的约束..."]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '不要删除兼容层');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const checkbox = card.querySelector('input[type="checkbox"]');
    if (checkbox && !checkbox.checked) checkbox.click();
    return true;
  })()`, 'fill reject reason and guardrail');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(alphaTitle)}));
    const input = card?.querySelector('input[placeholder="写下你否决的原因或必须遵守的约束..."]');
    const checkbox = card?.querySelector('input[type="checkbox"]');
    return Boolean(input?.value === '不要删除兼容层' && checkbox?.checked);
  })()`, 'reject form state');
  await waitFor(cardButton(alphaTitle, '确认打回'), 'submit reject');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    const guardrails = readJsonFile(guardrailsFile);
    const job = jobs.find(item => item.fingerprint === alphaFingerprint);
    return job?.status === 'rejected' && (guardrails.byRepo?.['repo:1010'] || []).some(entry => entry.rule === '不要删除兼容层');
  }, 'reject status and guardrail');
  await waitFor(cardButton(secondaryTitle, '暂缓 7 天'), 'snooze secondary job');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    const rules = readJsonFile(rulesFile).rules || [];
    const job = jobs.find(item => item.fingerprint === secondaryFingerprint);
    return job?.status === 'dismissed' && rules.some(rule => rule.repoKey === 'repo:1011' && rule.category === 'hygiene' && rule.fingerprint === secondaryFingerprint && rule.action === 'snooze');
  }, 'snooze rule and dismissed status');
  await waitFor(`!document.body.textContent.includes(${JSON.stringify(alphaTitle)}) && !document.body.textContent.includes(${JSON.stringify(secondaryTitle)})`, 'handled jobs leave active list');
  await waitFor(activate('立即扫描（规则）'), 'rescan after reject and snooze');
  await waitFor(`document.body.textContent.includes('本次扫描未发现需要新建或更新的维护工单')`, 'rescan reports no new work');
  assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(alphaTitle)}) || document.body.textContent.includes(${JSON.stringify(secondaryTitle)})`), false, 'rejected or snoozed jobs must not resurrect');
  const jobsAfterRescan = readJsonFile(jobsFile).jobs || [];
  assert.equal(jobsAfterRescan.some(job => job.status === 'ready' || job.status === 'dispatched'), false);
  assert.equal(jobsAfterRescan.filter(job => job.fingerprint === alphaFingerprint).length, 1);
  assert.equal(jobsAfterRescan.filter(job => job.fingerprint === secondaryFingerprint).length, 1);

  // M3 real interaction chain: rule-only parts search -> preferred catalog -> parts job -> accept feedback -> manual work order.
  await waitFor(activate('配件'), 'M3 parts view');
  await waitFor(`document.body.textContent.includes('开源配件猎手') && document.body.textContent.includes('我的配件库')`, 'M3 parts workspace loaded');
  await waitFor(`(() => {
    const select = document.querySelector('select[aria-label="选择需要找配件的目标仓库"]');
    if (!select) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, 'repo:1010');
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value === 'repo:1010';
  })()`, 'M3 select alpha target repo');
  await waitFor(`(() => {
    const input = document.querySelector('input[placeholder="输入需求，如：暗色 Markdown 编辑器"]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'dark markdown editor');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value === 'dark markdown editor';
  })()`, 'M3 fill parts query');
  await waitFor(`(() => {
    const buttons = [...document.querySelectorAll('button')].filter(el => el.textContent.trim() === '找配件' && el.getAttribute('role') !== 'radio' && !el.disabled && el.getClientRects().length > 0);
    const button = buttons[buttons.length - 1];
    if (!button) return false;
    button.click();
    return true;
  })()`, 'M3 rule-only parts search');
  await waitFor(`document.body.textContent.includes(${JSON.stringify(syntheticPart.fullName)}) && document.body.textContent.includes('规则检索')`, 'M3 synthetic public part shown by rule search');
  assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes('AI 选型推荐结果') || document.body.textContent.includes('AI 选型已回退')`), false, 'M3 ordinary parts search must not invoke AI selection');
  const partButton = (fullName, label) => `(() => {
    const card = [...document.querySelectorAll('.wb-part-card')].find(el => el.textContent.includes(${JSON.stringify(fullName)}));
    const btn = card && [...card.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)});
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`;
  await waitFor(partButton(syntheticPart.fullName, '记为御用'), 'M3 mark part preferred');
  await waitForDisk(() => {
    const catalog = readJsonFile(partsCatalogFile).items || [];
    return catalog.some(item => item.fullName.toLowerCase() === syntheticPart.fullName.toLowerCase() && item.stance === 'preferred');
  }, 'M3 preferred parts catalog');
  await waitFor(partButton(syntheticPart.fullName, '生成接入工单'), 'M3 open part integration form');
  await waitFor(`(() => {
    const select = document.querySelector('select[aria-label="接入工单目标仓库"]');
    return Boolean(select && select.value === 'repo:1010');
  })()`, 'M3 part job targets alpha repo');
  await waitFor(activate('确认生成接入工单'), 'M3 submit part integration job');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    const job = jobs.find(item => item.origin === 'parts' && item.partRef?.fullName === syntheticPart.fullName);
    return Boolean(job && job.repoKey === 'repo:1010' && job.status === 'ready');
  }, 'M3 parts job on disk');
  await waitFor(activate('巡检'), 'M3 switch to patrol jobs');
  await waitFor(`(() => {
    const chip = [...document.querySelectorAll('.wb-chip-row button')].find(el => el.textContent.trim() === '配件');
    if (!chip) return false;
    chip.click();
    return true;
  })()`, 'M3 filter parts jobs');
  await waitFor(`document.body.textContent.includes(${JSON.stringify(syntheticPart.fullName)}) && document.body.textContent.includes('配件接入')`, 'M3 parts job shown in patrol list');
  await waitFor(cardButton(syntheticPart.fullName, '标记完成'), 'M3 accept parts job');
  await waitForDisk(() => {
    const catalog = readJsonFile(partsCatalogFile).items || [];
    const entry = catalog.find(item => item.fullName.toLowerCase() === syntheticPart.fullName.toLowerCase());
    return Boolean(entry && entry.stance === 'preferred' && entry.adoptedInRepos.includes('repo:1010'));
  }, 'M3 accepted parts job updates adoptedInRepos');
  await waitFor(`document.body.textContent.includes('已标记完成，并已将该配件沉淀至个人配件库')`, 'M3 parts completion toast');
  await waitFor(activate('+ 新建工单'), 'M3 open manual work order form');
  await waitFor(`(() => {
    const repoSelect = document.querySelector('select[aria-label="新建工单目标仓库"]');
    const gateSelect = document.querySelector('select[aria-label="新建工单把关等级"]');
    const titleInput = document.querySelector('input[placeholder="一句话说明要开发或维护的目标..."]');
    if (!repoSelect || !gateSelect || !titleInput) return false;
    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    selectSetter.call(repoSelect, 'repo:1010');
    repoSelect.dispatchEvent(new Event('change', { bubbles: true }));
    selectSetter.call(gateSelect, 'light');
    gateSelect.dispatchEvent(new Event('change', { bubbles: true }));
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    inputSetter.call(titleInput, 'M3 烟测开发工单');
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    return repoSelect.value === 'repo:1010' && gateSelect.value === 'light' && titleInput.value === 'M3 烟测开发工单';
  })()`, 'M3 fill manual work order form');
  await waitFor(activate('创建工单'), 'M3 submit manual work order');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    return jobs.some(job => job.origin === 'manual' && job.gateLevel === 'light' && job.title === 'M3 烟测开发工单' && job.repoKey === 'repo:1010');
  }, 'M3 manual work order on disk');
  await waitFor(`document.body.textContent.includes('M3 烟测开发工单') && document.body.textContent.includes('开发工单')`, 'M3 manual work order shown in list');

  await waitFor(activate('仓库'), 'return to repository cards before access checks');
  await waitFor(activate('接入'), 'legacy recovery entry');
  await waitFor(activate('边界与数据'), 'boundary tab for legacy recovery');
  await waitFor(`document.querySelector('[aria-labelledby="beta-audit-title"]')?.textContent.includes('打开本地数据目录')`, 'separate audit archive entry');
  const confirmReady = `(() => { const button = document.querySelector('[data-testid="beta-legacy-confirm"]'); return Boolean(button && !button.disabled && button.getAttribute('aria-disabled') !== 'true'); })()`;
  const previewPanel = `document.querySelector('[data-testid="beta-legacy-preview"]')`;
  const readAccount = () => JSON.parse(readFileSync(scopedMetaFile(dir), 'utf8'));
  const priorScopedBytes = readFileSync(scopedMetaFile(dir), 'utf8');
  const priorScopedBackup = readFileSync(scopedMetaFile(dir) + '.bak', 'utf8');
  const selectAlpha = activate('选择恢复 alpha-only-repo');
  await waitFor(activate('预览旧备注'), 'preview control');
  await waitFor(`${previewPanel}?.textContent.includes(${JSON.stringify(legacyNoteMarker)})`, 'explicit preview shows an eligible note');
  assert.equal(await webContents.executeJavaScript(confirmReady), false, 'preview does not select or confirm anything');
  assert.equal(readFileSync(scopedMetaFile(dir), 'utf8'), priorScopedBytes, 'preview changes no local records');
  await waitFor(selectAlpha, 'select a specific preview row');
  await waitFor(confirmReady, 'only explicit selection enables confirm');
  writeFileSync(stateFile(dir), 'recreated');
  await waitFor(activate('确认恢复选中的一条'), 'confirm after a repository was recreated at the same name');
  await waitFor(`document.querySelector('[data-testid="beta-legacy-result"]')?.textContent.includes('恢复预览已变化')`, 'changed stable ID is refused');
  assert.equal(readFileSync(scopedMetaFile(dir), 'utf8'), priorScopedBytes, 'revalidation refusal writes nothing');

  writeFileSync(stateFile(dir), 'duplicate-repo-name');
  await waitFor(activate('预览旧备注'), 'preview with a non-target duplicate folded repo name');
  const unstableNotice = `document.querySelector('[data-testid="beta-legacy-result"]')?.textContent.includes('清单不稳定')`;
  await waitFor(unstableNotice, 'unrelated duplicate name invalidates the entire preview');
  assert.equal(await webContents.executeJavaScript(`${previewPanel} == null`), true);

  writeFileSync(stateFile(dir), 'populated');
  await waitFor(activate('预览旧备注'), 'valid list after unstable preview');
  await waitFor(selectAlpha, 'select a different row before list instability');
  writeFileSync(stateFile(dir), 'duplicate-repo-id');
  await waitFor(activate('确认恢复选中的一条'), 'confirm with a non-target repeated repo ID');
  await waitFor(unstableNotice, 'unrelated duplicate ID at confirm blocks write');
  assert.equal(readFileSync(scopedMetaFile(dir), 'utf8'), priorScopedBytes, 'inconsistent fresh list writes nothing');
  assert.equal(readFileSync(scopedMetaFile(dir) + '.bak', 'utf8'), priorScopedBackup);

  writeFileSync(stateFile(dir), 'populated');
  await waitFor(activate('预览旧备注'), 'new preview after refusal');
  await waitFor(selectAlpha, 'explicitly select only the first eligible row');
  await waitFor(activate('确认恢复选中的一条'), 'confirm selected row and current account');
  await waitFor(`document.querySelector('[data-testid="beta-legacy-result"]')?.textContent.includes('已恢复一条')`, 'restore confirmation');
  assert.deepEqual(readAccount()['repo:1010'], { note: legacyNoteMarker, localPath: '/synthetic/legacy-dir', status: 'active', pinned: true });
  assert.equal(readAccount()['repo:1011'], undefined, 'unselected eligible row is not claimed');
  assert.equal(readFileSync(scopedMetaFile(dir) + '.bak', 'utf8'), priorScopedBackup);
  await waitFor(activate('仓库'), 'return to repository cards');
  await waitFor(`document.querySelector('[data-testid="beta-first-sync"]')?.textContent.includes(${JSON.stringify(legacyNoteMarker)})`, 'restored note shown on its repository card');

  // Initiate one ordinary old-account read, then switch the fixture. No interaction after the switch.
  await waitFor(activate('接入'), 'preview section before late old-account read');
  await waitFor(activate('边界与数据'), 'boundary tab before late old-account read');
  writeFileSync(stateFile(dir), 'slow-owned');
  await waitFor(activate('预览旧备注'), 'start delayed old-account preview');
  await sleep(220);
  writeFileSync(stateFile(dir), 'switched');
  await waitFor(`document.querySelector('[data-testid="beta-account-stopped"]')?.textContent.includes('已停止同步')`, 'unattended background switch stops sync and clears screen');
  await waitForDisk(() => {
    const diagnostics = readJsonFile(diagnosticsFile);
    return diagnostics.version === 1
      && diagnostics.account?.stopped === true
      && diagnostics.account?.accountId === null
      && diagnostics.account?.bound === false
      && diagnostics.account?.owner === ''
      && diagnostics.memorySummary?.managedRepoCount === 0
      && diagnostics.memorySummary?.activeJobCount === 0
      && diagnostics.memorySummary?.guardrailCount === 0
      && diagnostics.memorySummary?.activeRuleCount === 0
      && diagnostics.memorySummary?.partsCatalogCount === 0;
  }, 'M4 runtime diagnostics cleared after account stop');
  assert.equal(existsSync(join(dir, '.bridge-session-token')), false, 'bridge session token must never be written to disk');
  await sleep(1500);
  for (const hidden of [alphaRepo, betaRepo, secondaryRepo, scopedMetaRow.note, legacyNoteMarker, unselectedLegacyMarker])
    assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(hidden)})`), false);
  assert.equal(readFileSync(legacyNoteFile(dir), 'utf8'), legacyNoteContents);
  assert.equal(readFileSync(legacyNoteFile(dir) + '.bak', 'utf8'), legacyNoteBackup);
  assert.equal(readFileSync(legacyAuditFile(dir), 'utf8'), legacyAuditContents);
  console.log('BETA_SMOKE_PASSED: metadata safeguards; explicit single-row recovery, changed or inconsistent scope refused, old bytes/backups intact; unattended account switch cleared UI and dropped late preview; M3 parts catalog, AI-free rule search, part job feedback and manual work order verified; M4 policy text, read-only MCP self-check with 8 tools, AiEngineBar, expanded job brief and runtime diagnostics stop clearing verified');
}
