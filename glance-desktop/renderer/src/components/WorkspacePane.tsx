import React from 'react';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Button } from '@astryxdesign/core/Button';
import { ArrowUpRight, Search } from 'lucide-react';
import { RepoCard, type UnifiedCardItem } from './RepoCard';
import type {
  ActivityEvent,
  FilterTab,
  RepoItem,
  RepoLocalMeta,
  RepoMetaMap,
  StarItem,
  SummaryData,
  ViewMode,
} from '../types';

interface WorkspacePaneProps {
  mode: ViewMode;
  summary: SummaryData | null;
  repos: RepoItem[];
  stars: StarItem[];
  featured: RepoItem[];
  events: ActivityEvent[];
  repoMeta: RepoMetaMap;
  activeTab: FilterTab;
  searchQuery: string;
  currentUrl: string;
  dataLoading: boolean;
  dataError: string | null;
  searchInputRef: React.RefObject<HTMLDivElement | null>;
  onTabChange: (tab: FilterTab) => void;
  onSearchChange: (q: string) => void;
  onOpenUrl: (url: string) => void;
  onSaveMeta: (repoKey: string, nextMeta: RepoLocalMeta) => Promise<void>;
  onRetry: () => void;
}

const QUICK_LINKS = [
  { title: '我的全部仓库', url: 'https://github.com/datongcfl?tab=repositories' },
  { title: '我收藏的开源零件 (Stars)', url: 'https://github.com/datongcfl?tab=stars' },
  { title: '新建 GitHub 仓库', url: 'https://github.com/new' },
  { title: 'toolbox · 工具与定版库', url: 'https://github.com/datongcfl/toolbox' },
  { title: 'book-framework · 写书框架', url: 'https://github.com/datongcfl/book-framework' },
  { title: 'book-shelf · 专业书库', url: 'https://github.com/datongcfl/book-shelf' },
];

