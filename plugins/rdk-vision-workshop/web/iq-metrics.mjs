/**
 * Objective image-quality measurements on decoded 8-bit sRGB frames.
 *
 * Pure JavaScript with no dependencies so the same code runs in Node (CLI, MCP, tests) and in
 * the browser. Formulas follow the published definitions — CIEDE2000, the ISO 12233 slanted
 * edge, ISO 15739 signal-to-noise ratio and ISO 17957 uniformity — but nothing here is a
 * certified implementation: no black level, opto-electronic conversion function or sensor
 * metadata is applied, so every number is relative to the supplied 8-bit image.
 */

const DEG = Math.PI / 180;

export function srgbChannelToLinear(value) {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function linearToSrgbChannel(lin) {
  const v = lin <= 0.0031308 ? 12.92 * lin : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
  return Math.round(clamp(v, 0, 1) * 255);
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Linear sRGB (0..1) to CIE L*a*b* (D65, 2° observer). The IEC 61966-2-1 matrix is used at full
 * precision so that an equal-RGB white is exactly the D65 white: neutral patches then read as
 * a* = b* = 0. Implementations that round the matrix or the white point differ here by about
 * 0.005 in a* and b*, far below any visible threshold.
 */
export function linearRgbToLab(r, g, b) {
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

/** 8-bit sRGB to CIE L*a*b* (D65, 2° observer). */
export function rgbToLab(red, green, blue) {
  return linearRgbToLab(srgbChannelToLinear(red), srgbChannelToLinear(green), srgbChannelToLinear(blue));
}

export function deltaE76(first, second) {
  return Math.sqrt((first.L - second.L) ** 2 + (first.a - second.a) ** 2 + (first.b - second.b) ** 2);
}

/** CIEDE2000 colour difference (Sharma, Wu & Dalal 2005 formulation), hue angles in degrees. */
export function deltaE2000(first, second) {
  const cBar = (Math.hypot(first.a, first.b) + Math.hypot(second.a, second.b)) / 2;
  const cBar7 = cBar ** 7;
  const g = 0.5 * (1 - Math.sqrt(cBar7 / (cBar7 + 25 ** 7)));
  const a1 = (1 + g) * first.a;
  const a2 = (1 + g) * second.a;
  const c1p = Math.hypot(a1, first.b);
  const c2p = Math.hypot(a2, second.b);
  const hue = (a, b) => (a === 0 && b === 0 ? 0 : (Math.atan2(b, a) / DEG + 360) % 360);
  const h1p = hue(a1, first.b);
  const h2p = hue(a2, second.b);
  const dLp = second.L - first.L;
  const dCp = c2p - c1p;
  let dhp = 0;
  if (c1p * c2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(c1p * c2p) * Math.sin((dhp / 2) * DEG);
  const LBar = (first.L + second.L) / 2;
  const cBarP = (c1p + c2p) / 2;
  let hBar = h1p + h2p;
  if (c1p * c2p !== 0) {
    const sum = h1p + h2p;
    hBar = Math.abs(h1p - h2p) <= 180 ? sum / 2 : sum < 360 ? (sum + 360) / 2 : (sum - 360) / 2;
  }
  const t = 1
    - 0.17 * Math.cos((hBar - 30) * DEG)
    + 0.24 * Math.cos(2 * hBar * DEG)
    + 0.32 * Math.cos((3 * hBar + 6) * DEG)
    - 0.20 * Math.cos((4 * hBar - 63) * DEG);
  const dTheta = 30 * Math.exp(-(((hBar - 275) / 25) ** 2));
  const cBarP7 = cBarP ** 7;
  const rc = 2 * Math.sqrt(cBarP7 / (cBarP7 + 25 ** 7));
  const sl = 1 + (0.015 * (LBar - 50) ** 2) / Math.sqrt(20 + (LBar - 50) ** 2);
  const sc = 1 + 0.045 * cBarP;
  const sh = 1 + 0.015 * cBarP * t;
  const rt = -Math.sin(2 * dTheta * DEG) * rc;
  const termL = dLp / sl;
  const termC = dCp / sc;
  const termH = dHp / sh;
  return Math.sqrt(termL * termL + termC * termC + termH * termH + rt * termC * termH);
}

/** X-Rite ColorChecker Classic, BabelColor average sRGB values, rows top to bottom. */
export const COLORCHECKER24 = Object.freeze([
  ['dark skin', 115, 82, 68], ['light skin', 194, 150, 130], ['blue sky', 98, 122, 157],
  ['foliage', 87, 108, 67], ['blue flower', 133, 128, 177], ['bluish green', 103, 189, 170],
  ['orange', 214, 126, 54], ['purplish blue', 80, 91, 166], ['moderate red', 193, 90, 99],
  ['purple', 94, 60, 108], ['yellow green', 157, 188, 64], ['orange yellow', 224, 163, 46],
  ['blue', 56, 61, 150], ['green', 70, 148, 73], ['red', 175, 54, 60],
  ['yellow', 231, 199, 31], ['magenta', 187, 86, 149], ['cyan', 8, 133, 161],
  ['white', 243, 243, 242], ['neutral 8', 200, 200, 200], ['neutral 6.5', 160, 160, 160],
  ['neutral 5', 122, 122, 121], ['neutral 3.5', 85, 85, 85], ['black', 52, 52, 52],
]);

const isNeutralPatch = name => /^(neutral|white|black)/.test(name);

function normalizeImage(image) {
  if (!image || !(image.width > 0) || !(image.height > 0) || !(image.data?.length)) throw new Error('invalid_image');
  const stride = image.stride ?? (image.data.length === image.width * image.height * 4 ? 4 : 3);
  if (image.data.length < image.width * image.height * stride) throw new Error('invalid_image');
  return { data: image.data, width: image.width, height: image.height, stride };
}

function normalizeRoi(roi, img) {
  if (!roi) return { x: 0, y: 0, width: img.width, height: img.height };
  const x = Math.round(Math.max(0, roi.x));
  const y = Math.round(Math.max(0, roi.y));
  const width = Math.round(Math.min(roi.width, img.width - x));
  const height = Math.round(Math.min(roi.height, img.height - y));
  if (!(width >= 8 && height >= 8)) throw new Error('invalid_roi');
  return { x, y, width, height };
}

function sampleBilinear(img, x, y, channel) {
  const { data, width, height, stride } = img;
  x = clamp(x, 0, width - 1);
  y = clamp(y, 0, height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const at = (px, py) => data[(py * width + px) * stride + channel];
  return (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
}

/** Projective map from the unit square (u,v) to the quadrilateral TL, TR, BR, BL. */
export function squareToQuad([x0, y0], [x1, y1], [x2, y2], [x3, y3]) {
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;
  if (dx3 === 0 && dy3 === 0) {
    return { a: x1 - x0, b: x2 - x1, c: x0, d: y1 - y0, e: y2 - y1, f: y0, g: 0, h: 0 };
  }
  const den = dx1 * dy2 - dx2 * dy1;
  if (den === 0) throw new Error('degenerate_quad');
  const g = (dx3 * dy2 - dx2 * dy3) / den;
  const h = (dx1 * dy3 - dx3 * dy1) / den;
  return { a: x1 - x0 + g * x1, b: x3 - x0 + h * x3, c: x0, d: y1 - y0 + g * y1, e: y3 - y0 + h * y3, f: y0, g, h };
}

/**
 * Colour accuracy of a chart whose outer patch-grid boundary is given as four corners.
 * Patches are laid out row-major; `references` holds the expected 8-bit sRGB in the same order.
 */
export function measureColorAccuracy(image, { corners, cols = 6, rows = 4, references = COLORCHECKER24, patchSample = 0.4 } = {}) {
  const img = normalizeImage(image);
  if (!Array.isArray(corners) || corners.length !== 4) throw new Error('invalid_corners');
  if (references.length !== cols * rows) throw new Error('reference_count_mismatch');
  if (!(patchSample > 0 && patchSample <= 1)) throw new Error('invalid_patch_sample');
  const map = squareToQuad(...corners);
  const project = (u, v) => {
    const w = map.g * u + map.h * v + 1;
    return [(map.a * u + map.b * v + map.c) / w, (map.d * u + map.e * v + map.f) / w];
  };
  const steps = 6;
  const patches = [];
  let outside = 0;
  let total = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const [name, ...reference] = references[row * cols + col];
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let sy = 0; sy < steps; sy += 1) {
        for (let sx = 0; sx < steps; sx += 1) {
          const u = (col + 0.5 + ((sx + 0.5) / steps - 0.5) * patchSample) / cols;
          const v = (row + 0.5 + ((sy + 0.5) / steps - 0.5) * patchSample) / rows;
          const [x, y] = project(u, v);
          total += 1;
          if (x < 0 || y < 0 || x > img.width - 1 || y > img.height - 1) {
            outside += 1;
            continue;
          }
          r += srgbChannelToLinear(sampleBilinear(img, x, y, 0));
          g += srgbChannelToLinear(sampleBilinear(img, x, y, 1));
          b += srgbChannelToLinear(sampleBilinear(img, x, y, 2));
          n += 1;
        }
      }
      if (!n) throw new Error('patch_outside_image');
      const linear = [r / n, g / n, b / n];
      const measured = linearRgbToLab(...linear);
      const expected = rgbToLab(...reference);
      patches.push({
        index: row * cols + col, name, col, row,
        meanSrgb: linear.map(linearToSrgbChannel),
        measuredLab: roundLab(measured), referenceLab: roundLab(expected),
        deltaE76: round(deltaE76(measured, expected)), deltaE2000: round(deltaE2000(measured, expected)),
      });
    }
  }
  if (outside / total > 0.1) throw new Error('corners_outside_image');
  const summarize = list => ({
    patches: list.length,
    meanDeltaE76: round(mean(list.map(p => p.deltaE76))), maxDeltaE76: round(Math.max(...list.map(p => p.deltaE76))),
    meanDeltaE2000: round(mean(list.map(p => p.deltaE2000))), maxDeltaE2000: round(Math.max(...list.map(p => p.deltaE2000))),
  });
  const neutral = patches.filter(p => isNeutralPatch(p.name));
  const color = patches.filter(p => !isNeutralPatch(p.name));
  return {
    chart: { cols, rows, corners },
    patches,
    all: summarize(patches),
    color: summarize(color),
    neutral: summarize(neutral),
    neutralCast: neutral.length ? {
      meanA: round(mean(neutral.map(p => p.measuredLab.a))), meanB: round(mean(neutral.map(p => p.measuredLab.b))),
    } : null,
    samplesOutsideImage: outside,
  };
}

/** Mean linear colour of a region, sampling at most `limit` pixels on a regular grid. */
function meanLinear(img, region, limit = 60000) {
  const { x, y, width, height } = region;
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / limit)));
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let py = y; py < y + height; py += step) {
    for (let px = x; px < x + width; px += step) {
      const o = (py * img.width + px) * img.stride;
      r += srgbChannelToLinear(img.data[o]);
      g += srgbChannelToLinear(img.data[o + 1]);
      b += srgbChannelToLinear(img.data[o + 2]);
      n += 1;
    }
  }
  return { linear: [r / n, g / n, b / n], samples: n };
}

