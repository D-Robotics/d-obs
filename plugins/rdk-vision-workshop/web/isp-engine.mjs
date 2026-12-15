/**
 * Isomorphic Zero-Dependency Linear-Light 10-Parameter ISP Engine,
 * Bayer RAW Demosaic Pipeline, Objective Image Analyzer & 2-Pass Auto-ISP Solver.
 *
 * Runs identically in both Browser Canvas (ES Module) and Node.js MCP Server so
 * AI chat renders and live Practice Lab sliders achieve bit-exact parity with
 * zero Python / Pillow / native-addon requirements.
 */

export const DEFAULT_ISP_PARAMS = Object.freeze({
  exposureEv: 0,
  shadows: 0,
  highlights: 0,
  gamma: 1,
  brightness: 0,
  contrast: 1,
  saturation: 1,
  wbShift: 0,
  // Second white-balance axis next to the colour temperature: magenta (negative) to green (positive).
  wbTint: 0,
  denoise: 0,
  sharpness: 0,
});

export const ISP_PARAM_BOUNDS = Object.freeze({
  exposureEv: [-2, 2],
  shadows: [-100, 100],
  highlights: [-100, 100],
  gamma: [0.55, 1.45],
  brightness: [-60, 60],
  contrast: [0.5, 1.8],
  saturation: [0, 2],
  wbShift: [-50, 50],
  wbTint: [-50, 50],
  denoise: [0, 1],
  sharpness: [0, 2],
});

export const ISP_PARAM_STEPS = Object.freeze({
  exposureEv: 0.05,
  shadows: 1,
  highlights: 1,
  gamma: 0.05,
  brightness: 1,
  contrast: 0.05,
  saturation: 0.05,
  // Half steps: with integer steps a solved neutral region keeps a cast of about ΔE2000 0.5.
  wbShift: 0.5,
  wbTint: 0.5,
  denoise: 0.05,
  sharpness: 0.05,
});

export const ISP_PARAM_KEYS = Object.freeze(Object.keys(DEFAULT_ISP_PARAMS));

// 8-bit code values; a flat-patch noise estimate at or below this is not visible on screen.
export const NOISE_VISIBLE_THRESHOLD = 4.2;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clampByte = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0);

// Exact IEC 61966-2-1 sRGB <-> Linear RGB lookup tables
const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const LINEAR_LUT_SIZE = 4096;
const LINEAR_TO_SRGB = new Uint8Array(LINEAR_LUT_SIZE + 1);
for (let i = 0; i <= LINEAR_LUT_SIZE; i++) {
  const lin = i / LINEAR_LUT_SIZE;
  const s = lin <= 0.0031308 ? 12.92 * lin : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
  LINEAR_TO_SRGB[i] = clampByte(s * 255);
}

function linearToSrgbFloat(lin) {
  if (lin <= 0) return 0;
  if (lin >= 1) return 1;
  return lin <= 0.0031308 ? 12.92 * lin : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
}

function quantizeParam(key, raw) {
  const [lo, hi] = ISP_PARAM_BOUNDS[key];
  const step = ISP_PARAM_STEPS[key];
  const clamped = clamp(Number(raw), lo, hi);
  if (!Number.isFinite(clamped)) return DEFAULT_ISP_PARAMS[key];
  const snapped = Math.round(clamped / step) * step;
  return Number(clamp(snapped, lo, hi).toFixed(step < 1 ? 2 : 0));
}

export function normalizeIspParams(input = {}, base = DEFAULT_ISP_PARAMS) {
  const out = {};
  for (const key of ISP_PARAM_KEYS) {
    const raw = input && Object.hasOwn(input, key) && input[key] !== undefined && input[key] !== null
      ? input[key]
      : (base && Object.hasOwn(base, key) ? base[key] : DEFAULT_ISP_PARAMS[key]);
    out[key] = quantizeParam(key, raw);
  }
  return out;
}

export function applyIspDelta(baseParams, delta = {}) {
  const base = normalizeIspParams(baseParams);
  const out = { ...base };
  for (const key of ISP_PARAM_KEYS) {
    if (delta && Object.hasOwn(delta, key) && Number.isFinite(Number(delta[key]))) {
      out[key] = quantizeParam(key, base[key] + Number(delta[key]));
    }
  }
  return out;
}

const formatSigned = value => (value > 0 ? '+' : '') + (Number.isInteger(value) ? value : value.toFixed(1));

/** Whether a goal asks for a white-balance or colour-cast correction. */
export const isNeutralWbGoal = goal => /白平衡|偏色|偏黄|偏暖|偏冷|偏蓝|还原白|中性白|white balance|wb|cast|yellow|warm|cool/i.test(String(goal ?? ''));

/**
 * White balance that makes a region neutral. `rgRatio` and `bgRatio` are the region's linear
 * R/G and B/G. The two axes are solved in closed form, so no search is needed; a cast beyond
 * an axis' range is clamped and reported as such.
 */
export function solveNeutralWb({ rgRatio, bgRatio }) {
  const needR = -Math.log2(Math.max(1e-6, rgRatio));
  const needB = -Math.log2(Math.max(1e-6, bgRatio));
  const temperature = (needR - needB) / 2.06;
  const tint = 0.88 * temperature - needR;
  return {
    wbShift: clamp(Math.round(temperature * 100) / 2, -50, 50),
    wbTint: clamp(Math.round(tint * 100) / 2, -50, 50),
    clamped: Math.abs(temperature) > 1 || Math.abs(tint) > 1,
  };
}

export function formatIspParamSummary(p) {
  const n = normalizeIspParams(p);
  const parts = [];
  if (Math.abs(n.exposureEv) > 1e-6) parts.push((n.exposureEv > 0 ? '+' : '') + n.exposureEv.toFixed(1) + 'EV');
  if (Math.abs(n.shadows) >= 1) parts.push('暗部' + (n.shadows > 0 ? '+' : '') + Math.round(n.shadows));
  if (Math.abs(n.highlights) >= 1) parts.push('高光' + (n.highlights > 0 ? '+' : '') + Math.round(n.highlights));
  if (Math.abs(n.gamma - 1) > 1e-6) parts.push('γ' + n.gamma.toFixed(2));
  if (Math.abs(n.brightness) >= 1) parts.push('亮' + (n.brightness > 0 ? '+' : '') + Math.round(n.brightness));
  if (Math.abs(n.contrast - 1) > 1e-6) parts.push('对比' + n.contrast.toFixed(2));
  if (Math.abs(n.saturation - 1) > 1e-6) parts.push('饱和' + n.saturation.toFixed(2));
  if (Math.abs(n.wbShift) >= 0.5) parts.push('色温' + formatSigned(n.wbShift));
  if (Math.abs(n.wbTint) >= 0.5) parts.push('色调' + formatSigned(n.wbTint));
  if (n.denoise > 1e-6) parts.push('降噪' + n.denoise.toFixed(2));
  if (n.sharpness > 1e-6) parts.push('锐度' + n.sharpness.toFixed(2));
  return parts.length ? parts.join(' ') : '原始未调';
}

// Fast separable box blur for smooth local luminance guide (WDR / LTM)
function boxBlur1D(src, dst, width, height, radius, horizontal) {
  const win = radius * 2 + 1;
  const inv = 1 / win;
  if (horizontal) {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      let acc = src[row] * (radius + 1);
      for (let k = 1; k <= radius; k++) acc += src[row + Math.min(width - 1, k)];
      for (let x = 0; x < width; x++) {
        dst[row + x] = acc * inv;
        const removeIdx = Math.max(0, x - radius);
        const addIdx = Math.min(width - 1, x + radius + 1);
        acc += src[row + addIdx] - src[row + removeIdx];
      }
    }
  } else {
    for (let x = 0; x < width; x++) {
      let acc = src[x] * (radius + 1);
      for (let k = 1; k <= radius; k++) acc += src[Math.min(height - 1, k) * width + x];
      for (let y = 0; y < height; y++) {
        dst[y * width + x] = acc * inv;
        const removeIdx = Math.max(0, y - radius);
        const addIdx = Math.min(height - 1, y + radius + 1);
        acc += src[addIdx * width + x] - src[removeIdx * width + x];
      }
    }
  }
}

function smoothLuminanceMap(luma, width, height) {
  const n = width * height;
  const r = Math.max(4, Math.min(28, Math.round(Math.min(width, height) / 22)));
  const tmp = new Float32Array(n);
  const out = new Float32Array(n);
  boxBlur1D(luma, tmp, width, height, r, true);
  boxBlur1D(tmp, out, width, height, r, false);
  // Second pass approximates Gaussian blur cleanly without halos
  boxBlur1D(out, tmp, width, height, r, true);
  boxBlur1D(tmp, out, width, height, r, false);
  return out;
}

