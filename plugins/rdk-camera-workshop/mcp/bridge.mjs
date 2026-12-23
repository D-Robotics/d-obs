#!/usr/bin/env node
/** Bounded stdio MCP transport for the reviewed d-obs camera tools. Node >= 22. */
import { constants, readFileSync, realpathSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const MAX_INPUT_BYTES = 24 * 1024 * 1024;
const MAX_BYTES = 96 * 1024 * 1024;
const MAX_LIBRARY_BYTES = 16 * 1024 * 1024;
const MAX_CONCURRENT = 4;
const DEFAULT_TIMEOUT_MS = 150_000;
const ENDPOINT = '/api/ops/vision-workshop/mcp';
const REST_ENDPOINT = '/api/ops/observability/vision-workshop';
const modulePath = fileURLToPath(import.meta.url);
const protocols = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const onboarding = process.env.RDK_CAMERA_WORKSHOP_ONBOARDING === '1';
const PLUGIN_VERSION = '1.3.0';
const RESOLVED_PLUGIN_VERSION = (() => {
  if (PLUGIN_VERSION !== '1.3.0') return PLUGIN_VERSION;
  try {
    const parsed = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
    return typeof parsed?.version === 'string' && parsed.version.trim() ? parsed.version.trim() : PLUGIN_VERSION;
  } catch { return PLUGIN_VERSION; }
})();
const connectionTool = {
  name: 'vision_connection_status', description: '只读。检查本机相机服务连接配置（不代表设备在线）。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
};
const versionTool = {
  name: 'vision_plugin_version', description: '只读。返回本插件版本号。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
};
const artifactIdPattern = '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
const artifactId = new RegExp(artifactIdPattern);
const sha256Pattern = '^[a-f0-9]{64}$';
const sha256 = new RegExp(sha256Pattern);
const libraryDownloadTool = {
  name: 'vision_isp_tuning_download',
  description: '只读。按导出回执的 experimentId、artifactId、sha256 保存已校验效果库原文件，返回 Studio 下载入口或本机路径。',
  inputSchema: { type: 'object', properties: {
    experimentId: { type: 'string', pattern: artifactIdPattern },
    artifactId: { type: 'string', pattern: artifactIdPattern },
    sha256: { type: 'string', pattern: sha256Pattern },
    byteLength: { type: 'integer', minimum: 1, maximum: MAX_LIBRARY_BYTES },
  }, required: ['experimentId', 'artifactId', 'sha256'], additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
};
const safeIdPattern = '^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$';
const safeId = new RegExp(safeIdPattern);
const bringupFlowTool = {
  name: 'vision_camera_bringup_flow',
  description: '一键确定性点亮与建基线编排：按安全顺序依次执行 probe（含恢复围栏检查）→ bringup → pipeline_validate → capture_frame（可选）→ controls_get，并在捕获首帧后直接返回 Studio 内联预览图与可调参数清单。任一阶段失败立即停止并返回精确阶段与修复建议，绝不跳过恢复门禁。',
  inputSchema: { type: 'object', properties: {
    experimentId: { type: 'string', pattern: safeIdPattern },
    scene: { type: 'string', minLength: 1, maxLength: 120 },
    captureBaselineFrame: { type: 'boolean' },
    includePreview: { type: 'boolean' },
  }, required: ['experimentId'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
};
const aiDebugPreviewTool = {
  name: 'vision_ai_debug_preview',
  description: '只读。读取指定 AI 调试 Run 的原始帧与最优/终态/最新实拍帧，校验 SHA-256 后合成带亮度/暗部/高光/原尺寸锐度与平坦区噪声差值的竖向前后对照图，直接内联展示在 Studio 聊天界面。',
  inputSchema: { type: 'object', properties: {
    experimentId: { type: 'string', pattern: safeIdPattern },
    runId: { type: 'string', pattern: safeIdPattern },
    compareTarget: { type: 'string', enum: ['best', 'final', 'latest'] },
  }, required: ['experimentId', 'runId'], additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
};
const framePreviewTool = {
  name: 'vision_camera_frame_preview',
  description: '只读。读取当前实验已归档的真实相机帧（frameId）并直接内联展示在 Studio 聊天或 MCP 客户端中，不重新采集。',
  inputSchema: { type: 'object', properties: {
    experimentId: { type: 'string', pattern: safeIdPattern },
    frameId: { type: 'string', pattern: safeIdPattern },
    label: { type: 'string', minLength: 1, maxLength: 120 },
  }, required: ['experimentId', 'frameId'], additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
};
// Deliberately omit vision_workshop_execute: this transport has no arbitrary operation executor.
const TOOL_ARGUMENTS = new Map(Object.entries({
  vision_workshop_capabilities: ['search', 'limit', 'offset'], vision_workshop_runtime_status: [], vision_experiment_list: ['limit', 'offset'],
  vision_experiment_get: ['experimentId'], vision_camera_readiness: ['experimentId'], vision_camera_workflow: ['experimentId'],
  vision_camera_stream_analyze: ['experimentId', 'runIds', 'expectedFps', 'tolerancePercent', 'minimumDurationSeconds'], vision_workshop_delivery: ['experimentId'],
  vision_camera_response_analyze: ['experimentId', 'baselineFrameIds', 'candidateFrameIds', 'restoredFrameIds', 'roi'],
  vision_delivery_target_select: ['experimentId', 'targetId'], vision_acceptance_plan_save: ['experimentId', 'plan'], vision_acceptance_record: ['experimentId', 'record'],
  vision_experiment_create: ['title', 'goal', 'board', 'sensorVendor', 'sensorModel', 'sdkVersion', 'cameraInterface', 'cameraMode', 'targetId'],
  vision_tuning_baseline_import: ['experimentId', 'config', 'rules'],
  vision_camera_knowledge_search: ['q', 'board', 'sensorModel'], vision_camera_knowledge_get: ['knowledgeId', 'section'],
  vision_ai_debug_start: ['experimentId', 'goal', 'maxRounds'],
  vision_ai_debug_status: ['experimentId', 'runId'], vision_ai_debug_cancel: ['experimentId', 'runId'], vision_ai_debug_restore_original: ['experimentId', 'runId'],
  vision_camera_probe: ['experimentId'], vision_pipeline_validate: ['experimentId'], vision_camera_bringup: ['experimentId'],
  vision_camera_capabilities: ['experimentId'],
  vision_camera_preview_start: ['experimentId', 'mode'], vision_camera_preview_stop: ['experimentId'], vision_camera_preview_frame: ['experimentId', 'afterSdkTimestampNs'],
  vision_camera_controls_get: ['experimentId'], vision_camera_controls_set: ['experimentId', 'values'],
  vision_camera_capture_frame: ['experimentId', 'scene', 'candidateId'], vision_raw_capture: ['experimentId', 'scene'],
  vision_isp_generate: ['experimentId', 'goal', 'frameIds', 'targetAnalysisFrameId'], vision_isp_process_raw: ['experimentId', 'sampleId', 'candidateId'],
  vision_isp_apply: ['experimentId', 'candidateId'], vision_isp_restore: ['experimentId', 'baselineId', 'candidateId'],
  vision_image_evaluate: ['experimentId', 'imageId', 'rating', 'notes'],
  vision_image_compare: ['experimentId', 'baselineImageId', 'candidateImageId', 'roi'], vision_workshop_export: ['experimentId', 'includeRaw'],
  vision_isp_tuning_get: ['experimentId'], vision_isp_tuning_load: ['experimentId', 'contentBase64', 'sha256', 'artifactRole', 'artifactId'], vision_isp_tuning_export: ['experimentId'],
  vision_calibration_asset_import: ['experimentId', 'measurement'], vision_calibration_asset_list: ['experimentId'],
  vision_calibration_engines: ['experimentId'],
  vision_calibration_auto: ['experimentId', 'materials', 'engines', 'options'],
  vision_auto_tune_plan: ['experimentId', 'frameId', 'goal'],
  vision_auto_tune_evaluate: ['experimentId', 'beforeFrameId', 'afterFrameId', 'goal'],
  vision_auto_tune_run: ['experimentId', 'goal', 'maxRounds'],
  vision_auto_tune_preview: ['experimentId', 'frameId', 'goal', 'values'],
  vision_auto_tune_review: ['experimentId', 'beforeFrameId', 'afterFrameId'],
  vision_auto_tune_review_submit: ['experimentId', 'reviewId', 'preference', 'confidence', 'notes', 'reviewerId'],
  vision_auto_tune_review_summary: ['experimentId', 'reviewId', 'reveal', 'votes'],
  vision_calibration_task_create: ['experimentId', 'operation', 'engine', 'inputs', 'options'], vision_calibration_task_list: ['experimentId'],
  vision_calibration_task_get: ['experimentId', 'taskId'], vision_calibration_task_run: ['experimentId', 'taskId'],
  vision_calibration_task_result: ['experimentId', 'taskId'], vision_calibration_apply_plan: ['experimentId', 'taskId'],
  vision_calibration_apply: ['experimentId', 'taskId', 'options'],
}));
const READ_ONLY = new Set([
  'vision_workshop_capabilities', 'vision_workshop_runtime_status', 'vision_experiment_list', 'vision_experiment_get',
  'vision_camera_knowledge_search', 'vision_camera_knowledge_get', 'vision_ai_debug_status', 'vision_camera_readiness',
  'vision_camera_workflow', 'vision_camera_stream_analyze', 'vision_camera_response_analyze',
  'vision_workshop_delivery', 'vision_camera_probe', 'vision_pipeline_validate', 'vision_camera_preview_frame', 'vision_camera_controls_get', 'vision_camera_capabilities', 'vision_workshop_export',
  'vision_isp_tuning_get', 'vision_isp_tuning_export', 'vision_calibration_asset_list', 'vision_calibration_task_list',
  'vision_calibration_engines', 'vision_calibration_task_get', 'vision_calibration_task_result', 'vision_calibration_apply_plan',
  'vision_ai_debug_preview', 'vision_camera_frame_preview',
]);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const onlyKeys = (value, allowed) => record(value) && Object.keys(value).every(key => allowed.includes(key));
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
class BridgeError extends Error { constructor(code) { super(code); } }
const fail = code => { throw new BridgeError(code); };
const remediation = {
  camera_setup_node_22_required: '连接自检需要 Node.js 22 或更高版本。升级后重新运行 doctor。',
  camera_bridge_unconfigured: '尚未配置连接。运行 configure，并指定服务 URL、认证类型和已有私有凭据文件。',
  camera_bridge_config_invalid: '连接配置字段不完整：url、auth.type（sso/admin）、credentialFile（绝对路径）为必填，且不含其他字段。',
  camera_bridge_url_invalid: '服务地址须为 HTTPS（本机可为 loopback HTTP），路径以 /api/ops/vision-workshop/mcp 结尾，且不含 query、hash 或内嵌凭据。',
  camera_bridge_timeout_invalid: 'timeoutMs 须为 1–300000 的整数。',
  camera_bridge_private_file_permissions_invalid: '连接配置与凭据文件须由当前用户持有，POSIX 权限为 600。',
  camera_bridge_private_file_inside_package: '将连接配置和凭据移到插件及源码仓库之外。',
  camera_bridge_credential_unavailable: '无法读取配置指向的凭据文件。请检查凭据文件是否存在、当前用户能否读取，再重新运行连接自检。',
  camera_bridge_credential_invalid: '凭据文件为空或含控制字符；在原服务重新导出后重试。',
  camera_bridge_remote_http_401: '认证失效，请在原服务更新凭据后重试。',
  camera_bridge_remote_http_403: '当前身份无权访问该服务，请核对服务权限与入口。',
  camera_bridge_remote_http_404: '当前身份下未找到该记录。请核对原实验和归档 ID。',
  camera_bridge_remote_http_409: '设备或实验存在状态冲突（如恢复未确认、归档额度满或基线变更）。请先调用 vision_camera_readiness / vision_experiment_get 核对后再决定恢复或新建实验。',
  camera_bridge_remote_http_422: '参数未满足当前驱动/SDK 约束或校验失败。请核对 controls_get 范围/量化步进、或检查是否需要先点亮开流（probe → bringup → pipeline_validate）。',
  camera_bridge_remote_http_429: '设备正被另一项操作占用（未写入硬件）。请等待当前操作完成后重试，无需执行恢复。',
  camera_bridge_remote_http_502: '设备执行或回读异常，请先调用 vision_experiment_get / vision_camera_readiness 核对真实状态，切勿盲目重放写操作。',
  camera_bridge_remote_http_503: '相机服务暂时不可用或存储落盘受阻；若为恢复操作返回，请核对回读状态而非重复写硬件。',
  camera_bridge_remote_transport_failed: '无法访问相机服务，请检查服务运行状态、地址和网络。',
  camera_bridge_artifact_integrity_failed: '效果库字节与导出回执不一致。请核对原实验和归档 ID。',
  camera_bridge_artifact_save_failed: '效果库已读取，保存失败。请检查本机下载目录的写权限和可用空间。',
  camera_bridge_frame_integrity_failed: '归档帧图像内容与回执 SHA-256 或 PNG/JPEG 格式不符，已拒绝展示。',
  camera_bridge_frame_unavailable: '当前实验尚无可供预览的归档帧，请先完成拍照或等待 AI 调试采帧。',
  camera_setup_runtime_tool_missing: '服务端缺少运行状态工具，尚不能确认连接可用；升级相机服务后重新自检。',
  camera_setup_runtime_invalid: '运行状态回执为空、格式不符或未返回成功；核对相机服务入口与版本后重新自检。',
  camera_setup_runtime_unavailable: '运行状态工具执行失败；先检查相机服务及当前身份权限，再重新自检。',
};
export function describeError(code) {
  return remediation[code] ?? '检查服务地址、私有文件和认证类型；参阅 README 的连接与自检说明。';
}

export function resolveConfigPath(env = process.env, home = homedir()) {
  return env.RDK_CAMERA_WORKSHOP_CONFIG || path.join(home, '.config', 'rdk-camera-workshop', 'connection.json');
}

async function forbiddenRoot() {
  let current = path.dirname(modulePath);
  for (;;) {
    try { await access(path.join(current, '.git')); return realpath(current); } catch {}
    const parent = path.dirname(current); if (parent === current) break; current = parent;
  }
  return realpath(path.resolve(path.dirname(modulePath), '..'));
}
const within = (root, candidate) => { const relative = path.relative(root, candidate); return relative === '' || !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative); };
async function privateFile(filename, root, maxBytes, kind) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename)) fail('camera_bridge_' + kind + '_path_invalid');
  let handle;
  try {
    const resolved = await realpath(filename);
    if (within(root, resolved)) fail('camera_bridge_private_file_inside_package');
    handle = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    // Windows mode bits do not validate ACLs. The owner must protect both files with private ACLs.
    if (!stat.isFile() || process.platform !== 'win32' && ((stat.mode & 0o777) !== 0o600 || typeof process.getuid === 'function' && stat.uid !== process.getuid())) fail('camera_bridge_private_file_permissions_invalid');
    if (stat.size > maxBytes) fail('camera_bridge_private_file_too_large');
    const bytes = await handle.readFile();
    if (bytes.length > maxBytes) fail('camera_bridge_private_file_too_large');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    fail(kind === 'config' && error?.code === 'ENOENT' ? 'camera_bridge_unconfigured' : 'camera_bridge_' + kind + '_unavailable');
  } finally { await handle?.close().catch(() => {}); }
}
async function connection(filename = resolveConfigPath()) {
  const root = await forbiddenRoot();
  const text = await privateFile(filename, root, 64 * 1024, 'config');
  let config;
  try { config = JSON.parse(text); } catch { fail('camera_bridge_config_invalid'); }
  if (!onlyKeys(config, ['url', 'auth', 'timeoutMs']) || typeof config.url !== 'string'
    || !onlyKeys(config.auth, ['type', 'credentialFile']) || !['admin', 'sso'].includes(config.auth.type)) fail('camera_bridge_config_invalid');
  let url;
  try { url = new URL(config.url); } catch { fail('camera_bridge_url_invalid'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase());
  if (!['https:', 'http:'].includes(url.protocol) || url.protocol === 'http:' && !loopback || url.username || url.password || url.search || url.hash
    || !url.pathname.endsWith(ENDPOINT) || /[\u0000-\u0020\u007f\\?#]/.test(config.url)) fail('camera_bridge_url_invalid');
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) fail('camera_bridge_timeout_invalid');
  const credential = (await privateFile(config.auth.credentialFile, root, 16 * 1024, 'credential')).trim();
  if (!credential || /[\u0000-\u001f\u007f]/.test(credential)) fail('camera_bridge_credential_invalid');
  return { url: url.href, timeoutMs, credential, authType: config.auth.type };
}

// Setup uses the exact runtime checks without returning credentials or contacting the service.
export async function validateConfiguration(filename = resolveConfigPath()) {
  await connection(filename);
  return { status: 'configured' };
}

function redact(value, credential) {
  return JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'string' ? item.split(credential).join('[redacted]') : item));
}
async function boundedBytes(response, controller, limit = MAX_BYTES) {
  if (Number(response.headers.get('content-length')) > limit) { controller.abort(); fail('camera_bridge_remote_response_too_large'); }
  if (!response.body) fail('camera_bridge_remote_response_invalid');
  const reader = response.body.getReader(); const chunks = []; let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > limit) { controller.abort(); await reader.cancel().catch(() => {}); fail('camera_bridge_remote_response_too_large'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, length);
}

function credentialHeaders(config) {
  return { [config.authType === 'admin' ? 'x-admin-token' : 'x-rdk-sso-session']: config.credential };
}

async function saveLibrary(args) {
  const config = await connection();
  const address = new URL(config.url);
  const mount = address.pathname.slice(0, -ENDPOINT.length);
  address.pathname = mount + REST_ENDPOINT + '/experiments/' + args.experimentId + '/vendor-artifacts/' + args.artifactId + '/download';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let bytes;
  try {
    const response = await fetch(address, { redirect: 'error', signal: controller.signal, headers: { accept: 'application/json', ...credentialHeaders(config) } });
    if (!response.ok) {
      await response.body?.cancel();
      fail('camera_bridge_remote_http_' + response.status);
    }
    if (response.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
        response.headers.get('x-vision-sha256') !== args.sha256) {
      await response.body?.cancel();
      fail('camera_bridge_artifact_integrity_failed');
    }
    bytes = await boundedBytes(response, controller, MAX_LIBRARY_BYTES);
    if (!bytes.length || args.byteLength !== undefined && args.byteLength !== bytes.length ||
        createHash('sha256').update(bytes).digest('hex') !== args.sha256) fail('camera_bridge_artifact_integrity_failed');
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    fail('camera_bridge_remote_transport_failed');
  } finally { clearTimeout(timer); }

  const mediaDir = process.env.RDK_CAMERA_WORKSHOP_STUDIO_MEDIA_DIR;
  const studio = mediaDir && path.isAbsolute(mediaDir);
  const directory = studio ? mediaDir : path.join(homedir(), 'Downloads');
  const filename = 'camera-isp-' + args.artifactId + '.json';
  const savedPath = path.join(directory, filename);
  const temporary = path.join(directory, '.camera-isp-' + randomUUID() + '.tmp');
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
    await rename(temporary, savedPath);
  } catch { fail('camera_bridge_artifact_save_failed'); }
  finally { await rm(temporary, { force: true }).catch(() => {}); }
  return { experimentId: args.experimentId, artifactId: args.artifactId, filename, sha256: args.sha256, byteLength: bytes.length,
    ...(studio ? { downloadUrl: '/api/local-files/' + filename } : { savedPath }) };
}

let optionalCodecPromise;
function loadOptionalCodec() {
  if (!optionalCodecPromise) {
    optionalCodecPromise = (async () => {
      for (const rel of ['./isp-codec.mjs', '../../rdk-vision-workshop/mcp/isp-codec.mjs']) {
        try { return await import(new URL(rel, import.meta.url).href); } catch {}
      }
      return null;
    })();
  }
  return optionalCodecPromise;
}

function detectImageMime(bytes) {
  if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71
      && bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  return null;
}

async function fetchArchivedFrame(experimentId, frameId, expectedSha256) {
  const config = await connection();
  const address = new URL(config.url);
  const mount = address.pathname.slice(0, -ENDPOINT.length);
  address.pathname = mount + REST_ENDPOINT + '/experiments/' + encodeURIComponent(experimentId) + '/frames/' + encodeURIComponent(frameId);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let bytes;
  try {
    const response = await fetch(address, { redirect: 'error', signal: controller.signal, headers: { accept: 'image/png, image/jpeg', ...credentialHeaders(config) } });
    if (!response.ok) {
      await response.body?.cancel();
      fail('camera_bridge_remote_http_' + response.status);
    }
    bytes = await boundedBytes(response, controller, 32 * 1024 * 1024);
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    fail('camera_bridge_remote_transport_failed');
  } finally { clearTimeout(timer); }
  const mimeType = detectImageMime(bytes);
  if (!mimeType) fail('camera_bridge_frame_integrity_failed');
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (expectedSha256 && sha256.test(expectedSha256) && digest !== expectedSha256) fail('camera_bridge_frame_integrity_failed');
  return { bytes, mimeType, sha256: digest };
}

function studioPreviewDir() {
  const dir = process.env.RDK_CAMERA_WORKSHOP_STUDIO_MEDIA_DIR || process.env.RDK_VISION_COURSE_STUDIO_MEDIA_DIR;
  return dir && path.isAbsolute(dir) ? dir : null;
}

async function formatVisualResult(statusObj, primaryImage, fallbackImages = [primaryImage]) {
  const mediaDir = studioPreviewDir();
  if (mediaDir && primaryImage?.bytes?.length) {
    try {
      const ext = primaryImage.mimeType === 'image/png' ? '.png' : '.jpg';
      const digest = primaryImage.sha256 || createHash('sha256').update(primaryImage.bytes).digest('hex');
      const filename = 'camera-preview-' + digest.slice(0, 16) + ext;
      const savedPath = path.join(mediaDir, filename);
      const tempPath = path.join(mediaDir, '.camera-preview-' + randomUUID() + '.tmp');
      await mkdir(mediaDir, { recursive: true, mode: 0o700 });
      try {
        await writeFile(tempPath, primaryImage.bytes, { mode: 0o600, flag: 'wx' });
        await rename(tempPath, savedPath);
      } finally { await rm(tempPath, { force: true }).catch(() => {}); }
      return {
        content: [{ type: 'text', text: JSON.stringify({
          ...statusObj,
          __type: 'studio_local_preview',
          ok: statusObj.ok ?? true,
          imageUrl: '/api/local-files/' + filename,
          mimeType: primaryImage.mimeType,
          sha256: digest,
          ...(primaryImage.label ? { label: primaryImage.label } : {}),
        }) }],
        isError: false,
      };
    } catch {
      // Fall through to standard MCP image blocks when Studio media dir is not writable.
    }
  }
  const content = [{ type: 'text', text: JSON.stringify(statusObj) }];
  for (const img of fallbackImages) {
    if (img?.bytes?.length) {
      content.push({ type: 'image', mimeType: img.mimeType, data: img.bytes.toString('base64') });
    }
  }
  return { content, isError: false };
}

function parseRemoteToolPayload(rpcResponse) {
  if (!rpcResponse || rpcResponse.error) {
    return { ok: false, error: rpcResponse?.error?.message ?? 'camera_bridge_remote_rpc_error', raw: rpcResponse };
  }
  const textPart = rpcResponse.result?.content?.find(item => item?.type === 'text')?.text ?? '';
  let parsed = null;
  try { parsed = JSON.parse(textPart); } catch {}
  const isErr = rpcResponse.result?.isError === true || parsed?.ok === false;
  return { ok: !isErr, data: parsed, text: textPart, isError: isErr };
}

async function callRemoteAtom(name, args) {
  const res = await remote({ jsonrpc: '2.0', id: 'bridge-' + randomUUID(), method: 'tools/call', params: { name, arguments: args } });
  return parseRemoteToolPayload(res);
}

function extractFrameRef(payload) {
  if (!record(payload)) return null;
  const f = record(payload.frame) ? payload.frame : record(payload.result?.frame) ? payload.result.frame : payload;
  const frameId = typeof f.frameId === 'string' ? f.frameId : typeof f.id === 'string' ? f.id : undefined;
  const frameHash = typeof f.frameHash === 'string' ? f.frameHash : typeof f.hash === 'string' ? f.hash : typeof f.sha256 === 'string' ? f.sha256 : undefined;
  return frameId ? { frameId, frameHash } : null;
}

function summarizeWritableControls(controlsPayload) {
  const controls = record(controlsPayload?.controls) ? controlsPayload.controls
    : record(controlsPayload?.result?.controls) ? controlsPayload.result.controls
    : record(controlsPayload) ? controlsPayload : {};
  const list = [];
  for (const [name, row] of Object.entries(controls)) {
    if (record(row) && row.writable === true) {
      list.push({
        name,
        value: row.value,
        ...(row.min !== undefined ? { min: row.min } : {}),
        ...(row.max !== undefined ? { max: row.max } : {}),
        ...(row.step !== undefined ? { step: row.step } : {}),
        ...(row.active !== undefined ? { active: row.active } : {}),
      });
    }
  }
  return list;
}

async function runBringupFlow(args) {
  const { experimentId, scene = '点亮首帧基线', captureBaselineFrame = true, includePreview = true } = args;
  const stages = [];

  // Stage 1: Probe & recovery fence safety gate
  const probed = await callRemoteAtom('vision_camera_probe', { experimentId });
  if (!probed.ok) {
    return { content: [{ type: 'text', text: JSON.stringify({
      ok: false, experimentId, failedStage: 'probe', stages: [{ stage: 'probe', status: 'failed', error: probed.error ?? probed.data?.error ?? probed.text }],
      hint: '相机探测失败：请先核对 vision_workshop_runtime_status 与实验绑定的 targetId，确认相机服务在线与硬件连接。',
    }) }], isError: true };
  }
  const facts = record(probed.data?.facts) ? probed.data.facts : record(probed.data?.result?.facts) ? probed.data.result.facts : {};
  if (facts.cleanupRequired === true || facts.writeOutcome === 'unconfirmed') {
    return { content: [{ type: 'text', text: JSON.stringify({
      ok: false, experimentId, failedStage: 'probe_recovery_fence',
      stages: [{ stage: 'probe', status: 'blocked_recovery_required', facts }],
      hint: '设备存在未确认的恢复围栏（cleanupRequired 或 writeOutcome:unconfirmed）：禁止继续点亮或写入，请先调用 vision_camera_readiness 并执行 vision_isp_restore 完成恢复。',
    }) }], isError: true };
  }
  stages.push({ stage: 'probe', status: 'completed', streaming: facts.streaming ?? null });

  // Stage 2: Bringup (runs before pipeline_validate to support X5 HBN cold-start order as well as UVC)
  const brought = await callRemoteAtom('vision_camera_bringup', { experimentId });
  if (!brought.ok) {
    return { content: [{ type: 'text', text: JSON.stringify({
      ok: false, experimentId, failedStage: 'bringup',
      stages: [...stages, { stage: 'bringup', status: 'failed', error: brought.error ?? brought.data?.error ?? brought.text }],
      hint: '相机点亮/开流失败：请查看 MIPI 排线、I2C 总线、X5 镜像/SDK 版本兼容性（imx415-compatibility-and-recovery.md）或核对是否被其他流占用。',
    }) }], isError: true };
  }
  stages.push({ stage: 'bringup', status: 'completed' });

  // Stage 3: Pipeline validate
  const validated = await callRemoteAtom('vision_pipeline_validate', { experimentId });
  if (!validated.ok) {
    return { content: [{ type: 'text', text: JSON.stringify({
      ok: false, experimentId, failedStage: 'pipeline_validate',
      stages: [...stages, { stage: 'pipeline_validate', status: 'failed', error: validated.error ?? validated.data?.error ?? validated.text }],
      hint: '管线校验未通过：相机已尝试点亮但输出流未满足校验条件，请检查 vision_camera_stream_analyze 与设备日志。',
    }) }], isError: true };
  }
  stages.push({ stage: 'pipeline_validate', status: 'completed' });

  // Stage 4: Optional baseline frame capture
  let frameRef = null;
  if (captureBaselineFrame) {
    const captured = await callRemoteAtom('vision_camera_capture_frame', { experimentId, scene });
    if (!captured.ok) {
      return { content: [{ type: 'text', text: JSON.stringify({
        ok: false, experimentId, failedStage: 'capture_frame',
        stages: [...stages, { stage: 'capture_frame', status: 'failed', error: captured.error ?? captured.data?.error ?? captured.text }],
        hint: '点亮与校验通过但首帧抓拍失败：请确认相机未进入休眠或归档额度未满，可调用 vision_camera_readiness 复核。',
      }) }], isError: true };
    }
    frameRef = extractFrameRef(captured.data);
    stages.push({ stage: 'capture_frame', status: 'completed', ...(frameRef ?? {}) });
  }

  // Stage 5: Read actual writable controls for immediate ISP tuning handoff
  const ctrl = await callRemoteAtom('vision_camera_controls_get', { experimentId });
  const writableControls = ctrl.ok ? summarizeWritableControls(ctrl.data) : [];
  stages.push({ stage: 'controls_get', status: ctrl.ok ? 'completed' : 'warning', writableCount: writableControls.length });

  const summary = {
    ok: true,
    experimentId,
    stages,
    ...(frameRef ? { frame: { ...frameRef, scene } } : {}),
    writableControls,
    nextStep: '相机点亮、管线校验与基线采集已完成；可直接调用 vision_ai_debug_start 提交自然语言 ISP 调优目标，并在完成后用 vision_ai_debug_preview 查看前后对比图。',
  };

  if (includePreview && frameRef?.frameId) {
    try {
      const img = await fetchArchivedFrame(experimentId, frameRef.frameId, frameRef.frameHash);
      return formatVisualResult(summary, { ...img, label: '实机点亮首帧 · ' + scene });
    } catch {
      // Keep bringup receipt intact even if preview download fails.
    }
  }
  return { content: [{ type: 'text', text: JSON.stringify(summary) }], isError: false };
}

function formatDebugMetricsFooter(beforeStats, afterStats) {
  if (!record(beforeStats) || !record(afterStats)) return '';
  const parts = [];
  if (typeof beforeStats.meanLuma === 'number' && typeof afterStats.meanLuma === 'number') {
    parts.push(`Y ${(beforeStats.meanLuma * 255).toFixed(0)}->${(afterStats.meanLuma * 255).toFixed(0)}`);
  }
  if (typeof beforeStats.nearBlackRatio === 'number' && typeof afterStats.nearBlackRatio === 'number') {
    parts.push(`DARK ${(beforeStats.nearBlackRatio * 100).toFixed(1)}%->${(afterStats.nearBlackRatio * 100).toFixed(1)}%`);
  }
  if (typeof beforeStats.nearWhiteRatio === 'number' && typeof afterStats.nearWhiteRatio === 'number') {
    parts.push(`CLIP ${(beforeStats.nearWhiteRatio * 100).toFixed(1)}%->${(afterStats.nearWhiteRatio * 100).toFixed(1)}%`);
  }
  if (typeof beforeStats.edgeGradientMean === 'number' && typeof afterStats.edgeGradientMean === 'number') {
    parts.push(`EDGE ${(beforeStats.edgeGradientMean * 255).toFixed(1)}->${(afterStats.edgeGradientMean * 255).toFixed(1)}`);
  }
  if (typeof beforeStats.flatPatchNoiseProxy === 'number' && typeof afterStats.flatPatchNoiseProxy === 'number') {
    parts.push(`NOISE ${(beforeStats.flatPatchNoiseProxy * 255).toFixed(2)}->${(afterStats.flatPatchNoiseProxy * 255).toFixed(2)}`);
  }
  return parts.join(' | ');
}

async function runAiDebugPreview(args) {
  const { experimentId, runId, compareTarget = 'best' } = args;
  const statusRes = await callRemoteAtom('vision_ai_debug_status', { experimentId, runId });
  if (!statusRes.ok) {
    return { content: [{ type: 'text', text: JSON.stringify({
      ok: false, experimentId, runId, error: statusRes.error ?? statusRes.data?.error ?? statusRes.text,
      hint: '读取 AI 调试状态失败：请确认 experimentId 与 runId 属于当前身份。',
    }) }], isError: true };
  }
  const run = record(statusRes.data?.run) ? statusRes.data.run : record(statusRes.data) ? statusRes.data : {};
  const originalFrameId = run.original?.frameId;
  const originalHash = run.original?.frameHash;
  const iterations = Array.isArray(run.iterations) ? run.iterations : [];
  const lastIter = iterations.at(-1);
  const latestObs = lastIter?.after ?? lastIter?.before;
  const bestIter = typeof run.best?.iteration === 'number' ? iterations.find(it => it?.index === run.best.iteration) : undefined;
  const bestObs = bestIter?.before?.frameId === run.best?.frameId ? bestIter.before : bestIter?.after?.frameId === run.best?.frameId ? bestIter.after : undefined;

  let targetKind = compareTarget;
  let targetFrameId = compareTarget === 'final' ? run.final?.frameId
    : compareTarget === 'latest' ? latestObs?.frameId
    : run.best?.frameId;
  let targetHash = compareTarget === 'final' ? run.final?.frameHash
    : compareTarget === 'latest' ? latestObs?.frameHash
    : run.best?.frameHash;
  if (!targetFrameId) {
    targetKind = run.best?.frameId ? 'best' : run.final?.frameId ? 'final' : 'latest';
    targetFrameId = run.best?.frameId ?? run.final?.frameId ?? latestObs?.frameId;
    targetHash = run.best?.frameHash ?? run.final?.frameHash ?? latestObs?.frameHash;
  }
  if (!originalFrameId && !targetFrameId) fail('camera_bridge_frame_unavailable');

  const beforeId = originalFrameId ?? targetFrameId;
  const afterId = targetFrameId ?? originalFrameId;
  const beforeImg = await fetchArchivedFrame(experimentId, beforeId, beforeId === originalFrameId ? originalHash : targetHash);
  const afterImg = afterId === beforeId ? beforeImg : await fetchArchivedFrame(experimentId, afterId, targetHash);

  const beforeStats = iterations[0]?.before?.statistics;
  const afterStats = targetKind === 'best' ? (bestObs?.statistics ?? latestObs?.statistics) : latestObs?.statistics;
  const footerLine = formatDebugMetricsFooter(beforeStats, afterStats);

  const payload = {
    ok: true,
    experimentId,
    runId,
    status: run.status ?? 'unknown',
    adjustmentCount: run.adjustmentCount ?? 0,
    goalSatisfied: run.goalSatisfied ?? false,
    stopReason: run.stopReason ?? null,
    compareTarget: targetKind,
    sameFrame: beforeId === afterId,
    originalFrameId: beforeId,
    targetFrameId: afterId,
    ...(beforeStats && afterStats ? {
      metricsSummary: {
        original: {
          meanLuma: Number(beforeStats.meanLuma.toFixed(4)),
          nearBlackRatio: Number(beforeStats.nearBlackRatio.toFixed(4)),
          nearWhiteRatio: Number(beforeStats.nearWhiteRatio.toFixed(4)),
          ...(typeof beforeStats.edgeGradientMean === 'number' ? { edgeGradientMean: Number(beforeStats.edgeGradientMean.toFixed(5)) } : {}),
          ...(typeof beforeStats.flatPatchNoiseProxy === 'number' ? { flatPatchNoiseProxy: Number(beforeStats.flatPatchNoiseProxy.toFixed(5)) } : {}),
        },
        target: {
          meanLuma: Number(afterStats.meanLuma.toFixed(4)),
          nearBlackRatio: Number(afterStats.nearBlackRatio.toFixed(4)),
          nearWhiteRatio: Number(afterStats.nearWhiteRatio.toFixed(4)),
          ...(typeof afterStats.edgeGradientMean === 'number' ? { edgeGradientMean: Number(afterStats.edgeGradientMean.toFixed(5)) } : {}),
          ...(typeof afterStats.flatPatchNoiseProxy === 'number' ? { flatPatchNoiseProxy: Number(afterStats.flatPatchNoiseProxy.toFixed(5)) } : {}),
        },
      },
    } : {}),
  };

  const codec = await loadOptionalCodec();
  if (codec && beforeId !== afterId) {
    try {
      const decA = codec.decodeImageBuffer(beforeImg.bytes, beforeImg.mimeType === 'image/png' ? '.png' : '.jpg');
      const decB = codec.decodeImageBuffer(afterImg.bytes, afterImg.mimeType === 'image/png' ? '.png' : '.jpg');
      const maxW = 840;
      const scale = decA.width > maxW ? maxW / decA.width : 1;
      const w = Math.max(2, Math.round(decA.width * scale) & ~1);
      const h = Math.max(2, Math.round(decA.height * scale) & ~1);
      const rgbA = (decA.width === w && decA.height === h) ? decA.data : codec.resizeRgbBilinear(decA.width, decA.height, decA.data, w, h);
      const rgbB = (decB.width === w && decB.height === h) ? decB.data : codec.resizeRgbBilinear(decB.width, decB.height, decB.data, w, h);
      const cmp = codec.composeCompareRgb(w, h, rgbA, rgbB, {
        topLabel: 'ORIGINAL CAMERA FRAME',
        bottomLabel: 'AI DEBUG ' + String(targetKind).toUpperCase() + ' (R' + String(run.adjustmentCount ?? 0) + ')',
        barHeight: 34,
        footerLine,
        footerHeight: 28,
      });
      const cmpBytes = codec.encodeJpeg(cmp.width, cmp.height, cmp.data, 90);
      const cmpSha = createHash('sha256').update(cmpBytes).digest('hex');
      return formatVisualResult(
        { ...payload, composedCompare: true },
        { bytes: cmpBytes, mimeType: 'image/jpeg', sha256: cmpSha, label: '真机 AI 调试前后对照（原始 vs ' + targetKind + '）' },
        [{ bytes: cmpBytes, mimeType: 'image/jpeg', sha256: cmpSha }],
      );
    } catch {
      // Fallback gracefully if frame cannot be decoded by pure-JS codec.
    }
  }

  return formatVisualResult(
    { ...payload, composedCompare: false },
    { ...afterImg, label: '真机 AI 调试实拍（' + targetKind + '）' },
    beforeId === afterId ? [afterImg] : [beforeImg, afterImg],
  );
}

async function runFramePreview(args) {
  const img = await fetchArchivedFrame(args.experimentId, args.frameId);
  return formatVisualResult(
    { ok: true, experimentId: args.experimentId, frameId: args.frameId },
    { ...img, label: args.label ?? ('真机归档帧 · ' + args.frameId.slice(0, 8)) },
  );
}

function decodeResponse(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { fail('camera_bridge_remote_response_invalid'); }
}
async function remote(message) {
  const config = await connection(); const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const response = await fetch(config.url, {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'content-type': 'application/json', accept: 'application/json', 'x-rdk-ops-action': 'observability', ...credentialHeaders(config) },
      body: JSON.stringify(message),
    });
    if (!response.ok) fail('camera_bridge_remote_http_' + response.status);
    const data = decodeResponse(await boundedBytes(response, controller));
    if (!record(data) || data.jsonrpc !== '2.0' || data.id !== message.id || (!record(data.result) && !record(data.error))) fail('camera_bridge_remote_response_invalid');
    if (record(data.error)) return rpcError(message.id, Number.isInteger(data.error.code) ? data.error.code : -32002, 'camera_bridge_remote_rpc_error');
    if (message.method === 'tools/list') {
      if (!Array.isArray(data.result.tools)) fail('camera_bridge_remote_response_invalid');
      const names = new Set();
      data.result.tools = data.result.tools.filter(tool => record(tool) && TOOL_ARGUMENTS.has(tool.name) && !names.has(tool.name)
        && typeof tool.description === 'string' && record(tool.inputSchema) && (names.add(tool.name), true));
      data.result.tools = data.result.tools.map(tool => ({ ...tool, annotations: {
        ...(record(tool.annotations) ? tool.annotations : {}), readOnlyHint: READ_ONLY.has(tool.name),
        destructiveHint: !READ_ONLY.has(tool.name), idempotentHint: READ_ONLY.has(tool.name),
      } }));
      if (names.has('vision_isp_tuning_export')) data.result.tools.push(libraryDownloadTool);
      if (names.has('vision_camera_probe') && names.has('vision_camera_bringup') && names.has('vision_pipeline_validate') && names.has('vision_camera_capture_frame')) {
        data.result.tools.push(bringupFlowTool);
      }
      if (names.has('vision_ai_debug_status')) data.result.tools.push(aiDebugPreviewTool);
      if (names.has('vision_camera_capture_frame')) data.result.tools.push(framePreviewTool);
    }
    const result = redact(data, config.credential);
    if (Buffer.byteLength(JSON.stringify(result)) + 1 > MAX_BYTES) fail('camera_bridge_remote_response_too_large');
    return result;
  } catch (error) {
    const code = error instanceof BridgeError ? error.message : 'camera_bridge_remote_transport_failed';
    const text = code + ': ' + describeError(code);
    if (message.method === 'tools/call' && !READ_ONLY.has(message.params?.name)) return rpcError(message.id, -32002, text + ': execution outcome unknown; no automatic retry. Check experiment deviceRuns and actual camera state before another write. Restoration is unconfirmed.');
    return rpcError(message.id, -32002, text);
  } finally { clearTimeout(timer); }
}

