#!/usr/bin/env node
/**
 * 故障注入对照实验：插件路径（d-obs 只读数据面 + 远程快照）vs 强模型手工 SSH 排查。
 *
 * 每个案例：
 *   1) 基线采集（注入前 1 分钟样本）
 *   2) 安全可逆注入（全部自限时 + 清理步骤幂等）
 *   3) 插件路径：轮询 d-obs 设备样本 API（与 dobs-bridge 只读工具同源）判定检测延迟，
 *      再下发一次远程 snapshot 命令（0 次 SSH），记录快照返回延迟
 *   4) 手工路径：专家会依次敲的 SSH 只读探针，逐条计时（真实 SSH 往返）
 *   5) 清理并等待恢复，记录恢复耗时；对触发告警的案例检查是否有 1Hz burst 回填
 *   6) 自动评分：预期证据命中、一次远程解决（无 SSH）、恢复耗时
 *
 * 用法：
 *   node benchmarks/run-cases.mjs                 # 跑全部 10 个案例
 *   node benchmarks/run-cases.mjs --only cpu-overload,disk-full
 *   BENCH_BOARD=192.168.128.10 BENCH_DOBS_URL=http://127.0.0.1:47110 \
 *   BENCH_ADMIN_TOKEN=admin-token node benchmarks/run-cases.mjs
 *
 * 输出：benchmarks/results/cases-<date>.json
 */
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BOARD = process.env.BENCH_BOARD || '192.168.128.10';
const DOBS_URL = (process.env.BENCH_DOBS_URL || 'http://127.0.0.1:47110').replace(/\/$/, '');
const TOKEN = process.env.BENCH_ADMIN_TOKEN || 'admin-token';
const DEVICE = process.env.BENCH_DEVICE || 'rdk-x5-01';
const JSON_OUT = process.env.BENCH_OUT || resolve(HERE, `results/cases-${new Date().toISOString().slice(0, 10)}.json`);
const ONLY = process.argv.includes('--only')
  ? String(process.argv[process.argv.indexOf('--only') + 1] || '').split(',').map((item) => item.trim()).filter(Boolean)
  : null;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const round = (value, digits = 1) => (Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null);

// ---------- SSH（板端 root，BatchMode；计时含真实网络往返） ----------
function ssh(remote, timeoutMs = 20000) {
  return new Promise((done) => {
    const t0 = Date.now();
    execFile(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'LogLevel=ERROR', `root@${BOARD}`, remote],
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        done({
          ok: !error,
          code: typeof error?.code === 'number' ? error.code : error ? 1 : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          ms: Date.now() - t0,
        });
      },
    );
  });
}
const sshOut = async (remote, timeoutMs) => (await ssh(remote, timeoutMs)).stdout.trim();

// ---------- d-obs 只读数据面（与插件 dobs-bridge 同源） ----------
async function dobsGet(path) {
  const response = await fetch(`${DOBS_URL}${path}`, { headers: { 'x-admin-token': TOKEN } });
  if (!response.ok) throw new Error(`dobs_${response.status}`);
  return response.json();
}
async function dobsPost(path, body) {
  const response = await fetch(`${DOBS_URL}${path}`, {
    method: 'POST',
    headers: { 'x-admin-token': TOKEN, 'x-rdk-ops-action': 'observability', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`dobs_${response.status}${detail ? `:${detail.slice(0, 160)}` : ''}`);
  }
  return response.json();
}
async function fetchSamplesResponse() {
  const body = await dobsGet(`/api/ops/observability/devices/${encodeURIComponent(DEVICE)}/samples?minutes=5&points=500`);
  return {
    samples: Array.isArray(body.samples) ? body.samples : [],
    freshness: body.freshness || null,
  };
}
async function fetchSamples() {
  return (await fetchSamplesResponse()).samples;
}
/** 最近一个样本（API 1s 网格） */
function latest(samples) {
  return samples.length ? samples[samples.length - 1] : null;
}
/** 与注入前基线对比：在 [fromTs, now] 内找到第一条满足条件的样本 */
function findHit(samples, fromTs, rule) {
  for (const sample of samples) {
    if (sample.ts < fromTs) continue;
    if (rule(sample.metrics || {})) return sample;
  }
  return null;
}

/** 下发远程快照命令，等设备回执（命令状态 ok），等待样本在时序面可见后取回结果；0 次 SSH */
async function remoteSnapshot() {
  const issuedAt = Date.now();
  const created = await dobsPost(
    `/api/ops/observability/collection-workspace/receivers/device-heartbeat/${encodeURIComponent(DEVICE)}/commands`,
    { type: 'snapshot' },
  );
  const commandId = created?.command?.id;
  let command = null;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    try {
      const list = await dobsGet(`/api/ops/observability/collection-workspace/receivers/device-heartbeat/${encodeURIComponent(DEVICE)}/commands`);
      const mine = (list.commands || []).find((item) => item.id === commandId);
      if (mine) command = mine;
      if (command && (command.status === 'ok' || command.status === 'failed')) break;
    } catch { /* 命令状态轮询失败时继续等 */ }
  }
  const done = command && (command.status === 'ok' || command.status === 'failed');
  const doneAt = command?.doneAt ? Date.parse(command.doneAt) : null;
  // 快照样本随回执前的同一次心跳写入；等时序面可见（VM -search.latencyOffset 2s + 余量）
  if (done) {
    const wait = Math.max(0, (doneAt ?? Date.now()) + 4200 - Date.now());
    if (wait > 0) await sleep(wait);
    await sleep(200);
  }
  const samples = done ? await fetchSamples() : [];
  const fresh = done ? samples[samples.length - 1] : null;
  return {
    issuedAt,
    commandId,
    commandStatus: command?.status ?? 'timeout',
    commandResult: command?.result ? String(command.result).slice(0, 300) : null,
    doneAt,
    latencyMs: done && doneAt ? doneAt - issuedAt : null,
    sampleTs: fresh?.ts ?? null,
    sample: fresh?.metrics ?? null,
  };
}

