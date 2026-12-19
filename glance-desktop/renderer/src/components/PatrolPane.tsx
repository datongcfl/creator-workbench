import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Check, Clock, Copy, ExternalLink, EyeOff, Plus, RefreshCw, Shield, Sparkles, Trash2, X } from 'lucide-react';
import { patrolPresentation } from '../data-status.mjs';
import { REPO_STATUS_LABELS } from '../repo-status';
import { AiEngineBar } from './AiEngineBar';
import type {
  AiActivityPayload,
  GateLevel,
  GeneratePatrolJobsResult,
  GuardrailMap,
  JobOrigin,
  MaintenanceJob,
  MaintenanceJobStatus,
  ModelConfigPublic,
  ModelProviderPublic,
  PatrolCadenceDays,
  PatrolFinding,
  PatrolPolicy,
  PatrolReport,
  PatrolScope,
  PatrolWorkspace,
  RepoItem,
  RepoMetaMap,
  RepoStatus,
  PatrolDeltaSummary,
} from '../types';

interface PatrolPaneProps {
  aiActivity?: AiActivityPayload;
  autoPatrolHours: number;
  hasActiveModel?: boolean;
  modelConfig?: ModelConfigPublic | null;
  onConfigChange?: (next: ModelConfigPublic) => void;
  repos?: RepoItem[];
  repoMeta?: RepoMetaMap;
  providers?: ModelProviderPublic[];
  onOpenUrl: (url: string) => void;
  onOpenAccess?: () => void;
  onUpdateAutoPatrol: (hours: number) => void;
  refreshToken?: number;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

type PatrolView = 'jobs' | 'contracts' | 'guardrails';

const PRIORITY_VARIANT: Record<PatrolFinding['priority'], 'error' | 'warning' | 'info'> = {
  P0: 'error',
  P1: 'warning',
  P2: 'info',
};

const SCOPE_LABELS: Record<PatrolScope, string> = {
  deps: '升级',
  bugfix: '修Bug',
  feature: '功能',
  hygiene: '文档卫生',
};
const ALL_SCOPES: PatrolScope[] = ['deps', 'bugfix', 'feature', 'hygiene'];
const CATEGORY_LABELS: Record<PatrolScope, string> = {
  deps: '依赖',
  bugfix: '修Bug',
  feature: '功能',
  hygiene: '卫生',
};
const STATUS_ORDER: Record<string, number> = { active: 0, maintaining: 1, shipped: 2, archived: 3 };
const ORIGIN_META: Record<JobOrigin, { label: string; variant: 'neutral' | 'info' | 'success' }> = {
  patrol: { label: '巡检', variant: 'neutral' },
  parts: { label: '配件接入', variant: 'info' },
  manual: { label: '开发工单', variant: 'success' },
};
const GATE_META: Record<GateLevel, { label: string; variant: 'neutral' | 'info' | 'warning' }> = {
  light: { label: '原型探索', variant: 'info' },
  standard: { label: '常规', variant: 'neutral' },
  strict: { label: '严格把关', variant: 'warning' },
};
const JOB_ORIGIN_FILTERS: { value: 'all' | JobOrigin; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'patrol', label: '巡检' },
  { value: 'parts', label: '配件' },
  { value: 'manual', label: '开发' },
];
const TERMINAL_STATUS_META: Record<'accepted' | 'rejected' | 'dismissed', { label: string; variant: 'success' | 'error' | 'neutral' }> = {
  accepted: { label: '已完成', variant: 'success' },
  rejected: { label: '已打回', variant: 'error' },
  dismissed: { label: '已忽略/暂缓', variant: 'neutral' },
};

function generatedByMeta(job: MaintenanceJob): { label: string; variant: 'neutral' | 'info' } {
  const generatedBy = job.generatedBy;
  if (generatedBy?.mode === 'mcp') {
    return { label: `MCP · ${generatedBy.providerName || '外部 Agent'}`, variant: 'info' };
  }
  if (generatedBy?.mode === 'ai') {
    return { label: `AI · ${generatedBy.providerName || '模型'}`, variant: 'info' };
  }
  return { label: '规则生成', variant: 'neutral' };
}

function friendlyError(err: unknown, fallback = '操作失败'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  const match = raw.match(/[A-Z][A-Z0-9_]+\|/);
  return match ? raw.slice((match.index || 0) + match[0].length) : raw;
}

function defaultPolicy(): PatrolPolicy {
  return {
    enabled: false,
    scopes: ['deps', 'hygiene'],
    cadenceDays: 7,
    preferredProviderId: null,
    autonomyLevel: 'L0',
    verifyCommands: [],
    notes: '',
  };
}

