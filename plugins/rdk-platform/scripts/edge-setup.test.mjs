import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createServer } from 'node:http';
import { chmod, mkdtemp, mkdir, readFile, stat, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { boardReportUrl, bootstrapBoard, buildOnboardingReportHtml, buildPlan, defaultDeviceId, discoverBoards, dobsBaseFrom, edgeAgentEnv, edgeDeployScript, ensureBoardSsh, formatBootstrapSummary, inspectBoard, nodeDownloadName, parseInspectOutput, parseSnapshotOutput, probeDobs, publicKeyInstallScript, resolveDobsAdmin, runCheck, snapshotBoard, usbBoardCandidates } from './edge-setup.mjs';

const dirs = [];
after(async () => { await Promise.all(dirs.map(dir => rm(dir, { recursive: true, force: true }))); });

async function tempDir(prefix = 'rdk-edge-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function fakePlatform(root) {
  await mkdir(path.join(root, 'services', 'duck-lab-mcp'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: '@d-robotics/robot-learning-platform', version: '9.9.9', engines: { node: '>=22.0.0' } }));
  await writeFile(path.join(root, 'services', 'duck-lab-mcp', 'server.ts'), '// fixture\n');
  await mkdir(path.join(root, 'node_modules', 'tsx'), { recursive: true });
  await writeFile(path.join(root, 'node_modules', 'tsx', 'esm.js'), 'module.exports = {};\n');
  await mkdir(path.join(root, 'node_modules', 'rdk-docs-mcp', 'dist'), { recursive: true });
  await writeFile(path.join(root, 'node_modules', 'rdk-docs-mcp', 'dist', 'service.js'), 'module.exports = {};\n');
}

async function listen(handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: 'http://127.0.0.1:' + server.address().port };
}

test('buildPlan covers edge-agent, board-agent and rdk-logs without secrets', () => {
  const plan = buildPlan({ dobsRepo: '/srv/d-obs', platformRepo: '/srv/rlp', dobsUrl: 'https://obs.example.com', deviceId: 'x5-lab-02' });
  assert.equal(plan.ok, true);
  const text = JSON.stringify(plan);
  assert.match(text, /\/srv\/d-obs\/tools\/edge-agent\.mjs/);
  assert.match(text, /\/srv\/rlp\/scripts\/install-x5-board-agent\.sh/);
  assert.match(text, /rdk-edge-agent@x5-lab-02/);
  assert.match(text, /rdk-logs\/capabilities/);
  assert.doesNotMatch(text, /token"\s*:\s*"[a-f0-9]{32,}/i);
});

test('probeDobs reports connected device count through the read-only contract', async () => {
  const calls = [];
  const { server, origin } = await listen(async (req, res) => {
    calls.push({ url: req.url, method: req.method, auth: req.headers['x-admin-token'], ro: req.headers['x-rdk-ops-read-only'] });
    res.setHeader('content-type', 'application/json');
    if (req.headers['x-admin-token'] !== 'fixture-token-value') { res.statusCode = 403; res.end('{}'); return; }
    if (req.url === '/api/ops/observability/assistant/capabilities') {
      res.end(JSON.stringify({ ok: true, readOnlyExecutionSupported: true, operations: [{ id: 'GET /api/ops/observability/devices', mutating: false }, { id: 'GET /api/ops/observability/overview', mutating: false }] }));
      return;
    }
    if (req.url === '/api/ops/mcp' && req.method === 'POST') {
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { devices: [{ id: 'x5-1' }, { id: 'x5-2' }] } }) }] } }));
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
  try {
    const env = { DOBS_URL: origin, DOBS_TOKEN: 'fixture-token-value', DOBS_AUTH_TYPE: 'admin', DOBS_TENANT: '' };
    const result = await probeDobs(env);
    assert.equal(result.connected, true);
    assert.equal(result.devicesSupported, true);
    assert.equal(result.deviceCount, 2);
    assert.equal(result.operationCount, 2);
    assert.equal(calls.every(call => call.auth === 'fixture-token-value' && call.ro === '1'), true);
    assert.doesNotMatch(JSON.stringify(result), /fixture-token-value/);

    const wrong = await probeDobs({ ...env, DOBS_TOKEN: 'wrong' });
    assert.equal(wrong.connected, false);
    assert.equal(wrong.error, 'dobs_http_403');
    assert.equal((await probeDobs({})).configured, false);
    assert.equal((await probeDobs({ DOBS_URL: 'http://example.com', DOBS_TOKEN: 't' })).error, 'dobs_url_invalid');
  } finally { server.close(); }
});

test('runCheck combines platform health and d-obs status with actionable hints', async () => {
  const home = await tempDir();
  const root = path.join(home, 'robot-learning');
  await fakePlatform(root);
  const configDir = path.join(home, '.config', 'rdk-platform');
  await mkdir(configDir, { recursive: true });
  await writeFile(path.join(configDir, 'learning.json'), JSON.stringify({ root }), { mode: 0o600 });

  const { server, origin } = await listen(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/healthz') {
      res.end(JSON.stringify({ ok: true, ready: true, boardAgent: { configured: true, ready: true }, dobs: { enabled: true, healthy: true } }));
      return;
    }
    if (req.url === '/api/ops/observability/assistant/capabilities') {
      res.end(JSON.stringify({ ok: true, readOnlyExecutionSupported: true, operations: [{ id: 'GET /api/ops/observability/devices', mutating: false }] }));
      return;
    }
    if (req.url === '/api/ops/mcp') {
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { devices: [] } }) }] } }));
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
  try {
    const env = { ...process.env, HOME: home, RDK_RLP_CONFIG: path.join(configDir, 'learning.json'), RDK_ROBOT_LEARNING_PLATFORM_ROOT: root, DOBS_URL: origin, DOBS_TOKEN: 'fixture-token-value', DOBS_AUTH_TYPE: 'admin', DOBS_TENANT: '' };
    const result = await runCheck(env, fetch, { discover: async () => ({ candidates: [], reachable: [] }) });
    assert.equal(result.ok, true);
    assert.equal(result.platform.health.ok, true);
    assert.equal(result.platform.health.boardAgentConfigured, true);
    assert.equal(result.dobs.connected, true);
    assert.equal(result.dobs.deviceCount, 0);
    assert.equal(result.board, null);
    assert.equal(result.hints.some(hint => /edgeAgent/.test(hint)), true);
  } finally { server.close(); }
});

