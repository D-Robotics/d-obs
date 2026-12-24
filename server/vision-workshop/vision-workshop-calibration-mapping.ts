/** Read-only interpretation of saved binding declarations, never SDK qualification. */
import type { VisionDeviceProfile, VisionExperiment } from './vision-workshop-domain-types.js';

export const VISION_CALIBRATION_KINDS = ['blc', 'lsc', 'ccm', 'awb'] as const;
export type VisionCalibrationKind = typeof VISION_CALIBRATION_KINDS[number];
const identityFields = ['board', 'sensorVendor', 'sensorModel', 'sdkVersion', 'cameraInterface', 'cameraMode'] as const;
export interface VisionCalibrationMapping {
  status: 'unavailable' | 'unknown' | 'declared';
  reason: string;
  evidenceSource: 'adapter-registry' | 'persisted-device-probe';
  probeRunId?: string;
  recordedAt?: string;
  preparation?: { kind: 'dpcc-auto-factory-then-bypass-ge-dpcc'; profileSha256: string; qualification: 'declared-not-qualified' };
}

export function visionCalibrationMapping(experiment: VisionExperiment, profile: VisionDeviceProfile | undefined, operation: VisionCalibrationKind | 'gamma' | 'noise' | 'ca'): VisionCalibrationMapping {
  const adapterMissing: VisionCalibrationMapping = { status: 'unavailable', reason: 'matching_calibration_adapter_required', evidenceSource: 'adapter-registry' };
  // Gamma, NP and CA are CPU-computable only; no SDK apply branch exists yet.
  if (!(VISION_CALIBRATION_KINDS as readonly string[]).includes(operation)) return { ...adapterMissing, reason: 'offline_compute_only_sdk_apply_not_adapted' };
  if (!profile || profile.id !== experiment.targetId || !identityFields.every(key => profile[key] === experiment[key])) {
    return adapterMissing;
  }
  const adapterDeclared = profile.operations.includes('calibration_apply');
  // Select the latest probe before validating it. A failed or changed-profile
  // probe must not make an older declaration appear current.
  const probe = experiment.deviceRuns.findLast(run => run.operation === 'probe' && run.adapterId === profile.id);
  const source = { evidenceSource: 'persisted-device-probe' as const,
    ...(probe ? { probeRunId: probe.id, recordedAt: probe.createdAt } : {}) };
  const unknown = (reason: string): VisionCalibrationMapping => adapterDeclared ? { ...source, status: 'unknown', reason } : adapterMissing;
  if (!probe) return unknown('calibration_binding_probe_required');
  if (probe.status !== 'completed') return unknown('latest_device_probe_failed');
  if (!identityFields.every(key => probe[key] === profile[key])) return unknown('device_probe_profile_mismatch');
  const result = probe.evidence.result;
  const facts = result && typeof result === 'object' && !Array.isArray(result) ? result.facts : undefined;
  if (!facts || typeof facts !== 'object' || Array.isArray(facts)) return unknown('calibration_binding_probe_required');
  if (facts.nativeSdkAvailable === false) return { ...source, status: 'unavailable', reason: 'native_sdk_runtime_unavailable' };
  const bindings = facts.calibrationBindings;
  if (!Array.isArray(bindings) || bindings.length > VISION_CALIBRATION_KINDS.length || new Set(bindings).size !== bindings.length || bindings.some(value => !VISION_CALIBRATION_KINDS.includes(value as VisionCalibrationKind))) {
    return unknown('calibration_binding_probe_required');
  }
  if (bindings.includes(operation) && !adapterDeclared) return adapterMissing;
  const declarations = facts.calibrationPreparations;
  const item = declarations && typeof declarations === 'object' && !Array.isArray(declarations) ? (declarations as Record<string, unknown>)[operation] : undefined;
  const p = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : {};
  const preparation: VisionCalibrationMapping['preparation'] = operation === 'lsc' && p.schema === 'rdk.calibration-preparation-declaration.v1'
    && p.kind === 'dpcc-auto-factory-then-bypass-ge-dpcc' && p.qualification === 'declared-not-qualified' && typeof p.profileSha256 === 'string' && /^[a-f0-9]{64}$/.test(p.profileSha256)
    ? { kind: p.kind, profileSha256: p.profileSha256, qualification: p.qualification } : undefined;
  return { ...source, ...(preparation && bindings.includes(operation) ? { preparation } : {}), status: bindings.includes(operation) ? 'declared' : 'unavailable',
    reason: bindings.includes(operation) ? 'saved_sdk_binding_declared_qualification_unverified' : 'saved_sdk_binding_missing' };
}

/** Carry the saved declaration as a device precondition; preserve explicit stale values so the device rejects them. */
export function visionCalibrationApplyOptions(experiment: VisionExperiment, profile: VisionDeviceProfile | undefined, operation: VisionCalibrationKind | 'gamma' | 'noise' | 'ca',
  options: { illuminantId?: string; pipelinePreparationSha256?: string } = {}) {
  const preparation = visionCalibrationMapping(experiment, profile, operation).preparation;
  return preparation && options.pipelinePreparationSha256 === undefined
    ? { ...options, pipelinePreparationSha256: preparation.profileSha256 } : { ...options };
}
