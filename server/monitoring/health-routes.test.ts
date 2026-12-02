import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import express from 'express';
import { after, before, test } from 'node:test';
import { createHealthRouter } from './health-routes.js';
import { startConfiguredAiEcosystemGrpcServer } from '../observability/ai-ecosystem-grpc.js';
import { isGovernancePeriodicWorkerDisabled } from '../observability/governance-runtime-service.js';

let server: Server;
let baseUrl = '';
let previousNodeEnv: string | undefined;
let previousDatabaseUrl: string | undefined;

before(async () => {
  previousNodeEnv = process.env.NODE_ENV;
  previousDatabaseUrl = process.env.RDK_CHAT_CREDITS_DB_URL;
  delete process.env.NODE_ENV;
  delete process.env.RDK_CHAT_CREDITS_DB_URL;
  const app = express();
  app.use(createHealthRouter());
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('health test server did not bind');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;
  if (previousDatabaseUrl === undefined) delete process.env.RDK_CHAT_CREDITS_DB_URL;
  else process.env.RDK_CHAT_CREDITS_DB_URL = previousDatabaseUrl;
});

test('healthz is a cheap liveness response and does not require postgres', async () => {
  const response = await fetch(`${baseUrl}/healthz`);
  assert.equal(response.status, 200);
  const body = await response.json() as { ok: boolean; status: string; checks?: unknown };
  assert.equal(body.ok, true);
  assert.equal(body.status, 'alive');
  assert.equal('checks' in body, false);
});

test('readyz is usable in local degraded mode without postgres', async () => {
  const response = await fetch(`${baseUrl}/readyz`);
  assert.equal(response.status, 200);
  const body = await response.json() as { ok: boolean; status: string; role: string; checks: { database: { status: string } } };
  assert.equal(body.ok, true);
  assert.equal(body.status, 'ready');
  assert.equal(body.role, 'primary');
  assert.equal(body.checks.database.status, 'disabled');
});

test('RDK_STANDBY_MODE reports standby role, suppresses OTLP/gRPC port bind, and disables periodic governance cleanup', async () => {
  const prevStandby = process.env.RDK_STANDBY_MODE;
  const prevGrpcPort = process.env.RDK_OTLP_GRPC_PORT;
  try {
    process.env.RDK_STANDBY_MODE = '1';
    process.env.RDK_OTLP_GRPC_PORT = '18094';
    const [hRes, rRes, grpc] = await Promise.all([
      fetch(`${baseUrl}/healthz`),
      fetch(`${baseUrl}/readyz`),
      startConfiguredAiEcosystemGrpcServer(),
    ]);
    assert.equal(hRes.status, 200);
    assert.equal(rRes.status, 200);
    const hBody = await hRes.json() as { role: string };
    const rBody = await rRes.json() as { role: string; status: string };
    assert.equal(hBody.role, 'standby');
    assert.equal(rBody.role, 'standby');
    assert.equal(rBody.status, 'ready');
    assert.equal(grpc, null, 'standby mode must not bind primary OTLP/gRPC port');
    assert.equal(isGovernancePeriodicWorkerDisabled(), true);
  } finally {
    if (prevStandby === undefined) delete process.env.RDK_STANDBY_MODE;
    else process.env.RDK_STANDBY_MODE = prevStandby;
    if (prevGrpcPort === undefined) delete process.env.RDK_OTLP_GRPC_PORT;
    else process.env.RDK_OTLP_GRPC_PORT = prevGrpcPort;
  }
});
