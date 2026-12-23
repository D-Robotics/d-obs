/**
 * Shared discovery/validation helpers for the robot learning platform MCP.
 * Used by mcp/learning-bridge.mjs and scripts/platform-setup.mjs. No dependencies.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';

export const PACKAGE_NAME = '@d-robotics/robot-learning-platform';
export const DEFAULT_BASE_URL = 'http://127.0.0.1:18102';
export const MCP_SERVER_INFO = { name: 'rdk-platform-learning', version: '1.0.0' };

const CONFIG_KEYS = ['root', 'node', 'mode', 'baseUrl', 'cookie', 'username', 'password', 'apiPrefix', 'timeoutMs'];
const SKIP_DIRS = new Set(['node_modules', 'Library', 'Applications', 'Movies', 'Music', 'Pictures', 'Downloads', 'Public', '.git', '.Trash', '.cache', '.npm']);

export function homeDir(env = process.env) {
  return env.HOME || homedir();
}

export function learningConfigPath(env = process.env) {
  return path.join(homeDir(env), '.config', 'rdk-platform', 'learning.json');
}

export function legacyBindingPath(env = process.env) {
  return path.join(homeDir(env), '.config', 'rdk-robot-learning-platform', 'plugin.json');
}

function readJsonFile(file, limit = 65536) {
  const text = readFileSync(file, 'utf8');
  if (Buffer.byteLength(text) > limit) throw new Error('config_too_large');
  return JSON.parse(text);
}

function isString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateBaseUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { return false; }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
    && !url.username && !url.password && !url.search && !url.hash;
}

function validateConfigFile(file, allowedKeys) {
  let data;
  try { data = readJsonFile(file); } catch { throw new Error('learning_platform_config_invalid'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('learning_platform_config_invalid');
  if (Object.keys(data).some(key => !allowedKeys.includes(key))) throw new Error('learning_platform_config_invalid');
  for (const key of ['root', 'node', 'mode', 'baseUrl', 'cookie', 'username', 'password', 'apiPrefix']) {
    if (data[key] !== undefined && (typeof data[key] !== 'string' || !data[key].trim())) throw new Error('learning_platform_config_invalid');
  }
  if (data.mode !== undefined && !['source', 'built'].includes(data.mode)) throw new Error('learning_platform_config_invalid');
  if (data.baseUrl !== undefined && !validateBaseUrl(data.baseUrl)) throw new Error('learning_platform_config_invalid');
  if (data.timeoutMs !== undefined && (!Number.isSafeInteger(data.timeoutMs) || data.timeoutMs < 1000)) throw new Error('learning_platform_config_invalid');
  return { ...data, source: file };
}

/** Read ~/.config/rdk-platform/learning.json (or RDK_RLP_CONFIG). */
export function readLearningConfig(env = process.env) {
  const candidates = [];
  if (isString(env.RDK_RLP_CONFIG)) candidates.push(env.RDK_RLP_CONFIG);
  candidates.push(learningConfigPath(env));
  for (const file of candidates) {
    if (existsSync(file)) return validateConfigFile(file, CONFIG_KEYS);
  }
  return null;
}

/** Read the existing Studio plugin binding (root and node only). */
export function readLegacyBinding(env = process.env) {
  const file = legacyBindingPath(env);
  if (!existsSync(file)) return null;
  try { return validateConfigFile(file, ['root', 'node']); } catch { return null; }
}

export function isPlatformPackage(directory) {
  try {
    const pkg = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
    return pkg && pkg.name === PACKAGE_NAME ? pkg : null;
  } catch {
    return null;
  }
}

// Interpret the platform's declared ^major floors and >= floors.
export function supportedRuntime(range, version) {
  const current = String(version).split('.').map(Number);
  return String(range || '')
    .split('||')
    .some((clause) => {
      const match = /^(\^|>=)(\d+)\.(\d+)\.(\d+)$/.exec(clause.trim());
      if (!match) return false;
      const floor = match.slice(2).map(Number);
      const atLeast =
        current[0] > floor[0]
        || (current[0] === floor[0] && (current[1] > floor[1] || (current[1] === floor[1] && current[2] >= floor[2])));
      return atLeast && (match[1] === '>=' || current[0] === floor[0]);
    });
}

function nodeVersion(node) {
  if (!node || node === process.execPath) return process.versions.node;
  try {
    return execFileSync(node, ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 5000, maxBuffer: 1024 }).trim();
  } catch {
    return null;
  }
}

