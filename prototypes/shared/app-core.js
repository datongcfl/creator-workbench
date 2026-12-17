import {
  CREATOR_PROFILE,
  CATEGORIES,
  INITIAL_PROJECTS,
  HIDDEN_RESIDUE_DIRS,
  INITIAL_REVIEWS,
  INITIAL_INBOX,
  LONG_TEXT_SAMPLE,
} from './data.js';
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
  const params = new URLSearchParams(window.location.search);

  const state = {
    variant, // 'a' | 'b'
    view: params.get('view') === 'workbench' ? 'workbench' : 'showcase',
    cat: params.get('cat') || 'all',
    wbTab: params.get('tab') || 'reviews', // 'reviews' | 'projects' | 'inbox'
    uiState: ['normal', 'loading', 'empty', 'error', 'long'].includes(params.get('state'))
      ? params.get('state')
      : 'normal',
    selectedWorkId: params.get('work') || null,
    handoffWorkId: null,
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
    const otherLink = state.variant === 'a' ? '../b-atelier/' : '../a-editorial/';
    const otherLabel = state.variant === 'a' ? '东京午夜 B' : '北欧银盐 A';

    return `
      <header class="site-header">
        <div class="container header-inner">
          <div class="brand-group min-w-0">
            <a class="brand-wordmark" href="../index.html" title="返回方案对比">
              <span class="brand-dot" aria-hidden="true"></span>
              <span>${escapeHtml(CREATOR_PROFILE.handle)}</span>
            </a>
            <span class="brand-edition">${state.variant === 'a' ? 'Nordic Gallery' : 'Tokyo Midnight'}</span>
          </div>

          <nav class="nav-center" aria-label="双面视图切换">
            <button type="button" class="nav-tab ${state.view === 'showcase' ? 'is-active' : ''}" data-action="set-view" data-view="showcase">
              公开展厅
            </button>
            <button type="button" class="nav-tab ${state.view === 'workbench' ? 'is-active' : ''}" data-action="set-view" data-view="workbench">
              私人工坊
            </button>
          </nav>

          <div class="nav-right">
            <a class="subtle-link" href="${otherLink}">${otherLabel}</a>
            <a class="subtle-link" href="../index.html">对比</a>
          </div>
        </div>
      </header>
    `;
  }

  function renderStatePlaceholder(scopeLabel) {
    if (state.uiState === 'loading') {
      return `
        <section class="state-block" aria-live="polite" aria-busy="true">
          <div class="skel-bar"></div>
          <div class="skel-grid">
            <div class="skel-box"></div>
            <div class="skel-box"></div>
          </div>
          <p class="muted-line">正在同步 ${escapeHtml(scopeLabel)}…</p>
        </section>
      `;
    }
    if (state.uiState === 'empty') {
      return `
        <section class="state-block" aria-live="polite">
          <h2 class="state-title">当前分类还没有公开作品</h2>
          <p class="body-text">该分类下的项目还在工坊打磨，或已暂时撤回。你可以查看全部作品，或去工坊把成熟项目上架。</p>
          <div class="btn-row">
            <button type="button" class="btn-primary" data-action="reset-normal">恢复正常视图</button>
            <button type="button" class="btn-ghost" data-action="set-view" data-view="workbench">前往私人工坊</button>
          </div>
        </section>
      `;
    }
    if (state.uiState === 'error') {
      return `
        <section class="state-block is-error" role="alert">
          <h2 class="state-title">未能连接 GitHub 与腾讯云同步接口</h2>
          <p class="body-text">本地真身目录与已缓存作品索引完好无损。你可以稍后重连，或继续在离线缓存下浏览。</p>
          <div class="btn-row">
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
      <div class="filter-strip" role="tablist" aria-label="作品分类筛选">
        ${CATEGORIES.map((c) => `
          <button type="button" role="tab" aria-selected="${state.cat === c.id}" class="filter-btn ${state.cat === c.id ? 'is-active' : ''}" data-action="set-cat" data-cat="${c.id}">
            ${escapeHtml(c.label)}
          </button>
        `).join('')}
        <span class="filter-count num">${published.length} 件已上架</span>
      </div>
    `;

    const hero = `
      <section class="showcase-hero">
        <p class="kicker">${escapeHtml(CREATOR_PROFILE.publishTarget)} · ${escapeHtml(CREATOR_PROFILE.name)}</p>
        <h1 class="display-title">只把打磨过关的作品端上台面，<br class="desktop-br" />请真程序员挑刺。</h1>
        <p class="hero-sub">
          不堆半成品。这里只留经过实测、代码可跑的创作——音乐可视化、三维诗词星系、零依赖证据树与工程脚本，附带踩坑笔记与 GitHub 直评。
        </p>
      </section>
    `;

    if (state.uiState === 'loading' || state.uiState === 'empty' || state.uiState === 'error') {
      return `<main class="container main-wrap">${hero}${filterBar}${renderStatePlaceholder('公开展厅')}</main>`;
    }

    if (published.length === 0) {
      return `
        <main class="container main-wrap">
          ${hero}
          ${filterBar}
          <section class="state-block">
            <h2 class="state-title">当前分类暂无上架作品</h2>
            <p class="body-text">该分类下的项目仍在工坊打磨中。</p>
            <div class="btn-row">
              <button type="button" class="btn-primary" data-action="set-cat" data-cat="all">查看全部</button>
            </div>
          </section>
        </main>
      `;
    }

    const displayItems = published.map(getProjectDisplay);

    if (state.variant === 'a') {
      // 方案 A：北欧银盐画廊 — 纯净非对称编辑部编排（无盒套盒）
      return `
        <main class="container main-wrap">
          ${hero}
          ${filterBar}
          <section class="gallery-stream" aria-label="公开作品目录">
            ${displayItems.map((p) => `
              <article class="gallery-entry">
                <div class="entry-copy min-w-0">
                  <div class="entry-meta">
                    <span class="entry-index num">${escapeHtml(p.indexLabel)}</span>
                    <span>${escapeHtml(p.categoryLabel)}</span>
                    <span aria-hidden="true">·</span>
                    <span>${escapeHtml(p.updatedAt)}</span>
                  </div>
                  <h2 class="entry-title">${escapeHtml(p.title)}</h2>
                  <p class="entry-desc">${escapeHtml(p.subtitle)}</p>
                  <p class="entry-stack">${p.techStack.map(escapeHtml).join(' · ')}</p>
                  <div class="btn-row">
                    <button type="button" class="btn-primary" data-action="open-work" data-id="${p.id}">
                      思路与点评（<span class="num">${p.comments.length}</span>）
                    </button>
                    <a class="text-action" href="${escapeHtml(p.repoUrl)}" target="_blank" rel="noreferrer">GitHub 源码 ↗</a>
                  </div>
                </div>
                <div class="entry-visual">
                  ${renderArtMedia(p)}
                </div>
              </article>
            `).join('')}
          </section>
        </main>
      `;
    }

    // 方案 B：东京午夜实验室 — 旗舰作品舞台聚焦 + 精密双列展板
    const [lead, ...rest] = displayItems;
    return `
      <main class="container main-wrap">
        ${hero}
        ${filterBar}
        <section class="midnight-stage" aria-label="旗舰展品与作品展板">
          <article class="lead-feature">
            <div class="lead-visual">
              ${renderArtMedia(lead)}
            </div>
            <div class="lead-copy min-w-0">
              <div class="entry-meta">
                <span class="entry-index num">${escapeHtml(lead.indexLabel)}</span>
                <span>${escapeHtml(lead.categoryLabel)}</span>
                <span aria-hidden="true">·</span>
                <span>${escapeHtml(lead.stageLabel)}</span>
              </div>
              <h2 class="lead-title">${escapeHtml(lead.title)}</h2>
              <p class="entry-desc">${escapeHtml(lead.subtitle)}</p>
              <p class="entry-stack">${lead.techStack.map(escapeHtml).join(' · ')}</p>
              <div class="btn-row">
                <button type="button" class="btn-primary" data-action="open-work" data-id="${lead.id}">
                  试玩笔记与点评（<span class="num">${lead.comments.length}</span>）
                </button>
                <a class="text-action" href="${escapeHtml(lead.repoUrl)}" target="_blank" rel="noreferrer">查看源码 ↗</a>
              </div>
            </div>
          </article>

          ${rest.length > 0 ? `
            <div class="exhibit-grid">
              ${rest.map((p) => `
                <article class="exhibit-item min-w-0">
                  ${renderArtMedia(p)}
                  <div class="exhibit-body min-w-0">
                    <div class="entry-meta">
                      <span class="entry-index num">${escapeHtml(p.indexLabel)}</span>
                      <span>${escapeHtml(p.categoryLabel)}</span>
                    </div>
                    <h3 class="exhibit-title">${escapeHtml(p.title)}</h3>
                    <p class="entry-desc clamp-2">${escapeHtml(p.subtitle)}</p>
                    <div class="exhibit-foot">
                      <button type="button" class="text-action-btn" data-action="open-work" data-id="${p.id}">
                        笔记与点评（<span class="num">${p.comments.length}</span>）
                      </button>
                      <a class="text-action" href="${escapeHtml(p.repoUrl)}" target="_blank" rel="noreferrer">源码 ↗</a>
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
      <section class="wb-pane" aria-label="24小时云上 Agent 审片台">
        <div class="pane-head">
          <div>
            <h2 class="pane-title">24h 云上 Agent 审片台</h2>
            <p class="pane-sub">云端助理负责修缺陷、压体积与夜间巡检，你只管拍板或打回。</p>
          </div>
          <span class="pane-metric num">${pendingCount} 条待拍板</span>
        </div>

        <div class="ledger-list">
          ${state.reviews.map((r) => {
            const isRejecting = state.rejectingId === r.id;
            const statusText = r.status === 'approved' ? '已合并' : r.status === 'rejected' ? '已退回' : '待审';
            const statusCls = r.status === 'approved' ? 'is-ok' : r.status === 'rejected' ? 'is-warn' : 'is-pending';
            return `
              <article class="ledger-row min-w-0">
                <div class="ledger-top">
                  <div class="ledger-meta">
                    <span class="mono-id">${escapeHtml(r.repo)} · ${escapeHtml(r.prNumber)}</span>
                    <span>${escapeHtml(r.agentName)}</span>
                    <span aria-hidden="true">·</span>
                    <span>${escapeHtml(r.time)}</span>
                  </div>
                  <span class="state-dot ${statusCls}">${statusText}</span>
                </div>
                <h3 class="ledger-title">${escapeHtml(r.title)}</h3>
                <p class="body-text">${escapeHtml(r.summary)}</p>
                <p class="mono-path">${escapeHtml(r.diffStats)}</p>

                ${r.status === 'rejected' && r.feedback ? `
                  <p class="reject-echo">退回意见：${escapeHtml(r.feedback)}</p>
                ` : ''}

                ${r.status === 'pending' ? `
                  <div class="btn-row">
                    <button type="button" class="btn-row-approve" ${state.busyKey === `approve-${r.id}` ? 'disabled' : ''} data-action="approve-review" data-id="${r.id}">
                      ${state.busyKey === `approve-${r.id}` ? '处理中…' : '批准合并'}
                    </button>
                    <button type="button" class="text-action-btn" data-action="toggle-reject" data-id="${r.id}">
                      ${isRejecting ? '取消' : '退回重改'}
                    </button>
                  </div>
                ` : ''}

                ${isRejecting ? `
                  <form class="inline-form" data-form="reject-review" data-id="${r.id}" novalidate>
                    <label class="field-label" for="reject-input-${r.id}">给云端 Agent 的修改意见</label>
                    <div class="inline-row">
                      <input id="reject-input-${r.id}" name="feedback" type="text" class="text-input" placeholder="例如：把手机端间距再收紧一点，不要改现有配色" />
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
      <section class="wb-pane" aria-label="唯一真身项目">
        <div class="pane-head">
          <div>
            <h2 class="pane-title">唯一“真身”项目</h2>
            <p class="pane-sub">每个想法只认一个主仓库与一个本地目录；隔几个月回来升级，永远对着真身接着长。</p>
          </div>
          <button type="button" class="text-action-btn" data-action="toggle-hidden-dirs">
            ${state.showHiddenDirs ? '收起历史残留' : `隐藏了 ${HIDDEN_RESIDUE_DIRS.length} 个测试残留`}
          </button>
        </div>

        ${state.showHiddenDirs ? `
          <div class="residue-drawer">
            <p class="residue-caption">以下历史试验目录已折叠出主视线（未删除硬盘文件）：</p>
            <ul class="residue-ul">
              ${HIDDEN_RESIDUE_DIRS.map((d) => `<li><code>${escapeHtml(d.name)}</code><span>${escapeHtml(d.reason)}</span></li>`).join('')}
            </ul>
          </div>
        ` : ''}

        <div class="ledger-list">
          ${items.map((p) => `
            <article class="ledger-row min-w-0">
              <div class="ledger-top">
                <div class="ledger-meta">
                  <span class="mono-id">${escapeHtml(p.indexLabel)} · ${escapeHtml(p.stageLabel)}</span>
                  <span>${escapeHtml(p.updatedAt)}</span>
                </div>
                <div class="switch-wrap">
                  <span class="switch-label">${p.published ? '已上架展厅' : '仅在工坊'}</span>
                  <button type="button" role="switch" aria-checked="${p.published}" aria-label="切换${escapeHtml(p.title)}上架状态" class="switch-btn ${p.published ? 'is-on' : ''}" data-action="toggle-publish" data-id="${p.id}">
                    <span class="switch-thumb"></span>
                  </button>
                </div>
              </div>
              <h3 class="ledger-title">${escapeHtml(p.title)}</h3>
              <p class="body-text">${escapeHtml(p.handoffSummary)}</p>
              <p class="mono-path">${escapeHtml(p.localPath)}</p>
              <div class="btn-row">
                <button type="button" class="btn-ghost" data-action="open-handoff" data-id="${p.id}">复制跨 AI 接力棒</button>
                <button type="button" class="text-action-btn" data-action="simulate-launch" data-id="${p.id}">本机一键开工</button>
                <button type="button" class="text-action-btn" data-action="open-work" data-id="${p.id}">预览详情</button>
              </div>
            </article>
          `).join('')}
        </div>
      </section>
    `;
  }

  function renderWorkbenchInbox() {
    return `
      <section class="wb-pane" aria-label="多 AI 统一收件台">
        <div class="pane-head">
          <div>
            <h2 class="pane-title">多 AI 统一收件台</h2>
            <p class="pane-sub">Google AI、ChatGPT、Muse、豆包或 GitHub 看到的碎片，统一先丢进来。<span class="nowrap-hint">（按 <kbd>/</kbd> 聚焦）</span></p>
          </div>
        </div>

        <form class="capture-form" data-form="add-inbox" novalidate>
          <div class="capture-fields">
            <div class="field-group">
              <label class="field-label" for="inbox-source">来源</label>
              <select id="inbox-source" name="source" class="select-input">
                <option value="Google AI">Google AI</option>
                <option value="ChatGPT">ChatGPT</option>
                <option value="Muse">Muse</option>
                <option value="GitHub">GitHub</option>
                <option value="豆包">豆包</option>
              </select>
            </div>
            <div class="field-group flex-1">
              <label class="field-label" for="inbox-title">链接或一句话灵感</label>
              <input id="inbox-title" name="title" type="text" class="text-input" placeholder="贴 GitHub 仓库链接，或记一句新想法" />
              <p class="field-error" id="inbox-title-err" hidden></p>
            </div>
          </div>
          <div class="field-group">
            <label class="field-label" for="inbox-note">备注（可选）</label>
            <input id="inbox-note" name="note" type="text" class="text-input" placeholder="打算拿来当什么零件，或标为「AI陈」选题" />
          </div>
          <div class="btn-row">
            <button type="submit" class="btn-ghost" ${state.busyKey === 'add-inbox' ? 'disabled' : ''}>
              ${state.busyKey === 'add-inbox' ? '处理中…' : '收进台子'}
            </button>
          </div>
        </form>

        <div class="ledger-list">
          ${state.inbox.map((item) => `
            <article class="ledger-row min-w-0">
              <div class="ledger-top">
                <div class="ledger-meta">
                  <span class="mono-id">${escapeHtml(item.source)}</span>
                  <span>${escapeHtml(item.time)}</span>
                  <span aria-hidden="true">·</span>
                  <span>归属 ${escapeHtml(item.targetProject)}</span>
                </div>
                ${item.isVideoTopic ? '<span class="state-dot is-warn">AI陈选题</span>' : ''}
              </div>
              <h3 class="ledger-title">${escapeHtml(item.title)}</h3>
              ${item.note ? `<p class="body-text">${escapeHtml(item.note)}</p>` : ''}
              <div class="btn-row">
                <button type="button" class="text-action-btn" data-action="toggle-topic" data-id="${item.id}">
                  ${item.isVideoTopic ? '取消选题标记' : '标为「AI陈」选题'}
                </button>
                <button type="button" class="text-action-btn" data-action="delete-inbox" data-id="${item.id}">移出</button>
              </div>
            </article>
          `).join('')}
        </div>
      </section>
    `;
  }

  function renderWorkbenchView() {
    const pendingReviews = state.reviews.filter((r) => r.status === 'pending').length;
    const publishedCount = state.projects.filter((p) => p.published).length;

    // 紧贴 gemini-frontend-design：后台工坊直入内容，禁止大横幅，改为紧凑一行状态条
    const statusStrip = `
      <div class="wb-strip">
        <div class="wb-strip-left min-w-0">
          <h1 class="wb-title">私人工坊</h1>
          <span class="wb-env">${escapeHtml(CREATOR_PROFILE.vpsSpec)}</span>
        </div>
        <div class="wb-telemetry num">
          <span>待审 <strong>${pendingReviews}</strong></span>
          <span aria-hidden="true">·</span>
          <span>已上架 <strong>${publishedCount}</strong></span>
          <span aria-hidden="true">·</span>
          <span>收件台 <strong>${state.inbox.length}</strong></span>
        </div>
      </div>
    `;

    if (state.uiState === 'loading' || state.uiState === 'empty' || state.uiState === 'error') {
      return `<main class="container main-wrap wb-wrap">${statusStrip}${renderStatePlaceholder('私人工坊')}</main>`;
    }

    if (state.variant === 'a') {
      // 方案 A：北欧编辑部工坊 — 左右非对称 7:5 账本布局，用发丝线与留白分隔
      return `
        <main class="container main-wrap wb-wrap">
          ${statusStrip}
          <div class="nordic-wb-grid">
            <div class="wb-col-main min-w-0">
              ${renderWorkbenchReviews()}
              ${renderWorkbenchProjects()}
            </div>
            <aside class="wb-col-side min-w-0">
              ${renderWorkbenchInbox()}
            </aside>
          </div>
        </main>
      `;
    }

    // 方案 B：东京午夜实验室 — 左侧极简聚焦导轨 + 右侧单焦点舞台
    const tabs = [
      { id: 'reviews', label: '24h 审片台', count: pendingReviews },
      { id: 'projects', label: '真身项目', count: state.projects.length },
      { id: 'inbox', label: '多 AI 收件台', count: state.inbox.length },
    ];

    let stage = '';
    if (state.wbTab === 'projects') stage = renderWorkbenchProjects();
    else if (state.wbTab === 'inbox') stage = renderWorkbenchInbox();
    else stage = renderWorkbenchReviews();

    return `
      <main class="container main-wrap wb-wrap">
        ${statusStrip}
        <div class="midnight-wb-shell">
          <aside class="midnight-rail" aria-label="工坊板块切换">
            <div class="rail-nav">
              ${tabs.map((t) => `
                <button type="button" class="rail-item ${state.wbTab === t.id ? 'is-active' : ''}" data-action="set-tab" data-tab="${t.id}">
                  <span>${t.label}</span>
                  <span class="rail-num num">${t.count}</span>
                </button>
              `).join('')}
            </div>
            <div class="rail-meta">
              <p class="rail-meta-line"><span>24h Agent</span><span>在线监听</span></p>
              <p class="rail-meta-line"><span>已隐藏残留</span><span class="num">${HIDDEN_RESIDUE_DIRS.length} 个</span></p>
              <p class="rail-meta-line"><span>快捷键</span><span><kbd>/</kbd> 收件 · <kbd>Esc</kbd> 返回</span></p>
            </div>
          </aside>
          <div class="midnight-wb-stage min-w-0">
            ${stage}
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
            <span class="mono-id">${escapeHtml(p.indexLabel)} · ${escapeHtml(p.categoryLabel)} · ${escapeHtml(p.stageLabel)}</span>
            <button type="button" class="btn-ghost" data-action="close-overlays">关闭 (Esc)</button>
          </div>

          <div class="drawer-scroll">
            <h2 id="drawer-title" class="drawer-title">${escapeHtml(p.title)}</h2>
            <p class="body-text">${escapeHtml(p.subtitle)}</p>

            ${renderArtMedia(p, 'drawer-media')}

            <div class="drawer-section">
              <h3>为什么做这个</h3>
              <p class="body-text">${escapeHtml(p.motivation)}</p>
            </div>

            <div class="drawer-section">
              <h3>真实踩坑与取舍</h3>
              <p class="body-text">${escapeHtml(p.pitfall)}</p>
            </div>

            <div class="drawer-section">
              <h3>源码与接力</h3>
              <p class="entry-stack">${p.techStack.map(escapeHtml).join(' · ')}</p>
              <div class="btn-row">
                <a class="btn-primary" href="${escapeHtml(p.repoUrl)}" target="_blank" rel="noreferrer">打开 GitHub 仓库 ↗</a>
                <button type="button" class="btn-ghost" data-action="open-handoff" data-id="${p.id}">复制跨 AI 接力棒</button>
              </div>
            </div>

            <div class="drawer-section">
              <h3>程序员双模直评（GitHub / 免代理兜底）</h3>
              <div class="comment-list">
                ${p.comments.length === 0 ? '<p class="muted-line">暂无评价，欢迎留下第一条技术挑刺。</p>' : p.comments.map((c) => `
                  <div class="comment-row">
                    <div class="comment-meta">
                      <strong>@${escapeHtml(c.author)}</strong>
                      <span>${escapeHtml(c.source)}</span>
                      <span aria-hidden="true">·</span>
                      <span>${escapeHtml(c.time)}</span>
                    </div>
                    <p class="body-text">${escapeHtml(c.body)}</p>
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
      `- 当前进度：${p.handoffSummary}`,
      `- 下一步只做：\n${p.nextTodos.map((t, i) => `  ${i + 1}. ${t}`).join('\n')}`,
      `- 纪律：禁止另起新文件夹，基于上述真身增量迭代。`,
    ].join('\n');

    return `
      <div class="overlay-backdrop" data-action="close-handoff">
        <div class="handoff-modal" role="dialog" aria-modal="true" aria-labelledby="handoff-title" onclick="event.stopPropagation()">
          <div class="drawer-head">
            <span class="mono-id">CROSS-AI HANDOFF</span>
            <button type="button" class="btn-ghost" data-action="close-handoff">关闭 (Esc)</button>
          </div>
          <h2 id="handoff-title" class="drawer-title">一键打包现场，换哪家 AI 都能接着干</h2>
          <pre class="handoff-pre" id="handoff-code">${escapeHtml(packet)}</pre>
          <div class="btn-row">
            <button type="button" class="btn-primary" data-action="copy-handoff">复制全文</button>
            <button type="button" class="btn-ghost" data-action="close-handoff">完成</button>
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
          <span class="colophon">${escapeHtml(CREATOR_PROFILE.handle)} · ${escapeHtml(CREATOR_PROFILE.publishTarget)}</span>
          <div class="qa-anchor">
            ${state.qaOpen ? `
              <div class="qa-popover" role="group" aria-label="五态切换">
                ${states.map((s) => `
                  <button type="button" class="qa-opt ${state.uiState === s.id ? 'is-active' : ''}" data-action="set-state" data-state="${s.id}">
                    ${s.label}
                  </button>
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
    const hasOverlay = Boolean(state.selectedWorkId || state.handoffWorkId);
    document.body.classList.toggle('is-modal-open', hasOverlay);

    root.innerHTML = `
      ${renderHeader()}
      ${state.view === 'showcase' ? renderShowcaseView() : renderWorkbenchView()}
      ${renderFooter()}
      ${renderWorkDetailDrawer()}
      ${renderHandoffModal()}
      ${renderToast()}
    `;

    mountArtCanvases();
  }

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
    } else if (action === 'set-tab') {
      state.wbTab = btn.dataset.tab;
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
      }, 280);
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
      showToast(`已移出：${removed.title}`, () => {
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
      }, 260);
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
        state.inbox.unshift({
          id: `inb-${Date.now()}`,
          source,
          title,
          note,
          targetProject: '待归类',
          isVideoTopic: false,
          time: '刚刚',
        });
        render();
        showToast('已收入统一台子');
      }, 220);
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
      } else if (state.qaOpen) {
        state.qaOpen = false;
        render();
      }
    } else if (e.key === '/' && !e.target.matches('input, textarea, select')) {
      const inboxInput = document.getElementById('inbox-title');
      if (inboxInput) {
        e.preventDefault();
        inboxInput.focus();
      }
    }
  });

  render();
}
