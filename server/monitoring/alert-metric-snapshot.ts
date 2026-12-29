import { searchBalancePredicate } from './search-balance.js';
import type { AlertConfig } from './alert-config.js';
import { sanitizeOpsSummary } from './ops-event-store.js';
import { ssoAuthInfraFailureSql } from './sso-observability.js';
import {
  HOST_NETWORK_EGRESS_PROMQL,
  HOST_TCP_SYN_FLOOD_PROMQL,
} from './security-alert-collectors.js';
import { ACCESS_LOG_5XX_BODY_PATTERN } from '../observability/ai-ecosystem-logs-store.js';
import {
  prometheusBaseUrl,
  prometheusMatrixSeries,
  queryPrometheus,
  type PrometheusFetch,
} from './prometheus-query-port.js';
import type {
  AlertMetricPoint,
  AlertMetricSnapshot,
} from './studio-alert-evidence-types.js';

type PgQueryResult = { rows: Array<Record<string, unknown>> };
export type MetricSnapshotPool = {
  query: (sql: string, params?: unknown[]) => Promise<PgQueryResult>;
};

export interface CollectMetricSnapshotInput {
  alertKey: string;
  at: string;
  config?: AlertConfig;
  pool?: MetricSnapshotPool | null;
  summary?: string;
  tenantId?: string;
  promBaseUrl?: string;
  fetchImpl?: PrometheusFetch;
  /** Optional custom PromQL strategy query + threshold for strategy.* alerts. */
  customPromql?: {
    query: string;
    title: string;
    threshold?: number;
    durationSeconds?: number;
    lowerIsWorse?: boolean;
  };
}

const MAX_POINTS = 48;
const QUERY_TIMEOUT_MS = 3_500;
const BEIJING_TIME_ZONE = 'Asia/Shanghai';
const ALLOWED_WINDOW_MINUTES = [60, 240, 1440, 10080] as const;

export function snapQueryWindowMinutes(minutes: number | null | undefined): number {
  const num = Number(minutes);
  if (!Number.isFinite(num) || num <= 0) return 60;
  for (const option of ALLOWED_WINDOW_MINUTES) {
    if (num <= option) return option;
  }
  return 10080;
}

/** Shared Prometheus queries for built-in host/collector rules (snapshot + live deep link). */
export const ALERT_PROMQL_QUERIES: Record<string, { query: string; windowMinutes: number }> = {
  'disk-space': {
    query: 'max(100*(1 - node_filesystem_avail_bytes{fstype!~"tmpfs|overlay|squashfs",mountpoint="/"} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay|squashfs",mountpoint="/"}))',
    windowMinutes: 1440,
  },
  'node-memory-pressure': {
    query: 'max(100*(1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes))',
    windowMinutes: 60,
  },
  'node-cpu-load': {
    query: '100 * node_load1 / scalar(count(node_cpu_seconds_total{mode="idle"}))',
    windowMinutes: 60,
  },
  'host-tcp-syn-flood': {
    query: HOST_TCP_SYN_FLOOD_PROMQL,
    windowMinutes: 60,
  },
  'host-network-egress-spike': {
    query: HOST_NETWORK_EGRESS_PROMQL,
    windowMinutes: 60,
  },
  'otlp-collector-export-health': {
    query: '100 * max(otelcol_exporter_queue_size / clamp_min(otelcol_exporter_queue_capacity, 1))',
    windowMinutes: 60,
  },
};

function sanitizePromqlQuery(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 1500);
}

function sanitizeMetricName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\x00-\x1f\x7f\s]+/g, '').trim().slice(0, 160);
  return /^[a-zA-Z0-9_.:/-]+$/.test(cleaned) ? cleaned : '';
}

function roundValue(value: number): number {
  const abs = Math.abs(value);
  if (abs >= 100) return Math.round(value * 10) / 10;
  if (abs >= 1) return Math.round(value * 100) / 100;
  return Math.round(value * 1000) / 1000;
}

/** Validate & bound a metric curve snapshot so stored JSONB & Feishu cards remain safe. */
export function sanitizeAlertMetricSnapshot(value: unknown): AlertMetricSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const title = typeof raw.title === 'string' ? sanitizeOpsSummary(raw.title, 80) : '';
  const unit = typeof raw.unit === 'string' ? sanitizeOpsSummary(raw.unit, 24) : '';
  const windowLabel = typeof raw.windowLabel === 'string' ? sanitizeOpsSummary(raw.windowLabel, 40) : '';
  const source = typeof raw.source === 'string' ? sanitizeOpsSummary(raw.source, 32) : '';
  if (!title || !windowLabel || !source || !Array.isArray(raw.points)) return null;

  const cleaned: AlertMetricPoint[] = [];
  for (const item of raw.points) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const ms = typeof entry.t === 'string' ? Date.parse(entry.t) : Number.NaN;
    const num = Number(entry.v);
    if (!Number.isFinite(ms) || !Number.isFinite(num)) continue;
    cleaned.push({ t: new Date(ms).toISOString(), v: roundValue(num) });
  }
  if (cleaned.length < 2) return null;

  cleaned.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const bounded = downsamplePoints(cleaned, MAX_POINTS);
  const threshold = Number(raw.threshold);
  const criticalThreshold = Number(raw.criticalThreshold);
  const seriesLabel = typeof raw.seriesLabel === 'string' ? sanitizeOpsSummary(raw.seriesLabel, 80) : '';
  const promql = sanitizePromqlQuery(raw.promql);
  const metric = sanitizeMetricName(raw.metric);
  const rawWindowMinutes = Number(raw.windowMinutes);
  const windowMinutes = Number.isFinite(rawWindowMinutes) && rawWindowMinutes > 0
    ? snapQueryWindowMinutes(rawWindowMinutes)
    : undefined;

  return {
    title,
    unit,
    windowLabel,
    source,
    points: bounded,
    ...(Number.isFinite(threshold) ? { threshold: roundValue(threshold) } : {}),
    ...(Number.isFinite(criticalThreshold) ? { criticalThreshold: roundValue(criticalThreshold) } : {}),
    ...(raw.lowerIsWorse === true ? { lowerIsWorse: true } : {}),
    ...(seriesLabel ? { seriesLabel } : {}),
    ...(promql ? { promql } : {}),
    ...(metric ? { metric } : {}),
    ...(windowMinutes ? { windowMinutes } : {}),
  };
}

