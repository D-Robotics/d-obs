import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  childEnvironment,
  discoverPlatformRoots,
  inspectPlatformRoot,
  launchCommand,
  publicStatus,
  resolvePlatform,
  supportedRuntime,
} from './learning-platform.mjs';
import { FALLBACK_TOOL, dispatchFallback } from './learning-bridge.mjs';

const dirs = [];
after(async () => { await Promise.all(dirs.map(dir => rm(dir, { recursive: true, force: true }))); });

async function tempDir(prefix = 'rdk-platform-learning-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** Create a minimal fake platform package that satisfies dependency checks. */
async function fakePlatform(root, { withDeps = true } = {}) {
  await mkdir(path.join(root, 'services', 'duck-lab-mcp'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: '@d-robotics/robot-learning-platform',
    version: '9.9.9',
    engines: { node: '>=22.0.0' },
  }));
  await writeFile(path.join(root, 'services', 'duck-lab-mcp', 'server.ts'), '// fixture\n');
  if (withDeps) {
    await mkdir(path.join(root, 'node_modules', 'tsx'), { recursive: true });
    await writeFile(path.join(root, 'node_modules', 'tsx', 'esm.js'), 'module.exports = {};\n');
    await mkdir(path.join(root, 'node_modules', 'rdk-docs-mcp', 'dist'), { recursive: true });
    await writeFile(path.join(root, 'node_modules', 'rdk-docs-mcp', 'dist', 'service.js'), 'module.exports = {};\n');
  }
}

function cleanEnv(home, extra = {}) {
  const env = { ...process.env, HOME: home, ...extra };
  for (const key of ['RDK_RLP_CONFIG', 'RDK_ROBOT_LEARNING_PLATFORM_ROOT', 'RDK_ROBOT_LEARNING_PLATFORM_NODE', 'RDK_ROBOT_LEARNING_PLATFORM_MCP_MODE']) {
    if (!(key in extra)) delete env[key];
  }
  return env;
}

test('supportedRuntime honors platform caret and floor ranges', () => {
  assert.equal(supportedRuntime('^22.22.2 || ^24.15.0 || >=26.0.0', '22.23.4'), true);
  assert.equal(supportedRuntime('^22.22.2 || ^24.15.0 || >=26.0.0', '22.21.0'), false);
  assert.equal(supportedRuntime('^22.22.2 || ^24.15.0 || >=26.0.0', '24.15.0'), true);
  assert.equal(supportedRuntime('^22.22.2 || ^24.15.0 || >=26.0.0', '25.0.0'), false);
  assert.equal(supportedRuntime('^22.22.2 || ^24.15.0 || >=26.0.0', '26.1.0'), true);
});

test('inspectPlatformRoot validates package identity, entry, runtime and dependencies', async () => {
  const home = await tempDir();
  const root = path.join(home, 'robot-learning-demo');
  await mkdir(root, { recursive: true });
  assert.equal(inspectPlatformRoot(root, { env: cleanEnv(home) }).error, 'learning_platform_root_invalid');
  await fakePlatform(root, { withDeps: false });
  const missingDeps = inspectPlatformRoot(root, { env: cleanEnv(home) });
  assert.equal(missingDeps.ok, false);
  assert.equal(missingDeps.error, 'learning_platform_dependencies_missing');
  await fakePlatform(root);
  const good = inspectPlatformRoot(root, { env: cleanEnv(home) });
  assert.equal(good.ok, true);
  assert.equal(good.mode, 'source');
  assert.equal(good.packageVersion, '9.9.9');
  assert.equal(good.nodeVersion, process.versions.node);
  assert.equal(inspectPlatformRoot(path.join(home, 'missing'), { env: cleanEnv(home) }).error, 'learning_platform_root_missing');
});

test('discoverPlatformRoots finds a nearby checkout and resolvePlatform uses config', async () => {
  const home = await tempDir();
  const root = path.join(home, 'projects', 'rdk-robot-learning-platform-public');
  await fakePlatform(root);
  const realRoot = await realpath(root);
  const found = discoverPlatformRoots(cleanEnv(home), home);
  assert.deepEqual(found, [realRoot]);

  const env = cleanEnv(home);
  const notConfigured = resolvePlatform(env, { cwd: home });
  // Discovery still finds the nearby checkout without an explicit config.
  assert.equal(notConfigured.ok, true);
  assert.equal(notConfigured.root, realRoot);

  const isolated = await tempDir();
  const missing = resolvePlatform(cleanEnv(isolated), { cwd: isolated });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'learning_platform_not_configured');
  assert.match(publicStatus(missing).hint, /platform-setup\.mjs configure/);
});

