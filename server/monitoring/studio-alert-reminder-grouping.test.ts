import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_ALERT_CONFIG } from './alert-config.js';
import { createWarningReminderGroups, deliverAndRecordTransition } from './studio-alert-notification-policy.js';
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
