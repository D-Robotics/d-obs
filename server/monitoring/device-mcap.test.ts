import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMcap } from '../../scripts/mcap-export.mjs';
import { buildDeviceMcap } from './device-mcap.js';

test('device sample export produces a readable MCAP with ordered samples and metadata', () => {
  const buffer = buildDeviceMcap({
    deviceId: 'rdk-x5-01',
    model: 'RDK X5',
    firmware: '3.5.0',
    agentVersion: '1.5.0',
    windowFrom: 1_800_000_000_000,
    windowTo: 1_800_000_030_000,
    samples: [
      { ts: 1_800_000_020_000, metrics: { cpu_percent: 22.5, temp_c: 58.2 } },
      { ts: 1_800_000_000_000, metrics: { cpu_percent: 12.1 } },
      { ts: 1_800_000_010_000, metrics: { cpu_percent: 18.4 } },
    ],
  });
  assert.ok(buffer instanceof Uint8Array);
  assert.ok(buffer.length > 100);
  const parsed = readMcap(buffer);
  assert.equal(parsed.schemas.length, 1);
  assert.equal(parsed.schemas[0].name, 'd-obs.edge.sample.v1');
  assert.equal(parsed.channels.length, 1);
  assert.equal(parsed.channels[0].topic, '/rdk/rdk-x5-01/sample');
  assert.equal(parsed.messages.length, 3);
  const times = parsed.messages.map((m: { logTime: bigint }) => Number(m.logTime / 1_000_000n));
  assert.deepEqual(times, [1_800_000_000_000, 1_800_000_010_000, 1_800_000_020_000]);
  const first = JSON.parse(new TextDecoder().decode(parsed.messages[0].data));
  assert.deepEqual(first, { ts: 1_800_000_000_000, metrics: { cpu_percent: 12.1 } });
  assert.equal(parsed.metadata['d-obs.edge.event'].deviceId, 'rdk-x5-01');
  assert.equal(parsed.metadata['d-obs.edge.event'].sampleCount, '3');
});

test('device sample export rejects an empty sample window', () => {
  assert.throws(() => buildDeviceMcap({ deviceId: 'rdk-x5-01', samples: [] }), /no_samples/);
  assert.throws(() => buildDeviceMcap({ deviceId: 'rdk-x5-01', samples: [{ ts: Number.NaN, metrics: {} }] }), /no_samples/);
});
