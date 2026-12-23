import assert from 'node:assert/strict';
import { test, before, after, beforeEach } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, readFile, stat, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { callTool, connectionFromEnv, dispatch, loadConnection, resolveConnection, saveLocalDobsConfig, tools } from './dobs-bridge.mjs';

let server, origin, dir, seen = [], old = false, model = true, redirect = false;
const operation = { id: 'GET /api/ops/observability/test', mutating: false, group: 'test', parameters: {} };
const post = { id: 'POST /api/ops/observability/boards/query', mutating: false, group: 'boards' };
const eventDetail = { id: 'GET /api/ops/observability/events/:eventId', mutating: false, group: '运行链路' };

before(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ url: req.url, headers: req.headers, body: body ? JSON.parse(body) : undefined });
    if (redirect) { res.writeHead(302, { location: origin + '/leak' }); res.end(); return; }
    res.setHeader('content-type', 'application/json');
    if (req.headers['x-admin-token'] !== 'fixture-private-token') { res.writeHead(403); res.end('{}'); return; }
    if (req.url.endsWith('/capabilities')) res.end(JSON.stringify({ ok: true, readOnlyExecutionSupported: !old, taskPersistenceSupported: true, modelEnabled: model, operations: [operation, post, eventDetail] }));
    else if (req.url.endsWith('/chat')) res.end(JSON.stringify({ ok: true, task: { id: 'task-one' }, reply: 'fixture-private-token', operations: [{ id: operation.id, data: { sourceAvailability: { logs: 'unavailable' }, truncated: true } }] }));
    else if (req.url.endsWith('/mcp')) res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'real fixture result' }], isError: false } }));
    else res.end(JSON.stringify({ ok: true, tasks: [], requested: req.url }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  dir = await mkdtemp(path.join(tmpdir(), 'rdk-platform-dobs-'));
  await writeFile(path.join(dir, 'token'), 'fixture-private-token\n', { mode: 0o600 });
  await writeFile(path.join(dir, 'connection.json'), JSON.stringify({ url: origin + '/dobs/api/ops/mcp', auth: { type: 'admin', credentialFile: path.join(dir, 'token') } }), { mode: 0o600 });
});
after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
beforeEach(() => { seen = []; old = false; model = true; redirect = false; });

test('environment config accepts base, prefixed, workbench and full MCP URLs', () => {
  const base = connectionFromEnv({ DOBS_URL: origin + '/dobs', DOBS_TOKEN: 'fixture-private-token' });
  assert.equal(base.url, origin + '/dobs/api/ops/mcp');
  assert.equal(base.prefix, origin + '/dobs');
  assert.equal(base.header, 'x-admin-token');
  assert.equal(connectionFromEnv({ DOBS_URL: origin, DOBS_TOKEN: 't' }).url, origin + '/api/ops/mcp');
  assert.equal(connectionFromEnv({ DOBS_URL: origin + '/dobs/ops-observability', DOBS_TOKEN: 't' }).url, origin + '/dobs/api/ops/mcp');
  assert.equal(connectionFromEnv({ DOBS_URL: origin + '/dobs/api/ops/mcp/', DOBS_TOKEN: 't' }).url, origin + '/dobs/api/ops/mcp');
  const sso = connectionFromEnv({ DOBS_URL: origin, DOBS_TOKEN: 't', DOBS_AUTH_TYPE: 'SSO', DOBS_TENANT: 'team-a' });
  assert.equal(sso.header, 'x-rdk-sso-session');
  assert.equal(sso.tenant, 'team-a');
  assert.equal(connectionFromEnv({ DOBS_URL: '', DOBS_TOKEN: '' }), null);
});

test('environment config rejects unsafe URLs, auth types and partial config', () => {
  assert.throws(() => connectionFromEnv({ DOBS_URL: 'http://example.com/dobs', DOBS_TOKEN: 't' }), /dobs_url_invalid/);
  assert.throws(() => connectionFromEnv({ DOBS_URL: 'https://user:pw@example.com/dobs', DOBS_TOKEN: 't' }), /dobs_url_invalid/);
  assert.throws(() => connectionFromEnv({ DOBS_URL: origin + '/dobs?x=1', DOBS_TOKEN: 't' }), /dobs_url_invalid/);
  assert.throws(() => connectionFromEnv({ DOBS_URL: origin, DOBS_TOKEN: 't', DOBS_AUTH_TYPE: 'basic' }), /dobs_auth_type_invalid/);
  assert.throws(() => connectionFromEnv({ DOBS_URL: origin, DOBS_TOKEN: 't', DOBS_TENANT: 'a b' }), /dobs_tenant_invalid/);
  assert.throws(() => connectionFromEnv({ DOBS_URL: origin }), /dobs_not_configured/);
  assert.throws(() => connectionFromEnv({ DOBS_TOKEN: 't' }), /dobs_not_configured/);
  assert.throws(() => connectionFromEnv({ DOBS_URL: origin, DOBS_TOKEN: 'bad token' }), /dobs_credential_invalid/);
});

