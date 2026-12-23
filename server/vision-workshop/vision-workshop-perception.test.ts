import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildVisionPerceptionDiagnosis, type VisionPerceptionRun } from './vision-workshop-perception.js';
import { createRobotEpisodeService } from '../monitoring/robot-episode-service.js';

const hash = 'a'.repeat(64);
const baseRun = (overrides: Partial<VisionPerceptionRun> = {}): VisionPerceptionRun => ({
  id: '3f0f8f9a-6c1b-4b58-9f7d-2f6a0f5c9b11',
  status: 'completed',
  adjustmentCount: 2,
  goalSatisfied: true,
  createdAt: '2026-12-22T10:00:00.000Z',
  updatedAt: '2026-12-22T10:00:05.000Z',
  completedAt: '2026-12-22T10:00:05.000Z',
  iterations: [
    {
      index: 1,
      model: 'explicit-visual-fixture',
      before: {
        frameId: 'frame-0',
        frameHash: 'b'.repeat(64),
        statistics: { meanLuma: 0.2, nearWhiteRatio: 0.02, nearBlackRatio: 0.6 },
      },
      after: {
        frameId: 'frame-1',
        frameHash: hash,
        statistics: { meanLuma: 0.55, stdLuma: 0.2, nearWhiteRatio: 0.04, nearBlackRatio: 0.1, edgeGradientMean: 12.345678 },
      },
    },
  ],
  original: { frameId: 'frame-0', frameHash: 'b'.repeat(64), assessment: { sceneUsable: true, issue: 'exposure' } },
  best: { frameId: 'frame-1', frameHash: hash, iteration: 1, assessment: { sceneUsable: true, issue: 'acceptable', goalSatisfied: true } },
  ...overrides,
});

test('vision perception receipt maps terminal runs to closed verdicts and bounded fields', () => {
  assert.equal(buildVisionPerceptionDiagnosis('exp-1', baseRun({ status: 'queued' })), null);
  assert.equal(buildVisionPerceptionDiagnosis('exp-1', baseRun({ status: 'running' })), null);

  const healthy = buildVisionPerceptionDiagnosis('exp-1', baseRun());
  assert.ok(healthy);
  assert.equal(healthy.diagnosisId, 'vision:3f0f8f9a-6c1b-4b58-9f7d-2f6a0f5c9b11');
  assert.equal(healthy.source, 'vision_workshop');
  assert.equal(healthy.experimentId, 'exp-1');
  assert.equal(healthy.runId, '3f0f8f9a-6c1b-4b58-9f7d-2f6a0f5c9b11');
  assert.equal(healthy.verdict, 'healthy');
  assert.equal(healthy.frameId, 'frame-1');
  assert.equal(healthy.frameHash, hash);
  assert.equal(healthy.qualityFlags, undefined);
  assert.equal(healthy.model, 'explicit-visual-fixture');
  assert.equal(healthy.adjustments, 2);
  assert.equal(healthy.goalSatisfied, true);
  assert.equal(healthy.metrics!.meanLuma, 0.55);
  assert.equal(healthy.metrics!.edgeGradientMean, 12.3457);
  assert.equal(healthy.metrics!.iterations, 1);
  assert.equal(healthy.startedAt, '2026-12-22T10:00:00.000Z');
  assert.equal(healthy.endedAt, '2026-12-22T10:00:05.000Z');

  const degraded = buildVisionPerceptionDiagnosis('exp-1', baseRun({
    goalSatisfied: false,
    best: { frameId: 'frame-1', frameHash: hash, assessment: { sceneUsable: true, issue: 'exposure', goalSatisfied: false } },
    iterations: [
      {
        index: 1,
        model: 'model-a',
        after: { frameId: 'frame-1', frameHash: hash, statistics: { nearWhiteRatio: 0.4, nearBlackRatio: 0.05 } },
      },
    ],
  }));
  assert.ok(degraded);
  assert.equal(degraded.verdict, 'perception_degraded');
  assert.deepEqual(degraded.qualityFlags, ['overexposed']);
  assert.equal(degraded.model, 'model-a');

  const occlusion = buildVisionPerceptionDiagnosis('exp-1', baseRun({
    goalSatisfied: false,
    best: { frameId: 'frame-1', frameHash: hash, assessment: { sceneUsable: false, issue: 'scene' } },
  }));
  assert.ok(occlusion);
  assert.equal(occlusion.verdict, 'occlusion');
  assert.deepEqual(occlusion.qualityFlags, ['occlusion']);

  const failed = buildVisionPerceptionDiagnosis('exp-1', baseRun({
    status: 'failed',
    goalSatisfied: false,
    failurePhase: 'capture',
    completedAt: undefined,
    updatedAt: '2026-12-22T10:00:03.000Z',
    best: undefined,
  }));
  assert.ok(failed);
  assert.equal(failed.verdict, 'inconclusive');
  assert.equal(failed.failurePhase, 'capture');
  assert.equal(failed.frameId, 'frame-0');
  assert.equal(failed.endedAt, '2026-12-22T10:00:03.000Z');

  const canceled = buildVisionPerceptionDiagnosis('exp-1', baseRun({ status: 'canceled', goalSatisfied: false, failurePhase: undefined }));
  assert.ok(canceled);
  assert.equal(canceled.verdict, 'inconclusive');
  assert.equal(canceled.failurePhase, undefined);

  // Oversized/unsafe ids are bounded to the ledger contract.
  const longRun = buildVisionPerceptionDiagnosis('x'.repeat(200), baseRun({ id: 'bad id/' + 'z'.repeat(200) }));
  assert.ok(longRun);
  assert.match(longRun.diagnosisId, /^vision:[A-Za-z0-9][A-Za-z0-9_.:-]{0,120}$/);
  assert.ok(longRun.diagnosisId.length <= 128);
  assert.equal(longRun.experimentId, undefined);
  assert.equal(longRun.runId, undefined);

  // Timestamps before run start are clamped rather than producing an invalid range.
  const clamped = buildVisionPerceptionDiagnosis('exp-1', baseRun({
    completedAt: '2026-12-21T00:00:00.000Z', updatedAt: '2026-12-21T00:00:00.000Z',
  }));
  assert.ok(clamped);
  assert.equal(clamped.startedAt, clamped.endedAt);
});

test('vision perception receipts are accepted by the robot episode ledger idempotently', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'd-obs-vision-receipt-'));
  try {
    const service = createRobotEpisodeService({ stateDir: directory });
    const input = buildVisionPerceptionDiagnosis('exp-1', baseRun({
      goalSatisfied: false,
      best: { frameId: 'frame-1', frameHash: hash, assessment: { sceneUsable: true, issue: 'blur' } },
    }))!;
    const created = await service.ingestPerceptionDiagnosis('sso:alice', input);
    assert.equal(created.created, true);
    assert.equal(created.diagnosis.source, 'vision_workshop');
    assert.equal(created.diagnosis.failureType, 'perception_degraded');
    assert.equal(created.diagnosis.failureDomain, 'perception_input');
    assert.equal(created.diagnosis.failureLayer, 'policy');
    assert.deepEqual(created.diagnosis.qualityFlags, ['defocus']);
    const replay = await service.ingestPerceptionDiagnosis('sso:alice', input);
    assert.equal(replay.created, false);
    const listed = await service.listPerceptionDiagnoses('sso:alice', { experimentId: 'exp-1' });
    assert.equal(listed.diagnoses.length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