// Above this share of samples on a strong edge, a region carries text or texture and is not a flat reference.
const FLAT_TEXTURE_PCT_LIMIT = 0.5;

/**
 * Share of a region's samples that sit on an edge, in percent, taken over the three channels.
 * White noise gives a Rayleigh-distributed gradient whose 99th percentile is about 2.6 times its
 * median; text or texture makes the tail heavier. So the noise-adaptive threshold (six robust
 * standard deviations of the gradient, at least 3 code values per pixel) is used while the tail is
 * noise-like, and a tail at least 3.4 times the median switches to three medians, because texture
 * covering part of a region raises the median itself. A region that is dense throughout (over a
 * third above 12, or four fifths above 6 code values per pixel) is reported with that share.
 */
function strongEdgeShare(img, region) {
  const { x, y, width, height } = region;
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / 60000)));
  const nx = Math.floor(width / step);
  const ny = Math.floor(height / step);
  if (nx < 3 || ny < 3) return 0;
  const magnitudes = [];
  for (let j = 1; j < ny - 1; j += 1) {
    for (let i = 1; i < nx - 1; i += 1) {
      const px = x + i * step;
      const py = y + j * step;
      let strongest = 0;
      for (let c = 0; c < 3; c += 1) {
        const at = (qx, qy) => img.data[(qy * img.width + qx) * img.stride + c];
        const gx = (at(px + step, py) - at(px - step, py)) / (2 * step);
        const gy = (at(px, py + step) - at(px, py - step)) / (2 * step);
        strongest = Math.max(strongest, Math.hypot(gx, gy));
      }
      magnitudes.push(strongest);
    }
  }
  const sorted = [...magnitudes].sort((a, b) => a - b);
  const quantile = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const median = quantile(0.5);
  const share = limit => (100 * sorted.filter(value => value > limit).length) / Math.max(1, sorted.length);
  const heavyTail = quantile(0.99) > 3.4 * median && quantile(0.99) > 6;
  const strong = share(heavyTail ? Math.max(3 * median, 3) : Math.max(6 * 1.4826 * median, 3));
  const dense = share(12) > 35 ? share(12) : share(6) > 80 ? share(6) : 0;
  return round(Math.max(strong, dense), 2);
}

