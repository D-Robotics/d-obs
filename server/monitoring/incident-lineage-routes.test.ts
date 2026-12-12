/**
 * 事故证据血缘路由回归：鉴权、租户隔离（与事故域其他读面同口径：租户身份恒为本租户、
 * 管理员 ?tenant= 视角、跨租户键按 incident_not_found 拒绝且不读证据）、载荷形状、
 * 对象 / 时间作用域标注、留痕链校验，以及 MCP 工具 get_incident_lineage 的往返。
 *
 * 起真实 HTTP 服务器驱动信号域路由；中心库用按 SQL 语境分发的假池注入。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import express from 'express';
import { configureObservabilityAccess, resetObservabilityAccessAdapter } from './observability-access-adapter.js';
import { configureOpsObservabilityPoolForTest } from './observability-store.js';
import { configureTenantPoolForTest, invalidateTenantTokenCache } from './tenant-store.js';
import { configureTenantMembersPoolForTest } from './tenant-members-store.js';
import { registerSignalsRoutes } from './observability-signals-routes.js';
import { buildIncidentCorrelation } from './incident-correlate.js';
import { lineageRefKey, type LineageRef } from './incident-lineage.js';
import { evidenceDigest, sealTrailRecord, TRAIL_GENESIS, type TrailRecord } from './loop-trail-chain.js';

const ADMIN = 'a'.repeat(64);
const TOKEN_SIM2REAL = 'f'.repeat(64);
const TOKEN_MICRODUCK = 'e'.repeat(64);
const T0 = '2026-12-12T01:00:00.000Z';
const DRILLABLE_AT = '2026-12-12T01:03:00.000Z';
const EMPTY_AT = '2026-12-12T01:10:00.000Z';
const BASE = '/api/ops/observability/incidents/';

type IncidentSeed = { key: string; tenant: string; title: string; object: string };
const SEEDS: IncidentSeed[] = [
  { key: 'tool-failure-repeat', tenant: 'platform', title: '工具调用连续失败', object: 'service/rdkstudio-web' },
  { key: 't.sim2real.disk-full', tenant: 'sim2real', title: '磁盘将满', object: 'host/prod-1@sim2real' },
  { key: 't.microduck.latency', tenant: 'microduck', title: '接口延迟升高', object: 'service/api@microduck' },
];

const drillable = (module: string) => ({
  windowStart: T0, windowEnd: DRILLABLE_AT, capturedAt: DRILLABLE_AT, eventCount: 6, runCount: 2, totalGroups: 1, applicability: 'business',
  groups: [{ accountId: 'account-a', appVersion: '1.4.6', clientType: 'desktop', module, failureCount: 6, runCount: 2 }],
  samples: [{ eventId: `event-${module}`, occurredAt: DRILLABLE_AT, accountId: 'account-a', appVersion: '1.4.6', clientType: 'desktop', module, toolName: 'read_file', failureCategory: 'timeout', failureDetail: null }],
  metricSnapshot: { title: '工具调用失败数（每 5 分钟）', unit: '次', windowLabel: '近 1 小时', source: 'ops-events', points: [{ t: T0, v: 3 }, { t: DRILLABLE_AT, v: 9 }], threshold: 5 },
});
const emptyShell = {
  windowStart: T0, windowEnd: EMPTY_AT, eventCount: 4, runCount: 1, totalGroups: 0, groups: [], samples: [], applicability: 'business',
};
const PLATFORM_EVIDENCE = drillable('agent-tool');
const SIM2REAL_EVIDENCE = drillable('设备文件传输');
const MICRODUCK_EVIDENCE = drillable('microduck-private-module');

/** 平台事故另有一次已归档的发生（重开前）：存储只按开始时间逐次取回，没有清单接口。 */
const ARCHIVED_OPENED = '2026-12-11T22:00:00.000Z';
const ARCHIVED_RESOLVED = '2026-12-11T23:00:00.000Z';
const ARCHIVED_SNAPSHOT_AT = '2026-12-11T22:30:00.000Z';

/** 证据快照表：(tenant, alertKey) → 快照（时间倒序，与 SQL 一致）。 */
const SNAPSHOTS: Record<string, Array<{ at: string; evidence: unknown }>> = {
  'platform/tool-failure-repeat': [
    { at: EMPTY_AT, evidence: emptyShell },
    { at: DRILLABLE_AT, evidence: PLATFORM_EVIDENCE },
    { at: ARCHIVED_SNAPSHOT_AT, evidence: { ...emptyShell, eventCount: 1, runCount: 1 } },
  ],
  'sim2real/t.sim2real.disk-full': [{ at: '2026-12-12T01:05:00.000Z', evidence: SIM2REAL_EVIDENCE }],
  'microduck/t.microduck.latency': [{ at: DRILLABLE_AT, evidence: MICRODUCK_EVIDENCE }],
};

