import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_ALERT_CONFIG, ALERT_RULE_DEFINITIONS, alertRuleObjectTarget } from './alert-config.js';
import {
  EDGE_DEVICE_OFFLINE_RULE_KEY,
  buildEdgeDeviceOfflineObservation,
  collectEdgeDeviceOfflineObservation,
  summarizeEdgeDeviceOffline,
  type EdgeDeviceLike,
} from './edge-device-offline.js';
import { reconcileAlertState, type AlertWorkerState } from './studio-alert-state.js';

const NOW = Date.parse('2026-12-24T08:00:00.000Z');
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const device = (deviceId: string, minutesAgo: number | null, extra: Partial<EdgeDeviceLike> = {}): EdgeDeviceLike => ({
  deviceId,
  status: 'active',
  lastSeenAt: minutesAgo == null ? null : iso(minutesAgo),
  createdAt: iso(120),
  ...extra,
});

test('edge-device-offline is registered in definitions, defaults and object bindings', () => {
  const def = ALERT_RULE_DEFINITIONS.find((item) => item.key === EDGE_DEVICE_OFFLINE_RULE_KEY);
  assert.ok(def, 'rule definition exists');
  assert.deepEqual(def?.fields, ['threshold', 'criticalThreshold']);
  assert.equal(DEFAULT_ALERT_CONFIG.rules[EDGE_DEVICE_OFFLINE_RULE_KEY].threshold, 5);
  assert.equal(DEFAULT_ALERT_CONFIG.rules[EDGE_DEVICE_OFFLINE_RULE_KEY].criticalThreshold, 15);
  assert.equal(alertRuleObjectTarget(EDGE_DEVICE_OFFLINE_RULE_KEY), 'device/edge-fleet');
});

test('offline device rule: online fleet is healthy, silent device warns, long silence is critical', () => {
  const healthy = summarizeEdgeDeviceOffline([device('rdk-x5-01', 0), device('rdk-s100-01', 2)], NOW, 5, 15);
  assert.equal(healthy.unhealthy, false);
  assert.equal(healthy.unknown, false);
  assert.equal(healthy.severity, 'warning');
  assert.match(healthy.summary, /2 台边缘设备在线/);

  const warning = summarizeEdgeDeviceOffline([device('rdk-x5-01', 6)], NOW, 5, 15);
  assert.equal(warning.unhealthy, true);
  assert.equal(warning.severity, 'warning');
  assert.match(warning.summary, /rdk-x5-01（6 分钟）/);

  const critical = summarizeEdgeDeviceOffline([device('rdk-x5-01', 20), device('rdk-s100-01', 1)], NOW, 5, 15);
  assert.equal(critical.unhealthy, true);
  assert.equal(critical.severity, 'critical');
  assert.equal(critical.offline.length, 1);
  assert.match(critical.summary, /1\/2 台边缘设备离线/);
});

test('disabled devices are ignored; never-seen devices age from createdAt', () => {
  const result = summarizeEdgeDeviceOffline([
    device('rdk-disabled', 999, { status: 'disabled' }),
    device('rdk-never', null, { createdAt: iso(30) }),
  ], NOW, 5, 15);
  assert.equal(result.activeCount, 1);
  assert.equal(result.offline.length, 1);
  assert.equal(result.offline[0].deviceId, 'rdk-never');
  assert.equal(result.offline[0].lastSeenAt, null);
  assert.equal(result.severity, 'critical');
});

test('empty fleet and unreadable store are unknown rather than false alarms', async () => {
  const empty = summarizeEdgeDeviceOffline([], NOW, 5, 15);
  assert.equal(empty.unknown, true);
  assert.equal(empty.unhealthy, false);

  const observation = buildEdgeDeviceOfflineObservation(DEFAULT_ALERT_CONFIG, [], NOW);
  assert.equal(observation.unknown, true);
  assert.equal(observation.unhealthy, false);

  const collected = await collectEdgeDeviceOfflineObservation(DEFAULT_ALERT_CONFIG, { devices: [], nowMs: NOW });
  assert.equal(collected.unknown, true);
  assert.equal(collected.unhealthy, false);
});

test('observation integrates with the alert state machine (open -> resolve)', () => {
  let state: AlertWorkerState = { version: 1, keys: {} };
  const offline = buildEdgeDeviceOfflineObservation(DEFAULT_ALERT_CONFIG, [device('rdk-x5-01', 20)], NOW);
  const opened = reconcileAlertState(state, [offline], new Date(NOW), { remindersEnabled: false });
  state = opened.state;
  assert.equal(opened.transitions.length, 1);
  assert.equal(opened.transitions[0].kind, 'opened');
  assert.equal(opened.transitions[0].severity, 'critical');

  const online = buildEdgeDeviceOfflineObservation(DEFAULT_ALERT_CONFIG, [device('rdk-x5-01', 0)], NOW + 60_000);
  const firstRecovery = reconcileAlertState(state, [online], new Date(NOW + 60_000), { remindersEnabled: false });
  const secondRecovery = reconcileAlertState(firstRecovery.state, [online], new Date(NOW + 120_000), { remindersEnabled: false });
  assert.equal(secondRecovery.transitions.some((item) => item.kind === 'resolved'), true);
});
