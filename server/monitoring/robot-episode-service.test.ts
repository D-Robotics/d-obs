import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  RobotEpisodeError,
  createRobotEpisodeService,
  effectiveFailureDomain,
  effectiveFailureType,
  type RobotEpisodeService,
} from './robot-episode-service.js';
import { ROBOT_EPISODE_LIMITS } from '../../shared/robot-episode.js';

let directory: string;
let service: RobotEpisodeService;

const OWNER = 'sso:alice';

const skill = (overrides: Record<string, unknown> = {}) => ({
  skillId: 'pick_place',
  version: '1.2.0',
  displayName: '抓取放置',
  parameters: {
    target_pose: { type: 'object', required: true, description: '目标位姿（契约级标识，非原始坐标流）' },
    speed_scale: { type: 'number', required: false, minimum: 0.1, maximum: 1 },
  },
  preconditions: ['相机已标定', '夹爪空载'],
  errorCodes: [
    { code: 'E_GRASP_EMPTY', description: '夹爪未夹到物体', retryable: true },
    { code: 'E_FORCE_LIMIT', description: '接触力超过限位', retryable: false },
  ],
  timeoutMs: 30_000,
  retry: { maxAttempts: 2, backoffMs: 500, idempotent: false },
  safety: { approval: 'operator', emergencyStop: true, limits: { maxLinearSpeedMps: 0.25, maxForceN: 20 } },
  ...overrides,
});

const receipt = (overrides: Record<string, unknown> = {}) => ({
  episodeId: 'ep-0001',
  taskId: 'task-42',
  robotId: 'robot-arm-01',
  skillId: 'pick_place',
  skillVersion: '1.2.0',
  policyVersion: 'policy-v3',
  environment: 'real',
  scenarioKey: 'tabletop-red-cube',
  startedAt: '2026-12-22T10:00:00.000Z',
  endedAt: '2026-12-22T10:00:04.000Z',
  status: 'failed',
  failureType: 'grasp_failed',
  recoveryCount: 1,
  attempts: 2,
  params: { speed_scale: 0.5, target_pose: 'slot_a' },
  assetRefs: [{ assetId: 'asset-1', kind: 'log', sha256: 'a'.repeat(64) }],
  ...overrides,
});

async function expectCode(action: Promise<unknown>, code: string, status: number) {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof RobotEpisodeError);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    return true;
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'd-obs-robot-episode-'));
  service = createRobotEpisodeService({ stateDir: directory });
});

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

test('skill contract registration is versioned, idempotent and rejects conflicting rewrites', async () => {
  const first = await service.registerSkill(OWNER, skill());
  assert.equal(first.created, true);
  assert.equal(first.skill.contentHash.length, 64);
  assert.equal(first.revision, 2);

  const replay = await service.registerSkill(OWNER, skill());
  assert.equal(replay.created, false);
  assert.equal(replay.revision, 2);
  assert.equal(replay.skill.contentHash, first.skill.contentHash);

  await expectCode(
    service.registerSkill(OWNER, skill({ description: 'changed content under same version' })),
    'robot_episode_skill_version_conflict',
    409,
  );

  const next = await service.registerSkill(OWNER, skill({ version: '1.3.0' }));
  assert.equal(next.created, true);
  assert.deepEqual((await service.listSkills(OWNER)).skills.map((item) => item.version), ['1.2.0', '1.3.0']);
});

test('skill contract rejects malformed safety declarations and oversized tables', async () => {
  await expectCode(service.registerSkill(OWNER, skill({ timeoutMs: 0 })), 'robot_episode_invalid_skill_contract', 400);
  await expectCode(
    service.registerSkill(OWNER, skill({ safety: { approval: 'auto', emergencyStop: true } })),
    'robot_episode_invalid_skill_contract',
    400,
  );
  await expectCode(
    service.registerSkill(OWNER, skill({ retry: { maxAttempts: 9, backoffMs: 0, idempotent: true } })),
    'robot_episode_invalid_skill_contract',
    400,
  );
  const tooMany = Object.fromEntries(Array.from({ length: ROBOT_EPISODE_LIMITS.maxParameters + 1 }, (_, i) => [`p${i}`, { type: 'number' }]));
  await expectCode(service.registerSkill(OWNER, skill({ parameters: tooMany })), 'robot_episode_invalid_skill_contract', 400);
});

test('episode receipts require a registered skill version and are idempotent by episodeId', async () => {
  await expectCode(service.ingestEpisode(OWNER, receipt()), 'robot_episode_skill_not_registered', 409);
  await service.registerSkill(OWNER, skill());

  const created = await service.ingestEpisode(OWNER, receipt());
  assert.equal(created.created, true);
  assert.equal(created.episode.durationMs, 4000);
  assert.equal(created.episode.failureType, 'grasp_failed');
  assert.equal(created.episode.failureDomain, 'model_decision');
  assert.equal(created.episode.confirmedFailureType, null);

  const replay = await service.ingestEpisode(OWNER, receipt());
  assert.equal(replay.created, false);
  assert.equal(replay.revision, created.revision);
  assert.deepEqual(replay.episode, created.episode);

  await expectCode(
    service.ingestEpisode(OWNER, receipt({ status: 'succeeded', failureType: undefined })),
    'robot_episode_conflict',
    409,
  );
});

test('episode receipt enforces failure taxonomy, scalar-only params and asset references', async () => {
  await service.registerSkill(OWNER, skill());
  const invalid = [
    receipt({ status: 'succeeded' }), // failureType set on success
    receipt({ failureType: undefined }), // failure without type
    receipt({ endedAt: '2026-12-22T09:59:59.000Z' }), // ended before start
    receipt({ failureType: 'exploded' }), // outside closed taxonomy
    receipt({ params: { nested: { raw: 'payload' } } }), // nested payload
    receipt({ params: { note: 'x'.repeat(201) } }), // oversized parameter value
    receipt({ assetRefs: [{ assetId: 'asset-1', kind: 'raw_sensor_blob' }] }), // unknown asset kind
    receipt({ rawFrameBase64: 'AAAA' }), // unknown field
    receipt({ environment: 'staging' }), // outside sim/real
    receipt({
      params: Object.fromEntries(Array.from({ length: ROBOT_EPISODE_LIMITS.maxParams + 1 }, (_, i) => [`p${i}`, i])),
    }),
  ];
  for (const input of invalid) {
    await expectCode(service.ingestEpisode(OWNER, input), 'robot_episode_invalid_episode_receipt', 400);
  }
  assert.equal((await service.listEpisodes(OWNER)).episodes.length, 0);
});

