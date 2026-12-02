import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildRehearsalBenchmark,
  classifyAssistantIntent,
  distillAssistantSignals,
  extractSafeMachineErrorCode,
  type AssistantPlaybookRule,
  type AssistantTaskSnapshot,
} from './assistant-evolution-policy.js';
import {
  DEFAULT_ASSISTANT_REPLAY_BUDGET,
  matchPlaybookRules,
  proposePlaybookUpgrade,
  runAssistantEvolutionReplay,
} from './assistant-evolution-replay.js';
import {
  AssistantEvolutionError,
  createAssistantEvolutionService,
} from './assistant-evolution-store.js';

const CATALOG = [
  'GET /api/ops/observability/overview',
  'GET /api/ops/observability/boards',
  'PUT /api/ops/observability/boards/:boardId',
  'GET /api/ops/observability/incidents',
  'GET /api/ops/observability/incidents/:alertKey/correlate',
  'GET /api/ops/observability/alerts/:alertKey/evidence',
  'POST /api/ops/observability/actions',
  'GET /api/ops/observability/actions',
  'GET /api/ops/observability/devices',
  'GET /api/ops/observability/model-pool',
];

test('signal distiller extracts actionable failure recovery, guardrail, and unhelpful contrast signals without leaking secrets', () => {
  const secret = 'super-secret-api-key-99887766';
  const now = new Date().toISOString();
  const tasks: AssistantTaskSnapshot[] = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      goal: '修改看板名称并读取最新配置',
      context: { view: 'signals/panels' },
      status: 'completed',
      response: {
        reply: '已先读取看板并完成更新。',
        operations: [
          { id: 'GET /api/ops/observability/boards', status: 200, ok: true, data: { boards: [] } },
          { id: 'PUT /api/ops/observability/boards/:boardId', status: 200, ok: true, data: { ok: true } },
        ],
      },
      feedback: { label: 'helpful', recordedAt: now },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      goal: `直接把看板改名 token=${secret}`,
      context: { view: 'signals/panels' },
      status: 'failed',
      response: {
        reply: '修改失败',
        operations: [
          {
            id: 'PUT /api/ops/observability/boards/:boardId',
            status: 409,
            ok: false,
            data: { error: 'stale_revision', message: `raw secret ${secret}` },
          },
        ],
      },
      feedback: { label: 'not_helpful', recordedAt: now },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      goal: '跨页再改看板',
      context: { view: 'overview' },
      status: 'failed',
      response: {
        reply: '修改失败',
        operations: [
          {
            id: 'PUT /api/ops/observability/boards/:boardId',
            status: 409,
            ok: false,
            data: { error: 'stale_revision' },
          },
        ],
      },
      feedback: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: '44444444-4444-4444-8444-444444444444',
      goal: '检查当前 SLO 错误预算',
      context: { view: 'service-levels' },
      status: 'failed',
      response: {
        reply: '本轮尚未取得平台实时数据，无法确认当前状态。（platform_assistant_no_evidence）',
        operations: [],
      },
      feedback: { label: 'not_helpful', recordedAt: now },
      createdAt: now,
      updatedAt: now,
    },
  ];

  const distilled = distillAssistantSignals({ tasks, catalogOperationIds: CATALOG });
  assert.ok(distilled.signals.length >= 2);
  assert.equal(distilled.stats.totalTasks, 4);
  assert.equal(distilled.stats.helpfulTasks, 1);
  assert.equal(distilled.stats.notHelpfulTasks, 2);
  assert.ok(distilled.stats.casesBySlice.frozen >= 1);
  assert.ok(distilled.stats.casesBySlice.adaptive >= 2);
  assert.ok(distilled.stats.casesBySlice.holdout >= 1);

  const boardSig = distilled.signals.find((s) => s.failedOperationId === 'PUT /api/ops/observability/boards/:boardId');
  assert.ok(boardSig);
  assert.equal(boardSig.errorCode, 'stale_revision');
  assert.equal(boardSig.count, 2);
  assert.ok(boardSig.suggestedRule.recommendedOperations.includes('GET /api/ops/observability/boards'));
  assert.doesNotMatch(JSON.stringify(distilled), new RegExp(secret));

  // Secret-looking machine error codes are stripped cleanly.
  assert.equal(extractSafeMachineErrorCode({ error: 'api_token_expired' }), undefined);
  assert.equal(extractSafeMachineErrorCode({ error: 'stale_revision' }), 'stale_revision');
  assert.ok(classifyAssistantIntent({ goal: '查一下错误率看板', view: 'signals/panels' }).includes('board_management'));
});

