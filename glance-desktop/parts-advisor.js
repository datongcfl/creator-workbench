const { extractJsonSafe } = require('./json-extract');
const {
  FULL_NAME_RE,
  readAccountMemory,
  isValidRepoKey,
} = require('./account-memory');
const { ANTI_TOOL_GUARD, activeGuardrailEntries } = require('./patrol-planner');
const { scanLocalRepository, dependencyOverview } = require('./repo-local-scanner');
const { redactSensitiveText } = require('./ai-trace');

const isRecord = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const clip = (text, max) => String(text || '').trim().slice(0, max);
const EVAL_MAX_CANDIDATES = 8;
const EVAL_PROMPT_MAX_CHARS = 9000;
const CLI_AI_TIMEOUT_MS = 75000;
const API_AI_TIMEOUT_MS = 45000;

function cancelledError() {
  const error = new Error('GH_ACCOUNT_CHANGED|账号已变更或工作台正在退出，已取消配件选型');
  error.code = 'GH_ACCOUNT_CHANGED';
  return error;
}

function userCancelledError() {
  const error = new Error('AI_RUN_CANCELLED|已取消本次 AI 选型');
  error.code = 'AI_RUN_CANCELLED';
  return error;
}

function isDirectAsciiTechQuery(query) {
  const text = String(query || '').trim();
  if (text.length < 2 || text.length > 80) return false;
  if (!/^[A-Za-z0-9\s._+-]+$/.test(text)) return false;
  const words = text.split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 5;
}

function dedupeLanguageTerms(text, language) {
  const clean = String(text || '').trim();
  const lang = String(language || '').trim();
  if (!clean || !lang || ['文档', '通用'].includes(lang)) return clean;
  const tokens = clean.split(/\s+/).filter(Boolean);
  const filtered = tokens.filter((token) => token.toLowerCase() !== lang.toLowerCase());
  return filtered.join(' ');
}

function normalizeBridgeItem(raw) {
  const fullName = raw.fullName.trim();
  const stars = Number.isFinite(raw.stars) ? raw.stars : 0;
  return {
    ...raw,
    fullName,
    url: typeof raw.url === 'string' ? raw.url : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    language: typeof raw.language === 'string' ? raw.language : '',
    stars,
    starsText: typeof raw.starsText === 'string' && raw.starsText ? raw.starsText : String(stars),
    updatedText: typeof raw.updatedText === 'string' ? raw.updatedText : '',
    licenseName: typeof raw.licenseName === 'string' ? raw.licenseName : '',
    safeLicense: raw.safeLicense === true,
    activeRecently: raw.activeRecently === true,
    alreadyStarred: raw.alreadyStarred === true ? true : raw.alreadyStarred === false ? false : null,
    starState: typeof raw.starState === 'string' && raw.starState ? raw.starState : 'unknown',
    difficulty: typeof raw.difficulty === 'string' && raw.difficulty
      ? raw.difficulty
      : (raw.safeLicense === true && raw.activeRecently === true ? '低' : '中'),
  };
}

function dependencyNames(dependencies) {
  const names = new Set();
  for (const raw of Array.isArray(dependencies) ? dependencies : []) {
    const text = String(raw || '').trim();
    if (!text) continue;
    let name = '';
    if (text.startsWith('@')) {
      const match = /^(@[^/\s]+\/[^@\s[\]]+)/.exec(text);
      if (match) name = match[1];
    } else {
      const match = /^([A-Za-z0-9_.-]+)/.exec(text);
      if (match) name = match[1];
    }
    if (name) names.add(name.toLowerCase());
  }
  return names;
}

function catalogView(entry) {
  if (!entry) return null;
  return {
    fullName: entry.fullName,
    stance: entry.stance,
    note: entry.note,
    tags: [...entry.tags],
    adoptedInRepos: [...entry.adoptedInRepos],
  };
}

