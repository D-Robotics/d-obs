#!/usr/bin/env node
/**
 * RDK 边缘设备采集 agent：跑在 D-Robotics RDK 开发板（X5/S600 等）上，
 * 周期采集 CPU（使用率 / iowait / 核数）、内存与 swap、负载（1/5/15）、
 * 分区温度（CPU / DDR）、CPU 频率、磁盘容量与 IO（读/写 kbps）、
 * BPU 利用率、PSI（cpu/io/memory）、进程数 / 上下文切换 / 打开文件数 /
 * socket 连接数、OOM、网络吞吐与错误、uptime，
 * 机器人本体指标（robot_*：电池 / 相机 / IMU / 电机 / ROS 节点等，来自
 * /sys/class/power_supply 与 robot-metrics.json，写入助手 tools/edge-robot-metrics.mjs），
 * 以及应用层指标（帧率 / 推理耗时 / ROS 节点数等，由应用写入 app-metrics.json），
 * 上报 d-obs 心跳接口 POST {RDK_OBS_REPORT_URL}/api/edge/heartbeat
 *（请求头 x-rdk-device-token）。零 npm 依赖，仅用 node:stdlib。
 *
 * 单样本最多上报 64 个指标（服务端 MAX_METRICS_PER_SAMPLE），超出时按固定优先级截断。
 *
 * 应用层埋点：应用（推理脚本 / ROS 节点 / 视频流水线）把自己的数值指标写到
 * JSON 文件（默认 /run/rdk-edge-agent/app-metrics.json，可用 RDK_EDGE_APP_METRICS_FILE
 * 覆盖），格式 { "ts": 毫秒或秒, "metrics": { "fps": 29.5, "infer_ms": 12.3 } }
 * 或直接的平铺对象；agent 每轮读取并合并为 app_<key> 指标（最多 12 个），
 * 带 ts 且超过 5 分钟未更新视为过期跳过（避免应用卡死时上报僵尸值）。
 * 写入助手：tools/edge-app-metrics.mjs（或任何语言直接写 JSON 文件）。
 *
 * 弱网离线缓冲（store-and-forward）：上报失败（网络错 / 非 2xx）时把样本
 * 落盘 JSONL outbox（默认 /var/lib/rdk-edge-agent/outbox.jsonl）；恢复后
 * 每次心跳把 outbox 里的旧样本并入 samples 一起上报——按 ts 去重，
 * 单次心跳最多 240 个样本（服务端约束），超过 7 天的旧样本直接丢弃
 *（服务端会拒），outbox 上限 5000 条、超出丢最旧。上报成功后截断 outbox。
 * 采集与上报解耦：上报超时（15s）/失败不再阻塞 1Hz 轻量采样（独立循环）；offline 期间
 * 轻量样本落在本地 ring，恢复后首个成功心跳把 outbox 缺失的 1Hz 样本（≤240）回填上报，
 * 让故障窗口在数据面连续。心跳附带 intervalSeconds，服务端 samples API 返回
 * freshness（lastSampleTs/ageMs/staleAfterMs/missedBeats/stale）用于在线识别上报中断。
 *
 * 突发抓拍（找瞬态 bug）：
 *   --burst [秒]                     以 1Hz 采集 N 秒（默认 30，上限 120）后一并上报，抓瞬态毛刺
 *   RDK_EDGE_ALERT_BURST_SECONDS     常驻时阈值（温度>85℃ / 磁盘>90% / 内存>95% / swap>80% /
 *                                    load1>2×核数 / PSI some>50 / OOM 增长）触发后自动 1Hz 抓拍，
 *                                    默认 15，设 0 关闭；两次抓拍间隔至少 10 分钟
 *   pre-trigger 环形缓冲：常驻模式每秒做一次轻量采集（仅读 /proc、/sys 与本地文件，不 exec），
 *   内存里保留最近 RDK_EDGE_RING_SECONDS（默认 60，0 关闭）秒样本，同时追加到本地
 *   磁盘环形日志 RDK_EDGE_RING_PATH（默认 ring.jsonl，保留 RDK_EDGE_RING_DISK_HOURS
 *   默认 24 小时 / 上限 RDK_EDGE_RING_DISK_MAX_MB 默认 32MB）；阈值触发时把磁盘里
 *   触发前这段样本、触发后的 1Hz 抓拍与一次远程快照合并上报，能看到「触发前发生了什么」。
 *   agent 重启后磁盘环形日志仍在，告警仍能回溯到重启前的秒级数据
 *
 * 下行命令（d-obs 平台 → 设备，凭设备 token 认领并回执）：
 *   ping / set-interval / update-agent（v1）
 *   capture-burst     { "seconds": 30 }   立刻 1Hz 抓拍并上报（上限 120 秒）
 *   snapshot          采集一次系统快照摘要（含 dmesg/journal 错误计数、失败服务数）并上报
 *   restart-service   { "unit": "rdk-board-agent" }  仅允许白名单服务（rdk-* / d-obs 等）
 *
 * 环境变量：
 *   RDK_OBS_REPORT_URL               必配，d-obs 基址，如 https://obs.example.com
 *   RDK_DEVICE_TOKEN_FILE            必配，64-hex 设备 token 文件路径
 *   RDK_DEVICE_ID                    可选，日志标识设备（服务端不靠它鉴权）
 *   RDK_EDGE_MODEL / RDK_EDGE_FIRMWARE  可选；缺省从 /proc/device-tree/model 读型号
 *   RDK_EDGE_AGENT_INTERVAL_SECONDS  采集间隔秒数，默认 60
 *   RDK_EDGE_OUTBOX_PATH             离线缓冲文件，默认 /var/lib/rdk-edge-agent/outbox.jsonl
 *   RDK_EDGE_MAX_BACKOFF_SECONDS     连续失败后的最大重试间隔，默认 900
 *   RDK_EDGE_HEARTBEAT_JITTER_SECONDS 每轮额外随机抖动，默认 0
 *   RDK_EDGE_REQUIRE_TLS=1           拒绝生产环境中的明文 http 上报
 *   RDK_EDGE_ALERT_BURST_SECONDS     阈值触发突发的秒数，默认 15；0 关闭
 *   RDK_EDGE_RING_SECONDS            pre-trigger 环形缓冲秒数，默认 60（上限 300）；0 关闭内存缓冲
 *   RDK_EDGE_RING_PATH               秒级环形日志文件，默认 <outbox 目录>/ring.jsonl
 *   RDK_EDGE_RING_DISK_HOURS         环形日志保留小时数，默认 24（上限 72）；0 关闭落盘
 *   RDK_EDGE_RING_DISK_MAX_MB        环形日志文件上限，默认 32（1-256）
 *   RDK_EDGE_ROBOT_METRICS_FILE      机器人本体指标 JSON，默认 /run/rdk-edge-agent/robot-metrics.json
 *   RDK_EDGE_APP_METRICS_FILE        应用层指标 JSON 文件，默认 /run/rdk-edge-agent/app-metrics.json
 *   RDK_EDGE_ALERTS_PATH             本地告警事件日志，默认 <outbox 目录>/alerts.jsonl（离线也留痕，最多 500 条）
 *   RDK_EDGE_LOCAL_RULE_THRESHOLDS   本地规则阈值 JSON，覆盖 cpu_percent/mem_percent/temp_c/disk_percent/
 *                                    swap_percent/psi_some/load_per_core（如 {"temp_c":75,"cpu_percent":85}）
 *
 * 本地规则（离线自治）：每个样本采集后立即在板端评估阈值（CPU/内存/温度/磁盘/swap/PSI/负载），
 * 命中时写入 local_alert_<rule>=1 与 local_alert_count=N 指标随样本上报（断网时进 outbox，恢复后补传），
 * 并把事件写入本地 alerts.jsonl，云端断联时板端仍能留痕。
 *
 * 用法：
 *   node tools/edge-agent.mjs           # 常驻采集（systemd 服务）
 *   node tools/edge-agent.mjs --once    # 只采集+上报一轮（cron / timer 调试）
 *   node tools/edge-agent.mjs --once --burst 30   # 1Hz 抓 30 秒后上报（复现瞬态问题）
 *   node tools/edge-agent.mjs --dry-run [--burst N]  # 只打印将要上报的样本 JSON，不上报、不需要环境变量
 *
 * systemd 部署见 ops/edge-agent/rdk-edge-agent.service 头部说明。
 */
