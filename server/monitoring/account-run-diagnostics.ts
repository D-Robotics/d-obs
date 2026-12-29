import { sanitizeOpsSummary } from './ops-event-store.js';
import { clientDiagnostic, safeDiagnosticLabel, type ClientDiagnostic } from './client-diagnostic.js';

const label = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
function safeLabel(text: unknown): text is string {
  return typeof text === 'string' && text.length <= 160 &&
    !/(?:^|[./:])(?:sk-|gh[pousr]_|xox[a-z]-|bearer|api[_-]?key|access[_-]?token)/i.test(text) &&
    sanitizeOpsSummary(text) === text;
}

export function publicFailedTools(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 64).flatMap(tool =>
    safeLabel(tool?.toolName) && label.test(tool.toolName) && safeLabel(tool.category) && label.test(tool.category)
      ? [{ toolName: tool.toolName, category: tool.category }] : []);
}

/** Only fixed fields survive the read boundary, including for pre-validation rows. */
export function publicInferenceDiagnostics(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const output: Record<string, number | string | ClientDiagnostic> = {};
  const client = clientDiagnostic(row.client);
  if (client) output.client = client;
  for (const key of ['provider', 'platform', 'previousPlatform', 'requestId', 'stage', 'reason']) {
    const text = row[key];
    if (safeLabel(text) && safeDiagnosticLabel(text) && label.test(text)) output[key] = text;
  }
  for (const key of ['requestedModel', 'actualModel', 'previousModel']) {
    const text = row[key];
    if (safeLabel(text) && /^[\p{L}\d][\p{L}\d_.:+-]*(?:\/[\p{L}\d_.:+-]+)*$/u.test(text) &&
      safeDiagnosticLabel(text) && !text.includes('..')) output[key] = text;
  }
  if (safeLabel(row.gatewayRunRef) && /^[a-f0-9]{16}$/.test(row.gatewayRunRef)) output.gatewayRunRef = row.gatewayRunRef;
  if (client?.route !== 'custom' && safeLabel(row.gatewayHost) && safeDiagnosticLabel(row.gatewayHost) &&
      /^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?$/i.test(row.gatewayHost)) {
    output.gatewayHost = row.gatewayHost;
  }
  for (const key of ['timeoutMs', 'elapsedMs', 'firstByteMs', 'attempts']) {
    const n = row[key];
    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= (key === 'attempts' ? 1 : 0) && n <= (key === 'attempts' ? 10_000 : 86_400_000)) output[key] = n;
  }
  return Object.keys(output).length ? output : null;
}

export const ACCOUNT_ENVIRONMENTS = ['production', 'development', 'staging', 'test'] as const;
export type AccountEnvironment = typeof ACCOUNT_ENVIRONMENTS[number];

export interface AccountRunFilter {
  deviceRef?: string;
  environment?: AccountEnvironment;
  runId?: string;
}

export const runEnvironmentSql = `case when lower(trim(r.client_type)) = 'local-dev' then 'development'
  else coalesce(nullif(lower(trim(to_jsonb(r)->>'environment')), ''), 'production') end`;
const visibleRun = `not exists (
    select 1 from public.studio_telemetry_tombstones t
    where t.account_scope_id = r.sso_user_id and t.environment = $4::text
      and (t.user_id is null or t.user_id = r.sso_user_id)
      and (t.run_id is null or t.run_id = r.run_id)
      and (t.session_id is null or t.session_id = r.session_id)
      and t.trace_id is null and t.grant_id is null
  )`;
const deviceFilter = `to_jsonb(r)#>>'{inference_diagnostics,client,deviceRef}' = $6::text`;
export const runWindowSql = `r.sso_user_id = any($1::text[])
  and ($6::text is null or ${deviceFilter})
  and r.started_at between $2::timestamptz and $3::timestamptz
  and ${runEnvironmentSql} = $4::text
  and ($5::text is null or r.run_id = $5::text)
  and ${visibleRun}`;
// Resolve optional legacy columns once, without converting the turn (including user content) to JSON.
export function turnQueries(columns: Set<string>) {
  const runId = columns.has('run_id') ? 'c.run_id' : 'null::text';
  const environment = columns.has('environment') ? 'c.environment' : 'null::text';
  const turnWindowSql = `c.sso_user_id = any($1::text[])
  and c.recorded_at between $2::timestamptz and $3::timestamptz
  and (case when lower(trim(c.client_type)) = 'local-dev' then 'development'
       else coalesce(nullif(lower(trim(${environment})), ''), 'production') end) = $4::text
  and ($5::text is null or ${runId} = $5::text)
  and ($6::text is null or exists(select 1 from public.agent_run_records r
    where r.sso_user_id=c.sso_user_id and r.run_id=${runId} and ${runEnvironmentSql}=$4::text
    and ${visibleRun} and ${deviceFilter}))`;

  // Count by turn, not joined rows. Missing run IDs cannot safely be matched by time or session.
  // Do not apply the selection window to the parent: a long run can begin before its first turn.
  const coverageSql = `select
    count(*) filter (where run_id is null)::int unlinked,
    count(*) filter (where run_id is not null and not has_run)::int missing_runs,
    count(*) filter (where run_id is not null and not has_trace)::int missing_traces,
    jsonb_agg(jsonb_build_object('account', sso_user_id, 'run', run_id, 'has_run', has_run, 'has_trace', has_trace))
      filter (where run_id = any($7::text[])) recent
  from (
    select c.sso_user_id, nullif(trim(${runId}), '') run_id,
      exists(select 1 from public.agent_run_records r where r.sso_user_id = c.sso_user_id
        and r.run_id = ${runId} and ${runEnvironmentSql} = $4::text and ${visibleRun}) has_run,
      exists(select 1 from public.studio_trace_spans s where s.account_scope_id = c.sso_user_id
        and s.run_id = ${runId} and s.environment = $4::text
        and coalesce(s.governance_expires_at, to_timestamp(s.start_time_ms / 1000.0) + interval '35 days') > now()
        and not exists (
          select 1 from public.studio_telemetry_tombstones t
          where t.account_scope_id = s.account_scope_id and t.environment = s.environment
            and (t.user_id is null or t.user_id = s.owner_user_id)
            and (t.run_id is null or t.run_id = s.run_id)
            and (t.session_id is null or t.session_id = s.session_id)
            and (t.trace_id is null or t.trace_id = s.trace_id)
            and t.grant_id is null
        )) has_trace
    from public.conversation_turns c where ${turnWindowSql}
    offset 0
  ) matches`;
  return { runId, turnWindowSql, coverageSql };
}