/**
 * Core Linear-Light 10-Parameter ISP Pixel Pipeline.
 * Accepts interleaved RGB (stride=3) or RGBA (stride=4) Uint8Array / Uint8ClampedArray.
 * Returns same layout buffer.
 */
// Log2 gain a spatial colour correction may reach at any point of the frame (about ±25%).
export const COLOR_SHADING_GAIN_LOG2_LIMIT = 0.32;

/**
 * A spatial colour correction held by its neutral patches: each carries its position in the frame
 * and the log2 gain red and blue still need there after the global correction. Between patches the
 * gain is a distance-weighted average, so every patch gets exactly its own correction, nothing
 * overshoots the range of the patches, and the influence of a patch falls off with distance. This
 * is interpolated from the picture's own neutral patches, not a lens shading calibration.
 */
export function normalizeColorShading(input) {
  const valid = input && typeof input === 'object' && Array.isArray(input.patches) && input.patches.length >= 1 && input.patches.length <= 8 &&
    input.patches.every(item => item && typeof item === 'object' && [item.u, item.v, item.logR, item.logB].every(Number.isFinite) &&
      Math.abs(item.u) <= 0.5 && Math.abs(item.v) <= 0.5 && Math.abs(item.logR) <= COLOR_SHADING_GAIN_LOG2_LIMIT && Math.abs(item.logB) <= COLOR_SHADING_GAIN_LOG2_LIMIT);
  if (!valid) return null;
  return { patches: input.patches.map(item => ({ u: item.u, v: item.v, logR: item.logR, logB: item.logB })) };
}

/** `samples` are `{ u, v, logR, logB }` with u, v in [-0.5, 0.5]; the gains are bounded, never refused. */
export function buildColorShading(samples) {
  const patches = [];
  for (const { u, v, logR, logB } of samples) {
    const clamp = value => Math.max(-COLOR_SHADING_GAIN_LOG2_LIMIT, Math.min(COLOR_SHADING_GAIN_LOG2_LIMIT, value));
    // Two patches at almost the same place are one correction, the stronger one.
    const same = patches.find(item => Math.hypot(item.u - u, item.v - v) < 0.02);
    if (same) {
      if (Math.abs(logR) + Math.abs(logB) > Math.abs(same.logR) + Math.abs(same.logB)) Object.assign(same, { logR: clamp(logR), logB: clamp(logB) });
    } else patches.push({ u, v, logR: clamp(logR), logB: clamp(logB) });
  }
  const gains = patches.flatMap(item => [item.logR, item.logB]);
  return { patches, gainLog2: { min: Math.min(...gains), max: Math.max(...gains) }, limited: gains.some(value => Math.abs(value) >= COLOR_SHADING_GAIN_LOG2_LIMIT) };
}

/**
 * The red and blue gain the spatial correction applies across the frame, on a coarse grid, as log2
 * values: what a heatmap of the correction shows. Same interpolation as the pipeline itself.
 */
export function colorShadingGainMap(shading, cols = 48) {
  const shade = normalizeColorShading(shading);
  if (!shade) return null;
  const rows = Math.max(2, Math.round(cols / 2));
  const patches = shade.patches;
  const data = new Float32Array(cols * rows * 2);
  for (let y = 0; y < rows; y += 1) {
    const v = y / (rows - 1) - 0.5;
    for (let x = 0; x < cols; x += 1) {
      const u = x / (cols - 1) - 0.5;
      let sum = 0;
      let red = 0;
      let blue = 0;
      for (const patch of patches) {
        const weight = 1 / Math.max(1e-6, (u - patch.u) ** 2 + (v - patch.v) ** 2);
        sum += weight;
        red += weight * 2 ** patch.logR;
        blue += weight * 2 ** patch.logB;
      }
      const i = (y * cols + x) * 2;
      data[i] = Math.log2(red / sum);
      data[i + 1] = Math.log2(blue / sum);
    }
  }
  return { cols, rows, data, limit: COLOR_SHADING_GAIN_LOG2_LIMIT, patches: patches.map(({ u, v, logR, logB }) => ({ u, v, logR, logB })) };
}

