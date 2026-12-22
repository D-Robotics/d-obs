/**
 * 评估器自动事故转换的留痕链接线回归。
 *
 * 单元部分用内存数据库替身直接驱动留痕模块；接线部分沿用采集语句契约测试的做法——从真实的
 * runWorkerCycle 里取出投递循环与落链语句原样执行（只替换网络与对象解析），防止「模块对了、
 * worker 没接上」或「接上了却拖慢 / 打断投递」。
 */
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import {
  alertTransitionDeliveryOutcome,
  alertTransitionTrailDetail,
  alertTransitionTrailEvidence,
  alertIncidentTrailSubject,
  appendAlertTransitionTrail,
  createAlertTransitionTrailRecorder,
  type AlertTransitionDelivery,
} from './alert-transition-trail.js';
import { DEFAULT_ALERT_CONFIG, type AlertConfig } from './alert-config.js';
import { maintenanceSuppression } from './alert-maintenance-windows.js';
import { __testables as registryTestables } from './observability-object-registry.js';
import { configureOpsObservabilityPoolForTest, tenantScopeFromAlertKey } from './observability-store.js';
import {
  deliverTransition,
  recordCheckSnapshots,
  recordIncident,
  recordIncidentSnapshots,
  recordWorkerStatus,
  resolveInactiveIncidentSnapshots,
} from './studio-alert-delivery.js';
import type { AlertEvidence } from './studio-alert-evidence-types.js';
import type { AlertObservation, AlertTransition, AlertWorkerState } from './studio-alert-state.js';
import { deliverAndRecordTransition } from './studio-alert-notification-policy.js';
import { evidenceDigest, TRAIL_DETAIL_MAX_CHARS, verifyTrailChain } from './loop-trail-chain.js';
import { appendLoopTrail, readLoopTrail, resetLoopTrailSchemaForTest } from './loop-trail-store.js';
import { deliverWithAlertEvidenceSnapshot } from './studio-alert-worker.js';

type Row = Record<string, unknown>;

const AT = '2026-12-12T01:00:00.000Z';
const LATER = '2026-12-12T01:30:00.000Z';
const RESOLVED_AT = '2026-12-12T01:45:00.000Z';

const evidence: AlertEvidence = {
  source: 'evaluation',
  capturedAt: AT,
  windowStart: '2026-12-12T00:50:00.000Z',
  windowEnd: AT,
  eventCount: 6,
  runCount: 2,
  totalGroups: 1,
  applicability: 'business',
  groups: [{ accountId: 'sample-user', appVersion: '1.4.6', clientType: 'desktop', module: '设备文件传输', failureCount: 6, runCount: 2 }],
  samples: [{
    eventId: 'event-1', occurredAt: AT, accountId: 'sample-user', appVersion: '1.4.6', clientType: 'desktop',
    module: '设备文件传输', toolName: 'device_file_download_to_local', failureCategory: 'device_state', failureDetail: 'not_a_file',
  }],
  metricSnapshot: {
    title: '工具调用失败数（每 5 分钟）', unit: '次', windowLabel: '近 1 小时', source: 'ops-events',
    points: [{ t: '2026-12-12T00:55:00.000Z', v: 3 }, { t: AT, v: 6 }], threshold: 5, criticalThreshold: 8,
  },
  gatewayTraffic: {
    routes: [{ route: '/v1/chat/completions', total: 10, failed: 2, timeout: 1, empty: 0, brokenStream: 0, firstContentSamples: 8, firstContentP95Ms: 120 }],
    minSamples: 100,
  },
};

const transition = (
  kind: AlertTransition['kind'],
  key: string,
  at = AT,
  extra: Partial<AlertTransition> = {},
): AlertTransition => ({
  kind,
  key: key as AlertTransition['key'],
  title: `标题 ${key}`,
  severity: 'warning',
  summary: `摘要 ${key}`,
  at,
  ...extra,
});

const delivered = (channel = 'feishu'): AlertTransitionDelivery => ({ delivered: true, channel, attempts: 1 });
const suppressed = (error: string): AlertTransitionDelivery => ({ delivered: false, channel: 'suppressed', attempts: 0, error });
const resolveObjectId = async (key: string): Promise<string> => `service/${key}`;

/**
 * 内存版数据库替身：只实现留痕链、证据快照、对象绑定与事故落库用到的语句，未实现的语句直接报错。
 * `timeline` 按发生顺序记下每条语句，测试据此核对「先投递、后落链」。
 * `strictSchema` 模拟首次部署：留痕表的建表语句出现之前，任何触达该表的语句都按「表不存在」报错。
 */
function fakeDb(options: { bindings?: Row[]; timeline?: string[]; strictSchema?: boolean } = {}) {
  const trail: Row[] = [];
  const snapshots: Row[] = [];
  const incidents: Row[] = [];
  const timeline = options.timeline ?? [];
  let trailDown = false;
  let trailCreated = !options.strictSchema;
  const pool = {
    async query(text: string, params: unknown[] = []): Promise<{ rows: Row[]; rowCount?: number | null }> {
      const sql = text.replace(/\s+/g, ' ').trim();
      timeline.push(sql);
      if (sql.includes('studio_alert_loop_trail')) {
        if (trailDown) throw new Error('connection terminated unexpectedly');
        if (sql.startsWith('create table if not exists public.studio_alert_loop_trail')) {
          trailCreated = true;
          return { rows: [] };
        }
        if (!trailCreated) {
          throw Object.assign(new Error('relation "public.studio_alert_loop_trail" does not exist'), { code: '42P01' });
        }
        if (sql.startsWith('create ')) return { rows: [] };
        if (sql.startsWith('select seq, hash')) {
          const last = trail.filter((row) => row.stream === params[0]).at(-1);
          return { rows: last ? [{ seq: last.seq, hash: last.hash }] : [] };
        }
        if (sql.startsWith('select record')) {
          if (sql.includes('action = $2 and occurred_at = $3::timestamptz')) {
            // 留痕模块的查重语句：同一流、同一动作、同一时刻、同一操作者。
            const hit = trail.filter((row) => row.stream === params[0] && row.action === params[1]
              && Date.parse(String(row.occurred_at)) === Date.parse(String(params[2]))
              && (row.actor as { ref?: string }).ref === params[3]).at(-1);
            return { rows: hit ? [{ record: hit.record }] : [] };
          }
          const scoped = trail.filter((row) => row.stream === params[0]);
          const rows = /order by seq desc/.test(sql) ? scoped.slice(-1) : scoped.slice(0, Number(params[1]));
          return { rows: rows.map((row) => ({ record: row.record })) };
        }
        if (sql.startsWith('insert into')) {
          const [stream, seq, tenantId, prevHash, hash, at, action, actor, subject, detail, evidenceJson, record] = params as [
            string, number, string, string, string, string, string, string, string, string | null, string | null, string,
          ];
          if (trail.some((row) => row.stream === stream && row.seq === seq)) {
            throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
          }
          trail.push({
            stream, seq, tenant_id: tenantId, prev_hash: prevHash, hash, occurred_at: at, action,
            actor: JSON.parse(actor), subject: JSON.parse(subject), detail, evidence: evidenceJson, record: JSON.parse(record),
          });
          return { rows: [], rowCount: 1 };
        }
        throw new Error(`unexpected trail sql: ${sql.slice(0, 60)}`);
      }
      if (sql.includes('studio_alert_evidence_snapshots')) {
        if (sql.startsWith('create ')) return { rows: [] };
        if (sql.startsWith('insert into')) {
          const [tenantId, alertKey, occurredAt, evidenceJson] = params as [string, string, string, string];
          if (!snapshots.some((row) => row.alert_key === alertKey && row.occurred_at === occurredAt)) {
            snapshots.push({ tenant_id: tenantId, alert_key: alertKey, occurred_at: occurredAt, evidence: evidenceJson });
          }
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith('delete from')) return { rows: [], rowCount: 0 };
        throw new Error(`unexpected evidence sql: ${sql.slice(0, 60)}`);
      }
      if (sql.includes('studio_obs_object_registry') || sql.includes('studio_obs_object_bindings')) {
        if (sql.startsWith('select rule_key, object_id')) return { rows: options.bindings ?? [] };
        return { rows: [] };
      }
      if (sql.startsWith('insert into public.studio_alert_incidents')) {
        incidents.push({ alert_key: params[0], object_id: params[6], tenant_id: params[7] });
        return { rows: [], rowCount: 1 };
      }
      if (/^(insert into|update) public\.studio_alert_(incidents|notifications|checks|worker_status)\b/.test(sql)) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`unexpected sql: ${sql.slice(0, 80)}`);
    },
    end: async () => {},
  };
  return {
    pool,
    trail,
    snapshots,
    incidents,
    timeline,
    statements: timeline,
    breakTrail: (): void => { trailDown = true; },
  };
}