/** Validate a candidate platform checkout/package and its runtime requirements. */
export function inspectPlatformRoot(root, options = {}) {
  const env = options.env ?? process.env;
  if (!isString(root) || !path.isAbsolute(root)) return { ok: false, error: 'learning_platform_root_invalid' };
  let realRoot;
  try { realRoot = realpathSync(path.resolve(root)); } catch { return { ok: false, error: 'learning_platform_root_missing' }; }
  const pkg = isPlatformPackage(realRoot);
  if (!pkg) return { ok: false, error: 'learning_platform_root_invalid', detail: `package.json name is not ${PACKAGE_NAME}` };

  const requestedMode = options.mode || 'source';
  const sourceEntry = path.join(realRoot, 'services', 'duck-lab-mcp', 'server.ts');
  const builtEntry = path.join(realRoot, 'dist-server', 'services', 'duck-lab-mcp', 'server.js');
  let mode = requestedMode;
  let entry = mode === 'built' ? builtEntry : sourceEntry;
  if (!existsSync(entry) && requestedMode === 'source' && existsSync(builtEntry)) { mode = 'built'; entry = builtEntry; }
  if (!existsSync(entry)) return { ok: false, error: 'learning_platform_entry_missing', detail: requestedMode === 'built' ? builtEntry : sourceEntry };

  const node = options.node || env.RDK_ROBOT_LEARNING_PLATFORM_NODE || process.execPath;
  const version = nodeVersion(node);
  if (!version) return { ok: false, error: 'learning_platform_node_unavailable', detail: node };
  const engines = pkg.engines && pkg.engines.node;
  if (engines && !supportedRuntime(engines, version)) {
    return { ok: false, error: 'learning_platform_node_unsupported', detail: `node ${version} does not satisfy ${engines}`, nodeVersion: version };
  }

  const require = createRequire(path.join(realRoot, 'package.json'));
  try { require.resolve('rdk-docs-mcp/dist/service.js'); }
  catch { return { ok: false, error: 'learning_platform_dependencies_missing', detail: 'run npm ci in the platform checkout' }; }
  let tsx = null;
  if (mode === 'source') {
    try { tsx = require.resolve('tsx/esm'); }
    catch { return { ok: false, error: 'learning_platform_dependencies_missing', detail: 'run npm ci in the platform checkout' }; }
  }
  return {
    ok: true,
    root: realRoot,
    mode,
    entry,
    tsx,
    node,
    nodeVersion: version,
    engines: engines || null,
    packageVersion: pkg.version || null,
  };
}

/** Search cwd ancestors and nearby directories (home + cwd, depth 3) for the platform checkout. */
export function discoverPlatformRoots(env = process.env, cwd = process.cwd()) {
  const results = [];
  const seen = new Set();
  const consider = (directory) => {
    if (!/robot[-_ ]?learning/i.test(path.basename(directory))) return false;
    try {
      const real = realpathSync(directory);
      if (seen.has(real)) return false;
      seen.add(real);
      if (isPlatformPackage(real)) { results.push(real); return true; }
    } catch { /* unreadable candidate */ }
    return false;
  };

  let current = path.resolve(cwd);
  for (;;) {
    if (consider(current)) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  const bases = [path.resolve(homeDir(env)), path.resolve(cwd)];
  const queue = bases.map(dir => ({ dir, depth: 0 }));
  const visited = new Set();
  let scanned = 0;
  while (queue.length && scanned < 400) {
    const { dir, depth } = queue.shift();
    if (visited.has(dir)) continue;
    visited.add(dir);
    scanned++;
    if (consider(dir)) continue;
    if (depth >= 3) continue;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
    }
  }
  return results;
}

export function hintFor(error) {
  switch (error) {
    case 'learning_platform_not_configured':
      return '运行 node scripts/platform-setup.mjs configure --root <机器人学习平台仓库路径> 写入本地绑定，或设置环境变量 RDK_ROBOT_LEARNING_PLATFORM_ROOT 后重启连接器。';
    case 'learning_platform_config_invalid':
      return '修正或删除 ~/.config/rdk-platform/learning.json 后重试。';
    case 'learning_platform_root_invalid':
    case 'learning_platform_root_missing':
      return '确认 --root 指向 @d-robotics/robot-learning-platform 仓库根目录（含 package.json）。';
    case 'learning_platform_node_unsupported':
      return '安装 package.json engines.node 允许的 Node 版本，或用 --node 指定可执行文件。';
    case 'learning_platform_node_unavailable':
      return '指定的 node 可执行文件不可用，请重新运行 platform-setup.mjs configure --node <路径>。';
    case 'learning_platform_dependencies_missing':
      return '在机器人学习平台仓库运行 npm ci 安装依赖。';
    case 'learning_platform_entry_missing':
      return '确认仓库完整；或运行 npm run build 后使用 built 模式。';
    default:
      return '查看 rdk_platform_status 返回的 detail 字段。';
  }
}

