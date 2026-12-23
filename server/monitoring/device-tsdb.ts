/**
 * 边缘设备指标的时序库接入（VictoriaMetrics / Prometheus 兼容）。
 *
 * 设备样本的历史从 PostgreSQL 单表 jsonb 解耦出来，写进开源 TSDB：Grafana / PromQL
 * 可原生查询，长周期保留与降采样交给 TSDB；PostgreSQL 继续保存设备注册、命令与
 * 最近样本（未配置时行为与之前完全一致，样本只落 PostgreSQL）。
 *
 * 配置（均为可选）：
 *   RDK_DEVICE_TSDB_URL         单机版基地址，如 http://127.0.0.1:8428（写入/查询共用）
 *   RDK_DEVICE_TSDB_WRITE_URL   写入地址覆盖（集群：http://127.0.0.1:8480/insert/0/api/v1/import）
 *   RDK_DEVICE_TSDB_QUERY_URL   查询基地址覆盖（集群：http://127.0.0.1:8481/select/0/prometheus）
 *   RDK_DEVICE_TSDB_TIMEOUT_MS  单次请求超时，默认 3000（200-30000）
 *   RDK_DEVICE_TSDB_DISABLED    设为 1 时完全关闭
 *
 * 写入走 VictoriaMetrics JSON lines import API（/api/v1/import），按 series 聚合同一
 * 心跳内的全部样本，一次请求发完。每条 series：
 *   __name__=rdk_device_<sanitized key>  metric=<原始指标键>
 *   device=<设备 ID>  tenant=… model=… firmware=… agent_version=…
 * 查询走 /api/v1/query_range（PromQL 标签选择器 {device="…"}），把返回的多条 series
 * 按时间戳合并回设备样本宽表；查不到、未配置或失败时由调用方回退 PostgreSQL。
 */

/** 与 device-registry 的 DeviceSamplePoint 结构一致；在此本地声明，避免 registry ↔ tsdb 循环依赖。 */
export type DeviceTsdbSamplePoint = { ts: number; metrics: Record<string, number> };

export const DEVICE_TSDB_METRIC_PREFIX = 'rdk_device_';
export const DEVICE_TSDB_META_LABEL = 'metric';

export type DeviceTsdbConfig = {
  writeUrl: string;
  queryUrl: string;
  timeoutMs: number;
};

export type DeviceTsdbWriteMeta = {
  deviceId: string;
  tenantId?: string;
  model?: string;
  firmware?: string;
  agentVersion?: string;
};

export type DeviceTsdbSample = { ts: number; metrics: Record<string, number> };

type FetchLike = typeof fetch;

function cleanText(value: unknown, max = 200): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

