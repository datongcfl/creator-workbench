// 高 DPI 实时艺术画布引擎：为每件代表作绘制克制、有生命力的微缩舞台
// 在 prefers-reduced-motion: reduce 下自动渲染静态高精单帧

let activeFrameId = null;

export function stopArtCanvases() {
  if (activeFrameId !== null) {
    cancelAnimationFrame(activeFrameId);
    activeFrameId = null;
  }
}

function getThemePalette(canvas) {
  const cs = getComputedStyle(canvas);
  return {
    bg: cs.getPropertyValue('--art-bg').trim() || '#0A1114',
    ink: cs.getPropertyValue('--art-ink').trim() || '#F4E6D2',
    muted: cs.getPropertyValue('--art-muted').trim() || '#9BB0B8',
    line: cs.getPropertyValue('--art-line').trim() || 'rgba(244, 230, 210, 0.14)',
    accent: cs.getPropertyValue('--accent').trim() || '#E59654',
    secondary: cs.getPropertyValue('--art-secondary').trim() || '#1F6E6A',
  };
}

function drawPoetryCloud(ctx, w, h, t, pal) {
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.52;
  const tilt = -0.24;

  // 朝代同心星轨
  const rings = [0.42, 0.31, 0.20, 0.10];
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(tilt);

  rings.forEach((rRatio, idx) => {
    const rx = w * rRatio;
    const ry = rx * 0.34;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.strokeStyle = idx === 1 ? pal.secondary : pal.line;
    ctx.lineWidth = idx === 1 ? 1.2 : 0.85;
    ctx.stroke();
  });

  // 124 颗诗词星辰（黄金角分布 + 缓慢公转）
  const count = 96;
  for (let i = 0; i < count; i++) {
    const ringIdx = i % rings.length;
    const baseR = w * rings[ringIdx] * (0.94 + ((i * 17) % 13) * 0.01);
    const speed = 0.08 + (3 - ringIdx) * 0.035;
    const angle = i * 2.39996 + t * speed * 0.25;
    const x = Math.cos(angle) * baseR;
    const y = Math.sin(angle) * baseR * 0.34;
    const depth = (Math.sin(angle) + 1) * 0.5;
    const isHighlight = i % 19 === 0;

    ctx.beginPath();
    ctx.arc(x, y, isHighlight ? 3.2 : 1.1 + depth * 1.1, 0, Math.PI * 2);
    ctx.fillStyle = isHighlight ? pal.accent : pal.ink;
    ctx.globalAlpha = isHighlight ? 0.95 : 0.28 + depth * 0.55;
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // 核心诗眼星
  ctx.beginPath();
  ctx.arc(0, 0, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = pal.accent;
  ctx.fill();
  ctx.restore();

  // 右下极简坐标印记
  ctx.fillStyle = pal.muted;
  ctx.font = '500 11px "JetBrains Mono", monospace';
  ctx.fillText('124 POEMS · 11 DYNASTIES', 18, h - 16);
}

function drawOpportunityGarden(ctx, w, h, t, pal) {
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  const groundY = h * 0.72;

  // 地下双雷达声纳波纹
  const radars = [w * 0.30, w * 0.70];
  radars.forEach((rx, idx) => {
    const ry = h * 0.86;
    for (let k = 0; k < 3; k++) {
      const phase = ((t * 0.35 + k * 0.33 + idx * 0.18) % 1);
      const radius = 8 + phase * 52;
      ctx.beginPath();
      ctx.arc(rx, ry, radius, 0, Math.PI * 2);
      ctx.strokeStyle = idx === 0 ? pal.secondary : pal.accent;
      ctx.globalAlpha = (1 - phase) * 0.45;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // 根系导流弧线
    ctx.beginPath();
    ctx.moveTo(rx, ry);
    ctx.quadraticCurveTo((rx + w * 0.5) * 0.5, groundY + 18, w * 0.5, groundY);
    ctx.strokeStyle = pal.line;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  });

  // 地平线
  ctx.beginPath();
  ctx.moveTo(w * 0.12, groundY);
  ctx.lineTo(w * 0.88, groundY);
  ctx.strokeStyle = pal.line;
  ctx.lineWidth = 1;
  ctx.stroke();

  // 树干与分枝
  const cx = w * 0.5;
  ctx.strokeStyle = pal.ink;
  ctx.lineCap = 'round';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(cx, groundY);
  ctx.lineTo(cx, h * 0.38);
  ctx.stroke();

  const branches = [
    { x1: cx, y1: h * 0.52, cx: cx - 38, cy: h * 0.42, x2: cx - 78, y2: h * 0.30, alive: true },
    { x1: cx, y1: h * 0.46, cx: cx + 42, cy: h * 0.36, x2: cx + 84, y2: h * 0.24, alive: true },
    { x1: cx - 36, y1: h * 0.40, cx: cx - 26, cy: h * 0.28, x2: cx - 18, y2: h * 0.19, alive: true },
    { x1: cx, y1: h * 0.58, cx: cx + 44, cy: h * 0.58, x2: cx + 74, y2: h * 0.65, alive: false },
  ];

  branches.forEach((b) => {
    ctx.beginPath();
    ctx.moveTo(b.x1, b.y1);
    ctx.quadraticCurveTo(b.cx, b.cy, b.x2, b.y2);
    ctx.strokeStyle = b.alive ? pal.ink : pal.muted;
    ctx.lineWidth = b.alive ? 1.6 : 1.0;
    if (!b.alive) ctx.setLineDash([3, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(b.x2, b.y2, b.alive ? 4.5 : 2.5, 0, Math.PI * 2);
    ctx.fillStyle = b.alive ? pal.accent : pal.muted;
    ctx.fill();
  });

  // 上升养分粒子
  for (let i = 0; i < 6; i++) {
    const p = (t * 0.42 + i * 0.16) % 1;
    const py = groundY - p * (groundY - h * 0.26);
    const px = cx + Math.sin(p * 5 + i) * 10 * p;
    ctx.beginPath();
    ctx.arc(px, py, 2, 0, Math.PI * 2);
    ctx.fillStyle = pal.accent;
    ctx.globalAlpha = 1 - Math.abs(p - 0.5) * 1.6;
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawLotusWallpaper(ctx, w, h, t, pal) {
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.53;
  const breath = 0.86 + Math.sin(t * 0.45) * 0.14;

  ctx.save();
  ctx.translate(cx, cy);

  const layers = [
    { petals: 10, scale: 1.05 * breath, alpha: 0.28, color: pal.secondary },
    { petals: 8, scale: 0.82 * breath, alpha: 0.55, color: pal.ink },
    { petals: 6, scale: 0.56 * breath, alpha: 0.85, color: pal.accent },
  ];

  layers.forEach((layer, lIdx) => {
    for (let i = 0; i < layer.petals; i++) {
      const angle = (i / layer.petals) * Math.PI * 2 + lIdx * 0.22 + t * 0.04;
      ctx.save();
      ctx.rotate(angle);
      const len = Math.min(w, h) * 0.34 * layer.scale;
      const wid = len * 0.30;

      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-wid, -len * 0.35, -wid * 0.7, -len * 0.82, 0, -len);
      ctx.bezierCurveTo(wid * 0.7, -len * 0.82, wid, -len * 0.35, 0, 0);
      ctx.strokeStyle = layer.color;
      ctx.globalAlpha = layer.alpha;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.restore();
    }
  });

  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.arc(0, 0, 4, 0, Math.PI * 2);
  ctx.fillStyle = pal.accent;
  ctx.fill();
  ctx.restore();
}

function drawRadarMatrix(ctx, w, h, t, pal) {
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  const cols = 8;
  const rows = 5;
  const padX = w * 0.10;
  const padY = h * 0.22;
  const cellW = (w - padX * 2) / cols;
  const cellH = (h - padY * 1.8) / rows;
  const activeCol = Math.floor(t * 1.4) % cols;

  // 顶部坐标标尺
  ctx.fillStyle = pal.muted;
  ctx.font = '500 11px "JetBrains Mono", monospace';
  ctx.fillText('EVIDENCE COVERAGE MATRIX · PACK 04', padX, padY - 14);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = padX + c * cellW + 3;
      const y = padY + r * cellH + 3;
      const cw = cellW - 6;
      const ch = cellH - 6;
      const seed = (r * 7 + c * 11) % 10;

      ctx.fillStyle = seed < 2 ? pal.accent : seed < 6 ? pal.secondary : pal.line;
      ctx.globalAlpha = c === activeCol ? 0.92 : seed < 6 ? 0.45 : 0.22;
      ctx.fillRect(x, y, cw, ch);
    }
  }
  ctx.globalAlpha = 1;
}

function drawZhijianAudit(ctx, w, h, t, pal) {
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  const x0 = w * 0.10;
  const y0 = h * 0.18;
  const boxW = w * 0.80;
  const boxH = h * 0.64;

  ctx.strokeStyle = pal.line;
  ctx.lineWidth = 1;
  ctx.strokeRect(x0, y0, boxW, boxH);

  // 扫描线高度随时间轻移
  const scanY = y0 + 44 + ((t * 28) % (boxH - 60));
  ctx.fillStyle = pal.accent;
  ctx.globalAlpha = 0.10;
  ctx.fillRect(x0 + 1, scanY, boxW - 2, 22);
  ctx.globalAlpha = 1;

  ctx.font = '500 12px "JetBrains Mono", monospace';
  ctx.fillStyle = pal.muted;
  ctx.fillText('ZHIJIAN AST GATE · 0 SLOP TOLERANCE', x0 + 16, y0 + 26);

  const lines = [
    { tag: 'PASS', text: 'tokens.css 变量覆盖率 100%', col: pal.secondary },
    { tag: 'PASS', text: '单文件行数 320 / 800 上限', col: pal.secondary },
    { tag: 'WARN', text: '检测到 2 处重复样式块待抽离', col: pal.accent },
    { tag: 'PASS', text: '零死链 · 零孤立临时目录', col: pal.secondary },
  ];

  lines.forEach((ln, i) => {
    const ly = y0 + 64 + i * 32;
    ctx.fillStyle = ln.col;
    ctx.fillText(`[${ln.tag}]`, x0 + 16, ly);
    ctx.fillStyle = pal.ink;
    ctx.fillText(ln.text, x0 + 78, ly);
  });
}

const RENDERERS = {
  poetry: drawPoetryCloud,
  garden: drawOpportunityGarden,
  lotus: drawLotusWallpaper,
  radar: drawRadarMatrix,
  zhijian: drawZhijianAudit,
};

export function mountArtCanvases() {
  stopArtCanvases();
  const canvases = Array.from(document.querySelectorAll('canvas.art-canvas[data-art]'));
  if (canvases.length === 0) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const start = performance.now();

  function renderAll(now) {
    const t = (now - start) / 1000;
    for (const canvas of canvases) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      ctx.save();
      ctx.scale(dpr, dpr);
      const fn = RENDERERS[canvas.dataset.art] || drawRadarMatrix;
      fn(ctx, rect.width, rect.height, t, getThemePalette(canvas));
      ctx.restore();
    }
    if (!reducedMotion) {
      activeFrameId = requestAnimationFrame(renderAll);
    }
  }

  activeFrameId = requestAnimationFrame(renderAll);
}
