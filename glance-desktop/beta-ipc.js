// Explicit current-distribution surface. Legacy engines may remain as source,
// but they do not gain an IPC entry merely by registering a new handler.
const invokeChannels = new Set([
  'get-repo-meta', 'save-repo-meta', 'preview-legacy-repo-meta', 'confirm-legacy-repo-meta',
  'show-local-data-folder', 'pick-folder', 'open-folder', 'open-vscode',
  'load-dashboard-data', 'get-inbox', 'get-inbox-detail', 'review-inbox-item',
  'approve-inbox-item', 'reject-inbox-item', 'run-patrol', 'create-github-issue',
  'hunt-parts', 'toggle-star-part', 'get-model-config', 'update-agent-settings', 'get-audit-log',
].map((name) => 'workbench:' + name));
function isBetaInvokeAllowed(channel) { return invokeChannels.has(channel); }
function betaSchedulePatch(patch) {
  if (!patch || Object.keys(patch).some((key) => key !== 'autoPatrolHours') ||
      ![0, 24, 168].includes(patch.autoPatrolHours)) throw new Error('只读 Beta 仅允许修改巡检频率');
  return { autoPatrolHours: patch.autoPatrolHours };
}
module.exports = { isBetaInvokeAllowed, betaSchedulePatch };
