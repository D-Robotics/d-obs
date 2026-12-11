import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { analyzeVisionDebugPng, analyzeVisionProcessedPng, compareVisionProcessedPng, VisionQualityError, type VisionQualityErrorCode } from './vision-workshop-quality.js';

function chunk(type: string, data: Buffer): Buffer {
  const payload = Buffer.concat([Buffer.from(type), data]); let crc = 0xffffffff;
  for (const byte of payload) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ crc >>> 1 : crc >>> 1; }
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, payload, checksum]);
}
function png(width: number, height: number, color: number, scanlines: Buffer, options: { depth?: number; interlace?: number; compressed?: Buffer; beforeData?: Buffer[]; afterData?: Buffer[] } = {}): Buffer {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = options.depth ?? 8; header[9] = color; header[12] = options.interlace ?? 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), ...(options.beforeData || []), chunk('IDAT', options.compressed ?? deflateSync(scanlines)), ...(options.afterData || []), chunk('IEND', Buffer.alloc(0))]);
}
function gray(width: number, height: number, pixels: number[]): Buffer {
  assert.equal(pixels.length, width * height);
  const lines = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) lines[y * (width + 1) + 1 + x] = pixels[y * width + x]!;
  return png(width, height, 0, lines);
}
const approx = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`);
const fails = (code: VisionQualityErrorCode, status?: number) => (error: unknown) => error instanceof VisionQualityError && error.code === code && (status === undefined || error.status === status);

test('actual grayscale output uses normalized code values and fixed endpoint thresholds', async () => {
  const result = await analyzeVisionProcessedPng(gray(3, 2, [0, 1, 2, 253, 254, 255]));
  assert.equal(result.pixelCount, 6); assert.equal(result.sampledPixels, 6);
  approx(result.meanLuma, 0.5);
  approx(result.nearBlackRatio, 2 / 6); approx(result.nearWhiteRatio, 2 / 6);
  approx(result.channelMeans.r, 0.5); approx(result.channelMeans.g, 0.5); approx(result.channelMeans.b, 0.5);
  assert.ok(result.stdLuma > 0.49 && result.stdLuma < 0.5);
  assert.deepEqual(result.roi, { x: 0, y: 0, width: 3, height: 2 });
  assert.equal(result.method, 'png-output-statistics');
  assert.match(result.limitations.join(' '), /stdLuma.*不能当作噪声或 SNR/);
  assert.match(result.limitations.join(' '), /不代表 Sensor 饱和/);
});

test('AI debug identifies local shadows and highlights in stable frame locations', async () => {
  const image = gray(6, 3, [
    0, 1, 128, 128, 254, 255,
    20, 20, 30, 30, 40, 40,
    70, 70, 80, 80, 90, 90,
  ]);
  const result = await analyzeVisionDebugPng(image);
  assert.deepEqual(result.statistics, await analyzeVisionProcessedPng(image));
  assert.equal(result.regions.length, 9);
  const [shadow, middle, highlight] = result.regions;
  assert.ok(shadow && middle && highlight);
  assert.deepEqual(shadow.roi, { x: 0, y: 0, width: 2, height: 1 });
  assert.deepEqual(highlight.roi, { x: 4, y: 0, width: 2, height: 1 });
  assert.deepEqual([shadow.row, shadow.column, highlight.row, highlight.column], [0, 0, 0, 2]);
  assert.deepEqual([shadow.nearBlackRatio, middle.nearBlackRatio, highlight.nearBlackRatio], [1, 0, 0]);
  assert.deepEqual([shadow.nearWhiteRatio, middle.nearWhiteRatio, highlight.nearWhiteRatio], [0, 0, 1]);
  assert.deepEqual([shadow.sampledPixels, middle.sampledPixels, highlight.sampledPixels], [2, 2, 2]);
  approx(shadow.meanLuma, 0.5 / 255);
  approx(highlight.meanLuma, 254.5 / 255);
});

test('AI debug keeps nonempty frame regions and bounds their combined sample count', async () => {
  const tiny = await analyzeVisionDebugPng(gray(2, 1, [0, 255]));
  assert.deepEqual(tiny.regions.map(({ row, column }) => [row, column]), [[1, 0], [1, 2]]);
  const size = 512;
  const large = await analyzeVisionDebugPng(gray(size, size, new Array<number>(size * size).fill(128)));
  assert.equal(large.regions.length, 9);
  assert.ok(large.regions.reduce((sum, region) => sum + region.sampledPixels, 0) <= large.statistics.sampledPixels);
  assert.equal(large.regions.reduce((sum, region) => sum + region.roi.width * region.roi.height, 0), size * size);
  for (const region of large.regions) approx(region.meanLuma, 128 / 255);
});

test('histograms distribute sampled code values across 32 bounded bins', async () => {
  const result = await analyzeVisionProcessedPng(gray(3, 2, [0, 1, 2, 253, 254, 255]));
  assert.equal(result.lumaHistogram.length, 32);
  approx(result.lumaHistogram.reduce((sum, value) => sum + value, 0), 1);
  approx(result.lumaHistogram[0]!, 0.5); approx(result.lumaHistogram[31]!, 0.5);
  assert.deepEqual(result.channelHistograms.r, result.channelHistograms.g);
  assert.deepEqual(result.channelHistograms.r, result.channelHistograms.b);
  approx(result.channelHistograms.r[0]!, 0.5); approx(result.channelHistograms.r[31]!, 0.5);
  assert.match(result.limitations.join(' '), /直方图/);
});

test('uniform mid-gray output concentrates every histogram in a single bin and comparison carries both', async () => {
  const result = await analyzeVisionProcessedPng(gray(2, 2, [128, 128, 128, 128]));
  result.lumaHistogram.forEach((value, index) => approx(value, index === 16 ? 1 : 0));
  approx(result.channelHistograms.g[16]!, 1);
  const comparison = await compareVisionProcessedPng(gray(1, 1, [128]), gray(1, 1, [10]));
  assert.equal(comparison.baseline.lumaHistogram.length, 32);
  assert.equal(comparison.candidate.channelHistograms.b.length, 32);
});

test('RGB observations use the declared luma weights without pretending to be calibrated color', async () => {
  const result = await analyzeVisionProcessedPng(png(3, 1, 2, Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 255])));
  approx(result.meanLuma, 1 / 3);
  approx(result.channelMeans.r, 1 / 3); approx(result.channelMeans.g, 1 / 3); approx(result.channelMeans.b, 1 / 3);
  assert.equal(result.nearBlackRatio, 0); assert.equal(result.nearWhiteRatio, 0);
  assert.match(result.limitations.join(' '), /未做线性化、ICC 或 Gamma 校正/);
});

test('all five PNG filters reconstruct the same known RGB pixel values', async () => {
  // Five precomputed scanlines exercise None/Sub/Up/Average/Paeth. Each pixel's
  // G and B code values are respectively R+10 and R+20.
  const lines = Buffer.from([
    0, 10, 20, 30, 40, 50, 60,
    1, 20, 30, 40, 30, 30, 30,
    2, 10, 10, 10, 10, 10, 10,
    3, 25, 30, 35, 20, 20, 20,
    4, 10, 10, 10, 10, 10, 10,
  ]);
  const result = await analyzeVisionProcessedPng(png(2, 5, 2, lines));
  approx(result.channelMeans.r, 45 / 255); approx(result.channelMeans.g, 55 / 255); approx(result.channelMeans.b, 65 / 255);
  approx(result.meanLuma, (2126 * 45 + 7152 * 55 + 722 * 65) / (10000 * 255));
  approx(result.stdLuma, Math.sqrt(425) / 255);
});

for (const [color, scanline] of [[4, [0, 0, 255, 255, 255]], [6, [0, 0, 0, 0, 255, 255, 255, 255, 255]]] as const) {
  test(`opaque PNG color type ${color} retains its actual color-code observations`, async () => {
    const result = await analyzeVisionProcessedPng(png(2, 1, color, Buffer.from(scanline)));
    approx(result.meanLuma, 0.5); approx(result.stdLuma, 0.5);
    assert.match(result.limitations.join(' '), /全图 Alpha 均为 255/);
  });
}

test('transparent and semitransparent color values cannot masquerade as visible output statistics', async () => {
  const grayAlpha = png(2, 1, 4, Buffer.from([0, 0, 0, 255, 255]));
  const rgba = png(2, 1, 6, Buffer.from([0, 0, 0, 0, 127, 255, 255, 255, 255]));
  const transparentRed = png(2, 1, 2, Buffer.from([0, 255, 0, 0, 0, 255, 0]), { beforeData: [chunk('tRNS', Buffer.from([0, 255, 0, 0, 0, 0]))] });
  for (const image of [grayAlpha, rgba, transparentRed]) await assert.rejects(analyzeVisionProcessedPng(image), fails('vision_quality_unavailable', 415));
  await assert.rejects(analyzeVisionProcessedPng(rgba, { x: 1, y: 0, width: 1, height: 1 }), fails('vision_quality_unavailable', 415), 'an opaque ROI must not hide transparency elsewhere in the output');
});

test('ROI statistics and candidate deltas describe the selected rectangle only', async () => {
  const before = gray(4, 2, [0, 0, 200, 200, 0, 0, 200, 200]);
  const after = gray(4, 2, [10, 10, 210, 210, 10, 10, 210, 210]);
  const roi = { x: 2, y: 0, width: 2, height: 2 };
  const result = await compareVisionProcessedPng(before, after, roi);
  assert.equal(result.method, 'png-output-comparison');
  assert.equal(result.baseline.pixelCount, 4); assert.equal(result.candidate.sampledPixels, 4);
  approx(result.baseline.meanLuma, 200 / 255); approx(result.candidate.meanLuma, 210 / 255);
  approx(result.delta.meanLuma, 10 / 255); approx(result.delta.channelMeans.r, 10 / 255);
  assert.equal(result.delta.stdLuma, 0); assert.equal(result.baseline.nearBlackRatio, 0);
  approx((await analyzeVisionProcessedPng(before)).meanLuma, 100 / 255);
  assert.equal((await analyzeVisionProcessedPng(before)).nearBlackRatio, 0.5);
  assert.match(result.limitations.join(' '), /不表示好坏或达标/);
  roi.x = 0;
  assert.equal(result.baseline.roi.x, 2, 'saved ROI must not alias the caller mutable input');
});

test('comparison rejects different full-frame dimensions even if the requested ROI fits both', async () => {
  await assert.rejects(compareVisionProcessedPng(gray(2, 2, [0, 0, 0, 0]), gray(3, 2, [0, 0, 0, 0, 0, 0]), { x: 0, y: 0, width: 1, height: 1 }), fails('vision_quality_dimension_mismatch', 409));
});

test('ROI must be a bounded, nonempty integer rectangle', async () => {
  const image = gray(2, 2, [0, 1, 2, 3]);
  for (const roi of [{ x: -1, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: 0, height: 1 }, { x: 1, y: 0, width: 2, height: 1 }, { x: 0.5, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: Number.NaN, height: 1 }]) await assert.rejects(analyzeVisionProcessedPng(image, roi), fails('vision_quality_invalid_roi', 400));
});

test('large output remains bounded at 65,536 observed pixels with an explicit sampling limitation', async () => {
  const size = 512; const lines = Buffer.alloc((size + 1) * size, 128);
  for (let y = 0; y < size; y++) lines[y * (size + 1)] = 0;
  const result = await analyzeVisionProcessedPng(png(size, size, 0, lines));
  assert.equal(result.pixelCount, 262144); assert.equal(result.sampledPixels, 65536);
  approx(result.meanLuma, 128 / 255); assert.equal(result.stdLuma, 0);
  assert.match(result.limitations.join(' '), /可能遗漏局部细节/);
});

test('JPEG, indexed-color, 16-bit and interlaced inputs explicitly report unsupported statistics', async () => {
  const inputs = [
    Buffer.from([255, 216, 255, 217]),
    png(2, 1, 3, Buffer.from([0, 0, 1]), { beforeData: [chunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255]))] }),
    png(1, 1, 0, Buffer.from([0, 0, 0]), { depth: 16 }),
    png(1, 1, 0, Buffer.from([0, 0]), { interlace: 1 }),
  ];
  for (const image of inputs) await assert.rejects(analyzeVisionProcessedPng(image), fails('vision_quality_unavailable', 415));
});

test('CRC errors, truncated chunks, invalid filters and incorrect scanline lengths cannot produce metrics', async () => {
  const valid = gray(2, 1, [1, 2]); const badCrc = Buffer.from(valid); badCrc[16] ^= 1;
  const cases = [badCrc, valid.subarray(0, valid.length - 1), png(2, 1, 0, Buffer.from([5, 1, 2])), png(2, 1, 0, Buffer.from([0, 1])), Buffer.concat([valid, Buffer.from([0])])];
  for (const image of cases) await assert.rejects(analyzeVisionProcessedPng(image), fails('vision_quality_invalid_png', 400));
});

test('compressed trailing data and a compressed pixel bomb are rejected inside the declared decode budget', async () => {
  const stream = deflateSync(Buffer.from([0, 1, 2]));
  const trailing = png(2, 1, 0, Buffer.alloc(0), { compressed: Buffer.concat([stream, Buffer.from('trailing')]) });
  const bomb = png(2, 1, 0, Buffer.alloc(0), { compressed: deflateSync(Buffer.alloc(1024 * 1024)) });
  for (const image of [trailing, bomb]) await assert.rejects(analyzeVisionProcessedPng(image), fails('vision_quality_invalid_png', 400));
});

test('PNG dimensions cannot bypass the decoded-pixel memory budget by declaring a small compressed stream', async () => {
  const tooLarge = png(8192, 3000, 2, Buffer.from([0]));
  await assert.rejects(analyzeVisionProcessedPng(tooLarge), fails('vision_quality_limit_exceeded', 413));
  await assert.rejects(analyzeVisionProcessedPng(png(8193, 1, 0, Buffer.from([0]))), fails('vision_quality_limit_exceeded', 413));
});

test('PNG IDAT must remain consecutive and unsupported animation does not silently become a still-image score', async () => {
  const split = png(2, 1, 0, Buffer.from([0, 1, 2]), { afterData: [chunk('tEXt', Buffer.from('key\0value')), chunk('IDAT', Buffer.alloc(0))] });
  await assert.rejects(analyzeVisionProcessedPng(split), fails('vision_quality_invalid_png', 400));
  const animation = png(2, 1, 0, Buffer.from([0, 1, 2]), { beforeData: [chunk('acTL', Buffer.from([0, 0, 0, 1, 0, 0, 0, 0]))] });
  await assert.rejects(analyzeVisionProcessedPng(animation), fails('vision_quality_unavailable', 415));
});

test('full-resolution edgeGradientMean and flatPatchNoiseProxy separate smooth ramps, sharp edges, and high-frequency grain', async () => {
  const w = 16, h = 16;
  const flatPixels = new Array<number>(w * h).fill(128);
  const rampPixels = Array.from({ length: w * h }, (_, i) => Math.floor(((i % w) / (w - 1)) * 200));
  const sharpEdgePixels = Array.from({ length: w * h }, (_, i) => ((((i % w) >> 2) & 1) === 0 ? 30 : 220));
  const noisyPixels = Array.from({ length: w * h }, (_, i) => {
    const x = i % w, y = Math.floor(i / w);
    return ((x + y) & 1) === 0 ? 150 : 106;
  });

  const flat = await analyzeVisionProcessedPng(gray(w, h, flatPixels));
  const ramp = await analyzeVisionProcessedPng(gray(w, h, rampPixels));
  const sharp = await analyzeVisionProcessedPng(gray(w, h, sharpEdgePixels));
  const noisy = await analyzeVisionProcessedPng(gray(w, h, noisyPixels));

  assert.equal(flat.edgeGradientMean, 0);
  assert.equal(flat.flatPatchNoiseProxy, 0);
  assert.ok((ramp.edgeGradientMean ?? 0) > 0.01);
  assert.ok((ramp.flatPatchNoiseProxy ?? 1) < 1e-6, 'linear ramp must not register as 2D high-frequency noise');
  assert.ok((sharp.edgeGradientMean ?? 0) > (ramp.edgeGradientMean ?? 0));
  assert.ok((sharp.flatPatchNoiseProxy ?? 1) < 1e-6, 'clean flat halves around a step edge must stay noise-free');
  assert.ok((noisy.flatPatchNoiseProxy ?? 0) > 0.05, 'checkerboard grain must register clearly on flatPatchNoiseProxy');

  const cmp = await compareVisionProcessedPng(gray(w, h, flatPixels), gray(w, h, noisyPixels));
  assert.ok((cmp.delta.flatPatchNoiseProxy ?? 0) > 0.05);
  assert.match(flat.limitations.join(' '), /edgeGradientMean.*flatPatchNoiseProxy/);

  const dbg = await analyzeVisionDebugPng(gray(w, h, noisyPixels));
  assert.ok(dbg.regions.every(r => (r.flatPatchNoiseProxy ?? 0) > 0.05));
});
