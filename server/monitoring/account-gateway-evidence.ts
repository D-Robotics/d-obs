import { publicInferenceDiagnostics } from './account-run-diagnostics.js';
import { lookupGatewayRequests, type GatewayAuditQuery } from './gateway-audit-traffic.js';

type Row = Record<string, unknown>;
type Evidence = {
  status: 'matched' | 'ambiguous' | 'not_found' | 'conflict' | 'unavailable' | 'unverified';
  requestId?: string; node?: string; model?: string; platform?: string;
  durationMs?: number; firstContentMs?: number; upstreamMs?: number;
  httpStatus?: number; proxyStatus?: number; phase?: string; gatewayResult?: string;
};
const digest = /^[a-f0-9]{16}$/;
const requestId = /^[a-f0-9]{32}$|^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function gatewayLookupEligible(row: Row) {
  const d = publicInferenceDiagnostics(row.inference_diagnostics);
  if (typeof d?.client === 'object' && d.client.route === 'custom') return false;
  return !!d && d.stage !== 'admission' && !!(d.gatewayRunRef || requestId.test(String(d.requestId)));
}

function query(row: Row, owners: string[]): GatewayAuditQuery | null {
  const d = publicInferenceDiagnostics(row.inference_diagnostics);
  if (!d || !gatewayLookupEligible(row)) return null;
  const start = row.started_at instanceof Date ? row.started_at.getTime() : Date.parse(String(row.started_at));
  const end = row.completed_at instanceof Date ? row.completed_at.getTime() : Date.parse(String(row.completed_at));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const id = typeof d.requestId === 'string' ? d.requestId : undefined;
  if (id && !requestId.test(id)) return null; // never downgrade an exact receipt
  // Without a receipt the digest may cover several tool turns. Bound the lookup
  // to the final dispatch, allowing clock skew but never borrowing a prior winner.
  const dispatch = !id && typeof d.elapsedMs === 'number' ? Math.max(start, end - d.elapsedMs) : start;
  if (!id && end - dispatch > 300_000) return null;
  return { from: dispatch - 5000, to: end + 5000, owners,
    ref: typeof d.gatewayRunRef === 'string' ? d.gatewayRunRef : undefined, id };
}

function number(value: unknown, min = 0, max = 86_400_000) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}

function project(row: Row, raw: Row): Evidence {
  if (raw.status === 'ambiguous' || raw.status === 'not_found' || raw.status === 'conflict') return { status: raw.status };
  const d = publicInferenceDiagnostics(row.inference_diagnostics)!;
  const valid = publicInferenceDiagnostics({ requestId: raw.requestId, platform: raw.platform,
    actualModel: raw.actual, requestedModel: raw.routedModel });
  if (raw.status !== 'matched' || typeof valid?.requestId !== 'string' || !requestId.test(valid.requestId))
    return { status: 'unavailable' };
  const httpStatus = number(raw.http, 100, 599);
  const success = raw.ended === true && raw.outcome === 'success' && httpStatus !== undefined && httpStatus >= 200 && httpStatus < 300;
  const model = valid.actualModel ?? (success && raw.upstream === true ? valid.requestedModel : undefined);
  if ((d.actualModel && model && d.actualModel !== model) || (d.platform && valid.platform && d.platform !== valid.platform) ||
      (d.requestId && d.requestId !== valid.requestId) ||
      (valid.actualModel && valid.requestedModel && valid.actualModel !== valid.requestedModel)) return { status: 'conflict' };
  const proxyStatus = number(raw.proxy, 100, 599);
  const durationMs = number(raw.durationMs);
  const firstContentMs = number(raw.firstContentMs);
  const deadline = typeof d.timeoutMs === 'number' ? d.timeoutMs : d.elapsedMs;
  const timeout = row.error_category === 'timeout' || String(d.reason).endsWith('timeout');
  let phase = 'unknown';
  if (raw.outcome === 'upstream_timeout' || raw.outcome === 'upstream_error' ||
      (!success && raw.attemptReason === 'upstream_timeout')) phase = 'upstream';
  else if (success && proxyStatus && proxyStatus >= 400) phase = 'proxy';
  else if (!raw.ended) phase = 'pending';
  else if (!success) phase = raw.upstream === false ? 'gateway_admission' : 'gateway';
  else if (timeout && typeof deadline === 'number' && firstContentMs !== undefined &&
      firstContentMs >= deadline && d.reason === 'first_chunk_timeout') phase = 'late_content';
  else if (timeout && typeof deadline === 'number' && durationMs !== undefined && durationMs < deadline &&
      (typeof d.elapsedMs !== 'number' || durationMs < d.elapsedMs) &&
      (d.reason !== 'first_chunk_timeout' || firstContentMs !== undefined)) {
    if (d.reason === 'stream_idle_timeout' || d.stage === 'stream') phase = 'stream';
    else if (d.reason === 'first_chunk_timeout' || d.reason === 'headers_timeout')
      phase = d.firstByteMs !== undefined ? 'after_headers' : 'before_headers';
  } else if (row.outcome === 'completed' && !d.reason) phase = 'complete';
  return {
    status: 'matched', phase, requestId: valid.requestId,
    node: /^\d{1,5}$/.test(String(raw.node)) ? String(raw.node) : undefined,
    model: typeof model === 'string' ? model : undefined,
    platform: typeof valid.platform === 'string' ? valid.platform : undefined,
    gatewayResult: !raw.ended ? 'pending' : success ? 'success' : 'failed',
    httpStatus, proxyStatus, durationMs, firstContentMs, upstreamMs: number(raw.upstreamMs),
  };
}

export async function accountGatewayEvidence(
  inputs: { row: Row; owners: string[] }[], database = process.env.RDK_ALERT_GATEWAY_AUDIT_DB,
): Promise<(Evidence | null)[]> {
  const output: (Evidence | null)[] = inputs.map(() => null);
  const queries: GatewayAuditQuery[] = [];
  const indices: number[] = [];
  inputs.slice(0, 20).forEach(({ row, owners }, index) => {
    if (!gatewayLookupEligible(row)) return;
    output[index] = { status: 'unavailable' };
    if (!database) return;
    const lookup = query(row, owners.filter(x => digest.test(x)).slice(0, 16));
    if (!lookup || !lookup.owners.length) { output[index] = { status: 'unverified' }; return; }
    indices.push(index);
    queries.push(lookup);
  });
  if (database && queries.length) {
    try {
      const results = await lookupGatewayRequests(database, queries);
      indices.forEach((index, i) => { output[index] = project(inputs[index].row, results[i]); });
    } catch { /* Preserve the original account report when the secondary audit source is unavailable. */ }
  }
  return output;
}
