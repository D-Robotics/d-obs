/**
 * 边缘设备注册与心跳（机器人/板级设备面）。
 *
 * 设备是一等公民：每台设备有独立 256-bit token（库内只存 sha256，明文只在
 * 签发/轮换响应出现一次）、租户归属、labels 与最近心跳。心跳批量携带样本
 * （CPU/内存/温度/BPU 等任意有限数值键），边缘侧弱网时可在本地缓冲补传。
 *
 * 表结构与 tools/observability-signals-schema.sql 同源；store 首次写入时执行
 * 相同的幂等 DDL。样本保留与 logs/metrics 同参数
 * （RDK_OBSERVABILITY_SIGNAL_RETENTION_DAYS，默认 14 天）。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { sharedPool } from '../pg-shared-pool.js';
import { queryDeviceSamplesFromTsdb, writeDeviceSamplesToTsdb } from './device-tsdb.js';

export const DEVICE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const METRIC_KEY_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_.]{0,63}$/;
const MAX_METRICS_PER_SAMPLE = 64;
const MAX_SAMPLES_PER_HEARTBEAT = 240;
/** 样本时间戳允许的最大回填窗口与未来偏移（补传/时钟漂移容忍）。 */
const MAX_BACKFILL_MS = 7 * 24 * 60 * 60_000;
const MAX_FUTURE_MS = 5 * 60_000;

export type DeviceRecord = {
  deviceId: string;
  displayName: string;
  tenantId: string;
  model: string;
  firmware: string;
  agentVersion: string;
  labels: Record<string, unknown>;
  status: 'active' | 'disabled';
  createdAt: string;
  lastSeenAt: string | null;
  online: boolean;
};

type Pool = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

let poolReady: Promise<Pool> | null = null;
async function pool(): Promise<Pool> {
  const connectionString = String(process.env.RDK_CHAT_CREDITS_DB_URL ?? '').trim();
  if (!connectionString) throw new Error('central database is not configured');
  if (!poolReady) {
    poolReady = (async () => {
      return sharedPool(connectionString);
    })().catch((error) => {
      poolReady = null;
      throw error;
    });
  }
  return poolReady;
}

const ENSURE_SCHEMA_SQL = `
create table if not exists public.studio_devices (
  device_id text primary key,
  display_name text not null default '',
  token_hash text not null unique,
  tenant_id text not null default 'platform',
  model text not null default '',
  firmware text not null default '',
  agent_version text not null default '',
  labels jsonb not null default '{}'::jsonb,
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_at timestamptz not null default now(),
  created_by text not null default '',
  last_seen_at timestamptz null,
  last_ip text null
);
create table if not exists public.studio_device_samples (
  device_id text not null,
  ts_ms bigint not null,
  metrics jsonb not null default '{}'::jsonb,
  primary key (device_id, ts_ms)
);
create table if not exists public.studio_device_commands (
  id uuid primary key default gen_random_uuid(),
  device_id text not null,
  type text not null check (type in ('ping', 'set-interval', 'update-agent', 'capture-burst', 'snapshot', 'restart-service')),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'delivered', 'ok', 'failed')),
  result text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  delivered_at timestamptz null,
  done_at timestamptz null
);
create index if not exists studio_device_commands_device_idx
  on public.studio_device_commands (device_id, created_at desc);
`;

