// 共享真实原型数据：基于 datongcfl GitHub 仓库与本地真身目录
// 严禁编造虚假商业指标；所有 SVG 预览为克制几何构图，无紫蓝渐变与霓虹光斑

export const CREATOR_PROFILE = {
  handle: 'datongcfl',
  name: '李宏岩 · AI 独立创造者',
  tagline: '用 AI 造工具、写可视化、做音乐与视频，再把真正打磨过关的作品端上台面请真程序员挑刺。',
  publishTarget: 'datongcfl.github.io',
  vpsSpec: '腾讯云 4核 8G 40G（私人工坊）',
  stackNote: 'Google AI · ChatGPT · Muse · 国内 Agent 协同',
};

export const CATEGORIES = [
  { id: 'all', label: '全部作品' },
  { id: 'visual', label: '创意可视化' },
  { id: 'media', label: '视频与音乐' },
  { id: 'tool', label: '工程工具' },
];

// 克制几何 SVG 预览生成器（支持亮/暗模式自适配边框与细腻线条）
function makeSvgPreview(variant) {
  const svgs = {
    poetry: `<svg viewBox="0 0 640 400" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="诗云三维星系几何示意">
      <rect width="640" height="400" fill="var(--preview-bg)"/>
      <g stroke="var(--preview-line)" fill="none" stroke-width="1">
        <ellipse cx="320" cy="200" rx="220" ry="72" transform="rotate(-14 320 200)"/>
        <ellipse cx="320" cy="200" rx="154" ry="50" transform="rotate(-14 320 200)"/>
        <ellipse cx="320" cy="200" rx="88" ry="28" transform="rotate(-14 320 200)"/>
        <line x1="80" y1="200" x2="560" y2="200" stroke-dasharray="3 5"/>
      </g>
      <g fill="var(--preview-ink)">
        <circle cx="320" cy="200" r="6" fill="var(--preview-accent)"/>
        <circle cx="210" cy="182" r="3.5"/><circle cx="436" cy="176" r="4"/>
        <circle cx="152" cy="236" r="3"/><circle cx="496" cy="218" r="3.5"/>
        <circle cx="278" cy="146" r="2.5"/><circle cx="372" cy="252" r="3"/>
        <circle cx="242" cy="244" r="2.5"/><circle cx="394" cy="148" r="2.5"/>
      </g>
      <text x="32" y="44" fill="var(--preview-muted)" font-family="var(--font-mono)" font-size="12">124 POEMS · 11 DYNASTIES · THREE.JS</text>
    </svg>`,
    garden: `<svg viewBox="0 0 640 400" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="双雷达生命树演进示意">
      <rect width="640" height="400" fill="var(--preview-bg)"/>
      <g stroke="var(--preview-line)" fill="none" stroke-width="1.2">
        <line x1="64" y1="278" x2="576" y2="278"/>
        <circle cx="192" cy="328" r="38" stroke-dasharray="3 4"/>
        <circle cx="448" cy="328" r="38" stroke-dasharray="3 4"/>
        <path d="M192 328 Q260 296 320 278"/>
        <path d="M448 328 Q380 296 320 278"/>
      </g>
      <g stroke="var(--preview-ink)" fill="none" stroke-width="2" stroke-linecap="round">
        <path d="M320 278 L320 154"/>
        <path d="M320 214 Q264 176 218 134"/>
        <path d="M320 192 Q378 156 424 118"/>
        <path d="M320 236 Q372 232 418 256" stroke="var(--preview-muted)" stroke-dasharray="4 4"/>
      </g>
      <g>
        <circle cx="320" cy="144" r="7" fill="var(--preview-accent)"/>
        <circle cx="218" cy="134" r="5" fill="var(--preview-ink)"/>
        <circle cx="424" cy="118" r="6" fill="var(--preview-accent)"/>
        <circle cx="418" cy="256" r="4" fill="var(--preview-muted)"/>
      </g>
      <text x="32" y="44" fill="var(--preview-muted)" font-family="var(--font-mono)" font-size="12">ZERO-DEP CANVAS · DUAL RADAR · EVIDENCE TREE</text>
    </svg>`,
    piano: `<svg viewBox="0 0 640 400" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="绢本钢琴星尘频谱示意">
      <rect width="640" height="400" fill="var(--preview-bg)"/>
      <g stroke="var(--preview-line)" fill="none" stroke-width="1">
        <path d="M48 148 C180 96, 290 214, 430 132 C500 92, 556 124, 592 108"/>
        <path d="M48 168 C192 118, 304 232, 444 150 C512 112, 560 142, 592 128" stroke="var(--preview-accent)"/>
      </g>
      <g fill="none" stroke="var(--preview-line)" stroke-width="1">
        <rect x="72" y="254" width="496" height="92" rx="4"/>
        <line x1="134" y1="254" x2="134" y2="346"/><line x1="196" y1="254" x2="196" y2="346"/>
        <line x1="258" y1="254" x2="258" y2="346"/><line x1="320" y1="254" x2="320" y2="346"/>
        <line x1="382" y1="254" x2="382" y2="346"/><line x1="444" y1="254" y2="346"/>
        <line x1="506" y1="254" x2="506" y2="346"/>
      </g>
      <rect x="258" y="254" width="62" height="92" fill="var(--preview-accent)" opacity="0.22"/>
      <rect x="178" y="254" width="32" height="54" fill="var(--preview-ink)"/>
      <rect x="242" y="254" width="32" height="54" fill="var(--preview-ink)"/>
      <rect x="366" y="254" width="32" height="54" fill="var(--preview-ink)"/>
      <rect x="428" y="254" width="32" height="54" fill="var(--preview-ink)"/>
      <text x="32" y="44" fill="var(--preview-muted)" font-family="var(--font-mono)" font-size="12">9:16 60FPS · LIBROSA CQT · RUSSELL VA</text>
    </svg>`,
    lotus: `<svg viewBox="0 0 640 400" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="程序化莲花几何示意">
      <rect width="640" height="400" fill="var(--preview-bg)"/>
      <g transform="translate(320 212)" fill="none" stroke="var(--preview-ink)" stroke-width="1.2">
        <path d="M0 -98 C34 -52, 34 12, 0 56 C-34 12, -34 -52, 0 -98 Z"/>
        <path d="M0 -98 C34 -52, 34 12, 0 56 C-34 12, -34 -52, 0 -98 Z" transform="rotate(36)" stroke="var(--preview-line)"/>
        <path d="M0 -98 C34 -52, 34 12, 0 56 C-34 12, -34 -52, 0 -98 Z" transform="rotate(-36)" stroke="var(--preview-line)"/>
        <path d="M0 -98 C34 -52, 34 12, 0 56 C-34 12, -34 -52, 0 -98 Z" transform="rotate(72)" stroke="var(--preview-muted)"/>
        <path d="M0 -98 C34 -52, 34 12, 0 56 C-34 12, -34 -52, 0 -98 Z" transform="rotate(-72)" stroke="var(--preview-muted)"/>
        <circle cx="0" cy="-24" r="6" fill="var(--preview-accent)" stroke="none"/>
      </g>
      <text x="32" y="44" fill="var(--preview-muted)" font-family="var(--font-mono)" font-size="12">WEBGL2 SHADER · 24S SEAMLESS LOOP</text>
    </svg>`,
    radar: `<svg viewBox="0 0 640 400" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="最小行业雷达矩阵示意">
      <rect width="640" height="400" fill="var(--preview-bg)"/>
      <g stroke="var(--preview-line)" fill="none" stroke-width="1">
        <rect x="88" y="96" width="464" height="232"/>
        <line x1="88" y1="154" x2="552" y2="154"/>
        <line x1="88" y1="212" x2="552" y2="212"/>
        <line x1="88" y1="270" x2="552" y2="270"/>
        <line x1="242" y1="96" x2="242" y2="328"/>
        <line x1="396" y1="96" x2="396" y2="328"/>
      </g>
      <g fill="var(--preview-ink)">
        <rect x="116" y="118" width="96" height="14" rx="2"/>
        <rect x="270" y="118" width="96" height="14" rx="2" fill="var(--preview-accent)"/>
        <rect x="116" y="176" width="96" height="14" rx="2"/>
        <rect x="424" y="234" width="96" height="14" rx="2" fill="var(--preview-accent)"/>
        <rect x="270" y="292" width="96" height="14" rx="2"/>
      </g>
      <text x="32" y="44" fill="var(--preview-muted)" font-family="var(--font-mono)" font-size="12">ZERO-DEP PYTHON CLI · SOURCE LEDGER</text>
    </svg>`,
    zhijian: `<svg viewBox="0 0 640 400" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="智检代码审计示意">
      <rect width="640" height="400" fill="var(--preview-bg)"/>
      <g stroke="var(--preview-line)" fill="none" stroke-width="1">
        <rect x="76" y="92" width="488" height="240" rx="6"/>
        <line x1="76" y1="138" x2="564" y2="138"/>
      </g>
      <g font-family="var(--font-mono)" font-size="13" fill="var(--preview-muted)">
        <text x="100" y="120">ZHIJIAN AUDIT · SLOP &amp; COMPLEXITY GATE</text>
        <text x="100" y="176" fill="var(--preview-ink)">[PASS] tokens.css 引用覆盖率 100%</text>
        <text x="100" y="212" fill="var(--preview-ink)">[PASS] 单文件行数 &lt; 800 行上限</text>
        <text x="100" y="248" fill="var(--preview-accent)">[WARN] 检测到 2 处重复样式块待抽离</text>
        <text x="100" y="284" fill="var(--preview-ink)">[PASS] 零死链 / 零孤立临时文件</text>
      </g>
      <text x="32" y="44" fill="var(--preview-muted)" font-family="var(--font-mono)" font-size="12">AI-SLOP DETECTOR · PYTHON CLI</text>
    </svg>`,
  };
  return svgs[variant] || svgs.radar;
}

