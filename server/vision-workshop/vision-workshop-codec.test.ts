import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { crc32, deflate, deflateSync, inflateSync } from 'node:zlib';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import type { Worker } from 'node:worker_threads';
import { codecWorkerCount, codecWorkerMode, createCodecPool, runCodecJob, CodecJobError } from './vision-workshop-codec-pool.js';
import { analyzeTargetChartKernel, buildStoredZipKernel, measurePngStatisticsKernel, pngDimensionsKernel, rawPixelsExceedDepthKernel, type PngMeasureOutcome } from './vision-workshop-codec-worker.js';
import { createVisionArchive, visionCrc32, type VisionArchiveEntry } from './vision-workshop-export.js';
import { analyzeVisionProcessedPng, analyzeVisionTargetChart, buildVisionTargetChartPng, VisionQualityError } from './vision-workshop-quality.js';
import { analyzeVisionRaw } from './vision-workshop-raw.js';
import type { VisionOutputStatistics } from './vision-workshop-domain-types.js';
import { imageDimensions, VisionWorkshopError } from './vision-workshop-service.js';

/** Independent bitwise CRC-32, computed per byte so it shares no table with the production code. */
function referenceCrc(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ crc >>> 1 : crc >>> 1; }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(kind: string, payload: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(kind), payload]); const length = Buffer.alloc(4); length.writeUInt32BE(payload.length);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(referenceCrc(body));
  return Buffer.concat([length, body, checksum]);
}
function chunkAt(png: Buffer, offset: number): { kind: string; payload: Buffer; end: number } {
  const length = png.readUInt32BE(offset);
  return { kind: png.toString('ascii', offset + 4, offset + 8), payload: png.subarray(offset + 8, offset + 8 + length), end: offset + 12 + length };
}
function paeth(left: number, above: number, upperLeft: number): number {
  const prediction = left + above - upperLeft;
  const leftDistance = Math.abs(prediction - left); const aboveDistance = Math.abs(prediction - above); const cornerDistance = Math.abs(prediction - upperLeft);
  return leftDistance <= aboveDistance && leftDistance <= cornerDistance ? left : aboveDistance <= cornerDistance ? above : upperLeft;
}
/** A filtered RGB PNG whose rows cycle through None / Sub / Up / Average / Paeth. */
function rgbPng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const channels = 3; const stride = 1 + width * channels;
  const raw = Buffer.alloc(stride * height); const lines = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b] = pixel(x, y); raw[y * stride + 1 + x * channels] = r; raw[y * stride + 2 + x * channels] = g; raw[y * stride + 3 + x * channels] = b;
  }
  for (let y = 0; y < height; y++) {
    const row = y * stride; const filter = (y * 3 + 1) % 5; lines[row] = filter;
    for (let index = 0; index < width * channels; index++) {
      const position = row + 1 + index; const left = index >= channels ? raw[position - channels]! : 0; const above = y ? raw[position - stride]! : 0;
      const upperLeft = y && index >= channels ? raw[position - stride - channels]! : 0;
      const prediction = filter === 1 ? left : filter === 2 ? above : filter === 3 ? Math.floor((left + above) / 2) : filter === 4 ? paeth(left, above, upperLeft) : 0;
      lines[position] = (raw[position]! - prediction) & 255;
    }
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(lines)), pngChunk('IEND', Buffer.alloc(0))]);
}
/** Re-encode every IDAT with deflateSync; equal bytes prove the thread-pool deflate produced the same stream. */
function withSynchronousIdat(png: Buffer): Buffer {
  const parts: Buffer[] = [png.subarray(0, 8)];
  for (let offset = 8; offset < png.length;) {
    const { kind, payload, end } = chunkAt(png, offset);
    parts.push(png.subarray(offset, offset + 8), kind === 'IDAT' ? deflateSync(inflateSync(payload)) : payload, png.subarray(end - 4, end));
    offset = end;
  }
  return Buffer.concat(parts);
}
const mosaic = rgbPng(96, 72, (x, y) => [(x * 7 + y * 3) & 255, (x * y + 11) & 255, (x ^ y ^ 0x5a) & 255]);

test('native CRC-32 matches the bitwise PNG/ZIP reference on every buffer size class', () => {
  assert.equal(visionCrc32(Buffer.from('123456789')), 0xcbf43926);
  for (const size of [0, 1, 2, 3, 4, 5, 17, 255, 256, 65535, 65536, 65537, 1 << 20]) {
    const bytes = randomBytes(size);
    assert.equal(crc32(bytes), referenceCrc(bytes), 'zlib.crc32 over ' + size + ' bytes');
    assert.equal(visionCrc32(bytes), referenceCrc(bytes), 'visionCrc32 over ' + size + ' bytes');
  }
});

