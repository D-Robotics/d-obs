/**
 * Robot skill contract registry + episode receipt ledger (rdk.robot-episode.v1).
 *
 * Receipts are low-sensitivity structured facts: contract-level parameter
 * snapshots (scalars only) and asset references. Raw frames, rosbags, free-text
 * logs or actuator commands are rejected by schema. Storage is an owner-scoped
 * append/upsert ledger on local disk (atomic rename + integrity hash), matching
 * the RSI / data-center persistence style.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, link, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import {
  ROBOT_BENCHMARK_GATE_REASONS,
  ROBOT_CONTROL_LAYERS,
  ROBOT_DATA_SOURCES,
  ROBOT_EPISODE_ASSET_KINDS,
  ROBOT_EPISODE_CONTRACT,
  ROBOT_EPISODE_LIMITS,
  ROBOT_EPISODE_STATUSES,
  ROBOT_FAILURE_DOMAINS,
  ROBOT_FAILURE_LAYERS,
  ROBOT_FAILURE_TYPE_DOMAIN,
  ROBOT_FAILURE_TYPE_LAYER,
  ROBOT_FAILURE_TYPES,
  ROBOT_PERCEPTION_DIAGNOSIS_SOURCES,
  ROBOT_PERCEPTION_FAILURE_PHASES,
  ROBOT_PERCEPTION_QUALITY_FLAGS,
  ROBOT_PERCEPTION_VERDICTS,
  ROBOT_PERCEPTION_VERDICT_FAILURE_TYPE,
  ROBOT_SKILL_APPROVAL_MODES,
  ROBOT_SKILL_PARAMETER_TYPES,
  ROBOT_SNAPSHOT_CONTRACT,
  ROBOT_TASK_ENVIRONMENTS,
  type RobotBenchmarkGate,
  type RobotBenchmarkGateReason,
  type RobotBenchmarkListItem,
  type RobotBenchmarkPolicyMetrics,
  type RobotBenchmarkRecord,
  type RobotBenchmarkRunRecord,
  type RobotBenchmarkThresholds,
  type RobotControlLayer,
  type RobotEpisodeEnvironmentSummary,
  type RobotEpisodeFailureLayerSummary,
  type RobotEpisodeFailureSummary,
  type RobotEpisodeInput,
  type RobotEpisodeLayerLatencySummary,
  type RobotEpisodeRecord,
  type RobotEpisodeSimRealPair,
  type RobotEpisodeSnapshotDocument,
  type RobotEpisodeSnapshotFilter,
  type RobotEpisodeSnapshotMeta,
  type RobotEpisodeSummary,
  type RobotFailureDomain,
  type RobotFailureLayer,
  type RobotFailureType,
  type RobotPerceptionDiagnosisRecord,
  type RobotSkillContractRecord,
} from '../../shared/robot-episode.js';

export class RobotEpisodeError extends Error {
  constructor(readonly code: string, readonly status: number, message = code) {
    super(message);
    this.name = 'RobotEpisodeError';
  }
}

function fail(code: string, status = 400): never {
  throw new RobotEpisodeError('robot_episode_' + code, status);
}

const sha = z.string().regex(/^[0-9a-f]{64}$/);
const stamp = z.string().datetime();
const finite = z.number().refine((value) => Number.isFinite(value), { message: 'finite_number_required' });
const objectId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const skillVersion = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,63}$/);
const label = z.string().trim().min(1).max(200);
const paramKey = z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/);

const parameterSpecSchema = z.object({
  type: z.enum(ROBOT_SKILL_PARAMETER_TYPES),
  required: z.boolean().optional(),
  description: z.string().trim().max(300).optional(),
  enum: z.array(z.string().trim().min(1).max(80)).min(1).max(32).optional(),
  minimum: finite.optional(),
  maximum: finite.optional(),
}).strict().refine(
  (spec) => spec.minimum === undefined || spec.maximum === undefined || spec.minimum <= spec.maximum,
  { message: 'parameter_range_invalid' },
);

const skillInputSchema = z.object({
  skillId: objectId,
  version: skillVersion,
  displayName: label.optional(),
  description: z.string().trim().max(2000).optional(),
  parameters: z.record(paramKey, parameterSpecSchema)
    .refine((value) => Object.keys(value).length <= ROBOT_EPISODE_LIMITS.maxParameters, { message: 'too_many_parameters' }),
  preconditions: z.array(z.string().trim().min(1).max(200)).max(ROBOT_EPISODE_LIMITS.maxPreconditions),
  errorCodes: z.array(z.object({
    code: z.string().regex(/^[A-Za-z][A-Za-z0-9_.:-]{1,63}$/),
    description: z.string().trim().min(1).max(200),
    retryable: z.boolean(),
  }).strict()).max(ROBOT_EPISODE_LIMITS.maxErrorCodes),
  timeoutMs: z.number().int().min(1).max(600_000),
  retry: z.object({
    maxAttempts: z.number().int().min(1).max(5),
    backoffMs: z.number().int().min(0).max(60_000),
    idempotent: z.boolean(),
  }).strict(),
  safety: z.object({
    approval: z.enum(ROBOT_SKILL_APPROVAL_MODES),
    emergencyStop: z.boolean(),
    limits: z.object({
      maxLinearSpeedMps: finite.min(0).max(10).optional(),
      maxAngularSpeedRadps: finite.min(0).max(20).optional(),
      maxForceN: finite.min(0).max(1000).optional(),
      maxPayloadKg: finite.min(0).max(100).optional(),
    }).strict().optional(),
  }).strict(),
}).strict();

const scalar = z.union([z.string().max(200), finite, z.boolean()]);
const paramsSchema = z.record(paramKey, scalar)
  .refine((value) => Object.keys(value).length <= ROBOT_EPISODE_LIMITS.maxParams, { message: 'too_many_params' });

const assetRefSchema = z.object({
  assetId: z.string().min(1).max(128),
  kind: z.enum(ROBOT_EPISODE_ASSET_KINDS),
  sha256: sha.optional(),
}).strict();

const artifactHash = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:/+-]*$/);
const versionToken = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9_.:+-]*$/);
const layerLatencySchema = z.object({
  task: finite.min(0).max(600_000).optional(),
  policy: finite.min(0).max(600_000).optional(),
  control: finite.min(0).max(600_000).optional(),
}).strict();
const crossLayerInputSchema = z.object({
  replans: z.number().int().min(0).max(100_000).optional(),
  takeovers: z.number().int().min(0).max(100_000).optional(),
  safetyStops: z.number().int().min(0).max(100_000).optional(),
}).strict();
const crossLayerRecordSchema = z.object({
  replans: z.number().int().min(0).max(100_000).default(0),
  takeovers: z.number().int().min(0).max(100_000).default(0),
  safetyStops: z.number().int().min(0).max(100_000).default(0),
}).strict();

const episodeInputSchema = z.object({
  episodeId: objectId,
  taskId: z.string().trim().min(1).max(128).optional(),
  robotId: objectId,
  skillId: objectId,
  skillVersion,
  policyVersion: z.string().trim().min(1).max(128).optional(),
  modelHash: artifactHash.optional(),
  environment: z.enum(ROBOT_TASK_ENVIRONMENTS),
  dataSource: z.enum(ROBOT_DATA_SOURCES).optional(),
  scenarioKey: z.string().trim().min(1).max(128).optional(),
  simHarnessVersion: versionToken.optional(),
  simSeed: z.union([
    z.number().int().min(0).max(2_147_483_647).transform(String),
    z.string().trim().min(1).max(128),
  ]).optional(),
  startedAt: stamp,
  endedAt: stamp,
  status: z.enum(ROBOT_EPISODE_STATUSES),
  failureType: z.enum(ROBOT_FAILURE_TYPES).optional(),
  failureLayer: z.enum(ROBOT_FAILURE_LAYERS).optional(),
  recoveryCount: z.number().int().min(0).max(100).optional(),
  attempts: z.number().int().min(1).max(100).optional(),
  traceId: z.string().trim().min(1).max(128).optional(),
  spanId: z.string().trim().min(1).max(128).optional(),
  params: paramsSchema.optional(),
  layerLatencyMs: layerLatencySchema.optional(),
  crossLayerEvents: crossLayerInputSchema.optional(),
  assetRefs: z.array(assetRefSchema).max(ROBOT_EPISODE_LIMITS.maxAssetRefs).optional(),
}).strict()
  .refine((value) => Date.parse(value.endedAt) >= Date.parse(value.startedAt), { message: 'ended_before_started' })
  .refine(
    (value) => (value.status === 'succeeded' ? value.failureType === undefined : value.failureType !== undefined),
    { message: 'failure_type_must_match_status' },
  )
  .refine(
    (value) => (value.status === 'succeeded' ? value.failureLayer === undefined : true),
    { message: 'failure_layer_must_match_status' },
  );

const classificationInputSchema = z.object({
  expectedRevision: z.number().int().min(1),
  failureType: z.enum(ROBOT_FAILURE_TYPES),
  failureDomain: z.enum(ROBOT_FAILURE_DOMAINS).optional(),
  failureLayer: z.enum(ROBOT_FAILURE_LAYERS).optional(),
}).strict();

const skillRecordSchema = skillInputSchema.and(z.object({
  contentHash: sha,
  registeredAt: stamp,
  registeredBy: sha,
  recordedRevision: z.number().int().min(0).default(0),
}));

const episodeRecordSchema = z.object({
  episodeId: objectId,
  taskId: z.string().max(128).optional(),
  robotId: objectId,
  skillId: objectId,
  skillVersion,
  policyVersion: z.string().max(128).optional(),
  modelHash: z.string().max(128).optional(),
  environment: z.enum(ROBOT_TASK_ENVIRONMENTS),
  dataSource: z.enum(ROBOT_DATA_SOURCES).optional(),
  scenarioKey: z.string().max(128).optional(),
  simHarnessVersion: z.string().max(64).optional(),
  simSeed: z.string().max(128).optional(),
  startedAt: stamp,
  endedAt: stamp,
  durationMs: z.number().int().min(0),
  status: z.enum(ROBOT_EPISODE_STATUSES),
  failureType: z.enum(ROBOT_FAILURE_TYPES).nullable(),
  failureDomain: z.enum(ROBOT_FAILURE_DOMAINS).nullable(),
  failureLayer: z.enum(ROBOT_FAILURE_LAYERS).nullable().default(null),
  recoveryCount: z.number().int().min(0),
  attempts: z.number().int().min(1),
  traceId: z.string().max(128).optional(),
  spanId: z.string().max(128).optional(),
  params: paramsSchema.optional(),
  layerLatencyMs: layerLatencySchema.optional(),
  crossLayerEvents: crossLayerRecordSchema.default({ replans: 0, takeovers: 0, safetyStops: 0 }),
  assetRefs: z.array(assetRefSchema),
  fingerprint: sha,
  receivedAt: stamp,
  confirmedFailureType: z.enum(ROBOT_FAILURE_TYPES).nullable(),
  confirmedFailureDomain: z.enum(ROBOT_FAILURE_DOMAINS).nullable(),
  confirmedFailureLayer: z.enum(ROBOT_FAILURE_LAYERS).nullable().default(null),
  confirmedAt: stamp.nullable(),
  recordedRevision: z.number().int().min(0).default(0),
});

const snapshotFilterSchema = z.object({
  status: z.enum(ROBOT_EPISODE_STATUSES).optional(),
  failureType: z.enum(ROBOT_FAILURE_TYPES).optional(),
  failureLayer: z.enum(ROBOT_FAILURE_LAYERS).optional(),
  skillId: objectId.optional(),
  environment: z.enum(ROBOT_TASK_ENVIRONMENTS).optional(),
  scenarioKey: z.string().trim().min(1).max(128).optional(),
  robotId: z.string().trim().min(1).max(128).optional(),
  policyVersion: z.string().trim().min(1).max(128).optional(),
  confirmedOnly: z.boolean().optional(),
  reproducibleOnly: z.boolean().optional(),
}).strict();

const snapshotInputSchema = z.object({
  snapshotId: objectId,
  name: label,
  description: z.string().trim().max(1000).optional(),
  episodeIds: z.array(objectId).min(1).max(ROBOT_EPISODE_LIMITS.maxEpisodesPerOwner)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'duplicate_episode_id' })
    .optional(),
  filter: snapshotFilterSchema.optional(),
}).strict().refine((value) => (value.episodeIds === undefined) !== (value.filter === undefined), {
  message: 'exactly_one_of_episode_ids_or_filter',
});

const snapshotSelectionSchema = z.object({
  kind: z.enum(['explicit', 'filter']),
  filter: snapshotFilterSchema.optional(),
}).strict();

const snapshotMetaSchema = z.object({
  snapshotId: objectId,
  name: z.string().max(200),
  description: z.string().max(1000).optional(),
  contentHash: sha,
  requestHash: sha,
  sourceRevision: z.number().int().min(1),
  episodeCount: z.number().int().min(1).max(ROBOT_EPISODE_LIMITS.maxEpisodesPerOwner),
  selection: snapshotSelectionSchema,
  createdAt: stamp,
  createdBy: sha,
  recordedRevision: z.number().int().min(0).default(0),
}).strict();

const snapshotDocumentSchema = snapshotMetaSchema.extend({
  contract: z.literal(ROBOT_SNAPSHOT_CONTRACT),
  episodes: z.array(episodeRecordSchema).min(1).max(ROBOT_EPISODE_LIMITS.maxEpisodesPerOwner),
}).strict();

const snapshotEnvelopeSchema = z.object({ sha256: sha, payload: snapshotDocumentSchema }).strict();

const thresholdsInputSchema = z.object({
  minSuccessRateDelta: finite.min(-1).max(1).optional(),
  maxP95LatencyDeltaMs: finite.min(0).max(600_000).optional(),
  maxAvgRecoveryDelta: finite.min(0).max(100).optional(),
  failOnNewFailureType: z.boolean().optional(),
  requireSameScenarioCoverage: z.boolean().optional(),
  minSamplesPerPolicy: z.number().int().min(1).max(1000).optional(),
}).strict();

const thresholdsSchema = z.object({
  minSuccessRateDelta: finite.min(-1).max(1),
  maxP95LatencyDeltaMs: finite.min(0).max(600_000).nullable(),
  maxAvgRecoveryDelta: finite.min(0).max(100).nullable(),
  failOnNewFailureType: z.boolean(),
  requireSameScenarioCoverage: z.boolean(),
  minSamplesPerPolicy: z.number().int().min(1).max(1000),
}).strict();

const DEFAULT_BENCHMARK_THRESHOLDS: RobotBenchmarkThresholds = {
  minSuccessRateDelta: -0.05,
  maxP95LatencyDeltaMs: null,
  maxAvgRecoveryDelta: null,
  failOnNewFailureType: true,
  requireSameScenarioCoverage: true,
  minSamplesPerPolicy: 1,
};

const benchmarkInputSchema = z.object({
  benchmarkId: objectId,
  name: label,
  description: z.string().trim().max(1000).optional(),
  snapshotId: objectId,
  baselinePolicyVersion: z.string().trim().min(1).max(128),
  thresholds: thresholdsInputSchema.optional(),
}).strict();

const benchmarkRecordSchema = z.object({
  benchmarkId: objectId,
  name: z.string().max(200),
  description: z.string().max(1000).optional(),
  snapshotId: objectId,
  snapshotContentHash: sha,
  baselinePolicyVersion: z.string().max(128),
  thresholds: thresholdsSchema,
  contentHash: sha,
  createdAt: stamp,
  createdBy: sha,
  recordedRevision: z.number().int().min(0).default(0),
}).strict();

const benchmarkRunInputSchema = z.object({
  runId: objectId.optional(),
  candidatePolicyVersion: z.string().trim().min(1).max(128),
}).strict();

const failureTypeCountSchema = z.object({
  failureType: z.enum(ROBOT_FAILURE_TYPES),
  domain: z.enum(ROBOT_FAILURE_DOMAINS),
  count: z.number().int().min(1),
}).strict();

const layerCountSchema = z.object({
  layer: z.enum(ROBOT_FAILURE_LAYERS),
  count: z.number().int().min(1),
}).strict();

const policyMetricsSchema = z.object({
  policyVersion: z.string().max(128),
  episodes: z.number().int().min(0),
  succeeded: z.number().int().min(0),
  successRate: finite.min(0).max(1).nullable(),
  failureTypes: z.array(failureTypeCountSchema),
  failureLayers: z.array(layerCountSchema),
  p50Ms: finite.min(0).nullable(),
  p95Ms: finite.min(0).nullable(),
  avgRecoveryCount: finite.min(0).nullable(),
  scenarioKeys: z.array(z.string().max(128)),
}).strict();

const gateReasonSchema = z.object({
  code: z.enum(ROBOT_BENCHMARK_GATE_REASONS),
  detail: z.string().max(500),
}).strict();

const gateSchema = z.object({
  decision: z.enum(['pass', 'fail', 'insufficient_data']),
  reasons: z.array(gateReasonSchema),
}).strict();

const benchmarkRunSchema = z.object({
  runId: objectId,
  benchmarkId: objectId,
  snapshotId: objectId,
  snapshotContentHash: sha,
  baselinePolicyVersion: z.string().max(128),
  candidatePolicyVersion: z.string().max(128),
  sourceRevision: z.number().int().min(1),
  baseline: policyMetricsSchema,
  candidate: policyMetricsSchema,
  delta: z.object({
    successRate: finite.min(-1).max(1).nullable(),
    p50Ms: finite.nullable(),
    p95Ms: finite.nullable(),
    avgRecoveryCount: finite.nullable(),
  }).strict(),
  newFailureTypes: z.array(z.enum(ROBOT_FAILURE_TYPES)),
  resolvedFailureTypes: z.array(z.enum(ROBOT_FAILURE_TYPES)),
  missingScenarios: z.array(z.string().max(128)),
  extraScenarios: z.array(z.string().max(128)),
  gate: gateSchema,
  requestHash: sha,
  createdAt: stamp,
  createdBy: sha,
  recordedRevision: z.number().int().min(0).default(0),
}).strict();

const perceptionDiagnosisInputSchema = z.object({
  diagnosisId: objectId,
  source: z.enum(ROBOT_PERCEPTION_DIAGNOSIS_SOURCES),
  experimentId: z.string().trim().min(1).max(100).optional(),
  runId: z.string().trim().min(1).max(100).optional(),
  episodeId: objectId.optional(),
  robotId: objectId.optional(),
  frameId: z.string().trim().min(1).max(100).optional(),
  frameHash: sha.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  verdict: z.enum(ROBOT_PERCEPTION_VERDICTS),
  qualityFlags: z.array(z.enum(ROBOT_PERCEPTION_QUALITY_FLAGS)).max(16).optional(),
  failurePhase: z.enum(ROBOT_PERCEPTION_FAILURE_PHASES).optional(),
  metrics: paramsSchema.optional(),
  adjustments: z.number().int().min(0).max(100).optional(),
  goalSatisfied: z.boolean().optional(),
  startedAt: stamp.optional(),
  endedAt: stamp.optional(),
  evidenceRefs: z.array(assetRefSchema).max(ROBOT_EPISODE_LIMITS.maxAssetRefs).optional(),
}).strict().refine(
  (value) => !value.startedAt || !value.endedAt || Date.parse(value.endedAt) >= Date.parse(value.startedAt),
  { message: 'ended_before_started' },
);

const perceptionDiagnosisSchema = z.object({
  diagnosisId: objectId,
  source: z.enum(ROBOT_PERCEPTION_DIAGNOSIS_SOURCES),
  experimentId: z.string().max(100).optional(),
  runId: z.string().max(100).optional(),
  episodeId: objectId.optional(),
  robotId: objectId.optional(),
  frameId: z.string().max(100).optional(),
  frameHash: z.string().max(64).optional(),
  model: z.string().max(200).optional(),
  verdict: z.enum(ROBOT_PERCEPTION_VERDICTS),
  failureType: z.enum(ROBOT_FAILURE_TYPES).nullable(),
  failureDomain: z.enum(ROBOT_FAILURE_DOMAINS).nullable(),
  failureLayer: z.enum(ROBOT_FAILURE_LAYERS).nullable(),
  qualityFlags: z.array(z.enum(ROBOT_PERCEPTION_QUALITY_FLAGS)).max(16).default([]),
  failurePhase: z.enum(ROBOT_PERCEPTION_FAILURE_PHASES).optional(),
  metrics: paramsSchema.optional(),
  adjustments: z.number().int().min(0).max(100).default(0),
  goalSatisfied: z.boolean().default(false),
  startedAt: stamp.optional(),
  endedAt: stamp.optional(),
  evidenceRefs: z.array(assetRefSchema).max(ROBOT_EPISODE_LIMITS.maxAssetRefs).default([]),
  fingerprint: sha,
  receivedAt: stamp,
  recordedRevision: z.number().int().min(0).default(0),
}).strict();

const stateSchema = z.object({
  schemaVersion: z.literal(1),
  ownerHash: sha,
  revision: z.number().int().min(1),
  skills: z.array(skillRecordSchema).max(ROBOT_EPISODE_LIMITS.maxSkillsPerOwner),
  episodes: z.array(episodeRecordSchema).max(ROBOT_EPISODE_LIMITS.maxEpisodesPerOwner),
  snapshots: z.array(snapshotMetaSchema).max(ROBOT_EPISODE_LIMITS.maxSnapshotsPerOwner).default([]),
  benchmarks: z.array(benchmarkRecordSchema).max(ROBOT_EPISODE_LIMITS.maxBenchmarksPerOwner).default([]),
  benchmarkRuns: z.array(benchmarkRunSchema).max(ROBOT_EPISODE_LIMITS.maxBenchmarkRunsPerOwner).default([]),
  perceptionDiagnoses: z.array(perceptionDiagnosisSchema).max(ROBOT_EPISODE_LIMITS.maxPerceptionDiagnosesPerOwner).default([]),
}).strict();

const envelopeSchema = z.object({ sha256: sha, payload: stateSchema }).strict();

export type RobotEpisodeState = z.infer<typeof stateSchema>;
export type RobotEpisodeSkillInput = z.input<typeof skillInputSchema>;
export type RobotEpisodeReceiptInput = z.input<typeof episodeInputSchema>;
export type RobotEpisodeSnapshotInput = z.input<typeof snapshotInputSchema>;
export type RobotBenchmarkInput = z.input<typeof benchmarkInputSchema>;
export type RobotBenchmarkRunInput = z.input<typeof benchmarkRunInputSchema>;
export type RobotPerceptionDiagnosisInput = z.input<typeof perceptionDiagnosisInputSchema>;
export type RobotEpisodeFilter = {
  status?: (typeof ROBOT_EPISODE_STATUSES)[number];
  failureType?: RobotFailureType;
  failureLayer?: RobotFailureLayer;
  skillId?: string;
  environment?: (typeof ROBOT_TASK_ENVIRONMENTS)[number];
  scenarioKey?: string;
  robotId?: string;
  limit?: number;
};
export type RobotPerceptionDiagnosisFilter = {
  source?: (typeof ROBOT_PERCEPTION_DIAGNOSIS_SOURCES)[number];
  verdict?: (typeof ROBOT_PERCEPTION_VERDICTS)[number];
  experimentId?: string;
  runId?: string;
  episodeId?: string;
  limit?: number;
};

export const robotSkillInputSchema = skillInputSchema;
export const robotEpisodeInputSchema = episodeInputSchema;
export const robotEpisodeClassificationSchema = classificationInputSchema;
export const robotSnapshotInputSchema = snapshotInputSchema;
export const robotBenchmarkInputSchema = benchmarkInputSchema;
export const robotBenchmarkRunInputSchema = benchmarkRunInputSchema;
export const robotPerceptionDiagnosisInputSchema = perceptionDiagnosisInputSchema;

const clone = <T>(value: T): T => structuredClone(value);
const iso = (date: Date) => date.toISOString();

function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value as Record<string, unknown>).sort()
      .map((key) => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

const hash = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('hex');

function ownerDigest(owner: string): string {
  if (typeof owner !== 'string' || !owner.trim() || owner !== owner.trim() || owner.length > 512 || /[\u0000-\u001f\u007f]/.test(owner)) {
    fail('identity_required', 401);
  }
  return createHash('sha256').update(owner).digest('hex');
}

function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index]!;
}

/** Effective attribution: operator confirmation wins over the reported failure type. */
export function effectiveFailureType(record: RobotEpisodeRecord): RobotFailureType | null {
  return record.confirmedFailureType ?? record.failureType;
}

