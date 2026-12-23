/**
 * Pure CPU kernels for vision-workshop image codecs, plus the worker-thread entry that executes them.
 *
 * These kernels used to run inline on the Web process event loop (service, quality, raw, export):
 * one large image stalled every alert, OTLP ingest and workbench request in the same process.
 * vision-workshop-codec-pool.ts now submits them here. The module imports only node builtins and types,
 * so it stays a leaf of the source import graph, and a benchmark can run the very same kernels
 * synchronously on the main thread as the reference ("before") implementation.
 *
 * A kernel rejects with CodecRejection (code / reason / status) or a plain Error. The thread protocol
 * serializes the failure and the calling module rebuilds its own error type from it, so the error
 * codes and messages visible to callers are unchanged.
 */
import { createHash } from 'node:crypto';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { isMainThread, parentPort } from 'node:worker_threads';
import type { VisionBlockStatistic, VisionDebugRegionStatistics, VisionLumaPercentiles, VisionOutputRoi, VisionOutputStatistics, VisionRgbImage } from './vision-workshop-domain-types.js';

/** Kernel refusal; the caller's module rebuilds this as its own error class. */
export class CodecRejection extends Error {
  constructor(public readonly code: string, reason: string, public readonly status = 400) { super(reason); this.name = 'CodecRejection'; }
}
export interface CodecFailure { name: string; message: string; code?: string; status?: number }
export interface PngImageHeader { width: number; height: number; channels: number; alpha: boolean; transparentColor?: number[] }
export interface VisionDebugMeasure { statistics: VisionOutputStatistics; regions: VisionDebugRegionStatistics[] }
/**
 * Parsing, ROI validation and pixel decoding keep their original refusal order. The stage tells the
 * caller which check failed; `roi` and `decode` refusals carry the header that parsing produced.
 */
export type PngMeasureOutcome<T> =
  | { ok: true; png: PngImageHeader; value: T }
  | { ok: false; stage: 'parse'; code: string; reason: string; status: number }
  | { ok: false; stage: 'roi' | 'decode'; png: PngImageHeader; code: string; reason: string; status: number };
export type CodecJob =
  | { kind: 'png-dimensions'; data: Buffer }
  | { kind: 'png-statistics'; data: Buffer; roi?: unknown }
  | { kind: 'png-debug-regions'; data: Buffer }
  | { kind: 'png-decode-rgb'; data: Buffer }
  | { kind: 'png-target-chart'; data: Buffer }
  | { kind: 'png-model-preview'; source: Buffer }
  | { kind: 'raw-pixel-range'; data: Buffer; layout: { width: number; height: number; stride: number; maximum: number } }
  | { kind: 'zip-store'; entries: Array<{ name: string; data: Buffer }> };

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MIB = 1024 * 1024;
function rejectImage(message: string): never { throw new CodecRejection('invalid_image', message); }

/**
 * Archive-admission dimension probe (formerly the PNG branch of service.imageDimensions): every chunk
 * CRC is verified and the stream is fully inflated to confirm the scanline byte count and filter bytes.
 */
export function pngDimensionsKernel(data: Buffer): { width: number; height: number } {
  if (data.length < 45 || !data.subarray(0, 8).equals(SIGNATURE)) rejectImage('文件不是 PNG 图像');
  let offset = 8; let dimensions: { width: number; height: number } | undefined; let hasData = false; let ended = false;
  let depth = 0; let color = 0; let interlace = 0; let palette = false; let chunks = 0; const compressed: Buffer[] = [];
  while (offset + 12 <= data.length) {
    if (++chunks > 20_000) rejectImage('PNG 块数量超过上限');
    const length = data.readUInt32BE(offset); const end = offset + 12 + length;
    if (end > data.length) rejectImage('PNG 数据被截断');
    const kind = data.toString('ascii', offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/.test(kind)) rejectImage('PNG 块类型无效');
    if (crc32(data.subarray(offset + 4, end - 4)) !== data.readUInt32BE(end - 4)) rejectImage('PNG 块校验失败');
    if (offset === 8 && (kind !== 'IHDR' || length !== 13)) rejectImage('PNG 缺少有效 IHDR');
    if (kind === 'IHDR') {
      if (dimensions || length !== 13) rejectImage('PNG IHDR 无效');
      dimensions = { width: data.readUInt32BE(offset + 8), height: data.readUInt32BE(offset + 12) };
      depth = data[offset + 16]!; color = data[offset + 17]!; interlace = data[offset + 20]!;
      const allowedDepths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      if (!allowedDepths[color]?.includes(depth) || data[offset + 18] !== 0 || data[offset + 19] !== 0 || ![0, 1].includes(interlace)) rejectImage('PNG 像素格式无效');
    }
    if (kind === 'PLTE') { if (palette || hasData || !length || length % 3 || length > 768) rejectImage('PNG 色板无效'); palette = true; }
    if (kind === 'IDAT') { if (length > 0) hasData = true; compressed.push(data.subarray(offset + 8, end - 4)); }
    if (kind === 'IEND') { if (length !== 0 || end !== data.length) rejectImage('PNG 结束块无效'); ended = true; break; }
    if (!['IHDR', 'PLTE', 'IDAT'].includes(kind) && kind[0] === kind[0]?.toUpperCase()) rejectImage('PNG 包含未知关键块');
    offset = end;
  }
  if (!dimensions || !dimensions.width || !dimensions.height || !hasData || !ended) rejectImage('PNG 图像内容不完整');
  if (dimensions.width > 8192 || dimensions.height > 8192 || dimensions.width * dimensions.height > 32 * MIB || (color === 3 && !palette)) rejectImage('PNG 尺寸或色板无效');
  const channels: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const passes = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  const rows = passes.map(([x, y, dx, dy]) => {
    const width = Math.max(0, Math.ceil((dimensions!.width - x!) / dx!)); const height = Math.max(0, Math.ceil((dimensions!.height - y!) / dy!));
    return { height: width ? height : 0, stride: 1 + Math.ceil(width * channels[color]! * depth / 8) };
  });
  const expected = rows.reduce((sum, row) => sum + row.height * row.stride, 0);
  if (expected > 128 * MIB) rejectImage('PNG 解码大小超过上限');
  let inflated: Buffer;
  try { inflated = inflateSync(Buffer.concat(compressed), { maxOutputLength: expected + 1 }); } catch { return rejectImage('PNG 像素压缩数据无效'); }
  if (inflated.length !== expected) rejectImage('PNG 像素字节数无效');
  let rowOffset = 0;
  for (const row of rows) for (let index = 0; index < row.height; index += 1) { if (inflated[rowOffset]! > 4) rejectImage('PNG 行过滤器无效'); rowOffset += row.stride; }
  return dimensions;
}