function sealedTrail(stream: string, tenantId: string, key: string, evidenceHash: string): TrailRecord[] {
  const records: TrailRecord[] = [];
  let prevHash = TRAIL_GENESIS;
  ['opened', 'escalated', 'evidence_captured'].forEach((action, index) => {
    const record = sealTrailRecord({
      stream, seq: index + 1, prevHash, at: `2026-12-12T01:0${index * 2}:00.000Z`, actor: { type: 'system', ref: 'alert-worker' }, action,
      subject: { kind: 'incident', key, objectId: 'host/prod-1@sim2real', tenantId },
      ...(action === 'evidence_captured' ? { evidence: { hash: evidenceHash, eventCount: 6 } } : {}),
    });
    records.push(record);
    prevHash = record.hash;
  });
  return records;
}

/** 留痕表：只有 sim2real 的那条流有记录（第 3 条以 evidenceDigest 引用 sim2real 的快照）。 */
const TRAIL: Record<string, { tenantId: string; key: string; records: TrailRecord[] }> = {
  'incident:t.sim2real.disk-full': { tenantId: 'sim2real', key: 't.sim2real.disk-full', records: sealedTrail('incident:t.sim2real.disk-full', 'sim2real', 't.sim2real.disk-full', evidenceDigest(SIM2REAL_EVIDENCE)) },
};

const ENV_KEYS = ['RDK_CREDITS_ADMIN_TOKEN', 'RDK_CHAT_CREDITS_DB_URL'] as const;
let env: Record<string, string | undefined>;
let closes: Array<() => Promise<void>> = [];

beforeEach(() => {
  env = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.RDK_CREDITS_ADMIN_TOKEN = ADMIN;
  process.env.RDK_CHAT_CREDITS_DB_URL = 'postgres://test:test@127.0.0.1:1/none';
  configureObservabilityAccess({
    getSessionSsoUser: (req) => (req.header('x-test-session') === 'member' ? { id: 'member-a' } : null),
    isMultiUserWebDeployment: () => true,
    allowsAnonymousLocalOperator: () => false,
    resolveChatPrincipalAccountId: () => '',
  });
});

afterEach(async () => {
  for (const close of closes.splice(0)) await close();
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  configureOpsObservabilityPoolForTest(null);
  configureTenantPoolForTest(null);
  configureTenantMembersPoolForTest(null);
  invalidateTenantTokenCache();
  resetObservabilityAccessAdapter();
});

type Read = { sql: string; params: unknown[] };

