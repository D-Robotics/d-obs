import { randomUUID } from 'node:crypto';
import { VisionWorkshopError, type VisionJsonObject, type VisionRawMetadata } from './vision-workshop-service.js';
import { quantizeVisionNumericValue, type VisionNumericPrecision } from './vision-workshop-model.js';

export const VISION_DEVICE_OPERATIONS = ['probe', 'pipeline_validate', 'bringup', 'capture_raw', 'process_raw', 'apply_tuning', 'preview_start', 'preview_stop', 'preview_frame', 'capture_frame', 'controls_get', 'controls_set', 'restore_tuning', 'tuning_get', 'tuning_load', 'tuning_export', 'calibration_apply'] as const;
export type VisionDeviceOperation = typeof VISION_DEVICE_OPERATIONS[number];
/** Match the native replay prerequisites before handing immutable evidence to an SDK. */
export function visionRawReplayPreflight(tuning: VisionJsonObject, metadata: VisionRawMetadata): { code: string; message: string } | null {
  if (tuning.kind !== 'x5-hbn-isp-v2') return null;
  if (![metadata.exposureUs, metadata.gain].every(value => typeof value === 'number' && Number.isFinite(value) && value > 0)) {
    return { code: 'vision_raw_replay_capture_metadata_required', message: '这份RAW没有回放所需的可信曝光和增益记录。请先确认手动曝光参数，再重新采集RAW；不能为旧RAW补写或猜测参数。' };
  }
  const modules = tuning.modules as VisionJsonObject | undefined;
  const exposure = modules?.exposure as VisionJsonObject | undefined;
  if (exposure?.mode !== 1) return { code: 'vision_raw_replay_manual_exposure_required', message: '当前回放参数仍为自动曝光。请使用与RAW采集时一致、已确认的手动曝光基线，再执行回放。' };
  const awb = modules?.awb as VisionJsonObject | undefined;
  if (awb?.mode !== 1) return { code: 'vision_raw_replay_manual_white_balance_required', message: '当前回放参数仍为自动白平衡。请先确认手动白平衡及曝光基线，再采集并回放RAW，避免自动算法改变同RAW对比条件。' };
  if (typeof exposure['manual_attr.exp_time'] !== 'number' || metadata.exposureUs !== exposure['manual_attr.exp_time'] * 1e6 || metadata.gain !== exposure['manual_attr.again']) {
    return { code: 'vision_raw_replay_capture_settings_mismatch', message: '回放参数的曝光或增益与RAW采集记录不一致。请选择匹配的基线或候选；需要新参数时重新采集RAW。' };
  }
  return null;
}
export type VisionCameraControl = { value: number; min: number; max: number; step?: number; writable: boolean; active?: boolean; nativeName?: string; unit?: string; nativePrecision?: VisionNumericPrecision; nativeLinePeriodUs?: number; nativeFixedScale?: number; nativeLog2GainSteps?: number; qualificationRequired?: string; boundsSource?: 'operator-policy'; evidenceRef?: string } | { value: boolean; writable: boolean; active?: boolean; nativeName?: string; unit?: string; qualificationRequired?: string };
export type VisionCameraControls = Record<string, VisionCameraControl>;
const CONTROL_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const unsafeControl = (): never => { throw new VisionWorkshopError('vision_camera_controls_invalid', 'Camera controls must contain actual bounded values and supported ranges', 502); };
/** SDK names are data; only operator-configured SDK commands may interpret them. */
export function validateVisionCameraControls(input: unknown): VisionCameraControls {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 64) unsafeControl();
  const controls: VisionCameraControls = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!CONTROL_KEY.test(key) || ['constructor', 'prototype', '__proto__'].includes(key) || !value || typeof value !== 'object' || Array.isArray(value)) unsafeControl();
    const row = value as Record<string, unknown>;
    if (Object.keys(row).some(field => !['value', 'min', 'max', 'step', 'writable', 'active', 'nativeName', 'unit', 'nativePrecision', 'nativeLinePeriodUs', 'nativeFixedScale', 'nativeLog2GainSteps', 'qualificationRequired', 'boundsSource', 'evidenceRef'].includes(field)) || typeof row.writable !== 'boolean' || row.active !== undefined && typeof row.active !== 'boolean') unsafeControl();
    if (row.boundsSource !== undefined || row.evidenceRef !== undefined) {
      if (typeof row.value !== 'number' || row.boundsSource !== 'operator-policy' ||
          typeof row.evidenceRef !== 'string' || !row.evidenceRef.trim() ||
          row.evidenceRef.length > 300 || /[\x00-\x1f\x7f]/.test(row.evidenceRef)) unsafeControl();
    }
    if (row.qualificationRequired !== undefined && (row.writable !== false || typeof row.qualificationRequired !== 'string' || !/^[a-z][a-z0-9_]{0,159}$/.test(row.qualificationRequired))) unsafeControl();
    if (row.nativePrecision !== undefined && (typeof row.value === 'boolean' || !['float32', 'seconds-float32-us'].includes(row.nativePrecision as string))) unsafeControl();
    if (row.nativeLinePeriodUs !== undefined && (row.nativePrecision !== 'seconds-float32-us' || typeof row.nativeLinePeriodUs !== 'number' || !Number.isFinite(row.nativeLinePeriodUs) || row.nativeLinePeriodUs <= 0 || row.nativeLinePeriodUs > (row.max as number))) unsafeControl();
    if (row.nativeFixedScale !== undefined && (row.nativePrecision !== 'float32' || typeof row.nativeFixedScale !== 'number' || !Number.isSafeInteger(row.nativeFixedScale) || row.nativeFixedScale < 1 || row.nativeFixedScale > 65536)) unsafeControl();
    if (row.nativeLog2GainSteps !== undefined && (row.nativePrecision !== 'float32' || typeof row.nativeLog2GainSteps !== 'number' || !Number.isSafeInteger(row.nativeLog2GainSteps) || row.nativeLog2GainSteps < 1 || row.nativeLog2GainSteps > 1024 || typeof row.min !== 'number' || row.min <= 0)) unsafeControl();
    if (row.nativeFixedScale !== undefined && row.nativeLog2GainSteps !== undefined) unsafeControl();
    for (const field of ['nativeName', 'unit']) if (row[field] !== undefined && (typeof row[field] !== 'string' || !(row[field] as string).trim() || (row[field] as string).length > 120 || /[\x00-\x1f\x7f]/.test(row[field] as string))) unsafeControl();
    if (typeof row.value === 'boolean') { if (['min', 'max', 'step'].some(field => row[field] !== undefined)) unsafeControl(); }
    else if (![row.value, row.min, row.max].every(number => typeof number === 'number' && Number.isFinite(number)) || (row.min as number) > (row.max as number) || (row.value as number) < (row.min as number) || (row.value as number) > (row.max as number) || (row.step !== undefined && (typeof row.step !== 'number' || !Number.isFinite(row.step) || row.step <= 0))) unsafeControl();
    controls[key] = { ...row } as VisionCameraControl;
  }
  return controls;
}
export function validateVisionControlValues(input: unknown, controls?: VisionCameraControls): Record<string, number | boolean> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length || Object.keys(input).length > 64) throw new VisionWorkshopError('vision_camera_controls_request_invalid', 'Supply supported camera control values');
  const values: Record<string, number | boolean> = {};
  for (const [key, requested] of Object.entries(input as Record<string, unknown>)) {
    // The X5 CPROC getter exposes float32 values; normalize before dispatch and
    // readback comparison. Other SDK/UVC values retain their own precision.
    const control = controls?.[key];
    const precision = control && typeof control.value === 'number' ? control.nativePrecision : undefined;
    const fallback = control?.nativeName === 'hbn_isp_cproc_attr_t.manual_attr.' + (key === 'brightness' ? 'bright' : key)
      && ['brightness', 'contrast', 'saturation', 'hue'].includes(key) ? 'float32' : undefined;
    let value = typeof requested === 'number' ? quantizeVisionNumericValue(requested, precision ?? fallback) : requested;
    if (typeof requested === 'number' && control && 'nativeLinePeriodUs' in control && control.nativeLinePeriodUs !== undefined) {
      const period = control.nativeLinePeriodUs;
      const lineSec = Math.fround(period / 1e6);
      const lines = Math.round(requested / period);
      let snapped = Math.fround(lineSec * lines) * 1e6;
      if (requested <= control.max && snapped > control.max) snapped = Math.fround(lineSec * (lines - 1)) * 1e6;
      if (requested >= control.min && snapped < control.min) snapped = Math.fround(lineSec * (lines + 1)) * 1e6;
      value = snapped;
    } else if (typeof requested === 'number' && control && 'nativeFixedScale' in control && control.nativeFixedScale !== undefined) {
      const scale = control.nativeFixedScale;
      const idx = Math.round(requested * scale);
      let snapped = Math.fround(idx / scale);
      if (requested <= control.max && snapped > control.max) snapped = Math.fround((idx - 1) / scale);
      if (requested >= control.min && snapped < control.min) snapped = Math.fround((idx + 1) / scale);
      value = snapped;
    } else if (typeof requested === 'number' && requested > 0 && control && 'nativeLog2GainSteps' in control && control.nativeLog2GainSteps !== undefined) {
      const steps = control.nativeLog2GainSteps;
      const idx = Math.round(Math.log2(requested) * steps);
      let snapped = Math.fround(Math.pow(2, idx / steps));
      if (requested <= control.max && snapped > control.max) snapped = Math.fround(Math.pow(2, (idx - 1) / steps));
      if (requested >= control.min && snapped < control.min) snapped = Math.fround(Math.pow(2, (idx + 1) / steps));
      value = snapped;
    }
    if (!CONTROL_KEY.test(key) || ['constructor', 'prototype', '__proto__'].includes(key) || !(typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value))) throw new VisionWorkshopError('vision_camera_controls_request_invalid', 'Supply supported finite camera control values');
    if (controls) {
      const control = controls[key];
      const automaticSwitch =
        key === 'exposureUs' || key === 'gain' ? 'autoExposure'
        : key === 'whiteBalanceTemperature' || key === 'redGain' || key === 'blueGain' ? 'autoWhiteBalance'
        : key === 'brightness' || key === 'contrast' || key === 'saturation' || key === 'hue' ? 'autoColorProcessing'
        : undefined;
      const autoSwitchControl = automaticSwitch ? controls[automaticSwitch] : undefined;
      const unlockedInRequest = Boolean(automaticSwitch && (input as Record<string, unknown>)[automaticSwitch] === false && autoSwitchControl?.writable);
      const lockedOnlyByAutoMode = Boolean(
        typeof value === 'number' && control && typeof control.value === 'number'
        && !control.qualificationRequired
        && control.active === false
        && autoSwitchControl?.writable && autoSwitchControl.value === true
      );
      if (!control || typeof control.value !== typeof value || (!control.writable && !lockedOnlyByAutoMode)) throw new VisionWorkshopError('vision_camera_control_unavailable', 'Camera control is unsupported or read-only: ' + key, 409);
      if (typeof requested === 'number' && 'min' in control && (requested < control.min || requested > control.max)) throw new VisionWorkshopError('vision_camera_control_out_of_range', 'Camera control is outside its supported range or step: ' + key, 409);
      if (typeof value === 'number' && control.active === false && !unlockedInRequest) throw new VisionWorkshopError('vision_camera_control_inactive', automaticSwitch ? `Disable the corresponding automatic mode (${automaticSwitch}=false) before changing this control: ${key}` : 'Disable the corresponding automatic mode before changing this control: ' + key, 409);
      if (typeof value === 'number' && 'min' in control && (value < control.min || value > control.max || control.step !== undefined && Math.abs((value - control.min) / control.step - Math.round((value - control.min) / control.step)) > 1e-6)) throw new VisionWorkshopError('vision_camera_control_out_of_range', 'Camera control is outside its supported range or step: ' + key, 409);
    }
    values[key] = value as number | boolean;
  }
  return values;
}
export interface VisionDeviceProfile {
  id: string; label: string; board: string; sensorModel: string; sdkVersion: string; operations: VisionDeviceOperation[];
  sensorVendor?: string; cameraInterface?: string; cameraMode?: string;
  previewModes?: Array<'camera' | 'bpu-detection'>;
}
export interface VisionDeviceContext {
  jobId: string; experimentId: string; board: string; sensorModel: string; sdkVersion?: string;
  sensorVendor?: string; cameraInterface?: string; cameraMode?: string;
}
export interface VisionDeviceAdapter {
  profile: VisionDeviceProfile;
  execute(operation: VisionDeviceOperation, context: VisionDeviceContext, inputs: Record<string, unknown>): Promise<Record<string, unknown>>;
}
export const VISION_DEVICE_CONTRACT = 'rdk.vision-device-runner.v1';
export class VisionDeviceExecutionError extends VisionWorkshopError {
  constructor(code: string, message: string, status: number, public readonly receipt: Record<string, string | number>) {
    super(code, message, status);
  }
}

