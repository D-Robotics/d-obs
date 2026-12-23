#!/usr/bin/env node
/**
 * Edge onboarding helper for RDK boards (X5/S100).
 *
 *   node scripts/edge-setup.mjs discover [--json]
 *   node scripts/edge-setup.mjs inspect [--host 192.168.128.10] [--json]
 *   node scripts/edge-setup.mjs snapshot [--host 192.168.128.10] [--json] [--out <file>]
 *   node scripts/edge-setup.mjs plan [--json] [--dobs-url <url>] [--device-id <id>]
 *   node scripts/edge-setup.mjs check [--json] [--host <ip>]
 *   node scripts/edge-setup.mjs bootstrap [--host <ip>] [--device-id <id>] [--password <board-pw>]
 *                                        [--dobs-url <url>] [--report <out.html>] [--dry-run] [--json]
 *
 * discover  finds a board attached over USB-C (RDK USB gadget subnet 192.168.128.0/24)
 *           by probing port 22 on the usual board addresses.
 * inspect   SSHes into the board and reports model/OS/Node/clock/thermal/disk and
 *           board-agent / edge-agent service state. Never prints credentials.
 * snapshot  deep bug-hunting snapshot in a single SSH round trip: per-zone thermal,
 *           cpufreq, PSI, BPU, network counters, top processes, dmesg / journal error
 *           lines, services and kernel OOM, with derived findings + latencyMs.
 * plan      prints the deployment steps for edge-agent (d-obs) and board-agent
 *           (robot learning platform) without executing anything on the board.
 * check     probes the local learning platform, d-obs (read-only contract) and,
 *           when a board is reachable, its SSH-level prerequisites.
 * bootstrap zero-config onboarding: find the board, set up SSH key, sync the clock,
 *           register the device on d-obs, install Node + edge-agent, start the service,
 *           verify the first heartbeat and (optionally) render an onboarding report.
 */
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { connect } from 'node:net';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, networkInterfaces, tmpdir } from 'node:os';
import { promisify } from 'node:util';
import path from 'node:path';
import { platformBaseUrl, publicStatus, resolvePlatform } from '../mcp/learning-platform.mjs';
import { mergeSnapshot, renderDiagnosisReport } from './render-diagnosis.mjs';

const execFileP = promisify(execFile);
const AUTH_HEADERS = { admin: 'x-admin-token', sso: 'x-rdk-sso-session', tenant: 'x-tenant-token' };
const EDGE_OPERATION = 'GET /api/ops/observability/devices';
const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=5'];
const NODE_MIN_MAJOR = 22;
const CLOCK_SKEW_LIMIT_SECONDS = 300;
const DISK_WARN_PERCENT = 80;
const DISK_FAIL_PERCENT = 90;
const TEMP_WARN_C = 80;

export function buildPlan(options = {}) {
  const dobsRepo = options.dobsRepo || '<d-obs 仓库>';
  const platformRepo = options.platformRepo || '<学习平台仓库>';
  const dobsUrl = options.dobsUrl || 'https://<d-obs-host>';
  const deviceId = options.deviceId || '<device-id>';
  const boardIp = options.board || '192.168.128.10';
  return {
    ok: true,
    prerequisites: [
      '板卡：Linux arm64（RDK X5 / S100），systemd，板子与 d-obs / 学习平台网络可达',
      '板卡 Node.js >= 22：X5 默认镜像不带 node（实测 `node: command not found`）。离线安装：PC 下载 node-v22.12.0-linux-arm64.tar.xz → scp 到板卡 → tar 解压到 /opt/node → 软链 /usr/local/bin/node',
      '板卡时钟：无 RTC 电池且无外网 NTP 时，重启会回到 2000-01-01（实测）。先 `date -s` 校时或配置 NTP；否则 TLS 校验失败，且 d-obs 会丢弃超过 7 天的回填样本（心跳 202 但 accepted=0）',
      '服务端：d-obs 已启用中心库并签发设备 token（工作台「接入凭据」或管理员发放）；学习平台已启动',
      '令牌只放板端 0600 文件，不写进对话或仓库',
    ],
    discover: {
      steps: [
        'node scripts/edge-setup.mjs discover      # USB-C 直连时自动找板卡（192.168.128.10）',
        'node scripts/edge-setup.mjs inspect --host 192.168.128.10   # 检查 Node / 时钟 / 服务前置条件',
      ],
    },
    edgeAgent: {
      purpose: '采集 CPU（使用率/iowait/核数）、内存与 swap、负载 1/5/15、分区温度（CPU/DDR）、CPU 频率、磁盘、BPU、PSI、进程数/上下文切换、OOM、网络吞吐与错误、uptime（单样本 ≤64 项），周期上报 d-obs 设备心跳；支持 --burst 1Hz 突发抓拍与阈值自动抓拍；弱网本地 outbox 补传',
      files: [`${dobsRepo}/tools/edge-agent.mjs`, `${dobsRepo}/ops/edge-agent/rdk-edge-agent.service`, `${dobsRepo}/ops/edge-agent/bootstrap.sh`],
      zeroConfig: 'node scripts/edge-setup.mjs bootstrap [--report onboarding.html]',
      zeroConfigNote: '零参数一键接入：自动发现 USB-C 板卡、配置 SSH 免密（一次性密码）、校准时钟、离线安装 Node、在 d-obs 注册设备、部署并启动 edge-agent、验证首报；可用 --dry-run 先看计划。',
      quickstart: `cd ${dobsRepo} && RDK_CREDITS_ADMIN_TOKEN=<admin-token> ./ops/edge-agent/bootstrap.sh --board ${boardIp} --device-id ${deviceId} --model X5 --report-url ${dobsUrl}`,
      quickstartNote: 'bootstrap.sh 一次完成注册设备、拷贝 agent、写入 token 与 env、systemd 启动。实测旧版脚本注册请求缺少 `x-rdk-ops-action: observability` 请求头会 400 missing_ops_action_guard，当前仓库已修复；旧版本请先补该头。',
      steps: [
        `ssh root@${boardIp} 'mkdir -p /opt/d-obs/tools /var/lib/rdk-edge-agent'`,
        `scp ${dobsRepo}/tools/edge-agent.mjs root@${boardIp}:/opt/d-obs/tools/edge-agent.mjs`,
        `ssh root@${boardIp} 'umask 077; cat > /var/lib/rdk-edge-agent/device-token'  # 粘贴 64-hex 设备 token 后 Ctrl-D`,
        `ssh root@${boardIp} 'cat > /etc/default/rdk-edge-agent <<EOF\nRDK_OBS_REPORT_URL=${dobsUrl}\nRDK_DEVICE_TOKEN_FILE=/var/lib/rdk-edge-agent/device-token\nRDK_DEVICE_ID=${deviceId}\nRDK_EDGE_REQUIRE_TLS=1\nEOF'`,
        `scp ${dobsRepo}/ops/edge-agent/rdk-edge-agent.service root@${boardIp}:/etc/systemd/system/`,
        `ssh root@${boardIp} 'systemctl daemon-reload && systemctl enable --now rdk-edge-agent@${deviceId}'`,
      ],
      smoke: `ssh root@${boardIp} 'node /opt/d-obs/tools/edge-agent.mjs --once'`,
      verify: `ssh root@${boardIp} 'journalctl -u rdk-edge-agent@${deviceId} -n 20 --no-pager'`,
      outbox: '/var/lib/rdk-edge-agent/outbox.jsonl（上限 5000 条，7 天内样本，恢复后按 ts 去重补传）',
    },
    boardAgent: {
      purpose: '学习平台的板端代理：健康、遥测、策略会话、白名单只读命令与受控部署',
      files: [`${platformRepo}/scripts/install-x5-board-agent.sh`, `${platformRepo}/scripts/deploy-x5-board-agent.sh`, `${platformRepo}/services/sim2real-web/rdk-board-agent.service`],
      steps: [
        `cd ${platformRepo} && RDK_X5_SSH_TARGET=root@${boardIp} ./scripts/install-x5-board-agent.sh`,
        `cd ${platformRepo} && RDK_X5_SSH_TARGET=root@${boardIp} ./scripts/deploy-x5-board-agent.sh  # 部署代码包`,
        '在板端审阅 /etc/rdk-board-agent/agent.env 与 telemetry.env 后再显式启用服务（安装脚本默认不启动服务）',
        '回到 WorkBuddy 调用 rdk_device_discover / rdk_board_health 验证连接与健康',
      ],
    },
    rdkLogs: {
      purpose: 'd-obs 的 RDK 日志调查（服务端 SSH 只读采集 + 脱敏证据 + 问题包）',
      requirement: 'd-obs 服务端必须能 SSH 到板子；目标在 d-obs 侧配置后 GET /api/ops/observability/rdk-logs/capabilities 的 targetConfiguration 才不是 unconfigured',
    },
    verify: [
      '学习平台：rdk_platform_status → rdk_device_discover → rdk_board_health',
      'd-obs：dobs_query GET /api/ops/observability/devices 与 devices/:deviceId/samples',
      '命令行：node scripts/edge-setup.mjs inspect --host 192.168.128.10；node scripts/edge-setup.mjs check',
    ],
  };
}

// ---------------------------------------------------------------------------
// USB-C board discovery
// ---------------------------------------------------------------------------

/**
 * Return candidate board addresses for each local IPv4 interface that looks
 * like an RDK USB gadget link (192.168.128.0/24). Pure function for testing.
 */
export function usbBoardCandidates(interfaces = networkInterfaces()) {
  const candidates = new Map();
  for (const [name, addresses] of Object.entries(interfaces || {})) {
    for (const address of addresses || []) {
      if (address.family !== 'IPv4' || address.internal) continue;
      const [a, b, c] = String(address.address).split('.').map(Number);
      if (!(a === 192 && b === 168 && c === 128)) continue;
      for (const host of ['192.168.128.10', '192.168.128.2', '192.168.128.3']) {
        if (host === address.address || candidates.has(host)) continue;
        candidates.set(host, { ip: host, interface: name, localAddress: address.address, hint: 'RDK USB gadget 网段 192.168.128.0/24' });
      }
    }
  }
  return [...candidates.values()];
}

