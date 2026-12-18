const ROUTES = { summary: '/api/summary?includeStars=0', repos: '/api/repos?scope=all', stars: '/api/stars', activity: '/api/activity', inbox: '/api/inbox' };
const DEADLINES = { summary: 8000, repos: 8000, stars: 4500, activity: 8000, inbox: 10000 };
const record = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const str = (v) => typeof v === 'string';
const text = (v) => str(v) && v.length > 0;
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const list = (v, item) => Array.isArray(v) && v.every(item);
const repo = (v) => record(v) && text(v.name) && text(v.url) && typeof v.isPrivate === 'boolean';
const star = (v) => record(v) && text(v.fullName) && text(v.url) && str(v.starsText);
const part = (v) => record(v) && text(v.fullName) && text(v.url) && str(v.starsText) &&
  count(v.stars) && str(v.updatedText) && str(v.licenseName) &&
  ['safeLicense', 'activeRecently', 'alreadyStarred'].every((key) => typeof v[key] === 'boolean');
const normalizeCardText = (v) => ({
  ...v,
  description: str(v.description) ? v.description : '',
  language: str(v.language) ? v.language : '',
});
const event = (v) => record(v) && str(v.repo) && str(v.action) && str(v.timeText) && text(v.url);
const inboxItem = (v) => record(v) && text(v.id) && (v.kind === 'pr' || v.kind === 'issue') && text(v.repo) && count(v.number) && v.number > 0 && str(v.title) && text(v.url);
const valid = {
  summary: (v) => text(v.owner) && count(v.totalRepos) && count(v.publicCount) && count(v.privateCount) &&
    v.totalRepos === v.publicCount + v.privateCount && (v.recentStarsCount === null || count(v.recentStarsCount)) && str(v.latestUpdate),
  repos: (v) => count(v.count) && list(v.items, repo) && v.count === v.items.length,
  stars: (v) => count(v.count) && list(v.items, star) && v.count === v.items.length,
  activity: (v) => list(v.featured, repo) && list(v.events, event),
  parts: (v) => text(v.effectiveQuery) && list(v.items, part),
  inbox: (v) => count(v.totalCount) && count(v.prCount) && count(v.issueCount) && count(v.returnedCount) &&
    list(v.items, inboxItem) && v.returnedCount === v.items.length && v.totalCount >= v.returnedCount && v.prCount + v.issueCount === v.returnedCount,
  patrol: (v) => text(v.checkedAt) && Number.isFinite(Date.parse(v.checkedAt)) && count(v.totalRepos) &&
    count(v.openPrs) && count(v.openIssues) && count(v.urgentCount) && list(v.findings, (f) => record(f) && text(f.id) && text(f.title)),
};
const validMeta = (v) => ['stale', 'partial', 'truncated'].every((k) => !(k in v) || typeof v[k] === 'boolean') &&
  (!('fetchedAt' in v) || v.fetchedAt === null || (str(v.fetchedAt) && Number.isFinite(Date.parse(v.fetchedAt))));
function validateBridgePayload(source, v) {
  if (!record(v) || !validMeta(v) || !valid[source]?.(v)) throw new Error('数据格式错误，未计入成功结果');
  if (source === 'repos' || source === 'stars' || source === 'parts') return { ...v, items: v.items.map(normalizeCardText) };
  if (source === 'activity') return { ...v, featured: v.featured.map(normalizeCardText) };
  return v;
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
async function loadDashboardData(read, forceRefresh = false, { deadlines = {}, onSource } = {}) {
  const results = await Promise.all(Object.entries(ROUTES).map(async ([source, route]) => {
    try {
      const url = forceRefresh ? `${route}${route.includes('?') ? '&' : '?'}refresh=1` : route;
      const result = await withDeadline((signal) => read(url, 'GET', undefined, { signal }), deadlines[source] ?? DEADLINES[source]);
      if (!result?.ok) return [source, { ok: false, error: result?.json?.error || `HTTP ${result?.status ?? '未知'}` }];
      const json = validateBridgePayload(source, result.json);
      if (source === 'repos') onSource?.(source, json);
      return [source, { ok: true, json }];
    } catch (err) { return [source, { ok: false, error: err?.message || '数据读取失败' }]; }
  }));
  const out = { refreshFailed: false, refreshError: null, inboxError: null };
  const errors = [];
  let stale = false;
  let incomplete = false;
  for (const [source, result] of results) {
    out[source] = result.ok ? result.json : null;
    if (!result.ok) {
      const msg = `${source}: ${result.error}`;
      errors.push(msg);
      if (source === 'inbox') out.inboxError = msg;
      continue;
    }
    if (result.json.stale) { stale = true; errors.push(`${source}: ${result.json.staleError || '历史缓存，回源失败'}`); }
    if (result.json.partial || result.json.truncated) { incomplete = true; errors.push(`${source}: ${result.json.partialError || result.json.truncationWarning || '数据不完整'}`); }
  }
  if (out.summary) {
    const repos = out.repos?.items;
    const counts = repos ? { totalRepos: repos.length, publicCount: repos.filter((r) => !r.isPrivate).length,
      privateCount: repos.filter((r) => r.isPrivate).length, latestUpdate: repos[0]?.updatedText || '未知',
      fetchedAt: out.repos.fetchedAt, stale: out.repos.stale } : {};
    out.summary = { ...out.summary, ...counts, recentStarsCount: out.stars?.count ?? null };
  }
  out.dataError = errors.join('；') || null;
  const failed = results.filter(([, r]) => !r.ok).length;
  out.state = failed === results.length ? 'failed' : stale ? 'stale' : failed || incomplete ? 'partial' : 'complete';
  if (forceRefresh && out.state !== 'complete') { out.refreshFailed = true; out.refreshError = out.dataError; }
  return out;
}
module.exports = { decodeBridgeResponse, loadDashboardData, validateBridgePayload, withDeadline };
