import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveSafeCommand, findExecutable, selectExecutableCandidate } from '../../process-utils.js';
import { AgentEngine } from '../../agent-engine.js';
import { AuditLog } from '../../audit-log.js';
import { VALID_THEMES, DARK_ONLY_THEMES, resolveEffectiveColorMode, normalizeLightModeTheme } from '../../theme-registry.js';
import { createBridge } from '../../../glance-github/github-bridge.mjs';

const read = (name) => fs.readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const scratch = (t, prefix = 'wb-phase34-') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('command resolution refuses non-whitelisted batch shims and PowerShell scripts', { skip: process.platform !== 'win32' }, (t) => {
  const dir = scratch(t);
  const evil = path.join(dir, 'evil-tool.cmd');
  fs.writeFileSync(evil, '@"%~dp0node_modules\\evil\\index.js" %*\r\n');
  fs.mkdirSync(path.join(dir, 'node_modules', 'evil'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'evil', 'index.js'), '');
  assert.throws(() => resolveSafeCommand(evil), /白名单/);

  const ps1 = path.join(dir, 'tool.ps1');
  fs.writeFileSync(ps1, 'Write-Output hi');
  assert.throws(() => resolveSafeCommand(ps1), /PowerShell/);

  assert.equal(findExecutable('nested\\tool.exe'), null);
  const direct = resolveSafeCommand(process.execPath, ['--version']);
  assert.equal(direct.command, process.execPath);
  assert.deepEqual(direct.args, ['--version']);
  assert.deepEqual(direct.env, {});

  assert.equal(
    selectExecutableCandidate(['C:\\npm\\codex', 'C:\\npm\\codex.cmd', 'C:\\bin\\codex.exe'], 'win32'),
    'C:\\bin\\codex.exe',
  );
  assert.equal(
    selectExecutableCandidate(['C:\\npm\\claude', 'C:\\npm\\claude.ps1', 'C:\\npm\\claude.cmd'], 'win32'),
    'C:\\npm\\claude.cmd',
  );
  assert.equal(
    selectExecutableCandidate(['C:\\npm\\unknown', 'C:\\npm\\unknown.cmd', 'C:\\npm\\tool.ps1'], 'win32'),
    null,
  );
  assert.equal(selectExecutableCandidate(['/usr/bin/foo', '/usr/local/bin/foo'], 'linux'), '/usr/bin/foo');
});

