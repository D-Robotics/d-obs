#!/usr/bin/env node
/**
 * 板端采集开销对比：d-obs edge-agent vs Netdata（同一块 RDK X5、同一 60s 采样窗口）。
 *
 * 指标：
 *   - CPU%（进程树 utime+stime 增量 / 时钟滴答 / 窗口时长；1s 粒度采样后求均值/峰值）
 *   - 常驻内存 RSS（kB，均值/峰值；进程树求和）
 *   - 磁盘占用与增长（采样窗口内新增字节 → 折算 MB/天）
 *   - 查询延迟（板端本机 curl：d-obs 设备样本 API vs Netdata 本机 API，5 次中位数）
 *
 * 前置：Netdata 已解压到板端 /opt/netdata（脚本只负责启动/停止与采样，不改系统服务）；
 *      不加 --netdata 时只测 edge-agent。
 *
 * 用法：
 *   node benchmarks/run-agent-overhead.mjs [--seconds 60] [--netdata] [--out benchmarks/results/agent-overhead-<date>.json]
 */
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BOARD = process.env.BENCH_BOARD || '192.168.128.10';
const DOBS_URL = process.env.BENCH_DOBS_URL || 'http://192.168.128.100:47110';
const DOBS_LOCAL_URL = process.env.BENCH_DOBS_LOCAL_URL || 'http://127.0.0.1:47110';
const TOKEN = process.env.BENCH_ADMIN_TOKEN || 'admin-token';
const DEVICE = process.env.BENCH_DEVICE || 'rdk-x5-01';
const SECONDS = (() => {
  const index = process.argv.indexOf('--seconds');
  const value = index >= 0 ? Number(process.argv[index + 1]) : 60;
  return Number.isFinite(value) && value >= 10 ? Math.min(300, Math.round(value)) : 60;
})();
const WITH_NETDATA = process.argv.includes('--netdata');
const OUT = (() => {
  const index = process.argv.indexOf('--out');
  if (index >= 0 && process.argv[index + 1]) return resolve(process.argv[index + 1]);
  return resolve(HERE, `results/agent-overhead-${new Date().toISOString().slice(0, 10)}.json`);
})();

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

function ssh(remote, timeoutMs = 30000) {
  return new Promise((done) => {
    const t0 = Date.now();
    execFile(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'LogLevel=ERROR', `root@${BOARD}`, remote],
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => done({
        ok: !error,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        ms: Date.now() - t0,
      }),
    );
  });
}
const sshOut = async (remote, timeoutMs) => (await ssh(remote, timeoutMs)).stdout.trim();

// 板端采样器（python3 仅依赖标准库）：按 /proc 读进程树 CPU ticks / RSS，按秒采样
const SAMPLER = String.raw`import json, os, sys, time

seconds = int(sys.argv[1])
mode = sys.argv[2]
clock = os.sysconf(os.sysconf_names['SC_CLK_TCK'])

def read_stat(pid):
    try:
        raw = open('/proc/%d/stat' % pid).read()
    except Exception:
        return None
    rest = raw[raw.rfind(')') + 2:].split()
    # rest[0]=state ... utime=rest[11], stime=rest[12], ppid=rest[1]
    try:
        return {'ppid': int(rest[1]), 'ticks': int(rest[11]) + int(rest[12])}
    except Exception:
        return None

def scan():
    procs = {}
    for name in os.listdir('/proc'):
        if not name.isdigit():
            continue
        pid = int(name)
        st = read_stat(pid)
        if not st:
            continue
        try:
            cmd = open('/proc/%d/cmdline' % pid).read().replace('\x00', ' ').strip()
        except Exception:
            cmd = ''
        st['cmd'] = cmd
        procs[pid] = st
    return procs

def select(mode, procs):
    if mode == 'agent':
        roots = set()
        for pid, st in procs.items():
            if 'edge-agent.mjs' in st['cmd'] and 'edge-agent.mjs.bak' not in st['cmd']:
                roots.add(pid)
    else:
        roots = set()
        for pid, st in procs.items():
            cmd = st['cmd']
            if '/opt/netdata/' in cmd or 'netdata' in cmd.split(' ')[0]:
                roots.add(pid)
    # include descendants
    children = {}
    for pid, st in procs.items():
        children.setdefault(st['ppid'], []).append(pid)
    keep = set(roots)
    stack = list(roots)
    while stack:
        cur = stack.pop()
        for child in children.get(cur, []):
            if child not in keep:
                keep.add(child)
                stack.append(child)
    return keep

def rss_kb(pid):
    try:
        for line in open('/proc/%d/status' % pid):
            if line.startswith('VmRSS:'):
                return int(line.split()[1])
    except Exception:
        pass
    return 0

def dir_bytes(path):
    total = 0
    for root, _, files in os.walk(path):
        for name in files:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except Exception:
                pass
    return total

disk_path = '/var/lib/rdk-edge-agent' if mode == 'agent' else '/opt/netdata/var'
disk_start = dir_bytes(disk_path)
samples = []
prev_ticks = None
prev_t = time.time()
for _ in range(seconds):
    time.sleep(1)
    now = time.time()
    procs = scan()
    keep = select(mode, procs)
    ticks = sum(procs[p]['ticks'] for p in keep if p in procs)
    rss = sum(rss_kb(p) for p in keep)
    cpu = None
    if prev_ticks is not None and now > prev_t:
        cpu = (ticks - prev_ticks) / clock / (now - prev_t) * 100.0
    samples.append({'t': round(now, 2), 'cpu': None if cpu is None else round(cpu, 2), 'rssKb': rss, 'procs': len(keep), 'ticks': ticks})
    prev_ticks = ticks
    prev_t = now
disk_end = dir_bytes(disk_path)
cpus = [s['cpu'] for s in samples if s['cpu'] is not None]
rsss = [s['rssKb'] for s in samples]
first = next((i for i, s in enumerate(samples) if s['cpu'] is not None), 0)
last = samples[-1]
elapsed = (last['t'] - samples[first]['t']) if last['t'] > samples[first]['t'] else seconds
print(json.dumps({
    'mode': mode,
    'durationS': round(elapsed, 1),
    'cpuPercentAvg': round(sum(cpus) / len(cpus), 2) if cpus else None,
    'cpuPercentMax': round(max(cpus), 2) if cpus else None,
    'rssKbAvg': int(sum(rsss) / len(rsss)) if rsss else None,
    'rssKbMax': max(rsss) if rsss else None,
    'procCountMax': max((s['procs'] for s in samples), default=0),
    'diskStartBytes': disk_start,
    'diskEndBytes': disk_end,
    'diskBytesPerHour': int((disk_end - disk_start) / max(1.0, elapsed) * 3600),
    'samples': samples,
}))`;

