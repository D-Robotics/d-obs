// Zero-dependency interactive ISP image comparison, split-curtain, 2.5x loupe,
// live dual RGB/luminance histogram scope, and 7-parameter real-time ISP lab (with USM sharpness).

const SCOPE_W = 240;
const SCOPE_H = 135;

function sampleSource(source) {
  if (!source) return null;
  const isCanvas = source instanceof HTMLCanvasElement;
  const nw = isCanvas ? source.width : source.naturalWidth;
  const nh = isCanvas ? source.height : source.naturalHeight;
  if (!nw || !nh) return null;
  const canvas = document.createElement('canvas');
  canvas.width = SCOPE_W;
  canvas.height = SCOPE_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, SCOPE_W, SCOPE_H);
  const data = ctx.getImageData(0, 0, SCOPE_W, SCOPE_H).data;
  const rHist = new Uint32Array(256);
  const gHist = new Uint32Array(256);
  const bHist = new Uint32Array(256);
  const yHist = new Uint32Array(256);
  const pixels = SCOPE_W * SCOPE_H;
  const yPlane = new Float32Array(pixels);
  let ySum = 0;
  let sSum = 0;
  let darkCount = 0;
  let clipCount = 0;
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const yF = 0.299 * r + 0.587 * g + 0.114 * b;
    yPlane[p] = yF;
    const y = Math.min(255, Math.round(yF));
    rHist[r]++;
    gHist[g]++;
    bHist[b]++;
    yHist[y]++;
    ySum += y;
    if (y < 16) darkCount++;
    if (y > 248) clipCount++;
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    sSum += mx > 0 ? ((mx - mn) / mx) * 255 : 0;
  }
  let gradSum = 0;
  for (let row = 0; row < SCOPE_H - 1; row++) {
    const base = row * SCOPE_W;
    for (let col = 0; col < SCOPE_W - 1; col++) {
      const idx = base + col;
      const cur = yPlane[idx];
      gradSum += Math.abs(yPlane[idx + 1] - cur) + Math.abs(yPlane[idx + SCOPE_W] - cur);
    }
  }
  const edgeSharpness = gradSum / (2 * (SCOPE_W - 1) * (SCOPE_H - 1));
  return {
    rHist, gHist, bHist, yHist,
    meanLuma: ySum / pixels,
    darkPct: (darkCount / pixels) * 100,
    clipPct: (clipCount / pixels) * 100,
    meanSat: sSum / pixels,
    edgeSharpness,
  };
}

function smoothHist(hist) {
  const out = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(255, i + 2); k++) {
      sum += hist[k];
      count++;
    }
    out[i] = sum / count;
  }
  return out;
}