let schemaReady: Promise<void> | null = null;
async function ensureSchema(p: Pool): Promise<void> {
  if (!schemaReady) {
    // 建表 + 列/约束升级一次性串行完成；否则每个请求都 drop/add 约束，并发时会撞 duplicate_object
    // 把 /commands 等接口打成 503（并发 samples/命令请求下可稳定复现）。
    schemaReady = (async () => {
      await p.query(ENSURE_SCHEMA_SQL);
      // Upgrade devices created before agent version reporting was introduced.
      await p.query(`alter table public.studio_devices add column if not exists agent_version text not null default ''`);
      await p.query(`alter table public.studio_devices add column if not exists heartbeat_interval_seconds integer`);
      // Upgrade command type constraint on databases created before remote capture/snapshot/restart existed.
      await p.query(`alter table public.studio_device_commands drop constraint if exists studio_device_commands_type_check`);
      await p.query(
        `alter table public.studio_device_commands
           add constraint studio_device_commands_type_check
           check (type in ('ping', 'set-interval', 'update-agent', 'capture-burst', 'snapshot', 'restart-service'))`,
      );
    })().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  await schemaReady;
}

function offlineMinutes(): number {
  const configured = Number(process.env.RDK_DEVICE_OFFLINE_MINUTES ?? '');
  if (!Number.isFinite(configured)) return 5;
  return Math.max(1, Math.min(120, Math.floor(configured)));
}

export function signalRetentionDays(): number {
  const configured = Number(process.env.RDK_OBSERVABILITY_SIGNAL_RETENTION_DAYS ?? '');
  if (!Number.isFinite(configured)) return 14;
  return Math.max(1, Math.min(365, Math.floor(configured)));
}

const CLEANUP_INTERVAL_MS = 30 * 60_000;
let lastCleanupAt = 0;

function maybeCleanupExpiredSamples(): void {
  if (Date.now() - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  lastCleanupAt = Date.now();
  void pool()
    .then((p) => p.query(
      `delete from public.studio_device_samples
       where ts_ms < (extract(epoch from now()) * 1000 - $1::bigint * 86400000)`,
      [String(signalRetentionDays())],
    ))
    .catch(() => undefined);
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\0/g, '').trim().slice(0, max) : '';
}

function parseLabels(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 16)) {
    const normalizedKey = cleanText(key, 64);
    if (!normalizedKey) continue;
    if (typeof entry === 'string') result[normalizedKey] = cleanText(entry, 120);
    else if (typeof entry === 'number' && Number.isFinite(entry)) result[normalizedKey] = entry;
    else if (typeof entry === 'boolean') result[normalizedKey] = entry;
  }
  return result;
}

/**
 * 读取路径的样本指标解析：保留全部合法数值键（上限与写路径一致 64 个）。
 * 不能用 parseLabels——它是给设备 labels 用的，最多 16 个键，会把样本指标悄悄截断。
 */
export function parseSampleMetrics(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(result).length >= MAX_METRICS_PER_SAMPLE) break;
    if (!METRIC_KEY_PATTERN.test(key)) continue;
    const numeric = Number(entry);
    if (!Number.isFinite(numeric)) continue;
    result[key] = numeric;
  }
  return result;
}

function deviceOnline(lastSeenAt: Date | string | null): boolean {
  if (!lastSeenAt) return false;
  const timestamp = lastSeenAt instanceof Date ? lastSeenAt.getTime() : Date.parse(lastSeenAt);
  if (!Number.isFinite(timestamp)) return false;
  return Date.now() - timestamp <= offlineMinutes() * 60_000;
}

function rowToDevice(row: Record<string, unknown>): DeviceRecord {
  const lastSeen = row.last_seen_at instanceof Date ? row.last_seen_at.toISOString() : row.last_seen_at ? String(row.last_seen_at) : null;
  return {
    deviceId: String(row.device_id ?? ''),
    displayName: String(row.display_name ?? ''),
    tenantId: String(row.tenant_id ?? 'platform'),
    model: String(row.model ?? ''),
    firmware: String(row.firmware ?? ''),
    agentVersion: String(row.agent_version ?? ''),
    labels: parseLabels(row.labels),
    status: row.status === 'disabled' ? 'disabled' : 'active',
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ''),
    lastSeenAt: lastSeen,
    online: deviceOnline(lastSeen),
  };
}

export type RegisterDeviceInput = {
  deviceId: string;
  displayName?: string;
  tenantId?: string;
  model?: string;
  labels?: unknown;
  createdBy?: string;
};

