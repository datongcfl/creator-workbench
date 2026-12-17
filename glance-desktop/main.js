const { app, BrowserWindow, Menu, WebContentsView, dialog, ipcMain, nativeTheme, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn, execFile } = require('child_process');
const { AgentEngine } = require('./agent-engine');
const { DualGateEngine } = require('./dual-gate-engine');
const { AuditLog } = require('./audit-log');

const BRIDGE_BASE = 'http://127.0.0.1:4782';
const BRIDGE_URL = `${BRIDGE_BASE}/api/summary`;
const GLANCE_DIR = path.resolve(__dirname, '..', 'glance-github');
const RENDERER_INDEX = path.join(__dirname, 'dist-renderer', 'index.html');

let currentOwner = '';
let githubHome = 'https://github.com';

const TOP_BAR_HEIGHT = 48;
const SPLITTER_WIDTH = 6;

const GITHUB_HOSTS = new Set([
  'github.com',
  'gist.github.com',
  'github.dev',
  'raw.githubusercontent.com',
  'codeload.github.com',
]);

const OAUTH_POPUP_HOSTS = new Set([
  'accounts.google.com',
  'appleid.apple.com',
]);

const spawnedChildren = [];
let mainWindow = null;
let githubView = null;
let agentEngine = null;
let dualGateEngine = null;
let auditLog = null;
let patrolTimer = null;

const VALID_THEMES = ['neutral', 'stone', 'chocolate', 'gothic', 'matcha'];
const VALID_FONTS = ['sans', 'wenkai', 'serif', 'mono'];
const VALID_SCALES = ['sm', 'md', 'lg'];
const VALID_LAYOUTS = ['card', 'compact'];
const VALID_DENSITIES = ['compact', 'default', 'comfortable'];
const VALID_SURFACES = ['card', 'flat'];
const VALID_SORTS = ['updated', 'stars', 'noted', 'name'];

const DEFAULT_UI_PREFS = {
  themeSlug: 'neutral',
  colorMode: 'dark',
  fontPreset: 'sans',
  fontScale: 'md',
  listLayout: 'card',
  density: 'default',
  surfaceStyle: 'card',
  sortBy: 'updated',
  overviewCols: 3,
};

const THEME_MENU_ITEMS = [
  { slug: 'neutral', label: '极简灰 · Neutral' },
  { slug: 'stone', label: '暖石板 · Stone' },
  { slug: 'chocolate', label: '暖可可 · Chocolate' },
  { slug: 'gothic', label: '深蓝灰 · Gothic（纯暗色）' },
  { slug: 'matcha', label: '森系抹茶 · Matcha' },
];

let prefs = {
  mode: 'split',
  splitWidth: 460,
  ...DEFAULT_UI_PREFS,
};

let isSmokeMode = false;
let githubLoading = false;
let rightHost = 'github';
const rendererConsoleErrors = [];

function getPrefsPath() {
  return path.join(app.getPath('userData'), 'workbench-prefs.json');
}

function getRepoMetaPath() {
  return path.join(app.getPath('userData'), 'repo-meta.json');
}

function loadPrefs() {
  try {
    const raw = fs.readFileSync(getPrefsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && ['overview', 'split', 'github'].includes(parsed.mode)) {
      prefs.mode = parsed.mode;
    }
    if (parsed && typeof parsed.splitWidth === 'number' && Number.isFinite(parsed.splitWidth)) {
      prefs.splitWidth = parsed.splitWidth;
    }
    if (parsed && VALID_THEMES.includes(parsed.themeSlug)) {
      prefs.themeSlug = parsed.themeSlug;
    }
    if (parsed && ['dark', 'light'].includes(parsed.colorMode)) {
      prefs.colorMode = parsed.colorMode;
    }
    if (parsed && VALID_FONTS.includes(parsed.fontPreset)) {
      prefs.fontPreset = parsed.fontPreset;
    }
    if (parsed && VALID_SCALES.includes(parsed.fontScale)) {
      prefs.fontScale = parsed.fontScale;
    }
    if (parsed && VALID_LAYOUTS.includes(parsed.listLayout)) {
      prefs.listLayout = parsed.listLayout;
    }
    if (parsed && VALID_DENSITIES.includes(parsed.density)) {
      prefs.density = parsed.density;
    }
    if (parsed && VALID_SURFACES.includes(parsed.surfaceStyle)) {
      prefs.surfaceStyle = parsed.surfaceStyle;
    }
    if (parsed && VALID_SORTS.includes(parsed.sortBy)) {
      prefs.sortBy = parsed.sortBy;
    }
    if (parsed && (parsed.overviewCols === 2 || parsed.overviewCols === 3)) {
      prefs.overviewCols = parsed.overviewCols;
    }
  } catch {
    // Use defaults
  }
}