/** faults：让某类查询像真实存储一样抛错，验证降级与错误码。 */
async function serve(
  correlate?: Parameters<typeof registerSignalsRoutes>[1],
  faults: { occurrence?: boolean; evidence?: boolean; trail?: boolean } = {},
) {
  const reads: Read[] = [];
  const privateDetail = 'relation "public.studio_alert_incident_activity" does not exist';
  const hash = (token: string) => createHash('sha256').update(token).digest('hex');
  const tokens: Record<string, string> = { [hash(TOKEN_SIM2REAL)]: 'sim2real', [hash(TOKEN_MICRODUCK)]: 'microduck' };
  const db = {
    query: async (sql: string, params: unknown[] = []): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number }> => {
      const text = sql.replace(/\s+/g, ' ').trim();
      const incident = (key: unknown) => SEEDS.find((row) => row.key === String(key));
      if (/^(create (table|index|unique index)|alter table|do \$install\$|drop trigger|create (or replace )?function)/.test(text)) return { rows: [] };
      if (text.startsWith('select alert_key, object_id from public.studio_alert_incidents')) return { rows: [] };
      // 事故行（无租户过滤）与当前这次发生（带租户过滤，与生产 SQL 同语义）。
      if (text.startsWith('select alert_key, title, severity, status, coalesce(summary')) {
        reads.push({ sql: text, params });
        const row = incident(params[0]);
        return { rows: row ? [{ alert_key: row.key, title: row.title, severity: 'warning', status: 'open', summary: '', first_seen_at: new Date(T0), last_seen_at: new Date(T0), resolved_at: null }] : [] };
      }
      if (text.startsWith('with occurrence as')) {
        reads.push({ sql: text, params });
        if (faults.occurrence) throw new Error(privateDetail);
        const row = incident(params[0]);
        if (!row || (params[2] !== null && row.tenant !== params[2])) return { rows: [] };
        const archived = params[1] === ARCHIVED_OPENED && row.key === 'tool-failure-repeat';
        if (params[1] !== T0 && !archived) return { rows: [] };
        return { rows: [{ current: !archived, activity: [], incident: {
          alert_key: row.key, title: row.title, severity: 'warning', status: archived ? 'resolved' : 'open', summary: null,
          first_seen_at: new Date(archived ? ARCHIVED_OPENED : T0), last_seen_at: new Date(archived ? ARCHIVED_RESOLVED : T0),
          resolved_at: archived ? new Date(ARCHIVED_RESOLVED) : null, occurrence_count: 2, acknowledged_at: null, acknowledged_by: null,
          assignee: null, object_id: row.object, resolution_note: null, silence_until: null, silence_reason: null, last_notified_at: null,
        } }] };
      }
      if (text.includes('from public.studio_alert_evidence_snapshots') && text.includes('alert_key = $2')) {
        reads.push({ sql: text, params });
        if (faults.evidence) throw new Error(privateDetail);
        const rows = SNAPSHOTS[`${params[0]}/${params[1]}`] ?? [];
        return { rows: rows.slice(0, Number(params[2])).map((snapshot) => ({ alert_key: params[1], occurred_at: new Date(snapshot.at), evidence: snapshot.evidence })) };
      }
      if (text.startsWith('select distinct stream')) {
        reads.push({ sql: text, params });
        if (faults.trail) throw new Error(privateDetail);
        const streams = Object.entries(TRAIL).filter(([, trail]) => trail.key === params[1] && (params[2] === null || trail.tenantId === params[2]));
        return { rows: streams.map(([stream]) => ({ stream })) };
      }
      if (text.startsWith('select record')) {
        reads.push({ sql: text, params });
        return { rows: (TRAIL[String(params[0])]?.records ?? []).slice(0, Number(params[1])).map((record) => ({ record })) };
      }
      if (text.includes('probe_token_hash = $1')) return { rows: tokens[String(params[0])] ? [{ tenant_id: tokens[String(params[0])], display_name: 'Team', status: 'active', created_at: new Date(0) }] : [] };
      if (text.includes('m.tenant_id = $1 and m.sso_user_id = $2')) {
        return { rows: params[0] === 'sim2real' && params[1] === 'member-a' ? [{ tenant_id: 'sim2real', sso_user_id: 'member-a', role: 'member', tenant_display_name: 'Sim2Real' }] : [] };
      }
      if (text.includes('from public.studio_obs_tenants t')) {
        return { rows: ['sim2real', 'microduck'].map((tenantId) => ({ tenant_id: tenantId, display_name: tenantId, status: 'active', created_at: new Date(0), created_by: 'test', last_report_at: null })) };
      }
      return { rows: [] };
    },
  };
  configureOpsObservabilityPoolForTest(db);
  configureTenantPoolForTest(db);
  configureTenantMembersPoolForTest(db);
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  const router = express.Router();
  registerSignalsRoutes(router, correlate);
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  closes.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const response = await fetch(origin + path, { headers, signal: AbortSignal.timeout(15_000) });
    return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json() as Record<string, any> };
  };
  const mcp = async (message: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${origin}/api/ops/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(message), signal: AbortSignal.timeout(15_000) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const evidenceReads = () => reads.filter(({ sql }) => sql.includes('studio_alert_evidence_snapshots') || sql.includes('studio_alert_loop_trail')).length;
  return { reads, get, mcp, evidenceReads };
}

const admin = { 'x-admin-token': ADMIN };
const sim2realToken = { 'x-tenant-token': TOKEN_SIM2REAL };
const microduckToken = { 'x-tenant-token': TOKEN_MICRODUCK };
const sim2realMember = { 'x-test-session': 'member', 'x-rdk-obs-tenant': 'sim2real' };
const microduckMember = { 'x-test-session': 'member', 'x-rdk-obs-tenant': 'microduck' };

/** 假关联：平台事故的对象是 service/rdkstudio-web，http.requests 命中对象，checkout 只在时间窗口内。 */
function fakeCorrelate(calls: Array<{ alertKey: string; objectId: string | null; tenantId: string | null }>) {
  return {
    correlateIncident: async (incident: { alertKey: string; objectId?: string | null }, { tenantId }: { tenantId: string | null }) => {
      calls.push({ alertKey: incident.alertKey, objectId: incident.objectId ?? null, tenantId });
      const base = { labels: {} as Record<string, string>, value: 100, baseline: 10, deviation: 2, ts: Date.now(), sampleSize: 30 };
      return buildIncidentCorrelation({
        incident: { alertKey: incident.alertKey, title: '', severity: 'warning', status: 'open', summary: '', firstSeenAt: T0, lastSeenAt: null, objectId: incident.objectId },
        anomalies: [
          { ...base, metric: 'checkout.duration.ms', labels: { service: 'checkout-api' }, score: 8 },
          { ...base, metric: 'http.requests', labels: { service: 'rdkstudio-web' }, score: 9 },
        ],
        errorLogs: [],
        offlineDevices: [],
        nowMs: Date.now(),
      });
    },
  };
}

