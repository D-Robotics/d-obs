import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import express from 'express';
import {
  RobotEpisodeService,
  createRobotEpisodeService,
} from './robot-episode-service.js';
import {
  registerRobotEpisodeRoutes,
  ROBOT_EPISODE_API as API,
  ROBOT_EPISODE_CONTRACT,
  ROBOT_EPISODE_OPERATIONS,
  type RobotEpisodeRouteOptions,
} from './robot-episode-routes.js';
import { configureObservabilityAccess, resetObservabilityAccessAdapter } from './observability-access-adapter.js';
import { listPlatformOperations } from './platform-operations.js';

let server: Server;
let origin: string;
let directory: string;
let service: RobotEpisodeService;
let saved: Record<string, string | undefined>;

const skillBody = {
  skillId: 'pick_place',
  version: '1.2.0',
  parameters: { speed_scale: { type: 'number', minimum: 0.1, maximum: 1 } },
  preconditions: ['相机已标定'],
  errorCodes: [{ code: 'E_GRASP_EMPTY', description: '未夹到物体', retryable: true }],
  timeoutMs: 30_000,
  retry: { maxAttempts: 2, backoffMs: 500, idempotent: false },
  safety: { approval: 'operator', emergencyStop: true },
};
const episodeBody = {
  episodeId: 'ep-http-1',
  robotId: 'robot-arm-01',
  skillId: 'pick_place',
  skillVersion: '1.2.0',
  environment: 'real',
  startedAt: '2026-12-22T10:00:00.000Z',
  endedAt: '2026-12-22T10:00:02.000Z',
  status: 'failed',
  failureType: 'grasp_failed',
  recoveryCount: 1,
};

async function start(options: RobotEpisodeRouteOptions = {}) {
  const app = express();
  app.use(express.json({ strict: false }));
  app.use((req, _res, next) => {
    if (req.header('x-fixture-tenant') === '1') {
      req.opsTenantAccess = { tenantId: 'tenant-a', displayName: 'Tenant A', source: 'member', role: 'owner' };
    }
    next();
  });
  const router = express.Router();
  registerRobotEpisodeRoutes(router, { service, ...options });
  app.use('/prefix', router);
  app.use(router);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  origin = `http://127.0.0.1:${address.port}`;
  return router;
}

beforeEach(async () => {
  saved = {
    RDK_CREDITS_ADMIN_TOKEN: process.env.RDK_CREDITS_ADMIN_TOKEN,
    RDK_FLYWHEEL_ADMIN_USER_IDS: process.env.RDK_FLYWHEEL_ADMIN_USER_IDS,
  };
  process.env.RDK_CREDITS_ADMIN_TOKEN = 'fixture-admin';
  process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = 'alice,bob';
  configureObservabilityAccess({
    getSessionSsoUser: (req) => {
      const id = req.header('x-fixture-user');
      return id ? { id, email: 'same@example.invalid' } : null;
    },
    isMultiUserWebDeployment: () => true,
    allowsAnonymousLocalOperator: () => false,
    resolveChatPrincipalAccountId: () => '',
  });
  directory = await mkdtemp(join(tmpdir(), 'd-obs-robot-episode-http-'));
  service = createRobotEpisodeService({ stateDir: directory });
});

