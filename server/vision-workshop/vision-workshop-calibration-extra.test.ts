import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import express from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureObservabilityAccess, resetObservabilityAccessAdapter } from '../monitoring/observability-access-adapter.js';
import { VisionWorkshopService } from './vision-workshop-service.js';
import { VisionDeviceRegistry } from './vision-workshop-device.js';
import { registerVisionWorkshopRoutes, VISION_WORKSHOP_API as API } from './vision-workshop-routes.js';

type ChannelValue = (x: number, y: number, index: number) => number;

function makeRaw(width: number, height: number, fill: ChannelValue): Buffer {
  const raw = Buffer.alloc(width * height * 2);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = (y % 2) * 2 + x % 2;
    raw.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(fill(x, y, index)))), (y * width + x) * 2);
  }
  return raw;
}

/** Synthetic RGGB dot chart: R shifted radially outward, B inward, relative to green. */
function makeDotChart(width: number, height: number, redK = 1.2, blueK = -0.9): Buffer {
  const centers: Array<[number, number]> = [];
  for (let y = 14; y <= height - 10; y += 18) for (let x = 14; x <= width - 10; x += 18) centers.push([x, y]);
  const cx = (width - 1) / 2, cy = (height - 1) / 2, sigma = 3.2;
  const positions = { 0: [0, 0] as [number, number], 1: [0, 1] as [number, number], 2: [1, 0] as [number, number], 3: [1, 1] as [number, number] };
  const fieldOf = (y: number, x: number, index: number) => {
    if (index === 3) return 'B';
    if (index === 0) return 'R';
    return 'G';
  };
  return makeRaw(width, height, (fullX, fullY, index) => {
    const [rowOffset, colOffset] = positions[index as 0 | 1 | 2 | 3];
    const x = 2 * Math.floor(fullX / 2) + colOffset;
    const y = 2 * Math.floor(fullY / 2) + rowOffset;
    const field = fieldOf(fullY, fullX, index);
    const shift = field === 'R' ? redK : field === 'B' ? blueK : 0;
    let value = 0;
    for (const [dx, dy] of centers) {
      const tx = dx + shift * (dx - cx) / cx;
      const ty = dy + shift * (dy - cy) / cy;
      const distance = (x - tx) ** 2 + (y - ty) ** 2;
      if (distance < 16 * sigma * sigma) value += 3200 * Math.exp(-distance / (2 * sigma * sigma));
    }
    return value;
  });
}