/** Keep the recovery-relevant fields of a failed SDK receipt without copying its message or private context. */
export function visionDeviceFailureReceipt(receipt: Record<string, unknown>): Record<string, string | number> {
  const safe: Record<string, string | number> = {};
  for (const key of ['code', 'adapterCode']) {
    const value = receipt[key];
    if (typeof value === 'string' && /^[a-z][a-z0-9_]{0,100}$/.test(value)) safe[key] = value;
  }
  for (const key of ['operation', 'requestedOperation']) {
    const value = receipt[key] as VisionDeviceOperation;
    if (VISION_DEVICE_OPERATIONS.includes(value)) safe[key] = value;
  }
  const { sdkCode, jobId, outcome, phase } = receipt;
  if (typeof sdkCode === 'number' && Number.isSafeInteger(sdkCode) && Math.abs(sdkCode) <= 2 ** 31) safe.sdkCode = sdkCode;
  if (typeof jobId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(jobId)) safe.jobId = jobId;
  if (outcome === 'not_attempted' || outcome === 'unconfirmed') safe.outcome = outcome;
  if (phase === 'controls_preflight' || phase === 'calibration_mapping') safe.phase = phase;
  return safe;
}

async function failureCode(response: Response): Promise<{ adapterCode?: string; sdkCode?: number; calibrationMappingRejected?: true }> {
  const reader = response.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = []; let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      bytes += next.value.length;
      if (bytes > 8192) { await reader.cancel(); return {}; }
      chunks.push(next.value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return { ...(typeof body?.error === 'string' && /^[a-z][a-z0-9_]{0,100}$/.test(body.error) ? { adapterCode: body.error } : {}),
      ...(body?.writeOutcome === 'not_attempted' && body?.phase === 'calibration_mapping' ? { calibrationMappingRejected: true as const } : {}),
      ...(Number.isSafeInteger(body?.sdkCode) && Math.abs(body.sdkCode) <= 2 ** 31 ? { sdkCode: body.sdkCode } : {}) };
  } catch { return {}; } finally { reader.releaseLock(); }
}
// Registries may be reconstructed per request; leases must be process-wide.
const activeDeviceOperations = new Map<string, symbol>();
const identityFields = ['board', 'sensorModel', 'sdkVersion', 'sensorVendor', 'cameraInterface', 'cameraMode'] as const;
function identityText(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && value === value.trim() && value.length <= 120 && !/[\x00-\x1f\x7f]/.test(value);
}