const MAX_ENCODED_BYTES = 64 * 1024 * 1024;
const MAX_DECODED_BYTES = 64 * 1024 * 1024;
const INVALID = (reason: string): never => { throw new CodecRejection('vision_quality_invalid_png', reason, 400); };
const UNAVAILABLE = (reason: string): never => { throw new CodecRejection('vision_quality_unavailable', reason, 415); };
const LIMIT = (reason: string): never => { throw new CodecRejection('vision_quality_limit_exceeded', reason, 413); };
interface ParsedPng { width: number; height: number; channels: number; alpha: boolean; transparentColor?: number[]; compressed: Buffer[]; decodedBytes: number }

/** Parse and CRC-check every chunk before selecting the supported decoder. */
function parsePng(data: Buffer): ParsedPng {
  if (!Buffer.isBuffer(data)) return INVALID('PNG input must be a Buffer');
  if (data.length > MAX_ENCODED_BYTES) return LIMIT('PNG encoded input exceeds 64 MiB');
  if (data[0] === 0xff && data[1] === 0xd8) return UNAVAILABLE('JPEG objective statistics are unavailable; use an actual PNG output');
  if (data.length < 45 || !data.subarray(0, 8).equals(SIGNATURE)) return INVALID('PNG signature or content is incomplete');
  let offset = 8; let chunks = 0;
  let header: { width: number; height: number; depth: number; color: number; interlace: number } | undefined;
  let paletteEntries = 0; let transparency = false; let transparentColor: number[] | undefined; let hasData = false; let dataEnded = false; let ended = false;
  let animation = false;
  const compressed: Buffer[] = [];
  while (offset < data.length) {
    if (++chunks > 20_000) return LIMIT('PNG chunk count exceeds 20,000');
    if (data.length - offset < 12) return INVALID('PNG chunk is truncated');
    const length = data.readUInt32BE(offset);
    if (length > data.length - offset - 12) return INVALID('PNG chunk payload is truncated');
    const end = offset + 12 + length;
    const kindBytes = data.subarray(offset + 4, offset + 8);
    if (kindBytes.some(byte => !((byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122)))) return INVALID('PNG chunk type must contain ASCII letters');
    const kind = kindBytes.toString('ascii');
    if (!/^[A-Za-z]{4}$/.test(kind) || (kind.charCodeAt(2) & 32)) return INVALID('PNG chunk type or reserved bit is invalid');
    if (crc32(data.subarray(offset + 4, end - 4)) !== data.readUInt32BE(end - 4)) return INVALID('PNG chunk CRC does not match');
    if (!header && kind !== 'IHDR') return INVALID('PNG IHDR must be the first chunk');
    if (kind === 'IHDR') {
      if (header || offset !== 8 || length !== 13) return INVALID('PNG IHDR is duplicated or malformed');
      const width = data.readUInt32BE(offset + 8); const height = data.readUInt32BE(offset + 12);
      const depth = data[offset + 16]!; const color = data[offset + 17]!; const interlace = data[offset + 20]!;
      const legalDepths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      if (!width || !height || !legalDepths[color]?.includes(depth) || data[offset + 18] !== 0 || data[offset + 19] !== 0 || ![0, 1].includes(interlace)) return INVALID('PNG dimensions or pixel format are invalid');
      if (width > 8192 || height > 8192) return LIMIT('PNG dimensions exceed 8192 pixels');
      header = { width, height, depth, color, interlace };
    } else if (kind === 'PLTE') {
      if (paletteEntries || hasData || !length || length % 3 || length > 768 || [0, 4].includes(header!.color)) return INVALID('PNG palette is invalid or out of order');
      paletteEntries = length / 3;
      if (header!.color === 3 && paletteEntries > 2 ** header!.depth) return INVALID('PNG palette exceeds the index bit depth');
    } else if (kind === 'tRNS') {
      const color = header!.color;
      if (transparency || hasData || [4, 6].includes(color) || (color === 0 && length !== 2) || (color === 2 && length !== 6) || (color === 3 && (!paletteEntries || !length || length > paletteEntries))) return INVALID('PNG transparency is invalid or out of order');
      transparency = true;
      if (color === 0 || color === 2) {
        transparentColor = Array.from({ length: color === 0 ? 1 : 3 }, (_, index) => data.readUInt16BE(offset + 8 + index * 2));
        if (transparentColor.some(value => value >= 2 ** header!.depth)) return INVALID('PNG transparent color exceeds the declared bit depth');
      }
    } else if (kind === 'IDAT') {
      if (dataEnded || (header!.color === 3 && !paletteEntries)) return INVALID('PNG IDAT is nonconsecutive or missing its palette');
      hasData = true; compressed.push(data.subarray(offset + 8, end - 4));
    } else if (kind === 'IEND') {
      if (!hasData || length !== 0 || end !== data.length) return INVALID('PNG IEND or trailing content is invalid');
      ended = true; break;
    } else {
      if (kind[0] === kind[0]!.toUpperCase()) return UNAVAILABLE('PNG contains an unsupported critical chunk');
      if (['acTL', 'fcTL', 'fdAT'].includes(kind)) animation = true;
    }
    if (hasData && kind !== 'IDAT') dataEnded = true;
    offset = end;
  }
  if (!header || !hasData || !ended) return INVALID('PNG data or end chunk is missing');
  if (animation) return UNAVAILABLE('Animated PNG is not supported for paired ISP-output statistics');
  if (header.color === 3) return UNAVAILABLE('Indexed-color PNG objective statistics are unavailable; use 8-bit RGB or grayscale PNG');
  if (header.depth !== 8 || header.interlace !== 0) return UNAVAILABLE('Only noninterlaced 8-bit grayscale, RGB, grayscale-alpha or RGBA PNG is supported');
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[header.color]!;
  const decodedBytes = (1 + header.width * channels) * header.height;
  if (decodedBytes > MAX_DECODED_BYTES) return LIMIT('PNG decoded scanlines exceed 64 MiB');
  return { width: header.width, height: header.height, channels, alpha: [4, 6].includes(header.color), ...(transparentColor ? { transparentColor } : {}), compressed, decodedBytes };
}

