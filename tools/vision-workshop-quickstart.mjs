#!/usr/bin/env node
/**
 * One-command quickstart for the RDK Vision Pipeline Workshop on a stock official
 * RDKOS 3.5.0 RDK X5 board.
 *
 * Works both inside the d-obs source tree and inside a standalone packaged
 * quickstart bundle (zero git clone / zero node_modules on the trainee's PC).
 */
import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, realpathSync } from 'node:fs';
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SSH_ALIAS = 'rdk-x5-workshop';

const BOARD_TOOL_FILES = [
  'vision-x5-board-bootstrap.py',
  'vision-x5-preflight.py',
  'vision-x5-camera.py',
  'vision-x5-frame.py',
  'vision-x5-isp.py',
  'vision-x5-bpu-preview.py',
  'vision-x5-calibration.py',
  'vision-camera-systemd.py',
];

const NATIVE_SOURCE_FILES = [
  'x5_camera_backend.c',
  'x5_camera_backend.h',
  'x5_isp_modules.inc.c',
  'x5_isp_module_control.inc.c',
  'x5_isp_replay.inc.c',
  'x5_isp_feedback.inc.c',
  'x5_gpio_permission_wait.c',
  'x5_factory_profiles.c',
  'Makefile',
  'README.md',
];

const COURSE_DEVICE_FILES = [
  'x5-course-detect.py',
  'x5-station-bridge.py',
];

const REMOTE_SYNC_SCRIPT = `
import base64, hashlib, json, os, sys
from pathlib import Path

payload = json.load(sys.stdin)
root = Path(payload["installDir"]).expanduser().resolve()
root.mkdir(parents=True, exist_ok=True)
written = []
for entry in payload["files"]:
    rel = entry["path"]
    if rel.startswith("/") or ".." in Path(rel).parts:
        raise ValueError("invalid_relative_path:" + rel)
    raw = base64.b64decode(entry["base64"], validate=True)
    if hashlib.sha256(raw).hexdigest() != entry["sha256"]:
        raise ValueError("payload_sha256_mismatch:" + rel)
    target = root / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(target.suffix + ".part")
    tmp.write_bytes(raw)
    os.chmod(tmp, int(entry.get("mode", 0o644)))
    tmp.replace(target)
    written.append(rel)
print(json.dumps({"ok": True, "installDir": str(root), "count": len(written)}))
`.trim();

export function usageText() {
  return [
    'RDK 视觉 Pipeline Workshop · 官方镜像一键初始化与启动工具',
    '',
    '用法:',
    '  node vision-workshop-quickstart.mjs [start|status|stop] [选项]',
    '',
    '子命令:',
    '  start (默认)             一键配置板端与本机服务，后台常驻后自动退出（不占窗口）',
    '  status                   检查后台隧道、本机相机后端与板端连通状态',
    '  stop                     停止后台本机相机后端与 SSH 隧道',
    '',
    '常用选项:',
    '  --host <IP>              板卡地址（默认 192.168.128.10，Type-C 默认地址）',
    '  --user <USER>            板卡 SSH 用户（默认 sunrise）',
    '  --ssh-port <PORT>        板卡 SSH 端口（默认 22）',
    '  --csi-port <auto|0|2>    IMX415 所接 CSI 口（默认 auto 自动探测，回退 CSI2）',
    '  --lanes <auto|2|4>       IMX415 MIPI lane 数（默认 auto 自动探测，回退 4-lane）',
    '  --camera-port <PORT>     板端相机 loopback 端口（默认 3217）',
    '  --local-port <PORT>      本机轻量相机服务端口（默认 4310）',
    '  --install-dir <PATH>     板端安装目录（默认 /home/<user>/.rdk-vision-workshop）',
    '  --service-mode <MODE>    auto | systemd | user-process（默认 auto）',
    '  --classroom-config <F>   课堂配置 JSON（可含 model / robogoProfile / courseAssets）',
    '  --model-url <URL>        Gamma 候选模型网关 Base URL（覆盖课堂配置）',
    '  --model-key <KEY>        Gamma 候选模型 API Key（或通过 RDK_VISION_AI_KEY 传入）',
    '  --model-name <NAME>      Gamma 候选模型名称',
    '  --skip-board-push        跳过板端推包与安装，直接复用板端现有服务并重建隧道',
    '  --rebuild-native         强制在板端重新编译原生 C 库',
    '  --allow-unconnected-camera  允许未接 IMX415 时继续完成预演部署',
    '  --force-config           如已存在非本脚本生成的 connection.json，备份后覆盖',
    '  --foreground             前台驻留（默认后台常驻后退出，方便在终端或 Studio 里跑完即用）',
    '  --check-only             完成初始化与自检后停止并退出',
    '  --json                   配合 status 输出 JSON',
    '  --help                   显示帮助',
  ].join('\n');
}

