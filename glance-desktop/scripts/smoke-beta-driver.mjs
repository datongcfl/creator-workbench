import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { alphaRepo, betaRepo, damagedModelContents, damagedModelFile, damagedModelMarker, legacyNoteContents, legacyNoteFile, legacyNoteMarker, stateFile, damagedScopedMeta, scopedMetaFile, scopedMetaRow, smokeMetaKey, starOnlyRepo } from './smoke-beta-fixture.mjs';

const condition = (state, text) => `(() => {
  const pane = document.querySelector('[data-testid="beta-first-sync"]');
  return pane?.dataset.state === ${JSON.stringify(state)} && (!${JSON.stringify(text)} || pane.textContent.includes(${JSON.stringify(text)}));
})()`;
const activate = label => `(() => {
  const item = [...document.querySelectorAll('button,[role="radio"]')]
    .find(el => (el.textContent.trim() === ${JSON.stringify(label)} || el.getAttribute('aria-label') === ${JSON.stringify(label)} || el.querySelector('.wb-kpi-label')?.textContent === ${JSON.stringify(label)}) && !el.disabled && el.getClientRects().length > 0);
  if (!item) return false;
  item.click();
  return true;
})()`;

export async function runBetaSmoke(mainWindow, dir) {
  const { webContents } = mainWindow;
  async function waitFor(script, label) {
    const deadline = Date.now() + 14_000;
    while (Date.now() < deadline) {
      if (webContents.isDestroyed()) break;
      if (!webContents.isLoadingMainFrame() && await webContents.executeJavaScript(script)) return;
      await sleep(100);
    }
    throw new Error(`Beta smoke: ${label} not observed`);
  }

  await waitFor(condition('unavailable', 'GitHub 数据暂不可用'), 'first-use offline status and actionable message');
  assert.equal(await webContents.executeJavaScript(condition('empty', 'CLI 账号个人名下没有仓库')), false);
  writeFileSync(stateFile(dir), 'not-logged-in');
  await waitFor(activate('重试同步'), 'retry control');
  await waitFor(condition('unavailable', 'gh auth login --hostname github.com'), 'CLI login command after an explicit unauthenticated response');
  await waitFor(condition('unavailable', '网页登录与 CLI 登录分开'), 'separate website and CLI sessions');
  writeFileSync(stateFile(dir), 'empty');
  await waitFor(activate('重试同步'), 'retry after synthetic CLI login');
  await waitFor(condition('empty', 'CLI 账号个人名下没有仓库'), 'successful empty state after reconnect');
  await waitFor(activate('Beta 边界'), 'Beta policy control');
  await waitFor(`(() => {
    const policy = document.querySelector('[data-testid="beta-policy-readonly"]');
    return Boolean(policy && /只读 Beta/.test(policy.textContent) && /GitHub 业务写入、云模型、本机 CLI、双门 AI、MCP 首发关闭/.test(policy.textContent));
  })()`, 'read-only Beta policy');
  await waitFor(`(() => {
    const policy = document.querySelector('[data-testid="beta-policy-readonly"]');
    return Boolean(policy && policy.textContent.includes('ai-models.json.bak'));
  })()`, 'damaged model settings recovery notice');
  assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(damagedModelMarker)})`), false, 'synthetic file content must not reach the screen');
  assert.equal(readFileSync(damagedModelFile(dir), 'utf8'), damagedModelContents);
  await waitFor(activate('仓库'), 'repository view');
  const noCreate = `!Array.from(document.querySelectorAll('a,button')).some(el => el.textContent.includes('新建仓库') || el.textContent.includes('新建 GitHub 仓库') || (el.getAttribute('aria-label') || '').includes('新建仓库'))`;
  assert.equal(await webContents.executeJavaScript(noCreate), true, 'split has no repository creation action');
  await waitFor(activate('概览'), 'overview control');
  await waitFor(`document.querySelector('[data-testid="beta-first-sync"]')?.closest('.wb-overview') != null`, 'overview layout');
  assert.equal(await webContents.executeJavaScript(noCreate), true, 'overview has no repository creation action');
  writeFileSync(stateFile(dir), 'star-only');
  await waitFor(activate('星标'), 'stars filter');
  await waitFor(activate('同步 GitHub 数据'), 'sync only usable stars source');
  const metaStatus = (phase, controlsDisabled) => `(() => {
    const heading = document.querySelector('[data-testid="beta-repo-meta"]');
    const card = [...document.querySelectorAll('.wb-repo-card-inner')].find(el => el.textContent.includes(${JSON.stringify(starOnlyRepo)}));
    const controls = card && [...card.querySelectorAll('button')].filter(el => ['备注与目录','置顶仓库'].includes(el.getAttribute('aria-label')));
    return Boolean(heading?.dataset.metaState === ${JSON.stringify(phase)} && controls?.length === 2 &&
      controls.every(el => (el.disabled || el.getAttribute('aria-disabled') === 'true') === ${JSON.stringify(controlsDisabled)}));
  })()`;
  await waitFor(metaStatus('loading', true), 'star card visible, metadata pending, edit and pin disabled');
  await waitFor(metaStatus('failed', true), 'star card still visible, failed metadata keeps edit and pin disabled');
  assert.equal(readFileSync(scopedMetaFile(dir), 'utf8'), damagedScopedMeta);
  writeFileSync(scopedMetaFile(dir), JSON.stringify({ [smokeMetaKey]: scopedMetaRow }));
  await waitFor(activate('重试加载仓库备注'), 'retry scoped metadata without requiring repository source');
  await waitFor(metaStatus('ready', false), 'successful metadata recovery enables actions');
  await waitFor(activate('置顶仓库'), 'pin through UI');
  await waitFor(`document.querySelector('button[aria-label="取消置顶"]') != null`, 'pin result returned');
  assert.deepEqual(JSON.parse(readFileSync(scopedMetaFile(dir), 'utf8'))[smokeMetaKey], { ...scopedMetaRow, pinned: true });

  writeFileSync(stateFile(dir), 'populated');
  await waitFor(activate('全部'), 'owned repositories filter');
  await waitFor(activate('同步 GitHub 数据'), 'sync populated first account');
  await waitFor(`document.querySelector('[data-testid="beta-first-sync"]')?.textContent.includes(${JSON.stringify(alphaRepo)})`, 'first CLI account repository');
  assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(legacyNoteMarker)})`), false);
  // No click, focus change, or renderer request after the fixture's switch.
  await waitFor(`!document.querySelector('button[aria-label="同步 GitHub 数据"]')?.disabled`, 'foreground refresh quiescent');
  writeFileSync(stateFile(dir), 'switched');
  await waitFor(`document.querySelector('[data-testid="beta-account-stopped"]')?.textContent.includes('已停止同步')`, 'unattended background switch stops sync and clears screen');
  for (const hidden of [alphaRepo, betaRepo, scopedMetaRow.note]) assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(hidden)})`), false);
  assert.equal(readFileSync(legacyNoteFile(dir), 'utf8'), legacyNoteContents);
  console.log('BETA_SMOKE_PASSED: isolated stars metadata loading/failure/retry and pin preserved note/path/status; unattended account switch stopped and cleared screen');
}
