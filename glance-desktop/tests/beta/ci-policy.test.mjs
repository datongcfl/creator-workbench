import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const workflows = new URL('../../../.github/workflows/', import.meta.url);
const normalizeLines = text => text.replace(/\r\n/g, '\n');
const readWorkflow = name => normalizeLines(readFileSync(new URL(name, workflows), 'utf8'));

test('Linux Beta checks run after push and PR without packaging or uploading', () => {
  const workflow = readWorkflow('beta-linux.yml');
  assert.match(workflow, /runs-on: ubuntu-24\.04/);
  assert.match(workflow, /pull_request:\s*\n\s+branches: \[master\]/);
  assert.match(workflow, /push:\s*\n\s+branches: \[fix\/read-only-beta-recovered, master\]/);
  assert.match(workflow, /node-version: '24'/);
  assert.match(workflow, /ref: \$\{\{ github.event.pull_request.head.sha \|\| github.sha \}\}/);
  assert.ok(workflow.includes('candidate=%H tree=%T'));
  assert.match(workflow, /run: npm ci --ignore-scripts/);
  assert.ok(workflow.includes('run: npm test'), 'CI must include the complete current contract suite');
  for (const script of ['typecheck', 'build:renderer']) {
    assert.ok(workflow.includes('run: npm run ' + script));
  }
  assert.match(workflow, /run: node scripts\/verify-functional-mutations\.mjs/);
  assert.doesNotMatch(workflow, /package:win|upload-artifact|windows-/);
});

test('Windows candidate checks run on the exact PR head without publishing a package or changing the manual workflow', () => {
  const manual = readWorkflow('beta-build.yml');
  assert.match(manual, /^on:\s*\n  workflow_dispatch:[ \t]*\n\s*\npermissions:/m);
  assert.match(manual, /run: npm run package:win/);
  assert.match(manual, /upload-artifact@v4/);
  const verification = readWorkflow('beta-windows-checks.yml');
  assert.match(verification, /pull_request:\s*\n\s+branches: \[master\]/);
  assert.match(verification, /runs-on: windows-2025/);
  assert.match(verification, /permissions:\s*\n\s+contents: read/);
  assert.match(verification, /ref: \$\{\{ github.event.pull_request.head.sha \|\| github.sha \}\}/);
  assert.match(verification, /persist-credentials: false/);
  assert.ok(verification.includes('candidate=%H tree=%T'));
  for (const assertion of [
    'run: npm test','run: npm run typecheck','run: npm run build:renderer','run: npm run smoke:beta',
    'run: npm run package:win', 'run: node scripts/verify-win-package.mjs',
  ]) assert.ok(verification.includes(assertion), assertion);
  assert.match(verification, /path: \$\{\{ runner.temp \}\}\/workbench-candidate-evidence\.json/);
  assert.doesNotMatch(verification, /pull_request_target|gh release|upload-release|contents: write|push:/);
  const windows = readdirSync(workflows).filter(name => /\.ya?ml$/.test(name)).filter(name => /windows-/i.test(readWorkflow(name)));
  assert.deepEqual(windows.sort(), ['beta-build.yml','beta-windows-checks.yml']);
});

test('workflow trigger check treats CRLF and LF identically without widening triggers', () => {
  const pattern = /^on:\s*\n  workflow_dispatch:[ \t]*\n\s*\npermissions:/m;
  const valid = 'on:\n  workflow_dispatch:\n\npermissions:\n  contents: read\n';
  for (const ending of ['\n', '\r\n']) {
    assert.match(normalizeLines(valid.replaceAll('\n', ending)), pattern);
    assert.doesNotMatch(normalizeLines(valid.replace('  workflow_dispatch:', '  push:').replaceAll('\n', ending)), pattern);
  }
});
