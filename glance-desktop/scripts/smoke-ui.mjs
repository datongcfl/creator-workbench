import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateFile } from './smoke-beta-fixture.mjs';

const [outputDir, flag, ...extra] = process.argv.slice(2);
if (!outputDir || extra.length || (flag && (flag !== '--linux-headless' || process.platform !== 'linux'))) {
  throw new Error('Usage: node scripts/smoke-ui.mjs <evidence-directory> [--linux-headless]');
}
const out = resolve(outputDir);
mkdirSync(out, { recursive: true });
const project = fileURLToPath(new URL('../', import.meta.url));
const electron = createRequire(import.meta.url)('electron');
const dir = mkdtempSync(join(tmpdir(), 'workbench-beta-smoke-ui-'));
try {
  writeFileSync(stateFile(dir), 'ui-audit');
  const env = { ...process.env, WORKBENCH_BETA_SMOKE_DIR: dir, WORKBENCH_BETA_UI_EVIDENCE_DIR: out };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN',
    'GITHUB_OWNER', 'WORKBENCH_SESSION_TOKEN', 'WORKBENCH_WRITE_TOKEN', 'WORKBENCH_BETA_ACCESS_RESTART',
    'WORKBENCH_BETA_SMOKE_CAPTURE_DIR']) delete env[key];
  const child = spawn(electron, [project, '--beta-smoke',
    ...(flag ? ['--ozone-platform=headless', '--disable-gpu'] : [])], {
    env, stdio: ['ignore', 'pipe', 'inherit'],
  });
  let tail = '';
  let success = false;
  child.stdout.on('data', chunk => {
    process.stdout.write(chunk);
    const text = tail + chunk;
    success ||= text.includes('BETA_UI_EVIDENCE_PASSED');
    tail = text.slice(-40);
  });
  const timer = setTimeout(() => child.kill(), 90000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    if (code !== 0 || !success) throw new Error('UI evidence did not complete');
  } finally { clearTimeout(timer); }
} finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }
