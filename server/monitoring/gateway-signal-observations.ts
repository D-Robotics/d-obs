import type { AlertConfig, AlertRuleKey } from './alert-config.js';
import { readGatewayAudit } from './gateway-audit-traffic.js';
import type { AlertObservation } from './studio-alert-state.js';

function observation(
  config: AlertConfig,
  key: AlertRuleKey,
  input: Pick<AlertObservation, 'title' | 'summary' | 'severity' | 'unhealthy' | 'unknown' | 'evidence'>,
): AlertObservation {
  const { enabled, openAfter, resolveAfter } = config.rules[key];
  return { key, enabled, openAfter, resolveAfter, ...input };
}

export async function collectGatewayAuditObservations(
  config: AlertConfig,
  ports: number[],
  database = process.env.RDK_ALERT_GATEWAY_AUDIT_DB,
): Promise<AlertObservation[]> {
  const freshnessKey = 'gateway-audit-freshness';
  const qualityKey = 'gateway-request-quality';
  const freshnessTitle = '模型网关审计采集异常';
  const qualityTitle = '模型网关真实请求质量下降';
  if (!config.rules[freshnessKey].enabled && !config.rules[qualityKey].enabled) return [];

  const qualityUnknown = (summary: string) => observation(config, qualityKey, {
    title: qualityTitle, summary, severity: 'warning', unhealthy: false, unknown: true,
  });
  const freshnessRule = config.rules[freshnessKey];
  const qualityRule = config.rules[qualityKey];
  if (!database) {
    return [
      observation(config, freshnessKey, {
        title: freshnessTitle, summary: '审计库路径未配置', severity: 'warning', unhealthy: false, unknown: true,
      }),
      qualityUnknown('审计库路径未配置'),
    ];
  }

  const now = Date.now();
  const start = now - qualityRule.windowMinutes * 60_000;
  let audit: Awaited<ReturnType<typeof readGatewayAudit>>;
  try {
    audit = await readGatewayAudit({ fromMs: start, toMs: now, minSamples: qualityRule.minSamples, ports, database });
  } catch {
    return [
      observation(config, freshnessKey, {
        title: freshnessTitle, summary: '审计数据库只读查询失败', severity: 'critical', unhealthy: true,
      }),
      qualityUnknown('审计数据库暂不可读'),
    ];
  }

  const ages = [['采集进程', audit.collectorAge] as const, ...audit.nodes];
  const oldest = Math.max(...ages.map(([, age]) => age ?? Infinity));
  const freshness = observation(config, freshnessKey, {
    title: freshnessTitle,
    summary: ages.map(([name, age]) => name + ' ' + (age === null ? '缺少心跳' : age + ' 秒前')).join('，')
      + '，待入库 ' + audit.pendingBytes + ' 字节',
    severity: oldest >= freshnessRule.criticalThreshold ? 'critical' : 'warning',
    unhealthy: oldest >= freshnessRule.threshold,
  });
  if (freshness.unhealthy) return [freshness, qualityUnknown('审计回执过期，等待有效采集数据')];

  const { traffic } = audit;
  const overall = traffic.routes.reduce((sum, row) => ({
    route: '全网关', total: sum.total + row.total, failed: sum.failed + row.failed,
    timeout: sum.timeout + row.timeout, empty: sum.empty + row.empty, brokenStream: sum.brokenStream + row.brokenStream,
  }), { route: '全网关', total: 0, failed: 0, timeout: 0, empty: 0, brokenStream: 0 });
  if (overall.total < qualityRule.minSamples) {
    return [freshness, qualityUnknown(qualityRule.windowMinutes + ' 分钟内有效请求 '
      + overall.total + ' 次，至少需要 ' + qualityRule.minSamples + ' 次')];
  }
  const eligible = traffic.routes.filter(row => row.total >= qualityRule.minSamples);
  const { route, total, failed, timeout, empty, brokenStream } = eligible.reduce(
    (a, b) => b.failed / b.total > a.failed / a.total ? b : a, overall,
  );
  const percent = failed * 100 / total;
  return [freshness, observation(config, qualityKey, {
    title: qualityTitle,
    summary: qualityRule.windowMinutes + ' 分钟内 ' + route + ' 失败 ' + failed + '/' + total
      + '（' + percent.toFixed(1) + '%，超时 ' + timeout + '，空回复 ' + empty + '，流中断 ' + brokenStream
      + '）。全网关 ' + overall.failed + '/' + overall.total,
    evidence: {
      source: 'evaluation', capturedAt: new Date().toISOString(),
      windowStart: new Date(start).toISOString(), windowEnd: new Date(now).toISOString(),
      eventCount: overall.failed, runCount: 0, totalGroups: 0, groups: [], samples: [],
      applicability: 'infrastructure', gatewayTraffic: traffic,
    },
    severity: percent >= qualityRule.criticalThreshold ? 'critical' : 'warning',
    unhealthy: percent >= qualityRule.threshold,
  })];
}

