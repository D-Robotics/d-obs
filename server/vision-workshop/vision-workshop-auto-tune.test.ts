import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { configureObservabilityAccess, resetObservabilityAccessAdapter } from '../monitoring/observability-access-adapter.js';
import { VisionWorkshopService } from './vision-workshop-service.js';
import { VisionDeviceRegistry, validateVisionCameraControls, type VisionDeviceAdapter } from './vision-workshop-device.js';
import type { VisionCameraControls, VisionDeviceProfile, VisionOutputStatistics } from './vision-workshop-domain-types.js';
import { registerVisionWorkshopRoutes, VISION_WORKSHOP_API as API } from './vision-workshop-routes.js';
import { visionCrc32 } from './vision-workshop-export.js';
import { evaluateVisionAutoTuneStep, planVisionAutoTune, scoreVisionAutoTune, visionAutoTuneTargets, VISION_AUTO_TUNE_PLAN_SCHEMA } from './vision-workshop-auto-tune.js';

const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

function statistics(overrides: Partial<VisionOutputStatistics> = {}): VisionOutputStatistics {
  return {
    pixelCount: 256, sampledPixels: 256, meanLuma: 0.47, stdLuma: 0.23, nearBlackRatio: 0, nearWhiteRatio: 0.02,
    edgeGradientMean: 0.007, flatPatchNoiseProxy: 0.004, channelMeans: { r: 0.5, g: 0.5, b: 0.5 },
    lumaHistogram: [], channelHistograms: { r: [], g: [], b: [] }, roi: { x: 0, y: 0, width: 16, height: 16 }, method: 'png-output-statistics', limitations: [], ...overrides,
  };
}

const fixtureControls = (overrides: Partial<Record<string, number | boolean>> = {}): VisionCameraControls => ({
  brightness: { value: typeof overrides.brightness === 'number' ? overrides.brightness : -6, min: -64, max: 64, step: 1, writable: true, active: true },
  contrast: { value: typeof overrides.contrast === 'number' ? overrides.contrast : 6, min: 0, max: 95, step: 1, writable: true, active: true },
  saturation: { value: typeof overrides.saturation === 'number' ? overrides.saturation : 69, min: 0, max: 100, step: 1, writable: true, active: true },
  whiteBalanceTemperature: { value: typeof overrides.whiteBalanceTemperature === 'number' ? overrides.whiteBalanceTemperature : 4600, min: 2800, max: 6500, step: 1, writable: true, active: overrides.autoWhiteBalance === false },
  autoWhiteBalance: { value: typeof overrides.autoWhiteBalance === 'boolean' ? overrides.autoWhiteBalance : true, writable: true },
  autoExposure: { value: typeof overrides.autoExposure === 'boolean' ? overrides.autoExposure : true, writable: true },
});

