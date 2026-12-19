// Explicit current-distribution surface. Legacy engines may remain as source,
// but they do not gain an IPC entry merely by registering a new handler.
const invokeChannels = new Set([
  'get-repo-meta', 'save-repo-meta', 'preview-legacy-repo-meta', 'confirm-legacy-repo-meta',
  'show-local-data-folder', 'pick-folder', 'open-folder', 'open-vscode',
  'load-dashboard-data', 'get-inbox', 'get-inbox-detail', 'review-inbox-item',
  'approve-inbox-item', 'reject-inbox-item', 'run-patrol', 'create-github-issue',
  'hunt-parts', 'toggle-star-part', 'get-model-config', 'update-agent-settings', 'get-audit-log',
  'save-model-provider', 'delete-model-provider', 'set-active-model', 'test-model-provider',
  'detect-local-clis', 'cancel-ai-run',
  'get-patrol-workspace', 'save-patrol-policy', 'save-patrol-rule', 'save-repo-guardrail',
  'generate-patrol-jobs', 'update-maintenance-job',
  'get-parts-catalog', 'save-part-catalog-item', 'create-part-job', 'create-work-order',
  'get-ai-traces', 'get-ai-trace-detail', 'get-outbound-mcp-info', 'probe-workbench-mcp',
].map((name) => 'workbench:' + name));
function isBetaInvokeAllowed(channel) { return invokeChannels.has(channel); }
function betaSchedulePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('仅允许修改巡检频率、每日调用上限或 MCP 本地动作授权');
  }
  const allowed = ['autoPatrolHours', 'dailyLimit', 'mcpLocalActionsEnabled'];
  const keys = Object.keys(patch);
  if (!keys.length || keys.some((key) => !allowed.includes(key))) {
    throw new Error('仅允许修改巡检频率、每日调用上限或 MCP 本地动作授权');
  }
  const out = {};
  for (const key of keys) {
    if (key === 'autoPatrolHours') {
      if (![0, 24, 168].includes(patch.autoPatrolHours)) {
        throw new Error('巡检频率仅支持 0、24 或 168 小时');
      }
      out.autoPatrolHours = patch.autoPatrolHours;
    } else if (key === 'dailyLimit') {
      if (!Number.isSafeInteger(patch.dailyLimit) || patch.dailyLimit < 5 || patch.dailyLimit > 500) {
        throw new Error('每日调用上限须为 5 到 500 的整数');
      }
      out.dailyLimit = patch.dailyLimit;
    } else {
      if (typeof patch.mcpLocalActionsEnabled !== 'boolean') {
        throw new Error('MCP 本地动作授权必须为布尔值');
      }
      out.mcpLocalActionsEnabled = patch.mcpLocalActionsEnabled;
    }
  }
  return out;
}
module.exports = { isBetaInvokeAllowed, betaSchedulePatch };
