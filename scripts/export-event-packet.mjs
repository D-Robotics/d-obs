#!/usr/bin/env node
/**
 * 事件包导出/校验工具（事件包抓拍格式 v1.0，见 standards/01-event-packet.md）。
 *
 * 把「板端秒级环形日志 ring.jsonl + 可选快照 JSON」整理成标准的 edge-event-packet，
 * 与 d-obs 心跳 samples 同形，可直接交给 MCAP 导出（scripts/mcap-export.mjs）或外部工具。
 *
 * 用法：
 *   node scripts/export-event-packet.mjs --ring ring.jsonl --snapshot snap.json \
 *        --device rdk-x5-01 --from 2026-12-23T07:00:00Z --to 2026-12-23T07:05:00Z \
 *        --trigger threshold --reason "temp_c>85" --out packet.json
 *   node scripts/export-event-packet.mjs --validate packet.json
 *
 * 参数：
 *   --ring <file>           ring.jsonl（每行 {"ts":ms,"metrics":{...}}）
 *   --snapshot <file>       edge-setup snapshot 的 JSON（可含外层 {ok,snapshot}）
 *   --device <id>           设备 ID（必填，匹配 ^[a-z0-9][a-z0-9._-]{0,63}$）
 *   --from/--to <ms|ISO>    窗口起止；缺省取样本首尾
 *   --trigger <source>      threshold | command | manual | burst，默认 manual
 *   --reason <text>         触发原因，可重复
 *   --command-id <id>       远程命令 ID（source=command 时）
 *   --model/--firmware/--agent-version <text>
 *   --pre-seconds/--burst-seconds <n>
 *   --out <file>            输出 JSON（缺省 stdout）
 *   --validate <file>       只校验已有事件包
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateSchema } from '../standards/validate.mjs';

export const MAX_SAMPLES = 240;
export const MAX_METRICS = 64;
const METRIC_KEY = /^[A-Za-z_][A-Za-z0-9_.]{0,63}$/;
const DEVICE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function parseTime(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  if (Number.isFinite(num)) return Math.trunc(num);
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function cleanSamples(samples) {
  const byTs = new Map();
  for (const raw of samples ?? []) {
    const ts = Math.trunc(Number(raw?.ts));
    if (!Number.isFinite(ts) || ts < 0 || !raw?.metrics || typeof raw.metrics !== 'object') continue;
    const metrics = {};
    for (const [key, value] of Object.entries(raw.metrics)) {
      if (Object.keys(metrics).length >= MAX_METRICS) break;
      if (!METRIC_KEY.test(key)) continue;
      const num = Number(value);
      if (!Number.isFinite(num)) continue;
      metrics[key] = num;
    }
    if (!Object.keys(metrics).length) continue;
    byTs.set(ts, { ts, metrics });
  }
  const sorted = [...byTs.values()].sort((a, b) => a.ts - b.ts);
  const truncated = sorted.length > MAX_SAMPLES;
  return { samples: truncated ? sorted.slice(-MAX_SAMPLES) : sorted, truncated };
}

function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const snapshot = raw.snapshot && typeof raw.snapshot === 'object' ? raw.snapshot : raw;
  if (!Object.keys(snapshot).length) return undefined;
  // 去掉导出器自己的元字段，保留板端证据本体
  const { ok: _ok, ...rest } = snapshot;
  return rest;
}

export function buildEventPacket({
  samples,
  snapshot,
  device,
  trigger = {},
  window = {},
  packetId,
  notes,
  createdAt = new Date().toISOString(),
}) {
  const deviceId = String(device?.id ?? '').trim();
  if (!DEVICE_ID.test(deviceId)) throw new Error('device_id_invalid');
  const { samples: clean, truncated } = cleanSamples(samples);
  if (!clean.length) throw new Error('no_samples');
  const from = Number.isFinite(window.from) ? Math.trunc(window.from) : clean[0].ts;
  const to = Number.isFinite(window.to) ? Math.trunc(window.to) : clean[clean.length - 1].ts;
  const source = ['threshold', 'command', 'manual', 'burst'].includes(trigger.source) ? trigger.source : 'manual';
  const reasons = Array.isArray(trigger.reasons)
    ? trigger.reasons.map((r) => String(r).trim()).filter(Boolean).slice(0, 16)
    : [];
  const id = String(packetId || `${deviceId}-${new Date(to).toISOString().replace(/[-:.]/g, '').slice(0, 15)}Z`).slice(0, 128);
  const packet = {
    schemaVersion: '1.0',
    kind: 'edge-event-packet',
    packetId: id,
    createdAt,
    device: {
      id: deviceId,
      ...(device.model ? { model: String(device.model).slice(0, 120) } : {}),
      ...(device.firmware ? { firmware: String(device.firmware).slice(0, 120) } : {}),
      ...(device.agentVersion ? { agentVersion: String(device.agentVersion).slice(0, 40) } : {}),
    },
    trigger: {
      source,
      at: Number.isFinite(trigger.at) ? Math.trunc(trigger.at) : to,
      ...(reasons.length ? { reasons } : {}),
      ...(trigger.commandId ? { commandId: String(trigger.commandId).slice(0, 128) } : {}),
      ...(trigger.actor ? { actor: String(trigger.actor).slice(0, 120) } : {}),
    },
    window: {
      from,
      to,
      sampleCount: clean.length,
      ...(Number.isFinite(window.intervalHintSeconds) ? { intervalHintSeconds: window.intervalHintSeconds } : {}),
      ...(Number.isFinite(window.preSeconds) ? { preSeconds: Math.trunc(window.preSeconds) } : {}),
      ...(Number.isFinite(window.burstSeconds) ? { burstSeconds: Math.trunc(window.burstSeconds) } : {}),
      ...(truncated || window.truncated ? { truncated: true } : {}),
    },
    samples: clean,
    ...(normalizeSnapshot(snapshot) ? { snapshot: normalizeSnapshot(snapshot) } : {}),
    ...(notes ? { notes: String(notes).slice(0, 2000) } : {}),
  };
  return packet;
}

export function validateEventPacket(packet) {
  const schema = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../standards/schemas/event-packet.schema.json'), 'utf8'));
  return validateSchema(schema, packet);
}

function parseArgs(argv) {
  const out = { reasons: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    switch (arg) {
      case '--ring': out.ring = next(); break;
      case '--snapshot': out.snapshot = next(); break;
      case '--device': out.device = next(); break;
      case '--from': out.from = next(); break;
      case '--to': out.to = next(); break;
      case '--trigger': out.trigger = next(); break;
      case '--reason': out.reasons.push(next()); break;
      case '--command-id': out.commandId = next(); break;
      case '--actor': out.actor = next(); break;
      case '--model': out.model = next(); break;
      case '--firmware': out.firmware = next(); break;
      case '--agent-version': out.agentVersion = next(); break;
      case '--pre-seconds': out.preSeconds = Number(next()); break;
      case '--burst-seconds': out.burstSeconds = Number(next()); break;
      case '--packet-id': out.packetId = next(); break;
      case '--notes': out.notes = next(); break;
      case '--out': out.out = next(); break;
      case '--validate': out.validate = next(); break;
      case '--help': out.help = true; break;
      default: throw new Error(`unknown_argument:${arg}`);
    }
  }
  return out;
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help || (!args.ring && !args.validate)) {
    process.stdout.write(readFileSync(new URL(import.meta.url)).toString().split('\n').slice(1, 24).join('\n').replace(/^\/\*\*? ?| ?\*\/?/gm, '') + '\n');
    return;
  }
  if (args.validate) {
    const packet = JSON.parse(readFileSync(args.validate, 'utf8'));
    const errors = validateEventPacket(packet);
    if (errors.length) {
      for (const error of errors) process.stderr.write(`${error.pointer}: ${error.message}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`ok ${args.validate}\n`);
    return;
  }
  const lines = readFileSync(args.ring, 'utf8').split('\n').filter((line) => line.trim());
  const rawSamples = lines.map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  const from = parseTime(args.from);
  const to = parseTime(args.to);
  const windowed = rawSamples.filter((sample) => {
    const ts = Number(sample?.ts);
    if (!Number.isFinite(ts)) return false;
    if (from !== null && ts < from) return false;
    if (to !== null && ts > to) return false;
    return true;
  });
  const snapshot = args.snapshot ? JSON.parse(readFileSync(args.snapshot, 'utf8')) : undefined;
  const packet = buildEventPacket({
    samples: windowed,
    snapshot,
    device: { id: args.device, model: args.model, firmware: args.firmware, agentVersion: args.agentVersion },
    trigger: { source: args.trigger || 'manual', reasons: args.reasons, commandId: args.commandId, actor: args.actor, at: to ?? undefined },
    window: { from: from ?? undefined, to: to ?? undefined, preSeconds: args.preSeconds, burstSeconds: args.burstSeconds, intervalHintSeconds: 1 },
    packetId: args.packetId,
    notes: args.notes,
  });
  const errors = validateEventPacket(packet);
  if (errors.length) {
    for (const error of errors) process.stderr.write(`${error.pointer}: ${error.message}\n`);
    process.exitCode = 1;
    return;
  }
  const body = JSON.stringify(packet, null, 2) + '\n';
  if (args.out) { writeFileSync(args.out, body); process.stdout.write(`wrote ${args.out} (${packet.window.sampleCount} samples)\n`); }
  else process.stdout.write(body);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { main(process.argv.slice(2)); } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
