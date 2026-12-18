const { app, BrowserWindow, Menu, WebContentsView, dialog, ipcMain, nativeTheme, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { AgentEngine } = require('./agent-engine');
const { DualGateEngine } = require('./dual-gate-engine');
const { AuditLog } = require('./audit-log');
const { WriteGateway } = require('./write-guard');
const beta = require('./beta-policy');
const { canonicalId, pickFolderForAccount } = require('./account-session');
const { readAccountRepoMeta, saveAccountRepoMeta, commitLegacyRepoMeta } = require('./account-repo-meta');
const { readLegacyRepoMeta, previewLegacyRepoMeta, planLegacyRepoMeta, requireTrustedPersonalRepos } = require('./legacy-repo-meta-recovery');
const { withUserPrefs } = require('./local-preferences');
const { decodeBridgeResponse, loadDashboardData, validateBridgePayload } = require('./dashboard-data');
const { BRIDGE_BASE, isAccountStoppedMessage, waitForBridgeReady } = require('./bridge-startup');
const { firstRunNotice } = require('./first-run-status');
const { isTrustedRenderer } = require('./ipc-session');
const { isBetaInvokeAllowed, betaSchedulePatch } = require('./beta-ipc');
const { launchVSCode } = require('./local-launch');
const { readBetaSettings, saveBetaSettings } = require('./beta-settings');

const BRIDGE_SESSION_TOKEN = crypto.randomBytes(24).toString('hex');
const GLANCE_DIR = path.resolve(__dirname, '..', 'glance-github');
const RENDERER_INDEX = path.join(__dirname, 'dist-renderer', 'index.html');

let currentOwner = '';
let accountStopped = false;
let repoMetaReadyAccountId = null;
let legacyRecoveryPreview = null;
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
let writeGateway = null;
let patrolTimer = null;
let backgroundError = null;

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

let prefsReadError = null;
let quitting = false;
let prefs = {
  mode: 'split',
  splitWidth: 460,
  ...DEFAULT_UI_PREFS,
};

const betaSmokeRequested = process.argv.includes('--beta-smoke');
const suppliedSmokeDir = betaSmokeRequested ? process.env.WORKBENCH_BETA_SMOKE_DIR : undefined;
const betaSmokeDir = suppliedSmokeDir && path.isAbsolute(suppliedSmokeDir) &&
  path.basename(suppliedSmokeDir).startsWith('workbench-beta-smoke-') && fs.existsSync(path.join(suppliedSmokeDir, 'fixture-state'))
  ? suppliedSmokeDir : null;
if (betaSmokeDir) {
  app.setPath('userData', betaSmokeDir);
  app.setPath('sessionData', betaSmokeDir);
}
let isSmokeMode = false;
let githubLoading = false;
let rightHost = 'github';
const rendererConsoleErrors = [];

function getPrefsPath() {
  return path.join(app.getPath('userData'), 'workbench-prefs.json');
}


function loadPrefs() {
  try {
    const parsed = withUserPrefs(getPrefsPath());
    prefsReadError = null;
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
  } catch (err) {
    prefsReadError = err.message;
  }
}

function savePrefs() {
  if (isSmokeMode) return;
  try {
    withUserPrefs(getPrefsPath(), prefs);
    prefsReadError = null;
  } catch (err) {
    prefsReadError = err.message;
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureBridgeService() {
  // Never send a session token to an unknown process on the fixed port.
  const bridgeScript = path.join(GLANCE_DIR, 'github-bridge.mjs');
  if (!fs.existsSync(bridgeScript) || !fs.existsSync(RENDERER_INDEX)) {
    throw new Error('工作台文件不完整。请重新解压完整的 Beta 包；从源码运行时请先按 README 安装依赖并构建前端。');
  }
  const child = spawn(process.execPath.endsWith('node.exe') ? process.execPath : 'node', [bridgeScript, ...(betaSmokeDir ? ['--beta-smoke'] : [])], {
    cwd: GLANCE_DIR,
    env: { ...process.env, WORKBENCH_USER_DATA: app.getPath('userData'), WORKBENCH_SESSION_TOKEN: BRIDGE_SESSION_TOKEN },
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  spawnedChildren.push(child);
  child.on('error', () => {}); // Startup listener reports errors; absorb late errors during cleanup.
  let bridgeReady = false;
  let stopQueued = false;
  child.on('message', (message) => {
    if (!isAccountStoppedMessage(message, BRIDGE_SESSION_TOKEN)) return;
    if (bridgeReady) stopForAccountChange();
    else stopQueued = true;
  });
  await waitForBridgeReady(child, BRIDGE_SESSION_TOKEN);
  bridgeReady = true;
  if (stopQueued) stopForAccountChange();
  child.once('exit', () => {
    if (!quitting) {
      if (betaSmokeDir) { console.error('BETA_SMOKE_FAILED: synthetic bridge exited'); app.exit(1); }
      else {
        dialog.showErrorBox('只读 Beta 桥接服务已退出', '为避免连接未知服务，工作台将退出。请重启工作台。');
        app.quit();
      }
    }
  });
}

function updateBridgeOwner(owner) {
  if (accountStopped) return;
  if (typeof owner === 'string' && /^[A-Za-z0-9-]+$/.test(owner) && currentOwner !== owner) {
    currentOwner = owner;
    githubHome = `https://github.com/${owner}`;
    pushState();
  }
}

function stopForAccountChange() {
  if (accountStopped) return;
  accountStopped = true;
  repoMetaReadyAccountId = null;
  legacyRecoveryPreview = null;
  currentOwner = '';
  githubHome = 'https://github.com';
  if (patrolTimer) clearInterval(patrolTimer);
  pushState();
}
function stoppedReply() {
  return { ok: false, status: 409, json: { code: 'GH_ACCOUNT_CHANGED' } };
}
async function bridgeJsonRaw(pathname, method = 'GET', body = undefined, { signal = AbortSignal.timeout(12000) } = {}) {
  if (accountStopped) return stoppedReply();
  const headers = { 'X-Workbench-Session-Token': BRIDGE_SESSION_TOKEN };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BRIDGE_BASE}${pathname}`, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
    signal, redirect: 'error',
  });
  const decoded = await decodeBridgeResponse(res, signal);
  if (decoded.json?.code === 'GH_ACCOUNT_CHANGED') stopForAccountChange();
  return accountStopped ? stoppedReply() : decoded;
}
async function bridgeJson(pathname, method = 'GET', body = undefined) {
  const { ok, status, json } = await bridgeJsonRaw(pathname, method, body);
  if (!ok) throw new Error(status === 403 ? '该操作在当前只读会话中不可用' : firstRunNotice(json?.code).title);
  return json;
}
async function checkedAccountId() {
  const session = await bridgeJson('/api/whoami');
  const id = canonicalId(session?.accountId);
  if (accountStopped || !id) throw new Error('GitHub CLI 账号未能核验，暂不可访问仓库备注与本地路径');
  updateBridgeOwner(session.owner);
  return id;
}

async function readLegacyRecoveryInputs() {
  const scope = await bridgeJson('/api/recovery-owned-repos');
  const accountId = canonicalId(scope?.accountId);
  if (accountStopped || !accountId || typeof scope?.owner !== 'string' || !/^[A-Za-z0-9-]+$/.test(scope.owner) ||
      scope.truncated !== false || !Array.isArray(scope.items)) {
    throw new Error('无法确认完整的个人仓库列表，未读取或恢复旧备注。请稍后重试预览。');
  }
  requireTrustedPersonalRepos(scope.items);
  const dir = app.getPath('userData');
  return { dir, accountId, owner: scope.owner, repos: scope.items, legacy: readLegacyRepoMeta(dir),
    current: readAccountRepoMeta(dir, accountId) };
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
    backgroundError,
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
    accountNotice: accountStopped ? firstRunNotice('GH_ACCOUNT_CHANGED') : null,
    prefsReadError,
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

  if (betaSmokeDir) mainWindow.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
  mainWindow.loadFile(RENDERER_INDEX);

  githubView = new WebContentsView({
    webPreferences: {
      partition: 'persist:github',
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (betaSmokeDir) githubView.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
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

  mainWindow.on('focus', () => {
    if (!betaSmokeDir && currentOwner && !accountStopped) void checkedAccountId().catch(() => {});
  });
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
  githubView.webContents.loadURL(betaSmokeDir ? 'about:blank' : githubHome);
  pushState();
}

function registerIpc() {
  const trusted = (event) => isTrustedRenderer(event, mainWindow, RENDERER_INDEX);
  const on = (channel, callback) => ipcMain.on(channel, (event, ...args) => {
    if (trusted(event)) callback(event, ...args);
  });
  const handle = (channel, callback) => ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('仅可信桌面会话可访问本地工作台');
    if (!isBetaInvokeAllowed(channel)) throw new Error('只读 Beta 首发未启用模型、CLI 或 MCP');
    return callback(event, ...args);
  });
  on('workbench:set-mode', (_ev, mode) => {
    if (!['overview', 'split', 'github'].includes(mode)) return;
    prefs.mode = mode;
    if (mode === 'github') rightHost = 'github';
    savePrefs();
    layoutViews();
    pushState();
  });

  on('workbench:set-right-host', (_ev, host) => {
    if (!['github', 'panel'].includes(host)) return;
    if (rightHost === host) return;
    rightHost = host;
    layoutViews();
    pushState();
  });

  on('workbench:set-split-width', (_ev, width) => {
    if (typeof width !== 'number' || !Number.isFinite(width) || !mainWindow) return;
    const [w] = mainWindow.getContentSize();
    prefs.splitWidth = clampSplitWidth(width, w);
    savePrefs();
    layoutViews();
    pushState();
  });

  on('workbench:set-theme', (_ev, slug) => {
    if (!VALID_THEMES.includes(slug)) return;
    prefs.themeSlug = slug;
    savePrefs();
    applyColorMode();
    pushState();
  });

  on('workbench:set-color-mode', (_ev, mode) => {
    if (!['dark', 'light'].includes(mode)) return;
    prefs.colorMode = mode;
    if (mode === 'light' && prefs.themeSlug === 'gothic') {
      prefs.themeSlug = 'neutral';
    }
    savePrefs();
    applyColorMode();
    pushState();
  });

  on('workbench:update-prefs', (_ev, patch) => {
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

  on('workbench:reset-ui-prefs', () => {
    Object.assign(prefs, DEFAULT_UI_PREFS);
    savePrefs();
    applyColorMode();
    pushState();
  });

  on('workbench:open-theme-menu', () => {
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

  on('workbench:nav-back', () => {
    if (githubView && githubView.webContents.navigationHistory.canGoBack()) {
      githubView.webContents.navigationHistory.goBack();
    }
  });

  on('workbench:nav-forward', () => {
    if (githubView && githubView.webContents.navigationHistory.canGoForward()) {
      githubView.webContents.navigationHistory.goForward();
    }
  });

  on('workbench:nav-reload', () => {
    if (githubView && !githubView.webContents.isDestroyed()) {
      githubView.webContents.reload();
    }
  });

  on('workbench:open-github-url', (_ev, url) => {
    if (typeof url === 'string' && isGitHubUrl(url)) {
      openInGitHub(url);
    }
  });

  on('workbench:open-external', () => {
    if (githubView && !githubView.webContents.isDestroyed()) {
      const current = githubView.webContents.getURL() || githubHome;
      shell.openExternal(current);
    }
  });

  on('workbench:request-state', () => {
    pushState();
  });

  handle('workbench:get-repo-meta', async () => {
    repoMetaReadyAccountId = null;
    const accountId = await checkedAccountId();
    const map = readAccountRepoMeta(app.getPath('userData'), accountId);
    repoMetaReadyAccountId = accountId;
    return map;
  });
  handle('workbench:save-repo-meta', async (_ev, repoKey, patch) => {
    const accountId = await checkedAccountId();
    if (repoMetaReadyAccountId !== accountId) throw new Error('仓库备注尚未成功加载，暂不能保存');
    try { return saveAccountRepoMeta(app.getPath('userData'), accountId, repoKey, patch); }
    catch (err) {
      if (err.code === 'CONFIG_READ_FAILED') repoMetaReadyAccountId = null;
      throw err;
    }
  });

  handle('workbench:preview-legacy-repo-meta', async () => {
    legacyRecoveryPreview = null;
    const inputs = await readLegacyRecoveryInputs();
    const preview = previewLegacyRepoMeta(inputs);
    legacyRecoveryPreview = { revision: preview.revision, accountId: inputs.accountId };
    return { ...preview, owner: inputs.owner };
  });
  handle('workbench:confirm-legacy-repo-meta', async (_ev, revision, claim) => {
    const preview = legacyRecoveryPreview;
    legacyRecoveryPreview = null;
    if (!preview || revision !== preview.revision) throw new Error('请重新查看预览后确认');
    const inputs = await readLegacyRecoveryInputs();
    if (accountStopped || preview.accountId !== inputs.accountId) throw new Error('CLI 账号无法确认，未恢复旧备注');
    const rows = planLegacyRepoMeta({ ...inputs, revision, claims: [claim] });
    const map = commitLegacyRepoMeta(inputs.dir, inputs.accountId, rows);
    repoMetaReadyAccountId = inputs.accountId;
    return map;
  });
  handle('workbench:show-local-data-folder', () => shell.openPath(app.getPath('userData')));

  handle('workbench:pick-folder', (_ev, defaultPath) => pickFolderForAccount(checkedAccountId, () => {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    return dialog.showOpenDialog(mainWindow, {
      title: '选择本地项目文件夹',
      defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : app.getPath('home'),
      properties: ['openDirectory'],
    });
  }));

  handle('workbench:open-folder', async (_ev, folderPath) => {
    await checkedAccountId();
    if (typeof folderPath !== 'string' || !folderPath) return 'Invalid path';
    return shell.openPath(folderPath);
  });

  handle('workbench:open-vscode', async (_ev, folderPath) => {
    await checkedAccountId();
    if (typeof folderPath !== 'string' || !folderPath) return false;
    return launchVSCode(folderPath);
  });

  handle('workbench:load-dashboard-data', async (event, forceRefresh, requestId) => {
    const data = await loadDashboardData(bridgeJsonRaw, Boolean(forceRefresh), {
      publicDiagnostics: true,
      onSource: (source, payload) => {
        if (!accountStopped && source === 'repos' && Number.isSafeInteger(requestId) && trusted(event)) {
          event.sender.send('workbench:dashboard-repos', { requestId, data: payload });
        }
      },
    });
    if (!accountStopped && data.summary) updateBridgeOwner(data.summary.owner);
    return accountStopped ? { ...data, state: 'failed', dataError: firstRunNotice('GH_ACCOUNT_CHANGED').title,
      connectionNotice: firstRunNotice('GH_ACCOUNT_CHANGED'), summary: null, repos: null, stars: null, activity: null, inbox: null } : data;
  });
  handle('workbench:get-inbox', async () => validateBridgePayload('inbox', await bridgeJson('/api/inbox')));

  handle('workbench:get-inbox-detail', (_ev, { repo, number, kind }) => {
    const qs = new URLSearchParams({
      repo: String(repo || ''),
      number: String(number || ''),
      kind: String(kind || 'pr'),
    });
    return bridgeJson(`/api/inbox/detail?${qs.toString()}`);
  });

  handle('workbench:review-inbox-item', async (_ev, { repo, number, kind, forceAi }) => {
    const qs = new URLSearchParams({
      repo: String(repo || ''),
      number: String(number || ''),
      kind: String(kind || 'pr'),
    });
    const detail = await bridgeJson(`/api/inbox/detail?${qs.toString()}`);
    const review = await agentEngine.reviewInboxItem(detail, Boolean(forceAi));
    return { detail, review };
  });

  const getWriteGateway = async () => {
    const id = await checkedAccountId();
    if (!writeGateway) {
      writeGateway = new WriteGateway({
        dualGateEngine,
        auditLog: new AuditLog(path.join(app.getPath('userData'), 'audit-accounts', id)),
        getOwner: () => currentOwner,
        allowWrites: beta.allowGitHubWrites,
      });
    }
    return writeGateway;
  };

  async function executeMainBridgeWrite(request, pathname, buildPayload) {
    const gw = await getWriteGateway();
    const auth = gw.authorize(request);
    if (!auth.allowed) {
      const auditError = gw.safeAppendAudit({
        action: request.action,
        owner: currentOwner,
        repo: String(request.repo || request.fullName || ''),
        number: request.number ?? null,
        kind: request.kind || null,
        headSha: String(request.expectedHeadSha || ''),
        gateRecordId: String(request.gateRecordId || ''),
        ok: false,
        blocked: true,
        error: auth.reason,
        detail: request.detail || '主进程写入网关拦截',
      });
      throw new Error(auth.reason + (auditError ? '；本地日志未能记录：' + auditError : ''));
    }

    const gateRecordId = String(auth.gateRecordId || request.gateRecordId || '');
    const payload = buildPayload(auth);
    let raw;
    try {
      raw = await bridgeJsonRaw(pathname, 'POST', payload);
    } catch (err) {
      gw.safeAppendAudit({
        action: request.action,
        owner: currentOwner,
        repo: String(request.repo || request.fullName || ''),
        number: request.number ?? null,
        kind: request.kind || null,
        headSha: String(request.expectedHeadSha || ''),
        gateRecordId,
        ok: false,
        blocked: false,
        error: err?.message || '本地桥连接失败',
        detail: request.detail || '',
      });
      throw err;
    }

    if (!raw.ok) {
      const msg = raw.json?.error || `Bridge HTTP ${raw.status}`;
      if (!raw.json?.auditedByBridge) {
        gw.safeAppendAudit({
          action: request.action,
          owner: currentOwner,
          repo: String(request.repo || request.fullName || ''),
          number: request.number ?? null,
          kind: request.kind || null,
          headSha: String(request.expectedHeadSha || ''),
          gateRecordId,
          ok: false,
          blocked: raw.status === 403,
          error: msg,
          detail: request.detail || '',
        });
      }
      throw new Error(msg);
    }

    if (!raw.json?.auditedByBridge) {
      const auditErr = gw.safeAppendAudit({
        action: request.action,
        owner: raw.json?.owner || currentOwner,
        repo: String(request.repo || request.fullName || ''),
        number: request.number ?? null,
        kind: request.kind || null,
        headSha: raw.json?.headSha || String(request.expectedHeadSha || ''),
        gateRecordId,
        ok: true,
        blocked: false,
        url: raw.json?.url || '',
        detail: raw.json?.auditDetail || request.detail || '',
      });
      return {
        ...raw.json,
        auditRecorded: !auditErr,
        ...(auditErr
          ? { auditWarning: `远端写入已成功，但本地审计日志写入失败（请勿重复点击）：${auditErr}` }
          : {}),
      };
    }

    return raw.json;
  }

  handle('workbench:approve-inbox-item', (_ev, params) => {
    const isPr = params?.kind === 'pr';
    return executeMainBridgeWrite(
      {
        action: isPr ? 'pr_merge' : 'issue_close',
        repo: params?.repo,
        number: params?.number,
        kind: params?.kind || 'issue',
        expectedHeadSha: params?.expectedHeadSha,
        gateRecordId: params?.gateRecordId,
        detail: params?.comment ? String(params.comment).slice(0, 160) : '',
      },
      '/api/inbox/approve',
      (auth) => ({
        ...params,
        ...(isPr
          ? {
              expectedHeadSha: auth.headSha || params?.expectedHeadSha,
              gateRecordId: auth.gateRecordId || params?.gateRecordId,
            }
          : {}),
      }),
    );
  });

  handle('workbench:reject-inbox-item', (_ev, params) => {
    const isPr = params?.kind === 'pr';
    return executeMainBridgeWrite(
      {
        action: isPr ? 'pr_reject' : 'issue_reject',
        repo: params?.repo,
        number: params?.number,
        kind: params?.kind || 'pr',
        detail: `${params?.closeItem ? '[已关闭] ' : ''}${String(params?.reason || '').slice(0, 160)}`,
      },
      '/api/inbox/reject',
      () => params,
    );
  });

  handle('workbench:run-patrol', async (_ev, deep) => {
    const patrolData = validateBridgePayload('patrol', await bridgeJson('/api/patrol'));
    return agentEngine.runDeepPatrol(patrolData, Boolean(deep));
  });

  handle('workbench:create-github-issue', (_ev, params) =>
    executeMainBridgeWrite(
      {
        action: 'issue_create',
        repo: params?.repo,
        kind: 'issue',
        title: params?.title,
        detail: String(params?.title || '').slice(0, 160),
      },
      '/api/issues/create',
      () => params,
    ),
  );

  handle('workbench:hunt-parts', async (_ev, params) => {
    if (accountStopped) throw new Error(firstRunNotice('GH_ACCOUNT_CHANGED').title);
    try {
      const result = await agentEngine.huntParts(params?.query || '', params?.repoContext || null);
      if (accountStopped) throw new Error(firstRunNotice('GH_ACCOUNT_CHANGED').title);
      return result;
    } catch (err) {
      if (err?.code === 'GH_ACCOUNT_CHANGED') stopForAccountChange();
      throw err;
    }
  });

  handle('workbench:toggle-star-part', (_ev, params) => {
    const action = params?.star ? 'repo_star' : 'repo_unstar';
    return executeMainBridgeWrite(
      {
        action,
        fullName: params?.fullName,
        repo: String(params?.fullName || ''),
        detail: params?.star ? 'Star 收藏开源配件' : '取消 Star',
      },
      '/api/parts/star',
      () => params,
    );
  });

  const currentBetaConfig = () => {
    const config = agentEngine.getPublicModelConfig();
    return { ...config, ...readBetaSettings(app.getPath('userData'), config.autoPatrolHours), providers: [], activeId: null };
  };
  handle('workbench:get-model-config', currentBetaConfig);

  handle('workbench:save-model-provider', (_ev, provider) =>
    agentEngine.saveModelProvider(provider),
  );

  handle('workbench:delete-model-provider', (_ev, id) =>
    agentEngine.deleteModelProvider(id),
  );

  handle('workbench:set-active-model', (_ev, id) =>
    agentEngine.setActiveModel(id),
  );

  handle('workbench:test-model-provider', (_ev, id) =>
    agentEngine.testProvider(id),
  );

  handle('workbench:update-agent-settings', (_ev, patch) => {
    saveBetaSettings(app.getPath('userData'), betaSchedulePatch(patch));
    return currentBetaConfig();
  });

  handle('workbench:detect-local-clis', () => agentEngine.detectLocalClis());

  handle('workbench:get-mcp-config', () => agentEngine.getMcpConfig());

  handle('workbench:save-mcp-server', (_ev, server) =>
    agentEngine.saveMcpServer(server),
  );

  handle('workbench:delete-mcp-server', (_ev, id) =>
    agentEngine.deleteMcpServer(id),
  );

  handle('workbench:probe-mcp-server', (_ev, id) =>
    agentEngine.probeMcpServer(id),
  );

  handle('workbench:call-mcp-tool', (_ev, { id, toolName, args }) =>
    agentEngine.callMcpTool(id, toolName, args),
  );

  handle('workbench:probe-workbench-mcp', () => agentEngine.probeWorkbenchMcp());

  // V1.2 Universal Dual-Gate Engine IPC Handlers
  handle('workbench:get-repo-context', (_ev, repo) => {
    const qs = new URLSearchParams({ repo: String(repo || '') });
    return bridgeJson(`/api/repo/context?${qs.toString()}`);
  });

  handle('workbench:get-gate-config', () => dualGateEngine.getConfig());

  handle('workbench:run-gate', (_ev, params) =>
    dualGateEngine.runGate(params, (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('workbench:gate-progress', progress);
      }
    }),
  );

  handle('workbench:abort-gate', (_ev, runId) => dualGateEngine.abortRun(runId));

  handle('workbench:save-gate-decision', (_ev, { recordId, disputeChoice }) =>
    dualGateEngine.saveDecision(recordId, disputeChoice),
  );

  handle('workbench:delete-gate-history', (_ev, recordId) =>
    dualGateEngine.deleteHistory(recordId),
  );

  handle('workbench:get-audit-log', async (_ev, { limit, repo } = {}) => {
    const id = await checkedAccountId();
    const result = new AuditLog(path.join(app.getPath('userData'), 'audit-accounts', id)).read(limit, repo);
    return { ...result, notice: '仅显示当前账号已绑定的本地记录，不含未绑定会话的安全事件；本地 JSONL 可被本机用户修改，不是防篡改凭证。' };
  });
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
      const { autoPatrolHours } = readBetaSettings(app.getPath('userData'), cfg.autoPatrolHours);
      if (!autoPatrolHours) return;
      const usage = agentEngine.readUsage();
      const elapsedMs = usage.lastPatrolAt ? Date.now() - new Date(usage.lastPatrolAt).getTime() : Infinity;
      if (elapsedMs >= autoPatrolHours * 3600 * 1000) {
        const report = validateBridgePayload('patrol', await bridgeJson('/api/patrol'));
        if (!report.stale && !report.truncated) {
          agentEngine.recordPatrolTime();
          backgroundError = null;
        } else {
          backgroundError = '定时巡检只取得部分或历史数据，未更新成功时间；请打开巡检页重试。';
        }
        pushState();
      }
    } catch {
      backgroundError = '定时巡检未完成，未更新成功时间；请打开巡检页重试。';
      pushState();
    }
  }, 30 * 60 * 1000);
}

app.whenReady().then(async () => {
  if (betaSmokeRequested && !betaSmokeDir) { console.error('BETA_SMOKE_FAILED: fixture directory required'); app.exit(2); return; }
  const isLegacySmoke = process.argv.includes('--smoke-test');
  isSmokeMode = isLegacySmoke || Boolean(betaSmokeDir);
  const userDataDir = app.getPath('userData');
  // The live token stays in process memory; no token file is created.
  try { fs.mkdirSync(userDataDir, { recursive: true }); }
  catch { dialog.showErrorBox('无法打开本地数据目录', '请检查目录权限后重试；原数据未改动。'); app.quit(); return; }
  agentEngine = new AgentEngine(userDataDir, BRIDGE_BASE, BRIDGE_SESSION_TOKEN);
  dualGateEngine = beta.allowModels ? new DualGateEngine(userDataDir, agentEngine, BRIDGE_BASE, BRIDGE_SESSION_TOKEN) : null;
  auditLog = new AuditLog(path.join(userDataDir, 'audit-beta-safety'));
  loadPrefs();
  nativeTheme.themeSource = getEffectiveColorMode();
  registerIpc();
  try {
    await ensureBridgeService();
  } catch (err) {
    if (betaSmokeDir) { console.error('BETA_SMOKE_FAILED:', err.message); app.exit(1); }
    else { dialog.showErrorBox('无法启动只读 Beta', err.message); app.quit(); }
    return;
  }
  createWindow();
  applyColorMode();
  if (!isSmokeMode) {
    startAutoPatrolScheduler();
  }

  if (betaSmokeDir) {
    try {
      const { runBetaSmoke } = await import('./scripts/smoke-beta-driver.mjs');
      await runBetaSmoke(mainWindow, betaSmokeDir);
      app.quit();
    } catch (err) {
      console.error('BETA_SMOKE_FAILED:', err.message);
      app.exit(1);
    }
  } else if (isLegacySmoke) {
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
  quitting = true;
  try {
    fs.rmSync(path.join(app.getPath('userData'), '.bridge-session-token'), { force: true });
  } catch {
    // Ignore token cleanup errors
  }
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