function invalid(): never { throw new VisionWorkshopError('vision_device_config_invalid', 'Invalid server device adapter configuration', 503); }
function strictRecord(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) invalid();
  return value as Record<string, unknown>;
}
export class VisionDeviceRegistry {
  private adapters = new Map<string, VisionDeviceAdapter>();
  constructor(adapters: VisionDeviceAdapter[] = []) {
    if (adapters.length > 20) invalid();
    for (const adapter of adapters) {
      const profile = adapter.profile;
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(profile.id) || this.adapters.has(profile.id) || !identityText(profile.label)
        || !identityFields.slice(0, 3).every(key => identityText(profile[key]))
        || !identityFields.slice(3).every(key => profile[key] === undefined || identityText(profile[key]))
        || !Array.isArray(profile.operations) || !profile.operations.length || new Set(profile.operations).size !== profile.operations.length || profile.operations.some((operation) => !VISION_DEVICE_OPERATIONS.includes(operation))) invalid();
      if (profile.previewModes !== undefined && (!Array.isArray(profile.previewModes) || !profile.previewModes.length || new Set(profile.previewModes).size !== profile.previewModes.length || profile.previewModes.some(mode => !['camera', 'bpu-detection'].includes(mode)) || !['preview_start', 'preview_frame', 'preview_stop'].every(op => profile.operations.includes(op as VisionDeviceOperation)))) invalid();
      const snapshot = { ...profile, operations: [...profile.operations], ...(profile.previewModes ? { previewModes: [...profile.previewModes] } : {}) };
      this.adapters.set(profile.id, { profile: snapshot, execute: adapter.execute.bind(adapter) });
    }
  }
  list(): VisionDeviceProfile[] { return [...this.adapters.values()].map((adapter) => ({ ...adapter.profile, operations: [...adapter.profile.operations], ...(adapter.profile.previewModes ? { previewModes: [...adapter.profile.previewModes] } : {}) })); }
  get(id: string): VisionDeviceAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new VisionWorkshopError('vision_device_adapter_unavailable', 'Configure a matching camera SDK adapter before device operations', 503);
    return adapter;
  }
  acquireSession(id: string): { execute: (operation: VisionDeviceOperation, context: Omit<VisionDeviceContext, 'jobId'>, inputs: Record<string, unknown>) => ReturnType<VisionDeviceRegistry['execute']>; release: () => void } {
    this.get(id);
    if (activeDeviceOperations.has(id)) throw new VisionWorkshopError('vision_device_busy', 'Another operation is using this device adapter', 429);
    const token = Symbol(id); activeDeviceOperations.set(id, token);
    return { execute: (operation, context, inputs) => this.executeLeased(id, operation, context, inputs, token), release: () => { if (activeDeviceOperations.get(id) === token) activeDeviceOperations.delete(id); } };
  }
  async execute(id: string, operation: VisionDeviceOperation, context: Omit<VisionDeviceContext, 'jobId'>, inputs: Record<string, unknown>): Promise<{ jobId: string; profile: VisionDeviceProfile; result: Record<string, unknown> }> {
    return this.executeLeased(id, operation, context, inputs);
  }
  private async executeLeased(id: string, operation: VisionDeviceOperation, context: Omit<VisionDeviceContext, 'jobId'>, inputs: Record<string, unknown>, session?: symbol): ReturnType<VisionDeviceRegistry['execute']> {
    const adapter = this.get(id);
    if (!adapter.profile.operations.includes(operation)) throw new VisionWorkshopError('vision_device_operation_unavailable', 'This SDK adapter does not implement the operation', 503);
    if (operation === 'preview_start' && inputs.mode !== undefined && !(adapter.profile.previewModes ?? ['camera']).includes(inputs.mode as 'camera' | 'bpu-detection')) throw new VisionWorkshopError('vision_device_preview_mode_unavailable', 'This adapter does not provide the requested preview mode', 409);
    if (!context.sdkVersion) throw new VisionWorkshopError('vision_device_sdk_required', 'Record the matching SDK version before execution', 409);
    if (!identityFields.every(key => context[key] === adapter.profile[key])) throw new VisionWorkshopError('vision_device_profile_mismatch', 'Experiment board, camera, SDK or pipeline differs from the configured adapter', 409);
    if (session ? activeDeviceOperations.get(id) !== session : activeDeviceOperations.has(id)) throw new VisionWorkshopError('vision_device_busy', 'Another operation is using this device adapter', 429);
    if (!session) activeDeviceOperations.set(id, Symbol(id));
    try {
      const jobId = randomUUID();
      let requestedControls: Record<string, number | boolean> | undefined;
      let rawControlValues: Record<string, unknown> | undefined;
      if (operation === 'controls_set') {
        if (!adapter.profile.operations.includes('controls_get')) throw new VisionWorkshopError('vision_camera_control_unavailable', 'Read supported camera controls before setting values', 409);
        try {
          const before = await adapter.execute('controls_get', { ...context, jobId: randomUUID() }, {});
          rawControlValues = inputs.values && typeof inputs.values === 'object' && !Array.isArray(inputs.values) ? inputs.values as Record<string, unknown> : undefined;
          requestedControls = validateVisionControlValues(inputs.values, validateVisionCameraControls(before.controls));
        } catch (error) {
          // The write adapter has not been called. A failed read/validation
          // must not be recorded as an uncertain hardware write.
          const detail = error instanceof VisionDeviceExecutionError ? error.receipt : {};
          const cold = detail.adapterCode === 'camera_bringup_required';
          throw new VisionDeviceExecutionError(cold ? 'vision_camera_bringup_required' : error instanceof VisionWorkshopError ? error.code : 'vision_device_execution_failed',
            cold ? 'Bring up the camera before changing controls' : error instanceof VisionWorkshopError ? error.message : 'Camera controls could not be checked before writing',
            cold ? 409 : error instanceof VisionWorkshopError ? error.status : 502,
            { ...detail, outcome: 'not_attempted', phase: 'controls_preflight', requestedOperation: operation });
        }
        inputs = { values: requestedControls };
      }
      const result = await adapter.execute(operation, { ...context, jobId }, inputs);
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new VisionWorkshopError('vision_device_invalid_result', 'Device adapter returned an invalid result', 502);
      if (operation === 'controls_get' || operation === 'controls_set') {
        result.controls = validateVisionCameraControls(result.controls);
        if (requestedControls) {
          for (const [key, expected] of Object.entries(requestedControls)) {
            const actual = (result.controls as VisionCameraControls)[key];
            if (!actual || typeof actual.value !== typeof expected || (typeof expected === 'boolean' ? actual.value !== expected : typeof actual.value !== 'number' || actual.active === false || Math.abs(actual.value - expected) > Math.max(1e-8, 'step' in actual ? (actual.step ?? 0) / 2 : 0))) throw new VisionWorkshopError('vision_camera_control_readback_mismatch', 'Camera control readback does not match requested value: ' + key, 502);
          }
          if (rawControlValues) {
            const quantized: Record<string, { requested: number; applied: number }> = {};
            for (const [key, applied] of Object.entries(requestedControls)) {
              const requested = rawControlValues[key];
              if (typeof requested === 'number' && typeof applied === 'number' && requested !== applied) {
                quantized[key] = { requested, applied };
              }
            }
            if (Object.keys(quantized).length) result.quantized = quantized;
          }
        }
      }
      if (operation === 'preview_start' && (result.running !== true || ![result.width, result.height].every(value => Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= 16384) || result.fps !== undefined && (typeof result.fps !== 'number' || !Number.isFinite(result.fps) || result.fps <= 0 || result.fps > 1000))) throw new VisionWorkshopError('vision_device_invalid_receipt', 'Preview start requires actual dimensions and running state', 502);
      if (operation === 'preview_start' && inputs.mode === 'bpu-detection' && (result.mode !== 'bpu-detection' || typeof result.modelSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(result.modelSha256))) throw new VisionWorkshopError('vision_device_invalid_receipt', 'BPU preview requires actual mode and model identity', 502);
      if (operation === 'preview_stop' && result.running !== false) throw new VisionWorkshopError('vision_device_invalid_receipt', 'Preview stop requires a stopped receipt', 502);
      if ((operation === 'capture_frame' || operation === 'preview_frame') && result.controls !== undefined) result.controls = validateVisionCameraControls(result.controls);
      if (operation === 'preview_frame' && inputs.afterSdkTimestampNs !== undefined) {
        const actual = (result.evidence as Record<string, unknown> | undefined)?.sdkTimestampNs;
        if (typeof inputs.afterSdkTimestampNs !== 'string' || !/^[1-9][0-9]{0,19}$/.test(inputs.afterSdkTimestampNs) || typeof actual !== 'string' || !/^[1-9][0-9]{0,19}$/.test(actual) || BigInt(actual) <= BigInt(inputs.afterSdkTimestampNs)) throw new VisionWorkshopError('vision_device_preview_frame_stale', 'Preview must be newer than the requested SDK timestamp', 502);
      }
      return { jobId, profile: { ...adapter.profile, operations: [...adapter.profile.operations], ...(adapter.profile.previewModes ? { previewModes: [...adapter.profile.previewModes] } : {}) }, result };
    } finally { if (!session) activeDeviceOperations.delete(id); }
  }
}

