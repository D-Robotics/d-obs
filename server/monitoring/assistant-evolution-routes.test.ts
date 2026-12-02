import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import express from 'express';
import { createAssistantEvolutionService, type AssistantEvolutionService } from '../evolution/assistant-evolution-store.js';
import { RsiFailureInboxService } from '../evolution/rsi-failure-inbox.js';
import {
  ASSISTANT_EVOLUTION_API as API,
  ASSISTANT_EVOLUTION_CONTRACT,
  ASSISTANT_EVOLUTION_OPERATIONS,
  registerAssistantEvolutionRoutes,
} from './assistant-evolution-routes.js';
import { configureObservabilityAccess, resetObservabilityAccessAdapter } from './observability-access-adapter.js';
import { requirePlatformAssistantAccess } from './platform-assistant-routes.js';
import { registerPlatformAssistantTaskRoutes } from './platform-assistant-task-routes.js';
import { PlatformAssistantTaskService } from './platform-assistant-tasks.js';
import { listPlatformOperations, registerPlatformOperations } from './platform-operations.js';

const TEST_CATALOG = {
  'GET /api/ops/observability/boards': {
    tenantAccessible: false,
    group: '看板',
    description: '列出看板及最新修订号。',
  },
  'PUT /api/ops/observability/boards/:boardId': {
    tenantAccessible: false,
    group: '看板',
    description: '按最新 expectedRevision 更新看板。',
    body: { name: '必填名称', expectedRevision: '必填修订号' },
  },
  'GET /api/ops/observability/incidents': {
    tenantAccessible: false,
    group: '事故',
    description: '列出事故。',
  },
  'GET /api/ops/observability/alerts/:alertKey/evidence': {
    tenantAccessible: false,
    group: '事故',
    description: '读取告警证据。',
  },
  'POST /api/ops/observability/actions': {
    tenantAccessible: false,
    group: '行动',
    description: '提交行动提案。',
  },
  'GET /api/ops/observability/overview': {
    tenantAccessible: true,
    group: '总览',
    description: '读取总览。',
  },
  'GET /api/ops/observability/devices': {
    tenantAccessible: false,
    group: '设备',
    description: '列出设备。',
  },
  'GET /api/ops/observability/model-pool': {
    tenantAccessible: false,
    group: '模型池',
    description: '查看模型池。',
  },
};

let server: Server;
let origin: string;
let dir: string;
let evolution: AssistantEvolutionService;
let tasks: PlatformAssistantTaskService;
let inbox: RsiFailureInboxService;
let capturedMessages: Array<Array<{ role: string; content: string }>> = [];
let scriptedOutputs: unknown[] = [];
let boardFailOnce = true;
let devicesFailOnce = false;
let saved: Record<string, string | undefined>;

async function start() {
  const app = express();
  app.use(express.json({ strict: false }));
  app.use((req, _res, next) => {
    if (req.header('x-fixture-tenant') === '1') {
      req.opsTenantAccess = { tenantId: 'tenant-a', displayName: 'Tenant A', source: 'member', role: 'owner' };
    }
    next();
  });
  const router = express.Router();

  // Fixture business endpoints for end-to-end assistant loop verification.
  router.get('/api/ops/observability/boards', (_req, res) => {
    res.json({ ok: true, boards: [{ id: 'b1', name: '错误率', revision: '2' }] });
  });
  router.put('/api/ops/observability/boards/:boardId', (req, res) => {
    if (boardFailOnce || req.body?.expectedRevision !== '2') {
      boardFailOnce = false;
      res.status(409).json({ ok: false, error: 'stale_revision', message: 'revision mismatch' });
      return;
    }
    res.json({ ok: true, board: { id: req.params.boardId, name: req.body?.name ?? 'updated', revision: '3' } });
  });
  router.get('/api/ops/observability/overview', (_req, res) => {
    res.json({ ok: true, summary: { incidents: 0 } });
  });
  router.get('/api/ops/observability/devices', (_req, res) => {
    if (devicesFailOnce) {
      devicesFailOnce = false;
      res.status(503).json({ ok: false, error: 'device_store_unavailable' });
      return;
    }
    res.json({ ok: true, devices: [] });
  });

  registerPlatformOperations(router, TEST_CATALOG);
  registerAssistantEvolutionRoutes(router, {
    service: evolution,
    tasks,
    failureInbox: inbox,
    catalogOperationIds: Object.keys(TEST_CATALOG),
  });
  registerPlatformAssistantTaskRoutes(router, requirePlatformAssistantAccess, {
    getTasks: () => tasks,
    getEvolution: () => evolution,
    enabled: () => true,
    claimMutation: async () => undefined,
    complete: async (messages) => {
      capturedMessages.push(messages);
      const next = scriptedOutputs.shift();
      assert.ok(next !== undefined, 'unexpected extra model completion');
      return JSON.stringify(next);
    },
  });

  app.use(router);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  origin = `http://127.0.0.1:${address.port}`;
  return router;
}

