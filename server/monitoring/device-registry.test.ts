import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeCommandPayload, parseDeviceHeartbeat, parseSampleMetrics, summarizeSampleFreshness } from './device-registry.js';

test('device heartbeat keeps agent version and sanitizes weak-network samples', () => {
  const now = Date.now();
  const parsed = parseDeviceHeartbeat({
    model: 'X5\u0000',
    firmware: 'fw-2.1.0',
    agentVersion: '1.1.0',
    samples: [
      { ts: now - 1000, metrics: { cpu: 42.1234567, temperature: '63.5', 'bad key': 1, secret: 'drop' } },
      { ts: now - 1000, metrics: { cpu: 99 } },
      { ts: now + 10 * 60_000, metrics: { cpu: 1 } },
      { ts: now - 8 * 24 * 60 * 60_000, metrics: { cpu: 1 } },
    ],
  });

  assert.ok(parsed);
  assert.equal(parsed.model, 'X5');
  assert.equal(parsed.agentVersion, '1.1.0');
  assert.equal(parsed.samples.length, 1);
  assert.deepEqual(parsed.samples[0]?.metrics, { cpu: 42.123457, temperature: 63.5 });
});

test('empty or malformed heartbeat samples produce a safe empty sample list', () => {
  assert.deepEqual(parseDeviceHeartbeat({ model: 42, samples: [{ ts: 'nope', metrics: { cpu: 1 } }] }), {
    model: '',
    firmware: '',
    agentVersion: '',
    intervalSeconds: null,
    samples: [],
  });
  assert.equal(parseDeviceHeartbeat(null), null);
});

test('a single sample keeps up to 64 metrics (expanded from 32) and still drops invalid ones', () => {
  const now = Date.now();
  const raw: Record<string, unknown> = {};
  for (let i = 0; i < 80; i++) raw[`m${i}`] = i;
  raw['bad key'] = 1;
  raw['nan'] = Number.NaN;
  const parsed = parseDeviceHeartbeat({ samples: [{ ts: now, metrics: raw }] });
  assert.ok(parsed);
  const keys = Object.keys(parsed.samples[0]?.metrics ?? {});
  assert.equal(keys.length, 64);
  assert.ok(!keys.includes('bad key'));
  assert.ok(!keys.includes('nan'));
});

test('command payloads are validated per type for remote diagnostics', () => {
  assert.deepEqual(normalizeCommandPayload('capture-burst', undefined), { seconds: 30 });
  assert.deepEqual(normalizeCommandPayload('capture-burst', { seconds: 45.6 }), { seconds: 46 });
  assert.equal(normalizeCommandPayload('capture-burst', { seconds: 0 }), null);
  assert.equal(normalizeCommandPayload('capture-burst', { seconds: 121 }), null);
  assert.deepEqual(normalizeCommandPayload('snapshot', { ignored: 1 }), {});
  assert.deepEqual(normalizeCommandPayload('restart-service', { unit: 'rdk-board-agent' }), { unit: 'rdk-board-agent' });
  assert.deepEqual(normalizeCommandPayload('restart-service', { unit: 'rdk-edge-agent@rdk-x5-01' }), { unit: 'rdk-edge-agent@rdk-x5-01' });
  assert.equal(normalizeCommandPayload('restart-service', { unit: 'sshd' }), null);
  assert.equal(normalizeCommandPayload('restart-service', { unit: 'rdk-board-agent; rm -rf /' }), null);
  assert.deepEqual(normalizeCommandPayload('ping', {}), {});
  assert.deepEqual(normalizeCommandPayload('update-agent', { arbitrary: true }), {});
});

test('read path keeps all sample metrics instead of truncating at 16', () => {
  const raw: Record<string, unknown> = {};
  for (let i = 0; i < 40; i++) raw[`metric_${i}`] = i;
  raw['bad key'] = 1;
  raw.text = 'not-a-number';
  const parsed = parseSampleMetrics(raw);
  assert.equal(Object.keys(parsed).length, 40);
  assert.equal(parsed.metric_39, 39);
  assert.ok(!('bad key' in parsed));
  assert.ok(!('text' in parsed));
  assert.equal(Object.keys(parseSampleMetrics(null)).length, 0);
});