/** Resolve config/env/discovery into a ready-to-spawn platform MCP launch description. */
export function resolvePlatform(env = process.env, options = {}) {
  let config;
  try { config = readLearningConfig(env); }
  catch (error) {
    const code = /^learning_platform_[a-z_]+$/.test(error.message) ? error.message : 'learning_platform_config_invalid';
    return { ok: false, error: code, configPath: learningConfigPath(env), hint: hintFor(code) };
  }
  const legacy = readLegacyBinding(env);
  const explicitRoot = (env.RDK_ROBOT_LEARNING_PLATFORM_ROOT || '').trim() || (config && config.root) || (legacy && legacy.root);
  const node = (env.RDK_ROBOT_LEARNING_PLATFORM_NODE || '').trim() || (config && config.node) || (legacy && legacy.node) || '';
  const mode = (env.RDK_ROBOT_LEARNING_PLATFORM_MCP_MODE || '').trim() || (config && config.mode) || 'source';
  const configPath = config ? config.source : legacy ? legacy.source : learningConfigPath(env);

  const candidates = explicitRoot ? [explicitRoot] : discoverPlatformRoots(env, options.cwd);
  if (!candidates.length) {
    return { ok: false, error: 'learning_platform_not_configured', configPath, searched: true, hint: hintFor('learning_platform_not_configured') };
  }
  const attempts = [];
  for (const candidate of candidates) {
    const inspected = inspectPlatformRoot(candidate, { mode, node: node || undefined, env });
    if (inspected.ok) return { ...inspected, config, configPath };
    attempts.push({ root: candidate, error: inspected.error, detail: inspected.detail });
  }
  const first = attempts[0];
  return {
    ok: false,
    error: first.error,
    detail: first.detail,
    configPath,
    attempts,
    searched: !explicitRoot,
    hint: hintFor(first.error),
  };
}

/** Environment for the spawned platform MCP child; maps optional platform binding to its expected variables. */
export function childEnvironment(config, env = process.env) {
  const out = { ...env };
  const mapping = {
    baseUrl: 'RDK_SIM2REAL_MCP_BASE_URL',
    cookie: 'RDK_SIM2REAL_MCP_COOKIE',
    username: 'RDK_SIM2REAL_MCP_USERNAME',
    password: 'RDK_SIM2REAL_MCP_PASSWORD',
    apiPrefix: 'RDK_SIM2REAL_MCP_API_PREFIX',
    timeoutMs: 'RDK_SIM2REAL_MCP_TIMEOUT_MS',
  };
  for (const [key, name] of Object.entries(mapping)) {
    const value = config ? config[key] : undefined;
    if (value !== undefined && value !== '') out[name] = String(value);
  }
  return out;
}

export function launchCommand(resolution, config) {
  const args = resolution.mode === 'source'
    ? ['--import', resolution.tsx, resolution.entry]
    : [resolution.entry];
  return { command: resolution.node || process.execPath, args, cwd: resolution.root, env: childEnvironment(config) };
}

export function platformBaseUrl(config, env = process.env) {
  return (config && config.baseUrl) || (env.RDK_SIM2REAL_MCP_BASE_URL || '').trim() || DEFAULT_BASE_URL;
}

/** Public status payload; never includes cookie/password. */
export function publicStatus(resolution, extra = {}) {
  if (resolution.ok) {
    return {
      ok: true,
      connected: false,
      restartRequired: false,
      root: resolution.root,
      mode: resolution.mode,
      packageVersion: resolution.packageVersion,
      nodeVersion: resolution.nodeVersion,
      configPath: resolution.configPath,
      ...extra,
    };
  }
  return {
    ok: false,
    error: resolution.error,
    detail: resolution.detail,
    configPath: resolution.configPath,
    attempts: resolution.attempts,
    searched: resolution.searched,
    hint: resolution.hint,
    ...extra,
  };
}
