import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  FileText,
  GitPullRequest,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  GateConfigPublic,
  GateKind,
  GatePrefillDraft,
  GateProgressEvent,
  GateRecord,
  InboxItem,
  ModelConfigPublic,
  RepoContextData,
  RepoItem,
  RepoLocalMeta,
  RepoMetaMap,
  ViewMode,
} from '../types';

interface GatePaneProps {
  mode: ViewMode;
  useRightCanvas?: boolean;
  leftColumnWidth?: number;
  showGitHubRight?: boolean;
  onToggleGitHubRight?: () => void;
  repos: RepoItem[];
  repoMeta: RepoMetaMap;
  modelConfig: ModelConfigPublic | null;
  prefillDraft: GatePrefillDraft | null;
  onClearPrefill: () => void;
  onOpenUrl: (url: string) => void;
  onSaveMeta: (repoKey: string, nextMeta: RepoLocalMeta) => Promise<void>;
  onGoToModels: () => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

const STANCE_LABEL: Record<'approve' | 'warn' | 'reject', string> = {
  approve: '通过',
  warn: '提醒',
  reject: '反对',
};

const STANCE_VARIANT: Record<'approve' | 'warn' | 'reject', 'success' | 'warning' | 'error'> = {
  approve: 'success',
  warn: 'warning',
  reject: 'error',
};

const VERDICT_VARIANT: Record<GateRecord['verdict'], 'success' | 'warning' | 'error'> = {
  pass: 'success',
  conditional: 'warning',
  block: 'error',
  incomplete: 'warning',
};

export function formatGateCompletionNotice(record: GateRecord): {
  message: string;
  type: 'info' | 'error';
} {
  if (record.status === 'incomplete' || record.verdict === 'incomplete') {
    const reason = record.incompleteReasons?.[0] || record.verdictLabel || '部分视角或主裁判未完成';
    return {
      message: `把关未完成：${reason}（不会授权合并）`,
      type: 'error',
    };
  }
  if (record.status === 'blocked' || record.verdict === 'block') {
    return {
      message: `把关已阻断：${record.verdictLabel || '存在反对意见，禁止放行'}`,
      type: 'error',
    };
  }
  if (record.verdict === 'conditional') {
    return {
      message: '双门把关完成：有条件放行（请人工复核后执行）',
      type: 'info',
    };
  }
  return {
    message: '双门把关完成，已生成可执行决议卡',
    type: 'info',
  };
}

export const GatePane: React.FC<GatePaneProps> = ({
  mode,
  useRightCanvas = false,
  leftColumnWidth = 460,
  showGitHubRight = false,
  onToggleGitHubRight,
  repos,
  repoMeta,
  modelConfig,
  prefillDraft,
  onClearPrefill,
  onOpenUrl,
  onSaveMeta,
  onGoToModels,
  onNotify,
}) => {
  const [gateConfig, setGateConfig] = useState<GateConfigPublic | null>(null);
  const [domainPack, setDomainPack] = useState<'github' | 'video' | 'creative'>('github');
  const [gate, setGate] = useState<GateKind>('pre');
  const [engineMode, setEngineMode] = useState<'cross' | 'single'>('cross');
  const [enableRound2, setEnableRound2] = useState(false);

  const [targetRepo, setTargetRepo] = useState('');
  const [repoContext, setRepoContext] = useState<RepoContextData | null>(null);
  const [loadingContext, setLoadingContext] = useState(false);

  const [inboxItems, setInboxItems] = useState<InboxItem[]>([]);
  const [boundInbox, setBoundInbox] = useState<GatePrefillDraft['targetInboxItem']>(null);

  const [topic, setTopic] = useState('');
  const [contextText, setContextText] = useState('');
  const [contextExpanded, setContextExpanded] = useState(false);

  const [leadProviderId, setLeadProviderId] = useState('');
  const [reviewerIds, setReviewerIds] = useState<string[]>([]);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<GateProgressEvent | null>(null);
  const [activeRecord, setActiveRecord] = useState<GateRecord | null>(null);
  const [creatingIssue, setCreatingIssue] = useState(false);

  const providers = useMemo(() => modelConfig?.providers || [], [modelConfig]);

  useEffect(() => {
    setContextExpanded(domainPack !== 'github');
  }, [domainPack]);

  // Load gate config & inbox items
  useEffect(() => {
    window.workbenchAPI
      .getGateConfig()
      .then((cfg) => {
        setGateConfig(cfg);
        if (cfg.history.length > 0 && !activeRecord) {
          setActiveRecord(cfg.history[0]);
        }
      })
      .catch(() => {});

    window.workbenchAPI
      .getInbox()
      .then((res) => setInboxItems(res.items || []))
      .catch(() => {});
  }, []);

  // Subscribe to real-time progress events
  useEffect(() => {
    const unsub = window.workbenchAPI.onGateProgress((ev) => {
      setProgress(ev);
    });
    return unsub;
  }, []);

  // Initialize lead & reviewers from configured providers
  useEffect(() => {
    if (providers.length === 0) return;
    const defaultLead =
      providers.find((p) => p.id === modelConfig?.activeId)?.id || providers[0].id;
    setLeadProviderId((prev) =>
      prev && providers.some((p) => p.id === prev) ? prev : defaultLead,
    );
    setReviewerIds((prev) => {
      const valid = prev.filter((id) => providers.some((p) => p.id === id));
      if (valid.length > 0) return valid;
      const others = providers.filter((p) => p.id !== defaultLead).map((p) => p.id);
      return others.length > 0 ? others.slice(0, 3) : [defaultLead];
    });
  }, [modelConfig?.activeId, providers]);

  // Default target repo
  useEffect(() => {
    if (!targetRepo && repos.length > 0) {
      setTargetRepo(repos[0].name);
    }
  }, [repos, targetRepo]);

  // Apply prefill from InboxPane ("送进后门交叉复核")
  useEffect(() => {
    if (!prefillDraft) return;
    setDomainPack(prefillDraft.domainPack);
    setGate(prefillDraft.gate);
    setTopic(prefillDraft.topic);
    setContextText(prefillDraft.contextText);
    if (prefillDraft.targetRepo) setTargetRepo(prefillDraft.targetRepo);
    setBoundInbox(prefillDraft.targetInboxItem || null);
    onClearPrefill();
  }, [onClearPrefill, prefillDraft]);

  const fetchRepoCtx = useCallback(
    async (repoName: string, silent = false) => {
      if (!repoName) return;
      setLoadingContext(true);
      try {
        const ctx = await window.workbenchAPI.getRepoContext(repoName);
        setRepoContext(ctx);
        const filesText = ctx.rootFiles.map((f) => `${f.type === 'dir' ? '[目录]' : '[文件]'} ${f.name}`).join(', ');
        const commitsText = ctx.recentCommits.map((c) => `${c.sha} ${c.message}`).join('\n');
        const compiled = [
          `仓库：${ctx.owner}/${ctx.repo} (${ctx.language || '未知语言'})`,
          ctx.description ? `简介：${ctx.description}` : '',
          filesText ? `根目录结构：${filesText}` : '',
          commitsText ? `最近提交：\n${commitsText}` : '',
          ctx.readmeSnippet ? `README 节选：\n${ctx.readmeSnippet.slice(0, 1000)}` : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        setContextText(compiled);
        if (!silent) onNotify(`已自动装填 ${repoName} 上下文`);
      } catch (err) {
        if (!silent) onNotify(err instanceof Error ? err.message : '拉取仓库上下文失败', 'error');
      } finally {
        setLoadingContext(false);
      }
    },
    [onNotify],
  );

  // Auto-load repo context when selecting a repo in GitHub Pre-Gate
  useEffect(() => {
    if (domainPack === 'github' && gate === 'pre' && targetRepo && !boundInbox) {
      fetchRepoCtx(targetRepo, true);
    }
  }, [boundInbox, domainPack, fetchRepoCtx, gate, targetRepo]);

  const handleSelectInboxForPost = async (itemId: string) => {
    const item = inboxItems.find((i) => i.id === itemId);
    if (!item) return;
    setLoadingContext(true);
    try {
      const detail = await window.workbenchAPI.getInboxDetail({
        repo: item.repo,
        number: item.number,
        kind: item.kind,
      });
      const filesText = detail.files
        .slice(0, 12)
        .map((f) => `- ${f.path} (+${f.additions}/-${f.deletions})`)
        .join('\n');
      setTargetRepo(item.repo);
      setBoundInbox({
        repo: item.repo,
        number: item.number,
        kind: item.kind,
        url: item.url,
        title: item.title,
        headRefOid: detail.headRefOid,
      });
      setTopic(`请交叉复核 ${item.repo} ${item.kind.toUpperCase()} #${item.number}「${item.title}」是否存在隐患或返工点`);
      setContextText(
        [
          `仓库：${item.repo} · ${item.kind.toUpperCase()} #${item.number}`,
          `标题：${detail.title}`,
          `统计：改动 ${detail.changedFiles} 文件 (+${detail.additions}/-${detail.deletions})`,
          detail.body ? `正文：\n${detail.body.slice(0, 1200)}` : '',
          filesText ? `变更文件：\n${filesText}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      );
      onNotify(`已载入 ${item.repo} #${item.number} 交付上下文`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '加载 PR/Issue 详情失败', 'error');
    } finally {
      setLoadingContext(false);
    }
  };

  const toggleReviewer = (id: string) => {
    setReviewerIds((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((x) => x !== id) : prev;
      }
      return [...prev, id].slice(0, 3);
    });
  };

  const activePack = useMemo(
    () => gateConfig?.packs.find((p) => p.id === domainPack) || gateConfig?.packs[0],
    [domainPack, gateConfig],
  );

  const distinctCrossProviders = useMemo(() => {
    const lead = providers.find((p) => p.id === leadProviderId) || providers[0] || null;
    if (!lead) return [];
    const picked = reviewerIds
      .map((id) => providers.find((p) => p.id === id))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));
    const unique: typeof providers = [];
    for (const p of picked.length > 0 ? picked : providers) {
      if (!unique.some((x) => x.id === p.id)) unique.push(p);
    }
    return [
      ...unique.filter((p) => p.id !== lead.id),
      ...unique.filter((p) => p.id === lead.id),
    ].slice(0, 3);
  }, [leadProviderId, providers, reviewerIds]);

  const effectiveSingleMode = useMemo(() => {
    if (engineMode === 'single') return true;
    if (providers.length <= 1) return true;
    return distinctCrossProviders.length <= 1 && distinctCrossProviders[0]?.id === leadProviderId;
  }, [distinctCrossProviders, engineMode, leadProviderId, providers.length]);

  const previewLineup = useMemo(() => {
    const roles = activePack?.roles || ['架构守门员', '红队挑刺官', '工程实用官'];
    const chairRole = activePack?.chairRole || '主 Agent 裁判';
    const lead = providers.find((p) => p.id === leadProviderId) || providers[0] || null;
    if (!lead) {
      return [
        ...roles.map((role) => ({ role, providerName: '待接入', costLabel: '未配置' })),
        { role: chairRole, providerName: '待接入', costLabel: '未配置' },
      ];
    }

    if (effectiveSingleMode) {
      return [
        ...roles.map((role) => ({
          role,
          providerName: lead.name,
          costLabel: '单引擎 1 次合并',
        })),
        {
          role: chairRole,
          providerName: lead.name,
          costLabel: lead.kind === 'cli' ? '本机 CLI · 0 额外费' : '云端 API',
        },
      ];
    }

    return [
      ...distinctCrossProviders.map((assigned, idx) => ({
        role: roles[idx] || `评审席 ${idx + 1}`,
        providerName: assigned.name,
        costLabel: assigned.kind === 'cli' ? '本机 CLI · 0 额外费' : '云端 API',
      })),
      {
        role: chairRole,
        providerName: lead.name,
        costLabel: lead.kind === 'cli' ? '本机 CLI · 0 额外费' : '云端 API',
      },
    ];
  }, [activePack, distinctCrossProviders, effectiveSingleMode, leadProviderId, providers]);

  const estimatedCalls = effectiveSingleMode
    ? 1
    : distinctCrossProviders.length + 1 + (enableRound2 ? 1 : 0);

  const handleRunGate = async () => {
    if (!topic.trim()) {
      onNotify('请先输入本次需要把关的议题或核查目标', 'error');
      return;
    }
    setRunning(true);
    setProgress({
      runId: 'pending',
      stage: 'round1',
      statusText: '正在准备调度主 Agent 与评审席位…',
      completedSteps: 0,
      totalSteps: estimatedCalls,
      reviewerResults: [],
    });
    try {
      const record = await window.workbenchAPI.runGate({
        domainPack,
        gate,
        topic: topic.trim(),
        contextText: contextText.trim(),
        targetRepo: domainPack === 'github' ? targetRepo : undefined,
        targetInboxItem: domainPack === 'github' ? boundInbox : null,
        targetHeadSha: domainPack === 'github' ? boundInbox?.headRefOid : undefined,
        leadProviderId,
        reviewerProviderIds: reviewerIds,
        enableRound2,
        mode: engineMode,
      });
      setActiveRecord(record);
      const nextCfg = await window.workbenchAPI.getGateConfig();
      setGateConfig(nextCfg);
      const notice = formatGateCompletionNotice(record);
      onNotify(notice.message, notice.type);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '把关执行未完成', 'error');
    } finally {
      setRunning(false);
    }
  };

