import { z } from 'zod';
import {
  AssistantEvalCasesSchema,
  AssistantPlaybookRuleSchema,
  AssistantPlaybookRulesSchema,
  MAX_EVAL_CASES,
  MAX_GUIDANCE_CHARS_PER_TURN,
  MAX_MATCHED_RULES_PER_TURN,
  MAX_PLAYBOOK_RULES,
  classifyAssistantIntent,
  discoverSiblingReadOperations,
  normalizeSafeView,
  type AssistantEvalCase,
  type AssistantEvalSlice,
  type AssistantIntentTag,
  type AssistantPlaybookRule,
  type AssistantPlaybookRules,
} from './assistant-evolution-policy.js';

/**
 * Deterministic playbook matcher, adaptive-only proposal engine, and three-slice
 * replay verifier with counterfactual (no-retention) comparison.
 */

export const ASSISTANT_EVAL_SLICES: readonly AssistantEvalSlice[] = ['frozen', 'adaptive', 'holdout'];

export const AssistantReplayBudgetSchema = z
  .object({
    maxRuleChecksPerCase: z.number().int().min(1).max(MAX_PLAYBOOK_RULES),
    maxTotalRuleChecks: z.number().int().min(1).max(MAX_PLAYBOOK_RULES * MAX_EVAL_CASES * 3),
    maxMatchedRulesPerTurn: z.number().int().min(1).max(MAX_MATCHED_RULES_PER_TURN),
    maxGuidanceCharsPerTurn: z.number().int().min(100).max(MAX_GUIDANCE_CHARS_PER_TURN),
  })
  .strict();

export type AssistantReplayBudget = z.infer<typeof AssistantReplayBudgetSchema>;

export const DEFAULT_ASSISTANT_REPLAY_BUDGET: Readonly<AssistantReplayBudget> = Object.freeze({
  maxRuleChecksPerCase: MAX_PLAYBOOK_RULES,
  maxTotalRuleChecks: MAX_PLAYBOOK_RULES * MAX_EVAL_CASES * 3,
  maxMatchedRulesPerTurn: MAX_MATCHED_RULES_PER_TURN,
  maxGuidanceCharsPerTurn: MAX_GUIDANCE_CHARS_PER_TURN,
});

export interface PlaybookMatchQuery {
  view?: string;
  intentTags?: AssistantIntentTag[];
  message?: string;
  operationId?: string;
  httpStatus?: number;
  errorCode?: string;
  assistantErrorCode?: string;
  observedOperations?: string[];
}

export interface PlaybookMatchResult {
  matchedRules: AssistantPlaybookRule[];
  recommendedOperations: string[];
  avoidOperations: string[];
  ruleChecks: number;
  guidanceChars: number;
  truncated: boolean;
}

function triggerMatchScore(rule: AssistantPlaybookRule, query: PlaybookMatchQuery): number {
  if (!rule.enabled) return 0;
  const trigger = rule.trigger;
  const view = normalizeSafeView(query.view);
  const intents =
    query.intentTags && query.intentTags.length
      ? query.intentTags
      : classifyAssistantIntent({
          goal: query.message,
          view,
          operationIds: [
            ...(query.operationId ? [query.operationId] : []),
            ...(query.observedOperations ?? []),
          ],
        });
  const opPool = new Set<string>([
    ...(query.operationId ? [query.operationId] : []),
    ...(query.observedOperations ?? []),
  ]);

  let score = 0;

  if (trigger.views?.length) {
    if (!view || !trigger.views.includes(view)) return 0;
    score += 20;
  }
  if (trigger.intentTags?.length) {
    const overlap = trigger.intentTags.filter((tag) => intents.includes(tag)).length;
    if (!overlap) return 0;
    score += 25 * overlap;
  }
  if (trigger.operationIds?.length) {
    const exactCurrent = query.operationId && trigger.operationIds.includes(query.operationId);
    const inObserved = trigger.operationIds.some((id) => opPool.has(id));
    if (!exactCurrent && !inObserved) return 0;
    score += exactCurrent ? 50 : 35;
  }
  if (trigger.httpStatuses?.length) {
    if (query.httpStatus === undefined || !trigger.httpStatuses.includes(query.httpStatus)) {
      return 0;
    }
    score += 35;
  }
  if (trigger.errorCodes?.length) {
    if (!query.errorCode || !trigger.errorCodes.includes(query.errorCode)) return 0;
    score += 45;
  }
  if (trigger.assistantErrorCodes?.length) {
    if (
      !query.assistantErrorCode ||
      !trigger.assistantErrorCodes.includes(query.assistantErrorCode)
    ) {
      return 0;
    }
    score += 45;
  }

  return score > 0 ? score + rule.priority : 0;
}