function captureConsole(t: { mock: { method: (object: object, name: string, implementation?: (...args: never[]) => unknown) => unknown } }) {
  const warnings: string[] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); });
  t.mock.method(console, 'log', () => undefined);
  return warnings;
}

test('一条转换恰好一条留痕：流、动作、发生时间与事故主体取自转换本身，证据哈希对应已落库的快照', async (t) => {
  captureConsole(t);
  resetLoopTrailSchemaForTest();
  const db = fakeDb();
  const recorder = createAlertTransitionTrailRecorder({ resolveObjectId });
  // 走真实的「先存证据快照，再投递」。
  const opened = transition('opened', 'tool-failure-repeat', AT, {
    title: '工具调用连续失败', summary: '2 个 run（6 次失败）', firstSeenAt: AT, failureStreak: 3, evidence,
  });
  const openedDelivery = await deliverWithAlertEvidenceSnapshot(db.pool, opened, async () => delivered());
  recorder.track(opened, openedDelivery, { evidenceStored: Boolean(opened.evidence && !opened.evidenceUnavailable) });
  recorder.track(
    transition('escalated', 'tool-failure-repeat', LATER, { severity: 'critical', title: '工具调用连续失败', summary: '第 1 次升级：通知 15 分钟无人确认。' }),
    delivered(),
  );
  recorder.track(
    transition('resolved', 'tool-failure-repeat', RESOLVED_AT, {
      title: '工具调用连续失败', summary: '事故持续 12 分钟，连续 2 次检查正常', durationMinutes: 12, successStreak: 2,
    }),
    delivered(),
  );
  assert.equal(recorder.pending, 3);
  assert.equal(db.trail.length, 0, '登记阶段不触达留痕库');

  const summary = await recorder.flush(db.pool);
  assert.deepEqual(summary, { tracked: 3, appended: 3, duplicate: 0, failed: 0, unrecorded: 0 });

  const records = await readLoopTrail(db.pool, 'incident:tool-failure-repeat');
  assert.deepEqual(
    records.map((record) => [record.seq, record.action, record.at]),
    [[1, 'opened', AT], [2, 'escalated', LATER], [3, 'resolved', RESOLVED_AT]],
    '发生时间是转换自己的时间戳，而不是写链的时刻',
  );
  assert.equal(verifyTrailChain(records).ok, true, '三条记录首尾相接，可复算');
  assert.equal(records[0].prevHash, '0'.repeat(64));
  for (const record of records) {
    assert.deepEqual(record.actor, { type: 'system', ref: 'alert-worker' });
    assert.deepEqual(record.subject, {
      kind: 'incident', key: 'tool-failure-repeat', tenantId: 'platform', objectId: 'service/tool-failure-repeat',
    });
  }
  assert.ok(db.trail.every((row) => row.tenant_id === 'platform'), '行上的租户列与主体一致');
  assert.equal(
    records[0].detail,
    'delivery=delivered(feishu); severity=warning; title=工具调用连续失败; failureStreak=3; summary=2 个 run（6 次失败）',
  );
  assert.equal(
    records[2].detail,
    'delivery=delivered(feishu); severity=warning; title=工具调用连续失败; durationMinutes=12; successStreak=2; summary=事故持续 12 分钟，连续 2 次检查正常',
  );

  // 证据：哈希对应真正落库的那份快照内容；计数取自同一份证据。
  assert.equal(db.snapshots.length, 1);
  assert.deepEqual(
    [db.snapshots[0].tenant_id, db.snapshots[0].alert_key, db.snapshots[0].occurred_at],
    ['platform', 'tool-failure-repeat', AT],
  );
  assert.equal(records[0].evidence?.hash, evidenceDigest(JSON.parse(String(db.snapshots[0].evidence))));
  assert.deepEqual(records[0].evidence, { hash: evidenceDigest(evidence), eventCount: 6, sampleCount: 1, sourceCount: 4 });
  assert.equal(records[1].evidence, undefined, '升级转换没有证据快照，就不挂哈希');
  assert.equal(records[2].evidence, undefined);
  // 证据指纹的纯计算口径：样本与分组各算一种来源，曲线与网关流量各算一种，都没有就是 0。
  const bare = { ...evidence, samples: [], groups: [], metricSnapshot: undefined, gatewayTraffic: undefined };
  assert.deepEqual(alertTransitionTrailEvidence(bare), { hash: evidenceDigest(bare), eventCount: 6, sampleCount: 0, sourceCount: 0 });
});