function annotateRuleItem(item, depNames, catalogMap) {
  const entry = catalogMap.get(item.fullName.toLowerCase()) || null;
  const catalogEntry = catalogView(entry);
  const repoName = item.fullName.split('/')[1]?.toLowerCase() || '';
  const alreadyInDeps = (repoName ? depNames.has(repoName) : false) || depNames.has(`@${item.fullName.toLowerCase()}`);
  let fitReason = `${item.starsText || '0'} 星 · ${item.licenseName || '许可未核验'}${item.activeRecently ? ' · 近一年持续维护' : ' · 更新较早'}。`;
  if (alreadyInDeps) fitReason += ' 本仓库依赖中已存在同名包。';
  const caution = entry?.stance === 'avoid'
    ? (entry.note || '你此前已将该配件标为淘汰/避坑')
    : null;
  return {
    ...item,
    alreadyInDeps,
    catalogEntry,
    fitReason: clip(fitReason, 500),
    caution,
  };
}

function cleanSearchTerms(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned.length >= 2 ? cleaned : '';
}

function buildSearchSystemPrompt() {
  return [
    '你是 Creator Workbench 的 L0 只读配件选型助理。',
    ANTI_TOOL_GUARD,
    '你只能提炼用于在 GitHub 搜索公开开源配件的检索词，不能编造仓库、链接或评估结果。',
    '只输出一个 JSON 对象，不要 Markdown 代码围栏或额外说明。JSON 结构必须严格为：',
    '{"searchTerms":"..."}',
    'searchTerms 必须是 2~120 字的技术关键词，不含引号、换行或搜索操作符。',
    '不要在 searchTerms 中重复目标仓库的编程语言名（系统会自动附加语言筛选），输出 2~4 个英文核心技术词。',
  ].join('\n');
}

function buildSearchUserPrompt({ query, repoContext, repoName, deps, dependencyScan = deps ? { dependencies: deps } : null, avoidEntries }) {
  const context = isRecord(repoContext) ? repoContext : {};
  const lines = [
    `用户找配件需求：${clip(query, 120)}`,
    `目标仓库：${clip(repoName || context.name || '未指定', 160)}`,
  ];
  if (context.language && !['文档', '通用'].includes(context.language)) {
    lines.push(`主要语言：${clip(context.language, 60)}`);
  }
  if (context.description) lines.push(`仓库简介：${clip(context.description, 300)}`);
  const dependencies = dependencyOverview(dependencyScan, 20);
  lines.push(`本地依赖摘要：${dependencies.detail}：${dependencies.list}`);
  const avoidText = avoidEntries.slice(0, 15)
    .map((entry) => `${entry.fullName}${entry.note ? `（${clip(entry.note, 80)}）` : ''}`)
    .join('；');
  lines.push(`个人避坑配件（最多 15 项）：${avoidText || '无'}`);
  lines.push('请提炼 1 个用于 GitHub 公开仓库搜索的简短检索词，并严格返回 JSON。');
  return lines.join('\n');
}

function buildEvalSystemPrompt() {
  return [
    '你是 Creator Workbench 的 L0 只读配件选型助理。',
    ANTI_TOOL_GUARD,
    '只允许评估用户消息中列出的真实候选仓库；任何列表外的仓库必须忽略，绝不能编造仓库、链接、功能或许可。',
    '只输出一个 JSON 对象，不要 Markdown 代码围栏或额外说明。JSON 结构必须严格为：',
    '{"summary":"本次选型的中文结论摘要（1~2 句）","evaluations":[{"fullName":"owner/repo","fitScore":0,"fitReason":"...","caution":"...","difficulty":"低|中|高"}]}',
    'summary 可选但建议填写。fitScore 为 0~100 的整数；fitReason 说明与目标仓库技术栈/需求的适配理由；无风险时 caution 为空字符串；difficulty 可选，仅允许 低、中、高 之一。',
  ].join('\n');
}

