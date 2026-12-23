/** Offline, explicitly approximate control-transfer preview and blind A/B review artifacts for camera auto tuning. */
import { createHash } from 'node:crypto';
import {
  analyzeVisionProcessedPng,
  decodeVisionRgbPng,
  encodeVisionRgbPng,
  type VisionRgbImage,
} from './vision-workshop-quality.js';
import { validateVisionCameraControls } from './vision-workshop-device.js';
import type { VisionCameraControls, VisionOutputStatistics } from './vision-workshop-domain-types.js';
import { visionControlSemantic, type VisionControlSemantic } from './vision-workshop-camera-capability.js';
import { VisionWorkshopError } from './vision-workshop-service.js';

export const VISION_AUTO_TUNE_PREVIEW_MODEL = 'approximate-control-transfer-v2';
export const VISION_BLIND_REVIEW_SCHEMA = 'rdk.vision-review.v1';

export interface VisionPreviewAppliedChange {
  key: string;
  semantic: VisionControlSemantic;
  from: number | boolean;
  to: number | boolean;
  effect: 'rgb_transfer' | 'auto_switch' | 'unmodeled';
  note: string;
}

export interface VisionPreviewTransform {
  model: typeof VISION_AUTO_TUNE_PREVIEW_MODEL;
  applied: VisionPreviewAppliedChange[];
  warnings: string[];
}

export interface VisionPreviewRenderResult {
  model: typeof VISION_AUTO_TUNE_PREVIEW_MODEL;
  applied: VisionPreviewAppliedChange[];
  warnings: string[];
  sourceWidth: number;
  sourceHeight: number;
  previewWidth: number;
  previewHeight: number;
  baseline: { statistics: VisionOutputStatistics };
  candidate: { statistics: VisionOutputStatistics; data: Buffer; sha256: string };
}

interface TransferParameters {
  offset: number;
  contrastGain: number;
  gammaExponent: number;
  saturationGain: number;
  redGain: number;
  blueGain: number;
  linearGain: number;
  sharpen: number;
}

