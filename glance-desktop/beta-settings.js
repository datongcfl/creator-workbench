const path = require('node:path');
const { readJson, writeJson, withFileLock, isRecord } = require('./guarded-json');
const canonicalAccountId = value => typeof value === 'string' && /^[1-9][0-9]*$/.test(value) ? value : null;
const hours = (value) => [0, 24, 168].includes(value);
const valid = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
  (!Object.hasOwn(value, 'autoPatrolHours') || hours(value.autoPatrolHours)) &&
  (!Object.hasOwn(value, 'mcpLocalActionsEnabled') || typeof value.mcpLocalActionsEnabled === 'boolean') &&
  (!Object.hasOwn(value, 'mcpAccountId') || (value.mcpLocalActionsEnabled === true && canonicalAccountId(value.mcpAccountId))) &&
  (!Object.hasOwn(value, 'mcpAuthorizationByAccount') || (isRecord(value.mcpAuthorizationByAccount) &&
    Object.entries(value.mcpAuthorizationByAccount).every(([id, enabled]) => canonicalAccountId(id) && typeof enabled === 'boolean'))) &&
  Object.keys(value).every((key) => ['autoPatrolHours', 'mcpLocalActionsEnabled', 'mcpAccountId', 'mcpAuthorizationByAccount'].includes(key)));
function rawSettings(dir) {
  return readJson(path.join(dir, 'beta-settings.json'), {}, valid);
}
function legacyCadence(dir) {
  // No credential copy and no overwrite of the old model file.
  const legacy = readJson(path.join(dir, 'ai-models.json'), {}, require('./storage-schema').validModels);
  return hours(legacy.autoPatrolHours) ? legacy.autoPatrolHours : 0;
}
function readBetaSettings(dir, legacyHours) {
  const stored = rawSettings(dir);
  return {
    autoPatrolHours: Object.hasOwn(stored, 'autoPatrolHours') ? stored.autoPatrolHours
      : legacyHours === undefined ? legacyCadence(dir) : hours(legacyHours) ? legacyHours : 0,
    mcpLocalActionsEnabled: stored.mcpLocalActionsEnabled === true,
  };
}
function readBetaLocalActions(dir) {
  // Local authorization must not depend on parsing a damaged model/cadence file.
  return rawSettings(dir).mcpLocalActionsEnabled === true;
}
function readBoundMcpAuthorization(dir, accountId) {
  if (!canonicalAccountId(accountId)) return false;
  const saved = rawSettings(dir);
  return Object.hasOwn(saved, 'mcpAuthorizationByAccount')
    ? saved.mcpAuthorizationByAccount[accountId] === true
    : saved.mcpLocalActionsEnabled === true && saved.mcpAccountId === accountId;
}
function saveBetaSettings(dir, settings, confirmedAccountId = null) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('无效配置：仅允许更新定时巡检与 MCP 本地动作授权');
  }
  const allowed = new Set(['autoPatrolHours', 'mcpLocalActionsEnabled']);
  if (Object.keys(settings).some((key) => !allowed.has(key))) {
    throw new Error('无效配置：不得写入模型凭据或其他字段');
  }
  if (Object.hasOwn(settings, 'autoPatrolHours') && !hours(settings.autoPatrolHours)) {
    throw new Error('无效配置：自动巡检频率无效');
  }
  if (Object.hasOwn(settings, 'mcpLocalActionsEnabled') && typeof settings.mcpLocalActionsEnabled !== 'boolean') {
    throw new Error('无效配置：MCP 本地动作开关必须为布尔值');
  }
  const current = rawSettings(dir);
  const next = { ...current, ...settings };
  if (confirmedAccountId) {
    // Preserve the original legacy fields and migrate only an attributable grant
    // when making the first account-specific change. The map is authoritative.
    const prior = current.mcpAuthorizationByAccount || (current.mcpLocalActionsEnabled === true && current.mcpAccountId
      ? { [current.mcpAccountId]: true } : {});
    next.mcpAuthorizationByAccount = { ...prior, [confirmedAccountId]: settings.mcpLocalActionsEnabled };
    if (Object.hasOwn(current, 'mcpLocalActionsEnabled')) next.mcpLocalActionsEnabled = current.mcpLocalActionsEnabled;
    else delete next.mcpLocalActionsEnabled;
  } else if (Object.hasOwn(settings, 'mcpLocalActionsEnabled')) {
    delete next.mcpAccountId;
  }
  if (!Object.hasOwn(next, 'autoPatrolHours')) {
    try { next.autoPatrolHours = legacyCadence(dir); }
    catch (error) {
      if (error?.code !== 'CONFIG_READ_FAILED') throw error;
      // Unknown old cadence stays absent, not persisted as a false zero. Local
      // authorization can still be changed without touching the damaged file.
    }
  }
  if (!confirmedAccountId && !Object.hasOwn(next, 'mcpLocalActionsEnabled')) next.mcpLocalActionsEnabled = false;
  writeJson(path.join(dir, 'beta-settings.json'), next, valid);
  return next;
}
function saveBoundMcpAuthorization(dir, accountId, enabled) {
  if (!canonicalAccountId(accountId)) throw new Error('GitHub CLI 账号未确认，不能修改 MCP 本地动作授权');
  return withFileLock(path.join(dir, 'beta-settings.json'), () =>
    saveBetaSettings(dir, { mcpLocalActionsEnabled: enabled }, accountId));
}
module.exports = { readBetaSettings, readBetaLocalActions, readBoundMcpAuthorization, saveBoundMcpAuthorization, saveBetaSettings };
module.exports.saveBetaSettings = (dir, settings) => withFileLock(path.join(dir, 'beta-settings.json'), () => saveBetaSettings(dir, settings));
