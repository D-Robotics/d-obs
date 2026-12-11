/**
 * Alert Signal Hygiene & Noise Triage Engine.
 *
 * Classifies non-healthy checks and open incidents transparently—without ever
 * hiding, mutating, or fake-greening real alerts—into three actionable buckets:
 *   1. actionable: active non-chronic signals requiring immediate response
 *   2. chronicDrift: alerts firing continuously (>= 1,000 occurrences) due to
 *      stale baseline thresholds, missing host timers, or long-running upstream faults
 *   3. retiredStale: checks stale >= 7 days, unmanaged legacy external keys,
 *      or superseded rule aliases (e.g. moss-model-target-degraded)
 */

export interface HygieneCheckInput {
  key?: string;
  status?: string;
  checkedAt?: string | null;
  summary?: string | null;
}

export interface HygieneIncidentInput {
  key?: string;
  status?: string;
  severity?: string;
  occurrences?: number;
  summary?: string | null;
  lastSeenAt?: string | null;
}

export interface SignalHygieneItem {
  key: string;
  bucket: 'actionable' | 'chronicDrift' | 'retiredStale';
  status: string;
  occurrences: number;
  summary: string;
  recommendation: string;
}

export interface AlertSignalHygieneReport {
  signalToNoiseScore: number;
  grade: 'clean' | 'noisy' | 'fatigued';
  totalChecks: number;
  healthyChecks: number;
  actionableCount: number;
  chronicDriftCount: number;
  retiredStaleCount: number;
  summary: string;
  items: SignalHygieneItem[];
}

const CHRONIC_OCCURRENCE_THRESHOLD = 1_000;
const RETIRED_STALE_DAYS = 7;

const SUPERSEDED_LEGACY_ALIASES: Readonly<Record<string, string>> = {
  'moss-model-target-degraded': 'agent-model-target-degraded',
};

function recommendationForChronicKey(key: string, occurrences: number): string {
  switch (key) {
    case 'llm-token-budget':
      return `已连续触发 ${occurrences} 次，当前日用量明显超出旧预算线；建议按近 7 天实际 P95 用量重新校准预警/严重阈值`;
    case 'north-star-skill-hit-rate':
      return `已连续触发 ${occurrences} 次，7 天 Skill 命中率长期低于既有目标线；建议核对业务目标或切换为基线趋势监控`;
    case 'evolution-worker-health':
      return `已连续触发 ${occurrences} 次，宿主机定时排期长期未运行；建议恢复进化定时器，或确认停用后关闭该规则`;
    case 'nginx-5xx-log':
    case 'api-5xx-spike':
      return `已连续触发 ${occurrences} 次持续 5xx 洪峰；建议优先按摘要中的主路径定位上游服务异常，再恢复基线`;
    case 'access-5xx-rate':
      return `已连续触发 ${occurrences} 次持续 5xx 洪峰；建议按摘要中的最高「方法·类别·状态码」签名并对照访问日志定位上游服务异常，再恢复基线`;
    case 'slo-error-budget-burn':
      return `已连续触发 ${occurrences} 次 TTFT 预算燃烧；建议检查主模型通道延迟或调整 SLO 目标窗口`;
    case 'agent-model-target-degraded':
    case 'gateway-request-quality':
      return `已连续触发 ${occurrences} 次模型通道退化/空回复；建议清理失效凭据或下线长期 401/429 上游 target`;
    default:
      return `已连续触发 ${occurrences} 次，存在慢性基线漂移；建议核查根因、校准阈值或配置维护窗口`;
  }
}

function recommendationForRetiredStale(key: string, unmanaged: boolean, ageDays: number | null): string {
  const replacement = SUPERSEDED_LEGACY_ALIASES[key];
  if (replacement) {
    return `旧规则别名（已由 ${replacement} 替代），停止上报${ageDays != null ? ` ${ageDays} 天` : ''}；历史记录只读保留，不作为当前故障`;
  }
  if (unmanaged) {
    return `外部/历史非受管键，停止上报${ageDays != null ? ` ${ageDays} 天` : ''}；属于旧版本残留快照，可与现役告警分开审阅`;
  }
  return `检查已停止上报${ageDays != null ? ` ${ageDays} 天` : ''}；建议确认采集端是否下线，或恢复其上报链路`;
}