test('通知被抑制同样是状态变化：照常留痕，detail 写明投递结果与原因', async (t) => {
  captureConsole(t);
  const db = fakeDb();
  const recorder = createAlertTransitionTrailRecorder({ resolveObjectId });
  const shadowConfig = structuredClone(DEFAULT_ALERT_CONFIG);
  shadowConfig.notification.enabled = true;
  shadowConfig.notification.shadowMode = true;
  shadowConfig.notification.feishuWebhookUrl = 'https://example.test/feishu-hook';
  const unconfiguredConfig = structuredClone(DEFAULT_ALERT_CONFIG);
  unconfiguredConfig.notification.enabled = true;
  unconfiguredConfig.notification.shadowMode = false;
  const channelNoneConfig = structuredClone(DEFAULT_ALERT_CONFIG);
  channelNoneConfig.rules['api-5xx-spike'].notificationChannel = 'none';

  // 真实投递函数在各条抑制分支上的返回，原样交给留痕。
  const cases: Array<[AlertTransition, AlertTransitionDelivery, string]> = [
    [transition('opened', 'nginx-5xx-log'), suppressed('maintenance_window_active_rule'), 'delivery=suppressed(maintenance_window_active_rule)'],
    [transition('opened', 'tool-failure-repeat'), await deliverTransition(transition('opened', 'tool-failure-repeat'), shadowConfig as AlertConfig), 'delivery=shadow(shadow_mode)'],
    [transition('opened', 'central-database'), await deliverTransition(transition('opened', 'central-database'), unconfiguredConfig as AlertConfig), 'delivery=unconfigured(feishuWebhookUrl_not_configured)'],
    [transition('opened', 'api-5xx-spike'), await deliverTransition(transition('opened', 'api-5xx-spike'), channelNoneConfig as AlertConfig), 'delivery=suppressed(rule_notification_disabled)'],
    [transition('opened', 'process-unhandled-error'), { delivered: false, channel: 'feishu', attempts: 3, error: 'http_503_after_3_attempts' }, 'delivery=feishu(http_503_after_3_attempts)'],
  ];
  for (const [item, outcome] of cases) recorder.track(item, outcome);
  const summary = await recorder.flush(db.pool);
  assert.equal(summary.appended, cases.length, '没有一条因为通知被抑制而漏记');

  for (const [item, outcome, expected] of cases) {
    const [record] = await readLoopTrail(db.pool, `incident:${item.key}`);
    assert.ok(record, `${item.key} 必须留痕`);
    assert.equal(record.action, 'opened');
    assert.equal(record.at, AT);
    assert.ok(record.detail?.startsWith(`${expected}; severity=warning`), `detail 应以投递结果开头：${record.detail}`);
    assert.ok(record.detail?.endsWith(`summary=${item.summary}`), `摘要要保留：${record.detail}`);
    assert.equal(record.evidence, undefined, '没有证据快照的转换不挂哈希');
    assert.equal(alertTransitionDeliveryOutcome(outcome), expected.slice('delivery='.length));
  }
  assert.equal(alertTransitionDeliveryOutcome(delivered('wecom')), 'delivered(wecom)');
  assert.equal(db.trail.length, cases.length, '一条转换一条记录，不同事故各占一条流');
});

test('detail 不超过链的上限：摘要让出额度，投递结果始终完整；快照没存下来时如实说明', () => {
  const longSummary = '失败'.repeat(900);
  const detail = alertTransitionTrailDetail(
    transition('opened', 'api-5xx-spike', AT, { summary: longSummary, evidence }),
    suppressed('maintenance_window_active_global'),
    false,
  );
  assert.ok(detail.length <= TRAIL_DETAIL_MAX_CHARS, `长度 ${detail.length}`);
  assert.ok(detail.startsWith('delivery=suppressed(maintenance_window_active_global); severity=warning; title=标题 api-5xx-spike; evidence=snapshot_unavailable; summary=失败失败'));
  // 控制字符与换行被压平成单行，凭据形态的内容被脱敏。
  const hostile = alertTransitionTrailDetail(
    transition('reminder', 'api-5xx-spike', AT, { summary: '第一行\n第二行\ttoken=sk-abcdef0123456789 结束' }),
    delivered(),
    true,
  );
  assert.ok(!/[\n\t]/.test(hostile));
  assert.ok(!hostile.includes('abcdef0123456789'), hostile);
  assert.ok(hostile.endsWith('结束'));
  // 增补平面字符（Emoji）不会被截成半个代理对：标题长度取奇偶各一，截断点落在代理对内外的两种情况都覆盖。
  for (const title of ['x', 'xy']) {
    const emoji = alertTransitionTrailDetail(transition('opened', title, AT, { title, summary: '🚨'.repeat(700) }), delivered(), true);
    assert.ok(emoji.length <= TRAIL_DETAIL_MAX_CHARS);
    assert.ok(emoji.endsWith('🚨'), `结尾必须是完整的 Emoji：${JSON.stringify(emoji.slice(-4))}`);
    assert.equal(emoji.includes('\ufffd'), false, '没有替换字符');
  }
});

