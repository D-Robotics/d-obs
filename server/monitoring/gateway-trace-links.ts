import { issueRunLocator, runDisplayRef } from '../observability/run-locator.js';
import type { GatewayTrafficSample } from './gateway-audit-traffic.js';

interface GatewayTracePool {
  query(sql: string, values: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export async function resolveGatewayTraceLinks(
  pool: GatewayTracePool,
  samples: readonly GatewayTrafficSample[],
  parents: ReadonlyMap<string, string>,
): Promise<Record<string, { locator: string; runRef: string; environment: 'production'; startedAt: string; failureAt: string }>> {
  const candidates = samples.slice(0, 20).flatMap(sample => {
    const ref = sample.sampleRef;
    const parent = ref && parents.get(ref);
    if (!ref || !/^[a-f0-9]{64}$/.test(ref) || !parent) return [];
    const match = /^00-([a-f0-9]{32})-([a-f0-9]{16})-[a-f0-9]{2}$/.exec(parent);
    if (!match || /^0+$/.test(match[1]) || /^0+$/.test(match[2])) return [];
    return [[ref, match[1], match[2], sample.startedAtMs] as const];
  });
  if (!candidates.length) return {};
  const { rows } = await pool.query(
    `with wanted(ref, trace_id, span_id, request_ms) as (
       select * from unnest($1::text[], $2::text[], $3::text[], $4::bigint[])
     ), candidates as (
       select distinct w.ref, w.request_ms, s.account_scope_id, s.run_id,
              (select min(r.started_at) from public.agent_run_records r
               where r.run_id = s.run_id and r.sso_user_id = s.account_scope_id
                 and r.started_at > now() - interval '35 days'
                 and coalesce(nullif(to_jsonb(r)->>'environment',''),
                   case when to_jsonb(r)->>'client_type'='local-dev' then 'development' else 'production' end) = 'production') started_at
       from wanted w
       join public.studio_trace_spans s on s.trace_id=w.trace_id and s.span_id=w.span_id
       where s.environment='production' and s.source='server' and s.name='moss.llm.request'
         and s.run_id is not null and s.received_at >= to_timestamp(($5::bigint - 600000) / 1000.0)
         and s.start_time_ms <= w.request_ms and s.end_time_ms >= w.request_ms - 1000
         and coalesce(s.governance_expires_at,to_timestamp(s.start_time_ms / 1000.0) + interval '35 days') > now()
         and not exists (
           select 1 from public.studio_telemetry_tombstones t
           where t.account_scope_id=s.account_scope_id and t.environment=s.environment
             and (t.user_id is null or t.user_id = s.owner_user_id)
             and (t.run_id is null or t.run_id=s.run_id)
             and (t.trace_id is null or t.trace_id=s.trace_id)
             and (t.session_id is null or t.session_id=s.session_id) and t.grant_id is null
         )
     )
     select * from (select candidates.*, count(*) over(partition by ref) matches from candidates) resolved
     where matches=1 and started_at is not null and extract(epoch from started_at) * 1000 <= request_ms`,
    [candidates.map(x => x[0]), candidates.map(x => x[1]), candidates.map(x => x[2]),
      candidates.map(x => x[3]), Math.min(...candidates.map(x => x[3]))],
  );
  const links: Awaited<ReturnType<typeof resolveGatewayTraceLinks>> = {};
  for (const row of rows) {
    const { ref, account_scope_id: accountScopeId, run_id: runId } = row;
    if (typeof ref !== 'string' || !candidates.some(item => item[0] === ref) ||
        typeof accountScopeId !== 'string' || typeof runId !== 'string') continue;
    const locator = issueRunLocator({ accountScopeId, environment: 'production', runId });
    if (!locator) continue;
    links[ref] = {
      locator, runRef: runDisplayRef(accountScopeId, 'production', runId), environment: 'production',
      startedAt: new Date(String(row.started_at)).toISOString(),
      failureAt: new Date(Number(row.request_ms)).toISOString(),
    };
  }
  return links;
}
