import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild-wasm');
const tick = () => new Promise(resolve => setImmediate(resolve));
const noop = () => {};

function component(name, api = {}) {
  if (name === 'PartsHunterPane' && api.huntParts) {
    const reply = api.huntParts;
    api = { ...api, huntParts: async (input) => ({
      scope: { query: input.query, repoKey: input.repoKey }, ...await reply(input),
    }) };
  }
  let cursor = 0;
  const slots = [];
  const pending = [];
  const equal = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const React = {
    createElement(type, props, ...children) { return { type, props: { ...props, children } }; },
    Fragment: 'Fragment',
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useMemo(f, deps) {
      const i = cursor++;
      if (!slots[i] || !equal(slots[i].deps, deps)) slots[i] = { deps, value: f() };
      return slots[i].value;
    },
    useCallback(f, deps) { return React.useMemo(() => f, deps); },
    useEffect(f, deps) {
      const i = cursor++;
      if (!slots[i] || !equal(slots[i].deps, deps)) {
        pending.push(() => {
          slots[i]?.cleanup?.();
          slots[i] = { deps, cleanup: f() };
        });
      }
    },
  };
  const otherModules = new Proxy({}, { get: (_o, k) => String(k) });
  const filename = fileURLToPath(new URL('../../renderer/src/components/' + name + '.tsx', import.meta.url));
  const code = esbuild.transformSync(readFileSync(filename, 'utf8'), { loader: 'tsx', format: 'cjs', target: 'es2022' }).code;
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod, exports: mod.exports,
    require: id => id === 'react' ? React : otherModules,
    window: { workbenchAPI: api, addEventListener: noop, removeEventListener: noop },
    document: { activeElement: null, documentElement: { style: {} } }, Error, Date, URL, console, setTimeout,
  }, { filename });
  return {
    render(props) { cursor = 0; return mod.exports[name](props); },
    async effects() { while (pending.length) pending.shift()(); await tick(); },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

const nodes = e => !e || typeof e !== 'object' ? [] : Array.isArray(e) ? e.flatMap(nodes) : [e, ...nodes(e.props?.children)];
const text = e => e == null || typeof e === 'boolean' ? '' : Array.isArray(e) ? e.map(text).join(' ') : typeof e === 'object' ? text(e.props?.children) : String(e);
const button = (tree, label) => nodes(tree).find(e => e.props.label === label || (e.type === 'button' && text(e) === label));
const badgeLabels = tree => nodes(tree).filter(node => node.type === 'Badge').map(node => node.props.label);
const avoidBanners = tree => nodes(tree).filter(node => node.type === 'Banner' && node.props.title === '避坑提示');

const makeEntry = (overrides = {}) => ({
  fullName: 'owner/part',
  url: 'https://github.com/owner/part',
  description: 'desc',
  language: 'TypeScript',
  licenseName: 'MIT License',
  safeLicense: true,
  stance: 'avoid',
  tags: ['markdown'],
  note: 'SSR 会崩',
  adoptedInRepos: [],
  createdAt: '2026-12-19T00:00:00.000Z',
  updatedAt: '2026-12-19T00:00:00.000Z',
  ...overrides,
});

test('M3 parts hunter derives live catalog badges/caution and lets catalog edits override tags', async () => {
  let catalog = [makeEntry()];
  const saved = [];
  const api = {
    getPartsCatalog: async () => catalog,
    savePartCatalogItem: async (input) => {
      saved.push(input);
      const index = catalog.findIndex(entry => entry.fullName.toLowerCase() === input.fullName.toLowerCase());
      const existing = catalog[index];
      const next = {
        ...existing,
        stance: Object.hasOwn(input, 'stance') ? input.stance : existing.stance,
        note: Object.hasOwn(input, 'note') ? input.note : existing.note,
        tags: Object.hasOwn(input, 'tags') ? input.tags : existing.tags,
      };
      catalog = catalog.map((entry, i) => (i === index ? next : entry));
      return catalog;
    },
    huntParts: async () => ({
      mode: 'rule',
      effectiveQuery: 'part',
      truncated: false,
      items: [{
        fullName: 'owner/part',
        url: 'https://github.com/owner/part',
        description: 'desc',
        language: 'TypeScript',
        starsText: '1',
        safeLicense: true,
        activeRecently: true,
        alreadyStarred: false,
        starState: 'not-starred',
        difficulty: '低',
        fitReason: '规则说明',
        caution: 'SSR 会崩',
        catalogEntry: {
          fullName: 'owner/part',
          stance: 'avoid',
          note: 'SSR 会崩',
          tags: ['markdown'],
          adoptedInRepos: [],
        },
      }],
    }),
  };
  const view = component('PartsHunterPane', api);
  const props = { repos: [], onNotify: noop, onOpenUrl: noop, hasActiveModel: true };
  let tree = view.render(props);
  await view.effects();
  tree = view.render(props);
  const input = nodes(tree).find(node => node.props.label === '搜索开源配件');
  input.props.onChange('part');
  tree = view.render(props);
  button(tree, '找配件').props.onClick();
  await tick();
  tree = view.render(props);
  let body = text(tree);
  assert.ok(badgeLabels(tree).includes('已标淘汰 · 避坑'));
  assert.ok(avoidBanners(tree).some(node => node.props.description === 'SSR 会崩'));

  button(tree, '记为御用').props.onClick();
  await tick();
  tree = view.render(props);
  body = text(tree);
  assert.ok(badgeLabels(tree).includes('御用首选'));
  assert.equal(avoidBanners(tree).length, 0);
  assert.match(body, /我的配件库备注：\s*SSR 会崩/);

  button(tree, '标为避坑').props.onClick();
  await tick();
  tree = view.render(props);
  body = text(tree);
  assert.ok(badgeLabels(tree).includes('已标淘汰 · 避坑'));
  assert.ok(avoidBanners(tree).some(node => node.props.description === 'SSR 会崩'));

  const seg = nodes(tree).find(node => node.type === 'SegmentedControl' && node.props.label === '配件视图切换');
  seg.props.onChange('catalog');
  tree = view.render(props);
  button(tree, '编辑').props.onClick();
  tree = view.render(props);
  const tagInput = () => nodes(tree).find(node => node.props.label === '标签内容');
  assert.ok(tagInput());
  tagInput().props.onChange('react');
  tree = view.render(props);
  button(tree, '添加标签').props.onClick();
  tree = view.render(props);
  tagInput().props.onChange('REACT');
  tree = view.render(props);
  button(tree, '添加标签').props.onClick();
  tree = view.render(props);
  assert.match(text(tree), /这个标签已存在/);
  tagInput().props.onChange('');
  tree = view.render(props);
  button(tree, '保存配件').props.onClick();
  await tick();
  tree = view.render(props);
  const tagSave = saved.find(item => Array.isArray(item.tags));
  assert.deepEqual(Array.from(tagSave.tags), ['markdown', 'react']);
  assert.match(text(tree), /markdown\s+react/);
  assert.equal(text(tree).includes('暂无标签'), false);
});

test('M3 parts hunter shows AI score once and renders AI difficulty', async () => {
  const api = {
    getPartsCatalog: async () => [],
    huntParts: async () => ({
      mode: 'ai',
      providerName: 'Demo',
      effectiveQuery: 'part',
      truncated: false,
      items: [{
        fullName: 'owner/ai-part',
        url: 'https://github.com/owner/ai-part',
        description: 'desc',
        language: 'TypeScript',
        starsText: '2',
        safeLicense: true,
        activeRecently: true,
        alreadyStarred: false,
        starState: 'not-starred',
        difficulty: '高',
        fitScore: 88,
        fitReason: 'AI 适配说明',
        caution: '',
      }],
    }),
  };
  const view = component('PartsHunterPane', api);
  const props = { repos: [], onNotify: noop, onOpenUrl: noop, hasActiveModel: true };
  let tree = view.render(props);
  await view.effects();
  tree = view.render(props);
  nodes(tree).find(node => node.props.label === '搜索开源配件').props.onChange('part');
  tree = view.render(props);
  button(tree, 'AI 选型推荐').props.onClick();
  await tick();
  tree = view.render(props);
  const body = text(tree);
  assert.ok(badgeLabels(tree).includes('匹配 88'));
  assert.match(body, /难度\s+高/);
  assert.match(body, /AI 适配说明/);
  assert.equal(body.includes('AI 适配评分'), false);
});

test('M3.6 parts hunter keeps AI order, appends rule-only items and marks unevaluated by fitScore', async () => {
  const item = (fullName, fitScore) => ({
    fullName,
    url: `https://github.com/${fullName}`,
    description: `desc ${fullName}`,
    language: 'TypeScript',
    starsText: '2',
    safeLicense: true,
    activeRecently: true,
    alreadyStarred: false,
    starState: 'not-starred',
    difficulty: '低',
    fitReason: '适配说明',
    caution: '',
    ...(typeof fitScore === 'number' ? { fitScore } : {}),
  });
  const baseItems = [item('owner/a'), item('owner/z'), item('owner/b'), item('owner/x')];
  const aiItems = [item('owner/a', 80), item('owner/z'), item('owner/x', 90)];
  let calls = 0;
  const api = {
    getPartsCatalog: async () => [],
    huntParts: async (params) => {
      calls += 1;
      assert.equal(params.useAi, true);
      assert.equal(params.includeRuleBaseline, true, 'the managed task owns its initial rule search');
      return {
        mode: 'ai',
        ruleBaseline: { scope: { query: params.query, repoKey: params.repoKey },
          mode: 'rule', effectiveQuery: 'part', truncated: false, items: baseItems },
        providerName: 'Demo',
        effectiveQuery: 'part',
        truncated: false,
        evaluatedCount: 2,
        items: aiItems,
      };
    },
  };
  const view = component('PartsHunterPane', api);
  const props = { repos: [], onNotify: noop, onOpenUrl: noop, hasActiveModel: true };
  let tree = view.render(props);
  await view.effects();
  tree = view.render(props);
  nodes(tree).find(node => node.props.label === '搜索开源配件').props.onChange('part');
  tree = view.render(props);
  button(tree, 'AI 选型推荐').props.onClick();
  await tick();
  await tick();
  tree = view.render(props);
  assert.equal(calls, 1, 'rule preflight and AI scoring start within the same cancellable request');
  const cards = nodes(tree).filter(node => node.props?.['data-testid'] === 'parts-card');
  const titleOf = (card) => text(nodes(card).find(node => node.props?.className === 'wb-repo-title'));
  assert.deepEqual(cards.map(titleOf), ['owner/a', 'owner/z', 'owner/x', 'owner/b']);

  const cardA = text(cards[0]);
  assert.ok(badgeLabels(cards[0]).includes('匹配 80'));
  assert.equal(cardA.includes('未纳入本次 AI 评估'), false);
  const cardZ = text(cards[1]);
  assert.equal(badgeLabels(cards[1]).some(label => String(label).startsWith('匹配 ')), false);
  assert.match(cardZ, /未纳入本次 AI 评估/);
  const cardX = text(cards[2]);
  assert.ok(badgeLabels(cards[2]).includes('匹配 90'));
  assert.equal(cardX.includes('未纳入本次 AI 评估'), false, 'a scored item sunk after rule-only or avoid items must not be marked unevaluated');
  assert.match(cardX, /适配说明/);
  const cardB = text(cards[3]);
  assert.match(cardB, /未纳入本次 AI 评估/);
});

test('M3 review nits keep tab label clean, omit disabled star button and guard PatrolPane unmount', () => {
  const parts = readFileSync(fileURLToPath(new URL('../../renderer/src/components/PartsHunterPane.tsx', import.meta.url)), 'utf8');
  const patrol = readFileSync(fileURLToPath(new URL('../../renderer/src/components/PatrolPane.tsx', import.meta.url)), 'utf8');
  assert.equal(parts.includes('label="找配件 "'), false);
  assert.equal(parts.includes('只读 Beta：收藏未启用'), false);
  assert.match(parts, /<PartsViewTab value="find" testId="parts-tab-find">找配件<\/PartsViewTab>/);
  assert.match(patrol, /rejectMarkAvoid && rejectPromote/);
  assert.match(patrol, /const mountedRef = useRef\(true\)/);
  assert.match(patrol, /if \(!mountedRef\.current\) return;/);
});

test('Follow-up B R03 parts search shows no-model and current AI destination and input before either call', async () => {
  const calls = [];
  const view = component('PartsHunterPane', {
    getPartsCatalog: async () => [],
    huntParts: async input => { calls.push(input); return { mode: 'rule', items: [] }; },
  });
  const providers = [
    { id: 'api', kind: 'api', name: '回环模型', baseUrl: 'http://127.0.0.1:12345/v1?sample=hidden-marker',
      model: 'fixture-model', apiKeyMasked: 'DO-NOT-PRINT', hasKey: true },
    { id: 'cli', kind: 'cli', name: '本机替身', command: 'C:\\fixtures\\fixture-cli.exe', args: ['not-for-display'], hasKey: true },
  ];
  const props = { repos: [], onNotify: noop, onOpenUrl: noop, hasActiveModel: true, modelConfig: { activeId: 'api', providers } };
  let tree = view.render(props);
  await view.effects();
  tree = view.render(props);
  const notice = testId => nodes(tree).find(node => node.props?.['data-testid'] === testId);
  assert.match(text(notice('parts-rule-input-notice')), /GitHub.*不调用模型/);
  const cloud = text(notice('parts-ai-input-notice'));
  for (const field of ['回环模型', 'http://127.0.0.1:12345', 'fixture-model', '当前需求', '目标仓库',
    '依赖摘要', '避坑', '红线', '公开候选', '配件备注']) assert.ok(cloud.includes(field), field);
  assert.doesNotMatch(cloud, /hidden-marker|DO-NOT-PRINT/);
  assert.equal(calls.length, 0, 'information is visible before anything is sent');
  nodes(tree).find(n => n.props?.['data-testid'] === 'parts-query-input').props.onChange('找一个合成组件');
  tree = view.render(props);
  button(tree, '找配件').props.onClick();
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].useAi, false);
  assert.equal(Object.hasOwn(calls[0], 'providerId'), false);
  tree = view.render({ ...props, modelConfig: { activeId: 'cli', providers } });
  const local = text(notice('parts-ai-input-notice'));
  assert.match(local, /本机替身.*fixture-cli\.exe.*联网/);
  assert.doesNotMatch(local, /not-for-display/);
  button(tree, 'AI 选型推荐').props.onClick();
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].useAi, true);
  assert.equal(calls[1].providerId, 'cli', 'the disclosed provider is the one requested');
});