export function deviceTsdbConfig(env: NodeJS.ProcessEnv = process.env): DeviceTsdbConfig | null {
  if (cleanText(env.RDK_DEVICE_TSDB_DISABLED) === '1') return null;
  const base = cleanText(env.RDK_DEVICE_TSDB_URL).replace(/\/+$/, '');
  const writeOverride = cleanText(env.RDK_DEVICE_TSDB_WRITE_URL);
  const queryOverride = cleanText(env.RDK_DEVICE_TSDB_QUERY_URL).replace(/\/+$/, '');
  const writeUrl = writeOverride || (base ? `${base}/api/v1/import` : '');
  const queryUrl = queryOverride || base;
  if (!writeUrl || !queryUrl) return null;
  const rawTimeout = Number(env.RDK_DEVICE_TSDB_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 200
    ? Math.min(30000, Math.floor(rawTimeout))
    : 3000;
  return { writeUrl, queryUrl, timeoutMs };
}

/** 指标键 → Prometheus 指标名（非法字符转下划线，前缀 rdk_device_）。 */
export function deviceTsdbMetricName(key: string): string {
  const safe = String(key)
    .replace(/[^a-zA-Z0-9_:]/g, '_')
    .replace(/^[^a-zA-Z_:]+/, '')
    .slice(0, 120);
  return `${DEVICE_TSDB_METRIC_PREFIX}${safe || 'unknown'}`;
}

/** PromQL 字符串标签值转义（设备 ID 实际只允许 [a-z0-9._-]，仍按最严处理）。 */
export function escapePromqlLabelValue(value: string): string {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
}

/** 按 series 聚合样本，生成 VictoriaMetrics JSON lines import 请求体；无有效样本返回空串。 */
export function buildDeviceTsdbImportPayload(samples: DeviceTsdbSample[], meta: DeviceTsdbWriteMeta): string {
  const deviceId = cleanText(meta.deviceId, 64);
  if (!deviceId) return '';
  const baseLabels: Record<string, string> = { device: deviceId };
  if (cleanText(meta.tenantId)) baseLabels.tenant = cleanText(meta.tenantId, 40);
  if (cleanText(meta.model)) baseLabels.model = cleanText(meta.model, 80);
  if (cleanText(meta.firmware)) baseLabels.firmware = cleanText(meta.firmware, 80);
  if (cleanText(meta.agentVersion)) baseLabels.agent_version = cleanText(meta.agentVersion, 40);
  const series = new Map<string, { metric: Record<string, string>; values: number[]; timestamps: number[] }>();
  for (const sample of samples ?? []) {
    const ts = Math.trunc(Number(sample?.ts));
    if (!Number.isFinite(ts) || !sample?.metrics) continue;
    for (const [key, raw] of Object.entries(sample.metrics)) {
      const value = Number(raw);
      if (!Number.isFinite(value)) continue;
      const originalKey = cleanText(key, 64);
      if (!originalKey) continue;
      let entry = series.get(originalKey);
      if (!entry) {
        entry = {
          metric: {
            __name__: deviceTsdbMetricName(originalKey),
            [DEVICE_TSDB_META_LABEL]: originalKey,
            ...baseLabels,
          },
          values: [],
          timestamps: [],
        };
        series.set(originalKey, entry);
      }
      entry.values.push(value);
      entry.timestamps.push(ts);
    }
  }
  if (!series.size) return '';
  return `${[...series.values()].map((entry) => JSON.stringify(entry)).join('\n')}\n`;
}

/** 把一批心跳样本写进时序库；未配置返回 0，HTTP 非 2xx 抛错（调用方按 best-effort 处理）。 */
export async function writeDeviceSamplesToTsdb(
  samples: DeviceTsdbSample[],
  meta: DeviceTsdbWriteMeta,
  options: { env?: NodeJS.ProcessEnv; fetch?: FetchLike } = {},
): Promise<number> {
  const config = deviceTsdbConfig(options.env ?? process.env);
  if (!config || !samples?.length) return 0;
  const body = buildDeviceTsdbImportPayload(samples, meta);
  if (!body) return 0;
  const fetchImpl = options.fetch ?? fetch;
  const response = await fetchImpl(config.writeUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/stream+json' },
    body,
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!response.ok) throw new Error(`device_tsdb_import_failed:${response.status}`);
  return samples.length;
}

/**
 * 时序库宽表查询：优先 `/api/v1/export` 取原始样本点（保留真实采样间隔），
 * 避免 query_range 的 step 前值填充把 5s 心跳铺成 1s 网格、掩盖心跳缺口。
 * 原始值总量超过阈值时退回 `query_range`（按 step 聚合，长周期图表足够）。
 * 未配置 / 无数据时返回 null，由调用方回退 PostgreSQL；网络或响应异常抛错，同样回退。
 */
export async function queryDeviceSamplesFromTsdb(
  deviceId: string,
  options: { fromMs: number; toMs: number; maxPoints?: number; tenantId?: string },
  deps: { env?: NodeJS.ProcessEnv; fetch?: FetchLike } = {},
): Promise<DeviceTsdbSamplePoint[] | null> {
  const config = deviceTsdbConfig(deps.env ?? process.env);
  const id = cleanText(deviceId, 64);
  if (!config || !id) return null;
  const fromMs = Math.trunc(Math.min(options.fromMs, options.toMs));
  const toMs = Math.trunc(Math.max(options.fromMs, options.toMs));
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return null;
  const maxPoints = Math.max(20, Math.min(500, Math.floor(options.maxPoints ?? 240)));
  const matchers = [`device="${escapePromqlLabelValue(id)}"`];
  const tenantId = cleanText(options.tenantId, 40);
  if (tenantId) matchers.push(`tenant="${escapePromqlLabelValue(tenantId)}"`);
  const selector = `{${matchers.join(',')}}`;
  const fetchImpl = deps.fetch ?? fetch;

  // 1) 原始点导出路径：先估总量（全部 series 的样本值个数），小窗口直接导出
  try {
    const count = await fetchDeviceSeriesValueCount(config, selector, fromMs, toMs, fetchImpl);
    if (count !== null && count <= TSDB_EXPORT_MAX_VALUES) {
      const exported = await fetchDeviceSamplesExport(config, selector, fromMs, toMs, maxPoints, fetchImpl);
      if (exported) return exported;
    }
  } catch {
    // 导出路径失败时继续走 query_range 兼容路径
  }

  // 2) 兼容路径：query_range（step 聚合）
  const stepSeconds = Math.max(1, Math.ceil((toMs - fromMs) / maxPoints / 1000));
  const url = new URL(`${config.queryUrl}/api/v1/query_range`);
  url.searchParams.set('query', selector);
  url.searchParams.set('start', String(Math.floor(fromMs / 1000)));
  url.searchParams.set('end', String(Math.ceil(toMs / 1000)));
  url.searchParams.set('step', `${stepSeconds}s`);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(config.timeoutMs) });
  if (!response.ok) throw new Error(`device_tsdb_query_failed:${response.status}`);
  const payload = (await response.json()) as {
    status?: string;
    data?: { result?: Array<{ metric?: Record<string, string>; values?: Array<[number, string]> }> };
  };
  if (payload?.status !== 'success') throw new Error('device_tsdb_query_failed');
  const rows = new Map<number, Record<string, number>>();
  for (const series of payload.data?.result ?? []) {
    const key = series.metric?.[DEVICE_TSDB_META_LABEL];
    if (!key || !/^[a-zA-Z_][a-zA-Z0-9_.]{0,63}$/.test(key)) continue;
    for (const point of series.values ?? []) {
      const tsSec = Number(point?.[0]);
      const value = Number(point?.[1]);
      if (!Number.isFinite(tsSec) || !Number.isFinite(value)) continue;
      const ts = Math.round(tsSec * 1000);
      if (ts < fromMs - 1000 || ts > toMs + 1000) continue;
      let row = rows.get(ts);
      if (!row) {
        row = {};
        rows.set(ts, row);
      }
      row[key] = value;
    }
  }
  if (!rows.size) return null;
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ts, metrics]) => ({ ts, metrics }));
}