export function parseArgs(argv) {
  const options = {
    command: 'start',
    host: '192.168.128.10',
    user: 'sunrise',
    sshPort: 22,
    csiPort: 'auto',
    lanes: 'auto',
    cameraPort: 3217,
    localPort: 4310,
    installDir: undefined,
    serviceMode: 'auto',
    classroomConfig: undefined,
    modelUrl: process.env.RDK_VISION_AI_URL || undefined,
    modelKey: process.env.RDK_VISION_AI_KEY || undefined,
    modelName: process.env.RDK_VISION_AI_MODEL || undefined,
    configDir: path.join(homedir(), '.config', 'rdk-vision-workshop', 'quickstart'),
    cameraConfig: process.env.RDK_CAMERA_WORKSHOP_CONFIG || path.join(homedir(), '.config', 'rdk-camera-workshop', 'connection.json'),
    robogoProfilePath: process.env.RDK_VISION_ROBOGO_TRAINING_PROFILE || path.join(homedir(), '.config', 'rdk-vision-workshop', 'training-profile.json'),
    skipBoardPush: false,
    rebuildNative: false,
    allowUnconnectedCamera: false,
    forceConfig: false,
    foreground: false,
    checkOnly: false,
    json: false,
    help: false,
  };
  const intFlag = (name, value, min, max) => {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
      throw new Error(`invalid_flag:${name}`);
    }
    return parsed;
  };
  let startIndex = 0;
  if (argv[0] && ['start', 'status', 'stop'].includes(argv[0])) {
    options.command = argv[0];
    startIndex = 1;
  }
  for (let i = startIndex; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing_flag_value:${flag}`);
      i += 1;
      return argv[i];
    };
    if (flag === '--help' || flag === '-h') options.help = true;
    else if (flag === '--host') options.host = next();
    else if (flag === '--user') options.user = next();
    else if (flag === '--ssh-port') options.sshPort = intFlag(flag, next(), 1, 65535);
    else if (flag === '--csi-port') {
      const raw = next();
      if (raw === 'auto') options.csiPort = 'auto';
      else {
        const value = intFlag(flag, raw, 0, 2);
        if (value !== 0 && value !== 2) throw new Error('invalid_flag:--csi-port');
        options.csiPort = value;
      }
    } else if (flag === '--lanes') {
      const raw = next();
      if (raw === 'auto') options.lanes = 'auto';
      else {
        const value = intFlag(flag, raw, 2, 4);
        if (value !== 2 && value !== 4) throw new Error('invalid_flag:--lanes');
        options.lanes = value;
      }
    } else if (flag === '--camera-port') options.cameraPort = intFlag(flag, next(), 1024, 65535);
    else if (flag === '--local-port') options.localPort = intFlag(flag, next(), 1024, 65535);
    else if (flag === '--install-dir') options.installDir = next();
    else if (flag === '--service-mode') {
      const mode = next();
      if (!['auto', 'systemd', 'user-process'].includes(mode)) throw new Error('invalid_flag:--service-mode');
      options.serviceMode = mode;
    } else if (flag === '--classroom-config') options.classroomConfig = path.resolve(next());
    else if (flag === '--model-url') options.modelUrl = next();
    else if (flag === '--model-key') options.modelKey = next();
    else if (flag === '--model-name') options.modelName = next();
    else if (flag === '--config-dir') options.configDir = path.resolve(next());
    else if (flag === '--camera-config') options.cameraConfig = path.resolve(next());
    else if (flag === '--skip-board-push') options.skipBoardPush = true;
    else if (flag === '--rebuild-native') options.rebuildNative = true;
    else if (flag === '--allow-unconnected-camera') options.allowUnconnectedCamera = true;
    else if (flag === '--force-config') options.forceConfig = true;
    else if (flag === '--foreground') options.foreground = true;
    else if (flag === '--background' || flag === '--daemon') options.foreground = false;
    else if (flag === '--check-only') options.checkOnly = true;
    else if (flag === '--json') options.json = true;
    else throw new Error(`unknown_flag:${flag}`);
  }
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(options.host)) throw new Error('invalid_flag:--host');
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(options.user)) throw new Error('invalid_flag:--user');
  if (!options.installDir) {
    options.installDir = options.user === 'root' ? '/opt/rdk-vision-workshop' : `/home/${options.user}/.rdk-vision-workshop`;
  }
  if (!options.installDir.startsWith('/') || options.installDir.includes('..')) {
    throw new Error('invalid_flag:--install-dir');
  }
  return options;
}

export async function fileExists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

export async function resolveRuntimeLayout(scriptDir = SCRIPT_DIR) {
  const portableServer = path.join(scriptDir, 'runtime', 'vision-workshop-local.mjs');
  const portablePayload = path.join(scriptDir, 'board-payload');
  if (await fileExists(portableServer) && await fileExists(portablePayload)) {
    const defaultClassroom = path.join(scriptDir, 'classroom.json');
    return {
      mode: 'portable',
      root: scriptDir,
      serverCommand: [process.execPath, portableServer],
      boardPayloadDir: portablePayload,
      calibrationScriptPath: path.join(portablePayload, 'vision-x5-calibration.py'),
      stationBridgeClientPath: path.join(portablePayload, 'x5-station-bridge.py'),
      defaultClassroomConfig: (await fileExists(defaultClassroom)) ? defaultClassroom : undefined,
    };
  }
  const repoRoot = path.resolve(scriptDir, '..');
  const repoServer = path.join(repoRoot, 'tools', 'vision-workshop-local.mts');
  if (await fileExists(repoServer)) {
    return {
      mode: 'repo',
      root: repoRoot,
      serverCommand: [process.execPath, '--import', 'tsx', repoServer],
      toolsDir: path.join(repoRoot, 'tools'),
      deviceDir: path.join(repoRoot, 'plugins', 'rdk-vision-workshop', 'device'),
      calibrationScriptPath: path.join(repoRoot, 'tools', 'vision-x5-calibration.py'),
      stationBridgeClientPath: path.join(repoRoot, 'plugins', 'rdk-vision-workshop', 'device', 'x5-station-bridge.py'),
      defaultClassroomConfig: undefined,
    };
  }
  throw new Error('quickstart_runtime_layout_not_found');
}

export async function writePrivateFile(filePath, content, mode = 0o600) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    await chmod(dir, 0o700).catch(() => {});
  }
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, content, { mode });
  if (process.platform !== 'win32') {
    await chmod(tmp, mode);
  }
  await rename(tmp, filePath);
}

export function buildAdapterRecord(bootstrapReceipt, localCameraPort, boardToken) {
  const caps = bootstrapReceipt.capabilities ?? {};
  const operations = Array.isArray(caps.operations) && caps.operations.length
    ? caps.operations
    : ['probe', 'pipeline_validate'];
  const record = {
    id: 'rdk-x5-imx415-quickstart',
    label: `RDK X5 + IMX415 (${bootstrapReceipt.sensorConfig || '4lane'} CSI${bootstrapReceipt.csiPort ?? 2})`,
    board: 'RDK X5',
    sensorVendor: 'Sony',
    sensorModel: 'IMX415',
    sdkVersion: bootstrapReceipt.sdkVersion,
    cameraInterface: 'MIPI CSI-2',
    cameraMode: bootstrapReceipt.cameraMode,
    operations,
    url: `http://127.0.0.1:${localCameraPort}`,
    token: boardToken,
  };
  const hasPreviewOps = ['preview_start', 'preview_frame', 'preview_stop'].every(op => operations.includes(op));
  if (hasPreviewOps && Array.isArray(caps.previewModes) && caps.previewModes.length) {
    record.previewModes = caps.previewModes;
  }
  return record;
}

