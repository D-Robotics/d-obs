import { VISION_CALIBRATION_OPERATIONS } from './vision-workshop-calibration-operations.js';
export { VISION_CALIBRATION_OPERATIONS } from './vision-workshop-calibration-operations.js';
/** Owned CPU calibration jobs. This module never executes an ISP/device write. */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, open, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import type { Request, Response, Router } from 'express';
import { z, ZodError } from 'zod';
import type { McpTool } from '../observability/agent-mcp.js';
import { requireVisionWorkshopAccess, visionWorkshopOwner } from './vision-workshop-access.js';
import { requireOpsMutationGuard } from '../monitoring/observability-route-kit.js';
import { executePlatformOperation, registerPlatformOperations } from '../monitoring/platform-operations.js';
import type { PlatformOperationMetadata } from '../monitoring/platform-operation-types.js';
import { VISION_WORKSHOP_API } from './vision-workshop-operations.js';
import { calibrationEngines, calibrationTaskOperations, finite, label, optionsSchema, roi, taskInput, uuid, type CalibrationExecutor, type TaskInput, type VisionCalibrationInput, type VisionCalibrationTask, type VisionExperiment } from './vision-workshop-domain-types.js';
import { VisionWorkshopError, type VisionWorkshopService } from './vision-workshop-service.js';
import type { VisionDeviceRegistry } from './vision-workshop-device.js';
import { visionCalibrationMapping } from './vision-workshop-calibration-mapping.js';
import { projectVisionMcpPayload } from './vision-workshop-mcp-projection.js';

export const VISION_CALIBRATION_CONTRACT = 'rdk.vision-calibration.v1';
export const VISION_CALIBRATION_API = VISION_WORKSHOP_API + '/experiments/:id/calibration';
const TASK_SCHEMA = 'rdk.x5-calibration-task.v1';
const RESULT_SCHEMA = 'rdk.x5-calibration-result.v1';
const MIB = 1024 * 1024;
const MAX_JSON = MIB;
const MAX_OUTPUT = 2 * MIB;
const MAX_STATE = 8 * MIB;
const MAX_DATASET = 256 * MIB;
const verifiedSourceAdapters = { ispstudio: 'rdk.ispstudio-kernels.v1', 'ispcal-lsc': 'rdk.ispcal-lsc.v1' } as const;
const pinnedIspcalCommit = '889d1a02e8a4eaca16b4df44cc54b24ab7a100f0';
type CalibrationSource = {
  id: keyof typeof verifiedSourceAdapters; adapter: string; sourceSha256: string; sourceCommit?: string;
  entrypoint: string; runtime: string; scope: string;
};
// Only reviewed static algorithm codes can cross the subprocess boundary.
const ALGORITHM_ERRORS = new Set([
  'engine_invalid', 'ispstudio_unavailable', 'ispstudio_source_changed', 'ispstudio_mesh_minimum_six_nodes', 'ispstudio_computation_failed', 'ispstudio_ccm_eighteen_training_patches_required', 'ispstudio_ccm_chromatic_training_order_required', 'ispstudio_ccm_not_converged',
  'ispcal_lsc_unavailable', 'ispcal_lsc_source_changed', 'ispcal_lsc_mesh_minimum_six_nodes', 'ispcal_lsc_operation_unsupported',
  'artifact_bytes_required', 'artifact_or_dataset_id_invalid', 'artifact_reference_invalid', 'at_least_three_frames_required',
  'awb_conflicting_temperature_labels', 'awb_explicit_gray_card_roi_required', 'awb_gains_invalid_or_unstable', 'awb_gray_card_low_signal_or_texture', 'awb_gray_card_saturated', 'awb_green_channels_inconsistent', 'awb_multiple_recorded_illuminants_required',
  'ca_capture_mismatch', 'ca_dot_contrast_insufficient', 'ca_dot_polarity_invalid', 'ca_frame_count_invalid', 'ca_insufficient_detected_dots', 'ca_insufficient_valid_dots', 'ca_polynomial_fit_residual_exceeded', 'ca_polynomial_order_invalid',
  'gamma_custom_curve_invalid', 'gamma_lut_nodes_invalid', 'gamma_reference_unsupported', 'gamma_tone_points_invalid',
  'ispstudio_gamma_reference_unsupported', 'ispstudio_operation_unsupported',
  'noise_at_least_three_dark_frames_required', 'noise_at_least_two_frames_per_flat_level_required', 'noise_flat_levels_not_distinct', 'noise_flat_or_dark_capture_required', 'noise_gain_fit_invalid', 'noise_insufficient_unsaturated_samples', 'noise_light_signal_nonpositive', 'noise_two_flat_field_levels_required',
  'blocked_light_dark_capture_required', 'ccm_duplicate_patch', 'ccm_explicit_reference_illumination_required', 'ccm_explicit_split_required', 'ccm_invalid_or_saturated_rgb', 'ccm_overlapping_patch_rois', 'ccm_rank_or_condition_invalid', 'ccm_recorded_linear_chart_required', 'ccm_reference_encoding_required', 'ccm_roi_outside_image', 'ccm_training_and_heldout_required', 'ccm_training_or_heldout_residual_exceeded',
  'dark_sample_light_leak_saturation_or_drift', 'dataset_byte_limit', 'dataset_or_file_invalid', 'dependency_numpy_missing', 'duplicate_artifact_reference',
  'flat_field_gain_limit', 'flat_field_grid_under_sampled', 'flat_field_low_signal_or_texture', 'flat_field_saturated', 'flat_field_temporally_unstable', 'four_channel_black_levels_required',
  'illumination_measurements_invalid', 'illumination_nonuniform', 'independent_uniform_illumination_evidence_required', 'input_hash_mismatch', 'input_hash_required', 'invalid_integer', 'invalid_number',
  'local_artifact_map_invalid', 'local_artifact_missing', 'measurement_json_invalid', 'mixed_capture_modes_or_exposure', 'mixed_flat_field_illuminants', 'nonfinite_json', 'one_ccm_measurement_artifact_required',
  'raw_exact_byte_count_required', 'raw_layout_invalid', 'raw_metadata_invalid', 'raw_packing_invalid', 'raw_pixel_exceeds_bit_depth', 'recorded_capture_conditions_required', 'recorded_roi_required', 'reference_rgb_invalid', 'roi_bounds_or_bayer_alignment_invalid', 'task_manifest_invalid', 'task_manifest_limit', 'task_operation_or_inputs_invalid',
].map(code => 'calibration_' + code));
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const measurementSchema = z.object({
  target: z.literal('recorded_color_chart'), measurementSpace: z.literal('camera-linear-rgb'), preprocessing: z.string().trim().min(1).max(300),
  referenceEncoding: z.enum(['srgb', 'linear-srgb']), referenceWhitePoint: z.literal('D65'), referenceIlluminantId: label,
  imageWidth: z.number().int().min(2).max(8192), imageHeight: z.number().int().min(2).max(8192),
  illuminant: z.object({ id: label, colorTemperatureK: finite.min(1000).max(25000), source: z.enum(['recorded-camera-artifact', 'synthetic-fixture']) }).strict(),
  patches: z.array(z.object({ patchId: label, sourceArtifactId: uuid, roi, measuredLinearRgb: z.tuple([finite.min(0).lt(.995), finite.min(0).lt(.995), finite.min(0).lt(.995)]), referenceRgb: z.tuple([finite.min(0).max(1), finite.min(0).max(1), finite.min(0).max(1)]), split: z.enum(['train', 'heldout']) }).strict()).min(9).max(256),
}).strict();
const assetInput = z.object({ measurement: measurementSchema }).strict();
const autoSampleList = z.object({ sampleIds: z.array(uuid).min(1).max(32), sensorMode: label.optional(), source: z.enum(['recorded-camera-artifact', 'synthetic-fixture']).optional() }).strict();
const autoGrid = z.object({ rows: z.number().int().min(2).max(33), cols: z.number().int().min(2).max(33) }).strict();
const autoInput = z.object({
  materials: z.object({
    dark: autoSampleList.extend({ lightBlocked: z.boolean().optional() }).strict().optional(),
    flat: autoSampleList.extend({ illuminantId: label, luxSamples: z.array(finite.positive()).min(5).max(256), grid: autoGrid.optional() }).strict().optional(),
    gray: z.object({
      sensorMode: label.optional(), source: z.enum(['recorded-camera-artifact', 'synthetic-fixture']).optional(),
      groups: z.array(z.object({ illuminantId: label, colorTemperatureK: finite.min(1000).max(25000), roi, sampleIds: z.array(uuid).min(1).max(32) }).strict()).min(1).max(16),
    }).strict().optional(),
    chart: z.object({ assetId: uuid }).strict().optional(),
    dotChart: autoSampleList.optional(),
  }).strict(),
  engines: z.object({ blc: z.enum(calibrationEngines).optional(), lsc: z.enum(calibrationEngines).optional(), ccm: z.enum(calibrationEngines).optional(), awb: z.enum(calibrationEngines).optional(), gamma: z.enum(calibrationEngines).optional(), noise: z.enum(calibrationEngines).optional(), ca: z.enum(calibrationEngines).optional() }).strict().optional(),
  options: z.object({ blc: optionsSchema.optional(), lsc: optionsSchema.optional(), ccm: optionsSchema.optional(), awb: optionsSchema.optional(), gamma: optionsSchema.optional(), noise: optionsSchema.optional(), ca: optionsSchema.optional() }).strict().optional(),
}).strict();
type AutoInput = z.infer<typeof autoInput>;
type AutoStep = { operation: TaskInput['operation']; status: 'completed' | 'failed' | 'skipped'; taskId?: string; engine?: string; method?: string; outputSha256?: string; error?: string; summary?: Record<string, unknown> };
type CaptureMaterial = { sensorMode?: string; source?: 'recorded-camera-artifact' | 'synthetic-fixture' };
type CaptureConditions = { target: 'lens_covered_dark' | 'neutral_uniform_flat_field' | 'neutral_gray_card' | 'neutral_dot_chart'; source: string; sensorMode: string; extra?: Record<string, unknown> };
export type VisionCalibrationAsset = { id: string; kind: 'ccm-measurement'; sha256: string; bytes: number; createdAt: string; source: 'recorded-measurements'; verification: 'unverified'; sourceArtifacts: Array<{ id: string; sha256: string; kind: string }> };
export type VisionCalibrationResult = {
  schema: typeof RESULT_SCHEMA; datasetId: string; operation: TaskInput['operation']; executor: CalibrationExecutor; format: 'sdk-neutral-calibration-values-v1'; status: 'computed';
  algorithm?: CalibrationSource;
  hardwareVerification: 'unverified'; qualityVerification: 'unverified'; taskManifestSha256: string; outputSha256: string;
  inputArtifacts: Array<{ artifactId: string; sha256: string; bytes: number }>;
  /** Optional only for archived legacy results; newly executed jobs require it. */
  inputProfile?: { schema: 'rdk.calibration-input-profile.v1'; inputs: Array<Record<string, unknown>> };
  parameters: { method: string; values: unknown; constraints: string[]; [key: string]: unknown }; provenanceLimitation: string;
};
type StoredTask = VisionCalibrationTask & { coordinatorPid?: number };
type Store = { schema: typeof VISION_CALIBRATION_CONTRACT; assets: VisionCalibrationAsset[]; tasks: StoredTask[] };
export type VisionCalibrationOptions = {
  service: () => VisionWorkshopService; devices: () => VisionDeviceRegistry; requestDevices?: (request: Request) => VisionDeviceRegistry;
  /** Trusted server configuration only; never read from request arguments. */
  stateDir?: string; scriptPath?: string; pythonExecutable?: string; timeoutMs?: number; ispstudioRoot?: string; ispcalRepository?: string;
};
const locks = new Map<string, Promise<void>>();
const activeJobs = new Set<string>();
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
function fail(code: string, status = 400): never { throw new VisionWorkshopError('vision_calibration_' + code, 'Calibration request or evidence is unavailable', status); }
function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function boundedJson(value: unknown, max = MAX_JSON): Buffer {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > max) fail('json_limit', 413);
  return bytes;
}
async function readBounded(filename: string, max: number): Promise<Buffer> {
  const descriptor = await open(filename, 'r');
  try {
    const info = await descriptor.stat(); if (!info.isFile() || info.size > max) fail('asset_limit', 413);
    const bytes = Buffer.alloc(info.size + 1); let total = 0;
    while (total < bytes.length) { const { bytesRead } = await descriptor.read(bytes, total, bytes.length - total, total); if (!bytesRead) break; total += bytesRead; }
    if (total !== info.size) fail('asset_changed', 409);
    return bytes.subarray(0, total);
  } finally { await descriptor.close(); }
}
async function atomicFile(filename: string, bytes: Buffer): Promise<void> {
  const temporary = filename + '.' + randomUUID() + '.tmp';
  const descriptor = await open(temporary, 'wx', 0o600);
  try { await descriptor.writeFile(bytes); await descriptor.sync(); } finally { await descriptor.close(); }
  try { await rename(temporary, filename); } finally { await rm(temporary, { force: true }); }
}
function visible(task: StoredTask): VisionCalibrationTask { const { coordinatorPid: _private, ...output } = task; return structuredClone(output); }
function processAlive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; } }
/** Preserve Python's exact float/Unicode bytes when removing the self-hash field. */
function verifyOutputHash(bytes: Buffer, expected: string): void {
  const text = bytes.toString('utf8'); if (!Buffer.from(text).equals(bytes) || text[0] !== '{' || text.at(-1) !== '}') fail('output_hash_invalid', 502);
  const parts: string[] = []; let begin = 1; let depth = 0; let quoted = false; let escaped = false;
  for (let index = 1; index < text.length - 1; index++) {
    const character = text[index];
    if (quoted) { if (escaped) escaped = false; else if (character === '\\') escaped = true; else if (character === '"') quoted = false; }
    else if (character === '"') quoted = true;
    else if (character === '[' || character === '{') depth++;
    else if (character === ']' || character === '}') depth--;
    else if (character === ',' && depth === 0) { parts.push(text.slice(begin, index)); begin = index + 1; }
  }
  parts.push(text.slice(begin, -1)); const retained: string[] = []; let hashes = 0;
  for (const part of parts) {
    const property: unknown = JSON.parse('{' + part + '}'); if (!isRecord(property) || Object.keys(property).length !== 1) fail('output_hash_invalid', 502);
    if (Object.hasOwn(property, 'outputSha256')) { if (property.outputSha256 !== expected) fail('output_hash_invalid', 502); hashes++; }
    else retained.push(part);
  }
  if (hashes !== 1 || sha('{' + retained.join(',') + '}') !== expected) fail('output_hash_invalid', 502);
}

