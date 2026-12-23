/**
 * 事件风暴收敛回归：
 *  - http_5xx / dependency_unavailable 的 error/degraded 事件默认按指纹 60s 聚合，
 *    不再逐请求插入，而是累加 metadata.occurrence_count；
 *  - 读取侧用 opsEventOccurrenceCountSql() 求和，聚合后告警计数不丢；
 *  - 显式 aggregateWithinMs: 0 可关闭聚合；普通事件不受影响。
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import {
  OPS_EVENT_STORM_AGGREGATE_MS,
  buildOpsEventFingerprint,
  configureOpsEventPoolForTest,
  isStormAggregatedOpsEvent,
  opsEventOccurrenceCountSql,
  recordOpsEvent,
} from './ops-event-store.js';

type Query = { text: string; params?: unknown[] };

function stormPool(queries: Query[], options: { updateMatches?: boolean } = {}) {
  return {
    query: async (text: string, params?: unknown[]) => {
      queries.push({ text, params });
      if (text.trimStart().startsWith('update public.') && options.updateMatches) {
        return { rows: [{ id: 'existing-row' }] };
      }
      return { rows: [] };
    },
  };
}

const ENV_KEYS = ['RDK_CHAT_CREDITS_DB_URL', 'RDK_ALERT_LOG_ERRORS'] as const;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.RDK_CHAT_CREDITS_DB_URL = 'postgres://test:test@127.0.0.1:1/none';
  configureOpsEventPoolForTest(null);
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  configureOpsEventPoolForTest(null);
});

function http5xxInput(overrides: Record<string, unknown> = {}) {
  return {
    component: 'http-api',
    eventCode: 'http_5xx',
    outcome: 'error' as const,
    severityHint: 'critical' as const,
    safeSummary: 'GET /api/agent-rules/stable 返回 HTTP 503',
    fingerprintParts: ['GET', '/api/agent-rules/stable', 503, ''],
    metadata: {
      method: 'GET',
      route: '/api/agent-rules/stable',
      status: 503,
      duration_ms: 0,
      operational: true,
    },
    ...overrides,
  };
}

test('风暴判定：仅 http_5xx / dependency_unavailable 的错误或降级默认聚合', () => {
  assert.equal(isStormAggregatedOpsEvent('http_5xx', 'error'), true);
  assert.equal(isStormAggregatedOpsEvent('dependency_unavailable', 'degraded'), true);
  assert.equal(isStormAggregatedOpsEvent('http_5xx', 'ok'), false);
  assert.equal(isStormAggregatedOpsEvent('run_created', 'error'), false);
  assert.equal(OPS_EVENT_STORM_AGGREGATE_MS, 60_000);
  // 读取侧权重 SQL 兼容旧行（无 occurrence_count 时按 1 计）。
  const sql = opsEventOccurrenceCountSql('e');
  assert.match(sql, /e\.metadata->>'occurrence_count'/);
  assert.match(sql, /else 1 end/);
});

test('http_5xx 默认聚合：命中已有桶只累加 occurrence_count，不再 insert', async () => {
  const queries: Query[] = [];
  configureOpsEventPoolForTest(stormPool(queries, { updateMatches: true }));
  const ok = await recordOpsEvent(http5xxInput());
  assert.equal(ok, true);
  const update = queries.find((q) => q.text.includes('update public.studio_ops_events'));
  assert.ok(update, '应执行聚合更新');
  assert.match(update.text, /occurrence_count/);
  assert.match(update.text, /last_seen_at/);
  assert.match(update.text, /metadata->>'occurrence_count' ~ '\^\[0-9\]\+\$'/);
  // 参数：指纹、租户、user_id、occurredAt、summary、occurredAt、窗口秒数。
  assert.equal(update.params?.[1], 'platform');
  assert.equal(update.params?.[2], '');
  assert.equal(update.params?.[3], update.params?.[5]);
  assert.equal(update.params?.[4], 'GET /api/agent-rules/stable 返回 HTTP 503');
  assert.equal(update.params?.[6], OPS_EVENT_STORM_AGGREGATE_MS / 1_000);
  assert.equal(update.params?.[7], 1, '单条事件默认一次发生');
  assert.equal(update.text.includes('tenant_id = $2'), true);
  assert.equal(
    queries.some((q) => q.text.includes('insert into public.studio_ops_events')),
    false,
    '聚合命中时不应 insert',
  );
});

test('http_5xx 聚合：首个事件（无桶可命中）正常 insert 且指纹与读取权重一致', async () => {
  const queries: Query[] = [];
  configureOpsEventPoolForTest(stormPool(queries));
  const ok = await recordOpsEvent(http5xxInput());
  assert.equal(ok, true);
  const update = queries.find((q) => q.text.includes('update public.studio_ops_events'));
  assert.ok(update, '先尝试匹配聚合桶');
  const insert = queries.find((q) => q.text.includes('insert into public.studio_ops_events'));
  assert.ok(insert, '无桶时插入首行');
  assert.equal(insert.params?.[5], buildOpsEventFingerprint(http5xxInput()));
  assert.equal(insert.params?.[9], 'platform');
});

test('聚合优先于去重：显式 dedupeWithinMs 不会短路掉 occurrence_count 累加', async () => {
  const queries: Query[] = [];
  configureOpsEventPoolForTest(stormPool(queries, { updateMatches: true }));
  await recordOpsEvent(http5xxInput({ dedupeWithinMs: 60 * 60_000 }));
  assert.equal(
    queries.some((q) => q.text.includes('select 1') && q.text.includes('fingerprint = $1')),
    false,
  );
  assert.ok(queries.some((q) => q.text.includes('update public.studio_ops_events')));
});

test('occurrenceCount：批内合并后的次数一次性累加/写入首行', async () => {
  const hitQueries: Query[] = [];
  configureOpsEventPoolForTest(stormPool(hitQueries, { updateMatches: true }));
  await recordOpsEvent(http5xxInput({ occurrenceCount: 7 }));
  const update = hitQueries.find((q) => q.text.includes('update public.studio_ops_events'));
  assert.equal(update?.params?.[7], 7);

  const insertQueries: Query[] = [];
  configureOpsEventPoolForTest(stormPool(insertQueries));
  await recordOpsEvent(http5xxInput({ occurrenceCount: 5 }));
  const insert = insertQueries.find((q) => q.text.includes('insert into public.studio_ops_events'));
  const metadata = JSON.parse(String(insert?.params?.[7])) as Record<string, unknown>;
  assert.equal(metadata.occurrence_count, 5);
});

test('显式 aggregateWithinMs: 0 可关闭聚合；普通事件默认不聚合', async () => {
  const disabledQueries: Query[] = [];
  configureOpsEventPoolForTest(stormPool(disabledQueries));
  await recordOpsEvent(http5xxInput({ aggregateWithinMs: 0 }));
  assert.equal(
    disabledQueries.some((q) => q.text.includes('update public.studio_ops_events')),
    false,
  );
  assert.ok(disabledQueries.some((q) => q.text.includes('insert into public.studio_ops_events')));

  const normalQueries: Query[] = [];
  configureOpsEventPoolForTest(stormPool(normalQueries));
  await recordOpsEvent({
    component: 'sim2real-web',
    eventCode: 'run_created',
    outcome: 'ok',
  });
  assert.equal(
    normalQueries.some((q) => q.text.includes('update public.studio_ops_events')),
    false,
  );
  assert.ok(normalQueries.some((q) => q.text.includes('insert into public.studio_ops_events')));
});
