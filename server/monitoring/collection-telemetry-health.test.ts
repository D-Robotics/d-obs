import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectCollectionReceipts } from './collection-telemetry-health.js';

test('collection separates process intake, persistence, unobserved history and disabled storage', () => {
  const now = Date.parse('2026-11-25T00:30:00.000Z');
  const intake = {
    traces: { received: 40, accepted: 5, rejected: 8, requestErrors: 2 },
    logs: { received: 17, accepted: 12, rejected: 0, requestErrors: 0 },
    metrics: { received: null, accepted: 40, rejected: null, requestErrors: 3 },
  };
  const receipts = {
    traces: { ready: true, lastAt: '2026-11-25T00:05:00.000Z' },
    logs: { ready: null, lastAt: null },
    metrics: { ready: true, lastAt: null },
  };
  const [traces, logs, metrics] = projectCollectionReceipts(true, intake, receipts, now);
  assert.equal(traces.persistence, 'older-record');
  assert.equal(traces.received, 40);
  assert.equal(logs.persistence, 'unknown', 'process acceptance cannot imply a successful current DB read');
  assert.equal(metrics.persistence, 'committed');
  assert.equal(metrics.lastPersistedAt, null, 'client timestamps are not commit receipts');
  assert.equal(metrics.received, null, 'old accepted counter cannot supply incoming count');
  assert.deepEqual(projectCollectionReceipts(false, intake, receipts, now).map((row) => row.persistence),
    ['storage-off', 'storage-off', 'storage-off']);
});
