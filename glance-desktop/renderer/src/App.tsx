import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Theme } from '@astryxdesign/core/theme';
import { Toast } from '@astryxdesign/core/Toast';
import { ASTRYX_THEMES } from './themes';
import { AppearancePanel } from './components/AppearancePanel';
import { GatePane } from './components/GatePane';
import { InboxPane } from './components/InboxPane';
import { ModelsPane } from './components/ModelsPane';
import { PartsHunterPane } from './components/PartsHunterPane';
import { PatrolPane } from './components/PatrolPane';
import { TopBar } from './components/TopBar';
import { WorkspacePane } from './components/WorkspacePane';
import type {
  ActivityEvent,
  ColorMode,
  FilterTab,
  GatePrefillDraft,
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

const BRIDGE_BASE = 'http://127.0.0.1:4782';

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
  const [gatePrefill, setGatePrefill] = useState<GatePrefillDraft | null>(null);
  const [gateShowGitHub, setGateShowGitHub] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [repos, setRepos] = useState<RepoItem[]>([]);
  const [stars, setStars] = useState<StarItem[]>([]);
  const [featured, setFeatured] = useState<RepoItem[]>([]);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [repoMeta, setRepoMeta] = useState<RepoMetaMap>({});
  const [inboxCount, setInboxCount] = useState<number>(0);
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

  const showToast = useCallback((body: string, type: 'info' | 'error' = 'info') => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-1), { id, body, type }]);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const fetchBridgeData = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) {
      setRefreshingData(true);
    } else {
      setDataLoading(true);
    }
    setDataError(null);

    try {
      let refreshFailed = false;
      let refreshErrText = '';
      if (forceRefresh) {
        const refreshRes = await fetch(`${BRIDGE_BASE}/api/refresh`);
        const refreshJson = await refreshRes.json().catch(() => null);
        if (!refreshRes.ok || refreshJson?.ok === false || refreshJson?.stale === true) {
          refreshFailed = true;
          refreshErrText = refreshJson?.error || '刷新失败，当前保留历史缓存';
        }
      }
      const [sumRes, reposRes, starsRes, actRes, inboxRes] = await Promise.all([
        fetch(`${BRIDGE_BASE}/api/summary`),
        fetch(`${BRIDGE_BASE}/api/repos?scope=all`),
        fetch(`${BRIDGE_BASE}/api/stars`),
        fetch(`${BRIDGE_BASE}/api/activity`),
        fetch(`${BRIDGE_BASE}/api/inbox`),
      ]);
      if (!sumRes.ok || !reposRes.ok || !starsRes.ok || !actRes.ok) {
        throw new Error('本地 GitHub 桥接服务返回异常');
      }
      const [sumJson, reposJson, starsJson, actJson, inboxJson] = await Promise.all([
        sumRes.json(),
        reposRes.json(),
        starsRes.json(),
        actRes.json(),
        inboxRes.ok ? inboxRes.json() : Promise.resolve({ totalCount: 0 }),
      ]);
      setSummary(sumJson);
      setRepos(reposJson.items || []);
      setStars(starsJson.items || []);
      setFeatured(actJson.featured || []);
      setEvents(actJson.events || []);
      setInboxCount(Number(inboxJson?.totalCount) || 0);
      const anyStale = Boolean(
        sumJson?.stale || reposJson?.stale || starsJson?.stale || actJson?.stale || inboxJson?.stale,
      );
      if (forceRefresh) {
        if (refreshFailed || anyStale) {
          const msg = refreshErrText || '部分数据源回源失败，当前保留历史缓存';
          setDataError(msg);
          showToast(`刷新未完全成功（保留历史缓存）：${msg}`, 'error');
        } else {
          showToast('已同步最新 GitHub 仓库、审片与星标');
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '无法连接本地 GitHub 桥接服务';
      setDataError(msg);
      if (forceRefresh) {
        showToast(msg, 'error');
      }
    } finally {
      setDataLoading(false);
      setRefreshingData(false);
    }
  }, [showToast]);

  useEffect(() => {
    fetchBridgeData(false);
    window.workbenchAPI.getRepoMeta().then(setRepoMeta).catch(() => {});
    window.workbenchAPI.getModelConfig().then(setModelConfig).catch(() => {});

    const unsubState = window.workbenchAPI.onState((next) => {
      setWbState(next);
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
      unsubState();
      unsubSearch();
      unsubAppearance();
    };
  }, [fetchBridgeData]);

  const handleSaveMeta = useCallback(async (repoKey: string, nextMeta: RepoLocalMeta) => {
    const updated = await window.workbenchAPI.saveRepoMeta(repoKey, nextMeta);
    setRepoMeta(updated);
  }, []);

  const handleUpdatePrefs = useCallback((patch: Partial<UiPrefs>) => {
    window.workbenchAPI.updatePrefs(patch);
  }, []);

  const handleResetPrefs = useCallback(() => {
    window.workbenchAPI.resetUiPrefs();
    showToast('已恢复默认外观与布局');
  }, [showToast]);

  const handleToggleAppearance = useCallback(() => {
    if (wbState.mode === 'github') {
      window.workbenchAPI.setMode('split');
      setAppearanceOpen(true);
    } else {
      setAppearanceOpen((prev) => !prev);
    }
  }, [wbState.mode]);

  const handleUpdateAutoPatrol = useCallback(async (hours: number) => {
    const next = await window.workbenchAPI.updateAgentSettings({ autoPatrolHours: hours });
    setModelConfig(next);
    showToast(hours === 0 ? '已设为仅手动巡检' : `已开启每 ${hours === 24 ? '天' : '周'} 自动巡检`);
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
          data-badge={inboxCount > 0 ? String(inboxCount) : undefined}
        />
        <SegmentedControlItem value="patrol" label="巡检" />
        <SegmentedControlItem value="gate" label="把关" />
        <SegmentedControlItem value="parts" label="配件" />
        <SegmentedControlItem value="models" label="接入" />
      </SegmentedControl>
    </div>
  );

  const handleSendToGate = useCallback((draft: GatePrefillDraft) => {
    setGatePrefill(draft);
    setLeftSection('gate');
  }, []);

  const renderActiveSection = () => {
    if (leftSection === 'inbox') {
      return (
        <InboxPane
          onOpenUrl={(url) => window.workbenchAPI.openGitHubUrl(url)}
          onCountChange={setInboxCount}
          onSendToGate={handleSendToGate}
          onNotify={showToast}
        />
      );
    }
    if (leftSection === 'gate') {
      return (
        <GatePane
          mode={wbState.mode}
          useRightCanvas={useWideRightCanvas}
          leftColumnWidth={wbState.splitWidth}
          showGitHubRight={gateShowGitHub}
          onToggleGitHubRight={() => setGateShowGitHub((v) => !v)}
          repos={repos}
          repoMeta={repoMeta}
          modelConfig={modelConfig}
          prefillDraft={gatePrefill}
          onClearPrefill={() => setGatePrefill(null)}
          onOpenUrl={(url) => {
            setGateShowGitHub(true);
            window.workbenchAPI.openGitHubUrl(url);
          }}
          onSaveMeta={handleSaveMeta}
          onGoToModels={() => setLeftSection('models')}
          onNotify={showToast}
        />
      );
    }
    if (leftSection === 'patrol') {
      return (
        <PatrolPane
          autoPatrolHours={modelConfig?.autoPatrolHours ?? 0}
          hasActiveModel={hasActiveModel}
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
          hasActiveModel={hasActiveModel}
          onOpenUrl={(url) => window.workbenchAPI.openGitHubUrl(url)}
          onNotify={showToast}
        />
      );
    }
    if (leftSection === 'models') {
      return (
        <ModelsPane
          config={modelConfig}
          onConfigChange={setModelConfig}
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