/**
 * Deterministic bounded matcher shared by BOTH replay verification and live
 * platform-assistant runtime injection.
 */
export function matchPlaybookRules(
  rules: AssistantPlaybookRules,
  query: PlaybookMatchQuery,
  budget: Pick<
    AssistantReplayBudget,
    'maxRuleChecksPerCase' | 'maxMatchedRulesPerTurn' | 'maxGuidanceCharsPerTurn'
  > = DEFAULT_ASSISTANT_REPLAY_BUDGET,
): PlaybookMatchResult {
  const checkedCount = Math.min(rules.length, budget.maxRuleChecksPerCase);
  const scored: Array<{ rule: AssistantPlaybookRule; score: number; index: number }> = [];

  for (let i = 0; i < checkedCount; i += 1) {
    const rule = rules[i];
    const score = triggerMatchScore(rule, query);
    if (score > 0) scored.push({ rule, score, index: i });
  }

  scored.sort(
    (a, b) => b.score - a.score || b.rule.priority - a.rule.priority || a.index - b.index,
  );

  const matchedRules: AssistantPlaybookRule[] = [];
  let guidanceChars = 0;
  let truncated = rules.length > budget.maxRuleChecksPerCase;

  for (const item of scored) {
    if (matchedRules.length >= budget.maxMatchedRulesPerTurn) {
      truncated = true;
      break;
    }
    const nextChars = guidanceChars + item.rule.guidance.length;
    if (nextChars > budget.maxGuidanceCharsPerTurn && matchedRules.length > 0) {
      truncated = true;
      continue;
    }
    matchedRules.push(item.rule);
    guidanceChars = nextChars;
  }

  const recommendedOperations: string[] = [];
  const avoidOperations: string[] = [];
  for (const rule of matchedRules) {
    for (const op of rule.recommendedOperations) {
      if (!recommendedOperations.includes(op)) recommendedOperations.push(op);
    }
    for (const op of rule.avoidOperations) {
      if (!avoidOperations.includes(op)) avoidOperations.push(op);
    }
  }

  return {
    matchedRules,
    recommendedOperations,
    avoidOperations,
    ruleChecks: checkedCount,
    guidanceChars,
    truncated,
  };
}

export interface PlaybookCaseEvalResult {
  caseId: string;
  slice: AssistantEvalSlice;
  kind: AssistantEvalCase['kind'];
  passed: boolean;
  noiseHit: boolean;
  matchedRuleIds: string[];
  ruleChecks: number;
  guidanceChars: number;
  detail: string;
}

export interface PlaybookSliceMetrics {
  total: number;
  passed: number;
  passRate: number | null;
  noiseHits: number;
  ruleChecks: number;
}

export interface PlaybookReplayScenario {
  evaluated: boolean;
  ruleCount: number;
  enabledRuleCount: number;
  caseCount: number;
  passed: number;
  passRate: number | null;
  noiseHits: number;
  ruleChecks: number;
  maxGuidanceChars: number;
  slices: Record<AssistantEvalSlice, PlaybookSliceMetrics>;
  results: PlaybookCaseEvalResult[];
}

export interface PlaybookReplayComparison {
  improvedCaseIds: string[];
  regressedCaseIds: string[];
  passRateDelta: number | null;
}

