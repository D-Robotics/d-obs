import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createBoardLauncher } from '../plugins/rdk-vision-workshop/mcp/board-launcher.mjs';
import { packageQuickstart } from './package-vision-quickstart.mjs';
import {
  buildAdapterRecord,
  buildBoardLauncherConfigs,
  buildCameraConnectionConfig,
  buildWorkbenchConfig,
  collectBoardPayloadFiles,
  inspectQuickstartStatus,
  isPidAlive,
  parseArgs,
  resolveRuntimeLayout,
  startLocalWorkbench,
  stopQuickstartRuntime,
  writePrivateFile,
} from './vision-workshop-quickstart.mjs';

test('parseArgs validates subcommands, flags and official image defaults', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.command, 'start');
  assert.equal(defaults.foreground, false);
  assert.equal(defaults.host, '192.168.128.10');
  assert.equal(defaults.user, 'sunrise');
  assert.equal(defaults.csiPort, 'auto');
  assert.equal(defaults.lanes, 'auto');
  assert.equal(defaults.installDir, '/home/sunrise/.rdk-vision-workshop');

  const statusCmd = parseArgs(['status', '--json']);
  assert.equal(statusCmd.command, 'status');
  assert.equal(statusCmd.json, true);

  const stopCmd = parseArgs(['stop']);
  assert.equal(stopCmd.command, 'stop');

  const custom = parseArgs(['start', '--host', '10.0.0.8', '--user', 'root', '--csi-port', '0', '--lanes', '2', '--service-mode', 'user-process', '--foreground']);
  assert.equal(custom.host, '10.0.0.8');
  assert.equal(custom.installDir, '/opt/rdk-vision-workshop');
  assert.equal(custom.csiPort, 0);
  assert.equal(custom.lanes, 2);
  assert.equal(custom.serviceMode, 'user-process');
  assert.equal(custom.foreground, true);

  assert.throws(() => parseArgs(['--csi-port', '1']), /invalid_flag:--csi-port/);
  assert.throws(() => parseArgs(['--lanes', '3']), /invalid_flag:--lanes/);
  assert.throws(() => parseArgs(['--host', 'bad host;rm']), /invalid_flag:--host/);
});

test('buildBoardLauncherConfigs satisfies createBoardLauncher contract', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'qs-launcher-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archiveRoot = path.join(root, 'archives');
  const experimentId = '2dd7c9bf-bcf9-48f0-89bf-14c0b1c747a4';
  const modelSha256 = 'b'.repeat(64);
  const built = buildBoardLauncherConfigs({
    archiveRoot,
    experimentId,
    detectionReceipt: {
      ready: true,
      presetModelSha256: modelSha256,
      boardBridge: '/home/sunrise/.rdk-vision-workshop/x5-station-bridge.py',
      boardConfig: '/home/sunrise/.rdk-vision-workshop/private/board-preset-config.json',
      useSudo: true,
    },
    sshAlias: 'rdk-x5-workshop',
    sshConfigPath: path.join(root, 'ssh_config'),
    sshPort: 22,
    stationBridgeClientPath: path.join(root, 'x5-station-bridge.py'),
    pythonExecutable: process.execPath,
  });
  assert.ok(built);
  assert.equal(built.clientConfig.useSudo, true);
  assert.equal(built.clientConfig.boardPython, '/usr/bin/python3');
  await writePrivateFile(built.presetClientPath, JSON.stringify(built.clientConfig, null, 2) + '\n', 0o600);
  const launcherPath = path.join(root, 'board-launcher.json');
  await writePrivateFile(launcherPath, JSON.stringify(built.launcherConfig, null, 2) + '\n', 0o600);

  const launcher = createBoardLauncher(launcherPath);
  const status = launcher.status({ path: 'B', modelHash: modelSha256, experimentId, available: true });
  assert.equal(status.ready, true);
  assert.equal(status.reason, undefined);
});

