import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { configureObservabilityAccess, resetObservabilityAccessAdapter } from '../monitoring/observability-access-adapter.js';
import { VisionWorkshopService } from './vision-workshop-service.js';
import { VisionDeviceRegistry, validateVisionCameraControls, type VisionDeviceAdapter } from './vision-workshop-device.js';
import type { VisionCameraControls, VisionDeviceProfile } from './vision-workshop-domain-types.js';
import { registerVisionWorkshopRoutes, VISION_WORKSHOP_API as API } from './vision-workshop-routes.js';
import { visionCrc32 } from './vision-workshop-export.js';
import { analyzeVisionProcessedPng } from './vision-workshop-quality.js';
import { buildVisionPreviewTransform, renderVisionAutoTunePreview, VISION_AUTO_TUNE_PREVIEW_MODEL } from './vision-workshop-auto-tune-preview.js';

const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

function rgbPng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const chunk = (name: string, bytes: Buffer) => { const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length); const body = Buffer.concat([Buffer.from(name), bytes]); const crc = Buffer.alloc(4); crc.writeUInt32BE(visionCrc32(body)); return Buffer.concat([size, body, crc]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows: number[] = [];
  for (let y = 0; y < height; y++) { rows.push(0); for (let x = 0; x < width; x++) rows.push(...pixel(x, y)); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}

const fixtureControls = (overrides: Partial<Record<string, number | boolean>> = {}): VisionCameraControls => ({
  brightness: { value: typeof overrides.brightness === 'number' ? overrides.brightness : -6, min: -64, max: 64, step: 1, writable: true, active: true },
  contrast: { value: typeof overrides.contrast === 'number' ? overrides.contrast : 6, min: 0, max: 95, step: 1, writable: true, active: true },
  saturation: { value: typeof overrides.saturation === 'number' ? overrides.saturation : 69, min: 0, max: 100, step: 1, writable: true, active: true },
  gamma: { value: typeof overrides.gamma === 'number' ? overrides.gamma : 100, min: 50, max: 250, step: 1, writable: true, active: true },
  sharpness: { value: typeof overrides.sharpness === 'number' ? overrides.sharpness : 2, min: 0, max: 10, step: 1, writable: true, active: true },
  hue: { value: typeof overrides.hue === 'number' ? overrides.hue : 0, min: -2000, max: 2000, step: 1, writable: true, active: true },
  whiteBalanceTemperature: { value: typeof overrides.whiteBalanceTemperature === 'number' ? overrides.whiteBalanceTemperature : 4600, min: 2800, max: 6500, step: 1, writable: true, active: overrides.autoWhiteBalance === false },
  autoWhiteBalance: { value: typeof overrides.autoWhiteBalance === 'boolean' ? overrides.autoWhiteBalance : true, writable: true },
  autoExposure: { value: typeof overrides.autoExposure === 'boolean' ? overrides.autoExposure : true, writable: true },
});

test('objective statistics expose ordered percentiles, saturation and a 3x3 block grid', async () => {
  const gradient = rgbPng(12, 12, (x, y) => { const v = x < 6 ? 10 + y : 220 + y; return [v, v, v]; });
  const stats = await analyzeVisionProcessedPng(gradient);
  assert.ok(stats.percentiles);
  assert.ok(stats.percentiles!.p01 <= stats.percentiles!.p05);
  assert.ok(stats.percentiles!.p05 <= stats.percentiles!.p50);
  assert.ok(stats.percentiles!.p50 <= stats.percentiles!.p95);
  assert.ok(stats.percentiles!.p95 <= stats.percentiles!.p99);
  assert.ok(stats.percentiles!.p05 < 0.1 && stats.percentiles!.p95 > 0.8);
  assert.equal(stats.meanSaturation, 0);
  assert.ok(stats.blockGrid && stats.blockGrid.rows === 3 && stats.blockGrid.columns === 3 && stats.blockGrid.blocks.length === 9);
  const left = stats.blockGrid!.blocks.filter(block => block.column === 0);
  const right = stats.blockGrid!.blocks.filter(block => block.column === 2);
  assert.ok(left.every(block => block.meanLuma < 0.1) && right.every(block => block.meanLuma > 0.8));

  const colorful = rgbPng(8, 8, (x, y) => (x + y) % 2 === 0 ? [255, 0, 0] : [0, 0, 255]);
  assert.ok((await analyzeVisionProcessedPng(colorful)).meanSaturation! > 0.9);
  const mixed = rgbPng(12, 12, (x, _y) => x < 6 ? [128, 128, 128] : [220, 40, 40]);
  const mixedStats = await analyzeVisionProcessedPng(mixed);
  assert.ok(mixedStats.neutralChannelMeans);
  assert.ok(Math.abs(mixedStats.neutralChannelMeans!.r - 0.502) < 0.01);
  assert.ok(Math.abs(mixedStats.neutralPixelRatio! - 0.5) < 0.02);
  assert.equal((await analyzeVisionProcessedPng(colorful)).neutralChannelMeans, undefined);
});

test('offline preview transfer renders brighter/darker candidates deterministically and flags unmodeled controls', async () => {
  const source = rgbPng(24, 24, (x, y) => { const value = 70 + x * 4 + y * 2; return [value, value, value]; });
  const controls = fixtureControls();
  const baseline = await analyzeVisionProcessedPng(source);

  const brighter = await renderVisionAutoTunePreview(source, controls, { brightness: 34 });
  assert.equal(brighter.model, VISION_AUTO_TUNE_PREVIEW_MODEL);
  assert.equal(brighter.applied[0]!.effect, 'rgb_transfer');
  assert.equal(brighter.applied[0]!.key, 'brightness');
  assert.ok(brighter.candidate.statistics.meanLuma > baseline.meanLuma + 0.02);
  assert.equal(brighter.candidate.data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(digest(brighter.candidate.data), brighter.candidate.sha256);
  assert.ok(brighter.candidate.data.length < source.length + 4096);
  const repeated = await renderVisionAutoTunePreview(source, controls, { brightness: 34 });
  assert.equal(digest(repeated.candidate.data), brighter.candidate.sha256);

  const darker = await renderVisionAutoTunePreview(source, controls, { brightness: -40 });
  assert.ok(darker.candidate.statistics.meanLuma < baseline.meanLuma - 0.02);
  assert.ok(darker.candidate.statistics.meanLuma < brighter.candidate.statistics.meanLuma);

  const contrast = await renderVisionAutoTunePreview(source, controls, { contrast: 40 });
  assert.ok(contrast.candidate.statistics.stdLuma > baseline.stdLuma);

  const checker = rgbPng(24, 24, (x, y) => { const value = (x + y) % 2 === 0 ? 80 : 170; return [value, value, value]; });
  const checkerBaseline = await analyzeVisionProcessedPng(checker);
  const sharpened = await renderVisionAutoTunePreview(checker, controls, { sharpness: 8 });
  assert.equal(sharpened.applied[0]!.effect, 'rgb_transfer');
  assert.ok(sharpened.candidate.statistics.edgeGradientMean! > checkerBaseline.edgeGradientMean!);

  const unmodeled = buildVisionPreviewTransform(controls, { hue: 500, saturation: 80 });
  assert.equal(unmodeled.applied.find(change => change.key === 'hue')!.effect, 'unmodeled');
  assert.equal(unmodeled.applied.find(change => change.key === 'saturation')!.effect, 'rgb_transfer');
  assert.ok(unmodeled.warnings.some(warning => warning.includes('hue')));
  assert.throws(() => buildVisionPreviewTransform(controls, { nosuch: 1 }), /Unknown control key/);
  assert.throws(() => buildVisionPreviewTransform(controls, { brightness: true }), /brightness expects number/);
  assert.throws(() => buildVisionPreviewTransform(controls, { brightness: 999 }), /outside/);
  assert.throws(() => buildVisionPreviewTransform(controls, { contrast: 40.5 }), /not on step/);
  assert.throws(() => buildVisionPreviewTransform(controls, {}), /at least one candidate/);
});

function makeFakeCamera() {
  const profile: VisionDeviceProfile = { id: 'fixture-uvc-preview', label: 'Deterministic UVC preview fixture', board: 'Fixture X5', sensorVendor: 'Fixture', sensorModel: 'Fixture UVC', sdkVersion: 'fixture-uvc-v1', cameraInterface: 'USB UVC', cameraMode: '24x24-RGB', operations: ['probe', 'controls_get', 'controls_set', 'capture_frame', 'restore_tuning'] };
  const initial = { brightness: -6, contrast: 6, saturation: 69, whiteBalanceTemperature: 4600, autoExposure: true, autoWhiteBalance: true } as Record<string, number | boolean>;
  const state = { ...initial };
  const calls: string[] = [];
  const controls = (): VisionCameraControls => validateVisionCameraControls({
    brightness: { value: state.brightness, min: -64, max: 64, step: 1, writable: true, active: true },
    contrast: { value: state.contrast, min: 0, max: 95, step: 1, writable: true, active: true },
    saturation: { value: state.saturation, min: 0, max: 100, step: 1, writable: true, active: true },
    whiteBalanceTemperature: { value: state.whiteBalanceTemperature, min: 2800, max: 6500, step: 1, writable: true, active: state.autoWhiteBalance === false },
    autoWhiteBalance: { value: state.autoWhiteBalance, writable: true },
    autoExposure: { value: state.autoExposure, writable: true },
  });
  const config = () => ({ kind: 'uvc-controls-v1', controls: { brightness: state.brightness, contrast: state.contrast, saturation: state.saturation, whiteBalanceTemperature: state.whiteBalanceTemperature, autoExposure: state.autoExposure, autoWhiteBalance: state.autoWhiteBalance } });
  const render = () => {
    const mean = Math.min(0.92, Math.max(0.05, 0.30 + ((state.brightness as number) + 6) * 0.0022));
    const std = Math.min(0.42, Math.max(0.02, 0.10 + ((state.contrast as number) - 6) * 0.003));
    const lo = Math.max(0, mean - std); const hi = Math.min(1, mean + std);
    return rgbPng(24, 24, (x, y) => {
      const luma = (x + y) % 2 === 0 ? lo : hi;
      const value = Math.round(255 * luma);
      return [value, value, value];
    });
  };
  const adapter: VisionDeviceAdapter = {
    profile,
    execute: async (operation, _context, inputs) => {
      calls.push(operation);
      if (operation === 'probe') {
        return { facts: { fixture: true, bayerRaw: false }, baseline: { config: config(), rules: [
          { path: '/controls/brightness', label: 'brightness', min: -64, max: 64, step: 1 },
          { path: '/controls/contrast', label: 'contrast', min: 0, max: 95, step: 1 },
          { path: '/controls/saturation', label: 'saturation', min: 0, max: 100, step: 1 },
          { path: '/controls/whiteBalanceTemperature', label: 'temperature', min: 2800, max: 6500, step: 1 },
        ] } };
      }
      if (operation === 'controls_get') return { controls: controls() };
      if (operation === 'controls_set') {
        Object.assign(state, inputs.values as Record<string, number | boolean>);
        return { controls: controls(), evidence: { readback: 'actual-v4l2-get' } };
      }
      if (operation === 'restore_tuning') {
        const tuning = inputs.tuning as { controls: Record<string, number | boolean> };
        Object.assign(state, tuning.controls);
        const actualHash = digest(JSON.stringify(config()));
        return { appliedHash: actualHash, readbackHash: actualHash };
      }
      if (operation === 'capture_frame') {
        const bytes = render();
        return { filename: 'camera.png', mimeType: 'image/png', contentBase64: bytes.toString('base64'), sha256: digest(bytes), width: 24, height: 24, capturedAt: new Date().toISOString(), controls: controls(), tuningHash: digest(JSON.stringify(config())), scene: inputs.scene };
      }
      throw new Error('operation_unavailable');
    },
  };
  return { adapter, calls, state };
}

async function harness(adapter: VisionDeviceAdapter) {
  const dir = await mkdtemp(join(tmpdir(), 'vision-preview-'));
  const previous = process.env.RDK_FLYWHEEL_ADMIN_USER_IDS;
  process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = 'preview-alice,preview-bob';
  configureObservabilityAccess({ getSessionSsoUser: req => req.header('x-fixture-owner') ? { id: req.header('x-fixture-owner')! } : null, isMultiUserWebDeployment: () => true, allowsAnonymousLocalOperator: () => false, resolveChatPrincipalAccountId: () => '' });
  const app = express(); app.use(express.json()); const router = express.Router();
  const service = new VisionWorkshopService({ dataDir: dir });
  registerVisionWorkshopRoutes(router, { getService: () => service, getDevices: () => new VisionDeviceRegistry([adapter]), modelEnabled: () => false });
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const cleanup = async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dir, { recursive: true, force: true }); resetObservabilityAccessAdapter(); if (previous === undefined) delete process.env.RDK_FLYWHEEL_ADMIN_USER_IDS; else process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = previous; };
  const call = async (path: string, body?: object, status = 200) => {
    const response = await fetch(origin + API + path, { ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), headers: { 'x-fixture-owner': 'preview-alice', 'x-rdk-ops-action': 'observability', 'content-type': 'application/json' } });
    const data = await response.json() as any;
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  const experiment = (await call('/experiments', { title: '离线预览与盲评', goal: '画面偏暗，提升亮度', board: adapter.profile.board, sensorVendor: adapter.profile.sensorVendor, sensorModel: adapter.profile.sensorModel, sdkVersion: adapter.profile.sdkVersion, cameraInterface: adapter.profile.cameraInterface, cameraMode: adapter.profile.cameraMode, targetId: adapter.profile.id }, 201)).experiment;
  return { call, cleanup, origin, experiment, dir, service };
}

