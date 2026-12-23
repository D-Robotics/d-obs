#!/usr/bin/env node
/**
 * 机器人本体指标写入助手：给板端应用（感知 / 控制 / 策略 / BMS 桥接）提供一行式埋点，
 * 把「机器人本体」的语义指标写进 robot-metrics.json，由 edge-agent 每轮读取并合并为
 * robot_<key> 指标（与系统级 cpu / temp / bpu 同一条时间轴上报 d-obs）。
 *
 * 支持的自动采集（零依赖，读文件 / 可选调用 ros2 CLI）：
 *   - 电池：/sys/class/power_supply/*（capacity / voltage_now / current_now / temp / status）
 *     → battery_percent / battery_voltage_v / battery_current_a / battery_temp_c / battery_charging
 *   - 相机：/dev/video* 数量 → video_devices
 *   - ROS2（加 --ros2 或 RDK_ROBOT_ROS2=1）：ros2 node list / topic list 计数 → ros_nodes / ros_topics
 *   - 其它本体数值（IMU、电机、云台、里程、BMS 等）直接命令行传或调用模块写入：
 *       node edge-robot-metrics.mjs --auto imu_temp_c=42.5 motor_rpm=1200 camera_fps=29.5
 *       node edge-robot-metrics.mjs --watch 5 --ros2     # 常驻每 5 秒刷新一次
 *
 * 写出的 JSON 由 edge-agent 读取（默认 /run/rdk-edge-agent/robot-metrics.json，
 * 可用 RDK_EDGE_ROBOT_METRICS_FILE 两边同时覆盖）；超过 5 分钟不更新会被视为过期忽略。
 *
 * 用法（CLI，可反复调用，默认合并已有字段）：
 *   node tools/edge-robot-metrics.mjs --auto
 *   node tools/edge-robot-metrics.mjs battery_percent=72 motor_temp_c=48
 *   node tools/edge-robot-metrics.mjs --reset
 *   node tools/edge-robot-metrics.mjs --file /tmp/robot.json --auto
 *   node tools/edge-robot-metrics.mjs --watch 5 --ros2
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileP = promisify(execFile);
export const DEFAULT_ROBOT_METRICS_PATH = '/run/rdk-edge-agent/robot-metrics.json';
const MAX_KEYS = 12;

export function resolveRobotMetricsPath(options = {}) {
  return options.file || String(process.env.RDK_EDGE_ROBOT_METRICS_FILE || '').trim() || DEFAULT_ROBOT_METRICS_PATH;
}

export function normalizeRobotKey(key) {
  return String(key).toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
}

async function readNumber(file) {
  try {
    const text = (await readFile(file, 'utf8')).trim();
    if (!text) return null;
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** 自动采集 sysfs / dev：电池与视频设备数量（无对应设备时静默跳过）。 */
export async function collectSysfsMetrics(options = {}) {
  const sysfsRoot = options.sysfsRoot || '/sys';
  const devRoot = options.devRoot || '/dev';
  const metrics = {};
  try {
    const names = await readdir(`${sysfsRoot}/class/power_supply`);
    for (const name of names) {
      const base = `${sysfsRoot}/class/power_supply/${name}`;
      const type = (await readFile(`${base}/type`, 'utf8').catch(() => '')).trim();
      if (type !== 'Battery' && type !== 'UPS') continue;
      const capacity = await readNumber(`${base}/capacity`);
      if (capacity === null) continue;
      metrics.battery_percent = Math.round(Math.max(0, Math.min(100, capacity)) * 10) / 10;
      const status = (await readFile(`${base}/status`, 'utf8').catch(() => '')).trim();
      if (status) metrics.battery_charging = /^charging$/i.test(status) ? 1 : 0;
      const voltage = await readNumber(`${base}/voltage_now`);
      if (voltage !== null && voltage > 0) metrics.battery_voltage_v = Math.round((voltage / 1e6) * 100) / 100;
      const current = await readNumber(`${base}/current_now`);
      if (current !== null) metrics.battery_current_a = Math.round((Math.abs(current) / 1e6) * 100) / 100;
      const temp = await readNumber(`${base}/temp`);
      if (temp !== null && temp > 0) metrics.battery_temp_c = Math.round((temp / 10) * 10) / 10;
      break;
    }
  } catch { /* 无 power_supply */ }
  try {
    const devices = await readdir(devRoot);
    const videos = devices.filter((name) => /^video\d+$/.test(name));
    metrics.video_devices = videos.length; // 0 也要上报：摄像头掉线/解绑时能看到归零
  } catch { /* 无 /dev */ }
  return metrics;
}

/** 可选 ROS2 识别：仅当调用方显式开启（避免在无 ROS 的板子上白跑命令）。 */
export async function collectRos2Metrics(options = {}) {
  const runner = options.execFile || execFileP;
  const timeout = options.timeoutMs ?? 4000;
  const metrics = {};
  try {
    const { stdout } = await runner('ros2', ['node', 'list'], { timeout, maxBuffer: 1024 * 1024 });
    metrics.ros_nodes = String(stdout || '').split('\n').map((line) => line.trim()).filter(Boolean).length;
  } catch {
    return metrics;
  }
  try {
    const { stdout } = await runner('ros2', ['topic', 'list'], { timeout, maxBuffer: 1024 * 1024 });
    metrics.ros_topics = String(stdout || '').split('\n').map((line) => line.trim()).filter(Boolean).length;
  } catch { /* topic list 失败时只报节点数 */ }
  return metrics;
}

