import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCloudMetrics, parseNginxStatus, parseRedisInfo } from './d-obs-cloud-telemetry.mjs';

test('parses actual metrics shapes and rejects non-status or unauthenticated responses', () => {
  assert.deepEqual(parseNginxStatus('Active connections: 4\nserver accepts handled requests\n 10 10 15\nReading: 1 Writing: 2 Waiting: 1\n'),
    { active: 4, accepted_total: 10, handled_total: 10, requests_total: 15, reading: 1, writing: 2, waiting: 1 });
  assert.throws(() => parseNginxStatus('200'));
  assert.deepEqual(parseRedisInfo('# Stats\r\nused_memory:4000\r\nconnected_clients:3\r\nevicted_keys:0\r\n'),
    { used_memory: 4000, connected_clients: 3, evicted_keys: 0 });
  assert.throws(() => parseRedisInfo('NOAUTH Authentication required.'));
});

test('publishes bounded rolling-window points, and source errors omit values', async () => {
  const now = 1_795_610_148_000;
  const minute = Math.floor(now / 60_000) * 60_000;
  const unavailable = () => Promise.reject(Error('unavailable'));
  const data = await buildCloudMetrics({
    now,
    readAudit: async (from, to) => {
      assert.equal(to, minute);
      assert.equal(to - from, 600_000);
      return { collectorAge: 12, traffic: { routes: [{ route: '/v1/chat/completions', total: 17, failed: 2, fallbackRequests: 0,
        streamedFirstContentP95Ms: 15, bufferedCompletionP95Ms: 150, firstContentP95Ms: 100 }] } };
    },
    readPostgres: async () => ({ connections: 8, lock_waiting: 0 }),
    readNginx: unavailable,
    redisTargets: [{ name: 'redis-test', port: 6379 }],
    readRedisTarget: unavailable,
  });
  const points = new Map(data.resourceMetrics.flatMap(resource => resource.scopeMetrics[0].metrics.map(m => [m.name, m.gauge.dataPoints[0]])));
  assert.equal(points.get('dobs.gateway.window_10m.requests').asDouble, 17);
  assert.equal(points.get('dobs.gateway.first_content_p95_ms').asDouble, 15);
  assert.equal(points.get('dobs.gateway.buffered_response_p95_ms').asDouble, 150);
  assert.equal(points.get('dobs.postgres.lock_waiting').timeUnixNano, String(BigInt(minute) * 1_000_000n));
  assert.equal(points.get('dobs.nginx.up').asDouble, 0);
  assert.equal(points.has('dobs.nginx.active'), false);
  assert.equal(points.get('dobs.redis.up').asDouble, 0);
});
