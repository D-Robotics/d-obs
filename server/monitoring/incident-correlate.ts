/**
 * 跨信号根因关联 v1：把一个告警事故窗口内的异常指标、错误日志、离线设备
 * 汇聚成证据清单（与事故副驾 evidenceIndex 同构：ref/kind/label）。
 * 纯函数——存储读取在路由层完成，这里只做组合与摘要。
 *
 * 对象作用域：每条证据带 `scope`。'object' 只在该信号自带的身份字段与事故 object_id
 * 完全相等时成立（指标序列的 service/host/device/robot/project 标签、日志行的
 * device.id/robot.id/host.name/service/project.id、设备的 device/<id>[@tenant]），
 * 否则一律 'time'——只凭时间窗口共现，不能当成该对象的证据。对象作用域条目排在前面，
 * 时间窗口条目一条不丢，原有字段不变。
 */

import type { SeriesAnomaly } from '../observability/metric-anomalies.js';

export type CorrelatedIncident = {
  alertKey: string;
  title: string;
  severity: string;
  status: string;
  summary: string;
  firstSeenAt: string;
  lastSeenAt: string | null;
  /** 事故所属监控对象（studio_obs_object_registry 的 object_id）；缺失时证据只能按时间窗口归并。 */
  objectId?: string | null;
};

export type CorrelationLogRow = {
  service?: string;
  severityText?: string;
  body?: string;
  timestampMs?: number;
  /** 落库日志的低敏感白名单属性；其中 device.id / robot.id / host.name / project.id 是身份字段。 */
  attributes?: Record<string, unknown> | null;
};

export type CorrelationDeviceRow = {
  deviceId: string;
  online?: boolean;
  lastSeenAt?: string | null;
  /** 设备注册时登记的租户归属（缺省 platform）。 */
  tenantId?: string;
};

/** 'object' = 该信号自己的身份就是事故的对象；'time' = 只在事故时间窗口内共现。 */
export type CorrelationScope = 'object' | 'time';

export type CorrelationEvidence = { ref: string; kind: string; label: string; scope: CorrelationScope };

export type IncidentCorrelation = {
  window: { fromMs: number; toMs: number };
  evidence: CorrelationEvidence[];
  summary: string;
};

const OBJECT_ID_MAX = 200;

function identityValue(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, OBJECT_ID_MAX);
}

/** 对象标识统一成 `<type>/<name>`（与 studio_obs_object_registry 的 object_id 同一命名空间）。 */
function normalizeObjectId(value: unknown): string | null {
  const id = identityValue(value);
  return id && id.includes('/') ? id : null;
}

/**
 * 指标序列的身份标签 → 对象标识。标签名是 OTLP resource 属性经指标摄入别名后的名字
 * （server/observability/ai-ecosystem-metrics.ts 的 LABEL_ALIASES：service.name→service、
 * host.name→host、device.id→device、robot.id→robot、project.id→project），对象类型与
 * 对象注册表 identityFromAttributes 登记的 `<type>/<name>` 一致。
 */
const IDENTITY_LABEL_TYPES: ReadonlyArray<readonly [label: string, type: string]> = [
  ['device', 'device'],
  ['robot', 'robot'],
  ['host', 'host'],
  ['service', 'service'],
  ['project', 'project'],
];

/** 一条指标序列自己声明的全部对象身份（如 ['host/prod-1', 'service/rdkstudio-web']）。 */
export function objectIdentitiesFromLabels(labels: unknown): string[] {
  if (!labels || typeof labels !== 'object' || Array.isArray(labels)) return [];
  const record = labels as Record<string, unknown>;
  return IDENTITY_LABEL_TYPES.flatMap(([label, type]) => {
    const value = identityValue(record[label]);
    return value ? [`${type}/${value}`] : [];
  });
}

/**
 * 一条日志行自己声明的全部对象身份：白名单属性 device.id / robot.id / host.name / project.id
 * （server/observability/ai-ecosystem-routes.ts 的 LOG_ATTRIBUTE_ALLOW）与 service 列
 * （即 resource 的 service.name）。
 */
const IDENTITY_LOG_ATTRIBUTES: ReadonlyArray<readonly [keys: readonly string[], type: string]> = [
  [['device.id', 'rdk.device.id'], 'device'],
  [['robot.id', 'rdk.robot.id'], 'robot'],
  [['host.name'], 'host'],
  [['project.id'], 'project'],
];

