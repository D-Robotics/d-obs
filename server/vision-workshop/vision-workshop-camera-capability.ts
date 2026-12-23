/** Generic camera capability discovery: normalize whatever controls the adapter actually reports. */
import { VisionDeviceRegistry, validateVisionCameraControls, type VisionDeviceContext } from './vision-workshop-device.js';
import { VisionWorkshopError, type VisionWorkshopService } from './vision-workshop-service.js';
import type { VisionCameraControl, VisionDeviceProfile, VisionJsonObject } from './vision-workshop-domain-types.js';

export const VISION_CAMERA_CAPABILITY_SCHEMA = 'rdk.camera-capability.v1';

export type VisionCameraTier = 'L0' | 'L1' | 'L2' | 'L3';
export type VisionControlSemantic =
  | 'brightness' | 'contrast' | 'saturation' | 'hue' | 'gamma' | 'sharpness' | 'backlightCompensation'
  | 'exposureUs' | 'gain' | 'autoExposure'
  | 'whiteBalanceTemperature' | 'redGain' | 'blueGain' | 'autoWhiteBalance'
  | 'autoColorProcessing' | 'focusAbsolute' | 'zoomAbsolute' | 'powerLineFrequency'
  | `custom:${string}`;

const GROUP_BY_SEMANTIC: Record<string, 'tone' | 'color' | 'exposure' | 'detail' | 'lens' | 'other'> = {
  brightness: 'tone', contrast: 'tone', gamma: 'tone', backlightCompensation: 'tone',
  saturation: 'color', hue: 'color', whiteBalanceTemperature: 'color', redGain: 'color', blueGain: 'color', autoWhiteBalance: 'color', autoColorProcessing: 'color',
  exposureUs: 'exposure', gain: 'exposure', autoExposure: 'exposure', powerLineFrequency: 'exposure',
  sharpness: 'detail',
  focusAbsolute: 'lens', zoomAbsolute: 'lens',
};
const AUTO_FOR_SEMANTIC: Record<string, string> = {
  exposureUs: 'autoExposure', gain: 'autoExposure',
  whiteBalanceTemperature: 'autoWhiteBalance', redGain: 'autoWhiteBalance', blueGain: 'autoWhiteBalance',
  brightness: 'autoColorProcessing', contrast: 'autoColorProcessing', saturation: 'autoColorProcessing',
  hue: 'autoColorProcessing', gamma: 'autoColorProcessing', sharpness: 'autoColorProcessing',
};
const SEMANTIC_ALIASES: Record<string, string> = {
  brightness: 'brightness',
  backlightcompensation: 'backlightCompensation', backlight: 'backlightCompensation',
  contrast: 'contrast', saturation: 'saturation', hue: 'hue', gamma: 'gamma', sharpness: 'sharpness',
  exposureus: 'exposureUs', exposuretimeabsolute: 'exposureUs', exposure: 'exposureUs',
  gain: 'gain', analoguegain: 'gain', analoggain: 'gain',
  autoexposure: 'autoExposure', exposureauto: 'autoExposure', exposureaperturepriority: 'autoExposure',
  whitebalancetemperature: 'whiteBalanceTemperature', colortemperature: 'whiteBalanceTemperature', wbtemperature: 'whiteBalanceTemperature',
  redgain: 'redGain', redbalance: 'redGain', bluegain: 'blueGain', bluebalance: 'blueGain',
  autowhitebalance: 'autoWhiteBalance', whitebalanceautomatic: 'autoWhiteBalance',
  autocolorprocessing: 'autoColorProcessing', colorprocessingauto: 'autoColorProcessing',
  focusabsolute: 'focusAbsolute', focus: 'focusAbsolute',
  zoomabsolute: 'zoomAbsolute', zoom: 'zoomAbsolute',
  powerlinefrequency: 'powerLineFrequency',
};
const normalizeToken = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Map an adapter control key or native SDK name to one reviewed semantic. Unknown controls stay visible as custom. */
export function visionControlSemantic(key: string, nativeName?: string): VisionControlSemantic {
  for (const candidate of [key, ...(typeof nativeName === 'string' ? [nativeName] : [])]) {
    const semantic = SEMANTIC_ALIASES[normalizeToken(candidate)];
    if (semantic) return semantic as VisionControlSemantic;
  }
  return `custom:${key}` as const;
}