export const INITIAL_PROJECTS = [
  {
    id: 'poetry-cloud',
    indexLabel: '01',
    title: '诗云 · Poetry Cloud',
    subtitle: '把 124 首中国古诗词放进三维朝代星系的交互式可视化',
    category: 'visual',
    categoryLabel: '创意可视化',
    stage: '1.0',
    stageLabel: '1.0 敢见人',
    published: true,
    updatedAt: '2026-12-08',
    techStack: ['React 18', 'TypeScript', 'Three.js', 'zustand'],
    repoUrl: 'https://github.com/datongcfl/poetry-cloud',
    localPath: 'D:\\creator-workbench\\projects\\poetry-cloud',
    previewSvg: makeSvgPreview('poetry'),
    motivation: '把刘慈欣《诗云》的意象做成可交互网页：每位诗人是一颗星，11 个朝代按同心壳层排布，点星点或搜诗句镜头会直接飞过去。',
    pitfall: '一开始粒子贴图和字体加载在低配核显上掉帧，后来精简成 124 首精选与实例化渲染，同时去掉了多余光晕，画面反而更干净。',
    handoffSummary: '已完成 124 首诗词空间坐标、朝代筛选与镜头飞行；下一步可补手机端双指缩放阻尼调优与线上静态预览链接。',
    nextTodos: [
      '补一个线上 GitHub Pages 一键试玩链接',
      '针对 375px 手机屏微调诗句浮层最大高度',
      '请前端与图形学程序员评价粒子选点精度',
    ],
    comments: [
      {
        id: 'c1',
        author: 'lin-webgl',
        source: 'GitHub',
        time: '2026-12-10',
        body: '同心朝代壳层的空间隐喻很直观，比单纯做词云高级很多。建议把射线拾取的容差稍微放大一点，触控屏点星点会更跟手。',
      },
      {
        id: 'c2',
        author: 'chen-fe',
        source: '本地留言',
        time: '2026-12-12',
        body: '画面克制，没有堆满炫光，建议在 README 补一张动图，外人点进来 3 秒就能看懂。',
      },
    ],
  },
  {
    id: 'opportunity-garden',
    indexLabel: '02',
    title: '双雷达生命树剧场 · Opportunity Garden',
    subtitle: '零依赖 Canvas 将商机嗅探与证据审计演进成可回溯的植物剧场',
    category: 'visual',
    categoryLabel: '创意可视化',
    stage: '1.0',
    stageLabel: '1.0 敢见人',
    published: true,
    updatedAt: '2026-12-08',
    techStack: ['Zero-Dep Canvas', 'Node.js 18+', 'JSON Snapshot'],
    repoUrl: 'https://github.com/datongcfl/opportunity-garden',
    localPath: 'D:\\creator-workbench\\projects\\opportunity-garden',
    previewSvg: makeSvgPreview('garden'),
    motivation: '干巴巴的商业分析表格没人爱看，于是让它和 radar 证据引擎联动：有真凭实据的枝干开花挂果，触发合规红线的枝干直接断供枯萎。',
    pitfall: '刻意坚持零第三方依赖、零 CDN，哪怕没有 npm install 也能直接跑起来；最花时间的是 0% 到 100% 时间轴连续回溯时的状态插值。',
    handoffSummary: '已内置两套真实行业实证快照，支持纯净演示模式与 JSON 载入；待收集真实开发者对三层解耦架构的反馈。',
    nextTodos: [
      '把 JSON 校验出错时的提示改得更友好',
      '录一段 30 秒交互演示放进个人主页详页',
    ],
    comments: [
      {
        id: 'c3',
        author: 'zhou-arch',
        source: 'GitHub',
        time: '2026-12-11',
        body: '三层解耦（证据内核 / 推演 / 展示剧场）边界很清楚，零依赖 Canvas 也能跑出这种流畅度很少见。',
      },
    ],
  },
  {
    id: 'piano-silk-template',
    indexLabel: '03',
    title: '绢本钢琴星尘 · Piano Silk',
    subtitle: '纯 CPU 本地扒谱 + Russell VA 音乐情绪驱动的 9:16 钢琴可视化成片',
    category: 'media',
    categoryLabel: '视频与音乐',
    stage: '1.0',
    stageLabel: '1.0 敢见人',
    published: true,
    updatedAt: '2026-12-08',
    techStack: ['Python 3.10', 'librosa CQT', 'Curl Noise', '60fps'],
    repoUrl: 'https://github.com/datongcfl/piano-silk-template',
    localPath: 'D:\\video\\piano-silk-previews',
    previewSvg: makeSvgPreview('piano'),
    motivation: '不用显卡、不靠玄学参数，丢进任意纯钢琴音频，让程序自己听出调性与情绪唤醒度，自动控制粒子流速、冷暖色调与宋画人物姿态切换。',
    pitfall: '早期人物外围背景像素有轻微闪烁，排查后把静态背景层像素锁定，只重绘琴键辉光与星尘丝带，渲染速度和画质同时稳住。',
    handoffSummary: 'v1.2.0 已开源代码与原画素材，支持 3 条命令纯 CPU 出片；后续可接入 AI 音乐生成后的自动母带响度均衡。',
    nextTodos: [
      '在展厅详情补上成片 MP4 片段预览',
      '整理 3 首不同调性钢琴曲的实测对比样本',
    ],
    comments: [
      {
        id: 'c4',
        author: 'audio-hacker',
        source: 'GitHub',
        time: '2026-12-09',
        body: '把 Russell 二维情感模型用到粒子阻尼和冷暖弧线上很有意思，不只是简单做个音频频谱跳动。',
      },
    ],
  },
  {
    id: 'lotus-wallpaper',
    indexLabel: '04',
    title: '程序化莲花壁纸 · Procedural Lotus',
    subtitle: '纯 WebGL2 着色器构建的 24 秒无缝开合桌面动态壁纸',
    category: 'visual',
    categoryLabel: '创意可视化',
    stage: '1.0',
    stageLabel: '1.0 敢见人',
    published: true,
    updatedAt: '2026-12-08',
    techStack: ['WebGL2', 'GLSL Shader', 'Zero-Dep HTML'],
    repoUrl: 'https://github.com/datongcfl/lotus-wallpaper',
    localPath: 'D:\\creator-workbench\\projects\\lotus-wallpaper',
    previewSvg: makeSvgPreview('lotus'),
    motivation: '想做一个不用加载大视频、不占内存的桌面动态壁纸，花瓣几何和半透明材质全靠代码实时算出来，24 秒无缝循环。',
    pitfall: '后处理发光Pass 在高分屏上容易糊成一团，调低了阈值并限制了叠层数量，保留花瓣边缘锐度。',
    handoffSummary: '单目录即可用 python http.server 预览或打进 Wallpaper Engine；缺一个可调节花瓣数量和昼夜色调的隐藏调参面板。',
    nextTodos: [
      '加一个按 H 键呼出的极简调参角标',
      '补充手机竖屏适配视口裁剪',
    ],
    comments: [],
  },
  {
    id: 'radar',
    indexLabel: '05',
    title: '最小行业雷达 · Radar',
    subtitle: '算清“每个模块到底有没有真证据”的零依赖 Python CLI 审计引擎',
    category: 'tool',
    categoryLabel: '工程工具',
    stage: '1.0',
    stageLabel: '1.0 敢见人',
    published: true,
    updatedAt: '2026-12-08',
    techStack: ['Python CLI', 'Zero-Dep', 'Coverage Matrix'],
    repoUrl: 'https://github.com/datongcfl/radar',
    localPath: 'D:\\creator-workbench\\projects\\radar',
    previewSvg: makeSvgPreview('radar'),
    motivation: 'AI 做行业调研最喜欢一本正经胡说八道。Radar 用来源账本和覆盖度矩阵硬卡死：没有原文引文核验的模块，一律算未覆盖。',
    pitfall: '为了让任何电脑和云沙箱都能秒跑，删掉了所有外部包依赖，全用 Python 标准库重写解析与覆盖矩阵计算。',
    handoffSummary: '核心 CLI 稳定，正作为 opportunity-garden 的上游证据内核运行；待补充更多行业模板 pack。',
    nextTodos: [
      '把硬件电子产品选型与 BOM 核验做成一个标准 pack',
    ],
    comments: [
      {
        id: 'c5',
        author: 'py-minimalist',
        source: 'GitHub',
        time: '2026-12-12',
        body: '零依赖 CLI 的取舍非常明智，拿来当 Agent 的子工具调用几乎不会出环境报错。',
      },
    ],
  },
  {
    id: 'zhijian',
    indexLabel: '06',
    title: '智检 · Zhijian（AI 代码体检门禁）',
    subtitle: '合并 AI-SLOP-Detector 与 sloppylint，专门抓 AI 写代码的偷懒与膨胀毛病',
    category: 'tool',
    categoryLabel: '工程工具',
    stage: '0.7',
    stageLabel: '0.7 实测打磨',
    published: false,
    updatedAt: '2026-12-14',
    techStack: ['Python', 'AST Lint', 'Agent Gate'],
    repoUrl: 'https://github.com/datongcfl/zhijian',
    localPath: 'D:\\video\\my-video',
    previewSvg: makeSvgPreview('zhijian'),
    motivation: '自己用多款 AI 写代码时，最怕 AI 复制粘贴冗余代码、留一堆占位符和未接通的假按钮。智检就是挂在提交前的自动裁判。',
    pitfall: '早期误报率偏高，把正常业务脚本也判成膨胀；目前在结合 hermes-slop-governance 的规则做白名单分级。',
    handoffSummary: '当前处于 0.7 打磨阶段，PR #12 正在补齐空目录边界处理；通过实测后即可一键上架展厅。',
    nextTodos: [
      '审核云端 Agent 提交的 PR #12 边界修复',
      '在 3 个真实旧仓库跑一遍误报率统计',
    ],
    comments: [],
  },
];