test('gamma, noise and CA offline tasks compute SDK-neutral results with explicit SDK-mapping limits', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vision-calibration-extra-'));
  const previous = process.env.RDK_FLYWHEEL_ADMIN_USER_IDS;
  process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = 'extra-alice,extra-bob';
  configureObservabilityAccess({ getSessionSsoUser: req => req.header('x-fixture-owner') ? { id: req.header('x-fixture-owner')! } : null, isMultiUserWebDeployment: () => true, allowsAnonymousLocalOperator: () => false, resolveChatPrincipalAccountId: () => '' });
  const app = express(); app.use(express.json({ limit: '4mb' })); const router = express.Router();
  const service = new VisionWorkshopService({ dataDir: dir });
  registerVisionWorkshopRoutes(router, { getService: () => service, getDevices: () => new VisionDeviceRegistry([]), modelEnabled: () => false });
  app.use(router); const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string'); const origin = 'http://127.0.0.1:' + address.port;
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); await rm(dir, { recursive: true, force: true }); resetObservabilityAccessAdapter(); if (previous === undefined) delete process.env.RDK_FLYWHEEL_ADMIN_USER_IDS; else process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = previous; });
  const headers = { 'x-fixture-owner': 'extra-alice', 'x-rdk-ops-action': 'observability', 'content-type': 'application/json' };
  async function call(path: string, body?: object, status = 200, actor = 'extra-alice') {
    const response = await fetch(origin + API + path, { headers: { ...headers, 'x-fixture-owner': actor }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    const data = await response.json() as any; assert.equal(response.status, status, JSON.stringify(data)); return data;
  }
  const experiment = (await call('/experiments', { title: 'Gamma NP CA synthetic fixtures', goal: 'Known math; no camera or hardware proof', cameraMode: 'fixture-raw12' }, 201)).experiment;
  const base = '/experiments/' + experiment.id;
  const baseMetadata = { width: 64, height: 64, bitDepth: 12, bayer: 'RGGB', packing: 'unpacked16le', stride: 128, blackLevel: 0, whiteLevel: 4095, exposureUs: 1000, gain: 1 };
  async function upload(filename: string, metadata: Record<string, unknown>, raw: Buffer) {
    return (await call(base + '/samples', { filename, metadata, contentBase64: raw.toString('base64') }, 201)).sample as { id: string };
  }
  const material = { source: 'synthetic-fixture' as const, preprocessing: 'sensor_raw_unprocessed' as const, sensorMode: 'fixture-raw12', analogGain: 1 };
  const autoMaterial = { source: 'synthetic-fixture' as const, sensorMode: 'fixture-raw12' };

  // ---- Gamma: parametric LUT, empty inputs ----
  const gammaTask = (await call(base + '/calibration/tasks', { operation: 'gamma', options: { reference: 'srgb', tonePoints: [[0.25, 0.3], [0.75, 0.82]], bitDepth: 12, lutNodes: 129 }, inputs: [] }, 201)).task;
  const gammaDone = (await call(base + '/calibration/tasks/' + gammaTask.id + '/run', {})).task;
  assert.equal(gammaDone.status, 'completed');
  const gammaResult = (await call(base + '/calibration/tasks/' + gammaTask.id + '/result')).result;
  const gammaLut = gammaResult.parameters.values.lut as number[];
  assert.equal(gammaResult.operation, 'gamma'); assert.equal(gammaResult.inputArtifacts.length, 0); assert.equal(gammaResult.hardwareVerification, 'unverified');
  assert.equal(gammaLut.length, 129); assert.equal(gammaLut[0], 0); assert.equal(gammaLut[128], 4095);
  for (let index = 1; index < gammaLut.length; index++) assert.ok(gammaLut[index] >= gammaLut[index - 1], 'LUT must be non-decreasing');
  assert.ok(gammaLut[64] > 0 && gammaLut[64] < 4095);
  const gammaPlan = (await call(base + '/calibration/tasks/' + gammaTask.id + '/apply-plan')).plan;
  assert.equal(gammaPlan.status, 'sdk_mapping_required'); assert.equal(gammaPlan.runtimeMapping.status, 'unavailable');
  assert.equal(gammaPlan.runtimeMapping.reason, 'offline_compute_only_sdk_apply_not_adapted');
  assert.match(gammaPlan.prerequisites.join(' '), /Gamma is a tone\/encoding choice/);
  // Gamma rejects non-empty inputs and unknown references.
  await call(base + '/calibration/tasks', { operation: 'gamma', inputs: [{ sampleId: randomUUID(), capture: { target: 'lens_covered_dark', ...material, exposureUs: 1000 } }] }, 400);
  const badTone = (await call(base + '/calibration/tasks', { operation: 'gamma', options: { reference: 'srgb', tonePoints: [[0.25, 0.7], [0.5, 0.3]], bitDepth: 12 }, inputs: [] }, 201)).task;
  const badRun = await call(base + '/calibration/tasks/' + badTone.id + '/run', {}, 422);
  assert.equal(badRun.error, 'vision_calibration_gamma_tone_points_invalid');

  // ---- Noise profile: dark + two flat levels, frame-to-frame variance fit ----
  const darkIds: string[] = [];
  for (let frame = 0; frame < 3; frame++) {
    darkIds.push((await upload('dark-' + frame + '.raw', { ...baseMetadata, exposureUs: 100, scene: 'dark' }, makeRaw(64, 64, (x, y, index) => [64, 66, 68, 70][index] + ((x * 7 + y * 13 + frame * 29) % 3) - 1))).id);
  }
  async function flatGroup(level: number, exposureUs: number, amplitude: number, count: number) {
    const ids: string[] = [];
    for (let frame = 0; frame < count; frame++) {
      ids.push((await upload('flat-' + level + '-' + frame + '.raw', { ...baseMetadata, exposureUs, scene: 'flat' + level }, makeRaw(64, 64, (x, y, index) => [64, 66, 68, 70][index] + level + ((x * 37 + y * 17 + frame * 29) % (2 * amplitude + 1)) - amplitude))).id);
    }
    return ids;
  }
  const lowFlats = await flatGroup(600, 1000, 2, 2);
  const highFlats = await flatGroup(2400, 4000, 4, 2);
  const capture = (target: string, exposureUs: number, extra: Record<string, unknown> = {}) => ({ target, ...material, exposureUs, ...extra });
  const noiseInputs = [
    ...darkIds.map(sampleId => ({ sampleId, capture: capture('lens_covered_dark', 100, { lightBlocked: true }) })),
    ...lowFlats.map(sampleId => ({ sampleId, capture: capture('neutral_uniform_flat_field', 1000, { illuminantId: 'D65' }) })),
    ...highFlats.map(sampleId => ({ sampleId, capture: capture('neutral_uniform_flat_field', 4000, { illuminantId: 'D65' }) })),
  ];
  const noiseTask = (await call(base + '/calibration/tasks', { operation: 'noise', inputs: noiseInputs, options: { lutSize: 32 } }, 201)).task;
  const noiseDone = (await call(base + '/calibration/tasks/' + noiseTask.id + '/run', {})).task;
  assert.equal(noiseDone.status, 'completed', JSON.stringify(noiseDone));
  const noiseResult = (await call(base + '/calibration/tasks/' + noiseTask.id + '/result')).result;
  for (const channel of ['R', 'Gr', 'Gb', 'B']) {
    const row = noiseResult.parameters.values[channel];
    assert.ok(row.noiseFloorDn > 0 && row.noiseFloorDn < 20, channel + ' floor');
    assert.ok(row.conversionGainDn > 0 && row.conversionGainDn < 5, channel + ' gain');
    assert.equal(noiseResult.parameters.lut.noiseSigmaDn[channel].length, 32);
  }
  const singleLevelInputs = [
    ...darkIds.map(sampleId => ({ sampleId, capture: capture('lens_covered_dark', 100, { lightBlocked: true }) })),
    ...lowFlats.map(sampleId => ({ sampleId, capture: capture('neutral_uniform_flat_field', 1000, { illuminantId: 'D65' }) })),
  ];
  const singleTask = (await call(base + '/calibration/tasks', { operation: 'noise', inputs: singleLevelInputs }, 201)).task;
  const singleRun = await call(base + '/calibration/tasks/' + singleTask.id + '/run', {}, 422);
  assert.equal(singleRun.error, 'vision_calibration_noise_two_flat_field_levels_required');
  const noisePlan = (await call(base + '/calibration/tasks/' + noiseTask.id + '/apply-plan')).plan;
  assert.match(noisePlan.prerequisites.join(' '), /NP coefficients/);

  // ---- CA: dot chart RAW, polynomial lateral shift model ----
  const dotMetadata = { ...baseMetadata, width: 128, height: 128, stride: 256, exposureUs: 1000 };
  const dotSample = await upload('dot-chart.raw', { ...dotMetadata, scene: 'dots' }, makeDotChart(128, 128, 1.2, -0.9));
  const caTask = (await call(base + '/calibration/tasks', { operation: 'ca', inputs: [{ sampleId: dotSample.id, capture: capture('neutral_dot_chart', 1000) }], options: { polynomialOrder: 2, maxResidualPx: 2 } }, 201)).task;
  const caDone = (await call(base + '/calibration/tasks/' + caTask.id + '/run', {})).task;
  assert.equal(caDone.status, 'completed', JSON.stringify(caDone));
  const caResult = (await call(base + '/calibration/tasks/' + caTask.id + '/result')).result;
  assert.ok(caResult.parameters.values.dotCount >= 20);
  for (const [channel, slope] of [['R', 1.2], ['B', -0.9]] as const) {
    const model = caResult.parameters.values[channel];
    assert.equal(model.shiftX.length, 6); assert.equal(model.shiftY.length, 6);
    assert.ok(Math.abs(model.shiftX[1] - slope) < 0.3, channel + ' dx slope ' + model.shiftX[1]);
    assert.ok(Math.abs(model.shiftX[0]) < 0.3, channel + ' dx center');
    assert.ok(model.rmsShiftXPx < 1, channel + ' residual');
  }
  assert.ok(caResult.parameters.values.R.shiftX[1] > 0 && caResult.parameters.values.B.shiftX[1] < 0);
  const caPlan = (await call(base + '/calibration/tasks/' + caTask.id + '/apply-plan')).plan;
  assert.equal(caPlan.status, 'sdk_mapping_required'); assert.match(caPlan.prerequisites.join(' '), /CA output is a polynomial shift model/);

  // ---- Auto chain: gated noise/gamma plus dot-chart CA, backward compatible steps ----
  const autoNoise = (await call(base + '/calibration/auto', { materials: {
    dark: { ...autoMaterial, sampleIds: darkIds },
    flat: { ...autoMaterial, sampleIds: [...lowFlats, ...highFlats], illuminantId: 'D65', luxSamples: [100, 101, 99, 100, 102, 98, 100, 100, 101] },
  }, options: { noise: { lutSize: 16 } } })).auto;
  assert.deepEqual(autoNoise.steps.map((step: any) => step.operation), ['blc', 'lsc', 'noise']);
  assert.equal(autoNoise.steps[0].status, 'completed');
  assert.equal(autoNoise.steps[1].status, 'skipped'); assert.equal(autoNoise.steps[1].error, 'vision_calibration_auto_grid_required');
  assert.equal(autoNoise.steps[2].status, 'completed');
  assert.ok(autoNoise.steps[2].summary.channels.R.noiseFloorDn > 0);

  const autoGammaCa = (await call(base + '/calibration/auto', { materials: { dotChart: { ...autoMaterial, sampleIds: [dotSample.id] } }, options: { gamma: { reference: 'rec709', lutNodes: 65, bitDepth: 10 }, ca: { minDots: 9 } } })).auto;
  assert.deepEqual(autoGammaCa.steps.map((step: any) => step.operation), ['gamma', 'ca']);
  assert.equal(autoGammaCa.steps[0].status, 'completed'); assert.equal(autoGammaCa.steps[0].summary.lutLength, 65); assert.equal(autoGammaCa.steps[0].summary.reference, 'rec709');
  assert.equal(autoGammaCa.steps[1].status, 'completed'); assert.ok(autoGammaCa.steps[1].summary.dotCount >= 20);
  assert.equal(autoGammaCa.steps[0].summary.lutMax, 1023);

  const autoSkipNoise = (await call(base + '/calibration/auto', { materials: { dotChart: { ...autoMaterial, sampleIds: [dotSample.id] } }, engines: { noise: 'numpy' } })).auto;
  assert.equal(autoSkipNoise.steps[0].operation, 'noise'); assert.equal(autoSkipNoise.steps[0].status, 'skipped');
  assert.equal(autoSkipNoise.steps[0].error, 'vision_calibration_auto_noise_materials_required');
  assert.equal(autoSkipNoise.steps[1].operation, 'ca'); assert.equal(autoSkipNoise.steps[1].status, 'completed');
});
