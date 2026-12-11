import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import express from 'express';
import { analyzeVisionCameraResponse, visionCameraResponseInput, type VisionCameraResponseInput } from './vision-workshop-camera-response.js';
import type { VisionCameraFrame } from './vision-workshop-domain-types.js';
import { VisionWorkshopService } from './vision-workshop-service.js';
import { visionCrc32 } from './vision-workshop-export.js';
import { VisionDeviceRegistry } from './vision-workshop-device.js';
import { configureObservabilityAccess, resetObservabilityAccessAdapter } from '../monitoring/observability-access-adapter.js';
import { registerVisionWorkshopRoutes, VISION_WORKSHOP_API as API, VISION_WORKSHOP_MCP as MCP } from './vision-workshop-routes.js';

function png(pixel: number): Buffer {
  const chunk = (kind: string, data: Buffer) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const bytes = Buffer.concat([Buffer.from(kind), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(visionCrc32(bytes));
    return Buffer.concat([length, bytes, crc]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(2); header.writeUInt32BE(1, 4); header[8] = 8;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, pixel, 0]))), chunk('IEND', Buffer.alloc(0))]);
}
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'camera-response-')); const service = new VisionWorkshopService({ dataDir: directory });
  const experiment = await service.createExperiment('sso:alice', { title: 'A1/B/A2 software fixture', goal: 'Output response only', board: 'fixture-board', sensorModel: 'fixture-sensor', sdkVersion: 'fixture-sdk', cameraInterface: 'MIPI', cameraMode: 'fixture-mode' });
  const frames: VisionCameraFrame[] = [];
  for (const [index, pixel] of [170, 172, 174, 151, 153, 155, 171, 172, 173].entries()) frames.push(await service.addCameraFrame('sso:alice', experiment.id, {
    mimeType: 'image/png', adapterId: 'fixture-adapter', scene: 'fixed-text', tuningHash: (index >= 3 && index < 6 ? 'b' : 'a').repeat(64), capturedAt: new Date(Date.UTC(2026, 9, 16, 0, 0, index)).toISOString(),
  }, png(pixel)));
  const input: VisionCameraResponseInput = { baselineFrameIds: frames.slice(0, 3).map(frame => frame.id), candidateFrameIds: frames.slice(3, 6).map(frame => frame.id), restoredFrameIds: frames.slice(6).map(frame => frame.id), roi: { x: 0, y: 0, width: 1, height: 1 } };
  return { directory, service, experimentId: experiment.id, frames, input, cleanup: () => rm(directory, { recursive: true, force: true }) };
}

test('owned actual PNG A1/B/A2 produces hash-bound descriptive output and never accepts quality/restoration', async () => {
  const f = await fixture();
  try {
    const before = JSON.stringify(await f.service.getExperiment('sso:alice', f.experimentId));
    const result = await analyzeVisionCameraResponse(f.service, 'sso:alice', f.experimentId, f.input);
    assert.equal(result.contract, 'rdk.vision-camera-response.v1'); assert.equal(result.baseline.frames.length, 3);
    assert.equal(result.baseline.frames[0].sha256, f.frames[0].hash); assert.equal(result.roi.width, 1);
    assert.ok(Math.abs(result.baseline.meanLuma.mean - 172 / 255) < 1e-12);
    assert.ok(Math.abs(result.candidate.meanLuma.mean - 153 / 255) < 1e-12);
    assert.equal(result.observations.candidateLumaRange, 'below-baseline-range'); assert.equal(result.observations.restoredLumaRangeOverlapsBaseline, true);
    assert.equal(result.qualityAccepted, false); assert.equal(result.qualityVerification, 'unverified'); assert.equal(result.physicalExposureVerified, false); assert.equal(result.fullConfigurationRestorationVerified, false);
    assert.match(result.limitations.join(' '), /No image-quality improvement is accepted/);
    assert.equal(JSON.stringify(await f.service.getExperiment('sso:alice', f.experimentId)), before, 'analysis must not mutate the evidence ledger');
  } finally { await f.cleanup(); }
});

test('response refuses metadata/scope/order mismatches without decoding or silently regrouping', async () => {
  const f = await fixture();
  try {
    const original = await f.service.getExperiment('sso:alice', f.experimentId);
    const mutations: Array<(frames: VisionCameraFrame[]) => void> = [
      frames => { frames[3].adapterId = 'other'; }, frames => { frames[3].scene = 'moved'; }, frames => { frames[3].sdkVersion = 'other'; },
      frames => { frames[3].cameraMode = 'other'; }, frames => { frames[3].width++; }, frames => { frames[3].mimeType = 'image/jpeg'; },
      frames => { frames[3].tuningHash = 'a'.repeat(64); }, frames => { frames[6].tuningHash = 'b'.repeat(64); }, frames => { frames[4].tuningHash = 'c'.repeat(64); },
      frames => { delete frames[3].capturedAt; }, frames => { frames[3].capturedAt = frames[0].capturedAt; }, frames => { delete frames[0].scene; },
      frames => { frames[3].capturedAt = 'bad'; }, frames => { frames[0].sensorModel = undefined; }, frames => { frames[0].tuningHash = undefined; },
    ];
    for (const mutate of mutations) {
      const experiment = structuredClone(original); mutate(experiment.cameraFrames); let reads = 0;
      await assert.rejects(analyzeVisionCameraResponse({ getExperiment: async () => experiment, readCameraFrame: async () => { reads++; throw new Error('must reject before archive read'); } }, 'sso:alice', f.experimentId, f.input), { code: 'vision_response_evidence_mismatch' });
      assert.equal(reads, 0);
    }
    const changed = structuredClone(original); changed.cameraFrames[0].hash = 'c'.repeat(64);
    await assert.rejects(analyzeVisionCameraResponse({ getExperiment: async () => changed, readCameraFrame: (...args) => f.service.readCameraFrame(...args) }, 'sso:alice', f.experimentId, f.input), { code: 'vision_response_evidence_mismatch' });
  } finally { await f.cleanup(); }
});