/** Whether a measured region is clean enough for its noise or cast numbers to be quoted. */
export function isFlatReference(value) {
  return (value?.texturePct ?? 0) <= FLAT_TEXTURE_PCT_LIMIT;
}

/**
 * Colour of a region that is meant to be neutral (a gray card or white patch) and how far it
 * sits from neutral at the same lightness. The R/G and B/G ratios are the classic white-balance
 * diagnostic: 1.000 is balanced, above 1 is a warm (red / blue-heavy) cast.
 */
export function measureNeutral(image, { roi } = {}) {
  const img = normalizeImage(image);
  const region = normalizeRoi(roi, img);
  const { linear, samples } = meanLinear(img, region);
  if (linear[1] <= 0) throw new Error('dark_region');
  const lab = linearRgbToLab(...linear);
  return {
    roi: region,
    samples,
    meanSrgb: linear.map(linearToSrgbChannel),
    lab: roundLab(lab),
    castDeltaE2000: round(deltaE2000({ L: lab.L, a: 0, b: 0 }, lab)),
    rgRatio: round(linear[0] / linear[1], 4),
    bgRatio: round(linear[2] / linear[1], 4),
    texturePct: strongEdgeShare(img, region),
  };
}

/** Tone distribution of a region on 8-bit code values: where the histogram sits and what is cut off. */
export function measureTone(image, { roi } = {}) {
  const img = normalizeImage(image);
  const region = normalizeRoi(roi, img);
  const { x, y, width, height } = region;
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / 400000)));
  const histogram = new Uint32Array(256);
  let total = 0;
  for (let py = y; py < y + height; py += step) {
    for (let px = x; px < x + width; px += step) {
      const o = (py * img.width + px) * img.stride;
      const luma = 0.2126 * img.data[o] + 0.7152 * img.data[o + 1] + 0.0722 * img.data[o + 2];
      histogram[Math.min(255, Math.round(luma))] += 1;
      total += 1;
    }
  }
  const percentile = q => {
    const target = q * total;
    let accumulated = 0;
    for (let value = 0; value < 256; value += 1) {
      accumulated += histogram[value];
      if (accumulated >= target) return value;
    }
    return 255;
  };
  const share = predicate => {
    let count = 0;
    for (let value = 0; value < 256; value += 1) if (predicate(value)) count += histogram[value];
    return round((100 * count) / total, 2);
  };
  return {
    roi: region,
    meanLuma: round(Array.from(histogram).reduce((sum, count, value) => sum + count * value, 0) / total, 2),
    percentiles: { p1: percentile(0.01), p5: percentile(0.05), p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) },
    clippedHighPct: share(value => value >= 254),
    clippedLowPct: share(value => value <= 1),
  };
}

/**
 * Signal-to-noise ratio of a flat region. A plane is fitted per channel and removed, so a
 * linear illumination gradient is not counted as noise; SNR is 20·log10(mean/σ) on the
 * linearised signal. σ is also reported in 8-bit code values for readers without the linear scale.
 */
export function measureSnr(image, { roi } = {}) {
  const img = normalizeImage(image);
  const region = normalizeRoi(roi, img);
  const { x, y, width, height } = region;
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / 60000)));
  const xs = [];
  for (let px = 0; px < width; px += step) xs.push((px + 0.5 - width / 2) / width);
  const ys = [];
  for (let py = 0; py < height; py += step) ys.push((py + 0.5 - height / 2) / height);
  const nx = xs.length;
  const ny = ys.length;
  const count = nx * ny;
  if (count < 64) throw new Error('roi_too_small');
  const sum = values => values.reduce((total, value) => total + value, 0);
  const sxx = sum(xs.map(v => v * v)) * ny;
  const syy = sum(ys.map(v => v * v)) * nx;
  const sxy = sum(xs) * sum(ys);
  const sx = sum(xs) * ny;
  const sy = sum(ys) * nx;
  const channel = pick => {
    let sxv = 0;
    let syv = 0;
    let sv = 0;
    const values = new Float64Array(count);
    let k = 0;
    for (let j = 0; j < ny; j += 1) {
      for (let i = 0; i < nx; i += 1) {
        const value = pick(x + i * step, y + j * step);
        values[k] = value;
        sxv += xs[i] * value;
        syv += ys[j] * value;
        sv += value;
        k += 1;
      }
    }
    const [a, b, c] = solvePlane(sxx, sxy, sx, syy, sy, count, sxv, syv, sv);
    let residual = 0;
    k = 0;
    for (let j = 0; j < ny; j += 1) {
      for (let i = 0; i < nx; i += 1) {
        const diff = values[k] - (a * xs[i] + b * ys[j] + c);
        residual += diff * diff;
        k += 1;
      }
    }
    const sigma = Math.sqrt(residual / Math.max(1, count - 3));
    const meanLinear = c;
    // Slope of the sRGB transfer curve at the mean, used to express σ in code values.
    const slope = 255 * (meanLinear <= 0.0031308 ? 12.92 : (1.055 / 2.4) * Math.pow(Math.max(meanLinear, 1e-9), 1 / 2.4 - 1));
    return {
      meanLinear: round(meanLinear, 5),
      sigmaLinear: round(sigma, 6),
      sigma8Bit: round(sigma * slope, 3),
      snrDb: meanLinear > 0 && sigma > 0 ? round(20 * Math.log10(meanLinear / sigma), 2) : null,
    };
  };
  const linear = (px, py, c) => srgbChannelToLinear(img.data[(py * img.width + px) * img.stride + c]);
  return {
    roi: region,
    samples: count,
    texturePct: strongEdgeShare(img, region),
    r: channel((px, py) => linear(px, py, 0)),
    g: channel((px, py) => linear(px, py, 1)),
    b: channel((px, py) => linear(px, py, 2)),
    y: channel((px, py) => 0.2126729 * linear(px, py, 0) + 0.7151522 * linear(px, py, 1) + 0.072175 * linear(px, py, 2)),
  };
}