test('lineage：匿名、错误管理员令牌与无效租户凭证都读不到血缘', async () => {
  const api = await serve();
  const path = `${BASE}tool-failure-repeat/lineage`;
  assert.deepEqual([(await api.get(path)).status, (await api.get(path, { 'x-admin-token': 'invalid' })).status], [403, 403]);
  assert.equal((await api.get(path, { 'x-tenant-token': '0'.repeat(64) })).status, 401);
  assert.equal((await api.get(path, { 'x-rdk-obs-tenant': 'sim2real' })).status, 403, '带租户头但没有主站会话：不是组员');
  assert.equal(api.reads.length, 0, '拒绝发生在任何事故读取之前');
});

test('lineage：管理员读到完整血缘，证据哈希、空壳标注与对象 / 时间作用域都在图里', async () => {
  const calls: Array<{ alertKey: string; objectId: string | null; tenantId: string | null }> = [];
  const api = await serve(fakeCorrelate(calls));
  const response = await api.get(`${BASE}tool-failure-repeat/lineage`, admin);
  assert.equal(response.status, 200);
  assert.equal(response.cache, 'no-store');
  const body = response.body;
  assert.deepEqual(Object.keys(body).sort(), ['coverage', 'edges', 'generatedAt', 'nodes', 'ok', 'subject', 'verification']);
  assert.deepEqual(body.subject, { kind: 'incident', id: 'tool-failure-repeat', system: 'studio_alert_incidents', label: '工具调用连续失败' });
  assert.match(body.generatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  // 最近三份快照（倒序读取）：两份空壳、一份可下钻，结论写在 coverage 里。
  assert.deepEqual({ snapshots: body.coverage.snapshots, drillable: body.coverage.drillable, countsOnly: body.coverage.countsOnly }, { snapshots: 3, drillable: 1, countsOnly: 2 });
  assert.match(body.coverage.summary, /1 份可下钻，2 份只有计数（空壳）/);

  const keys = (body.nodes as Array<{ ref: LineageRef }>).map((node) => lineageRefKey(node.ref));
  const node = (kind: string, id: string) => (body.nodes as Array<any>).find((item) => item.ref.kind === kind && item.ref.id === id);
  const hasEdge = (from: string, relation: string, to: string) =>
    (body.edges as Array<any>).some((edge) => lineageRefKey(edge.from) === from && edge.relation === relation && lineageRefKey(edge.to) === to);
  assert.equal(new Set(keys).size, keys.length);
  for (const key of ['rule:tool-failure-repeat', 'object:service/rdkstudio-web', 'tenant:platform', `occurrence:tool-failure-repeat@${T0}`,
    `evidence:tool-failure-repeat@${DRILLABLE_AT}`, `evidence:tool-failure-repeat@${EMPTY_AT}`, `evidence:tool-failure-repeat@${ARCHIVED_SNAPSHOT_AT}`,
    'event:event-agent-tool', 'metric:http.requests', 'metric:checkout.duration.ms']) {
    assert.ok(keys.includes(key), key);
  }
  assert.equal(node('evidence', `tool-failure-repeat@${DRILLABLE_AT}`).evidence.hash, evidenceDigest(PLATFORM_EVIDENCE));
  assert.equal(node('evidence', `tool-failure-repeat@${DRILLABLE_AT}`).evidence.classification, 'drillable');
  assert.equal(node('evidence', `tool-failure-repeat@${EMPTY_AT}`).evidence.classification, 'counts_only');
  assert.equal(node('event', 'event-agent-tool').ref.system, 'studio_ops_events');
  assert.equal(node('incident', 'tool-failure-repeat').incident.objectId, 'service/rdkstudio-web');
  assert.ok(hasEdge(`evidence:tool-failure-repeat@${DRILLABLE_AT}`, 'derived_from', 'event:event-agent-tool'));
  assert.ok(hasEdge(`evidence:tool-failure-repeat@${EMPTY_AT}`, 'evidence_of', `occurrence:tool-failure-repeat@${T0}`));
  // 重开前的快照对不上任何一次已纳入的发生时，挂在事故本身，不硬塞给当前这次。
  assert.ok(hasEdge(`evidence:tool-failure-repeat@${ARCHIVED_SNAPSHOT_AT}`, 'evidence_of', 'incident:tool-failure-repeat'));
  assert.ok(hasEdge('incident:tool-failure-repeat', 'scoped_to', 'object:service/rdkstudio-web'));
  // 关联条目：命中对象的排对象作用域并归属到对象；只凭时间共现的不冒充。
  assert.equal(node('metric', 'http.requests').correlation.scope, 'object');
  assert.ok(hasEdge('metric:http.requests', 'scoped_to', 'object:service/rdkstudio-web'));
  assert.ok(hasEdge('metric:http.requests', 'evidence_of', `occurrence:tool-failure-repeat@${T0}`));
  assert.equal(node('metric', 'checkout.duration.ms').correlation.scope, 'time');
  assert.equal((body.edges as Array<any>).some((edge) => lineageRefKey(edge.from) === 'metric:checkout.duration.ms' && edge.relation === 'scoped_to'), false);
  // 平台事故没有留痕：校验摘要如实给出「0 条记录」与信任边界。
  assert.deepEqual(body.verification, {
    trail: { streams: [], records: 0, ok: true, brokenAt: null, failure: null, linkedEvidence: 0, unmatchedEvidence: [], boundary: body.verification.trail.boundary },
    warnings: [],
  });
  assert.match(body.verification.trail.boundary, /尾部被截断或整条链被删除不在可证明范围内/);
  assert.deepEqual(calls, [{ alertKey: 'tool-failure-repeat', objectId: 'service/rdkstudio-web', tenantId: null }], '管理员全局视角不限制关联来源');
  const snapshotRead = api.reads.find(({ sql }) => sql.includes('studio_alert_evidence_snapshots'));
  assert.deepEqual(snapshotRead?.params, ['platform', 'tool-failure-repeat', 50]);
});

test('lineage：?snapshots= 只收窄读取份数；不存在的键按 incident_not_found 返回', async () => {
  const api = await serve(fakeCorrelate([]));
  const limited = await api.get(`${BASE}tool-failure-repeat/lineage?snapshots=1`, admin);
  assert.equal(limited.status, 200);
  assert.equal(limited.body.coverage.snapshots, 1, '只读最近一份');
  assert.equal(limited.body.coverage.countsOnly, 1);
  assert.deepEqual(api.reads.filter(({ sql }) => sql.includes('studio_alert_evidence_snapshots')).at(-1)?.params, ['platform', 'tool-failure-repeat', 1]);
  for (const query of ['snapshots=0', 'snapshots=abc', 'snapshots=999']) {
    assert.equal((await api.get(`${BASE}tool-failure-repeat/lineage?${query}`, admin)).status, 200);
  }
  assert.deepEqual(api.reads.filter(({ sql }) => sql.includes('studio_alert_evidence_snapshots')).map(({ params }) => params[2]), [1, 1, 50, 50], '越界与非法值被夹回 1–50');
  const missing = await api.get(`${BASE}no-such-incident/lineage`, admin);
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.body, { ok: false, error: 'incident_not_found' });
});

