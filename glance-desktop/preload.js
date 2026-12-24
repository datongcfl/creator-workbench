const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workbenchAPI', {
  setMode: (mode) => ipcRenderer.send('workbench:set-mode', mode),
  setRightHost: (host) => ipcRenderer.send('workbench:set-right-host', host),
  setSplitWidth: (width) => ipcRenderer.send('workbench:set-split-width', width),
  setTheme: (slug) => ipcRenderer.send('workbench:set-theme', slug),
  setColorMode: (mode) => ipcRenderer.send('workbench:set-color-mode', mode),
  updatePrefs: (patch) => ipcRenderer.send('workbench:update-prefs', patch),
  resetUiPrefs: () => ipcRenderer.send('workbench:reset-ui-prefs'),
  navBack: () => ipcRenderer.send('workbench:nav-back'),
  navForward: () => ipcRenderer.send('workbench:nav-forward'),
  navReload: () => ipcRenderer.send('workbench:nav-reload'),
  openGitHubUrl: (url) => ipcRenderer.send('workbench:open-github-url', url),
  openExternal: () => ipcRenderer.send('workbench:open-external'),
  requestState: () => ipcRenderer.send('workbench:request-state'),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('workbench:state', listener);
    return () => ipcRenderer.removeListener('workbench:state', listener);
  },
  onFocusSearch: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('workbench:focus-search', listener);
    return () => ipcRenderer.removeListener('workbench:focus-search', listener);
  },
  onToggleAppearance: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('workbench:toggle-appearance', listener);
    return () => ipcRenderer.removeListener('workbench:toggle-appearance', listener);
  },
  onAiActivity: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('workbench:ai-activity', listener);
    return () => ipcRenderer.removeListener('workbench:ai-activity', listener);
  },
  getRepoMeta: () => ipcRenderer.invoke('workbench:get-repo-meta'),
  previewLegacyRepoMeta: () => ipcRenderer.invoke('workbench:preview-legacy-repo-meta'),
  confirmLegacyRepoMeta: (revision, claim) => ipcRenderer.invoke('workbench:confirm-legacy-repo-meta', revision, claim),
  showLocalDataFolder: () => ipcRenderer.invoke('workbench:show-local-data-folder'),
  saveRepoMeta: (repoKey, meta) => ipcRenderer.invoke('workbench:save-repo-meta', repoKey, meta),
  pickFolder: (defaultPath) => ipcRenderer.invoke('workbench:pick-folder', defaultPath),
  openFolder: (folderPath) => ipcRenderer.invoke('workbench:open-folder', folderPath),
  openInVSCode: (folderPath) => ipcRenderer.invoke('workbench:open-vscode', folderPath),

  // V1.1 Agent Workbench APIs
  loadDashboardData: (forceRefresh, requestId) =>
    ipcRenderer.invoke('workbench:load-dashboard-data', Boolean(forceRefresh), requestId),
  onDashboardRepos: (callback) => {
    const listener = (_event, update) => callback(update);
    ipcRenderer.on('workbench:dashboard-repos', listener);
    return () => ipcRenderer.removeListener('workbench:dashboard-repos', listener);
  },
  onScheduledDashboard: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('workbench:scheduled-dashboard', listener);
    return () => ipcRenderer.removeListener('workbench:scheduled-dashboard', listener);
  },
  getInbox: () => ipcRenderer.invoke('workbench:get-inbox'),
  getInboxDetail: (params) => ipcRenderer.invoke('workbench:get-inbox-detail', params),
  reviewInboxItem: (params) => ipcRenderer.invoke('workbench:review-inbox-item', params),
  runPatrol: (deep, forceRefresh = false, providerId) => ipcRenderer.invoke('workbench:run-patrol', deep, Boolean(forceRefresh), providerId),
  huntParts: (params) => ipcRenderer.invoke('workbench:hunt-parts', params),
  getPartsCatalog: () => ipcRenderer.invoke('workbench:get-parts-catalog'),
  savePartCatalogItem: (input) => ipcRenderer.invoke('workbench:save-part-catalog-item', input),
  createPartJob: (params) => ipcRenderer.invoke('workbench:create-part-job', params),
  createWorkOrder: (params) => ipcRenderer.invoke('workbench:create-work-order', params),
  getModelConfig: () => ipcRenderer.invoke('workbench:get-model-config'),
  saveModelProvider: (provider) => ipcRenderer.invoke('workbench:save-model-provider', provider),
  deleteModelProvider: (id) => ipcRenderer.invoke('workbench:delete-model-provider', id),
  setActiveModel: (id) => ipcRenderer.invoke('workbench:set-active-model', id),
  testModelProvider: (id) => ipcRenderer.invoke('workbench:test-model-provider', id),
  detectLocalClis: () => ipcRenderer.invoke('workbench:detect-local-clis'),
  updateAgentSettings: (patch) => ipcRenderer.invoke('workbench:update-agent-settings', patch),
  cancelAiRun: (runId) => ipcRenderer.invoke('workbench:cancel-ai-run', runId),
  getPatrolWorkspace: () => ipcRenderer.invoke('workbench:get-patrol-workspace'),
  savePatrolPolicy: (repoKey, patch) => ipcRenderer.invoke('workbench:save-patrol-policy', repoKey, patch),
  savePatrolRule: (ruleInput) => ipcRenderer.invoke('workbench:save-patrol-rule', ruleInput),
  saveRepoGuardrail: (repoKey, guardrailInput) => ipcRenderer.invoke('workbench:save-repo-guardrail', repoKey, guardrailInput),
  generatePatrolJobs: (params) => ipcRenderer.invoke('workbench:generate-patrol-jobs', params),
  updateMaintenanceJob: (jobId, patch) => ipcRenderer.invoke('workbench:update-maintenance-job', jobId, patch),
  getAuditLog: (params) => ipcRenderer.invoke('workbench:get-audit-log', params),
  getAiTraces: (params) => ipcRenderer.invoke('workbench:get-ai-traces', params),
  getAiTraceDetail: (id) => ipcRenderer.invoke('workbench:get-ai-trace-detail', id),
  getOutboundMcpInfo: () => ipcRenderer.invoke('workbench:get-outbound-mcp-info'),
  probeWorkbenchMcp: () => ipcRenderer.invoke('workbench:probe-workbench-mcp'),
  getBuildInfo: () => ipcRenderer.invoke('workbench:get-build-info'),
  checkRepoVersion: () => ipcRenderer.invoke('workbench:check-repo-version'),
});