/** Least-squares plane through samples with normalised coordinates. */
function solvePlane(sxx, sxy, sx, syy, sy, n, sxv, syv, sv) {
  const m = [[sxx, sxy, sx, sxv], [sxy, syy, sy, syv], [sx, sy, n, sv]];
  for (let col = 0; col < 3; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < 3; row += 1) if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    if (Math.abs(m[col][col]) < 1e-18) throw new Error('degenerate_roi');
    for (let row = col + 1; row < 3; row += 1) {
      const factor = m[row][col] / m[col][col];
      for (let k = col; k < 4; k += 1) m[row][k] -= factor * m[col][k];
    }
  }
  const out = [0, 0, 0];
  for (let row = 2; row >= 0; row -= 1) {
    let value = m[row][3];
    for (let k = row + 1; k < 3; k += 1) value -= m[row][k] * out[k];
    out[row] = value / m[row][row];
  }
  return out;
}

/**
 * Slanted-edge modulation limit (ISO 12233 method with simplified binning): the edge direction
 * is fitted from the gradient field, pixels are binned by signed distance at `oversampling`
 * bins per pixel, and the windowed line spread function is transformed to the MTF.
 */
export function measureEdge(image, { roi, oversampling = 4 } = {}) {
  const img = normalizeImage(image);
  const region = normalizeRoi(roi, img);
  if (!(Number.isInteger(oversampling) && oversampling >= 2 && oversampling <= 16)) throw new Error('invalid_oversampling');
  const { x, y, width, height } = region;
  if (width < 24 || height < 24) return { ok: false, reason: 'roi_too_small', roi: region };
  const step = width * height > 260000 ? 2 : 1;
  const { data, stride } = img;
  const lum = (px, py) => {
    const o = (py * img.width + px) * stride;
    return 0.2126729 * srgbChannelToLinear(data[o]) + 0.7151522 * srgbChannelToLinear(data[o + 1]) + 0.072175 * srgbChannelToLinear(data[o + 2]);
  };
  const gw = Math.floor((width - 2) / step);
  const gh = Math.floor((height - 2) / step);
  const plane = new Float64Array(gw * gh);
  let maxLum = 0;
  for (let j = 0; j < gh; j += 1) {
    for (let i = 0; i < gw; i += 1) {
      const value = lum(x + 1 + i * step, y + 1 + j * step);
      plane[j * gw + i] = value;
      if (value > maxLum) maxLum = value;
    }
  }
  if (maxLum <= 0) return { ok: false, reason: 'dark_region', roi: region };
  const magnitude = new Float64Array(plane.length);
  let maxGrad = 0;
  for (let j = 1; j < gh - 1; j += 1) {
    for (let i = 1; i < gw - 1; i += 1) {
      const dx = (plane[j * gw + i + 1] - plane[j * gw + i - 1]) / 2;
      const dy = (plane[(j + 1) * gw + i] - plane[(j - 1) * gw + i]) / 2;
      const grad = Math.hypot(dx, dy);
      magnitude[j * gw + i] = grad;
      if (grad > maxGrad) maxGrad = grad;
    }
  }
  const fail = reason => ({ ok: false, reason, roi: region });
  if (maxGrad <= 0) return fail('edge_not_found');
  const threshold = 0.35 * maxGrad;
  let count = 0;
  let mx = 0;
  let my = 0;
  for (let j = 1; j < gh - 1; j += 1) {
    for (let i = 1; i < gw - 1; i += 1) {
      if (magnitude[j * gw + i] >= threshold) {
        mx += i;
        my += j;
        count += 1;
      }
    }
  }
  if (count < 24) return fail('edge_not_found');
  mx /= count;
  my /= count;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let j = 1; j < gh - 1; j += 1) {
    for (let i = 1; i < gw - 1; i += 1) {
      if (magnitude[j * gw + i] >= threshold) {
        sxx += (i - mx) ** 2;
        syy += (j - my) ** 2;
        sxy += (i - mx) * (j - my);
      }
    }
  }
  // The direction of largest variance runs along the edge.
  const phi = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const nx = -Math.sin(phi);
  const ny = Math.cos(phi);
  const axisAngle = Math.abs((((phi / DEG) % 90) + 90) % 90);
  const slant = Math.min(axisAngle, 90 - axisAngle);
  if (slant < 3 || slant > 87) return { ...fail('edge_not_slanted'), edgeAngleDeg: round(axisAngle, 2) };
  // Two edges inside one window would be blended into a spread function that describes neither of
  // them. Read along each axis, the strong gradients then form two groups with an almost empty
  // stretch between them; a single edge has its strong gradients in one place on both axes.
  {
    const xs = [];
    const ys = [];
    for (let j = 1; j < gh - 1; j += 1) {
      for (let i = 1; i < gw - 1; i += 1) {
        if (magnitude[j * gw + i] >= threshold) { xs.push(i * step); ys.push(j * step); }
      }
    }
    const split = values => {
      const sorted = [...values].sort((a, b) => a - b);
      const bin = 3;
      const counts = new Map();
      for (const value of values) { const key = Math.floor(value / bin); counts.set(key, (counts.get(key) ?? 0) + 1); }
      const peak = Math.max(...counts.values());
      let run = 0;
      let longest = 0;
      for (let key = Math.floor(sorted[Math.floor(sorted.length * 0.2)] / bin); key <= Math.floor(sorted[Math.floor(sorted.length * 0.8)] / bin); key += 1) {
        if ((counts.get(key) ?? 0) < peak * 0.1) { run += bin; longest = Math.max(longest, run); } else run = 0;
      }
      return longest >= 9;
    };
    if (split(xs) || split(ys)) return { ...fail('multiple_edges'), edgeAngleDeg: round(axisAngle, 2) };
  }
  const band = Math.min(14, Math.min(width, height) / 2 - 2);
  const bins = Math.round(2 * band * oversampling);
  const sums = new Float64Array(bins);
  const counts = new Uint32Array(bins);
  for (let j = 1; j < gh - 1; j += 1) {
    for (let i = 1; i < gw - 1; i += 1) {
      const distance = (nx * (i - mx) + ny * (j - my)) * step;
      if (Math.abs(distance) > band) continue;
      const bin = Math.min(bins - 1, Math.max(0, Math.floor((distance + band) * oversampling)));
      sums[bin] += plane[j * gw + i];
      counts[bin] += 1;
    }
  }
  const esf = [];
  for (let bin = 0; bin < bins; bin += 1) if (counts[bin] > 0) esf.push(sums[bin] / counts[bin]);
  const span = esf.length;
  if (span < 4 * oversampling) return fail('edge_too_close_to_roi_border');
  const tail = Math.max(3, Math.floor(span * 0.15));
  const low = median(esf.slice(0, tail));
  const high = median(esf.slice(span - tail));
  const contrast = Math.abs(high - low) / maxLum;
  if (contrast < 0.02) return fail('low_contrast');
  // Normalised as rising whichever side is bright: the sign of the spread function then carries no meaning.
  const rising = high >= low;
  const normal = esf.map(v => (rising ? v - low : low - v) / Math.abs(high - low));
  const lsf = new Float64Array(span - 1);
  let peak = 0;
  for (let i = 0; i < lsf.length; i += 1) {
    lsf[i] = normal[i + 1] - normal[i];
    if (Math.abs(lsf[i]) > Math.abs(lsf[peak])) peak = i;
  }
  // The window uses the full span available on both sides of the edge and stays flat over its
  // middle half, so a broad line spread function is measured rather than tapered away.
  let half = Math.min(peak, lsf.length - 1 - peak, Math.round(band * oversampling));
  if (half < 3 * oversampling) return fail('edge_too_close_to_roi_border');
  const length = 2 * half + 1;
  let fftLength = 1;
  while (fftLength < length * 16) fftLength *= 2;
  const re = new Float64Array(fftLength);
  const im = new Float64Array(fftLength);
  const flat = half / 2;
  for (let i = -half; i <= half; i += 1) {
    const taper = Math.abs(i) <= flat ? 1 : 0.5 * (1 + Math.cos((Math.PI * (Math.abs(i) - flat)) / (half - flat)));
    re[i + half] = lsf[peak + i] * taper;
  }
  // The edge is present when the windowed line spread function carries energy at all. It is judged
  // on the total and not on the first sample (a crisp edge has none there), and on its magnitude:
  // the sign only tells which side of the edge is bright.
  let windowed = 0;
  for (let i = 0; i < length; i += 1) windowed += re[i];
  if (!(Math.abs(windowed) > 0)) return fail('edge_not_found');
  fft(re, im);
  // Normalised by the size of the DC term: its sign only says which side of the edge is bright, and
  // a weak edge whose two transitions fall inside the window can leave it negative.
  const dc = Math.abs(re[0]);
  const mtfAt = k => Math.hypot(re[k], im[k]) / dc;
  let f50 = null;
  for (let k = 1; k < fftLength / 2; k += 1) {
    const f1 = (k * oversampling) / fftLength;
    if (f1 > 0.5) break;
    const m1 = mtfAt(k);
    if (m1 < 0.5) {
      const f0 = ((k - 1) * oversampling) / fftLength;
      f50 = f0 + (f1 - f0) * ((mtfAt(k - 1) - 0.5) / (mtfAt(k - 1) - m1));
      break;
    }
  }
  if (!(f50 >= 0 && f50 <= 0.5)) f50 = null;
  const cross = level => {
    for (let i = 1; i < normal.length; i += 1) {
      if (normal[i] >= level) return (i - 1 + (level - normal[i - 1]) / (normal[i] - normal[i - 1])) / oversampling;
    }
    return null;
  };
  const p10 = cross(0.1);
  const p90 = cross(0.9);
  const rise = p10 !== null && p90 !== null && p90 > p10 ? p90 - p10 : null;
  // A scene edge is only a usable sharpness measurement if it is a real, focused step: soft
  // illumination gradients and shadow boundaries are measured but flagged so they are not quoted.
  const weakReasons = [];
  if (contrast < 0.2) weakReasons.push('low_contrast');
  if (rise === null || rise > 4) weakReasons.push('broad_edge');
  return {
    ok: f50 !== null,
    ...(f50 === null ? { reason: 'mtf50_above_nyquist' } : {}),
    confidence: weakReasons.length ? 'weak' : 'usable',
    ...(weakReasons.length ? { weakReasons } : {}),
    roi: region,
    cyclesPerPixel: f50 === null ? null : round(f50, 4),
    nyquistFraction: f50 === null ? null : round(f50 / 0.5, 4),
    mtfAtNyquist: round(mtfAt(Math.round((0.5 * fftLength) / oversampling)), 4),
    edgeAngleDeg: round(axisAngle, 2),
    edgeDirection: rising ? 'dark_to_bright' : 'bright_to_dark',
    edgeContrast: round(contrast, 3),
    rise10to90Px: rise === null ? null : round(rise, 3),
    esfSamples: span,
  };
}

