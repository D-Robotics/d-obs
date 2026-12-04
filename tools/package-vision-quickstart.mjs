#!/usr/bin/env node
/**
 * Package a self-contained, zero-node_modules quickstart bundle for trainees
 * using a stock official RDKOS 3.5.0 RDK X5 board.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
  'LICENSE',
];

const COURSE_DEVICE_FILES = [
  'x5-course-detect.py',
  'x5-station-bridge.py',
];

function parseArgs(argv) {
  const options = {
    outDir: path.join(ROOT, 'output', 'vision-workshop-quickstart'),
    precompiledDir: undefined,
    courseAssetsDir: undefined,
    classroomConfig: undefined,
    clean: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing_value:${flag}`);
      i += 1;
      return argv[i];
    };
    if (flag === '--out-dir') options.outDir = path.resolve(next());
    else if (flag === '--precompiled-dir') options.precompiledDir = path.resolve(next());
    else if (flag === '--course-assets-dir') options.courseAssetsDir = path.resolve(next());
    else if (flag === '--classroom-config') options.classroomConfig = path.resolve(next());
    else if (flag === '--no-clean') options.clean = false;
    else if (!flag.startsWith('-')) options.outDir = path.resolve(flag);
    else throw new Error(`unknown_flag:${flag}`);
  }
  return options;
}

async function copyTree(from, to) {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc') || entry.name.startsWith('.')) continue;
    if (entry.isSymbolicLink()) throw new Error(`symlink_not_allowed:${path.join(from, entry.name)}`);
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) await copyTree(src, dst);
    else if (entry.isFile()) await copyFile(src, dst);
  }
}

export async function packageQuickstart(options) {
  const outDir = path.resolve(options.outDir);
  const esbuildBin = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
  await stat(esbuildBin);

  if (options.clean) {
    await rm(outDir, { recursive: true, force: true });
  }
  const runtimeDir = path.join(outDir, 'runtime');
  const payloadDir = path.join(outDir, 'board-payload');
  const nativeDir = path.join(payloadDir, 'vision-x5-native');
  await mkdir(runtimeDir, { recursive: true });
  await mkdir(nativeDir, { recursive: true });

  // 1. Bundle vision-workshop-local.mts into a single zero-dependency ESM file.
  const bundleOut = path.join(runtimeDir, 'vision-workshop-local.mjs');
  execFileSync(esbuildBin, [
    path.join(ROOT, 'tools', 'vision-workshop-local.mts'),
    '--bundle',
    '--platform=node',
    '--target=node22',
    '--format=esm',
    '--banner:js=import { createRequire as __rdkCreateRequire } from "node:module"; const require = __rdkCreateRequire(import.meta.url);',
    `--outfile=${bundleOut}`,
  ], { cwd: ROOT, stdio: 'pipe' });

  // 2. Copy quickstart launcher and minimal board payload.
  await copyFile(path.join(ROOT, 'tools', 'vision-workshop-quickstart.mjs'), path.join(outDir, 'vision-workshop-quickstart.mjs'));
  for (const name of BOARD_TOOL_FILES) {
    await copyFile(path.join(ROOT, 'tools', name), path.join(payloadDir, name));
  }
  for (const name of NATIVE_SOURCE_FILES) {
    const src = path.join(ROOT, 'tools', 'vision-x5-native', name);
    try {
      await stat(src);
      await copyFile(src, path.join(nativeDir, name));
    } catch (error) {
      if (name !== 'LICENSE' || error.code !== 'ENOENT') throw error;
    }
  }
  for (const name of COURSE_DEVICE_FILES) {
    await copyFile(path.join(ROOT, 'plugins', 'rdk-vision-workshop', 'device', name), path.join(payloadDir, name));
  }

  if (options.precompiledDir) {
    for (const name of ['libvision_x5_native.so', 'libvision_x5_gpio_permission_wait.so']) {
      const src = path.join(options.precompiledDir, name);
      try {
        await stat(src);
        await copyFile(src, path.join(payloadDir, name));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  let presetCourseAssets = { bundled: false };
  if (options.courseAssetsDir) {
    const source = options.courseAssetsDir;
    const model = await readFile(path.join(source, 'preset-model.bin'));
    const profile = JSON.parse(await readFile(path.join(source, 'model-profile.json'), 'utf8'));
    const modelSha256 = createHash('sha256').update(model).digest('hex');
    if (!model.length || profile.sha256 !== modelSha256) throw new Error('preset_model_sha256_mismatch');
    for (const asset of ['course-static.jpg', 'model-zoo/ultralytics_yolo_det.py']) {
      if (!(await stat(path.join(source, asset))).isFile()) throw new Error('missing_course_asset:' + asset);
    }
    await copyTree(source, path.join(payloadDir, 'course'));
    presetCourseAssets = {
      bundled: true,
      modelFile: 'board-payload/course/preset-model.bin',
      modelBytes: model.length,
      modelSha256,
    };
  }
  if (options.classroomConfig) {
    await copyFile(options.classroomConfig, path.join(outDir, 'classroom.json'));
  }

  // 3. Emit cross-platform one-click wrapper scripts (start / status / stop) and README.
  const unixWrapper = cmd => [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'DIR="$(cd "$(dirname "$0")" && pwd)"',
    `exec node "$DIR/vision-workshop-quickstart.mjs" ${cmd} "$@"`,
    '',
  ].join('\n');
  const winWrapper = cmd => [
    '@echo off',
    'setlocal',
    'set "DIR=%~dp0"',
    `node "%DIR%vision-workshop-quickstart.mjs" ${cmd} %*`,
    'if errorlevel 1 pause',
    '',
  ].join('\r\n');
  for (const [name, cmd] of [
    ['start-workshop.sh', 'start'],
    ['start-workshop.command', 'start'],
    ['status-workshop.sh', 'status'],
    ['stop-workshop.sh', 'stop'],
  ]) {
    const target = path.join(outDir, name);
    await writeFile(target, unixWrapper(cmd), { mode: 0o755 });
    if (process.platform !== 'win32') await chmod(target, 0o755);
  }
  for (const [name, cmd] of [
    ['start-workshop.bat', 'start'],
    ['status-workshop.bat', 'status'],
    ['stop-workshop.bat', 'stop'],
  ]) {
    await writeFile(path.join(outDir, name), winWrapper(cmd));
  }

  const exampleClassroom = {
    _comment: '组织方在发包前按需重命名为 classroom.json；请勿将真实 API Key 提交至公开仓库。',
    model: {
      baseUrl: 'https://your-classroom-gateway.example.com/v1',
      apiKey: 'REPLACE_WITH_TEMPORARY_CLASSROOM_KEY',
      model: 'qwen-vl-max',
    },
    robogoProfilePath: './training-profile.json',
  };
  await writeFile(path.join(outDir, 'classroom.example.json'), JSON.stringify(exampleClassroom, null, 2) + '\n');

  const readme = [
    '# RDK 视觉 Pipeline Workshop · 官方镜像一键启动包',
    '',
    '适用于烧录了**官方 RDKOS 3.5.0** 镜像的 RDK X5 + IMX415 开发板，无需定制母盘、无需板卡联网、无需额外配置模型 Key。',
    '',
    '## 定版课程主线（统一预置模型优先，数据集重训为进阶选做）',
    '',
    '- **主线（必做，控制变量验证 ISP 效果）**：带课程资产的启动包内置通过校验的 **X5 INT8 预置检测模型**（`board-payload/course/preset-model.bin` + `model-profile.json` + `course-static.jpg` + `model-zoo/ultralytics_yolo_det.py`）。学员先在 RDK Studio 体验有状态**自然语言连续 10 参数图片 ISP 调参**，再完成真机点亮、三联基线、两轮 Gamma（免外部 Key）与单项 ISP 实操，最后用**同一个预置模型**对比「原始 ISP vs 调优后 ISP」的 BPU 实时检测效果，零重训即可直观验收 ISP 收益。',
    '- **进阶 / 异步选做（数据集重训 A 路径）**：如需新增自定义物体类别或完整体验训练量化链路，可在主线完成后通过 RoboGO 异步训练并 PTQ 量化成 X5 INT8 `.bin` 上板对比，不阻塞课堂主线节奏。',
    '',
    '## 学员 3 步开始',
    '',
    '1. 断电接好 IMX415（支持 CSI0 / CSI2 自动探测），上电并用 Type-C 数据线（默认 `192.168.128.10`）或网线连上电脑。',
    '2. 在电脑本机运行启动脚本（首次连接如需登录，请输入自己的板卡密码；准备就绪后转入后台）：',
    '   - macOS / Linux：`./start-workshop.sh`（查看状态 `./status-workshop.sh`，课后停止 `./stop-workshop.sh`；局域网 IP 加 `--host <板卡IP>`）',
    '   - Windows：双击 `start-workshop.bat`（查状态 `status-workshop.bat`，停止 `stop-workshop.bat`）',
    '3. 打开 **RDK Studio**（已启用 RDK Camera AI / 视觉 Workshop 插件），工作台将**自动绑定默认实验并自动发现一键预置 BPU 检测**，直接对话输入：',
    '   > 开始视觉 Workshop，请先调用 mcp__rdk-vision-workshop__vision_course_view 打开课堂工作台。',
    '',
    '   Studio 1.7.0 选中板卡时，若右侧面板加载失败，从对话结果中打开原始工作台链接。',
    '',
    '## 内置免配置特性',
    '',
    '- **带课程资产的包可运行预置 X5 INT8 模型**：同步至板端后自动生成 `board-launcher.json`，工作台一键运行 BPU 静态样张 + 实拍流检测并核验 SHA-256。',
    '- **自然语言连续 ISP 图片调参**：免接相机即可对 7 套内置病灶场景或任意本地图片连续多轮对话调优（自动继承前序参数、支持 `delta` 相对增量、`undo` 一键撤回与保参高清导出）。',
    '- **CSI 口与 Lane 自动探测**：自动识别 IMX415 接在 CSI0（2-lane）还是 CSI2（4-lane），无需手动记参数。',
    '- **免模型 Key 实机 Gamma**：未配置外部模型网关时，实机两轮 Gamma 自动使用本地帧亮度分析生成有界曲线，零 Key 分发负担。',
    '- **工作台自动发现 & 实时进度反馈**：自动读取默认实验 ID 与 `board-launcher.json`，预检与 4K 采图实时展示耗时计数。',
    '',
    '预置 BPU 检测依赖板卡账号已有的 systemd 与非交互运行权限。启动时的检测就绪回执会显示权限或资产缺项。',
    '',
  ].join('\n');
  await writeFile(path.join(outDir, 'README.md'), readme);

  // 4. Write manifest with SHA-256 of the standalone runtime bundle and preset course assets.
  const bundleBytes = await readFile(bundleOut);
  const manifest = {
    schema: 'rdk.vision-workshop-quickstart.v1',
    bundleFile: 'runtime/vision-workshop-local.mjs',
    bundleBytes: bundleBytes.length,
    bundleSha256: createHash('sha256').update(bundleBytes).digest('hex'),
    presetCourseAssets,
  };
  await writeFile(path.join(outDir, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { outDir, ...manifest };
}

const entryFile = process.argv[1];
if (entryFile && existsSync(entryFile) && import.meta.url === pathToFileURL(realpathSync(entryFile)).href) {
  const opts = parseArgs(process.argv.slice(2));
  packageQuickstart(opts).then(result => {
    console.log(JSON.stringify(result, null, 2));
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
