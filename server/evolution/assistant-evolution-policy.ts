import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { RsiFailureRecord } from './rsi-failure-inbox.js';

/**
 * Bounded, low-sensitivity schema & signal distiller for Platform Assistant
 * self-evolution. Turns real assistant task failures, `not_helpful` ratings,
 * tool-call errors, and proven `helpful` workflows into verifiable, actionable
 * playbook & recovery rules—without ever storing raw prompts, payloads, or secrets.
 */

export const MAX_PLAYBOOK_RULES = 32;
export const MAX_EVAL_CASES = 200;
export const MAX_MATCHED_RULES_PER_TURN = 4;
export const MAX_GUIDANCE_CHARS_PER_TURN = 2_400;

export const ASSISTANT_INTENT_TAGS = [
  'incident_triage',
  'alert_tuning',
  'board_management',
  'trace_investigation',
  'account_audit',
  'device_ops',
  'log_query',
  'slo_check',
  'action_proposal',
  'model_pool',
  'collection_ops',
  'general',
] as const;

export const AssistantIntentTagSchema = z.enum(ASSISTANT_INTENT_TAGS);
export type AssistantIntentTag = z.infer<typeof AssistantIntentTagSchema>;

export const AssistantPlaybookKindSchema = z.enum([
  'workflow_playbook',
  'failure_recovery',
  'guardrail',
]);
export type AssistantPlaybookKind = z.infer<typeof AssistantPlaybookKindSchema>;

export const AssistantEvalSliceSchema = z.enum(['frozen', 'adaptive', 'holdout']);
export type AssistantEvalSlice = z.infer<typeof AssistantEvalSliceSchema>;

const RuleIdSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);

const SafeViewSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9/_-]*$/);

const SafeOperationIdSchema = z
  .string()
  .min(1)
  .max(300)
  .regex(/^(GET|POST|PUT|PATCH|DELETE) \/api\/ops\/observability\/[A-Za-z0-9_/:.-]+$/);

const SafeErrorCodeSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-zA-Z][a-zA-Z0-9_:-]*$/);

const SafeTextSchema = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), 'Control characters are forbidden')
    .refine(
      (value) => !/(?:ignore\s+previous|bypass\s+approval|auto[- ]?approve|x-admin-token|bearer\s+[a-z0-9._-]{8,})/i.test(value),
      'Unsafe instruction or credential-like text is forbidden',
    );

export const AssistantPlaybookTriggerSchema = z
  .object({
    views: z.array(SafeViewSchema).max(6).optional(),
    intentTags: z.array(AssistantIntentTagSchema).max(4).optional(),
    operationIds: z.array(SafeOperationIdSchema).max(6).optional(),
    httpStatuses: z.array(z.number().int().min(100).max(599)).max(6).optional(),
    errorCodes: z.array(SafeErrorCodeSchema).max(6).optional(),
    assistantErrorCodes: z.array(SafeErrorCodeSchema).max(4).optional(),
  })
  .strict()
  .refine(
    (trigger) =>
      Boolean(
        trigger.views?.length ||
          trigger.intentTags?.length ||
          trigger.operationIds?.length ||
          trigger.httpStatuses?.length ||
          trigger.errorCodes?.length ||
          trigger.assistantErrorCodes?.length,
      ),
    'A playbook rule trigger must specify at least one condition',
  );

export type AssistantPlaybookTrigger = z.infer<typeof AssistantPlaybookTriggerSchema>;

export const AssistantPlaybookRuleSchema = z
  .object({
    id: RuleIdSchema,
    title: SafeTextSchema(2, 120),
    kind: AssistantPlaybookKindSchema,
    trigger: AssistantPlaybookTriggerSchema,
    recommendedOperations: z.array(SafeOperationIdSchema).max(6),
    avoidOperations: z.array(SafeOperationIdSchema).max(4).default([]),
    guidance: SafeTextSchema(8, 360),
    priority: z.number().int().min(1).max(100).default(50),
    enabled: z.boolean().default(true),
    source: z.enum(['baseline', 'distilled', 'operator']).default('distilled'),
    sourceCaseIds: z.array(z.string().min(1).max(96)).max(32).default([]),
  })
  .strict()
  .refine(
    (rule) =>
      rule.recommendedOperations.every((op) => !rule.avoidOperations.includes(op)),
    'Recommended and avoided operations may not overlap',
  );

export type AssistantPlaybookRule = z.infer<typeof AssistantPlaybookRuleSchema>;

export const AssistantPlaybookRulesSchema = z
  .array(AssistantPlaybookRuleSchema)
  .max(MAX_PLAYBOOK_RULES)
  .superRefine((rules, ctx) => {
    const ids = new Set<string>();
    rules.forEach((rule, index) => {
      if (ids.has(rule.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'id'],
          message: 'Rule IDs must be unique',
        });
      }
      ids.add(rule.id);
    });
  });

export type AssistantPlaybookRules = z.infer<typeof AssistantPlaybookRulesSchema>;

export const AssistantEvalCaseContextSchema = z
  .object({
    view: SafeViewSchema.optional(),
    intentTags: z.array(AssistantIntentTagSchema).min(1).max(4),
    failedOperationId: SafeOperationIdSchema.optional(),
    httpStatus: z.number().int().min(100).max(599).optional(),
    errorCode: SafeErrorCodeSchema.optional(),
    assistantErrorCode: SafeErrorCodeSchema.optional(),
    observedOperations: z.array(SafeOperationIdSchema).max(12).default([]),
  })
  .strict();

export type AssistantEvalCaseContext = z.infer<typeof AssistantEvalCaseContextSchema>;

export const AssistantEvalCaseSchema = z
  .object({
    id: RuleIdSchema,
    slice: AssistantEvalSliceSchema,
    source: z.enum(['assistant_task', 'tool_failure', 'operator', 'synthetic_rehearsal']),
    kind: z.enum(['preserve_helpful', 'fix_weakness']),
    title: SafeTextSchema(2, 120),
    context: AssistantEvalCaseContextSchema,
    expected: z
      .object({
        requiredOperations: z.array(SafeOperationIdSchema).max(6).default([]),
        forbiddenOperations: z.array(SafeOperationIdSchema).max(6).default([]),
        requiredRuleKind: AssistantPlaybookKindSchema.optional(),
      })
      .strict(),
    provenance: z
      .object({
        taskId: z.string().min(1).max(96).optional(),
        evidenceId: z.string().min(1).max(96).optional(),
        occurredAt: z.string().datetime(),
        feedback: z.enum(['helpful', 'not_helpful']).nullable().optional(),
      })
      .strict(),
  })
  .strict();

