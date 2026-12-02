import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { inspectAdministratorRunLocator } from '../observability/run-locator.js';
import { PublicObservabilityPgIndex } from '../public-api/public-observability-pg-index.js';
import type { GatewayTrafficSample } from './gateway-audit-traffic.js';
import { resolveGatewayTraceLinks } from './gateway-trace-links.js';

const databaseUrl = process.env.DOBS_TEST_DATABASE_URL;

test('gateway correlation needs an exact, unique and retained model span pointing to an existing Run', { skip: !databaseUrl }, async () => {
  const pg = await import('pg' as string);
  const index = new PublicObservabilityPgIndex(databaseUrl!);
  const client = new pg.default.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await index.cleanupExpired();
    await client.query('begin');
    await client.query(`create table if not exists public.agent_run_records (
      run_id text not null, sso_user_id text, environment text not null,
      outcome text not null, started_at timestamptz not null, completed_at timestamptz not null
    )`);
    const traceId = randomBytes(16).toString('hex');
    const spanId = randomBytes(8).toString('hex');
    const sampleRef = randomBytes(32).toString('hex');
    const startedAtMs = Date.now() - 1_000;
    const sample: GatewayTrafficSample = { route: '/strict/v1/chat/completions', startedAtMs, sampleRef,
      status: 502, reason: 'upstream_error', durationMs: 100, firstContentMs: null };
    const parents = new Map([[sampleRef, `00-${traceId}-${spanId}-01`]]);
    const owner = 'gateway-fixture-' + traceId;
    const run = 'gateway-run-' + traceId;
    const insert = async (account: string) => {
      await client.query(`insert into public.agent_run_records
        (sso_user_id,run_id,environment,outcome,started_at,completed_at)
        values ($1,$2,'production','error',to_timestamp($3 / 1000.0),now())`, [account, run, startedAtMs - 2_000]);
      await client.query(`insert into public.studio_trace_spans
        (trace_id,span_id,run_id,owner_user_id,account_scope_id,source,source_segment,name,start_time_ms,end_time_ms,status)
        values ($1,$2,$3,$4,$4,'server','moss','moss.llm.request',$5,$6,'error')`,
      [traceId, spanId, run, account, startedAtMs - 100, startedAtMs + 500]);
    };
    await insert(owner);
    assert.deepEqual(await resolveGatewayTraceLinks(client, [sample], new Map()), {});
    assert.deepEqual(await resolveGatewayTraceLinks(client, [{ ...sample, startedAtMs: startedAtMs + 5_000 }], parents), {});
    const link = (await resolveGatewayTraceLinks(client, [sample], parents))[sampleRef];
    assert.ok(link);
    assert.equal(link.failureAt, new Date(startedAtMs).toISOString());
    assert.equal(inspectAdministratorRunLocator(link.locator)?.accountScopeId, owner);
    assert.ok(!JSON.stringify(link).includes(traceId));
    await insert(owner + '-other');
    assert.deepEqual(await resolveGatewayTraceLinks(client, [sample], parents), {});
    for (const account of [owner, owner + '-other']) {
      await client.query(`insert into public.studio_telemetry_tombstones (request_id, account_scope_id, environment, run_id)
        values ($1,$2,'production',$3)`, [sampleRef, account, run]);
    }
    assert.deepEqual(await resolveGatewayTraceLinks(client, [sample], parents), {});
  } finally {
    await client.query('rollback');
    await client.end();
    await index.close();
  }
});
