import { createHash, randomUUID } from 'node:crypto';
/**
 * OTLP logs 落库与查询（低敏感白名单，与 traces 同一策略家族）。
 *
 * 表结构与 tools/observability-signals-schema.sql 同源；store 首次写入时执行
 * 相同的幂等 DDL，独立部署可以不手工跑 SQL。保留策略按
 * RDK_OBSERVABILITY_SIGNAL_RETENTION_DAYS（默认 14 天）周期清理。
 */

/**
 * 公网访问日志（service=rdstudio-access）中 5xx 记录的 body 形态，由 tools/d-obs-log-bridge.mjs
 * 的 parseStudioAccessLine 生成（不含请求路径）。日志查询的「HTTP 5xx」筛选与告警规则
 * access-5xx-rate 共用同一模式，保证下钻看到的与规则计数的是同一批记录；三个捕获组依次为
 * 方法、类别、状态码。
 */
export const ACCESS_LOG_5XX_BODY_PATTERN =
  '^studio[.]access method=([A-Z]+) category=([a-z]+) status=(5[0-9]{2}) bytes=';

export type NormalizedLogRecord = {
  service: string;
  environment: string;
  severityText: string;
  severityNumber: number;
  body: string;
  attributes: Record<string, string | number | boolean>;
  traceId: string | null;
  spanId: string | null;
  timestampMs: number;
};

export type LogQueryOptions = {
  owner?: string;
  service?: string;
  severityMin?: number;
  fromMs?: number;
  toMs?: number;
  endExclusive?: boolean;
  http5xx?: boolean;
  limit?: number;
};

type Pool = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
};

let poolReady: Promise<Pool> | null = null;
async function pool(): Promise<Pool> {
  const connectionString = String(process.env.RDK_CHAT_CREDITS_DB_URL ?? '').trim();
  if (!connectionString) throw new Error('central database is not configured');
  if (!poolReady) {
    poolReady = (async () => {
      const pgMod = (await import('pg' as string)) as {
        default: { Pool: new (cfg: { connectionString: string; max?: number }) => Pool };
      };
      return new pgMod.default.Pool({ connectionString, max: 2 });
    })().catch((error) => {
      poolReady = null;
      throw error;
    });
  }
  return poolReady;
}

const ENSURE_SCHEMA_SQL = `
create table if not exists public.studio_observability_logs (
  id bigint generated always as identity primary key,
  owner text not null,
  service text not null default 'unknown',
  environment text not null default 'unknown',
  severity_text text not null default 'INFO',
  severity_number int not null default 9 check (severity_number between 1 and 24),
  body text null,
  attributes jsonb not null default '{}'::jsonb,
  trace_id text null,
  span_id text null,
  timestamp_ms bigint not null,
  received_at timestamptz not null default now()
);
create index if not exists studio_observability_logs_owner_time_idx
  on public.studio_observability_logs (owner, timestamp_ms desc);
create index if not exists studio_observability_logs_received_idx
  on public.studio_observability_logs (received_at);
create index if not exists studio_observability_logs_time_id_idx
  on public.studio_observability_logs (timestamp_ms desc, id desc);
`;

