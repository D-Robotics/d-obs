/**
 * Objective observations of saved ISP output bytes; these are not image-quality scores.
 *
 * Every step that touches pixels (parsing, inflation, reverse filtering, sampling) runs in the codec
 * worker thread, see vision-workshop-codec-worker.ts. This module keeps the public signatures, the
 * externally visible error type and the target-chart asset encoder.
 */
import { crc32, deflate as deflateOnThreadPool } from 'node:zlib';
import { promisify } from 'node:util';
import { CodecJobError, runCodecJob } from './vision-workshop-codec-pool.js';
import { VISION_TARGET_COLUMNS, VISION_TARGET_PATCHES, VISION_TARGET_ROWS, type PngMeasureOutcome, type VisionDebugMeasure, type VisionModelPreview, type VisionTargetAnalysis } from './vision-workshop-codec-worker.js';
import type { VisionOutputRoi, VisionOutputStatistics, VisionRgbImage } from './vision-workshop-domain-types.js';

export { VISION_TARGET_COLUMNS, VISION_TARGET_PATCHES, VISION_TARGET_ROWS, deltaE76, srgbToLab } from './vision-workshop-codec-worker.js';
export type { VisionTargetAnalysis, VisionTargetPatch, VisionTargetPatchObservation } from './vision-workshop-codec-worker.js';
export type { VisionRgbImage } from './vision-workshop-domain-types.js';

// 与 deflateSync 使用相同的 zlib 默认参数，IDAT 字节不变；压缩本身改在 libuv 线程池执行。
const deflate = promisify(deflateOnThreadPool);

export interface VisionOutputDelta {
  meanLuma: number; stdLuma: number; nearBlackRatio: number; nearWhiteRatio: number;
  edgeGradientMean?: number; flatPatchNoiseProxy?: number;
  channelMeans: { r: number; g: number; b: number };
}
export interface VisionOutputComparison {
  baseline: VisionOutputStatistics; candidate: VisionOutputStatistics;
  delta: VisionOutputDelta; method: 'png-output-comparison'; limitations: string[];
}
export type VisionQualityErrorCode = 'vision_quality_invalid_png' | 'vision_quality_unavailable' | 'vision_quality_invalid_roi' | 'vision_quality_dimension_mismatch' | 'vision_quality_limit_exceeded';
export class VisionQualityError extends Error {
  constructor(public readonly code: VisionQualityErrorCode, public readonly reason: string, public readonly status: number) {
    super(code); this.name = 'VisionQualityError';
  }
}

const MAX_ENCODED_BYTES = 64 * 1024 * 1024;
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const INVALID = (reason: string): never => { throw new VisionQualityError('vision_quality_invalid_png', reason, 400); };
const LIMIT = (reason: string): never => { throw new VisionQualityError('vision_quality_limit_exceeded', reason, 413); };

type PngRefusal = Exclude<PngMeasureOutcome<unknown>, { ok: true }>;
/** Rebuild the worker's refusal as this module's error; the code, reason and status cross the thread intact. */
function refused(outcome: PngRefusal): never {
  throw new VisionQualityError(outcome.code as VisionQualityErrorCode, outcome.reason, outcome.status);
}
async function qualityJob<T>(job: Parameters<typeof runCodecJob>[0]): Promise<T> {
  try { return await runCodecJob<T>(job); }
  catch (error) {
    if (error instanceof CodecJobError && error.code !== undefined) throw new VisionQualityError(error.code as VisionQualityErrorCode, error.message, error.status ?? 400);
    throw error;
  }
}
const measureStatistics = (data: Buffer, roi?: VisionOutputRoi): Promise<PngMeasureOutcome<VisionOutputStatistics>> =>
  runCodecJob<PngMeasureOutcome<VisionOutputStatistics>>({ kind: 'png-statistics', data, roi });

/** All means and population standard deviation use normalized [0,1] output code values. */
export async function analyzeVisionProcessedPng(data: Buffer, roi?: VisionOutputRoi): Promise<VisionOutputStatistics> {
  const outcome = await measureStatistics(data, roi);
  if (!outcome.ok) return refused(outcome);
  return outcome.value;
}

/** Keep orientation and sample budget stable across analyses of the same frame dimensions. */
export async function analyzeVisionDebugPng(data: Buffer): Promise<VisionDebugMeasure> {
  const outcome = await runCodecJob<PngMeasureOutcome<VisionDebugMeasure>>({ kind: 'png-debug-regions', data });
  if (!outcome.ok) return refused(outcome);
  return outcome.value;
}

/** A bounded viewing derivative; the archived sensor/ISP output remains unchanged. */
export function prepareVisionModelPng(source: Buffer): Promise<VisionModelPreview> {
  return qualityJob({ kind: 'png-model-preview', source });
}

