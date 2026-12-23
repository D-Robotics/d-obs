import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureObservabilityAccess, resetObservabilityAccessAdapter } from '../monitoring/observability-access-adapter.js';
import { VisionWorkshopService } from './vision-workshop-service.js';
import { VisionDeviceRegistry, validateVisionCameraControls, type VisionDeviceAdapter } from './vision-workshop-device.js';
import type { VisionCameraControls, VisionDeviceProfile, VisionOutputStatistics } from './vision-workshop-domain-types.js';
import { registerVisionWorkshopRoutes, VISION_WORKSHOP_API as API } from './vision-workshop-routes.js';
import {
  buildVisionCameraCapability,
  visionControlSemantic,
  VISION_CAMERA_CAPABILITY_SCHEMA,
} from './vision-workshop-camera-capability.js';
import { planVisionAutoTune } from './vision-workshop-auto-tune.js';

function statistics(overrides: Partial<VisionOutputStatistics> = {}): VisionOutputStatistics {
  return {
    pixelCount: 256, sampledPixels: 256, meanLuma: 0.47, stdLuma: 0.23, nearBlackRatio: 0, nearWhiteRatio: 0.02,
    edgeGradientMean: 0.007, flatPatchNoiseProxy: 0.004, channelMeans: { r: 0.5, g: 0.5, b: 0.5 },
    lumaHistogram: [], channelHistograms: { r: [], g: [], b: [] }, roi: { x: 0, y: 0, width: 16, height: 16 }, method: 'png-output-statistics', limitations: [], ...overrides,
  };
}

const uvcProfile: VisionDeviceProfile = {
  id: 'fixture-uvc', label: 'UVC fixture', board: 'RDK X5', sensorVendor: 'Generic', sensorModel: 'USB Cam', sdkVersion: 'v1',
  cameraInterface: 'USB UVC', cameraMode: '1280x720-MJPG', operations: ['probe', 'controls_get', 'controls_set', 'capture_frame', 'restore_tuning', 'apply_tuning'],
};

test('semantic normalization maps common driver aliases and keeps unknown controls custom', () => {
  assert.equal(visionControlSemantic('brightness'), 'brightness');
  assert.equal(visionControlSemantic('exposure_time_absolute'), 'exposureUs');
  assert.equal(visionControlSemantic('exposureUs'), 'exposureUs');
  assert.equal(visionControlSemantic('white_balance_temperature'), 'whiteBalanceTemperature');
  assert.equal(visionControlSemantic('white_balance_automatic'), 'autoWhiteBalance');
  assert.equal(visionControlSemantic('red_balance'), 'redGain');
  assert.equal(visionControlSemantic('blue_balance'), 'blueGain');
  assert.equal(visionControlSemantic('backlight_compensation'), 'backlightCompensation');
  assert.equal(visionControlSemantic('alias_key', 'exposure_auto'), 'autoExposure');
  assert.equal(visionControlSemantic('vendor_magic_knob'), 'custom:vendor_magic_knob');
});