function rgbPng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const chunk = (name: string, bytes: Buffer) => { const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length); const body = Buffer.concat([Buffer.from(name), bytes]); const crc = Buffer.alloc(4); crc.writeUInt32BE(visionCrc32(body)); return Buffer.concat([size, body, crc]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows: number[] = [];
  for (let y = 0; y < height; y++) { rows.push(0); for (let x = 0; x < width; x++) rows.push(...pixel(x, y)); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}

function makeFakeCamera(options: { degradeAfterWrite?: boolean; mildClipWhen?: (state: Record<string, number | boolean>) => boolean } = {}) {
  const profile: VisionDeviceProfile = { id: 'fixture-uvc-auto', label: 'Deterministic UVC fixture', board: 'Fixture X5', sensorVendor: 'Fixture', sensorModel: 'Fixture UVC', sdkVersion: 'fixture-uvc-v1', cameraInterface: 'USB UVC', cameraMode: '16x16-RGB', operations: ['probe', 'controls_get', 'controls_set', 'capture_frame', 'restore_tuning'] };
  const initial = { brightness: -6, contrast: 6, saturation: 69, whiteBalanceTemperature: 4600, autoExposure: true, autoWhiteBalance: true } as Record<string, number | boolean>;
  const state = { ...initial };
  const calls: string[] = [];
  const writes: Array<Record<string, number | boolean>> = [];
  let restoreCalls = 0;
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
    const differs = Object.keys(initial).some(key => state[key] !== initial[key]);
    const degrade = Boolean(options.degradeAfterWrite) && differs;
    if (degrade) {
      // Severe clipping: 50% near white and 50% near black, far worse than the original scene.
      return rgbPng(16, 16, (x, y) => (x + y) % 2 === 0 ? [255, 255, 255] : [0, 0, 0]);
    }
    const mean = Math.min(0.92, Math.max(0.05, 0.30 + ((state.brightness as number) + 6) * 0.0022));
    const std = Math.min(0.42, Math.max(0.02, 0.10 + ((state.contrast as number) - 6) * 0.003));
    let redScale = 1; let blueScale = 1;
    if (state.autoWhiteBalance === false) { const cast = ((5200 - (state.whiteBalanceTemperature as number)) / 1600) * 0.12; redScale = 1 + cast; blueScale = 1 - cast; }
    const lo = Math.max(0, mean - std); const hi = Math.min(1, mean + std);
    const mildClip = options.mildClipWhen?.(state) === true;
    return rgbPng(16, 16, (x, y) => {
      if (mildClip && y === 0) return [255, 255, 255]; // 16/256 = 6.25% near-white: enough to trip the 4% highlight gate without severe clipping.
      const luma = (x + y) % 2 === 0 ? lo : hi;
      return [Math.min(255, Math.max(0, Math.round(255 * luma * redScale))), Math.round(255 * luma), Math.min(255, Math.max(0, Math.round(255 * luma * blueScale)))];
    });
  };
  const adapter: VisionDeviceAdapter = {
    profile,
    execute: async (operation, _context, inputs) => {
      calls.push(operation);
      if (operation === 'probe') {
        return { facts: { fixture: true, bayerRaw: false, camera: 'fixture-uvc' }, baseline: { config: config(), rules: [
          { path: '/controls/brightness', label: 'brightness', min: -64, max: 64, step: 1 },
          { path: '/controls/contrast', label: 'contrast', min: 0, max: 95, step: 1 },
          { path: '/controls/saturation', label: 'saturation', min: 0, max: 100, step: 1 },
          { path: '/controls/whiteBalanceTemperature', label: 'temperature', min: 2800, max: 6500, step: 1 },
        ] } };
      }
      if (operation === 'controls_get') return { controls: controls() };
      if (operation === 'controls_set') {
        const values = inputs.values as Record<string, number | boolean>;
        writes.push({ ...values });
        if ('whiteBalanceTemperature' in values && state.autoWhiteBalance !== false && values.autoWhiteBalance !== false) throw new Error('manual_control_inactive');
        for (const [key, value] of Object.entries(values)) {
          const row = controls()[key];
          if (!row || row.writable === false) throw new Error('unsupported_control');
          if (typeof row.value !== typeof value) throw new Error('invalid_control_type');
          const numeric: any = row;
          if (typeof value === 'number' && (value < numeric.min || value > numeric.max || Math.abs((value - numeric.min) / (numeric.step ?? 1) - Math.round((value - numeric.min) / (numeric.step ?? 1))) > 1e-8)) throw new Error('control_out_of_range');
        }
        Object.assign(state, values);
        return { controls: controls(), evidence: { readback: 'actual-v4l2-get' } };
      }
      if (operation === 'restore_tuning') {
        const tuning = inputs.tuning as { kind: string; controls: Record<string, number | boolean> };
        if (digest(JSON.stringify(tuning)) !== inputs.tuningHash) throw new Error('tuning_hash_mismatch');
        Object.assign(state, tuning.controls); restoreCalls++;
        const actualHash = digest(JSON.stringify(config()));
        return { appliedHash: actualHash, readbackHash: actualHash, evidence: { readback: 'actual-v4l2-get' } };
      }
      if (operation === 'capture_frame') {
        const bytes = render();
        return { filename: 'camera.png', mimeType: 'image/png', contentBase64: bytes.toString('base64'), sha256: digest(bytes), width: 16, height: 16, capturedAt: new Date().toISOString(), controls: controls(), tuningHash: digest(JSON.stringify(config())), scene: inputs.scene };
      }
      throw new Error('operation_unavailable');
    },
  };
  return { adapter, calls, writes, state, restoreCalls: () => restoreCalls };
}

