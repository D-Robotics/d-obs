import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyToolInvocationEvidence,
  isToolCallFailureEvent,
  loadOpsEventToolInvocation,
  TOOL_INVOCATION_MATCH_WINDOW_MS,
} from './observability-event-tool-invocation.js';
import { OPS_OBSERVABILITY_SCRIPT_INVESTIGATION } from './observability-page-script-investigation.js';
import { normalizeOpsEventId } from './observability-trace-routes.js';

test('blocked execution_failed event is a misclassified pre-execution rejection', () => {
  // Production event 2b6452a7…: exec reported execution_failed while the span
  // recorded outcome_kind=blocked, is_error=false.
  const evidence = classifyToolInvocationEvidence({
    toolName: 'exec',
    recordedCategory: 'execution_failed',
    span: { status: 'ok', outcomeKind: 'blocked', isError: 'false', turn: '14', deltaMs: '5' },
  });
  assert.equal(evidence.verdict, 'pre_execution_rejected');
  assert.equal(evidence.misclassified, true);
  assert.equal(evidence.countsAsToolFailure, false);
  assert.equal(evidence.turn, 14);
  assert.equal(evidence.matchDeltaMs, 5);
  assert.match(evidence.note, /未实际执行/);
});

test('correctly categorized pre-execution rejections are not flagged', () => {
  const policy = classifyToolInvocationEvidence({
    toolName: 'read_file',
    recordedCategory: 'policy_denied',
    span: { status: 'ok', outcomeKind: 'blocked' },
  });
  assert.equal(policy.misclassified, false);
  assert.equal(policy.countsAsToolFailure, false);
  const loop = classifyToolInvocationEvidence({
    toolName: 'exec',
    recordedCategory: 'repeat_guard',
    span: { status: 'ok', outcomeKind: 'blocked' },
  });
  assert.equal(loop.misclassified, false);
  assert.equal(loop.countsAsToolFailure, true, 'loop-guard stops stay actionable');
  const denied = classifyToolInvocationEvidence({
    toolName: 'capability_invoke',
    recordedCategory: 'execution_failed',
    span: { status: 'ok', outcomeKind: 'denied' },
  });
  assert.equal(denied.verdict, 'pre_execution_rejected');
  assert.match(denied.note, /拒绝/);
});

test('executed errors, successes, replays and missing spans', () => {
  assert.deepEqual(
    [
      classifyToolInvocationEvidence({ toolName: 'grep', recordedCategory: 'execution_failed', span: { status: 'error', outcomeKind: 'executed', isError: true } }),
      classifyToolInvocationEvidence({ toolName: 'grep', recordedCategory: 'execution_failed', span: { status: 'ok', outcomeKind: 'executed', isError: false } }),
      classifyToolInvocationEvidence({ toolName: 'grep', recordedCategory: 'execution_failed', span: { status: 'ok', outcomeKind: 'replayed' } }),
      classifyToolInvocationEvidence({ toolName: 'grep', recordedCategory: 'execution_failed', span: null }),
    ].map((item) => [item.verdict, item.misclassified, item.countsAsToolFailure]),
    [
      ['executed_error', false, true],
      ['executed_ok', true, false],
      ['not_executed', true, false],
      ['unmatched', false, true],
    ],
  );
});

test('only agent-tool tool_call error events are eligible', () => {
  assert.equal(isToolCallFailureEvent({ component: 'agent-tool', eventCode: 'tool_call', outcome: 'error' }), true);
  assert.equal(isToolCallFailureEvent({ component: 'agent-tool', eventCode: 'tool_call', outcome: 'ok' }), false);
  assert.equal(isToolCallFailureEvent({ component: 'web', eventCode: 'client_error', outcome: 'error' }), false);
});

test('loader matches the same run, tool and time window without reading content', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const evidence = await loadOpsEventToolInvocation(
    {
      query: async (sql, params = []) => {
        calls.push({ sql, params });
        return { rows: [{ status: 'ok', outcome_kind: 'blocked', is_error: 'false', turn: '14', delta_ms: '5' }] };
      },
    },
    {
      runId: 'f7ff0c8c-cde3-413c-8ec5-cf3e9311113b',
      toolName: 'exec',
      recordedCategory: 'execution_failed',
      occurredAt: '2026-12-01T10:06:22.903Z',
    },
  );
  assert.equal(evidence?.verdict, 'pre_execution_rejected');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, [
    'f7ff0c8c-cde3-413c-8ec5-cf3e9311113b',
    'exec',
    Date.parse('2026-12-01T10:06:22.903Z'),
    TOOL_INVOCATION_MATCH_WINDOW_MS,
  ]);
  assert.match(calls[0].sql, /name = 'moss\.tool\.invoke'/);
  assert.doesNotMatch(calls[0].sql, /\bcontent\b|status_message/, 'span content must never be selected');
});

test('loader skips incomplete correlation and tolerates missing trace storage', async () => {
  let queried = false;
  const db = {
    query: async () => {
      queried = true;
      throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
    },
  };
  assert.equal(await loadOpsEventToolInvocation(db, { runId: '', toolName: 'exec', recordedCategory: null, occurredAt: '2026-12-01T10:00:00Z' }), null);
  assert.equal(await loadOpsEventToolInvocation(db, { runId: 'r', toolName: 'exec', recordedCategory: null, occurredAt: null }), null);
  assert.equal(queried, false);
  const missing = await loadOpsEventToolInvocation(db, { runId: 'r', toolName: 'exec', recordedCategory: 'execution_failed', occurredAt: '2026-12-01T10:00:00Z' });
  assert.equal(missing?.verdict, 'unmatched');
  await assert.rejects(
    loadOpsEventToolInvocation(
      { query: async () => { throw Object.assign(new Error('boom'), { code: '57014' }); } },
      { runId: 'r', toolName: 'exec', recordedCategory: null, occurredAt: '2026-12-01T10:00:00Z' },
    ),
    /boom/,
  );
});

test('event route accepts both bare UUID and event:<UUID> evidence copy format', () => {
  const id = '2b6452a7-9401-4801-80a6-7890aaffe568';
  assert.equal(normalizeOpsEventId(id), id);
  assert.equal(normalizeOpsEventId(`event:${id}`), id);
  assert.equal(normalizeOpsEventId(`  EVENT:${id}  `), id);
  assert.equal(normalizeOpsEventId('event:not-a-uuid'), null);
  assert.equal(normalizeOpsEventId(`run:${id}`), null);
  assert.equal(normalizeOpsEventId(''), null);
});

test('event drawer renders the tool invocation verdict section', () => {
  const script = OPS_OBSERVABILITY_SCRIPT_INVESTIGATION;
  assert.match(script, /function renderToolInvocationVerdict\(detail\)/);
  assert.match(script, /renderEventFacts\(detail\),renderToolInvocationVerdict\(detail\),renderEventMetadata\(detail\)/);
  assert.match(script, /执行前被拦截，未执行/);
});
