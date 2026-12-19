const { readJson, writeJson, withFileLock, isRecord } = require('./guarded-json');
const stringKeys = ['mode', 'themeSlug', 'colorMode', 'fontPreset', 'fontScale', 'listLayout', 'density', 'surfaceStyle', 'sortBy'];
const validPrefs = (value) => isRecord(value) && stringKeys.every((key) => !(key in value) || typeof value[key] === 'string') &&
  ['splitWidth', 'overviewCols'].every((key) => !(key in value) || Number.isFinite(value[key]));
function withUserPrefs(file, next) {
  const previous = readJson(file, {}, validPrefs);
  if (next === undefined) return previous;
  const updated = { ...previous, ...next };
  writeJson(file, updated, validPrefs);
  return updated;
}
module.exports = { withUserPrefs };
module.exports.withUserPrefs = (file, next) => next === undefined ? withUserPrefs(file) : withFileLock(file, () => withUserPrefs(file, next));
