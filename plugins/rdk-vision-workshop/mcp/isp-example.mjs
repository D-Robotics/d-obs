import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const sceneCatalog = JSON.parse(readFileSync(new URL('../web/isp-example/scenes.json', import.meta.url), 'utf8')).scenes;
const sceneMap = new Map(sceneCatalog.map(item => [item.id, item]));
export const ISP_EXAMPLE_SCENES = sceneCatalog.map(item => item.id);

const codecUrl = new URL('./isp-codec.mjs', import.meta.url);
const codec = existsSync(codecUrl) ? await import(codecUrl.href) : null;
const baselineCache = new Map();
const renderedCache = new Map();

function loadBaseline(scene) {
  let cached = baselineCache.get(scene.id);
  if (cached) return cached;
  const raw = readFileSync(sceneImageUrl(scene, 'gamma-20'));
  const decoded = codec
    ? (scene.ext === 'png' ? codec.decodePng(raw) : codec.decodeJpeg(raw))
    : null;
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
  if (!codec) return null;

  const cacheKey = `${scene.id}:${kind}:${index}`;
  const hit = renderedCache.get(cacheKey);
  if (hit) return [scene.mimeType, hit];

  const { raw, decoded } = loadBaseline(scene);
  let bytes;
  if (kind === 'gamma' && index === 20) {
    bytes = raw;
  } else {
    const gamma = index / 20;
    const adjusted = codec.applyGammaRgb(decoded.data, gamma);
    if (kind === 'gamma') {
      bytes = scene.ext === 'png'
        ? codec.encodePng(decoded.width, decoded.height, adjusted)
        : codec.encodeJpeg(decoded.width, decoded.height, adjusted, 88);
    } else {
      const barHeight = scene.ext === 'png' ? 36 : 30;
      const cmp = codec.composeCompareRgb(decoded.width, decoded.height, decoded.data, adjusted, {
        topLabel: 'BASELINE  GAMMA 1.00',
        bottomLabel: 'CANDIDATE  GAMMA ' + gamma.toFixed(2),
        barHeight,
      });
      bytes = scene.ext === 'png'
        ? codec.encodePng(cmp.width, cmp.height, cmp.data)
        : codec.encodeJpeg(cmp.width, cmp.height, cmp.data, 86);
    }
  }
  renderedCache.set(cacheKey, bytes);
  return [scene.mimeType, bytes];
}

export const ISP_EXAMPLE_PRESETS = [
  'recommended',
  'lowlight_rescue',
  'dehaze',
  'cool_wb',
  'warm_wb',
  'sharp_detail',
  'over_sharpen_demo',
  'reset',
];

const NAMED_PRESETS = {
  lowlight_rescue: { exposureEv: 0.7, gamma: 0.70, brightness: 4, contrast: 1.10, saturation: 1.10, wbShift: 0, sharpness: 0.35 },
  dehaze: { exposureEv: -0.1, gamma: 1.20, brightness: -18, contrast: 1.55, saturation: 1.45, wbShift: -4, sharpness: 0.50 },
  cool_wb: { exposureEv: 0.1, gamma: 0.95, brightness: 0, contrast: 1.05, saturation: 1.10, wbShift: -36, sharpness: 0.25 },
  warm_wb: { exposureEv: 0, gamma: 0.95, brightness: 0, contrast: 1.05, saturation: 1.10, wbShift: 24, sharpness: 0.20 },
  sharp_detail: { exposureEv: 0, gamma: 0.95, brightness: 0, contrast: 1.15, saturation: 1.25, wbShift: 0, sharpness: 1.10 },
  over_sharpen_demo: { exposureEv: 0, gamma: 1.00, brightness: 0, contrast: 1.20, saturation: 1.30, wbShift: 0, sharpness: 2.00 },
  reset: { exposureEv: 0, gamma: 1.00, brightness: 0, contrast: 1.00, saturation: 1.00, wbShift: 0, sharpness: 0 },
};

const PARAM_BOUNDS = {
  exposureEv: [-2, 2],
  gamma: [0.55, 1.45],
  brightness: [-60, 60],
  contrast: [0.5, 1.8],
  saturation: [0, 2],
  wbShift: [-50, 50],
  sharpness: [0, 2],
};