export function buildWorkbenchConfig({ localPort, stateDir, adminCredentialFile, adapter, model, calibrationScriptPath }) {
  const config = {
    port: localPort,
    stateDir,
    adminCredentialFile,
    adapters: [adapter],
  };
  if (model && model.baseUrl && model.apiKey && model.model) {
    config.model = { baseUrl: model.baseUrl, apiKey: model.apiKey, model: model.model };
  }
  if (calibrationScriptPath) {
    config.calibration = { scriptPath: calibrationScriptPath };
  }
  return config;
}

export function buildCameraConnectionConfig(localPort, adminCredentialFile) {
  return {
    url: `http://127.0.0.1:${localPort}/api/ops/vision-workshop/mcp`,
    auth: { type: 'admin', credentialFile: adminCredentialFile },
  };
}

export function buildBoardLauncherConfigs({
  archiveRoot,
  experimentId,
  detectionReceipt,
  sshAlias,
  sshConfigPath,
  sshPort,
  stationBridgeClientPath,
  pythonExecutable,
}) {
  if (!detectionReceipt?.ready || !detectionReceipt.presetModelSha256) {
    return null;
  }
  if (!pythonExecutable) {
    const names = process.platform === 'win32' ? ['python', 'python3'] : ['python3'];
    for (const name of names) {
      const probe = spawnSync(name, ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8', timeout: 5000 });
      const candidate = probe.stdout?.trim();
      if (probe.status === 0 && candidate && path.isAbsolute(candidate)) {
        pythonExecutable = candidate;
        break;
      }
    }
  }
  if (!pythonExecutable || !path.isAbsolute(pythonExecutable)) throw new Error('local_python3_required_for_bpu_detection');
  const clientConfig = {
    sshHost: sshAlias,
    sshConfig: sshConfigPath,
    ...(sshPort && sshPort !== 22 ? { sshPort } : {}),
    boardBridge: detectionReceipt.boardBridge,
    boardConfig: detectionReceipt.boardConfig,
    ...(detectionReceipt.useSudo ? { useSudo: true, boardPython: '/usr/bin/python3' } : {}),
  };
  const presetClientPath = path.join(archiveRoot, 'preset-client.json');
  const launcherConfig = {
    archiveRoot,
    experimentId,
    profiles: {
      B: {
        executable: pythonExecutable,
        args: [stationBridgeClientPath, 'client', '--config', presetClientPath],
        modelSha256: detectionReceipt.presetModelSha256,
        supportsApprovedIsp: true,
        supportsIspComparison: true,
      },
    },
  };
  return { clientConfig, presetClientPath, launcherConfig };
}

export async function collectBoardPayloadFiles(layout, classroom = {}) {
  const entries = [];
  const addFile = async (diskPath, relPath, mode = 0o644) => {
    const raw = await readFile(diskPath);
    entries.push({
      path: relPath.split(path.sep).join('/'),
      mode,
      sha256: createHash('sha256').update(raw).digest('hex'),
      base64: raw.toString('base64'),
    });
  };
  const addTree = async (dirPath, relPrefix) => {
    const items = (await readdir(dirPath, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (item.name === '__pycache__' || item.name.endsWith('.pyc') || item.name.startsWith('.')) continue;
      const full = path.join(dirPath, item.name);
      const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        await addTree(full, rel);
      } else if (item.isFile()) {
        const execBit = item.name.endsWith('.py') || item.name.endsWith('.sh') || item.name.endsWith('.so') ? 0o755 : 0o644;
        await addFile(full, rel, execBit);
      }
    }
  };

  if (layout.mode === 'portable') {
    await addTree(layout.boardPayloadDir, '');
  } else {
    for (const file of BOARD_TOOL_FILES) {
      await addFile(path.join(layout.toolsDir, file), file, 0o755);
    }
    for (const file of NATIVE_SOURCE_FILES) {
      const full = path.join(layout.toolsDir, 'vision-x5-native', file);
      if (await fileExists(full)) {
        await addFile(full, `vision-x5-native/${file}`, 0o644);
      }
    }
    for (const file of COURSE_DEVICE_FILES) {
      await addFile(path.join(layout.deviceDir, file), file, 0o755);
    }
  }

  // Optional organizer-supplied precompiled .so binaries and preset course model assets.
  if (classroom.precompiledNativeDir && await fileExists(classroom.precompiledNativeDir)) {
    for (const name of ['libvision_x5_native.so', 'libvision_x5_gpio_permission_wait.so']) {
      const candidate = path.join(classroom.precompiledNativeDir, name);
      if (await fileExists(candidate)) {
        await addFile(candidate, name, 0o755);
      }
    }
  }
  if (classroom.courseAssetsDir && await fileExists(classroom.courseAssetsDir)) {
    await addTree(classroom.courseAssetsDir, 'course');
  }
  return entries;
}

async function reserveFreeLocalPort(preferredPort) {
  const tryListen = port => new Promise(resolve => {
    const server = createServer();
    server.once('error', () => resolve(null));
    server.listen(port, '127.0.0.1', () => {
      const chosen = server.address().port;
      server.close(() => resolve(chosen));
    });
  });
  return (await tryListen(preferredPort)) ?? (await tryListen(0));
}

function runCommandSync(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: 'utf8', ...options });
  if (result.error) {
    throw new Error(`${cmd}_exec_failed:${result.error.message}`);
  }
  return result;
}

