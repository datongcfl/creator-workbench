import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { writeBuildInfo } from '../../scripts/gen-build-info.mjs';

const require = createRequire(import.meta.url);
const { checkRepoVersion } = require('../../check-repo-version.js');

const SAMPLE_SHA = '8fe8ef5000000000000000000000000000000001';

test('checkRepoVersion reports synced when compare ahead_by and behind_by are 0 and preserves dirty flag', async () => {
  let authHeader = null;
  const result = await checkRepoVersion({
    buildInfo: {
      version: '1.2.5-beta.3',
      commit: SAMPLE_SHA.slice(0, 7),
      commitFull: SAMPLE_SHA,
      branch: 'master',
      dirty: true,
      builtAt: '2026-12-23T00:00:00.000Z',
    },
    getToken: async () => 'gho_secret_token_should_not_leak',
    fetchImpl: async (_url, init) => {
      authHeader = init?.headers?.Authorization ?? null;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ahead_by: 0,
          behind_by: 0,
          html_url: 'https://github.com/datongcfl/creator-workbench/compare/8fe8ef5...master',
        }),
      };
    },
  });

  assert.equal(result.status, 'synced');
  assert.equal(result.dirty, true);
  assert.equal(result.behindBy, 0);
  assert.equal(result.aheadBy, 0);
  assert.equal(result.error, null);
  assert.equal(authHeader, 'Bearer gho_secret_token_should_not_leak');
  assert.doesNotMatch(JSON.stringify(result), /gho_secret_token_should_not_leak/);
});

test('checkRepoVersion reports behind when remote branch has newer commits', async () => {
  const result = await checkRepoVersion({
    buildInfo: {
      version: '1.2.5-beta.3',
      commit: SAMPLE_SHA.slice(0, 7),
      commitFull: SAMPLE_SHA,
      branch: 'master',
      dirty: false,
      builtAt: '2026-12-23T00:00:00.000Z',
    },
    getToken: async () => '',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ahead_by: 3,
        behind_by: 0,
        html_url: 'https://github.com/datongcfl/creator-workbench/compare/8fe8ef5...master',
      }),
    }),
  });

  assert.equal(result.status, 'behind');
  assert.equal(result.behindBy, 3);
  assert.equal(result.aheadBy, 0);
  assert.equal(result.dirty, false);
  assert.equal(result.error, null);
});

test('checkRepoVersion reports ahead when local commit leads remote branch', async () => {
  const result = await checkRepoVersion({
    buildInfo: {
      version: '1.2.5-beta.3',
      commit: SAMPLE_SHA.slice(0, 7),
      commitFull: SAMPLE_SHA,
      branch: 'feat/build-version-badge',
      dirty: false,
      builtAt: '2026-12-23T00:00:00.000Z',
    },
    getToken: async () => '',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ahead_by: 0,
        behind_by: 2,
        html_url: 'https://github.com/datongcfl/creator-workbench/compare/8fe8ef5...master',
      }),
    }),
  });

  assert.equal(result.status, 'ahead');
  assert.equal(result.aheadBy, 2);
  assert.equal(result.behindBy, 0);
  assert.equal(result.dirty, false);
  assert.equal(result.error, null);
});

test('checkRepoVersion reports unknown when offline or HTTP fails with localized errors', async () => {
  const offline = await checkRepoVersion({
    buildInfo: {
      version: '1.2.5-beta.3',
      commit: SAMPLE_SHA.slice(0, 7),
      commitFull: SAMPLE_SHA,
      branch: 'master',
      dirty: false,
      builtAt: '2026-12-23T00:00:00.000Z',
    },
    getToken: async () => '',
    fetchImpl: async () => { throw new Error('network unreachable'); },
  });
  assert.equal(offline.status, 'unknown');
  assert.match(offline.error, /network unreachable/);

  const serverError = await checkRepoVersion({
    buildInfo: {
      version: '1.2.5-beta.3',
      commit: SAMPLE_SHA.slice(0, 7),
      commitFull: SAMPLE_SHA,
      branch: 'master',
      dirty: true,
      builtAt: '2026-12-23T00:00:00.000Z',
    },
    getToken: async () => '',
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  });
  assert.equal(serverError.status, 'unknown');
  assert.equal(serverError.dirty, true);
  assert.match(serverError.error, /GitHub 对比接口返回 HTTP 503/);
});

test('checkRepoVersion reports unknown with Chinese error when local commit SHA is missing', async () => {
  const result = await checkRepoVersion({
    buildInfo: {
      version: '1.2.5-beta.3',
      commit: 'unknown',
      commitFull: '',
      branch: 'unknown',
      dirty: false,
      builtAt: '',
    },
    getToken: async () => '',
    fetchImpl: async () => { throw new Error('should not call fetch'); },
  });
  assert.equal(result.status, 'unknown');
  assert.match(result.error, /未检测到有效的本地提交 SHA/);
});

test('gen-build-info writes valid version, commit, branch, dirty and builtAt fields', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glance-build-info-'));
  const target = path.join(tmpDir, 'build-info.json');
  try {
    writeBuildInfo(target);
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
    assert.match(parsed.version, /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/);
    assert.match(parsed.commit, /^[a-f0-9]{7}$/);
    assert.match(parsed.commitFull, /^[a-f0-9]{40}$/);
    assert.ok(typeof parsed.branch === 'string' && parsed.branch.length > 0);
    assert.equal(typeof parsed.dirty, 'boolean');
    assert.ok(!Number.isNaN(Date.parse(parsed.builtAt)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
