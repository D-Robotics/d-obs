/**
 * Prometheus 查询端口：平台内对 Prometheus HTTP API 的调用全部从这里发出。
 *
 * 调用方只描述「查什么」（即时/范围、PromQL、时间窗、超时），不感知地址拼接、请求头与
 * 响应体解析；每个调用方的失败语义（跳过本轮、回落本机采集、返回 502）仍由调用方自己决定。
 * 失败统一抛 {@link PrometheusQueryError}，携带 HTTP 状态与可解析时的响应体，
 * 供对外接口区分「查询语句不合法」与「上游不可用」。
 */

export type PrometheusFetch = typeof fetch;

export interface PrometheusQueryTarget {
  /** Prometheus 根地址（不含 /api/v1）；首尾空白与末尾斜杠会被去掉。 */
  baseUrl: string;
  fetchImpl?: PrometheusFetch;
  timeoutMs: number;
  /** 拒绝跟随重定向：对外暴露的查询入口应使用，避免请求被上游改写到其他目标。 */
  redirect?: 'error';
}

export type PrometheusQuery =
  | { kind: 'instant'; query: string; timeSec?: number }
  | { kind: 'range'; query: string; startSec: number; endSec: number; stepSeconds: number };

export type PrometheusQueryFailure =
  | 'prometheus_unreachable'
  | 'prometheus_query_failed'
  | 'prometheus_response_invalid';

export class PrometheusQueryError extends Error {
  constructor(
    readonly failure: PrometheusQueryFailure,
    /** 上游的 HTTP 状态；请求没有到达上游时为 null。 */
    readonly status: number | null,
    /** 失败响应可解析时的响应体。 */
    readonly payload: unknown = null,
  ) {
    super(failure);
    this.name = 'PrometheusQueryError';
  }
}

/** 响应体中与查询结果有关的部分，其余字段忽略。 */
export interface PrometheusQueryResponse {
  status?: string;
  errorType?: string;
  warnings?: unknown;
  data?: { resultType?: string; result?: unknown };
}

export interface PrometheusVectorSeries {
  labels: Record<string, string>;
  value?: [unknown, string];
}

export interface PrometheusMatrixSeries {
  labels: Record<string, string>;
  values?: Array<[number, string]>;
}

export function prometheusBaseUrl(raw: string | undefined): string {
  return String(raw ?? '').trim().replace(/\/+$/, '');
}

export async function queryPrometheus(
  target: PrometheusQueryTarget,
  query: PrometheusQuery,
): Promise<PrometheusQueryResponse> {
  const url = new URL(
    prometheusBaseUrl(target.baseUrl) + (query.kind === 'instant' ? '/api/v1/query' : '/api/v1/query_range'),
  );
  url.searchParams.set('query', query.query);
  if (query.kind === 'instant') {
    if (query.timeSec !== undefined) url.searchParams.set('time', String(query.timeSec));
  } else {
    url.searchParams.set('start', String(query.startSec));
    url.searchParams.set('end', String(query.endSec));
    url.searchParams.set('step', String(query.stepSeconds));
  }
  const request: RequestInit = { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(target.timeoutMs) };
  if (target.redirect) request.redirect = target.redirect;
  let response: Response;
  try {
    response = await (target.fetchImpl ?? fetch)(url, request);
  } catch {
    throw new PrometheusQueryError('prometheus_unreachable', null);
  }
  const payload = (await response.json().catch(() => null)) as PrometheusQueryResponse | null;
  if (!response.ok) throw new PrometheusQueryError('prometheus_query_failed', response.status, payload);
  if (!payload || typeof payload !== 'object') {
    throw new PrometheusQueryError('prometheus_response_invalid', response.status, null);
  }
  return payload;
}

function resultSeries<T extends { labels: Record<string, string> }>(
  payload: PrometheusQueryResponse,
  pick: (row: Record<string, unknown>) => T,
): T[] {
  const result = payload.data?.result;
  if (result === undefined || result === null) return [];
  if (!Array.isArray(result)) throw new PrometheusQueryError('prometheus_response_invalid', null);
  return result.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new PrometheusQueryError('prometheus_response_invalid', null);
    }
    const labels = row.metric;
    return pick({ ...row, labels: labels && typeof labels === 'object' && !Array.isArray(labels) ? labels : {} });
  });
}

function labelsOf(row: Record<string, unknown>): Record<string, string> {
  return (row.labels as Record<string, string> | undefined) ?? {};
}

/** 即时查询的全部序列；结果缺省时为空数组，形状不符时抛 prometheus_response_invalid。 */
export function prometheusVectorSeries(payload: PrometheusQueryResponse): PrometheusVectorSeries[] {
  return resultSeries(payload, (row) => ({ labels: labelsOf(row), value: row.value as [unknown, string] | undefined }));
}

/** 范围查询的全部序列；结果缺省时为空数组，形状不符时抛 prometheus_response_invalid。 */
export function prometheusMatrixSeries(payload: PrometheusQueryResponse): PrometheusMatrixSeries[] {
  return resultSeries(payload, (row) => ({ labels: labelsOf(row), values: row.values as Array<[number, string]> | undefined }));
}
