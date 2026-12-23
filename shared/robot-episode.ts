/**
 * Robot skill contract + episode receipt contract (rdk.robot-episode.v1).
 *
 * Boundary: this contract describes *what happened* (a registered skill
 * declaration and an execution receipt). It never carries actuation commands,
 * safety-limit enforcement or raw sensor payloads. The executor/robot runtime
 * owns execution and safety interlocks; d-obs only stores low-sensitivity
 * structured fields and asset references.
 */

export const ROBOT_EPISODE_CONTRACT = 'rdk.robot-episode.v1' as const;
export const ROBOT_SNAPSHOT_CONTRACT = 'rdk.robot-episode.snapshot.v1' as const;
export const ROBOT_PERCEPTION_DIAGNOSIS_CONTRACT = 'rdk.perception-diagnosis.v1' as const;
export const ROBOT_EPISODE_API = '/api/ops/observability/robot-episodes' as const;

/** Same scenarioKey across sim/real is the only pairing key; the platform does not schedule runs. */
export const ROBOT_TASK_ENVIRONMENTS = ['sim', 'real'] as const;
export type RobotTaskEnvironment = (typeof ROBOT_TASK_ENVIRONMENTS)[number];

/**
 * Control layers follow the temporal hierarchy of embodied systems:
 * task (Sys 2, <1Hz planning) -> policy (Sys 1, 10–30Hz action) -> control (Sys 0, 50–100Hz).
 * The platform never ingests Sys 0 raw streams; only aggregated windows/receipts.
 */
export const ROBOT_CONTROL_LAYERS = ['task', 'policy', 'control'] as const;
export type RobotControlLayer = (typeof ROBOT_CONTROL_LAYERS)[number];
export const ROBOT_CONTROL_LAYER_LABELS: Record<RobotControlLayer, string> = {
  task: '任务决策 (Sys 2)',
  policy: '动作策略 (Sys 1)',
  control: '全身运控 (Sys 0)',
};
export const ROBOT_FAILURE_LAYERS = ['task', 'policy', 'control', 'unknown'] as const;
export type RobotFailureLayer = (typeof ROBOT_FAILURE_LAYERS)[number];
export const ROBOT_FAILURE_LAYER_LABELS: Record<RobotFailureLayer, string> = {
  ...ROBOT_CONTROL_LAYER_LABELS,
  unknown: '未知层',
};
/** Provenance of the data source; environment sim/real remains the pairing dimension. */
export const ROBOT_DATA_SOURCES = ['real_robot', 'simulation', 'teleoperation', 'human_video', 'synthetic', 'other'] as const;
export type RobotDataSource = (typeof ROBOT_DATA_SOURCES)[number];

export const ROBOT_EPISODE_STATUSES = ['succeeded', 'failed', 'aborted', 'timeout'] as const;
export type RobotEpisodeStatus = (typeof ROBOT_EPISODE_STATUSES)[number];

/** Attribution domains (coarse); skill/episode failure types map onto these by default. */
export const ROBOT_FAILURE_DOMAINS = [
  'model_decision',
  'perception_input',
  'hardware_link',
  'deployment_perf',
  'interface_contract',
  'environment',
  'unknown',
] as const;
export type RobotFailureDomain = (typeof ROBOT_FAILURE_DOMAINS)[number];

export const ROBOT_FAILURE_TYPES = [
  'collision',
  'slip',
  'occlusion',
  'perception_degraded',
  'comm_interrupted',
  'model_timeout',
  'contact_force_anomaly',
  'grasp_failed',
  'localization_lost',
  'safety_intervention',
  'contract_violation',
  'hardware_fault',
  'policy_error',
  'unknown',
] as const;
export type RobotFailureType = (typeof ROBOT_FAILURE_TYPES)[number];

/** Default control layer per failure type; an operator may override on confirmation. */
export const ROBOT_FAILURE_TYPE_LAYER: Record<RobotFailureType, RobotFailureLayer> = {
  collision: 'control',
  slip: 'control',
  occlusion: 'policy',
  perception_degraded: 'policy',
  comm_interrupted: 'control',
  model_timeout: 'policy',
  contact_force_anomaly: 'control',
  grasp_failed: 'policy',
  localization_lost: 'policy',
  safety_intervention: 'control',
  contract_violation: 'task',
  hardware_fault: 'control',
  policy_error: 'policy',
  unknown: 'unknown',
};