function downsamplePoints(points: AlertMetricPoint[], max: number): AlertMetricPoint[] {
  if (points.length <= max) return points;
  const result: AlertMetricPoint[] = [];
  const last = points.length - 1;
  for (let i = 0; i < max; i += 1) {
    const idx = Math.round((i * last) / (max - 1));
    result.push(points[idx]!);
  }
  return result;
}

export function formatMetricValue(value: number, unit: string): string {
  if (!Number.isFinite(value)) return '-';
  const rounded = roundValue(value);
  const formatted = Number.isInteger(rounded)
    ? rounded.toLocaleString('en-US')
    : rounded.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (!unit) return formatted;
  if (unit === '%' || unit === 'x') return `${formatted}${unit}`;
  return `${formatted} ${unit}`;
}

export function summarizeMetricSnapshot(snapshot: AlertMetricSnapshot): {
  latest: number;
  min: number;
  max: number;
  avg: number;
  formattedLatest: string;
  formattedMin: string;
  formattedMax: string;
  formattedAvg: string;
} {
  const values = snapshot.points.map((point) => point.v);
  const latest = values[values.length - 1] ?? 0;
  let min = values[0] ?? 0;
  let max = values[0] ?? 0;
  let sum = 0;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  const avg = values.length ? sum / values.length : 0;
  return {
    latest,
    min,
    max,
    avg,
    formattedLatest: formatMetricValue(latest, snapshot.unit),
    formattedMin: formatMetricValue(min, snapshot.unit),
    formattedMax: formatMetricValue(max, snapshot.unit),
    formattedAvg: formatMetricValue(avg, snapshot.unit),
  };
}

export function formatBeijingAxisTime(iso: string, spanHours: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: BEIJING_TIME_ZONE,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const pick = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find((part) => part.type === type)?.value ?? '';
    if (spanHours >= 36) return `${pick('month')}-${pick('day')}`;
    return `${pick('hour')}:${pick('minute')}`;
  } catch {
    const d = new Date(ms + 8 * 60 * 60_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    if (spanHours >= 36) return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }
}

const CHART_PALETTE: Record<'red' | 'orange' | 'green' | 'blue', { stroke: string; fill: string }> = {
  red: { stroke: '#D83931', fill: '#D83931' },
  orange: { stroke: '#ED7B2F', fill: '#ED7B2F' },
  green: { stroke: '#2EA121', fill: '#2EA121' },
  blue: { stroke: '#3370FF', fill: '#3370FF' },
};

/**
 * Build a Feishu Card JSON 2.0 native VChart (`tag: "chart"`) element for a metric snapshot.
 * Uses pure JSON VChart options compatible across Feishu desktop and mobile clients.
 */
export function buildFeishuMetricChartElement(
  snapshot: AlertMetricSnapshot,
  template: 'red' | 'orange' | 'green' | 'blue',
): Record<string, unknown> {
  const firstMs = Date.parse(snapshot.points[0]!.t);
  const lastMs = Date.parse(snapshot.points[snapshot.points.length - 1]!.t);
  const spanHours = Number.isFinite(firstMs) && Number.isFinite(lastMs)
    ? Math.max(0, (lastMs - firstMs) / 3_600_000)
    : 1;

  // Deduplicate identical X labels cleanly while preserving chronological order.
  const labelCounts = new Map<string, number>();
  const values = snapshot.points.map((point) => {
    const base = formatBeijingAxisTime(point.t, spanHours);
    const seen = labelCounts.get(base) ?? 0;
    labelCounts.set(base, seen + 1);
    const time = seen === 0 ? base : `${base}#${seen + 1}`;
    return { time, value: point.v };
  });

  const palette = CHART_PALETTE[template] ?? CHART_PALETTE.blue;
  const markLine: Array<Record<string, unknown>> = [];

  if (snapshot.threshold != null && Number.isFinite(snapshot.threshold)) {
    markLine.push({
      y: snapshot.threshold,
      endSymbol: { visible: false },
      line: {
        style: {
          stroke: '#ED7B2F',
          lineWidth: 1.5,
          lineDash: [4, 4],
        },
      },
      label: {
        visible: true,
        position: 'insideEndTop',
        text: `预警 ${formatMetricValue(snapshot.threshold, snapshot.unit)}`,
        style: {
          fill: '#B85C00',
          fontSize: 10,
        },
      },
    });
  }
  if (
    snapshot.criticalThreshold != null
    && Number.isFinite(snapshot.criticalThreshold)
    && snapshot.criticalThreshold !== snapshot.threshold
  ) {
    markLine.push({
      y: snapshot.criticalThreshold,
      endSymbol: { visible: false },
      line: {
        style: {
          stroke: '#D83931',
          lineWidth: 1.5,
          lineDash: [4, 4],
        },
      },
      label: {
        visible: true,
        position: 'insideEndTop',
        text: `严重 ${formatMetricValue(snapshot.criticalThreshold, snapshot.unit)}`,
        style: {
          fill: '#B42318',
          fontSize: 10,
        },
      },
    });
  }

  const chartSpec: Record<string, unknown> = {
    type: 'area',
    data: [{ id: 'metric_series', values }],
    xField: 'time',
    yField: 'value',
    padding: { top: 14, right: 16, bottom: 10, left: 10 },
    line: {
      style: {
        stroke: palette.stroke,
        lineWidth: 2,
      },
    },
    area: {
      style: {
        fill: palette.fill,
        fillOpacity: 0.14,
      },
    },
    point: {
      visible: values.length <= 24,
      style: {
        size: 3,
        fill: palette.stroke,
      },
    },
    axes: [
      {
        orient: 'bottom',
        type: 'band',
        label: { autoRotate: false, autoHide: true },
      },
      {
        orient: 'left',
        type: 'linear',
        zero: snapshot.unit === '%' || !snapshot.lowerIsWorse,
        ...(snapshot.unit ? { title: { visible: true, text: snapshot.unit } } : {}),
      },
    ],
    tooltip: { visible: true },
    ...(markLine.length ? { markLine } : {}),
  };

  return {
    tag: 'chart',
    element_id: 'metric_trend_chart',
    aspect_ratio: '16:9',
    color_theme: 'brand',
    preview: true,
    height: 'auto',
    chart_spec: chartSpec,
  };
}

