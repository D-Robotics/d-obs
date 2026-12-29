import type { StudioDeploymentEnvironment } from '../../shared/studio-observability.js';
import { issueRunLocator, runDisplayRef } from '../observability/run-locator.js';
import { alertRuleObjectTarget, loadAlertConfig } from './alert-config.js';
import { alertEvidenceTimestamp, type AlertEvidenceSnapshot } from './studio-alert-evidence-store.js';

type Pool = { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> };
type TrendHours = 2 | 24 | 168;

const MINUTE_MS = 60_000;
const CLOCK_SKEW_MINUTES = 5;
const POINT_INTERVALS = 24;
const TOP_RUNS = 5;
const ENVIRONMENTS = new Set(['production', 'staging', 'development', 'test']);
export const TOKEN_BUDGET_RULE = 'llm-token-budget';

export class InvalidTokenBudgetPointError extends Error {}

function parseWorkerBudgetSummary(summary: unknown) {
  // This is the latest worker evaluation and preserves the evaluated rule
  // thresholds across a config change that has not yet reached the worker.
  const match = /^(\d+) 分钟内 ([\d,]+) 个 run 共消耗 ([\d,]+) tokens（预警 ≥([\d,]+(?:\.\d+)?)，严重 ≥([\d,]+(?:\.\d+)?)）$/.exec(String(summary ?? ''));
  if (!match) return null;
  const [windowMinutes, evaluatedRunCount, evaluatedTokens, warningThreshold, criticalThreshold] =
    match.slice(1).map(value => Number(value.replaceAll(',', '')));
  if (!Number.isSafeInteger(windowMinutes) || windowMinutes < 1 || windowMinutes > 1_440 ||
      ![evaluatedRunCount, evaluatedTokens].every(Number.isSafeInteger) ||
      !Number.isFinite(warningThreshold) || !Number.isFinite(criticalThreshold) ||
      warningThreshold < 0 || criticalThreshold < warningThreshold) return null;
  return { windowMinutes, evaluatedRunCount, evaluatedTokens, warningThreshold, criticalThreshold };
}

function reconstructedWindow(at: string, windowMinutes: number) {
  const time = Date.parse(at);
  return {
    at,
    windowStart: new Date(time - windowMinutes * MINUTE_MS).toISOString(),
    windowEnd: new Date(time + CLOCK_SKEW_MINUTES * MINUTE_MS).toISOString(),
  };
}

function trendQuery(includeRunReferences: boolean): string {
  // The candidate range is indexed by started_at. Limit the number of
  // evaluation times and scan the union of their windows just once.
  return `with times as (
      select distinct unnest($1::timestamptz[]) at
    ), candidate_runs as materialized (
      select r.run_id, r.started_at, r.created_at,
        coalesce(r.prompt_tokens, 0)::bigint + coalesce(r.completion_tokens, 0)::bigint tokens
        ${includeRunReferences ? `, nullif(trim(r.sso_user_id), '') account_scope_id,
          coalesce(nullif(to_jsonb(r)->>'environment', ''), 'production') environment,
          nullif(trim(to_jsonb(r)->>'session_id'), '') session_id` : ''}
      from public.agent_run_records r
      where r.started_at >= (select min(at) from times) - make_interval(mins => $2::int)
        and r.started_at <= (select max(at) from times) + interval '${CLOCK_SKEW_MINUTES} minutes'
        and r.created_at <= (select max(at) from times)
        and coalesce(lower(trim(r.client_type)), '') <> 'local-dev'
        and coalesce(nullif(lower(trim(r.environment)), ''), 'production') = 'production'
    ), latest as materialized (
      select distinct on (t.at, r.run_id) t.at, r.*
      from times t join candidate_runs r
        on r.started_at >= t.at - make_interval(mins => $2::int)
       and r.started_at <= t.at + interval '${CLOCK_SKEW_MINUTES} minutes'
       and r.created_at <= t.at
      order by t.at, r.run_id, r.created_at desc, r.started_at desc
    ), totals as (
      select at, sum(tokens)::bigint total_tokens, count(*)::int run_count
      from latest group by at
    )
    select t.at, totals.total_tokens, coalesce(totals.run_count, 0) run_count,
      ${includeRunReferences ? `case when t.at = $3::timestamptz then (
        select jsonb_agg(jsonb_build_object('run_id', s.run_id, 'started_at', date_trunc('milliseconds', s.started_at),
          'tokens', s.tokens, 'account_scope_id', s.account_scope_id, 'environment', s.environment)
          order by s.tokens desc, s.started_at desc, s.run_id)
        from (
          select * from latest l where l.at = $3::timestamptz and l.tokens > 0
            and l.started_at > now() - interval '35 days'
            and l.account_scope_id is not null
            and not exists (
              select 1 from public.studio_telemetry_tombstones d
               where d.account_scope_id = l.account_scope_id and d.environment = l.environment
                 and (d.user_id is null or d.user_id = l.account_scope_id)
                 and (d.run_id is null or d.run_id = l.run_id)
                 and (d.session_id is null or d.session_id = l.session_id)
                 and d.trace_id is null and d.grant_id is null
            )
          order by l.tokens desc, l.started_at desc, l.run_id
          limit ${TOP_RUNS}
        ) s
      ) end` : 'null'} top_runs
    from times t left join totals using (at)
    order by t.at`;
}