function paeth(left: number, above: number, upperLeft: number): number {
  const prediction = left + above - upperLeft;
  const leftDistance = Math.abs(prediction - left); const aboveDistance = Math.abs(prediction - above); const cornerDistance = Math.abs(prediction - upperLeft);
  return leftDistance <= aboveDistance && leftDistance <= cornerDistance ? left : aboveDistance <= cornerDistance ? above : upperLeft;
}
/** Reverse filtering in place, retaining scanline filter bytes to avoid a second decoded image. */
function unfilterPng(png: ParsedPng): Buffer {
  const compressed = Buffer.concat(png.compressed);
  let inflated: { buffer: Buffer; engine: { bytesWritten: number } };
  try {
    inflated = inflateSync(compressed, { maxOutputLength: png.decodedBytes, info: true }) as unknown as typeof inflated;
  } catch { return INVALID('PNG compressed pixels are invalid or exceed the declared scanlines'); }
  if (inflated.engine.bytesWritten !== compressed.length || inflated.buffer.length !== png.decodedBytes) return INVALID('PNG compressed stream has trailing bytes or an incorrect decoded length');
  const pixels = inflated.buffer; const rowBytes = png.width * png.channels; const stride = rowBytes + 1;
  for (let y = 0; y < png.height; y++) {
    const row = y * stride; const filter = pixels[row]!;
    if (filter > 4) return INVALID('PNG scanline filter must be 0–4');
    for (let index = 0; index < rowBytes; index++) {
      const position = row + 1 + index;
      const left = index >= png.channels ? pixels[position - png.channels]! : 0;
      const above = y ? pixels[position - stride]! : 0;
      const upperLeft = y && index >= png.channels ? pixels[position - stride - png.channels]! : 0;
      const prediction = filter === 1 ? left : filter === 2 ? above : filter === 3 ? Math.floor((left + above) / 2) : filter === 4 ? paeth(left, above, upperLeft) : 0;
      pixels[position] = (pixels[position]! + prediction) & 255;
    }
    // Check the complete image, including pixels outside the requested ROI.
    if (png.alpha || png.transparentColor) for (let x = 0; x < png.width; x++) {
      const position = row + 1 + x * png.channels;
      if (png.alpha && pixels[position + png.channels - 1] !== 255) return UNAVAILABLE('PNG contains transparent or semitransparent pixels; objective output statistics require an opaque image');
      if (png.transparentColor && png.transparentColor.every((value, channel) => pixels[position + channel] === value)) return UNAVAILABLE('PNG transparent-color pixels cannot be used as visible ISP-output observations');
    }
  }
  return pixels;
}
const MAX_SAMPLES = 65_536;
const DEBUG_GRID_SIZE = 3;
const DEBUG_REGION_SAMPLES = Math.floor(MAX_SAMPLES / (DEBUG_GRID_SIZE ** 2));
const HISTOGRAM_BINS = 32;
const headerOf = ({ width, height, channels, alpha, transparentColor }: ParsedPng): PngImageHeader =>
  transparentColor ? { width, height, channels, alpha, transparentColor } : { width, height, channels, alpha };