async function promRangeQuery(
  query: string,
  endMs: number,
  rangeSeconds: number,
  stepSeconds: number,
  options: { promBaseUrl?: string; fetchImpl?: typeof fetch },
): Promise<AlertMetricPoint[]> {
  const base = prometheusBaseUrl(options.promBaseUrl ?? process.env.RDK_PROMETHEUS_QUERY_URL);
  if (!base) return [];
  const endSec = Math.floor(endMs / 1000);
  const startSec = endSec - rangeSeconds;
  try {
    const payload = await queryPrometheus(
      { baseUrl: base, fetchImpl: options.fetchImpl, timeoutMs: QUERY_TIMEOUT_MS },
      { kind: 'range', query, startSec, endSec, stepSeconds },
    );
    const rawValues = prometheusMatrixSeries(payload)[0]?.values ?? [];
    const points: AlertMetricPoint[] = [];
    for (const [tsSec, valStr] of rawValues) {
      const v = Number(valStr);
      if (!Number.isFinite(tsSec) || !Number.isFinite(v)) continue;
      points.push({ t: new Date(tsSec * 1000).toISOString(), v: roundValue(v) });
    }
    return points;
  } catch {
    return [];
  }
}

async function queryDbPoints(
  pool: MetricSnapshotPool,
  sql: string,
  params: unknown[],
): Promise<AlertMetricPoint[]> {
  try {
    const result = await pool.query(sql, params);
    const points: AlertMetricPoint[] = [];
    for (const row of result.rows) {
      const rawTs = row.t;
      const ms = rawTs instanceof Date
        ? rawTs.getTime()
        : typeof rawTs === 'number'
          ? rawTs
          : Date.parse(String(rawTs ?? ''));
      const v = Number(row.v);
      if (!Number.isFinite(ms) || !Number.isFinite(v)) continue;
      points.push({ t: new Date(ms).toISOString(), v: roundValue(v) });
    }
    return points;
  } catch {
    return [];
  }
}

function extractAnomalousMetricName(summary?: string): string | null {
  if (!summary) return null;
  const match = /(?:z=[0-9.]+[：:]\s*|序列\s+)([a-zA-Z][a-zA-Z0-9_.-]{2,80})/.exec(summary);
  return match?.[1] ?? null;
}

const NORTH_STAR_COLUMNS: Record<string, { column: string; title: string }> = {
  'north-star-skill-hit-rate': { column: 'skill_hit_rate_7d', title: 'Skill 命中率（7 天）' },
  'north-star-ai-human-consistency': { column: 'ai_human_consistency', title: 'AI 审核一致率' },
  'north-star-retention-d1': { column: 'd1_retention_rate', title: '新账号次日留存率' },
  'north-star-first-success-rate': { column: 'first_success_rate', title: '新账号首次成功率' },
};

/**
 * Collect a bounded monitoring curve snapshot for a given alert rule at transition time.
 * Never throws; returns null when the rule has no corresponding monitoring series or data is unavailable.
 */
