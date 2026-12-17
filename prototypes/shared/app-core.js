import {
  CREATOR_PROFILE,
  CATEGORIES,
  INITIAL_PROJECTS,
  HIDDEN_RESIDUE_DIRS,
  INITIAL_REVIEWS,
  INITIAL_INBOX,
  LONG_TEXT_SAMPLE,
} from './data.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function initWorkbenchApp({ variant }) {
  const params = new URLSearchParams(window.location.search);

  const state = {
    variant, // 'a' | 'b'
    view: params.get('view') === 'workbench' ? 'workbench' : 'showcase',
    cat: params.get('cat') || 'all',
    wbTab: params.get('tab') || 'focus', // 'focus' | 'reviews' | 'projects' | 'inbox'
    uiState: ['normal', 'loading', 'empty', 'error', 'long'].includes(params.get('state'))
      ? params.get('state')
      : 'normal',
    selectedWorkId: params.get('work') || null,
    handoffWorkId: null,
    showHiddenDirs: false,
    projects: structuredClone(INITIAL_PROJECTS),
    reviews: structuredClone(INITIAL_REVIEWS),
    inbox: structuredClone(INITIAL_INBOX),
    rejectingId: null,
    busyKey: null,
    toast: null,
    toastTimer: null,
  };

  const root = document.getElementById('app-root');
  if (!root) return;

  function syncUrl() {
    const next = new URLSearchParams();
    next.set('view', state.view);
    if (state.cat !== 'all') next.set('cat', state.cat);
    if (state.view === 'workbench' && state.wbTab !== 'focus') next.set('tab', state.wbTab);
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

  function getPublishedProjects() {
    return state.projects.filter((p) => {
      if (!p.published) return false;
      if (state.cat !== 'all' && p.category !== state.cat) return false;
      return true;
    });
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

  function renderHeader() {
    const otherLink = state.variant === 'a'
      ? '../b-atelier/'
      : '../a-editorial/';
    const otherLabel = state.variant === 'a'
      ? '切到方案 B：墨夜实验室'
      : '切到方案 A：温纸书房';

    return `
      <header class="site-header">
        <div class="container header-inner">
          <div class="brand-block min-w-0">
            <a class="brand-link" href="../index.html" title="返回双方案对比入口">
              <span class="brand-mark" aria-hidden="true">${state.variant === 'a' ? '印' : '◈'}</span>
              <span class="brand-name truncate">${escapeHtml(CREATOR_PROFILE.handle)}</span>
            </a>
            <span class="brand-meta truncate">${state.variant === 'a' ? '方案 A · 温纸书房' : '方案 B · 墨夜实验室'}</span>
          </div>

          <nav class="mode-switch" aria-label="正反双面切换">
            <button type="button" class="mode-btn ${state.view === 'showcase' ? 'is-active' : ''}" data-action="set-view" data-view="showcase">
              正面 · 公开展厅
            </button>
            <button type="button" class="mode-btn ${state.view === 'workbench' ? 'is-active' : ''}" data-action="set-view" data-view="workbench">
              背面 · 私人 AI 工坊
            </button>
          </nav>

          <div class="header-utils">
            <a class="ghost-link" href="${otherLink}">${otherLabel}</a>
            <a class="ghost-link" href="../index.html">对比页</a>
          </div>
        </div>
      </header>
    `;
  }

  function renderStatePlaceholder(scopeLabel) {
    if (state.uiState === 'loading') {
      return `
        <section class="state-panel" aria-live="polite" aria-busy="true">
          <div class="skeleton-line w-40"></div>
          <div class="skeleton-grid">
            <div class="skeleton-card"></div>
            <div class="skeleton-card"></div>
            <div class="skeleton-card"></div>
          </div>
          <p class="muted-note">正在同步 ${escapeHtml(scopeLabel)} 数据…</p>
        </section>
      `;
    }
    if (state.uiState === 'empty') {
      return `
        <section class="state-panel is-empty" aria-live="polite">
          <h2 class="panel-title">当前筛选下还没有内容</h2>
          <p class="body-copy">原因：该分类暂未上架公开作品，或所有条目已归档。你可以切换「全部作品」，或回到背面工坊将打磨完成的真身一键上架。</p>
          <div class="action-row">
            <button type="button" class="btn-primary" data-action="reset-normal">恢复正常视图</button>
            <button type="button" class="btn-secondary" data-action="set-view" data-view="workbench">去工坊上架作品</button>
          </div>
        </section>
      `;
    }
    if (state.uiState === 'error') {
      return `
        <section class="state-panel is-error" role="alert">
          <h2 class="panel-title">未能连接到 GitHub / 腾讯云同步接口</h2>
          <p class="body-copy">可能原因：国内网络抖动或 GitHub API 速率限制。你的本地真身文件与已缓存索引未受影响，可稍后重试或切换仅本地模式。</p>
          <div class="action-row">
            <button type="button" class="btn-primary" data-action="reset-normal">重新连接</button>
          </div>
        </section>
      `;
    }
    return '';
  }

  function renderShowcaseView() {
    const published = getPublishedProjects();
    const filterBar = `
      <div class="filter-bar" role="tablist" aria-label="作品分类筛选">
        ${CATEGORIES.map((c) => `
          <button type="button" role="tab" aria-selected="${state.cat === c.id}" class="filter-pill ${state.cat === c.id ? 'is-active' : ''}" data-action="set-cat" data-cat="${c.id}">
            ${escapeHtml(c.label)}
          </button>
        `).join('')}
      </div>
    `;

    const hero = `
      <section class="hero-section">
        <p class="eyebrow">PUBLIC SHOWCASE · ${escapeHtml(CREATOR_PROFILE.publishTarget)}</p>
        <h1 class="hero-title">只把真正打磨过关的作品，端出来请程序员挑刺。</h1>
        <p class="hero-lead">
          这里不放半成品，只留经过实测、代码可跑的创作：三维诗词星系、零依赖商机剧场、纯 CPU 钢琴可视化、WebGL2 莲花与工具脚本。每个作品都附带动机、踩坑记录和 GitHub 源码。
        </p>
        <div class="hero-meta-row">
          <span class="meta-chip"><strong class="num">${published.length}</strong> 件已上架精品</span>
          <span class="meta-chip">GitHub 直评 + 本地兜底留言</span>
          <span class="meta-chip">由后台 AI 工坊一键发布</span>
        </div>
      </section>
    `;

    if (state.uiState === 'loading' || state.uiState === 'empty' || state.uiState === 'error') {
      return `
        <main class="container page-main">
          ${hero}
          ${filterBar}
          ${renderStatePlaceholder('公开展厅')}
        </main>
      `;
    }

    if (published.length === 0) {
      return `
        <main class="container page-main">
          ${hero}
          ${filterBar}
          <section class="state-panel is-empty">
            <h2 class="panel-title">当前分类暂无上架作品</h2>
            <p class="body-copy">原因：该分类下的项目还在工坊打磨中。你可以切回「全部作品」查看已发布的成果。</p>
            <div class="action-row">
              <button type="button" class="btn-primary" data-action="set-cat" data-cat="all">查看全部作品</button>
            </div>
          </section>
        </main>
      `;
    }

    const displayItems = published.map(getProjectDisplay);

    if (state.variant === 'a') {
      // 方案 A：编辑部发丝线列表 + 克制画廊网格
      return `
        <main class="container page-main">
          ${hero}
          ${filterBar}
          <section class="editorial-gallery" aria-label="公开作品列表">
            ${displayItems.map((p) => `
              <article class="work-row">
                <div class="work-row-main min-w-0">
                  <div class="work-row-head">
                    <span class="work-num num">${escapeHtml(p.indexLabel)}</span>
                    <span class="work-cat">${escapeHtml(p.categoryLabel)}</span>
                    <span class="work-stage">${escapeHtml(p.stageLabel)}</span>
                  </div>
                  <h2 class="work-title">${escapeHtml(p.title)}</h2>
                  <p class="work-desc">${escapeHtml(p.subtitle)}</p>
                  <div class="tech-row">
                    ${p.techStack.map((t) => `<span class="tech-tag">${escapeHtml(t)}</span>`).join('')}
                  </div>
                  <div class="work-actions">
                    <button type="button" class="btn-primary" data-action="open-work" data-id="${p.id}">
                      看创作思路与程序员点评（<span class="num">${p.comments.length}</span>）
                    </button>
                    <a class="btn-secondary" href="${escapeHtml(p.repoUrl)}" target="_blank" rel="noreferrer">GitHub 源码</a>
                  </div>
                </div>
                <div class="work-row-media">
                  <div class="preview-frame">${p.previewSvg}</div>
                </div>
              </article>
            `).join('')}
          </section>
        </main>
      `;
    }

    // 方案 B：暗夜实验室 — 第一件旗舰聚焦 + 下方非对称双列展板
    const [lead, ...rest] = displayItems;
    return `
      <main class="container page-main">
        ${hero}
        ${filterBar}
        <section class="atelier-showcase" aria-label="旗舰展品与作品展板">
          <article class="lead-stage">
            <div class="lead-media">
              <div class="preview-frame">${lead.previewSvg}</div>
            </div>
            <div class="lead-info min-w-0">
              <div class="work-row-head">
                <span class="work-num num">FEATURED · ${escapeHtml(lead.indexLabel)}</span>
                <span class="work-cat">${escapeHtml(lead.categoryLabel)}</span>
              </div>
              <h2 class="lead-title">${escapeHtml(lead.title)}</h2>
              <p class="work-desc">${escapeHtml(lead.subtitle)}</p>
              <p class="lead-note">${escapeHtml(lead.motivation)}</p>
              <div class="tech-row">
                ${lead.techStack.map((t) => `<span class="tech-tag">${escapeHtml(t)}</span>`).join('')}
              </div>
              <div class="work-actions">
                <button type="button" class="btn-primary" data-action="open-work" data-id="${lead.id}">
                  进入试玩笔记与点评（<span class="num">${lead.comments.length}</span>）
                </button>
                <a class="btn-secondary" href="${escapeHtml(lead.repoUrl)}" target="_blank" rel="noreferrer">查看仓库</a>
              </div>
            </div>
          </article>

          ${rest.length > 0 ? `
            <div class="atelier-grid">
              ${rest.map((p) => `
                <article class="atelier-card min-w-0">
                  <div class="preview-frame">${p.previewSvg}</div>
                  <div class="atelier-card-body min-w-0">
                    <div class="work-row-head">
                      <span class="work-num num">${escapeHtml(p.indexLabel)}</span>
                      <span class="work-cat">${escapeHtml(p.categoryLabel)}</span>
                    </div>
                    <h3 class="atelier-card-title">${escapeHtml(p.title)}</h3>
                    <p class="work-desc clamp-2">${escapeHtml(p.subtitle)}</p>
                    <div class="work-actions">
                      <button type="button" class="btn-secondary" data-action="open-work" data-id="${p.id}">
                        详情与点评（<span class="num">${p.comments.length}</span>）
                      </button>
                      <a class="ghost-link" href="${escapeHtml(p.repoUrl)}" target="_blank" rel="noreferrer">源码 ↗</a>
                    </div>
                  </div>
                </article>
              `).join('')}
            </div>
          ` : ''}
        </section>
      </main>
    `;
  }

  function renderWorkbenchReviews() {
    const pendingCount = state.reviews.filter((r) => r.status === 'pending').length;
    return `
      <section class="wb-section" aria-label="24小时云上 Agent 审片台">
        <div class="section-head">
          <div>
            <h2 class="section-title">24h 云上 Agent 审片台</h2>
            <p class="section-sub">云端助理持续修缺陷、压体积、跑体检；你只管像总编一样点头合并或打回重改。</p>
          </div>
          <span class="status-pill num">${pendingCount} 条待拍板</span>
        </div>

        <div class="review-list">
          ${state.reviews.map((r) => {
            const isRejecting = state.rejectingId === r.id;
            const statusText = r.status === 'approved' ? '已批准合并' : r.status === 'rejected' ? '已退回重改' : '待审片';
            const statusCls = r.status === 'approved' ? 'is-ok' : r.status === 'rejected' ? 'is-warn' : '';
            return `
              <article class="wb-item min-w-0">
                <div class="wb-item-top">
                  <div class="wb-item-tags">
                    <span class="mono-badge">${escapeHtml(r.repo)}</span>
                    <span class="mono-badge">${escapeHtml(r.prNumber)}</span>
                    <span class="muted-text">${escapeHtml(r.agentName)} · ${escapeHtml(r.time)}</span>
                  </div>
                  <span class="status-pill ${statusCls}">${statusText}</span>
                </div>
                <h3 class="wb-item-title">${escapeHtml(r.title)}</h3>
                <p class="body-copy">${escapeHtml(r.summary)}</p>
                <p class="mono-meta">${escapeHtml(r.diffStats)}</p>

                ${r.status === 'rejected' && r.feedback ? `
                  <p class="feedback-note">退回意见：${escapeHtml(r.feedback)}</p>
                ` : ''}

                ${r.status === 'pending' ? `
                  <div class="work-actions">
                    <button type="button" class="btn-primary" ${state.busyKey === `approve-${r.id}` ? 'disabled' : ''} data-action="approve-review" data-id="${r.id}">
                      ${state.busyKey === `approve-${r.id}` ? '合并中…' : '批准合并'}
                    </button>
                    <button type="button" class="btn-secondary" data-action="toggle-reject" data-id="${r.id}">
                      ${isRejecting ? '取消退回' : '退回重改'}
                    </button>
                  </div>
                ` : ''}

                ${isRejecting ? `
                  <form class="inline-form" data-form="reject-review" data-id="${r.id}" novalidate>
                    <label class="field-label" for="reject-input-${r.id}">告诉云端 Agent 哪里不满意</label>
                    <div class="inline-input-row">
                      <input id="reject-input-${r.id}" name="feedback" type="text" class="text-input" placeholder="例如：把手机端间距再收紧一点，不要改原有配色" />
                      <button type="submit" class="btn-primary">发回重改</button>
                    </div>
                    <p class="field-error" id="reject-err-${r.id}" hidden></p>
                  </form>
                ` : ''}
              </article>
            `;
          }).join('')}
        </div>
      </section>
    `;
  }

  function renderWorkbenchProjects() {
    const items = state.projects.map(getProjectDisplay);
    return `
      <section class="wb-section" aria-label="唯一真身项目目录">
        <div class="section-head">
          <div>
            <h2 class="section-title">唯一“真身”项目（防狗熊掰棒子）</h2>
            <p class="section-sub">每个想法只认一个主仓库与一个本地真身目录；隔几个月回来升级，永远对着真身接着长。</p>
          </div>
          <button type="button" class="ghost-btn" data-action="toggle-hidden-dirs">
            ${state.showHiddenDirs ? '收起历史残留' : `已自动隐藏 ${HIDDEN_RESIDUE_DIRS.length} 个测试残留`}
          </button>
        </div>

        ${state.showHiddenDirs ? `
          <div class="residue-box">
            <p class="residue-title">以下历史试验目录已自动折叠出主视线（未删除硬盘文件）：</p>
            <ul class="residue-list">
              ${HIDDEN_RESIDUE_DIRS.map((d) => `<li><code>${escapeHtml(d.name)}</code><span>${escapeHtml(d.reason)}</span></li>`).join('')}
            </ul>
          </div>
        ` : ''}

        <div class="project-list">
          ${items.map((p) => `
            <article class="wb-item min-w-0">
              <div class="wb-item-top">
                <div class="wb-item-tags">
                  <span class="mono-badge">${escapeHtml(p.stageLabel)}</span>
                  <span class="muted-text">最近更新 ${escapeHtml(p.updatedAt)}</span>
                </div>
                <span class="status-pill ${p.published ? 'is-ok' : ''}">${p.published ? '已上架公开展厅' : '仅在工坊打磨'}</span>
              </div>
              <h3 class="wb-item-title">${escapeHtml(p.title)}</h3>
              <p class="body-copy">${escapeHtml(p.handoffSummary)}</p>
              <p class="mono-meta">真身路径：${escapeHtml(p.localPath)}</p>
              <div class="work-actions">
                <button type="button" class="btn-primary" data-action="open-handoff" data-id="${p.id}">
                  复制跨 AI 接力棒
                </button>
                <button type="button" class="btn-secondary" data-action="simulate-launch" data-id="${p.id}">
                  本机一键开工
                </button>
                <button type="button" class="ghost-btn" data-action="toggle-publish" data-id="${p.id}">
                  ${p.published ? '从展厅撤回' : '上架到公开展厅'}
                </button>
              </div>
            </article>
          `).join('')}
        </div>
      </section>
    `;
  }

  function renderWorkbenchInbox() {
    return `
      <section class="wb-section" aria-label="多 AI 统一收件台">
        <div class="section-head">
          <div>
            <h2 class="section-title">多 AI 统一收件台</h2>
            <p class="section-sub">在 Google AI、ChatGPT、Muse、豆包或 GitHub 看到的零散灵感与零件，统一先丢进这里。</p>
          </div>
        </div>

        <form class="capture-form" data-form="add-inbox" novalidate>
          <div class="capture-grid">
            <div class="field-group">
              <label class="field-label" for="inbox-source">来源平台</label>
              <select id="inbox-source" name="source" class="select-input">
                <option value="Google AI">Google AI</option>
                <option value="ChatGPT">ChatGPT</option>
                <option value="Muse">Muse</option>
                <option value="GitHub">GitHub</option>
                <option value="豆包 / 国内 Agent">豆包 / 国内 Agent</option>
              </select>
            </div>
            <div class="field-group flex-grow">
              <label class="field-label" for="inbox-title">零件链接 / 灵感标题</label>
              <input id="inbox-title" name="title" type="text" class="text-input" placeholder="贴一条 GitHub 仓库链接，或记一句刚冒出来的想法" />
              <p class="field-error" id="inbox-title-err" hidden></p>
            </div>
          </div>
          <div class="field-group">
            <label class="field-label" for="inbox-note">一句话备注（可留空，后续由 AI 自动补全）</label>
            <input id="inbox-note" name="note" type="text" class="text-input" placeholder="比如：适合拿来改造成桌面电子小玩意，或「AI陈」反吹牛选题" />
          </div>
          <div class="action-row">
            <button type="submit" class="btn-primary" ${state.busyKey === 'add-inbox' ? 'disabled' : ''}>
              ${state.busyKey === 'add-inbox' ? '收入中…' : '收进统一台子'}
            </button>
          </div>
        </form>

        <div class="inbox-list">
          ${state.inbox.map((item) => `
            <article class="wb-item min-w-0">
              <div class="wb-item-top">
                <div class="wb-item-tags">
                  <span class="mono-badge">${escapeHtml(item.source)}</span>
                  ${item.isVideoTopic ? '<span class="status-pill is-warn">AI陈选题</span>' : ''}
                  <span class="muted-text">${escapeHtml(item.time)}</span>
                </div>
                <span class="muted-text">归属：${escapeHtml(item.targetProject)}</span>
              </div>
              <h3 class="wb-item-title">${escapeHtml(item.title)}</h3>
              ${item.note ? `<p class="body-copy">${escapeHtml(item.note)}</p>` : ''}
              <div class="work-actions">
                <button type="button" class="ghost-btn" data-action="toggle-topic" data-id="${item.id}">
                  ${item.isVideoTopic ? '取消选题标记' : '标为「AI陈」选题'}
                </button>
                <button type="button" class="ghost-btn" data-action="delete-inbox" data-id="${item.id}">移出收件台</button>
              </div>
            </article>
          `).join('')}
        </div>
      </section>
    `;
  }

  function renderWorkbenchView() {
    const summaryBar = `
      <section class="wb-banner">
        <div class="min-w-0">
          <p class="eyebrow">PRIVATE AI WORKBENCH · ${escapeHtml(CREATOR_PROFILE.vpsSpec)}</p>
          <h1 class="hero-title">总编控制台：少开新坑，让 24 小时 AI 把 0.3 磨成 1.0。</h1>
        </div>
        <div class="wb-kpis">
          <div class="kpi-cell"><span class="kpi-num num">${state.projects.filter((p) => p.published).length}</span><span class="kpi-label">已上架展厅</span></div>
          <div class="kpi-cell"><span class="kpi-num num">${state.reviews.filter((r) => r.status === 'pending').length}</span><span class="kpi-label">待审 Agent PR</span></div>
          <div class="kpi-cell"><span class="kpi-num num">${state.inbox.length}</span><span class="kpi-label">收件台碎片</span></div>
        </div>
      </section>
    `;

    if (state.uiState === 'loading' || state.uiState === 'empty' || state.uiState === 'error') {
      return `
        <main class="container page-main">
          ${summaryBar}
          ${renderStatePlaceholder('后台工坊')}
        </main>
      `;
    }

    if (state.variant === 'a') {
      // 方案 A：桌面 8/4 双栏编辑部工坊
      return `
        <main class="container page-main">
          ${summaryBar}
          <div class="editorial-wb-grid">
            <div class="wb-main-col min-w-0">
              ${renderWorkbenchReviews()}
              ${renderWorkbenchProjects()}
            </div>
            <aside class="wb-side-col min-w-0">
              ${renderWorkbenchInbox()}
            </aside>
          </div>
        </main>
      `;
    }

    // 方案 B：暗夜实验室 — 左侧极简聚焦导航 + 右侧单焦点主舞台
    const tabs = [
      { id: 'focus', label: '今日总览', count: '' },
      { id: 'reviews', label: '24h 审片台', count: state.reviews.filter((r) => r.status === 'pending').length },
      { id: 'projects', label: '真身项目', count: state.projects.length },
      { id: 'inbox', label: '多 AI 收件台', count: state.inbox.length },
    ];

    let stageHtml = '';
    if (state.wbTab === 'reviews') stageHtml = renderWorkbenchReviews();
    else if (state.wbTab === 'projects') stageHtml = renderWorkbenchProjects();
    else if (state.wbTab === 'inbox') stageHtml = renderWorkbenchInbox();
    else {
      stageHtml = `
        <div class="focus-stack">
          ${renderWorkbenchReviews()}
          ${renderWorkbenchProjects()}
        </div>
      `;
    }

    return `
      <main class="container page-main">
        ${summaryBar}
        <div class="atelier-wb-shell">
          <aside class="atelier-rail" aria-label="工坊工作区导航">
            ${tabs.map((t) => `
              <button type="button" class="rail-btn ${state.wbTab === t.id ? 'is-active' : ''}" data-action="set-tab" data-tab="${t.id}">
                <span>${t.label}</span>
                ${t.count !== '' ? `<span class="rail-count num">${t.count}</span>` : ''}
              </button>
            `).join('')}
          </aside>
          <div class="atelier-stage min-w-0">
            ${stageHtml}
          </div>
        </div>
      </main>
    `;
  }

  function renderWorkDetailDrawer() {
    if (!state.selectedWorkId) return '';
    const raw = state.projects.find((p) => p.id === state.selectedWorkId);
    if (!raw) return '';
    const p = getProjectDisplay(raw);

    return `
      <div class="overlay-backdrop" data-action="close-overlays">
        <aside class="detail-drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" onclick="event.stopPropagation()">
          <div class="drawer-head">
            <span class="mono-badge">${escapeHtml(p.stageLabel)} · ${escapeHtml(p.categoryLabel)}</span>
            <button type="button" class="ghost-btn" data-action="close-overlays" aria-label="关闭作品详情">关闭 (Esc)</button>
          </div>

          <div class="drawer-scroll">
            <h2 id="drawer-title" class="drawer-title">${escapeHtml(p.title)}</h2>
            <p class="body-copy">${escapeHtml(p.subtitle)}</p>

            <div class="preview-frame drawer-preview">${p.previewSvg}</div>

            <div class="drawer-block">
              <h3>为什么做这个</h3>
              <p class="body-copy">${escapeHtml(p.motivation)}</p>
            </div>

            <div class="drawer-block">
              <h3>真实踩坑与取舍</h3>
              <p class="body-copy">${escapeHtml(p.pitfall)}</p>
            </div>

            <div class="drawer-block">
              <h3>真身仓库与技术栈</h3>
              <div class="tech-row">
                ${p.techStack.map((t) => `<span class="tech-tag">${escapeHtml(t)}</span>`).join('')}
              </div>
              <div class="work-actions">
                <a class="btn-primary" href="${escapeHtml(p.repoUrl)}" target="_blank" rel="noreferrer">打开 GitHub 源码 ↗</a>
                <button type="button" class="btn-secondary" data-action="open-handoff" data-id="${p.id}">复制跨 AI 接力棒</button>
              </div>
            </div>

            <div class="drawer-block">
              <h3>程序员双模直评区（GitHub 登录 + 免代理兜底）</h3>
              <p class="muted-note">海外访问直接关联 GitHub Discussions；国内无代理开发者可直接填写 GitHub 账号拍砖留言。</p>

              <div class="comment-list">
                ${p.comments.length === 0 ? '<p class="muted-note">还没有人评价过这个作品，欢迎留下第一条技术建议。</p>' : p.comments.map((c) => `
                  <div class="comment-item">
                    <div class="comment-head">
                      <strong>@${escapeHtml(c.author)}</strong>
                      <span class="mono-badge">${escapeHtml(c.source)}</span>
                      <span class="muted-text">${escapeHtml(c.time)}</span>
                    </div>
                    <p class="body-copy">${escapeHtml(c.body)}</p>
                  </div>
                `).join('')}
              </div>

              <form class="comment-form" data-form="add-comment" data-id="${p.id}" novalidate>
                <div class="field-group">
                  <label class="field-label" for="comment-author">你的 GitHub 用户名或称呼</label>
                  <input id="comment-author" name="author" type="text" class="text-input" spellcheck="false" autocomplete="username" placeholder="例如：octocat" />
                  <p class="field-error" id="comment-author-err" hidden></p>
                </div>
                <div class="field-group">
                  <label class="field-label" for="comment-body">技术评价 / 挑刺建议</label>
                  <textarea id="comment-body" name="body" rows="3" class="text-input" placeholder="代码哪里写得粗糙、架构怎么改更稳，直接说就行"></textarea>
                  <p class="field-error" id="comment-body-err" hidden></p>
                </div>
                <button type="submit" class="btn-primary" ${state.busyKey === 'add-comment' ? 'disabled' : ''}>
                  ${state.busyKey === 'add-comment' ? '提交中…' : '发布程序员点评'}
                </button>
              </form>
            </div>
          </div>
        </aside>
      </div>
    `;
  }

  function renderHandoffModal() {
    if (!state.handoffWorkId) return '';
    const p = state.projects.find((item) => item.id === state.handoffWorkId);
    if (!p) return '';

    const packet = [
      `# 跨 AI 接力棒 · ${p.title}`,
      `- 仓库地址：${p.repoUrl}`,
      `- 本地真身目录：${p.localPath}`,
      `- 当前阶段：${p.stageLabel}（${p.updatedAt}）`,
      `- 上次做到哪：${p.handoffSummary}`,
      `- 接下来只做这几步：\n${p.nextTodos.map((t, i) => `  ${i + 1}. ${t}`).join('\n')}`,
      `- 纪律要求：严禁另起新文件夹或推翻现有框架，只基于上述真身目录增量迭代。`,
    ].join('\n');

    return `
      <div class="overlay-backdrop" data-action="close-handoff">
        <div class="handoff-modal" role="dialog" aria-modal="true" aria-labelledby="handoff-title" onclick="event.stopPropagation()">
          <div class="drawer-head">
            <span class="mono-badge">CROSS-AI HANDOFF PACKET</span>
            <button type="button" class="ghost-btn" data-action="close-handoff">关闭 (Esc)</button>
          </div>
          <h2 id="handoff-title" class="drawer-title">一键打包现场，换哪家 AI 都能直接续上</h2>
          <p class="body-copy">直接复制下面这段上下文，贴进 Google AI、ChatGPT、Muse 或国内 Agent，省去每次从头解释。</p>
          <pre class="handoff-pre" id="handoff-code">${escapeHtml(packet)}</pre>
          <div class="work-actions">
            <button type="button" class="btn-primary" data-action="copy-handoff">复制接力棒全文</button>
            <button type="button" class="btn-secondary" data-action="close-handoff">完成</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderFooterDiagnostic() {
    const states = [
      { id: 'normal', label: '正常态' },
      { id: 'loading', label: '加载态' },
      { id: 'empty', label: '空态' },
      { id: 'error', label: '报错态' },
      { id: 'long', label: '极端长文态' },
    ];
    return `
      <footer class="site-footer">
        <div class="container footer-inner">
          <p class="footer-note">第 1 步视觉定版样页 · 双面架构演示（正面同步 datongcfl.github.io，背面部署腾讯云 4C8G40G）</p>
          <div class="diag-bar" role="group" aria-label="界面五态自检切换">
            <span class="diag-label">五态体检：</span>
            ${states.map((s) => `
              <button type="button" class="diag-btn ${state.uiState === s.id ? 'is-active' : ''}" data-action="set-state" data-state="${s.id}">
                ${s.label}
              </button>
            `).join('')}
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
    root.innerHTML = `
      ${renderHeader()}
      ${state.view === 'showcase' ? renderShowcaseView() : renderWorkbenchView()}
      ${renderFooterDiagnostic()}
      ${renderWorkDetailDrawer()}
      ${renderHandoffModal()}
      ${renderToast()}
    `;
  }

  // Event delegation
  root.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'set-view') {
      state.view = btn.dataset.view;
      state.selectedWorkId = null;
      syncUrl();
      render();
    } else if (action === 'set-cat') {
      state.cat = btn.dataset.cat;
      syncUrl();
      render();
    } else if (action === 'set-tab') {
      state.wbTab = btn.dataset.tab;
      syncUrl();
      render();
    } else if (action === 'set-state') {
      state.uiState = btn.dataset.state;
      syncUrl();
      render();
    } else if (action === 'reset-normal') {
      state.uiState = 'normal';
      state.cat = 'all';
      syncUrl();
      render();
    } else if (action === 'open-work') {
      state.selectedWorkId = btn.dataset.id;
      syncUrl();
      render();
    } else if (action === 'close-overlays') {
      state.selectedWorkId = null;
      syncUrl();
      render();
    } else if (action === 'open-handoff') {
      state.handoffWorkId = btn.dataset.id;
      render();
    } else if (action === 'close-handoff') {
      state.handoffWorkId = null;
      render();
    } else if (action === 'copy-handoff') {
      const code = document.getElementById('handoff-code')?.textContent || '';
      navigator.clipboard?.writeText(code).catch(() => {});
      showToast('已复制跨 AI 接力棒，可直接贴给 Google AI / ChatGPT / Muse');
      state.handoffWorkId = null;
      render();
    } else if (action === 'simulate-launch') {
      const p = state.projects.find((item) => item.id === btn.dataset.id);
      if (p) showToast(`已通过本机轻桥接打开：${p.localPath}`);
    } else if (action === 'toggle-hidden-dirs') {
      state.showHiddenDirs = !state.showHiddenDirs;
      render();
    } else if (action === 'toggle-publish') {
      const p = state.projects.find((item) => item.id === btn.dataset.id);
      if (!p) return;
      const prev = p.published;
      p.published = !prev;
      render();
      showToast(
        p.published ? `「${p.title}」已同步上架公开展厅` : `「${p.title}」已从公开展厅撤回`,
        () => {
          p.published = prev;
          state.toast = null;
          render();
        }
      );
    } else if (action === 'approve-review') {
      const r = state.reviews.find((item) => item.id === btn.dataset.id);
      if (!r || state.busyKey) return;
      state.busyKey = `approve-${r.id}`;
      render();
      setTimeout(() => {
        state.busyKey = null;
        r.status = 'approved';
        state.rejectingId = null;
        render();
        showToast(`已批准合并 ${r.repo} ${r.prNumber}`, () => {
          r.status = 'pending';
          state.toast = null;
          render();
        });
      }, 320);
    } else if (action === 'toggle-reject') {
      state.rejectingId = state.rejectingId === btn.dataset.id ? null : btn.dataset.id;
      render();
    } else if (action === 'toggle-topic') {
      const item = state.inbox.find((i) => i.id === btn.dataset.id);
      if (item) {
        item.isVideoTopic = !item.isVideoTopic;
        render();
      }
    } else if (action === 'delete-inbox') {
      const idx = state.inbox.findIndex((i) => i.id === btn.dataset.id);
      if (idx === -1) return;
      const [removed] = state.inbox.splice(idx, 1);
      render();
      showToast(`已移出收件台：${removed.title}`, () => {
        state.inbox.splice(idx, 0, removed);
        state.toast = null;
        render();
      });
    } else if (action === 'undo-toast') {
      state.toast?.undoFn?.();
    }
  });

  root.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.target;
    const formType = form.dataset.form;

    if (formType === 'add-comment') {
      const id = form.dataset.id;
      const authorEl = form.querySelector('#comment-author');
      const bodyEl = form.querySelector('#comment-body');
      const authorErr = form.querySelector('#comment-author-err');
      const bodyErr = form.querySelector('#comment-body-err');
      const author = authorEl.value.trim();
      const body = bodyEl.value.trim();

      authorErr.hidden = true;
      bodyErr.hidden = true;

      if (!author) {
        authorErr.textContent = '请填写你的 GitHub 用户名或称呼';
        authorErr.hidden = false;
        authorEl.focus();
        return;
      }
      if (!body) {
        bodyErr.textContent = '请写下至少一句真实建议或挑刺内容';
        bodyErr.hidden = false;
        bodyEl.focus();
        return;
      }

      state.busyKey = 'add-comment';
      render();
      setTimeout(() => {
        state.busyKey = null;
        const p = state.projects.find((item) => item.id === id);
        if (p) {
          p.comments.unshift({
            id: `c-${Date.now()}`,
            author,
            source: '本地留言',
            time: '刚刚',
            body,
          });
        }
        render();
        showToast('点评已发布到作品页');
      }, 280);
    } else if (formType === 'reject-review') {
      const id = form.dataset.id;
      const input = form.querySelector('input[name="feedback"]');
      const err = form.querySelector(`#reject-err-${id}`);
      const val = input.value.trim();
      if (!val) {
        err.textContent = '请写一句修改方向，方便云端 Agent 直接返工';
        err.hidden = false;
        input.focus();
        return;
      }
      const r = state.reviews.find((item) => item.id === id);
      if (r) {
        r.status = 'rejected';
        r.feedback = val;
        state.rejectingId = null;
        render();
        showToast(`已退回 ${r.prNumber} 给云端 Agent 重改`);
      }
    } else if (formType === 'add-inbox') {
      const source = form.querySelector('#inbox-source').value;
      const titleEl = form.querySelector('#inbox-title');
      const noteEl = form.querySelector('#inbox-note');
      const titleErr = form.querySelector('#inbox-title-err');
      const title = titleEl.value.trim();
      const note = noteEl.value.trim();

      if (!title) {
        titleErr.textContent = '请先粘贴链接或输入一句话灵感';
        titleErr.hidden = false;
        titleEl.focus();
        return;
      }

      state.busyKey = 'add-inbox';
      render();
      setTimeout(() => {
        state.busyKey = null;
        state.inbox.unshift({
          id: `inb-${Date.now()}`,
          source,
          title,
          note,
          targetProject: '待 AI 归类',
          isVideoTopic: false,
          time: '刚刚',
        });
        render();
        showToast('已收入统一台子');
      }, 240);
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.handoffWorkId) {
        state.handoffWorkId = null;
        render();
      } else if (state.selectedWorkId) {
        state.selectedWorkId = null;
        syncUrl();
        render();
      }
    }
  });

  render();
}
