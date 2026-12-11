import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_ALERT_CONFIG } from './alert-config.js';
import { ACCESS_LOG_5XX_BODY_PATTERN } from '../observability/ai-ecosystem-logs-store.js';
import {
  buildFeishuMetricChartElement,
  collectAlertMetricSnapshot,
  formatMetricValue,
  resolveAlertMonitoringTarget,
  sanitizeAlertMetricSnapshot,
  summarizeMetricSnapshot,
} from './alert-metric-snapshot.js';

test('sanitizeAlertMetricSnapshot：校验字段、过滤非法点、按时间排序并有界降采样', () => {
  const many = Array.from({ length: 80 }, (_, i) => ({
    t: new Date(Date.parse('2026-11-30T10:00:00Z') + (79 - i) * 60_000).toISOString(),
    v: i + 0.12345,
  }));
  const clean = sanitizeAlertMetricSnapshot({
    title: '主机内存使用率',
    unit: '%',
    windowLabel: '近 1 小时',
    source: 'prometheus',
    points: [...many, { t: 'invalid', v: 10 }, { t: '2026-11-30T11:00:00Z', v: Number.NaN }],
    threshold: 90,
    criticalThreshold: 95,
  });
  assert.ok(clean);
  assert.equal(clean.points.length, 48);
  assert.ok(Date.parse(clean.points[0]!.t) < Date.parse(clean.points[47]!.t));
  assert.equal(clean.threshold, 90);
  assert.equal(clean.criticalThreshold, 95);
  assert.equal(sanitizeAlertMetricSnapshot({ title: 'x', unit: '', windowLabel: '1h', source: 'p', points: [{ t: '2026-11-30T10:00:00Z', v: 1 }] }), null);
});

test('buildFeishuMetricChartElement：生成合法飞书 Card 2.0 VChart 面积图与双阈值虚线', () => {
  const snap = sanitizeAlertMetricSnapshot({
    title: '主机内存使用率',
    unit: '%',
    windowLabel: '近 1 小时',
    source: 'prometheus',
    points: [
      { t: '2026-11-30T11:30:00.000Z', v: 72.4 },
      { t: '2026-11-30T11:45:00.000Z', v: 85.1 },
      { t: '2026-11-30T12:00:00.000Z', v: 92.8 },
    ],
    threshold: 90,
    criticalThreshold: 95,
  })!;
  const stats = summarizeMetricSnapshot(snap);
  assert.equal(stats.formattedLatest, '92.8%');
  assert.equal(stats.formattedMax, '92.8%');
  assert.equal(stats.formattedMin, '72.4%');
  assert.equal(formatMetricValue(18.24, 'x'), '18.24x');
  assert.equal(formatMetricValue(12, '次'), '12 次');

  const chart = buildFeishuMetricChartElement(snap, 'red');
  assert.equal(chart.tag, 'chart');
  assert.equal(chart.preview, true);
  assert.equal(chart.aspect_ratio, '16:9');
  const spec = chart.chart_spec as {
    type: string;
    xField: string;
    yField: string;
    data: Array<{ values: Array<{ time: string; value: number }> }>;
    axes: Array<{ orient: string }>;
    markLine: Array<{ y: number; label: { text: string } }>;
  };
  assert.equal(spec.type, 'area');
  assert.equal(spec.xField, 'time');
  assert.equal(spec.yField, 'value');
  assert.equal(spec.data[0]?.values[0]?.time, '19:30');
  assert.equal(spec.data[0]?.values[2]?.time, '20:00');
  assert.ok(Array.isArray(spec.axes));
  assert.deepEqual(spec.axes.map((a) => a.orient), ['bottom', 'left']);
  assert.equal(spec.markLine.length, 2);
  assert.equal(spec.markLine[0]?.y, 90);
  assert.ok(spec.markLine[0]?.label.text.includes('90%'));
  assert.equal(spec.markLine[1]?.y, 95);
});

