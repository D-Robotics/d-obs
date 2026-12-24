/**
 * 视觉工作台领域模型（叶子模块）：实验账本、设备操作、验收、AI 调试运行与标定任务共享的类型和纯数据 schema。
 *
 * 本模块是视觉工作台内部依赖图的汇点：只依赖 `zod` 与 Node 内建模块，不得引用任何兄弟模块。
 * 运行时类与函数（`VisionWorkshopError`、`VisionDeviceRegistry`、验收求值、恢复状态等）留在各自模块，
 * 由它们单向引用这里；不要在本文件里加入任何需要执行兄弟代码的定义。
 */
import { z } from 'zod';

// ---- 数值执行器与统计词汇（gamma-transform / model / quality） ----
/** An explicitly declared numeric actuator over a qualified common AUTO table.
 * Strength is a derived control, never an SDK scalar or an optical sharpness metric.
 */
export type VisionGammaBandTransform = {
  kind: 'x5-common-auto-gamma-band-v1'; lower: number; upper: number; activeRows: number;
  sourceCurve: number[]; gainGrid: number[]; snapshotId: string; layoutHash: string;
};
export type VisionNumericPrecision = 'float32' | 'seconds-float32-us';
export type VisionIspPatch = { path: string; value: number; reason: string };
export type VisionCameraContext = {
  board?: string; sensorVendor?: string; sensorModel?: string; sdkVersion?: string;
  cameraInterface?: string; cameraMode?: string;
};
export interface VisionOutputRoi { x: number; y: number; width: number; height: number }
export interface VisionLumaPercentiles { p01: number; p05: number; p50: number; p95: number; p99: number }
export interface VisionBlockStatistic { row: number; column: number; meanLuma: number; nearBlackRatio: number; nearWhiteRatio: number }
export interface VisionBlockGrid { rows: number; columns: number; blocks: VisionBlockStatistic[] }
export interface VisionOutputStatistics {
  pixelCount: number;
  sampledPixels: number;
  meanLuma: number;
  stdLuma: number;
  nearBlackRatio: number;
  nearWhiteRatio: number;
  /** Nearest-rank luma percentiles of the same sampled encoded pixels. */
  percentiles?: VisionLumaPercentiles;
  /** Mean HSV saturation (0..1) of sampled encoded pixels; an observation, not calibrated chroma. */
  meanSaturation?: number;
  /** Mean RGB of low-saturation mid-tone pixels (gray-world neutral estimate); a scene-dependent observation. */
  neutralChannelMeans?: { r: number; g: number; b: number };
  /** Share of sampled pixels used for neutralChannelMeans (saturation <= 0.12, luma 0.05..0.95). */
  neutralPixelRatio?: number;
  /** 3×3 block summary over the ROI in encoded code values; may reveal localized clipping. */
  blockGrid?: VisionBlockGrid;
  edgeGradientMean?: number;
  flatPatchNoiseProxy?: number;
  channelMeans: { r: number; g: number; b: number };
  lumaHistogram: number[];
  channelHistograms: { r: number[]; g: number[]; b: number[] };
  roi: VisionOutputRoi;
  method: 'png-output-statistics';
  limitations: string[];
}
export interface VisionRgbImage { width: number; height: number; rgb: Buffer }
export interface VisionDebugRegionStatistics extends Pick<VisionOutputStatistics,
  'roi' | 'sampledPixels' | 'meanLuma' | 'nearBlackRatio' | 'nearWhiteRatio' | 'edgeGradientMean' | 'flatPatchNoiseProxy'> {
  /** Zero-based row and column from the top-left of the encoded image. */
  row: number;
  column: number;
}