test('worker measurement, dimension probe and RAW range check return identical results without detaching the input', async () => {
  const original = Buffer.from(mosaic);
  const pooled = await runCodecJob<PngMeasureOutcome<VisionOutputStatistics>>({ kind: 'png-statistics', data: mosaic, roi: { x: 8, y: 9, width: 40, height: 50 } });
  assert.deepEqual(pooled, measurePngStatisticsKernel(mosaic, { x: 8, y: 9, width: 40, height: 50 }));
  assert.ok(pooled.ok && pooled.value.pixelCount === 2000 && pooled.value.sampledPixels === 2000);
  assert.deepEqual(mosaic, original, 'the caller keeps its archived bytes');
  // Only the bounded statistics cross back, not the decoded pixels.
  assert.deepEqual(Object.keys(pooled.ok ? pooled : {}).sort(), ['ok', 'png', 'value']);
  const chartFrame = rgbPng(480, 160, (x, y) => [(x * 3) & 255, (y * 5) & 255, (x + y) & 255]);
  assert.deepEqual(await analyzeVisionTargetChart(chartFrame), analyzeTargetChartKernel(chartFrame));
  assert.deepEqual(await imageDimensions(mosaic, 'image/png'), { width: 96, height: 72 });
  assert.deepEqual(await imageDimensions(mosaic, 'image/png'), pngDimensionsKernel(mosaic));

  const raw = Buffer.alloc(64 * 48 * 2); for (let index = 0; index < raw.length; index += 2) raw.writeUInt16LE((index * 37) & 4095, index);
  const layout = { width: 64, height: 48, stride: 128, maximum: 4095 };
  assert.equal(await runCodecJob<boolean>({ kind: 'raw-pixel-range', data: raw, layout }), false);
  assert.equal(rawPixelsExceedDepthKernel(raw, layout), false);
  raw.writeUInt16LE(4096, 128 * 31 + 6 * 2);
  assert.equal(await runCodecJob<boolean>({ kind: 'raw-pixel-range', data: raw, layout }), true);
  assert.equal(rawPixelsExceedDepthKernel(raw, layout), true);
  assert.equal(raw.readUInt16LE(128 * 31 + 6 * 2), 4096);
  assert.ok(codecWorkerCount() >= 1);
});

test('refusals keep their code, status and order relative to ROI validation', async () => {
  const badCrc = Buffer.from(mosaic); badCrc[16] ^= 1;
  const invalidRoi = { x: 500, y: 0, width: 1, height: 1 };
  // A parse refusal (chunk CRC) precedes ROI validation, exactly as the synchronous parser did.
  await assert.rejects(analyzeVisionProcessedPng(badCrc, invalidRoi), (error: unknown) =>
    error instanceof VisionQualityError && error.code === 'vision_quality_invalid_png' && error.status === 400 && error.reason === 'PNG chunk CRC does not match');
  // Replace the pixel stream by one carrying an out-of-range filter byte on row 5.
  const first = chunkAt(mosaic, 33); const scanlines = inflateSync(first.payload); scanlines[5 * (1 + 96 * 3)] = 5;
  const badFilter = Buffer.concat([mosaic.subarray(0, 33), pngChunk('IDAT', deflateSync(scanlines)), pngChunk('IEND', Buffer.alloc(0))]);
  await assert.rejects(analyzeVisionProcessedPng(badFilter), (error: unknown) =>
    error instanceof VisionQualityError && error.code === 'vision_quality_invalid_png' && error.reason === 'PNG scanline filter must be 0–4');
  // A decode refusal (filter byte) follows ROI validation.
  await assert.rejects(analyzeVisionProcessedPng(badFilter, invalidRoi), (error: unknown) => error instanceof VisionQualityError && error.code === 'vision_quality_invalid_roi');
  assert.deepEqual((await analyzeVisionProcessedPng(mosaic, { x: 4, y: 5, width: 6, height: 7 })).roi, { x: 4, y: 5, width: 6, height: 7 });
});

