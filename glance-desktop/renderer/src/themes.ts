import type { DefinedTheme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import { stoneTheme } from '@astryxdesign/theme-stone/built';
import { chocolateTheme } from '@astryxdesign/theme-chocolate/built';
import { gothicTheme } from '@astryxdesign/theme-gothic/built';
import { matchaTheme } from '@astryxdesign/theme-matcha/built';
import type { ThemeSlug } from './types';

export interface ThemeMeta {
  label: string;
  darkOnly?: boolean;
  theme: DefinedTheme;
}

export const ASTRYX_THEMES: Record<ThemeSlug, ThemeMeta> = {
  neutral: { label: '极简灰', theme: neutralTheme },
  stone: { label: '暖石板', theme: stoneTheme },
  chocolate: { label: '暖可可', theme: chocolateTheme },
  gothic: { label: '深蓝灰', darkOnly: true, theme: gothicTheme },
  matcha: { label: '森系抹茶', theme: matchaTheme },
};
