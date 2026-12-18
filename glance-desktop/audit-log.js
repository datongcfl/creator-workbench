const fs = require('fs');
const path = require('path');

class AuditLog {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.logPath = path.join(userDataDir, 'github-audit-log.jsonl');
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
    fs.appendFileSync(this.logPath, `${JSON.stringify(record)}\n`, 'utf8');
    return record;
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

module.exports = { AuditLog };
