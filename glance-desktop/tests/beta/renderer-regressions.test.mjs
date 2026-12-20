import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import { patrolPresentation } from '../../renderer/src/data-status.mjs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild-wasm'); // Already locked via the existing Astryx CLI.

// Exercise the checked-in TSX callbacks and JSX, not a second implementation of the UI.
// This host supplies deterministic hooks and in-memory IPC; it is not a browser/Windows test.
function component(name, api = {}) {
  if (name === 'PartsHunterPane' && api.huntParts) {
    const reply = api.huntParts;
    // Legacy fixtures supply result contents; the real IPC always echoes this scope.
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
  const globals = { patrolPresentation, SORT_OPTIONS: [], RepoCard: 'RepoCard',
    WorkspacePane: 'WorkspacePane', TopBar: 'TopBar', ASTRYX_THEMES: { neutral: { theme: {} } } };
  const otherModules = new Proxy(globals, { get: (o, k) => k in o ? o[k] : String(k) });
  const listeners = new Map();
  const localModuleCache = new Map();
  const localModuleIds = new Set(['./PatrolJobCard', './PatrolContractsView', './PatrolGuardrailsView', './patrol-ui', './patrol-policy-queue', './components/patrol-policy-queue']);
  const sandboxFor = (mod, fromFilename) => ({
    module: mod, exports: mod.exports,
    require: id => resolveRequire(id, fromFilename),
    window: { workbenchAPI: api, setInterval, clearInterval, setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout, addEventListener: (n, f) => listeners.set(n, f), removeEventListener: n => listeners.delete(n) },
    document: { activeElement: null, documentElement: { style: {} } }, Error, Date, console, setTimeout,
  });
  const resolveRequire = (id, fromFilename) => {
    if (id === 'react') return React;
    if (localModuleIds.has(id)) {
      const base = path.resolve(path.dirname(fromFilename), id);
      for (const candidate of [`${base}.tsx`, `${base}.ts`]) {
        if (!existsSync(candidate) || !statSync(candidate).isFile()) continue;
        if (localModuleCache.has(candidate)) return localModuleCache.get(candidate).exports;
        const localMod = { exports: {} };
        localModuleCache.set(candidate, localMod);
        const localCode = esbuild.transformSync(readFileSync(candidate, 'utf8'), {
          loader: candidate.endsWith('.tsx') ? 'tsx' : 'ts', format: 'cjs', target: 'es2022',
        }).code;
        vm.runInNewContext(localCode, sandboxFor(localMod, candidate), { filename: candidate });
        return localMod.exports;
      }
    }
    return otherModules;
  };
  const filename = fileURLToPath(new URL('../../renderer/src/' + (name === 'App' ? '' : 'components/') + name + '.tsx', import.meta.url));
  const code = esbuild.transformSync(readFileSync(filename, 'utf8'), { loader: 'tsx', format: 'cjs', target: 'es2022' }).code;
  const mod = { exports: {} };
  vm.runInNewContext(code, sandboxFor(mod, filename), { filename });
  return {
    render(props) { cursor = 0; return mod.exports[name](props); },
    async effects() { while (pending.length) pending.shift()(); await tick(); },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
    listeners,
    module: id => resolveRequire(id, filename),
  };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const nodes = e => !e || typeof e !== 'object' ? [] : Array.isArray(e) ? e.flatMap(nodes) : [e, ...nodes(e.props?.children)];
const text = e => e == null || typeof e === 'boolean' ? '' : Array.isArray(e) ? e.map(text).join(' ') : typeof e === 'object' ? text(e.props?.children) : String(e);
const noop = () => {};
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const inboxRows = tree => nodes(tree).filter(e => e.props.className?.includes('wb-inbox-item') && e.props.onClick);
const selectedRow = tree => inboxRows(tree).find(e => e.props.className.includes('is-current'));
const button = (tree, label) => nodes(tree).find(e => e.props.label === label || (e.type === 'button' && text(e) === label));
const response = id => ({
  review: { summary: 'summary-' + id, risks: [], suggestion: 'rule only', draftReply: '', verdict: 'changes', mode: 'rule' },
  detail: { kind: 'pr', files: [], repo: id, number: id === 'A' ? 1 : 2 },
});
async function inbox() {
  const waits = new Map();
  const notices = [];
  const api = {
    getAuditLog: async () => ({ items: [] }),
    reviewInboxItem: ({ repo }) => { const d = deferred(); waits.set(repo, d); return d.promise; },
  };
  const props = {
    source: {
      items: ['A', 'B'].map((id, i) => ({ id, title: id, kind: 'pr', repo: id, number: i + 1, url: 'https://example.invalid/' + id })),
      prCount: 2, issueCount: 0, totalCount: 2, returnedCount: 2,
    },
    sourceStatus: 'complete', sourceError: null, syncing: false,
    onOpenUrl: noop, onRefresh: async () => {},
    onNotify: (...args) => notices.push(args),
  };
  const view = component('InboxPane', api);
  view.render(props); await view.effects();
  return { view, props, waits, notices, api };
}

test('inbox keeps B details when A completes after B, and ignores old finally', async () => {
  const { view, props, waits } = await inbox();
  let tree = view.render(props);
  const a = inboxRows(tree)[0].props.onClick();
  tree = view.render(props);
  const b = inboxRows(tree)[1].props.onClick();
  waits.get('A').resolve(response('A')); await a;
  tree = view.render(props);
  assert.equal(text(selectedRow(tree)).includes('summary-A'), false);
  assert.ok(nodes(selectedRow(tree)).some(n => n.type === 'Skeleton'), 'B remains loading after old A completes');
  waits.get('B').resolve(response('B')); await b;
  assert.match(text(selectedRow(view.render(props))), /summary-B/);

  // A new pair resolves in the opposite order: the late old success cannot overwrite B.
  tree = view.render(props);
  const a2 = inboxRows(tree)[0].props.onClick();
  const b2 = inboxRows(tree)[1].props.onClick();
  waits.get('B').resolve(response('B')); await b2;
  waits.get('A').resolve(response('A')); await a2;
  const actual = text(selectedRow(view.render(props)));
  assert.match(actual, /summary-B/);
  assert.equal(actual.includes('summary-A'), false);
});

test('inbox clears A immediately, shows only current B failure, and ignores old errors', async () => {
  const { view, props, waits, notices } = await inbox();
  let tree = view.render(props);
  const a = inboxRows(tree)[0].props.onClick();
  waits.get('A').resolve(response('A')); await a;
  assert.match(text(selectedRow(view.render(props))), /summary-A/);
  tree = view.render(props);
  const b = inboxRows(tree)[1].props.onClick();
  assert.equal(text(selectedRow(view.render(props))).includes('summary-A'), false);
  waits.get('B').reject(new Error('B detail failed')); await b;
  const current = selectedRow(view.render(props));
  const failure = nodes(current).find(n => n.type === 'Banner');
  assert.equal(failure.props.title, '审片详情未加载');
  assert.equal(failure.props.description, 'B detail failed');
  assert.equal(text(current).includes('summary-A'), false);

  tree = view.render(props);
  const late = inboxRows(tree)[0].props.onClick();
  const latest = inboxRows(tree)[1].props.onClick();
  waits.get('B').resolve(response('B')); await latest;
  const before = notices.length;
  waits.get('A').reject(new Error('old A failed')); await late;
  assert.equal(notices.length, before);
  assert.match(text(selectedRow(view.render(props))), /summary-B/);
});

test('inbox unmount invalidates pending detail callbacks', async () => {
  const { view, props, waits, notices } = await inbox();
  const task = inboxRows(view.render(props))[0].props.onClick();
  view.unmount();
  waits.get('A').reject(new Error('late failure after close')); await task;
  assert.deepEqual(notices, []);
});

test('inbox refresh closes pending detail and mismatched result identity fails visibly', async () => {
  const { view, props, waits } = await inbox();
  const pending = inboxRows(view.render(props))[0].props.onClick();
  props.onRefresh = async () => {
    props.source = { items: [], totalCount: 0, returnedCount: 0, prCount: 0, issueCount: 0 };
    view.render(props);
  };
  await button(view.render(props), '刷新审片队列').props.onClick();
  await view.effects();
  waits.get('A').resolve(response('A')); await pending;
  assert.equal(selectedRow(view.render(props)), undefined);
  assert.equal(text(view.render(props)).includes('summary-A'), false);

  const newer = await inbox();
  const task = inboxRows(newer.view.render(newer.props))[1].props.onClick();
  newer.waits.get('B').resolve(response('A')); await task;
  const result = selectedRow(newer.view.render(newer.props));
  const error = nodes(result).find(n => n.type === 'Banner');
  assert.match(error.props.description, /当前条目不一致/);
  assert.equal(text(result).includes('summary-A'), false);
});

const repoProps = overrides => ({
  item: { title: 'fixture', key: 'repo:12', url: 'https://example.invalid/fixture', description: '', language: '', metaText: '' },
  meta: { localPath: '/synthetic/project' }, metaReady: true, onNotify: noop, onOpenUrl: noop, onSaveMeta: async () => {},
  isActiveUrl: false, listLayout: 'card', density: 'default', surfaceStyle: 'card', ...overrides,
});

test('folder and editor failures do not toast success; successful replies use accurate wording', async () => {
  for (const kind of ['folder-error', 'vscode-false', 'folder-reject', 'vscode-reject', 'success']) {
    const notices = [];
    const view = component('RepoCard', {
      openFolder: async () => { if (kind === 'folder-reject') throw new Error('folder rejected'); return kind === 'folder-error' ? 'path disappeared' : ''; },
      openInVSCode: async () => { if (kind === 'vscode-reject') throw new Error('editor rejected'); return kind !== 'vscode-false'; },
    });
    const tree = view.render(repoProps({ onNotify: (...args) => notices.push(args) }));
    const isFolder = kind.startsWith('folder');
    await button(tree, isFolder ? '打开本地目录' : '在 VS Code 中打开').props.onClick();
    if (kind === 'success') {
      assert.equal(notices.length, 1);
      assert.match(notices[0][0], /已请求 VS Code 打开/);
      assert.notEqual(notices[0][1], 'error');
    } else {
      assert.equal(notices.length, 1);
      assert.equal(notices[0][1], 'error');
      assert.equal(notices[0][0].startsWith('已打开'), false);
    }
  }
  const notices = [];
  const view = component('RepoCard', { openFolder: async () => '' });
  await button(view.render(repoProps({ onNotify: (...a) => notices.push(a) })), '打开本地目录').props.onClick();
  assert.match(notices[0][0], /已打开本地目录/);
});

test('nested input/button keys never navigate, while each card surface supports direct Enter and Space', () => {
  for (const [listLayout, surfaceStyle] of [['card', 'card'], ['card', 'flat'], ['compact', 'card']]) {
    const opened = [];
    const tree = component('RepoCard').render(repoProps({ listLayout, surfaceStyle, onOpenUrl: url => opened.push(url) }));
    const card = nodes(tree).find(n => n.props.onKeyDown);
    for (const key of [' ', 'Enter']) {
      let prevented = false;
      card.props.onKeyDown({ key, target: { tagName: 'INPUT' }, currentTarget: {}, preventDefault: () => { prevented = true; } });
      assert.equal(prevented, false);
      assert.deepEqual(opened, []);
    }
    for (const key of [' ', 'Enter']) {
      const target = {};
      let prevented = false;
      card.props.onKeyDown({ key, target, currentTarget: target, preventDefault: () => { prevented = true; } });
      assert.equal(prevented, true);
    }
    assert.equal(opened.length, 2);
  }
});

const workspaceProps = overrides => ({
  mode: 'split', sortBy: 'stars', stars: [], repos: [], events: [], featured: [], repoMeta: {}, activeTab: 'all',
  dataError: null, searchQuery: '', sourceStates: { repos: 'complete', stars: 'complete', activity: 'complete' },
  repoMetaPhase: 'ready', onRetry: noop,
  onOpenUrl: noop, onSaveMeta: async () => {}, onNotify: noop, searchInputRef: { current: null }, ...overrides,
});
const starred = (name, id, stars, starsText) => ({ fullName: name, id, stars, starsText, description: '', language: '', url: 'https://example.invalid/' + name });

test('star sorting uses raw integers across units and same displayed abbreviations', () => {
  const stars = [starred('big', '1', 12000, '1.2w'), starred('mid2', '2', 1199, '1.1k'), starred('small', '3', 950, '950'), starred('mid1', '4', 1101, '1.1k')];
  const tree = component('WorkspacePane').render(workspaceProps({ activeTab: 'stars', stars }));
  const actual = nodes(tree).filter(n => n.type === 'RepoCard').map(n => n.props.item.title);
  assert.deepEqual(actual, ['big', 'mid2', 'mid1', 'small']);
});

test('PR06 the Stars KPI selects the distinct starred list, not all owned repositories', () => {
  for (const mode of ['split', 'overview']) {
    const owned = { id: '9', name: 'owned-synthetic', stars: 8, description: '', language: '', url: 'https://example.invalid/owned', updatedText: '今天' };
    const selectedTab = [];
    const props = workspaceProps({ mode, overviewCols: 3, repos: [owned],
      stars: [starred('fixture/starred-only', '55', 11, '11')], onTabChange: tab => selectedTab.push(tab) });
    const view = component('WorkspacePane');
    const tree = view.render(props);
    const starKpi = nodes(tree).find(node => node.type === 'button' && node.props.className?.includes('wb-kpi-btn')
      && text(node).trim().endsWith('星标'));
    assert.ok(starKpi, 'Stars has a distinct visible KPI');
    starKpi.props.onClick();
    assert.equal(selectedTab.at(-1), 'stars', 'Stars KPI must not select all owned repositories');
    const active = view.render({ ...props, activeTab: selectedTab.at(-1) });
    assert.deepEqual(nodes(active).filter(n => n.type === 'RepoCard').map(n => n.props.item.title), ['fixture/starred-only']);
    view.unmount();
  }
});

test('known activity and search misses survive unrelated source errors in split and overview', () => {
  for (const mode of ['split', 'overview']) {
    const props = workspaceProps({
      mode, overviewCols: 2, activeTab: 'activity', dataError: '收件箱暂不可用',
      events: [{ repo: 'fixture/activity', action: '更新', url: 'https://example.invalid/activity', timeText: '刚刚' }],
    });
    const view = component('WorkspacePane');
    let tree = view.render(props);
    assert.ok(nodes(tree).some(n => n.type === 'button' && text(n).includes('fixture/activity')));
    assert.equal(nodes(tree).some(n => n.type === 'EmptyState' && /读取失败/.test(n.props.title)), false);
    tree = view.render({ ...props, searchQuery: 'nothing matches' });
    assert.ok(nodes(tree).some(n => n.type === 'EmptyState' && n.props.title === '暂无匹配动态'));
  }
});

const emptyState = tree => nodes(tree).find(n => n.type === 'EmptyState');
const sourceCases = [
  { activeTab: 'all', source: 'repos', empty: 'CLI 账号个人名下没有仓库', failed: '仓库读取失败', unknown: '仓库尚未完整核实', noMatch: '没有匹配的仓库或零件', status: '0 项' },
  { activeTab: 'stars', source: 'stars', empty: '当前账号没有星标仓库', failed: '星标读取失败', unknown: '星标尚未完整核实', noMatch: '没有匹配的仓库或零件', status: '0 项' },
  { activeTab: 'activity', source: 'activity', empty: '暂无 GitHub 动态', failed: '动态读取失败', unknown: '动态尚未完整核实', noMatch: '暂无匹配动态', status: '0 条动态' },
];

for (const { activeTab, source, empty, failed, unknown, noMatch, status } of sourceCases) {
  test(source + ' distinguishes confirmed zero, failed reads, incomplete zero and filtered zero independently', () => {
    for (const mode of ['split', 'overview']) {
      const otherSourceFailed = source === 'repos' ? 'activity' : 'repos';
      const props = workspaceProps({
        activeTab, mode, overviewCols: 2, dataError: '收件箱暂不可用',
        sourceStates: { repos: 'complete', stars: 'complete', activity: 'complete', [otherSourceFailed]: 'failed' },
        connectionNotice: { title: '无关来源不可用', message: '不会覆盖确证为空的数据源' },
      });
      const view = component('WorkspacePane');
      let tree = view.render(props);
      assert.equal(emptyState(tree).props.title, empty);
      assert.ok(nodes(tree).some(n => n.type === 'Banner' && n.props.status === 'warning' && n.props.title === '同步告警' && n.props.description === '收件箱暂不可用'));
      assert.ok(nodes(tree).some(n => n.props.className === 'wb-meta wb-source-status' && text(n) === status));
      assert.equal(emptyState(view.render({ ...props, searchQuery: 'filter' })).props.title, noMatch);

      const row = { id: '7', name: 'sample', url: 'https://example.invalid/sample', description: '', language: '', updatedText: '今天', isPrivate: false, stars: 1 };
      const data = source === 'activity' ? { events: [{ repo: 'sample/activity', action: '更新', url: row.url, timeText: '今天' }] }
        : source === 'stars' ? { stars: [starred('sample', '7', 1, '1')] } : { repos: [row] };
      tree = view.render({ ...props, ...data });
      assert.equal(emptyState(tree), undefined);
      assert.ok(nodes(tree).some(n => source === 'activity'
        ? n.type === 'button' && text(n).includes('sample/activity')
        : n.type === 'RepoCard' && n.props.item.title === 'sample'));
      assert.equal(emptyState(view.render({ ...props, ...data, searchQuery: 'nothing matches' })).props.title, noMatch);
      if (source === 'repos') {
        assert.equal(emptyState(view.render({ ...props, ...data, activeTab: 'private' })).props.title, noMatch);
      }

      const withStatus = state => view.render({
        ...props, connectionNotice: null, sourceStates: { ...props.sourceStates, [source]: state },
      });
      assert.equal(emptyState(withStatus('failed')).props.title, failed);
      for (const uncertain of ['stale', 'partial']) {
        tree = withStatus(uncertain);
        assert.equal(emptyState(tree).props.title, unknown);
        assert.equal(nodes(tree).some(n => n.props.className === 'wb-meta wb-source-status' && text(n) === status), false);
      }
      tree = withStatus('loading');
      assert.equal(emptyState(tree), undefined);
      assert.ok(nodes(tree).some(n => n.type === 'Skeleton'));
    }
  });
}

test('App preserves source-specific read results after aggregate failure, stale zero, and early repository payload', async () => {
  const snapshots = [
    { state: 'partial', repos: { items: [] }, stars: { items: [] }, activity: { featured: [], events: [] }, inboxError: '收件箱暂不可用' },
    { state: 'stale', repos: null, stars: { items: [], stale: true }, activity: { featured: [], events: [], truncated: true }, inboxError: '收件箱暂不可用' },
    { state: 'partial', repos: { items: [] }, stars: null, activity: null, inboxError: '收件箱暂不可用' },
  ];
  let request;
  let repoListener;
  const unsub = () => noop;
  const app = component('App', {
    loadDashboardData: async (_force, requestId) => {
      request = requestId;
      const snapshot = snapshots.shift();
      return { summary: null, inbox: null, connectionNotice: null, dataError: snapshot.inboxError, ...snapshot };
    },
    onDashboardRepos: fn => { repoListener = fn; return noop; }, onState: unsub, onFocusSearch: unsub,
    onToggleAppearance: unsub, requestState: noop, setRightHost: noop, getModelConfig: async () => null,
  });
  const currentProps = () => nodes(app.render()).find(n => n.type === 'WorkspacePane').props;
  const states = () => ({ ...currentProps().sourceStates });
  assert.deepEqual(states(), { repos: 'loading', stars: 'loading', activity: 'loading' });
  await app.effects();
  assert.deepEqual(states(), { repos: 'complete', stars: 'complete', activity: 'complete' });
  assert.match(currentProps().dataError, /收件箱暂不可用/);
  const refresh = () => nodes(app.render()).find(n => n.type === 'TopBar').props.onRefreshData();
  await refresh();
  assert.deepEqual(states(), { repos: 'failed', stars: 'stale', activity: 'partial' });
  await refresh();
  repoListener({ requestId: request - 1, data: { items: [], truncated: true } });
  assert.deepEqual(states(), { repos: 'complete', stars: 'failed', activity: 'failed' });
  repoListener({ requestId: request, data: { items: [], partial: true } });
  assert.deepEqual(states(), { repos: 'complete', stars: 'failed', activity: 'failed' }, 'late progressive event cannot mutate a committed snapshot');
});

test('App reports failed patrol settings reads without exposing internal error content', async () => {
  const unsub = () => noop;
  const view = component('App', {
    loadDashboardData: async () => ({ state: 'complete', repos: null, stars: null, activity: null, inbox: null }),
    onDashboardRepos: unsub, onState: unsub, onFocusSearch: unsub, onToggleAppearance: unsub,
    requestState: noop, setRightHost: noop,
    getModelConfig: async () => { throw new Error('internal settings details'); },
  });
  view.render(); await view.effects();
  let tree = view.render();
  assert.equal(nodes(tree).filter(n => n.props['data-testid'] === 'page-feedback').length, 0);
  nodes(tree).find(n => n.props.label === '工作台功能区').props.onChange('models');
  tree = view.render();
  assert.equal(nodes(tree).find(n => n.type === 'ModelSettingsPane').props.accessReadError, '本地巡检设置无法读取；原文件未改动。');
  assert.equal(text(tree).includes('internal settings details'), false);
});

test('PR05 D17 keeps one result, clears the prior attempt on retry and ignores results from a departed page', async () => {
  const waits = [];
  const unsub = () => noop;
  const view = component('App', {
    loadDashboardData: () => { const d = deferred(); waits.push(d); return d.promise; },
    onDashboardRepos: unsub, onState: unsub, onFocusSearch: unsub, onToggleAppearance: unsub,
    requestState: noop, setRightHost: noop, getRepoMeta: async () => ({}), getModelConfig: async () => null,
  });
  const snapshot = { state: 'complete', repos: { items: [] }, stars: { items: [] },
    activity: { events: [], featured: [] }, inbox: { items: [], prCount: 0, issueCount: 0 } };
  const find = type => nodes(view.render()).find(n => n.type === type);
  const nav = section => nodes(view.render()).find(n => n.props.label === '工作台功能区').props.onChange(section);
  const feedback = () => nodes(view.render()).filter(n => n.props['data-testid'] === 'page-feedback');
  view.render(); await view.effects();
  waits[0].resolve(snapshot); await tick();
  const failure = find('TopBar').props.onRefreshData();
  waits[1].resolve({ ...snapshot, state: 'failed', dataError: '模拟 CLI 尚未登录' }); await failure;
  assert.equal(feedback().length, 1);
  assert.equal(feedback()[0].props['data-kind'], 'error');
  assert.ok(nodes(feedback()).some(n => n.type === 'Banner' && n.props.title.includes('模拟 CLI 尚未登录')));
  const recovery = find('TopBar').props.onRefreshData();
  assert.deepEqual(feedback(), []);
  waits[2].resolve(snapshot); await recovery;
  assert.equal(feedback().length, 1);
  assert.equal(feedback()[0].props['data-kind'], 'info');
  assert.equal(text(feedback()).includes('模拟 CLI 尚未登录'), false);
  const detachedNotify = find('WorkspacePane').props.onNotify;
  const pending = find('TopBar').props.onRefreshData();
  nav('parts');
  nav('repos');
  detachedNotify('迟到的旧页面消息', 'error');
  waits[3].resolve(snapshot); await pending;
  assert.deepEqual(feedback(), [], 'leaving and reopening a page is still a new display scope');
  find('WorkspacePane').props.onNotify('本页的保存结果');
  assert.match(text(feedback()), /本页的保存结果/);
  view.unmount();
});

test('PR05 D17 retires only the restarted operation, preserves unrelated failures, and ignores superseded callbacks', async () => {
  const unsub = () => noop;
  const view = component('App', {
    loadDashboardData: async () => ({ state: 'complete', repos: { items: [] }, stars: { items: [] }, activity: null, inbox: null }),
    onDashboardRepos: unsub, onState: unsub, onFocusSearch: unsub, onToggleAppearance: unsub,
    requestState: noop, setRightHost: noop, getModelConfig: async () => null,
  });
  const tree = () => view.render();
  const notify = () => nodes(tree()).find(n => n.type === 'WorkspacePane').props.onNotify;
  const visible = () => nodes(tree()).find(n => n.props['data-testid'] === 'page-feedback');
  const error = () => nodes(visible()).find(n => n.type === 'Banner')?.props.title;
  view.render(); await view.effects();
  const firstA = notify().begin('pin:repo-a');
  firstA('旧的置顶已完成');
  assert.match(text(visible()), /旧的置顶已完成/);
  const firstB = notify().begin('repo-details:repo-b');
  firstB('另一仓库的备注保存失败', 'error');
  assert.equal(error(), '另一仓库的备注保存失败');
  const againA = notify().begin('pin:repo-a');
  assert.equal(error(), '另一仓库的备注保存失败', 'starting A must not clear a real B error');
  firstA('A 的旧结果不得回来', 'error');
  againA('A 本次失败', 'error');
  assert.equal(error(), 'A 本次失败');
  notify().begin('pin:repo-a')('A 已修复');
  assert.equal(error(), '另一仓库的备注保存失败', 'unrelated success must not swallow B');
  button(visible(), '关闭消息').props.onClick();
  assert.match(text(visible()), /A 已修复/);
  assert.equal(text(visible()).includes('旧的置顶已完成'), false);
  const goingAway = notify().begin('pin:repo-a');
  nodes(tree()).find(n => n.props.label === '工作台功能区').props.onChange('parts');
  goingAway('离开页面之后不显示完成');
  assert.equal(visible(), undefined);
  view.unmount();
});

test('PR05 D17 MCP 自检重试清除旧结果，成功和失败仅在自检区域展示', async () => {
  const results = [];
  const notifications = [];
  const view = component('ModelSettingsPane', {
    getOutboundMcpInfo: async () => ({ configSnippet: '{}' }),
    probeWorkbenchMcp: () => { const next = deferred(); results.push(next); return next.promise; },
  });
  const props = { config: { mcpAuthorizationStatus: 'off', providers: [] }, onConfigChange: noop, onNotify: (...args) => notifications.push(args) };
  const tree = () => view.render(props);
  const result = () => nodes(tree()).find(n => n.props['data-testid'] === 'outbound-mcp-probe-result');
  tree(); await view.effects();
  nodes(tree()).find(n => n.props.label === '接入方式切换').props.onChange('boundary');
  tree(); await view.effects();
  const start = () => button(tree(), '自检 MCP（12 工具）').props.onClick();
  start();
  results[0].resolve({ ok: true, latencyMs: 8, toolCount: 12, tools: [], diagnosticsOk: true });
  await tick();
  assert.ok(nodes(result()).some(n => n.props.label === '自检通过'));
  start();
  assert.equal(result(), undefined, 'a retry must not show the old success while pending');
  results[1].reject(new Error('isolated self-check failure')); await tick();
  assert.ok(nodes(result()).some(n => n.props.label === '自检失败'));
  assert.match(text(result()), /isolated self-check failure/);
  start();
  assert.equal(result(), undefined, 'a retry must also clear the old error');
  results[2].resolve({ ok: true, latencyMs: 9, toolCount: 12, tools: [], diagnosticsOk: true });
  await tick();
  assert.ok(nodes(result()).some(n => n.props.label === '自检通过'));
  assert.deepEqual(notifications, [], 'success and error are already shown at the probe control');
  view.unmount();
});

test('PR05 Patrol preserves a single historical AI result and routes only the configuration action without a model', async () => {
  const notes = [];
  const calls = [];
  const notices = [];
  const view = component('PatrolPane', {
    getPatrolWorkspace: async () => { throw new Error('synthetic memory read unavailable'); },
    generatePatrolJobs: async params => { calls.push(params); throw new Error('synthetic patrol save failure'); },
  });
  const report = { checkedAt: '2026-12-12T00:00:00Z', batchId: 'preserved-batch', findings: [],
    totalRepos: 1, openPrs: 0, openIssues: 0, urgentCount: 0, aiSummary: 'preserved legacy summary' };
  const props = { autoPatrolHours: 0, hasActiveModel: false, onOpenUrl: noop, onUpdateAutoPatrol: noop,
    onNotify: (...args) => notices.push(args), onOpenAccess: () => notes.push('setup'),
    dashboardSource: { batch: {}, report, error: null, pending: false },
  };
  const tree = () => view.render(props);
  const aiCard = () => nodes(tree()).filter(n => n.props['data-testid'] === 'patrol-ai-conclusion');
  tree(); await view.effects();
  assert.equal(aiCard().length, 1);
  assert.match(text(aiCard()), /preserved legacy summary/);
  assert.ok(nodes(tree()).some(n => n.type === 'Banner' && n.props.description === 'synthetic memory read unavailable'));
  assert.deepEqual(notices, [], 'memory read failure is shown only beside the actual workspace');
  assert.equal(button(tree(), 'AI 生成维护单'), undefined);
  assert.equal(button(tree(), '立即扫描（规则）').props.variant, 'primary');
  assert.equal(button(tree(), '配置 AI').props.variant, 'secondary');
  button(tree(), '配置 AI').props.onClick();
  assert.deepEqual(notes, ['setup']);
  assert.deepEqual(calls, []);
  await button(tree(), '立即扫描（规则）').props.onClick();
  assert.equal(calls[0].useAi, false);
  assert.ok(nodes(tree()).some(n => n.type === 'Banner' && n.props.title === '手动规则扫描未完成'));
  assert.equal(aiCard().length, 1);
  assert.ok(nodes(aiCard()).some(n => n.props.label === '历史 AI 结论'));
  view.unmount();
});

test('PR05 D19 distinguishes activity loading, verified empty, stale and failure in overview with local retry', () => {
  const view = component('WorkspacePane');
  let retried = 0;
  const event = { repo: 'synthetic/repo', action: 'Opened request', timeText: 'just now', url: 'https://github.com/synthetic/repo' };
  const render = (activity, extra = {}) => nodes(view.render(workspaceProps({
    mode: 'overview', overviewCols: 3, sourceStates: { repos: 'complete', stars: 'complete', activity },
    onRetry: () => { retried++; }, ...extra,
  }))).find(n => n.props['data-testid'] === 'overview-activity');
  assert.match(text(render('loading')), /正在读取 GitHub 动态/);
  assert.match(text(render('complete')), /暂无 GitHub 动态/);
  assert.equal(text(render('complete', { syncing: true })).includes('此次同步已成功'), false);
  const failure = render('failed');
  assert.equal(failure.props['data-state'], 'failed');
  assert.ok(nodes(failure).some(n => n.type === 'Banner' && n.props.title === 'GitHub 动态读取失败'));
  button(failure, '重试读取动态').props.onClick();
  assert.equal(retried, 1);
  assert.ok(nodes(render('stale', { events: [event] })).some(n => n.type === 'Banner' && n.props.title === '动态回源失败'));
  assert.match(text(render('stale', { events: [event] })), /Opened request/);
});

test('partial star count and command remain explicit without being joined into prose', () => {
  const tree = component('WorkspacePane').render(workspaceProps({
    activeTab: 'all',
    stars: Array.from({ length: 60 }, (_, i) => starred(`synthetic-${i}`, String(i + 1), 1, '1')),
    sourceStates: { repos: 'failed', stars: 'partial', activity: 'failed' },
    connectionNotice: { title: '未找到 CLI', message: '请先安装', command: 'winget install --id GitHub.cli -e' },
  }));
  assert.match(text(tree), /60\s*\+/);
  assert.match(text(tree), /近期星标（部分）/);
  const empty = nodes(tree).find(n => n.type === 'EmptyState');
  assert.equal(empty.props.description, '请先安装');
  const command = nodes(empty.props.actions).find(n => n.type === 'code');
  assert.equal(text(command), 'winget install --id GitHub.cli -e');
});

test('partial patrol state is visible even without a custom truncation warning', async () => {
  const view = component('PatrolPane', { runPatrol: async () => ({
    checkedAt: '2026-12-18T00:00:00Z', findings: [], totalRepos: 1, openPrs: 0, openIssues: 0, urgentCount: 0,
    truncated: true, returnedFindingsCount: 24, totalFindingsCount: 30,
  }) });
  const props = { onNotify: noop, onUpdateAutoPatrol: noop, onOpenUrl: noop, autoPatrolHours: 0 };
  view.render(props); await view.effects();
  const tree = view.render(props);
  const banner = nodes(tree).find(n => n.type === 'Banner' && n.props.title === '巡检只取得部分结果');
  assert.match(banner.props.description, /24.*30/);
});

test('patrol ignores older success and failure without clearing the current loading state', async () => {
  const a = deferred(), b = deferred();
  let calls = 0;
  const notices = [];
  const props = { onNotify: (...args) => notices.push(args), onUpdateAutoPatrol: noop, onOpenUrl: noop, autoPatrolHours: 0 };
  const view = component('PatrolPane', { runPatrol: () => (++calls === 1 ? a : b).promise });
  view.render(props); await view.effects();
  const current = button(view.render(props), '立即扫描（规则）').props.onClick();
  a.reject(new Error('old failure')); await tick();
  let tree = view.render(props);
  assert.equal(button(tree, '立即扫描（规则）').props.isLoading, true);
  assert.deepEqual(notices, []);
  b.resolve({ checkedAt: '2026-12-18T00:00:00Z', findings: [], totalRepos: 1, openPrs: 0, openIssues: 0, urgentCount: 0 });
  await current;
  tree = view.render(props);
  assert.equal(button(tree, '立即扫描（规则）').props.isLoading, false);
  assert.equal(nodes(tree).some(n => n.type === 'Banner' && n.props.title === '本次巡检失败'), false);
});

test('parts show unknown collection state and partial-source warning rather than implying not starred', async () => {
  const props = { repos: [], onNotify: noop, onOpenUrl: noop, hasActiveModel: false };
  const view = component('PartsHunterPane', { huntParts: async () => ({
    mode: 'rule', effectiveQuery: 'fixture', truncated: true, truncationWarning: '收藏清单仅取近期60项',
    items: [{ fullName: 'fixture/part', alreadyStarred: null, starState: 'unknown', starsText: '1', description: '', language: '', url: 'https://example.invalid' }],
  }) });
  let tree = view.render(props);
  await button(tree, 'Markdown 编辑器').props.onClick();
  tree = view.render(props);
  assert.match(text(tree), /收藏状态未完整核验/);
  const banner = nodes(tree).find(n => n.type === 'Banner');
  assert.equal(banner.props.description, '收藏清单仅取近期60项');
});

test('App keeps metadata editable after transient save failures and fails only on config read errors', async () => {
  const unsub = () => noop;
  let saves = 0;
  const app = component('App', {
    loadDashboardData: async () => ({
      state: 'complete', summary: { owner: 'sample', totalRepos: 1, publicCount: 1, privateCount: 0, recentStarsCount: 0 },
      repos: { items: [{ id: 1, name: 'repo', description: '', language: 'TypeScript', stars: 1, starsText: '1', updatedText: '刚刚', updatedAt: '2026-01-01T00:00:00Z', url: 'https://github.com/sample/repo', isPrivate: false, visibilityLabel: '公开' }] },
      stars: null, activity: null, inbox: null, inboxError: null,
    }),
    onDashboardRepos: unsub, onState: unsub, onFocusSearch: unsub, onToggleAppearance: unsub,
    requestState: noop, setRightHost: noop, getModelConfig: async () => null,
    getRepoMeta: async () => ({ 'repo:1': { note: 'old' } }),
    saveRepoMeta: async () => {
      saves += 1;
      if (saves === 1) throw new Error('temporary disk busy');
      if (saves === 2) throw new Error('CONFIG_READ_FAILED|damaged config');
      const err = new Error('code-only failure');
      err.code = 'CONFIG_READ_FAILED';
      throw err;
    },
  });
  for (let i = 0; i < 4; i += 1) { app.render(); await app.effects(); }
  const props = () => nodes(app.render()).find(n => n.type === 'WorkspacePane').props;
  assert.equal(props().repoMetaPhase, 'ready');
  await assert.rejects(props().onSaveMeta('repo:1', { note: 'draft' }), /temporary disk busy/);
  app.render();
  assert.equal(props().repoMetaPhase, 'ready');
  assert.match(props().repoMetaError, /temporary disk busy/);
  await assert.rejects(props().onSaveMeta('repo:1', { note: 'draft 2' }), /CONFIG_READ_FAILED\|damaged config/);
  app.render();
  assert.equal(props().repoMetaPhase, 'failed');
  assert.equal(props().repoMetaError, 'damaged config');
  props().onRetryRepoMeta();
  for (let i = 0; i < 3; i += 1) { app.render(); await app.effects(); }
  assert.equal(props().repoMetaPhase, 'ready');
  await assert.rejects(props().onSaveMeta('repo:1', { note: 'draft 3' }), /code-only failure/);
  app.render();
  assert.equal(props().repoMetaPhase, 'failed');
  assert.equal(props().repoMetaError, 'code-only failure');
});

test('App clears a previous summary when the next successful response omits it', async () => {
  const unsub = () => noop;
  let calls = 0;
  const app = component('App', {
    loadDashboardData: async () => {
      calls += 1;
      if (calls === 1) {
        return { state: 'complete', summary: { owner: 'stale-owner', totalRepos: 3 },
          repos: null, stars: null, activity: null, inbox: null, inboxError: null };
      }
      return { state: 'failed', dataError: '仓库暂不可用', summary: null,
        repos: null, stars: null, activity: null, inbox: null, inboxError: null };
    },
    onDashboardRepos: unsub, onState: unsub, onFocusSearch: unsub, onToggleAppearance: unsub,
    requestState: noop, setRightHost: noop, getModelConfig: async () => null,
  });
  for (let i = 0; i < 3; i += 1) { app.render(); await app.effects(); }
  assert.equal(nodes(app.render()).find(n => n.type === 'WorkspacePane').props.summary.owner, 'stale-owner');
  await nodes(app.render()).find(n => n.type === 'TopBar').props.onRefreshData();
  await tick();
  assert.equal(nodes(app.render()).find(n => n.type === 'WorkspacePane').props.summary, null);
});

test('App clears the previous summary when dashboard IPC rejects outright', async () => {
  const unsub = () => noop;
  let calls = 0;
  const app = component('App', {
    loadDashboardData: async () => {
      calls += 1;
      if (calls === 1) {
        return { state: 'complete', summary: { owner: 'stale-owner', totalRepos: 3 },
          repos: null, stars: null, activity: null, inbox: null, inboxError: null };
      }
      throw new Error('bridge crashed');
    },
    onDashboardRepos: unsub, onState: unsub, onFocusSearch: unsub, onToggleAppearance: unsub,
    requestState: noop, setRightHost: noop, getModelConfig: async () => null,
  });
  for (let i = 0; i < 3; i += 1) { app.render(); await app.effects(); }
  assert.equal(nodes(app.render()).find(n => n.type === 'WorkspacePane').props.summary.owner, 'stale-owner');
  await nodes(app.render()).find(n => n.type === 'TopBar').props.onRefreshData();
  await tick();
  const props = nodes(app.render()).find(n => n.type === 'WorkspacePane').props;
  assert.equal(props.summary, null);
  assert.match(props.dataError, /无法连接本地工作台服务/);
});

test('RepoCard closes its open editor when metadata becomes unavailable', async () => {
  const view = component('RepoCard', { openFolder: async () => '' });
  let tree = view.render(repoProps({ meta: {}, metaReady: true }));
  await button(tree, '备注与目录').props.onClick({ stopPropagation: noop });
  tree = view.render(repoProps({ meta: {}, metaReady: true }));
  assert.ok(nodes(tree).some(n => n.type === 'TextInput' && n.props.label === '项目中文备注'));
  view.render(repoProps({ meta: {}, metaReady: false }));
  await view.effects();
  tree = view.render(repoProps({ meta: {}, metaReady: false }));
  assert.equal(nodes(tree).some(n => n.type === 'TextInput' && n.props.label === '项目中文备注'), false);
});

test('parts and legacy preview ignore late responses after unmount', async () => {
  const partsDeferred = deferred();
  const parts = component('PartsHunterPane', { huntParts: () => partsDeferred.promise });
  const partsProps = { repos: [], onNotify: noop, onOpenUrl: noop };
  let partsTree = parts.render(partsProps);
  await parts.effects();
  const input = nodes(partsTree).find(n => n.props.label === '搜索开源配件');
  input.props.onChange('widget');
  partsTree = parts.render(partsProps);
  button(partsTree, '找配件').props.onClick();
  parts.unmount();
  partsDeferred.resolve({ mode: 'rule', effectiveQuery: 'widget', items: [{ fullName: 'late/part', starsText: '1', description: '', language: '', url: 'https://example.invalid' }], truncated: false });
  await tick();
  partsTree = parts.render(partsProps);
  assert.equal(text(partsTree).includes('late/part'), false);

  const legacyDeferred = deferred();
  const legacy = component('LegacyRepoRecovery', { previewLegacyRepoMeta: () => legacyDeferred.promise });
  const legacyProps = { onConfirm: async () => {} };
  let legacyTree = legacy.render(legacyProps);
  await legacy.effects();
  button(legacyTree, '预览旧备注').props.onClick();
  legacy.unmount();
  legacyDeferred.resolve({ revision: 'r1', owner: 'sample', candidates: [{ legacyKey: 'repo:late', repoKey: 'repo:9', repoName: 'late-repo', fields: {} }], skipped: [] });
  await tick();
  legacyTree = legacy.render(legacyProps);
  assert.equal(text(legacyTree).includes('late-repo'), false);
});

test('inbox has no dormant write UI and keyboard scrolling stays in an effect', () => {
  const inbox = readFileSync(new URL('../../renderer/src/components/InboxPane.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(inbox, /approveInboxItem|rejectInboxItem|只读 Beta：未启用写入|打回 \/ 留言/);
  assert.match(inbox, /return \(\) => \{ reviewRequest\.current\+\+; auditRequest\.current\+\+; \};/);
  assert.doesNotMatch(inbox, /workbenchAPI\.getInbox\(/, 'the App snapshot owns queue loads, not the pane');
  const workspace = readFileSync(new URL('../../renderer/src/components/WorkspacePane.tsx', import.meta.url), 'utf8');
  assert.match(workspace, /useEffect\(\(\) => \{\s*if \(kbdIndex < 0\) return;[\s\S]*?scrollIntoView\(\{ block: 'nearest' \}\)[\s\S]*?\}, \[kbdIndex\]\);/);
});

test('default and small typography retain the agreed minimums and narrow notices are not ellipsized', () => {
  const css = readFileSync(new URL('../../renderer/src/styles/app.css', import.meta.url), 'utf8');
  const scale = name => css.match(new RegExp('\\.wb-shell\\[data-font-scale="' + name + '"\\] \\{([^}]+)\\}'))?.[1];
  assert.match(scale('sm'), /--wb-size-kpi: 20px;/);
  assert.match(scale('sm'), /--wb-size-title: 14\.5px;/);
  assert.match(scale('sm'), /--wb-size-desc: 13px;/);
  assert.match(scale('sm'), /--wb-size-meta: 12px;/);
  assert.match(scale('md'), /--wb-size-kpi: 24px;/);
  assert.match(scale('md'), /--wb-size-title: 16px;/);
  assert.match(scale('md'), /--wb-size-desc: 14px;/);
  assert.match(scale('md'), /--wb-size-meta: 12px;/);
  assert.match(css, /\.wb-source-status \{[\s\S]*?white-space: normal;/);
  assert.match(css, /\.wb-connection-command \{[^}]*white-space: nowrap;[^}]*word-break: normal;/);
});

test('parts hunter keeps rule search explicit even when a model is active', () => {
  const view = component('PartsHunterPane', {});
  const tree = view.render({ repos: [], onNotify: noop, onOpenUrl: noop, hasActiveModel: true });
  const body = text(tree);
  assert.ok(button(tree, '找配件'));
  assert.ok(button(tree, 'AI 选型推荐'));
  assert.equal(nodes(tree).some((node) => node.type === 'Badge' && node.props.label === 'AI 选型增强'), false);
  assert.equal(body.includes('AI 将自动提炼英文关键词并评估适配度'), false);
  assert.equal(body.includes('默认规则检索公开仓库'), false);
});

test('patrol shows deleted provider wording, expired snooze, accurate KPI and opens repo links', async () => {
  const now = Date.now();
  const policy = {
    enabled: true,
    scopes: ['deps', 'bugfix'],
    cadenceDays: 7,
    preferredProviderId: 'p_deleted',
    autonomyLevel: 'L0',
    verifyCommands: ['npm test'],
    notes: '',
  };
  const rules = [
    { id: 'r-ignore', repoKey: 'repo:1', category: 'hygiene', fingerprint: '*', action: 'ignore', until: null, reason: '忽略规则', createdAt: new Date(now - 1000).toISOString() },
    { id: 'r-active', repoKey: 'repo:1', category: 'bugfix', fingerprint: 'fp-active', action: 'snooze', until: new Date(now + 86400000).toISOString(), reason: '暂缓中规则', createdAt: new Date(now - 1000).toISOString() },
    { id: 'r-expired', repoKey: 'repo:1', category: 'deps', fingerprint: 'fp-expired', action: 'snooze', until: new Date(now - 86400000).toISOString(), reason: '过期规则', createdAt: new Date(now - 1000).toISOString() },
  ];
  const job = {
    id: 'job-1',
    fingerprint: 'fp-1',
    repoKey: 'repo:1',
    repoName: 'alpha',
    category: 'hygiene',
    priority: 'P2',
    delta: 'new',
    title: '维护标题',
    rationale: '维护原因',
    assignedProviderId: 'p_deleted',
    assignedProviderName: null,
    status: 'ready',
    brief: { contextSummary: '', proposedSteps: [], guardrailsApplied: [], verifyCommands: [], handoffPrompt: '' },
    feedback: null,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };
  const workspace = {
    policies: { 'repo:1': policy },
    rules,
    guardrails: { global: [], byRepo: {} },
    jobs: [job],
    baselineCapturedAt: null,
  };
  const report = { checkedAt: '2026-12-18T00:00:00Z', findings: [], totalRepos: 1, openPrs: 0, openIssues: 0, urgentCount: 0 };
  const opened = [];
  const notices = [];
  const view = component('PatrolPane', {
    getPatrolWorkspace: async () => workspace,
    runPatrol: async () => report,
    generatePatrolJobs: async () => ({
      report,
      deltaSummary: { newCount: 0, recurringCount: 0, suppressedCount: 0, candidateCount: 0, managedRepoCount: 0, archivedSkippedCount: 0, baselineUpdated: true, baselineCapturedAt: '2026-12-18T00:00:00Z' },
      jobs: [job],
      aiUsed: false,
      providerName: null,
      aiError: null,
    }),
  });
  const props = {
    autoPatrolHours: 0,
    repos: [{ id: '1', name: 'alpha', url: 'https://github.com/a/b', language: 'TS', stars: 1, starsText: '1', updatedText: '', updatedDate: '', description: '', isPrivate: false, visibilityLabel: '公开' }],
    repoMeta: { 'repo:1': { status: 'active' } },
    providers: [{ id: 'p_new', name: 'New Engine' }],
    onOpenUrl: (url) => opened.push(url),
    onNotify: (...args) => notices.push(args),
    onUpdateAutoPatrol: noop,
  };
  view.render(props);
  await view.effects();
  let tree = view.render(props);
  assert.match(text(tree), /原指派引擎已删除（请重新指派）/);
  assert.equal(text(tree).includes('p_deleted'), false);
  const summaryStrip = nodes(tree).find((node) => node.props?.['data-testid'] === 'patrol-summary-strip');
  assert.ok(summaryStrip);
  assert.match(text(summaryStrip), /已降噪\s*0/);
  const repoButton = nodes(tree).find((node) => node.type === 'button' && text(node).includes('alpha'));
  assert.ok(repoButton);
  repoButton.props.onClick();
  assert.deepEqual(opened, ['https://github.com/a/b']);

  notices.length = 0;
  await button(tree, '立即扫描（规则）').props.onClick();
  await tick();
  tree = view.render(props);
  assert.ok(notices.some(([message]) => message.includes('尚无已开启托管契约')));
  assert.equal(notices.some(([message]) => message.includes('已按规则完成扫描并生成维护工单')), false);

  let seg = nodes(tree).find((node) => node.type === 'SegmentedControl' && node.props.label === '巡检视图切换');
  seg.props.onChange('contracts');
  tree = view.render(props);
  assert.match(text(tree), /原指派引擎已删除，请重新选择/);
  assert.ok(nodes(tree).some((node) => node.type === 'select' && node.props.value === '__missing__'));

  seg = nodes(tree).find((node) => node.type === 'SegmentedControl' && node.props.label === '巡检视图切换');
  seg.props.onChange('guardrails');
  tree = view.render(props);
  const guardrailText = text(tree);
  assert.match(guardrailText, /已忽略此类提醒/);
  const badgeLabels = nodes(tree).filter((node) => node.type === 'Badge').map((node) => node.props.label);
  assert.ok(badgeLabels.includes('永久忽略'));
  assert.ok(badgeLabels.includes('暂缓中'));
  assert.ok(badgeLabels.includes('已到期'));
});

test('patrol keeps generated jobs and accurate toast when workspace starts null', async () => {
  const job = {
    id: 'job-null', fingerprint: 'fp-null', repoKey: 'repo:1', repoName: 'alpha', category: 'hygiene', priority: 'P2', delta: 'new',
    title: '空工作区工单', rationale: '原因', assignedProviderId: null, assignedProviderName: null, status: 'ready',
    brief: { contextSummary: '', proposedSteps: [], guardrailsApplied: [], verifyCommands: [], handoffPrompt: '' }, feedback: null,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  const report = { checkedAt: '2026-12-18T00:00:00Z', findings: [], totalRepos: 1, openPrs: 0, openIssues: 0, urgentCount: 0 };
  const notices = [];
  const view = component('PatrolPane', {
    getPatrolWorkspace: async () => null,
    runPatrol: async () => report,
    generatePatrolJobs: async () => ({
      report,
      deltaSummary: { newCount: 0, recurringCount: 0, suppressedCount: 0, candidateCount: 0, managedRepoCount: 0, archivedSkippedCount: 0, baselineUpdated: true, baselineCapturedAt: '2026-12-18T00:00:00Z' },
      jobs: [job], aiUsed: false, providerName: null, aiError: null,
    }),
  });
  const props = { autoPatrolHours: 0, repos: [], onOpenUrl: noop, onNotify: (...args) => notices.push(args), onUpdateAutoPatrol: noop };
  view.render(props);
  await view.effects();
  let tree = view.render(props);
  await button(tree, '立即扫描（规则）').props.onClick();
  await tick();
  tree = view.render(props);
  assert.match(text(tree), /空工作区工单/);
  assert.ok(notices.some(([message]) => message.includes('尚无已开启托管契约')));
});

test('patrol policy saves serialize and rapid scope chips keep both changes', async () => {
  const workspace = {
    policies: { 'repo:1': { enabled: true, scopes: ['deps'], cadenceDays: 7, preferredProviderId: null, autonomyLevel: 'L0', verifyCommands: [], notes: '' } },
    rules: [], guardrails: { global: [], byRepo: {} }, jobs: [], baselineCapturedAt: null,
  };
  const calls = [];
  const pending = [];
  const view = component('PatrolPane', {
    getPatrolWorkspace: async () => workspace,
    runPatrol: async () => ({ checkedAt: '2026-12-18T00:00:00Z', findings: [], totalRepos: 1, openPrs: 0, openIssues: 0, urgentCount: 0 }),
    savePatrolPolicy: (repoKey, patch) => {
      calls.push({ repoKey, patch });
      const d = deferred();
      pending.push(d);
      return d.promise;
    },
  });
  const props = {
    autoPatrolHours: 0,
    repos: [{ id: '1', name: 'alpha', url: 'https://github.com/a/b', language: 'TS', stars: 1, starsText: '1', updatedText: '', updatedDate: '', description: '', isPrivate: false, visibilityLabel: '公开' }],
    repoMeta: { 'repo:1': { status: 'active' } },
    providers: [],
    onOpenUrl: noop,
    onNotify: noop,
    onUpdateAutoPatrol: noop,
  };
  view.render(props);
  await view.effects();
  let tree = view.render(props);
  const seg = nodes(tree).find((node) => node.type === 'SegmentedControl' && node.props.label === '巡检视图切换');
  seg.props.onChange('contracts');
  tree = view.render(props);
  const chip = (label) => nodes(tree).find((node) => node.type === 'button' && text(node).trim() === label);
  chip('修Bug').props.onClick();
  await tick();
  tree = view.render(props);
  chip('功能').props.onClick();
  await tick();
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].patch)), { setScope: { scope: 'bugfix', enabled: true } });
  pending[0].resolve({ 'repo:1': { ...workspace.policies['repo:1'], scopes: ['deps', 'bugfix'] } });
  await tick();
  await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1].patch)), { setScope: { scope: 'feature', enabled: true } });
  tree = view.render(props);
  assert.equal(chip('功能').props['aria-pressed'], true, 'the earlier save reply cannot roll back the newer queued intent');
  pending[1].resolve({ 'repo:1': { ...workspace.policies['repo:1'], scopes: ['deps', 'bugfix', 'feature'] } });
  await tick();
  tree = view.render(props);
  const active = nodes(tree)
    .filter((node) => node.type === 'button' && ['修Bug', '功能'].includes(text(node).trim()))
    .map((node) => node.props['aria-pressed']);
  assert.deepEqual(active, [true, true]);
});