let schemaReady: Promise<void> | null = null;
async function ensureSchema(p: Pool): Promise<void> {
  if (!schemaReady) {
    schemaReady = p.query(ENSURE_SCHEMA_SQL).then(() => undefined).catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  await schemaReady;
}

export function signalRetentionDays(): number {
  // Number('') is zero. Missing configuration must use the documented default.
  const configured = Number(process.env.RDK_OBSERVABILITY_SIGNAL_RETENTION_DAYS?.trim() || '14');
  if (!Number.isFinite(configured)) return 14;
  return Math.max(1, Math.min(365, Math.floor(configured)));
}

const CLEANUP_INTERVAL_MS = 30 * 60_000;
let lastCleanupAt = 0;

async function cleanupExpired(p: Pool): Promise<void> {
  await p.query(
    `delete from public.studio_observability_logs
     where received_at < now() - ($1 || ' days')::interval`,
    [String(signalRetentionDays())],
  );
}

/** 摄取路径调用：每 30 分钟至多触发一次保留清理，失败静默（清理失败不阻断写入）。 */
export function maybeCleanupExpiredLogs(): void {
  if (Date.now() - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  lastCleanupAt = Date.now();
  void pool()
    .then((p) => cleanupExpired(p))
    .catch(() => undefined);
}

const INSERT_CHUNK = 100;

// Studio's journal bridge preserves the server envelope, not the OTLP span IDs.
// These fields are hints only. Authorization and service identity are checked at read time.
const RUN_HEADER = /^\[agent:trace:(run_start|run_done)\] \1 · runId=([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}) · sessionId=/;
const RECEIPT_HEADER = /^\[agent:trace:(run_recorded)\] desktop · runId=([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/;
const FAILURE_HEADER = /^\[agent:trace:(run_failed)\] desktop · runId=([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}) · outcome=(?:error|failed|timeout|completed_partial)$/;
export function studioLogAttributes(record: NormalizedLogRecord) {
  const fields = { ...record.attributes };
  delete fields['studio.run.id'];
  delete fields['studio.run.phase'];
  if (record.service !== 'rdstudio-web-opt' && record.service !== 'rdstudio-web-opt-standby') return fields;
  const body = record.body || '';
  const match = RUN_HEADER.exec(body) ?? RECEIPT_HEADER.exec(body) ?? FAILURE_HEADER.exec(body);
  if (match && !body.slice(match[0].length).includes('runId=')) {
    fields['studio.run.id'] = match[2];
    fields['studio.run.phase'] = match[1];
  }
  return fields;
}

export async function insertLogRecords(owner: string, records: NormalizedLogRecord[]): Promise<number> {
  if (!records.length) return 0;
  const p = await pool();
  await ensureSchema(p);
  maybeCleanupExpiredLogs();
  let inserted = 0;
  for (let offset = 0; offset < records.length; offset += INSERT_CHUNK) {
    const chunk = records.slice(offset, offset + INSERT_CHUNK);
    const values: string[] = [];
    const params: unknown[] = [];
    chunk.forEach((record, index) => {
      const base = index * 11;
      values.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`,
      );
      params.push(
        owner,
        record.service,
        record.environment,
        record.severityText,
        record.severityNumber,
        record.body,
        JSON.stringify(studioLogAttributes(record)),
        record.traceId,
        record.spanId,
        record.timestampMs,
        new Date().toISOString(),
      );
    });
    const result = await p.query(
      `insert into public.studio_observability_logs
         (owner, service, environment, severity_text, severity_number, body,
          attributes, trace_id, span_id, timestamp_ms, received_at)
       values ${values.join(',')}`,
      params,
    );
    inserted += result.rowCount ?? chunk.length;
  }
  return inserted;
}

function rowToLog(row: Record<string, unknown>): Record<string, unknown> {
  const timestamp = Number(row.timestamp_ms);
  const attributes = row.attributes && typeof row.attributes === 'object' ? { ...row.attributes } as Record<string, unknown> : {};
  delete attributes['studio.run.id'];
  return {
    id: String(row.id ?? ''),
    owner: String(row.owner ?? ''),
    service: String(row.service ?? 'unknown'),
    environment: String(row.environment ?? 'unknown'),
    severityText: String(row.severity_text ?? 'INFO'),
    severityNumber: Number(row.severity_number ?? 9),
    body: typeof row.body === 'string' ? row.body : '',
    attributes,
    traceId: typeof row.trace_id === 'string' ? row.trace_id : null,
    spanId: typeof row.span_id === 'string' ? row.span_id : null,
    timestampMs: Number.isFinite(timestamp) ? timestamp : 0,
    receivedAt: row.received_at instanceof Date ? row.received_at.toISOString() : String(row.received_at ?? ''),
  };
}

function logQueryConditions(options: LogQueryOptions) {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.owner) {
    params.push(options.owner);
    conditions.push(`owner = $${params.length}`);
  }
  if (options.service) {
    params.push(options.service);
    conditions.push(`service = $${params.length}`);
  }
  if (options.severityMin !== undefined) {
    params.push(Math.max(1, Math.min(24, Math.floor(options.severityMin))));
    conditions.push(`severity_number >= $${params.length}`);
  }
  if (options.fromMs !== undefined) {
    params.push(Math.trunc(options.fromMs));
    conditions.push(`timestamp_ms >= $${params.length}`);
  }
  if (options.toMs !== undefined) {
    params.push(Math.trunc(options.toMs));
    conditions.push(`timestamp_ms ${options.endExclusive ? '<' : '<='} $${params.length}`);
  }
  if (options.http5xx) {
    conditions.push("service = 'rdstudio-access'");
    conditions.push(`body ~ '${ACCESS_LOG_5XX_BODY_PATTERN}'`);
  }
  const where = conditions.length ? `where ${conditions.join(' and ')}` : '';
  return { where, params };
}

export async function queryLogs(options: LogQueryOptions = {}): Promise<Record<string, unknown>[]> {
  const p = await pool();
  await ensureSchema(p);
  const { where, params } = logQueryConditions(options);
  params.push(Math.max(1, Math.min(500, Math.floor(options.limit ?? 100))));
  const result = await p.query(
    `select id, owner, service, environment, severity_text, severity_number, body,
            attributes, trace_id, span_id, timestamp_ms, received_at
       from public.studio_observability_logs
       ${where}
       order by timestamp_ms desc, id desc
       limit $${params.length}`,
    params,
  );
  return result.rows.map(rowToLog);
}

/** Count all matching errors before the log list's row limit. Buckets are
 * anchored to the requested start so the clickable and queried bounds agree. */
export async function queryLogErrorBuckets(options: LogQueryOptions & { fromMs: number; toMs: number }) {
  const p = await pool();
  await ensureSchema(p);
  const { fromMs, toMs } = options;
  const bucketMs = Math.max(60_000, Math.ceil((toMs - fromMs) / (24 * 60_000)) * 60_000);
  const { where, params } = logQueryConditions({
    ...options, severityMin: Math.max(17, options.severityMin ?? 17), endExclusive: true,
  });
  params.push(fromMs, bucketMs);
  const { rows } = await p.query(
    `select ((timestamp_ms - $${params.length - 1}::bigint) / $${params.length}::bigint) as bucket,
            count(*) as count
       from public.studio_observability_logs ${where}
      group by 1`, params,
  );
  const counts = new Map(rows.map(row => [Number(row.bucket), Number(row.count)]));
  return Array.from({ length: Math.ceil((toMs - fromMs) / bucketMs) }, (_, index) => {
    const startMs = fromMs + index * bucketMs;
    return { startMs, endMs: Math.min(toMs, startMs + bucketMs), count: counts.get(index) ?? 0 };
  });
}

export async function logServicesForOwner(owner?: string): Promise<string[]> {
  const p = await pool();
  await ensureSchema(p);
  const params: unknown[] = [];
  let where = '';
  if (owner) {
    params.push(owner);
    where = 'where owner = $1';
  }
  const result = await p.query(
    `select distinct service from public.studio_observability_logs ${where} order by service limit 100`,
    params,
  );
  return result.rows.map((row) => String(row.service ?? '')).filter(Boolean);
}

export type LogFacet = {
  service: string;
  owner: string;
  ownerLabel: string;
  subjectType: string;
  rows: number;
  lastAtMs: number;
};

/**
 * 应用维度聚合：近 N 天内每个 (service, owner) 的日志量与最近时间，
 * 并 join 接入凭据注册表把 owner 哈希翻成可读的应用归属名。
 * 注册表为空/不存在时降级为不带归属名的聚合，保证 facets 始终可用。
 */
export async function logFacets(sinceMs: number): Promise<LogFacet[]> {
  const p = await pool();
  await ensureSchema(p);
  const base = String(Math.max(0, Math.trunc(sinceMs)));
  const joined = `select l.service, l.owner,
         coalesce(nullif(t.display_name, ''), '') as owner_label,
         coalesce(t.subject_type, '') as subject_type,
         count(*)::int as rows,
         max(l.timestamp_ms)::bigint as last_at
    from public.studio_observability_logs l
    left join public.studio_obs_ingest_tokens t
      on t.owner = l.owner and t.status = 'active'
   where l.timestamp_ms >= $1
   group by l.service, l.owner, owner_label, subject_type
   order by last_at desc
   limit 300`;
  const plain = `select service, owner, '' as owner_label, '' as subject_type,
         count(*)::int as rows, max(timestamp_ms)::bigint as last_at
    from public.studio_observability_logs
   where timestamp_ms >= $1
   group by service, owner
   order by last_at desc
   limit 300`;
  let result;
  try {
    result = await p.query(joined, [base]);
  } catch {
    result = await p.query(plain, [base]);
  }
  return result.rows.map((row) => ({
    service: String(row.service ?? 'unknown'),
    owner: String(row.owner ?? ''),
    ownerLabel: String(row.owner_label ?? ''),
    subjectType: String(row.subject_type ?? ''),
    rows: Number(row.rows ?? 0),
    lastAtMs: Number(row.last_at ?? 0),
  }));
}

// The run ledger and the journal are independent sources. Never promote a
// ledger entry or a trace span into an application log when the journal is late.
export function taskLogDelivery(
  archivedMs: number | null,
  finishedMs: number | null,
  cloud: boolean,
  phases: string[],
  spanCount: number,
  now = Date.now(),
) {
  const desktop = archivedMs !== null && Number.isSafeInteger(archivedMs) && archivedMs > 0;
  const hasReceipt = phases.includes('studio_receipt');
  const hasStart = phases.includes('run_start');
  const hasEnd = phases.includes('run_done');
  const complete = desktop ? hasReceipt : cloud && hasStart && hasEnd;
  const anchor = desktop ? archivedMs : finishedMs;
  // The wait duration is a UI retry budget, not a guarantee of delivery.
  const waitMs = !complete && (desktop || cloud) && anchor && anchor <= now + 5000
    ? Math.max(0, Math.min(120000, anchor + 120000 - now)) : 0;
  return {
    source: desktop ? 'desktop' : cloud ? 'web-cloud' : 'unknown',
    archivedAt: desktop ? new Date(archivedMs).toISOString() : null,
    delayMs: desktop && finishedMs ? Math.max(0, archivedMs - finishedMs) : null,
    hasReceipt, hasStart, hasEnd, spanCount, waitMs,
  };
}

// Both the individual view and its optional account history must enforce
// identical ownership, revocation, collision and receipt provenance rules.
const desktopWhere = `where r.sso_user_id = $1 and r.environment = $2
            and r.client_type = 'desktop'
            and r.run_id ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
            and r.started_at > now() - interval '35 days'
            and not exists (
              select 1 from public.agent_run_records other
               where other.environment = r.environment and other.run_id = r.run_id and other.id <> r.id
            )
            and not exists (
              select 1 from public.studio_telemetry_tombstones t
               where t.account_scope_id = $1 and t.environment = $2 and t.grant_id is null
                 and (t.user_id is null or t.user_id = $1)
                 and (t.run_id is null or t.run_id = r.run_id)
                 and (t.session_id is null or t.session_id = r.session_id)
                 and (t.trace_id is null or exists (
                   select 1 from public.studio_trace_spans removed
                    where removed.account_scope_id = $1 and removed.environment = $2
                      and removed.run_id = r.run_id and removed.trace_id = t.trace_id
                 ))
            )`;
const trustedReceipt = `and l.trace_id is null and l.span_id is null
            and l.service in ('rdstudio-web-opt', 'rdstudio-web-opt-standby')
            and l.attributes->>'service.name' = l.service
            and l.attributes->>'deployment.environment.name' = l.environment
            and coalesce(l.attributes->>'studio.run.id', d.run_id) = d.run_id
          where exists (
            select 1 from public.studio_obs_ingest_tokens t
             where t.owner = l.owner and t.subject_type = 'service' and t.subject_id = 'rdkstudio-web'
               and t.status = 'active' and t.created_at <= l.received_at
          )`;

const failureCategories = new Set(['network', 'timeout', 'empty_response', 'service_unavailable',
  'external_agent', 'context_length_exceeded', 'rate_limit', 'authentication', 'permission_denied']);

export function safeFailureCategory(value: unknown) {
  return typeof value === 'string' && failureCategories.has(value) ? value : 'unknown';
}

// A client summary is not an independent gateway observation. Keep this
// projection separate from the producer category even when both mention 401.
export function desktopFailureSignal(meta: Record<string, unknown>) {
  if (!['error', 'failed', 'timeout'].includes(String(meta.desktop_outcome)) ||
      safeFailureCategory(meta.error_category) !== 'unknown') return;
  switch (meta.failure_signal) {
    case 'conflicting_status':
    case 'key_rejected':
    case 'scene_mismatch':
    case 'key_reported':
    case 'upstream_timeout':
      return meta.failure_signal;
    default: return;
  }
}

// Explicit operator action only. Use server commit time for offline uploads.
// Only aggregates leave this query. Never mark the pre-receipt era as losses.
async function desktopHistory(p: Pool, account: string, environment: string, runId: string) {
  const { rows } = await p.query(
    `with eligible as materialized (
       select r.run_id, r.created_at, r.completed_at, r.started_at, r.outcome,
              floor(extract(epoch from r.created_at)*1000)::bigint as archived_ms
         from public.agent_run_records r
         ${desktopWhere} and r.created_at <= now()
     ), receipts as materialized (
       select distinct d.run_id
         from public.studio_observability_logs l join eligible d
           on l.environment = $2 and split_part(l.body, ' · runId=', 2) = d.run_id
          and ((l.timestamp_ms >= d.archived_ms - 120000 and l.timestamp_ms < d.archived_ms + 120000)
            or (l.timestamp_ms >= floor(extract(epoch from d.started_at)*1000)-120000
              and l.timestamp_ms < floor(extract(epoch from greatest(d.completed_at,d.started_at))*1000)+120000))
          and l.timestamp_ms >= floor(extract(epoch from now() - interval '35 days 2 minutes') * 1000)
          and l.body = '[agent:trace:run_recorded] desktop · runId=' || d.run_id
          ${trustedReceipt}
     ), observed as materialized (
       select d.*, j.run_id is not null as receipt,
              min(d.created_at) filter (where j.run_id is not null) over () as first_seen,
              exists (select 1 from public.studio_trace_spans s
                where s.account_scope_id = $1 and s.environment = $2 and s.run_id = d.run_id
                  and coalesce(s.governance_expires_at, to_timestamp(s.start_time_ms/1000.0) + interval '35 days') > now()
                  and not exists (select 1 from public.studio_telemetry_tombstones t
                    where t.account_scope_id = $1 and t.environment = $2 and t.grant_id is null
                      and (t.user_id is null or t.user_id = s.owner_user_id)
                      and (t.run_id is null or t.run_id = s.run_id)
                      and (t.trace_id is null or t.trace_id = s.trace_id)
                      and (t.session_id is null or t.session_id = s.session_id))) as traced
       from eligible d left join receipts j using (run_id)
     )
     select days, count(*)::int as total, count(*) filter (where traced)::int as traced,
            count(*) filter (where created_at >= completed_at + interval '2 minutes')::int as delayed,
            count(*) filter (where outcome in ('error','failed','timeout'))::int as failed,
            count(*) filter (where receipt)::int as receipts,
            count(*) filter (where created_at >= first_seen and not receipt and created_at <= now()-interval '2 minutes')::int as missing,
            count(*) filter (where created_at >= first_seen and not receipt and created_at > now()-interval '2 minutes')::int as pending,
            min(first_seen) as first_seen
       from observed cross join (values (1),(7),(14),(35)) windows(days)
      where created_at > now() - days * interval '24 hours'
        and exists (select 1 from eligible where run_id = $3)
      group by days order by days`,
    [account, environment, runId],
  );
  return rows.map(({ first_seen, ...counts }) => ({ ...counts, firstSeen: first_seen }));
}

// Called only after the audited run reader has authorized and found the run.
// A trace can span several runs. Journal records without span IDs need both
// a verified service and a unique, live server run. Never match by proximity.
// The historical path compares the entire envelope header, not a substring.
// The ledger and signed-in operator's scoped journal supply checkpoints, never synthetic spans.
// Only fixed producer signatures and bounded numeric offsets may leave the query.
export function taskFailurePath(meta: Record<string, unknown>) {
  const failed = ['error', 'failed', 'timeout', 'completed_partial'].includes(String(meta.desktop_outcome));
  const count = (n: unknown) => {
    const value = Number(n);
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  };
  const segments = {
    client: count(meta.client_errors),
    transport: count(meta.transport_errors),
    agent: count(meta.agent_errors),
    other: count(meta.other_errors),
  };
  if (!failed && !Object.values(segments).some(Boolean)) return undefined;
  const elapsed = count(meta.duration_ms);
  const offset = (n: unknown) => {
    const ms = count(n);
    return failed && ms && ms <= elapsed ? ms : null;
  };
  const firstEventMs = offset(meta.first_event_ms);
  const firstTextMs = offset(meta.first_text_ms);
  const symptom = failed && (meta.signature === 'operation_aborted' || meta.signature === 'empty_response')
    ? meta.signature : null;
  // A failed leaf is an investigation lead, not a determination of root cause.
  // Keep only canonical operation names and durations, never raw span attributes.
  const steps = Array.isArray(meta.error_steps) && segments.agent
    ? meta.error_steps.flatMap(item => {
      if (!item || !['model', 'tool'].includes(item.stage) ||
          !Number.isSafeInteger(item.durationMs) || item.durationMs < 0 ||
          item.durationMs > 86400000 || !count(item.count) || count(item.count) > segments.agent) return [];
      return [{ stage: item.stage as 'model' | 'tool', durationMs: item.durationMs as number, count: count(item.count) }];
    }).slice(0, 2) : [];
  return {
    ...(steps.length ? { errorSteps: steps } : {}),
    symptom,
    firstEventMs,
    firstTextMs: firstEventMs && firstTextMs && firstTextMs < firstEventMs ? null : firstTextMs,
    errorSegments: segments,
  };
}

// Independent evidence survives even when the original spans or journal have expired.
// Only return validated counters from the scoped run, never content or raw error text.
export function desktopFailureEvidence(meta: Record<string, unknown>) {
  if (!['error', 'failed', 'timeout', 'completed_partial'].includes(String(meta.desktop_outcome))) return;
  function positive(value: unknown) {
    if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return null;
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  // A clipped name list proves which tools were seen, never which one failed.
  // Keep the last call, arguments, tool names and event payloads out of the response.
  const recorded = positive(meta.recorded_tools);
  const device = positive(meta.device_commands);
  const failures = Array.isArray(meta.tool_failures) ? meta.tool_failures.filter((value): value is string =>
    typeof value === 'string' && ['repeat_guard', 'timeout', 'policy_denied', 'device_command_failed',
      'dependency_unavailable', 'execution_failed', 'not_found'].includes(value)) : [];
  // Compare only independent task results. Do not expose a neighbouring task's identity or content.
  const gap = meta.next_gap_ms === 0 || meta.next_gap_ms === '0' ? 0 : positive(meta.next_gap_ms);
  const outcome = meta.next_outcome;
  const next = gap !== null && gap <= 86_400_000 && typeof outcome === 'string' &&
    ['completed', 'completed_partial', 'error', 'failed', 'timeout', 'cancelled'].includes(outcome)
    ? { gapMs: gap, outcome, repeated: meta.next_repeated === true && ['error', 'failed', 'timeout'].includes(outcome) }
    : null;
  const reason = meta.partial_reason;
  const partial = meta.desktop_outcome === 'completed_partial' && typeof reason === 'string' &&
    ['tool_followup_cap_reached', 'max_tokens', 'max_turns_reached', 'acceptance_audit',
      'tool_loop_guard', 'actuation_guard', 'tool_intent_only'].includes(reason);
  return {
    ...(partial ? { partialReason: reason } : {}),
    ...(next ? { nextComparable: next } : {}),
    ...(recorded && device && device <= recorded && meta.device_tail === true ? { lastDeviceCall: true } : {}),
    ...(recorded && device && device <= recorded ? { deviceCommands: device, recordedTools: recorded } : {}),
    ...(failures.length ? { toolFailures: [...new Set(failures)].sort() } : {}),
    inputTokens: positive(meta.input_tokens),
    outputTokens: positive(meta.output_tokens),
    receipt: meta.receipt === true,
    failureReceipt: meta.failure_receipt === true,
    linkedLog: meta.linked_log === true,
  };
}

// Summaries describe observations, not a reconstructed span tree. Do not
// infer a success, a cancellation by the user or a root cause from missing data.
// Older Studio builds retain a bounded list of tool starts, sometimes only
// a suffix. No command names, arguments or inferred exit codes leave storage.
export function desktopRunReview(meta: Record<string, unknown>) {
  if (meta.desktop_outcome !== 'error' || (meta.span_count !== 0 && meta.span_count !== '0') ||
      (meta.signature !== 'operation_aborted' && meta.signature !== 'empty_response')) return;
  const count = (raw: unknown) => {
    if (typeof raw !== 'number' && !(typeof raw === 'string' && /^(0|[1-9][0-9]*)$/.test(raw))) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  };
  const calls = count(meta.total_calls), listed = count(meta.recorded_tools);
  const device = count(meta.device_commands), tail = count(meta.device_suffix);
  const retries = count(meta.retry_count);
  if (calls === null || listed === null || device === null || retries === null || tail === null ||
      listed > calls || device > listed || tail > device || listed > 50 || (tail > 0) !== (meta.device_tail === true)) return;
  const path = taskFailurePath(meta);
  if (!path || count(meta.tool_error_count) !== 0) return;
  const step = meta.signature === 'empty_response' ? 'completion' : retries ? 'retry' :
    listed < calls ? 'partial_tools' : tail ? 'device_return' :
    !calls && path.firstEventMs && !path.firstTextMs ? 'before_text' : null;
  if (!step) return;
  // The comparison is context only. It must never choose a cause, change
  // the current outcome or expose another task's identifiers or raw text.
  const previous = [];
  if (Array.isArray(meta.prior_runs) && meta.prior_runs.length <= 2) {
    for (const row of meta.prior_runs) {
      if (!row || row.peers !== 1 ||
          !['completed','completed_partial','cancelled','timeout','error','failed'].includes(row.outcome)) break;
      const gap = count(row.gapMs), tools = count(row.tools), attempts = count(row.retries);
      if (gap === null || gap > 86_400_000 || tools === null || attempts === null ||
          (previous.length && gap <= previous[0].gapMs)) break;
      previous.push({ gapMs: gap, outcome: String(row.outcome), tools, retries: attempts,
        sameSymptom: row.sameSymptom === true && row.outcome === 'error' });
    }
  }
  return { step, missingToolNames: calls - listed, consecutiveDeviceStarts: tail,
    ...(previous.length ? { previous } : {}) };
}

export function failureCheckpoint(meta: Record<string, unknown>) {
  if (!['error','failed','timeout','completed_partial'].includes(String(meta.desktop_outcome))) return;
  const path = taskFailurePath(meta);
  if (!path) return;
  const total = Number(meta.tool_error_count);
  const last = Number(meta.last_tool_error_ms);
  const tool = Number.isSafeInteger(total) && total > 0 && Number.isSafeInteger(last) &&
    meta.last_tool_error_ms != null && last >= 0 && last <= Number(meta.duration_ms)
    ? { count: total, offsetMs: last } : undefined;
  const stage = path.errorSteps?.length ? 'span_error' : tool ? 'tool_event' :
    path.firstTextMs ? 'text_seen' : path.firstEventMs ? 'response_seen' : 'termination_only';
  return { stage, ...(tool ? { tool } : {}), source: 'scoped_run' as const };
}

// Per-response comparison for a user-selected Studio diagnostic file.
// Only the already authorized, collision-checked desktop UUID is eligible.
// This is a local equality check, never proof of origin or authorization.
export function desktopFileCheck(runId: string, meta?: Record<string, unknown>): {
  salt: string; digest: string; sessionCreatedMs?: number; board?: string; version?: string; originDigest?: string;
} | undefined {
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(runId)) return;
  const salt = randomUUID();
  const hash = (value: string) => createHash('sha256').update(salt + ':' + value).digest('hex');
  const check = { salt, digest: hash(runId) };
  if (!meta || !['error', 'failed', 'timeout'].includes(String(meta.desktop_outcome))) return check;
  const plain = (v: unknown) => typeof v === 'string' && v.length <= 256 &&
    !/[\x00-\x1f\x7f]/.test(v) && !/^(?:unknown|none|null|n\/a|default|global|local|-)?$/i.test(v.trim()) ? v.trim() : '';
  const device = plain(meta.origin_device);
  const session = plain(meta.origin_session);
  // Studio's task search accepts a substring. Use only the generated creation
  // time, never the random suffix, account identifier or free-form device label.
  const stamp = Number(/^ui-(\d{13})-[a-zA-Z0-9_-]{3,64}$/.exec(session)?.[1]);
  const hasStamp = stamp >= Date.UTC(2020, 0, 1) && stamp <= Number(meta.origin_start_ms) + 120_000;
  const board = /\bRDK[ _-]?(X3|X5|S100P?|ULTRA)\b/i.exec(plain(meta.origin_model))?.[1]?.toUpperCase();
  const version = plain(meta.origin_version);
  return {
    ...check,
    ...(hasStamp ? { sessionCreatedMs: stamp } : {}),
    ...(board ? { board: 'RDK ' + board } : {}),
    ...(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version) ? { version } : {}),
    // A single local comparison of both fields, scoped to this response.
    ...(device && session ? { originDigest: hash(JSON.stringify([device, session])) } : {}),
  };
}

export function desktopSupplement(meta: Record<string, unknown>) {
  if ((meta.span_count !== '0' && meta.span_count !== 0) ||
      !['error', 'timeout', 'failed'].includes(String(meta.desktop_outcome))) return;
  const reasons = ['first_chunk_timeout','headers_timeout','stream_idle_timeout','connect_timeout',
    'dns_error','tls_error','connection_reset','connection_refused','gateway_auto_upstream_timeout','admission_timeout'];
  const reason = typeof meta.client_reason === 'string' && reasons.includes(meta.client_reason)
    ? meta.client_reason : undefined;
  return reason || meta.device_failure === true ? { reason, deviceFailure: meta.device_failure === true } : undefined;
}

export async function queryTaskLogs(
  scope: import('./run-locator.js').VerifiedRunLocator,
  fromMs: number,
  toMs: number,
  finishedMs: number | null = null,
  includeHistory = false,
) {
  if (!Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) ||
      fromMs <= 0 || toMs <= fromMs || toMs - fromMs > 14 * 86400000 ||
      !scope.accountScopeId || !scope.runId || !scope.environment || scope.expiresAt <= Date.now()) {
    throw new Error('invalid_task_log_scope');
  }
  const p = await pool();
  const { rows } = await p.query(
    `with live as materialized (
         select s.trace_id, s.span_id, s.source, s.session_id, s.source_segment,
                s.start_time_ms, s.end_time_ms, s.parent_span_id,
                case when s.source_segment = 'moss' then
                  case s.name when 'moss.llm.request' then 'model'
                              when 'moss.tool.invoke' then 'tool' end
                end as stage,
                (s.otel_status = 'error' or s.status = 'error' or s.outcome = 'error') as errored
           from public.studio_trace_spans s
          where s.account_scope_id = $1 and s.environment = $2 and s.run_id = $3
             and coalesce(s.governance_expires_at,
                 to_timestamp(s.start_time_ms / 1000.0) + interval '35 days') > now()
             and not exists (
               select 1 from public.studio_telemetry_tombstones t
                where t.account_scope_id = $1 and t.environment = $2 and t.grant_id is null
                  and (t.user_id is null or t.user_id = s.owner_user_id)
                  and (t.run_id is null or t.run_id = s.run_id)
                  and (t.trace_id is null or t.trace_id = s.trace_id)
                  and (t.session_id is null or t.session_id = s.session_id)
             )
       ), trusted_run as (
         select a.run_id
           from public.agent_run_observability a
          where a.account_scope_id = $1 and a.environment = $2 and a.run_id = $3
            and a.run_id ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
            and exists (select 1 from live where source = 'server' and session_id = a.session_id)
            and not exists (
              select 1 from public.agent_run_observability other
               where other.environment = a.environment and other.run_id = a.run_id
                 and other.observability_id <> a.observability_id
            )
       ), desktop as (
         select r.run_id, r.session_id, r.completed_at, r.outcome, r.error_category,
                r.elapsed_ms, r.first_event_ms, r.first_text_ms, r.tool_call_count, r.retry_count,
                to_jsonb(r)#>>'{inference_diagnostics,reason}' as client_reason,
                case when jsonb_typeof(to_jsonb(r)->'failed_tool_summary')='array'
                  then exists (select 1 from jsonb_array_elements(to_jsonb(r)->'failed_tool_summary') ft
                    where ft->>'toolName'='device_exec' and ft->>'category' ~ '^[a-zA-Z0-9_.:-]{1,128}$')
                  else false end as device_failure,
                r.prompt_tokens, r.completion_tokens, r.started_at, r.device_id, r.app_version, r.model, to_jsonb(r)->>'device_model' as device_model,
                case when r.outcome = 'completed_partial' then (
                  select case when count(*) = 1 then min(substr(marker, 16)) end
                    from unnest(string_to_array(r.error_detail, ';')) marker
                   where starts_with(marker, 'partial_reason=')
                     and length(r.error_detail) <= 2048
                ) end as partial_reason,
                case when jsonb_typeof(to_jsonb(r.tool_sequence)) = 'array'
                     then to_jsonb(r.tool_sequence) else '[]'::jsonb end as tools,
                case r.error_detail
                  when 'This operation was aborted' then 'operation_aborted'
                  when 'Agent completed without a visible assistant response' then 'empty_response'
                end as signature,
                -- Match only fixed desktop error envelopes. Project no error text,
                -- tokens or untrusted status codes. A contradictory status wins.
                case
                  when starts_with(r.error_detail, 'The API key was rejected (401).') then
                    case
                      when left(r.error_detail, 256) ~* 'gateway[^0-9]{1,14}400([^0-9]|$)' then 'conflicting_status'
                      when left(r.error_detail, 256) ~* 'gateway[^0-9]{1,14}401[^0-9].{0,50}invalid api-key([^a-z]|$)' then 'key_rejected'
                      else 'key_reported'
                    end
                  -- The producer appends private part names. Retain only the fixed gate code.
                  when starts_with(r.error_detail, 'Completion rejected: 3D assembly claim contradicts saved scene: ')
                    and length(r.error_detail) <= 2048
                    and btrim(substr(r.error_detail, length('Completion rejected: 3D assembly claim contradicts saved scene: ') + 1)) <> ''
                    and r.error_detail !~ '[[:cntrl:]]' then 'scene_mismatch'
                  when left(r.error_detail, 128) ~ '^[[]gateway_[a-z_]{0,26}upstream_timeout[^]]{0,24}504[^0-9]' then 'upstream_timeout'
                end as failure_signal,
                -- Only fixed diagnostic hints may leave the DB. Do not export
                -- error text or overwrite the producer's original category.
                case when r.outcome in ('error','failed','timeout','completed_partial') then
                  case
                    when left(r.error_detail, 2048) ~* '^[[]gateway[^]]{0,100}].{0,160}网关.{0,100}模型' then 'gateway'
                    when left(r.error_detail, 2048) ~* 'unknown.{0,120}api.{0,100}streaming' then 'stream'
                    when left(r.error_detail, 2048) ~* 'completion.{0,100}failed|failed.{0,100}completion' then 'completion'
                  end
                end as hint,
                floor(extract(epoch from r.created_at) * 1000)::bigint as archived_ms
           from public.agent_run_records r
          ${desktopWhere} and r.run_id = $3
       ), tool_errors as materialized (
         select e.metadata->>'failure_category' as reason,
                floor(extract(epoch from (e.occurred_at - d.started_at)) * 1000)::bigint as offset_ms
           from desktop d join public.studio_ops_events e
             on e.correlation->>'run_id' = d.run_id
            and e.tenant_id = 'platform' and e.component = 'agent-tool'
            and e.event_code = 'tool_call' and e.outcome = 'error'
            and coalesce(e.correlation->>'account_scope_id', e.correlation->>'user_id') = $1
            and coalesce(nullif(e.correlation->>'environment', ''), 'production') = $2
            and (nullif(e.correlation->>'session_id', '') is null or e.correlation->>'session_id' = d.session_id)
            and e.occurred_at between d.started_at and d.completed_at
          where d.outcome in ('error','failed','timeout','completed_partial')
       ), tool_facts as (
         -- The 100-row event list is paginated. Summarize only the exact, active,
         -- platform-owned task, independently of how many records the page shows.
         select distinct reason from tool_errors where reason in ('repeat_guard','timeout','policy_denied',
              'device_command_failed','dependency_unavailable','execution_failed','not_found')
       ), prior_runs as (
         -- Only non-overlapping, already finished desktop runs within the
         -- existing visibility boundary. Count ties before limiting the rows.
         select r.completed_at, jsonb_build_object(
                  'gapMs', floor(extract(epoch from (d.started_at - r.completed_at)) * 1000)::bigint,
                  'peers', count(*) over (partition by r.completed_at),
                  'outcome', r.outcome, 'tools', r.tool_call_count, 'retries', r.retry_count,
                  'sameSymptom', (d.signature = 'operation_aborted' and r.error_detail = 'This operation was aborted')
                     or (d.signature = 'empty_response' and r.error_detail = 'Agent completed without a visible assistant response')
                ) as fact
           from public.agent_run_records r join desktop d
             on d.outcome = 'error' and d.signature in ('operation_aborted','empty_response')
            and d.completed_at between d.started_at and now()
            and r.session_id = d.session_id and r.run_id <> d.run_id
            and r.device_id = d.device_id and r.model = d.model and r.app_version = d.app_version
            and lower(trim(d.session_id)) not in ('','unknown','none','null','-','n/a')
            and lower(trim(d.device_id)) not in ('','unknown','none','null','-','n/a')
            and lower(trim(d.model)) not in ('','unknown','none','null','-','n/a')
            and lower(trim(d.app_version)) not in ('','unknown','none','null','-','n/a')
            and r.started_at >= d.started_at - interval '24 hours'
            and r.completed_at between r.started_at and d.started_at
           ${desktopWhere} and not exists (select 1 from live)
          order by r.completed_at desc limit 2
       ), subsequent as (
         select r.started_at, r.id, r.outcome,
                floor(extract(epoch from (r.started_at - d.completed_at)) * 1000)::bigint as gap_ms,
                (nullif(trim(d.device_id), '') is not null and d.device_id = r.device_id
                  and lower(trim(d.device_id)) not in ('unknown','none','null','-','n/a')
                  and lower(trim(d.app_version)) not in ('','unknown','none','null','-','n/a') and d.app_version = r.app_version
                  and lower(trim(d.model)) not in ('','unknown','none','null','-','n/a') and d.model = r.model
                  and r.completed_at >= r.started_at and d.completed_at >= d.started_at) comparable,
                (d.signature = 'operation_aborted' and r.error_detail = 'This operation was aborted'
                  or d.signature = 'empty_response' and r.error_detail = 'Agent completed without a visible assistant response') repeated
           from public.agent_run_records r join desktop d on r.session_id = d.session_id
            and nullif(trim(d.session_id), '') is not null and r.run_id <> d.run_id
            and d.outcome in ('error','failed','timeout','completed_partial')
            and r.started_at >= d.completed_at and r.started_at <= d.completed_at + interval '24 hours'
            and r.completed_at <= now()
           ${desktopWhere}
       ), followup as (
         select started_at, outcome from subsequent order by started_at desc, id desc limit 1
       ), comparison as (
         -- Keep the first later match, even if it failed. Tied start times are ambiguous.
         select * from (
           select gap_ms, outcome, repeated, count(*) over (partition by started_at) peers
             from subsequent where comparable order by started_at limit 1
         ) first_match where peers = 1
       ), matches as (
         select l.id, l.timestamp_ms, l.service, l.severity_text, l.body, 'trace_span' as basis
           from public.studio_observability_logs l
          where l.environment = $2 and l.timestamp_ms >= $4 and l.timestamp_ms < $5
            and l.trace_id is not null and l.span_id is not null
            and exists (select 1 from live s where s.trace_id = l.trace_id and s.span_id = l.span_id)
         union all
         select l.id, l.timestamp_ms, l.service, l.severity_text, l.body, 'studio_run' as basis
           from trusted_run r
           join public.studio_observability_logs l on l.environment = $2
            and l.timestamp_ms >= $4 and l.timestamp_ms < $5
            and l.trace_id is null and l.span_id is null
            and l.service in ('rdstudio-web-opt', 'rdstudio-web-opt-standby')
            and l.attributes->>'service.name' = l.service
            and l.attributes->>'deployment.environment.name' = l.environment
            and case when l.attributes ? 'studio.run.id'
                     then l.attributes->>'studio.run.id' = r.run_id
                     else split_part(l.body, ' · ', 2) = 'runId=' || r.run_id end
            and (starts_with(l.body, '[agent:trace:run_start] run_start · runId=' || r.run_id || ' · sessionId=')
              or starts_with(l.body, '[agent:trace:run_done] run_done · runId=' || r.run_id || ' · sessionId='))
            and strpos(substr(l.body, strpos(l.body, 'runId=') + 6), 'runId=') = 0
          where exists (
            select 1 from public.studio_obs_ingest_tokens t
             where t.owner = l.owner and t.subject_type = 'service' and t.subject_id = 'rdkstudio-web'
               and t.status = 'active' and t.created_at <= l.received_at
          )
         union all
         -- Offline desktop uploads can arrive hours after execution. Only a
         -- trusted, exact receipt may use the separate server commit window.
         (select distinct on (l.body) l.id, l.timestamp_ms, l.service, l.severity_text,
                 case when starts_with(l.body, '[agent:trace:run_failed]') then
                   case d.outcome when 'completed_partial' then '桌面任务部分完成'
                                  when 'timeout' then '桌面任务超时' else '桌面任务失败' end || ' · run_failed'
                   else '桌面任务已写入服务端 · run_recorded' end,
                 case when starts_with(l.body, '[agent:trace:run_failed]') then 'studio_failure' else 'studio_receipt' end
           from desktop d join public.studio_observability_logs l on l.environment = $2
            and ((l.timestamp_ms >= $4 and l.timestamp_ms < $5)
              or (l.timestamp_ms >= d.archived_ms - 120000 and l.timestamp_ms < d.archived_ms + 120000))
            and (l.body = '[agent:trace:run_recorded] desktop · runId=' || d.run_id
              or (d.outcome in ('error', 'failed', 'timeout', 'completed_partial')
                and l.body = '[agent:trace:run_failed] desktop · runId=' || d.run_id || ' · outcome=' || d.outcome))
            ${trustedReceipt}
          order by l.body, l.timestamp_ms desc, l.id desc)
         union all
         -- The mirror serializes Date.toString(), dropping fractional seconds.
         -- Require the original platform event and its exact scoped payload.
         -- Mirror retries can write the same log many times. Keep one per
         -- source event, preserving distinct calls with identical timestamps.
         (select distinct on (e.id) l.id, l.timestamp_ms, l.service, l.severity_text,
                 '工具调用 · tool_call', 'platform_mirror'
           from desktop d join public.studio_observability_logs l on l.environment = $2
            and l.timestamp_ms >= $4 and l.timestamp_ms < $5
            and l.trace_id is null and l.span_id is null and l.service = 'rdstudio-web-opt'
            and l.attributes->>'event.tenant' = 'platform'
            and l.attributes->>'event.component' = 'agent-tool'
            and l.attributes->>'event.code' = 'tool_call'
            and l.attributes->>'moss.run.id' = d.run_id
           join public.studio_ops_events e
              on e.correlation->>'run_id' = d.run_id and e.tenant_id = 'platform'
               and coalesce(e.correlation->>'account_scope_id', e.correlation->>'user_id') = $1
               and coalesce(nullif(e.correlation->>'environment', ''), 'production') = $2
               and e.event_code = 'tool_call' and e.component = 'agent-tool'
               and l.body = left(trim(e.safe_summary), 1000)
               and l.timestamp_ms in (floor(extract(epoch from e.occurred_at)) * 1000,
                                      floor(extract(epoch from e.occurred_at) * 1000))
          order by e.id, l.timestamp_ms desc, l.id desc)
       ), failed_operations as (
         -- Exclude an enclosing operation that only propagated a child error.
         -- All operands come from the same scoped, unexpired, non-deleted run.
         select s.stage, s.end_time_ms, s.end_time_ms - s.start_time_ms as duration_ms,
                row_number() over (partition by s.stage order by s.end_time_ms, s.span_id) as position,
                count(*) over (partition by s.stage) as occurrences
           from live s
          where s.errored and s.stage is not null
            and s.end_time_ms between s.start_time_ms and s.start_time_ms + 86400000
            and not exists (select 1 from live child where child.errored
                             and child.trace_id = s.trace_id and child.parent_span_id = s.span_id)
       ), segment_errors as (
         select count(*) filter (where source_segment = 'client') as client_errors,
                count(*) filter (where source_segment = 'studio_transport') as transport_errors,
                count(*) filter (where source_segment = 'moss') as agent_errors,
                count(*) filter (where coalesce(source_segment, '') not in ('client','studio_transport','moss')) as other_errors
           from live where errored
       ), journal as (
         -- A busy run can push its receipts outside the newest 200 displayed rows.
         select bool_or(basis = 'studio_receipt') receipt,
                bool_or(basis = 'studio_failure') failure_receipt,
                bool_or(basis not in ('studio_receipt','studio_failure')) linked_log
           from matches
       ), page as (
         select * from matches order by timestamp_ms desc, id desc limit 201
       )
       select p.timestamp_ms, p.service, p.severity_text, p.body, p.basis,
              (select archived_ms from desktop) archived_ms,
              (select error_category from desktop) error_category,
              (select hint from desktop) hint,
              (select failure_signal from desktop) failure_signal,
              (select outcome from desktop) desktop_outcome,
              (select signature from desktop) signature,
              (select device_id from desktop) origin_device,
              (select session_id from desktop) origin_session,
              (select device_model from desktop) origin_model,
              (select app_version from desktop) origin_version,
              (select floor(extract(epoch from started_at) * 1000) from desktop) origin_start_ms,
              (select client_reason from desktop) client_reason,
              (select device_failure from desktop) device_failure,
              (select elapsed_ms from desktop) duration_ms,
              (select first_event_ms from desktop) first_event_ms,
              (select first_text_ms from desktop) first_text_ms,
              (select partial_reason from desktop) partial_reason,
              (select gap_ms from comparison) next_gap_ms,
              (select outcome from comparison) next_outcome,
              (select repeated from comparison) next_repeated,
              (select tools->>-1 = 'device_exec' from desktop) device_tail,
              (select count(*) from tool_errors) tool_error_count,
              (select max(offset_ms) from tool_errors) last_tool_error_ms,
              (select array_agg(reason) from tool_facts) tool_failures,
              (select jsonb_agg(fact order by completed_at desc) from prior_runs) prior_runs,
              (select tool_call_count from desktop) total_calls,
              (select retry_count from desktop) retry_count,
              (select jsonb_array_length(tools) from desktop) recorded_tools,
              (select jsonb_array_length(d.tools) - coalesce((
                 select max(ord) from jsonb_array_elements_text(d.tools) with ordinality as x(tool,ord)
                 where tool is distinct from 'device_exec'
               ),0) from desktop d where jsonb_array_length(d.tools) <= 50) device_suffix,
              (select count(*) from desktop d, jsonb_array_elements_text(d.tools) tool
                where tool = 'device_exec') device_commands,
              (select prompt_tokens from desktop) input_tokens,
              (select completion_tokens from desktop) output_tokens,
              se.*, journal.*,
              (select jsonb_agg(jsonb_build_object('stage', stage, 'count', occurrences,
                        'durationMs', duration_ms) order by end_time_ms, stage)
                 from failed_operations where position = 1) error_steps,
              (select started_at from followup) followup_at,
              (select outcome from followup) followup_outcome,
              exists(select 1 from trusted_run) as cloud,
              (select count(*) from live) as span_count
         from segment_errors se cross join journal left join page p on true
        order by p.timestamp_ms desc, p.id desc`,
    [scope.accountScopeId, scope.environment, scope.runId, fromMs, toMs],
  );
  const meta = rows[0];
  const matches = rows.filter(row => row.basis != null);
  const delivery = taskLogDelivery(
    meta?.archived_ms == null ? null : Number(meta.archived_ms), finishedMs, meta?.cloud === true,
    [...(meta?.receipt === true ? ['studio_receipt'] : []),
      ...matches.map(row => row.basis === 'studio_run'
      ? String(row.body).startsWith('[agent:trace:run_start]') ? 'run_start' : 'run_done'
      : String(row.basis))],
    Number(meta?.span_count ?? 0),
  );
  const failurePath = taskFailurePath(meta || {});
  const signal = delivery.source === 'desktop' && meta && desktopFailureSignal(meta);
  const supplement = delivery.source === 'desktop' && meta && desktopSupplement(meta);
  const review = delivery.source === 'desktop' && meta && desktopRunReview(meta);
  const checkpoint = delivery.source === 'desktop' && meta && failureCheckpoint(meta);
  const verified = delivery.source === 'desktop' && meta && desktopFailureEvidence(meta);
  return {
    delivery,
    ...(failurePath ? { failurePath } : {}),
    ...(signal ? { diagnosticSignal: signal } : {}),
    ...(review ? { review } : {}),
    ...(supplement ? { supplement } : {}),
    ...(checkpoint && delivery.spanCount === 0 ? { fileCheck: desktopFileCheck(scope.runId, meta) } : {}),
    ...(checkpoint ? { checkpoint } : {}),
    ...(verified ? { verified } : {}),
    ...(delivery.source === 'desktop' ? {
      category: safeFailureCategory(meta.error_category),
      ...(safeFailureCategory(meta.error_category) === 'unknown' && meta.hint ? { diagnosticHint: meta.hint } : {}),
      followup: meta.followup_at && typeof meta.followup_outcome === 'string' && ['completed','error','failed','timeout','completed_partial','cancelled'].includes(meta.followup_outcome)
        ? { startedAt: meta.followup_at, outcome: meta.followup_outcome } : null,
      ...(includeHistory ? { history: await desktopHistory(p, scope.accountScopeId, scope.environment, scope.runId) } : {}),
    } : {}),
    retentionDays: signalRetentionDays(),
    oldestReceivedAt: matches.length ? null : (await p.query(
      'select min(received_at) as oldest from public.studio_observability_logs',
    )).rows[0]?.oldest ?? null,
    truncated: matches.length > 200,
    rows: matches.slice(0, 200).map(row => ({
      timestampMs: Number(row.timestamp_ms),
      service: String(row.service ?? ''),
      severityText: String(row.severity_text ?? ''),
      correlationBasis: String(row.basis),
      body: row.basis === 'studio_run' ? studioLifecycleSummary(String(row.body)) : String(row.body ?? ''),
    })),
  };
}

// Never expose raw session identifiers, prompts or free-form journal fields.
function studioLifecycleSummary(body: string) {
  if (body.startsWith('[agent:trace:run_start]')) return '任务开始 · run_start';
  const outcome = / · outcome=(ok|success|error|failed|failure|cancelled|canceled|timeout|aborted)(?: · |$)/.exec(body)?.[1];
  if (!outcome) return '任务结束 · run_done';
  const label = ['ok', 'success'].includes(outcome) ? '成功' :
    ['cancelled', 'canceled', 'aborted'].includes(outcome) ? '已取消' : outcome === 'timeout' ? '超时' : '失败';
  return `任务结束（${label}） · run_done · outcome=${outcome}`;
}
