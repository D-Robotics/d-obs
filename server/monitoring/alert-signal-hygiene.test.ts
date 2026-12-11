import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildAlertSignalHygiene,
  collectTelemetryGovernanceHealthObservation,
} from './alert-signal-hygiene.js';

test('buildAlertSignalHygiene separates actionable, chronic drift, and retired stale alerts transparently', () => {
  const nowMs = Date.parse('2026-12-03T00:00:00Z');
  const report = buildAlertSignalHygiene({
    nowMs,
    unmanagedRuleKeys: ['l4-shadow-ready-to-observe'],
    checks: [
      { key: 'disk-space', status: 'healthy', checkedAt: '2026-12-02T23:59:00Z' },
      { key: 'host-ssh-bruteforce', status: 'critical', checkedAt: '2026-12-02T23:59:00Z', summary: 'SSH burst' },
      { key: 'llm-token-budget', status: 'critical', checkedAt: '2026-12-02T23:59:00Z', summary: '380M tokens' },
      { key: 'moss-model-target-degraded', status: 'stale', checkedAt: '2026-10-08T09:25:07Z', summary: 'legacy' },
      { key: 'l4-shadow-ready-to-observe', status: 'stale', checkedAt: '2026-10-08T09:25:07Z', summary: 'old l4' },
    ],
    incidents: [
      { key: 'host-ssh-bruteforce', status: 'open', severity: 'critical', occurrences: 3, summary: 'SSH burst' },
      { key: 'llm-token-budget', status: 'open', severity: 'critical', occurrences: 51225, summary: '380M tokens' },
    ],
  });

  assert.equal(report.totalChecks, 5);
  assert.equal(report.healthyChecks, 1);
  assert.equal(report.actionableCount, 1);
  assert.equal(report.chronicDriftCount, 1);
  assert.equal(report.retiredStaleCount, 2);
  assert.equal(report.signalToNoiseScore, 82);
  assert.equal(report.grade, 'noisy');
  assert.equal(report.items[0]?.key, 'host-ssh-bruteforce');
  assert.equal(report.items[0]?.bucket, 'actionable');
  assert.equal(report.items[1]?.key, 'llm-token-budget');
  assert.equal(report.items[1]?.bucket, 'chronicDrift');
  assert.match(report.items[1]?.recommendation || '', /校准/);
  assert.ok(report.items.some((i) => i.key === 'moss-model-target-degraded' && i.bucket === 'retiredStale'));
});

test('chronic access-5xx-rate incidents are classified as drift and point at the top signature, not a request path', () => {
  const report = buildAlertSignalHygiene({
    checks: [{ key: 'access-5xx-rate', status: 'critical', summary: '最高签名 POST api 503' }],
    incidents: [{ key: 'access-5xx-rate', status: 'open', severity: 'critical', occurrences: 1_560 }],
  });
  assert.equal(report.chronicDriftCount, 1);
  assert.match(report.items[0]?.recommendation ?? '', /已连续触发 1560 次持续 5xx 洪峰；建议按摘要中的最高「方法·类别·状态码」签名并对照访问日志定位/);
});

test('collectTelemetryGovernanceHealthObservation maps live /readyz governance status accurately', async () => {
  const healthy = await collectTelemetryGovernanceHealthObservation(
    'http://127.0.0.1:18093/healthz',
    (async () =>
      new Response(JSON.stringify({ ok: true, checks: { governance: { status: 'up' } } }), {
        status: 200,
      })) as unknown as typeof fetch,
  );
  assert.equal(healthy.key, 'telemetry-governance-health');
  assert.equal(healthy.unhealthy, false);
  assert.match(healthy.summary, /status=up/);

  const degraded = await collectTelemetryGovernanceHealthObservation(
    'http://127.0.0.1:18093/healthz',
    (async () =>
      new Response(
        JSON.stringify({ ok: false, checks: { governance: { status: 'down', reason: 'restore_failed' } } }),
        { status: 503 },
      )) as unknown as typeof fetch,
  );
  assert.equal(degraded.unhealthy, true);
  assert.equal(degraded.severity, 'critical');
  assert.match(degraded.summary, /restore_failed/);
});
