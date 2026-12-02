import { issueRunLocator, runDisplayRef } from '../observability/run-locator.js';
import type { StudioDeploymentEnvironment } from '../../shared/studio-observability.js';
import { alertEvidenceEventSource, alertEvidenceLabel } from './studio-alert-evidence.js';
import { alertEvidenceTimestamp, type AlertEvidenceSnapshot } from './studio-alert-evidence-store.js';

type Pool = { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> };
const GROUP_LIMIT = 20;
const RUN_LIMIT = 20;
const ENVIRONMENTS = new Set(['production', 'staging', 'development', 'test']);

export class InvalidToolFailureGroup extends Error {}

function groupId(tool: string, reason: string | null): string {
  return Buffer.from(JSON.stringify([tool, reason])).toString('base64url');
}

function scope(snapshot: AlertEvidenceSnapshot) {
  const { windowStart, windowEnd } = snapshot.evidence;
  const tools = new Set(snapshot.evidence.samples.map(sample => alertEvidenceLabel(sample.toolName)).filter(Boolean));
  // Older snapshots contain bounded samples from the single triggering tool.
  // Only reconstruct its breakdown if the snapshot still identifies that tool.
  const tool = tools.size === 1 ? [...tools][0] : null;
  return { windowStart, windowEnd, tool };
}

function sourceSql() {
  return `with raw as (${alertEvidenceEventSource('tool-failure-repeat', 'platform', true)}),
    failures as (
      select account_id, environment, run_id, failure_unit, failure_category, occurred_at
      from raw where tool_name = $4
    )`;
}

export async function readToolFailureEvidence(pool: Pool, snapshot: AlertEvidenceSnapshot, group: string | undefined, canReadRuns: boolean) {
  const { windowStart, windowEnd, tool } = scope(snapshot);
  const base = { windowStart, windowEnd, objectId: 'service/rdkstudio-web', canReadRuns };
  if (!tool) return { ...base, groups: [], totalGroups: 0, selected: null, toolIdentified: false };
  const params = [windowEnd, windowStart, 'platform', tool];
  const result = await pool.query(sourceSql() + `
    select failure_category, count(distinct (account_id, environment, run_id, failure_unit)) as failures,
      count(distinct (account_id, environment, run_id)) filter (
        where account_id is not null and run_id is not null and environment in ('production','staging','development','test')
      ) as runs, count(*) over() as total_groups
    from failures group by failure_category
    order by count(distinct (account_id, environment, run_id, failure_unit)) desc, failure_category nulls last
    limit ${GROUP_LIMIT}`, params);
  const groups = result.rows.map(row => ({
    // Safe values only in the UI and URL. The database value stays server-side.
    reason: alertEvidenceLabel(row.failure_category, 80),
    rawReason: row.failure_category == null ? null : String(row.failure_category),
    failures: Number(row.failures), runs: Number(row.runs),
  }));
  const projected = groups.map(({ rawReason, ...row }) => ({
    ...row, tool, id: groupId(tool, rawReason === row.reason ? row.reason : null),
  }));
  // Unsafe categories may still contribute to counts, but no raw value can
  // become a URL filter or an ambiguous drilldown.
  const publicGroups = projected.map((row, i) => ({
    ...row, id: groups[i].rawReason === row.reason ? row.id : null,
  }));
  const selectedIndex = group === undefined ? -1 : publicGroups.findIndex(row => row.id === group);
  if (group !== undefined && selectedIndex < 0) throw new InvalidToolFailureGroup();
  const rows = selectedIndex < 0 || !canReadRuns ? [] : (await pool.query(sourceSql() + `
    , affected as (
      select account_id, environment, run_id,
        count(distinct failure_unit) as failures, max(occurred_at) as failure_at
        from failures
       where failure_category is not distinct from $5::text and account_id is not null and run_id is not null
         and environment in ('production','staging','development','test')
       group by account_id, environment, run_id
    )
    select a.*, r.started_at
      from affected a
      join lateral (
        select r.started_at, nullif(trim(to_jsonb(r)->>'session_id'), '') session_id
          from public.agent_run_records r
         where r.run_id = a.run_id and trim(r.sso_user_id) = a.account_id
           and coalesce(nullif(to_jsonb(r)->>'environment', ''), 'production') = a.environment
           and r.started_at >= now() - interval '35 days' and r.started_at <= a.failure_at
         order by r.created_at desc limit 1
      ) r on true
     where not exists (
       select 1 from public.studio_telemetry_tombstones d
        where d.account_scope_id = a.account_id and d.environment = a.environment
          and (d.user_id is null or d.user_id = a.account_id)
          and (d.run_id is null or d.run_id = a.run_id)
          and (d.session_id is null or d.session_id = r.session_id)
          and d.trace_id is null and d.grant_id is null
     )
     order by a.failures desc, a.failure_at desc, a.run_id
     limit ${RUN_LIMIT}`, [...params, groups[selectedIndex].rawReason])).rows;
  const runs = rows.flatMap(row => {
    const accountScopeId = String(row.account_id ?? ''), runId = String(row.run_id ?? '');
    const environment = String(row.environment) as StudioDeploymentEnvironment;
    const startedAt = alertEvidenceTimestamp(row.started_at), failureAt = alertEvidenceTimestamp(row.failure_at);
    if (!accountScopeId || !runId || !ENVIRONMENTS.has(environment) || !startedAt || !failureAt ||
        runId.length > 200 || accountScopeId.length > 256 || /[\u0000-\u001f\u007f]/.test(runId + accountScopeId)) return [];
    const locator = issueRunLocator({ accountScopeId, environment, runId });
    return locator ? [{ runRef: runDisplayRef(accountScopeId, environment, runId), environment, startedAt, failureAt, failures: Number(row.failures), locator }] : [];
  });
  return { ...base, toolIdentified: true, groups: publicGroups,
    totalGroups: Number(result.rows[0]?.total_groups ?? 0),
    selected: selectedIndex < 0 ? null : { ...publicGroups[selectedIndex], items: runs } };
}