async function harness(adapter: VisionDeviceAdapter) {
  const dir = await mkdtemp(join(tmpdir(), 'vision-auto-tune-'));
  const previous = process.env.RDK_FLYWHEEL_ADMIN_USER_IDS;
  process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = 'auto-alice,auto-bob';
  configureObservabilityAccess({ getSessionSsoUser: req => req.header('x-fixture-owner') ? { id: req.header('x-fixture-owner')! } : null, isMultiUserWebDeployment: () => true, allowsAnonymousLocalOperator: () => false, resolveChatPrincipalAccountId: () => '' });
  const app = express(); app.use(express.json()); const router = express.Router();
  const service = new VisionWorkshopService({ dataDir: dir });
  const registry = new VisionDeviceRegistry([adapter]);
  registerVisionWorkshopRoutes(router, { getService: () => service, getDevices: () => registry, modelEnabled: () => false });
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const cleanup = async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dir, { recursive: true, force: true }); resetObservabilityAccessAdapter(); if (previous === undefined) delete process.env.RDK_FLYWHEEL_ADMIN_USER_IDS; else process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = previous; };
  const headers = { 'x-fixture-owner': 'auto-alice', 'x-rdk-ops-action': 'observability', 'content-type': 'application/json' };
  const call = async (path: string, body?: object, status = 200, actor = 'auto-alice') => {
    const response = await fetch(origin + API + path, { ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), headers: { ...headers, 'x-fixture-owner': actor } });
    const data = await response.json() as any;
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  const createExperiment = async () => (await call('/experiments', { title: '确定性自动调参', goal: '平衡亮度与对比度', board: adapter.profile.board, sensorVendor: adapter.profile.sensorVendor, sensorModel: adapter.profile.sensorModel, sdkVersion: adapter.profile.sdkVersion, cameraInterface: adapter.profile.cameraInterface, cameraMode: adapter.profile.cameraMode, targetId: adapter.profile.id }, 201)).experiment;
  return { call, cleanup, createExperiment, origin };
}