test('patrol dismiss keeps saved rules visible when the job update fails', async () => {
  const now = Date.now();
  const rules = [{ id: 'r1', repoKey: 'repo:1', category: 'hygiene', fingerprint: '*', action: 'snooze', until: new Date(now + 7 * 86400000).toISOString(), reason: '暂缓 7 天', createdAt: new Date(now).toISOString() }];
  const job = {
    id: 'job-dismiss', fingerprint: 'fp-dismiss', repoKey: 'repo:1', repoName: 'alpha', category: 'hygiene', priority: 'P2', delta: 'new',
    title: '暂缓工单', rationale: '原因', assignedProviderId: null, assignedProviderName: null, status: 'ready',
    brief: { contextSummary: '', proposedSteps: [], guardrailsApplied: [], verifyCommands: [], handoffPrompt: '' }, feedback: null,
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
  };
  const view = component('PatrolPane', {
    getPatrolWorkspace: async () => ({ policies: {}, rules: [], guardrails: { global: [], byRepo: {} }, jobs: [job], baselineCapturedAt: null }),
    runPatrol: async () => ({ checkedAt: '2026-12-18T00:00:00Z', findings: [], totalRepos: 1, openPrs: 0, openIssues: 0, urgentCount: 0 }),
    savePatrolRule: async () => rules,
    updateMaintenanceJob: async () => { throw new Error('JOB_UPDATE_FAILED|工单更新失败'); },
  });
  const props = { autoPatrolHours: 0, repos: [], onOpenUrl: noop, onNotify: noop, onUpdateAutoPatrol: noop };
  view.render(props);
  await view.effects();
  let tree = view.render(props);
  const moreBtn = nodes(tree).find((node) => node.props?.['data-testid'] === 'patrol-job-more-btn');
  assert.ok(moreBtn, 'more actions trigger should be rendered on active job card');
  moreBtn.props.onClick();
  tree = view.render(props);
  button(tree, '暂缓 7 天').props.onClick();
  await tick();
  await tick();
  tree = view.render(props);
  const seg = nodes(tree).find((node) => node.type === 'SegmentedControl' && node.props.label === '巡检视图切换');
  seg.props.onChange('guardrails');
  tree = view.render(props);
  assert.match(text(tree), /已忽略 \/ 暂缓提醒（\s*1\s*）/);
  assert.match(text(tree), /暂缓 7 天/);
});

