import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import {
  DEFAULT_ISP_PARAMS,
  ISP_PARAM_BOUNDS,
  ISP_PARAM_KEYS,
  analyzeIspImage,
  applyIspDelta,
  applyIspPipeline,
  isNeutralWbGoal,
  buildIspDiagnosisNotes,
  demosaicBayerRaw,
  detectIspRegressions,
  formatIspParamSummary,
  formatIspRegressions,
  buildColorShading,
  describeIspOriginal,
  normalizeColorShading,
  normalizeIspParams,
  parseRelativeGoalDelta,
  solveAutoIsp,
  solveNeutralWb,
} from '../web/isp-engine.mjs';
import {
  DEFAULT_ACCEPTANCE,
  acceptSpatialCorrection,
  compareMeasurements,
  isFlatReference,
  judgeMeasurements,
  measureNeutral,
  normalizeAcceptance,
  normalizeMeasureSpec,
  scaleMeasureSpec,
  summarizeAcceptance,
} from '../web/iq-metrics.mjs';
import { refineWithMeasurements } from '../web/isp-measured-tuning.mjs';
import {
  applyGammaRgb,
  composeCompareRgb,
  decodeImageAuto,
  decodeJpeg,
  decodePng,
  encodeJpeg,
  encodePng,
  resizeRgb,
} from './isp-codec.mjs';

const sceneCatalog = JSON.parse(readFileSync(new URL('../web/isp-example/scenes.json', import.meta.url), 'utf8')).scenes;
const sceneMap = new Map(sceneCatalog.map(item => [item.id, item]));
export const ISP_EXAMPLE_SCENES = sceneCatalog.map(item => item.id);

const baselineCache = new Map();
const renderedCache = new Map();

function isSameFile(a, b) {
  if (a === b) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function sceneImageUrl(scene, name) {
  const rel = scene.id === 'chart'
    ? '../web/isp-example/' + name + '.' + scene.ext
    : '../web/isp-example/' + scene.id + '/' + name + '.' + scene.ext;
  return new URL(rel, import.meta.url);
}

function loadBaseline(scene) {
  let cached = baselineCache.get(scene.id);
  if (cached) return cached;
  const raw = readFileSync(sceneImageUrl(scene, 'gamma-20'));
  const decoded = scene.ext === 'png' ? decodePng(raw) : decodeJpeg(raw);
  cached = { raw, decoded };
  baselineCache.set(scene.id, cached);
  return cached;
}

export function renderIspExampleAsset(pathname) {
  if (typeof pathname !== 'string' || pathname.includes('..') || !pathname.startsWith('/isp-example/')) return null;
  const match = /^\/isp-example\/(?:([a-z0-9_-]+)\/)?(gamma|compare)-(\d+)\.(png|jpg)$/.exec(pathname);
  if (!match) return null;
  const [, dirScene, kind, rawIdx, ext] = match;
  const sceneId = dirScene ?? 'chart';
  const scene = sceneMap.get(sceneId);
  if (!scene || scene.ext !== ext) return null;
  const index = Number(rawIdx);
  if (!Number.isInteger(index) || index < 11 || index > 29) return null;
  if (kind === 'compare' && index === 20) return null;

  const assetUrl = sceneImageUrl(scene, `${kind}-${index}`);
  if (existsSync(assetUrl)) {
    return [scene.mimeType, readFileSync(assetUrl)];
  }

  const cacheKey = `${scene.id}:${kind}:${index}`;
  const hit = renderedCache.get(cacheKey);
  if (hit) return [scene.mimeType, hit];

  const { raw, decoded } = loadBaseline(scene);
  let bytes;
  if (kind === 'gamma' && index === 20) {
    bytes = raw;
  } else {
    const gamma = index / 20;
    const adjusted = applyGammaRgb(decoded.data, gamma);
    if (kind === 'gamma') {
      bytes = scene.ext === 'png'
        ? encodePng(decoded.width, decoded.height, adjusted)
        : encodeJpeg(decoded.width, decoded.height, adjusted, 88);
    } else {
      const barHeight = scene.ext === 'png' ? 36 : 30;
      const cmp = composeCompareRgb(decoded.width, decoded.height, decoded.data, adjusted, {
        topLabel: 'BASELINE  GAMMA 1.00',
        bottomLabel: 'CANDIDATE  GAMMA ' + gamma.toFixed(2),
        barHeight,
      });
      bytes = scene.ext === 'png'
        ? encodePng(cmp.width, cmp.height, cmp.data)
        : encodeJpeg(cmp.width, cmp.height, cmp.data, 86);
    }
  }
  renderedCache.set(cacheKey, bytes);
  return [scene.mimeType, bytes];
}

export const ISP_EXAMPLE_PRESETS = [
  'auto',
  'recommended',
  'lowlight_rescue',
  'hdr_backlight',
  'dehaze',
  'cool_wb',
  'warm_wb',
  'sharp_detail',
  'denoise_clean',
  'over_sharpen_demo',
  'reset',
];

const NAMED_PRESETS = {
  lowlight_rescue: { exposureEv: 0.7, shadows: 52, highlights: -25, gamma: 0.72, brightness: 2, contrast: 1.10, saturation: 1.12, wbShift: 0, denoise: 0.30, sharpness: 0.40 },
  hdr_backlight: { exposureEv: -0.2, shadows: 68, highlights: -75, gamma: 0.80, brightness: 0, contrast: 1.10, saturation: 1.12, wbShift: 0, denoise: 0.20, sharpness: 0.35 },
  dehaze: { exposureEv: -0.1, shadows: 0, highlights: -10, gamma: 1.20, brightness: -18, contrast: 1.55, saturation: 1.45, wbShift: -4, denoise: 0.10, sharpness: 0.50 },
  cool_wb: { exposureEv: 0.1, shadows: 0, highlights: 0, gamma: 0.95, brightness: 0, contrast: 1.05, saturation: 1.10, wbShift: -36, denoise: 0, sharpness: 0.25 },
  warm_wb: { exposureEv: 0, shadows: 0, highlights: 0, gamma: 0.95, brightness: 0, contrast: 1.05, saturation: 1.10, wbShift: 24, denoise: 0, sharpness: 0.20 },
  sharp_detail: { exposureEv: 0, shadows: 0, highlights: 0, gamma: 0.95, brightness: 0, contrast: 1.15, saturation: 1.25, wbShift: 0, denoise: 0.10, sharpness: 1.10 },
  denoise_clean: { exposureEv: 0.2, shadows: 25, highlights: -10, gamma: 0.90, brightness: 0, contrast: 1.06, saturation: 1.08, wbShift: 0, denoise: 0.55, sharpness: 0.25 },
  over_sharpen_demo: { exposureEv: 0, shadows: 0, highlights: 0, gamma: 1.00, brightness: 0, contrast: 1.20, saturation: 1.30, wbShift: 0, denoise: 0, sharpness: 2.00 },
  reset: { ...DEFAULT_ISP_PARAMS },
};

const ALLOWED_KEYS = new Set([
  'action', 'mode', 'scene', 'imagePath', 'useWorkbenchImage', 'useLatestAttachment',
  'preset', 'goal', 'outputPath', 'compareOutputPath', 'view', 'inheritCurrent', 'delta', 'measure', 'parameters', 'thresholds', 'reportPath',
  'rawWidth', 'rawHeight', 'bayerPattern', 'bitDepth', 'blackLevel',
  ...ISP_PARAM_KEYS,
]);

const LAB_TRIGGER_KEYS = [
  'action', 'mode', 'imagePath', 'useWorkbenchImage', 'useLatestAttachment',
  'preset', 'goal', 'outputPath', 'inheritCurrent', 'delta', 'measure', 'parameters',
  'rawWidth', 'rawHeight', 'bayerPattern', 'bitDepth', 'blackLevel',
  'exposureEv', 'shadows', 'highlights', 'brightness', 'contrast',
  'saturation', 'wbShift', 'wbTint', 'denoise', 'sharpness',
];

const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.raw', '.bin']);
const ALLOWED_RAW_EXTS = new Set(['.raw', '.bin']);
const ALLOWED_OUTPUT_EXTS = new Set(['.jpg', '.jpeg', '.png']);
const MAX_LOCAL_IMAGE_BYTES = 32 * 1024 * 1024;
// The workbench page draws a picture at most this wide too, so both measure the same pixels.
const RENDER_MAX_WIDTH = 960;

function withHint(code, hint) {
  return Object.assign(new Error(code), { hint });
}

const PREVIEW_VIEWS = new Set(['compare', 'tuned', 'before']);

/** outputPath / compareOutputPath must be an absolute .jpg/.png path in an existing directory. */
function resolveOutputPath(value, label, extensions = ALLOWED_OUTPUT_EXTS) {
  const accepted = [...extensions].join('/');
  if (typeof value !== 'string' || !isAbsolute(value)) {
    throw withHint('invalid_arguments', `${label} 必须是绝对路径（${accepted}）。`);
  }
  const outExt = extname(value).toLowerCase();
  if (!extensions.has(outExt)) {
    throw withHint('invalid_arguments', `${label} 仅支持 ${accepted}。`);
  }
  if (!existsSync(dirname(value))) {
    throw withHint('invalid_arguments', `${label} 所在目录不存在：${dirname(value)}`);
  }
  if (existsSync(value) && lstatSync(value).isSymbolicLink()) {
    throw withHint('invalid_arguments', `${label} 不允许覆盖符号链接：${value}`);
  }
  return value;
}

function encodeExport(width, height, rgb, path, jpegQuality) {
  return extname(path).toLowerCase() === '.png'
    ? encodePng(width, height, rgb)
    : encodeJpeg(width, height, rgb, jpegQuality);
}

function readImage(scene, name, label) {
  const url = sceneImageUrl(scene, name);
  let bytes;
  if (existsSync(url)) {
    bytes = readFileSync(url);
  } else {
    const pathname = scene.id === 'chart'
      ? `/isp-example/${name}.${scene.ext}`
      : `/isp-example/${scene.id}/${name}.${scene.ext}`;
    const rendered = renderIspExampleAsset(pathname);
    if (!rendered) throw new Error('isp_example_asset_missing');
    bytes = rendered[1];
  }
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex'), label, mimeType: scene.mimeType };
}

/** Optional fallback decoder ONLY for exotic formats (WebP/BMP/Progressive JPEG) not covered by pure-JS SOF0/PNG. */
function decodeWithPythonFallback(srcPath) {
  const script = String.raw`
import io, json, sys
from PIL import Image, ImageOps
im = ImageOps.exif_transpose(Image.open(sys.argv[1])).convert("RGB")
w, h = im.size
if w > 960:
    nh = max(2, int(round(h * (960.0 / w))) & ~1)
    im = im.resize((960, nh), Image.Resampling.LANCZOS)
buf = io.BytesIO()
im.save(buf, format="PNG")
sys.stdout.buffer.write(buf.getvalue())
`;
  const pngBytes = execFileSync('python3', ['-c', script, srcPath], {
    maxBuffer: 20 * 1024 * 1024,
    timeout: 15000,
  });
  return decodePng(pngBytes);
}

/** Find newest uploaded image inside RDK Studio chat-attachments directory (within maxAgeMs). */
export function findLatestChatAttachment(
  root = process.env.RDK_VISION_COURSE_CHAT_ATTACHMENTS_DIR ?? join(homedir(), '.rdkstudio', 'chat-attachments'),
  maxAgeMs = 60 * 60 * 1000,
) {
  if (!root || !existsSync(root)) return null;
  let newest = null;
  const cutoff = Date.now() - maxAgeMs;
  const scan = (dir, depth = 0) => {
    if (depth > 3) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        scan(full, depth + 1);
      } else if (ent.isFile()) {
        const ext = extname(ent.name).toLowerCase();
        if (!ALLOWED_IMAGE_EXTS.has(ext)) continue;
        try {
          const st = statSync(full);
          if (st.size > 0 && st.size <= MAX_LOCAL_IMAGE_BYTES && st.mtimeMs >= cutoff) {
            if (!newest || st.mtimeMs > newest.mtimeMs) {
              newest = { path: full, mtimeMs: st.mtimeMs, size: st.size, name: ent.name };
            }
          }
        } catch {}
      }
    }
  };
  scan(root, 0);
  return newest;
}