beforeEach(async () => {
  capturedMessages = [];
  scriptedOutputs = [];
  boardFailOnce = true;
  devicesFailOnce = false;
  saved = {
    RDK_CREDITS_ADMIN_TOKEN: process.env.RDK_CREDITS_ADMIN_TOKEN,
    RDK_FLYWHEEL_ADMIN_USER_IDS: process.env.RDK_FLYWHEEL_ADMIN_USER_IDS,
    RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET: process.env.RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET,
    RDK_CHAT_CREDITS_DB_URL: process.env.RDK_CHAT_CREDITS_DB_URL,
  };
  process.env.RDK_CREDITS_ADMIN_TOKEN = 'aevo-test-admin';
  process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = 'alice,bob';
  process.env.RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET = 'aevo-test-auth-secret';
  process.env.RDK_CHAT_CREDITS_DB_URL = 'postgres://fixture-only/test';
  configureObservabilityAccess({
    getSessionSsoUser: (req) => {
      const id = req.header('x-fixture-user');
      return id ? { id, email: `${id}@example.invalid` } : null;
    },
    isMultiUserWebDeployment: () => true,
    allowsAnonymousLocalOperator: () => false,
    resolveChatPrincipalAccountId: () => '',
  });
  dir = await mkdtemp(join(tmpdir(), 'd-obs-aevo-http-'));
  evolution = createAssistantEvolutionService({ stateDir: join(dir, 'evo') });
  tasks = new PlatformAssistantTaskService({ stateDir: join(dir, 'tasks') });
  inbox = new RsiFailureInboxService({ stateDir: join(dir, 'inbox'), operationIds: Object.keys(TEST_CATALOG) });
});

