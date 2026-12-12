/**
 * 评估器的自动事故转换 → 闭环留痕链。
 *
 * worker 每轮把状态机（opened / escalated / reminder / resolved）、ack 超时升级链与
 * 自定义策略产出的转换投递出去。此前这些自动转换只进进程日志，通知流水表只回答
 * 「发没发出去」，且两者都能直接改写。这里把每条转换按它自己的发生时间追加到
 * `incident:<alert_key>` 流：与同一事故上的人工处置共用一条链；证据快照 35 天后清理，
 * 所以链上留它的内容哈希与计数。
 *
 * 三条约束：
 *  - 一条转换恰好一条记录。通知被抑制（维护窗口 / 影子模式 / 渠道 none / 小时预算）
 *    同样是真实发生的状态变化，照常留痕，投递结果写进 detail，不静默跳过。
 *  - 留痕不拖慢告警。投递阶段只登记（track 不触达数据库），本轮全部投递结束后才写链
 *    （flush）；写链的任何失败只告警，不改投递结果，也不阻断后面的状态落盘。
 *  - 幂等。同一事故流上已有同一动作、同一发生时间的评估器记录时不再追加：同一轮重放、
 *    同一条转换被重复登记，都只留下一条。
 */
import {
  evidenceDigest,
  TRAIL_DETAIL_MAX_CHARS,
  type TrailActor,
  type TrailEvidenceRef,
  type TrailRecord,
  type TrailSubject,
} from './loop-trail-chain.js';
import {
  appendLoopTrail,
  ensureLoopTrailSchema,
  LOOP_TRAIL_TABLE,
  loopTrailStream,
  type LoopTrailAppend,
  type LoopTrailPool,
} from './loop-trail-store.js';
import { sanitizeOpsSummary } from './ops-event-store.js';
import { tenantScopeFromAlertKey } from './observability-store.js';
import { incidentObjectId } from './studio-alert-delivery.js';
import type { AlertTransition } from './studio-alert-state.js';
import type { AlertEvidence } from './studio-alert-evidence-types.js';

/** 自动转换的留痕操作者；人工处置用 sso / token，二者在同一事故流上按时间相接。 */
export const ALERT_TRAIL_ACTOR: TrailActor = Object.freeze({ type: 'system', ref: 'alert-worker' });

/** 投递结果（deliverTransition 的返回形态）；是否送达只影响 detail，不影响是否留痕。 */
export type AlertTransitionDelivery = {
  delivered: boolean;
  channel: string;
  attempts?: number;
  error?: string;
};

/** 与事故落库同源的对象解析：入参告警键，出参 studio_alert_incidents.object_id。 */
export type AlertTrailObjectIdResolver = (alertKey: string) => Promise<string>;

const TRANSITION_ACTIONS: ReadonlySet<string> = new Set<AlertTransition['kind']>([
  'opened', 'escalated', 'reminder', 'resolved',
]);

/**
 * 连续失败到这个次数就不再逐条尝试，本轮剩余转换放弃（告警里列明是哪些）。
 * 留痕排在状态落盘之前：逐条等待超时会拖晚状态保存，甚至让 worker 被运行时限打断。
 */
const MAX_CONSECUTIVE_TRAIL_FAILURES = 2;

/**
 * 本轮落链的时间预算。写链排在状态落盘之前，中心库变慢（每条语句数秒）时，逐条成功但缓慢的
 * 写入同样会拖晚状态保存；超出预算后剩余条目放弃并告警是哪些。
 */
export const DEFAULT_TRAIL_FLUSH_BUDGET_MS = 20_000;

const TRANSITION_COUNT_FIELDS = ['failureStreak', 'durationMinutes', 'successStreak'] as const;