const round3 = value => Math.round(value * 1000) / 1000;
const formatSignedWb = value => (value > 0 ? '+' : '') + (Number.isInteger(value) ? value : value.toFixed(1));

function coerceFiniteNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return NaN;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

// Models sometimes stringify nested objects and booleans; accept those spellings at this boundary.
function coerceModelArguments(args) {
  const out = { ...args };
  for (const key of ['useWorkbenchImage', 'useLatestAttachment', 'inheritCurrent']) {
    if (typeof out[key] === 'string' && /^(true|false)$/.test(out[key].trim())) {
      out[key] = out[key].trim() === 'true';
    }
  }
  if (typeof out.delta === 'string') {
    let parsed;
    try {
      parsed = JSON.parse(out.delta);
    } catch {
      throw withHint('invalid_arguments', 'delta 必须为对象，例如 { sharpness: 0.15 }。');
    }
    out.delta = parsed;
  }
  // The ten parameters bundled in one object mean the same as passing them at the top level.
  if (out.parameters !== undefined) {
    let bundled = out.parameters;
    if (typeof bundled === 'string') {
      try {
        bundled = JSON.parse(bundled);
      } catch {
        bundled = null;
      }
    }
    if (!bundled || typeof bundled !== 'object' || Array.isArray(bundled)) {
      throw withHint('invalid_arguments', 'parameters 必须为对象，例如 { wbShift: 12, sharpness: 0.5 }；也可以把这些参数直接写在顶层。');
    }
    for (const [key, value] of Object.entries(bundled)) {
      if (!ISP_PARAM_KEYS.includes(key)) throw withHint('invalid_arguments', `parameters 不支持参数 ${key}，可用：${ISP_PARAM_KEYS.join(', ')}。`);
      // Numbers inside the bundle may arrive as strings, like the other parameters.
      if (out[key] === undefined) out[key] = typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
    }
    delete out.parameters;
  }
  return out;
}

/** Accept the spellings models use for a measurement request: a stringified object, booleans and numbers as strings. */
function coerceMeasureSpec(input) {
  const parse = value => {
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  };
  const entry = value => {
    const item = parse(value);
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const copy = { ...item };
    for (const key of ['x', 'y', 'width', 'height']) {
      if (typeof copy[key] === 'string') copy[key] = Number(copy[key]);
    }
    return copy;
  };
  const source = parse(input);
  if (Array.isArray(source)) {
    // A bare list can only be tone entries, the one kind that is not named by a key of its own.
    const entries = source.map(entry);
    const isTone = item => item && typeof item === 'object' && !Array.isArray(item) && [true, 'true'].includes(item.tone);
    if (!entries.every(isTone)) return source;
    return { tone: entries.map(({ tone: _flag, ...rest }) => rest) };
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) return source;
  const out = {};
  for (const [kind, value] of Object.entries(source)) {
    if (typeof value === 'string' && /^(true|false)$/.test(value.trim())) {
      out[kind] = value.trim() === 'true';
      continue;
    }
    const list = parse(value);
    if (!Array.isArray(list)) {
      out[kind] = list;
      continue;
    }
    out[kind] = list.map(entry);
  }
  return out;
}

function validateParamMap(obj, labelPrefix = '') {
  for (const key of ISP_PARAM_KEYS) {
    if (!Object.hasOwn(obj, key) || obj[key] === undefined || obj[key] === null) {
      if (obj[key] === null) delete obj[key];
      continue;
    }
    const raw = obj[key];
    const val = coerceFiniteNumber(raw);
    const [lo, hi] = ISP_PARAM_BOUNDS[key];
    if (!Number.isFinite(val)) {
      throw withHint('invalid_arguments', `${labelPrefix}${key} 必须为有限数值（收到 ${typeof raw}: ${JSON.stringify(raw)}）。`);
    }
    if (val < lo || val > hi) {
      throw withHint('invalid_arguments', `${labelPrefix}${key} 必须在 [${lo}, ${hi}] 范围内。`);
    }
    obj[key] = val;
  }
}

function validateDeltaMap(delta) {
  if (!delta || typeof delta !== 'object' || Array.isArray(delta)) {
    throw withHint('invalid_arguments', 'delta 必须为对象，例如 { wbShift: -10, sharpness: -0.2 }。');
  }
  for (const [key, raw] of Object.entries(delta)) {
    if (raw === undefined || raw === null) {
      delete delta[key];
      continue;
    }
    if (!ISP_PARAM_KEYS.includes(key)) {
      throw withHint('invalid_arguments', `delta 不支持参数 ${key}，可用：${ISP_PARAM_KEYS.join(', ')}。`);
    }
    const val = coerceFiniteNumber(raw);
    const [lo, hi] = ISP_PARAM_BOUNDS[key];
    const span = hi - lo;
    if (!Number.isFinite(val)) {
      throw withHint('invalid_arguments', `delta.${key} 必须为有限数值（收到 ${typeof raw}: ${JSON.stringify(raw)}）。`);
    }
    if (Math.abs(val) > span) {
      throw withHint('invalid_arguments', `delta.${key} 增量超出合理跨度（±${span}）。`);
    }
    delta[key] = val;
  }
}

function decodeSourceBuffer({ bytes, ext, filePath, rawMeta }) {
  if (ALLOWED_RAW_EXTS.has(ext)) {
    if (!rawMeta?.width || !rawMeta?.height) {
      throw withHint('invalid_arguments', '处理 Bayer RAW 文件需同时提供 rawWidth 和 rawHeight（及可选 bayerPattern/bitDepth/blackLevel）。');
    }
    const demosaiced = demosaicBayerRaw(bytes, rawMeta);
    const resized = resizeRgb(demosaiced.data, demosaiced.width, demosaiced.height, RENDER_MAX_WIDTH);
    return { ...resized, origWidth: demosaiced.width, origHeight: demosaiced.height, isRaw: true };
  }
  let decoded;
  let format = null;
  try {
    decoded = decodeImageAuto(bytes);
    format = decoded.format;
  } catch {
    if (filePath && existsSync(filePath)) {
      decoded = decodeWithPythonFallback(filePath);
    } else {
      throw withHint('isp_decode_failed', '纯 JS 解码器仅直接支持 PNG/Baseline JPEG/Bayer RAW；请检查图片格式或提供本地文件路径。');
    }
  }
  const resized = resizeRgb(decoded.data, decoded.width, decoded.height, RENDER_MAX_WIDTH);
  return { ...resized, origWidth: decoded.width, origHeight: decoded.height, isRaw: false, format };
}