test('deterministic solver plans bounded multi-parameter values, respects locks, and gates regressions', () => {
  const darkWarm = statistics({ meanLuma: 0.30, stdLuma: 0.12, nearWhiteRatio: 0, channelMeans: { r: 0.50, g: 0.46, b: 0.40 } });
  const plan = planVisionAutoTune(darkWarm, fixtureControls(), { goal: '偏暗且偏暖，提升亮度、对比度并校正偏色' });
  assert.equal(plan.schema, VISION_AUTO_TUNE_PLAN_SCHEMA);
  assert.equal(plan.source, 'deterministic');
  assert.equal(plan.values.autoWhiteBalance, false);
  assert.equal(plan.values.whiteBalanceTemperature, 4900);
  assert.equal(plan.values.brightness, 14);
  assert.equal(plan.values.contrast, 20);
  assert.equal(plan.changes.length, 4);
  assert.deepEqual(plan.changes.map(change => change.key), ['autoWhiteBalance', 'whiteBalanceTemperature', 'brightness', 'contrast']);
  assert.deepEqual(planVisionAutoTune(darkWarm, fixtureControls(), { goal: '偏暗且偏暖，提升亮度、对比度并校正偏色' }), plan);
  for (const change of plan.changes) {
    const row: any = fixtureControls()[change.key]!;
    assert.equal(typeof change.to, typeof change.from);
    if (typeof change.to === 'number' && 'min' in row) {
      assert.ok(change.to >= row.min && change.to <= row.max);
      assert.ok(((change.to - row.min) / (('step' in row ? row.step : 1) ?? 1)) % 1 === 0);
      assert.notEqual(change.to, change.from);
    }
  }

  const locked = planVisionAutoTune(darkWarm, fixtureControls({ autoWhiteBalance: false }), { goal: '只校正白平衡，亮度不变' });
  assert.equal(locked.targets.lockBrightness, true);
  assert.ok(!('brightness' in locked.values));
  assert.ok('whiteBalanceTemperature' in locked.values);
  assert.ok(!('contrast' in locked.values));

  const balanced = statistics();
  const within = planVisionAutoTune(balanced, fixtureControls());
  assert.deepEqual(within.changes, []);
  assert.match(within.summary, /无需调整/);

  const saturated = planVisionAutoTune(balanced, fixtureControls(), { goal: '画面偏灰，提高饱和度' });
  assert.equal(saturated.values.saturation, 77);
  assert.equal(saturated.changes.length, 1);

  const avoidOverexposure = planVisionAutoTune(statistics({ meanLuma: 0.34, stdLuma: 0.12, nearWhiteRatio: 0 }), fixtureControls(), { goal: '画面偏暗偏灰，提升亮度与对比度，保持自然不过曝' });
  assert.equal(avoidOverexposure.targets.meanLuma, 0.53);
  assert.ok((avoidOverexposure.values.brightness as number) > -6);

  const good = statistics();
  const bad = statistics({ meanLuma: 0.18, stdLuma: 0.08, nearWhiteRatio: 0.30, channelMeans: { r: 0.55, g: 0.45, b: 0.40 } });
  assert.ok(scoreVisionAutoTune(good, visionAutoTuneTargets()).total > scoreVisionAutoTune(bad, visionAutoTuneTargets()).total);

  const better = evaluateVisionAutoTuneStep(statistics({ meanLuma: 0.30, stdLuma: 0.12, nearWhiteRatio: 0 }), statistics({ meanLuma: 0.42, stdLuma: 0.19, nearWhiteRatio: 0.02 }), visionAutoTuneTargets());
  assert.equal(better.improved, true);
  assert.ok(better.deltaScore > 1.5);
  assert.deepEqual(better.regressions, []);

  const clipped = evaluateVisionAutoTuneStep(statistics(), statistics({ nearWhiteRatio: 0.35 }), visionAutoTuneTargets());
  assert.equal(clipped.improved, false);
  assert.ok(clipped.regressions.includes('highlights'));

  const exposureRegression = evaluateVisionAutoTuneStep(statistics({ meanLuma: 0.45 }), statistics({ meanLuma: 0.72 }), visionAutoTuneTargets());
  assert.equal(exposureRegression.improved, false);
  assert.ok(exposureRegression.regressions.includes('exposure'));

  const brightnessLocked = evaluateVisionAutoTuneStep(statistics({ meanLuma: 0.45, channelMeans: { r: 0.52, g: 0.5, b: 0.48 } }), statistics({ meanLuma: 0.54, channelMeans: { r: 0.5, g: 0.5, b: 0.5 } }), visionAutoTuneTargets('校正白平衡，亮度不变'));
  assert.equal(brightnessLocked.improved, false);
  assert.ok(brightnessLocked.regressions.includes('exposure'));

  // Neutral-pixel white balance ignores strongly colored scene areas, while percentile tone penalizes clipped highlights.
  const neutralScene = statistics({ channelMeans: { r: 0.55, g: 0.5, b: 0.42 }, neutralChannelMeans: { r: 0.51, g: 0.5, b: 0.49 }, neutralPixelRatio: 0.2 });
  const biasedNeutral = statistics({ channelMeans: { r: 0.5, g: 0.5, b: 0.5 }, neutralChannelMeans: { r: 0.55, g: 0.5, b: 0.45 }, neutralPixelRatio: 0.2 });
  assert.ok(scoreVisionAutoTune(neutralScene, visionAutoTuneTargets()).components.whiteBalance > scoreVisionAutoTune(biasedNeutral, visionAutoTuneTargets()).components.whiteBalance + 0.2);
  const balancedTone = statistics({ percentiles: { p01: 0.04, p05: 0.12, p50: 0.47, p95: 0.85, p99: 0.92 } });
  const clippedTone = statistics({ percentiles: { p01: 0.02, p05: 0.04, p50: 0.47, p95: 0.997, p99: 1 } });
  assert.ok(scoreVisionAutoTune(balancedTone, visionAutoTuneTargets()).components.tone > scoreVisionAutoTune(clippedTone, visionAutoTuneTargets()).components.tone + 0.3);
  assert.ok(scoreVisionAutoTune(balancedTone, visionAutoTuneTargets()).total > scoreVisionAutoTune(clippedTone, visionAutoTuneTargets()).total);

  // Brightening shrinks its step when highlight headroom is tight instead of jumping back into clipping.
  const tightHighlights = statistics({ meanLuma: 0.405, stdLuma: 0.277, nearWhiteRatio: 0.056, percentiles: { p01: 0.09, p05: 0.13, p50: 0.30, p95: 0.996, p99: 1 } });
  const guarded = planVisionAutoTune(tightHighlights, fixtureControls({ brightness: -20 }), { goal: '画面偏暗，提升亮度' });
  assert.equal(guarded.values.brightness, -15);

  // A shadow-detail goal lifts gamma from the p05 percentile even when mean luma is already on target.
  const gammaControls: VisionCameraControls = validateVisionCameraControls({ gamma: { value: 100, min: 64, max: 300, step: 1, writable: true, active: true } });
  const shadowGoal = planVisionAutoTune(statistics({ meanLuma: 0.47, stdLuma: 0.23, percentiles: { p01: 0.01, p05: 0.03, p50: 0.45, p95: 0.70, p99: 0.80 } }), gammaControls, { goal: '暗部细节不足，提亮暗部细节，保持自然' });
  assert.ok((shadowGoal.values.gamma as number) > 100);

  const reliefBefore = statistics({ meanLuma: 0.539, stdLuma: 0.278, nearWhiteRatio: 0.145, percentiles: { p01: 0.20, p05: 0.24, p50: 0.42, p95: 0.996, p99: 0.999 } });
  const reliefAfter = statistics({ meanLuma: 0.480, stdLuma: 0.263, nearWhiteRatio: 0.023, percentiles: { p01: 0.197, p05: 0.227, p50: 0.353, p95: 0.9826, p99: 0.9986 } });
  const relief = evaluateVisionAutoTuneStep(reliefBefore, reliefAfter, visionAutoTuneTargets('画面偏暗偏灰，提升亮度与对比度，保持自然不过曝'));
  assert.equal(relief.improved, true, JSON.stringify(relief));
  assert.equal(relief.regressions.includes('exposure'), false);
  assert.ok(relief.deltaScore > 1.5);

  const harshStep = evaluateVisionAutoTuneStep(
    statistics({ percentiles: { p01: 0.04, p05: 0.10, p50: 0.47, p95: 0.94, p99: 0.98 } }),
    statistics({ meanLuma: 0.49, percentiles: { p01: 0.03, p05: 0.10, p50: 0.48, p95: 0.995, p99: 1 } }),
    visionAutoTuneTargets(),
  );
  assert.ok(harshStep.regressions.includes('highlights'));
});

