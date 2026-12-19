import React from 'react';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Moon,
  RefreshCw,
  RotateCw,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { ASTRYX_THEMES } from '../themes';
import type { ColorMode, ThemeSlug, ViewMode } from '../types';

interface TopBarProps {
  mode: ViewMode;
  themeSlug: ThemeSlug;
  colorMode: ColorMode;
  appearanceOpen: boolean;
  owner: string;
  githubHome: string;
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  refreshingData: boolean;
  syncStopped: boolean;
  onModeChange: (mode: ViewMode) => void;
  onToggleAppearance: () => void;
  onToggleColorMode: () => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onGoHome: () => void;
  onOpenExternal: () => void;
  onRefreshData: () => void;
}

function formatCompactUrl(rawUrl: string, fallback: string): string {
  if (!rawUrl) return fallback;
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
  themeSlug,
  colorMode,
  appearanceOpen,
  owner,
  githubHome,
  url,
  canGoBack,
  canGoForward,
  loading,
  refreshingData,
  syncStopped,
  onModeChange,
  onToggleAppearance,
  onToggleColorMode,
  onBack,
  onForward,
  onReload,
  onGoHome,
  onOpenExternal,
  onRefreshData,
}) => {
  const effectiveMode: ColorMode = ASTRYX_THEMES[themeSlug]?.darkOnly ? 'dark' : colorMode;
  const themeLabel = ASTRYX_THEMES[themeSlug]?.label || '极简灰';
  const colorModeTip =
    ASTRYX_THEMES[themeSlug]?.darkOnly
      ? '当前深蓝灰主题仅支持暗色模式'
      : effectiveMode === 'dark'
        ? '切换浅色模式'
        : '切换暗色模式';

  const homeLabel = owner ? `回到我的 GitHub 主页 (@${owner})` : '回到我的 GitHub 主页';
  const compactFallback = owner ? `github.com/${owner}` : 'github.com';
  const showBrowserControls = mode !== 'overview';

  return (
    <header className={`wb-topbar${loading ? ' is-loading' : ''}`}>
      <div className="wb-topbar-left">
        <button
          type="button"
          className="wb-brand-btn"
          onClick={onGoHome}
          title={homeLabel}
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

      <div className={`wb-topbar-center${showBrowserControls ? '' : ' is-overview'}`}>
        {showBrowserControls ? (
          <>
            <span title="后退 (Alt+←)" style={{ display: 'inline-flex' }}>
              <IconButton
                label="后退"
                icon={<ArrowLeft size={15} />}
                variant="ghost"
                size="sm"
                isDisabled={!canGoBack}
                onClick={onBack}
              />
            </span>
            <span title="前进 (Alt+→)" style={{ display: 'inline-flex' }}>
              <IconButton
                label="前进"
                icon={<ArrowRight size={15} />}
                variant="ghost"
                size="sm"
                isDisabled={!canGoForward}
                onClick={onForward}
              />
            </span>
            <span title="刷新当前 GitHub 页面" style={{ display: 'inline-flex' }}>
              <IconButton
                label="刷新页面"
                icon={<RotateCw size={15} />}
                variant="ghost"
                size="sm"
                onClick={onReload}
              />
            </span>
            <div className="wb-path-pill" title={url || githubHome || 'https://github.com'}>
              {formatCompactUrl(url, compactFallback)}
            </div>
          </>
        ) : (
          <div className="wb-overview-context" title={owner ? `@${owner} · GitHub 工作台` : 'GitHub 工作台'}>
            {owner ? `@${owner} · GitHub 工作台` : 'GitHub 工作台'}
          </div>
        )}
      </div>

      <div className="wb-topbar-right">
        <span title={`外观、字体与布局（当前：${themeLabel}）(Ctrl+,)`} style={{ display: 'inline-flex' }}>
          <Button
            label="外观"
            variant={appearanceOpen ? 'secondary' : 'ghost'}
            size="sm"
            icon={<SlidersHorizontal size={14} />}
            onClick={onToggleAppearance}
          />
        </span>
        <span title={colorModeTip} style={{ display: 'inline-flex' }}>
          <IconButton
            label="切换明暗模式"
            icon={effectiveMode === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            variant="ghost"
            size="sm"
            isDisabled={ASTRYX_THEMES[themeSlug]?.darkOnly}
            onClick={onToggleColorMode}
          />
        </span>
        <span title={syncStopped ? '账号已变更，请重开工作台' : '立即同步仓库、星标与动态'} style={{ display: 'inline-flex' }}>
          <IconButton
            label="同步 GitHub 数据"
            icon={<RefreshCw size={15} />}
            variant="ghost"
            size="sm"
            isLoading={refreshingData}
            isDisabled={syncStopped}
            onClick={onRefreshData}
          />
        </span>
        {showBrowserControls && (
          <span title="在系统默认浏览器中打开当前页面" style={{ display: 'inline-flex' }}>
            <Button
              label="浏览器"
              variant="secondary"
              size="sm"
              icon={<ExternalLink size={14} />}
              onClick={onOpenExternal}
            />
          </span>
        )}
      </div>

      <div className="wb-loading-line" />
    </header>
  );
};
