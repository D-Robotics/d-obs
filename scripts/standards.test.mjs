import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSchema } from '../standards/validate.mjs';
import { buildEventPacket, validateEventPacket } from './export-event-packet.mjs';
import { buildMcap, readMcap, SAMPLE_SCHEMA, SNAPSHOT_SCHEMA } from './mcap-export.mjs';
import { tools as dobsTools } from '../plugins/rdk-platform/mcp/dobs-bridge.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schema = (name) => JSON.parse(readFileSync(path.join(root, 'standards/schemas', name), 'utf8'));
const example = (name) => JSON.parse(readFileSync(path.join(root, 'standards/examples', name), 'utf8'));

test('event-packet example (real X5) validates and stays within limits', () => {
  const packet = example('event-packet.example.json');
  assert.deepEqual(validateEventPacket(packet), []);
  assert.ok(packet.samples.length > 0 && packet.samples.length <= 240);
  for (const sample of packet.samples) assert.ok(Object.keys(sample.metrics).length <= 64);
  assert.equal(packet.window.sampleCount, packet.samples.length);
  assert.ok(packet.snapshot.findings.length > 0);
});

test('event-packet validation rejects broken packets', () => {
  const s = schema('event-packet.schema.json');
  const good = example('event-packet.example.json');
  const clone = () => JSON.parse(JSON.stringify(good));
  const errorsFor = (mutate) => { const p = clone(); mutate(p); return validateSchema(s, p); };

  assert.ok(errorsFor((p) => delete p.samples).length > 0);
  assert.ok(errorsFor((p) => { p.trigger.source = 'nope'; }).length > 0);
  assert.ok(errorsFor((p) => { p.device.id = 'Bad Device'; }).length > 0);
  assert.ok(errorsFor((p) => { p.window.sampleCount = 999; }).length > 0);
  assert.ok(errorsFor((p) => { p.samples[0].metrics.bad_key = 'x'; }).length > 0);
  assert.ok(errorsFor((p) => { p.extra = 1; }).length > 0);
});

test('buildEventPacket truncates to the newest 240 samples and flags it', () => {
  const samples = Array.from({ length: 300 }, (_, i) => ({ ts: 1_700_000_000_000 + i * 1000, metrics: { cpu_percent: i } }));
  const packet = buildEventPacket({ samples, device: { id: 'rdk-x5-01' }, trigger: { source: 'burst' } });
  assert.equal(packet.samples.length, 240);
  assert.equal(packet.window.truncated, true);
  assert.equal(packet.window.sampleCount, 240);
  assert.equal(packet.samples[0].ts, 1_700_000_000_000 + 60 * 1000);
  assert.equal(validateEventPacket(packet).length, 0);
});

test('buildEventPacket drops duplicate timestamps and invalid metric keys', () => {
  const packet = buildEventPacket({
    samples: [
      { ts: 1000, metrics: { cpu_percent: 1, 'bad key': 2, nan_like: 'abc' } },
      { ts: 1000, metrics: { cpu_percent: 5 } },
      { ts: 2000, metrics: { cpu_percent: 3 } },
    ],
    device: { id: 'rdk-x5-01' },
    trigger: { source: 'manual', reasons: ['demo'] },
  });
  assert.equal(packet.samples.length, 2);
  assert.equal(packet.samples[0].metrics.cpu_percent, 5);
  assert.ok(!('bad key' in packet.samples[0].metrics));
  assert.ok(!('nan_like' in packet.samples[0].metrics));
  assert.equal(validateEventPacket(packet).length, 0);
});