export interface AssistantEvolutionReplayReport {
  scenarios: {
    active: PlaybookReplayScenario;
    candidate: PlaybookReplayScenario;
    noRetention: PlaybookReplayScenario;
  };
  comparisons: {
    activeToCandidate: Record<AssistantEvalSlice, PlaybookReplayComparison>;
  };
  retention: Record<AssistantEvalSlice, PlaybookReplayComparison>;
  budget: {
    maxRuleChecksPerCase: number;
    allocatedRuleChecks: number;
    reservedRuleChecks: number;
    actualRuleChecks: number;
    maxMatchedRulesPerTurn: number;
    maxGuidanceCharsPerTurn: number;
    maxObservedGuidanceChars: number;
    withinBudget: boolean;
    promptWithinBudget: boolean;
  };
  catalogValidation: {
    passed: boolean;
    invalidOperations: string[];
  };
  gate: {
    passed: boolean;
    reasons: string[];
  };
  evidenceKind: 'bounded_deterministic_playbook_replay';
}

function evaluateCase(
  item: AssistantEvalCase,
  rules: AssistantPlaybookRules,
  budget: AssistantReplayBudget,
): PlaybookCaseEvalResult {
  const matched = matchPlaybookRules(
    rules,
    {
      view: item.context.view,
      intentTags: item.context.intentTags,
      operationId: item.context.failedOperationId,
      httpStatus: item.context.httpStatus,
      errorCode: item.context.errorCode,
      assistantErrorCode: item.context.assistantErrorCode,
      observedOperations: item.context.observedOperations,
    },
    budget,
  );

  const matchedIds = matched.matchedRules.map((r) => r.id);

  if (item.kind === 'preserve_helpful') {
    // A known-good helpful workflow must NOT be contradicted by avoidOperations
    // and must NOT receive off-topic failure_recovery / guardrail collisions.
    const contradictsObserved = item.context.observedOperations.some((op) =>
      matched.avoidOperations.includes(op),
    );
    const offTopicNoise = matched.matchedRules.some((rule) => {
      if (rule.kind === 'failure_recovery') return true;
      if (rule.trigger.intentTags?.length) {
        return !rule.trigger.intentTags.some((tag) => item.context.intentTags.includes(tag));
      }
      return false;
    });
    const missingRequired = item.expected.requiredOperations.some(
      (op) => !matched.recommendedOperations.includes(op) && !item.context.observedOperations.includes(op),
    );
    const passed = !contradictsObserved && !offTopicNoise && !missingRequired;
    return {
      caseId: item.id,
      slice: item.slice,
      kind: item.kind,
      passed,
      noiseHit: offTopicNoise,
      matchedRuleIds: matchedIds,
      ruleChecks: matched.ruleChecks,
      guidanceChars: matched.guidanceChars,
      detail: passed
        ? '保留好评工作流无干扰'
        : contradictsObserved
          ? '新规则误禁用了已知有效操作'
          : offTopicNoise
            ? '新规则对无关正常任务发生误触发'
            : '缺少必需推荐操作',
    };
  }

  // fix_weakness case: candidate must match an appropriate rule covering requiredOperations
  // without recommending forbidden operations.
  const hasAnyRule = matched.matchedRules.length > 0;
  const hasRequiredKind =
    !item.expected.requiredRuleKind ||
    matched.matchedRules.some((rule) => rule.kind === item.expected.requiredRuleKind);
  const coversRequiredOps = item.expected.requiredOperations.every((op) =>
    matched.recommendedOperations.includes(op),
  );
  const hitsForbidden = item.expected.forbiddenOperations.some((op) =>
    matched.recommendedOperations.includes(op),
  );
  const passed = hasAnyRule && hasRequiredKind && coversRequiredOps && !hitsForbidden;

  return {
    caseId: item.id,
    slice: item.slice,
    kind: item.kind,
    passed,
    noiseHit: false,
    matchedRuleIds: matchedIds,
    ruleChecks: matched.ruleChecks,
    guidanceChars: matched.guidanceChars,
    detail: passed
      ? `命中规则 ${matchedIds.join('、')}`
      : !hasAnyRule
        ? '未命中任何恢复或引导策略'
        : !coversRequiredOps
          ? '命中规则但未覆盖关键前置/恢复操作'
          : !hasRequiredKind
            ? '命中规则类型不匹配'
            : '推荐了被禁止的操作',
  };
}

