import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const beta = require('../glance-desktop/beta-policy.js');
const { canonicalId, createAccountSession } = require('../glance-desktop/account-session.js');
const { GhReadError, classifyGhFailure, publicBridgeFailure } = require('../glance-desktop/first-run-status.js');
const { BRIDGE_HOST: HOST, BRIDGE_PORT: PORT, readyMessage, accountStoppedMessage } = require('../glance-desktop/bridge-startup.js');
const { WriteGateway, WriteAuthorizationError } = require('../glance-desktop/write-guard.js');
const { DualGateEngine } = require('../glance-desktop/dual-gate-engine.js');
const { AuditLog } = require('../glance-desktop/audit-log.js');
const { timingSafeMatch } = require('../glance-desktop/crypto-utils.js');
const partsSearchCore = require('../glance-desktop/parts-search-core.js');

const execFileAsync = promisify(execFile);
const CACHE_TTL_MS = 3 * 60 * 1000;

const SAFE_LICENSES = new Set(['mit', 'apache-2.0', 'bsd-2-clause', 'bsd-3-clause', 'isc']);

const ZH_TECH_KEYWORDS = [
  [/markdown|文档|笔记/i, 'markdown editor'],
  [/图表|可视化|chart|graph/i, 'chart visualization'],
  [/工作台|面板|dashboard/i, 'dashboard workbench'],
  [/视频|剪辑|remotion|ffmpeg/i, 'video editor'],
  [/音乐|音频|audio|music/i, 'web audio'],
  [/硬件|电子|esp32|arduino|pcb/i, 'esp32'],
  [/组件|ui|设计系统/i, 'react ui components'],
  [/主题|配色|theme/i, 'dark theme'],
  [/表格|table|excel/i, 'react data table'],
  [/爬虫|抓取|scrape|crawl/i, 'web scraper'],
  [/代理|agent|ai|llm/i, 'ai agent'],
  [/博客|blog|主页/i, 'blog template'],
  [/桌面|electron/i, 'electron app'],
  [/react/i, 'react'],
  [/python/i, 'python cli'],
];

const WRITE_PATHS = new Set([
  '/api/inbox/approve',
  '/api/inbox/reject',
  '/api/issues/create',
  '/api/parts/star',
]);

function mapWritePathToAction(pathname, body = {}) {
  if (pathname === '/api/inbox/approve') {
    return body?.kind === 'pr' ? 'pr_merge' : 'issue_close';
  }
  if (pathname === '/api/inbox/reject') {
    return body?.kind === 'pr' ? 'pr_reject' : 'issue_reject';
  }
  if (pathname === '/api/issues/create') {
    return 'issue_create';
  }
  if (pathname === '/api/parts/star') {
    return body?.star ? 'repo_star' : 'repo_unstar';
  }
  return 'unknown';
}

function assertRepoName(repo) {
  if (typeof repo !== 'string' || !/^[A-Za-z0-9._-]+$/.test(repo)) {
    throw new Error('仓库名格式不合法');
  }
  return repo;
}

function assertFullName(fullName) {
  if (typeof fullName !== 'string' || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(fullName)) {
    throw new Error('完整仓库名格式不合法');
  }
  return fullName;
}

function assertNumber(n) {
  const num = Number(n);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error('编号必须为正整数');
  }
  return num;
}

function formatCount(n) {
  const num = Number(n) || 0;
  if (num >= 10000) return `${(num / 10000).toFixed(1)}w`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

function fallbackSearchTerms(query) {
  const q = String(query || '').trim();
  if (!q) return 'react dashboard';
  if (/^[a-zA-Z0-9\s._+-]+$/.test(q)) return q;

  const matched = [];
  for (const [regex, en] of ZH_TECH_KEYWORDS) {
    if (regex.test(q)) matched.push(en);
  }
  if (matched.length > 0) {
    return matched.slice(0, 3).join(' ');
  }
  return q;
}

class HttpRequestError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function readJsonBody(req, { maxBytes = 64 * 1024, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers?.['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      reject(new HttpRequestError(413, 'PAYLOAD_TOO_LARGE', '请求体超过允许上限'));
      return;
    }
    const chunks = [];
    let total = 0;
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
    };
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) {
        reject(error);
        if (!req.complete && typeof req.resume === 'function') req.resume();
      } else {
        resolve(value);
      }
    };
    const onData = (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        finish(new HttpRequestError(413, 'PAYLOAD_TOO_LARGE', '请求体超过允许上限'));
        return;
      }
      chunks.push(buf);
    };
    const onEnd = () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        finish(null, {});
        return;
      }
      try {
        finish(null, JSON.parse(raw));
      } catch {
        finish(new HttpRequestError(400, 'INVALID_JSON', '请求体不是有效 JSON'));
      }
    };
    const onError = () => finish(new HttpRequestError(400, 'BODY_READ_FAILED', '请求体读取失败'));
    const onAborted = () => finish(new HttpRequestError(400, 'BODY_ABORTED', '请求体读取中断'));
    const timer = setTimeout(() => {
      finish(new HttpRequestError(408, 'BODY_TIMEOUT', '请求体读取超时'));
    }, timeoutMs);
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