test('packaged quickstart bundle runs vision-workshop-local standalone with zero node_modules', { timeout: 30000 }, async t => {
  const tmpRoot = await mkdtemp(path.join(tmpdir(), 'vision-qs-portable-'));
  t.after(() => rm(tmpRoot, { recursive: true, force: true }));

  const outDir = path.join(tmpRoot, 'quickstart-bundle');
  const courseAssetsDir = path.join(tmpRoot, 'course');
  await cp(new URL('./vision-course-preset', import.meta.url), courseAssetsDir, { recursive: true });
  const model = Buffer.from('test-only model bytes');
  const modelSha256 = createHash('sha256').update(model).digest('hex');
  await writeFile(path.join(courseAssetsDir, 'preset-model.bin'), model);
  await writeFile(path.join(courseAssetsDir, 'model-profile.json'), JSON.stringify({ sha256: modelSha256 }));
  await writeFile(path.join(courseAssetsDir, 'course-static.jpg'), Buffer.from('test-only image bytes'));
  const pkg = await packageQuickstart({ outDir, clean: true, courseAssetsDir });
  assert.equal(pkg.schema, 'rdk.vision-workshop-quickstart.v1');
  assert.ok(pkg.bundleBytes > 10000);

  const linkedBundle = path.join(tmpRoot, 'linked-bundle');
  await symlink(outDir, linkedBundle, process.platform === 'win32' ? 'junction' : 'dir');
  const help = spawnSync(process.execPath, [path.join(linkedBundle, 'vision-workshop-quickstart.mjs'), 'start', '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--help/);

  // Verify portable runtime layout & board payload collection inside the standalone directory
  const layout = await resolveRuntimeLayout(outDir);
  assert.equal(layout.mode, 'portable');
  const payloadFiles = await collectBoardPayloadFiles(layout);
  assert.ok(payloadFiles.some(item => item.path === 'vision-x5-board-bootstrap.py'));
  assert.ok(payloadFiles.some(item => item.path === 'vision-x5-camera.py'));
  assert.ok(payloadFiles.some(item => item.path === 'vision-x5-native/Makefile'));
  assert.ok(payloadFiles.some(item => item.path === 'x5-course-detect.py'));
  assert.ok(payloadFiles.some(item => item.path === 'x5-station-bridge.py'));
  assert.equal(pkg.presetCourseAssets?.bundled, true);
  assert.equal(pkg.presetCourseAssets?.modelSha256, modelSha256);
  assert.ok(payloadFiles.some(item => item.path === 'course/preset-model.bin' && item.sha256 === pkg.presetCourseAssets.modelSha256));
  assert.ok(payloadFiles.some(item => item.path === 'course/model-profile.json'));
  assert.ok(payloadFiles.some(item => item.path === 'course/course-static.jpg'));
  assert.ok(payloadFiles.some(item => item.path === 'course/model-zoo/ultralytics_yolo_det.py'));
  assert.ok(payloadFiles.some(item => item.path === 'course/model-zoo/utils/py_utils/postprocess.py'));

  // Start a mock loopback board camera daemon
  const boardToken = 'fixture-board-token-0123456789abcdef';
  const boardServer = createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer ' + boardToken) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, operations: ['probe', 'pipeline_validate', 'bringup'], previewModes: ['camera'] }));
  });
  boardServer.listen(0, '127.0.0.1');
  await once(boardServer, 'listening');
  t.after(() => new Promise(resolve => boardServer.close(resolve)));
  const boardPort = boardServer.address().port;

  // Pick a free local workbench port
  const probeSocket = createServer();
  probeSocket.listen(0, '127.0.0.1');
  await once(probeSocket, 'listening');
  const localPort = probeSocket.address().port;
  await new Promise(resolve => probeSocket.close(resolve));

  const adminToken = 'fixture-admin-token-0123456789abcdef';
  const adminCredentialFile = path.join(tmpRoot, 'admin-token');
  const workbenchConfigPath = path.join(tmpRoot, 'workbench.json');
  const stateDir = path.join(tmpRoot, 'state');
  await writePrivateFile(adminCredentialFile, adminToken + '\n', 0o600);

  const adapter = buildAdapterRecord({
    sdkVersion: 'RDKOS 3.5.0 / multimedia 3.0.5 / dev 3.0.4',
    cameraMode: '3840x2160-linear-RAW10-30fps-4lane',
    sensorConfig: 'imx415-30fps-4lane',
    csiPort: 2,
    capabilities: { operations: ['probe', 'pipeline_validate', 'bringup', 'preview_start', 'preview_frame', 'preview_stop'], previewModes: ['camera'] },
  }, boardPort, boardToken);
  assert.deepEqual(adapter.previewModes, ['camera']);

  const minimalAdapter = buildAdapterRecord({
    sdkVersion: 'RDKOS 3.5.0',
    cameraMode: '3840x2160-linear-RAW10-30fps-4lane',
    capabilities: { operations: ['probe', 'pipeline_validate'], previewModes: ['camera'] },
  }, boardPort, boardToken);
  assert.equal(minimalAdapter.previewModes, undefined);

  const workbenchConfig = buildWorkbenchConfig({
    localPort,
    stateDir,
    adminCredentialFile,
    adapter,
    calibrationScriptPath: layout.calibrationScriptPath,
  });
  await writePrivateFile(workbenchConfigPath, JSON.stringify(workbenchConfig, null, 2) + '\n', 0o600);

  // Spawn ONLY the bundled runtime/vision-workshop-local.mjs from tmpRoot (completely outside repo/node_modules!)
  const [command, ...args] = layout.serverCommand;
  const child = spawn(command, [...args, workbenchConfigPath], {
    cwd: tmpRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGTERM');
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });

  const deadline = Date.now() + 10000;
  while (!stdout.includes('Camera workbench:')) {
    if (child.exitCode !== null || Date.now() > deadline) {
      throw new Error(`Bundled workbench failed to start: ${stderr}`);
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }

  const connection = buildCameraConnectionConfig(localPort, adminCredentialFile);
  const connectionPath = path.join(tmpRoot, 'connection.json');
  await writePrivateFile(connectionPath, JSON.stringify(connection, null, 2) + '\n', 0o600);

  // Verify the real rdk-camera-workshop MCP bridge + doctor validates all 8 workflow chains against the zero-node_modules bundle.
  const { doctor } = await import('../plugins/rdk-camera-workshop/mcp/setup.mjs');
  const report = await doctor(connectionPath);
  assert.equal(report.status, 'connected');
  assert.equal(report.runtime, 'validated');
  assert.equal(report.capabilities.contract, 'rdk.vision-workshop.v1');
  assert.equal(report.capabilities.configuredDeviceAdapters, 1);
  for (const [chainName, chain] of Object.entries(report.chains)) {
    assert.equal(chain.status, 'ready', `chain ${chainName} should be ready`);
  }

  const credential = (await readFile(connection.auth.credentialFile, 'utf8')).trim();
  const mcpRes = await fetch(connection.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-admin-token': credential,
      'x-rdk-ops-action': 'observability',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'vision_workshop_runtime_status', arguments: {} } }),
  });
  assert.equal(mcpRes.status, 200);
  const rpcBody = await mcpRes.json();
  const statusPayload = JSON.parse(rpcBody.result.content[0].text);
  const data = statusPayload.data ?? statusPayload;
  assert.equal(data.contract, 'rdk.vision-workshop.v1');
  assert.equal(data.deviceAdapters.length, 1);
  assert.equal(data.deviceAdapters[0].id, 'rdk-x5-imx415-quickstart');
  assert.equal(data.deviceAdapters[0].sensorModel, 'IMX415');
  assert.equal(data.classroomGammaCandidate, true);
});

