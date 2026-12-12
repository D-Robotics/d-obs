import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  appendLoopTrail,
  findLoopTrailStreams,
  readLoopTrail,
  resetLoopTrailSchemaForTest,
  verifyLoopTrail,
  type LoopTrailPool,
} from './loop-trail-store.js';
import { TRAIL_GENESIS } from './loop-trail-chain.js';

const databaseUrl = String(process.env.DOBS_TEST_DATABASE_URL ?? '').trim();
const TABLE = 'public.studio_alert_loop_trail';

test('留痕链在真实 PostgreSQL 上：并发追加保持连续，更新与删除被数据库触发器拒绝', { skip: !databaseUrl }, async () => {
  const pg = await import('pg' as string);
  const pool = new pg.default.Pool({ connectionString: databaseUrl, max: 8 }) as unknown as LoopTrailPool & { end(): Promise<void> };
  const stream = `incident:it-${randomBytes(6).toString('hex')}`;
  const key = stream.slice('incident:'.length);
  resetLoopTrailSchemaForTest();
  try {
    const input = (action: string, index: number) => ({
      stream,
      at: new Date(Date.UTC(2026, 11, 12, 1, 0, index)).toISOString(),
      actor: { type: 'system' as const, ref: `writer-${index}` },
      action,
      subject: { kind: 'incident', key, objectId: 'service/fixture', tenantId: 'fixture' },
      detail: `concurrent append ${index}`,
    });
    const records = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      appendLoopTrail(pool, input('opened', index))));
    assert.equal(new Set(records.map((record) => record.seq)).size, 8, '并发追加后序号互不重复');
    const stored = await readLoopTrail(pool, stream);
    assert.equal(stored.length, 8);
    assert.equal(stored[0].prevHash, TRAIL_GENESIS);
    const verified = await verifyLoopTrail(pool, stream);
    assert.equal(verified.ok, true, JSON.stringify(verified));
    assert.deepEqual(await findLoopTrailStreams(pool, { kind: 'incident', key, tenantId: 'fixture' }), [stream]);

    // 不可变性由数据库触发器保证，绕过应用层直接执行 SQL 也一样被拒。
    await assert.rejects(pool.query(`update ${TABLE} set detail = 'rewritten' where stream = $1`, [stream]), /loop_trail_immutable/);
    await assert.rejects(pool.query(`delete from ${TABLE} where stream = $1`, [stream]), /loop_trail_immutable/);
    assert.equal((await readLoopTrail(pool, stream)).length, 8, '被拒绝的更新与删除没有改动任何行');
    // 二次追加在既有链尾继续。
    const ninth = await appendLoopTrail(pool, input('resolved', 9));
    assert.equal(ninth.seq, 9);
    assert.equal((await verifyLoopTrail(pool, stream)).records, 9);
  } finally {
    // 只清理本测试的那条流，不整表删除：同一张表上还有并行的其他集成测试在写。
    // 行级删除被不可变触发器拦截，故在一个事务里短暂停用触发器、删除、再启用（表级锁期间其他写入排队）。
    const cleanup = await pool.connect!();
    try {
      await cleanup.query('begin');
      await cleanup.query(`alter table ${TABLE} disable trigger studio_alert_loop_trail_immutable`);
      await cleanup.query(`delete from ${TABLE} where stream = $1`, [stream]);
      await cleanup.query(`alter table ${TABLE} enable trigger studio_alert_loop_trail_immutable`);
      await cleanup.query('commit');
    } catch (error) {
      await cleanup.query('rollback').catch(() => undefined);
      console.warn('[loop-trail-pg-test] cleanup failed:', error instanceof Error ? error.message : error);
    } finally {
      cleanup.release();
    }
    resetLoopTrailSchemaForTest();
    await pool.end();
  }
});
