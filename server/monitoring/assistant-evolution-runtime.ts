/**
 * Runtime bridge between the verifiable Assistant Evolution ledger (plus bound
 * RSI failure classification) and the live Platform Assistant execution loop.
 *
 * Security invariants:
 * - Strictly operator-scoped (never loaded for tenant requests or anonymous ops-admin).
 * - Injected fragments always carry authorization:'none' and currentEvidence:false.
 * - Never alters permissions, bypasses mutation confirmation, or auto-retries writes.
 */
import type { Request } from 'express';
import {
  classifyAssistantIntent,
  normalizeSafeView,
  type AssistantIntentTag,
} from '../evolution/assistant-evolution-policy.js';
import {
  DEFAULT_ASSISTANT_REPLAY_BUDGET,
  matchPlaybookRules,
} from '../evolution/assistant-evolution-replay.js';
import {
  AssistantEvolutionService,
  createAssistantEvolutionService,
} from '../evolution/assistant-evolution-store.js';
import { classify, RsiErrorCodeSchema } from '../evolution/rsi-replay.js';
import type { RsiFailureInboxService } from '../evolution/rsi-failure-inbox.js';
import type { RsiLedgerService } from '../evolution/rsi-ledger.js';
import type { PlatformAssistantWorkContext } from '../observability/platform-assistant-context.js';
import { getSessionSsoUser } from './observability-access-adapter.js';
import { getConfiguredRsiFailureInboxService } from './rsi-failure-routes.js';
import { getConfiguredRsiLearningService } from './rsi-learning-routes.js';
import { sessionOwner } from './ssh-log-routes.js';
import type { PluginAssistantFragment } from './plugin-assistant-context.js';

let configured: AssistantEvolutionService | undefined;

export function getConfiguredAssistantEvolutionService(): AssistantEvolutionService {
  const stateDir = process.env.RDK_ASSISTANT_EVOLUTION_STATE_DIR;
  if (!configured || (stateDir && configured.stateDir !== stateDir)) {
    configured = createAssistantEvolutionService({ stateDir });
  }
  return configured;
}

/** Resolve authenticated operator account owner; returns null for tenants or generic ops-admin. */
export function resolveAssistantEvolutionOwner(req: Request): string | null {
  if (req.opsTenantAccess) return null;
  const user = getSessionSsoUser(req);
  const resolved = user ? `sso:${user.id}` : sessionOwner(req);
  if (!resolved || !resolved.trim() || resolved === 'ops-admin') return null;
  return resolved;
}

export interface AssistantEvolutionAttribution {
  versionId: string | null;
  versionLabel: string | null;
  ruleIds: string[];
  view: string | undefined;
  intentTags: AssistantIntentTag[];
}

export async function buildEvolvedAssistantContext(
  owner: string | null,
  input: { message?: string; context?: PlatformAssistantWorkContext },
  options: { service?: AssistantEvolutionService } = {},
): Promise<{
  fragments: PluginAssistantFragment[];
  attribution: AssistantEvolutionAttribution;
}> {
  const view = normalizeSafeView(input.context?.view);
  const intentTags = classifyAssistantIntent({ goal: input.message, view });
  const empty: { fragments: PluginAssistantFragment[]; attribution: AssistantEvolutionAttribution } = {
    fragments: [],
    attribution: { versionId: null, versionLabel: null, ruleIds: [], view, intentTags },
  };
  if (!owner) return empty;

  try {
    const service = options.service ?? getConfiguredAssistantEvolutionService();
    const policy = await service.getActiveRuntimePolicy(owner);
    if (!policy.enabled || !policy.rules.length) return empty;

    const match = matchPlaybookRules(
      policy.rules,
      { view, intentTags, message: input.message },
      DEFAULT_ASSISTANT_REPLAY_BUDGET,
    );
    if (!match.matchedRules.length) return empty;

    const fragments: PluginAssistantFragment[] = match.matchedRules.map((rule) => ({
      pluginId: 'assistant-evolution',
      promptId: rule.id,
      version: policy.versionLabel ?? 'v1',
      text: JSON.stringify({
        kind: 'evolved_assistant_playbook',
        policyVersion: policy.versionLabel,
        ruleId: rule.id,
        ruleKind: rule.kind,
        title: rule.title,
        authorization: 'none',
        currentEvidence: false,
        recommendedOperations: rule.recommendedOperations,
        avoidOperations: rule.avoidOperations,
        guidance: rule.guidance,
        boundary:
          '已验证接受的运维排查与避坑策略，仅作步骤参考；绝不替代本轮真实 API 回执，不授予额外权限或跳过审批。',
      }),
    }));

    return {
      fragments,
      attribution: {
        versionId: policy.versionId,
        versionLabel: policy.versionLabel,
        ruleIds: match.matchedRules.map((r) => r.id),
        view,
        intentTags,
      },
    };
  } catch {
    return empty;
  }
}