/** Default attribution domain per failure type; an operator may override on confirmation. */
export const ROBOT_FAILURE_TYPE_DOMAIN: Record<RobotFailureType, RobotFailureDomain> = {
  collision: 'environment',
  slip: 'environment',
  occlusion: 'perception_input',
  perception_degraded: 'perception_input',
  comm_interrupted: 'hardware_link',
  model_timeout: 'deployment_perf',
  contact_force_anomaly: 'hardware_link',
  grasp_failed: 'model_decision',
  localization_lost: 'perception_input',
  safety_intervention: 'interface_contract',
  contract_violation: 'interface_contract',
  hardware_fault: 'hardware_link',
  policy_error: 'model_decision',
  unknown: 'unknown',
};

export const ROBOT_FAILURE_TYPE_LABELS: Record<RobotFailureType, string> = {
  collision: '碰撞',
  slip: '打滑',
  occlusion: '遮挡',
  perception_degraded: '感知退化（过曝/欠曝/色偏/噪声/对焦等）',
  comm_interrupted: '通信中断',
  model_timeout: '模型超时',
  contact_force_anomaly: '接触力异常',
  grasp_failed: '抓取失败',
  localization_lost: '定位丢失',
  safety_intervention: '安全拦截',
  contract_violation: '技能契约违反',
  hardware_fault: '硬件故障',
  policy_error: '策略决策错误',
  unknown: '未知',
};

export const ROBOT_EPISODE_ASSET_KINDS = [
  'raw_frame',
  'video',
  'rosbag',
  'pointcloud',
  'log',
  'trajectory',
  'other',
] as const;
export type RobotEpisodeAssetKind = (typeof ROBOT_EPISODE_ASSET_KINDS)[number];

export const ROBOT_SKILL_APPROVAL_MODES = ['none', 'operator', 'two_person', 'safety_controller'] as const;
export type RobotSkillApprovalMode = (typeof ROBOT_SKILL_APPROVAL_MODES)[number];

export const ROBOT_SKILL_PARAMETER_TYPES = ['number', 'string', 'boolean', 'enum', 'object'] as const;
export type RobotSkillParameterType = (typeof ROBOT_SKILL_PARAMETER_TYPES)[number];

export interface RobotSkillParameterSpec {
  type: RobotSkillParameterType;
  required?: boolean;
  description?: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
}

/** Error code owned by the skill's executor; receipt failureType stays a closed taxonomy. */
export interface RobotSkillErrorCodeSpec {
  code: string;
  description: string;
  retryable: boolean;
}

/** Declarative safety expectations. The platform records them; it does not enforce them. */
export interface RobotSkillSafetySpec {
  approval: RobotSkillApprovalMode;
  emergencyStop: boolean;
  limits?: {
    maxLinearSpeedMps?: number;
    maxAngularSpeedRadps?: number;
    maxForceN?: number;
    maxPayloadKg?: number;
  };
}

export interface RobotSkillContractInput {
  skillId: string;
  version: string;
  displayName?: string;
  description?: string;
  parameters: Record<string, RobotSkillParameterSpec>;
  preconditions: string[];
  errorCodes: RobotSkillErrorCodeSpec[];
  timeoutMs: number;
  retry: {
    maxAttempts: number;
    backoffMs: number;
    idempotent: boolean;
  };
  safety: RobotSkillSafetySpec;
}

export interface RobotSkillContractRecord extends RobotSkillContractInput {
  contentHash: string;
  registeredAt: string;
  registeredBy: string;
  /** Ledger revision that last recorded this contract (used by incremental export). */
  recordedRevision: number;
}

/** Reference to a platform-managed data asset; raw frames/videos/rosbags never enter the receipt. */
export interface RobotEpisodeAssetRef {
  assetId: string;
  kind: RobotEpisodeAssetKind;
  sha256?: string;
}

/** Per-layer latency reported by the executor; bounded scalars only. */
export interface RobotLayerLatencyMs {
  task?: number;
  policy?: number;
  control?: number;
}