async function defaultRunGhRaw(args, options = {}) {
  const timeoutMs = Number(options?.timeoutMs) > 0 ? Number(options.timeoutMs) : 7000;
  const { stdout } = await execFileAsync('gh', args, {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GH_HOST: 'github.com' },
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

export function createBridge(options = {}) {
  const execGh = options.runGhRaw || defaultRunGhRaw;
  const runGhRaw = async (args, options = {}) => {
    try { return await execGh(args, options); }
    catch (err) { throw classifyGhFailure(err); }
  };
  const runGhJson =
    options.runGhJson ||
    (async (args, options = {}) => {
      const stdout = await runGhRaw(args, options);
      try { return JSON.parse(stdout); }
      catch { throw new GhReadError('GH_UNAVAILABLE'); }
    });
  const cacheTtlMs = Number(options.cacheTtlMs) > 0 ? Number(options.cacheTtlMs) : CACHE_TTL_MS;
  const inboxPageSize = Math.min(100, Math.max(1, Number(options.inboxPageSize) || 100));
  const inboxMaxPages = Math.max(1, Number(options.inboxMaxPages) || 5);
  const reposPageSize = Math.min(100, Math.max(1, Number(options.reposPageSize) || 100));
  const reposMaxPages = Math.max(1, Number(options.reposMaxPages) || 5);
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  const cache = new Map();
  const inflight = new Map();
  const keyVersions = new Map();
  // The test-only initial owner supports isolated loaders; the production CLI identity
  // is never guessed from GITHUB_OWNER or changed in place.
  const initialOwner = String(options.initialOwner || '').trim();
  let cachedOwner = initialOwner;
  const account = createAccountSession(async () => {
    const raw = await runGhRaw(['api', 'user', '--hostname', 'github.com', '--jq', '{id,login}']);
    try { return JSON.parse(raw); }
    catch { throw new GhReadError('GH_UNAVAILABLE'); }
  }, () => {
    cache.clear();
    inflight.clear();
    cachedOwner = '';
    options.onAccountStopped?.();
  });
  const withAccountRead = (work) => account.read(work);
  const withAccountPartsRead = (work) => account.readSearch(work);

  const userDataDir =
    options.userDataDir !== undefined
      ? String(options.userDataDir || '').trim()
      : process.env.WORKBENCH_USER_DATA
        ? String(process.env.WORKBENCH_USER_DATA).trim()
        : '';
  const dualGateEngine =
    options.dualGateEngine || (beta.allowDualGate && userDataDir ? new DualGateEngine(userDataDir, null) : null);
  const auditLog = options.auditLog || (userDataDir ? new AuditLog(join(userDataDir, 'audit-beta-safety')) : null);
  const effectiveToken =
    options.sessionToken !== undefined
      ? options.sessionToken
      : options.writeToken !== undefined
        ? options.writeToken
        : process.env.WORKBENCH_SESSION_TOKEN || process.env.WORKBENCH_WRITE_TOKEN || null;

  const bridgeWriteGateway =
    options.writeGateway ||
    new WriteGateway({
      dualGateEngine,
      auditLog,
      getOwner: () => cachedOwner,
      allowWrites: beta.allowGitHubWrites && options.allowWrites === true,
      writeToken: effectiveToken,
      requireToken: Boolean(options.requireSessionToken ?? options.requireToken),
    });

  function recordWriteAudit(entry) {
    return bridgeWriteGateway.safeAppendAudit({
      owner: cachedOwner || '',
      ...entry,
    });
  }

  async function executeAuditedBridgeWrite(request, remoteExecutor) {
    if (!beta.allowGitHubWrites) {
      const auditError = recordWriteAudit({ action: request.action, repo: request.repo || request.fullName || '',
        number: request.number ?? null, kind: request.kind || null, ok: false, blocked: true,
        error: '只读 Beta 不提供 GitHub 业务写入', detail: 'Beta 固定只读策略拦截' });
      const error = new WriteAuthorizationError('只读 Beta 不提供 GitHub 业务写入');
      error.auditedByBridge = !auditError;
      if (auditError) error.auditWarning = '本地审计日志写入失败';
      throw error;
    }
    try {
      const res = await bridgeWriteGateway.executeWrite(request, remoteExecutor);
      return {
        ...res,
        auditedByBridge: res.auditRecorded === true,
      };
    } catch (err) {
      if (err && typeof err === 'object') {
        err.auditedByBridge = err.auditRecorded === true;
      }
      throw err;
    }
  }

  function nextKeyVersion(key) {
    const next = (keyVersions.get(key) || 0) + 1;
    keyVersions.set(key, next);
    return next;
  }

  function invalidateKey(key) {
    nextKeyVersion(key);
    cache.delete(key);
    inflight.delete(key);
  }

  function parseIsoMs(iso) {
    if (typeof iso !== 'string' || !iso.trim()) return NaN;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : NaN;
  }

  function sortTimeMs(iso) {
    const ms = parseIsoMs(iso);
    return Number.isFinite(ms) ? ms : 0;
  }

  function stripOwnerPrefix(fullName, owner) {
    if (typeof fullName !== 'string') return '';
    const prefix = `${owner}/`;
    return fullName.toLowerCase().startsWith(prefix.toLowerCase())
      ? fullName.slice(prefix.length)
      : fullName;
  }

  function formatRelativeZh(iso) {
    const ms = parseIsoMs(iso);
    if (!Number.isFinite(ms)) return '未知';
    const diffSec = Math.max(0, Math.floor((now() - ms) / 1000));
    if (diffSec < 60) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    const days = Math.floor(diffSec / 86400);
    if (days < 30) return `${days} 天前`;
    return `${Math.floor(days / 30)} 个月前`;
  }

  function daysSince(iso) {
    const ms = parseIsoMs(iso);
    if (!Number.isFinite(ms)) return 999;
    return Math.max(0, Math.floor((now() - ms) / 86400000));
  }

  async function resolveOwner() {
    account.assertActive();
    if (cachedOwner) return cachedOwner;
    const { login } = account.current || await account.initial();
    account.assertActive();
    cachedOwner = login;
    return login;
  }

  async function getCachedWithMeta(key, loader, { forceRefresh = false } = {}) {
    account.assertActive();
    const hit = cache.get(key);
    if (!forceRefresh && hit && now() - hit.at < cacheTtlMs) {
      return {
        data: hit.data,
        fetchedAt: hit.fetchedAt,
        stale: Boolean(hit.lastError),
        staleError: hit.lastError || null,
        fresh: false,
      };
    }
    if (!forceRefresh && inflight.has(key)) {
      return inflight.get(key);
    }

    const reqVersion = nextKeyVersion(key);
    const promise = loader()
      .then(async (data) => {
        account.assertActive();
        if (inflight.get(key) === promise) {
          inflight.delete(key);
        }
        const currentVersion = keyVersions.get(key) || 0;
        if (reqVersion < currentVersion) {
          const latest = cache.get(key);
          if (latest && latest.version > reqVersion) {
            return {
              data: latest.data,
              fetchedAt: latest.fetchedAt,
              stale: Boolean(latest.lastError),
              staleError: latest.lastError || null,
              superseded: true,
            };
          }
          if (inflight.has(key)) {
            return inflight.get(key);
          }
          return {
            data,
            fetchedAt: new Date(now()).toISOString(),
            stale: true,
            staleError: '旧请求已被更新的刷新或写入替代，未写入缓存',
            superseded: true,
          };
        }

        const ts = now();
        const fetchedAt = new Date(ts).toISOString();
        cache.set(key, { version: reqVersion, at: ts, fetchedAt, data });
        return {
          data,
          fetchedAt,
          stale: false,
          staleError: null,
          fresh: true,
        };
      })
      .catch((err) => {
        account.assertActive();
        if (inflight.get(key) === promise) {
          inflight.delete(key);
        }
        const latest = cache.get(key);
        if (latest && latest.version > reqVersion) {
          return {
            data: latest.data,
            fetchedAt: latest.fetchedAt,
            stale: Boolean(latest.lastError),
            staleError: latest.lastError || null,
            superseded: true,
          };
        }
        const fallback = latest || hit;
        if (fallback) {
          fallback.lastError = err?.message || 'GitHub 回源失败，当前展示为历史缓存';
          return {
            data: fallback.data,
            fetchedAt: fallback.fetchedAt,
            stale: true,
            staleError: err?.message || 'GitHub 回源失败，当前展示为历史缓存',
          };
        }
        throw err;
      });
    inflight.set(key, promise);
    return promise;
  }

  async function getCached(key, loader, opts) {
    const res = await getCachedWithMeta(key, loader, opts);
    return res.data;
  }

  async function fetchOwnedRepos() {
    const raw = [];
    let truncated = false;
    const validateOwnedPage = (pageItems) => {
      if (!Array.isArray(pageItems)) throw new Error('GitHub 仓库列表格式错误');
      if (account.current) {
        if (pageItems.some((row) => !canonicalId(row?.owner?.id) || !canonicalId(row?.id))) throw new GhReadError('GH_UNAVAILABLE');
        if (pageItems.some((row) => canonicalId(row.owner.id) !== account.current.id)) account.stop();
      }
      return pageItems;
    };

    for (let page = 1; page <= reposMaxPages; page += 1) {
      const pageItems = validateOwnedPage(await runGhJson([
        'api',
        `user/repos?affiliation=owner&sort=updated&direction=desc&per_page=${reposPageSize}&page=${page}`,
      ]));
      raw.push(...pageItems);
      if (pageItems.length < reposPageSize) {
        break;
      }
      if (page === reposMaxPages) {
        const lookahead = validateOwnedPage(await runGhJson([
          'api',
          `user/repos?affiliation=owner&sort=updated&direction=desc&per_page=1&page=${reposMaxPages * reposPageSize + 1}`,
        ]));
        truncated = lookahead.length > 0;
      }
    }

    const items = raw
      .sort((a, b) => sortTimeMs(b.updated_at || b.updatedAt) - sortTimeMs(a.updated_at || a.updatedAt))
      .map((r) => {
        const updatedAt = r.updated_at || r.updatedAt || '';
        const stars = Number(r.stargazers_count ?? r.stargazerCount) || 0;
        const isPrivate = Boolean(r.private ?? r.isPrivate);
        return {
          id: canonicalId(r.id),
          name: r.name,
          description: r.description || '暂无简介',
          isPrivate,
          visibilityLabel: isPrivate ? '私有' : '公开',
          language: r.language || r.primaryLanguage?.name || '文档',
          stars,
          starsText: formatCount(stars),
          updatedText: formatRelativeZh(updatedAt),
          updatedDate: updatedAt.slice(0, 10),
          updatedAt,
          url: r.html_url || r.url,
        };
      });

    return {
      items,
      totalCount: items.length,
      truncated,
      truncationWarning: truncated
        ? `仓库列表已达分页上限（前 ${items.length} 个），更多仓库未加载`
        : null,
    };
  }

  async function loadAllReposMeta({ forceRefresh = false, freshOnly = false } = {}) {
    await resolveOwner();
    // A recovery candidate must be based on an independent, current owner-only response.
    if (freshOnly) return { data: await fetchOwnedRepos() };
    return getCachedWithMeta('repos', fetchOwnedRepos, { forceRefresh });
  }

  async function loadAllRepos(opts) {
    const meta = await loadAllReposMeta(opts);
    return meta.data.items;
  }

  async function loadStarsMeta({ forceRefresh = false } = {}) {
    const owner = await resolveOwner();
    const meta = await getCachedWithMeta(
      'stars',
      async () => {
        // One look-ahead row distinguishes a complete 60-row response from a capped list.
        const limit = 60;
        const raw = await runGhJson(['api', `users/${owner}/starred?per_page=${limit + 1}`]);
        if (!Array.isArray(raw)) throw new Error('GitHub 星标列表格式错误');
        const truncated = raw.length > limit;
        const items = raw.slice(0, limit).map((r) => ({
          id: canonicalId(r.id),
          fullName: r.full_name,
          description: r.description || '开源项目',
          language: r.language || '通用',
          stars: Number(r.stargazers_count) || 0,
          starsText: formatCount(r.stargazers_count),
          url: r.html_url,
        }));
        return { items, truncated, truncationWarning: truncated ? `星标仅加载最近 ${limit} 个，更多收藏未核验` : null };
      },
      { forceRefresh },
    );
    if (meta.fresh) {
      for (const key of [...cache.keys()]) {
        if (typeof key === 'string' && key.startsWith('parts_search:')) cache.delete(key);
      }
    }
    return meta;
  }

  async function loadStars(opts) {
    const meta = await loadStarsMeta(opts);
    return meta.data.items;
  }

  function mapEventZh(ev, owner) {
    const repo = stripOwnerPrefix(ev.repo?.name, owner) || '仓库';
    const url = `https://github.com/${ev.repo?.name || owner}`;
    const timeText = formatRelativeZh(ev.created_at);
    let action = '更新动态';
    if (ev.type === 'PushEvent') {
      const cnt = ev.payload?.size || ev.payload?.commits?.length || 1;
      action = `推送了 ${cnt} 次提交`;
    } else if (ev.type === 'CreateEvent') {
      action = `新建了 ${ev.payload?.ref_type || '内容'}`;
    } else if (ev.type === 'PullRequestEvent') {
      action = `${ev.payload?.action === 'closed' ? '合并/关闭' : '开启'}了 PR`;
    } else if (ev.type === 'IssuesEvent') {
      action = `${ev.payload?.action || '更新'}了 Issue`;
    } else if (ev.type === 'WatchEvent') {
      action = 'Star 收藏了仓库';
    }
    return { repo, action, timeText, url };
  }

  async function loadActivityMeta({ forceRefresh = false } = {}) {
    const owner = await resolveOwner();
    return getCachedWithMeta(
      'activity',
      async () => {
        const [repos, rawEvents] = await Promise.all([
          loadAllReposMeta({ forceRefresh }),
          runGhJson(['api', `users/${owner}/events?per_page=15`]),
        ]);
        if (repos.stale) throw new Error(repos.staleError || '仓库回源失败，动态保留历史缓存');
        const featured = repos.data.items.slice(0, 5);
        if (!Array.isArray(rawEvents)) throw new Error('GitHub 动态列表格式错误');
        const events = rawEvents
          .slice(0, 10)
          .map((ev) => mapEventZh(ev, owner));
        return { featured, events, truncated: repos.data.truncated, truncationWarning: repos.data.truncationWarning };
      },
      { forceRefresh },
    );
  }

  async function loadActivity(opts) {
    const meta = await loadActivityMeta(opts);
    return meta.data;
  }

  async function loadSummary({ forceRefresh = false, includeStars = true } = {}) {
    const [owner, reposMeta, starsMeta] = await Promise.all([
      resolveOwner(),
      loadAllReposMeta({ forceRefresh }),
      includeStars ? loadStarsMeta({ forceRefresh }).catch((err) => ({ data: null, partialError: err.message })) : { data: null },
    ]);
    const repos = reposMeta.data.items;
    const stars = starsMeta.data?.items;
    const publicCount = repos.filter((r) => !r.isPrivate).length;
    const privateCount = repos.filter((r) => r.isPrivate).length;
    const stale = Boolean(reposMeta.stale || starsMeta.stale);
    const staleError = [reposMeta.staleError, starsMeta.staleError].filter(Boolean).join('；') || null;
    return {
      owner,
      totalRepos: repos.length,
      publicCount,
      privateCount,
      recentStarsCount: stars ? stars.length : null,
      starsTruncated: Boolean(starsMeta.data?.truncated),
      partial: includeStars && !stars,
      partialError: starsMeta.partialError || null,
      latestUpdate: repos[0]?.updatedText || '未知',
      fetchedAt: reposMeta.fetchedAt,
      stale,
      staleError,
      truncated: Boolean(reposMeta.data.truncated || starsMeta.data?.truncated),
      truncationWarning: [reposMeta.data.truncationWarning, starsMeta.data?.truncationWarning].filter(Boolean).join('；') || null,
    };
  }

  async function fetchSearchKindPages(owner, kind) {
    const qualifier = kind === 'pr' ? 'is:pr' : 'is:issue';
    const collected = [];
    let totalCount = 0;
    let truncated = false;

    for (let page = 1; page <= inboxMaxPages; page += 1) {
      const q = encodeURIComponent(`user:${owner} ${qualifier} is:open`);
      const res = await runGhJson([
        'api',
        `search/issues?q=${q}&sort=updated&order=desc&per_page=${inboxPageSize}&page=${page}`,
      ]);
      if (!Array.isArray(res?.items) || !Number.isSafeInteger(res.total_count) || res.total_count < 0) {
        throw new Error('GitHub 收件箱列表或数量格式错误');
      }
      const pageItems = res.items;
      if (page === 1) {
        totalCount = res.total_count;
      }
      if (res?.incomplete_results) {
        truncated = true;
      }
      collected.push(...pageItems);
      if (pageItems.length === 0 || collected.length >= totalCount || pageItems.length < inboxPageSize) {
        break;
      }
      if (page === inboxMaxPages && collected.length < totalCount) {
        truncated = true;
      }
    }

    if (collected.length < totalCount) {
      truncated = true;
    }

    return {
      items: collected,
      totalCount: Math.max(totalCount, collected.length),
      truncated,
    };
  }

  async function loadInboxMeta({ forceRefresh = false } = {}) {
    const owner = await resolveOwner();
    return getCachedWithMeta(
      'inbox',
      async () => {
        const [prRes, issueRes] = await Promise.all([
          fetchSearchKindPages(owner, 'pr'),
          fetchSearchKindPages(owner, 'issue'),
        ]);

        const mapItem = (kind) => (item) => {
          const repoMatch = String(item.repository_url || '').match(/\/repos\/[^/]+\/([^/]+)$/);
          const repo =
            repoMatch?.[1] ||
            item.repository?.name ||
            stripOwnerPrefix(item.repository?.nameWithOwner, owner) ||
            'unknown';
          const updatedAt = item.updated_at || item.updatedAt || '';
          const createdAt = item.created_at || item.createdAt || '';
          return {
            id: `${kind}:${repo}#${item.number}`,
            kind,
            repo,
            number: item.number,
            title: item.title,
            url: item.html_url || item.url,
            author: item.user?.login || item.author?.login || owner,
            createdAt,
            updatedAt,
            updatedText: formatRelativeZh(updatedAt),
            commentsCount: Number(item.comments ?? item.commentsCount) || 0,
          };
        };

        const prItems = prRes.items.map(mapItem('pr'));
        const issueItems = issueRes.items.map(mapItem('issue'));
        const items = [...prItems, ...issueItems].sort(
          (a, b) => sortTimeMs(b.updatedAt) - sortTimeMs(a.updatedAt),
        );
        const totalCount = prRes.totalCount + issueRes.totalCount;
        const truncated = prRes.truncated || issueRes.truncated || items.length < totalCount;
        const truncationWarning = truncated
          ? `当前仅加载前 ${items.length} 条（远端共 ${totalCount} 条），请处理或调大分页上限`
          : null;

        return {
          prCount: prItems.length,
          issueCount: issueItems.length,
          prTotalCount: prRes.totalCount,
          issueTotalCount: issueRes.totalCount,
          returnedCount: items.length,
          totalCount,
          truncated,
          truncationWarning,
          items,
        };
      },
      { forceRefresh },
    );
  }

  async function loadInbox(opts) {
    const meta = await loadInboxMeta(opts);
    return {
      ...meta.data,
      fetchedAt: meta.fetchedAt,
      stale: meta.stale,
      staleError: meta.staleError,
    };
  }

  async function loadInboxDetail(repoRaw, numRaw, kindRaw) {
    const owner = await resolveOwner();
    const repo = assertRepoName(repoRaw);
    const number = assertNumber(numRaw);
    const kind = kindRaw === 'issue' ? 'issue' : 'pr';
    const slug = `${owner}/${repo}`;

    const detailPromise =
      kind === 'pr'
        ? runGhJson([
            'pr',
            'view',
            String(number),
            '--repo',
            slug,
            '--json',
            'number,title,body,state,mergeable,additions,deletions,changedFiles,files,comments,url,headRefName,headRefOid,baseRefName,author,updatedAt',
          ])
        : runGhJson([
            'issue',
            'view',
            String(number),
            '--repo',
            slug,
            '--json',
            'number,title,body,state,comments,labels,url,author,updatedAt',
          ]);

    const detailWarnings = [];
    const readmePromise = runGhJson(['api', `repos/${slug}/readme`])
      .then((res) => {
        if (!res?.content) return '';
        return Buffer.from(res.content, 'base64').toString('utf8').slice(0, 1600);
      })
      .catch((err) => {
        detailWarnings.push(`README 读取失败：${err?.message || '无权限或不存在'}`);
        return '';
      });

    const [detail, readmeSnippet] = await Promise.all([detailPromise, readmePromise]);
    return {
      owner,
      kind,
      repo,
      number,
      title: detail.title || '',
      body: (detail.body || '').slice(0, 3000),
      state: detail.state || 'OPEN',
      mergeable: detail.mergeable || null,
      additions: Number(detail.additions) || 0,
      deletions: Number(detail.deletions) || 0,
      changedFiles: Number(detail.changedFiles) || 0,
      files: Array.isArray(detail.files)
        ? detail.files.slice(0, 20).map((f) => ({
            path: f.path,
            additions: Number(f.additions) || 0,
            deletions: Number(f.deletions) || 0,
          }))
        : [],
      comments: Array.isArray(detail.comments)
        ? detail.comments.slice(-6).map((c) => ({
            author: c.author?.login || 'unknown',
            body: (c.body || '').slice(0, 600),
            createdAt: c.createdAt,
          }))
        : [],
      labels: Array.isArray(detail.labels) ? detail.labels.map((l) => l.name) : [],
      headRefName: detail.headRefName || '',
      headRefOid: detail.headRefOid || '',
      baseRefName: detail.baseRefName || '',
      author: detail.author?.login || owner,
      updatedAt: detail.updatedAt,
      url: detail.url,
      readmeSnippet,
      warnings: detailWarnings,
    };
  }

  async function loadRepoContext(repoRaw) {
    const owner = await resolveOwner();
    const repo = assertRepoName(repoRaw);
    const slug = `${owner}/${repo}`;

    return getCached(`repo_ctx:${slug}`, async () => {
      const warnings = [];
      const readmePromise = runGhJson(['api', `repos/${slug}/readme`])
        .then((res) => {
          if (!res?.content) return '';
          return Buffer.from(res.content, 'base64').toString('utf8').slice(0, 1600);
        })
        .catch((err) => {
          warnings.push(`README 读取失败：${err?.message || '不存在或无权限'}`);
          return '';
        });

      const contentsPromise = runGhJson(['api', `repos/${slug}/contents`])
        .then((items) =>
          Array.isArray(items)
            ? items.slice(0, 24).map((it) => ({
                name: it.name,
                type: it.type === 'dir' ? 'dir' : 'file',
              }))
            : [],
        )
        .catch((err) => {
          warnings.push(`根目录读取失败：${err?.message || '空仓库或接口失败'}`);
          return [];
        });

      const commitsPromise = runGhJson(['api', `repos/${slug}/commits?per_page=5`])
        .then((items) =>
          Array.isArray(items)
            ? items.slice(0, 5).map((c) => ({
                sha: String(c.sha || '').slice(0, 7),
                message: String(c.commit?.message || '').split(/\r?\n/)[0].slice(0, 120),
                date: c.commit?.author?.date || '',
              }))
            : [],
        )
        .catch((err) => {
          warnings.push(`最近提交读取失败：${err?.message || '无提交记录或接口失败'}`);
          return [];
        });

      const reposPromise = loadAllRepos().catch((err) => {
        warnings.push(`仓库元信息读取失败：${err?.message || '接口异常'}`);
        return [];
      });

      const [readmeSnippet, rootFiles, recentCommits, allRepos] = await Promise.all([
        readmePromise,
        contentsPromise,
        commitsPromise,
        reposPromise,
      ]);

      const matched = (allRepos || []).find((r) => r.name === repo);
      return {
        owner,
        repo,
        url: matched?.url || `https://github.com/${slug}`,
        description: matched?.description || '',
        language: matched?.language || '',
        isPrivate: Boolean(matched?.isPrivate),
        readmeSnippet,
        rootFiles,
        recentCommits,
        partial: warnings.length > 0,
        warnings,
      };
    });
  }

  async function approveInboxItem(
    { repo: repoRaw, number: numRaw, kind, comment, expectedHeadSha, gateRecordId },
    authMeta = {},
  ) {
    const action = kind === 'pr' ? 'pr_merge' : 'issue_close';
    const baseDetail = comment ? String(comment).slice(0, 140) : '';
    return executeAuditedBridgeWrite(
      {
        action,
        repo: repoRaw,
        number: numRaw,
        kind: kind || 'issue',
        expectedHeadSha,
        gateRecordId,
        writeToken: authMeta?.writeToken,
        detail: baseDetail,
      },
      async () => {
        const owner = await resolveOwner();
        const repo = assertRepoName(repoRaw);
        const number = assertNumber(numRaw);
        const slug = `${owner}/${repo}`;
        let headSha = '';
        let targetUrl = `https://github.com/${slug}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`;
        let commentWarning = null;

        if (kind === 'pr') {
          const cleanExpected = String(expectedHeadSha || '').trim();
          if (!cleanExpected) {
            throw new Error('合并 PR 必须提供已审阅的提交 SHA（expectedHeadSha）');
          }
          const live = await runGhJson([
            'pr',
            'view',
            String(number),
            '--repo',
            slug,
            '--json',
            'headRefOid,state,url',
          ]);
          headSha = String(live?.headRefOid || '').trim();
          if (live?.url) targetUrl = live.url;
          if (headSha !== cleanExpected) {
            throw new Error(
              `提交已变更（审阅时为 ${cleanExpected.slice(0, 7)}，当前远端为 ${headSha.slice(0, 7)}），已拒绝合并`,
            );
          }

          try {
            await runGhRaw([
              'pr',
              'merge',
              String(number),
              '--repo',
              slug,
              '--merge',
              '--match-head-commit',
              cleanExpected,
            ]);
          } catch (err) {
            const msg = String(err?.message || '');
            if (/match|head commit|sha|does not match|not mergeable|conflict|blocked|protected|review/i.test(msg)) {
              throw err;
            }
            await runGhRaw([
              'pr',
              'merge',
              String(number),
              '--repo',
              slug,
              '--squash',
              '--match-head-commit',
              cleanExpected,
            ]);
          }

          if (comment && String(comment).trim()) {
            try {
              await runGhRaw(['pr', 'comment', String(number), '--repo', slug, '--body', String(comment).trim()]);
            } catch (err) {
              commentWarning = `PR 已成功合并，但附带评论发送失败：${err?.message || '未知错误'}`;
            }
          }
        } else {
          await runGhRaw(['issue', 'close', String(number), '--repo', slug]);
          if (comment && String(comment).trim()) {
            try {
              await runGhRaw(['issue', 'comment', String(number), '--repo', slug, '--body', String(comment).trim()]);
            } catch (err) {
              commentWarning = `Issue 已成功关闭，但附带评论发送失败：${err?.message || '未知错误'}`;
            }
          }
        }

        invalidateKey('inbox');
        invalidateKey('repos');
        return {
          ok: true,
          owner,
          repo,
          number,
          kind,
          headSha,
          url: targetUrl,
          ...(commentWarning
            ? {
                commentWarning,
                auditDetail: `${baseDetail ? `${baseDetail} ` : ''}[附带评论失败: ${commentWarning}]`.slice(0, 160),
              }
            : {}),
        };
      },
    );
  }

  async function rejectInboxItem(
    { repo: repoRaw, number: numRaw, kind, reason, closeItem },
    authMeta = {},
  ) {
    const action = kind === 'pr' ? 'pr_reject' : 'issue_reject';
    const detailText = `${closeItem ? '[已关闭] ' : ''}${String(reason || '').slice(0, 140)}`;
    return executeAuditedBridgeWrite(
      {
        action,
        repo: repoRaw,
        number: numRaw,
        kind: kind || 'pr',
        writeToken: authMeta?.writeToken,
        detail: detailText,
      },
      async () => {
        const owner = await resolveOwner();
        const repo = assertRepoName(repoRaw);
        const number = assertNumber(numRaw);
        const slug = `${owner}/${repo}`;
        const body = String(reason || '').trim() || '暂不合并，请按建议调整后重新提交。';

        if (kind === 'pr') {
          await runGhRaw(['pr', 'comment', String(number), '--repo', slug, '--body', body]);
          if (closeItem) {
            try {
              await runGhRaw(['pr', 'close', String(number), '--repo', slug]);
            } catch (err) {
              throw new Error(`评论已发送，但关闭 PR 失败：${err?.message || '未知错误'}`);
            }
          }
        } else {
          await runGhRaw(['issue', 'comment', String(number), '--repo', slug, '--body', body]);
          if (closeItem) {
            try {
              await runGhRaw(['issue', 'close', String(number), '--repo', slug]);
            } catch (err) {
              throw new Error(`评论已发送，但关闭 Issue 失败：${err?.message || '未知错误'}`);
            }
          }
        }
        invalidateKey('inbox');
        return {
          ok: true,
          owner,
          repo,
          number,
          kind,
          closed: Boolean(closeItem),
          url: `https://github.com/${slug}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`,
        };
      },
    );
  }

  async function buildPatrolReport({ forceRefresh = false } = {}) {
    const [owner, reposMeta, inboxMeta] = await Promise.all([
      resolveOwner(),
      loadAllReposMeta({ forceRefresh }),
      loadInboxMeta({ forceRefresh }),
    ]);
    const repos = reposMeta.data.items;
    const inbox = inboxMeta.data;
    const findings = [];

    for (const item of inbox.items) {
      const age = daysSince(item.updatedAt);
      const isSecurity = /安全|p0|漏洞|security|audit/i.test(item.title);
      if (isSecurity || (item.kind === 'pr' && age >= 5)) {
        findings.push({
          id: `p0-${item.id}`,
          priority: 'P0',
          repo: item.repo,
          repoUrl: `https://github.com/${owner}/${item.repo}`,
          targetUrl: item.url,
          title: `${item.kind === 'pr' ? '长期未合 PR' : '高优安全/审计'}：#${item.number} ${item.title}`,
          reason: isSecurity
            ? '标题命中安全或 P0 优先级关键词，建议优先处置。'
            : `已等待 ${age} 天未合并，容易与后续提交产生冲突。`,
          suggestion: item.kind === 'pr' ? '前往审片收件箱查看改动并决定合并或打回。' : '查看问题详情并安排修复。',
        });
      } else {
        findings.push({
          id: `p1-${item.id}`,
          priority: 'P1',
          repo: item.repo,
          repoUrl: `https://github.com/${owner}/${item.repo}`,
          targetUrl: item.url,
          title: `待处理 ${item.kind === 'pr' ? 'PR' : 'Issue'}：#${item.number} ${item.title}`,
          reason: `${item.updatedText}更新 · 评论 ${item.commentsCount} 条。`,
          suggestion: '点进审片收件箱确认意见后一键同意或打回。',
        });
      }
    }

    for (const r of repos) {
      const age = daysSince(r.updatedAt);
      if (r.description === '暂无简介') {
        findings.push({
          id: `p1-desc-${r.name}`,
          priority: 'P1',
          repo: r.name,
          repoUrl: r.url,
          targetUrl: r.url,
          title: `${r.name} 缺少中文简介`,
          reason: `${r.visibilityLabel}仓库，目前 GitHub About 为空，AI 助理和外部访客难以快速理解用途。`,
          suggestion: '补充一句清晰的项目定位说明，方便后续检索与 AI 协同。',
        });
      } else if (!r.isPrivate && age >= 14) {
        findings.push({
          id: `p2-stale-${r.name}`,
          priority: 'P2',
          repo: r.name,
          repoUrl: r.url,
          targetUrl: r.url,
          title: `公开仓库 ${r.name} 已 ${age} 天未更新`,
          reason: `当前语言 ${r.language}，近期无新提交。`,
          suggestion: '决定是继续迭代打磨成代表作，还是在 README 标注维护状态。',
        });
      }
    }

    const stale = Boolean(reposMeta.stale || inboxMeta.stale);
    const staleError =
      [reposMeta.staleError, inboxMeta.staleError].filter(Boolean).join('；') || null;
    const staleTimes = [
      reposMeta.stale ? reposMeta.fetchedAt : null,
      inboxMeta.stale ? inboxMeta.fetchedAt : null,
    ]
      .filter(Boolean)
      .sort();
    const freshTimes = [reposMeta.fetchedAt, inboxMeta.fetchedAt].filter(Boolean).sort();
    const checkedAt = stale
      ? staleTimes[0] || freshTimes[0]
      : freshTimes[freshTimes.length - 1] || new Date(now()).toISOString();

    const sourceTruncated = Boolean(reposMeta.data.truncated || inbox.truncated);
    const findingsTruncated = findings.length > 24;
    const truncated = Boolean(sourceTruncated || findingsTruncated);
    const truncationWarning =
      [inbox.truncationWarning, reposMeta.data.truncationWarning,
        findingsTruncated ? `巡检仅展示前 24 条（共 ${findings.length} 条）` : null].filter(Boolean).join('；') || null;

    const urgentCount = findings.filter((f) => f.priority === 'P0').length;
    return {
      checkedAt,
      stale,
      staleError,
      truncated,
      sourceTruncated,
      findingsTruncated,
      truncationWarning,
      totalRepos: repos.length,
      openPrs: inbox.prTotalCount ?? inbox.prCount,
      openIssues: inbox.issueTotalCount ?? inbox.issueCount,
      urgentCount,
      totalFindingsCount: findings.length,
      returnedFindingsCount: Math.min(24, findings.length),
      findings: findings.slice(0, 24),
    };
  }

  async function searchParts({ query, searchTerms, language, minStars }) {
    const fallbackTerms = fallbackSearchTerms(query);
    const providedTerms = typeof searchTerms === 'string' ? searchTerms.trim() : '';
    const effectiveTerms = providedTerms || fallbackTerms;
    const requestedFloor = Number(minStars) > 0 ? Math.floor(Number(minStars)) : 100;
    const initial = partsSearchCore.buildPartsSearchQuery({
      query,
      searchTerms: effectiveTerms,
      language,
      starsMin: requestedFloor,
    });
    const cacheKey = `parts_search:${initial.tokens.join(' ').toLowerCase()}|${initial.language.toLowerCase()}|${requestedFloor}`;
    const cached = cache.get(cacheKey);
    if (cached && now() - cached.at < cacheTtlMs) {
      cache.delete(cacheKey);
      cache.set(cacheKey, cached);
      return cached.data;
    }

    const ladder = await partsSearchCore.searchPartsWithLadder({
      runGhJson: (args, options) => runGhJson(args, options),
      query,
      searchTerms: effectiveTerms,
      language,
      minStars: requestedFloor,
      timeoutMs: 10000,
      now,
    });
    const effectiveQuery = ladder.effectiveQuery || effectiveTerms || String(query || '').trim() || 'react';
    const raw = ladder.items;

    let data;
    if (raw.length === 0) {
      data = { query, effectiveQuery, items: [], truncated: false, truncationWarning: null };
    } else {
      const starredMeta = await loadStarsMeta().catch(() => null);
      const starredSet = new Set((starredMeta?.data.items || []).map((s) => s.fullName.toLowerCase()));
      const starsIncomplete = !starredMeta || Boolean(starredMeta.stale || starredMeta.data.truncated);
      const searchTruncated = raw.length >= 12;
      const items = raw.map((item) => {
        const alreadyStarred = starredMeta?.stale
          ? null
          : starredSet.has(item.fullName.toLowerCase())
            ? true
            : starsIncomplete ? null : false;
        return {
          fullName: item.fullName,
          description: item.description,
          language: item.language,
          stars: item.stars,
          starsText: item.starsText,
          updatedText: item.updatedText,
          activeRecently: item.activeRecently,
          licenseName: item.licenseName,
          safeLicense: item.safeLicense,
          alreadyStarred,
          starState: alreadyStarred === true ? 'starred' : alreadyStarred === false ? 'not-starred' : 'unknown',
          url: item.url,
        };
      });
      data = {
        query,
        effectiveQuery,
        items,
        truncated: Boolean(searchTruncated || starsIncomplete),
        truncationWarning: [searchTruncated ? '配件检索仅显示前 12 项' : null,
          starsIncomplete ? '收藏状态未完整核验；未匹配项目的收藏状态未知' : null].filter(Boolean).join('；') || null,
      };
    }
    if (cache.size >= 30) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(cacheKey, { at: now(), fetchedAt: new Date().toISOString(), data });
    return data;
  }

  async function refreshAll() {
    const sources = [
      ['repos', loadAllReposMeta({ forceRefresh: true })],
      ['stars', loadStarsMeta({ forceRefresh: true })],
      ['activity', loadActivityMeta({ forceRefresh: true })],
      ['inbox', loadInboxMeta({ forceRefresh: true })],
    ];
    const settled = await Promise.allSettled(sources.map(([, p]) => p));

    const errors = [];
    settled.forEach((result, idx) => {
      const label = sources[idx][0];
      if (result.status === 'rejected') {
        errors.push(`${label}: ${result.reason?.message || '回源失败'}`);
      } else if (result.value?.stale) {
        errors.push(`${label}: ${result.value.staleError || '回源失败，已回退旧缓存'}`);
      }
    });

    let summary = null;
    try {
      summary = await loadSummary();
    } catch {
      summary = null;
    }

    return {
      ok: errors.length === 0,
      stale: errors.length > 0,
      errors,
      error: errors.length > 0 ? errors.join('；') : null,
      summary,
    };
  }

  async function createIssue(body, authMeta = {}) {
    return executeAuditedBridgeWrite(
      {
        action: 'issue_create',
        repo: body?.repo,
        kind: 'issue',
        title: body?.title,
        writeToken: authMeta?.writeToken,
        detail: String(body?.title || '').slice(0, 160),
      },
      async () => {
        const owner = await resolveOwner();
        const repo = assertRepoName(body.repo);
        const title = String(body.title || '').trim();
        if (!title) throw new Error('Issue 标题不能为空');
        const issueUrl = (
          await runGhRaw([
            'issue',
            'create',
            '--repo',
            `${owner}/${repo}`,
            '--title',
            title,
            '--body',
            String(body.body || '').trim() || '由工作台巡检建议自动创建。',
          ])
        ).trim();
        invalidateKey('inbox');
        return { ok: true, owner, repo, url: issueUrl };
      },
    );
  }

  async function toggleStarPart(body, authMeta = {}) {
    const star = Boolean(body?.star);
    return executeAuditedBridgeWrite(
      {
        action: star ? 'repo_star' : 'repo_unstar',
        fullName: body?.fullName,
        repo: String(body?.fullName || ''),
        writeToken: authMeta?.writeToken,
        detail: star ? 'Star 收藏开源配件' : '取消 Star',
      },
      async () => {
        const fullName = assertFullName(body.fullName);
        await runGhRaw(['api', '-X', star ? 'PUT' : 'DELETE', `user/starred/${fullName}`]);
        invalidateKey('stars');
        return { ok: true, starred: star };
      },
    );
  }

  return {
    cache,
    withAccountRead,
    withAccountPartsRead,
    verifyAccount: account.verify,
    recordWriteAudit,
    resolveOwner,
    loadAllReposMeta,
    loadAllRepos,
    loadStarsMeta,
    loadStars,
    loadActivityMeta,
    loadActivity,
    loadSummary,
    loadInboxMeta,
    loadInbox,
    loadInboxDetail,
    loadRepoContext,
    approveInboxItem,
    rejectInboxItem,
    buildPatrolReport,
    searchParts,
    refreshAll,
    createIssue,
    toggleStarPart,
  };
}

export function startBridgeServer(
  bridge = createBridge(),
  {
    host = HOST,
    port = PORT,
    sessionToken = undefined,
    writeToken = undefined,
    requireSessionToken = undefined,
    requireWriteToken = undefined,
    autoWarmup = true,
    refreshIntervalMs = CACHE_TTL_MS,
  } = {},
) {
  const rawToken =
    sessionToken !== undefined
      ? sessionToken
      : writeToken !== undefined
        ? writeToken
        : process.env.WORKBENCH_SESSION_TOKEN || process.env.WORKBENCH_WRITE_TOKEN || null;
  const cleanSessionToken = rawToken ? String(rawToken).trim() : null;
  const enforceSessionToken = true;

  const blockedAuditWindow = [];
  const BLOCKED_AUDIT_LIMIT = 30;
  const BLOCKED_AUDIT_WINDOW_MS = 60 * 1000;
  const allowBlockedAudit = () => {
    const nowMs = Date.now();
    while (blockedAuditWindow.length && nowMs - blockedAuditWindow[0] >= BLOCKED_AUDIT_WINDOW_MS) {
      blockedAuditWindow.shift();
    }
    if (blockedAuditWindow.length >= BLOCKED_AUDIT_LIMIT) return false;
    blockedAuditWindow.push(nowMs);
    return true;
  };
  const auditBlockedWriteRequest = (pathname, reason) => {
    if (!allowBlockedAudit()) {
      return { audited: false, warning: '拦截日志已限频跳过' };
    }
    let auditError = null;
    try {
      auditError = typeof bridge.recordWriteAudit === 'function'
        ? (bridge.recordWriteAudit({
            action: mapWritePathToAction(pathname, {}),
            repo: '',
            number: null,
            kind: null,
            headSha: '',
            gateRecordId: '',
            ok: false,
            blocked: true,
            error: reason,
            detail: '本地桥 HTTP 会话鉴权拦截（未读取未鉴权请求体）',
          }) || null)
        : '本地审计未配置';
    } catch (err) {
      auditError = err?.message || '本地审计日志写入失败';
    }
    return auditError
      ? { audited: false, warning: '本地审计日志写入失败' }
      : { audited: true, warning: null };
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
    const isWritePath = WRITE_PATHS.has(reqUrl.pathname);
    const respondForbidden = (body) => {
      const closeConnection = !req.complete;
      res.writeHead(403, {
        'Content-Type': 'application/json; charset=utf-8',
        ...(closeConnection ? { Connection: 'close' } : {}),
      });
      res.end(JSON.stringify(body), () => {
        if (closeConnection) req.socket?.destroy();
      });
    };

    if (req.method === 'OPTIONS') {
      respondForbidden({ error: '本地桥禁止浏览器跨源预检', code: 'SESSION_FORBIDDEN' });
      return;
    }

    if (req.headers.origin) {
      const reason = '本地桥禁止浏览器跨源访问';
      const audit = isWritePath && req.method === 'POST'
        ? auditBlockedWriteRequest(reqUrl.pathname, reason) : null;
      respondForbidden({
        error: reason,
        code: 'SESSION_FORBIDDEN',
        auditedByBridge: Boolean(audit?.audited),
        ...(audit && !audit.audited ? { auditWarning: audit.warning || '本地审计日志写入失败' } : {}),
      });
      return;
    }

    try {
      const reqToken = String(
        req.headers['x-workbench-session-token'] || req.headers['x-workbench-write-token'] || '',
      ).trim();

      if (enforceSessionToken) {
        if (!cleanSessionToken || !timingSafeMatch(cleanSessionToken, reqToken)) {
          const reason = '缺少或无效的本地桥会话令牌（X-Workbench-Session-Token）';
          const audit = isWritePath && req.method === 'POST'
            ? auditBlockedWriteRequest(reqUrl.pathname, reason) : null;
          respondForbidden({
            error: reason,
            code: 'SESSION_FORBIDDEN',
            auditedByBridge: Boolean(audit?.audited),
            ...(audit && !audit.audited ? { auditWarning: audit.warning || '本地审计日志写入失败' } : {}),
          });
          return;
        }
      }

      const authMeta = { writeToken: reqToken };
      const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
      let payload = null;
      let statusCode = 200;

      const dispatch = async (identity) => {
        if (reqUrl.pathname === '/api/whoami') {
          payload = { owner: identity.login, accountId: identity.id };
        } else if (reqUrl.pathname === '/api/recovery-owned-repos' && req.method === 'GET') {
          const { data } = await bridge.loadAllReposMeta({ freshOnly: true });
          payload = { owner: identity.login, accountId: identity.id, truncated: data.truncated,
            items: data.items.map(({ id, name }) => ({ id, name })) };
        } else if (reqUrl.pathname === '/api/summary') {
          payload = await bridge.loadSummary({
            forceRefresh,
            includeStars: reqUrl.searchParams.get('includeStars') !== '0',
          });
        } else if (reqUrl.pathname === '/api/repos') {
          const scope = reqUrl.searchParams.get('scope') || 'all';
          const reposMeta = await bridge.loadAllReposMeta({ forceRefresh });
          const all = reposMeta.data.items;
          const items =
            scope === 'public'
              ? all.filter((r) => !r.isPrivate)
              : scope === 'private'
                ? all.filter((r) => r.isPrivate)
                : all;
          payload = {
            scope,
            count: items.length,
            items,
            fetchedAt: reposMeta.fetchedAt,
            stale: reposMeta.stale,
            staleError: reposMeta.staleError,
            truncated: reposMeta.data.truncated,
            truncationWarning: reposMeta.data.truncationWarning,
          };
        } else if (reqUrl.pathname === '/api/stars') {
          const starsMeta = await bridge.loadStarsMeta({ forceRefresh });
          payload = {
            count: starsMeta.data.items.length,
            items: starsMeta.data.items,
            truncated: starsMeta.data.truncated,
            truncationWarning: starsMeta.data.truncationWarning,
            fetchedAt: starsMeta.fetchedAt,
            stale: starsMeta.stale,
            staleError: starsMeta.staleError,
          };
        } else if (reqUrl.pathname === '/api/activity') {
          const actMeta = await bridge.loadActivityMeta({ forceRefresh });
          payload = {
            ...actMeta.data,
            fetchedAt: actMeta.fetchedAt,
            stale: actMeta.stale,
            staleError: actMeta.staleError,
          };
        } else if (reqUrl.pathname === '/api/refresh') {
          payload = await bridge.refreshAll();
          if (!payload.ok) {
            statusCode = 502;
          }
        } else if (reqUrl.pathname === '/api/inbox') {
          payload = await bridge.loadInbox({ forceRefresh });
        } else if (reqUrl.pathname === '/api/inbox/detail') {
          payload = await bridge.loadInboxDetail(
            reqUrl.searchParams.get('repo') || '',
            reqUrl.searchParams.get('number') || '',
            reqUrl.searchParams.get('kind') || 'pr',
          );
        } else if (reqUrl.pathname === '/api/inbox/approve' && req.method === 'POST') {
          const body = await readJsonBody(req);
          payload = await bridge.approveInboxItem(body, authMeta);
        } else if (reqUrl.pathname === '/api/inbox/reject' && req.method === 'POST') {
          const body = await readJsonBody(req);
          payload = await bridge.rejectInboxItem(body, authMeta);
        } else if (reqUrl.pathname === '/api/patrol') {
          payload = await bridge.buildPatrolReport({ forceRefresh });
        } else if (reqUrl.pathname === '/api/issues/create' && req.method === 'POST') {
          const body = await readJsonBody(req);
          payload = await bridge.createIssue(body, authMeta);
        } else if (reqUrl.pathname === '/api/parts/search' && req.method === 'POST') {
          const body = await readJsonBody(req);
          payload = await bridge.searchParts(body);
        } else if (reqUrl.pathname === '/api/repo/context') {
          payload = await bridge.loadRepoContext(reqUrl.searchParams.get('repo') || '');
        } else if (reqUrl.pathname === '/api/parts/star' && req.method === 'POST') {
          const body = await readJsonBody(req);
          payload = await bridge.toggleStarPart(body, authMeta);
        } else {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Not Found' }));
          return false;
        }
        return true;
      };
      const accountReadRoutes = new Set(['/api/recovery-owned-repos', '/api/summary', '/api/repos', '/api/stars', '/api/activity',
        '/api/refresh', '/api/inbox', '/api/inbox/detail', '/api/patrol', '/api/repo/context']);
      // whoami does no additional work or data read beyond this single identity check.
      const sent = reqUrl.pathname === '/api/whoami'
        ? await dispatch(await bridge.verifyAccount())
        : reqUrl.pathname === '/api/parts/search'
          ? await bridge.withAccountPartsRead(dispatch)
          : await (accountReadRoutes.has(reqUrl.pathname) ? bridge.withAccountRead(dispatch) : dispatch());
      if (!sent) return;

      res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(payload));
    } catch (err) {
      const httpError = err instanceof HttpRequestError;
      const errStatus = httpError ? err.statusCode
        : err?.code === 'GH_ACCOUNT_CHANGED' ? 409
          : err?.statusCode === 403 || err instanceof WriteAuthorizationError ? 403 : 500;
      res.writeHead(errStatus, {
        'Content-Type': 'application/json; charset=utf-8',
        ...(httpError ? { Connection: 'close' } : {}),
      });
      res.end(
        JSON.stringify({
          ...(httpError ? { error: err.message, code: err.code }
            : errStatus === 403 ? { error: '只读 Beta 不允许此操作', code: 'WRITE_FORBIDDEN' }
              : publicBridgeFailure(err)),
          ...(typeof err?.auditedByBridge === 'boolean' ? { auditedByBridge: err.auditedByBridge } : {}),
          ...(err?.auditWarning ? { auditWarning: err.auditWarning } : {}),
        }),
      );
    }
  });

  let refreshTimer = null;
  function refreshInBackground() {
    bridge.withAccountRead(() => bridge.refreshAll()).catch((err) => {
      if (err?.code === 'GH_ACCOUNT_CHANGED' && refreshTimer) {
        clearInterval(refreshTimer);
        refreshTimer = null;
      }
    });
  }
  server.listen(port, host, () => {
    console.log(`GitHub Bridge listening at http://${host}:${port}`);
    if (autoWarmup && cleanSessionToken) {
      refreshInBackground();
      refreshTimer = setInterval(refreshInBackground, refreshIntervalMs);
    }
  });
  server.on('close', () => {
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  });

  return server;
}

