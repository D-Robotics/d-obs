/** 跨信号关联纯函数回归：证据组合、窗口、空态摘要、上限裁剪、对象作用域标注。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildIncidentCorrelation,
  deviceObjectIdentity,
  objectIdentitiesFromLabels,
  objectIdentitiesFromLog,
} from './incident-correlate.js';

const NOW = 1_800_000_000_000;
const INCIDENT = {
  alertKey: 'metric-anomaly',
  title: '指标统计异常',
  severity: 'warning',
  status: 'open',
  summary: '最高 z=7',
  firstSeenAt: new Date(NOW - 30 * 60_000).toISOString(),
  lastSeenAt: new Date(NOW - 5 * 60_000).toISOString(),
};

test('三类证据都汇聚：metric-anomaly / log-error / device-offline', () => {
  const result = buildIncidentCorrelation({
    incident: INCIDENT,
    anomalies: [{ metric: 'checkout.duration.ms', labels: {}, value: 100, baseline: 10, deviation: 2, score: 7.5, ts: NOW - 60_000, sampleSize: 30 }],
    errorLogs: [{ service: 'checkout-api', severityText: 'ERROR', body: 'connection refused', timestampMs: NOW - 120_000 }],
    offlineDevices: [{ deviceId: 'edge-node-01', online: false, lastSeenAt: new Date(NOW - 3600_000).toISOString() }],
    nowMs: NOW,
  });
  assert.deepEqual(result.evidence.map((item) => item.kind), ['metric-anomaly', 'log-error', 'device-offline']);
  assert.match(result.summary, /1 条指标异常、1 条错误日志、1 台离线设备/);
  assert.equal(result.window.fromMs, Date.parse(INCIDENT.firstSeenAt));
  assert.equal(result.window.toMs, NOW);
});

test('空证据：给出窗口长度摘要而非空列表报错', () => {
  const result = buildIncidentCorrelation({ incident: INCIDENT, anomalies: [], errorLogs: [], offlineDevices: [], nowMs: NOW });
  assert.deepEqual(result.evidence, []);
  assert.match(result.summary, /暂未发现跨信号异常证据/);
});

test('每类证据最多 4 条（信号多样性优先），limit 再裁总量', () => {
  const anomalies = Array.from({ length: 10 }, (_, i) => ({
    metric: `m${i}`, labels: {}, value: i, baseline: 0, deviation: 1, score: 5 + i, ts: NOW, sampleSize: 20,
  }));
  const result = buildIncidentCorrelation({
    incident: { ...INCIDENT, firstSeenAt: 'not-a-date' },
    anomalies,
    errorLogs: [],
    offlineDevices: [],
    nowMs: NOW,
    limit: 5,
  });
  // 10 条异常在类内就被裁到 4 条——总量 limit(5) 不会打破跨信号多样性。
  assert.equal(result.evidence.length, 4);
  assert.equal(result.window.fromMs, NOW - 60 * 60_000);
});

const anomaly = (metric: string, labels: Record<string, string>, score = 7) => ({ metric, labels, value: 100, baseline: 10, deviation: 2, score, ts: NOW - 60_000, sampleSize: 30 });
const log = (service: string, attributes?: Record<string, unknown>, timestampMs = NOW - 120_000) => ({ service, severityText: 'ERROR', body: 'boom', timestampMs, attributes });
const device = (deviceId: string, tenantId?: string) => ({ deviceId, online: false, lastSeenAt: null, ...(tenantId ? { tenantId } : {}) });
const incidentWith = (objectId: string | null) => ({ ...INCIDENT, objectId });

test('对象作用域：信号自带身份与事故 object_id 完全相等才标 object 并排前；时间窗口条目一条不丢，原有字段不变', () => {
  const scoped = buildIncidentCorrelation({
    incident: incidentWith('service/rdkstudio-web'),
    anomalies: [anomaly('checkout.duration.ms', { service: 'checkout-api' }, 9), anomaly('http.requests', { service: 'rdkstudio-web', host: 'prod-1' }, 5)],
    errorLogs: [log('checkout-api'), log('rdkstudio-web', { 'http.route': '/v1/x' })],
    offlineDevices: [device('edge-01'), device('edge-02', 'platform')],
    nowMs: NOW,
  });
  assert.deepEqual(scoped.evidence.map((item) => [item.kind, item.scope]), [
    ['metric-anomaly', 'object'], ['log-error', 'object'],
    ['metric-anomaly', 'time'], ['log-error', 'time'], ['device-offline', 'time'], ['device-offline', 'time'],
  ]);
  // ref / kind / label 与不加对象身份时逐条相同，只是对象作用域条目排到了前面。
  const unscoped = buildIncidentCorrelation({
    incident: INCIDENT, anomalies: [anomaly('checkout.duration.ms', { service: 'checkout-api' }, 9), anomaly('http.requests', { service: 'rdkstudio-web', host: 'prod-1' }, 5)],
    errorLogs: [log('checkout-api'), log('rdkstudio-web', { 'http.route': '/v1/x' })], offlineDevices: [device('edge-01'), device('edge-02', 'platform')], nowMs: NOW,
  });
  assert.deepEqual(scoped.evidence.map(({ scope: _scope, ...item }) => item), [unscoped.evidence[1], unscoped.evidence[3], unscoped.evidence[0], unscoped.evidence[2], unscoped.evidence[4], unscoped.evidence[5]].map(({ scope: _ignored, ...item }) => item));
  assert.ok(unscoped.evidence.every((item) => item.scope === 'time'), '没有 object_id 的事故：即便标签命中也只算时间窗口');
  assert.deepEqual(scoped.window, unscoped.window);
  assert.equal(scoped.summary, unscoped.summary);
});

test('对象作用域：主机 / 设备 / 租户后缀对象都只认同一个身份，不做前缀或模糊匹配', () => {
  const host = buildIncidentCorrelation({
    incident: incidentWith('host/prod-1'),
    anomalies: [anomaly('system.disk.used', { host: 'prod-1', service: 'node' }), anomaly('system.disk.used', { host: 'prod-2' })],
    errorLogs: [log('rdstudio-access', { 'host.name': 'prod-1' }), log('rdstudio-access', { 'host.name': 'prod-1', 'device.id': 'rdk-x5' }), log('rdstudio-access', { 'device.id': 'rdk-x5' }), log('rdstudio-access')],
    offlineDevices: [],
    nowMs: NOW,
  });
  // 日志声明的主机身份就是这台主机（同时带设备属性也一样）；只声明设备或什么都没声明的，不算这台主机的证据。
  assert.deepEqual(host.evidence.map((item) => item.scope), ['object', 'object', 'object', 'time', 'time', 'time']);

  const tenantDevice = buildIncidentCorrelation({
    incident: { ...INCIDENT, alertKey: 't.acme.device-offline', objectId: 'device/edge-01@acme' },
    anomalies: [anomaly('device.cpu', { device: 'edge-01' })],
    errorLogs: [log('edge-agent', { 'device.id': 'edge-01' })],
    offlineDevices: [device('edge-01', 'acme'), device('edge-01'), device('edge-01', 'platform'), device('edge-09', 'acme')],
    nowMs: NOW,
  });
  // 指标与日志没有可核验的租户维度：带租户后缀的对象只认同租户登记的设备。
  assert.deepEqual(tenantDevice.evidence.map((item) => item.scope), ['object', 'time', 'time', 'time', 'time', 'time']);
  assert.equal(tenantDevice.evidence[0]!.ref, 'device:edge-01');

  const platformDevice = buildIncidentCorrelation({
    incident: incidentWith('device/edge-01'),
    anomalies: [], errorLogs: [],
    offlineDevices: [device('edge-01'), device('edge-01', 'platform'), device('edge-01', 'acme')],
    nowMs: NOW,
  });
  assert.deepEqual(platformDevice.evidence.map((item) => item.scope), ['object', 'object', 'time']);

  for (const objectId of ['service/rdkstudio', 'SERVICE/RDKSTUDIO-WEB', 'rdkstudio-web', 'service//rdkstudio-web', 'service/rdkstudio-web/extra']) {
    const fuzzy = buildIncidentCorrelation({ incident: incidentWith(objectId), anomalies: [anomaly('http.requests', { service: 'rdkstudio-web' })], errorLogs: [], offlineDevices: [], nowMs: NOW });
    assert.equal(fuzzy.evidence[0]!.scope, 'time', JSON.stringify(objectId));
  }
  assert.equal(buildIncidentCorrelation({ incident: incidentWith('service/rdkstudio-web '), anomalies: [anomaly('http.requests', { service: 'rdkstudio-web' })], errorLogs: [], offlineDevices: [], nowMs: NOW }).evidence[0]!.scope, 'object', '对象标识两端的空白被裁掉后相等');
});

test('limit 裁剪时对象作用域条目优先保留，时间窗口条目按原顺序让位', () => {
  const anomalies = Array.from({ length: 10 }, (_, i) => anomaly(`m${i}`, { service: 'other' }, 5 + i));
  const input = { incident: incidentWith('service/rdkstudio-web'), anomalies, errorLogs: [log('rdkstudio-web')], offlineDevices: [device('edge-01')], nowMs: NOW };
  const full = buildIncidentCorrelation(input);
  assert.deepEqual(full.evidence.map((item) => item.scope), ['object', ...Array(5).fill('time')]);
  const limited = buildIncidentCorrelation({ ...input, limit: 5 });
  assert.equal(limited.evidence.length, 5);
  assert.deepEqual(limited.evidence.map((item) => item.ref), [`log:${NOW - 120_000}:rdkstudio-web`, 'metric:m0', 'metric:m1', 'metric:m2', 'metric:m3']);
});

test('身份推导：指标标签、日志属性与设备注册对象都落在对象注册表的 <type>/<name> 命名空间', () => {
  assert.deepEqual(objectIdentitiesFromLabels({ service: 'rdkstudio-web', host: 'prod-1', device: 'rdk-x5', robot: 'arm-1', project: 'p1', environment: 'production', model: 'gpt' }),
    ['device/rdk-x5', 'robot/arm-1', 'host/prod-1', 'service/rdkstudio-web', 'project/p1']);
  assert.deepEqual(objectIdentitiesFromLabels(null), []);
  assert.deepEqual(objectIdentitiesFromLabels('service/x'), []);
  assert.deepEqual(objectIdentitiesFromLabels({ service: { nested: 'x' }, host: 42 }), ['host/42']);
  assert.deepEqual(objectIdentitiesFromLog(log('rdkstudio-web', { 'device.id': 'rdk-x5', 'rdk.robot.id': 'arm-1', 'host.name': 'prod-1', 'project.id': 'p1', 'event.code': 'http_5xx' })),
    ['device/rdk-x5', 'robot/arm-1', 'host/prod-1', 'project/p1', 'service/rdkstudio-web']);
  assert.deepEqual(objectIdentitiesFromLog(log('unknown')), []);
  assert.deepEqual(objectIdentitiesFromLog({ ...log('checkout-api'), attributes: 'not-an-object' as unknown as Record<string, unknown> }), ['service/checkout-api']);
  assert.equal(deviceObjectIdentity(device('edge-01')), 'device/edge-01');
  assert.equal(deviceObjectIdentity(device('edge-01', 'platform')), 'device/edge-01');
  assert.equal(deviceObjectIdentity(device('edge-01', 'acme')), 'device/edge-01@acme');
});