export function effectiveFailureDomain(record: RobotEpisodeRecord): RobotFailureDomain | null {
  return record.confirmedFailureDomain
    ?? (effectiveFailureType(record) ? ROBOT_FAILURE_TYPE_DOMAIN[effectiveFailureType(record)!] : null);
}

/** Effective failure layer: confirmed layer wins, then reported/default mapping by effective failure type. */
export function effectiveFailureLayer(record: RobotEpisodeRecord): RobotFailureLayer | null {
  if (record.confirmedFailureLayer) return record.confirmedFailureLayer;
  if (record.failureLayer) return record.failureLayer;
  const type = effectiveFailureType(record);
  return type ? ROBOT_FAILURE_TYPE_LAYER[type] : null;
}

/**
 * Reproducible failure-sample gate: operator-confirmed failure, scenarioKey,
 * policyVersion, at least one asset ref and, for sim, harness version + seed.
 * This is the same predicate used by the funnel and by snapshot filters.
 */
export function isReproducibleFailure(record: RobotEpisodeRecord): boolean {
  if (record.status === 'succeeded') return false;
  if (!record.confirmedFailureType) return false;
  if (!record.scenarioKey || !record.policyVersion) return false;
  if (!record.assetRefs.length) return false;
  if (record.environment === 'sim' && (!record.simSeed || !record.simHarnessVersion)) return false;
  return true;
}

