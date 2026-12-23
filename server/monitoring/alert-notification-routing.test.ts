/**
 * 通知策略引擎回归：Alertmanager route / inhibit_rules 与 Grafana notification
 * policies / contact points / mute timings 的语义与边界。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_ALERT_CONFIG, mergeAndValidateAlertConfig, normalizeStoredAlertConfig } from './alert-config.js';
import {
  alertLabelMatcherMatches,
  alertLabelsForTransition,
  evaluateAlertInhibitions,
  evaluateAlertMuteTiming,
  muteTimingActiveAt,
  resolveAlertNotificationRoute,
  resolveAlertReceiverChannel,
} from './alert-notification-routing.js';
import { createAlertNotificationGroups } from './studio-alert-notification-policy.js';
import type { AlertTransition } from './studio-alert-state.js';

function opened(
  key: AlertTransition['key'],
  severity: AlertTransition['severity'],
  at = '2026-12-22T10:00:00.000Z',
): AlertTransition {
  return { at, kind: 'opened', key, severity, title: key, summary: 'synthetic fixture' };
}

test('标签投影与 matcher 运算符（全锚定正则、否定与相等）', () => {
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  const labels = alertLabelsForTransition(opened('api-5xx-spike', 'critical'), config);
  assert.equal(labels.rule, 'api-5xx-spike');
  assert.equal(labels.severity, 'critical');
  assert.equal(labels.source, 'service/rdkstudio-web');
  assert.equal(labels.environment, 'production');
  assert.ok(labels.category.length > 0);
  assert.equal(alertLabelMatcherMatches(labels, { name: 'rule', op: '=', value: 'api-5xx-spike' }), true);
  assert.equal(alertLabelMatcherMatches(labels, { name: 'rule', op: '!=', value: 'nginx-5xx-log' }), true);
  assert.equal(alertLabelMatcherMatches(labels, { name: 'rule', op: '=~', value: 'api-.*' }), true);
  // Alertmanager 语义：正则对整个标签值锚定，不做子串匹配。
  assert.equal(alertLabelMatcherMatches(labels, { name: 'rule', op: '=~', value: '5xx' }), false);
  assert.equal(alertLabelMatcherMatches(labels, { name: 'rule', op: '=~', value: '.*5xx.*' }), true);
  assert.equal(alertLabelMatcherMatches(labels, { name: 'rule', op: '!~', value: 'nginx-.*' }), true);
  // 损坏的正则按不匹配处理，不让一条坏配置拖垮投递循环。
  assert.equal(alertLabelMatcherMatches(labels, { name: 'rule', op: '=~', value: '[' }), false);
});

test('路由树：首个子路由命中后走最深匹配，未显式设置项继承父级，未命中回落根策略', () => {
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  config.notification.policies = {
    enabled: true,
    receiver: 'default',
    groupBy: ['source'],
    groupWaitSeconds: 30,
    groupIntervalMinutes: 5,
    repeatIntervalMinutes: 180,
    routes: [
      {
        name: 'critical',
        matchers: [{ name: 'severity', op: '=', value: 'critical' }],
        receiver: 'default',
        groupWaitSeconds: 0,
        groupIntervalMinutes: 2,
        repeatIntervalMinutes: 60,
        routes: [
          {
            name: 'db-critical',
            matchers: [
              { name: 'rule', op: '=~', value: 'central-.*' },
              { name: 'category', op: '=', value: 'probe' },
            ],
            receiver: 'db-oncall',
            repeatIntervalMinutes: 15,
          },
        ],
      },
      {
        name: 'warnings',
        matchers: [{ name: 'severity', op: '=', value: 'warning' }],
        receiver: 'default',
        repeatIntervalMinutes: 240,
      },
    ],
  };
  config.notification.contactPoints = [{ name: 'db-oncall', channel: 'slack' }];

  const dbCritical = resolveAlertNotificationRoute(opened('central-database', 'critical'), config);
  assert.equal(dbCritical?.routeName, 'db-critical');
  assert.equal(dbCritical?.receiver, 'db-oncall');
  // 继承父级 critical 的 group_wait=0 / group_interval=2，覆盖 repeat_interval=15。
  assert.equal(dbCritical?.groupWaitMs, 0);
  assert.equal(dbCritical?.groupIntervalMs, 2 * 60_000);
  assert.equal(dbCritical?.repeatIntervalMs, 15 * 60_000);

  const critical = resolveAlertNotificationRoute(opened('nginx-5xx-log', 'critical'), config);
  assert.equal(critical?.routeName, 'critical');
  assert.equal(critical?.repeatIntervalMs, 60 * 60_000);
  assert.equal(critical?.groupWaitMs, 0);

  const warning = resolveAlertNotificationRoute(opened('api-5xx-spike', 'warning'), config);
  assert.equal(warning?.routeName, 'warnings');
  assert.equal(warning?.repeatIntervalMs, 240 * 60_000);
  assert.equal(warning?.groupWaitMs, 30_000);
  // 未显式设置的 groupInterval 继承根。
  assert.equal(warning?.groupIntervalMs, 5 * 60_000);

  // 同源不同规则默认共用 groupKey；groupBy 改为 rule 后拆开。
  assert.equal(
    resolveAlertNotificationRoute(opened('api-5xx-spike', 'warning'), config)?.groupKey,
    resolveAlertNotificationRoute(opened('slo-error-budget-burn', 'warning'), config)?.groupKey,
  );
  config.notification.policies.groupBy = ['rule'];
  config.notification.policies.routes = [{ name: 'all', matchers: [], receiver: 'default' }];
  assert.equal(resolveAlertNotificationRoute(opened('api-5xx-spike', 'warning'), config)?.groupKey,
    'default|rule=api-5xx-spike');
});

test('未配置路由或关闭策略时返回 null，沿用历史渠道与即时投递', () => {
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  assert.equal(resolveAlertNotificationRoute(opened('api-5xx-spike', 'critical'), config), null);
  config.notification.policies.routes = [
    { name: 'all', matchers: [], receiver: 'feishu' },
  ];
  assert.ok(resolveAlertNotificationRoute(opened('api-5xx-spike', 'critical'), config));
  config.notification.policies.enabled = false;
  assert.equal(resolveAlertNotificationRoute(opened('api-5xx-spike', 'critical'), config), null);
});

test('contact points 与内置 receiver 解析：default 沿用历史，none 静默，未知名报错', () => {
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  config.notification.contactPoints = [{ name: 'oncall', channel: 'slack' }];
  assert.deepEqual(resolveAlertReceiverChannel('oncall', config), { legacy: false, channel: 'slack' });
  assert.deepEqual(resolveAlertReceiverChannel('feishu', config), { legacy: false, channel: 'feishu' });
  assert.deepEqual(resolveAlertReceiverChannel('default', config), { legacy: true, channel: null });
  assert.deepEqual(resolveAlertReceiverChannel('none', config), {
    legacy: false,
    channel: null,
    error: 'notification_routed_to_none',
  });
  assert.deepEqual(resolveAlertReceiverChannel('missing', config), {
    legacy: false,
    channel: null,
    error: 'notification_receiver_unknown',
  });
});

test('抑制规则：同源 critical 抑制 warning，不同源/已恢复转换不受抑制', () => {
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  const keys = {
    'api-5xx-spike': {
      active: true, notified: true, failureStreak: 3, successStreak: 0, severity: 'critical' as const,
    },
    'nginx-5xx-log': {
      active: true, notified: true, failureStreak: 2, successStreak: 0, severity: 'warning' as const,
    },
  };
  const warningSameSource = opened('slo-error-budget-burn', 'warning');
  const warningOtherSource = opened('agent-model-target-degraded', 'warning');
  const resolvedSameSource = { ...warningSameSource, kind: 'resolved' as const };
  const inhibited = evaluateAlertInhibitions(
    keys,
    [warningSameSource, warningOtherSource, resolvedSameSource],
    config,
  );
  assert.match(inhibited.get('slo-error-budget-burn') ?? '', /^同源严重告警抑制普通告警@api-5xx-spike$/);
  assert.equal(inhibited.has('agent-model-target-degraded'), false);
  assert.equal(inhibited.has(warningSameSource.key), true);

  // 规则禁用后不再抑制。
  config.notification.inhibitions[0]!.enabled = false;
  assert.equal(evaluateAlertInhibitions(keys, [warningSameSource], config).size, 0);
});

test('周期静音时段：时区、周几、跨午夜与 matcher 匹配', () => {
  const timing = {
    weekdays: [1, 2, 3, 4, 5],
    startTime: '22:00',
    endTime: '06:00',
    timezone: 'Asia/Shanghai',
  };
  // 周二 23:00（上海）= 15:00Z → 生效
  assert.equal(muteTimingActiveAt(timing, new Date('2026-12-22T15:00:00Z')), true);
  // 周三 01:00（上海）= 周二 17:00Z → 跨午夜按起始日（周二）生效
  assert.equal(muteTimingActiveAt(timing, new Date('2026-12-22T17:00:00Z')), true);
  // 周二 20:00（上海）→ 不生效
  assert.equal(muteTimingActiveAt(timing, new Date('2026-12-22T12:00:00Z')), false);
  // 周日 01:00（上海）→ 对应周六，不在工作日列表
  assert.equal(muteTimingActiveAt(timing, new Date('2026-12-26T17:00:00Z')), false);

  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  config.notification.muteTimings = [{
    name: 'weeknight-web', enabled: true,
    matchers: [{ name: 'source', op: '=', value: 'service/rdkstudio-web' }],
    ...timing,
  }];
  const inWindow = opened('api-5xx-spike', 'warning', '2026-12-22T15:00:00.000Z');
  assert.equal(evaluateAlertMuteTiming(inWindow, config)?.name, 'weeknight-web');
  assert.equal(evaluateAlertMuteTiming({ ...inWindow, at: '2026-12-22T12:00:00.000Z' }, config), null);
  const otherSource = opened('nginx-5xx-log', 'warning', '2026-12-22T15:00:00.000Z');
  assert.equal(evaluateAlertMuteTiming(otherSource, config), null);
});

test('策略 groupBy 控制同轮合并边界', () => {
  const warningA = opened('api-5xx-spike', 'warning');
  const warningB = opened('slo-error-budget-burn', 'warning');
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  config.notification.channel = 'feishu';
  assert.equal(createAlertNotificationGroups([warningA, warningB], config, () => false).byTransition.size > 0, true);
  config.notification.policies.routes = [{ name: 'all', matchers: [], receiver: 'default' }];
  assert.equal(createAlertNotificationGroups([warningA, warningB], config, () => false).byTransition.size > 0, true);
  config.notification.policies.groupBy = ['rule'];
  assert.equal(createAlertNotificationGroups([warningA, warningB], config, () => false).byTransition.size, 0);
});

test('配置校验：旧配置自动补齐默认策略，非法正则/重复联系人/未知 receiver 被拒绝', () => {
  const legacy = normalizeStoredAlertConfig({ version: 1, updatedAt: null, rules: {} });
  assert.equal(legacy.notification.policies.enabled, true);
  assert.deepEqual(legacy.notification.policies.routes, []);
  assert.equal(legacy.notification.inhibitions.length, 1);
  assert.deepEqual(legacy.notification.contactPoints, []);
  assert.deepEqual(legacy.notification.muteTimings, []);

  const base = structuredClone(DEFAULT_ALERT_CONFIG);
  assert.doesNotThrow(() => mergeAndValidateAlertConfig(base, {
    notification: {
      policies: {
        ...base.notification.policies,
        routes: [{ name: 'critical', matchers: [{ name: 'severity', op: '=', value: 'critical' }], receiver: 'default' }],
      },
    },
  }));
  assert.throws(() => mergeAndValidateAlertConfig(base, {
    notification: {
      policies: {
        ...base.notification.policies,
        routes: [{ name: 'bad', matchers: [{ name: 'rule', op: '=~', value: '[' }], receiver: 'default' }],
      },
    },
  }), /无效的正则表达式/);
  assert.throws(() => mergeAndValidateAlertConfig(base, {
    notification: {
      contactPoints: [
        { name: 'oncall', channel: 'slack' },
        { name: 'oncall', channel: 'feishu' },
      ],
    },
  }), /联系人名称重复/);
  assert.throws(() => mergeAndValidateAlertConfig(base, {
    notification: {
      policies: {
        ...base.notification.policies,
        routes: [{ name: 'unknown', matchers: [], receiver: 'nobody' }],
      },
    },
  }), /未知的通知接收方/);
  assert.throws(() => mergeAndValidateAlertConfig(base, {
    notification: {
      muteTimings: [{
        name: 'bad-tz', enabled: true, matchers: [], weekdays: [1],
        startTime: '22:00', endTime: '06:00', timezone: 'Mars/Olympus',
      }],
    },
  }), /无效的时区/);
});
