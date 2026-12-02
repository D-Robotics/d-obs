import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { after, before, test } from 'node:test';
import {
  classifyBackpressureLane,
  createHeavyRouteBackpressureMiddleware,
  getBackpressureStats,
  getBackupFreshnessSnapshot,
  getEventLoopLagSnapshot,
} from './runtime-resilience.js';

let server: Server;
let baseUrl = '';
let releaseFirstUpload: (() => void) | null = null;

before(async () => {
  const app = express();
  app.use(createHeavyRouteBackpressureMiddleware({ heavyUploadMax: 1, aiInferenceMax: 2 }));
  app.post('/api/ops/observability/data-center/assets/upload', (_req, res) => {
    releaseFirstUpload = () => res.status(200).json({ ok: true });
  });
  app.get('/healthz', (_req, res) => {
    res.status(200).json({ ok: true });
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('failed to bind resilience test server');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  const fn = releaseFirstUpload;
  releaseFirstUpload = null;
  fn?.();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

test('classifyBackpressureLane isolates heavy upload and AI inference routes while sparing core endpoints', () => {
  assert.equal(classifyBackpressureLane('POST', '/api/data-center/ingest/task-1'), 'heavy_upload');
  assert.equal(classifyBackpressureLane('POST', '/api/ops/observability/data-center/assets/upload'), 'heavy_upload');
  assert.equal(
    classifyBackpressureLane('POST', '/api/ops/observability/vision-workshop/experiments/exp-1/samples'),
    'heavy_upload',
  );
  assert.equal(classifyBackpressureLane('POST', '/api/ops/observability/assistant/chat'), 'ai_inference');
  assert.equal(classifyBackpressureLane('POST', '/api/ops/observability/copilot/ask'), 'ai_inference');
  assert.equal(classifyBackpressureLane('GET', '/ops-observability'), null);
  assert.equal(classifyBackpressureLane('GET', '/healthz'), null);
  assert.equal(classifyBackpressureLane('POST', '/v1/traces'), null);
});

test('heavy upload lane sheds excess concurrent uploads with 503 Retry-After while keeping /healthz fast', async () => {
  const firstPromise = fetch(`${baseUrl}/api/ops/observability/data-center/assets/upload`, { method: 'POST' });
  for (let i = 0; i < 30 && !releaseFirstUpload; i += 1) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.ok(releaseFirstUpload, 'first upload should enter handler');

  // Second concurrent upload must be shed immediately
  const shed = await fetch(`${baseUrl}/api/ops/observability/data-center/assets/upload`, { method: 'POST' });
  assert.equal(shed.status, 503);
  assert.equal(shed.headers.get('retry-after'), '2');
  const shedBody = (await shed.json()) as { ok: boolean; error: string; lane: string };
  assert.equal(shedBody.ok, false);
  assert.equal(shedBody.error, 'overload_protection');
  assert.equal(shedBody.lane, 'heavy_upload');

  // Meanwhile core /healthz remains 100% unaffected
  const health = await fetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);

  // Releasing first request restores slot cleanly
  const fn = releaseFirstUpload;
  releaseFirstUpload = null;
  fn?.();
  const firstRes = await firstPromise;
  assert.equal(firstRes.status, 200);
  await new Promise((r) => setTimeout(r, 20));
  const stats = getBackpressureStats();
  assert.equal(stats.heavy_upload.inFlight, 0);
  assert.equal(stats.heavy_upload.rejected, 1);
});

test('getEventLoopLagSnapshot returns numeric non-negative p99/mean/max timings', () => {
  const snap = getEventLoopLagSnapshot(500);
  assert.ok(snap.status === 'up' || snap.status === 'degraded');
  assert.equal(typeof snap.p99Ms, 'number');
  assert.ok(snap.p99Ms >= 0);
  assert.equal(snap.warnThresholdMs, 500);
});

test('getBackupFreshnessSnapshot reports disabled, up, and stale accurately', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'd-obs-backup-snap-'));
  try {
    assert.equal(getBackupFreshnessSnapshot({ backupDir: path.join(tmp, 'missing') }).status, 'disabled');
    assert.equal(getBackupFreshnessSnapshot({ backupDir: tmp }).status, 'stale');

    const dumpFile = path.join(tmp, 'd-obs-db-20261203-010000.dump');
    writeFileSync(dumpFile, Buffer.alloc(4096, 1));
    assert.equal(getBackupFreshnessSnapshot({ backupDir: tmp }).reason, 'missing_sha256');

    writeFileSync(`${dumpFile}.sha256`, 'abc  d-obs-db-20261203-010000.dump\n');
    const fresh = getBackupFreshnessSnapshot({ backupDir: tmp, maxAgeMinutes: 120 });
    assert.equal(fresh.status, 'up');
    assert.equal(fresh.latestFile, 'd-obs-db-20261203-010000.dump');
    assert.equal(fresh.hasSha256, true);

    const old = getBackupFreshnessSnapshot({ backupDir: tmp, maxAgeMinutes: 60, nowMs: Date.now() + 90 * 60_000 });
    assert.equal(old.status, 'stale');
    assert.equal(old.reason, 'backup_stale');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
