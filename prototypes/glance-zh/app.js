import {
  CREATOR_PROFILE,
  INITIAL_PROJECTS,
  HIDDEN_RESIDUE_DIRS,
  INITIAL_REVIEWS,
  INITIAL_INBOX,
  LONG_TEXT_SAMPLE,
} from '../shared/data.js';
import { ICONS } from '../shared/icons.js';
import { mountArtCanvases, stopArtCanvases } from '../shared/art-canvases.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const AI_TOOL_LINKS = [
  { name: 'Google AI 全家桶', sub: 'Gemini · AI Studio · Antigravity', url: 'https://aistudio.google.com/' },
  { name: 'ChatGPT 订阅', sub: '创意推演 · 代码审查', url: 'https://chatgpt.com/' },
  { name: 'Muse 媒体空间', sub: '试片 · 截图 · 角色素材暂存', url: '#muse' },
  { name: '国内 Agent / 大模型', sub: 'DeepSeek · 豆包 · 扣子', url: 'https://chat.deepseek.com/' },
  { name: '本地创作软件', sub: 'Remotion · 剪映 · 立创 EDA · Suno', url: '#local-tools' },
];

const CHANNELS = [
  { abbr: 'AG', name: '24h 云上 Agent', sub: 'datongcfl-agent · 监听 31 仓', live: true },
  { abbr: 'PC', name: '本机轻桥接', sub: 'Windows D:\\ & F:\\ 已就绪', live: true },
  { abbr: '陈', name: '抖音「AI陈」', sub: '2 条反吹牛选题待拍', live: false },
  { abbr: '硬', name: '电子硬件台', sub: 'ESP32 墨水屏 · 休眠 14 天', live: false },
];

const DOMAIN_QUICK_BUTTONS = [
  { id: 'tool', label: 'AI 工具' },
  { id: 'media', label: '视频' },
  { id: 'music', label: '音乐' },
  { id: 'hardware', label: '电子产品' },
  { id: 'social', label: '自媒体' },
];

const DOMAIN_SPARKLINES = [
  { name: 'AI 工具开发', sub: '活跃 4 个真身', count: '12', pts: '0,18 12,14 24,16 36,9 48,11 60,4', up: true },
  { name: '视频与自媒体', sub: 'my-video · AI陈', count: '8', pts: '0,16 12,15 24,10 36,12 48,6 60,5', up: true },
  { name: 'AI 音乐与可视化', sub: 'Suno · 绢本钢琴', count: '5', pts: '0,14 12,12 24,13 36,11 48,9 60,8', up: true },
  { name: '电子产品 / 硬件', sub: 'ESP32 · 立创 EDA', count: '3', pts: '0,10 12,12 24,14 36,13 48,15 60,14', up: false },
  { name: '公开精品展厅', sub: 'datongcfl.github.io', count: '5', pts: '0,19 12,18 24,15 36,12 48,8 60,3', up: true },
];