export const HIDDEN_RESIDUE_DIRS = [
  { name: 'D:\\_weakbuild_v2', reason: '历史构建残留' },
  { name: 'D:\\_succ_out', reason: '临时测试输出' },
  { name: 'D:\\_bulk_gen', reason: '批量生成缓存' },
  { name: 'D:\\video\\Book-M0', reason: '早期流程试验目录' },
  { name: 'D:\\video\\AI陈-模板优化方案-v3', reason: '已合并入 my-video' },
  { name: 'D:\\video\\AI陈-分身模板', reason: '历史草稿分叉' },
  { name: 'F:\\_sdd_trial', reason: '旧实验环境' },
];

export const INITIAL_REVIEWS = [
  {
    id: 'rev-1',
    repo: 'zhijian',
    prNumber: 'PR #12',
    agentName: 'datongcfl-agent',
    title: '修复空目录扫描崩溃并补充 4 条边界测试',
    summary: '已跑通 pytest 全部 18 项用例，未新增外部依赖，单文件控制在 320 行以内。',
    diffStats: '+64 / -18 · 2 个文件',
    time: '18 分钟前',
    status: 'pending',
    feedback: '',
  },
  {
    id: 'rev-2',
    repo: 'poetry-cloud',
    prNumber: 'PR #8',
    agentName: 'datongcfl-agent',
    title: '压缩诗词星云首屏资源体积（1.8MB → 620KB）',
    summary: '移除未引用的旧版字体子集，桌面与 375px 手机视口首屏加载耗时缩短约 58%。',
    diffStats: '+12 / -194 · 3 个文件',
    time: '2 小时前',
    status: 'pending',
    feedback: '',
  },
  {
    id: 'rev-3',
    repo: 'piano-silk-template',
    prNumber: '巡检 #04',
    agentName: 'cloud-cron',
    title: '夜间例行体检：依赖安全与 README 实测指令核对',
    summary: 'librosa 与 imageio-ffmpeg 版本锁兼容 Python 3.10~3.12；发现 1 处文档旧命令可顺手更新。',
    diffStats: '仅建议 · 无需合并代码',
    time: '昨天 23:40',
    status: 'pending',
    feedback: '',
  },
];