/** Adapter endpoints and credentials are configured only on the server. */
export function configuredVisionDevices(env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch): VisionDeviceRegistry {
  let input: unknown;
  try { input = JSON.parse(env.RDK_VISION_DEVICE_ADAPTERS || '[]'); } catch { invalid(); }
  if (!Array.isArray(input)) invalid();
  const adapters: VisionDeviceAdapter[] = input.map((item) => {
    const row = strictRecord(item, ['id', 'label', 'board', 'sensorModel', 'sdkVersion', 'sensorVendor', 'cameraInterface', 'cameraMode', 'operations', 'previewModes', 'url', 'token']);
    if (typeof row.id !== 'string' || !identityText(row.label) || !identityFields.slice(0, 3).every(key => identityText(row[key]))
      || !identityFields.slice(3).every(key => row[key] === undefined || identityText(row[key]))
      || typeof row.url !== 'string' || typeof row.token !== 'string' || row.token.length < 24 || row.token.length > 4096 || /[\r\n]/.test(row.token) || !Array.isArray(row.operations)) invalid();
    let url: URL;
    try { url = new URL(row.url); } catch { invalid(); }
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const loopback = host === 'localhost' || host === '::1' || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(host);
    if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && !loopback)) invalid();
    const endpoint = url.toString().replace(/\/$/, '') + '/execute'; const token = row.token;
    const profile: VisionDeviceProfile = { id: row.id, label: row.label as string, board: row.board as string, sensorModel: row.sensorModel as string, sdkVersion: row.sdkVersion as string,
      ...Object.fromEntries(identityFields.slice(3).flatMap(key => row[key] === undefined ? [] : [[key, row[key]]])), operations: row.operations as VisionDeviceOperation[], ...(row.previewModes === undefined ? {} : { previewModes: row.previewModes as VisionDeviceProfile['previewModes'] }) };
    return { profile, execute: async (operation, context, inputs) => {
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 120_000);
      try {
        const response = await fetcher(endpoint, { method: 'POST', redirect: 'error', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({ contract: VISION_DEVICE_CONTRACT, operation, context, inputs }), signal: controller.signal });
        if (!response.ok) {
          const { calibrationMappingRejected, ...detail } = await failureCode(response);
          const prewrite = operation === 'calibration_apply' && calibrationMappingRejected === true;
          const busy = !prewrite && response.status === 429;
          const code = prewrite ? detail.adapterCode?.startsWith('calibration_') ? 'vision_' + detail.adapterCode : 'vision_calibration_mapping_rejected' : busy ? 'vision_device_busy' : 'vision_device_execution_failed';
          throw new VisionDeviceExecutionError(code,
            'Device adapter request failed', prewrite && detail.sdkCode === undefined ? 409 : busy ? 429 : 502,
            { jobId: context.jobId, operation, outcome: prewrite || busy ? 'not_attempted' : 'unconfirmed',
              ...(prewrite ? { phase: 'calibration_mapping' } : {}), ...detail });
        }
        if (Number(response.headers.get('content-length')) > 96 * 1024 * 1024) { await response.body?.cancel(); throw new VisionWorkshopError('vision_device_result_limit', 'Device output exceeds the response budget', 502); }
        const reader = response.body?.getReader(); if (!reader) throw new VisionWorkshopError('vision_device_empty_result', 'Missing device result', 502);
        const chunks: Uint8Array[] = []; let bytes = 0;
        try { for (;;) { const next = await reader.read(); if (next.done) break; bytes += next.value.length; if (bytes > 96 * 1024 * 1024) { await reader.cancel(); throw new VisionWorkshopError('vision_device_result_limit', 'Device output exceeds the response budget', 502); } chunks.push(next.value); } } finally { reader.releaseLock(); }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        if (body.ok !== true || body.contract !== VISION_DEVICE_CONTRACT || body.jobId !== context.jobId || body.operation !== operation || !body.result || typeof body.result !== 'object' || Array.isArray(body.result)) throw new VisionWorkshopError('vision_device_invalid_receipt', 'Device receipt does not match the requested operation', 502);
        return body.result as Record<string, unknown>;
      } catch (error) {
        if (error instanceof VisionWorkshopError) throw error;
        throw new VisionDeviceExecutionError('vision_device_transport_failed', 'Unable to complete the device operation; query device state before retrying', 502,
          { jobId: context.jobId, operation, outcome: 'unconfirmed' });
      } finally { clearTimeout(timer); }
    } };
  });
  return new VisionDeviceRegistry(adapters);
}