test('episode ingest accepts a succeeded receipt without failure fields', async () => {
  await service.registerSkill(OWNER, skill());
  const ok = await service.ingestEpisode(OWNER, receipt({
    episodeId: 'ep-ok', status: 'succeeded', failureType: undefined, recoveryCount: 0, attempts: 1,
  }));
  assert.equal(ok.created, true);
  assert.equal(ok.episode.failureType, null);
  assert.equal(ok.episode.failureDomain, null);
  assert.equal(effectiveFailureType(ok.episode), null);
  assert.equal(effectiveFailureDomain(ok.episode), null);
});

test('operator confirmation is single-shot, revision-checked, and never applies to successes', async () => {
  await service.registerSkill(OWNER, skill());
  const failed = await service.ingestEpisode(OWNER, receipt());
  const success = await service.ingestEpisode(OWNER, receipt({
    episodeId: 'ep-ok', status: 'succeeded', failureType: undefined, recoveryCount: 0, attempts: 1,
  }));

  await expectCode(
    service.confirmFailure(OWNER, failed.episode.episodeId, { expectedRevision: 99, failureType: 'perception_degraded' }),
    'robot_episode_stale_revision',
    409,
  );
  await expectCode(
    service.confirmFailure(OWNER, success.episode.episodeId, { expectedRevision: success.revision, failureType: 'occlusion' }),
    'robot_episode_not_a_failure',
    409,
  );
  await expectCode(
    service.confirmFailure(OWNER, 'missing-ep', { expectedRevision: success.revision, failureType: 'occlusion' }),
    'robot_episode_not_found',
    404,
  );

  const confirmed = await service.confirmFailure(OWNER, failed.episode.episodeId, {
    expectedRevision: success.revision,
    failureType: 'occlusion',
  });
  assert.equal(confirmed.episode.failureType, 'grasp_failed'); // reported value preserved
  assert.equal(confirmed.episode.confirmedFailureType, 'occlusion');
  assert.equal(confirmed.episode.confirmedFailureDomain, 'perception_input');
  assert.equal(effectiveFailureType(confirmed.episode), 'occlusion');

  await expectCode(
    service.confirmFailure(OWNER, failed.episode.episodeId, { expectedRevision: confirmed.revision, failureType: 'collision' }),
    'robot_episode_already_confirmed',
    409,
  );

  const override = await service.ingestEpisode(OWNER, receipt({ episodeId: 'ep-0002', failureType: 'grasp_failed' }));
  const overridden = await service.confirmFailure(OWNER, override.episode.episodeId, {
    expectedRevision: override.revision,
    failureType: 'grasp_failed',
    failureDomain: 'perception_input',
  });
  assert.equal(overridden.episode.confirmedFailureDomain, 'perception_input');
});

test('summary reports success rate, confirmed failure mix, recovery, latency and sim/real pairs', async () => {
  await service.registerSkill(OWNER, skill());
  const inputs = [
    receipt({ episodeId: 'sim-1', environment: 'sim', scenarioKey: 'pick-red', status: 'succeeded', failureType: undefined, recoveryCount: 0, attempts: 1, endedAt: '2026-12-22T10:00:02.000Z' }),
    receipt({ episodeId: 'sim-2', environment: 'sim', scenarioKey: 'pick-red', status: 'failed', failureType: 'grasp_failed', recoveryCount: 1, endedAt: '2026-12-22T10:00:06.000Z' }),
    receipt({ episodeId: 'real-1', environment: 'real', scenarioKey: 'pick-red', status: 'succeeded', failureType: undefined, recoveryCount: 0, attempts: 1, endedAt: '2026-12-22T10:00:03.000Z' }),
    receipt({ episodeId: 'real-2', environment: 'real', scenarioKey: 'pick-red', status: 'failed', failureType: 'grasp_failed', endedAt: '2026-12-22T10:00:05.000Z' }),
    receipt({ episodeId: 'real-3', environment: 'real', scenarioKey: 'pick-blue', status: 'failed', failureType: 'collision', endedAt: '2026-12-22T10:00:04.000Z' }),
  ];
  let revision = 0;
  for (const input of inputs) {
    const result = await service.ingestEpisode(OWNER, input);
    revision = result.revision;
  }
  await service.confirmFailure(OWNER, 'real-3', { expectedRevision: revision, failureType: 'occlusion' });

  const { summary } = await service.summary(OWNER);
  assert.equal(summary.total, 5);
  assert.equal(summary.succeeded, 2);
  assert.equal(summary.successRate, 0.4);
  // grasp_failed x2 + confirmed occlusion x1 (reported collision replaced)
  assert.deepEqual(summary.failureTypes.map((item) => [item.failureType, item.count]), [
    ['grasp_failed', 2],
    ['occlusion', 1],
  ]);
  assert.equal(summary.recovery.episodesWithRecovery, 3);
  assert.equal(summary.recovery.totalRecoveries, 3);
  assert.equal(summary.recovery.avgPerEpisode, 0.6);
  assert.equal(summary.latency.p50Ms, 4000);
  assert.equal(summary.latency.p95Ms, 6000);
  assert.equal(summary.latency.maxMs, 6000);
  assert.deepEqual(summary.byEnvironment.map((item) => [item.environment, item.total, item.successRate]), [
    ['sim', 2, 0.5],
    ['real', 3, 1 / 3],
  ]);
  assert.equal(summary.simRealPairs.length, 1);
  const pair = summary.simRealPairs[0]!;
  assert.equal(pair.scenarioKey, 'pick-red');
  assert.equal(pair.sim.successRate, 0.5);
  assert.equal(pair.sim.avgDurationMs, 4000);
  assert.equal(pair.real.total, 2);
  assert.equal(pair.real.successRate, 0.5);
  assert.equal(pair.successRateDelta, 0);

  const empty = await service.summary(OWNER, { skillId: 'unknown_skill' });
  assert.equal(empty.summary.total, 0);
  assert.equal(empty.summary.successRate, null);
  assert.equal(empty.summary.latency.p50Ms, null);
  assert.deepEqual(empty.summary.simRealPairs, []);
});

