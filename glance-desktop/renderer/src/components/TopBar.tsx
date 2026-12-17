import React from 'react';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Plus,
  RefreshCw,
  RotateCw,
} from 'lucide-react';
import type { ViewMode } from '../types';

interface TopBarProps {
  mode: ViewMode;
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  refreshingData: boolean;
  onModeChange: (mode: ViewMode) => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onGoHome: () => void;
  onNewRepo: () => void;
  onOpenExternal: () => void;
  onRefreshData: () => void;
}

function formatCompactUrl(rawUrl: string): string {
  if (!rawUrl) return 'github.com/datongcfl';
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${parsed.hostname}${path}${parsed.search}`;
  } catch {
    return rawUrl;
  }
}

export const TopBar: React.FC<TopBarProps> = ({
  mode,
  url,
  canGoBack,
  canGoForward,
  loading,
  refreshingData,
  onModeChange,
  onBack,
  onForward,
  onReload,
  onGoHome,
  onNewRepo,
  onOpenExternal,
  onRefreshData,
}) => {
  return (
    <header className={`wb-topbar${loading ? ' is-loading' : ''}`}>
      <div className="wb-topbar-left">
        <button
          type="button"
          className="wb-brand-btn"
          onClick={onGoHome}
          title="回到我的 GitHub 主页 (datongcfl)"
          aria-label="回到我的 GitHub 主页"
        >
          G
        </button>

        <SegmentedControl
          value={mode}
          onChange={(val) => onModeChange(val as ViewMode)}
          label="工作区视图模式"
          size="sm"
        >
          <SegmentedControlItem value="overview" label="概览" />
          <SegmentedControlItem value="split" label="分屏" />
          <SegmentedControlItem value="github" label="GitHub" />
        </SegmentedControl>
      </div>

      <div className="wb-topbar-center">
        <IconButton
          label="后退"
          tooltip="后退 (Alt+←)"
          icon={<ArrowLeft size={15} />}
          variant="ghost"
          size="sm"
          isDisabled={!canGoBack}
          onClick={onBack}
        />
        <IconButton
          label="前进"
          tooltip="前进 (Alt+→)"
          icon={<ArrowRight size={15} />}
          variant="ghost"
          size="sm"
          isDisabled={!canGoForward}
          onClick={onForward}
        />
        <IconButton
          label="刷新页面"
          tooltip="刷新当前 GitHub 页面"
          icon={<RotateCw size={15} />}
          variant="ghost"
          size="sm"
          onClick={onReload}
        />
        <div className="wb-path-pill" title={url || 'https://github.com/datongcfl'}>
          {formatCompactUrl(url)}
        </div>
      </div>

      <div className="wb-topbar-right">
        <IconButton
          label="同步 GitHub 数据"
          tooltip="立即刷新仓库、星标与动态缓存"
          icon={<RefreshCw size={15} />}
          variant="ghost"
          size="sm"
          isLoading={refreshingData}
          onClick={onRefreshData}
        />
        <Button
          label="新建仓库"
          variant="primary"
          size="sm"
          icon={<Plus size={14} />}
          onClick={onNewRepo}
        />
        <Button
          label="浏览器"
          variant="secondary"
          size="sm"
          icon={<ExternalLink size={14} />}
          tooltip="在系统默认浏览器中打开当前页面"
          onClick={onOpenExternal}
        />
      </div>

      <div className="wb-loading-line" />
    </header>
  );
};