export async function registerDevice(input: RegisterDeviceInput): Promise<{ device: DeviceRecord; token: string }> {
  const deviceId = cleanText(input.deviceId, 64);
  if (!DEVICE_ID_PATTERN.test(deviceId)) throw new Error('invalid_device_id');
  const token = randomBytes(32).toString('hex');
  const p = await pool();
  await ensureSchema(p);
  const result = await p.query(
    `insert into public.studio_devices (device_id, display_name, token_hash, tenant_id, model, labels, created_by)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7)
     on conflict (device_id) do update set
       display_name = excluded.display_name,
       token_hash = excluded.token_hash,
       model = excluded.model,
       labels = excluded.labels,
       status = 'active'
     returning *`,
    [
      deviceId,
      cleanText(input.displayName, 120) || deviceId,
      hashToken(token),
      cleanText(input.tenantId, 40) || 'platform',
      cleanText(input.model, 80),
      JSON.stringify(parseLabels(input.labels)),
      cleanText(input.createdBy, 120) || 'admin',
    ],
  );
  return { device: rowToDevice(result.rows[0] ?? {}), token };
}

export async function rotateDeviceToken(deviceId: string): Promise<{ device: DeviceRecord; token: string }> {
  const id = cleanText(deviceId, 64);
  const token = randomBytes(32).toString('hex');
  const p = await pool();
  await ensureSchema(p);
  const result = await p.query(
    `update public.studio_devices set token_hash = $2 where device_id = $1 returning *`,
    [id, hashToken(token)],
  );
  if (!result.rows.length) throw new Error('device_not_found');
  return { device: rowToDevice(result.rows[0]), token };
}

export async function setDeviceStatus(deviceId: string, status: 'active' | 'disabled'): Promise<DeviceRecord> {
  const id = cleanText(deviceId, 64);
  const p = await pool();
  await ensureSchema(p);
  const result = await p.query(
    `update public.studio_devices set status = $2 where device_id = $1 returning *`,
    [id, status],
  );
  if (!result.rows.length) throw new Error('device_not_found');
  return rowToDevice(result.rows[0]);
}

export async function listDevices(tenantId?: string): Promise<DeviceRecord[]> {
  const p = await pool();
  await ensureSchema(p);
  const params: unknown[] = [];
  let where = '';
  if (tenantId) {
    params.push(cleanText(tenantId, 40));
    where = 'where tenant_id = $1';
  }
  const result = await p.query(
    `select * from public.studio_devices ${where} order by last_seen_at desc nulls last, device_id limit 500`,
    params,
  );
  return result.rows.map(rowToDevice);
}

// 设备 token 哈希查找带 60s 缓存：心跳每分钟一次，避免每次都打库。
const tokenCache = new Map<string, { deviceId: string; expiresAt: number }>();

function cachedDeviceIdForToken(tokenHash: string): string | null {
  const hit = tokenCache.get(tokenHash);
  if (hit && hit.expiresAt > Date.now()) return hit.deviceId;
  if (hit) tokenCache.delete(tokenHash);
  return null;
}

/** 心跳身份解析：64-hex token → device_id。无效/停用/未知一律 null（fail-closed）。 */
export async function resolveDeviceIdentity(token: unknown): Promise<string | null> {
  const presented = cleanText(token, 64);
  if (!/^[a-f0-9]{64}$/i.test(presented)) return null;
  const tokenHash = hashToken(presented);
  const cached = cachedDeviceIdForToken(tokenHash);
  if (cached) return cached;
  const p = await pool();
  await ensureSchema(p);
  const result = await p.query(
    `select device_id from public.studio_devices where token_hash = $1 and status = 'active' limit 1`,
    [tokenHash],
  );
  const deviceId = result.rows[0] ? String(result.rows[0].device_id) : null;
  if (deviceId) tokenCache.set(tokenHash, { deviceId, expiresAt: Date.now() + 60_000 });
  return deviceId;
}