test('ledger is owner-scoped, survives reload and reports corrupt files', async () => {
  await service.registerSkill(OWNER, skill());
  await service.ingestEpisode(OWNER, receipt());

  const other = await service.listEpisodes('sso:bob');
  assert.equal(other.episodes.length, 0);
  await expectCode(service.getEpisode('sso:bob', 'ep-0001'), 'robot_episode_not_found', 404);

  const reopened = createRobotEpisodeService({ stateDir: directory });
  const loaded = await reopened.getEpisode(OWNER, 'ep-0001');
  assert.equal(loaded.episode.skillId, 'pick_place');
  assert.equal((await reopened.listSkills(OWNER)).skills.length, 1);

  const ownerFile = join(directory, createHash('sha256').update(OWNER).digest('hex') + '.json');
  const envelope = JSON.parse(await readFile(ownerFile, 'utf8')) as { payload: { episodes: Array<{ episodeId: string }> } };
  envelope.payload.episodes[0]!.episodeId = 'tampered';
  await writeFile(ownerFile, JSON.stringify(envelope));
  await expectCode(reopened.listEpisodes(OWNER), 'robot_episode_corrupt_state', 503);
});

test('identity inputs are validated before touching storage', async () => {
  await expectCode(service.listEpisodes('  spaced  '), 'robot_episode_identity_required', 401);
  await expectCode(service.listEpisodes(''), 'robot_episode_identity_required', 401);
});

test('layered attribution, layered latency, cross-layer events and provenance are validated', async () => {
  await service.registerSkill(OWNER, skill());
  const layered = await service.ingestEpisode(OWNER, receipt({
    episodeId: 'ep-layered',
    failureType: 'model_timeout',
    failureLayer: 'task',
    modelHash: 'sha256:model-v3',
    dataSource: 'simulation',
    simHarnessVersion: 'harness-1.4.0',
    simSeed: 42,
    layerLatencyMs: { policy: 120, control: 30 },
    crossLayerEvents: { replans: 2, takeovers: 1 },
  }));
  assert.equal(layered.episode.failureLayer, 'task');
  assert.equal(layered.episode.modelHash, 'sha256:model-v3');
  assert.equal(layered.episode.simSeed, '42');
  assert.equal(layered.episode.dataSource, 'simulation');
  assert.deepEqual(layered.episode.crossLayerEvents, { replans: 2, takeovers: 1, safetyStops: 0 });
  assert.deepEqual(layered.episode.layerLatencyMs, { policy: 120, control: 30 });

  // Omitted layer falls back to the closed default mapping of the failure type.
  const defaulted = await service.ingestEpisode(OWNER, receipt({ episodeId: 'ep-default-layer', failureType: 'collision' }));
  assert.equal(defaulted.episode.failureLayer, 'control');
  assert.equal(defaulted.episode.confirmedFailureLayer, null);
  assert.deepEqual(defaulted.episode.crossLayerEvents, { replans: 0, takeovers: 0, safetyStops: 0 });

  const invalid = [
    receipt({ episodeId: 'ep-bad-1', status: 'succeeded', failureType: undefined, failureLayer: 'policy' }),
    receipt({ episodeId: 'ep-bad-2', failureLayer: 'brain' }),
    receipt({ episodeId: 'ep-bad-3', layerLatencyMs: { policy: -1 } }),
    receipt({ episodeId: 'ep-bad-4', layerLatencyMs: { policy: 'fast' } }),
    receipt({ episodeId: 'ep-bad-5', layerLatencyMs: { brain: 1 } }),
    receipt({ episodeId: 'ep-bad-6', crossLayerEvents: { replans: -1 } }),
    receipt({ episodeId: 'ep-bad-7', crossLayerEvents: { stops: 1 } }),
    receipt({ episodeId: 'ep-bad-8', modelHash: 'bad hash' }),
    receipt({ episodeId: 'ep-bad-9', simSeed: 2_147_483_648 }),
    receipt({ episodeId: 'ep-bad-10', dataSource: 'cloud' }),
  ];
  for (const input of invalid) {
    await expectCode(service.ingestEpisode(OWNER, input), 'robot_episode_invalid_episode_receipt', 400);
  }
});

