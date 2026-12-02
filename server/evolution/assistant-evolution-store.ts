import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, link, lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import {
  AssistantEvalCasesSchema,
  AssistantIntentTagSchema,
  AssistantPlaybookRuleSchema,
  AssistantPlaybookRulesSchema,
  MAX_EVAL_CASES,
  MAX_GUIDANCE_CHARS_PER_TURN,
  MAX_MATCHED_RULES_PER_TURN,
  MAX_PLAYBOOK_RULES,
  classifyAssistantIntent,
  normalizeSafeView,
  type AssistantEvalCase,
  type AssistantIntentTag,
  type AssistantPlaybookRule,
  type AssistantPlaybookRules,
} from './assistant-evolution-policy.js';
import {
  DEFAULT_ASSISTANT_REPLAY_BUDGET,
  matchPlaybookRules,
  proposePlaybookUpgrade,
  runAssistantEvolutionReplay,
  type AssistantEvolutionReplayReport,
  type PlaybookMatchResult,
  type PlaybookProposalResult,
} from './assistant-evolution-replay.js';

const MAX_VERSIONS = 80;
const MAX_REPLAYS = 100;
const MAX_DECISIONS = 200;
const MAX_TELEMETRY = 300;
const MAX_STATE_BYTES = 16 * 1024 * 1024;

const uuid = z.string().uuid();
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const stamp = z.string().datetime();
const revisionSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const actionKindSchema = z.enum(['add_rule', 'custom_rule', 'disable_rule']);

const versionSchema = z
  .object({
    id: uuid,
    label: z.string().min(2).max(16),
    parentVersionId: uuid.nullable(),
    loadedVersionId: uuid.nullable(),
    actionKind: actionKindSchema.nullable(),
    rules: AssistantPlaybookRulesSchema,
    rulesHash: sha,
    addedRule: AssistantPlaybookRuleSchema.nullable(),
    disabledRuleId: z.string().min(1).max(96).nullable(),
    proposalSummary: z.string().min(1).max(500).nullable(),
    evidenceCaseIds: z.array(z.string().min(1).max(96)).max(MAX_EVAL_CASES).default([]),
    status: z.enum(['initial', 'pending', 'accepted', 'rejected']),
    createdAt: stamp,
  })
  .strict();

const replayRecordSchema = z
  .object({
    id: uuid,
    activeVersionId: uuid,
    parentVersionId: uuid,
    candidateVersionId: uuid,
    loadedVersionId: uuid,
    actionKind: actionKindSchema,
    casesHash: sha,
    activeRulesHash: sha,
    candidateRulesHash: sha,
    counterfactualLoadedVersionId: uuid,
    counterfactualRulesHash: sha,
    report: z.unknown(),
    reportHash: sha,
    createdAt: stamp,
  })
  .strict();

const decisionSchema = z
  .object({
    id: uuid,
    action: z.enum(['accept', 'reject', 'rollback', 'toggle_runtime']),
    versionId: uuid,
    fromVersionId: uuid,
    toVersionId: uuid,
    replayId: uuid.nullable(),
    revision: revisionSchema,
    detail: z.string().min(1).max(240),
    createdAt: stamp,
  })
  .strict();

const telemetryEntrySchema = z
  .object({
    taskId: z.string().min(1).max(96),
    versionId: uuid.nullable(),
    ruleIds: z.array(z.string().min(1).max(96)).max(MAX_MATCHED_RULES_PER_TURN),
    view: z.string().max(64).nullable(),
    intentTags: z.array(AssistantIntentTagSchema).max(4),
    status: z.enum(['completed', 'failed', 'interrupted', 'awaiting_confirmation']),
    feedback: z.enum(['helpful', 'not_helpful']).nullable(),
    recordedAt: stamp,
    updatedAt: stamp,
  })
  .strict();

const stateSchema = z
  .object({
    schemaVersion: z.literal(1),
    ownerHash: sha,
    revision: revisionSchema,
    initialVersionId: uuid,
    activeVersionId: uuid,
    candidateVersionId: uuid.nullable(),
    runtimeEnabled: z.boolean(),
    benchmarkCases: AssistantEvalCasesSchema,
    benchmarkCasesHash: sha,
    versions: z.array(versionSchema).min(1).max(MAX_VERSIONS),
    replays: z.array(replayRecordSchema).max(MAX_REPLAYS),
    decisions: z.array(decisionSchema).max(MAX_DECISIONS),
    telemetry: z.array(telemetryEntrySchema).max(MAX_TELEMETRY),
    createdAt: stamp,
    updatedAt: stamp,
  })
  .strict();

const envelopeSchema = z.object({ sha256: sha, payload: stateSchema }).strict();
const lockSchema = z.object({ pid: z.number().int().positive(), nonce: uuid, createdAt: stamp }).strict();

type State = z.infer<typeof stateSchema>;
type Lock = z.infer<typeof lockSchema>;

export type AssistantEvolutionVersion = z.infer<typeof versionSchema>;
export type AssistantEvolutionDecision = z.infer<typeof decisionSchema>;
export type AssistantEvolutionTelemetryEntry = z.infer<typeof telemetryEntrySchema>;
export type AssistantEvolutionReplayRecord = Omit<z.infer<typeof replayRecordSchema>, 'report'> & {
  report: AssistantEvolutionReplayReport;
};

