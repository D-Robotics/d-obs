import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  INCIDENT_OPERATOR_ACTIONS,
  INCIDENT_STATUSES,
  INCIDENT_SYSTEM_ACTIONS,
  INCIDENT_TRANSITIONS,
  IncidentTransitionError,
  canIncidentTransition,
  incidentActionsFor,
  incidentLifecycleDefinition,
  incidentStatusAfter,
  isOperatorIncidentAction,
  resolveIncidentTransition,
  type IncidentAction,
} from './incident-lifecycle.js';

const OPERATOR: Record<IncidentAction, string[]> = {
  acknowledge: ['open', 'acknowledged', 'silenced'],
  assign: ['open', 'acknowledged', 'silenced'],
  silence: ['open', 'acknowledged', 'silenced'],
  close: ['open', 'acknowledged', 'silenced', 'resolved'],
  reopen: ['resolved'],
  note: ['open', 'acknowledged', 'silenced', 'resolved'],
  auto_resolve: ['open', 'acknowledged', 'silenced'],
  recycle: ['open'],
  recur: ['resolved'],
  escalate: ['open'],
};

test('转移表如实声明整条闭环：人工动作、系统动作、出发状态与目标状态', () => {
  assert.deepEqual(
    INCIDENT_TRANSITIONS.map(({ action, actor, from, to, requires }) => ({ action, actor, from, to, requires: { ...requires } })),
    [
      { action: 'acknowledge', actor: 'operator', from: ['open', 'acknowledged', 'silenced'], to: 'acknowledged', requires: {} },
      { action: 'assign', actor: 'operator', from: ['open', 'acknowledged', 'silenced'], to: 'unchanged', requires: { assignee: true } },
      { action: 'silence', actor: 'operator', from: ['open', 'acknowledged', 'silenced'], to: 'silenced', requires: { minutes: true, reason: true } },
      { action: 'close', actor: 'operator', from: '*', to: 'resolved', requires: { reason: true } },
      { action: 'reopen', actor: 'operator', from: ['resolved'], to: 'open', requires: {} },
      { action: 'note', actor: 'operator', from: '*', to: 'unchanged', requires: { reason: true } },
      { action: 'auto_resolve', actor: 'system', from: ['open', 'acknowledged', 'silenced'], to: 'resolved', requires: {} },
      { action: 'recycle', actor: 'system', from: ['open'], to: 'resolved', requires: {} },
      { action: 'recur', actor: 'system', from: ['resolved'], to: 'open', requires: {} },
      { action: 'escalate', actor: 'system', from: ['open'], to: 'unchanged', requires: {} },
    ],
  );
});

test('表内自洽：每个动作恰好一条，状态只引用已声明状态，人工/系统动作与归属一致', () => {
  assert.deepEqual([...INCIDENT_STATUSES], ['open', 'acknowledged', 'silenced', 'resolved']);
  const actions = INCIDENT_TRANSITIONS.map((transition) => transition.action);
  assert.equal(new Set(actions).size, actions.length, '同一动作不得声明两条转移');
  assert.deepEqual([...actions].sort(), [...INCIDENT_OPERATOR_ACTIONS, ...INCIDENT_SYSTEM_ACTIONS].sort());
  for (const transition of INCIDENT_TRANSITIONS) {
    const operator = isOperatorIncidentAction(transition.action);
    assert.equal(transition.actor, operator ? 'operator' : 'system', transition.action);
    if (transition.from !== '*') {
      assert.ok(transition.from.length > 0, transition.action);
      assert.ok(transition.from.every((status) => (INCIDENT_STATUSES as readonly string[]).includes(status)), transition.action);
    }
    assert.ok(transition.to === 'unchanged' || (INCIDENT_STATUSES as readonly string[]).includes(transition.to), transition.action);
    assert.match(transition.action, /^[a-z][a-z0-9_]{0,63}$/, '动作名须满足留痕链对 action 的约束');
  }
});

test('动作 × 状态的成立与否逐一等于转移表声明', () => {
  for (const action of Object.keys(OPERATOR) as IncidentAction[]) {
    for (const status of [...INCIDENT_STATUSES, 'legacy-unknown']) {
      // 结案与备注可从任意状态出发（含未声明的历史状态值），其余动作只列已声明状态。
      const expected = action === 'close' || action === 'note' ? true : OPERATOR[action].includes(status);
      const transition = resolveIncidentTransition(action, status);
      assert.equal(transition !== null, expected, `${action} @ ${status}`);
      assert.equal(canIncidentTransition(action, status), expected, `${action} @ ${status}`);
      assert.equal(incidentStatusAfter(action, status), transition ? (transition.to === 'unchanged' ? status : transition.to) : null, `${action} @ ${status}`);
    }
  }
  assert.equal(canIncidentTransition('acknowledge', 'legacy-unknown'), false);
});

test('各状态下可执行的人工动作按声明顺序给出；已结案只剩结案、重开与备注', () => {
  assert.deepEqual(incidentActionsFor('open'), ['acknowledge', 'assign', 'silence', 'close', 'note']);
  assert.deepEqual(incidentActionsFor('acknowledged'), ['acknowledge', 'assign', 'silence', 'close', 'note']);
  assert.deepEqual(incidentActionsFor('silenced'), ['acknowledge', 'assign', 'silence', 'close', 'note']);
  assert.deepEqual(incidentActionsFor('resolved'), ['close', 'reopen', 'note']);
  assert.deepEqual(incidentActionsFor('legacy-unknown'), ['close', 'note']);
});

test('定义可 JSON 序列化且与表同源，返回的是新对象', () => {
  const definition = incidentLifecycleDefinition();
  assert.deepEqual(JSON.parse(JSON.stringify(definition)), definition);
  assert.deepEqual(definition.statuses, [
    { status: 'open', label: '待认领' },
    { status: 'acknowledged', label: '已确认' },
    { status: 'silenced', label: '已静默' },
    { status: 'resolved', label: '已关闭' },
  ]);
  assert.deepEqual(definition.transitions.map((transition) => [transition.action, transition.to]), INCIDENT_TRANSITIONS.map((transition) => [transition.action, transition.to]));
  assert.deepEqual(definition.actions.map((action) => action.action), [...INCIDENT_OPERATOR_ACTIONS, ...INCIDENT_SYSTEM_ACTIONS]);
  for (const action of definition.actions) assert.ok(action.label.trim().length > 0, action.action);
  assert.deepEqual(definition.transitions[2].requires, { minutes: true, reason: true });
  (definition.transitions[0].from as string[]).push('resolved');
  assert.deepEqual(incidentLifecycleDefinition().transitions[0].from, ['open', 'acknowledged', 'silenced'], '调用方改动返回值不得影响转移表');
});

test('处置接口只接受人工动作名；拒绝的转移抛出带固定错误码的类型化错误', () => {
  assert.equal(isOperatorIncidentAction('close'), true);
  assert.equal(isOperatorIncidentAction('recycle'), false, '系统动作不是人工动作');
  assert.equal(isOperatorIncidentAction('destroy'), false);
  assert.equal(isOperatorIncidentAction(undefined), false);
  const error = new IncidentTransitionError('reopen', 'acknowledged');
  assert.ok(error instanceof Error);
  assert.equal(error.message, 'invalid_incident_transition');
  assert.equal(error.code, 'invalid_incident_transition');
  assert.equal(error.action, 'reopen');
  assert.equal(error.status, 'acknowledged');
});
