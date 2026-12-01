/**
 * Tool-call event evidence: pairs a central `agent-tool/tool_call` error event
 * with the Moss `moss.tool.invoke` span of the same call.
 *
 * Studio clients before the 2026-12 telemetry fix reported every `isError`
 * tool result as a failure, including calls Moss rejected before execution
 * (outcome_kind blocked/denied). The free-form rejection text then fell into
 * `execution_failed`. Production 2026-11-24..12-01: 767 of 2051
 * execution_failed events were blocked/denied calls that never ran. The span's
 * bounded outcome kind is the authoritative execution fact, so event detail
 * exposes it instead of forcing operators to correlate the trace by hand.
 *
 * Only low-sensitivity span columns are read (status and bounded outcome
 * attributes); tool input/output and span content are never selected.
 */

type Queryable = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

export type OpsEventToolInvocationVerdict =
  | 'pre_execution_rejected'
  | 'not_executed'
  | 'executed_error'
  | 'executed_ok'
  | 'unmatched';

export interface OpsEventToolInvocation {
  toolName: string;
  recordedCategory: string | null;
  verdict: OpsEventToolInvocationVerdict;
  /** Moss bounded outcome kind (executed/failed/denied/blocked/replayed/suppressed). */
  outcomeKind: string | null;
  spanStatus: string | null;
  turn: number | null;
  /** Absolute event-to-span end distance used for the match. */
  matchDeltaMs: number | null;
  /** True when the recorded failure category contradicts the execution fact. */
  misclassified: boolean;
  /** Whether this event should count as a real tool failure. */
  countsAsToolFailure: boolean;
  note: string;
}

/** Events and spans for the same call land within milliseconds; keep a tight window. */
export const TOOL_INVOCATION_MATCH_WINDOW_MS = 2_000;

const PRE_EXECUTION_KINDS = new Set(['blocked', 'denied']);
const NOT_EXECUTED_KINDS = new Set(['suppressed', 'replayed']);
// These categories already describe a pre-execution decision correctly.
const PRE_EXECUTION_CATEGORIES = new Set(['policy_denied', 'repeat_guard', 'invalid_input', 'not_found']);

function boundedText(value: unknown, max: number): string | null {
  const text = String(value ?? '').trim();
  return text ? text.slice(0, max) : null;
}