function normalizeRoi(png: PngImageHeader, input: unknown): VisionOutputRoi {
  const candidate = input as Partial<VisionOutputRoi> | undefined;
  if (candidate === undefined) return { x: 0, y: 0, width: png.width, height: png.height };
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) || Object.keys(candidate).some(key => !['x', 'y', 'width', 'height'].includes(key)) || ![candidate.x, candidate.y, candidate.width, candidate.height].every(value => typeof value === 'number' && Number.isSafeInteger(value)) || candidate.x! < 0 || candidate.y! < 0 || candidate.width! < 1 || candidate.height! < 1 || candidate.x! + candidate.width! > png.width || candidate.y! + candidate.height! > png.height) {
    throw new CodecRejection('vision_quality_invalid_roi', 'ROI must be an integer rectangle within the output image', 400);
  }
  return { x: candidate.x, y: candidate.y, width: candidate.width, height: candidate.height } as VisionOutputRoi;
}
const OBSERVATION_LIMITS = [
  '亮度由 8-bit 输出颜色码值按固定权重计算，未做线性化、ICC 或 Gamma 校正。',
  'stdLuma 表示 ROI 内亮度变化，不能当作噪声或 SNR；这些统计不是画质总分。',
  'nearBlackRatio 与 nearWhiteRatio 分别使用输出亮度 ≤1/255、≥254/255，不代表 Sensor 饱和或黑电平状态。',
  'edgeGradientMean 与 flatPatchNoiseProxy 为原尺寸 8-bit 编码输出的相邻梯度与低梯度 2×2 对角高频残差辅助观测，可能混杂场景纹理，不构成校准 MTF 或 SNR。',
  'percentiles、meanSaturation 与 blockGrid 为同一批采样码值的分位、HSV 饱和度与 3×3 分块汇总，不构成校准色度或画质总分。',
  '未进行标定，不能给出校准 SNR、MTF 或色差；仍需结合人工评价和真实场景验证。',
  '直方图为采样像素的码值占比分布，未做线性化或校准，不构成色度测量或画质总分。',
];
function statistics(png: PngImageHeader, roi: VisionOutputRoi, pixels: Buffer, sampleLimit = MAX_SAMPLES): VisionOutputStatistics {
  const pixelCount = roi.width * roi.height; const sampledPixels = Math.min(pixelCount, sampleLimit);
  const stride = 1 + png.width * png.channels;
  const roiRight = roi.x + roi.width;
  const roiBottom = roi.y + roi.height;
  const lumaAt = (px: number, py: number) => {
    const pos = py * stride + 1 + px * png.channels;
    const rr = pixels[pos]!;
    const gg = png.channels < 3 ? rr : pixels[pos + 1]!;
    const bb = png.channels < 3 ? rr : pixels[pos + 2]!;
    return (2126 * rr + 7152 * gg + 722 * bb) / (10000 * 255);
  };
  let rSum = 0; let gSum = 0; let bSum = 0; let mean = 0; let sumSquares = 0; let nearBlack = 0; let nearWhite = 0;
  let gradSum = 0; let gradCount = 0;
  const patchStep = Math.max(1, Math.floor(sampledPixels / 4096));
  const flatSamples: Array<{ grad: number; hf: number }> = [];
  const lumaSamples = new Float64Array(sampledPixels);
  let saturationSum = 0;
  let neutralR = 0; let neutralG = 0; let neutralB = 0; let neutralCount = 0;
  const blockSumLuma = new Float64Array(9);
  const blockCount = new Uint32Array(9);
  const blockNearBlack = new Uint32Array(9);
  const blockNearWhite = new Uint32Array(9);
  const lumaBins = new Array<number>(HISTOGRAM_BINS).fill(0);
  const rBins = new Array<number>(HISTOGRAM_BINS).fill(0); const gBins = new Array<number>(HISTOGRAM_BINS).fill(0); const bBins = new Array<number>(HISTOGRAM_BINS).fill(0);
  for (let index = 0; index < sampledPixels; index++) {
    // Equal intervals span the complete ROI; small ROIs inspect every pixel.
    const pixel = pixelCount <= sampleLimit ? index : Math.floor((index + 0.5) * pixelCount / sampledPixels);
    const x = roi.x + pixel % roi.width; const y = roi.y + Math.floor(pixel / roi.width);
    const position = y * stride + 1 + x * png.channels;
    const r = pixels[position]!;
    const g = png.channels < 3 ? r : pixels[position + 1]!;
    const b = png.channels < 3 ? r : pixels[position + 2]!;
    // BT.709 weights applied to encoded output values, not calibrated radiance.
    const luma = (2126 * r + 7152 * g + 722 * b) / (10000 * 255);
    const difference = luma - mean; mean += difference / (index + 1); sumSquares += difference * (luma - mean);
    lumaSamples[index] = luma;
    const maxChannel = r >= g && r >= b ? r : g >= b ? g : b;
    const minChannel = r <= g && r <= b ? r : g <= b ? g : b;
    const saturation = maxChannel > 0 ? (maxChannel - minChannel) / maxChannel : 0;
    saturationSum += saturation;
    if (saturation <= 0.12 && luma >= 0.05 && luma <= 0.95) { neutralR += r; neutralG += g; neutralB += b; neutralCount++; }
    rSum += r; gSum += g; bSum += b;
    const nearBlackPixel = luma <= 1 / 255;
    const nearWhitePixel = luma >= 254 / 255;
    if (nearBlackPixel) nearBlack++;
    if (nearWhitePixel) nearWhite++;
    const blockX = Math.min(2, Math.floor((x - roi.x) * 3 / roi.width));
    const blockY = Math.min(2, Math.floor((y - roi.y) * 3 / roi.height));
    const blockIndex = blockY * 3 + blockX;
    blockSumLuma[blockIndex] = (blockSumLuma[blockIndex] ?? 0) + luma;
    blockCount[blockIndex] = (blockCount[blockIndex] ?? 0) + 1;
    if (nearBlackPixel) blockNearBlack[blockIndex] = (blockNearBlack[blockIndex] ?? 0) + 1;
    if (nearWhitePixel) blockNearWhite[blockIndex] = (blockNearWhite[blockIndex] ?? 0) + 1;
    const hasRight = x + 1 < roiRight;
    const hasDown = y + 1 < roiBottom;
    if (hasRight && hasDown) {
      const y10 = lumaAt(x + 1, y);
      const y01 = lumaAt(x, y + 1);
      const y11 = lumaAt(x + 1, y + 1);
      const grad = (Math.abs(y10 - luma) + Math.abs(y01 - luma)) * 0.5;
      gradSum += grad;
      gradCount++;
      if (index % patchStep === 0) {
        const hf = Math.abs(luma - y10 - y01 + y11) * 0.25;
        flatSamples.push({ grad, hf });
      }
    } else if (hasRight) {
      gradSum += Math.abs(lumaAt(x + 1, y) - luma);
      gradCount++;
    } else if (hasDown) {
      gradSum += Math.abs(lumaAt(x, y + 1) - luma);
      gradCount++;
    }
    lumaBins[Math.min(HISTOGRAM_BINS - 1, Math.floor(luma * HISTOGRAM_BINS))]!++;
    rBins[Math.min(HISTOGRAM_BINS - 1, (r * HISTOGRAM_BINS) >> 8)]!++;
    gBins[Math.min(HISTOGRAM_BINS - 1, (g * HISTOGRAM_BINS) >> 8)]!++;
    bBins[Math.min(HISTOGRAM_BINS - 1, (b * HISTOGRAM_BINS) >> 8)]!++;
  }
  const edgeGradientMean = gradCount > 0 ? gradSum / gradCount : 0;
  const sortedLuma = lumaSamples.slice().sort();
  const percentile = (fraction: number) => sortedLuma[Math.min(sampledPixels - 1, Math.max(0, Math.ceil(fraction * sampledPixels) - 1))] ?? 0;
  const percentiles: VisionLumaPercentiles = { p01: percentile(0.01), p05: percentile(0.05), p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
  const blocks: VisionBlockStatistic[] = [];
  for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) {
    const index = row * 3 + column; const count = blockCount[index] ?? 0;
    if (!count) continue;
    blocks.push({ row, column, meanLuma: (blockSumLuma[index] ?? 0) / count, nearBlackRatio: (blockNearBlack[index] ?? 0) / count, nearWhiteRatio: (blockNearWhite[index] ?? 0) / count });
  }
  let flatPatchNoiseProxy = 0;
  if (flatSamples.length > 0) {
    flatSamples.sort((a, b) => a.grad - b.grad);
    const flatCount = Math.max(1, Math.floor(flatSamples.length * 0.25));
    let hfSum = 0;
    for (let i = 0; i < flatCount; i++) hfSum += flatSamples[i]!.hf;
    flatPatchNoiseProxy = hfSum / flatCount;
  }
  const limitations = [...OBSERVATION_LIMITS];
  limitations.push('neutralChannelMeans 仅汇总低饱和中间调像素，属于依赖画面内容的灰世界代理，不等同于灰卡白平衡测量。');
  if (png.alpha) limitations.push('输出含 Alpha 通道；仅在全图 Alpha 均为 255 时统计，不进行背景合成。');
  if (sampledPixels < pixelCount) limitations.push('大 ROI 使用最多 ' + sampleLimit.toLocaleString('en-US') + ' 个等间距像素采样，可能遗漏局部细节或周期性结构。');
  const share = (bins: number[]) => bins.map(count => count / sampledPixels);
  return {
    pixelCount, sampledPixels, meanLuma: mean, stdLuma: Math.sqrt(Math.max(0, sumSquares / sampledPixels)),
    nearBlackRatio: nearBlack / sampledPixels, nearWhiteRatio: nearWhite / sampledPixels,
    percentiles, meanSaturation: saturationSum / sampledPixels, blockGrid: { rows: 3, columns: 3, blocks },
    ...(neutralCount >= 8 && neutralCount / sampledPixels >= 0.02 ? { neutralChannelMeans: { r: neutralR / neutralCount / 255, g: neutralG / neutralCount / 255, b: neutralB / neutralCount / 255 }, neutralPixelRatio: neutralCount / sampledPixels } : {}),
    edgeGradientMean, flatPatchNoiseProxy,
    channelMeans: { r: rSum / sampledPixels / 255, g: gSum / sampledPixels / 255, b: bSum / sampledPixels / 255 },
    lumaHistogram: share(lumaBins), channelHistograms: { r: share(rBins), g: share(gBins), b: share(bBins) },
    roi: { ...roi }, method: 'png-output-statistics', limitations,
  };
}

