import test from 'node:test';
import assert from 'node:assert/strict';
import { applyVisionIspPatches, validateVisionBaseline, validateVisionIspPatches, visionRuleCurrent, type VisionNumericRule } from './vision-workshop-model.js';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { VisionAiDebugManager } from './vision-workshop-ai-debug.js';
import { VisionDeviceRegistry } from './vision-workshop-device.js';
import { VisionWorkshopService } from './vision-workshop-service.js';
import { visionCrc32 } from './vision-workshop-export.js';
function fixture() {
  const curve = Array.from({ length: 64 }, (_, i) => Math.round(92 + 931 * i / 63));
  const gain = [1, 2, ...Array(18).fill(0)];
  const tuning = { kind: 'x5-hbn-isp-v2', snapshotId: 'a'.repeat(32), layoutHash: 'b'.repeat(64), modules: { gamma: { mode: 0, 'auto_attr.auto_level': 2, 'auto_attr.gain': gain, 'auto_attr.curve': [...curve, ...curve, ...Array(1152).fill(0)], 'manual_attr.standard': 0 }, cproc: { mode: 1, contrast: 1 } } };
  const rule: VisionNumericRule = { path: '/modules/gamma/auto_attr.curve', label: 'Declared Gamma band strength', min: 0, max: .95, step: .05, transform: { kind: 'x5-common-auto-gamma-band-v1', lower: 160, upper: 552, activeRows: 2, sourceCurve: [...curve], gainGrid: [...gain], snapshotId: tuning.snapshotId, layoutHash: tuning.layoutHash } };
  return { tuning, rule };
}
const patch = (rule: VisionNumericRule, value: number) => [{ path: rule.path, value, reason: 'Explicit bounded transform fixture, no image quality assertion' }];
test('a derived strength becomes a full active table, retaining endpoint/grid/inactive bytes and immutable input', () => {
  const { tuning, rule } = fixture(), before = structuredClone(tuning);
  const out = applyVisionIspPatches(tuning, [rule], patch(rule, .8)) as typeof tuning;
  assert.equal(visionRuleCurrent(tuning, rule), 0); assert.equal(visionRuleCurrent(out, rule), .8);
  const old = tuning.modules.gamma['auto_attr.curve'], next = out.modules.gamma['auto_attr.curve'];
  assert.equal(next.length, 1280); assert.notDeepEqual(next.slice(0, 64), old.slice(0, 64)); assert.deepEqual(next.slice(0, 64), next.slice(64, 128));
  assert.deepEqual(next.slice(128), old.slice(128)); assert.equal(next[0], old[0]); assert.equal(next[63], 1023); assert.deepEqual(out.modules.gamma['auto_attr.gain'], tuning.modules.gamma['auto_attr.gain']);
  for (let i = 0; i < 64; i++) if (old[i] <= 160 || old[i] >= 552) assert.equal(next[i], old[i]);
  assert.deepEqual(out.modules.cproc, before.modules.cproc); assert.deepEqual(tuning, before);
});
test('strength refers to the bound original, rather than repeatedly composing against the last candidate', () => {
  const { tuning, rule } = fixture(); const first = applyVisionIspPatches(tuning, [rule], patch(rule, .8));
  assert.deepEqual(applyVisionIspPatches(first, [rule], patch(rule, .4)), applyVisionIspPatches(tuning, [rule], patch(rule, .4)));
  assert.deepEqual(applyVisionIspPatches(first, [rule], patch(rule, 0)), tuning);
});
test('baseline metadata is copied and SDK precision cannot be attached to the derived scalar', () => {
  const { tuning, rule } = fixture(), baseline = validateVisionBaseline(tuning, [rule]);
  assert.notEqual(baseline.rules[0].transform, rule.transform); assert.notEqual(baseline.rules[0].transform!.sourceCurve, rule.transform!.sourceCurve);
  assert.throws(() => validateVisionBaseline(tuning, [{ ...rule, precision: 'float32' }]), /baseline_invalid/);
  assert.equal(validateVisionIspPatches(tuning, [rule], patch(rule, .6000000000000001))[0].value, .6);
});
test('the transform refuses stale source identity, unknown shapes, different ISO rows or a foreign curve family', () => {
  for (const mutate of [
    (t: any) => { t.snapshotId = 'c'.repeat(32); }, (t: any) => { t.layoutHash = 'c'.repeat(64); },
    (t: any) => { t.modules.gamma.mode = 1; }, (t: any) => { t.modules.gamma['auto_attr.gain'][1] = 3; },
    (t: any) => { t.modules.gamma['auto_attr.curve'].pop(); }, (t: any) => { t.modules.gamma['auto_attr.curve'][64]++; },
    (t: any) => { t.modules.gamma['auto_attr.curve'][0]++; t.modules.gamma['auto_attr.curve'][64]++; },
  ]) { const { tuning, rule } = fixture(); mutate(tuning); assert.throws(() => validateVisionBaseline(tuning, [rule]), /baseline_invalid/); }
});
test('unknown transforms, unlimited grids, endpoint-moving bands and invalid numeric proposals are refused', () => {
  const { tuning, rule } = fixture();
  for (const change of [{ transform: { ...rule.transform, kind: 'arbitrary-code' } }, { transform: { ...rule.transform, lower: 0 } }, { transform: { ...rule.transform, ignored: 1 } }, { max: 1 }, { step: .00001 }]) {
    assert.throws(() => validateVisionBaseline(tuning, [{ ...rule, ...change }]), /baseline_invalid/);
  }
  for (const value of [-.05, 1, .83, Infinity, NaN]) assert.throws(() => validateVisionIspPatches(tuning, [rule], patch(rule, value)), /patch_invalid/);
  assert.throws(() => validateVisionBaseline(tuning, [{ ...rule, transform: undefined }]), /baseline_invalid/);
});
test('no numeric child or parent rule can overwrite part of a declared table transformation', () => {
  const { tuning, rule } = fixture();
  assert.throws(() => validateVisionBaseline(tuning, [rule, { path: rule.path + '/2', label: 'Unqualified child', min: 0, max: 1023 }]), /baseline_invalid/);
});