export class VisionCalibrationService {
  private readonly scriptPath: string;
  private readonly python: string;
  private readonly timeout: number;
  private readonly ispstudioRoot: string | undefined;
  private readonly ispcalRepository: string | undefined;
  constructor(private readonly config: VisionCalibrationOptions) {
    const moduleRoot = fileURLToPath(new URL('../../', import.meta.url));
    const packageRoot = path.basename(moduleRoot) === 'dist' ? path.dirname(moduleRoot) : moduleRoot;
    this.scriptPath = path.resolve(config.scriptPath ?? process.env.RDK_VISION_CALIBRATION_SCRIPT_PATH ?? path.join(packageRoot, 'tools', 'vision-x5-calibration.py'));
    this.python = config.pythonExecutable ?? process.env.RDK_VISION_CALIBRATION_PYTHON ?? 'python3';
    this.timeout = config.timeoutMs ?? 120_000;
    this.ispstudioRoot = config.ispstudioRoot ?? process.env.RDK_VISION_ISPSTUDIO_ROOT;
    this.ispcalRepository = config.ispcalRepository ?? process.env.RDK_VISION_ISPCAL_REPOSITORY;
    if ([this.ispstudioRoot, this.ispcalRepository].some(root => root !== undefined && (!path.isAbsolute(root) || /[\x00-\x1f\x7f]/.test(root)))) fail('server_config_invalid', 503);
    if (!this.python || /[\x00-\x1f\x7f]/.test(this.python) || !Number.isSafeInteger(this.timeout) || this.timeout < 10 || this.timeout > 120_000) fail('server_config_invalid', 503);
  }
  async listEngines(owner: string, experimentId: string) {
    await this.config.service().getExperiment(owner, uuid.parse(experimentId));
    const run = await this.subprocess('', '', '', true);
    if (run.exitCode !== 0 || run.termination || run.summary.ok !== true || !Array.isArray(run.summary.engines)) fail('engine_probe_failed', 503);
    return z.array(z.object({ id: z.enum(calibrationEngines), available: z.boolean(), sourceSha256: digest.optional(), adapter: z.string().optional(), sourceCommit: z.literal(pinnedIspcalCommit).optional(),
      operations: z.array(taskInput.shape.operation).optional(), error: z.string().optional() }).strip()).parse(run.summary.engines);
  }
  private async directory(owner: string, experimentId: string): Promise<{ directory: string; experiment: VisionExperiment }> {
    // Authorize before creating directories, resolving assets or starting Python.
    const experiment = await this.config.service().getExperiment(owner, uuid.parse(experimentId));
    const root = path.resolve(this.config.stateDir ?? path.join(this.config.service().dataDir, 'calibration'));
    const directory = path.join(root, sha(owner), experiment.id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    return { directory, experiment };
  }
  private async lockOwner(filename: string): Promise<{ pid: number; token: string } | null> {
    try {
      const owner: unknown = JSON.parse((await readBounded(filename, 256)).toString());
      if (!isRecord(owner) || !Number.isSafeInteger(owner.pid) || Number(owner.pid) < 1 || Number(owner.pid) > 2147483647 || !uuid.safeParse(owner.token).success) fail('lock_corrupt', 503);
      return owner as { pid: number; token: string };
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  }
  private async claim(filename: string): Promise<(() => Promise<void>) | null> {
    const token = randomUUID(); const temporary = filename + '.claim-' + token;
    try {
      await atomicFile(temporary, Buffer.from(JSON.stringify({ pid: process.pid, token })));
      // Publish the entire immutable owner at once, never a half-written PID.
      try { await link(temporary, filename); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null; throw error; }
      return async () => { const current = await this.lockOwner(filename); if (current?.pid === process.pid && current.token === token) await rm(filename, { force: true }); };
    } finally { await rm(temporary, { force: true }); }
  }
  private async reclaim(filename: string, depth = 0): Promise<boolean> {
    const owner = await this.lockOwner(filename); if (!owner) return true; if (processAlive(owner.pid)) return false;
    if (depth >= 3) fail('lock_recovery_required', 503);
    const guard = filename + '.recover-' + owner.token;
    let release = await this.claim(guard);
    if (!release) { if (!await this.reclaim(guard, depth + 1)) return false; release = await this.claim(guard); if (!release) return false; }
    try {
      const current = await this.lockOwner(filename); if (!current) return true;
      if (current.pid !== owner.pid || current.token !== owner.token || processAlive(current.pid)) return false;
      await rm(filename, { force: true }); return true;
    } finally { await release(); }
  }
  private async lease(directory: string): Promise<() => Promise<void>> {
    const filename = path.join(directory, 'ledger.lock'); let release = await this.claim(filename);
    if (!release) { if (!await this.reclaim(filename)) fail('busy', 429); release = await this.claim(filename); }
    if (!release) fail('busy', 429); return release;
  }
  private async transaction<T>(owner: string, experimentId: string, fn: (store: Store, directory: string, experiment: VisionExperiment) => Promise<T>): Promise<T> {
    const { directory, experiment } = await this.directory(owner, experimentId);
    const previous = locks.get(directory) ?? Promise.resolve();
    let release!: () => void; const pending = new Promise<void>(done => { release = done; });
    const tail = previous.then(() => pending); locks.set(directory, tail); await previous;
    // A disk lease prevents two server processes from changing this ledger at once.
    let releaseLease: (() => Promise<void>) | undefined;
    try {
      releaseLease = await this.lease(directory);
      let store: Store;
      try {
        const parsed: unknown = JSON.parse((await readBounded(path.join(directory, 'ledger.json'), MAX_STATE)).toString());
        if (!isRecord(parsed) || parsed.schema !== VISION_CALIBRATION_CONTRACT || !Array.isArray(parsed.assets) || !Array.isArray(parsed.tasks) || parsed.assets.length > 64 || parsed.tasks.length > 128) fail('state_corrupt', 503);
        store = parsed as Store;
        for (const asset of store.assets) if (!uuid.safeParse(asset.id).success || !digest.safeParse(asset.sha256).success || asset.kind !== 'ccm-measurement' || !Number.isSafeInteger(asset.bytes) || asset.bytes < 1 || asset.bytes > MAX_JSON) fail('state_corrupt', 503);
        for (const task of store.tasks) {
          if (!uuid.safeParse(task.id).success || !calibrationTaskOperations.includes(task.operation) || !['queued', 'running', 'completed', 'failed', 'interrupted'].includes(task.status) || !Array.isArray(task.inputs) || task.inputs.length > 32 || task.inputs.some(input => !uuid.safeParse(input.artifactId).success || !digest.safeParse(input.sha256).success || !['raw-sample', 'measurement'].includes(input.kind))) fail('state_corrupt', 503);
          if (task.result && (!digest.safeParse(task.result.sha256).success || !digest.safeParse(task.result.outputSha256).success || !Number.isSafeInteger(task.result.bytes) || task.result.bytes > MAX_OUTPUT)) fail('state_corrupt', 503);
          if (task.status === 'running' && !activeJobs.has(path.join(directory, task.id)) && (!Number.isSafeInteger(task.coordinatorPid) || task.coordinatorPid === process.pid || !processAlive(task.coordinatorPid!))) {
            task.status = 'interrupted'; task.error = 'vision_calibration_process_interrupted'; task.updatedAt = new Date().toISOString(); delete task.coordinatorPid;
          }
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') store = { schema: VISION_CALIBRATION_CONTRACT, assets: [], tasks: [] }; else throw error; }
      const result = await fn(store, directory, experiment);
      await atomicFile(path.join(directory, 'ledger.json'), boundedJson(store, MAX_STATE));
      return result;
    } finally {
      try { await releaseLease?.(); } finally { release(); if (locks.get(directory) === tail) locks.delete(directory); }
    }
  }
  private task(store: Store, taskId: string): StoredTask { const task = store.tasks.find(row => row.id === uuid.parse(taskId)); if (!task) fail('task_not_found', 404); return task; }
  private async raw(owner: string, experimentId: string, sampleId: string) {
    const stored = await this.config.service().readRawSample(owner, experimentId, sampleId);
    return { data: stored.data, input: { artifactId: stored.sample.id, sha256: stored.sample.hash, bytes: stored.data.length, kind: 'raw-sample' as const, metadata: stored.sample.metadata, source: stored.sample.source } };
  }
  async importAsset(owner: string, experimentId: string, input: unknown): Promise<VisionCalibrationAsset> {
    const { measurement } = assetInput.parse(input); const bytes = boundedJson(measurement);
    return this.transaction(owner, experimentId, async (store, directory, experiment) => {
      if (store.assets.length >= 64) fail('asset_quota', 409);
      const sourceArtifacts: VisionCalibrationAsset['sourceArtifacts'] = [];
      for (const sourceId of new Set(measurement.patches.map(patch => patch.sourceArtifactId))) {
        const sample = experiment.samples.find(row => row.id === sourceId);
        const frame = experiment.cameraFrames.find(row => row.id === sourceId);
        if (!sample && !frame) fail('source_artifact_not_found', 404);
        if ((sample?.metadata.width ?? frame!.width) !== measurement.imageWidth || (sample?.metadata.height ?? frame!.height) !== measurement.imageHeight) fail('measurement_dimensions_mismatch');
        if (sample) await this.config.service().readRawSample(owner, experimentId, sample.id);
        else await this.config.service().readCameraFrame(owner, experimentId, frame!.id);
        sourceArtifacts.push({ id: sourceId, sha256: sample?.hash ?? frame!.hash, kind: sample ? 'raw-sample' : 'camera-frame' });
      }
      for (const patch of measurement.patches) if (patch.roi.x + patch.roi.width > measurement.imageWidth || patch.roi.y + patch.roi.height > measurement.imageHeight) fail('measurement_roi_invalid');
      const asset: VisionCalibrationAsset = { id: randomUUID(), kind: 'ccm-measurement', sha256: sha(bytes), bytes: bytes.length, createdAt: new Date().toISOString(), source: 'recorded-measurements', verification: 'unverified', sourceArtifacts };
      await atomicFile(path.join(directory, asset.id + '.measurement.json'), bytes); store.assets.push(asset); return structuredClone(asset);
    });
  }
  async listAssets(owner: string, experimentId: string): Promise<VisionCalibrationAsset[]> { return this.transaction(owner, experimentId, async store => structuredClone(store.assets)); }
  async createTask(owner: string, experimentId: string, input: unknown): Promise<VisionCalibrationTask> {
    const request = taskInput.parse(input);
    const engine = request.engine ?? 'numpy';
    let engineSourceSha256: string | undefined;
    if (engine === 'ispcal-lsc' && request.operation !== 'lsc') fail('ispcal_lsc_operation_unsupported');
    if (engine === 'ispstudio' && ['ca', 'noise'].includes(request.operation)) fail('ispstudio_operation_unsupported');
    if (engine !== 'numpy') {
      const available = (await this.listEngines(owner, experimentId)).find(row => row.id === engine);
      if (!available?.available || !available.sourceSha256 || engine === 'ispcal-lsc' &&
        (available.sourceCommit !== pinnedIspcalCommit || available.adapter !== verifiedSourceAdapters[engine])) fail(engine === 'ispstudio' ? 'ispstudio_unavailable' : 'ispcal_lsc_unavailable', 503);
      engineSourceSha256 = available.sourceSha256;
    }
    if (request.operation === 'gamma' ? request.inputs.length !== 0
      : request.operation === 'ccm' ? request.inputs.length !== 1 || !request.inputs[0].artifactId || request.inputs[0].capture
      : request.inputs.some(row => !row.sampleId || !row.capture)) fail('input_kind_mismatch');
    const allowedOptions: Record<TaskInput['operation'], string[]> = { blc: ['maxDarkFraction', 'maxFrameDriftCodes'], lsc: ['blackLevels', 'grid', 'maxIlluminationRelativeSpread', 'maxGain', 'maxCellRelativeMad', 'maxFrameRelativeSpread'], ccm: ['maxCondition', 'maxRmse'], awb: ['blackLevels', 'maxGain'],
      gamma: ['reference', 'customCurve', 'tonePoints', 'bitDepth', 'lutNodes'], noise: ['lutSize', 'maxFitSignalFraction'], ca: ['dotPolarity', 'minDots', 'maxDots', 'polynomialOrder', 'maxShiftPx', 'maxResidualPx', 'minDotAreaPlanePx'] };
    if (Object.keys(request.options ?? {}).some(key => !allowedOptions[request.operation].includes(key))) fail('option_mismatch');
    if (['lsc', 'awb'].includes(request.operation) && !request.options?.blackLevels || request.operation === 'lsc' && !request.options?.grid) fail('black_levels_or_grid_required');
    return this.transaction(owner, experimentId, async (store, directory) => {
      if (store.tasks.length >= 128) fail('task_quota', 409);
      const inputs: VisionCalibrationInput[] = [];
      for (const row of request.inputs) {
        if (row.sampleId) {
          const stored = await this.raw(owner, experimentId, row.sampleId);
          if (stored.input.metadata!.exposureUs !== undefined && stored.input.metadata!.exposureUs !== row.capture!.exposureUs || stored.input.metadata!.gain !== undefined && stored.input.metadata!.gain !== row.capture!.analogGain) fail('capture_metadata_conflict');
          inputs.push({ ...stored.input, capture: row.capture });
        } else {
          const asset = store.assets.find(asset => asset.id === row.artifactId); if (!asset) fail('asset_not_found', 404);
          const bytes = await readBounded(path.join(directory, asset.id + '.measurement.json'), MAX_JSON);
          if (sha(bytes) !== asset.sha256 || bytes.length !== asset.bytes) fail('asset_corrupt', 503);
          inputs.push({ artifactId: asset.id, sha256: asset.sha256, bytes: asset.bytes, kind: 'measurement', source: asset.source });
        }
      }
      if (new Set(inputs.map(row => row.artifactId)).size !== inputs.length) fail('duplicate_input');
      if (inputs.reduce((total, row) => total + row.bytes, 0) > MAX_DATASET) fail('dataset_limit', 413);
      const now = new Date().toISOString();
      const task: StoredTask = { id: randomUUID(), operation: request.operation, engine, ...(engineSourceSha256 ? { engineSourceSha256 } : {}), status: 'queued', inputs, options: request.options ?? {}, createdAt: now, updatedAt: now, attempt: 0, hardwareVerification: 'unverified', qualityVerification: 'unverified' };
      store.tasks.push(task); return visible(task);
    });
  }
  async listTasks(owner: string, experimentId: string): Promise<VisionCalibrationTask[]> { return this.transaction(owner, experimentId, async store => store.tasks.map(visible)); }
  async getTask(owner: string, experimentId: string, taskId: string): Promise<VisionCalibrationTask> { return this.transaction(owner, experimentId, async store => visible(this.task(store, taskId))); }
  private async result(store: Store, directory: string, taskId: string): Promise<{ task: StoredTask; result: VisionCalibrationResult; bytes: Buffer }> {
    const task = this.task(store, taskId); if (task.status !== 'completed' || !task.result) fail('result_not_available', 409);
    if (!task.submittedManifestSha256 || sha(await readBounded(path.join(directory, task.id + '.manifest.json'), MAX_JSON)) !== task.submittedManifestSha256) fail('manifest_corrupt', 503);
    const bytes = await readBounded(path.join(directory, task.id + '.result.json'), MAX_OUTPUT);
    if (bytes.length !== task.result.bytes || sha(bytes) !== task.result.sha256) fail('result_corrupt', 503);
    const result = this.validateResult(JSON.parse(bytes.toString()), task);
    verifyOutputHash(bytes, result.outputSha256);
    if (result.outputSha256 !== task.result.outputSha256) fail('result_corrupt', 503);
    await this.validateInputProfile(result, task, directory, false);
    return { task, result, bytes };
  }
  async getResult(owner: string, experimentId: string, taskId: string): Promise<VisionCalibrationResult> { return this.transaction(owner, experimentId, async (store, directory) => (await this.result(store, directory, taskId)).result); }

  /**
   * One-shot BLC -> LSC -> CCM -> AWB compute over already archived materials.
   * Reuses the same owned offline task pipeline per stage; never touches a device or SDK.
   */
  async autoRun(owner: string, experimentId: string, input: unknown): Promise<Record<string, unknown>> {
    const request = autoInput.parse(input);
    const startedAt = new Date().toISOString(); const started = Date.now();
    const experiment = await this.config.service().getExperiment(owner, uuid.parse(experimentId));
    const materials = request.materials;
    if (!materials.dark && !materials.flat && !materials.gray && !materials.chart && !materials.dotChart
      && request.engines?.gamma === undefined && request.options?.gamma === undefined
      && request.engines?.noise === undefined && request.options?.noise === undefined) throw new VisionWorkshopError('vision_calibration_auto_materials_required', 'Provide at least one calibration material or request gamma/noise explicitly', 400);
    const options = request.options ?? {}; const engines = request.engines ?? {};
    const steps: AutoStep[] = [];
    const errorCode = (error: unknown) => error instanceof VisionWorkshopError ? error.code : 'vision_calibration_auto_failed';
    const sensorMode = (material: CaptureMaterial): string => {
      const mode = material.sensorMode ?? experiment.cameraMode;
      if (!mode) throw new VisionWorkshopError('vision_calibration_auto_sensor_mode_required', 'Record sensorMode in the material or experiment cameraMode', 409);
      return mode;
    };
    const rawInputs = (sampleIds: string[], target: CaptureConditions['target'], material: { sensorMode: string; source: string }, frame: Record<string, unknown>) => sampleIds.map(sampleId => {
      const sample = experiment.samples.find(row => row.id === sampleId);
      if (!sample) throw new VisionWorkshopError('vision_calibration_sample_not_found', 'Raw sample is not archived in this experiment', 404);
      if (sample.metadata.exposureUs === undefined || sample.metadata.gain === undefined) throw new VisionWorkshopError('vision_calibration_auto_capture_metadata_required', 'Archived Raw sample lacks recorded exposure/gain metadata; recapture with metadata before calibrating', 409);
      return { sampleId, capture: { target, source: material.source, preprocessing: 'sensor_raw_unprocessed', sensorMode: material.sensorMode,
        exposureUs: sample.metadata.exposureUs, analogGain: sample.metadata.gain, ...frame } };
    });
    const summarize = (operation: TaskInput['operation'], result: VisionCalibrationResult): Record<string, unknown> => {
      const parameters = result.parameters;
      if (operation === 'blc') {
        const statistics = isRecord(parameters.statistics) ? parameters.statistics : {};
        return { values: parameters.values, statistics: Object.fromEntries(Object.entries(statistics).map(([channel, row]) => [channel,
          isRecord(row) ? { blackLevelCodes: row.blackLevelCodes, robustSigmaCodes: row.robustSigmaCodes, frameMedianSpreadCodes: row.frameMedianSpreadCodes, outlierRatio: row.outlierRatio } : null])) };
      }
      if (operation === 'lsc') {
        const channelRanges: Record<string, unknown> = {}; let coefficientCount = 0;
        if (isRecord(parameters.values)) for (const [channel, grid] of Object.entries(parameters.values)) {
          const list = Array.isArray(grid) ? grid.flat() : [];
          const numbers = list.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
          if (!numbers.length) continue;
          coefficientCount += numbers.length; let min = numbers[0], max = numbers[0], total = 0;
          for (const value of numbers) { if (value < min) min = value; if (value > max) max = value; total += value; }
          channelRanges[channel] = { count: numbers.length, min, max, mean: total / numbers.length };
        }
        return { grid: parameters.grid, blackLevels: parameters.blackLevels, channelRanges, coefficientCount };
      }
      if (operation === 'ccm') return { matrix: parameters.values, statistics: parameters.statistics, referenceEncoding: parameters.referenceEncoding, illuminant: parameters.illuminant };
      if (operation === 'gamma') {
        const values = isRecord(parameters.values) ? parameters.values : {};
        const lut = Array.isArray(values.lut) ? values.lut : [];
        return { reference: values.reference, bitDepth: values.bitDepth, lutNodes: values.lutNodes, lutLength: lut.length,
          lutMin: lut[0], lutMax: lut[lut.length - 1], tonePointCount: Array.isArray(values.tonePoints) ? values.tonePoints.length : 0 };
      }
      if (operation === 'noise') {
        const values = isRecord(parameters.values) ? parameters.values : {};
        return { channels: Object.fromEntries(Object.entries(values).map(([channel, row]) => [channel,
          isRecord(row) ? { noiseFloorDn: row.noiseFloorDn, conversionGainDn: row.conversionGainDn, offsetDn: row.offsetDn } : null])) };
      }
      if (operation === 'ca') {
        const values = isRecord(parameters.values) ? parameters.values : {};
        const channel = (key: string) => { const row = values[key]; return isRecord(row) ? { rmsShiftXPx: row.rmsShiftXPx, rmsShiftYPx: row.rmsShiftYPx, maxAbsShiftXPx: row.maxAbsShiftXPx, maxAbsShiftYPx: row.maxAbsShiftYPx } : null; };
        return { dotCount: values.dotCount, rejectedDotCount: values.rejectedDotCount, order: isRecord(values.normalization) ? values.normalization.order : undefined, R: channel('R'), B: channel('B') };
      }
      return { values: parameters.values, blackLevels: parameters.blackLevels };
    };
    const execute = async (operation: TaskInput['operation'], build: () => Record<string, unknown>): Promise<VisionCalibrationResult | undefined> => {
      const step: AutoStep = { operation, status: 'failed' };
      try {
        const created = await this.createTask(owner, experimentId, build());
        step.taskId = created.id; step.engine = created.engine ?? 'numpy';
        const finished = await this.runTask(owner, experimentId, created.id);
        if (finished.status !== 'completed') { step.error = finished.error ?? 'vision_calibration_failed'; steps.push(step); return undefined; }
        const result = await this.getResult(owner, experimentId, created.id);
        step.status = 'completed'; step.method = result.parameters.method; step.outputSha256 = result.outputSha256; step.summary = summarize(operation, result);
        steps.push(step); return result;
      } catch (error) {
        step.error = errorCode(error);
        if (!step.taskId) delete step.taskId; if (!step.engine) delete step.engine;
        steps.push(step); return undefined;
      }
    };
    let blackLevels: { R: number; Gr: number; Gb: number; B: number } | undefined;
    const readBlack = (result: VisionCalibrationResult) => {
      const values = result.parameters.values;
      if (!isRecord(values)) return undefined;
      const keys = ['R', 'Gr', 'Gb', 'B'] as const;
      if (!keys.every(key => typeof values[key] === 'number' && Number.isFinite(values[key] as number))) return undefined;
      return Object.fromEntries(keys.map(key => [key, values[key]])) as { R: number; Gr: number; Gb: number; B: number };
    };
    if (materials.dark) {
      const dark = materials.dark;
      const result = await execute('blc', () => {
        const mode = sensorMode(dark);
        const inputs = rawInputs(dark.sampleIds, 'lens_covered_dark', { sensorMode: mode, source: dark.source ?? 'recorded-camera-artifact' }, { lightBlocked: dark.lightBlocked ?? true });
        return { operation: 'blc', ...(engines.blc ? { engine: engines.blc } : {}), inputs, ...(options.blc ? { options: options.blc } : {}) };
      });
      if (result) blackLevels = readBlack(result);
    }
    if (materials.flat) {
      const flat = materials.flat; const grid = flat.grid ?? options.lsc?.grid; const effective = options.lsc?.blackLevels ?? blackLevels;
      if (!effective) steps.push({ operation: 'lsc', status: 'skipped', error: 'vision_calibration_auto_black_levels_unavailable' });
      else if (!grid) steps.push({ operation: 'lsc', status: 'skipped', error: 'vision_calibration_auto_grid_required' });
      else await execute('lsc', () => {
        const mode = sensorMode(flat);
        const inputs = rawInputs(flat.sampleIds, 'neutral_uniform_flat_field', { sensorMode: mode, source: flat.source ?? 'recorded-camera-artifact' }, { illuminantId: flat.illuminantId, illuminationUniformity: { method: 'independent_meter_grid', luxSamples: flat.luxSamples } });
        return { operation: 'lsc', ...(engines.lsc ? { engine: engines.lsc } : {}), inputs, options: { ...options.lsc, blackLevels: effective, grid } };
      });
    }
    if (engines.noise !== undefined || options.noise !== undefined) {
      if (!materials.dark || !materials.flat) steps.push({ operation: 'noise', status: 'skipped', error: 'vision_calibration_auto_noise_materials_required' });
      else {
        const mode = sensorMode(materials.dark);
        const darkInputs = rawInputs(materials.dark.sampleIds, 'lens_covered_dark', { sensorMode: mode, source: materials.dark.source ?? 'recorded-camera-artifact' }, { lightBlocked: materials.dark.lightBlocked ?? true });
        const flatInputs = rawInputs(materials.flat.sampleIds, 'neutral_uniform_flat_field', { sensorMode: mode, source: materials.flat.source ?? 'recorded-camera-artifact' }, { illuminantId: materials.flat.illuminantId });
        await execute('noise', () => ({ operation: 'noise', ...(engines.noise ? { engine: engines.noise } : {}), inputs: [...darkInputs, ...flatInputs], ...(options.noise ? { options: options.noise } : {}) }));
      }
    }
    if (materials.chart) {
      const chart = materials.chart;
      await execute('ccm', () => ({ operation: 'ccm', ...(engines.ccm ? { engine: engines.ccm } : {}), inputs: [{ artifactId: chart.assetId }], ...(options.ccm ? { options: options.ccm } : {}) }));
    }
    if (materials.gray) {
      const gray = materials.gray; const effective = options.awb?.blackLevels ?? blackLevels;
      if (!effective) steps.push({ operation: 'awb', status: 'skipped', error: 'vision_calibration_auto_black_levels_unavailable' });
      else await execute('awb', () => {
        const mode = sensorMode(gray); const source = gray.source ?? 'recorded-camera-artifact';
        const inputs = gray.groups.flatMap(group => rawInputs(group.sampleIds, 'neutral_gray_card', { sensorMode: mode, source }, { illuminantId: group.illuminantId, colorTemperatureK: group.colorTemperatureK, roi: group.roi }));
        return { operation: 'awb', ...(engines.awb ? { engine: engines.awb } : {}), inputs, options: { ...options.awb, blackLevels: effective } };
      });
    }
    if (engines.gamma !== undefined || options.gamma !== undefined) {
      await execute('gamma', () => ({ operation: 'gamma', ...(engines.gamma ? { engine: engines.gamma } : {}), inputs: [], ...(options.gamma ? { options: options.gamma } : {}) }));
    }
    if (materials.dotChart) {
      const dot = materials.dotChart;
      await execute('ca', () => {
        const mode = sensorMode(dot);
        const inputs = rawInputs(dot.sampleIds, 'neutral_dot_chart', { sensorMode: mode, source: dot.source ?? 'recorded-camera-artifact' }, {});
        return { operation: 'ca', ...(engines.ca ? { engine: engines.ca } : {}), inputs, ...(options.ca ? { options: options.ca } : {}) };
      });
    }
    return {
      schema: 'rdk.vision-calibration-auto.v1', experimentId, startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - started,
      writesDevice: false, hardwareVerification: 'unverified', qualityVerification: 'unverified',
      suppliedMaterials: Object.entries(materials).filter(([, value]) => value !== undefined).map(([key]) => key),
      steps, ...(blackLevels ? { blackLevels } : {}),
      notes: ['Each step runs the existing owned offline task pipeline; taskId/outputSha256 identify its full inputs and result.',
        'Noise runs only when engines.noise or options.noise is supplied and needs materials.dark plus materials.flat with two distinct exposure/gain levels; gamma runs only when engines.gamma or options.gamma is supplied; CA runs when materials.dotChart is supplied.',
        'Gamma, NP and CA values are CPU-computed SDK-neutral results with no device SDK binding yet; hardware and quality verification remain unverified.',
        'LSC/AWB inherit this run\'s BLC black levels when options omit blackLevels; explicit options still take precedence.',
        'Computed values are SDK-neutral; applying them needs a matched adapter binding and vision_calibration_apply after apply-plan.',
        'This entry neither captures hardware frames nor proves image quality or hardware verification.'],
    };
  }
  /** Public owned evidence only; completed results pass the same byte/hash check as REST. */
  async exportEntries(owner: string, experimentId: string): Promise<Array<{ name: string; data: Buffer }>> {
    return this.transaction(owner, experimentId, async (store, directory) => {
      const tasks = store.tasks.map(visible);
      const entries: Array<{ name: string; data: Buffer }> = [{ name: 'calibration/tasks.json', data: Buffer.from(JSON.stringify({ contract: VISION_CALIBRATION_CONTRACT, hardwareVerification: 'unverified', qualityVerification: 'unverified', tasks }, null, 2)) }];
      for (const task of tasks) if (task.status === 'completed') {
        const taskId = uuid.parse(task.id);
        const { bytes } = await this.result(store, directory, taskId);
        // Preserve the exact bytes whose digest is recorded in tasks.json.
        entries.push({ name: 'calibration/' + taskId + '/result.json', data: bytes });
      }
      return entries;
    });
  }
  private validateResult(value: unknown, task: StoredTask): VisionCalibrationResult {
    if (!isRecord(value) || value.schema !== RESULT_SCHEMA || value.datasetId !== task.id || value.operation !== task.operation || value.executor !== 'cpu-offline-' + (task.engine ?? 'numpy') || value.format !== 'sdk-neutral-calibration-values-v1' || value.status !== 'computed' || value.hardwareVerification !== 'unverified' || value.qualityVerification !== 'unverified' || !digest.safeParse(value.outputSha256).success || !digest.safeParse(value.taskManifestSha256).success || !isRecord(value.parameters) || typeof value.parameters.method !== 'string' || !('values' in value.parameters) || !Array.isArray(value.parameters.constraints) || value.parameters.constraints.some(row => typeof row !== 'string') || !Array.isArray(value.inputArtifacts) || value.inputArtifacts.length !== task.inputs.length || value.inputArtifacts.some((row, index) => !isRecord(row) || row.artifactId !== task.inputs[index].artifactId || row.sha256 !== task.inputs[index].sha256 || row.bytes !== task.inputs[index].bytes) || typeof value.provenanceLimitation !== 'string') fail('output_contract_invalid', 502);
    if (task.engine && task.engine !== 'numpy' && (!isRecord(value.algorithm) || value.algorithm.id !== task.engine || value.algorithm.adapter !== verifiedSourceAdapters[task.engine] || value.algorithm.sourceSha256 !== task.engineSourceSha256 || !digest.safeParse(task.engineSourceSha256).success || typeof value.algorithm.entrypoint !== 'string' || typeof value.algorithm.runtime !== 'string' || typeof value.algorithm.scope !== 'string'
      || task.engine === 'ispcal-lsc' && value.algorithm.sourceCommit !== pinnedIspcalCommit)) fail('output_contract_invalid', 502);
    if ((task.engine ?? 'numpy') === 'numpy' && value.algorithm !== undefined) fail('output_contract_invalid', 502);
    return value as VisionCalibrationResult;
  }
  private async validateInputProfile(result: VisionCalibrationResult, task: StoredTask, directory: string, required: boolean): Promise<void> {
    if (result.inputProfile === undefined) {
      if (required) fail('input_profile_required', 502);
      return; // Archived legacy output remains readable; no units are inferred.
    }
    const pick = (value: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]));
    const inputs: Array<Record<string, unknown>> = [];
    for (const input of task.inputs) {
      const row = { artifactId: input.artifactId, sha256: input.sha256 };
      if (input.kind === 'measurement') {
        const bytes = await readBounded(path.join(directory, input.artifactId + '.measurement.json'), MAX_JSON);
        if (bytes.length !== input.bytes || sha(bytes) !== input.sha256) fail('input_hash_changed', 409);
        const measurement = JSON.parse(bytes.toString()) as Record<string, unknown>;
        inputs.push({ ...row, kind: 'measurement', measurement: pick(measurement, ['measurementSpace', 'preprocessing', 'referenceEncoding', 'referenceWhitePoint', 'referenceIlluminantId', 'imageWidth', 'imageHeight', 'illuminant']) });
      } else {
        inputs.push({ ...row, kind: 'raw-sample', metadata: pick(input.metadata as unknown as Record<string, unknown>, ['width', 'height', 'bitDepth', 'bayer', 'packing', 'stride', 'blackLevel', 'whiteLevel']),
          capture: pick(input.capture as unknown as Record<string, unknown>, ['target', 'source', 'preprocessing', 'sensorMode', 'exposureUs', 'analogGain', 'lightBlocked', 'illuminantId', 'colorTemperatureK', 'roi']) });
      }
    }
    if (!isDeepStrictEqual(result.inputProfile, { schema: 'rdk.calibration-input-profile.v1', inputs })) fail('input_profile_mismatch', 502);
  }
  private async subprocess(manifest: string, mapping: string, output: string, inspect = false): Promise<{ summary: Record<string, unknown>; exitCode: number | null; termination?: 'timeout' | 'output_limit' | 'process_error' }> {
    // Do not pass service credentials, model keys, client commands or PYTHONPATH.
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1',
      ...(this.ispstudioRoot ? { RDK_VISION_ISPSTUDIO_ROOT: this.ispstudioRoot } : {}),
      ...(this.ispcalRepository ? { RDK_VISION_ISPCAL_REPOSITORY: this.ispcalRepository } : {}),
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) };
    return new Promise(resolve => {
      const child = spawn(this.python, [this.scriptPath, ...(inspect ? ['--engines'] : ['--manifest', manifest, '--artifact-map', mapping, '--output', output])], { shell: false, cwd: path.dirname(this.scriptPath), env, stdio: ['ignore', 'pipe', 'pipe'] });
      const chunks: Buffer[] = []; let stdoutBytes = 0; let stderrBytes = 0; let termination: 'timeout' | 'output_limit' | 'process_error' | undefined; let settled = false;
      const kill = () => { child.kill('SIGKILL'); };
      const timer = setTimeout(() => { termination = 'timeout'; kill(); }, this.timeout);
      child.stdout.on('data', (bytes: Buffer) => { stdoutBytes += bytes.length; if (stdoutBytes > 32 * 1024) { termination = 'output_limit'; kill(); } else chunks.push(bytes); });
      // Count stderr for resource limits; never include its text in client errors.
      child.stderr.on('data', (bytes: Buffer) => { stderrBytes += bytes.length; if (stderrBytes > 32 * 1024) { termination = 'output_limit'; kill(); } });
      const finish = (exitCode: number | null) => {
        if (settled) return; settled = true; clearTimeout(timer);
        let summary: Record<string, unknown> = {};
        try { const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString()); if (isRecord(parsed)) summary = parsed; } catch { /* static failure below */ }
        resolve({ summary, exitCode, ...(termination ? { termination } : {}) });
      };
      child.on('error', () => { termination = 'process_error'; finish(null); }); child.on('close', finish);
    });
  }
  async runTask(owner: string, experimentId: string, taskId: string): Promise<VisionCalibrationTask> {
    const { directory } = await this.directory(owner, experimentId); const key = path.join(directory, uuid.parse(taskId));
    let reserved = false; let task: StoredTask;
    try { task = await this.transaction(owner, experimentId, async store => {
      const task = this.task(store, taskId);
      if (task.status === 'running' || activeJobs.has(key)) fail('task_busy', 409);
      if (task.status === 'completed') fail('task_already_completed', 409);
      if (activeJobs.size >= 2) fail('capacity_exceeded', 429);
      activeJobs.add(key); reserved = true; task.status = 'running'; task.coordinatorPid = process.pid; task.attempt++; task.updatedAt = new Date().toISOString(); delete task.error; delete task.result; delete task.execution;
      return structuredClone(task);
    }); } catch (error) { if (reserved) activeJobs.delete(key); throw error; }
    const jobDir = path.join(directory, 'job-' + randomUUID());
    let resultBytes: Buffer | undefined; let result: VisionCalibrationResult | undefined; let errorCode: string | undefined;
    let execution: VisionCalibrationTask['execution']; let submittedManifestSha256: string | undefined;
    try {
      await mkdir(jobDir, { mode: 0o700 });
      try { const script = await stat(this.scriptPath); if (!script.isFile()) fail('script_unavailable', 503); }
      catch { fail('script_unavailable', 503); }
      const artifactMap: Record<string, string> = {};
      for (const input of task.inputs) {
        const bytes = input.kind === 'raw-sample' ? (await this.raw(owner, experimentId, input.artifactId)).data : await readBounded(path.join(directory, input.artifactId + '.measurement.json'), MAX_JSON);
        if (bytes.length !== input.bytes || sha(bytes) !== input.sha256) fail('input_hash_changed', 409);
        const filename = path.join(jobDir, input.artifactId + '.input'); await atomicFile(filename, bytes); artifactMap[input.artifactId] = filename;
      }
      const manifest = { schema: TASK_SCHEMA, datasetId: task.id, operation: task.operation, ...(task.engine ? { engine: task.engine } : {}), ...(task.engineSourceSha256 ? { engineSourceSha256: task.engineSourceSha256 } : {}), inputs: task.inputs.map(row => ({ artifactId: row.artifactId, sha256: row.sha256, ...(row.metadata ? { metadata: row.metadata } : {}), ...(row.capture ? { capture: row.capture } : {}) })), options: task.options };
      const manifestBytes = boundedJson(manifest); submittedManifestSha256 = sha(manifestBytes);
      const manifestPath = path.join(jobDir, 'task.json'); const mappingPath = path.join(jobDir, 'artifact-map.json'); const outputPath = path.join(jobDir, 'result.json');
      await atomicFile(manifestPath, manifestBytes); await atomicFile(path.join(directory, task.id + '.manifest.json'), manifestBytes); await atomicFile(mappingPath, boundedJson(artifactMap));
      const run = await this.subprocess(manifestPath, mappingPath, outputPath);
      execution = { executor: `cpu-offline-${task.engine ?? 'numpy'}`, exitCode: run.exitCode, ...(run.termination ? { termination: run.termination } : {}) };
      if (run.termination) fail(run.termination === 'process_error' ? 'python_unavailable' : run.termination, 503);
      if (run.exitCode !== 0 || run.summary.ok !== true) {
        const reported = run.summary.error;
        if (typeof reported === 'string' && ALGORITHM_ERRORS.has(reported)) errorCode = 'vision_' + reported;
        else errorCode = 'vision_calibration_process_failed';
      } else {
        resultBytes = await readBounded(outputPath, MAX_OUTPUT); result = this.validateResult(JSON.parse(resultBytes.toString()), task);
        verifyOutputHash(resultBytes, result.outputSha256);
        await this.validateInputProfile(result, task, directory, true);
        if (run.summary.submittedManifestSha256 !== submittedManifestSha256 || run.summary.outputSha256 !== result.outputSha256 || run.summary.operation !== task.operation || run.summary.hardwareVerification !== 'unverified' || run.summary.qualityVerification !== 'unverified') fail('output_contract_invalid', 502);
      }
    } catch (error) { errorCode = error instanceof VisionWorkshopError ? error.code : 'vision_calibration_process_failed'; }
    try {
      return await this.transaction(owner, experimentId, async (store, directory) => {
        const current = this.task(store, taskId); delete current.coordinatorPid; current.updatedAt = new Date().toISOString();
        if (execution) current.execution = execution; if (submittedManifestSha256) current.submittedManifestSha256 = submittedManifestSha256;
        if (errorCode || !resultBytes || !result) { current.status = 'failed'; current.error = errorCode ?? 'vision_calibration_output_missing'; delete current.result; }
        else {
          await atomicFile(path.join(directory, current.id + '.result.json'), resultBytes);
          current.status = 'completed'; current.result = { sha256: sha(resultBytes), outputSha256: result.outputSha256, bytes: resultBytes.length }; delete current.error;
        }
        return visible(current);
      });
    } finally { activeJobs.delete(key); await rm(jobDir, { recursive: true, force: true }); }
  }
  async getApplyPlan(owner: string, experimentId: string, taskId: string, registry?: VisionDeviceRegistry): Promise<Record<string, unknown>> {
    return this.transaction(owner, experimentId, async (store, directory, experiment) => {
      const { task, result } = await this.result(store, directory, taskId);
      const profile = (registry ?? this.config.devices()).list().find(row => row.id === experiment.targetId);
      const fields = ['board', 'sensorVendor', 'sensorModel', 'sdkVersion', 'cameraInterface', 'cameraMode'] as const;
      const matching = !!profile && fields.every(field => profile[field] === experiment[field]);
      const runtimeMapping = visionCalibrationMapping(experiment, profile, task.operation);
      const mappingConfigured = matching && profile!.operations.includes('calibration_apply') && runtimeMapping.status !== 'unavailable';
      return {
        contract: VISION_CALIBRATION_CONTRACT, taskId: task.id, experimentId, operation: task.operation,
        status: mappingConfigured ? 'mapping_requires_runtime_qualification' : 'sdk_mapping_required', mappingAvailability: mappingConfigured ? 'configured-adapter' : 'unavailable', writesDevice: false, hardwareVerification: 'unverified', qualityVerification: 'unverified',
        runtimeMapping,
        target: { ...(experiment.targetId ? { id: experiment.targetId } : {}), ...Object.fromEntries(fields.filter(field => experiment[field] !== undefined).map(field => [field, experiment[field]])), adapterStatus: matching ? 'configured-identity-match' : profile ? 'identity-mismatch' : 'unconfigured' },
        lineage: { inputs: task.inputs, submittedManifestSha256: task.submittedManifestSha256, algorithmManifestSha256: result.taskManifestSha256, resultFileSha256: task.result!.sha256, calibrationOutputSha256: result.outputSha256, ...(result.algorithm ? { algorithm: result.algorithm } : {}) },
        calibration: { format: result.format, method: result.parameters.method, values: result.parameters.values, parameters: result.parameters,
          inputProfile: result.inputProfile ?? null, inputProfileVerification: result.inputProfile ? 'matched-owned-task-inputs' : 'legacy-unavailable' },
        prerequisites: ['Use a matched SDK mapper with explicit channel order, units, coefficient ranges and quantization.',
          ...(task.operation === 'gamma' ? ['Gamma is a tone/encoding choice; declare node count, bit depth, LUT packing and GC mode fields explicitly, and verify a readback before/after image comparison.'] : []),
          ...(task.operation === 'noise' ? ['NP coefficients are DN-domain variance model terms; declare channel order, LUT size, fixed-point scaling and gain normalization. Noise tables have no verified X5 calibration_apply branch yet.'] : []),
          ...(task.operation === 'ca' ? ['CA output is a polynomial shift model, not a register LUT; packing into a mesh/register table requires a matched geometry, fixed-point scaling and readback path that is not implemented yet.'] : []),
          ...(task.operation === 'ccm' ? ['Verify the active SDK MANUAL mode and fixed WB/LSC/offset stage; check declared coefficient encoding, error and row sums. A cached matrix getter does not prove that CCM is active or prove hardware coefficient precision.'] : []),
          ...(task.operation === 'awb' ? ['If SDK gain limits require a common RGB multiplier, declare it explicitly and retain it in the receipt; preserve colour ratios and verify brightness and clipping after application.'] : []),
          'Bind BLC to the matching effect library; do not invent a native BLC setter.', 'Capture a complete original ISP snapshot; apply and independently read back the supported full snapshot before accepting a write.', 'Measure held-out real camera images before claiming calibration or image-quality verification.'],
      };
    });
  }
}