function matchesSnapshotFilter(record: RobotEpisodeRecord, filter: RobotEpisodeSnapshotFilter): boolean {
  if (filter.status && record.status !== filter.status) return false;
  if (filter.failureType && effectiveFailureType(record) !== filter.failureType) return false;
  if (filter.failureLayer && effectiveFailureLayer(record) !== filter.failureLayer) return false;
  if (filter.skillId && record.skillId !== filter.skillId) return false;
  if (filter.environment && record.environment !== filter.environment) return false;
  if (filter.scenarioKey && record.scenarioKey !== filter.scenarioKey) return false;
  if (filter.robotId && record.robotId !== filter.robotId) return false;
  if (filter.policyVersion && record.policyVersion !== filter.policyVersion) return false;
  if (filter.confirmedOnly && record.confirmedFailureType === null) return false;
  if (filter.reproducibleOnly && !isReproducibleFailure(record)) return false;
  return true;
}

function snapshotContentHash(document: Pick<RobotEpisodeSnapshotDocument, 'contract' | 'snapshotId' | 'name' | 'description' | 'sourceRevision' | 'selection' | 'episodes'>): string {
  return hash({
    contract: document.contract,
    snapshotId: document.snapshotId,
    name: document.name,
    description: document.description ?? null,
    sourceRevision: document.sourceRevision,
    selection: document.selection,
    episodes: document.episodes,
  });
}

function policyMetrics(policyVersion: string, episodes: RobotEpisodeRecord[]): RobotBenchmarkPolicyMetrics {
  const subset = episodes.filter((item) => item.policyVersion === policyVersion);
  const succeeded = subset.filter((item) => item.status === 'succeeded').length;
  const durations = subset.map((item) => item.durationMs).sort((a, b) => a - b);
  const failureCounts = new Map<RobotFailureType, number>();
  for (const item of subset) {
    const type = effectiveFailureType(item);
    if (type) failureCounts.set(type, (failureCounts.get(type) ?? 0) + 1);
  }
  const failureTypes: RobotEpisodeFailureSummary[] = [...failureCounts.entries()]
    .map(([failureType, count]) => ({ failureType, domain: ROBOT_FAILURE_TYPE_DOMAIN[failureType], count }))
    .sort((a, b) => b.count - a.count || a.failureType.localeCompare(b.failureType));
  const layerCounts = new Map<RobotFailureLayer, number>();
  for (const item of subset) {
    const layer = effectiveFailureLayer(item);
    if (layer) layerCounts.set(layer, (layerCounts.get(layer) ?? 0) + 1);
  }
  const failureLayers: RobotEpisodeFailureLayerSummary[] = [...layerCounts.entries()]
    .map(([layer, count]) => ({ layer, count }))
    .sort((a, b) => b.count - a.count || a.layer.localeCompare(b.layer));
  const totalRecoveries = subset.reduce((sum, item) => sum + item.recoveryCount, 0);
  return {
    policyVersion,
    episodes: subset.length,
    succeeded,
    successRate: subset.length ? succeeded / subset.length : null,
    failureTypes,
    failureLayers,
    p50Ms: percentile(durations, 0.5),
    p95Ms: percentile(durations, 0.95),
    avgRecoveryCount: subset.length ? totalRecoveries / subset.length : null,
    scenarioKeys: [...new Set(subset.map((item) => item.scenarioKey).filter((key): key is string => Boolean(key)))].sort(),
  };
}

