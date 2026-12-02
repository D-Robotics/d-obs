import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SSO_AUTH_EVENT_CODES,
  isSsoAuthEvent,
  loadOpsEventSsoTrace,
  ssoAuthInfraFailureSql,
} from './sso-observability.js';
import {
  SSO_FAILURE_MIRROR_EVENT_CODES,
  eventToLogRecord,
  mirrorOpsEventsToLogs,
} from './ops-event-log-mirror.js';
import { alertEvidenceEventSource } from './studio-alert-evidence.js';
import { normalizeMetricLabels } from '../observability/ai-ecosystem-metrics.js';
import { catalogEntry, matchMetricCatalog } from '../observability/metric-dictionary.js';
import { normalizeAiSemanticAttributes } from '../../shared/ai-observability-semantics.js';

test('SSO observability SSOT covers login, auth attempts, infrastructure requests, and client failures', () => {
  assert.deepEqual([...SSO_AUTH_EVENT_CODES], [
    'sso_login_attempt',
    'sso_auth_attempt',
    'sso_infrastructure_request',
    'sso_client_failure',
  ]);
  for (const code of SSO_AUTH_EVENT_CODES) {
    assert.equal(isSsoAuthEvent({ eventCode: code }), true);
  }
  assert.equal(isSsoAuthEvent({ component: 'sso-client', eventCode: 'other' }), true);
  assert.equal(isSsoAuthEvent({ component: 'agent-tool', eventCode: 'tool_call' }), false);
  assert.match(ssoAuthInfraFailureSql('e.'), /sso_auth_attempt/);
  assert.match(ssoAuthInfraFailureSql('e.'), /sso_client_failure/);
  assert.match(alertEvidenceEventSource('sso-infrastructure-failure', 'platform'), /sso_client_failure/);
});

test('ops-event log mirror preserves SSO trace_id/span_id and low-sensitivity auth attributes', async () => {
  const queries: Array<{ text: string; params: unknown[] }> = [];
  const traceId = '11112222333344445555666677778888';
  const spanId = 'aaaa1111bbbb2222';
  const fakePool = {
    query: async (text: string, params: unknown[] = []) => {
      queries.push({ text, params });
      if (/studio_obs_ingest_tokens/.test(text)) return { rows: [{ owner: 'owner-sso' }] };
      return {
        rows: [
          {
            occurred_at: '2026-12-02T12:38:00Z',
            created_at: '2026-12-02T12:38:01Z',
            component: 'sso-client',
            event_code: 'sso_client_failure',
            outcome: 'error',
            severity_hint: 'warning',
            safe_summary: '客户端 SSO 发送验证码失败（central_relay · tls_error · HTTP 502）',
            tenant_id: 'platform',
            correlation: { trace_id: traceId, span_id: spanId },
            metadata: {
              route: '/api/sso/client-diagnostics',
              action: 'send_code',
              channel: 'sms',
              stage: 'central_relay',
              error_category: 'tls_error',
              cause_code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
              client_type: 'electron',
              status: 502,
            },
          },
        ],
      };
    },
  };
  const records: Array<Record<string, unknown>> = [];
  const res = await mirrorOpsEventsToLogs(fakePool, null, async (_owner, batch) => {
    for (const item of batch) records.push(item as unknown as Record<string, unknown>);
    return batch.length;
  });
  assert.equal(res.mirrored, 1);
  const select = queries.find((q) => /studio_ops_events/.test(q.text))!;
  assert.deepEqual(select.params[3], [...SSO_FAILURE_MIRROR_EVENT_CODES]);

  const log = eventToLogRecord({
    occurred_at: '2026-12-02T12:38:00Z',
    component: 'sso-client',
    event_code: 'sso_client_failure',
    outcome: 'error',
    severity_hint: 'warning',
    safe_summary: '客户端 SSO 发送验证码失败',
    tenant_id: 'platform',
    correlation: { trace_id: traceId, span_id: spanId },
    metadata: { action: 'send_code', stage: 'central_relay', error_category: 'tls_error', status: 502 },
  })!;
  assert.equal(log.traceId, traceId);
  assert.equal(log.spanId, spanId);
  assert.equal(log.attributes['sso.action'], 'send_code');
  assert.equal(log.attributes['sso.stage'], 'central_relay');
  assert.equal(log.attributes['sso.error_category'], 'tls_error');
  assert.equal(log.attributes['http.status_code'], 502);
});