/** 截断到上限，并去掉末位孤立的高位代理（增补平面字符占两个 UTF-16 单元，劈开后不再是合法字符）。 */
function clip(value: string, max: number): string {
  const cut = value.length > max ? value.slice(0, Math.max(0, max)) : value;
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** 投递结果的单行写法：送达为 `delivered(<渠道>)`，未送达为 `<渠道>(<原因>)`。 */
export function alertTransitionDeliveryOutcome(delivery: AlertTransitionDelivery): string {
  const channel = sanitizeOpsSummary(delivery.channel, 40) || 'unknown';
  if (delivery.delivered) return `delivered(${channel})`;
  const reason = clip(sanitizeOpsSummary(delivery.error, 160), 160) || 'not_delivered';
  return `${channel}(${reason})`;
}

/** 证据在链上的指纹：只留哈希与计数，证据本体仍在快照表。 */
export function alertTransitionTrailEvidence(evidence: AlertEvidence): TrailEvidenceRef {
  const groups = Array.isArray(evidence.groups) ? evidence.groups : [];
  const samples = Array.isArray(evidence.samples) ? evidence.samples : [];
  return {
    hash: evidenceDigest(evidence),
    eventCount: Number.isFinite(evidence.eventCount) ? Math.max(0, Math.floor(evidence.eventCount)) : 0,
    sampleCount: samples.length,
    sourceCount: [
      samples.length > 0,
      groups.length > 0,
      Boolean(evidence.metricSnapshot),
      Boolean(evidence.gatewayTraffic),
    ].filter(Boolean).length,
  };
}

/** 事故主体：键原样保留，租户归属由键命名空间推导（t.<tenant>.<check> → tenant，裸键 → platform）。 */
export function alertIncidentTrailSubject(alertKey: string, objectId?: string): TrailSubject {
  return {
    kind: 'incident',
    key: alertKey,
    tenantId: tenantScopeFromAlertKey(alertKey),
    ...(objectId ? { objectId } : {}),
  };
}

/** 留痕摘要：投递结果在前（不受摘要文本影响），其后是转换事实；总长不超过链的上限。 */
export function alertTransitionTrailDetail(
  transition: AlertTransition,
  delivery: AlertTransitionDelivery,
  evidenceStored = false,
): string {
  const facts = [
    `delivery=${alertTransitionDeliveryOutcome(delivery)}`,
    `severity=${sanitizeOpsSummary(transition.severity, 16) || 'unknown'}`,
  ];
  const title = clip(sanitizeOpsSummary(transition.title, 120), 120);
  if (title) facts.push(`title=${title}`);
  // 转换带着证据却没有可回查的快照时如实说明，免得读链的人把「没有哈希」误读成「没有证据」。
  if (!evidenceStored && transition.evidence) facts.push('evidence=snapshot_unavailable');
  for (const field of TRANSITION_COUNT_FIELDS) {
    const value = transition[field];
    if (typeof value === 'number' && Number.isFinite(value)) facts.push(`${field}=${value}`);
  }
  const head = facts.join('; ');
  const budget = Math.max(0, TRAIL_DETAIL_MAX_CHARS - head.length - '; summary='.length);
  const summary = clip(sanitizeOpsSummary(transition.summary, budget), budget);
  return summary ? `${head}; summary=${summary}` : head;
}

type PreparedAlertTransitionTrail = {
  alertKey: string;
  /** 除主体外的完整记录内容；主体里的对象归属要到写链时才能解析。 */
  input: Omit<LoopTrailAppend, 'subject'>;
};

/** 只做形态整理与校验，不触达数据库；证据哈希在此刻计算，之后证据对象再被改动也不影响。 */
function prepareAlertTransitionTrail(
  transition: AlertTransition,
  delivery: AlertTransitionDelivery,
  evidenceStored: boolean,
): PreparedAlertTransitionTrail {
  if (!TRANSITION_ACTIONS.has(transition.kind)) {
    throw new Error(`invalid_alert_transition_kind:${String(transition.kind)}`);
  }
  // 发生时间用转换自己的时间戳，而不是写链的时刻。
  if (!Number.isFinite(Date.parse(transition.at))) throw new Error('invalid_alert_transition_time');
  return {
    alertKey: transition.key,
    input: {
      stream: loopTrailStream('incident', transition.key),
      at: transition.at,
      actor: ALERT_TRAIL_ACTOR,
      action: transition.kind,
      detail: alertTransitionTrailDetail(transition, delivery, evidenceStored),
      ...(evidenceStored && transition.evidence
        ? { evidence: alertTransitionTrailEvidence(transition.evidence) }
        : {}),
    },
  };
}

function sameTransition(left: Pick<LoopTrailAppend, 'stream' | 'action' | 'at'>, right: Pick<LoopTrailAppend, 'stream' | 'action' | 'at'>): boolean {
  return left.stream === right.stream && left.action === right.action && left.at === right.at;
}

/**
 * 这条自动转换是否已经在流上：同一事故流、同一操作者、同一动作、同一发生时刻。
 *
 * 不能只比流尾——重放一轮时流尾往往是同一轮或之后几轮的记录，被重放的那条排在前面。
 * 「流 + 动作 + 时刻」唯一标识一条自动转换（一轮里一条事故至多产出同动作的一条），所以整条流
 * 上查到就算重放；带上操作者是因为人工处置可能用同名动作，幂等只针对评估器自己的转换。
 */
async function findRecordedTransition(
  pool: LoopTrailPool,
  input: Pick<LoopTrailAppend, 'stream' | 'action' | 'at'>,
): Promise<TrailRecord | null> {
  const row = (await pool.query(
    `select record from ${LOOP_TRAIL_TABLE}
      where stream = $1 and action = $2 and occurred_at = $3::timestamptz and actor->>'ref' = $4
      order by seq desc limit 1`,
    [input.stream, input.action, input.at, ALERT_TRAIL_ACTOR.ref],
  )).rows[0];
  const record = row?.record;
  return record && typeof record === 'object' ? (record as unknown as TrailRecord) : null;
}

export type AlertTransitionTrailResult =
  | { status: 'appended'; record: TrailRecord }
  | { status: 'duplicate'; record: TrailRecord }
  | { status: 'failed' };

function describe(error: unknown): string {
  return sanitizeOpsSummary(error, 240) || 'unknown_error';
}

async function writeAlertTransitionTrail(
  pool: LoopTrailPool,
  entry: PreparedAlertTransitionTrail,
  resolveObjectId: AlertTrailObjectIdResolver,
): Promise<AlertTransitionTrailResult> {
  // 先建表再查重：留痕表可能尚不存在（首次部署），否则「表不存在」会被当成写入失败，
  // 而真正会建表的 appendLoopTrail 永远走不到。DDL 幂等，进程内成功一次后不再执行。
  await ensureLoopTrailSchema(pool);
  const recorded = await findRecordedTransition(pool, entry.input);
  if (recorded) return { status: 'duplicate', record: recorded };
  return {
    status: 'appended',
    record: await appendLoopTrail(pool, {
      ...entry.input,
      subject: alertIncidentTrailSubject(entry.alertKey, await resolveObjectId(entry.alertKey)),
    }),
  };
}

/**
 * 对象归属解析不出来时不拖累整条记录：宁缺毋滥地留空对象，其余事实照常入链，并告警。
 * 包装后的解析器永不拒绝。
 */
function forgivingObjectIdResolver(resolveObjectId: AlertTrailObjectIdResolver): AlertTrailObjectIdResolver {
  return async (alertKey) => {
    try {
      return await resolveObjectId(alertKey);
    } catch (error) {
      console.warn('[loop-trail] object target unresolved:', alertKey, describe(error));
      return '';
    }
  };
}

/** 写一条；任何失败都在这里收敛为 failed 并告警，调用方拿到的永远是结果而不是异常。 */
async function writeAlertTransitionTrailSoft(
  pool: LoopTrailPool,
  entry: PreparedAlertTransitionTrail,
  resolveObjectId: AlertTrailObjectIdResolver,
): Promise<AlertTransitionTrailResult> {
  try {
    return await writeAlertTransitionTrail(pool, entry, resolveObjectId);
  } catch (error) {
    console.warn(`[loop-trail] append failed: ${entry.alertKey} ${entry.input.action}@${entry.input.at}: ${describe(error)}`);
    return { status: 'failed' };
  }
}

/** 立即写一条转换的留痕；失败只告警并返回 failed，永不抛出。 */
export async function appendAlertTransitionTrail(
  pool: LoopTrailPool,
  transition: AlertTransition,
  delivery: AlertTransitionDelivery,
  options: { evidenceStored?: boolean; resolveObjectId?: AlertTrailObjectIdResolver } = {},
): Promise<AlertTransitionTrailResult> {
  let entry: PreparedAlertTransitionTrail;
  try {
    entry = prepareAlertTransitionTrail(transition, delivery, options.evidenceStored === true);
  } catch (error) {
    console.warn(`[loop-trail] append failed: ${transition.key} ${transition.kind}: ${describe(error)}`);
    return { status: 'failed' };
  }
  return writeAlertTransitionTrailSoft(
    pool,
    entry,
    forgivingObjectIdResolver(options.resolveObjectId ?? incidentObjectId),
  );
}

export interface AlertTransitionTrailFlushSummary {
  /** 本轮登记过的转换数（含同一轮内重复登记的）。 */
  tracked: number;
  appended: number;
  duplicate: number;
  failed: number;
  /** 没有尝试写入的条数：中心库不可用，或连续失败后放弃。 */
  unrecorded: number;
}

export interface AlertTransitionTrailRecorderOptions {
  resolveObjectId?: AlertTrailObjectIdResolver;
  /** 本轮落链的时间预算（毫秒），下限 1 秒；缺省 {@link DEFAULT_TRAIL_FLUSH_BUDGET_MS}。 */
  maxFlushMs?: number;
  now?: () => number;
}

export interface AlertTransitionTrailRecorder {
  /** 登记一条已投递的转换；只入队，不触达数据库，永不抛出。 */
  track(transition: AlertTransition, delivery: AlertTransitionDelivery, options?: { evidenceStored?: boolean }): void;
  /** 已登记、尚未落链的条数。 */
  readonly pending: number;
  /**
   * 把已登记的转换按登记顺序写入留痕链。永不抛出；一个记录器对应一轮巡检，只应 flush 一次。
   * 传入 null 表示本轮没有中心库：如实告警后放弃，不试探连接。
   */
  flush(pool: LoopTrailPool | null): Promise<AlertTransitionTrailFlushSummary>;
}

function describeBatch(batch: readonly PreparedAlertTransitionTrail[]): string {
  const shown = batch.slice(0, 10).map((entry) => `${entry.alertKey}:${entry.input.action}@${entry.input.at}`);
  return `${shown.join(', ')}${batch.length > shown.length ? ` …(+${batch.length - shown.length})` : ''}`;
}

export function createAlertTransitionTrailRecorder(options: AlertTransitionTrailRecorderOptions = {}): AlertTransitionTrailRecorder {
  const budgetMs = Math.max(1_000, options.maxFlushMs ?? DEFAULT_TRAIL_FLUSH_BUDGET_MS);
  const now = options.now ?? Date.now;
  const entries: PreparedAlertTransitionTrail[] = [];
  const summary: AlertTransitionTrailFlushSummary = { tracked: 0, appended: 0, duplicate: 0, failed: 0, unrecorded: 0 };
  // 对象归属解析失败已在包装器里告警并收敛为空串。
  const resolveObjectId = forgivingObjectIdResolver(options.resolveObjectId ?? incidentObjectId);
  return {
    track(transition, delivery, trackOptions = {}) {
      summary.tracked += 1;
      try {
        const entry = prepareAlertTransitionTrail(transition, delivery, trackOptions.evidenceStored === true);
        // 同一轮里被重复登记的转换只留一条；跨轮的重放由写链时的查重兜住。
        if (entries.some((queued) => sameTransition(queued.input, entry.input))) {
          summary.duplicate += 1;
          return;
        }
        entries.push(entry);
      } catch (error) {
        summary.failed += 1;
        console.warn(`[loop-trail] transition rejected: ${transition.key} ${transition.kind}: ${describe(error)}`);
      }
    },
    get pending() {
      return entries.length;
    },
    async flush(pool) {
      const batch = entries.splice(0);
      if (!batch.length) return { ...summary };
      if (!pool) {
        summary.unrecorded = batch.length;
        console.warn(`[loop-trail] ${batch.length} 条自动转换未能留痕（中心库不可用）：${describeBatch(batch)}`);
        return { ...summary };
      }
      // 同一条事故在一轮里可能有多条转换，对象归属只解析一次。
      const objectIds = new Map<string, Promise<string>>();
      const cachedObjectId = (alertKey: string): Promise<string> => {
        let pending = objectIds.get(alertKey);
        if (!pending) {
          pending = resolveObjectId(alertKey);
          objectIds.set(alertKey, pending);
        }
        return pending;
      };
      const startedAt = now();
      let consecutiveFailures = 0;
      let abandonedFrom = batch.length;
      let budgetExceeded = false;
      for (const [index, entry] of batch.entries()) {
        if (consecutiveFailures >= MAX_CONSECUTIVE_TRAIL_FAILURES) {
          abandonedFrom = index;
          summary.unrecorded = batch.length - index;
          break;
        }
        if (index > 0 && now() - startedAt > budgetMs) {
          abandonedFrom = index;
          summary.unrecorded = batch.length - index;
          budgetExceeded = true;
          break;
        }
        const result = await writeAlertTransitionTrailSoft(pool, entry, cachedObjectId);
        summary[result.status] += 1;
        consecutiveFailures = result.status === 'failed' ? consecutiveFailures + 1 : 0;
      }
      if (budgetExceeded) {
        console.warn(
          `[loop-trail] 落链已用满本轮时间预算 ${budgetMs}ms，其余 ${summary.unrecorded} 条不再尝试（避免拖晚状态落盘）：${describeBatch(batch.slice(abandonedFrom))}`,
        );
      } else if (summary.unrecorded > 0) {
        console.warn(
          `[loop-trail] 连续 ${MAX_CONSECUTIVE_TRAIL_FAILURES} 条写入失败，本轮其余 ${summary.unrecorded} 条不再尝试（避免逐条等待超时）：${describeBatch(batch.slice(abandonedFrom))}`,
        );
      }
      const line = `[loop-trail] appended=${summary.appended} duplicate=${summary.duplicate} failed=${summary.failed} unrecorded=${summary.unrecorded}`;
      if (summary.failed + summary.unrecorded > 0) console.warn(line);
      else console.log(line);
      return { ...summary };
    },
  };
}