function evaluateBenchmark(
  benchmark: RobotBenchmarkRecord,
  baseline: RobotBenchmarkPolicyMetrics,
  candidate: RobotBenchmarkPolicyMetrics,
): Pick<RobotBenchmarkRunRecord, 'delta' | 'newFailureTypes' | 'resolvedFailureTypes' | 'missingScenarios' | 'extraScenarios' | 'gate'> {
  const delta = {
    successRate: baseline.successRate !== null && candidate.successRate !== null ? candidate.successRate - baseline.successRate : null,
    p50Ms: baseline.p50Ms !== null && candidate.p50Ms !== null ? candidate.p50Ms - baseline.p50Ms : null,
    p95Ms: baseline.p95Ms !== null && candidate.p95Ms !== null ? candidate.p95Ms - baseline.p95Ms : null,
    avgRecoveryCount: baseline.avgRecoveryCount !== null && candidate.avgRecoveryCount !== null
      ? candidate.avgRecoveryCount - baseline.avgRecoveryCount
      : null,
  };
  const baselineTypes = new Map(baseline.failureTypes.map((item) => [item.failureType, item.count]));
  const candidateTypes = new Map(candidate.failureTypes.map((item) => [item.failureType, item.count]));
  const newFailureTypes = [...candidateTypes.keys()].filter((type) => (baselineTypes.get(type) ?? 0) === 0).sort();
  const resolvedFailureTypes = [...baselineTypes.keys()].filter((type) => (candidateTypes.get(type) ?? 0) === 0).sort();
  const candidateScenarios = new Set(candidate.scenarioKeys);
  const baselineScenarios = new Set(baseline.scenarioKeys);
  const missingScenarios = baseline.scenarioKeys.filter((key) => !candidateScenarios.has(key));
  const extraScenarios = candidate.scenarioKeys.filter((key) => !baselineScenarios.has(key));
  const thresholds = benchmark.thresholds;
  const reasons: RobotBenchmarkGateReason[] = [];
  if (baseline.episodes < thresholds.minSamplesPerPolicy || candidate.episodes < thresholds.minSamplesPerPolicy) {
    reasons.push({
      code: 'insufficient_samples',
      detail: `baseline ${benchmark.baselinePolicyVersion} has ${baseline.episodes} samples, candidate ${candidate.policyVersion} has ${candidate.episodes}, minimum ${thresholds.minSamplesPerPolicy}`,
    });
    return { delta, newFailureTypes, resolvedFailureTypes, missingScenarios, extraScenarios, gate: { decision: 'insufficient_data', reasons } };
  }
  if (delta.successRate !== null && delta.successRate < thresholds.minSuccessRateDelta) {
    reasons.push({
      code: 'success_rate_regression',
      detail: `successRate delta ${delta.successRate} < ${thresholds.minSuccessRateDelta}`,
    });
  }
  if (thresholds.maxP95LatencyDeltaMs !== null && delta.p95Ms !== null && delta.p95Ms > thresholds.maxP95LatencyDeltaMs) {
    reasons.push({ code: 'latency_regression', detail: `p95 delta ${delta.p95Ms}ms > ${thresholds.maxP95LatencyDeltaMs}ms` });
  }
  if (thresholds.maxAvgRecoveryDelta !== null && delta.avgRecoveryCount !== null && delta.avgRecoveryCount > thresholds.maxAvgRecoveryDelta) {
    reasons.push({ code: 'recovery_regression', detail: `avg recovery delta ${delta.avgRecoveryCount} > ${thresholds.maxAvgRecoveryDelta}` });
  }
  if (thresholds.failOnNewFailureType && newFailureTypes.length) {
    reasons.push({ code: 'new_failure_type', detail: newFailureTypes.join(', ') });
  }
  if (thresholds.requireSameScenarioCoverage && missingScenarios.length) {
    reasons.push({ code: 'scenario_coverage_regression', detail: missingScenarios.join(', ') });
  }
  return { delta, newFailureTypes, resolvedFailureTypes, missingScenarios, extraScenarios, gate: { decision: reasons.length ? 'fail' : 'pass', reasons } };
}

/** Receipt content fingerprint: stable across replays, independent of receipt time. */
function receiptFingerprint(parsed: z.output<typeof episodeInputSchema>): string {
  const base = {
    episodeId: parsed.episodeId,
    taskId: parsed.taskId ?? null,
    robotId: parsed.robotId,
    skillId: parsed.skillId,
    skillVersion: parsed.skillVersion,
    policyVersion: parsed.policyVersion ?? null,
    environment: parsed.environment,
    scenarioKey: parsed.scenarioKey ?? null,
    startedAt: parsed.startedAt,
    endedAt: parsed.endedAt,
    status: parsed.status,
    failureType: parsed.failureType ?? null,
    recoveryCount: parsed.recoveryCount ?? 0,
    attempts: parsed.attempts ?? 1,
    traceId: parsed.traceId ?? null,
    spanId: parsed.spanId ?? null,
    params: parsed.params ?? null,
    assetRefs: parsed.assetRefs ?? [],
  };
  // New optional fields are folded in only when present so pre-extension
  // receipts keep the same fingerprint and stay idempotent on replay.
  const extras: Record<string, unknown> = {};
  if (parsed.modelHash !== undefined) extras.modelHash = parsed.modelHash;
  if (parsed.dataSource !== undefined) extras.dataSource = parsed.dataSource;
  if (parsed.simHarnessVersion !== undefined) extras.simHarnessVersion = parsed.simHarnessVersion;
  if (parsed.simSeed !== undefined) extras.simSeed = parsed.simSeed;
  if (parsed.failureLayer !== undefined) extras.failureLayer = parsed.failureLayer;
  if (parsed.layerLatencyMs !== undefined) extras.layerLatencyMs = parsed.layerLatencyMs;
  if (parsed.crossLayerEvents !== undefined) extras.crossLayerEvents = parsed.crossLayerEvents;
  return hash(Object.keys(extras).length ? { ...base, ...extras } : base);
}

function snapshotRequestFingerprint(parsed: z.output<typeof snapshotInputSchema>): string {
  return hash({
    snapshotId: parsed.snapshotId,
    name: parsed.name,
    description: parsed.description ?? null,
    episodeIds: parsed.episodeIds ?? null,
    filter: parsed.filter ?? null,
  });
}

function perceptionFingerprint(parsed: z.output<typeof perceptionDiagnosisInputSchema>): string {
  return hash(parsed);
}

const pendingWrites = new Map<string, Promise<void>>();

export type RobotEpisodeServiceOptions = {
  stateDir?: string;
  now?: () => Date;
};

export class RobotEpisodeService {
  readonly stateDir: string;
  private readonly clock: () => Date;
  /** episodeId membership per snapshot, keyed by snapshotId + contentHash. */
  private readonly snapshotMembers = new Map<string, Set<string>>();

  constructor(options: RobotEpisodeServiceOptions = {}) {
    this.stateDir = resolve(
      options.stateDir
      ?? process.env.RDK_ROBOT_EPISODE_STATE_DIR
      ?? join(homedir(), '.local', 'state', 'd-obs', 'robot-episodes'),
    );
    this.clock = options.now ?? (() => new Date());
  }

  capabilities() {
    return {
      contract: ROBOT_EPISODE_CONTRACT,
      scope: '机器人技能契约登记与 Episode 执行回执台账；不执行技能、不校验安全限位、不下发动作命令。',
      environments: [...ROBOT_TASK_ENVIRONMENTS],
      statuses: [...ROBOT_EPISODE_STATUSES],
      failureTypes: ROBOT_FAILURE_TYPES.map((failureType) => ({
        failureType,
        defaultDomain: ROBOT_FAILURE_TYPE_DOMAIN[failureType],
        defaultLayer: ROBOT_FAILURE_TYPE_LAYER[failureType],
      })),
      failureDomains: [...ROBOT_FAILURE_DOMAINS],
      failureLayers: [...ROBOT_FAILURE_LAYERS],
      controlLayers: [...ROBOT_CONTROL_LAYERS],
      dataSources: [...ROBOT_DATA_SOURCES],
      pairing: '同一 scenarioKey 分别以 sim / real 上报即可对照；平台不调度仿真或真机运行。',
      privacy: '只接收契约级标量参数与资产引用；原始帧、rosbag、自由文本日志和动作指令一律拒收。',
      persistence: '按运营身份隔离的本地文件账本（原子写入 + 内容校验哈希）；冻结快照为独立不可变文件；不含原始设备内容。',
      snapshots: '按显式 episodeIds 或过滤条件冻结当前回执为不可变快照，记录内容哈希与源修订号，可供 Benchmark 复现与外部投影。',
      benchmarks: '固定快照 × 技能集 × 策略版本对照：基线策略 vs 候选策略的成功率、失败模式、恢复次数、延迟分位与门禁判定；平台只算结果，不执行策略。',
      perceptionDiagnoses: '接收视觉工坊等感知诊断回执（结论、质量标记、标量指标、帧哈希），映射到闭合失败分类，不包含原始帧。',
      export: 'GET /export 输出可移植账本包（含快照内容与清单哈希），支持 sinceRevision 增量，用于对象存储归档或 PostgreSQL 投影。',
      perceptionSources: [...ROBOT_PERCEPTION_DIAGNOSIS_SOURCES],
      perceptionVerdicts: ROBOT_PERCEPTION_VERDICTS.map((verdict) => ({
        verdict,
        failureType: ROBOT_PERCEPTION_VERDICT_FAILURE_TYPE[verdict],
      })),
      perceptionQualityFlags: [...ROBOT_PERCEPTION_QUALITY_FLAGS],
      limits: { ...ROBOT_EPISODE_LIMITS },
      readOnly: false,
    };
  }

  async listSkills(owner: string): Promise<{ revision: number; skills: RobotSkillContractRecord[] }> {
    const state = await this.read(ownerDigest(owner));
    return { revision: state.revision, skills: clone(state.skills) };
  }

