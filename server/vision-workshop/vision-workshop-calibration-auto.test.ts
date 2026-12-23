import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureObservabilityAccess, resetObservabilityAccessAdapter } from '../monitoring/observability-access-adapter.js';
import { VisionWorkshopService } from './vision-workshop-service.js';
import { VisionDeviceRegistry } from './vision-workshop-device.js';
import { registerVisionWorkshopRoutes, VISION_WORKSHOP_API as API } from './vision-workshop-routes.js';

test('auto calibration runs BLC then LSC from archived raw materials and chains black levels', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vision-calibration-auto-'));
  const previous = process.env.RDK_FLYWHEEL_ADMIN_USER_IDS;
  process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = 'auto-alice,auto-bob';
  configureObservabilityAccess({ getSessionSsoUser: req => req.header('x-fixture-owner') ? { id: req.header('x-fixture-owner')! } : null, isMultiUserWebDeployment: () => true, allowsAnonymousLocalOperator: () => false, resolveChatPrincipalAccountId: () => '' });
  const app = express(); app.use(express.json()); const router = express.Router();
  const service = new VisionWorkshopService({ dataDir: dir });
  registerVisionWorkshopRoutes(router, { getService: () => service, getDevices: () => new VisionDeviceRegistry([]), modelEnabled: () => false });
  app.use(router); const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string'); const origin = 'http://127.0.0.1:' + address.port;
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); await rm(dir, { recursive: true, force: true }); resetObservabilityAccessAdapter(); if (previous === undefined) delete process.env.RDK_FLYWHEEL_ADMIN_USER_IDS; else process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = previous; });
  const headers = { 'x-fixture-owner': 'auto-alice', 'x-rdk-ops-action': 'observability', 'content-type': 'application/json' };
  async function call(path: string, body?: object, status = 200, actor = 'auto-alice') {
    const response = await fetch(origin + API + path, { headers: { ...headers, 'x-fixture-owner': actor }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    const data = await response.json() as any; assert.equal(response.status, status, JSON.stringify(data)); return data;
  }
  const experiment = (await call('/experiments', { title: 'Synthetic auto calibration chain', goal: 'Known math solution; no camera or hardware proof', cameraMode: 'fixture-raw12' }, 201)).experiment;
  const base = '/experiments/' + experiment.id;
  const metadata = { width: 64, height: 64, bitDepth: 12, bayer: 'RGGB', packing: 'unpacked16le', stride: 128, blackLevel: 0, whiteLevel: 4095, exposureUs: 1000, gain: 1 };
  async function upload(scene: string, fill: (x: number, y: number, index: number) => number | number[], extra: Record<string, unknown> = {}) {
    const raw = Buffer.alloc(64 * 64 * 2);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const value = fill(x, y, (y % 2) * 2 + x % 2);
      raw.writeUInt16LE(typeof value === 'number' ? value : value[(y % 2) * 2 + x % 2], (y * 64 + x) * 2);
    }
    return (await call(base + '/samples', { filename: scene + '.raw', metadata: { ...metadata, scene, ...extra }, contentBase64: raw.toString('base64') }, 201)).sample;
  }
  const darkIds: string[] = [];
  for (const jitter of [-1, 0, 1]) darkIds.push((await upload('synthetic-dark-' + jitter, (x, y, index) => [64, 66, 68, 70][index] + jitter)).id);
  const flatIds: string[] = [];
  for (const offset of [-2, 0, 2]) flatIds.push((await upload('synthetic-flat-' + offset, () => 800 + offset)).id);
  const material = { sensorMode: 'fixture-raw12', source: 'synthetic-fixture' as const };

  const empty = await fetch(origin + API + base + '/calibration/auto', { method: 'POST', headers, body: JSON.stringify({ materials: {} }) });
  assert.equal(empty.status, 400); assert.equal((await empty.json() as any).error, 'vision_calibration_auto_materials_required');

  const auto = (await call(base + '/calibration/auto', { materials: {
    dark: { ...material, sampleIds: darkIds },
    flat: { ...material, sampleIds: flatIds, illuminantId: 'D65', luxSamples: [100, 101, 99, 100, 102, 98, 100, 100, 101], grid: { rows: 6, cols: 6 } },
  } })).auto;
  assert.equal(auto.schema, 'rdk.vision-calibration-auto.v1'); assert.equal(auto.writesDevice, false); assert.equal(auto.hardwareVerification, 'unverified'); assert.equal(auto.qualityVerification, 'unverified');
  assert.deepEqual(auto.suppliedMaterials, ['dark', 'flat']); assert.equal(auto.steps.length, 2);
  const [blc, lsc] = auto.steps;
  assert.equal(blc.status, 'completed'); assert.equal(blc.operation, 'blc'); assert.equal(blc.engine, 'numpy');
  assert.deepEqual(blc.summary.values, { R: 64, Gr: 66, Gb: 68, B: 70 });
  assert.deepEqual(auto.blackLevels, { R: 64, Gr: 66, Gb: 68, B: 70 });
  assert.equal(lsc.status, 'completed'); assert.equal(lsc.operation, 'lsc');
  assert.deepEqual(lsc.summary.blackLevels, auto.blackLevels);
  assert.deepEqual(lsc.summary.grid, { rows: 6, cols: 6, xCentersNormalized: [0.08333333333333333, 0.25, 0.4166666666666667, 0.5833333333333334, 0.75, 0.9166666666666666].map(v => v), yCentersNormalized: [0.08333333333333333, 0.25, 0.4166666666666667, 0.5833333333333334, 0.75, 0.9166666666666666] });
  assert.equal(lsc.summary.coefficientCount, 144);
  for (const channel of ['R', 'Gr', 'Gb', 'B']) assert.equal((lsc.summary.channelRanges as any)[channel].count, 36);
  assert.match(blc.outputSha256, /^[a-f0-9]{64}$/); assert.match(lsc.outputSha256, /^[a-f0-9]{64}$/);
  assert.equal((await call(base + '/calibration/tasks')).tasks.length, 2);

  const skipped = (await call(base + '/calibration/auto', { materials: {
    flat: { ...material, sampleIds: flatIds, illuminantId: 'D65', luxSamples: [100, 101, 99, 100, 102, 98, 100, 100, 101], grid: { rows: 6, cols: 6 } },
  } })).auto;
  assert.equal(skipped.steps.length, 1); assert.equal(skipped.steps[0].status, 'skipped'); assert.equal(skipped.steps[0].error, 'vision_calibration_auto_black_levels_unavailable');

  const noGrid = (await call(base + '/calibration/auto', { materials: {
    dark: { ...material, sampleIds: darkIds },
    flat: { ...material, sampleIds: flatIds, illuminantId: 'D65', luxSamples: [100, 101, 99, 100, 102, 98, 100, 100, 101] },
  } })).auto;
  assert.equal(noGrid.steps[0].status, 'completed'); assert.equal(noGrid.steps[1].status, 'skipped'); assert.equal(noGrid.steps[1].error, 'vision_calibration_auto_grid_required');

  const noMetadata = await upload('synthetic-no-meta', () => 800, { exposureUs: undefined, gain: undefined });
  const invalid = (await call(base + '/calibration/auto', { materials: { dark: { ...material, sampleIds: [noMetadata.id] } } })).auto;
  assert.equal(invalid.steps.length, 1); assert.equal(invalid.steps[0].status, 'failed'); assert.equal(invalid.steps[0].error, 'vision_calibration_auto_capture_metadata_required'); assert.equal(invalid.steps[0].taskId, undefined);

  const crossOwner = await fetch(origin + API + base + '/calibration/auto', { method: 'POST', headers: { ...headers, 'x-fixture-owner': 'auto-bob' }, body: JSON.stringify({ materials: {} }) });
  assert.equal(crossOwner.status, 404);
});