async function uploadSampler() {
  await sshOut(`echo '${b64(SAMPLER)}' | base64 -d > /tmp/bench_sampler.py && python3 -m py_compile /tmp/bench_sampler.py && echo ok`);
}

async function sampleBoard(mode) {
  const result = await ssh(`python3 /tmp/bench_sampler.py ${SECONDS + 1} ${mode}`, (SECONDS + 60) * 1000);
  if (!result.ok) throw new Error(`sampler failed: ${result.stderr}`);
  return JSON.parse(result.stdout.trim().split('\n').pop());
}

async function localFetchTimings(url, count = 5) {
  const times = [];
  for (let i = 0; i < count; i++) {
    const started = Date.now();
    const response = await fetch(url, { headers: { 'x-admin-token': TOKEN } });
    await response.arrayBuffer();
    times.push({ code: response.status, seconds: (Date.now() - started) / 1000 });
  }
  const ok = times.filter((item) => item.code === 200).map((item) => item.seconds).sort((a, b) => a - b);
  return { runs: times, medianMs: ok.length ? Math.round(ok[Math.floor(ok.length / 2)] * 1000 * 10) / 10 : null, ok: ok.length };
}

async function curlTimings(url, count = 5) {
  const times = [];
  for (let i = 0; i < count; i++) {
    const out = await sshOut(`curl -s -o /dev/null -m 10 -w '%{http_code} %{time_total}' ${url}`);
    const [code, time] = out.trim().split(/\s+/);
    times.push({ code: Number(code), seconds: Number(time) });
  }
  const ok = times.filter((item) => item.code === 200).map((item) => item.seconds).sort((a, b) => a - b);
  return { runs: times, medianMs: ok.length ? Math.round(ok[Math.floor(ok.length / 2)] * 1000 * 10) / 10 : null, ok: ok.length };
}

