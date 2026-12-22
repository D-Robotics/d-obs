import type { AlertConfig } from './alert-config.js';
import { sanitizeOpsSummary } from './ops-event-store.js';
import {
  ensureServiceLevelSchema,
  evaluateServiceLevelBurn,
  getServiceLevelOverview,
  recordServiceLevelSamples,
} from './service-level-objectives.js';
import type { AlertObservation } from './studio-alert-state.js';

type Pool = {
  query: (
    text: string,
    params?: unknown[],
  ) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
};

function configuredObservation(
  config: AlertConfig,
  input: Omit<AlertObservation, 'openAfter' | 'resolveAfter' | 'enabled'>,
): AlertObservation {
  const rule = config.rules[input.key];
  return {
    ...input,
    enabled: rule.enabled,
    openAfter: rule.openAfter,
    resolveAfter: rule.resolveAfter,
  };
}

export async function collectServiceLevelBurnObservation(
  pool: Pool,
  config: AlertConfig,
  observations: AlertObservation[],
): Promise<AlertObservation> {
  try {
    await ensureServiceLevelSchema(pool);
    await recordServiceLevelSamples(pool, observations, new Date().toISOString());
    const serviceLevels = await getServiceLevelOverview(pool, { bypassCache: true });
    const burnRule = config.rules['slo-error-budget-burn'];
    const evaluation = evaluateServiceLevelBurn(serviceLevels, {
      threshold: burnRule.threshold,
      criticalThreshold: burnRule.criticalThreshold,
    });
    const burnText = (value: number | null) => (value === null ? '样本不足' : `${value.toFixed(2)}x`);
    return evaluation
      ? configuredObservation(config, {
          key: 'slo-error-budget-burn',
          title: 'SLO 错误预算燃烧过快',
          severity: evaluation.severity,
          unhealthy: evaluation.confirmed,
          summary: evaluation.confirmed
            ? `${evaluation.title} 1h 燃烧 ${burnText(evaluation.fastBurn)}、6h 燃烧 ${burnText(evaluation.slowBurn)}，${
                evaluation.fastBurn === null || evaluation.slowBurn === null
                  ? '可用窗口超过阈值'
                  : '双窗口均超过阈值'
              }（告警 ${burnRule.threshold}x / 严重 ${burnRule.criticalThreshold}x）`
            : `${evaluation.title} 1h 燃烧 ${burnText(evaluation.fastBurn)}、6h 燃烧 ${burnText(evaluation.slowBurn)}，未同时达到 ${burnRule.threshold}x，仅记录待确认（避免单窗口抖动与恢复滞后）`,
        })
      : configuredObservation(config, {
          key: 'slo-error-budget-burn',
          title: 'SLO 错误预算燃烧率',
          severity: 'warning',
          unhealthy: false,
          unknown: true,
          summary: 'SLO 样本尚不足，暂不触发错误预算告警',
        });
  } catch (error) {
    return configuredObservation(config, {
      key: 'slo-error-budget-burn',
      title: 'SLO 错误预算燃烧率',
      severity: 'warning',
      unhealthy: false,
      unknown: true,
      summary: `SLO 计算暂不可用：${sanitizeOpsSummary(error, 180) || 'unknown'}`,
    });
  }
}
