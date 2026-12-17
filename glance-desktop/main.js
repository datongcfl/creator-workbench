const { app, BrowserWindow, Menu, WebContentsView, dialog, ipcMain, nativeTheme, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn, execFile } = require('child_process');

const BRIDGE_URL = 'http://127.0.0.1:4782/api/summary';
const GITHUB_HOME = 'https://github.com/datongcfl';
const GLANCE_DIR = path.resolve(__dirname, '..', 'glance-github');
const RENDERER_INDEX = path.join(__dirname, 'dist-renderer', 'index.html');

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

const VALID_THEMES = ['neutral', 'stone', 'chocolate', 'gothic', 'matcha'];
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
  themeSlug: 'neutral',
  colorMode: 'dark',
};

let isSmokeMode = false;
let githubLoading = false;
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
    githubView.setVisible(true);
    githubView.setBounds({ x: 0, y: TOP_BAR_HEIGHT, width: w, height: bodyH });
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
    url: wc ? wc.getURL() || GITHUB_HOME : GITHUB_HOME,
    title: wc ? wc.getTitle() : '',
    canGoBack: navHist ? navHist.canGoBack() : false,
    canGoForward: navHist ? navHist.canGoForward() : false,
    loading: githubLoading,
  });
}

function openInGitHub(url) {
  if (!githubView || githubView.webContents.isDestroyed()) return;
  if (prefs.mode === 'overview') {
    prefs.mode = 'split';
    savePrefs();
    layoutViews();
  }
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
  githubView.webContents.loadURL(GITHUB_HOME);
  pushState();
}

function registerIpc() {
  ipcMain.on('workbench:set-mode', (_ev, mode) => {
    if (!['overview', 'split', 'github'].includes(mode)) return;
    prefs.mode = mode;
    savePrefs();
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
      const current = githubView.webContents.getURL() || GITHUB_HOME;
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
      defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : 'D:\\',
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
  await captureDesktopRegion(bounds, path.join(shotDir, '01-split-initial.png'));

  const initialStats = await mainWindow.webContents.executeJavaScript(`
    (() => ({
      repoCount: document.querySelectorAll('.wb-repo-card').length,
      kpis: Array.from(document.querySelectorAll('.wb-kpi-num')).map(el => el.textContent),
    }))();
  `);

  // Test real-time search for public repo "radar" and click it
  await mainWindow.webContents.executeJavaScript(`
    (() => {
      const input = document.querySelector('.wb-sidebar input');
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'radar');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })();
  `);
  await sleep(400);

  const clickedRadar = await mainWindow.webContents.executeJavaScript(`
    (() => {
      const cards = Array.from(document.querySelectorAll('.wb-repo-card'));
      const target = cards.find(c => {
        const title = c.querySelector('.wb-repo-title');
        return title && title.textContent && title.textContent.trim() === 'radar';
      });
      if (!target) return false;
      target.click();
      return true;
    })();
  `);

  await waitForStopLoading(githubView.webContents, 20000);
  await sleep(1500);

  const navigatedUrl = githubView.webContents.getURL();
  await captureDesktopRegion(bounds, path.join(shotDir, '02-split-after-search-and-click.png'));

  // Clear search and test inline memo/folder editor
  await mainWindow.webContents.executeJavaScript(`
    (() => {
      const input = document.querySelector('.wb-sidebar input');
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })();
  `);
  await sleep(300);

  await mainWindow.webContents.executeJavaScript(`
    (() => {
      const firstCard = document.querySelector('.wb-repo-card');
      const btns = firstCard ? Array.from(firstCard.querySelectorAll('button')) : [];
      const memoBtn = btns.find(b => b.textContent && b.textContent.includes('备注'));
      if (memoBtn) memoBtn.click();
    })();
  `);
  await sleep(400);
  await captureDesktopRegion(bounds, path.join(shotDir, '03-inline-memo-editor.png'));

  await mainWindow.webContents.executeJavaScript(`
    (() => {
      const cancelBtn = Array.from(document.querySelectorAll('.wb-inline-editor button'))
        .find(b => b.textContent && b.textContent.includes('取消'));
      if (cancelBtn) cancelBtn.click();
    })();
  `);
  await sleep(200);

  // Switch to overview full-width Astryx dashboard
  prefs.mode = 'overview';
  layoutViews();
  pushState();
  await sleep(600);
  await captureDesktopRegion(bounds, path.join(shotDir, '04-overview-dashboard.png'));

  // Switch to full GitHub mode
  prefs.mode = 'github';
  layoutViews();
  pushState();
  await sleep(600);
  await captureDesktopRegion(bounds, path.join(shotDir, '05-github-full.png'));

  // Test official Meta Astryx theme switching + dark/light sync
  prefs.mode = 'split';
  prefs.splitWidth = 460;
  prefs.themeSlug = 'chocolate';
  prefs.colorMode = 'dark';
  layoutViews();
  applyColorMode();
  pushState();
  await sleep(450);
  await captureDesktopRegion(bounds, path.join(shotDir, '06-theme-chocolate.png'));

  prefs.themeSlug = 'gothic';
  prefs.colorMode = 'dark';
  applyColorMode();
  pushState();
  await sleep(450);
  await captureDesktopRegion(bounds, path.join(shotDir, '07-theme-gothic.png'));

  prefs.themeSlug = 'stone';
  prefs.colorMode = 'light';
  applyColorMode();
  pushState();
  await sleep(900);
  await captureDesktopRegion(bounds, path.join(shotDir, '08-theme-stone-light.png'));

  const report = {
    astryxRendered: initialStats.repoCount > 0,
    repoCount: initialStats.repoCount,
    kpis: initialStats.kpis,
    githubLoaded: navigatedUrl.startsWith('https://github.com/'),
    searchAndClickWorked: Boolean(clickedRadar && navigatedUrl.includes('/datongcfl/radar')),
    navigatedUrl,
    rendererConsoleErrors: rendererConsoleErrors.length,
    errors: rendererConsoleErrors,
  };

  console.log(JSON.stringify(report, null, 2));
  if (!report.astryxRendered || !report.githubLoaded || !report.searchAndClickWorked || report.rendererConsoleErrors > 0) {
    process.exitCode = 1;
  }
}

app.whenReady().then(async () => {
  isSmokeMode = process.argv.includes('--smoke-test');
  loadPrefs();
  nativeTheme.themeSource = getEffectiveColorMode();
  registerIpc();
  await ensureBridgeService();
  createWindow();
  applyColorMode();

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