test('usbBoardCandidates only offers board addresses on the RDK USB gadget subnet', () => {
  const interfaces = {
    en10: [{ family: 'IPv4', address: '192.168.128.100', internal: false }],
    en1: [{ family: 'IPv4', address: '10.112.12.103', internal: false }],
    lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
  };
  const candidates = usbBoardCandidates(interfaces);
  assert.deepEqual(candidates.map(item => item.ip), ['192.168.128.10', '192.168.128.2', '192.168.128.3']);
  assert.equal(candidates.every(item => item.interface === 'en10' && item.localAddress === '192.168.128.100'), true);
  assert.deepEqual(usbBoardCandidates({ en1: interfaces.en1 }), []);
});

test('discoverBoards probes SSH and reports the reachable board', async () => {
  const interfaces = { en10: [{ family: 'IPv4', address: '192.168.128.100', internal: false }] };
  const probed = [];
  const found = await discoverBoards(interfaces, async (host, port) => { probed.push(`${host}:${port}`); return host === '192.168.128.10'; });
  assert.equal(found.reachable.length, 1);
  assert.equal(found.reachable[0].ip, '192.168.128.10');
  assert.equal(probed.includes('192.168.128.10:22'), true);
  assert.match(found.hint, /inspect --host 192\.168\.128\.10/);

  const none = await discoverBoards(interfaces, async () => false);
  assert.equal(none.reachable.length, 0);
  assert.match(none.hint, /未发现 USB 直连板卡/);
});

const BROKEN_BOARD = [
  'model=D-Robotics RDK X5 V1.0', 'hostname=ubuntu', 'os=Ubuntu 22.04.5 LTS', 'kernel=6.1.83', 'arch=aarch64',
  'clock=946684800', 'node=missing', 'python3=Python 3.10.12', 'temp_mc=58700', 'disk_percent=85',
  'disk_free_mb=4465', 'mem_total_mb=3062', 'board_agent=active', 'edge_agent_unit=', 'edge_agent=inactive',
  'telemetry_uploader=inactive', 'ntp_synced=no', 'ntp_service=inactive', 'token_mode=missing',
].join('\n');

test('parseInspectOutput flags missing Node, clock rollback, no NTP and a full root partition', () => {
  const now = Date.UTC(2026, 11, 22, 8, 0, 0);
  const result = parseInspectOutput(BROKEN_BOARD, now);
  assert.equal(result.model, 'D-Robotics RDK X5 V1.0');
  assert.equal(result.node, 'missing');
  assert.equal(result.tempC, 58.7);
  assert.equal(result.diskPercent, 85);
  assert.equal(result.services.ntpSynced, 'no');
  assert.equal(result.clockSkewSeconds, Math.round(946684800 - now / 1000));
  const byId = Object.fromEntries(result.checks.map(check => [check.id, check.status]));
  assert.equal(byId.node, 'warn');
  assert.equal(byId.clock, 'warn');
  assert.equal(byId.ntp, 'warn');
  assert.equal(byId['edge-agent'], 'warn');
  assert.equal(byId['board-agent'], 'ok');
  assert.equal(byId.disk, 'warn');
  assert.equal(byId.temp, 'ok');
  assert.equal(result.hints.some(hint => /Node >= 22/.test(hint)), true);
  assert.equal(result.hints.some(hint => /时钟偏差过大/.test(hint)), true);
  assert.equal(result.hints.some(hint => /未同步 NTP/.test(hint)), true);
  assert.equal(result.hints.some(hint => /根分区已用 85%/.test(hint)), true);
});

const HEALTHY_BOARD = [
  'model=D-Robotics RDK X5 V1.0', 'hostname=ubuntu', 'os=Ubuntu 22.04.5 LTS', 'kernel=6.1.83', 'arch=aarch64',
  'clock=1797926800', 'node=v22.12.0', 'python3=Python 3.10.12', 'temp_mc=59000', 'disk_percent=42',
  'disk_free_mb=12000', 'mem_total_mb=3062', 'board_agent=active', 'edge_agent_unit=rdk-edge-agent@rdk-x5-01.service',
  'edge_agent=active', 'telemetry_uploader=inactive', 'ntp_synced=yes', 'ntp_service=active', 'token_mode=600',
].join('\n');

test('parseInspectOutput reports a healthy board with zero warnings', () => {
  const result = parseInspectOutput(HEALTHY_BOARD, 1797926800 * 1000);
  assert.equal(result.node, 'v22.12.0');
  assert.equal(result.clockSkewSeconds, 0);
  assert.equal(result.warnings, 0);
  assert.deepEqual(result.hints, []);
  assert.equal(result.services.edgeAgentUnit, 'rdk-edge-agent@rdk-x5-01.service');
});