test('AI executor writes a complete Gamma table, captures independently hashed state and restores the original', async () => {
  const { tuning: original, rule } = fixture(); let current = structuredClone(original), rounds = 0, captures = 0;
  const dir = await mkdtemp(join(tmpdir(), 'gamma-executor-fixture-'));
  const service = new VisionWorkshopService({ dataDir: dir });
  const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const writes: unknown[] = [];
  const chunk = (name: string, data: Buffer) => { const length = Buffer.alloc(4); length.writeUInt32BE(data.length); const payload = Buffer.concat([Buffer.from(name), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(visionCrc32(payload)); return Buffer.concat([length, payload, crc]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(2); header.writeUInt32BE(2, 4); header[8] = 8; header[9] = 2;
  const bytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 50, 60, 70, 80, 90, 100, 0, 110, 120, 130, 140, 150, 160]))), chunk('IEND', Buffer.alloc(0))]);
  const profile = { id: 'gamma-fixture', label: 'Explicit software fixture', board: 'Fixture X5', sensorModel: 'Fixture IMX415', sdkVersion: 'fixture', cameraInterface: 'fixture', cameraMode: 'fixture', operations: ['probe', 'controls_get', 'capture_frame', 'apply_tuning', 'restore_tuning', 'tuning_export'] as const };
  const devices = new VisionDeviceRegistry([{ profile: { ...profile, operations: [...profile.operations] }, execute: async (operation, _context, inputs) => {
    if (operation === 'probe') return { facts: { fixture: true, rawAvailable: false }, baseline: { config: current, rules: [rule] } };
    if (operation === 'tuning_export') return { readbackHash: hash(structuredClone(current)), baseline: { config: structuredClone(current), rules: [rule] } };
    if (operation === 'controls_get') return { controls: {} };
    if (operation === 'apply_tuning' || operation === 'restore_tuning') {
      assert.equal(inputs.tuningHash, hash(inputs.tuning)); current = structuredClone(inputs.tuning) as typeof current; writes.push(structuredClone(current));
      return { appliedHash: inputs.tuningHash, readbackHash: hash(structuredClone(current)) };
    }
    captures++;
    return { filename: 'explicit-fixture.png', mimeType: 'image/png', contentBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex'), controls: {}, tuningHash: hash(structuredClone(current)), capturedAt: new Date().toISOString() };
  } }]);
  const manager = new VisionAiDebugManager(service, devices, async input => {
    rounds++;
    if (rounds > 1) assert.equal(visionRuleCurrent(input.tuning!.config, rule), .8);
    return { source: 'model', model: 'explicit-software-fixture', modelInput: 'camera_images_controls_and_history', action: rounds === 1 ? 'adjust' : 'stop',
      ...(rounds === 1 ? { patches: patch(rule, .8) } : {}), notes: 'Protocol fixture, no real model or hardware quality evidence',
      assessment: { improved: false, sceneUsable: true, goalSatisfied: false, issue: 'blur', reason: 'Fixture does not grant visual improvement' }, done: rounds > 1 };
  });
  try {
    const experiment = await service.createExperiment('alice', { title: 'Gamma executor fixture', goal: 'Protocol only', targetId: profile.id, board: profile.board, sensorModel: profile.sensorModel, sdkVersion: profile.sdkVersion, cameraInterface: profile.cameraInterface, cameraMode: profile.cameraMode });
    const started = await manager.start('alice', experiment.id, 'Protocol only', 2);
    let run = started;
    for (let i = 0; i < 400 && ['queued', 'running'].includes(run.status); i++) { await new Promise(resolve => setTimeout(resolve, 10)); run = await manager.get('alice', experiment.id, started.id); }
    assert.equal(run.status, 'completed'); assert.equal(run.adjustmentCount, 1); assert.equal(run.goalSatisfied, false);
    assert.deepEqual(writes[0], applyVisionIspPatches(original, [rule], patch(rule, .8)));
    assert.deepEqual(current, original); assert.equal(run.final?.restored, true); assert.equal(run.final?.streamVerification, 'verified'); assert.ok(captures >= 3);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