test('archive admission maps kernel refusals to the original workshop error and surfaces kernel failures as unavailable', async () => {
  const truncated = mosaic.subarray(0, mosaic.length - 1);
  let kernelReason = '';
  try { pngDimensionsKernel(truncated); } catch (error) { kernelReason = (error as Error).message; }
  assert.equal(kernelReason, 'PNG 图像内容不完整');
  await assert.rejects(imageDimensions(truncated, 'image/png'), (error: unknown) =>
    error instanceof VisionWorkshopError && error.code === 'invalid_image' && error.message === kernelReason && error.status === 400);
  await assert.rejects(imageDimensions(Buffer.from([255, 216, 255, 217]), 'image/jpeg'), (error: unknown) =>
    error instanceof VisionWorkshopError && error.code === 'invalid_image' && error.message === '文件不是完整 JPEG 图像');
  // An unexpected kernel failure is an unavailable worker, never a verdict on the uploaded bytes.
  await assert.rejects(runCodecJob({ kind: 'png-dimensions', data: undefined as never }), (error: unknown) =>
    error instanceof CodecJobError && /reading 'length'/.test(error.message));
  await assert.rejects(runCodecJob({ kind: 'unknown' } as never), /vision_codec_job_unknown/);
});

test('ZIP built in the worker is byte-identical to the synchronous kernel and carries reference CRC values', async () => {
  const entries = ['manifest.json', 'handbook.md', 'raw/0.raw', 'frames/0.png', 'sdk-effects/x.json'].map((name, index) => ({ name, data: index % 2 ? randomBytes(1 + index * 7000) : Buffer.alloc(index * 4096, index) }));
  entries.push({ name: 'empty.bin', data: Buffer.alloc(0) });
  const kept = entries.map((entry) => Buffer.from(entry.data));
  const archive = await createVisionArchive(entries);
  assert.ok(Buffer.isBuffer(archive));
  assert.deepEqual(archive, buildStoredZipKernel(entries));
  entries.forEach((entry, index) => assert.deepEqual(entry.data, kept[index], 'entry bytes stay with the caller'));
  let offset = 0;
  for (const entry of entries) {
    assert.equal(archive.readUInt32LE(offset), 0x04034b50);
    const nameSize = archive.readUInt16LE(offset + 26); const size = archive.readUInt32LE(offset + 18);
    assert.equal(archive.toString('utf8', offset + 30, offset + 30 + nameSize), entry.name);
    assert.deepEqual(archive.subarray(offset + 30 + nameSize, offset + 30 + nameSize + size), entry.data);
    assert.equal(archive.readUInt32LE(offset + 14), referenceCrc(entry.data));
    offset += 30 + nameSize + size;
  }
  const invalid: Array<[VisionArchiveEntry[], RegExp]> = [
    [[], /vision_archive_entry_limit/],
    [Array.from({ length: 641 }, (_, index) => ({ name: 'e/' + index, data: Buffer.alloc(0) })), /vision_archive_entry_limit/],
    [[{ name: '../x', data: Buffer.alloc(1) }], /vision_archive_invalid_name/],
  ];
  for (const [input, pattern] of invalid) await assert.rejects(createVisionArchive(input), pattern);
});

test('previews encoded through the libuv thread pool carry the bytes deflateSync would have produced', async () => {
  const deflateOnThreadPool = promisify(deflate);
  for (const sample of [Buffer.alloc(0), Buffer.from('preview preview preview'), randomBytes(70000), Buffer.alloc(320 * 240 * 3 + 240, 137)]) {
    assert.deepEqual(await deflateOnThreadPool(sample), deflateSync(sample));
  }
  const raw = Buffer.alloc(64 * 48 * 2); for (let index = 0; index < raw.length; index += 2) raw.writeUInt16LE((index * 37) & 4095, index);
  const analysis = await analyzeVisionRaw(raw, { scene: '预览', width: 64, height: 48, bitDepth: 12, bayer: 'RGGB', packing: 'unpacked16le', stride: 128, blackLevel: 256, whiteLevel: 4095 });
  assert.deepEqual(withSynchronousIdat(analysis.previewPng), analysis.previewPng);
  const chart = await buildVisionTargetChartPng();
  assert.deepEqual(withSynchronousIdat(chart), chart);
  assert.deepEqual(await imageDimensions(chart, 'image/png'), { width: 12 * 130, height: 2 * 130 });
});

test('parallel jobs are each answered with their own image', async () => {
  const images = Array.from({ length: 12 }, (_, index) => rgbPng(8 + index * 9, 4 + index * 5, (x, y) => [x & 255, (y + index) & 255, (x * y + index) & 255]));
  const outcomes = await Promise.all(images.map((data) => runCodecJob<PngMeasureOutcome<VisionOutputStatistics>>({ kind: 'png-statistics', data })));
  outcomes.forEach((outcome, index) => {
    assert.deepEqual(outcome, measurePngStatisticsKernel(images[index]!));
    assert.ok(outcome.ok);
    assert.equal(outcome.png.width, 8 + index * 9);
    assert.equal(outcome.png.height, 4 + index * 5);
  });
});

