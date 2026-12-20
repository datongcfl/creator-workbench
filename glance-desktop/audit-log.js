const fs = require('fs');
const path = require('path');
const { renameWithRetry } = require('./guarded-json');

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

class AuditLog {
  constructor(userDataDir, { maxBytes = DEFAULT_MAX_BYTES } = {}) {
    this.userDataDir = userDataDir;
    this.logPath = path.join(userDataDir, 'github-audit-log.jsonl');
    this.archivePath = `${this.logPath}.1`;
    this.maxBytes = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MAX_BYTES;
  }

  rotateIfNeeded(nextBytes) {
    let size = 0;
    try {
      size = fs.statSync(this.logPath).size;
    } catch (err) {
      return err?.code === 'ENOENT' ? 'not_needed' : 'deferred';
    }
    if (size === 0 || size + nextBytes <= this.maxBytes) return 'not_needed';
    try {
      // Rename atomically replaces the archive. Never unlink it before this
      // succeeds; if the destination is held open, keep both existing files.
      renameWithRetry(this.logPath, this.archivePath);
      return 'rotated';
    } catch {
      return 'deferred';
    }
  }

  append(entry) {
    const record = {
      id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      action: String(entry.action || 'unknown'),
      owner: String(entry.owner || ''),
      repo: String(entry.repo || ''),
      number: entry.number ? Number(entry.number) : null,
      kind: entry.kind || null,
      headSha: String(entry.headSha || ''),
      gateRecordId: String(entry.gateRecordId || ''),
      ok: Boolean(entry.ok),
      blocked: Boolean(entry.blocked),
      url: String(entry.url || ''),
      detail: String(entry.detail || '').slice(0, 300),
      error: entry.error ? String(entry.error).slice(0, 300) : null,
    };

    fs.mkdirSync(this.userDataDir, { recursive: true });
    const line = `${JSON.stringify(record)}\n`;
    const rotationDeferred = this.rotateIfNeeded(Buffer.byteLength(line, 'utf8')) === 'deferred';
    fs.appendFileSync(this.logPath, line, 'utf8');
    return { ...record, rotationDeferred };
  }

  read(limit = 50, repoFilter = '') {
    try {
      const raw = fs.readFileSync(this.logPath, 'utf8');
      const lines = raw.split(/\r?\n/).filter(Boolean);
      const items = [];
      let badLines = 0;

      for (const line of lines) {
        try {
          const record = JSON.parse(line);
          if (!record || typeof record !== 'object' || Array.isArray(record) ||
              typeof record.action !== 'string' || typeof record.timestamp !== 'string' ||
              typeof record.ok !== 'boolean' || typeof record.blocked !== 'boolean') { badLines += 1; continue; }
          items.push(record);
        } catch {
          badLines += 1;
        }
      }

      const cleanRepo = String(repoFilter || '').trim().toLowerCase();
      const filtered = cleanRepo
        ? items.filter((r) => String(r.repo || '').toLowerCase() === cleanRepo)
        : items;

      const cap = Math.max(1, Math.min(200, Number(limit) || 50));
      return {
        items: filtered.slice(-cap).reverse(),
        totalCount: filtered.length,
        readError: badLines > 0 ? `审计日志中有 ${badLines} 行格式损坏（已跳过）` : null,
        logPath: this.logPath,
      };
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return {
          items: [],
          totalCount: 0,
          readError: null,
          logPath: this.logPath,
        };
      }
      return {
        items: [],
        totalCount: 0,
        readError: `审计日志读取失败：${err?.message || '未知错误'}`,
        logPath: this.logPath,
      };
    }
  }
}

function safeAppendAudit(auditLog, entry) {
  if (!auditLog || typeof auditLog.append !== 'function') {
    return { audited: false, warning: '本地审计日志未就绪' };
  }
  try {
    const receipt = auditLog.append(entry);
    return {
      audited: true,
      warning: receipt?.rotationDeferred === true
        ? '审计记录已写入；归档轮转暂未完成，已有旧归档保留。'
        : null,
    };
  } catch {
    return { audited: false, warning: '本地审计日志写入失败' };
  }
}

module.exports = { AuditLog, DEFAULT_MAX_BYTES, safeAppendAudit };
