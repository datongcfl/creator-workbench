const fs = require('fs');
const path = require('path');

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
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
  }
  return null;
}

function summarizePlainText(raw, maxItems = 2) {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter(Boolean);
  if (lines.length === 0) return ['模型未返回有效内容'];
  return lines.slice(0, maxItems).map((l) => l.slice(0, 120));
}

function formatProviderTag(provider) {
  if (!provider) return { name: '未配置', kind: 'api', costLabel: '未知' };
  const isCli = provider.kind === 'cli';
  return {
    id: provider.id,
    name: provider.name || provider.command || provider.model || '未命名',
    kind: isCli ? 'cli' : 'api',
    costLabel: isCli ? '本机 CLI · 0 额外费' : '云端 API',
  };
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

  resolveAssignments(pack, leadProvider, reviewerIds, mode) {
    const cfg = this.agentEngine.readModelsConfig();
    const allProviders = cfg.providers || [];
    const roles = pack.roles || ['架构守门员', '红队挑刺官', '工程实用官'];

    if (mode === 'single') {
      return roles.map((role) => ({
        role,
        provider: leadProvider,
        isSingleRoleMode: true,
      }));
    }

    const picked = (Array.isArray(reviewerIds) ? reviewerIds : [])
      .map((id) => allProviders.find((p) => p.id === id))
      .filter(Boolean);

    const pool = [...picked];
    for (const p of allProviders) {
      if (!pool.some((x) => x.id === p.id)) {
        pool.push(p);
      }
    }
    if (pool.length === 0) {
      pool.push(leadProvider);
    }

    // Prefer assigning providers other than leadProvider first so cross-check has real diversity
    const diversePool = [
      ...pool.filter((p) => p.id !== leadProvider.id),
      ...pool.filter((p) => p.id === leadProvider.id),
    ];

    return roles.map((role, index) => ({
      role,
      provider: diversePool[index % diversePool.length],
      isSingleRoleMode: diversePool.length === 1,
    }));
  }

  async runSingleReviewer({ assignment, gateLabel, pack, topic, contextText, signal }) {
    const tag = formatProviderTag(assignment.provider);
    const systemPrompt = [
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
        520,
        signal,
      );
      const parsed = extractJsonSafe(raw);
      if (parsed && Array.isArray(parsed.bullets)) {
        return {
          role: assignment.role,
          providerName: tag.name,
          providerKind: tag.kind,
          costLabel: assignment.isSingleRoleMode ? '单引擎分饰角色' : tag.costLabel,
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
        costLabel: assignment.isSingleRoleMode ? '单引擎分饰角色' : tag.costLabel,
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
    const mode = params?.mode === 'single' ? 'single' : 'cross';
    const enableRound2 = params?.enableRound2 !== false;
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

    const assignments = this.resolveAssignments(pack, leadProvider, params?.reviewerProviderIds, mode);
    const runId = `gate_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const controller = new AbortController();
    this.activeRun = { runId, controller };

    const totalSteps = assignments.length + (enableRound2 ? 2 : 1);
    let completedSteps = 0;
    const reviewerResults = [];

    const emit = (stage, statusText) => {
      if (typeof onProgress === 'function') {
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
      emit('round1', `第 1 轮：正在调度 ${assignments.length} 个评审席位独立审阅…`);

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
          emit('round1', `已完成：${assignment.role}（${res.providerName}）`);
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
        const redTeamAssignment = assignments[1] || assignments[0];
        const redTag = formatProviderTag(redTeamAssignment.provider);
        emit('round2', `第 2 轮：${redTag.name} 正在交叉对比各家分歧点…`);

        const r2System = [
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
            480,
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

      let synthesis = null;
      try {
        const chairRaw = await this.agentEngine.callProvider(
          leadProvider,
          chairSystem,
          chairUser,
          760,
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

      const failedCount = finalReviewers.filter((r) => !r.ok).length;
      const rejectCount = finalReviewers.filter((r) => r.stance === 'reject').length;

      let verdict = ['pass', 'conditional', 'block'].includes(synthesis?.verdict)
        ? synthesis.verdict
        : 'conditional';
      let verdictLabel = String(
        synthesis?.verdictLabel ||
          (verdict === 'pass' ? '放行' : verdict === 'block' ? '建议打回' : '有条件放行'),
      ).slice(0, 24);

      if (rejectCount > 0 && verdict === 'pass') {
        verdict = 'block';
        verdictLabel = '存在反对意见 · 需修改';
      } else if ((failedCount > 0 || !synthesis) && verdict === 'pass') {
        verdict = 'conditional';
        verdictLabel = '审查未完整 · 需复核';
      }

      const rawTradeoff = String(
        synthesis?.tradeoff || '中间执行阶段由单一执行者落地，避免多方同时改动。',
      ).slice(0, 200);
      const tradeoff =
        failedCount > 0
          ? `${rawTradeoff}（注意：有 ${failedCount} 个席位未返回有效结果，不可视为完整通过）`.slice(0, 220)
          : rawTradeoff;

      const record = {
        id: runId,
        createdAt: new Date().toISOString(),
        domainPack: pack.id,
        domainName: pack.name,
        gate,
        gateLabel,
        mode,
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
        consensus: String(synthesis?.consensus || '已完成多方评审，请核对上方各家意见并拍板。').slice(0, 200),
        tradeoff,
        steps:
          Array.isArray(synthesis?.steps) && synthesis.steps.length > 0
            ? synthesis.steps.map((s) => String(s).slice(0, 140)).slice(0, 4)
            : ['确认分歧拍板项', '复制交接指令交给执行 AI 落地', '完成后走后门复核'],
        handoffPrompt: String(
          synthesis?.handoffPrompt ||
            `请基于以下把关结论执行（${pack.name} · ${gateLabel}）：\n议题：${topic}\n共识：${synthesis?.consensus || ''}\n请先输出改动清单再动手。`,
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
