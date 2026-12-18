const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
class StorageReadError extends Error {
  constructor(file, kind) {
    const reason = kind === 'syntax' ? '文件不是有效的 JSON' : kind === 'shape' ? '文件结构无效' : '无法读取文件';
    const recoveryPath = `${file}.bak`;
    // JSON.parse errors can quote source text. Never attach the parser error or its cause.
    super(`无法读取配置，原文件未改动：${file}。原因：${reason}。请先复制原文件；如有有效的 ${recoveryPath}，可用它恢复，或修复 JSON 后重试。`);
    this.code = 'CONFIG_READ_FAILED';
    this.filePath = file;
    this.recoveryPath = recoveryPath;
  }
}
const isRecord = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
function readJson(file, fallback, validate = isRecord) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (err) {
    if (err.code === 'ENOENT') return typeof fallback === 'function' ? fallback() : fallback;
    throw new StorageReadError(file, 'read');
  }
  let value;
  try { value = JSON.parse(raw); }
  catch { throw new StorageReadError(file, 'syntax'); }
  let valid = false;
  try { valid = validate(value); }
  catch { /* Only the fixed structure error may leave this function. */ }
  if (!valid) throw new StorageReadError(file, 'shape');
  return value;
}
function writeJson(file, value, validate = isRecord, { preserveBackup = false } = {}) {
  readJson(file, null, validate);
  if (!validate(value)) throw new Error('拒绝保存无效配置');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const nonce = crypto.randomBytes(8).toString('hex');
  const temp = `${file}.${nonce}.tmp`;
  const backup = preserveBackup ? `${file}.recovery-${nonce}.bak` : `${file}.bak`;
  let newBackup = false;
  try {
    const fd = fs.openSync(temp, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value, null, 2), 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    if (fs.existsSync(file)) {
      fs.copyFileSync(file, backup, preserveBackup ? fs.constants.COPYFILE_EXCL : 0);
      newBackup = preserveBackup;
    }
    fs.renameSync(temp, file);
  } catch (err) {
    if (newBackup) fs.rmSync(backup, { force: true });
    throw err;
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}
module.exports = { readJson, writeJson, isRecord, StorageReadError };