export function isDirectEntry(argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    const actual = realpathSync.native(resolve(argv1));
    const self = realpathSync.native(fileURLToPath(import.meta.url));
    return process.platform === 'win32'
      ? actual.toLowerCase() === self.toLowerCase()
      : actual === self;
  } catch {
    return false;
  }
}

const isMainModule = isDirectEntry();

if (isMainModule) {
  const token = process.env.WORKBENCH_SESSION_TOKEN || process.env.WORKBENCH_WRITE_TOKEN || null;
  const smoke = process.argv.includes('--beta-smoke');
  const smokeDir = process.env.WORKBENCH_BETA_SMOKE_DIR;
  if (smoke && (!smokeDir || !isAbsolute(smokeDir) || !process.send || !token)) process.exit(2);
  const fixture = smoke ? await import('../glance-desktop/scripts/smoke-beta-fixture.mjs') : null;
  let readySent = false;
  let stopQueued = false;
  function notifyAccountStopped() {
    stopQueued = true;
    if (!readySent || !process.connected || !process.send) return;
    stopQueued = false;
    process.send(accountStoppedMessage(token), () => {});
  }
  const bridge = createBridge({
    sessionToken: token,
    requireSessionToken: true,
    onAccountStopped: notifyAccountStopped,
    ...(fixture ? { runGhRaw: fixture.createFakeGh(smokeDir), initialOwner: '' } : {}),
  });
  const server = startBridgeServer(bridge, { sessionToken: token, requireSessionToken: true, ...(smoke ? { refreshIntervalMs: 500 } : {}) });
  if (process.send) {
    server.once('listening', () => {
      const message = readyMessage(token, server.address());
      if (message && process.connected) {
        process.send(message);
        readySent = true;
        if (stopQueued) notifyAccountStopped();
      }
    });
    server.once('error', (err) => {
      if (process.connected) process.send({ type: 'workbench-bridge-start-error', code: err.code }, () => process.exit(1));
      else process.exit(1);
    });
    process.once('disconnect', () => { server.close(); process.exit(0); });
  }
}
