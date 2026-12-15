import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { applyIspPipeline } from '../plugins/rdk-vision-workshop/web/isp-engine.mjs';
import { decodeJpeg, encodeJpeg } from '../plugins/rdk-vision-workshop/mcp/isp-codec.mjs';
import {
  COLORCHECKER24,
  compareMeasurements,
  deltaE2000,
  deltaE76,
  judgeMeasurements,
  measureChart,
  measureColorAccuracy,
  measureEdge,
  measureImageQuality,
  measureNeutral,
  measureSnr,
  measureTone,
  measureUniformity,
  normalizeMeasureSpec,
  rgbToLab,
  squareToQuad,
  summarizeAcceptance,
} from '../plugins/rdk-vision-workshop/web/iq-metrics.mjs';

const fixture = JSON.parse(await readFile(new URL('./fixtures/vision-iq-metrics-reference.json', import.meta.url), 'utf8'));
const near = (actual, expected, tolerance, message) => assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} vs ${expected} (tol ${tolerance})`);

function image(width, height, paint) {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = paint(x, y);
      const o = (y * width + x) * 3;
      data[o] = Math.max(0, Math.min(255, Math.round(r)));
      data[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      data[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
  return { width, height, data };
}

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(source) {
  const u = Math.max(source(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * source());
}

const linearToSrgb = lin => {
  const v = lin <= 0.0031308 ? 12.92 * lin : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
  return 255 * v;
};
const srgbToLinear = value => {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};
const erf = x => {
  const sign = x < 0 ? -1 : 1;
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return sign * y;
};

function renderChart(width, height) {
  return image(width, height, (x, y) => {
    const patch = COLORCHECKER24[Math.floor((4 * y) / height) * 6 + Math.floor((6 * x) / width)];
    const border = (x * 6) % width < 2 || (y * 4) % height < 2;
    return border ? [20, 20, 20] : patch.slice(1);
  });
}

test('sRGB to Lab matches the scikit-image reference and keeps neutral patches neutral', () => {
  for (const row of fixture.srgbToLab) {
    const lab = rgbToLab(...row.srgb);
    near(lab.L, row.Lab[0], 1e-3, `L of ${row.srgb}`);
    // The reference rounds its white point, which offsets a* and b* of every colour by ≈0.005.
    near(lab.a, row.Lab[1], 0.01, `a of ${row.srgb}`);
    near(lab.b, row.Lab[2], 0.01, `b of ${row.srgb}`);
  }
  for (const level of [52, 122, 200, 255]) {
    const gray = rgbToLab(level, level, level);
    near(gray.a, 0, 1e-4, `a* of gray ${level}`);
    near(gray.b, 0, 1e-4, `b* of gray ${level}`);
  }
  near(rgbToLab(255, 255, 255).L, 100, 1e-4, 'L* of white');
});

test('CIEDE2000 matches the scikit-image reference and the published test pairs', () => {
  for (const row of fixture.deltaE2000) {
    const [l1, a1, b1] = row.Lab1;
    const [l2, a2, b2] = row.Lab2;
    near(deltaE2000({ L: l1, a: a1, b: b1 }, { L: l2, a: a2, b: b2 }), row.deltaE2000, 1e-6, `pair ${row.Lab1} / ${row.Lab2}`);
  }
  for (const row of fixture.sharma2005) {
    const [l1, a1, b1] = row.Lab1;
    const [l2, a2, b2] = row.Lab2;
    const value = deltaE2000({ L: l1, a: a1, b: b1 }, { L: l2, a: a2, b: b2 });
    near(value, row.published, 1e-4, 'Sharma 2005 pair');
    near(value, row.deltaE2000, 1e-6, 'Sharma 2005 pair vs scikit-image');
  }
  assert.equal(deltaE2000({ L: 50, a: 2.5, b: 0 }, { L: 50, a: 2.5, b: 0 }), 0);
  assert.equal(deltaE76({ L: 50, a: 2.5, b: 0 }, { L: 50, a: 2.5, b: 0 }), 0);
});

test('colour accuracy is zero on a rendered ColorChecker and follows a known gain error', () => {
  const chart = renderChart(600, 400);
  const corners = [[0, 0], [600, 0], [600, 400], [0, 400]];
  const exact = measureColorAccuracy(chart, { corners });
  assert.equal(exact.all.meanDeltaE2000, 0);
  assert.equal(exact.all.maxDeltaE76, 0);
  const neutralReferences = COLORCHECKER24.filter(patch => /^(neutral|white|black)/.test(patch[0])).map(patch => rgbToLab(...patch.slice(1)));
  near(exact.neutralCast.meanA, neutralReferences.reduce((sum, lab) => sum + lab.a, 0) / neutralReferences.length, 1e-3, 'neutral cast equals the reference gray patches');
  assert.equal(exact.color.patches, 18);
  assert.equal(exact.neutral.patches, 6);
  const shifted = image(600, 400, (x, y) => {
    const patch = COLORCHECKER24[Math.floor((4 * y) / 400) * 6 + Math.floor((6 * x) / 600)];
    return [Math.min(255, patch[1] * 1.08), patch[2], patch[3]];
  });
  const measured = measureColorAccuracy(shifted, { corners });
  for (const patch of measured.patches) {
    const reference = COLORCHECKER24[patch.index];
    // The renderer stores 8-bit code values, so the expectation uses the same rounding.
    const expected = rgbToLab(Math.round(Math.min(255, reference[1] * 1.08)), reference[2], reference[3]);
    near(patch.deltaE2000, deltaE2000(expected, rgbToLab(...reference.slice(1))), 1e-3, `patch ${patch.name}`);
  }
  assert.ok(measured.all.meanDeltaE2000 > 3, `a red gain of 8% must be visible: ${measured.all.meanDeltaE2000}`);
});

test('colour accuracy follows a perspective warp of the chart', () => {
  const source = renderChart(600, 400);
  const corners = [[70, 30], [560, 12], [610, 330], [24, 384]];
  // Homography from the unit square, solved here from the corner correspondence alone.
  const rows = [];
  const rhs = [];
  const order = [[0, 0, corners[0]], [1, 0, corners[1]], [1, 1, corners[2]], [0, 1, corners[3]]];
  for (const [u, v, [x, y]] of order) {
    rows.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); rhs.push(x);
    rows.push([0, 0, 0, u, v, 1, -u * y, -v * y]); rhs.push(y);
  }
  const h = solve(rows, rhs).concat([1]);
  const det = h[0] * (h[4] * h[8] - h[5] * h[7]) - h[1] * (h[3] * h[8] - h[5] * h[6]) + h[2] * (h[3] * h[7] - h[4] * h[6]);
  const inv = [
    h[4] * h[8] - h[5] * h[7], h[2] * h[7] - h[1] * h[8], h[1] * h[5] - h[2] * h[4],
    h[5] * h[6] - h[3] * h[8], h[0] * h[8] - h[2] * h[6], h[2] * h[3] - h[0] * h[5],
    h[3] * h[7] - h[4] * h[6], h[1] * h[6] - h[0] * h[7], h[0] * h[4] - h[1] * h[3],
  ].map(v => v / det);
  const sample = (u, v) => {
    const x = Math.max(0, Math.min(599, u * 600 - 0.5));
    const y = Math.max(0, Math.min(399, v * 400 - 0.5));
    const x0 = Math.floor(x); const y0 = Math.floor(y);
    const x1 = Math.min(599, x0 + 1); const y1 = Math.min(399, y0 + 1);
    const fx = x - x0; const fy = y - y0;
    const at = (px, py, c) => source.data[(py * 600 + px) * 3 + c];
    return [0, 1, 2].map(c => (at(x0, y0, c) * (1 - fx) + at(x1, y0, c) * fx) * (1 - fy) + (at(x0, y1, c) * (1 - fx) + at(x1, y1, c) * fx) * fy);
  };
  const warped = image(640, 420, (x, y) => {
    const w = inv[6] * (x + 0.5) + inv[7] * (y + 0.5) + inv[8];
    const u = (inv[0] * (x + 0.5) + inv[1] * (y + 0.5) + inv[2]) / w;
    const v = (inv[3] * (x + 0.5) + inv[4] * (y + 0.5) + inv[5]) / w;
    return u < 0 || u > 1 || v < 0 || v > 1 ? [20, 20, 20] : sample(u, v);
  });
  const measured = measureColorAccuracy(warped, { corners });
  assert.ok(measured.all.maxDeltaE2000 < 0.05, `warped chart max ΔE2000 ${measured.all.maxDeltaE2000}`);
  // The closed-form square-to-quad map agrees with the homography solved above.
  const map = squareToQuad(...corners);
  for (const [u, v] of [[0.1, 0.2], [0.9, 0.3], [0.5, 0.85], [1, 1], [0, 1]]) {
    const w = map.g * u + map.h * v + 1;
    const hw = h[6] * u + h[7] * v + h[8];
    near((map.a * u + map.b * v + map.c) / w, (h[0] * u + h[1] * v + h[2]) / hw, 1e-6, 'quad map x');
    near((map.d * u + map.e * v + map.f) / w, (h[3] * u + h[4] * v + h[5]) / hw, 1e-6, 'quad map y');
  }
});

function solve(matrix, vector) {
  const n = vector.length;
  const a = matrix.map((row, i) => row.concat([vector[i]]));
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = a[row][col] / a[col][col];
      for (let k = col; k <= n; k += 1) a[row][k] -= factor * a[col][k];
    }
  }
  return a.map((row, i) => row[n] / row[i]);
}

test('SNR reports injected noise and ignores an illumination gradient', () => {
  const noise = random(42);
  const flat = image(240, 160, () => [128 + 6 * gaussian(noise), 128 + 6 * gaussian(noise), 128 + 6 * gaussian(noise)]);
  const result = measureSnr(flat);
  const sigmaLinear = (6 / 255) * (2.4 / 1.055) * Math.pow((128 / 255 + 0.055) / 1.055, 1.4);
  near(result.r.snrDb, 20 * Math.log10(srgbToLinear(128) / sigmaLinear), 0.35, 'SNR of a flat red patch');
  near(result.r.sigma8Bit, 6, 0.12, 'σ in code values');
  // Luma averages three independent noise sources, so its noise is lower by that weighted factor.
  const lumaFactor = Math.hypot(0.2126, 0.7152, 0.0722);
  near(result.y.snrDb, 20 * Math.log10(srgbToLinear(128) / (sigmaLinear * lumaFactor)), 0.35, 'SNR of luma');
  let sampleMean = 0;
  for (let o = 0; o < flat.data.length; o += 3) sampleMean += srgbToLinear(flat.data[o]);
  near(result.r.meanLinear, sampleMean / (flat.data.length / 3), 1e-5, 'the fitted level equals the sample mean');
  const gradient = image(320, 200, x => {
    const level = 128 + 30 * (x / 320 - 0.5);
    return [level + 6 * gaussian(noise), level + 6 * gaussian(noise), level + 6 * gaussian(noise)];
  });
  const sloped = measureSnr(gradient);
  near(sloped.r.snrDb, result.r.snrDb, 0.35, 'a linear gradient must not be counted as noise');
  assert.throws(() => measureSnr(flat, { roi: { x: 500, y: 0, width: 20, height: 20 } }), /invalid_roi/);
});

test('slanted-edge MTF50 tracks a known Gaussian blur', () => {
  const render = (sigma, angleDeg) => {
    const angle = (angleDeg * Math.PI) / 180;
    const nx = -Math.sin(angle);
    const ny = Math.cos(angle);
    return image(160, 160, (x, y) => {
      const d = nx * (x + 0.5 - 80) + ny * (y + 0.5 - 80);
      const lin = 0.08 + 0.7 * 0.5 * (1 + erf(d / (sigma * Math.SQRT2)));
      const value = linearToSrgb(lin);
      return [value, value, value];
    });
  };
  for (const sigma of [0.6, 0.9, 1.5]) {
    const result = measureEdge(render(sigma, 10));
    assert.equal(result.ok, true, `σ=${sigma}: ${JSON.stringify(result)}`);
    const expected = Math.sqrt(Math.log(2) / (2 * Math.PI ** 2 * sigma ** 2));
    near(result.cyclesPerPixel, expected, expected * 0.06, `MTF50 for σ=${sigma}px`);
    near(result.edgeAngleDeg, 10, 1.5, 'edge angle');
    assert.equal(result.confidence, 'usable', `a focused Gaussian edge must be usable: ${JSON.stringify(result)}`);
  }
  // A very soft transition is still measured, but flagged so it is not quoted as sharpness.
  const soft = measureEdge(render(3, 10));
  assert.equal(soft.ok, true);
  assert.equal(soft.confidence, 'weak');
  assert.ok(soft.weakReasons.includes('broad_edge'), JSON.stringify(soft.weakReasons));
  assert.ok(measureEdge(render(0.9, 10)).cyclesPerPixel > measureEdge(render(1.5, 10)).cyclesPerPixel, 'softer edge → lower MTF50');
  assert.equal(measureEdge(render(0.9, 0)).reason, 'edge_not_slanted');
  assert.equal(measureEdge(image(120, 120, () => [110, 110, 110])).reason, 'edge_not_found');
});

test('a window over two edges of a stripe is refused as such, and the clean edge keeps its value', () => {
  // A light stripe on a noisy dark frame, softened inside the stripe. The window takes in the
  // stripe's hard edge and the slanted edge inside it. Blended into one spread function they used to
  // yield a weak number, and after heavy denoising even a negative one.
  let seed = 11;
  const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const gauss = () => { const u = Math.max(1e-9, next()); const v = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const width = 640;
  const height = 400;
  const sharp = image(width, height, (x, y) => {
    const level = x < 380 ? 62 : x < 480 ? (x < 430 + (y - 200) / 8 ? 30 : 150) : 48;
    const noise = gauss() * 7;
    return [level + noise, level + noise * 0.9 + 2, level + noise * 1.1 - 2];
  });
  const softened = { width, height, data: new Uint8Array(sharp.data) };
  for (let y = 1; y < height - 1; y += 1) for (let x = 382; x < 478; x += 1) for (let c = 0; c < 3; c += 1) {
    let sum = 0;
    for (let dx = -1; dx <= 1; dx += 1) sum += sharp.data[(y * width + x + dx) * 3 + c];
    softened.data[(y * width + x) * 3 + c] = Math.round(sum / 3);
  }
  const denoised = { width, height, data: applyIspPipeline(softened.data, width, height, { exposureEv: 0.8, shadows: 46, highlights: -15, gamma: 0.8, contrast: 1.1, saturation: 1.15, denoise: 0.9, sharpness: 0 }, 3) };
  const roi = { x: 420, y: 80, width: 110, height: 140 };
  for (const [label, frame] of [['before', softened], ['after', denoised]]) {
    const refused = measureEdge(frame, { roi });
    assert.deepEqual([refused.ok, refused.reason], [false, 'multiple_edges'], label);
  }
  // The window a model chose for this frame in a real conversation is refused the same way.
  assert.equal(measureEdge(softened, { roi: { x: 395, y: 80, width: 90, height: 140 } }).reason, 'multiple_edges');
  // A window on one edge of the same frame is still measured, and never below zero.
  const clean = measureEdge(denoised, { roi: { x: 405, y: 120, width: 60, height: 130 } });
  near(clean.cyclesPerPixel, 0.2039, 1e-3, 'MTF50 of the usable edge');
  assert.deepEqual([clean.confidence, clean.cyclesPerPixel >= 0, clean.mtfAtNyquist >= 0], ['usable', true, true]);
});

test('colour accuracy of a marked chart is measured against the 24-patch reference and judged', () => {
  const card = renderChart(600, 400);
  const roi = { x: 0, y: 0, width: 600, height: 400 };
  const exact = measureChart(card, { roi });
  assert.deepEqual([exact.all.meanDeltaE2000, exact.all.maxDeltaE2000, exact.patches.length, exact.patches[0].name], [0, 0, 24, COLORCHECKER24[0][0]]);
  // A red gain of 10% and a blue loss of 15% read as colour error on every patch.
  const warm = { ...card, data: card.data.map((value, index) => index % 3 === 0 ? Math.min(255, value * 1.1) : index % 3 === 2 ? value * 0.85 : value) };
  const shifted = measureChart(warm, { roi });
  assert.ok(shifted.all.meanDeltaE2000 > 5 && shifted.all.maxDeltaE2000 > shifted.all.meanDeltaE2000, JSON.stringify(shifted.all));
  const spec = normalizeMeasureSpec({ chart: [{ id: '色卡', ...roi }], tone: true });
  const compared = compareMeasurements(card, warm, spec);
  const item = compared.items.find(entry => entry.kind === 'chart');
  assert.deepEqual([item.ok, item.delta.meanDeltaE2000 > 5, item.note], [true, true, undefined]);
  const row = judgeMeasurements(compared.items).find(entry => entry.metric === 'chartMeanDeltaE2000');
  assert.deepEqual([row.before, row.after, row.limit, row.passed], [0, shifted.all.meanDeltaE2000, 5, false]);
  // Making the card clearly worse counts as a regression, under its own name; improving it does not.
  assert.deepEqual(compared.regressions.map(entry => [entry.metric, entry.label]), [['chartMeanDeltaE2000', '色卡色准 ΔE2000（均值）']]);
  assert.deepEqual(compareMeasurements(warm, card, spec).regressions, []);
  // A region too small for the patches says why: up front in the request, or once clamped to the image.
  assert.throws(() => measureChart(card, { roi: { x: 0, y: 0, width: 40, height: 30 } }), /roi_too_small/);
  assert.throws(() => normalizeMeasureSpec({ chart: [{ id: 'tiny', x: 0, y: 0, width: 40, height: 30 }] }), /invalid_measure/);
  const clamped = compareMeasurements(card, card, normalizeMeasureSpec({ chart: [{ id: 'far', x: 560, y: 360, width: 100, height: 100 }] })).items[0];
  assert.equal(clamped.ok, false);
  assert.match(clamped.note, /无法测量：区域太小/);
});

test('the acceptance verdict comes with counts of its rows', () => {
  const rows = judgeMeasurements([
    { kind: 'tone', id: 'full', ok: true, before: { clippedHighPct: 0, clippedLowPct: 0 }, after: { clippedHighPct: 0.02, clippedLowPct: 0 } },
    { kind: 'snr', id: 'flat', ok: true, before: { y: { snrDb: 13.2 } }, after: { y: { snrDb: 16.3 } } },
    { kind: 'edge', id: 'edge', ok: true, before: { ok: true, cyclesPerPixel: 0.2368 }, after: { ok: true, cyclesPerPixel: 0.2452 } },
    { kind: 'edge', id: 'weak', ok: true, note: '仅弱边缘（对比度低、边缘过宽或失焦），数值仅供参考', before: { ok: true, cyclesPerPixel: 0.3496 }, after: { ok: true, cyclesPerPixel: 0.1471 } },
    { kind: 'neutral', id: 'paper', ok: false, reason: 'roi_out_of_range', before: {}, after: {} },
  ]);
  assert.deepEqual(rows.map(row => row.passed), [true, true, false, false, null, null]);
  assert.deepEqual(summarizeAcceptance(rows), { verdict: 'failed', counts: { passed: 2, failed: 2, unjudged: 2 } });
  const allPass = judgeMeasurements([{ kind: 'tone', id: 'full', ok: true, before: { clippedHighPct: 0, clippedLowPct: 0 }, after: { clippedHighPct: 0, clippedLowPct: 0 } }]);
  assert.deepEqual(summarizeAcceptance(allPass), { verdict: 'passed', counts: { passed: 2, failed: 0, unjudged: 0 } });
  assert.deepEqual(summarizeAcceptance([]), { verdict: 'unjudged', counts: { passed: 0, failed: 0, unjudged: 0 } });
});

test('uniformity reports corner falloff and colour shading of a synthetic flat field', () => {
  const falloff = (x, y) => {
    const r2 = ((x + 0.5 - 150) / 150) ** 2 + ((y + 0.5 - 100) / 100) ** 2;
    return Math.max(0, 1 - 0.4 * r2);
  };
  const flat = image(300, 200, (x, y) => {
    const value = linearToSrgb(0.3 * falloff(x, y));
    return [value, value, value];
  });
  const result = measureUniformity(flat, { zones: 3 });
  assert.equal(result.zones, 3);
  assert.equal(result.grid.length, 9);
  // Expected corner ratio from the same analytic field averaged over the same inner quarter.
  for (const zone of result.grid.filter(z => (z.col === 0 || z.col === 2) && (z.row === 0 || z.row === 2))) {
    let total = 0;
    let n = 0;
    const x0 = Math.round(zone.col * 100 + 25); const x1 = Math.round(zone.col * 100 + 75);
    const y0 = Math.round(zone.row * (200 / 3) + (200 / 3) * 0.25); const y1 = Math.round(zone.row * (200 / 3) + (200 / 3) * 0.75);
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) { total += falloff(x, y); n += 1; }
    let centerTotal = 0;
    const cx0 = Math.round(100 + 25); const cx1 = Math.round(100 + 75);
    const cy0 = Math.round(200 / 3 + (200 / 3) * 0.25); const cy1 = Math.round(200 / 3 + (200 / 3) * 0.75);
    for (let y = cy0; y < cy1; y += 1) for (let x = cx0; x < cx1; x += 1) centerTotal += falloff(x, y);
    near(zone.ratioPercent, (100 * (total / n)) / (centerTotal / ((cx1 - cx0) * (cy1 - cy0))), 0.4, `corner ${zone.id}`);
  }
  assert.ok(result.cornerMinRatioPercent < 65 && result.cornerMinRatioPercent > 55, `corner falloff ${result.cornerMinRatioPercent}%`);
  assert.equal(result.maxDeltaE2000ToCenter, 0);
  const uniform = measureUniformity(image(120, 120, () => [150, 150, 150]), { zones: 3 });
  for (const zone of uniform.grid) near(zone.ratioPercent, 100, 0.01, `flat ${zone.id}`);
  const shaded = image(300, 200, (x, y) => {
    const r2 = ((x + 0.5 - 150) / 150) ** 2 + ((y + 0.5 - 100) / 100) ** 2;
    return [linearToSrgb(0.3), linearToSrgb(0.3), linearToSrgb(0.3 * Math.max(0, 1 - 0.3 * r2))];
  });
  const colour = measureUniformity(shaded, { zones: 3 });
  assert.ok(colour.maxDeltaE2000ToCenter > 2, `blue falloff must show as colour shading: ${colour.maxDeltaE2000ToCenter}`);
  assert.throws(() => measureUniformity(flat, { zones: 4 }), /invalid_zones/);
});

test('a neutral patch reports its cast and white-balance ratios, tone reports where the histogram is cut', () => {
  const gray = measureNeutral(image(80, 60, () => [160, 160, 160]));
  assert.equal(gray.castDeltaE2000, 0);
  near(gray.rgRatio, 1, 1e-6, 'R/G of gray');
  near(gray.bgRatio, 1, 1e-6, 'B/G of gray');
  const warm = measureNeutral(image(80, 60, () => [200, 160, 140]));
  near(warm.rgRatio, srgbToLinear(200) / srgbToLinear(160), 1e-4, 'R/G of a warm patch');
  near(warm.bgRatio, srgbToLinear(140) / srgbToLinear(160), 1e-4, 'B/G of a warm patch');
  assert.ok(warm.lab.a > 10 && warm.lab.b > 10 && warm.castDeltaE2000 > 10, `warm cast must be reported: ${JSON.stringify(warm)}`);
  assert.throws(() => measureNeutral(image(40, 40, () => [0, 0, 0])), /dark_region/);
  // Left half black (cut), right half white (cut), with a 128 step in between.
  const tone = measureTone(image(100, 20, x => [x < 40 ? 0 : x < 80 ? 128 : 255, x < 40 ? 0 : x < 80 ? 128 : 255, x < 40 ? 0 : x < 80 ? 128 : 255]));
  near(tone.clippedLowPct, 40, 0.01, 'clipped shadows');
  near(tone.clippedHighPct, 20, 0.01, 'clipped highlights');
  assert.equal(tone.percentiles.p50, 128);
  assert.equal(tone.percentiles.p1, 0);
  assert.equal(tone.percentiles.p99, 255);
});

test('a region meant to be flat is flagged when it carries print, and not for noise, a gradient or JPEG', () => {
  const noise = random(11);
  const roi = { x: 100, y: 70, width: 120, height: 100 };
  const source = image(320, 240, () => { const v = 150 + gaussian(noise) * 3; return [v, v, v]; });
  assert.equal(measureSnr(source, { roi }).texturePct, 0);
  const jpeg = decodeJpeg(encodeJpeg(source.width, source.height, source.data, 75));
  assert.equal(measureSnr(jpeg, { roi }).texturePct, 0);
  const gradient = image(320, 240, x => { const v = 120 + x * 0.2; return [v - 12, v, v + 20]; });
  assert.equal(measureNeutral(gradient, { roi }).texturePct, 0);
  // One printed character covers 1.4% of the region and moves σ by a factor of nine.
  const clean = image(320, 240, () => { const v = 165 + gaussian(noise) * 0.6; return [v, v, v]; });
  const withPrint = image(320, 240, (x, y) => {
    const v = x > 150 && x < 162 && y > 100 && y < 114 ? 95 : 165 + gaussian(noise) * 0.6;
    return [v, v, v];
  });
  const printed = measureSnr(withPrint, { roi });
  assert.ok(printed.texturePct > 0.5, `texture ${printed.texturePct}`);
  assert.ok(printed.y.sigma8Bit > 4, `σ ${printed.y.sigma8Bit}`);
  // Text filling the region raises its own noise estimate, so the shape of the tail is what flags it.
  const text = image(320, 240, (x, y) => { const v = (x % 12) < 5 && (y % 14) < 6 ? 95 : 165; return [v, v, v]; });
  assert.ok(measureNeutral(text, { roi }).texturePct > 0.5, `texture ${measureNeutral(text, { roi }).texturePct}`);
  // A flagged region is explained in words, and its numbers do not guard anything.
  const compared = compareMeasurements(clean, withPrint, normalizeMeasureSpec({ snr: [{ id: 'patch', ...roi }] }));
  assert.match(compared.items[0].note, /区域内有文字或纹理（强边缘像素占 [\d.]+%），不是平坦区域，信噪比读数仅供参考/);
  assert.ok(compared.items[0].delta.snrDb < -3, JSON.stringify(compared.items[0].delta));
  assert.deepEqual(compared.regressions, []);
  assert.equal(compareMeasurements(clean, clean, normalizeMeasureSpec({ snr: [{ id: 'patch', ...roi }] })).items[0].note, undefined);
});

test('a combined report runs on a packaged example frame', async () => {
  const bytes = await readFile(new URL('../plugins/rdk-vision-workshop/web/isp-example/lowlight/gamma-20.jpg', import.meta.url));
  const frame = decodeJpeg(bytes);
  const report = measureImageQuality(frame, {
    snr: [{ id: 'centre', roi: { x: 320, y: 190, width: 200, height: 90 } }],
    edge: [{ id: 'centre', roi: { x: 270, y: 150, width: 300, height: 170 } }],
    uniformity: { zones: 3 },
    neutral: [{ id: 'paper', roi: { x: 700, y: 20, width: 100, height: 60 } }],
    tone: [{}],
  });
  assert.deepEqual(report.dimensions, [frame.width, frame.height]);
  assert.equal(report.neutral[0].ok, true);
  assert.equal(typeof report.neutral[0].rgRatio, 'number');
  assert.equal(report.tone[0].ok, true);
  assert.equal(typeof report.tone[0].clippedHighPct, 'number');
  assert.equal(report.snr[0].ok, true, JSON.stringify(report.snr[0]));
  assert.equal(typeof report.snr[0].y.snrDb, 'number');
  assert.equal(typeof report.edge[0].ok, 'boolean');
  if (report.edge[0].ok) assert.equal(typeof report.edge[0].cyclesPerPixel, 'number');
  assert.equal(report.uniformity.ok, true, JSON.stringify(report.uniformity).slice(0, 200));
  const invalid = measureImageQuality(frame, { snr: [{ id: 'tiny', roi: { x: 0, y: 0, width: 4, height: 4 } }], chart: { corners: [[0, 0]] } });
  assert.equal(invalid.snr[0].ok, false);
  assert.equal(invalid.colorAccuracy.ok, false);
  console.log('packaged low-light example:', JSON.stringify({
    snrDb: report.snr[0].y.snrDb, sigma8Bit: report.snr[0].y.sigma8Bit,
    mtf50: report.edge[0].cyclesPerPixel, rise: report.edge[0].rise10to90Px, edgeAngle: report.edge[0].edgeAngleDeg,
    cornerRatio: report.uniformity.cornerMinRatioPercent, colourShading: report.uniformity.maxDeltaE2000ToCenter,
  }));
});
