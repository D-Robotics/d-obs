/**
 * 访问日志 5xx 速率规则（access-5xx-rate）：从已入库的公网访问日志统计 5xx。
 *
 * 数据源是中心库里已经入库的访问日志（public.studio_observability_logs，
 * service = 'rdstudio-access'），不读取本机 Nginx access.log 文件，因此与 nginx-5xx-log
 * 相互独立：后者依赖 worker 所在主机上的日志文件、尾部读取与时间戳解析，任一环节失效
 * 都只会得到「0 次」；本规则只依赖日志入库链路与中心库。
 *
 * 口径：入库访问日志的 body 不含请求路径，可用的最细粒度是「方法 · 类别 · 状态码」签名
 * （如 POST api 503）。阈值按单个签名在窗口内的次数判定，既不是按接口路径，也不是全站 5xx 总数。
 *
 * 窗口：按入库时间（received_at）以整分钟对齐，统计截至最近一个完整分钟的 N 个整分钟。
 * SQL 只在库内按「整分钟 × 是否错误级 × 签名」分组并限行；聚合是纯函数
 * （aggregateAccessLog5xxRate），单元测试、集成测试与 worker 使用同一份聚合逻辑。
 * 摘要固定给出最高签名及其次数、窗口内检查的访问日志行数（样本量），使规则失明可被诊断。
 */
import { ALERT_RULE_DEFINITIONS, type AlertConfig } from './alert-config.js';
import { formatBeijingTimestamp } from './alert-time-format.js';
import { ACCESS_LOG_5XX_BODY_PATTERN } from '../observability/ai-ecosystem-logs-store.js';
import { sanitizeOpsSummary } from './ops-event-store.js';
import type { AlertObservation, AlertSeverity } from './studio-alert-state.js';

export const ACCESS_LOG_5XX_RATE_RULE_KEY = 'access-5xx-rate' as const;
/** 入库公网访问日志的 service 名，由 tools/d-obs-log-bridge.mjs 写入。 */
export const ACCESS_LOG_SERVICE = 'rdstudio-access';
/** OTLP severity_number ≥ 17 即 ERROR 及以上；访问日志的 5xx 记录由采集桥按此级别写入。 */
export const ACCESS_LOG_ERROR_SEVERITY = 17;
/** 分钟 × 签名 分组数的返回上限；正常流量远低于此值，达到上限时摘要会注明计数可能偏低。 */
export const ACCESS_LOG_5XX_RATE_GROUP_LIMIT = 2_000;

export const ACCESS_LOG_5XX_RATE_TITLE = '访问日志 5xx 速率异常';
export const ACCESS_LOG_5XX_RATE_FAILURE_TITLE = '访问日志 5xx 速率巡检失败';

/**
 * 窗口内的访问日志按「整分钟 × 是否错误级 × 签名」分组计数。
 * - 时间范围限定在 received_at 索引上：$1 为窗口终点（不含），$2 为窗口分钟数；
 * - $3 为 5xx 访问记录的 body 模式，三个捕获组依次是方法、类别、状态码；
 * - 5xx 记录（错误级且 body 匹配模式）带签名字段，其余行的签名字段为 null；
 * - 按行数降序限行，分组数达到上限时聚合结果标记 truncated。
 */
export const ACCESS_LOG_5XX_RATE_OBSERVATION_QUERY = `
  select
    floor(extract(epoch from received_at) / 60)::bigint * 60000 as received_ms,
    severity_number >= ${ACCESS_LOG_ERROR_SEVERITY} as error_level,
    case when severity_number >= ${ACCESS_LOG_ERROR_SEVERITY}
         then (regexp_match(body, $3::text))[1] end as method,
    case when severity_number >= ${ACCESS_LOG_ERROR_SEVERITY}
         then (regexp_match(body, $3::text))[2] end as category,
    case when severity_number >= ${ACCESS_LOG_ERROR_SEVERITY}
         then (regexp_match(body, $3::text))[3] end as status,
    count(*)::int as line_count
  from public.studio_observability_logs
  where received_at >= $1::timestamptz - make_interval(mins => $2::int)
    and received_at < $1::timestamptz
    and service = '${ACCESS_LOG_SERVICE}'
  group by 1, 2, 3, 4, 5
  order by line_count desc, received_ms asc
  limit ${ACCESS_LOG_5XX_RATE_GROUP_LIMIT}`;

export type AccessLog5xxRatePool = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

export interface AccessLog5xxRateWindow {
  /** 窗口起点（含），epoch 毫秒，整分钟对齐。 */
  startMs: number;
  /** 窗口终点（不含），epoch 毫秒，整分钟对齐。 */
  endMs: number;
}

export interface AccessLog5xxSignatureCount {
  method: string;
  category: string;
  status: string;
  /** 展示用签名，如「POST api 503」。 */
  signature: string;
  /** 窗口内该签名的 5xx 次数。 */
  count: number;
  /** 该签名在窗口内单个整分钟内的最高次数。 */
  peakPerMinute: number;
}

