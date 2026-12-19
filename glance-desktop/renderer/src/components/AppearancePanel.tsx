import React from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Banner } from '@astryxdesign/core/Banner';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { ArrowLeft, RotateCcw } from 'lucide-react';
import {
  ASTRYX_THEMES,
  DENSITY_OPTIONS,
  FONT_PRESETS,
  FONT_SCALES,
  SORT_OPTIONS,
} from '../themes';
import type {
  ColorMode,
  Density,
  FontPreset,
  FontScale,
  ListLayout,
  OverviewCols,
  SortBy,
  SurfaceStyle,
  ThemeSlug,
  UiPrefs,
} from '../types';

interface AppearancePanelProps {
  prefs: UiPrefs;
  readError?: string | null;
  onUpdatePrefs: (patch: Partial<UiPrefs>) => void;
  onResetPrefs: () => void;
  onClose: () => void;
}

export const AppearancePanel: React.FC<AppearancePanelProps> = ({
  prefs,
  readError,
  onUpdatePrefs,
  onResetPrefs,
  onClose,
}) => {
  const effectiveColorMode: ColorMode =
    ASTRYX_THEMES[prefs.themeSlug]?.darkOnly ? 'dark' : prefs.colorMode;

  return (
    <div className="wb-appearance-panel">
      <div className="wb-panel-head">
        <div>
          <Heading level={4}>外观与布局</Heading>
        </div>
        <Button
          label="返回列表"
          variant="secondary"
          size="sm"
          icon={<ArrowLeft size={14} />}
          onClick={onClose}
        />
      </div>

      {readError && <Banner status="error" title="外观设置读取失败" description={readError} collapsible={false} />}
      <Divider variant="subtle" />

      <div className="wb-panel-section">
        <div className="wb-panel-label">主题配色</div>
        <div className="wb-theme-swatches">
          {(Object.keys(ASTRYX_THEMES) as ThemeSlug[]).map((slug) => {
            const meta = ASTRYX_THEMES[slug];
            return (
              <button
                key={slug}
                type="button"
                className={`wb-swatch-btn${prefs.themeSlug === slug ? ' is-active' : ''}`}
                onClick={() => onUpdatePrefs({ themeSlug: slug })}
              >
                <div className="wb-swatch-dots">
                  <span className="wb-swatch-dot" style={{ background: meta.swatch.bg }} />
                  <span className="wb-swatch-dot" style={{ background: meta.swatch.card }} />
                  <span className="wb-swatch-dot" style={{ background: meta.swatch.accent }} />
                </div>
                <div className="wb-swatch-info">
                  <span className="wb-swatch-name">{meta.label}</span>
                  <span className="wb-swatch-desc">{meta.desc}</span>
                </div>
              </button>
            );
          })}
        </div>

        <SegmentedControl
          value={effectiveColorMode}
          onChange={(v) => onUpdatePrefs({ colorMode: v as ColorMode })}
          label="明暗模式"
          size="sm"
          layout="fill"
          isDisabled={ASTRYX_THEMES[prefs.themeSlug]?.darkOnly}
          disabledMessage="深蓝灰主题仅支持暗色模式"
        >
          <SegmentedControlItem value="dark" label="暗色模式（同步 GitHub）" />
          <SegmentedControlItem value="light" label="浅色模式（同步 GitHub）" />
        </SegmentedControl>
      </div>

      <Divider variant="subtle" />

      <div className="wb-panel-section">
        <div className="wb-panel-label">字体风格</div>
        <SegmentedControl
          value={prefs.fontPreset}
          onChange={(v) => onUpdatePrefs({ fontPreset: v as FontPreset })}
          label="字体风格"
          size="sm"
          layout="fill"
        >
          {FONT_PRESETS.map((item) => (
            <SegmentedControlItem key={item.value} value={item.value} label={item.label} />
          ))}
        </SegmentedControl>

        <div className="wb-panel-label" style={{ marginTop: 4 }}>字号档位</div>
        <SegmentedControl
          value={prefs.fontScale}
          onChange={(v) => onUpdatePrefs({ fontScale: v as FontScale })}
          label="字号档位"
          size="sm"
          layout="fill"
        >
          {FONT_SCALES.map((item) => (
            <SegmentedControlItem key={item.value} value={item.value} label={item.label} />
          ))}
        </SegmentedControl>
      </div>

      <Divider variant="subtle" />

      <details className="wb-panel-details">
        <summary className="wb-panel-details-summary">
          <span className="wb-panel-label">布局与列表偏好</span>
          <span className="wb-panel-sublabel">密度、布局、概览列数与默认排序</span>
        </summary>
        <div className="wb-panel-section wb-panel-details-body">
          <SegmentedControl
            value={prefs.listLayout}
            onChange={(v) => onUpdatePrefs({ listLayout: v as ListLayout })}
            label="列表布局"
            size="sm"
            layout="fill"
          >
            <SegmentedControlItem value="card" label="卡片视图" />
            <SegmentedControlItem value="compact" label="紧凑清单（高密度）" />
          </SegmentedControl>

          <SegmentedControl
            value={prefs.surfaceStyle}
            onChange={(v) => onUpdatePrefs({ surfaceStyle: v as SurfaceStyle })}
            label="表面风格"
            size="sm"
            layout="fill"
            isDisabled={prefs.listLayout === 'compact'}
            disabledMessage="紧凑清单模式下固定使用轻量行样式"
          >
            <SegmentedControlItem value="card" label="实底卡片" />
            <SegmentedControlItem value="flat" label="极简分隔线" />
          </SegmentedControl>

          <SegmentedControl
            value={prefs.density}
            onChange={(v) => onUpdatePrefs({ density: v as Density })}
            label="界面密度"
            size="sm"
            layout="fill"
          >
            {DENSITY_OPTIONS.map((item) => (
              <SegmentedControlItem key={item.value} value={item.value} label={item.label} />
            ))}
          </SegmentedControl>

          <SegmentedControl
            value={String(prefs.overviewCols)}
            onChange={(v) => onUpdatePrefs({ overviewCols: Number(v) as OverviewCols })}
            label="概览页列数"
            size="sm"
            layout="fill"
          >
            <SegmentedControlItem value="3" label="概览：三栏全览" />
            <SegmentedControlItem value="2" label="概览：双栏专注" />
          </SegmentedControl>

          <div className="wb-panel-label" style={{ marginTop: 4 }}>默认排序方式</div>
          <SegmentedControl
            value={prefs.sortBy}
            onChange={(v) => onUpdatePrefs({ sortBy: v as SortBy })}
            label="默认排序"
            size="sm"
            layout="fill"
          >
            {SORT_OPTIONS.map((item) => (
              <SegmentedControlItem key={item.value} value={item.value} label={item.label} />
            ))}
          </SegmentedControl>
        </div>
      </details>

      <Divider variant="subtle" />

      <div className="wb-panel-head" style={{ paddingBottom: 8 }}>
        <span className="wb-panel-sublabel">快捷键：Ctrl+K 搜索 · ↑↓ 切换 · Enter 打开 · Ctrl+, 外观</span>
        <Button
          label="恢复默认外观"
          variant="ghost"
          size="sm"
          icon={<RotateCcw size={13} />}
          onClick={onResetPrefs}
        />
      </div>
    </div>
  );
};