test('lineage：租户身份只读本租户；跨租户键按 incident_not_found 拒绝，且不读对方的证据与留痕', async () => {
  const calls: Array<{ alertKey: string; objectId: string | null; tenantId: string | null }> = [];
  const api = await serve(fakeCorrelate(calls));

  const own = await api.get(`${BASE}t.sim2real.disk-full/lineage`, sim2realToken);
  assert.equal(own.status, 200);
  assert.equal(own.cache, 'no-store');
  assert.deepEqual({ snapshots: own.body.coverage.snapshots, drillable: own.body.coverage.drillable }, { snapshots: 1, drillable: 1 });
  const keys = (own.body.nodes as Array<{ ref: LineageRef }>).map((node) => lineageRefKey(node.ref));
  for (const key of ['rule:disk-full', 'object:host/prod-1@sim2real', 'tenant:sim2real', 'event:event-设备文件传输',
    'trail_record:incident:t.sim2real.disk-full#1', 'trail_record:incident:t.sim2real.disk-full#3']) assert.ok(keys.includes(key), key);
  assert.equal(keys.some((key) => key.includes('microduck')), false, '别的租户的 anything 不出现');
  assert.equal((own.body.nodes as Array<any>).find((item) => item.ref.kind === 'event').ref.system, 'studio_ops_events_tenant');
  // 留痕经 readLoopTrail + verifyLoopTrail 读回并校验；第 3 条以 evidenceDigest 引用的快照命中。
  assert.deepEqual(own.body.verification, {
    trail: {
      streams: ['incident:t.sim2real.disk-full'], records: 3, ok: true, brokenAt: null, failure: null, linkedEvidence: 1, unmatchedEvidence: [],
      boundary: own.body.verification.trail.boundary,
    },
    warnings: [],
  });
  assert.ok((own.body.edges as Array<any>).some((edge) => lineageRefKey(edge.from) === 'trail_record:incident:t.sim2real.disk-full#2' && edge.relation === 'transition_of' && lineageRefKey(edge.to) === 'trail_record:incident:t.sim2real.disk-full#1'));
  assert.deepEqual(api.reads.find(({ sql }) => sql.startsWith('select distinct stream'))?.params, ['incident', 't.sim2real.disk-full', 'sim2real'], '租户身份只按租户名下的流反查');
  assert.deepEqual(api.reads.filter(({ sql }) => sql.includes('studio_alert_evidence_snapshots')).at(-1)?.params, ['sim2real', 't.sim2real.disk-full', 50]);
  // 关联条目全部是 time：带租户后缀的对象，指标身份证明不了租户归属。
  assert.deepEqual((own.body.nodes as Array<any>).filter((item) => item.correlation).map((item) => item.correlation.scope), ['time', 'time']);
  assert.deepEqual(calls.at(-1), { alertKey: 't.sim2real.disk-full', objectId: 'host/prod-1@sim2real', tenantId: 'sim2real' }, '租户身份的关联只取租户自有来源');

  // 跨租户：探针 token、SSO 组员、管理员视角三种身份都拿不到别的租户的事故。
  const before = api.evidenceReads();
  const crossToken = await api.get(`${BASE}t.microduck.latency/lineage`, sim2realToken);
  assert.equal(crossToken.status, 404);
  assert.deepEqual(crossToken.body, { ok: false, error: 'incident_not_found' });
  const crossMember = await api.get(`${BASE}t.microduck.latency/lineage`, microduckMember);
  assert.equal(crossMember.status, 403, '会话不是该租户的组员：带租户头也进不了租户面');
  assert.equal(crossMember.body.error, 'not_a_member');
  const memberCross = await api.get(`${BASE}t.microduck.latency/lineage`, sim2realMember);
  assert.equal(memberCross.status, 404);
  assert.equal(memberCross.body.error, 'incident_not_found');
  const platformByKey = await api.get(`${BASE}tool-failure-repeat/lineage`, sim2realToken);
  assert.equal(platformByKey.status, 404, '平台事故不属于任何租户');
  assert.equal(api.evidenceReads(), before, '归属校验在读取证据与留痕之前完成');
  assert.equal(calls.length, 1, '跨租户请求不触发关联');
  const crossView = await api.get(`${BASE}t.sim2real.disk-full/lineage?tenant=microduck`, admin);
  assert.equal(crossView.status, 404);
  assert.equal(crossView.body.error, 'incident_not_found');
  assert.equal(api.evidenceReads(), before);
  assert.equal((await api.get(`${BASE}t.microduck.latency/lineage?tenant=microduck`, admin)).status, 200);
  assert.equal((await api.get(`${BASE}t.sim2real.disk-full/lineage?tenant=typo`, admin)).status, 200, '未知租户回落全局视角');

  // SSO 组员读本租户事故；租户身份无法用 ?tenant= 越权（视角参数只对管理员生效）。
  const member = await api.get(`${BASE}t.sim2real.disk-full/lineage?tenant=microduck`, sim2realMember);
  assert.equal(member.status, 200);
  assert.deepEqual(api.reads.filter(({ sql }) => sql.includes('studio_alert_evidence_snapshots')).at(-1)?.params, ['sim2real', 't.sim2real.disk-full', 50]);
  assert.equal((await api.get(`${BASE}t.sim2real.disk-full/lineage?tenant=platform`, sim2realToken)).status, 200);
  assert.deepEqual(api.reads.filter(({ sql }) => sql.includes('studio_alert_evidence_snapshots')).at(-1)?.params, ['sim2real', 't.sim2real.disk-full', 50]);
});