export interface AssistantEvolutionEffectiveness {
  activeVersionHits: number;
  activeCompleted: number;
  activeFailed: number;
  activeHelpful: number;
  activeNotHelpful: number;
  activeCompletionRate: number | null;
  activeHelpfulRate: number | null;
  baselineHits: number;
  baselineCompleted: number;
  baselineFailed: number;
  baselineHelpful: number;
  baselineNotHelpful: number;
  baselineCompletionRate: number | null;
  baselineHelpfulRate: number | null;
  perRule: Array<{
    ruleId: string;
    hits: number;
    completed: number;
    failed: number;
    helpful: number;
    notHelpful: number;
  }>;
  recentAttributions: AssistantEvolutionTelemetryEntry[];
}

export interface AssistantEvolutionOverview {
  revision: number;
  initialVersionId: string;
  activeVersionId: string;
  activeVersionLabel: string;
  candidateVersionId: string | null;
  runtimeEnabled: boolean;
  runtimeActive: boolean;
  activeRules: AssistantPlaybookRules;
  candidateVersion: AssistantEvolutionVersion | null;
  latestReplay: AssistantEvolutionReplayRecord | null;
  benchmark: {
    caseCount: number;
    casesHash: string;
    rehearsalOnly: boolean;
    slices: { frozen: number; adaptive: number; holdout: number };
    sources: Record<string, number>;
  };
  versions: Array<{
    id: string;
    label: string;
    parentVersionId: string | null;
    loadedVersionId: string | null;
    actionKind: string | null;
    status: AssistantEvolutionVersion['status'];
    ruleCount: number;
    enabledRuleCount: number;
    addedRuleTitle: string | null;
    disabledRuleId: string | null;
    proposalSummary: string | null;
    createdAt: string;
  }>;
  rollbackTargets: Array<{ id: string; label: string; ruleCount: number; createdAt: string }>;
  decisions: AssistantEvolutionDecision[];
  effectiveness: AssistantEvolutionEffectiveness;
  counts: {
    acceptedRounds: number;
    inheritedRounds: number;
    activeRules: number;
    enabledRules: number;
    replays: number;
    pendingCandidate: boolean;
  };
  capabilities: {
    mode: 'bounded_deterministic_playbook_evolution';
    productionCodeModified: false;
    automaticPromotion: false;
    runtimeInjectionSupported: true;
    maxRules: number;
    maxMatchedRulesPerTurn: number;
    maxGuidanceCharsPerTurn: number;
  };
  updatedAt: string;
}

export interface AssistantEvolutionOptions {
  stateDir?: string;
}

export class AssistantEvolutionError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 400,
  ) {
    super(code);
    this.name = 'AssistantEvolutionError';
  }
}

function fail(code: string, status = 400): never {
  throw new AssistantEvolutionError('assistant_evo_' + code, status);
}

const codeIs = (error: unknown, code: string) => (error as NodeJS.ErrnoException)?.code === code;
const queues = new Map<string, Promise<void>>();
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const iso = () => new Date().toISOString();
const clone = <T>(value: T): T => structuredClone(value);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

const hash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');

function ownerHash(owner: string): string {
  if (
    typeof owner !== 'string' ||
    !owner.trim() ||
    owner !== owner.trim() ||
    owner.length > 512 ||
    /[\u0000-\u001f\u007f]/.test(owner)
  ) {
    fail('identity_required', 401);
  }
  return createHash('sha256').update(owner).digest('hex');
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !codeIs(error, 'ESRCH');
  }
}

