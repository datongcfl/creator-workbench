import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { stateFile, alphaRepo, syntheticPartName } from './smoke-beta-fixture.mjs';

const sections = [
  ['repos', '仓库', alphaRepo],
  ['inbox', '审片', 'synthetic queue item 31'],
  ['patrol', '巡检', '规则巡检发现'],
  ['parts', '配件', syntheticPartName],
  ['access', '接入', '接入'],
];
const saved = JSON.stringify;
const activate = label => `(() => {
  const el = [...document.querySelectorAll('button,[role="radio"]')].find(n =>
    (n.textContent.trim() === ${saved(label)} || n.getAttribute('aria-label') === ${saved(label)}) &&
    n.getClientRects().length && !n.disabled && n.getAttribute('aria-disabled') !== 'true');
  if (!el) return false;
  el.click(); return true;
})()`;
const setQuery = `(() => {
  const field = document.querySelector('[data-testid="parts-query-input"]');
  if (!field) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'dark markdown editor');
  field.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`;

const measures = `(() => {
  const body = document.querySelector('.wb-body');
  const pane = document.querySelector('.wb-section-body');
  const width = body.getBoundingClientRect().width;
  const visible = node => {
    if (!node.getClientRects().length || getComputedStyle(node).visibility !== 'visible' || node.closest('[hidden]')) return false;
    // Astryx keeps its clipped labels in the accessibility tree, but not on screen.
    for (let entry = node; entry && entry !== pane; entry = entry.parentElement) {
      if (getComputedStyle(entry).clip === 'rect(0px, 0px, 0px, 0px)') return false;
    }
    return true;
  };
  const overflow = [...pane.querySelectorAll('*')].filter(node => {
    const box = node.getBoundingClientRect();
    return box.width && box.height && visible(node) &&
      (box.left < 0 || box.right > width + 1) && !node.closest('svg');
  }).map(node => ({ selector: (node.getAttribute('class') || node.nodeName).split(' ')[0],
    text: node.textContent.trim().slice(0, 80), right: node.getBoundingClientRect().right }));
  const size = selector => {
    const node = document.querySelector(selector);
    return node ? Number.parseFloat(getComputedStyle(node).fontSize) : null;
  };
  const smallChinese = [...pane.querySelectorAll('*')].filter(node =>
    [...node.childNodes].some(text => text.nodeType === 3 && /[\\u4e00-\\u9fff]/.test(text.textContent)) &&
    visible(node) && Number.parseFloat(getComputedStyle(node).fontSize) < 12).map(n => (n.getAttribute('class') || n.nodeName).split(' ')[0]);
  return { width, viewport: [innerWidth, innerHeight], overflow, smallChinese,
    typography: { kpi: size('.wb-kpi-num'), title: size('.wb-repo-title, .wb-section-heading'),
      meta: size('.wb-meta'), description: size('.wb-repo-desc') } };
})()`;

