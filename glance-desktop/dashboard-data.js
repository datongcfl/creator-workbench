const { buildPatrolSnapshot } = require('./patrol-report');
const { firstRunNotice, hasNotice } = require('./first-run-status');
const ROUTES = { summary: '/api/summary?identityOnly=1&includeStars=0', repos: '/api/repos?scope=all', stars: '/api/stars', activity: '/api/activity?includeFeatured=0', inbox: '/api/inbox' };
const SOURCE_NAMES = { summary: '账号摘要', repos: '仓库', stars: '星标', activity: '动态', inbox: '待办' };
const DEADLINES = { summary: 8000, repos: 8000, stars: 4500, activity: 8000, inbox: 10000 };
const record = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const str = (v) => typeof v === 'string';
const text = (v) => str(v) && v.length > 0;
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const list = (v, item) => Array.isArray(v) && v.every(item);
const uniqueIds = (items) => new Set(items.map(item => item.id)).size === items.length;
const stableId = (v) => typeof v === 'string' && /^[1-9]\d*$/.test(v);
const repo = (v) => record(v) && stableId(v.id) && text(v.name) && text(v.url) && typeof v.isPrivate === 'boolean';
const star = (v) => record(v) && stableId(v.id) && text(v.fullName) && text(v.url) && str(v.starsText) && (!('stars' in v) || count(v.stars));
const part = (v) => record(v) && text(v.fullName) && text(v.url) && str(v.starsText) &&
  count(v.stars) && str(v.updatedText) && str(v.licenseName) &&
  ['safeLicense', 'activeRecently'].every((key) => typeof v[key] === 'boolean') &&
  (typeof v.alreadyStarred === 'boolean' || v.alreadyStarred === null);
const normalizeCardText = (v) => ({
  ...v,
  description: str(v.description) ? v.description : '',
  language: str(v.language) ? v.language : '',
});
const event = (v) => record(v) && str(v.repo) && str(v.action) && str(v.timeText) && text(v.url);
const inboxItem = (v) => record(v) && text(v.id) && (v.kind === 'pr' || v.kind === 'issue') && text(v.repo) && count(v.number) && v.number > 0 && str(v.title) && text(v.url);
const valid = {
  summary: (v) => text(v.owner) &&
    ((v.identityOnly === true && v.totalRepos === null && v.publicCount === null && v.privateCount === null) ||
      (count(v.totalRepos) && count(v.publicCount) && count(v.privateCount) && v.totalRepos === v.publicCount + v.privateCount)) && (v.recentStarsCount === null || count(v.recentStarsCount)) && str(v.latestUpdate),
  repos: (v) => count(v.count) && list(v.items, repo) && uniqueIds(v.items) && v.count === v.items.length,
  stars: (v) => count(v.count) && list(v.items, star) && uniqueIds(v.items) && v.count === v.items.length,
  activity: (v) => list(v.featured, repo) && list(v.events, event),
  parts: (v) => text(v.effectiveQuery) && list(v.items, part),
  inbox: (v) => count(v.totalCount) && count(v.prCount) && count(v.issueCount) && count(v.returnedCount) &&
    list(v.items, inboxItem) && uniqueIds(v.items) && v.returnedCount === v.items.length && v.totalCount >= v.returnedCount && v.prCount + v.issueCount === v.returnedCount &&
    v.prCount === v.items.filter((item) => item.kind === 'pr').length && v.issueCount === v.items.filter((item) => item.kind === 'issue').length &&
    (v.totalCount === v.returnedCount || v.truncated === true) &&
    (!('prTotalCount' in v) || (count(v.prTotalCount) && v.prTotalCount >= v.prCount)) &&
    (!('issueTotalCount' in v) || (count(v.issueTotalCount) && v.issueTotalCount >= v.issueCount)) &&
    (!('prTotalCount' in v) || !('issueTotalCount' in v) || v.prTotalCount + v.issueTotalCount === v.totalCount),
  patrol: (v) => text(v.checkedAt) && Number.isFinite(Date.parse(v.checkedAt)) && count(v.totalRepos) &&
    count(v.openPrs) && count(v.openIssues) && count(v.urgentCount) && list(v.findings, (f) => record(f) && text(f.id) && text(f.title)) &&
    (!('returnedFindingsCount' in v) || (count(v.returnedFindingsCount) && v.returnedFindingsCount === v.findings.length)) &&
    (!('totalFindingsCount' in v) || (count(v.totalFindingsCount) && v.totalFindingsCount >= v.findings.length && (v.totalFindingsCount === v.findings.length || v.truncated === true))) &&
    (!('sourceTruncated' in v) || typeof v.sourceTruncated === 'boolean') &&
    (!('findingsTruncated' in v) || typeof v.findingsTruncated === 'boolean'),
};
const validMeta = (v) => ['stale', 'partial', 'truncated'].every((k) => !(k in v) || typeof v[k] === 'boolean') &&
  (!('fetchedAt' in v) || v.fetchedAt === null || (str(v.fetchedAt) && Number.isFinite(Date.parse(v.fetchedAt))));
