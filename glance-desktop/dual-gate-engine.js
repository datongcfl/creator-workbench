const fs = require('fs');
const path = require('path');

const ANTI_TOOL_GUARD =
  '严禁执行任何 shell 命令、读取本地磁盘文件或调用外部工具，只基于下方提供的上下文摘要直接回复。';

const GATE_DOMAIN_PACKS = [
  {
    id: 'github',
    name: 'GitHub 开发',
    isDefault: true,
    desc: '自动打包仓库结构/提交或 PR Diff，输出可转 Issue / 返工的决议卡',
    roles: ['架构守门员', '红队挑刺官', '工程实用官'],
    chairRole: '主 Agent 裁判',
    preActions: ['转成 GitHub Issue', '复制交接指令', '写入仓库备忘'],
    postActions: ['复制返工指令', '打开 PR/Issue 页面', '写入仓库备忘'],
  },
  {
    id: 'video',
    name: '视频制作（通用插槽）',
    isDefault: false,
    desc: '粘贴口播稿、分镜或成片自检记录，过前门选题与后门发布把关',
    roles: ['留存导演', '挑刺观众', '平台合规官'],
    chairRole: '主 Agent 制片',
    preActions: ['复制改稿指令', '保存把关记录'],
    postActions: ['复制微调指令', '保存把关记录'],
  },
  {
    id: 'creative',
    name: '文创与产品（通用插槽）',
    isDefault: false,
    desc: '粘贴产品定位、结构材质或 BOM 成本单，交叉核查工艺与预算风险',
    roles: ['工业设计', '供应链成本', '用户挑刺官'],
    chairRole: '主 Agent 立项裁判',
    preActions: ['复制改版指令', '保存把关记录'],
    postActions: ['复制返工指令', '保存把关记录'],
  },
];

function extractJsonSafe(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    } catch {
      return null;
    }
  }
  return null;
}

function summarizePlainText(raw, maxItems = 3) {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter(Boolean);
  if (lines.length === 0) return ['模型未返回有效内容'];
  return lines.slice(0, maxItems).map((l) => l.slice(0, 160));
}

function formatProviderTag(provider) {
  if (!provider) return { id: '', name: '未配置', kind: 'api', costLabel: '未知' };
  const isCli = provider.kind === 'cli';
  return {
    id: provider.id,
    name: provider.name || provider.command || provider.model || '未命名',
    kind: isCli ? 'cli' : 'api',
    costLabel: isCli ? '本机 CLI · 0 额外费' : '云端 API',
  };
}

function enforceVerdictInvariant({ reviewers, synthesis, rawChairText }) {
  const failedCount = reviewers.filter((r) => !r.ok).length;
  const rejectCount = reviewers.filter((r) => r.stance === 'reject').length;

  let verdict = ['pass', 'conditional', 'block'].includes(synthesis?.verdict)
    ? synthesis.verdict
    : 'conditional';

  let verdictLabel = synthesis?.verdictLabel
    ? String(synthesis.verdictLabel).slice(0, 24)
    : !synthesis && rawChairText
      ? '已输出原话 · 待复核'
      : verdict === 'pass'
        ? '放行'
        : verdict === 'block'
          ? '建议打回'
          : '有条件放行';

  if (rejectCount > 0 && verdict === 'pass') {
    verdict = 'block';
    verdictLabel = '存在反对意见 · 需修改';
  } else if ((failedCount > 0 || !synthesis) && verdict === 'pass') {
    verdict = 'conditional';
    verdictLabel = !synthesis && rawChairText ? '已输出原话 · 待复核' : '审查未完整 · 需复核';
  }

  return { verdict, verdictLabel, failedCount, rejectCount };
}

class DualGateEngine {
  constructor(userDataDir, agentEngine, bridgeBase = 'http://127.0.0.1:4782') {
    this.userDataDir = userDataDir;
    this.agentEngine = agentEngine;
    this.bridgeBase = bridgeBase;
    this.historyPath = path.join(userDataDir, 'gate-history.json');
    this.activeRun = null;
  }

