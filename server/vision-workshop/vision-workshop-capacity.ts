import type { VisionDeviceOperation } from './vision-workshop-domain-types.js';

export const VISION_DEVICE_EVIDENCE_MAX_BYTES = 64 * 1024;
// Include the receipt envelope and the UTF-8 encoding of its bounded identity.
export const VISION_DEVICE_RECEIPT_MAX_BYTES = VISION_DEVICE_EVIDENCE_MAX_BYTES + 4 * 1024;

/** Bound all supported normal ledger writes before accepting an AI run.
 * A snapshot can probe/start/probe; every assessment may verify a new best.
 * A native mode change can set controls then obtain a new typed snapshot.
 * Final restoration has its own receipt allowance.
 * This is an admission bound, not a claim about actual calls or free disk bytes.
 */
export function visionAiDeviceRunBudget(maxRounds: number, operations: readonly VisionDeviceOperation[]): number {
  const snapshot = operations.includes('preview_start') ? 3 : 1;
  const adjustment = ['controls_set', 'apply_tuning', 'tuning_get'].every(op => operations.includes(op as VisionDeviceOperation)) ? 2 : 1;
  return snapshot * (maxRounds + 2) + adjustment * maxRounds;
}

export interface VisionAiArchiveCapacity {
  maxRoundsAvailable: number;
  rounds: Array<{ maxRounds: number; requiredFrames: number; requiredDeviceRecords: number; reason?: string }>;
  evidenceSource: 'persisted-store-and-configured-limits';
}