/** 写入 robot-metrics.json（默认与已有字段合并，原子写）。 */
export async function reportRobotMetrics(values, options = {}) {
  const file = resolveRobotMetricsPath(options);
  const metrics = {};
  if (options.merge !== false) {
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      const source = parsed && typeof parsed === 'object' && parsed.metrics && typeof parsed.metrics === 'object'
        ? parsed.metrics
        : parsed;
      if (source && typeof source === 'object' && !Array.isArray(source)) {
        for (const [key, value] of Object.entries(source)) {
          const num = Number(value);
          const safe = normalizeRobotKey(key);
          if (key !== 'ts' && key !== 'timestamp' && key !== 'metrics' && safe && Number.isFinite(num)) {
            metrics[safe.replace(/^robot_/, '')] = num;
          }
        }
      }
    } catch { /* 首次写入或旧文件损坏：从空对象开始 */ }
  }
  for (const [key, value] of Object.entries(values || {})) {
    if (key === 'ts' || key === 'timestamp' || key === 'metrics') continue;
    const num = Number(value);
    const safe = normalizeRobotKey(key).replace(/^robot_/, '');
    if (!safe || !Number.isFinite(num)) continue;
    metrics[safe] = Math.round(num * 100) / 100;
  }
  const keys = Object.keys(metrics).slice(0, MAX_KEYS);
  const limited = {};
  for (const key of keys) limited[key] = metrics[key];
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify({ ts: Date.now(), metrics: limited })}\n`, 'utf8');
  await rename(tmp, file);
  return { file, metrics: limited };
}

export function parseRobotArgs(argv = process.argv.slice(2)) {
  const result = { auto: false, ros2: false, watchSeconds: 0, reset: false, file: undefined, values: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--auto') { result.auto = true; continue; }
    if (arg === '--ros2') { result.ros2 = true; continue; }
    if (arg === '--reset') { result.reset = true; continue; }
    if (arg === '--watch') {
      const next = Number(argv[i + 1]);
      if (Number.isFinite(next) && next >= 1) { result.watchSeconds = Math.min(300, Math.round(next)); i += 1; }
      else result.watchSeconds = 5;
      continue;
    }
    if (arg === '--file') {
      const next = argv[i + 1];
      if (next) { result.file = next; i += 1; }
      continue;
    }
    const match = /^([a-zA-Z_][a-zA-Z0-9_.]*)=(-?\d+(?:\.\d+)?)$/.exec(arg);
    if (match) result.values[match[1]] = Number(match[2]);
  }
  return result;
}

async function collectOnce(options) {
  const metrics = {};
  if (options.auto) Object.assign(metrics, await collectSysfsMetrics({ sysfsRoot: options.sysfsRoot, devRoot: options.devRoot }));
  if (options.ros2) Object.assign(metrics, await collectRos2Metrics({ execFile: options.execFile, timeoutMs: options.timeoutMs }));
  Object.assign(metrics, options.values || {});
  return metrics;
}

async function main(argv = process.argv.slice(2)) {
  const parsed = parseRobotArgs(argv);
  const env = process.env;
  const auto = parsed.auto || (!Object.keys(parsed.values).length && !parsed.reset && !parsed.watchSeconds);
  const ros2 = parsed.ros2 || String(env.RDK_ROBOT_ROS2 || '') === '1';
  const watchSeconds = parsed.watchSeconds || (Number(env.RDK_ROBOT_WATCH_SECONDS) >= 1 ? Math.min(300, Math.round(Number(env.RDK_ROBOT_WATCH_SECONDS))) : 0);
  const file = parsed.file;
  if (parsed.reset && !watchSeconds) {
    await reportRobotMetrics({}, { file, merge: false });
    process.stdout.write('robot metrics cleared\n');
    return;
  }
  if (watchSeconds) {
    let stopping = false;
    process.on('SIGINT', () => { stopping = true; });
    process.on('SIGTERM', () => { stopping = true; });
    while (!stopping) {
      try {
        const values = await collectOnce({ auto: true, ros2, values: parsed.values, ...parsed });
        await reportRobotMetrics(values, { file, merge: !parsed.reset });
      } catch { /* 单轮失败继续下一轮 */ }
      for (let i = 0; i < watchSeconds * 10 && !stopping; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    return;
  }
  const values = await collectOnce({ ...parsed, auto, ros2 });
  const result = await reportRobotMetrics(values, { file, merge: !parsed.reset });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

const isEntry = Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isEntry) {
  main().catch((error) => {
    console.error(`[edge-robot-metrics] fatal: ${String(error && error.message ? error.message : error).slice(0, 160)}`);
    process.exitCode = 1;
  });
}
