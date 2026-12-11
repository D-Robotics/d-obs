import assert from 'node:assert/strict';
import { createServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import express, { type Express } from 'express';
import { installAsyncRouteGuard, unhandledRouteErrorMiddleware } from './async-route-guard.js';

let server: Server | null = null;
let origin = '';
const unhandled: unknown[] = [];
let onUnhandled: ((reason: unknown) => void) | null = null;

async function start(build: (app: Express) => void): Promise<Express> {
  const app = express();
  app.use(express.json());
  build(app);
  return app;
}

async function listen(app: Express): Promise<void> {
  server = createServer(app);
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(() => {
  unhandled.length = 0;
  onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
});

afterEach(async () => {
  if (onUnhandled) process.off('unhandledRejection', onUnhandled);
  onUnhandled = null;
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((done) => server!.close(() => done()));
    server = null;
  }
});

const settle = () => new Promise<void>((done) => setImmediate(() => setImmediate(done)));

test('异步处理器拒绝时返回 500 JSON，而不是让请求挂起', async () => {
  const app = await start((a) => {
    a.get('/boom', async () => { throw new Error('database exploded'); });
    a.get('/fine', async (_req, res) => { res.json({ ok: true }); });
  });
  assert.equal(installAsyncRouteGuard(app).wrapped, 2);
  app.use(unhandledRouteErrorMiddleware());
  await listen(app);

  const response = await fetch(`${origin}/boom`);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, error: 'internal_error' });
  const fine = await fetch(`${origin}/fine`);
  assert.equal(fine.status, 200);
  await settle();
  assert.deepEqual(unhandled, [], '拒绝必须被处理，不得变成 unhandledRejection');
});

test('带状态码的错误保留状态码；5xx 不回显内部信息', async () => {
  const app = await start((a) => {
    a.get('/missing', async () => { throw Object.assign(new Error('run not found'), { status: 404 }); });
    a.get('/unavailable', async () => { throw Object.assign(new Error('secret internal detail'), { status: 503 }); });
  });
  installAsyncRouteGuard(app);
  app.use(unhandledRouteErrorMiddleware());
  await listen(app);

  const missing = await fetch(`${origin}/missing`);
  assert.equal(missing.status, 404);
  const body = (await missing.json()) as { ok: boolean; message: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, 'run not found');

  const unavailable = await fetch(`${origin}/unavailable`);
  assert.equal(unavailable.status, 503);
  const text = await unavailable.text();
  assert.match(text, /service_unavailable/);
  assert.doesNotMatch(text, /secret internal detail/);
});

test('嵌套子路由中的处理器同样受保护，重复安装不重复包裹', async () => {
  const router = express.Router();
  router.get('/nested', async () => { throw new Error('nested failure'); });
  const app = await start((a) => { a.use('/api', router); });
  assert.equal(installAsyncRouteGuard(app).wrapped, 1);
  assert.equal(installAsyncRouteGuard(app).wrapped, 0, '第二次安装不得再包一层');
  app.use(unhandledRouteErrorMiddleware());
  await listen(app);

  const response = await fetch(`${origin}/api/nested`);
  assert.equal(response.status, 500);
  await settle();
  assert.deepEqual(unhandled, []);
});

test('响应完成后才发生的拒绝不影响已返回的响应', async () => {
  const app = await start((a) => {
    a.get('/late', async (_req, res) => {
      res.json({ ok: true });
      await new Promise<void>((done) => setTimeout(done, 5));
      throw new Error('late failure after response');
    });
  });
  installAsyncRouteGuard(app);
  app.use(unhandledRouteErrorMiddleware());
  await listen(app);

  const response = await fetch(`${origin}/late`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  await new Promise<void>((done) => setTimeout(done, 30));
  assert.deepEqual(unhandled, []);
  assert.equal(server?.listening, true, '进程与服务必须保持存活');
});

test('流式响应开始后发生拒绝时中断连接，不留半开流', async () => {
  const app = await start((a) => {
    a.get('/stream', async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      await new Promise<void>((done) => setTimeout(done, 5));
      throw new Error('stream failed');
    });
  });
  installAsyncRouteGuard(app);
  app.use(unhandledRouteErrorMiddleware());
  await listen(app);

  const streamed = await new Promise<{ text: string; complete: boolean }>((resolve) => {
    const request = get(`${origin}/stream`, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { text += chunk; });
      response.on('close', () => resolve({ text, complete: response.complete }));
      response.on('end', () => resolve({ text, complete: response.complete }));
    });
    request.on('error', () => undefined);
  });
  assert.equal(streamed.text, 'data: first\n\n', '已写出的数据照常到达');
  assert.equal(streamed.complete, false, '连接被中断，客户端不会一直等下去');
  await settle();
  assert.deepEqual(unhandled, []);
});

test('错误中间件与同步抛错沿用 Express 自身的处理', async () => {
  const app = await start((a) => {
    a.get('/sync', () => { throw new Error('synchronous failure'); });
  });
  installAsyncRouteGuard(app);
  app.use(unhandledRouteErrorMiddleware());
  await listen(app);

  const response = await fetch(`${origin}/sync`);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, error: 'internal_error' });
});