/** Cross-layer events aggregated by the runtime (counts only, never raw signals). */
export interface RobotCrossLayerEvents {
  replans: number;
  takeovers: number;
  safetyStops: number;
}

export interface RobotCrossLayerEventsInput {
  replans?: number;
  takeovers?: number;
  safetyStops?: number;
}

export interface RobotEpisodeInput {
  episodeId: string;
  taskId?: string;
  robotId: string;
  skillId: string;
  skillVersion: string;
  /** Policy / model version that drove the skill (for regression comparison). */
  policyVersion?: string;
  /** Model/policy artifact hash for reproducibility, not just a version string. */
  modelHash?: string;
  environment: RobotTaskEnvironment;
  /** Data origin (real robot, simulation, teleoperation, ...). */
  dataSource?: RobotDataSource;
  /** Pairs the same scenario across sim and real; bounded opaque key. */
  scenarioKey?: string;
  /** Simulation harness version and seed; needed to reproduce sim samples. */
  simHarnessVersion?: string;
  simSeed?: string | number;
  startedAt: string;
  endedAt: string;
  status: RobotEpisodeStatus;
  /** Reported cause of a non-succeeded episode (closed taxonomy, includes 'unknown'). */
  failureType?: RobotFailureType;
  /** Reported control layer of the failure; defaults from failureType. */
  failureLayer?: RobotFailureLayer;
  recoveryCount?: number;
  attempts?: number;
  /** Optional link into the existing trace store. */
  traceId?: string;
  spanId?: string;
  /** Contract-level parameters only: scalar values, bounded key count, never free-form payloads. */
  params?: Record<string, string | number | boolean>;
  /** Per-layer latency in milliseconds (task/policy/control). */
  layerLatencyMs?: RobotLayerLatencyMs;
  /** Cross-layer events: replans (policy→task), takeovers, safety stops. */
  crossLayerEvents?: RobotCrossLayerEventsInput;
  assetRefs?: RobotEpisodeAssetRef[];
}

export interface RobotEpisodeRecord {
  episodeId: string;
  taskId?: string;
  robotId: string;
  skillId: string;
  skillVersion: string;
  policyVersion?: string;
  modelHash?: string;
  environment: RobotTaskEnvironment;
  dataSource?: RobotDataSource;
  scenarioKey?: string;
  simHarnessVersion?: string;
  simSeed?: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  status: RobotEpisodeStatus;
  failureType: RobotFailureType | null;
  failureDomain: RobotFailureDomain | null;
  failureLayer: RobotFailureLayer | null;
  recoveryCount: number;
  attempts: number;
  traceId?: string;
  spanId?: string;
  params?: Record<string, string | number | boolean>;
  layerLatencyMs?: RobotLayerLatencyMs;
  crossLayerEvents: RobotCrossLayerEvents;
  assetRefs: RobotEpisodeAssetRef[];
  /** Canonical hash of the submitted content, used for idempotent replay. */
  fingerprint: string;
  receivedAt: string;
  /** Operator-confirmed attribution; never overwritten by automation. */
  confirmedFailureType: RobotFailureType | null;
  confirmedFailureDomain: RobotFailureDomain | null;
  confirmedFailureLayer: RobotFailureLayer | null;
  confirmedAt: string | null;
  /** Ledger revision that last recorded this receipt or its confirmation. */
  recordedRevision: number;
}

export interface RobotEpisodeFailureSummary {
  failureType: RobotFailureType;
  domain: RobotFailureDomain;
  count: number;
}

export interface RobotEpisodeEnvironmentSummary {
  environment: RobotTaskEnvironment;
  total: number;
  succeeded: number;
  successRate: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
}

export interface RobotEpisodeSimRealPair {
  scenarioKey: string;
  sim: { total: number; successRate: number | null; avgDurationMs: number | null };
  real: { total: number; successRate: number | null; avgDurationMs: number | null };
  /** real successRate minus sim successRate, null when either side has no samples. */
  successRateDelta: number | null;
}

export interface RobotEpisodeFailureLayerSummary {
  layer: RobotFailureLayer;
  count: number;
}

