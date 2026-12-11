import { createHash, createHmac } from 'node:crypto';
import {
  openRingToken,
  sealRingToken,
  secretKeyId,
  type RingKey,
} from '../secret-ring.js';
import type { TelemetryPermission, TelemetryRole } from '../../shared/telemetry-data-governance.js';

export interface TelemetryActor {
  actorId: string;
  role: TelemetryRole;
  /** Scope derived from the authenticated server session, never request input. */
  authenticatedAccountScopeId: string;
  /** Required for administrators; owners are always limited to their authenticated scope. */
  entitledAccountScopeIds?: readonly string[];
  permissions: readonly TelemetryPermission[];
  /** Changes on logout/account switch and binds cursors to one authorization context. */
  authorizationRevision: string;
}

export interface TelemetryAccessRequest {
  permission: TelemetryPermission;
  selectedAccountScopeId?: string;
  /** Accepted only to make ignoring client claims explicit and testable. */
  claimedAccountScopeId?: string;
}

export type TelemetryAccessDecision =
  | {
      allowed: true;
      accountScopeId: string;
      actorId: string;
      role: TelemetryRole;
      permission: TelemetryPermission;
      authorizationRevision: string;
    }
  | { allowed: false; publicReason: 'not_found' };

const clean = (value: unknown, max = 256): string =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, '')
    .trim()
    .slice(0, max);

export function authorizeTelemetryAccess(
  actor: TelemetryActor,
  request: TelemetryAccessRequest,
): TelemetryAccessDecision {
  const actorId = clean(actor.actorId);
  const authenticatedScope = clean(actor.authenticatedAccountScopeId);
  const authorizationRevision = clean(actor.authorizationRevision, 128);
  if (
    !actorId ||
    !authenticatedScope ||
    !authorizationRevision ||
    !actor.permissions.includes(request.permission)
  ) {
    return { allowed: false, publicReason: 'not_found' };
  }

  if (actor.role === 'account_owner') {
    const selected = clean(request.selectedAccountScopeId || authenticatedScope);
    return selected === authenticatedScope
      ? {
          allowed: true,
          accountScopeId: authenticatedScope,
          actorId,
          role: actor.role,
          permission: request.permission,
          authorizationRevision,
        }
      : { allowed: false, publicReason: 'not_found' };
  }

  const selected = clean(request.selectedAccountScopeId);
  const entitled = new Set((actor.entitledAccountScopeIds ?? []).map((scope) => clean(scope)));
  if (!selected || !entitled.has(selected)) return { allowed: false, publicReason: 'not_found' };
  return {
    allowed: true,
    accountScopeId: selected,
    actorId,
    role: actor.role,
    permission: request.permission,
    authorizationRevision,
  };
}

export interface ScopePredicate {
  sql: string;
  values: readonly [string];
}

/** Every governed repository query starts with this authoritative predicate. */
export function authoritativeScopePredicate(
  decision: Extract<TelemetryAccessDecision, { allowed: true }>,
  placeholder = 1,
): ScopePredicate {
  if (!Number.isSafeInteger(placeholder) || placeholder < 1) {
    throw new TypeError('invalid SQL placeholder');
  }
  return { sql: `account_scope_id = $${placeholder}`, values: [decision.accountScopeId] };
}

export interface ScopedLookupRepository<T> {
  findInAccountScope(accountScopeId: string, opaqueIdentifier: string): Promise<T | null>;
}

export type IdorSafeLookupResult<T> =
  | { found: true; value: T }
  | { found: false; publicReason: 'not_found' };

/** A foreign identifier and a missing identifier intentionally have the same result. */
export async function idorSafeScopedLookup<T>(input: {
  decision: TelemetryAccessDecision;
  opaqueIdentifier: string;
  repository: ScopedLookupRepository<T>;
}): Promise<IdorSafeLookupResult<T>> {
  const identifier = clean(input.opaqueIdentifier, 512);
  if (!input.decision.allowed || !identifier) return { found: false, publicReason: 'not_found' };
  const value = await input.repository.findInAccountScope(
    input.decision.accountScopeId,
    identifier,
  );
  return value === null ? { found: false, publicReason: 'not_found' } : { found: true, value };
}

interface GovernanceCursorPayload {
  version: 1;
  scopeDigest: string;
  authorizationDigest: string;
  permission: TelemetryPermission;
  position: string;
  expiresAt: number;
}

const CURSOR_AAD = 'governance-cursor-v1';
const CURSOR_SECRET_MIN_LENGTH = 16;
const MAX_CURSOR_CIPHERTEXT_BYTES = 4_096;

function digest(secret: string, domain: string, value: string): string {
  return createHmac('sha256', secret).update(`${domain}\0${value}`).digest('base64url');
}