export interface VisionCapabilityControl {
  key: string;
  semantic: VisionControlSemantic;
  label: string;
  group: 'tone' | 'color' | 'exposure' | 'detail' | 'lens' | 'other';
  kind: 'boolean' | 'range';
  writable: boolean;
  active: boolean;
  value: number | boolean;
  min?: number;
  max?: number;
  step?: number;
  nativeName?: string;
  unit?: string;
  autoSwitch?: string;
  adjustChannel: 'direct' | 'after_auto_off' | 'read_only' | 'inactive';
}

export interface VisionCapabilityFamily {
  id: 'tone' | 'color' | 'exposure' | 'detail' | 'lens' | 'other';
  label: string;
  controls: string[];
  adjustable: string[];
}

export interface VisionCameraCapability {
  schema: typeof VISION_CAMERA_CAPABILITY_SCHEMA;
  source: 'device_probe';
  readOnly: true;
  observedAt: string;
  camera: {
    adapterId: string;
    adapterLabel: string;
    board: string;
    sensorVendor?: string;
    sensorModel: string;
    sdkVersion: string;
    cameraInterface?: string;
    cameraMode?: string;
  };
  tier: VisionCameraTier;
  tierLabel: string;
  tierBasis: {
    declaredOperations: string[];
    rawDeclared: boolean;
    socIspDeclared: boolean;
    tierSource: 'declared_operations_and_probe_facts';
  };
  controls: VisionCapabilityControl[];
  families: VisionCapabilityFamily[];
  goalCoverage: {
    exposure: boolean;
    tone: boolean;
    color: boolean;
    whiteBalance: boolean;
    detail: boolean;
    lens: boolean;
    rawBayer: boolean;
    snapshotRestore: boolean;
  };
  gaps: string[];
  facts: Record<string, unknown>;
  limitations: string[];
}

const FAMILY_LABELS: Record<VisionCapabilityFamily['id'], string> = {
  tone: '亮度与对比', color: '色彩与白平衡', exposure: '曝光与增益', detail: '锐度与细节', lens: '对焦与变焦', other: '其他/自定义',
};
const FAMILY_ORDER: VisionCapabilityFamily['id'][] = ['tone', 'color', 'exposure', 'detail', 'lens', 'other'];

function plainFactObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const source = input as Record<string, unknown>;
  return Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined && typeof value !== 'function'));
}

function declaredTier(profile: VisionDeviceProfile, facts: Record<string, unknown>) {
  const operations = new Set(profile.operations);
  const rawDeclared = facts.bayerRaw === true || operations.has('capture_raw');
  const socIspDeclared = facts.socIsp === true;
  const canApplyIsp = operations.has('apply_tuning') || operations.has('tuning_load') || operations.has('calibration_apply');
  if (!rawDeclared) return { tier: 'L0' as const, tierLabel: '仅处理帧与运行时控制（如 USB UVC）', rawDeclared, socIspDeclared, operations };
  if (socIspDeclared && operations.has('capture_raw') && operations.has('calibration_apply')) {
    return { tier: 'L3' as const, tierLabel: 'RAW 采集 + 运行时 ISP 写入 + 标定应用（声明）', rawDeclared, socIspDeclared, operations };
  }
  if (socIspDeclared || canApplyIsp) return { tier: 'L2' as const, tierLabel: 'RAW 采集 + 运行时 ISP/参数写入（声明）', rawDeclared, socIspDeclared, operations };
  return { tier: 'L1' as const, tierLabel: '可采集 RAW，未声明运行时 ISP 写入', rawDeclared, socIspDeclared, operations };
}