test('offline preview and blind review routes work on archived frames without device calls and stay owner scoped', async t => {
  const fake = makeFakeCamera();
  const env = await harness(fake.adapter);
  t.after(env.cleanup);
  const base = '/experiments/' + env.experiment.id;

  const run = (await env.call(base + '/auto-tune/run', { goal: '画面偏暗，提升亮度与对比', maxRounds: 1 })).tune;
  const callsBefore = fake.calls.length;

  const plan = (await env.call(base + '/auto-tune/plan', {})).plan;
  assert.ok(plan.statistics.percentiles && plan.statistics.percentiles.p50 <= plan.statistics.percentiles.p95);
  assert.ok(typeof plan.statistics.meanSaturation === 'number' && plan.statistics.blockGrid.blocks.length === 9);

  const preview = await env.call(base + '/auto-tune/preview', { goal: '画面偏暗，提升亮度与对比', frameId: run.original.frameId });
  assert.equal(preview.simulated, true);
  assert.equal(preview.offline, true);
  assert.equal(preview.writesDevice, false);
  assert.equal(preview.model, VISION_AUTO_TUNE_PREVIEW_MODEL);
  assert.equal(preview.frame.id, run.original.frameId);
  assert.ok(preview.preview.contentBase64.length > 100);
  const previewBytes = Buffer.from(preview.preview.contentBase64, 'base64');
  assert.equal(previewBytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(digest(previewBytes), preview.preview.sha256);
  assert.equal(preview.preview.width, preview.preview.sourceWidth);
  assert.ok(preview.prediction.baseline.score > 0 && preview.prediction.candidate.score > preview.prediction.baseline.score);
  assert.equal(typeof preview.prediction.evaluation.improved, 'boolean');
  assert.ok(Array.isArray(preview.transform.applied) && preview.transform.applied.length > 0);
  assert.ok(preview.limitations.some((line: string) => line.includes('近似')));

  const explicit = await env.call(base + '/auto-tune/preview', { frameId: run.original.frameId, values: { brightness: 30 } });
  assert.equal(explicit.targetValues.brightness, 30);
  assert.equal(explicit.transform.applied[0].key, 'brightness');
  assert.ok(explicit.prediction.candidate.statistics.meanLuma > explicit.prediction.baseline.statistics.meanLuma);

  const invalid = await env.call(base + '/auto-tune/preview', { frameId: run.original.frameId, values: { nosuch: 1 } }, 400);
  assert.equal(invalid.error, 'vision_auto_tune_input_invalid');

  const review = await env.call(base + '/auto-tune/review', { beforeFrameId: run.original.frameId, afterFrameId: run.final.frameId });
  assert.equal(review.blind, true);
  assert.equal(review.offline, true);
  assert.equal(review.writesDevice, false);
  assert.match(review.reviewId, /^[0-9a-f-]{36}$/);
  assert.equal(review.page.mimeType, 'text/html');
  assert.equal(digest(review.page.content), review.page.sha256);
  assert.match(review.page.content, /画质 A\/B 盲评/);
  assert.match(review.page.content, /画面 A/);
  assert.match(review.page.content, /画面 B/);
  assert.ok(!review.page.content.includes(run.original.frameId) && !review.page.content.includes(run.final.frameId), 'page must not leak frame ids');
  assert.ok(!review.page.content.includes('调前') && !review.page.content.includes('调后') && !/data-[a-z]+="before"/.test(review.page.content), 'page must not reveal before/after labels');
  assert.deepEqual(Object.values(review.reveal).slice(0, 2).sort(), ['after', 'before']);
  assert.equal(review.reveal.beforeFrameId, run.original.frameId);
  assert.equal(review.reveal.afterFrameId, run.final.frameId);
  const imgA = Buffer.from((review.page.content.match(/id="imgA" src="data:image\/png;base64,([^"]+)"/) ?? [])[1] ?? '', 'base64');
  assert.equal(digest(imgA), review.images.A.sha256);
  const imgB = Buffer.from((review.page.content.match(/id="imgB" src="data:image\/png;base64,([^"]+)"/) ?? [])[1] ?? '', 'base64');
  assert.equal(digest(imgB), review.images.B.sha256);
  assert.ok(imgA.length < 500_000 && imgB.length < 500_000);
  assert.ok(review.page.content.length < 1_500_000);

  const afterSide = review.reveal.A === 'after' ? 'A' : 'B';
  const beforeSide = afterSide === 'A' ? 'B' : 'A';
  const votes = [
    { preference: afterSide, confidence: 5, reviewId: review.reviewId },
    { preference: afterSide, confidence: 5, reviewId: review.reviewId },
    { preference: afterSide, confidence: 4, reviewId: review.reviewId },
    { preference: beforeSide, confidence: 4, reviewId: review.reviewId },
    { preference: 'tie', confidence: 2, reviewId: review.reviewId },
  ];
  const summary = (await env.call(base + '/auto-tune/review/summary', { reveal: { A: review.reveal.A, B: review.reveal.B }, votes })).summary;
  assert.equal(summary.schema, 'rdk.vision-review.summary.v1');
  assert.equal(summary.source, 'deterministic');
  assert.equal(summary.offline, true);
  assert.equal(summary.writesDevice, false);
  assert.equal(summary.totalVotes, 5);
  assert.equal(summary.afterWins, 3);
  assert.equal(summary.beforeWins, 1);
  assert.equal(summary.ties, 1);
  assert.equal(summary.afterWinRate, 0.6);
  assert.equal(summary.decisiveWinRate, 0.75);
  assert.equal(summary.confidenceWeightedWinRate, 0.7778);
  assert.equal(summary.majority, 'after');
  assert.equal(summary.unanimous, false);
  assert.equal(summary.highConfidence.total, 4);
  assert.ok(summary.wilson95DecisiveWinRate && summary.wilson95DecisiveWinRate[0] < 0.75 && summary.wilson95DecisiveWinRate[1] >= 0.75);
  const invalidSummary = await env.call(base + '/auto-tune/review/summary', { reveal: { A: 'before', B: 'before' }, votes: [{ preference: 'A' }] }, 400);
  assert.ok(invalidSummary.error);

  // Blind-review sessions and votes are persisted server side and survive a service restart.
  assert.equal(review.stored, true);
  const firstVote = await env.call(base + '/auto-tune/review/votes', { reviewId: review.reviewId, preference: afterSide, confidence: 5, reviewerId: 'alice' }, 201);
  assert.equal(firstVote.stored, true);
  assert.equal(firstVote.updated, false);
  assert.equal(firstVote.totalVotes, 1);
  assert.equal(firstVote.summary.totalVotes, 1);
  assert.equal(firstVote.summary.reviewerCount, 1);
  assert.match(firstVote.vote.voteId, /^[0-9a-f-]{36}$/);
  assert.equal(firstVote.vote.reviewerId, 'alice');
  assert.equal(firstVote.vote.confidence, 5);
  await env.call(base + '/auto-tune/review/votes', { reviewId: review.reviewId, preference: beforeSide, confidence: 4, reviewerId: 'bob' }, 201);
  const replaced = await env.call(base + '/auto-tune/review/votes', { reviewId: review.reviewId, preference: afterSide, confidence: 4, reviewerId: 'alice' }, 201);
  assert.equal(replaced.updated, true);
  assert.equal(replaced.totalVotes, 2, 'a named reviewer replaces their earlier vote instead of appending');
  assert.equal(replaced.vote.confidence, 4);
  const anonymous = await env.call(base + '/auto-tune/review/votes', { reviewId: review.reviewId, preference: 'tie', notes: ' 光线复杂 ' }, 201);
  assert.equal(anonymous.vote.reviewerId, null);
  assert.equal(anonymous.vote.notes, '光线复杂');
  assert.equal(anonymous.summary.totalVotes, 3);
  assert.equal(anonymous.summary.afterWins, 1);
  assert.equal(anonymous.summary.beforeWins, 1);
  assert.equal(anonymous.summary.ties, 1);
  assert.equal(anonymous.summary.reviewerCount, 2);
  assert.equal(anonymous.summary.anonymousVotes, 1);

  const storedSummary = await env.call(base + '/auto-tune/review/summary', { reviewId: review.reviewId });
  assert.equal(storedSummary.reviewId, review.reviewId);
  assert.equal(storedSummary.storedVotes, 3);
  assert.equal(storedSummary.summary.totalVotes, 3);
  assert.equal(storedSummary.summary.afterWinRate, 0.3333);
  const mergedSummary = await env.call(base + '/auto-tune/review/summary', {
    reviewId: review.reviewId,
    reveal: { A: review.reveal.A, B: review.reveal.B },
    votes: [
      { preference: afterSide, confidence: 5, reviewerId: 'carol', voteId: 'export-1' },
      { preference: afterSide, confidence: 5, reviewerId: 'carol', voteId: 'export-1' },
      { preference: afterSide, confidence: 3, reviewerId: 'alice' },
    ],
  });
  assert.equal(mergedSummary.storedVotes, 3);
  assert.equal(mergedSummary.summary.totalVotes, 4);
  assert.equal(mergedSummary.summary.duplicateVotesIgnored, 2, 'duplicate voteId and an exported duplicate of a stored reviewer vote are ignored');
  assert.equal(mergedSummary.summary.reviewerCount, 3);
  const mismatch = await env.call(base + '/auto-tune/review/summary', { reviewId: review.reviewId, reveal: { A: review.reveal.B, B: review.reveal.A } }, 409);
  assert.equal(mismatch.error, 'vision_review_reveal_mismatch');
  const missingReview = await env.call(base + '/auto-tune/review/votes', { reviewId: '00000000-0000-4000-8000-000000000000', preference: 'A' }, 404);
  assert.equal(missingReview.error, 'not_found');
  const invalidVote = await env.call(base + '/auto-tune/review/votes', { reviewId: review.reviewId, preference: 'A', confidence: 9 }, 400);
  assert.ok(invalidVote.error);
  const restarted = new VisionWorkshopService({ dataDir: env.dir });
  const persisted = await restarted.getBlindReview('sso:preview-alice', env.experiment.id, review.reviewId);
  assert.equal(persisted.votes.length, 3);
  assert.deepEqual(persisted.reveal, review.reveal);
  assert.equal((await restarted.listExperiments('sso:preview-alice'))[0]?.id, env.experiment.id, 'reviews survive manifest reload without disturbing experiments');

  assert.equal(fake.calls.length, callsBefore, 'offline preview/review/summary must not call the device adapter');

  for (const path of ['/auto-tune/preview', '/auto-tune/review', '/auto-tune/review/votes', '/auto-tune/review/summary']) {
    const body = path.endsWith('/votes') ? { reviewId: review.reviewId, preference: 'A' } : path.endsWith('/summary') ? { reviewId: review.reviewId } : path.endsWith('/review') ? { beforeFrameId: run.original.frameId } : {};
    const crossOwner = await fetch(env.origin + API + base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fixture-owner': 'preview-bob', 'x-rdk-ops-action': 'observability' }, body: JSON.stringify(body) });
    const crossBody = await crossOwner.text();
    assert.equal(crossOwner.status, 404, path + ' ' + crossBody);
  }
});