export function invalidateDeviceTokenCache(): void {
  tokenCache.clear();
}

export type HeartbeatSample = { ts: number; metrics: Record<string, number> };
export type DeviceHeartbeat = {
  model: string;
  firmware: string;
  agentVersion: string;
  /** agent 自报的心跳间隔（秒），用于断网新鲜度判定；旧版 agent 不传时为 null */
  intervalSeconds: number | null;
  samples: HeartbeatSample[];
};

/** 心跳体解析：样本键/值全部受限；时间戳允许补传回填，拒绝远未来与超窗。 */
export function parseDeviceHeartbeat(value: unknown): DeviceHeartbeat | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const rawSamples = Array.isArray(input.samples) ? input.samples : [];
  const now = Date.now();
  const samples: HeartbeatSample[] = [];
  const seen = new Set<number>();
  for (const raw of rawSamples.slice(0, MAX_SAMPLES_PER_HEARTBEAT)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const ts = Math.trunc(Number(row.ts));
    if (!Number.isFinite(ts) || ts > now + MAX_FUTURE_MS || ts < now - MAX_BACKFILL_MS) continue;
    if (seen.has(ts)) continue;
    const rawMetrics = row.metrics && typeof row.metrics === 'object' && !Array.isArray(row.metrics)
      ? row.metrics as Record<string, unknown>
      : {};
    const metrics: Record<string, number> = {};
    for (const [key, entry] of Object.entries(rawMetrics)) {
      if (!METRIC_KEY_PATTERN.test(key) || Object.keys(metrics).length >= MAX_METRICS_PER_SAMPLE) continue;
      const numeric = Number(entry);
      if (!Number.isFinite(numeric)) continue;
      metrics[key] = Math.max(-1e12, Math.min(1e12, Math.round(numeric * 1e6) / 1e6));
    }
    if (!Object.keys(metrics).length) continue;
    seen.add(ts);
    samples.push({ ts, metrics });
  }
  const intervalRaw = Number(input.intervalSeconds);
  const intervalSeconds = Number.isFinite(intervalRaw) && intervalRaw >= 1 && intervalRaw <= 3600
    ? Math.round(intervalRaw)
    : null;
  return {
    model: cleanText(input.model, 80),
    firmware: cleanText(input.firmware, 80),
    agentVersion: cleanText(input.agentVersion, 40),
    intervalSeconds,
    samples,
  };
}

export async function recordDeviceHeartbeat(
  deviceId: string,
  heartbeat: DeviceHeartbeat,
  clientIp: string,
): Promise<{ accepted: number }> {
  const p = await pool();
  await ensureSchema(p);
  maybeCleanupExpiredSamples();
  const latest = heartbeat.samples.at(-1);
  const updated = await p.query(
    `update public.studio_devices
     set last_seen_at = now(),
         last_ip = $2,
         model = case when $3 <> '' then $3 else model end,
         firmware = case when $4 <> '' then $4 else firmware end,
         agent_version = case when $5 <> '' then $5 else agent_version end,
         heartbeat_interval_seconds = coalesce($6, heartbeat_interval_seconds)
     where device_id = $1
     returning tenant_id`,
    [cleanText(deviceId, 64), cleanText(clientIp, 64), heartbeat.model, heartbeat.firmware, heartbeat.agentVersion, heartbeat.intervalSeconds],
  );
  const tenantId = updated.rows?.[0]?.tenant_id ? String(updated.rows[0].tenant_id) : '';
  if (tokenCache.size > 4_096) tokenCache.clear();
  let accepted = 0;
  const CHUNK = 120;
  for (let offset = 0; offset < heartbeat.samples.length; offset += CHUNK) {
    const chunk = heartbeat.samples.slice(offset, offset + CHUNK);
    const values: string[] = [];
    const params: unknown[] = [];
    chunk.forEach((sample, index) => {
      const base = index * 3;
      values.push(`($${base + 1}, $${base + 2}, $${base + 3}::jsonb)`);
      params.push(deviceId, sample.ts, JSON.stringify(sample.metrics));
    });
    const result = await p.query(
      `insert into public.studio_device_samples (device_id, ts_ms, metrics)
       values ${values.join(',')}
       on conflict (device_id, ts_ms) do update set metrics = public.studio_device_samples.metrics || excluded.metrics`,
      params,
    );
    accepted += result.rows.length || chunk.length;
  }
  // 时序库接入（VictoriaMetrics/Prometheus 兼容）：best-effort 异步写一份全分辨率历史，
  // 未配置或失败时静默忽略，不影响心跳响应与 PostgreSQL 主链路。
  void writeDeviceSamplesToTsdb(heartbeat.samples, {
    deviceId,
    tenantId,
    model: heartbeat.model,
    firmware: heartbeat.firmware,
    agentVersion: heartbeat.agentVersion,
  }).catch(() => undefined);
  return { accepted };
}

