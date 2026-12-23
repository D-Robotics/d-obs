#!/usr/bin/env node
/**
 * MCAP 导出工具（导出约定见 standards/03-mcap-export.md）。
 *
 * 把事件包（edge-event-packet v1.0）或 ring.jsonl 写成标准 MCAP 文件，MCAP 是开放容器格式，
 * Lichtblick / Foxglove / Rerun 等任何支持 MCAP 的查看器都能直接打开。
 * 本实现零依赖，只写顺序数据段（无 chunk、无索引），带 Schema/Channel/Metadata 与 CRC 关闭标记。
 *
 * 用法：
 *   node scripts/mcap-export.mjs --packet packet.json --out event.mcap
 *   node scripts/mcap-export.mjs --ring ring.jsonl --device rdk-x5-01 --out samples.mcap
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAGIC = Uint8Array.from([0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a]); // "\x89MCAP0\r\n"
const OP_HEADER = 0x01;
const OP_FOOTER = 0x02;
const OP_SCHEMA = 0x03;
const OP_CHANNEL = 0x04;
const OP_MESSAGE = 0x05;
const OP_METADATA = 0x0c;
const OP_DATA_END = 0x0f;

const encoder = new TextEncoder();

function concat(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}
const u8 = (value) => Uint8Array.from([value & 0xff]);
const u16 = (value) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, value, true); return b; };
const u32 = (value) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, value, true); return b; };
const u64 = (value) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(value), true); return b; };
const str = (value) => { const bytes = encoder.encode(String(value)); return concat([u32(bytes.length), bytes]); };
const bytes = (value) => { const b = value instanceof Uint8Array ? value : encoder.encode(JSON.stringify(value)); return concat([u32(b.length), b]); };
// Message.data 没有长度前缀（记录长度本身限定边界）；Schema.data 有 uint32 长度前缀
const rawBytes = (value) => value instanceof Uint8Array ? value : encoder.encode(JSON.stringify(value));
const strMap = (map) => {
  const parts = [];
  for (const [key, value] of Object.entries(map || {})) {
    if (value === undefined || value === null) continue;
    parts.push(str(key), str(value));
  }
  const body = concat(parts);
  return concat([u32(body.length), body]);
};
const record = (opcode, body) => concat([u8(opcode), u64(body.length), body]);

export const SAMPLE_SCHEMA = {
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

export const SNAPSHOT_SCHEMA = {
  name: 'd-obs.edge.snapshot.v1',
  encoding: 'jsonschema',
  schema: { type: 'object', description: 'edge-setup snapshot JSON（未裁剪）' },
};

function wrap(packet) {
  const samples = Array.isArray(packet?.samples) ? packet.samples : [];
  return {
    samples,
    snapshot: packet?.snapshot,
    deviceId: packet?.device?.id || 'unknown',
    meta: {
      packetId: packet?.packetId || '',
      schemaVersion: packet?.schemaVersion || '1.0',
      deviceId: packet?.device?.id || '',
      model: packet?.device?.model || '',
      firmware: packet?.device?.firmware || '',
      agentVersion: packet?.device?.agentVersion || '',
      triggerSource: packet?.trigger?.source || '',
      triggerReasons: (packet?.trigger?.reasons || []).join(';'),
      windowFrom: packet?.window?.from ?? '',
      windowTo: packet?.window?.to ?? '',
      sampleCount: String(samples.length),
      exportedAt: new Date().toISOString(),
    },
  };
}

export function buildMcap(packet, { profile = 'd-obs/edge-event/1', library = 'd-obs-mcap-export 1.0.0' } = {}) {
  const { samples, snapshot, deviceId, meta } = wrap(packet);
  if (!samples.length) throw new Error('no_samples');
  const parts = [MAGIC];
  parts.push(record(OP_HEADER, concat([str(profile), str(library)])));

  const sampleTopic = `/rdk/${deviceId}/sample`;
  parts.push(record(OP_SCHEMA, concat([u16(1), str(SAMPLE_SCHEMA.name), str(SAMPLE_SCHEMA.encoding), bytes(SAMPLE_SCHEMA.schema)])));
  parts.push(record(OP_CHANNEL, concat([u16(1), u16(1), str(sampleTopic), str('json'), strMap({ device: deviceId })])));
  samples.forEach((sample, index) => {
    const tsMs = Math.trunc(Number(sample.ts));
    const logTime = BigInt(tsMs) * 1000000n;
    const body = concat([
      u16(1), u32(index & 0xffffffff), u64(logTime), u64(logTime),
      rawBytes({ ts: tsMs, metrics: sample.metrics || {} }),
    ]);
    parts.push(record(OP_MESSAGE, body));
  });

  if (snapshot && typeof snapshot === 'object') {
    const snapshotTopic = `/rdk/${deviceId}/snapshot`;
    const at = Math.trunc(Number(packet.window?.to ?? packet.trigger?.at ?? Date.now()));
    const logTime = BigInt(at) * 1000000n;
    parts.push(record(OP_SCHEMA, concat([u16(2), str(SNAPSHOT_SCHEMA.name), str(SNAPSHOT_SCHEMA.encoding), bytes(SNAPSHOT_SCHEMA.schema)])));
    parts.push(record(OP_CHANNEL, concat([u16(2), u16(2), str(snapshotTopic), str('json'), strMap({ device: deviceId })])));
    parts.push(record(OP_MESSAGE, concat([u16(2), u32(0), u64(logTime), u64(logTime), rawBytes(snapshot)])));
  }

  parts.push(record(OP_METADATA, concat([str('d-obs.edge.event'), strMap(meta)])));
  // 顺序数据段：CRC 写 0 表示不校验；无 Summary 段，summary_start/summary_offset_start 写 0
  parts.push(record(OP_DATA_END, u32(0)));
  parts.push(record(OP_FOOTER, concat([u64(0), u64(0), u32(0)])));
  parts.push(MAGIC);
  return concat(parts);
}

/** 顺序读取 MCAP，只取本工具关心的信息，用于无依赖自测。 */
export function readMcap(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const magicOk = (offset) => MAGIC.every((b, i) => buffer[offset + i] === b);
  if (!magicOk(0) || !magicOk(buffer.length - MAGIC.length)) throw new Error('mcap_magic_invalid');
  let offset = MAGIC.length;
  const result = { schemas: [], channels: [], messages: [], metadata: {} };
  const decoder = new TextDecoder();
  const readStr = (pos) => { const len = view.getUint32(pos, true); const s = decoder.decode(buffer.subarray(pos + 4, pos + 4 + len)); return [s, pos + 4 + len]; };
  const readBytes = (pos) => { const len = view.getUint32(pos, true); return [buffer.subarray(pos + 4, pos + 4 + len), pos + 4 + len]; };
  const readMap = (pos) => {
    const total = view.getUint32(pos, true);
    let p = pos + 4;
    const end = p + total;
    const out = {};
    while (p < end) { let k; let v; [k, p] = readStr(p); [v, p] = readStr(p); out[k] = v; }
    return [out, end];
  };
  while (offset < buffer.length - MAGIC.length) {
    const opcode = buffer[offset];
    const length = Number(view.getBigUint64(offset + 1, true));
    let p = offset + 9;
    const end = p + length;
    if (opcode === OP_SCHEMA) {
      const id = view.getUint16(p, true); p += 2;
      let name; let encoding; let data;
      [name, p] = readStr(p); [encoding, p] = readStr(p); [data, p] = readBytes(p);
      result.schemas.push({ id, name, encoding, data });
    } else if (opcode === OP_CHANNEL) {
      const id = view.getUint16(p, true); p += 2;
      const schemaId = view.getUint16(p, true); p += 2;
      let topic; let encoding; let meta;
      [topic, p] = readStr(p); [encoding, p] = readStr(p); [meta, p] = readMap(p);
      result.channels.push({ id, schemaId, topic, encoding, metadata: meta });
    } else if (opcode === OP_MESSAGE) {
      const channelId = view.getUint16(p, true); p += 2;
      const sequence = view.getUint32(p, true); p += 4;
      const logTime = view.getBigUint64(p, true); p += 8;
      const publishTime = view.getBigUint64(p, true); p += 8;
      const data = buffer.subarray(p, end);
      result.messages.push({ channelId, sequence, logTime, publishTime, data });
    } else if (opcode === OP_METADATA) {
      let name; let meta;
      [name, p] = readStr(p); [meta, p] = readMap(p);
      result.metadata[name] = meta;
    }
    offset = end;
  }
  return result;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--packet') out.packet = next();
    else if (arg === '--ring') out.ring = next();
    else if (arg === '--device') out.device = next();
    else if (arg === '--out') out.out = next();
    else if (arg === '--help') out.help = true;
    else throw new Error(`unknown_argument:${arg}`);
  }
  return out;
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help || (!args.packet && !args.ring)) {
    process.stdout.write(readFileSync(new URL(import.meta.url)).toString().split('\n').slice(1, 12).join('\n').replace(/^\/\*\*? ?| ?\*\/?/gm, '') + '\n');
    return;
  }
  let packet;
  if (args.packet) {
    packet = JSON.parse(readFileSync(args.packet, 'utf8'));
  } else {
    const samples = readFileSync(args.ring, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    packet = { schemaVersion: '1.0', kind: 'edge-event-packet', device: { id: args.device || 'unknown' }, trigger: { source: 'manual' }, window: { from: samples[0]?.ts, to: samples.at(-1)?.ts, sampleCount: samples.length }, samples };
  }
  const mcap = buildMcap(packet);
  const outFile = args.out || `${packet.device?.id || 'event'}.mcap`;
  writeFileSync(outFile, mcap);
  process.stdout.write(`wrote ${outFile} (${mcap.length} bytes, ${packet.samples?.length || 0} samples)\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { main(process.argv.slice(2)); } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