test('同一转换重放不重复追加：流上已有同一动作且同一时刻的评估器记录则跳过，新一轮的转换照常追加', async (t) => {
  captureConsole(t);
  const db = fakeDb();
  const opened = transition('opened', 'tool-failure-repeat');
  const first = await appendAlertTransitionTrail(db.pool, opened, delivered(), { resolveObjectId });
  assert.equal(first.status, 'appended');
  assert.equal(first.status === 'appended' && first.record.seq, 1);

  // 同一轮重放（换了对象、换了时间写法但同一时刻）：流上已有，跳过。
  const replay = await appendAlertTransitionTrail(db.pool, { ...opened }, delivered(), { resolveObjectId });
  assert.equal(replay.status, 'duplicate');
  assert.equal(replay.status === 'duplicate' && replay.record.hash, first.status === 'appended' && first.record.hash, '返回的是流上那条既有记录');
  const replayEquivalentTime = await appendAlertTransitionTrail(
    db.pool,
    { ...opened, at: '2026-12-12T01:00:00Z' },
    delivered(),
    { resolveObjectId },
  );
  assert.equal(replayEquivalentTime.status, 'duplicate');

  // 同一事故的下一条转换（不同时刻 / 不同动作）是新事实，照常追加。
  const reminder = await appendAlertTransitionTrail(db.pool, transition('reminder', 'tool-failure-repeat', LATER), delivered(), { resolveObjectId });
  assert.equal(reminder.status, 'appended');
  assert.equal(reminder.status === 'appended' && reminder.record.seq, 2);
  assert.equal(reminder.status === 'appended' && reminder.record.prevHash, first.status === 'appended' && first.record.hash);
  // 流尾已不是那条 opened：同一时刻的 resolved 仍是新记录（动作不同）。
  const sameMomentResolved = await appendAlertTransitionTrail(
    db.pool,
    transition('resolved', 'tool-failure-repeat', LATER),
    delivered(),
    { resolveObjectId },
  );
  assert.equal(sameMomentResolved.status, 'appended');

  // 整轮重放：流尾已经推进到 resolved，前面两条照样被认出来，不再追加第二次。
  for (const replayed of [opened, transition('reminder', 'tool-failure-repeat', LATER), transition('resolved', 'tool-failure-repeat', LATER)]) {
    assert.equal((await appendAlertTransitionTrail(db.pool, replayed, delivered(), { resolveObjectId })).status, 'duplicate', `${replayed.kind}@${replayed.at}`);
  }

  // 查重只认评估器自己的记录：同一时刻、同一动作的人工处置不算重放，评估器的自动关闭照常入链。
  await appendLoopTrail(db.pool, {
    stream: 'incident:api-5xx-spike',
    at: RESOLVED_AT,
    actor: { type: 'sso', ref: 'operator-7' },
    action: 'resolved',
    subject: { kind: 'incident', key: 'api-5xx-spike', tenantId: 'platform' },
    detail: 'operator closed',
  });
  const workerResolved = await appendAlertTransitionTrail(
    db.pool,
    transition('resolved', 'api-5xx-spike', RESOLVED_AT),
    delivered(),
    { resolveObjectId },
  );
  assert.equal(workerResolved.status, 'appended');
  assert.equal(workerResolved.status === 'appended' && workerResolved.record.actor.type, 'system');

  // 同一轮内被重复登记两次：只入队一次。
  const recorder = createAlertTransitionTrailRecorder({ resolveObjectId });
  const escalated = transition('escalated', 'tool-failure-repeat', RESOLVED_AT);
  recorder.track(escalated, delivered());
  recorder.track(escalated, delivered());
  assert.equal(recorder.pending, 1);
  assert.deepEqual(await recorder.flush(db.pool), { tracked: 2, appended: 1, duplicate: 1, failed: 0, unrecorded: 0 });

  const records = await readLoopTrail(db.pool, 'incident:tool-failure-repeat');
  assert.deepEqual(records.map((record) => [record.action, record.at]), [
    ['opened', AT], ['reminder', LATER], ['resolved', LATER], ['escalated', RESOLVED_AT],
  ]);
  assert.equal(verifyTrailChain(records).ok, true);
  // 重放之后 again flush 不会再写：记录器一轮只落链一次。
  assert.deepEqual(await recorder.flush(db.pool), { tracked: 2, appended: 1, duplicate: 1, failed: 0, unrecorded: 0 });
  assert.equal((await readLoopTrail(db.pool, 'incident:tool-failure-repeat')).length, 4);
});

test('首次部署（留痕表尚不存在）：先建表再查重，照常入链，而不是把「表不存在」当成写入失败', async (t) => {
  const warnings = captureConsole(t);
  resetLoopTrailSchemaForTest();
  const db = fakeDb({ strictSchema: true });
  const recorder = createAlertTransitionTrailRecorder({ resolveObjectId });
  recorder.track(transition('opened', 'tool-failure-repeat', AT, { evidence }), delivered());
  recorder.track(transition('opened', 'nginx-5xx-log'), delivered());
  assert.deepEqual(await recorder.flush(db.pool), { tracked: 2, appended: 2, duplicate: 0, failed: 0, unrecorded: 0 });
  const trailStatements = db.timeline.filter((sql) => sql.includes('studio_alert_loop_trail'));
  assert.ok(trailStatements[0].startsWith('create table if not exists public.studio_alert_loop_trail'), `第一条触达留痕表的语句必须是建表：${trailStatements[0]}`);
  assert.equal(warnings.length, 0, warnings.join('\n'));
  assert.equal((await readLoopTrail(db.pool, 'incident:tool-failure-repeat')).length, 1);
});

test('留痕库抛错只告警：写链不抛出、投递结果原样不动，连续失败后放弃本轮其余条目', async (t) => {
  const warnings = captureConsole(t);
  const db = fakeDb();
  db.breakTrail();
  const outcomes = [delivered(), suppressed('maintenance_window_active_rule'), delivered('wecom'), { delivered: false, channel: 'feishu', attempts: 3, error: 'http_503_after_3_attempts' }];
  const snapshot = JSON.stringify(outcomes);
  const recorder = createAlertTransitionTrailRecorder({ resolveObjectId });
  const keys = ['tool-failure-repeat', 'nginx-5xx-log', 'api-5xx-spike', 'postgres-error-log'];
  keys.forEach((key, index) => recorder.track(transition('opened', key), outcomes[index]));
  const summary = await recorder.flush(db.pool);
  assert.deepEqual(summary, { tracked: 4, appended: 0, duplicate: 0, failed: 2, unrecorded: 2 });
  assert.equal(JSON.stringify(outcomes), snapshot, '投递结果对象没有被留痕改动');
  assert.equal(db.trail.length, 0);
  const lines = warnings.filter((line) => line.startsWith('[loop-trail]'));
  assert.equal(lines.filter((line) => line.startsWith('[loop-trail] append failed:')).length, 2, lines.join('\n'));
  assert.ok(lines.some((line) => line.startsWith('[loop-trail] 连续 2 条写入失败') && line.includes('其余 2 条不再尝试') && line.includes('api-5xx-spike:opened') && line.includes('postgres-error-log:opened')), lines.join('\n'));
  assert.ok(lines.includes('[loop-trail] appended=0 duplicate=0 failed=2 unrecorded=2'), lines.join('\n'));

  // 对象归属解析失败：记录照常入链，只是不带对象，并告警。
  const healthy = fakeDb();
  const stubborn = createAlertTransitionTrailRecorder({ resolveObjectId: async () => { throw new Error('bindings unavailable'); } });
  stubborn.track(transition('opened', 'tool-failure-repeat'), delivered());
  assert.deepEqual(await stubborn.flush(healthy.pool), { tracked: 1, appended: 1, duplicate: 0, failed: 0, unrecorded: 0 });
  const [record] = await readLoopTrail(healthy.pool, 'incident:tool-failure-repeat');
  assert.deepEqual(record.subject, { kind: 'incident', key: 'tool-failure-repeat', tenantId: 'platform' });
  assert.ok(warnings.some((line) => line === '[loop-trail] object target unresolved: tool-failure-repeat bindings unavailable'), lines.join('\n'));

  // 没有中心库（本轮没有连接池）：如实告警后放弃，不试探连接。
  const offline = createAlertTransitionTrailRecorder({ resolveObjectId });
  offline.track(transition('opened', 'tool-failure-repeat'), delivered());
  offline.track(transition('opened', 'nginx-5xx-log'), delivered());
  assert.deepEqual(await offline.flush(null), { tracked: 2, appended: 0, duplicate: 0, failed: 0, unrecorded: 2 });
  assert.ok(warnings.some((line) => line.startsWith('[loop-trail] 2 条自动转换未能留痕（中心库不可用）：tool-failure-repeat:opened@')), warnings.join('\n'));

  // 形态不合法的转换（键含空白）进不了链，但也只是告警。
  const invalid = createAlertTransitionTrailRecorder({ resolveObjectId });
  invalid.track(transition('opened', 'bad key'), delivered());
  assert.equal(invalid.pending, 0);
  assert.deepEqual(await invalid.flush(healthy.pool), { tracked: 1, appended: 0, duplicate: 0, failed: 1, unrecorded: 0 });
  assert.equal(healthy.trail.length, 1);
  assert.ok(warnings.some((line) => line.startsWith('[loop-trail] transition rejected: bad key opened: invalid_loop_trail_stream')), warnings.join('\n'));
});

