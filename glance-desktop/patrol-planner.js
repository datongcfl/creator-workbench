const crypto = require('node:crypto');
const { extractJsonSafe } = require('./json-extract');
const {
  SCOPES,
  PRIORITIES,
  MAX_JOBS,
  REPO_KEY_RE,
  readAccountMemory,
  readMemoryFile,
  writeMemoryFile,
} = require('./account-memory');
const { scanLocalRepository } = require('./repo-local-scanner');

const CATEGORY_LABELS = Object.freeze({
  deps: '依赖升级',
  bugfix: '修复缺陷',
  feature: '功能完善',
  hygiene: '文档/仓库卫生',
});
const ACTIVE_STATUSES = new Set(['ready', 'dispatched']);
const TERMINAL_STATUSES = new Set(['accepted', 'rejected', 'dismissed']);
const AI_MAX_JOBS = 8;
const AI_PROMPT_MAX_CHARS = 6000;
const ANTI_TOOL_GUARD =
  '只读规划硬约束：严禁调用任何工具、执行命令、读取或写入本地文件、发起网络请求或修改仓库；不得建议绕过只读边界、直接推送/合并 GitHub 或泄露密钥。';

const isRecord = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const nowIsoOf = (value) => (value instanceof Date ? value : new Date(value)).toISOString();
const hashText = (text) => crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 24);
const clip = (text, max) => String(text || '').trim().slice(0, max);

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
  if (rule.action === 'ignore') return true;
  if (rule.action === 'snooze') {
    const until = Date.parse(rule.until);
    return Number.isFinite(until) && until > nowMs;
  }
  return false;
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
  return [
    `# 维护交接单 · ${job.repoName}`,
    '',
    `- 工单：${job.title}`,
    `- 目标仓库：${job.repoName}（${job.repoKey}）`,
    `- 类别：${CATEGORY_LABELS[job.category] || job.category} · 优先级：${job.priority} · 增量：${job.delta === 'new' ? '新增' : '持续'}`,
    '',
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
    '{"jobs":[{"repoKey":"repo:123","category":"deps|bugfix|feature|hygiene","priority":"P0|P1|P2","title":"...","rationale":"...","proposedSteps":["..."],"contextSummary":"..."}]}',
    `最多输出 ${AI_MAX_JOBS} 条工单；只针对已开启托管契约且未归档的仓库；严格遵守给定的仓库红线与历史打回反馈。`,
  ].join('\n');
}

function buildAiUserPrompt({ nowIso, repoContexts, candidates, guardrails, recentRejected }) {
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

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('AI 维护规划超时')), timeoutMs);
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