export interface RobotEpisodeLayerLatencySummary {
  environment: RobotTaskEnvironment;
  layer: RobotControlLayer;
  samples: number;
  avgMs: number;
}

export interface RobotEpisodeCrossLayerSummary {
  replans: number;
  takeovers: number;
  safetyStops: number;
  episodesWithIntervention: number;
}

/** Conversion funnel from receipts to reproducible failure samples. */
export interface RobotEpisodeFunnel {
  total: number;
  failures: number;
  confirmedFailures: number;
  confirmedRate: number | null;
  failuresWithAssets: number;
  /**
   * Confirmed failure with scenarioKey, policyVersion, asset refs and, for sim,
   * harness version + seed. This is the "reproducible sample" gate, not a benchmark.
   */
  reproducibleFailures: number;
  reproducibleRate: number | null;
  provenance: {
    withPolicyVersion: number;
    withModelHash: number;
    withScenarioKey: number;
    withAssets: number;
  };
}

export interface RobotEpisodeSummary {
  total: number;
  succeeded: number;
  failed: number;
  successRate: number | null;
  failureTypes: RobotEpisodeFailureSummary[];
  failureLayers: RobotEpisodeFailureLayerSummary[];
  recovery: { episodesWithRecovery: number; totalRecoveries: number; avgPerEpisode: number | null };
  latency: { p50Ms: number | null; p95Ms: number | null; maxMs: number | null };
  byEnvironment: RobotEpisodeEnvironmentSummary[];
  layerLatency: RobotEpisodeLayerLatencySummary[];
  crossLayer: RobotEpisodeCrossLayerSummary;
  funnel: RobotEpisodeFunnel;
  simRealPairs: RobotEpisodeSimRealPair[];
  generatedAt: string;
}

export const ROBOT_EPISODE_LIMITS = {
  maxEpisodesPerOwner: 2000,
  maxSkillsPerOwner: 300,
  maxStateBytes: 16 * 1024 * 1024,
  maxParams: 24,
  maxAssetRefs: 32,
  maxPreconditions: 16,
  maxErrorCodes: 32,
  maxParameters: 32,
  maxSnapshotsPerOwner: 50,
  maxSnapshotBytes: 16 * 1024 * 1024,
  maxBenchmarksPerOwner: 100,
  maxBenchmarkRunsPerOwner: 500,
  maxPerceptionDiagnosesPerOwner: 2000,
} as const;

/* -------------------------------------------------------------------------- */
/* Frozen episode snapshots (immutable dataset snapshots with lineage)        */
/* -------------------------------------------------------------------------- */

export interface RobotEpisodeSnapshotFilter {
  status?: RobotEpisodeStatus;
  failureType?: RobotFailureType;
  failureLayer?: RobotFailureLayer;
  skillId?: string;
  environment?: RobotTaskEnvironment;
  scenarioKey?: string;
  robotId?: string;
  policyVersion?: string;
  /** Only failures confirmed by an operator. */
  confirmedOnly?: boolean;
  /** Only failures that pass the reproducible-sample gate. */
  reproducibleOnly?: boolean;
}

export interface RobotEpisodeSnapshotInput {
  snapshotId: string;
  name: string;
  description?: string;
  /** Freeze exactly these episodes; mutually exclusive with `filter`. */
  episodeIds?: string[];
  /**
   * Freeze every episode matching this filter at creation time. The selection
   * is resolved once and stored in the snapshot file; later ledger changes do
   * not alter the frozen content.
   */
  filter?: RobotEpisodeSnapshotFilter;
}

export interface RobotEpisodeSnapshotSelection {
  kind: 'explicit' | 'filter';
  filter?: RobotEpisodeSnapshotFilter;
}

export interface RobotEpisodeSnapshotMeta {
  snapshotId: string;
  name: string;
  description?: string;
  /** Content hash of the frozen snapshot payload (episodes + selection). */
  contentHash: string;
  /** Hash of the creation request, used for idempotent replay. */
  requestHash: string;
  sourceRevision: number;
  episodeCount: number;
  selection: RobotEpisodeSnapshotSelection;
  createdAt: string;
  createdBy: string;
  recordedRevision: number;
}