test('capability manifest classifies L0–L3 from declared operations and probe facts, with honest gaps', () => {
  const controls = {
    brightness: { value: 0, min: -64, max: 64, step: 1, writable: true, nativeName: 'brightness' },
    exposure_time_absolute: { value: 15600, min: 1000, max: 62600, step: 100, writable: true, active: false, nativeName: 'exposure_time_absolute' },
    auto_exposure: { value: true, writable: true, nativeName: 'auto_exposure' },
    white_balance_temperature: { value: 4600, min: 2800, max: 6500, step: 1, writable: true, active: false },
    white_balance_automatic: { value: true, writable: true },
    red_balance: { value: 100, min: 0, max: 200, step: 1, writable: true, active: false },
    sharpness: { value: 2, min: 1, max: 7, step: 1, writable: true },
    vendor_magic_knob: { value: 5, min: 0, max: 10, step: 1, writable: true },
    read_only_flag: { value: true, writable: false },
  };
  const l0 = buildVisionCameraCapability({ profile: uvcProfile, facts: { bayerRaw: false, socIsp: false }, controls, observedAt: '2026-12-22T00:00:00.000Z' });
  assert.equal(l0.schema, VISION_CAMERA_CAPABILITY_SCHEMA);
  assert.equal(l0.tier, 'L0');
  assert.equal(l0.source, 'device_probe');
  assert.equal(l0.camera.adapterId, 'fixture-uvc');
  assert.equal(l0.controls.length, Object.keys(controls).length);
  const exposure = l0.controls.find(row => row.key === 'exposure_time_absolute')!;
  assert.equal(exposure.semantic, 'exposureUs');
  assert.equal(exposure.autoSwitch, 'auto_exposure');
  assert.equal(exposure.adjustChannel, 'after_auto_off');
  assert.equal(l0.controls.find(row => row.key === 'white_balance_temperature')!.autoSwitch, 'white_balance_automatic');
  assert.equal(l0.controls.find(row => row.key === 'red_balance')!.semantic, 'redGain');
  assert.equal(l0.controls.find(row => row.key === 'vendor_magic_knob')!.semantic, 'custom:vendor_magic_knob');
  assert.equal(l0.controls.find(row => row.key === 'read_only_flag')!.adjustChannel, 'read_only');
  assert.equal(l0.goalCoverage.exposure, true);
  assert.equal(l0.goalCoverage.tone, true);
  assert.equal(l0.goalCoverage.whiteBalance, true);
  assert.equal(l0.goalCoverage.detail, true);
  assert.equal(l0.goalCoverage.rawBayer, false);
  assert.ok(l0.gaps.includes('raw_bayer_capture_unavailable'));
  assert.ok(l0.gaps.includes('runtime_isp_module_write_unavailable'));
  assert.ok(l0.gaps.includes('no_color_saturation_control'));
  assert.ok(l0.families.some(family => family.id === 'exposure' && family.adjustable.includes('exposure_time_absolute')));
  assert.ok(l0.families.some(family => family.id === 'other' && family.controls.includes('vendor_magic_knob')));

  const l1 = buildVisionCameraCapability({ profile: { ...uvcProfile, cameraInterface: 'MIPI CSI-2', operations: ['probe', 'controls_get', 'capture_raw'] }, facts: { bayerRaw: true, socIsp: false }, controls });
  assert.equal(l1.tier, 'L1');
  assert.equal(l1.goalCoverage.rawBayer, true);
  const l2 = buildVisionCameraCapability({ profile: { ...uvcProfile, cameraInterface: 'MIPI CSI-2', operations: ['probe', 'controls_get', 'capture_raw', 'apply_tuning'] }, facts: { bayerRaw: true, socIsp: false }, controls });
  assert.equal(l2.tier, 'L2');
  const l3 = buildVisionCameraCapability({ profile: { ...uvcProfile, cameraInterface: 'MIPI CSI-2', operations: ['probe', 'controls_get', 'capture_raw', 'apply_tuning', 'calibration_apply'] }, facts: { bayerRaw: true, socIsp: true }, controls });
  assert.equal(l3.tier, 'L3');
  assert.equal(l3.tierBasis.tierSource, 'declared_operations_and_probe_facts');

  const bare = buildVisionCameraCapability({ profile: { ...uvcProfile, operations: ['probe', 'controls_get'] }, facts: { bayerRaw: false }, controls: {} });
  assert.equal(bare.tier, 'L0');
  assert.ok(bare.gaps.includes('no_adjustable_controls'));
  assert.equal(bare.goalCoverage.snapshotRestore, false);
});

test('solver uses semantic aliases: exposure fallback, RGB white-balance gains, gamma, sharpness and noise guard', () => {
  const exposureControls: VisionCameraControls = validateVisionCameraControls({
    exposure_time_absolute: { value: 15600, min: 1000, max: 62600, step: 100, writable: true, active: false, nativeName: 'exposure_time_absolute' },
    auto_exposure: { value: true, writable: true, nativeName: 'auto_exposure' },
  });
  const dark = statistics({ meanLuma: 0.30, stdLuma: 0.22 });
  const exposurePlan = planVisionAutoTune(dark, exposureControls, { goal: '画面偏暗，提升亮度' });
  assert.equal(exposurePlan.changes[0]?.key, 'auto_exposure');
  assert.equal(exposurePlan.changes[0]?.to, false);
  assert.equal(exposurePlan.changes[1]?.key, 'exposure_time_absolute');
  assert.ok((exposurePlan.values.exposure_time_absolute as number) > 15600);

  const rgbControls: VisionCameraControls = validateVisionCameraControls({
    white_balance_automatic: { value: true, writable: true },
    red_balance: { value: 100, min: 0, max: 200, step: 1, writable: true, active: false },
    blue_balance: { value: 100, min: 0, max: 200, step: 1, writable: true, active: false },
  });
  const warm = statistics({ meanLuma: 0.47, stdLuma: 0.23, channelMeans: { r: 0.56, g: 0.46, b: 0.40 } });
  const rgbPlan = planVisionAutoTune(warm, rgbControls, { goal: '画面偏暖，校正白平衡' });
  assert.equal(rgbPlan.changes[0]?.key, 'white_balance_automatic');
  assert.equal(rgbPlan.changes[0]?.to, false);
  assert.equal(rgbPlan.changes[1]?.key, 'red_balance');
  assert.ok((rgbPlan.values.red_balance as number) < 100);

  const gammaControls: VisionCameraControls = validateVisionCameraControls({
    gamma: { value: 100, min: 64, max: 300, step: 1, writable: true },
    sharpness: { value: 3, min: 1, max: 7, step: 1, writable: true },
  });
  const shadowGoal = planVisionAutoTune(statistics({ meanLuma: 0.34, stdLuma: 0.14 }), gammaControls, { goal: '提亮暗部细节，保持自然' });
  assert.ok((shadowGoal.values.gamma as number) > 100);
  const sharpGoal = planVisionAutoTune(statistics({ flatPatchNoiseProxy: 0.004 }), gammaControls, { goal: '提升清晰度，更清晰' });
  assert.ok((sharpGoal.values.sharpness as number) > 3);
  const noisyGoal = planVisionAutoTune(statistics({ flatPatchNoiseProxy: 0.03 }), gammaControls, { goal: '提升清晰度，更清晰' });
  assert.equal('sharpness' in noisyGoal.values, false);
  assert.match(noisyGoal.summary, /噪声|无需调整/);
});