test('online deterministic run applies multiple controls once per round, archives frames, keeps the better state, and supports offline plan/evaluate', async t => {
  const fake = makeFakeCamera();
  const env = await harness(fake.adapter);
  t.after(env.cleanup);
  const experiment = await env.createExperiment();
  const base = '/experiments/' + experiment.id;

  const run = (await env.call(base + '/auto-tune/run', { goal: '画面偏暗、对比度偏低，提升亮度与对比度', maxRounds: 2 })).tune;
  assert.equal(run.schema, 'rdk.vision-auto-tune.v1');
  assert.equal(run.status, 'completed');
  assert.equal(run.rounds.length, 2);
  assert.ok(run.rounds.every((round: any) => round.accepted && !round.rolledBack));
  assert.ok(run.final.scoreGain > 1.5);
  assert.equal(run.final.kept, 'improved');
  assert.equal(run.final.controls.brightness.value, 34);
  assert.equal(run.final.controls.contrast.value, 34);
  assert.equal(run.hardwareVerification, 'verified');
  assert.equal(run.qualityVerification, 'unverified');
  assert.equal(fake.restoreCalls(), 0);
  assert.equal(fake.writes.length, 2);
  assert.ok(Object.keys(fake.writes[0]!).includes('brightness') && Object.keys(fake.writes[0]!).includes('contrast'));
  assert.equal(Object.keys(fake.writes[0]!).length, 2);

  const experimentAfter = (await env.call(base, undefined)).experiment;
  assert.equal(experimentAfter.cameraFrames.length, 3);
  assert.equal(experimentAfter.deviceRuns.filter((item: any) => item.operation === 'controls_set' && item.status === 'completed').length, 2);
  assert.ok(experimentAfter.cameraFrames.every((frame: any) => frame.source === 'runner' && frame.mimeType === 'image/png' && /^[a-f0-9]{64}$/.test(frame.tuningHash)));

  const controls = (await env.call(base + '/device/controls_get', {})).result.controls;
  assert.equal(controls.brightness.value, run.final.controls.brightness.value);
  assert.equal(controls.contrast.value, run.final.controls.contrast.value);

  const callsBeforeOffline = fake.calls.length;
  const offlinePlan = (await env.call(base + '/auto-tune/plan', {})).plan;
  assert.equal(offlinePlan.offline, true);
  assert.equal(offlinePlan.writesDevice, false);
  assert.equal(offlinePlan.schema, 'rdk.vision-auto-tune.v1');
  assert.equal(offlinePlan.plan.schema, VISION_AUTO_TUNE_PLAN_SCHEMA);
  assert.equal(offlinePlan.frame.id, run.final.frameId);
  assert.ok(offlinePlan.statistics.meanLuma > 0.3);
  assert.ok(offlinePlan.score.total > run.original.score);

  const offlineEval = (await env.call(base + '/auto-tune/evaluate', { beforeFrameId: run.original.frameId, afterFrameId: run.final.frameId, goal: '画面偏暗、对比度偏低，提升亮度与对比度' })).evaluation;
  assert.equal(offlineEval.offline, true);
  assert.equal(offlineEval.evaluation.improved, true);
  assert.ok(offlineEval.evaluation.deltaScore > 1.5);
  assert.equal(offlineEval.before.frame.id, run.original.frameId);
  assert.equal(offlineEval.after.frame.id, run.final.frameId);
  assert.equal(fake.calls.length, callsBeforeOffline, 'offline plan/evaluate must not call the device adapter');

  const crossOwner = await fetch(env.origin + API + base + '/auto-tune/plan', { method: 'POST', headers: { 'content-type': 'application/json', 'x-fixture-owner': 'auto-bob', 'x-rdk-ops-action': 'observability' }, body: JSON.stringify({}) });
  assert.equal(crossOwner.status, 404);
});