/** parse → ROI → decode keep the original refusal order; the caller only rebuilds the error. */
function measurePng<T>(data: Buffer, roi: unknown, measure: (png: PngImageHeader, rectangle: VisionOutputRoi, pixels: Buffer) => T): PngMeasureOutcome<T> {
  let png: ParsedPng;
  try { png = parsePng(data); }
  catch (error) {
    if (error instanceof CodecRejection) return { ok: false, stage: 'parse', code: error.code, reason: error.message, status: error.status };
    throw error;
  }
  const header = headerOf(png);
  try {
    const rectangle = normalizeRoi(png, roi);
    return { ok: true, png: header, value: measure(header, rectangle, unfilterPng(png)) };
  } catch (error) {
    if (error instanceof CodecRejection) return { ok: false, stage: error.code === 'vision_quality_invalid_roi' ? 'roi' : 'decode', png: header, code: error.code, reason: error.message, status: error.status };
    throw error;
  }
}

/** All means and population standard deviation use normalized [0,1] output code values. */
export function measurePngStatisticsKernel(data: Buffer, roi?: unknown): PngMeasureOutcome<VisionOutputStatistics> {
  return measurePng(data, roi, statistics);
}

/** Keep orientation and sample budget stable across analyses of the same frame dimensions. */
export function measurePngDebugKernel(data: Buffer): PngMeasureOutcome<VisionDebugMeasure> {
  return measurePng(data, undefined, (png, rectangle, pixels) => {
    const full = statistics(png, rectangle, pixels);
    // Assign pixels to thirds by their centers so a one-pixel axis lands in the middle.
    const cuts = (size: number) => Array.from({ length: DEBUG_GRID_SIZE + 1 },
      (_, index) => Math.max(0, Math.ceil(index * size / DEBUG_GRID_SIZE - 0.5)));
    const xCuts = cuts(png.width);
    const yCuts = cuts(png.height);
    const regions: VisionDebugRegionStatistics[] = [];
    for (let row = 0; row < DEBUG_GRID_SIZE; row++) {
      const y = yCuts[row]!;
      const height = yCuts[row + 1]! - y;
      if (!height) continue;
      for (let column = 0; column < DEBUG_GRID_SIZE; column++) {
        const x = xCuts[column]!;
        const width = xCuts[column + 1]! - x;
        if (!width) continue;
        const { roi, sampledPixels, meanLuma, nearBlackRatio, nearWhiteRatio, edgeGradientMean, flatPatchNoiseProxy } =
          statistics(png, { x, y, width, height }, pixels, DEBUG_REGION_SAMPLES);
        regions.push({ row, column, roi, sampledPixels, meanLuma, nearBlackRatio, nearWhiteRatio, edgeGradientMean, flatPatchNoiseProxy });
      }
    }
    return { statistics: full, regions };
  });
}

