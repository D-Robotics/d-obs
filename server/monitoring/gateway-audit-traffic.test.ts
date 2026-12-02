import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gatewayTrafficFrom, readGatewayAudit } from './gateway-audit-traffic.js';
import { collectGatewayAuditObservations } from './gateway-signal-observations.js';
import { DEFAULT_ALERT_CONFIG } from './alert-config.js';
import { readAlertEvidenceSnapshot, recordAlertEvidenceSnapshot } from './studio-alert-evidence-store.js';

const sqliteAvailable = spawnSync('python3', ['-I', '-c', 'import sqlite3']).status === 0;

test('live and historical gateway windows use actual eligible requests', { skip: !sqliteAvailable }, async () => {
  const work = await mkdtemp(join(tmpdir(), 'dobs-audit-test-'));
  const database = join(work, 'audit.sqlite3');
  const at = Date.now();
  try {
    const insert = spawnSync('python3', ['-I', '-c', `
import sqlite3, sys
path, at = sys.argv[1], int(sys.argv[2])
with sqlite3.connect(path) as db:
    db.executescript("""
      CREATE TABLE meta (key, value);
      CREATE TABLE nodes (node, at);
      CREATE TABLE events (request_id, type, at, data);
      CREATE TABLE requests (id TEXT, endpoint, started, updated, source, ended, status, proxy_status, outcome, first_content_ms, duration_ms);
    """)
    db.execute("INSERT INTO meta VALUES ('collector_at', ?)", (at,))
    db.execute("INSERT INTO nodes VALUES ('3100', ?), ('3101', ?)", (at, at))
    def row(endpoint, started, updated, source='live', ended=1, status=200, outcome='success', ms=None, hops=None, parent=None, mode=None):
        import json
        request_id = str(db.execute("SELECT count(*) FROM requests").fetchone()[0])
        db.execute("INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (request_id, endpoint, started, updated, source, ended, status, status, outcome, ms, 1500))
        if hops is not None or mode:
            db.execute("INSERT INTO events VALUES (?, 'end', ?, ?)",(request_id,updated,json.dumps({'fallbackHops':hops,'responseMode':mode})))
        if parent:
            db.execute("INSERT INTO events VALUES (?, 'start', ?, ?)",(request_id,started,json.dumps({'traceparent':parent})))
    route = '/v1/chat/completions'
    row(route, at-60000, at-40000, hops=1, mode='buffered')
    row(route, at-50000, at-45000, outcome='incomplete_stream', ms=0, hops=0, parent='00-'+'a'*32+'-'+'b'*16+'-01', mode='stream')
    row(route, at-40000, at+500, status=504, outcome='upstream_timeout')
    row(route, at-30000, at-29000, status=429, outcome='capacity_rejected')
    row(route, at+60000, at+61000, status=500)
    row(route, at-620000, at-619000, status=500)
    row(route, at-10000, at-9000, source='fixture', status=500)
    row(route, at-10000, at-9000, status=400)
    row(route, at-10000, at-9000, outcome='client_disconnected')
    row('/v1/models', at-10000, at-9000, status=500)
    row('/not-a-known-route?account=secret', at-10000, at-9000, ms=200)
`, database, String(at)], { encoding: 'utf8' });
    assert.equal(insert.status, 0, insert.stderr);
    const latest = await readGatewayAudit({ database, fromMs: at - 60_000, toMs: at, ports: [3100, 3101], minSamples: 4 });
    assert.equal(latest.collectorAge, 0);
    assert.deepEqual(latest.traffic.routes, [
      { route: '/v1/chat/completions', total: 4, failed: 3, timeout: 1, empty: 0, brokenStream: 1, firstContentSamples: 1, firstContentP95Ms: 0, fallbackObserved: 2, fallbackRequests: 1, fallbackSuccessful: 1,
        streamResponses: 1, streamedFirstContentSamples: 1, streamedFirstContentP95Ms: 0, bufferedResponses: 1, bufferedCompletionP95Ms: 1500, traceContextSamples: 1 },
      { route: '其他路由', total: 1, failed: 0, timeout: 0, empty: 0, brokenStream: 0, firstContentSamples: 1, firstContentP95Ms: 200 },
    ]);
    const linkedSampleRef = createHash('sha256').update('1').digest('hex');
    assert.equal(latest.traceParents.get(linkedSampleRef), '00-'+'a'.repeat(32)+'-'+'b'.repeat(16)+'-01');
    assert.equal(JSON.stringify(latest.traffic).includes('aaaabbbb'), false);
    assert.deepEqual(latest.traffic.failureSamples, [
      { route: '/v1/chat/completions', startedAtMs: at-30000, status: 429, reason: 'capacity_rejected', durationMs: 1500, firstContentMs: null },
      { route: '/v1/chat/completions', startedAtMs: at-40000, status: 504, reason: 'upstream_timeout', durationMs: 1500, firstContentMs: null },
      { route: '/v1/chat/completions', startedAtMs: at-50000, status: 200, reason: 'incomplete_stream', durationMs: 1500, firstContentMs: 0, sampleRef: linkedSampleRef },
    ]);
    const history = await readGatewayAudit({ database, fromMs: at - 60_000, toMs: at, historical: true });
    assert.equal(history.traffic.routes[0].total, 3);
    assert.equal(history.traffic.routes[0].failed, 2);
    assert.equal(history.traffic.minSamples, null);
    assert.equal(history.traffic.failureSamples?.length, 2);

    const config = structuredClone(DEFAULT_ALERT_CONFIG);
    config.rules['gateway-request-quality'] = {
      ...config.rules['gateway-request-quality'], enabled: true, windowMinutes: 10, minSamples: 3, threshold: 25, criticalThreshold: 80,
    };
    const [, quality] = await collectGatewayAuditObservations(config, [3100, 3101], database);
    assert.ok(quality?.unhealthy);
    assert.equal(quality.evidence?.source, 'evaluation');
    assert.deepEqual(quality.evidence?.gatewayTraffic?.routes, latest.traffic.routes);
    const key = quality.key;
    const occurredAt = new Date(at + 1000).toISOString();
    const evidence = quality.evidence!;
    let payload: unknown;
    const pool = { async query(sql: string, params?: unknown[]) {
      if (sql.includes('insert into')) payload = JSON.parse(String(params?.[3]));
      return { rows: sql.includes('select alert_key') ? [{ alert_key: key, occurred_at: occurredAt, evidence: payload }] : [] };
    } };
    await recordAlertEvidenceSnapshot(pool, { key, at: occurredAt, evidence });
    const saved = await readAlertEvidenceSnapshot(pool, key, occurredAt);
    assert.deepEqual(saved?.evidence.gatewayTraffic, evidence.gatewayTraffic);
    assert.equal(saved?.evidence.windowEnd, evidence.windowEnd);
    assert.notEqual(saved?.occurredAt, saved?.evidence.windowEnd);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('gateway snapshots reject unknown labels and invalid denominators and never expose extra data', () => {
  const route = { route: '/v1/chat/completions', total: 3, failed: 2, timeout: 1, empty: 0, brokenStream: 0, firstContentSamples: 2, firstContentP95Ms: 100 };
  assert.equal(gatewayTrafficFrom({ routes: [{ ...route, route: '/v1/path?token=secret' }], minSamples: 3 }), null);
  assert.equal(gatewayTrafficFrom({ routes: [{ ...route, failed: 5 }], minSamples: 3 }), null);
  assert.equal(gatewayTrafficFrom({ routes: [{ ...route, firstContentSamples: 0 }], minSamples: 3 }), null);
  assert.deepEqual(gatewayTrafficFrom({ routes: [{ ...route, rawTraceId: 'not-exposed' }], minSamples: 3 }), { routes: [route], minSamples: 3 });
});

test('failed samples are allowlisted and bounded; old snapshots omit the optional list', () => {
  const route = '/v1/chat/completions';
  const routes = [{ route, total: 80, failed: 60, timeout: 1, empty: 0, brokenStream: 0, firstContentSamples: 0, firstContentP95Ms: null }];
  const sample = { route, reason: 'upstream_error', startedAtMs: 1, durationMs: 10, status: 503, firstContentMs: null };
  assert.equal(gatewayTrafficFrom({ routes, minSamples: null })?.failureSamples, undefined);
  const sanitized = gatewayTrafficFrom({ routes, minSamples: null, failureSamples: [
    { ...sample, reason: 'opaque-payload' }, { ...sample, route: '/private' },
    ...Array.from({ length: 30 }, () => ({ ...sample, rawUserId: 'private', body: 'private' })),
  ] });
  assert.equal(sanitized?.failureSamples?.length, 18);
  assert.deepEqual(sanitized?.failureSamples?.[0], sample);
});