test('summary reports layer distribution, layered latency, cross-layer events and closed-loop funnel', async () => {
  await service.registerSkill(OWNER, skill());
  const inputs = [
    receipt({
      episodeId: 'sim-ok', environment: 'sim', status: 'succeeded', failureType: undefined,
      scenarioKey: 's1', policyVersion: 'p1', modelHash: 'm1', dataSource: 'simulation',
      simSeed: 42, simHarnessVersion: 'h1', recoveryCount: 0, attempts: 1,
      layerLatencyMs: { task: 100, policy: 80, control: 20 },
      crossLayerEvents: { replans: 1 },
      endedAt: '2026-12-22T10:00:02.000Z',
    }),
    receipt({
      episodeId: 'sim-fail', environment: 'sim', status: 'failed', failureType: 'grasp_failed',
      failureLayer: 'policy', scenarioKey: 's1', policyVersion: 'p1',
      simSeed: 42, simHarnessVersion: 'h1',
      layerLatencyMs: { policy: 120, control: 30 },
      crossLayerEvents: { replans: 2, takeovers: 1 },
      endedAt: '2026-12-22T10:00:03.000Z',
    }),
    receipt({
      episodeId: 'real-fail', environment: 'real', status: 'failed', failureType: 'collision',
      scenarioKey: 's2', policyVersion: 'p1',
      layerLatencyMs: { control: 10 },
      crossLayerEvents: { safetyStops: 1 },
      endedAt: '2026-12-22T10:00:04.000Z',
    }),
    receipt({
      episodeId: 'real-noscenario', environment: 'real', status: 'failed', failureType: 'model_timeout',
      scenarioKey: undefined, policyVersion: undefined, assetRefs: [], layerLatencyMs: undefined,
      endedAt: '2026-12-22T10:00:05.000Z',
    }),
  ];
  let revision = 0;
  for (const input of inputs) revision = (await service.ingestEpisode(OWNER, input)).revision;
  // Confirmed layer defaults from the confirmed type; an explicit override wins.
  const simConfirmed = await service.confirmFailure(OWNER, 'sim-fail', {
    expectedRevision: revision, failureType: 'grasp_failed',
  });
  assert.equal(simConfirmed.episode.confirmedFailureLayer, 'policy');
  const realConfirmed = await service.confirmFailure(OWNER, 'real-fail', {
    expectedRevision: simConfirmed.revision, failureType: 'collision', failureLayer: 'task',
  });
  assert.equal(realConfirmed.episode.confirmedFailureLayer, 'task');
  assert.equal(realConfirmed.episode.failureLayer, 'control'); // reported layer preserved

  const { summary } = await service.summary(OWNER);
  assert.equal(summary.total, 4);
  assert.equal(summary.failed, 3);
  assert.equal(summary.successRate, 0.25);
  assert.deepEqual(summary.failureLayers, [
    { layer: 'policy', count: 2 },
    { layer: 'task', count: 1 },
  ]);
  assert.deepEqual(summary.layerLatency, [
    { environment: 'sim', layer: 'task', samples: 1, avgMs: 100 },
    { environment: 'sim', layer: 'policy', samples: 2, avgMs: 100 },
    { environment: 'sim', layer: 'control', samples: 2, avgMs: 25 },
    { environment: 'real', layer: 'control', samples: 1, avgMs: 10 },
  ]);
  assert.deepEqual(summary.crossLayer, { replans: 3, takeovers: 1, safetyStops: 1, episodesWithIntervention: 3 });
  assert.equal(summary.funnel.total, 4);
  assert.equal(summary.funnel.failures, 3);
  assert.equal(summary.funnel.confirmedFailures, 2);
  assert.equal(summary.funnel.confirmedRate, 2 / 3);
  assert.equal(summary.funnel.failuresWithAssets, 2);
  assert.equal(summary.funnel.reproducibleFailures, 2);
  assert.equal(summary.funnel.reproducibleRate, 2 / 3);
  assert.deepEqual(summary.funnel.provenance, {
    withPolicyVersion: 3,
    withModelHash: 1,
    withScenarioKey: 3,
    withAssets: 3,
  });

  const taskLayer = await service.listEpisodes(OWNER, { failureLayer: 'task' });
  assert.deepEqual(taskLayer.episodes.map((item) => item.episodeId), ['real-fail']);
  const policyLayer = await service.listEpisodes(OWNER, { failureLayer: 'policy' });
  assert.deepEqual(policyLayer.episodes.map((item) => item.episodeId).sort(), ['real-noscenario', 'sim-fail']);

  const empty = await service.summary(OWNER, { skillId: 'unknown_skill' });
  assert.deepEqual(empty.summary.failureLayers, []);
  assert.deepEqual(empty.summary.layerLatency, []);
  assert.deepEqual(empty.summary.crossLayer, { replans: 0, takeovers: 0, safetyStops: 0, episodesWithIntervention: 0 });
  assert.equal(empty.summary.funnel.confirmedRate, null);
  assert.equal(empty.summary.funnel.reproducibleRate, null);
  assert.deepEqual(empty.summary.funnel.provenance, { withPolicyVersion: 0, withModelHash: 0, withScenarioKey: 0, withAssets: 0 });
});