test('workbench auto-discovers active quickstart experimentId from runtime.json', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'qs-wb-autodiscover-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtimePath = path.join(root, 'runtime.json');
  const expId = '2dd7c9bf-bcf9-48f0-89bf-14c0b1c747a4';
  await writePrivateFile(runtimePath, JSON.stringify({
    workbenchPid: process.pid,
    experimentId: expId,
    localPort: 4310,
  }, null, 2) + '\n', 0o600);
  const oldEnv = process.env.RDK_VISION_COURSE_QUICKSTART_RUNTIME;
  process.env.RDK_VISION_COURSE_QUICKSTART_RUNTIME = runtimePath;
  t.after(() => {
    if (oldEnv === undefined) delete process.env.RDK_VISION_COURSE_QUICKSTART_RUNTIME;
    else process.env.RDK_VISION_COURSE_QUICKSTART_RUNTIME = oldEnv;
  });
  const { startWorkbench } = await import('../plugins/rdk-vision-workshop/mcp/workbench.mjs');
  const wb = await startWorkbench({}, 0);
  t.after(() => new Promise(resolve => wb.server.close(resolve)));
  const url = new URL(wb.url);
  const res = await fetch(new URL('/session', url), { headers: { 'X-Workshop-Session': url.hash.slice(1) } });
  const payload = await res.json();
  assert.equal(payload.resume.camera?.experimentId, expId);
});

