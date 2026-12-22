/**
 * 告警通知策略引擎（Alertmanager / Grafana 模型）。
 *
 * 参考两家成熟实现，把告警从「规则 × 渠道 if/else」升级成三层声明式模型：
 *  1. 标签投影（Alertmanager labels）：每条转换投影为 rule/severity/source/category/environment；
 *  2. 路由树（Alertmanager route / Grafana notification policy）：matcher + 继承的
 *     receiver / groupBy / group_wait / group_interval / repeat_interval；
 *  3. 降噪规则：inhibition（同源严重告警压制普通告警）与 mute timings（周期静音时段）。
 *
 * 本模块保持纯函数与零状态，状态机的持久化分组节奏放在通知策略层
 * （studio-alert-notification-policy.ts），便于单测覆盖策略语义。
 */
import {
  ALERT_RULE_DEFINITIONS,
  alertRuleObjectTarget,
  type AlertConfig,
  type AlertInhibitionRuleConfig,
  type AlertLabelMatcher,
  type AlertLabelName,
  type AlertMuteTimingConfig,
  type AlertNotificationRouteConfig,
} from './alert-config.js';
import {
  isAlertDeliveryChannel,
  type AlertDeliveryChannel,
} from './alert-notification-channels.js';
import type { AlertKeyState, AlertTransition } from './studio-alert-state.js';

export type AlertLabels = Record<AlertLabelName, string>;

const WEEKDAY_SHORT: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

/**
 * 同源分组标签：复用告警对象归属（service/…、gateway/…、host/…），
 * 与事故中心的对象模型同源；租户命名空间的键带 `@tenant` 后缀。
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

function ruleCategory(key: string): string {
  return ALERT_RULE_DEFINITIONS.find((definition) => definition.key === key)?.category ?? '';
}

export function alertLabelsForKey(
  key: string,
  severity: string,
  config: AlertConfig,
): AlertLabels {
  return {
    rule: key,
    severity,
    source: alertNotificationSourceGroup(key),
    category: ruleCategory(key),
    environment: config.global.environmentLabel,
  };
}

export function alertLabelsForTransition(
  transition: Pick<AlertTransition, 'key' | 'severity'>,
  config: AlertConfig,
): AlertLabels {
  return alertLabelsForKey(transition.key, transition.severity, config);
}

/** Alertmanager 语义：正则匹配对标签值整体锚定（^(?:value)$）。 */
export function alertLabelMatcherMatches(
  labels: AlertLabels,
  matcher: AlertLabelMatcher,
): boolean {
  const actual = labels[matcher.name] ?? '';
  switch (matcher.op) {
    case '=':
      return actual === matcher.value;
    case '!=':
      return actual !== matcher.value;
    case '=~':
    case '!~': {
      let matched = false;
      try {
        matched = new RegExp(`^(?:${matcher.value})$`).test(actual);
      } catch {
        matched = false;
      }
      return matcher.op === '=~' ? matched : !matched;
    }
    default:
      return false;
  }
}

function alertMatchersMatch(
  labels: AlertLabels,
  matchers: readonly AlertLabelMatcher[],
): boolean {
  return matchers.every((matcher) => alertLabelMatcherMatches(labels, matcher));
}

export interface ResolvedAlertNotificationRoute {
  routeName: string;
  receiver: string;
  groupBy: AlertLabelName[];
  groupWaitMs: number;
  groupIntervalMs: number;
  repeatIntervalMs: number;
  /** receiver + groupBy 标签值；不同渠道/阶段的隔离在投递层追加。 */
  groupKey: string;
  labels: AlertLabels;
}

interface RouteContext {
  routeName: string;
  receiver: string;
  groupBy: AlertLabelName[];
  groupWaitSeconds: number;
  groupIntervalMinutes: number;
  repeatIntervalMinutes: number;
}

function routeTiming(node: AlertNotificationRouteConfig, base: RouteContext): RouteContext {
  return {
    routeName: node.name,
    receiver: node.receiver ?? base.receiver,
    groupBy: node.groupBy ?? base.groupBy,
    groupWaitSeconds: node.groupWaitSeconds ?? base.groupWaitSeconds,
    groupIntervalMinutes: node.groupIntervalMinutes ?? base.groupIntervalMinutes,
    repeatIntervalMinutes: node.repeatIntervalMinutes ?? base.repeatIntervalMinutes,
  };
}

function findRoute(
  nodes: readonly AlertNotificationRouteConfig[] | undefined,
  labels: AlertLabels,
  base: RouteContext,
): RouteContext | null {
  for (const node of nodes ?? []) {
    if (!alertMatchersMatch(labels, node.matchers)) continue;
    const current = routeTiming(node, base);
    const deeper = findRoute(node.routes, labels, current);
    // Alertmanager 语义：命中子树后优先走最深的命中节点，兄弟节点不再参与。
    return deeper ?? current;
  }
  return null;
}

/**
 * 解析一条转换命中的通知策略；未启用策略或未配置任何路由时返回 null，
 * 由调用方沿用历史（规则/级别/升级）渠道解析与即时投递，保证旧配置零变化。
 */
