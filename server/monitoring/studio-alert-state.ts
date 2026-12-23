import type { AlertRuleKey } from './alert-config.js';
import { sanitizeOpsSummary } from './ops-event-store.js';
import type { SyntheticProbeResult } from './synthetic-probes.js';
import type { AlertEvidence, AlertMetricSnapshot } from './studio-alert-evidence-types.js';

const STATE_VERSION = 1;
const CRITICAL_ESCALATION_CHECKS = 3;

export type AlertSeverity = 'warning' | 'critical';

export interface AlertObservation {
  evidence?: AlertEvidence;
  key: AlertRuleKey;
  title: string;
  severity: AlertSeverity;
  unhealthy: boolean;
  /** 可选的低敏感 SLI 聚合样本；不包含用户、会话或请求正文。 */
  sli?: {
    key:
      | 'public-availability'
      | 'gateway-availability'
      | 'gateway-latency'
      | 'ai-ttft'
      | 'login-reliability'
      | 'ai-run-success'
      | 'tool-call-success';
    good: number;
    total: number;
    source: string;
  };
  /**
   * The dependency needed to evaluate this rule is unavailable.
   *
   * Unknown observations refresh the visible diagnostic text but must not count
   * as either a failure or a recovery. In particular, a central database outage
   * must not resolve incidents whose metrics can no longer be queried.
   */
  unknown?: boolean;
  summary: string;
  enabled?: boolean;
  openAfter?: number;
  resolveAfter?: number;
  /**
   * 观测级提醒开关：false 时该规则的事故在冷却到期后不再重复提醒。
   * 天级指标（北极星）最多 6h 刷新一次，按冷却重复提醒同一数值只是噪音；
   * 未设置时回落到全局 global.remindersEnabled。
   */
  remindersEnabled?: boolean;
}

export interface AlertKeyState {
  /** Last unhealthy window, retained through recovery checks. */
  evidence?: AlertEvidence;
  active: boolean;
  notified: boolean;
  failureStreak: number;
  successStreak: number;
  criticalStreak?: number;
  criticalNotified?: boolean;
  lastCriticalAttemptAt?: string;
  firstSeenAt?: string;
  lastSeenAt?: string;
  lastAttemptAt?: string;
  lastNotifiedAt?: string;
  /** 上次恢复时间：用于抑制短时间内的反复开关（flapping）。 */
  lastResolvedAt?: string;
  /** 本次重开已被抖动抑制，恢复时同样不再重复发恢复卡片。 */
  reopenSuppressed?: boolean;
  severity?: AlertSeverity;
  title?: string;
  summary?: string;
}

/**
 * 通知分组节奏状态（Alertmanager group_wait / group_interval / repeat_interval）。
 * 以「策略 receiver + groupBy 标签 + 实际投递渠道」为键持久化在 worker state 中，
 * 跨评估周期控制同组通知的首次等待、变更合并间隔与重复提醒周期。
 */
export interface AlertNotificationGroupState {
  firstSeenAt: string;
  lastActivityAt: string;
  lastNotifiedAt?: string;
  delivered?: number;
}

export interface AlertWorkerState {
  version: 1;
  keys: Record<string, AlertKeyState>;
  notificationGroups?: Record<string, AlertNotificationGroupState>;
  lastServiceRestarts?: number;
  lastCleanupAt?: string;
  lastSyntheticAt?: string;
  syntheticProbeVersion?: number;
  syntheticResults?: Partial<Record<AlertRuleKey, SyntheticProbeResult>>;
  notificationHistory?: string[];
  priorityNotificationHistory?: string[];
  /** ops 事件 → 日志域镜像的 created_at 游标（ISO 字符串）。 */
  logMirrorCursor?: string;
  /** 外来评估器侵入告警的上次时间（ISO 字符串），24h 节流。 */
  foreignEvaluatorWarnedAt?: string;
}

export interface AlertTransition {
  evidence?: AlertEvidence;
  /** Optional monitoring curve snapshot rendered in Feishu cards and persisted with evidence. */
  metricSnapshot?: AlertMetricSnapshot;
  /** Facts remain useful when persistence failed, but no historical link may be promised. */
  evidenceUnavailable?: boolean;
  kind: 'opened' | 'escalated' | 'reminder' | 'resolved';
  key: AlertRuleKey;
  title: string;
  severity: AlertSeverity;
  summary: string;
  at: string;
  /** 事故首次观测时间，供通知卡片展示持续时长等细节。 */
  firstSeenAt?: string;
  /** 事故持续分钟数；恢复时按 firstSeenAt 计算。 */
  durationMinutes?: number | null;
  /** 转换发生时的连续异常检查次数。 */
  failureStreak?: number;
  /** 转换发生时的连续正常检查次数。 */
  successStreak?: number;
}

