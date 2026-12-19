const crypto = require('node:crypto');
const { extractJsonSafe } = require('./json-extract');
const {
  SCOPES,
  PRIORITIES,
  MAX_JOBS,
  MAX_BASELINE_FINGERPRINTS,
  REPO_KEY_RE,
  GATE_LEVELS,
  PART_STANCES,
  readAccountMemory,
  readMemoryFile,
  writeMemoryFile,
  savePartCatalogItem,
  isValidFullName,
  isValidPartUrl,
  validPartRef,
} = require('./account-memory');
const { scanLocalRepository } = require('./repo-local-scanner');
const { redactSensitiveText } = require('./ai-trace');

const CATEGORY_LABELS = Object.freeze({
  deps: '依赖升级',
  bugfix: '修复缺陷',
  feature: '功能完善',
  hygiene: '文档/仓库卫生',
});
const GATE_LABELS = Object.freeze({
  light: '原型探索（light）',
  standard: '常规把关（standard）',
  strict: '严格把关（strict）',
});
const STANCE_LABELS = Object.freeze({
  preferred: '御用首选',
  watch: '备选观察',
  avoid: '踩坑淘汰',
});
const ACTIVE_STATUSES = new Set(['ready', 'dispatched']);
const TERMINAL_STATUSES = new Set(['accepted', 'rejected', 'dismissed']);
const DEFAULT_TERMINAL_COOLDOWN_DAYS = 7;
const PRIORITY_RANK = Object.freeze({ P0: 0, P1: 1, P2: 2 });
const AI_MAX_JOBS = 8;
const AI_PROMPT_MAX_CHARS = 6000;
const ANTI_TOOL_GUARD =
  '只读规划硬约束：严禁调用任何工具、执行命令、读取或写入本地文件、发起网络请求或修改仓库；不得建议绕过只读边界、直接推送/合并 GitHub 或泄露密钥。';

const isRecord = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const nowIsoOf = (value) => (value instanceof Date ? value : new Date(value)).toISOString();
const hashText = (text) => crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 24);
const clip = (text, max) => String(text || '').trim().slice(0, max);
const normalizeTitle = (text) => String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
const aiJobFingerprint = (repoKey, category, title) =>
  hashText(`${repoKey}|${category}|ai|${normalizeTitle(title)}`);

function cancelledError() {
  const error = new Error('GH_ACCOUNT_CHANGED|账号已变更或工作台正在退出，已取消写入维护工单与基线');
  error.code = 'GH_ACCOUNT_CHANGED';
  return error;
}

function userCancelledError() {
  const error = new Error('AI_RUN_CANCELLED|已取消本次 AI 维护规划');
  error.code = 'AI_RUN_CANCELLED';
  return error;
}

function fingerprintFinding(repoKey, category, finding) {
  const key = finding && (finding.id || finding.title) ? String(finding.id || finding.title) : '';
  return hashText(`${repoKey}|${category}|${key}`);
}

function categorizeFinding(finding) {
  const id = String(finding?.id || '');
  if (id.startsWith('p1-desc-') || id.startsWith('p2-stale-')) return 'hygiene';
  const text = `${finding?.title || ''} ${finding?.reason || ''}`;
  if (id.startsWith('p0-') || /安全|漏洞|崩溃|报错|修复|缺陷|bug|security|audit/i.test(text)) return 'bugfix';
  if (/PR|合并|审片|Issue|功能|feature|建议/i.test(text)) return 'feature';
  return 'hygiene';
}

function isRuleActive(rule, repoKey, category, fingerprint, nowMs = Date.now()) {
  if (!isRecord(rule)) return false;
  if (rule.repoKey !== '*' && rule.repoKey !== repoKey) return false;
  if (rule.category !== '*' && rule.category !== category) return false;
  if (rule.fingerprint !== '*' && rule.fingerprint !== fingerprint) return false;
  return isRuleCurrentlyActive(rule, nowMs);
}

function isRuleCurrentlyActive(rule, nowMs = Date.now()) {
  if (!isRecord(rule)) return false;
  if (rule.action === 'ignore') return true;
  if (rule.action === 'snooze') {
    const until = Date.parse(rule.until);
    return Number.isFinite(until) && until > nowMs;
  }
  return false;
}

function isTerminalSuppressed(candidate, jobs, cadenceDays, nowMs) {
  const list = Array.isArray(jobs) ? jobs : [];
  if (list.some((job) => job.fingerprint === candidate.fingerprint && ACTIVE_STATUSES.has(job.status))) {
    return false;
  }
  const terminal = list
    .filter((job) => job.fingerprint === candidate.fingerprint && (job.status === 'accepted' || job.status === 'rejected'))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
  if (!terminal) return false;
  const updatedMs = Date.parse(terminal.updatedAt);
  if (!Number.isFinite(updatedMs)) return false;
  const days = Number.isFinite(cadenceDays) && cadenceDays > 0
    ? cadenceDays
    : DEFAULT_TERMINAL_COOLDOWN_DAYS;
  return nowMs - updatedMs < days * 24 * 60 * 60 * 1000;
}

function buildBaselineFingerprints(previousFingerprints, sourceCandidates, nowIso) {
  const next = {};
  for (const candidate of sourceCandidates || []) {
    if (!isRecord(candidate) || typeof candidate.fingerprint !== 'string' || !candidate.fingerprint) continue;
    const previous = previousFingerprints?.[candidate.fingerprint];
    next[candidate.fingerprint] = {
      firstSeenAt: previous?.firstSeenAt || nowIso,
      lastSeenAt: nowIso,
      priority: PRIORITIES.includes(candidate.priority) ? candidate.priority : (previous?.priority || 'P2'),
    };
  }
  const entries = Object.entries(next);
  if (entries.length <= MAX_BASELINE_FINGERPRINTS) return next;
  entries.sort((a, b) =>
    (PRIORITY_RANK[a[1].priority] ?? 2) - (PRIORITY_RANK[b[1].priority] ?? 2) || a[0].localeCompare(b[0]));
  return Object.fromEntries(entries.slice(0, MAX_BASELINE_FINGERPRINTS));
}

function activeGuardrailEntries(guardrails, repoKey) {
  const list = [];
  for (const entry of guardrails?.global || []) {
    if (entry?.active && typeof entry.rule === 'string' && entry.rule.trim()) {
      list.push({ scope: 'global', rule: entry.rule.trim() });
    }
  }
  for (const entry of guardrails?.byRepo?.[repoKey] || []) {
    if (entry?.active && typeof entry.rule === 'string' && entry.rule.trim()) {
      list.push({ scope: 'repo', rule: entry.rule.trim() });
    }
  }
  return list;
}

function buildHandoffPrompt(job) {
  const steps = (job.brief?.proposedSteps || []).length
    ? job.brief.proposedSteps.map((step, index) => `${index + 1}. ${step}`).join('\n')
    : '1. 根据背景与红线核查并完成维护项。';
  const guardrails = (job.brief?.guardrailsApplied || []).length
    ? job.brief.guardrailsApplied.map((rule) => `- ${rule}`).join('\n')
    : '- （暂无）';
  const verify = (job.brief?.verifyCommands || []).length
    ? job.brief.verifyCommands.map((command) => `- \`${command}\``).join('\n')
    : '- （未配置；请在巡检 → 托管契约中补充）';
  const origin = job.origin ?? 'patrol';
  const gateLevel = job.gateLevel ?? 'standard';
  const heading = origin === 'parts'
    ? `# 配件接入交接单 · ${job.repoName}`
    : origin === 'manual'
      ? `# 开发交接单 · ${job.repoName}`
      : `# 维护交接单 · ${job.repoName}`;
  const originLabel = origin === 'parts' ? '配件接入' : origin === 'manual' ? '开发工单' : '巡检维护';
  const partSection = job.partRef
    ? [
        '## 选定开源配件',
        `- 仓库：${job.partRef.fullName}`,
        `- 源码：${job.partRef.url}`,
        `- 许可：${job.partRef.licenseName || '未核验'}`,
        `- 个人定位：${job.partRef.stance ? (STANCE_LABELS[job.partRef.stance] || job.partRef.stance) : '未标注'}`,
        '',
      ]
    : [];
  return [
    heading,
    '',
    `- 工单：${job.title}`,
    `- 目标仓库：${job.repoName}（${job.repoKey}）`,
    `- 来源：${originLabel} · 把关等级：${GATE_LABELS[gateLevel] || gateLevel}`,
    `- 类别：${CATEGORY_LABELS[job.category] || job.category} · 优先级：${job.priority} · 增量：${job.delta === 'new' ? '新增' : '持续'}`,
    '',
    ...partSection,
    '## 背景与依据',
    job.rationale,
    '',
    '## 当前上下文',
    job.brief?.contextSummary || '（无额外上下文）',
    '',
    '## 已应用红线（必须遵守）',
    guardrails,
    '',
    '## 建议步骤',
    steps,
    '',
    '## 验收命令',
    verify,
    '',
    '## 只读边界',
    '- 本工单由 Creator Workbench L0 只读巡检生成，工作台不会修改你的本地项目源码或远端仓库。',
    '- 请由你在隔离环境或人工确认后执行并验证；不要直接推送、合并 GitHub 或绕过上述红线。',
  ].join('\n').slice(0, 12000);
}

