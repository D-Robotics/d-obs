#!/usr/bin/env node
/**
 * Local configuration helper for the robot learning platform connector.
 *
 *   node scripts/platform-setup.mjs detect
 *   node scripts/platform-setup.mjs configure --root <checkout> [--node <node>] [--mode source|built] [--base-url <url>]
 *   node scripts/platform-setup.mjs check
 *
 * Writes only ~/.config/rdk-platform/learning.json (0600). Credentials, when needed,
 * are read from RDK_PLATFORM_LEARNING_COOKIE / _USERNAME / _PASSWORD, never argv.
 */
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import {
  discoverPlatformRoots,
  inspectPlatformRoot,
  learningConfigPath,
  platformBaseUrl,
  publicStatus,
  readLegacyBinding,
  readLearningConfig,
  resolvePlatform,
} from '../mcp/learning-platform.mjs';

const COMMANDS = new Set(['detect', 'configure', 'check']);
const FLAGS = new Set(['--root', '--node', '--mode', '--base-url']);

function fail(error, extra = {}, code = 1) {
  process.stdout.write(JSON.stringify({ ok: false, error, ...extra }, null, 2) + '\n');
  process.exitCode = code;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!COMMANDS.has(command)) return { error: 'unknown_command' };
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (!FLAGS.has(flag) || value === undefined || value.startsWith('--')) return { error: 'invalid_arguments', flag };
    if (options[flag] !== undefined) return { error: 'duplicate_argument', flag };
    options[flag] = value;
  }
  return { command, options };
}

function validBaseUrl(raw) {
  try {
    const url = new URL(raw);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function detect(env) {
  const candidates = [];
  const seen = new Set();
  const push = root => { if (typeof root === 'string' && root.trim() && !seen.has(root)) { seen.add(root); candidates.push(root); } };
  const config = readLearningConfig(env);
  const legacy = readLegacyBinding(env);
  push(env.RDK_ROBOT_LEARNING_PLATFORM_ROOT);
  push(config && config.root);
  push(legacy && legacy.root);
  for (const root of discoverPlatformRoots(env)) push(root);
  const node = (env.RDK_ROBOT_LEARNING_PLATFORM_NODE || '').trim() || (config && config.node) || (legacy && legacy.node) || '';
  const results = candidates.map(root => {
    const inspected = inspectPlatformRoot(root, { mode: (config && config.mode) || 'source', node: node || undefined, env });
    return inspected.ok
      ? { ok: true, root: inspected.root, mode: inspected.mode, packageVersion: inspected.packageVersion, nodeVersion: inspected.nodeVersion }
      : { ok: false, root, error: inspected.error, detail: inspected.detail };
  });
  const resolution = resolvePlatform(env);
  process.stdout.write(JSON.stringify({
    ok: results.some(item => item.ok),
    candidates: results,
    current: publicStatus(resolution),
    configPath: learningConfigPath(env),
  }, null, 2) + '\n');
}

function configure(options, env) {
  const root = options['--root'];
  if (!root) return fail('root_required', { hint: 'Usage: configure --root <机器人学习平台仓库路径>' });
  const config = readLearningConfig(env);
  const legacy = readLegacyBinding(env);
  const node = options['--node'] || (config && config.node) || (legacy && legacy.node) || '';
  const mode = options['--mode'] || (config && config.mode) || 'source';
  if (!['source', 'built'].includes(mode)) return fail('mode_invalid');
  if (options['--node'] && !path.isAbsolute(options['--node'])) return fail('node_path_invalid');
  if (options['--base-url'] && !validBaseUrl(options['--base-url'])) return fail('base_url_invalid');
  const inspected = inspectPlatformRoot(root, { mode, node: node || undefined, env });
  if (!inspected.ok) return fail(inspected.error, { detail: inspected.detail });

  const next = {};
  for (const key of ['root', 'node', 'mode', 'baseUrl', 'cookie', 'username', 'password', 'apiPrefix', 'timeoutMs']) {
    if (config && config[key] !== undefined) next[key] = config[key];
  }
  next.root = inspected.root;
  if (node) next.node = node;
  if (mode !== 'source' || next.mode) next.mode = mode;
  if (options['--base-url']) next.baseUrl = options['--base-url'];
  if (env.RDK_PLATFORM_LEARNING_COOKIE) next.cookie = env.RDK_PLATFORM_LEARNING_COOKIE;
  if (env.RDK_PLATFORM_LEARNING_USERNAME) next.username = env.RDK_PLATFORM_LEARNING_USERNAME;
  if (env.RDK_PLATFORM_LEARNING_PASSWORD) next.password = env.RDK_PLATFORM_LEARNING_PASSWORD;

  const target = learningConfigPath(env);
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const temp = target + '.' + randomBytes(6).toString('hex') + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temp, target);
    chmodSync(target, 0o600);
  } catch (error) {
    return fail('config_write_failed', { detail: error.message });
  }
  process.stdout.write(JSON.stringify({
    ok: true,
    configPath: target,
    root: inspected.root,
    mode: inspected.mode,
    node: node || null,
    nodeVersion: inspected.nodeVersion,
    packageVersion: inspected.packageVersion,
    baseUrl: platformBaseUrl(next, env),
    hasCredentials: Boolean(next.cookie || next.username || next.password),
    nextStep: '新开对话或重新启用 robot-learning 连接器，然后调用 rdk_platform_status 核对。',
  }, null, 2) + '\n');
}

async function check(env) {
  const resolution = resolvePlatform(env);
  const status = publicStatus(resolution);
  if (!resolution.ok) {
    process.stdout.write(JSON.stringify({ ok: false, ready: false, resolution: status }, null, 2) + '\n');
    return;
  }
  const baseUrl = platformBaseUrl(resolution.config, env).replace(/\/+$/, '');
  let health;
  try {
    const response = await fetch(baseUrl + '/healthz', { redirect: 'error', signal: AbortSignal.timeout(4000) });
    let body = null;
    try { body = await response.json(); } catch { /* non-JSON body */ }
    health = { reachable: true, httpStatus: response.status, ok: response.ok && (!body || body.ok !== false), ready: body && body.ready === undefined ? response.ok : Boolean(body && body.ready), baseUrl };
  } catch (error) {
    health = { reachable: false, ok: false, baseUrl, error: error.name === 'TimeoutError' ? 'timeout' : 'unreachable' };
  }
  process.stdout.write(JSON.stringify({
    ok: true,
    ready: Boolean(health.ok),
    resolution: { ...status, connected: Boolean(health.ok) },
    health,
  }, null, 2) + '\n');
}

const parsed = parseArgs(process.argv.slice(2));
if (parsed.error) {
  fail(parsed.error, { hint: 'Commands: detect | configure | check. Run with --help for usage.' }, 2);
} else if (parsed.command === 'detect') {
  detect(process.env);
} else if (parsed.command === 'configure') {
  configure(parsed.options, process.env);
} else {
  await check(process.env);
}