export const PatrolPane: React.FC<PatrolPaneProps> = ({
  aiActivity,
  autoPatrolHours,
  hasActiveModel = false,
  modelConfig,
  onConfigChange,
  repos = [],
  repoMeta = {},
  providers = [],
  onOpenUrl,
  onOpenAccess,
  onUpdateAutoPatrol,
  refreshToken = 0,
  onNotify,
}) => {
  const [view, setView] = useState<PatrolView>('jobs');
  const [jobListMode, setJobListMode] = useState<'active' | 'history'>('active');
  const [report, setReport] = useState<PatrolReport | null>(null);
  const [workspace, setWorkspace] = useState<PatrolWorkspace | null>(null);
  const [deltaSummary, setDeltaSummary] = useState<PatrolDeltaSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [aiLoading, setAiLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [aiNotice, setAiNotice] = useState<string | null>(null);
  const [lastAiResult, setLastAiResult] = useState<GeneratePatrolJobsResult | null>(null);
  const [expandedJobIds, setExpandedJobIds] = useState<Record<string, boolean>>({});
  const [traceFocus, setTraceFocus] = useState<{ id: string | null; token: number }>({ id: null, token: 0 });
  const [jobActionId, setJobActionId] = useState<string | null>(null);
  const [rejectOpenId, setRejectOpenId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [rejectPromote, setRejectPromote] = useState(false);
  const [rejectMarkAvoid, setRejectMarkAvoid] = useState(false);
  const [jobOriginFilter, setJobOriginFilter] = useState<'all' | JobOrigin>('all');
  const [newJobOpen, setNewJobOpen] = useState(false);
  const [newJobRepoKey, setNewJobRepoKey] = useState('');
  const [newJobCategory, setNewJobCategory] = useState<PatrolScope>('feature');
  const [newJobPriority, setNewJobPriority] = useState<'P0' | 'P1' | 'P2'>('P1');
  const [newJobGate, setNewJobGate] = useState<GateLevel>('standard');
  const [newJobTitle, setNewJobTitle] = useState('');
  const [newJobRationale, setNewJobRationale] = useState('');
  const [newJobSteps, setNewJobSteps] = useState('');
  const [newJobBusy, setNewJobBusy] = useState(false);

  const [verifyDrafts, setVerifyDrafts] = useState<Record<string, string>>({});
  const [newGuardrailScope, setNewGuardrailScope] = useState('global');
  const [newGuardrail, setNewGuardrail] = useState('');
  const [guardrailBusy, setGuardrailBusy] = useState(false);

  const patrolRequest = useRef(0);
  const workspaceRequest = useRef(0);
  const policyQueue = useRef<Promise<unknown>>(Promise.resolve());
  const policiesRef = useRef<Record<string, PatrolPolicy>>({});
  const mountedRef = useRef(true);

  const loadWorkspace = useCallback(async () => {
    if (typeof window.workbenchAPI.getPatrolWorkspace !== 'function') return;
    const requestId = ++workspaceRequest.current;
    try {
      const next = await window.workbenchAPI.getPatrolWorkspace();
      if (requestId !== workspaceRequest.current) return;
      setWorkspace(next);
      setWorkspaceError(null);
    } catch (err) {
      if (requestId !== workspaceRequest.current) return;
      const message = friendlyError(err, '本地维护记忆读取失败');
      setWorkspaceError(message);
      onNotify(message, 'error');
    }
  }, [onNotify]);

  const runPatrol = useCallback(async (deep = false, forceRefresh = false) => {
    const requestId = ++patrolRequest.current;
    if (deep) setAiLoading(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await window.workbenchAPI.runPatrol(deep, forceRefresh);
      if (requestId !== patrolRequest.current) return;
      setReport(res);
      if (res.stale) {
        onNotify('GitHub 回源失败，当前展示为历史缓存', 'error');
      } else if (deep && res.aiError) {
        onNotify(res.aiError, 'error');
      }
    } catch (err) {
      if (requestId !== patrolRequest.current) return;
      const message = friendlyError(err, '仓库巡检失败');
      setError(message);
      onNotify(message, 'error');
    } finally {
      if (requestId === patrolRequest.current) {
        setLoading(false);
        setAiLoading(false);
      }
    }
  }, [onNotify]);

  const runGenerate = useCallback(async (useAi = false, forceRefresh = true) => {
    if (useAi && !hasActiveModel) {
      onNotify('请先在「接入」页配置云端模型或本机 CLI，再生成 AI 维护单', 'info');
      if (onOpenAccess) onOpenAccess();
      return;
    }
    if (typeof window.workbenchAPI.generatePatrolJobs !== 'function') {
      await runPatrol(useAi, forceRefresh);
      return;
    }
    const requestId = ++patrolRequest.current;
    if (useAi) setAiLoading(true);
    else setLoading(true);
    setError(null);
    setAiNotice(null);
    if (useAi) setLastAiResult(null);
    try {
      const res = await window.workbenchAPI.generatePatrolJobs({ forceRefresh, useAi });
      if (requestId !== patrolRequest.current) return;
      setReport(res.report);
      if (useAi) setLastAiResult(res);
      setDeltaSummary(res.deltaSummary);
      setWorkspace((prev) => prev ? {
        ...prev,
        jobs: res.jobs,
        baselineCapturedAt: res.deltaSummary.baselineCapturedAt,
      } : {
        policies: {},
        rules: [],
        guardrails: { global: [], byRepo: {} },
        jobs: res.jobs,
        baselineCapturedAt: res.deltaSummary.baselineCapturedAt,
      });
      if (!workspace && typeof window.workbenchAPI.getPatrolWorkspace === 'function') {
        try {
          const latest = await window.workbenchAPI.getPatrolWorkspace();
          if (requestId !== patrolRequest.current) return;
          if (latest) {
            setWorkspace({
              ...latest,
              jobs: res.jobs,
              baselineCapturedAt: res.deltaSummary.baselineCapturedAt,
            });
          }
        } catch {
          // Keep the generated jobs snapshot if the workspace reload fails.
        }
      }
      const managedCount = res.deltaSummary?.managedRepoCount ?? 0;
      const candidateCount = res.deltaSummary?.candidateCount ?? 0;
      const archivedSkipped = res.deltaSummary?.archivedSkippedCount ?? 0;
      if (res.aiError) {
        setAiNotice(res.aiError);
        onNotify(res.aiError, 'error');
      } else if (res.aiUsed) {
        onNotify(`已用 ${res.providerName || '默认模型'} 生成 AI 维护工单`);
      } else if (managedCount === 0) {
        onNotify(archivedSkipped > 0
          ? '没有可生成工单的托管仓库（已归档仓库已跳过）'
          : '尚无已开启托管契约的仓库，未生成维护工单', 'info');
      } else if (candidateCount === 0) {
        onNotify('本次扫描未发现需要新建或更新的维护工单', 'info');
      } else {
        onNotify('已按规则完成扫描并生成维护工单');
      }
      if (res.report.stale) {
        onNotify('GitHub 回源失败，当前展示为历史缓存', 'error');
      }
    } catch (err) {
      if (requestId !== patrolRequest.current) return;
      const message = friendlyError(err, '仓库巡检失败');
      setError(message);
      onNotify(message, 'error');
    } finally {
      if (requestId === patrolRequest.current) {
        setLoading(false);
        setAiLoading(false);
      }
    }
  }, [hasActiveModel, loadWorkspace, onNotify, onOpenAccess, runPatrol, workspace]);

  useEffect(() => {
    mountedRef.current = true;
    void loadWorkspace();
    void runPatrol(false, false);
    return () => {
      mountedRef.current = false;
      patrolRequest.current++;
      workspaceRequest.current++;
    };
  }, [loadWorkspace, runPatrol]);

  useEffect(() => {
    if (refreshToken > 0) void loadWorkspace();
  }, [refreshToken, loadWorkspace]);

  const savePolicyPatch = useCallback((repoKey: string, patch: Partial<PatrolPolicy>) => {
    if (typeof window.workbenchAPI.savePatrolPolicy !== 'function') return Promise.resolve(false);
    const currentPolicy = policiesRef.current[repoKey] || defaultPolicy();
    const optimisticPolicy: PatrolPolicy = { ...currentPolicy, ...patch };
    policiesRef.current = { ...policiesRef.current, [repoKey]: optimisticPolicy };
    setWorkspace((prev) => prev
      ? { ...prev, policies: { ...prev.policies, [repoKey]: optimisticPolicy } }
      : prev);
    const run = async () => {
      try {
        const policies = await window.workbenchAPI.savePatrolPolicy(repoKey, patch);
        policiesRef.current = policies;
        setWorkspace((prev) => prev ? { ...prev, policies } : prev);
        onNotify('维护契约已保存');
        return true;
      } catch (err) {
        onNotify(friendlyError(err, '维护契约保存失败'), 'error');
        void loadWorkspace();
        return false;
      }
    };
    const next = policyQueue.current.then(run, run);
    policyQueue.current = next.catch(() => {});
    return next;
  }, [loadWorkspace, onNotify]);

  const submitJobUpdate = useCallback(async (
    jobId: string,
    patch: { status: MaintenanceJobStatus; feedbackNote?: string; promoteToGuardrail?: boolean; markPartAvoid?: boolean },
    successMsg: string,
  ) => {
    if (typeof window.workbenchAPI.updateMaintenanceJob !== 'function') {
      onNotify('当前会话不支持更新维护工单', 'error');
      return null;
    }
    setJobActionId(jobId);
    try {
      const res = await window.workbenchAPI.updateMaintenanceJob(jobId, patch);
      setWorkspace((prev) => prev ? { ...prev, jobs: res.jobs, guardrails: res.guardrails } : prev);
      onNotify(successMsg);
      return res;
    } catch (err) {
      onNotify(friendlyError(err, '维护工单更新失败'), 'error');
      return null;
    } finally {
      setJobActionId(null);
    }
  }, [onNotify]);

  const handleCopyHandoff = async (job: MaintenanceJob) => {
    setJobActionId(job.id);
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('当前环境不支持剪贴板写入');
      }
      await navigator.clipboard.writeText(job.brief.handoffPrompt);
      if (typeof window.workbenchAPI.updateMaintenanceJob === 'function' && job.status === 'ready') {
        const res = await window.workbenchAPI.updateMaintenanceJob(job.id, { status: 'dispatched' });
        setWorkspace((prev) => prev ? { ...prev, jobs: res.jobs, guardrails: res.guardrails } : prev);
        onNotify('已复制交接单，并将工单标记为已派发');
      } else {
        onNotify('已复制交接单');
      }
    } catch (err) {
      onNotify(friendlyError(err, '复制交接单失败'), 'error');
    } finally {
      setJobActionId(null);
    }
  };

  const handleReject = async (job: MaintenanceJob) => {
    const note = rejectNote.trim();
    if (rejectPromote && !note) {
      onNotify('同步写入本仓库维护红线前，请先填写打回原因', 'error');
      return;
    }
    if (rejectMarkAvoid && !note) {
      onNotify('同步将该配件标为淘汰前，请先填写打回原因', 'error');
      return;
    }
    const res = await submitJobUpdate(
      job.id,
      {
        status: 'rejected',
        feedbackNote: note,
        promoteToGuardrail: rejectPromote,
        ...(rejectMarkAvoid ? { markPartAvoid: true } : {}),
      },
      rejectMarkAvoid && rejectPromote
        ? '已打回工单，并已沉淀本仓库维护红线、将该配件标为踩坑淘汰'
        : rejectMarkAvoid
          ? '已打回工单，并已将该配件标为踩坑淘汰'
          : rejectPromote
            ? '已打回工单，并将原因沉淀为本仓库维护红线'
            : '已打回工单',
    );
    if (res) {
      setRejectOpenId(null);
      setRejectNote('');
      setRejectPromote(false);
      setRejectMarkAvoid(false);
    }
  };

  const handleCreateWorkOrder = async () => {
    if (typeof window.workbenchAPI.createWorkOrder !== 'function') {
      onNotify('当前会话不支持新建工单', 'error');
      return;
    }
    const title = newJobTitle.trim();
    if (!title) {
      onNotify('请先填写工单标题', 'error');
      return;
    }
    if (!newJobRepoKey) {
      onNotify('请先选择目标仓库', 'error');
      return;
    }
    setNewJobBusy(true);
    try {
      const res = await window.workbenchAPI.createWorkOrder({
        repoKey: newJobRepoKey,
        category: newJobCategory,
        priority: newJobPriority,
        gateLevel: newJobGate,
        title,
        rationale: newJobRationale.trim(),
        proposedSteps: newJobSteps.split(/\r?\n/).map((step) => step.trim()).filter(Boolean),
      });
      if (!mountedRef.current) return;
      setWorkspace((prev) => prev
        ? { ...prev, jobs: res.jobs }
        : {
            policies: {},
            rules: [],
            guardrails: { global: [], byRepo: {} },
            jobs: res.jobs,
            baselineCapturedAt: null,
          });
      setNewJobOpen(false);
      setNewJobTitle('');
      setNewJobRationale('');
      setNewJobSteps('');
      setJobOriginFilter('all');
      onNotify(res?.deduplicated ? '已刷新同指纹的活跃工单' : '已新建开发工单');
    } catch (err) {
      if (mountedRef.current) onNotify(friendlyError(err, '新建工单失败'), 'error');
    } finally {
      if (mountedRef.current) setNewJobBusy(false);
    }
  };

  const handleRuleDismiss = async (job: MaintenanceJob, action: 'snooze' | 'ignore') => {
    if (typeof window.workbenchAPI.savePatrolRule !== 'function' ||
        typeof window.workbenchAPI.updateMaintenanceJob !== 'function') {
      onNotify('当前会话不支持降噪规则', 'error');
      return;
    }
    setJobActionId(job.id);
    try {
      const until = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const rules = await window.workbenchAPI.savePatrolRule(action === 'snooze'
        ? {
            repoKey: job.repoKey,
            category: job.category,
            fingerprint: job.fingerprint,
            action: 'snooze',
            until,
            reason: '暂缓 7 天',
          }
        : {
            repoKey: job.repoKey,
            category: job.category,
            fingerprint: '*',
            action: 'ignore',
            until: null,
            reason: '忽略此类',
          });
      setWorkspace((prev) => prev ? { ...prev, rules } : prev);
      const res = await window.workbenchAPI.updateMaintenanceJob(job.id, { status: 'dismissed' });
      setWorkspace((prev) => prev ? { ...prev, rules, jobs: res.jobs, guardrails: res.guardrails } : prev);
      setRejectOpenId(null);
      onNotify(action === 'snooze' ? '已暂缓 7 天，期间不再重复提醒' : '已忽略此类提醒，可在「红线与降噪」中恢复');
    } catch (err) {
      onNotify(friendlyError(err, '降噪规则保存失败'), 'error');
    } finally {
      setJobActionId(null);
    }
  };

  const saveGuardrail = useCallback(async (scopeKey: string, input: { id?: string; rule?: string; active?: boolean; deleteId?: string; source?: string }) => {
    if (typeof window.workbenchAPI.saveRepoGuardrail !== 'function') return false;
    setGuardrailBusy(true);
    try {
      const guardrails: GuardrailMap = await window.workbenchAPI.saveRepoGuardrail(scopeKey, input);
      setWorkspace((prev) => prev ? { ...prev, guardrails } : prev);
      onNotify('维护红线已更新');
      return true;
    } catch (err) {
      onNotify(friendlyError(err, '维护红线保存失败'), 'error');
      return false;
    } finally {
      setGuardrailBusy(false);
    }
  }, [onNotify]);

  const addGuardrail = async () => {
    const rule = newGuardrail.trim();
    if (!rule) {
      onNotify('请先填写维护红线内容', 'error');
      return;
    }
    const ok = await saveGuardrail(newGuardrailScope, { rule, source: 'manual' });
    if (ok) setNewGuardrail('');
  };

  const restoreRule = async (ruleId: string) => {
    if (typeof window.workbenchAPI.savePatrolRule !== 'function') return;
    try {
      const rules = await window.workbenchAPI.savePatrolRule({ deleteId: ruleId });
      setWorkspace((prev) => prev ? { ...prev, rules } : prev);
      onNotify('已恢复该类提醒');
    } catch (err) {
      onNotify(friendlyError(err, '恢复提醒失败'), 'error');
    }
  };

  const repoNameByKey = (repoKey: string) => {
    const id = repoKey.startsWith('repo:') ? repoKey.slice(5) : '';
    const repo = repos.find((item) => String(item.id) === id);
    return repo ? repo.name : repoKey;
  };

  const policies = workspace?.policies || {};
  useEffect(() => {
    policiesRef.current = workspace?.policies || {};
  }, [workspace?.policies]);
  const rules = workspace?.rules || [];
  const guardrails: GuardrailMap = workspace?.guardrails || { global: [], byRepo: {} };
  const activeJobs = (workspace?.jobs || [])
    .filter((job) => job.status === 'ready' || job.status === 'dispatched')
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const historyJobs = (workspace?.jobs || [])
    .filter((job) => job.status === 'accepted' || job.status === 'rejected' || job.status === 'dismissed')
    .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt));
  const visibleJobs = (jobListMode === 'active' ? activeJobs : historyJobs).filter((job) =>
    jobOriginFilter === 'all' || (job.origin ?? 'patrol') === jobOriginFilter,
  );
  const newJobRepoOptions = repos.filter((repo) => repoMeta[`repo:${repo.id}`]?.status !== 'archived');
  const managedRepoCount = repos.filter((repo) => {
    const key = `repo:${repo.id}`;
    return Boolean(policies[key]?.enabled) && repoMeta[key]?.status !== 'archived';
  }).length;
  const suppressedCount = deltaSummary?.suppressedCount ?? 0;
  const newCount = deltaSummary?.newCount ?? (workspace?.jobs || []).filter((job) => job.delta === 'new').length;
  const openTraceDetail = (traceId?: string | null) => {
    if (!traceId) return;
    setTraceFocus((prev) => ({ id: traceId, token: prev.token + 1 }));
  };
  const toggleJobExpanded = (jobId: string) => {
    setExpandedJobIds((prev) => ({ ...prev, [jobId]: !prev[jobId] }));
  };
  const aiConclusion = lastAiResult && (lastAiResult.aiSummary || lastAiResult.aiRawReply)
    ? {
        providerName: lastAiResult.providerName || report?.providerName || '默认模型',
        providerKind: lastAiResult.providerKind || null,
        durationMs: lastAiResult.durationMs,
        aiSummary: lastAiResult.aiSummary || null,
        aiRawReply: lastAiResult.aiRawReply || null,
        traceId: lastAiResult.traceId || null,
      }
    : report?.aiSummary
      ? {
          providerName: report.providerName || '默认模型',
          providerKind: null as 'cli' | 'api' | null,
          durationMs: undefined as number | undefined,
          aiSummary: report.aiSummary,
          aiRawReply: null as string | null,
          traceId: null as string | null,
        }
      : null;
  const providerLabelFor = (job: MaintenanceJob) => {
    if (job.assignedProviderId) {
      const known = providers.find((provider) => provider.id === job.assignedProviderId);
      if (known) return known.name;
      if (providers.length > 0) return '原指派引擎已删除（请重新指派）';
      if (job.assignedProviderName) return job.assignedProviderName;
      return '原指派引擎已删除（请重新指派）';
    }
    return job.assignedProviderName || '未指派';
  };

  const sortedContractRepos = [...repos].sort((a, b) => {
    const aStatus = repoMeta[`repo:${a.id}`]?.status || '';
    const bStatus = repoMeta[`repo:${b.id}`]?.status || '';
    const order = (STATUS_ORDER[aStatus] ?? 2) - (STATUS_ORDER[bStatus] ?? 2);
    return order || a.name.localeCompare(b.name);
  });

  const guardrailScopeOptions = Array.from(new Set([
    'global',
    ...Object.keys(guardrails.byRepo || {}),
    ...Object.keys(policies),
    ...sortedContractRepos.map((repo) => `repo:${repo.id}`),
  ]));

  const presentation = patrolPresentation(report, loading, error);

  const renderJobDetail = (job: MaintenanceJob) => (
    <div className="wb-ai-job-detail" data-testid={`job-brief-${job.id}`}>
      <div className="wb-ai-job-detail-section">
        <div className="wb-panel-label">上下文分析</div>
        <div className="wb-ai-trace-text">{job.brief.contextSummary || '（无上下文分析）'}</div>
      </div>
      <div className="wb-ai-job-detail-section">
        <div className="wb-panel-label">建议步骤</div>
        {job.brief.proposedSteps.length > 0 ? (
          <ol className="wb-ai-job-steps">
            {job.brief.proposedSteps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        ) : (
          <span className="wb-meta">（无建议步骤）</span>
        )}
      </div>
      <div className="wb-ai-job-detail-section">
        <div className="wb-panel-label">已应用红线</div>
        {job.brief.guardrailsApplied.length > 0 ? (
          <ul className="wb-ai-job-list">
            {job.brief.guardrailsApplied.map((rule, index) => (
              <li key={index}>{rule}</li>
            ))}
          </ul>
        ) : (
          <span className="wb-meta">（未应用红线）</span>
        )}
      </div>
      <div className="wb-ai-job-detail-section">
        <div className="wb-panel-label">验收命令</div>
        {job.brief.verifyCommands.length > 0 ? (
          <ul className="wb-ai-job-commands">
            {job.brief.verifyCommands.map((command, index) => (
              <li key={index}><code>{command}</code></li>
            ))}
          </ul>
        ) : (
          <span className="wb-meta">（未配置验收命令）</span>
        )}
      </div>
      <div className="wb-ai-job-detail-section">
        <div className="wb-panel-label">完整交接单原文</div>
        <pre className="wb-ai-pre wb-ai-handoff-pre">{job.brief.handoffPrompt}</pre>
      </div>
    </div>
  );

  const renderGuardrailGroup = (scopeKey: string, entries: GuardrailMap['global']) => (
    <div key={scopeKey} className="wb-panel-section" style={{ gap: 6 }}>
      <div className="wb-panel-label">
        {scopeKey === 'global' ? '全局红线' : `${repoNameByKey(scopeKey)}（${scopeKey}）`}
      </div>
      {entries.length === 0 ? (
        <span className="wb-meta">暂无维护红线</span>
      ) : entries.map((entry) => (
        <div key={entry.id} className="wb-repo-head" style={{ alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="wb-repo-desc" style={{ whiteSpace: 'normal' }}>{entry.rule}</div>
            <div className="wb-meta">
              来源：{entry.source === 'rejected-feedback' ? '打回反馈' : entry.source} · {entry.active ? '启用中' : '已停用'}
            </div>
          </div>
          <div className="wb-card-actions">
            <Button
              label={entry.active ? '停用' : '启用'}
              variant="ghost"
              size="sm"
              isDisabled={guardrailBusy}
              onClick={() => { void saveGuardrail(scopeKey, { id: entry.id, active: !entry.active }); }}
            />
            <Button
              label="删除"
              variant="ghost"
              size="sm"
              icon={<Trash2 size={12} />}
              isDisabled={guardrailBusy}
              onClick={() => { void saveGuardrail(scopeKey, { deleteId: entry.id }); }}
            />
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="wb-pane">
      {error && <Banner status="error" title="本次巡检失败" description={error} />}
      {workspaceError && (
        <Banner status="error" title="本地维护记忆读取失败，原文件未改动" description={workspaceError} />
      )}
      <div className="wb-pane-head">
        <div>
          <Heading level={5} className="wb-section-heading">巡检与维护工单</Heading>
          <span className="wb-meta">
            {report
              ? `${report.stale ? '缓存时间（回源失败）：' : '上次扫描：'}${new Date(report.checkedAt).toLocaleString('zh-CN')}`
              : loading ? '正在扫描...' : '尚无成功巡检'}
            {workspace?.baselineCapturedAt ? ` · 基线：${new Date(workspace.baselineCapturedAt).toLocaleString('zh-CN')}` : ''}
          </span>
        </div>
        <div className="wb-card-actions">
          <Button
            label="立即扫描（规则）"
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={13} />}
            isLoading={loading}
            onClick={() => runGenerate(false, true)}
          />
          <Button
            label="AI 生成维护单"
            variant="primary"
            size="sm"
            icon={<Sparkles size={13} />}
            isLoading={aiLoading}
            onClick={() => runGenerate(true, true)}
          />
        </div>
      </div>

      <AiEngineBar
        aiActivity={aiActivity}
        config={modelConfig}
        onConfigChange={onConfigChange}
        onOpenAccess={onOpenAccess}
        onNotify={onNotify}
        focusTraceId={traceFocus.id}
        focusToken={traceFocus.token}
      />

      <SegmentedControl
        value={view}
        onChange={(value) => setView(value as PatrolView)}
        label="巡检视图切换"
        size="sm"
        layout="fill"
      >
        <SegmentedControlItem value="jobs" label="维护工单" />
        <SegmentedControlItem value="contracts" label="托管契约" />
        <SegmentedControlItem value="guardrails" label="红线与降噪" />
      </SegmentedControl>

      {aiNotice && (
        <Banner
          status="warning"
          title="AI 维护规划已回退规则工单"
          description={aiNotice}
          collapsible={false}
        />
      )}

      {report?.stale && (
        <Banner
          status="warning"
          title="回源失败：以下为历史缓存，并非最新巡检"
          description={report.staleError || '请检查网络或 gh 登录状态后重试'}
        />
      )}

      {report?.truncated && (
        <Banner
          status="warning"
          title="巡检只取得部分结果"
          description={report.truncationWarning || `已显示 ${report.returnedFindingsCount ?? report.findings.length} 条提示，总计 ${report.totalFindingsCount ?? '未确认'}；不能据此判断全库状态。`}
        />
      )}

      {report?.aiSummary && !aiConclusion && view === 'jobs' && (
        <Banner
          status="info"
          title={`AI 巡检参谋建议（${report.providerName || '默认模型'}）`}
          description={report.aiSummary}
          collapsible={false}
        />
      )}

      {view === 'jobs' && (
        <>
          {managedRepoCount === 0 && (
            <div className="wb-ai-managed-empty" data-testid="patrol-no-managed-banner">
              <Banner
                status="warning"
                title="尚未开启任何仓库的托管契约"
                description="尚未开启任何仓库的托管契约，AI 维护规划只会针对已开启契约的非归档仓库生成工单"
                collapsible={false}
              />
              <Button
                label="前往开启托管契约"
                variant="primary"
                size="sm"
                onClick={() => setView('contracts')}
              />
            </div>
          )}

          {aiConclusion && (
            <Card padding={3} variant="default">
              <div className="wb-ai-conclusion-card" data-testid="patrol-ai-conclusion">
                <div className="wb-ai-conclusion-head">
                  <Badge label="本次 AI 结论" variant="info" />
                  <span className="wb-meta">
                    执行引擎：{aiConclusion.providerName}（{aiConclusion.providerKind === 'cli' ? '本机 CLI' : aiConclusion.providerKind === 'api' ? '云端 API' : '引擎类型未记录'}）
                    {typeof aiConclusion.durationMs === 'number' ? ` · 耗时 ${(aiConclusion.durationMs / 1000).toFixed(1)}s` : ''}
                  </span>
                </div>
                {aiConclusion.aiSummary ? (
                  <div className="wb-ai-conclusion-text">{aiConclusion.aiSummary}</div>
                ) : (
                  <pre className="wb-ai-pre">{aiConclusion.aiRawReply}</pre>
                )}
                {aiConclusion.traceId && (
                  <div className="wb-card-actions">
                    <Button
                      label="查看本次输入与原文"
                      variant="secondary"
                      size="sm"
                      onClick={() => openTraceDetail(aiConclusion.traceId)}
                    />
                  </div>
                )}
              </div>
            </Card>
          )}

          <div className="wb-kpi-grid">
            <div className="wb-kpi-btn">
              <span className="wb-kpi-num">{newCount}</span>
              <span className="wb-kpi-label">新增变化</span>
            </div>
            <div className="wb-kpi-btn">
              <span className="wb-kpi-num">{activeJobs.length}</span>
              <span className="wb-kpi-label">待派发工单</span>
            </div>
            <div className="wb-kpi-btn">
              <span className="wb-kpi-num">{managedRepoCount}</span>
              <span className="wb-kpi-label">托管仓库数</span>
            </div>
            <div className="wb-kpi-btn">
              <span className="wb-kpi-num">{suppressedCount}</span>
              <span className="wb-kpi-label">已降噪条数</span>
            </div>
          </div>

          <SegmentedControl
            value={jobListMode}
            onChange={(value) => setJobListMode(value as 'active' | 'history')}
            label="维护工单列表状态"
            size="sm"
            layout="fill"
          >
            <SegmentedControlItem value="active" label={`待处理 (${activeJobs.length})`} data-testid="patrol-jobs-active-tab" />
            <SegmentedControlItem value="history" label={`历史记录 (${historyJobs.length})`} data-testid="patrol-jobs-history-tab" />
          </SegmentedControl>

          <div className="wb-chip-row">
            {JOB_ORIGIN_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                className={`wb-sort-chip${jobOriginFilter === filter.value ? ' is-active' : ''}`}
                aria-pressed={jobOriginFilter === filter.value}
                onClick={() => setJobOriginFilter(filter.value)}
              >
                {filter.label}
              </button>
            ))}
            <Button
              label="+ 新建工单"
              variant="secondary"
              size="sm"
              icon={<Plus size={13} />}
              onClick={() => {
                if (newJobOpen) {
                  setNewJobOpen(false);
                  return;
                }
                setNewJobRepoKey(newJobRepoOptions[0] ? `repo:${newJobRepoOptions[0].id}` : '');
                setNewJobCategory('feature');
                setNewJobPriority('P1');
                setNewJobGate('standard');
                setNewJobTitle('');
                setNewJobRationale('');
                setNewJobSteps('');
                setNewJobOpen(true);
              }}
            />
          </div>

          {newJobOpen && (
            <Card padding={3} variant="default">
              <div className="wb-repo-card-inner" style={{ gap: 8 }}>
                <div className="wb-panel-label">新建开发 / 维护工单</div>
                <select
                  className="wb-select"
                  aria-label="新建工单目标仓库"
                  value={newJobRepoKey}
                  onChange={(e) => setNewJobRepoKey(e.target.value)}
                >
                  <option value="">选择目标仓库（已归档仓库不参与）</option>
                  {newJobRepoOptions.map((repo) => (
                    <option key={repo.id} value={`repo:${repo.id}`}>{repo.name}</option>
                  ))}
                </select>
                <div className="wb-editor-row" style={{ flexWrap: 'wrap' }}>
                  <select
                    className="wb-select"
                    aria-label="新建工单类别"
                    value={newJobCategory}
                    onChange={(e) => setNewJobCategory(e.target.value as PatrolScope)}
                  >
                    <option value="feature">功能</option>
                    <option value="bugfix">修Bug</option>
                    <option value="deps">升级</option>
                    <option value="hygiene">文档卫生</option>
                  </select>
                  <select
                    className="wb-select"
                    aria-label="新建工单优先级"
                    value={newJobPriority}
                    onChange={(e) => setNewJobPriority(e.target.value as 'P0' | 'P1' | 'P2')}
                  >
                    <option value="P0">P0</option>
                    <option value="P1">P1</option>
                    <option value="P2">P2</option>
                  </select>
                  <select
                    className="wb-select"
                    aria-label="新建工单把关等级"
                    value={newJobGate}
                    onChange={(e) => setNewJobGate(e.target.value as GateLevel)}
                  >
                    <option value="light">原型探索 light</option>
                    <option value="standard">常规把关 standard</option>
                    <option value="strict">严格把关 strict</option>
                  </select>
                </div>
                <TextInput
                  label="工单标题"
                  value={newJobTitle}
                  onChange={setNewJobTitle}
                  placeholder="一句话说明要开发或维护的目标..."
                  size="sm"
                />
                <TextInput
                  label="背景说明"
                  value={newJobRationale}
                  onChange={setNewJobRationale}
                  placeholder="为什么需要这张工单、有哪些约束..."
                  size="sm"
                />
                <TextInput
                  label="验收步骤（每行一条）"
                  value={newJobSteps}
                  onChange={setNewJobSteps}
                  placeholder="例如：补充单元测试并通过 npm test"
                  size="sm"
                />
                <div className="wb-card-actions">
                  <Button label="取消新建" variant="ghost" size="sm" onClick={() => setNewJobOpen(false)} />
                  <Button
                    label="创建工单"
                    variant="primary"
                    size="sm"
                    isLoading={newJobBusy}
                    onClick={() => { void handleCreateWorkOrder(); }}
                  />
                </div>
              </div>
            </Card>
          )}

          {loading && !report && jobListMode === 'active' && activeJobs.length === 0 ? (
            <div className="wb-scroll-list">
              <Skeleton height={86} radius={3} />
              <Skeleton height={86} radius={3} />
              <Skeleton height={86} radius={3} />
            </div>
          ) : jobListMode === 'history' && historyJobs.length === 0 ? (
            <EmptyState
              title="暂无历史维护工单"
              description="已完成、已打回或已忽略的工单会保留在这里，可回看处理记录与交接单。"
              isCompact
            />
          ) : jobListMode === 'active' && activeJobs.length === 0 ? (
            <EmptyState
              title="暂无待处理维护工单"
              description={workspace
                ? '在「托管契约」开启仓库维护后，点击「立即扫描（规则）」或「AI 生成维护单」。'
                : presentation.description}
              isCompact
            />
          ) : visibleJobs.length === 0 ? (
            <EmptyState
              title={jobListMode === 'history' ? '当前来源下暂无历史工单' : '当前来源下暂无待处理工单'}
              description={jobListMode === 'history' ? '切换上方来源筛选查看其他历史记录。' : '切换上方来源筛选，或查看全部待派发工单。'}
              isCompact
            />
          ) : (
            <div className="wb-scroll-list">
              {visibleJobs.map((job) => {
                const generatedBy = generatedByMeta(job);
                if (jobListMode === 'history') {
                  const terminal = (job.status === 'accepted' || job.status === 'rejected' || job.status === 'dismissed')
                    ? TERMINAL_STATUS_META[job.status]
                    : null;
                  return (
                    <div key={job.id} className="wb-patrol-card" data-testid="patrol-history-job-card">
                      <Card padding={3} variant="default">
                        <div className="wb-repo-card-inner">
                          <div className="wb-repo-head">
                            <span className="wb-meta">{job.repoName}</span>
                            <div className="wb-repo-badges">
                              {terminal && <Badge label={terminal.label} variant={terminal.variant} />}
                              <Badge label={generatedBy.label} variant={generatedBy.variant} />
                              <Badge
                                label={ORIGIN_META[job.origin ?? 'patrol'].label}
                                variant={ORIGIN_META[job.origin ?? 'patrol'].variant}
                              />
                              <Badge
                                label={GATE_META[job.gateLevel ?? 'standard'].label}
                                variant={GATE_META[job.gateLevel ?? 'standard'].variant}
                              />
                              <Badge label={job.priority} variant={PRIORITY_VARIANT[job.priority]} />
                            </div>
                          </div>
                          <div className="wb-repo-title" style={{ whiteSpace: 'normal' }}>{job.title}</div>
                          <div className="wb-repo-desc" style={{ WebkitLineClamp: 4 }}>{job.rationale}</div>
                          {job.partRef && (
                            <div className="wb-meta">
                              选定配件：
                              <button
                                type="button"
                                style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', textDecoration: 'underline', color: 'inherit', font: 'inherit' }}
                                title="打开配件源码仓库"
                                onClick={() => onOpenUrl(job.partRef?.url || '')}
                              >
                                {job.partRef.fullName} <ExternalLink size={11} />
                              </button>
                              （{job.partRef.licenseName || '许可未核验'}）
                            </div>
                          )}
                          <div className="wb-meta">
                            更新时间：{job.updatedAt ? new Date(job.updatedAt).toLocaleString('zh-CN') : '—'}
                            {' · '}指派 Agent：{providerLabelFor(job)}
                          </div>
                          {job.feedback?.note && (
                            <div className="wb-repo-memo" data-testid="patrol-job-feedback-note">
                              处理/打回记录：{job.feedback.note}
                              {job.feedback.at ? `（${new Date(job.feedback.at).toLocaleString('zh-CN')}）` : ''}
                            </div>
                          )}
                          <div className="wb-editor-row" style={{ flexWrap: 'wrap' }}>
                            <Button
                              label={expandedJobIds[job.id] ? '收起详情' : '展开详情 / 预览交接单'}
                              variant="secondary"
                              size="sm"
                              onClick={() => toggleJobExpanded(job.id)}
                            />
                            <Button
                              label="复制交接单"
                              variant="secondary"
                              size="sm"
                              icon={<Copy size={13} />}
                              isLoading={jobActionId === job.id}
                              onClick={() => { void handleCopyHandoff(job); }}
                            />
                          </div>
                          {expandedJobIds[job.id] && renderJobDetail(job)}
                        </div>
                      </Card>
                    </div>
                  );
                }
                return (
                  <div key={job.id} className="wb-patrol-card" data-testid="patrol-job-card">
                    <Card padding={3} variant="default">
                      <div className="wb-repo-card-inner">
                        <div className="wb-repo-head">
                          {(() => {
                            const repo = repos.find((item) => `repo:${item.id}` === job.repoKey);
                            return repo?.url ? (
                              <button
                                type="button"
                                className="wb-meta"
                                style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', textDecoration: 'underline' }}
                                title="在右侧打开 GitHub 仓库视图"
                                onClick={() => onOpenUrl(repo.url)}
                              >
                                {job.repoName} <ExternalLink size={11} />
                              </button>
                            ) : (
                              <span className="wb-meta">{job.repoName}</span>
                            );
                          })()}
                          <div className="wb-repo-badges">
                            <Badge label={generatedBy.label} variant={generatedBy.variant} />
                            <Badge label={job.delta === 'new' ? '新增' : '持续'} variant={job.delta === 'new' ? 'info' : 'neutral'} />
                            <Badge
                              label={ORIGIN_META[job.origin ?? 'patrol'].label}
                              variant={ORIGIN_META[job.origin ?? 'patrol'].variant}
                            />
                            <Badge
                              label={GATE_META[job.gateLevel ?? 'standard'].label}
                              variant={GATE_META[job.gateLevel ?? 'standard'].variant}
                            />
                            <Badge label={job.priority} variant={PRIORITY_VARIANT[job.priority]} />
                          </div>
                        </div>
                        <div className="wb-repo-title" style={{ whiteSpace: 'normal' }}>{job.title}</div>
                        <div className="wb-repo-desc" style={{ WebkitLineClamp: 4 }}>{job.rationale}</div>
                        {job.partRef && (
                          <div className="wb-meta">
                            选定配件：
                            <button
                              type="button"
                              style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', textDecoration: 'underline', color: 'inherit', font: 'inherit' }}
                              title="打开配件源码仓库"
                              onClick={() => onOpenUrl(job.partRef?.url || '')}
                            >
                              {job.partRef.fullName} <ExternalLink size={11} />
                            </button>
                            （{job.partRef.licenseName || '许可未核验'}）
                          </div>
                        )}
                        <div className="wb-meta">
                          {CATEGORY_LABELS[job.category]} · 指派 Agent：{providerLabelFor(job)}
                          {' · '}红线 {job.brief.guardrailsApplied.length} 条
                          {job.brief.verifyCommands.length > 0 ? ` · 验收命令 ${job.brief.verifyCommands.length} 条` : ' · 未配置验收命令'}
                        </div>
                        {job.status === 'dispatched' && (
                          <div className="wb-meta">已复制交接单，等待外部 Agent 执行。</div>
                        )}
                        <div className="wb-editor-row" style={{ flexWrap: 'wrap' }}>
                          <Button
                            label={expandedJobIds[job.id] ? '收起详情' : '展开详情 / 预览交接单'}
                            variant="secondary"
                            size="sm"
                            onClick={() => toggleJobExpanded(job.id)}
                          />
                          <Button
                            label="复制交接单"
                            variant="primary"
                            size="sm"
                            icon={<Copy size={13} />}
                            isLoading={jobActionId === job.id}
                            onClick={() => { void handleCopyHandoff(job); }}
                          />
                          <Button
                            label="标记完成"
                            variant="secondary"
                            size="sm"
                            icon={<Check size={13} />}
                            isDisabled={jobActionId === job.id}
                            onClick={() => {
                              const partsJob = (job.origin ?? 'patrol') === 'parts';
                              void submitJobUpdate(
                                job.id,
                                { status: 'accepted' },
                                partsJob ? '已标记完成，并已将该配件沉淀至个人配件库' : '已标记维护工单完成',
                              );
                            }}
                          />
                          <Button
                            label="打回 / 记红线"
                            variant="ghost"
                            size="sm"
                            icon={<X size={13} />}
                            isDisabled={jobActionId === job.id}
                            onClick={() => {
                              setRejectOpenId(rejectOpenId === job.id ? null : job.id);
                              setRejectNote('');
                              setRejectPromote(false);
                              setRejectMarkAvoid(false);
                            }}
                          />
                          <Button
                            label="暂缓 7 天"
                            variant="ghost"
                            size="sm"
                            icon={<Clock size={13} />}
                            isDisabled={jobActionId === job.id}
                            onClick={() => { void handleRuleDismiss(job, 'snooze'); }}
                          />
                          <Button
                            label="忽略此类"
                            variant="ghost"
                            size="sm"
                            icon={<EyeOff size={13} />}
                            isDisabled={jobActionId === job.id}
                            onClick={() => { void handleRuleDismiss(job, 'ignore'); }}
                          />
                        </div>
                        {expandedJobIds[job.id] && renderJobDetail(job)}
                        {rejectOpenId === job.id && (
                          <div className="wb-panel-section" style={{ gap: 6 }}>
                            <TextInput
                              label="打回原因 / 新红线"
                              value={rejectNote}
                              onChange={setRejectNote}
                              placeholder="写下你否决的原因或必须遵守的约束..."
                              size="sm"
                              data-testid="patrol-reject-note"
                            />
                            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                              <input
                                type="checkbox"
                                data-testid="patrol-reject-promote"
                                checked={rejectPromote}
                                onChange={(e) => setRejectPromote(e.target.checked)}
                              />
                              同步写入本仓库维护红线
                            </label>
                            {(job.origin ?? 'patrol') === 'parts' && job.partRef && (
                              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                                <input
                                  type="checkbox"
                                  data-testid="patrol-reject-avoid"
                                  checked={rejectMarkAvoid}
                                  onChange={(e) => setRejectMarkAvoid(e.target.checked)}
                                />
                                同步将该配件标为淘汰（保留原备注并追加打回原因，同时移出本仓库采用记录）
                              </label>
                            )}
                            <div className="wb-card-actions">
                              <Button
                                label="取消打回"
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setRejectOpenId(null);
                                  setRejectMarkAvoid(false);
                                }}
                              />
                              <Button
                                label="确认打回"
                                variant="destructive"
                                size="sm"
                                isLoading={jobActionId === job.id}
                                onClick={() => { void handleReject(job); }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </Card>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {view === 'contracts' && (
        <div className="wb-scroll-list">
          <Card padding={3} variant="default">
            <div className="wb-repo-card-inner">
              <div className="wb-repo-head">
                <span className="wb-panel-label">自动巡检频率</span>
                <span className="wb-meta">L0 只读规划：只生成工单，不会自动改代码或写入 GitHub</span>
              </div>
              <SegmentedControl
                value={String(autoPatrolHours)}
                onChange={(v) => onUpdateAutoPatrol(Number(v))}
                label="定时自动巡检频率"
                size="sm"
                layout="fill"
              >
                <SegmentedControlItem value="0" label="不定时（打开页扫描）" />
                <SegmentedControlItem value="24" label="每天自动" />
                <SegmentedControlItem value="168" label="每周自动" />
              </SegmentedControl>
            </div>
          </Card>

          {sortedContractRepos.length === 0 ? (
            <EmptyState
              title="当前账号没有可托管的个人仓库"
              description="同步 GitHub 数据后，可在这里为每个仓库开启维护契约。"
              isCompact
            />
          ) : sortedContractRepos.map((repo) => {
            const repoKey = `repo:${repo.id}`;
            const policy = policies[repoKey] || defaultPolicy();
            const meta = repoMeta[repoKey] || {};
            const status = meta.status as RepoStatus | undefined;
            const isArchived = status === 'archived';
            const verifyValue = verifyDrafts[repoKey] ?? policy.verifyCommands.join('; ');
            return (
              <Card key={repo.id} padding={3} variant="default">
                <div className="wb-repo-card-inner">
                  <div className="wb-repo-head">
                    <div className="wb-repo-title-wrap">
                      <span className="wb-repo-title">{repo.name}</span>
                      <Badge label={status ? REPO_STATUS_LABELS[status] : '未标注'} variant="neutral" />
                      {isArchived && <Badge label="已归档不生成工单" variant="neutral" />}
                    </div>
                    <Button
                      label={policy.enabled ? '已开启维护' : '开启维护'}
                      variant={policy.enabled ? 'secondary' : 'primary'}
                      size="sm"
                      isDisabled={isArchived}
                      onClick={() => { void savePolicyPatch(repoKey, { enabled: !policy.enabled }); }}
                    />
                  </div>
                  <div className="wb-meta">
                    本地目录：{meta.localPath ? meta.localPath : '未绑定（只做规则巡检，不做本地扫描）'}
                  </div>
                  <div className="wb-panel-section" style={{ gap: 6 }}>
                    <span className="wb-panel-label">维护范围</span>
                    <div className="wb-chip-row">
                      {ALL_SCOPES.map((scope) => {
                        const selected = policy.scopes.includes(scope);
                        return (
                          <button
                            key={scope}
                            type="button"
                            className={`wb-sort-chip${selected ? ' is-active' : ''}`}
                            style={{ border: '1px solid var(--color-border)', height: 28 }}
                            aria-pressed={selected}
                            onClick={() => {
                              const scopes = selected
                                ? policy.scopes.filter((item) => item !== scope)
                                : [...policy.scopes, scope];
                              void savePolicyPatch(repoKey, { scopes });
                            }}
                          >
                            {SCOPE_LABELS[scope]}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="wb-editor-row" style={{ flexWrap: 'wrap' }}>
                    <select
                      className="wb-select"
                      style={{ maxWidth: 220 }}
                      value={policy.preferredProviderId && !providers.some((provider) => provider.id === policy.preferredProviderId)
                        ? '__missing__'
                        : (policy.preferredProviderId || '')}
                      onChange={(e) => {
                        if (e.target.value === '__missing__') return;
                        void savePolicyPatch(repoKey, { preferredProviderId: e.target.value || null });
                      }}
                    >
                      <option value="">默认指派：跟随当前默认引擎</option>
                      {policy.preferredProviderId && !providers.some((provider) => provider.id === policy.preferredProviderId) && (
                        <option value="__missing__" disabled>原指派引擎已删除，请重新选择</option>
                      )}
                      {providers.map((provider) => (
                        <option key={provider.id} value={provider.id}>
                          {provider.name}
                        </option>
                      ))}
                    </select>
                    <select
                      className="wb-select"
                      style={{ maxWidth: 140 }}
                      value={String(policy.cadenceDays)}
                      onChange={(e) => {
                        void savePolicyPatch(repoKey, { cadenceDays: Number(e.target.value) as PatrolCadenceDays });
                      }}
                    >
                      <option value="0">手动维护</option>
                      <option value="7">每 7 天</option>
                      <option value="14">每 14 天</option>
                      <option value="30">每 30 天</option>
                    </select>
                  </div>
                  <div className="wb-editor-row" style={{ alignItems: 'flex-end' }}>
                    <div style={{ flex: 1, minWidth: 180 }}>
                      <TextInput
                        label="验收命令（分号分隔，最多 6 条）"
                        value={verifyValue}
                        onChange={(value) => setVerifyDrafts((prev) => ({ ...prev, [repoKey]: value }))}
                        placeholder="npm test"
                        size="sm"
                      />
                    </div>
                    <Button
                      label="保存验收命令"
                      variant="secondary"
                      size="sm"
                      onClick={async () => {
                        const commands = verifyValue.split(/[\n;]+/).map((item) => item.trim()).filter(Boolean);
                        const ok = await savePolicyPatch(repoKey, { verifyCommands: commands });
                        if (ok) {
                          setVerifyDrafts((prev) => {
                            const next = { ...prev };
                            delete next[repoKey];
                            return next;
                          });
                        }
                      }}
                    />
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {view === 'guardrails' && (
        <div className="wb-scroll-list">
          <div className="wb-panel-section" style={{ gap: 8 }}>
            <div className="wb-panel-label">维护红线（越用越懂你的踩坑记录）</div>
            <div className="wb-editor-row" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <select
                className="wb-select"
                style={{ maxWidth: 200 }}
                value={newGuardrailScope}
                onChange={(e) => setNewGuardrailScope(e.target.value)}
              >
                {guardrailScopeOptions.map((scopeKey) => (
                  <option key={scopeKey} value={scopeKey}>
                    {scopeKey === 'global' ? '全局红线' : repoNameByKey(scopeKey)}
                  </option>
                ))}
              </select>
              <div style={{ flex: 1, minWidth: 180 }}>
                <TextInput
                  label="新增维护红线"
                  value={newGuardrail}
                  onChange={setNewGuardrail}
                  placeholder="如：不要改动公开 API 或数据库 schema"
                  size="sm"
                />
              </div>
              <Button
                label="添加红线"
                variant="primary"
                size="sm"
                icon={<Plus size={13} />}
                isLoading={guardrailBusy}
                onClick={() => { void addGuardrail(); }}
              />
            </div>
            {renderGuardrailGroup('global', guardrails.global || [])}
            {Object.entries(guardrails.byRepo || {}).map(([scopeKey, entries]) =>
              renderGuardrailGroup(scopeKey, entries),
            )}
          </div>

          <Divider variant="subtle" />

          <div className="wb-panel-section" style={{ gap: 8 }}>
            <div className="wb-panel-head">
              <span className="wb-panel-label">已忽略 / 暂缓提醒（{rules.length}）</span>
              <Shield size={14} />
            </div>
            {rules.length === 0 ? (
              <span className="wb-meta">暂无降噪规则。对维护工单点「暂缓 7 天」或「忽略此类」后会出现在这里。</span>
            ) : rules.map((rule) => (
              <Card key={rule.id} padding={3} variant="default">
                <div className="wb-repo-card-inner">
                  <div className="wb-repo-head">
                    <span className="wb-repo-title" style={{ whiteSpace: 'normal' }}>
                      {rule.repoKey === '*' ? '全局' : repoNameByKey(rule.repoKey)} · {rule.category === '*' ? '全部类别' : CATEGORY_LABELS[rule.category]}
                    </span>
                    <Badge
                      label={rule.action === 'ignore'
                        ? '永久忽略'
                        : (rule.until && Date.parse(rule.until) > Date.now() ? '暂缓中' : '已到期')}
                      variant={rule.action === 'ignore' || !(rule.until && Date.parse(rule.until) > Date.now()) ? 'neutral' : 'info'}
                    />
                  </div>
                  <div className="wb-meta">
                    {rule.action === 'snooze' && rule.until ? `暂缓至 ${new Date(rule.until).toLocaleString('zh-CN')}` : '已忽略此类提醒'}
                    {rule.reason ? ` · ${rule.reason}` : ''}
                  </div>
                  <div className="wb-editor-row">
                    <span className="wb-meta" style={{ overflowWrap: 'anywhere' }}>
                      指纹：{rule.fingerprint === '*' ? '全部（此类）' : rule.fingerprint}
                    </span>
                    <Button
                      label="恢复提醒"
                      variant="secondary"
                      size="sm"
                      onClick={() => { void restoreRule(rule.id); }}
                    />
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
