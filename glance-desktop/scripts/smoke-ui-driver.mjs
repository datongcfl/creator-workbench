import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { stateFile, scopedMetaFile, alphaRepo, syntheticPartName } from './smoke-beta-fixture.mjs';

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

  writeFileSync(stateFile(dir), 'ui-audit');
  const pageMessage = expected => `document.querySelector('[data-testid="page-feedback"]')?.textContent.includes(${saved(expected)}) === true`;
  const visibleButton = (selector, label) => `(() => {
    const el = [...document.querySelectorAll(${saved(selector)})].find(node =>
      (node.getAttribute('aria-label') || node.textContent.trim()) === ${saved(label)} &&
      !node.disabled && node.getAttribute('aria-disabled') !== 'true');
    if (!el) return false;
    el.click();
    return true;
  })()`;
  const corruptSyntheticFile = async (path, action) => {
    mkdirSync(dirname(path), { recursive: true });
    const before = existsSync(path) ? readFileSync(path) : null;
    writeFileSync(path, '{ malformed isolated UI fixture');
    try { await action(); }
    finally {
      if (before) writeFileSync(path, before);
      else rmSync(path, { force: true });
    }
  };
  const mcpToggle = '[data-testid="mcp-local-actions-toggle"]';
  const clickMcp = checked => `(() => {
    const el = document.querySelector('${mcpToggle}');
    if (!el || el.disabled || el.checked !== ${checked}) return false;
    el.click();
    return true;
  })()`;
  await wait(activate('边界与数据'), 'open MCP tab for real UI toggle regressions');
  await wait(clickMcp(false), 'enable MCP for the isolated synthetic account');
  await wait(pageMessage('已开启 MCP 受控本地动作'), 'MCP enable success initially displayed');
  await corruptSyntheticFile(join(dir, 'beta-settings.json'), async () => {
    await wait(clickMcp(true), 'attempt revocation after synthetic settings failure');
    await wait(seen('授权未更新'), 'revocation failure remains beside authorization');
    assert.equal(await js(pageMessage('已开启 MCP 受控本地动作')), false, 'failed revocation retires the previous enable result');
    await wait(seen('授权状态未确认'), 'read-back confirms configuration cannot currently be trusted');
    assert.equal(await js(seen('模型配置读取失败，原文件未改动')), false,
      'the same settings error does not appear in two banners');
  });
  await js("window.dispatchEvent(new Event('focus'))");
  await wait(clickMcp(true), 'retry legitimate MCP revocation after restoring settings');
  await wait(pageMessage('已关闭 MCP 受控本地动作'), 'retry leaves only successful revocation');
  assert.equal(await js(seen('授权未更新')), false, 'successful retry replaces the field error');
  await corruptSyntheticFile(join(dir, 'beta-settings.json'), async () => {
    await wait(clickMcp(false), 'attempt enable immediately after successful revoke');
    await wait(seen('授权未更新'), 'enable failure remains beside authorization');
    assert.equal(await js(pageMessage('已关闭 MCP 受控本地动作')), false, 'failed enable retires the previous revoke result');
  });
  await js("window.dispatchEvent(new Event('focus'))");
  await wait(`${seen('当前模式：纯只读')} && !${seen('模型配置读取失败，原文件未改动')}`,
    'verify the restored configuration before capturing the ordinary setup route');

  await wait(activate('巡检'), 'inspect unconfigured Patrol actions');
  await wait(seen('规则巡检发现'), 'Patrol has direct rule findings');
  const scanButton = '.wb-pane-head button';
  assert.equal(await js(`[...document.querySelectorAll('${scanButton}')].some(e => e.textContent.trim() === 'AI 生成维护单')`), false);
  const usageFile = join(dir, 'agent-usage.json');
  const calls = path => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).calls || 0 : 0;
  const callsBefore = calls(usageFile);
  await wait(visibleButton(scanButton, '配置 AI'), 'explicitly navigate to optional AI setup from Patrol');
  await wait(`document.querySelector('[data-testid="access-setup-reason"]')?.textContent.includes('规则扫描无需配置 AI') === true`,
    'access preserves the setup reason after navigation');
  assert.equal(calls(usageFile), callsBefore, 'opening setup does not attempt any model call');
  assert.equal(await js(`Boolean(document.querySelector('[data-testid="page-feedback"]'))`), false);
  await extraShot('access-from-patrol-setup.png');

  await wait(activate('巡检'), 'return to Patrol for rule retry test');
  await wait(visibleButton(scanButton, '立即扫描（规则）'), 'manual rule scan');
  await wait(pageMessage('未生成维护工单'), 'first fresh scan completes without managed repos');
  const policyFile = join(dir, 'workbench-memory-accounts', '101', 'patrol-policies.json');
  await corruptSyntheticFile(policyFile, async () => {
    await wait(visibleButton(scanButton, '立即扫描（规则）'), 'retry after an independent synthetic storage failure');
    await wait(seen('手动规则扫描未完成'), 'manual scan failure stays visible');
    assert.equal(await js(pageMessage('未生成维护工单')), false, 'manual failure does not show the old success');
    assert.equal(await js(seen('上一批结果')), true, 'retained findings are labeled as an earlier batch');
  });
  await wait(visibleButton(scanButton, '立即扫描（规则）'), 'retry after restoring policy data');
  await wait(pageMessage('未生成维护工单'), 'fresh rule scan result returns after recovery');
  assert.equal(await js(seen('手动规则扫描未完成')), false);

  await wait(activate('仓库'), 'return to repositories for scoped pin regression');
  const repoCard = '.wb-repo-card-inner button';
  await wait(visibleButton(repoCard, '置顶仓库'), 'pin through the actual repository card');
  await wait(pageMessage('已置顶'), 'pin result initially displayed');
  await corruptSyntheticFile(scopedMetaFile(dir), async () => {
    await wait(visibleButton(repoCard, '取消置顶'), 'unpin through the actual control with a synthetic save failure');
    await wait(`document.querySelector('[data-testid="beta-repo-meta"]')?.dataset.metaState === 'failed'`, 'unpin failure remains visible');
    assert.equal(await js(pageMessage('已置顶')), false, 'failed unpin retires the old pin result');
  });
  await wait(activate('重试加载仓库备注'), 'refresh recovered local repository metadata');
  await wait(visibleButton(repoCard, '取消置顶'), 'retry unpin without any real GitHub write');
  await wait(pageMessage('已取消置顶'), 'unpin result replaces the earlier error');
  await corruptSyntheticFile(scopedMetaFile(dir), async () => {
    await wait(visibleButton(repoCard, '置顶仓库'), 'pin failure immediately after a successful unpin');
    await wait(`document.querySelector('[data-testid="beta-repo-meta"]')?.dataset.metaState === 'failed'`, 'pin failure remains visible');
    assert.equal(await js(pageMessage('已取消置顶')), false, 'failed pin retires the preceding unpin success');
  });
  console.log('BETA_UI_SCOPED_RETRIES_PASSED');

  assert.deepEqual(errors, [], 'unexpected renderer errors in synthetic user flow');
  writeFileSync(join(output, 'measurements.json'), JSON.stringify({
    system: process.platform, arch: process.arch, electron: process.versions.electron,
    scale: await js('devicePixelRatio'), profile: 'synthetic GitHub CLI fixture only',
    viewCaptures: shots, rendererErrors: errors,
    flows: ['D19: loading / failed / retry / verified empty', 'D17: repository pin, MCP authorization, and manual rule scan outcomes supersede their own attempts; departed page result ignored'],
  }, null, 2));
  writeFileSync(stateFile(dir), 'ui-audit');
  console.log('BETA_UI_EVIDENCE_PASSED: ' + shots.length + ' real renderer captures');
}
