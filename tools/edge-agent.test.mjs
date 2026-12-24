import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compactRingMetrics, coreDumpSearchSpec, normalizeRobotMetrics } from './edge-agent.mjs';

test('normalizeRobotMetrics prefixes robot_ keys, rounds values and caps at 12', () => {
  const raw = {
    ts: 1_798_000_000_000,
    metrics: {
      battery_percent: 73.456,
      battery_voltage_v: 12.601,
      'motor rpm': 1200.555,
      imu_temp_c: 41.2,
      broken: 'not-a-number',
    },
  };
  const out = normalizeRobotMetrics(raw, 1_798_000_000_000 + 30_000);
  assert.deepEqual(out, {
    robot_battery_percent: 73.46,
    robot_battery_voltage_v: 12.6,
    robot_motor_rpm: 1200.56,
    robot_imu_temp_c: 41.2,
  });

  const alreadyPrefixed = normalizeRobotMetrics({ robot_motor_rpm: 300 }, 1_798_000_000_000);
  assert.deepEqual(alreadyPrefixed, { robot_motor_rpm: 300 });

  const many = {};
  for (let i = 0; i < 20; i++) many[`m${i}`] = i;
  assert.equal(Object.keys(normalizeRobotMetrics(many, 1_798_000_000_000)).length, 12);

  assert.equal(normalizeRobotMetrics({ ts: 1_798_000_000, metrics: { battery_percent: 50 } }, 1_798_000_000_000 + 6 * 60_000), null);
  assert.equal(normalizeRobotMetrics('{"metrics":{"battery_percent":50}}', 1_798_000_000_000).robot_battery_percent, 50);
  assert.equal(normalizeRobotMetrics(null, 0), null);
  assert.equal(normalizeRobotMetrics({ broken: 'x' }, 0), null);
});

test('compactRingMetrics keeps core system keys plus robot_/app_ and drops the rest', () => {
  const out = compactRingMetrics({
    cpu_percent: 12.3,
    cpu_cores: 8,
    temp_c: 60.1,
    load1: 1.5,
    disk_total_gb: 29,
    robot_motor_rpm: 1200,
    app_fps: 29.5,
    robot_bad: 'skip',
  });
  assert.deepEqual(out, {
    cpu_percent: 12.3,
    temp_c: 60.1,
    load1: 1.5,
    robot_motor_rpm: 1200,
    app_fps: 29.5,
  });
});

test('coreDumpSearchSpec follows core_pattern (systemd / absolute / relative)', () => {
  assert.deepEqual(coreDumpSearchSpec('|/usr/lib/systemd/systemd-coredump %P %u %g'), {
    kind: 'systemd',
    dirs: ['/var/lib/systemd/coredump'],
    prefix: 'core',
  });
  assert.deepEqual(coreDumpSearchSpec('/var/crash/core.%e.%p'), {
    kind: 'file',
    dirs: ['/var/crash'],
    prefix: 'core',
  });
  assert.deepEqual(coreDumpSearchSpec('core'), {
    kind: 'relative',
    dirs: ['/var/crash', '/tmp', '/root'],
    prefix: 'core',
  });
  assert.deepEqual(coreDumpSearchSpec(''), {
    kind: 'relative',
    dirs: ['/var/crash', '/tmp', '/root'],
    prefix: 'core',
  });
  assert.equal(coreDumpSearchSpec('core.%e.%p').prefix, 'core');
});
