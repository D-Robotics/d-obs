import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ROUTE_NAMES = [
  '/v1/chat/completions', '/strict/v1/chat/completions', '/v1/responses',
  '/v1/messages', '/v1/embeddings', '/v1/audio/transcriptions',
] as const;

const OTHER_ROUTE = '其他路由';
const SAMPLE_LIMIT = 20;
const SAMPLE_REASONS = new Set([
  'empty_response', 'incomplete_stream', 'reasoning_only', 'upstream_timeout',
  'stream_idle_timeout', 'upstream_error', 'capacity_rejected', 'network_error',
  'no_content', 'proxy_5xx', 'http_5xx',
]);

export interface GatewayTrafficRoute {
  route: string;
  total: number;
  failed: number;
  timeout: number;
  empty: number;
  brokenStream: number;
  firstContentSamples: number;
  firstContentP95Ms: number | null;
  streamResponses?: number;
  streamedFirstContentSamples?: number;
  streamedFirstContentP95Ms?: number | null;
  bufferedResponses?: number;
  bufferedCompletionP95Ms?: number | null;
  traceContextSamples?: number;
  fallbackObserved?: number;
  fallbackRequests?: number;
  fallbackSuccessful?: number;
}

export interface GatewayTrafficSample {
  route: string;
  startedAtMs: number;
  status: number | null;
  reason: string;
  durationMs: number | null;
  firstContentMs: number | null;
  sampleRef?: string;
}

export interface GatewayTraffic {
  routes: GatewayTrafficRoute[];
  minSamples: number | null;
  failureSamples?: GatewayTrafficSample[];
}

interface GatewayAudit {
  collectorAge: number | null;
  nodes: Array<[port: string, age: number | null]>;
  pendingBytes: number;
  traffic: GatewayTraffic;
  traceParents: ReadonlyMap<string, string>;
}

