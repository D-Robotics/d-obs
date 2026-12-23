import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { VisionAiDebugManager, type VisionAiDebugPlanner, type VisionPerceptionSink } from './vision-workshop-ai-debug.js';
import type { VisionCameraControls, VisionDeviceProfile, VisionAiDebugDecision } from './vision-workshop-domain-types.js';
import { VisionDeviceExecutionError, VisionDeviceRegistry } from './vision-workshop-device.js';
import { VisionWorkshopService } from './vision-workshop-service.js';
import { visionCrc32 } from './vision-workshop-export.js';
import { gammaBandCurve } from './vision-workshop-gamma-transform.js';
import { visionRuleCurrent } from './vision-workshop-model.js';

const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
function png(value: number) {
  const chunk = (name: string, bytes: Buffer) => { const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length); const body = Buffer.concat([Buffer.from(name), bytes]); const crc = Buffer.alloc(4); crc.writeUInt32BE(visionCrc32(body)); return Buffer.concat([size, body, crc]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(2); header.writeUInt32BE(2, 4); header[8] = 8; header[9] = 2;
  const pixels = Buffer.from([0, value, value, value, value, value, value, 0, value, value, value, value, value, value]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
const decision = (action: VisionAiDebugDecision['action'], improved = false, values?: Record<string, number | boolean>): VisionAiDebugDecision => ({ source: 'model', model: 'explicit-visual-fixture', modelInput: 'camera_images_controls_and_history', action, ...(values ? { values } : {}), notes: '明确的本机视觉决策fixture，不能作为真实模型画质证明', assessment: { improved, sceneUsable: true, goalSatisfied: improved, issue: improved ? 'acceptable' : 'exposure', reason: '模型fixture按测试安排判断当前与历史画面' }, done: action !== 'adjust' });
async function fixture(planner: VisionAiDebugPlanner, probeFacts: Record<string, unknown> = {}, native?: { applySupported?: boolean; exportSupported?: boolean; missingRules?: boolean; payloadNodes?: number; rebindProbe?: boolean; coldStart?: boolean; controlModes?: boolean; modeWritable?: boolean; wrongNativeMode?: boolean; rulesDriftAfterMode?: boolean; reboundGamma?: boolean; gammaBandDrift?: boolean; exposureMode?: boolean; modeWriteFailure?: boolean; unrelatedChangeAfterMode?: boolean }, captureData?: Buffer, maxExperimentBytes?: number, perceptionSink?: VisionPerceptionSink) {
  const dir = await mkdtemp(join(tmpdir(), 'vision-ai-debug-'));
  const service = new VisionWorkshopService({ dataDir: dir, maxExperimentBytes });
  const controls: VisionCameraControls = { gamma: { value: 100, min: 72, max: 500, step: 1, writable: true, active: true }, exposureUs: { value: 1000, min: 100, max: 5000, step: 100, writable: true, active: true }, autoExposure: { value: false, writable: true } };
  let sigma = 2; let contrast = 1;
  if (native?.controlModes) { controls.autoColorProcessing={value:true,writable:native.modeWritable !== false,active:true}; controls.contrast={value:1,min:0,max:Math.fround(1.999),nativePrecision:'float32',writable:false,active:false}; }
  let exposureSeconds = Math.fround(.02);
  if (native?.exposureMode) {
    controls.autoExposure = { value: true, writable: true, active: true };
    controls.exposureUs = { value: exposureSeconds * 1e6, min: 100, max: 33000, writable: false, active: false };
  }
  let snapshotSequence = 0; let snapshotId = native?.reboundGamma ? 'a'.repeat(32) : 'private-fixture-snapshot';
  const gammaLayout = 'b'.repeat(64);
  const gammaCurve = Array.from({ length: 64 }, (_, i) => Math.round(i * 1023 / 63));
  const gammaGainGrid = [1, 2, ...Array(18).fill(0)];
  let gammaTable = [...gammaCurve, ...gammaCurve, ...Array(1152).fill(0)];
  let gammaSnapshotCurve = gammaCurve;
  const nativePayload = native?.payloadNodes ? Array.from({ length: native.payloadNodes }, () => 1234567890123) : undefined;
  const tuning = () => ({
    kind: native ? 'x5-hbn-isp-v2' : 'explicit-fixture-controls',
    controls: Object.fromEntries(Object.entries(controls).flatMap(([key, row]) =>
      native?.controlModes && key === 'contrast' || native?.exposureMode && key === 'exposureUs' ? [] : [[key, row.value]])),
    ...(native ? {
      modules: {
        nr2d: { mode: 0, values: { sigma_scale_0_0: sigma }, privateSdkBytes: 'PRIVATE_FIXTURE_SDK_BYTES', ...(nativePayload ? { calibrationLut: nativePayload } : {}) },
        ...(native.reboundGamma ? { gamma: { mode: 0, 'auto_attr.auto_level': 2, 'auto_attr.gain': gammaGainGrid, 'auto_attr.curve': gammaTable } } : {}),
        ...(native.controlModes ? { cproc: { mode: controls.autoColorProcessing.value || native.wrongNativeMode ? 0 : 1, 'manual_attr.contrast': controls.autoColorProcessing.value ? 0 : contrast } } : {}),
        ...(native.exposureMode ? { exposure: { mode: controls.autoExposure.value ? 0 : 1, 'manual_attr.exp_time': controls.autoExposure.value ? 0 : exposureSeconds } } : {}),
      },
      snapshotId, ...(native.reboundGamma ? { layoutHash: gammaLayout } : {}), library: { sha256: '1'.repeat(64) },
    } : {}),
  });
  const profile: VisionDeviceProfile = { id: 'fixture-' + randomUUID(), label: 'Explicit fixture only', board: 'Fixture S100', sensorModel: 'Fixture UVC', sdkVersion: 'fixture-ai-v1', cameraInterface: 'USB UVC', cameraMode: 'fixture-2x2', operations: ['probe', 'controls_get', 'controls_set', 'capture_frame', 'restore_tuning'] };
  if (native && native.applySupported !== false) profile.operations = [...profile.operations.filter(operation => operation !== 'controls_set' || native.controlModes || native.exposureMode), 'apply_tuning', ...(native.exportSupported === false ? [] : ['tuning_export'] as const)];
  if (native?.controlModes || native?.exposureMode) profile.operations.push('tuning_get');
  if (native?.coldStart) profile.operations.push('preview_start');
  let started = !native?.coldStart;
  const calls: string[] = []; let badRestore = false; let restoreFailure = false; let captureCount = 0; let badCaptureAt = 0; let streamFailureAt = 0; let badProbe = false;
  let applyFailure = false; let badApplyHash = false; let badTuningCaptureAt = 0;
  const appliedTunings: unknown[] = [];
  let restoreObserver: (() => Promise<void>) | undefined;
  const devices = new VisionDeviceRegistry([{ profile, execute: async (operation, _context, inputs) => {
    calls.push(operation);
    if (operation === 'preview_start') { started = true; return { running: true, width: 2, height: 2 }; }
    if (operation === 'probe' && !started) return { facts: { fixture: true, streaming: false, ...probeFacts } };
    if (operation === 'probe' && badProbe) return { facts: { fixture: true } };
    if (operation === 'probe' || operation === 'tuning_export' || operation === 'tuning_get') {
      if (operation === 'probe' && native?.rebindProbe) snapshotId = 'private-fixture-snapshot-' + ++snapshotSequence;
      if (operation === 'tuning_get' && (native?.controlModes || native?.exposureMode)) {
        snapshotSequence++;
        snapshotId = native.reboundGamma ? snapshotSequence.toString(16).padStart(32, '0') : 'private-fixture-mode-snapshot-' + snapshotSequence;
        gammaSnapshotCurve = gammaTable.slice(0, 64);
      }
      const gammaRules = native?.reboundGamma ? [{ path: '/modules/gamma/auto_attr.curve', label: 'Bounded Gamma band', min: 0, max: .8, step: .05,
        transform: { kind: 'x5-common-auto-gamma-band-v1', lower: 160, upper: native.gammaBandDrift && snapshotSequence ? 580 : 552,
          activeRows: 2, sourceCurve: gammaSnapshotCurve, gainGrid: gammaGainGrid, snapshotId, layoutHash: gammaLayout } }] : [];
      const exposureRules = native?.exposureMode && controls.autoExposure.value === false ? [{
        path: '/modules/exposure/manual_attr.exp_time', label: 'Fixture exposure seconds', min: .0001, max: .033, precision: 'float32',
      }] : [];
      return { ...(operation === 'probe' ? { facts: { fixture: true, rawAvailable: false, ...probeFacts } } : { readbackHash: digest(JSON.stringify(tuning())) }), baseline: { config: tuning(), rules: native ? native.missingRules ? [] : [{ path: '/modules/nr2d/values/sigma_scale_0_0', label: 'Explicit fixture AUTO sigma slot 0', min: 1, max: native.rulesDriftAfterMode && controls.autoColorProcessing?.value === false ? 8 : 4, precision: 'float32' }, ...(native.controlModes && controls.autoColorProcessing.value === false ? [{path:'/modules/cproc/manual_attr.contrast',label:'Explicit fixture active CPROC contrast',min:0,max:Math.fround(1.999),precision:'float32'}] : []), ...exposureRules, ...gammaRules] : [{ path: '/controls/gamma', label: 'gamma', min: 72, max: 500, step: 1 }] } };
    }
    if (operation === 'controls_get') return { controls: structuredClone(controls) };
    if (operation === 'controls_set') {
      for (const [key, value] of Object.entries(inputs.values as Record<string, number | boolean>)) controls[key].value = value;
      if(native?.controlModes){ controls.contrast.active=controls.contrast.writable=controls.autoColorProcessing.value===false; if(controls.autoColorProcessing.value===false)contrast=Number(controls.contrast.value); }
      if (native?.exposureMode) controls.exposureUs.active = controls.exposureUs.writable = controls.autoExposure.value === false;
      if(native?.unrelatedChangeAfterMode)sigma=3;
      if(native?.modeWriteFailure)throw new VisionDeviceExecutionError('vision_device_execution_failed','Fixture mode write failed after mutation',502,{operation,outcome:'unconfirmed',adapterCode:'isp_write_unconfirmed_restore_required'});
      return { controls: structuredClone(controls) };
    }
    if (operation === 'apply_tuning') {
      const requested = inputs.tuning as ReturnType<typeof tuning>;
      sigma = requested.modules!.nr2d.values.sigma_scale_0_0;
      if(native?.controlModes){contrast=requested.modules!.cproc!['manual_attr.contrast'];controls.contrast.value=contrast;}
      if (native?.reboundGamma) gammaTable = requested.modules!.gamma!['auto_attr.curve'];
      if (native?.exposureMode && !controls.autoExposure.value) {
        exposureSeconds = requested.modules!.exposure!['manual_attr.exp_time'];
        controls.exposureUs.value = exposureSeconds * 1e6;
      }
      appliedTunings.push(structuredClone(requested));
      if (applyFailure) throw new VisionDeviceExecutionError('vision_device_execution_failed', 'Fixture apply failed after SDK mutation', 502, { operation, outcome: 'unconfirmed', adapterCode: 'isp_write_unconfirmed_restore_required' });
      return { appliedHash: inputs.tuningHash, readbackHash: badApplyHash ? '0'.repeat(64) : digest(JSON.stringify(tuning())) };
    }
    if (operation === 'restore_tuning') {
      await restoreObserver?.();
      for (const [key, value] of Object.entries((inputs.tuning as ReturnType<typeof tuning>).controls)) controls[key].value = value;
      if (native) { const requested=inputs.tuning as ReturnType<typeof tuning>; sigma=requested.modules!.nr2d.values.sigma_scale_0_0; snapshotId=requested.snapshotId!; }
      if(native?.controlModes){contrast=(inputs.tuning as ReturnType<typeof tuning>).modules!.cproc!['manual_attr.contrast'];controls.contrast.active=controls.contrast.writable=controls.autoColorProcessing.value===false;controls.contrast.value=controls.autoColorProcessing.value ? 1 : contrast;}
      const requested = inputs.tuning as ReturnType<typeof tuning>;
      if (native?.reboundGamma) {
        gammaTable = requested.modules!.gamma!['auto_attr.curve'];
        gammaSnapshotCurve = gammaTable.slice(0, 64);
      }
      if (native?.exposureMode) {
        controls.exposureUs.active = controls.exposureUs.writable = controls.autoExposure.value === false;
        exposureSeconds = controls.autoExposure.value ? Math.fround(.02) : requested.modules!.exposure!['manual_attr.exp_time'];
        controls.exposureUs.value = exposureSeconds * 1e6;
      }
      if (restoreFailure) throw new VisionDeviceExecutionError('vision_device_execution_failed', 'Fixture flow restart failed after configuration changed', 502, { operation, outcome: 'unconfirmed', adapterCode: 'camera_stream_start_failed', sdkCode: -36 });
      return { appliedHash: inputs.tuningHash, readbackHash: badRestore ? '0'.repeat(64) : inputs.tuningHash };
    }
    captureCount++;
    if (captureCount === streamFailureAt) throw new VisionDeviceExecutionError('vision_device_execution_failed', 'Fixture capture cannot restart the camera stream', 502, { operation, outcome: 'unconfirmed', adapterCode: 'camera_stream_start_failed', sdkCode: -36 });
    if (captureCount === badCaptureAt) return { filename: 'invalid-fixture.png', mimeType: 'image/png', contentBase64: 'not-base64', sha256: '0'.repeat(64), controls: structuredClone(controls), tuningHash: digest(JSON.stringify(tuning())) };
    const data = captureData ?? png(Math.floor(Number(controls.gamma.value) / 2));
    return { filename: 'actual-fixture.png', mimeType: 'image/png', contentBase64: data.toString('base64'), sha256: digest(data), controls: structuredClone(controls), tuningHash: captureCount === badTuningCaptureAt ? '0'.repeat(64) : digest(JSON.stringify(tuning())), capturedAt: new Date().toISOString() };
  } }]);
  const experiment = await service.createExperiment('alice', { title: 'Explicit autonomous camera fixture', goal: '验收受限模型调用协议', targetId: profile.id, board: profile.board, sensorModel: profile.sensorModel, sdkVersion: profile.sdkVersion, cameraInterface: profile.cameraInterface, cameraMode: profile.cameraMode });
  const manager = new VisionAiDebugManager(service, devices, planner, perceptionSink);
  const wait = async (runId: string) => { for (let i = 0; i < (nativePayload ? 1000 : 400); i++) { const run = await manager.get('alice', experiment.id, runId); if (!['queued', 'running'].includes(run.status)) return run; await new Promise(done => setTimeout(done, 10)); } throw new Error('fixture run did not finish'); };
  return { manager, service, controls, devices, profile, experiment, calls, wait, appliedTunings, nativeSigma: () => sigma, setApplyFailure: () => { applyFailure = true; }, setBadApplyHash: () => { badApplyHash = true; }, setBadTuningCapture: (index: number) => { badTuningCaptureAt = index; }, setBadRestore: (value = true) => { badRestore = value; }, setRestoreFailure: () => { restoreFailure = true; }, setRestoreObserver: (observer: () => Promise<void>) => { restoreObserver = observer; }, setBadCapture: (index: number) => { badCaptureAt = index; }, setStreamFailure: (index: number) => { streamFailureAt = index; }, setBadProbe: () => { badProbe = true; }, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test('autonomous debug observes actual frames, evaluates improvement and retains verified best with a new final frame', async () => {
  let count = 0;
  const env = await fixture(async input => {
    count++; assert.ok(input.originalImage.contentBase64); assert.ok(input.currentStatistics.pixelCount);
    if (count === 1) {
      assert.ok(input.regionalEvidence?.original.length);
      assert.deepEqual(input.regionalEvidence.original, input.regionalEvidence.best);
      assert.deepEqual(input.regionalEvidence.original, input.regionalEvidence.current);
      return decision('adjust', false, { gamma: 120 });
    }
    const regions = input.regionalEvidence;
    assert.ok(regions?.current[0] && regions.original[0]);
    assert.ok(regions.current[0].meanLuma > regions.original[0].meanLuma);
    assert.equal(input.controls.gamma.value, 120); assert.equal((input.history[0] as any).before.controls, undefined);
    return decision('keep', true);
  });
  try {
    const initial = await env.manager.start('alice', env.experiment.id, '改善现场画面', 4);
    const final = await env.wait(initial.id);
    assert.equal(final.status, 'completed'); assert.equal(final.adjustmentCount, 1); assert.equal(final.iterations.length, 2);
    assert.equal(env.controls.gamma.value, 120); assert.equal(final.final?.restored, false);
    assert.equal(final.final?.streamVerification, 'verified');
    assert.notEqual(final.final?.frameId, final.best?.frameId);
    assert.ok(final.operations.some(op => op.operationId.endsWith('/device/controls_set')));
    assert.ok(final.operations.some(op => op.operationId.endsWith('/device/capture_frame')));
    const state = await env.service.getExperiment('alice', env.experiment.id);
    assert.equal(state.evaluations.length, 0); assert.equal(state.samples.length, 0);
    assert.ok(state.cameraFrames.some(frame => frame.id === final.final?.frameId));
    const reopened = new VisionWorkshopService({ dataDir: env.service.dataDir });
    assert.equal((await reopened.readAiDebugRun('alice', env.experiment.id, final.id)).status, 'completed');
    await assert.rejects(env.manager.get('bob', env.experiment.id, final.id));
    const restored = await env.manager.restoreOriginal('alice', env.experiment.id, final.id);
    assert.equal(restored.final?.restored, true); assert.equal(env.controls.gamma.value, 100);
    assert.equal(restored.goalSatisfied, false, 'old best assessment must not describe restored original');
    assert.notEqual(restored.final?.frameId, final.final?.frameId);
    assert.equal(restored.final?.hash, restored.original?.hash);
    assert.ok(restored.final?.frameId);
  } finally { await env.cleanup(); }
});

test('operator restore failure is durable and a successful retry clears the stale failure with a new frame', async () => {
  const env = await fixture(async () => decision('keep'));
  try {
    const started = await env.manager.start('alice', env.experiment.id, '恢复状态验收', 1); const final = await env.wait(started.id);
    assert.equal(final.final?.restored, true);
    env.setBadRestore();
    await assert.rejects(env.manager.restoreOriginal('alice', env.experiment.id, started.id), /restoration was not confirmed/);
    const failed = await env.service.readAiDebugRun('alice', env.experiment.id, started.id);
    assert.equal(failed.restorationError, 'vision_device_readback_mismatch');
    assert.ok(failed.operations.some(operation => operation.status === 'failed' && operation.operationId.endsWith('/restore-original')));
    const callsBeforeBlocked = env.calls.length;
    await assert.rejects(env.manager.start('alice', env.experiment.id, '恢复未确认不能再写', 1), error => error instanceof Error && 'code' in error && error.code === 'vision_ai_debug_recovery_required');
    assert.equal(env.calls.length, callsBeforeBlocked, 'blocked admission must not execute a probe or write');
    env.setBadRestore(false);
    const restored = await env.manager.restoreOriginal('alice', env.experiment.id, started.id);
    assert.equal(restored.restorationError, undefined);
    assert.equal(restored.final?.hash, restored.original?.hash);
    assert.notEqual(restored.final?.frameId, failed.final?.frameId);
    assert.equal((await env.service.readAiDebugRun('alice', env.experiment.id, started.id)).restorationError, undefined);
    const next = await env.manager.start('alice', env.experiment.id, '已恢复后重新开始', 1);
    assert.equal((await env.wait(next.id)).status, 'completed');
  } finally { await env.cleanup(); }
});

test('operator restore keeps verified parameters distinct from a failed new image', async () => {
  const env = await fixture(async () => decision('keep'));
  try {
    const started = await env.manager.start('alice', env.experiment.id, '人工恢复采图失败', 1); await env.wait(started.id);
    env.setBadCapture(3);
    const restored = await env.manager.restoreOriginal('alice', env.experiment.id, started.id);
    assert.equal(restored.final?.restored, true);
    assert.equal(restored.restorationError, undefined);
    assert.equal(restored.final?.imageError, 'vision_ai_debug_frame_invalid');
    assert.equal(restored.final?.streamVerification, 'unverified');
    assert.equal(restored.final?.frameId, undefined);
  } finally { await env.cleanup(); }
});

test('operator restoration persists a recovery fence before changing the device or clearing old final evidence', async () => {
  const env = await fixture(async () => decision('keep'));
  try {
    const started = await env.manager.start('alice', env.experiment.id, '人工恢复写前持久化', 1); const final = await env.wait(started.id); assert.ok(final.final?.frameId);
    env.setRestoreObserver(async () => {
      const pending = await env.service.readAiDebugRun('alice', env.experiment.id, started.id);
      assert.equal(pending.restorationError, 'vision_ai_debug_restoration_pending'); assert.equal(pending.stopReason, 'restoration_unconfirmed');
      assert.equal(pending.final, undefined, 'a crash must not leave the previous successful final frame as current evidence');
      const before = env.calls.length;
      await assert.rejects(env.manager.start('alice', env.experiment.id, '人工恢复中不能开启新run', 1), error => error instanceof Error && 'code' in error && error.code === 'vision_ai_debug_recovery_required');
      assert.equal(env.calls.length, before);
    });
    const restored = await env.manager.restoreOriginal('alice', env.experiment.id, started.id);
    assert.equal(restored.restorationError, undefined); assert.equal(restored.stopReason, 'operator_restored_original'); assert.equal(restored.final?.streamVerification, 'verified');
  } finally { await env.cleanup(); }
});

test('a failed final SDK restore is not replayed and blocks another AI run', async () => {
  const env = await fixture(async () => { env.setRestoreFailure(); return decision('keep'); });
  try {
    const started = await env.manager.start('alice', env.experiment.id, '恢复失败不得盲目重试', 1); const final = await env.wait(started.id);
    assert.equal(final.status, 'failed'); assert.equal(final.stopReason, 'restoration_unconfirmed');
    assert.equal(final.restorationError, 'vision_device_execution_failed');
    assert.equal(final.failurePhase, 'restore');
    assert.equal(env.calls.filter(call => call === 'restore_tuning').length, 1, 'a failed flow restart must not trigger another restore automatically');
    const failure = final.operations.find(operation => operation.operationId.endsWith('/restore_tuning') && operation.status === 'failed');
    assert.equal(failure?.receipt?.sdkCode, -36); assert.equal(failure?.receipt?.adapterCode, 'camera_stream_start_failed');
    const before = env.calls.length;
    await assert.rejects(env.manager.start('alice', env.experiment.id, '禁止接着写', 1), error => error instanceof Error && 'code' in error && error.code === 'vision_ai_debug_recovery_required');
    assert.equal(env.calls.length, before);
  } finally { await env.cleanup(); }
});

test('actual SDK capture failure after configuration readback stays recovery blocked without a second restore', async () => {
  const env = await fixture(async () => decision('keep')); env.setStreamFailure(2);
  try {
    const started = await env.manager.start('alice', env.experiment.id, '流失败不能被getter成功掩盖', 1); const final = await env.wait(started.id);
    assert.equal(final.status, 'failed'); assert.equal(final.final?.restored, true, 'configuration getter remains confirmed independently');
    assert.equal(final.final?.streamVerification, 'failed'); assert.equal(final.final?.frameId, undefined);
    assert.equal(final.final?.imageError, 'vision_device_execution_failed'); assert.equal(final.restorationError, 'vision_device_execution_failed');
    assert.equal(env.calls.filter(call => call === 'restore_tuning').length, 1);
    const before = env.calls.length;
    await assert.rejects(env.manager.start('alice', env.experiment.id, '流恢复未确认禁止新run', 1), error => error instanceof Error && 'code' in error && error.code === 'vision_ai_debug_recovery_required');
    assert.equal(env.calls.length, before);
    const restored = await env.manager.restoreOriginal('alice', env.experiment.id, started.id);
    assert.equal(restored.restorationError, undefined); assert.equal(restored.final?.streamVerification, 'verified'); assert.ok(restored.final?.frameId);
  } finally { await env.cleanup(); }
});

test('operator restoration cannot clear recovery when SDK capture fails after a matching getter', async () => {
  const env = await fixture(async () => decision('keep'));
  try {
    const started = await env.manager.start('alice', env.experiment.id, '人工恢复仍需真实流回执', 1); await env.wait(started.id); env.setStreamFailure(3);
    await assert.rejects(env.manager.restoreOriginal('alice', env.experiment.id, started.id), /Fixture capture/);
    const failed = await env.service.readAiDebugRun('alice', env.experiment.id, started.id);
    assert.equal(failed.final?.restored, true); assert.equal(failed.final?.streamVerification, 'failed'); assert.equal(failed.restorationError, 'vision_device_execution_failed');
    assert.equal(failed.final?.frameId, undefined);
    const next = await env.manager.restoreOriginal('alice', env.experiment.id, started.id);
    assert.equal(next.final?.streamVerification, 'verified'); assert.equal(next.restorationError, undefined);
  } finally { await env.cleanup(); }
});

test('an orphaned persisted run blocks another AI admission until explicit original recovery', async () => {
  const env = await fixture(async () => decision('keep'));
  try {
    const started = await env.manager.start('alice', env.experiment.id, '明确软件中断fixture', 1);
    const orphan = await env.wait(started.id);
    orphan.status = 'running'; delete orphan.final;
    await env.service.saveAiDebugRun('alice', env.experiment.id, orphan);
    const before = env.calls.length;
    await assert.rejects(env.manager.start('alice', env.experiment.id, '不能静默续写', 1), error => error instanceof Error && 'code' in error && error.code === 'vision_ai_debug_recovery_required');
    assert.equal(env.calls.length, before);
    assert.equal((await env.manager.get('alice', env.experiment.id, orphan.id)).status, 'interrupted');
    await env.manager.restoreOriginal('alice', env.experiment.id, orphan.id);
    const next = await env.manager.start('alice', env.experiment.id, '明确恢复后可重新开始', 1);
    assert.equal((await env.wait(next.id)).status, 'completed');
  } finally { await env.cleanup(); }
});

test('adjustment budget includes a final visual assessment and never keeps an unassessed or unusable candidate', async () => {
  let count = 0;
  const env = await fixture(async input => { count++; if (count === 1) return decision('adjust', false, { gamma: 120 }); assert.equal(input.assessmentOnly, true); return { ...decision('keep'), assessment: { improved: false, sceneUsable: false, goalSatisfied: false, issue: 'scene', reason: '画面不可用，不能冒充改善' } }; });
  try {
    const start = await env.manager.start('alice', env.experiment.id, '看清真实画面', 1); const final = await env.wait(start.id);
    assert.equal(count, 2); assert.equal(final.adjustmentCount, 1); assert.equal(final.final?.restored, true); assert.equal(env.controls.gamma.value, 100);
    assert.equal(final.goalSatisfied, false);
  } finally { await env.cleanup(); }
});

test('model failure after an actual write restores the initial configuration and preserves failed run evidence', async () => {
  let count = 0;
  const env = await fixture(async () => { if (++count === 1) return decision('adjust', false, { gamma: 120 }); throw new Error('vision_ai_debug_model_unavailable'); });
  try {
    const start = await env.manager.start('alice', env.experiment.id, '有失败证据的调试', 2); const final = await env.wait(start.id);
    assert.equal(final.status, 'failed'); assert.equal(final.error, 'vision_ai_debug_model_unavailable'); assert.equal(final.final?.restored, true); assert.equal(env.controls.gamma.value, 100);
    assert.equal(final.failurePhase, 'model');
    assert.equal(final.iterations[0].readback?.gamma.value, 120);
  } finally { await env.cleanup(); }
});

test('cancel aborts pending visual inference, waits for verified restoration and releases the whole-run device lease', async () => {
  let ready!: () => void; const reached = new Promise<void>(resolve => { ready = resolve; });
  const env = await fixture(async input => { ready(); return new Promise((_resolve, reject) => input.signal!.addEventListener('abort', () => reject(new Error('vision_ai_debug_canceled')), { once: true })); });
  let startedId: string | undefined; let readinessTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const start = await env.manager.start('alice', env.experiment.id, '取消测试', 4); startedId = start.id;
    await Promise.race([reached, new Promise((_resolve, reject) => { readinessTimer = setTimeout(() => reject(new Error('fixture never reached pending model; inspect run failure')), 2000); })]);
    if (readinessTimer) clearTimeout(readinessTimer);
    await assert.rejects(env.devices.execute(env.profile.id, 'controls_get', { experimentId: env.experiment.id, board: env.profile.board, sensorModel: env.profile.sensorModel, sdkVersion: env.profile.sdkVersion, cameraInterface: env.profile.cameraInterface, cameraMode: env.profile.cameraMode }, {}), /Another operation/);
    const requested = await env.manager.cancel('alice', env.experiment.id, start.id); assert.equal(requested.cancelRequested, true);
    const final = await env.wait(start.id); assert.equal(final.status, 'canceled'); assert.equal(final.final?.restored, true);
    await env.devices.execute(env.profile.id, 'controls_get', { experimentId: env.experiment.id, board: env.profile.board, sensorModel: env.profile.sensorModel, sdkVersion: env.profile.sdkVersion, cameraInterface: env.profile.cameraInterface, cameraMode: env.profile.cameraMode }, {});
  } finally { if (readinessTimer) clearTimeout(readinessTimer); if (startedId) { await env.manager.cancel('alice', env.experiment.id, startedId).catch(() => undefined); await env.wait(startedId).catch(() => undefined); } await env.cleanup(); }
});

test('restoration hash mismatch is recorded as unconfirmed rather than claiming original recovery', async () => {
  const env = await fixture(async () => { env.setBadRestore(); throw new Error('vision_ai_debug_model_unavailable'); });
  try {
    const start = await env.manager.start('alice', env.experiment.id, '失败恢复检查', 1); const final = await env.wait(start.id);
    assert.equal(final.status, 'failed'); assert.equal(final.restorationError, 'vision_device_readback_mismatch'); assert.equal(final.final, undefined); assert.equal(final.stopReason, 'restoration_unconfirmed');
  } finally { await env.cleanup(); }
});

test('failure before any original snapshot does not claim original restoration or make writes', async () => {
  const env = await fixture(async () => { throw new Error('planner must not be called'); }); env.setBadProbe();
  try {
    const started = await env.manager.start('alice', env.experiment.id, '没有配置快照的真实失败', 1); const final = await env.wait(started.id);
    assert.equal(final.status, 'failed'); assert.equal(final.stopReason, 'failed_before_original_snapshot_no_write');
    assert.equal(final.original, undefined); assert.equal(final.final, undefined); assert.ok(!env.calls.includes('controls_set')); assert.ok(!env.calls.includes('restore_tuning'));
  } finally { await env.cleanup(); }
});

for (const state of [
  { facts: { cleanupRequired: true }, error: 'camera_stream_cleanup_required' },
  { facts: { writeOutcome: 'unconfirmed' }, error: 'isp_write_unconfirmed_restore_required' },
  { facts: { streaming: false }, error: undefined },
]) test('initial probe admission preserves unresolved device state: ' + JSON.stringify(state.facts), async () => {
  let modelCalls = 0;
  const env = await fixture(async () => { modelCalls++; return decision('keep'); }, state.facts);
  try {
    const started = await env.manager.start('alice', env.experiment.id, '不能把未知写入状态作为本轮原始配置', 1); const final = await env.wait(started.id);
    if (state.error) {
      assert.equal(final.status, 'failed'); assert.equal(final.error, state.error);
      assert.equal(final.stopReason, 'failed_before_original_snapshot_no_write'); assert.equal(final.original, undefined); assert.equal(final.final, undefined);
      assert.equal(modelCalls, 0); assert.deepEqual(env.calls, ['probe'], 'no controls snapshot, adjustment or automatic restore may execute');
      const reopened = await env.service.readAiDebugRun('alice', env.experiment.id, started.id);
      assert.equal(reopened.original, undefined); assert.equal(reopened.error, state.error);
    } else {
      assert.equal(final.status, 'completed'); assert.ok(final.original); assert.equal(modelCalls, 1, 'a stopped healthy stream must remain eligible');
    }
  } finally { await env.cleanup(); }
});

test('failed final image remains separate from verified original configuration and retains model validation warnings', async () => {
  const env = await fixture(async () => ({ ...decision('keep'), validationWarnings: ['vision_ai_debug_model_output_invalid'] })); env.setBadCapture(2);
  try {
    const started = await env.manager.start('alice', env.experiment.id, '区分控制恢复和现场照片', 1); const final = await env.wait(started.id);
    assert.equal(final.status, 'completed'); assert.equal(final.final?.restored, true); assert.equal(final.final?.imageError, 'vision_ai_debug_frame_invalid');
    assert.equal(final.final?.frameId, undefined); assert.equal(final.restorationError, undefined);
    assert.deepEqual(final.iterations[0].validationWarnings, ['vision_ai_debug_model_output_invalid']);
    assert.equal(final.iterations[0].modelInput, 'camera_images_controls_and_history'); assert.equal(final.iterations[0].tool, 'camera_debug_decision');
  } finally { await env.cleanup(); }
});

test('completion goal belongs to selected best assessment rather than a different later current frame', async () => {
  let count = 0;
  const env = await fixture(async () => {
    count++;
    if (count === 1) return decision('adjust', false, { gamma: 120 });
    if (count === 2) return { ...decision('adjust', true, { gamma: 140 }), assessment: { improved: true, sceneUsable: true, goalSatisfied: false, issue: 'exposure', reason: '120较好，但尚未满足目标' } };
    return { ...decision('keep'), assessment: { improved: false, sceneUsable: true, goalSatisfied: true, issue: 'acceptable', reason: '当前140有目标内容，但对比最佳120更差；保留最佳' } };
  });
  try {
    const started = await env.manager.start('alice', env.experiment.id, '评估必须对应所选画面', 3); const final = await env.wait(started.id);
    assert.equal(final.status, 'completed'); assert.equal(env.controls.gamma.value, 120);
    assert.equal(final.iterations[2].assessment.goalSatisfied, true); assert.equal(final.best?.assessment?.goalSatisfied, false); assert.equal(final.goalSatisfied, false);
    assert.equal(final.final?.visualVerification, 'unverified'); assert.notEqual(final.final?.frameId, final.best?.frameId);
  } finally { await env.cleanup(); }
});

test('a claimed improvement with noise or detail regression cannot replace verified best', async () => {
  let count = 0;
  const env = await fixture(async () => {
    if (++count === 1) return decision('adjust', false, { gamma: 120 });
    return { ...decision('keep', true), assessment: { ...decision('keep', true).assessment, regressions: ['noise', 'detail'], reason: '错误fixture同时宣称改善，但承认噪声和细节退化' } };
  });
  try {
    const started = await env.manager.start('alice', env.experiment.id, '画质改善不能以噪声和细节退化换取', 2); const final = await env.wait(started.id);
    assert.equal(final.status, 'completed'); assert.equal(final.iterations[1].assessment.improved, true);
    assert.deepEqual(final.iterations[1].assessment.regressions, ['noise', 'detail']);
    assert.equal(final.best?.hash, final.original?.hash); assert.equal(final.final?.restored, true); assert.equal(env.controls.gamma.value, 100); assert.equal(final.goalSatisfied, false);
  } finally { await env.cleanup(); }
});

const nativePatch = { path: '/modules/nr2d/values/sigma_scale_0_0', value: 2.1, reason: '明确fixture只轻微修改AUTO中已资格化的一个数值槽' };
const nativeDecision = (): VisionAiDebugDecision => ({ ...decision('adjust'), patches: [nativePatch] });

for (const reverse of [false, true]) test('native tuning evaluates two unproductive changes and ' + (reverse ? 'allows a reversal' : 'blocks another step in the same direction'), async () => {
  let calls = 0;
  const values = [2.1, 2.2, reverse ? 1.9 : 2.3];
  const env = await fixture(async input => {
    const index = calls++;
    if (index === values.length) {
      assert.deepEqual(input.unproductiveAdjustments, [{ path: nativePatch.path, lastValue: Math.fround(2.2), direction: 'increase' }]);
      return decision('keep', true);
    }
    return { ...decision('adjust'), patches: [{ ...nativePatch, value: values[index] }] };
  }, {}, {});
  try {
    const started = await env.manager.start('alice', env.experiment.id, '根据同位置亮暗区域评估候选，复现连续调节无改善。');
    const final = await env.wait(started.id);
    assert.equal(final.status, 'completed', final.error);
    assert.equal(env.appliedTunings.length, reverse ? 3 : 2);
    assert.equal(final.adjustmentCount, env.appliedTunings.length);
    assert.equal(final.final?.streamVerification, 'verified');
    if (reverse) {
      assert.equal(final.final?.hash, final.best?.hash);
      assert.equal(final.final?.restored, false);
      assert.equal(env.nativeSigma(), Math.fround(1.9));
    } else {
      assert.equal(final.stopReason, 'repeated_adjustment_without_improvement');
      assert.equal(final.iterations.at(-1)?.after, undefined);
      assert.equal(final.iterations.at(-1)?.requestedPatches, undefined);
      assert.deepEqual(final.iterations.at(-1)?.blockedRepeatedAdjustments, [{ ...nativePatch, value: Math.fround(2.3) }]);
      assert.equal(final.final?.hash, final.original?.hash);
      assert.equal(env.nativeSigma(), 2);
    }
  } finally { await env.cleanup(); }
});

test('large native snapshots remain restorable while operation receipts stay bounded and best verification retains its source snapshot', async () => {
  let count = 0;
  const env = await fixture(async () => ++count === 1 ? nativeDecision() : decision('keep', true), {}, { payloadNodes: 50_100, rebindProbe: true });
  try {
    const started = await env.manager.start('alice', env.experiment.id, 'Large native protocol fixture; no hardware quality claim', 2);
    const final = await env.wait(started.id);
    assert.equal(final.status, 'completed', final.error);
    assert.equal(final.adjustmentCount, 1);
    assert.equal(final.final?.restored, false);
    assert.equal(final.final?.streamVerification, 'verified');
    assert.equal(env.calls.filter(operation => operation === 'probe').length, 1, 'a second probe would create a new private edit snapshot');
    assert.ok(env.calls.includes('tuning_export'));
    assert.ok(Buffer.byteLength(JSON.stringify(final)) > 512 * 1024);
    assert.ok(Buffer.byteLength(JSON.stringify(final.operations)) < 64 * 1024);
    const reopened = new VisionWorkshopService({ dataDir: env.service.dataDir });
    const stored = await reopened.readAiDebugRun('alice', env.experiment.id, final.id);
    assert.equal(((stored.original!.tuning.modules as any).nr2d.calibrationLut as number[]).length, 50_100);
    assert.equal(digest(JSON.stringify(stored.original!.tuning)), stored.original!.hash);
    assert.equal(digest(JSON.stringify(stored.best!.tuning)), stored.best!.hash);
    const receipt = stored.operations.find(operation => operation.operationId.endsWith('/probe'))!.receipt as any;
    assert.equal(receipt.baseline.config.sha256, stored.original!.hash);
    assert.equal(receipt.baseline.config.modules, undefined);
    const restored = await env.manager.restoreOriginal('alice', env.experiment.id, final.id);
    assert.equal(restored.final?.hash, stored.original!.hash);
    assert.equal(restored.final?.restored, true);
    assert.equal(restored.final?.streamVerification, 'verified');
  } finally { await env.cleanup(); }
});

test('a controls adapter cannot be promoted to native ISP by a planner patch', async () => {
  const env = await fixture(async input => { assert.equal(input.tuning, undefined); return nativeDecision(); });
  try {
    const started = await env.manager.start('alice', env.experiment.id, 'UVC不能假称原生ISP', 1); const final = await env.wait(started.id);
    assert.equal(final.status, 'failed'); assert.equal(env.calls.includes('apply_tuning'), false); assert.equal(env.calls.includes('controls_set'), false);
    assert.equal(final.final?.restored, true); assert.equal(final.final?.streamVerification, 'verified');
  } finally { await env.cleanup(); }
});

test('native ISP AI applies a qualified AUTO leaf with full hashes, keeps best and explicitly restores the original', async () => {
  let count = 0;
  const env = await fixture(async input => {
    count++; assert.ok(input.tuning); assert.equal(input.tuning.config.kind, 'x5-hbn-isp-v2');
    assert.deepEqual(input.tuning.rules.map(rule => rule.path), [nativePatch.path]);
    if (count === 1) return nativeDecision();
    assert.equal((input.tuning.config.modules as any).nr2d.values.sigma_scale_0_0, Math.fround(2.1));
    assert.equal((input.history[0] as any).requestedPatches[0].value, Math.fround(2.1));
    return decision('keep', true);
  }, {}, {});
  try {
    const started = await env.manager.start('alice', env.experiment.id, '原生AUTO叶子调优fixture', 2); const final = await env.wait(started.id);
    assert.equal(final.status, 'completed'); assert.equal(final.adjustmentCount, 1); assert.equal(count, 2);
    assert.equal(env.nativeSigma(), Math.fround(2.1)); assert.equal(final.final?.restored, false);
    assert.equal(final.iterations[0].readbackHash, final.iterations[0].after?.tuningHash);
    assert.equal(final.iterations[0].requestedValues, undefined); assert.equal(env.calls.includes('controls_set'), false);
    assert.equal(final.final?.streamVerification, 'verified'); assert.notEqual(final.final?.frameId, final.best?.frameId);
    const applied = env.appliedTunings[0] as any;
    assert.equal(applied.modules.nr2d.mode, 0); assert.equal(applied.modules.nr2d.privateSdkBytes, 'PRIVATE_FIXTURE_SDK_BYTES');
    assert.deepEqual(applied.library, { sha256: '1'.repeat(64) });
    const reopened = new VisionWorkshopService({ dataDir: env.service.dataDir });
    assert.deepEqual((await reopened.readAiDebugRun('alice', env.experiment.id, started.id)).iterations[0].requestedPatches, [{ ...nativePatch, value: Math.fround(2.1) }]);
    const restored = await env.manager.restoreOriginal('alice', env.experiment.id, started.id);
    assert.equal(env.nativeSigma(), 2); assert.equal(restored.final?.hash, restored.original?.hash); assert.equal(restored.final?.streamVerification, 'verified');
  } finally { await env.cleanup(); }
});

for (const invalid of [
  { name: 'unknown path', patches: [{ ...nativePatch, path: '/modules/exposure/values/unqualified' }] },
  { name: 'out of range', patches: [{ ...nativePatch, value: 5 }] },
  { name: 'too many patches', patches: Array.from({ length: 4 }, () => nativePatch) },
  { name: 'flat controls downgrade', values: { gamma: 120 } },
  { name: 'mixed adjustment channels', patches: [nativePatch], values: { gamma: 120 } },
]) test('native AI rejects ' + invalid.name + ' before apply or flat controls', async () => {
  const { name: _name, ...adjustment } = invalid;
  const env = await fixture(async () => ({ ...decision('adjust'), ...adjustment }), {}, {});
  try {
    const started = await env.manager.start('alice', env.experiment.id, '拒绝扩大原生字段资格', 2); const final = await env.wait(started.id);
    assert.equal(final.status, 'failed'); assert.equal(env.calls.includes('apply_tuning'), false); assert.equal(env.calls.includes('controls_set'), false);
    assert.equal(env.nativeSigma(), 2); assert.equal(final.final?.restored, true); assert.equal(final.final?.streamVerification, 'verified');
  } finally { await env.cleanup(); }
});

for (const options of [{ applySupported: false }, { exportSupported: false }, { missingRules: true }]) test('native admission never falls back when qualification is missing: ' + JSON.stringify(options), async () => {
  let calls = 0;
  const env = await fixture(async () => { calls++; return decision('adjust', false, { gamma: 120 }); }, {}, options);
  try {
    const started = await env.manager.start('alice', env.experiment.id, '未资格化不能走平面控制', 1); const final = await env.wait(started.id);
    assert.equal(final.status, 'failed'); assert.equal(final.error, 'vision_ai_debug_native_isp_unavailable');
    assert.equal(calls, 0); assert.equal(final.original, undefined); assert.deepEqual(env.calls, ['probe']);
  } finally { await env.cleanup(); }
});

for (const failure of ['setter', 'readback', 'new_frame'] as const) test('native ' + failure + ' failure stops iteration and restores the full original with a new frame', async () => {
  let count = 0;
  const env = await fixture(async () => { count++; return nativeDecision(); }, {}, {});
  if (failure === 'setter') env.setApplyFailure();
  if (failure === 'readback') env.setBadApplyHash();
  if (failure === 'new_frame') env.setBadTuningCapture(2);
  try {
    const started = await env.manager.start('alice', env.experiment.id, '失败不能继续尝试其它参数', 3); const final = await env.wait(started.id);
    assert.equal(final.status, 'failed'); assert.equal(count, 1); assert.equal(env.calls.filter(call => call === 'apply_tuning').length, 1);
    assert.equal(env.calls.includes('controls_set'), false); assert.equal(env.nativeSigma(), 2);
    assert.equal(final.final?.restored, true); assert.equal(final.final?.hash, final.original?.hash); assert.equal(final.final?.streamVerification, 'verified');
    assert.equal(env.calls.filter(call => call === 'restore_tuning').length, 1);
    assert.ok(final.iterations[0].requestedPatches?.length); assert.equal(final.iterations[0].after, undefined);
  } finally { await env.cleanup(); }
});

test('native restoration failure retains the recovery fence and is never retried within the failed run', async () => {
  const env = await fixture(async () => { env.setApplyFailure(); env.setRestoreFailure(); return nativeDecision(); }, {}, {});
  try {
    const started = await env.manager.start('alice', env.experiment.id, '原生恢复失败必须人工恢复', 2); const final = await env.wait(started.id);
    assert.equal(final.status, 'failed'); assert.equal(final.stopReason, 'restoration_unconfirmed'); assert.ok(final.restorationError);
    assert.equal(env.calls.filter(call => call === 'restore_tuning').length, 1);
    const before = env.calls.length;
    await assert.rejects(env.manager.start('alice', env.experiment.id, '禁止继续', 1), error => error instanceof Error && 'code' in error && error.code === 'vision_ai_debug_recovery_required');
    assert.equal(env.calls.length, before);
  } finally { await env.cleanup(); }
});

test('large PNG capture archives exact source bytes and sends only a bounded, source-bound model preview', async () => {
  const width = 1920; const height = 1080;
  const pixels = Buffer.alloc((width * 3 + 1) * height); let state = 19260817;
  for (let row = 0; row < height; row++) for (let col = 0; col < width * 3; col++) {
    state = Math.imul(state, 1664525) + 1013904223 | 0;
    pixels[row * (width * 3 + 1) + col + 1] = state >>> 24;
  }
  const chunk = (name: string, data: Buffer) => { const size = Buffer.alloc(4); size.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(name), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(visionCrc32(body)); return Buffer.concat([size, body, crc]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const original = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
  assert.ok(original.length > 1024 * 1024);
  let modelCalls = 0;
  const env = await fixture(async input => {
    modelCalls++;
    for (const image of [input.originalImage, input.bestImage!, input.currentImage]) {
      const bytes = Buffer.from(image.contentBase64, 'base64');
      assert.ok(bytes.length <= 1024 * 1024); assert.equal(digest(bytes), image.provenance?.sha256);
      assert.equal(image.provenance?.sourceSha256, digest(original));
      assert.equal(image.provenance?.sourceWidth, width); assert.equal(image.provenance?.sourceHeight, height);
      assert.ok(image.provenance!.width <= 1280); assert.ok(image.provenance!.height <= 720);
    }
    return decision('keep');
  }, {}, undefined, original);
  try {
    const started = await env.manager.start('alice', env.experiment.id, '原图归档与模型缩图分开', 1); const final = await env.wait(started.id);
    assert.equal(final.status, 'completed'); assert.equal(modelCalls, 1);
    const saved = await env.service.readCameraFrame('alice', env.experiment.id, final.original!.frameId!);
    assert.deepEqual(saved.data, original); assert.equal(saved.frame.width, width); assert.equal(saved.frame.hash, digest(original));
    assert.equal(final.iterations[0].before.modelPreview?.sourceSha256, saved.frame.hash);
    assert.equal(final.final?.streamVerification, 'verified');
  } finally { await env.cleanup(); }
});


test('insufficient archive capacity refuses AI start before any camera call or model decision', async () => {
  let plans = 0;
  const env = await fixture(async () => { plans++; return decision('stop'); }, {}, undefined, undefined, 1024 * 1024);
  try {
    await assert.rejects(env.manager.start('alice', env.experiment.id, '改善文字对比', 2), (error: any) => error.code === 'vision_ai_debug_archive_capacity');
    assert.deepEqual(env.calls, []);
    assert.equal(plans, 0);
    assert.deepEqual(await env.manager.list('alice', env.experiment.id), []);
  } finally { await env.cleanup(); }
});


test('a cold native AI run establishes the declared preview before accepting a restorable original', async () => {
  const env = await fixture(async () => decision('stop'), {}, { coldStart: true });
  try {
    const initial = await env.manager.start('alice', env.experiment.id, 'Cold native fixture only', 1);
    const run = await env.wait(initial.id);
    assert.equal(run.status, 'completed', JSON.stringify({ error: run.error, restorationError: run.restorationError, operations: run.operations.map(op => ({ id: op.operationId, error: op.error })) }));
    assert.deepEqual(env.calls.slice(0, 5), ['probe', 'preview_start', 'probe', 'controls_get', 'capture_frame']);
    assert.equal(env.calls.filter(op => op === 'preview_start').length, 1);
    assert.equal(run.final?.restored, true);
    assert.equal(run.final?.streamVerification, 'verified');
  } finally { await env.cleanup(); }
});

test('a cold native AI run does not start a stream over an unconfirmed recovery journal', async () => {
  const env = await fixture(async () => { throw new Error('model_must_not_run'); }, { writeOutcome: 'unconfirmed' }, { coldStart: true });
  try {
    const initial = await env.manager.start('alice', env.experiment.id, 'Recovery guard fixture only', 1);
    const run = await env.wait(initial.id);
    assert.equal(run.status, 'failed');
    assert.equal(run.error, 'isp_write_unconfirmed_restore_required');
    assert.equal(env.calls.includes('preview_start'), false);
    assert.equal(env.calls.includes('apply_tuning'), false);
  } finally { await env.cleanup(); }
});

test('AI can execute in a long-lived experiment and keep its original device receipts', async () => {
  const env = await fixture(async () => decision('stop'));
  try {
    for (let i = 0; i < 132; ++i) await env.service.recordDeviceRun('alice', env.experiment.id, {
      operation: 'probe', adapterId: env.profile.id, sensorModel: env.profile.sensorModel, board: env.profile.board,
      sdkVersion: env.profile.sdkVersion, status: 'completed', evidence: {},
    });
    const before = await env.service.getExperiment('alice', env.experiment.id);
    const initial = await env.manager.start('alice', env.experiment.id, 'Ledger preflight fixture only', 1);
    const run = await env.wait(initial.id);
    assert.equal(run.status,'completed');
    assert.equal(run.final?.restored,true);
    assert.equal(env.controls.gamma.value,100);
    const experiment=await env.service.getExperiment('alice',env.experiment.id);
    assert.ok(experiment.deviceRuns.length > 132);
    assert.deepEqual(experiment.deviceRuns.slice(0,132),before.deviceRuns);
  } finally { await env.cleanup(); }
});

test('native AI switches a qualified mode, refreshes only its numeric scope, then applies and restores a full snapshot',async()=>{
 let count=0;const env=await fixture(async input=>{
  count++;assert.equal(input.nativeModeControlsAllowed,true);
  if(count===1){assert.ok(!input.tuning!.rules.some(rule=>rule.path==='/modules/cproc/manual_attr.contrast'));return {...decision('adjust'),values:{autoColorProcessing:false}};}
  if(count===2){assert.equal(input.controls.autoColorProcessing.value,false);assert.ok(input.tuning!.rules.some(rule=>rule.path==='/modules/cproc/manual_attr.contrast'));assert.equal((input.history[0] as any).requestedValues.autoColorProcessing,false);return {...decision('adjust'),patches:[{path:'/modules/cproc/manual_attr.contrast',value:1.05,reason:'Explicit protocol fixture after qualified mode refresh'}]};}
  assert.equal((input.tuning!.config.modules as any).cproc['manual_attr.contrast'],Math.fround(1.05));return decision('stop');
 },{},{controlModes:true});
 try{const run=await env.manager.start('alice',env.experiment.id,'真实模式阶段与独立新帧协议fixture',2);const result=await env.wait(run.id);
  assert.equal(result.status,'completed',JSON.stringify({error:result.error,phase:result.failurePhase,operations:result.operations.map(item=>({operation:item.operationId,status:item.status,error:item.error}))}));assert.equal(result.adjustmentCount,2);assert.equal(count,3);
  assert.equal(env.calls.filter(x=>x==='controls_set').length,1);assert.equal(env.calls.filter(x=>x==='apply_tuning').length,1);
  assert.equal(result.iterations[0].readbackHash,result.iterations[0].after?.tuningHash);assert.equal(result.iterations[1].readbackHash,result.iterations[1].after?.tuningHash);
  assert.ok(env.calls.includes('tuning_get'));assert.equal(result.original!.tuning.snapshotId,'private-fixture-snapshot');assert.equal((env.appliedTunings[0] as any).snapshotId,'private-fixture-mode-snapshot-1');
  assert.equal(result.final?.restored,true);assert.equal(result.final?.streamVerification,'verified');assert.equal(env.controls.autoColorProcessing.value,true);
  assert.equal((result.original!.tuning.modules as any).cproc.mode,0);assert.ok(!result.original!.rules?.some(rule=>rule.path==='/modules/cproc/manual_attr.contrast'));
 }finally{await env.cleanup();}
});
for (const gammaBandDrift of [false, true]) {
  test('native mode refresh checks Gamma policy independently of the bound snapshot ID: ' + gammaBandDrift, async () => {
    const bindings: string[] = [];
    const env = await fixture(async input => {
      const transform = input.tuning?.rules.find(rule => rule.transform)?.transform;
      assert.ok(transform);
      assert.equal(transform.snapshotId, input.tuning?.config.snapshotId);
      bindings.push(transform.snapshotId);
      return bindings.length === 1 ? decision('adjust', false, { autoColorProcessing: false }) : decision('stop');
    }, {}, { controlModes: true, reboundGamma: true, gammaBandDrift });
    try {
      const started = await env.manager.start('alice', env.experiment.id, 'Mode refresh Gamma binding fixture', 1);
      const result = await env.wait(started.id);
      assert.equal(result.status, gammaBandDrift ? 'failed' : 'completed');
      assert.equal(result.error, gammaBandDrift ? 'vision_ai_debug_snapshot_changed' : undefined);
      assert.equal(result.adjustmentCount, gammaBandDrift ? 0 : 1);
      assert.equal(new Set(bindings).size, gammaBandDrift ? 1 : 2);
      assert.equal(result.final?.restored, true);
      assert.equal(result.final?.streamVerification, 'verified');
    } finally { await env.cleanup(); }
  });
}

for (const unrelatedChangeAfterMode of [false, true]) {
  test('updated Gamma survives exposure mode refresh without rebasing the run strength: ' + unrelatedChangeAfterMode, async () => {
    const path = '/modules/gamma/auto_attr.curve';
    const switchTo = '/modules/exposure/manual_attr.exp_time';
    const patch = (path: string, value: number, reason: string): VisionAiDebugDecision => ({
      ...decision('adjust'), patches: [{ path, value, reason }],
    });
    let calls = 0;
    let initialCurve: number[] | undefined;
    const env = await fixture(async input => {
      calls++;
      const tuning = input.tuning!;
      const gammaRule = tuning.rules.find(rule => rule.path === path)!;
      const gamma = gammaRule.transform!;
      initialCurve ??= gamma.sourceCurve;
      assert.deepEqual(gamma.sourceCurve, initialCurve);
      assert.equal(gamma.snapshotId, tuning.config.snapshotId);
      const strength = visionRuleCurrent(tuning.config, gammaRule);
      if (calls === 1) return patch(path, .05, 'Apply the first Gamma band adjustment');
      if (calls === 2) {
        assert.equal(strength, .05);
        return decision('adjust', false, { autoExposure: false });
      }
      if (calls === 3) {
        assert.equal(strength, .05);
        assert.equal(input.controls.autoExposure.value, false);
        assert.ok(tuning.rules.some(rule => rule.path === switchTo));
        return patch(switchTo, .0185, 'Use the freshly qualified shutter control');
      }
      if (calls === 4) {
        assert.equal(strength, .05);
        assert.equal(input.controls.exposureUs.value, Math.fround(.0185) * 1e6);
        return patch(path, .8, 'Generate the maximum allowed curve from the original source');
      }
      assert.equal(strength, .8);
      const gammaModule = (tuning.config.modules as Record<string, Record<string, unknown>>).gamma;
      assert.deepEqual((gammaModule['auto_attr.curve'] as number[]).slice(0, 64), gammaBandCurve(gamma, .8));
      if (calls === 5) return decision('adjust', true, { autoExposure: true });
      assert.equal(input.controls.autoExposure.value, true);
      return decision('restore', true);
    }, {}, { reboundGamma: true, exposureMode: true, unrelatedChangeAfterMode });
    try {
      const started = await env.manager.start('alice', env.experiment.id, 'Gamma and exposure snapshot refresh fixture', 5);
      const result = await env.wait(started.id);
      assert.equal(result.status, unrelatedChangeAfterMode ? 'failed' : 'completed', result.error);
      assert.equal(result.error, unrelatedChangeAfterMode ? 'vision_ai_debug_snapshot_changed' : undefined);
      assert.equal(result.adjustmentCount, unrelatedChangeAfterMode ? 1 : 5);
      assert.equal(calls, unrelatedChangeAfterMode ? 2 : 6);
      assert.equal(env.calls.filter(operation => operation === 'tuning_get').length, unrelatedChangeAfterMode ? 1 : 2);
      assert.equal(env.calls.filter(operation => operation === 'tuning_export').length, unrelatedChangeAfterMode ? 0 : 2);
      assert.equal(result.iterations[1].readbackHash, result.iterations[1].after?.tuningHash);
      assert.equal(result.final?.restored, true);
      assert.equal(result.final?.hash, result.original?.hash);
      assert.equal(result.final?.streamVerification, 'verified');
    } finally {
      await env.cleanup();
    }
  });
}

for(const fault of [{modeWritable:false},{wrongNativeMode:true},{rulesDriftAfterMode:true},{modeWriteFailure:true},{unrelatedChangeAfterMode:true}])test('native mode qualification/failure cannot hide a mismatched snapshot or rule drift: '+JSON.stringify(fault),async()=>{
 const env=await fixture(async()=>({...decision('adjust'),values:{autoColorProcessing:false}}),{},{controlModes:true,...fault});
 try{const run=await env.manager.start('alice',env.experiment.id,'合格模式失败保护fixture',1);const result=await env.wait(run.id);assert.equal(result.status,'failed');assert.equal(env.calls.includes('apply_tuning'),false);assert.equal(result.final?.restored,true);assert.equal(result.final?.streamVerification,'verified');assert.equal(env.controls.autoColorProcessing.value,true);if(fault.modeWritable===false)assert.equal(env.calls.includes('controls_set'),false);else assert.equal(env.calls.filter(x=>x==='controls_set').length,1);
 }finally{await env.cleanup();}
});
const invalidNativeModeValues:Array<Record<string,number|boolean>>=[{autoColorProcessing:false,contrast:1.2},{autoColorProcessing:0},{imaginaryMode:false}];
for(const values of invalidNativeModeValues)test('native mode actions refuse numeric or invented control writes before SDK execution: '+JSON.stringify(values),async()=>{
 const env=await fixture(async()=>({...decision('adjust'),values}),{},{controlModes:true});
 try{const started=await env.manager.start('alice',env.experiment.id,'禁止模式与数值混写fixture',1);const result=await env.wait(started.id);assert.equal(result.status,'failed');assert.equal(env.calls.includes('controls_set'),false);assert.equal(env.calls.includes('apply_tuning'),false);assert.equal(result.final?.restored,true);}finally{await env.cleanup();}
});
test('cancel after an actual native mode transition restores the initial mode and confirms a terminal frame',async()=>{
 let count=0;let reached!:()=>void;const waiting=new Promise<void>(resolve=>{reached=resolve;});let timer:ReturnType<typeof setTimeout>|undefined;let id:string|undefined;
 const env=await fixture(async input=>{if(++count===1)return {...decision('adjust'),values:{autoColorProcessing:false}};reached();return new Promise((_resolve,reject)=>input.signal!.addEventListener('abort',()=>reject(new Error('vision_ai_debug_canceled')),{once:true}));},{},{controlModes:true});
 try{const started=await env.manager.start('alice',env.experiment.id,'原生模式切换后取消fixture',2);id=started.id;await Promise.race([waiting,new Promise((_resolve,reject)=>{timer=setTimeout(()=>reject(new Error('mode fixture did not reach the second model call')),5000);})]);if(timer)clearTimeout(timer);assert.equal(env.controls.autoColorProcessing.value,false);await env.manager.cancel('alice',env.experiment.id,id);const result=await env.wait(id);assert.equal(result.status,'canceled');assert.equal(result.final?.restored,true);assert.equal(result.final?.streamVerification,'verified');assert.equal(env.controls.autoColorProcessing.value,true);assert.equal(env.calls.filter(x=>x==='controls_set').length,1);assert.equal(env.calls.includes('apply_tuning'),false);
 }finally{if(timer)clearTimeout(timer);if(id){await env.manager.cancel('alice',env.experiment.id,id);await env.wait(id);}await env.cleanup();}
});

test('the admitted six-round run can verify every improved best and retain its final restore after consuming the normal history allowance',async()=>{
 const env=await fixture(async input=>input.assessmentOnly?decision('stop',true):decision('adjust',true,{gamma:100+10*input.round}),{},undefined,undefined,512*1024*1024);
 try {
  for(let i=0;i<114;i++)await env.service.recordDeviceRun('alice',env.experiment.id,{operation:'probe',adapterId:env.profile.id,board:env.profile.board,sensorModel:env.profile.sensorModel,sdkVersion:env.profile.sdkVersion,status:'completed',evidence:{}});
  const initial=await env.manager.start('alice',env.experiment.id,'All six rounds and best snapshots, explicit fixture only',6);const result=await env.wait(initial.id);
  assert.equal(result.status,'completed');assert.equal(result.adjustmentCount,6);assert.equal(result.final?.streamVerification,'verified');
  assert.equal(env.calls.filter(c=>c==='controls_set').length,6);assert.equal(env.calls.filter(c=>c==='probe').length,8);assert.equal(env.calls.filter(c=>c==='restore_tuning').length,1);
  const exp=await env.service.getExperiment('alice',env.experiment.id);assert.equal(exp.deviceRuns.length,129);assert.equal(exp.cameraFrames.length,8);
  assert.equal(exp.deviceRuns.at(-1)?.operation,'restore_tuning');assert.equal(exp.deviceRuns.at(-1)?.status,'completed');
 } finally {await env.cleanup();}
});

test('terminal AI debug runs emit a perception diagnosis receipt and sink failures stay isolated', async () => {
  const receipts: Array<{ owner: string; experimentId: string; status: string; goalSatisfied?: boolean }> = [];
  const env = await fixture(async () => decision('keep'), {}, undefined, undefined, undefined, async (owner, experimentId, run) => {
    receipts.push({ owner, experimentId, status: run.status, goalSatisfied: run.goalSatisfied });
  });
  try {
    const started = await env.manager.start('alice', env.experiment.id, '感知诊断回执', 1);
    const final = await env.wait(started.id);
    assert.equal(final.status, 'completed');
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0]!.owner, 'alice');
    assert.equal(receipts[0]!.experimentId, env.experiment.id);
    assert.equal(receipts[0]!.status, 'completed');
    assert.equal(typeof receipts[0]!.goalSatisfied, 'boolean');
  } finally {
    await env.cleanup();
  }

  const failing = await fixture(async () => decision('keep'), {}, undefined, undefined, undefined, () => {
    throw new Error('ledger unavailable');
  });
  try {
    const started = await failing.manager.start('alice', failing.experiment.id, '回执失败不影响调试', 1);
    const final = await failing.wait(started.id);
    assert.equal(final.status, 'completed');
    assert.equal(final.final?.restored, true);
  } finally {
    await failing.cleanup();
  }
});
