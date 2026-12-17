import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Theme } from '@astryxdesign/core/theme';
import { Toast } from '@astryxdesign/core/Toast';
import { ASTRYX_THEMES } from './themes';
import { AppearancePanel } from './components/AppearancePanel';
import { TopBar } from './components/TopBar';
import { WorkspacePane } from './components/WorkspacePane';
import type {
  ActivityEvent,
  ColorMode,
  FilterTab,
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
    url: 'https://github.com/datongcfl',
    title: '',
    canGoBack: false,
    canGoForward: false,
    loading: false,
  });

  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [repos, setRepos] = useState<RepoItem[]>([]);
  const [stars, setStars] = useState<StarItem[]>([]);
  const [featured, setFeatured] = useState<RepoItem[]>([]);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [repoMeta, setRepoMeta] = useState<RepoMetaMap>({});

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
      if (forceRefresh) {
        await fetch(`${BRIDGE_BASE}/api/refresh`);
      }
      const [sumRes, reposRes, starsRes, actRes] = await Promise.all([
        fetch(`${BRIDGE_BASE}/api/summary`),
        fetch(`${BRIDGE_BASE}/api/repos?scope=all`),
        fetch(`${BRIDGE_BASE}/api/stars`),
        fetch(`${BRIDGE_BASE}/api/activity`),
      ]);
      if (!sumRes.ok || !reposRes.ok || !starsRes.ok || !actRes.ok) {
        throw new Error('本地 GitHub 桥接服务返回异常');
      }
      const [sumJson, reposJson, starsJson, actJson] = await Promise.all([
        sumRes.json(),
        reposRes.json(),
        starsRes.json(),
        actRes.json(),
      ]);
      setSummary(sumJson);
      setRepos(reposJson.items || []);
      setStars(starsJson.items || []);
      setFeatured(actJson.featured || []);
      setEvents(actJson.events || []);
      if (forceRefresh) {
        showToast('已同步最新 GitHub 仓库与星标');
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

    const unsubState = window.workbenchAPI.onState((next) => {
      setWbState(next);
    });
    const unsubSearch = window.workbenchAPI.onFocusSearch(() => {
      setAppearanceOpen(false);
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

  const bodyStyle: React.CSSProperties =
    wbState.mode === 'split'
      ? { width: `${wbState.splitWidth}px` }
      : wbState.mode === 'overview'
        ? { right: 0 }
        : {};

  const effectiveColorMode: ColorMode =
    wbState.themeSlug === 'gothic' ? 'dark' : wbState.colorMode;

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

  return (
    <Theme theme={activeTheme} mode={effectiveColorMode}>
      <div
        className="wb-shell"
        data-theme-slug={wbState.themeSlug}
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
          onGoHome={() => window.workbenchAPI.openGitHubUrl('https://github.com/datongcfl')}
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
          ) : (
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
