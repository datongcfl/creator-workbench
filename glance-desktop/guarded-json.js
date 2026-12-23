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
class StorageWriteError extends Error {
  constructor(code, message, options) {
    // Electron preserves the message across IPC, but not custom Error fields.
    super(`${code}|${message}`, options);
    this.code = code;
  }
}
let writeScope = null;
function trackWrite(stage) {
  // A nested file save also belongs to the surrounding account transaction.
  for (let scope = writeScope; scope; scope = scope.parent) scope[stage] = true;
}
function releaseError(scope, completed, cause) {
  const suffix = cause?.code === 'EPERM' ? '（EPERM）' : '';
  const options = { cause };
  const recovery = '请先刷新核对实际数据，不要直接重试；若锁仍异常，退出所有工作台进程后检查写入锁。';
  if (scope.uncertain || (!completed && scope.committed)) {
    return new StorageWriteError('STORAGE_WRITE_UNCERTAIN', `无法确认本次操作是否完整保存，且写入锁收尾异常${suffix}。${recovery}`, options);
  }
  if (scope.committed) {
    return new StorageWriteError('STORAGE_COMMITTED_LOCK_ERROR', `本次文件写入已保存，但写入锁收尾异常${suffix}。${recovery}`, options);
  }
  return new StorageWriteError('STORAGE_LOCK_ERROR', `本次未提交新的数据文件，写入锁收尾异常${suffix}。${recovery}`, options);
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
    try { renameWithRetry(temp, file); }
    catch (err) {
      // If replacement throws, a simultaneous lock failure must not turn the
      // unresolved outcome into a claim that the original still exists.
      trackWrite('uncertain');
      throw err;
    }
    trackWrite('committed');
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
const OWNER_FILE = 'owner.json';
const LOCK_SUFFIX = '.write-lock';
const GATE_SUFFIX = '.write-lock.gate';
const LEGACY_GATE_STALE_MS = 1000;
const UNOWNED_LOCK_STALE_MS = 2000;
const SCAN_SKIP_DIRS = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'GPUPersistentCache', 'GrShaderCache', 'ShaderCache',
  'DawnGraphiteCache', 'DawnWebGPUCache', 'Local Storage', 'Session Storage', 'IndexedDB',
  'blob_storage', 'Partitions', 'Service Worker', 'Shared Dictionary', 'Dictionaries', 'Network',
]);
function readDirOwner(dir) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(dir, OWNER_FILE), 'utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}
function pidIsAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err?.code !== 'ESRCH'; }
}
function dirAgeMs(dir) {
  try { return Date.now() - fs.statSync(dir).mtimeMs; } catch { return -1; }
}
// Remove only lock/gate directories that contain nothing but our owner.json.
// Rename first so a concurrent creator can never observe a half-deleted path.
function removeOrphanDir(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return false; }
  if (names.some(name => name !== OWNER_FILE)) return false;
  const quarantine = `${dir}.orphan-${crypto.randomBytes(6).toString('hex')}`;
  try { fs.renameSync(dir, quarantine); } catch { return false; }
  for (const name of names) {
    try { fs.unlinkSync(path.join(quarantine, name)); } catch { /* best effort */ }
  }
  try { fs.rmdirSync(quarantine); } catch { /* best effort */ }
  return true;
}
// Startup scavenger for locks left behind by a killed or crashed process.
// The normal lock path stays fail-closed; this only runs before this process
// takes any lock, and only removes provably dead ownership or aged orphans.
function recoverStaleLocks(root, { legacyGateStaleMs = LEGACY_GATE_STALE_MS, unownedLockStaleMs = UNOWNED_LOCK_STALE_MS } = {}) {
  const result = { gatesRemoved: 0, locksRemoved: 0 };
  if (!root) return result;
  const walk = (dir, depth) => {
    if (depth > 8) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.name.endsWith(GATE_SUFFIX)) {
        const owner = readDirOwner(full);
        const hasPid = owner && Number.isSafeInteger(owner.pid) && owner.pid > 0;
        const orphan = hasPid ? !pidIsAlive(owner.pid) : dirAgeMs(full) >= legacyGateStaleMs;
        if (orphan && removeOrphanDir(full)) result.gatesRemoved += 1;
        continue;
      }
      if (entry.name.endsWith(LOCK_SUFFIX)) {
        const owner = readDirOwner(full);
        const hasPid = owner && Number.isSafeInteger(owner.pid) && owner.pid > 0;
        const orphan = hasPid ? !pidIsAlive(owner.pid) : dirAgeMs(full) >= unownedLockStaleMs;
        if (orphan && removeOrphanDir(full)) result.locksRemoved += 1;
        continue;
      }
      if (SCAN_SKIP_DIRS.has(entry.name)) continue;
      walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return result;
}
function withFileLock(file, mutate, { timeoutMs = 10000 } = {}) {
  const absolute = path.resolve(file);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  const realFile = path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute));
  if (heldLocks.has(realFile)) return mutate(); // Synchronous nested save only.
  const lock = `${realFile}${LOCK_SUFFIX}`;
  const owner = path.join(lock, OWNER_FILE);
  const gate = `${realFile}${GATE_SUFFIX}`;
  const gateOwner = path.join(gate, OWNER_FILE);
  const gateToken = crypto.randomBytes(16).toString('hex');
  const token = crypto.randomBytes(16).toString('hex');
  const deadline = Date.now() + timeoutMs;
  const busy = () => new StorageWriteError('STORAGE_BUSY', '未取得写入锁，本次未提交文件。请核对当前数据；若锁仍异常，退出所有工作台进程后检查写入锁。');
  // Acquisition, release and dead-owner recovery share this same short-lived
  // coordinator. If a process dies INSIDE the coordinator, fail closed rather
  // than guessing that a newer lock owner may be removed safely.
  const coordinate = (operation, until = deadline) => {
    let permissionRetryUntil;
    for (;;) {
      try { fs.mkdirSync(gate, { mode: 0o700 }); break; }
      catch (err) {
        const now = Date.now();
        if (err.code === 'EEXIST') {
          permissionRetryUntil = undefined;
          if (now >= until) throw busy();
        } else {
          // On Windows a contended gate mkdir can briefly report EPERM rather
          // than EEXIST. Retry the same atomic acquisition, never inspect or
          // remove another process's gate to make progress.
          if (process.platform !== 'win32' || err.code !== 'EPERM' || err.syscall !== 'mkdir') throw err;
          permissionRetryUntil ??= Math.min(until, now + 250);
          if (now >= permissionRetryUntil) throw err;
        }
        waitSync(10);
      }
    }
    try {
      fs.writeFileSync(gateOwner, JSON.stringify({ pid: process.pid, token: gateToken }), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      try { fs.rmdirSync(gate); } catch { /* preserve the primary error */ }
      throw error;
    }
    try { return operation(); }
    finally {
      const entry = readDirOwner(gate);
      if (!entry || entry.token === gateToken) {
        try { if (entry) fs.unlinkSync(gateOwner); }
        finally { fs.rmdirSync(gate); }
      }
    }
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
    if (Date.now() >= deadline) throw busy();
    waitSync(10);
  }
  heldLocks.add(realFile);
  const scope = { parent: writeScope, committed: false, uncertain: false };
  writeScope = scope;
  let completed = false;
  try {
    const result = mutate();
    if (result && typeof result.then === 'function') throw new Error('数据写入事务必须同步完成');
    completed = true;
    return result;
  } catch (error) {
    if (scope.committed && error?.code !== 'STORAGE_WRITE_UNCERTAIN') {
      // A downstream failure (e.g. another file's lock) cannot say that no
      // data was saved: this transaction already replaced at least one file.
      throw new StorageWriteError('STORAGE_WRITE_UNCERTAIN',
        '本次操作至少有一项数据已保存，未能确认全部保存。请先刷新核对实际数据，不要直接重试。',
        { cause: error });
    }
    throw error;
  } finally {
    writeScope = scope.parent;
    heldLocks.delete(realFile);
    try {
      // Give release its own budget: a successful mutation may already have
      // consumed the entire acquisition budget before a contender appears.
      coordinate(() => {
        const entry = JSON.parse(fs.readFileSync(owner, 'utf8'));
        if (entry.pid !== process.pid || entry.token !== token) throw busy();
        fs.unlinkSync(owner);
        fs.rmdirSync(lock);
      }, Date.now() + timeoutMs);
    } catch (cause) {
      throw releaseError(scope, completed, cause);
    }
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
module.exports = { readJson, writeJson, updateJson, withFileLock, recoverStaleLocks, isRecord, StorageReadError, renameWithRetry };