function durationMinutesBetween(
  firstSeenAt: string | undefined,
  at: string,
  nowMs: number,
): number | null {
  const firstSeen = firstSeenAt ? Date.parse(firstSeenAt) : Number.NaN;
  const endMs = Number.isFinite(Date.parse(at)) ? Date.parse(at) : nowMs;
  if (!Number.isFinite(firstSeen)) return null;
  return Math.max(0, Math.round((endMs - firstSeen) / 60_000));
}

export function reconcileAlertState(
  previous: AlertWorkerState,
  observations: AlertObservation[],
  now = new Date(),
  options?: {
    cooldownMinutes?: number;
    remindersEnabled?: boolean;
  },
): { state: AlertWorkerState; transitions: AlertTransition[] } {
  const at = now.toISOString();
  const nowMs = now.getTime();
  const cooldownMs = Math.max(5, options?.cooldownMinutes ?? 30) * 60_000;
  const remindersEnabled = options?.remindersEnabled ?? true;
  const keys = { ...(previous.keys ?? {}) };
  const transitions: AlertTransition[] = [];

  for (const observation of observations) {
    const prior = keys[observation.key] ?? {
      active: false,
      notified: false,
      failureStreak: 0,
      successStreak: 0,
    };
    const next: AlertKeyState = { ...prior };
    next.criticalNotified ??= prior.active && prior.notified && prior.severity === 'critical';
    const isCritical = observation.enabled !== false && !observation.unknown
      && observation.unhealthy && observation.severity === 'critical';
    const newCheck = prior.lastSeenAt !== at;
    next.criticalStreak = isCritical ? (prior.criticalStreak ?? 0) + Number(newCheck) : 0;
    next.title = observation.title;
    next.summary = sanitizeOpsSummary(observation.summary, 800);
    next.severity = observation.severity;
    next.lastSeenAt = at;

    if (observation.enabled === false) {
      next.failureStreak = 0;
      next.successStreak = 0;
      if (next.active) {
        transitions.push({
          kind: 'resolved',
          key: observation.key,
          title: observation.title,
          severity: next.severity ?? observation.severity,
          summary: '规则已停用，事故自动关闭',
          at,
          firstSeenAt: next.firstSeenAt,
          durationMinutes: durationMinutesBetween(next.firstSeenAt, at, nowMs),
          evidence: next.evidence,
        });
      }
      next.active = false;
      next.notified = false;
      next.criticalNotified = false;
      next.lastCriticalAttemptAt = undefined;
      next.firstSeenAt = undefined;
      next.lastAttemptAt = undefined;
      next.lastNotifiedAt = undefined;
      next.lastResolvedAt = undefined;
      next.reopenSuppressed = false;
      next.evidence = undefined;
    } else if (observation.unknown) {
      // Preserve the last conclusive state and both streaks. Treating "cannot
      // evaluate" as healthy would falsely close an active incident.
    } else if (observation.unhealthy) {
      // A new incident cannot inherit the previous account's operational facts.
      next.evidence = observation.evidence;
      next.failureStreak += 1;
      next.successStreak = 0;
      if (!next.firstSeenAt) next.firstSeenAt = at;
      const shouldOpen = next.failureStreak >= (observation.openAfter ?? 1);
      const lastCriticalAttempt = Date.parse(next.lastCriticalAttemptAt ?? '');
      const canEscalate = newCheck && !next.criticalNotified && next.criticalStreak >= CRITICAL_ESCALATION_CHECKS
        && (!Number.isFinite(lastCriticalAttempt) || nowMs - lastCriticalAttempt >= cooldownMs);
      if (shouldOpen && !next.active) {
        next.active = true;
        // Flapping 抑制：同一规则在冷却期或恢复后冷却期内再次打开时，沿用事故已有通知，
        // 不重复发“首次告警”；状态仍为 active，看板继续可见。若升级为 critical，
        // 下方升级分支仍可按严重升级条件突破。
        const lastNotifiedMs = Date.parse(next.lastNotifiedAt ?? '');
        const lastResolvedMs = Date.parse(next.lastResolvedAt ?? '');
        const hasNotified = Boolean(next.lastNotifiedAt);
        const reopenedInCooldown = hasNotified && (
          (Number.isFinite(lastNotifiedMs) && nowMs - lastNotifiedMs < cooldownMs) ||
          (Number.isFinite(lastResolvedMs) && nowMs - lastResolvedMs < cooldownMs)
        );
        if (reopenedInCooldown) {
          next.notified = true;
          next.reopenSuppressed = true;
        } else {
          next.reopenSuppressed = false;
          next.lastResolvedAt = undefined;
          transitions.push({
            kind: 'opened',
            key: observation.key,
            title: observation.title,
            severity: observation.severity,
            summary: next.summary,
            at,
            firstSeenAt: next.firstSeenAt,
            failureStreak: next.failureStreak,
            evidence: next.evidence,
          });
        }
      } else if (
        shouldOpen &&
        next.active &&
        next.notified &&
        canEscalate
      ) {
        // 严重升级是一次新的有效通知，本次事故恢复时仍应正常告知恢复。
        next.reopenSuppressed = false;
        transitions.push({
          kind: 'escalated',
          key: observation.key,
          title: observation.title,
          severity: observation.severity,
          summary: next.summary,
          at,
          firstSeenAt: next.firstSeenAt,
          failureStreak: next.failureStreak,
          evidence: next.evidence,
        });
      } else if (
        shouldOpen &&
        next.active &&
        next.notified &&
        remindersEnabled &&
        observation.remindersEnabled !== false
      ) {
        const last = next.lastNotifiedAt ? Date.parse(next.lastNotifiedAt) : 0;
        if (!Number.isFinite(last) || nowMs - last >= cooldownMs) {
          transitions.push({
            kind: 'reminder',
            key: observation.key,
            title: observation.title,
            severity: observation.severity,
            summary: next.summary,
            at,
            firstSeenAt: next.firstSeenAt,
            failureStreak: next.failureStreak,
            evidence: next.evidence,
          });
        }
      } else if (shouldOpen && next.active && !next.notified) {
        // 影子模式或未配通知渠道时不把事故永久吞掉；渠道补齐后下一轮仍会尝试。
        const lastAttempt = next.lastAttemptAt ? Date.parse(next.lastAttemptAt) : 0;
        if (!Number.isFinite(lastAttempt) || nowMs - lastAttempt >= cooldownMs) {
          transitions.push({
            kind: 'opened',
            key: observation.key,
            title: observation.title,
            severity: observation.severity,
            summary: next.summary,
            at,
            firstSeenAt: next.firstSeenAt,
            failureStreak: next.failureStreak,
            evidence: next.evidence,
          });
        }
      }
    } else {
      next.failureStreak = 0;
      next.successStreak += 1;
      if (!next.active) {
        next.firstSeenAt = undefined;
        next.evidence = undefined;
      }
      if (next.active && next.successStreak >= (observation.resolveAfter ?? 2)) {
        const firstSeen = next.firstSeenAt ? Date.parse(next.firstSeenAt) : Number.NaN;
        const durationMinutes = Number.isFinite(firstSeen)
          ? Math.max(0, Math.round((nowMs - firstSeen) / 60_000))
          : null;
        // 被抖动抑制的“再次打开”没有单独发首报，恢复时也不再发恢复卡片，
        // 避免 open → resolve 反复 ping-pong。
        if (!next.reopenSuppressed) {
          transitions.push({
            kind: 'resolved',
            key: observation.key,
            title: observation.title,
            severity: next.severity ?? observation.severity,
            summary: `${durationMinutes != null ? `事故持续 ${durationMinutes} 分钟，` : ''}连续 ${next.successStreak} 次检查正常`,
            at,
            firstSeenAt: next.firstSeenAt,
            durationMinutes,
            successStreak: next.successStreak,
            evidence: next.evidence,
          });
        }
        next.active = false;
        next.notified = false;
        next.criticalNotified = false;
        next.lastCriticalAttemptAt = undefined;
        next.firstSeenAt = undefined;
        next.lastAttemptAt = undefined;
        next.lastResolvedAt = at;
        next.reopenSuppressed = false;
        next.evidence = undefined;
      }
    }
    keys[observation.key] = next;
  }

  return {
    state: {
      ...previous,
      version: STATE_VERSION,
      keys,
    },
    transitions,
  };
}