import { execFile } from 'node:child_process';
import { appendFile, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { cpus, hostname } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

const REPORT_URL = String(process.env.RDK_OBS_REPORT_URL || '').trim();
const TOKEN_FILE = String(process.env.RDK_DEVICE_TOKEN_FILE || '').trim();
const AGENT_VERSION = '1.5.0';
const DEVICE_ID = String(process.env.RDK_DEVICE_ID || '').trim() || hostname();
const INTERVAL_SECONDS = (() => {
  const value = Number(process.env.RDK_EDGE_AGENT_INTERVAL_SECONDS);
  return Number.isFinite(value) && value >= 1 ? value : 60;
})();
const OUTBOX_PATH =
  String(process.env.RDK_EDGE_OUTBOX_PATH || '').trim() || '/var/lib/rdk-edge-agent/outbox.jsonl';
const MAX_BACKOFF_SECONDS = (() => {
  const value = Number(process.env.RDK_EDGE_MAX_BACKOFF_SECONDS);
  return Number.isFinite(value) && value >= 60 ? Math.min(86_400, Math.floor(value)) : 900;
})();
const JITTER_SECONDS = (() => {
  const value = Number(process.env.RDK_EDGE_HEARTBEAT_JITTER_SECONDS);
  return Number.isFinite(value) && value >= 0 ? Math.min(300, Math.floor(value)) : 0;
})();
const REQUIRE_TLS = String(process.env.RDK_EDGE_REQUIRE_TLS || '').trim() === '1';
const INTERVAL_OVERRIDE_PATH = `${dirname(OUTBOX_PATH)}/interval.txt`; // 下行命令 set-interval 的持久化
const AGENT_PATH = fileURLToPath(import.meta.url);
let intervalSeconds = INTERVAL_SECONDS; // 运行期可被下行命令修改
let outageStartedAt = 0; // 本轮上报失败的起始时间（恢复后用它回填本地 ring 里 1Hz 样本）
let burstActiveUntil = 0; // 告警 burst 期间暂停独立 1Hz 轻量采样，避免与 burst 采样重复

const MAX_SAMPLES_PER_HEARTBEAT = 240; // 服务端单次心跳上限
const MAX_METRICS_PER_SAMPLE = 64; // 服务端单样本指标上限（server MAX_METRICS_PER_SAMPLE）
const OUTBOX_MAX_ENTRIES = 5000; // 超出丢最旧
const SAMPLE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // >7 天服务端会拒，直接丢弃
const REPORT_TIMEOUT_MS = 15000;
const FAST_TICK_MS = 1000; // 轻量采集节拍（与上报循环解耦）
const BURST_INTERVAL_MS = 1000; // 突发抓拍采样间隔
const BURST_MAX_SAMPLES = 120; // 上限 120 秒 = 120 个样本，远低于单次心跳 240 上限
const ALERT_BURST_COOLDOWN_MS = 10 * 60 * 1000;
const ALERT_BURST_SECONDS = (() => {
  const value = Number(process.env.RDK_EDGE_ALERT_BURST_SECONDS);
  if (!Number.isFinite(value) || value < 0) return 15;
  return Math.min(60, Math.floor(value));
})();
const RING_SECONDS = (() => {
  const value = Number(process.env.RDK_EDGE_RING_SECONDS);
  if (!Number.isFinite(value) || value < 0) return 60;
  return Math.min(300, Math.floor(value));
})();
const RING_DISK_PATH =
  String(process.env.RDK_EDGE_RING_PATH || '').trim() || `${dirname(OUTBOX_PATH)}/ring.jsonl`;
const RING_DISK_HOURS = (() => {
  const value = Number(process.env.RDK_EDGE_RING_DISK_HOURS);
  if (!Number.isFinite(value) || value < 0) return 24;
  return Math.min(72, Math.floor(value));
})();
const RING_DISK_MAX_MB = (() => {
  const value = Number(process.env.RDK_EDGE_RING_DISK_MAX_MB);
  if (!Number.isFinite(value) || value <= 0) return 32;
  return Math.max(1, Math.min(256, Math.floor(value)));
})();
const ROBOT_METRICS_PATH =
  String(process.env.RDK_EDGE_ROBOT_METRICS_FILE || '').trim() || '/run/rdk-edge-agent/robot-metrics.json';
const ROBOT_METRICS_MAX_AGE_MS = 5 * 60 * 1000;
const ROBOT_METRICS_MAX_FILE_KEYS = 12; // 文件里最多合并 12 个；加上电池 sysfs（最多 4 个）共 16 个
const ALERTS_LOG_PATH = String(process.env.RDK_EDGE_ALERTS_PATH || '').trim() || `${dirname(OUTBOX_PATH)}/alerts.jsonl`;
const ALERTS_LOG_MAX_LINES = 500;
const LOCAL_ALERT_LOG_INTERVAL_MS = 5 * 60 * 1000; // 同一组规则持续命中时最多 5 分钟记一条
const HOST_CORES = cpus().length || 1;

// ---- 本地规则（端侧离线自治）：阈值可在板端覆盖，命中写入 local_alert_<rule>=1 ----
const LOCAL_RULE_DEFAULTS = {
  cpu_percent: 90,
  mem_percent: 90,
  temp_c: 80,
  disk_percent: 85,
  swap_percent: 60,
  psi_some: 40,
  load_per_core: 1.5,
};
const LOCAL_RULE_BOUNDS = {
  cpu_percent: [1, 100],
  mem_percent: [1, 100],
  temp_c: [30, 120],
  disk_percent: [1, 100],
  swap_percent: [1, 100],
  psi_some: [1, 100],
  load_per_core: [0.1, 20],
};

/** 解析/夹回本地规则阈值（纯函数）：非法 JSON 或越界值回退默认值。 */
function normalizeLocalRuleThresholds(value) {
  const thresholds = { ...LOCAL_RULE_DEFAULTS };
  if (value === undefined || value === null || value === '') return thresholds;
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return thresholds;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return thresholds;
  for (const [key, [min, max]] of Object.entries(LOCAL_RULE_BOUNDS)) {
    if (!(key in parsed)) continue;
    const raw = parsed[key];
    if (raw === null || raw === '' || raw === undefined) continue;
    const numeric = Number(raw);
    if (!Number.isFinite(numeric)) continue;
    thresholds[key] = Math.min(max, Math.max(min, numeric));
  }
  return thresholds;
}

/** 本地阈值规则评估（纯函数）：返回命中的 [{rule, metric, value}]，用于 local_alert_* 指标与本地告警日志。 */
function evaluateLocalRules(metrics, cores = HOST_CORES, thresholds = LOCAL_RULE_DEFAULTS) {
  const m = metrics || {};
  const hits = [];
  const num = (key) => (typeof m[key] === 'number' && Number.isFinite(m[key]) ? m[key] : null);
  const check = (rule, metric, threshold) => {
    const value = num(metric);
    if (value !== null && value > threshold) hits.push({ rule, metric, value });
  };
  check('cpu', 'cpu_percent', thresholds.cpu_percent);
  check('mem', 'mem_percent', thresholds.mem_percent);
  check('temp', 'temp_c', thresholds.temp_c);
  check('disk', 'disk_percent', thresholds.disk_percent);
  check('swap', 'swap_percent', thresholds.swap_percent);
  const load1 = num('load1');
  if (load1 !== null && cores > 0 && load1 > cores * thresholds.load_per_core) {
    hits.push({ rule: 'load', metric: 'load1', value: load1 });
  }
  let psiMax = null;
  for (const key of ['psi_cpu_some', 'psi_io_some', 'psi_mem_some']) {
    const value = num(key);
    if (value !== null && (psiMax === null || value > psiMax)) psiMax = value;
  }
  if (psiMax !== null && psiMax > thresholds.psi_some) hits.push({ rule: 'psi', metric: 'psi_some', value: psiMax });
  return hits;
}

function applyLocalRuleMetrics(metrics, cores = HOST_CORES) {
  const hits = evaluateLocalRules(metrics, cores, LOCAL_RULE_THRESHOLDS);
  if (!hits.length) return hits;
  for (const hit of hits) metrics[`local_alert_${hit.rule}`] = 1;
  metrics.local_alert_count = hits.length;
  return hits;
}

const LOCAL_RULE_THRESHOLDS = normalizeLocalRuleThresholds(process.env.RDK_EDGE_LOCAL_RULE_THRESHOLDS);

/** 本地告警事件落盘：离线时板端仍留痕，超过上限保留最新 500 条。 */
async function appendAlertLog(hits, ts = Date.now()) {
  await mkdir(dirname(ALERTS_LOG_PATH), { recursive: true });
  const line = JSON.stringify({
    ts,
    alerts: hits.map((hit) => ({ rule: hit.rule, metric: hit.metric, value: hit.value })),
  });
  let lines = [];
  try {
    lines = (await readFile(ALERTS_LOG_PATH, 'utf8')).split('\n').filter(Boolean);
  } catch {
    lines = [];
  }
  lines.push(line);
  if (lines.length > ALERTS_LOG_MAX_LINES) lines = lines.slice(-ALERTS_LOG_MAX_LINES);
  const tmp = `${ALERTS_LOG_PATH}.tmp`;
  await writeFile(tmp, `${lines.join('\n')}\n`, 'utf8');
  await rename(tmp, ALERTS_LOG_PATH);
}
const APP_METRICS_PATH =
  String(process.env.RDK_EDGE_APP_METRICS_FILE || '').trim() || '/run/rdk-edge-agent/app-metrics.json';
const APP_METRICS_MAX_AGE_MS = 5 * 60 * 1000; // 应用指标超过 5 分钟未更新视为过期
const APP_METRICS_MAX_KEYS = 12; // 单样本最多合并的应用指标数
const COMMAND_BURST_MAX_SECONDS = 120;
const COMMAND_BURST_DEFAULT_SECONDS = 30;
// restart-service 只允许 RDK / d-obs 相关服务，杜绝任意 unit 重启
const RESTART_UNIT_PATTERNS = [
  /^rdk-edge-agent@[a-z0-9][a-z0-9._-]{0,63}$/,
  /^rdk-board-agent$/,
  /^rdk-board-telemetry-uploader$/,
  /^rdk-[a-z0-9][a-z0-9._-]{0,48}$/,
  /^d-obs-[a-z0-9][a-z0-9._-]{0,48}$/,
  /^systemd-timesyncd$/,
];

function log(message) {
  console.log(`[edge-agent] ${message}`);
}

function shortError(error) {
  return String(error?.message || error).slice(0, 160);
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

// ---- 采集：每个函数只负责往 metrics 里填自己的字段，单项失败不影响其他项 ----

let prevCpuTotals = null; // CPU 需两轮差值；首次采集无前值时跳过该项

async function collectCpu(metrics) {
  metrics.cpu_cores = cpus().length;
  const text = await readFile('/proc/stat', 'utf8');
  const parts = (text.split('\n', 1)[0] || '').trim().split(/\s+/);
  if (parts[0] !== 'cpu') throw new Error('unexpected /proc/stat');
  const ticks = parts.slice(1).map(Number);
  const idle = (ticks[3] || 0) + (ticks[4] || 0); // idle + iowait
  const iowait = ticks[4] || 0;
  const total = ticks.reduce((sum, n) => sum + (Number.isFinite(n) ? n : 0), 0);
  if (prevCpuTotals && total > prevCpuTotals.total) {
    const delta = total - prevCpuTotals.total;
    const busy = delta - (idle - prevCpuTotals.idle);
    metrics.cpu_percent = round1(Math.min(100, Math.max(0, (busy / delta) * 100)));
    metrics.cpu_iowait = round1(Math.min(100, Math.max(0, ((iowait - prevCpuTotals.iowait) / delta) * 100)));
  }
  prevCpuTotals = { total, idle, iowait };
}

async function collectMemory(metrics) {
  const info = {};
  for (const line of (await readFile('/proc/meminfo', 'utf8')).split('\n')) {
    const match = line.match(/^(\w+):\s+(\d+)\s*kB/);
    if (match) info[match[1]] = Number(match[2]);
  }
  const totalKb = info.MemTotal;
  if (!totalKb) throw new Error('MemTotal missing');
  const availableKb = info.MemAvailable ?? info.MemFree;
  metrics.mem_total_mb = Math.round(totalKb / 1024);
  if (availableKb != null) {
    const usedKb = totalKb - availableKb;
    metrics.mem_used_mb = Math.round(usedKb / 1024);
    metrics.mem_percent = round1((usedKb / totalKb) * 100);
  }
  const swapTotalKb = info.SwapTotal || 0;
  if (swapTotalKb > 0) {
    metrics.swap_percent = round1((((swapTotalKb - (info.SwapFree || 0)) || 0) / swapTotalKb) * 100);
  }
}

async function collectLoad(metrics) {
  const fields = (await readFile('/proc/loadavg', 'utf8')).trim().split(/\s+/);
  const [load1, load5, load15] = fields.slice(0, 3).map(Number);
  if (Number.isFinite(load1)) metrics.load1 = load1;
  if (Number.isFinite(load5)) metrics.load5 = load5;
  if (Number.isFinite(load15)) metrics.load15 = load15;
}

async function collectTemperature(metrics) {
  let maxC = null;
  let zones;
  try {
    zones = (await readdir('/sys/class/thermal')).filter((name) => name.startsWith('thermal_zone'));
  } catch {
    return; // 没有 thermal_zone 就跳过
  }
  for (const zone of zones) {
    try {
      const type = (await readFile(join('/sys/class/thermal', zone, 'type'), 'utf8')).trim();
      const milliC = Number((await readFile(join('/sys/class/thermal', zone, 'temp'), 'utf8')).trim());
      if (!Number.isFinite(milliC)) continue;
      const celsius = milliC / 1000;
      if (maxC == null || celsius > maxC) maxC = celsius;
      // RDK 板常见 thermal-cpu / thermal-ddr 分区温度；具体名称以板卡实际 zone 为准
      if (/cpu/i.test(type)) metrics.temp_cpu_c = round1(celsius);
      else if (/ddr/i.test(type)) metrics.temp_ddr_c = round1(celsius);
    } catch {
      // 单个 zone 读不到就跳过
    }
  }
  if (maxC != null) metrics.temp_c = round1(maxC);
}

async function collectDisk(metrics) {
  const { stdout } = await execFileP('df', ['-kP', '/']);
  const rows = stdout.trim().split('\n').filter(Boolean);
  if (rows.length < 2) throw new Error('unexpected df output');
  // Filesystem 1024-blocks Used Available Capacity Mounted-on
  const fields = rows[rows.length - 1].trim().split(/\s+/);
  const blocksKb = Number(fields[1]);
  const usedKb = Number(fields[2]);
  if (!Number.isFinite(blocksKb) || blocksKb <= 0) throw new Error('unexpected df fields');
  metrics.disk_total_gb = round2(blocksKb / 1048576);
  if (Number.isFinite(usedKb)) {
    metrics.disk_used_gb = round2(usedKb / 1048576);
    metrics.disk_percent = round1((usedKb / blocksKb) * 100);
  }
}

// systemd 失败单元：心跳周期也带（30s 缓存，避免 5s 心跳每次 exec）；快照会强制刷新一次。
let failedUnitsCache = { at: 0, count: 0 };
async function collectFailedUnits(metrics) {
  const now = Date.now();
  if (!failedUnitsCache.at || now - failedUnitsCache.at > 30_000) {
    try {
      const { stdout } = await execFileP('systemctl', ['--failed', '--no-legend', '--plain'], { timeout: 3000 });
      failedUnitsCache = { at: now, count: stdout.split('\n').filter((line) => line.trim()).length };
    } catch {
      failedUnitsCache = { at: now, count: 0 };
    }
  }
  metrics.failed_units = failedUnitsCache.count;
}

// BPU 尽力而为：文件不存在 / debugfs 未挂载 / 权限不足都静默跳过，绝不报错。
// 常见路径：/sys/devices/system/bpu/bpu*/core_util*、/sys/kernel/debug/bpu*/...
async function readUtilFile(filePath) {
  const raw = (await readFile(filePath, 'utf8')).trim().split(/\s+/)[0];
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return null;
  // 归一化尽力而为：>100 视为千分数（如 BPU sysfs 常见的 core_utilization）
  return Math.min(100, round1(value > 100 ? value / 10 : value));
}

async function collectBpu(metrics) {
  const roots = ['/sys/devices/system/bpu', '/sys/kernel/debug'];
  for (const root of roots) {
    let entries;
    try {
      entries = (await readdir(root)).filter((name) => name.startsWith('bpu'));
    } catch {
      continue;
    }
    for (const name of entries) {
      const index = name.match(/bpu(\d+)/);
      const label = index ? `bpu${index[1]}` : name.replace(/[^a-z0-9]/gi, '');
      let files;
      try {
        files = (await readdir(join(root, name))).filter((f) => /util|ratio/i.test(f));
      } catch {
        continue;
      }
      for (const file of files) {
        try {
          const util = await readUtilFile(join(root, name, file));
          if (util == null) continue;
          // 统一成 <bpuN>_<util|ratio>：单样本指标有 32 项上限，每个 BPU 最多占 1 个键
          metrics[`${label}_${/ratio/i.test(file) ? 'ratio' : 'util'}`] = util;
        } catch {
          // 读不到就跳过
        }
      }
    }
  }
}

async function collectUptime(metrics) {
  const seconds = Number((await readFile('/proc/uptime', 'utf8')).trim().split(/\s+/)[0]);
  if (Number.isFinite(seconds)) metrics.uptime_s = round1(seconds);
}

// CPU 当前/最高频（MHz）；部分内核不暴露 cpufreq 时静默跳过
async function collectCpuFreq(metrics) {
  const base = '/sys/devices/system/cpu/cpu0/cpufreq';
  const cur = Number((await readFile(join(base, 'scaling_cur_freq'), 'utf8')).trim());
  if (Number.isFinite(cur) && cur > 0) metrics.cpu_freq_mhz = Math.round(cur / 1000);
  const max = Number((await readFile(join(base, 'cpuinfo_max_freq'), 'utf8')).trim());
  if (Number.isFinite(max) && max > 0) metrics.cpu_freq_max_mhz = Math.round(max / 1000);
}

// PSI 压力指数（avg10，0–100）：io/cpu/memory 的 some 表示至少一个任务受阻的时间占比
async function collectPsi(metrics) {
  for (const [name, key] of [['cpu', 'psi_cpu_some'], ['io', 'psi_io_some'], ['memory', 'psi_mem_some']]) {
    try {
      const text = await readFile(`/proc/pressure/${name}`, 'utf8');
      const line = text.split('\n').find((item) => item.startsWith('some '));
      const match = line && /avg10=([\d.]+)/.exec(line);
      if (match) metrics[key] = round1(Number(match[1]));
    } catch {
      // 内核 < 4.20 或未启用 PSI：跳过
    }
  }
}

let prevCtxt = null; // /proc/stat ctxt 是累计值，需两次差值

async function collectProc(metrics) {
  const lines = (await readFile('/proc/stat', 'utf8')).split('\n');
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === 'procs_running' && Number.isFinite(Number(parts[1]))) metrics.proc_running = Number(parts[1]);
    else if (parts[0] === 'procs_blocked' && Number.isFinite(Number(parts[1]))) metrics.proc_blocked = Number(parts[1]);
    else if (parts[0] === 'ctxt' && Number.isFinite(Number(parts[1]))) {
      const ctxt = Number(parts[1]);
      const now = Date.now();
      if (prevCtxt && now > prevCtxt.at && ctxt >= prevCtxt.ctxt) {
        metrics.ctxt_per_s = Math.round((ctxt - prevCtxt.ctxt) / ((now - prevCtxt.at) / 1000));
      }
      prevCtxt = { at: now, ctxt };
    }
  }
}