  const handleAbort = async () => {
    await window.workbenchAPI.abortGate(progress?.runId !== 'pending' ? progress?.runId : undefined);
    setRunning(false);
    onNotify('已发送中止信号，正在清理本轮进程');
  };

  const handleChooseDispute = async (choice: 'a' | 'b' | 'hold') => {
    if (!activeRecord) return;
    const nextHist = await window.workbenchAPI.saveGateDecision(activeRecord.id, choice);
    setGateConfig((prev) => (prev ? { ...prev, history: nextHist } : prev));
    setActiveRecord((prev) => (prev ? { ...prev, disputeChoice: choice } : prev));
    const msgMap = { a: '已拍板采纳甲方观点', b: '已拍板采纳红队观点', hold: '已标记暂缓待定' };
    onNotify(msgMap[choice]);
  };

  const handleCreateIssueFromCard = async (record: GateRecord) => {
    const repo = record.targetRepo || targetRepo;
    if (!repo) {
      onNotify('请先绑定一个 GitHub 仓库再创建 Issue', 'error');
      return;
    }
    setCreatingIssue(true);
    try {
      const body = [
        `> 来自工作台「${record.gateLabel}」决议卡（主裁判：${record.leadProviderName}）`,
        '',
        `### 核心共识\n${record.consensus}`,
        '',
        `### 关键取舍\n${record.tradeoff}`,
        '',
        `### 可执行步骤\n${record.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
      ].join('\n');
      const res = await window.workbenchAPI.createGitHubIssue({
        repo,
        title: `[把关决议] ${record.topic.slice(0, 60)}`,
        body,
      });
      if (res?.auditWarning) {
        onNotify(res.auditWarning, 'error');
      } else {
        onNotify(`已创建 GitHub Issue：${repo}`);
      }
      if (res?.url) onOpenUrl(res.url);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '创建 Issue 失败', 'error');
    } finally {
      setCreatingIssue(false);
    }
  };

  const handleCopyHandoff = async (record: GateRecord) => {
    const choiceText =
      record.dispute && record.disputeChoice
        ? `\n人工拍板（${record.dispute.title}）：${
            record.disputeChoice === 'a'
              ? record.dispute.sideA
              : record.disputeChoice === 'b'
                ? record.dispute.sideB
                : '暂缓待定'
          }`
        : '';
    const text = `${record.handoffPrompt}${choiceText}`;
    try {
      await navigator.clipboard.writeText(text);
      onNotify('已复制交接指令，可直接发给执行 AI');
    } catch {
      onNotify('复制失败，请手动选中复制', 'error');
    }
  };

  const handleWriteRepoMemo = async (record: GateRecord) => {
    const repo = record.targetRepo || targetRepo;
    if (!repo) {
      onNotify('当前未绑定 GitHub 仓库，已保存在历史把关记录中');
      return;
    }
    const key = `repo:${repo}`;
    const existing = repoMeta[key] || {};
    const nextNote = `[${record.gate === 'pre' ? '前门' : '后门'}·${record.verdictLabel}] ${record.consensus}`;
    await onSaveMeta(key, {
      ...existing,
      note: existing.note ? `${nextNote}\n${existing.note}`.slice(0, 400) : nextNote.slice(0, 400),
    });
    onNotify(`已写入 ${repo} 本地备忘`);
  };

  const handleDeleteHistory = async (id: string) => {
    const nextHist = await window.workbenchAPI.deleteGateHistory(id);
    setGateConfig((prev) => (prev ? { ...prev, history: nextHist } : prev));
    if (activeRecord?.id === id) {
      setActiveRecord(nextHist[0] || null);
    }
  };

  const renderMissingProviderBanner = () => {
    if (providers.length > 0) return null;
    return (
      <Card padding={3} variant="default">
        <div className="wb-gate-ctx-box">
          <div className="wb-repo-head">
            <span className="wb-gate-label">尚未接入 Agent CLI 或模型</span>
            <Button
              label="前往「接入」一键配置"
              variant="primary"
              size="sm"
              onClick={onGoToModels}
            />
          </div>
          <div className="wb-gate-note">
            工作台通过「1 个主 Agent + 已接入的其它 CLI/API」实现前后双门把关。先去接入页一键识别本机 CLI（免额外费用）或填写 API Key。
          </div>
        </div>
      </Card>
    );
  };

  const renderControls = () => (
    <div className="wb-gate-controls">
      {/* 场景包选择（通用插槽） */}
      <div className="wb-gate-row">
        <span className="wb-gate-label">场景包</span>
        <select
          className="wb-select"
          value={domainPack}
          onChange={(e) => {
            setDomainPack(e.target.value as 'github' | 'video' | 'creative');
            setBoundInbox(null);
          }}
        >
          {(gateConfig?.packs || []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {/* 前门 / 后门切换 */}
      <SegmentedControl
        value={gate}
        onChange={(v) => setGate(v as GateKind)}
        label="双门切换"
        size="sm"
        layout="fill"
      >
        <SegmentedControlItem value="pre" label="前门 · 方案准入" />
        <SegmentedControlItem value="post" label="后门 · 交付复核" />
      </SegmentedControl>

      {/* 上下文装填区（默认折叠为一行摘要，按需展开查看/编辑） */}
      <Card padding={3} variant="default">
        <div className="wb-gate-ctx-box">
          <div className="wb-repo-head">
            <span className="wb-gate-label">
              {domainPack === 'github'
                ? gate === 'pre'
                  ? '绑定仓库上下文'
                  : '绑定 PR / Issue 交付件'
                : '粘贴待把关材料'}
            </span>
            <div className="wb-card-actions">
              {domainPack === 'github' && gate === 'pre' && (
                <Button
                  label="拉取"
                  variant="ghost"
                  size="sm"
                  icon={<RefreshCw size={12} />}
                  isLoading={loadingContext}
                  onClick={() => fetchRepoCtx(targetRepo, false)}
                />
              )}
              {domainPack === 'github' && (
                <Button
                  label={contextExpanded ? '收起文本' : '查看/编辑'}
                  variant="ghost"
                  size="sm"
                  onClick={() => setContextExpanded((v) => !v)}
                />
              )}
            </div>
          </div>

          {domainPack === 'github' && gate === 'pre' && (
            <>
              <select
                className="wb-select"
                value={targetRepo}
                onChange={(e) => {
                  setBoundInbox(null);
                  setTargetRepo(e.target.value);
                }}
              >
                {repos.map((r) => (
                  <option key={r.name} value={r.name}>
                    {r.name} ({r.language || '通用'})
                  </option>
                ))}
              </select>
              {repoContext && (
                <div className="wb-gate-note">
                  已装填：{repoContext.rootFiles.length} 个根目录项 · {repoContext.recentCommits.length} 条提交
                  {repoContext.readmeSnippet ? ' · README' : ''}
                  {repoContext.warnings && repoContext.warnings.length > 0
                    ? `（部分读取失败：${repoContext.warnings.join('；')}）`
                    : ''}
                </div>
              )}
            </>
          )}

          {domainPack === 'github' && gate === 'post' && (
            <>
              <select
                className="wb-select"
                value={boundInbox ? `${boundInbox.kind}:${boundInbox.repo}:${boundInbox.number}` : ''}
                onChange={(e) => {
                  if (e.target.value) handleSelectInboxForPost(e.target.value);
                }}
              >
                <option value="">选择待复核的 PR / Issue（或展开粘贴改动）</option>
                {inboxItems.map((it) => (
                  <option key={it.id} value={it.id}>
                    [{it.kind.toUpperCase()}] {it.repo} #{it.number} · {it.title}
                  </option>
                ))}
              </select>
              {boundInbox && (
                <div className="wb-gate-note">
                  已绑定：{boundInbox.repo} #{boundInbox.number}（{boundInbox.title}）
                </div>
              )}
            </>
          )}

          {(contextExpanded || domainPack !== 'github') && (
            <textarea
              className="wb-gate-textarea"
              rows={3}
              value={contextText}
              onChange={(e) => setContextText(e.target.value)}
              placeholder={
                domainPack === 'github'
                  ? '自动装填的仓库结构、提交或 PR Diff（也可手动补充）'
                  : domainPack === 'video'
                    ? '粘贴口播稿、分镜 JSON、时长目标或成片自检记录…'
                    : '粘贴产品定位、结构材质、BOM 成本清单或打样反馈…'
              }
            />
          )}
        </div>
      </Card>

      {/* 1 主 Agent + N 协 CLI/API 配置 */}
      <Card padding={3} variant="default">
        <div className="wb-gate-ctx-box">
          <div className="wb-repo-head">
            <span className="wb-gate-label">1 主 Agent + 外协席位</span>
            <Badge
              label={effectiveSingleMode ? '仅调用 1 次（省额合并）' : `预计调用 ${estimatedCalls} 次`}
              variant="neutral"
            />
          </div>

          <div className="wb-gate-row">
            <span className="wb-meta">主裁判：</span>
            <select
              className="wb-select"
              value={leadProviderId}
              disabled={providers.length === 0}
              onChange={(e) => setLeadProviderId(e.target.value)}
            >
              {providers.length === 0 ? (
                <option value="">请先在「接入」页添加至少 1 个 CLI 或模型</option>
              ) : (
                providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.kind === 'cli' ? '本机 CLI · 0 额外费' : '云端 API'})
                  </option>
                ))
              )}
            </select>
          </div>

          <SegmentedControl
            value={engineMode}
            onChange={(v) => setEngineMode(v as 'cross' | 'single')}
            label="把关调度模式"
            size="sm"
            layout="fill"
          >
            <SegmentedControlItem value="cross" label="跨家交叉制衡" />
            <SegmentedControlItem value="single" label="单引擎分饰多角" />
          </SegmentedControl>

          {engineMode === 'cross' && providers.length > 1 && (
            <div className="wb-gate-reviewer-chips">
              {providers.map((p) => {
                const selected = reviewerIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`wb-gate-chip${selected ? ' is-active' : ''}`}
                    onClick={() => toggleReviewer(p.id)}
                  >
                    <span>{p.name}</span>
                    <span className="wb-gate-chip-tag">
                      {p.kind === 'cli' ? '本机 CLI' : 'API'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {engineMode === 'cross' && providers.length <= 1 && (
            <div className="wb-gate-note">
              当前仅接入 1 个引擎，自动合并为 1 次省额调用（接入 2 家以上自动启用跨家制衡）。
            </div>
          )}

          {/* 2×2 角色席位矩阵 */}
          <div className="wb-gate-role-grid">
            {previewLineup.map((item) => (
              <div key={item.role} className="wb-gate-role-card">
                <div className="wb-gate-role-top">
                  <span className="wb-gate-role-name">{item.role}</span>
                  <span className="wb-gate-role-model">{item.providerName}</span>
                </div>
                <span className="wb-gate-role-cost">{item.costLabel}</span>
              </div>
            ))}
          </div>

          {!effectiveSingleMode && (
            <label className="wb-gate-toggle-row">
              <input
                type="checkbox"
                checked={enableRound2}
                onChange={(e) => setEnableRound2(e.target.checked)}
              />
              <span>开启第 2 轮交叉找分歧（+1 次调用，对比模型盲区）</span>
            </label>
          )}
        </div>
      </Card>

      {/* 议题输入与全宽发起按钮 */}
      <div className="wb-gate-ctx-box">
        <textarea
          className="wb-gate-textarea"
          rows={2}
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          placeholder={
            gate === 'pre'
              ? '输入这次想动手做的方案或问题，让多方先挑刺…'
              : '输入这次交付想重点核查的风险点…'
          }
        />
        <div className="wb-gate-submit-row">
          <Button
            label={
              running
                ? '正在交叉把关…'
                : `${gate === 'pre' ? '发起前门把关' : '发起后门复核'}（${estimatedCalls} 次调用）`
            }
            variant="primary"
            size="sm"
            icon={<Play size={14} />}
            isLoading={running}
            isDisabled={providers.length === 0}
            onClick={handleRunGate}
          />
          {running && (
            <Button
              label="随时中止"
              variant="destructive"
              size="sm"
              icon={<Square size={12} />}
              onClick={handleAbort}
            />
          )}
        </div>
      </div>
    </div>
  );

  const renderProgressBox = () => {
    if (!running || !progress) return null;
    const pct = progress.totalSteps > 0
      ? Math.min(100, Math.round((progress.completedSteps / progress.totalSteps) * 100))
      : 10;
    return (
      <Card padding={3} variant="default">
        <div className="wb-gate-ctx-box">
          <div className="wb-repo-head">
            <span className="wb-gate-label">实时调度进度</span>
            <span className="wb-meta">
              {progress.completedSteps} / {progress.totalSteps}
            </span>
          </div>
          <div className="wb-gate-progress-track">
            <div className="wb-gate-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="wb-meta">{progress.statusText}</div>
          {progress.reviewerResults.length > 0 && (
            <div className="wb-gate-ctx-box">
              {progress.reviewerResults.map((rev, idx) => (
                <div key={idx} className="wb-meta">
                  • [{rev.role}] {rev.providerName}：{rev.bullets[0] || ''}
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>
    );
  };

  const renderRecordStream = (record: GateRecord | null) => {
    if (!record) {
      return (
        <EmptyState
          title="还没有把关记录"
          description={activePack?.desc || '在左侧配置好议题和上下文，点击「发起前门把关」即可让多方 CLI/模型交叉审核。'}
          isCompact
        />
      );
    }

    return (
      <div className="wb-gate-stream">
        {/* 裁决摘要栏 */}
        <div className="wb-gate-verdict-bar">
          <div className="wb-repo-badges">
            <Badge label={record.verdictLabel} variant={VERDICT_VARIANT[record.verdict]} />
            <Badge label={record.gateLabel} variant="neutral" />
            <Badge label={record.domainName} variant="neutral" />
            {record.targetHeadSha && (
              <Badge label={`提交 ${record.targetHeadSha.slice(0, 7)}`} variant="neutral" />
            )}
          </div>
          <span className="wb-meta">主裁判：{record.leadProviderName}</span>
        </div>

        {record.incompleteReasons && record.incompleteReasons.length > 0 && (
          <Card padding={3} variant="default">
            <div className="wb-gate-ctx-box">
              <span className="wb-gate-label">未完成原因（当前不可作为放行/合并依据）</span>
              <ul className="wb-risk-list">
                {record.incompleteReasons.map((reason, rIdx) => (
                  <li key={rIdx}>{reason}</li>
                ))}
              </ul>
            </div>
          </Card>
        )}

        {/* 模型分歧争议区（仅真实存在分歧时显示琥珀色强提示与拍板按钮） */}
        {record.dispute && (
          <div className={`wb-gate-dispute-card ${record.dispute.hasDispute ? 'is-dispute' : 'is-info'}`}>
            <div className="wb-repo-head">
              <div className="wb-repo-badges">
                <AlertTriangle size={14} />
                <span className="wb-gate-label">
                  {record.dispute.hasDispute ? '模型分歧争议区（请拍板）' : '交叉复核提示'}
                </span>
              </div>
              {record.dispute.hasDispute && record.disputeChoice && (
                <Badge
                  label={
                    record.disputeChoice === 'a'
                      ? '已采纳甲方'
                      : record.disputeChoice === 'b'
                        ? '已采纳红队'
                        : '暂缓待定'
                  }
                  variant="info"
                />
              )}
            </div>
            <div className="wb-gate-dispute-title">{record.dispute.title}</div>
            <div className="wb-gate-dispute-cols">
              <div className={`wb-gate-side-box${record.disputeChoice === 'a' ? ' is-chosen' : ''}`}>
                <div className="wb-gate-side-label">{record.dispute.sideALabel}</div>
                <div className="wb-gate-side-body">{record.dispute.sideA}</div>
              </div>
              <div className={`wb-gate-side-box${record.disputeChoice === 'b' ? ' is-chosen' : ''}`}>
                <div className="wb-gate-side-label">{record.dispute.sideBLabel}</div>
                <div className="wb-gate-side-body">{record.dispute.sideB}</div>
              </div>
            </div>
            {record.dispute.hasDispute && (
              <div className="wb-card-actions" style={{ flexWrap: 'wrap' }}>
                <Button
                  label="采纳甲方观点"
                  variant={record.disputeChoice === 'a' ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => handleChooseDispute('a')}
                />
                <Button
                  label="采纳红队观点"
                  variant={record.disputeChoice === 'b' ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => handleChooseDispute('b')}
                />
                <Button
                  label="暂缓待定"
                  variant={record.disputeChoice === 'hold' ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => handleChooseDispute('hold')}
                />
              </div>
            )}
          </div>
        )}

        {/* 各席位原始意见 */}
        <div className="wb-gate-note">第 1 轮 · 独立评审原话（工作台直出，主 Agent 不可隐瞒）</div>
        {record.reviewers.map((rev, idx) => (
          <Card key={idx} padding={3} variant="default">
            <div className="wb-gate-ctx-box">
              <div className="wb-gate-rev-head">
                <div className="wb-gate-rev-meta">
                  <Badge label={rev.role} variant="neutral" />
                  <span className="wb-gate-rev-source">
                    {rev.providerName} · {rev.costLabel}
                  </span>
                </div>
                <div className="wb-gate-rev-stance">
                  <Badge
                    label={STANCE_LABEL[rev.stance]}
                    variant={STANCE_VARIANT[rev.stance]}
                  />
                </div>
              </div>
              <ul className="wb-risk-list">
                {rev.bullets.map((b, bIdx) => (
                  <li key={bIdx}>{b}</li>
                ))}
              </ul>
              {rev.keyConcern && (
                <div className="wb-gate-concern">最担心：{rev.keyConcern}</div>
              )}
            </div>
          </Card>
        ))}

        {/* 最终可执行决议卡 */}
        <div className="wb-gate-decision-card">
          <div className="wb-repo-head">
            <div className="wb-repo-badges">
              <ShieldCheck size={16} />
              <span className="wb-gate-decision-title">
                {record.gate === 'pre' ? '《准入决议卡》' : '《验收决议卡》'}
              </span>
            </div>
            <Badge
              label={record.canAuthorizeMerge ? '可授权合并 · 单一执行' : '不可作为合并许可'}
              variant={record.canAuthorizeMerge ? 'success' : 'warning'}
            />
          </div>

          <div className="wb-gate-body-text">
            <strong>核心共识：</strong>
            {record.consensus}
          </div>
          <div className="wb-gate-body-text">
            <strong>关键取舍：</strong>
            {record.tradeoff}
          </div>

          <Divider variant="subtle" />

          <div className="wb-gate-label">下一步行动清单</div>
          <ol className="wb-gate-steps-list">
            {record.steps.map((s, idx) => (
              <li key={idx}>{s}</li>
            ))}
          </ol>

          <div className="wb-card-actions" style={{ flexWrap: 'wrap', paddingTop: 4 }}>
            <Button
              label="复制交接指令"
              variant="primary"
              size="sm"
              icon={<ClipboardCopy size={13} />}
              onClick={() => handleCopyHandoff(record)}
            />
            {record.domainPack === 'github' && (
              <Button
                label="转成 GitHub Issue"
                variant="secondary"
                size="sm"
                icon={<CheckCircle2 size={13} />}
                isLoading={creatingIssue}
                onClick={() => handleCreateIssueFromCard(record)}
              />
            )}
            {record.domainPack === 'github' && (
              <Button
                label="写入仓库备忘"
                variant="secondary"
                size="sm"
                icon={<FileText size={13} />}
                onClick={() => handleWriteRepoMemo(record)}
              />
            )}
            {record.targetInboxItem?.url && (
              <Button
                label="在右侧打开 PR/Issue"
                variant="ghost"
                size="sm"
                icon={<GitPullRequest size={13} />}
                onClick={() => onOpenUrl(record.targetInboxItem!.url)}
              />
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderHistoryList = () => {
    const history = gateConfig?.history || [];
    const readError = gateConfig?.readError;
    if (history.length === 0 && !readError) return null;
    return (
      <div className="wb-gate-history-box">
        <div className="wb-repo-head">
          <span className="wb-gate-label">历史把关记录 ({history.length})</span>
        </div>
        {readError && <div className="wb-gate-note">{readError}</div>}
        <div className="wb-gate-history-list">
          {history.map((rec) => {
            const isActive = activeRecord?.id === rec.id;
            return (
              <div
                key={rec.id}
                className={`wb-gate-history-item${isActive ? ' is-current' : ''}`}
                onClick={() => setActiveRecord(rec)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveRecord(rec);
                  }
                }}
              >
                <div className="wb-repo-head">
                  <span className="wb-meta">
                    {rec.domainName} · {rec.gate === 'pre' ? '前门' : '后门'}
                  </span>
                  <div className="wb-repo-badges">
                    <Badge label={rec.verdictLabel} variant={VERDICT_VARIANT[rec.verdict]} />
                    <button
                      type="button"
                      className="wb-gate-del-btn"
                      title="删除此记录"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteHistory(rec.id);
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
                <div className="wb-gate-history-topic">{rec.topic}</div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  if (mode === 'overview' || useRightCanvas) {
    const gridStyle: React.CSSProperties | undefined = useRightCanvas
      ? { gridTemplateColumns: `${Math.max(380, Math.min(480, leftColumnWidth - 24))}px minmax(0, 1fr)` }
      : undefined;

    return (
      <div className="wb-pane wb-gate-pane wb-gate-overview-grid" style={gridStyle}>
        <div className="wb-gate-overview-left">
          <div className="wb-pane-head">
            <Heading level={3}>
              双门把关控制台
            </Heading>
          </div>
          {renderMissingProviderBanner()}
          {renderControls()}
          {renderHistoryList()}
        </div>
        <div className={`wb-gate-overview-right${useRightCanvas ? ' is-split-canvas' : ''}`}>
          <div className="wb-gate-right-head">
            <div className="wb-repo-badges">
              <ShieldCheck size={16} />
              <span className="wb-gate-label">把关结果与决议工作区</span>
            </div>
            {mode === 'split' && onToggleGitHubRight && (
              <Button
                label="对照 GitHub"
                variant="secondary"
                size="sm"
                onClick={onToggleGitHubRight}
              />
            )}
          </div>
          {renderProgressBox()}
          {renderRecordStream(activeRecord)}
        </div>
      </div>
    );
  }

  return (
    <div className="wb-pane wb-gate-pane">
      <div className="wb-pane-head">
        <Heading level={3}>
          多 AI 双门把关
        </Heading>
        {showGitHubRight && onToggleGitHubRight ? (
          <Button
            label="宽屏展开结果"
            variant="secondary"
            size="sm"
            onClick={onToggleGitHubRight}
          />
        ) : (
          <span className="wb-meta">1 主 Agent + 多 CLI 交叉制衡</span>
        )}
      </div>
      <div className="wb-scroll-list">
        {renderMissingProviderBanner()}
        {renderControls()}
        {renderProgressBox()}
        {renderRecordStream(activeRecord)}
        {renderHistoryList()}
      </div>
    </div>
  );
};