test('online run rolls back a worse write immediately and verifies the restored frame', async t => {
  const fake = makeFakeCamera({ degradeAfterWrite: true });
  const env = await harness(fake.adapter);
  t.after(env.cleanup);
  const experiment = await env.createExperiment();
  const base = '/experiments/' + experiment.id;
  const run = (await env.call(base + '/auto-tune/run', { goal: '画面偏暗，提升亮度与对比度', maxRounds: 2 })).tune;
  assert.equal(run.status, 'completed');
  assert.equal(run.rounds.length, 1);
  assert.equal(run.rounds[0].accepted, false);
  assert.equal(run.rounds[0].rolledBack, true);
  assert.ok(run.rounds[0].evaluation.regressions.includes('highlights'));
  assert.equal(run.stopReason, 'rollback_on_regression');
  assert.equal(run.final.kept, 'original');
  assert.equal(run.final.controls.brightness.value, -6);
  assert.equal(run.final.controls.contrast.value, 6);
  assert.equal(run.final.tuningHash, run.original.tuningHash);
  assert.equal(run.final.frameId, run.rounds[0].restored.frameId);
  assert.equal(run.rounds[0].restored.tuningHash, run.original.tuningHash);
  assert.ok(run.rounds[0].after.statistics.nearWhiteRatio > 0.4);
  assert.ok(run.rounds[0].restored.statistics.nearWhiteRatio < 0.05);
  assert.equal(fake.state.brightness, -6);
  assert.equal(fake.state.contrast, 6);
  assert.ok(fake.restoreCalls() >= 1);
  assert.equal(run.final.statistics.nearWhiteRatio < 0.1, true);
  const stored = (await env.call(base, undefined)).experiment;
  assert.equal(stored.cameraFrames.length, 3);
  assert.ok(stored.deviceRuns.some((item: any) => item.operation === 'restore_tuning' && item.status === 'completed'));
});