async function collectOom(metrics) {
  const match = /^oom_kill\s+(\d+)/m.exec(await readFile('/proc/vmstat', 'utf8'));
  if (match) metrics.oom_kill = Number(match[1]);
}

let prevNet = null; // 网络字节计数累计值，需两次差值换算 kbps

async function collectNet(metrics) {
  const text = await readFile('/proc/net/dev', 'utf8');
  let rxBytes = 0;
  let txBytes = 0;
  let errs = 0;
  for (const line of text.split('\n')) {
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const name = line.slice(0, idx).trim();
    if (!name || name === 'lo') continue;
    const cols = line.slice(idx + 1).trim().split(/\s+/).map(Number);
    if (cols.length < 12 || !Number.isFinite(cols[0])) continue;
    rxBytes += cols[0];
    errs += (cols[2] || 0) + (cols[3] || 0) + (cols[10] || 0) + (cols[11] || 0); // rx errs/drop + tx errs/drop
    txBytes += cols[8] || 0;
  }
  metrics.net_errs = errs;
  const now = Date.now();
  if (prevNet && now > prevNet.at) {
    const seconds = (now - prevNet.at) / 1000;
    metrics.net_rx_kbps = Math.max(0, Math.round((((rxBytes - prevNet.rxBytes) * 8) / 1000 / seconds) * 10) / 10);
    metrics.net_tx_kbps = Math.max(0, Math.round((((txBytes - prevNet.txBytes) * 8) / 1000 / seconds) * 10) / 10);
  }
  prevNet = { at: now, rxBytes, txBytes };
}