async function main() {
  console.log(`[overhead] board=${BOARD} window=${SECONDS}s netdata=${WITH_NETDATA}`);
  const info = await sshOut('cat /proc/device-tree/model 2>/dev/null | tr -d "\\0"; echo; uname -r; nproc; node -v');
  console.log('[overhead] board info:', info.replace(/\n/g, ' | '));
  await uploadSampler();
  const output = {
    meta: {
      generatedAt: new Date().toISOString(),
      board: BOARD,
      windowSeconds: SECONDS,
      boardInfo: info.split('\n'),
      dobsSamplesUrl: `${DOBS_URL}/api/ops/observability/devices/${DEVICE}/samples?minutes=15&points=900`,
    },
  };

  // 1) edge-agent
  const agent = await sampleBoard('agent');
  // 板端到 d-obs 的 admin token 被服务端限制在回环（板端 curl 会 403），查询延迟改为同机量：
  // d-obs 侧在 Mac 本机测宽表样本接口；Netdata 侧在板端本机测单图表接口。两者都标注了 payload 差异。
  agent.queryLatency = await localFetchTimings(`${DOBS_LOCAL_URL}/api/ops/observability/devices/${DEVICE}/samples?minutes=15&points=500`);
  agent.queryLatency.scope = 'd-obs server local (wide-table 500 pts x ~32 metrics)';
  output.edgeAgent = agent;
  console.log(`[overhead] edge-agent cpu avg=${agent.cpuPercentAvg}% max=${agent.cpuPercentMax}% rss mean=${Math.round(agent.rssKbAvg / 1024)}MB max=${Math.round(agent.rssKbMax / 1024)}MB disk/h=${(agent.diskBytesPerHour / 1024 / 1024).toFixed(1)}MB queryMedian=${agent.queryLatency.medianMs}ms`);

  // 2) Netdata（可选）
  if (WITH_NETDATA) {
    const exists = await sshOut('test -x /opt/netdata/bin/netdata && echo yes || echo no; test -f /opt/netdata/bin/srv/netdata && echo binary-ok || true');
    if (!exists.includes('binary-ok')) {
      output.netdata = { error: 'netdata_binary_missing', detail: exists };
      console.log('[overhead] netdata binary missing on board, skipped');
    } else {
      const start = await sshOut([
        'mkdir -p /opt/netdata/var/lib/netdata /opt/netdata/var/cache/netdata /opt/netdata/var/log/netdata /opt/netdata/var/run/netdata',
        'touch /opt/netdata/etc/netdata/.opt-out-from-anonymous-statistics',
        'if [ -f /opt/netdata/var/run/netdata/netdata.pid ] && kill -0 $(cat /opt/netdata/var/run/netdata/netdata.pid) 2>/dev/null; then echo already; else',
        '  cd /opt/netdata && NETDATA_PREFIX=/opt/netdata setsid /opt/netdata/bin/srv/netdata -D -P /opt/netdata/var/run/netdata/netdata.pid >/opt/netdata/var/log/netdata/bench.log 2>&1 & echo started; fi',
        'for i in $(seq 1 90); do code=$(curl -s -o /dev/null -m 2 -w "%{http_code}" http://127.0.0.1:19999/api/v1/info || true); [ "$code" = "200" ] && echo api-ready-$i && break; sleep 1; done',
      ].join('\n'), 150000);
      console.log('[overhead] netdata start:', start.replace(/\n/g, ' | ').slice(0, 260));
      const ready = /api-ready/.test(start);
      if (!ready) {
        const logTail = await sshOut('tail -12 /opt/netdata/var/log/netdata/bench.log 2>/dev/null || true');
        output.netdata = { error: 'netdata_not_ready', logTail };
        console.log('[overhead] netdata not ready:', logTail.slice(0, 400));
      } else {
        await sleep(45_000); // 等初始化/首轮采集稳定
        const netdata = await sampleBoard('netdata');
        netdata.queryLatency = await curlTimings('http://127.0.0.1:19999/api/v1/data?chart=system.cpu&points=60&group=average&format=json&options=jsonwrap');
        netdata.queryLatency.scope = 'netdata local (single chart 60 pts)';
        netdata.apiSample = await sshOut("curl -s -m 5 http://127.0.0.1:19999/api/v1/info | python3 -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps({\"version\":d.get(\"version\"),\"charts\":d.get(\"charts_count\"),\"metrics\":d.get(\"metrics_count\"),\"alarms\":d.get(\"alarms_count\")}))' 2>/dev/null || true");
        const stop = await sshOut("if [ -f /opt/netdata/var/run/netdata/netdata.pid ]; then kill $(cat /opt/netdata/var/run/netdata/netdata.pid) 2>/dev/null; fi; sleep 3; for p in $(pgrep -f '/opt/netdata/bin' 2>/dev/null); do [ \"$p\" != \"$$\" ] && kill $p 2>/dev/null; done; sleep 1; pgrep -f '/opt/netdata/bin' | wc -l");
        netdata.stoppedRemaining = Number(stop.trim().split('\n').pop() || 0);
        output.netdata = netdata;
        console.log(`[overhead] netdata cpu avg=${netdata.cpuPercentAvg}% max=${netdata.cpuPercentMax}% rss mean=${Math.round(netdata.rssKbAvg / 1024)}MB max=${Math.round(netdata.rssKbMax / 1024)}MB disk/h=${(netdata.diskBytesPerHour / 1024 / 1024).toFixed(1)}MB queryMedian=${netdata.queryLatency.medianMs}ms info=${netdata.apiSample}`);
      }
    }
  }

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  console.log(`[overhead] results → ${OUT}`);
}

main().catch((error) => {
  console.error('[overhead] fatal:', error);
  process.exitCode = 1;
});