test('response has bounded unique group selectors, actual ROI validation, ownership and archive hash verification', async () => {
  const f = await fixture();
  try {
    assert.equal(visionCameraResponseInput.safeParse({ ...f.input, metrics: { quality: 1 } }).success, false);
    assert.equal(visionCameraResponseInput.safeParse({ ...f.input, baselineFrameIds: f.input.baselineFrameIds.slice(0, 2) }).success, false);
    assert.equal(visionCameraResponseInput.safeParse({ ...f.input, baselineFrameIds: Array(9).fill('x') }).success, false);
    assert.equal(visionCameraResponseInput.safeParse({ ...f.input, restoredFrameIds: f.input.baselineFrameIds }).success, false);
    await assert.rejects(analyzeVisionCameraResponse(f.service, 'sso:bob', f.experimentId, f.input), { code: 'not_found' });
    const other = await f.service.createExperiment('sso:alice', { title: 'other', goal: 'No cross experiment evidence' });
    await assert.rejects(analyzeVisionCameraResponse(f.service, 'sso:alice', other.id, f.input), { code: 'not_found' });
    await assert.rejects(analyzeVisionCameraResponse(f.service, 'sso:alice', f.experimentId, { ...f.input, roi: { x: 1, y: 0, width: 2, height: 1 } }), { code: 'vision_quality_invalid_roi' });
    await writeFile(join(f.directory, 'assets', f.frames[4].id + '.png'), png(1));
    await assert.rejects(analyzeVisionCameraResponse(f.service, 'sso:alice', f.experimentId, f.input), { code: 'asset_corrupt' });
  } finally { await f.cleanup(); }
});

test('response API and typed MCP are discoverable read-only owned archive operations with no device calls', async () => {
  const f = await fixture(); const previous = process.env.RDK_FLYWHEEL_ADMIN_USER_IDS; process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = 'alice,bob';
  configureObservabilityAccess({ getSessionSsoUser: req => req.header('x-fixture-user') ? { id: req.header('x-fixture-user')! } : null, isMultiUserWebDeployment: () => true, allowsAnonymousLocalOperator: () => false, resolveChatPrincipalAccountId: () => '' });
  const app = express(); app.use(express.json()); const router = express.Router(); let deviceCalls = 0;
  registerVisionWorkshopRoutes(router, { getService: () => f.service, getDevices: () => new VisionDeviceRegistry([{ profile: { id: 'fixture-adapter', label: 'No hardware', board: 'fixture-board', sensorModel: 'fixture-sensor', sdkVersion: 'fixture-sdk', operations: ['capture_frame'] }, execute: async () => { deviceCalls++; throw new Error('No device calls allowed'); } }]) }); app.use(router);
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const address = server.address(); assert.ok(address && typeof address !== 'string'); const origin = 'http://127.0.0.1:' + address.port;
  const headers = (actor = 'alice') => ({ 'content-type': 'application/json', 'x-fixture-user': actor, 'x-rdk-ops-action': 'observability', 'x-rdk-ops-read-only': '1' });
  const query = new URLSearchParams(Object.entries(f.input).map(([key, value]) => [key, JSON.stringify(value)] as [string, string]));
  const url = origin + API + '/experiments/' + f.experimentId + '/response-analysis?' + query;
  const rpc = async (method: string, params: unknown) => {
    const response = await fetch(origin + MCP, { method: 'POST', headers: headers(), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); assert.equal(response.status, 200); return response.json() as Promise<any>;
  };
  try {
    const response = await fetch(url, { headers: headers() }); assert.equal(response.status, 200); const result = await response.json() as any; assert.equal(result.analysis.qualityAccepted, false);
    assert.equal((await fetch(url, { headers: headers('bob') })).status, 404);
    for (const suffix of ['&metrics={}', '&path=/private/file', '&baselineFrameIds=invalid']) assert.equal((await fetch(url + suffix, { headers: headers() })).status, 400);
    const listed = await rpc('tools/list', {}); const tool = listed.result.tools.find((tool: { name: string }) => tool.name === 'vision_camera_response_analyze'); assert.ok(tool); assert.equal(tool.inputSchema.additionalProperties, false); assert.equal(tool.inputSchema.properties.baselineFrameIds.minItems, 3);
    const called = await rpc('tools/call', { name: 'vision_camera_response_analyze', arguments: { experimentId: f.experimentId, ...f.input } }); assert.equal(called.result.isError, false); assert.equal(JSON.parse(called.result.content[0].text).data.analysis.candidate.frames.length, 3);
    const rejected = await rpc('tools/call', { name: 'vision_camera_response_analyze', arguments: { experimentId: f.experimentId, ...f.input, metrics: { pass: true } } }); assert.equal(rejected.result.isError, true);
    assert.equal(deviceCalls, 0);
  } finally {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await f.cleanup(); resetObservabilityAccessAdapter();
    if (previous === undefined) delete process.env.RDK_FLYWHEEL_ADMIN_USER_IDS; else process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = previous;
  }
});