// ---- 磁盘 IO（/proc/diskstats，只统计整盘，避免分区双算；差值换算 KB/s） ----
let prevDiskIo = null;
const WHOLE_DISK = /^(mmcblk\d+|sd[a-z]+|nvme\d+n\d+|vd[a-z]+|xvd[a-z]+)$/;

async function collectDiskIo(metrics) {
  const text = await readFile('/proc/diskstats', 'utf8');
  let readSectors = 0;
  let writeSectors = 0;
  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 10) continue;
    const name = parts[2] || '';
    if (!WHOLE_DISK.test(name)) continue; // 只算整盘（mmcblk0 / sda / nvme0n1），跳过分区与 loop
    readSectors += Number(parts[5]) || 0; // sectors read
    writeSectors += Number(parts[9]) || 0; // sectors written
  }
  const now = Date.now();
  if (prevDiskIo && now > prevDiskIo.at) {
    const seconds = (now - prevDiskIo.at) / 1000;
    metrics.disk_read_kbps = Math.max(0, Math.round(((readSectors - prevDiskIo.readSectors) * 512 / 1024 / seconds) * 10) / 10);
    metrics.disk_write_kbps = Math.max(0, Math.round(((writeSectors - prevDiskIo.writeSectors) * 512 / 1024 / seconds) * 10) / 10);
  }
  prevDiskIo = { at: now, readSectors, writeSectors };
}

// ---- socket 连接与打开文件数（资源耗尽类故障的前兆：fd 泄漏、连接堆积） ----
async function collectSockstat(metrics) {
  const text = await readFile('/proc/net/sockstat', 'utf8');
  const pick = (line) => {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    const map = {};
    for (let i = 0; i + 1 < tokens.length; i += 2) map[tokens[i]] = tokens[i + 1];
    return map;
  };
  for (const line of text.split('\n')) {
    if (line.startsWith('sockets:')) {
      const used = Number(pick(line.slice('sockets:'.length)).used);
      if (Number.isFinite(used)) metrics.sock_used = used;
    } else if (line.startsWith('TCP:')) {
      const tcp = pick(line.slice('TCP:'.length));
      const inuse = Number(tcp.inuse);
      const tw = Number(tcp.tw);
      if (Number.isFinite(inuse)) metrics.tcp_conn = inuse;
      if (Number.isFinite(tw)) metrics.tcp_tw = tw;
    }
  }
}

async function collectFileNr(metrics) {
  const fields = (await readFile('/proc/sys/fs/file-nr', 'utf8')).trim().split(/\s+/);
  const used = Number(fields[0]);
  if (Number.isFinite(used)) metrics.open_fds = used;
}

// ---- 应用层指标：读取应用写入的 JSON 文件（帧率 / 推理耗时 / ROS 节点数等） ----
// 纯函数便于单测：把应用 JSON 归一化为 {metrics, ageMs}；非法/过期返回 null。
export function normalizeAppMetrics(raw, nowMs = Date.now()) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const tsRaw = Number(parsed.ts ?? parsed.timestamp);
  let ageMs = null;
  if (Number.isFinite(tsRaw) && tsRaw > 0) {
    const tsMs = tsRaw > 1e12 ? tsRaw : tsRaw * 1000;
    ageMs = nowMs - tsMs;
    if (ageMs > APP_METRICS_MAX_AGE_MS) return null; // 过期：应用可能已卡死，不再上报僵尸值
  }
  const source = parsed.metrics && typeof parsed.metrics === 'object' && !Array.isArray(parsed.metrics)
    ? parsed.metrics
    : parsed;
  const metrics = {};
  for (const [key, value] of Object.entries(source)) {
    if (Object.keys(metrics).length >= APP_METRICS_MAX_KEYS) break;
    if (key === 'ts' || key === 'timestamp' || key === 'metrics') continue;
    const num = Number(value);
    if (!Number.isFinite(num)) continue;
    const safe = String(key).toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
    if (!safe) continue;
    metrics[safe.startsWith('app_') ? safe : `app_${safe}`] = Math.round(num * 100) / 100;
  }
  return Object.keys(metrics).length ? { metrics, ageMs } : null;
}

async function collectApp(metrics) {
  let raw;
  try {
    raw = await readFile(APP_METRICS_PATH, 'utf8');
  } catch {
    return; // 应用未埋点：静默跳过
  }
  const normalized = normalizeAppMetrics(raw, Date.now());
  if (!normalized) return;
  Object.assign(metrics, normalized.metrics);
  if (normalized.ageMs !== null) metrics.app_heartbeat_age = Math.max(0, Math.round(normalized.ageMs / 1000));
}

// ---- 机器人本体指标：电池等可从 sysfs 直接读；IMU/电机/相机/ROS 由助手写 robot-metrics.json ----