test('lineage：?opened= 把已归档的那次发生纳入，重开前的快照落到它上面；非法时间 400，作用域内不存在 404', async () => {
  const api = await serve(fakeCorrelate([]));
  const nodeKeys = (payload: Record<string, any>) => (payload.nodes as Array<{ ref: LineageRef }>).map((item) => lineageRefKey(item.ref));
  const hasEdge = (payload: Record<string, any>, from: string, relation: string, to: string) =>
    (payload.edges as Array<any>).some((edge) => lineageRefKey(edge.from) === from && edge.relation === relation && lineageRefKey(edge.to) === to);
  const occurrences = (payload: Record<string, any>) => nodeKeys(payload).filter((key) => key.startsWith('occurrence:'));

  const response = await api.get(`${BASE}tool-failure-repeat/lineage?opened=${encodeURIComponent(ARCHIVED_OPENED)}`, admin);
  assert.equal(response.status, 200);
  assert.deepEqual(occurrences(response.body), [`occurrence:tool-failure-repeat@${ARCHIVED_OPENED}`, `occurrence:tool-failure-repeat@${T0}`], '按开始时间升序，当前这次仍在');
  const archived = (response.body.nodes as Array<any>).find((item) => lineageRefKey(item.ref) === `occurrence:tool-failure-repeat@${ARCHIVED_OPENED}`);
  assert.equal(archived.occurrence.current, false);
  assert.equal(archived.occurrence.resolvedAt, ARCHIVED_RESOLVED);
  assert.equal(archived.occurrence.status, 'resolved');
  assert.ok(hasEdge(response.body, `occurrence:tool-failure-repeat@${T0}`, 'transition_of', `occurrence:tool-failure-repeat@${ARCHIVED_OPENED}`), '重开后的发生接在归档的那次之后');
  assert.ok(hasEdge(response.body, `evidence:tool-failure-repeat@${ARCHIVED_SNAPSHOT_AT}`, 'evidence_of', `occurrence:tool-failure-repeat@${ARCHIVED_OPENED}`));
  assert.ok(hasEdge(response.body, `occurrence:tool-failure-repeat@${ARCHIVED_OPENED}`, 'occurrence_of', 'incident:tool-failure-repeat'));
  assert.equal(response.body.coverage.snapshots, 3);

  // 不点名那次发生时它不在图里。
  const plain = await api.get(`${BASE}tool-failure-repeat/lineage`, admin);
  assert.deepEqual(occurrences(plain.body), [`occurrence:tool-failure-repeat@${T0}`]);
  // 点名当前这次发生不重复出现。
  const same = await api.get(`${BASE}tool-failure-repeat/lineage?opened=${encodeURIComponent(T0)}`, admin);
  assert.deepEqual(occurrences(same.body), [`occurrence:tool-failure-repeat@${T0}`]);

  for (const opened of ['yesterday', '2026-12-11T22:00:00Z', '2026-02-30T22:00:00.000Z', '1&opened=2']) {
    const bad = await api.get(`${BASE}tool-failure-repeat/lineage?opened=${encodeURIComponent(opened)}`, admin);
    assert.equal(bad.status, 400, opened);
    assert.equal(bad.body.error, 'invalid_incident_occurrence', opened);
  }
  const unknown = await api.get(`${BASE}tool-failure-repeat/lineage?opened=${encodeURIComponent('2026-12-11T20:00:00.000Z')}`, admin);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error, 'incident_not_found');
  // 租户身份点名别的事故的发生时间，同样按不存在处理。
  const cross = await api.get(`${BASE}t.sim2real.disk-full/lineage?opened=${encodeURIComponent(ARCHIVED_OPENED)}`, sim2realToken);
  assert.equal(cross.status, 404);
  assert.equal(cross.body.error, 'incident_not_found');
});