const IDENTITY_TRANSFER: TransferParameters = {
  offset: 0, contrastGain: 1, gammaExponent: 1, saturationGain: 1, redGain: 1, blueGain: 1, linearGain: 1, sharpen: 0,
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** Approximate how each control change would move the encoded image; never a calibrated camera model. */
export function buildVisionPreviewTransform(controlsInput: VisionCameraControls, candidateInput: Record<string, number | boolean>): VisionPreviewTransform {
  const { applied, warnings } = analyzePreviewChanges(controlsInput, candidateInput).transform;
  return { model: VISION_AUTO_TUNE_PREVIEW_MODEL, applied, warnings };
}

function analyzePreviewChanges(controlsInput: VisionCameraControls, candidateInput: Record<string, number | boolean>): { params: TransferParameters; transform: VisionPreviewTransform } {
  const controls = validateVisionCameraControls(controlsInput);
  if (!candidateInput || typeof candidateInput !== 'object' || Array.isArray(candidateInput)) {
    throw new VisionWorkshopError('vision_auto_tune_input_invalid', 'Candidate control values must be an object', 400);
  }
  const entries = Object.entries(candidateInput);
  if (!entries.length) throw new VisionWorkshopError('vision_auto_tune_input_invalid', 'Supply at least one candidate control value', 400);
  if (entries.length > 64) throw new VisionWorkshopError('vision_auto_tune_input_invalid', 'At most 64 candidate control values are supported', 400);
  const params: TransferParameters = { ...IDENTITY_TRANSFER };
  const applied: VisionPreviewAppliedChange[] = [];
  const warnings: string[] = [];
  const addParams = (semantic: VisionControlSemantic, normalized: number, from: number, to: number) => {
    switch (semantic) {
      case 'brightness': params.offset = clamp(params.offset + normalized * 0.8, -0.6, 0.6); break;
      case 'contrast': params.contrastGain = clamp(params.contrastGain * (1 + normalized * 1.8), 0.2, 3.4); break;
      case 'gamma': params.gammaExponent = clamp(params.gammaExponent * (1 - normalized * 3), 0.25, 4); break;
      case 'saturation': params.saturationGain = clamp(params.saturationGain * (1 + normalized * 2), 0, 3.5); break;
      case 'whiteBalanceTemperature': {
        const temp = normalized * 2;
        params.redGain = clamp(params.redGain * (1 - temp), 0.3, 3);
        params.blueGain = clamp(params.blueGain * (1 + temp), 0.3, 3);
        break;
      }
      case 'exposureUs':
      case 'gain': {
        const ratio = from > 0 && to > 0 ? to / from : 1 + normalized;
        params.linearGain = clamp(params.linearGain * ratio, 0.15, 5);
        break;
      }
      case 'redGain': params.redGain = clamp(params.redGain * (1 + normalized * 1.6), 0.2, 4); break;
      case 'blueGain': params.blueGain = clamp(params.blueGain * (1 + normalized * 1.6), 0.2, 4); break;
      case 'sharpness': params.sharpen = clamp(params.sharpen + normalized * 1.5, -0.6, 0.9); break;
      default: break;
    }
  };
  const noteFor = (semantic: VisionControlSemantic) => semantic === 'brightness' ? '按控件范围归一化后近似线性亮度偏移'
    : semantic === 'contrast' ? '围绕中灰 0.5 的近似对比增益'
      : semantic === 'gamma' ? '对编码亮度做近似幂次变换'
        : semantic === 'saturation' ? '围绕亮度的近似饱和度缩放'
          : semantic === 'whiteBalanceTemperature' ? '按色温变化近似调整红/蓝通道比例'
            : semantic === 'exposureUs' || semantic === 'gain' ? '按曝光时间/增益比例近似缩放亮度'
              : semantic === 'redGain' || semantic === 'blueGain' ? '按 RGB 增益比例近似缩放通道'
                : semantic === 'sharpness' ? '按控件范围归一化后近似反锐化掩模（半径 1）'
                  : '近似通道/亮度缩放';
  for (const [key, value] of entries) {
    const row = controls[key];
    if (!row) throw new VisionWorkshopError('vision_auto_tune_input_invalid', `Unknown control key: ${key}`, 400);
    if (typeof row.value !== typeof value) throw new VisionWorkshopError('vision_auto_tune_input_invalid', `Control ${key} expects ${typeof row.value}`, 400);
    const semantic = visionControlSemantic(key, row.nativeName);
    if (row.writable === false) {
      warnings.push(`控件 ${key} 只读，预览忽略该候选值`);
      continue;
    }
    if (row.value === value) continue;
    if (typeof value === 'boolean') {
      applied.push({ key, semantic, from: row.value, to: value, effect: 'auto_switch', note: '自动开关本身不改变像素；其手动控件需另行给出目标值才会进入预览' });
      continue;
    }
    if (typeof value !== 'number' || typeof row.value !== 'number') continue;
    if (!Number.isFinite(value)) throw new VisionWorkshopError('vision_auto_tune_input_invalid', `Control ${key} value must be a finite number`, 400);
    if ('min' in row && typeof row.min === 'number' && typeof row.max === 'number') {
      if (value < row.min || value > row.max) throw new VisionWorkshopError('vision_auto_tune_input_invalid', `Control ${key} value ${value} is outside ${row.min}..${row.max}`, 400);
      const step = 'step' in row && typeof row.step === 'number' && row.step > 0 ? row.step : 0;
      if (step && Math.abs((value - row.min) / step - Math.round((value - row.min) / step)) > 1e-6) throw new VisionWorkshopError('vision_auto_tune_input_invalid', `Control ${key} value ${value} is not on step ${step}`, 400);
    }
    const from = row.value;
    const span = Math.max(1e-9, row.max - row.min);
    const normalized = (value - from) / span;
    const modeled: VisionControlSemantic[] = ['brightness', 'contrast', 'gamma', 'saturation', 'whiteBalanceTemperature', 'exposureUs', 'gain', 'redGain', 'blueGain', 'sharpness'];
    if (!modeled.includes(semantic)) {
      warnings.push(`控件 ${key}（${semantic}）未在近似迁移模型中渲染，请以在线复拍为准`);
      applied.push({ key, semantic, from, to: value, effect: 'unmodeled', note: '该控件不在此近似预览模型中渲染' });
      continue;
    }
    addParams(semantic, normalized, from, value);
    applied.push({ key, semantic, from, to: value, effect: 'rgb_transfer', note: noteFor(semantic) });
  }
  if (!applied.length) warnings.push('候选值与当前控制相同，预览与基线画面一致');
  return { params, transform: { model: VISION_AUTO_TUNE_PREVIEW_MODEL, applied, warnings } };
}

function applyUnsharp(image: VisionRgbImage, amount: number): VisionRgbImage {
  const { width, height, rgb } = image;
  const out = Buffer.alloc(rgb.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const base = (y * width + x) * 3;
      for (let channel = 0; channel < 3; channel++) {
        let sum = 0; let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const sy = y + dy; if (sy < 0 || sy >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const sx = x + dx; if (sx < 0 || sx >= width) continue;
            sum += rgb[(sy * width + sx) * 3 + channel]!; count++;
          }
        }
        const center = rgb[base + channel]!;
        out[base + channel] = Math.round(clamp(center + amount * (center - sum / count), 0, 255));
      }
    }
  }
  return { width, height, rgb: out };
}

