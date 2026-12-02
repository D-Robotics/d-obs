/** Operational aggregates for feedback and comparable AI evaluation definitions. */
import { sanitizeOpsSummary } from '../monitoring/ops-event-store.js';

export type QualityTrendPoint = {
  day: string;
  feedbackCount: number;
  positiveCount: number;
  positiveRate: number | null;
  scoreCount: number;
  avgScore: number | null;
};
export type QualityVariant = {
  id: string;
  modelVersion: string | null;
  promptVersion: string | null;
  variant: string | null;
  samples: number;
  rated: number;
  passed: number;
  mean: number | null;
  caseReferences: number;
};
export type QualityDefinition = {
  id: string;
  kind: 'score' | 'evaluation';
  environment: string;
  name: string;
  evaluator: string;
  dataset: string | null;
  threshold: number | null;
  source: string;
  dataType: string;
  experiment: string | null;
  samples: number;
  versionedSamples: number;
  variantCount: number;
  variants: QualityVariant[];
};
export type QualityTrend = {
  configured: boolean;
  windowDays: number;
  series: QualityTrendPoint[];
  totals: Omit<QualityTrendPoint, 'day'> & { evaluationCount: number };
  definitionCount: number;
  definitions: QualityDefinition[];
};

type PgResult = { rows: Array<Record<string, unknown>> };
type PgPool = { query: (text: string, params?: unknown[]) => Promise<PgResult> };
let poolReady: Promise<PgPool> | undefined;
const MAX_DEFINITIONS = 24;
const MAX_VARIANTS = 12;

async function pool(connectionString: string): Promise<PgPool> {
  poolReady ??= import('pg' as string).then((module) => {
    const Pool = (module.default as { Pool: new (config: object) => PgPool }).Pool;
    return new Pool({ connectionString, max: 2, statement_timeout: 5_000, connectionTimeoutMillis: 3_000 });
  }).catch((error) => { poolReady = undefined; throw error; });
  return poolReady;
}

