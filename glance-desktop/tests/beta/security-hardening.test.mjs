import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { isSafeExternalUrl, isGitHubUrl, isOAuthPopupUrl, resolveNavigationAction } from '../../url-policy.js';
import { launchVSCode, isSafeLocalDirectory } from '../../local-launch.js';
import { createBridge, startBridgeServer, isDirectEntry } from '../../../glance-github/github-bridge.mjs';

const bridgeFile = fileURLToPath(new URL('../../../glance-github/github-bridge.mjs', import.meta.url));
const read = (name) => fs.readFileSync(new URL('../../' + name, import.meta.url), 'utf8');

test('external URL policy only allows http(s) and OAuth popups require https', () => {
  for (const bad of [
    'file:///C:/Windows/System32/calc.exe',
    'smb://evil/share',
    'javascript:alert(1)',
    'ms-msdt:foo',
    'not a url',
  ]) {
    assert.equal(isSafeExternalUrl(bad), false, bad);
  }
  assert.equal(isSafeExternalUrl('https://example.com/a'), true);
  assert.equal(isSafeExternalUrl('http://example.com/'), true);
  assert.equal(isOAuthPopupUrl('http://accounts.google.com/'), false);
  assert.equal(isOAuthPopupUrl('https://accounts.google.com/o/oauth2/auth'), true);
  assert.equal(isOAuthPopupUrl('https://github.com/login/oauth/authorize'), true);
  assert.equal(isOAuthPopupUrl('javascript:alert(1)'), false);
  for (const github of ['https://github.com/a/b', 'https://gist.github.com/x', 'http://github.com/']) {
    assert.equal(isGitHubUrl(github), true, github);
  }
  assert.equal(isGitHubUrl('https://github.com.evil.invalid/'), false);

  assert.deepEqual(resolveNavigationAction('https://github.com/a/b', false), { preventDefault: false, openExternal: false });
  assert.deepEqual(resolveNavigationAction('https://evil.example/path', true), { preventDefault: true, openExternal: true });
  assert.deepEqual(resolveNavigationAction('https://evil.example/path', false), { preventDefault: true, openExternal: false });
  assert.deepEqual(resolveNavigationAction('javascript:alert(1)', true), { preventDefault: true, openExternal: false });
});

