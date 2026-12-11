/**
 * Event-loop benchmark for the vision-workshop codec offload. Skipped unless RDK_VISION_CODEC_BENCH=1:
 *
 *   RDK_VISION_CODEC_BENCH=1 node --import tsx --test server/vision-workshop/vision-workshop-codec-bench.test.ts
 *
 * "Before" is the production kernel executed synchronously on the main thread, which is how these call
 * sites ran before the offload, plus the byte-at-a-time JS CRC-32 the original code paid on the same bytes
 * (the kernels themselves now use zlib's native CRC-32). "After" is the public asynchronous path: the
 * worker thread, or the libuv thread pool for preview deflate. Each workload first asserts that both
 * paths produce identical results.
 */
import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { codecWorkerCount } from './vision-workshop-codec-pool.js';
import { analyzeTargetChartKernel, buildStoredZipKernel, measurePngDebugKernel, measurePngStatisticsKernel, pngDimensionsKernel, rawPixelsExceedDepthKernel, renderModelPreviewKernel, type PngMeasureOutcome } from './vision-workshop-codec-worker.js';
import { createVisionArchive } from './vision-workshop-export.js';
import { analyzeVisionDebugPng, analyzeVisionProcessedPng, analyzeVisionTargetChart, compareVisionProcessedPng, prepareVisionModelPng } from './vision-workshop-quality.js';
import { validateVisionRaw, type VisionRawMetadata } from './vision-workshop-raw.js';
import { imageDimensions } from './vision-workshop-service.js';

const MIB = 1024 * 1024;
const LIMIT_MS = 50;
const ROUNDS = 3;
const SAMPLE_MS = 5;
const say = (line: string): void => console.log('[vision-codec-bench] ' + line);
const median = (values: number[]): number => [...values].sort((first, second) => first - second)[Math.floor(values.length / 2)]!;

/**
 * setInterval lateness: how long a timer due every 5 ms had to wait, i.e. what a concurrent alert or
 * OTLP request would experience. The callback can only fire once blocking work ends, so the probe
 * settles for a few periods before it is read.
 */
function startObserve(): () => Promise<number> {
  let last = performance.now(); let lateMs = 0;
  const timer = setInterval(() => { const now = performance.now(); lateMs = Math.max(lateMs, now - last - SAMPLE_MS); last = now; }, SAMPLE_MS);
  return async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, SAMPLE_MS * 4));
    clearInterval(timer);
    return lateMs;
  };
}

interface Reading { wallMs: number; lateMs: number }
const measured = <T>(outcome: PngMeasureOutcome<T>): T => { assert.ok(outcome.ok); return outcome.value; }
const worst = (readings: Reading[]): number => Math.max(...readings.map(reading => reading.lateMs));
const throughput = (readings: Reading[], inputBytes: number): string => (inputBytes / MIB / (median(readings.map(reading => reading.wallMs)) / 1000)).toFixed(1) + ' MiB/s';

/**
 * The original code computed CRC-32 with a byte-at-a-time JS table; the kernels now use zlib's native CRC-32.
 * The synchronous reference pays that legacy CRC over the same bytes first, so "before" is the real old cost.
 */
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => { let crc = value; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ crc >>> 1 : crc >>> 1; return crc >>> 0; });
function legacyCrc(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255]! ^ crc >>> 8;
  return (crc ^ 0xffffffff) >>> 0;
}

async function benchmark(workload: string, inputBytes: number, before: () => void, after: () => Promise<unknown>, identical: () => Promise<void>): Promise<{ sync: Reading[]; off: Reading[] }> {
  await identical();
  const sync: Reading[] = []; const off: Reading[] = [];
  for (let round = 0; round <= ROUNDS; round++) {
    let probe = startObserve(); let started = performance.now(); before(); const syncWall = performance.now() - started;
    const syncLate = await probe();
    probe = startObserve(); started = performance.now(); await after(); const offWall = performance.now() - started;
    const offLate = await probe();
    if (round === 0) continue; // warm-up round: both paths JIT-compile and the worker thread starts
    sync.push({ wallMs: syncWall, lateMs: syncLate }); off.push({ wallMs: offWall, lateMs: offLate });
  }
  const wall = (readings: Reading[]): string => median(readings.map(reading => reading.wallMs)).toFixed(0).padStart(4) + ' ms';
  say(`${workload} — input ${(inputBytes / MIB).toFixed(1)} MiB`);
  say(`  before, synchronous on the event loop : max event-loop delay ${worst(sync).toFixed(1).padStart(7)} ms | wall median ${wall(sync)}, ${throughput(sync, inputBytes)}`);
  say(`  after, off the event loop            : max event-loop delay ${worst(off).toFixed(1).padStart(7)} ms | wall median ${wall(off)}, ${throughput(off, inputBytes)}`);
  return { sync, off };
}

