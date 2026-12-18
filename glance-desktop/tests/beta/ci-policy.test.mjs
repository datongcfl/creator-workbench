import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const workflows = new URL('../../../.github/workflows/', import.meta.url);
const readWorkflow = name => readFileSync(new URL(name, workflows), 'utf8');

test('Linux Beta checks run after push and PR without packaging or uploading', () => {
  const workflow = readWorkflow('beta-linux.yml');
  assert.match(workflow, /runs-on: ubuntu-24\.04/);
  assert.match(workflow, /pull_request:\s*\n\s+branches: \[master\]/);
  assert.match(workflow, /push:\s*\n\s+branches: \[fix\/read-only-beta-recovered, master\]/);
  assert.match(workflow, /node-version: '24'/);
  assert.match(workflow, /run: npm ci --ignore-scripts/);
  for (const script of ['test:beta', 'typecheck', 'build:renderer']) {
    assert.ok(workflow.includes('run: npm run ' + script));
  }
  assert.doesNotMatch(workflow, /package:win|upload-artifact|windows-/);
});

test('Windows builds are only triggered by explicit manual dispatch', () => {
  const windows = readdirSync(workflows)
    .filter(name => /\.ya?ml$/.test(name))
    .map(readWorkflow)
    .filter(workflow => /windows-/i.test(workflow));
  assert.ok(windows.length > 0, 'Windows build workflow should remain available');
  for (const workflow of windows) {
    assert.match(workflow, /^on:\s*\n  workflow_dispatch:[ \t]*\n\s*\npermissions:/m);
  }
});