test('inspectBoard runs the remote script through SSH and maps failures', async () => {
  let seen = null;
  const result = await inspectBoard('192.168.128.10', { runner: async (host, command) => { seen = { host, command }; return HEALTHY_BOARD; }, nowMs: 1797926800 * 1000 });
  assert.equal(result.ok, true);
  assert.equal(seen.host, '192.168.128.10');
  assert.match(seen.command, /base64 -d \| sh/);
  assert.equal(result.services.edgeAgent, 'active');

  const failed = await inspectBoard('192.168.128.10', { runner: async () => { throw new Error('connect timeout'); } });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'ssh_failed');
});

test('runCheck surfaces board warnings through the board probe', async () => {
  const home = await tempDir();
  const root = path.join(home, 'robot-learning');
  await fakePlatform(root);
  const configDir = path.join(home, '.config', 'rdk-platform');
  await mkdir(configDir, { recursive: true });
  await writeFile(path.join(configDir, 'learning.json'), JSON.stringify({ root }), { mode: 0o600 });
  const { server, origin } = await listen(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/healthz') { res.end(JSON.stringify({ ok: true, ready: true, boardAgent: { configured: true, ready: true } })); return; }
    if (req.url === '/api/ops/observability/assistant/capabilities') { res.end(JSON.stringify({ ok: true, operations: [{ id: 'GET /api/ops/observability/devices', mutating: false }] })); return; }
    if (req.url === '/api/ops/mcp') { res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { devices: [{ deviceId: 'rdk-x5-01' }] } }) }] } })); return; }
    res.statusCode = 404; res.end('{}');
  });
  try {
    const env = { ...process.env, HOME: home, RDK_RLP_CONFIG: path.join(configDir, 'learning.json'), RDK_ROBOT_LEARNING_PLATFORM_ROOT: root, DOBS_URL: origin, DOBS_TOKEN: 'fixture-token-value', DOBS_AUTH_TYPE: 'admin', DOBS_TENANT: '' };
    const result = await runCheck(env, fetch, {
      discover: async () => ({ candidates: [], reachable: [{ ip: '192.168.128.10' }] }),
      inspect: async host => ({ ok: true, host, ...parseInspectOutput(BROKEN_BOARD, Date.UTC(2026, 11, 22, 8, 0, 0)) }),
      nowMs: Date.UTC(2026, 11, 22, 8, 0, 0),
    });
    assert.equal(result.board.ok, true);
    assert.equal(result.board.host, '192.168.128.10');
    assert.equal(result.dobs.deviceCount, 1);
    assert.equal(result.hints.some(hint => /Node >= 22/.test(hint)), true);
    assert.equal(result.hints.some(hint => /edgeAgent/.test(hint) && /心跳/.test(hint)), false);
  } finally { server.close(); }
});


const SNAPSHOT_FIXTURE = [
  'model=D-Robotics RDK X5 V1.0', 'hostname=ubuntu', 'os=Ubuntu 22.04.5 LTS', 'kernel=6.1.83', 'arch=aarch64',
  'clock=1797926800', 'uptime_s=69751.57', 'node=v22.12.0', 'python3=Python 3.10.12', 'cores=8',
  'governor=schedutil', 'freq_khz=1500000', 'freq_max_khz=1500000', 'load=2.29 2.38 2.17 3/460 1336758',
  'mem_total_kb=3135896', 'mem_avail_kb=2318092', 'swap_total_kb=0', 'swap_free_kb=0',
  'disk=30327140 24507116 4471912 85%', 'inode_percent=14', 'oom_kill=1',
  'zone=thermal-ddr 67130', 'zone=thermal-cpu 66837', 'bpu=bpu0 0',
  'iface=lo 100 1 0 0 100 1 0 0', 'iface=usb1 2048 10 1 2 4096 20 0 0',
  'netstate=lo unknown', 'netstate=usb1 up',
  'psi=cpu avg10=12.50 avg60=1.00 avg300=0.50 total=5', 'psi=io avg10=60.00 avg60=1 avg300=1 total=1',
  'proc=301391 57.3 73956 /usr/bin/python3 /userdata/uvc-workshop/vision-uvc-camera.py --config /userdata/uvc-workshop/uvc-camera.json',
  'dmesg_match_count=2', 'dmesg=[Tue Dec 22] uvcvideo: Failed to resubmit video URB (-19)', 'dmesg=[Tue Dec 22] usb 1-1.2: reset high-speed USB device',
  'journal_error_count=3', 'journal=2026-12-23T11:24:52+0800 ubuntu ntpd[1021]: error resolving pool ntp.ubuntu.com: Temporary failure in name resolution (-3)',
  'unit=rdk-board-agent.service active running', 'unit=rdk-camera-workshop.service inactive dead',
  'svc=rdk-board-agent active', 'svc=rdk-board-telemetry-uploader inactive', 'svc=systemd-timesyncd inactive',
  'edge_agent_unit=rdk-edge-agent@rdk-x5-01.service', 'edge_agent=active', 'ntp_synced=no', 'token_mode=600',
].join('\n');