async function ensureLocalSshSetup({ configDir, host, user, sshPort }) {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(configDir, 'id_ed25519');
  const pubKeyPath = `${keyPath}.pub`;
  const knownHostsPath = path.join(configDir, 'known_hosts');
  const sshConfigPath = path.join(configDir, 'ssh_config');

  if (!(await fileExists(keyPath))) {
    const gen = runCommandSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', 'rdk-vision-workshop', '-f', keyPath]);
    if (gen.status !== 0) {
      throw new Error(`ssh_keygen_failed:${(gen.stderr || '').trim()}`);
    }
  }
  if (process.platform !== 'win32') {
    await chmod(keyPath, 0o600).catch(() => {});
  }

  // Pin the board's host key for strict host key checking.
  const scan = runCommandSync('ssh-keyscan', ['-p', String(sshPort), '-T', '5', host]);
  if (scan.status !== 0 || !scan.stdout.trim()) {
    throw new Error(`board_ssh_unreachable:${host}:${sshPort}（请确认 X5 已上电、Type-C/网线已接通且 SSH 可达）`);
  }
  await writePrivateFile(knownHostsPath, scan.stdout.trim() + '\n', 0o600);

  const quoteIfSpace = value => (value.includes(' ') ? `"${value}"` : value);
  const sshConfigText = [
    `Host ${SSH_ALIAS}`,
    `  HostName ${host}`,
    `  User ${user}`,
    `  Port ${sshPort}`,
    `  IdentityFile ${quoteIfSpace(keyPath)}`,
    '  IdentitiesOnly yes',
    `  UserKnownHostsFile ${quoteIfSpace(knownHostsPath)}`,
    '  StrictHostKeyChecking yes',
    '  ServerAliveInterval 15',
    '  ServerAliveCountMax 3',
    '  ConnectTimeout 8',
    '',
  ].join('\n');
  await writePrivateFile(sshConfigPath, sshConfigText, 0o600);

  // Test passwordless login; if not yet authorized, authorize once interactively.
  const probe = runCommandSync('ssh', ['-F', sshConfigPath, '-o', 'BatchMode=yes', SSH_ALIAS, 'true']);
  if (probe.status !== 0) {
    const pubKey = (await readFile(pubKeyPath, 'utf8')).trim();
    console.log(`\n[1/5] 首次连接 ${user}@${host}，将自动配置免密登录（若提示输入板卡密码，官方镜像默认一般为 sunrise 或 root）...`);
    const authCmd = 'mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys';
    const copy = spawnSync('ssh', ['-F', sshConfigPath, '-o', 'PubkeyAuthentication=no', SSH_ALIAS, authCmd], {
      input: pubKey + '\n',
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    if (copy.status !== 0) {
      throw new Error('board_ssh_key_install_failed');
    }
    const recheck = runCommandSync('ssh', ['-F', sshConfigPath, '-o', 'BatchMode=yes', SSH_ALIAS, 'true']);
    if (recheck.status !== 0) {
      throw new Error('board_ssh_batch_auth_failed');
    }
  }
  return { sshConfigPath, knownHostsPath, keyPath };
}

function pushFilesToBoard({ sshConfigPath, installDir, files }) {
  const body = JSON.stringify({ installDir, files });
  const res = runCommandSync('ssh', ['-F', sshConfigPath, '-T', '-o', 'BatchMode=yes', SSH_ALIAS, 'python3', '-c', REMOTE_SYNC_SCRIPT], {
    input: body,
    maxBuffer: 128 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`board_payload_sync_failed:${(res.stderr || res.stdout || '').trim()}`);
  }
  return JSON.parse(res.stdout.trim());
}

function runRemoteBoardBootstrap({ sshConfigPath, options, boardToken }) {
  const remoteScript = `${options.installDir}/vision-x5-board-bootstrap.py`;
  const args = [
    'python3', remoteScript,
    '--install-dir', options.installDir,
    '--lanes', String(options.lanes),
    '--csi-port', String(options.csiPort),
    '--port', String(options.cameraPort),
    '--camera-user', options.user,
    '--ssh-user', options.user,
    '--service-mode', options.serviceMode,
    '--token-stdin',
  ];
  if (options.rebuildNative) args.push('--rebuild-native');
  if (options.allowUnconnectedCamera) args.push('--allow-unconnected-camera');

  const res = runCommandSync('ssh', ['-F', sshConfigPath, '-T', '-o', 'BatchMode=yes', SSH_ALIAS, ...args], {
    input: JSON.stringify({ token: boardToken }) + '\n',
    maxBuffer: 16 * 1024 * 1024,
  });
  let receipt;
  try {
    receipt = JSON.parse((res.stdout || '').trim());
  } catch {
    throw new Error(`board_bootstrap_invalid_output:${(res.stderr || res.stdout || '').slice(-500)}`);
  }
  if (res.status !== 0 || !receipt.ok) {
    const details = receipt.errors ? receipt.errors.map(item => `${item.code}: ${item.message}`).join('；') : (receipt.error || res.stderr);
    throw new Error(`board_bootstrap_failed:${details}`);
  }
  return receipt;
}

async function waitForHttpJson(url, headers, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'timeout';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(2500) });
      const data = await response.json();
      if (response.ok && data?.ok === true) return data;
      lastError = `http_${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`endpoint_not_ready:${url}:${lastError}`);
}

export function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function stopPid(pid) {
  if (!isPidAlive(pid)) return false;
  try {
    process.kill(pid, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}

export async function readRuntimeState(configDir) {
  const file = path.join(configDir, 'runtime.json');
  if (!(await fileExists(file))) return null;
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

export async function stopQuickstartRuntime(configDir) {
  const runtime = await readRuntimeState(configDir);
  const stopped = { workbench: false, tunnel: false };
  if (runtime) {
    stopped.workbench = stopPid(runtime.workbenchPid);
    stopped.tunnel = stopPid(runtime.tunnelPid);
    // Give processes a brief moment to release loopback ports cleanly.
    if (stopped.workbench || stopped.tunnel) {
      await new Promise(resolve => setTimeout(resolve, 350));
    }
    await rm(path.join(configDir, 'runtime.json'), { force: true });
  }
  return { hadRuntime: Boolean(runtime), stopped };
}

export async function inspectQuickstartStatus(configDir) {
  const runtime = await readRuntimeState(configDir);
  if (!runtime) {
    return { running: false, reason: 'not_started' };
  }
  const workbenchAlive = isPidAlive(runtime.workbenchPid);
  const tunnelAlive = runtime.tunnelPid ? isPidAlive(runtime.tunnelPid) : false;
  let mcpHealthy = false;
  let deviceAdapters = 0;
  let toolCount = 0;
  if (workbenchAlive && runtime.localPort && runtime.adminCredentialFile && await fileExists(runtime.adminCredentialFile)) {
    try {
      const adminToken = (await readFile(runtime.adminCredentialFile, 'utf8')).trim();
      const mcpUrl = `http://127.0.0.1:${runtime.localPort}/api/ops/vision-workshop/mcp`;
      const headers = { 'content-type': 'application/json', 'x-admin-token': adminToken, 'x-rdk-ops-action': 'observability' };
      const listRes = await fetch(mcpUrl, {
        method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        signal: AbortSignal.timeout(3000),
      });
      if (listRes.ok) {
        const listed = await listRes.json();
        toolCount = Array.isArray(listed?.result?.tools) ? listed.result.tools.length : 0;
      }
      const statusRes = await fetch(mcpUrl, {
        method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'vision_workshop_runtime_status', arguments: {} } }),
        signal: AbortSignal.timeout(3000),
      });
      if (statusRes.ok) {
        const rpc = await statusRes.json();
        const parsed = JSON.parse(rpc.result.content[0].text);
        const data = parsed.data ?? parsed;
        mcpHealthy = data?.contract === 'rdk.vision-workshop.v1';
        deviceAdapters = Array.isArray(data?.deviceAdapters) ? data.deviceAdapters.length : 0;
      }
    } catch {
      mcpHealthy = false;
    }
  }
  let tunnelHealthy = false;
  if (tunnelAlive && runtime.localCameraPort && runtime.boardTokenFile && await fileExists(runtime.boardTokenFile)) {
    try {
      const boardToken = (await readFile(runtime.boardTokenFile, 'utf8')).trim();
      const capRes = await fetch(`http://127.0.0.1:${runtime.localCameraPort}/capabilities`, {
        headers: { Authorization: `Bearer ${boardToken}` },
        signal: AbortSignal.timeout(2500),
      });
      tunnelHealthy = capRes.ok;
    } catch {
      tunnelHealthy = false;
    }
  }
  const running = workbenchAlive && mcpHealthy && (!runtime.tunnelPid || (tunnelAlive && tunnelHealthy));
  return {
    running,
    workbenchAlive,
    mcpHealthy,
    tunnelAlive,
    tunnelHealthy,
    toolCount,
    deviceAdapters,
    localPort: runtime.localPort,
    localCameraPort: runtime.localCameraPort,
    boardHost: runtime.boardHost,
    boardUser: runtime.boardUser,
    experimentId: runtime.experimentId,
    cameraConfig: runtime.cameraConfig,
    launcherPath: runtime.launcherPath,
    startedAt: runtime.startedAt,
    logs: runtime.logs,
  };
}

