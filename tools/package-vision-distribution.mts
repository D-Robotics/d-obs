#!/usr/bin/env tsx
/**
 * 视觉插件双包（studio.zip / classroom.zip）统一构建与黑盒自检流水线。
 *
 * 从仓库单一真源（plugins/rdk-camera-workshop + plugins/rdk-vision-workshop）直接构建：
 *   - studio.zip + manifest.json（rdk.vision-plugin-packages.v1）
 *   - classroom.zip + classroom-manifest.json（rdk.vision-workshop-classroom.v1）
 * 并执行独立目录解包黑盒校验：
 *   1. ZIP CRC32 + SOURCE-MANIFEST.json 逐文件字节与 SHA256 核对（禁止测试/私有路径/密钥泄露）
 *   2. manifest.json / classroom-manifest.json 字节数、SHA256 与 semver（含预发布版本）核对
 *   3. 真实拉起 rdk-camera-workshop (mcp/bridge.mjs) 验证 initialize.serverInfo.version === vision_plugin_version === plugin.json.version
 *   4. 真实拉起 rdk-vision-workshop (mcp/server.mjs) 验证 initialize.serverInfo.version === plugin.json.version、
 *      requestTimeoutMs >= 120000 以及 .mcp.json permissions.tools 与 tools/list 注解 100% 一致
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

import { visionCrc32 } from '../server/vision-workshop/vision-workshop-export.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CAMERA_ID = 'rdk-camera-workshop';
export const COURSE_ID = 'rdk-vision-workshop';
export const DEFAULT_STUDIO_VERSION = '1.5.25';
export const DEFAULT_CLASSROOM_VERSION = '1.5.9-rc.28';
const MAX_PACKAGE_BYTES = 32 * 1024 * 1024;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SECRET_PATTERN =
  /\/Users\/d-robotics\/|\b(?:sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9_-]{24,})|-----BEGIN [A-Z ]*PRIVATE KEY-----|192\.168\.\d+\.\d+/;
const EXCLUDED_NAME =
  /(?:^tests?$|^fixtures?$|^build$|^__pycache__$|\.test\.|\.spec\.|\.pyc$|\.(?:so|dylib|a|o|exe)$|^\.DS_Store$)/;
const REDUNDANT_ISP_STATIC = /^web\/isp-example\/(?:[a-z0-9_-]+\/)?(?:gamma-(?!20\.)\d+|compare-\d+)\.(?:png|jpg)$/;
const BINARY_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2']);

const CAMERA_MCP_PERMISSIONS = {
  default: 'approval',
  tools: {
    vision_ai_debug_preview: 'readonly',
    vision_ai_debug_status: 'readonly',
    vision_calibration_apply_plan: 'readonly',
    vision_calibration_asset_list: 'readonly',
    vision_calibration_engines: 'readonly',
    vision_calibration_task_get: 'readonly',
    vision_calibration_task_list: 'readonly',
    vision_calibration_task_result: 'readonly',
    vision_camera_controls_get: 'readonly',
    vision_camera_frame_preview: 'readonly',
    vision_camera_knowledge_get: 'readonly',
    vision_camera_knowledge_search: 'readonly',
    vision_camera_preview_frame: 'readonly',
    vision_camera_probe: 'readonly',
    vision_camera_readiness: 'readonly',
    vision_camera_response_analyze: 'readonly',
    vision_camera_stream_analyze: 'readonly',
    vision_camera_workflow: 'readonly',
    vision_connection_status: 'readonly',
    vision_experiment_get: 'readonly',
    vision_experiment_list: 'readonly',
    vision_isp_tuning_download: 'readonly',
    vision_isp_tuning_export: 'readonly',
    vision_isp_tuning_get: 'readonly',
    vision_pipeline_validate: 'readonly',
    vision_plugin_version: 'readonly',
    vision_workshop_capabilities: 'readonly',
    vision_workshop_delivery: 'readonly',
    vision_workshop_export: 'readonly',
    vision_workshop_runtime_status: 'readonly',
    vision_ai_debug_start: 'approval',
    vision_calibration_apply: 'approval',
    vision_calibration_task_create: 'approval',
    vision_calibration_task_run: 'approval',
    vision_camera_bringup_flow: 'approval',
    vision_experiment_create: 'approval',
  },
} as const;

export interface ZipEntry {
  name: string;
  data: Buffer;
}

export interface PackageDistributionOptions {
  rootDir?: string;
  outputDir: string;
  studioVersion?: string;
  classroomVersion?: string;
  lessonHtmlPath?: string;
  verify?: boolean;
}

export interface VerifiedArchiveReceipt {
  archive: string;
  version: string;
  bytes: number;
  sha256: string;
  files: number;
  cameraBridgeVersion: string;
  cameraPluginVersionTool: string;
  courseServerVersion: string;
  courseTools: number;
}

export interface DistributionBuildReceipt {
  outputDir: string;
  studio: { filename: string; version: string; bytes: number; sha256: string; files: number };
  classroom: { filename: string; version: string; bytes: number; sha256: string; files: number };
  manifestPath: string;
  classroomManifestPath: string | null;
  verified?: { studio: VerifiedArchiveReceipt; classroom: VerifiedArchiveReceipt };
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function encodeJson(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** Deterministic DEFLATE ZIP writer with UTF-8 paths and CRC32. */
export function createDeflateZip(entries: ZipEntry[]): Buffer {
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Set<string>();
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of sorted) {
    if (
      !entry.name ||
      entry.name.startsWith('/') ||
      entry.name.includes('\\') ||
      entry.name.split('/').some((seg) => !seg || seg === '.' || seg === '..') ||
      seen.has(entry.name)
    ) {
      throw new Error(`Invalid or duplicate ZIP entry: ${entry.name}`);
    }
    seen.add(entry.name);
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = visionCrc32(entry.data);
    const deflated = deflateRawSync(entry.data, { level: 6 });
    const useDeflate = deflated.length < entry.data.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : entry.data;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((sum, buf) => sum + buf.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

/** Pure-Node ZIP reader supporting STORE (0) and DEFLATE (8) with CRC32 verification. */
export function extractZipEntries(zipBuffer: Buffer): Map<string, Buffer> {
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= Math.max(0, zipBuffer.length - 65_557); i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP: missing EOCD signature');
  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const centralSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  if (centralOffset + centralSize > eocdOffset) throw new Error('Invalid ZIP: corrupt central directory bounds');

  const files = new Map<string, Buffer>();
  let pos = centralOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (zipBuffer.readUInt32LE(pos) !== 0x02014b50) throw new Error('Invalid ZIP: bad central directory header');
    const method = zipBuffer.readUInt16LE(pos + 10);
    const expectedCrc = zipBuffer.readUInt32LE(pos + 16);
    const compressedSize = zipBuffer.readUInt32LE(pos + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(pos + 24);
    const nameLen = zipBuffer.readUInt16LE(pos + 28);
    const extraLen = zipBuffer.readUInt16LE(pos + 30);
    const commentLen = zipBuffer.readUInt16LE(pos + 32);
    const localOffset = zipBuffer.readUInt32LE(pos + 42);
    const name = zipBuffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    if (
      name.startsWith('/') ||
      name.includes('\\') ||
      name.split('/').some((seg) => !seg || seg === '.' || seg === '..') ||
      files.has(name)
    ) {
      throw new Error(`Unsafe or duplicate ZIP entry: ${name}`);
    }
    if (zipBuffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`Bad local header for ${name}`);
    const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = zipBuffer.subarray(dataStart, dataStart + compressedSize);
    const data =
      method === 0
        ? Buffer.from(raw)
        : method === 8
          ? inflateRawSync(raw)
          : (() => {
              throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
            })();
    if (data.length !== uncompressedSize) throw new Error(`Size mismatch for ${name}`);
    if (visionCrc32(data) !== expectedCrc) throw new Error(`CRC32 mismatch for ${name}`);
    files.set(name, data);
  }
  return files;
}

function assertCleanText(rel: string, data: Buffer): void {
  const ext = path.extname(rel).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return;
  const text = data.toString('utf8');
  if (SECRET_PATTERN.test(text)) {
    throw new Error(`Private path or secret leaked in package entry: ${rel}`);
  }
}

async function addFile(entries: Map<string, Buffer>, baseDir: string, rel: string, destRel = rel): Promise<void> {
  const full = path.join(baseDir, rel);
  const st = await lstat(full);
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`Expected regular file: ${rel}`);
  const data = await readFile(full);
  assertCleanText(destRel, data);
  entries.set(destRel, data);
}

async function addTree(
  entries: Map<string, Buffer>,
  baseDir: string,
  relFolder: string,
  allowedSuffixes: ReadonlySet<string>,
  skip?: (rel: string) => boolean,
): Promise<void> {
  const absFolder = path.join(baseDir, relFolder);
  const items = (await readdir(absFolder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    if (EXCLUDED_NAME.test(item.name)) continue;
    const childRel = path.posix.join(relFolder, item.name);
    if (skip?.(childRel)) continue;
    const childAbs = path.join(baseDir, childRel);
    const st = await lstat(childAbs);
    if (st.isSymbolicLink()) throw new Error(`Symlink not allowed in plugin source: ${childRel}`);
    if (st.isDirectory()) {
      await addTree(entries, baseDir, childRel, allowedSuffixes, skip);
    } else if (st.isFile() && allowedSuffixes.has(path.extname(item.name).toLowerCase())) {
      await addFile(entries, baseDir, childRel);
    }
  }
}

async function assembleCombinedArchive(
  rootDir: string,
  version: string,
  variant: 'studio' | 'classroom',
): Promise<{ zip: Buffer; files: number; sha256: string }> {
  if (!SEMVER_PATTERN.test(version)) throw new Error(`Invalid package semver: ${version}`);
  const cameraDir = path.join(rootDir, 'plugins', CAMERA_ID);
  const courseDir = path.join(rootDir, 'plugins', COURSE_ID);
  const cameraManifest = JSON.parse(await readFile(path.join(cameraDir, 'plugin.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  const courseManifest = JSON.parse(await readFile(path.join(courseDir, 'plugin.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  const courseMcp = JSON.parse(await readFile(path.join(courseDir, '.mcp.json'), 'utf8')) as {
    mcpServers: Record<string, Record<string, unknown>>;
  };

  if (cameraManifest.name !== CAMERA_ID || courseManifest.name !== COURSE_ID) {
    throw new Error('Unexpected plugin.json identities in plugins/ source tree');
  }

  const entries = new Map<string, Buffer>();

  // 1. rdk-camera-workshop connector & skills
  await addFile(entries, cameraDir, 'mcp/bridge.mjs');
  await addFile(entries, cameraDir, 'mcp/setup.mjs');
  await addTree(entries, cameraDir, `skills/${CAMERA_ID}`, new Set(['.md', '.json', '.py', '.swift']));

  // Stamp bridge.mjs PLUGIN_VERSION so serverInfo.version === vision_plugin_version === plugin.json.version.
  const bridgeText = entries.get('mcp/bridge.mjs')!.toString('utf8');
  if (!/^const PLUGIN_VERSION = '[^']+';$/m.test(bridgeText)) {
    throw new Error('mcp/bridge.mjs is missing PLUGIN_VERSION declaration');
  }
  entries.set(
    'mcp/bridge.mjs',
    Buffer.from(bridgeText.replace(/^const PLUGIN_VERSION = '[^']+';$/m, `const PLUGIN_VERSION = '${version}';`), 'utf8'),
  );

  // Sanitize any repo-escaping relative link in IMX415 recovery doc.
  const recoveryRel = `skills/${CAMERA_ID}/references/imx415-compatibility-and-recovery.md`;
  const recoveryBuf = entries.get(recoveryRel);
  if (recoveryBuf) {
    const cleaned = recoveryBuf
      .toString('utf8')
      .replace(
        /\[([^\]]+)\]\((?:\.\.\/)+\.codex\/artifacts\/x5-imx415-recovery-20261016\/hardware-evidence\.json\)/g,
        '$1（源工程历史回执）',
      );
    entries.set(recoveryRel, Buffer.from(cleaned, 'utf8'));
  }

  // 2. rdk-vision-workshop MCP, web assets (slim: non-baseline gamma/compare rendered dynamically by workbench), board scripts & course skills
  await addTree(entries, courseDir, 'mcp', new Set(['.mjs']));
  await addTree(entries, courseDir, 'web', new Set(['.html', '.css', '.mjs', '.json', '.jpg', '.png']), (rel) =>
    REDUNDANT_ISP_STATIC.test(rel),
  );
  await addTree(entries, courseDir, 'device', new Set(['.md', '.py']));
  await addTree(entries, courseDir, `skills/${COURSE_ID}`, new Set(['.md', '.json']));
  // Studio 的技能目录按名称排序分配描述预算，入口技能名必须排在前面才能带描述进入会话。
  await addTree(entries, courseDir, 'skills/ai-isp-tuning', new Set(['.md']));
  await addFile(entries, courseDir, 'README.md', 'WORKSHOP.md');

  // 3. Combined plugin.json, .mcp.json, README.md
  const cameraMcpConfig = (
    JSON.parse(await readFile(path.join(cameraDir, '.mcp.json'), 'utf8')) as {
      mcpServers: Record<string, Record<string, unknown>>;
    }
  ).mcpServers[CAMERA_ID];

  const courseServerConfig = courseMcp.mcpServers[COURSE_ID];
  if (!courseServerConfig) throw new Error(`Missing ${COURSE_ID} entry in ${COURSE_ID}/.mcp.json`);

  entries.set(
    'plugin.json',
    encodeJson({
      name: CAMERA_ID,
      displayName: 'RDK Camera AI',
      version,
      description:
        variant === 'classroom'
          ? 'RDK Camera AI 相机调试与本场 180 分钟视觉 Workshop。支持 10 参数线性域 ISP、2-Pass 自动诊断、Bayer RAW、离线标定、开发机原任务、X5 检测与成果留证；新增一键确定性点亮建基线、真机 AI 调优前后对比图内联展示与原尺寸锐度/噪点遥测。'
          : 'RDK Camera AI 日常相机调试与 180 分钟视觉 Workshop。支持点亮、采流诊断、10 参数线性域 ISP、2-Pass 自动诊断、Bayer RAW、离线标定、X5 检测与成果留证；新增一键确定性点亮建基线、真机 AI 调优前后对比图内联展示与原尺寸锐度/噪点遥测。',
      author: { name: 'D-Robotics' },
      category: 'device',
      tags: ['camera', 'bringup', 'ai-debug', 'isp', 'raw', 'sensor-adaptation', 'workshop', 'bpu'],
      skills: './skills/',
      mcpServers: './.mcp.json',
      defaultEnabled: true,
    }),
  );

  entries.set(
    '.mcp.json',
    encodeJson({
      mcpServers: {
        [CAMERA_ID]: {
          ...cameraMcpConfig,
          permissions: CAMERA_MCP_PERMISSIONS,
        },
        [COURSE_ID]: {
          ...courseServerConfig,
          requestTimeoutMs: Math.max(120_000, Number(courseServerConfig.requestTimeoutMs ?? 120_000)),
        },
      },
    }),
  );

  entries.set(
    'README.md',
    Buffer.from(
      [
        `# RDK Camera AI ${version}`,
        '',
        '在 RDK Studio 导入包含 `plugin.json` 的目录并启用扩展即可同时使用日常相机调试与 180 分钟视觉 Workshop。',
        '',
        `- **日常相机调试**：按 [相机操作技能](skills/${CAMERA_ID}/SKILL.md) 执行点亮、采流诊断、AI 看图调 ISP、恢复与验收。`,
        `- **视觉 Workshop（v${String(courseManifest.version)}）**：对助手说「开启视觉 Workshop」打开本机课堂工作台，支持 10 参数线性域 ISP、2-Pass 自动诊断、Bayer RAW、7 场景离线标定与板端检测，详见 [WORKSHOP.md](WORKSHOP.md)。`,
        '- **连接自检**：`node mcp/setup.mjs doctor`（私有凭据仅存放于 `~/.config/rdk-camera-workshop/`）。',
        '',
      ].join('\n'),
      'utf8',
    ),
  );

  // Final secret scan on every generated entry
  for (const [rel, buf] of entries) assertCleanText(rel, buf);

  const fileList = [...entries.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([rel, data]) => ({ path: rel, bytes: data.length, sha256: sha256(data) }));

  entries.set(
    'SOURCE-MANIFEST.json',
    encodeJson({
      version,
      variant,
      cameraSourceVersion: String(cameraManifest.version),
      courseSourceVersion: String(courseManifest.version),
      files: fileList,
    }),
  );

  const prefix = `${CAMERA_ID}/`;
  const zip = createDeflateZip(
    [...entries.entries()].map(([rel, data]) => ({ name: `${prefix}${rel}`, data })),
  );
  if (zip.length > MAX_PACKAGE_BYTES) {
    throw new Error(`Built archive ${variant} exceeds 32 MiB limit: ${zip.length} bytes`);
  }
  return { zip, files: entries.size, sha256: sha256(zip) };
}

async function runStdioMcpProbe(
  cwd: string,
  args: string[],
  requests: Array<Record<string, unknown>>,
  extraEnv: Record<string, string>,
): Promise<Map<number, Record<string, unknown>>> {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: {
        PATH: process.env.PATH ?? '',
        ELECTRON_RUN_AS_NODE: '1',
        ...extraEnv,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`MCP probe timed out (${args.join(' ')})\nstderr: ${stderr}`));
    }, 15_000);
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`MCP probe exited ${code} (${args.join(' ')}):\n${stderr.trim()}`));
        return;
      }
      const replies = new Map<number, Record<string, unknown>>();
      for (const line of stdout.split('\n').map((s) => s.trim()).filter(Boolean)) {
        const parsed = JSON.parse(line) as { id?: number; result?: Record<string, unknown>; error?: unknown };
        if (parsed.error) {
          reject(new Error(`MCP JSON-RPC error (${args.join(' ')}): ${JSON.stringify(parsed.error)}`));
          return;
        }
        if (typeof parsed.id === 'number' && parsed.result) replies.set(parsed.id, parsed.result);
      }
      resolve(replies);
    });
    child.stdin.end(requests.map((r) => JSON.stringify(r)).join('\n') + '\n');
  });
}