/** Build a deterministic capability manifest from observed controls and adapter declarations; never writes the device. */
export function buildVisionCameraCapability(input: {
  profile: VisionDeviceProfile;
  facts?: unknown;
  controls: unknown;
  observedAt?: string;
}): VisionCameraCapability {
  const { profile } = input;
  const facts = plainFactObject(input.facts);
  const controls = validateVisionCameraControls(input.controls);
  const tier = declaredTier(profile, facts);
  const keyBySemantic = new Map<string, string>();
  for (const [key, row] of Object.entries(controls)) {
    const semantic = visionControlSemantic(key, row.nativeName);
    if (!keyBySemantic.has(semantic)) keyBySemantic.set(semantic, key);
  }
  const rows: VisionCapabilityControl[] = Object.entries(controls).map(([key, row]) => {
    const semantic = visionControlSemantic(key, row.nativeName);
    const group = GROUP_BY_SEMANTIC[semantic] ?? 'other';
    const autoSemantic = AUTO_FOR_SEMANTIC[semantic];
    const autoKey = autoSemantic ? keyBySemantic.get(autoSemantic) : undefined;
    const autoRow = autoKey ? controls[autoKey] : undefined;
    const writable = row.writable === true;
    const active = row.active !== false;
    const canTurnAutoOff = Boolean(autoRow && autoRow.writable === true && typeof autoRow.value === 'boolean');
    // A manual control reported inactive while its automatic mode is on becomes writable once that switch is disabled.
    const adjustChannel: VisionCapabilityControl['adjustChannel'] = !writable ? 'read_only'
      : active ? 'direct'
        : canTurnAutoOff ? 'after_auto_off' : 'inactive';
    return {
      key, semantic, label: key, group, kind: typeof row.value === 'boolean' ? 'boolean' : 'range',
      writable, active, value: row.value,
      ...(typeof row.value === 'number' ? { min: row.min, max: row.max, ...(row.step !== undefined ? { step: row.step } : {}) } : {}),
      ...(row.nativeName ? { nativeName: row.nativeName } : {}),
      ...(row.unit ? { unit: row.unit } : {}),
      ...(autoKey ? { autoSwitch: autoKey } : {}),
      adjustChannel,
    };
  });
  const adjustable = rows.filter(row => row.adjustChannel === 'direct' || row.adjustChannel === 'after_auto_off');
  const familyIds = new Set<VisionCapabilityFamily['id']>(rows.map(row => row.group));
  const families: VisionCapabilityFamily[] = FAMILY_ORDER.filter(id => familyIds.has(id)).map(id => ({
    id, label: FAMILY_LABELS[id],
    controls: rows.filter(row => row.group === id).map(row => row.key),
    adjustable: adjustable.filter(row => row.group === id).map(row => row.key),
  }));
  const canAdjust = (semantic: VisionControlSemantic) => adjustable.some(row => row.semantic === semantic);
  const canAdjustAny = (...semantics: VisionControlSemantic[]) => semantics.some(semantic => canAdjust(semantic));
  const operations = tier.operations;
  const goalCoverage = {
    exposure: canAdjustAny('exposureUs', 'gain', 'autoExposure'),
    tone: canAdjustAny('brightness', 'contrast', 'gamma', 'backlightCompensation'),
    color: canAdjustAny('saturation', 'hue'),
    whiteBalance: canAdjustAny('whiteBalanceTemperature', 'redGain', 'blueGain'),
    detail: canAdjust('sharpness'),
    lens: canAdjustAny('focusAbsolute', 'zoomAbsolute'),
    rawBayer: tier.rawDeclared,
    snapshotRestore: operations.has('restore_tuning') || operations.has('controls_set'),
  };
  const gaps: string[] = [];
  if (!adjustable.length) gaps.push('no_adjustable_controls');
  if (!adjustable.some(row => ['brightness', 'exposureUs', 'gain', 'autoExposure'].includes(row.semantic))) gaps.push('no_exposure_or_tone_control');
  if (!canAdjustAny('contrast', 'gamma')) gaps.push('no_contrast_or_gamma_control');
  if (!goalCoverage.color) gaps.push('no_color_saturation_control');
  if (!goalCoverage.whiteBalance) gaps.push('no_white_balance_adjustment_control');
  if (!goalCoverage.detail) gaps.push('no_detail_sharpness_control');
  if (!goalCoverage.snapshotRestore) gaps.push('no_snapshot_restore_channel');
  if (!tier.rawDeclared) gaps.push('raw_bayer_capture_unavailable');
  if (tier.tier === 'L0') gaps.push('runtime_isp_module_write_unavailable');
  const limitations = [
    '档位与能力仅依据当前适配器声明的操作和实际 probe/controls_get 回执，不等于完成真机画质验证。',
    '控件语义按通用命名规则归一化；未知控件保留为 custom 并仍可被原样读写。',
    'L0 多为 USB/UVC 处理帧或仅有运行时控制；这类相机不能输出 Bayer RAW，不能做 RAW 四合一 ISP 标定。',
  ];
  return {
    schema: VISION_CAMERA_CAPABILITY_SCHEMA,
    source: 'device_probe',
    readOnly: true,
    observedAt: input.observedAt ?? new Date().toISOString(),
    camera: {
      adapterId: profile.id, adapterLabel: profile.label, board: profile.board,
      ...(profile.sensorVendor ? { sensorVendor: profile.sensorVendor } : {}),
      sensorModel: profile.sensorModel, sdkVersion: profile.sdkVersion,
      ...(profile.cameraInterface ? { cameraInterface: profile.cameraInterface } : {}),
      ...(profile.cameraMode ? { cameraMode: profile.cameraMode } : {}),
    },
    tier: tier.tier, tierLabel: tier.tierLabel,
    tierBasis: {
      declaredOperations: [...profile.operations],
      rawDeclared: tier.rawDeclared,
      socIspDeclared: tier.socIspDeclared,
      tierSource: 'declared_operations_and_probe_facts',
    },
    controls: rows,
    families,
    goalCoverage,
    gaps,
    facts,
    limitations,
  };
}