export async function runUiEvidence(mainWindow, dir, output) {
  const wc = mainWindow.webContents;
  const js = code => wc.executeJavaScript(code);
  async function wait(code, label) {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (!wc.isLoadingMainFrame() && await js(code)) return;
      await pause(75);
    }
    const detail = await js("document.querySelector('.wb-section-body')?.innerText.slice(0, 450) || ''");
    throw new Error('UI evidence did not reach: ' + label + '\n' + detail);
  }
  const seen = expected => `document.querySelector('.wb-section-body')?.textContent.includes(${saved(expected)}) === true`;
  const shots = [];
  const errors = [];
  wc.on('console-message', event => {
    if (event.level === 'error') errors.push(event.message);
  });
  for (const [mode, width] of [['split-380', 380], ['split-460', 460], ['overview', null]]) {
    await js(width === null ? 'window.workbenchAPI.setMode("overview")' :
      `window.workbenchAPI.setMode('split'); window.workbenchAPI.setSplitWidth(${width});`);
    await wait(width === null ? 'Boolean(document.querySelector(".wb-overview-shell"))' :
      `Math.round(document.querySelector('.wb-body')?.getBoundingClientRect().width) === ${width}`, mode);
    for (const [id, nav, expected] of sections) {
      await wait(activate(nav), nav);
      if (id === 'parts') {
        await wait(setQuery, 'enter synthetic parts query');
        await pause(180);
        await wait(`(() => {
          const action = document.querySelector('[data-testid="parts-search-rule-btn"]');
          if (!action || action.disabled) return false;
          action.click(); return true;
        })()`, 'search for synthetic parts from the actual query control');
      }
      if (id === 'access') {
        await wait(activate('边界与数据'), 'show independent account and permission states');
        await wait(`(() => {
          const boundaries = document.querySelector('[data-testid="access-boundaries"]');
          const detail = document.querySelector('[data-testid="outbound-mcp-details"]');
          return boundaries?.textContent.includes('synthetic-beta（账号 101）') && !detail?.open &&
            detail?.querySelector('summary').getClientRects().length > 0;
        })()`, 'identity and boundaries are visible before optional integration detail');
      }
      await wait(seen(expected), expected);
      await pause(200);
      const details = await js(measures);
      if (width !== null) assert.equal(Math.round(details.width), width);
      assert.deepEqual(details.overflow, [], mode + '-' + id + ' visible horizontal overflow');
      assert.deepEqual(details.smallChinese, [], mode + '-' + id + ' Chinese copy below 12px');
      assert.equal(details.typography.title, 16, mode + '-' + id + ' default title size');
      assert.equal(details.typography.meta, 12, mode + '-' + id + ' default metadata size');
      if (id === 'repos') assert.equal(details.typography.kpi, 24, mode + ' default KPI size');
      if (id === 'repos' || id === 'parts') assert.equal(details.typography.description, 14, mode + '-' + id + ' description size');
      const file = `${mode}-${id}.png`;
      const image = await wc.capturePage();
      const bytes = image.toPNG();
      assert.ok(bytes.length > 5000, 'actual Electron capture is empty: ' + file);
      writeFileSync(join(output, file), bytes);
      shots.push({ file, ...details });
    }
  }
  await wait(activate('仓库'), 'return to overview repository panel');
  const activity = "document.querySelector('[data-testid=overview-activity]')";
  await wait(`${activity}?.textContent.includes('暂无 GitHub 动态') === true`, 'D19 verified empty activity');
  const extraShot = async file => {
    // React/DOM state can change before Electron has painted the new frame.
    await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const picture = await wc.capturePage();
    const bytes = picture.toPNG();
    assert.ok(bytes.length > 5000, file + ' must be a real screenshot');
    writeFileSync(join(output, file), bytes);
  };
  writeFileSync(stateFile(dir), 'ui-activity-failure');
  await wait(activate('同步 GitHub 数据'), 'trigger real activity source failure');
  await wait(`${activity}?.dataset.state === 'loading'`, 'D19 activity visibly loading');
  await extraShot('overview-activity-loading.png');
  await wait(`['failed', 'partial', 'stale'].includes(${activity}?.dataset.state) && ${activity}?.textContent.includes('重试读取动态') && !${activity}?.textContent.includes('此次同步已成功')`,
    'D19 activity has an honest error state');
  assert.equal(await js(`!document.querySelector('[data-testid=page-feedback]') && !document.querySelector('.wb-section-body').textContent.includes('同步告警')`), true,
    'an isolated activity outage belongs only to the activity card, not three repeated alerts');
  await extraShot('overview-activity-failure.png');
  writeFileSync(stateFile(dir), 'ui-audit');
  await wait(activate('重试读取动态'), 'actionable retry in the activity card');
  await wait(`${activity}?.textContent.includes('暂无 GitHub 动态') === true`, 'D19 successful retry restores verified empty');
  await wait(`(() => {
    const hits = [...document.querySelectorAll('[data-testid=page-feedback]')];
    return hits.length === 1 && hits[0].dataset.kind === 'info' && getComputedStyle(hits[0]).position === 'static' &&
      !hits[0].textContent.includes('失败');
  })()`, 'D17 final success replaces the earlier failure in one in-flow result');
  await extraShot('overview-feedback-retried.png');

  writeFileSync(stateFile(dir), 'lagging-repositories');
  await wait(activate('同步 GitHub 数据'), 'D17 start delayed old-page retry');
  await wait(activate('接入'), 'D17 move to access before the delayed result');
  await wait(seen('接入中心'), 'access rendered');
  await pause(1100);
  assert.equal(await js("Boolean(document.querySelector('[data-testid=page-feedback]'))"), false,
    'a result for a departed page must not cover entry controls');

  assert.deepEqual(errors, [], 'unexpected renderer errors in synthetic user flow');
  writeFileSync(join(output, 'measurements.json'), JSON.stringify({
    system: process.platform, arch: process.arch, electron: process.versions.electron,
    scale: await js('devicePixelRatio'), profile: 'synthetic GitHub CLI fixture only',
    viewCaptures: shots, rendererErrors: errors,
    flows: ['D19: loading / failed / retry / verified empty', 'D17: one final status in flow; departed page result ignored'],
  }, null, 2));
  writeFileSync(stateFile(dir), 'ui-audit');
  console.log('BETA_UI_EVIDENCE_PASSED: ' + shots.length + ' real renderer captures');
}