export const INITIAL_INBOX = [
  {
    id: 'inb-1',
    source: 'GitHub',
    title: 'Nutlope/hallmark · 反 AI 味网页自检规则与 sloplint',
    note: '可提炼成工作台前端审片规则，同时能做一期「AI陈」实测：别人吹审美拉满，实际值不值得装。',
    targetProject: 'zhijian',
    isVideoTopic: true,
    time: '今天 10:15',
  },
  {
    id: 'inb-2',
    source: 'Muse',
    title: '试片片段：ESP32 桌面墨水屏待机动态图标 4 组',
    note: '画面质感过关，待挂到下周的电子产品小桌宠项目真身里，顺便配一段 Suno 轻音乐。',
    targetProject: 'piano-silk-template',
    isVideoTopic: false,
    time: '昨天 21:40',
  },
  {
    id: 'inb-3',
    source: 'ChatGPT',
    title: '关于“双雷达证据树”接入硬件选型 BOM 的对话结论',
    note: '把立创商城元件缺货与价格波动也当成“红线断供”，能直接复用 opportunity-garden 的枯枝逻辑。',
    targetProject: 'opportunity-garden',
    isVideoTopic: false,
    time: '12-14',
  },
  {
    id: 'inb-4',
    source: '豆包 / 国内 Agent',
    title: '抖音「AI陈」选题：为什么 90% 的 AI 一句话生成后台一眼假',
    note: '结合 toolbox 里昨天实测 gemini-frontend-design 的真实 A/B 对比截图直接讲。',
    targetProject: '未归档',
    isVideoTopic: true,
    time: '12-13',
  },
];

export const LONG_TEXT_SAMPLE = {
  title: '超长项目标题边界压力测试：面向多平台创作者的跨设备本地目录智能索引与异步人工智能审片工作台原型系统_v2_final_really_final_build_20261216',
  subtitle: '这是一段专门用于验证 375px 窄屏与 1440px 宽屏下多行正文换行、字数限制与容器不溢出的极端超长说明文字，包含连续无空格超长路径 D:\\creator-workbench\\projects\\experimental-multi-agent-orchestration-pipeline-without-spaces\\build\\artifacts\\v2.0.1-alpha，确保任何卡片或列表绝不会把页面撑出横向滚动条。',
  tag: '超长标签测试-ExtremeOverflowCheckTagWithoutSpaces',
};
