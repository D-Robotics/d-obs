import assert from 'node:assert/strict';
import test from 'node:test';
import { VISION_DEVICE_OPERATIONS } from './vision-workshop-domain-types.js';
import { validateVisionCameraControls, validateVisionControlValues } from './vision-workshop-device.js';
import { generateVisionIspCandidate, validateVisionBaseline, validateVisionIspPatches } from './vision-workshop-model.js';
import { analyzeVisionRaw } from './vision-workshop-raw.js';

test('native precision descriptors and policy rules survive validation', () => {
  const rules = [{ path: '/isp/gain', label: 'SDK gain', min: 0, max: 2, precision: 'float32' }];
  assert.deepEqual(validateVisionBaseline({ isp: { gain: 1 } }, rules).rules, rules);
  const descriptor = { value: 1, min: 0, max: 2, writable: true, nativePrecision: 'float32', unit: 'SDK units' };
  assert.deepEqual(validateVisionCameraControls({ gain: descriptor }), { gain: descriptor });
});

test('float32 and seconds-float32-us requests use getter precision before dispatch/hash', () => {
  const controls = validateVisionCameraControls({
    gain: { value: 1, min: 0, max: 2, writable: true, nativePrecision: 'float32' },
    exposureUs: { value: 1000, min: 1, max: 2000, writable: true, nativePrecision: 'seconds-float32-us', unit: 'us' },
  });
  assert.deepEqual(validateVisionControlValues({ gain: 1.1, exposureUs: 1200 }, controls), {
    gain: Math.fround(1.1), exposureUs: Math.fround(1200 / 1e6) * 1e6,
  });
  const patch = validateVisionIspPatches({ isp: { exposure: 1000 } },
    [{ path: '/isp/exposure', label: 'µs', min: 1, max: 2000, precision: 'seconds-float32-us' }],
    [{ path: '/isp/exposure', value: 1200, reason: 'SDK precision fixture' }])[0]!;
  assert.equal(patch.value, Math.fround(1200 / 1e6) * 1e6);
});

test('quantized values are rechecked against the operator bounds and steps', () => {
  const controls = validateVisionCameraControls({ gain: { value: 1, min: 0, max: 1.1, writable: true, nativePrecision: 'float32' } });
  assert.throws(() => validateVisionControlValues({ gain: 1.1 }, controls), { code: 'vision_camera_control_out_of_range' });
  assert.throws(() => validateVisionIspPatches({ isp: { gain: 1 } },
    [{ path: '/isp/gain', label: 'gain', min: 0, max: 1.1, precision: 'float32' }],
    [{ path: '/isp/gain', value: 1.1, reason: 'must fail' }]), /vision_patch_invalid/);
  assert.throws(() => validateVisionControlValues({ gain: Number.MAX_VALUE }, controls), { code: 'vision_camera_controls_request_invalid' });
});

test('actual SDK line period makes exposure requests idempotent before strict independent readback', () => {
  const period = Math.fround(1 / 40500) * 1e6;
  const controls = validateVisionCameraControls({ exposureUs: { value: Math.fround(Math.fround(1 / 40500) * 1215) * 1e6,
    min: Math.fround(Math.fround(1 / 40500) * 4) * 1e6, max: 31000, writable: true,
    nativePrecision: 'seconds-float32-us', nativeLinePeriodUs: period } });
  const values = validateVisionControlValues({ exposureUs: 20000 }, controls);
  assert.equal(values.exposureUs, 20000.001415610313);
  assert.deepEqual(validateVisionControlValues(values, controls), values);
  // Boundary request near non-aligned max/min never rounds outside [min, max]
  const boundaryMax = validateVisionControlValues({ exposureUs: 31000 }, controls);
  assert.ok((boundaryMax.exposureUs as number) <= 31000 && (boundaryMax.exposureUs as number) >= 31000 - period);
  assert.deepEqual(validateVisionControlValues(boundaryMax, controls), boundaryMax);
  for (const bad of [0, -1, NaN, Infinity]) assert.throws(() => validateVisionCameraControls({
    exposureUs: { ...controls.exposureUs, nativeLinePeriodUs: bad } }), { code: 'vision_camera_controls_invalid' });
  assert.throws(() => validateVisionControlValues({ exposureUs: 10 }, controls), { code: 'vision_camera_control_out_of_range' });
});