/** d-obs 目标卡 v1：参考值由本模块定义并可追溯，屏显或打印后拍摄评估；非 ColorChecker 复刻。 */
export interface VisionTargetPatch { name: string; kind: 'gray' | 'color'; reference: { r: number; g: number; b: number } }
export const VISION_TARGET_COLUMNS = 12;
export const VISION_TARGET_ROWS = 2;
const VISION_TARGET_GRAY_STEPS = [0, 23, 46, 70, 93, 116, 139, 162, 186, 209, 232, 255];
const VISION_TARGET_COLORS: Array<[string, number, number, number]> = [
  ['纯红', 255, 0, 0], ['纯绿', 0, 255, 0], ['纯蓝', 0, 0, 255], ['青', 0, 255, 255],
  ['品红', 255, 0, 255], ['黄', 255, 255, 0], ['橙', 255, 128, 0], ['紫', 128, 0, 255],
  ['肤色近似', 166, 124, 91], ['植物绿', 94, 132, 89], ['深蓝', 60, 90, 160], ['暖白', 245, 242, 235],
];
export const VISION_TARGET_PATCHES: VisionTargetPatch[] = [
  ...VISION_TARGET_GRAY_STEPS.map((value, index) => ({ name: '灰阶' + String(index + 1).padStart(2, '0'), kind: 'gray' as const, reference: { r: value, g: value, b: value } })),
  ...VISION_TARGET_COLORS.map(([name, r, g, b]) => ({ name, kind: 'color' as const, reference: { r, g, b } })),
];

const srgbLinear = (value: number) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
/** sRGB(D65) → CIE L*a*b*；未做色适应变换，参考与实测同空间直接比较。 */
export function srgbToLab(red: number, green: number, blue: number): { L: number; a: number; b: number } {
  const rl = srgbLinear(red), gl = srgbLinear(green), bl = srgbLinear(blue);
  const x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
  const y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
  const z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (841 / 108) * t + 4 / 29);
  const fx = f(x), fy = f(y), fz = f(z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}
export function deltaE76(first: { L: number; a: number; b: number }, second: { L: number; a: number; b: number }): number {
  return Math.sqrt((first.L - second.L) ** 2 + (first.a - second.a) ** 2 + (first.b - second.b) ** 2);
}

export interface VisionTargetPatchObservation { name: string; kind: 'gray' | 'color'; reference: { r: number; g: number; b: number }; observed: { r: number; g: number; b: number }; deltaE: number }
export interface VisionTargetAnalysis {
  patches: VisionTargetPatchObservation[];
  meanDeltaE: number; maxDeltaE: number;
  grayMaxLumaDelta: number;
  whiteBalanceOffset: { aStar: number; bStar: number };
  sampledPixels: number;
  method: 'target-chart-v1';
  limitations: string[];
}

/** 目标卡客观评估：假定卡片满幅、正对、无畸变（构图要求见协议文档）；输出为与参考 sRGB 的 Lab 距离，非画质总分。 */
export function analyzeTargetChartKernel(data: Buffer): VisionTargetAnalysis {
  const png = parsePng(data);
  if (png.width < 240 || png.height < 80) return INVALID('目标卡分析需要至少 240×80 的图像');
  const pixels = unfilterPng(png);
  const stride = 1 + png.width * png.channels;
  const cellW = png.width / VISION_TARGET_COLUMNS; const cellH = png.height / VISION_TARGET_ROWS;
  const patches: VisionTargetPatchObservation[] = [];
  let sampledPixels = 0; let grayASum = 0; let grayBSum = 0; let grayCount = 0; let grayMaxLumaDelta = 0;
  let colorDeltaESum = 0; let colorDeltaEMax = 0; let colorCount = 0;
  VISION_TARGET_PATCHES.forEach((patch, index) => {
    const gridRow = Math.floor(index / VISION_TARGET_COLUMNS); const column = index % VISION_TARGET_COLUMNS;
    const halfW = cellW * 0.2; const halfH = cellH * 0.2;
    const x0 = Math.max(0, Math.round((column + 0.5) * cellW - halfW)); const x1 = Math.min(png.width, Math.round((column + 0.5) * cellW + halfW));
    const y0 = Math.max(0, Math.round((gridRow + 0.5) * cellH - halfH)); const y1 = Math.min(png.height, Math.round((gridRow + 0.5) * cellH + halfH));
    const total = (x1 - x0) * (y1 - y0); const step = Math.max(1, Math.floor(Math.sqrt(total / 2048)));
    let rSum = 0; let gSum = 0; let bSum = 0; let count = 0;
    for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) {
      const position = y * stride + 1 + x * png.channels;
      const red = pixels[position]!; const green = png.channels < 3 ? red : pixels[position + 1]!; const blue = png.channels < 3 ? red : pixels[position + 2]!;
      rSum += red; gSum += green; bSum += blue; count++;
    }
    sampledPixels += count;
    const observed = { r: rSum / count, g: gSum / count, b: bSum / count };
    const observedLab = srgbToLab(observed.r, observed.g, observed.b);
    const referenceLab = srgbToLab(patch.reference.r, patch.reference.g, patch.reference.b);
    const deltaE = deltaE76(observedLab, referenceLab);
    if (patch.kind === 'gray') { grayASum += observedLab.a; grayBSum += observedLab.b; grayCount++; grayMaxLumaDelta = Math.max(grayMaxLumaDelta, Math.abs(observedLab.L - referenceLab.L)); }
    else { colorDeltaESum += deltaE; colorCount++; colorDeltaEMax = Math.max(colorDeltaEMax, deltaE); }
    patches.push({ name: patch.name, kind: patch.kind, reference: { ...patch.reference }, observed, deltaE });
  });
  return {
    patches,
    meanDeltaE: colorDeltaESum / colorCount, maxDeltaE: colorDeltaEMax,
    grayMaxLumaDelta, whiteBalanceOffset: { aStar: grayASum / grayCount, bStar: grayBSum / grayCount },
    sampledPixels, method: 'target-chart-v1',
    limitations: [
      '参考值为模块定义的 sRGB 数值；屏显或打印介质未经光谱校准，ΔE 含显示与拍摄路径的全部偏差。',
      '采样假定目标卡满幅、正对且无畸变；未做自动定位，构图偏差会直接进入误差。',
      'ΔE76 为 Lab 欧氏距离，非感知精确度量；灰阶亮度偏差与白平衡偏移同样不构成画质总分。',
    ],
  };
}

