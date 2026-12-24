import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Banner } from '@astryxdesign/core/Banner';
import { Theme } from '@astryxdesign/core/theme';
import { Button } from '@astryxdesign/core/Button';
import type { FeedbackReport, PageNotifier } from './page-feedback';
import { ASTRYX_THEMES } from './themes';
import { AppearancePanel } from './components/AppearancePanel';
import { InboxPane } from './components/InboxPane';
import { LegacyRepoRecovery } from './components/LegacyRepoRecovery';
import { ModelSettingsPane } from './components/ModelSettingsPane';
import { PartsHunterPane } from './components/PartsHunterPane';
import type { PartsPaneState } from './components/PartsHunterPane';
import { PatrolPane } from './components/PatrolPane';
import { createPatrolPolicyQueue } from './components/patrol-policy-queue';
import { TopBar } from './components/TopBar';
import { VersionBadge } from './components/VersionBadge';
import { WorkspacePane } from './components/WorkspacePane';
import type {
  AiActivityPayload,
  BuildInfo,
  ColorMode,
  FilterTab,
  FirstRunNotice,
  LeftSection,
  LegacyRepoClaim,
  ModelConfigPublic,
  RepoMetaPatch,
  RepoMetaPhase,
  RepoMetaMap,
  RepoVersionCheck,
  DashboardDataResponse,
  GeneratePatrolJobsResult,
  DashboardSourceStates,
  DashboardSourceStatus,
  SourceMeta,
  UiPrefs,
  WorkbenchAPI,
  WorkbenchState,
} from './types';

interface PageFeedback {
  id: number;
  scope: number;
  operation: string;
  body: string;
  type: 'info' | 'error';
}

type DashboardView = {
  snapshot: DashboardDataResponse | null;
  pending: number | null;
  earlyRepos: DashboardDataResponse['repos'];
};
const initialDashboard: DashboardView = { snapshot: null, pending: 0, earlyRepos: null };
function unavailableDashboard(notice: FirstRunNotice): DashboardDataResponse {
  return { state: 'failed', dataError: notice.title, refreshFailed: true, refreshError: notice.title,
    connectionNotice: notice, summary: null, repos: null, stars: null, activity: null,
    inbox: null, inboxError: notice.title, patrol: null, patrolError: notice.title };
}

const THEME_FONT_LOADERS: Partial<Record<WorkbenchState['themeSlug'], () => Promise<unknown>>> = {
  stone: () => import('@astryxdesign/theme-stone/fonts.css'),
  chocolate: () => import('@astryxdesign/theme-chocolate/fonts.css'),
  gothic: () => import('@astryxdesign/theme-gothic/fonts.css'),
  matcha: () => import('@astryxdesign/theme-matcha/fonts.css'),
};

function sourceStatus(source: SourceMeta | null): DashboardSourceStatus {
  if (!source) return 'failed';
  if (source.stale) return 'stale';
  if (source.partial || source.truncated) return 'partial';
  return 'complete';
}

function isOnlyActivityProblem(snapshot: DashboardDataResponse | null): boolean {
  return Boolean(snapshot && sourceStatus(snapshot.activity) !== 'complete'
    && !snapshot.connectionNotice && !snapshot.inboxError && !snapshot.patrolError
    && [snapshot.summary, snapshot.repos, snapshot.stars, snapshot.inbox].every(source => sourceStatus(source) === 'complete'));
}