test('desktop window navigation, external links, folders and renderer CSP follow the hardened policy', () => {
  const main = read('main.js');
  assert.match(main, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
  assert.match(main, /mainWindow\.webContents\.on\('will-navigate'[\s\S]*?event\.preventDefault\(\)/);
  assert.match(main, /githubView\.webContents\.on\('will-navigate', guardGithubNav\)/);
  assert.match(main, /githubView\.webContents\.on\('will-redirect', guardGithubNav\)/);
  assert.match(main, /const guardGithubNav = \(event, url, _isInPlace, isMainFrame = true\) => \{[\s\S]*?resolveNavigationAction\(url, isMainFrame\)[\s\S]*?if \(action\.openExternal\)/);
  assert.match(main, /setPermissionRequestHandler[\s\S]*?clipboard-sanitized-write/);
  assert.match(main, /setWindowOpenHandler[\s\S]*?sandbox: true[\s\S]*?contextIsolation: true[\s\S]*?nodeIntegration: false/);
  assert.match(main, /workbench:open-external[\s\S]*?isSafeExternalUrl\(current\)/);
  assert.match(main, /workbench:open-folder[\s\S]*?isSafeLocalDirectory\(folderPath\)/);
  assert.match(main, /stdio: \['ignore', 'ignore', 'pipe', 'ipc'\]/);
  assert.match(main, /node\(\\\.exe\)\?\$\/i\.test\(path\.basename\(process\.execPath\)\)/);
  assert.match(main, /bridgeStderrTail/);
  const html = fs.readFileSync(new URL('../../renderer/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /fonts\.loli\.net/);
  assert.match(html, /http-equiv="Content-Security-Policy"/);
  assert.match(html, /connect-src 'none'/);
});

test('local directory validation rejects files, relative, missing and UNC paths', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-safe-dir-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sample.exe');
  fs.writeFileSync(file, 'synthetic');
  assert.equal(isSafeLocalDirectory(dir), true);
  assert.equal(isSafeLocalDirectory(file), false);
  assert.equal(isSafeLocalDirectory('relative/dir'), false);
  assert.equal(isSafeLocalDirectory(path.join(dir, 'missing')), false);
  assert.equal(isSafeLocalDirectory('\\\\server\\share'), false);
  assert.equal(isSafeLocalDirectory('//server/share'), false);
  assert.equal(isSafeLocalDirectory(''), false);
  assert.equal(isSafeLocalDirectory(null), false);
});

test('editor launch also refuses non-directory and UNC paths before spawning', async () => {
  let spawns = 0;
  const start = () => { spawns += 1; throw new Error('must not spawn'); };
  const options = { platform: 'linux', isDirectory: () => true, start };
  assert.equal(await launchVSCode('\\\\server\\share', options), false);
  assert.equal(await launchVSCode('//server/share', options), false);
  assert.equal(await launchVSCode('relative/dir', options), false);
  assert.equal(spawns, 0);
});

test('bridge rejects unauthenticated bodies without parsing, limits body size and maps 400/413 codes', async (t) => {
  const token = 'security-synthetic-session-token';
  const audits = [];
  let ghCalls = 0;
  const bridge = createBridge({
    userDataDir: '',
    sessionToken: token,
    initialOwner: 'sample',
    runGhRaw: async () => JSON.stringify({ id: 101, login: 'sample' }),
    runGhJson: async (args) => {
      ghCalls += 1;
      if (String(args?.[1] || '').startsWith('search/repositories?')) return { items: [] };
      return [];
    },
  });
  bridge.recordWriteAudit = (entry) => { audits.push(entry); return { audited: true, warning: null }; };
  const server = startBridgeServer(bridge, { host: '127.0.0.1', port: 0, sessionToken: token, autoWarmup: false });
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const big = JSON.stringify({ repo: 'sample', comment: 'x'.repeat(100 * 1024) });

  const unauth = await fetch(`${base}/api/inbox/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: 'sample', comment: 'small' }),
  });
  assert.equal(unauth.status, 403);
  const unauthBody = await unauth.json();
  assert.equal(unauthBody.code, 'SESSION_FORBIDDEN');
  assert.equal(audits.length, 1);
  assert.match(audits[0].detail, /未读取未鉴权请求体/);
  assert.equal(audits[0].repo, '');
  assert.equal(ghCalls, 0);

  const closed = await new Promise((resolve, reject) => {
    const socket = net.connect(server.address().port, '127.0.0.1');
    let response = '';
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('403 socket stayed open')); }, 2000);
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      socket.write(
        'POST /api/parts/search HTTP/1.1\r\n' +
        `Host: 127.0.0.1:${server.address().port}\r\n` +
        'Content-Type: application/json\r\n' +
        'Content-Length: 1000000\r\n' +
        '\r\n',
      );
    });
    socket.on('data', (chunk) => { response += chunk; });
    socket.on('close', () => {
      clearTimeout(timer);
      resolve(response);
    });
    socket.on('error', (err) => {
      if (response) return;
      clearTimeout(timer);
      reject(err);
    });
  });
  assert.match(closed, /^HTTP\/1\.1 403/);
  assert.match(closed, /connection: close/i);
  assert.match(closed, /SESSION_FORBIDDEN/);

  const tooLarge = await fetch(`${base}/api/parts/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Workbench-Session-Token': token },
    body: big,
  });
  assert.equal(tooLarge.status, 413);
  assert.equal((await tooLarge.json()).code, 'PAYLOAD_TOO_LARGE');

  const badJson = await fetch(`${base}/api/parts/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Workbench-Session-Token': token },
    body: '{bad',
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).code, 'INVALID_JSON');

  const ok = await fetch(`${base}/api/parts/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Workbench-Session-Token': token },
    body: JSON.stringify({ query: 'component' }),
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { query: 'component', effectiveQuery: 'component', items: [], truncated: false, truncationWarning: null });

  const chunkedStatus = await new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/parts/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Workbench-Session-Token': token },
    }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.write('{"query":"');
    req.write('x'.repeat(70 * 1024));
    req.end('"}');
  });
  assert.equal(chunkedStatus, 413);
});

test('unauthenticated blocked write audit is rate limited per minute', async (t) => {
  const token = 'security-rate-limit-token';
  const audits = [];
  const bridge = createBridge({
    userDataDir: '',
    sessionToken: token,
    initialOwner: 'sample',
    runGhRaw: async () => JSON.stringify({ id: 101, login: 'sample' }),
    runGhJson: async () => [],
  });
  bridge.recordWriteAudit = (entry) => { audits.push(entry); return { audited: true, warning: null }; };
  const server = startBridgeServer(bridge, { host: '127.0.0.1', port: 0, sessionToken: token, autoWarmup: false });
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  let last;
  for (let i = 0; i < 31; i += 1) {
    const res = await fetch(`${base}/api/inbox/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    last = await res.json();
    assert.equal(res.status, 403);
  }
  assert.equal(audits.length, 30);
  assert.equal(last.auditedByBridge, false);
  assert.match(last.auditWarning, /限频/);
});

test('bridge entry detection resolves symlinks and rejects unrelated or missing paths', (t) => {
  assert.equal(isDirectEntry(bridgeFile), true);
  assert.equal(isDirectEntry(bridgeFile.toUpperCase()), process.platform === 'win32');
  assert.equal(isDirectEntry(path.join(path.dirname(bridgeFile), 'missing-entry.mjs')), false);
  assert.equal(isDirectEntry(bridgeFile + '.unrelated'), false);
  assert.equal(isDirectEntry(''), false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-entry-link-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const link = path.join(dir, 'linked-github');
  fs.symlinkSync(path.dirname(bridgeFile), link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(isDirectEntry(path.join(link, 'github-bridge.mjs')), true);
  assert.doesNotMatch(read('../glance-github/github-bridge.mjs'), /pathToFileURL/);
});
