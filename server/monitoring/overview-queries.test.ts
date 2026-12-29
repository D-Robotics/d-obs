import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { addMissingColumn, concurrentRead } from './overview-queries.js';

test('concurrent dashboard readers share work by time window only until settlement', async () => {
  let calls = 0;
  const read = concurrentRead('database', async (hours) => ({ hours, attempt: ++calls }));
  const group = await Promise.all(Array.from({ length: 60 }, () => read(24)).concat(read(1)));
  assert.equal(calls, 2);
  assert.ok(group.slice(0, 60).every(row => row.hours === 24 && row.attempt === 1));
  assert.equal(group.at(-1)?.hours, 1);
  assert.equal((await read(24)).attempt, 3);
});

test('an in-flight failure is released for the next attempt', async () => {
  let calls = 0;
  const read = concurrentRead('overview', async () => {
    if (++calls === 1) throw Object.assign(new Error('read failed'), { code: '55P03' });
    return calls;
  });
  const failed = await Promise.allSettled([read(1), read(1)]);
  assert.ok(failed.every(item => item.status === 'rejected' && item.reason.code === '55P03'));
  assert.equal(await read(1), 2);
});

const databaseUrl = String(process.env.DOBS_TEST_DATABASE_URL ?? '').trim();
test('backup lock allows existing columns, bounds a missing column and permits later recovery',
  { skip: !databaseUrl, timeout: 15_000 }, async () => {
    const { Client } = (await import('pg' as string)).default;
    const client = new Client({ connectionString: databaseUrl, statement_timeout: 4000 });
    const backup = new Client({ connectionString: databaseUrl, statement_timeout: 4000 });
    const suffix = Array.from(randomBytes(12), byte => String.fromCharCode(97 + byte % 26)).join('');
    const table = 'studio_lock_fixture_' + suffix;
    await client.connect();
    await backup.connect();
    try {
      await client.query(`create table public.${table} (present text, missing text)`);
      await client.query(`alter table public.${table} drop column missing`);
      await backup.query('begin read only');
      await backup.query(`lock table public.${table} in access share mode`);
      await client.query(addMissingColumn(table, 'present', 'text null'));
      const migrate = addMissingColumn(table, 'missing', 'text null');
      await assert.rejects(client.query(migrate), { code: '55P03' });
      await backup.query('rollback');
      await client.query('begin');
      await client.query("set local lock_timeout = '130ms'");
      await client.query(migrate);
      assert.equal((await client.query('show lock_timeout')).rows[0].lock_timeout, '130ms');
      await client.query(`select missing from public.${table}`);
      await client.query('commit');
    } finally {
      await backup.end();
      await client.query('rollback');
      await client.query(`drop table if exists public.${table}`);
      await client.end();
    }
  });

import { readFileSync } from 'node:fs';
import { cacheHistory, collectPostgresDashboard } from './postgres-dashboard-store.js';
import { MIRROR_EVENT_CODES, SSO_FAILURE_MIRROR_EVENT_CODES } from './ops-event-log-mirror.js';

test('recent cache uses actual deltas and restarts on counter resets, stale samples or failover', () => {
  const history = cacheHistory();
  const tick = (t: number, hits: number, reads: number, started = 'a') =>
    history({ database_name: 'test', started_at: started, sampled_at: new Date(1000 * t), blks_hit: hits, blks_read: reads });
  assert.equal(tick(0, 900, 300), null);
  assert.equal(tick(30, 1900, 301), null);
  assert.equal(tick(60, 2880, 320)?.hitRatio, 0.99);
  assert.equal(tick(59, 500, 200), null);
  assert.equal(tick(90, 287, 32), null);
  assert.equal(tick(160, 290, 34), null);
  assert.equal(tick(225, 1290, 39, 'b'), null);
  assert.equal(tick(500, 2000, 40, 'b'), null);
  for (let n = 1; n <= 20; n++) {
    const w = tick(500 + n * 60, 2000 + 980 * n, 40 + 20 * n, 'b');
    assert.equal(w?.seconds, Math.min(n, 15) * 60);
    assert.equal(w?.hitRatio, 0.98);
  }
});

test('mirror index follows all event codes and is built online', () => {
  const sql = readFileSync(new URL('../../ops/storage/ops-event-mirror-index.sql', import.meta.url), 'utf8');
  assert.match(sql, /CREATE INDEX CONCURRENTLY IF NOT EXISTS/);
  for (const code of [...MIRROR_EVENT_CODES, ...SSO_FAILURE_MIRROR_EVENT_CODES]) assert.ok(sql.includes("'"+code+"'"));
});