function normalizeAiJobs(parsedJobs, contextsByKey, candidates) {
  const usedFingerprints = new Set();
  const candidateByRepoCategory = new Map();
  for (const candidate of candidates) {
    const key = `${candidate.repoKey}|${candidate.category}`;
    if (!candidateByRepoCategory.has(key)) candidateByRepoCategory.set(key, candidate);
  }
  const accepted = [];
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
    const matched = candidateByRepoCategory.get(`${repoKey}|${category}`) || null;
    const fingerprint = matched ? matched.fingerprint : hashText(`${repoKey}|${category}|maintenance`);
    if (usedFingerprints.has(fingerprint)) continue;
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
  return accepted;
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
    memory: suppliedMemory = null,
  } = options;
  if (!isRecord(report)) throw new Error('巡检报告无效，无法生成维护工单');
  const memory = suppliedMemory || readAccountMemory(userDataDir, accountId);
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

  let suppressedCount = 0;
  const candidates = [];
  const seenFingerprints = new Set();
  const hiddenByRule = (repoKey, category, fingerprint) =>
    rules.some((rule) => isRuleActive(rule, repoKey, category, fingerprint, nowMs));

  const addCandidate = (candidate) => {
    if (seenFingerprints.has(candidate.fingerprint)) return;
    if (hiddenByRule(candidate.repoKey, candidate.category, candidate.fingerprint)) {
      suppressedCount += 1;
      return;
    }
    seenFingerprints.add(candidate.fingerprint);
    candidates.push(candidate);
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
      const fingerprint = hashText(`${ctx.repoKey}|hygiene|dirty|${statusLines.join('|')}`);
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

  for (const candidate of candidates) {
    candidate.delta = Object.hasOwn(oldFingerprints, candidate.fingerprint) ? 'recurring' : 'new';
  }

  let finalCandidates = candidates;
  let aiUsed = false;
  let aiError = null;
  let lastAiPrompt = null;

  if (useAi) {
    if (!contexts.length) {
      aiError = '没有已开启托管契约且未归档的仓库，已回退规则工单';
    } else if (!provider) {
      aiError = '未配置默认模型或本机 CLI，已回退规则工单';
    } else if (typeof callProvider !== 'function') {
      aiError = '模型调用通道不可用，已回退规则工单';
    } else {
      try {
        const recentRejected = [...(jobStore.jobs || [])]
          .filter((job) => job.status === 'rejected')
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
          .slice(0, 5)
          .map((job) => ({ job }));
        lastAiPrompt = buildAiUserPrompt({
          nowIso,
          repoContexts: contexts,
          candidates,
          guardrails,
          recentRejected,
        });
        const raw = await withTimeout(
          Promise.resolve().then(() => callProvider(provider, buildAiSystemPrompt(), lastAiPrompt, 1400)),
          aiTimeoutMs,
        );
        const parsed = typeof raw === 'string' ? extractJsonSafe(raw) : null;
        if (!isRecord(parsed) || !Array.isArray(parsed.jobs)) {
          throw new Error('AI 返回不是约定的 JSON 工单结构');
        }
        const aiJobs = normalizeAiJobs(parsed.jobs, contextsByKey, candidates);
        if (!aiJobs.length) throw new Error('AI 未返回可用的维护工单');
        const covered = new Set(aiJobs.map((job) => `${job.repoKey}|${job.category}`));
        const merged = [...aiJobs];
        const mergeSeen = new Set(merged.map((job) => job.fingerprint));
        for (const candidate of candidates) {
          if (covered.has(`${candidate.repoKey}|${candidate.category}`)) continue;
          if (mergeSeen.has(candidate.fingerprint)) continue;
          merged.push(candidate);
          mergeSeen.add(candidate.fingerprint);
        }
        finalCandidates = merged;
        aiUsed = true;
      } catch (err) {
        aiError = `AI 维护规划失败，已回退规则工单：${err?.message || '未知错误'}`;
      }
    }
  }

  for (const candidate of finalCandidates) {
    candidate.delta = Object.hasOwn(oldFingerprints, candidate.fingerprint) ? 'recurring' : 'new';
    candidate.verifyCommands = [...(candidate.verifyCommands || [])].slice(0, 6);
  }

  const providerById = (id) => {
    if (!id) return null;
    if (typeof getProviderById === 'function') {
      try { return getProviderById(id) || null; } catch { return null; }
    }
    return (providers || []).find((item) => item && item.id === id) || null;
  };
  const assignedFor = (ctx) => {
    const preferredId = ctx.policy.preferredProviderId;
    if (preferredId) {
      const preferred = providerById(preferredId) || (provider?.id === preferredId ? provider : null);
      return { id: preferredId, name: preferred?.name || null };
    }
    if (provider) return { id: provider.id || null, name: provider.name || null };
    return { id: null, name: null };
  };

  const jobs = [...(jobStore.jobs || [])];
  const activeByFingerprint = new Map(
    jobs.filter((job) => ACTIVE_STATUSES.has(job.status)).map((job) => [job.fingerprint, job]),
  );
  let jobsChanged = false;
  for (const candidate of finalCandidates) {
    const ctx = contextsByKey.get(candidate.repoKey);
    if (!ctx) continue;
    const assigned = assignedFor(ctx);
    const appliedRules = activeGuardrailEntries(guardrails, candidate.repoKey).map((entry) => entry.rule);
    const guardrailsApplied = [...new Set(appliedRules)].slice(0, 20);
    const verifyCommands = [...ctx.policy.verifyCommands].slice(0, 6);
    const existing = activeByFingerprint.get(candidate.fingerprint);
    if (existing) {
      const brief = {
        ...existing.brief,
        guardrailsApplied,
        verifyCommands,
      };
      brief.handoffPrompt = buildHandoffPrompt({ ...existing, brief });
      const changed = JSON.stringify(brief) !== JSON.stringify(existing.brief) ||
        existing.assignedProviderId !== assigned.id ||
        existing.assignedProviderName !== assigned.name;
      if (changed) {
        const index = jobs.findIndex((job) => job.id === existing.id);
        const updated = {
          ...existing,
          assignedProviderId: assigned.id,
          assignedProviderName: assigned.name,
          brief,
          updatedAt: nowIso,
        };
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
  if (jobsChanged) {
    writeMemoryFile(userDataDir, accountId, 'jobs', { version: 1, jobs: trimmedJobs });
  }

  let baselineUpdated = false;
  let baselineCapturedAt = baseline.capturedAt || null;
  if (!report.stale && !report.sourceTruncated) {
    const nextFingerprints = { ...oldFingerprints };
    for (const candidate of finalCandidates) {
      const previous = nextFingerprints[candidate.fingerprint];
      nextFingerprints[candidate.fingerprint] = {
        firstSeenAt: previous?.firstSeenAt || nowIso,
        lastSeenAt: nowIso,
        priority: candidate.priority,
      };
    }
    const openInboxIds = (Array.isArray(report.findings) ? report.findings : [])
      .filter((finding) => finding && typeof finding.id === 'string')
      .filter((finding) => !finding.id.startsWith('p1-desc-') && !finding.id.startsWith('p2-stale-'))
      .map((finding) => clip(finding.id, 160))
      .filter(Boolean)
      .slice(0, 500);
    const nextBaseline = {
      version: 1,
      capturedAt: nowIso,
      findingFingerprints: nextFingerprints,
      openInboxIds,
    };
    writeMemoryFile(userDataDir, accountId, 'baseline', nextBaseline);
    baselineUpdated = true;
    baselineCapturedAt = nowIso;
  }

  const finalJobs = jobsChanged ? trimmedJobs : jobs;
  return {
    report,
    deltaSummary: {
      newCount: finalCandidates.filter((candidate) => candidate.delta === 'new').length,
      recurringCount: finalCandidates.filter((candidate) => candidate.delta === 'recurring').length,
      suppressedCount,
      candidateCount: finalCandidates.length,
      managedRepoCount: contexts.length,
      archivedSkippedCount,
      baselineUpdated,
      baselineCapturedAt,
    },
    jobs: finalJobs,
    aiUsed,
    providerName: provider?.name || null,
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

function updateMaintenanceJob({ userDataDir, accountId, jobId, status, feedbackNote, promoteToGuardrail = false, now = () => new Date() }) {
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
  const nowIso = nowIsoOf(now());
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
  };
}

module.exports = {
  ANTI_TOOL_GUARD,
  AI_MAX_JOBS,
  AI_PROMPT_MAX_CHARS,
  CATEGORY_LABELS,
  buildAiSystemPrompt,
  buildAiUserPrompt,
  buildHandoffPrompt,
  categorizeFinding,
  fingerprintFinding,
  generatePatrolJobs,
  isRuleActive,
  activeGuardrailEntries,
  trimJobs,
  updateMaintenanceJob,
  REPO_KEY_RE,
};