async function readSysfsNumber(path) {
  try {
    const text = (await readFile(path, 'utf8')).trim();
    if (!text) return null;
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

async function collectBattery(metrics) {
  let names;
  try {
    names = await readdir('/sys/class/power_supply');
  } catch {
    return;
  }
  for (const name of names) {
    const base = `/sys/class/power_supply/${name}`;
    let type = '';
    try { type = (await readFile(`${base}/type`, 'utf8')).trim(); } catch { /* skip */ }
    if (type !== 'Battery' && type !== 'UPS') continue;
    const capacity = await readSysfsNumber(`${base}/capacity`);
    if (capacity === null) continue;
    metrics.robot_battery_percent = round1(Math.max(0, Math.min(100, capacity)));
    try {
      const status = (await readFile(`${base}/status`, 'utf8')).trim();
      metrics.robot_battery_charging = /^charging$/i.test(status) ? 1 : 0;
    } catch { /* status 可缺省 */ }
    const voltage = await readSysfsNumber(`${base}/voltage_now`);
    if (voltage !== null && voltage > 0) metrics.robot_battery_voltage_v = round2(voltage / 1e6);
    const current = await readSysfsNumber(`${base}/current_now`);
    if (current !== null) metrics.robot_battery_current_a = round2(Math.abs(current) / 1e6);
    const temp = await readSysfsNumber(`${base}/temp`);
    if (temp !== null && temp > 0) metrics.robot_battery_temp_c = round1(temp / 10);
    return; // 只取第一块可用电池
  }
}

/** 解析 robot-metrics.json（或平铺对象）为 robot_<key>，非法键/非数值跳过，超过 5 分钟视为过期。 */
export function normalizeRobotMetrics(raw, nowMs = Date.now()) {
  const parsed = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : raw;
  const source = parsed && typeof parsed === 'object' && parsed.metrics && typeof parsed.metrics === 'object'
    ? parsed.metrics
    : parsed;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const stamp = parsed && (parsed.ts ?? parsed.timestamp);
  if (typeof stamp === 'number' && Number.isFinite(stamp) && stamp > 0) {
    const stampMs = stamp < 1e12 ? stamp * 1000 : stamp;
    if (nowMs - stampMs > ROBOT_METRICS_MAX_AGE_MS) return null;
  }
  const metrics = {};
  for (const [key, entry] of Object.entries(source)) {
    if (Object.keys(metrics).length >= ROBOT_METRICS_MAX_FILE_KEYS) break;
    if (key === 'ts' || key === 'timestamp' || key === 'metrics') continue;
    const num = Number(entry);
    if (!Number.isFinite(num)) continue;
    const safe = String(key).toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
    if (!safe) continue;
    metrics[safe.startsWith('robot_') ? safe : `robot_${safe}`] = round2(num);
  }
  return Object.keys(metrics).length ? metrics : null;
}

async function collectRobot(metrics) {
  await collectBattery(metrics);
  let raw;
  try {
    raw = await readFile(ROBOT_METRICS_PATH, 'utf8');
  } catch {
    return; // 未部署机器人本体埋点：静默跳过
  }
  const normalized = normalizeRobotMetrics(raw, Date.now());
  if (!normalized) return;
  let extra = 0;
  for (const [key, value] of Object.entries(normalized)) {
    if (key in metrics) { metrics[key] = value; continue; }
    if (extra >= ROBOT_METRICS_MAX_FILE_KEYS) break;
    metrics[key] = value;
    extra += 1;
  }
}

// 超出服务端 64 项上限时按此优先级裁剪，保证核心指标在前
const METRIC_PRIORITY = [
  'cpu_percent', 'cpu_iowait', 'cpu_cores', 'mem_percent', 'mem_used_mb', 'mem_total_mb', 'swap_percent',
  'temp_c', 'temp_cpu_c', 'temp_ddr_c', 'disk_percent', 'disk_used_gb', 'disk_total_gb', 'load1', 'load5', 'load15',
  'bpu', 'cpu_freq_mhz', 'cpu_freq_max_mhz', 'psi_cpu_some', 'psi_io_some', 'psi_mem_some',
  'proc_running', 'proc_blocked', 'ctxt_per_s', 'oom_kill', 'net_rx_kbps', 'net_tx_kbps', 'net_errs',
  'disk_read_kbps', 'disk_write_kbps', 'sock_used', 'tcp_conn', 'tcp_tw', 'open_fds', 'uptime_s',
  'coredumps', 'oops_count', 'systemd_degraded', 'edge_restarts', 'dmesg_errors', 'journal_errors', 'failed_units',
  'watchdog_present', 'outbox_pending', 'ring_last_age_s',
  'local_alert_', 'robot_', 'app_',
];

function enforceMetricBudget(metrics) {
  const keys = Object.keys(metrics);
  if (keys.length <= MAX_METRICS_PER_SAMPLE) return metrics;
  const rank = (key) => {
    const index = METRIC_PRIORITY.findIndex((prefix) => (prefix.endsWith('_') ? key.startsWith(prefix) : key === prefix));
    return index < 0 ? METRIC_PRIORITY.length : index;
  };
  const kept = [...keys].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_METRICS_PER_SAMPLE);
  const ordered = {};
  for (const key of kept) ordered[key] = metrics[key];
  return ordered;
}

// 轻量采集（只读 /proc 与 /sys，不 exec）：用于 1Hz pre-trigger 环形缓冲
const FAST_COLLECTORS = {
  cpu: collectCpu,
  mem: collectMemory,
  load: collectLoad,
  temp: collectTemperature,
  bpu: collectBpu,
  cpufreq: collectCpuFreq,
  psi: collectPsi,
  proc: collectProc,
  net: collectNet,
  diskio: collectDiskIo,
  sock: collectSockstat,
  fds: collectFileNr,
  robot: collectRobot,
  app: collectApp,
};
// 全量采集（额外执行 df / 读 vmstat 与 uptime / 查失败单元）
const FULL_COLLECTORS = {
  ...FAST_COLLECTORS,
  disk: collectDisk,
  oom: collectOom,
  uptime: collectUptime,
  failedUnits: collectFailedUnits,
};

async function collectWith(collectors, ts) {
  const metrics = {};
  const dropped = [];
  for (const [name, collect] of Object.entries(collectors)) {
    try {
      await collect(metrics);
    } catch {
      dropped.push(name); // 单项采集失败不影响其他项，轮日志里报 drop=<names>
    }
  }
  try {
    applyLocalRuleMetrics(metrics); // 端侧本地规则：命中写 local_alert_<rule>=1（离线时随 outbox 补传）
  } catch { /* 规则评估失败不影响采集 */ }
  return { ts, metrics: enforceMetricBudget(metrics), dropped };
}

async function collectSample(ts) {
  return collectWith(FULL_COLLECTORS, ts);
}

async function collectFastSample(ts) {
  return collectWith(FAST_COLLECTORS, ts);
}

// ---- 秒级环形日志：1Hz 轻量样本落盘，保留最近 N 小时 / 上限 M MB；告警时取出 pre-trigger 窗口 ----

const RING_DISK_KEYS = new Set([
  'cpu_percent', 'cpu_iowait', 'mem_percent', 'load1',
  'temp_c', 'temp_cpu_c', 'temp_ddr_c', 'bpu', 'cpu_freq_mhz',
  'psi_cpu_some', 'psi_io_some', 'psi_mem_some',
  'proc_running', 'proc_blocked', 'net_rx_kbps', 'net_tx_kbps',
  'disk_read_kbps', 'disk_write_kbps', 'sock_used', 'tcp_conn',
]);

/** 环形日志只保留核心指标 + robot_ / app_，单行约 300-500 字节。 */
export function compactRingMetrics(metrics) {
  const out = {};
  for (const [key, value] of Object.entries(metrics || {})) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    if (RING_DISK_KEYS.has(key) || key.startsWith('robot_') || key.startsWith('app_') || key.startsWith('local_alert_')) {
      out[key] = value;
    }
  }
  return out;
}

let ringAppendsSinceTrim = 0;
let lastRingTrimAt = 0;

async function trimRingDisk() {
  if (RING_DISK_HOURS <= 0) return;
  let raw;
  try {
    raw = await readFile(RING_DISK_PATH, 'utf8');
  } catch {
    return;
  }
  const cutoff = Date.now() - RING_DISK_HOURS * 3600 * 1000;
  const maxBytes = RING_DISK_MAX_MB * 1024 * 1024;
  const kept = [];
  let bytes = 0;
  const lines = raw.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!entry || !Number.isFinite(entry.ts) || entry.ts < cutoff) continue;
    const size = Buffer.byteLength(line, 'utf8') + 1;
    if (bytes + size > maxBytes) break; // 从最新往回保留，超上限就截断最旧
    kept.push(line);
    bytes += size;
  }
  const body = kept.length ? `${kept.reverse().join('\n')}\n` : '';
  const currentBytes = Buffer.byteLength(raw, 'utf8');
  const dropped = lines.filter((line) => line.trim()).length - kept.length;
  if (!dropped && currentBytes <= maxBytes) return;
  await mkdir(dirname(RING_DISK_PATH), { recursive: true });
  const tmp = `${RING_DISK_PATH}.tmp`;
  await writeFile(tmp, body, 'utf8');
  await rename(tmp, RING_DISK_PATH);
}

async function appendRingDisk(sample) {
  if (RING_DISK_HOURS <= 0 || !sample || !sample.metrics) return;
  const entry = { ts: sample.ts, metrics: compactRingMetrics(sample.metrics) };
  if (!Object.keys(entry.metrics).length) return;
  await mkdir(dirname(RING_DISK_PATH), { recursive: true });
  await appendFile(RING_DISK_PATH, `${JSON.stringify(entry)}\n`, 'utf8');
  ringAppendsSinceTrim += 1;
  if (ringAppendsSinceTrim >= 30) {
    ringAppendsSinceTrim = 0;
    const now = Date.now();
    if (!lastRingTrimAt) lastRingTrimAt = now;
    let oversized = false;
    try { oversized = (await stat(RING_DISK_PATH)).size > RING_DISK_MAX_MB * 1024 * 1024; } catch { /* ignore */ }
    // 每 30 分钟按保留时长清理一次（避免只在上限触发时超出hours），超过大小上限立即清理
    if (oversized || now - lastRingTrimAt >= 30 * 60 * 1000) {
      lastRingTrimAt = now;
      await trimRingDisk();
    }
  }
}

async function loadRingDisk(windowMs) {
  if (RING_DISK_HOURS <= 0) return [];
  let raw;
  try {
    raw = await readFile(RING_DISK_PATH, 'utf8');
  } catch {
    return [];
  }
  const floor = Date.now() - windowMs;
  const out = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = JSON.parse(trimmed);
      if (entry && Number.isFinite(entry.ts) && entry.ts >= floor && entry.metrics && typeof entry.metrics === 'object') {
        out.push({ ts: entry.ts, metrics: entry.metrics });
      }
    } catch { /* 坏行忽略 */ }
  }
  return out;
}

// ---- 突发抓拍：1Hz 连续采样，抓瞬态毛刺（进程启动、GC 停顿、GPU/BPU 抖动、温度尖峰） ----