test('resolvePlatform reads ~/.config/rdk-platform/learning.json and maps child env', async () => {
  const home = await tempDir();
  const root = path.join(home, 'rdk-robot-learning-platform');
  await fakePlatform(root);
  const configPath = path.join(home, '.config', 'rdk-platform', 'learning.json');
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(configPath, JSON.stringify({ root, baseUrl: 'https://learning.example.com/robotics-learning', username: 'robot', password: 'fixture-secret' }), { mode: 0o600 });
  const resolution = resolvePlatform(cleanEnv(home), { cwd: home });
  assert.equal(resolution.ok, true);
  assert.equal(resolution.configPath, configPath);
  assert.equal(resolution.packageVersion, '9.9.9');
  const launch = launchCommand(resolution, resolution.config);
  assert.equal(launch.command, process.execPath);
  assert.deepEqual(launch.args, ['--import', resolution.tsx, resolution.entry]);
  assert.equal(launch.cwd, resolution.root);
  assert.equal(launch.env.RDK_SIM2REAL_MCP_BASE_URL, 'https://learning.example.com/robotics-learning');
  assert.equal(launch.env.RDK_SIM2REAL_MCP_USERNAME, 'robot');
  assert.equal(launch.env.RDK_SIM2REAL_MCP_PASSWORD, 'fixture-secret');
  assert.equal(JSON.stringify(publicStatus(resolution)).includes('fixture-secret'), false);
});

test('invalid config and unsupported runtime produce actionable errors', async () => {
  const home = await tempDir();
  const configPath = path.join(home, '.config', 'rdk-platform', 'learning.json');
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(configPath, '{not-json', { mode: 0o600 });
  assert.equal(resolvePlatform(cleanEnv(home), { cwd: home }).error, 'learning_platform_config_invalid');

  const root = path.join(home, 'rdk-robot-learning-platform');
  await fakePlatform(root);
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: '@d-robotics/robot-learning-platform', engines: { node: '>=99.0.0' } }));
  await writeFile(configPath, JSON.stringify({ root }), { mode: 0o600 });
  const unsupported = resolvePlatform(cleanEnv(home), { cwd: home });
  assert.equal(unsupported.error, 'learning_platform_node_unsupported');
  assert.match(unsupported.detail, /does not satisfy/);
});

test('fallback MCP reports status and rejects non-status tools', async () => {
  const home = await tempDir();
  const env = cleanEnv(home);
  const init = dispatchFallback({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, env);
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'rdk-platform-learning');
  const list = dispatchFallback({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, env);
  assert.deepEqual(list.result.tools.map(tool => tool.name), [FALLBACK_TOOL.name]);
  const call = dispatchFallback({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'rdk_platform_status', arguments: {} } }, env);
  assert.equal(call.result.isError, false);
  const payload = JSON.parse(call.result.content[0].text);
  assert.equal(payload.ok, false);
  assert.equal(payload.error, 'learning_platform_not_configured');
  assert.match(payload.hint, /platform-setup\.mjs configure/);
  assert.equal(call.result.structuredContent.error, 'learning_platform_not_configured');
  const denied = dispatchFallback({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'rdk_runs_list', arguments: {} } }, env);
  assert.equal(denied.result.isError, true);
  assert.equal(denied.result.content[0].text, 'learning_platform_connector_not_ready');
  assert.equal(dispatchFallback({ jsonrpc: '2.0', id: 5, method: 'unknown/method', params: {} }, env).error.code, -32601);
});

test('sibling learning platform checkout is detected when present', async () => {
  const candidate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../rdk-robot-learning-platform-public');
  if (!existsSync(candidate)) return;
  const inspected = inspectPlatformRoot(candidate, { env: process.env });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.packageVersion.length > 0, true);
});

test('childEnvironment ignores null config without stringifying values', () => {
  const env = childEnvironment(null, { PATH: '/bin' });
  assert.equal(env.PATH, '/bin');
  assert.equal(env.RDK_SIM2REAL_MCP_BASE_URL, undefined);
});
