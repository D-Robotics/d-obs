import type { AlertConfig } from './alert-config.js';
import {
  alertNotificationSourceGroup,
  evaluateAlertInhibitions,
  evaluateAlertMuteTiming,
  resolveAlertNotificationRoute,
  type ResolvedAlertNotificationRoute,
} from './alert-notification-routing.js';
import { alertTransitionChannel, deliverTransition } from './studio-alert-delivery.js';
import type {
  AlertNotificationGroupState,
  AlertTransition,
  AlertWorkerState,
} from './studio-alert-state.js';

export { alertNotificationSourceGroup };

export interface AlertNotificationGroupPlan {
  byTransition: Map<AlertTransition, AlertTransition[]>;
  covered: Set<AlertTransition>;
  suppressedReason: string;
  digestPrefix: string;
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
    // 配置了通知策略树时，同轮合并的边界跟随策略的 groupBy + receiver（+ 实际渠道），
    // 与跨轮的分组节奏状态使用同一把钥匙；否则沿用历史「同源对象 + 渠道」。
    const policy = resolveAlertNotificationRoute(transition, config);
    const key = policy
      ? JSON.stringify([policy.groupKey, route.channel, phase])
      : JSON.stringify([source, route.channel, phase]);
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

const RETRYABLE_SCHEDULE_ERRORS = new Set([
  'group_wait_pending',
  'group_interval_pending',
  'repeat_interval_pending',
]);

function isRetryableScheduleError(error: string | undefined): boolean {
  return Boolean(error && (RETRYABLE_SCHEDULE_ERRORS.has(error) || error.startsWith('mute_timing:')));
}

/**
 * 分组节奏闸门（Alertmanager group_wait / group_interval / repeat_interval）。
 * 返回抑制原因；未到发送时刻时写回分组状态并让状态机下一轮继续产转换。
 */
function notificationGroupScheduleError(
  state: AlertWorkerState,
  transition: AlertTransition,
  route: ResolvedAlertNotificationRoute,
  groupKey: string,
): string | null {
  const atMs = Date.parse(transition.at);
  if (!Number.isFinite(atMs)) return null;
  const groups = (state.notificationGroups ??= {});
  const cutoff = atMs - 7 * 24 * 60 * 60_000;
  for (const [key, group] of Object.entries(groups)) {
    const last = Date.parse(group.lastActivityAt ?? '');
    if (Number.isFinite(last) && last < cutoff) delete groups[key];
  }
  const group: AlertNotificationGroupState = groups[groupKey] ?? {
    firstSeenAt: transition.at,
    lastActivityAt: transition.at,
  };
  group.lastActivityAt = transition.at;
  if (!group.firstSeenAt) group.firstSeenAt = transition.at;
  groups[groupKey] = group;
  if (!group.lastNotifiedAt) {
    const first = Date.parse(group.firstSeenAt);
    if (Number.isFinite(first) && atMs - first < route.groupWaitMs) {
      return 'group_wait_pending';
    }
    return null;
  }
  const lastNotified = Date.parse(group.lastNotifiedAt);
  if (!Number.isFinite(lastNotified)) return null;
  const elapsed = atMs - lastNotified;
  if (transition.kind === 'reminder') {
    return elapsed < route.repeatIntervalMs ? 'repeat_interval_pending' : null;
  }
  return elapsed < route.groupIntervalMs ? 'group_interval_pending' : null;
}

function markNotificationGroupNotified(
  state: AlertWorkerState,
  groupKey: string,
  at: string,
): void {
  const group = state.notificationGroups?.[groupKey];
  if (!group) return;
  group.lastNotifiedAt = at;
  group.delivered = (group.delivered ?? 0) + 1;
  group.lastActivityAt = at;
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

  let delivery: TransitionDelivery;
  let policyGroupKey: string | undefined;
  if (grouped || synthetic) {
    delivery = suppressed(grouped
      ? reminders?.suppressedReason ?? 'related_alert_grouped'
      : 'related_synthetic_alert_coalesced');
  } else {
    // 周期性静音时段（Grafana mute timings）：命中则只保留评估/事故，不投递，
    // 且不写 lastAttemptAt，时段结束后下一轮立即补发。
    const mute = evaluateAlertMuteTiming(transition, config);
    if (mute) {
      delivery = suppressed(`mute_timing:${mute.name}`);
    } else {
      // 抑制规则（Alertmanager inhibit_rules）：源告警仍活跃时压制目标告警投递。
      const inhibition = evaluateAlertInhibitions(state.keys, [transition], config).get(transition.key);
      if (inhibition) {
        delivery = suppressed(`inhibited_by:${inhibition}`);
      } else {
        // 通知策略路由 + 分组节奏：只有启用策略并配置了路由树时生效。
        const route = transition.kind === 'resolved'
          ? null
          : resolveAlertNotificationRoute(transition, config);
        let scheduleError: string | null = null;
        if (route) {
          const channel = alertTransitionChannel(transition, config);
          if (channel.channel) {
            policyGroupKey = `${route.groupKey}|${channel.channel}`;
            scheduleError = notificationGroupScheduleError(
              state,
              transition,
              route,
              policyGroupKey,
            );
          }
        }
        if (scheduleError) {
          delivery = suppressed(scheduleError);
        } else {
          delivery = await deliverWithinAlertNotificationBudget(state, combined, config, send);
          if (delivery.delivered && policyGroupKey) {
            markNotificationGroupNotified(state, policyGroupKey, transition.at);
          }
        }
      }
    }
  }
  if (delivery.delivered) remaining.forEach(item => reminders?.covered.add(item));
  const coalesced = grouped || synthetic;
  const keyState = state.keys[transition.key];
  if (keyState) {
    // 分组等待/间隔/重复周期与周期静音是「稍后重试」而非「失败冷却」：
    // 不写 lastAttemptAt，下一轮状态机继续产出转换，到点即发。
    if (!isRetryableScheduleError(delivery.error)) keyState.lastAttemptAt = transition.at;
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
