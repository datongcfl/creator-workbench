const path = require('node:path');
const { readJson, writeJson } = require('./guarded-json');
const hours = (value) => [0, 24, 168].includes(value);
const valid = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
  hours(value.autoPatrolHours) &&
  (!Object.hasOwn(value, 'mcpLocalActionsEnabled') || typeof value.mcpLocalActionsEnabled === 'boolean') &&
  Object.keys(value).every((key) => key === 'autoPatrolHours' || key === 'mcpLocalActionsEnabled'));
function readBetaSettings(dir, legacyHours = 0) {
  const stored = readJson(
    path.join(dir, 'beta-settings.json'),
    { autoPatrolHours: hours(legacyHours) ? legacyHours : 0, mcpLocalActionsEnabled: false },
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
