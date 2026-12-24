const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_REPO_SLUG = 'datongcfl/creator-workbench';
const DEFAULT_REMOTE_BRANCH = 'master';
const SHA_PATTERN = /^[a-f0-9]{40}$/;

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function normalizeBuildInfo(raw, fallbackVersion = '0.0.0') {
  const source = raw && typeof raw === 'object' ? raw : {};
  const version = typeof source.version === 'string' && source.version.trim()
    ? source.version.trim()
    : fallbackVersion;
  const commitFull = typeof source.commitFull === 'string' && SHA_PATTERN.test(source.commitFull.toLowerCase())
    ? source.commitFull.toLowerCase()
    : (typeof source.commit === 'string' && SHA_PATTERN.test(source.commit.toLowerCase())
      ? source.commit.toLowerCase()
      : '');
  const commit = typeof source.commit === 'string' && source.commit.trim()
    ? source.commit.trim().slice(0, 7)
    : (commitFull ? commitFull.slice(0, 7) : 'unknown');
  const branch = typeof source.branch === 'string' && source.branch.trim()
    ? source.branch.trim()
    : 'unknown';
  const dirty = Boolean(source.dirty);
  const builtAt = typeof source.builtAt === 'string' && source.builtAt.trim()
    ? source.builtAt.trim()
    : '';
  return {
    version,
    commit,
    commitFull,
    branch,
    dirty,
    builtAt,
    repoSlug: DEFAULT_REPO_SLUG,
  };
}

function getBuildInfo({ desktopDir = __dirname } = {}) {
  const pkg = readJsonSafe(path.join(desktopDir, 'package.json'));
  const fallbackVersion = pkg && typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  const generatedPath = path.join(desktopDir, 'src', 'generated', 'build-info.json');
  const packagedPath = path.join(desktopDir, '..', '..', 'build-info.json');
  const raw = readJsonSafe(generatedPath) || readJsonSafe(packagedPath);
  return normalizeBuildInfo(raw, fallbackVersion);
}

function resolveGitHubToken({ timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    try {
      execFile('gh', ['auth', 'token'], {
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 16 * 1024,
      }, (err, stdout) => {
        if (err) {
          resolve('');
          return;
        }
        const token = String(stdout || '').trim();
        resolve(token);
      });
    } catch {
      resolve('');
    }
  });
}

function sanitizeError(err) {
  if (err && typeof err === 'object' && err.name === 'AbortError') {
    return '远端对比请求超时，请稍后重试';
  }
  const raw = err instanceof Error ? err.message : String(err || '未知错误');
  const redacted = raw.replace(/\b(gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g, '[已脱敏]').slice(0, 180);
  return redacted || '远端对比失败';
}

async function checkRepoVersion({
  buildInfo,
  repoSlug = DEFAULT_REPO_SLUG,
  remoteBranch = DEFAULT_REMOTE_BRANCH,
  fetchImpl = globalThis.fetch,
  getToken = resolveGitHubToken,
  timeoutMs = 5000,
} = {}) {
  const info = normalizeBuildInfo(buildInfo || getBuildInfo());
  const checkedAt = new Date().toISOString();
  const baseResult = {
    status: 'unknown',
    version: info.version,
    commit: info.commit,
    commitFull: info.commitFull,
    branch: info.branch,
    dirty: info.dirty,
    builtAt: info.builtAt,
    repoSlug,
    remoteBranch,
    aheadBy: null,
    behindBy: null,
    compareUrl: null,
    checkedAt,
    error: null,
  };

  if (!info.commitFull || !SHA_PATTERN.test(info.commitFull)) {
    return { ...baseResult, error: '未检测到有效的本地提交 SHA' };
  }
  if (typeof fetchImpl !== 'function') {
    return { ...baseResult, error: '当前运行环境不支持网络请求接口' };
  }

  let token = '';
  if (typeof getToken === 'function') {
    try {
      token = String(await getToken() || '').trim();
    } catch {
      token = '';
    }
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'glance-desktop-version-check',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const url = `https://api.github.com/repos/${repoSlug}/compare/${encodeURIComponent(info.commitFull)}...${encodeURIComponent(remoteBranch)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!response || !response.ok) {
      const code = response ? response.status : '无响应';
      return { ...baseResult, error: `GitHub 对比接口返回 HTTP ${code}` };
    }
    const payload = await response.json();
    const remoteAheadBy = Number.isFinite(payload && payload.ahead_by) ? payload.ahead_by : null;
    const remoteBehindBy = Number.isFinite(payload && payload.behind_by) ? payload.behind_by : null;
    const compareUrl = typeof payload?.html_url === 'string' && payload.html_url.startsWith('https://github.com/')
      ? payload.html_url
      : null;

    if (remoteAheadBy === null || remoteBehindBy === null) {
      return { ...baseResult, compareUrl, error: 'GitHub 对比接口返回格式异常' };
    }

    // In compare(base=localCommit...head=remoteBranch):
    // remoteAheadBy > 0 means remoteBranch has commits not in localCommit (local is behind).
    // remoteAheadBy === 0 && remoteBehindBy > 0 means localCommit is ahead of remoteBranch.
    const status = remoteAheadBy > 0 ? 'behind' : (remoteBehindBy > 0 ? 'ahead' : 'synced');
    return {
      ...baseResult,
      status,
      aheadBy: remoteBehindBy,
      behindBy: remoteAheadBy,
      compareUrl,
      error: null,
    };
  } catch (err) {
    return { ...baseResult, error: sanitizeError(err) };
  } finally {
    clearTimeout(timer);
    // Clear local token reference immediately after the request completes.
    token = '';
  }
}

module.exports = {
  DEFAULT_REPO_SLUG,
  DEFAULT_REMOTE_BRANCH,
  getBuildInfo,
  normalizeBuildInfo,
  resolveGitHubToken,
  checkRepoVersion,
};
