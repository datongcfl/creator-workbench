const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
class StorageReadError extends Error {
  constructor(file, cause) {
    super(`无法读取配置，原文件未改动：${file}。请先复制原文件，再从 ${file}.bak 恢复，或修复 JSON 后重试。原因：${cause.message}`);
    this.code = 'CONFIG_READ_FAILED';
    this.filePath = file;
    this.recoveryPath = `${file}.bak`;
  }
}
const isRecord = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
function readJson(file, fallback, validate = isRecord) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!validate(value)) throw new Error('文件结构无效');
    return value;
  } catch (err) {
    if (err.code === 'ENOENT') return typeof fallback === 'function' ? fallback() : fallback;
    throw new StorageReadError(file, err);
  }
}
function writeJson(file, value, validate = isRecord) {
  readJson(file, null, validate);
  if (!validate(value)) throw new Error('拒绝保存无效配置');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  try {
    const fd = fs.openSync(temp, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value, null, 2), 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}
module.exports = { readJson, writeJson, isRecord, StorageReadError };