  readHistory() {
    try {
      const raw = fs.readFileSync(this.historyPath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  writeHistory(list) {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    const trimmed = Array.isArray(list) ? list.slice(0, 30) : [];
    fs.writeFileSync(this.historyPath, JSON.stringify(trimmed, null, 2), 'utf8');
    return trimmed;
  }

  getConfig() {
    return {
      packs: GATE_DOMAIN_PACKS,
      history: this.readHistory(),
      activeRunId: this.activeRun?.runId || null,
    };
  }

  saveDecision(recordId, disputeChoice) {
    const list = this.readHistory();
    const idx = list.findIndex((r) => r.id === recordId);
    if (idx >= 0) {
      list[idx] = {
        ...list[idx],
        disputeChoice: ['a', 'b', 'hold'].includes(disputeChoice) ? disputeChoice : null,
      };
      this.writeHistory(list);
    }
    return this.readHistory();
  }

  deleteHistory(recordId) {
    const list = this.readHistory().filter((r) => r.id !== recordId);
    return this.writeHistory(list);
  }

  abortRun(runId) {
    if (!this.activeRun) return { ok: false };
    if (runId && this.activeRun.runId !== runId) return { ok: false };
    try {
      this.activeRun.controller.abort();
    } catch {
      // Ignore abort error
    }
    return { ok: true, abortedRunId: this.activeRun.runId };
  }

  resolveDistinctAssignments(pack, leadProvider, reviewerIds) {
    const cfg = this.agentEngine.readModelsConfig();
    const allProviders = cfg.providers || [];
    const roles = pack.roles || ['架构守门员', '红队挑刺官', '工程实用官'];

    const picked = [];
    for (const id of Array.isArray(reviewerIds) ? reviewerIds : []) {
      const p = allProviders.find((x) => x.id === id);
      if (p && !picked.some((x) => x.id === p.id)) {
        picked.push(p);
      }
    }
    if (picked.length === 0) {
      for (const p of allProviders) {
        if (!picked.some((x) => x.id === p.id)) picked.push(p);
      }
    }
    if (picked.length === 0) {
      picked.push(leadProvider);
    }

    // Prefer providers distinct from leadProvider first; never duplicate the same provider across seats
    const diversePool = [
      ...picked.filter((p) => p.id !== leadProvider.id),
      ...picked.filter((p) => p.id === leadProvider.id),
    ].slice(0, roles.length);

    return diversePool.map((provider, idx) => ({
      role: roles[idx] || `评审席 ${idx + 1}`,
      provider,
    }));
  }

  async runSingleEngineGate({
    runId,
    pack,
    gate,
    gateLabel,
    topic,
    contextText,
    leadProvider,
    params,
    signal,
    emit,
  }) {
    const leadTag = formatProviderTag(leadProvider);
    const roles = pack.roles || ['架构守门员', '红队挑刺官', '工程实用官'];

    emit('round1', `单引擎省额模式：正在由 ${leadTag.name} 1 次完成多视角把关…`);

    const systemPrompt = [
      ANTI_TOOL_GUARD,
      `你是「${pack.name} · ${gateLabel}」的单引擎多视角把关官，需在本次回复中同时站在【${roles.join('、')}】三个立场独立审查，再以【${pack.chairRole}】收口。`,
      '请严格只输出 1 个精简 JSON 对象（总字数控制在 600 字内）：',
      `{"reviewers":[{"role":"${roles[0]}","stance":"approve|warn|reject","bullets":["要点1","要点2"],"keyConcern":"最担心的1点"},{"role":"${roles[1]}","stance":"approve|warn|reject","bullets":["要点1","要点2"],"keyConcern":"最担心的1点"},{"role":"${roles[2]}","stance":"approve|warn|reject","bullets":["要点1","要点2"],"keyConcern":"最担心的1点"}],"dispute":{"hasDispute":false,"title":"如有分歧写1句核心矛盾，无分歧留空","sideALabel":"","sideA":"","sideBLabel":"","sideB":""},"verdict":"pass|conditional|block","verdictLabel":"放行|有条件放行|存在分歧·需拍板|建议打回","consensus":"1-2句核心共识","tradeoff":"1句关键取舍","steps":["步骤1","步骤2","步骤3"],"handoffPrompt":"可直接发给执行 AI 的中文交接指令"}`,
    ].join('\n');

    const userPrompt = [
      `把关阶段：${gateLabel}`,
      `议题/目标：\n${topic}`,
      contextText ? `已装填材料上下文：\n${String(contextText).slice(0, 3500)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    let raw = '';
    let callError = null;
    try {
      raw = await this.agentEngine.callProvider(
        leadProvider,
        systemPrompt,
        userPrompt,
        1400,
        signal,
      );
    } catch (err) {
      if (signal?.aborted || /已中止/.test(err?.message || '')) {
        throw err;
      }
      callError = err?.message || '模型调用失败';
    }

    const parsed = raw ? extractJsonSafe(raw) : null;

    let reviewers;
    if (callError) {
      reviewers = [
        {
          role: pack.chairRole,
          providerName: leadTag.name,
          providerKind: leadTag.kind,
          costLabel: leadTag.costLabel,
          stance: 'warn',
          bullets: [`调用失败：${callError}`],
          keyConcern: '单引擎把关未能返回结果',
          rawText: '',
          ok: false,
          error: callError,
        },
      ];
    } else if (parsed && Array.isArray(parsed.reviewers) && parsed.reviewers.length > 0) {
      reviewers = parsed.reviewers.slice(0, 3).map((r, i) => ({
        role: String(r.role || roles[i] || `视角 ${i + 1}`),
        providerName: leadTag.name,
        providerKind: leadTag.kind,
        costLabel: '单引擎 1 次合并',
        stance: ['approve', 'warn', 'reject'].includes(r.stance) ? r.stance : 'warn',
        bullets:
          Array.isArray(r.bullets) && r.bullets.length > 0
            ? r.bullets.map((b) => String(b).slice(0, 140)).slice(0, 3)
            : ['已给出评审意见'],
        keyConcern: r.keyConcern ? String(r.keyConcern).slice(0, 100) : '',
        rawText: raw.slice(0, 1200),
        ok: true,
      }));
    } else {
      // Zero-empty-card fallback: preserve raw plain-text reply cleanly
      const fallbackLines = summarizePlainText(raw, 3);
      reviewers = [
        {
          role: `${pack.chairRole}（原文直出）`,
          providerName: leadTag.name,
          providerKind: leadTag.kind,
          costLabel: '单引擎 1 次合并',
          stance: 'warn',
          bullets: fallbackLines,
          keyConcern: '模型未返回严格 JSON，已完整保留原始答复供人工审阅',
          rawText: raw.slice(0, 1600),
          ok: true,
        },
      ];
    }

    const dispute =
      parsed?.dispute && parsed.dispute.hasDispute && parsed.dispute.title
        ? {
            hasDispute: true,
            title: String(parsed.dispute.title).slice(0, 80),
            sideALabel: String(parsed.dispute.sideALabel || roles[0] || '甲方').slice(0, 40),
            sideA: String(parsed.dispute.sideA || '').slice(0, 160),
            sideBLabel: String(parsed.dispute.sideBLabel || roles[1] || '红队').slice(0, 40),
            sideB: String(parsed.dispute.sideB || '').slice(0, 160),
            reviewerName: leadTag.name,
          }
        : null;

    const { verdict, verdictLabel, failedCount } = enforceVerdictInvariant({
      reviewers,
      synthesis: parsed,
      rawChairText: raw,
    });

    const fallbackConsensus = raw
      ? summarizePlainText(raw, 2).join('；').slice(0, 200)
      : `单引擎调用失败：${callError || '未知错误'}`;

    const rawTradeoff = parsed?.tradeoff
      ? String(parsed.tradeoff).slice(0, 200)
      : '单引擎 1 次合并完成多视角初筛，重要改动建议复核后动手。';
    const tradeoff =
      failedCount > 0
        ? `${rawTradeoff}（注意：模型调用失败，不可视为通过）`.slice(0, 220)
        : rawTradeoff;

    emit('done', callError ? '把关未完成（已保留错误说明）' : '单引擎 1 次合并把关完成');

    const record = {
      id: runId,
      createdAt: new Date().toISOString(),
      domainPack: pack.id,
      domainName: pack.name,
      gate,
      gateLabel,
      mode: 'single',
      enableRound2: false,
      targetRepo: params?.targetRepo ? String(params.targetRepo) : '',
      targetInboxItem: params?.targetInboxItem || null,
      topic,
      leadProviderName: leadTag.name,
      leadProviderKind: leadTag.kind,
      reviewers,
      dispute,
      disputeChoice: null,
      verdict,
      verdictLabel,
      consensus: String(parsed?.consensus || fallbackConsensus).slice(0, 200),
      tradeoff,
      steps:
        Array.isArray(parsed?.steps) && parsed.steps.length > 0
          ? parsed.steps.map((s) => String(s).slice(0, 140)).slice(0, 4)
          : ['核对上方模型原话要点', '确认风险后交由执行 AI 落地', '完成后走后门复核'],
      handoffPrompt: String(
        parsed?.handoffPrompt ||
          (raw
            ? `请参考以下把关原话执行（${pack.name} · ${gateLabel}）：\n议题：${topic}\n\n${raw.slice(0, 1200)}`
            : `把关未成功完成（${callError || '调用失败'}），请先排查接入配置后再执行。`),
      ).slice(0, 1600),
    };

    const nextHistory = [record, ...this.readHistory()];
    this.writeHistory(nextHistory);
    return record;
  }

  async runSingleReviewer({ assignment, gateLabel, pack, topic, contextText, signal }) {
    const tag = formatProviderTag(assignment.provider);
    const systemPrompt = [
      ANTI_TOOL_GUARD,
      `你正在参与「${pack.name}」的${gateLabel}独立评审，你的唯一职责角色是：【${assignment.role}】。`,
      '请保持独立、客观、不迎合，只从你的专业视角找风险、盲区或可行性问题。',
      '严格只输出 JSON（不要附加多余解释）：',
      '{"stance":"approve|warn|reject","bullets":["核心观点1（不超过80字）","核心观点2（不超过80字）"],"keyConcern":"最需要警惕的1个点（不超过50字）"}',
    ].join('\n');

    const userPrompt = [
      `把关阶段：${gateLabel}`,
      `议题/目标：\n${topic}`,
      contextText ? `已装填材料上下文：\n${String(contextText).slice(0, 3500)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      const raw = await this.agentEngine.callProvider(
        assignment.provider,
        systemPrompt,
        userPrompt,
        700,
        signal,
      );
      const parsed = extractJsonSafe(raw);
      if (parsed && Array.isArray(parsed.bullets)) {
        return {
          role: assignment.role,
          providerName: tag.name,
          providerKind: tag.kind,
          costLabel: tag.costLabel,
          stance: ['approve', 'warn', 'reject'].includes(parsed.stance) ? parsed.stance : 'warn',
          bullets: parsed.bullets.map((b) => String(b).slice(0, 140)).slice(0, 3),
          keyConcern: parsed.keyConcern ? String(parsed.keyConcern).slice(0, 100) : '',
          rawText: raw.slice(0, 1200),
          ok: true,
        };
      }
      return {
        role: assignment.role,
        providerName: tag.name,
        providerKind: tag.kind,
        costLabel: tag.costLabel,
        stance: 'warn',
        bullets: summarizePlainText(raw, 2),
        keyConcern: '',
        rawText: raw.slice(0, 1200),
        ok: true,
      };
    } catch (err) {
      if (signal?.aborted || /已中止/.test(err?.message || '')) {
        throw err;
      }
      return {
        role: assignment.role,
        providerName: tag.name,
        providerKind: tag.kind,
        costLabel: tag.costLabel,
        stance: 'warn',
        bullets: [`调用失败：${err?.message || '未知错误'}`],
        keyConcern: '该席位未能成功返回结果',
        rawText: '',
        ok: false,
        error: err?.message || '调用失败',
      };
    }
  }

  async runGate(params, onProgress) {
    if (this.activeRun) {
      throw new Error('当前已有把关任务正在执行，请等待完成或先点击「随时中止」');
    }

    const pack = GATE_DOMAIN_PACKS.find((p) => p.id === params?.domainPack) || GATE_DOMAIN_PACKS[0];
    const gate = params?.gate === 'post' ? 'post' : 'pre';
    const gateLabel = gate === 'pre' ? '前门 · 方案准入' : '后门 · 交付复核';
    const requestedMode = params?.mode === 'single' ? 'single' : 'cross';
    const enableRound2 = Boolean(params?.enableRound2);
    const topic = String(params?.topic || '').trim();
    const contextText = String(params?.contextText || '').trim();

    if (!topic) {
      throw new Error('请先输入本次把关议题或核查目标');
    }

    const leadProvider =
      this.agentEngine.getProviderById(params?.leadProviderId) || this.agentEngine.getActiveProvider();
    if (!leadProvider) {
      throw new Error('请先在「接入」页配置至少 1 个本机 CLI 或模型 API，再发起双门把关');
    }

    const assignments = this.resolveDistinctAssignments(pack, leadProvider, params?.reviewerProviderIds);
    const hasDistinctCross =
      assignments.length >= 2 ||
      (assignments.length === 1 && assignments[0].provider.id !== leadProvider.id);
    const useSingleConsolidation = requestedMode === 'single' || !hasDistinctCross;

    const runId = `gate_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const controller = new AbortController();
    this.activeRun = { runId, controller };

    const totalSteps = useSingleConsolidation ? 1 : assignments.length + (enableRound2 ? 2 : 1);
    let completedSteps = 0;
    const reviewerResults = [];

    const emit = (stage, statusText) => {
      if (typeof onProgress === 'function') {
        if (stage === 'done') completedSteps = totalSteps;
        onProgress({
          runId,
          stage,
          statusText,
          completedSteps,
          totalSteps,
          reviewerResults: [...reviewerResults],
        });
      }
    };

    try {
      if (useSingleConsolidation) {
        return await this.runSingleEngineGate({
          runId,
          pack,
          gate,
          gateLabel,
          topic,
          contextText,
          leadProvider,
          params,
          signal: controller.signal,
          emit,
        });
      }

      emit('round1', `第 1 轮：正在调度 ${assignments.length} 家独立引擎交叉审阅…`);

      // Schedule API reviewers in parallel, and CLI reviewers sequentially so Windows stays responsive
      const apiTasks = [];
      const cliTasks = [];
      assignments.forEach((assignment, idx) => {
        if (assignment.provider.kind === 'cli') {
          cliTasks.push({ assignment, idx });
        } else {
          apiTasks.push({ assignment, idx });
        }
      });

      const orderedResults = new Array(assignments.length);

      const apiPromise = Promise.all(
        apiTasks.map(async ({ assignment, idx }) => {
          const res = await this.runSingleReviewer({
            assignment,
            gateLabel,
            pack,
            topic,
            contextText,
            signal: controller.signal,
          });
          orderedResults[idx] = res;
          reviewerResults.push(res);
          completedSteps += 1;
          emit('round1', `已完成：${assignment.role}（${res.providerName}）`);
        }),
      );

      const cliPromise = (async () => {
        for (const { assignment, idx } of cliTasks) {
          if (controller.signal.aborted) break;
          emit('round1', `正在调用本机 CLI：${assignment.role}（${assignment.provider.name}）…`);
          const res = await this.runSingleReviewer({
            assignment,
            gateLabel,
            pack,
            topic,
            contextText,
            signal: controller.signal,
          });
          orderedResults[idx] = res;
          reviewerResults.push(res);
          completedSteps += 1;
          emit('round1', `已完成：${assignment.role}（${assignment.providerName}）`);
        }
      })();

      await Promise.all([apiPromise, cliPromise]);

      if (controller.signal.aborted) {
        throw new Error('已中止本轮把关');
      }

      const finalReviewers = orderedResults.filter(Boolean);
      const round1Summary = finalReviewers
        .map(
          (r) =>
            `【${r.role} | ${r.providerName} | 立场:${r.stance}】\n- ${r.bullets.join('\n- ')}${r.keyConcern ? `\n最担心：${r.keyConcern}` : ''}`,
        )
        .join('\n\n');

      let dispute = null;
      if (enableRound2) {
        const redTeamAssignment =
          assignments.find((a) => a.provider.id !== leadProvider.id) || assignments[0];
        const redTag = formatProviderTag(redTeamAssignment.provider);
        emit('round2', `第 2 轮：${redTag.name} 正在交叉对比各家分歧点…`);

        const r2System = [
          ANTI_TOOL_GUARD,
          '你是第 2 轮交叉找分歧官。请对比第 1 轮各方原始意见，找出最核心的矛盾或盲区。',
          '严格只输出 JSON：',
          '{"hasDispute":true,"title":"核心分歧一句话（不超过40字）","sideALabel":"一方角色与模型","sideA":"甲方核心主张（不超过70字）","sideBLabel":"另一方角色与模型","sideB":"红队反对或补充主张（不超过70字）"}',
          '如果各方高度一致没有分歧，请设 "hasDispute":false 并简述唯一需要注意的细节。',
        ].join('\n');

        try {
          const r2Raw = await this.agentEngine.callProvider(
            redTeamAssignment.provider,
            r2System,
            `议题：${topic}\n\n第 1 轮各方意见：\n${round1Summary}`,
            520,
            controller.signal,
          );
          const r2Json = extractJsonSafe(r2Raw);
          if (r2Json) {
            dispute = {
              hasDispute: Boolean(r2Json.hasDispute),
              title: String(r2Json.title || '交叉复核分歧对比').slice(0, 80),
              sideALabel: String(r2Json.sideALabel || '方案支持方').slice(0, 40),
              sideA: String(r2Json.sideA || '').slice(0, 160),
              sideBLabel: String(r2Json.sideBLabel || '红队挑刺方').slice(0, 40),
              sideB: String(r2Json.sideB || '').slice(0, 160),
              reviewerName: redTag.name,
            };
          }
        } catch (err) {
          if (controller.signal.aborted || /已中止/.test(err?.message || '')) {
            throw err;
          }
        }
        completedSteps += 1;
      }

      if (controller.signal.aborted) {
        throw new Error('已中止本轮把关');
      }

      const leadTag = formatProviderTag(leadProvider);
      emit('synthesize', `收口阶段：主 Agent（${leadTag.name}）正在生成决议卡…`);

      const chairSystem = [
        ANTI_TOOL_GUARD,
        `你是本次「${pack.name} · ${gateLabel}」的【${pack.chairRole}】。`,
        '请忠实汇总第 1 轮原始意见和第 2 轮分歧，绝对不能隐瞒反对意见，最终生成可执行决议卡。',
        '严格只输出 JSON：',
        '{"verdict":"pass|conditional|block","verdictLabel":"放行|有条件放行|存在分歧·需拍板|建议打回","consensus":"一句话核心共识（不超过80字）","tradeoff":"一句话关键取舍（不超过80字）","steps":["可执行步骤1","可执行步骤2","可执行步骤3"],"handoffPrompt":"可直接复制发给单一执行 AI 的完整中文交接指令（含前提与约束）"}',
      ].join('\n');

      const chairUser = [
        `议题：${topic}`,
        `第 1 轮原始评审：\n${round1Summary}`,
        dispute ? `第 2 轮分歧对比：\n${dispute.title}\n- ${dispute.sideALabel}: ${dispute.sideA}\n- ${dispute.sideBLabel}: ${dispute.sideB}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      let chairRaw = '';
      let synthesis = null;
      try {
        chairRaw = await this.agentEngine.callProvider(
          leadProvider,
          chairSystem,
          chairUser,
          900,
          controller.signal,
        );
        synthesis = extractJsonSafe(chairRaw);
      } catch (err) {
        if (controller.signal.aborted || /已中止/.test(err?.message || '')) {
          throw err;
        }
      }

      completedSteps = totalSteps;
      emit('done', '把关完成，已生成决议卡');

      const { verdict, verdictLabel, failedCount } = enforceVerdictInvariant({
        reviewers: finalReviewers,
        synthesis,
        rawChairText: chairRaw,
      });

      const rawTradeoff = String(
        synthesis?.tradeoff || '中间执行阶段由单一执行者落地，避免多方同时改动。',
      ).slice(0, 200);
      const tradeoff =
        failedCount > 0
          ? `${rawTradeoff}（注意：有 ${failedCount} 个席位未返回有效结果，不可视为完整通过）`.slice(0, 220)
          : rawTradeoff;

      const fallbackConsensus = chairRaw
        ? summarizePlainText(chairRaw, 2).join('；').slice(0, 200)
        : '已完成多方评审，请核对上方各家意见并拍板。';

      const record = {
        id: runId,
        createdAt: new Date().toISOString(),
        domainPack: pack.id,
        domainName: pack.name,
        gate,
        gateLabel,
        mode: 'cross',
        enableRound2,
        targetRepo: params?.targetRepo ? String(params.targetRepo) : '',
        targetInboxItem: params?.targetInboxItem || null,
        topic,
        leadProviderName: leadTag.name,
        leadProviderKind: leadTag.kind,
        reviewers: finalReviewers,
        dispute,
        disputeChoice: null,
        verdict,
        verdictLabel,
        consensus: String(synthesis?.consensus || fallbackConsensus).slice(0, 200),
        tradeoff,
        steps:
          Array.isArray(synthesis?.steps) && synthesis.steps.length > 0
            ? synthesis.steps.map((s) => String(s).slice(0, 140)).slice(0, 4)
            : ['确认分歧拍板项', '复制交接指令交给执行 AI 落地', '完成后走后门复核'],
        handoffPrompt: String(
          synthesis?.handoffPrompt ||
            (chairRaw
              ? `请基于以下把关意见执行（${pack.name} · ${gateLabel}）：\n议题：${topic}\n\n${chairRaw.slice(0, 1200)}`
              : `请基于以下把关结论执行（${pack.name} · ${gateLabel}）：\n议题：${topic}\n共识：${synthesis?.consensus || fallbackConsensus}\n请先输出改动清单再动手。`),
        ).slice(0, 1600),
      };

      const nextHistory = [record, ...this.readHistory()];
      this.writeHistory(nextHistory);
      return record;
    } finally {
      this.activeRun = null;
    }
  }
}

module.exports = {
  DualGateEngine,
  GATE_DOMAIN_PACKS,
};