function probeTcp(host, port = 22, timeoutMs = 700) {
  return new Promise(resolve => {
    const socket = connect({ host, port });
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

export async function discoverBoards(interfaces = networkInterfaces(), probe = probeTcp) {
  const candidates = usbBoardCandidates(interfaces);
  const results = await Promise.all(candidates.map(async item => ({ ...item, sshOpen: await probe(item.ip, 22) })));
  const reachable = results.filter(item => item.sshOpen);
  return {
    ok: true,
    candidates: results,
    reachable,
    hint: reachable.length
      ? `发现 ${reachable.length} 块可 SSH 的板卡：node scripts/edge-setup.mjs inspect --host ${reachable[0].ip}`
      : '未发现 USB 直连板卡：确认 Type-C 线支持数据传输、板卡已开机，且本机出现 192.168.128.x 网卡（ifconfig 查看）',
  };
}

// ---------------------------------------------------------------------------
// SSH board inspection
// ---------------------------------------------------------------------------

const REMOTE_INSPECT_SCRIPT = `set +e
echo "model=$(tr -d '\\0' < /proc/device-tree/model 2>/dev/null)"
echo "hostname=$(hostname 2>/dev/null)"
echo "os=$(. /etc/os-release 2>/dev/null; printf '%s' "$PRETTY_NAME")"
echo "kernel=$(uname -r 2>/dev/null)"
echo "arch=$(uname -m 2>/dev/null)"
echo "clock=$(date +%s)"
if command -v node >/dev/null 2>&1; then echo "node=$(node --version 2>&1)"; else echo "node=missing"; fi
if command -v python3 >/dev/null 2>&1; then echo "python3=$(python3 --version 2>&1 | head -n1)"; else echo "python3=missing"; fi
echo "temp_mc=$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null)"
echo "disk_percent=$(df -P / 2>/dev/null | awk 'NR==2{gsub("%","",$5);print $5}')"
echo "disk_free_mb=$(df -Pm / 2>/dev/null | awk 'NR==2{print $4}')"
echo "mem_total_mb=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo 2>/dev/null)"
echo "board_agent=$(systemctl is-active rdk-board-agent 2>/dev/null)"
edge_unit=$(systemctl list-units --type=service --state=active 'rdk-edge-agent@*' --no-legend --plain 2>/dev/null | awk 'NR==1{print $1}')
echo "edge_agent_unit=$edge_unit"
if [ -n "$edge_unit" ]; then echo "edge_agent=active"; else echo "edge_agent=inactive"; fi
echo "edge_device_id=$(sed -n 's/^RDK_DEVICE_ID=//p' /etc/default/rdk-edge-agent 2>/dev/null | head -n1)"
echo "telemetry_uploader=$(systemctl is-active rdk-board-telemetry-uploader 2>/dev/null)"
echo "ntp_synced=$(timedatectl show -p NTPSynchronized --value 2>/dev/null)"
echo "ntp_service=$(systemctl is-active systemd-timesyncd 2>/dev/null)"
if [ -f /var/lib/rdk-edge-agent/device-token ]; then echo "token_mode=$(stat -c '%a' /var/lib/rdk-edge-agent/device-token 2>/dev/null)"; else echo "token_mode=missing"; fi
`;

async function sshRunner(host, command) {
  const { stdout } = await execFileP('ssh', [...SSH_OPTIONS, `root@${host}`, command], { timeout: 15_000, maxBuffer: 1024 * 1024 });
  return stdout;
}

/** Parse the KEY=VALUE output of the remote inspect script into structured checks. */
export function parseInspectOutput(text, nowMs = Date.now()) {
  const fields = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^([a-z0-9_]+)=(.*)$/.exec(line);
    if (match) fields[match[1]] = match[2];
  }
  const clock = Number(fields.clock);
  const clockSkewSeconds = Number.isFinite(clock) && clock > 0 ? Math.round(clock - nowMs / 1000) : null;
  const tempRaw = Number(fields.temp_mc);
  const tempC = Number.isFinite(tempRaw) && tempRaw > 0 ? Math.round(tempRaw / 100) / 10 : null;
  const diskPercent = Number.isFinite(Number(fields.disk_percent)) && fields.disk_percent !== '' ? Number(fields.disk_percent) : null;
  const node = fields.node || 'missing';
  const nodeMajor = /^v(\d+)/.exec(node) ? Number(/^v(\d+)/.exec(node)[1]) : null;

  const checks = [];
  const hints = [];

  const nodeOk = node !== 'missing' && nodeMajor !== null && nodeMajor >= NODE_MIN_MAJOR;
  checks.push({
    id: 'node',
    status: nodeOk ? 'ok' : (node === 'missing' || nodeMajor === null || nodeMajor < NODE_MIN_MAJOR ? 'warn' : 'ok'),
    label: 'Node.js >= 22',
    detail: node === 'missing' ? '未安装 node（X5 默认镜像不带 Node）' : `node ${node}`,
  });
  if (!nodeOk) {
    hints.push('板卡缺少 Node >= 22：PC 下载 node-v22.12.0-linux-arm64.tar.xz → scp 到板卡 → tar 解压到 /opt/node → 软链 /usr/local/bin/node（edge-agent 需要 Node 运行）');
  }

  const clockOk = clockSkewSeconds !== null && Math.abs(clockSkewSeconds) <= CLOCK_SKEW_LIMIT_SECONDS;
  checks.push({
    id: 'clock',
    status: clockOk ? 'ok' : 'warn',
    label: '板卡时钟偏差 <= 5 分钟',
    detail: clockSkewSeconds === null ? '无法读取板卡时间' : `偏差 ${formatSkew(clockSkewSeconds)}`,
  });
  if (!clockOk) {
    hints.push('板卡时钟偏差过大（无 RTC 电池/无 NTP 时重启会回到 2000-01-01）：先 `ssh root@<board> "date -s \'$(date \'+%Y-%m-%d %H:%M:%S\')\'"` 校时或配置 NTP；否则 TLS 校验失败且 d-obs 丢弃超过 7 天的回填样本（心跳 202 但 accepted=0）');
  }

  const ntpSynced = fields.ntp_synced || '';
  const ntpService = fields.ntp_service || 'unknown';
  if (ntpSynced !== '') {
    const ntpOk = ntpSynced === 'yes';
    checks.push({
      id: 'ntp',
      status: ntpOk ? 'ok' : 'warn',
      label: 'NTP 已同步',
      detail: ntpOk ? 'yes' : `no（systemd-timesyncd=${ntpService}）`,
    });
    if (!ntpOk) {
      hints.push('板卡未同步 NTP（无外网时 systemd-timesyncd 不工作，RTC 无电池则 hwclock 停在 2000-01-01）：联网配 NTP，或在启动脚本里用平台/PC 时间校时；否则重启后 TLS 失败且心跳样本被 7 天窗口丢弃');
    }
  }

  const boardAgent = fields.board_agent || 'unknown';
  checks.push({
    id: 'board-agent',
    status: boardAgent === 'active' ? 'ok' : 'warn',
    label: 'rdk-board-agent 运行中',
    detail: boardAgent === 'active' ? 'active（学习平台板端代理）' : boardAgent,
  });
  if (boardAgent !== 'active') hints.push('板卡未运行 rdk-board-agent：按 plan 的 boardAgent 步骤安装（学习平台板端代理）');

  const edgeAgent = fields.edge_agent || 'inactive';
  const edgeUnit = fields.edge_agent_unit || '';
  checks.push({
    id: 'edge-agent',
    status: edgeAgent === 'active' ? 'ok' : 'warn',
    label: 'rdk-edge-agent 运行中',
    detail: edgeAgent === 'active' ? `active（${edgeUnit || 'rdk-edge-agent@*'}）` : edgeAgent,
  });
  if (edgeAgent !== 'active') hints.push('板卡未运行 rdk-edge-agent：运行 `node scripts/edge-setup.mjs bootstrap` 一键接入（或按 plan 的 edgeAgent 步骤手动部署）');

  const diskOk = diskPercent === null || diskPercent < DISK_WARN_PERCENT;
  checks.push({
    id: 'disk',
    status: diskOk ? 'ok' : (diskPercent >= DISK_FAIL_PERCENT ? 'fail' : 'warn'),
    label: `根分区使用率 < ${DISK_WARN_PERCENT}%`,
    detail: diskPercent === null ? '未取得' : `${diskPercent}%（剩余 ${fields.disk_free_mb || '?'} MB）`,
  });
  if (!diskOk) hints.push(`板卡根分区已用 ${diskPercent}%（剩余 ${fields.disk_free_mb || '?'} MB）：清理旧日志/备份或扩容后再部署训练制品与日志包`);

  const tempOk = tempC === null || tempC < TEMP_WARN_C;
  checks.push({
    id: 'temp',
    status: tempOk ? 'ok' : 'warn',
    label: `SoC 温度 < ${TEMP_WARN_C}°C`,
    detail: tempC === null ? '未取得' : `${tempC}°C`,
  });
  if (!tempOk) hints.push(`板卡 SoC 温度 ${tempC}°C 偏高：检查散热与负载`);

  const tokenMode = fields.token_mode || 'missing';
  if (tokenMode !== 'missing' && tokenMode !== '600' && tokenMode !== '400') {
    hints.push(`设备 token 文件权限为 ${tokenMode}，应为 600：ssh root@<board> 'chmod 600 /var/lib/rdk-edge-agent/device-token'`);
  }

  const warnings = checks.filter(check => check.status !== 'ok').length;
  return {
    model: fields.model || '',
    hostname: fields.hostname || '',
    os: fields.os || '',
    kernel: fields.kernel || '',
    arch: fields.arch || '',
    node,
    python3: fields.python3 || 'missing',
    clockSkewSeconds,
    tempC,
    diskPercent,
    diskFreeMb: fields.disk_free_mb ? Number(fields.disk_free_mb) : null,
    memTotalMb: fields.mem_total_mb ? Number(fields.mem_total_mb) : null,
    services: {
      boardAgent,
      edgeAgent,
      edgeAgentUnit: edgeUnit,
      edgeDeviceId: String(fields.edge_device_id || '').trim().replace(/^['"]+|['"]+$/g, ''),
      telemetryUploader: fields.telemetry_uploader || 'unknown',
      ntpSynced: ntpSynced || 'unknown',
      ntpService,
    },
    checks,
    warnings,
    hints,
  };
}

function formatSkew(seconds) {
  const abs = Math.abs(seconds);
  const sign = seconds < 0 ? '慢' : '快';
  if (abs < 120) return `${sign} ${abs} 秒`;
  if (abs < 7200) return `${sign} ${Math.round(abs / 60)} 分钟`;
  if (abs < 172800) return `${sign} ${Math.round(abs / 3600)} 小时`;
  const years = abs / (365.25 * 86400);
  return `${sign} ${years.toFixed(1)} 年（约 ${Math.round(abs / 86400)} 天）`;
}

export async function inspectBoard(host, options = {}) {
  const runner = options.runner || sshRunner;
  try {
    const stdout = await runner(host, `echo ${Buffer.from(REMOTE_INSPECT_SCRIPT, 'utf8').toString('base64')} | base64 -d | sh`);
    return { ok: true, host, ...parseInspectOutput(stdout, options.nowMs ?? Date.now()) };
  } catch (error) {
    return {
      ok: false,
      host,
      error: 'ssh_failed',
      detail: error && error.code === 'ENOENT' ? '本机缺少 ssh 客户端' : (error && error.killed ? 'ssh 超时' : 'SSH 连接失败（确认板卡已开机、USB 网卡已出现、root 免密可登录）'),
    };
  }
}

// ---------------------------------------------------------------------------
// Deep snapshot: one SSH round trip, everything a bug hunt needs.
// 关键洞察：SSH 往返约 0.9s 是固定成本，多读几十项远端文件几乎不增加耗时，
// 因此把「深度」一次性带回来，而不是靠多次调用凑。
// ---------------------------------------------------------------------------

const REMOTE_SNAPSHOT_SCRIPT = `set +e
echo "model=$(tr -d '\\0' < /proc/device-tree/model 2>/dev/null)"
echo "hostname=$(hostname 2>/dev/null)"
echo "os=$(. /etc/os-release 2>/dev/null; printf '%s' "$PRETTY_NAME")"
echo "kernel=$(uname -r 2>/dev/null)"
echo "arch=$(uname -m 2>/dev/null)"
echo "clock=$(date +%s 2>/dev/null)"
echo "uptime_s=$(cut -d' ' -f1 /proc/uptime 2>/dev/null)"
if command -v node >/dev/null 2>&1; then echo "node=$(node --version 2>&1)"; else echo "node=missing"; fi
if command -v python3 >/dev/null 2>&1; then echo "python3=$(python3 --version 2>&1 | head -n1)"; else echo "python3=missing"; fi
echo "cores=$(nproc 2>/dev/null)"
echo "governor=$(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor 2>/dev/null)"
echo "freq_khz=$(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq 2>/dev/null)"
echo "freq_max_khz=$(cat /sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq 2>/dev/null)"
echo "load=$(cat /proc/loadavg 2>/dev/null)"
echo "mem_total_kb=$(awk '/MemTotal/{print $2}' /proc/meminfo 2>/dev/null)"
echo "mem_avail_kb=$(awk '/MemAvailable/{print $2}' /proc/meminfo 2>/dev/null)"
echo "mem_free_kb=$(awk '/MemFree/{print $2}' /proc/meminfo 2>/dev/null)"
echo "swap_total_kb=$(awk '/SwapTotal/{print $2}' /proc/meminfo 2>/dev/null)"
echo "swap_free_kb=$(awk '/SwapFree/{print $2}' /proc/meminfo 2>/dev/null)"
echo "disk=$(df -Pk / 2>/dev/null | awk 'NR==2{print $2" "$3" "$4" "$5}')"
echo "inode_percent=$(df -Pi / 2>/dev/null | awk 'NR==2{gsub("%","",$5);print $5}')"
echo "oom_kill=$(awk '/^oom_kill /{print $2}' /proc/vmstat 2>/dev/null)"
for z in /sys/class/thermal/thermal_zone*; do
  [ -e "$z" ] || continue
  echo "zone=$(cat $z/type 2>/dev/null) $(cat $z/temp 2>/dev/null)"
done
for f in /sys/devices/system/bpu/bpu*/ratio; do
  [ -e "$f" ] || continue
  echo "bpu=$(basename $(dirname $f) 2>/dev/null) $(cat $f 2>/dev/null)"
done
awk 'NR>2 {gsub(":", " "); print "iface=" $1 " " $2 " " $3 " " $4 " " $5 " " $12 " " $13 " " $14 " " $15}' /proc/net/dev 2>/dev/null
for d in /sys/class/net/*; do
  n=$(basename $d 2>/dev/null)
  echo "netstate=$n $(cat $d/operstate 2>/dev/null)"
done
for r in cpu io memory; do
  [ -r /proc/pressure/$r ] || continue
  awk -v r=$r '$1=="some"{print "psi=" r " " $2}' /proc/pressure/$r 2>/dev/null
done
ps -eo pid,pcpu,rss,args --sort=-pcpu --no-headers 2>/dev/null | head -n 6 | sed 's/^ *//' | awk '{print "proc=" $1 " " $2 " " $3 " " substr($0, index($0,$4), 200)}'
echo "dmesg_match_count=$(dmesg -T 2>/dev/null | grep -icE 'error|fail|oom|thermal|timeout|i2c|usb|reset|panic|watchdog|oops|call trace|soft lockup')"
dmesg -T 2>/dev/null | grep -iE 'error|fail|oom|thermal|timeout|i2c|usb|reset|panic|watchdog|oops|call trace|soft lockup' | tail -n 15 | while IFS= read -r l; do echo "dmesg=$l"; done
jout=$(journalctl -p err -n 300 --no-pager -o short-iso 2>/dev/null)
echo "journal_error_count=$(printf '%s\n' "$jout" | grep -cE '^[A-Z][a-z]{2} [0-9]|^[0-9]{4}-')"
printf '%s\n' "$jout" | tail -n 15 | while IFS= read -r l; do [ -n "$l" ] && echo "journal=$l"; done
systemctl list-units --type=service --all --no-legend --plain 2>/dev/null | grep -E 'rdk|d-obs|hobot' | awk '{print "unit=" $1 " " $3 " " $4}' | head -n 30
for svc in rdk-board-agent rdk-board-telemetry-uploader systemd-timesyncd; do echo "svc=$svc $(systemctl is-active $svc 2>/dev/null)"; done
u=$(systemctl list-units --type=service --state=active 'rdk-edge-agent@*' --no-legend --plain 2>/dev/null | awk 'NR==1{print $1}')
echo "edge_agent_unit=$u"
if [ -n "$u" ]; then echo "edge_agent=active"; else echo "edge_agent=inactive"; fi
if [ -n "$u" ]; then echo "edge_restarts=$(systemctl show "$u" -p NRestarts --value 2>/dev/null)"; fi
echo "boot_id=$(cut -c1-8 /proc/sys/kernel/random/boot_id 2>/dev/null)"
echo "systemd_state=$(systemctl is-system-running 2>/dev/null)"
wd=$(ls /dev/watchdog* 2>/dev/null | head -n1); echo "watchdog=\${wd:-none}"
if [ -d /var/lib/systemd/coredump ]; then echo "coredumps=$(ls -1 /var/lib/systemd/coredump 2>/dev/null | wc -l)"; else echo "coredumps=0"; fi
echo "oops_count=$(dmesg -T 2>/dev/null | grep -icE 'Oops|BUG:|kernel panic|soft lockup|hard lockup|Call Trace')"
echo "ntp_synced=$(timedatectl show -p NTPSynchronized --value 2>/dev/null)"
if [ -f /var/lib/rdk-edge-agent/device-token ]; then echo "token_mode=$(stat -c '%a' /var/lib/rdk-edge-agent/device-token 2>/dev/null)"; else echo "token_mode=missing"; fi
echo "end=1"
`;

function roundOne(value) {
  return Math.round(value * 10) / 10;
}

function ceilMbFromKb(kb) {
  const value = Number(kb);
  return Number.isFinite(value) ? Math.round(value / 1024) : null;
}

/** Parse the key=value snapshot script output into grouped sections + findings. */
export function parseSnapshotOutput(text, nowMs = Date.now()) {
  const fields = {};
  const zones = [];
  const bpu = [];
  const iface = new Map();
  const netStates = {};
  const psiRaw = {};
  const procs = [];
  const dmesg = [];
  const journal = [];
  const units = [];
  const svc = {};

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('zone=')) {
      const match = /^zone=(.+?)\s+(-?\d+(?:\.\d+)?)\s*$/.exec(line);
      if (match) {
        const milli = Number(match[2]);
        if (Number.isFinite(milli)) zones.push({ type: match[1], celsius: roundOne(milli / 1000) });
      }
      continue;
    }
    if (line.startsWith('bpu=')) {
      const match = /^bpu=(\S+)\s+(-?\d+(?:\.\d+)?)\s*$/.exec(line);
      if (match) bpu.push({ id: match[1], ratio: Number(match[2]) });
      continue;
    }
    if (line.startsWith('iface=')) {
      const parts = line.slice('iface='.length).trim().split(/\s+/);
      if (parts.length >= 9) {
        const name = parts[0];
        const num = (index) => { const value = Number(parts[index]); return Number.isFinite(value) ? value : 0; };
        iface.set(name, {
          name,
          rxBytes: num(1), rxPackets: num(2), rxErrors: num(3), rxDrops: num(4),
          txBytes: num(5), txPackets: num(6), txErrors: num(7), txDrops: num(8),
        });
      }
      continue;
    }
    if (line.startsWith('netstate=')) {
      const parts = line.slice('netstate='.length).trim().split(/\s+/);
      if (parts[0]) netStates[parts[0]] = parts[1] || '';
      continue;
    }
    if (line.startsWith('psi=')) {
      const match = /^psi=(\S+)\s+avg10=([\d.]+)/.exec(line);
      if (match) psiRaw[match[1]] = Number(match[2]);
      continue;
    }
    if (line.startsWith('proc=')) {
      const match = /^proc=(\d+)\s+([\d.]+)\s+(\d+)\s+(.*)$/.exec(line);
      if (match) {
        procs.push({
          pid: Number(match[1]),
          cpuPercent: Number(match[2]),
          rssMb: roundOne(Number(match[3]) / 1024),
          command: match[4].trim(),
        });
      }
      continue;
    }
    if (line.startsWith('dmesg=')) { dmesg.push(line.slice('dmesg='.length)); continue; }
    if (line.startsWith('journal=')) { journal.push(line.slice('journal='.length)); continue; }
    if (line.startsWith('unit=')) {
      const parts = line.slice('unit='.length).trim().split(/\s+/);
      if (parts[0]) units.push({ name: parts[0], active: parts[1] || 'unknown', sub: parts[2] || '' });
      continue;
    }
    if (line.startsWith('svc=')) {
      const parts = line.slice('svc='.length).trim().split(/\s+/);
      if (parts[0]) svc[parts[0]] = parts[1] || 'unknown';
      continue;
    }
    const match = /^([a-z0-9_]+)=(.*)$/.exec(line);
    if (match) fields[match[1]] = match[2];
  }

  const clock = Number(fields.clock);
  const clockSkewSeconds = Number.isFinite(clock) && clock > 0 ? Math.round(clock - nowMs / 1000) : null;
  const loadFields = (fields.load || '').trim().split(/\s+/);
  const loadOne = Number(loadFields[0]);
  const loadFive = Number(loadFields[1]);
  const loadFifteen = Number(loadFields[2]);
  const procRatio = /^(\d+)\/(\d+)$/.exec(loadFields[3] || '');
  const memTotalKb = Number(fields.mem_total_kb);
  const memAvailKb = Number(fields.mem_avail_kb ?? fields.mem_free_kb);
  const memUsedPercent = Number.isFinite(memTotalKb) && memTotalKb > 0 && Number.isFinite(memAvailKb)
    ? roundOne(((memTotalKb - memAvailKb) / memTotalKb) * 100) : null;
  const swapTotalKb = Number(fields.swap_total_kb);
  const swapUsedPercent = Number.isFinite(swapTotalKb) && swapTotalKb > 0
    ? roundOne((((swapTotalKb - Number(fields.swap_free_kb || 0)) || 0) / swapTotalKb) * 100) : null;
  const diskFields = (fields.disk || '').trim().split(/\s+/);
  const diskTotalKb = Number(diskFields[0]);
  const diskUsedKb = Number(diskFields[1]);
  const diskAvailKb = Number(diskFields[2]);
  const diskPercentRaw = parseFloat(diskFields[3]);
  const maxTemp = zones.length ? Math.max(...zones.map((zone) => zone.celsius)) : null;
  const freqKhz = Number(fields.freq_khz);
  const freqMaxKhz = Number(fields.freq_max_khz);
  const cores = Number(fields.cores);
  const oomKill = Number(fields.oom_kill);
  const dmesgMatchCount = Number(fields.dmesg_match_count);
  const journalErrorCount = Number(fields.journal_error_count);

  const network = [...iface.values()]
    .filter((item) => item.name !== 'lo')
    .map((item) => ({ ...item, state: netStates[item.name] || 'unknown' }));
  const pressure = Object.keys(psiRaw).length
    ? { cpu10: psiRaw.cpu ?? null, io10: psiRaw.io ?? null, memory10: psiRaw.memory ?? null }
    : null;

  const services = {
    boardAgent: svc['rdk-board-agent'] || 'unknown',
    edgeAgent: fields.edge_agent || 'unknown',
    edgeAgentUnit: fields.edge_agent_unit || '',
    telemetryUploader: svc['rdk-board-telemetry-uploader'] || 'unknown',
    ntpSynced: fields.ntp_synced || 'unknown',
    ntpService: svc['systemd-timesyncd'] || 'unknown',
    tokenMode: fields.token_mode || 'missing',
    units,
  };

  const snapshot = {
    model: fields.model || '',
    hostname: fields.hostname || '',
    os: fields.os || '',
    kernel: fields.kernel || '',
    arch: fields.arch || '',
    uptimeS: Number.isFinite(Number(fields.uptime_s)) ? Math.round(Number(fields.uptime_s)) : null,
    node: fields.node || 'missing',
    python3: fields.python3 || 'missing',
    clockSkewSeconds,
    cpu: {
      cores: Number.isFinite(cores) && cores > 0 ? cores : null,
      governor: fields.governor || '',
      freqMhz: Number.isFinite(freqKhz) && freqKhz > 0 ? Math.round(freqKhz / 1000) : null,
      freqMaxMhz: Number.isFinite(freqMaxKhz) && freqMaxKhz > 0 ? Math.round(freqMaxKhz / 1000) : null,
      load1: Number.isFinite(loadOne) ? loadOne : null,
      load5: Number.isFinite(loadFive) ? loadFive : null,
      load15: Number.isFinite(loadFifteen) ? loadFifteen : null,
      processesRunning: procRatio ? Number(procRatio[1]) : null,
      processesTotal: procRatio ? Number(procRatio[2]) : null,
    },
    memory: {
      totalMb: ceilMbFromKb(memTotalKb),
      availableMb: ceilMbFromKb(memAvailKb),
      usedPercent: memUsedPercent,
      swapTotalMb: ceilMbFromKb(swapTotalKb) || 0,
      swapUsedPercent,
    },
    disk: {
      totalGb: Number.isFinite(diskTotalKb) ? Math.round((diskTotalKb / 1048576) * 100) / 100 : null,
      usedGb: Number.isFinite(diskUsedKb) ? Math.round((diskUsedKb / 1048576) * 100) / 100 : null,
      availGb: Number.isFinite(diskAvailKb) ? Math.round((diskAvailKb / 1048576) * 100) / 100 : null,
      percent: Number.isFinite(diskPercentRaw) ? diskPercentRaw : null,
      inodePercent: Number.isFinite(Number(fields.inode_percent)) ? Number(fields.inode_percent) : null,
    },
    thermal: { zones, maxC: maxTemp },
    bpu,
    network,
    pressure,
    topProcesses: procs,
    logs: {
      oomKill: Number.isFinite(oomKill) ? oomKill : null,
      dmesgMatchCount: Number.isFinite(dmesgMatchCount) ? dmesgMatchCount : null,
      dmesg,
      journalErrorCount: Number.isFinite(journalErrorCount) ? journalErrorCount : null,
      journal,
    },
    services,
    reliability: {
      bootId: fields.boot_id || '',
      systemdState: fields.systemd_state || 'unknown',
      watchdog: fields.watchdog || '',
      coredumps: fields.coredumps !== undefined && Number.isFinite(Number(fields.coredumps)) ? Number(fields.coredumps) : null,
      oopsCount: fields.oops_count !== undefined && Number.isFinite(Number(fields.oops_count)) ? Number(fields.oops_count) : null,
      edgeRestarts: fields.edge_restarts !== undefined && fields.edge_restarts !== '' && Number.isFinite(Number(fields.edge_restarts))
        ? Number(fields.edge_restarts) : null,
    },
  };

  const findings = buildSnapshotFindings(snapshot);
  return { ...snapshot, findings, warnings: findings.filter((item) => item.status === 'warn' || item.status === 'danger').length };
}

/** Turn raw snapshot values into evidence-style findings (same status vocabulary as upstream reports). */
export function buildSnapshotFindings(snapshot) {
  const findings = [];
  const add = (id, status, label, detail) => findings.push({ id, status, label, detail });
  const node = snapshot.node || 'missing';
  const nodeMajor = /^v(\d+)/.exec(node) ? Number(/^v(\d+)/.exec(node)[1]) : null;
  add('node', nodeMajor !== null && nodeMajor >= NODE_MIN_MAJOR ? 'ok' : 'warn', 'Node.js >= 22',
    node === 'missing' ? '未安装 node（X5 默认镜像不带 Node）' : `node ${node}`);

  const skew = snapshot.clockSkewSeconds;
  add('clock', skew !== null && Math.abs(skew) <= CLOCK_SKEW_LIMIT_SECONDS ? 'ok' : 'warn', '板卡时钟偏差 <= 5 分钟',
    skew === null ? '未取得板卡时间' : `偏差 ${formatSkew(skew)}`);

  const ntpOk = snapshot.services.ntpSynced === 'yes';
  add('ntp', ntpOk ? 'ok' : 'warn', 'NTP 已同步',
    ntpOk ? 'timedatectl 报告已同步' : `NTP 未同步（ntp 服务 ${snapshot.services.ntpService}${snapshot.services.ntpSynced !== 'unknown' ? `，NTPSynchronized=${snapshot.services.ntpSynced}` : ''}）`);

  const diskPercent = snapshot.disk.percent;
  const diskStatus = diskPercent === null ? 'ok' : diskPercent > DISK_FAIL_PERCENT ? 'danger' : diskPercent > DISK_WARN_PERCENT ? 'warn' : 'ok';
  add('disk', diskStatus, '根分区容量',
    diskPercent === null ? '未取得磁盘数据' : `根分区已用 ${diskPercent}%（剩余 ${snapshot.disk.availGb} GB，inode ${snapshot.disk.inodePercent ?? '?'}%）`);

  const maxTemp = snapshot.thermal.maxC;
  const tempStatus = maxTemp === null ? 'ok' : maxTemp > TEMP_WARN_C ? 'danger' : maxTemp > TEMP_WARN_C - 10 ? 'warn' : 'ok';
  const zoneText = snapshot.thermal.zones.map((zone) => `${zone.type} ${zone.celsius}°C`).join(' · ');
  add('temp', tempStatus, `温度 < ${TEMP_WARN_C}°C`, maxTemp === null ? '未取得温度' : `最高 ${maxTemp}°C${zoneText ? `（${zoneText}）` : ''}`);

  const memPercent = snapshot.memory.usedPercent;
  const memStatus = memPercent === null ? 'ok' : memPercent > 95 ? 'danger' : memPercent > 85 ? 'warn' : 'ok';
  add('memory', memStatus, '内存使用率',
    memPercent === null ? '未取得内存数据' : `已用 ${memPercent}%（可用 ${snapshot.memory.availableMb} MB / 共 ${snapshot.memory.totalMb} MB）`);

  const oomKill = snapshot.logs.oomKill;
  if (oomKill !== null) add('oom', oomKill > 0 ? 'danger' : 'ok', 'OOM 杀进程', oomKill > 0 ? `内核已累计 OOM kill ${oomKill} 次` : '无 OOM kill 记录');

  const dmesgLines = snapshot.logs.dmesg || [];
  if (snapshot.logs.dmesgMatchCount !== null) {
    const severe = dmesgLines.find((line) => /oom|panic|watchdog|soft lockup|hardware error/i.test(line));
    add('dmesg', severe ? 'danger' : dmesgLines.length ? 'warn' : 'ok', '内核日志异常',
      severe ? `内核日志出现严重记录：${severe.slice(0, 160)}`
        : dmesgLines.length ? `匹配 ${snapshot.logs.dmesgMatchCount} 条（显示最近 ${dmesgLines.length} 条），最新：${dmesgLines[dmesgLines.length - 1].slice(0, 160)}`
          : '未匹配到 error/fail/oom/timeout 等关键词');
  }

  const journalLines = snapshot.logs.journal || [];
  if (snapshot.logs.journalErrorCount !== null) {
    const ntpDns = journalLines.find((line) => /ntp|chrony|timesync/i.test(line) && /resolv|name resolution|unreachable/i.test(line));
    add('journal', journalLines.length ? 'warn' : 'ok', 'systemd 错误日志',
      ntpDns ? `NTP 时间同步失败：${ntpDns.slice(0, 160)}`
        : journalLines.length ? `最近 300 条日志中有 ${snapshot.logs.journalErrorCount} 条错误，最新：${journalLines[journalLines.length - 1].slice(0, 160)}`
          : 'journal 中没有 error 级别日志');
  }

  const busiest = (snapshot.topProcesses || [])[0];
  if (busiest && busiest.cpuPercent >= 50) {
    add('process', 'warn', '高 CPU 进程', `进程 ${busiest.command}（pid ${busiest.pid}）占用 ${busiest.cpuPercent}% CPU，RSS ${busiest.rssMb} MB`);
  }

  const pressure = snapshot.pressure;
  if (pressure) {
    const high = ['cpu10', 'io10', 'memory10'].filter((key) => typeof pressure[key] === 'number' && pressure[key] > 50);
    add('pressure', high.length ? 'warn' : 'ok', 'PSI 压力（some avg10）',
      ['cpu10', 'io10', 'memory10'].map((key) => `${key.replace('10', '')}=${pressure[key] ?? '-'}`).join(' · ') + (high.length ? '（存在明显阻塞）' : ''));
  }

  const netIssues = (snapshot.network || []).filter((item) => item.rxErrors + item.rxDrops + item.txErrors + item.txDrops > 0);
  if (snapshot.network && snapshot.network.length) {
    add('network', netIssues.length ? 'warn' : 'ok', '网络接口错误计数',
      netIssues.length
        ? netIssues.map((item) => `${item.name}: rxErr ${item.rxErrors} rxDrop ${item.rxDrops} txErr ${item.txErrors} txDrop ${item.txDrops}`).join('; ')
        : `${snapshot.network.filter((item) => item.state === 'up').length}/${snapshot.network.length} 个接口 up，无收发错误/丢包`);
  }

  if (snapshot.services.boardAgent !== 'active') {
    add('board-agent', 'warn', 'board-agent 服务', `状态 ${snapshot.services.boardAgent}`);
  }
  if (snapshot.services.edgeAgent !== 'active') {
    add('edge-agent', 'warn', 'edge-agent 服务', `状态 ${snapshot.services.edgeAgent}`);
  }
  if (snapshot.services.tokenMode !== 'missing' && snapshot.services.tokenMode !== '600') {
    add('token-mode', 'warn', '设备 token 权限', `当前 ${snapshot.services.tokenMode}，应为 600`);
  }

  const reliability = snapshot.reliability || {};
  if (typeof reliability.oopsCount === 'number' && reliability.oopsCount > 0) {
    add('kernel-oops', 'danger', '内核崩溃 / Oops', `dmesg 中检测到 ${reliability.oopsCount} 条 Oops / BUG / panic / soft lockup 记录`);
  }
  if (typeof reliability.coredumps === 'number' && reliability.coredumps > 0) {
    add('coredumps', 'warn', '应用 core dump', `coredump 目录有 ${reliability.coredumps} 个文件（用户态崩溃证据）`);
  }
  if (reliability.systemdState && reliability.systemdState !== 'unknown' && reliability.systemdState !== 'running') {
    add('systemd-state', reliability.systemdState === 'degraded' ? 'warn' : 'ok', 'systemd 运行状态',
      `systemctl is-system-running = ${reliability.systemdState}`);
  }
  if (reliability.watchdog === 'none') {
    add('watchdog', 'warn', '硬件看门狗', '未发现 /dev/watchdog*（系统卡死时无法自动复位）');
  } else if (reliability.watchdog) {
    add('watchdog', 'ok', '硬件看门狗', `已发现 ${reliability.watchdog}`);
  }
  if (typeof reliability.edgeRestarts === 'number' && reliability.edgeRestarts >= 3) {
    add('edge-restarts', 'warn', 'edge-agent 重启次数', `systemd NRestarts=${reliability.edgeRestarts}（服务反复重启，检查日志）`);
  }
  return findings;
}

export async function snapshotBoard(host, options = {}) {
  const runner = options.runner || sshRunner;
  const started = Date.now();
  try {
    const script = `echo ${Buffer.from(REMOTE_SNAPSHOT_SCRIPT, 'utf8').toString('base64')} | base64 -d | bash`;
    const stdout = await runner(host, script);
    const snapshot = parseSnapshotOutput(stdout, options.nowMs ?? Date.now());
    return { ok: true, host, latencyMs: Date.now() - started, ...snapshot };
  } catch (error) {
    return {
      ok: false,
      host,
      latencyMs: Date.now() - started,
      error: 'ssh_failed',
      detail: error && error.code === 'ENOENT' ? '本机缺少 ssh 客户端' : (error && error.killed ? 'ssh 超时' : 'SSH 连接失败（确认板卡已开机、USB 网卡已出现、root 免密可登录）'),
    };
  }
}

function originFrom(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const url = new URL(raw.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null;
    let pathname = url.pathname.replace(/\/+$/, '');
    if (pathname.endsWith('/ops-observability')) pathname = pathname.slice(0, -'/ops-observability'.length);
    if (pathname.endsWith('/api/ops/mcp')) pathname = pathname.slice(0, -'/api/ops/mcp'.length);
    return url.origin + pathname;
  } catch { return null; }
}

async function probePlatform(env, fetchImpl = fetch) {
  const resolution = resolvePlatform(env);
  const status = publicStatus(resolution);
  if (!resolution.ok) return { ok: false, resolution: status, health: { reachable: false } };
  const baseUrl = platformBaseUrl(resolution.config, env).replace(/\/+$/, '');
  try {
    const response = await fetchImpl(baseUrl + '/healthz', { redirect: 'error', signal: AbortSignal.timeout(4000) });
    let body = null;
    try { body = await response.json(); } catch { /* non-JSON */ }
    return {
      ok: true,
      baseUrl,
      packageVersion: resolution.packageVersion,
      health: {
        reachable: true, httpStatus: response.status, ok: response.ok && (!body || body.ok !== false),
        ready: body && body.ready === undefined ? response.ok : Boolean(body && body.ready),
        boardAgentConfigured: Boolean(body && body.boardAgent && body.boardAgent.configured),
        boardAgentReady: Boolean(body && body.boardAgent && body.boardAgent.ready),
        dobsReporter: body && body.dobs ? { enabled: body.dobs.enabled === true, healthy: body.dobs.healthy !== false } : null,
      },
    };
  } catch (error) {
    return { ok: false, baseUrl, health: { reachable: false, error: error.name === 'TimeoutError' ? 'timeout' : 'unreachable' } };
  }
}

async function probeDobs(env, fetchImpl = fetch) {
  const rawUrl = typeof env.DOBS_URL === 'string' ? env.DOBS_URL.trim() : '';
  const token = typeof env.DOBS_TOKEN === 'string' ? env.DOBS_TOKEN.trim() : '';
  if (!rawUrl || !token) return { configured: false, connected: false, hint: '设置 DOBS_URL 与 DOBS_TOKEN 后可检查 d-obs 设备接入' };
  const origin = originFrom(rawUrl);
  const authType = (env.DOBS_AUTH_TYPE || 'admin').trim().toLowerCase();
  if (!origin) return { configured: true, connected: false, error: 'dobs_url_invalid' };
  if (!Object.hasOwn(AUTH_HEADERS, authType)) return { configured: true, connected: false, error: 'dobs_auth_type_invalid' };
  const headers = {
    accept: 'application/json', 'content-type': 'application/json',
    [AUTH_HEADERS[authType]]: token, 'x-rdk-ops-read-only': '1', 'x-rdk-ops-action': 'observability',
    ...(env.DOBS_TENANT ? { 'x-rdk-obs-tenant': env.DOBS_TENANT } : {}),
  };
  try {
    const capabilities = await fetchImpl(origin + '/api/ops/observability/assistant/capabilities', { headers, redirect: 'error', signal: AbortSignal.timeout(4000) });
    if (!capabilities.ok) return { configured: true, connected: false, error: `dobs_http_${capabilities.status}` };
    const body = await capabilities.json();
    const operations = Array.isArray(body.operations) ? body.operations : [];
    const devicesSupported = operations.some(item => item && item.id === EDGE_OPERATION && item.mutating === false);
    if (!devicesSupported) return { configured: true, connected: true, readOnly: body.readOnlyExecutionSupported === true, operationCount: operations.length, devicesSupported: false };
    const rpc = await fetchImpl(origin + '/api/ops/mcp', {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(4000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute_platform_operation', arguments: { operationId: EDGE_OPERATION } } }),
    });
    if (!rpc.ok) return { configured: true, connected: true, operationCount: operations.length, devicesSupported: true, deviceCount: null, error: `dobs_http_${rpc.status}` };
    const payload = await rpc.json();
    let deviceCount = null;
    try {
      const text = payload && payload.result && Array.isArray(payload.result.content) ? payload.result.content.map(item => item.text).join('') : '';
      const parsed = JSON.parse(text);
      const devices = parsed && parsed.data && Array.isArray(parsed.data.devices) ? parsed.data.devices : null;
      if (devices) deviceCount = devices.length;
    } catch { /* count stays null */ }
    return { configured: true, connected: true, operationCount: operations.length, devicesSupported: true, deviceCount };
  } catch (error) {
    return { configured: true, connected: false, error: error.name === 'TimeoutError' ? 'timeout' : 'unreachable' };
  }
}

export async function runCheck(env = process.env, fetchImpl = fetch, options = {}) {
  const discover = options.discover || discoverBoards;
  const inspect = options.inspect || inspectBoard;
  const [platform, dobs, boards] = await Promise.all([probePlatform(env, fetchImpl), probeDobs(env, fetchImpl), discover()]);
  const host = options.host || (boards && boards.reachable && boards.reachable[0] ? boards.reachable[0].ip : null);
  const board = host ? await inspect(host, { nowMs: options.nowMs }) : null;
  const ready = Boolean(platform.health && platform.health.ok) && dobs.configured !== false;
  const hints = [];
  if (!platform.ok || !platform.health || !platform.health.ok) hints.push('学习平台服务未启动或未配置：先在仓库运行 npm start，或运行 node scripts/platform-setup.mjs configure');
  if (platform.health && platform.health.reachable && !platform.health.boardAgentConfigured) hints.push('学习平台未检测到 board-agent 配置：按 plan 的 boardAgent 步骤安装，或通过 Studio 连接板卡');
  if (dobs.configured && !dobs.connected) hints.push(`d-obs 未连通（${dobs.error || 'unknown'}）：检查 DOBS_URL / DOBS_TOKEN / 认证方式`);
  if (dobs.configured && dobs.connected && dobs.deviceCount === 0) hints.push('d-obs 已连通但还没有设备心跳：运行 node scripts/edge-setup.mjs bootstrap 一键接入 edgeAgent（也可按 plan 步骤手动部署）');
  if (board && board.ok) hints.push(...board.hints);
  if (board && !board.ok) hints.push(`板卡 ${host} SSH 不可达：${board.detail}`);
  return { ok: true, ready, platform, dobs, board, hints };
}

// ---------------------------------------------------------------------------
// One-command onboarding (bootstrap)
//   discover → SSH key → d-obs admin credentials → inspect → device id → board URL
//   → clock → Node → register device → deploy agent → start service → verify → report
// ---------------------------------------------------------------------------

const EDGE_BUNDLE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'edge');
const REMOTE_TOOLS_DIR = '/opt/d-obs/tools';
const DEFAULT_NODE_VERSION = '22.12.0';
const DEVICE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const NODE_MIN_BYTES = 15_000_000;
const sleepMs = ms => new Promise(resolve => setTimeout(resolve, ms));

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function envValue(value) {
  return `'${String(value).replace(/['\r\n]/g, '')}'`;
}

/** Accept any http(s) base URL (LAN addresses included) and strip workbench / MCP suffixes. */
export function dobsBaseFrom(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const url = new URL(raw.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    let pathname = url.pathname.replace(/\/+$/, '');
    if (pathname.endsWith('/ops-observability')) pathname = pathname.slice(0, -'/ops-observability'.length);
    if (pathname.endsWith('/api/ops/mcp')) pathname = pathname.slice(0, -'/api/ops/mcp'.length);
    return (url.origin + pathname).replace(/\/+$/, '');
  } catch { return null; }
}

async function readPrivateJson(file) {
  try {
    const info = await stat(file);
    if (!info.isFile()) return null;
    if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) return null;
    return JSON.parse(await readFile(file, 'utf8'));
  } catch { return null; }
}

const ADMIN_NEEDED_HINT = '注册新设备需要 d-obs 管理员令牌：在 WorkBuddy 里授权 d-obs 连接器（之后助手会调用 dobs_status，把连接缓存到 ~/.config/rdk-platform/dobs.json），或设置 DOBS_URL + DOBS_TOKEN 环境变量；已有设备 token 时可用 --device-token-file 跳过注册';

/**
 * Find d-obs admin credentials for onboarding, in order:
 *   1. env DOBS_URL + DOBS_TOKEN / RDK_CREDITS_ADMIN_TOKEN
 *   2. ~/.config/rdk-platform/dobs.json (written by the d-obs connector bridge, 0600)
 *   3. legacy ~/.config/d-obs-agent/connection.json (0600, credentialFile)
 */
export async function resolveDobsAdmin(env = process.env) {
  const envUrl = env.DOBS_URL || env.RDK_DOBS_URL || '';
  const envToken = env.DOBS_TOKEN || env.RDK_CREDITS_ADMIN_TOKEN || env.RDK_DOBS_ADMIN_TOKEN || '';
  const envType = String(env.DOBS_AUTH_TYPE || 'admin').trim().toLowerCase();
  if (envUrl && envToken) {
    const url = dobsBaseFrom(envUrl);
    if (!url) return { ok: false, error: 'dobs_url_invalid', hint: 'DOBS_URL 不是合法的 http(s) 地址' };
    if (envType !== 'admin') return { ok: false, error: 'dobs_admin_token_required', hint: `当前 DOBS_AUTH_TYPE=${envType}，${ADMIN_NEEDED_HINT}` };
    return { ok: true, url, token: envToken.trim(), source: 'env' };
  }
  const files = [
    env.RDK_PLATFORM_DOBS_CONFIG || path.join(homedir(), '.config/rdk-platform/dobs.json'),
    env.DOBS_AGENT_CONFIG || path.join(homedir(), '.config/d-obs-agent/connection.json'),
  ];
  for (const file of files) {
    const data = await readPrivateJson(file);
    if (!data) continue;
    if (typeof data.url === 'string' && typeof data.token === 'string') {
      const url = dobsBaseFrom(data.url);
      const type = String(data.authType || 'admin').toLowerCase();
      if (!url) continue;
      if (type !== 'admin') return { ok: false, error: 'dobs_admin_token_required', hint: `${ADMIN_NEEDED_HINT}（当前缓存凭据是 ${type} 类型）` };
      return { ok: true, url, token: data.token.trim(), source: file };
    }
    if (data.auth && typeof data.auth === 'object' && typeof data.auth.credentialFile === 'string') {
      const url = dobsBaseFrom(data.url);
      if (!url) continue;
      const type = String(data.auth.type || '').toLowerCase();
      if (type !== 'admin') return { ok: false, error: 'dobs_admin_token_required', hint: `${ADMIN_NEEDED_HINT}（当前缓存凭据是 ${type} 类型）` };
      try {
        const info = await stat(data.auth.credentialFile);
        if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) continue;
        const token = (await readFile(data.auth.credentialFile, 'utf8')).trim();
        if (token) return { ok: true, url, token, source: file };
      } catch { continue; }
    }
  }
  return { ok: false, error: 'dobs_admin_not_configured', hint: ADMIN_NEEDED_HINT };
}

