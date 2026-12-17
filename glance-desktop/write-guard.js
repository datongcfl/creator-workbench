const ALLOWED_WRITE_ACTIONS = [
  'pr_merge',
  'issue_close',
  'pr_reject',
  'issue_reject',
  'issue_create',
  'repo_star',
  'repo_unstar',
];

function isPositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0;
}

class WriteGateway {
  constructor({ dualGateEngine, auditLog, getOwner = () => '', allowWrites = true } = {}) {
    this.dualGateEngine = dualGateEngine;
    this.auditLog = auditLog;
    this.getOwner = typeof getOwner === 'function' ? getOwner : () => String(getOwner || '');
    this.allowWrites = allowWrites !== false;
  }

  authorize(request) {
    const action = String(request?.action || '').trim();
    if (!this.allowWrites) {
      return {
        allowed: false,
        reason: '工作台当前处于只读保护模式，已统一拦截写操作',
      };
    }

    if (!ALLOWED_WRITE_ACTIONS.includes(action)) {
      return {
        allowed: false,
        reason: `未授权的写入动作：${action || 'unknown'}`,
      };
    }

    const repo = String(request?.repo || '').trim();
    const number = request?.number;

    if (action === 'pr_merge') {
      if (!repo || !isPositiveInt(number)) {
        return { allowed: false, reason: '合并 PR 必须提供有效的仓库名与 PR 编号' };
      }
      if (!String(request?.expectedHeadSha || '').trim()) {
        return { allowed: false, reason: '合并 PR 必须绑定已审阅的提交 SHA（expectedHeadSha）' };
      }
      if (!this.dualGateEngine || typeof this.dualGateEngine.checkMergeAuthorization !== 'function') {
        return { allowed: false, reason: '双门把关授权器未就绪，拒绝合并' };
      }
      return this.dualGateEngine.checkMergeAuthorization({
        repo,
        number,
        headSha: request.expectedHeadSha,
        gateRecordId: request.gateRecordId,
      });
    }

    if (action === 'issue_close' || action === 'pr_reject' || action === 'issue_reject') {
      if (!repo || !isPositiveInt(number)) {
        return { allowed: false, reason: '该写入操作必须提供有效的仓库名与编号' };
      }
      return { allowed: true, gateRecordId: '' };
    }

    if (action === 'issue_create') {
      const title = String(request?.title || '').trim();
      if (!repo || !title) {
        return { allowed: false, reason: '创建 Issue 必须提供仓库名和标题' };
      }
      return { allowed: true, gateRecordId: '' };
    }

    if (action === 'repo_star' || action === 'repo_unstar') {
      const fullName = String(request?.fullName || '').trim();
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName)) {
        return { allowed: false, reason: 'Star 操作必须提供合法的 owner/repo 全名' };
      }
      return { allowed: true, gateRecordId: '' };
    }

    return { allowed: false, reason: `未授权的写入动作：${action}` };
  }

  safeAppendAudit(entry) {
    if (!this.auditLog || typeof this.auditLog.append !== 'function') {
      return '审计日志模块未就绪';
    }
    try {
      this.auditLog.append(entry);
      return null;
    } catch (err) {
      return err?.message || '本地审计日志写入失败';
    }
  }

  async executeWrite(request, remoteExecutor) {
    if (typeof remoteExecutor !== 'function') {
      throw new Error('缺少远端执行器');
    }

    const action = String(request?.action || '').trim();
    const owner = String(request?.owner || this.getOwner() || '').trim();
    const repo = String(request?.repo || request?.fullName || '').trim();
    const number = request?.number ?? null;
    const kind = request?.kind || null;
    const expectedHeadSha = String(request?.expectedHeadSha || '').trim();
    const detail = String(request?.detail || '').slice(0, 160);

    const auth = this.authorize(request);
    if (!auth.allowed) {
      this.safeAppendAudit({
        action: action || 'unknown',
        owner,
        repo,
        number,
        kind,
        headSha: expectedHeadSha,
        gateRecordId: String(request?.gateRecordId || ''),
        ok: false,
        blocked: true,
        error: auth.reason,
        detail: detail || '统一写入网关拦截',
      });
      throw new Error(auth.reason);
    }

    const gateRecordId = String(auth.gateRecordId || request?.gateRecordId || '');
    let res;
    try {
      res = await remoteExecutor(auth);
    } catch (err) {
      this.safeAppendAudit({
        action,
        owner,
        repo,
        number,
        kind,
        headSha: expectedHeadSha,
        gateRecordId,
        ok: false,
        blocked: false,
        error: err?.message || '远端操作失败',
        detail,
      });
      throw err;
    }

    const auditErr = this.safeAppendAudit({
      action,
      owner: res?.owner || owner,
      repo,
      number,
      kind,
      headSha: res?.headSha || expectedHeadSha,
      gateRecordId,
      ok: true,
      blocked: false,
      url: res?.url || '',
      detail,
    });

    return {
      ...(res && typeof res === 'object' ? res : {}),
      ok: true,
      auditRecorded: !auditErr,
      ...(auditErr
        ? {
            auditWarning: `远端写入已成功，但本地审计日志写入失败（请勿重复点击）：${auditErr}`,
          }
        : {}),
    };
  }
}

module.exports = {
  WriteGateway,
  ALLOWED_WRITE_ACTIONS,
};
