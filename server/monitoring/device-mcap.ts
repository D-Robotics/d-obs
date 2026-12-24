/**
 * 设备样本 → MCAP（导出约定见 standards/03-mcap-export.md）。
 *
 * 零依赖顺序数据段写入：Schema / Channel / Message / Metadata / DataEnd / Footer。
 * 用于把云端已落库的设备样本窗口导出成开放容器，Lichtblick / Foxglove / Rerun 可直接回放。
 */
const MAGIC = Uint8Array.from([0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a]);
const OP_HEADER = 0x01;
const OP_FOOTER = 0x02;
const OP_SCHEMA = 0x03;
const OP_CHANNEL = 0x04;
const OP_MESSAGE = 0x05;
const OP_METADATA = 0x0c;
const OP_DATA_END = 0x0f;
const encoder = new TextEncoder();

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}
const u8 = (value: number) => Uint8Array.from([value & 0xff]);
const u16 = (value: number) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, value, true); return b; };
const u32 = (value: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, value, true); return b; };
const u64 = (value: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, value, true); return b; };
const str = (value: unknown) => { const bytes = encoder.encode(String(value)); return concat([u32(bytes.length), bytes]); };
const jsonBytes = (value: unknown) => { const bytes = encoder.encode(JSON.stringify(value)); return concat([u32(bytes.length), bytes]); };
const rawBytes = (value: unknown) => encoder.encode(JSON.stringify(value));
const strMap = (map: Record<string, unknown>) => {
  const parts: Uint8Array[] = [];
  for (const [key, value] of Object.entries(map)) {
    if (value === undefined || value === null) continue;
    parts.push(str(key), str(value));
  }
  const body = concat(parts);
  return concat([u32(body.length), body]);
};
const record = (opcode: number, body: Uint8Array) => concat([u8(opcode), u64(BigInt(body.length)), body]);

export type DeviceMcapSample = { ts: number; metrics: Record<string, number> };
export type DeviceMcapInput = {
  deviceId: string;
  model?: string;
  firmware?: string;
  agentVersion?: string;
  samples: readonly DeviceMcapSample[];
  windowFrom?: number;
  windowTo?: number;
};

const SAMPLE_SCHEMA = {
  name: 'd-obs.edge.sample.v1',
  encoding: 'jsonschema',
  schema: {
    type: 'object',
    required: ['ts', 'metrics'],
    properties: {
      ts: { type: 'integer', description: 'epoch ms' },
      metrics: { type: 'object', additionalProperties: { type: 'number' } },
    },
  },
};

export function buildDeviceMcap(input: DeviceMcapInput): Uint8Array {
  const samples = [...input.samples]
    .filter((sample) => Number.isFinite(Number(sample.ts)))
    .sort((a, b) => Number(a.ts) - Number(b.ts));
  if (!samples.length) throw new Error('no_samples');
  const deviceId = input.deviceId || 'unknown';
  const parts: Uint8Array[] = [MAGIC];
  parts.push(record(OP_HEADER, concat([str('d-obs/edge-event/1'), str('d-obs-device-mcap 1.0.0')])));
  parts.push(record(OP_SCHEMA, concat([
    u16(1), str(SAMPLE_SCHEMA.name), str(SAMPLE_SCHEMA.encoding), jsonBytes(SAMPLE_SCHEMA.schema),
  ])));
  parts.push(record(OP_CHANNEL, concat([
    u16(1), u16(1), str(`/rdk/${deviceId}/sample`), str('json'), strMap({ device: deviceId }),
  ])));
  samples.forEach((sample, index) => {
    const tsMs = Math.trunc(Number(sample.ts));
    const logTime = BigInt(tsMs) * 1_000_000n;
    parts.push(record(OP_MESSAGE, concat([
      u16(1), u32(index & 0xffffffff), u64(logTime), u64(logTime),
      rawBytes({ ts: tsMs, metrics: sample.metrics || {} }),
    ])));
  });
  parts.push(record(OP_METADATA, concat([
    str('d-obs.edge.event'),
    strMap({
      deviceId,
      model: input.model ?? '',
      firmware: input.firmware ?? '',
      agentVersion: input.agentVersion ?? '',
      windowFrom: input.windowFrom ?? samples[0].ts,
      windowTo: input.windowTo ?? samples[samples.length - 1].ts,
      sampleCount: samples.length,
      exportedAt: new Date().toISOString(),
    }),
  ])));
  parts.push(record(OP_DATA_END, u32(0)));
  parts.push(record(OP_FOOTER, concat([u64(0n), u64(0n), u32(0)])));
  parts.push(MAGIC);
  return concat(parts);
}