test('frozen snapshots are immutable, idempotent, tamper-evident and persist across reload', async () => {
  await service.registerSkill(OWNER, skill());
  const seeded = [
    receipt({ episodeId: 'snap-a', status: 'failed', failureType: 'grasp_failed', scenarioKey: 's1' }),
    receipt({ episodeId: 'snap-b', status: 'failed', failureType: 'collision', scenarioKey: 's2' }),
    receipt({ episodeId: 'snap-c', status: 'succeeded', scenarioKey: 's3', failureType: undefined }),
  ];
  for (const item of seeded) await service.ingestEpisode(OWNER, item);
  const confirmed = await service.confirmFailure(OWNER, 'snap-a', {
    expectedRevision: (await service.listEpisodes(OWNER)).revision,
    failureType: 'grasp_failed',
  });

  const created = await service.createSnapshot(OWNER, {
    snapshotId: 'snap-failed',
    name: '失败样本 2026-12',
    filter: { status: 'failed' },
  });
  assert.equal(created.created, true);
  assert.equal(created.snapshot.episodeCount, 2);
  assert.equal(created.snapshot.contentHash.length, 64);
  assert.equal(created.snapshot.sourceRevision, confirmed.revision);
  assert.equal(created.snapshot.selection.kind, 'filter');
  assert.equal(created.snapshot.recordedRevision, confirmed.revision + 1);

  const replay = await service.createSnapshot(OWNER, {
    snapshotId: 'snap-failed',
    name: '失败样本 2026-12',
    filter: { status: 'failed' },
  });
  assert.equal(replay.created, false);
  assert.equal(replay.snapshot.contentHash, created.snapshot.contentHash);

  await expectCode(service.createSnapshot(OWNER, {
    snapshotId: 'snap-failed',
    name: '失败样本 2026-12',
    filter: { status: 'succeeded' },
  }), 'robot_episode_snapshot_conflict', 409);

  // Later ledger changes do not alter a frozen snapshot.
  await service.ingestEpisode(OWNER, receipt({ episodeId: 'snap-d', status: 'failed', failureType: 'slip', scenarioKey: 's4' }));
  const frozen = await service.getSnapshot(OWNER, 'snap-failed');
  assert.deepEqual(frozen.snapshot.episodes.map((item) => item.episodeId).sort(), ['snap-a', 'snap-b']);
  assert.equal(frozen.snapshot.episodes.find((item) => item.episodeId === 'snap-a')!.confirmedFailureType, 'grasp_failed');
  const replayAfterChange = await service.createSnapshot(OWNER, {
    snapshotId: 'snap-failed',
    name: '失败样本 2026-12',
    filter: { status: 'failed' },
  });
  assert.equal(replayAfterChange.created, false);
  assert.equal(replayAfterChange.snapshot.contentHash, created.snapshot.contentHash);

  const later = await service.createSnapshot(OWNER, {
    snapshotId: 'snap-failed-2',
    name: '失败样本（新增后）',
    filter: { status: 'failed' },
  });
  assert.equal(later.snapshot.episodeCount, 3);

  const explicit = await service.createSnapshot(OWNER, {
    snapshotId: 'snap-explicit',
    name: '指定两条',
    episodeIds: ['snap-c', 'snap-d'],
  });
  assert.equal(explicit.snapshot.selection.kind, 'explicit');
  assert.deepEqual((await service.getSnapshot(OWNER, 'snap-explicit')).snapshot.episodes.map((item) => item.episodeId).sort(), ['snap-c', 'snap-d']);

  await expectCode(service.createSnapshot(OWNER, {
    snapshotId: 'snap-missing-ep',
    name: '不存在的 Episode',
    episodeIds: ['no-such-episode'],
  }), 'robot_episode_snapshot_episode_not_found', 404);
  await expectCode(service.createSnapshot(OWNER, {
    snapshotId: 'snap-empty',
    name: '空结果',
    filter: { failureType: 'hardware_fault' },
  }), 'robot_episode_empty_snapshot', 409);
  await expectCode(service.createSnapshot(OWNER, {
    snapshotId: 'snap-bad',
    name: '同时给两种选择',
    episodeIds: ['snap-a'],
    filter: { status: 'failed' },
  }), 'robot_episode_invalid_snapshot', 400);

  const reloaded = createRobotEpisodeService({ stateDir: directory });
  assert.equal((await reloaded.getSnapshot(OWNER, 'snap-failed')).snapshot.contentHash, created.snapshot.contentHash);

  // Tampering with the frozen file is detected on read.
  const ownerHash = createHash('sha256').update(OWNER).digest('hex');
  const file = join(directory, 'snapshots', ownerHash, 'snap-explicit.json');
  const parsed = JSON.parse(await readFile(file, 'utf8'));
  parsed.payload.episodes[0].status = 'succeeded';
  parsed.payload.contentHash = '0'.repeat(64);
  await writeFile(file, JSON.stringify(parsed));
  await expectCode(reloaded.getSnapshot(OWNER, 'snap-explicit'), 'robot_episode_corrupt_snapshot', 503);
});

