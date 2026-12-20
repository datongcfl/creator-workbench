import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { once } from 'node:events';
import { createBridge, startBridgeServer } from '../../../glance-github/github-bridge.mjs';

const require = createRequire(import.meta.url);
const { AuditLog, safeAppendAudit } = require('../../audit-log');
const auditEntry = action => ({ action, repo: 'synthetic/kit', ok: false, blocked: true });
const content = (file) => fs.readFileSync(file, 'utf8').trim().split(/\n/).map(line => JSON.parse(line).action);

for (const mode of ['normal', 'temporary EPERM', 'persistent EPERM']) {
  test(`Follow-up B R04 archive remains available during replacement: ${mode}`, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-safe-audit-'));
    t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
    const log = new AuditLog(dir, { maxBytes: 1 });
    log.append(auditEntry('old archive'));
    log.append(auditEntry('active before rotation'));
    const oldArchive = fs.readFileSync(log.archivePath);
    assert.deepEqual(content(log.archivePath), ['old archive']);
    let attempts = 0;
    let archiveMissing = false;
    const originalRename = fs.renameSync;
    const rename = t.mock.method(fs, 'renameSync', (src, dest) => {
      if (src === log.logPath && dest === log.archivePath) {
        attempts += 1;
        archiveMissing ||= !fs.existsSync(log.archivePath);
        if (mode === 'persistent EPERM' || (mode === 'temporary EPERM' && attempts === 1)) {
          throw Object.assign(new Error('sensitive-path-placeholder'), { code: 'EPERM' });
        }
      }
      return originalRename(src, dest);
    });
    const receipt = safeAppendAudit(log, auditEntry('new record'));
    rename.mock.restore();
    assert.equal(archiveMissing, false, 'the previous archive must not disappear before a replacement exists');
    assert.equal(receipt.audited, true, 'new active record was written');
    assert.deepEqual(content(log.logPath), mode === 'persistent EPERM'
      ? ['active before rotation', 'new record'] : ['new record']);
    const reopened = new AuditLog(dir, { maxBytes: 1 });
    assert.equal(reopened.read().readError, null);
    assert.deepEqual(reopened.read().items.map(item => item.action), mode === 'persistent EPERM'
      ? ['new record', 'active before rotation'] : ['new record']);
    if (mode === 'persistent EPERM') {
      assert.equal(attempts, 4);
      assert.match(receipt.warning, /审计记录已写入.*轮转.*旧归档/);
      assert.doesNotMatch(receipt.warning, /sensitive-path-placeholder/);
      assert.deepEqual(fs.readFileSync(reopened.archivePath), oldArchive);
      const next = safeAppendAudit(reopened, auditEntry('recovered'));
      assert.deepEqual(next, { audited: true, warning: null });
      assert.deepEqual(content(reopened.archivePath), ['active before rotation', 'new record']);
      assert.deepEqual(content(reopened.logPath), ['recovered']);
    } else {
      assert.equal(attempts, mode === 'normal' ? 1 : 2);
      assert.equal(receipt.warning, null);
      assert.deepEqual(content(reopened.archivePath), ['active before rotation']);
    }
  });
}

test('Follow-up B R04 denied action stays audited when archival rotation is deferred', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-audit-bridge-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const audit = new AuditLog(dir, { maxBytes: 1 });
  audit.append(auditEntry('prior archive'));
  audit.append(auditEntry('existing active'));
  const oldArchive = fs.readFileSync(audit.archivePath);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (src, dest) => {
    if (src === audit.logPath && dest === audit.archivePath) {
      throw Object.assign(new Error('sensitive-path-placeholder'), { code: 'EPERM' });
    }
    return rename(src, dest);
  });
  const bridge = createBridge({ initialOwner: 'synthetic', auditLog: audit,
    runGhRaw: () => assert.fail('denied action must not invoke actual or mock gh') });
  const server = startBridgeServer(bridge, { host: '127.0.0.1', port: 0,
    sessionToken: 'synthetic-only', autoWarmup: false });
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/parts/star`, {
    method: 'POST', headers: { 'X-Workbench-Session-Token': 'synthetic-only', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fullName: 'synthetic/kit', star: true }),
  });
  const out = await response.json();
  assert.equal(response.status, 403);
  assert.equal(out.code, 'WRITE_FORBIDDEN');
  assert.equal(out.auditedByBridge, true);
  assert.match(out.auditWarning, /审计记录已写入.*轮转/);
  assert.doesNotMatch(out.auditWarning, /sensitive-path-placeholder|EPERM/);
  assert.equal(audit.read().totalCount, 2);
  assert.deepEqual(fs.readFileSync(audit.archivePath), oldArchive);
});