export async function verifySingleArchive(
  zipPath: string,
  expectedVersion?: string,
): Promise<VerifiedArchiveReceipt> {
  const zipBytes = await readFile(zipPath);
  if (zipBytes.length === 0 || zipBytes.length > MAX_PACKAGE_BYTES) {
    throw new Error(`Archive size out of bounds: ${zipPath} (${zipBytes.length} bytes)`);
  }
  const extracted = extractZipEntries(zipBytes);
  const prefix = `${CAMERA_ID}/`;
  const manifestBuf = extracted.get(`${prefix}SOURCE-MANIFEST.json`);
  if (!manifestBuf) throw new Error(`Missing SOURCE-MANIFEST.json in ${zipPath}`);
  const sourceManifest = JSON.parse(manifestBuf.toString('utf8')) as {
    version: string;
    files: Array<{ path: string; bytes: number; sha256: string }>;
  };

  // Verify exact file inventory and SHA256
  const listedPaths = new Set(sourceManifest.files.map((item) => `${prefix}${item.path}`));
  const expectedNames = new Set([...listedPaths, `${prefix}SOURCE-MANIFEST.json`]);
  if (expectedNames.size !== extracted.size || [...extracted.keys()].some((k) => !expectedNames.has(k))) {
    throw new Error(`Archive inventory mismatch against SOURCE-MANIFEST.json in ${zipPath}`);
  }
  for (const item of sourceManifest.files) {
    if (EXCLUDED_NAME.test(path.basename(item.path))) {
      throw new Error(`Excluded test/artifact file shipped in archive: ${item.path}`);
    }
    const content = extracted.get(`${prefix}${item.path}`);
    if (!content || content.length !== item.bytes || sha256(content) !== item.sha256) {
      throw new Error(`Integrity mismatch for ${item.path} in ${zipPath}`);
    }
    assertCleanText(item.path, content);
  }

  const pluginJson = JSON.parse(extracted.get(`${prefix}plugin.json`)!.toString('utf8')) as {
    name: string;
    version: string;
  };
  const mcpJson = JSON.parse(extracted.get(`${prefix}.mcp.json`)!.toString('utf8')) as {
    mcpServers: Record<
      string,
      { args: string[]; env?: Record<string, string>; requestTimeoutMs?: number; permissions?: { default?: string; tools?: Record<string, string> } }
    >;
  };
  if (pluginJson.name !== CAMERA_ID) throw new Error(`Unexpected plugin.json name: ${pluginJson.name}`);
  if (!SEMVER_PATTERN.test(pluginJson.version)) throw new Error(`Invalid plugin.json version: ${pluginJson.version}`);
  if (sourceManifest.version !== pluginJson.version) {
    throw new Error(`SOURCE-MANIFEST version (${sourceManifest.version}) != plugin.json (${pluginJson.version})`);
  }
  if (expectedVersion && pluginJson.version !== expectedVersion) {
    throw new Error(`Archive version (${pluginJson.version}) != expected (${expectedVersion})`);
  }

  const courseMcpCfg = mcpJson.mcpServers[COURSE_ID];
  if (!courseMcpCfg || Number(courseMcpCfg.requestTimeoutMs ?? 0) < 120_000) {
    throw new Error(`${COURSE_ID} requestTimeoutMs must be >= 120000 in .mcp.json`);
  }
  if (courseMcpCfg.permissions?.default !== 'deny') {
    throw new Error(`${COURSE_ID} permissions.default must be 'deny'`);
  }

  // Unpack into isolated temp dir & run real stdio MCP blackbox probes for BOTH servers
  const scratch = await mkdtemp(path.join(tmpdir(), 'vision-dist-verify-'));
  try {
    const installDir = path.join(scratch, CAMERA_ID);
    const homeDir = path.join(scratch, 'home');
    await mkdir(homeDir, { recursive: true });
    for (const [name, data] of extracted) {
      const target = path.join(scratch, name);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, data);
    }

    // 1. rdk-camera-workshop bridge blackbox probe
    const bridgeReplies = await runStdioMcpProbe(
      installDir,
      mcpJson.mcpServers[CAMERA_ID].args,
      [
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'dist-verify', version: '1' } },
        },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'vision_plugin_version', arguments: {} } },
      ],
      {
        HOME: homeDir,
        USERPROFILE: homeDir,
        // Launch exactly as the packaged .mcp.json declares, so the shipped configuration is what gets verified.
        ...(mcpJson.mcpServers[CAMERA_ID].env ?? {}),
        RDK_CAMERA_WORKSHOP_CONFIG: path.join(homeDir, 'missing-connection.json'),
      },
    );
    const bridgeServerInfo = bridgeReplies.get(1)?.serverInfo as { version?: string } | undefined;
    const bridgeTools = bridgeReplies.get(2)?.tools as Array<{ name: string }> | undefined;
    const versionContent = (bridgeReplies.get(3)?.content as Array<{ text?: string }> | undefined)?.[0]?.text ?? '{}';
    const bridgeToolVersion = (JSON.parse(versionContent) as { version?: string }).version ?? '';

    if (bridgeServerInfo?.version !== pluginJson.version) {
      throw new Error(`bridge serverInfo.version (${bridgeServerInfo?.version}) != plugin.json (${pluginJson.version})`);
    }
    if (bridgeToolVersion !== pluginJson.version) {
      throw new Error(`vision_plugin_version (${bridgeToolVersion}) != plugin.json (${pluginJson.version})`);
    }
    if (!bridgeTools?.some((t) => t.name === 'vision_connection_status')) {
      throw new Error('bridge onboarding tools/list missing vision_connection_status');
    }

    // 2. rdk-vision-workshop course server blackbox probe
    const courseReplies = await runStdioMcpProbe(
      installDir,
      courseMcpCfg.args,
      [
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'dist-verify', version: '1' } },
        },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      ],
      {
        HOME: homeDir,
        USERPROFILE: homeDir,
        RDK_VISION_COURSE_SESSION_DIR: homeDir,
      },
    );
    const courseServerInfo = courseReplies.get(1)?.serverInfo as { version?: string } | undefined;
    const courseTools = (courseReplies.get(2)?.tools ?? []) as Array<{
      name: string;
      annotations?: { readOnlyHint?: boolean };
    }>;
    if (courseServerInfo?.version !== pluginJson.version) {
      throw new Error(`course serverInfo.version (${courseServerInfo?.version}) != plugin.json (${pluginJson.version})`);
    }
    const actualPerms = Object.fromEntries(
      courseTools.map((tool) => [tool.name, tool.annotations?.readOnlyHint === true ? 'readonly' : 'approval']),
    );
    const declaredPerms = courseMcpCfg.permissions?.tools ?? {};
    const actualKeys = Object.keys(actualPerms).sort();
    const declaredKeys = Object.keys(declaredPerms).sort();
    if (
      actualKeys.length !== declaredKeys.length ||
      actualKeys.some((k, idx) => k !== declaredKeys[idx] || actualPerms[k] !== declaredPerms[k])
    ) {
      throw new Error(`course .mcp.json permissions.tools drifted from actual tools/list in ${zipPath}`);
    }

    return {
      archive: path.basename(zipPath),
      version: pluginJson.version,
      bytes: zipBytes.length,
      sha256: sha256(zipBytes),
      files: extracted.size,
      cameraBridgeVersion: bridgeServerInfo.version,
      cameraPluginVersionTool: bridgeToolVersion,
      courseServerVersion: courseServerInfo.version,
      courseTools: courseTools.length,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function verifyVisionDistribution(outputDir: string): Promise<{
  studio: VerifiedArchiveReceipt;
  classroom: VerifiedArchiveReceipt;
}> {
  const manifestPath = path.join(outputDir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    schema: string;
    packages: Array<{ kind: string; version: string; bytes: number; sha256: string }>;
  };
  if (manifest.schema !== 'rdk.vision-plugin-packages.v1') {
    throw new Error(`Unexpected manifest.json schema: ${manifest.schema}`);
  }
  const studioEntry = manifest.packages.find((p) => p.kind === 'studio');
  if (!studioEntry) throw new Error('manifest.json missing studio package entry');

  const studioZipPath = path.join(outputDir, 'studio.zip');
  const studioVerified = await verifySingleArchive(studioZipPath, studioEntry.version);
  if (studioVerified.bytes !== studioEntry.bytes || studioVerified.sha256 !== studioEntry.sha256) {
    throw new Error('studio.zip bytes/sha256 mismatch against manifest.json');
  }

  const classroomZipPath = path.join(outputDir, 'classroom.zip');
  const classroomVerified = await verifySingleArchive(classroomZipPath);

  const classroomManifestPath = path.join(outputDir, 'classroom-manifest.json');
  try {
    const cm = JSON.parse(await readFile(classroomManifestPath, 'utf8')) as {
      schema: string;
      plugin?: { bytes: number; sha256: string };
    };
    if (cm.schema !== 'rdk.vision-workshop-classroom.v1') {
      throw new Error(`Unexpected classroom-manifest.json schema: ${cm.schema}`);
    }
    if (cm.plugin && (cm.plugin.bytes !== classroomVerified.bytes || cm.plugin.sha256 !== classroomVerified.sha256)) {
      throw new Error('classroom.zip bytes/sha256 mismatch against classroom-manifest.json');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }

  return { studio: studioVerified, classroom: classroomVerified };
}

export async function packageVisionDistribution(
  options: PackageDistributionOptions,
): Promise<DistributionBuildReceipt> {
  const rootDir = options.rootDir ?? ROOT;
  const outputDir = path.resolve(options.outputDir);
  const studioVersion = options.studioVersion ?? DEFAULT_STUDIO_VERSION;
  const classroomVersion = options.classroomVersion ?? DEFAULT_CLASSROOM_VERSION;
  await mkdir(outputDir, { recursive: true });

  const studio = await assembleCombinedArchive(rootDir, studioVersion, 'studio');
  const classroom = await assembleCombinedArchive(rootDir, classroomVersion, 'classroom');

  await writeFile(path.join(outputDir, 'studio.zip'), studio.zip);
  await writeFile(path.join(outputDir, 'classroom.zip'), classroom.zip);

  const manifestPath = path.join(outputDir, 'manifest.json');
  await writeFile(
    manifestPath,
    encodeJson({
      schema: 'rdk.vision-plugin-packages.v1',
      packages: [
        {
          kind: 'studio',
          name: 'RDK Camera AI',
          version: studioVersion,
          bytes: studio.zip.length,
          sha256: studio.sha256,
          requirements: [
            'Node.js 22+',
            'RDK Studio 1.4+ 或兼容 MCP 宿主',
            '已配置 d-obs 相机连接时支持一键点亮建基线与真机前后对照看图；免接相机即可运行 10 参数线性域 ISP、2-Pass Auto-ISP、Bayer RAW 与 7 场景离线标定',
            '仅训练路径需要 RoboGO 账号与匹配的训练资源',
          ],
        },
      ],
    }),
  );

  // Build or preserve classroom-manifest.json with exact plugin bytes/sha256 and lesson bytes/sha256 if available.
  const classroomManifestPath = path.join(outputDir, 'classroom-manifest.json');
  let lessonInfo: { bytes: number; sha256: string } | null = null;
  const lessonCandidate = options.lessonHtmlPath
    ? path.resolve(options.lessonHtmlPath)
    : path.join(outputDir, 'classroom.html');
  try {
    const lessonBytes = await readFile(lessonCandidate);
    lessonInfo = { bytes: lessonBytes.length, sha256: sha256(lessonBytes) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    try {
      const existing = JSON.parse(await readFile(classroomManifestPath, 'utf8')) as {
        lesson?: { bytes: number; sha256: string };
      };
      if (existing.lesson?.bytes && existing.lesson?.sha256) lessonInfo = existing.lesson;
    } catch {
      lessonInfo = null;
    }
  }

  let writtenClassroomManifest: string | null = null;
  if (lessonInfo) {
    await writeFile(
      classroomManifestPath,
      encodeJson({
        schema: 'rdk.vision-workshop-classroom.v1',
        lesson: lessonInfo,
        plugin: { bytes: classroom.zip.length, sha256: classroom.sha256 },
      }),
    );
    writtenClassroomManifest = classroomManifestPath;
  }

  const receipt: DistributionBuildReceipt = {
    outputDir,
    studio: {
      filename: 'studio.zip',
      version: studioVersion,
      bytes: studio.zip.length,
      sha256: studio.sha256,
      files: studio.files,
    },
    classroom: {
      filename: 'classroom.zip',
      version: classroomVersion,
      bytes: classroom.zip.length,
      sha256: classroom.sha256,
      files: classroom.files,
    },
    manifestPath,
    classroomManifestPath: writtenClassroomManifest,
  };

  if (options.verify !== false) {
    receipt.verified = await verifyVisionDistribution(outputDir);
  }
  return receipt;
}

function parseCli(argv: string[]) {
  const command = argv[0] === 'verify' ? 'verify' : argv[0] === 'package' ? 'package' : 'package';
  const start = argv[0] === 'verify' || argv[0] === 'package' ? 1 : 0;
  let outputDir: string | undefined;
  let studioVersion: string | undefined;
  let classroomVersion: string | undefined;
  let lessonHtmlPath: string | undefined;
  let noVerify = false;

  for (let i = start; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--output' || arg === '--dir') && argv[i + 1]) outputDir = argv[++i];
    else if (arg === '--studio-version' && argv[i + 1]) studioVersion = argv[++i];
    else if (arg === '--classroom-version' && argv[i + 1]) classroomVersion = argv[++i];
    else if (arg === '--lesson-html' && argv[i + 1]) lessonHtmlPath = argv[++i];
    else if (arg === '--no-verify') noVerify = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage:',
          '  npm run vision:package -- [--output <dir>] [--studio-version 1.5.25] [--classroom-version 1.5.9-rc.28] [--lesson-html <path>]',
          '  npm run vision:verify  -- [--dir <dir>]',
        ].join('\n'),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { command, outputDir, studioVersion, classroomVersion, lessonHtmlPath, noVerify };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cli = parseCli(process.argv.slice(2));
  if (cli.command === 'verify') {
    if (cli.outputDir) {
      const verified = await verifyVisionDistribution(path.resolve(cli.outputDir));
      console.log(JSON.stringify({ ok: true, dir: path.resolve(cli.outputDir), verified }, null, 2));
    } else {
      const scratch = await mkdtemp(path.join(tmpdir(), 'vision-dist-ci-'));
      try {
        const built = await packageVisionDistribution({ outputDir: scratch, verify: true });
        console.log(JSON.stringify({ ok: true, mode: 'ephemeral-build-and-verify', receipt: built }, null, 2));
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }
  } else {
    const built = await packageVisionDistribution({
      outputDir: cli.outputDir ?? path.join(ROOT, 'output', 'vision-distribution'),
      studioVersion: cli.studioVersion,
      classroomVersion: cli.classroomVersion,
      lessonHtmlPath: cli.lessonHtmlPath,
      verify: !cli.noVerify,
    });
    console.log(JSON.stringify({ ok: true, receipt: built }, null, 2));
  }
}