test('capabilities route inspects the adapter read-only and normalizes alias-named controls', async t => {
  const profile: VisionDeviceProfile = {
    id: 'fixture-uvc-alias', label: 'Alias UVC fixture', board: 'Fixture X5', sensorVendor: 'Fixture', sensorModel: 'Alias UVC',
    sdkVersion: 'fixture-uvc-v2', cameraInterface: 'USB UVC', cameraMode: '16x16-RGB', operations: ['probe', 'controls_get'],
  };
  const calls: string[] = [];
  const adapter: VisionDeviceAdapter = {
    profile,
    execute: async (operation) => {
      calls.push(operation);
      if (operation === 'probe') return { facts: { fixture: true, bayerRaw: false, socIsp: false }, baseline: { config: { kind: 'uvc-controls-v1', controls: {} }, rules: [] } };
      if (operation === 'controls_get') return { controls: validateVisionCameraControls({
        exposure_time_absolute: { value: 15600, min: 1000, max: 62600, step: 100, writable: true, active: false },
        auto_exposure: { value: true, writable: true },
        gamma: { value: 100, min: 64, max: 300, step: 1, writable: true },
        white_balance_automatic: { value: true, writable: true },
      }) };
      throw new Error('operation_unavailable');
    },
  };
  const dir = await mkdtemp(join(tmpdir(), 'vision-capability-'));
  const previous = process.env.RDK_FLYWHEEL_ADMIN_USER_IDS;
  process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = 'cap-alice,cap-bob';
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
  t.after(async () => {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
    resetObservabilityAccessAdapter();
    if (previous === undefined) delete process.env.RDK_FLYWHEEL_ADMIN_USER_IDS; else process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = previous;
  });
  const headers = { 'x-fixture-owner': 'cap-alice', 'x-rdk-ops-action': 'observability', 'content-type': 'application/json' };
  const call = async (path: string, body?: object) => {
    const response = await fetch(origin + API + path, { ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), headers });
    return { status: response.status, data: await response.json() as any };
  };
  const created = await call('/experiments', { title: '能力发现', goal: '通用调参', board: profile.board, sensorVendor: profile.sensorVendor, sensorModel: profile.sensorModel, sdkVersion: profile.sdkVersion, cameraInterface: profile.cameraInterface, cameraMode: profile.cameraMode, targetId: profile.id });
  assert.equal(created.status, 201);
  const experimentId = created.data.experiment.id;
  const inspected = await call('/experiments/' + experimentId + '/capabilities', {});
  assert.equal(inspected.status, 200, JSON.stringify(inspected.data));
  const capability = inspected.data.capability;
  assert.equal(capability.schema, VISION_CAMERA_CAPABILITY_SCHEMA);
  assert.equal(capability.tier, 'L0');
  assert.equal(capability.readOnly, true);
  assert.equal(capability.camera.adapterId, profile.id);
  assert.equal(capability.controls.find((row: any) => row.key === 'exposure_time_absolute').semantic, 'exposureUs');
  assert.equal(capability.controls.find((row: any) => row.key === 'auto_exposure').semantic, 'autoExposure');
  assert.deepEqual(calls, ['probe', 'controls_get'], 'capability inspection must never write or capture');
  const crossOwner = await fetch(origin + API + '/experiments/' + experimentId + '/capabilities', { method: 'POST', headers: { ...headers, 'x-fixture-owner': 'cap-bob' }, body: '{}' });
  assert.equal(crossOwner.status, 404);
});
