/**
 * 闭环留痕链的持久化：追加式写入 PostgreSQL，并在数据库层面拒绝 UPDATE 与 DELETE。
 *
 * 应用层的「只追加」约定可以被绕过（一条手写的 update 语句就能改写历史），所以不可变性
 * 由触发器保证：对留痕表的任何更新或删除都直接报错，应用没有豁免路径。
 *
 * 追加有两种执行方式。连接池能独占连接时（线上的 pg.Pool 都是），读链头与插入放在同一个
 * 事务里并按流加咨询锁：并发追加排队执行，后到者一定读到前者的新链头，不会丢记录。
 * 只能执行单条语句的池（测试桩）退回「读链头、插入、撞主键则重算重试」，竞争激烈时
 * 重试可能耗尽；留痕写入失败不得影响告警投递与人工处置，由调用方降级处理。
 */
import {
  sealTrailRecord,
  TRAIL_GENESIS,
  TRAIL_STREAM_PATTERN,
  verifyTrailChain,
  type TrailRecord,
  type TrailRecordInput,
  type TrailSubject,
  type TrailVerifyResult,
} from './loop-trail-chain.js';

export interface LoopTrailPool {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  /** 独占一个连接做事务，用完 release；pg.Pool 自带，测试桩可以没有。 */
  connect?: () => Promise<LoopTrailClient>;
}

export interface LoopTrailClient {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  release: () => void;
}

/** 追加一条记录所需的内容；序号与上一条哈希由存储按链头补齐。 */
export type LoopTrailAppend = Omit<TrailRecordInput, 'seq' | 'prevHash'>;

export const LOOP_TRAIL_TABLE = 'public.studio_alert_loop_trail';
export const LOOP_TRAIL_READ_LIMIT = 5_000;
const APPEND_ATTEMPTS = 3;

// 表名写死在语句里（不用变量插值）：仓库按文本核对「运行时建表与 tools/*.sql 同源」。
export const LOOP_TRAIL_DDL = `
create table if not exists public.studio_alert_loop_trail (
  stream text not null,
  seq integer not null,
  tenant_id text not null,
  prev_hash text not null,
  hash text not null,
  occurred_at timestamptz not null,
  action text not null,
  actor jsonb not null,
  subject jsonb not null,
  detail text,
  evidence jsonb,
  record jsonb not null,
  primary key (stream, seq)
);
create unique index if not exists studio_alert_loop_trail_hash_idx on public.studio_alert_loop_trail (hash);
create index if not exists studio_alert_loop_trail_subject_idx
  on public.studio_alert_loop_trail (tenant_id, (subject->>'kind'), (subject->>'key'), occurred_at desc);
create or replace function public.studio_alert_loop_trail_immutable() returns trigger as $trail$
begin
  raise exception 'loop_trail_immutable' using errcode = 'P0001';
end
$trail$ language plpgsql;
drop trigger if exists studio_alert_loop_trail_immutable on public.studio_alert_loop_trail;
create trigger studio_alert_loop_trail_immutable before update or delete on public.studio_alert_loop_trail
  for each row execute function public.studio_alert_loop_trail_immutable();
`;

let schemaReady: Promise<void> | null = null;

/** 表与不可变触发器都已就位。 */
const SCHEMA_READY_SQL = `select exists (
  select 1 from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = 'studio_alert_loop_trail'
     and t.tgname = 'studio_alert_loop_trail_immutable') as ready`;

/** 两个进程同时执行建表语句时会撞上的错误码：重复创建、序列化失败、锁等待超时。 */
const DDL_RETRY_CODES = new Set(['23505', '40001', '40P01', '42710', '42P07']);
const DDL_RETRY_DELAY_MS = 300;

/**
 * 评估器每轮是一个新进程，首次写留痕都会走到这里。真实连接池先探测结构是否已就位，
 * 已就位就不执行任何 DDL——否则每轮都要删掉再重建触发器（表级排他锁），并与同时启动的
 * 网页进程互相碰撞。只能执行单条语句的池（测试桩）直接执行幂等 DDL。
 */
async function applyLoopTrailSchema(pool: LoopTrailPool): Promise<void> {
  if (pool.connect) {
    const client = await pool.connect();
    try {
      if ((await client.query(SCHEMA_READY_SQL)).rows[0]?.ready === true) return;
    } finally {
      client.release();
    }
  }
  try {
    await pool.query(LOOP_TRAIL_DDL);
  } catch (error) {
    if (!DDL_RETRY_CODES.has(String((error as { code?: unknown } | null)?.code ?? ''))) throw error;
    // 另一个进程正在建同一套结构：等它提交后重跑，幂等 DDL 会得到同样的结果。
    await new Promise((resolve) => setTimeout(resolve, DDL_RETRY_DELAY_MS));
    await pool.query(LOOP_TRAIL_DDL);
  }
}