test('keyless classroom-gamma-candidate generates bounded Gamma curve from real PNG stats without model key', { timeout: 25000 }, async t => {
  const { createHash } = await import('node:crypto');
  const { deflateSync } = await import('node:zlib');
  const tmpRoot = await mkdtemp(path.join(tmpdir(), 'qs-keyless-gamma-'));
  t.after(() => rm(tmpRoot, { recursive: true, force: true }));
  const outDir = path.join(tmpRoot, 'bundle');
  await packageQuickstart({ outDir, clean: true });
  const layout = await resolveRuntimeLayout(outDir);

  // Build a tiny valid 4x4 RGB PNG
  const crcTable = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    return c >>> 0;
  });
  const crc32 = buf => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const tbuf = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([tbuf, data])), 0);
    return Buffer.concat([len, tbuf, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(4, 0); ihdr.writeUInt32BE(4, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.concat(Array.from({ length: 4 }, () => Buffer.from([0, ...Array(12).fill(120)])));
  const pngBytes = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  const pngSha = createHash('sha256').update(pngBytes).digest('hex');

  const sourceCurve = Array.from({ length: 64 }, (_, i) => Math.round((i / 63) * 1023));
  const fullCurve = Array.from({ length: 20 }, () => sourceCurve).flat();
  const gainGrid = Array.from({ length: 20 }, (_, i) => (i + 1) * 10);
  const snapshotId = 'a'.repeat(32);
  const layoutHash = 'b'.repeat(64);
  const baselineTuning = {
    kind: 'x5-hbn-isp-v2',
    snapshotId,
    layoutHash,
    modules: { gamma: { mode: 0, 'auto_attr.auto_level': 20, 'auto_attr.gain': gainGrid, 'auto_attr.curve': fullCurve } },
  };
  const baselineHash = createHash('sha256').update(JSON.stringify(baselineTuning)).digest('hex');

  const boardToken = 'fixture-gamma-board-token-0123456789';
  const boardServer = createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const task = JSON.parse(body || '{}');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        contract: 'rdk.vision-device-runner.v1',
        operation: task.operation,
        jobId: task.context.jobId,
        result: {
          filename: 'before.png',
          mimeType: 'image/png',
          contentBase64: pngBytes.toString('base64'),
          sha256: pngSha,
          width: 4,
          height: 4,
          tuningHash: baselineHash,
          capturedAt: new Date().toISOString(),
          evidence: { sdkTimestampNs: '1000001' },
        },
      }));
    });
  });
  boardServer.listen(0, '127.0.0.1');
  await once(boardServer, 'listening');
  t.after(() => new Promise(resolve => boardServer.close(resolve)));
  const boardPort = boardServer.address().port;

  const sock = createServer(); sock.listen(0, '127.0.0.1'); await once(sock, 'listening');
  const localPort = sock.address().port; await new Promise(resolve => sock.close(resolve));
  const adminToken = 'fixture-gamma-admin-token-0123456789';
  const adminFile = path.join(tmpRoot, 'admin');
  const cfgFile = path.join(tmpRoot, 'wb.json');
  await writePrivateFile(adminFile, adminToken + '\n', 0o600);
  const adapter = buildAdapterRecord({
    sdkVersion: 'RDKOS 3.5.0',
    cameraMode: '3840x2160-linear-RAW10-30fps-4lane',
    capabilities: { operations: ['probe', 'capture_frame', 'tuning_get', 'apply_tuning'] },
  }, boardPort, boardToken);
  await writePrivateFile(cfgFile, JSON.stringify(buildWorkbenchConfig({
    localPort, stateDir: path.join(tmpRoot, 'state'), adminCredentialFile: adminFile, adapter,
  }), null, 2) + '\n', 0o600);

  const wb = await startLocalWorkbench({
    layout, workbenchConfigPath: cfgFile, localPort, adminToken,
    logPath: path.join(tmpRoot, 'wb.log'), detached: true,
  });
  t.after(() => stopQuickstartRuntime(tmpRoot));
  await writePrivateFile(path.join(tmpRoot, 'runtime.json'), JSON.stringify({ workbenchPid: wb.pid }), 0o600);

  const api = `http://127.0.0.1:${localPort}/api/ops/observability/vision-workshop`;
  const headers = { 'content-type': 'application/json', 'x-admin-token': adminToken, 'x-rdk-ops-action': 'observability' };
  const exp = (await (await fetch(`${api}/experiments`, {
    method: 'POST', headers,
    body: JSON.stringify({
      title: 'Keyless Gamma Test', goal: '提升暗部文字对比度',
      board: adapter.board, sensorVendor: adapter.sensorVendor, sensorModel: adapter.sensorModel,
      sdkVersion: adapter.sdkVersion, cameraInterface: adapter.cameraInterface, cameraMode: adapter.cameraMode,
      targetId: adapter.id,
    }),
  })).json()).experiment;
  const baselineRes = await (await fetch(`${api}/experiments/${exp.id}/baseline`, {
    method: 'POST', headers,
    body: JSON.stringify({
      config: baselineTuning,
      rules: [{
        path: '/modules/gamma/auto_attr.curve', label: 'Gamma', min: 0, max: 0.9, step: 0.05,
        transform: { kind: 'x5-common-auto-gamma-band-v1', lower: 160, upper: 552, activeRows: 20, sourceCurve, gainGrid, snapshotId, layoutHash },
      }],
    }),
  })).json();
  assert.equal(baselineRes.ok, true);
  const capRes = await (await fetch(`${api}/experiments/${exp.id}/device/capture_frame`, {
    method: 'POST', headers, body: JSON.stringify({ scene: '测试文字' }),
  })).json();
  assert.equal(capRes.ok, true);
  const frameId = capRes.asset?.id ?? capRes.frame?.id;
  assert.ok(frameId);

  // 1. Confirm /candidates returns 503 vision_model_disabled when no model key configured
  const modelDisabled = await fetch(`${api}/experiments/${exp.id}/candidates`, {
    method: 'POST', headers, body: JSON.stringify({ frameIds: [frameId], goal: '提升文字对比' }),
  });
  assert.equal(modelDisabled.status, 503);
  assert.equal((await modelDisabled.json()).error, 'vision_model_disabled');

  // 2. Confirm keyless /classroom-gamma-candidate succeeds cleanly and modifies ONLY gamma curve
  const gammaRes = await fetch(`${api}/experiments/${exp.id}/classroom-gamma-candidate`, {
    method: 'POST', headers,
    body: JSON.stringify({ baselineId: baselineRes.baseline.id, baselineHash: baselineRes.baseline.hash, frameId, goal: '提升文字对比' }),
  });
  assert.equal(gammaRes.status, 201);
  const gammaBody = await gammaRes.json();
  assert.equal(gammaBody.ok, true);
  assert.equal(gammaBody.candidate.source, 'manual');
  assert.notEqual(gammaBody.candidate.hash, baselineHash);
  assert.equal(gammaBody.candidate.patches[0].path, '/modules/gamma/auto_attr.curve');
  assert.match(gammaBody.candidate.patches[0].reason, /无需外接模型网关/);
});