function buildAiSystemPrompt() {
  return [
    '你是 Creator Workbench 的 L0 只读维护规划助理。',
    ANTI_TOOL_GUARD,
    '只输出一个 JSON 对象，不要 Markdown 代码围栏或额外说明。JSON 结构必须严格为：',
    '{"summary":"本次规划的中文结论摘要（2~3 句）","jobs":[{"repoKey":"repo:123","category":"deps|bugfix|feature|hygiene","priority":"P0|P1|P2","title":"...","rationale":"...","proposedSteps":["..."],"contextSummary":"..."}]}',
    '也兼容旧格式 {"jobs":[...]}（省略 summary）；summary 可选但建议填写。',
    `最多输出 ${AI_MAX_JOBS} 条工单；只针对已开启托管契约且未归档的仓库；严格遵守给定的仓库红线与历史打回反馈。`,
  ].join('\n');
}

function buildAiUserPrompt({ nowIso, nowMs = Date.parse(nowIso) || Date.now(), repoContexts, candidates, guardrails, recentRejected, rules = [] }) {
  const lines = [];
  lines.push(`生成时间：${nowIso}`);
  lines.push('任务：为以下已开启托管契约的个人仓库生成聚焦真实依赖与未完成事项的 L0 只读维护工单。');
  lines.push('', '## 已应用红线（必须遵守，禁止建议触碰）');
  const guardrailLines = [];
  for (const entry of guardrails?.global || []) {
    if (entry?.active && entry.rule?.trim()) guardrailLines.push(`- [全局] ${entry.rule.trim()}`);
  }
  for (const ctx of repoContexts) {
    for (const entry of guardrails?.byRepo?.[ctx.repoKey] || []) {
      if (entry?.active && entry.rule?.trim()) guardrailLines.push(`- [${ctx.repoName}] ${entry.rule.trim()}`);
    }
  }
  lines.push(...(guardrailLines.length ? guardrailLines : ['- （暂无）']));

  lines.push('', '## 最近 5 条被打回的历史反馈（必须避开）');
  const rejectedLines = (recentRejected || []).slice(0, 5).map(({ job }) => {
    const note = clip(job.feedback?.note || '', 300);
    return `- [${job.repoName}][${job.category}] ${job.title}：${note || '（未填写原因）'}`;
  });
  lines.push(...(rejectedLines.length ? rejectedLines : ['- （暂无）']));

  lines.push('', '## 生效降噪规则（必须遵守，禁止为以下范围生成工单）');
  const activeRules = (Array.isArray(rules) ? rules : []).filter((rule) => isRuleCurrentlyActive(rule, nowMs));
  const ruleLines = activeRules.slice(0, 30).map((rule) => {
    const repoScope = rule.repoKey === '*' ? '全部仓库' : rule.repoKey;
    const categoryScope = rule.category === '*' ? '全部类别' : (CATEGORY_LABELS[rule.category] || rule.category);
    const fingerprintScope = rule.fingerprint === '*' ? '整个范围' : `指纹 ${rule.fingerprint}`;
    const untilText = rule.action === 'snooze' ? `（暂缓至 ${rule.until}）` : '（永久忽略）';
    return `- ${repoScope} · ${categoryScope} · ${fingerprintScope}${untilText}${rule.reason ? ` · ${clip(rule.reason, 120)}` : ''}`;
  });
  lines.push(...(ruleLines.length ? ruleLines : ['- （暂无）']));

  lines.push('', '## 托管仓库与只读扫描上下文');
  for (const ctx of repoContexts) {
    const scan = ctx.scan;
    const depText = scan?.dependencies?.length ? scan.dependencies.slice(0, 20).join('、') : '无';
    const gitText = scan?.git?.available
      ? `git 工作树 ${scan.git.dirtyCount} 项未提交；最近提交：${(scan.git.commits || []).slice(0, 3).join(' | ') || '无'}`
      : 'git 摘要不可用';
    lines.push(
      `- ${ctx.repoKey} | ${ctx.repoName} | 状态:${ctx.status || '未标注'} | 本地目录:${ctx.localPath ? '已绑定' : '未绑定'} | 范围:${ctx.policy.scopes.join(',')} | 验收命令:${ctx.policy.verifyCommands.join(' ; ') || '未配置'}`,
      `  依赖摘要(${scan?.manifests?.join(',') || '无清单'}): ${depText}`,
      `  ${gitText}`,
    );
    if (ctx.scanError) lines.push(`  本地扫描提示：${clip(ctx.scanError, 200)}`);
    if (ctx.notes) lines.push(`  仓库备注：${clip(ctx.notes, 300)}`);
  }

  lines.push('', '## 规则候选工单（可归纳合并，但不得遗漏红线）');
  if (candidates.length) {
    for (const candidate of candidates.slice(0, 16)) {
      lines.push(
        `- ${candidate.repoKey} [${candidate.category}/${candidate.priority}] ${candidate.title} — ${candidate.rationale} (${candidate.fingerprint})`,
      );
    }
  } else {
    lines.push('- （规则候选为空，请基于以上真实仓库上下文提出不超过 8 条维护工单）');
  }
  const text = lines.join('\n');
  if (text.length <= AI_PROMPT_MAX_CHARS) return text;
  return `${text.slice(0, AI_PROMPT_MAX_CHARS - 40)}\n…（内容已截断以控制在 6000 字内）`;
}

function withTimeout(promise, timeoutMs, onTimeout = null) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        if (typeof onTimeout === 'function') onTimeout();
      } catch {
        // Abort errors must not hide the timeout error.
      }
      reject(new Error('AI 维护规划超时'));
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function trimJobs(list) {
  if (list.length <= MAX_JOBS) return list;
  const entries = list.map((job, index) => ({ job, index }));
  const drop = new Set();
  const terminal = entries
    .filter(({ job }) => TERMINAL_STATUSES.has(job.status))
    .sort((a, b) => Date.parse(a.job.updatedAt) - Date.parse(b.job.updatedAt) || a.index - b.index);
  for (const entry of terminal) {
    if (entries.length - drop.size <= MAX_JOBS) break;
    drop.add(entry.index);
  }
  if (entries.length - drop.size > MAX_JOBS) {
    const remaining = entries
      .filter(({ index }) => !drop.has(index))
      .sort((a, b) => Date.parse(a.job.createdAt) - Date.parse(b.job.createdAt) || a.index - b.index);
    for (const entry of remaining) {
      if (entries.length - drop.size <= MAX_JOBS) break;
      drop.add(entry.index);
    }
  }
  return list.filter((_, index) => !drop.has(index));
}