test('database totals reuse the trend and current warnings do not mask cumulative readings', async () => {
  const history = cacheHistory();
  const row = {database_name: 'test', sampled_at: new Date(0), blks_hit: 300000, blks_read: 1000};
  history(row);
  const dashboard = await collectPostgresDashboard({query: async sql => {
    if (sql.includes('database_size_bytes')) return { rows: [{...row, sampled_at: new Date(65000), blks_hit: 301000, blks_read: 2000}] };
    if (sql.includes('information_schema.columns')) return {rows:[{table_name:'studio_ops_events',column_name:'occurred_at'}]};
    if (sql.includes('source_key') && sql.includes('event_count')) return {rows:[1,2].map(i => ({source_key:'studio_ops_events',bucket:new Date(i*3600000),event_count:i}))};
    if (sql.includes('estimated_rows')) return {rows:[{source_key:'studio_ops_events',estimated_rows:5}]};
    return {rows:[]};
  }}, {history});
  assert.equal(dashboard.sources[0].windowRows, 3);
  assert.equal(dashboard.health.recentCache?.hitRatio, .5);
  assert.ok(dashboard.health.cacheHitRatio! > .95);
  assert.equal(dashboard.health.status, 'warning');
  assert.deepEqual(dashboard.health.reasons, ['近期缓存命中率低于 95%']);
});

test('recurring external probes and table-size reads complete while a dump holds a shared lock',
  { skip: !databaseUrl, timeout: 15_000 }, async () => {
    const { ensureTenantColumns } = await import('./external-probe-ingest.js');
    const { Client } = (await import('pg' as string)).default;
    const makeClient = () => new Client({ connectionString: databaseUrl, statement_timeout: 4000 });
    const dump = makeClient(), probe = makeClient(), catalog = makeClient();
    try {
      await Promise.all([dump.connect(), probe.connect(), catalog.connect()]);
      await ensureTenantColumns(probe);
      await dump.query('begin read only');
      await dump.query('lock table public.studio_external_probe_status in access share mode');
      await probe.query("set lock_timeout = '500ms'");
      await catalog.query("set lock_timeout = '500ms'");
      await ensureTenantColumns(probe);
      const size = await catalog.query("select pg_total_relation_size('public.studio_external_probe_status') as bytes");
      assert.ok(Number(size.rows[0].bytes) >= 0);
      await dump.query('rollback');
    } finally {
      await Promise.all([dump.end(), probe.end(), catalog.end()]);
    }
  });

test('dashboard reads remain available under backup and queued DDL, then recover exact sizes',
  { skip: !databaseUrl, timeout: 20_000 }, async () => {
    const { configureDashboardPoolForTest, listBoards } = await import('./dashboard-boards-store.js');
    const { Client, Pool } = (await import('pg' as string)).default;
    const config = { connectionString: databaseUrl, statement_timeout: 6000 };
    const pool = new Pool(config), dump = new Client(config), ddl = new Client(config);
    let pending: Promise<unknown> | undefined;
    try {
      await dump.connect();
      await ddl.connect();
      configureDashboardPoolForTest(pool);
      await listBoards('lock-fixture');
      await dump.query('begin read only');
      await dump.query('lock table public.studio_obs_dashboards in access share mode');
      configureDashboardPoolForTest(pool);
      await listBoards('lock-fixture');
      await ddl.query('begin');
      pending = ddl.query('lock table public.studio_obs_dashboards in access exclusive mode');
      for (let attempt = 0; attempt < 60; attempt++) {
        const waiting = await pool.query("select 1 from pg_locks where relation='public.studio_obs_dashboards'::regclass and not granted");
        if (waiting.rows.length) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      const data = await collectPostgresDashboard(pool);
      assert.equal(data.tables.find(row => row.name === 'studio_obs_dashboards')?.totalBytes, null);
      assert.ok(data.health.reasons.some(reason => reason.includes('锁定')));
      await dump.query('rollback');
      await pending;
      await ddl.query('rollback');
      const ready = await collectPostgresDashboard(pool);
      assert.ok(ready.tables.find(row => row.name === 'studio_obs_dashboards')!.totalBytes! > 0);
    } finally {
      configureDashboardPoolForTest(null);
      await dump.end();
      await pending?.catch(() => undefined);
      await ddl.end();
      await pool.end();
    }
  });