function renderHistogramCanvas(canvas, beforeStats, afterStats) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = Math.max(260, Math.round(canvas.clientWidth || 520));
  const cssH = 92;
  if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#0f192b';
  ctx.fillRect(0, 0, cssW, cssH);

  // Subtle vertical exposure zone gridlines (25%, 50%, 75%)
  ctx.strokeStyle = 'rgba(148, 174, 214, 0.16)';
  ctx.lineWidth = 1;
  for (const frac of [0.25, 0.5, 0.75]) {
    const x = Math.round(cssW * frac) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, cssH);
    ctx.stroke();
  }
  // Shadow/highlight threshold markers (<16 and >248)
  ctx.fillStyle = 'rgba(148, 174, 214, 0.08)';
  ctx.fillRect(0, 0, (16 / 255) * cssW, cssH);
  ctx.fillStyle = 'rgba(248, 113, 113, 0.12)';
  ctx.fillRect((248 / 255) * cssW, 0, (7 / 255) * cssW, cssH);

  if (!beforeStats && !afterStats) {
    ctx.restore();
    return;
  }

  const target = afterStats || beforeStats;
  const rS = smoothHist(target.rHist);
  const gS = smoothHist(target.gHist);
  const bS = smoothHist(target.bHist);
  const yAfter = smoothHist(target.yHist);
  const yBefore = beforeStats ? smoothHist(beforeStats.yHist) : null;

  // Compute robust peak excluding extreme pure-0 / pure-255 spikes so midtones stay readable
  let peak = 1;
  for (let i = 4; i < 252; i++) {
    peak = Math.max(peak, rS[i], gS[i], bS[i], yAfter[i], yBefore ? yBefore[i] : 0);
  }
  const padTop = 8;
  const usableH = cssH - padTop - 4;
  const yOf = val => cssH - 2 - Math.min(1, val / peak) * usableH;

  const drawCurve = (arr, stroke, fill, dashed = false) => {
    ctx.save();
    if (dashed) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * cssW;
      const y = yOf(arr[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    if (fill) {
      ctx.lineTo(cssW, cssH - 2);
      ctx.lineTo(0, cssH - 2);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.beginPath();
      for (let i = 0; i < 256; i++) {
        const x = (i / 255) * cssW;
        const y = yOf(arr[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = dashed ? 1.3 : 1.4;
    ctx.stroke();
    ctx.restore();
  };

  // Candidate R, G, B translucent studio scopes
  drawCurve(rS, 'rgba(248, 113, 113, 0.72)', 'rgba(248, 113, 113, 0.14)');
  drawCurve(gS, 'rgba(52, 211, 153, 0.72)', 'rgba(52, 211, 153, 0.13)');
  drawCurve(bS, 'rgba(96, 165, 250, 0.78)', 'rgba(96, 165, 250, 0.16)');
  // Candidate Luminance crisp outline
  drawCurve(yAfter, 'rgba(241, 245, 249, 0.92)', null);
  // Baseline Luminance dashed overlay for direct shift comparison
  if (yBefore && afterStats) {
    drawCurve(yBefore, 'rgba(251, 191, 36, 0.85)', null, true);
  }
  ctx.restore();
}

let reusableLumaBuf = null;

export function applyIspPipeline(srcData, dstData, params) {
  const {
    exposureEv = 0,
    gamma = 1,
    brightness = 0,
    contrast = 1,
    saturation = 1,
    wbShift = 0,
    sharpness = 0,
  } = params;

  const expMul = Math.pow(2, exposureEv);
  const rWb = wbShift >= 0 ? 1 + (wbShift / 100) * 0.78 : 1 + (wbShift / 100) * 0.55;
  const bWb = wbShift <= 0 ? 1 + (-wbShift / 100) * 0.95 : 1 - (wbShift / 100) * 0.55;
  const brightOff = brightness / 255;

  const lutR = new Uint8Array(256);
  const lutG = new Uint8Array(256);
  const lutB = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const base = i / 255;
    for (const [mul, lut] of [[expMul * rWb, lutR], [expMul, lutG], [expMul * bWb, lutB]]) {
      let v = Math.min(1, Math.max(0, base * mul));
      if (gamma !== 1) v = Math.pow(v, gamma);
      if (contrast !== 1) v = (v - 0.5) * contrast + 0.5;
      if (brightOff !== 0) v += brightOff;
      lut[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
    }
  }

  const s = srcData.data;
  const d = dstData.data;
  const w = srcData.width;
  const h = srcData.height;
  const totalPixels = w * h;
  const useSat = Math.abs(saturation - 1) > 1e-4;
  const useSharp = sharpness > 1e-4 && w > 2 && h > 2;
  if (useSharp && (!reusableLumaBuf || reusableLumaBuf.length !== totalPixels)) {
    reusableLumaBuf = new Float32Array(totalPixels);
  }
  for (let i = 0, p = 0; i < s.length; i += 4, p++) {
    let r = lutR[s[i]];
    let g = lutG[s[i + 1]];
    let b = lutB[s[i + 2]];
    if (useSat) {
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = Math.min(255, Math.max(0, Math.round(luma + (r - luma) * saturation)));
      g = Math.min(255, Math.max(0, Math.round(luma + (g - luma) * saturation)));
      b = Math.min(255, Math.max(0, Math.round(luma + (b - luma) * saturation)));
    }
    d[i] = r;
    d[i + 1] = g;
    d[i + 2] = b;
    d[i + 3] = 255;
    if (useSharp) reusableLumaBuf[p] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  if (useSharp) {
    const amount = sharpness * 1.45;
    const y = reusableLumaBuf;
    for (let row = 1; row < h - 1; row++) {
      const rOff = row * w;
      const up = rOff - w;
      const dn = rOff + w;
      for (let col = 1; col < w - 1; col++) {
        const idx = rOff + col;
        const blur = (
          y[up + col - 1] + 2 * y[up + col] + y[up + col + 1] +
          2 * y[idx - 1] + 4 * y[idx] + 2 * y[idx + 1] +
          y[dn + col - 1] + 2 * y[dn + col] + y[dn + col + 1]
        ) * 0.0625;
        const delta = Math.round((y[idx] - blur) * amount);
        if (delta !== 0) {
          const px = idx << 2;
          let r = d[px] + delta;
          let g = d[px + 1] + delta;
          let b = d[px + 2] + delta;
          d[px] = r < 0 ? 0 : r > 255 ? 255 : r;
          d[px + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
          d[px + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
        }
      }
    }
  }
}

export function drawToneCurve(canvas, params) {
  const { exposureEv = 0, gamma = 1, brightness = 0, contrast = 1, wbShift = 0 } = params;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = 156;
  const h = 104;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#0f192b';
  ctx.fillRect(0, 0, w, h);

  const pad = 10;
  const iw = w - pad * 2;
  const ih = h - pad * 2;
  ctx.strokeStyle = 'rgba(148, 174, 214, 0.16)';
  ctx.lineWidth = 1;
  for (const f of [0.25, 0.5, 0.75]) {
    ctx.beginPath();
    ctx.moveTo(pad + iw * f, pad);
    ctx.lineTo(pad + iw * f, pad + ih);
    ctx.moveTo(pad, pad + ih * f);
    ctx.lineTo(pad + iw, pad + ih * f);
    ctx.stroke();
  }
  // Identity dashed line
  ctx.save();
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = 'rgba(203, 213, 225, 0.4)';
  ctx.beginPath();
  ctx.moveTo(pad, pad + ih);
  ctx.lineTo(pad + iw, pad);
  ctx.stroke();
  ctx.restore();

  const expMul = Math.pow(2, exposureEv);
  const brightOff = brightness / 255;
  const plot = (mul, stroke, lw = 2) => {
    ctx.beginPath();
    for (let i = 0; i <= 64; i++) {
      const x = i / 64;
      let v = Math.min(1, Math.max(0, x * mul));
      if (gamma !== 1) v = Math.pow(v, gamma);
      if (contrast !== 1) v = (v - 0.5) * contrast + 0.5;
      v = Math.min(1, Math.max(0, v + brightOff));
      const px = pad + x * iw;
      const py = pad + (1 - v) * ih;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.stroke();
  };

  if (Math.abs(wbShift) > 1) {
    const rWb = wbShift >= 0 ? 1 + (wbShift / 100) * 0.78 : 1 + (wbShift / 100) * 0.55;
    const bWb = wbShift <= 0 ? 1 + (-wbShift / 100) * 0.95 : 1 - (wbShift / 100) * 0.55;
    plot(expMul * rWb, 'rgba(248, 113, 113, 0.72)', 1.3);
    plot(expMul * bWb, 'rgba(96, 165, 250, 0.78)', 1.3);
  }
  plot(expMul, '#60a5fa', 2.2);
  ctx.restore();
}

export function createCompareStage({
  element,
  button,
  beforeLabel = '基线 · 调前',
  afterLabel = '候选 · 调后',
  defaultMode = 'split',
  showHistogram = true,
  showLoupe = true,
} = {}) {
  const el = element || ((tag, text = '', cls = '') => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  });
  const btn = button || ((text, onClick, variant = 'ghost') => {
    const b = el('button', text, 'button ' + variant);
    b.type = 'button';
    b.onclick = onClick;
    return b;
  });

  let mode = defaultMode;
  let pos = 50;
  let loupeEnabled = false;
  let scopeVisible = showHistogram;
  let beforeSource = null;
  let afterSource = null;
  let curBeforeLabel = beforeLabel;
  let curAfterLabel = afterLabel;
  let curBeforeMeta = '';
  let curAfterMeta = '';
  let lastStats = { before: null, after: null };

  const root = el('div', '', 'isp-compare-widget');

  // Toolbar: Segmented view mode + Loupe toggle + Scope toggle
  const toolbar = el('div', '', 'isp-compare-toolbar');
  const modeGroup = el('div', '', 'isp-segmented');
  modeGroup.setAttribute('role', 'group');
  modeGroup.setAttribute('aria-label', '对照视图模式');
  const splitBtn = btn('卷帘对比', () => setMode('split'), 'plain');
  const sideBtn = btn('并排对照', () => setMode('side'), 'plain');
  modeGroup.append(splitBtn, sideBtn);

  const toolGroup = el('div', '', 'isp-compare-tools');
  const loupeBtn = btn('2.5× 放大镜', () => {
    loupeEnabled = !loupeEnabled;
    syncToolbar();
    if (!loupeEnabled) loupeEl.hidden = true;
  }, 'ghost');
  const scopeBtn = btn('实时直方图', () => {
    scopeVisible = !scopeVisible;
    syncToolbar();
    if (scopeVisible) refreshScope();
  }, 'ghost');
  if (showLoupe) toolGroup.append(loupeBtn);
  toolGroup.append(scopeBtn);
  toolbar.append(modeGroup, toolGroup);

  // Split curtain container
  const splitStage = el('div', '', 'isp-split-stage');
  splitStage.style.setProperty('--split-pos', pos + '%');
  const afterLayer = el('div', '', 'isp-split-layer isp-split-after');
  const beforeLayer = el('div', '', 'isp-split-layer isp-split-before');
  const badgeBefore = el('span', curBeforeLabel, 'isp-stage-badge isp-stage-badge-left');
  const badgeAfter = el('span', curAfterLabel, 'isp-stage-badge isp-stage-badge-right');

  const divider = el('div', '', 'isp-split-divider');
  const handle = el('button', '', 'isp-split-handle');
  handle.type = 'button';
  handle.setAttribute('role', 'slider');
  handle.setAttribute('aria-label', '左右拖动对比调前与调后画面');
  handle.setAttribute('aria-valuemin', '0');
  handle.setAttribute('aria-valuemax', '100');
  handle.setAttribute('aria-valuenow', String(pos));
  handle.innerHTML = '<span aria-hidden="true">◀ ▶</span>';
  divider.append(handle);

  // Synchronized 2.5x Loupe overlay
  const loupeEl = el('div', '', 'isp-loupe');
  loupeEl.hidden = true;
  const loupeCanvas = document.createElement('canvas');
  loupeCanvas.width = 168;
  loupeCanvas.height = 168;
  const loupeLabel = el('span', '2.5× · 基线 | 候选', 'isp-loupe-label');
  loupeEl.append(loupeCanvas, loupeLabel);

  // Shows the measurement regions marked on the picture. While a kind is armed, a drag on the
  // stage draws a region instead of moving the curtain.
  const regionLayer = el('div', '', 'isp-region-layer');
  // A translucent picture-sized layer under the regions, for what a correction does where.
  const heatLayer = el('div', '', 'isp-heat-layer');
  splitStage.append(afterLayer, beforeLayer, badgeBefore, badgeAfter, divider, heatLayer, regionLayer, loupeEl);
  let regions = [];
  let armedKind = '';
  let regionCallback = null;
  let draft = null;
  const regionPoint = event => {
    const rect = splitStage.getBoundingClientRect();
    if (!rect.width || !rect.height) return [0, 0];
    return [
      Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    ];
  };
  const regionBox = (kind, box, extra = '') => {
    const node = el('div', '', `isp-region isp-region-${kind}${extra}`);
    node.style.left = box.x * 100 + '%';
    node.style.top = box.y * 100 + '%';
    node.style.width = box.width * 100 + '%';
    node.style.height = box.height * 100 + '%';
    return node;
  };
  const renderRegions = () => {
    const nodes = regions.filter(region => region && region.kind).map(region => {
      const box = regionBox(region.kind, region);
      box.append(el('span', region.label || region.kind, 'isp-region-tag'));
      return box;
    });
    if (draft) nodes.push(regionBox(draft.kind, draft, ' isp-region-draft'));
    regionLayer.replaceChildren(...nodes);
  };
  regionLayer.addEventListener('pointerdown', event => {
    if (!armedKind || (event.button !== 0 && event.pointerType === 'mouse')) return;
    event.stopPropagation();
    event.preventDefault();
    regionLayer.setPointerCapture?.(event.pointerId);
    const [x, y] = regionPoint(event);
    draft = { kind: armedKind, x0: x, y0: y, x, y, width: 0, height: 0 };
    renderRegions();
  });
  regionLayer.addEventListener('pointermove', event => {
    if (!draft) return;
    event.stopPropagation();
    const [x, y] = regionPoint(event);
    draft = { kind: draft.kind, x0: draft.x0, y0: draft.y0, x: Math.min(draft.x0, x), y: Math.min(draft.y0, y), width: Math.abs(x - draft.x0), height: Math.abs(y - draft.y0) };
    renderRegions();
  });
  const finishRegion = event => {
    if (!draft) return;
    event.stopPropagation();
    const finished = draft;
    draft = null;
    renderRegions();
    // Too small to mean a region: a click, not a drag.
    if (finished.width >= 0.02 && finished.height >= 0.02) regionCallback?.({ kind: finished.kind, x: finished.x, y: finished.y, width: finished.width, height: finished.height });
  };
  regionLayer.addEventListener('pointerup', finishRegion);
  regionLayer.addEventListener('pointercancel', () => {
    draft = null;
    renderRegions();
  });
  function setRegions(next) {
    regions = Array.isArray(next) ? next : [];
    renderRegions();
  }
  let overlayCanvas = null;
  // The overlay sits over the after picture only: right of the curtain, or the right-hand picture.
  function mountOverlay() {
    const target = mode === 'side' ? sideHeat : heatLayer;
    const other = mode === 'side' ? heatLayer : sideHeat;
    other.replaceChildren();
    other.classList.remove('is-on');
    target.replaceChildren(...(overlayCanvas ? [overlayCanvas] : []));
    target.classList.toggle('is-on', Boolean(overlayCanvas));
  }
  function setOverlay(canvas) {
    overlayCanvas = canvas || null;
    mountOverlay();
  }
  function armRegion(kind, onRegion) {
    armedKind = kind || '';
    regionCallback = typeof onRegion === 'function' ? onRegion : null;
    regionLayer.classList.toggle('isp-region-armed', Boolean(armedKind));
    if (!armedKind) {
      draft = null;
      renderRegions();
    }
  }

  // Split receipt strip below curtain
  const splitMetaBar = el('div', '', 'isp-split-meta');
  const splitMetaLeft = el('span', '', 'isp-split-meta-item');
  const splitMetaRight = el('span', '', 'isp-split-meta-item');
  splitMetaBar.append(splitMetaLeft, splitMetaRight);

  // Side-by-side container
  const sideStage = el('div', '', 'comparison-images isp-side-stage');
  const sideBeforeFig = el('figure', '', 'comparison-frame');
  const sideBeforeSlot = el('div', '', 'isp-side-media');
  const sideBeforeCap = el('figcaption', '');
  sideBeforeFig.append(sideBeforeSlot, sideBeforeCap);

  const sideAfterFig = el('figure', '', 'comparison-frame');
  const sideAfterSlot = el('div', '', 'isp-side-media');
  const sideAfterCap = el('figcaption', '');
  sideAfterFig.append(sideAfterSlot, sideAfterCap);
  // The gain overlay's other home: over the after picture when the two stand side by side.
  const sideHeat = el('div', '', 'isp-heat-layer isp-heat-side');
  sideAfterSlot.append(sideHeat);
  sideStage.append(sideBeforeFig, sideAfterFig);

  // Live Dual RGB/Luma Histogram Scope panel
  const scopeBox = el('div', '', 'isp-scope-box');
  const scopeHead = el('div', '', 'isp-scope-head');
  scopeHead.append(
    el('strong', '实时亮度与 RGB 直方图'),
    el('span', '虚线：基线亮度 · 实线：候选 RGB / 亮度', 'isp-scope-legend'),
  );
  const scopeCanvas = document.createElement('canvas');
  scopeCanvas.className = 'isp-scope-canvas';
  scopeCanvas.setAttribute('aria-label', '调前调后实时直方图');
  const metricsBar = el('div', '', 'isp-scope-metrics');
  scopeBox.append(scopeHead, scopeCanvas, metricsBar);

  root.append(toolbar, splitStage, splitMetaBar, sideStage, scopeBox);

  function syncToolbar() {
    splitBtn.className = 'isp-seg-btn' + (mode === 'split' ? ' active' : '');
    splitBtn.setAttribute('aria-pressed', String(mode === 'split'));
    sideBtn.className = 'isp-seg-btn' + (mode === 'side' ? ' active' : '');
    sideBtn.setAttribute('aria-pressed', String(mode === 'side'));
    loupeBtn.className = 'button ' + (loupeEnabled ? 'primary' : 'ghost');
    loupeBtn.setAttribute('aria-pressed', String(loupeEnabled));
    scopeBtn.className = 'button ' + (scopeVisible ? 'primary' : 'ghost');
    scopeBtn.setAttribute('aria-pressed', String(scopeVisible));
    splitStage.hidden = mode !== 'split';
    splitMetaBar.hidden = mode !== 'split' || (!curBeforeMeta && !curAfterMeta);
    sideStage.hidden = mode !== 'side';
    scopeBox.hidden = !scopeVisible;
  }

  function setPosition(nextPct) {
    pos = Math.max(0, Math.min(100, Math.round(nextPct * 10) / 10));
    splitStage.style.setProperty('--split-pos', pos + '%');
    handle.setAttribute('aria-valuenow', String(Math.round(pos)));
  }

  function syncAspectRatio() {
    const src = afterSource || beforeSource;
    if (!src) return;
    const isCanvas = src instanceof HTMLCanvasElement;
    const nw = isCanvas ? src.width : src.naturalWidth;
    const nh = isCanvas ? src.height : src.naturalHeight;
    if (nw > 0 && nh > 0) {
      splitStage.style.aspectRatio = `${nw} / ${nh}`;
      sideBeforeSlot.style.aspectRatio = `${nw} / ${nh}`;
      sideAfterSlot.style.aspectRatio = `${nw} / ${nh}`;
    }
  }

  function syncLabels() {
    badgeBefore.textContent = curBeforeLabel;
    badgeAfter.textContent = curAfterLabel;
    splitMetaLeft.textContent = curBeforeMeta ? `${curBeforeLabel} · ${curBeforeMeta}` : '';
    splitMetaRight.textContent = curAfterMeta ? `${curAfterLabel} · ${curAfterMeta}` : '';
    splitMetaBar.hidden = mode !== 'split' || (!curBeforeMeta && !curAfterMeta);

    sideBeforeCap.textContent = curBeforeLabel;
    if (curBeforeMeta) sideBeforeCap.append(el('small', curBeforeMeta, 'isp-demo-receipt'));
    sideAfterCap.textContent = curAfterLabel;
    if (curAfterMeta) sideAfterCap.append(el('small', curAfterMeta, 'isp-demo-receipt'));
  }

  function syncMediaMount() {
    if (!beforeSource || !afterSource) return;
    if (mode === 'split') {
      beforeLayer.replaceChildren(beforeSource);
      afterLayer.replaceChildren(afterSource);
    } else {
      sideBeforeSlot.replaceChildren(beforeSource);
      sideAfterSlot.replaceChildren(afterSource);
    }
    syncAspectRatio();
  }

  function setMode(nextMode) {
    mode = nextMode === 'side' ? 'side' : 'split';
    syncMediaMount();
    mountOverlay();
    syncToolbar();
  }

  function formatDelta(beforeVal, afterVal, digits = 1, suffix = '') {
    const diff = afterVal - beforeVal;
    const sign = diff > 0.05 ? '+' : '';
    return `${beforeVal.toFixed(digits)}${suffix} → ${afterVal.toFixed(digits)}${suffix} (${sign}${diff.toFixed(digits)}${suffix})`;
  }

  function refreshScope() {
    syncAspectRatio();
    const bStats = sampleSource(beforeSource);
    const aStats = sampleSource(afterSource);
    lastStats = { before: bStats, after: aStats };
    if (!scopeVisible) return lastStats;
    renderHistogramCanvas(scopeCanvas, bStats, aStats);
    if (bStats && aStats) {
      metricsBar.replaceChildren(
        metricPill('均亮 Y', formatDelta(bStats.meanLuma, aStats.meanLuma, 1)),
        metricPill('暗部 (<16)', formatDelta(bStats.darkPct, aStats.darkPct, 1, '%')),
        metricPill('高光裁切 (>248)', formatDelta(bStats.clipPct, aStats.clipPct, 1, '%')),
        metricPill('平均饱和度', formatDelta(bStats.meanSat, aStats.meanSat, 1)),
        metricPill('边缘锐度', formatDelta(bStats.edgeSharpness, aStats.edgeSharpness, 1)),
      );
    }
    return lastStats;
  }

  function metricPill(name, value) {
    const item = el('div', '', 'isp-scope-metric');
    item.append(el('span', name), el('strong', value));
    return item;
  }

  // Curtain pointer dragging
  let dragging = false;
  const updateFromClientX = clientX => {
    const rect = splitStage.getBoundingClientRect();
    if (!rect.width) return;
    setPosition(((clientX - rect.left) / rect.width) * 100);
  };

  splitStage.addEventListener('pointerdown', event => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    dragging = true;
    splitStage.setPointerCapture?.(event.pointerId);
    updateFromClientX(event.clientX);
  });
  splitStage.addEventListener('pointermove', event => {
    if (dragging) updateFromClientX(event.clientX);
    if (loupeEnabled && beforeSource && afterSource) {
      drawLoupe(event.clientX, event.clientY);
    }
  });
  const stopDrag = () => { dragging = false; };
  splitStage.addEventListener('pointerup', stopDrag);
  splitStage.addEventListener('pointercancel', stopDrag);
  splitStage.addEventListener('pointerleave', () => {
    dragging = false;
    loupeEl.hidden = true;
  });

  handle.addEventListener('keydown', event => {
    const step = event.shiftKey ? 1 : 5;
    if (event.key === 'ArrowLeft') { event.preventDefault(); setPosition(pos - step); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); setPosition(pos + step); }
    else if (event.key === 'Home') { event.preventDefault(); setPosition(0); }
    else if (event.key === 'End') { event.preventDefault(); setPosition(100); }
  });

  function drawLoupe(clientX, clientY) {
    const rect = splitStage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const u = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const isCanvas = afterSource instanceof HTMLCanvasElement;
    const nw = isCanvas ? afterSource.width : afterSource.naturalWidth;
    const nh = isCanvas ? afterSource.height : afterSource.naturalHeight;
    if (!nw || !nh) return;

    const zoom = 2.5;
    const size = loupeCanvas.width;
    const sw = (size / zoom) * (nw / rect.width);
    const sh = (size / zoom) * (nh / rect.height);
    const sx = Math.max(0, Math.min(nw - sw, u * nw - sw / 2));
    const sy = Math.max(0, Math.min(nh - sh, v * nh - sh / 2));

    const ctx = loupeCanvas.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    // Left half = Baseline 2.5x
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, size / 2, size);
    ctx.clip();
    ctx.drawImage(beforeSource, sx, sy, sw, sh, 0, 0, size, size);
    ctx.restore();
    // Right half = Candidate 2.5x
    ctx.save();
    ctx.beginPath();
    ctx.rect(size / 2, 0, size / 2, size);
    ctx.clip();
    ctx.drawImage(afterSource, sx, sy, sw, sh, 0, 0, size, size);
    ctx.restore();
    // Center hairline divider
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillRect(size / 2 - 1, 0, 2, size);

    // Position loupe smartly inside stage
    const lx = Math.max(8, Math.min(rect.width - size - 8, clientX - rect.left + 18));
    const ly = Math.max(8, Math.min(rect.height - size - 28, clientY - rect.top - size / 2));
    loupeEl.style.left = lx + 'px';
    loupeEl.style.top = ly + 'px';
    loupeEl.hidden = false;
  }

  let imgToken = 0;
  function setImages({
    beforeSrc,
    afterSrc,
    beforeLabel: bLabel,
    afterLabel: aLabel,
    beforeMeta: bMeta = '',
    afterMeta: aMeta = '',
    beforeAlt = '基线画面',
    afterAlt = '候选画面',
  }) {
    const token = ++imgToken;
    if (bLabel !== undefined) curBeforeLabel = bLabel;
    if (aLabel !== undefined) curAfterLabel = aLabel;
    curBeforeMeta = bMeta;
    curAfterMeta = aMeta;

    const bImg = document.createElement('img');
    const aImg = document.createElement('img');
    bImg.className = 'isp-compare-media';
    aImg.className = 'isp-compare-media';
    bImg.alt = beforeAlt;
    aImg.alt = afterAlt;
    bImg.decoding = 'async';
    aImg.decoding = 'async';

    let loaded = 0;
    const onLoad = () => {
      if (token !== imgToken) return;
      loaded++;
      syncAspectRatio();
      if (loaded >= 2 || (bImg.complete && aImg.complete)) refreshScope();
    };
    bImg.onload = onLoad;
    aImg.onload = onLoad;
    bImg.src = beforeSrc;
    aImg.src = afterSrc;

    beforeSource = bImg;
    afterSource = aImg;
    syncMediaMount();
    syncLabels();
    syncToolbar();
    if (bImg.complete && aImg.complete) onLoad();
  }

  function setCanvases({
    beforeCanvas,
    afterCanvas,
    beforeLabel: bLabel,
    afterLabel: aLabel,
    beforeMeta: bMeta = '',
    afterMeta: aMeta = '',
  }) {
    imgToken++;
    if (bLabel !== undefined) curBeforeLabel = bLabel;
    if (aLabel !== undefined) curAfterLabel = aLabel;
    curBeforeMeta = bMeta;
    curAfterMeta = aMeta;
    beforeCanvas.className = 'isp-compare-media';
    afterCanvas.className = 'isp-compare-media';
    beforeSource = beforeCanvas;
    afterSource = afterCanvas;
    syncMediaMount();
    syncLabels();
    syncToolbar();
    refreshScope();
  }

  syncToolbar();
  return {
    root,
    setImages,
    setCanvases,
    refreshScope,
    setPosition,
    setMode,
    setRegions,
    armRegion,
    setOverlay,
    getStats: () => lastStats,
  };
}