test('auto-locked X5 manual controls report inactive clearly and unlock atomically when the matching auto switch is disabled', () => {
  const period = 12.345679351710714;
  const controls = validateVisionCameraControls({
    autoExposure: { value: true, writable: true, active: true },
    exposureUs: { value: 30000.001192092896, min: 98.76543481368572, max: 30000.001192092896, writable: false, active: false, nativePrecision: 'seconds-float32-us', nativeLinePeriodUs: period },
    gain: { value: 1, min: 1, max: 250.5144500732422, writable: false, active: false, nativePrecision: 'float32', nativeLog2GainSteps: 32 },
    autoWhiteBalance: { value: true, writable: true, active: true },
    redGain: { value: 1.8, min: 1, max: 3.995999813079834, writable: false, active: false, nativePrecision: 'float32', nativeFixedScale: 1024 },
    blueGain: { value: 2.5, min: 1, max: 3.995999813079834, writable: false, active: false, nativePrecision: 'float32', nativeFixedScale: 1024 },
    autoColorProcessing: { value: true, writable: true, active: true },
    brightness: { value: 0, min: -127, max: 127, writable: false, active: false, nativeName: 'hbn_isp_cproc_attr_t.manual_attr.bright' },
    contrast: { value: 1, min: 0, max: 1.9989999532699585, writable: false, active: false, nativeName: 'hbn_isp_cproc_attr_t.manual_attr.contrast' },
  });
  // Missing auto switch gives actionable inactive error instead of misleading read-only
  assert.throws(() => validateVisionControlValues({ gain: 3 }, controls), { code: 'vision_camera_control_inactive', message: /autoExposure=false/ });
  assert.throws(() => validateVisionControlValues({ blueGain: 1.6 }, controls), { code: 'vision_camera_control_inactive', message: /autoWhiteBalance=false/ });
  assert.throws(() => validateVisionControlValues({ brightness: 15 }, controls), { code: 'vision_camera_control_inactive', message: /autoColorProcessing=false/ });
  // One-call disable + manual write succeeds and quantizes all three domains
  const unlocked = validateVisionControlValues({
    autoExposure: false, exposureUs: 12345, gain: 3,
    autoWhiteBalance: false, redGain: 2.1, blueGain: 1.6,
    autoColorProcessing: false, brightness: 15, contrast: 1.25,
  }, controls);
  assert.equal(unlocked.autoExposure, false);
  assert.equal(unlocked.gain, Math.fround(Math.pow(2, 51 / 32)));
  assert.equal(unlocked.redGain, 2150 / 1024);
  assert.equal(unlocked.blueGain, 1638 / 1024);
  assert.equal(unlocked.brightness, 15);
  assert.equal(unlocked.contrast, 1.25);
  // Qualification guard or genuinely read-only control remains fail-closed
  const unqualified = validateVisionCameraControls({
    autoExposure: { value: true, writable: true, active: true },
    gain: { value: 1, min: 1, max: 64, writable: false, active: false, qualificationRequired: 'exposure_mode_readback_unavailable_in_public_sdk_docs' },
  });
  assert.throws(() => validateVisionControlValues({ autoExposure: false, gain: 2 }, unqualified), { code: 'vision_camera_control_unavailable' });
  const stillReadOnlyInManual = validateVisionCameraControls({
    autoExposure: { value: false, writable: true, active: true },
    gain: { value: 1, min: 1, max: 64, writable: false, active: false },
  });
  assert.throws(() => validateVisionControlValues({ autoExposure: false, gain: 2 }, stillReadOnlyInManual), { code: 'vision_camera_control_unavailable' });
});