export interface VisionModelPreview { data: Buffer; width: number; height: number; sourceWidth: number; sourceHeight: number; sourceSha256: string; sha256: string; method: 'area-average-png-preview' }

/** A bounded viewing derivative; the archived sensor/ISP output remains unchanged. */
export function renderModelPreviewKernel(source: Buffer): VisionModelPreview {
  const png = parsePng(source); const pixels = unfilterPng(png);
  const sourceSha256 = createHash('sha256').update(source).digest('hex');
  const scale = Math.min(1, 1280 / png.width, 720 / png.height);
  let width = Math.max(1, Math.floor(png.width * scale)); let height = Math.max(1, Math.floor(png.height * scale));
  const chunk = (kind: string, payload: Buffer): Buffer => {
    const type = Buffer.from(kind); const size = Buffer.alloc(4); size.writeUInt32BE(payload.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([type, payload])));
    return Buffer.concat([size, type, payload, crc]);
  };
  for (;;) {
    const rows = Buffer.alloc((1 + width * 3) * height); const stride = 1 + png.width * png.channels;
    for (let y = 0; y < height; y++) {
      const y0 = Math.floor(y * png.height / height); const y1 = Math.floor((y + 1) * png.height / height);
      for (let x = 0; x < width; x++) {
        const x0 = Math.floor(x * png.width / width); const x1 = Math.floor((x + 1) * png.width / width);
        let red = 0; let green = 0; let blue = 0;
        for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) {
          const position = sy * stride + 1 + sx * png.channels; const value = pixels[position]!;
          red += value; green += png.channels < 3 ? value : pixels[position + 1]!; blue += png.channels < 3 ? value : pixels[position + 2]!;
        }
        const count = (x1 - x0) * (y1 - y0); const position = y * (1 + width * 3) + 1 + x * 3;
        rows[position] = Math.round(red / count); rows[position + 1] = Math.round(green / count); rows[position + 2] = Math.round(blue / count);
      }
    }
    const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
    const data = Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
    if (data.length <= 1024 * 1024) return { data, width, height, sourceWidth: png.width, sourceHeight: png.height, sourceSha256, sha256: createHash('sha256').update(data).digest('hex'), method: 'area-average-png-preview' };
    if (width === 1 && height === 1) return LIMIT('Model preview cannot fit its image budget');
    width = Math.max(1, Math.floor(width / 2)); height = Math.max(1, Math.floor(height / 2));
  }
}

/** For unpacked words below 16 bits, confirm that no pixel exceeds its declared bit depth. */
export function rawPixelsExceedDepthKernel(data: Buffer, layout: { width: number; height: number; stride: number; maximum: number }): boolean {
  for (let y = 0; y < layout.height; y++) {
    const row = y * layout.stride;
    for (let x = 0; x < layout.width; x++) {
      const offset = row + x * 2;
      if ((data[offset]! | data[offset + 1]! << 8) > layout.maximum) return true;
    }
  }
  return false;
}

/** Bounded ZIP STORE archive: original bytes and hashes are preserved. */
export function buildStoredZipKernel(entries: Array<{ name: string; data: Buffer }>): Buffer {
  // Current graph: 4 metadata + 128 frames + 128 images + 64 RAW + 48 AI + 1 task index + 128 results + 16 vendor files = 517; retain bounded headroom.
  if (!entries.length || entries.length > 640) throw new Error('vision_archive_entry_limit');
  const names = new Set<string>();
  const chunks: Buffer[] = []; const directory: Buffer[] = [];
  let offset = 0; let total = 0;
  for (const entry of entries) {
    if (!/^[A-Za-z0-9_./-]{1,200}$/.test(entry.name) || entry.name.startsWith('/') || entry.name.split('/').some((p) => !p || p === '.' || p === '..') || names.has(entry.name)) throw new Error('vision_archive_invalid_name');
    names.add(entry.name); total += entry.data.length;
    if (total > 192 * 1024 * 1024) throw new Error('vision_archive_size_limit');
    const name = Buffer.from(entry.name); const crc = crc32(entry.data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(entry.data.length, 18); local.writeUInt32LE(entry.data.length, 22); local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, entry.data);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(entry.data.length, 20); central.writeUInt32LE(entry.data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    directory.push(central, name); offset += local.length + name.length + entry.data.length;
  }
  const centralSize = directory.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...directory, end]);
}

/** Decode an opaque 8-bit PNG into tightly packed RGB bytes for deterministic local previews. */
export function decodeRgbPngKernel(data: Buffer): VisionRgbImage {
  const png = parsePng(data);
  const pixels = unfilterPng(png);
  const rgb = Buffer.alloc(png.width * png.height * 3);
  const stride = 1 + png.width * png.channels;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const position = y * stride + 1 + x * png.channels;
      const out = (y * png.width + x) * 3;
      const red = pixels[position]!;
      rgb[out] = red;
      rgb[out + 1] = png.channels < 3 ? red : pixels[position + 1]!;
      rgb[out + 2] = png.channels < 3 ? red : pixels[position + 2]!;
    }
  }
  return { width: png.width, height: png.height, rgb };
}

