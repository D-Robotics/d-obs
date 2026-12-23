/** 统计异常检测纯函数回归：尖峰命中、平坦不误报、短序列跳过、排序与字段。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { detectSeriesAnomalies, isSeriesEligibleForScan } from './metric-anomalies.js';

function flat(n: number, value = 10): Array<{ ts: number; value: number }> {
  return Array.from({ length: n }, (_, i) => ({ ts: i * 60_000, value: value + (i % 2) }));
}

test('末点尖峰命中：z 分数、基线与时间戳字段', () => {
  const points = [...flat(30), { ts: 30 * 60_000, value: 100 }];
  const anomalies = detectSeriesAnomalies([{ metric: 'm', labels: { service: 's' }, points }]);
  assert.equal(anomalies.length, 1);
  const hit = anomalies[0];
  assert.equal(hit.metric, 'm');
  assert.equal(hit.value, 100);
  assert.equal(hit.sampleSize, 30);
  assert.ok(hit.score > 3.5);
  assert.equal(hit.ts, 30 * 60_000);
});

test('平稳序列不误报；标准差为零（常值序列）跳过', () => {
  assert.deepEqual(detectSeriesAnomalies([{ metric: 'm', labels: {}, points: flat(40, 7) }]), []);
  const constant = Array.from({ length: 30 }, (_, i) => ({ ts: i * 60_000, value: 5 }));
  assert.deepEqual(detectSeriesAnomalies([{ metric: 'm', labels: {}, points: [...constant, { ts: 30 * 60_000, value: 500 }] }]), []);
});

test('样本不足（< minBaseline+1）跳过；多条序列按分数降序', () => {
  const short = Array.from({ length: 8 }, (_, i) => ({ ts: i * 60_000, value: 1 }));
  const bigSpike = [...flat(30), { ts: 30 * 60_000, value: 300 }];
  const smallSpike = [...flat(30), { ts: 30 * 60_000, value: 30 }];
  const anomalies = detectSeriesAnomalies([
    { metric: 'short', labels: {}, points: [...short, { ts: 8 * 60_000, value: 999 }] },
    { metric: 'big', labels: {}, points: bigSpike },
    { metric: 'small', labels: {}, points: smallSpike },
  ]);
  assert.deepEqual(anomalies.map((item) => item.metric), ['big', 'small']);
});

test('稳健基线：历史尖峰不抬高基线，仍能识别当前偏离', () => {
  // 30 点基线段中 4 个历史尖峰 100（奇数位，保持其余 10/11 分布对称），其余在 10/11 间抖动；
  // 均值+标准差会被尖峰抬高，使当前 60 的偏离泄漏到阈值以下；中位数+MAD 基线稳定在 10.5±0.74。
  const baseline = Array.from({ length: 30 }, (_, i) => ({
    ts: i * 60_000,
    value: i % 8 === 1 ? 100 : 10 + (i % 2),
  }));
  const points = [...baseline, { ts: 30 * 60_000, value: 60 }];
  const anomalies = detectSeriesAnomalies([{ metric: 'm', labels: {}, points }]);
  assert.equal(anomalies.length, 1);
  assert.equal(anomalies[0]!.baseline, 10.5);
  assert.ok(anomalies[0]!.score > 3.5);
});

test('连续确认：单点尖峰/骤降被忽略，连续偏离才命中', () => {
  const baseline = Array.from({ length: 30 }, (_, i) => ({ ts: i * 60_000, value: 660 + (i % 2) }));
  const singleDip = [...baseline, { ts: 30 * 60_000, value: 1 }];
  assert.deepEqual(
    detectSeriesAnomalies([{ metric: 'sso', labels: {}, points: singleDip }], { minConsecutive: 2 }),
    [],
  );
  const sustainedDip = [...baseline, { ts: 30 * 60_000, value: 1 }, { ts: 31 * 60_000, value: 1 }];
  const anomalies = detectSeriesAnomalies(
    [{ metric: 'sso', labels: {}, points: sustainedDip }],
    { minConsecutive: 2 },
  );
  assert.equal(anomalies.length, 1);
  assert.equal(anomalies[0]!.value, 1);
  assert.equal(anomalies[0]!.sampleSize, 30);
  assert.equal(anomalies[0]!.ts, 31 * 60_000);
});

test('最小绝对变化下限：低基数序列微小抖动不触发', () => {
  const baseline = Array.from({ length: 30 }, (_, i) => ({ ts: i * 60_000, value: 10 + (i % 2) }));
  const points = [...baseline, { ts: 30 * 60_000, value: 14 }];
  assert.equal(detectSeriesAnomalies([{ metric: 'low', labels: {}, points }]).length, 1);
  assert.deepEqual(
    detectSeriesAnomalies([{ metric: 'low', labels: {}, points }], { minAbsoluteChange: 5 }),
    [],
  );
});

test('扫描门槛：密上报新鲜序列可评估，稀疏或停止上报序列跳过', () => {
  const toMs = 240 * 60_000;
  const bucketMs = 120_000;
  const dense = Array.from({ length: 120 }, (_, i) => ({ ts: i * bucketMs }));
  assert.equal(isSeriesEligibleForScan(dense, { fromMs: 0, toMs, bucketMs }), true);
  // 每 5 分钟上报一次（48 点，覆盖率 40%）默认低于 0.5 门槛；显式放宽覆盖率后可评估。
  const fiveMinute = Array.from({ length: 47 }, (_, i) => ({ ts: (i + 1) * 300_000 }));
  assert.equal(isSeriesEligibleForScan(fiveMinute, { fromMs: 0, toMs, bucketMs }), false);
  assert.equal(isSeriesEligibleForScan(fiveMinute, { fromMs: 0, toMs, bucketMs, minCoverageRatio: 0.25 }), true);
  // 与生产误报同类：4 小时仅 17 个稀疏点（覆盖率 14%）。
  const sparse = Array.from({ length: 17 }, (_, i) => ({ ts: 14 * 60_000 + i * 13 * 60_000 }));
  assert.equal(isSeriesEligibleForScan(sparse, { fromMs: 0, toMs, bucketMs }), false);
  // 前半段密上报、后半段停止上报（末点过期）跳过，交由新鲜度规则。
  const stopped = Array.from({ length: 60 }, (_, i) => ({ ts: i * bucketMs }));
  assert.equal(isSeriesEligibleForScan(stopped, { fromMs: 0, toMs, bucketMs }), false);
  // 覆盖率达标但上报间隔约 14 分钟（远大于 3 个桶）的稀疏累计计数同样跳过。
  const sparseCadence = Array.from({ length: 17 }, (_, i) => ({ ts: 120_000 + i * 14 * 60_000 }));
  assert.equal(isSeriesEligibleForScan(sparseCadence, { fromMs: 0, toMs, bucketMs }), false);
});