test('parseSnapshotOutput groups deep telemetry and turns it into findings', () => {
  const snap = parseSnapshotOutput(SNAPSHOT_FIXTURE, 1797926800 * 1000);
  assert.equal(snap.kernel, '6.1.83');
  assert.equal(snap.cpu.cores, 8);
  assert.equal(snap.cpu.freqMhz, 1500);
  assert.equal(snap.cpu.load1, 2.29);
  assert.equal(snap.cpu.processesRunning, 3);
  assert.equal(snap.memory.usedPercent, 26.1);
  assert.equal(snap.memory.swapUsedPercent, null);
  assert.equal(snap.disk.percent, 85);
  assert.equal(snap.disk.availGb, 4.26);
  assert.equal(snap.disk.inodePercent, 14);
  assert.deepEqual(snap.thermal.zones, [{ type: 'thermal-ddr', celsius: 67.1 }, { type: 'thermal-cpu', celsius: 66.8 }]);
  assert.equal(snap.thermal.maxC, 67.1);
  assert.deepEqual(snap.bpu, [{ id: 'bpu0', ratio: 0 }]);
  assert.equal(snap.network.length, 1);
  assert.equal(snap.network[0].name, 'usb1');
  assert.equal(snap.network[0].state, 'up');
  assert.equal(snap.network[0].rxErrors, 1);
  assert.equal(snap.network[0].txDrops, 0);
  assert.deepEqual(snap.pressure, { cpu10: 12.5, io10: 60, memory10: null });
  assert.equal(snap.topProcesses[0].pid, 301391);
  assert.equal(snap.topProcesses[0].rssMb, 72.2);
  assert.match(snap.topProcesses[0].command, /vision-uvc-camera\.py/);
  assert.equal(snap.logs.oomKill, 1);
  assert.equal(snap.logs.dmesg.length, 2);
  assert.equal(snap.logs.journalErrorCount, 3);
  assert.equal(snap.services.boardAgent, 'active');
  assert.equal(snap.services.telemetryUploader, 'inactive');
  assert.equal(snap.services.edgeAgentUnit, 'rdk-edge-agent@rdk-x5-01.service');
  assert.equal(snap.services.units.length, 2);

  const byId = Object.fromEntries(snap.findings.map(finding => [finding.id, finding]));
  assert.equal(byId.node.status, 'ok');
  assert.equal(byId.clock.status, 'ok');
  assert.equal(byId.ntp.status, 'warn');
  assert.equal(byId.disk.status, 'warn');
  assert.equal(byId.oom.status, 'danger');
  assert.equal(byId.dmesg.status, 'warn');
  assert.equal(byId.journal.status, 'warn');
  assert.match(byId.journal.detail, /NTP 时间同步失败/);
  assert.equal(byId.process.status, 'warn');
  assert.match(byId.process.detail, /vision-uvc-camera\.py/);
  assert.equal(byId.pressure.status, 'warn');
  assert.equal(byId.network.status, 'warn');
  assert.equal(snap.warnings, snap.findings.filter(item => item.status === 'warn' || item.status === 'danger').length);
});

test('parseSnapshotOutput surfaces reboot, watchdog, coredump and kernel-oops reliability evidence', () => {
  const snap = parseSnapshotOutput([
    'model=D-Robotics RDK X5 V1.0',
    'uptime_s=1200',
    'cores=8',
    'load=1.00 1.00 1.00 2/100 1234',
    'mem_total_kb=8192000',
    'mem_avail_kb=4096000',
    'disk=29000000 24000000 4300000 85%',
    'dmesg_match_count=3',
    'oops_count=1',
    'journal_error_count=0',
    'edge_agent=active',
    'edge_agent_unit=rdk-edge-agent@rdk-x5-01.service',
    'edge_restarts=4',
    'boot_id=1a2b3c4d',
    'systemd_state=degraded',
    'watchdog=/dev/watchdog0',
    'coredumps=2',
    'end=1',
  ].join('\n'), 1797926800 * 1000);
  assert.equal(snap.reliability.bootId, '1a2b3c4d');
  assert.equal(snap.reliability.systemdState, 'degraded');
  assert.equal(snap.reliability.watchdog, '/dev/watchdog0');
  assert.equal(snap.reliability.coredumps, 2);
  assert.equal(snap.reliability.oopsCount, 1);
  assert.equal(snap.reliability.edgeRestarts, 4);
  const byId = Object.fromEntries(snap.findings.map(finding => [finding.id, finding]));
  assert.equal(byId['kernel-oops'].status, 'danger');
  assert.equal(byId.coredumps.status, 'warn');
  assert.equal(byId['systemd-state'].status, 'warn');
  assert.equal(byId.watchdog.status, 'ok');
  assert.equal(byId['edge-restarts'].status, 'warn');
});

test('snapshotBoard reports latency and maps SSH failure', async () => {
  let seen = null;
  const ok = await snapshotBoard('192.168.128.10', {
    runner: async (host, command) => { seen = { host, command }; return SNAPSHOT_FIXTURE; },
    nowMs: 1797926800 * 1000,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.host, '192.168.128.10');
  assert.match(seen.command, /base64 -d \| bash/);
  assert.equal(typeof ok.latencyMs, 'number');
  assert.ok(ok.latencyMs >= 0);
  assert.equal(ok.warnings, ok.findings.filter(item => item.status !== 'ok').length);

  const failed = await snapshotBoard('192.168.128.10', { runner: async () => { throw new Error('connect timeout'); } });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'ssh_failed');
});

// ---------------------------------------------------------------------------
// bootstrap (one-command onboarding)
// ---------------------------------------------------------------------------

function inspectFixture(overrides = {}) {
  return {
    ok: true, host: '192.168.128.10', model: 'D-Robotics RDK X5 V1.0', hostname: 'ubuntu',
    os: 'Ubuntu 22.04.5 LTS', kernel: '6.1.83', arch: 'aarch64', node: 'v22.12.0', python3: 'Python 3.10.12',
    clockSkewSeconds: 2, tempC: 55, diskPercent: 40, diskFreeMb: 30000, memTotalMb: 7900,
    services: { boardAgent: 'inactive', edgeAgent: 'inactive', edgeAgentUnit: '', edgeDeviceId: '', telemetryUploader: 'inactive', ntpSynced: 'no', ntpService: 'active' },
    checks: [], warnings: 0, hints: [],
    ...overrides,
  };
}