/** Derive a stable, pattern-valid device id from board model / hostname / IP. */
export function defaultDeviceId(model, hostname, host) {
  const text = `${model || ''} ${hostname || ''}`.toUpperCase();
  const family = /(X5|S100P?|S600|X3|ULTRA)/.exec(text);
  const octet = (String(host || '').split('.').pop() || '').replace(/[^0-9]/g, '') || '1';
  if (family) {
    const name = family[1].toLowerCase();
    const candidate = `rdk-${name}-${octet}`;
    if (DEVICE_ID_RE.test(candidate)) return candidate;
  }
  const clean = String(hostname || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').replace(/-+$/, '').slice(0, 64);
  if (DEVICE_ID_RE.test(clean)) return clean;
  return `rdk-board-${octet}`;
}

/**
 * The board must reach d-obs on its own. When the connector points at loopback,
 * swap the host for the local address on the same subnet as the board (USB-C
 * gadget link: PC 192.168.128.100 ↔ board 192.168.128.10).
 */
export function boardReportUrl(dobsUrl, host, interfaces = networkInterfaces()) {
  const base = dobsBaseFrom(dobsUrl);
  if (!base) return { ok: false, hint: '缺少有效的 d-obs 地址（DOBS_URL / --board-report-url）' };
  const url = new URL(base);
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)) return { ok: true, url: base, translated: false };
  const boardSubnet = String(host || '').split('.').slice(0, 3).join('.');
  const local = [];
  for (const addresses of Object.values(interfaces || {})) {
    for (const address of addresses || []) {
      if (address.family === 'IPv4' && !address.internal) local.push(address.address);
    }
  }
  const sameSubnet = local.find(ip => ip.split('.').slice(0, 3).join('.') === boardSubnet);
  const privateIp = local.find(ip => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip));
  const chosen = sameSubnet || privateIp;
  if (!chosen) return { ok: false, hint: 'd-obs 地址是本机回环，板卡访问不到：用 --board-report-url http://<本机局域网 IP>:<端口> 指定板卡可达的地址' };
  url.hostname = chosen;
  return { ok: true, url: url.href.replace(/\/+$/, ''), translated: true, localAddress: chosen };
}