afterEach(async () => {
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (directory) await rm(directory, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  resetObservabilityAccessAdapter();
});

function headers(user = 'alice', extra: Record<string, string> = {}) {
  return { 'content-type': 'application/json', 'x-fixture-user': user, 'x-rdk-ops-action': 'observability', ...extra };
}
function get(path: string, user = 'alice', extra: Record<string, string> = {}) {
  return fetch(origin + API + path, { headers: headers(user, extra) });
}
function post(path: string, body: unknown, user = 'alice', extra: Record<string, string> = {}) {
  return fetch(origin + API + path, { method: 'POST', headers: headers(user, extra), body: JSON.stringify(body) });
}
async function json(response: Response, status = 200): Promise<any> {
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
}

test('robot episode routes mount the declared operation catalog and require operator identity', async () => {
  const router = await start();
  for (const path of ['/capabilities', '/skills', '/episodes', '/summary']) {
    for (const auth of [{}, { 'x-admin-token': 'wrong' }, { 'x-tenant-token': 'tenant-only' }] as Record<string, string>[]) {
      assert.equal((await fetch(origin + API + path, { headers: auth })).status, 403);
    }
    assert.equal((await get(path, 'alice', { 'x-fixture-tenant': '1' })).status, 403);
  }
  // Admin-token caller resolves to the admin-token actor (same as other operator ledgers).
  const tokenCall = await json(await fetch(origin + API + '/capabilities', { headers: { 'x-admin-token': 'fixture-admin' } }));
  assert.equal(tokenCall.contract, ROBOT_EPISODE_CONTRACT);

  const capabilities = await json(await get('/capabilities'));
  assert.equal(capabilities.contract, ROBOT_EPISODE_CONTRACT);
  assert.equal(capabilities.capabilities.contract, ROBOT_EPISODE_CONTRACT);
  assert.ok(capabilities.capabilities.failureTypes.some((item: any) => item.failureType === 'contact_force_anomaly'));
  assert.ok(capabilities.capabilities.scope.includes('不执行技能'));
  assert.deepEqual(
    listPlatformOperations(router).map((operation) => operation.id).sort(),
    Object.keys(ROBOT_EPISODE_OPERATIONS).sort(),
  );
  assert.ok(listPlatformOperations(router).every((operation) => !operation.tenantAccessible));
});

test('serves the standalone robot episode workbench page', async () => {
  await start();
  const response = await fetch(origin + '/ops-observability/robot-episodes');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /text\/html/);
  const html = await response.text();
  assert.match(html, /<title>地听 · 机器人执行回执<\/title>/);
  assert.match(html, /id="episodes"/);
  assert.match(html, /\/api\/ops\/observability\/robot-episodes/);
  const prefixed = await fetch(origin + '/prefix/ops-observability/robot-episodes');
  assert.equal(prefixed.status, 200);
});

test('writes require CSRF intent, mutation guard, and reject read-only callers', async () => {
  await start();
  assert.equal((await post('/skills', skillBody, 'alice', { 'x-rdk-ops-action': '' })).status, 400);
  assert.equal((await post('/skills', skillBody, 'alice', { 'x-rdk-ops-read-only': '1' })).status, 403);
  assert.equal((await post('/skills', skillBody, 'alice', { origin: 'https://evil.example' })).status, 403);
  const readonly = await get('/summary', 'alice', { 'x-rdk-ops-read-only': '1' });
  assert.equal(readonly.headers.get('x-rdk-ops-read-only'), '1');
  assert.equal((await json(readonly)).contract, ROBOT_EPISODE_CONTRACT);
});