export interface RobotEpisodeSnapshotDocument extends RobotEpisodeSnapshotMeta {
  contract: typeof ROBOT_SNAPSHOT_CONTRACT;
  episodes: RobotEpisodeRecord[];
}

/* -------------------------------------------------------------------------- */
/* Benchmarks and regression gates                                            */
/* -------------------------------------------------------------------------- */

export const ROBOT_BENCHMARK_GATE_DECISIONS = ['pass', 'fail', 'insufficient_data'] as const;
export type RobotBenchmarkGateDecision = (typeof ROBOT_BENCHMARK_GATE_DECISIONS)[number];

export const ROBOT_BENCHMARK_GATE_REASONS = [
  'insufficient_samples',
  'success_rate_regression',
  'new_failure_type',
  'latency_regression',
  'recovery_regression',
  'scenario_coverage_regression',
] as const;
export type RobotBenchmarkGateReasonCode = (typeof ROBOT_BENCHMARK_GATE_REASONS)[number];

export interface RobotBenchmarkThresholds {
  /** Minimum allowed successRate(candidate) − successRate(baseline); default −0.05. */
  minSuccessRateDelta: number;
  /** Maximum allowed p95 latency increase in ms; null disables the check. */
  maxP95LatencyDeltaMs: number | null;
  /** Maximum allowed increase in average recovery count; null disables the check. */
  maxAvgRecoveryDelta: number | null;
  /** Fail when the candidate shows a failure type absent in the baseline. */
  failOnNewFailureType: boolean;
  /** Fail when the candidate misses a scenarioKey covered by the baseline. */
  requireSameScenarioCoverage: boolean;
  /** Minimum episodes per policy side; below this the gate is insufficient_data. */
  minSamplesPerPolicy: number;
}

export interface RobotBenchmarkThresholdsInput {
  minSuccessRateDelta?: number;
  maxP95LatencyDeltaMs?: number;
  maxAvgRecoveryDelta?: number;
  failOnNewFailureType?: boolean;
  requireSameScenarioCoverage?: boolean;
  minSamplesPerPolicy?: number;
}

export interface RobotBenchmarkInput {
  benchmarkId: string;
  name: string;
  description?: string;
  snapshotId: string;
  baselinePolicyVersion: string;
  thresholds?: RobotBenchmarkThresholdsInput;
}

export interface RobotBenchmarkRecord {
  benchmarkId: string;
  name: string;
  description?: string;
  snapshotId: string;
  /** Snapshot content hash pinned at creation; gates always evaluate this frozen data. */
  snapshotContentHash: string;
  baselinePolicyVersion: string;
  thresholds: RobotBenchmarkThresholds;
  contentHash: string;
  createdAt: string;
  createdBy: string;
  recordedRevision: number;
}

export interface RobotBenchmarkPolicyMetrics {
  policyVersion: string;
  episodes: number;
  succeeded: number;
  successRate: number | null;
  failureTypes: RobotEpisodeFailureSummary[];
  failureLayers: RobotEpisodeFailureLayerSummary[];
  p50Ms: number | null;
  p95Ms: number | null;
  avgRecoveryCount: number | null;
  scenarioKeys: string[];
}

export interface RobotBenchmarkGateReason {
  code: RobotBenchmarkGateReasonCode;
  detail: string;
}

export interface RobotBenchmarkGate {
  decision: RobotBenchmarkGateDecision;
  reasons: RobotBenchmarkGateReason[];
}

export interface RobotBenchmarkRunInput {
  /** Optional client idempotency key; generated when omitted. */
  runId?: string;
  candidatePolicyVersion: string;
}

export interface RobotBenchmarkRunRecord {
  runId: string;
  benchmarkId: string;
  snapshotId: string;
  snapshotContentHash: string;
  baselinePolicyVersion: string;
  candidatePolicyVersion: string;
  /** Ledger revision at the time the run was recorded (evaluation uses the frozen snapshot). */
  sourceRevision: number;
  baseline: RobotBenchmarkPolicyMetrics;
  candidate: RobotBenchmarkPolicyMetrics;
  delta: {
    successRate: number | null;
    p50Ms: number | null;
    p95Ms: number | null;
    avgRecoveryCount: number | null;
  };
  newFailureTypes: RobotFailureType[];
  resolvedFailureTypes: RobotFailureType[];
  missingScenarios: string[];
  extraScenarios: string[];
  gate: RobotBenchmarkGate;
  requestHash: string;
  createdAt: string;
  createdBy: string;
  recordedRevision: number;
}

