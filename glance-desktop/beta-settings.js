const path = require('node:path');
const { readJson, writeJson, withFileLock } = require('./guarded-json');
const hours = (value) => [0, 24, 168].includes(value);
const valid = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
  hours(value.autoPatrolHours) &&
  (!Object.hasOwn(value, 'mcpLocalActionsEnabled') || typeof value.mcpLocalActionsEnabled === 'boolean') &&
  Object.keys(value).every((key) => key === 'autoPatrolHours' || key === 'mcpLocalActionsEnabled'));
function readBetaSettings(dir, legacyHours) {
  const stored = readJson(
    path.join(dir, 'beta-settings.json'),
    () => {
      if (legacyHours === undefined) {
        // Read only the cadence; never rewrite or copy legacy credentials.
        const legacy = readJson(path.join(dir, 'ai-models.json'), {}, require('./storage-schema').validModels);
        legacyHours = legacy.autoPatrolHours ?? 0;
      }
      return { autoPatrolHours: hours(legacyHours) ? legacyHours : 0, mcpLocalActionsEnabled: false };
    },
    valid,
  );
  return {
    autoPatrolHours: stored.autoPatrolHours,
    mcpLocalActionsEnabled: stored.mcpLocalActionsEnabled === true,
  };
}
function saveBetaSettings(dir, settings) {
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
  const current = readBetaSettings(dir);
  const next = {
    autoPatrolHours: Object.hasOwn(settings, 'autoPatrolHours') ? settings.autoPatrolHours : current.autoPatrolHours,
    mcpLocalActionsEnabled: Object.hasOwn(settings, 'mcpLocalActionsEnabled')
      ? settings.mcpLocalActionsEnabled
      : current.mcpLocalActionsEnabled,
  };
  writeJson(path.join(dir, 'beta-settings.json'), next, valid);
  return next;
}
module.exports = { readBetaSettings, saveBetaSettings };
module.exports.saveBetaSettings = (dir, settings) => withFileLock(path.join(dir, 'beta-settings.json'), () => saveBetaSettings(dir, settings));