function contributor(row: Record<string, unknown>) {
  const runId = String(row.run_id ?? '');
  const accountScopeId = String(row.account_scope_id ?? '');
  const environment = String(row.environment ?? '') as StudioDeploymentEnvironment;
  const startedAt = alertEvidenceTimestamp(row.started_at);
  const tokens = Number(row.tokens);
  if (!runId || runId.length > 200 || !accountScopeId || accountScopeId.length > 256 ||
      /[\u0000-\u001f\u007f]/.test(runId + accountScopeId) || !ENVIRONMENTS.has(environment) ||
      !startedAt || !Number.isSafeInteger(tokens) || tokens <= 0) return [];
  const locator = issueRunLocator({ accountScopeId, environment, runId });
  if (!locator) return [];
  return [{ runRef: runDisplayRef(accountScopeId, environment, runId), locator, environment, startedAt, tokens }];
}

/** Reconstruct retained Run usage as known at each displayed time. A sample
 * with no retained Runs is an unknown point, not a measured zero. */
export async function readTokenBudgetEvidence(p: Pool, input: {
  hours: TrendHours;
  point?: string;
  snapshot?: AlertEvidenceSnapshot;
  includeRunReferences: boolean;
}) {
  const { rows: [check] } = await p.query(`select c.checked_at, c.enabled, c.summary, i.object_id
    from public.studio_alert_checks c
    left join public.studio_alert_incidents i on i.alert_key = c.alert_key and i.tenant_id = 'platform'
    where c.alert_key = $1 and c.tenant_id = 'platform'`, [TOKEN_BUDGET_RULE]);
  const snapshot = input.snapshot;
  const worker = check?.enabled === true ? parseWorkerBudgetSummary(check.summary) : null;
  const asOf = snapshot?.evidence.windowEnd ?? alertEvidenceTimestamp(check?.checked_at);
  if (!asOf || (!snapshot && !worker)) return null;
  const asOfTime = Date.parse(asOf);
  const firstTime = asOfTime - input.hours * 60 * MINUTE_MS;
  const selectedTime = input.point ? Date.parse(input.point) : asOfTime;
  // The next worker poll can advance the chart anchor while a user opens a
  // point already on screen. Allow the oldest previous sample briefly.
  const pointGrace = snapshot ? 0 : CLOCK_SKEW_MINUTES * MINUTE_MS;
  if (!Number.isFinite(selectedTime) || selectedTime < firstTime - pointGrace || selectedTime > asOfTime) {
    throw new InvalidTokenBudgetPointError();
  }
  const selectedAt = new Date(selectedTime).toISOString();
  const chartTimes = Array.from({ length: POINT_INTERVALS + 1 }, (_, index) =>
    new Date(firstTime + (asOfTime - firstTime) * index / POINT_INTERVALS).toISOString());
  if (!chartTimes.includes(selectedAt)) chartTimes.push(selectedAt);
  const historicalWindow = snapshot ? (asOfTime - Date.parse(snapshot.evidence.windowStart)) / MINUTE_MS : null;
  const historical = snapshot ? (await loadAlertConfig()).rules[TOKEN_BUDGET_RULE] : null;
  const windowMinutes = historicalWindow ?? worker!.windowMinutes;
  if (!Number.isInteger(windowMinutes) || windowMinutes < 1 || windowMinutes > 1_440) return null;
  const { rows } = await p.query(trendQuery(input.includeRunReferences), [
    chartTimes, windowMinutes, ...(input.includeRunReferences ? [selectedAt] : []),
  ]);
  const points = rows.flatMap(row => {
    const at = alertEvidenceTimestamp(row.at);
    if (!at) return [];
    return [{ ...reconstructedWindow(at, windowMinutes), totalTokens: row.total_tokens == null ? null : Number(row.total_tokens),
      runCount: Number(row.run_count) }];
  });
  const point = points.find(item => item.at === selectedAt);
  if (!point) throw new Error('token_budget_point_missing');
  const runs = rows.find(row => alertEvidenceTimestamp(row.at) === selectedAt)?.top_runs;
  const registeredObject = String(check?.object_id ?? '').trim();
  const objectId = /^[a-z][a-z0-9_-]*\/[a-zA-Z0-9._:@-]{1,160}$/.test(registeredObject)
    ? registeredObject : alertRuleObjectTarget(TOKEN_BUDGET_RULE);
  return {
    objectId, asOf, windowMinutes,
    warningThreshold: historical?.threshold ?? worker!.warningThreshold,
    criticalThreshold: historical?.criticalThreshold ?? worker!.criticalThreshold,
    thresholdSource: snapshot ? 'current-config' as const : 'latest-evaluation' as const,
    ...(!snapshot && worker ? { evaluatedTokens: worker.evaluatedTokens, evaluatedRunCount: worker.evaluatedRunCount } : {}),
    source: 'retained-run-records' as const,
    points,
    selected: { ...point, topRuns: Array.isArray(runs) ? runs.flatMap(contributor) : [] },
    contributorsAvailable: input.includeRunReferences,
  };
}