const KERNELS: { [K in CodecJob['kind']]: (job: Extract<CodecJob, { kind: K }>) => unknown } = {
  'png-dimensions': ({ data }) => pngDimensionsKernel(data),
  'png-statistics': ({ data, roi }) => measurePngStatisticsKernel(data, roi),
  'png-debug-regions': ({ data }) => measurePngDebugKernel(data),
  'png-decode-rgb': ({ data }) => decodeRgbPngKernel(data),
  'png-target-chart': ({ data }) => analyzeTargetChartKernel(data),
  'png-model-preview': ({ source }) => renderModelPreviewKernel(source),
  'raw-pixel-range': ({ data, layout }) => rawPixelsExceedDepthKernel(data, layout),
  'zip-store': ({ entries }) => buildStoredZipKernel(entries),
};

/*
 * Buffer ownership across the thread boundary.
 *
 * 结构化克隆会把 Buffer 变成 Uint8Array，并且复制其整个后备存储（Buffer 池中一个 2 字节的小对象
 * 会带走 64 KiB）。因此消息里的 Buffer 一律用 BUFFER 标记包裹：发送端给出独占的整段 ArrayBuffer
 * 并登记转移，接收端零拷贝地还原为 Buffer；未被标记的 Uint8Array 保持原类型。
 */
const BUFFER = '__vision_codec_buffer__';
type Transfer = Set<ArrayBuffer>;
const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};
const own = (view: Buffer): Buffer => { const owned = Buffer.allocUnsafeSlow(view.byteLength); view.copy(owned); return owned; };
// 本模块的缓冲区都由 Buffer 分配而来，后备存储恒为普通 ArrayBuffer，不涉及 SharedArrayBuffer。
const backing = (view: Buffer): ArrayBuffer => view.buffer as ArrayBuffer;
const SLICE_BYTES = 4 * 1024 * 1024;
const yieldToEventLoop = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * 主线程 → 工作线程。调用方仍持有输入（归档字节必须保持原样），所以复制一份再转移。
 * 每累计复制约 4 MiB 就让出一次事件循环（跨条目累计）：接近 192 MiB 的整包归档也不会长时间占用主线程。
 */
export async function takeOwnership(job: unknown): Promise<{ job: unknown; transfer: ArrayBuffer[] }> {
  const transfer = new Set<ArrayBuffer>();
  let copiedSinceYield = 0;
  const walk = async (value: unknown): Promise<unknown> => {
    if (Buffer.isBuffer(value)) {
      if (value.byteLength === 0) return { [BUFFER]: value };
      const owned = Buffer.allocUnsafeSlow(value.byteLength);
      for (let offset = 0; offset < value.byteLength; offset += SLICE_BYTES) {
        const end = Math.min(value.byteLength, offset + SLICE_BYTES);
        value.copy(owned, offset, offset, end);
        copiedSinceYield += end - offset;
        if (copiedSinceYield >= SLICE_BYTES) { copiedSinceYield = 0; await yieldToEventLoop(); }
      }
      transfer.add(backing(owned));
      return { [BUFFER]: owned };
    }
    if (Array.isArray(value)) {
      const items: unknown[] = [];
      for (const item of value) items.push(await walk(item));
      return items;
    }
    if (!isRecord(value) || Object.hasOwn(value, BUFFER)) return value;
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) copy[key] = await walk(item);
    return copy;
  };
  return { job: await walk(job), transfer: [...transfer] };
}
/** 工作线程 → 主线程。内核产出的整段缓冲区直接转移；切片视图先收敛为整段。 */
export function giveOwnership(value: unknown, transfer: Transfer): unknown {
  if (Buffer.isBuffer(value)) {
    const whole = value.byteLength === 0 || value.byteOffset === 0 && value.byteLength === value.buffer.byteLength ? value : own(value);
    if (whole.byteLength > 0) transfer.add(backing(whole));
    return { [BUFFER]: whole };
  }
  if (Array.isArray(value)) return value.map((item) => giveOwnership(item, transfer));
  if (!isRecord(value) || Object.hasOwn(value, BUFFER)) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) copy[key] = giveOwnership(item, transfer);
  return copy;
}
/** 接收端：把被标记的 Uint8Array 视图零拷贝地还原为 Buffer。 */
export function restoreBuffers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(restoreBuffers);
  if (!isRecord(value)) return value;
  const tagged = value[BUFFER];
  if (tagged instanceof Uint8Array) return Buffer.from(tagged.buffer, tagged.byteOffset, tagged.byteLength);
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) copy[key] = restoreBuffers(item);
  return copy;
}

/**
 * 同步执行一个内核，按线程协议的形状给出结果或失败。工作线程入口与主线程回退共用这一份分发，
 * 因此两条路径的内核、拒绝码与状态码完全一致。
 */
export function runCodecKernel(job: unknown): { ok: true; value: unknown } | { ok: false; failure: CodecFailure } {
  try {
    const { kind, ...payload } = (job ?? {}) as { kind: unknown };
    const kernel = (KERNELS as Record<string, ((job: never) => unknown) | undefined>)[String(kind)];
    if (!kernel) throw new Error('vision_codec_job_unknown');
    return { ok: true, value: kernel(payload as never) };
  } catch (error) {
    return {
      ok: false,
      failure: error instanceof CodecRejection
        ? { name: 'CodecRejection', message: error.message, code: error.code, status: error.status }
        : { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error) },
    };
  }
}

const port = parentPort;
if (!isMainThread && port) {
  port.on('message', (message: { job: unknown }) => {
    const result = runCodecKernel(restoreBuffers(message.job));
    if (!result.ok) { port.postMessage({ ok: false, failure: result.failure }); return; }
    const transfer: Transfer = new Set();
    const value = giveOwnership(result.value, transfer);
    port.postMessage({ ok: true, value }, [...transfer]);
  });
}
