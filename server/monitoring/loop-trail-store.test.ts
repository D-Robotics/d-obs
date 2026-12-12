import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendLoopTrail,
  ensureLoopTrailSchema,
  findLoopTrailStreams,
  loopTrailStream,
  readLoopTrail,
  resetLoopTrailSchemaForTest,
  verifyLoopTrail,
  type LoopTrailPool,
} from './loop-trail-store.js';
import { TRAIL_GENESIS, verifyTrailChain, type TrailRecord } from './loop-trail-chain.js';

const system = { type: 'system' as const, ref: 'alert-worker' };
const append = (action: string, detail = action) => ({
  stream: 'incident:api-5xx-spike',
  at: '2026-12-12T01:00:00.000Z',
  actor: system,
  action,
  subject: { kind: 'incident', key: 'api-5xx-spike', objectId: 'service/rdkstudio-web', tenantId: 'platform' },
  detail,
});

/** 内存版的最小 SQL 替身：只实现留痕存储用到的几条语句，并在更新/删除时模拟数据库触发器。 */
function fakePool() {
  const rows: Array<Record<string, unknown>> = [];
  let injected: (() => Promise<void>) | null = null;
  const pool: LoopTrailPool = {
    async query(text: string, params: unknown[] = []) {
      const sql = text.replace(/\s+/g, ' ').trim();
      if (sql.startsWith('create table') || sql.startsWith('create index') || sql.startsWith('create unique index')) return { rows: [] };
      if (/^(update|delete) /i.test(sql)) throw new Error('loop_trail_immutable');
      if (sql.startsWith('select seq, hash')) {
        const last = rows.filter((row) => row.stream === params[0]).sort((a, b) => Number(b.seq) - Number(a.seq))[0];
        return { rows: last ? [last] : [] };
      }
      if (sql.startsWith('select record')) {
        return { rows: rows.filter((row) => row.stream === params[0]).sort((a, b) => Number(a.seq) - Number(b.seq)).slice(0, Number(params[1])) };
      }
      if (sql.startsWith('select distinct stream')) {
        const streams = [...new Set(rows
          .filter((row) => (row.subject as { kind: string; key: string }).kind === params[0]
            && (row.subject as { kind: string; key: string }).key === params[1]
            && (params[2] === null || row.tenant_id === params[2]))
          .map((row) => row.stream))];
        return { rows: streams.sort().map((stream) => ({ stream })) };
      }
      if (sql.startsWith('insert into')) {
        if (injected) { const hook = injected; injected = null; await hook(); }
        const [stream, seq, tenant, prevHash, hash, at, action, actor, subject, detail, evidence, record] = params as [string, number, string, string, string, string, string, string, string, string | null, string | null, string];
        if (rows.some((row) => row.stream === stream && row.seq === seq)) {
          throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
        }
        rows.push({ stream, seq, tenant_id: tenant, prev_hash: prevHash, hash, occurred_at: at, action, actor, subject: JSON.parse(subject), detail, evidence, record: JSON.parse(record) });
        return { rows: [] };
      }
      throw new Error(`unexpected sql: ${sql.slice(0, 60)}`);
    },
  };
  return { pool, rows, injectBeforeInsert: (hook: () => Promise<void>) => { injected = hook; } };
}

test('追加按链头补齐序号与前序哈希，读回的链可通过校验，主键按流隔离', async () => {
  resetLoopTrailSchemaForTest();
  const { pool } = fakePool();
  const first = await appendLoopTrail(pool, append('opened'));
  assert.equal(first.seq, 1); assert.equal(first.prevHash, TRAIL_GENESIS);
  const second = await appendLoopTrail(pool, append('escalated'));
  assert.equal(second.seq, 2); assert.equal(second.prevHash, first.hash);
  const records = await readLoopTrail(pool, 'incident:api-5xx-spike');
  assert.deepEqual(records.map((record) => record.action), ['opened', 'escalated']);
  assert.equal(verifyTrailChain(records).ok, true);
  assert.equal((await verifyLoopTrail(pool, 'incident:api-5xx-spike')).ok, true);
  const other = await appendLoopTrail(pool, { ...append('opened'), stream: 'incident:host-ssh-bruteforce' });
  assert.equal(other.seq, 1, '另一条流从 1 起算，互不影响');
});