const READ_AUDIT = String.raw`
import hashlib, json, pathlib, re, sqlite3, sys
path, from_ms, to_ms, ports, routes, historical, sample_limit = sys.argv[1:]
from_ms, to_ms = int(from_ms), int(to_ms)
routes = json.loads(routes)
with sqlite3.connect(pathlib.Path(path).as_uri() + '?mode=ro', uri=True, timeout=1) as db:
    db.execute('BEGIN')
    meta = dict(db.execute("SELECT key, value FROM meta WHERE key IN ('collector_at', 'pending_bytes')"))
    nodes = dict(db.execute('SELECT node, at FROM nodes'))
    failure = """status >= 500 OR proxy_status >= 500 OR outcome IN (
        'empty_response', 'incomplete_stream', 'reasoning_only', 'upstream_timeout',
        'stream_idle_timeout', 'upstream_error', 'capacity_rejected', 'network_error', 'no_content'
    )"""
    supported = ', '.join('?' for _ in routes)
    # Auditing snapshots freeze the actual evaluation. For older windows only
    # reconstruct records whose final state is still known at that cutoff.
    known_by_cutoff = 'AND updated <= ?' if historical == '1' else ''
    params = [*routes, from_ms, to_ms, *([to_ms] if known_by_cutoff else [])]
    eligible = f"""
        WITH eligible AS (
            SELECT CASE WHEN endpoint IN ({supported}) THEN endpoint ELSE '其他路由' END route,
                CASE WHEN ({failure}) THEN 1 ELSE 0 END failed, outcome, started, duration_ms,
                CASE WHEN coalesce(proxy_status, status) BETWEEN 100 AND 599 THEN coalesce(proxy_status, status) END responseStatus,
                CASE WHEN outcome IN ('empty_response', 'incomplete_stream', 'reasoning_only', 'upstream_timeout',
                        'stream_idle_timeout', 'upstream_error', 'capacity_rejected', 'network_error', 'no_content') THEN outcome
                     WHEN proxy_status >= 500 THEN 'proxy_5xx'
                     WHEN status >= 500 THEN 'http_5xx' END failureReason,
                CASE WHEN first_content_ms >= 0 THEN first_content_ms END first_content_ms,
                id AS request_id,
                (SELECT json_extract(e.data, '$.responseMode') FROM events e
                 WHERE e.request_id=requests.id AND e.type='end' AND e.at < {to_ms}
                   AND json_extract(e.data, '$.responseMode') IN ('stream','buffered','other')
                 ORDER BY e.at DESC LIMIT 1) responseMode,
                EXISTS(SELECT 1 FROM events e WHERE e.request_id=requests.id AND e.type='start' AND e.at < {to_ms}
                   AND json_type(e.data, '$.traceparent')='text') hasTraceContext,
                (SELECT json_extract(e.data, '$.fallbackHops') FROM events e
                 WHERE e.request_id = requests.id AND e.type = 'end'
                   AND e.at < {to_ms} AND json_type(e.data, '$.fallbackHops') = 'integer'
                   AND json_extract(e.data, '$.fallbackHops') BETWEEN 0 AND 64
                 ORDER BY e.at DESC LIMIT 1) AS fallbackHops
            FROM requests
            WHERE started >= ? AND started < ? AND source = 'live' AND ended = 1
              AND endpoint NOT IN ('/v1/models', '/v1/rsi/identity', '/v1/cockpit/connection')
              AND outcome NOT IN ('client_disconnected', 'active')
              AND (coalesce(proxy_status, status, 200) NOT BETWEEN 400 AND 499 OR ({failure}))
              {known_by_cutoff}
        )
    """
    rows = db.execute(eligible + """
        , grouped AS (
            SELECT route, count(*) total, sum(failed) failed,
                sum(outcome IN ('upstream_timeout', 'stream_idle_timeout')) timeout,
                sum(outcome IN ('empty_response', 'reasoning_only', 'no_content')) empty,
                sum(outcome = 'incomplete_stream') brokenStream,
                count(first_content_ms) firstContentSamples,
                sum(CASE WHEN responseMode='stream' THEN 1 ELSE 0 END) streamResponses,
                count(CASE WHEN responseMode='stream' THEN first_content_ms END) streamedFirstContentSamples,
                count(CASE WHEN responseMode='buffered' AND outcome='success' AND failed=0 AND duration_ms>=0 THEN 1 END) bufferedResponses,
                sum(hasTraceContext) traceContextSamples,
                count(fallbackHops) fallbackObserved,
                sum(CASE WHEN fallbackHops > 0 THEN 1 ELSE 0 END) fallbackRequests,
                sum(CASE WHEN fallbackHops > 0 AND outcome = 'success' AND failed = 0 THEN 1 ELSE 0 END) fallbackSuccessful
            FROM eligible GROUP BY route
        ), timings AS (
            SELECT route, first_content_ms,
                row_number() OVER (PARTITION BY route ORDER BY first_content_ms) position,
                count(*) OVER (PARTITION BY route) samples
            FROM eligible WHERE first_content_ms IS NOT NULL
        ), modes AS (
            SELECT route, 'stream' mode, first_content_ms value FROM eligible WHERE responseMode='stream' AND first_content_ms IS NOT NULL
            UNION ALL
            SELECT route, 'buffered', duration_ms FROM eligible WHERE responseMode='buffered' AND outcome='success' AND failed=0 AND duration_ms>=0
        ), mode_percentile AS (
            SELECT route, mode, value, row_number() OVER (PARTITION BY route,mode ORDER BY value) position,
                   count(*) OVER (PARTITION BY route,mode) samples FROM modes
        )
        SELECT grouped.*, timings.first_content_ms firstContentP95Ms, streaming.value streamedFirstContentP95Ms,
               buffered.value bufferedCompletionP95Ms FROM grouped
            LEFT JOIN timings ON timings.route = grouped.route AND timings.position = (timings.samples * 95 + 99) / 100
            LEFT JOIN mode_percentile streaming ON streaming.route=grouped.route AND streaming.mode='stream'
                AND streaming.position=(streaming.samples*95+99)/100
            LEFT JOIN mode_percentile buffered ON buffered.route=grouped.route AND buffered.mode='buffered'
                AND buffered.position=(buffered.samples*95+99)/100
            ORDER BY total DESC, grouped.route
    """, params)
    records = [dict(zip((column[0] for column in rows.description), row)) for row in rows]
    sample_rows = db.execute(eligible + """
        SELECT route, started AS startedAtMs, responseStatus AS status, failureReason AS reason,
            CASE WHEN duration_ms >= 0 THEN duration_ms END AS durationMs, first_content_ms AS firstContentMs,
            request_id, (SELECT CASE WHEN count(DISTINCT json_extract(e.data, '$.traceparent')) = 1
                                    THEN min(json_extract(e.data, '$.traceparent')) END
                         FROM events e WHERE e.type = 'start' AND e.request_id = eligible.request_id) traceparent
        FROM eligible WHERE failed = 1 AND failureReason IS NOT NULL
        ORDER BY started DESC, route, responseStatus, failureReason, duration_ms, first_content_ms LIMIT ?
    """, [*params, int(sample_limit)])
    samples = [dict(zip((column[0] for column in sample_rows.description), row)) for row in sample_rows]
    trace_parents = {}
    for sample in samples:
        rid = sample.pop('request_id')
        parent = sample.pop('traceparent')
        if isinstance(parent, str) and re.fullmatch(r'00-(?!0{32}-)[a-f0-9]{32}-(?!0{16}-)[a-f0-9]{16}-[a-f0-9]{2}', parent):
            ref = hashlib.sha256(rid.encode()).hexdigest()
            sample['sampleRef'] = ref
            trace_parents[ref] = parent
    def age(value):
        ts = int(value or 0)
        return max(0, (to_ms - ts) // 1000) if 0 < ts <= to_ms + 30000 else None
    print(json.dumps({
        'collectorAge': age(meta.get('collector_at')),
        'nodes': [[port, age(nodes.get(port))] for port in ports.split(',') if port],
        'pendingBytes': int(meta.get('pending_bytes', 0)),
        'routes': records, 'failureSamples': samples, 'traceParents': trace_parents
    }))
`;

function safeCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function gatewayTrafficFrom(value: unknown): GatewayTraffic | null {
  if (!value || typeof value !== 'object') return null;
  const { routes, minSamples, failureSamples } = value as Record<string, unknown>;
  if (!Array.isArray(routes) || routes.length > ROUTE_NAMES.length + 1) return null;
  const allowed = new Set<string>([...ROUTE_NAMES, OTHER_ROUTE]);
  const result: GatewayTrafficRoute[] = [];
  for (const row of routes) {
    if (!row || typeof row !== 'object' || !allowed.delete(row.route)) return null;
    const total = safeCount(row.total), failed = safeCount(row.failed);
    const timeout = safeCount(row.timeout), empty = safeCount(row.empty), brokenStream = safeCount(row.brokenStream);
    const firstContentSamples = safeCount(row.firstContentSamples), firstContentP95Ms = safeCount(row.firstContentP95Ms);
    if (!total || failed === null || failed > total || timeout === null || empty === null || brokenStream === null ||
        timeout + empty + brokenStream > failed || firstContentSamples === null || firstContentSamples > total ||
        (firstContentSamples === 0) !== (firstContentP95Ms === null)) return null;
    const fallbackObserved = safeCount(row.fallbackObserved);
    const fallbackRequests = safeCount(row.fallbackRequests);
    const fallbackSuccessful = safeCount(row.fallbackSuccessful);
    const fallback = fallbackObserved && fallbackObserved <= total && fallbackRequests !== null &&
      fallbackRequests <= fallbackObserved && fallbackSuccessful !== null && fallbackSuccessful <= fallbackRequests
      ? { fallbackObserved, fallbackRequests, fallbackSuccessful } : {};
    const streamResponses = safeCount(row.streamResponses);
    const streamedFirstContentSamples = safeCount(row.streamedFirstContentSamples);
    const streamedFirstContentP95Ms = safeCount(row.streamedFirstContentP95Ms);
    const bufferedResponses = safeCount(row.bufferedResponses);
    const bufferedCompletionP95Ms = safeCount(row.bufferedCompletionP95Ms);
    const timing = streamResponses !== null && bufferedResponses !== null &&
      streamResponses + bufferedResponses > 0 && streamResponses + bufferedResponses <= total &&
      streamedFirstContentSamples !== null && streamedFirstContentSamples <= streamResponses &&
      (streamedFirstContentSamples === 0) === (streamedFirstContentP95Ms === null) &&
      (bufferedResponses === 0) === (bufferedCompletionP95Ms === null)
      ? { streamResponses, streamedFirstContentSamples, streamedFirstContentP95Ms, bufferedResponses, bufferedCompletionP95Ms } : {};
    const traceContextSamples = safeCount(row.traceContextSamples);
    result.push({ route: row.route, total, failed, timeout, empty, brokenStream, firstContentSamples, firstContentP95Ms,
      ...fallback, ...timing, ...(traceContextSamples !== null && traceContextSamples <= total &&
        (traceContextSamples > 0 || 'streamResponses' in timing) ? { traceContextSamples } : {}) });
  }
  const limit = safeCount(minSamples);
  if (minSamples !== null && (!limit || limit > 100_000)) return null;
  if (!Array.isArray(failureSamples)) return { routes: result, minSamples: limit };
  const acceptedRoutes = new Set(result.filter(row => row.failed > 0).map(row => row.route));
  const samples = failureSamples.slice(0, SAMPLE_LIMIT).flatMap((row: unknown): GatewayTrafficSample[] => {
    if (!row || typeof row !== 'object') return [];
    const { route, reason, ...fields } = row as Record<string, unknown>;
    if (typeof route !== 'string' || !acceptedRoutes.has(route) || typeof reason !== 'string' || !SAMPLE_REASONS.has(reason)) return [];
    const startedAtMs = safeCount(fields.startedAtMs);
    if (!startedAtMs || startedAtMs > 8_640_000_000_000_000) return [];
    const status = safeCount(fields.status);
    return [{ route, reason, startedAtMs, status: status && status >= 100 && status <= 599 ? status : null,
      durationMs: safeCount(fields.durationMs), firstContentMs: safeCount(fields.firstContentMs),
      ...(typeof fields.sampleRef === 'string' && /^[a-f0-9]{64}$/.test(fields.sampleRef) ? { sampleRef: fields.sampleRef } : {}) }];
  });
  return { routes: result, minSamples: limit, failureSamples: samples };
}