test('collectAlertMetricSnapshot：支持 Prometheus 范围查询、自定义 PromQL 策略与北极星/异常指标 DB 曲线', async () => {
  const mockFetch = (async (url: string | URL) => {
    const u = String(url);
    assert.ok(u.includes('/api/v1/query_range?'));
    return new Response(JSON.stringify({
      status: 'success',
      data: {
        resultType: 'matrix',
        result: [{
          values: [
            [1796040000, '41.2'],
            [1796040600, '68.5'],
            [1796041200, '91.3'],
          ],
        }],
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;

  const promSnap = await collectAlertMetricSnapshot({
    alertKey: 'node-memory-pressure',
    at: '2026-11-30T12:20:00.000Z',
    config: DEFAULT_ALERT_CONFIG,
    promBaseUrl: 'http://127.0.0.1:9090/dobs/prometheus',
    fetchImpl: mockFetch,
  });
  assert.ok(promSnap);
  assert.equal(promSnap.source, 'prometheus');
  assert.equal(promSnap.points.length, 3);
  assert.equal(promSnap.threshold, 90);
  assert.ok(promSnap.promql?.includes('node_memory_MemAvailable_bytes'));
  assert.equal(promSnap.windowMinutes, 60);

  const customSnap = await collectAlertMetricSnapshot({
    alertKey: 'strat-7-abcd1234',
    at: '2026-11-30T12:20:00.000Z',
    promBaseUrl: 'http://127.0.0.1:9090/dobs/prometheus',
    fetchImpl: mockFetch,
    customPromql: { query: 'up', title: '自定义探测', threshold: 1, durationSeconds: 300 },
  });
  assert.ok(customSnap);
  assert.equal(customSnap.title, '自定义探测');
  assert.equal(customSnap.threshold, 1);
  assert.equal(customSnap.promql, 'up');
  assert.equal(customSnap.windowMinutes, 60);

  const mockPool = {
    async query(sql: string) {
      if (sql.includes('studio_north_star_snapshots')) {
        return {
          rows: [
            { t: new Date('2026-11-29T16:00:00Z'), v: 14.1 },
            { t: new Date('2026-11-28T16:00:00Z'), v: 24.6 },
            { t: new Date('2026-11-27T16:00:00Z'), v: 36.8 },
          ],
        };
      }
      if (sql.includes('studio_observability_metric_samples')) {
        return {
          rows: [
            { t: new Date('2026-11-30T11:00:00Z'), v: 8200 },
            { t: new Date('2026-11-30T11:30:00Z'), v: 8400 },
            { t: new Date('2026-11-30T12:00:00Z'), v: 9192 },
          ],
        };
      }
      return { rows: [] };
    },
  };

  const nsSnap = await collectAlertMetricSnapshot({
    alertKey: 'north-star-skill-hit-rate',
    at: '2026-11-30T12:20:00.000Z',
    config: DEFAULT_ALERT_CONFIG,
    pool: mockPool,
  });
  assert.ok(nsSnap);
  assert.equal(nsSnap.lowerIsWorse, true);
  assert.equal(nsSnap.points.length, 3);
  assert.equal(nsSnap.points[2]?.v, 14.1);

  const anomalySnap = await collectAlertMetricSnapshot({
    alertKey: 'metric-anomaly',
    at: '2026-11-30T12:20:00.000Z',
    config: DEFAULT_ALERT_CONFIG,
    pool: mockPool,
    summary: '窗口内 1 条序列偏离基线，最高 z=7.05：moss.llm.tokens 最新 9192',
  });
  assert.ok(anomalySnap);
  assert.equal(anomalySnap.seriesLabel, 'moss.llm.tokens');
  assert.equal(anomalySnap.metric, 'moss.llm.tokens');
  assert.equal(anomalySnap.windowMinutes, 240);
  assert.equal(anomalySnap.points.length, 3);

  // Unknown rule gracefully returns null without throwing
  const none = await collectAlertMetricSnapshot({
    alertKey: 'evolution-worker-health',
    at: '2026-11-30T12:20:00.000Z',
    config: DEFAULT_ALERT_CONFIG,
    pool: mockPool,
  });
  assert.equal(none, null);
});

test('collectAlertMetricSnapshot：access-5xx-rate 曲线为每 10 分钟单一签名最高次数并带双阈值，深链指向 5xx 访问日志', async () => {
  const at = '2026-12-11T14:26:00.000Z';
  const pool = {
    async query(sql: string, params?: unknown[]) {
      assert.match(sql, /from public\.studio_observability_logs/);
      assert.match(sql, /and service = 'rdstudio-access'/);
      assert.match(sql, /and severity_number >= 17/);
      assert.match(sql, /and body ~ \$2::text/);
      assert.match(sql, /group by 1, regexp_match\(body, \$2::text\)/, '按签名分组后每桶取最高值，而不是全站 5xx 总数');
      assert.match(sql, /select bucket, max\(cnt\)::int as cnt from per_signature group by bucket/);
      assert.deepEqual(params, [at, ACCESS_LOG_5XX_BODY_PATTERN]);
      return {
        rows: [
          { t: new Date('2026-12-11T14:10:00Z'), v: 60 },
          { t: new Date('2026-12-11T14:20:00Z'), v: 2538 },
        ],
      };
    },
  };
  const snapshot = await collectAlertMetricSnapshot({
    alertKey: 'access-5xx-rate', at, config: DEFAULT_ALERT_CONFIG, pool,
  });
  assert.ok(snapshot);
  assert.equal(snapshot.title, '访问日志 5xx · 单一签名最高次数（每 10 分钟）');
  assert.equal(snapshot.unit, '次');
  assert.equal(snapshot.windowLabel, '近 2 小时');
  assert.equal(snapshot.source, 'access-logs');
  assert.deepEqual(snapshot.points.map((point) => point.v), [60, 2538]);
  assert.equal(snapshot.threshold, 150);
  assert.equal(snapshot.criticalThreshold, 1500);
  assert.deepEqual(resolveAlertMonitoringTarget({ alertKey: 'access-5xx-rate' }), {
    label: '查看 5xx 日志',
    hash: 'signals/logs?service=rdstudio-access&severity=17&minutes=60',
  });
});

test('resolveAlertMonitoringTarget：按规则类型与快照元数据路由到真实实时视图', () => {
  // 1. Custom PromQL strategy with snapshot promql
  const strat = resolveAlertMonitoringTarget({
    alertKey: 'strat-s9-12345678',
    metricSnapshot: {
      title: '自定义 5xx',
      unit: '%',
      windowLabel: '近 1 小时',
      source: 'prometheus',
      points: [
        { t: '2026-11-30T11:00:00.000Z', v: 1 },
        { t: '2026-11-30T12:00:00.000Z', v: 8 },
      ],
      promql: 'rate(http_5xx[5m])',
      windowMinutes: 60,
    },
  });
  assert.deepEqual(strat, {
    label: '查看指标趋势',
    hash: 'signals/promql?query=rate%28http_5xx%5B5m%5D%29&minutes=60',
  });

  // 2. Built-in Prometheus rule even without snapshot
  const disk = resolveAlertMonitoringTarget({ alertKey: 'disk-space' });
  assert.equal(disk?.label, '查看指标趋势');
  assert.ok(disk?.hash.startsWith('signals/promql?query='));
  assert.ok(disk?.hash.includes('minutes=1440'));

  // 3. OTLP metric anomaly extracts metric name from summary
  const anomaly = resolveAlertMonitoringTarget({
    alertKey: 'metric-anomaly',
    summary: '窗口内 1 条序列偏离基线，最高 z=7.05：moss.llm.tokens 最新 9192',
  });
  assert.deepEqual(anomaly, {
    label: '查看指标趋势',
    hash: 'signals/metrics?metric=moss.llm.tokens&minutes=240',
  });

  // 4. Domain-specific live routes
  assert.deepEqual(resolveAlertMonitoringTarget({ alertKey: 'nginx-5xx-log' }), {
    label: '查看 5xx 日志',
    hash: 'signals/logs?service=rdstudio-access&severity=17&minutes=60',
  });
  assert.deepEqual(resolveAlertMonitoringTarget({ alertKey: 'gateway-request-quality' }), {
    label: '查看网关监控',
    hash: 'gateway',
  });
  assert.deepEqual(resolveAlertMonitoringTarget({ alertKey: 'agent-model-target-degraded' }), {
    label: '查看模型池',
    hash: 'gateway/model-pool',
  });
  assert.deepEqual(resolveAlertMonitoringTarget({ alertKey: 'slo-error-budget-burn' }), {
    label: '查看 SLO 趋势',
    hash: 'service-levels',
  });
  assert.deepEqual(resolveAlertMonitoringTarget({ alertKey: 'tool-failure-repeat' }), {
    label: '查看链路追踪',
    hash: 'traces/runs',
  });
  assert.deepEqual(resolveAlertMonitoringTarget({ alertKey: 'llm-token-budget' }), {
    label: '查看运营指标',
    hash: 'operator-metrics',
  });
  assert.deepEqual(resolveAlertMonitoringTarget({ alertKey: 'north-star-skill-hit-rate' }), {
    label: '查看 Skill 闭环',
    hash: 'skill-loop',
  });
  assert.deepEqual(resolveAlertMonitoringTarget({ alertKey: 'evolution-worker-health' }), {
    label: '查看进化状态',
    hash: 'evolution',
  });
  assert.deepEqual(resolveAlertMonitoringTarget({ alertKey: 't.sim2real.strat-abc-deadbeef' }), {
    label: '查看自定义策略',
    hash: 'alerts/strategies?strategy=abc',
  });
});