// The copy the workbench and every later round start from must carry exactly the pixels this round
// measured, or the "before" of a later round drifts from the "before" of the first. The source file
// does when it decodes here; a raw or a format decoded by the fallback keeps the rendered pixels as
// PNG. The smaller of the two is taken; one too large to sync is the only case that stays lossy.
const PRACTICE_IMAGE_LIMIT_BYTES = 6 * 1024 * 1024;
function pictureCopy({ sourceBytes, sourceFormat, decoded }) {
  const candidates = [];
  if (sourceFormat === 'png' || sourceFormat === 'jpeg') {
    candidates.push({ bytes: Buffer.from(sourceBytes), mimeType: sourceFormat === 'png' ? 'image/png' : 'image/jpeg' });
  }
  const png = Buffer.from(encodePng(decoded.width, decoded.height, decoded.data));
  candidates.push({ bytes: png, mimeType: 'image/png' });
  return candidates
    .filter(item => item.bytes.length <= PRACTICE_IMAGE_LIMIT_BYTES)
    .sort((a, b) => a.bytes.length - b.bytes.length)[0] ?? null;
}

function computeDeltaMetrics(before, after) {
  return {
    meanLuma: Number((after.meanLuma - before.meanLuma).toFixed(2)),
    darkPct: Number((after.darkPct - before.darkPct).toFixed(2)),
    clipPct: Number((after.clipPct - before.clipPct).toFixed(2)),
    meanSat: Number((after.meanSat - before.meanSat).toFixed(2)),
    edgeSharpness: Number((after.edgeSharpness - before.edgeSharpness).toFixed(2)),
    noiseEstimate: Number((after.noiseEstimate - before.noiseEstimate).toFixed(2)),
    dynamicRange: after.dynamicRange - before.dynamicRange,
    wbCastIndex: Number((after.wbCastIndex - before.wbCastIndex).toFixed(1)),
  };
}

function buildCompareAsciiLabels(params, isAuto) {
  const parts = [];
  if (Math.abs(params.exposureEv) > 1e-6) parts.push(`EV${params.exposureEv > 0 ? '+' : ''}${params.exposureEv.toFixed(1)}`);
  if (Math.abs(params.shadows) >= 1) parts.push(`SH${params.shadows > 0 ? '+' : ''}${Math.round(params.shadows)}`);
  if (Math.abs(params.highlights) >= 1) parts.push(`HI${params.highlights > 0 ? '+' : ''}${Math.round(params.highlights)}`);
  if (Math.abs(params.gamma - 1) > 1e-6) parts.push(`G${params.gamma.toFixed(2)}`);
  if (Math.abs(params.contrast - 1) > 1e-6) parts.push(`C${params.contrast.toFixed(2)}`);
  if (Math.abs(params.saturation - 1) > 1e-6) parts.push(`S${params.saturation.toFixed(2)}`);
  if (Math.abs(params.wbShift) >= 1) parts.push(`WB${params.wbShift > 0 ? '+' : ''}${Math.round(params.wbShift)}`);
  if (Math.abs(params.wbTint) >= 1) parts.push(`T${params.wbTint > 0 ? '+' : ''}${Math.round(params.wbTint)}`);
  if (params.denoise > 1e-6) parts.push(`NR${params.denoise.toFixed(2)}`);
  if (params.sharpness > 1e-6) parts.push(`EE${params.sharpness.toFixed(2)}`);
  const tag = parts.length ? parts.slice(0, 6).join(' ') : 'IDENTITY';
  return {
    topLabel: 'BEFORE  ORIGINAL',
    bottomLabel: `${isAuto ? 'AUTO ' : 'TUNED '}${tag}`,
  };
}

/**
 * Pure-JS, Zero-Python 10-Parameter Linear ISP Tuning, 2-Pass Auto-ISP Solver,
 * Bayer RAW Demosaic & Multi-Turn Stateful Workbench Sync.
 */