function count(value: unknown): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function numberOrNull(value: unknown): number | null {
  const parsed = value == null ? NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function label(value: unknown, max = 120): string | null {
  return sanitizeOpsSummary(value, max) || null;
}

export function emptyQualityTrend(windowDays: number): QualityTrend {
  return {
    configured: false, windowDays, series: [], definitions: [], definitionCount: 0,
    totals: { feedbackCount: 0, positiveCount: 0, positiveRate: null, scoreCount: 0, avgScore: null, evaluationCount: 0 },
  };
}

const SCORE_TABLE = 'studio_public_observability_scores';
const EVALUATION_TABLE = 'studio_public_observability_evaluations';
const FEEDBACK_TABLE = 'studio_public_observability_feedback';

const windowStart = `(date_trunc('day', now() at time zone 'UTC') - make_interval(days => $1::int - 1)) at time zone 'UTC'`;

const definitionKey = "jsonb_build_array(kind, environment, name, evaluator, dataset, threshold, source, data_type, experiment)";
const variantKey = 'jsonb_build_array(model_version, prompt_version, variant)';
const stableKeySql = (json: string) => `encode(sha256(convert_to((${json})::text, 'UTF8')), 'hex')`;

function qualityRecordSource(tableColumns: Record<string, string[]>): string | null {
  const sourceQueries = [SCORE_TABLE, EVALUATION_TABLE].flatMap((table) => {
    const columns = tableColumns[table];
    if (!columns?.length) return [];
    const scores = table === SCORE_TABLE;
    const field = (name: string, fallback: string) => columns.includes(name) ? name : fallback;
    const meta = (name: string) => columns.includes('metadata') ? `nullif(metadata ->> '${name}', '')` : 'null::text';
    const caseRef = columns.includes('metadata')
      ? "case when jsonb_typeof(metadata -> 'groundTruthRef') = 'string' then nullif(trim(metadata ->> 'groundTruthRef'), '') end"
      : 'null::text';
    return [`select '${scores ? 'score' : 'evaluation'}'::text as kind, account_scope_id, environment,
                    run_id, ${scores ? 'score_id' : 'evaluation_id'} as record_id, name, value, created_at,
                    ${scores ? 'source' : "'evaluation'::text"} as source, ${scores ? 'data_type' : "'number'::text"} as data_type,
                    ${field('evaluator', "'manual'::text")} as evaluator, ${field('dataset', 'null::text')} as dataset,
                    ${field('threshold', 'null::double precision')} as threshold, ${field('status', "'unrated'::text")} as status,
                    ${field('model_version', 'null::text')} as model_version, ${field('prompt_version', 'null::text')} as prompt_version,
                    ${meta('experiment')} as experiment, ${meta('variant')} as variant, ${caseRef} as case_ref
               from public.${table} where created_at >= (${windowStart}) and created_at <= now()`];
  });
  return sourceQueries.length ? sourceQueries.join(' union all ') : null;
}

export function qualityDefinitionsQuery(tableColumns: Record<string, string[]>): string | null {
  const source = qualityRecordSource(tableColumns);
  if (!source) return null;
  // Separate environments and definitions before aggregation. Each cohort
  // includes the latest result per account/run, even if scores were retried.
  return `
    with records as (${source}),
    keyed as (select *, ${definitionKey} as definition_key from records),
    latest as (
      select distinct on (definition_key, account_scope_id, run_id, model_version, prompt_version, variant)
             definition_key, model_version, prompt_version, variant, value, status, case_ref is not null as has_case
        from keyed
       order by definition_key, account_scope_id, run_id, model_version, prompt_version, variant, created_at desc, record_id desc
    ), cohorts as (
      select definition_key, model_version, prompt_version, variant, ${stableKeySql(variantKey)} as id,
             count(*) as samples, count(*) filter (where status in ('failed','passed')) as rated,
             count(*) filter (where status = 'passed') as passed, avg(value::numeric) as mean,
             count(*) filter (where has_case) as case_references
        from latest
       group by definition_key, model_version, prompt_version, variant
    ), ranked as (
      select *, row_number() over (partition by definition_key
                        order by samples desc, model_version, prompt_version, variant) as variant_rank
        from cohorts
    ), definitions as (
      select definition_key, sum(samples) as samples, count(*) as variant_count,
             coalesce(sum(samples) filter (where model_version is not null or prompt_version is not null or variant is not null),0) as versioned_samples,
             jsonb_agg(to_jsonb(ranked) - 'definition_key' - 'variant_rank' order by variant_rank)
               filter (where variant_rank <= ${MAX_VARIANTS}) as variants
        from ranked group by definition_key
    )
    select *, ${stableKeySql('definition_key')} as id, count(*) over () as definition_count from definitions order by samples desc, definition_key limit ${MAX_DEFINITIONS}`;
}

function projectDefinition(row: Record<string, unknown>): QualityDefinition {
  const [kind, environment, name, evaluator, dataset, threshold, source, dataType, experiment] =
    Array.isArray(row.definition_key) ? row.definition_key : [];
  return {
    id: String(row.id ?? ''), kind: kind === 'evaluation' ? 'evaluation' : 'score', environment: label(environment, 24) ?? 'unknown',
    name: label(name) ?? '未命名', evaluator: label(evaluator) ?? '未标注', dataset: label(dataset, 160),
    threshold: numberOrNull(threshold), source: label(source) ?? '未标注', dataType: label(dataType, 40) ?? '未标注',
    experiment: label(experiment), samples: count(row.samples), variantCount: count(row.variant_count),
    versionedSamples: count(row.versioned_samples),
    variants: (Array.isArray(row.variants) ? row.variants : []).map((v: Record<string, unknown>) => ({
      id: String(v.id ?? ''), modelVersion: label(v.model_version), promptVersion: label(v.prompt_version), variant: label(v.variant),
      samples: count(v.samples), rated: count(v.rated), passed: count(v.passed), mean: numberOrNull(v.mean),
      caseReferences: count(v.case_references),
    })),
  };
}

async function qualityTableColumns(p: PgPool): Promise<Record<string, string[]>> {
  const relationStatus = await p.query(
    `select table_name, array_agg(column_name::text) as columns from information_schema.columns
      where table_schema = 'public' and table_name in ($1, $2, $3) group by table_name`,
    [SCORE_TABLE, EVALUATION_TABLE, FEEDBACK_TABLE],
  );
  return Object.fromEntries(relationStatus.rows.map((row) => [
    String(row.table_name), Array.isArray(row.columns) ? row.columns.map(String) : [],
  ]));
}

export async function readQualityTrend(p: PgPool, days: number): Promise<QualityTrend> {
  const tableColumns = await qualityTableColumns(p);
  const bundle = qualityDefinitionsQuery(tableColumns);
  const seriesQuery = `with span as (
      select generate_series((now() at time zone 'UTC')::date - ($1::int - 1), (now() at time zone 'UTC')::date, interval '1 day')::date as day
    ), fb as (${tableColumns[FEEDBACK_TABLE]?.length ? `
      select (created_at at time zone 'UTC')::date as day, count(*) as c, count(*) filter (where kind = 'up') as pos
        from public.${FEEDBACK_TABLE} where created_at >= (${windowStart}) and created_at <= now() group by 1
    ` : 'select null::date as day, 0::int as c, 0::int as pos where false'}),
    sc as (${tableColumns[SCORE_TABLE]?.length ? `
      select (created_at at time zone 'UTC')::date as day, count(*) as c
        from public.${SCORE_TABLE} where created_at >= (${windowStart}) and created_at <= now() group by 1
    ` : 'select null::date as day, 0::int as c where false'})
    select span.day::text as day, coalesce(fb.c, 0) as feedback_count, coalesce(fb.pos, 0) as positive_count,
           coalesce(sc.c, 0) as score_count
      from span left join fb on fb.day = span.day left join sc on sc.day = span.day order by span.day`;
  const [seriesResult, groups, evaluations] = await Promise.all([
    p.query(seriesQuery, [days]),
    bundle ? p.query(bundle, [days]) : Promise.resolve({ rows: [] }),
    tableColumns[EVALUATION_TABLE]?.length
      ? p.query(`select count(*) as total from public.${EVALUATION_TABLE} where created_at >= (${windowStart}) and created_at <= now()`, [days])
      : Promise.resolve({ rows: [] }),
  ]);
  const series: QualityTrendPoint[] = seriesResult.rows.map((row) => {
    const feedbackCount = count(row.feedback_count);
    const positiveCount = count(row.positive_count);
    return { day: String(row.day ?? ''), feedbackCount, positiveCount,
      positiveRate: feedbackCount ? positiveCount / feedbackCount : null, scoreCount: count(row.score_count), avgScore: null };
  });
  const totals = series.reduce((acc, row) => ({
    feedbackCount: acc.feedbackCount + row.feedbackCount,
    positiveCount: acc.positiveCount + row.positiveCount,
    scoreCount: acc.scoreCount + row.scoreCount,
  }), { feedbackCount: 0, positiveCount: 0, scoreCount: 0 });
  return {
    configured: true, windowDays: days, series,
    totals: { ...totals, positiveRate: totals.feedbackCount ? totals.positiveCount / totals.feedbackCount : null,
      avgScore: null, evaluationCount: count(evaluations.rows[0]?.total) },
    definitionCount: count(groups.rows[0]?.definition_count),
    definitions: groups.rows.map(projectDefinition),
  };
}

export async function loadQualityTrend(windowDays = 30): Promise<QualityTrend> {
  const days = Math.max(1, Math.min(90, Math.floor(windowDays)));
  const connectionString = String(process.env.RDK_CHAT_CREDITS_DB_URL ?? '').trim();
  if (!connectionString) return emptyQualityTrend(days);
  return readQualityTrend(await pool(connectionString), days);
}

const MAX_PAIR_RECORDS = 20_000;
const MAX_PAIR_DETAILS = 50;
const pairStates = ['new_failure', 'fixed', 'candidate_missing', 'baseline_missing', 'unrated', 'unchanged'] as const;
type PairState = (typeof pairStates)[number];
type PairInput = { days: number; definitionId: string; baselineId: string; candidateId: string };
type PairStatus = 'passed' | 'failed' | 'unrated';
export type PairedQuality = {
  state: 'ready' | 'too_many_records' | 'comparable_records_missing';
  caseCount: number;
  pairedCount: number;
  baselineUnidentified: number;
  candidateUnidentified: number;
  counts: Record<PairState, number>;
  details: Array<{ caseNumber: number; state: PairState; baseline: PairStatus | null; candidate: PairStatus | null }>;
};

const emptyPairs = (state: PairedQuality['state']): PairedQuality => ({
  state, caseCount: 0, pairedCount: 0, baselineUnidentified: 0, candidateUnidentified: 0,
  counts: { new_failure: 0, fixed: 0, candidate_missing: 0, baseline_missing: 0, unrated: 0, unchanged: 0 },
  details: [],
});

export async function readPairedQuality(p: PgPool, input: PairInput): Promise<PairedQuality> {
  if (input.baselineId === input.candidateId) return emptyPairs('comparable_records_missing');
  const source = qualityRecordSource(await qualityTableColumns(p));
  if (!source) return emptyPairs('comparable_records_missing');

  // Match cases within the same recorded definition and account. Return only
  // an ordinal per response; case and account identifiers remain in PostgreSQL.
  const { rows } = await p.query(`
    with records as (${source}), keyed as (
      select *, ${stableKeySql(variantKey)} as version_id
        from records
       where dataset is not null and trim(dataset) <> '' and ${stableKeySql(definitionKey)} = $2
         and (model_version is not null or prompt_version is not null or variant is not null)
    ), selected as materialized (
      select * from keyed where version_id in ($3, $4)
       order by created_at desc, record_id desc limit ${MAX_PAIR_RECORDS + 1}
    ), eligibility as (
      select count(*) as selected_count, count(distinct version_id) as versions from selected
    ), usable as (
      select selected.* from selected cross join eligibility
       where eligibility.selected_count <= ${MAX_PAIR_RECORDS} and eligibility.versions = 2
    ), latest as (
      select distinct on (account_scope_id, case_ref, version_id)
             account_scope_id, case_ref, version_id,
             case when status in ('passed','failed') then status else 'unrated' end as status
        from usable where case_ref is not null
       order by account_scope_id, case_ref, version_id, created_at desc, record_id desc
    ), unidentified as (
      select version_id, count(*) as n
        from (select distinct account_scope_id, run_id, version_id from usable where case_ref is null) u
       group by version_id
    ), cases as (
      select coalesce(b.account_scope_id, c.account_scope_id) as account_scope_id,
             coalesce(b.case_ref, c.case_ref) as case_ref, b.status as baseline, c.status as candidate,
             case when b.status is null then 'baseline_missing'
                  when c.status is null then 'candidate_missing'
                  when b.status = 'passed' and c.status = 'failed' then 'new_failure'
                  when b.status = 'failed' and c.status = 'passed' then 'fixed'
                  when b.status = 'unrated' or c.status = 'unrated' then 'unrated'
                  else 'unchanged' end as state
        from (select * from latest where version_id = $3) b
        full join (select * from latest where version_id = $4) c
          using (account_scope_id, case_ref)
    ), totals as (
      select count(*) as case_count, count(*) filter (where baseline is not null and candidate is not null) as paired_count
        from cases
    ), ranked as (
      select row_number() over (order by
               case state when 'new_failure' then 0 when 'candidate_missing' then 1 when 'baseline_missing' then 2
                          when 'fixed' then 3 when 'unrated' then 4 else 5 end, account_scope_id, case_ref) as case_number,
             state, baseline, candidate
        from cases where state <> 'unchanged'
    ), preview as (select * from ranked order by case_number limit ${MAX_PAIR_DETAILS}),
    counts as (select state, count(*) as n from cases group by state)
    select eligibility.*, totals.*,
           (select n from unidentified where version_id = $3) as baseline_unidentified,
           (select n from unidentified where version_id = $4) as candidate_unidentified,
           (select jsonb_object_agg(state, n) from counts) as status_counts,
           (select jsonb_agg(to_jsonb(preview) order by case_number) from preview) as details
      from eligibility cross join totals`,
  [input.days, input.definitionId, input.baselineId, input.candidateId]);
  const row = rows[0] ?? {};
  if (count(row.selected_count) > MAX_PAIR_RECORDS) return emptyPairs('too_many_records');
  if (count(row.versions) !== 2) return emptyPairs('comparable_records_missing');
  const payload = emptyPairs('ready');
  const counts = row.status_counts as Partial<Record<PairState, unknown>> | null;
  const status = (value: unknown): PairStatus | null =>
    value === 'passed' || value === 'failed' || value === 'unrated' ? value : null;
  for (const key of pairStates) payload.counts[key] = count(counts?.[key]);
  payload.caseCount = count(row.case_count);
  payload.pairedCount = count(row.paired_count);
  payload.baselineUnidentified = count(row.baseline_unidentified);
  payload.candidateUnidentified = count(row.candidate_unidentified);
  payload.details = (Array.isArray(row.details) ? row.details : []).map((item) => ({
    caseNumber: count(item.case_number), state: item.state as PairState,
    baseline: status(item.baseline), candidate: status(item.candidate),
  }));
  return payload;
}

export async function loadPairedQuality(input: PairInput) {
  const connectionString = String(process.env.RDK_CHAT_CREDITS_DB_URL ?? '').trim();
  if (!connectionString) return emptyPairs('comparable_records_missing');
  return readPairedQuality(await pool(connectionString), input);
}