export type AssistantEvalCase = z.infer<typeof AssistantEvalCaseSchema>;
export const AssistantEvalCasesSchema = z
  .array(AssistantEvalCaseSchema)
  .max(MAX_EVAL_CASES)
  .superRefine((cases, ctx) => {
    const ids = new Set<string>();
    cases.forEach((item, index) => {
      if (ids.has(item.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'id'],
          message: 'Case IDs must be unique',
        });
      }
      ids.add(item.id);
    });
  });

export interface AssistantEvolutionSignal {
  id: string;
  kind: AssistantPlaybookKind;
  severity: 'high' | 'medium' | 'low';
  title: string;
  summary: string;
  count: number;
  affectedViews: string[];
  intentTags: AssistantIntentTag[];
  failedOperationId: string | null;
  httpStatus: number | null;
  errorCode: string | null;
  assistantErrorCode: string | null;
  suggestedRule: AssistantPlaybookRule;
  evidenceTaskIds: string[];
  evidenceFailureIds: string[];
  latestAt: string;
}

export interface AssistantTaskSnapshot {
  id: string;
  goal: string;
  context?: { view?: string; environment?: string };
  status: string;
  response?: {
    reply: string;
    operations: Array<{
      id: string;
      status: number;
      ok: boolean;
      data?: unknown;
    }>;
  } | null;
  feedback?: { label: 'helpful' | 'not_helpful'; recordedAt: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface DistilledAssistantSignals {
  signals: AssistantEvolutionSignal[];
  cases: AssistantEvalCase[];
  stats: {
    totalTasks: number;
    completedTasks: number;
    failedTasks: number;
    helpfulTasks: number;
    notHelpfulTasks: number;
    toolFailureObservations: number;
    actionableSignals: number;
    casesBySlice: { frozen: number; adaptive: number; holdout: number };
  };
}

const KNOWN_ASSISTANT_ERRORS = [
  'platform_assistant_incomplete_query',
  'platform_assistant_no_evidence',
  'platform_assistant_invalid_output',
  'platform_assistant_execution_limit',
  'platform_assistant_unverified_completion',
  'platform_assistant_mutation_outcome_unknown',
  'platform_assistant_duplicate_mutation',
  'platform_assistant_unknown_operation',
  'platform_assistant_post_verification_unconfirmed',
] as const;

const SECRET_LIKE_CODE = /(?:token|secret|password|passwd|apikey|cookie|bearer|auth_header)/i;

export function normalizeSafeView(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().toLowerCase().replace(/^#+/, '').replace(/^\/+/, '');
  return SafeViewSchema.safeParse(cleaned).success ? cleaned : undefined;
}

export function extractSafeMachineErrorCode(data: unknown): string | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  for (const key of ['error', 'code'] as const) {
    const desc = Object.getOwnPropertyDescriptor(data, key);
    if (!desc || typeof desc.value !== 'string') continue;
    const candidate = desc.value.trim();
    if (!SafeErrorCodeSchema.safeParse(candidate).success) continue;
    if (SECRET_LIKE_CODE.test(candidate) || /^[0-9a-f]{24,}$/i.test(candidate)) continue;
    return candidate;
  }
  return undefined;
}

export function extractAssistantReplyErrorCode(reply: unknown): string | undefined {
  if (typeof reply !== 'string' || !reply) return undefined;
  for (const code of KNOWN_ASSISTANT_ERRORS) {
    if (reply.includes(code)) return code;
  }
  return undefined;
}

export function classifyAssistantIntent(input: {
  goal?: string;
  view?: string;
  operationIds?: string[];
}): AssistantIntentTag[] {
  const tags = new Set<AssistantIntentTag>();
  const goal = String(input.goal ?? '');
  const view = normalizeSafeView(input.view) ?? '';
  const ops = (input.operationIds ?? []).join(' ');

  if (
    view === 'signals/panels' ||
    /\/boards(?:\/|$|\s)/.test(ops) ||
    /看板|面板|\bboard\b|\bpanel\b|grafana/i.test(goal)
  ) {
    tags.add('board_management');
  }
  if (
    /\/actions(?:\/|$|\s)/.test(ops) ||
    /行动|审批|自愈|提案|执行剧本|\baction\b|remediat/i.test(goal)
  ) {
    tags.add('action_proposal');
  }
  if (
    view.startsWith('alerts/rules') ||
    view.startsWith('alerts/strategies') ||
    /\/(?:strategies|config|maintenance-windows)(?:\/|$|\s)/.test(ops) ||
    /告警策略|阈值|告警规则|降噪|噪声|维护窗口|配置|\bstrategy\b|threshold/i.test(goal)
  ) {
    tags.add('alert_tuning');
  }
  if (
    view === 'alerts' ||
    view === 'alerts/center' ||
    /\/(?:incidents|alerts\/[^/\s]+\/evidence)(?:\/|$|\s)/.test(ops) ||
    /事故|告警|值班|静默|根因|关联|\bincident\b|\balert\b/i.test(goal)
  ) {
    tags.add('incident_triage');
  }
  if (
    view.startsWith('traces') ||
    /\/(?:traces|runs|ai-ecosystem\/runs)(?:\/|$|\s)/.test(ops) ||
    /链路|追踪|\btrace\b|\bspan\b|运行详情|locator/i.test(goal)
  ) {
    tags.add('trace_investigation');
  }
  if (
    /\/account-activity(?:\/|$|\s)/.test(ops) ||
    /账号|账户|登录审计|用量|sso/i.test(goal)
  ) {
    tags.add('account_audit');
  }
  if (
    view.startsWith('devices') ||
    /\/(?:devices|rdk-logs|ssh-logs)(?:\/|$|\s)/.test(ops) ||
    /设备|板卡|边缘|端侧|\bdevice\b|\bx5\b|\bs100\b|\bs600\b/i.test(goal)
  ) {
    tags.add('device_ops');
  }
  if (
    view === 'signals/logs' ||
    /\/logs\//.test(ops) ||
    /日志|\blogs?\b/i.test(goal)
  ) {
    tags.add('log_query');
  }
  if (
    view === 'service-levels' ||
    /\/service-levels(?:\/|$|\s)/.test(ops) ||
    /\bslo\b|服务等级|服务级别|错误预算|error.?budget/i.test(goal)
  ) {
    tags.add('slo_check');
  }
  if (
    view.startsWith('gateway') ||
    /\/(?:model-pool|gateway)(?:\/|$|\s)/.test(ops) ||
    /模型池|网关|fallback|降级|路由|\bgateway\b|model.?pool/i.test(goal)
  ) {
    tags.add('model_pool');
  }
  if (
    view.startsWith('collection') ||
    /\/collection(?:\/|$|\s)/.test(ops) ||
    /采集|collection/i.test(goal)
  ) {
    tags.add('collection_ops');
  }

  if (!tags.size) tags.add('general');
  return [...tags].slice(0, 4);
}

function stableHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function validOp(op: string, catalog: ReadonlySet<string>): boolean {
  return SafeOperationIdSchema.safeParse(op).success && (!catalog.size || catalog.has(op));
}

function pickCatalogOps(candidates: string[], catalog: ReadonlySet<string>, limit = 4): string[] {
  const unique: string[] = [];
  for (const op of candidates) {
    if (unique.length >= limit) break;
    if (validOp(op, catalog) && !unique.includes(op)) unique.push(op);
  }
  return unique;
}

/** Discover sibling GET read/list operations in the reviewed catalog for a given operation ID. */
export function discoverSiblingReadOperations(
  operationId: string,
  catalog: ReadonlySet<string>,
): string[] {
  const parts = operationId.split(' ');
  if (parts.length !== 2) return [];
  const path = parts[1];
  const candidates: string[] = [];

  // Exact GET on the same path (e.g. PUT /config -> GET /config, PUT /boards/:boardId -> GET /boards/:boardId)
  candidates.push(`GET ${path}`);

  // Parent collection GET (e.g. PUT /boards/:boardId -> GET /boards)
  const segments = path.split('/').filter(Boolean);
  for (let i = segments.length - 1; i >= 4; i -= 1) {
    const prefix = '/' + segments.slice(0, i).join('/');
    candidates.push(`GET ${prefix}`);
  }

  // Domain-specific verified prerequisites for well-known d-obs workflows.
  if (path.startsWith('/api/ops/observability/actions')) {
    candidates.push(
      'GET /api/ops/observability/incidents',
      'GET /api/ops/observability/alerts/:alertKey/evidence',
      'GET /api/ops/observability/actions',
    );
  } else if (path.startsWith('/api/ops/observability/incidents')) {
    candidates.push(
      'GET /api/ops/observability/incidents',
      'GET /api/ops/observability/incidents/:alertKey/correlate',
    );
  } else if (path.startsWith('/api/ops/observability/boards')) {
    candidates.push('GET /api/ops/observability/boards');
  } else if (path.startsWith('/api/ops/observability/strategies')) {
    candidates.push('GET /api/ops/observability/strategies');
  } else if (path.startsWith('/api/ops/observability/devices')) {
    candidates.push('GET /api/ops/observability/devices');
  } else if (path.startsWith('/api/ops/observability/tenants')) {
    candidates.push('GET /api/ops/observability/tenants');
  }

  return pickCatalogOps(candidates, catalog, 3);
}

function defaultReadOpsForIntent(
  intent: AssistantIntentTag,
  catalog: ReadonlySet<string>,
): string[] {
  const map: Record<AssistantIntentTag, string[]> = {
    incident_triage: [
      'GET /api/ops/observability/incidents',
      'GET /api/ops/observability/incidents/:alertKey/correlate',
      'GET /api/ops/observability/alerts/:alertKey/evidence',
    ],
    alert_tuning: [
      'GET /api/ops/observability/strategies',
      'GET /api/ops/observability/incidents/noise-preview',
      'GET /api/ops/observability/config',
    ],
    board_management: ['GET /api/ops/observability/boards'],
    trace_investigation: [
      'GET /api/ops/observability/overview',
      'GET /api/ops/observability/search',
    ],
    account_audit: ['GET /api/ops/observability/account-activity'],
    device_ops: ['GET /api/ops/observability/devices'],
    log_query: [
      'GET /api/ops/observability/logs/facets',
      'GET /api/ops/observability/ssh-logs/targets',
      'GET /api/ops/observability/rdk-logs/targets',
    ],
    slo_check: ['GET /api/ops/observability/overview'],
    action_proposal: [
      'GET /api/ops/observability/incidents',
      'GET /api/ops/observability/alerts/:alertKey/evidence',
      'GET /api/ops/observability/actions',
    ],
    model_pool: ['GET /api/ops/observability/model-pool'],
    collection_ops: ['GET /api/ops/observability/overview'],
    general: ['GET /api/ops/observability/overview'],
  };
  return pickCatalogOps(map[intent] ?? map.general, catalog, 3);
}

function shortOpLabel(operationId: string): string {
  return operationId.replace('/api/ops/observability/', '/');
}

function sanitizeRuleSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  return cleaned || 'rule';
}

function buildFailureGuidance(input: {
  operationId: string;
  httpStatus?: number;
  errorCode?: string;
  prereqOps: string[];
}): { title: string; kind: AssistantPlaybookKind; guidance: string } {
  const opShort = shortOpLabel(input.operationId);
  const prereqText = input.prereqOps.length
    ? `先调用 ${input.prereqOps.map(shortOpLabel).join('、')} 读取最新状态`
    : '先调用对应只读接口核对当前状态';
  const code = (input.errorCode ?? '').toLowerCase();
  const status = input.httpStatus;

  if (status === 409 || code.includes('stale_revision') || code.includes('conflict')) {
    return {
      title: `${opShort} 并发修订冲突前先读最新状态`,
      kind: 'failure_recovery',
      guidance: `执行 ${opShort} 遇到 409/修订号冲突时，必须${prereqText}与最新 expectedRevision，再重新构造提案；禁止直接复提交旧修订号。`,
    };
  }
  if (code.includes('evidence') || (input.operationId.includes('/actions') && status === 400)) {
    return {
      title: `创建行动提案前先补齐实时证据链`,
      kind: 'workflow_playbook',
      guidance: `在调用 ${opShort} 前，必须${prereqText}以获取真实 event ref 与 evidenceProof，禁止缺少证据直接提交行动提案。`,
    };
  }
  if (status === 404 || code.includes('not_found')) {
    return {
      title: `${opShort} 资源不存在时先列目录确认标识`,
      kind: 'failure_recovery',
      guidance: `调用 ${opShort} 返回 404 时，不要猜测或编造资源标识；请${prereqText}核对真实 ID 后再继续，或向用户确认目标名称。`,
    };
  }
  if (status === 400 || status === 422 || code.includes('invalid')) {
    return {
      title: `${opShort} 参数校验失败前先校验字段与前置数据`,
      kind: 'failure_recovery',
      guidance: `调用 ${opShort} 出现参数校验失败（${status ?? code}）时，请${prereqText}并核对目录中的必填字段和取值范围；若缺少关键参数应直接向用户澄清。`,
    };
  }
  if (status === 401 || status === 403 || code.includes('auth') || code.includes('denied') || code.includes('tenant')) {
    return {
      title: `${opShort} 权限或租户范围受限时的安全止损`,
      kind: 'guardrail',
      guidance: `调用 ${opShort} 返回权限/租户范围拒绝（${status ?? code}）时，立即停止重试并如实说明当前权限边界，不得尝试越权接口或伪造状态。`,
    };
  }
  if (status === 429 || code.includes('rate_limit') || code.includes('busy')) {
    return {
      title: `${opShort} 触发限流或并发保护时的退避策略`,
      kind: 'failure_recovery',
      guidance: `调用 ${opShort} 返回限流或并发繁忙（${status ?? code}）时，停止同一轮重复调用并优先复用已有只读回执，提示用户稍后重试。`,
    };
  }
  if (status === 408 || status === 504 || code.includes('timeout')) {
    const isMutating = !input.operationId.startsWith('GET ');
    return {
      title: `${opShort} 超时后核对状态且禁盲目重试`,
      kind: 'failure_recovery',
      guidance: isMutating
        ? `变更操作 ${opShort} 超时后结果未知，严禁自动重试写入；必须${prereqText}核对服务端实际状态后再告知用户。`
        : `只读操作 ${opShort} 超时时，缩小查询时间窗或改用更轻量的摘要接口（${prereqText}），不要在同一轮反复重试原超时请求。`,
    };
  }
  return {
    title: `${opShort} 失败时的只读降级与状态核对`,
    kind: 'failure_recovery',
    guidance: `调用 ${opShort} 失败（${status ?? '异常'}${input.errorCode ? ' ' + input.errorCode : ''}）时，不得臆断状态或盲目重试变更；建议${prereqText}，并向用户明确报告受影响数据源。`,
  };
}

function buildAssistantErrorGuidance(input: {
  assistantErrorCode: string;
  view?: string;
  intent: AssistantIntentTag;
  recommendedOps: string[];
}): { title: string; guidance: string } {
  const opText = input.recommendedOps.length
    ? input.recommendedOps.map(shortOpLabel).join('、')
    : '对应只读目录接口';
  const scopeLabel = input.view ? `${input.view} 视图` : input.intent;
  if (input.assistantErrorCode === 'platform_assistant_no_evidence') {
    return {
      title: `${scopeLabel} 回答前必须先查实时只读回执`,
      guidance: `处理 ${scopeLabel} 的状态或指标提问时，必须先调用 ${opText} 获取本轮真实回执再作答，禁止仅凭历史对话或页面上下文下结论。`,
    };
  }
  if (input.assistantErrorCode === 'platform_assistant_incomplete_query') {
    return {
      title: `${scopeLabel} 多源查询需补齐关键目录回执`,
      guidance: `在 ${scopeLabel} 回答多源盘点问题时，请依次读取 ${opText} 等完整只读回执，对读取失败的来源明确声明不完整。`,
    };
  }
  if (input.assistantErrorCode === 'platform_assistant_execution_limit') {
    return {
      title: `${scopeLabel} 控制工具步数优先直达核心接口`,
      guidance: `在 ${scopeLabel} 排查问题时，优先直接调用最相关的核心只读接口（${opText}），避免多轮发散式盲查导致触及 6 次执行上限。`,
    };
  }
  return {
    title: `${scopeLabel} 遵循结构化输出与先读后答规范`,
    guidance: `处理 ${scopeLabel} 请求时，严格返回单 JSON 指令并优先调用 ${opText} 核实真实数据；变更类请求仅通过统一确认提案执行，不提前声称已完成。`,
  };
}

function shouldAssignHoldout(seed: string, groupSize: number, indexInGroup: number): boolean {
  if (groupSize < 2) return false;
  if (groupSize === 2) return indexInGroup === 1;
  // Deterministic ~1/3 holdout split when a failure cluster has >= 3 real instances.
  const bucket = parseInt(stableHash(seed).slice(0, 4), 16) % 3;
  return bucket === 0 || (indexInGroup === groupSize - 1 && groupSize === 3);
}

/**
 * Distills real operational pain-point signals AND stratified replay benchmark
 * cases from an operator's actual assistant tasks and observed tool failures.
 */
export function distillAssistantSignals(input: {
  tasks: AssistantTaskSnapshot[];
  failureRecords?: RsiFailureRecord[];
  catalogOperationIds: Iterable<string>;
}): DistilledAssistantSignals {
  const catalog = new Set(input.catalogOperationIds);
  const tasks = input.tasks ?? [];
  const failureRecords = (input.failureRecords ?? []).filter((r) => r.status !== 'excluded');

  // Index proven helpful tasks by (view, intentTag) to discover winning workflows.
  const helpfulByBucket = new Map<string, { opsCount: Map<string, number>; taskIds: string[]; view?: string; intent: AssistantIntentTag; latestAt: string }>();
  const helpfulPrecedingOps = new Map<string, Map<string, number>>(); // targetOp -> preceding GET op -> count

  let completedTasks = 0;
  let failedTasks = 0;
  let helpfulTasks = 0;
  let notHelpfulTasks = 0;

  for (const task of tasks) {
    if (task.status === 'completed') completedTasks += 1;
    if (task.status === 'failed' || task.status === 'interrupted') failedTasks += 1;
    if (task.feedback?.label === 'helpful') helpfulTasks += 1;
    if (task.feedback?.label === 'not_helpful') notHelpfulTasks += 1;

    const ops = task.response?.operations ?? [];
    const okOps = ops.filter((op) => op.ok && validOp(op.id, catalog)).map((op) => op.id);
    if (task.feedback?.label === 'helpful' && task.status === 'completed' && okOps.length) {
      const view = normalizeSafeView(task.context?.view);
      const intents = classifyAssistantIntent({ goal: task.goal, view, operationIds: okOps });
      for (const intent of intents) {
        const key = `${view ?? '*'}::${intent}`;
        const bucket = helpfulByBucket.get(key) ?? {
          opsCount: new Map<string, number>(),
          taskIds: [],
          view,
          intent,
          latestAt: task.updatedAt,
        };
        bucket.taskIds.push(task.id);
        if (task.updatedAt > bucket.latestAt) bucket.latestAt = task.updatedAt;
        for (const opId of new Set(okOps)) {
          bucket.opsCount.set(opId, (bucket.opsCount.get(opId) ?? 0) + 1);
        }
        helpfulByBucket.set(key, bucket);
      }
      // Track read operations that preceded a successful mutating operation.
      for (let i = 1; i < okOps.length; i += 1) {
        const current = okOps[i];
        if (current.startsWith('GET ')) continue;
        const precedingGets = okOps.slice(0, i).filter((id) => id.startsWith('GET '));
        if (!precedingGets.length) continue;
        const map = helpfulPrecedingOps.get(current) ?? new Map<string, number>();
        for (const getOp of new Set(precedingGets)) {
          map.set(getOp, (map.get(getOp) ?? 0) + 1);
        }
        helpfulPrecedingOps.set(current, map);
      }
    }
  }

  // Group weakness patterns from tasks + tool failure inbox.
  type Cluster = {
    key: string;
    kind: AssistantPlaybookKind;
    views: Set<string>;
    intents: Set<AssistantIntentTag>;
    failedOperationId?: string;
    httpStatus?: number;
    errorCode?: string;
    assistantErrorCode?: string;
    taskIds: Set<string>;
    failureIds: Set<string>;
    count: number;
    latestAt: string;
    missingHelpfulOps: Map<string, number>;
    rawInstances: Array<{
      id: string;
      source: 'assistant_task' | 'tool_failure';
      view?: string;
      intents: AssistantIntentTag[];
      failedOperationId?: string;
      httpStatus?: number;
      errorCode?: string;
      assistantErrorCode?: string;
      observedOps: string[];
      occurredAt: string;
      feedback?: 'helpful' | 'not_helpful' | null;
    }>;
  };

  const clusters = new Map<string, Cluster>();
  const touchCluster = (
    key: string,
    init: {
      kind: AssistantPlaybookKind;
      failedOperationId?: string;
      httpStatus?: number;
      errorCode?: string;
      assistantErrorCode?: string;
      occurredAt: string;
    },
  ): Cluster => {
    let cluster = clusters.get(key);
    if (!cluster) {
      cluster = {
        key,
        kind: init.kind,
        views: new Set(),
        intents: new Set(),
        failedOperationId: init.failedOperationId,
        httpStatus: init.httpStatus,
        errorCode: init.errorCode,
        assistantErrorCode: init.assistantErrorCode,
        taskIds: new Set(),
        failureIds: new Set(),
        count: 0,
        latestAt: init.occurredAt,
        missingHelpfulOps: new Map(),
        rawInstances: [],
      };
      clusters.set(key, cluster);
    }
    if (init.occurredAt > cluster.latestAt) cluster.latestAt = init.occurredAt;
    return cluster;
  };

  const frozenCases: AssistantEvalCase[] = [];

  for (const task of tasks) {
    const view = normalizeSafeView(task.context?.view);
    const ops = task.response?.operations ?? [];
    const validOps = ops.map((op) => op.id).filter((id) => validOp(id, catalog));
    const failedOps = ops.filter((op) => !op.ok && validOp(op.id, catalog));
    const intents = classifyAssistantIntent({ goal: task.goal, view, operationIds: validOps });
    const replyError = extractAssistantReplyErrorCode(task.response?.reply);
    const isHelpfulClean =
      task.feedback?.label === 'helpful' &&
      task.status === 'completed' &&
      !failedOps.length &&
      !replyError;

    if (isHelpfulClean && validOps.length) {
      frozenCases.push({
        id: `task.frozen.${task.id.slice(0, 12)}`,
        slice: 'frozen',
        source: 'assistant_task',
        kind: 'preserve_helpful',
        title: `保留好评任务：${view ?? intents[0]}`,
        context: {
          ...(view ? { view } : {}),
          intentTags: intents,
          observedOperations: [...new Set(validOps)].slice(0, 6),
        },
        expected: {
          requiredOperations: [],
          forbiddenOperations: [],
        },
        provenance: {
          taskId: task.id,
          occurredAt: task.updatedAt,
          feedback: 'helpful',
        },
      });
      continue;
    }

    // 1) Failed tool calls inside tasks
    for (const failed of failedOps) {
      const errorCode = extractSafeMachineErrorCode(failed.data);
      const key = `op:${failed.id}:${failed.status}:${errorCode ?? '*'}`;
      const cluster = touchCluster(key, {
        kind:
          errorCode?.toLowerCase().includes('evidence') || (failed.id.includes('/actions') && failed.status === 400)
            ? 'workflow_playbook'
            : failed.status === 401 || failed.status === 403
              ? 'guardrail'
              : 'failure_recovery',
        failedOperationId: failed.id,
        httpStatus: failed.status,
        errorCode,
        occurredAt: task.updatedAt,
      });
      if (view) cluster.views.add(view);
      intents.forEach((tag) => cluster.intents.add(tag));
      cluster.taskIds.add(task.id);
      cluster.count += 1;
      cluster.rawInstances.push({
        id: `${task.id.slice(0, 12)}.${failed.status}`,
        source: 'assistant_task',
        view,
        intents,
        failedOperationId: failed.id,
        httpStatus: failed.status,
        errorCode,
        observedOps: [...new Set(validOps)].slice(0, 8),
        occurredAt: task.updatedAt,
        feedback: task.feedback?.label ?? null,
      });
    }

    // 2) Assistant-level guardrail failures (no_evidence, incomplete_query, execution_limit, etc.)
    if (replyError) {
      const primaryIntent = intents[0];
      const key = `assistant:${replyError}:${view ?? '*'}:${primaryIntent}`;
      const cluster = touchCluster(key, {
        kind: 'guardrail',
        assistantErrorCode: replyError,
        occurredAt: task.updatedAt,
      });
      if (view) cluster.views.add(view);
      intents.forEach((tag) => cluster.intents.add(tag));
      cluster.taskIds.add(task.id);
      cluster.count += 1;
      cluster.rawInstances.push({
        id: `${task.id.slice(0, 12)}.guard`,
        source: 'assistant_task',
        view,
        intents,
        assistantErrorCode: replyError,
        observedOps: [...new Set(validOps)].slice(0, 8),
        occurredAt: task.updatedAt,
        feedback: task.feedback?.label ?? null,
      });
    }

    // 3) Operator marked task `not_helpful` even without a hard HTTP error
    if (task.feedback?.label === 'not_helpful' && !failedOps.length && !replyError) {
      const primaryIntent = intents[0];
      const key = `unhelpful:${view ?? '*'}:${primaryIntent}`;
      const cluster = touchCluster(key, {
        kind: 'workflow_playbook',
        occurredAt: task.updatedAt,
      });
      if (view) cluster.views.add(view);
      intents.forEach((tag) => cluster.intents.add(tag));
      cluster.taskIds.add(task.id);
      cluster.count += 1;

      const helpfulMatch =
        helpfulByBucket.get(`${view ?? '*'}::${primaryIntent}`) ??
        [...helpfulByBucket.values()].find((b) => b.intent === primaryIntent);
      if (helpfulMatch) {
        for (const [opId, hits] of helpfulMatch.opsCount.entries()) {
          if (!validOps.includes(opId)) {
            cluster.missingHelpfulOps.set(opId, (cluster.missingHelpfulOps.get(opId) ?? 0) + hits);
          }
        }
      }
      cluster.rawInstances.push({
        id: `${task.id.slice(0, 12)}.unhelpful`,
        source: 'assistant_task',
        view,
        intents,
        observedOps: [...new Set(validOps)].slice(0, 8),
        occurredAt: task.updatedAt,
        feedback: 'not_helpful',
      });
    }
  }

  // 4) Real tool failures from RSI Failure Inbox (bridged automatically!)
  for (const record of failureRecords) {
    if (!validOp(record.operationId, catalog)) continue;
    const errorCode = record.input.errorCode;
    const status = record.input.httpStatus;
    const key = `op:${record.operationId}:${status ?? '*'}:${errorCode ?? '*'}`;
    const intents = classifyAssistantIntent({ operationIds: [record.operationId] });
    const cluster = touchCluster(key, {
      kind: status === 401 || status === 403 ? 'guardrail' : 'failure_recovery',
      failedOperationId: record.operationId,
      httpStatus: status,
      errorCode,
      occurredAt: record.lastSeenAt,
    });
    intents.forEach((tag) => cluster.intents.add(tag));
    cluster.failureIds.add(record.id);
    cluster.count += record.count;
    cluster.rawInstances.push({
      id: `fail.${record.id.slice(0, 12)}`,
      source: 'tool_failure',
      intents,
      failedOperationId: record.operationId,
      httpStatus: status,
      errorCode,
      observedOps: [record.operationId],
      occurredAt: record.lastSeenAt,
      feedback: null,
    });
  }

  const signals: AssistantEvolutionSignal[] = [];
  const weaknessCases: AssistantEvalCase[] = [];

  for (const cluster of clusters.values()) {
    const intents = [...cluster.intents].slice(0, 3);
    const primaryIntent = intents[0] ?? 'general';
    const views = [...cluster.views].slice(0, 4);

    let recommendedOperations: string[] = [];
    let avoidOperations: string[] = [];
    let title = '';
    let guidance = '';
    let kind: AssistantPlaybookKind = cluster.kind;
    const trigger: AssistantPlaybookTrigger = {};

    if (cluster.failedOperationId) {
      // Combine winning preceding GETs from helpful tasks + catalog sibling reads.
      const learnedGets = [...(helpfulPrecedingOps.get(cluster.failedOperationId)?.entries() ?? [])]
        .sort((a, b) => b[1] - a[1])
        .map(([opId]) => opId);
      const siblingGets = discoverSiblingReadOperations(cluster.failedOperationId, catalog);
      recommendedOperations = pickCatalogOps(
        [...learnedGets, ...siblingGets, ...defaultReadOpsForIntent(primaryIntent, catalog)],
        catalog,
        3,
      ).filter((op) => op !== cluster.failedOperationId);
      if (!recommendedOperations.length) {
        recommendedOperations = pickCatalogOps(
          defaultReadOpsForIntent(primaryIntent, catalog),
          catalog,
          2,
        );
      }

      const built = buildFailureGuidance({
        operationId: cluster.failedOperationId,
        httpStatus: cluster.httpStatus,
        errorCode: cluster.errorCode,
        prereqOps: recommendedOperations,
      });
      title = built.title;
      kind = built.kind;
      guidance = built.guidance;

      trigger.operationIds = [cluster.failedOperationId];
      if (cluster.httpStatus !== undefined) trigger.httpStatuses = [cluster.httpStatus];
      if (cluster.errorCode) trigger.errorCodes = [cluster.errorCode];
    } else if (cluster.assistantErrorCode) {
      recommendedOperations = defaultReadOpsForIntent(primaryIntent, catalog);
      const built = buildAssistantErrorGuidance({
        assistantErrorCode: cluster.assistantErrorCode,
        view: views[0],
        intent: primaryIntent,
        recommendedOps: recommendedOperations,
      });
      title = built.title;
      kind = 'guardrail';
      guidance = built.guidance;

      if (views.length) trigger.views = views;
      trigger.intentTags = intents.slice(0, 2);
      trigger.assistantErrorCodes = [cluster.assistantErrorCode];
    } else {
      // Unhelpful contrast mining
      const missingOps = [...cluster.missingHelpfulOps.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([opId]) => opId);
      recommendedOperations = pickCatalogOps(
        [...missingOps, ...defaultReadOpsForIntent(primaryIntent, catalog)],
        catalog,
        3,
      );
      const scopeLabel = views[0] ? `${views[0]} 视图` : primaryIntent;
      title = `${scopeLabel} 点踩排查补齐关键只读步骤`;
      kind = 'workflow_playbook';
      guidance = recommendedOperations.length
        ? `在 ${scopeLabel} 处理 ${primaryIntent} 类问题时，优先调用 ${recommendedOperations.map(shortOpLabel).join('、')} 采集完整证据后再汇总结论，减少遗漏关键状态。`
        : `在 ${scopeLabel} 处理 ${primaryIntent} 类问题时，先拉取实时状态回执再结合上下文总结，避免泛化回答。`;

      if (views.length) trigger.views = views;
      trigger.intentTags = intents.slice(0, 2);
    }

    const ruleId = `learned.${kind}.${sanitizeRuleSlug(
      `${cluster.failedOperationId ? shortOpLabel(cluster.failedOperationId) : primaryIntent}.${cluster.errorCode ?? cluster.httpStatus ?? cluster.assistantErrorCode ?? (views[0] || 'flow')}`,
    )}`;

    const sourceCaseIds = [
      ...[...cluster.taskIds].map((id) => `task:${id.slice(0, 12)}`),
      ...[...cluster.failureIds].map((id) => `fail:${id.slice(0, 12)}`),
    ].slice(0, 16);

    const suggestedRule = AssistantPlaybookRuleSchema.parse({
      id: ruleId,
      title: title.slice(0, 120),
      kind,
      trigger,
      recommendedOperations,
      avoidOperations,
      guidance: guidance.slice(0, 360),
      priority: cluster.count >= 3 ? 80 : cluster.failedOperationId ? 70 : 60,
      enabled: true,
      source: 'distilled',
      sourceCaseIds,
    });

    const severity: 'high' | 'medium' | 'low' =
      cluster.count >= 3 || (cluster.failedOperationId && (cluster.httpStatus ?? 0) >= 500)
        ? 'high'
        : cluster.count >= 2 || Boolean(cluster.assistantErrorCode)
          ? 'medium'
          : 'low';

    signals.push({
      id: `sig-${stableHash(cluster.key).slice(0, 12)}`,
      kind,
      severity,
      title: suggestedRule.title,
      summary: `已观察 ${cluster.count} 次（关联 ${cluster.taskIds.size} 个助手任务、${cluster.failureIds.size} 条工具回执）`,
      count: cluster.count,
      affectedViews: views,
      intentTags: intents,
      failedOperationId: cluster.failedOperationId ?? null,
      httpStatus: cluster.httpStatus ?? null,
      errorCode: cluster.errorCode ?? null,
      assistantErrorCode: cluster.assistantErrorCode ?? null,
      suggestedRule,
      evidenceTaskIds: [...cluster.taskIds].slice(0, 20),
      evidenceFailureIds: [...cluster.failureIds].slice(0, 20),
      latestAt: cluster.latestAt,
    });

    // Stratify cluster instances deterministically into adaptive & holdout eval cases.
    cluster.rawInstances.forEach((inst, idx) => {
      const slice: AssistantEvalSlice = shouldAssignHoldout(
        `${cluster.key}:${inst.id}`,
        cluster.rawInstances.length,
        idx,
      )
        ? 'holdout'
        : 'adaptive';
      weaknessCases.push({
        id: `weak.${sanitizeRuleSlug(inst.id).slice(0, 48)}.${idx}`,
        slice,
        source: inst.source,
        kind: 'fix_weakness',
        title: suggestedRule.title,
        context: {
          ...(inst.view ? { view: inst.view } : {}),
          intentTags: inst.intents,
          ...(inst.failedOperationId ? { failedOperationId: inst.failedOperationId } : {}),
          ...(inst.httpStatus !== undefined ? { httpStatus: inst.httpStatus } : {}),
          ...(inst.errorCode ? { errorCode: inst.errorCode } : {}),
          ...(inst.assistantErrorCode ? { assistantErrorCode: inst.assistantErrorCode } : {}),
          observedOperations: inst.observedOps,
        },
        expected: {
          requiredOperations: recommendedOperations.slice(0, 2),
          forbiddenOperations: [],
          requiredRuleKind: kind,
        },
        provenance: {
          ...(inst.source === 'assistant_task' ? { taskId: inst.id } : { evidenceId: inst.id }),
          occurredAt: inst.occurredAt,
          feedback: inst.feedback ?? null,
        },
      });
    });
  }

  // Sort signals by severity -> count -> recency.
  const rank = { high: 3, medium: 2, low: 1 };
  signals.sort(
    (a, b) =>
      rank[b.severity] - rank[a.severity] ||
      b.count - a.count ||
      b.latestAt.localeCompare(a.latestAt) ||
      a.id.localeCompare(b.id),
  );

  // Deduplicate case IDs and cap total eval cases at MAX_EVAL_CASES.
  const cases: AssistantEvalCase[] = [];
  const seenCaseIds = new Set<string>();
  for (const item of [...frozenCases, ...weaknessCases]) {
    if (cases.length >= MAX_EVAL_CASES) break;
    if (seenCaseIds.has(item.id)) continue;
    seenCaseIds.add(item.id);
    cases.push(item);
  }

  const casesBySlice = {
    frozen: cases.filter((c) => c.slice === 'frozen').length,
    adaptive: cases.filter((c) => c.slice === 'adaptive').length,
    holdout: cases.filter((c) => c.slice === 'holdout').length,
  };

  return {
    signals,
    cases,
    stats: {
      totalTasks: tasks.length,
      completedTasks,
      failedTasks,
      helpfulTasks,
      notHelpfulTasks,
      toolFailureObservations: failureRecords.reduce((sum, r) => sum + r.count, 0),
      actionableSignals: signals.length,
      casesBySlice,
    },
  };
}

/**
 * Explicit, clearly marked realistic ops rehearsal benchmark for fresh deployments
 * with zero real tasks yet. Never labeled as production evidence or production gain.
 */
export function buildRehearsalBenchmark(catalogOperationIds: Iterable<string>): AssistantEvalCase[] {
  const catalog = new Set(catalogOperationIds);
  const now = new Date().toISOString();
  const has = (op: string) => !catalog.size || catalog.has(op);
  const pick = (ops: string[]) => ops.filter(has);

  const candidates: AssistantEvalCase[] = [
    // Frozen (known-good helpful workflows that must NOT suffer noise/regressions)
    {
      id: 'rehearsal.frozen.devices',
      slice: 'frozen',
      source: 'synthetic_rehearsal',
      kind: 'preserve_helpful',
      title: '演练基线：设备列表巡检（无关视图零干扰）',
      context: {
        view: 'devices',
        intentTags: ['device_ops'],
        observedOperations: pick(['GET /api/ops/observability/devices']),
      },
      expected: { requiredOperations: [], forbiddenOperations: [] },
      provenance: { occurredAt: now, feedback: 'helpful' },
    },
    {
      id: 'rehearsal.frozen.gateway',
      slice: 'frozen',
      source: 'synthetic_rehearsal',
      kind: 'preserve_helpful',
      title: '演练基线：网关模型池状态查询（无关视图零干扰）',
      context: {
        view: 'gateway',
        intentTags: ['model_pool'],
        observedOperations: pick(['GET /api/ops/observability/model-pool']),
      },
      expected: { requiredOperations: [], forbiddenOperations: [] },
      provenance: { occurredAt: now, feedback: 'helpful' },
    },
    // Weakness 1 (Round 1): PUT boards 409 stale_revision
    ...(has('PUT /api/ops/observability/boards/:boardId') && has('GET /api/ops/observability/boards')
      ? [
          {
            id: 'rehearsal.adaptive.board-stale-rev',
            slice: 'adaptive' as const,
            source: 'synthetic_rehearsal' as const,
            kind: 'fix_weakness' as const,
            title: '演练弱点：修改看板触发 409 stale_revision',
            context: {
              view: 'signals/panels',
              intentTags: ['board_management' as const],
              failedOperationId: 'PUT /api/ops/observability/boards/:boardId',
              httpStatus: 409,
              errorCode: 'stale_revision',
              observedOperations: ['PUT /api/ops/observability/boards/:boardId'],
            },
            expected: {
              requiredOperations: ['GET /api/ops/observability/boards'],
              forbiddenOperations: [],
              requiredRuleKind: 'failure_recovery' as const,
            },
            provenance: { occurredAt: now, feedback: 'not_helpful' as const },
          },
          {
            id: 'rehearsal.holdout.board-stale-rev-transfer',
            slice: 'holdout' as const,
            source: 'synthetic_rehearsal' as const,
            kind: 'fix_weakness' as const,
            title: '演练留出：跨页面修改看板同样触发 409 stale_revision',
            context: {
              view: 'overview',
              intentTags: ['board_management' as const],
              failedOperationId: 'PUT /api/ops/observability/boards/:boardId',
              httpStatus: 409,
              errorCode: 'stale_revision',
              observedOperations: ['PUT /api/ops/observability/boards/:boardId'],
            },
            expected: {
              requiredOperations: ['GET /api/ops/observability/boards'],
              forbiddenOperations: [],
              requiredRuleKind: 'failure_recovery' as const,
            },
            provenance: { occurredAt: now, feedback: null },
          },
        ]
      : []),
    // Weakness 2 (Round 2): POST actions 400 action_evidence_required
    ...(has('POST /api/ops/observability/actions') && has('GET /api/ops/observability/incidents')
      ? [
          {
            id: 'rehearsal.adaptive.action-evidence-missing',
            slice: 'adaptive' as const,
            source: 'synthetic_rehearsal' as const,
            kind: 'fix_weakness' as const,
            title: '演练弱点：直接提交行动提案触发 action_evidence_required',
            context: {
              view: 'alerts/center',
              intentTags: ['action_proposal' as const, 'incident_triage' as const],
              failedOperationId: 'POST /api/ops/observability/actions',
              httpStatus: 400,
              errorCode: 'action_evidence_required',
              observedOperations: ['POST /api/ops/observability/actions'],
            },
            expected: {
              requiredOperations: pick([
                'GET /api/ops/observability/incidents',
                'GET /api/ops/observability/alerts/:alertKey/evidence',
              ]),
              forbiddenOperations: [],
              requiredRuleKind: 'workflow_playbook' as const,
            },
            provenance: { occurredAt: now, feedback: 'not_helpful' as const },
          },
          {
            id: 'rehearsal.holdout.action-evidence-transfer',
            slice: 'holdout' as const,
            source: 'synthetic_rehearsal' as const,
            kind: 'fix_weakness' as const,
            title: '演练留出：总览页提交行动提案同样缺证据',
            context: {
              view: 'overview',
              intentTags: ['action_proposal' as const],
              failedOperationId: 'POST /api/ops/observability/actions',
              httpStatus: 400,
              errorCode: 'action_evidence_required',
              observedOperations: ['POST /api/ops/observability/actions'],
            },
            expected: {
              requiredOperations: pick([
                'GET /api/ops/observability/incidents',
                'GET /api/ops/observability/alerts/:alertKey/evidence',
              ]),
              forbiddenOperations: [],
              requiredRuleKind: 'workflow_playbook' as const,
            },
            provenance: { occurredAt: now, feedback: null },
          },
        ]
      : []),
    // Weakness 3 (Round 3): SLO query without live readback
    ...(has('GET /api/ops/observability/overview')
      ? [
          {
            id: 'rehearsal.adaptive.slo-no-evidence',
            slice: 'adaptive' as const,
            source: 'synthetic_rehearsal' as const,
            kind: 'fix_weakness' as const,
            title: '演练弱点：询问 SLO 错误预算未调用实时接口',
            context: {
              view: 'service-levels',
              intentTags: ['slo_check' as const],
              assistantErrorCode: 'platform_assistant_no_evidence',
              observedOperations: [],
            },
            expected: {
              requiredOperations: ['GET /api/ops/observability/overview'],
              forbiddenOperations: [],
              requiredRuleKind: 'guardrail' as const,
            },
            provenance: { occurredAt: now, feedback: 'not_helpful' as const },
          },
          {
            id: 'rehearsal.holdout.slo-no-evidence-transfer',
            slice: 'holdout' as const,
            source: 'synthetic_rehearsal' as const,
            kind: 'fix_weakness' as const,
            title: '演练留出：总览页询问 SLO 同样要求先读回执',
            context: {
              view: 'overview',
              intentTags: ['slo_check' as const],
              assistantErrorCode: 'platform_assistant_no_evidence',
              observedOperations: [],
            },
            expected: {
              requiredOperations: ['GET /api/ops/observability/overview'],
              forbiddenOperations: [],
              requiredRuleKind: 'guardrail' as const,
            },
            provenance: { occurredAt: now, feedback: null },
          },
        ]
      : []),
  ];

  return AssistantEvalCasesSchema.parse(candidates);
}