function normalizeAiJobs(parsedJobs, contextsByKey, candidates, options = {}) {
  const { hiddenByRule = () => false, hiddenCandidates = [], nowMs = Date.now() } = options;
  const usedFingerprints = new Set();
  const usedCandidateFingerprints = new Set();
  const candidatePools = new Map();
  for (const candidate of candidates) {
    const key = `${candidate.repoKey}|${candidate.category}`;
    if (!candidatePools.has(key)) candidatePools.set(key, []);
    candidatePools.get(key).push(candidate);
  }
  const accepted = [];
  let suppressedCount = 0;
  for (const raw of parsedJobs.slice(0, 24)) {
    if (accepted.length >= AI_MAX_JOBS) break;
    if (!isRecord(raw)) continue;
    const repoKey = typeof raw.repoKey === 'string' ? raw.repoKey.trim() : '';
    const ctx = contextsByKey.get(repoKey);
    if (!ctx) continue;
    const category = typeof raw.category === 'string' ? raw.category.trim() : '';
    if (!SCOPES.includes(category) || !ctx.policy.scopes.includes(category)) continue;
    const title = clip(raw.title, 200);
    const rationale = clip(raw.rationale, 2000);
    if (!title || !rationale) continue;
    const key = `${repoKey}|${category}`;
    const pool = candidatePools.get(key) || [];
    const titleKey = normalizeTitle(title);
    const titleMatch = pool.find((candidate) =>
      !usedCandidateFingerprints.has(candidate.fingerprint) && normalizeTitle(candidate.title) === titleKey,
    ) || null;
    const hiddenMatch = titleMatch ? null : (Array.isArray(hiddenCandidates) ? hiddenCandidates : []).find((candidate) =>
      candidate.repoKey === repoKey && candidate.category === category &&
      normalizeTitle(candidate.title) === titleKey,
    );
    const matched = titleMatch || (hiddenMatch ? null : (pool.find((candidate) =>
      !usedCandidateFingerprints.has(candidate.fingerprint),
    ) || null));
    const fingerprint = matched ? matched.fingerprint :
      (hiddenMatch ? hiddenMatch.fingerprint : aiJobFingerprint(repoKey, category, title));
    if (hiddenByRule(repoKey, category, fingerprint, nowMs)) {
      suppressedCount += 1;
      continue;
    }
    if (usedFingerprints.has(fingerprint)) continue;
    if (matched) usedCandidateFingerprints.add(matched.fingerprint);
    usedFingerprints.add(fingerprint);
    const priority = PRIORITIES.includes(raw.priority) ? raw.priority : (matched?.priority || 'P2');
    const proposedSteps = Array.isArray(raw.proposedSteps)
      ? raw.proposedSteps.map((step) => clip(step, 500)).filter(Boolean).slice(0, 12)
      : (matched?.proposedSteps || []);
    const contextSummary = clip(
      typeof raw.contextSummary === 'string' && raw.contextSummary.trim()
        ? raw.contextSummary
        : (matched?.contextSummary || rationale),
      4000,
    );
    accepted.push({
      fingerprint,
      repoKey,
      repoName: ctx.repoName,
      category,
      priority,
      title,
      rationale,
      contextSummary,
      proposedSteps: proposedSteps.length ? proposedSteps : ['核查相关上下文并按红线完成维护项。'],
      verifyCommands: [...ctx.policy.verifyCommands],
      source: 'ai',
      matched: Boolean(matched),
    });
  }
  return { jobs: accepted, suppressedCount };
}