function onboardingHarness(overrides = {}) {
  const calls = { run: [], scp: [], fetch: [], discover: 0, inspect: 0, snapshot: 0 };
  const posted = [];
  const state = { online: true, samples: [{ ts: Date.now(), metrics: { cpu_percent: 12, mem_percent: 34, temp_c: 55 } }] };
  const fetchImpl = async (url, init = {}) => {
    calls.fetch.push({ url, method: init.method || 'GET', body: init.body });
    const u = new URL(url);
    let body = { ok: true };
    if (u.pathname.endsWith('/api/ops/observability/devices') && init.method === 'POST') {
      const input = JSON.parse(init.body);
      posted.push(input);
      body = { ok: true, token: 'a'.repeat(64), device: { deviceId: input.deviceId } };
    } else if (u.pathname.endsWith('/api/ops/observability/devices')) {
      body = { ok: true, devices: [{ deviceId: posted[0]?.deviceId || 'rdk-x5-10', online: state.online, agentVersion: '1.3.0' }] };
    } else if (u.pathname.includes('/samples')) {
      body = { ok: true, samples: state.samples };
    }
    return { ok: true, status: 200, async json() { return body; } };
  };
  const harness = {
    calls, state, posted, fetchImpl,
    options: {
      env: {},
      discover: async () => { calls.discover += 1; return { reachable: [{ ip: '192.168.128.10' }], hint: '' }; },
      inspect: async () => { calls.inspect += 1; return inspectFixture(); },
      snapshot: async () => { calls.snapshot += 1; return { ok: false }; },
      loadDobs: async () => ({ ok: true, url: 'http://127.0.0.1:47110', token: 'admin-token', source: 'env' }),
      interfaces: { en5: [{ family: 'IPv4', address: '192.168.128.100', internal: false }] },
      fetchImpl,
      run: async (host, command) => {
        calls.run.push({ host, command });
        if (/edge_unit_active/.test(command)) return 'edge_unit_active\n';
        if (/edge-agent\.mjs --once/.test(command)) return '[edge-agent] dev=rdk-x5-10 samples=1 report=ok status=202 outbox=0\n';
        return '';
      },
      scp: async (host, files) => { calls.scp.push({ host, files }); },
    },
  };
  harness.options = { ...harness.options, ...overrides };
  return harness;
}

test('bootstrap onboards a fresh X5 end-to-end with mocked transport', async () => {
  const dir = await tempDir('rdk-boot-');
  const reportPath = path.join(dir, 'onboarding.html');
  const h = onboardingHarness({ reportPath });
  const result = await bootstrapBoard(h.options);

  assert.equal(result.ok, true);
  assert.equal(result.host, '192.168.128.10');
  assert.equal(result.deviceId, 'rdk-x5-10');
  assert.deepEqual(result.steps.map(step => step.status), result.steps.map(() => 'ok'));
  assert.equal(result.verify.online, true);
  assert.equal(result.verify.metricCount, 3);
  assert.equal(result.verify.agentVersion, '1.3.0');
  // loopback d-obs URL is translated to the USB-C subnet address for the board
  assert.equal(result.steps.find(step => step.id === 'report-url').detail.startsWith('http://192.168.128.100:47110'), true);
  // device registered on d-obs with the derived id, token never echoed in step detail
  assert.deepEqual(h.posted, [{ deviceId: 'rdk-x5-10', displayName: 'rdk-x5-10', model: 'D-Robotics RDK X5 V1.0' }]);
  assert.ok(!JSON.stringify(result).includes('a'.repeat(64)));
  // 6 files shipped to the board and deploy script restarts the right unit
  assert.equal(h.calls.scp.length, 1);
  assert.equal(h.calls.scp[0].files.length, 6);
  const deploy = h.calls.run.find(call => /edge_unit_active/.test(call.command));
  assert.match(deploy.command, /rdk-edge-agent@rdk-x5-10/);
  assert.match(deploy.command, /chmod|install -m 0600 \/tmp\/rdk-device-token/);
  assert.match(deploy.command, /install -m 0644 \/tmp\/rdk-edge-agent\.service \/etc\/systemd\/system\/rdk-edge-agent@\.service/);
  const smoke = h.calls.run.find(call => /--once/.test(call.command));
  assert.match(smoke.command, /\/opt\/d-obs\/tools\/edge-agent\.mjs --once/);
  // one-click self-check report is an interactive HTML with every onboarding step as evidence
  const html = await readFile(reportPath, 'utf8');
  assert.match(html, /bootstrap:discover/);
  assert.match(html, /bootstrap:verify/);
  assert.match(html, /设备注册/);
  assert.equal(result.report.bytes, Buffer.byteLength(html));
});

