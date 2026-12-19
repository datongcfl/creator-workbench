const VALID_THEMES = Object.freeze(['neutral', 'stone', 'chocolate', 'gothic', 'matcha']);
const DARK_ONLY_THEMES = Object.freeze(['gothic']);
const LIGHT_FALLBACK_THEME = 'neutral';

function isDarkOnlyTheme(themeSlug) {
  return DARK_ONLY_THEMES.includes(themeSlug);
}

function resolveEffectiveColorMode(themeSlug, colorMode) {
  if (isDarkOnlyTheme(themeSlug)) return 'dark';
  return colorMode === 'light' ? 'light' : 'dark';
}

function normalizeLightModeTheme(themeSlug) {
  return isDarkOnlyTheme(themeSlug) ? LIGHT_FALLBACK_THEME : themeSlug;
}

module.exports = {
  VALID_THEMES,
  DARK_ONLY_THEMES,
  LIGHT_FALLBACK_THEME,
  isDarkOnlyTheme,
  resolveEffectiveColorMode,
  normalizeLightModeTheme,
};