const ALLOWED_KEYS = new Set([
  'scene', 'imagePath', 'preset', 'goal', 'outputPath',
  ...Object.keys(PARAM_BOUNDS),
]);

const LAB_TRIGGER_KEYS = [
  'imagePath', 'preset', 'goal', 'outputPath',
  'exposureEv', 'brightness', 'contrast', 'saturation', 'wbShift', 'sharpness',
];

const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);
const ALLOWED_OUTPUT_EXTS = new Set(['.jpg', '.jpeg', '.png']);
const MAX_LOCAL_IMAGE_BYTES = 24 * 1024 * 1024;

function sceneImageUrl(scene, name) {
  const rel = scene.id === 'chart'
    ? '../web/isp-example/' + name + '.' + scene.ext
    : '../web/isp-example/' + scene.id + '/' + name + '.' + scene.ext;
  return new URL(rel, import.meta.url);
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

function withHint(code, hint) {
  return Object.assign(new Error(code), { hint });
}

function formatParamSummary(p) {
  const parts = [];
  if (Math.abs(p.exposureEv) > 1e-6) parts.push((p.exposureEv > 0 ? '+' : '') + p.exposureEv.toFixed(1) + 'EV');
  if (Math.abs(p.gamma - 1) > 1e-6) parts.push('γ' + p.gamma.toFixed(2));
  if (Math.abs(p.brightness) > 1e-6) parts.push('亮' + (p.brightness > 0 ? '+' : '') + Math.round(p.brightness));
  if (Math.abs(p.contrast - 1) > 1e-6) parts.push('对比' + p.contrast.toFixed(2));
  if (Math.abs(p.saturation - 1) > 1e-6) parts.push('饱和' + p.saturation.toFixed(2));
  if (Math.abs(p.wbShift) > 1e-6) parts.push('色温' + (p.wbShift > 0 ? '+' : '') + Math.round(p.wbShift));
  if (p.sharpness > 1e-6) parts.push('锐度' + p.sharpness.toFixed(2));
  return parts.length ? parts.join(' ') : '原始未调';
}

const PYTHON_ISP_RENDERER = String.raw`
import base64, io, json, math, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

job = json.loads(sys.argv[1])
src_path = job["sourcePath"]
p = job["params"]
title = job["title"]
summary = job["summary"]
goal = job.get("goal") or ""
output_path = job.get("outputPath") or ""

im = Image.open(src_path)
im = ImageOps.exif_transpose(im).convert("RGB")
orig_w, orig_h = im.size
max_w = 840
if orig_w > max_w:
    scale = max_w / float(orig_w)
    nw = max(2, int(round(orig_w * scale)) & ~1)
    nh = max(2, int(round(orig_h * scale)) & ~1)
    work = im.resize((nw, nh), Image.Resampling.LANCZOS)
else:
    work = im

def apply_pipeline(pil_im, params):
    a = np.asarray(pil_im, dtype=np.float32) / 255.0
    ev = float(params["exposureEv"])
    gamma = float(params["gamma"])
    bright = float(params["brightness"]) / 255.0
    contrast = float(params["contrast"])
    sat = float(params["saturation"])
    wb = float(params["wbShift"])
    sharp = float(params["sharpness"])

    exp_mul = 2.0 ** ev
    r_wb = 1.0 + (wb / 100.0) * 0.78 if wb >= 0 else 1.0 + (wb / 100.0) * 0.55
    b_wb = 1.0 + (-wb / 100.0) * 0.95 if wb <= 0 else 1.0 - (wb / 100.0) * 0.55
    muls = np.array([exp_mul * r_wb, exp_mul, exp_mul * b_wb], dtype=np.float32)

    v = np.clip(a * muls, 0.0, 1.0)
    if abs(gamma - 1.0) > 1e-6:
        v = np.power(v, gamma)
    if abs(contrast - 1.0) > 1e-6:
        v = (v - 0.5) * contrast + 0.5
    if abs(bright) > 1e-6:
        v = v + bright
    v = np.clip(v, 0.0, 1.0)
    if abs(sat - 1.0) > 1e-4:
        luma = (0.2126 * v[:, :, 0] + 0.7152 * v[:, :, 1] + 0.0722 * v[:, :, 2])[..., None]
        v = np.clip(luma + (v - luma) * sat, 0.0, 1.0)
    if sharp > 1e-4 and v.shape[0] > 2 and v.shape[1] > 2:
        y = 0.2126 * v[:, :, 0] + 0.7152 * v[:, :, 1] + 0.0722 * v[:, :, 2]
        pad = np.pad(y, 1, mode="edge")
        blur = (
            pad[:-2, :-2] + 2 * pad[:-2, 1:-1] + pad[:-2, 2:] +
            2 * pad[1:-1, :-2] + 4 * pad[1:-1, 1:-1] + 2 * pad[1:-1, 2:] +
            pad[2:, :-2] + 2 * pad[2:, 1:-1] + pad[2:, 2:]
        ) / 16.0
        v = np.clip(v + (y - blur)[..., None] * (sharp * 1.45), 0.0, 1.0)
    return Image.fromarray(np.clip(np.round(v * 255.0), 0, 255).astype(np.uint8))

def measure(pil_im):
    s = pil_im.resize((240, 135), Image.Resampling.BILINEAR)
    arr = np.asarray(s, dtype=np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    y = 0.299 * r + 0.587 * g + 0.114 * b
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    sat = np.where(mx > 0, ((mx - mn) / np.maximum(mx, 1e-6)) * 255.0, 0.0)
    gx = np.abs(np.diff(y, axis=1))[:-1, :]
    gy = np.abs(np.diff(y, axis=0))[:, :-1]
    edge = float((gx.mean() + gy.mean()) / 2.0)
    return {
        "meanLuma": round(float(y.mean()), 2),
        "darkPct": round(float((y < 16).mean() * 100.0), 2),
        "clipPct": round(float((y > 248).mean() * 100.0), 2),
        "meanSat": round(float(sat.mean()), 2),
        "edgeSharpness": round(edge, 2),
        "meanRgb": [round(float(r.mean()), 1), round(float(g.mean()), 1), round(float(b.mean()), 1)],
    }

tuned = apply_pipeline(work, p)
m_before = measure(work)
m_after = measure(tuned)
m_delta = {
    k: round(m_after[k] - m_before[k], 2)
    for k in ("meanLuma", "darkPct", "clipPct", "meanSat", "edgeSharpness")
}

diagnostics = []
if m_after["clipPct"] > 12.0 and m_after["clipPct"] > m_before["clipPct"] + 3.0:
    diagnostics.append(f"高光裁切升至 {m_after['clipPct']:.1f}%（+{m_delta['clipPct']:.1f}%），存在亮部溢出风险，建议微降 exposureEv 或调高 gamma。")
if m_after["darkPct"] > 18.0 and m_after["darkPct"] > m_before["darkPct"] + 4.0:
    diagnostics.append(f"暗部死黑占比升至 {m_after['darkPct']:.1f}%（+{m_delta['darkPct']:.1f}%），建议压低 gamma 或适度提升 exposureEv / brightness。")
if float(p["sharpness"]) >= 1.5:
    diagnostics.append(f"锐度 USM 已达 {float(p['sharpness']):.2f}，高反差边缘可能出现白边光晕与噪点放大，日常建议控制在 0.35–1.10。")
if m_after["meanSat"] > 110.0 and m_after["meanSat"] > m_before["meanSat"] + 15.0:
    diagnostics.append(f"平均饱和度达到 {m_after['meanSat']:.1f}，请留意高纯度红/黄区域是否色彩溢出。")
rb_before = abs(m_before["meanRgb"][0] - m_before["meanRgb"][2])
rb_after = abs(m_after["meanRgb"][0] - m_after["meanRgb"][2])
if abs(float(p["wbShift"])) >= 8 and rb_after < rb_before - 10:
    diagnostics.append(f"白平衡明显收敛：红蓝通道差由 {rb_before:.1f} 降至 {rb_after:.1f}（RGB {m_after['meanRgb']}）。")
if not diagnostics:
    diagnostics.append("曝光、动态范围、色彩与锐度变化均衡，未触发明显裁切或过锐告警。")

def pick_font(size):
    for fp in (
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        if os.path.isfile(fp):
            try:
                return ImageFont.truetype(fp, size)
            except Exception:
                pass
    return ImageFont.load_default()

font_hd = pick_font(15)
font_sm = pick_font(13)
w, h = work.size
bar_h = 34
foot_h = 44 if goal else 34
canvas = Image.new("RGB", (w, bar_h + h + bar_h + h + foot_h), (16, 25, 42))
draw = ImageDraw.Draw(canvas)
draw.text((14, 9), f"基线 · 原始画面（{title}）", fill=(228, 238, 255), font=font_hd)
canvas.paste(work, (0, bar_h))
y_mid = bar_h + h
draw.text((14, y_mid + 9), f"调优 · {summary}", fill=(147, 197, 253), font=font_hd)
canvas.paste(tuned, (0, y_mid + bar_h))
y_foot = y_mid + bar_h + h
metrics_line = (
    f"均亮Y {m_before['meanLuma']:.1f}->{m_after['meanLuma']:.1f}  |  "
    f"暗部 {m_before['darkPct']:.1f}%->{m_after['darkPct']:.1f}%  |  "
    f"高光裁切 {m_before['clipPct']:.1f}%->{m_after['clipPct']:.1f}%  |  "
    f"饱和 {m_before['meanSat']:.1f}->{m_after['meanSat']:.1f}  |  "
    f"锐度 {m_before['edgeSharpness']:.1f}->{m_after['edgeSharpness']:.1f}"
)
draw.text((14, y_foot + 9), metrics_line, fill=(203, 213, 225), font=font_sm)
if goal:
    draw.text((14, y_foot + 25), f"目标：{goal[:60]}", fill=(148, 163, 184), font=font_sm)

def to_jpg_b64(pil_im, q=88):
    buf = io.BytesIO()
    pil_im.save(buf, format="JPEG", quality=q, optimize=True)
    return base64.b64encode(buf.getvalue()).decode("ascii")

saved_info = None
if output_path:
    # Export at original resolution (up to 1920px) so saved user photos stay sharp
    export_src = im if max(orig_w, orig_h) <= 1920 else im.resize(
        (int(round(orig_w * 1920 / max(orig_w, orig_h))), int(round(orig_h * 1920 / max(orig_w, orig_h)))),
        Image.Resampling.LANCZOS,
    )
    export_img = apply_pipeline(export_src, p)
    ext = os.path.splitext(output_path)[1].lower()
    if ext == ".png":
        export_img.save(output_path, format="PNG")
    else:
        export_img.save(output_path, format="JPEG", quality=92, optimize=True)
    saved_info = {"path": output_path, "width": export_img.width, "height": export_img.height}

print(json.dumps({
    "width": w,
    "height": h,
    "originalWidth": orig_w,
    "originalHeight": orig_h,
    "metrics": {"before": m_before, "after": m_after, "delta": m_delta},
    "diagnostics": diagnostics,
    "compareB64": to_jpg_b64(canvas, 86),
    "tunedB64": to_jpg_b64(tuned, 88),
    "baseB64": to_jpg_b64(work, 88),
    "saved": saved_info,
}))
`;

function renderMultiParamIsp({ sourcePath, title, params, goal, outputPath }) {
  const summary = formatParamSummary(params);
  let raw;
  try {
    raw = execFileSync('python3', ['-c', PYTHON_ISP_RENDERER, JSON.stringify({
      sourcePath,
      title,
      params,
      summary,
      goal: goal ?? '',
      outputPath: outputPath ?? '',
    })], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 15000 });
  } catch (err) {
    throw withHint('isp_example_render_failed', '多参数 ISP 渲染失败，请确认本机 python3 已安装 Pillow 与 NumPy，且输入图片可正常解码。' + (err?.stderr ? ' ' + String(err.stderr).slice(0, 160) : ''));
  }
  const parsed = JSON.parse(raw);
  const mkImg = (b64, label) => {
    const bytes = Buffer.from(b64, 'base64');
    return { bytes, sha256: createHash('sha256').update(bytes).digest('hex'), label, mimeType: 'image/jpeg' };
  };
  return {
    ...parsed,
    summary,
    baseImage: mkImg(parsed.baseB64, title + ' · 基线'),
    tunedImage: mkImg(parsed.tunedB64, title + ' · ' + summary),
    compareImage: mkImg(parsed.compareB64, title + ' · ' + summary),
  };
}

