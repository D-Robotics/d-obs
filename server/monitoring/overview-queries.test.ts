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
