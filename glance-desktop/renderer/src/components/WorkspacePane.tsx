import type { PageNotifier } from '../page-feedback';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ArrowUpRight, LayoutGrid, List, Pin, Search } from 'lucide-react';
import { SORT_OPTIONS } from '../themes';
import { RepoCard, type UnifiedCardItem } from './RepoCard';
import type {
  ActivityEvent,
  DashboardSourceStates,
  Density,
  FilterTab,
  ListLayout,
  OverviewCols,
  RepoItem,
  RepoLocalMeta,
  RepoMetaMap,
  SortBy,
  StarItem,
  SummaryData,
  SurfaceStyle,
  UiPrefs,
  ViewMode,
} from '../types';

import type { FirstRunNotice, RepoMetaPatch, RepoMetaPhase } from '../types';

interface WorkspacePaneProps {
  mode: ViewMode;
  listLayout: ListLayout;
  density: Density;
  surfaceStyle: SurfaceStyle;
  sortBy: SortBy;
  overviewCols: OverviewCols;
  summary: SummaryData | null;
  repos: RepoItem[];
  stars: StarItem[];
  featured: RepoItem[];
  events: ActivityEvent[];
  repoMeta: RepoMetaMap;
  repoMetaPhase: RepoMetaPhase;
  repoMetaError: string | null;
  onRetryRepoMeta: () => void;
  activeTab: FilterTab;
  searchQuery: string;
  currentUrl: string;
  dataError: string | null;
  sourceStates: DashboardSourceStates;
  syncing?: boolean;
  connectionNotice: FirstRunNotice | null;
  searchInputRef: React.RefObject<HTMLDivElement | null>;
  onTabChange: (tab: FilterTab) => void;
  onSearchChange: (q: string) => void;
  onOpenUrl: (url: string) => void;
  onSaveMeta: (repoKey: string, nextMeta: RepoMetaPatch) => Promise<void>;
  onUpdatePrefs: (patch: Partial<UiPrefs>) => void;
  onNotify: PageNotifier;
  onRetry: () => void;
}

function buildQuickLinks(owner?: string) {
  const base = owner ? `https://github.com/${owner}` : 'https://github.com';
  return [
    { title: '我的 GitHub 主页', url: base },
    { title: '我的全部仓库', url: `${base}?tab=repositories` },
    { title: '我收藏的开源零件 (Stars)', url: `${base}?tab=stars` },
    { title: '我的 Pull Requests', url: 'https://github.com/pulls' },
  ];
}