test('例行落库不是事故转换：检查快照、事故快照、对账关闭、worker 状态与事故落库都不碰留痕链', async () => {
  const db = fakeDb();
  configureOpsObservabilityPoolForTest(db.pool);
  try {
    const observation: AlertObservation = {
      key: 'tool-failure-repeat', title: '工具调用连续失败', severity: 'warning', unhealthy: true,
      summary: '2 个 run（6 次失败）', evidence,
    };
    const state: AlertWorkerState = {
      version: 1,
      keys: {
        'tool-failure-repeat': { active: true, notified: false, failureStreak: 3, successStreak: 0, firstSeenAt: AT },
        'api-5xx-spike': { active: false, notified: true, failureStreak: 0, successStreak: 3 },
      },
    };
    await recordCheckSnapshots(db.pool, [observation], state, AT);
    await recordIncidentSnapshots(db.pool, [observation], state, AT);
    await resolveInactiveIncidentSnapshots(
      db.pool,
      [{ ...observation, key: 'api-5xx-spike' as AlertObservation['key'], unhealthy: false }],
      state,
      AT,
    );
    await recordWorkerStatus(db.pool, DEFAULT_ALERT_CONFIG, AT, 2, 1);
    // 事故落库（upsert / 自动关闭）记录的是事故当前状态，不是「发生了一次转换」这个事实。
    await recordIncident(db.pool, transition('opened', 'tool-failure-repeat'), true);
    await recordIncident(db.pool, transition('resolved', 'api-5xx-spike', LATER), true);
    assert.equal(db.incidents.length, 2, '事故落库语句确实执行了（每轮事故快照一条 + 转换带来的一条）');
    assert.ok(db.statements.some((sql) => sql.startsWith('update public.studio_alert_incidents')));
    assert.ok(db.statements.some((sql) => sql.startsWith('insert into public.studio_alert_worker_status')));
  } finally {
    configureOpsObservabilityPoolForTest(null);
    registryTestables.resetRegistrySchemaForTest();
  }
  assert.equal(db.trail.length, 0);
  assert.equal(db.statements.filter((sql) => sql.includes('studio_alert_loop_trail')).length, 0, '没有任何语句触达留痕表');
});

test('事故主体与事故落库同源：自定义绑定优先、host/self 解析为本机，租户命名空间键归属该租户', async (t) => {
  captureConsole(t);
  registryTestables.resetRegistrySchemaForTest();
  const db = fakeDb({ bindings: [{ rule_key: 'tool-failure-repeat', object_id: 'gateway/model-3100-3101' }] });
  configureOpsObservabilityPoolForTest(db.pool);
  try {
    // 不注入解析器：走留痕模块的默认解析，也就是事故落库用的那一个。
    const recorder = createAlertTransitionTrailRecorder();
    const keys = ['disk-space', 'tool-failure-repeat', 't.team.disk-space', 'api-5xx-spike'];
    for (const key of keys) recorder.track(transition('opened', key), delivered());
    assert.deepEqual(await recorder.flush(db.pool), { tracked: 4, appended: 4, duplicate: 0, failed: 0, unrecorded: 0 });
    for (const key of keys) await recordIncident(db.pool, transition('opened', key), true);

    const subjects = new Map<string, unknown>();
    for (const key of keys) subjects.set(key, (await readLoopTrail(db.pool, `incident:${key}`))[0].subject);
    assert.deepEqual(subjects.get('disk-space'), { kind: 'incident', key: 'disk-space', tenantId: 'platform', objectId: `host/${hostname()}` });
    assert.deepEqual(subjects.get('tool-failure-repeat'), { kind: 'incident', key: 'tool-failure-repeat', tenantId: 'platform', objectId: 'gateway/model-3100-3101' }, '自定义绑定优先于代码默认映射');
    assert.deepEqual(subjects.get('t.team.disk-space'), { kind: 'incident', key: 't.team.disk-space', tenantId: 'team', objectId: `host/${hostname()}@team` });
    assert.deepEqual(alertIncidentTrailSubject('api-5xx-spike', 'service/rdkstudio-web'), { kind: 'incident', key: 'api-5xx-spike', tenantId: 'platform', objectId: 'service/rdkstudio-web' });
    assert.deepEqual(alertIncidentTrailSubject('t.Team.disk-space', 'host/x@Team').tenantId, 'platform', '不合法的租户 id 不被当成租户归属');
    assert.equal(tenantScopeFromAlertKey('t.team.disk-space'), 'team');
    // 同一条事故：留痕主体 = studio_alert_incidents 行上的 object_id / tenant_id。
    for (const row of db.incidents) {
      const subject = subjects.get(String(row.alert_key)) as { objectId?: string; tenantId?: string };
      assert.equal(subject.objectId, row.object_id, `${String(row.alert_key)} 的对象归属`);
      assert.equal(subject.tenantId, row.tenant_id, `${String(row.alert_key)} 的租户归属`);
    }
    assert.equal(db.incidents.length, keys.length);
    assert.ok(db.trail.every((row) => row.tenant_id === (row.subject as { tenantId?: string }).tenantId));
  } finally {
    configureOpsObservabilityPoolForTest(null);
    registryTestables.resetRegistrySchemaForTest();
  }
});

// ---------------------------------------------------------------------------
// worker 接线：执行真实的投递循环与落链语句
// ---------------------------------------------------------------------------

