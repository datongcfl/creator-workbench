import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Banner } from '@astryxdesign/core/Banner';
import { Theme } from '@astryxdesign/core/theme';
import { Toast } from '@astryxdesign/core/Toast';
import { ASTRYX_THEMES } from './themes';
import { AppearancePanel } from './components/AppearancePanel';
import { InboxPane } from './components/InboxPane';
import { PartsHunterPane } from './components/PartsHunterPane';
import { PatrolPane } from './components/PatrolPane';
import { TopBar } from './components/TopBar';
import { WorkspacePane } from './components/WorkspacePane';
import type {
  ActivityEvent,
  ColorMode,
  FilterTab,
  LeftSection,
  ModelConfigPublic,
  RepoItem,
  RepoLocalMeta,
  RepoMetaMap,
  StarItem,
  SummaryData,
  UiPrefs,
  WorkbenchState,
} from './types';

interface ToastItem {
  id: number;
  body: string;
  type: 'info' | 'error';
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
  const [gateShowGitHub, setGateShowGitHub] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [repos, setRepos] = useState<RepoItem[]>([]);
  const [stars, setStars] = useState<StarItem[]>([]);
  const [featured, setFeatured] = useState<RepoItem[]>([]);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [repoMeta, setRepoMeta] = useState<RepoMetaMap>({});
  const [inboxCount, setInboxCount] = useState<number | null>(null);
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [modelConfig, setModelConfig] = useState<ModelConfigPublic | null>(null);

  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [dataLoading, setDataLoading] = useState(true);
  const [refreshingData, setRefreshingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const splitterRef = useRef<HTMLDivElement | null>(null);
  const toastSeq = useRef(1);
  const dashboardSeq = useRef(0);
  const warnedPrefs = useRef<string | null>(null);

  const showToast = useCallback((body: string, type: 'info' | 'error' = 'info') => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-1), { id, body, type }]);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const fetchBridgeData = useCallback(async (forceRefresh = false) => {
    const requestId = ++dashboardSeq.current;
    if (forceRefresh) {
      setRefreshingData(true);
    } else {
      setDataLoading(true);
    }
    setDataError(null);

    try {
      const data = await window.workbenchAPI.loadDashboardData(forceRefresh, requestId);
      if (requestId !== dashboardSeq.current) return;
      const sumJson = data.summary;
      const reposJson = data.repos;
      const starsJson = data.stars;
      const actJson = data.activity;
      const inboxJson = data.inbox;

      if (sumJson) setSummary(sumJson);
      if (reposJson) setRepos(reposJson.items);
      if (starsJson) setStars(starsJson.items);
      if (actJson) { setFeatured(actJson.featured); setEvents(actJson.events); }
      setDataError(data.dataError);

      if (data.inboxError || !inboxJson) {
        const inboxErrMsg = data.inboxError || '待审收件箱读取失败';
        setInboxCount(null);
        setInboxError(inboxErrMsg);
        setDataError(data.dataError || inboxErrMsg);
        if (!forceRefresh) {
          showToast(`待审收件箱读取失败：${inboxErrMsg}`, 'error');
        }
      } else {
        setInboxError(inboxJson.stale || inboxJson.truncated ? '收件箱为历史缓存或未完整返回' : null);
        setInboxCount(inboxJson.totalCount);
      }

      const anyStale = Boolean(
        sumJson?.stale || reposJson?.stale || starsJson?.stale || actJson?.stale || inboxJson?.stale,
      );
      if (forceRefresh) {
        if (data.state !== 'complete' || data.refreshFailed || anyStale || Boolean(data.inboxError)) {
          const msg =
            data.dataError || data.refreshError || data.inboxError || '部分数据源回源失败，当前保留历史缓存';
          setDataError(msg);
          showToast(`刷新未完全成功（保留历史缓存）：${msg}`, 'error');
        } else {
          showToast('已同步最新 GitHub 仓库、审片与星标');
        }
      }
    } catch (err) {
      if (requestId !== dashboardSeq.current) return;
      const msg = err instanceof Error ? err.message : '无法连接本地 GitHub 桥接服务';
      setDataError(msg);
      if (forceRefresh) {
        showToast(msg, 'error');
      }
    } finally {
      if (requestId === dashboardSeq.current) {
        setDataLoading(false);
        setRefreshingData(false);
      }
    }
  }, [showToast]);

  useEffect(() => {
    const unsubRepos = window.workbenchAPI.onDashboardRepos(({ requestId, data }) => {
      if (requestId !== dashboardSeq.current) return;
      setRepos(data.items);
      setDataLoading(false);
      if (data.stale || data.truncated) setDataError(data.staleError || data.truncationWarning || '仓库列表不完整');
    });
    fetchBridgeData(false);
    window.workbenchAPI.getRepoMeta().then(setRepoMeta).catch((err) => showToast(String(err.message || err), 'error'));
    window.workbenchAPI.getModelConfig().then(setModelConfig).catch(() => {});

    const unsubState = window.workbenchAPI.onState((next) => {
      setWbState(next);
      if (next.prefsReadError && next.prefsReadError !== warnedPrefs.current) showToast(next.prefsReadError, 'error');
      warnedPrefs.current = next.prefsReadError || null;
    });
    const unsubSearch = window.workbenchAPI.onFocusSearch(() => {
      setAppearanceOpen(false);
      setLeftSection('repos');
      setTimeout(() => {
        const input = searchContainerRef.current?.querySelector('input');
        input?.focus();
        input?.select();
      }, 40);
    });
    const unsubAppearance = window.workbenchAPI.onToggleAppearance(() => {
      setAppearanceOpen((prev) => !prev);
    });
    window.workbenchAPI.requestState();

    return () => {
      unsubRepos();
      unsubState();
      unsubSearch();
      unsubAppearance();
    };
  }, [fetchBridgeData, showToast]);

  const handleSaveMeta = useCallback(async (repoKey: string, nextMeta: RepoLocalMeta) => {
    try {
      const updated = await window.workbenchAPI.saveRepoMeta(repoKey, nextMeta);
      setRepoMeta(updated);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '备注保存失败，原文件未改动', 'error');
      throw err;
    }
  }, [showToast]);

  const handleUpdatePrefs = useCallback((patch: Partial<UiPrefs>) => {
    window.workbenchAPI.updatePrefs(patch);
  }, []);

  const handleResetPrefs = useCallback(() => {
    window.workbenchAPI.resetUiPrefs();
  }, []);

  const handleToggleAppearance = useCallback(() => {
    if (wbState.mode === 'github') {
      window.workbenchAPI.setMode('split');
      setAppearanceOpen(true);
    } else {
      setAppearanceOpen((prev) => !prev);
    }
  }, [wbState.mode]);

  const handleUpdateAutoPatrol = useCallback(async (hours: number) => {
    try {
      const next = await window.workbenchAPI.updateAgentSettings({ autoPatrolHours: hours });
      setModelConfig(next);
      showToast(hours === 0 ? '已设为仅手动巡检' : `已开启每 ${hours === 24 ? '天' : '周'} 自动巡检`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '配置保存失败，原文件未改动', 'error');
    }
  }, [showToast]);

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

  const useWideRightCanvas =
    wbState.mode === 'split' && leftSection === 'gate' && !gateShowGitHub && !appearanceOpen;

  useEffect(() => {
    window.workbenchAPI.setRightHost(useWideRightCanvas ? 'panel' : 'github');
  }, [useWideRightCanvas]);

  const bodyStyle: React.CSSProperties =
    wbState.mode === 'overview' || useWideRightCanvas
      ? { right: 0 }
      : wbState.mode === 'split'
        ? { width: `${wbState.splitWidth}px` }
        : {};

  const effectiveColorMode: ColorMode =
    wbState.themeSlug === 'gothic' ? 'dark' : wbState.colorMode;

  useEffect(() => {
    document.documentElement.style.colorScheme = effectiveColorMode;
  }, [effectiveColorMode]);

  const activeTheme = ASTRYX_THEMES[wbState.themeSlug]?.theme || ASTRYX_THEMES.neutral.theme;
  const hasActiveModel = Boolean(modelConfig?.providers?.length);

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

  const renderSectionNav = (extraClass = '', navStyle?: React.CSSProperties) => (
    <div className={`wb-section-nav ${extraClass}`.trim()} style={navStyle}>
      <SegmentedControl
        value={leftSection}
        onChange={(v) => setLeftSection(v as LeftSection)}
        label="工作台功能区"
        size="sm"
        layout="fill"
      >
        <SegmentedControlItem value="repos" label="仓库" />
        <SegmentedControlItem
          value="inbox"
          label="审片"
          data-badge={inboxError ? '!' : inboxCount && inboxCount > 0 ? String(inboxCount) : undefined}
        />
        <SegmentedControlItem value="patrol" label="巡检" />
        <SegmentedControlItem value="parts" label="配件" />
        <SegmentedControlItem value="models" label="Beta 边界" />
      </SegmentedControl>
    </div>
  );

  const handleInboxCount = useCallback((count: number | null) => {
    setInboxError(count === null ? '收件箱读取失败或数据不完整' : null);
    setInboxCount(count);
  }, []);

  const renderActiveSection = () => {
    if (leftSection === 'models' || leftSection === 'gate') return (
      <div className="wb-pane">
        <Banner status="info" title="只读 Beta" description="仅提供仓库、待办、规则巡检、普通配件搜索和本地备注。GitHub 业务写入、云模型、本机 CLI、双门 AI、MCP 首发关闭。右侧 GitHub 官方网页中的手动操作仍由你本人负责。" />
        {modelConfig?.readError && <Banner status="error" title="模型配置读取失败，原文件未改动" description={modelConfig.readError} />}
      </div>
    );
    if (leftSection === 'inbox') {
      return (
        <InboxPane
          onOpenUrl={(url) => window.workbenchAPI.openGitHubUrl(url)}
          onCountChange={handleInboxCount}
          onNotify={showToast}
        />
      );
    }
    if (leftSection === 'patrol') {
      return (
        <PatrolPane
          autoPatrolHours={modelConfig?.autoPatrolHours ?? 0}
          hasActiveModel={false}
          onOpenUrl={(url) => window.workbenchAPI.openGitHubUrl(url)}
          onUpdateAutoPatrol={handleUpdateAutoPatrol}
          onNotify={showToast}
        />
      );
    }
    if (leftSection === 'parts') {
      return (
        <PartsHunterPane
          repos={repos}
          hasActiveModel={false}
          onOpenUrl={(url) => window.workbenchAPI.openGitHubUrl(url)}
          onNotify={showToast}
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
        activeTab={activeTab}
        searchQuery={searchQuery}
        currentUrl={wbState.url}
        dataLoading={dataLoading}
        dataError={dataError}
        searchInputRef={searchContainerRef}
        onTabChange={setActiveTab}
        onSearchChange={setSearchQuery}
        onOpenUrl={(url) => window.workbenchAPI.openGitHubUrl(url)}
        onSaveMeta={handleSaveMeta}
        onUpdatePrefs={handleUpdatePrefs}
        onNotify={showToast}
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
          onModeChange={(m) => window.workbenchAPI.setMode(m)}
          onToggleAppearance={handleToggleAppearance}
          onToggleColorMode={() =>
            window.workbenchAPI.setColorMode(effectiveColorMode === 'dark' ? 'light' : 'dark')
          }
          onBack={() => window.workbenchAPI.navBack()}
          onForward={() => window.workbenchAPI.navForward()}
          onReload={() => window.workbenchAPI.navReload()}
          onGoHome={() => window.workbenchAPI.openGitHubUrl(wbState.githubHome || 'https://github.com')}
          onNewRepo={() => window.workbenchAPI.openGitHubUrl('https://github.com/new')}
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
              onResetPrefs={handleResetPrefs}
              onClose={() => setAppearanceOpen(false)}
            />
          ) : wbState.mode === 'overview' ? (
            <div className="wb-overview-shell">
              {renderSectionNav('wb-overview-nav')}
              <div className="wb-section-body">{renderActiveSection()}</div>
            </div>
          ) : (
            <div className="wb-section-shell">
              {renderSectionNav(
                '',
                useWideRightCanvas ? { width: `${wbState.splitWidth}px` } : undefined,
              )}
              <div className="wb-section-body">{renderActiveSection()}</div>
            </div>
          )}

          {toasts.length > 0 && (
            <div className="wb-toast-host">
              {toasts.map((t) => (
                <Toast
                  key={t.id}
                  body={t.body}
                  type={t.type}
                  isAutoHide
                  autoHideDuration={2600}
                  onDismiss={() => dismissToast(t.id)}
                />
              ))}
            </div>
          )}
        </main>

        <div
          ref={splitterRef}
          className={`wb-splitter${wbState.mode !== 'split' || useWideRightCanvas ? ' is-hidden' : ''}${isDragging ? ' is-dragging' : ''}`}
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
