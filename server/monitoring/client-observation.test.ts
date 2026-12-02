import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configureOpsEventPoolForTest } from './ops-event-store.js';
import {
  normalizeClientErrorTelemetryBatch,
  persistClientErrorTelemetryResult,
} from './client-error-telemetry.js';

test('客户端失败全量保留、按类别入库，软件缺陷分类不再是采集过滤器', async () => {
  const original = process.env.RDK_CHAT_CREDITS_DB_URL;
  process.env.RDK_CHAT_CREDITS_DB_URL = 'postgresql://owned-test-only';
  const inserts: unknown[][] = [];
  const dedupeQueries: string[] = [];
  configureOpsEventPoolForTest({ query: async (sql, params = []) => {
    if (/select 1/.test(sql) && /fingerprint =/.test(sql)) dedupeQueries.push(sql);
    if (/insert into public.studio_ops_events\s/i.test(sql)) inserts.push(params);
    return { rows: [] };
  } });
  try {
    const events = normalizeClientErrorTelemetryBatch({ events: [
      { source: 'api_error', status: 503, code: 'SSH_CONNECT_TIMEOUT', message: '192.168.8.1 password=hidden', eventId: 'fixture-event-001' },
      { source: 'api_error', status: 401, code: 'SSH_AUTH_FAILED', message: 'authentication failed', eventId: 'fixture-event-002' },
      { source: 'ipc_failure', code: 'rdk:typec:configure-nic-desktop', message: 'permission failed', eventId: 'fixture-event-003' },
      { source: 'operation_log', message: '[TypeC] 本机校验未通过', level: 'warning', eventId: 'fixture-event-004' },
      { source: 'operation_log', message: '[TypeC] SSH 验证成功', level: 'info', eventId: 'fixture-event-005' },
      { source: 'console_warning', message: 'failed', environment: 'development', eventId: 'fixture-event-006' },
      { source: 'window_error', message: 'runtime exception', environment: 'production', eventId: 'fixture-event-007' },
      { source: 'unknown', message: 'invalid' },
    ].map((event) => ({ environment: 'production', ...event, userId: 'forged-owner' })) });
    assert.equal(events.length, 7);
    assert.equal((await persistClientErrorTelemetryResult(events, 'server-owner')).ok, true);
    assert.equal(inserts.length, 7);
    assert.equal(dedupeQueries.length, 7);
    assert(dedupeQueries.every((sql) => sql.includes('and created_at >= now()')));
    const records = inserts.map((params) => ({ code: params[2], outcome: params[3], summary: params[6], metadata: JSON.parse(String(params[7])), correlation: JSON.parse(String(params[8])) }));
    assert.equal(records.filter((record) => record.code === 'client_error').length, 1);
    assert.equal(records.filter((record) => record.code === 'client_observation').length, 6);
    assert.equal(records[3]!.outcome, 'degraded');
    assert.equal(records[4]!.outcome, 'ok');
    assert(records.every((record) => record.correlation.user_id === 'server-owner'));
    assert(records.every((record) => record.metadata.event_id));
    assert(!/hidden|192\.168\.8\.1|forged-owner/.test(JSON.stringify(records)));
  } finally {
    configureOpsEventPoolForTest(null);
    if (original === undefined) delete process.env.RDK_CHAT_CREDITS_DB_URL;
    else process.env.RDK_CHAT_CREDITS_DB_URL = original;
  }
});

test('数据库不可用必须请求重试，不能返回成功确认', async () => {
  const original = process.env.RDK_CHAT_CREDITS_DB_URL;
  process.env.RDK_CHAT_CREDITS_DB_URL = 'postgresql://owned-test-only';
  configureOpsEventPoolForTest({ query: async () => { throw new Error('fixture unavailable'); } });
  try {
    const events = normalizeClientErrorTelemetryBatch({ events: [{ source: 'operation_log', message: 'SSH failed', level: 'error' }] });
    const result = await persistClientErrorTelemetryResult(events, 'server-owner');
    assert.equal(result.ok, false);
    assert.equal(result.retryable, true);
  } finally {
    configureOpsEventPoolForTest(null);
    if (original === undefined) delete process.env.RDK_CHAT_CREDITS_DB_URL;
    else process.env.RDK_CHAT_CREDITS_DB_URL = original;
  }
});