test('whitelisted Windows batch shim resolves to a direct Node entry without shell execution', { skip: process.platform !== 'win32' }, (t) => {
  const dir = scratch(t);
  const shim = path.join(dir, 'codex.cmd');
  fs.writeFileSync(shim, '@"%~dp0node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
  const entry = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, 'console.log("ok")');
  const launch = resolveSafeCommand(shim, ['exec', '--prompt']);
  assert.equal(launch.command, process.execPath);
  assert.equal(launch.args[0], entry);
  assert.deepEqual(launch.args.slice(1), ['exec', '--prompt']);
  assert.equal(launch.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(launch.resolvedPath, shim);
});

test('whitelisted Windows batch shim resolves sibling node_modules path but rejects traversal', { skip: process.platform !== 'win32' }, (t) => {
  const dir = scratch(t);
  const bin = path.join(dir, 'bin');
  const shim = path.join(bin, 'codex.cmd');
  const entry = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, 'console.log("ok")');
  fs.writeFileSync(shim, '@"%~dp0..\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
  const launch = resolveSafeCommand(shim, ['exec', '-']);
  assert.equal(launch.command, process.execPath);
  assert.equal(launch.args[0], entry);
  assert.deepEqual(launch.args.slice(1), ['exec', '-']);

  const outside = path.join(dir, 'outside', 'node_modules', 'evil.js');
  fs.mkdirSync(path.dirname(outside), { recursive: true });
  fs.writeFileSync(outside, 'console.log("nope")');
  fs.writeFileSync(shim, '@"%~dp0..\\..\\outside\\node_modules\\evil.js" %*\r\n');
  assert.throws(() => resolveSafeCommand(shim, []), /无法安全解析/);
});

test('agent provider keys are encrypted with safeStorage and baseUrl is allowlisted', (t) => {
  const dir = scratch(t);
  const fakeStorage = {
    encryptString: (value) => Buffer.from('enc:' + value, 'utf8'),
    decryptString: (buf) => {
      const value = buf.toString('utf8');
      if (!value.startsWith('enc:')) throw new Error('bad ciphertext');
      return value.slice(4);
    },
  };
  const engine = new AgentEngine(dir, 'http://127.0.0.1:4782', '', { safeStorage: fakeStorage });
  const publicConfig = engine.saveModelProvider({
    id: 'p1', kind: 'api', name: 'demo', baseUrl: 'https://api.example.com/v1',
    model: 'demo-model', apiKey: 'sk-secret-123456', setAsActive: true,
  });
  assert.equal(JSON.stringify(publicConfig).includes('sk-secret-123456'), false);
  const raw = fs.readFileSync(path.join(dir, 'ai-models.json'), 'utf8');
  assert.equal(raw.includes('sk-secret-123456'), false);
  const stored = JSON.parse(raw);
  assert.equal(stored.providers[0].apiKey, undefined);
  assert.ok(stored.providers[0].apiKeyEncrypted);
  assert.equal(engine.readModelsConfig().providers[0].apiKey, 'sk-secret-123456');
  assert.equal(engine.lastModelsReadError, null);

  for (const baseUrl of ['ftp://example.com/v1', 'http://example.com/v1', 'https://user:pass@example.com/v1', 'file:///C:/x']) {
    assert.throws(() => engine.saveModelProvider({
      id: 'bad-' + baseUrl, kind: 'api', name: 'bad', baseUrl, model: 'm', apiKey: 'k',
    }), /Base URL/);
  }
  assert.doesNotThrow(() => engine.saveModelProvider({
    id: 'local', kind: 'api', name: 'local', baseUrl: 'http://127.0.0.1:11434/v1', model: 'm', apiKey: 'k',
  }));
  assert.doesNotThrow(() => engine.saveModelProvider({
    id: 'localhost', kind: 'api', name: 'local', baseUrl: 'http://localhost:11434/v1', model: 'm', apiKey: 'k',
  }));

  const encryptedDir = scratch(t);
  fs.writeFileSync(path.join(encryptedDir, 'ai-models.json'), JSON.stringify({
    providers: [{ id: 'p1', kind: 'api', name: 'demo', baseUrl: 'https://api.example.com/v1', model: 'm', apiKeyEncrypted: 'ZW5jOnNr' }],
    activeId: 'p1', dailyLimit: 40, autoPatrolHours: 0,
  }));
  const lockedEngine = new AgentEngine(encryptedDir);
  const cfg = lockedEngine.readModelsConfig();
  assert.equal(cfg.providers[0].apiKey, '');
  assert.equal(lockedEngine.lastModelsReadError !== null, true);
  assert.match(lockedEngine.lastModelsReadError, /无法解密/);
  assert.equal(new AgentEngine(dir, 'http://127.0.0.1:4782', '', { safeStorage: null }).safeStorage, null);
  assert.match(read('agent-engine.js'), /safeStorage !== undefined \? safeStorage : detectSafeStorage\(\)/);
});

test('audit log rotates past the configured size cap and keeps the active archive readable', (t) => {
  const dir = scratch(t);
  const log = new AuditLog(dir, { maxBytes: 220 });
  for (let i = 0; i < 4; i += 1) {
    log.append({ action: 'test', repo: 'sample/repo', ok: false, blocked: true, detail: 'd'.repeat(80) + i });
  }
  assert.equal(fs.existsSync(log.archivePath), true);
  assert.ok(fs.statSync(log.logPath).size <= 400);
  const result = log.read(50, '');
  assert.equal(result.readError, null);
  assert.ok(result.items.length >= 1);
});

test('theme registry keeps gothic dark-only and normalizes light mode consistently', () => {
  assert.ok(Object.isFrozen(VALID_THEMES));
  assert.deepEqual([...DARK_ONLY_THEMES], ['gothic']);
  assert.equal(resolveEffectiveColorMode('gothic', 'light'), 'dark');
  assert.equal(resolveEffectiveColorMode('neutral', 'light'), 'light');
  assert.equal(normalizeLightModeTheme('gothic'), 'neutral');
  assert.equal(normalizeLightModeTheme('matcha'), 'matcha');
  const main = read('main.js');
  assert.match(main, /require\('\.\/theme-registry'\)/);
  assert.doesNotMatch(main, /renderer\/src\/theme-registry/);
  assert.match(read('renderer/src/themes.ts'), /from '\.\.\/\.\.\/theme-registry\.js'/);
});

test('repo status labels and stable keys are shared from single sources', () => {
  const labels = read('renderer/src/repo-status.ts');
  for (const value of ['进行中', '维护中', '已定版', '归档']) assert.match(labels, new RegExp(value));
  const repoCard = read('renderer/src/components/RepoCard.tsx');
  const legacy = read('renderer/src/components/LegacyRepoRecovery.tsx');
  assert.match(repoCard, /import \{ REPO_STATUS_LABELS \} from '\.\.\/repo-status'/);
  assert.match(legacy, /import \{ REPO_STATUS_LABELS \} from '\.\.\/repo-status'/);
  assert.doesNotMatch(repoCard, /const STATUS_LABEL/);
  assert.doesNotMatch(legacy, /const statusLabels/);
  assert.match(read('renderer/src/components/WorkspacePane.tsx'), /key=\{repo\.id\}/);
  assert.match(read('renderer/src/components/PartsHunterPane.tsx'), /key=\{r\.id\}/);
});

test('dead code and legacy IPC are removed while lifecycle guards remain', () => {
  const main = read('main.js');
  const preload = read('preload.js');
  const app = read('renderer/src/App.tsx');
  assert.doesNotMatch(main, /runSmokeTest|open-theme-menu|audit-beta-safety/);
  assert.doesNotMatch(main, /let auditLog|patrolTimer/);
  assert.match(main, /require\('\.\/patrol-scheduler'\)/);
  assert.match(main, /patrolScheduler\?\.stop\(\)/);
  assert.doesNotMatch(main, /WriteGateway|writeGateway|getWriteGateway|executeMainBridgeWrite/);
  assert.doesNotMatch(main, /DualGateEngine|dualGateEngine|requireDualGate|dual-gate-engine/);
  for (const channel of ['get-repo-context', 'get-gate-config', 'run-gate', 'abort-gate', 'save-gate-decision', 'delete-gate-history']) {
    assert.doesNotMatch(main, new RegExp(`handle\\('workbench:${channel}'`));
  }
  for (const channel of ['approve-inbox-item', 'reject-inbox-item', 'create-github-issue', 'toggle-star-part']) {
    assert.doesNotMatch(main, new RegExp(`handle\\('workbench:${channel}'`));
  }
  assert.match(main, /betaError = err\?\.message[\s\S]*?readError: \[config\.readError, betaError\]/);
  const savePrefsBlock = main.slice(main.indexOf('function savePrefs()'), main.indexOf('const savePrefsSoon'));
  assert.match(savePrefsBlock, /prefsReadError = '界面设置保存失败，原文件未改动；请检查本地数据目录权限或磁盘空间。'/);
  assert.doesNotMatch(savePrefsBlock, /err\.message/);
  assert.doesNotMatch(preload, /openThemeMenu/);
  assert.doesNotMatch(app, /gateShowGitHub/);
  assert.match(app, /hasActiveModel/);
  assert.doesNotMatch(app, /openThemeMenu/);
  assert.doesNotMatch(app, /useWideRightCanvas/);
  assert.doesNotMatch(app, /leftSection === 'gate'/);
  for (const name of [
    'saveModelProvider', 'deleteModelProvider', 'setActiveModel', 'testModelProvider',
    'detectLocalClis', 'getPatrolWorkspace', 'savePatrolPolicy', 'savePatrolRule',
    'saveRepoGuardrail', 'generatePatrolJobs', 'updateMaintenanceJob',
    'getAiTraces', 'getAiTraceDetail', 'getOutboundMcpInfo', 'probeWorkbenchMcp', 'onAiActivity',
  ]) {
    assert.match(preload, new RegExp(name));
    assert.match(read('renderer/src/types.ts'), new RegExp(name));
  }
  for (const name of [
    'getMcpConfig', 'saveMcpServer', 'deleteMcpServer', 'probeMcpServer',
    'callMcpTool', 'getRepoContext', 'getGateConfig', 'runGate',
    'abortGate', 'saveGateDecision', 'deleteGateHistory', 'onGateProgress',
    'approveInboxItem', 'rejectInboxItem', 'createGitHubIssue', 'toggleStarPart',
  ]) {
    assert.doesNotMatch(preload, new RegExp(name));
    assert.doesNotMatch(read('renderer/src/types.ts'), new RegExp(name));
  }
  assert.match(preload, /updateAgentSettings/);
  assert.match(preload, /getAuditLog/);
  assert.equal(fs.existsSync(new URL('../../renderer/src/components/ModelsPane.tsx', import.meta.url)), false);
  assert.equal(fs.existsSync(new URL('../../renderer/src/components/ModelSettingsPane.tsx', import.meta.url)), true);
  assert.equal(fs.existsSync(new URL('../../renderer/src/components/GatePane.tsx', import.meta.url)), false);
  assert.equal(fs.existsSync(new URL('../../dual-gate-engine.js', import.meta.url)), false);
  assert.equal(fs.existsSync(new URL('../../write-guard.js', import.meta.url)), false);
  assert.match(read('renderer/src/data-status.d.mts'), /export function patrolPresentation\(/);
  assert.equal(fs.existsSync(new URL('../../renderer/src/data-status.d.ts', import.meta.url)), false, 'no unused duplicate for the .mjs declaration');
  assert.match(read('renderer/src/types.ts'), /sourceTruncated\?: boolean;[\s\S]*?findingsTruncated\?: boolean;/);
});

test('workbench outbound MCP is offline read-only, account-scoped, guarded and free of bridge tokens', () => {
  const mcp = read('workbench-mcp.mjs');
  assert.match(mcp, /policy\.allowOutboundReadOnlyMcp/);
  assert.match(mcp, /require\('\.\/account-repo-meta\.js'\)/);
  assert.match(mcp, /readAccountRepoMeta\(USER_DATA_DIR, accountId\)/);
  assert.doesNotMatch(mcp, /saveAccountRepoMeta/);
  assert.doesNotMatch(mcp, /workbench_save_repo_note/);
  assert.doesNotMatch(mcp, /workbench_get_gate_history/);
  assert.match(mcp, /require\('\.\/guarded-json\.js'\)/);
  assert.match(mcp, /new AuditLog\(path\.join\(USER_DATA_DIR, 'audit-accounts', accountId\)\)/);
  assert.doesNotMatch(mcp, /\/api\/whoami/);
  assert.doesNotMatch(mcp, /WORKBENCH_SESSION_TOKEN/);
  assert.doesNotMatch(mcp, /bridge-session-token/);
  // M3.6 adds gated local actions; remote writes and bridge tokens remain forbidden.
  assert.match(mcp, /allowOutboundLocalMcpActions/);
  assert.match(mcp, /requireLocalActionAuth\(\)/);
  assert.match(mcp, /LOCAL_ACTION_DISABLED_ERROR/);
  assert.match(mcp, /mcp-actions\.jsonl/);
  assert.match(mcp, /workbench_save_part_catalog_item/);
  assert.match(mcp, /workbench_create_work_order/);
  assert.match(mcp, /workbench_add_guardrail/);
  assert.match(mcp, /workbench_search_parts/);
  assert.doesNotMatch(mcp, /repo-meta\.json/);
  assert.doesNotMatch(mcp, /\/api\/(?:inbox|patrol|repos|parts|repo)/);
  assert.match(mcp, /BOUND_ACCOUNT_ERROR = '当前工作台未绑定有效账号或已因切号停服，已拒绝读取账号数据'/);
});

test('duplicate helpers are centralized and bridge aligns starState', () => {
  const bridge = read('../glance-github/github-bridge.mjs');
  const agent = read('agent-engine.js');
  const mcpClient = read('mcp-client.js');
  assert.match(bridge, /require\('\.\.\/glance-desktop\/crypto-utils\.js'\)/);
  assert.doesNotMatch(bridge, /function timingSafeMatch/);
  assert.doesNotMatch(agent, /function killProcessTree|function extractJsonSafe/);
  assert.doesNotMatch(mcpClient, /function killProcessTree|function findExecutable/);
  assert.doesNotMatch(agent, /shell:\s*true/);
  assert.doesNotMatch(mcpClient, /shell:\s*true/);
  assert.match(agent, /resolveSafeCommand/);
  assert.match(mcpClient, /resolveSafeCommand/);
  assert.match(bridge, /starState: alreadyStarred === true \? 'starred' : alreadyStarred === false \? 'not-starred' : 'unknown'/);
});

test('legacy external MCP client and dormant engine helpers stay removed while self-check stays', () => {
  const agent = read('agent-engine.js');
  const mcpClient = read('mcp-client.js');
  const main = read('main.js');
  assert.doesNotMatch(agent, /allowMcp|async huntParts\(|readMcpServers|writeMcpServers|mcp-servers\.json/);
  assert.match(agent, /getOutboundMcpSnippet\(/);
  assert.match(agent, /async probeWorkbenchMcp\(/);
  assert.match(mcpClient, /function createRpcFramer/);
  assert.match(mcpClient, /function runMcpSession/);
  assert.match(mcpClient, /delete childEnv\.WORKBENCH_SESSION_TOKEN/);
  assert.doesNotMatch(mcpClient, /KNOWN_MCP_COMMANDS|detectLocalMcpCandidates|probeMcpServer|callMcpTool|findExecutable/);
  for (const channel of ['get-mcp-config', 'save-mcp-server', 'delete-mcp-server', 'probe-mcp-server', 'call-mcp-tool']) {
    assert.doesNotMatch(main, new RegExp(`handle\\('workbench:${channel}'`));
  }
});

test('repo pagination only marks truncation after a non-empty lookahead row', async () => {
  const make = (lookahead) => {
    const calls = [];
    const bridge = createBridge({
      initialOwner: 'sample',
      reposPageSize: 2,
      reposMaxPages: 2,
      runGhRaw: async () => JSON.stringify({ id: 101, login: 'sample' }),
      runGhJson: async (args) => {
        const target = args[1] || '';
        if (target.startsWith('user/repos?')) {
          calls.push(target);
          const page = Number(new URLSearchParams(target.split('?')[1]).get('page'));
          const size = Number(new URLSearchParams(target.split('?')[1]).get('per_page'));
          const offset = (page - 1) * size;
          if (offset >= 4) return lookahead.slice(0, size);
          return [1, 2].map((n) => ({
            id: page * 10 + n, name: `repo-${page}-${n}`, private: false, owner: { id: 101 },
            updated_at: `2026-01-0${page}T00:00:00Z`, html_url: `https://example.invalid/${page}-${n}`,
          }));
        }
        return [];
      },
    });
    return { bridge, calls };
  };
  const full = make([]);
  const fullResult = await full.bridge.loadAllReposMeta();
  assert.equal(fullResult.data.items.length, 4);
  assert.equal(fullResult.data.truncated, false);
  assert.ok(full.calls.some((c) => c.includes('per_page=1') && c.includes('page=5')));

  const more = make([{ id: 99, name: 'extra', private: false, owner: { id: 101 }, updated_at: '2026-01-09T00:00:00Z', html_url: 'https://example.invalid/extra' }]);
  const moreResult = await more.bridge.loadAllReposMeta();
  assert.equal(moreResult.data.items.length, 4);
  assert.equal(moreResult.data.truncated, true);
});

test('invalid dates, owner prefix casing and starState are handled without NaN', async () => {
  const bridge = createBridge({
    initialOwner: 'sample',
    now: () => Date.parse('2026-01-10T00:00:00Z'),
    runGhRaw: async () => JSON.stringify({ id: 101, login: 'sample' }),
    runGhJson: async (args) => {
      const target = args[1] || '';
      if (target.startsWith('user/repos?')) {
        return [
          { id: 1, name: 'bad', private: false, owner: { id: 101 }, updated_at: 'not-a-date', html_url: 'https://example.invalid/bad' },
          { id: 2, name: 'good', private: false, owner: { id: 101 }, updated_at: '2026-01-09T00:00:00Z', html_url: 'https://example.invalid/good' },
        ];
      }
      if (target.startsWith('users/sample/events')) {
        return [{ type: 'PushEvent', repo: { name: 'SAMPLE/Widget' }, created_at: 'invalid', payload: { size: 1 } }];
      }
      return [];
    },
  });
  const repos = await bridge.loadAllReposMeta();
  assert.equal(repos.data.items[0].name, 'good');
  const bad = repos.data.items.find((r) => r.name === 'bad');
  assert.equal(bad.updatedText, '未知');
  assert.equal(bad.updatedText.includes('NaN'), false);
  const activity = await bridge.loadActivityMeta();
  assert.equal(activity.data.events[0].repo, 'Widget');
  assert.equal(activity.data.events[0].timeText, '未知');

  const searchItem = {
    full_name: 'sample/part', description: '', language: 'JS', stargazers_count: 500,
    pushed_at: 'invalid', license: { key: 'mit', name: 'MIT' }, html_url: 'https://github.com/sample/part',
    private: false, visibility: 'public',
  };
  const searchBridge = (starredRows) => createBridge({
    initialOwner: 'sample',
    runGhRaw: async () => JSON.stringify({ id: 101, login: 'sample' }),
    runGhJson: async (args) => {
      if (String(args[1] || '').startsWith('search/repositories?')) return { items: [searchItem] };
      if ((args[1] || '').startsWith('users/sample/starred')) return starredRows;
      return [];
    },
  });
  const starred = await searchBridge([{ id: 9, full_name: 'sample/part' }]).searchParts({ query: 'part', searchTerms: 'part' });
  assert.equal(starred.items[0].alreadyStarred, true);
  assert.equal(starred.items[0].starState, 'starred');
  assert.equal(starred.items[0].updatedText, '未知');
  const notStarred = await searchBridge([]).searchParts({ query: 'part', searchTerms: 'part' });
  assert.equal(notStarred.items[0].alreadyStarred, false);
  assert.equal(notStarred.items[0].starState, 'not-starred');
});