const workerUrl = new URL('./studio-alert-worker.ts', import.meta.url);
const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function workerTrailWiring() {
  const source = await readFile(workerUrl, 'utf8');
  const tree = ts.createSourceFile('studio-alert-worker.ts', source, ts.ScriptTarget.Latest, true);
  const cycle = tree.statements.find((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'runWorkerCycle');
  assert(cycle?.body, 'worker cycle must exist');
  const statements = cycle.body.statements;
  const indexOf = (predicate: (node: ts.Statement) => boolean): number => statements.findIndex(predicate);
  const deliveryLoop = indexOf((node) => ts.isForOfStatement(node) && node.expression.getText(tree) === 'allTransitions');
  const strategyPass = indexOf((node) => ts.isIfStatement(node)
    && node.expression.getText(tree) === "p && String(process.env.RDK_PROMETHEUS_QUERY_URL ?? '').trim()");
  const flush = indexOf((node) => ts.isExpressionStatement(node) && node.getText(tree).startsWith('await transitionTrail.flush(p)'));
  const autoRemediation = indexOf((node) => ts.isIfStatement(node) && node.expression.getText(tree) === 'p && config.global.autoRemediation');
  const saveState = indexOf((node) => ts.isExpressionStatement(node) && node.getText(tree).startsWith('await saveState(state)'));
  const compile = (...indexes: number[]): string => ts.transpile(
    indexes.map((index) => statements[index].getText(tree)).join('\n'),
    { target: ts.ScriptTarget.ES2022 },
  );
  return { tree, cycle, statements, deliveryLoop, strategyPass, flush, autoRemediation, saveState, compile, source };
}

/** 登记点所在的循环（allTransitions / strategyEntries）：沿父指针找到最近的一层 for…of。 */
function enclosingLoop(tree: ts.SourceFile, node: ts.Node): string | null {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isForOfStatement(current)) return current.expression.getText(tree);
  }
  return null;
}

async function listServerSources(dir: string, out: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await listServerSources(full, out);
    else if (/\.ts$/.test(entry.name) && !/\.test\.ts$|\.d\.ts$|\.spec\./.test(entry.name)) out.push(full);
  }
  return out;
}

test('留痕只有一个落链点：两处登记都在投递循环里，落链排在全部投递之后、自动自愈与状态落盘之前', async () => {
  const wiring = await workerTrailWiring();
  assert.ok(wiring.deliveryLoop >= 0 && wiring.strategyPass >= 0 && wiring.flush >= 0, '投递循环、策略投递与落链语句都必须存在');
  assert.ok(wiring.deliveryLoop < wiring.strategyPass && wiring.strategyPass < wiring.flush, '落链在两段投递之后');
  assert.ok(wiring.flush < wiring.autoRemediation && wiring.autoRemediation < wiring.saveState, '落链早于自动自愈，更早于状态落盘');

  const calls = (name: string): string[] => {
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.getText(wiring.tree) === name) {
        found.push(enclosingLoop(wiring.tree, node) ?? '<top>');
      }
      ts.forEachChild(node, visit);
    };
    visit(wiring.cycle.body!);
    return found.sort();
  };
  assert.deepEqual(calls('transitionTrail.track'), ['allTransitions', 'strategyEntries'], '状态机 / 升级链与自定义策略各登记一次，且只在投递循环里');
  assert.deepEqual(calls('transitionTrail.flush'), ['<top>'], '落链只有一处，且不在任何循环里');
  assert.deepEqual(calls('createAlertTransitionTrailRecorder'), ['<top>']);

  // 仓库里只有 worker 在写「自动转换」的留痕：没有第二条写入路径可以绕过「先投递、后落链」。
  // （纯函数如主体解析可以被别处引用，这里只盯写入入口。）
  const writers: string[] = [];
  for (const file of await listServerSources(serverRoot)) {
    if (file.endsWith(`${path.sep}alert-transition-trail.ts`)) continue;
    const text = await readFile(file, 'utf8');
    if (/\b(createAlertTransitionTrailRecorder|appendAlertTransitionTrail)\(/.test(text)) {
      writers.push(path.relative(serverRoot, file));
    }
  }
  assert.deepEqual(writers, ['monitoring/studio-alert-worker.ts']);
  // 落链不经过任何新的连接池：写入用的是本轮的 p。
  assert.equal((wiring.source.match(/await transitionTrail\.flush\(p\)/g) ?? []).length, 1);
});

/** 同一组转换、同一份配置跑一遍真实的投递循环：可切换留痕库是否可用。 */
async function runWorkerDeliveryLoop(options: { breakTrail?: boolean } = {}) {
  const wiring = await workerTrailWiring();
  assert.ok(wiring.deliveryLoop >= 0 && wiring.flush >= 0);
  const js = wiring.compile(wiring.deliveryLoop, wiring.flush);
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  config.notification.enabled = true;
  config.notification.shadowMode = true;
  config.notification.feishuWebhookUrl = 'https://example.test/feishu-hook';
  const timeline: string[] = [];
  const db = fakeDb({ timeline });
  if (options.breakTrail) db.breakTrail();
  const incidents: Array<[string, boolean]> = [];
  const deliveries: Array<[string, AlertTransitionDelivery]> = [];
  const context = {
    p: db.pool,
    state: { version: 1, keys: {} } as AlertWorkerState,
    config,
    maintenanceKeys: new Set(['nginx-5xx-log']),
    alertNotificationGroups: undefined,
    allTransitions: [
      transition('opened', 'tool-failure-repeat', AT, { title: '工具调用连续失败', summary: '2 个 run（6 次失败）', failureStreak: 3, evidence }),
      transition('opened', 'nginx-5xx-log', AT, { severity: 'critical', title: 'Nginx 5xx 日志异常', summary: '5 分钟内 Nginx 5xx 18 次' }),
      transition('opened', 'synthetic-login', AT),
      transition('opened', 'synthetic-ai-chat', AT),
    ],
    maintenanceSuppression,
    collectAlertMetricSnapshot: async () => null,
    tenantScopeFromAlertKey,
    // 真实的「先存快照再投递」包住真实的投递：维护窗口抑制与通知策略（预算、同轮合并）两条路径
    // 都经过它，所以投递结果在这里读取；deliverTransition 处于影子模式，不出网。
    deliverWithAlertEvidenceSnapshot: (
      ...args: Parameters<typeof deliverWithAlertEvidenceSnapshot>
    ) => deliverWithAlertEvidenceSnapshot(...args).then((result) => {
      deliveries.push([args[1].key, result as AlertTransitionDelivery]);
      timeline.push('deliver');
      return result;
    }),
    deliverAndRecordTransition,
    recordIncident: async (_pool: unknown, item: AlertTransition, wasDelivered: boolean) => {
      incidents.push([item.key, wasDelivered]);
    },
    transitionTrail: createAlertTransitionTrailRecorder({ resolveObjectId }),
    console,
  };
  await vm.runInNewContext(`(async () => { ${js} })()`, context);
  return { db, timeline, incidents, deliveries };
}

