import type { DefinedTheme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import { stoneTheme } from '@astryxdesign/theme-stone/built';
import { chocolateTheme } from '@astryxdesign/theme-chocolate/built';
import { gothicTheme } from '@astryxdesign/theme-gothic/built';
import { matchaTheme } from '@astryxdesign/theme-matcha/built';
import { DARK_ONLY_THEMES, VALID_THEMES } from '../../theme-registry.js';
import type { Density, FontPreset, FontScale, SortBy, ThemeSlug } from './types';

export interface ThemeMeta {
  label: string;
  desc: string;
  darkOnly?: boolean;
  swatch: {
    bg: string;
    card: string;
    accent: string;
  };
  theme: DefinedTheme;
}

export const THEME_SLUGS = VALID_THEMES as ThemeSlug[];

export const ASTRYX_THEMES: Record<ThemeSlug, ThemeMeta> = {
  neutral: {
    label: '极简灰',
    desc: '冷静工具感',
    swatch: { bg: '#141416', card: '#1d1d21', accent: '#e4e4e7' },
    theme: neutralTheme,
  },
  stone: {
    label: '暖石板',
    desc: '温和耐看',
    swatch: { bg: '#171614', card: '#22201d', accent: '#d6cfc4' },
    theme: stoneTheme,
  },
  chocolate: {
    label: '暖可可',
    desc: '书房暖棕',
    swatch: { bg: '#1a1412', card: '#261d1a', accent: '#e3c08d' },
    theme: chocolateTheme,
  },
  gothic: {
    label: '深蓝灰',
    desc: '纯暗沉稳',
    darkOnly: DARK_ONLY_THEMES.includes('gothic'),
    swatch: { bg: '#11151d', card: '#1a202c', accent: '#9bb3d6' },
    theme: gothicTheme,
  },
  matcha: {
    label: '森系抹茶',
    desc: '自然护眼',
    swatch: { bg: '#121714', card: '#1b231e', accent: '#9bc49e' },
    theme: matchaTheme,
  },
};

export const FONT_PRESETS: Array<{ value: FontPreset; label: string }> = [
  { value: 'sans', label: '现代黑体' },
  { value: 'wenkai', label: '霞鹜文楷' },
  { value: 'serif', label: '思源宋体' },
  { value: 'mono', label: '极客等宽' },
];

export const FONT_SCALES: Array<{ value: FontScale; label: string }> = [
  { value: 'sm', label: '紧凑' },
  { value: 'md', label: '标准' },
  { value: 'lg', label: '舒适' },
];

export const DENSITY_OPTIONS: Array<{ value: Density; label: string }> = [
  { value: 'compact', label: '紧凑' },
  { value: 'default', label: '标准' },
  { value: 'comfortable', label: '舒适' },
];

export const SORT_OPTIONS: Array<{ value: SortBy; label: string }> = [
  { value: 'updated', label: '更新' },
  { value: 'stars', label: '星标' },
  { value: 'noted', label: '备注' },
  { value: 'name', label: '名称' },
];
