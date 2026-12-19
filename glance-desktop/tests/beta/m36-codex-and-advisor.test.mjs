import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const processUtils = require('../../process-utils.js');
const advisor = require('../../parts-advisor.js');

function scratch(t, prefix = 'wb-m36-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';

function writeCodexLayout(root) {
  const pkgDir = path.join(root, 'node_modules', '@openai', 'codex');
  fs.mkdirSync(path.join(pkgDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@openai/codex', version: '0.0.0-test' }));
  fs.writeFileSync(path.join(pkgDir, 'bin', 'codex.js'), '// codex entry\n');
  // Current npm layout: the native binary lives in the sibling platform package
  // under vendor/<triple>/bin/codex.exe (plus codex-path for bundled tools).
  const nativePkgDir = path.join(root, 'node_modules', '@openai', 'codex-win32-x64');
  fs.mkdirSync(nativePkgDir, { recursive: true });
  fs.writeFileSync(path.join(nativePkgDir, 'package.json'), JSON.stringify({ name: '@openai/codex-win32-x64', version: '0.0.0-test' }));
  const vendorPathDir = path.join(nativePkgDir, 'vendor', triple, 'codex-path');
  const vendorBinDir = path.join(nativePkgDir, 'vendor', triple, 'bin');
  fs.mkdirSync(vendorPathDir, { recursive: true });
  fs.mkdirSync(vendorBinDir, { recursive: true });
  const exePath = path.join(vendorBinDir, 'codex.exe');
  fs.writeFileSync(exePath, 'MZ synthetic codex binary');
  const shimPath = path.join(root, 'codex.cmd');
  fs.writeFileSync(shimPath, '@ECHO off\r\nnode "%~dp0node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
  return { pkgDir, nativePkgDir, vendorPathDir, exePath, shimPath };
}

test('M3.6 Windows codex shim resolves to native codex.exe inside allowedRoots and falls back when escaping', (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows-only shim resolution');
    return;
  }
  const root = scratch(t, 'wb-codex-');
  const layout = writeCodexLayout(root);
  const realExe = fs.realpathSync(layout.exePath);

  const native = processUtils.resolveKnownNativeCliFromShim(layout.shimPath, 'codex');
  assert.ok(native, 'native codex.exe should be resolved');
  assert.equal(native.nativeExe.toLowerCase(), realExe.toLowerCase());
  assert.ok(native.env.PATH.toLowerCase().startsWith(layout.vendorPathDir.toLowerCase()));

  const resolved = processUtils.resolveSafeCommand(layout.shimPath, ['exec', '-s', 'read-only']);
  assert.equal(resolved.command.toLowerCase(), realExe.toLowerCase());
  assert.deepEqual(resolved.args, ['exec', '-s', 'read-only']);
  assert.ok(resolved.env.PATH.toLowerCase().includes(layout.vendorPathDir.toLowerCase()));
  assert.equal(resolved.resolvedPath.toLowerCase(), realExe.toLowerCase());

  // Replace the platform package's vendor directory with a junction pointing outside node_modules.
  const outsideRoot = scratch(t, 'wb-codex-outside-');
  const outsideVendor = path.join(outsideRoot, 'vendor');
  const outsideExeDir = path.join(outsideVendor, triple, 'bin');
  fs.mkdirSync(outsideExeDir, { recursive: true });
  fs.writeFileSync(path.join(outsideExeDir, 'codex.exe'), 'MZ outside binary');
  const vendorLink = path.join(layout.nativePkgDir, 'vendor');
  fs.rmSync(vendorLink, { recursive: true, force: true });
  fs.symlinkSync(outsideVendor, vendorLink, 'junction');
  try {
    assert.equal(processUtils.resolveKnownNativeCliFromShim(layout.shimPath, 'codex'), null,
      'native exe outside node_modules allowedRoots must be rejected');
    const fallback = processUtils.resolveSafeCommand(layout.shimPath, ['exec']);
    assert.equal(fallback.command, process.execPath);
    assert.equal(fallback.args.length, 2);
    assert.ok(fallback.args[0].toLowerCase().endsWith(path.join('bin', 'codex.js')));
    assert.equal(fallback.env.ELECTRON_RUN_AS_NODE, '1');
  } finally {
    try { fs.unlinkSync(vendorLink); } catch { /* junction cleanup */ }
  }
});

const bridgeItem = (index, extra = {}) => ({
  fullName: `owner/repo-${index}`,
  description: `candidate ${index}`,
  language: 'TypeScript',
  stars: 500 - index,
  starsText: String(500 - index),
  updatedText: '1 天前',
  licenseName: 'MIT',
  safeLicense: true,
  activeRecently: true,
  alreadyStarred: false,
  starState: 'not-starred',
  url: `https://github.com/owner/repo-${index}`,
  ...extra,
});

test('M3.6 eval prompt caps candidates at 8, keeps valid JSON and aligns stepLabel with evaluatedCount', async (t) => {
  assert.equal(advisor.EVAL_MAX_CANDIDATES, 8);
  assert.equal(advisor.CLI_AI_TIMEOUT_MS, 75000);
  assert.equal(advisor.API_AI_TIMEOUT_MS, 45000);

  const candidates = Array.from({ length: 12 }, (_, i) => bridgeItem(i, {
    description: `超长描述 ${'x'.repeat(1200)} "quotes" \\ backslash ${i}`,
    catalogEntry: { stance: 'watch', note: `备注 ${'y'.repeat(500)}` },
  }));
  const built = advisor.buildEvalUserPrompt({
    query: 'dashboard charts',
    repoContext: { name: 'alpha', language: 'TypeScript', description: 'demo' },
    repoName: 'alpha',
    deps: ['react', 'vite'],
    activeRules: ['不要引入 GPL 依赖'],
    candidates,
  });
  assert.equal(built.evaluatedCount, 8);
  assert.ok(built.userPrompt.length <= advisor.EVAL_PROMPT_MAX_CHARS);
  const match = /候选公开仓库[^\n]*\n\[([\s\S]*)\]\n请逐一评估/.exec(built.userPrompt);
  assert.ok(match, 'prompt must contain a candidate JSON array');
  const parsed = JSON.parse(`[${match[1]}]`);
  assert.equal(parsed.length, built.evaluatedCount);
  assert.deepEqual(parsed.map((item) => item.fullName), candidates.slice(0, 8).map((item) => item.fullName));

  // English technical query skips Step 1 and reports "1/1" aligned with the real prompt count.
  const steps = [];
  const calls = [];
  const userData = scratch(t);
  const result = await advisor.huntPartsWithMemory({
    userDataDir: userData,
    accountId: 101,
    query: 'dashboard charts',
    repoContext: { name: 'alpha', language: 'TypeScript' },
    useAi: true,
    provider: { id: 'cli_codex', name: 'Codex', kind: 'cli' },
    scanRepository: async () => ({ dependencies: [], manifests: ['package.json'] }),
    onStep: (label) => { steps.push(label); },
    callProvider: async (_provider, _system, userPrompt, maxTokens) => {
      calls.push({ userPrompt, maxTokens });
      return JSON.stringify({
        summary: '推荐 repo-0',
        evaluations: [{ fullName: 'owner/repo-0', fitScore: 90, fitReason: '适合', caution: '', difficulty: '低' }],
      });
    },
    searchBridge: async () => ({
      effectiveQuery: 'dashboard charts',
      items: candidates.slice(0, 12),
    }),
  });
  assert.equal(calls.length, 1, 'English tech query must skip Step 1');
  assert.equal(calls[0].maxTokens, 1500);
  assert.equal(result.evaluatedCount, 8);
  assert.equal(result.mode, 'ai');
  assert.equal(result.aiSummary, '推荐 repo-0');
  assert.deepEqual(steps, ['步骤 1/1：结合本地依赖评估前 8 个候选（共 12 个）']);
  const promptArray = JSON.parse(`[${/\[([\s\S]*)\]\n请逐一评估/.exec(calls[0].userPrompt)[1]}]`);
  assert.equal(promptArray.length, 8);
});

test('M3.6 Chinese requirements still run Step 1 with language dedupe and Step 2 label', async (t) => {
  assert.equal(advisor.isDirectAsciiTechQuery('dashboard charts'), true);
  assert.equal(advisor.isDirectAsciiTechQuery('react table'), true);
  assert.equal(advisor.isDirectAsciiTechQuery('暗色 markdown 编辑器'), false);
  assert.equal(advisor.isDirectAsciiTechQuery('this is a much longer english sentence with too many words'), false);
  assert.equal(advisor.dedupeLanguageTerms('TypeScript markdown editor', 'TypeScript'), 'markdown editor');

  const steps = [];
  const calls = [];
  const userData = scratch(t);
  const result = await advisor.huntPartsWithMemory({
    userDataDir: userData,
    accountId: 101,
    query: '暗色 markdown 编辑器',
    repoContext: { name: 'alpha', language: 'TypeScript' },
    useAi: true,
    provider: { id: 'p1', name: 'DeepSeek', kind: 'api' },
    scanRepository: async () => ({ dependencies: [], manifests: ['package.json'] }),
    onStep: (label) => { steps.push(label); },
    callProvider: async (_provider, _system, _userPrompt, maxTokens) => {
      calls.push(maxTokens);
      if (calls.length === 1) return JSON.stringify({ searchTerms: 'TypeScript markdown editor' });
      return JSON.stringify({
        evaluations: [{ fullName: 'owner/repo-0', fitScore: 77, fitReason: '合适', caution: '' }],
      });
    },
    searchBridge: async (payload) => {
      assert.equal(payload.searchTerms, 'markdown editor');
      assert.equal(payload.language, 'TypeScript');
      return { effectiveQuery: 'markdown editor', items: [bridgeItem(0)] };
    },
  });
  assert.deepEqual(calls, [300, 1500]);
  assert.deepEqual(steps, [
    '步骤 1/2：提炼 GitHub 检索词',
    '步骤 2/2：结合本地依赖评估 1 个候选',
  ]);
  assert.equal(result.mode, 'ai');
  assert.equal(result.evaluatedCount, 1);
});

test('M3.6 applies 75s CLI / 45s API timeouts, Step 2 maxTokens 1500 and supports AbortSignal cancellation', async (t) => {
  const userData = scratch(t);
  const realSetTimeout = global.setTimeout;
  const recordedDelays = [];
  global.setTimeout = function patchedSetTimeout(fn, ms, ...args) {
    if (ms === 75000 || ms === 45000) recordedDelays.push(ms);
    return realSetTimeout(fn, ms, ...args);
  };
  try {
    for (const [kind, expectedDelay] of [['cli', 75000], ['api', 45000]]) {
      let seenTokens = null;
      const result = await advisor.huntPartsWithMemory({
        userDataDir: userData,
        accountId: 101,
        query: 'dashboard charts',
        repoContext: { name: 'alpha', language: 'TypeScript' },
        useAi: true,
        provider: { id: `p-${kind}`, name: kind, kind },
        scanRepository: async () => ({ dependencies: [], manifests: ['package.json'] }),
        callProvider: async (_provider, _system, _user, maxTokens) => {
          seenTokens = maxTokens;
          return JSON.stringify({
            evaluations: [{ fullName: 'owner/repo-0', fitScore: 80, fitReason: 'ok', caution: '' }],
          });
        },
        searchBridge: async () => ({ effectiveQuery: 'dashboard charts', items: [bridgeItem(0)] }),
      });
      assert.equal(result.mode, 'ai');
      assert.equal(seenTokens, 1500);
      assert.equal(recordedDelays.includes(expectedDelay), true, `${kind} timeout ${expectedDelay} must be used`);
    }
  } finally {
    global.setTimeout = realSetTimeout;
  }

  // Immediate cancellation never calls the provider.
  const preAborted = new AbortController();
  preAborted.abort();
  let providerCalls = 0;
  await assert.rejects(
    advisor.huntPartsWithMemory({
      userDataDir: userData,
      accountId: 101,
      query: 'dashboard charts',
      useAi: true,
      provider: { id: 'cli_codex', name: 'Codex', kind: 'cli' },
      signal: preAborted.signal,
      scanRepository: async () => ({ dependencies: [], manifests: [] }),
      callProvider: async () => { providerCalls += 1; return '{}'; },
      searchBridge: async () => ({ effectiveQuery: 'dashboard charts', items: [bridgeItem(0)] }),
    }),
    (err) => err.code === 'AI_RUN_CANCELLED' && /AI_RUN_CANCELLED/.test(err.message),
  );
  assert.equal(providerCalls, 0);

  // Mid-call cancellation aborts the underlying signal and records an aborted trace.
  const controller = new AbortController();
  const traces = [];
  let seenSignal = null;
  const pending = advisor.huntPartsWithMemory({
    userDataDir: userData,
    accountId: 101,
    query: 'dashboard charts',
    repoContext: { name: 'alpha', language: 'TypeScript' },
    useAi: true,
    provider: { id: 'cli_codex', name: 'Codex', kind: 'cli' },
    signal: controller.signal,
    scanRepository: async () => ({ dependencies: [], manifests: [] }),
    onTrace: async (payload) => { traces.push(payload); return null; },
    callProvider: async (_provider, _system, _user, _tokens, signal) => {
      seenSignal = signal;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted by user')));
      });
    },
    searchBridge: async () => ({ effectiveQuery: 'dashboard charts', items: [bridgeItem(0)] }),
  });
  realSetTimeout(() => controller.abort(), 30);
  await assert.rejects(pending, (err) => err.code === 'AI_RUN_CANCELLED');
  assert.ok(seenSignal);
  assert.equal(seenSignal.aborted, true);
  assert.equal(traces.some((trace) => trace.status === 'aborted'), true);
});
