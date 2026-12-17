const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workbenchAPI', {
  setMode: (mode) => ipcRenderer.send('workbench:set-mode', mode),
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
  saveRepoMeta: (repoKey, meta) => ipcRenderer.invoke('workbench:save-repo-meta', repoKey, meta),
  pickFolder: (defaultPath) => ipcRenderer.invoke('workbench:pick-folder', defaultPath),
  openFolder: (folderPath) => ipcRenderer.invoke('workbench:open-folder', folderPath),
  openInVSCode: (folderPath) => ipcRenderer.invoke('workbench:open-vscode', folderPath),
});