// ---- 设备操作目录与相机控制（device） ----
export const VISION_DEVICE_OPERATIONS = ['probe', 'pipeline_validate', 'bringup', 'capture_raw', 'process_raw', 'apply_tuning', 'preview_start', 'preview_stop', 'preview_frame', 'capture_frame', 'controls_get', 'controls_set', 'restore_tuning', 'tuning_get', 'tuning_load', 'tuning_export', 'calibration_apply'] as const;
export type VisionDeviceOperation = typeof VISION_DEVICE_OPERATIONS[number];
export type VisionCameraControl = { value: number; min: number; max: number; step?: number; writable: boolean; active?: boolean; nativeName?: string; unit?: string; nativePrecision?: VisionNumericPrecision; nativeLinePeriodUs?: number; nativeFixedScale?: number; nativeLog2GainSteps?: number; qualificationRequired?: string; boundsSource?: 'operator-policy'; evidenceRef?: string } | { value: boolean; writable: boolean; active?: boolean; nativeName?: string; unit?: string; qualificationRequired?: string };
export type VisionCameraControls = Record<string, VisionCameraControl>;
export interface VisionDeviceProfile {
  id: string; label: string; board: string; sensorModel: string; sdkVersion: string; operations: VisionDeviceOperation[];
  sensorVendor?: string; cameraInterface?: string; cameraMode?: string;
  previewModes?: Array<'camera' | 'bpu-detection'>;
}