export function applyIspPipeline(srcBytes, width, height, rawParams = {}, stride = 3, shading = undefined) {
  const p = normalizeIspParams(rawParams);
  const shade = shading ? normalizeColorShading(shading) : null;
  const count = width * height;
  const out = stride === 4 ? new Uint8ClampedArray(count * 4) : new Uint8Array(count * 3);

  const isIdentity =
    Math.abs(p.exposureEv) < 1e-6 &&
    Math.abs(p.shadows) < 1e-6 &&
    Math.abs(p.highlights) < 1e-6 &&
    Math.abs(p.gamma - 1) < 1e-6 &&
    Math.abs(p.brightness) < 1e-6 &&
    Math.abs(p.contrast - 1) < 1e-6 &&
    Math.abs(p.saturation - 1) < 1e-6 &&
    Math.abs(p.wbShift) < 1e-6 &&
    Math.abs(p.wbTint) < 1e-6 &&
    p.denoise < 1e-6 &&
    p.sharpness < 1e-6 &&
    !shade;

  if (isIdentity) {
    out.set(srcBytes);
    return out;
  }

  // Stage 1: sRGB -> Linear RGB + Linear Exposure + Linear White Balance
  const evGain = Math.pow(2, p.exposureEv);
  // Physical color temperature shift in linear light (spans full 2800K tungsten <-> 6500K daylight AWB!)
  const wbRatio = p.wbShift / 50; // -1..+1
  // The tint axis moves red and blue together against green, so the two axes reach any cast.
  const wbTintRatio = p.wbTint / 50; // -1..+1
  const rWbRaw = Math.pow(2, wbRatio * 0.88 - wbTintRatio);
  const bWbRaw = Math.pow(2, -wbRatio * 1.18 - wbTintRatio);
  const lumaNorm = 1 / (0.2126 * rWbRaw + 0.7152 + 0.0722 * bWbRaw);
  const rGain = evGain * rWbRaw * lumaNorm;
  const gGain = evGain * lumaNorm;
  const bGain = evGain * bWbRaw * lumaNorm;

  const linR = new Float32Array(count);
  const linG = new Float32Array(count);
  const linB = new Float32Array(count);
  const useWdr = Math.abs(p.shadows) >= 1 || Math.abs(p.highlights) >= 1;
  const lumaForWdr = useWdr ? new Float32Array(count) : null;

  // One squared-distance term per patch, split into a column part and a row part.
  let pixelR = null;
  let pixelB = null;
  if (shade) {
    const patches = shade.patches;
    const column = patches.map(item => Array.from({ length: width }, (_, x) => (width > 1 ? x / (width - 1) - 0.5 : 0) ** 2 - 2 * (width > 1 ? x / (width - 1) - 0.5 : 0) * item.u));
    const row = patches.map(item => Array.from({ length: height }, (_, y) => (height > 1 ? y / (height - 1) - 0.5 : 0) ** 2 - 2 * (height > 1 ? y / (height - 1) - 0.5 : 0) * item.v));
    const gainsR = patches.map(item => Math.pow(2, item.logR));
    const gainsB = patches.map(item => Math.pow(2, item.logB));
    pixelR = new Float32Array(count);
    pixelB = new Float32Array(count);
    let i = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1, i += 1) {
        let sum = 0;
        let red = 0;
        let blue = 0;
        for (let k = 0; k < patches.length; k += 1) {
          // The constant terms of the squared distance are left out: they only shift every weight alike.
          const weight = 1 / Math.max(1e-6, column[k][x] + row[k][y] + patches[k].u ** 2 + patches[k].v ** 2);
          sum += weight;
          red += weight * gainsR[k];
          blue += weight * gainsB[k];
        }
        pixelR[i] = red / sum;
        pixelB[i] = blue / sum;
      }
    }
  }

  for (let i = 0, o = 0; i < count; i++, o += stride) {
    const r = SRGB_TO_LINEAR[srcBytes[o]] * rGain * (pixelR ? pixelR[i] : 1);
    const g = SRGB_TO_LINEAR[srcBytes[o + 1]] * gGain;
    const b = SRGB_TO_LINEAR[srcBytes[o + 2]] * bGain * (pixelB ? pixelB[i] : 1);
    linR[i] = r;
    linG[i] = g;
    linB[i] = b;
    if (lumaForWdr) {
      // Soft perceptual log-like luminance guide for WDR mask
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      lumaForWdr[i] = y / (1 + y * 0.35);
    }
  }

  // Stage 2: Edge-preserving Perceptual Bilateral 2DNR (Chroma + Luma noise reduction before tone/sharpen!)
  if (p.denoise > 0.01 && width >= 3 && height >= 3) {
    const strength = p.denoise;
    // Perceptual-domain range sigma (gamma ~0.5) handles both dark shadows and midtones uniformly
    const sigmaP = 0.065 + 0.22 * strength;
    const inv2Sig2 = 1 / (2 * sigmaP * sigmaP);
    const lumaBlend = 0.68 * strength;
    const chromaBlend = 0.88 * strength;
    const dR = new Float32Array(linR);
    const dG = new Float32Array(linG);
    const dB = new Float32Array(linB);
    const pyPlane = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const y = 0.2126 * linR[i] + 0.7152 * linG[i] + 0.0722 * linB[i];
      pyPlane[i] = Math.sqrt(y > 0 ? y : 0);
    }

    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const idx = row + x;
        const cr = linR[idx];
        const cg = linG[idx];
        const cb = linB[idx];
        const cy = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
        const cpy = pyPlane[idx];
        let wSum = 1.0;
        let sR = cr, sG = cg, sB = cb, sY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const nRow = (y + dy) * width;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nIdx = nRow + x + dx;
            const diff = pyPlane[nIdx] - cpy;
            const spatial = (dx === 0 || dy === 0) ? 0.9 : 0.65;
            const w = spatial * Math.exp(-(diff * diff) * inv2Sig2);
            const nr = linR[nIdx];
            const ng = linG[nIdx];
            const nb = linB[nIdx];
            wSum += w;
            sR += nr * w;
            sG += ng * w;
            sB += nb * w;
            sY += (0.2126 * nr + 0.7152 * ng + 0.0722 * nb) * w;
          }
        }
        const avgR = sR / wSum, avgG = sG / wSum, avgB = sB / wSum, avgY = sY / wSum;
        const targetY = cy + (avgY - cy) * lumaBlend;
        const cR = (cr - cy) + ((avgR - avgY) - (cr - cy)) * chromaBlend;
        const cG = (cg - cy) + ((avgG - avgY) - (cg - cy)) * chromaBlend;
        const cB = (cb - cy) + ((avgB - avgY) - (cb - cy)) * chromaBlend;
        dR[idx] = Math.max(0, targetY + cR);
        dG[idx] = Math.max(0, targetY + cG);
        dB[idx] = Math.max(0, targetY + cB);
      }
    }
    linR.set(dR);
    linG.set(dG);
    linB.set(dB);
  }

  // Stage 3: Local Tone Mapping / WDR (Shadows & Highlights separation)
  if (useWdr && lumaForWdr) {
    const smoothY = smoothLuminanceMap(lumaForWdr, width, height);
    const shStrength = p.shadows / 100; // -1..+1
    const hiStrength = p.highlights / 100; // -1..+1
    for (let i = 0; i < count; i++) {
      const sy = clamp(smoothY[i], 0, 1.5);
      // Smooth shadow weight peaks for dark regions (sy < 0.35), vanishes in highlights
      const shadowMask = Math.pow(clamp(1 - sy * 2.2, 0, 1), 1.65);
      // Smooth highlight weight peaks for bright regions (sy > 0.45), vanishes in shadows
      const hiMask = Math.pow(clamp((sy - 0.38) / 0.72, 0, 1), 1.5);
      const gain = Math.pow(2, shStrength * 1.45 * shadowMask + hiStrength * 1.15 * hiMask);
      linR[i] *= gain;
      linG[i] *= gain;
      linB[i] *= gain;
    }
  }

  // Stage 4: Soft Highlight Roll-off (Filmic shoulder above 0.88 linear so HDR preserves sky detail)
  // + Linear Color Saturation + sRGB encode + Gamma/Brightness/Contrast
  const sat = p.saturation;
  const gamma = p.gamma;
  const brightOffset = p.brightness / 255;
  const contrast = p.contrast;
  const hasShoulder = p.exposureEv > 0.2 || p.highlights < -10 || p.shadows > 20;

  const srgbR = new Float32Array(count);
  const srgbG = new Float32Array(count);
  const srgbB = new Float32Array(count);

  const shoulder = (x) => {
    if (x <= 0) return 0;
    if (!hasShoulder || x <= 0.85) return x > 1 ? 1 : x;
    // Smooth Reinhard shoulder on [0.85, +inf) -> [0.85, 1.0)
    const excess = x - 0.85;
    return 0.85 + 0.15 * (excess / (excess + 0.15));
  };

  for (let i = 0; i < count; i++) {
    let r = linR[i];
    let g = linG[i];
    let b = linB[i];

    // Linear-light saturation (preserves hue accuracy far better than sRGB saturation)
    if (Math.abs(sat - 1) > 1e-6) {
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = Math.max(0, y + (r - y) * sat);
      g = Math.max(0, y + (g - y) * sat);
      b = Math.max(0, y + (b - y) * sat);
    }

    r = linearToSrgbFloat(shoulder(r));
    g = linearToSrgbFloat(shoulder(g));
    b = linearToSrgbFloat(shoulder(b));

    if (Math.abs(gamma - 1) > 1e-6) {
      r = Math.pow(r, gamma);
      g = Math.pow(g, gamma);
      b = Math.pow(b, gamma);
    }

    if (Math.abs(contrast - 1) > 1e-6 || Math.abs(brightOffset) > 1e-6) {
      r = clamp((r - 0.5) * contrast + 0.5 + brightOffset, 0, 1);
      g = clamp((g - 0.5) * contrast + 0.5 + brightOffset, 0, 1);
      b = clamp((b - 0.5) * contrast + 0.5 + brightOffset, 0, 1);
    }

    srgbR[i] = r * 255;
    srgbG[i] = g * 255;
    srgbB[i] = b * 255;
  }

  // Stage 5: Luma-only 3x3 Unsharp Mask (prevents color fringing!) with gentle halo clamp
  if (p.sharpness > 0.005 && width >= 3 && height >= 3) {
    const amount = p.sharpness;
    const maxDelta = amount > 1.35 ? 95 : 42; // allows intentional over-sharpen demo at sharpness=2.0 while protecting normal tuning
    const yPlane = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      yPlane[i] = 0.299 * srgbR[i] + 0.587 * srgbG[i] + 0.114 * srgbB[i];
    }

    for (let y = 0; y < height; y++) {
      const row = y * width;
      const borderY = y === 0 || y === height - 1;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        let delta = 0;
        if (!borderY && x > 0 && x < width - 1) {
          const blur = (
            yPlane[idx - width - 1] + 2 * yPlane[idx - width] + yPlane[idx - width + 1] +
            2 * yPlane[idx - 1] + 4 * yPlane[idx] + 2 * yPlane[idx + 1] +
            yPlane[idx + width - 1] + 2 * yPlane[idx + width] + yPlane[idx + width + 1]
          ) * 0.0625;
          const hp = yPlane[idx] - blur;
          // Coring threshold suppresses tiny noise amplification while sharpening real edges
          if (Math.abs(hp) > 1.2) {
            delta = clamp(hp * amount, -maxDelta, maxDelta);
          }
        }
        const o = idx * stride;
        out[o] = clampByte(srgbR[idx] + delta);
        out[o + 1] = clampByte(srgbG[idx] + delta);
        out[o + 2] = clampByte(srgbB[idx] + delta);
        if (stride === 4) out[o + 3] = srcBytes[o + 3];
      }
    }
  } else {
    for (let i = 0, o = 0; i < count; i++, o += stride) {
      out[o] = clampByte(srgbR[i]);
      out[o + 1] = clampByte(srgbG[i]);
      out[o + 2] = clampByte(srgbB[i]);
      if (stride === 4) out[o + 3] = srcBytes[o + 3];
    }
  }

  return out;
}

/**
 * Demosaic 8/10/12/16-bit Bayer RAW into sRGB 8-bit RGB buffer
 * (BLC subtraction -> Bilinear Demosaic -> sRGB encode) so real sensor RAW files
 * flow directly into the 11-parameter linear ISP pipeline.
 */
