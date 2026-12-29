/**
 * 事故处置的单写入路径：转移表在写入前生效，成功后追加哈希链留痕。
 *
 * 用按 SQL 语境分发的内存假池驱动真实的 updateOpsIncident / recycleStaleIncidents：
 * 「动作 × 状态」全部组合逐一对照转移表；留痕失败只告警、不影响处置结果。
 * 与真实 PostgreSQL 的逐组合对照见 incident-lifecycle-pg.integration.test.ts。
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import {
  configureOpsObservabilityPoolForTest,
  getOpsIncidentTrail,
  recycleStaleIncidents,
  updateOpsIncident,
} from './observability-store.js';
import {
  INCIDENT_OPERATOR_ACTIONS,
  INCIDENT_STATUSES,
  IncidentTransitionError,
  canIncidentTransition,
  incidentStatusAfter,
  type IncidentOperatorAction,
} from './incident-lifecycle.js';
import { resetLoopTrailSchemaForTest } from './loop-trail-store.js';
import { sealTrailRecord, verifyTrailChain, type TrailActor, type TrailRecord, type TrailSubject } from './loop-trail-chain.js';

type Fixture = { key: string; status: string; tenantId?: string; objectId?: string | null; recycle?: boolean };
type Result = { rows: Array<Record<string, unknown>>; rowCount?: number | null };
type IncidentRow = Fixture & { status: string; tenant_id: string; object_id: string | null };

const OPENED_AT = '2026-12-12T01:00:00.000Z';
const STATUSES = [...INCIDENT_STATUSES, 'legacy-unknown'];
const INPUTS: Record<IncidentOperatorAction, { assignee?: string; minutes?: number; reason?: string }> = {
  acknowledge: {},
  assign: { assignee: 'oncall-a' },
  silence: { minutes: 30, reason: '人工静默观察' },
  close: { reason: '已扩容磁盘并验证写入恢复' },
  reopen: {},
  note: { reason: '检查后继续观察' },
};

/**
 * 内存版告警域假池：只实现处置路径用到的语句。更新语句沿用生产语义
 * （归属过滤、发生时间锁、acknowledge/silence 对已结案事故不改状态）。
 */