async function collectBurst(seconds) {
  const count = Math.max(1, Math.min(BURST_MAX_SAMPLES, Math.round(seconds)));
  await collectSample(Date.now()); // 预热一次，让 cpu / ctxt / net 差值类指标在第一个样本就有值
  const samples = [];
  for (let i = 0; i < count; i++) {
    const started = Date.now();
    samples.push(await collectSample(started));
    if (i < count - 1) {
      const wait = Math.max(0, BURST_INTERVAL_MS - (Date.now() - started));
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return samples;
}

function detectAlert(sample, cores) {
  const m = sample.metrics || {};
  const reasons = [];
  if (typeof m.temp_c === 'number' && m.temp_c > 85) reasons.push(`temp=${m.temp_c}`);
  if (typeof m.disk_percent === 'number' && m.disk_percent > 90) reasons.push(`disk=${m.disk_percent}`);
  if (typeof m.mem_percent === 'number' && m.mem_percent > 95) reasons.push(`mem=${m.mem_percent}`);
  if (typeof m.swap_percent === 'number' && m.swap_percent > 80) reasons.push(`swap=${m.swap_percent}`);
  if (typeof m.load1 === 'number' && cores > 0 && m.load1 > cores * 2) reasons.push(`load=${m.load1}`);
  if (typeof m.psi_io_some === 'number' && m.psi_io_some > 50) reasons.push(`psi_io=${m.psi_io_some}`);
  if (typeof m.psi_cpu_some === 'number' && m.psi_cpu_some > 50) reasons.push(`psi_cpu=${m.psi_cpu_some}`);
  return reasons;
}

// 按 /proc/sys/kernel/core_pattern 推断 core 文件落点（纯函数，便于单测）：
// - systemd-coredump：/var/lib/systemd/coredump
// - 绝对路径模板（如 /var/crash/core.%e.%p）：取目录与文件名前缀
// - 相对名（如 core）：进程 cwd 不可预知，退化为常见目录扫描
function coreDumpSearchSpec(pattern) {
  const raw = String(pattern ?? '').trim();
  if (raw.includes('systemd-coredump')) {
    return { kind: 'systemd', dirs: ['/var/lib/systemd/coredump'], prefix: 'core' };
  }
  if (raw.startsWith('/')) {
    const slash = raw.lastIndexOf('/');
    const dir = raw.slice(0, slash) || '/';
    const base = raw.slice(slash + 1).split('%')[0].replace(/\.+$/, '') || 'core';
    return { kind: 'file', dirs: [dir], prefix: base };
  }
  const base = raw.split('%')[0].replace(/\.+$/, '') || 'core';
  return { kind: 'relative', dirs: ['/var/crash', '/tmp', '/root'], prefix: base };
}

async function countCoreDumpFiles() {
  let pattern = '';
  try {
    pattern = (await readFile('/proc/sys/kernel/core_pattern', 'utf8')).trim();
  } catch { /* 读不到时按默认 core 处理 */ }
  const spec = coreDumpSearchSpec(pattern);
  let total = 0;
  for (const dir of spec.dirs) {
    let names = [];
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name === spec.prefix || name.startsWith(`${spec.prefix}.`)) total += 1;
    }
  }
  return total;
}

// ---- 远程快照：在板端直接收一次系统快照摘要（不依赖 SSH），走心跳上报 ----
// 用于 d-obs 下发 snapshot 命令时云端也能拿到内核/服务/日志层面的状态。
async function collectSnapshotSummary() {
  const base = await collectSample(Date.now());
  const metrics = { ...base.metrics };
  const parts = [];
  let warnings = 0;
  const flagged = (cond) => { if (cond) warnings += 1; };

  try {
    const { stdout } = await execFileP('dmesg', ['-T'], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 });
    const lines = stdout.split('\n').filter((line) => /error|fail|oom|thermal|timeout|i2c|usb|reset|panic|watchdog|oops|call trace|soft lockup/i.test(line));
    metrics.dmesg_errors = lines.length;
    metrics.oops_count = stdout.split('\n').filter((line) => /Oops|BUG:|kernel panic|soft lockup|hard lockup|Call Trace/i.test(line)).length;
    if (lines.length) parts.push(`dmesg=${lines.length}(${lines[lines.length - 1].trim().slice(0, 90)})`);
  } catch {
    metrics.dmesg_errors = -1; // dmesg 受限（非 root / 内核禁用）时标记不可读
  }

  try {
    metrics.coredumps = await countCoreDumpFiles();
    if (metrics.coredumps > 0) parts.push(`coredumps=${metrics.coredumps}`);
  } catch {
    metrics.coredumps = 0;
  }

  try {
    const watchdogs = (await readdir('/dev')).filter((name) => name.startsWith('watchdog'));
    metrics.watchdog_present = watchdogs.length ? 1 : 0;
  } catch { /* /dev 不可读时跳过 */ }

  try {
    const { stdout } = await execFileP('systemctl', ['is-system-running'], { timeout: 5000 });
    const state = stdout.trim();
    metrics.systemd_degraded = state === 'degraded' ? 1 : 0;
    if (metrics.systemd_degraded) parts.push('systemd=degraded');
  } catch (error) {
    const state = String(error && error.stdout ? error.stdout : '').trim();
    metrics.systemd_degraded = state === 'degraded' ? 1 : 0;
    if (metrics.systemd_degraded) parts.push('systemd=degraded');
  }

  try {
    const { stdout } = await execFileP('systemctl', ['list-units', '--type=service', '--state=active', 'rdk-edge-agent@*', '--no-legend', '--plain'], { timeout: 5000 });
    const unit = stdout.trim().split('\n')[0]?.trim().split(/\s+/)[0] || '';
    if (unit) {
      const { stdout: restarts } = await execFileP('systemctl', ['show', unit, '-p', 'NRestarts', '--value'], { timeout: 5000 });
      const value = Number(restarts.trim());
      if (Number.isFinite(value)) metrics.edge_restarts = value;
    }
  } catch { /* 非 systemd 或权限不足时跳过 */ }

  try {
    const { stdout } = await execFileP(
      'journalctl', ['-p', 'err', '-n', '100', '--no-pager', '-q'], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 },
    );
    const lines = stdout.split('\n').filter((line) => line.trim());
    metrics.journal_errors = lines.length;
    if (lines.length) parts.push(`journal=${lines.length}(${lines[lines.length - 1].trim().slice(0, 90)})`);
  } catch {
    metrics.journal_errors = -1;
  }

  try {
    const { stdout } = await execFileP('systemctl', ['--failed', '--no-legend', '--plain'], { timeout: 5000 });
    const lines = stdout.split('\n').filter((line) => line.trim());
    metrics.failed_units = lines.length;
    if (lines.length) parts.push(`failed_units=${lines.map((line) => line.trim().split(/\s+/)[0]).slice(0, 3).join(',')}`);
  } catch { /* systemd 不可用 */ }

  try {
    const rawOutbox = await readFile(OUTBOX_PATH, 'utf8');
    metrics.outbox_pending = rawOutbox.split('\n').filter((line) => line.trim()).length;
  } catch {
    metrics.outbox_pending = 0;
  }
  try {
    const rawRing = await readFile(RING_DISK_PATH, 'utf8');
    const lastLine = rawRing.split('\n').filter((line) => line.trim()).pop();
    const lastEntry = lastLine ? JSON.parse(lastLine) : null;
    if (lastEntry && Number.isFinite(Number(lastEntry.ts))) {
      metrics.ring_last_age_s = Math.max(0, Math.round((Date.now() - Number(lastEntry.ts)) / 1000));
    }
  } catch { /* 未启用环形日志时跳过 */ }

  flagged(typeof metrics.temp_c === 'number' && metrics.temp_c > 80);
  flagged(typeof metrics.disk_percent === 'number' && metrics.disk_percent > 90);
  flagged(typeof metrics.mem_percent === 'number' && metrics.mem_percent > 95);
  flagged(typeof metrics.dmesg_errors === 'number' && metrics.dmesg_errors > 0);
  flagged(typeof metrics.journal_errors === 'number' && metrics.journal_errors > 0);
  flagged(typeof metrics.failed_units === 'number' && metrics.failed_units > 0);
  flagged(typeof metrics.oom_kill === 'number' && metrics.oom_kill > 0);
  flagged(typeof metrics.oops_count === 'number' && metrics.oops_count > 0);
  flagged(typeof metrics.coredumps === 'number' && metrics.coredumps > 0);
  flagged(metrics.systemd_degraded === 1);

  const compact = enforceMetricBudget(metrics);
  return {
    sample: { ts: base.ts, metrics: compact },
    warnings,
    metrics: compact,
    summary: `${warnings} warnings; metrics=${Object.keys(compact).length}${parts.length ? `; ${parts.join('; ')}` : ''}`,
  };
}

// ---- outbox（store-and-forward）：JSONL，每行 {ts, metrics}；原子写（tmp+rename）崩溃安全 ----

function compactOutbox(entries) {
  const sorted = [...entries].sort((a, b) => a.ts - b.ts);
  if (sorted.length > OUTBOX_MAX_ENTRIES) sorted.splice(0, sorted.length - OUTBOX_MAX_ENTRIES); // 丢最旧
  return sorted;
}

async function loadOutbox() {
  let raw;
  try {
    raw = await readFile(OUTBOX_PATH, 'utf8');
  } catch {
    return [];
  }
  const byTs = new Map(); // 按 ts 去重，同 ts 保留后出现的
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = JSON.parse(trimmed);
      if (entry && Number.isFinite(entry.ts) && entry.metrics && typeof entry.metrics === 'object') {
        byTs.set(entry.ts, { ts: entry.ts, metrics: entry.metrics });
      }
    } catch {
      // 坏行直接忽略
    }
  }
  return [...byTs.values()];
}

