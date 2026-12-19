const path = require('node:path');
const { isRecord, readJson, writeJson, withFileLock } = require('./guarded-json');
const { validRepoMeta } = require('./storage-schema');

const stableRepoKey = /^repo:[1-9][0-9]*$/;
const validAccountMeta = (value) => validRepoMeta(value) &&
  Object.keys(value).every((key) => stableRepoKey.test(key));

function accountFile(userDataDir, accountId) {
  const id = typeof accountId === 'string' ? accountId :
    Number.isSafeInteger(accountId) && accountId > 0 ? String(accountId) : '';
  if (!/^[1-9][0-9]*$/.test(id)) throw new Error('未验证 GitHub 账号 ID，无法读取或保存仓库备注');
  // Normal reads and saves never open the anonymous legacy file.
  return path.join(userDataDir, 'repo-meta-accounts', id + '.json');
}

function readAccountRepoMeta(userDataDir, accountId) {
  return readJson(accountFile(userDataDir, accountId), {}, validAccountMeta);
}

function validatePatch(repoKey, nextMeta) {
  if (typeof repoKey !== 'string' || !stableRepoKey.test(repoKey)) throw new Error('无效的稳定仓库 ID');
  if (!isRecord(nextMeta)) throw new Error('无效的仓库备注修改');
  const entries = Object.entries(nextMeta);
  const stringFields = new Set(['note', 'localPath', 'status']);
  for (const [key, value] of entries) {
    const valid = key === 'pinned' ? (value === null || typeof value === 'boolean') :
      stringFields.has(key) && (value === null || typeof value === 'string');
    if (!valid) throw new Error('无效的仓库备注修改字段');
  }
  return entries;
}

function saveAccountRepoMeta(userDataDir, accountId, repoKey, nextMeta) {
  const file = accountFile(userDataDir, accountId);
  const entries = validatePatch(repoKey, nextMeta);
  const map = readJson(file, {}, validAccountMeta);
  if (!entries.length) return map;
  const next = { ...map[repoKey] };
  for (const [key, value] of entries) {
    if (value === null || value === '' || value === false) delete next[key];
    else next[key] = value;
  }
  if (Object.keys(next).length) map[repoKey] = next;
  else delete map[repoKey];
  writeJson(file, map, validAccountMeta);
  return map;
}


function commitLegacyRepoMeta(userDataDir, accountId, rows) {
  const file = accountFile(userDataDir, accountId);
  const map = readJson(file, {}, validAccountMeta);
  if (!Array.isArray(rows) || !rows.length) throw new Error('未选择任何旧备注');
  for (const { repoKey, fields } of rows) {
    if (typeof repoKey !== 'string' || !stableRepoKey.test(repoKey) || !isRecord(fields)) throw new Error('恢复选择无效');
    if (Object.hasOwn(map, repoKey)) throw new Error('当前仓库已有本地资料，未恢复任何条目');
    map[repoKey] = fields;
  }
  writeJson(file, map, validAccountMeta, { preserveBackup: true });
  return map;
}

const serialized = (writer) => (dir, id, ...args) =>
  withFileLock(accountFile(dir, id), () => writer(dir, id, ...args));
module.exports = { readAccountRepoMeta, saveAccountRepoMeta, commitLegacyRepoMeta };
module.exports.saveAccountRepoMeta = (dir, id, repoKey, patch) => {
  accountFile(dir, id);
  validatePatch(repoKey, patch);
  return serialized(saveAccountRepoMeta)(dir, id, repoKey, patch);
};
module.exports.commitLegacyRepoMeta = serialized(commitLegacyRepoMeta);
