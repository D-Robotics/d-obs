import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { requirePlatformAssistantAccess } from '../server/monitoring/platform-assistant-routes.js';
import { registerPlatformAssistantTaskRoutes } from '../server/monitoring/platform-assistant-task-routes.js';
import { PlatformAssistantTaskService } from '../server/monitoring/platform-assistant-tasks.js';
import { registerPlatformOperations, visiblePlatformOperations, buildPlatformMcpTools } from '../server/monitoring/platform-operations.js';
import { handleMcpJsonRpc } from '../server/observability/agent-mcp.js';
import { configureObservabilityAccess, resetObservabilityAccessAdapter } from '../server/monitoring/observability-access-adapter.js';
// @ts-expect-error Standalone no-dependency plugin is JavaScript.
import { callTool } from '../plugins/d-obs-agent/mcp/bridge.mjs';

test('plugin queries real executor and resumes real persistent assistant task; another credential cannot restore it', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dobs-agent-integration-'));
  const saved = process.env.RDK_CREDITS_ADMIN_TOKEN;
  process.env.RDK_CREDITS_ADMIN_TOKEN = 'plugin-integration-token';
  configureObservabilityAccess({ getSessionSsoUser: () => null, isMultiUserWebDeployment: () => true, allowsAnonymousLocalOperator: () => false, resolveChatPrincipalAccountId: () => '' });
  const router = express.Router();
  const read = 'GET /api/ops/observability/plugin-fixture';
  const write = 'POST /api/ops/observability/plugin-fixture';
  let writes = 0;
  let outputs: unknown[] = [];
  const tasks = new PlatformAssistantTaskService({ stateDir: path.join(directory, 'tasks') });
  registerPlatformAssistantTaskRoutes(router, requirePlatformAssistantAccess, { getTasks: () => tasks, enabled: () => true,
    complete: async () => { assert.ok(outputs.length); return JSON.stringify(outputs.shift()); } });
  router.get('/api/ops/observability/assistant/capabilities', requirePlatformAssistantAccess, (req, res) => res.json({ ok: true, modelEnabled: true, taskPersistenceSupported: true, readOnlyExecutionSupported: true,
    operations: visiblePlatformOperations(router, req).filter(operation => req.header('x-rdk-ops-read-only') !== '1' || !operation.mutating) }));
  router.get('/api/ops/observability/plugin-fixture', requirePlatformAssistantAccess, (_req, res) => res.json({ ok: true, sample: 42, sourceAvailability: { fixture: 'available' } }));
  router.post('/api/ops/observability/plugin-fixture', requirePlatformAssistantAccess, (_req, res) => { writes++; res.json({ ok: true }); });
  router.post('/api/ops/mcp', requirePlatformAssistantAccess, async (req, res) => res.json(await handleMcpJsonRpc(req.body, buildPlatformMcpTools(router, req, res), { name: 'integration', version: '1' })));
  registerPlatformOperations(router, {
    [read]: { tenantAccessible: false, group: 'fixture', description: '查询测试样本' },
    [write]: { tenantAccessible: false, group: 'fixture', description: '更改测试样本' },
  });
  const app = express(); app.use(express.json()); app.use('/dobs', router);
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const config = { prefix: `http://127.0.0.1:${address.port}/dobs`, header: 'x-admin-token', credential: 'plugin-integration-token', timeoutMs: 10000 };
  try {
    const catalog = await callTool('dobs_capabilities', {}, config);
    assert.deepEqual(catalog.operations.map((item: any) => item.id), [read]);
    const queried = await callTool('dobs_query', { operationId: read }, config);
    assert.equal(JSON.parse(queried.content[0].text).data.sample, 42);
    outputs = [{ operation: { id: read } }, { reply: '当前样本值为 42。' }];
    const first = await callTool('dobs_ask', { message: '查询当前样本值' }, config);
    assert.equal(first.taskId, first.task.id); assert.equal(first.operations[0].data.sample, 42);
    outputs = [{ operation: { id: read } }, { reply: '复查样本值仍为 42。' }];
    const followup = await callTool('dobs_ask', { message: '再查一次', taskId: first.taskId }, config);
    assert.equal(followup.taskId, first.taskId); assert.ok(followup.task.history.some((item: any) => item.content === '查询当前样本值'));
    assert.equal((await callTool('dobs_tasks', { taskId: first.taskId }, config)).task.id, first.taskId);
    await assert.rejects(callTool('dobs_query', { operationId: write }, config), /operation_denied/);
    // Change the server's valid credential: same role, different task owner.
    process.env.RDK_CREDITS_ADMIN_TOKEN = 'other-integration-token';
    await assert.rejects(callTool('dobs_tasks', { taskId: first.taskId }, { ...config, credential: 'other-integration-token' }), /http_404/);
    assert.equal(writes, 0);
  } finally {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    if (saved === undefined) delete process.env.RDK_CREDITS_ADMIN_TOKEN; else process.env.RDK_CREDITS_ADMIN_TOKEN = saved;
    resetObservabilityAccessAdapter(); await rm(directory, { recursive: true, force: true });
  }
});