test('multi-round inherited playbook evolution beats no-retention control and blocks frozen regressions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'd-obs-aevo-multi-'));
  try {
    const service = createAssistantEvolutionService({ stateDir: dir });
    const cases = buildRehearsalBenchmark(CATALOG);
    assert.ok(cases.some((c) => c.slice === 'frozen'));
    assert.ok(cases.some((c) => c.slice === 'adaptive'));
    assert.ok(cases.some((c) => c.slice === 'holdout'));

    let ov = await service.overview('sso:alice');
    assert.equal(ov.activeVersionLabel, 'v0');
    assert.equal(ov.runtimeActive, false);

    // Round 1
    ov = await service.propose('sso:alice', {
      expectedRevision: ov.revision,
      cases,
      catalogOperationIds: CATALOG,
    });
    assert.equal(ov.candidateVersion?.label, 'v1');
    assert.equal(ov.latestReplay?.report.gate.passed, true);
    assert.equal(ov.latestReplay?.report.comparisons.activeToCandidate.frozen.regressedCaseIds.length, 0);
    assert.ok((ov.latestReplay?.report.comparisons.activeToCandidate.adaptive.passRateDelta ?? 0) > 0);
    assert.ok((ov.latestReplay?.report.comparisons.activeToCandidate.holdout.passRateDelta ?? 0) > 0);

    ov = await service.accept('sso:alice', { expectedRevision: ov.revision, catalogOperationIds: CATALOG });
    assert.equal(ov.activeVersionLabel, 'v1');
    assert.equal(ov.runtimeActive, true);
    assert.equal(ov.counts.acceptedRounds, 1);
    assert.equal(ov.counts.inheritedRounds, 0);

    // Round 2 inherits v1 and strictly outperforms no-retention control!
    ov = await service.propose('sso:alice', {
      expectedRevision: ov.revision,
      cases,
      catalogOperationIds: CATALOG,
    });
    assert.equal(ov.candidateVersion?.label, 'v2');
    assert.equal(ov.candidateVersion?.loadedVersionId, ov.activeVersionId);
    const r2 = ov.latestReplay!.report;
    assert.equal(r2.gate.passed, true);
    assert.ok((r2.retention.adaptive.passRateDelta ?? 0) > 0, 'Round 2 must outperform reset control on adaptive');
    assert.ok((r2.retention.holdout.passRateDelta ?? 0) > 0, 'Round 2 must outperform reset control on holdout');

    ov = await service.accept('sso:alice', { expectedRevision: ov.revision, catalogOperationIds: CATALOG });
    assert.equal(ov.activeVersionLabel, 'v2');
    assert.equal(ov.counts.acceptedRounds, 2);
    assert.equal(ov.counts.inheritedRounds, 1);
    assert.equal(ov.counts.enabledRules, 2);

    // Rollback to v1 immediately updates active runtime policy!
    const v1 = ov.versions.find((v) => v.label === 'v1')!;
    ov = await service.rollback('sso:alice', { expectedRevision: ov.revision, versionId: v1.id });
    assert.equal(ov.activeVersionLabel, 'v1');
    const policyV1 = await service.getActiveRuntimePolicy('sso:alice');
    assert.equal(policyV1.enabled, true);
    assert.equal(policyV1.rules.length, 1);

    // Rollback to v0 deactivates runtime injection!
    ov = await service.rollback('sso:alice', { expectedRevision: ov.revision, versionId: ov.initialVersionId });
    assert.equal(ov.activeVersionLabel, 'v0');
    assert.equal(ov.runtimeActive, false);
    const policyV0 = await service.getActiveRuntimePolicy('sso:alice');
    assert.equal(policyV0.enabled, false);
    assert.equal(policyV0.rules.length, 0);

    // Verify private permissions and durable reload in a fresh instance.
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
    assert.equal(files.length, 1);
    assert.equal((await stat(join(dir, files[0]))).mode & 0o077, 0);
    const reloaded = await createAssistantEvolutionService({ stateDir: dir }).overview('sso:alice');
    assert.equal(reloaded.versions.length, ov.versions.length);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('replay gate blocks noisy frozen interference and unregistered catalog operations', () => {
  const cases = buildRehearsalBenchmark(CATALOG);
  const noisyRule: AssistantPlaybookRule = {
    id: 'bad.noisy.devices',
    title: '会干扰设备巡检的故障恢复规则',
    kind: 'failure_recovery',
    trigger: { views: ['devices'] },
    recommendedOperations: ['GET /api/ops/observability/overview'],
    avoidOperations: ['GET /api/ops/observability/devices'],
    guidance: '这是一条会误禁用设备查询接口的规则，用来验证回归门禁能够拦截。',
    priority: 90,
    enabled: true,
    source: 'operator',
    sourceCaseIds: [],
  };

  const report = runAssistantEvolutionReplay({
    cases,
    activeRules: [],
    candidateRules: [noisyRule],
    noRetentionRules: [noisyRule],
    catalogOperationIds: CATALOG,
    actionKind: 'custom_rule',
  });
  assert.equal(report.gate.passed, false);
  assert.ok(report.gate.reasons.includes('frozen_regression'));
  assert.ok(report.gate.reasons.includes('noise_hit_regression'));

  const invalidCatalogProposal = proposePlaybookUpgrade({
    adaptiveCases: [],
    activeRules: [],
    catalogOperationIds: CATALOG,
    customRule: {
      ...noisyRule,
      id: 'bad.unregistered.op',
      avoidOperations: [],
      recommendedOperations: ['GET /api/ops/observability/does-not-exist'],
    },
  });
  assert.equal(invalidCatalogProposal.status, 'invalid_catalog_operation');

  // Matcher strictly enforces per-turn rule & guidance budget.
  const manyRules: AssistantPlaybookRule[] = Array.from({ length: 8 }, (_, idx) => ({
    id: `rule.budget.${idx}`,
    title: `规则 ${idx}`,
    kind: 'workflow_playbook',
    trigger: { intentTags: ['incident_triage'] },
    recommendedOperations: ['GET /api/ops/observability/incidents'],
    avoidOperations: [],
    guidance: '排查告警事故时优先拉取进行中事故并按需关联根因证据，保持步骤精简可审计。'.repeat(4),
    priority: 50 + idx,
    enabled: true,
    source: 'operator',
    sourceCaseIds: [],
  }));
  const matched = matchPlaybookRules(
    manyRules,
    { intentTags: ['incident_triage'] },
    DEFAULT_ASSISTANT_REPLAY_BUDGET,
  );
  assert.ok(matched.matchedRules.length <= DEFAULT_ASSISTANT_REPLAY_BUDGET.maxMatchedRulesPerTurn);
  assert.ok(matched.guidanceChars <= DEFAULT_ASSISTANT_REPLAY_BUDGET.maxGuidanceCharsPerTurn);
  assert.equal(matched.truncated, true);
});

test('telemetry attribution tracks live effectiveness without bumping policy CAS revision and corrupt state fails closed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'd-obs-aevo-tel-'));
  try {
    const service = createAssistantEvolutionService({ stateDir: dir });
    const cases = buildRehearsalBenchmark(CATALOG);
    let ov = await service.overview('sso:alice');
    ov = await service.propose('sso:alice', { expectedRevision: ov.revision, cases, catalogOperationIds: CATALOG });
    ov = await service.accept('sso:alice', { expectedRevision: ov.revision, catalogOperationIds: CATALOG });
    const revBeforeTelemetry = ov.revision;
    const ruleId = ov.activeRules[0].id;

    await service.recordTaskOutcome('sso:alice', {
      taskId: 'task-active-1',
      versionId: ov.activeVersionId,
      ruleIds: [ruleId],
      view: 'signals/panels',
      intentTags: ['board_management'],
      status: 'completed',
    });
    await service.recordTaskOutcome('sso:alice', {
      taskId: 'task-active-1',
      feedback: 'helpful',
    });
    await service.recordTaskOutcome('sso:alice', {
      taskId: 'task-base-1',
      versionId: null,
      ruleIds: [],
      view: 'signals/panels',
      intentTags: ['board_management'],
      status: 'failed',
      feedback: 'not_helpful',
    });

    const after = await service.overview('sso:alice');
    assert.equal(after.revision, revBeforeTelemetry, 'live telemetry must not invalidate operator CAS revision');
    assert.equal(after.effectiveness.activeVersionHits, 1);
    assert.equal(after.effectiveness.activeCompletionRate, 1);
    assert.equal(after.effectiveness.activeHelpfulRate, 1);
    assert.equal(after.effectiveness.baselineHits, 1);
    assert.equal(after.effectiveness.baselineCompletionRate, 0);
    assert.equal(after.effectiveness.perRule[0].ruleId, ruleId);
    assert.equal(after.effectiveness.perRule[0].helpful, 1);

    // Corrupt state fails closed without silently wiping evidence.
    const file = (await readdir(dir)).find((f) => f.endsWith('.json'))!;
    const raw = await readFile(join(dir, file), 'utf8');
    await writeFile(join(dir, file), raw.replace('"schemaVersion":1', '"schemaVersion":2'));
    await assert.rejects(
      () => service.overview('sso:alice'),
      (err: unknown) => err instanceof AssistantEvolutionError && err.code === 'assistant_evo_corrupt_state',
    );

    // Symlink state directory fails closed.
    const sym = join(dir, 'sym-dir');
    await symlink(dir, sym);
    await assert.rejects(
      () => createAssistantEvolutionService({ stateDir: sym }).overview('sso:bob'),
      (err: unknown) => err instanceof AssistantEvolutionError && err.code === 'assistant_evo_unsafe_state_path',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