export function demosaicBayerRaw(rawBuffer, {
  width,
  height,
  pattern = 'RGGB',
  bitDepth = 10,
  blackLevel = 64,
} = {}) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 4 || h < 4) {
    throw new Error('isp_raw_invalid_dimensions');
  }
  const pat = String(pattern || 'RGGB').toUpperCase();
  if (!['RGGB', 'BGGR', 'GRBG', 'GBRG'].includes(pat)) {
    throw new Error('isp_raw_invalid_pattern');
  }
  const bits = Number(bitDepth) || 10;
  const bytes = rawBuffer instanceof Uint8Array ? rawBuffer : new Uint8Array(rawBuffer);
  const count = w * h;
  const is8Bit = bits <= 8 && bytes.length >= count && bytes.length < count * 2;
  if (!is8Bit && bytes.length < count * 2) {
    throw new Error('isp_raw_truncated');
  }

  const maxVal = (1 << bits) - 1;
  const blc = Array.isArray(blackLevel) ? blackLevel : [blackLevel, blackLevel, blackLevel, blackLevel];
  const plane = new Float32Array(count);
  const dv = is8Bit ? null : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Determine channel code per (y&1, x&1): 0=R, 1=Gr/Gb, 2=B
  const cellChar = (y, x) => pat[((y & 1) << 1) | (x & 1)];
  const blcIdx = (y, x) => ((y & 1) << 1) | (x & 1);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      const sample = is8Bit ? bytes[idx] : dv.getUint16(idx * 2, true);
      const bVal = Number(blc[blcIdx(y, x)]) || 0;
      const denom = Math.max(1, maxVal - bVal);
      plane[idx] = clamp((sample - bVal) / denom, 0, 1);
    }
  }

  const rgb = new Uint8Array(count * 3);
  const at = (y, x) => plane[clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)];

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ch = cellChar(y, x);
      let r, g, b;
      if (ch === 'R') {
        r = at(y, x);
        g = 0.25 * (at(y - 1, x) + at(y + 1, x) + at(y, x - 1) + at(y, x + 1));
        b = 0.25 * (at(y - 1, x - 1) + at(y - 1, x + 1) + at(y + 1, x - 1) + at(y + 1, x + 1));
      } else if (ch === 'B') {
        b = at(y, x);
        g = 0.25 * (at(y - 1, x) + at(y + 1, x) + at(y, x - 1) + at(y, x + 1));
        r = 0.25 * (at(y - 1, x - 1) + at(y - 1, x + 1) + at(y + 1, x - 1) + at(y + 1, x + 1));
      } else {
        // Green site: check whether horizontal neighbor is R or B
        g = at(y, x);
        const horizIsR = cellChar(y, x + 1) === 'R';
        if (horizIsR) {
          r = 0.5 * (at(y, x - 1) + at(y, x + 1));
          b = 0.5 * (at(y - 1, x) + at(y + 1, x));
        } else {
          b = 0.5 * (at(y, x - 1) + at(y, x + 1));
          r = 0.5 * (at(y - 1, x) + at(y + 1, x));
        }
      }
      const o = (y * w + x) * 3;
      rgb[o] = LINEAR_TO_SRGB[Math.round(clamp(r, 0, 1) * LINEAR_LUT_SIZE)];
      rgb[o + 1] = LINEAR_TO_SRGB[Math.round(clamp(g, 0, 1) * LINEAR_LUT_SIZE)];
      rgb[o + 2] = LINEAR_TO_SRGB[Math.round(clamp(b, 0, 1) * LINEAR_LUT_SIZE)];
    }
  }
  return { width: w, height: h, data: rgb };
}

/**
 * Full objective image quality analyzer (runs on RGB stride=3 or RGBA stride=4).
 */
export function analyzeIspImage(bytes, width, height, stride = 3) {
  const count = width * height;
  const histY = new Uint32Array(256);
  let sumR = 0, sumG = 0, sumB = 0, sumY = 0, sumY2 = 0, sumSat = 0;
  let dark = 0, clip = 0, hardClip = 0;
  // Bright-neutral pixels (Y in [95, 238]) give cleaner WB cast estimation than dark shadows
  let midR = 0, midG = 0, midB = 0, midCount = 0;

  const yPlane = new Float32Array(count);
  for (let i = 0, o = 0; i < count; i++, o += stride) {
    const r = bytes[o];
    const g = bytes[o + 1];
    const b = bytes[o + 2];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    yPlane[i] = y;
    const yb = clampByte(y);
    histY[yb]++;
    sumR += r;
    sumG += g;
    sumB += b;
    sumY += y;
    sumY2 += y * y;
    const mx = r >= g && r >= b ? r : g >= b ? g : b;
    const mn = r <= g && r <= b ? r : g <= b ? g : b;
    sumSat += mx - mn;
    if (y < 16) dark++;
    if (y > 248) clip++;
    if (y >= 254) hardClip++;
    if (y >= 85 && y <= 240) {
      midR += r;
      midG += g;
      midB += b;
      midCount++;
    }
  }

  // Percentiles p05, p50, p95
  const pct = (q) => {
    const target = Math.max(1, Math.round(count * q));
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += histY[v];
      if (acc >= target) return v;
    }
    return 255;
  };
  const p05Luma = pct(0.05);
  const medianLuma = pct(0.5);
  const p95Luma = pct(0.95);
  const meanLuma = sumY / count;
  const contrastStd = Math.sqrt(Math.max(0, sumY2 / count - meanLuma * meanLuma));
  const darkPct = (dark * 100) / count;
  const clipPct = (clip * 100) / count;
  const meanSat = sumSat / count;

  // Edge sharpness (Laplacian mean abs) + flat-patch noise estimate (MAD on low-gradient pixels)
  let lapSum = 0;
  let lapCount = 0;
  let flatNoiseSum = 0;
  let flatCount = 0;
  const stepY = height > 360 ? 2 : 1;
  const stepX = width > 480 ? 2 : 1;
  for (let y = 1; y < height - 1; y += stepY) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += stepX) {
      const idx = row + x;
      const c = yPlane[idx];
      const gx = Math.abs(yPlane[idx + 1] - yPlane[idx - 1]);
      const gy = Math.abs(yPlane[idx + width] - yPlane[idx - width]);
      const lap = Math.abs(4 * c - yPlane[idx - 1] - yPlane[idx + 1] - yPlane[idx - width] - yPlane[idx + width]);
      lapSum += lap;
      lapCount++;
      if (gx < 12 && gy < 12) {
        flatNoiseSum += lap * 0.25;
        flatCount++;
      }
    }
  }
  const edgeSharpness = lapCount ? lapSum / lapCount : 0;
  const noiseEstimate = flatCount ? flatNoiseSum / flatCount : 0;

  const chR = sumR / count;
  const chG = sumG / count;
  const chB = sumB / count;
  const wbR = midCount > count * 0.04 ? midR / midCount : chR;
  const wbG = midCount > count * 0.04 ? midG / midCount : chG;
  const wbB = midCount > count * 0.04 ? midB / midCount : chB;

  const hazeScore = clamp(
    (Math.max(0, p05Luma - 24) / 45) * 0.65 + (Math.max(0, 52 - contrastStd) / 36) * 0.35,
    0,
    1,
  );

  return {
    meanLuma: Number(meanLuma.toFixed(2)),
    medianLuma: Number(medianLuma.toFixed(1)),
    p05Luma,
    p95Luma,
    dynamicRange: p95Luma - p05Luma,
    contrastStd: Number(contrastStd.toFixed(2)),
    darkPct: Number(darkPct.toFixed(2)),
    clipPct: Number(clipPct.toFixed(2)),
    // Share of pixels already at/near pure white: their detail cannot be recovered on an 8-bit source.
    hardClipPct: Number(((hardClip * 100) / count).toFixed(2)),
    meanSat: Number(meanSat.toFixed(2)),
    edgeSharpness: Number(edgeSharpness.toFixed(2)),
    noiseEstimate: Number(noiseEstimate.toFixed(2)),
    channelMeans: [Number(chR.toFixed(1)), Number(chG.toFixed(1)), Number(chB.toFixed(1))],
    wbSampleMeans: [Number(wbR.toFixed(1)), Number(wbG.toFixed(1)), Number(wbB.toFixed(1))],
    wbCastIndex: Number((wbR - wbB).toFixed(1)),
    hazeScore: Number(hazeScore.toFixed(2)),
  };
}

/**
 * Parse relative natural-language tweak directives (Chinese / English) into bounded deltas.
 * Enables pure natural-language multi-turn refinement ("再冷一点、暗部再提一点、锐度降一点").
 */
