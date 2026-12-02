import { otlpIntakeCounters } from '../observability/ai-ecosystem-metrics.js';

type Pool = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };
const signals = {
  traces: { table: 'studio_trace_spans', label: '链路', view: 'traces' },
  logs: { table: 'studio_observability_logs', label: '日志', view: 'signals/logs' },
  metrics: { table: 'studio_observability_metric_samples', label: '指标', view: 'signals/metrics' },
} as const;
type Signal = keyof typeof signals;
type Persistence = 'storage-off' | 'unknown' | 'awaiting-data' | 'committed' | 'older-record' | 'ready';
type Diagnostic = {
  signal: Signal; label: string; view: string; received: number | null; accepted: number;
  rejected: number | null; requestErrors: number; persistence: Persistence; lastPersistedAt: string | null;
};
let pool: Promise<Pool> | undefined;
let cache: { at: number; receipts: Promise<Record<Signal, StoredReceipt>> } | undefined;
type StoredReceipt = { ready: boolean | null; lastAt: string | null };
const noRead = { ready: null, lastAt: null };

async function getPool(connectionString: string): Promise<Pool> {
  pool ??= import('pg' as string).then((module) => {
    const Pool = module.default.Pool as new (input: object) => Pool;
    return new Pool({ connectionString, max: 2, statement_timeout: 2_000, connectionTimeoutMillis: 2_000 });
  }).catch((error) => { pool = undefined; throw error; });
  return pool;
}

async function readPersistedReceipts(connectionString: string): Promise<Record<Signal, StoredReceipt>> {
  const p = await getPool(connectionString);
  const result = await p.query(`select
    to_regclass('public.studio_trace_spans') is not null as traces,
    to_regclass('public.studio_observability_logs') is not null as logs,
    to_regclass('public.studio_observability_metric_samples') is not null as metrics`);
  const tables = result.rows[0] ?? {};
  const receipt = async (kind: Signal): Promise<StoredReceipt> => {
    if (tables[kind] !== true) return { ready: false, lastAt: null };
    try {
      const { rows } = await p.query(
        kind === 'metrics'
          ? `select to_timestamp(max(latest.ts_ms) / 1000.0) as received_at
               from public.studio_observability_metric_series s
               cross join lateral (select ts_ms from public.studio_observability_metric_samples m
                 where m.series_id=s.series_id order by ts_ms desc limit 1) latest`
          : `select received_at from public.${signals[kind].table} order by received_at desc limit 1`,
      );
      const value = rows[0]?.received_at;
      const ts = value instanceof Date ? value.getTime() : Date.parse(String(value ?? ''));
      return { ready: true, lastAt: Number.isFinite(ts) ? new Date(ts).toISOString() : null };
    } catch { return noRead; }
  };
  const [traces, logs, metrics] = await Promise.all([receipt('traces'), receipt('logs'), receipt('metrics')]);
  return { traces, logs, metrics };
}

export function projectCollectionReceipts(
  configured: boolean,
  intake: ReturnType<typeof otlpIntakeCounters>,
  receipts: Record<Signal, StoredReceipt>,
  now: number,
): Diagnostic[] {
  return (Object.keys(signals) as Signal[]).map((signal) => {
    const { label, view } = signals[signal];
    const { ready, lastAt } = receipts[signal];
    const observation = intake[signal];
    let persistence: Persistence;
    if (!configured) persistence = 'storage-off';
    else if (ready === null) persistence = 'unknown';
    else if (lastAt && Date.parse(lastAt) > now + 30_000) persistence = 'unknown';
    else if (lastAt) persistence = now - Date.parse(lastAt) > 15 * 60_000 ? 'older-record' : 'committed';
    else if (signal === 'metrics' && ready && observation.accepted > 0) persistence = 'committed';
    else persistence = ready ? 'ready' : 'awaiting-data';
    return { signal, label, view, ...observation, persistence, lastPersistedAt: lastAt };
  });
}

export async function collectionTelemetryDiagnostics() {
  const connectionString = String(process.env.RDK_CHAT_CREDITS_DB_URL ?? '').trim();
  const started = Date.now();
  const unavailable = { traces: noRead, logs: noRead, metrics: noRead };
  if (connectionString && (!cache || started - cache.at >= 12_000)) {
    cache = { at: started, receipts: readPersistedReceipts(connectionString).catch(() => unavailable) };
  }
  const receipts = connectionString && cache ? await cache.receipts : unavailable;
  return { processCountersResetAtRestart: true as const, staleAfterMinutes: 15,
    signals: projectCollectionReceipts(Boolean(connectionString), otlpIntakeCounters(), receipts, Date.now()) };
}