/** Candidate-minus-baseline observations; matching dimensions do not imply matching capture evidence. */
export async function compareVisionProcessedPng(before: Buffer, after: Buffer, roi?: VisionOutputRoi): Promise<VisionOutputComparison> {
  if (Buffer.isBuffer(before) && Buffer.isBuffer(after) && before.length + after.length > MAX_ENCODED_BYTES) return LIMIT('Paired PNG encoded input exceeds 64 MiB');
  const [beforeImage, afterImage] = await Promise.all([measureStatistics(before, roi), measureStatistics(after, roi)]);
  if (!beforeImage.ok && beforeImage.stage === 'parse') return refused(beforeImage);
  if (!afterImage.ok && afterImage.stage === 'parse') return refused(afterImage);
  const beforePng = beforeImage.png!; const afterPng = afterImage.png!;
  if (beforePng.width !== afterPng.width || beforePng.height !== afterPng.height) throw new VisionQualityError('vision_quality_dimension_mismatch', 'Paired ISP outputs must have the same dimensions', 409);
  // 原实现只按基线尺寸校验 ROI，且先于任一图像解码；两图尺寸已确认一致，基线的 ROI 拒绝即原来的拒绝。
  if (!beforeImage.ok) return refused(beforeImage);
  if (!afterImage.ok) return refused(afterImage);
  const baseline = beforeImage.value; const candidate = afterImage.value;
  const delta: VisionOutputDelta = {
    meanLuma: candidate.meanLuma - baseline.meanLuma, stdLuma: candidate.stdLuma - baseline.stdLuma,
    nearBlackRatio: candidate.nearBlackRatio - baseline.nearBlackRatio, nearWhiteRatio: candidate.nearWhiteRatio - baseline.nearWhiteRatio,
    ...(typeof candidate.edgeGradientMean === 'number' && typeof baseline.edgeGradientMean === 'number'
      ? { edgeGradientMean: candidate.edgeGradientMean - baseline.edgeGradientMean } : {}),
    ...(typeof candidate.flatPatchNoiseProxy === 'number' && typeof baseline.flatPatchNoiseProxy === 'number'
      ? { flatPatchNoiseProxy: candidate.flatPatchNoiseProxy - baseline.flatPatchNoiseProxy } : {}),
    channelMeans: { r: candidate.channelMeans.r - baseline.channelMeans.r, g: candidate.channelMeans.g - baseline.channelMeans.g, b: candidate.channelMeans.b - baseline.channelMeans.b },
  };
  return { baseline, candidate, delta, method: 'png-output-comparison', limitations: [
    ...new Set([...baseline.limitations, ...candidate.limitations]),
    'delta 为候选减基线，不表示好坏或达标；对比需同一 Raw、匹配 SDK 与可追溯的基础配置。',
  ] };
}

async function encodePng(width: number, height: number, rgbRows: Buffer): Promise<Buffer> {
  const chunk = (kind: string, payload: Buffer): Buffer => {
    const type = Buffer.from(kind); const size = Buffer.alloc(4); size.writeUInt32BE(payload.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([type, payload])));
    return Buffer.concat([size, type, payload, crc]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', await deflate(rgbRows)), chunk('IEND', Buffer.alloc(0))]);
}

/** 无文字目标卡资产：纯色块栅格，参考值即像素值，供屏显或打印后拍摄。 */
export async function buildVisionTargetChartPng(): Promise<Buffer> {
  const cell = 130; const width = VISION_TARGET_COLUMNS * cell; const height = VISION_TARGET_ROWS * cell;
  const rows = Buffer.alloc((1 + width * 3) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3); rows[row] = 0;
    const gridRow = Math.floor(y / cell);
    for (let x = 0; x < width; x++) {
      const patch = VISION_TARGET_PATCHES[gridRow * VISION_TARGET_COLUMNS + Math.floor(x / cell)]!;
      const position = row + 1 + x * 3;
      rows[position] = patch.reference.r; rows[position + 1] = patch.reference.g; rows[position + 2] = patch.reference.b;
    }
  }
  return encodePng(width, height, rows);
}

/** 目标卡客观评估：假定卡片满幅、正对、无畸变（构图要求见协议文档）；输出为与参考 sRGB 的 Lab 距离，非画质总分。 */
export function analyzeVisionTargetChart(data: Buffer): Promise<VisionTargetAnalysis> {
  return qualityJob({ kind: 'png-target-chart', data });
}

/** Decode an opaque 8-bit PNG into tightly packed RGB bytes for deterministic local previews. */
export function decodeVisionRgbPng(data: Buffer): Promise<VisionRgbImage> {
  return qualityJob<VisionRgbImage>({ kind: 'png-decode-rgb', data });
}

/** Encode tightly packed 8-bit RGB bytes as a standard opaque PNG (filter 0). */
export async function encodeVisionRgbPng(image: VisionRgbImage): Promise<Buffer> {
  const { width, height, rgb } = image;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return INVALID('Preview image dimensions must be positive integers');
  if (rgb.length !== width * height * 3) return INVALID('Preview RGB buffer length does not match its dimensions');
  const rows = Buffer.alloc((1 + width * 3) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    rows[row] = 0;
    rgb.copy(rows, row + 1, y * width * 3, (y + 1) * width * 3);
  }
  return encodePng(width, height, rows);
}