/**
 * {@link ACCESS_LOG_5XX_RATE_OBSERVATION_QUERY} 的输出行，列名即 SQL 别名：
 * received_ms（整分钟起点的 epoch 毫秒；pg 驱动把 bigint 以字符串返回）、error_level（boolean）、
 * method / category / status（仅 5xx 访问记录有值，其余为 null）、line_count（该组的行数）。
 */
export type AccessLog5xxRateRow = Readonly<Record<string, unknown>>;

export interface AccessLog5xxRateAggregate {
  startMs: number;
  endMs: number;
  /** 窗口内检查的访问日志行数（全部状态码），即样本量。 */
  sampleSize: number;
  /** 其中错误级（severity_number ≥ 17）的行数。 */
  errorLines: number;
  /** 错误级但不符合 5xx 访问记录格式的行数；持续大于 0 说明日志格式或来源发生了变化。 */
  unparsedErrorLines: number;
  /** 全部签名的 5xx 次数之和。 */
  fiveXxTotal: number;
  /** 按次数降序。 */
  signatures: AccessLog5xxSignatureCount[];
  top: AccessLog5xxSignatureCount | null;
  /** SQL 分组结果达到返回上限，计数可能偏低。 */
  truncated: boolean;
}

/** 以最近一个完整分钟为终点（不含）的整分钟窗口；配置值非法时回落到 10 分钟。 */
export function accessLog5xxRateWindow(nowMs: number, windowMinutes: number): AccessLog5xxRateWindow {
  const minutes = Math.max(1, Math.min(1_440, Math.floor(Number(windowMinutes) || 10)));
  const endMs = Math.floor(nowMs / 60_000) * 60_000;
  return { startMs: endMs - minutes * 60_000, endMs };
}

export function accessLog5xxRateWindowMinutes(window: AccessLog5xxRateWindow): number {
  return Math.max(1, Math.round((window.endMs - window.startMs) / 60_000));
}

