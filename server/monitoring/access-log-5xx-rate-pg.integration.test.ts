import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { DEFAULT_ALERT_CONFIG } from './alert-config.js';
import { formatBeijingTimestamp } from './alert-time-format.js';
import {
  ACCESS_LOG_5XX_RATE_OBSERVATION_QUERY,
  ACCESS_LOG_5XX_RATE_RULE_KEY,
  accessLog5xxRateWindow,
  aggregateAccessLog5xxRate,
  collectAccessLog5xxRateObservation,
  type AccessLog5xxRateAggregate,
} from './access-log-5xx-rate.js';
import { ACCESS_LOG_5XX_BODY_PATTERN } from '../observability/ai-ecosystem-logs-store.js';
import { reconcileAlertState, type AlertObservation } from './studio-alert-state.js';

const databaseUrl = String(process.env.DOBS_TEST_DATABASE_URL ?? '').trim();

type SqlClient = {
  connect(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
};

const STORM_BODY = 'studio.access method=POST category=api status=503 bytes=64';
const ACCESS = 'rdstudio-access';

/** 行按「分钟序号 × 分钟内秒位」铺开：$2 为窗口终点（整分钟），g 为 0 起的序号。 */
const spread = (offsetMs = 0): string =>
  `$2::bigint - ((g % 10) + 1) * 60000 + ((g / 10) % 60) * 1000 + ${offsetMs}`;

/** 一类回放数据：count 行，service / 级别 / body / 入库时间表达式相同。 */
function branch(count: number, service: string, severity: [string, number], body: string, received: string): string {
  return `select '${service}'::text service, '${severity[0]}'::text severity_text, ${severity[1]}::int severity_number, '${body}'::text body, ${received} received_ms from generate_series(0, ${count - 1}) g`;
}

const ERROR: [string, number] = ['ERROR', 17];

function signatureCount(aggregate: AccessLog5xxRateAggregate, signature: string): number {
  return aggregate.signatures.find((item) => item.signature === signature)?.count ?? 0;
}

test('访问日志 5xx 速率在真实 PostgreSQL 上按入库访问日志回放：风暴判严重并在第 2 轮开事故，平静期正常且第 3 轮关闭', {
  skip: !databaseUrl,
  timeout: 30_000,
}, async () => {
  const pg = await import('pg' as string);
  const Client = (pg as unknown as { default: { Client: new (config: Record<string, unknown>) => SqlClient & { end(): Promise<void> } } }).default.Client;
  const client = new Client({ connectionString: databaseUrl, application_name: 'd-obs-access-5xx-rate-integration' });
  await client.connect();
  const owner = `access-5xx-rate-it-${randomUUID()}`;
  // 全部数据写在一个事务内并在结束时回滚：既不污染被测库，也不依赖库内既有数据（按基线做差断言）。
  try {
    await client.query('begin');
    // 与 server/observability/ai-ecosystem-logs-store.ts 的建表语句同源（索引与本测试无关，不建）。
    await client.query(`create table if not exists public.studio_observability_logs (
      id bigint generated always as identity primary key,
      owner text not null,
      service text not null default 'unknown',
      environment text not null default 'unknown',
      severity_text text not null default 'INFO',
      severity_number int not null default 9 check (severity_number between 1 and 24),
      body text null,
      attributes jsonb not null default '{}'::jsonb,
      trace_id text null,
      span_id text null,
      timestamp_ms bigint not null,
      received_at timestamptz not null default now()
    )`);

    const window = accessLog5xxRateWindow(Date.now(), 10);
    const windowEndIso = new Date(window.endMs).toISOString();
    const read = async (): Promise<AccessLog5xxRateAggregate> =>
      aggregateAccessLog5xxRate(
        (await client.query(ACCESS_LOG_5XX_RATE_OBSERVATION_QUERY, [windowEndIso, 10, ACCESS_LOG_5XX_BODY_PATTERN])).rows,
        window,
      );
    const collect = () => collectAccessLog5xxRateObservation(client, DEFAULT_ALERT_CONFIG, { nowMs: window.endMs });
    const seed = (branches: string[]) =>
      client.query(
        `insert into public.studio_observability_logs
           (owner, service, environment, severity_text, severity_number, body, attributes, timestamp_ms, received_at)
         select $1, seed.service, 'production', seed.severity_text, seed.severity_number, seed.body, '{}'::jsonb,
                seed.received_ms, to_timestamp(seed.received_ms / 1000.0)
           from (${branches.join(' union all ')}) seed`,
        [owner, window.endMs],
      );

    const baseline = await read();
    const baselineStorm = signatureCount(baseline, 'POST api 503');
    await seed([
      // 风暴：窗口内 10 个整分钟共 12691 次 POST api 503。
      branch(12_691, ACCESS, ERROR, STORM_BODY, spread()),
      // 正常访问：每分钟 200 行。
      branch(2_000, ACCESS, ['INFO', 9], 'studio.access method=GET category=page status=200 bytes=512', spread(500)),
      // 别的签名：窗口内 100 次 GET page 500。
      branch(100, ACCESS, ERROR, 'studio.access method=GET category=page status=500 bytes=64', spread(250)),
      // 4xx 为 WARN 级：只计入样本量。
      branch(50, ACCESS, ['WARN', 13], 'studio.access method=GET category=api status=404 bytes=128', spread(750)),
      // 错误级但不符合 5xx 访问记录格式的行。
      branch(3, ACCESS, ERROR, 'upstream timed out while reading response header', '$2::bigint - (g + 1) * 60000 + 1000'),
      // 窗口之前的整分钟：更大的风暴也不计入。
      branch(5_000, ACCESS, ERROR, STORM_BODY, '$2::bigint - 11 * 60000 + (g % 60) * 1000'),
      // 当前未完整的分钟：晚于窗口终点，不计入。
      branch(300, ACCESS, ERROR, STORM_BODY, '$2::bigint + (g % 50) * 1000 + 100'),
      // 别的服务：不计入。
      branch(2_000, 'rdstudio-web', ERROR, STORM_BODY, spread(300)),
    ]);

    const stormAggregate = await read();
    assert.equal(stormAggregate.truncated, false);
    assert.equal(signatureCount(stormAggregate, 'POST api 503') - baselineStorm, 12_691, '窗口内按签名精确计数；窗口外与其他服务的行不计');
    assert.equal(signatureCount(stormAggregate, 'GET page 500') - signatureCount(baseline, 'GET page 500'), 100);
    assert.equal(stormAggregate.sampleSize - baseline.sampleSize, 12_691 + 2_000 + 100 + 50 + 3, '样本量为窗口内全部访问日志行');
    assert.equal(stormAggregate.errorLines - baseline.errorLines, 12_691 + 100 + 3);
    assert.equal(stormAggregate.unparsedErrorLines - baseline.unparsedErrorLines, 3);
    assert.equal(stormAggregate.top?.signature, 'POST api 503');
    assert.ok((stormAggregate.top?.peakPerMinute ?? 0) >= 1_269, '单分钟峰值约 1269～1270 次');

    const storm = await collect();
    assert.equal(storm.key, ACCESS_LOG_5XX_RATE_RULE_KEY);
    assert.equal(storm.unhealthy, true);
    assert.equal(storm.severity, 'critical');
    assert.equal(storm.enabled, true);
    assert.equal(storm.openAfter, 2);
    assert.equal(storm.resolveAfter, 3);
    assert.match(storm.summary ?? '', new RegExp(`^最近 10 个整分钟（截至 ${formatBeijingTimestamp(windowEndIso)}）`));
    assert.match(storm.summary ?? '', new RegExp(`最高签名 POST api 503 为 ${baselineStorm + 12_691} 次`));
    assert.match(storm.summary ?? '', new RegExp(`窗口内共检查访问日志 ${baseline.sampleSize + 12_691 + 2_000 + 100 + 50 + 3} 行`));
    assert.match(storm.summary ?? '', /另有 3 行错误级日志不符合 5xx 访问记录格式$/);

    // 平静期：窗口内只剩 68 次同一签名（风暴后 6 小时的实测峰值）。
    await client.query('delete from public.studio_observability_logs where owner = $1 and severity_number >= 17', [owner]);
    await seed([branch(68, ACCESS, ERROR, STORM_BODY, spread())]);
    const calm = await collect();
    assert.equal(calm.unhealthy, false);
    assert.equal(calm.severity, 'warning');
    assert.equal(calm.unknown, undefined);
    assert.match(calm.summary ?? '', new RegExp(`最高签名 POST api 503 为 ${baselineStorm + 68} 次`));

    // 用真实 SQL 产出的观测回放状态机：连续 2 轮风暴开严重事故；平静期连续 3 轮正常才关闭。
    const minute = 60_000;
    const observing = reconcileAlertState({ version: 1, keys: {} }, [storm as AlertObservation], new Date(window.endMs - minute));
    assert.equal(observing.transitions.length, 0);
    const opened = reconcileAlertState(observing.state, [storm as AlertObservation], new Date(window.endMs));
    assert.equal(opened.transitions.length, 1);
    assert.equal(opened.transitions[0]?.kind, 'opened');
    assert.equal(opened.transitions[0]?.severity, 'critical');
    let state = opened.state;
    for (const offset of [1, 2]) {
      const still = reconcileAlertState(state, [calm as AlertObservation], new Date(window.endMs + offset * minute));
      assert.equal(still.transitions.length, 0);
      assert.equal(still.state.keys[ACCESS_LOG_5XX_RATE_RULE_KEY]?.active, true);
      state = still.state;
    }
    const resolved = reconcileAlertState(state, [calm as AlertObservation], new Date(window.endMs + 3 * minute));
    assert.equal(resolved.transitions[0]?.kind, 'resolved');
    assert.equal(resolved.state.keys[ACCESS_LOG_5XX_RATE_RULE_KEY]?.active, false);
  } finally {
    await client.query('rollback');
    // 表若是本事务内新建的，回滚后已不存在（查询失败即视为无残留）。
    const remaining = await client
      .query('select count(*)::int n from public.studio_observability_logs where owner = $1', [owner])
      .catch(() => null);
    await client.end();
    if (remaining) assert.equal(Number(remaining.rows[0]?.n ?? 0), 0, '回滚后不得在库内留下回放数据');
  }
});
