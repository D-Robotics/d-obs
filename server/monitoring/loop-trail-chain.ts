/**
 * 闭环留痕链（纯计算，无 I/O）。
 *
 * 把一次告警 / 事故从开启、升级、恢复，到人工处置与证据采集的每一步，按发生顺序串成一条
 * 可校验的追加式记录。每条记录的哈希覆盖「上一条记录的哈希 + 本条内容的规范化 JSON」，
 * 因此任何一条被改写、插入、删除或重排，都会使其后所有哈希对不上。
 *
 * 信任边界（如实声明）：哈希链证明「记录自写入后未被改动」，不证明「没发生的事没被写成发生」，
 * 也发现不了整条链被删除或尾部被截断——那需要链外见证（本平台的见证是每小时的异地备份）。
 * 链按流划分（默认每个事故一条），各流互不影响，不设全局单点。
 */
import { createHash } from 'node:crypto';

export const TRAIL_GENESIS = '0'.repeat(64);
export const TRAIL_HASH_PATTERN = /^[0-9a-f]{64}$/;
/** 流标识：`<类别>:<对象键>`，类别为小写字母开头，对象键不含空白，总长不超过 248。 */
export const TRAIL_STREAM_PATTERN = /^[a-z][a-z0-9_-]{0,40}:[^\s]{1,200}$/;
export const TRAIL_DETAIL_MAX_CHARS = 800;

export type TrailActorType = 'system' | 'sso' | 'token' | 'assistant';

export interface TrailActor {
  type: TrailActorType;
  /** 系统组件名或经脱敏的操作者引用；不得放入邮箱、姓名等可直接识别个人的信息。 */
  ref: string;
}

export interface TrailSubject {
  kind: string;
  key: string;
  objectId?: string;
  tenantId?: string;
}

/** 证据摘要：只记录哈希与计数，证据本体仍在证据快照表。 */
export interface TrailEvidenceRef {
  hash: string;
  eventCount?: number;
  sampleCount?: number;
  sourceCount?: number;
}

export interface TrailRecordInput {
  stream: string;
  /** 流内序号，从 1 开始连续递增。 */
  seq: number;
  prevHash: string;
  /** ISO 8601 时间。 */
  at: string;
  actor: TrailActor;
  action: string;
  subject: TrailSubject;
  detail?: string;
  evidence?: TrailEvidenceRef;
}

export interface TrailRecord extends TrailRecordInput {
  hash: string;
}

export type TrailVerifyFailure =
  | 'invalid_stream'
  | 'invalid_seq'
  | 'invalid_prev_hash'
  | 'hash_mismatch'
  | 'invalid_record';

export interface TrailVerifyResult {
  ok: boolean;
  records: number;
  /** 首条对不上的记录序号；链完整时为 null。 */
  brokenAt: number | null;
  failure: TrailVerifyFailure | null;
}

/** 规范化：对象键排序、丢弃 undefined 与函数、非有限数与 BigInt 归一、二进制转 base64。 */
function normalize(value: unknown): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case 'string': return value;
    case 'boolean': return value;
    case 'number': return Number.isFinite(value) ? value : null;
    case 'bigint': return value.toString();
    case 'undefined':
    case 'function':
    case 'symbol':
      return undefined;
    default: break;
  }
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) {
      const normalized = normalize(item);
      items.push(normalized === undefined ? null : normalized);
    }
    return items;
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.from(value).toString('base64');
  if (value instanceof Map) return normalize(Object.fromEntries(value));
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const normalized = normalize((value as Record<string, unknown>)[key]);
    if (normalized !== undefined) output[key] = normalized;
  }
  return output;
}

/** 规范化 JSON：同一内容无论键的书写顺序、对象来源如何，输出恒相同。 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value)) ?? 'null';
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 任意 JSON 的内容哈希，用于给证据快照等外部内容留下可复核的指纹。 */
export function evidenceDigest(value: unknown): string {
  return sha256(canonicalJson(value));
}

/** 被哈希覆盖的内容：除 hash 外的全部字段（含 prevHash 与 seq）。 */
function hashedContent(input: TrailRecordInput): string {
  const { stream, seq, prevHash, at, actor, action, subject, detail, evidence } = input;
  return canonicalJson({ stream, seq, prevHash, at, actor, action, subject, detail: detail ?? null, evidence: evidence ?? null });
}

