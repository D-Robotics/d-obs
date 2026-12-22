import { alertRuleObjectTarget, type AlertConfig } from './alert-config.js';
import { alertTransitionChannel, deliverTransition } from './studio-alert-delivery.js';
import type { AlertTransition, AlertWorkerState } from './studio-alert-state.js';

export interface AlertNotificationGroupPlan {
  byTransition: Map<AlertTransition, AlertTransition[]>;
  covered: Set<AlertTransition>;
  suppressedReason: string;
  digestPrefix: string;
}

/**
 * Same-source grouping label, mirroring the incident object target so the
 * alert center and notification grouping share one ownership model.
 */
export function alertNotificationSourceGroup(key: string): string {
  if (key.startsWith('t.')) {
    const parts = key.split('.');
    if (parts.length >= 3) {
      return `${alertRuleObjectTarget(parts.slice(2).join('.'))}@${parts[1]}`;
    }
  }
  return alertRuleObjectTarget(key);
}

export function isPriorityAlertNotification(transition: AlertTransition): boolean {
  return transition.severity === 'critical' && (transition.kind === 'opened' || transition.kind === 'escalated');
}

const SYNTHETIC_NOTIFICATION_ORDER = [
  'synthetic-login',
  'synthetic-ai-chat',
  'synthetic-tool-call',
] as const;

function isSyntheticKey(key: string): key is (typeof SYNTHETIC_NOTIFICATION_ORDER)[number] {
  return SYNTHETIC_NOTIFICATION_ORDER.includes(
    key as (typeof SYNTHETIC_NOTIFICATION_ORDER)[number],
  );
}

/** Collapse sibling synthetic failures into one externally visible page. */
export function shouldCoalesceSyntheticTransition(
  transition: AlertTransition,
  transitions: readonly AlertTransition[],
): boolean {
  if (!isSyntheticKey(transition.key)) return false;
  const sameKind = transitions.filter(
    (candidate) => candidate.kind === transition.kind && isSyntheticKey(candidate.key),
  );
  if (sameKind.length < 2) return false;
  const priority = sameKind.filter(isPriorityAlertNotification);
  const candidates = priority.length ? priority : sameKind;
  const root = SYNTHETIC_NOTIFICATION_ORDER.find((key) =>
    candidates.some((candidate) => candidate.key === key),
  );
  return root !== transition.key;
}

type TransitionDelivery = Awaited<ReturnType<typeof deliverTransition>>;

function suppressed(error: string): TransitionDelivery {
  return { delivered: false, channel: 'suppressed', attempts: 0, error };
}

/** Reserve one quarter of the hourly budget for critical pages, up to five slots. */
export async function deliverWithinAlertNotificationBudget(
  state: AlertWorkerState,
  transition: AlertTransition,
  config: AlertConfig,
  send = deliverTransition,
): Promise<TransitionDelivery> {
  const history = (state.notificationHistory ??= []);
  const priorityHistory = (state.priorityNotificationHistory ??= []);
  const limit = config.global.maxNotificationsPerHour;
  if (history.length >= limit) return suppressed('hourly_notification_budget_exhausted');
  const priority = isPriorityAlertNotification(transition);
  const reserved = Math.min(5, Math.ceil(limit / 4), limit - 1);
  if (!priority && history.length - priorityHistory.length >= limit - reserved) {
    return suppressed('hourly_notification_priority_reserve');
  }
  const result = await send(transition, config);
  if (result.delivered) {
    history.push(transition.at);
    if (priority) priorityHistory.push(transition.at);
  }
  return result;
}

const RELATED_WARNING_FAMILIES: readonly (readonly string[])[] = [
  ['agent-model-target-degraded', 'gateway-request-quality'],
  ['external-dns', 'external-tls', 'external-health', 'external-entry-asset'],
];

/**
 * 借鉴 Alertmanager / PagerDuty 的 grouping 模型：同一告警对象（服务/网关/
 * 数据库/主机）且同一渠道、同一生命周期阶段（异常 / 恢复）的转换合并为一条
 * 通知；主通知卡片携带同源告警清单，其余同源告警标记已覆盖，不再单独外发。
 */
