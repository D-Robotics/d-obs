import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import ts from 'typescript';

const now = Date.parse('2026-10-20T12:00:00Z');
const recent = new Date(now - 60_000).toISOString();
const old = '2026-09-23T00:00:00Z';
type Row = Record<string, unknown>;
type Projection = {
  checks: Array<{ key: string; status: string; summary: string; checkedAt: string | null; enabled: boolean }>;
  status: string;
  effectiveLastCheckedAt: string | null;
};

/** Execute the real map and aggregate, with no DB, schema writes or worker IO. */
async function project(rows: Row[], options: {
  tenant?: string; workerAt?: string | null; open?: number; critical?: number;
} = {}): Promise<Projection> {
  const source = await readFile(new URL('./observability-store.ts', import.meta.url), 'utf8');
  const start = source.indexOf('  const checks = checksResult.rows.map((row) => {');
  const end = source.indexOf('  const run = runSummaryResult.rows[0] ?? {};', start);
  assert(start > 0 && end > start, 'real overview projection must be found');
  const code = ts.transpile(source.slice(start, end)
    + '\nreturn { checks, status, effectiveLastCheckedAt };', { target: ts.ScriptTarget.ES2022 });
  const run = new Function('checksResult', 'workerStatusResult', 'incidentSummaryResult',
    'tenantScope', 'text', 'iso', 'number', 'Date', code);
  return run({ rows }, { rows: [{ last_run_at: options.workerAt === undefined ? recent : options.workerAt }] },
    { rows: [{ open_incidents: options.open ?? 0, critical_incidents: options.critical ?? 0 }] },
    options.tenant ?? null, (value: unknown) => String(value ?? ''),
    (value: unknown) => value ? new Date(String(value)).toISOString() : null,
    (value: unknown) => Number(value ?? 0), { now: () => now, parse: Date.parse }) as Projection;
}
function row(key: string, overrides: Row = {}): Row {
  return { alert_key: key, enabled: true, active: false, unhealthy: false,
    severity: 'warning', checked_at: recent, summary: '原始历史证据', ...overrides };
}

test('fresh worker cannot make old healthy or critical snapshots current; history stays visible', async () => {
  const result = await project([
    row('retired-critical', { checked_at: old, active: true, severity: 'critical' }),
    row('old-healthy', { checked_at: old }), row('missing-time', { checked_at: null }),
    row('fresh-healthy'),
  ]);
  assert.deepEqual(result.checks.map(check => check.status), ['stale', 'stale', 'stale', 'healthy']);
  assert.equal(result.checks.length, 4);
  assert.equal(result.checks[0].checkedAt, '2026-09-23T00:00:00.000Z');
  assert.equal(result.checks[0].summary, '检查已过期，以下为历史状态：原始历史证据');
  assert.equal(result.status, 'stale');
});

test('disabled stays disabled; three-minute boundary and fresh warning/critical stay unchanged', async () => {
  const result = await project([
    row('disabled', { checked_at: old, enabled: false, active: true, severity: 'critical' }),
    row('boundary', { checked_at: new Date(now - 180_000).toISOString() }),
    row('warning', { active: true }), row('critical', { active: true, severity: 'critical' }),
  ]);
  assert.deepEqual(result.checks.map(check => check.status), ['disabled', 'healthy', 'warning', 'critical']);
  assert.equal(result.checks[0].summary, '原始历史证据');
  assert.equal(result.status, 'critical');
});

test('external and tenant external heartbeat expiry remains critical, with original diagnostic', async () => {
  const result = await project([
    row('external-http', { checked_at: old }),
    row('t.tenant-a.external-tls', { checked_at: null }),
    row('t.tenant-a.external-http'),
  ], { tenant: 'tenant-a', workerAt: null });
  assert.deepEqual(result.checks.map(check => check.status), ['critical', 'critical', 'healthy']);
  assert.equal(result.checks[0].summary, '异地拨测心跳超过 3 分钟未上报');
  assert.equal(result.status, 'critical');
  assert.equal(result.effectiveLastCheckedAt, recent);
});

test('tenant freshness ignores platform worker heartbeat and retains all scoped rows', async () => {
  const result = await project([row('t.tenant-a.custom-check', { checked_at: old })], { tenant: 'tenant-a' });
  assert.equal(result.status, 'stale');
  assert.equal(result.checks[0].status, 'stale');
  assert.equal(result.effectiveLastCheckedAt, '2026-09-23T00:00:00.000Z');
});

test('unresolved historical incidents retain priority over stale checks and stale worker', async () => {
  const rows = [row('old-critical', { checked_at: old, active: true, severity: 'critical' })];
  assert.equal((await project(rows, { workerAt: old, open: 1, critical: 1 })).status, 'critical');
  assert.equal((await project(rows, { workerAt: old, open: 1 })).status, 'warning');
  assert.equal((await project(rows, { workerAt: old })).status, 'stale');
});