test('loadOpsEventSsoTrace returns correlated trace spans and stages from studio_trace_spans', async () => {
  const traceId = 'abcdef0123456789abcdef0123456789';
  const fakePool = {
    query: async () => ({
      rows: [
        {
          span_id: '1111111111111111',
          parent_span_id: null,
          name: 'sso.client.send_code',
          service_name: 'rdk-studio-client',
          source_segment: 'client',
          status: 'error',
          outcome: 'error',
          start_time_ms: 1_000,
          end_time_ms: 1_450,
          attributes: {
            'sso.action': 'send_code',
            'sso.stage': 'central_relay',
            'sso.error_category': 'tls_error',
            'http.response.status_code': 502,
            secret_token: 'must-be-dropped',
          },
        },
        {
          span_id: '2222222222222222',
          parent_span_id: '1111111111111111',
          name: 'sso.idp.sms_code',
          service_name: 'rdk-studio-sso',
          source_segment: 'studio_transport',
          status: 'error',
          outcome: 'error',
          start_time_ms: 1_050,
          end_time_ms: 1_400,
          attributes: {
            'sso.upstream': 'idp',
            'sso.stage': 'idp_upstream',
            'sso.error_category': 'timeout',
          },
        },
      ],
    }),
  };
  const trace = await loadOpsEventSsoTrace(fakePool, { traceId, spanId: '1111111111111111' });
  assert.ok(trace);
  assert.equal(trace.status, 'available');
  assert.equal(trace.spanCount, 2);
  assert.equal(trace.errorSpanCount, 2);
  assert.deepEqual(trace.stages, ['central_relay', 'idp_upstream']);
  assert.equal('secret_token' in trace.spans[0]!.attributes, false);
  assert.equal(trace.spans[0]!.durationMs, 450);
});

test('d-obs metrics labels, catalog, and trace semantic attributes recognize SSO observability signals', () => {
  const labels = normalizeMetricLabels({
    'service.name': 'rdkstudio-web',
    'http.route': '/api/sso/direct/code',
    'sso.action': 'send_code',
    'sso.stage': 'central_relay',
    'sso.error_category': 'tls_error',
    'sso.client_type': 'electron',
    'http.status_code': 502,
    'rdk.studio.instance': 'studio-web-primary',
  });
  assert.equal(labels.service, 'rdkstudio-web');
  assert.equal(labels.route, '/api/sso/direct/code');
  assert.equal(labels.sso_action, 'send_code');
  assert.equal(labels.sso_stage, 'central_relay');
  assert.equal(labels.sso_error_category, 'tls_error');
  assert.equal(labels.sso_client_type, 'electron');
  assert.equal(labels.status_code, '502');
  assert.equal(labels.studio_instance, 'studio-web-primary');

  assert.ok(catalogEntry('rdk.sso.requests'));
  assert.ok(catalogEntry('rdk.sso.client.failures'));
  const matched = matchMetricCatalog('为什么用户注册发验证码一直失败', 5);
  assert.ok(matched.some((item) => item.entry.metric.startsWith('rdk.sso.')));

  const semantic = normalizeAiSemanticAttributes({
    'http.route': '/api/sso/direct/register',
    'sso.action': 'register',
    'sso.stage': 'idp_upstream',
    'sso.error_category': 'timeout',
    'sso.client_type': 'desktop_relay',
  });
  assert.equal(semantic.httpRoute, '/api/sso/direct/register');
  assert.equal(semantic.ssoAction, 'register');
  assert.equal(semantic.ssoStage, 'idp_upstream');
  assert.equal(semantic.ssoErrorCategory, 'timeout');
});