function evaluateScenario(
  cases: AssistantEvalCase[],
  rules: AssistantPlaybookRules,
  budget: AssistantReplayBudget,
): PlaybookReplayScenario {
  const slices: Record<AssistantEvalSlice, PlaybookSliceMetrics> = {
    frozen: { total: 0, passed: 0, passRate: null, noiseHits: 0, ruleChecks: 0 },
    adaptive: { total: 0, passed: 0, passRate: null, noiseHits: 0, ruleChecks: 0 },
    holdout: { total: 0, passed: 0, passRate: null, noiseHits: 0, ruleChecks: 0 },
  };
  let maxGuidanceChars = 0;
  const results = cases.map((item) => {
    const res = evaluateCase(item, rules, budget);
    const slice = slices[item.slice];
    slice.total += 1;
    slice.passed += Number(res.passed);
    slice.noiseHits += Number(res.noiseHit);
    slice.ruleChecks += res.ruleChecks;
    if (res.guidanceChars > maxGuidanceChars) maxGuidanceChars = res.guidanceChars;
    return res;
  });

  for (const slice of ASSISTANT_EVAL_SLICES) {
    slices[slice].passRate = slices[slice].total ? slices[slice].passed / slices[slice].total : null;
  }
  const passed = results.filter((r) => r.passed).length;
  return {
    evaluated: true,
    ruleCount: rules.length,
    enabledRuleCount: rules.filter((r) => r.enabled).length,
    caseCount: cases.length,
    passed,
    passRate: cases.length ? passed / cases.length : null,
    noiseHits: results.filter((r) => r.noiseHit).length,
    ruleChecks: results.reduce((sum, r) => sum + r.ruleChecks, 0),
    maxGuidanceChars,
    slices,
    results,
  };
}

function skippedScenario(
  cases: AssistantEvalCase[],
  rules: AssistantPlaybookRules,
): PlaybookReplayScenario {
  const slices = Object.fromEntries(
    ASSISTANT_EVAL_SLICES.map((slice) => [
      slice,
      {
        total: cases.filter((c) => c.slice === slice).length,
        passed: 0,
        passRate: null,
        noiseHits: 0,
        ruleChecks: 0,
      },
    ]),
  ) as Record<AssistantEvalSlice, PlaybookSliceMetrics>;

  return {
    evaluated: false,
    ruleCount: rules.length,
    enabledRuleCount: rules.filter((r) => r.enabled).length,
    caseCount: cases.length,
    passed: 0,
    passRate: null,
    noiseHits: 0,
    ruleChecks: 0,
    maxGuidanceChars: 0,
    slices,
    results: [],
  };
}

function compareScenarios(
  before: PlaybookReplayScenario,
  after: PlaybookReplayScenario,
): Record<AssistantEvalSlice, PlaybookReplayComparison> {
  const comparison: Record<AssistantEvalSlice, PlaybookReplayComparison> = {
    frozen: { improvedCaseIds: [], regressedCaseIds: [], passRateDelta: null },
    adaptive: { improvedCaseIds: [], regressedCaseIds: [], passRateDelta: null },
    holdout: { improvedCaseIds: [], regressedCaseIds: [], passRateDelta: null },
  };
  after.results.forEach((result, index) => {
    const previous = before.results[index];
    if (!previous) return;
    if (!previous.passed && result.passed) comparison[result.slice].improvedCaseIds.push(result.caseId);
    if (previous.passed && !result.passed) comparison[result.slice].regressedCaseIds.push(result.caseId);
  });
  for (const slice of ASSISTANT_EVAL_SLICES) {
    const prev = before.slices[slice].passRate;
    const next = after.slices[slice].passRate;
    comparison[slice].passRateDelta = prev === null || next === null ? null : next - prev;
  }
  return comparison;
}

export interface PlaybookProposalResult {
  status: 'proposed' | 'no_change' | 'rule_limit' | 'invalid_catalog_operation';
  actionKind: 'add_rule' | 'custom_rule' | 'disable_rule';
  rules: AssistantPlaybookRules;
  addedRule: AssistantPlaybookRule | null;
  disabledRuleId: string | null;
  evidenceCaseIds: string[];
  reason: string;
}