function paeth(left: number, above: number, upperLeft: number): number {
  const prediction = left + above - upperLeft;
  const leftDistance = Math.abs(prediction - left); const aboveDistance = Math.abs(prediction - above); const cornerDistance = Math.abs(prediction - upperLeft);
  return leftDistance <= aboveDistance && leftDistance <= cornerDistance ? left : aboveDistance <= cornerDistance ? above : upperLeft;
}
/** Photo-like 8-bit RGB whose rows cycle through all five PNG filters; it fits the 16 MiB image upload limit. */
function photoPng(width: number, height: number, seed: number): Buffer {
  const channels = 3; const rowBytes = width * channels; const stride = rowBytes + 1;
  const raw = Buffer.alloc(stride * height); const lines = Buffer.alloc(stride * height);
  let state = seed; const grain = (): number => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state & 255; };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const position = y * stride + 1 + x * channels; const horizontal = (x / width) * 200 + 20; const vertical = (y / height) * 200 + 20;
    const texture = Math.sin(x * 0.011) * Math.cos(y * 0.013) * 12;
    raw[position] = (horizontal + texture + (grain() & 2)) & 255; raw[position + 1] = (vertical + texture + (grain() & 2)) & 255; raw[position + 2] = ((horizontal + vertical) / 2 + (grain() & 2)) & 255;
  }
  for (let y = 0; y < height; y++) {
    const row = y * stride; const filter = y % 5; lines[row] = filter;
    for (let index = 0; index < rowBytes; index++) {
      const position = row + 1 + index; const left = index >= channels ? raw[position - channels]! : 0; const above = y ? raw[position - stride]! : 0;
      const upperLeft = y && index >= channels ? raw[position - stride - channels]! : 0;
      const prediction = filter === 1 ? left : filter === 2 ? above : filter === 3 ? Math.floor((left + above) / 2) : filter === 4 ? paeth(left, above, upperLeft) : 0;
      lines[position] = (raw[position]! - prediction) & 255;
    }
  }
  const chunk = (kind: string, payload: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(kind), payload]); const length = Buffer.alloc(4); length.writeUInt32BE(payload.length);
    const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(lines, { level: 4 })), chunk('IEND', Buffer.alloc(0))]);
}

