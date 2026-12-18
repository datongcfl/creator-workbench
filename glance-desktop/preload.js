const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workbenchAPI', {
  setMode: (mode) => ipcRenderer.send('workbench:set-mode', mode),
  setRightHost: (host) => ipcRenderer.send('workbench:set-right-host', host),
  setSplitWidth: (width) => ipcRenderer.send('workbench:set-split-width', width),
  openThemeMenu: () => ipcRenderer.send('workbench:open-theme-menu'),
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
  getInbox: () => ipcRenderer.invoke('workbench:get-inbox'),
  getInboxDetail: (params) => ipcRenderer.invoke('workbench:get-inbox-detail', params),
  reviewInboxItem: (params) => ipcRenderer.invoke('workbench:review-inbox-item', params),
  approveInboxItem: (params) => ipcRenderer.invoke('workbench:approve-inbox-item', params),
  rejectInboxItem: (params) => ipcRenderer.invoke('workbench:reject-inbox-item', params),
  runPatrol: (deep) => ipcRenderer.invoke('workbench:run-patrol', deep),
  createGitHubIssue: (params) => ipcRenderer.invoke('workbench:create-github-issue', params),
  huntParts: (params) => ipcRenderer.invoke('workbench:hunt-parts', params),
  toggleStarPart: (fullName, star) => ipcRenderer.invoke('workbench:toggle-star-part', { fullName, star }),
  getModelConfig: () => ipcRenderer.invoke('workbench:get-model-config'),
  saveModelProvider: (provider) => ipcRenderer.invoke('workbench:save-model-provider', provider),
  deleteModelProvider: (id) => ipcRenderer.invoke('workbench:delete-model-provider', id),
  setActiveModel: (id) => ipcRenderer.invoke('workbench:set-active-model', id),
  testModelProvider: (id) => ipcRenderer.invoke('workbench:test-model-provider', id),
  updateAgentSettings: (patch) => ipcRenderer.invoke('workbench:update-agent-settings', patch),
  detectLocalClis: () => ipcRenderer.invoke('workbench:detect-local-clis'),
  getMcpConfig: () => ipcRenderer.invoke('workbench:get-mcp-config'),
  saveMcpServer: (server) => ipcRenderer.invoke('workbench:save-mcp-server', server),
  deleteMcpServer: (id) => ipcRenderer.invoke('workbench:delete-mcp-server', id),
  probeMcpServer: (id) => ipcRenderer.invoke('workbench:probe-mcp-server', id),
  callMcpTool: (id, toolName, args) => ipcRenderer.invoke('workbench:call-mcp-tool', { id, toolName, args }),
  probeWorkbenchMcp: () => ipcRenderer.invoke('workbench:probe-workbench-mcp'),

  // V1.2 Universal Dual-Gate Engine APIs
  getRepoContext: (repo) => ipcRenderer.invoke('workbench:get-repo-context', repo),
  getGateConfig: () => ipcRenderer.invoke('workbench:get-gate-config'),
  runGate: (params) => ipcRenderer.invoke('workbench:run-gate', params),
  abortGate: (runId) => ipcRenderer.invoke('workbench:abort-gate', runId),
  saveGateDecision: (recordId, disputeChoice) =>
    ipcRenderer.invoke('workbench:save-gate-decision', { recordId, disputeChoice }),
  deleteGateHistory: (recordId) => ipcRenderer.invoke('workbench:delete-gate-history', recordId),
  getAuditLog: (params) => ipcRenderer.invoke('workbench:get-audit-log', params),
  onGateProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('workbench:gate-progress', listener);
    return () => ipcRenderer.removeListener('workbench:gate-progress', listener);
  },
});