async function boardRun(host, command, options = {}) {
  const args = [...SSH_OPTIONS, `${options.user || 'root'}@${host}`, command];
  const { stdout } = await execFileP('ssh', args, { timeout: options.timeoutMs ?? 30000, maxBuffer: 8 * 1024 * 1024 });
  return stdout;
}

async function scpToBoard(host, files, options = {}) {
  await execFileP('scp', [...SSH_OPTIONS, ...files, `${options.user || 'root'}@${host}:/tmp/`], { timeout: options.timeoutMs ?? 120000, maxBuffer: 4 * 1024 * 1024 });
}

export function publicKeyInstallScript(publicKey) {
  const key = String(publicKey || '').trim().replace(/[\r\n]/g, '');
  return [
    'umask 077',
    'mkdir -p "$HOME/.ssh"',
    'chmod 700 "$HOME/.ssh"',
    `K=${shQuote(key)}`,
    'grep -qF "$K" "$HOME/.ssh/authorized_keys" 2>/dev/null || printf \'%s\\n\' "$K" >> "$HOME/.ssh/authorized_keys"',
    'chmod 600 "$HOME/.ssh/authorized_keys"',
    'echo key-installed',
  ].join(' && ');
}

export async function ensureLocalSshKey(options = {}) {
  const dir = options.sshDir || path.join(homedir(), '.ssh');
  for (const name of ['id_ed25519', 'id_ecdsa', 'id_rsa']) {
    const file = path.join(dir, `${name}.pub`);
    try { await access(file); return { keyPath: file, created: false }; } catch { /* try next */ }
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(dir, 'id_ed25519');
  await execFileP('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'rdk-platform', '-f', keyPath], { timeout: 10000 });
  return { keyPath: `${keyPath}.pub`, created: true };
}

async function installPublicKey(host, publicKey, password, options = {}) {
  const b64 = Buffer.from(publicKeyInstallScript(publicKey), 'utf8').toString('base64');
  const remote = `echo ${b64} | base64 -d | sh`;
  const target = `${options.user || 'root'}@${host}`;
  const sshArgs = ['-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=password,keyboard-interactive', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=5', target, remote];
  const env = { ...process.env, SSHPASS: password, RDK_BOARD_PASSWORD: password };
  try {
    await execFileP('sshpass', ['-e', 'ssh', ...sshArgs], { timeout: 20000, env });
    return { ok: true, method: 'sshpass' };
  } catch (error) {
    if (error && error.code !== 'ENOENT') return { ok: false, method: 'sshpass', error: 'sshpass_failed' };
  }
  // sshpass missing (typical on macOS): fall back to expect with the password from env.
  let scriptPath = null;
  try {
    const tcl = [
      'set timeout 25',
      'set pw $env(RDK_BOARD_PASSWORD)',
      `spawn ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password,keyboard-interactive -o StrictHostKeyChecking=accept-new -o ConnectTimeout=5 ${target} {${remote}}`,
      'expect {',
      '  -re "(?i)password:" { send -- "$pw\\r"; exp_continue }',
      '  -re "(?i)permission denied" { exit 5 }',
      '  eof',
      '}',
      'catch wait result',
      'exit [lindex $result 3]',
    ].join('\n');
    scriptPath = path.join(options.tmpDir || homedir(), `.rdk-key-install-${process.pid}-${Date.now()}.exp`);
    await writeFile(scriptPath, tcl + '\n', { mode: 0o600 });
    await execFileP('expect', ['-f', scriptPath], { timeout: 25000, env });
    return { ok: true, method: 'expect' };
  } catch (error) {
    return { ok: false, method: 'expect', error: error && error.code === 'ENOENT' ? 'no_sshpass_or_expect' : 'password_auth_failed' };
  } finally {
    if (scriptPath) { try { await rm(scriptPath, { force: true }); } catch { /* best effort */ } }
  }
}

/** Make passwordless root SSH work: reuse the local key, or install it once using a password. */
export async function ensureBoardSsh(host, options = {}) {
  const run = options.run || ((h, cmd) => boardRun(h, cmd, options));
  try {
    await run(host, 'true');
    return { ok: true, already: true };
  } catch (firstError) {
    if (firstError && firstError.code === 'ENOENT' && firstError.syscall === 'spawn ssh') {
      return { ok: false, error: 'ssh_missing', hint: '本机缺少 ssh 客户端（安装 OpenSSH 后重跑）' };
    }
    if (firstError && firstError.killed) return { ok: false, error: 'ssh_timeout', hint: `连接板卡 ${host} 超时：确认板卡已开机并插好 Type-C 线` };
  }
  if (options.dryRun) return { ok: false, error: 'ssh_auth_required', hint: `dry-run：SSH 尚未免密，正式运行时会用 --password（或 ssh-copy-id root@${host}）安装公钥` };
  const password = options.password || (options.env && options.env.RDK_BOARD_PASSWORD) || process.env.RDK_BOARD_PASSWORD;
  if (!password) {
    return { ok: false, error: 'ssh_auth_required', hint: `首次登录板卡需要一次授权：在终端执行 ssh-copy-id root@${host}（输入板卡密码）后重跑，或加 --password <板卡密码> 让脚本自动装公钥（官方 X5 镜像常见 root/root，以镜像说明为准）` };
  }
  const ensureKey = options.ensureLocalSshKey || ensureLocalSshKey;
  const installKey = options.installPublicKey || installPublicKey;
  const readKey = options.readKey || (file => readFile(file, 'utf8'));
  const { keyPath, created } = await ensureKey({ sshDir: options.sshDir });
  const publicKey = await readKey(keyPath);
  const installed = await installKey(host, publicKey, password, options);
  if (!installed.ok) {
    const hint = installed.error === 'no_sshpass_or_expect'
      ? `本机没有 sshpass/expect，无法自动装公钥：请手动执行 ssh-copy-id root@${host}，然后重跑`
      : `密码登录失败（请确认板卡 root 密码）：也可手动执行 ssh-copy-id root@${host} 后重跑`;
    return { ok: false, error: 'ssh_key_install_failed', hint };
  }
  try {
    await run(host, 'true');
    return { ok: true, already: false, keyCreated: created, method: installed.method };
  } catch {
    return { ok: false, error: 'ssh_still_unreachable', hint: '已拷贝公钥但 SSH 仍失败：检查板卡 sshd 是否允许 root 公钥登录（PermitRootLogin）' };
  }
}

export function nodeDownloadName(version, arch) {
  const map = { aarch64: 'arm64', arm64: 'arm64', x86_64: 'x64', amd64: 'x64', armv7l: 'armv7l' };
  const key = String(arch || 'aarch64').toLowerCase();
  return `node-v${version}-linux-${map[key] || 'arm64'}.tar.gz`;
}

async function downloadNodeTarball(version, assetName, options = {}) {
  if (options.nodeTarball) return { file: options.nodeTarball, cached: true };
  const cacheDir = options.cacheDir || process.env.RDK_PLATFORM_CACHE_DIR || path.join(homedir(), '.cache', 'rdk-platform');
  const target = path.join(cacheDir, assetName);
  try {
    const info = await stat(target);
    if (info.size > NODE_MIN_BYTES) return { file: target, cached: true };
  } catch { /* not cached yet */ }
  const fetchImpl = options.fetchImpl || fetch;
  await mkdir(cacheDir, { recursive: true });
  const mirrors = [
    `https://npmmirror.com/mirrors/node/v${version}/${assetName}`,
    `https://nodejs.org/dist/v${version}/${assetName}`,
  ];
  let lastError = null;
  for (const url of mirrors) {
    try {
      const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(180000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length < NODE_MIN_BYTES) throw new Error(`文件过小（${bytes.length} 字节）`);
      await writeFile(target, bytes, { mode: 0o644 });
      return { file: target, cached: false, source: url, bytes: bytes.length };
    } catch (error) { lastError = error; }
  }
  throw new Error(`Node 安装包下载失败：${lastError && lastError.message ? lastError.message : '未知错误'}`);
}

export const DEFAULT_EDGE_INTERVAL_SECONDS = 5;

export function edgeAgentEnv({ reportUrl, deviceId, model, firmware, requireTls, intervalSeconds }) {
  const rawInterval = Number(intervalSeconds);
  const interval = Number.isFinite(rawInterval) && rawInterval >= 5 && rawInterval <= 3600
    ? Math.round(rawInterval) : DEFAULT_EDGE_INTERVAL_SECONDS;
  const lines = [
    `RDK_OBS_REPORT_URL=${envValue(reportUrl)}`,
    'RDK_DEVICE_TOKEN_FILE=/var/lib/rdk-edge-agent/device-token',
    `RDK_DEVICE_ID=${envValue(deviceId)}`,
    `RDK_EDGE_AGENT_INTERVAL_SECONDS=${interval}`,
  ];
  if (model) lines.push(`RDK_EDGE_MODEL=${envValue(model)}`);
  if (firmware) lines.push(`RDK_EDGE_FIRMWARE=${envValue(firmware)}`);
  lines.push('RDK_EDGE_OUTBOX_PATH=/var/lib/rdk-edge-agent/outbox.jsonl');
  lines.push('RDK_EDGE_RING_SECONDS=60');
  lines.push('RDK_EDGE_RING_DISK_HOURS=24');
  lines.push('RDK_EDGE_ROBOT_METRICS_FILE=/run/rdk-edge-agent/robot-metrics.json');
  if (requireTls) lines.push('RDK_EDGE_REQUIRE_TLS=1');
  return lines.join('\n') + '\n';
}

export function edgeDeployScript({ deviceId, previousDeviceId }) {
  const unit = `rdk-edge-agent@${deviceId}`;
  const lines = [
    'set -e',
    `install -d -m 0755 ${shQuote(REMOTE_TOOLS_DIR)} /var/lib/rdk-edge-agent`,
    `install -m 0755 /tmp/rdk-edge-agent.mjs ${shQuote(REMOTE_TOOLS_DIR + '/edge-agent.mjs')}`,
    `install -m 0755 /tmp/rdk-edge-app-metrics.mjs ${shQuote(REMOTE_TOOLS_DIR + '/edge-app-metrics.mjs')}`,
    `install -m 0755 /tmp/rdk-edge-robot-metrics.mjs ${shQuote(REMOTE_TOOLS_DIR + '/edge-robot-metrics.mjs')}`,
    'install -m 0644 /tmp/rdk-edge-agent.service /etc/systemd/system/rdk-edge-agent@.service',
    'install -m 0600 /tmp/rdk-device-token /var/lib/rdk-edge-agent/device-token',
    'install -m 0600 /tmp/rdk-edge-agent.env /etc/default/rdk-edge-agent',
    'rm -f /tmp/rdk-edge-agent.mjs /tmp/rdk-edge-app-metrics.mjs /tmp/rdk-edge-robot-metrics.mjs /tmp/rdk-edge-agent.service /tmp/rdk-device-token /tmp/rdk-edge-agent.env',
    'systemctl daemon-reload',
  ];
  if (previousDeviceId && previousDeviceId !== deviceId) {
    lines.push(`systemctl disable --now ${shQuote(`rdk-edge-agent@${previousDeviceId}`)} >/dev/null 2>&1 || true`);
  }
  lines.push(
    `systemctl enable ${shQuote(unit)} >/dev/null 2>&1 || true`,
    `systemctl restart ${shQuote(unit)}`,
    `systemctl is-active --quiet ${shQuote(unit)}`,
    'echo edge_unit_active',
  );
  return lines.join('\n');
}

async function dobsApi(base, token, fetchImpl, endpoint, options = {}) {
  const response = await fetchImpl(base + endpoint, {
    method: options.method || 'GET',
    headers: {
      accept: 'application/json', 'content-type': 'application/json',
      'x-admin-token': token, 'x-rdk-ops-action': 'observability',
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.ok === false) throw new Error((body && body.error) || `http_${response.status}`);
  return body;
}

/** Build the interactive onboarding self-check report (steps + merged board snapshot). */
export function buildOnboardingReportHtml(result, snapshot) {
  const failed = result.steps.filter(step => step.status === 'fail');
  const warned = result.steps.filter(step => step.status === 'warn');
  const level = failed.length ? 'critical' : (warned.length ? 'warning' : (result.ok ? 'healthy' : 'unknown'));
  const statusMap = { ok: 'ok', warn: 'warn', fail: 'error', skipped: 'missing' };
  const headline = failed.length
    ? `接入未完成：${failed[0].detail}`
    : (warned.length ? `已接入，有 ${warned.length} 项待关注` : '接入完成：板卡在线并已上报样本');
  const diagnosis = {
    title: `RDK 接入自检 · ${result.deviceId || result.host || 'board'}`,
    kind: 'board',
    subject: { deviceId: result.deviceId || '', target: result.host || '' },
    verdict: {
      level,
      headline,
      summary: `本报告由 edge-setup bootstrap 自动生成（${result.startedAt || ''}）：逐步记录发现板卡、SSH 授权、时钟校准、设备注册、安装 Node 与 edge-agent、启动服务到首次心跳验证的结果，并合并同一时刻的板卡深度快照。`,
      confidence: 'high',
    },
    signals: [],
    evidence: result.steps.map(step => ({
      source: 'board-onboarding',
      tool: `bootstrap:${step.id}`,
      time: step.at,
      summary: step.title,
      detail: [step.detail, step.hint ? `建议：${step.hint}` : ''].filter(Boolean).join('\n'),
      status: statusMap[step.status] || 'ok',
    })),
    gaps: result.hints.slice(),
    actions: result.steps.filter(step => step.status === 'warn' || step.status === 'fail').map(step => ({
      title: step.title, detail: step.hint || step.detail, risk: 'read-only', status: step.status,
    })),
    sources: [{ name: 'board-onboarding', connected: true, note: `edge-setup bootstrap · ${result.dryRun ? 'dry-run' : '已执行'}` }],
  };
  const normalized = snapshot && snapshot.ok ? mergeSnapshot(diagnosis, snapshot) : diagnosis;
  return renderDiagnosisReport(normalized);
}

/**
 * Zero-config onboarding of a board into d-obs. Every step is idempotent so the
 * command can be re-run safely; `dryRun` only reads (discover, inspect, local files).
 */
export async function bootstrapBoard(options = {}) {
  const env = options.env || process.env;
  const dryRun = Boolean(options.dryRun);
  const steps = [];
  const hints = [];
  const add = (id, title, status, detail, hint) => {
    const step = { id, title, status, detail: String(detail || ''), at: new Date().toISOString() };
    if (hint) { step.hint = String(hint); hints.push(String(hint)); }
    steps.push(step);
    return step;
  };
  const run = options.run || ((host, command) => boardRun(host, command, { user: options.user, timeoutMs: options.timeoutMs }));
  const scp = options.scp || ((host, files) => scpToBoard(host, files, { user: options.user }));
  const inspect = options.inspect || inspectBoard;
  const snapshot = options.snapshot || snapshotBoard;
  const discover = options.discover || discoverBoards;
  const fetchImpl = options.fetchImpl || fetch;
  const interfaces = options.interfaces || networkInterfaces();
  const loadDobs = options.loadDobs || (() => resolveDobsAdmin(env));
  const result = { ok: false, dryRun, startedAt: new Date().toISOString(), host: null, deviceId: null, steps, hints };

  // 1. host
  let host = options.host;
  if (host) {
    add('discover', '发现板卡', 'ok', `使用指定板卡 ${host}`);
  } else {
    const found = await discover();
    host = found.reachable && found.reachable[0] ? found.reachable[0].ip : null;
    if (!host) {
      add('discover', '发现板卡', 'fail', '未发现可 SSH 的 USB-C 直连板卡', found.hint);
      result.finishedAt = new Date().toISOString();
      return result;
    }
    add('discover', '发现板卡', 'ok', `USB-C 直连板卡 ${host}`);
  }
  result.host = host;

  // 2. SSH access (keyless, installing the local key once if a password is available)
  const ssh = await ensureBoardSsh(host, { run, password: options.password || env.RDK_BOARD_PASSWORD, dryRun, env, sshDir: options.sshDir, user: options.user });
  if (!ssh.ok) {
    add('ssh', 'SSH 免密访问', 'fail', '无法免密登录板卡', ssh.hint);
    result.finishedAt = new Date().toISOString();
    return result;
  }
  add('ssh', 'SSH 免密访问', 'ok', ssh.already
    ? '已具备 root 免密 SSH'
    : `已为板卡安装公钥（${ssh.method}${ssh.keyCreated ? '，新生成 ed25519 密钥' : ''}）`);

  // 3. d-obs admin credentials (or a pre-provisioned device token)
  const tokenFile = options.deviceTokenFile || env.RDK_DEVICE_TOKEN_FILE;
  const dobs = await loadDobs();
  if (!dobs.ok && !tokenFile) {
    add('dobs', 'd-obs 管理员凭据', 'fail', dobs.error || 'dobs_admin_not_configured', dobs.hint);
    result.finishedAt = new Date().toISOString();
    return result;
  }
  add('dobs', 'd-obs 管理员凭据', 'ok', dobs.ok
    ? `来源：${dobs.source === 'env' ? '环境变量' : dobs.source} · ${dobs.url}`
    : `使用预置设备 token（${tokenFile}）`);
  result.dobsUrl = dobs.ok ? dobs.url : null;

  // 4. read-only board inspection
  const info = await inspect(host);
  if (!info || !info.ok) {
    add('inspect', '板卡体检', 'fail', (info && info.detail) || 'inspect 失败');
    result.finishedAt = new Date().toISOString();
    return result;
  }
  result.board = { model: info.model, os: info.os, kernel: info.kernel, arch: info.arch, hostname: info.hostname, memoryMb: info.memTotalMb };
  add('inspect', '板卡体检', 'ok', `${info.model || '未知型号'} · ${info.os || '未知系统'} · ${info.arch || '?'}`);

  // 5. device id (default keeps an existing board identity so re-runs are idempotent)
  const previousDeviceId = (info.services && info.services.edgeDeviceId) || '';
  const deviceId = options.deviceId || env.RDK_DEVICE_ID || previousDeviceId || defaultDeviceId(info.model, info.hostname, host);
  if (!DEVICE_ID_RE.test(deviceId)) {
    add('device-id', '设备 ID', 'fail', `设备 ID 不合法：${deviceId}`, '用 --device-id 指定（小写字母/数字开头，2–64 位，如 rdk-x5-01）');
    result.finishedAt = new Date().toISOString();
    return result;
  }
  result.deviceId = deviceId;
  add('device-id', '设备 ID', 'ok', deviceId === previousDeviceId ? `沿用板卡上已接入的 ID：${deviceId}` : `设备 ID：${deviceId}`);

  // 6. d-obs URL as seen from the board
  const rawReportUrl = options.boardReportUrl || env.RDK_BOARD_REPORT_URL || (dobs.ok ? dobs.url : '');
  const report = boardReportUrl(rawReportUrl, host, interfaces);
  if (!report.ok) {
    add('report-url', '板卡上报地址', 'fail', report.hint || '无法确定板卡可达的 d-obs 地址');
    result.finishedAt = new Date().toISOString();
    return result;
  }
  add('report-url', '板卡上报地址', 'ok', report.url + (report.translated ? `（由 ${dobs.url} 自动替换为板卡可达的本机地址 ${report.localAddress}）` : ''));

  // 7. clock
  const skew = info.clockSkewSeconds;
  if (typeof skew === 'number' && Math.abs(skew) > CLOCK_SKEW_LIMIT_SECONDS) {
    if (dryRun) {
      add('clock', '板卡时钟', 'skipped', `偏差 ${formatSkew(skew)}，将自动校准为当前时间`);
    } else {
      try {
        const epoch = Math.floor(Date.now() / 1000);
        await run(host, `(date -u -s "@${epoch}" || date -u -s "${new Date().toISOString().slice(0, 19).replace('T', ' ')}") >/dev/null 2>&1; (hwclock -w >/dev/null 2>&1 || true); date -u +%s`);
        add('clock', '板卡时钟', 'ok', `原偏差 ${formatSkew(skew)}，已校准为当前时间（无 RTC 电池，重启后仍需联网 NTP 或重跑）`);
      } catch {
        add('clock', '板卡时钟', 'warn', `原偏差 ${formatSkew(skew)}，自动校准失败`, '在板卡上执行 date -s 或配置 NTP 后重跑；时钟不对会被 d-obs 丢弃超过 7 天的样本');
      }
    }
  } else {
    add('clock', '板卡时钟', 'ok', skew === null ? '未取得时钟偏差（跳过）' : `偏差 ${formatSkew(skew)}，在允许范围内`);
  }

  // 8. Node.js >= 22 on the board
  const nodeMajor = /^v(\d+)/.exec(info.node || '') ? Number(/^v(\d+)/.exec(info.node)[1]) : 0;
  if (info.node !== 'missing' && nodeMajor >= NODE_MIN_MAJOR) {
    add('node', '板卡 Node.js', 'ok', `node ${info.node}`);
  } else if (dryRun) {
    add('node', '板卡 Node.js', 'skipped', `未安装 / 版本过低（${info.node}），将离线安装 node v${options.nodeVersion || DEFAULT_NODE_VERSION}`);
  } else {
    const version = options.nodeVersion || DEFAULT_NODE_VERSION;
    const assetName = nodeDownloadName(version, info.arch);
    try {
      const tarball = await downloadNodeTarball(version, assetName, { nodeTarball: options.nodeTarball, fetchImpl, cacheDir: options.cacheDir });
      await scp(host, [tarball.file]);
      // scp keeps the local file name; rename on the board before extracting
      const remoteName = path.basename(tarball.file);
      const out = await run(host, [
        'set -e',
        `install -d -m 0755 /opt/node`,
        `tar -xzf /tmp/${shQuote(remoteName)} -C /opt/node --strip-components=1`,
        `rm -f /tmp/${shQuote(remoteName)}`,
        'ln -sf /opt/node/bin/node /usr/local/bin/node',
        'ln -sf /opt/node/bin/npm /usr/local/bin/npm',
        'ln -sf /opt/node/bin/npx /usr/local/bin/npx',
        'node --version',
      ].join(' && '), { timeoutMs: 90000 });
      add('node', '板卡 Node.js', 'ok', `已安装 node ${String(out).trim().split('\n').pop()}（${tarball.cached ? '本地缓存' : '下载'} ${assetName}）`);
    } catch (error) {
      add('node', '板卡 Node.js', 'fail', `Node 安装失败：${error.message}`, '可手动下载 node-v22.12.0-linux-arm64.tar.xz 用 --node-tarball 指定本地文件后重跑');
      result.finishedAt = new Date().toISOString();
      return result;
    }
  }

  // 9. register the device (or use a pre-provisioned token)
  let deviceToken = '';
  if (tokenFile) {
    try {
      deviceToken = (await readFile(tokenFile, 'utf8')).trim();
      if (!/^[a-f0-9]{64}$/i.test(deviceToken)) throw new Error('token 不是 64 位十六进制');
      add('register', '设备注册', 'ok', `使用预置设备 token（${path.basename(tokenFile)}）`);
    } catch (error) {
      add('register', '设备注册', 'fail', `设备 token 文件无效：${error.message}`);
      result.finishedAt = new Date().toISOString();
      return result;
    }
  } else if (dryRun) {
    add('register', '设备注册', 'skipped', `将在 d-obs 注册设备 ${deviceId} 并签发 64-hex token`);
  } else {
    try {
      const body = await dobsApi(dobs.url, dobs.token, fetchImpl, '/api/ops/observability/devices', {
        method: 'POST', body: { deviceId, displayName: deviceId, model: info.model || 'RDK' },
      });
      deviceToken = String(body.token || '');
      if (body.device && body.device.deviceId) result.deviceId = body.device.deviceId;
      add('register', '设备注册', 'ok', `d-obs 已登记 ${result.deviceId} 并签发设备 token（只写入板端 0600 文件，不显示在输出里）`);
    } catch (error) {
      add('register', '设备注册', 'fail', `注册失败：${error.message}`, '确认 DOBS_URL 是 d-obs 根地址且管理员令牌有效');
      result.finishedAt = new Date().toISOString();
      return result;
    }
  }

  // 10. deploy agent files + env + token, (re)start the systemd unit
  const intervalSeconds = (() => {
    const raw = Number(options.intervalSeconds);
    return Number.isFinite(raw) && raw >= 5 && raw <= 3600 ? Math.round(raw) : DEFAULT_EDGE_INTERVAL_SECONDS;
  })();
  if (dryRun) {
    add('deploy', '部署 edge-agent', 'skipped', `将安装 edge-agent / 埋点助手 / systemd 单元到 ${host}，写入 /etc/default/rdk-edge-agent（采样间隔 ${intervalSeconds}s）与 0600 设备 token，并启动 rdk-edge-agent@${result.deviceId}`);
  } else {
    let tmpDir = null;
    try {
      const bundle = options.bundleDir || EDGE_BUNDLE_DIR;
      tmpDir = await mkdtemp(path.join(tmpdir(), 'rdk-bootstrap-'));
      await copyFile(path.join(bundle, 'edge-agent.mjs'), path.join(tmpDir, 'rdk-edge-agent.mjs'));
      await copyFile(path.join(bundle, 'edge-app-metrics.mjs'), path.join(tmpDir, 'rdk-edge-app-metrics.mjs'));
      await copyFile(path.join(bundle, 'edge-robot-metrics.mjs'), path.join(tmpDir, 'rdk-edge-robot-metrics.mjs'));
      await copyFile(path.join(bundle, 'rdk-edge-agent.service'), path.join(tmpDir, 'rdk-edge-agent.service'));
      await writeFile(path.join(tmpDir, 'rdk-device-token'), `${deviceToken}\n`, { mode: 0o600 });
      await writeFile(path.join(tmpDir, 'rdk-edge-agent.env'), edgeAgentEnv({
        reportUrl: report.url, deviceId: result.deviceId, model: info.model, firmware: options.firmware,
        requireTls: report.url.startsWith('https:'), intervalSeconds: options.intervalSeconds,
      }), { mode: 0o600 });
      await scp(host, ['rdk-edge-agent.mjs', 'rdk-edge-app-metrics.mjs', 'rdk-edge-robot-metrics.mjs', 'rdk-edge-agent.service', 'rdk-device-token', 'rdk-edge-agent.env'].map(name => path.join(tmpDir, name)));
      const out = await run(host, edgeDeployScript({ deviceId: result.deviceId, previousDeviceId }), { timeoutMs: 60000 });
      if (!/edge_unit_active/.test(out)) throw new Error('systemd 单元未进入 active');
      const switched = previousDeviceId && previousDeviceId !== result.deviceId ? `（已停用旧单元 rdk-edge-agent@${previousDeviceId}）` : '';
      add('deploy', '部署 edge-agent', 'ok', `已安装并启动 rdk-edge-agent@${result.deviceId}（采样间隔 ${intervalSeconds}s，秒级环形日志 24h）${switched}`);
    } catch (error) {
      add('deploy', '部署 edge-agent', 'fail', `部署失败：${error.message}`);
      result.finishedAt = new Date().toISOString();
      return result;
    } finally {
      if (tmpDir) { try { await rm(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ } }
    }
  }

  // 11. verify: one-shot smoke on the board + d-obs sees the device online with samples
  if (dryRun) {
    add('verify', '首报验证', 'skipped', '将执行 --once 冒烟，并确认 d-obs 设备 online 且有样本入库');
  } else {
    try {
      const smoke = await run(host, 'set -a; . /etc/default/rdk-edge-agent; set +a; node /opt/d-obs/tools/edge-agent.mjs --once 2>&1', { timeoutMs: 30000 });
      if (!/report=ok/.test(smoke)) throw new Error('冒烟未返回 report=ok：' + String(smoke).trim().split('\n').pop());
      let device = null;
      let samples = [];
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const devices = await dobsApi(dobs.url, dobs.token, fetchImpl, '/api/ops/observability/devices');
        device = (devices.devices || []).find(item => item.deviceId === result.deviceId) || null;
        if (device && device.online) {
          try {
            const data = await dobsApi(dobs.url, dobs.token, fetchImpl, `/api/ops/observability/devices/${encodeURIComponent(result.deviceId)}/samples?minutes=15&points=50`);
            samples = "samples" in data ? (data.samples || []) : [];
          } catch { /* samples are secondary; keep polling */ }
          if (samples.length) break;
        }
        await sleepMs(1500);
      }
      if (!device || !device.online) throw new Error(`d-obs 未看到设备在线（确认板卡能访问 ${report.url}）`);
      const lastSample = samples[samples.length - 1];
      const metricCount = lastSample ? Object.keys(lastSample.metrics || {}).length : 0;
      result.verify = { online: true, agentVersion: device.agentVersion || '', metricCount, samples: samples.length };
      add('verify', '首报验证', 'ok', `d-obs 显示在线，agent ${device.agentVersion || '?'}，最近样本 ${metricCount} 个指标`);
    } catch (error) {
      add('verify', '首报验证', 'fail', error.message, `检查板卡到 ${report.url} 的网络与防火墙后重跑（已有文件与 token 会复用）`);
    }
  }

  // 12. idempotent summary + optional interactive self-check report
  result.ok = !steps.some(step => step.status === 'fail');
  if (options.reportPath && !dryRun) {
    try {
      const snap = await snapshot(host);
      const html = buildOnboardingReportHtml(result, snap);
      await writeFile(options.reportPath, html, 'utf8');
      result.report = { path: path.resolve(options.reportPath), bytes: Buffer.byteLength(html), snapshot: Boolean(snap && snap.ok) };
    } catch (error) {
      add('report', '自检报告', 'warn', `生成自检报告失败：${error.message}`);
      result.ok = !steps.some(step => step.status === 'fail');
    }
  }
  result.finishedAt = new Date().toISOString();
  return result;
}

const HELP = `Edge onboarding helper for RDK boards.
Usage: node scripts/edge-setup.mjs discover [--json]
       node scripts/edge-setup.mjs inspect [--host <ip>] [--json]
       node scripts/edge-setup.mjs snapshot [--host <ip>] [--json] [--out <file>]
       node scripts/edge-setup.mjs plan [--json] [--dobs-url <url>] [--device-id <id>] [--board <ip>]
       node scripts/edge-setup.mjs check [--json] [--host <ip>]
       node scripts/edge-setup.mjs bootstrap [--host <ip>] [--device-id <id>] [--password <board-pw>]
                                            [--dobs-url <url>] [--board-report-url <url>] [--device-token-file <file>]
                                            [--node-tarball <file>] [--interval <5-3600>] [--report <out.html>] [--dry-run] [--json]
discover  find a board attached over USB-C (192.168.128.0/24, SSH port 22).
inspect   SSH into the board and check Node, clock skew, thermal, disk and services.
snapshot  deep bug-hunt snapshot in one SSH round trip: per-zone thermal, cpufreq, PSI,
          BPU, network counters, top processes, dmesg/journal errors, services + findings.
          --out <file> 的 JSON 可直接传给 render-diagnosis.mjs --snapshot 自动并入报告。
plan      print edge-agent / board-agent deployment steps (no execution).
check     probe learning platform, d-obs (DOBS_URL/DOBS_TOKEN from env) and a reachable board.
bootstrap zero-config onboarding: discover board → SSH key → clock → Node → register on d-obs →
          deploy edge-agent → start service → verify heartbeat (add --report for an HTML self-check).`;

async function main(argv = process.argv.slice(2), env = process.env) {
  if (argv.includes('--help') || !argv.length) { process.stdout.write(HELP + '\n'); return argv.length ? 0 : 2; }
  const command = argv[0];
  const json = argv.includes('--json');
  const option = name => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : undefined; };
  if (command === 'discover') {
    const result = await discoverBoards();
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return 0;
  }
  if (command === 'inspect') {
    let host = option('--host');
    if (!host) {
      const found = await discoverBoards();
      host = found.reachable[0] && found.reachable[0].ip;
      if (!host) { process.stderr.write(found.hint + '\n'); return 1; }
    }
    const result = await inspectBoard(host);
    if (json) { process.stdout.write(JSON.stringify(result, null, 2) + '\n'); return result.ok ? 0 : 1; }
    if (!result.ok) { process.stderr.write(`inspect ${host} 失败：${result.detail}\n`); return 1; }
    const lines = [
      `# 板卡检查 ${host}`, '',
      `- 型号：${result.model || '未知'}`,
      `- 系统：${result.os || '未知'} / 内核 ${result.kernel || '?'} / ${result.arch || '?'}`,
      `- Node：${result.node}；Python：${result.python3}`,
      `- 温度：${result.tempC === null ? '未取得' : result.tempC + '°C'}；磁盘：${result.diskPercent === null ? '未取得' : result.diskPercent + '%'}；内存：${result.memTotalMb || '?'} MB`,
      `- 服务：board-agent=${result.services.boardAgent}，edge-agent=${result.services.edgeAgent}${result.services.edgeAgentUnit ? '（' + result.services.edgeAgentUnit + '）' : ''}，telemetry-uploader=${result.services.telemetryUploader}`,
      '', '## 检查项',
      ...result.checks.map(check => `- [${check.status}] ${check.label}：${check.detail}`),
    ];
    if (result.hints.length) lines.push('', '## 建议', ...result.hints.map(hint => `- ${hint}`));
    process.stdout.write(lines.join('\n') + '\n');
    return result.warnings ? 0 : 0;
  }
  if (command === 'snapshot') {
    let host = option('--host');
    if (!host) {
      const found = await discoverBoards();
      host = found.reachable[0] && found.reachable[0].ip;
      if (!host) { process.stderr.write(found.hint + '\n'); return 1; }
    }
    const result = await snapshotBoard(host);
    const outFile = option('--out');
    if (outFile && result.ok) await writeFile(outFile, JSON.stringify(result, null, 2) + '\n', 'utf8');
    if (json) { process.stdout.write(JSON.stringify(result, null, 2) + '\n'); return result.ok ? 0 : 1; }
    if (!result.ok) { process.stderr.write(`snapshot ${host} 失败：${result.detail}\n`); return 1; }
    const lines = [
      `# 板卡快照 ${host}（${result.latencyMs} ms，单次 SSH）`, '',
      `- 型号：${result.model || '未知'}；${result.os || '未知'} / ${result.kernel || '?'} / ${result.arch || '?'}`,
      `- CPU：${result.cpu.cores ?? '?'} 核 @ ${result.cpu.freqMhz ?? '?'}/${result.cpu.freqMaxMhz ?? '?'} MHz（${result.cpu.governor || '?'}）；load ${result.cpu.load1 ?? '?'} / ${result.cpu.load5 ?? '?'} / ${result.cpu.load15 ?? '?'}`,
      `- 内存：${result.memory.usedPercent ?? '?'}%（${result.memory.availableMb ?? '?'} / ${result.memory.totalMb ?? '?'} MB）；磁盘 ${result.disk.percent ?? '?'}%（剩 ${result.disk.availGb ?? '?'} GB）`,
      `- 温度：${result.thermal.zones.map(zone => `${zone.type} ${zone.celsius}°C`).join(' · ') || '未取得'}`,
      `- 末段进程：${result.topProcesses.slice(0, 3).map(item => `${item.command} ${item.cpuPercent}%`).join('，') || '未取得'}`,
      `- 内核日志：匹配 ${result.kernel.dmesgMatchCount ?? '?'} 条；journal 错误 ${result.kernel.journalErrorCount ?? '?'} 条`,
    ];
    if (outFile) lines.push('', `完整 JSON 已写入 ${outFile}`);
    lines.push('', '## Findings');
    for (const finding of result.findings) lines.push(`- [${finding.status}] ${finding.label}：${finding.detail}`);
    process.stdout.write(lines.join('\n') + '\n');
    return 0;
  }
  if (command === 'plan') {
    const plan = buildPlan({ dobsUrl: option('--dobs-url'), deviceId: option('--device-id'), board: option('--board') });
    if (json) { process.stdout.write(JSON.stringify(plan, null, 2) + '\n'); return 0; }
    const lines = ['# RDK 板端接入计划', '', '## 前置条件', ...plan.prerequisites.map(item => `- ${item}`), '', '## 发现板卡'];
    for (const step of plan.discover.steps) lines.push(`- ${step}`);
    lines.push('', '## edge-agent（d-obs 设备心跳）', `最省事（零参数）：${plan.edgeAgent.zeroConfig}`, `说明：${plan.edgeAgent.zeroConfigNote}`, `手动一键：${plan.edgeAgent.quickstart}`, `注意：${plan.edgeAgent.quickstartNote}`, '');
    for (const [index, step] of plan.edgeAgent.steps.entries()) lines.push(`${index + 1}. ${step}`);
    lines.push(`冒烟：${plan.edgeAgent.smoke}`, `验证：${plan.edgeAgent.verify}`, `离线缓冲：${plan.edgeAgent.outbox}`, '', '## board-agent（学习平台板端代理）');
    for (const [index, step] of plan.boardAgent.steps.entries()) lines.push(`${index + 1}. ${step}`);
    lines.push('', '## RDK 日志调查（d-obs）', `- ${plan.rdkLogs.requirement}`, '', '## 验证');
    for (const item of plan.verify) lines.push(`- ${item}`);
    process.stdout.write(lines.join('\n') + '\n');
    return 0;
  }
  if (command === 'check') {
    const result = await runCheck(env, fetch, { host: option('--host') });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return 0;
  }
  if (command === 'bootstrap') {
    const result = await bootstrapBoard({
      host: option('--host'),
      deviceId: option('--device-id'),
      password: option('--password'),
      boardReportUrl: option('--board-report-url'),
      deviceTokenFile: option('--device-token-file'),
      nodeTarball: option('--node-tarball'),
      nodeVersion: option('--node-version'),
      intervalSeconds: option('--interval'),
      reportPath: option('--report'),
      dryRun: argv.includes('--dry-run'),
      env,
    });
    if (json) {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      return result.ok ? 0 : 1;
    }
    process.stdout.write(formatBootstrapSummary(result) + '\n');
    return result.ok ? 0 : 1;
  }
  process.stderr.write(HELP + '\n');
  return 2;
}

export function formatBootstrapSummary(result) {
  const mark = { ok: '[ok]', warn: '[!]', fail: '[x]', skipped: '[-]' };
  const lines = [
    `# RDK 板卡一键接入${result.dryRun ? '（dry-run，不改动板卡与 d-obs）' : ''}`,
    '',
  ];
  if (result.deviceId || result.host) {
    lines.push(`- 板卡：${result.host || '?'}${result.deviceId ? ` · 设备 ID ${result.deviceId}` : ''}${result.board && result.board.model ? ` · ${result.board.model}` : ''}`);
  }
  if (result.dobsUrl) lines.push(`- d-obs：${result.dobsUrl}`);
  lines.push('', '## 步骤');
  for (const step of result.steps) {
    lines.push(`${mark[step.status] || '[-]'} ${step.title}：${step.detail}`);
    if (step.hint) lines.push(`     ↳ ${step.hint}`);
  }
  if (result.verify) {
    lines.push('', `## 验证结果`, `- 设备在线：${result.verify.online ? '是' : '否'}；agent ${result.verify.agentVersion || '?'}；最近样本 ${result.verify.metricCount} 个指标`);
  }
  if (result.report) lines.push('', `自检报告：${result.report.path}（${result.report.bytes} 字节${result.report.snapshot ? '，已合并板卡快照' : ''}）`);
  if (result.dryRun) lines.push('', '确认无误后去掉 --dry-run 正式执行（每一步幂等，可重复运行）。');
  else if (!result.ok) lines.push('', '修复上面的失败项后直接重跑同一条命令即可（已完成的步骤会复用，不会重复安装或丢失设备身份）。');
  return lines.join('\n');
}

export { probeDobs, probePlatform };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code ?? 0; }).catch(error => { process.stderr.write(`[rdk-platform] ${error.message}\n`); process.exitCode = 1; });
}