let toolChain = Promise.resolve();
async function dispatch(message) {
  if (!record(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string'
    || message.id !== undefined && message.id !== null && typeof message.id !== 'string' && !(typeof message.id === 'number' && Number.isFinite(message.id))) return rpcError(null, -32600, 'invalid json-rpc request');
  // Match the d-obs handler: notifications never execute tools or emit responses.
  if (message.id === undefined || message.id === null) return null;
  const id = message.id; const params = message.params ?? {};
  if (!record(params)) return rpcError(id, -32602, 'invalid params');
  if (message.method === 'initialize') return { jsonrpc: '2.0', id, result: { protocolVersion: protocols.has(params.protocolVersion) ? params.protocolVersion : '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'rdk-camera-workshop-http-bridge', version: RESOLVED_PLUGIN_VERSION }, ...(process.platform === 'win32' ? { instructions: 'Windows file ACLs are not verified by this bridge. Protect the private configuration and credential files with owner-only ACLs.' } : {}) } };
  if (message.method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (message.method === 'tools/list') {
    if (!onlyKeys(params, ['cursor', '_meta'])) return rpcError(id, -32602, 'invalid params');
    let response;
    try { response = await remote({ jsonrpc: '2.0', id, method: message.method, params }); }
    catch (error) {
      if (!onboarding) throw error;
      response = rpcError(id, -32001, error instanceof BridgeError ? error.message : 'camera_bridge_unavailable');
    }
    if (!onboarding) return response;
    // Keep a usable diagnostic entrypoint when remote auth/configuration is missing.
    if (response.error) return { jsonrpc: '2.0', id, result: { tools: [connectionTool, versionTool] } };
    return { ...response, result: { ...response.result, tools: [versionTool, connectionTool, ...response.result.tools] } };
  }
  if (message.method === 'tools/call') {
    if (onboarding && params.name === connectionTool.name) {
      if (!onlyKeys(params, ['name', 'arguments', '_meta']) || !onlyKeys(params.arguments ?? {}, [])) return rpcError(id, -32602, 'invalid params');
      let status;
      try { await validateConfiguration(); status = { configuration: 'configured', service: 'unverified', hardware: 'unverified', next: '运行插件 mcp/setup.mjs doctor，或读取远端 vision_workshop_runtime_status。' }; }
      catch (error) { status = { configuration: 'unavailable', code: error instanceof BridgeError ? error.message : 'camera_bridge_unavailable', hint: describeError(error instanceof BridgeError ? error.message : 'camera_bridge_unavailable'), service: 'unverified', hardware: 'unverified', next: '阅读插件连接与自检说明，使用 mcp/setup.mjs configure 配置私有连接；不要在对话中发送凭据。' }; }
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(status) }], isError: false } };
    }
    if (params.name === versionTool.name) {
      if (!onlyKeys(params, ['name', 'arguments', '_meta']) || !onlyKeys(params.arguments ?? {}, [])) return rpcError(id, -32602, 'invalid params');
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ version: RESOLVED_PLUGIN_VERSION }) }], isError: false } };
    }
    if (params.name === libraryDownloadTool.name) {
      const args = params.arguments;
      if (!onlyKeys(params, ['name', 'arguments', '_meta']) || !onlyKeys(args, ['experimentId', 'artifactId', 'sha256', 'byteLength']) ||
          ![args.experimentId, args.artifactId].every(value => typeof value === 'string' && artifactId.test(value)) ||
          typeof args.sha256 !== 'string' || !sha256.test(args.sha256) ||
          args.byteLength !== undefined && (!Number.isSafeInteger(args.byteLength) || args.byteLength < 1 || args.byteLength > MAX_LIBRARY_BYTES)) {
        return rpcError(id, -32602, 'invalid camera library reference');
      }
      const file = await saveLibrary(args);
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(file) }], isError: false } };
    }
    if (params.name === bringupFlowTool.name) {
      const args = params.arguments;
      if (!onlyKeys(params, ['name', 'arguments', '_meta']) || !onlyKeys(args, ['experimentId', 'scene', 'captureBaselineFrame', 'includePreview']) ||
          typeof args.experimentId !== 'string' || !safeId.test(args.experimentId) ||
          (args.scene !== undefined && (typeof args.scene !== 'string' || !args.scene.trim() || args.scene.length > 120)) ||
          (args.captureBaselineFrame !== undefined && typeof args.captureBaselineFrame !== 'boolean') ||
          (args.includePreview !== undefined && typeof args.includePreview !== 'boolean')) {
        return rpcError(id, -32602, 'invalid camera bringup flow arguments');
      }
      const run = () => runBringupFlow(args).then(result => ({ jsonrpc: '2.0', id, result }));
      const operation = toolChain.then(run, run); toolChain = operation.then(() => {}, () => {}); return operation;
    }
    if (params.name === aiDebugPreviewTool.name) {
      const args = params.arguments;
      if (!onlyKeys(params, ['name', 'arguments', '_meta']) || !onlyKeys(args, ['experimentId', 'runId', 'compareTarget']) ||
          typeof args.experimentId !== 'string' || !safeId.test(args.experimentId) ||
          typeof args.runId !== 'string' || !safeId.test(args.runId) ||
          (args.compareTarget !== undefined && !['best', 'final', 'latest'].includes(args.compareTarget))) {
        return rpcError(id, -32602, 'invalid ai debug preview arguments');
      }
      const run = () => runAiDebugPreview(args).then(result => ({ jsonrpc: '2.0', id, result }));
      const operation = toolChain.then(run, run); toolChain = operation.then(() => {}, () => {}); return operation;
    }
    if (params.name === framePreviewTool.name) {
      const args = params.arguments;
      if (!onlyKeys(params, ['name', 'arguments', '_meta']) || !onlyKeys(args, ['experimentId', 'frameId', 'label']) ||
          typeof args.experimentId !== 'string' || !safeId.test(args.experimentId) ||
          typeof args.frameId !== 'string' || !safeId.test(args.frameId) ||
          (args.label !== undefined && (typeof args.label !== 'string' || !args.label.trim() || args.label.length > 120))) {
        return rpcError(id, -32602, 'invalid frame preview arguments');
      }
      const run = () => runFramePreview(args).then(result => ({ jsonrpc: '2.0', id, result }));
      const operation = toolChain.then(run, run); toolChain = operation.then(() => {}, () => {}); return operation;
    }
    const allowed = TOOL_ARGUMENTS.get(params.name);
    const args = params.arguments ?? {};
    if (!onlyKeys(params, ['name', 'arguments', '_meta']) || !allowed || !onlyKeys(args, allowed)) return rpcError(id, -32602, 'unknown camera tool or invalid arguments');
    // All tool calls are serialized, including read-modify-write camera operations.
    const run = () => remote({ jsonrpc: '2.0', id, method: message.method, params: { name: params.name, arguments: args } });
    const operation = toolChain.then(run, run); toolChain = operation.then(() => {}, () => {}); return operation;
  }
  return rpcError(id, -32601, 'method not found');
}
let outputChain = Promise.resolve();
function output(message) {
  if (!message) return Promise.resolve();
  let line;
  try { line = JSON.stringify(message) + '\n'; } catch { line = JSON.stringify(rpcError(null, -32603, 'camera_bridge_output_invalid')) + '\n'; }
  if (Buffer.byteLength(line) > MAX_BYTES) line = JSON.stringify(rpcError(null, -32603, 'camera_bridge_output_too_large')) + '\n';
  outputChain = outputChain.then(async () => { if (!process.stdout.write(line)) await once(process.stdout, 'drain'); });
  return outputChain;
}
export async function runBridge() {
  const active = new Set();
  const schedule = async bytes => {
    while (active.size >= MAX_CONCURRENT) await Promise.race(active);
    let message;
    try { message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { await output(rpcError(null, -32700, 'parse error')); return; }
    const task = dispatch(message).catch(error => {
      const code = error instanceof BridgeError ? error.message : 'camera_bridge_unavailable';
      return rpcError(message?.id, -32001, code + ': ' + describeError(code));
    }).then(output);
    active.add(task); task.then(() => active.delete(task), () => active.delete(task));
  };
  let pending = Buffer.alloc(0); let oversized = false;
  for await (const chunk of process.stdin) {
    let start = 0;
    for (let end = 0; end <= chunk.length; end++) {
      if (end !== chunk.length && chunk[end] !== 10) continue;
      const fragment = chunk.subarray(start, end);
      if (!oversized) {
        if (pending.length + fragment.length > MAX_INPUT_BYTES) { pending = Buffer.alloc(0); oversized = true; }
        else pending = Buffer.concat([pending, fragment]);
      }
      if (end !== chunk.length) {
        if (oversized) await output(rpcError(null, -32600, 'camera_bridge_input_too_large'));
        else if (pending.length) await schedule(pending);
        pending = Buffer.alloc(0); oversized = false;
      }
      start = end + 1;
    }
  }
  if (oversized) await output(rpcError(null, -32600, 'camera_bridge_input_too_large'));
  else if (pending.length) await schedule(pending);
  await Promise.all(active); await outputChain;
}
// The host may launch the server through an 8.3 short name or another letter case than the module URL, so only canonical forms may be compared.
export function sameModulePath(left, right) {
  try { return path.relative(realpathSync.native(left), realpathSync.native(right)) === ''; } catch { return false; }
}
const isMainEntry = typeof import.meta.main === 'boolean' ? import.meta.main : Boolean(process.argv[1]) && sameModulePath(process.argv[1], modulePath);
if (isMainEntry) {
  runBridge().catch(async () => { await output(rpcError(null, -32603, 'camera_bridge_stdio_failed')).catch(() => {}); process.exitCode = 1; });
}