export function parseRelativeGoalDelta(goalText = '') {
  const g = String(goalText || '').trim();
  if (!g) return {};
  const delta = {};
  const add = (k, v) => { delta[k] = (delta[k] || 0) + v; };

  // Exposure / brightness
  if (/再亮|更亮|亮一点|提亮一点|曝光高|brighter|lift exposure/i.test(g)) add('exposureEv', 0.25);
  if (/暗一点|再暗|压暗|降低曝光|曝光低|darker|dimmer/i.test(g)) add('exposureEv', -0.25);
  // Shadows / highlights
  if (/暗部再|阴影再|暗处再|提暗部|救暗|more shadow|lift shadow/i.test(g)) add('shadows', 25);
  if (/压暗部|黑位更实|暗部压|deeper black/i.test(g)) add('shadows', -20);
  if (/压高光|保高光|别过曝|不过曝|防过曝|高光压|protect highlight|recover highlight/i.test(g)) add('highlights', -35);
  if (/高光亮|提亮高光|brighter highlight/i.test(g)) add('highlights', 20);
  // White balance
  if (/再冷|更冷|冷一点|去黄|少点黄|偏冷|cooler|less yellow|less warm/i.test(g)) add('wbShift', -12);
  if (/再暖|更暖|暖一点|去蓝|少点蓝|偏暖|warmer|less blue|less cool/i.test(g)) add('wbShift', 12);
  // A magenta cast is corrected towards green, and the other way round.
  if (/品红|洋红|magenta/i.test(g)) add('wbTint', 12);
  if (/偏绿|太绿|发绿|去绿|压绿|减少绿|green cast|less green/i.test(g)) add('wbTint', -12);
  // Contrast / haze
  if (/去雾|去灰|更通透|反差大|对比度高|加对比|more contrast|dehaze|punchier/i.test(g)) {
    add('contrast', 0.15);
    add('brightness', -6);
  }
  if (/柔和|对比度低|减对比|发硬|softer contrast|less contrast/i.test(g)) add('contrast', -0.15);
  // Saturation
  if (/更鲜艳|色彩浓|加饱和|饱和度高|more vivid|more saturat/i.test(g)) add('saturation', 0.15);
  if (/淡一点|自然一点|别太艳|减饱和|饱和度低|less saturat|more natural/i.test(g)) add('saturation', -0.15);
  // Sharpness
  if (/更清晰|再清晰|清晰一点|更清楚|清楚一点|再锐|加锐|锐度高|锐度加|字更清|sharper|more sharp/i.test(g)) add('sharpness', 0.25);
  if (/别太锐|降锐|少锐|去白边|锐度低|锐度降|锐度减|锐度少|减锐|less sharp|softer edge/i.test(g)) add('sharpness', -0.30);
  // Denoise
  // "Do not amplify the noise" is a constraint on sharpening, not a request for noise reduction.
  const noiseConstraint = /(?:别|不要|不能|避免)(?:把)?(?:噪点|噪声|颗粒)(?:放大|变大|增多|加重)|(?:别|不要|不|避免)(?:把)?(?:噪点|噪声|颗粒)?(?:放大|增加|加重)|(?:不|别|不要)(?:放大|增加)(?:噪点|噪声|颗粒)/.test(g);
  if (!noiseConstraint && /降噪|噪点|颗粒|更干净|denoise|less noise|cleaner/i.test(g)) add('denoise', 0.25);
  if (/少降噪|保留纹理|less denoise/i.test(g)) add('denoise', -0.20);

  return delta;
}

// The exposure classes, the haze test and the colour cast are read from a frame's statistics
// alone. The solver and the report of an untouched original share them, so both say the same
// of the same picture.
export function classifyIspExposure(before) {
  const backlit = (before.darkPct >= 10 && (before.clipPct >= 1.5 || before.p95Luma >= 232)) ||
    (before.p95Luma >= 238 && before.p05Luma <= 20 && before.medianLuma < 95);
  const underexposed = !backlit && (before.darkPct > 18 ||
    (before.meanLuma < 96 && before.p95Luma < 190));
  const overexposed = before.meanLuma > 185 || before.clipPct > 12;
  return { backlit, underexposed, overexposed };
}

// Low saturation too: a colourful bright scene is never haze.
export function isHazyFrame(before) {
  return before.hazeScore >= 0.45 && before.p05Luma >= 34 && before.darkPct < 4 && before.meanSat < 48;
}

export function whiteBalanceCast(before) {
  const [wbR, wbG, wbB] = before.wbSampleMeans;
  const rbDiff = wbR - wbB;
  const rgRatio = wbR / Math.max(12, wbG);
  const bgRatio = wbB / Math.max(12, wbG);
  return {
    wbR, wbG, wbB, rbDiff,
    warm: rbDiff > 22 && rgRatio > 1.05 && bgRatio < 0.95,
    cool: rbDiff < -22 && bgRatio > 1.05 && rgRatio < 0.95,
  };
}

/** What is wrong with an untouched picture, in the solver's words, for the round that only shows it. */
export function describeIspOriginal(before) {
  const exposure = classifyIspExposure(before);
  const cast = whiteBalanceCast(before);
  const hazy = isHazyFrame(before);
  const softDetail = before.edgeSharpness < 6.0 && !exposure.overexposed;
  const noisy = before.noiseEstimate > NOISE_VISIBLE_THRESHOLD;
  const findings = [];
  if (exposure.backlit) findings.push('大光比逆光（暗部压黑且亮部接近裁切）');
  else if (exposure.underexposed) findings.push(`低照度欠曝（均亮 ${before.meanLuma}，暗部 ${before.darkPct}%）`);
  else if (exposure.overexposed) findings.push(`画面偏亮/过曝（均亮 ${before.meanLuma}，过曝 ${before.clipPct}%）`);
  if (hazy) findings.push(`雾感/黑位抬升（P05=${before.p05Luma}，标准差 ${before.contrastStd}）`);
  if (cast.warm) findings.push(`暖黄白平衡偏色（R-B=${cast.rbDiff.toFixed(1)}）`);
  else if (cast.cool) findings.push(`偏冷蓝白平衡偏色（R-B=${cast.rbDiff.toFixed(1)}）`);
  if (softDetail) findings.push(`细节偏软（边缘锐度 ${before.edgeSharpness}）`);
  if (noisy) findings.push(`暗部/平滑区噪点偏高（${before.noiseEstimate}）`);
  if (!findings.length) findings.push('曝光、白平衡与清晰度都在常见范围内，没有检出明显病灶');
  return {
    exposure: exposure.backlit ? 'backlit' : exposure.underexposed ? 'underexposed' : exposure.overexposed ? 'overexposed' : 'balanced',
    hazy,
    cast: cast.warm ? 'warm' : cast.cool ? 'cool' : null,
    softDetail,
    noisy,
    findings,
  };
}

/**
 * 2-Pass Closed-Loop Auto-ISP Diagnostic Solver.
 *
 * Pass 1: Diagnoses physical image faults from real pixel statistics + honors natural-language goal.
 * Pass 2: Re-measures the rendered candidate, refines it, and checks the actual returned pixels.
 */