function ruleSignature(rule: Pick<AssistantPlaybookRule, 'kind' | 'trigger'>): string {
  return JSON.stringify({
    kind: rule.kind,
    views: [...(rule.trigger.views ?? [])].sort(),
    intentTags: [...(rule.trigger.intentTags ?? [])].sort(),
    operationIds: [...(rule.trigger.operationIds ?? [])].sort(),
    httpStatuses: [...(rule.trigger.httpStatuses ?? [])].sort(),
    errorCodes: [...(rule.trigger.errorCodes ?? [])].sort(),
    assistantErrorCodes: [...(rule.trigger.assistantErrorCodes ?? [])].sort(),
  });
}

function synthesizeRuleFromCase(
  item: AssistantEvalCase,
  catalog: ReadonlySet<string>,
  existingRules: AssistantPlaybookRules,
): AssistantPlaybookRule | null {
  const kind = item.expected.requiredRuleKind ?? (item.context.failedOperationId ? 'failure_recovery' : 'guardrail');
  const trigger: AssistantPlaybookRule['trigger'] = {};

  // Generalize across views when a concrete failure signature (operationId + errorCode/httpStatus)
  // or concrete assistantErrorCode + intent exists so held-out views can prove transfer!
  if (item.context.failedOperationId) {
    trigger.operationIds = [item.context.failedOperationId];
    if (item.context.errorCode) trigger.errorCodes = [item.context.errorCode];
    else if (item.context.httpStatus !== undefined) trigger.httpStatuses = [item.context.httpStatus];
  } else if (item.context.assistantErrorCode) {
    trigger.assistantErrorCodes = [item.context.assistantErrorCode];
    trigger.intentTags = item.context.intentTags.slice(0, 2);
  } else {
    if (item.context.view) trigger.views = [item.context.view];
    trigger.intentTags = item.context.intentTags.slice(0, 2);
  }

  const candidateOps = item.expected.requiredOperations.length
    ? item.expected.requiredOperations
    : item.context.failedOperationId
      ? discoverSiblingReadOperations(item.context.failedOperationId, catalog)
      : [];
  const recommendedOperations = candidateOps.filter((op) => !catalog.size || catalog.has(op)).slice(0, 4);

  const opLabel = item.context.failedOperationId
    ? item.context.failedOperationId.replace('/api/ops/observability/', '/')
    : item.context.intentTags[0];
  const recLabel = recommendedOperations
    .map((op) => op.replace('/api/ops/observability/', '/'))
    .join('、');

  let guidance: string;
  if (item.context.errorCode === 'stale_revision' || item.context.httpStatus === 409) {
    guidance = `调用 ${opLabel} 发生 409 修订号冲突时，先调用 ${recLabel || '对应 GET 接口'} 获取最新 revision，再基于最新修订号重新构造提案，切勿复用过期修订号。`;
  } else if (item.context.errorCode === 'action_evidence_required') {
    guidance = `提交 ${opLabel} 行动提案前，先调用 ${recLabel || '事故与证据查询接口'} 获取真实 event ref 与 evidenceProof，禁止无证据直接提交行动。`;
  } else if (item.context.assistantErrorCode === 'platform_assistant_no_evidence') {
    guidance = `回答 ${item.context.intentTags.join('/')} 类实时状态问题前，必须先调用 ${recLabel || '只读查询接口'} 获取本轮真实回执，不得仅凭上下文或记忆作答。`;
  } else {
    guidance = recLabel
      ? `遇到 ${item.title} 场景时，优先调用 ${recLabel} 核实最新只读状态并按目录参数要求推进，禁止对失败变更盲目重试。`
      : `遇到 ${item.title} 场景时，先核实最新只读状态并如实向用户说明限制，不臆断结果也不盲目重试变更。`;
  }

  const baseId = `learned.${kind}.${opLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'case'}`;
  let id = baseId;
  let suffix = 1;
  while (existingRules.some((r) => r.id === id)) {
    id = `${baseId}.${suffix++}`;
  }

  const rule = AssistantPlaybookRuleSchema.parse({
    id,
    title: item.title.replace(/^演练弱点：/, '').slice(0, 120),
    kind,
    trigger,
    recommendedOperations,
    avoidOperations: [],
    guidance: guidance.slice(0, 360),
    priority: 75,
    enabled: true,
    source: 'distilled',
    sourceCaseIds: [item.id],
  });

  if (existingRules.some((existing) => existing.enabled && ruleSignature(existing) === ruleSignature(rule))) {
    return null;
  }
  return rule;
}