test('bootstrap reuses existing device id and stops the previous unit on id change', async () => {
  const h = onboardingHarness({
    inspect: async () => inspectFixture({ services: { ...inspectFixture().services, edgeAgent: 'active', edgeAgentUnit: 'rdk-edge-agent@old-id.service', edgeDeviceId: 'old-id' } }),
    discover: async () => ({ reachable: [{ ip: '192.168.128.10' }] }),
  });
  const reuse = await bootstrapBoard(h.options);
  assert.equal(reuse.ok, true);
  assert.equal(reuse.deviceId, 'old-id');
  assert.ok(reuse.steps.find(step => step.id === 'device-id').detail.includes('沿用'));

  const h2 = onboardingHarness({
    deviceId: 'new-id',
    inspect: async () => inspectFixture({ services: { ...inspectFixture().services, edgeAgent: 'active', edgeAgentUnit: 'rdk-edge-agent@old-id.service', edgeDeviceId: 'old-id' } }),
  });
  const changed = await bootstrapBoard(h2.options);
  assert.equal(changed.ok, true);
  assert.equal(changed.deviceId, 'new-id');
  const deploy = h2.calls.run.find(call => /edge_unit_active/.test(call.command));
  assert.match(deploy.command, /systemctl disable --now 'rdk-edge-agent@old-id'/);
  assert.match(changed.steps.find(step => step.id === 'deploy').detail, /已停用旧单元 rdk-edge-agent@old-id/);
});

test('bootstrap dry-run only reads: no register, no scp, no service changes', async () => {
  const h = onboardingHarness({
    dryRun: true,
    inspect: async () => inspectFixture({ node: 'missing', clockSkewSeconds: -86400 * 365 * 2 }),
  });
  const result = await bootstrapBoard(h.options);
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.equal(h.calls.fetch.length, 0);
  assert.equal(h.calls.scp.length, 0);
  assert.ok(h.calls.run.every(call => call.command === 'true'));
  const byId = Object.fromEntries(result.steps.map(step => [step.id, step]));
  assert.equal(byId.clock.status, 'skipped');
  assert.match(byId.clock.detail, /将自动校准/);
  assert.equal(byId.node.status, 'skipped');
  assert.match(byId.node.detail, /离线安装 node v22\.12\.0/);
  assert.equal(byId.register.status, 'skipped');
  assert.equal(byId.deploy.status, 'skipped');
  assert.equal(byId.verify.status, 'skipped');
});

test('bootstrap fails fast with actionable hints for missing credentials and SSH auth', async () => {
  const noCreds = onboardingHarness({ loadDobs: async () => ({ ok: false, error: 'dobs_admin_not_configured', hint: '授权 d-obs 连接器' }) });
  const r1 = await bootstrapBoard(noCreds.options);
  assert.equal(r1.ok, false);
  assert.equal(r1.steps.find(step => step.id === 'dobs').status, 'fail');
  assert.ok(r1.hints.includes('授权 d-obs 连接器'));

  const noSsh = onboardingHarness({ run: async () => { throw Object.assign(new Error('ssh failed'), { code: 255 }); } });
  const r2 = await bootstrapBoard(noSsh.options);
  assert.equal(r2.ok, false);
  assert.equal(r2.steps.find(step => step.id === 'ssh').status, 'fail');
  assert.match(r2.hints[0], /ssh-copy-id root@192\.168\.128\.10/);

  const badVerify = onboardingHarness({ fetchImpl: async (url, init = {}) => {
    if (String(url).endsWith('/api/ops/observability/devices') && init.method === 'POST') return { ok: true, status: 200, async json() { return { ok: true, token: 'b'.repeat(64), device: { deviceId: 'rdk-x5-10' } }; } };
    return { ok: true, status: 200, async json() { return { ok: true, devices: [] }; } };
  } });
  const r3 = await bootstrapBoard(badVerify.options);
  assert.equal(r3.ok, false);
  assert.equal(r3.steps.find(step => step.id === 'verify').status, 'fail');
  assert.match(r3.hints.at(-1), /板卡到 http:\/\/192\.168\.128\.100:47110/);
});

test('bootstrap installs Node offline when the board has none', async () => {
  const dir = await tempDir('rdk-node-');
  const fakeTarball = path.join(dir, 'node-v22.12.0-linux-arm64.tar.gz');
  await writeFile(fakeTarball, 'fake-node-tarball');
  const h = onboardingHarness({
    nodeTarball: fakeTarball,
    inspect: async () => inspectFixture({ node: 'missing' }),
    run: async (host, command) => {
      h.calls.run.push({ host, command });
      if (/edge_unit_active/.test(command)) return 'edge_unit_active\n';
      if (/edge-agent\.mjs --once/.test(command)) return '[edge-agent] report=ok status=202\n';
      if (/tar -xzf/.test(command)) return 'v22.12.0\n';
      return '';
    },
  });
  const result = await bootstrapBoard(h.options);
  assert.equal(result.ok, true);
  const nodeStep = result.steps.find(step => step.id === 'node');
  assert.equal(nodeStep.status, 'ok');
  assert.match(nodeStep.detail, /已安装 node v22\.12\.0/);
  assert.ok(h.calls.scp[0].files.includes(fakeTarball));
  const install = h.calls.run.find(call => /tar -xzf/.test(call.command));
  assert.match(install.command, /node-v22\.12\.0-linux-arm64\.tar\.gz/);
  assert.match(install.command, /ln -sf \/opt\/node\/bin\/node \/usr\/local\/bin\/node/);
});