async function writeOutbox(entries) {
  await mkdir(dirname(OUTBOX_PATH), { recursive: true });
  const tmp = `${OUTBOX_PATH}.tmp`;
  const body = entries.map((entry) => JSON.stringify(entry)).join('\n');
  await writeFile(tmp, body ? `${body}\n` : '', 'utf8');
  await rename(tmp, OUTBOX_PATH);
}

// ---- 上报 ----

async function reportHeartbeat(token, model, firmware, samples) {
  const response = await fetch(`${REPORT_URL}/api/edge/heartbeat`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-rdk-device-token': token,
      'user-agent': `d-obs-edge-agent/${AGENT_VERSION}`,
    },
    body: JSON.stringify({ agentVersion: AGENT_VERSION, model, firmware, intervalSeconds, samples: samples.map(({ ts, metrics }) => ({ ts, metrics })) }),
    signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
  });
  return { ok: response.status >= 200 && response.status < 300, status: response.status };
}

function droppedLabel(samples) {
  const dropped = [...new Set(samples.flatMap((sample) => (sample.dropped ? sample.dropped : [])))];
  return dropped.length ? ` drop=${dropped.join(',')}` : '';
}

async function runRound(token, model, firmware, preSamples = []) {
  const now = Date.now();
  const fresh = preSamples.length ? preSamples : [await collectSample(now)];

  const buffered = (await loadOutbox()).filter((entry) => entry.ts >= now - SAMPLE_MAX_AGE_MS); // >7 天直接丢弃
  const byTs = new Map();
  for (const entry of buffered) byTs.set(entry.ts, entry);
  // 断网恢复回填：offline 期间独立 1Hz 采样只写进本地 ring，恢复后的首个成功上报把它并进 payload，
  // 让故障窗口在数据面连续（只补 outbox 缺失的 ts；正常心跳不会因此变成 1Hz 洪泛）
  if (outageStartedAt > 0) {
    // 从上一个正常心跳间隔前开始补，盖住「注入发生 → 首次上报失败」之间的 1Hz 采样，避免窗口开头留 5s 缝
    const backfillFrom = outageStartedAt - Math.max(intervalSeconds, 1) * 1000;
    let backfill = [];
    try {
      backfill = await loadRingDisk(Math.max(1000, now - backfillFrom + 1500));
    } catch { /* ring 不可读时只依赖 outbox */ }
    for (const entry of backfill) {
      if (entry.ts < backfillFrom || entry.ts > now + 500) continue;
      if (!byTs.has(entry.ts)) byTs.set(entry.ts, { ts: entry.ts, metrics: compactRingMetrics(entry.metrics) });
    }
  }
  for (const sample of fresh) byTs.set(sample.ts, sample); // 当前样本优先，覆盖同 ts 的缓冲项
  const all = [...byTs.values()].sort((a, b) => a.ts - b.ts); // 旧→新，FIFO 追平积压
  const send = all.slice(-MAX_SAMPLES_PER_HEARTBEAT); // 最多 240，最新的优先上报
  const sentTs = new Set(send.map((entry) => entry.ts));

  try {
    const { ok, status } = await reportHeartbeat(token, model, firmware, send);
    if (!ok) throw new Error(`HTTP ${status}`);
    const remaining = all.filter((entry) => !sentTs.has(entry.ts)); // 成功后截断已上报样本
    await writeOutbox(remaining);
    outageStartedAt = 0;
    await handleCommands(token, model, firmware);
    log(
      `dev=${DEVICE_ID} samples=${send.length} report=ok status=${status} outbox=${remaining.length}` +
        droppedLabel(fresh),
    );
    return { sample: fresh[fresh.length - 1], samples: fresh.length };
  } catch (error) {
    // 失败：当前样本并入 outbox（未发送的旧样本原样保留，下轮再试）
    if (!outageStartedAt) outageStartedAt = now;
    const remaining = compactOutbox(all);
    await writeOutbox(remaining);
    log(
      `dev=${DEVICE_ID} samples=${send.length} report=fail buffered=+${fresh.length} outbox=${remaining.length}` +
        ` error=${shortError(error)}` +
        droppedLabel(fresh),
    );
    return { sample: fresh[fresh.length - 1], samples: fresh.length };
  }
}

// ---- 下行命令：认领 → 执行 → 回执（v1 只有 ping / set-interval / update-agent） ----

async function ackCommand(token, commandId, status, result) {
  const response = await fetch(`${REPORT_URL}/api/edge/commands/${encodeURIComponent(commandId)}/ack`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-rdk-device-token': token,
      'user-agent': 'd-obs-edge-agent/1',
    },
    body: JSON.stringify({ status, result }),
    signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
  });
  if (!(response.status >= 200 && response.status < 300)) throw new Error(`ack HTTP ${response.status}`);
}