test('并发追加撞上主键时按最新链头重算后重试，链仍然连续', async () => {
  resetLoopTrailSchemaForTest();
  const { pool, injectBeforeInsert } = fakePool();
  await appendLoopTrail(pool, append('opened'));
  // 模拟另一写入方在本方「读链头」之后、「插入」之前抢先追加了一条。
  injectBeforeInsert(async () => { await appendLoopTrail(pool, { ...append('escalated', 'racing writer'), at: '2026-12-12T01:00:01.000Z' }); });
  const mine = await appendLoopTrail(pool, { ...append('evidence_captured', 'lost the race'), at: '2026-12-12T01:00:02.000Z' });
  assert.equal(mine.seq, 3);
  assert.equal(mine.prevHash, (await readLoopTrail(pool, 'incident:api-5xx-spike'))[1].hash);
  assert.equal((await verifyLoopTrail(pool, 'incident:api-5xx-spike')).ok, true);
});

test('按主体反查流；读取上限受控；非法流标识被拒绝', async () => {
  resetLoopTrailSchemaForTest();
  const { pool } = fakePool();
  await appendLoopTrail(pool, append('opened'));
  await appendLoopTrail(pool, { ...append('opened'), stream: 'incident:host-ssh-bruteforce', subject: { ...append('opened').subject, key: 'host-ssh-bruteforce' } });
  assert.deepEqual(await findLoopTrailStreams(pool, { kind: 'incident', key: 'api-5xx-spike' }), ['incident:api-5xx-spike']);
  assert.deepEqual(await findLoopTrailStreams(pool, { kind: 'incident', key: 'api-5xx-spike', tenantId: 'someone-else' }), []);
  assert.equal((await readLoopTrail(pool, 'incident:api-5xx-spike', 0)).length, 1, '上限被夹到至少 1');
  assert.equal(loopTrailStream('incident', 'a:b'), 'incident:a:b');
  assert.throws(() => loopTrailStream('Incident', 'x'), /invalid_loop_trail_stream/);
  assert.throws(() => loopTrailStream('incident', 'a b'), /invalid_loop_trail_stream/);
});

test('数据库拒绝更新与删除时，错误原样抛出，不被存储层吞掉', async () => {
  const { pool } = fakePool();
  await assert.rejects(pool.query(`update public.studio_alert_loop_trail set detail = 'x'`), /loop_trail_immutable/);
  await assert.rejects(pool.query(`delete from public.studio_alert_loop_trail`), /loop_trail_immutable/);
});

test('SQL 真源文件与运行时建表语句同源：同一张表与同一个不可变触发器', async () => {
  const { readFile } = await import('node:fs/promises');
  const sql = await readFile(new URL('../../tools/observability-signals-schema.sql', import.meta.url), 'utf8');
  const { LOOP_TRAIL_DDL } = await import('./loop-trail-store.js');
  const statements = (text: string) => text.split(';').map((item) => item.replace(/\s+/g, ' ').replace(/\$trail\$[\s\S]*\$trail\$ \{0,1\}/g, '').trim()).filter((item) => item.length > 20 && !item.startsWith('--') && !item.includes('raise exception') && !item.includes('begin') && !item.includes('language plpgsql'));
  for (const statement of statements(LOOP_TRAIL_DDL)) {
    const probe = statement.replace(/create (unique )?index if not exists \S+ on \S+ \([^)]*\)/, '').slice(0, 70);
    assert.ok(sql.replace(/\s+/g, ' ').includes(probe), `SQL 真源缺少：${probe}`);
  }
});