function validateBridgePayload(source, v) {
  if (!record(v) || !validMeta(v) || !valid[source]?.(v)) throw new Error('数据格式错误，未计入成功结果');
  if (source === 'repos' || source === 'stars' || source === 'parts') return { ...v, items: v.items.map(normalizeCardText) };
  if (source === 'activity') return { ...v, featured: v.featured.map(normalizeCardText) };
  return v;
}
// Search results and detail reads happen separately. Never run a review for a newer entry
// under the old list row. Normalize valid times rather than comparing ISO spelling.
function assertInboxRevision(version, detail) {
  const time = (v) => typeof v === 'string' && v.length > 0 ? Date.parse(v) : NaN;
  if (!record(version) || !record(detail) || !str(version.title) || version.title !== detail.title ||
      !Number.isFinite(time(version.updatedAt)) || time(version.updatedAt) !== time(detail.updatedAt) ||
      (version.headRefOid != null && (!text(version.headRefOid) || version.headRefOid !== detail.headRefOid))) {
    throw new Error('审片条目已更新或无法核对版本，请刷新审片队列后重试。');
  }
}

async function decodeBridgeResponse(response, signal) {
  try { return { ok: response.ok, status: response.status, json: await response.json() }; }
  catch (err) {
    if (signal?.aborted) throw err;
    return { ok: false, status: response.status, json: { error: '响应不是有效 JSON' } };
  }
}
async function withDeadline(run, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { reject(new Error('读取超时，请重试')); controller.abort(); }, timeoutMs);
  });
  try { return await Promise.race([Promise.resolve().then(() => run(controller.signal)), deadline]); }
  finally { clearTimeout(timer); }
}
// Emit repository results independently of slower auxiliary requests.
async function loadDashboardData(read, forceRefresh = false, { deadlines = {}, onSource, publicDiagnostics = false } = {}) {
  const results = await Promise.all(Object.entries(ROUTES).map(async ([source, route]) => {
    try {
      const url = forceRefresh ? `${route}${route.includes('?') ? '&' : '?'}refresh=1` : route;
      const result = await withDeadline((signal) => read(url, 'GET', undefined, { signal }), deadlines[source] ?? DEADLINES[source]);
      if (!result?.ok) {
        const body = result?.json;
        const code = hasNotice(body?.code) ? body.code : body?.code === 'SESSION_FORBIDDEN' ? 'BRIDGE_UNAVAILABLE' : 'GH_UNAVAILABLE';
        return [source, { ok: false, code, error: publicDiagnostics ? firstRunNotice(code).title : body?.error || `HTTP ${result?.status ?? '未知'}` }];
      }
      const validated = validateBridgePayload(source, result.json);
      const json = publicDiagnostics ? { ...validated,
        staleError: validated.stale ? '回源失败，当前显示历史缓存' : null,
        partialError: validated.partial ? '部分数据不可用' : null,
      } : validated;
      if (source === 'repos') onSource?.(source, json);
      return [source, { ok: true, json }];
    } catch (err) {
      const code = err instanceof TypeError ? 'BRIDGE_UNAVAILABLE' : 'GH_UNAVAILABLE';
      return [source, { ok: false, code, error: publicDiagnostics ? firstRunNotice(code).title : err?.message || '数据读取失败' }];
    }
  }));
  const out = { refreshFailed: false, refreshError: null, inboxError: null, connectionNotice: null, patrol: null, patrolError: null };
  if (results.some(([, result]) => result.code === 'GH_ACCOUNT_CHANGED')) {
    const notice = firstRunNotice('GH_ACCOUNT_CHANGED');
    return { ...out, state: 'failed', dataError: notice.title, connectionNotice: notice,
      summary: null, repos: null, stars: null, activity: null, inbox: null };
  }
  const errors = [];
  let stale = false;
  let incomplete = false;
  for (const [source, result] of results) {
    const label = publicDiagnostics ? SOURCE_NAMES[source] : source;
    out[source] = result.ok ? result.json : null;
    if (!result.ok) {
      const msg = `${label}：${result.error}`;
      errors.push(msg);
      if (source === 'inbox') out.inboxError = msg;
      continue;
    }
    if (result.json.stale) { stale = true; errors.push(`${label}：${(publicDiagnostics ? '历史缓存，回源失败' : result.json.staleError) || '历史缓存，回源失败'}`); }
    if (result.json.partial || result.json.truncated) { incomplete = true; errors.push(`${label}：${(publicDiagnostics ? undefined : result.json.partialError) || result.json.truncationWarning || '数据不完整'}`); }
  }
  if (publicDiagnostics && !out.repos) {
    const primary = results.filter(([source, result]) => (source === 'repos' || source === 'summary') && !result.ok).map(([, result]) => result.code);
    const code = ['GH_NOT_INSTALLED', 'GH_NOT_LOGGED_IN', 'GH_AUTH_REJECTED', 'BRIDGE_UNAVAILABLE', 'GH_UNAVAILABLE'].find((c) => primary.includes(c));
    if (code) out.connectionNotice = firstRunNotice(code);
  }
  // Other independently fetched totals and feature rows cannot describe this list.
  const repos = out.repos?.items;
  if (out.summary) {
    out.summary = {
      ...out.summary,
      totalRepos: repos?.length ?? null,
      publicCount: repos?.filter((r) => !r.isPrivate).length ?? null,
      privateCount: repos?.filter((r) => r.isPrivate).length ?? null,
      latestUpdate: repos?.[0]?.updatedText || '未知',
      fetchedAt: out.repos?.fetchedAt,
      stale: Boolean(out.repos?.stale),
      recentStarsCount: out.stars?.count ?? null,
      starsTruncated: Boolean(out.stars?.truncated || out.stars?.partial),
    };
  }
  if (out.activity) out.activity = { ...out.activity, featured: repos?.slice(0, 5) ?? [] };
  if (out.summary?.owner && out.repos && out.inbox) {
    const meta = (data) => ({ data, stale: data.stale, staleError: data.staleError, fetchedAt: data.fetchedAt });
    out.patrol = buildPatrolSnapshot(out.summary.owner, meta(out.repos), meta(out.inbox), Date.now, { displayLimit: null });
  } else {
    out.patrolError = '无法核对本次仓库与审片数据，巡检结果尚未确认。';
  }
  out.dataError = errors.join('；') || null;
  const failed = results.filter(([, r]) => !r.ok).length;
  out.state = failed === results.length ? 'failed' : stale ? 'stale' : failed || incomplete ? 'partial' : 'complete';
  if (forceRefresh && out.state !== 'complete') { out.refreshFailed = true; out.refreshError = out.dataError; }
  return out;
}
module.exports = { assertInboxRevision, decodeBridgeResponse, loadDashboardData, validateBridgePayload, withDeadline };