test('lineage：存储故障回 503 且不回显内部细节；留痕不可读只降级为警示，不阻断血缘', async () => {
  const broken = await serve(fakeCorrelate([]), { occurrence: true });
  const occurrenceFailure = await broken.get(`${BASE}tool-failure-repeat/lineage`, admin);
  assert.equal(occurrenceFailure.status, 503);
  assert.equal(occurrenceFailure.body.error, 'incident_lineage_unavailable');
  assert.equal(JSON.stringify(occurrenceFailure.body).includes('relation'), false);
  // 归属校验本身读不出来时，租户身份既不拿不到数据，也不会被当成「不存在」而误导。
  assert.equal((await broken.get(`${BASE}t.sim2real.disk-full/lineage`, sim2realToken)).status, 503);

  const noEvidence = await serve(fakeCorrelate([]), { evidence: true });
  const evidenceFailure = await noEvidence.get(`${BASE}tool-failure-repeat/lineage`, admin);
  assert.equal(evidenceFailure.status, 503, '证据读不出来不能回成「没有证据」');
  assert.equal(evidenceFailure.body.error, 'incident_lineage_unavailable');

  const noTrail = await serve(fakeCorrelate([]), { trail: true });
  const degraded = await noTrail.get(`${BASE}tool-failure-repeat/lineage`, admin);
  assert.equal(degraded.status, 200);
  assert.equal(degraded.body.coverage.snapshots, 3);
  assert.deepEqual(degraded.body.verification, { trail: null, warnings: ['trail_unavailable'] });
  assert.equal((degraded.body.nodes as Array<{ ref: LineageRef }>).some((item) => item.ref.kind === 'trail_record'), false);
});