test('benchmark definitions gate candidate policies against frozen snapshots', async () => {
  await service.registerSkill(OWNER, skill());
  const episodes = [
    // baseline policy-v1: 2/3 success, p95 2000ms, no recoveries, scenarios s1..s3
    receipt({ episodeId: 'b-1', policyVersion: 'policy-v1', status: 'succeeded', failureType: undefined, scenarioKey: 's1', recoveryCount: 0, startedAt: '2026-12-22T10:00:00.000Z', endedAt: '2026-12-22T10:00:01.000Z' }),
    receipt({ episodeId: 'b-2', policyVersion: 'policy-v1', status: 'succeeded', failureType: undefined, scenarioKey: 's2', recoveryCount: 0, startedAt: '2026-12-22T10:00:00.000Z', endedAt: '2026-12-22T10:00:01.200Z' }),
    receipt({ episodeId: 'b-3', policyVersion: 'policy-v1', status: 'failed', failureType: 'grasp_failed', scenarioKey: 's3', recoveryCount: 0, startedAt: '2026-12-22T10:00:00.000Z', endedAt: '2026-12-22T10:00:02.000Z' }),
    // candidate policy-v2: regresses success and introduces collision
    receipt({ episodeId: 'c-1', policyVersion: 'policy-v2', status: 'succeeded', failureType: undefined, scenarioKey: 's1', recoveryCount: 0, startedAt: '2026-12-22T10:00:00.000Z', endedAt: '2026-12-22T10:00:01.000Z' }),
    receipt({ episodeId: 'c-2', policyVersion: 'policy-v2', status: 'failed', failureType: 'collision', scenarioKey: 's2', recoveryCount: 0 }),
    receipt({ episodeId: 'c-3', policyVersion: 'policy-v2', status: 'failed', failureType: 'collision', scenarioKey: 's3', recoveryCount: 0 }),
    // candidate policy-v3: clean improvement
    receipt({ episodeId: 'd-1', policyVersion: 'policy-v3', status: 'succeeded', failureType: undefined, scenarioKey: 's1', recoveryCount: 0, startedAt: '2026-12-22T10:00:00.000Z', endedAt: '2026-12-22T10:00:01.000Z' }),
    receipt({ episodeId: 'd-2', policyVersion: 'policy-v3', status: 'succeeded', failureType: undefined, scenarioKey: 's2', recoveryCount: 0, startedAt: '2026-12-22T10:00:00.000Z', endedAt: '2026-12-22T10:00:01.100Z' }),
    receipt({ episodeId: 'd-3', policyVersion: 'policy-v3', status: 'succeeded', failureType: undefined, scenarioKey: 's3', recoveryCount: 0, startedAt: '2026-12-22T10:00:00.000Z', endedAt: '2026-12-22T10:00:01.200Z' }),
    // candidate policy-v5: latency/recovery/coverage regressions with fewer scenarios
    receipt({ episodeId: 'e-1', policyVersion: 'policy-v5', status: 'succeeded', failureType: undefined, scenarioKey: 's1', recoveryCount: 2, startedAt: '2026-12-22T10:00:00.000Z', endedAt: '2026-12-22T10:00:03.000Z' }),
    receipt({ episodeId: 'e-2', policyVersion: 'policy-v5', status: 'succeeded', failureType: undefined, scenarioKey: 's2', recoveryCount: 2, startedAt: '2026-12-22T10:00:00.000Z', endedAt: '2026-12-22T10:00:03.000Z' }),
  ];
  for (const item of episodes) await service.ingestEpisode(OWNER, item);
  const snapshot = await service.createSnapshot(OWNER, {
    snapshotId: 'bench-snap',
    name: '三策略对照',
    filter: { scenarioKey: 's1' },
  });
  // Snapshot all episodes explicitly for the benchmark.
  await service.createSnapshot(OWNER, {
    snapshotId: 'bench-all',
    name: '全部对照',
    episodeIds: episodes.map((item) => item.episodeId as string),
  });
  assert.equal(snapshot.snapshot.episodeCount, 4); // scenarioKey s1 exists under four policy versions

  await expectCode(service.createBenchmark(OWNER, {
    benchmarkId: 'bench-missing',
    name: '无快照',
    snapshotId: 'no-such-snapshot',
    baselinePolicyVersion: 'policy-v1',
  }), 'robot_episode_snapshot_not_found', 404);

  const benchmark = await service.createBenchmark(OWNER, {
    benchmarkId: 'bench-pick',
    name: 'pick_place 回归门禁',
    snapshotId: 'bench-all',
    baselinePolicyVersion: 'policy-v1',
  });
  assert.equal(benchmark.created, true);
  assert.equal(benchmark.benchmark.snapshotContentHash.length, 64);
  assert.equal(benchmark.benchmark.thresholds.minSuccessRateDelta, -0.05);
  assert.equal(benchmark.benchmark.thresholds.failOnNewFailureType, true);
  assert.equal(benchmark.benchmark.thresholds.maxP95LatencyDeltaMs, null);

  const replay = await service.createBenchmark(OWNER, {
    benchmarkId: 'bench-pick',
    name: 'pick_place 回归门禁',
    snapshotId: 'bench-all',
    baselinePolicyVersion: 'policy-v1',
  });
  assert.equal(replay.created, false);
  await expectCode(service.createBenchmark(OWNER, {
    benchmarkId: 'bench-pick',
    name: 'pick_place 回归门禁',
    snapshotId: 'bench-all',
    baselinePolicyVersion: 'policy-v2',
  }), 'robot_episode_benchmark_conflict', 409);

  // Regression run: lower success rate and a new failure type fail the gate.
  const regression = await service.runBenchmark(OWNER, 'bench-pick', { runId: 'run-v2', candidatePolicyVersion: 'policy-v2' });
  assert.equal(regression.created, true);
  assert.equal(regression.run.baseline.successRate, 2 / 3);
  assert.equal(regression.run.candidate.successRate, 1 / 3);
  assert.ok(Math.abs(regression.run.delta.successRate! - (-1 / 3)) < 1e-9);
  assert.deepEqual(regression.run.newFailureTypes, ['collision']);
  assert.deepEqual(regression.run.resolvedFailureTypes, ['grasp_failed']);
  assert.deepEqual(regression.run.missingScenarios, []);
  assert.deepEqual(regression.run.extraScenarios, []);
  assert.equal(regression.run.gate.decision, 'fail');
  assert.deepEqual(regression.run.gate.reasons.map((item) => item.code).sort(), ['new_failure_type', 'success_rate_regression']);

  // Idempotent replay and conflicting reuse of the same runId.
  const replayRun = await service.runBenchmark(OWNER, 'bench-pick', { runId: 'run-v2', candidatePolicyVersion: 'policy-v2' });
  assert.equal(replayRun.created, false);
  assert.equal(replayRun.run.recordedRevision, regression.run.recordedRevision);
  await expectCode(service.runBenchmark(OWNER, 'bench-pick', { runId: 'run-v2', candidatePolicyVersion: 'policy-v3' }), 'robot_episode_run_conflict', 409);

  // Clean improvement passes.
  const pass = await service.runBenchmark(OWNER, 'bench-pick', { candidatePolicyVersion: 'policy-v3' });
  assert.equal(pass.run.gate.decision, 'pass');
  assert.deepEqual(pass.run.gate.reasons, []);
  assert.ok(Math.abs(pass.run.delta.successRate! - 1 / 3) < 1e-9);
  assert.deepEqual(pass.run.resolvedFailureTypes, ['grasp_failed']);

  // Unknown candidate has no samples -> insufficient_data, never a silent pass.
  const insufficient = await service.runBenchmark(OWNER, 'bench-pick', { candidatePolicyVersion: 'policy-missing' });
  assert.equal(insufficient.run.gate.decision, 'insufficient_data');
  assert.equal(insufficient.run.gate.reasons[0]!.code, 'insufficient_samples');
  assert.equal(insufficient.run.candidate.successRate, null);

  // Thresholds for latency, recovery, coverage and sample floor are enforced together.
  const strict = await service.createBenchmark(OWNER, {
    benchmarkId: 'bench-strict',
    name: '严格门禁',
    snapshotId: 'bench-all',
    baselinePolicyVersion: 'policy-v1',
    thresholds: {
      maxP95LatencyDeltaMs: 500,
      maxAvgRecoveryDelta: 0.5,
      minSamplesPerPolicy: 2,
    },
  });
  assert.equal(strict.benchmark.thresholds.minSamplesPerPolicy, 2);
  const strictRun = await service.runBenchmark(OWNER, 'bench-strict', { candidatePolicyVersion: 'policy-v5' });
  assert.equal(strictRun.run.gate.decision, 'fail');
  assert.deepEqual(strictRun.run.gate.reasons.map((item) => item.code), [
    'latency_regression',
    'recovery_regression',
    'scenario_coverage_regression',
  ]);
  assert.deepEqual(strictRun.run.missingScenarios, ['s3']);
  assert.deepEqual(strictRun.run.extraScenarios, []);

  const audits = await service.listBenchmarkRuns(OWNER, 'bench-pick');
  assert.equal(audits.runs.length, 3);
  assert.equal(audits.runs[0]!.candidatePolicyVersion, 'policy-missing'); // newest first
  const listed = await service.listBenchmarks(OWNER);
  assert.equal(listed.benchmarks.length, 2);
  assert.equal(listed.benchmarks.find((item) => item.benchmarkId === 'bench-pick')!.runCount, 3);
  assert.equal(listed.benchmarks.find((item) => item.benchmarkId === 'bench-pick')!.latestRun!.candidatePolicyVersion, 'policy-missing');
  await expectCode(service.runBenchmark(OWNER, 'no-such-benchmark', { candidatePolicyVersion: 'policy-v3' }), 'robot_episode_benchmark_not_found', 404);
  await expectCode(service.createBenchmark(OWNER, {
    benchmarkId: 'bench-bad',
    name: '坏阈值',
    snapshotId: 'bench-all',
    baselinePolicyVersion: 'policy-v1',
    thresholds: { minSuccessRateDelta: -5 },
  }), 'robot_episode_invalid_benchmark', 400);
});