  async registerSkill(owner: string, input: unknown): Promise<{ revision: number; skill: RobotSkillContractRecord; created: boolean }> {
    const parsed = skillInputSchema.safeParse(input);
    if (!parsed.success) fail('invalid_skill_contract');
    const skill = parsed.data;
    const contentHash = hash(skill);
    return this.mutate(owner, (state) => {
      const existing = state.skills.find((item) => item.skillId === skill.skillId && item.version === skill.version);
      if (existing) {
        if (existing.contentHash !== contentHash) fail('skill_version_conflict', 409);
        return { revision: state.revision, skill: existing, created: false };
      }
      if (state.skills.length >= ROBOT_EPISODE_LIMITS.maxSkillsPerOwner) fail('skill_limit', 409);
      const revision = state.revision + 1;
      const record: RobotSkillContractRecord = {
        ...clone(skill),
        contentHash,
        registeredAt: iso(this.clock()),
        registeredBy: state.ownerHash,
        recordedRevision: revision,
      };
      state.skills.push(record);
      state.revision = revision;
      return { revision: state.revision, skill: record, created: true };
    });
  }

  async ingestEpisode(owner: string, input: unknown): Promise<{ revision: number; episode: RobotEpisodeRecord; created: boolean }> {
    const parsed = episodeInputSchema.safeParse(input);
    if (!parsed.success) fail('invalid_episode_receipt');
    const receipt = parsed.data;
    const fingerprint = receiptFingerprint(receipt);
    return this.mutate(owner, (state) => {
      const existing = state.episodes.find((item) => item.episodeId === receipt.episodeId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) fail('conflict', 409);
        return { revision: state.revision, episode: existing, created: false };
      }
      if (!state.skills.some((skill) => skill.skillId === receipt.skillId && skill.version === receipt.skillVersion)) {
        fail('skill_not_registered', 409);
      }
      if (state.episodes.length >= ROBOT_EPISODE_LIMITS.maxEpisodesPerOwner) fail('episode_limit', 409);
      const durationMs = Date.parse(receipt.endedAt) - Date.parse(receipt.startedAt);
      const failureType = receipt.failureType ?? null;
      const revision = state.revision + 1;
      const record: RobotEpisodeRecord = {
        episodeId: receipt.episodeId,
        ...(receipt.taskId !== undefined ? { taskId: receipt.taskId } : {}),
        robotId: receipt.robotId,
        skillId: receipt.skillId,
        skillVersion: receipt.skillVersion,
        ...(receipt.policyVersion !== undefined ? { policyVersion: receipt.policyVersion } : {}),
        ...(receipt.modelHash !== undefined ? { modelHash: receipt.modelHash } : {}),
        environment: receipt.environment,
        ...(receipt.dataSource !== undefined ? { dataSource: receipt.dataSource } : {}),
        ...(receipt.scenarioKey !== undefined ? { scenarioKey: receipt.scenarioKey } : {}),
        ...(receipt.simHarnessVersion !== undefined ? { simHarnessVersion: receipt.simHarnessVersion } : {}),
        ...(receipt.simSeed !== undefined ? { simSeed: receipt.simSeed } : {}),
        startedAt: receipt.startedAt,
        endedAt: receipt.endedAt,
        durationMs,
        status: receipt.status,
        failureType,
        failureDomain: failureType ? ROBOT_FAILURE_TYPE_DOMAIN[failureType] : null,
        failureLayer: failureType ? (receipt.failureLayer ?? ROBOT_FAILURE_TYPE_LAYER[failureType]) : null,
        recoveryCount: receipt.recoveryCount ?? 0,
        attempts: receipt.attempts ?? 1,
        ...(receipt.traceId !== undefined ? { traceId: receipt.traceId } : {}),
        ...(receipt.spanId !== undefined ? { spanId: receipt.spanId } : {}),
        ...(receipt.params !== undefined ? { params: receipt.params } : {}),
        ...(receipt.layerLatencyMs !== undefined ? { layerLatencyMs: receipt.layerLatencyMs } : {}),
        crossLayerEvents: {
          replans: receipt.crossLayerEvents?.replans ?? 0,
          takeovers: receipt.crossLayerEvents?.takeovers ?? 0,
          safetyStops: receipt.crossLayerEvents?.safetyStops ?? 0,
        },
        assetRefs: receipt.assetRefs ?? [],
        fingerprint,
        receivedAt: iso(this.clock()),
        confirmedFailureType: null,
        confirmedFailureDomain: null,
        confirmedFailureLayer: null,
        confirmedAt: null,
        recordedRevision: revision,
      };
      state.episodes.push(record);
      state.revision = revision;
      return { revision: state.revision, episode: record, created: true };
    });
  }

  async listEpisodes(owner: string, filter: RobotEpisodeFilter = {}): Promise<{ revision: number; episodes: RobotEpisodeRecord[] }> {
    const state = await this.read(ownerDigest(owner));
    const limit = Math.max(1, Math.min(200, filter.limit ?? 100));
    const episodes = state.episodes
      .filter((item) => {
        if (filter.status && item.status !== filter.status) return false;
        if (filter.failureType && effectiveFailureType(item) !== filter.failureType) return false;
        if (filter.failureLayer && effectiveFailureLayer(item) !== filter.failureLayer) return false;
        if (filter.skillId && item.skillId !== filter.skillId) return false;
        if (filter.environment && item.environment !== filter.environment) return false;
        if (filter.scenarioKey && item.scenarioKey !== filter.scenarioKey) return false;
        if (filter.robotId && item.robotId !== filter.robotId) return false;
        return true;
      })
      // Most recent first; stable for equal timestamps by episodeId.
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || a.episodeId.localeCompare(b.episodeId))
      .slice(0, limit);
    return { revision: state.revision, episodes: clone(episodes) };
  }

  async getEpisode(owner: string, episodeId: string): Promise<{ revision: number; episode: RobotEpisodeRecord }> {
    const state = await this.read(ownerDigest(owner));
    const episode = state.episodes.find((item) => item.episodeId === episodeId);
    if (!episode) fail('not_found', 404);
    return { revision: state.revision, episode: clone(episode!) };
  }

  async confirmFailure(
    owner: string,
    episodeId: string,
    input: unknown,
  ): Promise<{ revision: number; episode: RobotEpisodeRecord }> {
    const parsed = classificationInputSchema.safeParse(input);
    if (!parsed.success) fail('invalid_classification');
    const body = parsed.data;
    return this.mutate(owner, (state) => {
      if (state.revision !== body.expectedRevision) fail('stale_revision', 409);
      const episode = state.episodes.find((item) => item.episodeId === episodeId);
      if (!episode) fail('not_found', 404);
      if (episode!.status === 'succeeded') fail('not_a_failure', 409);
      if (episode!.confirmedFailureType !== null) fail('already_confirmed', 409);
      episode!.confirmedFailureType = body.failureType;
      episode!.confirmedFailureDomain = body.failureDomain ?? ROBOT_FAILURE_TYPE_DOMAIN[body.failureType];
      episode!.confirmedFailureLayer = body.failureLayer ?? ROBOT_FAILURE_TYPE_LAYER[body.failureType];
      episode!.confirmedAt = iso(this.clock());
      state.revision += 1;
      episode!.recordedRevision = state.revision;
      return { revision: state.revision, episode: episode! };
    });
  }

  async summary(owner: string, filter: Pick<RobotEpisodeFilter, 'skillId' | 'environment'> = {}): Promise<{ revision: number; summary: RobotEpisodeSummary }> {
    const state = await this.read(ownerDigest(owner));
    const episodes = state.episodes.filter((item) => {
      if (filter.skillId && item.skillId !== filter.skillId) return false;
      if (filter.environment && item.environment !== filter.environment) return false;
      return true;
    });
    return { revision: state.revision, summary: this.buildSummary(episodes) };
  }

  private buildSummary(episodes: RobotEpisodeRecord[]): RobotEpisodeSummary {
    const total = episodes.length;
    const succeeded = episodes.filter((item) => item.status === 'succeeded').length;
    const durations = episodes.map((item) => item.durationMs).sort((a, b) => a - b);
    const failureCounts = new Map<RobotFailureType, number>();
    for (const item of episodes) {
      const type = effectiveFailureType(item);
      if (type) failureCounts.set(type, (failureCounts.get(type) ?? 0) + 1);
    }
    const failureTypes = [...failureCounts.entries()]
      .map(([failureType, count]) => ({
        failureType,
        domain: ROBOT_FAILURE_TYPE_DOMAIN[failureType],
        count,
      }))
      .sort((a, b) => b.count - a.count || a.failureType.localeCompare(b.failureType));

    const layerCounts = new Map<RobotFailureLayer, number>();
    for (const item of episodes) {
      const layer = effectiveFailureLayer(item);
      if (layer) layerCounts.set(layer, (layerCounts.get(layer) ?? 0) + 1);
    }
    const failureLayers: RobotEpisodeFailureLayerSummary[] = [...layerCounts.entries()]
      .map(([layer, count]) => ({ layer, count }))
      .sort((a, b) => b.count - a.count || a.layer.localeCompare(b.layer));

    const recoveries = episodes.map((item) => item.recoveryCount);
    const recovery = {
      episodesWithRecovery: recoveries.filter((count) => count > 0).length,
      totalRecoveries: recoveries.reduce((sum, count) => sum + count, 0),
      avgPerEpisode: total ? recoveries.reduce((sum, count) => sum + count, 0) / total : null,
    };

    const byEnvironment: RobotEpisodeEnvironmentSummary[] = ROBOT_TASK_ENVIRONMENTS
      .map((environment) => {
        const subset = episodes.filter((item) => item.environment === environment);
        const ok = subset.filter((item) => item.status === 'succeeded').length;
        const sorted = subset.map((item) => item.durationMs).sort((a, b) => a - b);
        return {
          environment,
          total: subset.length,
          succeeded: ok,
          successRate: subset.length ? ok / subset.length : null,
          p50Ms: percentile(sorted, 0.5),
          p95Ms: percentile(sorted, 0.95),
        };
      })
      .filter((entry) => entry.total > 0);

    const layerLatency: RobotEpisodeLayerLatencySummary[] = [];
    for (const environment of ROBOT_TASK_ENVIRONMENTS) {
      const subset = episodes.filter((item) => item.environment === environment);
      for (const layer of ROBOT_CONTROL_LAYERS) {
        const values = subset
          .map((item) => item.layerLatencyMs?.[layer])
          .filter((value): value is number => typeof value === 'number');
        if (!values.length) continue;
        const totalMs = values.reduce((sum, value) => sum + value, 0);
        layerLatency.push({
          environment,
          layer: layer as RobotControlLayer,
          samples: values.length,
          avgMs: Math.round((totalMs / values.length) * 100) / 100,
        });
      }
    }

    const crossLayer = { replans: 0, takeovers: 0, safetyStops: 0, episodesWithIntervention: 0 };
    for (const item of episodes) {
      const counts = item.crossLayerEvents;
      crossLayer.replans += counts.replans;
      crossLayer.takeovers += counts.takeovers;
      crossLayer.safetyStops += counts.safetyStops;
      if (counts.replans > 0 || counts.takeovers > 0 || counts.safetyStops > 0) crossLayer.episodesWithIntervention += 1;
    }

    const failureEpisodes = episodes.filter((item) => item.status !== 'succeeded');
    const failures = failureEpisodes.length;
    const confirmedFailures = failureEpisodes.filter((item) => item.confirmedFailureType !== null).length;
    const failuresWithAssets = failureEpisodes.filter((item) => item.assetRefs.length > 0).length;
    const reproducibleFailures = failureEpisodes.filter((item) => isReproducibleFailure(item)).length;
    const funnel = {
      total,
      failures,
      confirmedFailures,
      confirmedRate: failures ? confirmedFailures / failures : null,
      failuresWithAssets,
      reproducibleFailures,
      reproducibleRate: failures ? reproducibleFailures / failures : null,
      provenance: {
        withPolicyVersion: episodes.filter((item) => Boolean(item.policyVersion)).length,
        withModelHash: episodes.filter((item) => Boolean(item.modelHash)).length,
        withScenarioKey: episodes.filter((item) => Boolean(item.scenarioKey)).length,
        withAssets: episodes.filter((item) => item.assetRefs.length > 0).length,
      },
    };

    const pairs: RobotEpisodeSimRealPair[] = [];
    const scenarios = new Set(episodes.map((item) => item.scenarioKey).filter((key): key is string => Boolean(key)));
    for (const scenarioKey of [...scenarios].sort().slice(0, 20)) {
      const sim = episodes.filter((item) => item.scenarioKey === scenarioKey && item.environment === 'sim');
      const real = episodes.filter((item) => item.scenarioKey === scenarioKey && item.environment === 'real');
      if (!sim.length || !real.length) continue;
      const side = (subset: RobotEpisodeRecord[]) => {
        const ok = subset.filter((item) => item.status === 'succeeded').length;
        return {
          total: subset.length,
          successRate: ok / subset.length,
          avgDurationMs: subset.reduce((sum, item) => sum + item.durationMs, 0) / subset.length,
        };
      };
      const simSide = side(sim);
      const realSide = side(real);
      pairs.push({
        scenarioKey,
        sim: simSide,
        real: realSide,
        successRateDelta: realSide.successRate - simSide.successRate,
      });
    }

    return {
      total,
      succeeded,
      failed: total - succeeded,
      successRate: total ? succeeded / total : null,
      failureTypes,
      failureLayers,
      recovery,
      latency: {
        p50Ms: percentile(durations, 0.5),
        p95Ms: percentile(durations, 0.95),
        maxMs: durations.length ? durations[durations.length - 1]! : null,
      },
      byEnvironment,
      layerLatency,
      crossLayer,
      funnel,
      simRealPairs: pairs,
      generatedAt: iso(this.clock()),
    };
  }

  /* ------------------------------ snapshots ------------------------------ */

  async listSnapshots(owner: string): Promise<{ revision: number; snapshots: RobotEpisodeSnapshotMeta[] }> {
    const state = await this.read(ownerDigest(owner));
    const snapshots = [...state.snapshots]
      .sort((a, b) => b.recordedRevision - a.recordedRevision || a.snapshotId.localeCompare(b.snapshotId));
    return { revision: state.revision, snapshots: clone(snapshots) };
  }

  async createSnapshot(owner: string, input: unknown): Promise<{ revision: number; snapshot: RobotEpisodeSnapshotMeta; created: boolean }> {
    const parsed = snapshotInputSchema.safeParse(input);
    if (!parsed.success) fail('invalid_snapshot');
    const body = parsed.data;
    const requestHash = snapshotRequestFingerprint(body);
    return this.mutate(owner, async (state) => {
      const existing = state.snapshots.find((item) => item.snapshotId === body.snapshotId);
      if (existing) {
        if (existing.requestHash !== requestHash) fail('snapshot_conflict', 409);
        return { revision: state.revision, snapshot: existing, created: false };
      }
      if (state.snapshots.length >= ROBOT_EPISODE_LIMITS.maxSnapshotsPerOwner) fail('snapshot_limit', 409);
      let episodes: RobotEpisodeRecord[];
      let selection: RobotEpisodeSnapshotMeta['selection'];
      if (body.episodeIds) {
        const byId = new Map(state.episodes.map((item) => [item.episodeId, item]));
        episodes = [];
        for (const id of body.episodeIds) {
          const found = byId.get(id);
          if (!found) fail('snapshot_episode_not_found', 404);
          episodes.push(found!);
        }
        selection = { kind: 'explicit' };
      } else {
        episodes = state.episodes.filter((item) => matchesSnapshotFilter(item, body.filter!));
        if (!episodes.length) fail('empty_snapshot', 409);
        selection = { kind: 'filter', filter: body.filter! };
      }
      const sourceRevision = state.revision;
      const revision = sourceRevision + 1;
      const base = {
        contract: ROBOT_SNAPSHOT_CONTRACT,
        snapshotId: body.snapshotId,
        name: body.name,
        ...(body.description !== undefined ? { description: body.description } : {}),
        sourceRevision,
        selection,
        episodes: clone(episodes),
      };
      const contentHash = snapshotContentHash(base);
      const candidate: RobotEpisodeSnapshotDocument = {
        ...base,
        contentHash,
        requestHash,
        episodeCount: base.episodes.length,
        createdAt: iso(this.clock()),
        createdBy: state.ownerHash,
        recordedRevision: revision,
      };
      const written = await this.writeSnapshotDocument(state.ownerHash, candidate);
      const meta: RobotEpisodeSnapshotMeta = {
        snapshotId: written.snapshotId,
        name: written.name,
        ...(written.description !== undefined ? { description: written.description } : {}),
        contentHash: written.contentHash,
        requestHash: written.requestHash,
        sourceRevision: written.sourceRevision,
        episodeCount: written.episodeCount,
        selection: written.selection,
        createdAt: written.createdAt,
        createdBy: written.createdBy,
        recordedRevision: revision,
      };
      state.snapshots.push(meta);
      state.revision = revision;
      return { revision: state.revision, snapshot: meta, created: true };
    });
  }

  async getSnapshot(owner: string, snapshotId: string): Promise<{ revision: number; snapshot: RobotEpisodeSnapshotDocument }> {
    const state = await this.read(ownerDigest(owner));
    const meta = state.snapshots.find((item) => item.snapshotId === snapshotId);
    if (!meta) fail('snapshot_not_found', 404);
    return { revision: state.revision, snapshot: await this.readSnapshotDocument(meta!) };
  }

  /** Bidirectional lineage: episode -> frozen snapshots -> benchmarks -> runs. */
  async episodeLineage(owner: string, episodeId: string) {
    const state = await this.read(ownerDigest(owner));
    const episode = state.episodes.find((item) => item.episodeId === episodeId);
    if (!episode) fail('not_found', 404);
    const snapshots: Array<RobotEpisodeSnapshotMeta & { benchmarkCount: number }> = [];
    const matchedBenchmarks: RobotBenchmarkListItem[] = [];
    for (const meta of [...state.snapshots].sort((a, b) => b.recordedRevision - a.recordedRevision)) {
      const members = await this.snapshotMembership(meta);
      if (!members.has(episodeId)) continue;
      const benchmarks = state.benchmarks.filter((item) => item.snapshotId === meta.snapshotId);
      for (const benchmark of benchmarks) {
        if (matchedBenchmarks.some((item) => item.benchmarkId === benchmark.benchmarkId)) continue;
        const runs = state.benchmarkRuns.filter((item) => item.benchmarkId === benchmark.benchmarkId);
        matchedBenchmarks.push({
          ...clone(benchmark),
          runCount: runs.length,
          latestRun: runs.length ? clone(runs.reduce((a, b) => (b.recordedRevision > a.recordedRevision ? b : a))) : null,
        });
      }
      snapshots.push({ ...clone(meta), benchmarkCount: benchmarks.length });
    }
    const perceptionDiagnoses = state.perceptionDiagnoses
      .filter((item) => item.episodeId === episodeId)
      .map((item) => ({ diagnosisId: item.diagnosisId, verdict: item.verdict, source: item.source, receivedAt: item.receivedAt }))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    return {
      episodeId,
      snapshots,
      benchmarks: matchedBenchmarks,
      perceptionDiagnoses,
    };
  }

  /* ----------------------------- benchmarks ------------------------------ */

  async listBenchmarks(owner: string): Promise<{ revision: number; benchmarks: RobotBenchmarkListItem[] }> {
    const state = await this.read(ownerDigest(owner));
    const items: RobotBenchmarkListItem[] = state.benchmarks.map((benchmark) => {
      const runs = state.benchmarkRuns.filter((item) => item.benchmarkId === benchmark.benchmarkId);
      return {
        ...clone(benchmark),
        runCount: runs.length,
        latestRun: runs.length ? clone(runs.reduce((a, b) => (b.recordedRevision > a.recordedRevision ? b : a))) : null,
      };
    }).sort((a, b) => b.recordedRevision - a.recordedRevision || a.benchmarkId.localeCompare(b.benchmarkId));
    return { revision: state.revision, benchmarks: items };
  }

  async createBenchmark(owner: string, input: unknown): Promise<{ revision: number; benchmark: RobotBenchmarkRecord; created: boolean }> {
    const parsed = benchmarkInputSchema.safeParse(input);
    if (!parsed.success) fail('invalid_benchmark');
    const body = parsed.data;
    const provided = body.thresholds ?? {};
    const thresholds: RobotBenchmarkThresholds = {
      minSuccessRateDelta: provided.minSuccessRateDelta ?? DEFAULT_BENCHMARK_THRESHOLDS.minSuccessRateDelta,
      maxP95LatencyDeltaMs: provided.maxP95LatencyDeltaMs ?? null,
      maxAvgRecoveryDelta: provided.maxAvgRecoveryDelta ?? null,
      failOnNewFailureType: provided.failOnNewFailureType ?? DEFAULT_BENCHMARK_THRESHOLDS.failOnNewFailureType,
      requireSameScenarioCoverage: provided.requireSameScenarioCoverage ?? DEFAULT_BENCHMARK_THRESHOLDS.requireSameScenarioCoverage,
      minSamplesPerPolicy: provided.minSamplesPerPolicy ?? DEFAULT_BENCHMARK_THRESHOLDS.minSamplesPerPolicy,
    };
    return this.mutate(owner, (state) => {
      const snapshot = state.snapshots.find((item) => item.snapshotId === body.snapshotId);
      if (!snapshot) fail('snapshot_not_found', 404);
      const contentHash = hash({
        benchmarkId: body.benchmarkId,
        name: body.name,
        description: body.description ?? null,
        snapshotId: body.snapshotId,
        snapshotContentHash: snapshot!.contentHash,
        baselinePolicyVersion: body.baselinePolicyVersion,
        thresholds,
      });
      const existing = state.benchmarks.find((item) => item.benchmarkId === body.benchmarkId);
      if (existing) {
        if (existing.contentHash !== contentHash) fail('benchmark_conflict', 409);
        return { revision: state.revision, benchmark: existing, created: false };
      }
      if (state.benchmarks.length >= ROBOT_EPISODE_LIMITS.maxBenchmarksPerOwner) fail('benchmark_limit', 409);
      const revision = state.revision + 1;
      const record: RobotBenchmarkRecord = {
        benchmarkId: body.benchmarkId,
        name: body.name,
        ...(body.description !== undefined ? { description: body.description } : {}),
        snapshotId: body.snapshotId,
        snapshotContentHash: snapshot!.contentHash,
        baselinePolicyVersion: body.baselinePolicyVersion,
        thresholds,
        contentHash,
        createdAt: iso(this.clock()),
        createdBy: state.ownerHash,
        recordedRevision: revision,
      };
      state.benchmarks.push(record);
      state.revision = revision;
      return { revision: state.revision, benchmark: record, created: true };
    });
  }

  async listBenchmarkRuns(owner: string, benchmarkId: string): Promise<{ revision: number; runs: RobotBenchmarkRunRecord[] }> {
    const state = await this.read(ownerDigest(owner));
    if (!state.benchmarks.some((item) => item.benchmarkId === benchmarkId)) fail('benchmark_not_found', 404);
    const runs = state.benchmarkRuns
      .filter((item) => item.benchmarkId === benchmarkId)
      .sort((a, b) => b.recordedRevision - a.recordedRevision);
    return { revision: state.revision, runs: clone(runs) };
  }

  async runBenchmark(owner: string, benchmarkId: string, input: unknown): Promise<{ revision: number; run: RobotBenchmarkRunRecord; created: boolean }> {
    const parsed = benchmarkRunInputSchema.safeParse(input);
    if (!parsed.success) fail('invalid_benchmark_run');
    const body = parsed.data;
    const requestHash = hash({ benchmarkId, candidatePolicyVersion: body.candidatePolicyVersion });
    return this.mutate(owner, async (state) => {
      const benchmark = state.benchmarks.find((item) => item.benchmarkId === benchmarkId);
      if (!benchmark) fail('benchmark_not_found', 404);
      if (body.runId) {
        const existing = state.benchmarkRuns.find((item) => item.runId === body.runId);
        if (existing) {
          if (existing.benchmarkId !== benchmark!.benchmarkId || existing.requestHash !== requestHash) fail('run_conflict', 409);
          return { revision: state.revision, run: existing!, created: false };
        }
      }
      if (state.benchmarkRuns.length >= ROBOT_EPISODE_LIMITS.maxBenchmarkRunsPerOwner) fail('benchmark_run_limit', 409);
      const snapshotMeta = state.snapshots.find((item) => item.snapshotId === benchmark!.snapshotId);
      if (!snapshotMeta) fail('corrupt_snapshot', 503);
      if (snapshotMeta!.contentHash !== benchmark!.snapshotContentHash) fail('corrupt_snapshot', 503);
      const snapshot = await this.readSnapshotDocument(snapshotMeta!);
      const baseline = policyMetrics(benchmark!.baselinePolicyVersion, snapshot.episodes);
      const candidate = policyMetrics(body.candidatePolicyVersion, snapshot.episodes);
      const evaluation = evaluateBenchmark(benchmark!, baseline, candidate);
      const revision = state.revision + 1;
      const run: RobotBenchmarkRunRecord = {
        runId: body.runId ?? randomUUID(),
        benchmarkId: benchmark!.benchmarkId,
        snapshotId: benchmark!.snapshotId,
        snapshotContentHash: benchmark!.snapshotContentHash,
        baselinePolicyVersion: benchmark!.baselinePolicyVersion,
        candidatePolicyVersion: body.candidatePolicyVersion,
        sourceRevision: state.revision,
        baseline,
        candidate,
        ...evaluation,
        gate: evaluation.gate as RobotBenchmarkGate,
        requestHash,
        createdAt: iso(this.clock()),
        createdBy: state.ownerHash,
        recordedRevision: revision,
      };
      state.benchmarkRuns.push(run);
      state.revision = revision;
      return { revision: state.revision, run, created: true };
    });
  }

  /* ------------------------ perception diagnoses ------------------------- */

  async ingestPerceptionDiagnosis(owner: string, input: unknown): Promise<{ revision: number; diagnosis: RobotPerceptionDiagnosisRecord; created: boolean }> {
    const parsed = perceptionDiagnosisInputSchema.safeParse(input);
    if (!parsed.success) fail('invalid_perception_diagnosis');
    const body = parsed.data;
    const fingerprint = perceptionFingerprint(body);
    return this.mutate(owner, (state) => {
      const existing = state.perceptionDiagnoses.find((item) => item.diagnosisId === body.diagnosisId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) fail('diagnosis_conflict', 409);
        return { revision: state.revision, diagnosis: existing, created: false };
      }
      if (state.perceptionDiagnoses.length >= ROBOT_EPISODE_LIMITS.maxPerceptionDiagnosesPerOwner) fail('diagnosis_limit', 409);
      const failureType = ROBOT_PERCEPTION_VERDICT_FAILURE_TYPE[body.verdict];
      const revision = state.revision + 1;
      const record: RobotPerceptionDiagnosisRecord = {
        diagnosisId: body.diagnosisId,
        source: body.source,
        ...(body.experimentId !== undefined ? { experimentId: body.experimentId } : {}),
        ...(body.runId !== undefined ? { runId: body.runId } : {}),
        ...(body.episodeId !== undefined ? { episodeId: body.episodeId } : {}),
        ...(body.robotId !== undefined ? { robotId: body.robotId } : {}),
        ...(body.frameId !== undefined ? { frameId: body.frameId } : {}),
        ...(body.frameHash !== undefined ? { frameHash: body.frameHash } : {}),
        ...(body.model !== undefined ? { model: body.model } : {}),
        verdict: body.verdict,
        failureType,
        failureDomain: failureType ? 'perception_input' : null,
        failureLayer: failureType ? ROBOT_FAILURE_TYPE_LAYER[failureType] : null,
        qualityFlags: [...new Set(body.qualityFlags ?? [])],
        ...(body.failurePhase !== undefined ? { failurePhase: body.failurePhase } : {}),
        ...(body.metrics !== undefined ? { metrics: body.metrics } : {}),
        adjustments: body.adjustments ?? 0,
        goalSatisfied: body.goalSatisfied ?? false,
        ...(body.startedAt !== undefined ? { startedAt: body.startedAt } : {}),
        ...(body.endedAt !== undefined ? { endedAt: body.endedAt } : {}),
        evidenceRefs: body.evidenceRefs ?? [],
        fingerprint,
        receivedAt: iso(this.clock()),
        recordedRevision: revision,
      };
      state.perceptionDiagnoses.push(record);
      state.revision = revision;
      return { revision: state.revision, diagnosis: record, created: true };
    });
  }

  async listPerceptionDiagnoses(owner: string, filter: RobotPerceptionDiagnosisFilter = {}): Promise<{ revision: number; diagnoses: RobotPerceptionDiagnosisRecord[] }> {
    const state = await this.read(ownerDigest(owner));
    const limit = Math.max(1, Math.min(200, filter.limit ?? 100));
    const diagnoses = state.perceptionDiagnoses
      .filter((item) => {
        if (filter.source && item.source !== filter.source) return false;
        if (filter.verdict && item.verdict !== filter.verdict) return false;
        if (filter.experimentId && item.experimentId !== filter.experimentId) return false;
        if (filter.runId && item.runId !== filter.runId) return false;
        if (filter.episodeId && item.episodeId !== filter.episodeId) return false;
        return true;
      })
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || a.diagnosisId.localeCompare(b.diagnosisId))
      .slice(0, limit);
    return { revision: state.revision, diagnoses: clone(diagnoses) };
  }

  async getPerceptionDiagnosis(owner: string, diagnosisId: string): Promise<{ revision: number; diagnosis: RobotPerceptionDiagnosisRecord }> {
    const state = await this.read(ownerDigest(owner));
    const diagnosis = state.perceptionDiagnoses.find((item) => item.diagnosisId === diagnosisId);
    if (!diagnosis) fail('diagnosis_not_found', 404);
    return { revision: state.revision, diagnosis: clone(diagnosis!) };
  }

  /* -------------------------------- export ------------------------------- */

  /**
   * Portable ledger bundle for external projection (object storage / PostgreSQL).
   * Full when sinceRevision = 0; otherwise only records updated after that
   * revision. Snapshot documents are verified and included in full.
   */
  async exportBundle(owner: string, sinceRevision = 0) {
    const since = Number.isSafeInteger(sinceRevision) && sinceRevision > 0 ? sinceRevision : 0;
    const state = await this.read(ownerDigest(owner));
    const pick = <T extends { recordedRevision: number }>(items: T[]): T[] =>
      clone(since === 0 ? items : items.filter((item) => item.recordedRevision > since));
    const skills = pick(state.skills);
    const episodes = pick(state.episodes);
    const benchmarkRuns = pick(state.benchmarkRuns);
    const benchmarks = pick(state.benchmarks);
    const perceptionDiagnoses = pick(state.perceptionDiagnoses);
    const snapshotMetas = since === 0
      ? state.snapshots
      : state.snapshots.filter((item) => item.recordedRevision > since);
    const snapshots: RobotEpisodeSnapshotDocument[] = [];
    for (const meta of snapshotMetas) {
      const current = state.snapshots.find((item) => item.snapshotId === meta.snapshotId);
      if (current) snapshots.push(await this.readSnapshotDocument(current));
    }
    const content = {
      contract: ROBOT_EPISODE_CONTRACT,
      revision: state.revision,
      sinceRevision: since,
      full: since === 0,
      skills,
      episodes,
      snapshots,
      benchmarks,
      benchmarkRuns,
      perceptionDiagnoses,
    };
    const sha256 = hash(content);
    return {
      ...content,
      generatedAt: iso(this.clock()),
      manifest: {
        counts: {
          skills: skills.length,
          episodes: episodes.length,
          snapshots: snapshots.length,
          benchmarks: benchmarks.length,
          benchmarkRuns: benchmarkRuns.length,
          perceptionDiagnoses: perceptionDiagnoses.length,
        },
        sha256,
      },
    };
  }

  private snapshotDirectory(ownerHash: string): string {
    return join(this.stateDir, 'snapshots', ownerHash);
  }

  private async writeSnapshotDocument(ownerHash: string, document: RobotEpisodeSnapshotDocument): Promise<RobotEpisodeSnapshotDocument> {
    const text = JSON.stringify({ sha256: hash(document), payload: document });
    if (Buffer.byteLength(text) > ROBOT_EPISODE_LIMITS.maxSnapshotBytes) fail('snapshot_quota', 409);
    const snapshotsRoot = join(this.stateDir, 'snapshots');
    const directory = this.snapshotDirectory(ownerHash);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    for (const candidate of [snapshotsRoot, directory]) {
      const info = await lstat(candidate);
      if (!info.isDirectory() || info.isSymbolicLink()) fail('unsafe_state_path', 503);
    }
    await chmod(directory, 0o700);
    const target = join(directory, document.snapshotId + '.json');
    const temporary = join(directory, '.' + document.snapshotId + '.' + randomUUID() + '.tmp');
    try {
      const file = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      try {
        await file.writeFile(text);
        await file.sync();
      } finally {
        await file.close();
      }
      try {
        // Atomic create-only link: an existing snapshot file is never overwritten.
        await link(temporary, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
          const existing = await this.readSnapshotDocumentByPath(target, document.snapshotId, ownerHash);
          if (existing.contentHash !== document.contentHash) fail('snapshot_conflict', 409);
          return existing;
        }
        throw error;
      }
      await chmod(target, 0o600);
      const directoryHandle = await open(directory, constants.O_RDONLY);
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
      return document;
    } finally {
      await unlink(temporary).catch((error) => {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
      });
    }
  }

  private async readSnapshotDocument(meta: RobotEpisodeSnapshotMeta): Promise<RobotEpisodeSnapshotDocument> {
    const target = join(this.snapshotDirectory(meta.createdBy), meta.snapshotId + '.json');
    const document = await this.readSnapshotDocumentByPath(target, meta.snapshotId, meta.createdBy);
    if (document.contentHash !== meta.contentHash) fail('corrupt_snapshot', 503);
    return document;
  }

  private async readSnapshotDocumentByPath(target: string, snapshotId: string, ownerHash: string): Promise<RobotEpisodeSnapshotDocument> {
    try {
      const directory = await lstat(this.snapshotDirectory(ownerHash));
      if (!directory.isDirectory() || directory.isSymbolicLink()) fail('unsafe_state_path', 503);
      const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
      let document: RobotEpisodeSnapshotDocument;
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > ROBOT_EPISODE_LIMITS.maxSnapshotBytes) fail('corrupt_snapshot', 503);
        const envelope = snapshotEnvelopeSchema.safeParse(JSON.parse(await file.readFile('utf8')));
        if (!envelope.success || hash(envelope.data.payload) !== envelope.data.sha256) fail('corrupt_snapshot', 503);
        document = envelope.data.payload;
        if (snapshotContentHash(document) !== document.contentHash) fail('corrupt_snapshot', 503);
        if (document.snapshotId !== snapshotId || document.createdBy !== ownerHash) fail('corrupt_snapshot', 503);
      } finally {
        await file.close();
      }
      return document;
    } catch (error) {
      if (error instanceof RobotEpisodeError) throw error;
      fail('corrupt_snapshot', 503);
    }
  }

  private async snapshotMembership(meta: RobotEpisodeSnapshotMeta): Promise<Set<string>> {
    const key = meta.snapshotId + ':' + meta.contentHash;
    const cached = this.snapshotMembers.get(key);
    if (cached) return cached;
    const document = await this.readSnapshotDocument(meta);
    const members = new Set(document.episodes.map((item) => item.episodeId));
    if (this.snapshotMembers.size > 200) this.snapshotMembers.clear();
    this.snapshotMembers.set(key, members);
    return members;
  }

  private async read(ownerHash: string): Promise<RobotEpisodeState> {
    try {
      const directory = await lstat(this.stateDir);
      if (!directory.isDirectory() || directory.isSymbolicLink()) fail('unsafe_state_path', 503);
      const file = await open(join(this.stateDir, ownerHash + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > ROBOT_EPISODE_LIMITS.maxStateBytes) fail('corrupt_state', 503);
        const envelope = envelopeSchema.safeParse(JSON.parse(await file.readFile('utf8')));
        if (!envelope.success || hash(envelope.data.payload) !== envelope.data.sha256) fail('corrupt_state', 503);
        if (envelope.data.payload.ownerHash !== ownerHash) fail('corrupt_state', 503);
        return envelope.data.payload;
      } finally {
        await file.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return {
          schemaVersion: 1,
          ownerHash,
          revision: 1,
          skills: [],
          episodes: [],
          snapshots: [],
          benchmarks: [],
          benchmarkRuns: [],
          perceptionDiagnoses: [],
        };
      }
      if (error instanceof RobotEpisodeError) throw error;
      fail('corrupt_state', 503);
    }
  }

  private async save(state: RobotEpisodeState): Promise<void> {
    const text = JSON.stringify({ sha256: hash(state), payload: state });
    if (Buffer.byteLength(text) > ROBOT_EPISODE_LIMITS.maxStateBytes) fail('state_quota', 409);
    const target = join(this.stateDir, state.ownerHash + '.json');
    const temporary = join(this.stateDir, '.' + state.ownerHash + '.' + randomUUID() + '.tmp');
    try {
      const file = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      try {
        await file.writeFile(text);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, target);
      await chmod(target, 0o600);
      const directory = await open(this.stateDir, constants.O_RDONLY);
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } finally {
      await unlink(temporary).catch((error) => {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
      });
    }
  }

  private async mutate<T>(owner: string, operation: (state: RobotEpisodeState) => T | Promise<T>): Promise<T> {
    const digest = ownerDigest(owner);
    await mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    const info = await lstat(this.stateDir);
    if (!info.isDirectory() || info.isSymbolicLink()) fail('unsafe_state_path', 503);
    await chmod(this.stateDir, 0o700);
    const previous = pendingWrites.get(digest) ?? Promise.resolve();
    let complete!: () => void;
    const gate = new Promise<void>((done) => { complete = done; });
    const tail = previous.then(() => gate);
    pendingWrites.set(digest, tail);
    await previous;
    try {
      const state = await this.read(digest);
      const result = await operation(state);
      await this.save(state);
      return clone(result);
    } finally {
      complete();
      if (pendingWrites.get(digest) === tail) pendingWrites.delete(digest);
    }
  }
}

export function createRobotEpisodeService(options: RobotEpisodeServiceOptions = {}): RobotEpisodeService {
  return new RobotEpisodeService(options);
}

let configuredRobotEpisodeService: RobotEpisodeService | undefined;
export function getConfiguredRobotEpisodeService(): RobotEpisodeService {
  return configuredRobotEpisodeService ??= createRobotEpisodeService();
}