export async function collectAlertMetricSnapshot(
  input: CollectMetricSnapshotInput,
): Promise<AlertMetricSnapshot | null> {
  const endMs = Date.parse(input.at);
  const atMs = Number.isFinite(endMs) ? endMs : Date.now();
  const atIso = new Date(atMs).toISOString();
  const rule = input.config?.rules[input.alertKey as keyof AlertConfig['rules']];
  const promOpts = { promBaseUrl: input.promBaseUrl, fetchImpl: input.fetchImpl };

  try {
    // 1. Custom PromQL strategy alerts
    if (input.customPromql?.query) {
      const rangeSec = Math.max(3600, Math.min(21600, (input.customPromql.durationSeconds ?? 300) * 12));
      const stepSec = Math.max(60, Math.round(rangeSec / 24));
      const points = await promRangeQuery(input.customPromql.query, atMs, rangeSec, stepSec, promOpts);
      return sanitizeAlertMetricSnapshot({
        title: input.customPromql.title,
        unit: '',
        windowLabel: `近 ${Math.round(rangeSec / 3600)} 小时`,
        source: 'prometheus',
        points,
        threshold: input.customPromql.threshold,
        lowerIsWorse: input.customPromql.lowerIsWorse,
        promql: input.customPromql.query,
        windowMinutes: snapQueryWindowMinutes(Math.round(rangeSec / 60)),
      });
    }

    // 2. Built-in Prometheus host & collector rules
    switch (input.alertKey) {
      case 'disk-space': {
        const spec = ALERT_PROMQL_QUERIES['disk-space']!;
        const points = await promRangeQuery(spec.query, atMs, 6 * 3600, 900, promOpts);
        return sanitizeAlertMetricSnapshot({
          title: '根分区磁盘使用率',
          unit: '%',
          windowLabel: '近 6 小时',
          source: 'prometheus',
          points,
          threshold: rule?.threshold,
          criticalThreshold: rule?.criticalThreshold,
          promql: spec.query,
          windowMinutes: spec.windowMinutes,
        });
      }
      case 'node-memory-pressure': {
        const spec = ALERT_PROMQL_QUERIES['node-memory-pressure']!;
        const points = await promRangeQuery(spec.query, atMs, 3600, 180, promOpts);
        return sanitizeAlertMetricSnapshot({
          title: '主机内存使用率',
          unit: '%',
          windowLabel: '近 1 小时',
          source: 'prometheus',
          points,
          threshold: rule?.threshold,
          criticalThreshold: rule?.criticalThreshold,
          promql: spec.query,
          windowMinutes: spec.windowMinutes,
        });
      }
      case 'node-cpu-load': {
        const spec = ALERT_PROMQL_QUERIES['node-cpu-load']!;
        const points = await promRangeQuery(spec.query, atMs, 3600, 180, promOpts);
        return sanitizeAlertMetricSnapshot({
          title: '主机每核 CPU 负载',
          unit: '%',
          windowLabel: '近 1 小时',
          source: 'prometheus',
          points,
          threshold: rule?.threshold,
          criticalThreshold: rule?.criticalThreshold,
          promql: spec.query,
          windowMinutes: spec.windowMinutes,
        });
      }
      case 'host-tcp-syn-flood': {
        const spec = ALERT_PROMQL_QUERIES['host-tcp-syn-flood']!;
        const points = await promRangeQuery(spec.query, atMs, 3600, 180, promOpts);
        return sanitizeAlertMetricSnapshot({
          title: '主机 TCP 队列溢出增量（5m）',
          unit: '次',
          windowLabel: '近 1 小时',
          source: 'prometheus',
          points,
          threshold: rule?.threshold,
          criticalThreshold: rule?.criticalThreshold,
          promql: spec.query,
          windowMinutes: spec.windowMinutes,
        });
      }
      case 'host-network-egress-spike': {
        const spec = ALERT_PROMQL_QUERIES['host-network-egress-spike']!;
        const points = await promRangeQuery(spec.query, atMs, 3600, 180, promOpts);
        return sanitizeAlertMetricSnapshot({
          title: '宿主机外网出站速率（5m）',
          unit: 'MB/s',
          windowLabel: '近 1 小时',
          source: 'prometheus',
          points,
          threshold: rule?.threshold,
          criticalThreshold: rule?.criticalThreshold,
          promql: spec.query,
          windowMinutes: spec.windowMinutes,
        });
      }
      case 'otlp-collector-export-health': {
        const spec = ALERT_PROMQL_QUERIES['otlp-collector-export-health']!;
        const points = await promRangeQuery(spec.query, atMs, 3600, 180, promOpts);
        return sanitizeAlertMetricSnapshot({
          title: 'OTLP 导出队列占用率',
          unit: '%',
          windowLabel: '近 1 小时',
          source: 'prometheus',
          points,
          threshold: rule?.threshold,
          criticalThreshold: rule?.criticalThreshold,
          promql: spec.query,
          windowMinutes: spec.windowMinutes,
        });
      }
      default:
        break;
    }

    // 3. Database-backed monitoring series
    const pool = input.pool;
    if (!pool) return null;
    const tenantId = input.tenantId ?? 'platform';

    // North-star daily snapshots
    const northStar = NORTH_STAR_COLUMNS[input.alertKey];
    if (northStar) {
      const points = await queryDbPoints(
        pool,
        `select snapshot_day as t, (${northStar.column} * 100.0) as v
           from public.studio_north_star_snapshots
          where ${northStar.column} is not null
            and snapshot_day <= ($1::timestamptz at time zone 'Asia/Shanghai')::date
          order by snapshot_day desc
          limit 14`,
        [atIso],
      );
      return sanitizeAlertMetricSnapshot({
        title: northStar.title,
        unit: '%',
        windowLabel: `近 ${points.length} 天`,
        source: 'north-star',
        points: points.reverse(),
        threshold: rule?.threshold,
        criticalThreshold: rule?.criticalThreshold,
        lowerIsWorse: true,
      });
    }

    switch (input.alertKey) {
      case 'gateway-request-quality': {
        const points = await queryDbPoints(
          pool,
          `with samples as (
             select (m.ts_ms / 180000) * 180000 as bucket_ms,
                    s.metric,
                    sum(m.value) as val
               from public.studio_observability_metric_samples m
               join public.studio_observability_metric_series s on s.series_id = m.series_id
              where s.metric in ('dobs.gateway.window_10m.failed', 'dobs.gateway.window_10m.requests')
                and m.ts_ms >= $1::bigint - 3600000
                and m.ts_ms <= $1::bigint
              group by 1, 2
           ), pivoted as (
             select bucket_ms,
                    max(case when metric = 'dobs.gateway.window_10m.failed' then val end) as failed,
                    max(case when metric = 'dobs.gateway.window_10m.requests' then val end) as total
               from samples
              group by 1
           )
           select to_timestamp(bucket_ms / 1000.0) as t,
                  case when coalesce(total, 0) > 0 then (coalesce(failed, 0) * 100.0 / total) else 0 end as v
             from pivoted
            where total is not null
            order by bucket_ms asc`,
          [atMs],
        );
        return sanitizeAlertMetricSnapshot({
          title: '模型网关 10 分钟失败率',
          unit: '%',
          windowLabel: '近 1 小时',
          source: 'gateway-metrics',
          points,
          threshold: rule?.threshold,
          criticalThreshold: rule?.criticalThreshold,
        });
      }
      case 'gateway-audit-freshness': {
        const points = await queryDbPoints(
          pool,
          `select to_timestamp(((m.ts_ms / 180000) * 180000) / 1000.0) as t,
                  sum(m.value) as v
             from public.studio_observability_metric_samples m
             join public.studio_observability_metric_series s on s.series_id = m.series_id
            where s.metric = 'dobs.gateway.window_10m.requests'
              and m.ts_ms >= $1::bigint - 3600000
              and m.ts_ms <= $1::bigint
            group by 1
            order by 1 asc`,
          [atMs],
        );
        return sanitizeAlertMetricSnapshot({
          title: '模型网关 10 分钟请求量',
          unit: '次',
          windowLabel: '近 1 小时',
          source: 'gateway-metrics',
          points,
        });
      }
      case 'llm-token-budget': {
        const points = await queryDbPoints(
          pool,
          `with buckets as (
             select generate_series(
               date_trunc('hour', $1::timestamptz) - interval '23 hours',
               date_trunc('hour', $1::timestamptz),
               interval '1 hour'
             ) as bucket
           ), latest as (
             select distinct on (run_id)
                    run_id,
                    started_at,
                    coalesce(prompt_tokens, 0) + coalesce(completion_tokens, 0) as tokens
               from public.agent_run_records
              where started_at >= date_trunc('hour', $1::timestamptz) - interval '23 hours'
                and started_at <= $1::timestamptz
                and coalesce(lower(trim(client_type)), '') <> 'local-dev'
                and coalesce(nullif(lower(trim(environment)), ''), 'production') = 'production'
              order by run_id, created_at desc
           ), hourly as (
             select date_trunc('hour', started_at) as bucket,
                    sum(tokens) / 1000000.0 as tokens_m
               from latest
              group by 1
           )
           select b.bucket as t, coalesce(h.tokens_m, 0) as v
             from buckets b
             left join hourly h on h.bucket = b.bucket
            order by b.bucket asc`,
          [atIso],
        );
        return sanitizeAlertMetricSnapshot({
          title: '每小时 LLM Token 消耗',
          unit: 'M',
          windowLabel: '近 24 小时',
          source: 'agent-runs',
          points,
        });
      }
      case 'ai-run-degraded-rate': {
        const points = await queryDbPoints(
          pool,
          `with buckets as (
             select generate_series(
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 600) * 600) - interval '110 minutes',
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 600) * 600),
               interval '10 minutes'
             ) as bucket
           ), stats as (
             select to_timestamp(floor(extract(epoch from started_at) / 600) * 600) as bucket,
                    count(*)::float as total,
                    count(*) filter (where outcome in ('error', 'completed_partial'))::float as bad
               from public.agent_run_records
              where started_at >= $1::timestamptz - interval '2 hours'
                and started_at <= $1::timestamptz
                and coalesce(lower(trim(client_type)), '') <> 'local-dev'
                and coalesce(nullif(lower(trim(environment)), ''), 'production') = 'production'
              group by 1
           )
           select b.bucket as t,
                  case when coalesce(s.total, 0) > 0 then (s.bad * 100.0 / s.total) else 0 end as v
             from buckets b
             left join stats s on s.bucket = b.bucket
            order by b.bucket asc`,
          [atIso],
        );
        return sanitizeAlertMetricSnapshot({
          title: 'AI Run 异常退化率',
          unit: '%',
          windowLabel: '近 2 小时',
          source: 'agent-runs',
          points,
          threshold: rule?.ratePercent,
        });
      }
      case 'ai-auth-or-quota': {
        const points = await queryDbPoints(
          pool,
          `with buckets as (
             select generate_series(
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 300) * 300) - interval '55 minutes',
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 300) * 300),
               interval '5 minutes'
             ) as bucket
           ), stats as (
             select to_timestamp(floor(extract(epoch from started_at) / 300) * 300) as bucket,
                    count(*)::int as cnt
               from public.agent_run_records
              where started_at >= $1::timestamptz - interval '1 hour'
                and started_at <= $1::timestamptz
                and coalesce(lower(trim(client_type)), '') <> 'local-dev'
                and coalesce(nullif(lower(trim(environment)), ''), 'production') = 'production'
                and (lower(coalesce(error_category, '')) in ('auth', 'quota_exceeded', 'rate_limit')
                     or lower(coalesce(error_detail, '')) ~ '(no_api_key|unauthori[sz]ed|api.?key|token.*limit|quota|余额不足|用量上限)')
              group by 1
           )
           select b.bucket as t, coalesce(s.cnt, 0) as v
             from buckets b
             left join stats s on s.bucket = b.bucket
            order by b.bucket asc`,
          [atIso],
        );
        return sanitizeAlertMetricSnapshot({
          title: 'AI 鉴权/限额错误数（每 5 分钟）',
          unit: '次',
          windowLabel: '近 1 小时',
          source: 'agent-runs',
          points,
          threshold: rule?.threshold,
          criticalThreshold: rule?.criticalThreshold,
        });
      }
      case 'api-5xx-spike':
      case 'deepseek-search-balance':
      case 'tool-failure-repeat':
      case 'sso-infrastructure-failure':
      case 'process-unhandled-error': {
        const meta: Record<string, { title: string; predicate: string }> = {
          'api-5xx-spike': {
            title: '服务端 5xx / 客户端异常（每 5 分钟）',
            predicate: "event_code in ('http_5xx', 'client_error') and outcome = 'error'",
          },
          'deepseek-search-balance': {
            title: 'DeepSeek 搜索余额不足（每 5 分钟）',
            predicate: searchBalancePredicate(),
          },
          'tool-failure-repeat': {
            title: '工具调用失败数（每 5 分钟）',
            predicate: `event_code = 'tool_call' and outcome = 'error'
              and coalesce(lower(trim(metadata->>'client_type')), '') <> 'local-dev'
              and coalesce(lower(trim(correlation->>'client_type')), '') <> 'local-dev'
              and coalesce(nullif(correlation->>'environment', ''), nullif(metadata->>'environment', ''), 'production') <> 'development'`,
          },
          'sso-infrastructure-failure': {
            title: 'SSO 认证基础设施与中继失败数（每 5 分钟）',
            predicate: ssoAuthInfraFailureSql(),
          },
          'process-unhandled-error': {
            title: '未捕获进程异常数（每 5 分钟）',
            predicate: "event_code in ('uncaught_exception', 'unhandled_rejection') and outcome = 'error'",
          },
        };
        const spec = meta[input.alertKey]!;
        const table = tenantId === 'platform' ? 'studio_ops_events' : 'studio_ops_events_tenant';
        const points = await queryDbPoints(
          pool,
          `with buckets as (
             select generate_series(
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 300) * 300) - interval '55 minutes',
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 300) * 300),
               interval '5 minutes'
             ) as bucket
           ), stats as (
             select to_timestamp(floor(extract(epoch from occurred_at) / 300) * 300) as bucket,
                    count(*)::int as cnt
               from public.${table}
              where occurred_at >= $1::timestamptz - interval '1 hour'
                and occurred_at <= $1::timestamptz
                and tenant_id = $2::text
                and (${spec.predicate})
              group by 1
           )
           select b.bucket as t, coalesce(s.cnt, 0) as v
             from buckets b
             left join stats s on s.bucket = b.bucket
            order by b.bucket asc`,
          [atIso, tenantId],
        );
        return sanitizeAlertMetricSnapshot({
          title: spec.title,
          unit: '次',
          windowLabel: '近 1 小时',
          source: 'ops-events',
          points,
          threshold: rule?.threshold,
          criticalThreshold: rule?.criticalThreshold,
        });
      }
      case 'slo-error-budget-burn':
      case 'public-health': {
        const points = await queryDbPoints(
          pool,
          `select to_timestamp(floor(extract(epoch from sampled_at) / 300) * 300) as t,
                  case when sum(total_count) > 0 then (sum(good_count) * 100.0 / sum(total_count)) else 100 end as v
             from public.studio_sli_samples
            where sampled_at >= $1::timestamptz - interval '2 hours'
              and sampled_at <= $1::timestamptz
              ${input.alertKey === 'public-health' ? "and sli_key = 'public-availability'" : ''}
            group by 1
            order by 1 asc`,
          [atIso],
        );
        return sanitizeAlertMetricSnapshot({
          title: input.alertKey === 'public-health' ? '公网可用性 SLI' : '综合 SLI 达标率',
          unit: '%',
          windowLabel: '近 2 小时',
          source: 'sli-samples',
          points,
          lowerIsWorse: true,
        });
      }
      case 'central-database': {
        const points = await queryDbPoints(
          pool,
          `select to_timestamp(((m.ts_ms / 180000) * 180000) / 1000.0) as t,
                  avg(m.value) as v
             from public.studio_observability_metric_samples m
             join public.studio_observability_metric_series s on s.series_id = m.series_id
            where s.metric = 'dobs.postgres.connections'
              and m.ts_ms >= $1::bigint - 3600000
              and m.ts_ms <= $1::bigint
            group by 1
            order by 1 asc`,
          [atMs],
        );
        return sanitizeAlertMetricSnapshot({
          title: '中心库活跃连接数',
          unit: '个',
          windowLabel: '近 1 小时',
          source: 'postgres-metrics',
          points,
          metric: 'dobs.postgres.connections',
          windowMinutes: 60,
        });
      }
      case 'otlp-trace-freshness': {
        const points = await queryDbPoints(
          pool,
          `with buckets as (
             select generate_series(
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 300) * 300) - interval '55 minutes',
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 300) * 300),
               interval '5 minutes'
             ) as bucket
           ), stats as (
             select to_timestamp(floor(extract(epoch from received_at) / 300) * 300) as bucket,
                    count(*)::int as cnt
               from public.studio_trace_spans
              where received_at >= $1::timestamptz - interval '1 hour'
                and received_at <= $1::timestamptz
              group by 1
           )
           select b.bucket as t, coalesce(s.cnt, 0) as v
             from buckets b
             left join stats s on s.bucket = b.bucket
            order by b.bucket asc`,
          [atIso],
        );
        return sanitizeAlertMetricSnapshot({
          title: 'OTLP Trace 入库速率（每 5 分钟）',
          unit: 'spans',
          windowLabel: '近 1 小时',
          source: 'otlp-traces',
          points,
        });
      }
      case 'otlp-metrics-freshness': {
        const points = await queryDbPoints(
          pool,
          `with buckets as (
             select generate_series(
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 300) * 300) - interval '55 minutes',
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 300) * 300),
               interval '5 minutes'
             ) as bucket
           ), stats as (
             select to_timestamp(floor(ts_ms / 300000) * 300) as bucket,
                    count(*)::int as cnt
               from public.studio_observability_metric_samples
              where ts_ms >= $2::bigint - 3600000
                and ts_ms <= $2::bigint
              group by 1
           )
           select b.bucket as t, coalesce(s.cnt, 0) as v
             from buckets b
             left join stats s on s.bucket = b.bucket
            order by b.bucket asc`,
          [atIso, atMs],
        );
        return sanitizeAlertMetricSnapshot({
          title: '云业务指标入库点数（每 5 分钟）',
          unit: '点',
          windowLabel: '近 1 小时',
          source: 'otlp-metrics',
          points,
        });
      }
      case 'metric-anomaly': {
        const metricName = extractAnomalousMetricName(input.summary);
        if (!metricName) return null;
        const points = await queryDbPoints(
          pool,
          `select to_timestamp(((m.ts_ms / 300000) * 300000) / 1000.0) as t,
                  avg(m.value) as v
             from public.studio_observability_metric_samples m
             join public.studio_observability_metric_series s on s.series_id = m.series_id
            where s.metric = $1::text
              and m.ts_ms >= $2::bigint - 7200000
              and m.ts_ms <= $2::bigint
            group by 1
            order by 1 asc`,
          [metricName, atMs],
        );
        return sanitizeAlertMetricSnapshot({
          title: `指标基线异常趋势`,
          seriesLabel: metricName,
          unit: metricName.endsWith('duration') ? 'ms' : '',
          windowLabel: '近 2 小时',
          source: 'metric-samples',
          points,
          metric: metricName,
          windowMinutes: 240,
        });
      }
      case 'llm-token-burst': {
        const points = await queryDbPoints(
          pool,
          `with buckets as (
             select generate_series(
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 600) * 600) - interval '110 minutes',
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 600) * 600),
               interval '10 minutes'
             ) as bucket
           ), latest as (
             select distinct on (run_id)
                    run_id,
                    started_at,
                    coalesce(prompt_tokens, 0) + coalesce(completion_tokens, 0) as tokens
               from public.agent_run_records
              where started_at >= $1::timestamptz - interval '2 hours'
                and started_at <= $1::timestamptz
                and coalesce(lower(trim(client_type)), '') <> 'local-dev'
                and coalesce(nullif(lower(trim(environment)), ''), 'production') = 'production'
              order by run_id, created_at desc
           ), stats as (
             select to_timestamp(floor(extract(epoch from started_at) / 600) * 600) as bucket,
                    sum(tokens) / 1000000.0 as tokens_m
               from latest
              group by 1
           )
           select b.bucket as t, coalesce(s.tokens_m, 0) as v
             from buckets b
             left join stats s on s.bucket = b.bucket
            order by b.bucket asc`,
          [atIso],
        );
        return sanitizeAlertMetricSnapshot({
          title: 'LLM Token 消耗（每 10 分钟）',
          unit: 'M tokens',
          windowLabel: '近 2 小时',
          source: 'agent-runs',
          points,
          threshold: rule ? rule.threshold / 1_000_000 : undefined,
          criticalThreshold: rule ? rule.criticalThreshold / 1_000_000 : undefined,
        });
      }
      case 'nginx-5xx-log': {
        const points = await queryDbPoints(
          pool,
          `with buckets as (
             select generate_series(
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 300) * 300) - interval '55 minutes',
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 300) * 300),
               interval '5 minutes'
             ) as bucket
           ), stats as (
             select to_timestamp(floor(extract(epoch from received_at) / 300) * 300) as bucket,
                    count(*)::int as cnt
               from public.studio_observability_logs
              where received_at >= $1::timestamptz - interval '1 hour'
                and received_at <= $1::timestamptz
                and service = 'rdstudio-access'
                and severity_number >= 17
              group by 1
           )
           select b.bucket as t, coalesce(s.cnt, 0) as v
             from buckets b
             left join stats s on s.bucket = b.bucket
            order by b.bucket asc`,
          [atIso],
        );
        return sanitizeAlertMetricSnapshot({
          title: 'Nginx 5xx 错误数（每 5 分钟）',
          unit: '次',
          windowLabel: '近 1 小时',
          source: 'nginx-logs',
          points,
          threshold: rule?.threshold,
          criticalThreshold: rule?.criticalThreshold,
        });
      }
      case 'access-5xx-rate': {
        // 与规则同口径：每个 10 分钟桶内「单一方法·类别·状态码签名」的最高次数，不是全站 5xx 总数。
        const points = await queryDbPoints(
          pool,
          `with buckets as (
             select generate_series(
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 600) * 600) - interval '110 minutes',
               to_timestamp(floor(extract(epoch from $1::timestamptz) / 600) * 600),
               interval '10 minutes'
             ) as bucket
           ), per_signature as (
             select to_timestamp(floor(extract(epoch from received_at) / 600) * 600) as bucket,
                    count(*)::int as cnt
               from public.studio_observability_logs
              where received_at >= $1::timestamptz - interval '2 hours'
                and received_at <= $1::timestamptz
                and service = 'rdstudio-access'
                and severity_number >= 17
                and body ~ $2::text
              group by 1, regexp_match(body, $2::text)
           ), peak as (
             select bucket, max(cnt)::int as cnt from per_signature group by bucket
           )
           select b.bucket as t, coalesce(p.cnt, 0) as v
             from buckets b
             left join peak p on p.bucket = b.bucket
            order by b.bucket asc`,
          [atIso, ACCESS_LOG_5XX_BODY_PATTERN],
        );
        return sanitizeAlertMetricSnapshot({
          title: '访问日志 5xx · 单一签名最高次数（每 10 分钟）',
          unit: '次',
          windowLabel: '近 2 小时',
          source: 'access-logs',
          points,
          threshold: rule?.threshold,
          criticalThreshold: rule?.criticalThreshold,
        });
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export interface AlertMonitoringTarget {
  label: string;
  hash: string;
}

/**
 * Resolve the most useful live monitoring view for an alert notification card or drawer.
 * Maps Prometheus rules & custom strategies to auto-executing #signals/promql queries,
 * OTLP metrics to #signals/metrics, logs to #signals/logs, and domain alerts to their
 * dedicated live dashboards (never to the static #metrics definition accordion).
 */
export function resolveAlertMonitoringTarget(input: {
  alertKey: string;
  summary?: string;
  metricSnapshot?: AlertMetricSnapshot | null;
}): AlertMonitoringTarget | null {
  const snapshot = input.metricSnapshot ?? null;

  // 1. Direct PromQL expression carried on the snapshot (custom strategies, Prom rules, test card)
  const snapPromql = sanitizePromqlQuery(snapshot?.promql);
  if (snapPromql) {
    const minutes = snapQueryWindowMinutes(snapshot?.windowMinutes ?? 60);
    const params = new URLSearchParams({ query: snapPromql, minutes: String(minutes) });
    return { label: '查看指标趋势', hash: `signals/promql?${params.toString()}` };
  }

  const baseKey = String(input.alertKey ?? '').replace(/^t\.[^.]+\./, '');

  // 2. Built-in Prometheus host & collector rules (even when snapshot wasn't collected)
  const promSpec = ALERT_PROMQL_QUERIES[baseKey];
  if (promSpec) {
    const params = new URLSearchParams({
      query: promSpec.query,
      minutes: String(promSpec.windowMinutes),
    });
    return { label: '查看指标趋势', hash: `signals/promql?${params.toString()}` };
  }

  // 3. Dedicated rule-to-live-view routing
  switch (baseKey) {
    case 'metric-anomaly': {
      const metricName = sanitizeMetricName(snapshot?.metric ?? snapshot?.seriesLabel)
        || sanitizeMetricName(extractAnomalousMetricName(input.summary));
      if (metricName) {
        const params = new URLSearchParams({
          metric: metricName,
          minutes: String(snapQueryWindowMinutes(snapshot?.windowMinutes ?? 240)),
        });
        return { label: '查看指标趋势', hash: `signals/metrics?${params.toString()}` };
      }
      return { label: '查看指标趋势', hash: 'signals/metrics' };
    }
    case 'central-database': {
      const metricName = sanitizeMetricName(snapshot?.metric) || 'dobs.postgres.connections';
      const params = new URLSearchParams({ metric: metricName, minutes: '60' });
      return { label: '查看指标趋势', hash: `signals/metrics?${params.toString()}` };
    }
    case 'otlp-metrics-freshness':
      return { label: '查看指标趋势', hash: 'signals/metrics' };
    case 'nginx-5xx-log':
    case 'access-5xx-rate': {
      const params = new URLSearchParams({
        service: 'rdstudio-access',
        severity: '17',
        minutes: '60',
      });
      return { label: '查看 5xx 日志', hash: `signals/logs?${params.toString()}` };
    }
    case 'nginx-auth-abuse':
    case 'nginx-cc-or-rate-limit':
    case 'nginx-vuln-scan': {
      const params = new URLSearchParams({
        service: 'rdstudio-access',
        minutes: '60',
      });
      return { label: '查看访问日志', hash: `signals/logs?${params.toString()}` };
    }
    case 'host-ssh-bruteforce':
    case 'host-ssh-unexpected-login': {
      const params = new URLSearchParams({ minutes: '60' });
      return { label: '查看主机日志', hash: `signals/logs?${params.toString()}` };
    }
    case 'api-5xx-spike':
    case 'sso-infrastructure-failure':
    case 'process-unhandled-error':
    case 'service-crash-signature': {
      const params = new URLSearchParams({ severity: '17', minutes: '60' });
      return { label: '查看错误日志', hash: `signals/logs?${params.toString()}` };
    }
    case 'gateway-request-quality':
    case 'gateway-audit-freshness':
      return { label: '查看网关监控', hash: 'gateway' };
    case 'agent-model-target-degraded':
      return { label: '查看模型池', hash: 'gateway/model-pool' };
    case 'slo-error-budget-burn':
    case 'public-health':
    case 'external-health':
    case 'external-dns':
    case 'external-tls':
    case 'external-entry-asset':
      return { label: '查看 SLO 趋势', hash: 'service-levels' };
    case 'otlp-trace-freshness':
    case 'ai-run-degraded-rate':
    case 'ai-auth-or-quota':
    case 'deepseek-search-balance':
    case 'tool-failure-repeat':
      return { label: '查看链路追踪', hash: 'traces/runs' };
    case 'llm-token-budget':
    case 'llm-token-burst':
    case 'north-star-retention-d1':
    case 'north-star-first-success-rate':
      return { label: '查看运营指标', hash: 'operator-metrics' };
    case 'north-star-skill-hit-rate':
    case 'north-star-ai-human-consistency':
      return { label: '查看 Skill 闭环', hash: 'skill-loop' };
    case 'evolution-worker-health':
      return { label: '查看进化状态', hash: 'evolution' };
    case 'postgres-error-log':
      return { label: '查看数据库', hash: 'database' };
    case 'synthetic-login':
    case 'synthetic-ai-chat':
    case 'synthetic-tool-call':
      return { label: '查看拨测状态', hash: 'platform/probing' };
    default:
      break;
  }

  // 4. Custom PromQL strategy fallback when snapshot wasn't attached
  const stratMatch = /^strat-([^-]+)-/.exec(baseKey);
  if (stratMatch?.[1]) {
    const params = new URLSearchParams({ strategy: stratMatch[1] });
    return { label: '查看自定义策略', hash: `alerts/strategies?${params.toString()}` };
  }

  // 5. Generic snapshot metric fallback
  const snapMetric = sanitizeMetricName(snapshot?.metric);
  if (snapMetric) {
    const params = new URLSearchParams({
      metric: snapMetric,
      minutes: String(snapQueryWindowMinutes(snapshot?.windowMinutes ?? 240)),
    });
    return { label: '查看指标趋势', hash: `signals/metrics?${params.toString()}` };
  }
  if (snapshot && snapshot.points.length >= 2) {
    return { label: '查看指标趋势', hash: 'signals/metrics' };
  }
  return null;
}