async function startSshTunnel({ sshConfigPath, localCameraPort, boardCameraPort, boardToken, logPath, detached }) {
  const logFd = detached ? openSync(logPath, 'a', 0o600) : null;
  let child;
  let stderr = '';
  try {
    child = spawn('ssh', [
      '-F', sshConfigPath,
      '-N',
      '-o', 'BatchMode=yes',
      '-o', 'ExitOnForwardFailure=yes',
      '-L', `127.0.0.1:${localCameraPort}:127.0.0.1:${boardCameraPort}`,
      SSH_ALIAS,
    ], detached
      ? { detached: true, windowsHide: true, stdio: ['ignore', logFd, logFd] }
      : { stdio: ['ignore', 'ignore', 'pipe'] });
  } finally {
    if (logFd !== null) closeSync(logFd);
  }
  if (!detached && child.stderr) {
    child.stderr.on('data', chunk => { stderr += chunk; });
  }
  try {
    const capabilities = await waitForHttpJson(
      `http://127.0.0.1:${localCameraPort}/capabilities`,
      { Authorization: `Bearer ${boardToken}` },
      12000,
    );
    if (detached) child.unref();
    return { child, pid: child.pid, capabilities };
  } catch (error) {
    stopPid(child.pid);
    const tail = detached && await fileExists(logPath) ? (await readFile(logPath, 'utf8')).slice(-400).trim() : stderr.trim();
    throw new Error(`ssh_tunnel_failed:${error.message}:${tail}`);
  }
}