async function generatePatrolJobs(options = {}) {
  const {
    userDataDir,
    accountId,
    report,
    repos = [],
    repoMeta = {},
    policyRepoKey = null,
    useAi = false,
    provider = null,
    providers = [],
    getProviderById = null,
    callProvider = null,
    scanRepository = scanLocalRepository,
    now = () => new Date(),
    aiTimeoutMs = 45000,
    isCancelled = () => false,
    signal = null,
    onTrace = null,
  } = options;
  const accountCancelled = () => typeof isCancelled === 'function' && Boolean(isCancelled());
  const externalAborted = () => Boolean(signal && signal.aborted);
  const anyCancelled = () => accountCancelled() || externalAborted();
  const cancelErrorFor = () => (accountCancelled() ? cancelledError() : userCancelledError());
  const checkCancelled = () => {
    if (anyCancelled()) throw cancelErrorFor();
  };
  checkCancelled();
  if (!isRecord(report)) throw new Error('巡检报告无效，无法生成维护工单');
  const memory = readAccountMemory(userDataDir, accountId);
  const nowDate = now();
  const nowMs = nowDate.getTime();
  const nowIso = nowIsoOf(nowDate);
  const policies = memory.policies?.byRepo || {};
  const rules = memory.rules?.rules || [];
  const guardrails = memory.guardrails || { global: [], byRepo: {} };
  const baseline = memory.baseline || { version: 1, capturedAt: null, findingFingerprints: {}, openInboxIds: [] };
  const jobStore = memory.jobs || { version: 1, jobs: [] };
  const oldFingerprints = baseline.findingFingerprints || {};

  const contexts = [];
  const contextsByKey = new Map();
  const contextsByName = new Map();
  let archivedSkippedCount = 0;
  for (const repo of Array.isArray(repos) ? repos : []) {
    if (!isRecord(repo)) continue;
    const rawId = String(repo.id ?? '').trim();
    if (!/^[1-9][0-9]*$/.test(rawId)) continue;
    const repoKey = `repo:${rawId}`;
    if (policyRepoKey && repoKey !== policyRepoKey) continue;
    const policy = policies[repoKey];
    if (!policy || !policy.enabled) continue;
    const meta = isRecord(repoMeta[repoKey]) ? repoMeta[repoKey] : {};
    if (meta.status === 'archived') {
      archivedSkippedCount += 1;
      continue;
    }
    const ctx = {
      repoKey,
      repoName: clip(repo.name || repoKey, 160),
      status: typeof meta.status === 'string' ? meta.status : null,
      localPath: typeof meta.localPath === 'string' ? meta.localPath : '',
      notes: typeof meta.note === 'string' ? meta.note : '',
      policy,
      scan: null,
      scanError: null,
    };
    contexts.push(ctx);
    contextsByKey.set(repoKey, ctx);
    if (!contextsByName.has(ctx.repoName)) contextsByName.set(ctx.repoName, ctx);
  }

  for (const ctx of contexts) {
    if (!ctx.localPath) continue;
    try {
      ctx.scan = await scanRepository(ctx.localPath);
    } catch (err) {
      ctx.scanError = err?.message || '本地仓库只读扫描失败';
    }
  }
  checkCancelled();

  let suppressedCount = 0;
  const observedCandidates = [];
  const hiddenCandidates = [];
  const seenFingerprints = new Set();
  const hiddenByRule = (repoKey, category, fingerprint, atMs = nowMs) =>
    rules.some((rule) => isRuleActive(rule, repoKey, category, fingerprint, atMs));

  const addCandidate = (candidate) => {
    if (seenFingerprints.has(candidate.fingerprint)) return;
    if (hiddenByRule(candidate.repoKey, candidate.category, candidate.fingerprint)) {
      suppressedCount += 1;
      hiddenCandidates.push(candidate);
      return;
    }
    seenFingerprints.add(candidate.fingerprint);
    observedCandidates.push(candidate);
  };

  for (const finding of Array.isArray(report.findings) ? report.findings : []) {
    if (!isRecord(finding)) continue;
    const ctx = contextsByName.get(String(finding.repo || ''));
    if (!ctx) continue;
    const category = categorizeFinding(finding);
    if (!ctx.policy.scopes.includes(category)) continue;
    if (!ctx.findings) ctx.findings = [];
    ctx.findings.push(finding);
    const fingerprint = fingerprintFinding(ctx.repoKey, category, finding);
    const reason = clip(finding.reason || '巡检规则命中', 1600);
    const suggestion = clip(finding.suggestion || '核查并处理该巡检项。', 500);
    addCandidate({
      fingerprint,
      repoKey: ctx.repoKey,
      repoName: ctx.repoName,
      category,
      priority: PRIORITIES.includes(finding.priority) ? finding.priority : 'P2',
      title: clip(finding.title || '巡检维护项', 200),
      rationale: reason || '巡检规则命中',
      contextSummary: clip(
        `发现：${finding.title || '巡检维护项'}\n依据：${reason}\n建议：${suggestion}`,
        4000,
      ),
      proposedSteps: [suggestion || '核查并处理该巡检项。'],
      verifyCommands: [...ctx.policy.verifyCommands],
      source: 'finding',
    });
  }

  for (const ctx of contexts) {
    const scan = ctx.scan;
    if (!scan) continue;
    const deps = Array.isArray(scan.dependencies) ? scan.dependencies : [];
    if (ctx.policy.scopes.includes('deps') && deps.length > 0) {
      const fingerprint = hashText(`${ctx.repoKey}|deps|${deps.join('|')}`);
      const manifests = (scan.manifests || []).join('、') || '依赖清单';
      addCandidate({
        fingerprint,
        repoKey: ctx.repoKey,
        repoName: ctx.repoName,
        category: 'deps',
        priority: 'P2',
        title: clip(`依赖体检：${ctx.repoName}（${deps.length} 项）`, 200),
        rationale: clip(`本地 ${manifests} 共声明 ${deps.length} 项依赖：${deps.slice(0, 10).join('、')}。`, 1600),
        contextSummary: clip(
          `本地清单：${manifests}\n依赖：${deps.slice(0, 30).join('、')}\n验收命令：${ctx.policy.verifyCommands.join(' ; ') || '未配置'}`,
          4000,
        ),
        proposedSteps: [
          '核对依赖版本与已知安全公告，优先处理可复现的升级或修复项。',
          '在隔离环境执行验收命令，确认构建与测试无回归。',
        ],
        verifyCommands: [...ctx.policy.verifyCommands],
        source: 'scanner-deps',
      });
    }
    if (ctx.policy.scopes.includes('hygiene') && scan.git?.dirtyCount > 0) {
      const statusLines = Array.isArray(scan.git.statusLines) ? scan.git.statusLines : [];
      const fingerprint = hashText(`${ctx.repoKey}|hygiene|dirty`);
      addCandidate({
        fingerprint,
        repoKey: ctx.repoKey,
        repoName: ctx.repoName,
        category: 'hygiene',
        priority: 'P2',
        title: clip(`整理未提交改动：${ctx.repoName}（${scan.git.dirtyCount} 项）`, 200),
        rationale: clip(`本地 git 工作树有 ${scan.git.dirtyCount} 项未提交改动，建议先归类、审阅或清理，避免与后续维护混杂。`, 1600),
        contextSummary: clip(`未提交改动：\n${statusLines.join('\n') || '（无详情）'}`, 4000),
        proposedSteps: ['逐项确认未提交改动的归属与必要性。', '将有效改动整理为清晰提交，丢弃无关临时文件。'],
        verifyCommands: [...ctx.policy.verifyCommands],
        source: 'scanner-git',
      });
    }
  }

  const eligibleCandidates = observedCandidates.filter((candidate) =>
    !isTerminalSuppressed(candidate, jobStore.jobs || [], policies[candidate.repoKey]?.cadenceDays, nowMs));

  let finalCandidates = eligibleCandidates;
  let aiUsed = false;
  let aiError = null;
  let lastAiPrompt = null;
  let aiSummary = null;
  let aiRawReply = null;
  let aiDurationMs = 0;
  let aiTraceId = null;
  const providerKind = provider ? (provider.kind === 'cli' ? 'cli' : 'api') : null;
  const traceBase = {
    taskType: 'patrol_plan',
    taskLabel: 'AI 维护规划',
    providerId: provider?.id || null,
    providerName: provider?.name || null,
    providerKind,
    providerTarget: provider
      ? (provider.kind === 'cli'
          ? [provider.command || '', ...(Array.isArray(provider.args) ? provider.args : [])].join(' ').trim()
          : [provider.baseUrl || '', provider.model || ''].filter(Boolean).join(' / '))
      : '',
  };
  const emitTrace = async (payload) => {
    if (typeof onTrace !== 'function') return;
    try {
      const result = await onTrace({ ...traceBase, ...payload });
      const id = typeof result === 'string' ? result : result?.id;
      if (typeof id === 'string' && id) aiTraceId = id;
    } catch {
      // Trace persistence must never break job generation.
    }
  };

  if (useAi) {
    if (!contexts.length) {
      aiError = '没有已开启托管契约且未归档的仓库，已回退规则工单';
    } else if (!provider) {
      aiError = '未配置默认模型或本机 CLI，已回退规则工单';
    } else if (typeof callProvider !== 'function') {
      aiError = '模型调用通道不可用，已回退规则工单';
    }
  }
  if (useAi && aiError) {
    const finished = new Date();
    await emitTrace({
      status: 'fallback',
      startedAt: nowIso,
      finishedAt: nowIsoOf(finished),
      durationMs: 0,
      systemPromptPreview: '',
      inputSummary: '',
      rawOutput: '',
      stderrPreview: '',
      parsedSummary: '' ,
      error: aiError,
    });
  } else if (useAi) {
    {
      const controller = new AbortController();
      let cancelPoll = null;
      const startedMs = Date.now();
      const startedAt = new Date(startedMs).toISOString();
      const systemPrompt = buildAiSystemPrompt();
      let rawText = '';
      let stderrPreview = '';
      let traceStatus = 'ok';
      let traceError = null;
      let parsedSummary = '';
      let parseFailure = false;
      try {
        const recentRejected = [...(jobStore.jobs || [])]
          .filter((job) => job.status === 'rejected')
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
          .slice(0, 5)
          .map((job) => ({ job }));
        lastAiPrompt = buildAiUserPrompt({
          nowIso,
          nowMs,
          repoContexts: contexts,
          candidates: eligibleCandidates,
          guardrails,
          recentRejected,
          rules,
        });
        if (typeof isCancelled === 'function' || signal) {
          cancelPoll = setInterval(() => {
            if (anyCancelled()) controller.abort();
          }, 200);
        }
        const raw = await withTimeout(
          Promise.resolve().then(() =>
            callProvider(provider, systemPrompt, lastAiPrompt, 1400, controller.signal)),
          aiTimeoutMs,
          () => controller.abort(),
        );
        checkCancelled();
        rawText = typeof raw === 'string' ? raw : '';
        const parsed = typeof raw === 'string' ? extractJsonSafe(raw) : null;
        if (!isRecord(parsed) || !Array.isArray(parsed.jobs)) {
          parseFailure = true;
          throw new Error('AI 返回不是约定的 JSON 工单结构');
        }
        const normalizedAi = normalizeAiJobs(parsed.jobs, contextsByKey, eligibleCandidates, {
          hiddenByRule,
          hiddenCandidates,
          nowMs,
        });
        suppressedCount += normalizedAi.suppressedCount;
        const aiJobs = normalizedAi.jobs;
        if (!aiJobs.length) {
          parseFailure = true;
          throw new Error('AI 未返回可用的维护工单');
        }
        const merged = [...aiJobs];
        const mergeSeen = new Set(merged.map((job) => job.fingerprint));
        for (const candidate of eligibleCandidates) {
          if (mergeSeen.has(candidate.fingerprint)) continue;
          merged.push(candidate);
          mergeSeen.add(candidate.fingerprint);
        }
        finalCandidates = merged;
        aiUsed = true;
        aiSummary = typeof parsed.summary === 'string' && parsed.summary.trim()
          ? clip(parsed.summary, 1000)
          : null;
        aiRawReply = null;
        parsedSummary = clip(`已生成 ${aiJobs.length} 条 AI 工单${aiSummary ? `：${aiSummary}` : ''}`, 500);
      } catch (err) {
        const cancelled = anyCancelled() || err?.code === 'GH_ACCOUNT_CHANGED' || err?.code === 'AI_RUN_CANCELLED';
        traceStatus = cancelled ? 'aborted' : (parseFailure ? 'fallback' : 'error');
        const rawFromErr = typeof err?.rawOutput === 'string' ? err.rawOutput : '';
        if (!rawText && rawFromErr) rawText = rawFromErr;
        stderrPreview = typeof err?.stderrPreview === 'string' ? err.stderrPreview : '';
        traceError = cancelled ? '已中止本轮调用' : (err?.message || '未知错误');
        aiError = `AI 维护规划失败，已回退规则工单：${traceError}`;
        aiRawReply = rawText ? redactSensitiveText(rawText, 1500) : null;
        parsedSummary = aiRawReply
          ? clip(`已回退规则工单；模型原话：${redactSensitiveText(rawText, 300)}`, 500)
          : '';
      } finally {
        if (cancelPoll) clearInterval(cancelPoll);
        aiDurationMs = Date.now() - startedMs;
        await emitTrace({
          status: traceStatus,
          startedAt,
          finishedAt: new Date().toISOString(),
          durationMs: aiDurationMs,
          systemPromptPreview: systemPrompt,
          inputSummary: lastAiPrompt || '',
          rawOutput: rawText,
          stderrPreview,
          parsedSummary,
          error: traceError,
        });
      }
    }
  }

  checkCancelled();
  const latestMemory = readAccountMemory(userDataDir, accountId);
  const latestPolicies = latestMemory.policies?.byRepo || {};
  const latestRules = latestMemory.rules?.rules || [];
  const latestGuardrails = latestMemory.guardrails || { global: [], byRepo: {} };
  const latestBaseline = latestMemory.baseline || {
    version: 1,
    capturedAt: null,
    findingFingerprints: {},
    openInboxIds: [],
  };
  const latestJobStore = latestMemory.jobs || { version: 1, jobs: [] };
  const latestOldFingerprints = latestBaseline.findingFingerprints || {};
  const latestHiddenByRule = (repoKey, category, fingerprint) =>
    latestRules.some((rule) => isRuleActive(rule, repoKey, category, fingerprint, nowMs));
  const latestPolicyFor = (candidate) => {
    const policy = latestPolicies[candidate.repoKey];
    if (!policy || !policy.enabled) return null;
    if (!Array.isArray(policy.scopes) || !policy.scopes.includes(candidate.category)) return null;
    return policy;
  };

  const visibleFinalCandidates = [];
  for (const candidate of finalCandidates) {
    if (!latestPolicyFor(candidate)) continue;
    if (latestHiddenByRule(candidate.repoKey, candidate.category, candidate.fingerprint)) {
      suppressedCount += 1;
      continue;
    }
    candidate.verifyCommands = [...(candidate.verifyCommands || [])].slice(0, 6);
    candidate.delta = Object.hasOwn(latestOldFingerprints, candidate.fingerprint) ? 'recurring' : 'new';
    visibleFinalCandidates.push(candidate);
  }
  const jobCandidates = visibleFinalCandidates.filter((candidate) => {
    const policy = latestPolicyFor(candidate);
    return policy && !isTerminalSuppressed(candidate, latestJobStore.jobs || [], policy.cadenceDays, nowMs);
  });

  const providerById = (id) => {
    if (!id) return null;
    if (typeof getProviderById === 'function') {
      try { return getProviderById(id) || null; } catch { return null; }
    }
    return (providers || []).find((item) => item && item.id === id) || null;
  };
  const assignedFor = (policy) => {
    const preferredId = policy?.preferredProviderId;
    if (preferredId) {
      const preferred = providerById(preferredId) || (provider?.id === preferredId ? provider : null);
      return { id: preferredId, name: preferred?.name || null };
    }
    if (provider) return { id: provider.id || null, name: provider.name || null };
    return { id: null, name: null };
  };

  const jobs = [...(latestJobStore.jobs || [])];
  const activeByFingerprint = new Map(
    jobs.filter((job) => ACTIVE_STATUSES.has(job.status)).map((job) => [job.fingerprint, job]),
  );
  let jobsChanged = false;
  for (const candidate of jobCandidates) {
    const ctx = contextsByKey.get(candidate.repoKey);
    const policy = latestPolicyFor(candidate);
    if (!ctx || !policy) continue;
    const assigned = assignedFor(policy);
    const appliedRules = activeGuardrailEntries(latestGuardrails, candidate.repoKey).map((entry) => entry.rule);
    const guardrailsApplied = [...new Set(appliedRules)].slice(0, 20);
    const verifyCommands = [...(policy.verifyCommands || [])].slice(0, 6);
    const existing = activeByFingerprint.get(candidate.fingerprint);
    if (existing) {
      // A ready job first created by the rule scan can be upgraded in place when
      // AI planning returns the same fingerprint. Non-ready jobs and rule scans
      // refreshing an AI job keep their original body and generatedBy.
      const upgradeFromAi = aiUsed && candidate.source === 'ai' && existing.status === 'ready';
      const brief = upgradeFromAi
        ? {
            ...existing.brief,
            contextSummary: clip(candidate.contextSummary || candidate.rationale, 4000),
            proposedSteps: (candidate.proposedSteps || [])
              .map((step) => clip(step, 500)).filter(Boolean).slice(0, 12),
            guardrailsApplied,
            verifyCommands,
          }
        : {
            ...existing.brief,
            guardrailsApplied,
            verifyCommands,
          };
      if (!Array.isArray(brief.proposedSteps) || !brief.proposedSteps.length) {
        brief.proposedSteps = ['核查相关上下文并按红线完成维护项。'];
      }
      const nextTitle = upgradeFromAi ? clip(candidate.title, 200) : existing.title;
      const nextRationale = upgradeFromAi ? clip(candidate.rationale, 2000) : existing.rationale;
      const nextPriority = upgradeFromAi && PRIORITIES.includes(candidate.priority)
        ? candidate.priority
        : existing.priority;
      const nextGeneratedBy = upgradeFromAi
        ? {
            mode: 'ai',
            providerName: provider?.name || null,
            providerKind,
            traceId: aiTraceId || null,
          }
        : existing.generatedBy;
      brief.handoffPrompt = buildHandoffPrompt({
        ...existing,
        title: nextTitle,
        rationale: nextRationale,
        priority: nextPriority,
        generatedBy: nextGeneratedBy,
        brief,
      });
      const changed = JSON.stringify(brief) !== JSON.stringify(existing.brief) ||
        existing.assignedProviderId !== assigned.id ||
        existing.assignedProviderName !== assigned.name ||
        (upgradeFromAi && (
          existing.title !== nextTitle ||
          existing.rationale !== nextRationale ||
          existing.priority !== nextPriority ||
          JSON.stringify(existing.generatedBy ?? null) !== JSON.stringify(nextGeneratedBy)
        ));
      if (changed) {
        const index = jobs.findIndex((job) => job.id === existing.id);
        const updated = {
          ...existing,
          title: nextTitle,
          rationale: nextRationale,
          priority: nextPriority,
          assignedProviderId: assigned.id,
          assignedProviderName: assigned.name,
          brief,
          updatedAt: nowIso,
        };
        if (nextGeneratedBy !== undefined) updated.generatedBy = nextGeneratedBy;
        jobs[index] = updated;
        activeByFingerprint.set(candidate.fingerprint, updated);
        jobsChanged = true;
      }
      continue;
    }
    const brief = {
      contextSummary: clip(candidate.contextSummary || candidate.rationale, 4000),
      proposedSteps: (candidate.proposedSteps || []).map((step) => clip(step, 500)).filter(Boolean).slice(0, 12),
      guardrailsApplied,
      verifyCommands,
      handoffPrompt: '',
    };
    if (!brief.proposedSteps.length) brief.proposedSteps = ['核查相关上下文并按红线完成维护项。'];
    const generatedBy = aiUsed && candidate.source === 'ai'
      ? {
          mode: 'ai',
          providerName: provider?.name || null,
          providerKind,
          traceId: aiTraceId || null,
        }
      : { mode: 'rule', providerName: null, providerKind: null, traceId: null };
    const job = {
      id: `job_${nowMs.toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      fingerprint: candidate.fingerprint,
      repoKey: candidate.repoKey,
      repoName: clip(candidate.repoName, 160),
      category: candidate.category,
      priority: PRIORITIES.includes(candidate.priority) ? candidate.priority : 'P2',
      delta: candidate.delta,
      title: clip(candidate.title, 200),
      rationale: clip(candidate.rationale, 2000),
      assignedProviderId: assigned.id,
      assignedProviderName: assigned.name,
      status: 'ready',
      brief,
      feedback: null,
      generatedBy,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    job.brief.handoffPrompt = buildHandoffPrompt(job);
    jobs.push(job);
    activeByFingerprint.set(job.fingerprint, job);
    jobsChanged = true;
  }
  const trimmedJobs = trimJobs(jobs);
  if (trimmedJobs.length !== jobs.length) jobsChanged = true;

  let baselineUpdated = false;
  let baselineCapturedAt = latestBaseline.capturedAt || null;
  let nextBaseline = null;
  if (!report.stale && !report.sourceTruncated && !policyRepoKey) {
    const baselineSource = new Map();
    for (const candidate of [...observedCandidates, ...visibleFinalCandidates]) {
      if (!latestPolicyFor(candidate)) continue;
      if (latestHiddenByRule(candidate.repoKey, candidate.category, candidate.fingerprint)) continue;
      baselineSource.set(candidate.fingerprint, candidate);
    }
    const nextFingerprints = buildBaselineFingerprints(
      latestOldFingerprints,
      [...baselineSource.values()],
      nowIso,
    );
    const openInboxIds = (Array.isArray(report.findings) ? report.findings : [])
      .filter((finding) => finding && typeof finding.id === 'string')
      .filter((finding) => !finding.id.startsWith('p1-desc-') && !finding.id.startsWith('p2-stale-'))
      .map((finding) => clip(finding.id, 160))
      .filter(Boolean)
      .slice(0, 500);
    nextBaseline = {
      version: 1,
      capturedAt: nowIso,
      findingFingerprints: nextFingerprints,
      openInboxIds,
    };
    baselineUpdated = true;
    baselineCapturedAt = nowIso;
  }

  checkCancelled();
  if (jobsChanged) {
    writeMemoryFile(userDataDir, accountId, 'jobs', { version: 1, jobs: trimmedJobs });
  }
  if (baselineUpdated && nextBaseline) {
    writeMemoryFile(userDataDir, accountId, 'baseline', nextBaseline);
  }

  const finalJobs = jobsChanged ? trimmedJobs : jobs;
  return {
    report,
    deltaSummary: {
      newCount: jobCandidates.filter((candidate) => candidate.delta === 'new').length,
      recurringCount: jobCandidates.filter((candidate) => candidate.delta === 'recurring').length,
      suppressedCount,
      candidateCount: jobCandidates.length,
      managedRepoCount: contexts.filter((ctx) => latestPolicies[ctx.repoKey]?.enabled).length,
      archivedSkippedCount,
      baselineUpdated,
      baselineCapturedAt,
    },
    jobs: finalJobs,
    aiUsed,
    providerId: provider?.id || null,
    providerName: provider?.name || null,
    providerKind,
    aiSummary,
    aiRawReply,
    durationMs: aiDurationMs,
    traceId: aiTraceId,
    aiError,
  };
}

const JOB_TRANSITIONS = Object.freeze({
  ready: new Set(['dispatched', 'accepted', 'rejected', 'dismissed']),
  dispatched: new Set(['dispatched', 'accepted', 'rejected', 'dismissed']),
  accepted: new Set(),
  rejected: new Set(),
  dismissed: new Set(),
});

function normalizeRepo(repo) {
  if (!isRecord(repo)) throw new Error('目标仓库无效');
  const rawId = String(repo.id ?? '').trim();
  if (!/^[1-9][0-9]*$/.test(rawId)) throw new Error('目标仓库 ID 无效');
  const repoName = clip(repo.name, 160);
  if (!repoName) throw new Error('目标仓库名称无效');
  return { repoKey: `repo:${rawId}`, repoName };
}

function assignedProviderFor({ preferredId = null, provider = null, providers = [], getProviderById = null }) {
  if (preferredId) {
    let preferred = null;
    if (typeof getProviderById === 'function') {
      try { preferred = getProviderById(preferredId) || null; } catch { preferred = null; }
    } else {
      preferred = (providers || []).find((item) => item && item.id === preferredId) || null;
    }
    if (!preferred && provider?.id === preferredId) preferred = provider;
    return { id: preferredId, name: preferred?.name || null };
  }
  if (provider) return { id: provider.id || null, name: provider.name || null };
  return { id: null, name: null };
}

function localScanSummary(scan, scanError) {
  if (scanError) return `本地扫描提示：${clip(scanError, 200)}`;
  if (!scan) return '未绑定本地目录，未执行本地依赖扫描。';
  const manifests = Array.isArray(scan.manifests) && scan.manifests.length
    ? scan.manifests.join('、')
    : '依赖清单';
  const deps = Array.isArray(scan.dependencies) ? scan.dependencies : [];
  const lines = [
    `本地清单：${manifests}`,
    `依赖摘要（${deps.length} 项）：${deps.slice(0, 30).join('、') || '无'}`,
  ];
  if (scan.git?.available) {
    lines.push(`git 工作树 ${scan.git.dirtyCount} 项未提交；最近提交：${(scan.git.commits || []).slice(0, 3).join(' | ') || '无'}`);
  }
  return lines.join('\n');
}

async function createPartIntegrationJob(options = {}) {
  const {
    userDataDir,
    accountId,
    repo,
    repoMeta = {},
    part,
    goal = '',
    gateLevel = 'standard',
    provider = null,
    providers = [],
    getProviderById = null,
    scanRepository = scanLocalRepository,
    now = () => new Date(),
    isCancelled = () => false,
    generatedBy = null,
  } = options;
  const checkCancelled = () => {
    if (typeof isCancelled === 'function' && isCancelled()) throw cancelledError();
  };
  checkCancelled();
  const { repoKey, repoName } = normalizeRepo(repo);
  if (!GATE_LEVELS.includes(gateLevel)) throw new Error('把关等级无效，仅支持 light、standard、strict');
  if (!isRecord(part)) throw new Error('选定配件无效');
  const fullName = typeof part.fullName === 'string' ? part.fullName.trim() : '';
  if (!isValidFullName(fullName)) throw new Error('配件仓库名无效');
  if (!isValidPartUrl(part.url)) throw new Error('配件链接必须为 https://github.com/...');
  const goalText = goal == null ? '' : String(goal).trim();
  if (goalText.length > 1000) throw new Error('接入目标不能超过 1000 字');
  const licenseName = clip(typeof part.licenseName === 'string' ? part.licenseName : '', 120);
  const requestedStance = PART_STANCES.includes(part.stance) ? part.stance : null;
  const nowDate = now();
  const nowMs = nowDate.getTime();
  const nowIso = nowIsoOf(nowDate);
  const meta = isRecord(repoMeta?.[repoKey]) ? repoMeta[repoKey] : {};
  if (meta.status === 'archived') throw new Error('已归档仓库不可新建工单');
  const localPath = typeof meta.localPath === 'string' ? meta.localPath.trim() : '';
  let scan = null;
  let scanError = null;
  if (localPath) {
    try {
      scan = await scanRepository(localPath);
    } catch (err) {
      scanError = err?.message || '本地仓库只读扫描失败';
    }
  }
  checkCancelled();
  const memory = readAccountMemory(userDataDir, accountId);
  const policy = memory.policies?.byRepo?.[repoKey] || null;
  const guardrails = memory.guardrails || { global: [], byRepo: {} };
  const jobStore = memory.jobs || { version: 1, jobs: [] };
  const catalog = memory.parts?.items || [];
  const catalogEntry = catalog.find((item) => item.fullName.toLowerCase() === fullName.toLowerCase()) || null;
  const stance = catalogEntry?.stance ?? requestedStance;
  const partRef = {
    fullName: catalogEntry?.fullName || fullName,
    url: part.url,
    licenseName,
    stance,
  };
  if (!validPartRef(partRef)) throw new Error('选定配件字段无效');
  const guardrailsApplied = [...new Set(activeGuardrailEntries(guardrails, repoKey).map((entry) => entry.rule))].slice(0, 20);
  const verifyCommands = [...(policy?.verifyCommands || [])].slice(0, 6);
  const assigned = assignedProviderFor({
    preferredId: policy?.preferredProviderId || null,
    provider,
    providers,
    getProviderById,
  });
  const avoidNote = catalogEntry?.stance === 'avoid'
    ? (catalogEntry.note || '你此前已将该配件标为淘汰/避坑')
    : null;
  const lines = [];
  if (avoidNote) {
    lines.push(`【避坑警告】个人配件库已将 ${partRef.fullName} 标为踩坑淘汰：${clip(avoidNote, 300)}`);
  }
  lines.push(`选定配件：${partRef.fullName}（${partRef.licenseName || '许可未核验'}；个人定位：${stance ? (STANCE_LABELS[stance] || stance) : '未标注'}）`);
  lines.push(`接入目标：${goalText || '将选定开源配件接入本仓库并完成必要适配'}`);
  lines.push(localScanSummary(scan, scanError));
  if (verifyCommands.length) lines.push(`验收命令：${verifyCommands.join(' ; ')}`);
  const contextSummary = clip(lines.join('\n'), 4000);
  const title = clip(goalText ? `接入 ${partRef.fullName}：${goalText}` : `接入开源配件：${partRef.fullName}`, 200);
  const rationale = clip(
    `为 ${repoName} 接入开源配件 ${partRef.fullName}${goalText ? `：${goalText}` : ''}${avoidNote ? '（注意：个人配件库已标为踩坑淘汰）' : ''}`,
    2000,
  );
  const proposedSteps = [
    '核对配件文档、许可证与当前仓库依赖/架构的兼容性。',
    goalText ? `围绕接入目标实施：${clip(goalText, 300)}` : '按项目规范完成配件接入与必要配置。',
    '在隔离环境执行验收命令并记录结果，不改动无关文件。',
  ];
  const fingerprint = hashText(`${repoKey}|parts|${partRef.fullName.toLowerCase()}`);
  const jobs = [...(jobStore.jobs || [])];
  const active = jobs.find((job) => job.fingerprint === fingerprint && ACTIVE_STATUSES.has(job.status));
  if (active) {
    const brief = {
      ...active.brief,
      contextSummary,
      proposedSteps,
      guardrailsApplied,
      verifyCommands,
    };
    const updatedBase = {
      ...active,
      origin: 'parts',
      category: 'feature',
      priority: 'P1',
      gateLevel,
      partRef,
      title,
      rationale,
      assignedProviderId: assigned.id,
      assignedProviderName: assigned.name,
      brief,
      updatedAt: nowIso,
    };
    brief.handoffPrompt = buildHandoffPrompt(updatedBase);
    const updated = { ...updatedBase, brief };
    const nextJobs = jobs.map((job) => (job.id === active.id ? updated : job));
    checkCancelled();
    writeMemoryFile(userDataDir, accountId, 'jobs', { version: 1, jobs: nextJobs });
    return { job: updated, jobs: nextJobs, deduplicated: true };
  }
  const brief = {
    contextSummary,
    proposedSteps,
    guardrailsApplied,
    verifyCommands,
    handoffPrompt: '',
  };
  const job = {
    id: `job_${nowMs.toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    fingerprint,
    repoKey,
    repoName,
    category: 'feature',
    priority: 'P1',
    delta: 'new',
    origin: 'parts',
    gateLevel,
    partRef,
    generatedBy: isRecord(generatedBy) ? { ...generatedBy } : { mode: 'rule', providerName: null, providerKind: null, traceId: null },
    title,
    rationale,
    assignedProviderId: assigned.id,
    assignedProviderName: assigned.name,
    status: 'ready',
    brief,
    feedback: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  job.brief.handoffPrompt = buildHandoffPrompt(job);
  jobs.push(job);
  const trimmed = trimJobs(jobs);
  checkCancelled();
  writeMemoryFile(userDataDir, accountId, 'jobs', { version: 1, jobs: trimmed });
  return { job, jobs: trimmed, deduplicated: false };
}

async function createManualWorkOrder(options = {}) {
  const {
    userDataDir,
    accountId,
    repo,
    repoMeta = {},
    category = 'feature',
    priority = 'P1',
    gateLevel = 'standard',
    title,
    rationale = '',
    proposedSteps = [],
    preferredProviderId = null,
    provider = null,
    providers = [],
    getProviderById = null,
    scanRepository = scanLocalRepository,
    now = () => new Date(),
    isCancelled = () => false,
    generatedBy = null,
  } = options;
  const checkCancelled = () => {
    if (typeof isCancelled === 'function' && isCancelled()) throw cancelledError();
  };
  checkCancelled();
  const { repoKey, repoName } = normalizeRepo(repo);
  if (!SCOPES.includes(category)) throw new Error('工单类别无效');
  if (!PRIORITIES.includes(priority)) throw new Error('工单优先级无效');
  if (!GATE_LEVELS.includes(gateLevel)) throw new Error('把关等级无效，仅支持 light、standard、strict');
  const titleText = title == null ? '' : String(title).trim();
  if (!titleText || titleText.length > 200) throw new Error('工单标题不能为空且不超过 200 字');
  const rationaleText = rationale == null ? '' : String(rationale).trim();
  if (rationaleText.length > 2000) throw new Error('工单背景说明不能超过 2000 字');
  if (proposedSteps != null && !Array.isArray(proposedSteps)) throw new Error('验收步骤格式无效');
  const steps = [];
  for (const raw of Array.isArray(proposedSteps) ? proposedSteps : []) {
    const step = raw == null ? '' : String(raw).trim();
    if (!step) continue;
    if (step.length > 500) throw new Error('单条验收步骤不能超过 500 字');
    steps.push(step);
  }
  if (steps.length > 12) throw new Error('验收步骤最多 12 条');
  let preferredId = preferredProviderId == null || preferredProviderId === '' ? null : preferredProviderId;
  if (preferredId !== null) {
    if (typeof preferredId !== 'string' || !preferredId.trim() || preferredId.trim().length > 128) {
      throw new Error('指定执行 Agent 无效');
    }
    preferredId = preferredId.trim();
  }
  const nowDate = now();
  const nowMs = nowDate.getTime();
  const nowIso = nowIsoOf(nowDate);
  const meta = isRecord(repoMeta?.[repoKey]) ? repoMeta[repoKey] : {};
  if (meta.status === 'archived') throw new Error('已归档仓库不可新建工单');
  const localPath = typeof meta.localPath === 'string' ? meta.localPath.trim() : '';
  let scan = null;
  let scanError = null;
  if (localPath) {
    try {
      scan = await scanRepository(localPath);
    } catch (err) {
      scanError = err?.message || '本地仓库只读扫描失败';
    }
  }
  checkCancelled();
  const memory = readAccountMemory(userDataDir, accountId);
  const policy = memory.policies?.byRepo?.[repoKey] || null;
  const guardrails = memory.guardrails || { global: [], byRepo: {} };
  const jobStore = memory.jobs || { version: 1, jobs: [] };
  const guardrailsApplied = [...new Set(activeGuardrailEntries(guardrails, repoKey).map((entry) => entry.rule))].slice(0, 20);
  const verifyCommands = [...(policy?.verifyCommands || [])].slice(0, 6);
  const assigned = assignedProviderFor({
    preferredId: preferredId ?? policy?.preferredProviderId ?? null,
    provider,
    providers,
    getProviderById,
  });
  const contextSummary = clip([
    `背景：${rationaleText || '（未填写）'}`,
    localScanSummary(scan, scanError),
    `契约托管：${policy?.enabled ? '已开启' : '未开启'}；验收命令：${verifyCommands.join(' ; ') || '未配置'}`,
  ].join('\n'), 4000);
  const finalSteps = steps.length ? steps : ['按背景说明拆分实现步骤，在隔离环境验证后提交审阅。'];
  const fingerprint = hashText(`${repoKey}|manual|${category}|${normalizeTitle(titleText)}`);
  const jobs = [...(jobStore.jobs || [])];
  const active = jobs.find((job) => job.fingerprint === fingerprint && ACTIVE_STATUSES.has(job.status));
  if (active) {
    const brief = {
      ...active.brief,
      contextSummary,
      proposedSteps: finalSteps,
      guardrailsApplied,
      verifyCommands,
    };
    const updatedBase = {
      ...active,
      category,
      priority,
      gateLevel,
      title: clip(titleText, 200),
      rationale: clip(rationaleText || `人工新建工单：${titleText}`, 2000),
      assignedProviderId: assigned.id,
      assignedProviderName: assigned.name,
      brief,
      updatedAt: nowIso,
    };
    brief.handoffPrompt = buildHandoffPrompt(updatedBase);
    const updated = { ...updatedBase, brief };
    const nextJobs = jobs.map((job) => (job.id === active.id ? updated : job));
    checkCancelled();
    writeMemoryFile(userDataDir, accountId, 'jobs', { version: 1, jobs: nextJobs });
    return { job: updated, jobs: nextJobs, deduplicated: true };
  }
  const brief = {
    contextSummary,
    proposedSteps: finalSteps,
    guardrailsApplied,
    verifyCommands,
    handoffPrompt: '',
  };
  const job = {
    id: `job_${nowMs.toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    fingerprint,
    repoKey,
    repoName,
    category,
    priority,
    delta: 'new',
    origin: 'manual',
    gateLevel,
    partRef: null,
    generatedBy: isRecord(generatedBy) ? { ...generatedBy } : { mode: 'rule', providerName: null, providerKind: null, traceId: null },
    title: clip(titleText, 200),
    rationale: clip(rationaleText || `人工新建工单：${titleText}`, 2000),
    assignedProviderId: assigned.id,
    assignedProviderName: assigned.name,
    status: 'ready',
    brief,
    feedback: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  job.brief.handoffPrompt = buildHandoffPrompt(job);
  jobs.push(job);
  const trimmed = trimJobs(jobs);
  checkCancelled();
  writeMemoryFile(userDataDir, accountId, 'jobs', { version: 1, jobs: trimmed });
  return { job, jobs: trimmed, deduplicated: false };
}

function updateMaintenanceJob({ userDataDir, accountId, jobId, status, feedbackNote, promoteToGuardrail = false, markPartAvoid = false, now = () => new Date() }) {
  if (typeof jobId !== 'string' || !jobId.trim()) throw new Error('维护工单 ID 无效');
  const jobEnvelope = readMemoryFile(userDataDir, accountId, 'jobs');
  const guardrailEnvelope = readMemoryFile(userDataDir, accountId, 'guardrails');
  const index = jobEnvelope.jobs.findIndex((job) => job.id === jobId);
  if (index < 0) throw new Error('未找到该维护工单');
  const current = jobEnvelope.jobs[index];
  const nextStatus = typeof status === 'string' ? status : current.status;
  if (!Object.hasOwn(JOB_TRANSITIONS, nextStatus)) throw new Error('维护工单状态无效');
  if (!JOB_TRANSITIONS[current.status].has(nextStatus)) {
    throw new Error(`维护工单状态不能从 ${current.status} 变为 ${nextStatus}`);
  }
  const note = feedbackNote == null ? '' : String(feedbackNote).trim();
  if (note.length > 1000) throw new Error('打回原因不能超过 1000 字');
  if (promoteToGuardrail) {
    if (nextStatus !== 'rejected') throw new Error('只有打回工单时才能沉淀维护红线');
    if (!note) throw new Error('打回并记红线需要填写原因');
  }
  const origin = current.origin ?? 'patrol';
  if (markPartAvoid) {
    if (origin !== 'parts' || !current.partRef) throw new Error('只有配件接入工单才能同步标记配件淘汰');
    if (nextStatus !== 'rejected') throw new Error('只有打回工单时才能同步标记配件淘汰');
    if (!note) throw new Error('同步标记配件淘汰需要填写原因');
  }
  const nowIso = nowIsoOf(now());
  let partsCatalog = readMemoryFile(userDataDir, accountId, 'parts').items;
  // Persist the guardrail before the terminal job state so a failed write never loses the feedback silently.
  const nextGuardrails = {
    version: 1,
    global: guardrailEnvelope.global,
    byRepo: { ...guardrailEnvelope.byRepo },
  };
  let guardrailsChanged = false;
  if (promoteToGuardrail) {
    const list = [...(nextGuardrails.byRepo[current.repoKey] || [])];
    const existingIndex = list.findIndex((entry) => entry.rule === note);
    if (existingIndex >= 0) {
      if (!list[existingIndex].active) {
        list[existingIndex] = { ...list[existingIndex], active: true };
        guardrailsChanged = true;
      }
    } else {
      if (list.length >= 100) throw new Error('红线数量已达上限');
      list.push({
        id: `gr_${nowIso.replace(/\D/g, '').slice(0, 14)}_${crypto.randomBytes(4).toString('hex')}`,
        rule: note,
        source: 'rejected-feedback',
        active: true,
        createdAt: nowIso,
      });
      guardrailsChanged = true;
    }
    if (guardrailsChanged) nextGuardrails.byRepo[current.repoKey] = list;
  }
  if (guardrailsChanged) {
    writeMemoryFile(userDataDir, accountId, 'guardrails', nextGuardrails);
  }
  if (markPartAvoid) {
    const existing = partsCatalog.find((item) => item.fullName.toLowerCase() === current.partRef.fullName.toLowerCase());
    const oldNote = existing?.note?.trim() || '';
    let mergedNote = note;
    if (oldNote) {
      if (oldNote.includes(note)) {
        mergedNote = oldNote;
      } else {
        const tag = `[打回淘汰 ${nowIso.slice(0, 10)}] ${note}`.slice(0, 1000);
        const combined = `${oldNote}\n${tag}`;
        if (combined.length <= 1000) {
          mergedNote = combined;
        } else {
          const maxOld = Math.max(0, 1000 - tag.length - 1);
          const keptOld = maxOld > 0 ? oldNote.slice(0, maxOld) : '';
          mergedNote = keptOld ? `${keptOld}\n${tag}` : tag;
        }
      }
    }
    partsCatalog = savePartCatalogItem(userDataDir, accountId, {
      fullName: current.partRef.fullName,
      url: current.partRef.url,
      licenseName: current.partRef.licenseName,
      stance: 'avoid',
      note: mergedNote,
      removeAdoptedRepos: [current.repoKey],
    }, { now: () => new Date(nowIso) });
  }
  if (nextStatus === 'accepted' && origin === 'parts' && current.partRef) {
    const existing = partsCatalog.find((item) => item.fullName.toLowerCase() === current.partRef.fullName.toLowerCase());
    const input = existing
      ? {
          fullName: current.partRef.fullName,
          stance: existing.stance,
          adoptedInRepos: [current.repoKey],
        }
      : {
          fullName: current.partRef.fullName,
          url: current.partRef.url,
          licenseName: current.partRef.licenseName,
          description: '',
          language: '',
          safeLicense: false,
          stance: 'preferred',
          tags: [],
          note: '',
          adoptedInRepos: [current.repoKey],
        };
    partsCatalog = savePartCatalogItem(userDataDir, accountId, input, { now: () => new Date(nowIso) });
  }
  const updatedJob = {
    ...current,
    status: nextStatus,
    feedback: nextStatus === 'rejected' || note ? { note, at: nowIso } : current.feedback,
    updatedAt: nowIso,
  };
  const nextJobs = jobEnvelope.jobs.map((job) => (job.id === jobId ? updatedJob : job));
  writeMemoryFile(userDataDir, accountId, 'jobs', { version: 1, jobs: nextJobs });
  return {
    jobs: nextJobs,
    guardrails: { global: nextGuardrails.global, byRepo: nextGuardrails.byRepo },
    partsCatalog,
  };
}

module.exports = {
  ANTI_TOOL_GUARD,
  AI_MAX_JOBS,
  AI_PROMPT_MAX_CHARS,
  CATEGORY_LABELS,
  GATE_LABELS,
  STANCE_LABELS,
  GATE_LEVELS,
  buildAiSystemPrompt,
  buildAiUserPrompt,
  buildBaselineFingerprints,
  buildHandoffPrompt,
  categorizeFinding,
  createPartIntegrationJob,
  createManualWorkOrder,
  fingerprintFinding,
  generatePatrolJobs,
  isRuleActive,
  activeGuardrailEntries,
  trimJobs,
  updateMaintenanceJob,
  REPO_KEY_RE,
};