test('patrol merged job card keeps active actions and history-only terminal feedback', async () => {
  const now = Date.now();
  const base = {
    repoKey: 'repo:1', repoName: 'alpha', category: 'hygiene', priority: 'P2', delta: 'new', rationale: '原因',
    assignedProviderId: null, assignedProviderName: null,
    brief: { contextSummary: '', proposedSteps: [], guardrailsApplied: [], verifyCommands: [], handoffPrompt: '' },
    feedback: null, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
  };
  const activeJob = { ...base, id: 'job-active', fingerprint: 'fp-active', title: '待处理工单', status: 'ready' };
  const historyJob = {
    ...base, id: 'job-history', fingerprint: 'fp-history', title: '历史工单', status: 'rejected',
    feedback: { note: '旧原因', at: new Date(now).toISOString() },
  };
  const view = component('PatrolPane', {
    getPatrolWorkspace: async () => ({
      policies: {}, rules: [], guardrails: { global: [], byRepo: {} }, jobs: [activeJob, historyJob], baselineCapturedAt: null,
    }),
    runPatrol: async () => ({ checkedAt: '2026-12-18T00:00:00Z', findings: [], totalRepos: 1, openPrs: 0, openIssues: 0, urgentCount: 0 }),
  });
  const props = { autoPatrolHours: 0, repos: [], onOpenUrl: noop, onNotify: noop, onUpdateAutoPatrol: noop };
  view.render(props);
  await view.effects();
  let tree = view.render(props);
  const activeCard = nodes(tree).find((node) => node.props?.['data-testid'] === 'patrol-job-card');
  assert.ok(activeCard);
  assert.ok(nodes(activeCard).some((node) => node.props.label === '标记完成'));
  assert.equal(nodes(activeCard).some((node) => node.type === 'Badge' && node.props.label === '已打回'), false);
  const historyTab = nodes(tree).find((node) => node.props?.['data-testid'] === 'patrol-jobs-history-tab');
  assert.ok(historyTab);
  historyTab.props.onClick();
  tree = view.render(props);
  const historyCard = nodes(tree).find((node) => node.props?.['data-testid'] === 'patrol-history-job-card');
  assert.ok(historyCard);
  assert.ok(nodes(historyCard).some((node) => node.type === 'Badge' && node.props.label === '已打回'));
  assert.equal(nodes(historyCard).some((node) => node.props.label === '标记完成'), false);
  assert.equal(nodes(historyCard).some((node) => node.props.label === '打回' || node.props.label === '打回 / 记红线'), false);
  assert.equal(nodes(historyCard).some((node) => node.props['data-testid'] === 'patrol-job-feedback-note'), true);
});