test('连接池能独占连接时，追加在同一事务里按流加锁：加锁、读链头、插入、提交；失败则回滚并归还连接', async () => {
  resetLoopTrailSchemaForTest();
  const inner = fakePool();
  const statements: string[] = [];
  let releases = 0;
  let failNextInsert = true;
  const pool: LoopTrailPool = {
    query: inner.pool.query,
    async connect() {
      let open = true;
      return {
        async query(text: string, params: unknown[] = []) {
          const sql = text.replace(/\s+/g, ' ').trim();
          // 建表前的结构探测走同一个连接，已就位时不产生 DDL。
          if (sql.startsWith('select exists')) return { rows: [{ ready: true }] };
          const kind = ['begin', 'commit', 'rollback'].includes(sql) ? sql
            : sql.includes('pg_advisory_xact_lock') ? 'lock'
            : sql.startsWith('select seq, hash') ? 'head'
            : sql.startsWith('insert into') ? 'insert' : sql;
          statements.push(kind);
          if (kind === 'lock' || ['begin', 'commit', 'rollback'].includes(kind)) return { rows: [] };
          if (kind === 'insert' && failNextInsert) { failNextInsert = false; throw new Error('connection lost'); }
          return inner.pool.query(text, params);
        },
        release() {
          assert.equal(open, true, '同一个连接不会被归还两次');
          open = false;
          releases += 1;
        },
      };
    },
  };

  await assert.rejects(appendLoopTrail(pool, append('opened')), /connection lost/);
  assert.deepEqual(statements, ['begin', 'lock', 'head', 'insert', 'rollback']);
  // 首次写入前的结构探测也独占并归还了一次连接；此后同进程不再探测。
  assert.equal(releases, 2);

  statements.length = 0;
  const first = await appendLoopTrail(pool, append('opened'));
  const second = await appendLoopTrail(pool, append('resolved'));
  assert.deepEqual(statements, ['begin', 'lock', 'head', 'insert', 'commit', 'begin', 'lock', 'head', 'insert', 'commit']);
  assert.equal(releases, 4);
  assert.equal(second.seq, 2);
  assert.equal(second.prevHash, first.hash);
  assert.equal(verifyTrailChain(await readLoopTrail(pool, 'incident:api-5xx-spike')).ok, true);
});

test('结构探测：表与触发器已就位时不执行建表语句；未就位才执行，撞上并发建表则等待后重跑一次', async () => {
  resetLoopTrailSchemaForTest();
  const inner = fakePool();
  const ddlCalls: string[] = [];
  let ready = true;
  const pool: LoopTrailPool = {
    async query(text: string, params?: unknown[]) {
      if (/^\s*create table/i.test(text)) ddlCalls.push('ddl');
      return inner.pool.query(text, params);
    },
    async connect() {
      return {
        async query(text: string) {
          if (/^\s*select exists/i.test(text)) return { rows: [{ ready }] };
          return inner.pool.query(text);
        },
        release() {},
      };
    },
  };
  await ensureLoopTrailSchema(pool);
  assert.deepEqual(ddlCalls, [], '结构已就位时不执行任何 DDL');

  resetLoopTrailSchemaForTest();
  ready = false;
  await ensureLoopTrailSchema(pool);
  assert.deepEqual(ddlCalls, ['ddl'], '未就位才执行幂等 DDL');

  resetLoopTrailSchemaForTest();
  let attempts = 0;
  const racing: LoopTrailPool = {
    async query(text: string, params?: unknown[]) {
      if (/^\s*create table/i.test(text)) {
        attempts += 1;
        if (attempts === 1) throw Object.assign(new Error('trigger already exists'), { code: '42710' });
      }
      return inner.pool.query(text, params);
    },
  };
  await ensureLoopTrailSchema(racing);
  assert.equal(attempts, 2, '另一个进程正在建同一套结构：等待后重跑');

  resetLoopTrailSchemaForTest();
  attempts = 0;
  const broken: LoopTrailPool = {
    async query(text: string, params?: unknown[]) {
      if (/^\s*create table/i.test(text)) {
        attempts += 1;
        throw Object.assign(new Error('trigger already exists'), { code: '42710' });
      }
      return inner.pool.query(text, params);
    },
  };
  await assert.rejects(ensureLoopTrailSchema(broken), /trigger already exists/);
  assert.equal(attempts, 2, '重跑一次仍失败就如实抛出，不无限等待');
  resetLoopTrailSchemaForTest();
});
