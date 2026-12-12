/**
 * 事故生命周期的对照证明（真实 PostgreSQL）：用夹具事故逐一驱动真实的 updateOpsIncident，
 * 「每个处置动作 × 每个状态」的落库结果必须等于转移表的声明，不成立的组合以类型化错误拒绝；
 * 随后在真实库上核对处置留痕链与隔日回收的系统留痕。
 *
 * 留痕表只追加、不可删除，所以本测试的留痕行会留在库里（流名带随机运行号，互不干扰），
 * 也不整表清理：并行的留痕链集成测试会自行重建并在收尾时删除该表。
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  configureOpsObservabilityPoolForTest,
  ensureIncidentOperationsSchema,
  getOpsIncidentTrail,
  recycleStaleIncidents,
  updateOpsIncident,
} from './observability-store.js';
import type { OpsObservabilityPool as Pool } from './ops-observability-pool.js';
import { ensureLoopTrailSchema, resetLoopTrailSchemaForTest, verifyLoopTrail } from './loop-trail-store.js';
import {
  INCIDENT_OPERATOR_ACTIONS,
  INCIDENT_STATUSES,
  IncidentTransitionError,
  incidentStatusAfter,
  resolveIncidentTransition,
  type IncidentOperatorAction,
} from './incident-lifecycle.js';

const databaseUrl = String(process.env.DOBS_TEST_DATABASE_URL ?? '').trim();
const OPENED_AT = '2026-12-12T01:00:00.000Z';
const INPUTS: Record<IncidentOperatorAction, { assignee?: string; assigneeId?: string; minutes?: number; reason?: string }> = {
  acknowledge: {},
  assign: { assignee: 'oncall-a', assigneeId: 'sso-oncall-a' },
  silence: { minutes: 30, reason: '人工静默观察' },
  close: { reason: '已扩容磁盘并验证写入恢复' },
  reopen: {},
  note: { reason: '检查后继续观察' },
};

test('真实 PostgreSQL：每个处置动作 × 每个状态的落库结果等于转移表声明，不成立的组合以类型化错误拒绝', { skip: !databaseUrl, timeout: 60_000 }, async () => {
  const pg = await import('pg' as string);
  const pool = new pg.default.Pool({ connectionString: databaseUrl, max: 4 }) as unknown as Pool & { end(): Promise<void> };
  const run = randomBytes(4).toString('hex');
  const prefix = `lc-${run}`;
  const tenant = `lcf${run}`;
  const keys: string[] = [];
  const attempt = (action: IncidentOperatorAction, key: string, extra: { tenantScope?: string | null; openedAt?: string } = {}) =>
    updateOpsIncident(key, { action, actor: 'parity-oncall', actorType: 'sso', ...INPUTS[action], ...(extra.openedAt ? { openedAt: extra.openedAt } : {}) }, extra.tenantScope ?? null)
      .then(() => null, (error: unknown) => error);
  const row = async (key: string) => (await pool.query(
    `select status, acknowledged_by, assignee, assignee_id, resolution_note, silence_until, silence_reason, resolved_at
       from public.studio_alert_incidents where alert_key = $1`,
    [key],
  )).rows[0];
  const activity = async (key: string) => (await pool.query(
    `select action, actor, summary, incident_opened_at from public.studio_alert_incident_activity where alert_key = $1 order by id`,
    [key],
  )).rows;
  const seed = async (key: string, status: string, options: { tenantId?: string; objectId?: string | null; stale?: boolean } = {}) => {
    keys.push(key);
    const acknowledged = status === 'acknowledged' || status === 'silenced';
    await pool.query(
      `insert into public.studio_alert_incidents
         (alert_key, title, severity, status, summary, first_seen_at, last_seen_at, resolved_at, acknowledged_at, acknowledged_by,
          object_id, tenant_id, escalation_count)
       values ($1, $1, 'warning', $2, 'lifecycle parity fixture', $3::timestamptz, $3::timestamptz, $4::timestamptz, $5::timestamptz,
               $6, $7, $8, $9)`,
      [
        key, status,
        options.stale ? new Date(Date.now() - 10 * 86_400_000).toISOString() : OPENED_AT,
        status === 'resolved' ? OPENED_AT : null,
        acknowledged ? OPENED_AT : null, acknowledged ? 'earlier-oncall' : null,
        options.objectId ?? null, options.tenantId ?? 'platform', options.stale ? 10 : 0,
      ],
    );
  };

  try {
    configureOpsObservabilityPoolForTest(pool);
    await ensureIncidentOperationsSchema(pool);

    let allowed = 0;
    let rejected = 0;
    for (const action of INCIDENT_OPERATOR_ACTIONS) {
      for (const status of [...INCIDENT_STATUSES, 'legacy-unknown']) {
        const key = `${prefix}-${action}-${status}`;
        await seed(key, status, { objectId: 'service/fixture' });
        const failure = await attempt(action, key);
        const after = await row(key);
        const events = await activity(key);
        const transition = resolveIncidentTransition(action, status);
        if (!transition) {
          assert.ok(failure instanceof IncidentTransitionError, `${action} @ ${status} 应以类型化错误拒绝，实际：${String(failure)}`);
          assert.equal(failure.code, 'invalid_incident_transition');
          assert.equal(failure.action, action);
          assert.equal(failure.status, status);
          assert.equal(after!.status, status, `${action} @ ${status} 被拒绝后状态不变`);
          assert.equal(events.length, 0, `${action} @ ${status} 被拒绝后没有活动记录`);
          rejected += 1;
          continue;
        }
        assert.equal(failure, null, `${action} @ ${status} 应成功，实际：${String(failure)}`);
        assert.equal(after!.status, incidentStatusAfter(action, status), `${action} @ ${status} 的落库状态`);
        assert.deepEqual(events.map((event) => event.action), [action], `${action} @ ${status} 写入一条活动记录`);
        allowed += 1;
      }
    }
    assert.equal(allowed, 20, 'open/acknowledged/silenced 各 5 个、resolved 3 个、未声明状态 2 个');
    assert.equal(rejected, 10, '已结案的 acknowledge/assign/silence/reopen，加未声明状态的同样四个动作');

    // 各动作自身的落库字段与此前一致。
    const closedAgain = await row(`${prefix}-close-resolved`)!;
    assert.equal(closedAgain.resolution_note, INPUTS.close.reason, '已结案事故再次结案只更新解决方案');
    assert.equal(new Date(closedAgain.resolved_at as string).toISOString(), OPENED_AT, '结案时间保留首次恢复时间');
    const reopened = await row(`${prefix}-reopen-resolved`)!;
    assert.equal(reopened.acknowledged_by, null);
    assert.equal(reopened.resolved_at, null);
    const assigned = await row(`${prefix}-assign-open`)!;
    assert.equal(assigned.assignee, 'oncall-a');
    assert.equal(assigned.assignee_id, 'sso-oncall-a');
    const silenced = await row(`${prefix}-silence-open`)!;
    assert.ok(silenced.silence_until, '静默写入到期时间');
    assert.equal(silenced.silence_reason, '人工静默观察');
    assert.equal((await row(`${prefix}-acknowledge-open`))!.acknowledged_by, 'parity-oncall');

    // 带发生时间：只作用于这一次发生，活动记录随更新一并写入；对不上按 not_found 拒绝。
    const occurrence = `${prefix}-occurrence`;
    await seed(occurrence, 'open');
    assert.equal(await attempt('acknowledge', occurrence, { openedAt: OPENED_AT }), null);
    assert.deepEqual((await activity(occurrence)).map((event) => [event.action, event.actor, new Date(event.incident_opened_at as string).toISOString()]), [['acknowledge', 'parity-oncall', OPENED_AT]]);
    await assert.rejects(updateOpsIncident(occurrence, { action: 'note', actor: 'parity-oncall', reason: '过期的 occurrence', openedAt: '2026-12-11T01:00:00.000Z' }, null), /incident_not_found/);
    assert.equal((await row(occurrence))!.status, 'acknowledged');

    // 输入校验的错误码不变，且不改动状态。
    for (const [action, input, message] of [
      ['close', { reason: ' ' }, 'incident_resolution_required'],
      ['note', { reason: 'x' }, 'incident_note_required'],
      ['assign', { assignee: '' }, 'incident_assignee_required'],
      ['silence', { reason: '' }, 'incident_silence_reason_required'],
    ] as const) {
      const key = `${prefix}-invalid-${action}`;
      await seed(key, 'open');
      await assert.rejects(updateOpsIncident(key, { action, actor: 'parity-oncall', minutes: 30, ...INPUTS[action], ...input }, null), (error: unknown) => error instanceof Error && error.message === message, `${action} → ${message}`);
      assert.equal((await row(key))!.status, 'open');
      assert.equal((await activity(key)).length, 0);
    }

    // 租户边界：其他租户视角下既读不到也处置不了，不泄露存在性；本租户视角照常。
    const tenantKey = `t.${tenant}.${prefix}-cross`;
    await seed(tenantKey, 'open', { tenantId: tenant });
    await assert.rejects(updateOpsIncident(tenantKey, { action: 'acknowledge', actor: 'parity-oncall' }, 'other-tenant'), /incident_not_found/);
    assert.equal((await row(tenantKey))!.status, 'open');
    assert.equal(await updateOpsIncident(tenantKey, { action: 'acknowledge', actor: 'parity-oncall' }, tenant).then(() => 'ok', String), 'ok');
    assert.equal((await row(tenantKey))!.status, 'acknowledged');

    // 留痕表可能被并行的留痕链集成测试在收尾时整表删除：失败则按最新表结构重跑一遍。
    let lastFailure: unknown = null;
    for (let round = 1; round <= 3; round += 1) {
      lastFailure = null;
      try {
        await verifyTrails(round);
        break;
      } catch (error) {
        lastFailure = error;
      }
    }
    if (lastFailure) throw lastFailure;
  } finally {
    await pool.query(`delete from public.studio_alert_incident_activity where alert_key = any($1::text[])`, [keys]).catch(() => undefined);
    await pool.query(`delete from public.studio_alert_incident_occurrences where alert_key = any($1::text[])`, [keys]).catch(() => undefined);
    await pool.query(`delete from public.studio_alert_incidents where alert_key = any($1::text[])`, [keys]).catch(() => undefined);
    configureOpsObservabilityPoolForTest(null);
    resetLoopTrailSchemaForTest();
    await pool.end();
  }

  async function verifyTrails(round: number): Promise<void> {
    resetLoopTrailSchemaForTest();
    await ensureLoopTrailSchema(pool);
    const key = `${prefix}-trail-${round}`;
    const rejectedKey = `${prefix}-trail-rejected-${round}`;
    await seed(key, 'open', { objectId: 'service/fixture' });
    await seed(rejectedKey, 'resolved');
    const steps: Array<[IncidentOperatorAction, string]> = [
      ['acknowledge', 'open → acknowledged; 已确认，等待处置或恢复'],
      ['silence', 'acknowledged → silenced; 已静默 30 分钟：人工静默观察'],
      ['close', 'silenced → resolved; 已结案：已扩容磁盘并验证写入恢复'],
      ['reopen', 'resolved → open; 已重新打开事故'],
      ['note', 'open → open; 检查后继续观察'],
    ];
    for (const [action] of steps) assert.equal(await attempt(action, key), null, action);
    assert.ok(await attempt('acknowledge', rejectedKey) instanceof IncidentTransitionError, '已结案事故不可确认');

    const stream = `incident:${key}`;
    const trail = await getOpsIncidentTrail(key, null);
    assert.equal(trail!.stream, stream);
    assert.deepEqual(trail!.records.map((record) => [record.seq, record.action, record.detail]), steps.map(([action, detail], index) => [index + 1, action, detail]));
    assert.deepEqual(trail!.records.map((record) => record.actor), steps.map(() => ({ type: 'sso', ref: 'parity-oncall' })));
    assert.deepEqual(trail!.records[0].subject, { kind: 'incident', key, objectId: 'service/fixture', tenantId: 'platform' });
    assert.deepEqual(trail!.verification, { ok: true, records: steps.length, brokenAt: null, failure: null });
    assert.deepEqual(await verifyLoopTrail(pool, stream), trail!.verification);
    assert.equal((await getOpsIncidentTrail(rejectedKey, null))!.records.length, 0, '被拒绝的处置不留痕');

    const staleKey = `${prefix}-trail-stale-${round}`;
    await seed(staleKey, 'open', { objectId: 'host/fixture', stale: true });
    assert.ok(await recycleStaleIncidents(pool, { minEscalations: 10 }) >= 1);
    assert.equal((await row(staleKey))!.status, 'resolved');
    const recycled = await getOpsIncidentTrail(staleKey, null);
    assert.deepEqual(recycled!.records.map((record) => [record.action, record.actor, record.detail]), [
      ['recycle', { type: 'system', ref: 'system-recycle' }, 'open → resolved; 隔日回收：超 7 天未处理自动结案'],
    ]);
    assert.equal(recycled!.verification.ok, true);

    assert.equal(await getOpsIncidentTrail(`t.${tenant}.${prefix}-cross`, 'other-tenant'), null, '其他租户读不到留痕');
    assert.equal((await getOpsIncidentTrail(`t.${tenant}.${prefix}-cross`, tenant))!.stream, `incident:t.${tenant}.${prefix}-cross`);
  }
});