export interface RobotBenchmarkListItem extends RobotBenchmarkRecord {
  runCount: number;
  latestRun: RobotBenchmarkRunRecord | null;
}

/* -------------------------------------------------------------------------- */
/* Perception diagnosis receipts (vision workshop / ISP diagnostics)          */
/* -------------------------------------------------------------------------- */

/** Closed source list; new perception diagnosis producers must be added here explicitly. */
export const ROBOT_PERCEPTION_DIAGNOSIS_SOURCES = ['vision_workshop', 'other'] as const;
export type RobotPerceptionDiagnosisSource = (typeof ROBOT_PERCEPTION_DIAGNOSIS_SOURCES)[number];

export const ROBOT_PERCEPTION_VERDICTS = ['healthy', 'perception_degraded', 'occlusion', 'inconclusive'] as const;
export type RobotPerceptionVerdict = (typeof ROBOT_PERCEPTION_VERDICTS)[number];

/** Mapping from diagnosis verdict onto the closed robot failure taxonomy. */
export const ROBOT_PERCEPTION_VERDICT_FAILURE_TYPE: Record<RobotPerceptionVerdict, RobotFailureType | null> = {
  healthy: null,
  perception_degraded: 'perception_degraded',
  occlusion: 'occlusion',
  inconclusive: null,
};

export const ROBOT_PERCEPTION_QUALITY_FLAGS = [
  'overexposed',
  'underexposed',
  'color_cast',
  'noise',
  'defocus',
  'occlusion',
  'low_contrast',
  'motion_blur',
] as const;
export type RobotPerceptionQualityFlag = (typeof ROBOT_PERCEPTION_QUALITY_FLAGS)[number];

export const ROBOT_PERCEPTION_FAILURE_PHASES = ['snapshot', 'capture', 'model', 'apply', 'restore'] as const;
export type RobotPerceptionFailurePhase = (typeof ROBOT_PERCEPTION_FAILURE_PHASES)[number];

export interface RobotPerceptionDiagnosisInput {
  diagnosisId: string;
  source: RobotPerceptionDiagnosisSource;
  experimentId?: string;
  runId?: string;
  /** Optional correlation with a robot episode receipt. */
  episodeId?: string;
  robotId?: string;
  frameId?: string;
  /** SHA-256 of the diagnosed frame, when the producer archived one. */
  frameHash?: string;
  model?: string;
  verdict: RobotPerceptionVerdict;
  qualityFlags?: RobotPerceptionQualityFlag[];
  /** Phase where the diagnosis run failed; only meaningful for inconclusive runs. */
  failurePhase?: RobotPerceptionFailurePhase;
  /** Bounded scalar measurements (<= 24 keys), never raw images or free text. */
  metrics?: Record<string, string | number | boolean>;
  adjustments?: number;
  goalSatisfied?: boolean;
  startedAt?: string;
  endedAt?: string;
  evidenceRefs?: RobotEpisodeAssetRef[];
}

export interface RobotPerceptionDiagnosisRecord {
  diagnosisId: string;
  source: RobotPerceptionDiagnosisSource;
  experimentId?: string;
  runId?: string;
  episodeId?: string;
  robotId?: string;
  frameId?: string;
  frameHash?: string;
  model?: string;
  verdict: RobotPerceptionVerdict;
  failureType: RobotFailureType | null;
  failureDomain: RobotFailureDomain | null;
  failureLayer: RobotFailureLayer | null;
  qualityFlags: RobotPerceptionQualityFlag[];
  failurePhase?: RobotPerceptionFailurePhase;
  metrics?: Record<string, string | number | boolean>;
  adjustments: number;
  goalSatisfied: boolean;
  startedAt?: string;
  endedAt?: string;
  evidenceRefs: RobotEpisodeAssetRef[];
  fingerprint: string;
  receivedAt: string;
  recordedRevision: number;
}
