import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TRAIL_GENESIS,
  canonicalJson,
  evidenceDigest,
  sealTrailRecord,
  trailRecordHash,
  verifyTrailChain,
  type TrailRecord,
  type TrailRecordInput,
} from './loop-trail-chain.js';

const subject = { kind: 'incident', key: 'api-5xx-spike', objectId: 'service/rdkstudio-web', tenantId: 'platform' };
const system = { type: 'system' as const, ref: 'alert-worker' };
const base = (seq: number, prevHash: string, action: string, detail: string): TrailRecordInput => ({
  stream: 'incident:api-5xx-spike', seq, prevHash, at: `2026-12-12T01:0${seq}:00.000Z`, actor: system, action, subject, detail,
});

/** 依次封印一条完整的链。 */
function chain(actions: string[]): TrailRecord[] {
  const records: TrailRecord[] = [];
  let prev = TRAIL_GENESIS;
  actions.forEach((action, index) => {
    const record = sealTrailRecord(base(index + 1, prev, action, `${action} #${index + 1}`));
    records.push(record);
    prev = record.hash;
  });
  return records;
}

test('规范化 JSON：键的书写顺序与来源不影响结果；无法 JSON 化的值被归一', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
  assert.equal(canonicalJson(new Map([['b', 1], ['a', 2]])), '{"a":2,"b":1}');
  assert.equal(canonicalJson({ skip: undefined, nil: NaN, big: BigInt(7), bytes: Buffer.from([1, 2, 3]) }),
    '{"big":"7","bytes":"AQID","nil":null}');
  assert.equal(canonicalJson([undefined, 1]), '[null,1]');
  assert.equal(evidenceDigest({ a: 1, b: [2, 3] }), evidenceDigest({ b: [2, 3], a: 1 }));
  assert.notEqual(evidenceDigest({ a: 1 }), evidenceDigest({ a: 2 }));
});

test('记录哈希覆盖上一条哈希与序号：内容相同但位置不同的记录哈希不同', () => {
  const first = sealTrailRecord(base(1, TRAIL_GENESIS, 'opened', 'x'));
  assert.match(first.hash, /^[0-9a-f]{64}$/);
  assert.equal(trailRecordHash(first), first.hash, '同一输入可复算出同一哈希');
  assert.notEqual(trailRecordHash({ ...first, seq: 2 }), first.hash, '序号被哈希覆盖');
  assert.notEqual(trailRecordHash({ ...first, prevHash: 'f'.repeat(64) }), first.hash, '上一条哈希被覆盖');
});

test('完整链通过校验；改写、插入、删除、重排、篡改序号与伪造证据哈希都会被定位', () => {
  const records = chain(['opened', 'escalated', 'evidence_captured', 'resolved']);
  assert.deepEqual(verifyTrailChain(records), { ok: true, records: 4, brokenAt: null, failure: null });
  assert.deepEqual(verifyTrailChain([]), { ok: true, records: 0, brokenAt: null, failure: null });

  const rewritten = records.map((record) => ({ ...record }));
  rewritten[2].detail = 'resolved without evidence';
  assert.equal(verifyTrailChain(rewritten).brokenAt, 3);
  assert.equal(verifyTrailChain(rewritten).failure, 'hash_mismatch');

  const swapped = [records[0], records[2], records[1], records[3]];
  assert.equal(verifyTrailChain(swapped).brokenAt, 2);

  const deletedMiddle = [records[0], records[2], records[3]];
  assert.equal(verifyTrailChain(deletedMiddle).brokenAt, 2);

  const forged = records.map((record) => ({ ...record }));
  forged[1].actor = { type: 'sso', ref: 'someone-else' };
  assert.equal(verifyTrailChain(forged).brokenAt, 2);

  const inserted = [records[0], sealTrailRecord(base(2, records[0].hash, 'closed', 'forged closure')), ...records.slice(1)];
  assert.equal(verifyTrailChain(inserted).brokenAt, 3);

  const resequenced = records.map((record, index) => ({ ...record, seq: index + 2 }));
  assert.equal(verifyTrailChain(resequenced).failure, 'invalid_seq');

  const badEvidence = records.map((record) => ({ ...record }));
  badEvidence[2].evidence = { hash: 'not-a-hash' };
  assert.equal(verifyTrailChain(badEvidence).failure, 'invalid_record');

  const mixed = [records[0], { ...records[1], stream: 'incident:other' }];
  assert.equal(verifyTrailChain(mixed).failure, 'invalid_stream');
});

test('信任边界如实：尾部被截断或整条链被删除不在可证明范围内，开头被截断则可被发现', () => {
  const records = chain(['opened', 'escalated', 'resolved']);
  // 截尾：剩余序列自身仍然自洽——链外见证（异地备份）负责发现这种情况。
  assert.equal(verifyTrailChain(records.slice(0, 2)).ok, true);
  // 去头：剩余序列不再从第 1 条与创世哈希起算（序号连续性先于前序哈希被检查）。
  assert.equal(verifyTrailChain(records.slice(1)).ok, false);
  assert.equal(verifyTrailChain(records.slice(1)).brokenAt, 1);
});

test('流之间互相独立：同一条链在另一个流上的记录哈希不同', () => {
  const left = sealTrailRecord({ ...base(1, TRAIL_GENESIS, 'opened', 'x'), stream: 'incident:a' });
  const right = sealTrailRecord({ ...base(1, TRAIL_GENESIS, 'opened', 'x'), stream: 'incident:b' });
  assert.notEqual(left.hash, right.hash);
  assert.equal(verifyTrailChain([left, right]).failure, 'invalid_stream');
});

test('记录形态校验拒绝非法流标识、动作名、操作者与含直接标识的过长摘要', () => {
  const valid = sealTrailRecord(base(1, TRAIL_GENESIS, 'opened', 'ok'));
  const withStream = (stream: string) => ({ ...valid, stream });
  assert.equal(verifyTrailChain([withStream('Incident:x')]).failure, 'invalid_record');
  assert.equal(verifyTrailChain([withStream('incident:x y')]).failure, 'invalid_record');
  assert.equal(verifyTrailChain([{ ...valid, action: 'Opened' }]).failure, 'invalid_record');
  assert.equal(verifyTrailChain([{ ...valid, actor: { type: 'root', ref: 'x' } }]).failure, 'invalid_record');
  assert.equal(verifyTrailChain([{ ...valid, subject: { kind: 'incident', key: '' } }]).failure, 'invalid_record');
  assert.equal(verifyTrailChain([{ ...valid, detail: 'x'.repeat(801) }]).failure, 'invalid_record');
  assert.equal(verifyTrailChain([{ ...valid, at: 'not a date' }]).failure, 'invalid_record');
  assert.equal(verifyTrailChain([{ ...valid, seq: 0 }]).failure, 'invalid_record');
});
