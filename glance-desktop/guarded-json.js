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
function waitSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function renameWithRetry(from, to, { retries = 3, rename = fs.renameSync, wait = waitSync } = {}) {
  for (let i = 0; ; i += 1) {
    try {
      rename(from, to);
      return;
    } catch (err) {
      if (i >= retries || !['EPERM', 'EBUSY', 'EACCES'].includes(err?.code)) throw err;
      wait(25 * (i + 1));
    }
  }
}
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
function writeJsonUnlocked(file, value, validate = isRecord, { preserveBackup = false, backupTransform = null } = {}) {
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
      if (backupTransform) {
        const protectedBytes = backupTransform(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(backup, protectedBytes, { flag: preserveBackup ? 'wx' : 'w', mode: 0o600 });
      } else {
        fs.copyFileSync(file, backup, preserveBackup ? fs.constants.COPYFILE_EXCL : 0);
      }
      newBackup = preserveBackup;
    }
    renameWithRetry(temp, file);
  } catch (err) {
    if (newBackup) {
      try { fs.rmSync(backup, { force: true }); } catch { /* Preserve primary error */ }
    }
    throw err;
  } finally {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch {
      // Avoid masking the primary write error.
    }
  }
}
// One cross-process lock protocol for every guarded JSON writer. Mutations must
// acquire it before reading their current value, not only around the rename.
const heldLocks = new Set();
function withFileLock(file, mutate, { timeoutMs = 10000 } = {}) {
  const absolute = path.resolve(file);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  const realFile = path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute));
  if (heldLocks.has(realFile)) return mutate(); // Synchronous nested save only.
  const lock = `${realFile}.write-lock`;
  const owner = path.join(lock, 'owner.json');
  const gate = `${lock}.gate`;
  const token = crypto.randomBytes(16).toString('hex');
  const started = Date.now();
  const busy = () => {
    const err = new Error('其他进程正在写入；写入锁未释放，原文件未改动。请重试；持续出现时退出所有工作台进程并检查写入锁。');
    err.code = 'STORAGE_BUSY';
    return err;
  };
  // Acquisition, release and dead-owner recovery share this same short-lived
  // coordinator. If a process dies INSIDE the coordinator, fail closed rather
  // than guessing that a newer lock owner may be removed safely.
  const coordinate = (operation) => {
    for (;;) {
      try { fs.mkdirSync(gate, { mode: 0o700 }); break; }
      catch (err) {
        if (err.code !== 'EEXIST') throw err;
        if (Date.now() - started >= timeoutMs) throw busy();
        waitSync(10);
      }
    }
    try { return operation(); }
    finally { fs.rmdirSync(gate); }
  };
  for (;;) {
    const acquired = coordinate(() => {
      try {
        fs.mkdirSync(lock, { mode: 0o700 });
        try { fs.writeFileSync(owner, JSON.stringify({ pid: process.pid, token }), { flag: 'wx', mode: 0o600 }); }
        catch (error) { try { fs.rmdirSync(lock); } catch {} throw error; }
        return true;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        try {
          const entry = JSON.parse(fs.readFileSync(owner, 'utf8'));
          let dead = false;
          if (Number.isSafeInteger(entry.pid) && entry.pid > 0) {
            try { process.kill(entry.pid, 0); } catch (err) { dead = err.code === 'ESRCH'; }
          }
          if (dead) { fs.unlinkSync(owner); fs.rmdirSync(lock); }
        } catch { /* Unverifiable ownership: never guess by age. */ }
        return false;
      }
    });
    if (acquired) break;
    if (Date.now() - started >= timeoutMs) throw busy();
    waitSync(10);
  }
  heldLocks.add(realFile);
  try {
    const result = mutate();
    if (result && typeof result.then === 'function') throw new Error('数据写入事务必须同步完成');
    return result;
  } finally {
    heldLocks.delete(realFile);
    coordinate(() => {
      const entry = JSON.parse(fs.readFileSync(owner, 'utf8'));
      if (entry.pid !== process.pid || entry.token !== token) throw busy();
      fs.unlinkSync(owner);
      fs.rmdirSync(lock);
    });
  }
}
function writeJson(file, value, validate = isRecord, options = {}) {
  return withFileLock(file, () => writeJsonUnlocked(file, value, validate, options));
}
function updateJson(file, fallback, validate, mutate, options = {}) {
  return withFileLock(file, () => {
    const value = mutate(readJson(file, fallback, validate));
    writeJsonUnlocked(file, value, validate, options);
    return value;
  });
}
module.exports = { readJson, writeJson, updateJson, withFileLock, isRecord, StorageReadError, renameWithRetry };