function freshState(owner: string): State {
  const now = iso();
  const initialId = randomUUID();
  const emptyRules: AssistantPlaybookRules = [];
  const emptyCases: AssistantEvalCase[] = [];
  return {
    schemaVersion: 1,
    ownerHash: owner,
    revision: 1,
    initialVersionId: initialId,
    activeVersionId: initialId,
    candidateVersionId: null,
    runtimeEnabled: false,
    benchmarkCases: emptyCases,
    benchmarkCasesHash: hash(emptyCases),
    versions: [
      {
        id: initialId,
        label: 'v0',
        parentVersionId: null,
        loadedVersionId: null,
        actionKind: null,
        rules: emptyRules,
        rulesHash: hash(emptyRules),
        addedRule: null,
        disabledRuleId: null,
        proposalSummary: null,
        evidenceCaseIds: [],
        status: 'initial',
        createdAt: now,
      },
    ],
    replays: [],
    decisions: [],
    telemetry: [],
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Owner-scoped verifiable ledger for Platform Assistant playbook self-evolution.
 * Stores versioned rule packages, deterministic replay proofs, rollback lineage,
 * and live runtime effectiveness telemetry (zero raw prompts or secrets).
 */
export class AssistantEvolutionService {
  readonly stateDir: string;

  constructor(options: AssistantEvolutionOptions = {}) {
    this.stateDir = resolve(
      options.stateDir ??
        process.env.RDK_ASSISTANT_EVOLUTION_STATE_DIR ??
        join(homedir(), '.local', 'state', 'd-obs', 'assistant-evolution'),
    );
  }

  async overview(owner: string): Promise<AssistantEvolutionOverview> {
    const state = await this.read(ownerHash(owner));
    return clone(this.buildOverview(state));
  }

  async getActiveRuntimePolicy(owner: string): Promise<{
    enabled: boolean;
    versionId: string | null;
    versionLabel: string | null;
    rules: AssistantPlaybookRules;
  }> {
    try {
      const state = await this.read(ownerHash(owner));
      const active = this.version(state, state.activeVersionId);
      if (!state.runtimeEnabled || active.status !== 'accepted') {
        return { enabled: false, versionId: null, versionLabel: null, rules: [] };
      }
      const enabledRules = active.rules.filter((r) => r.enabled);
      if (!enabledRules.length) {
        return { enabled: false, versionId: null, versionLabel: null, rules: [] };
      }
      return {
        enabled: true,
        versionId: active.id,
        versionLabel: active.label,
        rules: clone(enabledRules),
      };
    } catch {
      return { enabled: false, versionId: null, versionLabel: null, rules: [] };
    }
  }

  async propose(
    owner: string,
    input: {
      expectedRevision: number;
      cases: AssistantEvalCase[];
      catalogOperationIds: Iterable<string>;
      customRule?: AssistantPlaybookRule;
      disableRuleId?: string;
    },
  ): Promise<AssistantEvolutionOverview> {
    const expectedRevision = revisionSchema.safeParse(input.expectedRevision);
    if (!expectedRevision.success) fail('invalid_input');
    const casesResult = AssistantEvalCasesSchema.safeParse(input.cases);
    if (!casesResult.success) fail('invalid_cases');
    const catalog = new Set(input.catalogOperationIds);

    return this.mutate(owner, (state) => {
      this.cas(state, expectedRevision.data);
      if (state.candidateVersionId) fail('candidate_pending', 409);
      if (state.versions.length >= MAX_VERSIONS) fail('version_limit', 409);
      if (state.replays.length >= MAX_REPLAYS) fail('replay_limit', 409);

      const active = this.version(state, state.activeVersionId);
      const initial = this.version(state, state.initialVersionId);
      const adaptiveCases = casesResult.data.filter((item) => item.slice === 'adaptive');

      const proposal: PlaybookProposalResult = proposePlaybookUpgrade({
        adaptiveCases,
        activeRules: active.rules,
        catalogOperationIds: catalog,
        customRule: input.customRule,
        disableRuleId: input.disableRuleId,
      });

      if (proposal.status !== 'proposed') {
        fail('proposal_' + proposal.status, 409);
      }

      const nextLabel = `v${state.versions.length}`;
      const now = iso();
      const candidate: AssistantEvolutionVersion = {
        id: randomUUID(),
        label: nextLabel,
        parentVersionId: active.id,
        loadedVersionId: active.id,
        actionKind: proposal.actionKind,
        rules: proposal.rules,
        rulesHash: hash(proposal.rules),
        addedRule: proposal.addedRule,
        disabledRuleId: proposal.disabledRuleId,
        proposalSummary: proposal.reason,
        evidenceCaseIds: proposal.evidenceCaseIds,
        status: 'pending',
        createdAt: now,
      };

      const counterfactual = proposePlaybookUpgrade({
        adaptiveCases,
        activeRules: initial.rules,
        catalogOperationIds: catalog,
        ...(proposal.actionKind === 'custom_rule' && proposal.addedRule
          ? { customRule: proposal.addedRule }
          : {}),
      });

      const report = runAssistantEvolutionReplay({
        cases: casesResult.data,
        activeRules: active.rules,
        candidateRules: candidate.rules,
        noRetentionRules: counterfactual.rules,
        catalogOperationIds: catalog,
        actionKind: proposal.actionKind,
        budget: DEFAULT_ASSISTANT_REPLAY_BUDGET,
      });

      state.benchmarkCases = clone(casesResult.data);
      state.benchmarkCasesHash = hash(casesResult.data);
      state.versions.push(candidate);
      state.candidateVersionId = candidate.id;
      state.replays.push({
        id: randomUUID(),
        activeVersionId: active.id,
        parentVersionId: active.id,
        candidateVersionId: candidate.id,
        loadedVersionId: candidate.loadedVersionId!,
        actionKind: proposal.actionKind,
        casesHash: state.benchmarkCasesHash,
        activeRulesHash: active.rulesHash,
        candidateRulesHash: candidate.rulesHash,
        counterfactualLoadedVersionId: initial.id,
        counterfactualRulesHash: hash(counterfactual.rules),
        report,
        reportHash: hash(report),
        createdAt: now,
      });

      this.touch(state);
      return this.buildOverview(state);
    });
  }

  async replay(
    owner: string,
    input: { expectedRevision: number; catalogOperationIds: Iterable<string> },
  ): Promise<AssistantEvolutionOverview> {
    const expectedRevision = revisionSchema.safeParse(input.expectedRevision);
    if (!expectedRevision.success) fail('invalid_input');
    const catalog = new Set(input.catalogOperationIds);

    return this.mutate(owner, (state) => {
      this.cas(state, expectedRevision.data);
      if (state.replays.length >= MAX_REPLAYS) fail('replay_limit', 409);
      const candidate = this.candidate(state);
      const active = this.version(state, state.activeVersionId);
      const initial = this.version(state, state.initialVersionId);
      const actionKind = candidate.actionKind ?? 'add_rule';
      const adaptiveCases = state.benchmarkCases.filter((c) => c.slice === 'adaptive');
      const counterfactual = proposePlaybookUpgrade({
        adaptiveCases,
        activeRules: initial.rules,
        catalogOperationIds: catalog,
        ...(actionKind === 'custom_rule' && candidate.addedRule
          ? { customRule: candidate.addedRule }
          : {}),
      });
      const report = runAssistantEvolutionReplay({
        cases: state.benchmarkCases,
        activeRules: active.rules,
        candidateRules: candidate.rules,
        noRetentionRules: counterfactual.rules,
        catalogOperationIds: catalog,
        actionKind,
        budget: DEFAULT_ASSISTANT_REPLAY_BUDGET,
      });
      state.replays.push({
        id: randomUUID(),
        activeVersionId: active.id,
        parentVersionId: active.id,
        candidateVersionId: candidate.id,
        loadedVersionId: candidate.loadedVersionId!,
        actionKind,
        casesHash: state.benchmarkCasesHash,
        activeRulesHash: active.rulesHash,
        candidateRulesHash: candidate.rulesHash,
        counterfactualLoadedVersionId: initial.id,
        counterfactualRulesHash: hash(counterfactual.rules),
        report,
        reportHash: hash(report),
        createdAt: iso(),
      });
      this.touch(state);
      return this.buildOverview(state);
    });
  }

  async accept(
    owner: string,
    input: { expectedRevision: number; catalogOperationIds: Iterable<string> },
  ): Promise<AssistantEvolutionOverview> {
    const expectedRevision = revisionSchema.safeParse(input.expectedRevision);
    if (!expectedRevision.success) fail('invalid_input');
    const catalog = new Set(input.catalogOperationIds);

    return this.mutate(owner, (state) => {
      this.cas(state, expectedRevision.data);
      const candidate = this.candidate(state);
      const replay = state.replays.at(-1);
      if (!replay) fail('gate_required', 409);
      if (
        replay.candidateVersionId !== candidate.id ||
        replay.activeVersionId !== state.activeVersionId ||
        replay.parentVersionId !== candidate.parentVersionId ||
        replay.casesHash !== state.benchmarkCasesHash
      ) {
        fail('stale_replay', 409);
      }

      const active = this.version(state, state.activeVersionId);
      const initial = this.version(state, state.initialVersionId);
      const actionKind = candidate.actionKind ?? 'add_rule';
      const adaptiveCases = state.benchmarkCases.filter((c) => c.slice === 'adaptive');
      const counterfactual = proposePlaybookUpgrade({
        adaptiveCases,
        activeRules: initial.rules,
        catalogOperationIds: catalog,
        ...(actionKind === 'custom_rule' && candidate.addedRule
          ? { customRule: candidate.addedRule }
          : {}),
      });

      // Server-side deterministic recomputation before accepting!
      const recomputed = runAssistantEvolutionReplay({
        cases: state.benchmarkCases,
        activeRules: active.rules,
        candidateRules: candidate.rules,
        noRetentionRules: counterfactual.rules,
        catalogOperationIds: catalog,
        actionKind,
        budget: DEFAULT_ASSISTANT_REPLAY_BUDGET,
      });

      if (
        hash(recomputed) !== replay.reportHash ||
        replay.activeRulesHash !== active.rulesHash ||
        replay.candidateRulesHash !== candidate.rulesHash ||
        replay.counterfactualLoadedVersionId !== initial.id
      ) {
        fail('stale_replay', 409);
      }
      if (!recomputed.gate.passed) fail('gate_failed', 409);

      this.decide(
        state,
        'accept',
        candidate.id,
        candidate.id,
        replay.id,
        `接受 ${candidate.label} 并生效到平台助手`,
      );
      candidate.status = 'accepted';
      state.activeVersionId = candidate.id;
      state.candidateVersionId = null;
      state.runtimeEnabled = candidate.rules.some((r) => r.enabled);
      this.touch(state);
      return this.buildOverview(state);
    });
  }

  async reject(
    owner: string,
    input: { expectedRevision: number },
  ): Promise<AssistantEvolutionOverview> {
    const expectedRevision = revisionSchema.safeParse(input.expectedRevision);
    if (!expectedRevision.success) fail('invalid_input');

    return this.mutate(owner, (state) => {
      this.cas(state, expectedRevision.data);
      const candidate = this.candidate(state);
      const replay = state.replays.at(-1);
      this.decide(
        state,
        'reject',
        candidate.id,
        state.activeVersionId,
        replay?.candidateVersionId === candidate.id ? replay.id : null,
        `拒绝候选 ${candidate.label}`,
      );
      candidate.status = 'rejected';
      state.candidateVersionId = null;
      this.touch(state);
      return this.buildOverview(state);
    });
  }

  async rollback(
    owner: string,
    input: { expectedRevision: number; versionId: string },
  ): Promise<AssistantEvolutionOverview> {
    const expectedRevision = revisionSchema.safeParse(input.expectedRevision);
    const targetId = uuid.safeParse(input.versionId);
    if (!expectedRevision.success || !targetId.success) fail('invalid_input');

    return this.mutate(owner, (state) => {
      this.cas(state, expectedRevision.data);
      if (state.candidateVersionId) fail('candidate_pending', 409);
      if (targetId.data === state.activeVersionId || !this.ancestors(state).has(targetId.data)) {
        fail('rollback_ancestor_required', 409);
      }
      const target = this.version(state, targetId.data);
      if (target.status !== 'initial' && target.status !== 'accepted') {
        fail('rollback_ancestor_required', 409);
      }
      this.decide(
        state,
        'rollback',
        target.id,
        target.id,
        null,
        `回退至祖先版本 ${target.label}`,
      );
      state.activeVersionId = target.id;
      state.runtimeEnabled = target.status === 'accepted' && target.rules.some((r) => r.enabled);
      this.touch(state);
      return this.buildOverview(state);
    });
  }

  async setRuntimeEnabled(
    owner: string,
    input: { expectedRevision: number; enabled: boolean },
  ): Promise<AssistantEvolutionOverview> {
    const expectedRevision = revisionSchema.safeParse(input.expectedRevision);
    if (!expectedRevision.success || typeof input.enabled !== 'boolean') fail('invalid_input');

    return this.mutate(owner, (state) => {
      this.cas(state, expectedRevision.data);
      const active = this.version(state, state.activeVersionId);
      if (input.enabled && (active.status !== 'accepted' || !active.rules.some((r) => r.enabled))) {
        fail('accepted_rules_required', 409);
      }
      state.runtimeEnabled = input.enabled;
      this.decide(
        state,
        'toggle_runtime',
        active.id,
        active.id,
        null,
        input.enabled ? `启用 ${active.label} 助手运行时注入` : `暂停 ${active.label} 助手运行时注入`,
      );
      this.touch(state);
      return this.buildOverview(state);
    });
  }

  /**
   * Best-effort live attribution recording. Deliberately does NOT increment policy
   * `revision`, so live assistant chats never cause stale_revision CAS collisions
   * while an operator is reviewing a candidate on the Evolution page.
   */
  async recordTaskOutcome(
    owner: string,
    input: {
      taskId: string;
      versionId?: string | null;
      ruleIds?: string[];
      view?: string;
      intentTags?: AssistantIntentTag[];
      status?: AssistantEvolutionTelemetryEntry['status'];
      feedback?: 'helpful' | 'not_helpful' | null;
    },
  ): Promise<void> {
    const taskId = String(input.taskId ?? '').trim().slice(0, 96);
    if (!taskId) return;

    await this.mutate(owner, (state) => {
      const now = iso();
      const existing = state.telemetry.find((item) => item.taskId === taskId);
      if (existing) {
        if (input.status) existing.status = input.status;
        if (input.feedback !== undefined) existing.feedback = input.feedback;
        existing.updatedAt = now;
        return;
      }
      if (!input.status) return;
      const validVersionId =
        input.versionId && uuid.safeParse(input.versionId).success ? input.versionId : null;
      const ruleIds = (input.ruleIds ?? [])
        .map((id) => String(id).trim().slice(0, 96))
        .filter(Boolean)
        .slice(0, MAX_MATCHED_RULES_PER_TURN);
      const entry: AssistantEvolutionTelemetryEntry = {
        taskId,
        versionId: validVersionId,
        ruleIds,
        view: normalizeSafeView(input.view) ?? null,
        intentTags: (input.intentTags ?? ['general']).slice(0, 4),
        status: input.status,
        feedback: input.feedback ?? null,
        recordedAt: now,
        updatedAt: now,
      };
      state.telemetry.push(entry);
      if (state.telemetry.length > MAX_TELEMETRY) {
        state.telemetry.splice(0, state.telemetry.length - MAX_TELEMETRY);
      }
    });
  }

  async simulate(
    owner: string,
    input: {
      message?: string;
      view?: string;
      failedOperationId?: string;
      httpStatus?: number;
      errorCode?: string;
      assistantErrorCode?: string;
      versionId?: string;
    },
  ): Promise<{
    versionId: string;
    versionLabel: string;
    runtimeActive: boolean;
    intentTags: AssistantIntentTag[];
    match: PlaybookMatchResult;
    injectedFragments: Array<{
      ruleId: string;
      title: string;
      kind: string;
      recommendedOperations: string[];
      avoidOperations: string[];
      guidance: string;
    }>;
  }> {
    const state = await this.read(ownerHash(owner));
    const targetId = input.versionId ?? state.activeVersionId;
    const version = this.version(state, targetId);
    const view = normalizeSafeView(input.view);
    const intentTags = classifyAssistantIntent({
      goal: input.message,
      view,
      operationIds: input.failedOperationId ? [input.failedOperationId] : [],
    });
    const match = matchPlaybookRules(
      version.rules,
      {
        view,
        intentTags,
        message: input.message,
        operationId: input.failedOperationId,
        httpStatus: input.httpStatus,
        errorCode: input.errorCode,
        assistantErrorCode: input.assistantErrorCode,
      },
      DEFAULT_ASSISTANT_REPLAY_BUDGET,
    );
    return {
      versionId: version.id,
      versionLabel: version.label,
      runtimeActive:
        state.runtimeEnabled &&
        version.id === state.activeVersionId &&
        version.status === 'accepted',
      intentTags,
      match,
      injectedFragments: match.matchedRules.map((rule) => ({
        ruleId: rule.id,
        title: rule.title,
        kind: rule.kind,
        recommendedOperations: rule.recommendedOperations,
        avoidOperations: rule.avoidOperations,
        guidance: rule.guidance,
      })),
    };
  }

  private buildOverview(state: State): AssistantEvolutionOverview {
    const active = this.version(state, state.activeVersionId);
    const candidate = state.candidateVersionId
      ? this.version(state, state.candidateVersionId)
      : null;
    const rawLatestReplay = candidate
      ? [...state.replays].reverse().find((r) => r.candidateVersionId === candidate.id) ?? null
      : state.replays.at(-1) ?? null;

    const latestReplay = rawLatestReplay
      ? ({
          ...rawLatestReplay,
          report: rawLatestReplay.report as AssistantEvolutionReplayReport,
        } as AssistantEvolutionReplayRecord)
      : null;

    const acceptedRounds = state.decisions.filter((d) => d.action === 'accept').length;
    const inheritedRounds = state.decisions.filter(
      (d) =>
        d.action === 'accept' &&
        this.version(state, d.versionId).loadedVersionId !== state.initialVersionId,
    ).length;

    const ancestorIds = this.ancestors(state);
    const rollbackTargets = state.versions
      .filter(
        (v) =>
          ancestorIds.has(v.id) && (v.status === 'initial' || v.status === 'accepted'),
      )
      .reverse()
      .map((v) => ({
        id: v.id,
        label: v.label,
        ruleCount: v.rules.filter((r) => r.enabled).length,
        createdAt: v.createdAt,
      }));

    const sources: Record<string, number> = {};
    for (const item of state.benchmarkCases) {
      sources[item.source] = (sources[item.source] ?? 0) + 1;
    }

    return {
      revision: state.revision,
      initialVersionId: state.initialVersionId,
      activeVersionId: state.activeVersionId,
      activeVersionLabel: active.label,
      candidateVersionId: state.candidateVersionId,
      runtimeEnabled: state.runtimeEnabled,
      runtimeActive:
        state.runtimeEnabled &&
        active.status === 'accepted' &&
        active.rules.some((r) => r.enabled),
      activeRules: active.rules,
      candidateVersion: candidate,
      latestReplay,
      benchmark: {
        caseCount: state.benchmarkCases.length,
        casesHash: state.benchmarkCasesHash,
        rehearsalOnly:
          state.benchmarkCases.length > 0 &&
          state.benchmarkCases.every((c) => c.source === 'synthetic_rehearsal'),
        slices: {
          frozen: state.benchmarkCases.filter((c) => c.slice === 'frozen').length,
          adaptive: state.benchmarkCases.filter((c) => c.slice === 'adaptive').length,
          holdout: state.benchmarkCases.filter((c) => c.slice === 'holdout').length,
        },
        sources,
      },
      versions: state.versions.map((v) => ({
        id: v.id,
        label: v.label,
        parentVersionId: v.parentVersionId,
        loadedVersionId: v.loadedVersionId,
        actionKind: v.actionKind,
        status: v.status,
        ruleCount: v.rules.length,
        enabledRuleCount: v.rules.filter((r) => r.enabled).length,
        addedRuleTitle: v.addedRule?.title ?? null,
        disabledRuleId: v.disabledRuleId,
        proposalSummary: v.proposalSummary,
        createdAt: v.createdAt,
      })),
      rollbackTargets,
      decisions: state.decisions.slice(-30).reverse(),
      effectiveness: this.computeEffectiveness(state),
      counts: {
        acceptedRounds,
        inheritedRounds,
        activeRules: active.rules.length,
        enabledRules: active.rules.filter((r) => r.enabled).length,
        replays: state.replays.length,
        pendingCandidate: Boolean(state.candidateVersionId),
      },
      capabilities: {
        mode: 'bounded_deterministic_playbook_evolution',
        productionCodeModified: false,
        automaticPromotion: false,
        runtimeInjectionSupported: true,
        maxRules: MAX_PLAYBOOK_RULES,
        maxMatchedRulesPerTurn: MAX_MATCHED_RULES_PER_TURN,
        maxGuidanceCharsPerTurn: MAX_GUIDANCE_CHARS_PER_TURN,
      },
      updatedAt: state.updatedAt,
    };
  }

  private computeEffectiveness(state: State): AssistantEvolutionEffectiveness {
    const withRules = state.telemetry.filter((t) => t.versionId !== null && t.ruleIds.length > 0);
    const baseline = state.telemetry.filter((t) => t.versionId === null || t.ruleIds.length === 0);

    const summarize = (list: AssistantEvolutionTelemetryEntry[]) => {
      const completed = list.filter((t) => t.status === 'completed').length;
      const failed = list.filter((t) => t.status === 'failed' || t.status === 'interrupted').length;
      const helpful = list.filter((t) => t.feedback === 'helpful').length;
      const notHelpful = list.filter((t) => t.feedback === 'not_helpful').length;
      const rated = helpful + notHelpful;
      const terminal = completed + failed;
      return {
        hits: list.length,
        completed,
        failed,
        helpful,
        notHelpful,
        completionRate: terminal > 0 ? completed / terminal : null,
        helpfulRate: rated > 0 ? helpful / rated : null,
      };
    };

    const activeStats = summarize(withRules);
    const baseStats = summarize(baseline);

    const perRuleMap = new Map<
      string,
      { ruleId: string; hits: number; completed: number; failed: number; helpful: number; notHelpful: number }
    >();
    for (const entry of withRules) {
      for (const ruleId of entry.ruleIds) {
        const rec = perRuleMap.get(ruleId) ?? {
          ruleId,
          hits: 0,
          completed: 0,
          failed: 0,
          helpful: 0,
          notHelpful: 0,
        };
        rec.hits += 1;
        if (entry.status === 'completed') rec.completed += 1;
        if (entry.status === 'failed' || entry.status === 'interrupted') rec.failed += 1;
        if (entry.feedback === 'helpful') rec.helpful += 1;
        if (entry.feedback === 'not_helpful') rec.notHelpful += 1;
        perRuleMap.set(ruleId, rec);
      }
    }

    return {
      activeVersionHits: activeStats.hits,
      activeCompleted: activeStats.completed,
      activeFailed: activeStats.failed,
      activeHelpful: activeStats.helpful,
      activeNotHelpful: activeStats.notHelpful,
      activeCompletionRate: activeStats.completionRate,
      activeHelpfulRate: activeStats.helpfulRate,
      baselineHits: baseStats.hits,
      baselineCompleted: baseStats.completed,
      baselineFailed: baseStats.failed,
      baselineHelpful: baseStats.helpful,
      baselineNotHelpful: baseStats.notHelpful,
      baselineCompletionRate: baseStats.completionRate,
      baselineHelpfulRate: baseStats.helpfulRate,
      perRule: [...perRuleMap.values()].sort((a, b) => b.hits - a.hits),
      recentAttributions: state.telemetry.slice(-12).reverse(),
    };
  }

  private version(state: State, id: string): AssistantEvolutionVersion {
    const found = state.versions.find((v) => v.id === id);
    if (!found) fail('not_found', 404);
    return found;
  }

  private candidate(state: State): AssistantEvolutionVersion {
    if (!state.candidateVersionId) fail('candidate_required', 409);
    const candidate = this.version(state, state.candidateVersionId);
    if (
      candidate.status !== 'pending' ||
      candidate.parentVersionId !== state.activeVersionId ||
      candidate.loadedVersionId !== state.activeVersionId
    ) {
      fail('stale_candidate', 409);
    }
    return candidate;
  }

  private ancestors(state: State): Set<string> {
    const result = new Set<string>();
    let id = this.version(state, state.activeVersionId).parentVersionId;
    while (id) {
      if (result.has(id)) fail('corrupt_state', 503);
      result.add(id);
      id = this.version(state, id).parentVersionId;
    }
    return result;
  }

  private cas(state: State, expected: number) {
    if (state.revision !== expected) fail('stale_revision', 409);
  }

  private touch(state: State) {
    if (state.revision >= Number.MAX_SAFE_INTEGER) fail('revision_limit', 409);
    state.revision += 1;
    state.updatedAt = iso();
  }

  private decide(
    state: State,
    action: AssistantEvolutionDecision['action'],
    versionId: string,
    toVersionId: string,
    replayId: string | null,
    detail: string,
  ) {
    if (state.decisions.length >= MAX_DECISIONS) {
      state.decisions.shift();
    }
    state.decisions.push({
      id: randomUUID(),
      action,
      versionId,
      fromVersionId: state.activeVersionId,
      toVersionId,
      replayId,
      revision: state.revision + 1,
      detail: detail.slice(0, 240),
      createdAt: iso(),
    });
  }

  private validate(state: State, expectedOwner: string) {
    if (
      state.ownerHash !== expectedOwner ||
      hash(state.benchmarkCases) !== state.benchmarkCasesHash ||
      new Set(state.versions.map((v) => v.id)).size !== state.versions.length
    ) {
      fail('corrupt_state', 503);
    }
    const initial = state.versions[0];
    if (initial.id !== state.initialVersionId || initial.status !== 'initial') {
      fail('corrupt_state', 503);
    }
    for (const v of state.versions) {
      if (hash(v.rules) !== v.rulesHash) fail('corrupt_state', 503);
    }
    const active = state.versions.find((v) => v.id === state.activeVersionId);
    if (!active || (active.status !== 'initial' && active.status !== 'accepted')) {
      fail('corrupt_state', 503);
    }
    const pending = state.versions.filter((v) => v.status === 'pending');
    if (
      pending.length !== Number(state.candidateVersionId !== null) ||
      (pending.length && pending[0].id !== state.candidateVersionId)
    ) {
      fail('corrupt_state', 503);
    }
  }

  private async read(owner: string): Promise<State> {
    const filePath = join(this.stateDir, owner + '.json');
    try {
      const directory = await lstat(this.stateDir);
      if (!directory.isDirectory() || directory.isSymbolicLink()) fail('unsafe_state_path', 503);
      const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > MAX_STATE_BYTES) fail('corrupt_state', 503);
        const raw: unknown = JSON.parse(await file.readFile('utf8'));
        const envelope = envelopeSchema.safeParse(raw);
        if (!envelope.success || hash(envelope.data.payload) !== envelope.data.sha256) {
          fail('corrupt_state', 503);
        }
        this.validate(envelope.data.payload, owner);
        return envelope.data.payload;
      } finally {
        await file.close();
      }
    } catch (error) {
      if (codeIs(error, 'ENOENT')) return freshState(owner);
      if (error instanceof AssistantEvolutionError) throw error;
      fail('corrupt_state', 503);
    }
  }

  private async save(state: State) {
    this.validate(state, state.ownerHash);
    const payload = stateSchema.parse(state);
    const text = JSON.stringify({ sha256: hash(payload), payload });
    if (Buffer.byteLength(text) > MAX_STATE_BYTES) fail('state_quota', 409);
    const target = join(this.stateDir, state.ownerHash + '.json');
    const temporary = join(this.stateDir, '.' + state.ownerHash + '.' + randomUUID() + '.tmp');
    try {
      const file = await open(
        temporary,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await file.writeFile(text);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, target);
      await chmod(target, 0o600);
      const directory = await open(this.stateDir, constants.O_RDONLY);
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } finally {
      await unlink(temporary).catch((error) => {
        if (!codeIs(error, 'ENOENT')) throw error;
      });
    }
  }

  private async lockRecord(path: string): Promise<Lock | null> {
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 1024) fail('unsafe_lock', 503);
      return lockSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    } catch (error) {
      if (codeIs(error, 'ENOENT')) return null;
      if (error instanceof AssistantEvolutionError) throw error;
      fail('unsafe_lock', 503);
    }
  }

  private async exclusive(path: string, record: Lock): Promise<boolean> {
    const temporary = path + '.' + record.nonce + '.tmp';
    try {
      const file = await open(
        temporary,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await file.writeFile(JSON.stringify(record));
        await file.sync();
      } finally {
        await file.close();
      }
      try {
        await link(temporary, path);
        return true;
      } catch (error) {
        if (codeIs(error, 'EEXIST')) return false;
        throw error;
      }
    } finally {
      await unlink(temporary).catch((error) => {
        if (!codeIs(error, 'ENOENT')) throw error;
      });
    }
  }

  private async release(path: string, nonce: string) {
    const record = await this.lockRecord(path);
    if (record?.nonce === nonce) await unlink(path);
  }

  private async lock(owner: string): Promise<() => Promise<void>> {
    await mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    const info = await lstat(this.stateDir);
    if (!info.isDirectory() || info.isSymbolicLink()) fail('unsafe_state_path', 503);
    await chmod(this.stateDir, 0o700);
    const lockPath = join(this.stateDir, owner + '.lock');
    const guardPath = join(this.stateDir, owner + '.guard');
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const guard: Lock = { pid: process.pid, nonce: randomUUID(), createdAt: iso() };
      if (!(await this.exclusive(guardPath, guard))) {
        const held = await this.lockRecord(guardPath);
        if (held && !alive(held.pid)) fail('stale_lock', 503);
        await pause(20);
        continue;
      }
      let acquired: Lock | null = null;
      try {
        const held = await this.lockRecord(lockPath);
        if (held && !alive(held.pid)) await this.release(lockPath, held.nonce);
        const record: Lock = { pid: process.pid, nonce: randomUUID(), createdAt: iso() };
        if (await this.exclusive(lockPath, record)) acquired = record;
      } finally {
        await this.release(guardPath, guard.nonce);
      }
      if (acquired) {
        const nonce = acquired.nonce;
        return () => this.release(lockPath, nonce);
      }
      await pause(20);
    }
    fail('writer_busy', 409);
  }

  private async mutate<T>(owner: string, operation: (state: State) => T | Promise<T>): Promise<T> {
    const digest = ownerHash(owner);
    const key = join(this.stateDir, digest);
    const previous = queues.get(key) ?? Promise.resolve();
    let complete!: () => void;
    const pending = new Promise<void>((done) => {
      complete = done;
    });
    const tail = previous.then(() => pending);
    queues.set(key, tail);
    await previous;
    try {
      const release = await this.lock(digest);
      try {
        const state = await this.read(digest);
        const result = await operation(state);
        await this.save(state);
        return clone(result);
      } finally {
        await release();
      }
    } finally {
      complete();
      if (queues.get(key) === tail) queues.delete(key);
    }
  }
}

export function createAssistantEvolutionService(options: AssistantEvolutionOptions = {}) {
  return new AssistantEvolutionService(options);
}