export async function readGatewayAudit(options: {
  fromMs: number;
  toMs: number;
  ports?: number[];
  minSamples?: number;
  historical?: boolean;
  database?: string;
}): Promise<GatewayAudit> {
  const database = options.database ?? process.env.RDK_ALERT_GATEWAY_AUDIT_DB;
  if (!database) throw new Error('gateway_audit_not_configured');
  const { fromMs, toMs } = options;
  if (!Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs >= toMs || toMs - fromMs > 86_400_000) {
    throw new Error('invalid_gateway_audit_window');
  }
  const { stdout } = await execFileAsync('python3', [
    '-I', '-c', READ_AUDIT, database, String(fromMs), String(toMs), (options.ports ?? []).join(','),
    JSON.stringify(ROUTE_NAMES), options.historical ? '1' : '0', String(SAMPLE_LIMIT),
  ], { timeout: 4_000, maxBuffer: 64 * 1024 });
  const audit = JSON.parse(stdout);
  const traffic = gatewayTrafficFrom({ routes: audit.routes, minSamples: options.minSamples ?? null, failureSamples: audit.failureSamples });
  if (!traffic) throw new Error('gateway_audit_invalid_data');
  const traceParents = new Map<string, string>();
  for (const sample of traffic.failureSamples ?? []) {
    if (!sample.sampleRef) continue;
    const parent = audit.traceParents?.[sample.sampleRef];
    if (typeof parent === 'string') traceParents.set(sample.sampleRef, parent);
  }
  return { collectorAge: audit.collectorAge, nodes: audit.nodes, pendingBytes: audit.pendingBytes, traffic, traceParents };
}