test('resolveConnection prefers env and falls back to legacy connection file', async () => {
  const envConfig = await resolveConnection({ DOBS_URL: origin + '/dobs', DOBS_TOKEN: 'fixture-private-token' });
  assert.equal(envConfig.url, origin + '/dobs/api/ops/mcp');
  const fileConfig = await resolveConnection({ DOBS_AGENT_CONFIG: path.join(dir, 'connection.json') });
  assert.equal(fileConfig.url, origin + '/dobs/api/ops/mcp');
  assert.equal(fileConfig.credential, 'fixture-private-token');
  await assert.rejects(resolveConnection({ DOBS_AGENT_CONFIG: path.join(dir, 'missing.json') }), /dobs_not_configured/);
});

test('env connection drives real HTTP status with prefix, auth and read-only headers', async () => {
  const config = connectionFromEnv({ DOBS_URL: origin + '/dobs', DOBS_TOKEN: 'fixture-private-token' });
  const result = await callTool('dobs_status', {}, config);
  assert.equal(result.connected, true);
  assert.equal(result.readOnly, true);
  assert.equal(result.operationCount, 3);
  assert.equal(seen[0].url, '/dobs/api/ops/observability/assistant/capabilities');
  assert.equal(seen[0].headers['x-admin-token'], 'fixture-private-token');
  assert.equal(seen[0].headers['x-rdk-ops-read-only'], '1');
  assert.equal(seen[0].headers['x-rdk-ops-action'], 'observability');
});

test('catalog filtering, exact query and read-only POST keep arguments and MCP failures', async () => {
  const config = connectionFromEnv({ DOBS_URL: origin + '/dobs', DOBS_TOKEN: 'fixture-private-token' });
  const catalog = await callTool('dobs_capabilities', { search: 'events' }, config);
  assert.equal(catalog.operations.length, 1);
  assert.equal(catalog.operations[0].id, eventDetail.id);
  const result = await callTool('dobs_query', { operationId: operation.id, params: { id: 'a' }, query: { limit: 10 } }, config);
  assert.equal(result.isError, false);
  assert.deepEqual(seen.at(-1).body.params.arguments.query, { limit: 10 });
  await callTool('dobs_query', { operationId: post.id, body: { panels: [] } }, config);
  assert.deepEqual(seen.at(-1).body.params.arguments.body, { panels: [] });
  assert.equal(seen.at(-1).headers['x-rdk-ops-read-only'], '1');
});

test('mutations, fabricated operations and unknown arguments never reach the executor', async () => {
  const config = connectionFromEnv({ DOBS_URL: origin + '/dobs', DOBS_TOKEN: 'fixture-private-token' });
  for (const args of [{ operationId: 'DELETE /api/ops/observability/test' }, { operationId: 'GET /unknown' }, { operationId: operation.id, headers: {} }]) {
    await assert.rejects(callTool('dobs_query', args, config), /dobs_(operation_denied|invalid_arguments)/);
  }
  assert.equal(seen.some(req => req.url.endsWith('/mcp')), false);
});

test('old server is refused before query or conversation', async () => {
  const config = connectionFromEnv({ DOBS_URL: origin + '/dobs', DOBS_TOKEN: 'fixture-private-token' });
  old = true;
  await assert.rejects(callTool('dobs_ask', { message: '查询错误' }, config), /read_only_contract/);
  await assert.rejects(callTool('dobs_query', { operationId: operation.id }, config), /read_only_contract/);
  assert.equal(seen.every(req => req.url.endsWith('/capabilities')), true);
});