test('lineage links an episode to frozen snapshots, benchmarks, runs and diagnoses', async () => {
  await service.registerSkill(OWNER, skill());
  await service.ingestEpisode(OWNER, receipt({ episodeId: 'lin-1', policyVersion: 'p1' }));
  await service.ingestEpisode(OWNER, receipt({ episodeId: 'lin-2', policyVersion: 'p1', status: 'succeeded', failureType: undefined }));
  await service.ingestEpisode(OWNER, receipt({ episodeId: 'lin-3', policyVersion: 'p2' }));
  await service.createSnapshot(OWNER, { snapshotId: 'lin-snap', name: '全部', filter: { policyVersion: 'p1' } });
  await service.createBenchmark(OWNER, {
    benchmarkId: 'lin-bench',
    name: '血缘基准',
    snapshotId: 'lin-snap',
    baselinePolicyVersion: 'p1',
  });
  await service.runBenchmark(OWNER, 'lin-bench', { candidatePolicyVersion: 'p2' });
  await service.ingestPerceptionDiagnosis(OWNER, {
    diagnosisId: 'vision:lin-run',
    source: 'vision_workshop',
    verdict: 'occlusion',
    episodeId: 'lin-1',
  });

  const lineage = await service.episodeLineage(OWNER, 'lin-1');
  assert.equal(lineage.episodeId, 'lin-1');
  assert.deepEqual(lineage.snapshots.map((item) => item.snapshotId), ['lin-snap']);
  assert.equal(lineage.snapshots[0]!.benchmarkCount, 1);
  assert.equal(lineage.benchmarks.length, 1);
  assert.equal(lineage.benchmarks[0]!.benchmarkId, 'lin-bench');
  assert.equal(lineage.benchmarks[0]!.runCount, 1);
  assert.equal(lineage.benchmarks[0]!.latestRun!.gate.decision, 'insufficient_data');
  assert.deepEqual(lineage.perceptionDiagnoses.map((item) => item.diagnosisId), ['vision:lin-run']);

  const outside = await service.episodeLineage(OWNER, 'lin-3');
  assert.deepEqual(outside.snapshots, []);
  assert.deepEqual(outside.benchmarks, []);
  await expectCode(service.episodeLineage(OWNER, 'no-such-episode'), 'robot_episode_not_found', 404);
});

