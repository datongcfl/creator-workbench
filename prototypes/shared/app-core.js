import {
  CREATOR_PROFILE,
  CATEGORIES,
  INITIAL_PROJECTS,
  HIDDEN_RESIDUE_DIRS,
  INITIAL_REVIEWS,
  INITIAL_INBOX,
  LONG_TEXT_SAMPLE,
} from './data.js';
import { ICONS } from './icons.js';
import { mountArtCanvases, stopArtCanvases } from './art-canvases.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function initWorkbenchApp({ variant }) {
  // variant: 'apple' | 'linear'
  const params = new URLSearchParams(window.location.search);

  const state = {
    variant,
    view: params.get('view') === 'workbench' ? 'workbench' : 'showcase',
    cat: params.get('cat') || 'all',
    wbTab: ['reviews', 'projects', 'inbox'].includes(params.get('tab')) ? params.get('tab') : 'reviews',
    uiState: ['normal', 'loading', 'empty', 'error', 'long'].includes(params.get('state'))
      ? params.get('state')
      : 'normal',
    stageWorkId: INITIAL_PROJECTS[0].id,
    selectedWorkId: params.get('work') || null,
    selectedReviewId: INITIAL_REVIEWS[0].id,
    selectedProjectId: INITIAL_PROJECTS[0].id,
    selectedInboxId: INITIAL_INBOX[0].id,
    handoffWorkId: null,
    cmdOpen: false,
    cmdQuery: '',
    showHiddenDirs: false,
    qaOpen: false,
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
    if (state.view === 'workbench' && state.wbTab !== 'reviews') next.set('tab', state.wbTab);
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

  function renderArtMedia(p, extraClass = '') {
    if (p.artType === 'image') {
      return `
        <div class="art-frame ${extraClass}">
          <img src="${escapeHtml(p.imageSrc)}" alt="${escapeHtml(p.imageAlt || p.title)}" loading="lazy" />
        </div>
      `;
    }
    return `
      <div class="art-frame ${extraClass}">
        <canvas class="art-canvas" data-art="${escapeHtml(p.artKey)}" aria-label="${escapeHtml(p.title)} 交互画布"></canvas>
      </div>
    `;
  }

  function renderHeader() {
    const otherLink = state.variant === 'apple' ? '../b-atelier/' : '../a-editorial/';
    const otherLabel = state.variant === 'apple' ? 'Linear 暗黑版' : 'Apple 展厅版';

    if (state.variant === 'apple') {
      return `
        <header class="apple-global-nav">
          <div class="container global-nav-inner">
            <a class="global-brand" href="../index.html">${escapeHtml(CREATOR_PROFILE.handle)}</a>
            <div class="global-links">
              <button type="button" class="global-link ${state.view === 'showcase' ? 'is-active' : ''}" data-action="set-view" data-view="showcase">展厅</button>
              <button type="button" class="global-link ${state.view === 'workbench' ? 'is-active' : ''}" data-action="set-view" data-view="workbench">工坊</button>
              <a class="global-link" href="${otherLink}">${otherLabel}</a>
              <a class="global-link" href="../index.html">对比</a>
              <button type="button" class="global-search-btn" data-action="open-cmd" aria-label="打开命令面板">
                ${ICONS.search}<span>⌘K</span>
              </button>
            </div>
          </div>
        </header>
        <div class="apple-sub-nav">
          <div class="container sub-nav-inner">
            <span class="sub-nav-title">${state.view === 'showcase' ? '个人精品展厅' : 'macOS 私人工坊'}</span>
            <div class="sub-nav-actions">
              <span class="sub-nav-meta">${escapeHtml(CREATOR_PROFILE.publishTarget)}</span>
              <button type="button" class="pill-primary-sm" data-action="set-view" data-view="${state.view === 'showcase' ? 'workbench' : 'showcase'}">
                ${state.view === 'showcase' ? '进入工坊' : '看公开展厅'}
              </button>
            </div>
          </div>
        </div>
      `;
    }

    // Linear 顶栏
    return `
      <header class="linear-header">
        <div class="container linear-header-inner">
          <div class="linear-brand-group">
            <a class="linear-brand" href="../index.html">
              <span class="linear-logo-mark" aria-hidden="true"></span>
              <span>${escapeHtml(CREATOR_PROFILE.handle)}</span>
            </a>
            <span class="linear-badge">DESIGN.md</span>
          </div>

          <nav class="linear-nav" aria-label="视图切换">
            <button type="button" class="linear-nav-item ${state.view === 'showcase' ? 'is-active' : ''}" data-action="set-view" data-view="showcase">公开展厅</button>
            <button type="button" class="linear-nav-item ${state.view === 'workbench' ? 'is-active' : ''}" data-action="set-view" data-view="workbench">私人工坊</button>
            <a class="linear-nav-item" href="${otherLink}">${otherLabel}</a>
            <a class="linear-nav-item" href="../index.html">对比页</a>
          </nav>

          <div class="linear-header-right">
            <button type="button" class="cmd-trigger-btn" data-action="open-cmd">
              ${ICONS.search}<span>搜索 / 指令</span><kbd>⌘K</kbd>
            </button>
          </div>
        </div>
      </header>
    `;
  }

  function renderStatePlaceholder(scopeLabel) {
    if (state.uiState === 'loading') {
      return `
        <section class="state-panel" aria-live="polite" aria-busy="true">
          <div class="skel-bar"></div>
          <div class="skel-grid"><div class="skel-box"></div><div class="skel-box"></div></div>
          <p class="muted-note">正在同步 ${escapeHtml(scopeLabel)}…</p>
        </section>
      `;
    }
    if (state.uiState === 'empty') {
      return `
        <section class="state-panel" aria-live="polite">
          <h2 class="state-title">当前分类暂无上架作品</h2>
          <p class="body-copy">该分类下的项目仍在工坊打磨，或已暂时撤回。</p>
          <div class="action-row">
            <button type="button" class="btn-primary" data-action="reset-normal">恢复正常视图</button>
            <button type="button" class="btn-secondary" data-action="set-view" data-view="workbench">前往私人工坊</button>
          </div>
        </section>
      `;
    }
    if (state.uiState === 'error') {
      return `
        <section class="state-panel is-error" role="alert">
          <h2 class="state-title">未能连接到 GitHub 与腾讯云同步接口</h2>
          <p class="body-copy">本地真身目录与已缓存索引完好无损，请稍后重试。</p>
          <div class="action-row">
            <button type="button" class="btn-primary" data-action="reset-normal">重新连接</button>
          </div>
        </section>
      `;
    }
    return '';
  }

  function renderAppleShowcase() {
    const published = getPublishedProjects();
    if (state.uiState === 'loading' || state.uiState === 'empty' || state.uiState === 'error') {
      return `<main class="container apple-state-wrap">${renderStatePlaceholder('公开展厅')}</main>`;
    }

    const displayItems = published.map(getProjectDisplay);
    const [lead, ...rest] = displayItems;

    return `
      <main class="apple-showcase">
        <section class="apple-filter-band">
          <div class="container apple-filter-inner">
            <div class="filter-pills" role="tablist" aria-label="作品分类">
              ${CATEGORIES.map((c) => `
                <button type="button" role="tab" aria-selected="${state.cat === c.id}" class="apple-chip ${state.cat === c.id ? 'is-active' : ''}" data-action="set-cat" data-cat="${c.id}">
                  ${escapeHtml(c.label)}
                </button>
              `).join('')}
            </div>
            <span class="apple-count num">${published.length} 件已定版作品</span>
          </div>
        </section>

        ${lead ? `
          <section class="product-tile-dark apple-hero-tile">
            <div class="container apple-hero-inner">
              <p class="tile-eyebrow">${escapeHtml(lead.categoryLabel)} · ${escapeHtml(lead.stageLabel)}</p>
              <h1 class="apple-hero-title">${escapeHtml(lead.title)}</h1>
              <p class="apple-hero-sub">${escapeHtml(lead.subtitle)}</p>
              <div class="apple-cta-pair">
                <button type="button" class="pill-primary" data-action="open-work" data-id="${lead.id}">
                  看思路与点评（<span class="num">${lead.comments.length}</span>）
                </button>
                <a class="pill-secondary-dark" href="${escapeHtml(lead.repoUrl)}" target="_blank" rel="noreferrer">GitHub 源码</a>
              </div>
              <div class="apple-hero-media">
                ${renderArtMedia(lead)}
              </div>
            </div>
          </section>
        ` : ''}

        ${rest.length > 0 ? `
          <section class="apple-tiles-grid">
            ${rest.map((p, idx) => {
              const isDark = idx % 2 === 1;
              return `
                <article class="apple-tile ${isDark ? 'product-tile-dark' : 'product-tile-light'} min-w-0">
                  <div class="apple-tile-copy min-w-0">
                    <p class="tile-eyebrow">${escapeHtml(p.indexLabel)} · ${escapeHtml(p.categoryLabel)}</p>
                    <h2 class="apple-tile-title">${escapeHtml(p.title)}</h2>
                    <p class="apple-tile-sub clamp-2">${escapeHtml(p.subtitle)}</p>
                    <div class="apple-cta-pair">
                      <button type="button" class="pill-primary" data-action="open-work" data-id="${p.id}">
                        详情与点评（<span class="num">${p.comments.length}</span>）
                      </button>
                      <a class="${isDark ? 'link-on-dark' : 'link-on-light'}" href="${escapeHtml(p.repoUrl)}" target="_blank" rel="noreferrer">源码 ${ICONS.external}</a>
                    </div>
                  </div>
                  <div class="apple-tile-media">
                    ${renderArtMedia(p)}
                  </div>
                </article>
              `;
            }).join('')}
          </section>
        ` : ''}
      </main>
    `;
  }

  function renderLinearShowcase() {
    const published = getPublishedProjects();
    if (state.uiState === 'loading' || state.uiState === 'empty' || state.uiState === 'error') {
      return `<main class="container linear-main">${renderStatePlaceholder('公开展厅')}</main>`;
    }

    const displayItems = published.map(getProjectDisplay);
    const activeStage = displayItems.find((p) => p.id === state.stageWorkId) || displayItems[0];

    return `
      <main class="container linear-main">
        <section class="linear-hero">
          <div class="linear-hero-eyebrow">
            <span class="linear-dot"></span>
            <span>${escapeHtml(CREATOR_PROFILE.publishTarget)} · 开源作品与技术笔记</span>
          </div>
          <h1 class="linear-display-lg">只把打磨过关的作品端上台面，<br class="desktop-br" />请真程序员挑刺。</h1>
          <p class="linear-hero-sub">
            每一件都经过实测、代码可运行。附带真实踩坑取舍、本地真身仓库与 GitHub 程序员直评区。
          </p>
          <div class="linear-hero-actions">
            ${activeStage ? `
              <button type="button" class="linear-btn-primary" data-action="open-work" data-id="${activeStage.id}">
                试玩与点评（<span class="num">${activeStage.comments.length}</span>）
              </button>
            ` : ''}
            <button type="button" class="linear-btn-secondary" data-action="set-view" data-view="workbench">
              打开私人工坊
            </button>
          </div>
        </section>

        ${activeStage ? `
          <section class="product-screenshot-card" aria-label="交互作品舞台">
            <div class="stage-tabs" role="tablist" aria-label="切换舞台作品">
              ${displayItems.slice(0, 4).map((p) => `
                <button type="button" role="tab" aria-selected="${activeStage.id === p.id}" class="stage-tab ${activeStage.id === p.id ? 'is-active' : ''}" data-action="set-stage" data-id="${p.id}">
                  <span class="num">${escapeHtml(p.indexLabel)}</span>
                  <span class="truncate">${escapeHtml(p.title)}</span>
                </button>
              `).join('')}
            </div>
            <div class="stage-grid">
              <div class="stage-media">
                ${renderArtMedia(activeStage)}
              </div>
              <div class="stage-info min-w-0">
                <p class="linear-mono-label">${escapeHtml(activeStage.categoryLabel)} · ${escapeHtml(activeStage.stageLabel)}</p>
                <h2 class="linear-headline">${escapeHtml(activeStage.title)}</h2>
                <p class="body-copy">${escapeHtml(activeStage.motivation)}</p>
                <p class="linear-stack">${activeStage.techStack.map(escapeHtml).join(' · ')}</p>
                <div class="action-row">
                  <button type="button" class="linear-btn-primary" data-action="open-work" data-id="${activeStage.id}">
                    查看踩坑与评论
                  </button>
                  <a class="linear-btn-secondary" href="${escapeHtml(activeStage.repoUrl)}" target="_blank" rel="noreferrer">
                    ${ICONS.external}<span>GitHub 仓库</span>
                  </a>
                </div>
              </div>
            </div>
          </section>
        ` : ''}

        <section class="linear-section-block">
          <div class="linear-block-head">
            <h2 class="linear-headline">全部已上架作品</h2>
            <div class="filter-pills" role="tablist" aria-label="分类筛选">
              ${CATEGORIES.map((c) => `
                <button type="button" role="tab" aria-selected="${state.cat === c.id}" class="linear-pill-tab ${state.cat === c.id ? 'is-active' : ''}" data-action="set-cat" data-cat="${c.id}">
                  ${escapeHtml(c.label)}
                </button>
              `).join('')}
            </div>
          </div>

          <div class="linear-cards-grid">
            ${displayItems.map((p) => `
              <article class="linear-feature-card min-w-0">
                ${renderArtMedia(p)}
                <div class="linear-card-body min-w-0">
                  <div class="linear-card-meta">
                    <span class="num">${escapeHtml(p.indexLabel)}</span>
                    <span>${escapeHtml(p.categoryLabel)}</span>
                    <span>·</span>
                    <span>${escapeHtml(p.updatedAt)}</span>
                  </div>
                  <h3 class="linear-card-title">${escapeHtml(p.title)}</h3>
                  <p class="body-copy clamp-2">${escapeHtml(p.subtitle)}</p>
                  <div class="linear-card-foot">
                    <button type="button" class="linear-text-btn" data-action="open-work" data-id="${p.id}">
                      思路与点评（<span class="num">${p.comments.length}</span>）
                    </button>
                    <a class="linear-text-link" href="${escapeHtml(p.repoUrl)}" target="_blank" rel="noreferrer">源码 ${ICONS.external}</a>
                  </div>
                </div>
              </article>
            `).join('')}
          </div>
        </section>
      </main>
    `;
  }

  function renderWorkbenchInspector() {
    if (state.wbTab === 'reviews') {
      const r = state.reviews.find((item) => item.id === state.selectedReviewId) || state.reviews[0];
      if (!r) return '<p class="muted-note">暂无待审记录</p>';
      const isRejecting = state.rejectingId === r.id;
      return `
        <div class="inspector-inner">
          <div class="inspector-top">
            <span class="mono-tag">${escapeHtml(r.repo)} · ${escapeHtml(r.prNumber)}</span>
            <span class="status-badge is-${r.status}">${r.status === 'approved' ? '已合并' : r.status === 'rejected' ? '已退回' : '待审片'}</span>
          </div>
          <h3 class="inspector-title">${escapeHtml(r.title)}</h3>
          <p class="muted-note">${escapeHtml(r.agentName)} · ${escapeHtml(r.time)} · <span class="diff-add num">${escapeHtml(r.diffAdd)}</span> <span class="diff-del num">${escapeHtml(r.diffDel)}</span></p>
          <p class="body-copy">${escapeHtml(r.summary)}</p>

          <div class="diff-box">
            <div class="diff-head">${escapeHtml(r.diffFiles)}</div>
            <pre class="diff-pre">${r.diffPreview.map((ln) => {
              const cls = ln.startsWith('+') ? 'is-add' : ln.startsWith('-') ? 'is-del' : 'is-hunk';
              return `<span class="diff-line ${cls}">${escapeHtml(ln)}</span>`;
            }).join('\n')}</pre>
          </div>

          ${r.status === 'rejected' && r.feedback ? `
            <p class="reject-echo">退回意见：${escapeHtml(r.feedback)}</p>
          ` : ''}

          ${r.status === 'pending' ? `
            <div class="action-row">
              <button type="button" class="btn-primary" ${state.busyKey === `approve-${r.id}` ? 'disabled' : ''} data-action="approve-review" data-id="${r.id}">
                ${ICONS.check}<span>${state.busyKey === `approve-${r.id}` ? '合并中…' : '批准合并'}</span>
              </button>
              <button type="button" class="btn-secondary" data-action="toggle-reject" data-id="${r.id}">
                ${isRejecting ? '取消退回' : '退回重改'}
              </button>
            </div>
          ` : ''}

          ${isRejecting ? `
            <form class="inline-form" data-form="reject-review" data-id="${r.id}" novalidate>
              <label class="field-label" for="reject-input-${r.id}">退回修改意见</label>
              <div class="inline-row">
                <input id="reject-input-${r.id}" name="feedback" type="text" class="text-input" placeholder="告诉云端 Agent 哪里要改" />
                <button type="submit" class="btn-primary">发回重改</button>
              </div>
              <p class="field-error" id="reject-err-${r.id}" hidden></p>
            </form>
          ` : ''}
        </div>
      `;
    }

    if (state.wbTab === 'projects') {
      const raw = state.projects.find((item) => item.id === state.selectedProjectId) || state.projects[0];
      if (!raw) return '';
      const p = getProjectDisplay(raw);
      const packet = [
        `# 跨 AI 接力棒 · ${p.title}`,
        `- 仓库：${p.repoUrl}`,
        `- 真身目录：${p.localPath}`,
        `- 阶段：${p.stageLabel}（${p.updatedAt}）`,
        `- 进度：${p.handoffSummary}`,
        `- 纪律：禁止另起新文件夹，基于上述真身增量迭代。`,
      ].join('\n');

      return `
        <div class="inspector-inner">
          <div class="inspector-top">
            <span class="mono-tag">${escapeHtml(p.indexLabel)} · ${escapeHtml(p.stageLabel)}</span>
            <div class="switch-wrap">
              <span class="switch-label">${p.published ? '已上架展厅' : '仅工坊'}</span>
              <button type="button" role="switch" aria-checked="${p.published}" aria-label="切换上架状态" class="switch-btn ${p.published ? 'is-on' : ''}" data-action="toggle-publish" data-id="${p.id}">
                <span class="switch-thumb"></span>
              </button>
            </div>
          </div>
          <h3 class="inspector-title">${escapeHtml(p.title)}</h3>
          <p class="body-copy">${escapeHtml(p.handoffSummary)}</p>
          <p class="mono-path">${escapeHtml(p.localPath)}</p>

          <div class="action-row">
            <button type="button" class="btn-primary" data-action="simulate-launch" data-id="${p.id}">
              ${ICONS.rocket}<span>本机一键开工</span>
            </button>
            <button type="button" class="btn-secondary" data-action="open-work" data-id="${p.id}">
              预览展厅详情
            </button>
          </div>

          <div class="handoff-inline">
            <div class="handoff-inline-head">
              <span>跨 AI 接力棒（Google AI / ChatGPT / Muse / 国内 Agent）</span>
              <button type="button" class="text-btn" data-action="copy-inline-handoff">
                ${ICONS.copy}<span>复制</span>
              </button>
            </div>
            <pre class="handoff-pre" id="inline-handoff-code">${escapeHtml(packet)}</pre>
          </div>
        </div>
      `;
    }

    // inbox inspector
    const item = state.inbox.find((i) => i.id === state.selectedInboxId) || state.inbox[0];
    return `
      <div class="inspector-inner">
        <form class="capture-form" data-form="add-inbox" novalidate>
          <h3 class="inspector-title">快速收进统一台子</h3>
          <div class="capture-row">
            <select id="inbox-source" name="source" class="select-input" aria-label="来源平台">
              <option value="Google AI">Google AI</option>
              <option value="ChatGPT">ChatGPT</option>
              <option value="Muse">Muse</option>
              <option value="GitHub">GitHub</option>
              <option value="豆包">豆包</option>
            </select>
            <input id="inbox-title" name="title" type="text" class="text-input flex-1" aria-label="链接或一句话灵感" placeholder="贴 GitHub 链接或一句话灵感" />
          </div>
          <p class="field-error" id="inbox-title-err" hidden></p>
          <div class="capture-row">
            <input id="inbox-note" name="note" type="text" class="text-input flex-1" aria-label="备注" placeholder="备注（可留空，后续由 AI 整理）" />
            <button type="submit" class="btn-primary" ${state.busyKey === 'add-inbox' ? 'disabled' : ''}>
              ${state.busyKey === 'add-inbox' ? '收入中…' : '收进台子'}
            </button>
          </div>
        </form>

        ${item ? `
          <div class="inspector-divider"></div>
          <div class="inspector-top">
            <span class="mono-tag">${escapeHtml(item.source)} · ${escapeHtml(item.time)}</span>
            <span class="muted-note">归属：${escapeHtml(item.targetProject)}</span>
          </div>
          <h3 class="inspector-title">${escapeHtml(item.title)}</h3>
          ${item.note ? `<p class="body-copy">${escapeHtml(item.note)}</p>` : ''}
          <div class="action-row">
            <button type="button" class="btn-secondary" data-action="toggle-topic" data-id="${item.id}">
              ${ICONS.spark}<span>${item.isVideoTopic ? '取消「AI陈」选题' : '标为「AI陈」选题'}</span>
            </button>
            <button type="button" class="btn-secondary" data-action="delete-inbox" data-id="${item.id}">
              移出收件台
            </button>
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderWorkbenchView() {
    const pendingReviews = state.reviews.filter((r) => r.status === 'pending').length;
    const publishedCount = state.projects.filter((p) => p.published).length;

    if (state.uiState === 'loading' || state.uiState === 'empty' || state.uiState === 'error') {
      return `<main class="container app-state-wrap">${renderStatePlaceholder('私人工坊')}</main>`;
    }

    const navItems = [
      { id: 'reviews', label: '24h 审片台', icon: ICONS.pr, count: pendingReviews },
      { id: 'projects', label: '真身项目', icon: ICONS.folder, count: state.projects.length },
      { id: 'inbox', label: '多 AI 收件台', icon: ICONS.inbox, count: state.inbox.length },
    ];

    let listHtml = '';
    if (state.wbTab === 'reviews') {
      listHtml = state.reviews.map((r) => {
        const icon = r.status === 'approved' ? ICONS.approved : r.status === 'rejected' ? ICONS.rejected : ICONS.pending;
        const active = state.selectedReviewId === r.id;
        return `
          <button type="button" class="list-row ${active ? 'is-selected' : ''}" data-action="select-review" data-id="${r.id}">
            <span class="row-icon is-${r.status}">${icon}</span>
            <div class="row-main min-w-0">
              <div class="row-top">
                <span class="row-id num">${escapeHtml(r.repo)} ${escapeHtml(r.prNumber)}</span>
                <span class="row-diff num"><span class="diff-add">${escapeHtml(r.diffAdd)}</span> <span class="diff-del">${escapeHtml(r.diffDel)}</span></span>
              </div>
              <span class="row-title">${escapeHtml(r.title)}</span>
              <span class="row-sub">${escapeHtml(r.agentName)} · ${escapeHtml(r.time)}</span>
            </div>
          </button>
        `;
      }).join('');
    } else if (state.wbTab === 'projects') {
      listHtml = state.projects.map(getProjectDisplay).map((p) => {
        const active = state.selectedProjectId === p.id;
        return `
          <button type="button" class="list-row ${active ? 'is-selected' : ''}" data-action="select-project" data-id="${p.id}">
            <span class="row-icon ${p.published ? 'is-approved' : 'is-pending'}">${p.published ? ICONS.approved : ICONS.pending}</span>
            <div class="row-main min-w-0">
              <div class="row-top">
                <span class="row-id num">${escapeHtml(p.indexLabel)} · ${escapeHtml(p.stageLabel)}</span>
                <span class="row-sub">${p.published ? '已上架' : '工坊中'}</span>
              </div>
              <span class="row-title">${escapeHtml(p.title)}</span>
              <span class="row-sub truncate">${escapeHtml(p.localPath)}</span>
            </div>
          </button>
        `;
      }).join('');
    } else {
      listHtml = state.inbox.map((item) => {
        const active = state.selectedInboxId === item.id;
        return `
          <button type="button" class="list-row ${active ? 'is-selected' : ''}" data-action="select-inbox" data-id="${item.id}">
            <span class="row-icon ${item.isVideoTopic ? 'is-rejected' : ''}">${ICONS.inbox}</span>
            <div class="row-main min-w-0">
              <div class="row-top">
                <span class="row-id">${escapeHtml(item.source)}</span>
                <span class="row-sub">${item.isVideoTopic ? 'AI陈选题' : escapeHtml(item.time)}</span>
              </div>
              <span class="row-title">${escapeHtml(item.title)}</span>
              <span class="row-sub">归属：${escapeHtml(item.targetProject)}</span>
            </div>
          </button>
        `;
      }).join('');
    }

    const activeLabel = navItems.find((n) => n.id === state.wbTab)?.label || '24h 审片台';

    return `
      <main class="wb-shell-wrap">
        <div class="container wb-shell">
          <aside class="wb-sidebar" aria-label="工坊导航">
            <button type="button" class="sidebar-cmd-btn" data-action="open-cmd">
              ${ICONS.search}<span>快速跳转…</span><kbd>⌘K</kbd>
            </button>

            <div class="sidebar-nav">
              ${navItems.map((n) => `
                <button type="button" class="sidebar-item ${state.wbTab === n.id ? 'is-active' : ''}" data-action="set-tab" data-tab="${n.id}">
                  <span class="sidebar-item-left">${n.icon}<span>${n.label}</span></span>
                  <span class="sidebar-count num">${n.count}</span>
                </button>
              `).join('')}
            </div>

            <div class="sidebar-residue">
              <button type="button" class="sidebar-residue-btn" data-action="toggle-hidden-dirs">
                <span>${state.showHiddenDirs ? '收起历史残留' : `已隐藏 ${HIDDEN_RESIDUE_DIRS.length} 个残留`}</span>
              </button>
              ${state.showHiddenDirs ? `
                <ul class="residue-mini-list">
                  ${HIDDEN_RESIDUE_DIRS.map((d) => `<li><code>${escapeHtml(d.name)}</code></li>`).join('')}
                </ul>
              ` : ''}
            </div>

            <div class="sidebar-status">
              <span class="online-dot" aria-hidden="true"></span>
              <span>${escapeHtml(CREATOR_PROFILE.vpsSpec)} · 24h Agent 在线</span>
            </div>
          </aside>

          <section class="wb-workspace min-w-0">
            <div class="wb-toolbar">
              <div class="wb-breadcrumb">
                <span>私人工坊</span>
                <span aria-hidden="true">/</span>
                <strong>${activeLabel}</strong>
              </div>
              <div class="wb-toolbar-stats num">
                <span>待审 ${pendingReviews}</span>
                <span>·</span>
                <span>已上架 ${publishedCount}</span>
              </div>
            </div>

            <div class="wb-master-detail">
              <div class="wb-list-pane min-w-0" role="list">
                ${listHtml}
              </div>
              <div class="wb-inspector-pane min-w-0">
                ${renderWorkbenchInspector()}
              </div>
            </div>
          </section>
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
            <span class="mono-tag">${escapeHtml(p.indexLabel)} · ${escapeHtml(p.categoryLabel)} · ${escapeHtml(p.stageLabel)}</span>
            <button type="button" class="btn-secondary" data-action="close-overlays" aria-label="关闭作品详情">
              ${ICONS.close}<span>关闭</span>
            </button>
          </div>

          <div class="drawer-scroll">
            <h2 id="drawer-title" class="drawer-title">${escapeHtml(p.title)}</h2>
            <p class="body-copy">${escapeHtml(p.subtitle)}</p>

            ${renderArtMedia(p, 'drawer-media')}

            <div class="drawer-section">
              <h3>为什么做这个</h3>
              <p class="body-copy">${escapeHtml(p.motivation)}</p>
            </div>

            <div class="drawer-section">
              <h3>真实踩坑与取舍</h3>
              <p class="body-copy">${escapeHtml(p.pitfall)}</p>
            </div>

            <div class="drawer-section">
              <h3>源码与接力</h3>
              <p class="mono-path">${p.techStack.map(escapeHtml).join(' · ')}</p>
              <div class="action-row">
                <a class="btn-primary" href="${escapeHtml(p.repoUrl)}" target="_blank" rel="noreferrer">
                  ${ICONS.external}<span>GitHub 仓库</span>
                </a>
                <button type="button" class="btn-secondary" data-action="open-handoff" data-id="${p.id}">
                  ${ICONS.copy}<span>复制跨 AI 接力棒</span>
                </button>
              </div>
            </div>

            <div class="drawer-section">
              <h3>程序员双模直评（GitHub / 免代理兜底）</h3>
              <div class="comment-list">
                ${p.comments.length === 0 ? '<p class="muted-note">暂无评价，欢迎留下第一条技术挑刺。</p>' : p.comments.map((c) => `
                  <div class="comment-row">
                    <div class="comment-meta">
                      <strong>@${escapeHtml(c.author)}</strong>
                      <span>${escapeHtml(c.source)}</span>
                      <span>·</span>
                      <span>${escapeHtml(c.time)}</span>
                    </div>
                    <p class="body-copy">${escapeHtml(c.body)}</p>
                  </div>
                `).join('')}
              </div>

              <form class="comment-form" data-form="add-comment" data-id="${p.id}" novalidate>
                <div class="field-group">
                  <label class="field-label" for="comment-author">GitHub 用户名或称呼</label>
                  <input id="comment-author" name="author" type="text" class="text-input" spellcheck="false" autocomplete="username" placeholder="例如：octocat" />
                  <p class="field-error" id="comment-author-err" hidden></p>
                </div>
                <div class="field-group">
                  <label class="field-label" for="comment-body">技术建议 / 架构挑刺</label>
                  <textarea id="comment-body" name="body" rows="3" class="text-input" placeholder="代码哪里写得粗糙、怎么改更稳，直接说"></textarea>
                  <p class="field-error" id="comment-body-err" hidden></p>
                </div>
                <button type="submit" class="btn-primary" ${state.busyKey === 'add-comment' ? 'disabled' : ''}>
                  ${state.busyKey === 'add-comment' ? '处理中…' : '发布点评'}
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
      `- 仓库：${p.repoUrl}`,
      `- 真身目录：${p.localPath}`,
      `- 阶段：${p.stageLabel}（${p.updatedAt}）`,
      `- 进度：${p.handoffSummary}`,
      `- 纪律：禁止另起新文件夹，基于上述真身增量迭代。`,
    ].join('\n');

    return `
      <div class="overlay-backdrop" data-action="close-handoff">
        <div class="handoff-modal" role="dialog" aria-modal="true" aria-labelledby="handoff-title" onclick="event.stopPropagation()">
          <div class="drawer-head">
            <span class="mono-tag">CROSS-AI HANDOFF</span>
            <button type="button" class="btn-secondary" data-action="close-handoff">关闭</button>
          </div>
          <h2 id="handoff-title" class="drawer-title">跨 AI 接力棒</h2>
          <pre class="handoff-pre" id="handoff-code">${escapeHtml(packet)}</pre>
          <div class="action-row">
            <button type="button" class="btn-primary" data-action="copy-handoff">${ICONS.copy}<span>复制全文</span></button>
          </div>
        </div>
      </div>
    `;
  }

  function renderCommandPalette() {
    if (!state.cmdOpen) return '';
    const q = state.cmdQuery.trim().toLowerCase();
    const items = [
      { id: 'cmd-showcase', group: '导航', label: '切换到 公开展厅', action: 'cmd-view', val: 'showcase' },
      { id: 'cmd-workbench', group: '导航', label: '切换到 私人工坊', action: 'cmd-view', val: 'workbench' },
      ...state.projects.map((p) => ({
        id: `cmd-proj-${p.id}`,
        group: '真身项目',
        label: `${p.indexLabel} ${p.title}`,
        action: 'cmd-work',
        val: p.id,
      })),
      ...state.reviews.map((r) => ({
        id: `cmd-rev-${r.id}`,
        group: '24h 审片',
        label: `${r.repo} ${r.prNumber} · ${r.title}`,
        action: 'cmd-review',
        val: r.id,
      })),
    ].filter((x) => !q || x.label.toLowerCase().includes(q) || x.group.toLowerCase().includes(q));

    return `
      <div class="overlay-backdrop" data-action="close-cmd">
        <div class="cmd-palette" role="dialog" aria-modal="true" aria-label="命令面板" onclick="event.stopPropagation()">
          <div class="cmd-input-wrap">
            ${ICONS.search}
            <input id="cmd-input" type="text" class="cmd-input" value="${escapeHtml(state.cmdQuery)}" placeholder="搜索项目、PR 审片或切换视图…" autocomplete="off" />
            <kbd>Esc</kbd>
          </div>
          <div class="cmd-results">
            ${items.length === 0 ? '<p class="muted-note cmd-empty">没有匹配的项目或指令</p>' : items.slice(0, 10).map((it) => `
              <button type="button" class="cmd-item" data-action="${it.action}" data-val="${escapeHtml(it.val)}">
                <span class="cmd-item-label">${escapeHtml(it.label)}</span>
                <span class="cmd-item-group">${escapeHtml(it.group)}</span>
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
      <footer class="site-footer">
        <div class="container footer-inner">
          <span class="colophon">${escapeHtml(CREATOR_PROFILE.handle)} · ${state.variant === 'apple' ? 'Apple DESIGN.md' : 'Linear DESIGN.md'}</span>
          <div class="qa-anchor">
            ${state.qaOpen ? `
              <div class="qa-popover" role="group" aria-label="五态切换">
                ${states.map((s) => `
                  <button type="button" class="qa-opt ${state.uiState === s.id ? 'is-active' : ''}" data-action="set-state" data-state="${s.id}">${s.label}</button>
                `).join('')}
              </div>
            ` : ''}
            <button type="button" class="qa-trigger" aria-expanded="${state.qaOpen}" data-action="toggle-qa">
              QA ${state.uiState !== 'normal' ? `(${states.find((x) => x.id === state.uiState)?.label})` : ''}
            </button>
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
    const hasOverlay = Boolean(state.selectedWorkId || state.handoffWorkId || state.cmdOpen);
    document.body.classList.toggle('is-modal-open', hasOverlay);

    const mainHtml = state.view === 'showcase'
      ? (state.variant === 'apple' ? renderAppleShowcase() : renderLinearShowcase())
      : renderWorkbenchView();

    root.innerHTML = `
      ${renderHeader()}
      ${mainHtml}
      ${renderFooter()}
      ${renderWorkDetailDrawer()}
      ${renderHandoffModal()}
      ${renderCommandPalette()}
      ${renderToast()}
    `;

    mountArtCanvases();

    if (state.cmdOpen) {
      const cmdEl = document.getElementById('cmd-input');
      if (cmdEl) {
        cmdEl.focus();
        cmdEl.setSelectionRange(cmdEl.value.length, cmdEl.value.length);
      }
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

    if (action === 'set-view') {
      state.view = btn.dataset.view;
      state.selectedWorkId = null;
      state.qaOpen = false;
      syncUrl();
      render();
    } else if (action === 'set-cat') {
      state.cat = btn.dataset.cat;
      syncUrl();
      render();
    } else if (action === 'set-stage') {
      state.stageWorkId = btn.dataset.id;
      render();
    } else if (action === 'set-tab') {
      state.wbTab = btn.dataset.tab;
      syncUrl();
      render();
    } else if (action === 'select-review') {
      state.selectedReviewId = btn.dataset.id;
      state.rejectingId = null;
      render();
    } else if (action === 'select-project') {
      state.selectedProjectId = btn.dataset.id;
      render();
    } else if (action === 'select-inbox') {
      state.selectedInboxId = btn.dataset.id;
      render();
    } else if (action === 'open-cmd') {
      state.cmdOpen = true;
      state.cmdQuery = '';
      render();
    } else if (action === 'close-cmd') {
      state.cmdOpen = false;
      render();
    } else if (action === 'cmd-view') {
      state.cmdOpen = false;
      state.view = btn.dataset.val;
      syncUrl();
      render();
    } else if (action === 'cmd-work') {
      state.cmdOpen = false;
      state.selectedWorkId = btn.dataset.val;
      syncUrl();
      render();
    } else if (action === 'cmd-review') {
      state.cmdOpen = false;
      state.view = 'workbench';
      state.wbTab = 'reviews';
      state.selectedReviewId = btn.dataset.val;
      syncUrl();
      render();
    } else if (action === 'toggle-qa') {
      state.qaOpen = !state.qaOpen;
      render();
    } else if (action === 'set-state') {
      state.uiState = btn.dataset.state;
      state.qaOpen = false;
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
      state.handoffWorkId = null;
      showToast('已复制跨 AI 接力棒');
    } else if (action === 'copy-inline-handoff') {
      const code = document.getElementById('inline-handoff-code')?.textContent || '';
      navigator.clipboard?.writeText(code).catch(() => {});
      showToast('已复制跨 AI 接力棒');
    } else if (action === 'simulate-launch') {
      const p = state.projects.find((item) => item.id === btn.dataset.id);
      if (p) showToast(`已唤起本地真身：${p.localPath}`);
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
        p.published ? `「${p.title}」已上架展厅` : `「${p.title}」已撤回工坊`,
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
      }, 260);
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
      if (state.selectedInboxId === removed.id) {
        state.selectedInboxId = state.inbox[0]?.id || null;
      }
      render();
      showToast(`已移出：${removed.title}`, () => {
        state.inbox.splice(idx, 0, removed);
        state.selectedInboxId = removed.id;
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
        bodyErr.textContent = '请写下至少一句建议或挑刺';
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
        showToast('点评已发布');
      }, 240);
    } else if (formType === 'reject-review') {
      const id = form.dataset.id;
      const input = form.querySelector('input[name="feedback"]');
      const err = form.querySelector(`#reject-err-${id}`);
      const val = input.value.trim();
      if (!val) {
        err.textContent = '请写一句修改方向';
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
        showToast(`已退回 ${r.prNumber}`);
      }
    } else if (formType === 'add-inbox') {
      const source = form.querySelector('#inbox-source').value;
      const titleEl = form.querySelector('#inbox-title');
      const noteEl = form.querySelector('#inbox-note');
      const titleErr = form.querySelector('#inbox-title-err');
      const title = titleEl.value.trim();
      const note = noteEl.value.trim();

      if (!title) {
        titleErr.textContent = '请先粘贴链接或输入灵感';
        titleErr.hidden = false;
        titleEl.focus();
        return;
      }

      state.busyKey = 'add-inbox';
      render();
      setTimeout(() => {
        state.busyKey = null;
        const newItem = {
          id: `inb-${Date.now()}`,
          source,
          title,
          note,
          targetProject: '待归类',
          isVideoTopic: false,
          time: '刚刚',
        };
        state.inbox.unshift(newItem);
        state.selectedInboxId = newItem.id;
        render();
        showToast('已收入统一台子');
      }, 200);
    }
  });

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      state.cmdOpen = !state.cmdOpen;
      state.cmdQuery = '';
      render();
    } else if (e.key === 'Escape') {
      if (state.cmdOpen) {
        state.cmdOpen = false;
        render();
      } else if (state.handoffWorkId) {
        state.handoffWorkId = null;
        render();
      } else if (state.selectedWorkId) {
        state.selectedWorkId = null;
        syncUrl();
        render();
      } else if (state.qaOpen) {
        state.qaOpen = false;
        render();
      }
    }
  });

  render();
}
