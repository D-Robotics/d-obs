import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const nginxStub = /^Active connections:\s*(\d+)\s+server accepts handled requests\s+(\d+)\s+(\d+)\s+(\d+)\s+Reading:\s*(\d+)\s+Writing:\s*(\d+)\s+Waiting:\s*(\d+)\s*$/;
const completed = ['requests', 'failed', 'timeout', 'empty', 'broken_stream', 'fallback', 'fallback_recovered', 'trace_context'];
const gatewayFields = ['total', 'failed', 'timeout', 'empty', 'brokenStream', 'fallbackRequests', 'fallbackSuccessful', 'traceContextSamples'];
const redisFields = ['used_memory', 'maxmemory', 'connected_clients', 'blocked_clients', 'evicted_keys', 'keyspace_hits', 'keyspace_misses'];
const postgresSql = `
  select current_setting('max_connections')::integer as max_connections,
    count(*)::integer as connections,
    count(*) filter (where state='active')::integer as active,
    count(*) filter (where state='idle in transaction')::integer as idle_in_transaction,
    count(*) filter (where wait_event_type='Lock')::integer as lock_waiting,
    count(*) filter (where state='active' and query_start < now()-interval '30 seconds')::integer as long_running
  from pg_stat_activity where backend_type='client backend' and pid <> pg_backend_pid()`;

function metricGroup(service, prefix, values, timestamp, labels = {}) {
  const attributes = Object.entries({ 'service.name': service, ...labels }).map(([key, stringValue]) => ({ key, value: { stringValue } }));
  const metrics = Object.entries(values).filter(([, value]) => Number.isFinite(value)).map(([key, value]) => ({
    name: prefix + key,
    gauge: { dataPoints: [{ asDouble: value, timeUnixNano: timestamp }] },
  }));
  return { resource: { attributes }, scopeMetrics: [{ scope: { name: 'd-obs.cloud-telemetry' }, metrics }] };
}

async function infrastructureGroup(service, prefix, read, timestamp) {
  try {
    return metricGroup(service, prefix, { ...await read(), up: 1 }, timestamp);
  } catch {
    return metricGroup(service, prefix, { up: 0 }, timestamp);
  }
}

export function parseNginxStatus(body) {
  const fields = nginxStub.exec(body)?.slice(1).map(Number);
  if (!fields || fields.some(x => !Number.isSafeInteger(x))) throw Error('invalid_nginx_status');
  return Object.fromEntries(['active', 'accepted_total', 'handled_total', 'requests_total', 'reading', 'writing', 'waiting'].map((key, i) => [key, fields[i]]));
}

export function parseRedisInfo(body) {
  const values = new Map(body.split(/\r?\n/).filter(line => /^[a-z_]+:[0-9]+$/.test(line)).map(line => line.split(':')));
  if (!values.has('used_memory') || !values.has('connected_clients') || !values.has('evicted_keys')) throw Error('invalid_redis_info');
  return Object.fromEntries(redisFields.filter(field => values.has(field)).map(field => [field, Number(values.get(field))]));
}

async function readRedis(target) {
  const password = target.passwordFile ? (await readFile(target.passwordFile, 'utf8')).trim() : '';
  if (target.passwordFile && !password) throw Error('missing_redis_credential');
  const env = { ...process.env };
  delete env.REDISCLI_AUTH;
  if (password) env.REDISCLI_AUTH = password;
  const { stdout } = await execute('redis-cli', ['-h', '127.0.0.1', '-p', String(target.port), '--raw', 'INFO'], { env, timeout: 2200, maxBuffer: 128 * 1024 });
  return parseRedisInfo(stdout);
}

export async function buildCloudMetrics({ readAudit, readPostgres, readNginx, redisTargets, readRedisTarget = readRedis, now = Date.now() }) {
  const bucket = Math.floor(now / 60_000) * 60_000;
  const timestamp = String(BigInt(bucket) * 1_000_000n);
  const audit = await readAudit(bucket - 10 * 60_000, bucket).catch(() => null);
  // The SQLite collector heartbeat may advance after wall-clock rounding.
  const auditAvailable = audit?.collectorAge != null && audit.collectorAge <= 120;
  const resources = [
    metricGroup('rdk-gateway', 'dobs.gateway.', { audit_up: Number(auditAvailable) }, timestamp),
    ...await Promise.all([
      infrastructureGroup('postgresql', 'dobs.postgres.', readPostgres, timestamp),
      infrastructureGroup('nginx', 'dobs.nginx.', readNginx, timestamp),
      ...redisTargets.map(target => infrastructureGroup(target.name, 'dobs.redis.', () => readRedisTarget(target), timestamp)),
    ]),
  ];
  if (auditAvailable) {
    for (const route of audit.traffic.routes) {
      const values = Object.fromEntries(completed.map((name, index) => ['window_10m.' + name, route[gatewayFields[index]]]));
      values.first_content_p95_ms = route.streamedFirstContentP95Ms;
      values.buffered_response_p95_ms = route.bufferedCompletionP95Ms;
      resources.push(metricGroup('rdk-gateway', 'dobs.gateway.', values, timestamp, { 'http.route': route.route }));
    }
  }
  return { resourceMetrics: resources.filter(row => row.scopeMetrics[0].metrics.length) };
}

async function main() {
  const [{ default: { Pool } }, { readGatewayAudit }] = await Promise.all([
    import('pg'), import('../server/monitoring/gateway-audit-traffic.js'),
  ]);
  const redisTargets = JSON.parse(process.env.RDK_CLOUD_REDIS_TARGETS || '[]');
  if (!Array.isArray(redisTargets) || redisTargets.length > 8 || redisTargets.some(target =>
    !target || !/^redis-[a-z0-9-]{1,40}$/.test(target.name) || !Number.isSafeInteger(target.port) ||
    target.port < 1 || target.port > 65535 || (target.passwordFile && !String(target.passwordFile).startsWith('/'))))
    throw Error('invalid_redis_targets');
  const pool = new Pool({
    connectionString: process.env.RDK_CHAT_CREDITS_DB_URL, options: '-c default_transaction_read_only=on',
    max: 1, connectionTimeoutMillis: 2500, statement_timeout: 2500,
  });
  try {
    const payload = await buildCloudMetrics({
      readAudit: (fromMs, toMs) => readGatewayAudit({ fromMs, toMs }),
      readPostgres: async () => {
        if (!process.env.RDK_CHAT_CREDITS_DB_URL) throw Error('postgres_unconfigured');
        return (await pool.query(postgresSql)).rows[0];
      },
      readNginx: async () => {
        const status = await fetch('http://127.0.0.1:18098/_status', { signal: AbortSignal.timeout(2200), redirect: 'error' });
        if (!status.ok) throw Error('nginx_status_unavailable');
        return parseNginxStatus(await status.text());
      },
      redisTargets,
    });
    const response = await fetch('http://127.0.0.1:14328/v1/metrics', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      signal: AbortSignal.timeout(6000), redirect: 'error',
    });
    if (!response.ok) throw Error('collector_http_' + response.status);
    const accepted = await response.json();
    if (Number(accepted.partialSuccess?.rejectedDataPoints ?? 0)) throw Error('collector_partial_rejection');
    console.log('[cloud-telemetry] submitted resources=' + payload.resourceMetrics.length);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch(error => {
    const code = String(error?.message);
    console.error('[cloud-telemetry]', /^[a-z0-9_]{1,64}$/.test(code) ? code : 'collection_failed');
    process.exitCode = 1;
  });
}