function fakeDb(fixtures: Fixture[]) {
  const incidents: IncidentRow[] = fixtures.map((fixture) => ({
    ...fixture,
    status: fixture.status,
    tenant_id: fixture.tenantId ?? 'platform',
    object_id: fixture.objectId ?? null,
  }));
  const activity: Array<{ key: string; action: string; actor: string; summary: string }> = [];
  const updates: Array<{ key: string; status: string }> = [];
  const trail: TrailRecord[] = [];
  const state = { failTrail: false };
  const tenantOf = (params: unknown[]): string =>
    String(params.find((value) => value === 'platform' || value === 'team-a') ?? 'platform');
  const lockOf = (params: unknown[]): string | null =>
    (params.find((value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) as string | undefined) ?? null;
  const inScope = (key: string, params: unknown[]): IncidentRow | undefined => {
    const lock = lockOf(params);
    return incidents.find(
      (row) => row.key === key && row.tenant_id === tenantOf(params) && (!lock || lock === OPENED_AT),
    );
  };
  const applyUpdate = (sql: string, params: unknown[]): Result => {
    const action = sql.includes('acknowledged_by = $2') ? 'acknowledge'
      : sql.includes('set assignee = $2') ? 'assign'
        : sql.includes('silence_until = now()') ? 'silence'
          : sql.includes('resolution_note = $2') ? 'close' : 'reopen';
    const row = inScope(String(params[0]), params);
    if (!row) return { rows: [], rowCount: 0 };
    if (action === 'close') row.status = 'resolved';
    else if (action === 'reopen') row.status = 'open';
    else if (action !== 'assign' && row.status !== 'resolved') row.status = action === 'silence' ? 'silenced' : 'acknowledged';
    updates.push({ key: row.key, status: row.status });
    return { rows: [{ alert_key: row.key }], rowCount: 1 };
  };
  const pool = {
    async query(text: string, params: unknown[] = []): Promise<Result> {
      const sql = text.replace(/\s+/g, ' ').trim();
      if (/^(create |alter table|do \$upgrade\$|do \$install\$|drop trigger)/.test(sql)) return { rows: [] };
      if (sql.startsWith('select alert_key, object_id from public.studio_alert_incidents where object_id is null')) return { rows: [] };
      if (sql.startsWith('select status, object_id, coalesce(tenant_id')) {
        const row = inScope(String(params[0]), params);
        return { rows: row ? [{ status: row.status, object_id: row.object_id, tenant_id: row.tenant_id }] : [] };
      }
      if (sql.startsWith('with changed as (')) {
        const inner = sql.slice('with changed as ('.length, sql.indexOf(') insert into public.studio_alert_incident_activity'))
          .replace(/returning alert_key, first_seen_at$/, 'returning alert_key');
        const result = applyUpdate(inner, params.slice(0, -4));
        if (result.rowCount) {
          const [, action, actor, summary] = params.slice(-4) as [string, string, string, string];
          activity.push({ key: String(params[0]), action, actor, summary });
        }
        return result;
      }
      if (sql.startsWith('update public.studio_alert_incidents') && sql.includes("set status = 'resolved', resolved_at = now()")) {
        const recycled = incidents.filter((row) => row.status === 'open' && row.recycle);
        for (const row of recycled) row.status = 'resolved';
        return {
          rows: recycled.map((row) => ({ alert_key: row.key, object_id: row.object_id, tenant_id: row.tenant_id })),
          rowCount: recycled.length,
        };
      }
      if (sql.startsWith('update public.studio_alert_incidents')) return applyUpdate(sql, params);
      if (sql.startsWith('select alert_key from public.studio_alert_incidents where resolution_note')) {
        return { rows: incidents.filter((row) => row.status === 'resolved' && row.recycle).map((row) => ({ alert_key: row.key })) };
      }
      if (sql.startsWith('select alert_key from public.studio_alert_incidents where alert_key')) {
        const row = incidents.find((item) => item.key === String(params[0]) && (params[1] === null || item.tenant_id === params[1]));
        return { rows: row ? [{ alert_key: row.key }] : [] };
      }
      if (sql.startsWith('insert into public.studio_alert_incident_activity')) {
        if (sql.includes("select alert_key, 'note'")) {
          const row = inScope(String(params[0]), params);
          if (row) activity.push({ key: row.key, action: 'note', actor: String(params[1]), summary: String(params[2]) });
          return { rows: [], rowCount: row ? 1 : 0 };
        }
        const [key, action, actor, summary] = (params as unknown[]).map(String);
        activity.push(sql.includes("'close', 'system-recycle'")
          ? { key, action: 'close', actor: 'system-recycle', summary: String(params[1]) }
          : { key, action, actor, summary });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('select seq, hash from public.studio_alert_loop_trail')) {
        const last = trail.filter((record) => record.stream === params[0]).at(-1);
        return { rows: last ? [{ seq: last.seq, hash: last.hash }] : [] };
      }
      if (sql.startsWith('select record from public.studio_alert_loop_trail')) {
        return { rows: trail.filter((record) => record.stream === params[0]).map((record) => ({ record })) };
      }
      if (sql.startsWith('insert into public.studio_alert_loop_trail')) {
        if (state.failTrail) throw new Error('loop_trail_unavailable');
        const [stream, seq, , prevHash, , at, action, actor, subject, detail] = params as [string, number, string, string, string, string, string, string, string, string];
        const parsed = { stream, seq, at, actor: JSON.parse(actor) as TrailActor, action, subject: JSON.parse(subject) as TrailSubject, ...(detail ? { detail } : {}) };
        trail.push(sealTrailRecord({ ...parsed, prevHash: prevHash }));
        return { rows: [] };
      }
      throw new Error(`unexpected sql: ${sql.slice(0, 90)}`);
    },
  };
  return {
    pool,
    activity,
    updates,
    trail,
    state,
    incident: (key: string) => incidents.find((row) => row.key === key)!,
  };
}

const warnings: unknown[][] = [];
const originalWarn = console.warn;

beforeEach(() => {
  warnings.length = 0;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  resetLoopTrailSchemaForTest();
});

afterEach(() => {
  console.warn = originalWarn;
  configureOpsObservabilityPoolForTest(null);
  resetLoopTrailSchemaForTest();
});

function act(key: string, action: IncidentOperatorAction, extra: { actor?: string; actorType?: 'sso' | 'token'; tenantScope?: string | null; openedAt?: string } & Partial<typeof INPUTS[IncidentOperatorAction]> = {}) {
  const { tenantScope = null, ...input } = extra;
  return updateOpsIncident(key, { action, actor: input.actor ?? 'oncall-a', actorType: input.actorType ?? 'sso', ...INPUTS[action], ...input }, tenantScope);
}

test('写入前按转移表判定：成立的组合照常写入，不成立的组合以类型化错误拒绝且不落库', async () => {
  const db = fakeDb(STATUSES.flatMap((status) => INCIDENT_OPERATOR_ACTIONS.map((action) => ({ key: `it-${action}-${status}`, status, objectId: 'service/fixture' }))));
  configureOpsObservabilityPoolForTest(db.pool);
  let allowed = 0;
  let rejected = 0;
  for (const action of INCIDENT_OPERATOR_ACTIONS) {
    for (const status of STATUSES) {
      const key = `it-${action}-${status}`;
      if (canIncidentTransition(action, status)) {
        await act(key, action);
        allowed += 1;
        assert.equal(db.incident(key).status, incidentStatusAfter(action, status), `${action} @ ${status}`);
      } else {
        await assert.rejects(act(key, action), (error: unknown) => {
          assert.ok(error instanceof IncidentTransitionError);
          assert.equal(error.code, 'invalid_incident_transition');
          assert.equal(error.message, 'invalid_incident_transition');
          assert.equal(error.action, action);
          assert.equal(error.status, status);
          return true;
        }, `${action} @ ${status}`);
        rejected += 1;
      }
    }
  }
  assert.equal(allowed, 20, 'open/acknowledged/silenced 各 5 个、resolved 3 个、未声明状态 2 个');
  assert.equal(rejected, 10, '已结案的 acknowledge/assign/silence/reopen，加未声明状态的同样四个动作');
  assert.equal(db.updates.length, allowed - 5, '被拒绝的组合没有发出任何更新（备注不改事故行）');
  assert.equal(db.activity.length, allowed, '被拒绝的组合没有写入活动记录');
  assert.equal(db.trail.length, allowed, '被拒绝的组合没有留痕');
});

test('每次成功处置追加一条留痕：流、动作、from → to 与摘要、脱敏后的操作者、主体归属', async () => {
  const fixtures: Fixture[] = STATUSES.flatMap((status) =>
    INCIDENT_OPERATOR_ACTIONS.map((action) => ({ key: `trail-${action}-${status}`, status, objectId: 'service/fixture' })));
  const db = fakeDb(fixtures.concat([
    { key: 't.team-a.no-object', status: 'open', tenantId: 'team-a' },
    { key: 'token-reopen', status: 'resolved' },
  ]));
  configureOpsObservabilityPoolForTest(db.pool);
  for (const action of INCIDENT_OPERATOR_ACTIONS) {
    for (const status of STATUSES.filter((item) => canIncidentTransition(action, item))) {
      const key = `trail-${action}-${status}`;
      await act(key, action);
      const record = db.trail.at(-1)!;
            assert.equal(db.trail.filter((item) => item.stream === `incident:${key}`).length, 1, '一次处置只追加一条');
      assert.equal(record.stream, `incident:${key}`);
      assert.equal(record.action, action);
      assert.equal(record.seq, 1, '每起事故一条独立的流');
      assert.equal(record.prevHash, '0'.repeat(64));
      assert.deepEqual(record.actor, { type: 'sso', ref: 'oncall-a' });
      assert.deepEqual(record.subject, { kind: 'incident', key, objectId: 'service/fixture', tenantId: 'platform' });
      const to = incidentStatusAfter(action, status);
      const summary = action === 'note' ? INPUTS.note.reason : db.activity.at(-1)!.summary;
      assert.equal(record.detail, `${status} → ${to}; ${summary}`);
      assert.equal(db.activity.at(-1)!.action, action, '留痕与活动时间线记录的是同一次处置');
    }
  }
  assert.equal(verifyTrailChain(db.trail.filter((record) => record.stream === 'incident:trail-close-open')).ok, true);
  assert.equal(warnings.length, 0);

  await act('t.team-a.no-object', 'assign', { actor: 'ops@example.com' });
  const tenantRecord = db.trail.at(-1)!;
  assert.equal(tenantRecord.actor.type, 'sso');
  assert.equal(tenantRecord.actor.ref, '[REDACTED]', 'SSO 邮箱不得原样进入留痕');
  assert.deepEqual(tenantRecord.subject, { kind: 'incident', key: 't.team-a.no-object', tenantId: 'team-a' }, '没有对象身份时不写 objectId');

  await act('token-reopen', 'reopen', { actor: 'admin-token', actorType: undefined });
  assert.deepEqual(db.trail.at(-1)!.actor, { type: 'token', ref: 'admin-token' }, '未声明身份类型时按 actor 推断为令牌身份');
});

test('没有任何写入时不留痕：事故不可见、输入不合法、发生时间对不上', async () => {
  const db = fakeDb([{ key: 't.team-a.scoped', status: 'open', tenantId: 'team-a' }, { key: 'plain-open', status: 'open' }, { key: 'plain-resolved', status: 'resolved' }]);
  configureOpsObservabilityPoolForTest(db.pool);
  const expectSilent = async (promise: Promise<unknown>, message: RegExp) => {
    await assert.rejects(promise, message);
    assert.equal(db.updates.length, 0);
    assert.equal(db.activity.length, 0);
    assert.equal(db.trail.length, 0);
  };
  await expectSilent(act('missing-key', 'acknowledge'), /incident_not_found/);
  await expectSilent(act('t.team-a.scoped', 'acknowledge', { tenantScope: 'team-b' }), /incident_not_found/);
  await expectSilent(act('t.team-a.scoped', 'acknowledge', { openedAt: '2026-12-11T01:00:00.000Z' }), /incident_not_found/);
  await expectSilent(act('plain-open', 'close', { reason: ' ' }), /incident_resolution_required/);
  await expectSilent(act('plain-open', 'note', { reason: 'x' }), /incident_note_required/);
  await expectSilent(act('plain-open', 'assign', { assignee: '' }), /incident_assignee_required/);
  await expectSilent(act('plain-open', 'silence', { reason: '' }), /incident_silence_reason_required/);
  // 不合法的输入先于状态判定报错，错误码与此前一致。
  await expectSilent(act('plain-resolved', 'close', { reason: '' }), /incident_resolution_required/);

  await act('plain-resolved', 'reopen', { openedAt: OPENED_AT });
  assert.equal(db.activity.length, 1, '带发生时间时活动记录随更新语句一并写入');
  assert.equal(db.trail.length, 1);
  assert.equal(db.trail[0].detail, 'resolved → open; 已重新打开事故');
});

test('留痕写入失败只告警，不影响处置结果', async () => {
  const db = fakeDb([{ key: 'plain-open', status: 'open' }]);
  configureOpsObservabilityPoolForTest(db.pool);
  db.state.failTrail = true;
  await act('plain-open', 'close');
  assert.equal(db.incident('plain-open').status, 'resolved');
  assert.equal(db.activity.length, 1, '活动时间线照常写入');
  assert.equal(db.trail.length, 0);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][0], '[loop-trail] incident trail append failed:');
  assert.equal(warnings[0][1], 'loop_trail_unavailable');
  db.state.failTrail = false;
  await act('plain-open', 'note');
  assert.equal(db.trail.length, 1, '留痕恢复后后续处置继续留痕');
});