/** Read-only live inspection of the camera adapter bound to one experiment. */
export class VisionCameraCapabilityManager {
  constructor(private service: VisionWorkshopService, private devices: VisionDeviceRegistry) {}

  async inspect(owner: string, experimentId: string): Promise<VisionCameraCapability> {
    const experiment = await this.service.getExperiment(owner, experimentId);
    if (!experiment.targetId) throw new VisionWorkshopError('vision_device_adapter_required', 'Bind a real camera adapter before capability inspection', 409);
    if (!experiment.board || !experiment.sensorModel || !experiment.sdkVersion) throw new VisionWorkshopError('vision_device_identity_required', 'Record the configured board, camera and SDK identity before capability inspection', 409);
    const adapter = this.devices.get(experiment.targetId);
    const profile = adapter.profile;
    const missing = (['probe', 'controls_get'] as const).filter(operation => !profile.operations.includes(operation));
    if (missing.length) throw new VisionWorkshopError('vision_camera_capability_probe_unavailable', `Capability inspection requires read-only actual probe and controls_get support; missing: ${missing.join(', ')}`, 503);
    const session = this.devices.acquireSession(experiment.targetId);
    const context: Omit<VisionDeviceContext, 'jobId'> = {
      experimentId, board: experiment.board, sensorModel: experiment.sensorModel, sdkVersion: experiment.sdkVersion,
      ...(experiment.sensorVendor ? { sensorVendor: experiment.sensorVendor } : {}),
      ...(experiment.cameraInterface ? { cameraInterface: experiment.cameraInterface } : {}),
      ...(experiment.cameraMode ? { cameraMode: experiment.cameraMode } : {}),
    };
    try {
      const probed = await session.execute('probe', context, {});
      const facts = probed.result.facts;
      if (!facts || typeof facts !== 'object' || Array.isArray(facts) || !Object.keys(facts).length) throw new VisionWorkshopError('vision_camera_capability_probe_unavailable', 'Capability probe returned no actual adapter facts', 502);
      const read = await session.execute('controls_get', context, {});
      const controls = validateVisionCameraControls(read.result.controls);
      return buildVisionCameraCapability({ profile, facts: facts as VisionJsonObject, controls, observedAt: new Date().toISOString() });
    } finally {
      session.release();
    }
  }
}

export type { VisionCameraControl, VisionJsonObject };