function routeFailure(res: Response, error: unknown): void {
  if (error instanceof VisionWorkshopError) { res.status(error.status).json({ ok: false, error: error.code }); return; }
  if (error instanceof ZodError) { res.status(400).json({ ok: false, error: 'vision_calibration_invalid_request' }); return; }
  res.status(503).json({ ok: false, error: 'vision_calibration_unavailable' });
}
export function registerVisionCalibrationRoutes(router: Router, options: VisionCalibrationOptions): VisionCalibrationService {
  const calibration = new VisionCalibrationService(options);
  const get = (suffix: string, fn: (owner: string, experimentId: string, req: Request) => Promise<unknown>) => router.get(VISION_CALIBRATION_API + suffix, requireVisionWorkshopAccess, async (req, res) => { try { z.object({}).strict().parse(req.query); res.json({ ok: true, ...(await fn(visionWorkshopOwner(req), String(req.params.id), req) as object) }); } catch (error) { routeFailure(res, error); } });
  const post = (suffix: string, fn: (owner: string, experimentId: string, req: Request) => Promise<unknown>, status = 200) => router.post(VISION_CALIBRATION_API + suffix, requireVisionWorkshopAccess, requireOpsMutationGuard,
    (req, res, next) => { if (req.header('x-rdk-ops-read-only') === '1') res.status(403).json({ ok: false, error: 'platform_read_only_operation_denied' }); else next(); },
    async (req, res) => { try { res.status(status).json({ ok: true, ...(await fn(visionWorkshopOwner(req), String(req.params.id), req) as object) }); } catch (error) { routeFailure(res, error); } });
  get('/engines', async (owner, exp) => ({ engines: await calibration.listEngines(owner, exp) }));
  post('/assets', async (owner, exp, req) => ({ asset: await calibration.importAsset(owner, exp, req.body) }), 201);
  get('/assets', async (owner, exp) => ({ assets: await calibration.listAssets(owner, exp) }));
  post('/tasks', async (owner, exp, req) => ({ task: await calibration.createTask(owner, exp, req.body) }), 201);
  get('/tasks', async (owner, exp) => ({ tasks: await calibration.listTasks(owner, exp) }));
  get('/tasks/:taskId', async (owner, exp, req) => ({ task: await calibration.getTask(owner, exp, String(req.params.taskId)) }));
  post('/tasks/:taskId/run', async (owner, exp, req) => {
    z.object({}).strict().parse(req.body ?? {}); const task = await calibration.runTask(owner, exp, String(req.params.taskId));
    if (task.status !== 'completed') throw new VisionWorkshopError(task.error ?? 'vision_calibration_failed', 'Offline calibration failed; inspect the persisted task', task.error === 'vision_calibration_dependency_numpy_missing' ? 503 : 422);
    return { task };
  });
  get('/tasks/:taskId/result', async (owner, exp, req) => ({ result: await calibration.getResult(owner, exp, String(req.params.taskId)) }));
  get('/tasks/:taskId/apply-plan', async (owner, exp, req) => ({ plan: await calibration.getApplyPlan(owner, exp, String(req.params.taskId), options.requestDevices?.(req)) }));
  post('/auto', async (owner, exp, req) => ({ auto: await calibration.autoRun(owner, exp, req.body) }));
  registerPlatformOperations(router, VISION_CALIBRATION_OPERATIONS); return calibration;
}