/** 导出原始点的总量上限（值个数；约 6000 行 × 32 指标）。超过则走 query_range 聚合。 */
export const TSDB_EXPORT_MAX_VALUES = 200_000;

async function fetchDeviceSeriesValueCount(
  config: { queryUrl: string; timeoutMs: number },
  selector: string,
  fromMs: number,
  toMs: number,
  fetchImpl: FetchLike,
): Promise<number | null> {
  const rangeSeconds = Math.max(1, Math.ceil((toMs - fromMs) / 1000));
  const url = new URL(`${config.queryUrl}/api/v1/query`);
  url.searchParams.set('query', `sum(count_over_time(${selector}[${rangeSeconds}s]))`);
  url.searchParams.set('time', String(Math.ceil(toMs / 1000)));
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(config.timeoutMs) });
  if (!response.ok) return null;
  const payload = (await response.json()) as {
    status?: string;
    data?: { result?: Array<{ value?: [number, string] }> };
  };
  if (payload?.status !== 'success') return null;
  const count = Number(payload.data?.result?.[0]?.value?.[1]);
  return Number.isFinite(count) ? count : null;
}

async function fetchDeviceSamplesExport(
  config: { queryUrl: string; timeoutMs: number },
  selector: string,
  fromMs: number,
  toMs: number,
  maxPoints: number,
  fetchImpl: FetchLike,
): Promise<DeviceTsdbSamplePoint[] | null> {
  const url = new URL(`${config.queryUrl}/api/v1/export`);
  url.searchParams.set('match[]', selector);
  url.searchParams.set('start', String(Math.floor(fromMs / 1000)));
  url.searchParams.set('end', String(Math.ceil(toMs / 1000)));
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(config.timeoutMs) });
  if (!response.ok) return null;
  const text = await response.text();
  const rows = new Map<number, Record<string, number>>();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let series: { metric?: Record<string, string>; values?: unknown[]; timestamps?: unknown[] };
    try {
      series = JSON.parse(trimmed) as { metric?: Record<string, string>; values?: unknown[]; timestamps?: unknown[] };
    } catch {
      continue;
    }
    const key = series.metric?.[DEVICE_TSDB_META_LABEL];
    if (!key || !/^[a-zA-Z_][a-zA-Z0-9_.]{0,63}$/.test(key)) continue;
    const times = Array.isArray(series.timestamps) ? series.timestamps : [];
    const values = Array.isArray(series.values) ? series.values : [];
    const len = Math.min(times.length, values.length);
    for (let i = 0; i < len; i++) {
      const ts = Number(times[i]);
      const value = Number(values[i]);
      if (!Number.isFinite(ts) || !Number.isFinite(value)) continue;
      if (ts < fromMs - 1000 || ts > toMs + 1000) continue;
      let row = rows.get(ts);
      if (!row) {
        row = {};
        rows.set(ts, row);
      }
      row[key] = value;
    }
  }
  if (!rows.size) return null;
  const entries = [...rows.entries()].sort((a, b) => a[0] - b[0]);
  if (entries.length <= maxPoints) {
    return entries.map(([ts, metrics]) => ({ ts, metrics }));
  }
  // 行数超过 maxPoints：按时间桶均值聚合，只输出有真实样本的桶（不前值填充空桶）
  const bucketMs = Math.max(1, Math.ceil((toMs - fromMs) / maxPoints));
  const buckets = new Map<number, Map<string, { sum: number; count: number }>>();
  for (const [ts, metrics] of entries) {
    const bucket = Math.floor(ts / bucketMs) * bucketMs;
    let acc = buckets.get(bucket);
    if (!acc) {
      acc = new Map();
      buckets.set(bucket, acc);
    }
    for (const [key, value] of Object.entries(metrics)) {
      const item = acc.get(key) ?? { sum: 0, count: 0 };
      item.sum += value;
      item.count += 1;
      acc.set(key, item);
    }
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ts, acc]) => {
      const metrics: Record<string, number> = {};
      for (const [key, item] of acc) {
        metrics[key] = item.count ? Math.round((item.sum / item.count) * 1e6) / 1e6 : 0;
      }
      return { ts, metrics };
    });
}