async function queryPrometheus(base: string, query: string): Promise<number | null> {
  const response = await fetch(base + '/api/v1/query?query=' + encodeURIComponent(query), {
    signal: AbortSignal.timeout(4_000),
  });
  if (!response.ok) throw new Error('prometheus_query_failed');
  const payload = await response.json() as {
    status?: string;
    data?: { result?: Array<{ value?: [number, string] }> };
  };
  if (payload.status !== 'success' || !Array.isArray(payload.data?.result)) {
    throw new Error('prometheus_response_invalid');
  }
  const value = Number(payload.data.result[0]?.value?.[1]);
  return Number.isFinite(value) ? value : null;
}

export async function collectOtlpCollectorObservation(
  config: AlertConfig,
  base = process.env.RDK_PROMETHEUS_QUERY_URL,
): Promise<AlertObservation> {
  const key = 'otlp-collector-export-health';
  const title = 'OTLP 采集网关抓取或导出异常';
  const rule = config.rules[key];
  const result = (summary: string, unhealthy: boolean, severity: AlertObservation['severity'], unknown = false) =>
    observation(config, key, { title, summary, unhealthy, severity, unknown });
  if (!rule.enabled) return result('规则已停用', false, 'warning');
  if (!base) return result('指标查询服务未配置', false, 'warning', true);
  const endpoint = base.replace(/\/$/, '');
  const job = '{job="rdkstudio-otelcol"}';
  const window = '[' + rule.windowMinutes + 'm]';
  try {
    const [up, queue, failures] = await Promise.all([
      queryPrometheus(endpoint, 'min(up' + job + ')'),
      queryPrometheus(endpoint, '100 * max((otelcol_exporter_queue_size' + job
        + ' / otelcol_exporter_queue_capacity' + job + ') and (otelcol_exporter_queue_capacity' + job + ' > 0))'),
      queryPrometheus(endpoint, 'sum(increase({job="rdkstudio-otelcol",__name__=~"otelcol_exporter_(send_failed|enqueue_failed)_spans(_total)?"}'
        + window + '))'),
    ]);
    if (up !== 1) return result('Prometheus 未抓到健康的 OTLP Collector 实例', true, 'critical');
    if (queue === null) return result('Collector 可抓取，导出队列指标缺失', true, 'warning');
    const failed = Math.round(failures ?? 0);
    const severity = queue >= rule.criticalThreshold || failed >= 100 ? 'critical' : 'warning';
    return result('最大导出队列占用 ' + queue.toFixed(1) + '%，近 ' + rule.windowMinutes
      + ' 分钟导出或入队失败约 ' + failed + ' 个 span', queue >= rule.threshold || failed >= 1, severity);
  } catch {
    return result('Prometheus 查询失败，无法确认 Collector 采集和导出状态', true, 'warning');
  }
}
