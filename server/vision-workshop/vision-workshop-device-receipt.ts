import { createHash } from 'node:crypto';

/** Pixels remain in verified assets, outside JSON receipts. */
export function visionDeviceReceipt(result: Record<string, unknown>): Record<string, unknown> {
  const receipt = { ...result }; delete receipt.contentBase64;
  if (receipt.vendorCandidate && typeof receipt.vendorCandidate === 'object' && !Array.isArray(receipt.vendorCandidate)) {
    const candidate = { ...receipt.vendorCandidate as Record<string, unknown> }; delete candidate.contentBase64;
    receipt.vendorCandidate = candidate;
  }
  return receipt;
}

/** Full restorable snapshots have their own storage; operation history binds their hashes. */
export function visionDeviceLedgerReceipt(result: Record<string, unknown>): Record<string, unknown> {
  const receipt = visionDeviceReceipt(result);
  const summarize = (value: unknown): unknown => value && typeof value === 'object' && !Array.isArray(value)
    ? { sha256: createHash('sha256').update(JSON.stringify(value)).digest('hex'), fields: Object.keys(value as Record<string, unknown>),
      ...Object.fromEntries(['kind', 'snapshotId', 'layoutHash'].filter(key => typeof (value as Record<string, unknown>)[key] === 'string').map(key => [key, (value as Record<string, unknown>)[key]])) }
    : value;
  if (receipt.config) receipt.config = summarize(receipt.config);
  if (receipt.observations) receipt.observations = summarize(receipt.observations);
  if (receipt.baseline && typeof receipt.baseline === 'object') {
    const baseline = receipt.baseline as Record<string, unknown>;
    receipt.baseline = { config: summarize(baseline.config), ruleCount: Array.isArray(baseline.rules) ? baseline.rules.length : 0 };
  }
  if (receipt.evidence && typeof receipt.evidence === 'object' && !Array.isArray(receipt.evidence)) {
    const evidence = { ...receipt.evidence as Record<string, unknown> };
    if (evidence.config) evidence.config = summarize(evidence.config);
    receipt.evidence = evidence;
  }
  return receipt;
}