function cursorKey(secret: string): Buffer {
  return createHash('sha256').update(`${CURSOR_AAD}\0${secret}`).digest();
}

/** 签发与校验共用的密钥环：当前密钥在前，其后为已清洗、去重、足够长的宽限期旧密钥。 */
function cursorSecrets(secret: string, previousSecrets: readonly string[] = []): string[] {
  return [...new Set([secret, ...previousSecrets].map((value) => clean(value, 1_024)))].filter(
    (value) => value.length >= CURSOR_SECRET_MIN_LENGTH,
  );
}

function cursorRing(secrets: readonly string[]): RingKey[] {
  return secrets.map((value) => ({ id: secretKeyId(value), key: cursorKey(value) }));
}

/** 密封永远只用当前密钥：`v1.<kid>.<iv>.<cipher>.<tag>`，`kid` 用于校验时选钥。 */
function sealCursor(secret: string, payload: GovernanceCursorPayload): string {
  return sealRingToken(cursorRing([secret]), CURSOR_AAD, JSON.stringify(payload));
}

/**
 * 校验接受带密钥标识的新格式（按标识选钥，只解密一次），以及引入密钥环之前的
 * `v1.<iv>.<cipher>.<tag>`（无标识，依次尝试环内每把密钥，次数以环大小为上界），
 * 并返回打开令牌的那把密钥——作用域与授权摘要都与它绑定。
 */
function unsealCursor(
  secrets: readonly string[],
  token: unknown,
): { secret: string; payload: Partial<GovernanceCursorPayload> } | null {
  const opened = openRingToken(
    cursorRing(secrets),
    CURSOR_AAD,
    token,
    MAX_CURSOR_CIPHERTEXT_BYTES,
  );
  if (!opened) return null;
  const secret = secrets.find((value) => secretKeyId(value) === opened.id);
  if (!secret) return null;
  try {
    return { secret, payload: JSON.parse(opened.plaintext) as Partial<GovernanceCursorPayload> };
  } catch {
    return null;
  }
}

export function issueGovernanceCursor(input: {
  decision: Extract<TelemetryAccessDecision, { allowed: true }>;
  position: string;
  secret: string;
  now?: number;
  ttlMs?: number;
}): string | null {
  const secret = clean(input.secret, 1_024);
  const position = clean(input.position, 512);
  if (!secret || secret.length < 16 || !position) return null;
  const now = Number.isFinite(input.now) ? Number(input.now) : Date.now();
  const ttlMs = Math.max(30_000, Math.min(30 * 60_000, input.ttlMs ?? 10 * 60_000));
  const payload: GovernanceCursorPayload = {
    version: 1,
    scopeDigest: digest(secret, 'scope', input.decision.accountScopeId),
    authorizationDigest: digest(
      secret,
      'authorization',
      `${input.decision.actorId}\0${input.decision.authorizationRevision}`,
    ),
    permission: input.decision.permission,
    position,
    expiresAt: now + ttlMs,
  };
  return sealCursor(secret, payload);
}

export function verifyGovernanceCursor(input: {
  token: unknown;
  decision: TelemetryAccessDecision;
  secret: string;
  /** 轮换宽限期旧密钥（由近到远）；只参与校验，不签发。 */
  previousSecrets?: readonly string[];
  now?: number;
}): { position: string } | null {
  if (!input.decision.allowed) return null;
  const current = clean(input.secret, 1_024);
  if (current.length < 16) return null;
  const secrets = cursorSecrets(current, input.previousSecrets);
  try {
    const opened = unsealCursor(secrets, input.token);
    if (!opened) return null;
    const parsed = opened.payload;
    const now = Number.isFinite(input.now) ? Number(input.now) : Date.now();
    if (
      parsed.version !== 1 ||
      parsed.permission !== input.decision.permission ||
      parsed.scopeDigest !== digest(opened.secret, 'scope', input.decision.accountScopeId) ||
      parsed.authorizationDigest !==
        digest(
          opened.secret,
          'authorization',
          `${input.decision.actorId}\0${input.decision.authorizationRevision}`,
        ) ||
      !Number.isFinite(parsed.expiresAt) ||
      Number(parsed.expiresAt) <= now
    ) {
      return null;
    }
    const position = clean(parsed.position, 512);
    return position ? { position } : null;
  } catch {
    return null;
  }
}

/** Prevent a desktop outbox partition from being sent after an account switch. */
export function mayDrainTelemetryPartition(input: {
  partitionAccountScopeId: string;
  activeCredentialAccountScopeId: string;
  access: TelemetryAccessDecision;
}): boolean {
  return (
    input.access.allowed &&
    clean(input.partitionAccountScopeId) === input.access.accountScopeId &&
    clean(input.activeCredentialAccountScopeId) === input.access.accountScopeId
  );
}