test('resolveDobsAdmin reads env first, then 0600 local configs, and rejects non-admin or loose files', async () => {
  const dir = await tempDir('rdk-dobs-');
  const fromEnv = await resolveDobsAdmin({ DOBS_URL: 'http://127.0.0.1:47110/ops-observability', DOBS_TOKEN: 'env-token' });
  assert.deepEqual(fromEnv, { ok: true, url: 'http://127.0.0.1:47110', token: 'env-token', source: 'env' });

  const tenantEnv = await resolveDobsAdmin({ DOBS_URL: 'http://127.0.0.1:47110', DOBS_TOKEN: 't', DOBS_AUTH_TYPE: 'tenant' });
  assert.equal(tenantEnv.ok, false);
  assert.equal(tenantEnv.error, 'dobs_admin_token_required');

  const cache = path.join(dir, 'dobs.json');
  await writeFile(cache, JSON.stringify({ url: 'http://127.0.0.1:47110', authType: 'admin', token: 'cached-token' }));
  await chmod(cache, 0o644);
  const loose = await resolveDobsAdmin({ RDK_PLATFORM_DOBS_CONFIG: cache });
  assert.equal(loose.ok, false); // 0644 file is ignored on purpose
  await chmod(cache, 0o600);
  const fromCache = await resolveDobsAdmin({ RDK_PLATFORM_DOBS_CONFIG: cache });
  assert.equal(fromCache.ok, true);
  assert.equal(fromCache.token, 'cached-token');
  assert.equal(fromCache.source, cache);

  const legacyDir = path.join(dir, 'legacy');
  await mkdir(legacyDir);
  const credentialFile = path.join(legacyDir, 'token');
  await writeFile(credentialFile, 'legacy-admin-token\n', { mode: 0o600 });
  await chmod(credentialFile, 0o600);
  const legacy = path.join(legacyDir, 'connection.json');
  await writeFile(legacy, JSON.stringify({ url: 'https://obs.example.com/dobs', auth: { type: 'admin', credentialFile } }));
  await chmod(legacy, 0o600);
  const fromLegacy = await resolveDobsAdmin({ RDK_PLATFORM_DOBS_CONFIG: path.join(dir, 'absent.json'), DOBS_AGENT_CONFIG: legacy });
  assert.equal(fromLegacy.ok, true);
  assert.equal(fromLegacy.url, 'https://obs.example.com/dobs');
  assert.equal(fromLegacy.token, 'legacy-admin-token');

  const none = await resolveDobsAdmin({ RDK_PLATFORM_DOBS_CONFIG: path.join(dir, 'absent.json'), DOBS_AGENT_CONFIG: path.join(dir, 'absent2.json') });
  assert.equal(none.ok, false);
  assert.equal(none.error, 'dobs_admin_not_configured');
});

test('boardReportUrl translates loopback to the USB-C subnet and keeps LAN URLs intact', () => {
  const interfaces = {
    en5: [{ family: 'IPv4', address: '192.168.128.100', internal: false }],
    en0: [{ family: 'IPv4', address: '10.0.0.7', internal: false }],
    lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
  };
  const translated = boardReportUrl('http://127.0.0.1:47110', '192.168.128.10', interfaces);
  assert.equal(translated.ok, true);
  assert.equal(translated.url, 'http://192.168.128.100:47110');
  assert.equal(translated.translated, true);

  const lan = boardReportUrl('https://obs.example.com/dobs', '192.168.128.10', interfaces);
  assert.equal(lan.ok, true);
  assert.equal(lan.url, 'https://obs.example.com/dobs');
  assert.equal(lan.translated, false);

  const noIface = boardReportUrl('http://localhost:47110', '192.168.128.10', { lo0: interfaces.lo0 });
  assert.equal(noIface.ok, false);
  assert.match(noIface.hint, /--board-report-url/);

  assert.equal(dobsBaseFrom('http://192.168.1.5:47110/ops-observability/'), 'http://192.168.1.5:47110');
  assert.equal(dobsBaseFrom('ftp://x'), null);
});

