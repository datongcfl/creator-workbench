// Shared, pure read-only GitHub parts search helpers.
// Used by both glance-github/github-bridge.mjs and glance-desktop/workbench-mcp.mjs.
const SEARCH_QUALIFIERS = new Set([
  'is', 'org', 'user', 'repo', 'in', 'stars', 'language', 'fork', 'archived',
  'topic', 'license', 'created', 'pushed', 'size', 'mirror', 'template',
  'good-first-issues', 'help-wanted-issues',
]);

const SAFE_LICENSES = new Set(['mit', 'apache-2.0', 'bsd-2-clause', 'bsd-3-clause', 'isc']);
const FULL_NAME_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_REPO_URL_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/;
const LANGUAGE_RE = /^[A-Za-z0-9_+#.-]{1,40}$/;

function cleanLanguage(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw || raw === '文档' || raw === '通用') return '';
  const withoutQualifier = raw.replace(/^language:/i, '').trim();
  if (!LANGUAGE_RE.test(withoutQualifier)) return '';
  return withoutQualifier;
}

function tokenizeQuery(text, language) {
  const cleanLang = cleanLanguage(language).toLowerCase();
  const normalized = String(text == null ? '' : text)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/["'`“”‘’]/g, ' ');
  const tokens = [];
  const seen = new Set();
  for (const rawToken of normalized.split(/\s+/)) {
    let token = rawToken.trim();
    if (!token) continue;
    // Strip any GitHub search qualifier (is:, org:, user:, repo:, in:, stars:,
    // language:, fork:, archived:, etc.) so free text cannot inject filters.
    if (/^[A-Za-z][A-Za-z-]*:/.test(token)) continue;
    token = token.replace(/^[,;()]+|[,;()]+$/g, '');
    if (!token) continue;
    const lower = token.toLowerCase();
    if (cleanLang && lower === cleanLang) continue;
    if (seen.has(lower)) continue;
    seen.add(lower);
    tokens.push(token);
    if (tokens.length >= 6) break;
  }
  return tokens;
}

function buildPartsSearchQuery({ query, searchTerms, language, starsMin = 0 } = {}) {
  const cleanLang = cleanLanguage(language);
  const freeText = String(searchTerms || '').trim() || String(query || '').trim();
  const tokens = tokenizeQuery(freeText, cleanLang);
  const floor = Number.isFinite(Number(starsMin)) && Number(starsMin) > 0
    ? Math.floor(Number(starsMin))
    : 0;
  const parts = [...tokens, 'is:public', 'archived:false'];
  if (cleanLang) parts.push(`language:${cleanLang}`);
  if (floor > 0) parts.push(`stars:>=${floor}`);
  const raw = parts.join(' ');
  return {
    raw,
    encoded: encodeURIComponent(raw),
    tokens,
    language: cleanLang,
    starsMin: floor,
  };
}

function buildPartsSearchUrl(options = {}) {
  const built = buildPartsSearchQuery(options);
  return {
    ...built,
    apiPath: `search/repositories?q=${built.encoded}&sort=stars&order=desc&per_page=12`,
  };
}

function formatCount(n) {
  const num = Number(n) || 0;
  if (num >= 10000) return `${(num / 10000).toFixed(1)}w`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

function formatRelativeZh(iso, nowMs = Date.now()) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '未知';
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} 天前`;
  return `${Math.floor(days / 30)} 个月前`;
}

function normalizePublicRepo(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.private !== false) return null;
  if (String(raw.visibility || '').toLowerCase() !== 'public') return null;
  const fullName = typeof raw.full_name === 'string' ? raw.full_name.trim() : '';
  if (!FULL_NAME_RE.test(fullName)) return null;
  const url = typeof raw.html_url === 'string' ? raw.html_url.trim() : '';
  if (!GITHUB_REPO_URL_RE.test(url)) return null;
  const licenseKey = String(raw.license?.key || '').toLowerCase();
  const updatedAt = String(raw.pushed_at || raw.updated_at || '');
  const updatedMs = Date.parse(updatedAt);
  const ageDays = Number.isFinite(updatedMs) ? Math.max(0, Math.floor((nowMs - updatedMs) / 86400000)) : 999;
  const stars = Number(raw.stargazers_count) || 0;
  return {
    fullName,
    description: typeof raw.description === 'string' && raw.description.trim() ? raw.description : '暂无简介',
    language: typeof raw.language === 'string' && raw.language.trim() ? raw.language : '通用',
    stars,
    starsText: formatCount(stars),
    updatedText: formatRelativeZh(updatedAt, nowMs),
    updatedAt,
    activeRecently: ageDays <= 365,
    licenseName: raw.license?.name || '未标明协议',
    licenseKey,
    safeLicense: SAFE_LICENSES.has(licenseKey),
    url: url.replace(/\/+$/, ''),
  };
}

function starTiersFor(minStars) {
  const floor = Number(minStars) > 0 ? Math.floor(Number(minStars)) : 100;
  const tiers = [floor];
  if (floor > 20) tiers.push(20);
  if (floor > 0) tiers.push(0);
  return [...new Set(tiers)];
}

async function searchPartsWithLadder({
  runGhJson,
  query,
  searchTerms,
  language,
  minStars,
  timeoutMs = 10000,
  now = () => Date.now(),
} = {}) {
  if (typeof runGhJson !== 'function') throw new Error('GitHub 检索通道不可用');
  const effectiveInput = String(searchTerms || '').trim() || String(query || '').trim();
  if (!effectiveInput) throw new Error('请输入要找的配件关键词');
  const tiers = starTiersFor(minStars);
  const nowMs = now();
  let last = null;
  const seen = new Set();
  const accumulated = [];
  for (const starsMin of tiers) {
    const built = buildPartsSearchUrl({ query, searchTerms, language, starsMin });
    const response = await runGhJson(['api', built.apiPath], { timeoutMs });
    if (!response || typeof response !== 'object' || !Array.isArray(response.items)) {
      throw new Error('GitHub 配件列表格式错误');
    }
    for (const raw of response.items) {
      const item = normalizePublicRepo(raw, nowMs);
      if (!item) continue;
      const key = item.fullName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      accumulated.push(item);
    }
    const effectiveQuery = built.tokens.join(' ') || effectiveInput;
    last = {
      effectiveQuery,
      starFloorUsed: starsMin,
      items: accumulated.slice(0, 12),
      built,
    };
    if (accumulated.length >= 3) break;
  }
  return last;
}

module.exports = {
  SEARCH_QUALIFIERS,
  SAFE_LICENSES,
  FULL_NAME_RE,
  GITHUB_REPO_URL_RE,
  cleanLanguage,
  tokenizeQuery,
  buildPartsSearchQuery,
  buildPartsSearchUrl,
  normalizePublicRepo,
  starTiersFor,
  searchPartsWithLadder,
  formatCount,
  formatRelativeZh,
};
