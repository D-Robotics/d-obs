/**
 * 通知策略投递节奏回归：group_wait / group_interval / repeat_interval、
 * Grafana mute timings 与 Alertmanager inhibition 在 deliverAndRecordTransition
 * 上的真实行为（状态机重试标记、分组状态持久化、恢复不被延迟）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_ALERT_CONFIG } from './alert-config.js';
import { deliverAndRecordTransition } from './studio-alert-notification-policy.js';
import { alertTransitionChannel } from './studio-alert-delivery.js';
import type { AlertTransition, AlertWorkerState } from './studio-alert-state.js';

const T0 = '2026-12-22T10:00:00.000Z';

function policyConfig(overrides: {
  groupWaitSeconds?: number;
  groupIntervalMinutes?: number;
  repeatIntervalMinutes?: number;
  routes?: typeof DEFAULT_ALERT_CONFIG.notification.policies.routes;
} = {}) {
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  config.notification.channel = 'feishu';
  config.notification.enabled = true;
  config.notification.shadowMode = false;
  config.notification.feishuWebhookUrl = 'https://example.invalid/feishu';
  config.notification.policies = {
    enabled: true,
    receiver: 'default',
    groupBy: ['source'],
    groupWaitSeconds: overrides.groupWaitSeconds ?? 0,
    groupIntervalMinutes: overrides.groupIntervalMinutes ?? 5,
    repeatIntervalMinutes: overrides.repeatIntervalMinutes ?? 30,
    routes: overrides.routes ?? [{ name: 'all', matchers: [], receiver: 'default' }],
  };
  return config;
}

function opened(
  key: AlertTransition['key'],
  at: string,
  severity: AlertTransition['severity'] = 'warning',
  kind: AlertTransition['kind'] = 'opened',
): AlertTransition {
  return { at, kind, key, severity, title: key, summary: `summary:${key}` };
}

function stateFor(
  keys: Record<string, { severity?: AlertTransition['severity']; notified?: boolean }>,
): AlertWorkerState {
  return {
    version: 1,
    keys: Object.fromEntries(Object.entries(keys).map(([key, value]) => [key, {
      active: true,
      notified: value.notified ?? false,
      failureStreak: 1,
      successStreak: 0,
      severity: value.severity ?? 'warning',
    }])),
  };
}

function recorder() {
  const sent: AlertTransition[] = [];
  const send = async (transition: AlertTransition) => {
    sent.push(transition);
    return { delivered: true, channel: 'feishu', attempts: 1 };
  };
  return { sent, send };
}

test('group_wait：首次触发先等待，到点后下一轮才投递且不写失败冷却', async () => {
  const config = policyConfig({ groupWaitSeconds: 60 });
  const state = stateFor({ 'api-5xx-spike': {} });
  const { sent, send } = recorder();

  const first = await deliverAndRecordTransition(
    state, opened('api-5xx-spike', T0), [opened('api-5xx-spike', T0)], config, undefined, send,
  );
  assert.equal(first.delivered, false);
  assert.equal(first.error, 'group_wait_pending');
  assert.equal(sent.length, 0);
  assert.equal(state.keys['api-5xx-spike']?.notified, false);
  assert.equal(state.keys['api-5xx-spike']?.lastAttemptAt, undefined, '等待期不写冷却，下一轮才能补发');
  assert.equal(Object.keys(state.notificationGroups ?? {}).length, 1);
  assert.equal(Object.values(state.notificationGroups ?? {})[0]?.lastNotifiedAt, undefined);

  const t1 = '2026-12-22T10:01:00.000Z';
  const second = await deliverAndRecordTransition(
    state, opened('api-5xx-spike', t1), [opened('api-5xx-spike', t1)], config, undefined, send,
  );
  assert.equal(second.delivered, true);
  assert.equal(sent.length, 1);
  assert.equal(state.keys['api-5xx-spike']?.notified, true);
  assert.equal(Object.values(state.notificationGroups ?? {})[0]?.lastNotifiedAt, t1);
});

test('group_interval：同组新告警在间隔内合并等待，达到间隔后才投递', async () => {
  const config = policyConfig({ groupIntervalMinutes: 5 });
  const state = stateFor({ 'api-5xx-spike': {}, 'slo-error-budget-burn': {} });
  const { sent, send } = recorder();

  const first = await deliverAndRecordTransition(
    state, opened('api-5xx-spike', T0), [opened('api-5xx-spike', T0)], config, undefined, send,
  );
  assert.equal(first.delivered, true);

  // 同源（service/rdkstudio-web）的另一条告警，2 分钟后到达，仍在 5 分钟 group_interval 内。
  const t2 = '2026-12-22T10:02:00.000Z';
  const deferred = await deliverAndRecordTransition(
    state,
    opened('slo-error-budget-burn', t2),
    [opened('slo-error-budget-burn', t2)],
    config, undefined, send,
  );
  assert.equal(deferred.delivered, false);
  assert.equal(deferred.error, 'group_interval_pending');
  assert.equal(sent.length, 1);
  assert.equal(state.keys['slo-error-budget-burn']?.lastAttemptAt, undefined);

  const t5 = '2026-12-22T10:05:00.000Z';
  const delivered = await deliverAndRecordTransition(
    state,
    opened('slo-error-budget-burn', t5),
    [opened('slo-error-budget-burn', t5)],
    config, undefined, send,
  );
  assert.equal(delivered.delivered, true);
  assert.equal(sent.length, 2);
});

test('repeat_interval：提醒周期内不重发，超过后才投递；恢复通知不被 group_interval 延迟', async () => {
  const config = policyConfig({ repeatIntervalMinutes: 30, groupIntervalMinutes: 5 });
  const state = stateFor({ 'api-5xx-spike': { notified: true } });
  const { sent, send } = recorder();
  const t0 = opened('api-5xx-spike', T0);
  assert.equal((await deliverAndRecordTransition(state, t0, [t0], config, undefined, send)).delivered, true);

  const earlyReminder = opened('api-5xx-spike', '2026-12-22T10:10:00.000Z', 'warning', 'reminder');
  const early = await deliverAndRecordTransition(state, earlyReminder, [earlyReminder], config, undefined, send);
  assert.equal(early.error, 'repeat_interval_pending');
  assert.equal(sent.length, 1);

  const dueReminder = opened('api-5xx-spike', '2026-12-22T10:31:00.000Z', 'warning', 'reminder');
  assert.equal(
    (await deliverAndRecordTransition(state, dueReminder, [dueReminder], config, undefined, send)).delivered,
    true,
  );
  assert.equal(sent.length, 2);

  // 刚投递 10 秒后的恢复通知立即发出（Alertmanager 对 resolved 不做 group_interval 排队）。
  const resolved = opened('api-5xx-spike', '2026-12-22T10:31:10.000Z', 'warning', 'resolved');
  assert.equal(
    (await deliverAndRecordTransition(state, resolved, [resolved], config, undefined, send)).delivered,
    true,
  );
  assert.equal(sent.length, 3);
});

test('mute timing 命中时抑制投递且不写冷却，时段外立即恢复投递', async () => {
  const config = policyConfig();
  config.notification.muteTimings = [{
    name: 'weeknight-api',
    enabled: true,
    matchers: [{ name: 'rule', op: '=', value: 'api-5xx-spike' }],
    weekdays: [2],
    startTime: '18:00',
    endTime: '20:00',
    timezone: 'Asia/Shanghai',
  }];
  const state = stateFor({ 'api-5xx-spike': {} });
  const { sent, send } = recorder();

  // 2026-12-22 周二 18:00（上海）= 10:00Z，处于静音时段。
  const muted = await deliverAndRecordTransition(
    state, opened('api-5xx-spike', T0), [opened('api-5xx-spike', T0)], config, undefined, send,
  );
  assert.equal(muted.delivered, false);
  assert.equal(muted.error, 'mute_timing:weeknight-api');
  assert.equal(sent.length, 0);
  assert.equal(state.keys['api-5xx-spike']?.lastAttemptAt, undefined);

  const after = '2026-12-22T13:00:00.000Z'; // 上海 21:00，时段外
  const delivered = await deliverAndRecordTransition(
    state, opened('api-5xx-spike', after), [opened('api-5xx-spike', after)], config, undefined, send,
  );
  assert.equal(delivered.delivered, true);
  assert.equal(sent.length, 1);
});

test('inhibition 生效时目标告警不投递，恢复通知照常送达', async () => {
  const config = policyConfig();
  const state = stateFor({
    'api-5xx-spike': { severity: 'critical', notified: true },
    'slo-error-budget-burn': { severity: 'warning', notified: false },
  });
  const { sent, send } = recorder();

  const warning = opened('slo-error-budget-burn', T0, 'warning');
  const inhibited = await deliverAndRecordTransition(state, warning, [warning], config, undefined, send);
  assert.equal(inhibited.delivered, false);
  assert.match(inhibited.error ?? '', /^inhibited_by:同源严重告警抑制普通告警@api-5xx-spike$/);
  assert.equal(sent.length, 0);

  const resolved = opened('slo-error-budget-burn', '2026-12-22T10:05:00.000Z', 'warning', 'resolved');
  const delivered = await deliverAndRecordTransition(state, resolved, [resolved], config, undefined, send);
  assert.equal(delivered.delivered, true);
  assert.equal(sent.length, 1);
});

test('策略 receiver 指向 contact point 时路由到其渠道', () => {
  const config = policyConfig({
    routes: [
      {
        name: 'critical-to-slack',
        matchers: [{ name: 'severity', op: '=', value: 'critical' }],
        receiver: 'oncall-slack',
      },
    ],
  });
  config.notification.contactPoints = [{ name: 'oncall-slack', channel: 'slack' }];
  assert.deepEqual(
    alertTransitionChannel(opened('api-5xx-spike', T0, 'critical'), config),
    { channel: 'slack' },
  );
  // 未命中时回落根策略 receiver=default，沿用历史渠道解析（notification.channel=feishu）。
  assert.deepEqual(
    alertTransitionChannel(opened('api-5xx-spike', T0, 'warning'), config),
    { channel: 'feishu' },
  );
});