test('ensureBoardSsh reuses keyless access, then installs a key once with a password', async () => {
  let calls = 0;
  const already = await ensureBoardSsh('192.168.128.10', { run: async () => { calls += 1; return ''; } });
  assert.deepEqual(already, { ok: true, already: true });
  assert.equal(calls, 1);

  const passwordRequired = await ensureBoardSsh('192.168.128.10', {
    run: async () => { throw new Error('Permission denied (publickey)'); },
    env: {},
  });
  assert.equal(passwordRequired.ok, false);
  assert.equal(passwordRequired.error, 'ssh_auth_required');
  assert.match(passwordRequired.hint, /--password/);

  let attempts = 0;
  const installedTogether = [];
  const ok = await ensureBoardSsh('192.168.128.10', {
    run: async () => { attempts += 1; if (attempts === 1) throw new Error('Permission denied'); return ''; },
    password: 'root',
    env: {},
    ensureLocalSshKey: async () => ({ keyPath: '/fake/id_ed25519.pub', created: true }),
    readKey: async () => 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA test@rdk',
    installPublicKey: async (host, key, password, options) => { installedTogether.push({ host, key, password, method: options.method }); return { ok: true, method: 'sshpass' }; },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.already, false);
  assert.equal(ok.inserted, undefined);
  assert.equal(installedTogether.length, 1);
  assert.equal(installedTogether[0].password, 'root');
  assert.match(installedTogether[0].key, /ssh-ed25519/);

  const script = publicKeyInstallScript('ssh-ed25519 AAAA test');
  assert.match(script, /chmod 600 "\$HOME\/\.ssh\/authorized_keys"/);
  assert.match(script, /grep -qF "\$K"/);
});

test('defaultDeviceId, env file and deploy script stay safe and deterministic', () => {
  assert.equal(defaultDeviceId('D-Robotics RDK X5 V1.0', 'ubuntu', '192.168.128.10'), 'rdk-x5-10');
  assert.equal(defaultDeviceId('D-Robotics RDK S100P', 'ubuntu', '192.168.128.10'), 'rdk-s100p-10');
  assert.equal(defaultDeviceId('Custom Board', 'my-robot-01', '10.0.0.9'), 'my-robot-01');
  assert.equal(defaultDeviceId('', '', '10.0.0.9'), 'rdk-board-9');
  assert.equal(nodeDownloadName('22.12.0', 'aarch64'), 'node-v22.12.0-linux-arm64.tar.gz');
  assert.equal(nodeDownloadName('22.12.0', 'x86_64'), 'node-v22.12.0-linux-x64.tar.gz');

  const envText = edgeAgentEnv({ reportUrl: 'https://obs.example.com', deviceId: 'rdk-x5-01', model: "D-Robotics RDK X5 V1.0", firmware: '3.5.0', requireTls: true });
  assert.match(envText, /^RDK_OBS_REPORT_URL='https:\/\/obs\.example\.com'$/m);
  assert.match(envText, /^RDK_DEVICE_ID='rdk-x5-01'$/m);
  assert.match(envText, /^RDK_EDGE_MODEL='D-Robotics RDK X5 V1\.0'$/m);
  assert.match(envText, /^RDK_EDGE_REQUIRE_TLS=1$/m);
  assert.match(envText, /^RDK_EDGE_AGENT_INTERVAL_SECONDS=5$/m);
  assert.match(envText, /^RDK_EDGE_RING_SECONDS=60$/m);
  assert.match(envText, /^RDK_EDGE_RING_DISK_HOURS=24$/m);
  assert.match(envText, /^RDK_EDGE_ROBOT_METRICS_FILE=\/run\/rdk-edge-agent\/robot-metrics\.json$/m);
  assert.match(edgeAgentEnv({ reportUrl: 'http://x', deviceId: 'd1', intervalSeconds: 15 }), /^RDK_EDGE_AGENT_INTERVAL_SECONDS=15$/m);
  assert.match(edgeAgentEnv({ reportUrl: 'http://x', deviceId: 'd1', intervalSeconds: 1 }), /^RDK_EDGE_AGENT_INTERVAL_SECONDS=5$/m);
  assert.ok(!edgeAgentEnv({ reportUrl: 'http://192.168.128.100:47110', deviceId: 'd1', requireTls: false }).includes('REQUIRE_TLS'));

  const script = edgeDeployScript({ deviceId: 'rdk-x5-10', previousDeviceId: 'old-id' });
  assert.match(script, /install -m 0600 \/tmp\/rdk-device-token \/var\/lib\/rdk-edge-agent\/device-token/);
  assert.match(script, /systemctl restart 'rdk-edge-agent@rdk-x5-10'/);
  assert.match(script, /systemctl disable --now 'rdk-edge-agent@old-id'/);
  assert.match(script, /install -m 0755 \/tmp\/rdk-edge-robot-metrics\.mjs/);
  assert.ok(!edgeDeployScript({ deviceId: 'same', previousDeviceId: 'same' }).includes('disable --now'));

  const summary = formatBootstrapSummary({ dryRun: false, ok: true, host: '192.168.128.10', deviceId: 'rdk-x5-01', dobsUrl: 'http://x', steps: [{ id: 'a', title: '发现板卡', status: 'ok', detail: '找到' }], hints: [] });
  assert.match(summary, /\[ok\] 发现板卡：找到/);
});

test('buildOnboardingReportHtml merges board snapshot findings when available', async () => {
  const html = buildOnboardingReportHtml(
    { ok: true, host: '192.168.128.10', deviceId: 'rdk-x5-01', startedAt: '2026-12-23T06:00:00.000Z', steps: [
      { id: 'discover', title: '发现板卡', status: 'ok', detail: 'USB-C 192.168.128.10', at: '2026-12-23T06:00:01.000Z' },
      { id: 'verify', title: '首报验证', status: 'ok', detail: 'online', at: '2026-12-23T06:00:09.000Z' },
    ], hints: [] },
    { ok: true, host: '192.168.128.10', latencyMs: 900, findings: [{ id: 'disk', status: 'warn', label: '根分区容量', detail: '根分区已用 85%' }],
      thermal: { zones: [{ type: 'thermal-cpu', celsius: 70 }], maxC: 70 }, cpu: { cores: 8, load1: 2 }, memory: { usedPercent: 50 }, disk: { percent: 85 }, pressure: null,
      topProcesses: [], logs: { oomKill: 0, dmesgMatchCount: 0, dmesg: [], journalErrorCount: 0, journal: [] }, network: [], services: { boardAgent: 'active', edgeAgent: 'active', tokenMode: '600' } },
  );
  assert.match(html, /bootstrap:verify/);
  assert.match(html, /board-snapshot/);
  assert.match(html, /根分区容量/);
});

test('bundled edge assets stay byte-identical to the d-obs repository sources', async () => {
  const { fileURLToPath } = await import('node:url');
  const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const assets = path.join(pluginRoot, 'assets', 'edge');
  const pairs = [
    ['edge-agent.mjs', path.resolve(pluginRoot, '../../tools/edge-agent.mjs')],
    ['edge-app-metrics.mjs', path.resolve(pluginRoot, '../../tools/edge-app-metrics.mjs')],
    ['edge-robot-metrics.mjs', path.resolve(pluginRoot, '../../tools/edge-robot-metrics.mjs')],
    ['rdk-edge-agent.service', path.resolve(pluginRoot, '../../ops/edge-agent/rdk-edge-agent.service')],
  ];
  for (const [bundled, source] of pairs) {
    let sourceText;
    try { sourceText = await readFile(source, 'utf8'); } catch { continue; } // marketplace copy has no repo next to it
    const bundledText = await readFile(path.join(assets, bundled), 'utf8');
    assert.equal(bundledText, sourceText, `${bundled} 与 ${source} 不一致：请把仓库源文件复制到 plugins/rdk-platform/assets/edge/`);
  }
});