function median(values) {
  const sorted = Array.from(values).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Iterative radix-2 FFT, in place; the length must be a power of two. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let length = 2; length <= n; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    const wlR = Math.cos(angle);
    const wlI = Math.sin(angle);
    for (let start = 0; start < n; start += length) {
      let wR = 1;
      let wI = 0;
      for (let k = 0; k < length / 2; k += 1) {
        const evenR = re[start + k];
        const evenI = im[start + k];
        const oddR = re[start + k + length / 2];
        const oddI = im[start + k + length / 2];
        const vR = oddR * wR - oddI * wI;
        const vI = oddR * wI + oddI * wR;
        re[start + k] = evenR + vR;
        im[start + k] = evenI + vI;
        re[start + k + length / 2] = evenR - vR;
        im[start + k + length / 2] = evenI - vI;
        const nextR = wR * wlR - wI * wlI;
        wI = wR * wlI + wI * wlR;
        wR = nextR;
      }
    }
  }
}

/**
 * Luminance and colour uniformity over an n×n grid of zones. Only the inner half of each zone
 * is measured, so zone borders do not leak in. Meant for a uniformly lit, flat target.
 * `ratioPercent` is luminance relative to the centre zone; `deltaE2000ToCenter` is the colour
 * difference with the lightness term removed, so it isolates colour shading.
 */