export const WorkspacePane: React.FC<WorkspacePaneProps> = ({
  mode,
  summary,
  repos,
  stars,
  featured,
  events,
  repoMeta,
  activeTab,
  searchQuery,
  currentUrl,
  dataLoading,
  dataError,
  searchInputRef,
  onTabChange,
  onSearchChange,
  onOpenUrl,
  onSaveMeta,
  onRetry,
}) => {
  const query = searchQuery.trim().toLowerCase();

  const repoToCard = (r: RepoItem): UnifiedCardItem => ({
    key: `repo:${r.name}`,
    title: r.name,
    description: r.description,
    url: r.url,
    language: r.language,
    metaText: `${r.updatedText}更新 · ${r.updatedDate}`,
    visibilityLabel: r.visibilityLabel,
    isPrivate: r.isPrivate,
    starsText: r.stars > 0 ? r.starsText : undefined,
    showStarBadge: r.stars > 0,
  });

  const starToCard = (s: StarItem): UnifiedCardItem => ({
    key: `star:${s.fullName}`,
    title: s.fullName,
    description: s.description,
    url: s.url,
    language: s.language,
    metaText: '开源收藏',
    starsText: s.starsText,
    showStarBadge: true,
  });

  const matchesQuery = (item: UnifiedCardItem): boolean => {
    if (!query) return true;
    const note = repoMeta[item.key]?.note || '';
    const localPath = repoMeta[item.key]?.localPath || '';
    return (
      item.title.toLowerCase().includes(query) ||
      item.description.toLowerCase().includes(query) ||
      item.language.toLowerCase().includes(query) ||
      note.toLowerCase().includes(query) ||
      localPath.toLowerCase().includes(query)
    );
  };

  let visibleCards: UnifiedCardItem[] = [];
  if (activeTab === 'stars') {
    visibleCards = stars.map(starToCard).filter(matchesQuery);
  } else if (activeTab === 'public') {
    visibleCards = repos.filter((r) => !r.isPrivate).map(repoToCard).filter(matchesQuery);
  } else if (activeTab === 'private') {
    visibleCards = repos.filter((r) => r.isPrivate).map(repoToCard).filter(matchesQuery);
  } else if (activeTab === 'all') {
    visibleCards = repos.map(repoToCard).filter(matchesQuery);
  }

  const visibleEvents = events.filter((ev) => {
    if (!query) return true;
    return ev.repo.toLowerCase().includes(query) || ev.action.toLowerCase().includes(query);
  });

  const isUrlActive = (url: string): boolean => {
    if (!currentUrl || !url) return false;
    return currentUrl.replace(/\/+$/, '') === url.replace(/\/+$/, '');
  };

  const renderKpiGrid = () => (
    <div className="wb-kpi-grid">
      <button
        type="button"
        className={`wb-kpi-btn${activeTab === 'all' ? ' is-active' : ''}`}
        onClick={() => onTabChange('all')}
      >
        <span className="wb-kpi-num">{summary?.totalRepos ?? '—'}</span>
        <span className="wb-kpi-label">全部</span>
      </button>
      <button
        type="button"
        className={`wb-kpi-btn${activeTab === 'public' ? ' is-active' : ''}`}
        onClick={() => onTabChange('public')}
      >
        <span className="wb-kpi-num">{summary?.publicCount ?? '—'}</span>
        <span className="wb-kpi-label">公开</span>
      </button>
      <button
        type="button"
        className={`wb-kpi-btn${activeTab === 'private' ? ' is-active' : ''}`}
        onClick={() => onTabChange('private')}
      >
        <span className="wb-kpi-num">{summary?.privateCount ?? '—'}</span>
        <span className="wb-kpi-label">私有</span>
      </button>
      <button
        type="button"
        className={`wb-kpi-btn${activeTab === 'stars' ? ' is-active' : ''}`}
        onClick={() => onTabChange('stars')}
      >
        <span className="wb-kpi-num">{summary?.recentStarsCount ?? '—'}</span>
        <span className="wb-kpi-label">星标</span>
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
      <SegmentedControl
        value={activeTab}
        onChange={(v) => onTabChange(v as FilterTab)}
        label="列表筛选"
        size="sm"
        layout="fill"
      >
        <SegmentedControlItem value="all" label="全部" />
        <SegmentedControlItem value="public" label="公开" />
        <SegmentedControlItem value="private" label="私有" />
        <SegmentedControlItem value="stars" label="收藏" />
        {includeActivityTab && <SegmentedControlItem value="activity" label="动态" />}
      </SegmentedControl>
    </>
  );

  const renderMainList = (showActivity: boolean) => {
    if (dataError) {
      return (
        <EmptyState
          title="GitHub 数据读取失败"
          description={dataError}
          isCompact
          actions={<Button label="重试同步" variant="primary" size="sm" onClick={onRetry} />}
        />
      );
    }

    if (dataLoading && repos.length === 0) {
      return (
        <div className="wb-scroll-list">
          <Skeleton height={86} radius={3} />
          <Skeleton height={86} radius={3} />
          <Skeleton height={86} radius={3} />
          <Skeleton height={86} radius={3} />
        </div>
      );
    }

    if (showActivity && activeTab === 'activity') {
      if (visibleEvents.length === 0) {
        return (
          <EmptyState
            title="暂无匹配动态"
            description="试试清空搜索关键词或切回全部仓库。"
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
        <div className="wb-scroll-list">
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

    if (visibleCards.length === 0) {
      return (
        <EmptyState
          title="没有匹配的仓库或零件"
          description="换个关键词试试，或点击下方按钮重置筛选。"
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
      <div className="wb-scroll-list">
        {visibleCards.map((item) => (
          <RepoCard
            key={item.key}
            item={item}
            meta={repoMeta[item.key]}
            isActiveUrl={isUrlActive(item.url)}
            onOpenUrl={onOpenUrl}
            onSaveMeta={onSaveMeta}
          />
        ))}
      </div>
    );
  };

  if (mode === 'overview') {
    return (
      <div className="wb-overview">
        <div className="wb-col">
          <Card padding={3} variant="default">
            <Heading level={5}>账号概览</Heading>
            <div style={{ marginTop: 10 }}>{renderKpiGrid()}</div>
            <div style={{ marginTop: 10 }}>
              <Text type="supporting" size="sm" color="secondary">
                最近活跃：{summary?.latestUpdate ?? '—'} · @{summary?.owner ?? 'datongcfl'}
              </Text>
            </div>
          </Card>

          <Card padding={3} variant="default">
            <Heading level={5}>快捷入口</Heading>
            <div className="wb-quick-list" style={{ marginTop: 8 }}>
              {QUICK_LINKS.map((link) => (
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
          {renderMainList(false)}
        </div>

        <div className="wb-col">
          <Card padding={3} variant="default">
            <Heading level={5}>核心仓库状态</Heading>
            <div className="wb-quick-list" style={{ marginTop: 8 }}>
              {featured.map((repo) => (
                <button
                  key={repo.name}
                  type="button"
                  className="wb-quick-link"
                  onClick={() => onOpenUrl(repo.url)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div className="wb-repo-title" style={{ fontSize: 15 }}>
                      {repo.name}
                    </div>
                    <div className="wb-meta">
                      {repo.language} · {repo.visibilityLabel} · {repo.updatedText}
                    </div>
                  </div>
                  <ArrowUpRight size={14} />
                </button>
              ))}
            </div>
          </Card>

          <Card padding={3} variant="default">
            <Heading level={5}>最近 GitHub 动态</Heading>
            <div className="wb-scroll-list" style={{ marginTop: 8, maxHeight: 360 }}>
              {events.map((ev, idx) => (
                <button
                  key={`${ev.repo}-${idx}`}
                  type="button"
                  className="wb-activity-item"
                  onClick={() => onOpenUrl(ev.url)}
                >
                  <span className="wb-repo-title" style={{ fontSize: 14 }}>
                    {ev.repo}
                  </span>
                  <span className="wb-repo-desc" style={{ fontSize: 13 }}>
                    {ev.action}
                  </span>
                  <span className="wb-meta">{ev.timeText}</span>
                </button>
              ))}
            </div>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <aside className="wb-sidebar">
      {renderKpiGrid()}
      {renderSearchAndTabs(true)}
      {renderMainList(true)}
    </aside>
  );
};