export const WorkspacePane: React.FC<WorkspacePaneProps> = ({
  mode,
  listLayout,
  density,
  surfaceStyle,
  sortBy,
  overviewCols,
  summary,
  repos,
  stars,
  featured,
  events,
  repoMeta,
  repoMetaPhase,
  repoMetaError,
  onRetryRepoMeta,
  activeTab,
  searchQuery,
  currentUrl,
  dataError,
  sourceStates,
  syncing = false,
  connectionNotice,
  searchInputRef,
  onTabChange,
  onSearchChange,
  onOpenUrl,
  onSaveMeta,
  onUpdatePrefs,
  onNotify,
  onRetry,
}) => {
  const [kbdIndex, setKbdIndex] = useState<number>(-1);
  const listHostRef = useRef<HTMLDivElement | null>(null);
  const query = searchQuery.trim().toLowerCase();

  const repoToCard = (r: RepoItem): UnifiedCardItem => ({
    key: `repo:${r.id}`,
    title: r.name,
    description: r.description,
    url: r.url,
    language: r.language,
    metaText: `更新 ${r.updatedText}`,
    updatedDate: r.updatedDate,
    starsNum: r.stars,
    visibilityLabel: r.visibilityLabel,
    isPrivate: r.isPrivate,
    starsText: r.stars > 0 ? r.starsText : undefined,
    showStarBadge: r.stars > 0,
  });

  const starToCard = (s: StarItem): UnifiedCardItem => ({
    key: `repo:${s.id}`,
    title: s.fullName,
    description: s.description,
    url: s.url,
    language: s.language,
    metaText: '开源收藏',
    starsNum: s.stars ?? 0,
    starsText: s.starsText,
    showStarBadge: true,
  });

  const { pinnedCards, regularCards, allSortedCards } = useMemo(() => {
    const matchesQuery = (item: UnifiedCardItem): boolean => {
      if (!query) return true;
      const note = repoMeta[item.key]?.note || '';
      const localPath = repoMeta[item.key]?.localPath || '';
      return (
        item.title.toLowerCase().includes(query) ||
        (item.description ?? '').toLowerCase().includes(query) ||
        (item.language ?? '').toLowerCase().includes(query) ||
        note.toLowerCase().includes(query) ||
        localPath.toLowerCase().includes(query)
      );
    };

    let base: UnifiedCardItem[] = [];
    if (activeTab === 'stars') {
      base = stars.map(starToCard).filter(matchesQuery);
    } else if (activeTab === 'public') {
      base = repos.filter((r) => !r.isPrivate).map(repoToCard).filter(matchesQuery);
    } else if (activeTab === 'private') {
      base = repos.filter((r) => r.isPrivate).map(repoToCard).filter(matchesQuery);
    } else if (activeTab === 'all') {
      base = repos.map(repoToCard).filter(matchesQuery);
    }

    const compare = (a: UnifiedCardItem, b: UnifiedCardItem): number => {
      if (sortBy === 'stars') {
        return (b.starsNum || 0) - (a.starsNum || 0);
      }
      if (sortBy === 'noted') {
        const aNoted = repoMeta[a.key]?.note || repoMeta[a.key]?.localPath ? 1 : 0;
        const bNoted = repoMeta[b.key]?.note || repoMeta[b.key]?.localPath ? 1 : 0;
        if (aNoted !== bNoted) return bNoted - aNoted;
      }
      if (sortBy === 'name') {
        return a.title.localeCompare(b.title);
      }
      return 0;
    };

    const pinned = base.filter((c) => repoMeta[c.key]?.pinned).sort(compare);
    const regular = base.filter((c) => !repoMeta[c.key]?.pinned).sort(compare);
    return {
      pinnedCards: pinned,
      regularCards: regular,
      allSortedCards: [...pinned, ...regular],
    };
  }, [activeTab, query, repoMeta, repos, sortBy, stars]);

  const visibleEvents = useMemo(() => {
    if (!query) return events;
    return events.filter(
      (ev) => ev.repo.toLowerCase().includes(query) || ev.action.toLowerCase().includes(query),
    );
  }, [events, query]);

  useEffect(() => {
    setKbdIndex(-1);
  }, [activeTab, query, sortBy]);

  useEffect(() => {
    if (kbdIndex < 0) return;
    const target = listHostRef.current?.querySelector(`[data-kbd-index="${kbdIndex}"]`);
    target?.scrollIntoView({ block: 'nearest' });
  }, [kbdIndex]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (mode === 'github') return;
      const activeEl = document.activeElement as HTMLElement | null;
      const isEditingOtherInput =
        activeEl &&
        (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA') &&
        !searchInputRef.current?.contains(activeEl);
      if (isEditingOtherInput) return;

      if (e.key === 'ArrowDown') {
        if (allSortedCards.length === 0) return;
        e.preventDefault();
        setKbdIndex((prev) => (prev < allSortedCards.length - 1 ? prev + 1 : 0));
      } else if (e.key === 'ArrowUp') {
        if (allSortedCards.length === 0) return;
        e.preventDefault();
        setKbdIndex((prev) => (prev > 0 ? prev - 1 : allSortedCards.length - 1));
      } else if (e.key === 'Enter' && kbdIndex >= 0 && allSortedCards[kbdIndex]) {
        const isInSearch = searchInputRef.current?.contains(activeEl);
        if (isInSearch || activeEl === document.body) {
          e.preventDefault();
          onOpenUrl(allSortedCards[kbdIndex].url);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [allSortedCards, kbdIndex, mode, onOpenUrl, searchInputRef]);

  const isUrlActive = (url: string): boolean => {
    if (!currentUrl || !url) return false;
    return currentUrl.replace(/\/+$/, '') === url.replace(/\/+$/, '');
  };

  const activeSource = activeTab === 'activity' ? 'activity' : activeTab === 'stars' ? 'stars' : 'repos';
  const sourceStatus = sourceStates[activeSource];
  const sourceLabel = { repos: '仓库', stars: '星标', activity: '动态' }[activeSource];
  const hasSourceItems = (activeSource === 'activity' ? events : activeSource === 'stars' ? stars : repos).length > 0;
  const confirmedEmpty = !syncing && sourceStatus === 'complete' && !hasSourceItems && !query;
  const noReliableSnapshot = sourceStatus === 'failed' && !hasSourceItems;
  const viewState = syncing || sourceStatus === 'loading' ? 'loading'
    : sourceStatus === 'complete' ? (hasSourceItems ? 'ready' : 'empty')
    : noReliableSnapshot ? 'unavailable' : sourceStatus === 'failed' ? 'stale' : sourceStatus;
  const showConnectionNotice = noReliableSnapshot && (activeSource === 'repos' ||
    Object.values(sourceStates).every(status => status === 'failed'));
  const sourceNotice = showConnectionNotice ? connectionNotice : null;

  const repoKpi = (count: number) => syncing ? '—' : sourceStates.repos === 'complete' ? count
    : sourceStates.repos === 'partial' ? `${count}+` : '—';
  const starsKpi = syncing ? '—' : sourceStates.stars === 'complete' ? stars.length
    : sourceStates.stars === 'partial' ? `${stars.length}+` : '—';
  const repoKpiLabel = sourceStates.repos === 'partial' ? '（已返回）' : '';

  const renderKpiGrid = (nested = false) => (
    <div className={`wb-kpi-grid${nested ? ' is-nested' : ''}`}>
      <button
        type="button"
        className={`wb-kpi-btn${activeTab === 'all' ? ' is-active' : ''}`}
        onClick={() => onTabChange('all')}
      >
        <span className="wb-kpi-num">{repoKpi(repos.length)}</span>
        <span className="wb-kpi-label">全部{repoKpiLabel}</span>
      </button>
      <button
        type="button"
        className={`wb-kpi-btn${activeTab === 'public' ? ' is-active' : ''}`}
        onClick={() => onTabChange('public')}
      >
        <span className="wb-kpi-num">{repoKpi(repos.filter(repo => !repo.isPrivate).length)}</span>
        <span className="wb-kpi-label">公开{repoKpiLabel}</span>
      </button>
      <button
        type="button"
        className={`wb-kpi-btn${activeTab === 'private' ? ' is-active' : ''}`}
        onClick={() => onTabChange('private')}
      >
        <span className="wb-kpi-num">{repoKpi(repos.filter(repo => repo.isPrivate).length)}</span>
        <span className="wb-kpi-label">私有{repoKpiLabel}</span>
      </button>
      <button
        type="button"
        className={`wb-kpi-btn${activeTab === 'stars' ? ' is-active' : ''}`}
        onClick={() => onTabChange('stars')}
      >
        <span className="wb-kpi-num">{starsKpi}</span>
        <span className="wb-kpi-label">{sourceStates.stars === 'partial' ? '近期星标（部分）' : '星标'}</span>
      </button>
    </div>
  );

  const renderSearchAndTabs = (includeActivityTab: boolean) => (
    <>
      <div ref={searchInputRef}>
        <TextInput
          label="搜索仓库或收藏零件"
          isLabelHidden
          value={searchQuery}
          onChange={onSearchChange}
          placeholder="搜索仓库、语言、开源零件或备注 (Ctrl+K)"
          startIcon={<Search size={15} />}
          hasClear
          size="sm"
        />
      </div>
      <div className="wb-list-controls">
        <div className="wb-list-controls-left">
          <IconButton
            label={listLayout === 'card' ? '切到紧凑清单' : '切到卡片视图'}
            tooltip={listLayout === 'card' ? '切换为紧凑清单（一屏看更多）' : '切换为卡片视图'}
            icon={listLayout === 'card' ? <List size={14} /> : <LayoutGrid size={14} />}
            variant="secondary"
            size="sm"
            onClick={() =>
              onUpdatePrefs({ listLayout: listLayout === 'card' ? 'compact' : 'card' })
            }
          />
          {(!includeActivityTab || activeTab !== 'activity') &&
            SORT_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`wb-sort-chip${sortBy === opt.value ? ' is-active' : ''}`}
                onClick={() => onUpdatePrefs({ sortBy: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          {includeActivityTab && (
            <button
              type="button"
              className={`wb-sort-chip${activeTab === 'activity' ? ' is-active' : ''}`}
              onClick={() => onTabChange(activeTab === 'activity' ? 'all' : 'activity')}
            >
              动态
            </button>
          )}
        </div>
        <span className="wb-meta wb-source-status">
          {syncing ? '正在同步 · 暂显示上次快照'
            : sourceStatus === 'loading' ? '正在读取'
            : sourceStatus === 'failed' ? sourceLabel + '读取失败'
            : sourceStatus === 'stale' ? '历史缓存 · ' + sourceLabel + '数量未确认'
            : sourceStatus === 'partial' ? `部分返回 · 当前 ${activeSource === 'activity' ? visibleEvents.length : allSortedCards.length} 项`
            : activeSource === 'activity' ? visibleEvents.length + ' 条动态'
            : allSortedCards.length + ' 项'}
        </span>
      </div>
    </>
  );

  const renderRepoMetaStatus = () => (repos.length > 0 || stars.length > 0) && (
    <div data-testid="beta-repo-meta" data-meta-state={repoMetaPhase} className="wb-meta-row" role="status">
      {repoMetaPhase === 'failed' ? <>
        <span>备注未加载，暂不能编辑或置顶。{repoMetaError}</span>
        <Button label="重试加载仓库备注" variant="secondary" size="sm" onClick={onRetryRepoMeta} />
      </> : repoMetaPhase !== 'ready' ? '正在加载仓库备注，暂不能编辑或置顶。' : null}
    </div>
  );
  const renderMainList = (useGridInOverview = false) => {
    if (syncing && (activeSource === 'activity' ? visibleEvents.length === 0 : allSortedCards.length === 0)) {
      return (
        <EmptyState
          title={`正在同步${sourceLabel}`}
          description={hasSourceItems
            ? '上次快照没有符合当前筛选的条目，本次结果尚未确认。'
            : '上次快照没有可显示结果，本次数量尚未确认。'}
          isCompact
        />
      );
    }

    if (sourceStatus === 'loading' && !hasSourceItems) {
      return (
        <div className="wb-scroll-list">
          <Skeleton height={86} radius={3} />
          <Skeleton height={86} radius={3} />
          <Skeleton height={86} radius={3} />
        </div>
      );
    }

    if (!hasSourceItems && sourceStatus !== 'complete') {
      const title = sourceStatus === 'failed' ? sourceLabel + '读取失败' : sourceLabel + '尚未完整核实';
      const description = sourceStatus === 'failed' ? '本次未能确认这个列表，请重试。'
        : sourceStatus === 'stale' ? '本次回源失败，历史空列表不能代表当前结果。'
        : '此次只拿到部分结果，不能确认当前列表为空。';
      return (
        <EmptyState
          title={sourceNotice?.title || title}
          description={sourceNotice?.message || description}
          isCompact
          actions={<div className="wb-connection-actions">
            {sourceNotice?.command && <code className="wb-connection-command">{sourceNotice.command}</code>}
            <Button label="重试同步" variant="primary" size="sm" onClick={onRetry} />
          </div>}
        />
      );
    }

    if (activeSource === 'activity') {
      if (visibleEvents.length === 0) {
        return (
          <EmptyState
            title={confirmedEmpty ? '暂无 GitHub 动态' : sourceStatus === 'complete' ? '暂无匹配动态' : '已返回的动态中无匹配'}
            description={confirmedEmpty ? '本次已成功读取动态，未返回记录。' : '试试清空搜索关键词或切回全部仓库。'}
            isCompact
            actions={
              query ? (
                <Button label="清空搜索" variant="secondary" size="sm" onClick={() => onSearchChange('')} />
              ) : undefined
            }
          />
        );
      }
      return (
        <div className="wb-scroll-list" ref={listHostRef}>
          {visibleEvents.map((ev, idx) => (
            <button
              key={`${ev.repo}-${idx}`}
              type="button"
              className="wb-activity-item"
              onClick={() => onOpenUrl(ev.url)}
            >
              <span className="wb-repo-title">{ev.repo}</span>
              <span className="wb-repo-desc">{ev.action}</span>
              <span className="wb-meta">{ev.timeText}</span>
            </button>
          ))}
        </div>
      );
    }

    if (allSortedCards.length === 0) {
      return (
        <EmptyState
          title={confirmedEmpty
            ? activeSource === 'stars' ? '当前账号没有星标仓库' : 'CLI 账号个人名下没有仓库'
            : sourceStatus === 'complete' ? '没有匹配的仓库或零件' : '已返回的仓库或零件中无匹配'}
          description={confirmedEmpty ? '本次已成功读取列表，未返回记录。' : '换个关键词试试，或点击下方按钮重置筛选。'}
          isCompact
          actions={
            <Button
              label="显示全部仓库"
              variant="secondary"
              size="sm"
              onClick={() => {
                onSearchChange('');
                onTabChange('all');
              }}
            />
          }
        />
      );
    }

    return (
      <div
        className={`wb-scroll-list${useGridInOverview ? ' is-grid' : ''}`}
        ref={listHostRef}
      >
        {pinnedCards.length > 0 && (
          <div className="wb-section-tag" style={useGridInOverview ? { gridColumn: '1 / -1' } : undefined}>
            <Pin size={12} />
            <span>已置顶（{pinnedCards.length}）</span>
          </div>
        )}
        {pinnedCards.map((item, idx) => (
          <RepoCard
            key={item.key}
            item={item}
            meta={repoMeta[item.key]}
            metaReady={repoMetaPhase === 'ready'}
            isActiveUrl={isUrlActive(item.url)}
            isKbdFocused={kbdIndex === idx}
            kbdIndex={idx}
            listLayout={listLayout}
            density={density}
            surfaceStyle={surfaceStyle}
            onOpenUrl={onOpenUrl}
            onSaveMeta={onSaveMeta}
            onNotify={onNotify}
          />
        ))}
        {pinnedCards.length > 0 && regularCards.length > 0 && (
          <div className="wb-section-tag" style={useGridInOverview ? { gridColumn: '1 / -1' } : undefined}>
            <span>全部条目</span>
          </div>
        )}
        {regularCards.map((item, idx) => {
          const globalIdx = pinnedCards.length + idx;
          return (
            <RepoCard
              key={item.key}
              item={item}
              meta={repoMeta[item.key]}
              metaReady={repoMetaPhase === 'ready'}
              isActiveUrl={isUrlActive(item.url)}
              isKbdFocused={kbdIndex === globalIdx}
              kbdIndex={globalIdx}
              listLayout={listLayout}
              density={density}
              surfaceStyle={surfaceStyle}
              onOpenUrl={onOpenUrl}
              onSaveMeta={onSaveMeta}
              onNotify={onNotify}
            />
          );
        })}
      </div>
    );
  };

  if (mode === 'overview') {
    const quickLinks = buildQuickLinks(summary?.owner);
    const pinnedRepos = repos.filter((r) => repoMeta[`repo:${r.id}`]?.pinned);
    const rightHighlightRepos = [
      ...pinnedRepos,
      ...featured.filter((f) => !pinnedRepos.some((p) => p.name === f.name)),
    ].slice(0, 5);

    return (
      <div className={`wb-overview ${overviewCols === 2 ? 'cols-2' : 'cols-3'}`}>
        <div className="wb-col">
          <Card padding={3} variant="default">
            <Heading level={5} className="wb-section-heading">CLI 账号概览</Heading>
            <div style={{ marginTop: 10 }}>{renderKpiGrid(true)}</div>
            <div style={{ marginTop: 10 }}>
              <Text type="supporting" size="sm" color="secondary">
                最近活跃：{summary?.latestUpdate ?? '—'} · @{summary?.owner ?? '—'}
              </Text>
            </div>
          </Card>

          <Card padding={3} variant="default">
            <Heading level={5} className="wb-section-heading">快捷入口</Heading>
            <div className="wb-quick-list" style={{ marginTop: 8 }}>
              {quickLinks.map((link) => (
                <button
                  key={link.url}
                  type="button"
                  className="wb-quick-link"
                  onClick={() => onOpenUrl(link.url)}
                >
                  <span>{link.title}</span>
                  <ArrowUpRight size={14} />
                </button>
              ))}
            </div>
          </Card>
        </div>

        <div className="wb-col">
          {renderSearchAndTabs(false)}
          {renderRepoMetaStatus()}
          {dataError && !sourceNotice && <Banner status="warning" title="同步告警" description={dataError} collapsible={false} />}
          <div data-testid="beta-first-sync" data-state={viewState} style={{ display: 'contents' }}>{renderMainList(overviewCols === 2 && listLayout === 'card')}</div>
        </div>

        {overviewCols === 3 && (
          <div className="wb-col">
            <Card padding={3} variant="default">
              <Heading level={5} className="wb-section-heading">置顶与近期活跃</Heading>
              <div className="wb-quick-list" style={{ marginTop: 8 }}>
                {rightHighlightRepos.map((repo) => (
                  <button
                    key={repo.id}
                    type="button"
                    className="wb-quick-link"
                    onClick={() => onOpenUrl(repo.url)}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div className="wb-repo-title">
                        {repo.name}
                      </div>
                      <div className="wb-meta">
                        更新 {repo.updatedText}
                      </div>
                    </div>
                    <ArrowUpRight size={14} />
                  </button>
                ))}
              </div>
            </Card>

            <Card padding={3} variant="default">
              <Heading level={5} className="wb-section-heading">最近 GitHub 动态</Heading>
              <div className="wb-overview-activity" data-testid="overview-activity" data-state={syncing ? 'loading' : sourceStates.activity}>
                {(syncing || sourceStates.activity === 'loading') ? (
                  <p className="wb-meta" role="status">{events.length ? '正在刷新动态，暂显示上次结果。' : '正在读取 GitHub 动态…'}</p>
                ) : sourceStates.activity === 'failed' || sourceStates.activity === 'stale' || sourceStates.activity === 'partial' ? (
                  <div className="wb-activity-status">
                    <Banner status={sourceStates.activity === 'failed' ? 'error' : 'warning'}
                      title={sourceStates.activity === 'failed' ? 'GitHub 动态读取失败'
                        : sourceStates.activity === 'stale' ? '动态回源失败' : '只取得部分动态'}
                      description={events.length ? '以下是当前能显示的记录。' : '本次无法确认是否有动态。'}
                      collapsible={false} />
                    <Button label="重试读取动态" variant="secondary" size="sm" onClick={onRetry} />
                  </div>
                ) : events.length === 0 ? (
                  <p className="wb-meta">暂无 GitHub 动态。此次同步已成功。</p>
                ) : null}
                <div className="wb-scroll-list">
                {events.map((ev, idx) => (
                  <button
                    key={`${ev.repo}-${idx}`}
                    type="button"
                    className="wb-activity-item"
                    onClick={() => onOpenUrl(ev.url)}
                  >
                    <span className="wb-repo-title">
                      {ev.repo}
                    </span>
                    <span className="wb-repo-desc">
                      {ev.action}
                    </span>
                    <span className="wb-meta">{ev.timeText}</span>
                  </button>
                ))}
                </div>
              </div>
            </Card>
          </div>
        )}
      </div>
    );
  }

  return (
    <aside className="wb-sidebar">
      {renderKpiGrid()}
      {renderSearchAndTabs(true)}
      {renderRepoMetaStatus()}
      {dataError && !sourceNotice && <Banner status="warning" title="同步告警" description={dataError} collapsible={false} />}
      <div data-testid="beta-first-sync" data-state={viewState} style={{ display: 'contents' }}>{renderMainList()}</div>
    </aside>
  );
};
