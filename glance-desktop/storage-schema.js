const { isRecord, readJson, writeJson, withFileLock } = require('./guarded-json');
const validRepoMeta = (v) => isRecord(v) && Object.values(v).every((row) =>
  isRecord(row) && ['note', 'localPath', 'status'].every((key) => !(key in row) || typeof row[key] === 'string') &&
  (!('pinned' in row) || typeof row.pinned === 'boolean'));
const validModels = (v) => isRecord(v) &&
  (!('activeId' in v) || v.activeId === null || typeof v.activeId === 'string') &&
  ['dailyLimit', 'autoPatrolHours'].every((key) => !(key in v) || (typeof v[key] === 'number' && Number.isFinite(v[key]))) &&
  (!('providers' in v) || (Array.isArray(v.providers) && v.providers.every(isRecord)));
function storeRepoMeta(file, repoKey, nextMeta) {
  const map = readJson(file, {}, validRepoMeta);
  if (!nextMeta || (!nextMeta.note && !nextMeta.localPath && !nextMeta.status && !nextMeta.pinned)) delete map[repoKey];
  else map[repoKey] = nextMeta;
  writeJson(file, map, validRepoMeta);
  return map;
}
module.exports = { validRepoMeta, validModels, storeRepoMeta };
module.exports.storeRepoMeta = (file, key, meta) => withFileLock(file, () => storeRepoMeta(file, key, meta));
