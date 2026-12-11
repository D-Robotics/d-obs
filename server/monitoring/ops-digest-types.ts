/**
 * 每日错误摘要 / 每周运营周报的数据契约：digest 采集与投递模块、飞书 AI 研判
 * （feishu-ops-analysis）共用。
 *
 * 这里只放 schema 版本常量与类型、不 import 任何模块：研判模块读 digest 形状来
 * 组织事实，不必反向 import 两个 digest 模块（它们自身依赖研判模块，否则成环）。
 */
export const ERROR_DIGEST_SCHEMA = 'rdk.studio.error_digest.v1' as const;
export const DISPLAY_TIME_ZONE = 'Asia/Shanghai';

export interface DailyErrorDigest {
  schema: typeof ERROR_DIGEST_SCHEMA;
  generatedAt: string;
  window: {
    from: string;
    to: string;
    hours: number;
    timeZone: typeof DISPLAY_TIME_ZONE;
  };
  checks: {
    total: number;
    enabled: number;
    healthy: number;
    pending: number;
    active: number;
    disabled: number;
    stale: number;
    categories: Array<{
      key: 'metric' | 'log' | 'probe';
      total: number;
      healthy: number;
      pending: number;
      active: number;
      disabled: number;
      stale: number;
    }>;
  };
  incidents: {
    open: number;
    critical: number;
    items: Array<{
      alertKey: string;
      title: string;
      severity: 'warning' | 'critical';
      status: string;
      summary: string;
      firstSeenAt: string | null;
      lastSeenAt: string | null;
      occurrenceCount: number;
    }>;
  };
  errors: {
    totalEvents: number;
    distinctFingerprints: number;
    affectedComponents: number;
    categories: Array<{
      key: 'api' | 'tool' | 'desktop' | 'web' | 'login' | 'process' | 'other';
      count: number;
      fingerprints: number;
      criticalCount: number;
    }>;
    items: Array<{
      component: string;
      eventCode: string;
      count: number;
      fingerprints: number;
      criticalCount: number;
      latestAt: string | null;
      summary: string;
    }>;
  };
  aiRuns: {
    total: number;
    successful: number;
    errors: number;
    partials: number;
    successRate: number | null;
  };
  notifications: {
    attempts: number;
    delivered: number;
    failed: number;
    suppressed: number;
    incidentTransitions: number;
    recoveries: number;
  };
}

export const WEEKLY_DIGEST_SCHEMA = 'rdk.studio.weekly_digest.v1' as const;

export interface WeeklyIncidentAggregate {
  opened: number;
  resolved: number;
  mttrAvgMinutes: number | null;
  mttrP80Minutes: number | null;
  previousOpened: number;
}

export interface WeeklyOpsDigest {
  schema: typeof WEEKLY_DIGEST_SCHEMA;
  generatedAt: string;
  window: DailyErrorDigest['window'];
  weekly: {
    incidents: WeeklyIncidentAggregate;
    dailyHistogram: Array<{ day: string; weekday: string; count: number }>;
  };
  core: DailyErrorDigest;
}