export function measureUniformity(image, { zones = 3 } = {}) {
  const img = normalizeImage(image);
  if (!(Number.isInteger(zones) && zones >= 1 && zones <= 9 && zones % 2 === 1)) throw new Error('invalid_zones');
  const middle = (zones - 1) / 2;
  const label = (col, row) => {
    const c = col === middle ? 'C' : col === 0 ? 'L' : col === zones - 1 ? 'R' : `c${col}`;
    const r = row === middle ? 'C' : row === 0 ? 'T' : row === zones - 1 ? 'B' : `r${row}`;
    return `${r}${c}`;
  };
  const luminance = linear => 0.2126729 * linear[0] + 0.7151522 * linear[1] + 0.072175 * linear[2];
  const grid = [];
  for (let row = 0; row < zones; row += 1) {
    for (let col = 0; col < zones; col += 1) {
      const zoneWidth = img.width / zones;
      const zoneHeight = img.height / zones;
      const x0 = Math.round(col * zoneWidth + zoneWidth * 0.25);
      const x1 = Math.max(x0 + 1, Math.round(col * zoneWidth + zoneWidth * 0.75));
      const y0 = Math.round(row * zoneHeight + zoneHeight * 0.25);
      const y1 = Math.max(y0 + 1, Math.round(row * zoneHeight + zoneHeight * 0.75));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const o = (py * img.width + px) * img.stride;
          r += srgbChannelToLinear(img.data[o]);
          g += srgbChannelToLinear(img.data[o + 1]);
          b += srgbChannelToLinear(img.data[o + 2]);
          n += 1;
        }
      }
      const linear = [r / n, g / n, b / n];
      grid.push({ id: label(col, row), col, row, linear, luminance: luminance(linear), lab: linearRgbToLab(...linear) });
    }
  }
  const center = grid[middle * zones + middle];
  // Colour shading is reported with the lightness difference removed, so a pure luminance
  // falloff on a neutral target reads as 0.
  const sameLightness = (lab, L) => ({ L, a: lab.a, b: lab.b });
  for (const zone of grid) {
    zone.ratioPercent = center.luminance > 0 ? round((100 * zone.luminance) / center.luminance, 2) : null;
    zone.deltaE2000ToCenter = round(deltaE2000(sameLightness(center.lab, center.lab.L), sameLightness(zone.lab, center.lab.L)));
    zone.srgb = zone.linear.map(linearToSrgbChannel);
    zone.lab = roundLab(zone.lab);
  }
  for (const zone of grid) {
    delete zone.linear;
    delete zone.luminance;
  }
  const corners = grid.filter(z => (z.col === 0 || z.col === zones - 1) && (z.row === 0 || z.row === zones - 1));
  const edges = grid.filter(z => z !== center && !corners.includes(z));
  const ratios = grid.map(z => z.ratioPercent).filter(v => v !== null);
  const lowest = grid.find(z => z.ratioPercent === Math.min(...ratios));
  return {
    zones,
    centerSrgb: center.srgb,
    centerLab: center.lab,
    grid,
    cornerMeanRatioPercent: round(mean(corners.map(z => z.ratioPercent))),
    cornerMinRatioPercent: round(Math.min(...corners.map(z => z.ratioPercent))),
    edgeMeanRatioPercent: edges.length ? round(mean(edges.map(z => z.ratioPercent))) : null,
    lowestZone: { id: lowest.id, ratioPercent: lowest.ratioPercent },
    maxDeltaE2000ToCenter: round(Math.max(...grid.map(z => z.deltaE2000ToCenter))),
  };
}

export const MEASURE_KINDS = Object.freeze(['tone', 'neutral', 'snr', 'edge', 'chart']);

/** Validate a measurement request: per kind, a list of rectangular regions in source-image pixels. */
export function normalizeMeasureSpec(input) {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_measure');
  const spec = {};
  for (const [kind, value] of Object.entries(input)) {
    if (!MEASURE_KINDS.includes(kind)) throw new Error('invalid_measure');
    const list = kind === 'tone' && value === true ? [{ id: 'full' }] : value;
    if (!Array.isArray(list) || list.length > 8) throw new Error('invalid_measure');
    spec[kind] = list.map((item, index) => {
      if (item === undefined || item === null || typeof item !== 'object' || Array.isArray(item)) throw new Error('invalid_measure');
      const { id, x, y, width, height, ...rest } = item;
      if (Object.keys(rest).length || (id !== undefined && (typeof id !== 'string' || !id.trim() || id.length > 40))) throw new Error('invalid_measure');
      // An item without coordinates measures the whole image.
      const partial = [x, y, width, height].some(v => v !== undefined);
      if (partial && ![x, y, width, height].every(v => Number.isFinite(v) && v >= 0)) throw new Error('invalid_measure');
      if (partial && (width < 8 || height < 8)) throw new Error('invalid_measure');
      // A 24-patch chart needs room for six columns and four rows of patches.
      if (kind === 'chart' && partial && (width < 48 || height < 32)) throw new Error('invalid_measure');
      const region = partial ? { x, y, width, height } : {};
      return { id: id ?? `${kind}-${index + 1}`, roi: Object.keys(region).length ? region : undefined };
    });
  }
  if (!Object.keys(spec).length) throw new Error('invalid_measure');
  return spec;
}

/** Scale regions given in source-image pixels onto the image actually measured. */
export function scaleMeasureSpec(spec, scaleX, scaleY) {
  const scaled = {};
  for (const [kind, items] of Object.entries(spec)) {
    scaled[kind] = items.map(({ id, roi }) => ({
      id,
      ...(roi ? { roi: {
        x: roi.x * scaleX, y: roi.y * scaleY,
        width: Math.max(8, roi.width * scaleX), height: Math.max(8, roi.height * scaleY),
      } } : {}),
    }));
  }
  return scaled;
}

const MEASURE_DELTA = {
  tone: (before, after) => ({ meanLuma: round(after.meanLuma - before.meanLuma, 2), p50: after.percentiles.p50 - before.percentiles.p50,
    clippedHighPct: round(after.clippedHighPct - before.clippedHighPct, 2), clippedLowPct: round(after.clippedLowPct - before.clippedLowPct, 2) }),
  neutral: (before, after) => ({ castDeltaE2000: round(after.castDeltaE2000 - before.castDeltaE2000, 3), rgRatio: round(after.rgRatio - before.rgRatio, 4), bgRatio: round(after.bgRatio - before.bgRatio, 4) }),
  snr: (before, after) => ({ snrDb: round(after.y.snrDb - before.y.snrDb, 2), sigma8Bit: round(after.y.sigma8Bit - before.y.sigma8Bit, 3) }),
  edge: (before, after) => (before.ok && after.ok ? { cyclesPerPixel: round(after.cyclesPerPixel - before.cyclesPerPixel, 4), rise10to90Px: round(after.rise10to90Px - before.rise10to90Px, 3) } : {}),
  chart: (before, after) => ({ meanDeltaE2000: round(after.all.meanDeltaE2000 - before.all.meanDeltaE2000), maxDeltaE2000: round(after.all.maxDeltaE2000 - before.all.maxDeltaE2000) }),
};

/**
 * Colour accuracy of a 24-patch chart that fills the region: the rectangle's corners are the card's
 * corners, read from its top-left patch. Patch details stay compact so a receipt stays readable.
 */
export function measureChart(image, { roi } = {}) {
  const img = normalizeImage(image);
  const region = roi ? normalizeRoi(roi, img) : { x: 0, y: 0, width: img.width, height: img.height };
  if (region.width < 48 || region.height < 32) throw new Error('roi_too_small');
  const { x, y, width, height } = region;
  const full = measureColorAccuracy(img, { corners: [[x, y], [x + width, y], [x + width, y + height], [x, y + height]] });
  return {
    ...full,
    roi: region,
    patches: full.patches.map(({ index, name, meanSrgb, deltaE2000 }) => ({ index, name, meanSrgb, deltaE2000 })),
  };
}

