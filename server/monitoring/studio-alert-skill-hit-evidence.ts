import { issueRunLocator, runDisplayRef } from '../observability/run-locator.js';
import type { StudioDeploymentEnvironment } from '../../shared/studio-observability.js';
import { loadAlertConfig } from './alert-config.js';
import { alertEvidenceTimestamp } from './studio-alert-evidence-store.js';

export const SKILL_HIT_RULE = 'north-star-skill-hit-rate';
const DAY = 86_400_000;
const WINDOW = 7 * DAY;
const RUN_LIMIT = 20;
const SCOPES = new Set(['production', 'staging', 'development', 'test']);
type Pool = { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> };

export class InvalidSkillHitPoint extends Error {}

export async function readCurrentSkillHitAnchor(pool: Pool, pinnedAt?: string): Promise<string | null> {
  const { rows: [check] } = await pool.query(`select checked_at from public.studio_alert_checks
    where alert_key=$1 and tenant_id='platform' and enabled and active`, [SKILL_HIT_RULE]);
  const checkedAt = alertEvidenceTimestamp(check?.checked_at);
  if (!checkedAt) return null;
  if (!pinnedAt) return checkedAt;
  const offset = Date.parse(checkedAt) - Date.parse(pinnedAt);
  if (!Number.isFinite(offset) || offset < 0 || offset > DAY) throw new InvalidSkillHitPoint();
  return pinnedAt;
}

// Same sample and hit predicate as the north-star evaluator. Bound historical
// reconstructions by reception time so late arrivals do not rewrite a point.
const HIT = "coalesce((e.properties->>'matched_count')::int, 0) > 0";

export async function readSkillHitEvidence(pool: Pool, at: string, point: string | undefined, canReadRuns: boolean) {
  const anchor = Date.parse(at);
  const times = Array.from({ length: 8 }, (_, index) => new Date(anchor - (7 - index) * DAY).toISOString());
  if (point && !times.includes(point)) throw new InvalidSkillHitPoint();
  const rule = (await loadAlertConfig()).rules[SKILL_HIT_RULE];
  const { rows } = await pool.query(`with times as (select unnest($1::timestamptz[]) at)
    select t.at, count(e.occurred_at)::int samples,
      count(*) filter (where e.occurred_at is not null and ${HIT})::int hits
    from times t left join public.product_events e
      on e.event_name = 'skill_matched' and e.occurred_at >= t.at - interval '168 hours'
      and e.occurred_at <= t.at and e.received_at <= t.at
    group by t.at order by t.at`, [times]);
  const points = rows.map(row => {
    const at = alertEvidenceTimestamp(row.at)!;
    const samples = Number(row.samples), hits = Number(row.hits);
    return { at, windowStart: new Date(Date.parse(at) - WINDOW).toISOString(),
      windowEnd: at, samples, hits, rate: samples ? hits / samples * 100 : null };
  });
  const selected = points.find(item => item.at === point);
  const base = { objectId: 'service/d-obs', points, warning: rule.threshold, critical: rule.criticalThreshold,
    minSamples: rule.minSamples, canReadRuns };
  if (!selected) return { ...base, selected: null };
  const { rows: [counts] } = await pool.query(`select count(*) filter (where
       nullif(e.authoritative_run_id, '') is not null and nullif(e.sso_user_id, '') is not null
       and e.environment in ('production','staging','development','test'))::int linked
    from public.product_events e where e.event_name = 'skill_matched' and not (${HIT})
      and e.occurred_at between $1 and $2 and e.received_at <= $2`, [selected.windowStart, selected.windowEnd]);
  const linked = Number(counts?.linked ?? 0);
  const matches = linked && canReadRuns ? (await pool.query(`with missed as (
      select e.sso_user_id account_id, e.environment, e.authoritative_run_id run_id,
        max(e.occurred_at) miss_at, count(*)::int misses
      from public.product_events e
      where e.event_name = 'skill_matched' and not (${HIT}) and e.occurred_at between $1 and $2
        and e.received_at <= $2 and nullif(e.authoritative_run_id, '') is not null
        and nullif(e.sso_user_id, '') is not null and e.environment in ('production','staging','development','test')
      group by 1,2,3
    )
    select m.*, r.started_at, count(*) over()::int total_runs
    from missed m join lateral (
      select r.started_at, to_jsonb(r)->>'session_id' session_id from public.agent_run_records r
      where r.run_id=m.run_id and r.sso_user_id=m.account_id and r.environment=m.environment
        and r.started_at > now()-interval '35 days' and r.started_at<=m.miss_at
      order by r.created_at desc limit 1
    ) r on true
    where not exists (
      select 1 from public.studio_telemetry_tombstones d
      where d.account_scope_id=m.account_id and d.environment=m.environment
        and (d.user_id is null or d.user_id=m.account_id)
        and (d.run_id is null or d.run_id=m.run_id)
        and (d.session_id is null or d.session_id=r.session_id)
        and d.trace_id is null and d.grant_id is null
    )
    order by m.miss_at desc, m.run_id, m.account_id limit ${RUN_LIMIT}`, [selected.windowStart, selected.windowEnd])).rows : [];
  const runs = matches.flatMap(row => {
    const accountScopeId = String(row.account_id), runId = String(row.run_id);
    const environment = String(row.environment) as StudioDeploymentEnvironment;
    const startedAt = alertEvidenceTimestamp(row.started_at), failureAt = alertEvidenceTimestamp(row.miss_at);
    if (!startedAt || !failureAt || !SCOPES.has(environment) || accountScopeId.length > 256 ||
        runId.length > 200 || /[\u0000-\u001f\u007f]/.test(accountScopeId + runId)) return [];
    const locator = issueRunLocator({ accountScopeId, environment, runId });
    return locator ? [{ runRef: runDisplayRef(accountScopeId, environment, runId), environment,
      startedAt, failureAt, misses: Number(row.misses), locator }] : [];
  });
  return { ...base, selected: { ...selected, linked, totalRuns: Number(matches[0]?.total_runs ?? 0), runs } };
}