function finiteNumber(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isToolCallFailureEvent(event: {
  component?: unknown;
  eventCode?: unknown;
  outcome?: unknown;
}): boolean {
  return (
    String(event.component ?? '') === 'agent-tool' &&
    String(event.eventCode ?? '') === 'tool_call' &&
    String(event.outcome ?? '') === 'error'
  );
}

export function classifyToolInvocationEvidence(input: {
  toolName: string;
  recordedCategory: string | null;
  span: {
    status?: unknown;
    outcomeKind?: unknown;
    isError?: unknown;
    turn?: unknown;
    deltaMs?: unknown;
  } | null;
}): OpsEventToolInvocation {
  const recordedCategory = boundedText(input.recordedCategory, 64)?.toLowerCase() ?? null;
  const base = {
    toolName: input.toolName,
    recordedCategory,
    outcomeKind: null,
    spanStatus: null,
    turn: null,
    matchDeltaMs: null,
  };
  if (!input.span) {
    return {
      ...base,
      verdict: 'unmatched',
      misclassified: false,
      countsAsToolFailure: true,
      note: '未找到同一调用的链路记录（可能未采样、已过保留期或客户端未上报），无法核对是否实际执行。',
    };
  }
  const outcomeKind = boundedText(input.span.outcomeKind, 40)?.toLowerCase() ?? null;
  const spanStatus = boundedText(input.span.status, 24)?.toLowerCase() ?? null;
  const spanIsError = input.span.isError === true || String(input.span.isError) === 'true';
  const matched = {
    ...base,
    outcomeKind,
    spanStatus,
    turn: finiteNumber(input.span.turn),
    matchDeltaMs: finiteNumber(input.span.deltaMs),
  };
  if (outcomeKind && PRE_EXECUTION_KINDS.has(outcomeKind)) {
    const categorized = recordedCategory !== null && PRE_EXECUTION_CATEGORIES.has(recordedCategory);
    return {
      ...matched,
      verdict: 'pre_execution_rejected',
      misclassified: !categorized,
      // Loop-guard stops are actionable agent failures; host policy rejections are not.
      countsAsToolFailure: recordedCategory === 'repeat_guard' || recordedCategory === 'invalid_input' || recordedCategory === 'not_found',
      note:
        outcomeKind === 'denied'
          ? '工具在执行前被权限/授权范围拒绝，未实际执行。'
          : '工具在执行前被宿主拦截（策略、模式、未开放工具或参数校验），未实际执行。',
    };
  }
  if (outcomeKind && NOT_EXECUTED_KINDS.has(outcomeKind)) {
    return {
      ...matched,
      verdict: 'not_executed',
      misclassified: true,
      countsAsToolFailure: false,
      note:
        outcomeKind === 'replayed'
          ? '本次为既有结果重放，不是新的执行失败。'
          : '调用因任务意图被新输入取代而未执行，不是执行失败。',
    };
  }
  if (spanStatus === 'error' || spanIsError || outcomeKind === 'failed') {
    return {
      ...matched,
      verdict: 'executed_error',
      misclassified: false,
      countsAsToolFailure: true,
      note: '链路确认工具已执行且返回错误。',
    };
  }
  return {
    ...matched,
    verdict: 'executed_ok',
    misclassified: recordedCategory !== null && recordedCategory !== 'repeat_guard',
    countsAsToolFailure: recordedCategory === 'repeat_guard',
    note: '链路记录该调用为成功，失败事件可能来自客户端误判；请结合工具返回内容核对。',
  };
}

/**
 * Load the matching tool span for a tool-call failure event. Callers must only
 * pass a run that already passed the scoped run join of the event detail.
 */
export async function loadOpsEventToolInvocation(
  db: Queryable,
  input: {
    runId: string;
    toolName: string;
    recordedCategory: string | null;
    occurredAt: string | null;
  },
): Promise<OpsEventToolInvocation | null> {
  const runId = input.runId.trim();
  const toolName = input.toolName.trim().slice(0, 200);
  const occurredMs = input.occurredAt ? Date.parse(input.occurredAt) : Number.NaN;
  if (!runId || !toolName || !Number.isFinite(occurredMs)) return null;
  let rows: Array<Record<string, unknown>>;
  try {
    const result = await db.query(
      `select s.status,
              s.attributes->>'outcome_kind' outcome_kind,
              s.attributes->>'is_error' is_error,
              s.attributes->>'turn' turn,
              abs(s.end_time_ms - $3::bigint) delta_ms
         from public.studio_trace_spans s
        where s.run_id = $1
          and s.name = 'moss.tool.invoke'
          and s.attributes->>'toolName' = $2
          and s.end_time_ms between $3::bigint - $4::bigint and $3::bigint + $4::bigint
        order by abs(s.end_time_ms - $3::bigint) asc
        limit 1`,
      [runId, toolName, Math.round(occurredMs), TOOL_INVOCATION_MATCH_WINDOW_MS],
    );
    rows = result.rows;
  } catch (error) {
    // Trace storage is optional for event detail; a missing table must not
    // break the event drawer.
    if ((error as { code?: unknown })?.code === '42P01') rows = [];
    else throw error;
  }
  const row = rows[0];
  return classifyToolInvocationEvidence({
    toolName,
    recordedCategory: input.recordedCategory,
    span: row
      ? {
          status: row.status,
          outcomeKind: row.outcome_kind,
          isError: row.is_error,
          turn: row.turn,
          deltaMs: row.delta_ms,
        }
      : null,
  });
}
