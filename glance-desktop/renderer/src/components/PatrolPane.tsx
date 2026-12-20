import type { PageNotifier } from '../page-feedback';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Plus, RefreshCw, Sparkles } from 'lucide-react';
import { patrolPresentation } from '../data-status.mjs';
import { AiEngineBar } from './AiEngineBar';
import { renderPatrolContractsView } from './PatrolContractsView';
import { renderPatrolGuardrailsView, type GuardrailInput } from './PatrolGuardrailsView';
import { renderPatrolJobCard } from './PatrolJobCard';
import { JOB_ORIGIN_FILTERS, friendlyError } from './patrol-ui';
import { createPatrolPolicyQueue } from './patrol-policy-queue';
import type {
  AiActivityPayload,
  DashboardDataResponse,
  GateLevel,
  GeneratePatrolJobsResult,
  GuardrailMap,
  JobOrigin,
  MaintenanceJob,
  MaintenanceJobStatus,
  ModelConfigPublic,
  ModelProviderPublic,
  PatrolDeltaSummary,
  PatrolPolicyPatch,
  PatrolReport,
  PatrolScope,
  PatrolWorkspace,
  RepoItem,
  RepoMetaMap,
  WorkbenchAPI,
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
  backgroundError?: string | null;
  dashboardSource?: { batch: DashboardDataResponse | null; report: PatrolReport | null; error: string | null; pending: boolean };
  onGenerate?: WorkbenchAPI['generatePatrolJobs'];
  latestAiResult?: GeneratePatrolJobsResult | null;
  sharedUnknownDependencyRepoCount?: number;
  policyQueue?: ReturnType<typeof createPatrolPolicyQueue>;
  onNotify: PageNotifier;
}

