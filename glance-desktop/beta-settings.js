const path = require('node:path');
const { readJson, writeJson } = require('./guarded-json');
const hours = (value) => [0, 24, 168].includes(value);
const valid = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
  hours(value.autoPatrolHours) && Object.keys(value).every((key) => key === 'autoPatrolHours'));
function readBetaSettings(dir, legacyHours = 0) {
  return readJson(path.join(dir, 'beta-settings.json'), { autoPatrolHours: hours(legacyHours) ? legacyHours : 0 }, valid);
}
function saveBetaSettings(dir, settings) {
  writeJson(path.join(dir, 'beta-settings.json'), settings, valid);
  return settings;
}
module.exports = { readBetaSettings, saveBetaSettings };