test('结案留痕沿用摘要脱敏并受链的长度上限约束', async () => {
  const db = fakeDb([{ key: 'plain-open', status: 'open' }]);
  configureOpsObservabilityPoolForTest(db.pool);
  await act('plain-open', 'close', { reason: 'x'.repeat(500) });
  const record = db.trail.at(-1)!;
  assert.ok(record.detail!.startsWith('open → resolved; 已结案：'));
  assert.ok(record.detail!.length <= 800);
  assert.equal(record.detail!.length, db.activity.at(-1)!.summary.length + 'open → resolved; '.length);
  await act('plain-open', 'note', { reason: '联系 ops@example.com 处理 token=abc123' });
  assert.equal(db.trail.at(-1)!.detail, 'resolved → resolved; 联系 [REDACTED] 处理 token=[REDACTED]');
});

test('隔日回收为每起自动结案的事故追加系统留痕；留痕失败不影响回收', async () => {
  const db = fakeDb([
    { key: 'stale-warning', status: 'open', objectId: 'host/fixture', recycle: true },
    { key: 't.team-a.stale', status: 'open', tenantId: 'team-a', recycle: true },
    { key: 'still-open', status: 'open' },
  ]);
  configureOpsObservabilityPoolForTest(db.pool);
  assert.equal(await recycleStaleIncidents(db.pool), 2);
  assert.deepEqual(db.trail.map((record) => [record.stream, record.action, record.actor, record.subject, record.detail]), [
    ['incident:stale-warning', 'recycle', { type: 'system', ref: 'system-recycle' }, { kind: 'incident', key: 'stale-warning', objectId: 'host/fixture', tenantId: 'platform' }, 'open → resolved; 隔日回收：超 7 天未处理自动结案'],
    ['incident:t.team-a.stale', 'recycle', { type: 'system', ref: 'system-recycle' }, { kind: 'incident', key: 't.team-a.stale', tenantId: 'team-a' }, 'open → resolved; 隔日回收：超 7 天未处理自动结案'],
  ]);
  assert.equal(db.activity.filter((row) => row.action === 'close' && row.actor === 'system-recycle').length, 2);
  assert.equal(warnings.length, 0);

  db.state.failTrail = true;
  assert.equal(await recycleStaleIncidents(db.pool), 0, '没有新的可回收事故');
  const again = fakeDb([{ key: 'stale-warning-2', status: 'open', recycle: true }]);
  configureOpsObservabilityPoolForTest(again.pool);
  again.state.failTrail = true;
  assert.equal(await recycleStaleIncidents(again.pool, { minAgeDays: 3 }), 1, '留痕失败时回收结果照常返回');
  assert.equal(again.trail.length, 0);
  assert.equal(warnings.length, 1);
  assert.equal(db.incident('still-open').status, 'open');
});