test('lineage 与 correlate 的默认链路：存储不可达时关联降级为空证据，接口不因此失败', async () => {
  const api = await serve();
  const lineage = await api.get(`${BASE}tool-failure-repeat/lineage`, admin);
  assert.equal(lineage.status, 200);
  assert.deepEqual({ snapshots: lineage.body.coverage.snapshots, drillable: lineage.body.coverage.drillable }, { snapshots: 3, drillable: 1 });
  assert.equal((lineage.body.nodes as Array<any>).some((item) => item.correlation), false, '指标 / 日志 / 设备存储不可达：没有关联条目，但不编造');
  const correlate = await api.get(`${BASE}tool-failure-repeat/correlate`, admin);
  assert.equal(correlate.status, 200);
  assert.equal(correlate.body.incident.objectId, 'service/rdkstudio-web');
  assert.deepEqual(correlate.body.correlation.evidence, []);
  assert.match(correlate.body.correlation.summary, /暂未发现跨信号异常证据/);
});

test('correlate：每条证据带 scope，对象作用域排前，原有字段不变', async () => {
  const api = await serve(fakeCorrelate([]));
  const response = await api.get(`${BASE}tool-failure-repeat/correlate`, admin);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.correlation.evidence.map((item: { ref: string; scope: string; kind: string }) => [item.ref, item.scope, item.kind]), [
    ['metric:http.requests', 'object', 'metric-anomaly'],
    ['metric:checkout.duration.ms', 'time', 'metric-anomaly'],
  ]);
  assert.deepEqual(Object.keys(response.body.correlation.evidence[0]).sort(), ['kind', 'label', 'ref', 'scope']);
  assert.deepEqual(Object.keys(response.body.correlation).sort(), ['evidence', 'summary', 'window']);
  assert.equal(response.body.correlation.evidence[1].label, 'checkout.duration.ms 最新 100 偏离基线 10±2（z=8）');
});

test('MCP：tools/list 含 get_incident_lineage，调用返回与 REST 同一份血缘载荷', async () => {
  const api = await serve(fakeCorrelate([]));
  const list = await api.mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, admin);
  assert.equal(list.status, 200);
  const tools = list.body.result.tools as Array<{ name: string; inputSchema: Record<string, unknown> }>;
  const lineage = tools.find((tool) => tool.name === 'get_incident_lineage');
  assert.ok(lineage, '注入后出现在工具清单里');
  assert.deepEqual(lineage.inputSchema.required, ['alertKey']);
  assert.ok(tools.some((tool) => tool.name === 'correlate_incident'), '与既有可选工具同一注入模式');

  const called = await api.mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_incident_lineage', arguments: { alertKey: 'tool-failure-repeat', snapshots: 1 } } }, admin);
  assert.equal(called.body.result.isError, false);
  const payload = JSON.parse(called.body.result.content[0].text);
  assert.deepEqual(Object.keys(payload).sort(), ['coverage', 'edges', 'generatedAt', 'nodes', 'subject', 'verification']);
  assert.deepEqual(payload.subject, { kind: 'incident', id: 'tool-failure-repeat', system: 'studio_alert_incidents', label: '工具调用连续失败' });
  assert.equal(payload.coverage.snapshots, 1, '份数参数生效且有界');
  assert.ok(payload.nodes.some((item: { ref: LineageRef }) => item.ref.kind === 'evidence'));
  assert.ok(payload.verification.trail && payload.verification.trail.boundary);
  assert.equal((payload.nodes as Array<{ ref: LineageRef }>).filter((item) => item.ref.kind === 'metric').length, 2,
    '只读了最近一份（空壳）快照，没有快照指标；两个指标节点都来自关联');

  const missing = await api.mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_incident_lineage', arguments: { alertKey: 'no-such-incident' } } }, admin);
  assert.equal(missing.body.result.isError, true);
  assert.match(missing.body.result.content[0].text, /incident_not_found/);
  const blank = await api.mcp({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_incident_lineage', arguments: {} } }, admin);
  assert.equal(blank.body.result.isError, true);
  assert.match(blank.body.result.content[0].text, /alertKey is required/);

  // 同一鉴权面：租户请求拿不到这组观测工具（只保留平台能力目录），匿名一律 403。
  const tenantList = await api.mcp({ jsonrpc: '2.0', id: 5, method: 'tools/list' }, sim2realToken);
  assert.equal(tenantList.status, 200);
  assert.equal((tenantList.body.result.tools as Array<{ name: string }>).some((tool) => tool.name === 'get_incident_lineage' || tool.name === 'correlate_incident'), false);
  assert.equal((await api.mcp({ jsonrpc: '2.0', id: 6, method: 'tools/list' })).status, 403);
  assert.equal((await api.mcp({ jsonrpc: '2.0', id: 7, method: 'tools/list' }, { 'x-admin-token': 'invalid' })).status, 403);
});