test('conversation redacts the active credential and resumes tasks', async () => {
  const config = connectionFromEnv({ DOBS_URL: origin + '/dobs', DOBS_TOKEN: 'fixture-private-token' });
  const first = await callTool('dobs_ask', { message: '查询错误' }, config);
  assert.equal(first.reply, '[redacted]');
  assert.equal(first.taskId, 'task-one');
  await callTool('dobs_ask', { message: '然后呢', taskId: first.taskId }, config);
  assert.equal(seen.at(-1).body.taskId, 'task-one');
});

test('unavailable model blocks chat while exact queries remain usable', async () => {
  const config = connectionFromEnv({ DOBS_URL: origin + '/dobs', DOBS_TOKEN: 'fixture-private-token' });
  model = false;
  await assert.rejects(callTool('dobs_ask', { message: '查询' }, config), /model_unavailable/);
  await callTool('dobs_query', { operationId: operation.id }, config);
  assert.equal(seen.some(req => req.url.endsWith('/chat')), false);
});

test('redirects, HTTP failures and missing env configuration surface as real errors', async () => {
  const config = connectionFromEnv({ DOBS_URL: origin + '/dobs', DOBS_TOKEN: 'fixture-private-token' });
  redirect = true;
  await assert.rejects(callTool('dobs_status', {}, config), /dobs_transport_or_response_failed/);
  redirect = false;
  const wrong = connectionFromEnv({ DOBS_URL: origin + '/dobs', DOBS_TOKEN: 'wrong-token' });
  await assert.rejects(callTool('dobs_status', {}, wrong), /dobs_http_403/);
  const saved = { ...process.env };
  try {
    delete process.env.DOBS_URL; delete process.env.DOBS_TOKEN; delete process.env.DOBS_AUTH_TYPE; delete process.env.DOBS_TENANT;
    process.env.DOBS_AGENT_CONFIG = path.join(dir, 'missing.json');
    await assert.rejects(callTool('dobs_status', {}, null), /dobs_not_configured/);
  } finally {
    process.env = saved;
  }
});

test('stdio dispatch exposes five read-only tools and structured errors', async () => {
  assert.equal(tools.length, 5);
  assert.deepEqual(tools.map(item => item.name), ['dobs_status', 'dobs_ask', 'dobs_capabilities', 'dobs_query', 'dobs_tasks']);
  assert.equal(tools.every(item => item.annotations.readOnlyHint === true && item.annotations.destructiveHint === false), true);
  const listed = await dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.equal(listed.result.tools.length, 5);
  const init = await dispatch({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'rdk-platform-dobs');
  const saved = { ...process.env };
  try {
    delete process.env.DOBS_URL; delete process.env.DOBS_TOKEN; delete process.env.DOBS_AUTH_TYPE; delete process.env.DOBS_TENANT;
    process.env.DOBS_AGENT_CONFIG = path.join(dir, 'missing.json');
    const failed = await dispatch({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'dobs_status', arguments: {} } });
    assert.equal(failed.result.isError, true);
    assert.match(failed.result.content[0].text, /dobs_not_configured/);
  } finally {
    process.env = saved;
  }
});

test('saveLocalDobsConfig caches the admin connection as 0600 for onboarding scripts', async () => {
  const cache = path.join(dir, 'cache', 'dobs.json');
  const config = connectionFromEnv({ DOBS_URL: origin + '/dobs', DOBS_TOKEN: 'fixture-private-token', DOBS_AUTH_TYPE: 'admin' });
  const written = await saveLocalDobsConfig(config, { RDK_PLATFORM_DOBS_CONFIG: cache });
  assert.equal(written, cache);
  const info = await stat(cache);
  assert.equal(info.mode & 0o777, 0o600);
  const saved = JSON.parse(await readFile(cache, 'utf8'));
  assert.equal(saved.url, origin + '/dobs');
  assert.equal(saved.authType, 'admin');
  assert.equal(saved.token, 'fixture-private-token');
  assert.equal(saved.updatedAt.length > 10, true);

  // identical connection keeps the existing file (no churn on every tool call)
  const again = await saveLocalDobsConfig(config, { RDK_PLATFORM_DOBS_CONFIG: cache });
  assert.equal(again, cache);
  assert.equal(JSON.parse(await readFile(cache, 'utf8')).updatedAt, saved.updatedAt);

  // opt-out env disables caching
  const other = path.join(dir, 'cache', 'off.json');
  const skipped = await saveLocalDobsConfig(config, { RDK_PLATFORM_DOBS_CONFIG: other, RDK_PLATFORM_NO_DOBS_CACHE: '1' });
  assert.equal(skipped, null);
  await assert.rejects(stat(other));
});
