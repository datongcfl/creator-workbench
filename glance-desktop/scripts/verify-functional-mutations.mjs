// Regression proof for the ten ordinary behavioral faults in this audit.
// Never modifies the checkout: baseline and one-at-a-time changes run only in temporary copies.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const root = dirname(resolve(desktop));
const [outputPath, ...extra] = process.argv.slice(2);
assert.equal(extra.length, 0, 'Usage: node scripts/verify-functional-mutations.mjs [new-evidence-file]');
const evidencePath = outputPath ? resolve(outputPath) : null;
assert(!evidencePath || !existsSync(evidencePath), 'Use a new evidence file.');
assert(existsSync(join(desktop, 'node_modules/esbuild-wasm')), 'Run npm ci before the mutation check.');
const b = 'glance-desktop/tests/beta/';
const d = 'glance-desktop/';
const render = d + 'renderer/src/';
const ui = render + 'components/';
const testUI = b + 'renderer-regressions.test.mjs';
const cases = [
  ['M01', 'Git 改动数归零', d + 'repo-local-scanner.js', 'git.dirtyCount = lines.length;', 'git.dirtyCount = 0;',
    b + 'm1-m2-patrol.test.mjs', 'M2 local scanner rejects unsafe paths and reads manifests and git summary read-only'],
  ['M02', '无关设置丢失已保存的巡检频率', d + 'beta-settings.js',
    'try { next.autoPatrolHours = legacyCadence(dir); }', 'try { next.autoPatrolHours = 0; }',
    b + 'pr01-integrity.test.mjs', 'PR01 unrelated settings preserve legacy 24-hour cadence without credential copy'],
  ['M03', '历史巡检被显示成当前正常结果', render + 'data-status.mjs',
    'if (report.stale || report.truncated)', 'if (report.truncated)',
    testUI, 'PR06 a cached Patrol snapshot cannot become a fresh healthy result'],
  ['M04', '星数从低到高反序排列', ui + 'WorkspacePane.tsx',
    'return (b.starsNum || 0) - (a.starsNum || 0);', 'return (a.starsNum || 0) - (b.starsNum || 0);',
    testUI, 'star sorting uses raw integers across units and same displayed abbreviations'],
  ['M05', '巡检真实首屏发现上限由 24 降为 2', ui + 'PatrolPane.tsx',
    'const FINDINGS_PAGE_SIZE = 24;', 'const FINDINGS_PAGE_SIZE = 2;',
    testUI, 'PR06 visible Patrol findings retain 24 rows before more are requested'],
  ['M06', '忽略原数据源已声明的截断', d + 'patrol-report.js',
    'const sourceTruncated = Boolean(reposMeta.data.truncated || inbox.truncated || reposMeta.data.partial || inbox.partial);',
    'const sourceTruncated = false;',
    b + 'pr03-data-sync.test.mjs', 'one validated dashboard snapshot derives repository, highlight, and patrol data from the same repo and inbox rows'],
  ['M07', '私有仓库标志恒假', 'glance-github/github-bridge.mjs',
    'const isPrivate = Boolean(r.private ?? r.isPrivate);', 'const isPrivate = false;',
    b + 'outbound-readonly-mcp.test.mjs', 'PR06 real private repository flags survive bridge normalization into both MCP views'],
  ['M08', 'Issue 小计恒零', 'glance-github/github-bridge.mjs', 'issueCount: issueItems.length,', 'issueCount: 0,',
    b + 'data-integrity-regressions.test.mjs', 'PR06 the bridge returns real PR and Issue subtotals from mixed and Issue-only pages'],
  ['M09', '全局待办角标恒零', render + 'App.tsx',
    "const inboxBadge = inboxStatus === 'complete' ? (inboxSource?.items.length || undefined)",
    "const inboxBadge = inboxStatus === 'complete' ? 0",
    testUI, 'PR06 the global review badge counts mixed pending PR and Issue items, then clears only at verified zero'],
  ['M10', '星标按钮做成全部仓库按钮', ui + 'WorkspacePane.tsx',
    "onClick={() => onTabChange('stars')}", "onClick={() => onTabChange('all')}",
    testUI, 'PR06 the Stars KPI selects the distinct starred list, not all owned repositories'],
];
const scratch = mkdtempSync(join(tmpdir(), 'workbench-verification-'));
const snapshot = join(scratch, 'checkout');
const quoteRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function run(file, name) {
  const pattern = '^' + quoteRegExp(name) + '$';
  const command = spawnSync(process.execPath, [
    '--test', '--test-reporter=tap', '--test-name-pattern', pattern, join(snapshot, file),
  ], {
    cwd: join(snapshot, 'glance-desktop'), timeout: 45000,
    encoding: 'utf8', maxBuffer: 2_000_000,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(GH_|GITHUB_TOKEN$|WORKBENCH_|NODE_OPTIONS$)/i.test(key))),
  });
  const output = (command.stdout || '') + (command.stderr || '');
  assert.equal(command.error, undefined, output);
  return { code: command.status, output };
}
const records = [];
try {
  mkdirSync(snapshot);
  for (const path of ['glance-desktop', 'glance-github', '.github', 'docs']) {
    cpSync(join(root, path), join(snapshot, path), { recursive: true, filter: source =>
      !source.split(/[\\/]/).some(segment => ['node_modules', 'dist-renderer', '.git', 'verify-shots'].includes(segment)),
    });
  }
  symlinkSync(join(desktop, 'node_modules'), join(snapshot, 'glance-desktop/node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const [id, defect, relativePath, before, after, testPath, name] of cases) {
    const file = join(snapshot, relativePath);
    const original = readFileSync(file, 'utf8');
    const snippet = original.split(before);
    assert.equal(snippet.length, 2, id + ' must have exactly one functional mutation target');
    const good = run(testPath, name);
    const baseline = new RegExp('^ok \\d+ - ' + quoteRegExp(name) + '$', 'm');
    assert.equal(good.code, 0, id + ' baseline was not green:\n' + good.output);
    assert.match(good.output, baseline, id + ' baseline target did not execute');
    try {
      writeFileSync(file, snippet.join(after));
      const defectRun = run(testPath, name);
      const failure = new RegExp('^not ok \\d+ - ' + quoteRegExp(name) + '$', 'm');
      assert.equal(defectRun.code, 1, id + ' was not detected by the named test:\n' + defectRun.output);
      assert.match(defectRun.output, failure, id + ' did not reach the correct runtime test:\n' + defectRun.output);
      assert.match(defectRun.output, /code: ['"]ERR_ASSERTION['"]/, id + ' failed for a reason other than the behavioral assertion:\n' + defectRun.output);
      records.push({ id, defect, relativePath, testPath, testName: name, baselineExit: good.code, mutationExit: defectRun.code, assertionCode: 'ERR_ASSERTION' });
      console.log(id + ' detected by ' + name);
    } finally { writeFileSync(file, original); }
  }
  if (evidencePath) {
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, JSON.stringify({ platform: process.platform, arch: process.arch,
      nodeVersion: process.versions.node, detected: records.length, total: cases.length, records,
    }, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(`FUNCTIONAL_MUTATIONS_PASSED: ${records.length}/${cases.length}`);
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
