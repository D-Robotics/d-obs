/**
 * 事故生命周期的唯一真源：状态集合，以及「动作 × 当前状态 → 目标状态」的转移表。
 *
 * 处置接口在写入前按本表判定动作是否成立，工作台按同一份数据决定按钮是否可用；
 * 这里只有数据与纯函数，不碰数据库。系统动作（worker 自动恢复、隔日回收、再次触发、
 * 值班升级）由各自的写入方执行，列在这里是为了让整条闭环在同一张表里可读、可校验。
 */

export const INCIDENT_STATUSES = ['open', 'acknowledged', 'silenced', 'resolved'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const INCIDENT_OPERATOR_ACTIONS = ['acknowledge', 'assign', 'silence', 'close', 'reopen', 'note'] as const;
export type IncidentOperatorAction = (typeof INCIDENT_OPERATOR_ACTIONS)[number];

export const INCIDENT_SYSTEM_ACTIONS = ['auto_resolve', 'recycle', 'recur', 'escalate'] as const;
export type IncidentSystemAction = (typeof INCIDENT_SYSTEM_ACTIONS)[number];

export type IncidentAction = IncidentOperatorAction | IncidentSystemAction;
export type IncidentActionActor = 'operator' | 'system';

export interface IncidentTransitionRequirement {
  /** 需要原因 / 解决方案 / 备注：结案与备注至少 2 个字符，静默原因非空。 */
  readonly reason?: true;
  /** 需要静默时长（分钟）。 */
  readonly minutes?: true;
  /** 需要被指派人。 */
  readonly assignee?: true;
}

export interface IncidentTransition {
  readonly action: IncidentAction;
  readonly actor: IncidentActionActor;
  /** 可从哪些状态出发；'*' 表示任意状态（含未声明的历史状态值）。 */
  readonly from: readonly IncidentStatus[] | '*';
  /** 目标状态；'unchanged' 表示不改状态。 */
  readonly to: IncidentStatus | 'unchanged';
  readonly requires: Readonly<IncidentTransitionRequirement>;
}

export const INCIDENT_TRANSITIONS: readonly IncidentTransition[] = [
  { action: 'acknowledge', actor: 'operator', from: ['open', 'acknowledged', 'silenced'], to: 'acknowledged', requires: {} },
  { action: 'assign', actor: 'operator', from: ['open', 'acknowledged', 'silenced'], to: 'unchanged', requires: { assignee: true } },
  { action: 'silence', actor: 'operator', from: ['open', 'acknowledged', 'silenced'], to: 'silenced', requires: { minutes: true, reason: true } },
  // 结案允许从任意状态出发：已结案事故再次 close 只更新解决方案。
  { action: 'close', actor: 'operator', from: '*', to: 'resolved', requires: { reason: true } },
  { action: 'reopen', actor: 'operator', from: ['resolved'], to: 'open', requires: {} },
  { action: 'note', actor: 'operator', from: '*', to: 'unchanged', requires: { reason: true } },
  { action: 'auto_resolve', actor: 'system', from: ['open', 'acknowledged', 'silenced'], to: 'resolved', requires: {} },
  { action: 'recycle', actor: 'system', from: ['open'], to: 'resolved', requires: {} },
  { action: 'recur', actor: 'system', from: ['resolved'], to: 'open', requires: {} },
  { action: 'escalate', actor: 'system', from: ['open'], to: 'unchanged', requires: {} },
];

export const INCIDENT_STATUS_LABELS: Readonly<Record<IncidentStatus, string>> = {
  open: '待认领',
  acknowledged: '已确认',
  silenced: '已静默',
  resolved: '已关闭',
};

export const INCIDENT_ACTION_LABELS: Readonly<Record<IncidentAction, string>> = {
  acknowledge: '确认事故',
  assign: '保存负责人',
  silence: '静默告警',
  close: '结案',
  reopen: '重新打开',
  note: '备注',
  auto_resolve: '自动恢复',
  recycle: '隔日回收',
  recur: '再次触发',
  escalate: '值班升级',
};

export interface IncidentLifecycleStatus {
  status: IncidentStatus;
  label: string;
}

export interface IncidentLifecycleAction {
  action: IncidentAction;
  label: string;
}

export interface IncidentLifecycleTransition {
  action: IncidentAction;
  actor: IncidentActionActor;
  from: IncidentStatus[] | '*';
  to: IncidentStatus | 'unchanged';
  requires: IncidentTransitionRequirement;
}

export interface IncidentLifecycleDefinition {
  statuses: IncidentLifecycleStatus[];
  actions: IncidentLifecycleAction[];
  transitions: IncidentLifecycleTransition[];
}

export function isOperatorIncidentAction(value: unknown): value is IncidentOperatorAction {
  return (INCIDENT_OPERATOR_ACTIONS as readonly string[]).includes(String(value));
}

/** 动作在给定状态下成立时返回对应的转移表条目，否则返回 null。 */
export function resolveIncidentTransition(action: IncidentAction, status: string): IncidentTransition | null {
  return INCIDENT_TRANSITIONS.find(
    (transition) => transition.action === action && (transition.from === '*' || transition.from.includes(status as IncidentStatus)),
  ) ?? null;
}

export function canIncidentTransition(action: IncidentAction, status: string): boolean {
  return resolveIncidentTransition(action, status) !== null;
}

/** 给定状态下可执行的人工动作，按转移表的声明顺序。 */
export function incidentActionsFor(status: string): IncidentOperatorAction[] {
  return INCIDENT_OPERATOR_ACTIONS.filter((action) => canIncidentTransition(action, status));
}

/** 动作成立时返回执行后的状态（'unchanged' 折算为当前状态），否则返回 null。 */
export function incidentStatusAfter(action: IncidentAction, status: string): string | null {
  const transition = resolveIncidentTransition(action, status);
  if (!transition) return null;
  return transition.to === 'unchanged' ? status : transition.to;
}

/** 动作与当前状态的组合不在转移表内。message 即回给客户端的错误码。 */
export class IncidentTransitionError extends Error {
  readonly code = 'invalid_incident_transition';
  constructor(readonly action: string, readonly status: string) {
    super('invalid_incident_transition');
    this.name = 'IncidentTransitionError';
  }
}

/** 供接口与工作台读取的定义：每次返回新的普通对象，可直接 JSON 序列化。 */
export function incidentLifecycleDefinition(): IncidentLifecycleDefinition {
  return {
    statuses: INCIDENT_STATUSES.map((status) => ({ status, label: INCIDENT_STATUS_LABELS[status] })),
    actions: ([...INCIDENT_OPERATOR_ACTIONS, ...INCIDENT_SYSTEM_ACTIONS]).map((action) => ({
      action,
      label: INCIDENT_ACTION_LABELS[action],
    })),
    transitions: INCIDENT_TRANSITIONS.map((transition) => ({
      action: transition.action,
      actor: transition.actor,
      from: transition.from === '*' ? '*' : [...transition.from],
      to: transition.to,
      requires: { ...transition.requires },
    })),
  };
}