export function objectIdentitiesFromLog(row: CorrelationLogRow): string[] {
  const attributes = row.attributes && typeof row.attributes === 'object' && !Array.isArray(row.attributes)
    ? (row.attributes as Record<string, unknown>)
    : {};
  const identities = IDENTITY_LOG_ATTRIBUTES.flatMap(([keys, type]) => {
    for (const key of keys) {
      const value = identityValue(attributes[key]);
      if (value) return [`${type}/${value}`];
    }
    return [];
  });
  const service = identityValue(row.service);
  if (service && service !== 'unknown') identities.push(`service/${service}`);
  return identities;
}

/**
 * 设备的注册对象：对象注册表把 OTLP 的 device.id 登记为 `device/<id>`（identityFromAttributes），
 * 设备注册表的 device_id 就是这台设备上报时使用的同一身份；租户归属沿用事故对象的写法
 * （studio-alert-delivery.ts incidentObjectId 的 `@<tenantId>` 后缀），平台设备不带后缀。
 */
export function deviceObjectIdentity(device: CorrelationDeviceRow): string {
  const deviceId = identityValue(device.deviceId);
  const tenant = identityValue(device.tenantId);
  return `device/${deviceId}${tenant && tenant !== 'platform' ? `@${tenant}` : ''}`;
}

function scopeFor(identities: readonly string[], objectId: string | null): CorrelationScope {
  return objectId !== null && identities.includes(objectId) ? 'object' : 'time';
}

export function buildIncidentCorrelation(input: {
  incident: CorrelatedIncident;
  anomalies: SeriesAnomaly[];
  errorLogs: CorrelationLogRow[];
  offlineDevices: CorrelationDeviceRow[];
  nowMs: number;
  /** 证据清单上限，默认 12 */
  limit?: number;
}): IncidentCorrelation {
  const firstSeenMs = Date.parse(input.incident.firstSeenAt);
  const fromMs = Number.isFinite(firstSeenMs) ? firstSeenMs : input.nowMs - 60 * 60_000;
  const window = { fromMs, toMs: input.nowMs };
  const objectId = normalizeObjectId(input.incident.objectId);
  const evidence: CorrelationEvidence[] = [];

  for (const anomaly of input.anomalies.slice(0, 4)) {
    evidence.push({
      ref: `metric:${anomaly.metric}`,
      kind: 'metric-anomaly',
      label: `${anomaly.metric} 最新 ${anomaly.value} 偏离基线 ${anomaly.baseline}±${anomaly.deviation}（z=${anomaly.score}）`,
      scope: scopeFor(objectIdentitiesFromLabels(anomaly.labels), objectId),
    });
  }
  for (const log of input.errorLogs.slice(0, 4)) {
    evidence.push({
      ref: `log:${log.timestampMs ?? 0}:${(log.service ?? 'unknown').slice(0, 60)}`,
      kind: 'log-error',
      label: `[${(log.severityText ?? 'ERROR').toUpperCase()}] ${(log.service ?? 'unknown')}: ${(log.body ?? '').slice(0, 120)}`,
      scope: scopeFor(objectIdentitiesFromLog(log), objectId),
    });
  }
  for (const device of input.offlineDevices.slice(0, 4)) {
    evidence.push({
      ref: `device:${device.deviceId}`,
      kind: 'device-offline',
      label: `边缘设备 ${device.deviceId} 离线（最近心跳 ${device.lastSeenAt ?? '从未'}）`,
      scope: scopeFor([deviceObjectIdentity(device)], objectId),
    });
  }

  const parts: string[] = [];
  if (input.anomalies.length) parts.push(`${input.anomalies.length} 条指标异常`);
  if (input.errorLogs.length) parts.push(`${input.errorLogs.length} 条错误日志`);
  if (input.offlineDevices.length) parts.push(`${input.offlineDevices.length} 台离线设备`);
  const summary = parts.length
    ? `事故「${input.incident.title}」窗口内关联到：${parts.join('、')}。`
    : `事故「${input.incident.title}」窗口内暂未发现跨信号异常证据（窗口 ${Math.round((input.nowMs - fromMs) / 60_000)} 分钟）。`;

  // 稳定排序：对象作用域在前，同一作用域内部保持原顺序（异常按 z 值、日志按时间、设备按心跳）。
  const ordered = evidence
    .map((item, index) => ({ item, index }))
    .sort((left, right) => (left.item.scope === right.item.scope ? left.index - right.index : left.item.scope === 'object' ? -1 : 1))
    .map(({ item }) => item);

  return { window, evidence: ordered.slice(0, input.limit ?? 12), summary };
}