test('register skill, ingest episode, confirm failure and summarize over HTTP', async () => {
  await start();
  const created = await json(await post('/skills', skillBody), 201);
  assert.equal(created.created, true);
  assert.equal(created.contract, ROBOT_EPISODE_CONTRACT);
  const replay = await json(await post('/skills', skillBody), 200);
  assert.equal(replay.created, false);
  assert.equal((await post('/skills', { ...skillBody, description: 'changed' })).status, 409);

  // Unknown skill version is rejected until its contract is registered.
  assert.equal((await post('/episodes', { ...episodeBody, episodeId: 'ep-unknown', skillVersion: '9.9.9' })).status, 409);

  const ingested = await json(await post('/episodes', episodeBody), 201);
  assert.equal(ingested.episode.episodeId, 'ep-http-1');
  assert.equal(ingested.episode.failureDomain, 'model_decision');
  assert.equal((await json(await post('/episodes', episodeBody), 200)).created, false);
  assert.equal((await post('/episodes', { ...episodeBody, recoveryCount: 5 })).status, 409);
  assert.equal((await post('/episodes', { ...episodeBody, episodeId: 'ep-bad', rawPayload: 'x' })).status, 400);
  assert.equal((await post('/episodes', { ...episodeBody, episodeId: 'ep-bad2', status: 'succeeded' })).status, 400);

  const detail = await json(await get('/episodes/ep-http-1'));
  assert.equal(detail.revision, ingested.revision);
  assert.equal(detail.episode.confirmedFailureType, null);
  assert.equal((await get('/episodes/missing')).status, 404);
  assert.equal((await get('/episodes/ep-http-1', 'bob')).status, 404);

  const filtered = await json(await get('/episodes?status=failed&environment=real&skillId=pick_place&limit=10'));
  assert.equal(filtered.episodes.length, 1);
  assert.equal((await get('/episodes?unknown=1')).status, 400);

  assert.equal((await post('/episodes/ep-http-1/classification', {
    expectedRevision: detail.revision + 1, failureType: 'occlusion',
  })).status, 409);
  const confirmed = await json(await post('/episodes/ep-http-1/classification', {
    expectedRevision: detail.revision, failureType: 'occlusion',
  }));
  assert.equal(confirmed.episode.confirmedFailureType, 'occlusion');
  assert.equal(confirmed.episode.confirmedFailureDomain, 'perception_input');
  assert.equal((await post('/episodes/ep-http-1/classification', {
    expectedRevision: confirmed.revision, failureType: 'collision',
  })).status, 409);

  const summary = await json(await get('/summary?skillId=pick_place'));
  assert.equal(summary.summary.total, 1);
  assert.equal(summary.summary.successRate, 0);
  assert.deepEqual(summary.summary.failureTypes, [{ failureType: 'occlusion', domain: 'perception_input', count: 1 }]);
  assert.equal(summary.summary.latency.p50Ms, 2000);
  assert.deepEqual(summary.summary.simRealPairs, []);
  assert.equal((await get('/summary?oops=1')).status, 400);
});

test('layered attribution, provenance and funnel summary are exposed over HTTP', async () => {
  await start();
  await json(await post('/skills', skillBody), 201);
  const shared = { ...episodeBody, policyVersion: 'policy-v3', assetRefs: [{ assetId: 'asset-1', kind: 'log' }] };
  const sim = await json(await post('/episodes', {
    ...shared,
    episodeId: 'ep-sim-layer',
    environment: 'sim',
    scenarioKey: 'pick-red',
    simSeed: 7,
    simHarnessVersion: 'harness-1',
    modelHash: 'model-hash-1',
    dataSource: 'simulation',
    layerLatencyMs: { policy: 100 },
    crossLayerEvents: { replans: 1 },
  }), 201);
  const real = await json(await post('/episodes', {
    ...shared,
    episodeId: 'ep-real-layer',
    environment: 'real',
    scenarioKey: 'pick-red',
    failureType: 'occlusion',
    layerLatencyMs: { control: 20 },
  }), 201);
  assert.equal(sim.episode.failureLayer, 'policy');
  assert.equal(real.episode.failureLayer, 'policy');

  const simConfirmed = await json(await post('/episodes/ep-sim-layer/classification', {
    expectedRevision: real.revision, failureType: 'grasp_failed',
  }));
  assert.equal(simConfirmed.episode.confirmedFailureLayer, 'policy');
  const realConfirmed = await json(await post('/episodes/ep-real-layer/classification', {
    expectedRevision: simConfirmed.revision, failureType: 'occlusion', failureLayer: 'task',
  }));
  assert.equal(realConfirmed.episode.confirmedFailureLayer, 'task');

  const byTask = await json(await get('/episodes?failureLayer=task'));
  assert.deepEqual(byTask.episodes.map((item: any) => item.episodeId), ['ep-real-layer']);
  assert.equal((await get('/episodes?failureLayer=brain')).status, 400);

  const summary = await json(await get('/summary'));
  assert.deepEqual(summary.summary.failureLayers, [{ layer: 'policy', count: 1 }, { layer: 'task', count: 1 }]);
  assert.deepEqual(summary.summary.layerLatency, [
    { environment: 'sim', layer: 'policy', samples: 1, avgMs: 100 },
    { environment: 'real', layer: 'control', samples: 1, avgMs: 20 },
  ]);
  assert.deepEqual(summary.summary.crossLayer, { replans: 1, takeovers: 0, safetyStops: 0, episodesWithIntervention: 1 });
  assert.equal(summary.summary.funnel.confirmedFailures, 2);
  assert.equal(summary.summary.funnel.reproducibleFailures, 2);
  assert.equal(summary.summary.funnel.provenance.withModelHash, 1);
});

