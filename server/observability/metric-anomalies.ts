/**
 * 指标统计异常检测 v2：对每条序列取"末尾点 vs 稳健基线"的鲁棒 z 分数。
 * 基线用中位数 + MAD（1.4826 标准化），MAD 为 0 时回退到标准差以保留常值/稀疏序列语义；
 * 可选「末尾连续 N 点确认」与「最小绝对变化」，过滤单分钟采样残缺和低基数抖动。
 * 纯函数、即时计算（无状态、无模型）——适合作为第一层粗筛，命中后再人工下钻。
 */

export type SeriesPoints = {
  metric: string;
  labels: Record<string, string>;
  points: Array<{ ts: number; value: number }>;
};

export type SeriesAnomaly = {
  metric: string;
  labels: Record<string, string>;
  value: number;
  baseline: number;
  deviation: number;
  score: number;
  ts: number;
  sampleSize: number;
};

export type AnomalyDetectOptions = {
  /** 稳健 z-score 阈值，默认 3.5（粗筛宁缺勿滥） */
  threshold?: number;
  /** 基线至少需要的点数，默认 10 */
  minBaseline?: number;
  /** 末尾连续多少个点同时偏离才判定异常，默认 1；存储扫描默认 2 */
  minConsecutive?: number;
  /** 最小绝对变化量，默认 0；低基数序列可显式启用以过滤微小抖动 */
  minAbsoluteChange?: number;
};

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function stdDev(values: number[], avg: number): number {
  if (values.length < 2) return 0;
  const variance = values.reduce((sum, value) => sum + (value - avg) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

/** 稳健离散度：MAD × 1.4826；MAD 为 0（常值/稀疏序列）时回退到标准差。 */
function robustDeviation(values: number[], center: number): number {
  const mad = median(values.map((value) => Math.abs(value - center))) * 1.4826;
  if (mad > 0) return mad;
  return stdDev(values, mean(values));
}

export function detectSeriesAnomalies(series: SeriesPoints[], options: AnomalyDetectOptions = {}): SeriesAnomaly[] {
  const threshold = Number.isFinite(options.threshold) && options.threshold! > 0 ? options.threshold! : 3.5;
  const minBaseline = Number.isFinite(options.minBaseline) && options.minBaseline! >= 2 ? options.minBaseline! : 10;
  const minConsecutive = Number.isFinite(options.minConsecutive) && options.minConsecutive! >= 1
    ? Math.min(10, Math.floor(options.minConsecutive!))
    : 1;
  const minAbsoluteChange = Number.isFinite(options.minAbsoluteChange) && options.minAbsoluteChange! > 0
    ? options.minAbsoluteChange!
    : 0;
  const anomalies: SeriesAnomaly[] = [];
  for (const item of series) {
    const points = [...(item.points ?? [])].filter((point) => Number.isFinite(point.value)).sort((a, b) => a.ts - b.ts);
    if (points.length < minBaseline + minConsecutive) continue;
    const tail = points.slice(-minConsecutive);
    const baselinePoints = points.slice(0, -minConsecutive).map((point) => point.value);
    const center = median(baselinePoints);
    const deviation = robustDeviation(baselinePoints, center);
    if (!(deviation > 0)) continue;
    let score = Number.POSITIVE_INFINITY;
    let anomalous = true;
    for (const point of tail) {
      const delta = Math.abs(point.value - center);
      if (delta < minAbsoluteChange) {
        anomalous = false;
        break;
      }
      const pointScore = delta / deviation;
      if (pointScore < threshold) {
        anomalous = false;
        break;
      }
      if (pointScore < score) score = pointScore;
    }
    if (!anomalous) continue;
    const last = tail[tail.length - 1]!;
    anomalies.push({
      metric: item.metric,
      labels: item.labels ?? {},
      value: last.value,
      baseline: Math.round(center * 1000) / 1000,
      deviation: Math.round(deviation * 1000) / 1000,
      score: Math.round(score * 100) / 100,
      ts: last.ts,
      sampleSize: baselinePoints.length,
    });
  }
  return anomalies.sort((a, b) => b.score - a.score);
}

// ===== 带存储的扫描（供告警 worker / anomalies 路由 / 事故关联共用） =====

import { queryMetricRanges, queryMetricSeries } from './ai-ecosystem-metrics-store.js';

export type ScanMetricAnomaliesOptions = {
  windowMinutes: number;
  /** z 阈值；缺省 3.5 */
  threshold?: number;
  /** 扫描样本数最多的前 N 个指标，默认 20 */
  metricsLimit?: number;
  maxPoints?: number;
  /** 末尾连续确认点数，默认 2（过滤单分钟采样残缺导致的假尖峰/假骤降） */
  minConsecutive?: number;
  /** 最小绝对变化量，默认 0 */
  minAbsoluteChange?: number;
  /** 序列在窗口内的最小桶覆盖率，默认 0.25；更稀疏的序列由新鲜度规则负责，不做统计异常判断 */
  minCoverageRatio?: number;
};

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * 稀疏/陈旧序列门槛：统计异常只对「覆盖窗口足够密 + 末点仍然新鲜」的序列生效。
 * 样本稀疏时（如每 16 分钟才上报一次，却与数小时前的基线比较）置信度不足，
 * 数据断供应由指标新鲜度规则发现，不应被当作数值异常。
 */
export function isSeriesEligibleForScan(
  points: readonly { ts: number }[],
  options: { toMs: number; fromMs: number; bucketMs: number; minCoverageRatio?: number },
): boolean {
  const bucketMs = Math.max(1, Math.round(options.bucketMs));
  const windowMs = Math.max(1, options.toMs - options.fromMs);
  const expectedBuckets = Math.max(1, Math.ceil(windowMs / bucketMs));
  const minCoverage = Number.isFinite(options.minCoverageRatio) && options.minCoverageRatio! > 0
    ? options.minCoverageRatio!
    : 0.25;
  if (points.length < 2 || points.length / expectedBuckets < minCoverage) return false;
  const sortedTs = points.map((point) => point.ts).filter((ts) => Number.isFinite(ts)).sort((a, b) => a - b);
  if (sortedTs.length < 2) return false;
  const lastTs = sortedTs[sortedTs.length - 1]!;
  const gaps: number[] = [];
  for (let index = 1; index < sortedTs.length; index += 1) gaps.push(sortedTs[index]! - sortedTs[index - 1]!);
  const medianGap = medianOf(gaps);
  // 上报间隔必须接近扫描分辨率（不超过 3 个桶），否则稀疏累计计数与旧基线不可比。
  if (medianGap > bucketMs * 3) return false;
  // 未在扫描窗口内上报（末点过期）的序列交给新鲜度规则；正常序列允许最多 2.5 个自身周期或 2 个桶的延迟。
  return options.toMs - lastTs <= Math.max(medianGap * 2.5, bucketMs * 2);
}

/** 扫描落库指标窗口内异常，按 z 分数降序。存储不可用时抛错由调用方决定降级。 */
export async function scanRecentMetricAnomalies(options: ScanMetricAnomaliesOptions): Promise<SeriesAnomaly[]> {
  const metricsLimit = options.metricsLimit ?? 20;
  const maxPoints = options.maxPoints ?? 120;
  const seriesList = await queryMetricSeries({ limit: 500 });
  const byMetric = new Map<string, number>();
  for (const row of seriesList) byMetric.set(row.metric, (byMetric.get(row.metric) ?? 0) + 1);
  const metrics = [...byMetric.entries()].sort((a, b) => b[1] - a[1]).slice(0, metricsLimit).map(([metric]) => metric);
  if (!metrics.length) return [];
  const to = Date.now();
  const from = to - options.windowMinutes * 60_000;
  const perMetric = await Promise.all(
    metrics.map((metric) =>
      queryMetricRanges({ metric, fromMs: from, toMs: to, maxPoints }).catch(() => []),
    ),
  );
  const bucketMsDefault = Math.ceil((to - from) / maxPoints);
  const candidates: Array<{ metric: string; labels: Record<string, string>; points: Array<{ ts: number; value: number }> }> = [];
  perMetric.forEach((ranges, index) => {
    for (const raw of ranges as Array<{ labels?: unknown; points?: Array<{ ts: number; value: number }>; bucketMs?: number }>) {
      const points = raw.points ?? [];
      const bucketMs = Number.isFinite(raw.bucketMs) && Number(raw.bucketMs) > 0
        ? Number(raw.bucketMs)
        : bucketMsDefault;
      if (!isSeriesEligibleForScan(points, { fromMs: from, toMs: to, bucketMs, minCoverageRatio: options.minCoverageRatio })) {
        continue;
      }
      candidates.push({ metric: metrics[index]!, labels: (raw.labels ?? {}) as Record<string, string>, points });
    }
  });
  return detectSeriesAnomalies(
    candidates,
    { threshold: options.threshold, minConsecutive: options.minConsecutive ?? 2, minAbsoluteChange: options.minAbsoluteChange },
  );
}
