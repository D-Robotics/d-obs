import { createHmac } from 'node:crypto';
import type { TelemetryRole } from '../../shared/telemetry-data-governance.js';

export const TELEMETRY_AUDIT_ACTIONS = [
  'read',
  'search',
  'advanced_link',
  'payload_read',
  'payload_capture',
  'grant_change',
  'policy_change',
  'retention_change',
  'deletion',
  'redaction_failure',
  'access_denial',
] as const;

export type TelemetryAuditAction = (typeof TELEMETRY_AUDIT_ACTIONS)[number];
export type TelemetryAuditDecision = 'allowed' | 'denied';
export type TelemetryAuditResult =
  | 'authorized'
  | 'denied'
  | 'completed'
  | 'failed'
  | 'redacted'
  | 'scheduled';

export interface TelemetryAuditEvent {
  eventVersion: 1;
  occurredAt: string;
  actorRef: string;
  actorRole: TelemetryRole;
  accountScopeRef: string;
  action: TelemetryAuditAction;
  targetType: 'trace' | 'run' | 'session' | 'grant' | 'policy' | 'retention' | 'account';
  targetRef: string;
  decision: TelemetryAuditDecision;
  /** Bounded policy purpose code, never a free-text payload or prompt. */
  purposeCode: string;
  requestCorrelationRef: string;
  result: TelemetryAuditResult;
}

export interface TelemetryAuditSink {
  /** Must durably append or reject. Existing events must never be updated/deleted. */
  append(event: Readonly<TelemetryAuditEvent>): Promise<void>;
}

export interface TelemetryAuditInput {
  actorId: string;
  actorRole: TelemetryRole;
  accountScopeId: string;
  action: TelemetryAuditAction;
  targetType: TelemetryAuditEvent['targetType'];
  targetIdentifier?: string | null;
  decision: TelemetryAuditDecision;
  purposeCode: string;
  requestCorrelationId: string;
  result: TelemetryAuditResult;
  occurredAt?: number;
}

export class TelemetryAuditUnavailableError extends Error {
  readonly code = 'telemetry_audit_unavailable';

  constructor() {
    super('required telemetry audit durability is unavailable');
    this.name = 'TelemetryAuditUnavailableError';
  }
}

const CODE_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/;
const REF_PATTERN = /^ref_[A-Za-z0-9_-]{32,64}$/;

function boundedCode(value: unknown, fallback: string): string {
  const code = String(value ?? '')
    .trim()
    .toLowerCase();
  return CODE_PATTERN.test(code) ? code : fallback;
}

function ref(secret: string, domain: string, value: unknown): string {
  return `ref_${createHmac('sha256', secret)
    .update(`${domain}\0${String(value ?? '').trim()}`)
    .digest('base64url')}`;
}

/**
 * 同一标识在密钥环内可能对应的全部引用（当前密钥在前，已去重）。
 * 审计表只追加、写入方永远只用当前密钥，所以轮换前的行保留旧密钥下的引用；
 * 按引用匹配或检索跨轮换边界的审计行时，用本函数对环内每把密钥各算一个候选，
 * 再以参数化查询（例如 `actor_ref = any($1)`）匹配，不得把密钥材料拼进语句。
 */
export function auditReferenceCandidates(
  secrets: readonly string[],
  domain: string,
  value: unknown,
): string[] {
  return [...new Set(secrets.map((secret) => ref(secret, domain, value)))];
}

export function createContentFreeAuditEvent(
  input: TelemetryAuditInput,
  secret: string,
): TelemetryAuditEvent {
  if (String(secret).length < 16) throw new TypeError('audit reference secret is too short');
  const timestamp = Number.isFinite(input.occurredAt) ? Number(input.occurredAt) : Date.now();
  const targetIdentifier = String(input.targetIdentifier ?? input.targetType);
  const event: TelemetryAuditEvent = {
    eventVersion: 1,
    occurredAt: new Date(timestamp).toISOString(),
    actorRef: ref(secret, 'actor', input.actorId),
    actorRole: input.actorRole,
    accountScopeRef: ref(secret, 'account-scope', input.accountScopeId),
    action: input.action,
    targetType: input.targetType,
    targetRef: ref(secret, input.targetType, targetIdentifier),
    decision: input.decision,
    purposeCode: boundedCode(input.purposeCode, 'unspecified'),
    requestCorrelationRef: ref(secret, 'request', input.requestCorrelationId),
    result: input.result,
  };
  assertContentFreeAuditEvent(event);
  return event;
}

export function assertContentFreeAuditEvent(event: TelemetryAuditEvent): void {
  const expectedKeys = [
    'accountScopeRef',
    'action',
    'actorRef',
    'actorRole',
    'decision',
    'eventVersion',
    'occurredAt',
    'purposeCode',
    'requestCorrelationRef',
    'result',
    'targetRef',
    'targetType',
  ];
  const actualKeys = Object.keys(event).sort((left, right) => left.localeCompare(right));
  if (
    actualKeys.length !== expectedKeys.length ||
    actualKeys.some((key, index) => key !== expectedKeys[index]) ||
    event.eventVersion !== 1 ||
    !Number.isFinite(Date.parse(event.occurredAt)) ||
    !REF_PATTERN.test(event.actorRef) ||
    !REF_PATTERN.test(event.accountScopeRef) ||
    !REF_PATTERN.test(event.targetRef) ||
    !REF_PATTERN.test(event.requestCorrelationRef) ||
    !TELEMETRY_AUDIT_ACTIONS.includes(event.action) ||
    !['account_owner', 'telemetry_administrator'].includes(event.actorRole) ||
    !['allowed', 'denied'].includes(event.decision) ||
    !['trace', 'run', 'session', 'grant', 'policy', 'retention', 'account'].includes(
      event.targetType,
    ) ||
    !['authorized', 'denied', 'completed', 'failed', 'redacted', 'scheduled'].includes(
      event.result,
    ) ||
    !CODE_PATTERN.test(event.purposeCode)
  ) {
    throw new TypeError('telemetry audit event is not content-free');
  }
}

/**
 * All protected work is invoked only after its content-free authorization event
 * has been durably appended. An append failure leaves the callback untouched.
 * `referenceSecret` 必须是密钥环的当前密钥（`telemetryAuditReferenceSecrets()[0]`）：
 * 引用格式不变、不写 schema，轮换由校验/检索方的候选集承担。
 */
export class TelemetryAuditGuard {
  constructor(
    private readonly sink: TelemetryAuditSink,
    private readonly referenceSecret: string,
  ) {}

  async append(input: TelemetryAuditInput): Promise<TelemetryAuditEvent> {
    const event = Object.freeze(createContentFreeAuditEvent(input, this.referenceSecret));
    try {
      await this.sink.append(event);
      return event;
    } catch {
      throw new TelemetryAuditUnavailableError();
    }
  }

  async runProtected<T>(
    input: Omit<TelemetryAuditInput, 'decision' | 'result'>,
    operation: () => Promise<T> | T,
  ): Promise<T> {
    await this.append({ ...input, decision: 'allowed', result: 'authorized' });
    return operation();
  }

  async deny(input: Omit<TelemetryAuditInput, 'decision' | 'result'>): Promise<never> {
    await this.append({ ...input, decision: 'denied', result: 'denied' });
    throw new Error('not_found');
  }
}