export function initGlanceWorkbench() {
  const params = new URLSearchParams(window.location.search);

  const state = {
    page: ['overview', 'projects', 'inbox', 'showcase'].includes(params.get('page'))
      ? params.get('page')
      : 'overview',
    projFilter: 'all', // 'all' | 'active' | 'sleeping'
    inboxFilter: 'all', // 'all' | 'github' | 'topic' | 'muse'
    uiState: ['normal', 'loading', 'empty', 'error', 'long'].includes(params.get('state'))
      ? params.get('state')
      : 'normal',
    showHiddenDirs: false,
    qaOpen: false,
    newModalOpen: false,
    newDomain: 'tool',
    selectedWorkId: params.get('work') || null,
    inspectReviewId: null,
    handoffWorkId: null,
    cmdOpen: false,
    cmdQuery: '',
    rejectingId: null,
    busyKey: null,
    toast: null,
    toastTimer: null,
    projects: structuredClone(INITIAL_PROJECTS),
    reviews: structuredClone(INITIAL_REVIEWS),
    inbox: structuredClone(INITIAL_INBOX),
  };

  const root = document.getElementById('app-root');
  if (!root) return;

  function syncUrl() {
    const next = new URLSearchParams();
    if (state.page !== 'overview') next.set('page', state.page);
    if (state.selectedWorkId) next.set('work', state.selectedWorkId);
    if (state.uiState !== 'normal') next.set('state', state.uiState);
    const qs = next.toString();
    const url = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, '', url);
  }

  function showToast(message, undoFn = null) {
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toast = { message, undoFn };
    render();
    state.toastTimer = setTimeout(() => {
      state.toast = null;
      render();
    }, 5000);
  }

  function getProjectDisplay(p) {
    if (state.uiState !== 'long') return p;
    return {
      ...p,
      title: `${p.indexLabel} · ${LONG_TEXT_SAMPLE.title}`,
      subtitle: LONG_TEXT_SAMPLE.subtitle,
      categoryLabel: LONG_TEXT_SAMPLE.tag,
    };
  }

  function renderArtMedia(p) {
    if (p.artType === 'image') {
      return `
        <div class="art-frame">
          <img src="${escapeHtml(p.imageSrc)}" alt="${escapeHtml(p.imageAlt || p.title)}" loading="lazy" />
        </div>
      `;
    }
    return `
      <div class="art-frame">
        <canvas class="art-canvas" data-art="${escapeHtml(p.artKey)}" aria-label="${escapeHtml(p.title)}"></canvas>
      </div>
    `;
  }

  function renderHeader() {
    const tabs = [
      { id: 'overview', label: '总览' },
      { id: 'projects', label: '项目真身' },
      { id: 'inbox', label: '零件与灵感' },
      { id: 'showcase', label: '公开主页预览' },
    ];
    return `
      <header class="g-header">
        <div class="container g-header-inner">
          <div class="g-header-left">
            <a class="g-logo" href="../index.html" title="个人工作台 · 返回方案页">工</a>
            <nav class="g-nav" aria-label="工作台主导航">
              ${tabs.map((t) => `
                <button type="button" class="g-nav-btn ${state.page === t.id ? 'is-active' : ''}" data-action="set-page" data-page="${t.id}">
                  ${t.label}
                </button>
              `).join('')}
            </nav>
          </div>
          <div class="g-header-right">
            <button type="button" class="g-btn-amber" data-action="open-new-project">+ 新建项目</button>
            <button type="button" class="g-btn-ghost" data-action="open-cmd" aria-label="打开快捷搜索">
              ${ICONS.search}<span>搜索</span><kbd>⌘K</kbd>
            </button>
          </div>
        </div>
      </header>
    `;
  }

  function renderCalendarWidget() {
    const days = Array.from({ length: 31 }, (_, i) => i + 1);
    const activeDays = new Set([2, 4, 6, 8, 9, 11, 13, 14, 15, 16]);
    // 2026-12-01 is Tuesday (offset 1 from Mon)
    const blanks = 1;
    return `
      <section class="g-widget-wrap">
        <div class="g-widget-head">
          <span class="g-widget-label">本月节奏</span>
          <span class="cal-meta">2026-12</span>
        </div>
        <div class="g-card">
          <div class="cal-top">
            <span class="cal-month">十二月</span>
            <span class="cal-sub-zh num">第 51 周 · 活跃 10 天</span>
          </div>
          <div class="cal-grid">
            <span class="cal-wd">一</span><span class="cal-wd">二</span><span class="cal-wd">三</span>
            <span class="cal-wd">四</span><span class="cal-wd">五</span><span class="cal-wd">六</span><span class="cal-wd">日</span>
            ${Array.from({ length: blanks }, () => '<span></span>').join('')}
            ${days.map((d) => {
              const cls = [
                'cal-day',
                d === 16 ? 'is-today' : '',
                activeDays.has(d) ? 'has-work' : '',
              ].filter(Boolean).join(' ');
              return `<span class="${cls}">${d}</span>`;
            }).join('')}
          </div>
        </div>
      </section>
    `;
  }

  function renderToolsWidget() {
    return `
      <section class="g-widget-wrap">
        <div class="g-widget-head">
          <span class="g-widget-label">AI 与工具直达</span>
        </div>
        <div class="g-card">
          <div class="tool-list">
            ${AI_TOOL_LINKS.map((t) => {
              const isLocal = t.url.startsWith('#');
              if (isLocal) {
                return `
                  <div class="tool-row">
                    <button type="button" class="tool-link" data-action="launch-tool" data-name="${escapeHtml(t.name)}">
                      <span>${escapeHtml(t.name)}</span>
                      <span class="tool-arrow" aria-hidden="true">›</span>
                    </button>
                    <span class="tool-sub">${escapeHtml(t.sub)}</span>
                  </div>
                `;
              }
              return `
                <div class="tool-row">
                  <a class="tool-link" href="${escapeHtml(t.url)}" target="_blank" rel="noreferrer">
                    <span>${escapeHtml(t.name)}</span>
                    <span class="tool-arrow" aria-hidden="true">↗</span>
                  </a>
                  <span class="tool-sub">${escapeHtml(t.sub)}</span>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </section>
    `;
  }

  function renderChannelsWidget() {
    return `
      <section class="g-widget-wrap">
        <div class="g-widget-head">
          <span class="g-widget-label">后台运行通道</span>
        </div>
        <div class="g-card">
          <div class="channel-list">
            ${CHANNELS.map((c) => `
              <div class="channel-row">
                <div class="channel-avatar">
                  <span>${escapeHtml(c.abbr)}</span>
                  ${c.live ? '<span class="online-dot" aria-hidden="true"></span>' : ''}
                </div>
                <div class="channel-info">
                  <div class="channel-head-row">
                    <span class="channel-title truncate">${escapeHtml(c.name)}</span>
                    ${c.live ? '<span class="channel-live-tag">在线</span>' : ''}
                  </div>
                  <span class="channel-sub truncate">${escapeHtml(c.sub)}</span>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      </section>
    `;
  }

  function renderProjectsWidget() {
    let list = state.projects.map(getProjectDisplay);
    if (state.projFilter === 'active') list = list.filter((p) => p.updatedAt >= '2026-12-10' || p.stage === '0.7');
    if (state.projFilter === 'sleeping') list = list.filter((p) => p.updatedAt < '2026-12-10');

    return `
      <section class="g-widget-wrap">
        <div class="g-widget-head">
          <div class="g-widget-tabs">
            <span class="g-widget-label">正在推进的项目</span>
            <button type="button" class="g-tab-link ${state.projFilter === 'all' ? 'is-active' : ''}" data-action="set-proj-filter" data-val="all">全部</button>
            <button type="button" class="g-tab-link ${state.projFilter === 'active' ? 'is-active' : ''}" data-action="set-proj-filter" data-val="active">最近活跃</button>
            <button type="button" class="g-tab-link ${state.projFilter === 'sleeping' ? 'is-active' : ''}" data-action="set-proj-filter" data-val="sleeping">休眠待续</button>
          </div>
          <button type="button" class="g-tab-link" data-action="open-new-project">+ 新建</button>
        </div>

        <div class="g-card">
          <div class="proj-list">
            ${list.map((p) => `
              <article class="proj-item min-w-0">
                <div class="proj-head">
                  <button type="button" class="proj-title-btn" data-action="open-work" data-id="${p.id}">
                    ${escapeHtml(p.title)}
                  </button>
                  <div class="switch-wrap">
                    <span class="switch-state-text">${p.published ? '已上架主页' : '仅工坊'}</span>
                    <button type="button" role="switch" aria-checked="${p.published}" aria-label="切换${escapeHtml(p.title)}上架展厅" class="switch-btn ${p.published ? 'is-on' : ''}" data-action="toggle-publish" data-id="${p.id}">
                      <span class="switch-thumb"></span>
                    </button>
                  </div>
                </div>
                <div class="proj-meta">
                  <span>${escapeHtml(p.categoryLabel)}</span>
                  <span>·</span>
                  <span>${escapeHtml(p.stageLabel)}</span>
                  <span>·</span>
                  <span class="num">${escapeHtml(p.updatedAt)}</span>
                  <span>·</span>
                  <span class="truncate">${escapeHtml(p.localPath)}</span>
                </div>
                <div class="proj-actions">
                  <button type="button" class="inline-act" data-action="simulate-launch" data-id="${p.id}">${ICONS.rocket}<span>继续开工</span></button>
                  <button type="button" class="inline-act" data-action="open-handoff" data-id="${p.id}">${ICONS.copy}<span>跨 AI 接力棒</span></button>
                  <button type="button" class="inline-act" data-action="open-work" data-id="${p.id}">详情 (${p.comments.length})</button>
                </div>
              </article>
            `).join('')}
          </div>

          <div class="residue-bar">
            <button type="button" class="inline-act" data-action="toggle-hidden-dirs">
              ${state.showHiddenDirs ? '收起历史测试残留' : `已自动隐藏 ${HIDDEN_RESIDUE_DIRS.length} 个历史测试残留目录（点击查看）`}
            </button>
            ${state.showHiddenDirs ? `
              <ul class="residue-ul">
                ${HIDDEN_RESIDUE_DIRS.map((d) => `<li><code>${escapeHtml(d.name)}</code> · ${escapeHtml(d.reason)}</li>`).join('')}
              </ul>
            ` : ''}
          </div>
        </div>
      </section>
    `;
  }

  function renderVideosStripWidget() {
    const items = state.projects.slice(0, 5).map(getProjectDisplay);
    return `
      <section class="g-widget-wrap">
        <div class="g-widget-head">
          <span class="g-widget-label">代表作与成品墙（点击看详情与程序员点评）</span>
          <button type="button" class="g-tab-link" data-action="set-page" data-page="showcase">预览公开主页 →</button>
        </div>
        <div class="g-card">
          <div class="videos-strip-wrap">
            <div class="videos-strip">
              ${items.map((p) => `
                <button type="button" class="video-tile" data-action="open-work" data-id="${p.id}">
                  ${renderArtMedia(p)}
                  <span class="video-title clamp-2">${escapeHtml(p.title)}</span>
                  <span class="video-meta num">${escapeHtml(p.categoryLabel)} · ${p.comments.length} 条点评</span>
                </button>
              `).join('')}
            </div>
          </div>
        </div>
      </section>
    `;
  }

  function renderInboxWidget() {
    let items = state.inbox;
    if (state.inboxFilter === 'github') items = items.filter((i) => i.source === 'GitHub');
    if (state.inboxFilter === 'topic') items = items.filter((i) => i.isVideoTopic);
    if (state.inboxFilter === 'muse') items = items.filter((i) => i.source === 'Muse');

    return `
      <section class="g-widget-wrap">
        <div class="g-widget-head">
          <div class="g-widget-tabs">
            <span class="g-widget-label">GitHub 零件与多 AI 灵感流</span>
            <button type="button" class="g-tab-link ${state.inboxFilter === 'all' ? 'is-active' : ''}" data-action="set-inbox-filter" data-val="all">全部</button>
            <button type="button" class="g-tab-link ${state.inboxFilter === 'github' ? 'is-active' : ''}" data-action="set-inbox-filter" data-val="github">GitHub 零件</button>
            <button type="button" class="g-tab-link ${state.inboxFilter === 'topic' ? 'is-active' : ''}" data-action="set-inbox-filter" data-val="topic">AI陈选题</button>
            <button type="button" class="g-tab-link ${state.inboxFilter === 'muse' ? 'is-active' : ''}" data-action="set-inbox-filter" data-val="muse">Muse 素材</button>
          </div>
        </div>
        <div class="g-card">
          <form data-form="add-inbox" novalidate>
            <div class="quick-add-row">
              <select id="inbox-source" name="source" class="g-select" aria-label="来源平台">
                <option value="GitHub">GitHub</option>
                <option value="Google AI">Google AI</option>
                <option value="ChatGPT">ChatGPT</option>
                <option value="Muse">Muse</option>
                <option value="豆包">豆包</option>
              </select>
              <input id="inbox-title" name="title" type="text" class="g-input" aria-label="GitHub 链接或一句话灵感" placeholder="随手丢一个 GitHub 零件链接、Prompt 或灵感…" />
              <button type="submit" class="g-btn-amber" ${state.busyKey === 'add-inbox' ? 'disabled' : ''}>
                ${state.busyKey === 'add-inbox' ? '收入中…' : '收进工作台'}
              </button>
            </div>
            <p class="field-error" id="inbox-title-err" hidden></p>
          </form>

          <div class="feed-list">
            ${items.map((item) => `
              <article class="feed-row min-w-0">
                <div class="feed-head">
                  <span><span class="feed-src">${escapeHtml(item.source)}</span> · ${escapeHtml(item.time)} · 归属 ${escapeHtml(item.targetProject)}</span>
                  ${item.isVideoTopic ? '<span class="topic-tag">AI陈选题</span>' : ''}
                </div>
                <span class="feed-title">${escapeHtml(item.title)}</span>
                ${item.note ? `<span class="feed-note">${escapeHtml(item.note)}</span>` : ''}
                <div class="proj-actions">
                  <button type="button" class="inline-act" data-action="toggle-topic" data-id="${item.id}">
                    ${item.isVideoTopic ? '取消选题标记' : '标为「AI陈」选题'}
                  </button>
                  <button type="button" class="inline-act" data-action="delete-inbox" data-id="${item.id}">移出</button>
                </div>
              </article>
            `).join('')}
          </div>
        </div>
      </section>
    `;
  }

  function renderPulseAndQuickCreateWidget() {
    const bars = [
      { day: '四', h: 16 },
      { day: '五', h: 24 },
      { day: '六', h: 20 },
      { day: '日', h: 32 },
      { day: '一', h: 28 },
      { day: '二', h: 38 },
      { day: '三', h: 42, today: true },
    ];
    return `
      <section class="g-widget-wrap">
        <div class="g-widget-head">
          <span class="g-widget-label">近 7 日活跃与快速开坑</span>
        </div>
        <div class="g-card">
          <div class="pulse-head">
            <div class="pulse-hero">
              <span class="pulse-big-num num">10</span>
              <span class="pulse-unit">天活跃</span>
            </div>
            <span class="pulse-sub num">本月连续推进 · 今日 4 项</span>
          </div>
          <div class="pulse-bars" aria-hidden="true">
            ${bars.map((b) => `
              <div class="pulse-col">
                <div class="pulse-bar ${b.today ? 'is-today' : ''}" style="height:${b.h}px"></div>
                <span class="pulse-day">${b.day}</span>
              </div>
            `).join('')}
          </div>
          <div class="quick-create-grid">
            ${DOMAIN_QUICK_BUTTONS.map((d) => `
              <button type="button" class="domain-btn" data-action="open-new-project" data-domain="${d.id}">+ ${d.label}</button>
            `).join('')}
          </div>
        </div>
      </section>
    `;
  }

  function renderRepoReviewWidget() {
    const pendingCount = state.reviews.filter((r) => r.status === 'pending').length;
    return `
      <section class="g-widget-wrap">
        <div class="g-widget-head">
          <span class="g-widget-label">24h 云上 Agent 审片</span>
          <span class="cal-meta num">${pendingCount} 待审</span>
        </div>
        <div class="g-card">
          <div class="repo-head">
            <div class="repo-name">${escapeHtml(CREATOR_PROFILE.handle)} · 31 仓库</div>
            <div class="repo-stats">${escapeHtml(CREATOR_PROFILE.vpsSpec)} · 自动提交</div>
          </div>
          <div class="pr-list">
            ${state.reviews.map((r) => `
              <div class="pr-row min-w-0">
                <div class="pr-top">
                  <span class="pr-id">${escapeHtml(r.repo)} ${escapeHtml(r.prNumber)}</span>
                  <span><span class="diff-add num">${escapeHtml(r.diffAdd)}</span> <span class="diff-del num">${escapeHtml(r.diffDel)}</span></span>
                </div>
                <button type="button" class="pr-title-btn" data-action="open-review" data-id="${r.id}">${escapeHtml(r.title)}</button>
                ${r.status === 'pending' ? `
                  <div class="pr-actions">
                    <button type="button" class="pr-approve-btn" ${state.busyKey === `approve-${r.id}` ? 'disabled' : ''} data-action="approve-review" data-id="${r.id}">
                      ${state.busyKey === `approve-${r.id}` ? '合并中…' : '批准合并'}
                    </button>
                    <button type="button" class="inline-act" data-action="open-review" data-id="${r.id}">看 Diff / 退回</button>
                  </div>
                ` : r.status === 'approved' ? '<span class="pr-ok-text">已批准合并</span>' : '<span class="pr-warn-text">已退回重改</span>'}
              </div>
            `).join('')}
          </div>
        </div>
      </section>
    `;
  }

  function renderDomainStatsWidget() {
    return `
      <section class="g-widget-wrap">
        <div class="g-widget-head">
          <span class="g-widget-label">各爱好坑位总览</span>
        </div>
        <div class="g-card">
          <div class="domain-stat-list">
            ${DOMAIN_SPARKLINES.map((d) => `
              <div class="domain-stat-row">
                <div class="min-w-0">
                  <div class="ds-name truncate">${escapeHtml(d.name)}</div>
                  <div class="ds-sub truncate">${escapeHtml(d.sub)}</div>
                </div>
                <svg width="64" height="22" viewBox="0 0 60 22" fill="none" aria-hidden="true">
                  <polyline points="${d.pts}" stroke="${d.up ? 'var(--ok)' : 'var(--amber)'}" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                <span class="ds-count">${escapeHtml(d.count)}</span>
              </div>
            `).join('')}
          </div>
        </div>
      </section>
    `;
  }

  function renderStatePlaceholder(label) {
    if (state.uiState === 'loading') {
      return `
        <div class="skel-grid" aria-live="polite" aria-busy="true">
          <div class="skel-box"></div><div class="skel-box"></div><div class="skel-box"></div>
        </div>
      `;
    }
    if (state.uiState === 'empty') {
      return `
        <section class="state-panel">
          <h3>当前视图下暂无内容</h3>
          <p class="tool-sub">你可以切换筛选条件，或直接点击右上角「+ 新建项目」开一个新坑。</p>
          <div><button type="button" class="g-btn-amber" data-action="reset-normal">恢复正常视图</button></div>
        </section>
      `;
    }
    if (state.uiState === 'error') {
      return `
        <section class="state-panel is-error" role="alert">
          <h3>未能连接腾讯云 / GitHub 同步接口（${escapeHtml(label)}）</h3>
          <p class="tool-sub">本地目录数据未受影响，可稍后重连。</p>
          <div><button type="button" class="g-btn-amber" data-action="reset-normal">重新连接</button></div>
        </section>
      `;
    }
    return '';
  }

  function renderMainPage() {
    if (state.uiState === 'loading' || state.uiState === 'empty' || state.uiState === 'error') {
      return `<main class="container g-main">${renderStatePlaceholder('工作台')}</main>`;
    }

    if (state.page === 'projects') {
      return `
        <main class="container g-main">
          <div class="subpage-head">
            <h1 class="subpage-title">全部唯一“真身”项目</h1>
            <button type="button" class="g-btn-amber" data-action="open-new-project">+ 新建项目</button>
          </div>
          ${renderProjectsWidget()}
        </main>
      `;
    }

    if (state.page === 'inbox') {
      return `
        <main class="container g-main">
          <div class="subpage-head">
            <h1 class="subpage-title">GitHub 零件库与多 AI 灵感收件台</h1>
          </div>
          ${renderInboxWidget()}
        </main>
      `;
    }

    if (state.page === 'showcase') {
      const published = state.projects.filter((p) => p.published).map(getProjectDisplay);
      return `
        <main class="container g-main">
          <div class="subpage-head">
            <div>
              <h1 class="subpage-title">公开精品主页预览（同步至 ${escapeHtml(CREATOR_PROFILE.publishTarget)}）</h1>
              <span class="tool-sub">这里只展示你在工作台里打开了「上架展厅」开关的代表作，供真程序员试玩点评。</span>
            </div>
            <button type="button" class="g-btn-ghost" data-action="set-page" data-page="overview">返回工作台总览</button>
          </div>
          <div class="showcase-grid">
            ${published.map((p) => `
              <article class="showcase-card min-w-0">
                ${renderArtMedia(p)}
                <div class="feed-head"><span>${escapeHtml(p.indexLabel)} · ${escapeHtml(p.categoryLabel)}</span><span class="num">${p.comments.length} 条点评</span></div>
                <button type="button" class="proj-title-btn" data-action="open-work" data-id="${p.id}">${escapeHtml(p.title)}</button>
                <span class="feed-note clamp-2">${escapeHtml(p.subtitle)}</span>
              </article>
            `).join('')}
          </div>
        </main>
      `;
    }

    // 默认首页：1:1 Glance 三栏工作台总览
    return `
      <main class="container g-main">
        <div class="g-grid-3">
          <div class="g-col min-w-0">
            ${renderCalendarWidget()}
            ${renderToolsWidget()}
            ${renderChannelsWidget()}
          </div>
          <div class="g-col min-w-0">
            ${renderProjectsWidget()}
            ${renderVideosStripWidget()}
            ${renderInboxWidget()}
          </div>
          <div class="g-col min-w-0">
            ${renderPulseAndQuickCreateWidget()}
            ${renderRepoReviewWidget()}
            ${renderDomainStatsWidget()}
          </div>
        </div>
      </main>
    `;
  }

  function renderWorkDrawer() {
    if (!state.selectedWorkId) return '';
    const raw = state.projects.find((p) => p.id === state.selectedWorkId);
    if (!raw) return '';
    const p = getProjectDisplay(raw);

    return `
      <div class="overlay-backdrop" data-action="close-overlays">
        <aside class="detail-drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" onclick="event.stopPropagation()">
          <div class="drawer-head">
            <span class="cal-meta">${escapeHtml(p.indexLabel)} · ${escapeHtml(p.categoryLabel)} · ${escapeHtml(p.stageLabel)}</span>
            <button type="button" class="g-btn-ghost" data-action="close-overlays">关闭 (Esc)</button>
          </div>
          <div class="drawer-scroll">
            <h2 id="drawer-title" class="drawer-title">${escapeHtml(p.title)}</h2>
            <p class="feed-note">${escapeHtml(p.subtitle)}</p>
            ${renderArtMedia(p)}
            <div class="drawer-section">
              <h3>为什么做这个</h3>
              <p class="feed-note">${escapeHtml(p.motivation)}</p>
            </div>
            <div class="drawer-section">
              <h3>真实踩坑与取舍</h3>
              <p class="feed-note">${escapeHtml(p.pitfall)}</p>
            </div>
            <div class="drawer-section">
              <h3>本地真身与接力</h3>
              <p class="cal-meta">${escapeHtml(p.localPath)}</p>
              <div class="proj-actions">
                <a class="g-btn-amber" href="${escapeHtml(p.repoUrl)}" target="_blank" rel="noreferrer">GitHub 源码 ↗</a>
                <button type="button" class="g-btn-ghost" data-action="open-handoff" data-id="${p.id}">复制跨 AI 接力棒</button>
              </div>
            </div>
            <div class="drawer-section">
              <h3>程序员双模直评（GitHub / 免代理兜底）</h3>
              ${p.comments.length === 0 ? '<p class="tool-sub">暂无点评，欢迎留下第一条技术建议。</p>' : p.comments.map((c) => `
                <div class="feed-row">
                  <div class="feed-head"><strong>@${escapeHtml(c.author)}</strong><span>${escapeHtml(c.source)} · ${escapeHtml(c.time)}</span></div>
                  <span class="feed-note">${escapeHtml(c.body)}</span>
                </div>
              `).join('')}
              <form data-form="add-comment" data-id="${p.id}" novalidate style="display:flex;flex-direction:column;gap:8px;margin-top:6px;">
                <input id="comment-author" name="author" type="text" class="g-input" spellcheck="false" placeholder="你的 GitHub 用户名或称呼" />
                <p class="field-error" id="comment-author-err" hidden></p>
                <textarea id="comment-body" name="body" rows="3" class="g-input" placeholder="写下代码改进建议或挑刺…"></textarea>
                <p class="field-error" id="comment-body-err" hidden></p>
                <div><button type="submit" class="g-btn-amber" ${state.busyKey === 'add-comment' ? 'disabled' : ''}>${state.busyKey === 'add-comment' ? '发布中…' : '发布点评'}</button></div>
              </form>
            </div>
          </div>
        </aside>
      </div>
    `;
  }

  function renderNewProjectModal() {
    if (!state.newModalOpen) return '';
    return `
      <div class="overlay-backdrop" data-action="close-new-project">
        <form class="g-modal" role="dialog" aria-modal="true" aria-labelledby="new-proj-title" data-form="create-project" onclick="event.stopPropagation()" novalidate>
          <div class="drawer-head" style="padding:0 0 10px 0;">
            <h2 id="new-proj-title" class="drawer-title">新建唯一“真身”项目</h2>
            <button type="button" class="g-btn-ghost" data-action="close-new-project">取消</button>
          </div>
          <div class="field-group">
            <label class="field-label" for="np-domain">所属爱好领域</label>
            <select id="np-domain" name="domain" class="g-select">
              <option value="tool" ${state.newDomain === 'tool' ? 'selected' : ''}>AI 工具开发</option>
              <option value="media" ${state.newDomain === 'media' ? 'selected' : ''}>视频制作</option>
              <option value="music" ${state.newDomain === 'music' ? 'selected' : ''}>AI 音乐</option>
              <option value="hardware" ${state.newDomain === 'hardware' ? 'selected' : ''}>电子产品 / 硬件</option>
              <option value="social" ${state.newDomain === 'social' ? 'selected' : ''}>自媒体运营</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="np-title">项目名称</label>
            <input id="np-title" name="title" type="text" class="g-input" placeholder="例如：ESP32 桌面墨水屏小桌宠" />
            <p class="field-error" id="np-title-err" hidden></p>
          </div>
          <div class="field-group">
            <label class="field-label" for="np-desc">一句话要做成什么（防跑偏）</label>
            <input id="np-desc" name="desc" type="text" class="g-input" placeholder="例如：显示今日热搜和 24h Agent 状态，配 Suno 轻音乐" />
          </div>
          <div class="field-group">
            <label class="field-label" for="np-path">本地目录（新建或绑定已有目录）</label>
            <input id="np-path" name="path" type="text" class="g-input" value="D:\\creator-workbench\\projects\\" />
          </div>
          <div class="proj-actions">
            <button type="submit" class="g-btn-amber">创建真身并开工</button>
          </div>
        </form>
      </div>
    `;
  }

  function renderReviewModal() {
    if (!state.inspectReviewId) return '';
    const r = state.reviews.find((item) => item.id === state.inspectReviewId);
    if (!r) return '';
    const isRejecting = state.rejectingId === r.id;
    return `
      <div class="overlay-backdrop" data-action="close-review">
        <div class="g-modal" role="dialog" aria-modal="true" aria-labelledby="rev-modal-title" onclick="event.stopPropagation()">
          <div class="drawer-head" style="padding:0 0 10px 0;">
            <span class="cal-meta">${escapeHtml(r.repo)} · ${escapeHtml(r.prNumber)}</span>
            <button type="button" class="g-btn-ghost" data-action="close-review">关闭 (Esc)</button>
          </div>
          <h2 id="rev-modal-title" class="drawer-title">${escapeHtml(r.title)}</h2>
          <p class="feed-note">${escapeHtml(r.summary)}</p>
          <pre class="diff-pre">${r.diffPreview.map((ln) => {
            const cls = ln.startsWith('+') ? 'is-add' : ln.startsWith('-') ? 'is-del' : 'is-hunk';
            return `<span class="diff-line ${cls}">${escapeHtml(ln)}</span>`;
          }).join('\n')}</pre>
          ${r.status === 'pending' ? `
            <div class="proj-actions">
              <button type="button" class="g-btn-amber" data-action="approve-review" data-id="${r.id}">批准合并</button>
              <button type="button" class="g-btn-ghost" data-action="toggle-reject" data-id="${r.id}">${isRejecting ? '取消' : '退回重改'}</button>
            </div>
          ` : ''}
          ${isRejecting ? `
            <form data-form="reject-review" data-id="${r.id}" novalidate style="display:flex;gap:8px;flex-wrap:wrap;">
              <input id="reject-input-${r.id}" name="feedback" type="text" class="g-input" placeholder="告诉云端 Agent 哪里不满意" />
              <button type="submit" class="g-btn-amber">发回重改</button>
              <p class="field-error" id="reject-err-${r.id}" hidden style="width:100%;"></p>
            </form>
          ` : ''}
        </div>
      </div>
    `;
  }

  function renderHandoffModal() {
    if (!state.handoffWorkId) return '';
    const p = state.projects.find((item) => item.id === state.handoffWorkId);
    if (!p) return '';
    const packet = [
      `# 跨 AI 接力棒 · ${p.title}`,
      `- 仓库：${p.repoUrl}`,
      `- 真身目录：${p.localPath}`,
      `- 阶段：${p.stageLabel}（${p.updatedAt}）`,
      `- 当前进度：${p.handoffSummary}`,
      `- 纪律：基于上述真身增量迭代，禁止另起新文件夹。`,
    ].join('\n');
    return `
      <div class="overlay-backdrop" data-action="close-handoff">
        <div class="g-modal" role="dialog" aria-modal="true" aria-labelledby="handoff-title" onclick="event.stopPropagation()">
          <div class="drawer-head" style="padding:0 0 10px 0;">
            <h2 id="handoff-title" class="drawer-title">跨 AI 接力棒</h2>
            <button type="button" class="g-btn-ghost" data-action="close-handoff">关闭</button>
          </div>
          <pre class="handoff-pre" id="handoff-code">${escapeHtml(packet)}</pre>
          <div><button type="button" class="g-btn-amber" data-action="copy-handoff">复制全文（贴给 Google AI / ChatGPT / Muse）</button></div>
        </div>
      </div>
    `;
  }

  function renderCommandPalette() {
    if (!state.cmdOpen) return '';
    const q = state.cmdQuery.trim().toLowerCase();
    const items = [
      { label: '+ 新建项目', group: '动作', action: 'cmd-new', val: '' },
      { label: '切换到 总览工作台', group: '页面', action: 'cmd-page', val: 'overview' },
      { label: '切换到 公开主页预览', group: '页面', action: 'cmd-page', val: 'showcase' },
      ...state.projects.map((p) => ({ label: `${p.indexLabel} ${p.title}`, group: '项目', action: 'cmd-work', val: p.id })),
      ...state.reviews.map((r) => ({ label: `${r.repo} ${r.prNumber} · ${r.title}`, group: '审片', action: 'cmd-review', val: r.id })),
    ].filter((it) => !q || it.label.toLowerCase().includes(q) || it.group.toLowerCase().includes(q));

    return `
      <div class="overlay-backdrop" data-action="close-cmd">
        <div class="g-modal" role="dialog" aria-modal="true" aria-label="快捷搜索与指令" onclick="event.stopPropagation()">
          <input id="cmd-input" type="text" class="g-input" value="${escapeHtml(state.cmdQuery)}" placeholder="搜项目、PR 审片或输入命令…" autocomplete="off" />
          <div class="cmd-results">
            ${items.slice(0, 9).map((it) => `
              <button type="button" class="cmd-item" data-action="${it.action}" data-val="${escapeHtml(it.val)}">
                <span>${escapeHtml(it.label)}</span>
                <span class="cal-meta">${escapeHtml(it.group)}</span>
              </button>
            `).join('')}
          </div>
        </div>
      </div>
    `;
  }

  function renderFooter() {
    const states = [
      { id: 'normal', label: '正常' },
      { id: 'loading', label: '加载' },
      { id: 'empty', label: '空态' },
      { id: 'error', label: '报错' },
      { id: 'long', label: '长文' },
    ];
    return `
      <footer class="g-footer">
        <div class="container g-footer-inner">
          <span class="colophon">${escapeHtml(CREATOR_PROFILE.handle)} · 中文工作台（参照 Glance）</span>
          <div class="qa-anchor">
            ${state.qaOpen ? `
              <div class="qa-popover" role="group" aria-label="五态切换">
                ${states.map((s) => `<button type="button" class="qa-opt ${state.uiState === s.id ? 'is-active' : ''}" data-action="set-state" data-state="${s.id}">${s.label}</button>`).join('')}
              </div>
            ` : ''}
            <button type="button" class="qa-trigger g-btn-ghost" data-action="toggle-qa">QA</button>
          </div>
        </div>
      </footer>
    `;
  }

  function renderToast() {
    if (!state.toast) return '';
    return `
      <div class="toast-bar" role="status" aria-live="polite">
        <span>${escapeHtml(state.toast.message)}</span>
        ${state.toast.undoFn ? '<button type="button" class="toast-undo" data-action="undo-toast">撤销</button>' : ''}
      </div>
    `;
  }

  function render() {
    stopArtCanvases();
    const hasOverlay = Boolean(state.selectedWorkId || state.newModalOpen || state.inspectReviewId || state.handoffWorkId || state.cmdOpen);
    document.body.classList.toggle('is-modal-open', hasOverlay);

    root.innerHTML = `
      ${renderHeader()}
      ${renderMainPage()}
      ${renderFooter()}
      ${renderWorkDrawer()}
      ${renderNewProjectModal()}
      ${renderReviewModal()}
      ${renderHandoffModal()}
      ${renderCommandPalette()}
      ${renderToast()}
    `;

    mountArtCanvases();

    if (state.cmdOpen) {
      const el = document.getElementById('cmd-input');
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    }
  }

  root.addEventListener('input', (e) => {
    if (e.target.id === 'cmd-input') {
      state.cmdQuery = e.target.value;
      render();
    }
  });

  root.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'set-page') { state.page = btn.dataset.page; syncUrl(); render(); }
    else if (action === 'set-proj-filter') { state.projFilter = btn.dataset.val; render(); }
    else if (action === 'set-inbox-filter') { state.inboxFilter = btn.dataset.val; render(); }
    else if (action === 'toggle-hidden-dirs') { state.showHiddenDirs = !state.showHiddenDirs; render(); }
    else if (action === 'toggle-qa') { state.qaOpen = !state.qaOpen; render(); }
    else if (action === 'set-state') { state.uiState = btn.dataset.state; state.qaOpen = false; syncUrl(); render(); }
    else if (action === 'reset-normal') { state.uiState = 'normal'; syncUrl(); render(); }
    else if (action === 'open-work') { state.selectedWorkId = btn.dataset.id; syncUrl(); render(); }
    else if (action === 'close-overlays') { state.selectedWorkId = null; syncUrl(); render(); }
    else if (action === 'open-new-project') { state.newDomain = btn.dataset.domain || 'tool'; state.newModalOpen = true; render(); }
    else if (action === 'close-new-project') { state.newModalOpen = false; render(); }
    else if (action === 'open-review') { state.inspectReviewId = btn.dataset.id; state.rejectingId = null; render(); }
    else if (action === 'close-review') { state.inspectReviewId = null; render(); }
    else if (action === 'open-handoff') { state.handoffWorkId = btn.dataset.id; render(); }
    else if (action === 'close-handoff') { state.handoffWorkId = null; render(); }
    else if (action === 'copy-handoff') {
      const code = document.getElementById('handoff-code')?.textContent || '';
      navigator.clipboard?.writeText(code).catch(() => {});
      state.handoffWorkId = null;
      showToast('已复制跨 AI 接力棒');
    }
    else if (action === 'open-cmd') { state.cmdOpen = true; state.cmdQuery = ''; render(); }
    else if (action === 'close-cmd') { state.cmdOpen = false; render(); }
    else if (action === 'cmd-new') { state.cmdOpen = false; state.newModalOpen = true; render(); }
    else if (action === 'cmd-page') { state.cmdOpen = false; state.page = btn.dataset.val; syncUrl(); render(); }
    else if (action === 'cmd-work') { state.cmdOpen = false; state.selectedWorkId = btn.dataset.val; syncUrl(); render(); }
    else if (action === 'cmd-review') { state.cmdOpen = false; state.inspectReviewId = btn.dataset.val; render(); }
    else if (action === 'launch-tool') { showToast(`已通过本机轻桥接打开：${btn.dataset.name}`); }
    else if (action === 'simulate-launch') {
      const p = state.projects.find((i) => i.id === btn.dataset.id);
      if (p) showToast(`已唤起本地目录：${p.localPath}`);
    }
    else if (action === 'toggle-publish') {
      const p = state.projects.find((i) => i.id === btn.dataset.id);
      if (!p) return;
      const prev = p.published;
      p.published = !prev;
      render();
      showToast(p.published ? `「${p.title}」已上架公开主页` : `「${p.title}」已撤回工坊`, () => {
        p.published = prev; state.toast = null; render();
      });
    }
    else if (action === 'approve-review') {
      const r = state.reviews.find((i) => i.id === btn.dataset.id);
      if (!r || state.busyKey) return;
      state.busyKey = `approve-${r.id}`;
      render();
      setTimeout(() => {
        state.busyKey = null; r.status = 'approved'; state.inspectReviewId = null;
        render();
        showToast(`已批准合并 ${r.repo} ${r.prNumber}`, () => {
          r.status = 'pending'; state.toast = null; render();
        });
      }, 240);
    }
    else if (action === 'toggle-reject') { state.rejectingId = state.rejectingId === btn.dataset.id ? null : btn.dataset.id; render(); }
    else if (action === 'toggle-topic') {
      const item = state.inbox.find((i) => i.id === btn.dataset.id);
      if (item) { item.isVideoTopic = !item.isVideoTopic; render(); }
    }
    else if (action === 'delete-inbox') {
      const idx = state.inbox.findIndex((i) => i.id === btn.dataset.id);
      if (idx === -1) return;
      const [removed] = state.inbox.splice(idx, 1);
      render();
      showToast(`已移出：${removed.title}`, () => { state.inbox.splice(idx, 0, removed); state.toast = null; render(); });
    }
    else if (action === 'undo-toast') { state.toast?.undoFn?.(); }
  });

  root.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.target;
    const formType = form.dataset.form;

    if (formType === 'add-inbox') {
      const source = form.querySelector('#inbox-source').value;
      const titleEl = form.querySelector('#inbox-title');
      const err = form.querySelector('#inbox-title-err');
      const title = titleEl.value.trim();
      if (!title) { err.textContent = '请先贴入链接或输入一句话灵感'; err.hidden = false; titleEl.focus(); return; }
      state.busyKey = 'add-inbox';
      render();
      setTimeout(() => {
        state.busyKey = null;
        state.inbox.unshift({
          id: `inb-${Date.now()}`,
          source,
          title,
          note: '',
          targetProject: '待 AI 归类',
          isVideoTopic: false,
          time: '刚刚',
        });
        render();
        showToast('已收入工作台');
      }, 200);
    } else if (formType === 'create-project') {
      const domain = form.querySelector('#np-domain').value;
      const titleEl = form.querySelector('#np-title');
      const descEl = form.querySelector('#np-desc');
      const pathEl = form.querySelector('#np-path');
      const err = form.querySelector('#np-title-err');
      const title = titleEl.value.trim();
      if (!title) { err.textContent = '请填写项目名称'; err.hidden = false; titleEl.focus(); return; }

      const domainLabels = { tool: '工程工具', media: '视频制作', music: 'AI 音乐', hardware: '电子产品', social: '自媒体' };
      const idx = String(state.projects.length + 1).padStart(2, '0');
      state.projects.unshift({
        id: `proj-${Date.now()}`,
        indexLabel: idx,
        title,
        subtitle: descEl.value.trim() || '新立项的个人爱好真身项目。',
        category: domain === 'music' ? 'media' : domain === 'hardware' || domain === 'social' ? 'tool' : domain,
        categoryLabel: domainLabels[domain] || '工程工具',
        stage: '0.3',
        stageLabel: '0.3 起步',
        published: false,
        updatedAt: '2026-12-16',
        techStack: ['待补充'],
        repoUrl: 'https://github.com/datongcfl',
        localPath: pathEl.value.trim() || `D:\\creator-workbench\\projects\\${idx}`,
        artType: 'canvas',
        artKey: 'radar',
        motivation: descEl.value.trim() || '刚立项的新想法，集中在同一真身下推进。',
        pitfall: '刚起步，暂无踩坑记录。',
        handoffSummary: '刚创建真身项目，可立即点击「跨 AI 接力棒」交给任意 AI 起步。',
        nextTodos: ['完成 0.3 最小可用原型'],
        comments: [],
      });
      state.newModalOpen = false;
      state.projFilter = 'all';
      render();
      showToast(`已新建真身项目：${title}`);
    } else if (formType === 'reject-review') {
      const id = form.dataset.id;
      const input = form.querySelector('input[name="feedback"]');
      const err = form.querySelector(`#reject-err-${id}`);
      const val = input.value.trim();
      if (!val) { err.textContent = '请写一句修改意见'; err.hidden = false; input.focus(); return; }
      const r = state.reviews.find((i) => i.id === id);
      if (r) { r.status = 'rejected'; r.feedback = val; state.rejectingId = null; state.inspectReviewId = null; render(); showToast(`已退回 ${r.prNumber}`); }
    } else if (formType === 'add-comment') {
      const id = form.dataset.id;
      const authorEl = form.querySelector('#comment-author');
      const bodyEl = form.querySelector('#comment-body');
      const authorErr = form.querySelector('#comment-author-err');
      const bodyErr = form.querySelector('#comment-body-err');
      const author = authorEl.value.trim();
      const body = bodyEl.value.trim();
      authorErr.hidden = true; bodyErr.hidden = true;
      if (!author) { authorErr.textContent = '请填写 GitHub 用户名或称呼'; authorErr.hidden = false; authorEl.focus(); return; }
      if (!body) { bodyErr.textContent = '请写下点评内容'; bodyErr.hidden = false; bodyEl.focus(); return; }
      state.busyKey = 'add-comment';
      render();
      setTimeout(() => {
        state.busyKey = null;
        const p = state.projects.find((i) => i.id === id);
        if (p) p.comments.unshift({ id: `c-${Date.now()}`, author, source: '本地留言', time: '刚刚', body });
        render();
        showToast('点评已发布');
      }, 220);
    }
  });

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault(); state.cmdOpen = !state.cmdOpen; state.cmdQuery = ''; render();
    } else if (e.key === 'Escape') {
      if (state.cmdOpen) { state.cmdOpen = false; render(); }
      else if (state.newModalOpen) { state.newModalOpen = false; render(); }
      else if (state.inspectReviewId) { state.inspectReviewId = null; render(); }
      else if (state.handoffWorkId) { state.handoffWorkId = null; render(); }
      else if (state.selectedWorkId) { state.selectedWorkId = null; syncUrl(); render(); }
      else if (state.qaOpen) { state.qaOpen = false; render(); }
    }
  });

  render();
}
