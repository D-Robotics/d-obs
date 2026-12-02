/**
 * ops 事件 → OTLP 日志域增量镜像。
 *
 * 工具调用失败、客户端错误、进程级崩溃等离散错误事件正本在 studio_ops_events
 * （告警/事故域），日志查询与事故根因关联读的是日志域——本镜像按白名单把
 * 错误类事件以 ERROR/WARN 级别补写进 studio_observability_logs，让日志页
 * 能按应用检索工具/客户端错误。
 *
 * 约束：计数型事件（http_5xx、action_list_read、sso_login_attempt 等）是
 * 指标语义，不镜像；created_at 单调游标增量拉取、幂等；归属经凭据注册表
 * 反查（rdkstudio-web → owner 哈希），查不到回退平台自身。
 */
import { insertLogRecords, type NormalizedLogRecord } from '../observability/ai-ecosystem-logs-store.js';
import { SSO_AUTH_EVENT_CODES } from './sso-observability.js';

export const MIRROR_EVENT_CODES = [
  'tool_call',
  'client_error',
  'client_observation',
  'console_error',
  'dependency_unavailable',
  'process_unhandled_error',
  'policy_refresh_failed',
] as const;

/** SSO 认证失败类事件（仅 outcome in ('error','degraded') 镜像，正常登录/用户输错不灌日志）。 */
export const SSO_FAILURE_MIRROR_EVENT_CODES = SSO_AUTH_EVENT_CODES;

const MIRROR_BATCH = 5_000;
const MIRROR_SERVICE = 'rdstudio-web-opt';
const MIRROR_ENVIRONMENT = 'production';
const DEFAULT_OWNER = 'service:d-obs';
const MAX_BODY = 1_000;

function severityFor(outcome: string, hint: string): { text: string; number: number } {
  if (outcome === 'error' || hint === 'critical') return { text: 'ERROR', number: 17 };
  if (hint === 'warning') return { text: 'WARN', number: 13 };
  return { text: 'INFO', number: 9 };
}

export type MirrorableOpsEventRow = {
  occurred_at: Date | string;
  component: unknown;
  event_code: unknown;
  outcome: unknown;
  severity_hint: unknown;
  safe_summary: unknown;
  tenant_id: unknown;
  correlation?: unknown;
  metadata?: unknown;
};

function existingCorrelation(row: MirrorableOpsEventRow): Record<string, unknown> {
  return row.correlation && typeof row.correlation === 'object' && !Array.isArray(row.correlation)
    ? row.correlation as Record<string, unknown>
    : {};
}

function safeSsoMirrorAttributes(row: MirrorableOpsEventRow): Record<string, string | number> {
  const raw = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
    ? (row.metadata as Record<string, unknown>)
    : null;
  if (!raw) return {};
  const out: Record<string, string | number> = {};
  const stringMap: Array<[string, string]> = [
    ['route', 'http.route'],
    ['action', 'sso.action'],
    ['channel', 'sso.channel'],
    ['stage', 'sso.stage'],
    ['error_category', 'sso.error_category'],
    ['cause_code', 'sso.cause_code'],
    ['client_type', 'sso.client_type'],
  ];
  for (const [src, dst] of stringMap) {
    const val = typeof raw[src] === 'string' ? raw[src].trim().slice(0, 96) : '';
    if (val) out[dst] = val;
  }
  const status = Number(raw.status);
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    out['http.status_code'] = status;
  }
  return out;
}

function existingTraceId(value: unknown, length: number): string | null {
  if (typeof value !== 'string') return null;
  const id = value.trim().toLowerCase();
  return id.length === length && /^[0-9a-f]+$/.test(id) && !/^0+$/.test(id) ? id : null;
}

export function eventToLogRecord(row: MirrorableOpsEventRow): NormalizedLogRecord | null {
  const summary = String(row.safe_summary ?? '').trim();
  if (!summary) return null;
  const severity = severityFor(String(row.outcome ?? ''), String(row.severity_hint ?? 'warning'));
  const occurredMs = Date.parse(String(row.occurred_at));
  const correlation = existingCorrelation(row);
  // Preserve existing IDs only; a run ID is not evidence of a trace identity.
  const runId = typeof correlation.run_id === 'string' && /^[a-zA-Z0-9._:-]{1,200}$/.test(correlation.run_id)
    ? correlation.run_id : null;
  return {
    service: MIRROR_SERVICE,
    environment: MIRROR_ENVIRONMENT,
    severityText: severity.text,
    severityNumber: severity.number,
    body: summary.slice(0, MAX_BODY),
    attributes: {
      'event.code': String(row.event_code ?? '').slice(0, 64),
      'event.component': String(row.component ?? '').slice(0, 64),
      'event.tenant': String(row.tenant_id ?? '').slice(0, 64),
      ...(runId ? { 'moss.run.id': runId } : {}),
      ...safeSsoMirrorAttributes(row),
    },
    traceId: existingTraceId(correlation.trace_id, 32),
    spanId: existingTraceId(correlation.span_id, 16),
    timestampMs: Number.isFinite(occurredMs) ? occurredMs : Date.now(),
  };
}

type Pool = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

async function resolveRdkstudioOwner(pool: Pool): Promise<string> {
  try {
    const result = await pool.query(
      `select owner from public.studio_obs_ingest_tokens
        where subject_id = 'rdkstudio-web' and status = 'active'
        order by created_at desc limit 1`,
    );
    const owner = result.rows[0] ? String(result.rows[0].owner ?? '') : '';
    if (owner) return owner;
  } catch {
    // 注册表不可用时回退平台归属，不阻断镜像。
  }
  return DEFAULT_OWNER;
}

export async function mirrorOpsEventsToLogs(
  pool: Pool,
  cursor: string | null,
  insert: typeof insertLogRecords = insertLogRecords,
): Promise<{ mirrored: number; nextCursor: string | null }> {
  const result = await pool.query(
    `select occurred_at, component, event_code, outcome, severity_hint, safe_summary, tenant_id, correlation, metadata, created_at
       from public.studio_ops_events
      where (
              event_code = any($1::text[])
              or (event_code = any($4::text[]) and outcome in ('error', 'degraded'))
            )
        and ($2::timestamptz is null or created_at > $2::timestamptz)
      order by created_at asc
      limit $3`,
    [[...MIRROR_EVENT_CODES], cursor, MIRROR_BATCH, [...SSO_FAILURE_MIRROR_EVENT_CODES]],
  );
  if (!result.rows.length) return { mirrored: 0, nextCursor: cursor };
  const owner = await resolveRdkstudioOwner(pool);
  const records = result.rows
    .map((row) => eventToLogRecord(row as MirrorableOpsEventRow))
    .filter((record): record is NormalizedLogRecord => record !== null);
  const mirrored = records.length ? await insert(owner, records) : 0;
  const lastCreated = result.rows[result.rows.length - 1]!.created_at;
  return { mirrored, nextCursor: new Date(String(lastCreated)).toISOString() };
}
