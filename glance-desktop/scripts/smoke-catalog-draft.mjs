import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { stateFile } from './smoke-beta-fixture.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const marker = 'BETA_S04_CATALOG_DRAFT_PASSED';

// Disposable Electron entry used only by this script. It delays either a
// completed IPC response or an explicit synthetic pre-write failure. The
// actual Electron app, renderer, checked IPC handlers and storage are unchanged.
const bootstrap = String.raw`
const { ipcMain } = require('electron');
const { registerHooks } = require('node:module');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const main = join(process.env.WORKBENCH_S04_PROJECT, 'main.js');
const control = { next: null, waiting: null, calls: [] };
globalThis.catalogDraftFixture = control;
const register = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => register(channel, channel !== 'workbench:save-part-catalog-item'
  ? handler : async (event, patch) => {
    const gate = control.next?.fullName === patch?.fullName ? control.next : null;
    if (!gate) return handler(event, patch);
    control.next = null;
    control.calls.push({ patch, mode: gate.mode });
    const receipt = gate.mode === 'success' ? await handler(event, patch) : null;
    await new Promise(resolve => { control.waiting = { start: Date.now(), release: resolve }; });
    control.waiting = null;
    if (gate.mode === 'failure') throw new Error('PARTS_SAVE_FAILED|合成延迟保存失败，未写入');
    return receipt;
  });
registerHooks({ resolve(specifier, context, next) {
  if (specifier === './scripts/smoke-ui-driver.mjs' && context.parentURL === pathToFileURL(main).href) {
    return { url: pathToFileURL(process.env.WORKBENCH_S04_DRIVER).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
require(main);
`;

export async function runCatalogDraftSmoke(linuxHeadless) {
  const electron = createRequire(import.meta.url)('electron');
  const root = mkdtempSync(join(tmpdir(), 'workbench-beta-smoke-s04-'));
  const entry = join(root, 'test-entry');
  try {
    mkdirSync(entry);
    writeFileSync(stateFile(root), 'ui-audit');
    const { name, version } = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
    writeFileSync(join(entry, 'package.json'), JSON.stringify({ name, version, main: 'entry.cjs' }));
    writeFileSync(join(entry, 'entry.cjs'), bootstrap);
    const dir = process.env.WORKBENCH_BETA_SMOKE_CAPTURE_DIR || root;
    const env = {
      ...process.env, WORKBENCH_BETA_SMOKE_DIR: root, WORKBENCH_BETA_SMOKE_NODE: process.execPath,
      WORKBENCH_BETA_UI_EVIDENCE_DIR: dir, WORKBENCH_S04_PROJECT: project, WORKBENCH_S04_DRIVER: fileURLToPath(import.meta.url),
    };
    for (const key of ['ELECTRON_RUN_AS_NODE', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN',
      'GITHUB_OWNER', 'WORKBENCH_SESSION_TOKEN', 'WORKBENCH_WRITE_TOKEN', 'WORKBENCH_BETA_ACCESS_RESTART']) delete env[key];
    const child = spawn(electron, [entry, '--beta-smoke', ...(linuxHeadless ? ['--ozone-platform=headless'] : [])],
      { env, stdio: ['ignore', 'pipe', 'inherit'] });
    let tail = '';
    let passed = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      process.stdout.write(chunk);
      const partial = tail + chunk;
      passed ||= partial.includes(marker);
      tail = partial.slice(-marker.length);
    });
    const timer = setTimeout(() => child.kill(), 45000);
    try {
      const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      assert.equal(code, 0, 'S04 dedicated real Electron smoke process');
      assert.ok(passed, 'S04 dedicated real Electron proof marker');
    } finally { clearTimeout(timer); }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }
}