export function createAlertNotificationGroups(
  transitions: readonly AlertTransition[],
  config: AlertConfig,
  maintenanceSuppressed: (key: string) => boolean,
): AlertNotificationGroupPlan {
  const candidates = new Map<string, AlertTransition[]>();
  for (const transition of transitions) {
    if (maintenanceSuppressed(transition.key)) continue;
    if (transition.kind === 'resolved' && !config.global.notifyOnRecovery) continue;
    if (config.notification.minSeverity === 'critical' && transition.severity !== 'critical') continue;
    const route = alertTransitionChannel(transition, config);
    if (route.error || !route.channel) continue;
    const source = alertNotificationSourceGroup(transition.key);
    const phase = transition.kind === 'resolved' ? 'resolved' : 'active';
    const key = JSON.stringify([source, route.channel, phase]);
    const group = candidates.get(key) ?? [];
    group.push(transition);
    candidates.set(key, group);
  }
  const byTransition = new Map<AlertTransition, AlertTransition[]>();
  for (const group of candidates.values()) {
    if (group.length < 2) continue;
    group.forEach(transition => byTransition.set(transition, group));
  }
  return {
    byTransition,
    covered: new Set(),
    suppressedReason: 'same_source_alert_grouped',
    digestPrefix: '同源关联告警',
  };
}

export function createWarningReminderGroups(
  transitions: readonly AlertTransition[],
  config: AlertConfig,
  maintenanceSuppressed: (key: string) => boolean,
): AlertNotificationGroupPlan {
  const candidates = new Map<string, AlertTransition[]>();
  for (const transition of transitions) {
    if (transition.kind !== 'reminder' || transition.severity !== 'warning') continue;
    const family = RELATED_WARNING_FAMILIES.findIndex(keys => keys.includes(transition.key));
    const ruleChannel = config.rules[transition.key]?.notificationChannel ?? 'default';
    const levelChannel = config.notification.warningChannel;
    if (family < 0 || ruleChannel === 'none' || levelChannel === 'none'
        || maintenanceSuppressed(transition.key)) continue;
    const channel = levelChannel && levelChannel !== 'default' ? levelChannel
      : ruleChannel === 'default' ? config.notification.channel : ruleChannel;
    const key = JSON.stringify([family, channel]);
    const group = candidates.get(key) ?? [];
    group.push(transition);
    candidates.set(key, group);
  }
  const byTransition = new Map<AlertTransition, AlertTransition[]>();
  for (const group of candidates.values()) {
    if (group.length < 2) continue;
    group.forEach(transition => byTransition.set(transition, group));
  }
  return {
    byTransition,
    covered: new Set(),
    suppressedReason: 'related_warning_reminder_grouped',
    digestPrefix: '同组仍异常',
  };
}

/** Deliver one transition and update its durable notification/cooldown state. */
export async function deliverAndRecordTransition(
  state: AlertWorkerState,
  transition: AlertTransition,
  transitions: readonly AlertTransition[],
  config: AlertConfig,
  reminders?: AlertNotificationGroupPlan,
  send = deliverTransition,
): Promise<TransitionDelivery> {
  const synthetic = shouldCoalesceSyntheticTransition(transition, transitions);
  const grouped = reminders?.covered.has(transition) ?? false;
  const group = reminders?.byTransition.get(transition) ?? [];
  const remaining = group.filter(item => item !== transition && !reminders?.covered.has(item)
    && group.indexOf(item) > group.indexOf(transition));
  const digestPrefix = reminders?.digestPrefix ?? '同源关联告警';
  const combined = remaining.length ? {
    ...transition,
    summary: `${transition.summary}；${digestPrefix} ${remaining.length} 条：${remaining.map(item => `${item.title}（${item.kind}）`).join('、')}`,
  } : transition;
  const delivery = grouped ? suppressed(reminders?.suppressedReason ?? 'related_alert_grouped')
    : synthetic ? suppressed('related_synthetic_alert_coalesced')
      : await deliverWithinAlertNotificationBudget(state, combined, config, send);
  if (delivery.delivered) remaining.forEach(item => reminders?.covered.add(item));
  const coalesced = grouped || synthetic;
  const keyState = state.keys[transition.key];
  if (keyState) {
    keyState.lastAttemptAt = transition.at;
    if (isPriorityAlertNotification(transition)) {
      keyState.lastCriticalAttemptAt = transition.at;
      if (delivery.delivered) keyState.criticalNotified = true;
    }
    if (delivery.delivered || coalesced) {
      keyState.notified = transition.kind !== 'resolved';
      if (delivery.delivered || transition.kind !== 'resolved') {
        keyState.lastNotifiedAt = transition.at;
      }
    }
  }
  return delivery;
}