/**
 * Guardrails for a tuning step: objective changes that count as getting worse, whatever the
 * tuning goal was. They are reported, never applied — a deliberate trade-off stays the caller's call.
 */
export function detectMeasureRegressions(items) {
  const regressions = [];
  const worse = (item, metric, label, before, after) => regressions.push({ kind: item.kind, id: item.id, metric, label, before, after });
  for (const item of items) {
    if (!item.ok) continue;
    const { before, after } = item;
    // A region carrying text or texture is no flat reference, so its numbers do not guard anything.
    if ((item.kind === 'neutral' || item.kind === 'snr') && (!isFlatReference(before) || !isFlatReference(after))) continue;
    if (item.kind === 'tone') {
      if (after.clippedHighPct - before.clippedHighPct > 1 && after.clippedHighPct > 1) worse(item, 'clippedHighPct', '高光裁切%', before.clippedHighPct, after.clippedHighPct);
      if (after.clippedLowPct - before.clippedLowPct > 2) worse(item, 'clippedLowPct', '暗部裁切%', before.clippedLowPct, after.clippedLowPct);
    } else if (item.kind === 'neutral') {
      if (after.castDeltaE2000 - before.castDeltaE2000 > 2 && after.castDeltaE2000 > 3) worse(item, 'castDeltaE2000', '中性灰偏色 ΔE2000', before.castDeltaE2000, after.castDeltaE2000);
    } else if (item.kind === 'snr') {
      // A loss only counts where noise is visible: above 40 dB a patch is clean by a wide margin,
      // and a drop there (codec jitter on a noiseless patch) changes nothing on screen.
      if (Number.isFinite(before.y.snrDb) && Number.isFinite(after.y.snrDb) && before.y.snrDb - after.y.snrDb > 3 && after.y.snrDb < 40) {
        worse(item, 'snrDb', '信噪比 dB', before.y.snrDb, after.y.snrDb);
      }
    } else if (item.kind === 'edge' && before.ok && after.ok && before.confidence === 'usable' && after.confidence === 'usable' && before.cyclesPerPixel > 0) {
      if ((before.cyclesPerPixel - after.cyclesPerPixel) / before.cyclesPerPixel > 0.2) worse(item, 'cyclesPerPixel', '锐度 MTF50 周期/像素', before.cyclesPerPixel, after.cyclesPerPixel);
    } else if (item.kind === 'chart') {
      if (after.all.meanDeltaE2000 - before.all.meanDeltaE2000 > 2 && after.all.meanDeltaE2000 > 5) worse(item, 'chartMeanDeltaE2000', '色卡色准 ΔE2000（均值）', before.all.meanDeltaE2000, after.all.meanDeltaE2000);
    }
  }
  return regressions;
}

const MEASURE_LIMIT_NOTES = Object.freeze({
  invalid_roi: '区域超出图像范围或不足 8×8 像素',
  roi_too_small: '区域太小，不足 24×24 像素',
  dark_region: '区域全黑，没有可测的信号',
  edge_not_found: '区域内没有找到明暗刀口',
  edge_not_slanted: '边缘与图像横轴或纵轴平行，不是斜边',
  edge_too_close_to_roi_border: '刀口离区域边界太近，两侧留白不足',
  low_contrast: '刀口明暗对比过低',
  mtf50_above_nyquist: '边缘已锐于这张图的奈奎斯特频率，测不出 MTF50',
  multiple_edges: '窗口里有多于一条边，把它们混在一起测不出任何一条；请把区域缩小到只含一条刀口',
  invalid_corners: '色卡区域无效，需要一个矩形',
  corners_outside_image: '色卡区域超出图像范围',
  patch_outside_image: '色卡的色块超出图像范围',
});
const WEAK_EDGE_NOTES = Object.freeze({ low_contrast: '对比度低', broad_edge: '边缘过宽或失焦' });

/** Say in words why an item cannot be quoted, so a caller relays the limit instead of a code. */
function describeMeasureLimit(item, size) {
  const dims = `输入图 ${size[0]}×${size[1]} 像素，坐标原点在左上角`;
  if (!item.ok) return `无法测量：${MEASURE_LIMIT_NOTES[item.reason] ?? item.reason}（${dims}）`;
  if (item.kind === 'neutral' || item.kind === 'snr') {
    const texture = Math.max(item.before.texturePct ?? 0, item.after.texturePct ?? 0);
    if (texture > FLAT_TEXTURE_PCT_LIMIT) {
      return `区域内有文字或纹理（强边缘像素占 ${texture}%），不是平坦区域，${item.kind === 'snr' ? '信噪比' : '偏色'}读数仅供参考`;
    }
  }
  if (item.kind === 'chart') {
    // The card's patches are supposed to differ from one another; only the sampling limit constrains it.
    const outside = Math.max(item.before.samplesOutsideImage ?? 0, item.after.samplesOutsideImage ?? 0);
    return outside ? `色卡有 ${outside} 个取样点落在图像外，色准读数仅供参考` : undefined;
  }
  if (item.kind !== 'edge') return undefined;
  const failed = ['before', 'after'].filter(when => !item[when].ok);
  if (failed.length) {
    const why = failed.map(when => MEASURE_LIMIT_NOTES[item[when].reason] ?? item[when].reason);
    const text = new Set(why).size === 1 ? why[0] : failed.map((when, index) => `${when === 'before' ? '调前' : '调后'}${why[index]}`).join('，');
    return `不可用作清晰度结论：${text}`;
  }
  const weak = [...new Set(['before', 'after'].flatMap(when => item[when].weakReasons ?? []))];
  if (weak.length) return `仅弱边缘（${weak.map(reason => WEAK_EDGE_NOTES[reason] ?? reason).join('、')}），数值仅供参考`;
  return undefined;
}

