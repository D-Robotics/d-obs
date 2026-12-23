import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_ALERT_CONFIG } from './alert-config.js';
import {
  alertNotificationSourceGroup,
  createAlertNotificationGroups,
  createWarningReminderGroups,
  deliverAndRecordTransition,
} from './studio-alert-notification-policy.js';
import type { AlertTransition, AlertWorkerState } from './studio-alert-state.js';

function reminder(key: AlertTransition['key']): AlertTransition {
  return { at: '2026-11-25T11:00:00.000Z', kind: 'reminder', severity: 'warning', key, title: key, summary: 'Synthetic unit fixture' };
}

test('same destination gateway warnings share one card after a confirmed delivery', async () => {
  const current = reminder('gateway-request-quality');
  const related = reminder('agent-model-target-degraded');
  const critical = { ...reminder('external-dns'), severity: 'critical' as const };
  const transitions = [current, related, critical];
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  const grouping = createWarningReminderGroups(transitions, config, () => false);
  const state: AlertWorkerState = { version: 1, keys: Object.fromEntries(transitions.map(row => [row.key, { active: true, failureStreak: 1, successStreak: 0, notified: true }])) };
  const sent: AlertTransition[] = [];
  const send = async (sentTransition: AlertTransition) => {
    sent.push(sentTransition);
    return { delivered: true, channel: 'feishu', attempts: 1 };
  };
  for (const transition of transitions) {
    const delivery = await deliverAndRecordTransition(state, transition, transitions, config, grouping, send);
    assert.equal(delivery.delivered, transition !== related);
    if (transition === related) assert.equal(delivery.error, 'related_warning_reminder_grouped');
  }
  assert.deepEqual(sent.map(row => row.key), [current.key, critical.key]);
  assert.match(sent[0]!.summary, /agent-model-target-degraded/);
  assert.equal(state.notificationHistory?.length, 2);
});

test('同源告警同一轮合并为一张汇总通知，其余成员标记已覆盖', async () => {
  const opened = (key: AlertTransition['key'], severity: AlertTransition['severity']): AlertTransition => ({
    at: '2026-12-22T10:00:00.000Z', kind: 'opened', severity, key, title: `title:${key}`, summary: `summary:${key}`,
  });
  const primary = opened('api-5xx-spike', 'critical');
  const sibling = opened('slo-error-budget-burn', 'warning');
  const otherSource = opened('nginx-5xx-log', 'critical');
  const transitions = [primary, sibling, otherSource];
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  config.notification.channel = 'feishu';
  config.notification.enabled = true;
  config.notification.shadowMode = false;
  config.notification.feishuWebhookUrl = 'https://example.invalid/feishu';
  const grouping = createAlertNotificationGroups(transitions, config, () => false);
  assert.equal(grouping.byTransition.has(primary), true);
  assert.equal(grouping.byTransition.has(sibling), true);
  assert.equal(grouping.byTransition.has(otherSource), false);

  const state: AlertWorkerState = {
    version: 1,
    keys: Object.fromEntries(transitions.map(row => [row.key, { active: true, failureStreak: 1, successStreak: 0, notified: false }])),
  };
  const sent: AlertTransition[] = [];
  const send = async (row: AlertTransition) => {
    sent.push(row);
    return { delivered: true, channel: 'feishu', attempts: 1 };
  };
  const first = await deliverAndRecordTransition(state, primary, transitions, config, grouping, send);
  const second = await deliverAndRecordTransition(state, sibling, transitions, config, grouping, send);
  const third = await deliverAndRecordTransition(state, otherSource, transitions, config, grouping, send);
  assert.equal(first.delivered, true);
  assert.equal(second.delivered, false);
  assert.equal(second.error, 'same_source_alert_grouped');
  assert.equal(third.delivered, true);
  assert.deepEqual(sent.map(row => row.key), ['api-5xx-spike', 'nginx-5xx-log']);
  assert.match(sent[0]!.summary, /slo-error-budget-burn/);
  assert.match(sent[0]!.summary, /同源关联告警 1 条/);
  assert.equal(state.keys['slo-error-budget-burn']?.notified, true);
  assert.equal(state.keys['slo-error-budget-burn']?.lastNotifiedAt, '2026-12-22T10:00:00.000Z');
  assert.equal(state.notificationHistory?.length, 2);
});

test('分组按同源目标与同一渠道隔离，恢复通知不与异常通知混包', () => {
  const key = (k: AlertTransition['key'], kind: AlertTransition['kind'] = 'opened'): AlertTransition => ({
    at: '2026-12-22T10:00:00.000Z', kind, severity: 'warning', key: k, title: k, summary: 's',
  });
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  config.notification.channel = 'feishu';
  assert.equal(alertNotificationSourceGroup('api-5xx-spike'), 'service/rdkstudio-web');
  assert.equal(alertNotificationSourceGroup('slo-error-budget-burn'), 'service/rdkstudio-web');
  assert.equal(alertNotificationSourceGroup('t.acme.api-5xx-spike'), 'service/rdkstudio-web@acme');
  assert.equal(alertNotificationSourceGroup('nginx-5xx-log'), 'gateway/nginx');

  // 同源但不同生命周期阶段（opened vs resolved）不混包。
  assert.equal(
    createAlertNotificationGroups([key('api-5xx-spike'), key('slo-error-budget-burn', 'resolved')], config, () => false)
      .byTransition.size,
    0,
  );
  // 同源但渠道不同不混包。
  config.rules['slo-error-budget-burn'].notificationChannel = 'slack';
  assert.equal(
    createAlertNotificationGroups([key('api-5xx-spike'), key('slo-error-budget-burn')], config, () => false)
      .byTransition.size,
    0,
  );
  // 维护抑制中的规则不参与分组。
  config.rules['slo-error-budget-burn'].notificationChannel = 'default';
  const plan = createAlertNotificationGroups(
    [key('api-5xx-spike'), key('slo-error-budget-burn')],
    config,
    (alertKey) => alertKey === 'slo-error-budget-burn',
  );
  assert.equal(plan.byTransition.size, 0);
  // 同源恢复通知可合并为一张恢复摘要。
  assert.equal(
    createAlertNotificationGroups(
      [key('api-5xx-spike', 'resolved'), key('slo-error-budget-burn', 'resolved')],
      config,
      () => false,
    ).byTransition.size,
    2,
  );
});

test('delivery failure, maintenance, distinct routes and recovery retain their independent semantics', async () => {
  const a = reminder('gateway-request-quality');
  const b = reminder('agent-model-target-degraded');
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  assert.equal(createWarningReminderGroups([a, b], config, key => key === b.key).byTransition.size, 0);
  assert.equal(createWarningReminderGroups([a, { ...b, kind: 'resolved' }], config, () => false).byTransition.size, 0);
  config.rules[b.key].notificationChannel = 'slack';
  assert.equal(createWarningReminderGroups([a, b], config, () => false).byTransition.size, 0);
  config.rules[b.key].notificationChannel = 'default';
  const transitions = [a, b];
  const grouping = createWarningReminderGroups(transitions, config, () => false);
  const state: AlertWorkerState = { version: 1, keys: Object.fromEntries(transitions.map(row => [row.key, { active: true, failureStreak: 1, successStreak: 0, notified: true }])) };
  let calls = 0;
  const send = async () => ({ delivered: ++calls === 2, channel: 'feishu', attempts: 1 });
  await deliverAndRecordTransition(state, a, transitions, config, grouping, send);
  assert.equal((await deliverAndRecordTransition(state, b, transitions, config, grouping, send)).delivered, true);
  assert.equal(calls, 2);
});