export function ensureLoopTrailSchema(pool: LoopTrailPool): Promise<void> {
  if (!schemaReady) {
    schemaReady = applyLoopTrailSchema(pool).then(() => undefined).catch((error: unknown) => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}

/** 仅供测试：丢弃已就绪的建表缓存，使下一次写入重新执行幂等 DDL。 */
export function resetLoopTrailSchemaForTest(): void {
  schemaReady = null;
}

/** 流标识：`<类别>:<对象键>`。对象键含空白或类别不合法时抛错，不写入无法校验的流。 */
export function loopTrailStream(kind: string, key: string): string {
  const stream = `${kind}:${key}`;
  if (!TRAIL_STREAM_PATTERN.test(stream)) throw new Error(`invalid_loop_trail_stream:${kind}`);
  return stream;
}

function lastRow(rows: Array<Record<string, unknown>>): { seq: number; hash: string } | null {
  const row = rows[0];
  if (!row) return null;
  return { seq: Number(row.seq), hash: String(row.hash) };
}

const HEAD_SQL = `select seq, hash from ${LOOP_TRAIL_TABLE} where stream = $1 order by seq desc limit 1`;
const INSERT_SQL = `insert into ${LOOP_TRAIL_TABLE}
  (stream, seq, tenant_id, prev_hash, hash, occurred_at, action, actor, subject, detail, evidence, record)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`;

function sealAfter(head: { seq: number; hash: string } | null, input: LoopTrailAppend): TrailRecord {
  return sealTrailRecord({ ...input, seq: (head?.seq ?? 0) + 1, prevHash: head?.hash ?? TRAIL_GENESIS });
}

function insertParams(record: TrailRecord): unknown[] {
  return [
    record.stream, record.seq, record.subject.tenantId ?? 'platform', record.prevHash, record.hash,
    record.at, record.action, JSON.stringify(record.actor), JSON.stringify(record.subject),
    record.detail ?? null, record.evidence ? JSON.stringify(record.evidence) : null, JSON.stringify(record),
  ];
}

/** 读链头与插入同在一个事务里，并按流加咨询锁：同流的并发追加串行执行，后到者读到的是新链头。 */
async function appendLocked(pool: LoopTrailPool, input: LoopTrailAppend): Promise<TrailRecord> {
  const client = await pool.connect!();
  try {
    await client.query('begin');
    try {
      await client.query('select pg_advisory_xact_lock(hashtext($1)::bigint)', [input.stream]);
      const head = lastRow((await client.query(HEAD_SQL, [input.stream])).rows);
      const record = sealAfter(head, input);
      await client.query(INSERT_SQL, insertParams(record));
      await client.query('commit');
      return record;
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    }
  } finally {
    client.release();
  }
}

/** 没有独占连接可用时的追加：并发追加撞上主键 (stream, seq) 就按最新链头重算后重试，耗尽则抛出最后一次的错误。 */
async function appendWithRetry(pool: LoopTrailPool, input: LoopTrailAppend): Promise<TrailRecord> {
  let lastError: unknown;
  for (let attempt = 0; attempt < APPEND_ATTEMPTS; attempt += 1) {
    const head = lastRow((await pool.query(HEAD_SQL, [input.stream])).rows);
    const record = sealAfter(head, input);
    try {
      await pool.query(INSERT_SQL, insertParams(record));
      return record;
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '23505') { lastError = error; continue; }
      throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('loop_trail_append_conflict');
}

/** 在流尾追加一条记录并返回封印后的记录。 */
export async function appendLoopTrail(pool: LoopTrailPool, input: LoopTrailAppend): Promise<TrailRecord> {
  await ensureLoopTrailSchema(pool);
  return pool.connect ? appendLocked(pool, input) : appendWithRetry(pool, input);
}

/** 按发生顺序读取一条流上的记录；超出读取上限时只返回最早的若干条，调用方据 verify 结果判断。 */
export async function readLoopTrail(pool: LoopTrailPool, stream: string, limit = LOOP_TRAIL_READ_LIMIT): Promise<TrailRecord[]> {
  const rows = (await pool.query(
    `select record from ${LOOP_TRAIL_TABLE} where stream = $1 order by seq asc limit $2`,
    [stream, Math.max(1, Math.min(LOOP_TRAIL_READ_LIMIT, Math.floor(limit)))],
  )).rows;
  return rows.map((row) => row.record as TrailRecord);
}

/** 从数据库读回整条流并校验哈希链。 */
export async function verifyLoopTrail(pool: LoopTrailPool, stream: string): Promise<TrailVerifyResult> {
  return verifyTrailChain(await readLoopTrail(pool, stream));
}

/** 按主体查找流：同一事故的流标识是稳定的，但这里允许在不知道流名时反查。 */
export async function findLoopTrailStreams(
  pool: LoopTrailPool,
  subject: Pick<TrailSubject, 'kind' | 'key'> & { tenantId?: string },
): Promise<string[]> {
  const rows = (await pool.query(
    `select distinct stream from ${LOOP_TRAIL_TABLE}
      where subject->>'kind' = $1 and subject->>'key' = $2 and ($3::text is null or tenant_id = $3)
      order by stream asc`,
    [subject.kind, subject.key, subject.tenantId ?? null],
  )).rows;
  return rows.map((row) => String(row.stream));
}
