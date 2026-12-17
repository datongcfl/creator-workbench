const { app, BrowserWindow, WebContentsView, ipcMain, nativeTheme, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn, execFile } = require('child_process');

const GLANCE_URL = 'http://127.0.0.1:8080/';
const BRIDGE_URL = 'http://127.0.0.1:4782/api/summary';
const GITHUB_HOME = 'https://github.com/datongcfl';
const GLANCE_DIR = path.resolve(__dirname, '..', 'glance-github');

const TOP_BAR_HEIGHT = 42;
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
let glanceView = null;
let githubView = null;

let prefs = {
  mode: 'split',
  splitWidth: 440,
};

let githubLoading = false;
const toolbarConsoleErrors = [];
const glanceConsoleErrors = [];

function getPrefsPath() {
  return path.join(app.getPath('userData'), 'workbench-prefs.json');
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
  } catch {
    // Use defaults
  }
}

function savePrefs() {
  try {
    fs.writeFileSync(getPrefsPath(), JSON.stringify(prefs, null, 2), 'utf8');
  } catch {
    // Ignore disk write issues
  }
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

async function ensureLocalServices() {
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

  const glanceUp = await checkHttpOk(GLANCE_URL);
  if (!glanceUp) {
    const glanceExe = path.join(GLANCE_DIR, 'bin', 'glance.exe');
    const child = spawn(glanceExe, ['--config', 'glance.yml'], {
      cwd: GLANCE_DIR,
      windowsHide: true,
      stdio: 'ignore',
      detached: false,
    });
    spawnedChildren.push(child);
  }

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await checkHttpOk(GLANCE_URL)) {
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
  const maxW = Math.max(340, Math.min(640, Math.floor(contentWidth * 0.52)));
  return Math.max(340, Math.min(maxW, Math.round(requested)));
}

function layoutViews() {
  if (!mainWindow || mainWindow.isDestroyed() || !glanceView || !githubView) return;
  const [w, h] = mainWindow.getContentSize();
  const bodyH = Math.max(0, h - TOP_BAR_HEIGHT);

  if (prefs.mode === 'overview') {
    glanceView.setVisible(true);
    glanceView.setBounds({ x: 0, y: TOP_BAR_HEIGHT, width: w, height: bodyH });
    githubView.setVisible(false);
  } else if (prefs.mode === 'github') {
    glanceView.setVisible(false);
    githubView.setVisible(true);
    githubView.setBounds({ x: 0, y: TOP_BAR_HEIGHT, width: w, height: bodyH });
  } else {
    const sw = clampSplitWidth(prefs.splitWidth, w);
    prefs.splitWidth = sw;
    glanceView.setVisible(true);
    glanceView.setBounds({ x: 0, y: TOP_BAR_HEIGHT, width: sw, height: bodyH });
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
    backgroundColor: '#151518',
    autoHideMenuBar: true,
    title: 'GitHub 工作台',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.on('console-message', (_ev, level, message) => {
    if (level >= 3) toolbarConsoleErrors.push(message);
  });

  mainWindow.loadFile(path.join(__dirname, 'toolbar.html'));

  glanceView = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  glanceView.setBackgroundColor('#151518');

  glanceView.webContents.on('console-message', (_ev, level, message) => {
    if (level >= 3) glanceConsoleErrors.push(message);
  });

  glanceView.webContents.setWindowOpenHandler(({ url }) => {
    if (isGitHubUrl(url)) {
      openInGitHub(url);
    } else {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  glanceView.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('http://127.0.0.1:8080') || url.startsWith('http://localhost:8080')) {
      return;
    }
    event.preventDefault();
    if (isGitHubUrl(url)) {
      openInGitHub(url);
    } else {
      shell.openExternal(url);
    }
  });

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

  mainWindow.contentView.addChildView(glanceView);
  mainWindow.contentView.addChildView(githubView);

  attachShortcuts(mainWindow.webContents);
  attachShortcuts(glanceView.webContents);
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
  glanceView.webContents.session.clearCache().catch(() => {}).finally(() => {
    glanceView.webContents.loadURL(GLANCE_URL);
  });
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
  prefs.splitWidth = 440;
  layoutViews();
  pushState();

  await Promise.all([
    waitForFinishLoad(glanceView.webContents),
    waitForFinishLoad(githubView.webContents),
  ]);
  await sleep(1500);

  mainWindow.show();
  mainWindow.focus();
  await sleep(300);

  const bounds = mainWindow.getBounds();
  fs.writeFileSync(path.join(shotDir, 'bounds.json'), JSON.stringify(bounds, null, 2), 'utf8');

  const [toolbarImg, glanceImg, githubImg] = await Promise.all([
    mainWindow.webContents.capturePage(),
    glanceView.webContents.capturePage(),
    githubView.webContents.capturePage(),
  ]);
  fs.writeFileSync(path.join(shotDir, 'toolbar-view.png'), toolbarImg.toPNG());
  fs.writeFileSync(path.join(shotDir, 'glance-view.png'), glanceImg.toPNG());
  fs.writeFileSync(path.join(shotDir, 'github-view.png'), githubImg.toPNG());

  await captureDesktopRegion(bounds, path.join(shotDir, '01-split-initial.png'));

  const targetHref = await glanceView.webContents.executeJavaScript(`
    (() => {
      const links = Array.from(document.querySelectorAll('a[href*="github.com/datongcfl/"]'));
      const preferred = links.find(a => a.href.includes('/toolbox')) || links[0];
      if (!preferred) return null;
      const href = preferred.href;
      preferred.click();
      return href;
    })();
  `);

  if (!targetHref) {
    throw new Error('Could not find any repository link in Glance view');
  }

  await waitForStopLoading(githubView.webContents, 20000);
  await sleep(1500);

  const navigatedUrl = githubView.webContents.getURL();
  const repoSlug = new URL(targetHref).pathname.split('/').filter(Boolean).slice(0, 2).join('/');
  const clickIntercepted = Boolean(repoSlug && navigatedUrl.includes(repoSlug));

  await captureDesktopRegion(bounds, path.join(shotDir, '02-split-after-click.png'));

  prefs.mode = 'overview';
  layoutViews();
  pushState();
  await sleep(600);
  const overviewBounds = glanceView.getBounds();
  await captureDesktopRegion(bounds, path.join(shotDir, '03-overview-mode.png'));

  prefs.mode = 'github';
  layoutViews();
  pushState();
  await sleep(600);
  const githubFullBounds = githubView.getBounds();
  await captureDesktopRegion(bounds, path.join(shotDir, '04-github-full.png'));

  const report = {
    glanceLoaded: glanceView.webContents.getURL().startsWith(GLANCE_URL),
    githubLoaded: githubView.webContents.getURL().startsWith('https://github.com/'),
    clickIntercepted,
    clickedRepoUrl: targetHref,
    navigatedUrl,
    toolbarConsoleErrors: toolbarConsoleErrors.length,
    glanceConsoleErrors: glanceConsoleErrors.length,
    overviewBounds,
    githubFullBounds,
  };

  console.log(JSON.stringify(report, null, 2));
  if (!report.glanceLoaded || !report.githubLoaded || !report.clickIntercepted) {
    process.exitCode = 1;
  }
}

app.whenReady().then(async () => {
  nativeTheme.themeSource = 'dark';
  loadPrefs();
  registerIpc();
  await ensureLocalServices();
  createWindow();

  const isSmoke = process.argv.includes('--smoke-test');
  if (isSmoke) {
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
