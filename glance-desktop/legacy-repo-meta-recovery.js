const path = require('node:path');
const { createHash } = require('node:crypto');
const { isRecord, readJson } = require('./guarded-json');

const oldKey = /^repo:([A-Za-z0-9_.-]+)$/;
const validStatus = new Set(['active', 'maintaining', 'shipped', 'archived']);
const { canonicalId } = require('./account-session');

function readLegacyRepoMeta(userDataDir) {
  return readJson(path.join(userDataDir, 'repo-meta.json'), {});
}

function recoverableFields(record) {
  if (!isRecord(record)) return null;
  const fields = {};
  for (const key of ['note', 'localPath', 'status', 'pinned']) {
    if (!Object.hasOwn(record, key)) continue;
    const value = record[key];
    const valid = key === 'pinned' ? typeof value === 'boolean' :
      typeof value === 'string' && (key !== 'status' || value === '' || validStatus.has(value));
    if (!valid) return null;
    if (value) fields[key] = value;
  }
  return Object.keys(fields).length ? fields : null;
}

function requireTrustedPersonalRepos(repos) {
  if (!Array.isArray(repos)) throw new Error('无法确认当前个人仓库清单，请重试');
  const byName = new Map(), ids = new Set();
  for (const repo of repos) {
    const id = canonicalId(repo?.id);
    if (!id || typeof repo?.name !== 'string' || !repo.name) throw new Error('无法确认当前个人仓库清单，请重试');
    const name = repo.name.toLowerCase();
    // A repeated page row makes the entire snapshot unsuitable for recovery, not only that row.
    if (ids.has(id) || byName.has(name)) throw new Error('当前个人仓库清单不稳定（存在重复 ID 或同名），未恢复旧备注。请稍后重试预览。');
    ids.add(id);
    byName.set(name, { id, name: repo.name });
  }
  return byName;
}

function previewLegacyRepoMeta({ legacy, repos, current, accountId }) {
  const id = canonicalId(accountId);
  if (!id || !isRecord(legacy) || !isRecord(current)) {
    throw new Error('无法确认当前账号或恢复清单');
  }
  const repoMatches = requireTrustedPersonalRepos(repos);
  const oldNameCounts = new Map();
  for (const key of Object.keys(legacy)) {
    const name = oldKey.exec(key)?.[1].toLowerCase();
    if (name) oldNameCounts.set(name, (oldNameCounts.get(name) || 0) + 1);
  }
  const candidates = [], skipped = [];
  for (const legacyKey of Object.keys(legacy).sort()) {
    const fields = recoverableFields(legacy[legacyKey]);
    const name = oldKey.exec(legacyKey)?.[1].toLowerCase();
    const match = repoMatches.get(name);
    let reason;
    if (!name || !fields) reason = 'invalid';
    else if (oldNameCounts.get(name) > 1) reason = 'ambiguous';
    else if (!match) reason = 'unmatched';
    else {
      const repoKey = 'repo:' + match.id;
      if (Object.hasOwn(current, repoKey)) reason = 'conflict';
      else candidates.push({ legacyKey, repoKey, repoName: match.name, fields });
    }
    if (reason) skipped.push({ legacyKey, reason });
  }
  const revision = createHash('sha256').update(JSON.stringify({ id, candidates, skipped })).digest('hex');
  return { revision, candidates, skipped };
}

function planLegacyRepoMeta({ legacy, repos, current, accountId, revision, claims }) {
  const preview = previewLegacyRepoMeta({ legacy, repos, current, accountId });
  if (revision !== preview.revision) throw new Error('恢复预览已变化，请重新查看后确认');
  if (!Array.isArray(claims) || claims.length === 0 || claims.length > preview.candidates.length) {
    throw new Error('请明确选择要认领的旧备注');
  }
  const byKey = new Map(preview.candidates.map((row) => [row.legacyKey, row]));
  const seen = new Set();
  return claims.map((claim) => {
    const candidate = byKey.get(claim?.legacyKey);
    if (!isRecord(claim) || !candidate || candidate.repoKey !== claim.repoKey || seen.has(candidate.repoKey)) {
      throw new Error('恢复选择无效，请重新查看后确认');
    }
    seen.add(candidate.repoKey);
    return { repoKey: candidate.repoKey, fields: candidate.fields };
  });
}
module.exports = { readLegacyRepoMeta, previewLegacyRepoMeta, planLegacyRepoMeta, requireTrustedPersonalRepos };
