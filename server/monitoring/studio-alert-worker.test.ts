/**
 * 通知预算优先级排序回归测试：critical 新开/升级必须排在 warning 提醒与
 * 恢复之前，同级内保持 reconcile 的稳定产出顺序。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { DEFAULT_ALERT_CONFIG } from './alert-config.js';
import { deliverAndRecordTransition, shouldCoalesceSyntheticTransition } from './studio-alert-notification-policy.js';
import { assertStatePathWritable, prioritizeAlertTransitions } from './studio-alert-worker.js';
import type { AlertTransition, AlertWorkerState } from './studio-alert-state.js';

function transition(
  kind: AlertTransition['kind'],
  severity: AlertTransition['severity'],
  key: string,
): AlertTransition {
  return {
    kind,
    key,
    title: key,
    severity,
    summary: '',
    at: '2026-09-15T00:00:00Z',
  } as AlertTransition;
}

test('critical opened/escalated 排在 warning 之前，resolved 最后', () => {
  const input = [
    transition('resolved', 'critical', 'r'),
    transition('reminder', 'warning', 'm'),
    transition('opened', 'warning', 'w-open'),
    transition('opened', 'critical', 'c-open'),
    transition('escalated', 'critical', 'c-esc'),
    transition('escalated', 'warning', 'w-esc'),
  ];
  const output = prioritizeAlertTransitions(input);
  assert.deepEqual(
    output.map((t) => `${t.kind}:${t.key}`),
    ['opened:c-open', 'escalated:c-esc', 'escalated:w-esc', 'opened:w-open', 'reminder:m', 'resolved:r'],
  );
});

test('已有 15 条普通通知时给高级首报和升级保留额度，失败不计入上限', async () => {
  const warning = transition('opened', 'warning', 'api-5xx-spike');
  const critical = transition('opened', 'critical', 'postgres-error-log');
  const escalation = transition('escalated', 'critical', 'postgres-error-log');
  const state: AlertWorkerState = {
    version: 1, notificationHistory: Array(15).fill(warning.at),
    keys: { [critical.key]: { active: true, notified: false, failureStreak: 3, successStreak: 0 } },
  };
  const config = { ...DEFAULT_ALERT_CONFIG, global: { ...DEFAULT_ALERT_CONFIG.global, maxNotificationsPerHour: 20 } };
  let sends = 0;
  const send = async () => ({ delivered: ++sends !== 1, channel: 'feishu', attempts: 1 });
  const deliver = (item: AlertTransition) => deliverAndRecordTransition(state, item, [item], config, undefined, send);
  assert.equal((await deliver(warning)).error, 'hourly_notification_priority_reserve');
  assert.equal((await deliver(critical)).delivered, false);
  assert.equal(state.keys[critical.key].criticalNotified, undefined);
  assert.equal(state.keys[critical.key].lastCriticalAttemptAt, critical.at);
  assert.equal((await deliver(critical)).delivered, true);
  assert.equal(state.keys[critical.key].criticalNotified, true);
  for (let i = 0; i < 4; i++) assert.equal((await deliver(escalation)).delivered, true);
  assert.equal((await deliver(critical)).error, 'hourly_notification_budget_exhausted');
  assert.equal(state.notificationHistory?.length, 20);
  assert.equal(state.priorityNotificationHistory?.length, 5);
  assert.equal(sends, 6);
});

test('同轮拨测合并保留高级首报', () => {
  const warning = transition('opened', 'warning', 'synthetic-login');
  const critical = transition('opened', 'critical', 'synthetic-ai-chat');
  assert.equal(shouldCoalesceSyntheticTransition(warning, [warning, critical]), true);
  assert.equal(shouldCoalesceSyntheticTransition(critical, [warning, critical]), false);
});

test('同级内保持输入顺序（稳定排序）', () => {
  const input = [
    transition('opened', 'warning', 'a'),
    transition('opened', 'warning', 'b'),
    transition('opened', 'warning', 'c'),
  ];
  const output = prioritizeAlertTransitions(input);
  assert.deepEqual(
    output.map((t) => t.key),
    ['a', 'b', 'c'],
  );
});

test('空列表与单元素列表', () => {
  assert.deepEqual(prioritizeAlertTransitions([]), []);
  const single = [transition('reminder', 'warning', 'x')];
  assert.deepEqual(prioritizeAlertTransitions(single), single);
});

test('不修改输入数组（返回新数组）', () => {
  const input = [transition('resolved', 'warning', 'a'), transition('opened', 'critical', 'b')];
  const copy = [...input];
  prioritizeAlertTransitions(input);
  assert.deepEqual(
    input.map((t) => t.key),
    copy.map((t) => t.key),
  );
});

test('状态路径可写探测：可写目录通过且不留残留文件', async () => {
  const previous = process.env.RDK_ALERT_STATE_PATH;
  const dir = await mkdtemp(path.join(tmpdir(), 'alert-state-probe-'));
  try {
    process.env.RDK_ALERT_STATE_PATH = path.join(dir, 'nested', 'state.json');
    await assertStatePathWritable();
    const entries = await readdir(path.join(dir, 'nested'));
    assert.deepEqual(entries, []);
  } finally {
    process.env.RDK_ALERT_STATE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test('状态路径可写探测：目录被文件占据时拒绝（阻止评估与投递）', async () => {
  const previous = process.env.RDK_ALERT_STATE_PATH;
  const dir = await mkdtemp(path.join(tmpdir(), 'alert-state-blocked-'));
  try {
    const blocker = path.join(dir, 'blocker');
    await writeFile(blocker, '', { encoding: 'utf8' });
    process.env.RDK_ALERT_STATE_PATH = path.join(blocker, 'state.json');
    await assert.rejects(() => assertStatePathWritable());
  } finally {
    process.env.RDK_ALERT_STATE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
});


test('--check-config 遇到损坏配置显式失败（退出码 78）而不是打印 config ok', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'd-obs-worker-config-'));
  const configPath = path.join(dir, 'config.json');
  await writeFile(configPath, '{ broken json', 'utf8');
  try {
    const worker = fileURLToPath(new URL('./studio-alert-worker.ts', import.meta.url));
    const result = spawnSync(process.execPath, ['--import', 'tsx', worker, '--check-config'], {
      cwd: path.resolve(path.dirname(worker), '..', '..'),
      env: {
        ...process.env,
        RDK_ALERT_CONFIG_PATH: configPath,
        RDK_ALERT_CONFIG_PG: '0',
      },
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(result.status, 78);
    assert.match(`${result.stdout}${result.stderr}`, /config degraded: source=default reason=config_parse_failed/);
    assert.doesNotMatch(result.stdout, /config ok/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