export function buildAlertSignalHygiene(input: {
  checks?: HygieneCheckInput[];
  incidents?: HygieneIncidentInput[];
  unmanagedRuleKeys?: string[];
  nowMs?: number;
}): AlertSignalHygieneReport {
  const nowMs = input.nowMs ?? Date.now();
  const checks = Array.isArray(input.checks) ? input.checks : [];
  const incidents = Array.isArray(input.incidents) ? input.incidents : [];
  const unmanagedSet = new Set(Array.isArray(input.unmanagedRuleKeys) ? input.unmanagedRuleKeys : []);

  const openIncidentByKey = new Map<string, HygieneIncidentInput>();
  for (const inc of incidents) {
    const key = String(inc.key ?? '').trim();
    const st = String(inc.status ?? '').toLowerCase();
    if (!key || st === 'resolved' || st === 'closed') continue;
    openIncidentByKey.set(key, inc);
  }

  let healthyChecks = 0;
  const items: SignalHygieneItem[] = [];
  const seenKeys = new Set<string>();

  for (const check of checks) {
    const key = String(check.key ?? '').trim();
    if (!key) continue;
    const status = String(check.status ?? '').toLowerCase();
    if (status === 'healthy' || status === 'ok') {
      healthyChecks += 1;
      continue;
    }
    if (status === 'disabled') continue;

    seenKeys.add(key);
    const inc = openIncidentByKey.get(key);
    const occurrences = Number(inc?.occurrences ?? 0) || 0;
    const summary = String(check.summary ?? inc?.summary ?? '').slice(0, 180);

    if (status === 'stale') {
      const checkedMs = check.checkedAt ? Date.parse(check.checkedAt) : Number.NaN;
      const ageDays = Number.isFinite(checkedMs)
        ? Math.max(0, Math.floor((nowMs - checkedMs) / 86_400_000))
        : null;
      const isRetired =
        Boolean(SUPERSEDED_LEGACY_ALIASES[key])
        || unmanagedSet.has(key)
        || (ageDays !== null && ageDays >= RETIRED_STALE_DAYS);
      if (isRetired) {
        items.push({
          key,
          bucket: 'retiredStale',
          status,
          occurrences,
          summary,
          recommendation: recommendationForRetiredStale(key, unmanagedSet.has(key), ageDays),
        });
        continue;
      }
    }

    if (occurrences >= CHRONIC_OCCURRENCE_THRESHOLD) {
      items.push({
        key,
        bucket: 'chronicDrift',
        status,
        occurrences,
        summary,
        recommendation: recommendationForChronicKey(key, occurrences),
      });
    } else {
      items.push({
        key,
        bucket: 'actionable',
        status,
        occurrences,
        summary,
        recommendation: '近期新发或活跃异常，请优先认领并排查根因',
      });
    }
  }

  for (const [key, inc] of openIncidentByKey) {
    if (seenKeys.has(key)) continue;
    const occurrences = Number(inc.occurrences ?? 0) || 0;
    const summary = String(inc.summary ?? '').slice(0, 180);
    if (occurrences >= CHRONIC_OCCURRENCE_THRESHOLD) {
      items.push({
        key,
        bucket: 'chronicDrift',
        status: String(inc.severity ?? 'warning'),
        occurrences,
        summary,
        recommendation: recommendationForChronicKey(key, occurrences),
      });
    } else {
      items.push({
        key,
        bucket: 'actionable',
        status: String(inc.severity ?? 'warning'),
        occurrences,
        summary,
        recommendation: '近期新发活跃事故，请优先认领并处理',
      });
    }
  }

  const actionableCount = items.filter((i) => i.bucket === 'actionable').length;
  const chronicDriftCount = items.filter((i) => i.bucket === 'chronicDrift').length;
  const retiredStaleCount = items.filter((i) => i.bucket === 'retiredStale').length;

  // Higher score = higher signal-to-noise ratio (less chronic drift & legacy ghost clutter)
  const rawPenalty = chronicDriftCount * 8 + retiredStaleCount * 5;
  const signalToNoiseScore = Math.max(0, Math.min(100, 100 - rawPenalty));
  const grade: 'clean' | 'noisy' | 'fatigued' =
    signalToNoiseScore >= 85 ? 'clean' : signalToNoiseScore >= 60 ? 'noisy' : 'fatigued';

  const summary =
    chronicDriftCount === 0 && retiredStaleCount === 0
      ? actionableCount === 0
        ? '当前信号干净，无慢性噪音或遗留过期项'
        : `高信噪比：当前 ${actionableCount} 项需优先处置，无慢性漂移噪音`
      : `当前需立即处置 ${actionableCount} 项；另识别 ${chronicDriftCount} 项慢性漂移噪音、${retiredStaleCount} 项历史遗留过期项`;

  // Sort: actionable first, then chronicDrift by occurrences desc, then retiredStale
  const order: Record<SignalHygieneItem['bucket'], number> = {
    actionable: 0,
    chronicDrift: 1,
    retiredStale: 2,
  };
  items.sort((a, b) => {
    const diff = order[a.bucket] - order[b.bucket];
    return diff !== 0 ? diff : b.occurrences - a.occurrences;
  });

  return {
    signalToNoiseScore,
    grade,
    totalChecks: checks.length,
    healthyChecks,
    actionableCount,
    chronicDriftCount,
    retiredStaleCount,
    summary,
    items,
  };
}