/** 记录哈希 = sha256(prevHash + 换行 + 规范化内容)。 */
export function trailRecordHash(input: TrailRecordInput): string {
  return sha256(`${input.prevHash}\n${hashedContent(input)}`);
}

export function sealTrailRecord(input: TrailRecordInput): TrailRecord {
  return { ...input, hash: trailRecordHash(input) };
}

function validActor(actor: unknown): actor is TrailActor {
  if (!actor || typeof actor !== 'object') return false;
  const { type, ref } = actor as Record<string, unknown>;
  return (type === 'system' || type === 'sso' || type === 'token' || type === 'assistant')
    && typeof ref === 'string' && ref.length > 0 && ref.length <= 200;
}

function validSubject(subject: unknown): subject is TrailSubject {
  if (!subject || typeof subject !== 'object') return false;
  const { kind, key, objectId, tenantId } = subject as Record<string, unknown>;
  return typeof kind === 'string' && kind.length > 0 && kind.length <= 64
    && typeof key === 'string' && key.length > 0 && key.length <= 240
    && (objectId === undefined || (typeof objectId === 'string' && objectId.length <= 240))
    && (tenantId === undefined || (typeof tenantId === 'string' && tenantId.length <= 240));
}

function validRecordShape(record: unknown): record is TrailRecord {
  if (!record || typeof record !== 'object') return false;
  const candidate = record as Record<string, unknown>;
  if (typeof candidate.stream !== 'string' || !TRAIL_STREAM_PATTERN.test(candidate.stream)) return false;
  if (!Number.isSafeInteger(candidate.seq) || (candidate.seq as number) < 1) return false;
  if (typeof candidate.prevHash !== 'string' || !TRAIL_HASH_PATTERN.test(candidate.prevHash)) return false;
  if (typeof candidate.at !== 'string' || Number.isNaN(Date.parse(candidate.at))) return false;
  if (typeof candidate.action !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(candidate.action)) return false;
  if (!validActor(candidate.actor) || !validSubject(candidate.subject)) return false;
  if (candidate.detail !== undefined && (typeof candidate.detail !== 'string' || candidate.detail.length > TRAIL_DETAIL_MAX_CHARS)) return false;
  if (candidate.evidence !== undefined) {
    const evidence = candidate.evidence as Record<string, unknown> | null;
    if (!evidence || typeof evidence !== 'object') return false;
    if (typeof evidence.hash !== 'string' || !TRAIL_HASH_PATTERN.test(evidence.hash)) return false;
  }
  return typeof candidate.hash === 'string' && TRAIL_HASH_PATTERN.test(candidate.hash);
}

/**
 * 校验一条流上的记录序列：序号从 1 连续递增、首条指向创世哈希、逐条 prevHash 相接且哈希可复算。
 * 只校验给定序列自身的完整性；序列之外的删除（截尾）不在可证明范围内。
 */
export function verifyTrailChain(records: readonly unknown[]): TrailVerifyResult {
  let expectedSeq = 1;
  let expectedPrev = TRAIL_GENESIS;
  for (const record of records) {
    if (!validRecordShape(record)) {
      return { ok: false, records: records.length, brokenAt: expectedSeq, failure: 'invalid_record' };
    }
    if (records.length > 1 && record.stream !== (records[0] as TrailRecord).stream) {
      return { ok: false, records: records.length, brokenAt: expectedSeq, failure: 'invalid_stream' };
    }
    if (record.seq !== expectedSeq) {
      return { ok: false, records: records.length, brokenAt: expectedSeq, failure: 'invalid_seq' };
    }
    if (record.prevHash !== expectedPrev) {
      return { ok: false, records: records.length, brokenAt: expectedSeq, failure: 'invalid_prev_hash' };
    }
    if (trailRecordHash(record) !== record.hash) {
      return { ok: false, records: records.length, brokenAt: expectedSeq, failure: 'hash_mismatch' };
    }
    expectedPrev = record.hash;
    expectedSeq += 1;
  }
  return { ok: true, records: records.length, brokenAt: null, failure: null };
}