test('vision codec offload keeps the event loop responsive under worst-case image workloads', { skip: process.env.RDK_VISION_CODEC_BENCH !== '1', timeout: 600_000 }, async () => {
  const width = 4096; const height = 3072;
  const photo = photoPng(width, height, 0x2f6e2b1); const second = photoPng(width, height, 0x51ed270b);
  const decodedBytes = (1 + width * 3) * height;
  // The largest RAW the service accepts: 8192 × 3902 12-bit unpacked words, 32M pixels, just under 64 MiB.
  const metadata: VisionRawMetadata = { scene: 'benchmark', width: 8192, height: 3902, bitDepth: 12, bayer: 'RGGB', packing: 'unpacked16le', stride: 16384, blackLevel: 256, whiteLevel: 4095 };
  const raw = Buffer.alloc(metadata.stride * metadata.height); randomFillSync(raw);
  for (let index = 1; index < raw.length; index += 2) raw[index] &= 0x0f;
  const rawLayout = { width: metadata.width, height: metadata.height, stride: metadata.stride, maximum: 4095 };
  // A full experiment bundle at the default 128 MiB per-experiment quota: 64 RAW + 128 frames + metadata.
  const assets = Array.from({ length: 8 }, () => { const data = Buffer.allocUnsafe(MIB); randomFillSync(data); return data; });
  const entries = [
    { name: 'manifest.json', data: Buffer.from('{}') }, { name: 'handbook.md', data: Buffer.from('benchmark') },
    ...Array.from({ length: 64 }, (_, index) => ({ name: `raw/${index}.raw`, data: assets[index % assets.length]! })),
    ...Array.from({ length: 128 }, (_, index) => ({ name: `frames/${index}.png`, data: assets[index % assets.length]!.subarray(0, MIB / 2) })),
  ];
  const bundleBytes = entries.reduce((sum, entry) => sum + entry.data.length, 0);

  say(`node ${process.version}; ${ROUNDS} measured rounds per path after one warm-up round; setInterval sample every ${SAMPLE_MS} ms; limit ${LIMIT_MS} ms`);
  say(`workloads: PNG ${width}×${height} RGB = ${(photo.length / MIB).toFixed(1)} MiB encoded / ${(decodedBytes / MIB).toFixed(1)} MiB decoded, rows cycling all five filters; RAW 12-bit ${(raw.length / MIB).toFixed(1)} MiB; ZIP ${(bundleBytes / MIB).toFixed(0)} MiB in ${entries.length} entries`);
  const results: Array<{ sync: Reading[]; off: Reading[] }> = [];

  results.push(await benchmark('PNG statistics (analyzeVisionProcessedPng)', photo.length,
    () => { legacyCrc(photo); measurePngStatisticsKernel(photo); },
    async () => { await analyzeVisionProcessedPng(photo); },
    async () => { assert.deepEqual(await analyzeVisionProcessedPng(photo), measured(measurePngStatisticsKernel(photo))); }));
  results.push(await benchmark('PNG admission probe (imageDimensions)', photo.length,
    () => { legacyCrc(photo); pngDimensionsKernel(photo); },
    async () => { await imageDimensions(photo, 'image/png'); },
    async () => { assert.deepEqual(await imageDimensions(photo, 'image/png'), pngDimensionsKernel(photo)); }));
  results.push(await benchmark('model preview (prepareVisionModelPng)', photo.length,
    () => { legacyCrc(photo); legacyCrc(renderModelPreviewKernel(photo).data); },
    async () => { await prepareVisionModelPng(photo); },
    async () => { assert.deepEqual(await prepareVisionModelPng(photo), renderModelPreviewKernel(photo)); }));
  results.push(await benchmark('AI debug regions (analyzeVisionDebugPng)', photo.length,
    () => { legacyCrc(photo); measurePngDebugKernel(photo); },
    async () => { await analyzeVisionDebugPng(photo); },
    async () => { assert.deepEqual(await analyzeVisionDebugPng(photo), measured(measurePngDebugKernel(photo))); }));
  results.push(await benchmark('target chart (analyzeVisionTargetChart)', photo.length,
    () => { legacyCrc(photo); analyzeTargetChartKernel(photo); },
    async () => { await analyzeVisionTargetChart(photo); },
    async () => { assert.deepEqual(await analyzeVisionTargetChart(photo), analyzeTargetChartKernel(photo)); }));
  results.push(await benchmark('paired comparison (compareVisionProcessedPng)', photo.length + second.length,
    () => { legacyCrc(photo); legacyCrc(second); measurePngStatisticsKernel(photo); measurePngStatisticsKernel(second); },
    async () => { await compareVisionProcessedPng(photo, second); },
    async () => {
      const comparison = await compareVisionProcessedPng(photo, second);
      assert.deepEqual(comparison.baseline, measured(measurePngStatisticsKernel(photo)));
      assert.deepEqual(comparison.candidate, measured(measurePngStatisticsKernel(second)));
    }));
  results.push(await benchmark('RAW pixel validation (validateVisionRaw)', raw.length,
    () => { rawPixelsExceedDepthKernel(raw, rawLayout); },
    async () => { await validateVisionRaw(raw, metadata); },
    async () => {
      assert.equal(rawPixelsExceedDepthKernel(raw, rawLayout), false);
      assert.deepEqual(await validateVisionRaw(raw, metadata), metadata);
      raw.writeUInt16LE(4096, raw.length - 2);
      try {
        assert.equal(rawPixelsExceedDepthKernel(raw, rawLayout), true);
        await assert.rejects(validateVisionRaw(raw, metadata), /vision_raw_invalid: pixel exceeds declared bitDepth; check packing and alignment/);
      } finally { raw.writeUInt16LE(4095, raw.length - 2); }
    }));
  results.push(await benchmark('experiment bundle (createVisionArchive)', bundleBytes,
    () => { for (const entry of entries) legacyCrc(entry.data); buildStoredZipKernel(entries); },
    async () => { await createVisionArchive(entries); },
    async () => { assert.deepEqual(await createVisionArchive(entries), buildStoredZipKernel(entries)); }));

  const off = results.flatMap(result => result.off); const sync = results.flatMap(result => result.sync);
  const worstDelay = worst(off);
  say(`RESULT: worst event-loop delay ${worst(sync).toFixed(1)} ms before -> ${worstDelay.toFixed(1)} ms after (limit ${LIMIT_MS} ms); identical results verified for ${results.length} workloads; codec workers alive ${codecWorkerCount()}`);
  assert.ok(worstDelay < LIMIT_MS, `event-loop delay ${worstDelay.toFixed(1)} ms reached the ${LIMIT_MS} ms limit`);
});
