/** SLO 多窗口燃烧率判定：双窗口确认、单窗口抖动抑制、恢复后快速解除与可用窗口回退。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SERVICE_LEVEL_OBJECTIVES,
  calculateServiceLevelMeasurement,
  evaluateServiceLevelBurn,
  type ServiceLevelMeasurement,
  type ServiceLevelOverview,
} from './service-level-objectives.js';

const definition = SERVICE_LEVEL_OBJECTIVES[0]!;

/** fast 总样本 10000：fastBad 每 +10 即燃烧率 +1x；slow 总样本 100000：slowBad 每 +100 即燃烧率 +1x。 */
function measurement(fastBad: number | null, slowBad: number | null): ServiceLevelMeasurement {
  return calculateServiceLevelMeasurement(definition, {
    objective: { total: 10000, good: 9996 },
    fast: fastBad === null ? null : { total: 10000, good: 10000 - fastBad },
    slow: slowBad === null ? null : { total: 100000, good: 100000 - slowBad },
  });
}

function overviewOf(objectives: ServiceLevelMeasurement[]): ServiceLevelOverview {
  return {
    generatedAt: '2026-12-22T12:00:00.000Z',
    policy: {
      version: 1,
      status: 'baseline',
      windowDays: 28,
      fastWindowMinutes: 60,
      slowWindowMinutes: 360,
      slaNote: '',
    },
    summary: { total: objectives.length, healthy: 0, atRisk: 0, exhausted: 0, slaBreached: 0, noData: 0 },
    objectives,
  };
}

const options = { threshold: 2, criticalThreshold: 6 };

test('双窗口均超阈值：确认告警；1h 达严重阈值升级 critical', () => {
  const result = evaluateServiceLevelBurn(overviewOf([measurement(70, 300)]), options);
  assert.ok(result);
  assert.equal(result.confirmed, true);
  assert.equal(result.severity, 'critical');
  assert.equal(result.fastBurn, 7);
  assert.equal(result.slowBurn, 3);
  assert.equal(result.burnRate, 7);
  assert.equal(result.windowMinutes, 60);
});

test('单窗口尖峰不确认：1h 高但 6h 未达阈值时只记录不告警', () => {
  const result = evaluateServiceLevelBurn(overviewOf([measurement(25, 120)]), options);
  assert.ok(result);
  assert.equal(result.confirmed, false);
  assert.equal(result.severity, 'warning');
  assert.equal(result.fastBurn, 2.5);
  assert.equal(result.slowBurn, 1.2);
});

test('恢复滞后：1h 已恢复而 6h 仍高时不再告警', () => {
  const result = evaluateServiceLevelBurn(overviewOf([measurement(4, 631)]), options);
  assert.ok(result);
  assert.equal(result.confirmed, false);
  assert.equal(result.fastBurn, 0.4);
  assert.equal(result.slowBurn, 6.31);
  assert.equal(result.severity, 'warning');
});

test('仅一个窗口有样本时按可用窗口判定', () => {
  const slowOnlyHigh = evaluateServiceLevelBurn(overviewOf([measurement(null, 700)]), options);
  assert.ok(slowOnlyHigh);
  assert.equal(slowOnlyHigh.confirmed, true);
  assert.equal(slowOnlyHigh.severity, 'critical');
  assert.equal(slowOnlyHigh.burnRate, 7);
  assert.equal(slowOnlyHigh.windowMinutes, 360);
  const slowOnlyWarn = evaluateServiceLevelBurn(overviewOf([measurement(null, 300)]), options);
  assert.equal(slowOnlyWarn?.confirmed, true);
  assert.equal(slowOnlyWarn?.severity, 'warning');
  const noSamples = evaluateServiceLevelBurn(overviewOf([measurement(null, null)]), options);
  assert.equal(noSamples, null);
});

test('多个 SLO 时优先确认告警，再按燃烧率排序', () => {
  // 第二个 SLO 目标 99.5%：fast 5x（bad 250/10000）、slow 3x（bad 1500/100000）→ 确认告警 warning。
  const confirmed = calculateServiceLevelMeasurement(SERVICE_LEVEL_OBJECTIVES[1]!, {
    objective: { total: 10000, good: 9990 },
    fast: { total: 10000, good: 9750 },
    slow: { total: 100000, good: 98500 },
  });
  const unconfirmedExtreme = measurement(200, 100);
  const result = evaluateServiceLevelBurn(overviewOf([unconfirmedExtreme, confirmed]), options);
  assert.ok(result);
  assert.equal(result.title, SERVICE_LEVEL_OBJECTIVES[1]!.title);
  assert.equal(result.confirmed, true);
  assert.equal(result.severity, 'warning');
});