function buildEvalUserPrompt({ query, repoContext, repoName, deps, dependencyScan = deps ? { dependencies: deps } : null, activeRules, candidates }) {
  const context = isRecord(repoContext) ? repoContext : {};
  const lines = [
    `用户找配件需求：${clip(query, 120)}`,
    `目标仓库：${clip(repoName || context.name || '未指定', 160)}`,
  ];
  if (context.language && !['文档', '通用'].includes(context.language)) {
    lines.push(`主要语言：${clip(context.language, 60)}`);
  }
  if (context.description) lines.push(`仓库简介：${clip(context.description, 300)}`);
  const dependencies = dependencyOverview(dependencyScan, 20);
  lines.push(`本地依赖摘要：${dependencies.detail}：${dependencies.list}`);
  lines.push('已应用红线（必须遵守）：');
  let ruleBudget = 2200;
  const ruleLines = [];
  for (const rawRule of activeRules.slice(0, 20)) {
    const line = `- ${clip(rawRule, 200)}`;
    if (line.length > ruleBudget) break;
    ruleBudget -= line.length;
    ruleLines.push(line);
  }
  lines.push(...(ruleLines.length ? ruleLines : ['- （暂无）']));
  const prefix = `${lines.join('\n')}\n候选公开仓库（仅可评估以下 fullName，禁止新增任何仓库）：\n[`;
  const suffix = ']\n请逐一评估以上真实候选，严格返回 JSON；列表外仓库一律不得出现。';
  const toPayload = (item, descMax = 200) => ({
    fullName: item.fullName,
    description: clip(item.description, descMax),
    language: clip(item.language, 60),
    starsText: item.starsText,
    licenseName: clip(item.licenseName, 120),
    safeLicense: item.safeLicense,
    activeRecently: item.activeRecently,
    alreadyInDeps: item.alreadyInDeps,
    catalogStance: item.catalogEntry?.stance || null,
    catalogNote: clip(item.catalogEntry?.note || '', 200),
  });
  const selected = [];
  for (const item of candidates.slice(0, EVAL_MAX_CANDIDATES)) {
    const descCandidates = [200, 120, 60, 20, 0];
    let added = false;
    for (const descMax of descCandidates) {
      const payload = toPayload(item, descMax);
      const json = JSON.stringify(payload);
      const body = selected.length ? `${selected.map((entry) => JSON.stringify(entry)).join(',')},${json}` : json;
      const prompt = `${prefix}${body}${suffix}`;
      if (prompt.length <= EVAL_PROMPT_MAX_CHARS) {
        selected.push(payload);
        added = true;
        break;
      }
    }
    if (!added) break;
  }
  const body = selected.map((entry) => JSON.stringify(entry)).join(',');
  return {
    userPrompt: `${prefix}${body}${suffix}`,
    evaluatedCount: selected.length,
  };
}

async function callAiWithTimeout(invoke, { timeoutMs, isCancelled, timeoutMessage, cancelError = cancelledError }) {
  if (typeof isCancelled === 'function' && isCancelled()) throw cancelError();
  const controller = new AbortController();
  let timer = null;
  let cancelPoll = null;
  let cancelReject = null;
  const cancelPromise = new Promise((_, reject) => { cancelReject = reject; });
  const triggerCancel = () => {
    if (typeof isCancelled !== 'function' || !isCancelled()) return;
    try { controller.abort(); } catch { /* ignore abort errors */ }
    cancelReject(cancelError());
  };
  if (typeof isCancelled === 'function') {
    triggerCancel();
    cancelPoll = setInterval(triggerCancel, 200);
  }
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(timeoutMessage));
      try { controller.abort(); } catch { /* ignore abort errors */ }
    }, timeoutMs);
  });
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => invoke(controller.signal)),
      timeoutPromise,
      cancelPromise,
    ]);
    if (typeof isCancelled === 'function' && isCancelled()) throw cancelError();
    return result;
  } catch (err) {
    if (typeof isCancelled === 'function' && isCancelled()) throw cancelError();
    throw err;
  } finally {
    clearTimeout(timer);
    if (cancelPoll) clearInterval(cancelPoll);
  }
}

