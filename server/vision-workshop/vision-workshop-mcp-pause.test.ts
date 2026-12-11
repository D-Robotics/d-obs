import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import express from 'express';
import { handleMcpJsonRpc } from '../observability/agent-mcp.js';
import { buildPlatformMcpTools } from '../monitoring/platform-operations.js';
import { VisionDeviceRegistry } from './vision-workshop-device.js';
import { cameraMcpPaused, isCameraMcpOperationPaused } from './vision-workshop-mcp-pause.js';
import { VISION_WORKSHOP_API, VISION_WORKSHOP_MCP, VISION_WORKSHOP_OPERATIONS } from './vision-workshop-operations.js';
import { registerVisionWorkshopRoutes } from './vision-workshop-routes.js';
import { VisionWorkshopService } from './vision-workshop-service.js';

const TOKEN = 'camera-mcp-pause-admin';
const saved: Record<string, string | undefined> = {};
let server: Server | null = null;
let origin = '';
let cameraOperation = '';
let service: VisionWorkshopService;

beforeEach(() => {
  for (const key of ['RDK_CREDITS_ADMIN_TOKEN', 'RDK_CAMERA_MCP_PAUSED']) {
    saved[key] = process.env[key];
  }
  process.env.RDK_CREDITS_ADMIN_TOKEN = TOKEN;
  delete process.env.RDK_CAMERA_MCP_PAUSED;
});

afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((done) => server!.close(() => done()));
    server = null;
  }
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

/** 开关在路由注册时（即进程启动时）读取，因此必须先设开关再启动。 */
async function startApp(): Promise<void> {
  service = new VisionWorkshopService({ dataDir: join(mkdtempSync(join(tmpdir(), 'vision-mcp-pause-')), 'vision') });
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  const router = express.Router();
  registerVisionWorkshopRoutes(router, {
    getService: () => service, getDevices: () => new VisionDeviceRegistry([]), modelEnabled: () => false,
  });
  router.post('/api/ops/mcp', (req, res) => {
    void (async () => {
      try {
        const response = await handleMcpJsonRpc(req.body, buildPlatformMcpTools(router, req, res), { name: 'd-obs-fixture', version: '1.0.0' });
        if (response) res.json(response); else res.status(202).end();
      } catch (error) { res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) }); }
    })();
  });
  app.use(router);
  server = createServer(app);
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
  const address = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${address.port}`;
  cameraOperation = Object.keys(VISION_WORKSHOP_OPERATIONS).find((id) => id.startsWith('GET ')) ?? '';
  assert.ok(cameraOperation.startsWith('GET /api/ops/observability/vision-workshop/'), 'fixture needs a camera operation');
}

const headers = { 'content-type': 'application/json', 'x-admin-token': TOKEN, 'x-rdk-ops-action': 'observability' };
const rpc = (name: string, args: Record<string, unknown>) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
const text = async (response: Response): Promise<string> => {
  const body = await response.text();
  try { return JSON.stringify(JSON.parse(body)); } catch { return body; }
};

test('开关关闭：相机 MCP 入口、REST 工作台与平台能力目录照常', async () => {
  await startApp();
  assert.equal(cameraMcpPaused(), false);
  assert.equal(isCameraMcpOperationPaused(cameraOperation), false);

  const listed = await fetch(origin + VISION_WORKSHOP_MCP, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(listed.status, 200, await listed.text());

  const platform = await fetch(origin + '/api/ops/mcp', { method: 'POST', headers, body: JSON.stringify(rpc('list_platform_capabilities', {})) });
  const platformText = await text(platform);
  assert.match(platformText, new RegExp(cameraOperation.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')), '未暂停时能力目录应包含相机操作');
});

test('开关开启：MCP 入口恒 503，REST 工作台可用，平台 MCP 隐藏并拒绝相机操作', async () => {
  process.env.RDK_CAMERA_MCP_PAUSED = '1';
  await startApp();
  assert.equal(cameraMcpPaused(), true);
  assert.equal(isCameraMcpOperationPaused(cameraOperation), true);
  assert.equal(isCameraMcpOperationPaused('GET /api/ops/observability/incidents'), false);

  for (const method of ['GET', 'POST'] as const) {
    const init: RequestInit = { method, headers };
    if (method === 'POST') init.body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const paused = await fetch(origin + VISION_WORKSHOP_MCP, init);
    assert.equal(paused.status, 503);
    assert.equal(paused.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await paused.json(), { ok: false, error: 'vision_workshop_mcp_paused' });
  }

  const rest = await fetch(`${origin}${VISION_WORKSHOP_API}/experiments`, { headers: { 'x-admin-token': TOKEN } });
  assert.equal(rest.status, 200, '暂停只针对 MCP，REST 工作台必须照常');

  const platform = await fetch(origin + '/api/ops/mcp', { method: 'POST', headers, body: JSON.stringify(rpc('list_platform_capabilities', {})) });
  const platformText = await text(platform);
  assert.doesNotMatch(platformText, /\/api\/ops\/observability\/vision-workshop/, '暂停时能力目录不得出现相机操作');

  const executed = await fetch(origin + '/api/ops/mcp', { method: 'POST', headers, body: JSON.stringify(rpc('execute_platform_operation', { operationId: cameraOperation })) });
  assert.match(await text(executed), /vision_workshop_mcp_paused/);
});

test('开关只认 1 / true，其余取值视为未暂停', () => {
  for (const [raw, expected] of [['1', true], ['true', true], ['TRUE', true], ['0', false], ['', false], ['yes', false]] as const) {
    process.env.RDK_CAMERA_MCP_PAUSED = raw;
    assert.equal(cameraMcpPaused(), expected, `RDK_CAMERA_MCP_PAUSED=${raw}`);
  }
});