export function ispExample(args = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('invalid_arguments');
  if (Object.keys(args).some(key => !ALLOWED_KEYS.has(key))) throw new Error('invalid_arguments');
  if (args.scene !== undefined && args.imagePath !== undefined) {
    throw withHint('isp_example_source_conflict', 'scene（内置场景）与 imagePath（本地图片）只能二选一。');
  }

  const isLabCall = LAB_TRIGGER_KEYS.some(key => args[key] !== undefined);

  // Fast, byte-exact backward-compatible pre-rendered single-Gamma path
  if (!isLabCall) {
    const { gamma = 1, scene: sceneId = 'chart' } = args;
    if (typeof sceneId !== 'string' || !sceneMap.has(sceneId)) throw new Error('isp_example_scene_unknown');
    const scene = sceneMap.get(sceneId);
    const index = Math.round(gamma * 20);
    if (typeof gamma !== 'number' || !Number.isFinite(gamma) || index < 11 || index > 29 ||
        Math.abs(gamma - index / 20) > 1e-9) throw new Error('isp_example_gamma_out_of_range');
    const labelPrefix = scene.id === 'chart' ? '课堂合成测试卡' : scene.shortTitle;
    const baseline = readImage(scene, 'gamma-20', labelPrefix + ' · Gamma 1.00');
    const images = [baseline];
    const caption = 'Gamma 1.00 → ' + (index / 20).toFixed(2);
    const preview = index === 20 ? baseline : readImage(scene, 'compare-' + index, labelPrefix + ' · ' + caption);
    if (index !== 20) images.push(readImage(scene, 'gamma-' + index, labelPrefix + ' · Gamma ' + (index / 20).toFixed(2)));
    return {
      status: {
        source: scene.source,
        mode: 'gamma',
        scene: scene.id,
        sceneTitle: scene.title,
        captureSummary: scene.captureSummary,
        parameter: 'gamma',
        baseline: 1,
        gamma: index / 20,
        range: { min: 0.55, max: 1.45, step: 0.05 },
        deviceUsed: false,
        observation: scene.observation,
        ...(scene.diagnosis ? { diagnosis: scene.diagnosis } : {}),
        ...(scene.recommendedLab ? { recommendedLab: scene.recommendedLab, recommendedNote: scene.recommendedNote } : {}),
        ...(scene.device ? { device: scene.device, date: scene.date, frameId: scene.frameId, sourceImageSha256: scene.sourceImageSha256, readbackHash: scene.readbackHash } : {}),
        availableScenes: sceneCatalog.map(item => ({ id: item.id, title: item.shortTitle, source: item.source, recommendedGamma: item.recommendedGamma, diagnosis: item.diagnosis })),
      },
      images,
      preview,
      practiceSync: { mode: 'gamma', scene: scene.id, gamma: index / 20 },
    };
  }

  // Full 7-parameter natural-language ISP path (supports 7 built-in scenes + arbitrary local imagePath!)
  let scene = null;
  let sourcePath;
  let title;
  let sourceKind;
  if (args.imagePath !== undefined) {
    if (typeof args.imagePath !== 'string' || !args.imagePath.trim() || args.imagePath.includes('\0') || !isAbsolute(args.imagePath)) {
      throw withHint('isp_example_image_invalid', 'imagePath 必须是本机存在的绝对图片路径（支持 .jpg/.jpeg/.png/.webp/.bmp）。');
    }
    const ext = extname(args.imagePath).toLowerCase();
    if (!ALLOWED_IMAGE_EXTS.has(ext) || !existsSync(args.imagePath)) {
      throw withHint('isp_example_image_invalid', '未找到可读取的本地图片文件（支持 .jpg/.jpeg/.png/.webp/.bmp）。');
    }
    const st = statSync(args.imagePath);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_LOCAL_IMAGE_BYTES) {
      throw withHint('isp_example_image_too_large', '本地图片文件为空或超过 24 MB 上限。');
    }
    sourcePath = args.imagePath;
    title = '本地图片 · ' + basename(args.imagePath);
    sourceKind = 'local_image_7param_isp_sim';
  } else {
    const sceneId = args.scene ?? 'lowlight';
    if (typeof sceneId !== 'string' || !sceneMap.has(sceneId)) throw new Error('isp_example_scene_unknown');
    scene = sceneMap.get(sceneId);
    sourcePath = fileURLToPath(sceneImageUrl(scene, 'gamma-20'));
    title = scene.shortTitle;
    sourceKind = scene.source + '_7param_isp_sim';
  }

  if (args.preset !== undefined) {
    if (typeof args.preset !== 'string' || !ISP_EXAMPLE_PRESETS.includes(args.preset)) {
      throw withHint('isp_example_preset_unknown', 'preset 仅支持：' + ISP_EXAMPLE_PRESETS.join(', '));
    }
  }
  if (args.goal !== undefined && (typeof args.goal !== 'string' || args.goal.length > 180)) {
    throw new Error('invalid_arguments');
  }
  let outputPath = '';
  if (args.outputPath !== undefined) {
    if (typeof args.outputPath !== 'string' || !args.outputPath.trim() || args.outputPath.includes('\0') || !isAbsolute(args.outputPath)) {
      throw withHint('isp_example_output_invalid', 'outputPath 必须是绝对路径且以 .jpg/.jpeg/.png 结尾。');
    }
    if (!ALLOWED_OUTPUT_EXTS.has(extname(args.outputPath).toLowerCase()) || !existsSync(dirname(args.outputPath))) {
      throw withHint('isp_example_output_invalid', 'outputPath 须位于已存在目录中且扩展名为 .jpg/.jpeg/.png。');
    }
    outputPath = args.outputPath;
  }

  // Merge preset defaults + explicit parameter overrides
  let baseParams = { ...NAMED_PRESETS.reset };
  if (args.preset === 'recommended') {
    if (scene?.recommendedLab) baseParams = { ...baseParams, ...scene.recommendedLab };
  } else if (args.preset) {
    baseParams = { ...baseParams, ...NAMED_PRESETS[args.preset] };
  }

  const params = { ...baseParams };
  for (const [key, [min, max]] of Object.entries(PARAM_BOUNDS)) {
    if (args[key] !== undefined) {
      const val = args[key];
      if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
        throw withHint('isp_example_param_out_of_range', `参数 ${key} 超出允许范围 [${min}, ${max}]。`);
      }
      params[key] = val;
    }
  }

  const rendered = renderMultiParamIsp({
    sourcePath,
    title,
    params,
    goal: args.goal?.trim(),
    outputPath,
  });

  const savedSha256 = rendered.saved?.path
    ? createHash('sha256').update(readFileSync(rendered.saved.path)).digest('hex')
    : undefined;

  return {
    status: {
      source: sourceKind,
      mode: 'lab',
      ...(scene ? { scene: scene.id, sceneTitle: scene.title, captureSummary: scene.captureSummary, diagnosis: scene.diagnosis, observation: scene.observation, recommendedNote: scene.recommendedNote } : { imagePath: sourcePath, sceneTitle: title }),
      ...(args.preset ? { preset: args.preset } : {}),
      ...(args.goal ? { goal: args.goal.trim() } : {}),
      parameter: 'multi_isp_lab',
      parameters: params,
      parameterSummary: rendered.summary,
      gamma: params.gamma,
      deviceUsed: false,
      dimensions: { previewWidth: rendered.width, previewHeight: rendered.height, originalWidth: rendered.originalWidth, originalHeight: rendered.originalHeight },
      metrics: rendered.metrics,
      diagnostics: rendered.diagnostics,
      ...(rendered.saved ? { savedOutput: { ...rendered.saved, sha256: savedSha256 } } : {}),
      availableScenes: sceneCatalog.map(item => ({ id: item.id, title: item.shortTitle, source: item.source, recommendedGamma: item.recommendedGamma, diagnosis: item.diagnosis })),
      availablePresets: ISP_EXAMPLE_PRESETS,
    },
    images: [rendered.baseImage, rendered.tunedImage],
    preview: rendered.compareImage,
    practiceSync: {
      mode: 'lab',
      ...(scene ? { scene: scene.id } : { customImageBase64: rendered.baseB64, customImageMimeType: 'image/jpeg', customImageLabel: title }),
      params,
      ...(args.goal ? { goal: args.goal.trim() } : {}),
    },
  };
}