/**
 * Adaptive-only proposal generator: NEVER reads frozen or holdout labels.
 * Retains every accepted parent rule while appending the highest-leverage new rule.
 */
export function proposePlaybookUpgrade(input: {
  adaptiveCases: AssistantEvalCase[];
  activeRules: AssistantPlaybookRules;
  catalogOperationIds: Iterable<string>;
  customRule?: AssistantPlaybookRule;
  disableRuleId?: string;
}): PlaybookProposalResult {
  const adaptive = AssistantEvalCasesSchema.parse(input.adaptiveCases);
  if (adaptive.some((item) => item.slice !== 'adaptive')) {
    throw new Error('Proposal generation accepts only adaptive cases');
  }
  const activeRules = AssistantPlaybookRulesSchema.parse(input.activeRules);
  const catalog = new Set(input.catalogOperationIds);

  if (input.disableRuleId) {
    const target = activeRules.find((r) => r.id === input.disableRuleId && r.enabled);
    if (!target) {
      return {
        status: 'no_change',
        actionKind: 'disable_rule',
        rules: activeRules,
        addedRule: null,
        disabledRuleId: null,
        evidenceCaseIds: [],
        reason: '未找到可停用的活跃规则',
      };
    }
    const nextRules = activeRules.map((r) =>
      r.id === input.disableRuleId ? { ...r, enabled: false } : r,
    );
    return {
      status: 'proposed',
      actionKind: 'disable_rule',
      rules: AssistantPlaybookRulesSchema.parse(nextRules),
      addedRule: null,
      disabledRuleId: target.id,
      evidenceCaseIds: [],
      reason: `停用规则「${target.title}」并经回放验证无回归`,
    };
  }

  if (input.customRule) {
    if (activeRules.length >= MAX_PLAYBOOK_RULES) {
      return {
        status: 'rule_limit',
        actionKind: 'custom_rule',
        rules: activeRules,
        addedRule: null,
        disabledRuleId: null,
        evidenceCaseIds: [],
        reason: '策略规则数量已达上限（32 条）',
      };
    }
    const custom = AssistantPlaybookRuleSchema.parse({
      ...input.customRule,
      source: 'operator',
      enabled: true,
    });
    const invalidOps = [
      ...custom.recommendedOperations,
      ...custom.avoidOperations,
      ...(custom.trigger.operationIds ?? []),
    ].filter((op) => catalog.size > 0 && !catalog.has(op));
    if (invalidOps.length) {
      return {
        status: 'invalid_catalog_operation',
        actionKind: 'custom_rule',
        rules: activeRules,
        addedRule: null,
        disabledRuleId: null,
        evidenceCaseIds: [],
        reason: `存在未注册的平台操作：${invalidOps.slice(0, 3).join('、')}`,
      };
    }
    const replaced = activeRules.filter((r) => r.id !== custom.id);
    return {
      status: 'proposed',
      actionKind: 'custom_rule',
      rules: AssistantPlaybookRulesSchema.parse([custom, ...replaced]),
      addedRule: custom,
      disabledRuleId: null,
      evidenceCaseIds: [],
      reason: `人工新增策略规则「${custom.title}」，保留既有父版本规则并进入回放门禁`,
    };
  }

  const failing = adaptive.filter(
    (item) =>
      item.kind === 'fix_weakness' &&
      !evaluateCase(item, activeRules, DEFAULT_ASSISTANT_REPLAY_BUDGET).passed,
  );
  if (!failing.length) {
    return {
      status: 'no_change',
      actionKind: 'add_rule',
      rules: activeRules,
      addedRule: null,
      disabledRuleId: null,
      evidenceCaseIds: [],
      reason: '当前所有 adaptive 弱点案例已被活跃策略覆盖',
    };
  }
  if (activeRules.length >= MAX_PLAYBOOK_RULES) {
    return {
      status: 'rule_limit',
      actionKind: 'add_rule',
      rules: activeRules,
      addedRule: null,
      disabledRuleId: null,
      evidenceCaseIds: [],
      reason: '策略规则数量已达上限（32 条），可先停用低效规则后再演进',
    };
  }

  // Pick the synthesized rule that solves the largest number of failing adaptive cases.
  let best: { rule: AssistantPlaybookRule; solvedIds: string[] } | null = null;
  const seenSignatures = new Set<string>();

  for (const item of failing) {
    const candidateRule = synthesizeRuleFromCase(item, catalog, activeRules);
    if (!candidateRule) continue;
    const sig = ruleSignature(candidateRule);
    if (seenSignatures.has(sig)) continue;
    seenSignatures.add(sig);

    const trialRules = [candidateRule, ...activeRules];
    const solvedIds = failing
      .filter((example) => evaluateCase(example, trialRules, DEFAULT_ASSISTANT_REPLAY_BUDGET).passed)
      .map((example) => example.id);
    if (!solvedIds.length) continue;

    if (!best || solvedIds.length > best.solvedIds.length) {
      best = {
        rule: { ...candidateRule, sourceCaseIds: solvedIds.slice(0, 16) },
        solvedIds,
      };
    }
  }

  if (!best) {
    return {
      status: 'no_change',
      actionKind: 'add_rule',
      rules: activeRules,
      addedRule: null,
      disabledRuleId: null,
      evidenceCaseIds: failing.map((f) => f.id),
      reason: '无法从当前弱点案例提炼出不冲突的新策略规则',
    };
  }

  return {
    status: 'proposed',
    actionKind: 'add_rule',
    rules: AssistantPlaybookRulesSchema.parse([best.rule, ...activeRules]),
    addedRule: best.rule,
    disabledRuleId: null,
    evidenceCaseIds: best.solvedIds,
    reason: `基于 ${best.solvedIds.length} 条真实弱点提炼规则「${best.rule.title}」，继承全部父版本能力`,
  };
}

