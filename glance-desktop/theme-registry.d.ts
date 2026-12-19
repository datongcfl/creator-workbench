export const VALID_THEMES: readonly string[];
export const DARK_ONLY_THEMES: readonly string[];
export const LIGHT_FALLBACK_THEME: string;
export function isDarkOnlyTheme(themeSlug: string): boolean;
export function resolveEffectiveColorMode(themeSlug: string, colorMode: string): 'dark' | 'light';
export function normalizeLightModeTheme(themeSlug: string): string;