// One bounded, read-only snapshot for the account page. Start at requests_time
// (or the request primary key), never scan the events JSON for a digest.
const LOOKUP_RUNS = String.raw`
import json, pathlib, sqlite3, sys
path, raw = sys.argv[1:]
db = sqlite3.connect(pathlib.Path(path).as_uri() + '?mode=ro', uri=True, timeout=0.4)
db.row_factory = sqlite3.Row
db.execute('pragma query_only=on')
db.execute('begin')
def lookup(q):
    owners = q['owners']
    args = [q['from'], q['to'], *owners]
    predicates = ['r.started between ? and ?', 'r.user in (' + ','.join('?' for _ in owners) + ')',
                  "r.source='live'", "r.method='POST'", "r.endpoint in ('/v1/chat/completions','/strict/v1/chat/completions','/v1/responses','/v1/messages')"]
    if q.get('id'):
        predicates.append('r.id=?')
        args.append(q['id'])
    if q.get('ref'):
        predicates.append("""exists (
          select 1 from events e where e.request_id=r.id and e.type in ('auto_capacity','end')
          and coalesce(json_extract(e.data,'$.auto.gatewayRun'),json_extract(e.data,'$.gatewayRun'))=?
          and coalesce(json_extract(e.data,'$.auto.owner'),json_extract(e.data,'$.owner'),r.user)=r.user)""")
        args.append(q['ref'])
    rows = db.execute("""select r.id, r.node, r.ended, r.outcome, r.status, r.proxy_status,
        r.duration_ms, r.first_content_ms, r.started, r.user from requests r where """
        + ' and '.join(predicates) + ' limit 2', args).fetchall()
    if len(rows)!=1:
        return {'status':'ambiguous' if rows else 'not_found'}
    r = rows[0]
    event = db.execute("select data from events where request_id=? and type='end' order by at desc limit 1", (r['id'],)).fetchone()
    auto = (json.loads(event[0]).get('auto') if event else None) or {}
    if (auto.get('owner') and auto['owner'] != r['user']) or (q.get('ref') and auto.get('gatewayRun') and auto['gatewayRun']!=q['ref']):
        return {'status':'conflict'}
    attempt = db.execute("""select actual_model,duration_ms,reason from attempts
        where request_id=? and finished=1 order by started desc limit 1""", (r['id'],)).fetchone()
    actual = attempt['actual_model'] if attempt else None
    return dict(status='matched', requestId=r['id'], node=r['node'], http=r['status'], proxy=r['proxy_status'],
        ended=r['ended']==1, outcome=r['outcome'], durationMs=r['duration_ms'], firstContentMs=r['first_content_ms'],
        platform=auto.get('platform'), routedModel=auto.get('model'), actual=actual, upstream=auto.get('upstreamRequested'),
        upstreamMs=attempt['duration_ms'] if attempt else None, attemptReason=attempt['reason'] if attempt else None)
print(json.dumps([lookup(q) for q in json.loads(raw)]))
`;

export interface GatewayAuditQuery {
  from: number; to: number; owners: string[]; ref?: string; id?: string;
}

let activeLookups = 0;
export async function lookupGatewayRequests(database: string, queries: GatewayAuditQuery[]): Promise<Record<string, unknown>[]> {
  if (!database || queries.length > 20 || activeLookups >= 4) throw new Error('gateway_lookup_unavailable');
  activeLookups++;
  try {
    const { stdout } = await execFileAsync('python3', ['-I', '-c', LOOKUP_RUNS, database, JSON.stringify(queries)],
      { timeout: 2000, maxBuffer: 64 * 1024 });
    const results = JSON.parse(stdout);
    if (!Array.isArray(results) || results.length !== queries.length) throw new Error('gateway_lookup_invalid');
    return results;
  } finally { activeLookups--; }
}