/** Measure the same regions before and after a tuning step and flag what got worse. */
export function compareMeasurements(beforeImage, afterImage, spec, { source } = {}) {
  const run = { tone: measureTone, neutral: measureNeutral, snr: measureSnr, edge: measureEdge, chart: measureChart };
  // Regions were given in source-image pixels, so a limit names that size rather than the render size.
  const size = source ? [source.width, source.height] : [beforeImage.width, beforeImage.height];
  const items = [];
  for (const kind of MEASURE_KINDS) {
    for (const { id, roi } of spec[kind] ?? []) {
      try {
        const before = run[kind](beforeImage, { roi });
        const after = run[kind](afterImage, { roi });
        const item = { kind, id, ok: true, ...(roi ? { roi: before.roi } : {}), before, after, delta: MEASURE_DELTA[kind](before, after) };
        const note = describeMeasureLimit(item, size);
        items.push(note ? { ...item, note } : item);
      } catch (error) {
        items.push({ kind, id, ok: false, reason: error.message, note: describeMeasureLimit({ ok: false, reason: error.message }, size) });
      }
    }
  }
  return { items, regressions: detectMeasureRegressions(items) };
}

/**
 * Starting points for accepting a tuned picture. Lighting and the scene decide what is
 * achievable, so every line can be replaced by the caller.
 */
export const DEFAULT_ACCEPTANCE = Object.freeze({
  castDeltaE2000: 2,
  snrDb: 30,
  edgeCyclesPerPixel: 0.25,
  chartMeanDeltaE2000: 5,
  clippedHighPct: 0.5,
  clippedLowPct: 0.5,
});
const ACCEPTANCE_RULES = {
  neutral: [{ metric: 'castDeltaE2000', label: '中性区偏色 ΔE2000', higherIsBetter: false, value: state => state.castDeltaE2000 }],
  snr: [{ metric: 'snrDb', label: '信噪比 dB', higherIsBetter: true, value: state => state.y?.snrDb }],
  edge: [{ metric: 'edgeCyclesPerPixel', label: '锐度 MTF50 周期/像素', higherIsBetter: true, value: state => state.ok ? state.cyclesPerPixel : undefined }],
  chart: [{ metric: 'chartMeanDeltaE2000', label: '色卡色准 ΔE2000（均值）', higherIsBetter: false, value: state => state.all?.meanDeltaE2000 }],
  tone: [
    { metric: 'clippedHighPct', label: '高光裁切 %', higherIsBetter: false, value: state => state.clippedHighPct },
    { metric: 'clippedLowPct', label: '暗部裁切 %', higherIsBetter: false, value: state => state.clippedLowPct },
  ],
};

/** Only the five acceptance numbers, each finite and not negative. */
export function normalizeAcceptance(input) {
  const out = {};
  if (input === undefined || input === null) return out;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_acceptance');
  for (const [key, value] of Object.entries(input)) {
    if (!(key in DEFAULT_ACCEPTANCE) || typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('invalid_acceptance');
    out[key] = value;
  }
  return out;
}

/**
 * Judge measured regions against acceptance lines. A row that cannot be judged (the region is
 * not flat, the edge is not usable, the measurement failed) has passed === null, so it is never
 * counted as a pass or a failure.
 */
export function judgeMeasurements(items, thresholds = {}) {
  const limit = { ...DEFAULT_ACCEPTANCE, ...normalizeAcceptance(thresholds) };
  const rows = [];
  for (const item of items) {
    for (const rule of ACCEPTANCE_RULES[item.kind] ?? []) {
      const judgeable = item.ok && !item.note && ['before', 'after'].every(when => rule.value(item[when]) !== undefined);
      const before = item.ok ? rule.value(item.before) : null;
      const after = item.ok ? rule.value(item.after) : null;
      rows.push({
        kind: item.kind,
        id: item.id,
        metric: rule.metric,
        label: rule.label,
        before,
        after,
        limit: limit[rule.metric],
        higherIsBetter: rule.higherIsBetter,
        passed: judgeable ? (rule.higherIsBetter ? after >= limit[rule.metric] : after <= limit[rule.metric]) : null,
      });
    }
  }
  return rows;
}

/**
 * Whether a spatial colour correction is worth keeping. `patches` carry each neutral patch's cast
 * with the global correction alone (`before`) and with the spatial correction added (`after`); a
 * patch that could not be measured counts against it. Kept when the worst patch improves and no
 * patch ends clearly worse than it was.
 */
export function acceptSpatialCorrection(patches) {
  if (!patches.length) return false;
  const before = patches.map(item => item.before);
  const after = patches.map(item => item.after);
  if (after.some(value => !Number.isFinite(value))) return false;
  return Math.max(...after) < Math.max(...before) && !patches.some(item => item.after > item.before + 0.5);
}

/** passed when every judgeable row passes, failed when one does not, unjudged when none can be judged. */
export function verdictOf(rows) {
  const judgeable = rows.filter(row => row.passed !== null);
  if (!judgeable.length) return 'unjudged';
  return judgeable.every(row => row.passed) ? 'passed' : 'failed';
}

/** The verdict together with how many rows stand on each side, so nobody has to count the rows. */
export function summarizeAcceptance(rows) {
  const count = value => rows.filter(row => row.passed === value).length;
  return { verdict: verdictOf(rows), counts: { passed: count(true), failed: count(false), unjudged: count(null) } };
}

export function measureImageQuality(image, { chart, snr = [], edge = [], neutral = [], tone = [], uniformity } = {}) {
  const img = normalizeImage(image);
  const safe = (label, run) => {
    try {
      return { id: label, ...run() };
    } catch (error) {
      return { id: label, ok: false, reason: error.message };
    }
  };
  const list = value => (Array.isArray(value) ? value : [value]).filter(Boolean);
  return {
    schema: 'rdk.vision-iq-report.v1',
    dimensions: [img.width, img.height],
    basis: 'uncalibrated 8-bit sRGB input; no black level, OECF or sensor metadata applied',
    colorAccuracy: chart ? safe('chart', () => ({ ok: true, ...measureColorAccuracy(img, chart) })) : null,
    snr: list(snr).map(item => safe(item.id ?? 'roi', () => ({ ok: true, ...measureSnr(img, { roi: item.roi }) }))),
    edge: list(edge).map(item => safe(item.id ?? 'roi', () => measureEdge(img, { roi: item.roi, oversampling: item.oversampling }))),
    uniformity: uniformity ? safe('uniformity', () => ({ ok: true, ...measureUniformity(img, uniformity) })) : null,
    neutral: list(neutral).map(item => safe(item.id ?? 'roi', () => ({ ok: true, ...measureNeutral(img, { roi: item.roi }) }))),
    tone: list(tone).map(item => safe(item.id ?? 'roi', () => ({ ok: true, ...measureTone(img, { roi: item.roi }) }))),
  };
}

const round = (value, digits = 3) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : null);
const roundLab = lab => ({ L: round(lab.L, 4), a: round(lab.a, 4), b: round(lab.b, 4) });
const mean = values => values.reduce((total, value) => total + value, 0) / values.length;