test('perception diagnosis receipts map verdicts onto the closed failure taxonomy', async () => {
  await service.registerSkill(OWNER, skill());
  const degraded = await service.ingestPerceptionDiagnosis(OWNER, {
    diagnosisId: 'vision:run-1',
    source: 'vision_workshop',
    experimentId: 'exp-1',
    runId: 'run-1',
    frameId: 'frame-9',
    frameHash: 'b'.repeat(64),
    model: 'vision-model-a',
    verdict: 'perception_degraded',
    qualityFlags: ['overexposed', 'color_cast', 'overexposed'],
    metrics: { meanLuma: 0.62, nearWhiteRatio: 0.31, rounds: 3, sceneUsable: true },
    adjustments: 3,
    goalSatisfied: false,
    startedAt: '2026-12-22T10:00:00.000Z',
    endedAt: '2026-12-22T10:00:08.000Z',
    evidenceRefs: [{ assetId: 'asset-frame-9', kind: 'raw_frame', sha256: 'b'.repeat(64) }],
  });
  assert.equal(degraded.created, true);
  assert.equal(degraded.diagnosis.failureType, 'perception_degraded');
  assert.equal(degraded.diagnosis.failureDomain, 'perception_input');
  assert.equal(degraded.diagnosis.failureLayer, 'policy');
  assert.deepEqual(degraded.diagnosis.qualityFlags, ['overexposed', 'color_cast']);
  assert.equal(degraded.diagnosis.metrics!.meanLuma, 0.62);
  assert.equal(degraded.diagnosis.fingerprint.length, 64);

  const replay = await service.ingestPerceptionDiagnosis(OWNER, {
    diagnosisId: 'vision:run-1',
    source: 'vision_workshop',
    experimentId: 'exp-1',
    runId: 'run-1',
    frameId: 'frame-9',
    frameHash: 'b'.repeat(64),
    model: 'vision-model-a',
    verdict: 'perception_degraded',
    qualityFlags: ['overexposed', 'color_cast', 'overexposed'],
    metrics: { meanLuma: 0.62, nearWhiteRatio: 0.31, rounds: 3, sceneUsable: true },
    adjustments: 3,
    goalSatisfied: false,
    startedAt: '2026-12-22T10:00:00.000Z',
    endedAt: '2026-12-22T10:00:08.000Z',
    evidenceRefs: [{ assetId: 'asset-frame-9', kind: 'raw_frame', sha256: 'b'.repeat(64) }],
  });
  assert.equal(replay.created, false);
  await expectCode(service.ingestPerceptionDiagnosis(OWNER, {
    diagnosisId: 'vision:run-1',
    source: 'vision_workshop',
    verdict: 'occlusion',
  }), 'robot_episode_diagnosis_conflict', 409);

  const occlusion = await service.ingestPerceptionDiagnosis(OWNER, {
    diagnosisId: 'vision:run-2',
    source: 'vision_workshop',
    verdict: 'occlusion',
    qualityFlags: ['occlusion'],
    episodeId: 'ep-0001',
  });
  assert.equal(occlusion.diagnosis.failureType, 'occlusion');
  const healthy = await service.ingestPerceptionDiagnosis(OWNER, {
    diagnosisId: 'vision:run-3',
    source: 'vision_workshop',
    verdict: 'healthy',
    goalSatisfied: true,
  });
  assert.equal(healthy.diagnosis.failureType, null);
  assert.equal(healthy.diagnosis.failureDomain, null);
  assert.equal(healthy.diagnosis.failureLayer, null);
  const inconclusive = await service.ingestPerceptionDiagnosis(OWNER, {
    diagnosisId: 'vision:run-4',
    source: 'other',
    verdict: 'inconclusive',
    failurePhase: 'capture',
  });
  assert.equal(inconclusive.diagnosis.failureType, null);
  assert.equal(inconclusive.diagnosis.failurePhase, 'capture');

  const invalid = [
    { diagnosisId: 'bad-1', source: 'vision_workshop', verdict: 'broken' },
    { diagnosisId: 'bad-2', source: 'vision_workshop', verdict: 'healthy', frameHash: 'not-a-hash' },
    { diagnosisId: 'bad-3', source: 'vision_workshop', verdict: 'healthy', qualityFlags: ['blurry'] },
    { diagnosisId: 'bad-4', source: 'vision_workshop', verdict: 'healthy', failurePhase: 'upload' },
    { diagnosisId: 'bad-5', source: 'vision_workshop', verdict: 'healthy', metrics: { nested: { a: 1 } } },
    { diagnosisId: 'bad-6', source: 'vision_workshop', verdict: 'healthy', startedAt: '2026-12-22T10:00:05.000Z', endedAt: '2026-12-22T10:00:01.000Z' },
  ];
  for (const input of invalid) {
    await expectCode(service.ingestPerceptionDiagnosis(OWNER, input), 'robot_episode_invalid_perception_diagnosis', 400);
  }

  const listed = await service.listPerceptionDiagnoses(OWNER, { verdict: 'occlusion' });
  assert.deepEqual(listed.diagnoses.map((item) => item.diagnosisId), ['vision:run-2']);
  const filtered = await service.listPerceptionDiagnoses(OWNER, { source: 'other' });
  assert.deepEqual(filtered.diagnoses.map((item) => item.diagnosisId), ['vision:run-4']);
  assert.equal((await service.getPerceptionDiagnosis(OWNER, 'vision:run-3')).diagnosis.verdict, 'healthy');
  await expectCode(service.getPerceptionDiagnosis(OWNER, 'missing'), 'robot_episode_diagnosis_not_found', 404);
});

test('export bundle is portable, hash-manifested and supports incremental projection', async () => {
  await service.registerSkill(OWNER, skill());
  await service.ingestEpisode(OWNER, receipt({ episodeId: 'exp-1', policyVersion: 'p1' }));
  await service.createSnapshot(OWNER, { snapshotId: 'exp-snap', name: '导出快照', filter: { status: 'failed' } });
  await service.createBenchmark(OWNER, { benchmarkId: 'exp-bench', name: '导出基准', snapshotId: 'exp-snap', baselinePolicyVersion: 'p1' });
  await service.runBenchmark(OWNER, 'exp-bench', { candidatePolicyVersion: 'p1' });
  await service.ingestPerceptionDiagnosis(OWNER, {
    diagnosisId: 'vision:exp-1',
    source: 'vision_workshop',
    experimentId: 'exp-1',
    runId: 'exp-1',
    verdict: 'perception_degraded',
  });
  const before = await service.exportBundle(OWNER);
  assert.equal(before.full, true);
  assert.equal(before.sinceRevision, 0);
  assert.equal(before.manifest.sha256.length, 64);
  assert.deepEqual(before.manifest.counts, {
    skills: 1,
    episodes: 1,
    snapshots: 1,
    benchmarks: 1,
    benchmarkRuns: 1,
    perceptionDiagnoses: 1,
  });
  assert.equal(before.snapshots[0]!.episodeCount, 1);
  assert.equal(before.snapshots[0]!.episodes[0]!.episodeId, 'exp-1');
  const revision = before.revision;
  const again = await service.exportBundle(OWNER);
  assert.equal(again.manifest.sha256, before.manifest.sha256);

  await service.ingestEpisode(OWNER, receipt({ episodeId: 'exp-2', policyVersion: 'p2' }));
  await service.ingestPerceptionDiagnosis(OWNER, {
    diagnosisId: 'vision:exp-2',
    source: 'vision_workshop',
    verdict: 'healthy',
  });
  const delta = await service.exportBundle(OWNER, revision);
  assert.equal(delta.full, false);
  assert.equal(delta.sinceRevision, revision);
  assert.equal(delta.revision, revision + 2);
  assert.deepEqual(delta.skills, []);
  assert.deepEqual(delta.snapshots, []);
  assert.deepEqual(delta.benchmarks, []);
  assert.deepEqual(delta.benchmarkRuns, []);
  assert.deepEqual(delta.episodes.map((item) => item.episodeId), ['exp-2']);
  assert.deepEqual(delta.perceptionDiagnoses.map((item) => item.diagnosisId), ['vision:exp-2']);
  const noChange = await service.exportBundle(OWNER, delta.revision);
  assert.deepEqual(noChange.episodes, []);
  assert.deepEqual(noChange.perceptionDiagnoses, []);
  assert.deepEqual(noChange.manifest.counts, { skills: 0, episodes: 0, snapshots: 0, benchmarks: 0, benchmarkRuns: 0, perceptionDiagnoses: 0 });
});