export type DeviceSamplePoint = { ts: number; metrics: Record<string, number> };

export type DeviceMetricSnapshot = {
  device: DeviceRecord;
  sampleTs: number | null;
  metrics: Record<string, number>;
};

/**
 * 读取每台边缘设备的最新样本，供 Prometheus 的端侧数据域使用。
 * 查询只返回每台设备一行，避免把设备历史样本重新灌入 Prometheus。
 */
export async function listDeviceMetricSnapshots(tenantId?: string): Promise<DeviceMetricSnapshot[]> {
  const p = await pool();
  await ensureSchema(p);
  const params: unknown[] = [];
  let deviceWhere = '';
  if (tenantId) {
    params.push(cleanText(tenantId, 40));
    deviceWhere = 'where d.tenant_id = $1';
  }
  const result = await p.query(
    `with latest as (
       select distinct on (s.device_id) s.device_id, s.ts_ms, s.metrics
         from public.studio_device_samples s
         join public.studio_devices d on d.device_id = s.device_id
        ${deviceWhere}
        order by s.device_id, s.ts_ms desc
     )
     select d.*, latest.ts_ms as sample_ts, latest.metrics as sample_metrics
       from public.studio_devices d
       left join latest on latest.device_id = d.device_id
      ${deviceWhere}
      order by d.device_id
      limit 500`,
    params,
  );
  return result.rows.map((row) => {
    return {
      device: rowToDevice(row),
      sampleTs: Number.isFinite(Number(row.sample_ts)) ? Number(row.sample_ts) : null,
      metrics: parseSampleMetrics(row.sample_metrics),
    };
  });
}

export type DeviceSampleFreshness = {
  lastSampleTs: number | null;
  ageMs: number | null;
  expectedIntervalMs: number | null;
  staleAfterMs: number;
  missedBeats: number | null;
  stale: boolean;
};

export type DeviceFreshnessOptions = {
  /** 判定 stale 的心跳间隔倍数（默认 2.5，环境变量 RDK_DEVICE_STALE_FACTOR）。 */
  staleFactor?: number;
  /** stale 阈值下限（毫秒，默认 10000，环境变量 RDK_DEVICE_STALE_MIN_MS）。 */
  minStaleMs?: number;
};

function clampFreshnessOptions(options: DeviceFreshnessOptions = {}): Required<DeviceFreshnessOptions> {
  const factorRaw = Number(options.staleFactor);
  const minRaw = Number(options.minStaleMs);
  const staleFactor = Number.isFinite(factorRaw) && factorRaw > 0
    ? Math.min(10, Math.max(1, factorRaw))
    : 2.5;
  const minStaleMs = Number.isFinite(minRaw) && minRaw > 0
    ? Math.min(600_000, Math.max(1_000, Math.round(minRaw)))
    : 10_000;
  return { staleFactor, minStaleMs };
}

function freshnessOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): DeviceFreshnessOptions {
  return {
    staleFactor: Number(env.RDK_DEVICE_STALE_FACTOR),
    minStaleMs: Number(env.RDK_DEVICE_STALE_MIN_MS),
  };
}

/**
 * 由最近样本时间戳推算心跳新鲜度（纯函数）。
 * 数据面在断网期没有任何新样本，轮询方靠 ageMs/stale/missedBeats 就能判别「设备失联」，
 * 不用等 5 分钟的 online 超时；expectedIntervalMs 取最近相邻间隔的中位数（抗单次卡顿）。
 */
export function summarizeSampleFreshness(
  stamps: number[],
  nowMs: number,
  preferredIntervalMs?: number | null,
  options: DeviceFreshnessOptions = {},
): DeviceSampleFreshness {
  const sorted = [...stamps].filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) {
    return { lastSampleTs: null, ageMs: null, expectedIntervalMs: null, staleAfterMs: 60_000, missedBeats: null, stale: true };
  }
  const lastSampleTs = Math.trunc(sorted[sorted.length - 1]);
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i] - sorted[i - 1];
    if (gap > 0) gaps.push(gap);
  }
  gaps.sort((a, b) => a - b);
  const median = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
  const preferred = preferredIntervalMs && Number.isFinite(preferredIntervalMs) && preferredIntervalMs >= 1000
    ? Math.min(3_600_000, Math.round(preferredIntervalMs))
    : null;
  const expectedIntervalMs = preferred ??
    (median && median >= 1000 ? Math.min(3_600_000, Math.max(1000, Math.round(median / 1000) * 1000)) : null);
  const ageMs = Math.max(0, Math.round(nowMs - lastSampleTs));
  const { staleFactor, minStaleMs } = clampFreshnessOptions(options);
  const staleAfterMs = expectedIntervalMs ? Math.max(Math.round(expectedIntervalMs * staleFactor), minStaleMs) : 60_000;
  const missedBeats = expectedIntervalMs ? Math.max(0, Math.floor(ageMs / expectedIntervalMs) - 1) : null;
  return { lastSampleTs, ageMs, expectedIntervalMs, staleAfterMs, missedBeats, stale: ageMs > staleAfterMs };
}

/**
 * 读取设备最近样本的新鲜度（按 PostgreSQL 最近 12 条样本时间戳，不走查询栅格，
 * 避免时序库 query_range 的前值铺平掩盖心跳缺口）。
 */
export async function getDeviceSampleFreshness(deviceId: string, nowMs = Date.now()): Promise<DeviceSampleFreshness> {
  const p = await pool();
  await ensureSchema(p);
  const id = cleanText(deviceId, 64);
  const [result, device] = await Promise.all([
    p.query(`select ts_ms from public.studio_device_samples where device_id = $1 order by ts_ms desc limit 12`, [id]),
    p.query(`select heartbeat_interval_seconds from public.studio_devices where device_id = $1 limit 1`, [id]),
  ]);
  const stamps = (result.rows ?? []).map((row) => Number(row.ts_ms));
  const intervalSeconds = Number(device.rows?.[0]?.heartbeat_interval_seconds);
  const preferred = Number.isFinite(intervalSeconds) && intervalSeconds >= 1 ? intervalSeconds * 1000 : null;
  return summarizeSampleFreshness(stamps, nowMs, preferred, freshnessOptionsFromEnv());
}