/** 只实现线程池用到的线程接口：postMessage 后按脚本派发消息、error 或 exit。 */
function fakeWorker(script: 'error' | 'crash-after-first'): Worker {
  const emitter = new EventEmitter() as EventEmitter & { unref(): void; ref(): void; postMessage(): void; terminate(): Promise<number> };
  emitter.unref = () => undefined; emitter.ref = () => undefined; emitter.terminate = async () => 0;
  let handled = 0;
  emitter.postMessage = () => {
    handled += 1;
    queueMicrotask(() => {
      if (script === 'error') emitter.emit('error', new Error('worker startup failure'));
      else if (handled > 1) emitter.emit('exit', 1);
      else emitter.emit('message', { ok: false, failure: { name: 'CodecRejection', message: 'fake refusal', code: 'invalid_image', status: 400 } });
    });
  };
  return emitter as unknown as Worker;
}
const dimensions = (png: Buffer) => ({ kind: 'png-dimensions' as const, data: png });

test('工作线程文件缺失（单文件打包产物）时回退主线程同步执行：结果一致，拒绝码不变，只告警一次', async () => {
  const png = rgbPng(8, 8, () => [10, 200, 30]);
  const warnings: string[] = [];
  const pool = createCodecPool({ workerUrl: null, warn: (message) => warnings.push(message) });
  assert.equal(pool.mode(), 'sync'); assert.equal(pool.syncReason(), 'vision_codec_worker_missing');
  const first = await pool.run<{ width: number; height: number }>(dimensions(png));
  const second = await pool.run<{ width: number; height: number }>(dimensions(png));
  assert.deepEqual(first, pngDimensionsKernel(png)); assert.deepEqual(second, first);
  // 拒绝码与工作线程路径一致：尺寸探测对非法图片直接以 invalid_image 拒绝。
  await assert.rejects(pool.run({ kind: 'png-dimensions', data: Buffer.from('not a png') }),
    (error: unknown) => error instanceof CodecJobError && error.code === 'invalid_image');
  assert.equal(warnings.length, 1); assert.match(warnings[0], /vision_codec_worker_missing/);
  assert.equal(pool.workerCount(), 0);
});

test('线程无法创建时整体回退：已排队的任务全部在主线程完成并给出相同结果', async () => {
  const png = rgbPng(4, 4, () => [1, 2, 3]);
  const warnings: string[] = [];
  const pool = createCodecPool({ workerUrl: new URL('file:///nowhere/worker.js'), spawn: () => { throw new Error('worker threads unavailable'); }, warn: (message) => warnings.push(message) });
  const results = await Promise.all([1, 2, 3].map(() => pool.run<{ width: number; height: number }>(dimensions(png))));
  assert.ok(results.every((item) => item.width === 4 && item.height === 4));
  assert.equal(pool.mode(), 'sync'); assert.equal(pool.syncReason(), 'vision_codec_worker_start_failed'); assert.equal(warnings.length, 1);
});

test('线程在完成首个任务前异常退出时回退；完成过任务后再崩溃，在途任务按失败结束', async () => {
  const png = rgbPng(4, 4, () => [1, 2, 3]);
  const failing = createCodecPool({ workerUrl: new URL('file:///nowhere/worker.js'), spawn: () => fakeWorker('error'), warn: () => undefined });
  assert.deepEqual(await failing.run(dimensions(png)), { width: 4, height: 4 });
  assert.equal(failing.syncReason(), 'vision_codec_worker_start_failed');

  const crashing = createCodecPool({ workerUrl: new URL('file:///nowhere/worker.js'), spawn: () => fakeWorker('crash-after-first'), warn: () => undefined });
  await assert.rejects(crashing.run(dimensions(png)), (error: unknown) => error instanceof CodecJobError && error.message === 'fake refusal');
  assert.equal(crashing.syncReason(), null, '完成过任务的线程崩溃不触发整体回退');
  await assert.rejects(crashing.run(dimensions(png)), (error: unknown) => error instanceof CodecJobError && error.message === 'vision_codec_worker_failed');
});

test('池大小为 0（配置停用）时在主线程执行；逐文件部署的默认线程池走工作线程', async () => {
  const png = rgbPng(4, 4, () => [4, 5, 6]);
  const disabled = createCodecPool({ workerUrl: new URL('file:///nowhere/worker.js'), poolSize: 0, spawn: () => { throw new Error('must not spawn'); } });
  assert.equal(disabled.syncReason(), 'vision_codec_worker_disabled');
  assert.deepEqual(await disabled.run(dimensions(png)), { width: 4, height: 4 });
  assert.equal(codecWorkerMode(), 'worker', '源码与 dist 都是逐文件布局，必须走工作线程');
  assert.deepEqual(await runCodecJob<{ width: number; height: number }>(dimensions(png)), { width: 4, height: 4 });
});