test('online run backtracks a mildly rejected step at half scale and keeps the improved intermediate', async t => {
  const fake = makeFakeCamera({ mildClipWhen: state => (state.brightness as number) > 10 });
  const env = await harness(fake.adapter);
  t.after(env.cleanup);
  const experiment = await env.createExperiment();
  const base = '/experiments/' + experiment.id;
  const run = (await env.call(base + '/auto-tune/run', { goal: '画面偏暗，提升亮度', maxRounds: 1 })).tune;
  assert.equal(run.status, 'completed');
  assert.equal(run.rounds.length, 1);
  const round = run.rounds[0];
  assert.equal(round.accepted, true);
  assert.equal(round.rolledBack, false);
  assert.equal(round.attempts.length, 2);
  assert.equal(round.attempts[0].scale, 1);
  assert.ok(round.attempts[0].evaluation.regressions.includes('highlights'));
  assert.equal(round.attempts[1].scale, 0.5);
  assert.equal(round.plan.values.brightness, 4);
  assert.equal(round.applied.brightness, 4);
  assert.equal(round.applied.contrast, 13);
  assert.equal(run.final.controls.brightness.value, 4);
  assert.equal(run.final.controls.contrast.value, 13);
  assert.ok(run.final.scoreGain > 1.5);
  assert.equal(fake.writes.length, 2);
  assert.equal(fake.restoreCalls(), 1);
  assert.equal(fake.state.brightness, 4);
});

test('online run exhausts bounded retries then rolls back to the verified original state', async t => {
  const fake = makeFakeCamera({ mildClipWhen: state => (state.brightness as number) > -6 });
  const env = await harness(fake.adapter);
  t.after(env.cleanup);
  const experiment = await env.createExperiment();
  const base = '/experiments/' + experiment.id;
  const run = (await env.call(base + '/auto-tune/run', { goal: '画面偏暗，提升亮度', maxRounds: 1 })).tune;
  assert.equal(run.rounds.length, 1);
  const round = run.rounds[0];
  assert.equal(round.accepted, false);
  assert.equal(round.rolledBack, true);
  assert.equal(round.attempts.length, 3);
  assert.deepEqual(round.attempts.map((entry: any) => entry.scale), [1, 0.5, 0.25]);
  assert.equal(run.stopReason, 'rollback_on_regression');
  assert.equal(run.final.kept, 'original');
  assert.equal(run.final.tuningHash, run.original.tuningHash);
  assert.equal(fake.state.brightness, -6);
  assert.equal(fake.state.contrast, 6);
  assert.equal(fake.restoreCalls(), 3);
  assert.equal(round.restored.tuningHash, run.original.tuningHash);
  assert.ok(round.restored.statistics.nearWhiteRatio < 0.05);
});

test('auto tune requires supported adapter operations', async t => {
  const fake = makeFakeCamera();
  const profile: VisionDeviceProfile = { ...fake.adapter.profile, operations: ['probe', 'controls_get', 'capture_frame'] };
  const env = await harness({ profile, execute: fake.adapter.execute });
  t.after(env.cleanup);
  const experiment = await env.createExperiment();
  const result = await env.call('/experiments/' + experiment.id + '/auto-tune/run', { maxRounds: 1 }, 503);
  assert.equal(result.error, 'vision_auto_tune_atomic_unavailable');
  const experimentEmpty = (await env.call('/experiments', { title: '无帧离线规划', goal: '平衡亮度' }, 201)).experiment;
  const offlineError = await env.call('/experiments/' + experimentEmpty.id + '/auto-tune/plan', {}, 409);
  assert.equal(offlineError.error, 'vision_auto_tune_frame_required');
});
