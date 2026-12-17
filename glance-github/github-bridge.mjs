import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HOST = '127.0.0.1';
const PORT = 4782;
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

const cache = new Map();
const inflight = new Map();
let cachedOwner = process.env.GITHUB_OWNER ? String(process.env.GITHUB_OWNER).trim() : '';

async function resolveOwner() {
  if (cachedOwner) return cachedOwner;
  const login = (await runGhRaw(['api', 'user', '--jq', '.login'])).trim();
  if (!login) {
    throw new Error('未能识别当前 gh 登录账号，请先执行 gh auth login');
  }
  cachedOwner = login;
  return cachedOwner;
}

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

function daysSince(iso) {
  if (!iso) return 999;
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
}

function formatCount(n) {
  const num = Number(n) || 0;
  if (num >= 10000) return `${(num / 10000).toFixed(1)}w`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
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

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

async function runGhRaw(args) {
  const { stdout } = await execFileAsync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

async function runGhJson(args) {
  const stdout = await runGhRaw(args);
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
  const owner = await resolveOwner();
  return getCached('repos', async () => {
    const raw = await runGhJson([
      'repo',
      'list',
      owner,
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
        updatedAt: r.updatedAt,
        url: r.url,
      }));
  });
}

async function loadStars() {
  const owner = await resolveOwner();
  return getCached('stars', async () => {
    const raw = await runGhJson(['api', `users/${owner}/starred?per_page=60`]);
    return raw.map((r) => ({
      fullName: r.full_name,
      description: r.description || '开源项目',
      language: r.language || '通用',
      starsText: formatCount(r.stargazers_count),
      url: r.html_url,
    }));
  });
}

function mapEventZh(ev, owner) {
  const repo = ev.repo?.name?.replace(`${owner}/`, '') || '仓库';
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

async function loadActivity() {
  const owner = await resolveOwner();
  return getCached('activity', async () => {
    const [repos, rawEvents] = await Promise.all([
      loadAllRepos(),
      runGhJson(['api', `users/${owner}/events?per_page=15`]),
    ]);
    const featured = repos.slice(0, 5);
    const events = rawEvents.slice(0, 10).map((ev) => mapEventZh(ev, owner));
    return { featured, events };
  });
}

async function loadSummary() {
  const [owner, repos, stars] = await Promise.all([resolveOwner(), loadAllRepos(), loadStars()]);
  const publicCount = repos.filter((r) => !r.isPrivate).length;
  const privateCount = repos.filter((r) => r.isPrivate).length;
  return {
    owner,
    totalRepos: repos.length,
    publicCount,
    privateCount,
    recentStarsCount: stars.length,
    latestUpdate: repos[0]?.updatedText || '未知',
  };
}

async function loadInbox() {
  const owner = await resolveOwner();
  return getCached('inbox', async () => {
    const [prs, issues] = await Promise.all([
      runGhJson([
        'search',
        'prs',
        '--owner',
        owner,
        '--state',
        'open',
        '--limit',
        '30',
        '--json',
        'repository,number,title,url,author,createdAt,updatedAt,commentsCount',
      ]),
      runGhJson([
        'search',
        'issues',
        '--owner',
        owner,
        '--state',
        'open',
        '--limit',
        '30',
        '--json',
        'repository,number,title,url,author,createdAt,updatedAt,commentsCount',
      ]),
    ]);

    const mapItem = (kind) => (item) => {
      const repo = item.repository?.name || item.repository?.nameWithOwner?.replace(`${owner}/`, '') || 'unknown';
      return {
        id: `${kind}:${repo}#${item.number}`,
        kind,
        repo,
        number: item.number,
        title: item.title,
        url: item.url,
        author: item.author?.login || owner,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        updatedText: formatRelativeZh(item.updatedAt),
        commentsCount: Number(item.commentsCount) || 0,
      };
    };

    const prItems = prs.map(mapItem('pr'));
    const issueItems = issues.map(mapItem('issue'));
    const items = [...prItems, ...issueItems].sort(
      (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt),
    );
    return {
      prCount: prItems.length,
      issueCount: issueItems.length,
      totalCount: items.length,
      items,
    };
  });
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

async function approveInboxItem({ repo: repoRaw, number: numRaw, kind, comment, expectedHeadSha }) {
  const owner = await resolveOwner();
  const repo = assertRepoName(repoRaw);
  const number = assertNumber(numRaw);
  const slug = `${owner}/${repo}`;
  let headSha = '';
  let targetUrl = `https://github.com/${slug}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`;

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

    if (comment && String(comment).trim()) {
      await runGhRaw(['pr', 'comment', String(number), '--repo', slug, '--body', String(comment).trim()]);
    }
    try {
      await runGhRaw(['pr', 'merge', String(number), '--repo', slug, '--merge']);
    } catch {
      await runGhRaw(['pr', 'merge', String(number), '--repo', slug, '--squash']);
    }
  } else {
    if (comment && String(comment).trim()) {
      await runGhRaw(['issue', 'comment', String(number), '--repo', slug, '--body', String(comment).trim()]);
    }
    await runGhRaw(['issue', 'close', String(number), '--repo', slug]);
  }
  cache.delete('inbox');
  cache.delete('repos');
  return { ok: true, owner, repo, number, kind, headSha, url: targetUrl };
}

async function rejectInboxItem({ repo: repoRaw, number: numRaw, kind, reason, closeItem }) {
  const owner = await resolveOwner();
  const repo = assertRepoName(repoRaw);
  const number = assertNumber(numRaw);
  const slug = `${owner}/${repo}`;
  const body = String(reason || '').trim() || '暂不合并，请按建议调整后重新提交。';

  if (kind === 'pr') {
    await runGhRaw(['pr', 'comment', String(number), '--repo', slug, '--body', body]);
    if (closeItem) {
      await runGhRaw(['pr', 'close', String(number), '--repo', slug]);
    }
  } else {
    await runGhRaw(['issue', 'comment', String(number), '--repo', slug, '--body', body]);
    if (closeItem) {
      await runGhRaw(['issue', 'close', String(number), '--repo', slug]);
    }
  }
  cache.delete('inbox');
  return {
    ok: true,
    owner,
    repo,
    number,
    kind,
    closed: Boolean(closeItem),
    url: `https://github.com/${slug}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`,
  };
}

async function buildPatrolReport() {
  const [owner, repos, inbox] = await Promise.all([resolveOwner(), loadAllRepos(), loadInbox()]);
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

  const urgentCount = findings.filter((f) => f.priority === 'P0').length;
  return {
    checkedAt: new Date().toISOString(),
    totalRepos: repos.length,
    openPrs: inbox.prCount,
    openIssues: inbox.issueCount,
    urgentCount,
    findings: findings.slice(0, 24),
  };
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

async function searchParts({ query, searchTerms, language, minStars }) {
  const effectiveQuery = String(searchTerms || '').trim() || fallbackSearchTerms(query);
  const starFloor = Number(minStars) > 0 ? Number(minStars) : 100;

  const runSearch = async (starsMin) => {
    const args = [
      'search',
      'repos',
      effectiveQuery,
      '--sort',
      'stars',
      '--limit',
      '12',
      '--json',
      'fullName,description,language,stargazersCount,updatedAt,license,url',
    ];
    if (starsMin > 0) args.push('--stars', `>=${starsMin}`);
    if (language && String(language).trim()) args.push('--language', String(language).trim());
    return runGhJson(args);
  };

  let raw = await runSearch(starFloor);
  if (!Array.isArray(raw) || raw.length < 3) {
    raw = await runSearch(0);
  }

  const starred = await loadStars();
  const starredSet = new Set(starred.map((s) => s.fullName.toLowerCase()));

  const items = (raw || []).map((r) => {
    const licenseKey = (r.license?.key || '').toLowerCase();
    const ageDays = daysSince(r.updatedAt);
    return {
      fullName: r.fullName,
      description: r.description || '暂无简介',
      language: r.language || '通用',
      stars: Number(r.stargazersCount) || 0,
      starsText: formatCount(r.stargazersCount),
      updatedText: formatRelativeZh(r.updatedAt),
      activeRecently: ageDays <= 365,
      licenseName: r.license?.name || '未标明协议',
      safeLicense: SAFE_LICENSES.has(licenseKey),
      alreadyStarred: starredSet.has(String(r.fullName || '').toLowerCase()),
      url: r.url,
    };
  });

  return { query, effectiveQuery, items };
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

    if (reqUrl.pathname === '/api/whoami') {
      const owner = await resolveOwner();
      payload = { owner, profileUrl: `https://github.com/${owner}` };
    } else if (reqUrl.pathname === '/api/summary') {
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
      await Promise.all([loadAllRepos(), loadStars(), loadActivity(), loadInbox()]);
      payload = { ok: true, summary: await loadSummary() };
    } else if (reqUrl.pathname === '/api/inbox') {
      payload = await loadInbox();
    } else if (reqUrl.pathname === '/api/inbox/detail') {
      payload = await loadInboxDetail(
        reqUrl.searchParams.get('repo') || '',
        reqUrl.searchParams.get('number') || '',
        reqUrl.searchParams.get('kind') || 'pr',
      );
    } else if (reqUrl.pathname === '/api/inbox/approve' && req.method === 'POST') {
      const body = await readJsonBody(req);
      payload = await approveInboxItem(body);
    } else if (reqUrl.pathname === '/api/inbox/reject' && req.method === 'POST') {
      const body = await readJsonBody(req);
      payload = await rejectInboxItem(body);
    } else if (reqUrl.pathname === '/api/patrol') {
      payload = await buildPatrolReport();
    } else if (reqUrl.pathname === '/api/issues/create' && req.method === 'POST') {
      const owner = await resolveOwner();
      const body = await readJsonBody(req);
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
      cache.delete('inbox');
      payload = { ok: true, url: issueUrl };
    } else if (reqUrl.pathname === '/api/parts/search' && req.method === 'POST') {
      const body = await readJsonBody(req);
      payload = await searchParts(body);
    } else if (reqUrl.pathname === '/api/repo/context') {
      payload = await loadRepoContext(reqUrl.searchParams.get('repo') || '');
    } else if (reqUrl.pathname === '/api/parts/star' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const fullName = assertFullName(body.fullName);
      const star = Boolean(body.star);
      await runGhRaw(['api', '-X', star ? 'PUT' : 'DELETE', `user/starred/${fullName}`]);
      cache.delete('stars');
      payload = { ok: true, starred: star };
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
  resolveOwner()
    .then(() => Promise.all([loadAllRepos(), loadStars(), loadActivity(), loadInbox()]))
    .catch(() => {});
  setInterval(() => {
    cache.clear();
    Promise.all([loadAllRepos(), loadStars(), loadActivity(), loadInbox()]).catch(() => {});
  }, CACHE_TTL_MS);
});