function lineCount(value: unknown): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function signaturePart(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/**
 * 纯聚合：输入是 {@link ACCESS_LOG_5XX_RATE_OBSERVATION_QUERY} 的分组行（或与之同形的测试数据），
 * 只统计落在窗口内的整分钟分组。窗口外的分钟、非正数行数一律不计。
 */
export function aggregateAccessLog5xxRate(
  rows: readonly AccessLog5xxRateRow[],
  window: AccessLog5xxRateWindow,
): AccessLog5xxRateAggregate {
  const aggregate: AccessLog5xxRateAggregate = {
    startMs: window.startMs,
    endMs: window.endMs,
    sampleSize: 0,
    errorLines: 0,
    unparsedErrorLines: 0,
    fiveXxTotal: 0,
    signatures: [],
    top: null,
    truncated: rows.length >= ACCESS_LOG_5XX_RATE_GROUP_LIMIT,
  };
  const bySignature = new Map<string, AccessLog5xxSignatureCount>();
  for (const row of rows) {
    const count = lineCount(row.line_count);
    const receivedMs = Number(row.received_ms);
    // bigint 经 pg 驱动返回字符串，因此统一经 Number 转换。
    if (
      count === 0 ||
      !Number.isSafeInteger(receivedMs) ||
      receivedMs < window.startMs ||
      receivedMs >= window.endMs
    ) {
      continue;
    }
    aggregate.sampleSize += count;
    if (row.error_level !== true) continue;
    aggregate.errorLines += count;
    const method = signaturePart(row.method, 16);
    const category = signaturePart(row.category, 16);
    const status = signaturePart(row.status, 3);
    if (!method || !category || !/^5\d{2}$/.test(status)) {
      aggregate.unparsedErrorLines += count;
      continue;
    }
    const signature = `${method} ${category} ${status}`;
    const entry = bySignature.get(signature);
    if (entry) {
      entry.count += count;
      entry.peakPerMinute = Math.max(entry.peakPerMinute, count);
    } else {
      bySignature.set(signature, { method, category, status, signature, count, peakPerMinute: count });
    }
  }
  aggregate.signatures = [...bySignature.values()].sort(
    (left, right) => right.count - left.count || left.signature.localeCompare(right.signature),
  );
  aggregate.top = aggregate.signatures[0] ?? null;
  aggregate.fiveXxTotal = aggregate.signatures.reduce((total, item) => total + item.count, 0);
  return aggregate;
}

function ruleSeverity(config: AlertConfig, value: number): AlertSeverity {
  return value >= config.rules[ACCESS_LOG_5XX_RATE_RULE_KEY].criticalThreshold ? 'critical' : 'warning';
}

function ruleObservation(
  config: AlertConfig,
  input: Omit<AlertObservation, 'openAfter' | 'resolveAfter' | 'enabled'>,
): AlertObservation {
  const rule = config.rules[ACCESS_LOG_5XX_RATE_RULE_KEY];
  return {
    ...input,
    enabled: rule.enabled,
    openAfter: rule.openAfter,
    resolveAfter: rule.resolveAfter,
  };
}

function disabledObservation(config: AlertConfig): AlertObservation {
  const definition = ALERT_RULE_DEFINITIONS.find((item) => item.key === ACCESS_LOG_5XX_RATE_RULE_KEY);
  return ruleObservation(config, {
    key: ACCESS_LOG_5XX_RATE_RULE_KEY,
    title: definition?.title ?? ACCESS_LOG_5XX_RATE_RULE_KEY,
    severity: 'warning',
    unhealthy: false,
    summary: '规则已停用',
  });
}

function windowLabel(window: AccessLog5xxRateWindow): string {
  return `最近 ${accessLog5xxRateWindowMinutes(window)} 个整分钟（截至 ${formatBeijingTimestamp(
    new Date(window.endMs).toISOString(),
  )}）`;
}

/** 摘要固定包含：窗口、5xx 总数、最高签名及其次数、阈值、样本量（窗口内检查的访问日志行数）。 */
export function describeAccessLog5xxRate(
  aggregate: AccessLog5xxRateAggregate,
  rule: AlertConfig['rules'][typeof ACCESS_LOG_5XX_RATE_RULE_KEY],
): string {
  const parts = [`${windowLabel(aggregate)}入库访问日志 5xx 共 ${aggregate.fiveXxTotal} 次`];
  if (aggregate.top) {
    parts.push(
      `，最高签名 ${aggregate.top.signature} 为 ${aggregate.top.count} 次（单分钟峰值 ${aggregate.top.peakPerMinute} 次）`,
    );
  }
  parts.push(`；阈值 ≥${rule.threshold} / 严重 ≥${rule.criticalThreshold}`);
  parts.push(
    `；窗口内共检查访问日志 ${aggregate.sampleSize} 行，其中错误级 ${aggregate.errorLines} 行`,
  );
  if (aggregate.unparsedErrorLines > 0) {
    parts.push(`，另有 ${aggregate.unparsedErrorLines} 行错误级日志不符合 5xx 访问记录格式`);
  }
  if (aggregate.truncated) {
    parts.push(`；分组结果已达 ${ACCESS_LOG_5XX_RATE_GROUP_LIMIT} 组上限，计数可能偏低`);
  }
  return parts.join('');
}

/**
 * 由聚合结果生成观测。样本量为 0 表示窗口内没有任何入库访问日志：此时既不能判定异常，
 * 也不能判定恢复，按 unknown 处理（保留上一轮的确定性状态），并在摘要中写明原因。
 */
export function buildAccessLog5xxRateObservation(
  config: AlertConfig,
  aggregate: AccessLog5xxRateAggregate,
): AlertObservation {
  const rule = config.rules[ACCESS_LOG_5XX_RATE_RULE_KEY];
  if (!rule.enabled) return disabledObservation(config);
  if (aggregate.sampleSize === 0) {
    return ruleObservation(config, {
      key: ACCESS_LOG_5XX_RATE_RULE_KEY,
      title: ACCESS_LOG_5XX_RATE_TITLE,
      severity: 'warning',
      unhealthy: false,
      unknown: true,
      summary: `${windowLabel(aggregate)}窗口内没有入库的访问日志，无法评估 5xx 速率；访问日志采集链路可能中断`,
    });
  }
  const topCount = aggregate.top?.count ?? 0;
  return ruleObservation(config, {
    key: ACCESS_LOG_5XX_RATE_RULE_KEY,
    title: ACCESS_LOG_5XX_RATE_TITLE,
    severity: ruleSeverity(config, topCount),
    unhealthy: topCount >= rule.threshold,
    summary: describeAccessLog5xxRate(aggregate, rule),
  });
}

/**
 * 执行查询并生成观测。使用调用方（worker 周期）已有的连接池，不另开连接。
 * 查询或聚合失败时不抛出：返回 unhealthy 的「巡检失败」观测，使失明本身成为可见的告警。
 */
export async function collectAccessLog5xxRateObservation(
  pool: AccessLog5xxRatePool,
  config: AlertConfig,
  deps: { nowMs?: number } = {},
): Promise<AlertObservation> {
  const rule = config.rules[ACCESS_LOG_5XX_RATE_RULE_KEY];
  if (!rule.enabled) return disabledObservation(config);
  const window = accessLog5xxRateWindow(deps.nowMs ?? Date.now(), rule.windowMinutes);
  try {
    const result = await pool.query(ACCESS_LOG_5XX_RATE_OBSERVATION_QUERY, [
      new Date(window.endMs).toISOString(),
      accessLog5xxRateWindowMinutes(window),
      ACCESS_LOG_5XX_BODY_PATTERN,
    ]);
    const rows = Array.isArray(result?.rows) ? result.rows : [];
    return buildAccessLog5xxRateObservation(config, aggregateAccessLog5xxRate(rows, window));
  } catch (error) {
    return ruleObservation(config, {
      key: ACCESS_LOG_5XX_RATE_RULE_KEY,
      title: ACCESS_LOG_5XX_RATE_FAILURE_TITLE,
      severity: 'warning',
      unhealthy: true,
      summary: sanitizeOpsSummary(error, 240) || '无法查询入库的访问日志',
    });
  }
}