test('robot body metrics and reliability snapshot keys survive heartbeat parsing', () => {
  const now = Date.now();
  const parsed = parseDeviceHeartbeat({
    agentVersion: '1.4.0',
    samples: [{
      ts: now,
      metrics: {
        cpu_percent: 31.5,
        dmesg_errors: 2,
        oops_count: 1,
        coredumps: 0,
        systemd_degraded: 0,
        watchdog_present: 1,
        robot_battery_percent: 73,
        robot_motor_rpm: 1200.5,
        robot_ros_nodes: 4,
      },
    }],
  });
  assert.ok(parsed);
  assert.equal(parsed.samples.length, 1);
  const metrics = parsed.samples[0]?.metrics ?? {};
  assert.equal(metrics.robot_battery_percent, 73);
  assert.equal(metrics.robot_motor_rpm, 1200.5);
  assert.equal(metrics.robot_ros_nodes, 4);
  assert.equal(metrics.oops_count, 1);
  assert.equal(metrics.dmesg_errors, 2);
  const readBack = parseSampleMetrics({ robot_motor_rpm: 12.3456789, robot_bad: 'x' });
  assert.equal(readBack.robot_motor_rpm, 12.3456789);
  assert.ok(!('robot_bad' in readBack));
});


test('heartbeat parser accepts a bounded agent interval and rejects nonsense', () => {
  const now = Date.now();
  assert.equal(parseDeviceHeartbeat({ intervalSeconds: 5, samples: [{ ts: now, metrics: { cpu: 1 } }] })?.intervalSeconds, 5);
  assert.equal(parseDeviceHeartbeat({ intervalSeconds: 0, samples: [] })?.intervalSeconds, null);
  assert.equal(parseDeviceHeartbeat({ intervalSeconds: 'abc', samples: [] })?.intervalSeconds, null);
});

test('sample freshness marks a silent device stale with missed beats (network isolation signal)', () => {
  const now = 1_800_000_000_000;
  const onCadence = [0, 5000, 10000, 15000, 20000, 25000].map((offset) => now - 30000 + offset);
  const fresh = summarizeSampleFreshness(onCadence, now);
  assert.equal(fresh.expectedIntervalMs, 5000);
  assert.equal(fresh.lastSampleTs, now - 5000);
  assert.equal(fresh.ageMs, 5000);
  assert.equal(fresh.staleAfterMs, 12500);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.missedBeats, 0);

  const stale = summarizeSampleFreshness(onCadence, now + 15000);
  assert.equal(stale.ageMs, 20000);
  assert.equal(stale.stale, true);
  assert.equal(stale.missedBeats, 3);

  const empty = summarizeSampleFreshness([], now);
  assert.equal(empty.stale, true);
  assert.equal(empty.lastSampleTs, null);
  assert.equal(empty.missedBeats, null);

  // 单次卡顿（20s 间隔）不改变中位数推断的标称心跳 5s，也不把正常设备误判为 stale
  const withHiccup = [0, 5000, 25000, 30000, 35000, 40000].map((offset) => now - 45000 + offset);
  const afterHiccup = summarizeSampleFreshness(withHiccup, now);
  assert.equal(afterHiccup.expectedIntervalMs, 5000);
  assert.equal(afterHiccup.stale, false);

  // agent 自报的标称间隔优先于时间戳中位数：恢复后 1Hz 回填不会把 5s 心跳误判成 1s 心跳
  const backfilled = [0, 1000, 2000, 3000, 4000, 5000].map((offset) => now - 5000 + offset);
  const withDeclared = summarizeSampleFreshness(backfilled, now, 5000);
  assert.equal(withDeclared.expectedIntervalMs, 5000);
  assert.equal(withDeclared.ageMs, 0);
  assert.equal(withDeclared.missedBeats, 0);

  // 阈值可配置：默认 2.5x/10s，可被部署环境覆盖；越界值夹回安全范围
  const custom = summarizeSampleFreshness(onCadence, now + 15000, 5000, { staleFactor: 4, minStaleMs: 15000 });
  assert.equal(custom.staleAfterMs, 20000);
  assert.equal(custom.stale, false);
  const clamped = summarizeSampleFreshness(onCadence, now, 5000, { staleFactor: 99, minStaleMs: 1 });
  assert.equal(clamped.staleAfterMs, 50000);
  const clampedLow = summarizeSampleFreshness(onCadence, now, 5000, { staleFactor: 0, minStaleMs: 0 });
  assert.equal(clampedLow.staleAfterMs, 12500);
});