export async function queryDeviceSamples(
  deviceId: string,
  options: { fromMs: number; toMs: number; maxPoints?: number },
): Promise<DeviceSamplePoint[]> {
  // 优先从开源时序库读全分辨率历史；未配置、无数据或查询失败时回退 PostgreSQL。
  try {
    const fromTsdb = await queryDeviceSamplesFromTsdb(deviceId, options);
    if (fromTsdb && fromTsdb.length) return fromTsdb;
  } catch {
    // 时序库不可用时保持原有 PostgreSQL 行为
  }
  const p = await pool();
  await ensureSchema(p);
  const maxPoints = Math.max(20, Math.min(500, Math.floor(options.maxPoints ?? 240)));
  const bucketMs = Math.max(1, Math.ceil((options.toMs - options.fromMs) / maxPoints));
  // 键级均值聚合下推到 SQL：jsonb_each_text 展开 → 按（桶,键）avg → jsonb_object_agg
  // 还原。设备样本每行最多 64 个键，原始行先截断在 20000，组合键数有界。
  const result = await p.query(
    `with raw as (
       select (floor(ts_ms / $2::bigint) * $2::bigint)::bigint as b, metrics
         from public.studio_device_samples
        where device_id = $1 and ts_ms >= $3 and ts_ms <= $4
        order by ts_ms
        limit 20000
     ), pairs as (
       select raw.b, kv.key as metric_key, avg(kv.value::double precision) as metric_value
         from raw cross join lateral jsonb_each_text(raw.metrics) as kv(key, value)
        where kv.value ~ '^-?[0-9]+(\\.[0-9]+)?([eE][-+]?[0-9]+)?$'
        group by raw.b, kv.key
     )
     select b as bucket_ts, jsonb_object_agg(metric_key, round(metric_value::numeric, 6)) as metrics
       from pairs
      group by b
      order by b`,
    [cleanText(deviceId, 64), bucketMs, Math.trunc(options.fromMs), Math.trunc(options.toMs)],
  );
  return result.rows.map((row) => {
    return { ts: Number(row.bucket_ts), metrics: parseSampleMetrics(row.metrics) };
  });
}

