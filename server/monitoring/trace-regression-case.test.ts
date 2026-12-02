import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DataCenterService } from './data-center-service.js';
import { projectTraceRegressionCase } from './trace-regression-case.js';
import type { RunObservabilityDetail } from '../observability/run-observability-service.js';

test('reviewed Trace case projection excludes raw content and creates idempotent owned dataset snapshots', async () => {
  const run = {
    runRef: 'run-public-reference', environment: 'production', startedAt: '2026-11-25T00:00:00Z',
    outcome: 'timeout', elapsedMs: 8000, firstTextMs: 0,
    producer: { studioVersion: '1.0', mossVersion: '2.0' },
  };
  const trace = {
    run, coverage: { state: 'partial' },
    traces: [{ body: 'PRIVILEGED RAW CONTENT' }],
    conversationContext: { message: 'SHOULD NOT COPY' },
  } as unknown as RunObservabilityDetail;
  assert.throws(() => projectTraceRegressionCase({ ...trace, run: { ...trace.run, outcome: 'completed' } }, 'response received'), /requires_failure/);
  const reviewed = projectTraceRegressionCase(trace, 'Returns one reply within five seconds');
  const bytes = Buffer.from(JSON.stringify(reviewed));
  assert.doesNotMatch(bytes.toString('utf8'), /PRIVILEGED RAW CONTENT|SHOULD NOT COPY/);
  assert.equal(reviewed.source.firstTextMs, null);
  const directory = await mkdtemp(join(tmpdir(), 'trace-case-'));
  try {
    const service = new DataCenterService({ dataDir: directory });
    const options = { project: 'Studio AI', datasetName: 'Regression cases', bytes };
    const [first, duplicate] = await Promise.all([
      service.archiveTraceRegressionCase('sso:alice', options), service.archiveTraceRegressionCase('sso:alice', options),
    ]);
    assert.equal(first.dataset.id, duplicate.dataset.id);
    assert.equal(first.dataset.version, 1);
    assert.equal(Number(first.reused)+Number(duplicate.reused), 1);
    const next = await service.archiveTraceRegressionCase('sso:alice', { ...options, bytes: Buffer.from('{"next":true}') });
    assert.equal(next.dataset.version, 2);
    assert.deepEqual(next.dataset.assetIds, [first.asset.id, next.asset.id]);
    assert.deepEqual((await service.getDataset('sso:alice', first.dataset.id)).assetIds, [first.asset.id]);
    assert.deepEqual((await service.readAsset('sso:alice', first.asset.id)).data, bytes);
    await assert.rejects(service.getDataset('sso:bob', first.dataset.id), /not_found/);
    await assert.rejects(service.readAsset('sso:bob', first.asset.id), /not_found/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