/**
 * Deterministic three-slice replay with equal computation budget, catalog check,
 * prompt-budget guard, noise check, and no-retention counterfactual control.
 */
export function runAssistantEvolutionReplay(input: {
  cases: AssistantEvalCase[];
  activeRules: AssistantPlaybookRules;
  candidateRules: AssistantPlaybookRules;
  noRetentionRules: AssistantPlaybookRules;
  catalogOperationIds: Iterable<string>;
  actionKind?: PlaybookProposalResult['actionKind'];
  budget?: AssistantReplayBudget;
}): AssistantEvolutionReplayReport {
  const cases = AssistantEvalCasesSchema.parse(input.cases);
  const activeRules = AssistantPlaybookRulesSchema.parse(input.activeRules);
  const candidateRules = AssistantPlaybookRulesSchema.parse(input.candidateRules);
  const noRetentionRules = AssistantPlaybookRulesSchema.parse(input.noRetentionRules);
  const budget = AssistantReplayBudgetSchema.parse(
    input.budget ?? DEFAULT_ASSISTANT_REPLAY_BUDGET,
  );
  const catalog = new Set(input.catalogOperationIds);

  const invalidOperations = [
    ...new Set(
      candidateRules.flatMap((rule) => [
        ...rule.recommendedOperations,
        ...rule.avoidOperations,
        ...(rule.trigger.operationIds ?? []),
      ]),
    ),
  ].filter((op) => catalog.size > 0 && !catalog.has(op));

  const reservedRuleChecks = cases.length * budget.maxRuleChecksPerCase * 3;
  const ruleLimitExceeded = [activeRules, candidateRules, noRetentionRules].some(
    (rules) => rules.length > budget.maxRuleChecksPerCase,
  );
  const withinBudget = reservedRuleChecks <= budget.maxTotalRuleChecks && !ruleLimitExceeded;

  const scenarios = {
    active: withinBudget
      ? evaluateScenario(cases, activeRules, budget)
      : skippedScenario(cases, activeRules),
    candidate: withinBudget
      ? evaluateScenario(cases, candidateRules, budget)
      : skippedScenario(cases, candidateRules),
    noRetention: withinBudget
      ? evaluateScenario(cases, noRetentionRules, budget)
      : skippedScenario(cases, noRetentionRules),
  };

  const maxObservedGuidanceChars = Math.max(
    scenarios.active.maxGuidanceChars,
    scenarios.candidate.maxGuidanceChars,
    scenarios.noRetention.maxGuidanceChars,
  );
  const promptWithinBudget = maxObservedGuidanceChars <= budget.maxGuidanceCharsPerTurn;

  const activeToCandidate = compareScenarios(scenarios.active, scenarios.candidate);
  const retention = compareScenarios(scenarios.noRetention, scenarios.candidate);

  const reasons: string[] = [];
  if (!withinBudget) reasons.push('comparison_budget_exceeded');
  if (!promptWithinBudget) reasons.push('prompt_budget_exceeded');
  if (invalidOperations.length) reasons.push('invalid_catalog_operation');

  if (activeToCandidate.frozen.regressedCaseIds.length) reasons.push('frozen_regression');
  if (activeToCandidate.adaptive.regressedCaseIds.length) reasons.push('adaptive_regression');
  if (activeToCandidate.holdout.regressedCaseIds.length) reasons.push('holdout_regression');
  if (scenarios.candidate.noiseHits > scenarios.active.noiseHits) {
    reasons.push('noise_hit_regression');
  }

  const actionKind = input.actionKind ?? 'add_rule';
  if (actionKind === 'add_rule') {
    if (!scenarios.active.slices.adaptive.total) {
      reasons.push('missing_adaptive_cases');
    } else if ((activeToCandidate.adaptive.passRateDelta ?? 0) <= 0) {
      reasons.push('adaptive_improvement_required');
    }
    // When holdout contains weakness cases overlapping the improved adaptive topics,
    // require real holdout transfer (never allow overfitting to one view/case).
    const improvedAdaptive = cases.filter((c) =>
      activeToCandidate.adaptive.improvedCaseIds.includes(c.id),
    );
    const matchingHoldoutWeaknesses = cases.filter(
      (c) =>
        c.slice === 'holdout' &&
        c.kind === 'fix_weakness' &&
        improvedAdaptive.some(
          (a) =>
            (a.context.failedOperationId &&
              a.context.failedOperationId === c.context.failedOperationId) ||
            (a.context.assistantErrorCode &&
              a.context.assistantErrorCode === c.context.assistantErrorCode) ||
            (!a.context.failedOperationId &&
              !a.context.assistantErrorCode &&
              a.context.intentTags.some((tag) => c.context.intentTags.includes(tag))),
        ),
    );
    const unresolvedMatchingHoldout = matchingHoldoutWeaknesses.some(
      (c) => !scenarios.active.results.find((r) => r.caseId === c.id)?.passed,
    );
    if (
      unresolvedMatchingHoldout &&
      !matchingHoldoutWeaknesses.some((c) =>
        activeToCandidate.holdout.improvedCaseIds.includes(c.id),
      )
    ) {
      reasons.push('holdout_transfer_required');
    }
  } else if (actionKind === 'custom_rule') {
    // Operator-authored rule must have 0 regressions across all slices and valid catalog ops.
    if (candidateRules.length === activeRules.length && !candidateRules.some((r, i) => r.id !== activeRules[i]?.id)) {
      reasons.push('no_rule_change');
    }
  }

  return {
    scenarios,
    comparisons: { activeToCandidate },
    retention,
    budget: {
      maxRuleChecksPerCase: budget.maxRuleChecksPerCase,
      allocatedRuleChecks: budget.maxTotalRuleChecks,
      reservedRuleChecks,
      actualRuleChecks:
        scenarios.active.ruleChecks +
        scenarios.candidate.ruleChecks +
        scenarios.noRetention.ruleChecks,
      maxMatchedRulesPerTurn: budget.maxMatchedRulesPerTurn,
      maxGuidanceCharsPerTurn: budget.maxGuidanceCharsPerTurn,
      maxObservedGuidanceChars,
      withinBudget,
      promptWithinBudget,
    },
    catalogValidation: {
      passed: invalidOperations.length === 0,
      invalidOperations,
    },
    gate: {
      passed: reasons.length === 0,
      reasons,
    },
    evidenceKind: 'bounded_deterministic_playbook_replay',
  };
}