test('frozen snapshots, benchmark gates, perception receipts, lineage and export are exposed over HTTP', async () => {
  await start();
  await json(await post('/skills', skillBody), 201);
  const sim = await json(await post('/episodes', {
    ...episodeBody,
    episodeId: 'ep-snap-sim',
    environment: 'sim',
    scenarioKey: 'pick-red',
    simHarnessVersion: 'harness-1',
    simSeed: 7,
    policyVersion: 'policy-v1',
    assetRefs: [{ assetId: 'asset-1', kind: 'log' }],
  }), 201);
  const real = await json(await post('/episodes', {
    ...episodeBody,
    episodeId: 'ep-snap-real',
    environment: 'real',
    scenarioKey: 'pick-red',
    policyVersion: 'policy-v1',
    assetRefs: [{ assetId: 'asset-2', kind: 'log' }],
  }), 201);
  const confirmed = await json(await post('/episodes/ep-snap-sim/classification', {
    expectedRevision: real.revision,
    failureType: 'occlusion',
  }));

  const snapshot = await json(await post('/snapshots', {
    snapshotId: 'snap-http-1',
    name: 'HTTP 失败快照',
    filter: { status: 'failed', environment: 'sim' },
  }), 201);
  assert.equal(snapshot.snapshot.episodeCount, 1);
  assert.equal(snapshot.snapshot.contentHash.length, 64);
  assert.equal((await json(await post('/snapshots', {
    snapshotId: 'snap-http-1',
    name: 'HTTP 失败快照',
    filter: { status: 'failed', environment: 'sim' },
  }))).created, false);
  assert.equal((await post('/snapshots', {
    snapshotId: 'snap-http-1',
    name: 'HTTP 失败快照',
    filter: { status: 'failed', environment: 'real' },
  })).status, 409);
  const snapshotDoc = await json(await get('/snapshots/snap-http-1'));
  assert.deepEqual(snapshotDoc.snapshot.episodes.map((item: any) => item.episodeId), ['ep-snap-sim']);
  assert.equal((await get('/snapshots/missing')).status, 404);
  assert.equal((await json(await get('/snapshots'))).snapshots.length, 1);

  const benchmark = await json(await post('/benchmarks', {
    benchmarkId: 'bench-http-1',
    name: 'HTTP 回归门禁',
    snapshotId: 'snap-http-1',
    baselinePolicyVersion: 'policy-v1',
  }), 201);
  assert.equal(benchmark.benchmark.snapshotContentHash, snapshot.snapshot.contentHash);
  assert.equal((await json(await post('/benchmarks', {
    benchmarkId: 'bench-http-1',
    name: 'HTTP 回归门禁',
    snapshotId: 'snap-http-1',
    baselinePolicyVersion: 'policy-v1',
  }))).created, false);

  const passRun = await json(await post('/benchmarks/bench-http-1/runs', {
    runId: 'run-http-1',
    candidatePolicyVersion: 'policy-v1',
  }), 201);
  assert.equal(passRun.run.gate.decision, 'pass');
  const insufficient = await json(await post('/benchmarks/bench-http-1/runs', {
    runId: 'run-http-2',
    candidatePolicyVersion: 'policy-v2',
  }), 201);
  assert.equal(insufficient.run.gate.decision, 'insufficient_data');
  assert.equal((await json(await post('/benchmarks/bench-http-1/runs', {
    runId: 'run-http-1',
    candidatePolicyVersion: 'policy-v1',
  }))).created, false);
  assert.equal((await json(await get('/benchmarks/bench-http-1/runs'))).runs.length, 2);
  const listed = await json(await get('/benchmarks'));
  assert.equal(listed.benchmarks[0].latestRun.runId, 'run-http-2');
  assert.equal(listed.benchmarks[0].runCount, 2);

  const diagnosis = await json(await post('/perception-diagnoses', {
    diagnosisId: 'vision:http-run-1',
    source: 'vision_workshop',
    experimentId: 'exp-http',
    runId: 'run-http-1',
    verdict: 'perception_degraded',
    qualityFlags: ['overexposed'],
    metrics: { meanLuma: 0.7 },
    frameHash: 'c'.repeat(64),
    episodeId: 'ep-snap-sim',
  }), 201);
  assert.equal(diagnosis.diagnosis.failureType, 'perception_degraded');
  assert.equal((await json(await post('/perception-diagnoses', {
    diagnosisId: 'vision:http-run-1',
    source: 'vision_workshop',
    experimentId: 'exp-http',
    runId: 'run-http-1',
    verdict: 'perception_degraded',
    qualityFlags: ['overexposed'],
    metrics: { meanLuma: 0.7 },
    frameHash: 'c'.repeat(64),
    episodeId: 'ep-snap-sim',
  }))).created, false);
  assert.equal((await post('/perception-diagnoses', {
    diagnosisId: 'vision:http-run-1',
    source: 'vision_workshop',
    verdict: 'healthy',
  })).status, 409);
  const diagnoses = await json(await get('/perception-diagnoses?verdict=perception_degraded'));
  assert.equal(diagnoses.diagnoses.length, 1);
  assert.equal((await get('/perception-diagnoses?verdict=bad')).status, 400);
  assert.equal((await json(await get('/perception-diagnoses/vision:http-run-1'))).diagnosis.verdict, 'perception_degraded');

  const lineage = await json(await get('/episodes/ep-snap-sim/lineage'));
  assert.deepEqual(lineage.snapshots.map((item: any) => item.snapshotId), ['snap-http-1']);
  assert.equal(lineage.benchmarks[0].benchmarkId, 'bench-http-1');
  assert.equal(lineage.benchmarks[0].runCount, 2);
  assert.deepEqual(lineage.perceptionDiagnoses.map((item: any) => item.diagnosisId), ['vision:http-run-1']);

  const exported = await json(await get('/export'));
  assert.equal(exported.contract, ROBOT_EPISODE_CONTRACT);
  assert.equal(exported.full, true);
  assert.equal(exported.manifest.sha256.length, 64);
  assert.equal(exported.manifest.counts.episodes, 2);
  assert.equal(exported.manifest.counts.snapshots, 1);
  assert.equal(exported.snapshots[0].episodes[0].episodeId, 'ep-snap-sim');
  const delta = await json(await get('/export?sinceRevision=' + confirmed.revision));
  assert.equal(delta.full, false);
  assert.equal(delta.episodes.length, 0);
  assert.equal(delta.snapshots.length, 1);
  assert.equal((await get('/export?sinceRevision=-1')).status, 400);

  // New write endpoints enforce CSRF intent and read-only rejection like the existing ones.
  assert.equal((await post('/snapshots', { snapshotId: 'x', name: 'x', filter: { status: 'failed' } }, 'alice', { 'x-rdk-ops-action': '' })).status, 400);
  assert.equal((await post('/benchmarks/bench-http-1/runs', { candidatePolicyVersion: 'policy-v1' }, 'alice', { 'x-rdk-ops-read-only': '1' })).status, 403);
});
