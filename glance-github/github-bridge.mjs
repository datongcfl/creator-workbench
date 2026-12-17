import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HOST = '127.0.0.1';
const PORT = 4782;
const CACHE_TTL_MS = 3 * 60 * 1000;
const OWNER = 'datongcfl';

const FEATURED_REPOS = [
  'toolbox',
  'radar',
  'piano-silk-template',
  'opportunity-garden',
  'poetry-cloud',
];

const cache = new Map();
const inflight = new Map();

function formatRelativeZh(iso) {
  if (!iso) return '未知';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} 天前`;
  return `${Math.floor(days / 30)} 个月前`;
}

function formatCount(n) {
  const num = Number(n) || 0;
  if (num >= 10000) return `${(num / 10000).toFixed(1)}w`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

async function runGhJson(args) {
  const { stdout } = await execFileAsync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

async function getCached(key, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.data;
  }
  if (inflight.has(key)) {
    return inflight.get(key);
  }
  const promise = loader()
    .then((data) => {
      cache.set(key, { at: Date.now(), data });
      inflight.delete(key);
      return data;
    })
    .catch((err) => {
      inflight.delete(key);
      if (hit) return hit.data;
      throw err;
    });
  inflight.set(key, promise);
  return promise;
}

async function loadAllRepos() {
  return getCached('repos', async () => {
    const raw = await runGhJson([
      'repo',
      'list',
      OWNER,
      '--limit',
      '100',
      '--json',
      'name,description,isPrivate,isFork,primaryLanguage,stargazerCount,updatedAt,url',
    ]);
    return raw
      .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
      .map((r) => ({
        name: r.name,
        description: r.description || '暂无简介',
        isPrivate: Boolean(r.isPrivate),
        visibilityLabel: r.isPrivate ? '私有' : '公开',
        language: r.primaryLanguage?.name || '文档',
        stars: Number(r.stargazerCount) || 0,
        starsText: formatCount(r.stargazerCount),
        updatedText: formatRelativeZh(r.updatedAt),
        updatedDate: (r.updatedAt || '').slice(0, 10),
        url: r.url,
      }));
  });
}

async function loadStars() {
  return getCached('stars', async () => {
    const raw = await runGhJson(['api', `users/${OWNER}/starred?per_page=60`]);
    return raw.map((r) => ({
      fullName: r.full_name,
      description: r.description || '开源项目',
      language: r.language || '通用',
      starsText: formatCount(r.stargazers_count),
      url: r.html_url,
    }));
  });
}

function mapEventZh(ev) {
  const repo = ev.repo?.name?.replace(`${OWNER}/`, '') || '仓库';
  const url = `https://github.com/${ev.repo?.name || OWNER}`;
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

async function loadActivity() {
  return getCached('activity', async () => {
    const [repos, rawEvents] = await Promise.all([
      loadAllRepos(),
      runGhJson(['api', `users/${OWNER}/events?per_page=15`]),
    ]);
    const featured = FEATURED_REPOS
      .map((name) => repos.find((r) => r.name === name))
      .filter(Boolean);
    const events = rawEvents.slice(0, 10).map(mapEventZh);
    return { featured, events };
  });
}

async function loadSummary() {
  const [repos, stars] = await Promise.all([loadAllRepos(), loadStars()]);
  const publicCount = repos.filter((r) => !r.isPrivate).length;
  const privateCount = repos.filter((r) => r.isPrivate).length;
  return {
    owner: OWNER,
    totalRepos: repos.length,
    publicCount,
    privateCount,
    recentStarsCount: stars.length,
    latestUpdate: repos[0]?.updatedText || '未知',
  };
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  try {
    const reqUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    let payload = null;

    if (reqUrl.pathname === '/api/summary') {
      payload = await loadSummary();
    } else if (reqUrl.pathname === '/api/repos') {
      const scope = reqUrl.searchParams.get('scope') || 'all';
      const all = await loadAllRepos();
      const items = scope === 'public'
        ? all.filter((r) => !r.isPrivate)
        : scope === 'private'
          ? all.filter((r) => r.isPrivate)
          : all;
      payload = { scope, count: items.length, items };
    } else if (reqUrl.pathname === '/api/stars') {
      const items = await loadStars();
      payload = { count: items.length, items };
    } else if (reqUrl.pathname === '/api/activity') {
      payload = await loadActivity();
    } else if (reqUrl.pathname === '/api/refresh') {
      cache.clear();
      await Promise.all([loadAllRepos(), loadStars(), loadActivity()]);
      payload = { ok: true, summary: await loadSummary() };
    } else {
      res.writeHead(404, { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    res.writeHead(200, {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(payload));
  } catch (err) {
    res.writeHead(500, { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: err?.message || 'GitHub Bridge Error' }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`GitHub Bridge listening at http://${HOST}:${PORT}`);
  // 启动时立即后台预热，确保 Glance 请求毫秒级响应不超时
  Promise.all([loadAllRepos(), loadStars(), loadActivity()]).catch(() => {});
  setInterval(() => {
    cache.clear();
    Promise.all([loadAllRepos(), loadStars(), loadActivity()]).catch(() => {});
  }, CACHE_TTL_MS);
});