export const App: React.FC = () => {
  const [wbState, setWbState] = useState<WorkbenchState>({
    mode: 'split',
    splitWidth: 460,
    themeSlug: 'neutral',
    colorMode: 'dark',
    fontPreset: 'sans',
    fontScale: 'md',
    listLayout: 'card',
    density: 'default',
    surfaceStyle: 'card',
    sortBy: 'updated',
    overviewCols: 3,
    owner: '',
    githubHome: 'https://github.com',
    url: 'https://github.com',
    title: '',
    canGoBack: false,
    canGoForward: false,
    loading: false,
  });

  const [leftSection, setLeftSection] = useState<LeftSection>('repos');
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [feedbacks, setFeedbacks] = useState<PageFeedback[]>([]);
  const [accessReason, setAccessReason] = useState<string | null>(null);
  const [accessReadError, setAccessReadError] = useState<string | null>(null);
  const [mcpActionError, setMcpActionError] = useState<string | null>(null);

  const [dashboard, setDashboard] = useState<DashboardView>(initialDashboard);
  const { snapshot, pending } = dashboard;
  const reposSource = snapshot?.repos ?? dashboard.earlyRepos;
  const starsSource = snapshot?.stars ?? null;
  const activitySource = snapshot?.activity ?? null;
  const inboxSource = snapshot?.inbox ?? null;
  const initialSync = pending !== null && !snapshot;
  const sourceStates: DashboardSourceStates = {
    repos: initialSync && !reposSource ? 'loading' : sourceStatus(reposSource),
    stars: initialSync ? 'loading' : sourceStatus(starsSource),
    activity: initialSync ? 'loading' : sourceStatus(activitySource),
  };
  const inboxStatus = initialSync ? 'loading' : sourceStatus(inboxSource);
  const inboxBadge = inboxStatus === 'complete' ? (inboxSource?.items.length || undefined)
    : inboxStatus === 'partial' && inboxSource?.items.length ? `${inboxSource.items.length}+`
    : inboxStatus === 'loading' ? undefined : '!';
  const summary = snapshot?.summary ?? null;
  const repos = reposSource?.items ?? [];
  const stars = starsSource?.items ?? [];
  const featured = activitySource?.featured ?? [];
  const events = activitySource?.events ?? [];
  const activityOwnsItsNotice = useRef(false);
  activityOwnsItsNotice.current = !appearanceOpen && wbState.mode === 'overview'
    && wbState.overviewCols === 3 && leftSection === 'repos';
  const dataError = activityOwnsItsNotice.current && isOnlyActivityProblem(snapshot) ? null
    : snapshot?.dataError ?? (reposSource?.stale || reposSource?.partial || reposSource?.truncated ? '仓库列表尚未完整核验' : null);
  const connectionNotice = snapshot?.connectionNotice ?? null;
  const refreshingData = pending !== null && pending > 1;
  const [repoMeta, setRepoMeta] = useState<RepoMetaMap>({});
  const [repoMetaPhase, setRepoMetaPhase] = useState<RepoMetaPhase>('idle');
  const [repoMetaError, setRepoMetaError] = useState<string | null>(null);
  const [modelConfig, applyModelConfig] = useState<ModelConfigPublic | null>(null);
  const [mcpSaving, setMcpSaving] = useState(false);
  const mcpSaveInFlight = useRef(false);
  const accessStateKey = useRef('');
  const [aiActivity, setAiActivity] = useState<AiActivityPayload>({ activeRun: null, activeRuns: [], latestTrace: null });
  const [patrolAiResult, setPatrolAiResult] = useState<GeneratePatrolJobsResult | null>(null);
  const [patrolDependencyScope, setPatrolDependencyScope] = useState<{
    batchId: string | undefined; checkedAt: string; unknownCount: number;
  } | null>(null);
  const [patrolPolicies] = useState(() => createPatrolPolicyQueue((repoKey, patch) => window.workbenchAPI.savePatrolPolicy(repoKey, patch)));
  const newestTrace = useRef<string | null>(null);
  const [partsPaneState, setPartsPaneState] = useState<PartsPaneState>({ targetRepoKey: '', query: '', result: null });
  const [focusToken, setFocusToken] = useState(0);
  const [buildInfo, setBuildInfo] = useState<BuildInfo | null>(null);
  const [versionCheck, setVersionCheck] = useState<RepoVersionCheck | null>(null);
  const [versionChecking, setVersionChecking] = useState(false);

  const refreshVersionCheck = useCallback(async () => {
    if (typeof window.workbenchAPI.checkRepoVersion !== 'function') return;
    setVersionChecking(true);
    try {
      const result = await window.workbenchAPI.checkRepoVersion();
      setVersionCheck(result);
    } catch {
      setVersionCheck(null);
    } finally {
      setVersionChecking(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    if (typeof window.workbenchAPI.getBuildInfo === 'function') {
      window.workbenchAPI.getBuildInfo()
        .then((info) => { if (active) setBuildInfo(info); })
        .catch(() => {});
    }
    void refreshVersionCheck();
    return () => { active = false; };
  }, [refreshVersionCheck]);

  useEffect(() => {
    const loader = THEME_FONT_LOADERS[wbState.themeSlug];
    if (loader) void loader().catch(() => {});
  }, [wbState.themeSlug]);

  useEffect(() => {
    if (wbState.fontPreset === 'wenkai') {
      void import('lxgw-wenkai-screen-webfont/style.css').catch(() => {});
    } else if (wbState.fontPreset === 'mono') {
      void THEME_FONT_LOADERS.stone?.().catch(() => {});
    }
  }, [wbState.fontPreset]);

  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const splitterRef = useRef<HTMLDivElement | null>(null);
  const feedbackSeq = useRef(1);
  const feedbackAttempts = useRef(new Map<string, number>());
  const feedbackScope = useRef({ section: 'repos' as LeftSection, revision: 0 });
  const dashboardSeq = useRef(0);
  const latestDashboardBatch = useRef(0);
  const accountStopped = useRef(false);
  const repoMetaPhaseRef = useRef<RepoMetaPhase>('idle');
  const repoMetaLoadSeq = useRef(0);
  const repoMetaSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const clearFeedback = useCallback(() => {
    feedbackAttempts.current.clear();
    setFeedbacks([]);
  }, []);
  const dismissFeedback = useCallback((id: number) => {
    setFeedbacks(items => items.filter(item => item.id !== id));
  }, []);
  const openSection = useCallback((section: LeftSection, reason: string | null = null) => {
    if (section !== feedbackScope.current.section) {
      feedbackScope.current = { section, revision: feedbackScope.current.revision + 1 };
      clearFeedback();
    }
    setAccessReason(section === 'models' ? reason : null);
    setLeftSection(section);
  }, [clearFeedback]);

  const bindFeedback = useCallback((): PageNotifier => {
    const scope = feedbackScope.current.revision;
    const isCurrentPage = () => !accountStopped.current && scope === feedbackScope.current.revision;
    const publish = (operation: string, body: string, type: PageFeedback['type'] = 'info') => {
      if (!isCurrentPage()) return;
      const item = { id: feedbackSeq.current++, scope, operation, body, type };
      // Unrelated unresolved failures remain until retried or dismissed, with one visible at a time.
      setFeedbacks(items => [...items.filter(previous => previous.operation !== operation &&
        (previous.type === 'error' || type === 'error')), item]);
    };
    const report: PageNotifier = (body, type) => publish('page', body, type);
    report.begin = (operation): FeedbackReport => {
      if (!isCurrentPage()) return () => {};
      const attempt = feedbackSeq.current++;
      feedbackAttempts.current.set(operation, attempt);
      setFeedbacks(items => items.filter(item => item.operation !== operation));
      return (body, type) => {
        if (feedbackAttempts.current.get(operation) === attempt) publish(operation, body, type);
      };
    };
    return report;
  }, []);
  const notifyPage = useMemo(bindFeedback, [bindFeedback, leftSection, feedbackScope.current.revision]);
  const latestInfo = feedbacks.find(item => item.type === 'info');
  const feedback = [...feedbacks].reverse().find(item => item.type === 'error') ?? latestInfo;

  useEffect(() => {
    if (feedback?.type !== 'info') return;
    const timer = window.setTimeout(() => dismissFeedback(feedback.id), 2600);
    return () => window.clearTimeout(timer);
  }, [dismissFeedback, feedback]);

  const setModelConfig = useCallback((next: ModelConfigPublic) => {
    if (accountStopped.current) return;
    applyModelConfig(current => (current?.accessRevision ?? 0) > (next.accessRevision ?? 0) ? current : next);
  }, []);

  const refreshModelConfig = useCallback(async () => {
    const next = await window.workbenchAPI.getModelConfig();
    setModelConfig(next);
    setAccessReadError(null);
  }, [setModelConfig]);

  const handleMcpAuthorization = useCallback(async (enabled: boolean) => {
    if (accountStopped.current || mcpSaveInFlight.current) return;
    const feedback = bindFeedback();
    const notify = feedback.begin?.('mcp-authorization') ?? feedback;
    mcpSaveInFlight.current = true;
    setMcpActionError(null);
    setMcpSaving(true);
    try {
      const next = await window.workbenchAPI.updateAgentSettings({ mcpLocalActionsEnabled: enabled });
      setModelConfig(next);
      if (next.mcpAuthorizationStatus === (enabled ? 'authorized' : 'off')) {
        notify(enabled ? '已开启 MCP 受控本地动作' : '已关闭 MCP 受控本地动作，当前恢复纯只读模式');
      } else {
        setMcpActionError('未能确认 MCP 授权状态，请核对账号与本地设置。');
      }
    } catch (err) {
      void refreshModelConfig().catch(() => {});
      const raw = err instanceof Error ? err.message : 'MCP 本地动作授权保存失败';
      if (!accountStopped.current) setMcpActionError(raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '').replace(/^[A-Z][A-Z0-9_]+\|/, ''));
    } finally {
      mcpSaveInFlight.current = false;
      setMcpSaving(false);
    }
  }, [bindFeedback, refreshModelConfig, setModelConfig]);

  const stopForAccountChange = useCallback((notice: FirstRunNotice) => {
    if (accountStopped.current) return;
    accountStopped.current = true;
    dashboardSeq.current++;
    setDashboard({ snapshot: unavailableDashboard(notice), pending: null, earlyRepos: null });
    repoMetaPhaseRef.current = 'idle';
    setRepoMeta({}); setRepoMetaPhase('idle'); setRepoMetaError(null); setSearchQuery(''); clearFeedback();
    setMcpActionError(null); setAccessReadError(null);
    openSection('repos'); setAppearanceOpen(false);
    setAiActivity({ activeRun: null, activeRuns: [], latestTrace: null });
    setPatrolAiResult(null);
    setPatrolDependencyScope(null);
    patrolPolicies.stop();
    applyModelConfig(null);
    setPartsPaneState({ targetRepoKey: '', query: '', result: null });
  }, [clearFeedback, openSection, patrolPolicies]);

  const beginDashboard = useCallback(() => {
    const requestId = ++dashboardSeq.current;
    setDashboard(prev => ({ ...prev, pending: requestId, earlyRepos: null }));
    return requestId;
  }, []);
  const commitDashboard = useCallback((requestId: number, data: DashboardDataResponse) => {
    if (accountStopped.current || requestId !== dashboardSeq.current) return false;
    if (data.connectionNotice?.code === 'GH_ACCOUNT_CHANGED') {
      stopForAccountChange(data.connectionNotice);
      return false;
    }
    if (data.batchSequence !== undefined && data.batchSequence <= latestDashboardBatch.current) {
      setDashboard(prev => prev.pending === requestId ? { ...prev, pending: null, earlyRepos: null } : prev);
      return false;
    }
    if (data.batchSequence !== undefined) latestDashboardBatch.current = data.batchSequence;
    setDashboard({ snapshot: data, pending: null, earlyRepos: null });
    return true;
  }, [stopForAccountChange]);
  const fetchBridgeData = useCallback(async (forceRefresh = false) => {
    if (accountStopped.current) return;
    const feedback = bindFeedback();
    const notify = forceRefresh ? feedback.begin?.('dashboard-refresh') ?? feedback : feedback;
    const requestId = beginDashboard();
    const acceptedAtStart = latestDashboardBatch.current;
    try {
      const data = await window.workbenchAPI.loadDashboardData(forceRefresh, requestId);
      if (!commitDashboard(requestId, data) || !forceRefresh) return;
      if (data.state === 'complete' && !data.refreshFailed && !data.inboxError) notify('GitHub 数据已同步');
      else if (!activityOwnsItsNotice.current || !isOnlyActivityProblem(data)) {
        notify(`刷新未完全成功：${data.dataError || data.refreshError || '部分数据源未能核对'}`, 'error');
      }
    } catch {
      if (acceptedAtStart !== latestDashboardBatch.current) {
        // This rejected IPC has no batch number; never discard a later verified batch for it.
        setDashboard(prev => prev.pending === requestId ? { ...prev, pending: null, earlyRepos: null } : prev);
        return;
      }
      const msg = '无法连接本地工作台服务';
      const data = unavailableDashboard({ code: 'BRIDGE_UNAVAILABLE', title: msg, message: '请重试同步；若仍失败，退出工作台后重开。' });
      if (commitDashboard(requestId, data) && forceRefresh) notify(msg, 'error');
    }
  }, [beginDashboard, bindFeedback, commitDashboard]);

  const generateFromDashboard = useCallback(async (params: Parameters<WorkbenchAPI['generatePatrolJobs']>[0]) => {
    if (accountStopped.current) throw new Error('账号已变更，请重开工作台');
    const requestId = beginDashboard();
    try {
      const result = await window.workbenchAPI.generatePatrolJobs(params);
      if (!accountStopped.current && params.useAi && (result.aiSummary || result.aiRawReply)) {
        setPatrolAiResult(previous => (previous?.generatedAt || '') > (result.generatedAt || '') ? previous : result);
      }
      if (result.snapshot && commitDashboard(requestId, result.snapshot)) {
        const unknownCount = result.deltaSummary.unknownDependencyRepoCount ?? 0;
        setPatrolDependencyScope(unknownCount === 0 ? null : {
          batchId: result.report.batchId, checkedAt: result.report.checkedAt, unknownCount,
        });
      }
      return result;
    } finally {
      setDashboard(prev => prev.pending === requestId ? { ...prev, pending: null } : prev);
    }
  }, [beginDashboard, commitDashboard]);

  useEffect(() => {
    const unsubRepos = window.workbenchAPI.onDashboardRepos(({ requestId, data }) => {
      if (accountStopped.current || requestId !== dashboardSeq.current) return;
      // On first load only, let repositories and their derived counts appear together.
      // Refreshes keep the preceding entire snapshot until the new batch commits.
      setDashboard(prev => !prev.snapshot && prev.pending === requestId ? { ...prev, earlyRepos: data } : prev);
    });
    const unsubScheduled = window.workbenchAPI.onScheduledDashboard?.((data) => {
      const sequence = data.batchSequence;
      if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence <= latestDashboardBatch.current) return;
      commitDashboard(dashboardSeq.current, data);
    });
    fetchBridgeData(false);
    refreshModelConfig().catch(() => {
      if (!accountStopped.current) setAccessReadError('本地巡检设置无法读取；原文件未改动。');
    });

    const unsubAiActivity = typeof window.workbenchAPI.onAiActivity === 'function'
      ? window.workbenchAPI.onAiActivity((payload: AiActivityPayload) => {
          if (accountStopped.current) {
            setAiActivity({ activeRun: null, activeRuns: [], latestTrace: null });
            return;
          }
          const nextActiveRun = payload?.activeRun || null;
          const activeRuns = payload?.activeRuns ?? (nextActiveRun ? [nextActiveRun] : []);
          const nextTrace = payload?.latestTrace || null;
          setAiActivity({ activeRun: nextActiveRun, activeRuns, latestTrace: nextTrace });
          if (nextTrace && newestTrace.current !== nextTrace.id && typeof window.workbenchAPI.getModelConfig === 'function') {
            newestTrace.current = nextTrace.id;
            window.workbenchAPI.getModelConfig()
              .then((next) => { if (!accountStopped.current) setModelConfig(next); })
              .catch(() => { /* callsToday refresh is best-effort */ });
          }
        })
      : () => {};
    const unsubState = window.workbenchAPI.onState((next) => {
      setWbState(next);
      if (next.accountNotice) stopForAccountChange(next.accountNotice);
      const key = `${next.accountId || ''}:${next.accessEpoch ?? 0}`;
      if (!accountStopped.current && key !== accessStateKey.current) {
        accessStateKey.current = key;
        void refreshModelConfig().catch(() => {});
      }
    });
    const unsubSearch = window.workbenchAPI.onFocusSearch(() => {
      setAppearanceOpen(false);
      openSection('repos');
      setTimeout(() => {
        const input = searchContainerRef.current?.querySelector('input');
        input?.focus();
        input?.select();
      }, 40);
    });
    const unsubAppearance = window.workbenchAPI.onToggleAppearance(() => {
      clearFeedback();
      setAppearanceOpen((prev) => !prev);
    });
    const handleWindowFocus = () => {
      setFocusToken((prev) => prev + 1);
      if (!accountStopped.current) void refreshModelConfig().catch(() => {});
    };
    window.addEventListener('focus', handleWindowFocus);
    window.workbenchAPI.requestState();

    return () => {
      window.removeEventListener('focus', handleWindowFocus);
      unsubRepos();
      unsubScheduled?.();
      unsubAiActivity();
      unsubState();
      unsubSearch();
      unsubAppearance();
    };
  }, [clearFeedback, commitDashboard, fetchBridgeData, openSection, refreshModelConfig, setModelConfig, stopForAccountChange]);

  const loadRepoMeta = useCallback(async (retry = false) => {
    const phase = repoMetaPhaseRef.current;
    if (accountStopped.current || (phase !== 'idle' && !(retry && phase === 'failed'))) return;
    const request = ++repoMetaLoadSeq.current;
    repoMetaPhaseRef.current = 'loading';
    setRepoMetaPhase('loading'); setRepoMetaError(null);
    try {
      const map = await window.workbenchAPI.getRepoMeta();
      if (accountStopped.current || request !== repoMetaLoadSeq.current) return;
      setRepoMeta(map);
      repoMetaPhaseRef.current = 'ready';
      setRepoMetaPhase('ready');
    } catch (err) {
      if (accountStopped.current || request !== repoMetaLoadSeq.current) return;
      repoMetaPhaseRef.current = 'failed';
      setRepoMetaPhase('failed');
      setRepoMetaError(err instanceof Error ? err.message : '仓库备注读取失败');
    }
  }, []);

  useEffect(() => {
    // Either source may yield a usable card, even if the other is unavailable.
    if (repos.length > 0 || stars.length > 0) void loadRepoMeta();
  }, [loadRepoMeta, repos.length, stars.length]);

  const handleSaveMeta = useCallback((repoKey: string, patch: RepoMetaPatch) => {
    const task = repoMetaSaveQueue.current.then(async () => {
      if (accountStopped.current || repoMetaPhaseRef.current !== 'ready') throw new Error('仓库备注尚未成功加载，暂不能保存');
      try {
        const updated = await window.workbenchAPI.saveRepoMeta(repoKey, patch);
        if (!accountStopped.current) setRepoMeta(updated);
      } catch (err) {
        if (!accountStopped.current) {
          const rawMessage = err instanceof Error ? err.message : '备注保存失败，原文件未改动';
          const code = (err as { code?: string } | null)?.code;
          const marker = 'CONFIG_READ_FAILED|';
          const markerIndex = rawMessage.indexOf(marker);
          const configReadFailed = code === 'CONFIG_READ_FAILED' || markerIndex >= 0;
          const message = markerIndex >= 0 ? rawMessage.slice(markerIndex + marker.length) : rawMessage;
          if (configReadFailed) {
            repoMetaPhaseRef.current = 'failed';
            setRepoMetaPhase('failed');
          }
          setRepoMetaError(message);
        }
        throw err;
      }
    });
    repoMetaSaveQueue.current = task.catch(() => {});
    return task;
  }, []);

  const handleConfirmLegacy = useCallback((revision: string, claim: LegacyRepoClaim) => {
    const task = repoMetaSaveQueue.current.then(async () => {
      if (accountStopped.current) throw new Error('CLI 账号已变化，未恢复旧备注');
      const updated = await window.workbenchAPI.confirmLegacyRepoMeta(revision, claim);
      if (accountStopped.current) return;
      repoMetaLoadSeq.current++;
      repoMetaPhaseRef.current = 'ready';
      setRepoMeta(updated); setRepoMetaPhase('ready'); setRepoMetaError(null);
    });
    repoMetaSaveQueue.current = task.catch(() => {});
    return task;
  }, []);

  const handleUpdatePrefs = useCallback((patch: Partial<UiPrefs>) => {
    window.workbenchAPI.updatePrefs(patch);
  }, []);

  const handleResetPrefs = useCallback(() => {
    window.workbenchAPI.resetUiPrefs();
  }, []);

  const handleToggleAppearance = useCallback(() => {
    clearFeedback();
    if (wbState.mode === 'github') {
      window.workbenchAPI.setMode('split');
      setAppearanceOpen(true);
    } else {
      setAppearanceOpen((prev) => !prev);
    }
  }, [clearFeedback, wbState.mode]);

  const handleUpdateAutoPatrol = useCallback(async (hours: number) => {
    const feedback = bindFeedback();
    const notify = feedback.begin?.('patrol-cadence') ?? feedback;
    try {
      const next = await window.workbenchAPI.updateAgentSettings({ autoPatrolHours: hours });
      setModelConfig(next);
      notify(hours === 0 ? '已关闭定时巡检；打开巡检页时仍会扫描' : `已开启每 ${hours === 24 ? '天' : '周'} 自动巡检`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '配置保存失败，原文件未改动', 'error');
    }
  }, [bindFeedback, setModelConfig]);

  const handleSplitterDown = (e: React.PointerEvent<HTMLDivElement>) => {
    setIsDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleSplitterMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    window.workbenchAPI.setSplitWidth(Math.round(e.clientX));
  };

  const handleSplitterUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  useEffect(() => {
    window.workbenchAPI.setRightHost('github');
  }, []);

  const bodyStyle: React.CSSProperties =
    wbState.mode === 'overview'
      ? { right: 0 }
      : wbState.mode === 'split'
        ? { width: `${wbState.splitWidth}px` }
        : {};

  const effectiveColorMode: ColorMode =
    ASTRYX_THEMES[wbState.themeSlug]?.darkOnly ? 'dark' : wbState.colorMode;

  useEffect(() => {
    document.documentElement.style.colorScheme = effectiveColorMode;
  }, [effectiveColorMode]);

  const activeTheme = ASTRYX_THEMES[wbState.themeSlug]?.theme || ASTRYX_THEMES.neutral.theme;

  const uiPrefs: UiPrefs = {
    themeSlug: wbState.themeSlug,
    colorMode: wbState.colorMode,
    fontPreset: wbState.fontPreset,
    fontScale: wbState.fontScale,
    listLayout: wbState.listLayout,
    density: wbState.density,
    surfaceStyle: wbState.surfaceStyle,
    sortBy: wbState.sortBy,
    overviewCols: wbState.overviewCols,
  };

  const renderFeedback = () => feedback && feedback.scope === feedbackScope.current.revision && (
    <div className="wb-feedback" data-testid="page-feedback" data-kind={feedback.type} data-operation={feedback.operation}>
      {feedback.type === 'error' ? (
        <Banner status="error" title={feedback.body} collapsible={false} />
      ) : <div className="wb-meta" role="status">{feedback.body}</div>}
      <Button label="关闭消息" variant="ghost" size="sm" onClick={() => dismissFeedback(feedback.id)} />
    </div>
  );

  const renderSectionNav = (extraClass = '', navStyle?: React.CSSProperties) => (
    <div className={`wb-section-nav ${extraClass}`.trim()} style={navStyle}>
      <SegmentedControl
        value={leftSection}
        onChange={(v) => openSection(v as LeftSection)}
        label="工作台功能区"
        size="sm"
        layout="fill"
      >
        <SegmentedControlItem value="repos" label="仓库" />
        <SegmentedControlItem
          value="inbox"
          label="审片"
          data-badge={inboxBadge === undefined ? undefined : String(inboxBadge)}
        />
        <SegmentedControlItem value="patrol" label="巡检" />
        <SegmentedControlItem value="parts" label="配件" />
        <SegmentedControlItem value="models" label="接入" />
      </SegmentedControl>
    </div>
  );

  const activeProvider = modelConfig?.providers?.find((provider) => provider.id === modelConfig.activeId);
  const hasActiveModel = Boolean(activeProvider && activeProvider.hasKey === true);

  const renderActiveSection = () => {
    if (accountStopped.current && connectionNotice) return (
      <div className="wb-pane" data-testid="beta-account-stopped">
        <Banner status="error" title={connectionNotice.title} description={connectionNotice.message} />
      </div>
    );
    if (leftSection === 'models') return (
      <ModelSettingsPane
        config={modelConfig}
        onConfigChange={setModelConfig}
        onNotify={notifyPage}
        mcpSaving={mcpSaving}
        mcpActionError={mcpActionError}
        accessReadError={accessReadError}
        accessReason={accessReason}
        onMcpAuthorization={handleMcpAuthorization}
        boundaryContent={<LegacyRepoRecovery onConfirm={handleConfirmLegacy} />}
      />
    );
    if (leftSection === 'inbox') {
      return (
        <InboxPane
          aiActivity={aiActivity}
          hasActiveModel={hasActiveModel}
          modelConfig={modelConfig}
          onConfigChange={setModelConfig}
          onOpenAccess={() => openSection('models')}
          onOpenUrl={(url) => window.workbenchAPI.openGitHubUrl(url)}
          source={inboxSource}
          sourceStatus={inboxStatus}
          sourceError={snapshot?.inboxError ?? null}
          syncing={pending !== null}
          onRefresh={() => fetchBridgeData(true)}
          onNotify={notifyPage}
        />
      );
    }
    if (leftSection === 'patrol') {
      const displayedReport = snapshot?.patrol;
      const unknownDependencyRepoCount = patrolDependencyScope && displayedReport &&
        patrolDependencyScope.batchId === displayedReport.batchId && patrolDependencyScope.checkedAt === displayedReport.checkedAt
        ? patrolDependencyScope.unknownCount : 0;
      return (
        <PatrolPane
          aiActivity={aiActivity}
          autoPatrolHours={modelConfig?.autoPatrolHours ?? 0}
          hasActiveModel={hasActiveModel}
          modelConfig={modelConfig}
          onConfigChange={setModelConfig}
          repos={repos}
          repoMeta={repoMeta}
          providers={modelConfig?.providers || []}
          onOpenUrl={(url) => window.workbenchAPI.openGitHubUrl(url)}
          onOpenAccess={() => openSection('models', '巡检的 AI 维护工单需要先接入云端模型或本机 CLI；规则扫描无需配置 AI。')}
          onUpdateAutoPatrol={handleUpdateAutoPatrol}
          refreshToken={focusToken}
          dashboardSource={{ batch: snapshot, report: snapshot?.patrol ?? null, error: snapshot?.patrolError ?? null, pending: pending !== null }}
          onGenerate={generateFromDashboard}
          latestAiResult={patrolAiResult}
          sharedUnknownDependencyRepoCount={unknownDependencyRepoCount}
          policyQueue={patrolPolicies}
          backgroundError={wbState.backgroundError}
          onNotify={notifyPage}
        />
      );
    }
    if (leftSection === 'parts') {
      return (
        <PartsHunterPane
          aiActivity={aiActivity}
          repos={repos}
          repoMeta={repoMeta}
          hasActiveModel={hasActiveModel}
          modelConfig={modelConfig}
          paneState={partsPaneState}
          onPaneStateChange={(patch) => setPartsPaneState((prev) => ({ ...prev, ...patch }))}
          refreshToken={focusToken}
          onConfigChange={setModelConfig}
          onOpenUrl={(url) => window.workbenchAPI.openGitHubUrl(url)}
          onOpenAccess={() => openSection('models')}
          onOpenPatrolJobs={() => openSection('patrol')}
          onNotify={notifyPage}
        />
      );
    }

    return (
      <WorkspacePane
        mode={wbState.mode}
        listLayout={wbState.listLayout}
        density={wbState.density}
        surfaceStyle={wbState.surfaceStyle}
        sortBy={wbState.sortBy}
        overviewCols={wbState.overviewCols}
        summary={summary}
        repos={repos}
        stars={stars}
        featured={featured}
        events={events}
        repoMeta={repoMeta}
        repoMetaPhase={repoMetaPhase}
        repoMetaError={repoMetaError}
        onRetryRepoMeta={() => { void loadRepoMeta(true); }}
        activeTab={activeTab}
        searchQuery={searchQuery}
        currentUrl={wbState.url}
        dataError={dataError}
        sourceStates={sourceStates}
        syncing={refreshingData && !!snapshot}
        connectionNotice={connectionNotice}
        searchInputRef={searchContainerRef}
        onTabChange={setActiveTab}
        onSearchChange={setSearchQuery}
        onOpenUrl={(url) => window.workbenchAPI.openGitHubUrl(url)}
        onSaveMeta={handleSaveMeta}
        onUpdatePrefs={handleUpdatePrefs}
        onNotify={notifyPage}
        onRetry={() => fetchBridgeData(true)}
      />
    );
  };

  return (
    <Theme theme={activeTheme} mode={effectiveColorMode}>
      <div
        className="wb-shell"
        data-theme-slug={wbState.themeSlug}
        data-color-mode={effectiveColorMode}
        data-font-preset={wbState.fontPreset}
        data-font-scale={wbState.fontScale}
        data-density={wbState.density}
        data-surface={wbState.surfaceStyle}
        data-list-layout={wbState.listLayout}
      >
        <TopBar
          mode={wbState.mode}
          themeSlug={wbState.themeSlug}
          colorMode={wbState.colorMode}
          appearanceOpen={appearanceOpen}
          owner={wbState.owner || summary?.owner || ''}
          githubHome={wbState.githubHome || 'https://github.com'}
          url={wbState.url}
          canGoBack={wbState.canGoBack}
          canGoForward={wbState.canGoForward}
          loading={wbState.loading}
          refreshingData={refreshingData}
          syncStopped={accountStopped.current}
          onModeChange={(m) => window.workbenchAPI.setMode(m)}
          onToggleAppearance={handleToggleAppearance}
          onToggleColorMode={() =>
            window.workbenchAPI.setColorMode(effectiveColorMode === 'dark' ? 'light' : 'dark')
          }
          onBack={() => window.workbenchAPI.navBack()}
          onForward={() => window.workbenchAPI.navForward()}
          onReload={() => window.workbenchAPI.navReload()}
          onGoHome={() => window.workbenchAPI.openGitHubUrl(wbState.githubHome || 'https://github.com')}
          onOpenExternal={() => window.workbenchAPI.openExternal()}
          onRefreshData={() => fetchBridgeData(true)}
        />

        <main
          className={`wb-body${wbState.mode === 'github' ? ' is-hidden' : ''}`}
          style={bodyStyle}
        >
          {appearanceOpen ? (
            <AppearancePanel
              prefs={uiPrefs}
              onUpdatePrefs={handleUpdatePrefs}
              readError={wbState.prefsReadError}
              onResetPrefs={handleResetPrefs}
              onClose={() => setAppearanceOpen(false)}
            />
          ) : wbState.mode === 'overview' ? (
            <div className="wb-overview-shell">
              {renderSectionNav('wb-overview-nav')}
              <div className="wb-section-body">{renderActiveSection()}</div>
              {renderFeedback()}
              <VersionBadge
                buildInfo={buildInfo}
                check={versionCheck}
                checking={versionChecking}
                onRecheck={refreshVersionCheck}
              />
            </div>
          ) : (
            <div className="wb-section-shell">
              {renderSectionNav('')}
              <div className="wb-section-body">{renderActiveSection()}</div>
              {renderFeedback()}
              <VersionBadge
                buildInfo={buildInfo}
                check={versionCheck}
                checking={versionChecking}
                onRecheck={refreshVersionCheck}
              />
            </div>
          )}


        </main>

        <div
          ref={splitterRef}
          className={`wb-splitter${wbState.mode !== 'split' ? ' is-hidden' : ''}${isDragging ? ' is-dragging' : ''}`}
          style={{ left: `${wbState.splitWidth}px` }}
          title="拖动调整分屏宽度"
          onPointerDown={handleSplitterDown}
          onPointerMove={handleSplitterMove}
          onPointerUp={handleSplitterUp}
          onPointerCancel={handleSplitterUp}
        />
      </div>
    </Theme>
  );
};