// ---- 项目验收的输入 schema 与记录（delivery） ----
const text = (max: number) => z.string().trim().min(1).max(max).refine(value => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value), 'Control characters are not allowed');
export const visionAcceptanceCriterionInput = z.object({
  id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/), label: text(160),
  kind: z.enum(['visual', 'measurement']), required: z.boolean(), unit: text(80).optional(),
  operator: z.enum(['lte', 'gte', 'between']).optional(), minimum: z.number().finite().optional(), maximum: z.number().finite().optional(), method: text(1000).optional(),
}).strict().superRefine((criterion, ctx) => {
  const bad = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  if (criterion.kind === 'visual') {
    if (criterion.operator || criterion.minimum !== undefined || criterion.maximum !== undefined || criterion.unit) bad('Visual criteria cannot claim numerical measurements');
  } else {
    if (!criterion.operator || !criterion.unit || !criterion.method) bad('Measurements require an explicit operator, unit and method');
    if (criterion.operator === 'lte' && (criterion.maximum === undefined || criterion.minimum !== undefined)) bad('lte requires only maximum');
    if (criterion.operator === 'gte' && (criterion.minimum === undefined || criterion.maximum !== undefined)) bad('gte requires only minimum');
    if (criterion.operator === 'between' && (criterion.minimum === undefined || criterion.maximum === undefined || criterion.minimum > criterion.maximum)) bad('between requires ordered minimum and maximum');
  }
});
export const visionAcceptancePlanInput = z.object({ scene: text(120), lighting: text(1000), criteria: z.array(visionAcceptanceCriterionInput).min(1).max(32) }).strict().superRefine((plan, ctx) => {
  if (!plan.criteria.some(item => item.required) || new Set(plan.criteria.map(item => item.id)).size !== plan.criteria.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'At least one required criterion and unique criterion IDs are required' });
});
export const visionAcceptanceRecordInput = z.object({
  planId: z.string().uuid(), candidateId: text(80), imageIds: z.array(z.string().uuid()).min(1).max(8),
  observations: z.array(z.object({ criterionId: text(64), value: z.number().finite().optional(), verdict: z.enum(['pass', 'fail']).optional(), notes: text(2000).optional() }).strict()).min(1).max(32),
  report: text(16000).optional(), notes: text(2000).optional(),
}).strict().superRefine((record, ctx) => {
  if (new Set(record.imageIds).size !== record.imageIds.length || new Set(record.observations.map(item => item.criterionId)).size !== record.observations.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Duplicate evidence or criteria are not allowed' });
});
export type VisionAcceptanceCriterion = z.infer<typeof visionAcceptanceCriterionInput>;
export type VisionAcceptancePlan = z.infer<typeof visionAcceptancePlanInput> & { id: string; createdAt: string };
export interface VisionAcceptanceImage { id: string; hash: string; tuningHash?: string; scene?: string; source: 'uploaded' | 'runner'; createdAt: string }
export interface VisionAcceptanceRecord extends z.infer<typeof visionAcceptanceRecordInput> {
  id: string; createdAt: string; tuningHash: string; evidenceImages: VisionAcceptanceImage[];
  recordedBy: string; source: 'operator_recorded'; measurementAuthenticity: 'unverified'; reportSha256?: string; hash: string;
  outcomes: Array<{ criterionId: string; met: boolean | null; value?: number; verdict?: 'pass' | 'fail' }>;
}

// ---- AI 调试：模型侧图像/决策契约与持久化运行记录（ai-model / ai-debug） ----
export interface VisionAiDebugImage {
  mimeType: 'image/png' | 'image/jpeg'; contentBase64: string;
  provenance?: { width: number; height: number; sourceWidth: number; sourceHeight: number; sourceSha256: string; sha256: string; method: 'area-average-png-preview' };
}
export interface VisionAiDebugDecision {
  source: 'model'; model: string; modelInput: 'camera_images_controls_and_history';
  action: 'adjust' | 'keep' | 'restore' | 'stop'; values?: Record<string, number | boolean>; patches?: VisionIspPatch[]; notes: string;
  assessment: { improved: boolean; sceneUsable: boolean; goalSatisfied: boolean; issue: 'exposure' | 'color' | 'blur' | 'noise' | 'scene' | 'acceptable' | 'unknown'; reason: string; regressions?: Array<'noise' | 'detail' | 'color' | 'exposure'> };
  done: boolean;
  validationWarnings?: string[];
}
export interface VisionAiDebugObservation {
  frameId: string; frameHash: string; controls: VisionCameraControls; statistics: VisionOutputStatistics; tuningHash: string; modelPreview?: VisionAiDebugImage['provenance'];
  regions?: VisionDebugRegionStatistics[];
}
export interface VisionAiDebugSnapshot {
  controls: VisionCameraControls; tuning: VisionJsonObject; rules?: VisionNumericRule[]; hash: string; frameId?: string; frameHash?: string; iteration?: number; reason?: string; assessment?: VisionAiDebugDecision['assessment'];
}
export interface VisionAiDebugIteration {
  index: number; source: 'model'; model: string; modelInput: 'camera_images_controls_and_history'; tool: 'camera_debug_decision'; validationWarnings?: string[]; action: VisionAiDebugDecision['action']; notes: string;
  assessment: VisionAiDebugDecision['assessment']; before: VisionAiDebugObservation;
  requestedValues?: Record<string, number | boolean>; requestedPatches?: VisionIspPatch[]; readback?: VisionCameraControls; readbackHash?: string; after?: VisionAiDebugObservation; createdAt: string;
  blockedRepeatedAdjustments?: VisionIspPatch[];
}
export interface VisionAiDebugRun {
  id: string; source: 'model'; tool: 'camera_debug_decision'; status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled' | 'interrupted';
  goal: string; maxRounds: number; adjustmentCount: number; iterations: VisionAiDebugIteration[];
  operations: Array<{ operationId: string; jobId?: string; status: 'completed' | 'failed'; receipt?: Record<string, unknown>; error?: string; createdAt: string }>;
  original?: VisionAiDebugSnapshot; best?: VisionAiDebugSnapshot;
  final?: { controls: VisionCameraControls; frameId?: string; frameHash?: string; restored: boolean; reason: string; hash?: string; imageError?: string; streamVerification?: 'verified' | 'unverified' | 'failed'; visualVerification: 'unverified' };
  cancelRequested: boolean; stopReason?: string; error?: string; restorationError?: string; goalSatisfied?: boolean;
  failurePhase?: 'snapshot' | 'capture' | 'model' | 'apply' | 'restore';
  createdAt: string; updatedAt: string; completedAt?: string;
}

// ---- 实验账本（service） ----
export type VisionJsonValue = null | boolean | number | string | VisionJsonValue[] | VisionJsonObject;
export interface VisionJsonObject { [key: string]: VisionJsonValue }
export interface VisionNumericRule { path: string; label: string; min: number; max: number; step?: number; precision?: 'float32' | 'seconds-float32-us'; nativeLinePeriodUs?: number; nativeFixedScale?: number; nativeLog2GainSteps?: number; transform?: VisionGammaBandTransform }
export interface VisionParameterPatch { path: string; value: number; reason: string }
export interface VisionRawMetadata {
  scene: string;
  width: number;
  height: number;
  bitDepth: 8 | 10 | 12 | 14 | 16;
  bayer: 'RGGB' | 'BGGR' | 'GRBG' | 'GBRG';
  packing: 'unpacked16le' | 'mipi-raw10' | 'mipi-raw12';
  stride: number;
  blackLevel: number;
  whiteLevel: number;
  exposureUs?: number;
  gain?: number;
}
export interface VisionCameraIdentity { board?: string; sensorVendor?: string; sensorModel?: string; sdkVersion?: string; cameraInterface?: string; cameraMode?: string }
export interface VisionExperimentInput extends VisionCameraIdentity { title: string; goal: string; targetId?: string }
export interface VisionBaseline { id: string; hash: string; tuning: VisionJsonObject; rules: VisionNumericRule[]; createdAt: string }
export interface VisionRawSample { id: string; filename: string; hash: string; byteLength: number; metadata: VisionRawMetadata; source: 'uploaded' | 'runner'; adapterId?: string; createdAt: string }
export interface VisionCameraFrame extends VisionCameraIdentity {
  id: string; filename: string; mimeType: 'image/png' | 'image/jpeg'; hash: string; byteLength: number;
  width: number; height: number; adapterId: string; source: 'runner'; scene?: string;
  controls?: VisionCameraControls; tuningHash?: string; candidateId?: string; capturedAt?: string;
  verification: 'unverified'; createdAt: string;
}
export interface VisionCandidate {
  id: string; title: string; hash: string; tuning: VisionJsonObject; patches: VisionParameterPatch[];
  baselineId: string; baselineHash: string; sampleIds: string[]; sampleHashes: string[]; frameIds: string[]; frameHashes: string[]; modelInput?: string;
  source: 'model' | 'manual' | 'diagnostic'; model?: string; diagnosticSource?: string; verification: 'unverified'; createdAt: string;
}
export interface VisionProcessedImage {
  id: string; sampleId: string; candidateId?: string; filename: string; mimeType: 'image/png' | 'image/jpeg';
  hash: string; byteLength: number; width: number; height: number; tuningHash?: string; source: 'uploaded' | 'runner'; adapterId?: string; verification: 'unverified'; createdAt: string;
}
export interface VisionEvaluation { id: string; imageId: string; rating: 1 | 2 | 3 | 4 | 5; notes: string; source: 'manual'; createdAt: string }
export interface VisionComparison {
  id: string; baselineImageId: string; candidateImageId: string; sampleId: string; candidateId: string;
  baselineImageHash: string; candidateImageHash: string; baselineTuningHash: string; candidateTuningHash: string;
  source: 'computed'; method: 'png-output-comparison'; metrics: VisionJsonObject; createdAt: string;
}
export interface VisionDeviceRunInput extends VisionCameraIdentity {
  operation: VisionDeviceOperation;
  adapterId: string; sensorModel: string; sdkVersion?: string; status: 'completed' | 'failed';
  candidateId?: string; sampleId?: string; evidence: VisionJsonObject;
}
export interface VisionDeviceRun extends VisionDeviceRunInput { id: string; createdAt: string }
export interface VisionExperiment extends VisionCameraIdentity {
  id: string; title: string; goal: string;
  targetId?: string; baseline: VisionBaseline | null; baselineHistory: VisionBaseline[];
  samples: VisionRawSample[]; candidates: VisionCandidate[]; processedImages: VisionProcessedImage[]; cameraFrames: VisionCameraFrame[];
  evaluations: VisionEvaluation[]; comparisons: VisionComparison[]; deviceRuns: VisionDeviceRun[]; aiDebugRuns: VisionAiDebugRun[]; selectedCandidateId: string | null; bytesStored: number; createdAt: string; updatedAt: string;
  acceptancePlan?: VisionAcceptancePlan; acceptancePlans?: VisionAcceptancePlan[]; acceptanceRecords?: VisionAcceptanceRecord[];
  deliveryTargetId?: string; vendorArtifacts?: VisionVendorArtifact[];
  archivedEffectLibraries?: VisionArchivedEffectLibrary[];
}
export interface VisionEffectLibraryFile { id: string; filename: string; hash: string; byteLength: number; createdAt: string }
export interface VisionVendorArtifact extends VisionEffectLibraryFile { bindingHash: string; sourceReadbackHash: string; artifactRole: 'vendor_effect_library_candidate' }
export interface VisionArchivedEffectLibrary extends VisionEffectLibraryFile { artifactRole: 'sdk_archived_effect_library' }
export type VisionExperimentIndexEntry = Pick<VisionExperiment, 'id' | 'title' | 'targetId' | 'sensorModel' | 'createdAt' | 'updatedAt' | 'selectedCandidateId'> & {
  counts: { samples: number; cameraFrames: number; candidates: number };
};

// ---- 标定任务契约：引擎、输入 schema 与持久化任务（calibration） ----
export const calibrationEngines = ['numpy', 'ispstudio', 'ispcal-lsc'] as const;
export type CalibrationEngine = typeof calibrationEngines[number];
export type CalibrationExecutor = `cpu-offline-${CalibrationEngine}`;
export const uuid = z.string().uuid();
export const label = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
export const finite = z.number().finite();
export const roi = z.object({ x: z.number().int().min(0), y: z.number().int().min(0), width: z.number().int().min(1), height: z.number().int().min(1) }).strict();
const captureSchema = z.object({
  target: z.enum(['lens_covered_dark', 'neutral_uniform_flat_field', 'neutral_gray_card', 'neutral_dot_chart']),
  source: z.enum(['recorded-camera-artifact', 'synthetic-fixture']),
  preprocessing: z.literal('sensor_raw_unprocessed'), sensorMode: label,
  exposureUs: finite.min(1).max(60_000_000), analogGain: finite.min(.0001).max(65_536),
  lightBlocked: z.boolean().optional(), illuminantId: label.optional(), colorTemperatureK: finite.min(1000).max(25000).optional(), roi: roi.optional(),
  illuminationUniformity: z.object({ method: z.literal('independent_meter_grid'), luxSamples: z.array(finite.positive()).min(5).max(256) }).strict().optional(),
}).strict();
const blackLevels = z.object({ R: finite.min(0).max(65534), Gr: finite.min(0).max(65534), Gb: finite.min(0).max(65534), B: finite.min(0).max(65534) }).strict();
export const optionsSchema = z.object({
  blackLevels: blackLevels.optional(), grid: z.object({ rows: z.number().int().min(2).max(33), cols: z.number().int().min(2).max(33) }).strict().optional(),
  maxDarkFraction: finite.min(.001).max(.5).optional(), maxFrameDriftCodes: finite.min(0).max(65535).optional(),
  maxIlluminationRelativeSpread: finite.min(.001).max(.5).optional(), maxGain: finite.min(1).max(32).optional(),
  maxCellRelativeMad: finite.min(.001).max(.5).optional(), maxFrameRelativeSpread: finite.min(.001).max(.5).optional(),
  maxCondition: finite.min(1).max(10000).optional(), maxRmse: finite.min(.000001).max(.5).optional(),
  reference: z.enum(['srgb', 'rec709', 'linear', 'custom']).optional(), customCurve: z.array(finite.min(0).max(1)).min(33).max(4097).optional(),
  tonePoints: z.array(z.tuple([finite.min(0).max(1), finite.min(0).max(1)])).max(32).optional(),
  bitDepth: z.number().int().min(8).max(16).optional(), lutNodes: z.union([z.literal(65), z.literal(129), z.literal(257)]).optional(),
  lutSize: z.number().int().min(16).max(1024).optional(), maxFitSignalFraction: finite.min(.4).max(.99).optional(),
  dotPolarity: z.enum(['bright', 'dark']).optional(), minDots: z.number().int().min(4).max(256).optional(), maxDots: z.number().int().min(9).max(1024).optional(),
  polynomialOrder: z.union([z.literal(2), z.literal(3)]).optional(), maxShiftPx: finite.min(.05).max(64).optional(), maxResidualPx: finite.min(.001).max(16).optional(),
  minDotAreaPlanePx: z.number().int().min(1).max(4096).optional(),
}).strict();
/** CPU offline calibration operations. Only the first four have SDK apply bindings. */
export const calibrationTaskOperations = ['blc', 'lsc', 'ccm', 'awb', 'gamma', 'noise', 'ca'] as const;
export const inputSchema = z.object({ sampleId: uuid.optional(), artifactId: uuid.optional(), capture: captureSchema.optional() }).strict()
  .refine(row => Boolean(row.sampleId) !== Boolean(row.artifactId), 'Supply exactly one owned artifact/sample ID');
export const taskInput = z.object({ operation: z.enum(calibrationTaskOperations), engine: z.enum(calibrationEngines).optional(), inputs: z.array(inputSchema).max(32), options: optionsSchema.optional() }).strict()
  .refine(row => row.operation === 'gamma' ? row.inputs.length === 0 : row.inputs.length >= 1, 'Gamma takes no inputs; other operations require 1-32 inputs');
type Capture = z.infer<typeof captureSchema>;
export type TaskInput = z.infer<typeof taskInput>;
export type VisionCalibrationInput = { artifactId: string; sha256: string; bytes: number; kind: 'raw-sample' | 'measurement'; metadata?: VisionRawMetadata; capture?: Capture; source: string };
export type VisionCalibrationTask = {
  id: string; operation: TaskInput['operation']; status: 'queued' | 'running' | 'completed' | 'failed' | 'interrupted';
  engine?: CalibrationEngine; engineSourceSha256?: string;
  inputs: VisionCalibrationInput[]; options: z.infer<typeof optionsSchema>; createdAt: string; updatedAt: string;
  attempt: number; hardwareVerification: 'unverified'; qualityVerification: 'unverified';
  result?: { sha256: string; outputSha256: string; bytes: number }; error?: string;
  execution?: { executor: CalibrationExecutor; exitCode: number | null; termination?: 'timeout' | 'output_limit' | 'process_error' }; submittedManifestSha256?: string;
};

// ---- 盲评会话与投票（blind review） ----
/** 单实验最多保存的盲评会话数。 */
export const VISION_BLIND_REVIEW_MAX_REVIEWS_PER_EXPERIMENT = 50;
/** 单次盲评最多保存的投票数。 */
export const VISION_BLIND_REVIEW_MAX_VOTES = 500;
/** 评审者标识（reviewerId）最大长度。 */
export const VISION_BLIND_REVIEW_REVIEWER_MAX_LENGTH = 64;
export interface VisionBlindReviewImageMeta { width: number; height: number; sha256: string; }
export interface VisionBlindReviewReveal { A: 'before' | 'after'; B: 'before' | 'after'; beforeFrameId: string; afterFrameId: string; }
/** One vote persisted by the service; reviewerId is null for anonymous votes. */
export interface VisionBlindReviewVoteRecord {
  voteId: string; reviewerId: string | null; preference: 'A' | 'B' | 'tie';
  confidence: number; notes: string; submittedAt: string;
}
/** Stored blind-review session: the reveal mapping stays server side for the organizer. */
export interface VisionBlindReviewRecord {
  reviewId: string; experimentId: string; createdAt: string; reveal: VisionBlindReviewReveal;
  images: { A: VisionBlindReviewImageMeta; B: VisionBlindReviewImageMeta };
  pageSha256: string; votes: VisionBlindReviewVoteRecord[];
}
