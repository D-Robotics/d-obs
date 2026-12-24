/**
 * 边缘设备离线规则（edge-device-offline）：已启用边缘设备最近心跳距今超过阈值即告警。
 *
 * 设备心跳、freshness、命令回执都在 device-registry；本模块只做「离线数量/最久离线时长」
 * 的纯函数判定，worker 每轮评估一次。设备清单为空或数据库不可读时记为 unknown，不误报。
 */
import { ALERT_RULE_DEFINITIONS, type AlertConfig } from './alert-config.js';
import { listDevices } from './device-registry.js';
import { sanitizeOpsSummary } from './ops-event-store.js';
import type { AlertObservation, AlertSeverity } from './studio-alert-state.js';

export const EDGE_DEVICE_OFFLINE_RULE_KEY = 'edge-device-offline' as const;
export const EDGE_DEVICE_OFFLINE_TITLE = '边缘设备离线';
export const EDGE_DEVICE_OFFLINE_FAILURE_TITLE = '边缘设备离线巡检失败';

export type EdgeDeviceLike = {
  deviceId: string;
  status?: string;
  lastSeenAt?: string | null;
  createdAt?: string | null;
};

export type OfflineDeviceItem = {
  deviceId: string;
  ageMinutes: number | null;
  lastSeenAt: string | null;
};

export type EdgeDeviceOfflineEvaluation = {
  activeCount: number;
  offline: OfflineDeviceItem[];
  unhealthy: boolean;
  unknown: boolean;
  severity: AlertSeverity;
  summary: string;
};

function parseTime(value: unknown): number | null {
  if (!value) return null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

function formatAge(ageMinutes: number | null): string {
  if (ageMinutes == null) return '时间未知';
  if (ageMinutes < 60) return `${ageMinutes} 分钟`;
  const hours = Math.floor(ageMinutes / 60);
  const minutes = ageMinutes % 60;
  return minutes ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
}

/**
 * 纯函数：根据设备清单计算离线设备。
 * - 只统计未停用设备（status !== 'disabled'）；
 * - 从未上报的设备按 createdAt 计算「注册后未上线」时长；
 * - 阈值单位为分钟；任一设备达到 criticalThreshold 即 critical。
 */
export function summarizeEdgeDeviceOffline(
  devices: readonly EdgeDeviceLike[],
  nowMs: number,
  thresholdMinutes: number,
  criticalThresholdMinutes: number,
): EdgeDeviceOfflineEvaluation {
  const active = devices.filter((device) => device.status !== 'disabled');
  const warnMs = Math.max(1, Number(thresholdMinutes) || 5) * 60_000;
  const criticalMs = Math.max(1, Number(criticalThresholdMinutes) || 15) * 60_000;
  const offline: OfflineDeviceItem[] = [];
  for (const device of active) {
    const seen = parseTime(device.lastSeenAt);
    const created = parseTime(device.createdAt);
    const reference = seen ?? created;
    const ageMs = reference == null ? Number.POSITIVE_INFINITY : Math.max(0, nowMs - reference);
    if (ageMs >= warnMs) {
      offline.push({
        deviceId: device.deviceId,
        ageMinutes: Number.isFinite(ageMs) ? Math.round(ageMs / 60_000) : null,
        lastSeenAt: device.lastSeenAt ?? null,
      });
    }
  }
  offline.sort((a, b) => (b.ageMinutes ?? Number.MAX_SAFE_INTEGER) - (a.ageMinutes ?? Number.MAX_SAFE_INTEGER));
  const unknown = active.length === 0;
  const worstAgeMs = offline.reduce((max, item) => {
    const age = item.ageMinutes == null ? Number.POSITIVE_INFINITY : item.ageMinutes * 60_000;
    return Math.max(max, age);
  }, 0);
  const severity: AlertSeverity = worstAgeMs >= criticalMs ? 'critical' : 'warning';
  const unhealthy = !unknown && offline.length > 0;
  const listed = offline
    .slice(0, 5)
    .map((item) => `${item.deviceId}（${formatAge(item.ageMinutes)}）`)
    .join('、');
  const summary = unknown
    ? '暂无已启用边缘设备，无法评估离线状态'
    : unhealthy
      ? `${offline.length}/${active.length} 台边缘设备离线：${listed}${offline.length > 5 ? ' 等' : ''}；阈值 ≥${thresholdMinutes} 分钟 / 严重 ≥${criticalThresholdMinutes} 分钟`
      : `${active.length} 台边缘设备在线；阈值 ≥${thresholdMinutes} 分钟 / 严重 ≥${criticalThresholdMinutes} 分钟`;
  return { activeCount: active.length, offline, unhealthy, unknown, severity, summary };
}

function ruleObservation(
  config: AlertConfig,
  input: Omit<AlertObservation, 'openAfter' | 'resolveAfter' | 'enabled'>,
): AlertObservation {
  const rule = config.rules[EDGE_DEVICE_OFFLINE_RULE_KEY];
  return { ...input, enabled: rule.enabled, openAfter: rule.openAfter, resolveAfter: rule.resolveAfter };
}

export function buildEdgeDeviceOfflineObservation(
  config: AlertConfig,
  devices: readonly EdgeDeviceLike[],
  nowMs: number,
): AlertObservation {
  const rule = config.rules[EDGE_DEVICE_OFFLINE_RULE_KEY];
  const title = ALERT_RULE_DEFINITIONS.find((item) => item.key === EDGE_DEVICE_OFFLINE_RULE_KEY)?.title
    ?? EDGE_DEVICE_OFFLINE_TITLE;
  if (!rule.enabled) {
    return ruleObservation(config, {
      key: EDGE_DEVICE_OFFLINE_RULE_KEY,
      title,
      severity: 'warning',
      unhealthy: false,
      summary: '规则已停用',
    });
  }
  const evaluation = summarizeEdgeDeviceOffline(
    devices,
    nowMs,
    rule.threshold,
    rule.criticalThreshold,
  );
  return ruleObservation(config, {
    key: EDGE_DEVICE_OFFLINE_RULE_KEY,
    title,
    severity: evaluation.severity,
    unhealthy: evaluation.unhealthy,
    ...(evaluation.unknown ? { unknown: true } : {}),
    summary: sanitizeOpsSummary(evaluation.summary, 400),
  });
}

export async function collectEdgeDeviceOfflineObservation(
  config: AlertConfig,
  deps: { devices?: readonly EdgeDeviceLike[]; nowMs?: number } = {},
): Promise<AlertObservation> {
  const rule = config.rules[EDGE_DEVICE_OFFLINE_RULE_KEY];
  if (!rule.enabled) return buildEdgeDeviceOfflineObservation(config, [], Date.now());
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const devices = deps.devices ?? (await listDevices());
    return buildEdgeDeviceOfflineObservation(config, devices, nowMs);
  } catch (error) {
    return ruleObservation(config, {
      key: EDGE_DEVICE_OFFLINE_RULE_KEY,
      title: EDGE_DEVICE_OFFLINE_FAILURE_TITLE,
      severity: 'warning',
      unhealthy: false,
      unknown: true,
      summary: sanitizeOpsSummary(error, 240) || '无法读取边缘设备清单',
    });
  }
}