test('detached background start/status/stop lifecycle works cleanly on standalone bundle', { timeout: 30000 }, async t => {
  const tmpRoot = await mkdtemp(path.join(tmpdir(), 'vision-qs-detached-'));
  t.after(() => rm(tmpRoot, { recursive: true, force: true }));

  const outDir = path.join(tmpRoot, 'bundle');
  await packageQuickstart({ outDir, clean: true });
  const layout = await resolveRuntimeLayout(outDir);

  const probeSocket = createServer();
  probeSocket.listen(0, '127.0.0.1');
  await once(probeSocket, 'listening');
  const localPort = probeSocket.address().port;
  await new Promise(resolve => probeSocket.close(resolve));

  const configDir = path.join(tmpRoot, 'cfg');
  const adminToken = 'fixture-detached-admin-0123456789abcdef';
  const adminCredentialFile = path.join(configDir, 'admin-token');
  const workbenchConfigPath = path.join(configDir, 'workbench.json');
  const workbenchLogPath = path.join(configDir, 'workbench.log');
  await writePrivateFile(adminCredentialFile, adminToken + '\n', 0o600);
  const adapter = buildAdapterRecord({
    sdkVersion: 'RDKOS 3.5.0 / multimedia 3.0.5 / dev 3.0.4',
    cameraMode: '3840x2160-linear-RAW10-30fps-4lane',
    capabilities: { operations: ['probe', 'pipeline_validate'] },
  }, 3217, 'fixture-board-token-0123456789abcdef');
  const workbenchConfig = buildWorkbenchConfig({
    localPort,
    stateDir: path.join(configDir, 'state'),
    adminCredentialFile,
    adapter,
  });
  await writePrivateFile(workbenchConfigPath, JSON.stringify(workbenchConfig, null, 2) + '\n', 0o600);

  const started = await startLocalWorkbench({
    layout,
    workbenchConfigPath,
    localPort,
    adminToken,
    logPath: workbenchLogPath,
    detached: true,
  });
  t.after(() => stopQuickstartRuntime(configDir));
  assert.ok(started.pid > 0);
  assert.ok(started.toolCount >= 20);

  await writePrivateFile(path.join(configDir, 'runtime.json'), JSON.stringify({
    workbenchPid: started.pid,
    localPort,
    adminCredentialFile,
    boardHost: '192.168.128.10',
    boardUser: 'sunrise',
    experimentId: '2dd7c9bf-bcf9-48f0-89bf-14c0b1c747a4',
    cameraConfig: path.join(configDir, 'connection.json'),
    startedAt: new Date().toISOString(),
  }, null, 2) + '\n', 0o600);

  const live = await inspectQuickstartStatus(configDir);
  assert.equal(live.running, true);
  assert.equal(live.workbenchAlive, true);
  assert.equal(live.mcpHealthy, true);
  assert.equal(live.deviceAdapters, 1);

  const stopped = await stopQuickstartRuntime(configDir);
  assert.equal(stopped.hadRuntime, true);
  assert.equal(stopped.stopped.workbench, true);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(isPidAlive(started.pid), false);

  const afterStop = await inspectQuickstartStatus(configDir);
  assert.equal(afterStop.running, false);
  assert.equal(afterStop.reason, 'not_started');
});