export async function runUiEvidence(mainWindow, dir, output) {
  const wc = mainWindow.webContents;
  const fixture = globalThis.catalogDraftFixture;
  assert.ok(fixture, 'isolated S04 response controller');
  const js = expression => wc.executeJavaScript(expression);
  const catalogFile = join(dir, 'workbench-memory-accounts', '101', 'parts-catalog.json');
  const record = fullName => JSON.parse(readFileSync(catalogFile, 'utf8')).items.find(row => row.fullName === fullName);
  const wait = async (test, label) => {
    for (let i = 0; i < 145; i++) {
      if (await test()) return;
      await sleep(60);
    }
    throw new Error('S04 real Electron did not show: ' + label);
  };
  const see = (expr, label) => wait(async () => !wc.isLoadingMainFrame() && await js(expr), label);
  const card = name => `[...document.querySelectorAll('[data-testid="parts-catalog-card"]')].find(
    item => item.querySelector('.wb-repo-title')?.textContent.trim() === ${JSON.stringify(name)})`;
  const click = (label, name = null) => see(`(() => {
    const button = [...((${name ? card(name) : 'document'})?.querySelectorAll('button,[role="radio"]') || [])]
      .find(el => el.textContent.trim() === ${JSON.stringify(label)} && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
    if (!button || !button.getClientRects().length) return false;
    button.click();
    return true;
  })()`, label);
  const input = (name, selector) => `(${card(name)})?.querySelector(${JSON.stringify(selector)})`;
  const note = name => input(name, 'textarea[placeholder="记录适用场景、坑点或接入注意事项..."]');
  const tag = name => input(name, 'textarea[placeholder="如：dark mode"]');
  const type = (field, value) => see(`(() => {
    const element = ${field};
    if (!element) return false;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(element, ${JSON.stringify(value)});
    element.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`, 'type into actual textarea');
  const editorOpen = name => see(`Boolean(${note(name)})`, 'open editor ' + name);
  const editorClosed = name => see(`!(${note(name)})`, 'close editor ' + name);
  const value = field => js(`(${field})?.value`);
  const seed = async (name, initial) => {
    const url = 'https://github.com/' + name;
    await js(`window.workbenchAPI.savePartCatalogItem(${JSON.stringify({ fullName: name, url, stance: 'watch' })})`);
    await js(`window.workbenchAPI.savePartCatalogItem(${JSON.stringify({
      fullName: name, note: initial, expectedFields: { note: '' },
    })})`);
  };
  const release = async (minMs = 0) => {
    await wait(() => Boolean(fixture.waiting), 'gated actual catalog reply');
    const { start, release: resume } = fixture.waiting;
    await sleep(Math.max(0, minMs - (Date.now() - start)));
    resume();
    await wait(() => fixture.waiting === null, 'former catalog reply released');
  };
  const screenshot = async (name, path) => {
    if (!process.env.WORKBENCH_BETA_SMOKE_CAPTURE_DIR) return;
    await js(`(${card(name)})?.scrollIntoView({block:'center'})`);
    await sleep(180);
    writeFileSync(join(output, path), (await wc.capturePage()).toPNG());
  };
  const one = 'synthetic/s04-delayed-success';
  const two = 'synthetic/s04-other-record';
  const three = 'synthetic/s04-delayed-failure';
  const protectedPart = 'synthetic/s04-other-writer';
  await see("Boolean(window.workbenchAPI?.getPartsCatalog)", 'production desktop preload');
  await js("window.workbenchAPI.setMode('overview')");
  await seed(one, 'original one'); await seed(two, 'original two'); await seed(three, 'original three');
  await seed(protectedPart, 'original protected');
  const changeTags = (name, before, tags) => js(`window.workbenchAPI.savePartCatalogItem(${JSON.stringify({
    fullName: name, tags, expectedFields: { tags: before },
  })})`);
  await changeTags(protectedPart, [], ['starting tag']);
  await click('配件'); await click('我的配件库');

  await click('编辑', one); await editorOpen(one);
  await type(note(one), 'earlier draft');
  await type(tag(one), 'earlier, tag');
  fixture.next = { fullName: one, mode: 'success' };
  await click('保存配件', one);
  await wait(() => fixture.waiting && record(one)?.note === 'earlier draft', 'first note really committed before response');
  assert.deepEqual(record(one).tags, ['earlier, tag'], 'the first valid pending tag really committed before its response');
  await type(note(one), 'later draft');
  await type(tag(one), 'pending, tag');
  assert.equal(await value(note(one)), 'later draft');
  await screenshot(one, 's04-newer-input-before-return.png');
  await release(720);
  // Allow the real bridge to deliver the settled result before reading the DOM.
  await sleep(170);
  assert.equal(await value(note(one)), 'later draft', 'S04 first successful reply cannot close and discard the later draft');
  assert.equal(await value(tag(one)), 'pending, tag', 'S04 text not yet added as a chip also belongs to the draft');
  assert.equal(record(one).note, 'earlier draft', 'only earlier text was written before explicit second save');
  await screenshot(one, 's04-newer-input-after-return.png');
  await click('保存配件', one); await editorClosed(one);
  assert.equal(record(one).note, 'later draft', 'S04 second save uses the committed value as its conflict baseline');
  assert.deepEqual(record(one).tags, ['earlier, tag', 'pending, tag']);

  await click('编辑', one); await type(note(one), 'switch first');
  fixture.next = { fullName: one, mode: 'success' };
  await click('保存配件', one);
  await wait(() => fixture.waiting && record(one)?.note === 'switch first', 'third save really committed before switching');
  await type(note(one), 'switch later');
  await click('编辑', two); await editorOpen(two); await type(note(two), 'unrelated other saved');
  await click('保存配件', two); await editorClosed(two);
  assert.equal(record(two).note, 'unrelated other saved');
  await click('编辑', two); await editorOpen(two); await type(note(two), 'unrelated other draft');
  await release();
  await sleep(160);
  assert.equal(await value(note(two)), 'unrelated other draft', 'S04 old A reply cannot close/rebase the B editor');
  assert.equal(record(two).note, 'unrelated other saved');
  assert.match(await js(`(${card(two)})?.querySelector('.wb-repo-memo')?.textContent`), /unrelated other saved/,
    'S04 an older full catalog response for A cannot replace the more recent saved projection for B');
  await click('保存配件', two); await editorClosed(two);
  assert.equal(record(two).note, 'unrelated other draft');
  await click('编辑', one); await editorOpen(one);
  assert.equal(await value(note(one)), 'switch later', 'S04 the A draft is still available after returning');
  await click('保存配件', one); await editorClosed(one);
  assert.equal(record(one).note, 'switch later');

  await click('编辑', three); await type(note(three), 'failed earlier');
  await type(tag(three), 'earlier failed tag');
  fixture.next = { fullName: three, mode: 'failure' };
  await click('保存配件', three);
  await wait(() => fixture.waiting, 'synthetic delay before a legitimate not-saved outcome');
  await type(note(three), 'failed later');
  await type(tag(three), 'later failed tag');
  await release();
  await see(`document.querySelector('[data-testid="page-feedback"]')?.textContent.includes('合成延迟保存失败')`, 'ordinary visible failed save');
  assert.equal(await value(note(three)), 'failed later', 'older failure retains later text');
  assert.equal(await value(tag(three)), 'later failed tag', 'an older failure cannot restore over newer pending tag input');
  assert.equal(record(three).note, 'original three', 'failed request does not advance the draft baseline');
  assert.deepEqual(record(three).tags, []);
  await click('保存配件', three); await editorClosed(three);
  assert.equal(record(three).note, 'failed later');
  assert.deepEqual(record(three).tags, ['earlier failed tag', 'later failed tag']);

  // An explicit cancel/reopen on the same record is a different editor id.
  await click('编辑', one); await type(note(one), 'old editor committed');
  fixture.next = { fullName: one, mode: 'success' };
  await click('保存配件', one);
  await wait(() => fixture.waiting && record(one)?.note === 'old editor committed', 'previous editor really committed');
  await click('取消编辑', one); await click('编辑', one);
  await type(note(one), 'different same-row editor');
  await release();
  await sleep(160);
  assert.equal(await value(note(one)), 'different same-row editor', 'old receipt cannot close a newly opened editor of the same part');

  // A response for a note-only edit does not give a later draft the right
  // to overwrite a different, externally changed field the user never saw.
  await click('编辑', protectedPart); await editorOpen(protectedPart);
  await changeTags(protectedPart, ['starting tag'], ['outside tag']);
  await type(note(protectedPart), 'saved note only');
  fixture.next = { fullName: protectedPart, mode: 'success' };
  await click('保存配件', protectedPart);
  await wait(() => fixture.waiting && record(protectedPart)?.note === 'saved note only', 'real note-only write including outside tags');
  await type(tag(protectedPart), 'never committed pending tag');
  await release();
  await sleep(160);
  assert.equal(await value(tag(protectedPart)), 'never committed pending tag');
  await click('保存配件', protectedPart);
  await see(`document.querySelector('[data-testid="page-feedback"]')?.textContent.includes('配件标签已被其他操作更新')`,
    'S01 still rejects a later unconfirmed tag against its own original baseline');
  assert.deepEqual(record(protectedPart).tags, ['outside tag']);
  assert.equal(record(protectedPart).note, 'saved note only');
  await editorOpen(protectedPart);
  await see(`(${tag(protectedPart)})?.value === 'never committed pending tag'`,
    'the exact rejected pending input is restored on failure when no newer tag edit exists');
  console.log(marker);
}

if (import.meta.main) {
  const options = process.argv.slice(2);
  const linuxHeadless = options.length === 1 && options[0] === '--linux-headless' && process.platform === 'linux';
  if (options.length && !linuxHeadless) throw new Error('Usage: node scripts/smoke-catalog-draft.mjs [--linux-headless]');
  await runCatalogDraftSmoke(linuxHeadless);
}