test('model settings strips Electron IPC prefix and ignores late results after unmount', async () => {
  const notices = [];
  const config = {
    activeId: null,
    providers: [],
    presets: { deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' } },
    dailyLimit: 40,
    callsToday: 0,
    autoPatrolHours: 24,
    storagePath: '',
    readError: null,
  };
  const errorView = component('ModelSettingsPane', {
    saveModelProvider: async () => {
      throw new Error("Error invoking remote method 'workbench:save-model-provider': Error: MODEL_CONFIG_FAILED|Base URL 仅允许 https://");
    },
  });
  let tree = errorView.render({ config, onConfigChange: noop, onNotify: (...args) => notices.push(args) });
  await button(tree, '保存云端模型').props.onClick();
  await tick();
  assert.equal(notices.at(-1)[0], 'Base URL 仅允许 https://');
  assert.equal(notices.at(-1)[1], 'error');

  const d = deferred();
  const configs = [];
  const lateNotices = [];
  const view = component('ModelSettingsPane', { saveModelProvider: () => d.promise });
  tree = view.render({ config, onConfigChange: (value) => configs.push(value), onNotify: (...args) => lateNotices.push(args) });
  await view.effects();
  button(tree, '保存云端模型').props.onClick();
  view.unmount();
  d.resolve({ ...config, activeId: 'p1' });
  await tick();
  assert.equal(configs.length, 0);
  assert.equal(lateNotices.length, 0);
});

test('App shares one snapshot across the inbox badge, inbox rows, repository list and patrol, and ignores out-of-order refreshes', async () => {
  const waits = [];
  let repoListener;
  const unsub = () => noop;
  const view = component('App', {
    loadDashboardData: (_force, requestId) => { const d = deferred(); waits.push({ ...d, requestId }); return d.promise; },
    onDashboardRepos: fn => { repoListener = fn; return noop; },
    onState: unsub, onFocusSearch: unsub, onToggleAppearance: unsub,
    requestState: noop, setRightHost: noop, getRepoMeta: async () => ({}), getModelConfig: async () => null,
  });
  const nav = (value) => nodes(view.render()).find(n => n.props.label === '工作台功能区').props.onChange(value);
  const section = name => nodes(view.render()).find(n => n.type === name).props;
  const badge = () => nodes(view.render()).find(n => n.props.value === 'inbox' && n.props.label === '审片').props['data-badge'];
  const repo = id => ({ id: String(id), name: 'synthetic-' + id });
  const snapshot = ids => {
    const items = ids.map(id => ({ id: String(id), title: 'test-' + id, kind: 'pr' }));
    return { repos: { items: ids.map(repo) }, summary: { totalRepos: ids.length }, stars: { items: [] },
      activity: { featured: [], events: [] }, inbox: { items, prCount: items.length, issueCount: 0,
        totalCount: items.length, returnedCount: items.length },
      patrol: { totalRepos: ids.length, openPrs: items.length }, state: 'complete', dataError: null, inboxError: null };
  };
  view.render(); await view.effects();
  repoListener({ requestId: waits[0].requestId, data: { items: [repo(1)] } });
  assert.equal(section('WorkspacePane').repos[0].id, '1', 'first repository group can appear before auxiliary sources');
  waits[0].resolve(snapshot([1])); await tick();
  assert.equal(badge(), '1');
  nav('inbox');
  assert.equal(section('InboxPane').source.items[0].id, '1');
  const first = section('InboxPane').onRefresh();
  const second = section('TopBar').onRefreshData();
  repoListener({ requestId: waits[2].requestId, data: { items: [repo(2), repo(3)] } });
  assert.equal(section('InboxPane').source.items[0].id, '1', 'no mixed snapshot during refresh');
  assert.equal(badge(), '1');
  waits[2].resolve(snapshot([2, 3])); await second;
  waits[1].resolve(snapshot([9])); await first;
  assert.equal(badge(), '2');
  assert.deepEqual(section('InboxPane').source.items.map(row => row.id), ['2', '3']);
  nav('patrol');
  assert.equal(section('PatrolPane').dashboardSource.report.openPrs, 2);
  nav('parts');
  assert.deepEqual(section('PartsHunterPane').repos.map(row => row.id), ['2', '3']);
  nav('repos');
  assert.deepEqual(section('WorkspacePane').repos.map(row => row.id), ['2', '3']);
  repoListener({ requestId: waits[2].requestId, data: { items: [repo(9)] } });
  assert.deepEqual(section('WorkspacePane').repos.map(row => row.id), ['2', '3'], 'late IPC cannot modify the committed batch');
});

test('PR04 policy queue remembers order across views and does not send queued edits after account stop', async () => {
  const { createPatrolPolicyQueue } = component('App').module('./components/patrol-policy-queue');
  const calls = [];
  const queue = createPatrolPolicyQueue((id, patch) => {
    const d = deferred(); calls.push({ ...d, id, patch }); return d.promise;
  });
  const id = 'repo:1010';
  const fromFirstView = [];
  const first = queue.subscribe(() => fromFirstView.push(queue.snapshot()[id]?.cadenceDays));
  const a = queue.enqueue(id, { cadenceDays: 14 });
  const b = queue.enqueue(id, { cadenceDays: 30 });
  first();
  const fromSecondView = [];
  queue.subscribe(() => fromSecondView.push(queue.snapshot()[id]?.cadenceDays));
  assert.equal(queue.snapshot()[id].cadenceDays, 30);
  const c = queue.enqueue(id, { cadenceDays: 0 });
  await tick();
  assert.deepEqual(calls.map(x => x.patch.cadenceDays), [14]);
  for (const [index, value] of [14, 30, 0].entries()) {
    calls[index].resolve({ [id]: { cadenceDays: value, scopes: [], enabled: true } });
    await tick();
    assert.equal(queue.snapshot()[id]?.cadenceDays, 0);
  }
  assert.deepEqual(await Promise.all([a, b, c]), [true, true, true]);
  assert.deepEqual(calls.map(x => x.patch.cadenceDays), [14, 30, 0]);
  assert.deepEqual(fromFirstView, [14, 30]);
  assert.ok(fromSecondView.every(value => value === 0));

  const outstanding = queue.enqueue(id, { cadenceDays: 14 });
  const whoMustNotWrite = queue.enqueue(id, { cadenceDays: 7 });
  await tick();
  queue.stop();
  calls[3].resolve({ [id]: { cadenceDays: 14, scopes: [], enabled: true } });
  assert.deepEqual(await Promise.all([outstanding, whoMustNotWrite]), [false, false]);
  assert.equal(calls.length, 4);
  assert.equal(queue.snapshot()[id], undefined);
});

test('PR06 the global review badge counts mixed pending PR and Issue items, then clears only at verified zero', async () => {
  const unsub = () => noop;
  const snapshot = count => ({
    state: 'complete', repos: { items: [] }, stars: { items: [] }, activity: { featured: [], events: [] },
    inbox: { items: count ? [{ id: 'p', kind: 'pr' }, { id: 'i', kind: 'issue' }] : [],
      prCount: count ? 1 : 0, issueCount: count ? 1 : 0, totalCount: count },
  });
  const view = component('App', { loadDashboardData: async force => snapshot(force ? 0 : 2),
    onDashboardRepos: unsub, onState: unsub, onFocusSearch: unsub, onToggleAppearance: unsub, requestState: noop,
    setRightHost: noop, getModelConfig: async () => null });
  const badge = () => nodes(view.render()).find(n => n.props.value === 'inbox' && n.props.label === '审片').props['data-badge'];
  view.render(); await view.effects();
  assert.equal(badge(), '2', 'the global badge counts both pending kinds');
  await nodes(view.render()).find(n => n.type === 'TopBar').props.onRefreshData();
  assert.equal(badge(), undefined);
  view.unmount();
});

test('PR06 visible Patrol findings retain 24 rows before more are requested', async () => {
  const view = component('PatrolPane', {});
  const report = { checkedAt: '2026-12-12T00:00:00Z', batchId: 'fixture', stale: false, urgentCount: 1,
    openPrs: 0, openIssues: 0, totalRepos: 30, findings: Array.from({ length: 30 }, (_, i) => ({
      id: 'rule-' + i, title: 'rule-' + i, repo: 'r-' + i, reason: 'synthetic finding', repoUrl: 'https://example.invalid/r',
      priority: i ? 'P1' : 'P0',
    })),
  };
  const props = { autoPatrolHours: 0, onOpenUrl: noop, onUpdateAutoPatrol: noop, onNotify: noop,
    dashboardSource: { batch: {}, report, error: null, pending: false },
  };
  const tree = () => view.render(props);
  const count = () => nodes(tree()).filter(n => n.props['data-testid'] === 'patrol-raw-finding').length;
  tree(); await view.effects();
  assert.equal(count(), 24, 'the first visible findings page preserves the intended 24 rows');
  button(tree(), '显示更多发现（已显示 24 / 30）').props.onClick();
  assert.equal(count(), 30);
  view.unmount();
});

test('PR06 a cached Patrol snapshot cannot become a fresh healthy result', () => {
  const report = { stale: true, truncated: false, staleError: 'synthetic offline', findings: [] };
  const presented = patrolPresentation(report, false, null);
  assert.equal(presented.state, 'stale', 'older rule output must not be treated as present health');
  assert.match(presented.description, /synthetic offline/);
  assert.equal(patrolPresentation({ ...report, stale: false }, false, null).state, 'complete');
});

test('PR04 scheduled scan commits one dashboard batch and cannot be undone by a late foreground reply', async () => {
  const waits = [];
  let onScheduled;
  const unsub = () => noop;
  const view = component('App', {
    loadDashboardData: () => { const d = deferred(); waits.push(d); return d.promise; },
    onDashboardRepos: unsub, onScheduledDashboard: fn => { onScheduled = fn; return noop; },
    onState: unsub, onFocusSearch: unsub, onToggleAppearance: unsub,
    requestState: noop, setRightHost: noop, getRepoMeta: async () => ({}), getModelConfig: async () => null,
  });
  const section = name => nodes(view.render()).find(n => n.type === name).props;
  const nav = (value) => nodes(view.render()).find(n => n.props.label === '工作台功能区').props.onChange(value);
  const badge = () => nodes(view.render()).find(n => n.props.value === 'inbox' && n.props.label === '审片').props['data-badge'];
  const snap = (batchSequence, count) => ({
    batchSequence, repos: { items: Array.from({ length: count }, (_, i) => ({ id: String(i + 1), name: 'synthetic-' + i })) },
    summary: { totalRepos: count }, stars: { items: [] }, activity: { featured: [], events: [] },
    inbox: { items: Array.from({ length: count }, (_, i) => ({ id: String(i + 1), title: 'synthetic-' + i, kind: 'pr' })),
      prCount: count, issueCount: 0, totalCount: count }, patrol: { totalRepos: count, openPrs: count },
    state: 'complete', dataError: null, inboxError: null,
  });
  view.render(); await view.effects();
  waits[0].resolve(snap(1, 1)); await tick();
  const olderForeground = section('TopBar').onRefreshData();
  onScheduled(snap(3, 3)); await tick();
  assert.equal(badge(), '3');
  nav('patrol');
  assert.equal(section('PatrolPane').dashboardSource.report.totalRepos, 3);
  waits[1].resolve(snap(2, 2)); await olderForeground;
  onScheduled(snap(1, 1)); await tick();
  assert.equal(badge(), '3');
  assert.equal(section('PatrolPane').dashboardSource.report.totalRepos, 3);
  nav('repos');
  assert.equal(section('WorkspacePane').repos.length, 3);
  const newerForeground = section('TopBar').onRefreshData();
  waits[2].resolve(snap(4, 4)); await newerForeground;
  assert.equal(badge(), '4');
  assert.equal(section('WorkspacePane').repos.length, 4);
  const interruptedForeground = section('TopBar').onRefreshData();
  onScheduled(snap(6, 6)); await tick();
  waits[3].reject(new Error('synthetic delayed IPC failure'));
  await interruptedForeground;
  assert.equal(badge(), '6');
  assert.equal(section('WorkspacePane').repos.length, 6, 'a late IPC failure without a batch number cannot discard the confirmed scheduled batch');
});

test('inbox distinguishes verified empty, filter empty, history, partial, and failed', async () => {
  const { view, props } = await inbox();
  const state = overrides => nodes(view.render({ ...props, ...overrides })).find(n => n.type === 'EmptyState');
  const empty = { items: [], totalCount: 0, returnedCount: 0, prCount: 0, issueCount: 0 };
  assert.equal(state({ source: empty }).props.title, '当前没有待审 PR 或 Issue');
  assert.match(state({ source: { ...empty, stale: true }, sourceStatus: 'stale' }).props.title, /未能确认/);
  assert.match(state({ source: { ...empty, partial: true }, sourceStatus: 'partial' }).props.title, /未能确认/);
  assert.match(state({ source: null, sourceStatus: 'failed' }).props.title, /加载失败/);
  nodes(view.render(props)).find(n => n.props.label === '审片类型筛选').props.onChange('issue');
  assert.equal(state({}).props.title, '当前筛选没有匹配条目');
});

test('parts never attaches a delayed result, error or restored page draft to a changed query or target', async () => {
  const waits = [];
  const notices = [];
  const fields = { targetRepoKey: 'repo:1', query: 'old', result: null };
  const view = component('PartsHunterPane', { huntParts: input => {
    const d = deferred(); waits.push({ ...d, input }); return d.promise;
  } });
  const props = {
    repos: [{ id: '1', name: 'Old Repo' }, { id: '2', name: 'New Repo' }],
    onPaneStateChange: patch => Object.assign(fields, patch),
    onOpenUrl: noop, onNotify: (...args) => notices.push(args),
  };
  const render = (overrides = {}) => view.render({ ...props, ...overrides, paneState: { ...fields } });
  const target = tree => nodes(tree).find(n => n.props['data-testid'] === 'parts-repo-select');
  const input = tree => nodes(tree).find(n => n.props.label === '搜索开源配件');
  const candidate = name => ({ fullName: name, description: 'synthetic', url: 'https://github.com/test/part' });
  const answer = (term, item) => ({ mode: 'rule', effectiveQuery: term, items: [candidate(item)] });
  render(); await view.effects();
  const old = button(render(), '找配件').props.onClick();
  target(render()).props.onChange({ target: { value: 'repo:2' } });
  input(render()).props.onChange('new');
  const fresh = button(render(), '找配件').props.onClick();
  waits[1].resolve(answer('new', 'test/new')); await fresh;
  waits[0].reject(new Error('delayed old failure')); await old;
  assert.deepEqual(waits.map(({ input }) => [input.query, input.repoKey]), [['old', 'repo:1'], ['new', 'repo:2']]);
  assert.match(text(render()), /New Repo.*test\/new/);
  assert.deepEqual(notices, []);
  input(render()).props.onChange('changed without search');
  assert.doesNotMatch(text(render()), /test\/new/);
  const mismatch = button(render(), '找配件').props.onClick();
  waits[2].resolve({ ...answer('old', 'test/wrong'), scope: { query: 'old', repoKey: 'repo:1' } });
  await mismatch;
  assert.doesNotMatch(text(render()), /test\/wrong/);
  assert.match(nodes(render()).find(n => n.type === 'EmptyState').props.description, /不一致/);
  await button(render({ repos: [] }), '找配件').props.onClick();
  assert.equal(waits.length, 3, 'unavailable target cannot turn into a global search');
});

test('a pending refresh never promotes a previous empty repository, star or activity list to a new confirmed zero', () => {
  for (const mode of ['split', 'overview']) {
    for (const activeTab of ['all', 'public', 'private', 'stars', 'activity']) {
      const props = workspaceProps({ mode, activeTab, syncing: true });
      const view = component('WorkspacePane');
      const tree = view.render(props);
      const pane = nodes(tree).find(n => n.props['data-testid'] === 'beta-first-sync');
      const empty = nodes(pane).find(n => n.type === 'EmptyState');
      assert.equal(pane.props['data-state'], 'loading', `${mode}/${activeTab}`);
      assert.match(empty.props.description, /上次.*本次.*未确认/);
      assert.doesNotMatch(`${empty.props.title}${empty.props.description}`, /本次已成功|当前账号没有|个人名下没有|暂无 GitHub/);
      assert.equal(nodes(view.render({ ...props, syncing: false })).find(n => n.props['data-testid'] === 'beta-first-sync').props['data-state'], 'empty');
    }
  }
});

test('a manual patrol failure cannot describe a newly committed healthy global snapshot as failed', async () => {
  const report = { checkedAt: '2026-12-19T04:03:00Z', findings: [], totalRepos: 1, openPrs: 0, openIssues: 0, urgentCount: 0 };
  const first = { patrol: report };
  const second = { patrol: { ...report, checkedAt: '2026-12-19T04:04:00Z' } };
  const props = {
    autoPatrolHours: 0, onNotify: noop, onOpenUrl: noop, onUpdateAutoPatrol: noop,
    dashboardSource: { batch: first, report, error: null, pending: false },
    onGenerate: async () => { throw new Error('synthetic scan could not read its source'); },
  };
  const view = component('PatrolPane');
  view.render(props); await view.effects();
  await button(view.render(props), '立即扫描（规则）').props.onClick();
  assert.ok(nodes(view.render(props)).some(n => n.props.description === 'synthetic scan could not read its source'), 'the failed action is visible before recovery');
  const recovered = view.render({ ...props, dashboardSource: { batch: second, report: second.patrol, error: null, pending: false } });
  assert.equal(nodes(recovered).some(n => typeof n.props.description === 'string' && /synthetic scan could not read its source/.test(n.props.description)), false);
  assert.equal(nodes(recovered).some(n => n.props.title === '本次巡检失败'), false);
});


test('PR04 each visible task cancels only its own ID, and the other remains after a completion', async () => {
  const sent = [];
  const view = component('AiEngineBar', { cancelAiRun: async id => { sent.push(id); return { cancelled: true, count: 1 }; } });
  const run = (id, providerName) => ({ id, providerName, providerKind: 'cli', taskLabel: id, stepLabel: 'working', startedAt: new Date().toISOString(), status: 'running' });
  const a = run('task-a', 'first');
  const b = run('task-b', 'second');
  const activity = (runs) => ({ activeRun: runs.at(-1) || null, activeRuns: runs, latestTrace: null });
  const props = { aiActivity: activity([a,b]), onNotify: noop, config: null };
  view.render(props); await view.effects();
  let tree = view.render(props);
  assert.equal(nodes(tree).filter(n => n.props['data-testid'] === 'ai-activity-banner').length, 2);
  const banner = nodes(tree).find(n => n.props['data-run-id'] === 'task-a');
  assert.match(text(banner), /first/);
  await button(banner, '取消').props.onClick();
  assert.deepEqual(sent, ['task-a']);
  tree = view.render({ ...props, aiActivity: activity([b]) });
  assert.equal(nodes(tree).some(n => n.props['data-run-id'] === 'task-a'), false);
  assert.match(text(nodes(tree).find(n => n.props['data-run-id'] === 'task-b')), /second/);
  view.unmount();
});

test('PR04 closing the process drawer during detail read permits a fresh list on reopening', async () => {
  const pending = deferred();
  let listReads = 0;
  const make = (id) => ({ id, taskType: 'patrol_plan', taskLabel: id, status: 'ok',
    startedAt: '2026-12-19T01:00:00Z', finishedAt: '2026-12-19T01:00:01Z', durationMs: 1000 });
  const view = component('AiEngineBar', {
    getAiTraces: async () => ({ items: [make(++listReads === 1 ? 'original-record' : 'new-record')], parseErrorCount: 0 }),
    getAiTraceDetail: () => pending.promise,
  });
  const props = { config: null, aiActivity: { activeRun: null, activeRuns: [], latestTrace: null } };
  view.render(props); await view.effects();
  button(view.render(props), '过程记录').props.onClick();
  view.render(props); await view.effects();
  const detail = nodes(view.render(props)).find(n => n.props['data-testid'] === 'ai-trace-item').props.onClick();
  assert.match(text(view.render(props)), /正在读取调用详情/);
  button(view.render(props), '关闭').props.onClick();
  view.render(props); await view.effects();
  button(view.render(props), '过程记录').props.onClick();
  view.render(props); await view.effects();
  assert.match(text(view.render(props)), /new-record/);
  pending.resolve(make('late-record')); await detail; await tick();
  assert.match(text(view.render(props)), /new-record/);
  assert.doesNotMatch(text(view.render(props)), /正在读取调用详情|late-record/);
  view.unmount();
});

test('PR04 raw rule findings remain available without model or managed workspace and precede job stages', async () => {
  const findings = Array.from({ length: 30 }, (_, i) => ({
    id: 'finding-' + i, title: 'Raw finding ' + i, priority: i ? 'P1' : 'P0',
    repo: 'fixture', reason: 'synthetic', targetUrl: 'https://github.com/test/fixture',
  }));
  const report = { batchId: 'new-scan', checkedAt: '2026-12-19T01:00:01Z', findings, totalRepos: 1 };
  const view = component('PatrolPane', {
    getPatrolWorkspace: async () => ({
      policies: {}, rules: [], guardrails: { global: [], byRepo: {} }, jobs: [],
      jobCounts: { ready: 2, dispatched: 3, accepted: 5 },
    }),
  });
  const props = {
    hasActiveModel: false, autoPatrolHours: 0, onNotify: noop, onOpenUrl: noop, onUpdateAutoPatrol: noop,
    dashboardSource: { batch: { patrol: report }, report, error: null, pending: false },
  };
  view.render(props); await view.effects();
  let tree = view.render(props);
  assert.match(text(tree), /规则巡检发现.*Raw finding 0/);
  assert.match(text(tree), /待派发\s+2.*已派发\s+3.*已完成\s+5/);
  assert.ok(text(tree).indexOf('规则巡检发现') < text(tree).indexOf('待派发'));
  assert.equal(nodes(tree).filter(n => n.props['data-testid'] === 'patrol-raw-finding').length, 24);
  button(tree, '显示更多发现（已显示 24 / 30）').props.onClick();
  tree = view.render(props);
  assert.equal(nodes(tree).filter(n => n.props['data-testid'] === 'patrol-raw-finding').length, 30);
  assert.match(text(tree), /Raw finding 29/);
});

test('PR04 an AI result retained when returning to Patrol is marked historical if the active scan changed', async () => {
  const older = { batchId: 'older-scan', checkedAt: '2026-12-18T01:00:01Z', findings: [], totalRepos: 1 };
  const newer = { ...older, batchId: 'newer-scan', checkedAt: '2026-12-18T01:30:01Z' };
  const view = component('PatrolPane');
  const ai = { generatedAt: '2026-12-18T01:00:18Z', report: older, aiSummary: 'kept output', providerName: 'fixture' };
  const props = { hasActiveModel: false, autoPatrolHours: 0, onNotify: noop, onOpenUrl: noop, onUpdateAutoPatrol: noop, latestAiResult: ai };
  const inspect = report => nodes(view.render({ ...props, dashboardSource: { report, batch: {}, error: null, pending: false } }));
  const card = inspect(newer).find(n => n.props['data-testid'] === 'patrol-ai-conclusion');
  assert.match(text(card), /生成时间.*扫描批次.*older-scan.*kept output/);
  assert.ok(nodes(card).some(n => n.props.label === '历史 AI 结论'));
  assert.ok(inspect(older).some(n => n.props.label === '本次 AI 结论'));
});

const followupContractRepo = { id: '201', name: 'followup-contract', description: '' };
const followupContractKey = 'repo:201';
const contractTestProps = {
  autoPatrolHours: 0, repos: [followupContractRepo], providers: [], onNotify: noop, onUpdateAutoPatrol: noop, onOpenUrl: noop,
  dashboardSource: { batch: null, report: null, error: null, pending: false },
};
const openContracts = async (view, extraProps = {}) => {
  const props = { ...contractTestProps, ...extraProps };
  view.render(props);
  await view.effects();
  nodes(view.render(props)).find(node => node.type === 'SegmentedControl' && node.props.label === '巡检视图切换').props.onChange('contracts');
  let tree = view.render(props);
  const configure = nodes(tree).find(node => node.type === 'Button' && node.props.label === '配置');
  if (configure) configure.props.onClick();
  return () => view.render(props);
};
const contractField = (tree, id) => nodes(tree).find(node => node.props['data-contract-field'] === id);
const cadenceControl = tree => nodes(tree).find(node => node.type === 'select' && nodes(node).some(item => item.props.value === '30'));
const verifyControl = tree => nodes(tree).find(node => node.type === 'TextInput' && node.props.label.startsWith('验收命令'));
const pressContract = (tree, label) => nodes(tree).find(node => node.type === 'Button' && node.props.label === label).props.onClick();
const followupMemory = require('../../account-memory.js');

for (const failure of ['enabled', 'cadenceDays', null]) {
  test(`R05 field receipt and single retry survive remount: ${failure ?? 'all succeeded'}`, async t => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(path.join(tmpdir(), 'wb-contract-fields-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const user = '61';
    const calls = [];
    const first = deferred();
    const memoryState = () => followupMemory.readAccountMemory(dir, user);
    const policy = () => memoryState().policies.byRepo[followupContractKey];
    const api = {
      getPatrolWorkspace: async () => followupMemory.publicWorkspaceSnapshot(memoryState()),
      savePatrolPolicy: async (key, patch) => {
        calls.push({ ...patch });
        if (calls.length === 1) await first.promise;
        if (calls.length <= 2 && failure && (Object.hasOwn(patch, failure) ||
            (failure === 'enabled' && Object.hasOwn(patch, 'toggleEnabled')))) {
          throw new Error('合成写入暂不可用');
        }
        return followupMemory.savePatrolPolicy(dir, user, key, patch);
      },
    };
    const view = component('PatrolPane', api);
    const queue = view.module('./patrol-policy-queue').createPatrolPolicyQueue(api.savePatrolPolicy);
    const render = await openContracts(view, { policyQueue: queue });
    pressContract(render(), '开启维护');
    cadenceControl(render()).props.onChange({ target: { value: '14' } });
    await tick();
    assert.equal(calls.length, 1, 'same repo edits are still serialized');
    view.unmount();
    const remounted = component('PatrolPane', api);
    const recovered = await openContracts(remounted, { policyQueue: queue });
    first.resolve();
    await tick();
    await tick();
    assert.equal(policy().enabled, failure !== 'enabled');
    assert.equal(policy().cadenceDays, failure === 'cadenceDays' ? 7 : 14);
    if (failure) {
      assert.match(text(recovered()), /部分字段未确认/);
      const bad = contractField(recovered(), failure);
      assert.match(text(bad), /合成写入暂不可用/);
      const good = contractField(recovered(), failure === 'enabled' ? 'cadenceDays' : 'enabled');
      assert.match(text(good), /已保存/);
      pressContract(bad, '仅重试此项');
      await tick();
      assert.equal(calls.length, 3);
      assert.deepEqual(Object.keys(calls[2]), [failure], 'retry writes only the failed field and uses an explicit desired value');
      assert.equal(policy().enabled, true);
      assert.equal(policy().cadenceDays, 14);
      assert.doesNotMatch(text(recovered()), /部分字段未确认|合成写入暂不可用/);
    } else {
      assert.match(text(contractField(recovered(), 'enabled')), /已保存/);
      assert.match(text(contractField(recovered(), 'cadenceDays')), /已保存/);
      assert.doesNotMatch(text(recovered()), /部分字段未确认|合成写入暂不可用/);
    }
  });
}

test('R06 slow successful save acknowledges exactly the submitted verify edit; newer and retyped drafts survive', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(path.join(tmpdir(), 'wb-contract-drafts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const user = '61';
  followupMemory.savePatrolPolicy(dir, user, followupContractKey, { enabled: true });
  const calls = [];
  const memoryState = () => followupMemory.readAccountMemory(dir, user);
  const commands = () => memoryState().policies.byRepo[followupContractKey].verifyCommands;
  const api = {
    getPatrolWorkspace: async () => followupMemory.publicWorkspaceSnapshot(memoryState()),
    savePatrolPolicy: (key, patch) => {
      const saved = followupMemory.savePatrolPolicy(dir, user, key, patch);
      const gate = deferred();
      calls.push(gate);
      return gate.promise.then(() => saved);
    },
  };
  const view = component('PatrolPane', api);
  const queue = view.module('./patrol-policy-queue').createPatrolPolicyQueue(api.savePatrolPolicy);
  const render = await openContracts(view, { policyQueue: queue });
  verifyControl(render()).props.onChange('npm test');
  pressContract(render(), '保存验收命令');
  await tick();
  assert.deepEqual(commands(), ['npm test']);
  verifyControl(render()).props.onChange('npm run lint');
  calls[0].resolve();
  await tick();
  assert.equal(verifyControl(render()).props.value, 'npm run lint');
  pressContract(render(), '保存验收命令');
  await tick();
  assert.deepEqual(commands(), ['npm run lint']);
  verifyControl(render()).props.onChange('npm test');
  verifyControl(render()).props.onChange('npm run lint');
  calls[1].resolve();
  await tick();
  assert.match(text(render()), /未提交草稿/, 'retyping the same value produces a new edit version');
  pressContract(render(), '保存验收命令');
  await tick();
  calls[2].resolve();
  await tick();
  assert.equal(verifyControl(render()).props.value, 'npm run lint');
  assert.doesNotMatch(text(render()), /未提交草稿/, 'normal no-new-edit success clears the submitted draft');
});

test('R05 a repeated scope patch is idempotent and cannot undo unrelated scope changes', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(path.join(tmpdir(), 'wb-contract-scope-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const user = '61';
  const save = patch => followupMemory.savePatrolPolicy(dir, user, followupContractKey, patch);
  save({ setScope: { scope: 'bugfix', enabled: true } });
  save({ setScope: { scope: 'feature', enabled: true } });
  const again = save({ setScope: { scope: 'bugfix', enabled: true } });
  assert.deepEqual(again[followupContractKey].scopes, ['deps', 'hygiene', 'bugfix', 'feature']);
  const removed = save({ setScope: { scope: 'bugfix', enabled: false } });
  assert.deepEqual(removed[followupContractKey].scopes, ['deps', 'hygiene', 'feature']);
  assert.throws(() => save({ setScope: { scope: 'bugfix', enabled: true }, toggleScope: 'feature' }), /维护范围设置参数无效/);
});

test('S01 the real catalog form submits exactly edited fields, preserving original per-field values', async () => {
  const fullName = 'synthetic/s01-form-fields';
  const original = {
    fullName, url: 'https://github.com/' + fullName, description: 'do not submit',
    language: 'TypeScript', licenseName: 'MIT', safeLicense: true, adoptedInRepos: ['repo:777'],
    stance: 'watch', note: 'original note', tags: ['old-tag'],
  };
  const sent = [];
  const view = component('PartsHunterPane', {
    getPartsCatalog: async () => [original],
    savePartCatalogItem: async input => { sent.push(JSON.parse(JSON.stringify(input))); return [original]; },
  });
  const props = { repos: [], onNotify: noop, onOpenUrl: noop };
  const render = () => view.render(props);
  const open = () => button(render(), '编辑').props.onClick();
  const save = () => button(render(), '保存配件').props.onClick();
  const textField = label => nodes(render()).find(node =>
    ['TextInput', 'TextArea'].includes(node.type) && node.props.label.startsWith(label));
  const stance = () => nodes(render()).find(node => node.type === 'select' && node.props['aria-label'] === '配件库定位');
  render();
  await view.effects();
  nodes(render()).find(node => node.type === 'SegmentedControl' && node.props.label === '配件视图切换').props.onChange('catalog');
  render();
  await view.effects();
  open();
  save();
  await tick();
  assert.deepEqual(sent, [], 'unmodified form performs no write');

  open();
  textField('配件备注').props.onChange('note only');
  save();
  await tick();
  assert.deepEqual(sent[0], { fullName, note: 'note only', expectedFields: { note: 'original note' } });

  open();
  stance().props.onChange({ target: { value: 'preferred' } });
  textField('标签内容').props.onChange('new-tag');
  save();
  await tick();
  assert.deepEqual(sent[1], { fullName, stance: 'preferred', tags: ['old-tag', 'new-tag'],
    expectedFields: { stance: 'watch', tags: ['old-tag'] } });
  assert.equal(sent.length, 2);
});

test('S02 multiline input preserves old blank lines and break bytes on a punctuation edit', async () => {
  const fullName = 'synthetic/s02-mixed-line-endings';
  const original = { fullName, url: 'https://github.com/' + fullName, description: '', language: '', licenseName: '',
    safeLicense: false, adoptedInRepos: [], stance: 'watch', tags: ['existing'], note: 'first\r\n\r\nsecond\nthird\rfourth' };
  const sent = [];
  const view = component('PartsHunterPane', {
    getPartsCatalog: async () => [original],
    savePartCatalogItem: async input => { sent.push(JSON.parse(JSON.stringify(input))); return [original]; },
  });
  const props = { repos: [], onNotify: noop, onOpenUrl: noop };
  const render = () => view.render(props);
  const field = () => nodes(render()).find(node => node.type === 'TextArea' && node.props.label === '配件备注');
  render();
  await view.effects();
  nodes(render()).find(node => node.type === 'SegmentedControl' && node.props.label === '配件视图切换').props.onChange('catalog');
  render();
  await view.effects();
  button(render(), '编辑').props.onClick();
  const expectedDisplay = 'first\n\nsecond\nthird\nfourth';
  assert.equal(field()?.props.value, expectedDisplay, 'the editor displays every line and blank line using browser newlines');
  button(render(), '保存配件').props.onClick();
  await tick();
  assert.deepEqual(sent, [], 'opening and saving without changes does not send normalized line breaks');

  button(render(), '编辑').props.onClick();
  field().props.onChange(expectedDisplay + '!\nnew line');
  button(render(), '保存配件').props.onClick();
  await tick();
  assert.deepEqual(sent, [{
    fullName, expectedFields: { note: original.note }, note: original.note + '!\nnew line',
  }], 'only the note is sent; older separators persist and the newly entered line uses LF');
});

test('S03 tag form treats new and existing commas and spaces literally, and leaves note bytes out of the patch', async () => {
  const fullName = 'synthetic/s03-literal-tag-form';
  const original = { fullName, url: 'https://github.com/' + fullName, description: '', language: '',
    licenseName: '', safeLicense: false, adoptedInRepos: [], stance: 'watch',
    note: 'first\r\nsecond', tags: ['dark mode', 'client,server'] };
  const sent = [];
  const view = component('PartsHunterPane', {
    getPartsCatalog: async () => [original],
    savePartCatalogItem: async input => { sent.push(JSON.parse(JSON.stringify(input))); return [original]; },
  });
  const props = { repos: [], onNotify: noop, onOpenUrl: noop };
  const render = () => view.render(props);
  const tagInput = () => nodes(render()).find(node => node.type === 'TextArea' && node.props.label === '标签内容');
  render();
  await view.effects();
  nodes(render()).find(node => node.type === 'SegmentedControl' && node.props.label === '配件视图切换').props.onChange('catalog');
  render();
  await view.effects();
  button(render(), '编辑').props.onClick();
  tagInput().props.onChange('DARK MODE');
  button(render(), '保存配件').props.onClick();
  await tick();
  assert.match(text(render()), /这个标签已存在/);
  assert.equal(tagInput().props.value, 'DARK MODE', 'rejected duplicate retains its draft');
  assert.deepEqual(sent, []);

  tagInput().props.onChange('client, web mode');
  // Save also applies a valid pending tag if the user did not click the
  // optional draft-only Add button first. It is still exactly one literal tag.
  button(render(), '保存配件').props.onClick();
  await tick();
  assert.deepEqual(sent, [{
    fullName, tags: ['dark mode', 'client,server', 'client, web mode'],
    expectedFields: { tags: ['dark mode', 'client,server'] },
  }]);
  assert.equal(original.note, 'first\r\nsecond');

  button(render(), '编辑').props.onClick();
  tagInput().props.onChange('pending tag');
  nodes(render()).find(node => node.props['aria-label'] === '编辑标签 client,server').props.onClick();
  assert.equal(tagInput().props.value, 'client,server');
  button(render(), '保存配件').props.onClick();
  await tick();
  assert.deepEqual(sent[1], {
    fullName, tags: ['dark mode', 'client,server', 'pending tag'],
    expectedFields: { tags: ['dark mode', 'client,server'] },
  }, 'selecting another tag does not silently discard a valid already typed tag');
});

test('S04 retyping the submitted value is a newer draft version rather than an invitation to close the editor', async () => {
  const fullName = 'synthetic/s04-same-text-new-version';
  const original = { fullName, url: 'https://github.com/' + fullName, description: '', language: '', licenseName: '',
    safeLicense: false, adoptedInRepos: [], stance: 'watch', tags: [], note: 'original',
    createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z' };
  const response = deferred();
  const sent = [];
  const view = component('PartsHunterPane', {
    getPartsCatalog: async () => [original],
    savePartCatalogItem: async input => { sent.push(JSON.parse(JSON.stringify(input))); return response.promise; },
  });
  const props = { repos: [], onNotify: noop, onOpenUrl: noop };
  const render = () => view.render(props);
  const note = () => nodes(render()).find(node => node.type === 'TextArea' && node.props.label === '配件备注');
  render();
  await view.effects();
  nodes(render()).find(node => node.type === 'SegmentedControl' && node.props.label === '配件视图切换').props.onChange('catalog');
  render(); await view.effects();
  button(render(), '编辑').props.onClick();
  note().props.onChange('typed');
  button(render(), '保存配件').props.onClick();
  assert.deepEqual(sent, [{ fullName, note: 'typed', expectedFields: { note: 'original' } }]);
  note().props.onChange('a newer intermediate value');
  note().props.onChange('typed');
  response.resolve([{ ...original, note: 'typed', updatedAt: '2026-12-20T00:00:01.000Z' }]);
  await tick();
  assert.equal(note()?.props.value, 'typed', 'the later edit stays open even when the final text matches what was committed');
  button(render(), '保存配件').props.onClick();
  await tick();
  assert.equal(note(), undefined, 'confirming the identical rebased text needs no new write');
  assert.equal(sent.length, 1);
});