async function handleCommands(token, model = '', firmware = '') {
  let commands = [];
  try {
    const response = await fetch(`${REPORT_URL}/api/edge/commands/claim`, {
      method: 'POST',
      headers: { 'x-rdk-device-token': token, 'user-agent': `d-obs-edge-agent/${AGENT_VERSION}` },
      signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || !data.ok) return;
    commands = Array.isArray(data.commands) ? data.commands : [];
  } catch {
    return; // 认领失败不打断上报主流程
  }
  for (const cmd of commands) {
    let status = 'ok';
    let result = '';
    try {
      if (cmd.type === 'ping') {
        result = 'pong';
      } else if (cmd.type === 'set-interval') {
        const seconds = Number(cmd.payload?.intervalSeconds);
        if (!Number.isFinite(seconds) || seconds < 5 || seconds > 3600) throw new Error('bad intervalSeconds');
        intervalSeconds = seconds;
        await mkdir(dirname(INTERVAL_OVERRIDE_PATH), { recursive: true });
        await writeFile(INTERVAL_OVERRIDE_PATH, String(seconds), 'utf8');
        result = `interval=${seconds}s`;
      } else if (cmd.type === 'update-agent') {
        const script = await fetch(`${REPORT_URL}/api/edge/agent-script`, { signal: AbortSignal.timeout(REPORT_TIMEOUT_MS) });
        if (!(script.status >= 200 && script.status < 300)) throw new Error(`script HTTP ${script.status}`);
        const source = await script.text();
        if (!source.includes('d-obs-edge-agent') || source.length < 1000) throw new Error('script marker missing');
        const tmp = `${AGENT_PATH}.update`;
        await writeFile(tmp, source, 'utf8');
        await rename(tmp, AGENT_PATH);
        result = `updated ${source.length}B, restarting`;
        await ackCommand(token, cmd.id, status, result).catch(() => {});
        log(`dev=${DEVICE_ID} command=update-agent applied, exiting for supervisor restart`);
        process.exit(0);
      } else if (cmd.type === 'capture-burst') {
        const raw = Number(cmd.payload?.seconds);
        const seconds = Number.isFinite(raw) && raw >= 1
          ? Math.min(COMMAND_BURST_MAX_SECONDS, Math.round(raw))
          : COMMAND_BURST_DEFAULT_SECONDS;
        const burst = await collectBurst(seconds);
        await runRound(token, model, firmware, burst);
        result = `samples=${burst.length} seconds=${seconds}`;
      } else if (cmd.type === 'snapshot') {
        const snap = await collectSnapshotSummary();
        await runRound(token, model, firmware, [snap.sample]);
        result = snap.summary;
      } else if (cmd.type === 'restart-service') {
        const unit = String(cmd.payload?.unit || '').trim();
        if (!RESTART_UNIT_PATTERNS.some((pattern) => pattern.test(unit))) throw new Error(`unit not allowed: ${unit}`);
        await execFileP('systemctl', ['restart', unit], { timeout: 20000 });
        result = `restarted ${unit}`;
      } else {
        throw new Error(`unknown type ${cmd.type}`);
      }
    } catch (error) {
      status = 'failed';
      result = shortError(error);
    }
    try {
      await ackCommand(token, cmd.id, status, result);
    } catch { /* 回执失败不影响下一轮 */ }
    log(`dev=${DEVICE_ID} command=${cmd.type} ${status} ${result}`);
  }
}

async function detectModel() {
  try {
    const model = (await readFile('/proc/device-tree/model', 'utf8')).replace(/\0/g, '').trim();
    if (model) return model;
  } catch {
    // 非 RDK 环境（如本机调试）读不到就不管
  }
  return '';
}

async function main() {
  const once = process.argv.includes('--once');
  const burstIndex = process.argv.indexOf('--burst');
  const burstMode = burstIndex >= 0;
  const burstArg = burstMode ? Number(process.argv[burstIndex + 1]) : 0;
  if (process.argv.includes('--dry-run')) {
    const seconds = Number.isFinite(burstArg) && burstArg > 0 ? Math.min(BURST_MAX_SAMPLES, Math.round(burstArg)) : 30;
    const samples = burstMode ? await collectBurst(seconds) : [await collectSample(Date.now())];
    console.log(JSON.stringify(samples, null, 2));
    return;
  }

  const missing = [];
  if (!REPORT_URL) missing.push('RDK_OBS_REPORT_URL');
  if (!TOKEN_FILE) missing.push('RDK_DEVICE_TOKEN_FILE');
  if (missing.length) {
    console.error(
      `[edge-agent] 缺少必配环境变量: ${missing.join(', ')}\n` +
        '[edge-agent] 配置方法见 ops/edge-agent/rdk-edge-agent.service 头部部署说明（通常写入 /etc/default/rdk-edge-agent）',
    );
    process.exitCode = 2;
    return;
  }
  if (REQUIRE_TLS && !/^https:\/\//i.test(REPORT_URL)) {
    console.error('[edge-agent] RDK_EDGE_REQUIRE_TLS=1 时 RDK_OBS_REPORT_URL 必须使用 https://');
    process.exitCode = 2;
    return;
  }

  let token = '';
  try {
    token = (await readFile(TOKEN_FILE, 'utf8')).trim();
  } catch (error) {
    console.error(`[edge-agent] 无法读取 token 文件 ${TOKEN_FILE}: ${shortError(error)}`);
    process.exitCode = 2;
    return;
  }
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    console.error(`[edge-agent] token 文件 ${TOKEN_FILE} 内容不是 64 位 hex`);
    process.exitCode = 2;
    return;
  }

  try {
    const override = Number((await readFile(INTERVAL_OVERRIDE_PATH, 'utf8')).trim());
    if (Number.isFinite(override) && override >= 5 && override <= 3600) intervalSeconds = override;
  } catch {
    // 无覆盖文件时用 env/默认值
  }

  const model = String(process.env.RDK_EDGE_MODEL || '').trim() || (await detectModel()) || 'unknown';
  const firmware = String(process.env.RDK_EDGE_FIRMWARE || '').trim() || 'unknown';

  if (burstMode) {
    const seconds = Number.isFinite(burstArg) && burstArg > 0 ? Math.min(BURST_MAX_SAMPLES, Math.round(burstArg)) : 30;
    const samples = await collectBurst(seconds);
    await runRound(token, model, firmware, samples);
    log(`dev=${DEVICE_ID} burst samples=${samples.length} seconds=${seconds}`);
    return;
  }
  if (once) {
    await runRound(token, model, firmware);
    return;
  }

  log(
    `dev=${DEVICE_ID} model="${model}" firmware="${firmware}" interval=${intervalSeconds}s ` +
      `ring=${RING_SECONDS}s ringDisk=${RING_DISK_HOURS}h/${RING_DISK_MAX_MB}MB@${RING_DISK_PATH} ` +
      `report=${REPORT_URL} outbox=${OUTBOX_PATH} robot=${ROBOT_METRICS_PATH} app=${APP_METRICS_PATH} started`,
  );

  let stopping = false;
  let running = false;
  let consecutiveFailures = 0;
  const wakeups = new Set();
  const sleep = (ms) =>
    new Promise((resolve) => {
      wakeups.add(resolve);
      setTimeout(() => {
        wakeups.delete(resolve);
        resolve();
      }, ms);
    });
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    log(`received ${signal}, shutting down`);
    for (const wake of wakeups) wake();
    if (!running) process.exit(0); // 空闲时立即退；采集/上报中则等本轮结束后退
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  const cores = cpus().length;
  if (RING_DISK_HOURS > 0) {
    lastRingTrimAt = Date.now();
    trimRingDisk().catch(() => {});
  }
  let lastOom = null;
  let lastAlertBurstAt = 0;
  let lastLocalAlertSignature = '';
  let lastLocalAlertLoggedAt = 0;
  const ring = []; // pre-trigger 环形缓冲：最近 RING_SECONDS 个 1Hz 轻量样本
  const pushRing = (sample) => {
    if (RING_SECONDS <= 0) return;
    ring.push(sample);
    if (ring.length > RING_SECONDS) ring.splice(0, ring.length - RING_SECONDS);
  };
  // 独立 1Hz 轻量采集循环：和上报循环解耦，上报 15s 超时 / 断网重试 / 告警 burst 都不再阻塞采样
  const fastLoop = (async () => {
    let nextFastAt = Date.now();
    while (!stopping) {
      const now = Date.now();
      if (now < nextFastAt) {
        await sleep(Math.min(FAST_TICK_MS, nextFastAt - now));
        continue;
      }
      nextFastAt = now + FAST_TICK_MS;
      if (Date.now() < burstActiveUntil) continue; // 告警 burst 自己按 1Hz 采全量样本，避免同秒重复
      if (RING_SECONDS > 0 || RING_DISK_HOURS > 0) {
        try {
          const fast = await collectFastSample(now);
          pushRing(fast);
          try { await appendRingDisk(fast); } catch { /* 落盘失败不影响主循环 */ }
        } catch { /* 轻量采集失败不影响主循环 */ }
      }
    }
  })();

  let nextRoundAt = Date.now();
  while (!stopping) {
    if (Date.now() < nextRoundAt) {
      await sleep(Math.max(200, Math.min(1000, nextRoundAt - Date.now())));
      continue;
    }
    if (!stopping) {
      running = true;
      try {
        const { sample } = await runRound(token, model, firmware);
        consecutiveFailures = 0;
        const metrics = sample && sample.metrics ? sample.metrics : {};
        const localHits = evaluateLocalRules(metrics, cores);
        if (localHits.length) {
          const signature = localHits.map((hit) => hit.rule).sort().join(',');
          const nowMs = Date.now();
          if (signature !== lastLocalAlertSignature || nowMs - lastLocalAlertLoggedAt >= LOCAL_ALERT_LOG_INTERVAL_MS) {
            lastLocalAlertSignature = signature;
            lastLocalAlertLoggedAt = nowMs;
            try { await appendAlertLog(localHits, nowMs); } catch { /* 本地日志写失败不阻断 */ }
            log(`dev=${DEVICE_ID} local_alerts=${signature}`);
          }
        } else if (lastLocalAlertSignature) {
          lastLocalAlertSignature = '';
        }
        const reasons = detectAlert(sample, cores);
        if (typeof metrics.oom_kill === 'number') {
          if (lastOom !== null && metrics.oom_kill > lastOom) reasons.push(`oom=${metrics.oom_kill}`);
          lastOom = metrics.oom_kill;
        }
        if (reasons.length) {
          if (ALERT_BURST_SECONDS > 0 && Date.now() - lastAlertBurstAt >= ALERT_BURST_COOLDOWN_MS && !stopping) {
            lastAlertBurstAt = Date.now();
            const memPre = ring.splice(0, ring.length); // 内存里的最近几十秒（1Hz）
            const maxPre = Math.max(0, MAX_SAMPLES_PER_HEARTBEAT - ALERT_BURST_SECONDS - 1); // 留 1 个位置给快照
            let diskPre = [];
            try {
              diskPre = await loadRingDisk(Math.max(RING_SECONDS, 1) * 1000); // 磁盘环形日志里的秒级窗口（含重启前）
            } catch { /* 磁盘不可读时退回内存缓冲 */ }
            const preMap = new Map();
            for (const item of [...diskPre, ...memPre]) preMap.set(item.ts, item);
            const pre = [...preMap.values()].sort((a, b) => a.ts - b.ts).slice(-maxPre);
            let snapshotSample = null;
            try {
              snapshotSample = (await collectSnapshotSummary()).sample;
            } catch { /* 快照失败不阻断抓拍 */ }
            log(
              `dev=${DEVICE_ID} alert=${reasons.join(',')} burst=${ALERT_BURST_SECONDS}s ` +
                `pre=${pre.length}(disk=${diskPre.length}) snapshot=${snapshotSample ? 'yes' : 'no'} start`,
            );
            burstActiveUntil = Date.now() + ALERT_BURST_SECONDS * 1000 + 1500;
            const burst = await collectBurst(ALERT_BURST_SECONDS);
            const payload = [...pre, ...burst];
            if (snapshotSample) payload.push(snapshotSample);
            await runRound(token, model, firmware, payload);
          } else {
            log(`dev=${DEVICE_ID} alert=${reasons.join(',')} burst=skipped`);
          }
        }
      } catch (error) {
        consecutiveFailures += 1;
        console.error(`[edge-agent] round failed, continue: ${shortError(error)}`);
      }
      running = false;
      if (stopping) break;
      const exponential = Math.min(MAX_BACKOFF_SECONDS, intervalSeconds * (2 ** Math.min(consecutiveFailures, 6)));
      const jitter = JITTER_SECONDS ? Math.floor(Math.random() * (JITTER_SECONDS + 1)) : 0;
      nextRoundAt = Date.now() + (consecutiveFailures ? exponential : intervalSeconds + jitter) * 1000;
    }
  }
  await fastLoop;
  process.exit(0);
}

const isEntry = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isEntry) {
  main().catch((error) => {
    console.error(`[edge-agent] fatal: ${shortError(error)}`);
    process.exitCode = 1;
  });
}

export {
  detectAlert,
  enforceMetricBudget,
  collectSample,
  collectFastSample,
  collectSnapshotSummary,
  collectRobot,
  coreDumpSearchSpec,
  evaluateLocalRules,
  normalizeLocalRuleThresholds,
  RESTART_UNIT_PATTERNS,
  MAX_METRICS_PER_SAMPLE,
  METRIC_PRIORITY,
};