test('处置留痕读取：不可见的事故返回 null；记录与校验结果取自同一次读取', async () => {
  const db = fakeDb([{ key: 't.team-a.visible', status: 'open', tenantId: 'team-a' }, { key: 'plain-open', status: 'open' }]);
  configureOpsObservabilityPoolForTest(db.pool);
  assert.equal(await getOpsIncidentTrail('t.team-a.visible', 'team-b'), null, '跨租户不区分不存在与无权');
  assert.equal(await getOpsIncidentTrail('missing', null), null);
  const empty = await getOpsIncidentTrail('plain-open', null);
  assert.deepEqual(empty, { stream: 'incident:plain-open', records: [], verification: { ok: true, records: 0, brokenAt: null, failure: null } });

  await act('t.team-a.visible', 'acknowledge');
  await act('t.team-a.visible', 'silence');
  const trail = await getOpsIncidentTrail('t.team-a.visible', 'team-a');
  assert.equal(trail!.stream, 'incident:t.team-a.visible');
  assert.deepEqual(trail!.records.map((record) => [record.seq, record.action, record.detail]), [
    [1, 'acknowledge', 'open → acknowledged; 已确认，等待处置或恢复'],
    [2, 'silence', 'acknowledged → silenced; 已静默 30 分钟：人工静默观察'],
  ]);
  assert.deepEqual(trail!.verification, { ok: true, records: 2, brokenAt: null, failure: null });
  await assert.rejects(getOpsIncidentTrail('INVALID KEY', null), /invalid_incident_key/);
});