export interface GovernanceReadyzObservation {
  key: 'telemetry-governance-health';
  title: string;
  severity: 'warning' | 'critical';
  unhealthy: boolean;
  unknown?: boolean;
  summary: string;
  enabled: boolean;
  openAfter: number;
  resolveAfter: number;
}

export function resolveDobsReadyzUrl(fallbackUrl?: string): string {
  const explicit = String(process.env.RDK_OBS_READYZ_URL ?? '').trim();
  if (explicit) return explicit;
  const port = String(process.env.PORT ?? '').trim();
  if (/^\d+$/.test(port)) {
    const host = String(process.env.RDK_OBSERVABILITY_HOST ?? '').trim() || '127.0.0.1';
    const safeHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
    return `http://${safeHost}:${port}/readyz`;
  }
  return new URL('/readyz', fallbackUrl || 'http://127.0.0.1:47110/healthz').toString();
}

export async function collectTelemetryGovernanceHealthObservation(
  readyzOrBaseUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<GovernanceReadyzObservation> {
  const readyzUrl = new URL('/readyz', readyzOrBaseUrl).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetchFn(readyzUrl, { signal: controller.signal });
    const body = (await response.json().catch(() => null)) as {
      checks?: { governance?: { status?: string; reason?: string } };
    } | null;
    const gov = body?.checks?.governance;
    const status = String(gov?.status ?? '').toLowerCase();
    if (status === 'up') {
      return {
        key: 'telemetry-governance-health',
        title: '遥测治理就绪状态',
        severity: 'warning',
        unhealthy: false,
        summary: '遥测治理就绪：readiness=ready，status=up（来自 /readyz 实时探针）',
        enabled: true,
        openAfter: 2,
        resolveAfter: 2,
      };
    }
    if (status === 'disabled') {
      return {
        key: 'telemetry-governance-health',
        title: '遥测治理就绪状态',
        severity: 'warning',
        unhealthy: false,
        summary: '遥测治理未配置中心库（status=disabled）',
        enabled: true,
        openAfter: 2,
        resolveAfter: 2,
      };
    }
    const reason = gov?.reason ? `（${gov.reason}）` : '';
    return {
      key: 'telemetry-governance-health',
      title: '遥测治理就绪状态',
      severity: status === 'down' ? 'critical' : 'warning',
      unhealthy: true,
      summary: `遥测治理未就绪：HTTP ${response.status}，status=${status || 'unknown'}${reason}`,
      enabled: true,
      openAfter: 2,
      resolveAfter: 2,
    };
  } catch (error) {
    return {
      key: 'telemetry-governance-health',
      title: '遥测治理就绪状态',
      severity: 'warning',
      unhealthy: false,
      unknown: true,
      summary: `无法读取 /readyz 治理状态：${error instanceof Error ? error.message.slice(0, 120) : 'probe_error'}`,
      enabled: true,
      openAfter: 2,
      resolveAfter: 2,
    };
  } finally {
    clearTimeout(timer);
  }
}