export async function startLocalWorkbench({ layout, workbenchConfigPath, localPort, adminToken, logPath, detached }) {
  const [command, ...baseArgs] = layout.serverCommand;
  const logFd = detached ? openSync(logPath, 'a', 0o600) : null;
  let child;
  let stdout = '';
  let stderr = '';
  try {
    child = spawn(command, [...baseArgs, workbenchConfigPath], detached
      ? { detached: true, windowsHide: true, stdio: ['ignore', logFd, logFd] }
      : { stdio: ['ignore', 'pipe', 'pipe'] });
  } finally {
    if (logFd !== null) closeSync(logFd);
  }
  if (!detached) {
    child.stdout?.on('data', chunk => { stdout += chunk; });
    child.stderr?.on('data', chunk => { stderr += chunk; });
  }
  const mcpUrl = `http://127.0.0.1:${localPort}/api/ops/vision-workshop/mcp`;
  const rpc = async (id, method, params) => {
    const res = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-admin-token': adminToken,
        'x-rdk-ops-action': 'observability',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(`local_workbench_mcp_http_${res.status}`);
    return res.json();
  };
  const deadline = Date.now() + 15000;
  let listed;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      listed = await rpc(1, 'tools/list', {});
      if (Array.isArray(listed?.result?.tools)) break;
    } catch {
      // Wait for listener boot
    }
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  if (!Array.isArray(listed?.result?.tools)) {
    stopPid(child.pid);
    const tail = detached && await fileExists(logPath)
      ? (await readFile(logPath, 'utf8')).slice(-500).replaceAll(adminToken, '[redacted]').trim()
      : stderr.replaceAll(adminToken, '[redacted]').trim();
    throw new Error(`local_workbench_start_failed:${tail || stdout.slice(-200).trim()}`);
  }
  const toolCount = listed.result.tools.length;
  const statusRes = await rpc(2, 'tools/call', { name: 'vision_workshop_runtime_status', arguments: {} });
  const parsedStatus = JSON.parse(statusRes.result.content[0].text);
  if (detached) child.unref();
  return { child, pid: child.pid, toolCount, runtimeStatus: parsedStatus.data ?? parsedStatus };
}

async function ensureDefaultExperiment({ localPort, adminToken, adapter }) {
  const base = `http://127.0.0.1:${localPort}/api/ops/observability/vision-workshop`;
  const headers = {
    'x-admin-token': adminToken,
    'content-type': 'application/json',
    'x-rdk-ops-action': 'observability',
  };
  const listRes = await fetch(`${base}/experiments?view=index&limit=30`, { headers });
  if (listRes.ok) {
    const payload = await listRes.json();
    const existing = (payload.experiments ?? []).find(item => item.targetId === adapter.id);
    if (existing?.id) return existing.id;
  }
  const createRes = await fetch(`${base}/experiments`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title: `RDK X5 + IMX415 视觉 Workshop (${adapter.cameraMode})`,
      goal: '完成相机点亮、三图基线采集、两轮 Gamma 与单项 ISP 调优、重载恢复及板端 BPU 检测',
      board: adapter.board,
      sensorVendor: adapter.sensorVendor,
      sensorModel: adapter.sensorModel,
      sdkVersion: adapter.sdkVersion,
      cameraInterface: adapter.cameraInterface,
      cameraMode: adapter.cameraMode,
      targetId: adapter.id,
    }),
  });
  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(`default_experiment_create_failed:${createRes.status}:${errText.slice(0, 200)}`);
  }
  const created = await createRes.json();
  return created.experiment.id;
}

async function writeCameraConnectionSafely({ cameraConfigPath, connectionConfig, forceConfig }) {
  if (await fileExists(cameraConfigPath)) {
    let existing;
    try {
      existing = JSON.parse(await readFile(cameraConfigPath, 'utf8'));
    } catch {
      existing = null;
    }
    const isManagedLocal = typeof existing?.url === 'string' && existing.url.startsWith('http://127.0.0.1:') && existing.auth?.type === 'admin';
    if (!isManagedLocal && !forceConfig) {
      throw new Error(`existing_camera_connection_preserved:${cameraConfigPath}（检测到已有远端或自定义配置，如需备份并切换为本机快速启动，请附加 --force-config）`);
    }
    if (!isManagedLocal && forceConfig) {
      await copyFile(cameraConfigPath, `${cameraConfigPath}.bak.${Date.now()}`);
    }
  }
  await writePrivateFile(cameraConfigPath, JSON.stringify(connectionConfig, null, 2) + '\n', 0o600);
}

async function loadClassroomConfig(layout, explicitPath) {
  const target = explicitPath || layout.defaultClassroomConfig;
  if (!target) return {};
  const data = JSON.parse(await readFile(target, 'utf8'));
  const baseDir = path.dirname(target);
  const resolveOpt = value => (typeof value === 'string' ? (path.isAbsolute(value) ? value : path.resolve(baseDir, value)) : undefined);
  return {
    ...data,
    precompiledNativeDir: resolveOpt(data.precompiledNativeDir),
    courseAssetsDir: resolveOpt(data.courseAssetsDir),
    robogoProfilePath: resolveOpt(data.robogoProfilePath),
  };
}