async function huntPartsWithMemory(options = {}) {
  const {
    userDataDir,
    accountId,
    query: rawQuery,
    repoKey: optionRepoKey = null,
    repoContext = null,
    repoMeta = {},
    useAi = false,
    provider = null,
    callProvider = null,
    scanRepository = scanLocalRepository,
    aiTimeoutMs: optionAiTimeoutMs = null,
    isCancelled = () => false,
    signal = null,
    onStep = null,
    onTrace = null,
  } = options;
  const searchBridge = options.searchBridge || options.bridgeSearch || options.searchParts || options.fetchParts;
  const aiTimeoutMs = Number(optionAiTimeoutMs) > 0
    ? Number(optionAiTimeoutMs)
    : (provider?.kind === 'cli' ? CLI_AI_TIMEOUT_MS : API_AI_TIMEOUT_MS);
  const accountCancelled = () => typeof isCancelled === 'function' && Boolean(isCancelled());
  const externalAborted = () => Boolean(signal && signal.aborted);
  const anyCancelled = () => accountCancelled() || externalAborted();
  const cancelErrorFor = () => (accountCancelled() ? cancelledError() : userCancelledError());
  const checkCancelled = () => {
    if (anyCancelled()) throw cancelErrorFor();
  };
  checkCancelled();
  const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
  if (!query) throw new Error('请输入要找的配件关键词');
  if (query.length > 120) throw new Error('搜索关键词不能超过 120 字');
  if (typeof searchBridge !== 'function') throw new Error('配件搜索桥接不可用');
  const context = isRecord(repoContext) ? repoContext : {};
  const repoKey = optionRepoKey ?? context.repoKey ?? null;
  if (repoKey !== null && !isValidRepoKey(repoKey)) throw new Error('目标仓库 ID 无效');

  const memory = readAccountMemory(userDataDir, accountId);
  const catalogItems = memory.parts?.items || [];
  const catalogMap = new Map(catalogItems.map((item) => [item.fullName.toLowerCase(), item]));
  const guardrails = memory.guardrails || { global: [], byRepo: {} };
  const activeRules = [...new Set(
    (repoKey ? activeGuardrailEntries(guardrails, repoKey) : activeGuardrailEntries(guardrails, null))
      .map((entry) => entry.rule),
  )].slice(0, 20);
  const avoidEntries = catalogItems.filter((item) => item.stance === 'avoid');

  let scan = isRecord(context.scan) ? context.scan : null;
  let localScanError = null;
  const meta = repoKey && isRecord(repoMeta?.[repoKey]) ? repoMeta[repoKey] : {};
  const localPath = typeof meta.localPath === 'string'
    ? meta.localPath.trim()
    : (typeof context.localPath === 'string' ? context.localPath.trim() : '');
  if (!scan && localPath && typeof scanRepository === 'function') {
    try {
      scan = await scanRepository(localPath);
    } catch (err) {
      localScanError = err?.message || '本地仓库只读扫描失败';
    }
  }
  checkCancelled();
  const deps = Array.isArray(scan?.dependencies) ? scan.dependencies : [];
  const depNames = dependencyNames(deps);
  const manifests = Array.isArray(scan?.manifests) && scan.manifests.length
    ? scan.manifests.join('、')
    : '本地清单';
  const localSummary = dependencyOverview(scan, 40);
  const localLabel = localSummary.total === null ? localSummary.label : `${localSummary.total} 项依赖`;
  const localContextSummary = scan ? `已参考 ${manifests}（${localLabel}）` : null;

  let searchTerms = '';
  let aiError = null;
  let aiUsed = false;
  let aiSummary = null;
  let aiRawReply = null;
  let aiDurationMs = 0;
  let aiTraceId = null;
  let evaluatedCount = 0;
  const directAsciiQuery = isDirectAsciiTechQuery(query);
  const providerName = provider?.name || null;
  const providerKind = provider ? (provider.kind === 'cli' ? 'cli' : 'api') : null;
  const traceBase = {
    accountId: accountId ?? null,
    repoKey: repoKey || null,
    repoName: clip(context.name || meta.name || '', 160),
    providerId: provider?.id || null,
    providerName,
    providerKind,
    providerTarget: provider
      ? (provider.kind === 'cli'
          ? [provider.command || '', ...(Array.isArray(provider.args) ? provider.args : [])].join(' ').trim()
          : [provider.baseUrl || '', provider.model || ''].filter(Boolean).join(' / '))
      : '',
  };
  const emitTrace = async (payload) => {
    if (typeof onTrace !== 'function') return null;
    try {
      const result = await onTrace({ ...traceBase, ...payload });
      const id = typeof result === 'string' ? result : result?.id;
      if (typeof id === 'string' && id) aiTraceId = id;
      return id || null;
    } catch {
      return null;
    }
  };
  const announceStep = async (label) => {
    if (typeof onStep !== 'function') return;
    try { await onStep(label); } catch { /* UI progress must never break analysis. */ }
  };

  if (useAi && (!provider || typeof callProvider !== 'function')) {
    aiError = !provider
      ? '未配置默认模型或本机 CLI，已回退规则检索'
      : '模型调用通道不可用，已回退规则检索';
    const nowIso = new Date().toISOString();
    await emitTrace({
      taskType: 'parts_search_terms',
      taskLabel: '步骤 1/2：提炼 GitHub 检索词',
      status: 'fallback',
      startedAt: nowIso,
      finishedAt: nowIso,
      durationMs: 0,
      systemPromptPreview: '',
      inputSummary: '',
      rawOutput: '',
      stderrPreview: '',
      parsedSummary: '',
      error: aiError,
    });
  } else if (useAi && !directAsciiQuery) {
    {
      await announceStep('步骤 1/2：提炼 GitHub 检索词');
      const startedMs = Date.now();
      const startedAt = new Date(startedMs).toISOString();
      const systemPrompt = buildSearchSystemPrompt();
      const userPrompt = buildSearchUserPrompt({
        query,
        repoContext: context,
        repoName: context.name || '',
        dependencyScan: scan,
        avoidEntries,
      });
      let rawText = '';
      let stderrPreview = '';
      let traceStatus = 'ok';
      let traceError = null;
      let parsedSummary = '';
      let parseFailure = false;
      try {
        const raw = await callAiWithTimeout(
          (callSignal) => callProvider(provider, systemPrompt, userPrompt, 300, callSignal),
          { timeoutMs: aiTimeoutMs, isCancelled: anyCancelled, cancelError: cancelErrorFor, timeoutMessage: 'AI 配件检索词提炼超时' },
        );
        checkCancelled();
        rawText = typeof raw === 'string' ? raw : '';
        const parsed = typeof raw === 'string' ? extractJsonSafe(raw) : null;
        if (!isRecord(parsed)) {
          parseFailure = true;
          throw new Error('AI 返回不是约定的 JSON 检索词结构');
        }
        searchTerms = dedupeLanguageTerms(cleanSearchTerms(parsed.searchTerms), context.language);
        if (!searchTerms) {
          parseFailure = true;
          throw new Error('AI 未返回有效检索词');
        }
        parsedSummary = clip(`检索词: ${searchTerms}`, 500);
      } catch (err) {
        const cancelled = anyCancelled() || err?.code === 'GH_ACCOUNT_CHANGED' || err?.code === 'AI_RUN_CANCELLED';
        traceStatus = cancelled ? 'aborted' : (parseFailure ? 'fallback' : 'error');
        if (!rawText && typeof err?.rawOutput === 'string') rawText = err.rawOutput;
        stderrPreview = typeof err?.stderrPreview === 'string' ? err.stderrPreview : '';
        traceError = cancelled ? '已中止本轮调用' : (err?.message || '未知错误');
        aiError = `AI 选型增强失败，已回退规则检索：${traceError}`;
        searchTerms = '';
        aiRawReply = rawText ? redactSensitiveText(rawText, 1200) : null;
        parsedSummary = aiRawReply ? clip(`已回退规则检索；模型原话：${redactSensitiveText(rawText, 300)}`, 500) : '';
      } finally {
        aiDurationMs += Date.now() - startedMs;
        await emitTrace({
          taskType: 'parts_search_terms',
          taskLabel: '步骤 1/2：提炼 GitHub 检索词',
          status: traceStatus,
          startedAt,
          finishedAt: new Date().toISOString(),
          durationMs: Date.now() - startedMs,
          systemPromptPreview: systemPrompt,
          inputSummary: userPrompt,
          rawOutput: rawText,
          stderrPreview,
          parsedSummary,
          error: traceError,
        });
      }
      if (traceStatus === 'aborted') throw cancelErrorFor();
    }
  } else if (useAi) {
    searchTerms = dedupeLanguageTerms(cleanSearchTerms(query), context.language);
  }

  const runSearch = async (terms) => {
    checkCancelled();
    const payload = { query, searchTerms: terms };
    if (context.language && !['文档', '通用'].includes(context.language)) payload.language = context.language;
    const result = await searchBridge(payload);
    checkCancelled();
    if (!isRecord(result) || typeof result.effectiveQuery !== 'string' || !Array.isArray(result.items)) {
      throw new Error('配件搜索返回数据格式错误');
    }
    return result;
  };

  let searchResult = await runSearch(searchTerms);
  if (useAi && !aiError && provider && typeof callProvider === 'function' && searchTerms && searchResult.items.length === 0) {
    searchResult = await runSearch('');
  }
  checkCancelled();

  const bridgeItems = [];
  const bridgeMap = new Map();
  for (const raw of searchResult.items) {
    if (!isRecord(raw)) continue;
    const fullName = typeof raw.fullName === 'string' ? raw.fullName.trim() : '';
    if (fullName.length < 3 || fullName.length > 160 || !FULL_NAME_RE.test(fullName)) continue;
    const key = fullName.toLowerCase();
    if (bridgeMap.has(key)) continue;
    const item = normalizeBridgeItem({ ...raw, fullName });
    bridgeItems.push(item);
    bridgeMap.set(key, item);
  }

  let annotated = bridgeItems.map((item) => annotateRuleItem(item, depNames, catalogMap));

  if (useAi && !aiError && provider && typeof callProvider === 'function' && annotated.length > 0) {
    const systemPrompt = buildEvalSystemPrompt();
    const evalPrompt = buildEvalUserPrompt({
      query,
      repoContext: context,
      repoName: context.name || '',
      dependencyScan: scan,
      activeRules,
      candidates: annotated,
    });
    const userPrompt = evalPrompt.userPrompt;
    evaluatedCount = evalPrompt.evaluatedCount;
    const stepPrefix = directAsciiQuery ? '步骤 1/1' : '步骤 2/2';
    const stepLabel = evaluatedCount < annotated.length
      ? `${stepPrefix}：结合本地依赖评估前 ${evaluatedCount} 个候选（共 ${annotated.length} 个）`
      : `${stepPrefix}：结合本地依赖评估 ${evaluatedCount} 个候选`;
    await announceStep(stepLabel);
    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    let rawText = '';
    let stderrPreview = '';
    let traceStatus = 'ok';
    let traceError = null;
    let parsedSummary = '';
    let parseFailure = false;
    try {
      const raw = await callAiWithTimeout(
        (callSignal) => callProvider(provider, systemPrompt, userPrompt, 1500, callSignal),
        { timeoutMs: aiTimeoutMs, isCancelled: anyCancelled, cancelError: cancelErrorFor, timeoutMessage: 'AI 配件适配评估超时' },
      );
      checkCancelled();
      rawText = typeof raw === 'string' ? raw : '';
      const parsed = typeof raw === 'string' ? extractJsonSafe(raw) : null;
      if (!isRecord(parsed) || !Array.isArray(parsed.evaluations)) {
        parseFailure = true;
        throw new Error('AI 返回不是约定的 JSON 评估结构');
      }
      const evalMap = new Map();
      for (const evaluation of parsed.evaluations) {
        if (!isRecord(evaluation)) continue;
        const fullName = typeof evaluation.fullName === 'string' ? evaluation.fullName.trim() : '';
        const key = fullName.toLowerCase();
        if (!fullName || !bridgeMap.has(key) || evalMap.has(key)) continue;
        const score = Number(evaluation.fitScore);
        if (!Number.isFinite(score)) continue;
        const fitScore = Math.max(0, Math.min(100, Math.round(score)));
        const fitReason = typeof evaluation.fitReason === 'string' && evaluation.fitReason.trim()
          ? clip(evaluation.fitReason, 500)
          : '';
        const caution = typeof evaluation.caution === 'string' && evaluation.caution.trim()
          ? clip(evaluation.caution, 300)
          : '';
        const rawDifficulty = typeof evaluation.difficulty === 'string' ? evaluation.difficulty.trim() : '';
        const difficulty = ['低', '中', '高'].includes(rawDifficulty) ? rawDifficulty : null;
        evalMap.set(key, { fitScore, fitReason, caution, difficulty });
      }
      if (!evalMap.size) {
        parseFailure = true;
        throw new Error('AI 未返回可用的配件评估');
      }
      annotated = annotated.map((item) => {
        const evaluation = evalMap.get(item.fullName.toLowerCase());
        if (!evaluation) return item;
        return {
          ...item,
          fitScore: evaluation.fitScore,
          fitReason: evaluation.fitReason || item.fitReason,
          caution: evaluation.caution || item.caution,
          ...(evaluation.difficulty ? { difficulty: evaluation.difficulty } : {}),
        };
      });
      aiUsed = true;
      aiRawReply = null;
      aiSummary = typeof parsed.summary === 'string' && parsed.summary.trim()
        ? clip(parsed.summary, 1000)
        : null;
      parsedSummary = clip(
        `已评估 ${evalMap.size} 个候选${aiSummary ? `：${aiSummary}` : ''}`,
        500,
      );
    } catch (err) {
      const cancelled = anyCancelled() || err?.code === 'GH_ACCOUNT_CHANGED' || err?.code === 'AI_RUN_CANCELLED';
      traceStatus = cancelled ? 'aborted' : (parseFailure ? 'fallback' : 'error');
      if (!rawText && typeof err?.rawOutput === 'string') rawText = err.rawOutput;
      stderrPreview = typeof err?.stderrPreview === 'string' ? err.stderrPreview : '';
      traceError = cancelled ? '已中止本轮调用' : (err?.message || '未知错误');
      aiError = `AI 选型增强失败，已回退规则标注：${traceError}`;
      aiRawReply = rawText ? redactSensitiveText(rawText, 1200) : null;
      parsedSummary = aiRawReply
        ? clip(`已回退规则标注；模型原话：${redactSensitiveText(rawText, 300)}`, 500)
        : '';
    } finally {
      aiDurationMs += Date.now() - startedMs;
      await emitTrace({
        taskType: 'parts_eval',
        taskLabel: stepLabel,
        status: traceStatus,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startedMs,
        systemPromptPreview: systemPrompt,
        inputSummary: userPrompt,
        rawOutput: rawText,
        stderrPreview,
        parsedSummary,
        error: traceError,
      });
    }
    if (traceStatus === 'aborted') throw cancelErrorFor();
  }

  const tierOf = (item) => {
    const stance = item.catalogEntry?.stance;
    if (stance === 'preferred') return 0;
    if (stance === 'avoid') return 2;
    return 1;
  };
  annotated = annotated
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const tier = tierOf(a.item) - tierOf(b.item);
      if (tier !== 0) return tier;
      if (aiUsed) {
        const scoreA = typeof a.item.fitScore === 'number' ? a.item.fitScore : -1;
        const scoreB = typeof b.item.fitScore === 'number' ? b.item.fitScore : -1;
        if (scoreA !== scoreB) return scoreB - scoreA;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.item);

  return {
    mode: aiUsed ? 'ai' : 'rule',
    providerId: provider?.id || null,
    providerName,
    providerKind,
    aiSummary,
    aiRawReply,
    durationMs: aiDurationMs,
    traceId: aiTraceId,
    evaluatedCount,
    aiError,
    scope: { query, repoKey: repoKey || null },
    effectiveQuery: searchResult.effectiveQuery || searchTerms || query,
    localContextSummary,
    ...(localScanError ? { localScanError } : {}),
    stale: searchResult.stale === true,
    partial: searchResult.partial === true,
    truncated: searchResult.truncated === true,
    truncationWarning: typeof searchResult.truncationWarning === 'string' ? searchResult.truncationWarning : null,
    items: annotated,
  };
}

module.exports = {
  huntPartsWithMemory,
  dependencyNames,
  cleanSearchTerms,
  buildEvalUserPrompt,
  buildSearchSystemPrompt,
  buildSearchUserPrompt,
  isDirectAsciiTechQuery,
  dedupeLanguageTerms,
  EVAL_MAX_CANDIDATES,
  EVAL_PROMPT_MAX_CHARS,
  CLI_AI_TIMEOUT_MS,
  API_AI_TIMEOUT_MS,
};