export function buildVisionCalibrationMcpTools(router: Router, req: Request, res: Response): McpTool[] {
  const exp = { experimentId: uuid }; const prop = { type: 'string', format: 'uuid' };
  const object = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
  const text = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' };
  const number = (minimum: number, maximum: number) => ({ type: 'number', minimum, maximum });
  const rect = object({ x: { type: 'integer', minimum: 0 }, y: { type: 'integer', minimum: 0 }, width: { type: 'integer', minimum: 1 }, height: { type: 'integer', minimum: 1 } });
  const capture = object({
    target: { type: 'string', enum: ['lens_covered_dark', 'neutral_uniform_flat_field', 'neutral_gray_card', 'neutral_dot_chart'] },
    source: { type: 'string', enum: ['recorded-camera-artifact', 'synthetic-fixture'], description: 'Recorded provenance label; synthetic fixtures cannot prove hardware calibration.' },
    preprocessing: { const: 'sensor_raw_unprocessed', type: 'string' }, sensorMode: text,
    exposureUs: number(1, 60_000_000), analogGain: number(.0001, 65_536), lightBlocked: { type: 'boolean' }, illuminantId: text, colorTemperatureK: number(1000, 25000), roi: rect,
    illuminationUniformity: object({ method: { type: 'string', const: 'independent_meter_grid' }, luxSamples: { type: 'array', items: { type: 'number', exclusiveMinimum: 0 }, minItems: 5, maxItems: 256 } }),
  }, ['target', 'source', 'preprocessing', 'sensorMode', 'exposureUs', 'analogGain']);
  const measurement = object({
    target: { type: 'string', const: 'recorded_color_chart' }, measurementSpace: { type: 'string', const: 'camera-linear-rgb' }, preprocessing: { type: 'string', minLength: 1, maxLength: 300 },
    referenceEncoding: { type: 'string', enum: ['srgb', 'linear-srgb'] }, referenceWhitePoint: { type: 'string', const: 'D65' }, referenceIlluminantId: text,
    imageWidth: { type: 'integer', minimum: 2, maximum: 8192 }, imageHeight: { type: 'integer', minimum: 2, maximum: 8192 },
    illuminant: object({ id: text, colorTemperatureK: number(1000, 25000), source: { type: 'string', enum: ['recorded-camera-artifact', 'synthetic-fixture'] } }),
    patches: { type: 'array', minItems: 9, maxItems: 256, items: object({ patchId: text, sourceArtifactId: prop, roi: rect, measuredLinearRgb: { type: 'array', items: { type: 'number', minimum: 0, exclusiveMaximum: .995 }, minItems: 3, maxItems: 3 }, referenceRgb: { type: 'array', items: number(0, 1), minItems: 3, maxItems: 3 }, split: { type: 'string', enum: ['train', 'heldout'] } }) },
  });
  const alias = (name: string, suffix: string, method: 'GET' | 'POST', schema: z.ZodType<Record<string, unknown>>, properties: Record<string, unknown> = {}, required: string[] = []): McpTool => ({
    name, description: VISION_CALIBRATION_OPERATIONS[method + ' ' + VISION_CALIBRATION_API + suffix].description,
    inputSchema: { type: 'object', properties: { experimentId: prop, ...properties }, required: ['experimentId', ...required], additionalProperties: false },
    handler: async args => {
      const { experimentId, taskId, ...body } = schema.parse(args);
      const operationId = method + ' ' + VISION_CALIBRATION_API + suffix;
      const largeTable = suffix === '/tasks/:taskId/result' || suffix === '/tasks/:taskId/apply-plan';
      // A result is bounded at 2 MiB; its derived plan can repeat the table.
      // Capture the full owned REST response before making the model projection.
      const result = await executePlatformOperation(router, req, res, operationId, { params: { id: String(experimentId), ...(taskId ? { taskId: String(taskId) } : {}) }, ...(method === 'POST' ? { body } : {}) }, { timeoutMs: 130_000, ...(largeTable ? { maxResultBytes: 8 * MIB } : {}) });
      if (!result.ok) throw new Error('platform_http_' + result.status + ': ' + JSON.stringify(result.data));
      const recordUrl = VISION_WORKSHOP_API + '/experiments/' + encodeURIComponent(String(experimentId)) + '/calibration' + suffix.replace(':taskId', encodeURIComponent(String(taskId)));
      return { ...result, data: projectVisionMcpPayload(result.data, operationId, recordUrl) };
    },
  });
  // Tools expose recorded capture fields; REST remains the strict authority.
  const inputProps = { engine: { type: 'string', enum: [...calibrationEngines], description: 'ispcal-lsc is the pinned isp-calibration-tool engine for LSC only. Use enrolled flat-field RAW and recorded illumination. Source engines require a configured server dependency.' }, operation: { type: 'string', enum: [...calibrationTaskOperations], description: 'Gamma takes an empty inputs array; noise needs dark plus two flat levels; CA needs neutral_dot_chart RAW.' }, inputs: { type: 'array', minItems: 0, maxItems: 32, items: { ...object({ sampleId: prop, artifactId: prop, capture }, []), oneOf: [{ required: ['sampleId', 'capture'] }, { required: ['artifactId'] }] } }, options: object({
    blackLevels: object(Object.fromEntries(['R', 'Gr', 'Gb', 'B'].map(channel => [channel, number(0, 65534)]))), grid: object({ rows: { type: 'integer', minimum: 2, maximum: 33 }, cols: { type: 'integer', minimum: 2, maximum: 33 } }),
    maxDarkFraction: number(.001, .5), maxFrameDriftCodes: number(0, 65535), maxIlluminationRelativeSpread: number(.001, .5), maxGain: number(1, 32), maxCellRelativeMad: number(.001, .5), maxFrameRelativeSpread: number(.001, .5), maxCondition: number(1, 10000), maxRmse: number(.000001, .5),
    reference: { type: 'string', enum: ['srgb', 'rec709', 'linear', 'custom'] }, customCurve: { type: 'array', items: number(0, 1), minItems: 33, maxItems: 4097 },
    tonePoints: { type: 'array', maxItems: 32, items: { type: 'array', items: number(0, 1), minItems: 2, maxItems: 2 } },
    bitDepth: { type: 'integer', minimum: 8, maximum: 16 }, lutNodes: { type: 'integer', enum: [65, 129, 257] },
    lutSize: { type: 'integer', minimum: 16, maximum: 1024 }, maxFitSignalFraction: number(.4, .99),
    dotPolarity: { type: 'string', enum: ['bright', 'dark'] }, minDots: { type: 'integer', minimum: 4, maximum: 256 }, maxDots: { type: 'integer', minimum: 9, maximum: 1024 },
    polynomialOrder: { type: 'integer', enum: [2, 3] }, maxShiftPx: number(.05, 64), maxResidualPx: number(.001, 16), minDotAreaPlanePx: { type: 'integer', minimum: 1, maximum: 4096 },
  }, []) };
  const target = z.object({ ...exp, taskId: uuid }).strict();
  const autoSample = (properties: Record<string, unknown>) => object({ sampleIds: { type: 'array', items: prop, minItems: 1, maxItems: 32 }, sensorMode: text,
    source: { type: 'string', enum: ['recorded-camera-artifact', 'synthetic-fixture'] }, ...properties }, ['sampleIds']);
  const autoProps = {
    materials: object({
      dark: autoSample({ lightBlocked: { type: 'boolean' } }),
      flat: autoSample({ illuminantId: text, luxSamples: { type: 'array', items: { type: 'number', exclusiveMinimum: 0 }, minItems: 5, maxItems: 256 },
        grid: object({ rows: { type: 'integer', minimum: 2, maximum: 33 }, cols: { type: 'integer', minimum: 2, maximum: 33 } }) }),
      gray: object({ sensorMode: text, source: { type: 'string', enum: ['recorded-camera-artifact', 'synthetic-fixture'] },
        groups: { type: 'array', minItems: 1, maxItems: 16, items: object({ illuminantId: text, colorTemperatureK: number(1000, 25000), roi: rect, sampleIds: { type: 'array', items: prop, minItems: 1, maxItems: 32 } }) } }),
      chart: object({ assetId: prop }),
      dotChart: autoSample({}),
    }),
    engines: { type: 'object', description: 'Optional per-stage engine override (blc/lsc/ccm/awb/gamma/noise/ca); defaults to numpy. noise/gamma only run when requested via engines or options.', additionalProperties: { type: 'string', enum: [...calibrationEngines] } },
    options: { type: 'object', description: 'Per-stage numeric thresholds; same fields as task_create options.', additionalProperties: true },
  };
  return [
    alias('vision_calibration_engines', '/engines', 'GET', z.object(exp).strict()),
    alias('vision_calibration_asset_import', '/assets', 'POST', z.object({ ...exp, ...assetInput.shape }).strict(), { measurement }, ['measurement']),
    alias('vision_calibration_asset_list', '/assets', 'GET', z.object(exp).strict()),
    alias('vision_calibration_task_create', '/tasks', 'POST', z.object({ ...exp, ...taskInput.shape }).strict(), inputProps, ['operation', 'inputs']),
    alias('vision_calibration_task_list', '/tasks', 'GET', z.object(exp).strict()),
    alias('vision_calibration_task_get', '/tasks/:taskId', 'GET', target, { taskId: prop }, ['taskId']),
    alias('vision_calibration_task_run', '/tasks/:taskId/run', 'POST', target, { taskId: prop }, ['taskId']),
    alias('vision_calibration_task_result', '/tasks/:taskId/result', 'GET', target, { taskId: prop }, ['taskId']),
    alias('vision_calibration_apply_plan', '/tasks/:taskId/apply-plan', 'GET', target, { taskId: prop }, ['taskId']),
    alias('vision_calibration_auto', '/auto', 'POST', z.object({ ...exp, ...autoInput.shape }).strict(), autoProps, ['materials']),
  ];
}