export async function runQuickstart(argv = process.argv.slice(2)) {
  const majorNode = Number(process.versions.node.split('.')[0]);
  if (majorNode < 22) {
    throw new Error(`node_22_required:当前 Node ${process.versions.node}，请升级至 Node >= 22`);
  }
  const options = parseArgs(argv);
  if (options.help) {
    console.log(usageText());
    return 0;
  }
  if (options.command === 'stop') {
    const result = await stopQuickstartRuntime(options.configDir);
    if (options.json) {
      console.log(JSON.stringify({ ok: true, ...result }, null, 2));
    } else {
      console.log(result.hadRuntime ? '✅ 已停止本机相机后端与板端 SSH 隧道。' : 'ℹ️ 当前没有正在运行的 Workshop 后台服务。');
    }
    return 0;
  }
  if (options.command === 'status') {
    const status = await inspectQuickstartStatus(options.configDir);
    if (options.json) {
      console.log(JSON.stringify(status, null, 2));
    } else if (status.running) {
      console.log(`✅ Workshop 环境正常运行中`);
      console.log(`   板卡        : ${status.boardUser}@${status.boardHost}`);
      console.log(`   本机相机后端: http://127.0.0.1:${status.localPort}/ops-observability/vision-workshop (工具数: ${status.toolCount}, 适配器: ${status.deviceAdapters})`);
      console.log(`   默认实验 ID : ${status.experimentId}`);
      console.log(`   MCP 配置    : ${status.cameraConfig}`);
    } else {
      console.log(`⚠️ Workshop 环境未就绪 (${status.reason || 'tunnel_or_workbench_down'})`);
      if (status.logs) console.log(`   日志: ${status.logs.tunnel} | ${status.logs.workbench}`);
    }
    return status.running ? 0 : 1;
  }

  // Stop any stale previous quickstart background instance before starting a fresh one.
  await stopQuickstartRuntime(options.configDir);

  const layout = await resolveRuntimeLayout(SCRIPT_DIR);
  const classroom = await loadClassroomConfig(layout, options.classroomConfig);
  const model = {
    baseUrl: options.modelUrl || classroom.model?.baseUrl,
    apiKey: options.modelKey || classroom.model?.apiKey,
    model: options.modelName || classroom.model?.model,
  };
  const detached = !options.foreground && !options.checkOnly;
  const tunnelLogPath = path.join(options.configDir, 'tunnel.log');
  const workbenchLogPath = path.join(options.configDir, 'workbench.log');

  const csiLabel = options.csiPort === 'auto' ? 'CSI自动探测' : `CSI${options.csiPort}`;
  const laneLabel = options.lanes === 'auto' ? 'lane自动探测' : `${options.lanes}-lane`;
  console.log(`=== RDK 视觉 Pipeline Workshop 一键初始化 (${layout.mode === 'portable' ? '便携包模式' : '源码仓库模式'}) ===`);
  console.log(`目标板卡: ${options.user}@${options.host}:${options.sshPort} | IMX415 (${csiLabel}, ${laneLabel})`);

  const { sshConfigPath } = await ensureLocalSshSetup({
    configDir: options.configDir,
    host: options.host,
    user: options.user,
    sshPort: options.sshPort,
  });

  const boardTokenPath = path.join(options.configDir, 'board-camera-token');
  let boardToken;
  if (options.skipBoardPush && await fileExists(boardTokenPath)) {
    boardToken = (await readFile(boardTokenPath, 'utf8')).trim();
  }
  if (!boardToken || boardToken.length < 24) {
    boardToken = randomBytes(24).toString('hex');
    await writePrivateFile(boardTokenPath, boardToken + '\n', 0o600);
  }

  let bootstrapReceipt;
  if (!options.skipBoardPush) {
    console.log('[2/5] 正在推送板端轻量工具包（离线模式，不需要板卡联网）...');
    const files = await collectBoardPayloadFiles(layout, classroom);
    const synced = pushFilesToBoard({ sshConfigPath, installDir: options.installDir, files });
    console.log(`      已同步 ${synced.count} 个文件至板端 ${synced.installDir}`);

    console.log('[3/5] 正在板端执行官方镜像预检、原生库就绪检查与相机服务启动...');
    bootstrapReceipt = runRemoteBoardBootstrap({ sshConfigPath, options, boardToken });
    console.log(`      板端相机服务就绪 (${bootstrapReceipt.daemon.mode}, SDK: ${bootstrapReceipt.sdkVersion}, 原生库: ${bootstrapReceipt.native.source})`);
    for (const warning of bootstrapReceipt.warnings ?? []) {
      console.log(`      ⚠️ 提示 [${warning.code}]: ${warning.message}`);
    }
  } else {
    console.log('[2/5] 已跳过板端推包，直接连接板端现有服务...');
    const fallbackLanes = options.lanes === 'auto' ? 4 : options.lanes;
    const fallbackCsi = options.csiPort === 'auto' ? 2 : options.csiPort;
    bootstrapReceipt = {
      sdkVersion: 'RDKOS 3.5.0',
      cameraMode: `3840x2160-linear-RAW10-30fps-${fallbackLanes}lane`,
      sensorConfig: `imx415-30fps-${fallbackLanes}lane`,
      csiPort: fallbackCsi,
      capabilities: {},
      detection: { ready: false },
    };
  }

  const localCameraPort = await reserveFreeLocalPort(options.cameraPort);
  const localWorkbenchPort = await reserveFreeLocalPort(options.localPort);
  if (!localCameraPort || !localWorkbenchPort) {
    throw new Error('local_port_allocation_failed');
  }

  console.log(`[4/5] 正在建立 SSH 隧道 (127.0.0.1:${localCameraPort} → 板端 127.0.0.1:${options.cameraPort}) 并启动本机轻量相机后端...`);
  const tunnel = await startSshTunnel({
    sshConfigPath,
    localCameraPort,
    boardCameraPort: options.cameraPort,
    boardToken,
    logPath: tunnelLogPath,
    detached,
  });
  bootstrapReceipt.capabilities = tunnel.capabilities;

  const adminToken = randomBytes(24).toString('hex');
  const adminCredentialFile = path.join(options.configDir, 'local-admin-token');
  const workbenchConfigPath = path.join(options.configDir, 'workbench.json');
  const stateDir = path.join(options.configDir, 'workbench-state');
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writePrivateFile(adminCredentialFile, adminToken + '\n', 0o600);

  const adapter = buildAdapterRecord(bootstrapReceipt, localCameraPort, boardToken);
  const workbenchConfig = buildWorkbenchConfig({
    localPort: localWorkbenchPort,
    stateDir,
    adminCredentialFile,
    adapter,
    model: model.baseUrl && model.apiKey && model.model ? model : undefined,
    calibrationScriptPath: (await fileExists(layout.calibrationScriptPath)) ? layout.calibrationScriptPath : undefined,
  });
  await writePrivateFile(workbenchConfigPath, JSON.stringify(workbenchConfig, null, 2) + '\n', 0o600);

  const workbench = await startLocalWorkbench({
    layout,
    workbenchConfigPath,
    localPort: localWorkbenchPort,
    adminToken,
    logPath: workbenchLogPath,
    detached,
  });

  const cleanup = () => {
    stopPid(workbench.pid);
    stopPid(tunnel.pid);
  };

  try {
    console.log('[5/5] 正在自动写入插件连接配置、初始化默认实验并自检...');
    const connectionConfig = buildCameraConnectionConfig(localWorkbenchPort, adminCredentialFile);
    await writeCameraConnectionSafely({
      cameraConfigPath: options.cameraConfig,
      connectionConfig,
      forceConfig: options.forceConfig,
    });

    const experimentId = await ensureDefaultExperiment({ localPort: localWorkbenchPort, adminToken, adapter });

    if (classroom.robogoProfilePath && await fileExists(classroom.robogoProfilePath)) {
      const profileText = await readFile(classroom.robogoProfilePath, 'utf8');
      await writePrivateFile(options.robogoProfilePath, profileText, 0o600);
    }

    const archiveRoot = path.join(options.configDir, 'board-archives');
    await mkdir(archiveRoot, { recursive: true, mode: 0o700 });
    const launcher = buildBoardLauncherConfigs({
      archiveRoot,
      experimentId,
      detectionReceipt: bootstrapReceipt.detection,
      sshAlias: SSH_ALIAS,
      sshConfigPath,
      sshPort: options.sshPort,
      stationBridgeClientPath: layout.stationBridgeClientPath,
    });
    let launcherPath;
    if (launcher) {
      await writePrivateFile(launcher.presetClientPath, JSON.stringify(launcher.clientConfig, null, 2) + '\n', 0o600);
      launcherPath = path.join(options.configDir, 'board-launcher.json');
      await writePrivateFile(launcherPath, JSON.stringify(launcher.launcherConfig, null, 2) + '\n', 0o600);
    }

    const runtimeMeta = {
      tunnelPid: tunnel.pid,
      workbenchPid: workbench.pid,
      localPort: localWorkbenchPort,
      localCameraPort,
      boardHost: options.host,
      boardUser: options.user,
      experimentId,
      cameraConfig: options.cameraConfig,
      adminCredentialFile,
      boardTokenFile: boardTokenPath,
      ...(launcherPath ? { launcherPath } : {}),
      startedAt: new Date().toISOString(),
      logs: { tunnel: tunnelLogPath, workbench: workbenchLogPath },
    };
    if (detached) {
      await writePrivateFile(path.join(options.configDir, 'runtime.json'), JSON.stringify(runtimeMeta, null, 2) + '\n', 0o600);
    }

    console.log('\n============================================================');
    console.log('✅ 初始化完成，全部链路已连通！');
    console.log(`   本机相机后端: http://127.0.0.1:${localWorkbenchPort}/ops-observability/vision-workshop`);
    console.log(`   MCP 连接配置: ${options.cameraConfig}（已自动写入，发现 ${workbench.toolCount} 个工具）`);
    console.log(`   默认实验 ID : ${experimentId}（打开课堂工作台后自动绑定，无需手动选择）`);
    console.log(`   板端相机能力: ${adapter.operations.length} 项原子操作${adapter.previewModes ? `，预览模式: ${adapter.previewModes.join('/')}` : ''}`);
    if (!workbenchConfig.model) {
      console.log('   ✅ 实机两轮 Gamma 已启用内置本地亮度分析候选，无需额外配置模型 Key。');
    }
    if (!launcherPath && bootstrapReceipt.detection?.reason) {
      console.log(`   预置 BPU 检测尚未就绪：${bootstrapReceipt.detection.reason}`);
    }
    if (launcherPath) {
      console.log(`   ✅ 一键 BPU 检测已自动登记（工作台自动发现 ${launcherPath}，无需手动配置环境变量）`);
    }
    console.log('\n下一步：打开 RDK Studio（确保已启用 RDK Camera AI / 视觉 Workshop 插件），在对话中输入：');
    console.log('  「开始视觉 Workshop，请先调用 mcp__rdk-vision-workshop__vision_course_view 打开课堂工作台」');
    console.log('============================================================');

    if (options.checkOnly) {
      cleanup();
      return 0;
    }

    if (detached) {
      console.log('ℹ️ 后台服务与板端隧道已就绪，可以关闭本终端；查看状态运行 status，结束课程运行 stop。');
      return 0;
    }

    console.log('服务正在前台保持运行（关闭本窗口或按 Ctrl+C 将优雅停止隧道与本机服务）...');
    await new Promise(resolve => {
      const stop = () => {
        console.log('\n正在关闭本机服务与板端 SSH 隧道...');
        cleanup();
        resolve();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      tunnel.child.once('exit', code => {
        console.error(`\n⚠️ SSH 隧道意外断开 (exit=${code})，正在停止本机服务...`);
        cleanup();
        resolve();
      });
      workbench.child.once('exit', code => {
        console.error(`\n⚠️ 本机相机后端意外退出 (exit=${code})，正在关闭 SSH 隧道...`);
        cleanup();
        resolve();
      });
    });
    return 0;
  } catch (error) {
    cleanup();
    throw error;
  }
}

const entryFile = process.argv[1];
if (entryFile && existsSync(entryFile) && import.meta.url === pathToFileURL(realpathSync(entryFile)).href) {
  runQuickstart().then(code => {
    process.exitCode = code;
  }).catch(error => {
    console.error(`\n❌ 启动失败: ${error.message}`);
    process.exitCode = 1;
  });
}