test('worker 投递循环：每条转换登记一次，被抑制的也留痕；全部投递完成后才落链，证据哈希对应已存的快照', async (t) => {
  captureConsole(t);
  resetLoopTrailSchemaForTest();
  const { db, timeline, incidents, deliveries } = await runWorkerDeliveryLoop();

  // 投递结果本身不受留痕影响：影子模式发一条、维护窗口抑制一条、同轮拨测合并一条。
  assert.deepEqual(deliveries.map(([key, outcome]) => [key, outcome.channel, outcome.error ?? null]), [
    ['tool-failure-repeat', 'shadow', 'shadow_mode'],
    ['nginx-5xx-log', 'suppressed', 'maintenance_window_active_rule'],
    ['synthetic-login', 'shadow', 'shadow_mode'],
    ['synthetic-ai-chat', 'suppressed', 'related_synthetic_alert_coalesced'],
  ]);
  assert.deepEqual(incidents, [
    ['tool-failure-repeat', false], ['nginx-5xx-log', false], ['synthetic-login', false], ['synthetic-ai-chat', false],
  ]);
  assert.equal(db.statements.filter((sql) => sql.startsWith('insert into public.studio_alert_notifications')).length, 4, '通知流水照常写');

  // 先投递、后落链：第一条触达留痕表的语句排在最后一次投递之后。
  const firstTrailStatement = timeline.findIndex((item) => item.includes('studio_alert_loop_trail'));
  const lastDelivery = timeline.map((item, index) => (item === 'deliver' ? index : -1)).reduce((max, value) => Math.max(max, value), -1);
  assert.ok(lastDelivery >= 0 && firstTrailStatement > lastDelivery, `落链语句（下标 ${firstTrailStatement}）必须在最后一次投递（下标 ${lastDelivery}）之后`);
  assert.ok(timeline.findIndex((item) => item.startsWith('insert into public.studio_alert_evidence_snapshots')) < lastDelivery, '证据快照先于投递落库');

  // 一条转换一条记录；四条流各一条。
  assert.deepEqual(
    db.trail.map((row) => [row.stream, row.action, row.occurred_at, row.tenant_id]),
    [
      ['incident:tool-failure-repeat', 'opened', AT, 'platform'],
      ['incident:nginx-5xx-log', 'opened', AT, 'platform'],
      ['incident:synthetic-login', 'opened', AT, 'platform'],
      ['incident:synthetic-ai-chat', 'opened', AT, 'platform'],
    ],
  );
  const [opened] = await readLoopTrail(db.pool, 'incident:tool-failure-repeat');
  assert.equal(opened.detail, 'delivery=shadow(shadow_mode); severity=warning; title=工具调用连续失败; failureStreak=3; summary=2 个 run（6 次失败）');
  assert.equal(opened.evidence?.hash, evidenceDigest(JSON.parse(String(db.snapshots[0].evidence))));
  assert.deepEqual(opened.subject, { kind: 'incident', key: 'tool-failure-repeat', tenantId: 'platform', objectId: 'service/tool-failure-repeat' });
  assert.match(String((await readLoopTrail(db.pool, 'incident:nginx-5xx-log'))[0].detail), /^delivery=suppressed\(maintenance_window_active_rule\); severity=critical; /);
  assert.match(String((await readLoopTrail(db.pool, 'incident:synthetic-ai-chat'))[0].detail), /^delivery=suppressed\(related_synthetic_alert_coalesced\); /);
  for (const row of db.trail) assert.equal(verifyTrailChain([row.record]).ok, true);
});

test('留痕库抛错时 worker 照常投递：投递结果、事故落库与通知流水与留痕库正常时完全一致，只多出告警', async (t) => {
  const warnings = captureConsole(t);
  const healthy = await runWorkerDeliveryLoop();
  assert.equal(healthy.db.trail.length, 4, '对照组的留痕库可用');

  const broken = await runWorkerDeliveryLoop({ breakTrail: true });
  // 投递结果里有在 vm 沙箱内创建的对象（维护窗口分支），原型跨沙箱不可比，按内容逐字比对。
  assert.equal(JSON.stringify(broken.deliveries), JSON.stringify(healthy.deliveries), '投递结果一字不差');
  assert.deepEqual(broken.incidents, healthy.incidents, '事故落库照常');
  assert.equal(broken.db.statements.filter((sql) => sql.startsWith('insert into public.studio_alert_notifications')).length, 4, '通知流水照常');
  assert.equal(broken.db.snapshots.length, 1, '证据快照与留痕表无关，照常保存');
  assert.equal(broken.db.trail.length, 0);
  // 落链阶段的失败全部收敛为告警：两条写入失败后放弃其余两条，循环与后续语句都没有被抛出打断。
  const trailWarnings = warnings.filter((line) => line.startsWith('[loop-trail]'));
  assert.equal(trailWarnings.filter((line) => line.startsWith('[loop-trail] append failed:')).length, 2, trailWarnings.join('\n'));
  assert.ok(trailWarnings.some((line) => line.includes('其余 2 条不再尝试') && line.includes('synthetic-login:opened@') && line.includes('synthetic-ai-chat:opened@')), trailWarnings.join('\n'));
  assert.ok(trailWarnings.includes('[loop-trail] appended=0 duplicate=0 failed=2 unrecorded=2'), trailWarnings.join('\n'));
  // 每条投递都发生在任何留痕语句之前：留痕库再慢，也排在通知发出之后。
  const firstTrailAttempt = broken.timeline.findIndex((item) => item.includes('studio_alert_loop_trail'));
  assert.equal(broken.timeline.slice(0, firstTrailAttempt).filter((item) => item === 'deliver').length, 4);
});