/** 直接从 PG 读原始行（仅用于验证 burst 回填 / outbox 补传是否真的落到库里，不属于插件路径） */
async function rawTimeline(fromMs, toMs) {
  const db = process.env.BENCH_PG_DB || 'dobs_plugin_test';
  const sql = `select ts_ms from studio_device_samples where device_id='${DEVICE}' and ts_ms between ${Number(fromMs)} and ${Number(toMs)} order by ts_ms`;
  try {
    const { stdout } = await execP('psql', ['-h', '127.0.0.1', '-d', db, '-t', '-A', '-c', sql], 15000);
    return String(stdout).split('\n').map((line) => Number(line.trim())).filter((value) => Number.isFinite(value) && value > 0);
  } catch {
    return [];
  }
}
function execP(cmd, args, timeoutMs = 15000) {
  return new Promise((done, fail) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) fail(Object.assign(error, { stdout, stderr }));
      else done({ stdout, stderr });
    });
  });
}
function rawStats(timestamps) {
  let maxGap = 0;
  let minGap = null;
  for (let i = 1; i < timestamps.length; i++) {
    const gap = timestamps[i] - timestamps[i - 1];
    if (gap > maxGap) maxGap = gap;
    if (minGap === null || gap < minGap) minGap = gap;
  }
  return { rows: timestamps.length, maxGapMs: maxGap, minGapMs: minGap };
}

/** 检查样本密度：告警案例应回填 1Hz pre-trigger + burst */
function burstInfo(samples, t0) {
  const window = samples.filter((sample) => sample.ts >= t0 - 75_000 && sample.ts <= t0 + 45_000);
  let minGap = null;
  let preTrigger = 0;
  for (let i = 1; i < window.length; i++) {
    const gap = window[i].ts - window[i - 1].ts;
    if (minGap === null || gap < minGap) minGap = gap;
  }
  for (const sample of window) if (sample.ts < t0 && sample.ts >= t0 - 65_000) preTrigger += 1;
  return { samplesInWindow: window.length, minGapMs: minGap, preTriggerSamples: preTrigger };
}

// ---------- 案例定义 ----------
/**
 * 字段：
 *   id / title / summary / expect（给人看的预期证据）
 *   rule(m)            插件路径判定条件（基于样本指标；delta 用 baseline 闭包）
 *   inject / cleanup   板端命令（字符串）
 *   cleanupRule(m)     恢复判定（默认 = !rule(m)）
 *   manual[]           手工 SSH 探针：[命令, 命中正则]（逐条独立 SSH 往返）
 *   burst              是否预期触发告警 burst
 */