export function resolveAlertNotificationRoute(
  transition: Pick<AlertTransition, 'key' | 'severity'>,
  config: AlertConfig,
): ResolvedAlertNotificationRoute | null {
  const policies = config.notification.policies;
  if (!policies?.enabled || (policies.routes?.length ?? 0) === 0) return null;
  const labels = alertLabelsForTransition(transition, config);
  const root: RouteContext = {
    routeName: 'root',
    receiver: policies.receiver,
    groupBy: policies.groupBy,
    groupWaitSeconds: policies.groupWaitSeconds,
    groupIntervalMinutes: policies.groupIntervalMinutes,
    repeatIntervalMinutes: policies.repeatIntervalMinutes,
  };
  const matched = findRoute(policies.routes, labels, root) ?? root;
  const groupParts = matched.groupBy
    .map((name) => `${name}=${encodeURIComponent(labels[name] ?? '')}`)
    .sort();
  return {
    routeName: matched.routeName,
    receiver: matched.receiver,
    groupBy: matched.groupBy,
    groupWaitMs: matched.groupWaitSeconds * 1_000,
    groupIntervalMs: matched.groupIntervalMinutes * 60_000,
    repeatIntervalMs: matched.repeatIntervalMinutes * 60_000,
    groupKey: `${matched.receiver}|${groupParts.length ? groupParts.join(',') : '*'}`,
    labels,
  };
}

export interface ResolvedAlertReceiver {
  /** true 表示 receiver=default：沿用历史渠道解析。 */
  legacy: boolean;
  channel: AlertDeliveryChannel | null;
  error?: string;
}

export function resolveAlertReceiverChannel(
  receiver: string,
  config: AlertConfig,
): ResolvedAlertReceiver {
  if (!receiver || receiver === 'default') {
    return { legacy: true, channel: null };
  }
  if (receiver === 'none') {
    return { legacy: false, channel: null, error: 'notification_routed_to_none' };
  }
  const point = config.notification.contactPoints?.find((item) => item.name === receiver);
  if (point) return { legacy: false, channel: point.channel };
  if (isAlertDeliveryChannel(receiver)) return { legacy: false, channel: receiver };
  return { legacy: false, channel: null, error: 'notification_receiver_unknown' };
}

/**
 * 抑制规则求值（Alertmanager inhibit_rules）：以当前活跃告警为 source 集合，
 * 对命中 target 且同组 equal 标签相等的待投递转换给出抑制原因。已恢复的
 * resolved 转换不参与抑制，保证恢复通知可达。
 */
export function evaluateAlertInhibitions(
  keys: Record<string, AlertKeyState>,
  transitions: readonly AlertTransition[],
  config: AlertConfig,
): Map<string, string> {
  const result = new Map<string, string>();
  const rules = (config.notification.inhibitions ?? []).filter((rule) => rule.enabled);
  if (!rules.length) return result;
  const active: Array<{ key: string; labels: AlertLabels }> = [];
  for (const [key, keyState] of Object.entries(keys)) {
    if (!keyState?.active) continue;
    active.push({
      key,
      labels: alertLabelsForKey(key, keyState.severity ?? 'warning', config),
    });
  }
  if (!active.length) return result;
  for (const transition of transitions) {
    if (transition.kind === 'resolved') continue;
    if (result.has(transition.key)) continue;
    const targetLabels = alertLabelsForTransition(transition, config);
    for (const rule of rules) {
      if (!alertMatchersMatch(targetLabels, rule.target)) continue;
      const source = active.find(
        (item) =>
          item.key !== transition.key &&
          alertMatchersMatch(item.labels, rule.source) &&
          rule.equal.every(
            (label) => (item.labels[label] ?? '') === (targetLabels[label] ?? ''),
          ),
      );
      if (source) {
        result.set(transition.key, `${rule.name}@${source.key}`);
        break;
      }
    }
  }
  return result;
}

function parseHhMm(value: string): number {
  const [hour, minute] = value.split(':').map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

export interface LocalTimeParts {
  /** ISO 周几：1=周一 … 7=周日 */
  weekday: number;
  minutes: number;
}

export function zonedTimeParts(at: Date, timeZone: string): LocalTimeParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = new Map(
    formatter
      .formatToParts(at)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  const weekday = WEEKDAY_SHORT[parts.get('weekday') ?? ''] ?? 1;
  const minutes = Number(parts.get('hour') ?? 0) * 60 + Number(parts.get('minute') ?? 0);
  return { weekday, minutes };
}

/** 判断静音时段在给定时刻是否生效；支持跨午夜（此时按起始日判断周几）。 */
export function muteTimingActiveAt(
  timing: Pick<AlertMuteTimingConfig, 'weekdays' | 'startTime' | 'endTime' | 'timezone'>,
  at: Date,
): boolean {
  const start = parseHhMm(timing.startTime);
  const end = parseHhMm(timing.endTime);
  if (start === end) return false;
  const { weekday, minutes } = zonedTimeParts(at, timing.timezone || 'UTC');
  const overnight = start > end;
  const inRange = overnight
    ? minutes >= start || minutes < end
    : minutes >= start && minutes < end;
  if (!inRange) return false;
  const effectiveWeekday = overnight && minutes < end
    ? (weekday === 1 ? 7 : weekday - 1)
    : weekday;
  return timing.weekdays.includes(effectiveWeekday);
}

/**
 * Grafana mute timing 语义：命中 matcher 且处于周期静音时段时，返回该时段；
 * 由通知策略层抑制投递但保留评估、事故与状态。
 */
export function evaluateAlertMuteTiming(
  transition: Pick<AlertTransition, 'key' | 'severity' | 'at'>,
  config: AlertConfig,
  at: Date = new Date(transition.at),
): AlertMuteTimingConfig | null {
  const timings = config.notification.muteTimings ?? [];
  if (!timings.length) return null;
  const labels = alertLabelsForTransition(transition, config);
  for (const timing of timings) {
    if (!timing.enabled) continue;
    if (!alertMatchersMatch(labels, timing.matchers)) continue;
    if (muteTimingActiveAt(timing, at)) return timing;
  }
  return null;
}

export function isAlertInhibitionRule(
  rule: AlertInhibitionRuleConfig | undefined,
): rule is AlertInhibitionRuleConfig {
  return Boolean(rule?.name && rule.source?.length && rule.target?.length);
}