function savePrefs() {
  if (isSmokeMode) return;
  try {
    fs.writeFileSync(getPrefsPath(), JSON.stringify(prefs, null, 2), 'utf8');
  } catch {
    // Ignore disk write issues
  }
}

function getEffectiveColorMode() {
  return prefs.themeSlug === 'gothic' ? 'dark' : prefs.colorMode;
}

function applyColorMode() {
  const effective = getEffectiveColorMode();
  nativeTheme.themeSource = effective;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(effective === 'dark' ? '#111113' : '#ffffff');
  }
  if (githubView && !githubView.webContents.isDestroyed()) {
    githubView.setBackgroundColor(effective === 'dark' ? '#0d1117' : '#ffffff');
  }
}

function loadRepoMeta() {
  try {
    const raw = fs.readFileSync(getRepoMetaPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveRepoMetaMap(map) {
  fs.writeFileSync(getRepoMetaPath(), JSON.stringify(map, null, 2), 'utf8');
}

function checkHttpOk(urlString, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.get(urlString, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureBridgeService() {
  const bridgeUp = await checkHttpOk(BRIDGE_URL);
  if (!bridgeUp) {
    const bridgeScript = path.join(GLANCE_DIR, 'github-bridge.mjs');
    const child = spawn(process.execPath.endsWith('node.exe') ? process.execPath : 'node', [bridgeScript], {
      cwd: GLANCE_DIR,
      windowsHide: true,
      stdio: 'ignore',
      detached: false,
    });
    spawnedChildren.push(child);
  }

  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (await checkHttpOk(BRIDGE_URL)) {
      try {
        const res = await fetch(`${BRIDGE_BASE}/api/whoami`);
        if (res.ok) {
          const info = await res.json();
          if (info?.owner) {
            currentOwner = info.owner;
            githubHome = info.profileUrl || `https://github.com/${info.owner}`;
          }
        }
      } catch {
        // Fallback to github.com
      }
      return;
    }
    await sleep(250);
  }
}

function isGitHubUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    return GITHUB_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isOAuthPopupUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (OAUTH_POPUP_HOSTS.has(host)) return true;
    if (host === 'github.com' && u.pathname.startsWith('/login/oauth')) return true;
    return false;
  } catch {
    return false;
  }
}

function clampSplitWidth(requested, contentWidth) {
  const maxW = Math.max(380, Math.min(680, Math.floor(contentWidth * 0.52)));
  return Math.max(380, Math.min(maxW, Math.round(requested)));
}

function layoutViews() {
  if (!mainWindow || mainWindow.isDestroyed() || !githubView) return;
  const [w, h] = mainWindow.getContentSize();
  const bodyH = Math.max(0, h - TOP_BAR_HEIGHT);

  if (prefs.mode === 'overview') {
    githubView.setVisible(false);
  } else if (prefs.mode === 'github') {
    rightHost = 'github';
    githubView.setVisible(true);
    githubView.setBounds({ x: 0, y: TOP_BAR_HEIGHT, width: w, height: bodyH });
  } else if (rightHost === 'panel') {
    githubView.setVisible(false);
  } else {
    const sw = clampSplitWidth(prefs.splitWidth, w);
    prefs.splitWidth = sw;
    githubView.setVisible(true);
    const rightX = sw + SPLITTER_WIDTH;
    githubView.setBounds({
      x: rightX,
      y: TOP_BAR_HEIGHT,
      width: Math.max(0, w - rightX),
      height: bodyH,
    });
  }
}

function pushState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = githubView && !githubView.webContents.isDestroyed() ? githubView.webContents : null;
  const navHist = wc ? wc.navigationHistory : null;
  mainWindow.webContents.send('workbench:state', {
    mode: prefs.mode,
    splitWidth: prefs.splitWidth,
    themeSlug: prefs.themeSlug,
    colorMode: prefs.colorMode,
    fontPreset: prefs.fontPreset,
    fontScale: prefs.fontScale,
    listLayout: prefs.listLayout,
    density: prefs.density,
    surfaceStyle: prefs.surfaceStyle,
    sortBy: prefs.sortBy,
    overviewCols: prefs.overviewCols,
    owner: currentOwner,
    githubHome,
    rightHost,
    url: wc ? wc.getURL() || githubHome : githubHome,
    title: wc ? wc.getTitle() : '',
    canGoBack: navHist ? navHist.canGoBack() : false,
    canGoForward: navHist ? navHist.canGoForward() : false,
    loading: githubLoading,
  });
}

function openInGitHub(url) {
  if (!githubView || githubView.webContents.isDestroyed()) return;
  rightHost = 'github';
  if (prefs.mode === 'overview') {
    prefs.mode = 'split';
    savePrefs();
  }
  layoutViews();
  githubView.webContents.loadURL(url);
  pushState();
}

function attachShortcuts(wc) {
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.control && !input.shift && !input.alt) {
      if (input.key === '1') {
        event.preventDefault();
        prefs.mode = 'overview';
        savePrefs();
        layoutViews();
        pushState();
      } else if (input.key === '2') {
        event.preventDefault();
        prefs.mode = 'split';
        savePrefs();
        layoutViews();
        pushState();
      } else if (input.key === '3') {
        event.preventDefault();
        prefs.mode = 'github';
        savePrefs();
        layoutViews();
        pushState();
      } else if (input.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (prefs.mode === 'github') {
          prefs.mode = 'split';
          savePrefs();
          layoutViews();
          pushState();
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.focus();
          mainWindow.webContents.send('workbench:focus-search');
        }
      } else if (input.key === ',') {
        event.preventDefault();
        if (prefs.mode === 'github') {
          prefs.mode = 'split';
          savePrefs();
          layoutViews();
          pushState();
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.focus();
          mainWindow.webContents.send('workbench:toggle-appearance');
        }
      }
    } else if (input.alt && !input.control && !input.shift) {
      if (input.key === 'ArrowLeft' && githubView && githubView.webContents.navigationHistory.canGoBack()) {
        event.preventDefault();
        githubView.webContents.navigationHistory.goBack();
      } else if (input.key === 'ArrowRight' && githubView && githubView.webContents.navigationHistory.canGoForward()) {
        event.preventDefault();
        githubView.webContents.navigationHistory.goForward();
      }
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#111113',
    autoHideMenuBar: true,
    title: 'GitHub 工作台',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.on('console-message', (_ev, level, message) => {
    if (level >= 3) rendererConsoleErrors.push(message);
  });

  mainWindow.loadFile(RENDERER_INDEX);

  githubView = new WebContentsView({
    webPreferences: {
      partition: 'persist:github',
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  githubView.setBackgroundColor('#0d1117');

  const rawUa = githubView.webContents.getUserAgent();
  const cleanUa = rawUa
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(/\sglance-github-workbench\/[^\s]+/g, '');
  githubView.webContents.setUserAgent(cleanUa);

  githubView.webContents.setWindowOpenHandler(({ url }) => {
    if (isOAuthPopupUrl(url)) {
      return { action: 'allow' };
    }
    if (isGitHubUrl(url)) {
      githubView.webContents.loadURL(url);
      return { action: 'deny' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  githubView.webContents.on('did-start-loading', () => {
    githubLoading = true;
    pushState();
  });
  githubView.webContents.on('did-stop-loading', () => {
    githubLoading = false;
    pushState();
  });
  githubView.webContents.on('did-navigate', pushState);
  githubView.webContents.on('did-navigate-in-page', pushState);
  githubView.webContents.on('page-title-updated', pushState);

  mainWindow.contentView.addChildView(githubView);

  attachShortcuts(mainWindow.webContents);
  attachShortcuts(githubView.webContents);

  mainWindow.on('resize', () => {
    layoutViews();
    pushState();
  });
  mainWindow.on('maximize', () => {
    layoutViews();
    pushState();
  });
  mainWindow.on('unmaximize', () => {
    layoutViews();
    pushState();
  });

  layoutViews();
  githubView.webContents.loadURL(githubHome);
  pushState();
}

function registerIpc() {
  ipcMain.on('workbench:set-mode', (_ev, mode) => {
    if (!['overview', 'split', 'github'].includes(mode)) return;
    prefs.mode = mode;
    if (mode === 'github') rightHost = 'github';
    savePrefs();
    layoutViews();
    pushState();
  });

  ipcMain.on('workbench:set-right-host', (_ev, host) => {
    if (!['github', 'panel'].includes(host)) return;
    if (rightHost === host) return;
    rightHost = host;
    layoutViews();
    pushState();
  });

  ipcMain.on('workbench:set-split-width', (_ev, width) => {
    if (typeof width !== 'number' || !Number.isFinite(width) || !mainWindow) return;
    const [w] = mainWindow.getContentSize();
    prefs.splitWidth = clampSplitWidth(width, w);
    savePrefs();
    layoutViews();
    pushState();
  });

  ipcMain.on('workbench:set-theme', (_ev, slug) => {
    if (!VALID_THEMES.includes(slug)) return;
    prefs.themeSlug = slug;
    savePrefs();
    applyColorMode();
    pushState();
  });

  ipcMain.on('workbench:set-color-mode', (_ev, mode) => {
    if (!['dark', 'light'].includes(mode)) return;
    prefs.colorMode = mode;
    if (mode === 'light' && prefs.themeSlug === 'gothic') {
      prefs.themeSlug = 'neutral';
    }
    savePrefs();
    applyColorMode();
    pushState();
  });

  ipcMain.on('workbench:update-prefs', (_ev, patch) => {
    if (!patch || typeof patch !== 'object') return;
    if (VALID_THEMES.includes(patch.themeSlug)) prefs.themeSlug = patch.themeSlug;
    if (['dark', 'light'].includes(patch.colorMode)) prefs.colorMode = patch.colorMode;
    if (prefs.colorMode === 'light' && prefs.themeSlug === 'gothic') {
      if (patch.colorMode === 'light') prefs.themeSlug = 'neutral';
    }
    if (VALID_FONTS.includes(patch.fontPreset)) prefs.fontPreset = patch.fontPreset;
    if (VALID_SCALES.includes(patch.fontScale)) prefs.fontScale = patch.fontScale;
    if (VALID_LAYOUTS.includes(patch.listLayout)) prefs.listLayout = patch.listLayout;
    if (VALID_DENSITIES.includes(patch.density)) prefs.density = patch.density;
    if (VALID_SURFACES.includes(patch.surfaceStyle)) prefs.surfaceStyle = patch.surfaceStyle;
    if (VALID_SORTS.includes(patch.sortBy)) prefs.sortBy = patch.sortBy;
    if (patch.overviewCols === 2 || patch.overviewCols === 3) prefs.overviewCols = patch.overviewCols;
    savePrefs();
    applyColorMode();
    pushState();
  });

  ipcMain.on('workbench:reset-ui-prefs', () => {
    Object.assign(prefs, DEFAULT_UI_PREFS);
    savePrefs();
    applyColorMode();
    pushState();
  });

  ipcMain.on('workbench:open-theme-menu', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const effective = getEffectiveColorMode();
    const template = [
      ...THEME_MENU_ITEMS.map((item) => ({
        label: item.label,
        type: 'radio',
        checked: prefs.themeSlug === item.slug,
        click: () => {
          prefs.themeSlug = item.slug;
          savePrefs();
          applyColorMode();
          pushState();
        },
      })),
      { type: 'separator' },
      {
        label: '暗色模式',
        type: 'radio',
        checked: effective === 'dark',
        click: () => {
          prefs.colorMode = 'dark';
          savePrefs();
          applyColorMode();
          pushState();
        },
      },
      {
        label: '浅色模式',
        type: 'radio',
        checked: effective === 'light',
        click: () => {
          prefs.colorMode = 'light';
          if (prefs.themeSlug === 'gothic') prefs.themeSlug = 'neutral';
          savePrefs();
          applyColorMode();
          pushState();
        },
      },
    ];
    const menu = Menu.buildFromTemplate(template);
    menu.popup({ window: mainWindow });
  });

  ipcMain.on('workbench:nav-back', () => {
    if (githubView && githubView.webContents.navigationHistory.canGoBack()) {
      githubView.webContents.navigationHistory.goBack();
    }
  });

  ipcMain.on('workbench:nav-forward', () => {
    if (githubView && githubView.webContents.navigationHistory.canGoForward()) {
      githubView.webContents.navigationHistory.goForward();
    }
  });

  ipcMain.on('workbench:nav-reload', () => {
    if (githubView && !githubView.webContents.isDestroyed()) {
      githubView.webContents.reload();
    }
  });

  ipcMain.on('workbench:open-github-url', (_ev, url) => {
    if (typeof url === 'string' && isGitHubUrl(url)) {
      openInGitHub(url);
    }
  });

  ipcMain.on('workbench:open-external', () => {
    if (githubView && !githubView.webContents.isDestroyed()) {
      const current = githubView.webContents.getURL() || githubHome;
      shell.openExternal(current);
    }
  });

  ipcMain.on('workbench:request-state', () => {
    pushState();
  });

  ipcMain.handle('workbench:get-repo-meta', () => {
    return loadRepoMeta();
  });

  ipcMain.handle('workbench:save-repo-meta', (_ev, repoKey, nextMeta) => {
    const map = loadRepoMeta();
    if (!nextMeta || (!nextMeta.note && !nextMeta.localPath && !nextMeta.status)) {
      delete map[repoKey];
    } else {
      map[repoKey] = nextMeta;
    }
    saveRepoMetaMap(map);
    return map;
  });

  ipcMain.handle('workbench:pick-folder', async (_ev, defaultPath) => {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择本地项目文件夹',
      defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : app.getPath('home'),
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('workbench:open-folder', async (_ev, folderPath) => {
    if (typeof folderPath !== 'string' || !folderPath) return 'Invalid path';
    return shell.openPath(folderPath);
  });

  ipcMain.handle('workbench:open-vscode', async (_ev, folderPath) => {
    if (typeof folderPath !== 'string' || !folderPath) return false;
    try {
      const child = spawn('cmd.exe', ['/c', 'code', folderPath], {
        windowsHide: true,
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return true;
    } catch {
      return false;
    }
  });

  // V1.1 Agent Workbench IPC Handlers
  async function bridgeJson(pathname, method = 'GET', body = undefined) {
    const res = await fetch(`${BRIDGE_BASE}${pathname}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json?.error || `Bridge HTTP ${res.status}`);
    }
    return json;
  }

  ipcMain.handle('workbench:get-inbox', () => bridgeJson('/api/inbox'));

  ipcMain.handle('workbench:get-inbox-detail', (_ev, { repo, number, kind }) => {
    const qs = new URLSearchParams({
      repo: String(repo || ''),
      number: String(number || ''),
      kind: String(kind || 'pr'),
    });
    return bridgeJson(`/api/inbox/detail?${qs.toString()}`);
  });

  ipcMain.handle('workbench:review-inbox-item', async (_ev, { repo, number, kind, forceAi }) => {
    const qs = new URLSearchParams({
      repo: String(repo || ''),
      number: String(number || ''),
      kind: String(kind || 'pr'),
    });
    const detail = await bridgeJson(`/api/inbox/detail?${qs.toString()}`);
    const review = await agentEngine.reviewInboxItem(detail, Boolean(forceAi));
    return { detail, review };
  });

  ipcMain.handle('workbench:approve-inbox-item', async (_ev, params) => {
    const isPr = params?.kind === 'pr';
    let gateRecordId = params?.gateRecordId || '';

    if (isPr) {
      const auth = dualGateEngine.checkMergeAuthorization({
        repo: params?.repo,
        number: params?.number,
        headSha: params?.expectedHeadSha,
        gateRecordId: params?.gateRecordId,
      });
      if (!auth.allowed) {
        auditLog.append({
          action: 'pr_merge',
          owner: currentOwner,
          repo: params?.repo,
          number: params?.number,
          kind: 'pr',
          headSha: params?.expectedHeadSha || '',
          gateRecordId,
          ok: false,
          blocked: true,
          error: auth.reason,
          detail: '本地闸门拦截合并',
        });
        throw new Error(auth.reason);
      }
      gateRecordId = auth.gateRecordId;
    }

    try {
      const res = await bridgeJson('/api/inbox/approve', 'POST', params);
      auditLog.append({
        action: isPr ? 'pr_merge' : 'issue_close',
        owner: res.owner || currentOwner,
        repo: params?.repo,
        number: params?.number,
        kind: params?.kind || 'issue',
        headSha: res.headSha || params?.expectedHeadSha || '',
        gateRecordId,
        ok: true,
        url: res.url || '',
        detail: params?.comment ? String(params.comment).slice(0, 160) : '',
      });
      return res;
    } catch (err) {
      auditLog.append({
        action: isPr ? 'pr_merge' : 'issue_close',
        owner: currentOwner,
        repo: params?.repo,
        number: params?.number,
        kind: params?.kind || 'issue',
        headSha: params?.expectedHeadSha || '',
        gateRecordId,
        ok: false,
        error: err?.message || '操作失败',
      });
      throw err;
    }
  });

  ipcMain.handle('workbench:reject-inbox-item', async (_ev, params) => {
    const action = params?.kind === 'pr' ? 'pr_reject' : 'issue_reject';
    try {
      const res = await bridgeJson('/api/inbox/reject', 'POST', params);
      auditLog.append({
        action,
        owner: res.owner || currentOwner,
        repo: params?.repo,
        number: params?.number,
        kind: params?.kind || 'pr',
        ok: true,
        url: res.url || '',
        detail: `${params?.closeItem ? '[已关闭] ' : ''}${String(params?.reason || '').slice(0, 160)}`,
      });
      return res;
    } catch (err) {
      auditLog.append({
        action,
        owner: currentOwner,
        repo: params?.repo,
        number: params?.number,
        kind: params?.kind || 'pr',
        ok: false,
        error: err?.message || '打回失败',
      });
      throw err;
    }
  });

  ipcMain.handle('workbench:run-patrol', async (_ev, deep) => {
    const patrolData = await bridgeJson('/api/patrol');
    return agentEngine.runDeepPatrol(patrolData, Boolean(deep));
  });

  ipcMain.handle('workbench:create-github-issue', async (_ev, params) => {
    try {
      const res = await bridgeJson('/api/issues/create', 'POST', params);
      auditLog.append({
        action: 'issue_create',
        owner: currentOwner,
        repo: params?.repo,
        kind: 'issue',
        ok: true,
        url: res.url || '',
        detail: String(params?.title || '').slice(0, 160),
      });
      return res;
    } catch (err) {
      auditLog.append({
        action: 'issue_create',
        owner: currentOwner,
        repo: params?.repo,
        kind: 'issue',
        ok: false,
        error: err?.message || '创建 Issue 失败',
        detail: String(params?.title || '').slice(0, 160),
      });
      throw err;
    }
  });

  ipcMain.handle('workbench:hunt-parts', (_ev, params) =>
    agentEngine.huntParts(params?.query || '', params?.repoContext || null),
  );

  ipcMain.handle('workbench:toggle-star-part', async (_ev, params) => {
    const action = params?.star ? 'repo_star' : 'repo_unstar';
    try {
      const res = await bridgeJson('/api/parts/star', 'POST', params);
      auditLog.append({
        action,
        repo: String(params?.fullName || ''),
        ok: true,
        detail: params?.star ? 'Star 收藏开源配件' : '取消 Star',
      });
      return res;
    } catch (err) {
      auditLog.append({
        action,
        repo: String(params?.fullName || ''),
        ok: false,
        error: err?.message || 'Star 操作失败',
      });
      throw err;
    }
  });

  ipcMain.handle('workbench:get-model-config', () => agentEngine.getPublicModelConfig());

  ipcMain.handle('workbench:save-model-provider', (_ev, provider) =>
    agentEngine.saveModelProvider(provider),
  );

  ipcMain.handle('workbench:delete-model-provider', (_ev, id) =>
    agentEngine.deleteModelProvider(id),
  );

  ipcMain.handle('workbench:set-active-model', (_ev, id) =>
    agentEngine.setActiveModel(id),
  );

  ipcMain.handle('workbench:test-model-provider', (_ev, id) =>
    agentEngine.testProvider(id),
  );

  ipcMain.handle('workbench:update-agent-settings', (_ev, patch) =>
    agentEngine.updateAgentSettings(patch),
  );

  ipcMain.handle('workbench:detect-local-clis', () => agentEngine.detectLocalClis());

  ipcMain.handle('workbench:get-mcp-config', () => agentEngine.getMcpConfig());

  ipcMain.handle('workbench:save-mcp-server', (_ev, server) =>
    agentEngine.saveMcpServer(server),
  );

  ipcMain.handle('workbench:delete-mcp-server', (_ev, id) =>
    agentEngine.deleteMcpServer(id),
  );

  ipcMain.handle('workbench:probe-mcp-server', (_ev, id) =>
    agentEngine.probeMcpServer(id),
  );

  ipcMain.handle('workbench:call-mcp-tool', (_ev, { id, toolName, args }) =>
    agentEngine.callMcpTool(id, toolName, args),
  );

  ipcMain.handle('workbench:probe-workbench-mcp', () => agentEngine.probeWorkbenchMcp());

  // V1.2 Universal Dual-Gate Engine IPC Handlers
  ipcMain.handle('workbench:get-repo-context', (_ev, repo) => {
    const qs = new URLSearchParams({ repo: String(repo || '') });
    return bridgeJson(`/api/repo/context?${qs.toString()}`);
  });

  ipcMain.handle('workbench:get-gate-config', () => dualGateEngine.getConfig());

  ipcMain.handle('workbench:run-gate', (_ev, params) =>
    dualGateEngine.runGate(params, (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('workbench:gate-progress', progress);
      }
    }),
  );

  ipcMain.handle('workbench:abort-gate', (_ev, runId) => dualGateEngine.abortRun(runId));

  ipcMain.handle('workbench:save-gate-decision', (_ev, { recordId, disputeChoice }) =>
    dualGateEngine.saveDecision(recordId, disputeChoice),
  );

  ipcMain.handle('workbench:delete-gate-history', (_ev, recordId) =>
    dualGateEngine.deleteHistory(recordId),
  );

  ipcMain.handle('workbench:get-audit-log', (_ev, { limit, repo } = {}) =>
    auditLog.read(limit, repo),
  );
}

function waitForFinishLoad(wc, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    if (!wc.isLoading()) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for did-finish-load'));
    }, timeoutMs);
    function onDone() {
      cleanup();
      resolve();
    }
    function cleanup() {
      clearTimeout(timer);
      wc.removeListener('did-finish-load', onDone);
    }
    wc.on('did-finish-load', onDone);
  });
}

function waitForStopLoading(wc, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for did-stop-loading'));
    }, timeoutMs);
    function onDone() {
      if (!wc.isLoading()) {
        cleanup();
        resolve();
      }
    }
    function cleanup() {
      clearTimeout(timer);
      wc.removeListener('did-stop-loading', onDone);
    }
    wc.on('did-stop-loading', onDone);
  });
}

function captureDesktopRegion(bounds, outPath) {
  return new Promise((resolve, reject) => {
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms,System.Drawing',
      `$b = New-Object System.Drawing.Bitmap(${bounds.width}, ${bounds.height})`,
      '$g = [System.Drawing.Graphics]::FromImage($b)',
      `$g.CopyFromScreen(${bounds.x}, ${bounds.y}, 0, 0, $b.Size)`,
      `$b.Save('${outPath.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
      '$g.Dispose()',
      '$b.Dispose()',
    ].join('; ');
    execFile('powershell.exe', ['-NoProfile', '-Command', psScript], (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

async function runSmokeTest(shotDirArg) {
  const shotDir = shotDirArg || path.resolve(__dirname, '..', 'verify-shots');
  fs.mkdirSync(shotDir, { recursive: true });

  prefs.mode = 'split';
  prefs.splitWidth = 460;
  Object.assign(prefs, DEFAULT_UI_PREFS);
  applyColorMode();
  layoutViews();
  pushState();

  await Promise.all([
    waitForFinishLoad(mainWindow.webContents),
    waitForFinishLoad(githubView.webContents),
  ]);

  // Wait until Astryx repo cards render from bridge API
  for (let i = 0; i < 40; i++) {
    const count = await mainWindow.webContents.executeJavaScript(
      `document.querySelectorAll('.wb-repo-card').length`,
    );
    if (count > 0) break;
    await sleep(250);
  }
  await sleep(1500);

  mainWindow.show();
  mainWindow.focus();
  await sleep(300);

  const bounds = mainWindow.getBounds();
  prefs.colorMode = 'light';
  applyColorMode();
  pushState();
  await sleep(600);
  await captureDesktopRegion(bounds, path.join(shotDir, '00-repos-split-light.png'));
  prefs.colorMode = 'dark';
  applyColorMode();
  pushState();
  await sleep(300);

  const initialStats = await mainWindow.webContents.executeJavaScript(`
    (() => ({
      repoCount: document.querySelectorAll('.wb-repo-card, .wb-compact-row, .wb-flat-item').length,
      kpis: Array.from(document.querySelectorAll('.wb-kpi-num')).map(el => el.textContent),
    }))();
  `);

  // Universal Smoke Test: verify CLI detection, two-way MCP self-probe, and dynamic inbox
  // 1. Open "接入" tab -> "本机 CLI" sub-tab
  await mainWindow.webContents.executeJavaScript(`
    (() => {
      const segs = Array.from(document.querySelectorAll('.wb-section-nav [role="radio"], .wb-section-nav button'));
      const tab = segs.find(el => el.textContent && el.textContent.includes('接入'));
      if (tab) tab.click();
    })();
  `);
  await sleep(500);
  await mainWindow.webContents.executeJavaScript(`
    (() => {
      const segs = Array.from(document.querySelectorAll('.wb-models-pane [role="radio"], .wb-models-pane button'));
      const tab = segs.find(el => el.textContent && el.textContent.includes('本机 CLI'));
      if (tab) tab.click();
    })();
  `);
  await sleep(1200);
  const detectedClis = await mainWindow.webContents.executeJavaScript(
    `document.querySelectorAll('.wb-cli-candidate').length`,
  );
  await captureDesktopRegion(bounds, path.join(shotDir, '01-cli-detected.png'));

  // 2. Switch to "MCP 连接" sub-tab and run self-probe against workbench-mcp.mjs
  await mainWindow.webContents.executeJavaScript(`
    (() => {
      const segs = Array.from(document.querySelectorAll('.wb-models-pane [role="radio"], .wb-models-pane button'));
      const tab = segs.find(el => el.textContent && el.textContent.includes('MCP'));
      if (tab) tab.click();
    })();
  `);
  await sleep(600);
  await mainWindow.webContents.executeJavaScript(`
    (() => {
      const btn = Array.from(document.querySelectorAll('.wb-models-pane button')).find(b => b.textContent && b.textContent.includes('自测 MCP'));
      if (btn) btn.click();
    })();
  `);
  await sleep(1600);
  const mcpToolsCount = await mainWindow.webContents.executeJavaScript(
    `document.querySelectorAll('.wb-mcp-tool-badge').length`,
  );
  await captureDesktopRegion(bounds, path.join(shotDir, '02-mcp-panel.png'));

  // 3. Switch to "审片" tab and verify universal dynamic inbox
  await mainWindow.webContents.executeJavaScript(`
    (() => {
      const segs = Array.from(document.querySelectorAll('.wb-section-nav [role="radio"], .wb-section-nav button'));
      const tab = segs.find(el => el.textContent && el.textContent.includes('审片'));
      if (tab) tab.click();
    })();
  `);
  await sleep(800);
  await mainWindow.webContents.executeJavaScript(`
    (() => {
      const firstItem = document.querySelector('.wb-inbox-item');
      if (firstItem) firstItem.click();
    })();
  `);
  await sleep(1800);
  const inboxStats = await mainWindow.webContents.executeJavaScript(`
    (() => ({
      inboxCount: document.querySelectorAll('.wb-inbox-item').length,
      reviewCardVisible: Boolean(document.querySelector('.wb-review-card')),
    }))();
  `);
  await captureDesktopRegion(bounds, path.join(shotDir, '03-inbox-universal.png'));

  // 4. Switch to "把关" tab in split mode -> toggle post-gate -> capture
  await mainWindow.webContents.executeJavaScript(`
    (() => {
      const segs = Array.from(document.querySelectorAll('.wb-section-nav [role="radio"], .wb-section-nav button'));
      const tab = segs.find(el => el.textContent && el.textContent.includes('把关'));
      if (tab) tab.click();
    })();
  `);
  await sleep(900);
  const gatePaneRendered = await mainWindow.webContents.executeJavaScript(
    `Boolean(document.querySelector('.wb-gate-pane')) && Boolean(document.querySelector('.wb-gate-overview-grid'))`,
  );
  const navClippedTabs = await mainWindow.webContents.executeJavaScript(`
    Array.from(document.querySelectorAll('.wb-section-nav [role="radio"]'))
      .filter(el => el.scrollWidth > el.clientWidth + 2)
      .map(el => el.textContent)
  `);
  await captureDesktopRegion(bounds, path.join(shotDir, '04-gate-split.png'));

  // 4b. Verify Light mode parity on "把关" tab
  prefs.colorMode = 'light';
  applyColorMode();
  pushState();
  await sleep(700);
  await captureDesktopRegion(bounds, path.join(shotDir, '04-gate-split-light.png'));
  prefs.colorMode = 'dark';
  applyColorMode();
  pushState();
  await sleep(400);

  // 5. Switch to overview mode while on "把关" tab -> verify wide 2-column layout -> capture
  prefs.mode = 'overview';
  layoutViews();
  pushState();
  await sleep(700);
  const gateOverviewRendered = await mainWindow.webContents.executeJavaScript(
    `Boolean(document.querySelector('.wb-gate-overview-grid'))`,
  );
  await captureDesktopRegion(bounds, path.join(shotDir, '05-gate-overview.png'));

  const report = {
    owner: currentOwner,
    astryxRendered: initialStats.repoCount > 0,
    repoCount: initialStats.repoCount,
    detectedClis,
    mcpToolsCount,
    inboxCount: inboxStats.inboxCount,
    reviewCardVisible: inboxStats.reviewCardVisible,
    gatePaneRendered,
    gateOverviewRendered,
    navClippedTabs,
    githubLoaded: githubView.webContents.getURL().startsWith('https://github.com/'),
    rendererConsoleErrors: rendererConsoleErrors.length,
    errors: rendererConsoleErrors,
  };

  console.log(JSON.stringify(report, null, 2));
  if (
    !report.owner ||
    !report.astryxRendered ||
    !report.githubLoaded ||
    report.detectedClis === 0 ||
    report.mcpToolsCount !== 8 ||
    !report.gatePaneRendered ||
    !report.gateOverviewRendered ||
    report.navClippedTabs.length > 0 ||
    report.rendererConsoleErrors > 0
  ) {
    process.exitCode = 1;
  }
}

function startAutoPatrolScheduler() {
  if (patrolTimer) clearInterval(patrolTimer);
  patrolTimer = setInterval(async () => {
    try {
      if (!agentEngine) return;
      const cfg = agentEngine.readModelsConfig();
      if (!cfg.autoPatrolHours || cfg.autoPatrolHours <= 0) return;
      const usage = agentEngine.readUsage();
      const elapsedMs = usage.lastPatrolAt ? Date.now() - new Date(usage.lastPatrolAt).getTime() : Infinity;
      if (elapsedMs >= cfg.autoPatrolHours * 3600 * 1000) {
        await fetch(`${BRIDGE_BASE}/api/patrol`);
        agentEngine.recordPatrolTime();
      }
    } catch {
      // Ignore background patrol errors
    }
  }, 30 * 60 * 1000);
}

app.whenReady().then(async () => {
  isSmokeMode = process.argv.includes('--smoke-test');
  agentEngine = new AgentEngine(app.getPath('userData'), BRIDGE_BASE);
  dualGateEngine = new DualGateEngine(app.getPath('userData'), agentEngine, BRIDGE_BASE);
  auditLog = new AuditLog(app.getPath('userData'));
  loadPrefs();
  nativeTheme.themeSource = getEffectiveColorMode();
  registerIpc();
  await ensureBridgeService();
  createWindow();
  applyColorMode();
  if (!isSmokeMode) {
    startAutoPatrolScheduler();
  }

  if (isSmokeMode) {
    const shotArg = process.argv.find((a) => a.startsWith('--shot-dir='));
    const shotDir = shotArg ? shotArg.slice('--shot-dir='.length) : undefined;
    try {
      await runSmokeTest(shotDir);
    } catch (err) {
      console.error('SMOKE_TEST_FAILED:', err);
      process.exitCode = 1;
    } finally {
      app.quit();
    }
  }
});

app.on('before-quit', () => {
  try {
    dualGateEngine?.abortRun();
  } catch {
    // Ignore abort cleanup errors
  }
  for (const child of spawnedChildren) {
    try {
      if (!child.killed) child.kill();
    } catch {
      // Ignore cleanup errors
    }
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
