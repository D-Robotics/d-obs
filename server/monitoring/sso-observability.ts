/**
 * SSO / 账号认证可观测单一事实源（d-obs 侧）。
 *
 * 覆盖登录、注册、发码、重置密码、微信登录/绑定、OAuth 回调以及桌面/浏览器
 * 预认证客户端诊断事件，统一供概览、告警、SLO、指标快照、事故取证、日志镜像与
 * 事件详情链路关联复用。
 */

export const SSO_AUTH_EVENT_CODES = [
  'sso_login_attempt',
  'sso_auth_attempt',
  'sso_infrastructure_request',
  'sso_client_failure',
] as const;

export type SsoAuthEventCode = (typeof SSO_AUTH_EVENT_CODES)[number];

const SSO_AUTH_EVENT_CODE_SET = new Set<string>(SSO_AUTH_EVENT_CODES);

/** SQL fragment: matches any SSO auth/account event code (no table alias). */
export const SSO_AUTH_EVENT_CODE_SQL =
  "event_code in ('sso_login_attempt', 'sso_auth_attempt', 'sso_infrastructure_request', 'sso_client_failure')";

/** SQL fragment with explicit alias (e.g. `e.`). */
export function ssoAuthEventCodeSql(alias = ''): string {
  return `${alias}${SSO_AUTH_EVENT_CODE_SQL}`;
}

/** SQL fragment: matches infrastructure/upstream/client-relay SSO failures (excludes user 4xx rejections). */
export function ssoAuthInfraFailureSql(alias = ''): string {
  return `${alias}${SSO_AUTH_EVENT_CODE_SQL} and ${alias}outcome = 'error'`;
}

export interface OpsEventSsoTraceSpan {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  serviceName: string;
  sourceSegment: string;
  status: string;
  outcome: string;
  durationMs: number;
  startTimeMs: number;
  endTimeMs: number;
  attributes: Record<string, string | number | boolean>;
}

export interface OpsEventSsoTrace {
  status: 'available' | 'not-found';
  traceId: string;
  spanId: string | null;
  spanCount: number;
  errorSpanCount: number;
  stages: string[];
  spans: OpsEventSsoTraceSpan[];
}

export function isSsoAuthEvent(input: { component?: unknown; eventCode?: unknown }): boolean {
  const code = String(input.eventCode ?? '').trim();
  const component = String(input.component ?? '').trim();
  return SSO_AUTH_EVENT_CODE_SET.has(code) || component === 'sso' || component === 'sso-client';
}

export function normalizeHexId(value: unknown, length: 16 | 32): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return normalized.length === length && /^[0-9a-f]+$/.test(normalized) && !/^0+$/.test(normalized)
    ? normalized
    : null;
}

const SAFE_SPAN_ATTR_KEYS = new Set([
  'http.request.method',
  'http.route',
  'http.response.status_code',
  'sso.action',
  'sso.channel',
  'sso.stage',
  'sso.error_category',
  'sso.cause_code',
  'sso.upstream',
  'sso.upstream_op',
  'sso.client_type',
  'sso.client_region',
  'sso.platform',
  'sso.transport_mode',
]);

function safeSpanAttributes(raw: unknown): Record<string, string | number | boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string | number | boolean> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!SAFE_SPAN_ATTR_KEYS.has(key)) continue;
    if (typeof val === 'string') out[key] = val.slice(0, 120);
    else if (typeof val === 'number' && Number.isFinite(val)) out[key] = val;
    else if (typeof val === 'boolean') out[key] = val;
  }
  return out;
}

type QueryPool = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

/**
 * Loads correlated distributed trace spans for an SSO event from `studio_trace_spans`
 * using its W3C `trace_id`. Fails open (returns null) if the trace table is unavailable.
 */
export async function loadOpsEventSsoTrace(
  pool: QueryPool,
  input: { traceId: string | null; spanId?: string | null },
): Promise<OpsEventSsoTrace | null> {
  const traceId = normalizeHexId(input.traceId, 32);
  if (!traceId) return null;
  const spanId = normalizeHexId(input.spanId ?? null, 16);
  try {
    const result = await pool.query(
      `select span_id, parent_span_id, name, service_name, source_segment,
              status, outcome, start_time_ms, end_time_ms, attributes
         from public.studio_trace_spans
        where trace_id = $1
        order by start_time_ms asc, span_id asc
        limit 24`,
      [traceId],
    );
    const spans: OpsEventSsoTraceSpan[] = result.rows.map((row) => {
      const startTimeMs = Number(row.start_time_ms) || 0;
      const endTimeMs = Math.max(startTimeMs, Number(row.end_time_ms) || startTimeMs);
      return {
        spanId: String(row.span_id ?? ''),
        parentSpanId: row.parent_span_id ? String(row.parent_span_id) : null,
        name: String(row.name ?? '').slice(0, 120),
        serviceName: String(row.service_name ?? '').slice(0, 80),
        sourceSegment: String(row.source_segment ?? '').slice(0, 32),
        status: String(row.status ?? 'ok').slice(0, 16),
        outcome: String(row.outcome ?? 'ok').slice(0, 24),
        durationMs: Math.max(0, endTimeMs - startTimeMs),
        startTimeMs,
        endTimeMs,
        attributes: safeSpanAttributes(row.attributes),
      };
    });
    const stages = [
      ...new Set(
        spans
          .map((s) => (typeof s.attributes['sso.stage'] === 'string' ? s.attributes['sso.stage'] : ''))
          .filter(Boolean),
      ),
    ];
    return {
      status: spans.length > 0 ? 'available' : 'not-found',
      traceId,
      spanId,
      spanCount: spans.length,
      errorSpanCount: spans.filter((s) => s.status === 'error' || s.outcome === 'error').length,
      stages,
      spans,
    };
  } catch (error) {
    if ((error as { code?: string }).code === '42P01') return null;
    return null;
  }
}
