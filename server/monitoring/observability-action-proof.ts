import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { sanitizeOpsSummary } from './ops-event-store.js';
import { resolveObservabilityLocatorSecrets } from '../observability/run-locator.js';
import { resolveStudioTraceStoreEnvironment } from '../observability/studio-trace-store.js';
import type { StudioDeploymentEnvironment } from '../../shared/studio-observability.js';

/** Maximum lifetime for a server-issued evidence proof packet. */
export const OBSERVABILITY_EVIDENCE_PROOF_TTL_MS = 10 * 60_000;
export const REF_PATTERN = /^(summary|incident|check|event|slo|trace):[A-Za-z0-9._:-]{1,160}$/;
export const MAX_REFS = 32;

const MAX_TEXT = 500;
const MAX_EVIDENCE_PROOF_TOKEN_BYTES = 16 * 1024;

type EvidenceProofPayload = {
  v: 1;
  scopeDigests: string[];
  refs: string[];
  environment: StudioDeploymentEnvironment;
  runId: string | null;
  issuedAt: number;
};

const ENVIRONMENTS = new Set<StudioDeploymentEnvironment>([
  'production',
  'staging',
  'development',
  'test',
]);

function normalizeEnvironment(value: unknown): StudioDeploymentEnvironment | null {
  const candidate = String(value ?? '').trim().toLowerCase();
  return ENVIRONMENTS.has(candidate as StudioDeploymentEnvironment)
    ? (candidate as StudioDeploymentEnvironment)
    : null;
}

function text(value: unknown, max = MAX_TEXT): string {
  return sanitizeOpsSummary(value, max).trim();
}

function scopeDigest(scope: string): string {
  return createHash('sha256').update(`rdk-observability-action-scope\0${scope}`).digest('hex');
}

/** 签发永远只用当前密钥（环内第一把）。 */
function proofSignature(encodedPayload: string): string {
  return signProof(encodedPayload, resolveObservabilityLocatorSecrets()[0]);
}

function signProof(encodedPayload: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`rdk-observability-evidence-v1\0${encodedPayload}`)
    .digest('base64url');
}

/** 证明格式不变（`<payload>.<signature>`）；宽限期内环内任一密钥的签名都接受，尝试次数以环大小为上界。 */
function proofSignatureMatches(encodedPayload: string, signature: string): boolean {
  const actualBytes = Buffer.from(signature);
  for (const secret of resolveObservabilityLocatorSecrets()) {
    const expectedBytes = Buffer.from(signProof(encodedPayload, secret));
    if (actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes)) {
      return true;
    }
  }
  return false;
}

/** Issue a bounded, account-scoped proof for the exact refs shown by copilot. */
export function issueObservabilityEvidenceProof(input: {
  accountScopeIds: string[];
  evidenceRefs: string[];
  /** Server-derived deployment environment bound into the signed packet. */
  environment?: StudioDeploymentEnvironment;
  runId?: string | null;
  now?: number;
}): string {
  const scopeDigests = [
    ...new Set(input.accountScopeIds.map((scope) => text(scope, 256)).filter(Boolean)),
  ]
    .map(scopeDigest)
    .slice(0, 1_024)
    .sort();
  const refs = [
    ...new Set(
      input.evidenceRefs.map((ref) => text(ref, 180)).filter((ref) => REF_PATTERN.test(ref)),
    ),
  ]
    .slice(0, MAX_REFS)
    .sort();
  const environment = normalizeEnvironment(input.environment ?? resolveStudioTraceStoreEnvironment());
  if (!scopeDigests.length || !refs.length || !environment) {
    throw new Error('action_evidence_proof_input_invalid');
  }
  const issuedAt = Number.isFinite(input.now) ? Number(input.now) : Date.now();
  const payload: EvidenceProofPayload = {
    v: 1,
    scopeDigests,
    refs,
    environment,
    runId: input.runId ? text(input.runId, 256) : null,
    issuedAt,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${proofSignature(encoded)}`;
}

/** Verify that every proposed ref was present in a recent, server-issued packet. */
export function verifyObservabilityEvidenceProof(
  token: unknown,
  input: {
    accountScopeId: string;
    evidenceRefs: string[];
    /** Must match the signed packet and the server's current deployment scope. */
    environment?: StudioDeploymentEnvironment;
    runId?: string | null;
    now?: number;
  },
): boolean {
  if (
    typeof token !== 'string' ||
    Buffer.byteLength(token, 'utf8') > MAX_EVIDENCE_PROOF_TOKEN_BYTES
  ) {
    return false;
  }
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  let payload: EvidenceProofPayload;
  try {
    const parsed = JSON.parse(
      Buffer.from(parts[0], 'base64url').toString('utf8'),
    ) as Partial<EvidenceProofPayload>;
    if (parsed?.v !== 1 || !Array.isArray(parsed.scopeDigests) || !Array.isArray(parsed.refs))
      return false;
    const environment = normalizeEnvironment(parsed.environment);
    if (!environment) return false;
    payload = {
      v: 1,
      scopeDigests: parsed.scopeDigests.map((item) => String(item)).slice(0, 1_024),
      refs: parsed.refs.map((item) => String(item)).slice(0, MAX_REFS),
      environment,
      runId: parsed.runId ? text(parsed.runId, 256) : null,
      issuedAt: Number(parsed.issuedAt),
    };
  } catch {
    return false;
  }
  if (!proofSignatureMatches(parts[0], parts[1])) return false;
  const now = Number.isFinite(input.now) ? Number(input.now) : Date.now();
  if (
    !Number.isFinite(payload.issuedAt) ||
    payload.issuedAt > now + 30_000 ||
    now - payload.issuedAt > OBSERVABILITY_EVIDENCE_PROOF_TTL_MS
  )
    return false;
  const scope = text(input.accountScopeId, 256);
  if (!scope || !payload.scopeDigests.includes(scopeDigest(scope))) return false;
  const environment = normalizeEnvironment(input.environment ?? resolveStudioTraceStoreEnvironment());
  if (!environment || payload.environment !== environment) return false;
  const proposedRefs = [...new Set(input.evidenceRefs.map((ref) => text(ref, 180)))];
  if (
    !proposedRefs.length ||
    proposedRefs.some((ref) => !REF_PATTERN.test(ref) || !payload.refs.includes(ref))
  )
    return false;
  const requestedRunId = input.runId ? text(input.runId, 256) : null;
  return payload.runId === requestedRunId;
}