test('小时通知预算的抑制同样留痕：预算耗尽与高级预留额度都不让转换从链上消失', async (t) => {
  captureConsole(t);
  const wiring = await workerTrailWiring();
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  config.notification.enabled = true;
  config.notification.shadowMode = true;
  config.notification.feishuWebhookUrl = 'https://example.test/feishu-hook';
  // 同一组转换（一条高级首报 + 一条普通首报）跑真实的投递循环，只改本小时已用的通知额度。
  const run = async (history: string[], priorityHistory: string[]) => {
    const db = fakeDb();
    const outcomes: Array<[string, string | undefined]> = [];
    const context = {
      p: db.pool,
      state: { version: 1, notificationHistory: history, priorityNotificationHistory: priorityHistory, keys: {} } as AlertWorkerState,
      config,
      maintenanceKeys: new Set<string>(),
      alertNotificationGroups: undefined,
      allTransitions: [
        transition('opened', 'postgres-error-log', AT, { severity: 'critical' }),
        transition('opened', 'tool-failure-repeat', AT),
      ],
      maintenanceSuppression,
      collectAlertMetricSnapshot: async () => null,
      tenantScopeFromAlertKey,
      deliverWithAlertEvidenceSnapshot,
      deliverAndRecordTransition: (...args: Parameters<typeof deliverAndRecordTransition>) => {
        const result = deliverAndRecordTransition(...args);
        result.then((outcome) => outcomes.push([args[1].key, outcome.error]));
        return result;
      },
      recordIncident: async () => {},
      transitionTrail: createAlertTransitionTrailRecorder({ resolveObjectId }),
      console,
    };
    await vm.runInNewContext(`(async () => { ${wiring.compile(wiring.deliveryLoop, wiring.flush)} })()`, context);
    const details = new Map<string, string>();
    for (const key of ['postgres-error-log', 'tool-failure-repeat']) {
      details.set(key, String((await readLoopTrail(db.pool, `incident:${key}`))[0].detail));
    }
    return { outcomes, details, trail: db.trail };
  };

  // 额度已用满：高级首报也被预算挡下，照常留痕。
  const exhausted = await run(Array(20).fill(AT), Array(5).fill(AT));
  assert.deepEqual(exhausted.outcomes, [
    ['postgres-error-log', 'hourly_notification_budget_exhausted'],
    ['tool-failure-repeat', 'hourly_notification_budget_exhausted'],
  ]);
  assert.match(exhausted.details.get('postgres-error-log')!, /^delivery=suppressed\(hourly_notification_budget_exhausted\); severity=critical; /);
  assert.match(exhausted.details.get('tool-failure-repeat')!, /^delivery=suppressed\(hourly_notification_budget_exhausted\); severity=warning; /);

  // 普通额度用完、高级预留还在：普通首报被预留规则挡下，高级首报照发，两条都在链上。
  const reserved = await run(Array(15).fill(AT), []);
  assert.deepEqual(reserved.outcomes, [
    ['postgres-error-log', 'shadow_mode'],
    ['tool-failure-repeat', 'hourly_notification_priority_reserve'],
  ]);
  assert.match(reserved.details.get('postgres-error-log')!, /^delivery=shadow\(shadow_mode\); severity=critical; /);
  assert.match(reserved.details.get('tool-failure-repeat')!, /^delivery=suppressed\(hourly_notification_priority_reserve\); severity=warning; /);
  assert.equal(reserved.trail.length, 2);
});

test('自定义策略的转换同样入链：租户命名空间键归属租户，策略渠道为 none 的抑制照常留痕', async (t) => {
  captureConsole(t);
  const wiring = await workerTrailWiring();
  assert.ok(wiring.strategyPass >= 0 && wiring.flush >= 0);
  const db = fakeDb();
  const entries = [
    { transition: transition('opened', 't.team.strat-7-ab12cd34', AT), channel: 'none' as const, promql: { query: 'up', threshold: 1 } },
    { transition: transition('opened', 'strat-7-ab12cd34', AT), channel: undefined, promql: { query: 'up', threshold: 1 } },
    { transition: transition('resolved', 't.team.strat-9-00000000', RESOLVED_AT), channel: undefined },
  ];
  const context = {
    p: db.pool,
    state: { version: 1, keys: {} } as AlertWorkerState,
    process: { env: { RDK_PROMETHEUS_QUERY_URL: 'http://prometheus.test' } },
    checkedAt: new Date(AT),
    evaluateStrategies: async () => entries,
    console,
    sanitizeOpsSummary: (value: unknown) => String(value ?? ''),
    maintenanceSuppression,
    maintenanceKeys: new Set<string>(),
    collectAlertMetricSnapshot: async () => null,
    config: DEFAULT_ALERT_CONFIG,
    deliverWithinAlertNotificationBudget: async (_state: unknown, item: AlertTransition) => ({
      delivered: item.kind !== 'resolved', channel: 'feishu', attempts: 1,
    }),
    deliverTransition: async () => assert.fail('deliverTransition 由预算替身接管，不应出网'),
    recordIncident: async () => {},
    transitionTrail: createAlertTransitionTrailRecorder({ resolveObjectId }),
  };
  await vm.runInNewContext(`(async () => { ${wiring.compile(wiring.strategyPass, wiring.flush)} })()`, context);

  const tenant = (await readLoopTrail(db.pool, 'incident:t.team.strat-7-ab12cd34'))[0];
  assert.equal(tenant.action, 'opened');
  assert.equal(tenant.at, AT);
  assert.deepEqual(tenant.subject, { kind: 'incident', key: 't.team.strat-7-ab12cd34', tenantId: 'team', objectId: 'service/t.team.strat-7-ab12cd34' });
  assert.equal(db.trail.find((row) => row.stream === 'incident:t.team.strat-7-ab12cd34')?.tenant_id, 'team', '行上的租户列随主体');
  assert.match(String(tenant.detail), /^delivery=suppressed\(strategy_notification_disabled\); severity=warning; /);
  assert.match(String((await readLoopTrail(db.pool, 'incident:strat-7-ab12cd34'))[0].detail), /^delivery=delivered\(feishu\); /);
  const resolved = (await readLoopTrail(db.pool, 'incident:t.team.strat-9-00000000'))[0];
  assert.deepEqual([resolved.action, resolved.at, resolved.evidence], ['resolved', RESOLVED_AT, undefined]);
  assert.equal(db.trail.length, 3, '一条策略转换一条记录，不多不少');
});

test('落链有时间预算：逐条写得慢但都成功时，超出预算后的条目计入 unrecorded 并告警，不再继续等', async (t) => {
  const warnings = captureConsole(t);
  const db = fakeDb();
  let clock = 0;
  const recorder = createAlertTransitionTrailRecorder({ resolveObjectId, maxFlushMs: 5_000, now: () => clock });
  const keys = ['tool-failure-repeat', 'nginx-5xx-log', 'api-5xx-spike', 'postgres-error-log'];
  keys.forEach((key) => recorder.track(transition('opened', key), delivered()));
  // 每写入一条耗时 3 秒且都成功：第二条写完后已超出 5 秒预算。
  const slowPool = {
    query: async (sql: string, params: unknown[] = []) => {
      const result = await db.pool.query(sql, params);
      if (/^\s*insert into public\.studio_alert_loop_trail/i.test(sql)) clock += 3_000;
      return result;
    },
  };
  assert.deepEqual(await recorder.flush(slowPool), { tracked: 4, appended: 2, duplicate: 0, failed: 0, unrecorded: 2 });
  assert.deepEqual(db.trail.map((row) => (row.subject as { key: string }).key), ['tool-failure-repeat', 'nginx-5xx-log']);
  const lines = warnings.filter((line) => line.startsWith('[loop-trail]'));
  assert.ok(lines.some((line) => line.startsWith('[loop-trail] 落链已用满本轮时间预算 5000ms，其余 2 条不再尝试') && line.includes('api-5xx-spike:opened') && line.includes('postgres-error-log:opened')), lines.join('\n'));
  assert.ok(lines.includes('[loop-trail] appended=2 duplicate=0 failed=0 unrecorded=2'), lines.join('\n'));
});