export function ispExample(args = {}, context = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('invalid_arguments');
  for (const key of Object.keys(args)) {
    if (!ALLOWED_KEYS.has(key)) throw new Error('invalid_arguments');
  }
  args = coerceModelArguments(args);

  const action = args.action ?? 'tune';
  const adviceOnly = action === 'recommend';
  // Measuring applies a candidate for the numbers only: the workbench and the rounds stay as they are.
  const measuring = action === 'measure';
  // Loading shows the untouched picture alone; nothing is solved and no comparison is made.
  const loading = action === 'load';
  if (!['tune', 'auto', 'recommend', 'undo', 'inspect', 'measure', 'load'].includes(action)) {
    throw withHint('invalid_arguments', 'action 仅支持 load / tune / auto / recommend / undo / inspect / measure。');
  }
  if (measuring && args.measure === undefined) {
    throw withHint('invalid_arguments', 'action:"measure" 只做测量，需要同时传 measure 指定测量区域。');
  }
  if (loading) {
    const tuning = ['preset', 'goal', 'delta', 'inheritCurrent', 'mode', 'outputPath', 'compareOutputPath', ...ISP_PARAM_KEYS]
      .filter(key => args[key] !== undefined);
    if (tuning.length) {
      throw withHint('invalid_arguments', `action:"load" 只载入原图，不调参：去掉 ${tuning.join('、')}。学员看过原图、要求调参后，用 action:"auto" 或 vision_course_isp_auto。`);
    }
    if (args.view !== undefined && args.view !== 'before') {
      throw withHint('invalid_arguments', 'action:"load" 的卡片只有调前原图，view 只能不传或传 "before"。');
    }
  }

  if (adviceOnly && args.outputPath !== undefined) {
    throw withHint('invalid_arguments', '仅建议模式不导出图片。确认后用 tune 应用并导出。');
  }

  const wbPractice = context.workbenchPractice ?? null;
  const wbState = wbPractice?.state ?? null;

  // ── Inspect current bidirectional workbench practice state ──
  if (action === 'inspect') {
    const currentParameters = wbState?.params ? normalizeIspParams(wbState.params)
      : Number.isFinite(wbState?.gamma) ? { gamma: wbState.gamma } : null;
    return {
      status: {
        mode: 'inspect',
        deviceUsed: false,
        workbenchOpen: Boolean(wbPractice) && wbPractice.onDisk !== true,
        practiceRecorded: Boolean(wbPractice?.onDisk),
        activeScene: wbState?.scene ?? (wbState?.hasCustomImage ? 'custom' : null),
        hasCustomImage: Boolean(wbState?.hasCustomImage),
        customImageLabel: wbState?.customImageLabel ?? null,
        practiceMode: wbState?.mode ?? null,
        currentParameters,
        parameterSummary: wbState?.params ? formatIspParamSummary(wbState.params)
          : currentParameters ? 'Gamma ' + currentParameters.gamma.toFixed(2) : null,
        historyCount: wbPractice?.historyCount ?? 0,
        canUndo: Boolean(wbPractice?.canUndo),
        recentHistory: wbPractice?.history ?? [],
        availableScenes: sceneCatalog.map(item => ({
          id: item.id, shortTitle: item.shortTitle, title: item.title, badge: item.badge,
        })),
      },
      images: [],
      preview: null,
      practiceSync: null,
    };
  }

  // ── Undo marker (handled asynchronously by server.mjs via session.undoPractice) ──
  if (action === 'undo') {
    return { undoRequested: true };
  }

  const hasImagePath = args.imagePath !== undefined;
  const hasSceneArg = args.scene !== undefined;
  const useWbArg = args.useWorkbenchImage === true;
  // The same picture named twice is one source: the latest attachment's own path, given next to the
  // flag that asks for it, is how a later round of the same conversation refers to that picture.
  const namedLatest = hasImagePath && args.useLatestAttachment === true && !hasSceneArg && !useWbArg ? findLatestChatAttachment() : null;
  const sameAttachment = Boolean(namedLatest) && typeof args.imagePath === 'string' && isSameFile(args.imagePath, namedLatest.path);
  const useLatestAttArg = args.useLatestAttachment === true && !sameAttachment;
  const explicitSourceCount = [hasSceneArg, hasImagePath, useWbArg, useLatestAttArg].filter(Boolean).length;
  if (explicitSourceCount > 1) {
    throw withHint('invalid_arguments', 'scene、imagePath、useWorkbenchImage 与 useLatestAttachment 请只传其中一个。');
  }

  // Validate explicit parameters & delta early (work on shallow copy so caller args are not mutated unexpectedly)
  const workingArgs = { ...args, ...(args.delta && typeof args.delta === 'object' && !Array.isArray(args.delta) ? { delta: { ...args.delta } } : {}) };
  validateParamMap(workingArgs);
  if (workingArgs.delta !== undefined) {
    validateDeltaMap(workingArgs.delta);
    if (Object.keys(workingArgs.delta).length === 0) delete workingArgs.delta;
  }
  args = workingArgs;
  // Objective before/after regions; numbers may arrive as strings from the host.
  // "workbench" names the regions marked on the picture in the workbench; they are resolved once the source is known.
  const measureFromWorkbench = typeof args.measure === 'string' && args.measure.trim() === 'workbench';
  const measureSpec = measureFromWorkbench ? null : normalizeMeasureSpec(coerceMeasureSpec(args.measure));
  let acceptance;
  try {
    acceptance = normalizeAcceptance(args.thresholds);
  } catch {
    throw withHint('invalid_arguments', 'thresholds 只接受五条验收线的数值：castDeltaE2000、snrDb、edgeCyclesPerPixel、clippedHighPct、clippedLowPct。');
  }
  if (args.reportPath !== undefined && args.measure === undefined) {
    throw withHint('invalid_arguments', 'reportPath 用于导出客观测量报告，需要同时传 measure（或 measure:"workbench"）。');
  }

  // Determine whether to run 11-param linear Lab mode vs exact legacy single-Gamma course mode
  const useLabMode = LAB_TRIGGER_KEYS.some(k => args[k] !== undefined);

  // ── Legacy single-Gamma exact mode (100% backward compatible with course & tests) ──
  if (!useLabMode) {
    if (args.view !== undefined || args.compareOutputPath !== undefined) {
      throw withHint('invalid_arguments', 'view 与 compareOutputPath 用于 11 参数调参模式，请同时传 action、preset、goal 或任一 ISP 参数。');
    }
    const sceneId = args.scene ?? 'chart';
    const scene = sceneMap.get(sceneId);
    if (!scene) {
      throw withHint('invalid_arguments', '未知示例场景：' + String(sceneId) + '。可用场景：' + ISP_EXAMPLE_SCENES.join('、'));
    }
    const gamma = args.gamma ?? 1;
    if (typeof gamma !== 'number' || !Number.isFinite(gamma) || gamma < 0.55 || gamma > 1.45) {
      throw new Error('invalid_arguments');
    }
    const index = Math.round(gamma * 20);
    if (Math.abs(gamma - index / 20) > 1e-9) throw new Error('invalid_arguments');
    const baseline = readImage(scene, 'gamma-20', scene.shortTitle + ' · 基线 Gamma 1.00');
    const candidate = index === 20
      ? baseline
      : readImage(scene, 'gamma-' + index, scene.shortTitle + ' · 候选 Gamma ' + gamma.toFixed(2));
    const preview = index === 20
      ? baseline
      : readImage(scene, 'compare-' + index, scene.shortTitle + ' · Gamma 1.00 → ' + gamma.toFixed(2));
    const status = {
      source: scene.source,
      scene: scene.id,
      sceneTitle: scene.title,
      shortTitle: scene.shortTitle,
      deviceUsed: false,
      parameter: 'gamma',
      baseline: 1,
      gamma: Number(gamma.toFixed(2)),
      recommendedGamma: scene.recommendedGamma,
      availableScenes: sceneCatalog.map(item => ({
        id: item.id, shortTitle: item.shortTitle, title: item.title, badge: item.badge,
      })),
      ...(scene.device ? { device: scene.device, date: scene.date, frameId: scene.frameId } : {}),
      ...(scene.readbackHash ? { readbackHash: scene.readbackHash } : {}),
      note: '仅基于离线示例图生成，不是实时相机采集或板端 ISP 回读。',
    };
    return {
      status,
      images: index === 20 ? [baseline] : [baseline, candidate],
      preview,
      practiceSync: { mode: 'gamma', scene: scene.id, gamma: Number(gamma.toFixed(2)), source: 'chat' },
      comparison: index === 20
        ? { generated: false, reason: 'gamma_unchanged', layout: 'baseline_only' }
        : { generated: true, layout: 'before_top_after_bottom' },
    };
  }

  // ── Full 10-Parameter Linear-Light ISP / Auto-ISP / Multi-Turn Delta / Bayer RAW Mode ──
  const goal = typeof args.goal === 'string' ? args.goal.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 240) : '';
  const preset = args.preset;
  if (preset !== undefined && (typeof preset !== 'string' || !ISP_EXAMPLE_PRESETS.includes(preset))) {
    throw withHint('invalid_arguments', '未知预设：' + String(preset) + '。可用预设：' + ISP_EXAMPLE_PRESETS.join('、'));
  }

  // Decide source (explicit -> latest chat attachment -> workbench custom image -> inherited scene -> lowlight default)
  let sourceKind = 'scene'; // 'scene' | 'local' | 'workbench' | 'attachment'
  let scene = null;
  let sourcePath = null;
  let sourceBytes = null;
  let sourceExt = '.jpg';
  let sourceTitle = '';
  let customLabel = '';

  const hasExplicitNumericParams = ISP_PARAM_KEYS.some(k => args[k] !== undefined);
  const autoInherit = args.inheritCurrent === true ||
    args.delta !== undefined ||
    (!hasSceneArg && !hasImagePath && !useWbArg && !useLatestAttArg && wbState && (wbState.hasCustomImage || wbState.scene));

  if (useLatestAttArg) {
    const latest = findLatestChatAttachment();
    if (!latest) {
      throw withHint('attachment_not_found', '最近 60 分钟内在 ~/.rdkstudio/chat-attachments 未找到上传图片；请先拖图进对话框或传 imagePath。');
    }
    sourceKind = 'attachment';
    sourcePath = latest.path;
    sourceExt = extname(latest.path).toLowerCase();
    sourceBytes = readFileSync(latest.path);
    customLabel = '聊天附件 · ' + latest.name;
    sourceTitle = customLabel;
  } else if (useWbArg || (!hasSceneArg && !hasImagePath && autoInherit && wbState?.hasCustomImage && wbPractice?.customImageBase64)) {
    if (!wbPractice?.customImageBase64) {
      throw withHint('workbench_image_missing', '右侧工作台当前没有已上传的本地图片；请先在工作台点击「导入本地图」，或在对话里传 imagePath。');
    }
    sourceKind = 'workbench';
    sourceBytes = Buffer.from(wbPractice.customImageBase64, 'base64');
    sourceExt = wbPractice.customImageMimeType === 'image/png' ? '.png' : '.jpg';
    customLabel = wbPractice.customImageLabel || wbState?.customImageLabel || '工作台图片';
    sourceTitle = customLabel;
  } else if (hasImagePath) {
    if (typeof args.imagePath !== 'string' || !isAbsolute(args.imagePath)) {
      throw withHint('invalid_arguments', 'imagePath 必须是本机图片的绝对路径。');
    }
    sourceExt = extname(args.imagePath).toLowerCase();
    if (!ALLOWED_IMAGE_EXTS.has(sourceExt)) {
      throw withHint('invalid_arguments', '仅支持 jpg/jpeg/png/webp/bmp/raw/bin 图片格式。');
    }
    if (!existsSync(args.imagePath)) throw withHint('image_not_found', '本地图片不存在：' + args.imagePath);
    const lst = lstatSync(args.imagePath);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > MAX_LOCAL_IMAGE_BYTES) {
      throw withHint('invalid_arguments', '本地图片不支持符号链接、无效文件或超过 32 MB 限制。');
    }
    sourceKind = 'local';
    sourcePath = args.imagePath;
    sourceBytes = readFileSync(args.imagePath);
    customLabel = '本地图片 · ' + basename(args.imagePath);
    sourceTitle = customLabel;
  } else {
    const inheritedSceneId = autoInherit && wbState?.scene && sceneMap.has(wbState.scene) ? wbState.scene : 'lowlight';
    const sceneId = args.scene ?? inheritedSceneId;
    scene = sceneMap.get(sceneId);
    if (!scene) {
      throw withHint('invalid_arguments', '未知示例场景：' + String(sceneId) + '。可用场景：' + ISP_EXAMPLE_SCENES.join('、'));
    }
    sourceKind = 'scene';
    sourceExt = '.' + scene.ext;
    sourceBytes = readFileSync(sceneImageUrl(scene, 'gamma-20'));
    sourceTitle = scene.shortTitle;
  }

  // Validate optional exports
  const outputPath = args.outputPath === undefined ? '' : resolveOutputPath(args.outputPath, 'outputPath');
  const compareOutputPath = args.compareOutputPath === undefined
    ? '' : resolveOutputPath(args.compareOutputPath, 'compareOutputPath');
  const reportPath = args.reportPath === undefined
    ? '' : resolveOutputPath(args.reportPath, 'reportPath', new Set(['.json']));

  // Which image the Studio preview card shows
  const view = args.view ?? 'compare';
  if (!PREVIEW_VIEWS.has(view)) {
    throw withHint('invalid_arguments', 'view 仅支持 compare（上下对照拼图，默认）、tuned（调后单帧）、before（调前单帧）。');
  }

  // Decode source image cleanly in pure JS (PNG/JPEG/Bayer RAW; fallback to Python only for WebP/BMP/progressive)
  const rawMeta = ALLOWED_RAW_EXTS.has(sourceExt) ? {
    width: args.rawWidth,
    height: args.rawHeight,
    pattern: args.bayerPattern ?? 'RGGB',
    bitDepth: args.bitDepth ?? 10,
    blackLevel: args.blackLevel ?? 64,
  } : null;
  const decoded = decodeSourceBuffer({ bytes: sourceBytes, ext: sourceExt, filePath: sourcePath, rawMeta });

  // Decide whether to run 2-Pass Auto-ISP Solver vs Explicit / Preset / Relative Delta
  const sameWorkbenchTarget = Boolean(
    wbState?.params && (
      (sourceKind === 'workbench') ||
      (sourceKind === 'scene' && wbState.scene === scene?.id) ||
      ((sourceKind === 'local' || sourceKind === 'attachment') && wbState.hasCustomImage && wbState.customImageLabel === customLabel)
    ),
  );
  const hasExplicitDelta = Boolean(args.delta && Object.keys(args.delta).length > 0);
  // An explicit request to keep the previous round must not silently fall back to the defaults.
  if (args.inheritCurrent === true && !sameWorkbenchTarget && action !== 'auto' && !measuring &&
      (hasExplicitNumericParams || hasExplicitDelta || Boolean(goal))) {
    throw withHint('nothing_to_inherit', '当前没有可沿用的上一版：本机没有同一图源的调参记录（或图源已更换）。请传完整的 11 项参数，或去掉 inheritCurrent 后重新自动调参；同一图源先调一轮，之后才能增量微调。');
  }
  const shouldInheritParams = Boolean(
    sameWorkbenchTarget &&
    preset !== 'reset' &&
    preset !== 'recommended' &&
    preset !== 'auto' &&
    args.mode !== 'auto' &&
    // An explicit request to keep the current parameters wins over re-solving, even with action:"auto".
    (action !== 'auto' || args.inheritCurrent === true) &&
    (args.inheritCurrent === true || hasExplicitDelta || (!preset && !hasExplicitNumericParams && Boolean(goal))),
  );

  const wantAutoSolve = (adviceOnly || (
    !shouldInheritParams && (
      action === 'auto' ||
      args.mode === 'auto' ||
      preset === 'auto' ||
      (!preset && !hasExplicitNumericParams && !hasExplicitDelta && Boolean(goal))
    )));

  // A region declared neutral is the white-balance reference whenever this round solves, or when
  // the goal asks for a white-balance correction; otherwise it is only measured.
  const explicitWb = ['wbShift', 'wbTint'].some(key => args[key] !== undefined || (args.delta && args.delta[key] !== undefined));
  // Regions marked in the workbench are used when asked for, and by a solving round on the same picture.
  const wbRegions = sameWorkbenchTarget && Array.isArray(wbPractice?.regions) ? wbPractice.regions : [];
  // A round on the same picture measures against its marked regions, whether it solves anew or builds on the current version.
  const useWorkbenchRegions = measureFromWorkbench || (args.measure === undefined && wbRegions.length > 0 && (wantAutoSolve || shouldInheritParams));
  let workbenchRegionsUsed = false;
  let scaledSpec = null;
  if (measureFromWorkbench && !sameWorkbenchTarget) {
    throw withHint('workbench_regions_mismatch', '工作台当前图片与本次调参的图源不一致，不能使用工作台标注的区域。改用 useWorkbenchImage，或先在工作台打开这张图。');
  }
  if (measureFromWorkbench && wbRegions.length === 0) {
    throw withHint('workbench_regions_missing', '工作台当前图片上还没有标注测量区域。先在右侧工作台的图上框选中性区、平坦区、刀口或色卡。');
  }
  if (useWorkbenchRegions) {
    const size = Array.isArray(wbPractice.regionsSize) && wbPractice.regionsSize.length === 2 ? wbPractice.regionsSize : [decoded.width, decoded.height];
    scaledSpec = { neutral: [], snr: [], edge: [], chart: [] };
    for (const region of wbRegions) {
      scaledSpec[region.kind].push({
        id: region.id,
        roi: {
          x: (region.x * decoded.width) / size[0],
          y: (region.y * decoded.height) / size[1],
          width: (region.width * decoded.width) / size[0],
          height: (region.height * decoded.height) / size[1],
        },
      });
    }
    workbenchRegionsUsed = true;
  } else if (measureSpec) {
    scaledSpec = scaleMeasureSpec(measureSpec, decoded.width / decoded.origWidth, decoded.height / decoded.origHeight);
  }
  const anchorRegions = [];
  for (const { id, roi } of scaledSpec?.neutral ?? []) {
    if (!roi) continue;
    let region;
    try {
      region = measureNeutral(decoded, { roi });
    } catch {
      continue;
    }
    // A region carrying print or texture is no reference: it stays a measurement and is flagged there.
    if (isFlatReference(region)) anchorRegions.push({ id, rgRatio: region.rgRatio, bgRatio: region.bgRatio, samples: region.samples });
  }
  let neutralAnchor = null;
  if (anchorRegions.length && !explicitWb && !preset && (wantAutoSolve || isNeutralWbGoal(goal))) {
    const weight = anchorRegions.reduce((sum, item) => sum + item.samples, 0);
    const mean = pick => anchorRegions.reduce((sum, item) => sum + pick(item) * item.samples, 0) / Math.max(1, weight);
    const solved = solveNeutralWb({ rgRatio: mean(item => item.rgRatio), bgRatio: mean(item => item.bgRatio) });
    neutralAnchor = {
      regions: anchorRegions.map(item => item.id),
      ratios: { rgRatio: mean(item => item.rgRatio), bgRatio: mean(item => item.bgRatio) },
      solved: { wbShift: solved.wbShift, wbTint: solved.wbTint },
      clamped: solved.clamped,
    };
  }

  let params;
  let afterRgb;
  let beforeStats;
  let afterStats;
  let autoMeta = null;
  let autoQuality = null;
  let appliedDelta = null;
  let relativeMeasuredGoal = '';
  let shading = null;

  // Loading hands the workbench the untouched picture with the default parameters, which become its
  // first version. A picture the workbench already holds keeps the version it has: showing the
  // original again must not undo the tuning.
  const keepWorkbenchVersion = loading && sameWorkbenchTarget && Boolean(wbState?.params);

  if (loading) {
    params = keepWorkbenchVersion ? normalizeIspParams(wbState.params) : { ...DEFAULT_ISP_PARAMS };
    if (keepWorkbenchVersion) shading = normalizeColorShading(wbState.shading);
    beforeStats = analyzeIspImage(decoded.data, decoded.width, decoded.height, 3);
    afterRgb = decoded.data;
    afterStats = beforeStats;
  } else if (wantAutoSolve) {
    const solved = solveAutoIsp(decoded.data, decoded.width, decoded.height, goal, 3, neutralAnchor ? { neutral: neutralAnchor.ratios } : {});
    // Parameters given explicitly are kept on top of the solved candidate rather than dropped.
    params = normalizeIspParams(args, solved.params);
    beforeStats = solved.beforeStats;
    autoQuality = solved.quality;
    if (ISP_PARAM_KEYS.some(key => params[key] !== solved.params[key])) {
      afterRgb = applyIspPipeline(decoded.data, decoded.width, decoded.height, params, 3);
      afterStats = analyzeIspImage(afterRgb, decoded.width, decoded.height, 3);
    } else {
      afterRgb = solved.outputBytes;
      afterStats = solved.afterStats;
    }
    autoMeta = {
      iterations: solved.iterations,
      diagnosedDefects: solved.diagnosedDefects,
      refinements: solved.refinements,
    };
  } else {
    let base = { ...DEFAULT_ISP_PARAMS };
    if (shouldInheritParams) {
      base = normalizeIspParams(wbState.params);
    } else if (preset === 'recommended') {
      base = normalizeIspParams(scene?.recommendedLab ?? NAMED_PRESETS.lowlight_rescue);
    } else if (preset && NAMED_PRESETS[preset]) {
      base = normalizeIspParams(NAMED_PRESETS[preset]);
    } else if (scene && !hasExplicitNumericParams && !args.delta && !measureSpec) {
      base = normalizeIspParams(scene.recommendedLab ?? DEFAULT_ISP_PARAMS);
    }

    // Apply explicit parameter overrides first
    params = normalizeIspParams(args, base);

    // Apply numeric delta and/or relative natural-language delta when inheriting
    if (args.delta) {
      params = applyIspDelta(params, args.delta);
      appliedDelta = args.delta;
    } else if (shouldInheritParams && !hasExplicitNumericParams && goal) {
      const parsedDelta = parseRelativeGoalDelta(goal);
      // "A little sharper" or "less noise" is answered by what the marked regions measure, not by a
      // fixed step: the two stay at the inherited values here and are chosen below, when regions exist.
      const measuredKeys = ['denoise', 'sharpness'].filter(key => parsedDelta[key] > 0 && scaledSpec &&
        ((key === 'denoise' && (scaledSpec.snr ?? []).some(item => item.roi)) || (key === 'sharpness' && (scaledSpec.edge ?? []).some(item => item.roi))));
      const fixedDelta = Object.fromEntries(Object.entries(parsedDelta).filter(([key]) => !measuredKeys.includes(key)));
      if (measuredKeys.length) relativeMeasuredGoal = measuredKeys.map(key => (key === 'denoise' ? '降噪' : '更清晰')).join('，');
      if (Object.keys(fixedDelta).length > 0) {
        params = applyIspDelta(params, fixedDelta);
        appliedDelta = fixedDelta;
      } else if (measuredKeys.length) {
        appliedDelta = {};
      }
    }
    // The reference white balance is solved in closed form, so it replaces whatever the base held.
    if (neutralAnchor) params = normalizeIspParams({ ...params, ...neutralAnchor.solved });

    beforeStats = analyzeIspImage(decoded.data, decoded.width, decoded.height, 3);
    afterRgb = applyIspPipeline(decoded.data, decoded.width, decoded.height, params, 3);
    afterStats = analyzeIspImage(afterRgb, decoded.width, decoded.height, 3);
  }

  // Noise reduction and sharpness follow what the marked regions measure, not fixed strengths.
  // Neutral patches also carry where the cast differs over the frame: each patch keeps its own
  // residual correction, blended by distance in between. It is accepted only when measuring the
  // corrected picture shows no patch worse off than with the global correction alone.
  if (!loading) shading = shouldInheritParams ? normalizeColorShading(wbState.shading) : null;
  let colorShading = shading ? { applied: true, inherited: true, basis: '沿用上一版的空间色偏校正' } : null;
  if (neutralAnchor && anchorRegions.length >= 2) {
    const samples = [];
    for (const { id, roi } of scaledSpec.neutral) {
      if (!roi || !neutralAnchor.regions.includes(id)) continue;
      let region;
      try {
        region = measureNeutral({ width: decoded.width, height: decoded.height, data: afterRgb }, { roi });
      } catch {
        continue;
      }
      if (!isFlatReference(region)) continue;
      const centre = (start, size, total) => (size >= total * 0.98 ? 0 : (start + size / 2) / total - 0.5);
      samples.push({ id, roi, globalCast: region.castDeltaE2000,
        u: centre(roi.x, roi.width, decoded.width), v: centre(roi.y, roi.height, decoded.height),
        logR: -Math.log2(region.rgRatio), logB: -Math.log2(region.bgRatio) });
    }
    const ids = samples.map(item => item.id);
    let built = samples.length >= 2 ? buildColorShading(samples) : null;
    if (!built) colorShading = { applied: false, reason: 'fewer_than_two_flat_patches', patches: ids };
    else if (Math.max(...Object.values(built.gainLog2).map(Math.abs)) < 0.03) colorShading = { applied: false, reason: 'spatial_cast_negligible', patches: ids };
    else {
      // The gain acts before the tone curve while the residual is read after it, so the correction
      // is folded back from what the corrected picture still shows, twice at most.
      const limitGain = value => Math.max(-0.32, Math.min(0.32, value));
      let shadedRgb = applyIspPipeline(decoded.data, decoded.width, decoded.height, params, 3, built);
      for (let pass = 0; pass < 2; pass += 1) {
        let worst = 0;
        built = { ...built, patches: built.patches.map(patch => ({ ...patch })) };
        for (const item of samples) {
          const patch = built.patches.find(entry => Math.hypot(entry.u - item.u, entry.v - item.v) < 0.02);
          let reading;
          try {
            reading = measureNeutral({ width: decoded.width, height: decoded.height, data: shadedRgb }, { roi: item.roi });
          } catch {
            continue;
          }
          const leftR = -Math.log2(reading.rgRatio);
          const leftB = -Math.log2(reading.bgRatio);
          worst = Math.max(worst, Math.abs(leftR), Math.abs(leftB));
          patch.logR = limitGain(patch.logR + leftR);
          patch.logB = limitGain(patch.logB + leftB);
        }
        const gains = built.patches.flatMap(item => [item.logR, item.logB]);
        built = { patches: built.patches, gainLog2: { min: Math.min(...gains), max: Math.max(...gains) }, limited: gains.some(value => Math.abs(value) >= 0.32 - 1e-9) };
        if (worst < 0.005) break;
        shadedRgb = applyIspPipeline(decoded.data, decoded.width, decoded.height, params, 3, built);
      }
      shadedRgb = applyIspPipeline(decoded.data, decoded.width, decoded.height, params, 3, built);
      const measured = samples.map(item => {
        let cast = null;
        try {
          cast = measureNeutral({ width: decoded.width, height: decoded.height, data: shadedRgb }, { roi: item.roi }).castDeltaE2000;
        } catch {}
        return { id: item.id, before: round3(item.globalCast), after: cast === null ? null : round3(cast) };
      });
      if (!acceptSpatialCorrection(measured)) {
        colorShading = { applied: false, reason: 'spatial_correction_worsens_patches', patches: ids, patchesMeasured: measured };
      } else {
        shading = built;
        colorShading = {
          applied: true,
          patches: ids,
          patchesMeasured: measured,
          gainPct: [Math.round((Math.pow(2, built.gainLog2.min) - 1) * 1000) / 10, Math.round((Math.pow(2, built.gainLog2.max) - 1) * 1000) / 10],
          limited: built.limited,
          basis: '各中性区取自己的残余校正，按距离加权过渡；不是平场标定，中性区之外按最近的中性区延伸',
        };
      }
    }
  }
  if (shading && !loading) {
    afterRgb = applyIspPipeline(decoded.data, decoded.width, decoded.height, params, 3, shading);
    afterStats = analyzeIspImage(afterRgb, decoded.width, decoded.height, 3);
  }

  let measuredTuning = null;
  const hasMeasuredRegions = Boolean(scaledSpec) && ((scaledSpec.snr ?? []).some(item => item.roi) || (scaledSpec.edge ?? []).some(item => item.roi));
  if (relativeMeasuredGoal && hasMeasuredRegions && !measuring && !adviceOnly) {
    // A relative request on top of the current version: stronger settings only, judged against what
    // the current version already measures.
    const refined = refineWithMeasurements({
      data: decoded.data, width: decoded.width, height: decoded.height, stride: 3, params, regions: scaledSpec, goal: relativeMeasuredGoal,
      thresholds: acceptance, shading: shading ?? undefined, increment: true,
    });
    measuredTuning = Object.keys(refined.trials).length ? refined.trials : null;
    if (ISP_PARAM_KEYS.some(key => refined.params[key] !== params[key])) {
      params = refined.params;
      afterRgb = applyIspPipeline(decoded.data, decoded.width, decoded.height, params, 3, shading ?? undefined);
      afterStats = analyzeIspImage(afterRgb, decoded.width, decoded.height, 3);
    }
  } else if (wantAutoSolve && scaledSpec && hasMeasuredRegions) {
    const refined = refineWithMeasurements({
      data: decoded.data, width: decoded.width, height: decoded.height, stride: 3, params, regions: scaledSpec, goal, thresholds: acceptance, shading,
    });
    measuredTuning = Object.keys(refined.trials).length ? refined.trials : null;
    if (ISP_PARAM_KEYS.some(key => refined.params[key] !== params[key])) {
      params = refined.params;
      afterRgb = applyIspPipeline(decoded.data, decoded.width, decoded.height, params, 3, shading);
      afterStats = analyzeIspImage(afterRgb, decoded.width, decoded.height, 3);
    }
    for (const [goalId, met] of Object.entries(refined.checks)) {
      if (met === null) continue;
      const check = autoQuality.checks.find(entry => entry.goal === goalId);
      if (check) check.met = met;
      else autoQuality.checks.push({ goal: goalId, met });
    }
  }

  // `before` is always the original frame; also measure against the parameters currently
  // applied in the workbench so that a round that is worse than the previous one is reported.
  const previousParams = sameWorkbenchTarget && wbState?.params && preset !== 'reset'
    ? normalizeIspParams(wbState.params)
    : null;
  let previousStats = null;
  let regressions = [];
  const previousShading = sameWorkbenchTarget && wbState.shading ? normalizeColorShading(wbState.shading) : null;
  const shadingChanged = Boolean(shading) !== Boolean(previousShading && sameWorkbenchTarget) ||
    (shading && previousShading && JSON.stringify(shading.red) !== JSON.stringify(previousShading.red)) ||
    (shading && previousShading && JSON.stringify(shading.blue) !== JSON.stringify(previousShading.blue));
  if (previousParams && (ISP_PARAM_KEYS.some(key => previousParams[key] !== params[key]) || shadingChanged)) {
    previousStats = analyzeIspImage(
      applyIspPipeline(decoded.data, decoded.width, decoded.height, previousParams, 3, previousShading ?? undefined),
      decoded.width,
      decoded.height,
      3,
    );
    regressions = detectIspRegressions(previousStats, afterStats);
  }
  // What this round changes on top of the version it was built on, value by value, so that the
  // previous values are read from here and not recalled from earlier messages.
  const changedFromPrevious = previousParams
    ? Object.fromEntries(ISP_PARAM_KEYS.filter(key => params[key] !== previousParams[key]).map(key => [key, [previousParams[key], params[key]]]))
    : null;

  // Subjective tuning carries its own evidence: the same regions measured before and after.
  const resolvedSource = decoded.isRaw
    ? 'local_bayer_raw_isp_sim'
    : sourceKind === 'scene'
      ? (scene.source + '_10param_linear_isp')
      : 'local_image_7param_isp_sim';
  let objective = null;
  if (scaledSpec) {
    const before = { width: decoded.width, height: decoded.height, data: decoded.data };
    const after = { width: decoded.width, height: decoded.height, data: afterRgb };
    const compared = compareMeasurements(before, after, scaledSpec, {
      source: { width: decoded.origWidth, height: decoded.origHeight },
    });
    const rows = judgeMeasurements(compared.items, acceptance);
    objective = {
      basis: '未校准的 8 位 sRGB；区域按输入图坐标换算到实际渲染尺寸',
      coordinates: workbenchRegionsUsed ? 'workbench' : 'source',
      items: compared.items,
      regressions: compared.regressions,
      acceptance: { thresholds: { ...DEFAULT_ACCEPTANCE, ...acceptance }, rows, ...summarizeAcceptance(rows) },
    };
  }
  const reportRegions = workbenchRegionsUsed
    ? wbRegions.map(({ kind, id, x, y, width, height }) => ({ kind, id, x, y, width, height }))
    : Object.entries(measureSpec ?? {}).flatMap(([kind, items]) => items.map(({ id, roi }) => ({ kind, id, ...(roi ?? {}) })));
  // The report is the round's numbers as a file, for records and for comparing rounds later.
  const saveReport = status => {
    if (!reportPath) return null;
    const bytes = Buffer.from(JSON.stringify({
      schema: 'rdk.vision-iq-round-report.v1',
      generatedAt: new Date().toISOString(),
      source: resolvedSource,
      ...(colorShading ? { colorShading } : {}),
      ...(shading ? { shading } : {}),
      dimensions: status.dimensions,
      goal: goal || undefined,
      parameters: params,
      parameterSummary: status.parameterSummary,
      regions: reportRegions,
      neutralAnchor: neutralAnchor ?? undefined,
      objective,
      regressions: status.regressions ?? [],
    }, null, 2));
    writeFileSync(reportPath, bytes);
    return { kind: 'report', path: reportPath, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  };
  const limitedNotes = objective ? objective.items.filter(entry => entry.note) : [];
  if (neutralAnchor) {
    // The solver cannot see the rendered region; the measured result settles whether the cast is gone.
    const anchored = objective.items.filter(entry => entry.kind === 'neutral' && entry.ok && neutralAnchor.regions.includes(entry.id));
    const castGone = anchored.length > 0 && anchored.every(entry => entry.after.castDeltaE2000 < entry.before.castDeltaE2000);
    neutralAnchor = {
      regions: neutralAnchor.regions,
      solved: neutralAnchor.solved,
      clamped: neutralAnchor.clamped,
      applied: !measuring && !adviceOnly,
      before: anchored.length ? Math.max(...anchored.map(entry => entry.before.castDeltaE2000)) : null,
      after: anchored.length ? Math.max(...anchored.map(entry => entry.after.castDeltaE2000)) : null,
    };
    if (autoQuality) {
      const check = autoQuality.checks.find(entry => entry.goal === 'reduce_color_cast');
      if (check) check.met = castGone;
    }
  }
  if (autoQuality) {
    const unmet = autoQuality.checks.some(entry => !entry.met);
    autoQuality.outcome = autoQuality.outcome === 'kept_original' ? 'kept_original'
      : autoQuality.tradeoffs.length || unmet ? 'tradeoff' : autoQuality.checks.length ? 'checks_passed' : 'rendered';
  }

  // Measuring without changing anything returns numbers only: no comparison of two identical frames,
  // and no write to the workbench, whose current version has to survive.
  const wbNotes = [];
  let practiceCopy;
  // Encoded once, and only for a round that hands the picture to the workbench or a later round.
  const copyForPractice = () => {
    if (practiceCopy === undefined) practiceCopy = sourceKind === 'scene' ? null : pictureCopy({ sourceBytes, sourceFormat: decoded.format, decoded });
    return practiceCopy;
  };
  if (sourceKind !== 'scene' && !measuring && !adviceOnly && !copyForPractice()) {
    wbNotes.push('原图过大，无法无损同步：工作台与后续轮次使用的副本是有损压缩（JPEG），后续轮次的调前数值以那份副本为准，与本轮略有出入。');
  }
  if (workbenchRegionsUsed) {
    const count = kind => scaledSpec[kind].length;
    wbNotes.push(`已使用工作台标注的测量区域：中性区 ${count('neutral')}、平坦区 ${count('snr')}、刀口 ${count('edge')}。`);
  }
  if (colorShading?.applied && !colorShading.inherited) {
    wbNotes.push(`空间色偏校正：各中性区取自己的残余校正（${colorShading.patchesMeasured.map(item => `${item.id} ΔE2000 ${item.before} → ${item.after}`).join('，')}），校正强度 ${colorShading.gainPct[0]}% 到 ${colorShading.gainPct[1]}%${colorShading.limited ? '，已达限幅' : ''}。这不是平场标定；中性区之外按最近的中性区延伸。`);
  } else if (colorShading?.inherited && !measuring) {
    wbNotes.push('空间色偏校正：沿用上一版按中性区得到的校正，本轮未重新标定。');
  } else if (colorShading?.applied === false && neutralAnchor) {
    wbNotes.push(colorShading.reason === 'spatial_correction_worsens_patches'
      ? `空间色偏校正未采用：加上后各中性区的最大色差没有下降，或有中性区反而变差（${(colorShading.patchesMeasured ?? []).map(item => `${item.id} ${item.before} → ${item.after ?? '不可测'}`).join('，')}），保留整幅校正。`
      : colorShading.reason === 'fewer_than_two_flat_patches'
        ? '空间色偏校正未做：可用的平坦中性区不足两块，只做整幅校正。'
        : '各中性区的残余偏色一致，不需要空间色偏校正。');
  }
  if (neutralAnchor) {
    const cast = neutralAnchor.after === null ? '' : `；基准区色差 ΔE2000 ${neutralAnchor.before} → ${neutralAnchor.after}`;
    wbNotes.push(`中性基准校正：按「${neutralAnchor.regions.join('、')}」解得白平衡 色温${formatSignedWb(neutralAnchor.solved.wbShift)}、色调${formatSignedWb(neutralAnchor.solved.wbTint)}${cast}${neutralAnchor.clamped ? '；已超出可调范围，取边界值，仍有残余偏色' : ''}。`);
  } else if (scaledSpec?.neutral?.length && !measuring && !loading) {
    wbNotes.push(`中性区「${scaledSpec.neutral.map(item => item.id).join('、')}」本轮只用于测量，没有用它校正白平衡。要按它校正，不要同时指定色温或色调，并用 action:"auto"，或在目标里写明校正白平衡；区域含文字或纹理时先换一块平坦区域。`);
  }
  // The custom source copy for workbench sync when using local/attachment/RAW image
  let customPreviewBase64;
  let customPreviewMime;
  if (sourceKind !== 'scene') {
    const copy = copyForPractice();
    if (copy) {
      customPreviewBase64 = copy.bytes.toString('base64');
      customPreviewMime = copy.mimeType;
    } else {
      customPreviewBase64 = encodeJpeg(decoded.width, decoded.height, decoded.data, 88).toString('base64');
      customPreviewMime = 'image/jpeg';
    }
  }
  if (loading) {
    const bytes = encodeJpeg(decoded.width, decoded.height, decoded.data, 90);
    const original = {
      bytes,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      label: `${sourceTitle} · 调前原图`,
      mimeType: 'image/jpeg',
    };
    const untouched = describeIspOriginal(beforeStats);
    const status = {
      mode: 'load',
      engine: 'pure_js_linear_10param_isp_v2',
      source: resolvedSource,
      ...(scene ? { scene: scene.id, sceneTitle: scene.title, shortTitle: scene.shortTitle } : { scene: 'custom', shortTitle: customLabel }),
      ...(sourcePath ? { imagePath: sourcePath } : {}),
      ...(sourceKind === 'attachment' ? { fromChatAttachment: true } : {}),
      ...(sourceKind === 'workbench' ? { fromWorkbenchUpload: true } : {}),
      ...(decoded.isRaw ? { bayerRaw: rawMeta } : {}),
      deviceUsed: false,
      applied: false,
      parameters: params,
      parameterSummary: formatIspParamSummary(params) + (shading ? ' 空间色偏校正' : ''),
      ...(keepWorkbenchVersion ? { workbenchKeepsCurrentVersion: true } : {}),
      previewView: 'before',
      dimensions: {
        original: [decoded.origWidth, decoded.origHeight],
        rendered: [decoded.width, decoded.height],
      },
      original: untouched,
      metrics: { before: beforeStats },
      ...(objective ? { objective } : {}),
      regressions: [],
      ...(colorShading ? { colorShading } : {}),
      diagnostics: [
        ...untouched.findings,
        ...wbNotes,
        ...(limitedNotes.length ? [`客观测量受限：${limitedNotes.map(entry => `${entry.id} ${entry.note}`).join('；')}。`] : []),
      ],
      comparison: { generated: false, layout: 'baseline_only', reason: 'original_only' },
      availableScenes: sceneCatalog.map(item => ({
        id: item.id, shortTitle: item.shortTitle, title: item.title, badge: item.badge,
      })),
      availablePresets: ISP_EXAMPLE_PRESETS,
      note: keepWorkbenchVersion
        ? '本轮只给调前原图：没有调参，没有生成对照图，工作台保持当前版本（parameters 是它现在的参数）。original 与 metrics.before 是原图的数值；带 measure 时 objective 各项的 before 与 after 相同，passed 判定的是原图。'
        : '本轮只载入原图：卡片是调前原图，没有调参，也没有生成对照图；工作台显示这张图，11 项参数为默认值，并把它记为第 1 版，之后可撤销回到原图。original 与 metrics.before 是原图的数值；带 measure 时 objective 各项的 before 与 after 相同，passed 判定的是原图。学员看过原图、要求调参后再自动调参。',
    };
    const savedReport = saveReport(status);
    return {
      status: savedReport ? { ...status, savedReport } : status,
      images: [original],
      preview: original,
      comparison: status.comparison,
      practiceSync: {
        mode: 'lab',
        source: 'chat',
        ...(scene ? { scene: scene.id } : { scene: 'custom' }),
        params,
        shading: shading ?? null,
        ...(keepWorkbenchVersion ? { pushHistory: false } : {}),
        ...(customPreviewBase64 ? {
          customImageBase64: customPreviewBase64,
          customImageMimeType: customPreviewMime,
          customImageLabel: customLabel,
        } : {}),
      },
    };
  }
  const measureOnly = Boolean(scaledSpec) && !wantAutoSolve && !shouldInheritParams && !preset &&
    !hasExplicitNumericParams && !hasExplicitDelta && !outputPath && !compareOutputPath;
  if (measureOnly) {
    const status = {
      mode: 'measure',
      engine: 'pure_js_linear_10param_isp_v2',
      source: resolvedSource,
      ...(scene ? { scene: scene.id, sceneTitle: scene.title, shortTitle: scene.shortTitle } : { scene: 'custom', shortTitle: customLabel }),
      ...(sourcePath ? { imagePath: sourcePath } : {}),
      ...(sourceKind === 'attachment' ? { fromChatAttachment: true } : {}),
      ...(sourceKind === 'workbench' ? { fromWorkbenchUpload: true } : {}),
      deviceUsed: false,
      applied: false,
      parameters: params,
      parameterSummary: formatIspParamSummary(params),
      dimensions: {
        original: [decoded.origWidth, decoded.origHeight],
        rendered: [decoded.width, decoded.height],
      },
      objective,
      regressions: [],
      diagnostics: [...wbNotes, ...(limitedNotes.length ? [`客观测量受限：${limitedNotes.map(entry => `${entry.id} ${entry.note}`).join('；')}。`] : [])],
      comparison: { generated: false, reason: 'measure_only' },
      note: '本轮只做客观测量，没有调整参数，也没有生成对照图，工作台保持当前版本。各项的调前数值在 objective.items 的 before。',
    };
    const savedReport = saveReport(status);
    return { status: savedReport ? { ...status, savedReport } : status };
  }
  if (adviceOnly) {
    return { status: {
      mode: 'recommend',
      deviceUsed: false,
      applied: false,
      scene: scene?.id ?? 'custom',
      goal,
      parameters: params,
      parameterSummary: formatIspParamSummary(params),
      autoSolver: autoMeta,
      candidateMetrics: {
        before: beforeStats,
        after: afterStats,
        ...(previousStats ? { previous: previousStats, vsPrevious: computeDeltaMetrics(previousStats, afterStats) } : {}),
      },
      regressions,
      ...(objective ? { objective } : {}),
      ...(neutralAnchor ? { neutralAnchor } : {}),
      ...(measuredTuning ? { measuredTuning } : {}),
      note: '候选值和指标来自离线试算。学员要看效果时，用同一图源和这组参数调用 tune。',
    } };
  }

  // Encode tuned JPEG & before/after vertical comparison JPEG in pure JS (zero Python!)
  const tunedJpeg = encodeJpeg(decoded.width, decoded.height, afterRgb, 90);
  const { topLabel, bottomLabel } = buildCompareAsciiLabels(params, wantAutoSolve);
  const cmp = composeCompareRgb(decoded.width, decoded.height, decoded.data, afterRgb, {
    topLabel,
    bottomLabel,
    barHeight: 30,
  });
  const compareJpeg = encodeJpeg(cmp.width, cmp.height, cmp.data, 88);

  // Optional exports: outputPath writes the tuned single frame, compareOutputPath the
  // before(top)/after(bottom) composite. savedOutput.kind says which one a path received.
  const describeExport = (kind, path, bytes, width, height) => ({
    kind,
    path,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    dimensions: [width, height],
  });
  let savedOutput = null;
  if (outputPath) {
    const outBytes = encodeExport(decoded.width, decoded.height, afterRgb, outputPath, 94);
    writeFileSync(outputPath, outBytes);
    savedOutput = describeExport('tuned', outputPath, outBytes, decoded.width, decoded.height);
  }
  let savedCompare = null;
  if (compareOutputPath) {
    const outBytes = encodeExport(cmp.width, cmp.height, cmp.data, compareOutputPath, 94);
    writeFileSync(compareOutputPath, outBytes);
    savedCompare = describeExport('comparison', compareOutputPath, outBytes, cmp.width, cmp.height);
  }

  const summary = formatIspParamSummary(params) + (shading ? ' 空间色偏校正' : '');
  const deltaMetrics = computeDeltaMetrics(beforeStats, afterStats);
  const diagnostics = buildIspDiagnosisNotes(beforeStats, afterStats, params, autoMeta);
  const warnings = [];
  if (objective?.regressions.length) {
    warnings.push(`客观指标变差：${objective.regressions.map(item => `${item.id} ${item.label} ${item.before} → ${item.after}`).join('；')}。若非本轮目标，可用 action:"undo" 回到上一版。`);
  }
  if (regressions.length) {
    warnings.push(`相对上一版变差：${formatIspRegressions(regressions)}。若非本轮目标，可用 action:"undo" 回到上一版，或回调对应参数后重试。`);
  }
  diagnostics.unshift(...warnings);
  diagnostics.push(...wbNotes);
  for (const [kind, trial] of Object.entries(measuredTuning ?? {})) {
    diagnostics.push(`${kind === 'denoise' ? '降噪' : '锐度'}按实测选参：${trial.note}。`);
  }
  if (limitedNotes.length) {
    diagnostics.push(`客观测量受限：${limitedNotes.map(item => `${item.id} ${item.note}`).join('；')}。`);
  }
  if (params.sharpness >= 1.55 && !diagnostics.some(m => m.includes('锐度 USM'))) {
    diagnostics.unshift(`锐度 USM 已推到 ${params.sharpness.toFixed(2)}，黑白高反差边缘会出现明显白边光晕（Overshoot），请用 2.5× 放大镜核查。`);
  }

  const compareSha = createHash('sha256').update(compareJpeg).digest('hex');
  const tunedSha = createHash('sha256').update(tunedJpeg).digest('hex');

  const compareAsset = {
    bytes: compareJpeg,
    sha256: compareSha,
    label: `${sourceTitle} · 前后对照（上调前/下调后） (${summary})`,
    mimeType: 'image/jpeg',
  };
  const tunedAsset = {
    bytes: tunedJpeg,
    sha256: tunedSha,
    label: `${sourceTitle} · 调优结果 (${summary})`,
    mimeType: 'image/jpeg',
  };
  const beforeAsset = view === 'before'
    ? (() => {
      const bytes = encodeJpeg(decoded.width, decoded.height, decoded.data, 90);
      return {
        bytes,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        label: `${sourceTitle} · 调前原图`,
        mimeType: 'image/jpeg',
      };
    })()
    : null;
  const previewAsset = view === 'tuned' ? tunedAsset : view === 'before' ? beforeAsset : compareAsset;

  // A round that leaves the parameters as they are must not become a version of its own.
  const unchanged = Boolean(previousParams) && ISP_PARAM_KEYS.every(key => previousParams[key] === params[key]) && !shadingChanged;
  const status = {
    mode: measuring ? 'measure' : 'lab',
    engine: 'pure_js_linear_10param_isp_v2',
    source: resolvedSource,
    ...(measuring ? { applied: false } : {}),
    ...(scene ? { scene: scene.id, sceneTitle: scene.title, shortTitle: scene.shortTitle } : { scene: 'custom', shortTitle: customLabel }),
    ...(sourcePath ? { imagePath: sourcePath } : {}),
    ...(sourceKind === 'attachment' ? { fromChatAttachment: true } : {}),
    ...(sourceKind === 'workbench' ? { fromWorkbenchUpload: true } : {}),
    ...(decoded.isRaw ? { bayerRaw: rawMeta } : {}),
    deviceUsed: false,
    inheritedPreviousParams: shouldInheritParams,
    ...(changedFromPrevious ? { changedFromPrevious } : {}),
    ...(appliedDelta ? { appliedDelta } : {}),
    ...(autoMeta ? { autoSolver: autoMeta, autoQuality } : {}),
    ...(preset ? { preset } : {}),
    ...(goal ? { goal } : {}),
    parameters: params,
    parameterSummary: summary,
    previewView: view,
    dimensions: {
      original: [decoded.origWidth, decoded.origHeight],
      rendered: [decoded.width, decoded.height],
    },
    metrics: {
      before: beforeStats,
      after: afterStats,
      delta: deltaMetrics,
      ...(previousStats ? { previous: previousStats, vsPrevious: computeDeltaMetrics(previousStats, afterStats) } : {}),
    },
    regressions,
    ...(objective ? { objective } : {}),
    ...(neutralAnchor ? { neutralAnchor } : {}),
    ...(measuredTuning ? { measuredTuning } : {}),
    ...(colorShading ? { colorShading } : {}),
    ...(shading ? { shading } : {}),
    diagnostics,
    ...(savedOutput ? { savedOutput } : {}),
    ...(savedCompare ? { savedCompare } : {}),
    availableScenes: sceneCatalog.map(item => ({
      id: item.id, shortTitle: item.shortTitle, title: item.title, badge: item.badge,
    })),
    availablePresets: ISP_EXAMPLE_PRESETS,
    note: measuring
      ? '本轮只做测量：对照图上方为原图，下方为所测版本（工作台当前参数或本轮指定的参数）。没有改动工作台和调参记录，也没有新增版本。'
      : '离线线性 RGB 图像调参。对照图上方为调前，下方为调后；previewView 为 tuned/before 时 Studio 卡片只显示该单帧。savedOutput 是调后单帧，savedCompare 是上下对照拼图。工作台是否收到结果以 workbenchSynced 为准。',
  };
  const savedReport = saveReport(status);

  return {
    status: savedReport ? { ...status, savedReport } : status,
    images: beforeAsset ? [compareAsset, tunedAsset, beforeAsset] : [compareAsset, tunedAsset],
    preview: previewAsset,
    comparison: { generated: true, layout: 'before_top_after_bottom' },
    practiceSync: measuring ? null : {
      mode: 'lab',
      source: 'chat',
      ...(scene ? { scene: scene.id } : { scene: 'custom' }),
      params,
      shading: shading ?? null,
      ...(unchanged ? { pushHistory: false } : {}),
      ...(goal ? { goal } : {}),
      ...(customPreviewBase64 ? {
        customImageBase64: customPreviewBase64,
        customImageMimeType: customPreviewMime,
        customImageLabel: customLabel,
      } : {}),
    },
  };
}