const CASES = [
  {
    id: 'cpu-overload',
    title: 'CPU 过载（4 核忙循环）',
    summary: '4 个 Python 忙循环压满 4 个核，模拟感知/控制线程死循环把 CPU 吃满。',
    expect: ['cpu_percent ≥ 40%（4 核忙循环；load1 同步上升）'],
    rule: (m) => Number(m.cpu_percent) >= 40,
    inject: async () => {
      const code = 'import sys,time\nend=time.time()+float(sys.argv[1])\nwhile time.time()<end:\n    pass\n';
      await sshOut(`echo '${b64(code)}' | base64 -d > /tmp/bench-cpu.py`);
      await sshOut('for i in 1 2 3 4; do setsid python3 /tmp/bench-cpu.py 90 >/dev/null 2>&1 & done; sleep 0.5; pgrep -fc /tmp/bench-cpu.py');
    },
    cleanup: async () => {
      await sshOut('pkill -f "bench-cpu[.]py" >/dev/null 2>&1; rm -f /tmp/bench-cpu.py; true');
    },
    manual: [
      ['top -bn1 | head -12', /python3|cpu/i],
      ['cat /proc/loadavg', /^\d/],
    ],
  },
  {
    id: 'mem-pressure',
    title: '内存压力（占用 1.8GB）',
    summary: '进程持续触碰 1.8GB 匿名页，模拟感知缓存/推理张量泄漏导致可用内存告急。',
    expect: ['mem_percent ≥ 70%'],
    rule: (m) => Number(m.mem_percent) >= 70,
    inject: async () => {
      const code = 'import sys,time\nmb=int(sys.argv[1]); hold=float(sys.argv[2])\nbuf=bytearray(mb*1024*1024)\nfor i in range(0,len(buf),4096):\n    buf[i]=1\ntime.sleep(hold)\n';
      await sshOut(`echo '${b64(code)}' | base64 -d > /tmp/bench-mem.py`);
      await sshOut('setsid python3 /tmp/bench-mem.py 1800 90 >/dev/null 2>&1 & sleep 1; pgrep -fc /tmp/bench-mem.py');
    },
    cleanup: async () => {
      await sshOut('pkill -f "bench-mem[.]py" >/dev/null 2>&1; rm -f /tmp/bench-mem.py; true');
    },
    manual: [
      ['free -m', /Mem|Swap/],
      ['ps -eo pid,rss,comm --sort=-rss | head -5', /python|RSS/],
    ],
  },
  {
    id: 'oom-kill',
    title: '内核 OOM 杀进程',
    summary: 'oom_score_adj=1000 的进程持续申请内存直至被内核 OOM killer 杀掉，模拟业务进程被 OOM。',
    expect: ['oom_kill 计数 +1（Δ>0）'],
    rule: (m, base) => Number(m.oom_kill) > Number(base.oom_kill ?? 0),
    // oom_kill 是累计计数不会回落：恢复判据改为内存回到基线附近
    recoverRule: (m, base) => Number(m.mem_percent) < 60 && Number(m.mem_used_mb) < Number(base.mem_used_mb ?? 0) + 500,
    inject: async () => {
      const code = "open('/proc/self/oom_score_adj','w').write('1000')\nchunks=[]\nwhile True:\n    b=bytearray(64*1024*1024)\n    for j in range(0,len(b),4096): b[j]=1\n    chunks.append(b)\n";
      await sshOut(`echo '${b64(code)}' | base64 -d > /tmp/bench-oom.py`);
      await sshOut('setsid python3 /tmp/bench-oom.py >/dev/null 2>&1 & sleep 1; pgrep -fc /tmp/bench-oom.py || true');
    },
    cleanup: async () => {
      await sshOut('pkill -f "bench-oom[.]py" >/dev/null 2>&1; rm -f /tmp/bench-oom.py; true');
    },
    manual: [
      ['dmesg | grep -i -E "out of memory|oom-kill|killed process" | tail -4', /oom|killed/i],
      ['grep oom_kill /proc/vmstat', /oom_kill/],
    ],
  },
  {
    id: 'disk-full',
    title: '根分区写满到 >90%',
    summary: 'fallocate 占位 3.4GB，把根分区推到 92%+（触发告警 + 1Hz 取证回填）。',
    expect: ['disk_percent ≥ 90%（触发告警 → pre-trigger+burst 回填）'],
    rule: (m) => Number(m.disk_percent) >= 90,
    inject: async () => {
      await sshOut('fallocate -l 3400M /tmp/bench-fill.bin; sync; df -Pk / | tail -1');
    },
    cleanup: async () => {
      await sshOut('rm -f /tmp/bench-fill.bin; sync; true');
    },
    manual: [
      ['df -h /', /\/dev\/root|% \//],
      ['du -xh --max-depth=1 /tmp 2>/dev/null | sort -h | tail -4', /bench-fill|tmp/],
    ],
    burst: true,
  },
  {
    id: 'io-pressure',
    title: '存储 I/O 压力（fsync 写循环）',
    summary: '循环写 128MB 并 fsync，模拟录像/日志刷盘风暴造成 eMMC 写带宽打满、iowait 上升。',
    expect: ['disk_write_kbps ≥ 5000 或 cpu_iowait ≥ 10'],
    rule: (m) => Number(m.disk_write_kbps) >= 5000 || Number(m.cpu_iowait) >= 10,
    inject: async () => {
      await sshOut("setsid sh -c 'i=0; while [ $i -lt 30 ]; do dd if=/dev/zero of=/tmp/bench-io.bin bs=1M count=128 conv=fsync 2>/dev/null; i=$((i+1)); done' >/dev/null 2>&1 & sleep 0.5; pgrep -fa 'bench-io[.]bin' | head -2");
    },
    cleanup: async () => {
      await sshOut('pkill -f "bench-io[.]bin" >/dev/null 2>&1; rm -f /tmp/bench-io.bin; true');
    },
    manual: [
      ['cat /proc/loadavg; vmstat 1 3', /r  b|wa|io/],
      ['iostat -x 1 2 2>/dev/null | tail -8', /mmc|Device|w_/],
    ],
  },
  {
    id: 'failed-unit',
    title: '服务启动失败（failed unit +1）',
    summary: '新建一个启动即退出的 systemd 服务，模拟机器人业务服务崩溃进入 failed 状态。',
    expect: ['failed_units 比基线 +1'],
    rule: (m, base) => Number(m.failed_units) > Number(base.failed_units ?? 0),
    inject: async () => {
      const unit = '[Unit]\nDescription=Bench crash unit\n[Service]\nType=oneshot\nExecStart=/bin/sh -c "exit 1"\n';
      await sshOut(`printf '${unit}' > /etc/systemd/system/bench-crash.service && systemctl daemon-reload && systemctl start bench-crash.service >/dev/null 2>&1; systemctl is-system-running 2>/dev/null; true`);
    },
    cleanup: async () => {
      await sshOut('systemctl reset-failed bench-crash.service >/dev/null 2>&1; rm -f /etc/systemd/system/bench-crash.service; systemctl daemon-reload; true');
    },
    manual: [
      ['systemctl --failed --no-pager --no-legend', /bench-crash|failed/],
      ['systemctl status bench-crash.service --no-pager | head -8', /failed|bench-crash/i],
    ],
  },
  {
    id: 'proc-storm',
    title: '进程风暴（600 个子进程 → 句柄告急）',
    summary: 'fork 600 个短命 sleep 进程，模拟监控/脚本泄漏导致的进程与文件句柄飙升。',
    expect: ['open_fds 比基线 +800 以上'],
    rule: (m, base) => Number(m.open_fds) >= Number(base.open_fds ?? 0) + 800,
    inject: async () => {
      await sshOut("cp /bin/sleep /tmp/bench-sleep; setsid sh -c 'for i in $(seq 1 600); do /tmp/bench-sleep 90 >/dev/null 2>&1 & done' >/dev/null 2>&1 & sleep 2; ps -e --no-headers | wc -l; cat /proc/sys/fs/file-nr");
    },
    cleanup: async () => {
      await sshOut('pkill -f "bench-slee[p]" >/dev/null 2>&1; rm -f /tmp/bench-sleep; true');
    },
    manual: [
      ['ps -e --no-headers | wc -l', /^\d+/],
      ['cat /proc/sys/fs/file-nr', /^\d+/],
    ],
  },
  {
    id: 'robot-battery-low',
    title: '机器人本体指标：电池电量 4%',
    summary: '业务侧把 BMS 低电量写入 robot-metrics.json，验证机器人语义层（robot_*）能否被采集与定位。',
    expect: ['样本出现 robot_battery_percent ≤ 5'],
    rule: (m) => Number(m.robot_battery_percent) <= 5,
    inject: async () => {
      const payload = JSON.stringify({ ts: Date.now(), metrics: { battery_percent: 4, battery_voltage: 10.4, error_code: 7 } });
      await sshOut(`printf '${payload}' > /run/rdk-edge-agent/robot-metrics.json && cat /run/rdk-edge-agent/robot-metrics.json`);
    },
    cleanup: async () => {
      await sshOut('node /opt/d-obs/tools/edge-robot-metrics.mjs --reset >/dev/null 2>&1; node /opt/d-obs/tools/edge-robot-metrics.mjs --auto >/dev/null 2>&1; cat /run/rdk-edge-agent/robot-metrics.json');
    },
    manual: [
      ['cat /run/rdk-edge-agent/robot-metrics.json', /battery_percent/],
      ['ls /sys/class/power_supply/ 2>/dev/null || echo none', /BAT|battery|none/],
    ],
  },
  {
    id: 'net-isolation',
    title: '网络隔离（上报通道被丢包）',
    summary: 'iptables 丢弃到 d-obs:47110 的出站包 40 秒，验证心跳缺口可见性与 outbox 补传。',
    expect: ['在线期：samples API freshness.stale=true 且 ageMs ≥ 12s（心跳缺口可见）', '恢复后：ring/outbox 回填，窗口内 1Hz 不断档'],
    rule: () => false, // 隔离期没有新样本进来，靠 freshness 元数据判定
    detectFreshness: (freshness) => Boolean(freshness.stale) && Number(freshness.ageMs ?? 0) >= 12_000,
    detectAfterRecovery: true,
    inject: async () => {
      const script = '#!/bin/sh\nsleep 55\niptables -D OUTPUT -d 192.168.128.100 -p tcp --dport 47110 -j DROP 2>/dev/null\nexit 0\n';
      await sshOut(`echo '${b64(script)}' | base64 -d > /tmp/bench-net-clean.sh && chmod +x /tmp/bench-net-clean.sh`);
      await sshOut('iptables -I OUTPUT -d 192.168.128.100 -p tcp --dport 47110 -j DROP; setsid /tmp/bench-net-clean.sh >/dev/null 2>&1 & sleep 1; iptables -C OUTPUT -d 192.168.128.100 -p tcp --dport 47110 -j DROP && echo rule-on');
    },
    cleanup: async () => {
      await sshOut('iptables -D OUTPUT -d 192.168.128.100 -p tcp --dport 47110 -j DROP 2>/dev/null; pkill -f "bench-net-clean[.]sh" >/dev/null 2>&1; rm -f /tmp/bench-net-clean.sh; true');
    },
    manual: [
      ['ping -c 2 -W 2 192.168.128.100 | tail -3', /packet loss/],
      ['wc -l < /var/lib/rdk-edge-agent/outbox.jsonl', /^\d+/],
      ['journalctl -u rdk-edge-agent@rdk-x5-01 -n 6 --no-pager -q 2>/dev/null | tail -4 || true', /report|fail|outbox/i],
    ],
  },
  {
    id: 'camera-offline',
    title: '摄像头掉线（USB 解绑 UVC）',
    summary: '解绑 USB 摄像头 40 秒并在板端运行 robot-metrics 采集器，验证视频设备数归零与 USB 日志证据。',
    expect: ['robot_video_devices 2 → 0', 'dmesg_errors 升高（USB disconnect）'],
    rule: (m, base) => Number(m.robot_video_devices) === 0 || Number(m.robot_video_devices) < Number(base.robot_video_devices ?? 2),
    inject: async () => {
      await sshOut("setsid sh -c 'sleep 55; echo 1-1.2 > /sys/bus/usb/drivers/usb/bind 2>/dev/null || true' >/dev/null 2>&1 &");
      await sshOut('setsid node /opt/d-obs/tools/edge-robot-metrics.mjs --watch 5 --auto >/dev/null 2>&1 & echo $! > /tmp/bench-watch.pid; sleep 1; echo 1-1.2 > /sys/bus/usb/drivers/usb/unbind; sleep 1; ls /sys/class/video4linux/ 2>/dev/null | wc -l');
    },
    cleanup: async () => {
      await sshOut('kill $(cat /tmp/bench-watch.pid) 2>/dev/null; rm -f /tmp/bench-watch.pid; echo 1-1.2 > /sys/bus/usb/drivers/usb/bind 2>/dev/null; sleep 1; node /opt/d-obs/tools/edge-robot-metrics.mjs --reset >/dev/null 2>&1; node /opt/d-obs/tools/edge-robot-metrics.mjs --auto >/dev/null 2>&1; systemctl is-active rdk-uvc-camera.service; ls /sys/class/video4linux/ | tr "\\n" " "');
    },
    manual: [
      ['ls /sys/class/video4linux/ 2>/dev/null | tr "\\n" " "; echo', /video|^\s*$/],
      ['dmesg | tail -8 | grep -i usb', /usb|disconnect/i],
    ],
  },
];

// ---------- 单个案例执行 ----------
async function runCase(def, baseMetrics) {
  const record = { id: def.id, title: def.title, expect: def.expect };
  // 1) 基线：取注入前至少 3.5s 的最近一条样本（避开 API 栅格向前对齐与注入竞态）
  const preSamples = await fetchSamples();
  const before = [...preSamples].reverse().find((sample) => sample.ts <= Date.now() - 3500) || latest(preSamples);
  if (!before) throw new Error(`no baseline sample for ${def.id}`);
  const beforeMetrics = { ...before.metrics };
  for (const snapshotKey of ['failed_units', 'systemd_degraded', 'journal_errors', 'dmesg_errors', 'coredumps', 'oops_count', 'watchdog_present', 'edge_restarts']) delete beforeMetrics[snapshotKey];
  const base = { ...baseMetrics, ...beforeMetrics };
  record.baseline = {
    ts: before.ts,
    cpu_percent: base.cpu_percent, load1: base.load1, mem_percent: base.mem_percent,
    oom_kill: base.oom_kill, disk_percent: base.disk_percent, disk_write_kbps: base.disk_write_kbps,
    cpu_iowait: base.cpu_iowait, failed_units: base.failed_units, open_fds: base.open_fds,
    robot_battery_percent: base.robot_battery_percent, robot_video_devices: base.robot_video_devices,
    dmesg_errors: base.dmesg_errors,
  };
  const rule = (m) => def.rule(m, base);

  // 2) 注入
  const t0 = Date.now();
  try {
    await def.inject();
  } catch (error) {
    record.injectError = String(error?.message || error);
  }
  record.t0 = t0;

  // 3) 插件路径：注入后并发「样本轮询 + 一次远程快照（0 SSH）」，任一命中即算检测成功
  let snapshot = null;
  const snapshotPromise = remoteSnapshot().then((result) => { snapshot = result; return result; });
  let hitSample = null;
  let hitVia = null;
  let hitAt = null;
  const pollStarted = Date.now();
  let freshnessHit = null;
  for (let i = 0; i < 48; i++) {
    const polled = await fetchSamplesResponse();
    if (def.detectFreshness && polled.freshness && def.detectFreshness(polled.freshness, t0, base)) {
      freshnessHit = polled.freshness;
      hitVia = 'freshness';
      hitAt = Date.now();
      break;
    }
    const hit = findHit(polled.samples, t0 - 1500, rule);
    if (hit) {
      hitSample = hit;
      hitVia = 'heartbeat';
      hitAt = Date.now();
      break;
    }
    if (snapshot && snapshot.sample && rule(snapshot.sample)) {
      hitVia = 'snapshot';
      hitAt = snapshot.doneAt ?? Date.now();
      break;
    }
    await sleep(500);
  }
  await snapshotPromise;
  if (!hitVia && snapshot?.sample && rule(snapshot.sample)) {
    hitVia = 'snapshot';
    hitAt = snapshot.doneAt ?? Date.now();
  }
  record.detection = {
    liveHit: Boolean(hitSample || hitVia === 'snapshot' || hitVia === 'freshness'),
    via: hitVia,
    /** 板端样本时间 - 注入开始（不含 API 轮询与快照回执误差）；freshness 为判定时刻 - 注入开始 */
    sampleLatencyMs: hitSample ? hitSample.ts - t0 : hitVia ? hitAt - t0 : null,
    pollLatencyMs: hitVia ? hitAt - t0 : null,
    hitMetrics: hitSample ? pickKeys(hitSample.metrics, def.id, base) : hitVia === 'snapshot' ? pickKeys(snapshot.sample, def.id, base) : freshnessHit,
    freshness: freshnessHit,
    pollElapsedMs: Date.now() - pollStarted,
  };

  // 4) 远程快照结果（0 次 SSH）
  record.snapshot = snapshot;
  if (record.snapshot?.sample) {
    record.snapshot.metrics = pickKeys(record.snapshot.sample, def.id, base);
  }

  // 5) 手工 SSH 探针（逐条计时 + 是否含证据）
  const manual = [];
  for (const [cmd, pattern] of def.manual) {
    const started = Date.now();
    const result = await ssh(cmd);
    manual.push({
      cmd,
      ms: Date.now() - started,
      ok: result.ok,
      bytes: result.stdout.length,
      hit: pattern ? pattern.test(result.stdout) : Boolean(result.stdout),
      outputHead: result.stdout.trim().split('\n').slice(0, 3).join(' | ').slice(0, 240),
    });
  }
  record.manual = {
    commands: manual,
    count: manual.length,
    totalMs: manual.reduce((sum, item) => sum + item.ms, 0),
    hitCount: manual.filter((item) => item.hit).length,
  };

  // 6) burst / pre-trigger 回填检查：直接看库内原始行密度（API 只返回真实采样点）
  //    告警 burst 在检测到告警后按 1Hz 采 15s 再一次性上报，等它落库后再读，否则只看到旧数据
  if (def.burst || def.id === 'oom-kill') {
    await sleep(18_000);
    const raw = await rawTimeline(t0 - 70_000, Date.now());
    record.burst = {
      ...burstInfo(await fetchSamples(), t0),
      dbRaw: rawStats(raw),
      dbRawSamplesAfterInject: raw.filter((ts) => ts >= t0).length,
    };
  }

  // 7) 清理 + 恢复（清理后再取一次远程快照，用板端新鲜值判定是否回到基线）
  const tCleanup = Date.now();
  await def.cleanup();
  record.tCleanup = tCleanup;
  let recovered = false;
  let recoveryMs = null;
  let recoveryCheck = null;
  for (let attempt = 0; attempt < 5 && !recovered; attempt++) {
    await sleep(attempt === 0 ? 2500 : 3500);
    const snap = await remoteSnapshot();
    if (snap.sample) {
      recoveryCheck = pickKeys(snap.sample, def.id, base);
      const normal = def.recoverRule ? def.recoverRule(snap.sample, base) : !rule(snap.sample);
      if (normal) {
        recovered = true;
        recoveryMs = (snap.sampleTs ?? Date.now()) - tCleanup;
      }
    } else {
      const latestSample = latest(await fetchSamples());
      if (latestSample && latestSample.ts >= tCleanup && (def.recoverRule ? def.recoverRule(latestSample.metrics || {}, base) : !rule(latestSample.metrics || {}))) {
        recovered = true;
        recoveryMs = latestSample.ts - tCleanup;
        recoveryCheck = pickKeys(latestSample.metrics, def.id, base);
      }
    }
  }
  record.cleanupOk = recovered;
  record.recoveryMs = recoveryMs;
  record.recoveryMetrics = recoveryCheck;

  // 8) 恢复后取证：outbox 是否回填、窗口内数据是否完整（库内原始行）
  if (def.detectAfterRecovery) {
    await sleep(3000);
    const post = await fetchSamples();
    const window = post.filter((sample) => sample.ts >= t0 && sample.ts <= tCleanup + 15_000);
    const gaps = [];
    for (let i = 1; i < window.length; i++) {
      const gap = window[i].ts - window[i - 1].ts;
      if (gap > 4000) gaps.push(gap);
    }
    const raw = await rawTimeline(t0 - 10_000, tCleanup + 20_000);
    const outboxLines = Number((await sshOut('wc -l < /var/lib/rdk-edge-agent/outbox.jsonl')).trim() || 0);
    const rawInWindow = raw.filter((ts) => ts >= t0 && ts <= tCleanup + 10_000);
    record.postRecovery = {
      samplesInWindow: window.length,
      apiGapsOver4s: gaps,
      outboxLinesAfter: outboxLines,
      dbRawInWindow: rawStats(rawInWindow),
    };
  }

  // 9) 评分
  const liveHit = record.detection.liveHit;
  record.grade = {
    pluginLiveDetected: liveHit,
    snapshotIncluded: Boolean(record.snapshot.sample),
    /** 一次远程解决：不敲任何 SSH，仅凭 d-obs 数据面（样本轮询 + 远程快照）就命中预期证据 */
    remoteResolved: liveHit,
    manualCommands: record.manual.count,
    manualTotalMs: record.manual.totalMs,
    pluginEvidenceLatencyMs: record.detection.sampleLatencyMs,
    snapshotLatencyMs: record.snapshot.latencyMs,
  };
  return record;
}

function pickKeys(metrics, id, base) {
  const all = { ...(metrics || {}) };
  const wanted = {
    'cpu-overload': ['cpu_percent', 'load1', 'load5', 'cpu_cores', 'proc_running', 'ctxt_per_s'],
    'mem-pressure': ['mem_percent', 'mem_used_mb', 'mem_total_mb', 'swap_percent'],
    'oom-kill': ['oom_kill', 'mem_percent', 'mem_used_mb', 'dmesg_errors', 'coredumps'],
    'disk-full': ['disk_percent', 'disk_used_gb', 'disk_total_gb'],
    'io-pressure': ['disk_write_kbps', 'disk_read_kbps', 'cpu_iowait', 'load1', 'disk_percent'],
    'failed-unit': ['failed_units', 'systemd_degraded', 'journal_errors', 'dmesg_errors', 'oom_kill'],
    'proc-storm': ['open_fds', 'proc_running', 'proc_blocked', 'ctxt_per_s', 'mem_percent'],
    'robot-battery-low': ['robot_battery_percent', 'robot_battery_voltage', 'robot_error_code', 'robot_video_devices'],
    'net-isolation': ['net_rx_kbps', 'net_tx_kbps', 'cpu_percent', 'oom_kill'],
    'camera-offline': ['robot_video_devices', 'dmesg_errors', 'coredumps', 'failed_units'],
  }[id] || Object.keys(all).slice(0, 8);
  const out = {};
  for (const key of wanted) {
    if (key in all) out[key] = all[key];
    // 机器人类键名可能带后缀（如 robot_battery_voltage_v）
    if (!(key in all)) {
      const match = Object.keys(all).find((name) => name.startsWith(key));
      if (match) out[match] = all[match];
    }
  }
  return out;
}

// ---------- 主流程 ----------
async function main() {
  console.log(`[cases] board=${BOARD} dobs=${DOBS_URL} device=${DEVICE}`);
  const pre = await ssh('echo ok; systemctl is-active rdk-edge-agent@' + DEVICE + '; nproc; cat /proc/sys/fs/file-nr; ls /sys/class/video4linux/ | tr "\\n" " "', 15000);
  console.log('[cases] preflight:', pre.stdout.trim().replace(/\n/g, ' | '));
  if (!pre.ok) throw new Error(`board preflight failed: ${pre.stderr}`);

  const devices = await dobsGet('/api/ops/observability/devices');
  const device = (devices.devices || []).find((item) => item.deviceId === DEVICE);
  if (!device) throw new Error(`device ${DEVICE} not registered in d-obs`);
  if (!device.online) console.log('[cases] WARN: device is offline in d-obs');

  // 等两拍心跳确认数据面新鲜
  await sleep(6000);
  const seed = latest(await fetchSamples());
  if (!seed) throw new Error('no samples yet — is the agent reporting?');
  const seedSnapshot = await remoteSnapshot();
  const baseMetrics = { ...(seedSnapshot.sample || {}), ...seed.metrics };
  console.log(`[cases] seed sample ts=${seed.ts} keys=${Object.keys(baseMetrics).length} snapshot=${seedSnapshot.commandStatus} failed_units=${baseMetrics.failed_units}`);

  const selected = ONLY ? CASES.filter((item) => ONLY.includes(item.id)) : CASES;
  const results = [];
  for (const def of selected) {
    console.log(`\n[cases] ▶ ${def.id} — ${def.title}`);
    let record;
    try {
      record = await runCase(def, baseMetrics);
    } catch (error) {
      record = { id: def.id, title: def.title, error: String(error?.stack || error) };
      try { await def.cleanup(); } catch { /* best effort */ }
    }
    results.push(record);
    if (record.error) {
      console.log(`[cases] ✗ ${def.id} error: ${record.error}`);
    } else {
      console.log(
        `[cases] ${record.grade.pluginLiveDetected ? '✓' : '✗'} plugin live=${record.grade.pluginLiveDetected} ` +
        `sampleLatency=${record.detection.sampleLatencyMs}ms snapshot=${record.snapshot.latencyMs}ms ` +
        `manual=${record.manual.count} cmds/${record.manual.totalMs}ms recovered=${record.cleanupOk}(${record.recoveryMs}ms)`,
      );
    }
    await sleep(4000); // 案例之间留出干净间隔
  }

  const output = {
    meta: {
      generatedAt: new Date().toISOString(),
      board: BOARD,
      device: DEVICE,
      dobsUrl: DOBS_URL,
      baseline: baseMetrics,
    },
    summary: summarize(results),
    cases: results,
  };
  await mkdir(dirname(JSON_OUT), { recursive: true });
  await writeFile(JSON_OUT, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  console.log('\n[cases] summary:', JSON.stringify(output.summary, null, 2));
  console.log(`[cases] results → ${JSON_OUT}`);
}

function summarize(results) {
  const ok = results.filter((item) => !item.error);
  const resolved = ok.filter((item) => item.grade.remoteResolved).length;
  const live = ok.filter((item) => item.grade.pluginLiveDetected).length;
  const latencies = ok.map((item) => item.detection.sampleLatencyMs).filter((value) => typeof value === 'number');
  const snapshotLatencies = ok.map((item) => item.snapshot?.latencyMs).filter((value) => typeof value === 'number');
  const manualMs = ok.map((item) => item.manual.totalMs);
  const manualCmds = ok.map((item) => item.manual.count);
  return {
    total: results.length,
    completed: ok.length,
    pluginLiveDetected: live,
    remoteResolved: resolved,
    /** 一次远程解决率：不需要手工 SSH 就能定位的比例 */
    remoteResolveRate: ok.length ? round(resolved / ok.length, 2) : null,
    avgDetectLatencyMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
    maxDetectLatencyMs: latencies.length ? Math.max(...latencies) : null,
    avgSnapshotLatencyMs: snapshotLatencies.length ? Math.round(snapshotLatencies.reduce((a, b) => a + b, 0) / snapshotLatencies.length) : null,
    avgManualCommands: manualCmds.length ? round(manualCmds.reduce((a, b) => a + b, 0) / manualCmds.length, 1) : null,
    avgManualMs: manualMs.length ? Math.round(manualMs.reduce((a, b) => a + b, 0) / manualMs.length) : null,
    avgRecoveryMs: (() => {
      const values = ok.map((item) => item.recoveryMs).filter((value) => typeof value === 'number');
      return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
    })(),
  };
}

main().catch((error) => {
  console.error('[cases] fatal:', error);
  process.exitCode = 1;
});