function applyTransfer(image: VisionRgbImage, params: TransferParameters): VisionRgbImage {
  const { offset, contrastGain, gammaExponent, saturationGain, redGain, blueGain, linearGain, sharpen } = params;
  const out = Buffer.alloc(image.rgb.length);
  for (let index = 0; index < image.rgb.length; index += 3) {
    let r = (image.rgb[index]! / 255) * redGain * linearGain + offset;
    let g = (image.rgb[index + 1]! / 255) * linearGain + offset;
    let b = (image.rgb[index + 2]! / 255) * blueGain * linearGain + offset;
    if (contrastGain !== 1) {
      r = (r - 0.5) * contrastGain + 0.5;
      g = (g - 0.5) * contrastGain + 0.5;
      b = (b - 0.5) * contrastGain + 0.5;
    }
    r = clamp01(r); g = clamp01(g); b = clamp01(b);
    if (gammaExponent !== 1) {
      r = r ** gammaExponent; g = g ** gammaExponent; b = b ** gammaExponent;
    }
    if (saturationGain !== 1) {
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = clamp01(luma + (r - luma) * saturationGain);
      g = clamp01(luma + (g - luma) * saturationGain);
      b = clamp01(luma + (b - luma) * saturationGain);
    }
    out[index] = Math.round(clamp01(r) * 255);
    out[index + 1] = Math.round(clamp01(g) * 255);
    out[index + 2] = Math.round(clamp01(b) * 255);
  }
  const transformed: VisionRgbImage = { width: image.width, height: image.height, rgb: out };
  return sharpen !== 0 ? applyUnsharp(transformed, sharpen) : transformed;
}

/** Scale an RGB image to a target width using box averaging; never enlarges. */
export function scaleVisionRgbImage(image: VisionRgbImage, targetWidth: number): VisionRgbImage {
  const width = Math.max(1, Math.min(image.width, Math.round(targetWidth)));
  if (width === image.width) return image;
  const height = Math.max(1, Math.round(image.height * (width / image.width)));
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * image.height) / height); const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * image.height) / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * image.width) / width); const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * image.width) / width));
      let r = 0; let g = 0; let b = 0; let count = 0;
      for (let sy = y0; sy < y1 && sy < image.height; sy++) for (let sx = x0; sx < x1 && sx < image.width; sx++) {
        const source = (sy * image.width + sx) * 3;
        r += image.rgb[source]!; g += image.rgb[source + 1]!; b += image.rgb[source + 2]!; count++;
      }
      const target = (y * width + x) * 3;
      rgb[target] = Math.round(r / count); rgb[target + 1] = Math.round(g / count); rgb[target + 2] = Math.round(b / count);
    }
  }
  return { width, height, rgb };
}

/** Fit an RGB image into both a width and encoded byte budget by successive deterministic downscales. */
export async function fitVisionRgbPng(image: VisionRgbImage, maxWidth: number, maxEncodedBytes: number): Promise<{ data: Buffer; width: number; height: number; sha256: string }> {
  let width = Math.min(image.width, maxWidth);
  for (;;) {
    const scaled = scaleVisionRgbImage(image, width);
    const data = await encodeVisionRgbPng(scaled);
    if (data.length <= maxEncodedBytes || scaled.width <= 48) {
      return { data, width: scaled.width, height: scaled.height, sha256: createHash('sha256').update(data).digest('hex') };
    }
    width = Math.max(48, Math.floor(scaled.width * 0.8));
  }
}

export interface VisionPreviewRenderOptions { maxWidth?: number; maxEncodedBytes?: number }

/**
 * Render an explicitly simulated preview of candidate controls over an archived PNG frame.
 * The output is a local deterministic approximation: it is not a device capture and not a calibrated ISP model.
 */
export async function renderVisionAutoTunePreview(
  sourcePng: Buffer,
  controlsInput: VisionCameraControls,
  candidateValues: Record<string, number | boolean>,
  options: VisionPreviewRenderOptions = {},
): Promise<VisionPreviewRenderResult> {
  const maxWidth = Math.min(1280, Math.max(96, Math.floor(options.maxWidth ?? 960)));
  const maxEncodedBytes = Math.max(16_384, Math.floor(options.maxEncodedBytes ?? 900_000));
  const { params, transform } = analyzePreviewChanges(controlsInput, candidateValues);
  const source = await decodeVisionRgbPng(sourcePng);
  let width = Math.min(source.width, maxWidth);
  for (;;) {
    const baselineImage = scaleVisionRgbImage(source, width);
    const candidateImage = applyTransfer(baselineImage, params);
    const baselineData = await encodeVisionRgbPng(baselineImage);
    const candidateData = await encodeVisionRgbPng(candidateImage);
    if (candidateData.length <= maxEncodedBytes || baselineImage.width <= 48) {
      return {
        model: VISION_AUTO_TUNE_PREVIEW_MODEL,
        applied: transform.applied,
        warnings: transform.warnings,
        sourceWidth: source.width,
        sourceHeight: source.height,
        previewWidth: baselineImage.width,
        previewHeight: baselineImage.height,
        baseline: { statistics: await analyzeVisionProcessedPng(baselineData) },
        candidate: { statistics: await analyzeVisionProcessedPng(candidateData), data: candidateData, sha256: createHash('sha256').update(candidateData).digest('hex') },
      };
    }
    width = Math.max(48, Math.floor(baselineImage.width * 0.8));
  }
}