test('fixed-scale AWB gains and log2-stepped analog gain quantize idempotently within bounds', () => {
  const maxGain = Math.fround(Math.pow(2, 255 / 32));
  const maxAwb = Math.fround(3.996);
  const controls = validateVisionCameraControls({
    gain: { value: 1, min: 1, max: maxGain, writable: true, nativePrecision: 'float32', nativeLog2GainSteps: 32 },
    blueGain: { value: 2.5, min: 1, max: maxAwb, writable: true, nativePrecision: 'float32', nativeFixedScale: 1024 },
  });
  const q1 = validateVisionControlValues({ gain: 3, blueGain: 1.6 }, controls);
  assert.equal(q1.gain, Math.fround(Math.pow(2, 51 / 32)));
  assert.equal(q1.blueGain, 1638 / 1024);
  assert.deepEqual(validateVisionControlValues(q1, controls), q1);
  // Boundary requests within [min, max] never round past max
  const qBoundary = validateVisionControlValues({ gain: maxGain, blueGain: 3.9959 }, controls);
  assert.ok((qBoundary.gain as number) <= maxGain);
  assert.equal(qBoundary.blueGain, 4091 / 1024);
  assert.throws(() => validateVisionControlValues({ gain: 300 }, controls), { code: 'vision_camera_control_out_of_range' });
  assert.throws(() => validateVisionCameraControls({
    gain: { value: 1, min: 0, max: 10, writable: true, nativePrecision: 'float32', nativeLog2GainSteps: 32 },
  }), { code: 'vision_camera_controls_invalid' });
  assert.throws(() => validateVisionCameraControls({
    blueGain: { value: 1, min: 1, max: 4, writable: true, nativePrecision: 'float32', nativeFixedScale: 1024, nativeLog2GainSteps: 32 },
  }), { code: 'vision_camera_controls_invalid' });
});

test('unknown or boolean native precision cannot enter a trusted descriptor/rule', () => {
  for (const precision of ['float16', 'shell', null, 1]) {
    assert.throws(() => validateVisionBaseline({ gain: 1 }, [{ path: '/gain', label: 'gain', min: 0, max: 2, precision }]), /vision_baseline_invalid/);
    assert.throws(() => validateVisionCameraControls({ gain: { value: 1, min: 0, max: 2, writable: true, nativePrecision: precision } }), { code: 'vision_camera_controls_invalid' });
  }
  assert.throws(() => validateVisionCameraControls({ automatic: { value: true, writable: true, nativePrecision: 'float32' } }), { code: 'vision_camera_controls_invalid' });
});

test('the four native ISP tuning/calibration operations are registered', () => {
  for (const operation of ['tuning_get', 'tuning_load', 'tuning_export', 'calibration_apply']) {
    assert.ok(VISION_DEVICE_OPERATIONS.some(known => known === operation));
  }
});

test('the model sees operator precision while candidates cannot override it', async () => {
  const rawStatistics = (await analyzeVisionRaw(Buffer.alloc(8), { scene: 'protocol fixture', width: 2, height: 2, stride: 4,
    bitDepth: 10, bayer: 'RGGB', packing: 'unpacked16le', blackLevel: 0, whiteLevel: 1023 })).statistics;
  const input = { baseline: { gain: 1 }, rules: [{ path: '/gain', label: 'SDK gain', min: 0, max: 2, precision: 'float32' }], rawStatistics, goal: 'Precision protocol fixture' };
  const result = await generateVisionIspCandidate(input, async messages => {
    const body = JSON.parse(messages[1]!.content);
    assert.equal(body.baseline.values[0].precision, 'float32');
    return { model: 'fixture', text: JSON.stringify({ patches: [{ path: '/gain', value: 1.1, reason: 'fixture' }] }) };
  });
  assert.equal(result.patches[0]!.value, Math.fround(1.1));
  await assert.rejects(generateVisionIspCandidate(input, async () => ({ model: 'fixture', text: JSON.stringify({ patches: [{ path: '/gain', value: 1.1, reason: 'fixture', precision: 'float64' }] }) })), /vision_model_invalid_output/);
});
