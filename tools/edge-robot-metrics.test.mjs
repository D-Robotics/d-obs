import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  collectRos2Metrics,
  collectSysfsMetrics,
  parseRobotArgs,
  reportRobotMetrics,
} from './edge-robot-metrics.mjs';

test('parseRobotArgs understands flags, inline values and watch seconds', () => {
  assert.deepEqual(parseRobotArgs(['--auto', '--ros2', 'motor_rpm=1200.5', 'camera_fps=29.5']), {
    auto: true, ros2: true, watchSeconds: 0, reset: false, file: undefined,
    values: { motor_rpm: 1200.5, camera_fps: 29.5 },
  });
  const watch = parseRobotArgs(['--watch', '5', '--file', '/tmp/r.json']);
  assert.equal(watch.watchSeconds, 5);
  assert.equal(watch.file, '/tmp/r.json');
  assert.equal(parseRobotArgs(['--watch']).watchSeconds, 5);
  assert.equal(parseRobotArgs(['--reset']).reset, true);
  assert.equal(parseRobotArgs(['battery_percent=oops']).values.battery_percent, undefined);
});

test('collectSysfsMetrics reads battery sysfs and video device count', async () => {
  const root = await mkdtemp(join(tmpdir(), 'robot-sysfs-'));
  try {
    const bat = join(root, 'sys', 'class', 'power_supply', 'BAT0');
    const ac = join(root, 'sys', 'class', 'power_supply', 'AC');
    const dev = join(root, 'dev');
    await mkdir(bat, { recursive: true });
    await mkdir(ac, { recursive: true });
    await mkdir(dev, { recursive: true });
    await writeFile(join(bat, 'type'), 'Battery\n');
    await writeFile(join(bat, 'capacity'), '73\n');
    await writeFile(join(bat, 'status'), 'Discharging\n');
    await writeFile(join(bat, 'voltage_now'), '12600000\n');
    await writeFile(join(bat, 'current_now'), '-1500000\n');
    await writeFile(join(bat, 'temp'), '315\n');
    await writeFile(join(ac, 'type'), 'Mains\n');
    await writeFile(join(dev, 'video0'), '');
    await writeFile(join(dev, 'video1'), '');
    await writeFile(join(dev, 'video2'), '');
    await writeFile(join(dev, 'ttyS0'), '');

    const metrics = await collectSysfsMetrics({ sysfsRoot: join(root, 'sys'), devRoot: dev });
    assert.deepEqual(metrics, {
      battery_percent: 73,
      battery_charging: 0,
      battery_voltage_v: 12.6,
      battery_current_a: 1.5,
      battery_temp_c: 31.5,
      video_devices: 3,
    });

    const noCam = await collectSysfsMetrics({ sysfsRoot: join(root, 'missing'), devRoot: join(root, 'nocam') });
    await mkdir(join(root, 'nocam'), { recursive: true });
    const zeroCam = await collectSysfsMetrics({ sysfsRoot: join(root, 'missing'), devRoot: join(root, 'nocam') });
    assert.deepEqual(noCam, {});
    assert.deepEqual(zeroCam, { video_devices: 0 });

    const empty = await collectSysfsMetrics({ sysfsRoot: join(root, 'missing'), devRoot: join(root, 'missing') });
    assert.deepEqual(empty, {});
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('collectRos2Metrics counts nodes and topics, and degrades silently without ROS2', async () => {
  const fakeRunner = async (cmd, args) => {
    if (cmd !== 'ros2') throw new Error('not found');
    if (args[0] === 'node') return { stdout: '/controller\n/camera\n/planner\n' };
    return { stdout: '/cmd_vel\n/odom\n' };
  };
  assert.deepEqual(await collectRos2Metrics({ execFile: fakeRunner }), { ros_nodes: 3, ros_topics: 2 });

  const failing = async () => { throw new Error('ENOENT'); };
  assert.deepEqual(await collectRos2Metrics({ execFile: failing }), {});
});

test('reportRobotMetrics merges, resets and caps payloads atomically', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'robot-metrics-'));
  const file = join(dir, 'robot-metrics.json');
  try {
    const first = await reportRobotMetrics({ motor_rpm: 1200, camera_fps: 29.5 }, { file });
    assert.deepEqual(first.metrics, { motor_rpm: 1200, camera_fps: 29.5 });
    const stored = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(typeof stored.ts, 'number');
    assert.deepEqual(stored.metrics, { motor_rpm: 1200, camera_fps: 29.5 });

    const merged = await reportRobotMetrics({ 'IMU Temp': 41.256, robot_battery_percent: 73 }, { file });
    assert.deepEqual(merged.metrics, { motor_rpm: 1200, camera_fps: 29.5, imu_temp: 41.26, battery_percent: 73 });

    const cleared = await reportRobotMetrics({}, { file, merge: false });
    assert.deepEqual(cleared.metrics, {});

    const many = {};
    for (let i = 0; i < 20; i++) many[`k${i}`] = i;
    const capped = await reportRobotMetrics(many, { file, merge: false });
    assert.equal(Object.keys(capped.metrics).length, 12);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