export function solveAutoIsp(srcBytes, width, height, goalText = '', stride = 3, { neutral = null } = {}) {
  const goal = String(goalText || '').trim();
  const before = analyzeIspImage(srcBytes, width, height, stride);
  const p = { ...DEFAULT_ISP_PARAMS };
  const defects = [];

  const wantNoExtraClipping = /(?:白块|高光).{0,6}(?:不|别|避免)(?:再)?(?:溢出|过曝|裁切)|(?:避免|不要|防止)(?:高光)?(?:过曝|裁切)|(?:no|avoid) (?:highlight )?clipping/i.test(goal);
  const wantProtectHighlights = wantNoExtraClipping ||
    /不过曝|别过曝|防过曝|保高光|逆光|高光|highlight|hdr|wdr/i.test(goal);
  const wantLiftDarks = /提亮|抬升?(?:暗部|阴影)|救(?:亮|暗部)|欠曝|暗部太暗|压黑|看不清|lowlight|lift (?:the )?(?:shadows|darks)|brighten/i.test(goal);
  const wantNeutralWb = isNeutralWbGoal(goal);
  const wantDehaze = /去雾|去灰|雾感|画面发灰|dehaze|hazy|\bhaze\b/i.test(goal);
  const wantSharp = /更清晰|提高清晰|锐化|加锐|提锐|增强细节|sharpen|sharper|crisper/i.test(goal);
  const wantDenoise = /降噪|压噪|噪点|颗粒|干净|denoise|noise|clean/i.test(goal);
  const wantNatural = /自然|真实|克制|别太艳|不过饱和|别过饱和|natural|subtle/i.test(goal);
  const wantVivid = /鲜艳|艳丽|生动|vivid|colorful/i.test(goal);
  const wantKeepBrightness = /(?:亮度|曝光|明暗)(?:保持|不变|不动|不要[改动变]|别[改动变]|不[改动变])|保持(?:着|原样)?(?:整体|当前|原有|原来的|原样)?(?:的)?(?:亮度|曝光|明暗)|(?:不要|别|不许|不)(?:要)?(?:改|动|变|调整)(?:整体|当前|原有)?(?:的)?(?:亮度|曝光|明暗)|keep(?:ing)? (?:the )?(?:overall |original |current )?(?:brightness|exposure)|same (?:overall )?(?:brightness|exposure)|(?:without|no) changing (?:the )?(?:brightness|exposure)|don[’']t change (?:the )?(?:brightness|exposure)/i.test(goal);
  // A request for nothing but a correct colour cast is answered with nothing but white balance:
  // exposure, contrast, sharpness and noise reduction stay as they are. A request for overall
  // improvement, or one that names another correction, still runs the whole diagnosis.
  const wantsGeneralImprovement = /画质|观感|综合|全面|优化|润色|增强|改善|调一下|调优|自动调参|自动诊断|auto|enhance|improve|optimize/i.test(goal);
  const wantsOtherThanWb = wantsGeneralImprovement || wantDehaze || wantSharp || wantDenoise || wantLiftDarks || wantProtectHighlights || wantVivid;
  const wbUntouched = /(?:白平衡|偏色|色温|色调)[^，。；,.]{0,6}(?:不动|别动|不要动|不变|保持)/.test(goal);
  const wbOnlyWording = /(?:只|仅)(?:做|动|调|改|校正|修|修一下)?\s*(?:白平衡|色温|色调|偏色)|(?:其他|其余|别的)(?:的)?(?:参数|项)?(?:都|全|先)?(?:不动|别动|不要动|不要改|不变|保持|不要调(?:整)?|不调(?:整)?|别调(?:整)?|尽量少动)/.test(goal);

  // 1. Diagnose Backlight / High Dynamic Range vs Global Underexposure
  const { backlit: isBacklit, underexposed: isUnderexposed, overexposed: isOverexposed } = classifyIspExposure(before);

  if (isBacklit) {
    defects.push('大光比逆光（暗部压黑且亮部接近裁切）');
    p.exposureEv = -0.15;
    p.highlights = -62;
    p.shadows = 68;
    p.gamma = 0.80;
    p.contrast = 1.12;
    p.saturation = 1.12;
    p.denoise = 0.20;
    p.sharpness = 0.35;
  } else if (isUnderexposed) {
    defects.push(`低照度欠曝（均亮 ${before.meanLuma}，暗部 ${before.darkPct}%）`);
    const deficit = clamp((122 - before.meanLuma) / 72, 0.25, 1.35);
    p.exposureEv = clamp(0.45 + deficit * 0.72, 0.35, 1.35);
    p.shadows = clamp(Math.round(35 + deficit * 32), 25, 78);
    p.highlights = before.p95Luma > 205 || wantProtectHighlights ? -45 : -20;
    p.gamma = clamp(0.88 - deficit * 0.14, 0.68, 0.90);
    p.contrast = 1.12;
    p.saturation = wantNatural ? 1.08 : 1.18;
    p.denoise = clamp(0.18 + deficit * 0.24, 0.15, 0.48);
    p.sharpness = wantSharp || wantLiftDarks ? 0.50 : 0.35;
  } else if (isOverexposed) {
    defects.push(`画面偏亮/过曝（均亮 ${before.meanLuma}，过曝 ${before.clipPct}%）`);
    p.exposureEv = -0.55;
    p.highlights = -65;
    p.gamma = 1.12;
    p.contrast = 1.08;
  }

  // 2. Diagnose Haze / Lifted Black Floor (must have low saturation too — never confuse colorful bright scenes!)
  const isHazy = isHazyFrame(before);
  if (isHazy || wantDehaze) {
    if (isHazy) defects.push(`雾感/黑位抬升（P05=${before.p05Luma}，标准差 ${before.contrastStd}）${wantDehaze ? '' : '；未提去雾，仅做轻度去灰'}`);
    if (wantDehaze) {
      const hPow = isHazy ? clamp(before.hazeScore, 0.5, 1.0) : 0.65;
      p.brightness = Math.min(p.brightness, -Math.round(12 + hPow * 12));
      p.contrast = Math.max(p.contrast, 1.25 + hPow * 0.30);
      p.gamma = isUnderexposed ? p.gamma : Math.max(p.gamma, 1.12 + hPow * 0.10);
      p.saturation = Math.max(p.saturation, 1.25 + hPow * 0.18);
      p.sharpness = Math.max(p.sharpness, 0.45);
    } else {
      // "No dark pixels" alone also describes bright, evenly lit photos; without an explicit
      // dehaze request only a mild correction is safe.
      p.brightness = Math.min(p.brightness, -6);
      p.contrast = Math.max(p.contrast, 1.10);
      p.gamma = isUnderexposed ? p.gamma : Math.max(p.gamma, 1.04);
      p.saturation = Math.max(p.saturation, 1.06);
      p.sharpness = Math.max(p.sharpness, 0.30);
    }
  }

  // 3. Diagnose White Balance Color Cast (Warm / Cool) in linear ratio domain
  // A region declared neutral is the reference: white balance is solved from it instead of guessed.
  const anchored = neutral ? solveNeutralWb(neutral) : null;
  if (anchored) {
    p.wbShift = anchored.wbShift;
    p.wbTint = anchored.wbTint;
    defects.push(`以指定中性区为白平衡基准（色温 ${formatSigned(anchored.wbShift)}、色调 ${formatSigned(anchored.wbTint)}）${anchored.clamped ? '，超出可调范围，已取边界值' : ''}`);
  }
  const { wbR, wbG, wbB, rbDiff, warm: strongWarm, cool: strongCool } = whiteBalanceCast(before);
  if (!anchored && (strongWarm || (wantNeutralWb && rbDiff > 10))) {
    defects.push(`暖黄白平衡偏色（R-B=${rbDiff.toFixed(1)}）`);
    // Linear ratio ≈ (wbR/wbB)^2.2; wbShift linear span is 2^(2.06 * wbRatio)
    const linLog2 = 2.2 * Math.log2(Math.max(1.02, wbR / Math.max(12, wbB)));
    p.wbShift = clamp(-Math.round((linLog2 / 2.06) * 50), -46, -10);
    if (!isHazy && !isUnderexposed) {
      p.exposureEv = Math.max(p.exposureEv, 0.05);
      p.contrast = Math.max(p.contrast, 1.05);
      p.saturation = wantNatural ? 1.02 : 1.08;
    }
  } else if (!anchored && (strongCool || (wantNeutralWb && rbDiff < -10))) {
    defects.push(`偏冷蓝白平衡偏色（R-B=${rbDiff.toFixed(1)}）`);
    const linLog2 = 2.2 * Math.log2(Math.max(1.02, wbB / Math.max(12, wbR)));
    p.wbShift = clamp(Math.round((linLog2 / 2.06) * 50), 10, 46);
  }
  const onlyWhiteBalance = !wbUntouched && !wantsOtherThanWb && (wbOnlyWording || wantNeutralWb);
  if (onlyWhiteBalance) {
    for (const key of ISP_PARAM_KEYS) if (key !== 'wbShift' && key !== 'wbTint') p[key] = DEFAULT_ISP_PARAMS[key];
    defects.length = 0;
    defects.push(`只校正白平衡（色温 ${formatSigned(p.wbShift)}、色调 ${formatSigned(p.wbTint)}）：目标只要求校正偏色，曝光、对比度、锐度与降噪保持原样`);
  }

  // 4. Diagnose Soft Detail / Low Sharpness & High Noise
  if (!onlyWhiteBalance && before.edgeSharpness < 6.0 && !isOverexposed) {
    defects.push(`细节偏软（边缘锐度 ${before.edgeSharpness}）`);
    p.sharpness = Math.max(p.sharpness, wantSharp ? 1.05 : 0.65);
    p.contrast = Math.max(p.contrast, 1.12);
    p.saturation = Math.max(p.saturation, wantNatural ? 1.08 : 1.20);
  } else if (!onlyWhiteBalance && wantSharp) {
    defects.push('强化局部边缘清晰度（抑制过锐白边）');
    p.sharpness = Math.max(p.sharpness, 0.95);
    p.contrast = Math.max(p.contrast, 1.12);
  }
  if (!onlyWhiteBalance && (before.noiseEstimate > NOISE_VISIBLE_THRESHOLD || wantDenoise)) {
    if (before.noiseEstimate > NOISE_VISIBLE_THRESHOLD) defects.push(`暗部/平滑区噪点偏高（${before.noiseEstimate}）`);
    p.denoise = Math.max(p.denoise, wantDenoise ? 0.45 : 0.30);
  }

  // 5. Apply Natural-Language Goal Modifiers
  if (!onlyWhiteBalance) {
    if (wantProtectHighlights) {
      p.highlights = Math.min(p.highlights, -60);
      if (p.exposureEv > 0.70) p.exposureEv = 0.70;
    }
    if (wantLiftDarks && !isUnderexposed && !isBacklit) {
      p.shadows = Math.max(p.shadows, 42);
      p.exposureEv = Math.max(p.exposureEv, 0.35);
      p.gamma = Math.min(p.gamma, 0.85);
    }
    if (wantVivid) p.saturation = Math.max(p.saturation, 1.30);
    // A neutral reference means accurate colour is the goal: boosting saturation would scale the
    // very chroma the reference was used to remove, unless the goal asks for vivid colour.
    if (anchored && !wantVivid && p.saturation > 1) {
      p.saturation = 1;
      defects.push('以中性区为准时不提高饱和度（提高会把已校正的偏色重新放大）');
    }
    if (wantNatural && p.saturation > 1.15) p.saturation = 1.12;
    if (!defects.length) {
      defects.push('基础曝光均衡，执行轻度通透与细节微润');
      p.contrast = Math.max(p.contrast, 1.08);
      p.saturation = Math.max(p.saturation, 1.08);
      p.sharpness = Math.max(p.sharpness, 0.35);
    }
  }

  const pass1Params = normalizeIspParams(p);
  const pass1Rgb = applyIspPipeline(srcBytes, width, height, pass1Params, stride);
  const pass1Stats = analyzeIspImage(pass1Rgb, width, height, stride);

  // ── Pass 2: Closed-Loop Self-Check & Guardrail Refinement on Rendered Pixels ──
  const p2 = { ...pass1Params };
  const refinements = [];

  // Guard 1: Highlight clipping protection
  const clipAllowance = wantNoExtraClipping ? 0 : wantProtectHighlights ? 0.6 : 1.8;
  if (pass1Stats.clipPct > before.clipPct + clipAllowance && pass1Stats.clipPct > 1.2) {
    const excess = pass1Stats.clipPct - before.clipPct;
    p2.exposureEv = clamp(p2.exposureEv - Math.min(0.55, 0.20 + excess * 0.06), -1.5, 1.5);
    p2.highlights = clamp(p2.highlights - 28, -98, 0);
    refinements.push(`二轮防过曝修正：调后高光裁切 ${pass1Stats.clipPct}% 偏高，回退曝光并加强高光保护`);
  }

  // Guard 2: White balance overshoot damping
  if (!anchored && Math.abs(pass1Params.wbShift) >= 8) {
    const flippedSign = (before.wbCastIndex > 10 && pass1Stats.wbCastIndex < -12) ||
      (before.wbCastIndex < -10 && pass1Stats.wbCastIndex > 12);
    if (flippedSign) {
      p2.wbShift = Math.round(pass1Params.wbShift * 0.72);
      refinements.push(`二轮白平衡阻尼：避免色温矫枉过正（R-B ${pass1Stats.wbCastIndex}），将色温微调至 ${p2.wbShift}`);
    } else if (Math.abs(before.wbCastIndex) > 30 && Math.abs(pass1Stats.wbCastIndex) > 16 &&
               Math.sign(before.wbCastIndex) === Math.sign(pass1Stats.wbCastIndex)) {
      const nudge = Math.sign(pass1Params.wbShift) * Math.min(12, Math.round(Math.abs(pass1Stats.wbCastIndex) * 0.30));
      p2.wbShift = clamp(pass1Params.wbShift + nudge, -48, 48);
      refinements.push(`二轮白平衡补正：残留色偏 R-B=${pass1Stats.wbCastIndex}，继续向中性白收敛至 ${p2.wbShift}`);
    }
  }

  // Guard 3: Residual shadow darkness when highlight headroom remains
  if (!onlyWhiteBalance && (isUnderexposed || wantLiftDarks) && pass1Stats.meanLuma < 100 && pass1Stats.clipPct <= before.clipPct + 0.5) {
    p2.shadows = clamp(p2.shadows + 18, -100, 90);
    p2.exposureEv = clamp(p2.exposureEv + 0.15, -2, 1.5);
    refinements.push(`二轮暗部补亮：首轮均亮 ${pass1Stats.meanLuma} 仍有高光余量，继续抬升阴影与曝光`);
  }

  // Guard 4: Noise spike suppression after shadow lift
  if (pass1Stats.noiseEstimate > Math.max(4.5, before.noiseEstimate * 1.65)) {
    p2.denoise = clamp(p2.denoise + 0.20, 0, 0.75);
    p2.sharpness = clamp(p2.sharpness - 0.15, 0, 1.5);
    refinements.push(`二轮噪点抑制：提暗后平滑区噪点升至 ${pass1Stats.noiseEstimate}，补强 2DNR 降噪并收敛锐度`);
  }

  const clipLimit = before.clipPct + clipAllowance;
  const darkLimit = before.darkPct + (wantDehaze ? 6 : 3);
  // Capping noise at the source level only makes sense when that noise is actually visible;
  // on a clean source it would throttle the shadow lift and force heavy NR.
  const noiseVisible = before.noiseEstimate > NOISE_VISIBLE_THRESHOLD;
  const noiseLimit = wantDenoise && noiseVisible ? before.noiseEstimate : Math.max(4.5, before.noiseEstimate * 1.65);
  const respectsLimits = stats =>
    stats.clipPct <= clipLimit && stats.darkPct <= darkLimit && stats.noiseEstimate <= noiseLimit;
  const render = params => {
    const normalized = normalizeIspParams(params);
    const outputBytes = applyIspPipeline(srcBytes, width, height, normalized, stride);
    return { params: normalized, outputBytes, afterStats: analyzeIspImage(outputBytes, width, height, stride) };
  };
  const refined = normalizeIspParams(p2);

  // Guard 5: A goal that asks to keep the exposure pins the overall brightness to the source,
  // whatever the other corrections did to it.
  let refinedRender = null;
  if (wantKeepBrightness) {
    const [evLo, evHi] = ISP_PARAM_BOUNDS.exposureEv;
    const target = before.meanLuma;
    let ev = refined.exposureEv;
    const startLuma = render(refined).afterStats.meanLuma;
    let luma = startLuma;
    // The tone curve makes the response nonlinear, so each step is re-aimed with the slope measured on the previous one.
    let slope = luma * 0.3;
    for (let attempt = 0; attempt < 3 && luma > 1 && Math.abs(luma - target) > 1.5; attempt++) {
      const next = clamp(Math.round((ev + (target - luma) / (slope > 4 ? slope : luma * 0.3)) * 20) / 20, evLo, evHi);
      if (next === ev) break;
      const previous = { ev, luma };
      ev = next;
      luma = render({ ...refined, exposureEv: ev }).afterStats.meanLuma;
      if (Math.abs(luma - previous.luma) > 0.2) slope = (luma - previous.luma) / (ev - previous.ev);
    }
    if (ev !== refined.exposureEv) {
      refinements.push(`亮度锁定：目标要求亮度保持不变，曝光校正为 ${ev > 0 ? '+' : ''}${ev.toFixed(2)} EV，整幅均亮 ${startLuma} → ${luma}（调前 ${target}）`);
      refined.exposureEv = ev;
      refinedRender = render(refined);
    } else {
      // The request to hold the brightness is answered either way: here nothing had to be compensated.
      refinements.push(`亮度保持不变：校正后整幅均亮 ${luma}（调前 ${target}），不需要补偿曝光`);
    }
  }
  const changedInPass2 = ISP_PARAM_KEYS.some(key => refined[key] !== pass1Params[key]);
  let result = changedInPass2 ? (refinedRender ?? render(refined)) : {
    params: pass1Params, outputBytes: pass1Rgb, afterStats: pass1Stats,
  };
  let iterations = changedInPass2 ? 2 : 1;
  if (!respectsLimits(result.afterStats)) {
    const trials = [0.75, 0.5, 0.25, 0];
    const rejected = result.afterStats;
    refinements.push(`候选超过保护范围（高光裁切 ${rejected.clipPct}%／上限 ${clipLimit.toFixed(2)}%，死黑 ${rejected.darkPct}%／上限 ${darkLimit.toFixed(2)}%，平滑区噪声估计 ${rejected.noiseEstimate}／上限 ${noiseLimit.toFixed(2)}），逐步收敛调节幅度并复测`);
    result = { params: { ...DEFAULT_ISP_PARAMS }, outputBytes: srcBytes, afterStats: before };
    for (const strength of trials) {
      const params = Object.fromEntries(ISP_PARAM_KEYS.map(key =>
        [key, DEFAULT_ISP_PARAMS[key] + (refined[key] - DEFAULT_ISP_PARAMS[key]) * strength]));
      if (wantDenoise && noiseVisible) {
        params.sharpness = 0;
        params.denoise = 0.9;
      }
      const candidate = render(params);
      iterations++;
      if (respectsLimits(candidate.afterStats)) {
        result = candidate;
        break;
      }
    }
  }
  if (wantDenoise && noiseVisible && result.afterStats.noiseEstimate >= before.noiseEstimate) {
    refinements.push('平滑区噪声估计未下降，降噪目标未验证');
  }
  if (wantDenoise && !noiseVisible) {
    refinements.push(`原图平滑区噪声估计 ${before.noiseEstimate} 低于可见阈值 ${NOISE_VISIBLE_THRESHOLD}，降噪项无可见变化，未加重降噪或清零锐度`);
  }
  if (wantLiftDarks && result.afterStats.p05Luma <= before.p05Luma &&
      result.afterStats.darkPct >= before.darkPct) {
    refinements.push('暗部指标未改善，保留当前保护范围内的画面');
  }
  const changed = ISP_PARAM_KEYS.some(key => result.params[key] !== DEFAULT_ISP_PARAMS[key]);
  if (!changed) refinements.push('未选出通过保护条件的调参结果，保留原图');
  const checks = [];
  const after = result.afterStats;
  if (wantLiftDarks) checks.push({ goal: 'lift_shadows', met: after.darkPct < before.darkPct || after.p05Luma > before.p05Luma });
  if (wantProtectHighlights) checks.push({ goal: 'protect_highlights', met: after.clipPct <= clipLimit });
  if (wantDenoise) checks.push({ goal: 'reduce_noise', met: after.noiseEstimate < before.noiseEstimate || (!noiseVisible && after.noiseEstimate <= NOISE_VISIBLE_THRESHOLD) });
  if (wantNeutralWb) checks.push({ goal: 'reduce_color_cast', met: Math.abs(after.wbCastIndex) < Math.abs(before.wbCastIndex) });
  if (wantSharp) checks.push({ goal: 'improve_edge_detail', met: after.edgeSharpness > before.edgeSharpness });
  if (wantKeepBrightness) checks.push({ goal: 'keep_brightness', met: Math.abs(after.meanLuma - before.meanLuma) <= 2 });
  const tradeoffs = [];
  if (after.clipPct > before.clipPct) tradeoffs.push('increased_highlight_clipping');
  if (after.darkPct > before.darkPct) tradeoffs.push('increased_crushed_shadows');
  if (after.noiseEstimate > before.noiseEstimate && after.noiseEstimate > NOISE_VISIBLE_THRESHOLD) tradeoffs.push('increased_noise_estimate');
  const quality = {
    outcome: !changed ? 'kept_original' : tradeoffs.length || checks.some(check => !check.met)
      ? 'tradeoff' : checks.length ? 'checks_passed' : 'rendered',
    checks,
    tradeoffs,
    basis: 'image_statistics',
  };

  return {
    ...result,
    quality,
    beforeStats: before,
    pass1Stats,
    diagnosedDefects: defects,
    refinements,
    iterations,
  };
}

/**
 * Generate concise engineering diagnosis notes comparing before & after telemetry.
 */
export function buildIspDiagnosisNotes(before, after, params, autoMeta = null) {
  const notes = [];
  if (autoMeta?.diagnosedDefects?.length) {
    notes.push(`自动病灶诊断：${autoMeta.diagnosedDefects.join('；')}。`);
  }
  if (autoMeta?.refinements?.length) {
    notes.push(`出图复测：${autoMeta.refinements.join('；')}。`);
  }
  if (after.clipPct > before.clipPct + 2.5 && after.clipPct > 2.0) {
    notes.push(`高光过曝风险：>248 裁切占比由 ${before.clipPct}% 升至 ${after.clipPct}%，建议加强高光保护（highlights < 0）或回调曝光。`);
  } else if (after.clipPct < before.clipPct - 1.0 && before.clipPct > 0.2) {
    // On an 8-bit source this drop only means bright tones were pushed below 248.
    const hardShare = Number.isFinite(before.hardClipPct) ? Math.round((before.hardClipPct / before.clipPct) * 100) : 0;
    notes.push(`高光裁切由 ${before.clipPct}% 降至 ${after.clipPct}%：这是把亮部压到 248 以下的结果，离线 8 位图上不会找回已损失的细节（其中 ${hardShare}% 原已接近纯白 ≥254）。`);
  }
  if (after.darkPct < before.darkPct - 5.0) {
    notes.push(`暗部细节救回：死黑占比由 ${before.darkPct}% 降至 ${after.darkPct}%，均亮由 ${before.meanLuma} 升至 ${after.meanLuma}。`);
  }
  if (Math.abs(before.wbCastIndex) - Math.abs(after.wbCastIndex) > 12) {
    notes.push(`白平衡收敛：红蓝通道差由 ${before.wbCastIndex} 收敛到 ${after.wbCastIndex}（RGB 均值 [${after.channelMeans.join(', ')}]）。`);
  }
  if (params.sharpness >= 1.55) {
    notes.push(`过锐白边警告：当前锐度 ${params.sharpness.toFixed(2)} 偏高，请用 2.5× 放大镜核查黑白高反差边缘是否出现亮晕。`);
  } else if (after.edgeSharpness > before.edgeSharpness * 1.12 && params.sharpness > 0.1) {
    notes.push(`边缘锐度估计 ${before.edgeSharpness} → ${after.edgeSharpness}，平滑区噪声估计 ${before.noiseEstimate} → ${after.noiseEstimate}。`);
  }
  if (params.denoise >= 0.15 && before.noiseEstimate > NOISE_VISIBLE_THRESHOLD && after.noiseEstimate < before.noiseEstimate * 0.92) {
    notes.push(`降噪生效：平滑区噪点估计由 ${before.noiseEstimate} 降至 ${after.noiseEstimate}。`);
  } else if (params.denoise >= 0.15 && before.noiseEstimate <= NOISE_VISIBLE_THRESHOLD) {
    notes.push(`降噪无可见变化：原图平滑区噪点估计 ${before.noiseEstimate} 已低于可见阈值 ${NOISE_VISIBLE_THRESHOLD}。`);
  }
  if (!notes.length) {
    notes.push(`线性域 11 参数已更新（${formatIspParamSummary(params)}），均亮 ${before.meanLuma} → ${after.meanLuma}，动态范围 ${before.dynamicRange} → ${after.dynamicRange}。`);
  }
  return notes;
}

/**
 * Metrics that got visibly worse relative to the previously applied parameter set.
 * Pure reporting: an intentional trade-off stays visible to the caller instead of being vetoed.
 */
export function detectIspRegressions(previous, next) {
  if (!previous || !next) return [];
  const list = [];
  const add = (metric, label, regressed) => {
    if (regressed) list.push({ metric, label, previous: previous[metric], current: next[metric] });
  };
  add('wbCastIndex', '偏色指数', Math.abs(next.wbCastIndex) > Math.abs(previous.wbCastIndex) + 4);
  add('clipPct', '高光裁切%', next.clipPct > previous.clipPct + 1.5 && next.clipPct > 0.5);
  add('darkPct', '死黑占比%', next.darkPct > previous.darkPct + 4);
  add('edgeSharpness', '边缘锐度', previous.edgeSharpness >= 6 && next.edgeSharpness < previous.edgeSharpness * 0.85);
  add('noiseEstimate', '平滑区噪声估计', next.noiseEstimate > NOISE_VISIBLE_THRESHOLD && next.noiseEstimate > previous.noiseEstimate * 1.5);
  return list;
}

export function formatIspRegressions(regressions) {
  return (regressions ?? []).map(item => `${item.label} ${item.previous} → ${item.current}`).join('；');
}