async function classifyWithBoundRsiLoop(
  owner: string,
  failure: { status: number; errorCode?: string },
  options: { rsiInbox?: RsiFailureInboxService; rsiLedger?: RsiLedgerService },
): Promise<{ loopId: string; activeVersionId: string; reason: string } | null> {
  try {
    const inbox = options.rsiInbox ?? getConfiguredRsiFailureInboxService();
    const ledger = options.rsiLedger ?? getConfiguredRsiLearningService();
    const overview = await inbox.overview(owner);
    if (!overview.activeLoopId) return null;
    const loop = await ledger.getLoop(owner, overview.activeLoopId);
    const active = loop.versions.find((v) => v.id === loop.activeVersionId);
    if (!active || active.status !== 'accepted' || loop.candidateVersionId) return null;
    const rsiInput: { httpStatus?: number; errorCode?: ReturnType<typeof RsiErrorCodeSchema.parse> } = {
      httpStatus: failure.status,
    };
    if (failure.errorCode) {
      const parsedCode = RsiErrorCodeSchema.safeParse(failure.errorCode);
      if (parsedCode.success) rsiInput.errorCode = parsedCode.data;
    }
    const classified = classify(rsiInput, active.rules);
    return { loopId: loop.id, activeVersionId: active.id, reason: classified.reason };
  } catch {
    return null;
  }
}

/**
 * Mid-turn recovery advisor invoked when a platform tool call fails.
 * Combines active accepted Assistant Playbook recovery rules + bound RSI
 * failure classification into a bounded, non-authoritative hint.
 */
export async function buildEvolvedOperationFailureHint(
  owner: string | null,
  failure: { operationId: string; status: number; errorCode?: string; mutating: boolean },
  options: {
    service?: AssistantEvolutionService;
    rsiInbox?: RsiFailureInboxService;
    rsiLedger?: RsiLedgerService;
    skipRsiFallback?: boolean;
  } = {},
): Promise<Record<string, unknown> | null> {
  if (!owner) return null;

  try {
    const service = options.service ?? getConfiguredAssistantEvolutionService();
    const policy = await service.getActiveRuntimePolicy(owner);
    const match =
      policy.enabled && policy.rules.length
        ? matchPlaybookRules(
            policy.rules,
            {
              operationId: failure.operationId,
              httpStatus: failure.status,
              errorCode: failure.errorCode,
              intentTags: classifyAssistantIntent({ operationIds: [failure.operationId] }),
            },
            DEFAULT_ASSISTANT_REPLAY_BUDGET,
          )
        : null;

    const rsiClassification = options.skipRsiFallback
      ? null
      : await classifyWithBoundRsiLoop(owner, failure, options);

    if ((!match || !match.matchedRules.length) && !rsiClassification) return null;

    return {
      kind: 'evolved_failure_recovery_hint',
      authorization: 'none',
      currentEvidence: false,
      ...(policy.versionLabel && match?.matchedRules.length
        ? {
            policyVersion: policy.versionLabel,
            matchedRuleIds: match.matchedRules.map((r) => r.id),
            recommendedOperations: match.recommendedOperations,
            avoidOperations: match.avoidOperations,
            guidance: match.matchedRules.map((r) => r.guidance).join(' '),
          }
        : {}),
      ...(rsiClassification ? { rsiClassification } : {}),
      ...(failure.mutating
        ? {
            mutationSafety:
              '变更操作失败后副作用状态未知，严禁自动重试写入；请先通过只读接口核对当前状态。',
          }
        : {}),
    };
  } catch {
    return null;
  }
}

export async function recordAssistantEvolutionOutcome(
  owner: string | null,
  input: {
    taskId: string;
    attribution?: AssistantEvolutionAttribution;
    status?: 'completed' | 'failed' | 'interrupted' | 'awaiting_confirmation';
    feedback?: 'helpful' | 'not_helpful' | null;
  },
  options: { service?: AssistantEvolutionService } = {},
): Promise<void> {
  if (!owner) return;
  try {
    const service = options.service ?? getConfiguredAssistantEvolutionService();
    await service.recordTaskOutcome(owner, {
      taskId: input.taskId,
      versionId: input.attribution?.versionId ?? null,
      ruleIds: input.attribution?.ruleIds ?? [],
      view: input.attribution?.view,
      intentTags: input.attribution?.intentTags,
      status: input.status,
      feedback: input.feedback,
    });
  } catch {
    // Telemetry is strictly best-effort and must never alter assistant responses.
  }
}