test('readonly tool catalog: schema, exported tools, and read-only annotations', () => {
  const catalog = example('readonly-tools.example.json');
  assert.deepEqual(validateSchema(schema('readonly-tools.schema.json'), catalog), []);
  assert.equal(catalog.tools.length, 5);
  assert.deepEqual(catalog.tools.map((t) => t.name), ['dobs_status', 'dobs_ask', 'dobs_capabilities', 'dobs_query', 'dobs_tasks']);
  assert.deepEqual(catalog.tools, JSON.parse(JSON.stringify(dobsTools)));
  for (const tool of catalog.tools) {
    assert.equal(tool.annotations.readOnlyHint, true, `${tool.name} must be read-only`);
    assert.equal(tool.annotations.destructiveHint, false, `${tool.name} must not be destructive`);
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
  const broken = JSON.parse(JSON.stringify(catalog));
  broken.tools[0].annotations.readOnlyHint = false;
  assert.ok(validateSchema(schema('readonly-tools.schema.json'), broken).length > 0);
});

test('diagnosis report: real example and minimal report validate', () => {
  const s = schema('diagnosis-report.schema.json');
  assert.deepEqual(validateSchema(s, example('diagnosis-report.example.json')), []);
  assert.deepEqual(validateSchema(s, { title: '最小可用报告' }), []);
  assert.ok(validateSchema(s, { title: 'x', kind: 'bogus' }).length > 0);
  assert.ok(validateSchema(s, { title: 'x', verdict: { level: 'bad' } }).length > 0);
  assert.ok(validateSchema(s, { title: 'x', gaps: [{ refs: [] }] }).length > 0);
});

test('MCAP export round-trips samples, snapshot and metadata', () => {
  const packet = example('event-packet.example.json');
  const bytes = buildMcap(packet);
  assert.ok(bytes.length > 1000);
  const parsed = readMcap(bytes);
  assert.deepEqual(parsed.schemas.map((s) => s.name), [SAMPLE_SCHEMA.name, SNAPSHOT_SCHEMA.name]);
  assert.deepEqual(parsed.channels.map((c) => c.topic), ['/rdk/rdk-x5-01/sample', '/rdk/rdk-x5-01/snapshot']);
  assert.equal(parsed.messages.length, packet.samples.length + 1);
  const sampleChannel = parsed.channels.find((c) => c.topic.endsWith('/sample'));
  const sampleMessages = parsed.messages.filter((m) => m.channelId === sampleChannel.id);
  assert.equal(sampleMessages.length, packet.samples.length);
  const first = JSON.parse(new TextDecoder().decode(sampleMessages[0].data));
  assert.equal(first.ts, packet.samples[0].ts);
  assert.equal(first.metrics.cpu_percent, packet.samples[0].metrics.cpu_percent);
  assert.equal(sampleMessages[0].logTime, BigInt(packet.samples[0].ts) * 1000000n);
  const meta = parsed.metadata['d-obs.edge.event'];
  assert.equal(meta.packetId, packet.packetId);
  assert.equal(meta.sampleCount, String(packet.samples.length));
  assert.equal(meta.deviceId, 'rdk-x5-01');
});

test('MCAP export without snapshot emits a single channel', () => {
  const packet = buildEventPacket({
    samples: [{ ts: 1000, metrics: { cpu_percent: 1 } }, { ts: 2000, metrics: { cpu_percent: 2 } }],
    device: { id: 'rdk-x5-01' },
    trigger: { source: 'manual' },
  });
  const parsed = readMcap(buildMcap(packet));
  assert.equal(parsed.channels.length, 1);
  assert.equal(parsed.messages.length, 2);
});

test('MCAP file is readable by the official @mcap/core reader when available', async () => {
  let core;
  try {
    core = await import('@mcap/core');
  } catch {
    return; // 可选的交叉验证：未安装 @mcap/core 时跳过
  }
  const bytes = buildMcap(example('event-packet.example.json'));
  const reader = new core.McapStreamReader({ validateCrcs: false });
  reader.append(bytes);
  let messages = 0;
  let schemas = 0;
  let channels = 0;
  let metadata = 0;
  for (let r = reader.nextRecord(); r !== undefined; r = reader.nextRecord()) {
    if (r.type === 'Message') {
      messages += 1;
      const decoded = JSON.parse(new TextDecoder().decode(r.data));
      assert.ok(typeof decoded.ts === 'number');
    } else if (r.type === 'Schema') schemas += 1;
    else if (r.type === 'Channel') channels += 1;
    else if (r.type === 'Metadata') metadata += 1;
  }
  assert.equal(messages, 61);
  assert.equal(schemas, 2);
  assert.equal(channels, 2);
  assert.equal(metadata, 1);
});