/** 签发时的明文 token 常量时间自检（仅测试与自检用）。 */
export function deviceTokenMatches(presented: string, tokenHash: string): boolean {
  const a = Buffer.from(hashToken(presented));
  const b = Buffer.from(tokenHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- 下行命令通道（ping / set-interval / update-agent / capture-burst / snapshot / restart-service，不做任意 exec） ----

export const DEVICE_COMMAND_TYPES = [
  'ping',
  'set-interval',
  'update-agent',
  'capture-burst',
  'snapshot',
  'restart-service',
] as const;
export type DeviceCommandType = (typeof DEVICE_COMMAND_TYPES)[number];

export type DeviceCommandRecord = {
  id: string;
  deviceId: string;
  type: DeviceCommandType;
  payload: Record<string, unknown>;
  status: 'pending' | 'delivered' | 'ok' | 'failed';
  result: string;
  createdBy: string;
  createdAt: string;
  deliveredAt: string | null;
  doneAt: string | null;
};

export function normalizeCommandPayload(
  type: DeviceCommandType,
  payload: unknown,
): Record<string, unknown> | null {
  const input = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  if (type === 'ping') return {};
  if (type === 'set-interval') {
    const intervalSeconds = Math.trunc(Number(input.intervalSeconds));
    if (!Number.isFinite(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 3600) return null;
    return { intervalSeconds };
  }
  if (type === 'capture-burst') {
    const raw = input.seconds === undefined ? 30 : Number(input.seconds);
    if (!Number.isFinite(raw) || raw < 1 || raw > 120) return null;
    return { seconds: Math.round(raw) };
  }
  if (type === 'snapshot') return {};
  if (type === 'restart-service') {
    const unit = typeof input.unit === 'string' ? input.unit.trim() : '';
    // 只允许重启 RDK / d-obs 相关服务，与板端 agent 白名单保持一致；不接受任意 unit
    const allowed = /^rdk-[a-z0-9][a-z0-9._-]{0,48}$/.test(unit)
      || /^rdk-edge-agent@[a-z0-9][a-z0-9._-]{0,63}$/.test(unit)
      || /^d-obs-[a-z0-9][a-z0-9._-]{0,48}$/.test(unit)
      || unit === 'systemd-timesyncd';
    if (!allowed) return null;
    return { unit };
  }
  return {}; // update-agent：始终拉取服务端当前 agent 脚本，不接受客户端参数
}

function rowToCommand(row: Record<string, unknown>): DeviceCommandRecord {
  const payload = row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
    ? row.payload as Record<string, unknown>
    : {};
  return {
    id: String(row.id ?? ''),
    deviceId: String(row.device_id ?? ''),
    type: String(row.type ?? '') as DeviceCommandType,
    payload,
    status: String(row.status ?? 'pending') as DeviceCommandRecord['status'],
    result: String(row.result ?? ''),
    createdBy: String(row.created_by ?? ''),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ''),
    deliveredAt: row.delivered_at instanceof Date ? row.delivered_at.toISOString() : null,
    doneAt: row.done_at instanceof Date ? row.done_at.toISOString() : null,
  };
}

export async function createDeviceCommand(input: {
  deviceId: string;
  type: string;
  payload?: unknown;
  createdBy: string;
}): Promise<DeviceCommandRecord> {
  if (!DEVICE_COMMAND_TYPES.includes(input.type as DeviceCommandType)) {
    throw new Error('invalid_command_type');
  }
  const type = input.type as DeviceCommandType;
  const payload = normalizeCommandPayload(type, input.payload);
  if (payload === null) throw new Error('invalid_command_payload');
  const p = await pool();
  await ensureSchema(p);
  const result = await p.query(
    `insert into public.studio_device_commands (device_id, type, payload, created_by)
     values ($1, $2, $3::jsonb, $4) returning *`,
    [input.deviceId, type, JSON.stringify(payload), input.createdBy],
  );
  return rowToCommand(result.rows[0] ?? {});
}

/** 设备认领待执行命令：pending → delivered（设备凭 token 调用，已按设备隔离）。 */
export async function claimDeviceCommands(deviceId: string, limit = 10): Promise<DeviceCommandRecord[]> {
  const p = await pool();
  await ensureSchema(p);
  // A device can disappear after claiming a command. Requeue stale deliveries
  // so a transient reboot does not leave fleet actions stuck forever.
  await p.query(
    `update public.studio_device_commands
        set status = 'pending', delivered_at = null
      where device_id = $1 and status = 'delivered'
        and delivered_at < now() - interval '10 minutes'`,
    [deviceId],
  );
  const claimable = await p.query(
    `with claimable as (
       select id from public.studio_device_commands
       where device_id = $1 and status = 'pending'
       order by created_at, id
       for update skip locked
       limit $2
     )
     update public.studio_device_commands as command
     set status = 'delivered', delivered_at = now()
     from claimable
     where command.id = claimable.id and command.status = 'pending'
     returning command.*`,
    [deviceId, Math.max(1, Math.min(20, limit))],
  );
  return claimable.rows.map(rowToCommand);
}

export async function ackDeviceCommand(input: {
  deviceId: string;
  commandId: string;
  status: string;
  result?: string;
}): Promise<DeviceCommandRecord | null> {
  if (input.status !== 'ok' && input.status !== 'failed') throw new Error('invalid_command_status');
  const p = await pool();
  await ensureSchema(p);
  const result = await p.query(
    `update public.studio_device_commands
     set status = $3, result = $4, done_at = now()
     where id = $2 and device_id = $1 and status = 'delivered'
     returning *`,
    [input.deviceId, input.commandId, input.status, String(input.result ?? '').slice(0, 300)],
  );
  return result.rows[0] ? rowToCommand(result.rows[0]) : null;
}

export async function listDeviceCommands(deviceId: string, limit = 50): Promise<DeviceCommandRecord[]> {
  const p = await pool();
  await ensureSchema(p);
  const result = await p.query(
    `select * from public.studio_device_commands
     where device_id = $1
     order by created_at desc
     limit $2`,
    [deviceId, Math.max(1, Math.min(200, limit))],
  );
  return result.rows.map(rowToCommand);
}