afterEach(async () => {
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (dir) await rm(dir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetObservabilityAccessAdapter();
});

function headers(user = 'alice', extra: Record<string, string> = {}) {
  return {
    'content-type': 'application/json',
    'x-fixture-user': user,
    'x-rdk-ops-action': 'observability',
    ...extra,
  };
}
const get = (path: string, user = 'alice', extra: Record<string, string> = {}) =>
  fetch(origin + path, { headers: headers(user, extra) });
const post = (path: string, body: unknown, user = 'alice', extra: Record<string, string> = {}) =>
  fetch(origin + path, { method: 'POST', headers: headers(user, extra), body: JSON.stringify(body) });

async function json(res: Response, expectedStatus = 200): Promise<any> {
  assert.equal(res.status, expectedStatus, await res.clone().text());
  return res.json();
}

test('routes enforce operator identity, CSRF, read-only, tenant isolation, and publish only read-only catalog operations', async () => {
  const router = await start();
  for (const auth of [{}, { 'x-admin-token': 'wrong' }, { 'x-fixture-user': 'outsider' }]) {
    assert.equal((await fetch(origin + API + '/overview', { headers: auth as Record<string, string> })).status, 403);
  }
  assert.equal((await get(API + '/overview', 'alice', { 'x-fixture-tenant': '1' })).status, 403);

  const ro = await get(API + '/overview', 'alice', { 'x-rdk-ops-read-only': '1' });
  assert.equal(ro.headers.get('cache-control'), 'no-store');
  assert.equal(ro.headers.get('x-content-type-options'), 'nosniff');
  const roBody = await json(ro);
  assert.equal(roBody.contract, ASSISTANT_EVOLUTION_CONTRACT);
  assert.equal(roBody.readOnly, true);

  // Mutations blocked in read-only, missing CSRF, or foreign origin.
  assert.equal((await post(API + '/propose', { expectedRevision: 1, mode: 'rehearsal' }, 'alice', { 'x-rdk-ops-read-only': '1' })).status, 403);
  assert.equal((await post(API + '/propose', { expectedRevision: 1, mode: 'rehearsal' }, 'alice', { 'x-rdk-ops-action': '' })).status, 400);
  assert.equal((await post(API + '/propose', { expectedRevision: 1, mode: 'rehearsal' }, 'alice', { origin: 'https://evil.invalid' })).status, 403);

  // Read-only dry-run simulator still works in read-only mode.
  const sim = await json(await post(API + '/simulate', { message: '查看设备', view: 'devices' }, 'alice', { 'x-rdk-ops-read-only': '1' }));
  assert.equal(sim.simulation.versionLabel, 'v0');
  assert.deepEqual(sim.simulation.injectedFragments, []);

  // Only read-only GET endpoints are published to assistant operation catalog.
  const published = listPlatformOperations(router).filter((op) => op.id.includes('/evolution/playbooks'));
  assert.deepEqual(published.map((op) => op.id).sort(), Object.keys(ASSISTANT_EVOLUTION_OPERATIONS).sort());
  assert.ok(published.every((op) => !op.mutating && !op.tenantAccessible));
});

test('end-to-end closed loop: real assistant failure -> signal distillation -> replay accept -> live assistant injection & recovery hint -> telemetry -> rollback stops injection', async () => {
  await start();

  // 1) Seed a real failed assistant task (409 stale_revision) + a real helpful baseline task.
  // Helpful baseline task on devices:
  scriptedOutputs = [
    { operation: { id: 'GET /api/ops/observability/devices' } },
    { reply: '当前设备列表已读取，共 0 台设备。' },
  ];
  const goodTask = await json(
    await post('/api/ops/observability/assistant/chat', {
      taskId: null,
      message: '查看当前设备列表',
      context: { view: 'devices' },
    }),
  );
  await json(
    await post(`/api/ops/observability/assistant/tasks/${goodTask.task.id}/feedback`, {
      rating: 'helpful',
      expectedRevision: goodTask.task.revision,
    }),
  );

  // Failed mutation task: assistant attempts PUT boards with stale revision -> 409!
  scriptedOutputs = [
    { operation: { id: 'PUT /api/ops/observability/boards/:boardId', params: { boardId: 'b1' }, body: { name: '新名', expectedRevision: '1' } } },
  ];
  const proposedFail = await json(
    await post('/api/ops/observability/assistant/chat', {
      taskId: null,
      message: '把错误率看板改名为新名',
      context: { view: 'signals/panels', selection: { boardId: 'b1' } },
    }),
  );
  assert.equal(proposedFail.task.status, 'awaiting_confirmation');
  const confirmedFail = await json(
    await post('/api/ops/observability/assistant/confirm', {
      taskId: proposedFail.task.id,
      token: proposedFail.proposal.token,
    }),
  );
  assert.equal(confirmedFail.operations[0].status, 409);
  assert.equal(confirmedFail.task.status, 'failed');

  // 2) Scan signals: real 409 stale_revision signal is automatically distilled!
  const beforeEvo = await json(await get(API + '/overview'));
  assert.ok(beforeEvo.signals.length >= 1);
  const sig = beforeEvo.signals.find((s: any) => s.failedOperationId === 'PUT /api/ops/observability/boards/:boardId');
  assert.ok(sig);
  assert.equal(sig.errorCode, 'stale_revision');

  // 3) Auto-propose from real signals + verify replay gate + accept!
  const proposed = await json(
    await post(API + '/propose', { expectedRevision: beforeEvo.overview.revision, mode: 'auto' }),
  );
  assert.equal(proposed.overview.candidateVersion.label, 'v1');
  assert.equal(proposed.overview.latestReplay.report.gate.passed, true);
  assert.equal(proposed.overview.benchmark.rehearsalOnly, false);

  const accepted = await json(
    await post(API + '/accept', { expectedRevision: proposed.overview.revision }),
  );
  assert.equal(accepted.overview.activeVersionLabel, 'v1');
  assert.equal(accepted.overview.runtimeActive, true);
  const learnedRuleId = accepted.overview.activeRules[0].id;

  // Also add an operator workflow rule for board_management so pre-turn chat injection matches!
  const customProp = await json(
    await post(API + '/propose', {
      expectedRevision: accepted.overview.revision,
      mode: 'custom',
      customRule: {
        id: 'operator.board.read_first',
        title: '修改看板前先查最新看板列表',
        kind: 'workflow_playbook',
        trigger: { views: ['signals/panels'], intentTags: ['board_management'] },
        recommendedOperations: ['GET /api/ops/observability/boards'],
        avoidOperations: [],
        guidance: '在看板页修改任意看板前，务必先调用 GET /boards 获取最新 revision。',
        priority: 85,
        enabled: true,
        source: 'operator',
        sourceCaseIds: [],
      },
    }),
  );
  assert.equal(customProp.overview.latestReplay.report.gate.passed, true);
  const acceptedV2 = await json(
    await post(API + '/accept', { expectedRevision: customProp.overview.revision }),
  );
  assert.equal(acceptedV2.overview.activeVersionLabel, 'v2');

  // 4) LIVE RUNTIME PROOF: next assistant call receives evolved_assistant_playbook in context!
  capturedMessages = [];
  scriptedOutputs = [
    { operation: { id: 'GET /api/ops/observability/boards' } },
    { reply: '已先读取最新看板列表（修订号 2），准备继续修改。' },
  ];
  const liveChat = await json(
    await post('/api/ops/observability/assistant/chat', {
      taskId: null,
      message: '请帮我修改错误率看板名称',
      context: { view: 'signals/panels', selection: { boardId: 'b1' } },
    }),
  );
  assert.equal(liveChat.task.status, 'completed');
  const businessMsg = capturedMessages[0].find((m) => m.content.includes('evolved_assistant_playbook'));
  assert.ok(businessMsg, 'live assistant turn must receive evolved_assistant_playbook fragment');
  const businessPayload = JSON.parse(businessMsg.content);
  assert.equal(businessPayload.authorization, 'none');
  const playbookFrag = businessPayload.fragments.find((f: any) => f.pluginId === 'assistant-evolution' && f.promptId === 'operator.board.read_first');
  assert.ok(playbookFrag);
  const playbookText = JSON.parse(playbookFrag.text);
  assert.equal(playbookText.authorization, 'none');
  assert.equal(playbookText.currentEvidence, false);

  // Mark live task helpful -> live effectiveness telemetry updates!
  await json(
    await post(`/api/ops/observability/assistant/tasks/${liveChat.task.id}/feedback`, {
      rating: 'helpful',
      expectedRevision: liveChat.task.revision,
    }),
  );

  const afterLive = await json(await get(API + '/overview'));
  assert.ok(afterLive.overview.effectiveness.activeVersionHits >= 1);
  assert.equal(afterLive.overview.effectiveness.activeHelpful, 1);
  assert.equal(afterLive.overview.effectiveness.activeCompletionRate, 1);
  assert.ok(
    afterLive.overview.effectiveness.perRule.some((r: any) => r.ruleId === 'operator.board.read_first' && r.helpful === 1),
  );

  // 5) Account isolation: Bob's assistant call must NOT receive Alice's evolved rules!
  capturedMessages = [];
  scriptedOutputs = [
    { operation: { id: 'GET /api/ops/observability/boards' } },
    { reply: '已读取看板。' },
  ];
  await json(
    await post(
      '/api/ops/observability/assistant/chat',
      {
        taskId: null,
        message: '请帮我修改错误率看板名称',
        context: { view: 'signals/panels' },
      },
      'bob',
    ),
  );
  assert.doesNotMatch(JSON.stringify(capturedMessages[0]), /operator\.board\.read_first/);

  // 6) Simulate dry-run verifies both pre-turn rule AND failure_recovery rule!
  const simFailure = await json(
    await post(API + '/simulate', {
      view: 'signals/panels',
      failedOperationId: 'PUT /api/ops/observability/boards/:boardId',
      httpStatus: 409,
      errorCode: 'stale_revision',
    }),
  );
  assert.ok(simFailure.simulation.injectedFragments.some((f: any) => f.ruleId === learnedRuleId));

  // 6b) Mid-turn failure recovery hint proof: if a read/tool fails mid-turn,
  // runPlatformAssistant attaches evolvedRecoveryHint onto platformOperationResult!
  const customReadFailRule = await json(
    await post(API + '/propose', {
      expectedRevision: afterLive.overview.revision,
      mode: 'custom',
      customRule: {
        id: 'operator.devices.timeout_recovery',
        title: '设备查询失败时改查总览摘要',
        kind: 'failure_recovery',
        trigger: { operationIds: ['GET /api/ops/observability/devices'], httpStatuses: [503] },
        recommendedOperations: ['GET /api/ops/observability/overview'],
        avoidOperations: [],
        guidance: '当设备目录返回 503 时，优先调用 GET /overview 查看摘要状态并告知用户设备列表暂不可用。',
        priority: 85,
        enabled: true,
        source: 'operator',
        sourceCaseIds: [],
      },
    }),
  );
  const acceptedV3 = await json(
    await post(API + '/accept', { expectedRevision: customReadFailRule.overview.revision }),
  );
  assert.equal(acceptedV3.overview.activeVersionLabel, 'v3');
  const midTurnHint = await json(
    await post(API + '/simulate', {
      failedOperationId: 'GET /api/ops/observability/devices',
      httpStatus: 503,
    }),
  );
  assert.ok(midTurnHint.simulation.injectedFragments.some((f: any) => f.ruleId === 'operator.devices.timeout_recovery'));

  // Actual mid-turn failure during live /assistant/chat injects evolvedRecoveryHint into model messages!
  capturedMessages = [];
  devicesFailOnce = true;
  scriptedOutputs = [
    { operation: { id: 'GET /api/ops/observability/devices' } },
    { operation: { id: 'GET /api/ops/observability/overview' } },
    { reply: '设备接口暂返回 503，已按恢复策略降级读取总览摘要。' },
  ];
  const recoveredChat = await json(
    await post('/api/ops/observability/assistant/chat', {
      taskId: null,
      message: '查询当前设备情况',
      context: { view: 'devices' },
    }),
  );
  assert.equal(recoveredChat.operations.length, 2);
  assert.equal(recoveredChat.operations[0].status, 503);
  assert.equal(recoveredChat.operations[1].id, 'GET /api/ops/observability/overview');
  const secondModelPrompt = JSON.stringify(capturedMessages[1]);
  assert.match(secondModelPrompt, /evolvedRecoveryHint/);
  assert.match(secondModelPrompt, /operator\.devices\.timeout_recovery/);
  assert.match(secondModelPrompt, /GET \/api\/ops\/observability\/overview/);

  // 7) Rollback to v0 immediately stops runtime injection on Alice's next chat!
  const rolledBack = await json(
    await post(API + '/rollback', {
      expectedRevision: acceptedV3.overview.revision,
      versionId: acceptedV3.overview.initialVersionId,
    }),
  );
  assert.equal(rolledBack.overview.activeVersionLabel, 'v0');
  assert.equal(rolledBack.overview.runtimeActive, false);

  capturedMessages = [];
  scriptedOutputs = [
    { operation: { id: 'GET /api/ops/observability/boards' } },
    { reply: '已读取看板。' },
  ];
  await json(
    await post('/api/ops/observability/assistant/chat', {
      taskId: null,
      message: '请帮我修改错误率看板名称',
      context: { view: 'signals/panels' },
    }),
  );
  assert.doesNotMatch(JSON.stringify(capturedMessages[0]), /evolved_assistant_playbook/);
});

test('fresh deployment rehearsal mode demonstrates two inherited rounds with clear non-production tagging', async () => {
  await start();
  let ov = (await json(await get(API + '/overview'))).overview;
  // Auto mode honestly refuses when there are zero real signals.
  const noReal = await json(await post(API + '/propose', { expectedRevision: ov.revision, mode: 'auto' }), 409);
  assert.equal(noReal.error, 'assistant_evo_no_real_signals');

  // Rehearsal round 1
  let res = await json(await post(API + '/propose', { expectedRevision: ov.revision, mode: 'rehearsal' }));
  assert.equal(res.overview.benchmark.rehearsalOnly, true);
  assert.equal(res.overview.latestReplay.report.gate.passed, true);
  res = await json(await post(API + '/accept', { expectedRevision: res.overview.revision }));
  assert.equal(res.overview.activeVersionLabel, 'v1');

  // Rehearsal round 2 inherits v1 and outperforms reset control
  res = await json(await post(API + '/propose', { expectedRevision: res.overview.revision, mode: 'rehearsal' }));
  assert.equal(res.overview.candidateVersion.label, 'v2');
  assert.ok((res.overview.latestReplay.report.retention.adaptive.passRateDelta ?? 0) > 0);
  res = await json(await post(API + '/accept', { expectedRevision: res.overview.revision }));
  assert.equal(res.overview.counts.inheritedRounds, 1);
});