type PatrolView = 'jobs' | 'contracts' | 'guardrails';
const FINDINGS_PAGE_SIZE = 24;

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
  backgroundError,
  dashboardSource,
  onGenerate,
  latestAiResult,
  sharedUnknownDependencyRepoCount,
  policyQueue,
  onNotify,
}) => {
  const [view, setView] = useState<PatrolView>('jobs');
  const [jobListMode, setJobListMode] = useState<'active' | 'history'>('active');
  const [localReport, setReport] = useState<PatrolReport | null>(null);
  const report = dashboardSource ? dashboardSource.report : localReport;
  const [workspace, setWorkspace] = useState<PatrolWorkspace | null>(null);
  const [deltaResult, setDeltaResult] = useState<{ summary: PatrolDeltaSummary; report: PatrolReport } | null>(null);
  const deltaSummary = deltaResult?.summary;
  const localUnknownDependencyRepoCount = report && deltaResult?.report.checkedAt === report.checkedAt &&
    deltaResult.report.batchId === report.batchId ? deltaSummary?.unknownDependencyRepoCount ?? 0 : 0;
  const unknownDependencyRepoCount = sharedUnknownDependencyRepoCount ?? localUnknownDependencyRepoCount;
  const [loading, setLoading] = useState(!dashboardSource);
  const [aiLoading, setAiLoading] = useState(false);
  const [operationError, setOperationError] = useState<{
    batch: DashboardDataResponse | null; title: string; message: string;
  } | null>(null);
  const currentBatch = useRef(dashboardSource?.batch ?? null);
  currentBatch.current = dashboardSource?.batch ?? null;
  const activeOperationError = operationError?.batch === currentBatch.current ? operationError : null;
  const error = dashboardSource?.error ?? (!dashboardSource ? activeOperationError?.message : null) ?? null;
  const sharedPending = dashboardSource?.pending ?? false;
  const useDashboard = Boolean(dashboardSource);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [aiNotice, setAiNotice] = useState<string | null>(null);
  const [localAiResult, setLastAiResult] = useState<GeneratePatrolJobsResult | null>(null);
  const lastAiResult = latestAiResult === undefined ? localAiResult : latestAiResult;
  const [findingLimit, setFindingLimit] = useState(FINDINGS_PAGE_SIZE);
  useEffect(() => { setFindingLimit(FINDINGS_PAGE_SIZE); }, [report?.batchId, report?.checkedAt]);
  const [expandedJobIds, setExpandedJobIds] = useState<Record<string, boolean>>({});
  const [expandedContracts, setExpandedContracts] = useState<Record<string, boolean>>({});
  const [traceFocus, setTraceFocus] = useState<{ id: string | null; token: number }>({ id: null, token: 0 });
  const [jobActionId, setJobActionId] = useState<string | null>(null);
  const [moreOpenJobId, setMoreOpenJobId] = useState<string | null>(null);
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

  const [newGuardrailScope, setNewGuardrailScope] = useState('global');
  const [newGuardrail, setNewGuardrail] = useState('');
  const [guardrailBusy, setGuardrailBusy] = useState(false);

  const patrolRequest = useRef(0);
  const workspaceRequest = useRef(0);
  const [mountQueue] = useState(() => createPatrolPolicyQueue((repoKey, patch) => window.workbenchAPI.savePatrolPolicy(repoKey, patch)));
  const policySession = policyQueue ?? mountQueue;
  useEffect(() => policySession.subscribe(() => {
    setWorkspace(prev => prev ? { ...prev, policies: policySession.snapshot() } : prev);
  }), [policySession]);
  const mountedRef = useRef(true);

  const applyLocalWorkspace = useCallback((update: React.SetStateAction<PatrolWorkspace | null>) => {
    if (!mountedRef.current) return;
    workspaceRequest.current++;
    setWorkspace(update);
  }, []);
  const loadWorkspace = useCallback(async () => {
    if (typeof window.workbenchAPI.getPatrolWorkspace !== 'function') return;
    const requestId = ++workspaceRequest.current;
    const policyRevision = policySession.revision();
    try {
      const next = await window.workbenchAPI.getPatrolWorkspace();
      if (requestId !== workspaceRequest.current) return;
      policySession.load(next?.policies || {}, policyRevision);
      setWorkspace(next ? { ...next, policies: policySession.snapshot() } : next);
      setWorkspaceError(null);
    } catch (err) {
      if (requestId !== workspaceRequest.current) return;
      const message = friendlyError(err, '本地维护记忆读取失败');
      setWorkspaceError(message);
    }
  }, [policySession]);

  const runPatrol = useCallback(async (deep = false, forceRefresh = false, providerId?: string | null) => {
    const requestId = ++patrolRequest.current;
    const batch = currentBatch.current;
    if (forceRefresh) onNotify.begin?.('patrol-scan');
    setAiNotice(null);
    if (deep) setAiLoading(true);
    else setLoading(true);
    setOperationError(null);
    try {
      const res = deep
        ? await window.workbenchAPI.runPatrol(true, forceRefresh, providerId)
        : await window.workbenchAPI.runPatrol(false, forceRefresh);
      if (requestId !== patrolRequest.current) return;
      setReport(res);
      if (deep && res.aiError) setAiNotice(res.aiError);
    } catch (err) {
      if (requestId !== patrolRequest.current) return;
      const message = friendlyError(err, '仓库巡检失败');
      if (batch === currentBatch.current) {
        setOperationError({ batch, title: '独立巡检请求失败', message });
      }
    } finally {
      if (requestId === patrolRequest.current) {
        setLoading(false);
        setAiLoading(false);
      }
    }
  }, [onNotify]);

  const runGenerate = useCallback(async (useAi = false, forceRefresh = true) => {
    if (useAi && !hasActiveModel) return;
    const generate = onGenerate || window.workbenchAPI.generatePatrolJobs;
    if (typeof generate !== 'function') {
      await runPatrol(useAi, forceRefresh, useAi ? modelConfig?.activeId ?? null : undefined);
      return;
    }
    const notify = onNotify.begin?.('patrol-scan') ?? onNotify;
    const requestId = ++patrolRequest.current;
    const batch = currentBatch.current;
    if (useAi) setAiLoading(true);
    else setLoading(true);
    setOperationError(null);
    setAiNotice(null);
    if (useAi) setLastAiResult(null);
    try {
      const res = await generate({ forceRefresh, useAi, ...(useAi ? { defaultProviderId: modelConfig?.activeId ?? null } : {}) });
      if (requestId !== patrolRequest.current) return;
      setReport(res.report);
      if (useAi) setLastAiResult(res);
      setDeltaResult({ summary: res.deltaSummary, report: res.report });
      applyLocalWorkspace((prev) => prev ? {
        ...prev,
        jobs: res.jobs, jobCounts: res.jobCounts,
        baselineCapturedAt: res.deltaSummary.baselineCapturedAt,
      } : {
        policies: {},
        rules: [],
        guardrails: { global: [], byRepo: {} },
        jobs: res.jobs, jobCounts: res.jobCounts,
        baselineCapturedAt: res.deltaSummary.baselineCapturedAt,
      });
      if (!workspace && typeof window.workbenchAPI.getPatrolWorkspace === 'function') {
        const workspaceVersion = ++workspaceRequest.current;
        const policyRevision = policySession.revision();
        try {
          const latest = await window.workbenchAPI.getPatrolWorkspace();
          if (requestId !== patrolRequest.current || !mountedRef.current) return;
          if (latest && workspaceVersion === workspaceRequest.current) {
            policySession.load(latest.policies, policyRevision);
            applyLocalWorkspace({
              ...latest, policies: policySession.snapshot(),
              jobs: res.jobs, jobCounts: res.jobCounts,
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
      if (res.report.stale) {
        // The report carries the single final stale-data outcome below.
        if (res.aiError) setAiNotice(res.aiError);
      } else if (res.aiError) {
        setAiNotice(res.aiError);
      } else if (res.aiUsed) {
        notify(`已用 ${res.providerName || '默认模型'} 生成 AI 维护工单`);
      } else if (managedCount === 0) {
        notify(archivedSkipped > 0
          ? '没有可生成工单的托管仓库（已归档仓库已跳过）'
          : '尚无已开启托管契约的仓库，未生成维护工单', 'info');
      } else if (candidateCount === 0) {
        notify((res.deltaSummary.unknownDependencyRepoCount ?? 0) > 0
          ? '未新建工单，部分依赖范围未知，不能判定为零依赖'
          : '本次扫描未发现需要新建或更新的维护工单', 'info');
      } else {
        notify('已按规则完成扫描并生成维护工单');
      }
    } catch (err) {
      if (requestId !== patrolRequest.current) return;
      const message = friendlyError(err, '仓库巡检失败');
      const title = useAi ? 'AI 生成维护工单失败' : '手动规则扫描未完成';
      if (batch === currentBatch.current) setOperationError({ batch, title, message });
    } finally {
      if (requestId === patrolRequest.current) {
        setLoading(false);
        setAiLoading(false);
      }
    }
  }, [applyLocalWorkspace, hasActiveModel, modelConfig?.activeId, policySession, onNotify, onGenerate, runPatrol, workspace]);

  useEffect(() => {
    mountedRef.current = true;
    void loadWorkspace();
    if (!useDashboard) void runPatrol(false, false);
    return () => {
      mountedRef.current = false;
      patrolRequest.current++;
      workspaceRequest.current++;
    };
  }, [loadWorkspace, runPatrol, useDashboard]);

  useEffect(() => {
    if (refreshToken > 0) void loadWorkspace();
  }, [refreshToken, loadWorkspace]);

  const resolvePolicySave = useCallback(async (save: Promise<boolean>) => {
    try {
      return await save;
    } catch {
      // The account-scoped queue keeps the field-specific receipt even when
      // this pane has closed. Reload here only to reconcile the displayed policy.
      if (mountedRef.current) void loadWorkspace();
      return false;
    }
  }, [loadWorkspace]);

  const submitJobUpdate = useCallback(async (
    jobId: string,
    patch: { status: MaintenanceJobStatus; feedbackNote?: string; promoteToGuardrail?: boolean; markPartAvoid?: boolean },
    successMsg: string,
  ) => {
    const notify = onNotify.begin?.('job-update:' + jobId) ?? onNotify;
    if (typeof window.workbenchAPI.updateMaintenanceJob !== 'function') {
      notify('当前会话不支持更新维护工单', 'error');
      return null;
    }
    setJobActionId(jobId);
    try {
      const res = await window.workbenchAPI.updateMaintenanceJob(jobId, patch);
      applyLocalWorkspace((prev) => prev ? { ...prev, jobs: res.jobs, jobCounts: res.jobCounts, guardrails: res.guardrails } : prev);
      notify(successMsg);
      return res;
    } catch (err) {
      notify(friendlyError(err, '维护工单更新失败'), 'error');
      return null;
    } finally {
      setJobActionId(null);
    }
  }, [applyLocalWorkspace, onNotify]);

  const handleCopyHandoff = async (job: MaintenanceJob) => {
    const notify = onNotify?.begin?.('copy-handoff:' + job.id) ?? onNotify;
    setJobActionId(job.id);
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('当前环境不支持剪贴板写入');
      }
      await navigator.clipboard.writeText(job.brief.handoffPrompt);
      if (typeof window.workbenchAPI.updateMaintenanceJob === 'function' && job.status === 'ready') {
        const res = await window.workbenchAPI.updateMaintenanceJob(job.id, { status: 'dispatched' });
        applyLocalWorkspace((prev) => prev ? { ...prev, jobs: res.jobs, jobCounts: res.jobCounts, guardrails: res.guardrails } : prev);
        notify?.('已复制交接单，并将工单标记为已派发');
      } else {
        notify?.('已复制交接单');
      }
    } catch (err) {
      notify?.(friendlyError(err, '复制交接单失败'), 'error');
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
    const notify = onNotify.begin?.('create-work-order') ?? onNotify;
    if (typeof window.workbenchAPI.createWorkOrder !== 'function') {
      notify('当前会话不支持新建工单', 'error');
      return;
    }
    const title = newJobTitle.trim();
    if (!title) {
      notify('请先填写工单标题', 'error');
      return;
    }
    if (!newJobRepoKey) {
      notify('请先选择目标仓库', 'error');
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
      applyLocalWorkspace((prev) => prev
        ? { ...prev, jobs: res.jobs, jobCounts: res.jobCounts }
        : {
            policies: {},
            rules: [],
            guardrails: { global: [], byRepo: {} },
            jobs: res.jobs, jobCounts: res.jobCounts,
            baselineCapturedAt: null,
          });
      setNewJobOpen(false);
      setNewJobTitle('');
      setNewJobRationale('');
      setNewJobSteps('');
      setJobOriginFilter('all');
      notify(res?.deduplicated ? '已刷新同指纹的活跃工单' : '已新建开发工单');
    } catch (err) {
      if (mountedRef.current) notify(friendlyError(err, '新建工单失败'), 'error');
    } finally {
      if (mountedRef.current) setNewJobBusy(false);
    }
  };

  const handleRuleDismiss = async (job: MaintenanceJob, action: 'snooze' | 'ignore') => {
    const notify = onNotify.begin?.('rule-dismiss:' + job.id) ?? onNotify;
    if (typeof window.workbenchAPI.savePatrolRule !== 'function' ||
        typeof window.workbenchAPI.updateMaintenanceJob !== 'function') {
      notify('当前会话不支持降噪规则', 'error');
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
      applyLocalWorkspace((prev) => prev ? { ...prev, rules } : prev);
      const res = await window.workbenchAPI.updateMaintenanceJob(job.id, { status: 'dismissed' });
      applyLocalWorkspace((prev) => prev ? { ...prev, rules, jobs: res.jobs, jobCounts: res.jobCounts, guardrails: res.guardrails } : prev);
      setRejectOpenId(null);
      notify(action === 'snooze' ? '已暂缓 7 天，期间不再重复提醒' : '已忽略此类提醒，可在「红线与降噪」中恢复');
    } catch (err) {
      notify(friendlyError(err, '降噪规则保存失败'), 'error');
    } finally {
      setJobActionId(null);
    }
  };

  const saveGuardrail = useCallback(async (scopeKey: string, input: GuardrailInput) => {
    const notify = onNotify.begin?.('guardrail:' + scopeKey) ?? onNotify;
    if (typeof window.workbenchAPI.saveRepoGuardrail !== 'function') return false;
    setGuardrailBusy(true);
    try {
      const guardrails: GuardrailMap = await window.workbenchAPI.saveRepoGuardrail(scopeKey, input);
      applyLocalWorkspace((prev) => prev ? { ...prev, guardrails } : prev);
      notify('维护红线已更新');
      return true;
    } catch (err) {
      notify(friendlyError(err, '维护红线保存失败'), 'error');
      return false;
    } finally {
      setGuardrailBusy(false);
    }
  }, [applyLocalWorkspace, onNotify]);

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
    const notify = onNotify.begin?.('restore-rule:' + ruleId) ?? onNotify;
    if (typeof window.workbenchAPI.savePatrolRule !== 'function') return;
    try {
      const rules = await window.workbenchAPI.savePatrolRule({ deleteId: ruleId });
      applyLocalWorkspace((prev) => prev ? { ...prev, rules } : prev);
      notify('已恢复该类提醒');
    } catch (err) {
      notify(friendlyError(err, '恢复提醒失败'), 'error');
    }
  };

  const policies = workspace?.policies || {};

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
  const stageCount = (stage: 'ready' | 'dispatched' | 'accepted') =>
    workspace?.jobCounts?.[stage] ?? workspace?.jobs.filter(job => job.status === stage).length ?? 0;
  const workspaceCount = (value: number) => workspace && !workspaceError ? value : '未知';
  const suppressedCount = deltaSummary?.suppressedCount ?? 0;
  const newCount = deltaSummary?.newCount ?? (workspace?.jobs || []).filter((job) => job.delta === 'new').length;
  const openTraceDetail = (traceId?: string | null) => {
    if (!traceId) return;
    setTraceFocus((prev) => ({ id: traceId, token: prev.token + 1 }));
  };
  const toggleJobExpanded = (jobId: string) => {
    setExpandedJobIds((prev) => ({ ...prev, [jobId]: !prev[jobId] }));
  };
  const toggleReject = (job: MaintenanceJob) => {
    setRejectOpenId(rejectOpenId === job.id ? null : job.id);
    setRejectNote('');
    setRejectPromote(false);
    setRejectMarkAvoid(false);
  };
  const handleAcceptJob = (job: MaintenanceJob) => {
    const partsJob = (job.origin ?? 'patrol') === 'parts';
    void submitJobUpdate(
      job.id,
      { status: 'accepted' },
      partsJob ? '已标记完成，并已将该配件沉淀至个人配件库' : '已标记维护工单完成',
    );
  };
  const aiConclusion = lastAiResult && (lastAiResult.aiSummary || lastAiResult.aiRawReply)
    ? {
        providerName: lastAiResult.providerName || report?.providerName || '默认模型',
        providerKind: lastAiResult.providerKind || null,
        durationMs: lastAiResult.durationMs,
        aiSummary: lastAiResult.aiSummary || null,
        aiRawReply: lastAiResult.aiRawReply || null,
        traceId: lastAiResult.traceId || null,
        generatedAt: lastAiResult.generatedAt ?? null,
        batchId: lastAiResult.report.batchId ?? null,
        scanCheckedAt: lastAiResult.report.checkedAt,
      }
    : report?.aiSummary
      ? {
          providerName: report.providerName || '默认模型',
          providerKind: null as 'cli' | 'api' | null,
          durationMs: undefined as number | undefined,
          aiSummary: report.aiSummary,
          aiRawReply: null as string | null,
          traceId: null as string | null,
          generatedAt: null,
          batchId: report.batchId ?? null,
          scanCheckedAt: report.checkedAt,
        }
      : null;

  const showingPreviousReport = Boolean(loading || aiLoading || sharedPending || activeOperationError || error || report?.stale);
  const presentation = patrolPresentation(report, loading || aiLoading || sharedPending, error);
  const repoInputsKnown = !dashboardSource || (Boolean(report) && !report?.stale && !(report?.sourceTruncated ?? report?.truncated) && !sharedPending);

  return (
    <div className="wb-pane">
      {dashboardSource?.error && <Banner status="error" title={sharedPending ? "上次同步未能核对巡检数据" : "本次同步未能核对巡检数据"} description={dashboardSource.error} />}
      {activeOperationError && !sharedPending && (
        <div data-testid="patrol-operation-error" style={{ display: 'contents' }}>
          <Banner status="error" title={activeOperationError.title} description={activeOperationError.message} />
        </div>
      )}
      {workspaceError && (
        <Banner status="error" title={workspace ? '本地维护记忆读取失败，显示上次结果' : '本地维护记忆读取失败，原文件未改动'} description={workspaceError} />
      )}
      {backgroundError && !dashboardSource?.error && !report?.stale && !report?.truncated && (
        <Banner status="warning" title="定时巡检未完成" description={backgroundError} collapsible={false} />
      )}
      <div className="wb-pane-head">
        <div>
          <Heading level={5} className="wb-section-heading">巡检与维护工单</Heading>
          <span className="wb-meta" data-testid="patrol-snapshot-time" data-checked-at={report?.checkedAt}>
            {report
              ? `${report.stale ? '缓存时间（回源失败）：' : '上次扫描：'}${new Date(report.checkedAt).toLocaleString('zh-CN')}`
              : loading || sharedPending ? '正在扫描...' : '尚无成功巡检'}
            {(loading || aiLoading || sharedPending) && report && ' · 正在扫描，暂显示上次结果'}
            {workspace?.baselineCapturedAt ? ` · 基线：${new Date(workspace.baselineCapturedAt).toLocaleString('zh-CN')}` : ''}
          </span>
        </div>
        <div className="wb-card-actions">
          <Button
            label="立即扫描（规则）"
            variant="primary"
            size="sm"
            icon={<RefreshCw size={13} />}
            isLoading={loading}
            onClick={() => runGenerate(false, true)}
          />
          {hasActiveModel ? (
            <Button
              label="AI 生成维护单"
              variant="secondary"
              size="sm"
              icon={<Sparkles size={13} />}
              isLoading={aiLoading}
              onClick={() => runGenerate(true, true)}
            />
          ) : (
            <Button label="配置 AI" variant="secondary" size="sm"
              isDisabled={!onOpenAccess} onClick={onOpenAccess} />
          )}
        </div>
      </div>

      <AiEngineBar
        aiActivity={aiActivity}
        config={modelConfig}
        onConfigChange={onConfigChange}
        onOpenAccess={hasActiveModel ? onOpenAccess : undefined}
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

      {view === 'jobs' && (
        <>
          <div data-testid="patrol-findings" className="wb-panel-section wb-patrol-findings">
            <Heading level={5} className="wb-section-heading">规则巡检发现</Heading>
            {!report ? (
              <div className="wb-meta">{presentation.description}</div>
            ) : (
              <>
                <div className="wb-meta">
                  {showingPreviousReport ? '上一批结果' : '本批已返回'} {report.findings.length} 条
                  {report.sourceTruncated ? ' · 数据源未完整返回' : ''}
                </div>
                {report.findings.length === 0 ? (
                  <div className="wb-meta">{presentation.title}</div>
                ) : (
                  <div className="wb-scroll-list wb-patrol-findings-list">
                    {report.findings.slice(0, findingLimit).map(finding => (
                      <div key={finding.id} className="wb-panel-section" data-testid="patrol-raw-finding">
                        <div className="wb-repo-head">
                          <span className="wb-repo-title">{finding.title}</span>
                          {finding.priority === 'P0' ? <Badge label="P0" variant="error" />
                            : <span className="wb-meta">{finding.priority}</span>}
                        </div>
                        <div className="wb-patrol-finding-footer">
                          <span className="wb-meta-wrap">{finding.repo} · {finding.reason}</span>
                          <Button label="查看来源" variant="ghost" size="sm" onClick={() => onOpenUrl(finding.targetUrl || finding.repoUrl)} />
                        </div>
                      </div>
                    ))}
                    {findingLimit < report.findings.length && (
                      <Button label={`显示更多发现（已显示 ${findingLimit} / ${report.findings.length}）`}
                        variant="secondary" size="sm" onClick={() => setFindingLimit(value => value + FINDINGS_PAGE_SIZE)} />
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {repoInputsKnown && workspace && !workspaceError && managedRepoCount === 0 && (
            <div className="wb-ai-managed-empty" data-testid="patrol-no-managed-banner">
              <p className="wb-meta-wrap">尚未开启托管。规则发现仍可查看；AI 工单只针对已托管、未归档的仓库。</p>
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
                  <Badge label={!showingPreviousReport && aiConclusion.batchId && aiConclusion.batchId === report?.batchId ? "本次 AI 结论" : "历史 AI 结论"} variant="info" />
                  <span className="wb-meta">
                    执行引擎：{aiConclusion.providerName}（{aiConclusion.providerKind === 'cli' ? '本机 CLI' : aiConclusion.providerKind === 'api' ? '云端 API' : '引擎类型未记录'}）
                    {typeof aiConclusion.durationMs === 'number' ? ` · 耗时 ${(aiConclusion.durationMs / 1000).toFixed(1)}s` : ''}
                  </span>
                </div>
                <div className="wb-meta-wrap">
                  生成时间：{aiConclusion.generatedAt ? new Date(aiConclusion.generatedAt).toLocaleString('zh-CN') : '旧记录未记载'} ·
                  扫描批次：{aiConclusion.batchId || '旧记录未记载'}
                  {aiConclusion.scanCheckedAt ? ` · 扫描时间：${new Date(aiConclusion.scanCheckedAt).toLocaleString('zh-CN')}` : ''}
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

          <div className="wb-patrol-summary" data-testid="patrol-summary-strip">
            <span>托管 {repoInputsKnown && workspace && !workspaceError ? managedRepoCount : '未知'} 仓</span>
            <span aria-hidden="true">·</span>
            <span>新增变化 {workspaceCount(newCount)}</span>
            <span aria-hidden="true">·</span>
            <span>待派发 {workspaceCount(stageCount('ready'))}</span>
            <span aria-hidden="true">·</span>
            <span>已派发 {workspaceCount(stageCount('dispatched'))}</span>
            <span aria-hidden="true">·</span>
            <span>已完成 {workspaceCount(stageCount('accepted'))}</span>
            <span aria-hidden="true">·</span>
            <span>已降噪 {workspaceCount(suppressedCount)}</span>
            {!showingPreviousReport && unknownDependencyRepoCount > 0 && (
              <span data-testid="patrol-dependency-scope-unknown">· {unknownDependencyRepoCount} 仓依赖范围未知</span>
            )}
          </div>

          <div className="wb-chip-row wb-patrol-filter-bar">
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
            </div>
            <div className="wb-patrol-mode-switch">
              <button
                type="button"
                className={`wb-sort-chip${jobListMode === 'active' ? ' is-active' : ''}`}
                data-testid="patrol-jobs-active-tab"
                aria-pressed={jobListMode === 'active'}
                onClick={() => setJobListMode('active')}
              >
                待处理 ({workspaceCount(activeJobs.length)})
              </button>
              <button
                type="button"
                className={`wb-sort-chip${jobListMode === 'history' ? ' is-active' : ''}`}
                data-testid="patrol-jobs-history-tab"
                aria-pressed={jobListMode === 'history'}
                onClick={() => setJobListMode('history')}
              >
                历史 ({workspaceCount(historyJobs.length)})
              </button>
              <Button
                label="新建工单"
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

          {!workspace && workspaceError ? (
            <EmptyState title="无法确认维护工单数量" description="本地读取失败，不代表没有工单。" isCompact />
          ) : !workspace && (loading || sharedPending || !report) ? (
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
                ? (hasActiveModel
                  ? '在「托管契约」开启仓库维护后，点击「立即扫描（规则）」或「AI 生成维护单」。'
                  : '在「托管契约」开启仓库维护后，点击「立即扫描（规则）」。')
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
              {visibleJobs.map((job) => renderPatrolJobCard({
                job,
                mode: jobListMode,
                expanded: Boolean(expandedJobIds[job.id]),
                moreOpen: moreOpenJobId === job.id,
                actionBusy: jobActionId === job.id,
                rejectOpen: rejectOpenId === job.id,
                rejectNote,
                rejectPromote,
                rejectMarkAvoid,
                repos,
                providers,
                onOpenUrl,
                onToggleExpanded: toggleJobExpanded,
                onToggleMore: (jobId) => {
                  setMoreOpenJobId((prev) => (prev === jobId ? null : jobId));
                },
                onCopyHandoff: (target) => { void handleCopyHandoff(target); },
                onAccept: handleAcceptJob,
                onToggleReject: (target) => {
                  setMoreOpenJobId(null);
                  toggleReject(target);
                },
                onDismiss: (target, action) => {
                  setMoreOpenJobId(null);
                  void handleRuleDismiss(target, action);
                },
                onRejectNoteChange: setRejectNote,
                onRejectPromoteChange: setRejectPromote,
                onRejectMarkAvoidChange: setRejectMarkAvoid,
                onCancelReject: () => {
                  setRejectOpenId(null);
                  setRejectMarkAvoid(false);
                },
                onConfirmReject: (target) => { void handleReject(target); },
              }))}
            </div>
          )}
        </>
      )}

      {view === 'contracts' && renderPatrolContractsView({
        autoPatrolHours,
        onUpdateAutoPatrol,
        repos,
        repoMeta,
        policies,
        providers,
        getVerifyDraft: policySession.verifyDraft,
        saveVerifyCommands: repoKey => resolvePolicySave(policySession.saveVerifyCommands(repoKey)),
        getPolicyReceipts: policySession.receipts,
        expandedContracts,
        onToggleContractExpanded: (repoKey) => {
          setExpandedContracts((prev) => ({ ...prev, [repoKey]: !prev[repoKey] }));
        },
        savePolicyPatch: (repoKey, patch) => resolvePolicySave(policySession.enqueue(repoKey, patch)),
        retryPolicyField: (repoKey, field) => resolvePolicySave(policySession.retry(repoKey, field)),
        onVerifyDraftChange: policySession.setVerifyDraft,
      })}

      {view === 'guardrails' && renderPatrolGuardrailsView({
        guardrails,
        rules,
        policies,
        repos,
        repoMeta,
        newGuardrailScope,
        newGuardrail,
        guardrailBusy,
        onNewGuardrailScopeChange: setNewGuardrailScope,
        onNewGuardrailChange: setNewGuardrail,
        onAddGuardrail: () => { void addGuardrail(); },
        onSaveGuardrail: saveGuardrail,
        onRestoreRule: (ruleId) => { void restoreRule(ruleId); },
      })}
    </div>
  );
};
