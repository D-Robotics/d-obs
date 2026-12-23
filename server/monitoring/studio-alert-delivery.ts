import os from 'node:os';
import { sendWebhookPayload } from '../analytics-cloud-forward.js';
import {
  ALERT_CHANNEL_LABELS,
  ALERT_CHANNEL_SECRET_FIELDS,
  ALERT_CHANNEL_WEBHOOK_FIELDS,
  isAlertDeliveryChannel,
  sendAlertChannelPayload,
  type AlertDeliveryChannel,
} from './alert-notification-channels.js';
import {
  ALERT_MESSAGE_TEMPLATE_VARIABLES,
  ALERT_RULE_DEFINITIONS,
  type AlertConfig,
} from './alert-config.js';
import {
  buildFeishuMetricChartElement,
  collectAlertMetricSnapshot,
  formatMetricValue,
  resolveAlertMonitoringTarget,
  summarizeMetricSnapshot,
  type MetricSnapshotPool,
} from './alert-metric-snapshot.js';
import { formatBeijingTimestamp } from './alert-time-format.js';
import { analyzeFeishuOps, feishuAlertFacts, withFeishuOpsAnalysis } from './feishu-ops-analysis.js';
import { feishuAppReportTarget, sendFeishuAppCard } from './feishu-ops-app.js';
import { resolveAlertRuleObjectTarget } from './observability-object-registry.js';
import { remediationDeepLink, remediationPlaybooksForRule } from './alert-remediation.js';
import { sanitizeOpsSummary } from './ops-event-store.js';
import {
  resolveAlertNotificationRoute,
  resolveAlertReceiverChannel,
} from './alert-notification-routing.js';
import { tenantScopeFromAlertKey as tenantScopeFromAlertKeyPublic } from './observability-store.js';
import type { AlertObservation, AlertTransition, AlertWorkerState } from './studio-alert-state.js';
import type { AlertEvidence } from './studio-alert-evidence-types.js';

type PgQueryResult = { rows: Array<Record<string, unknown>>; rowCount?: number | null };
type Pool = {
  query: (text: string, params?: unknown[]) => Promise<PgQueryResult>;
  end: () => Promise<void>;
};

type FeishuCardSpec = {
  template: 'red' | 'orange' | 'green' | 'blue';
  emoji: string;
  status: string;
  level?: '低级' | '中级' | '高级';
};

// 观察性规则的预警可低优先级跟进，达到严重阈值时仍按高级显示。
const LOW_PRIORITY_FEISHU_RULES: ReadonlySet<string> = new Set([
  'llm-token-budget',
  'metric-anomaly',
  'north-star-skill-hit-rate',
  'north-star-ai-human-consistency',
  'north-star-retention-d1',
  'north-star-first-success-rate',
  'l4-shadow-ready-to-observe',
  'l4-canary-ready-for-approval',
]);

const ALERT_RULE_CATEGORY_LABELS: Record<string, string> = {
  metric: '指标聚合',
  log: '日志签名',
  probe: '异地拨测',
};

function formatDuration(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes)) return '-';
  const whole = Math.max(0, Math.round(minutes));
  if (whole < 60) return `${whole} 分钟`;
  return `${Math.floor(whole / 60)} 小时 ${whole % 60} 分钟`;
}

function transitionCardSpec(transition: AlertTransition, isTest: boolean): FeishuCardSpec {
  if (isTest) return { template: 'blue', emoji: '🧪', status: '测试' };
  if (transition.kind === 'resolved') return { template: 'green', emoji: '✅', status: '恢复' };
  const priority = transition.severity === 'critical'
    ? { template: 'red', emoji: '🚨', level: '高级' } as const
    : LOW_PRIORITY_FEISHU_RULES.has(transition.key)
      ? { template: 'blue', emoji: 'ℹ️', level: '低级' } as const
      : { template: 'orange', emoji: '⚠️', level: '中级' } as const;
  switch (transition.kind) {
    case 'escalated':
      return { ...priority, status: `${priority.level} · 升级` };
    case 'reminder':
      return { ...priority, status: `${priority.level} · 持续` };
    default:
      return { ...priority, status: priority.level };
  }
}

/** 告警通知里的「查看看板」深链：看板解析 #alert=<key> 后直达该策略的告警详情。 */
export function alertDetailDeepLink(config: AlertConfig, key: string, at?: string): string {
  const base = config.notification.dashboardUrl.split('#')[0];
  const time = at && Number.isFinite(Date.parse(at)) ? `&at=${encodeURIComponent(new Date(at).toISOString())}` : '';
  return `${base}#alert=${encodeURIComponent(key)}${time}`;
}

export function alertMetricsDeepLink(config: AlertConfig, transition?: AlertTransition): string {
  const base = config.notification.dashboardUrl.split('#')[0];
  if (transition) {
    const target = resolveAlertMonitoringTarget({
      alertKey: transition.key,
      summary: transition.summary,
      metricSnapshot: transition.metricSnapshot ?? transition.evidence?.metricSnapshot ?? null,
    });
    if (target) return `${base}#${target.hash}`;
  }
  return `${base}#signals/metrics`;
}

export function alertMonitoringDeepLink(
  transition: AlertTransition,
  config: AlertConfig,
): { label: string; url: string } | null {
  const target = resolveAlertMonitoringTarget({
    alertKey: transition.key,
    summary: transition.summary,
    metricSnapshot: transition.metricSnapshot ?? transition.evidence?.metricSnapshot ?? null,
  });
  if (!target) return null;
  const base = config.notification.dashboardUrl.split('#')[0];
  return { label: target.label, url: `${base}#${target.hash}` };
}

function cardFact(value: string | null | undefined): string {
  return (sanitizeOpsSummary(value ?? '', 120) || '未上报')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_\[\]()!#|]/g, '\\$&').replace(/[\r\n]+/g, ' ');
}

const CLIENT_LABELS: Record<string, string> = {
  desktop: '桌面客户端', 'web-cloud': '网页（云端）',
  'web-self-host': '网页（自托管）', miniapp: '小程序', 'local-dev': '本地开发',
};

/** Card and generic channels share one bounded projection of the same snapshot. */
export function alertEvidenceFactLines(evidence?: AlertEvidence): string[] {
  if (!evidence) return ['**关联信息** 未采集到账号、版本及客户端信息；可在详情查看可用证据。'];
  if (evidence.applicability === 'infrastructure') return ['**账号 / 版本 / 客户端** 不适用（基础设施告警）'];
  const lines = [`**影响范围** ${evidence.runCount} 个独立 run · ${evidence.eventCount} 条异常记录 · ${evidence.totalGroups} 组来源`];
  for (const group of evidence.groups.slice(0, 4)) {
    lines.push(`**SSO 账号** ${cardFact(group.accountId)}　|　**版本** ${cardFact(group.appVersion)}　|　**客户端** ${cardFact(group.clientType ? CLIENT_LABELS[group.clientType] ?? group.clientType : null)}`);
    lines.push(`**功能模块** ${cardFact(group.module)}　|　${group.runCount} 个 run / ${group.failureCount} 次异常`);
  }
  if (!evidence.groups.length) lines.push('**SSO 账号 / 版本 / 客户端 / 功能模块** 未上报');
  if (evidence.totalGroups > 4) lines.push(`卡片展示前 4 / ${evidence.totalGroups} 组，查看详情可核对更多来源与失败样本。`);
  return lines;
}

function transitionEvidenceLines(transition: AlertTransition): string[] {
  const lines = alertEvidenceFactLines(transition.evidence);
  if (transition.evidenceUnavailable) lines.push('历史证据未保存，详情入口展示当前状态；请结合本卡片信息排查。');
  return lines;
}

function transitionDetailLink(config: AlertConfig, transition: AlertTransition): string {
  return alertDetailDeepLink(config, transition.key,
    transition.evidence && !transition.evidenceUnavailable ? transition.at : undefined);
}

function buildFeishuUrlButton(
  label: string,
  url: string,
  type: 'default' | 'primary' | 'primary_filled' | 'danger_filled' = 'default',
): Record<string, unknown> {
  return {
    tag: 'button',
    text: { tag: 'plain_text', content: label },
    type,
    size: 'small',
    behaviors: [
      {
        type: 'open_url',
        default_url: url,
      },
    ],
  };
}

function buildFeishuEvidenceElements(
  transition: AlertTransition,
  isTest: boolean,
): Array<Record<string, unknown>> {
  const evidence = transition.evidence;
  const elements: Array<Record<string, unknown>> = [];
  if (!evidence) {
    if (!isTest) {
      elements.push({
        tag: 'markdown',
        content: `<font color='grey'>关联维度：暂未采集到账号、版本及客户端信息，可在看板详情查看可用证据。</font>`,
      });
    }
    return elements;
  }
  if (evidence.applicability === 'infrastructure') {
    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>影响维度：基础设施告警（SSO 账号 / 版本 / 客户端维度不适用）</font>`,
    });
    if (transition.evidenceUnavailable) {
      elements.push({
        tag: 'markdown',
        content: `<font color='orange'>提示：历史证据未保存，详情入口展示当前状态；请结合本卡片信息排查。</font>`,
      });
    }
    return elements;
  }
  const lines = [
    `🔍 **影响范围**　${evidence.runCount} 个独立 run · ${evidence.eventCount} 条异常记录 · ${evidence.totalGroups} 组来源`,
  ];
  for (const group of evidence.groups.slice(0, 4)) {
    const client = cardFact(group.clientType ? CLIENT_LABELS[group.clientType] ?? group.clientType : null);
    lines.push(
      `• **SSO** ${cardFact(group.accountId)} · **版本** ${cardFact(group.appVersion)} · **客户端** ${client} · ${cardFact(group.module)}（${group.runCount} run / ${group.failureCount} 次）`,
    );
  }
  if (!evidence.groups.length) {
    lines.push('<font color=\'grey\'>SSO 账号 / 版本 / 客户端 / 功能模块：未上报</font>');
  }
  if (evidence.totalGroups > 4) {
    lines.push(`<font color='grey'>展示前 4 / ${evidence.totalGroups} 组，点击下方「查看看板」核对完整样本。</font>`);
  }
  if (transition.evidenceUnavailable) {
    lines.push(`<font color='orange'>提示：历史证据未保存，详情入口展示当前状态；请结合本卡片信息排查。</font>`);
  }
  elements.push({ tag: 'hr' });
  elements.push({ tag: 'markdown', content: lines.join('\n') });
  return elements;
}

export function buildFeishuAlertCard(
  transition: AlertTransition,
  config: AlertConfig,
  options?: { forceTest?: boolean },
): Record<string, unknown> {
  const isTest = Boolean(options?.forceTest);
  const spec = transitionCardSpec(transition, isTest);
  const rule = ALERT_RULE_DEFINITIONS.find((definition) => definition.key === transition.key);
  const categoryLabel = rule ? ALERT_RULE_CATEGORY_LABELS[rule.category] ?? rule.category : '';
  const subtitleParts = [
    config.notification.titlePrefix,
    config.global.environmentLabel,
    ...(categoryLabel ? [categoryLabel] : []),
  ].filter(Boolean);

  const summaryHeading = isTest ? '测试说明' : transition.kind === 'resolved' ? '恢复说明' : '告警摘要';
  const summaryBg = `${spec.template}-50`;

  const leftMeta: string[] = [`**本次时间**\n${formatBeijingTimestamp(transition.at)}`];
  const rightMeta: string[] = [];

  if (transition.kind === 'resolved') {
    leftMeta.push(`**持续时长**\n${formatDuration(transition.durationMinutes)}`);
    rightMeta.push(
      `**恢复确认**\n<font color='green'>已恢复</font> · 连续正常 ${transition.successStreak ?? '-'} 次`,
    );
  } else if (isTest) {
    rightMeta.push(`**渠道状态**\n<font color='blue'>飞书测试</font> · 链路验证`);
  } else {
    let ongoingText = '';
    if (transition.firstSeenAt) {
      const firstSeen = Date.parse(transition.firstSeenAt);
      const current = Date.parse(transition.at);
      const ongoingMinutes =
        Number.isFinite(firstSeen) && Number.isFinite(current)
          ? Math.max(0, Math.round((current - firstSeen) / 60_000))
          : null;
      leftMeta.push(`**首次发现**\n${formatBeijingTimestamp(transition.firstSeenAt)}`);
      ongoingText = `已持续 ${formatDuration(ongoingMinutes)}`;
    }
    const streakText = transition.failureStreak ? `连续异常 ${transition.failureStreak} 次` : '';
    const detailParts = [ongoingText, streakText].filter(Boolean).join(' · ');
    const levelLabel = spec.level
      ? `<font color='${spec.template}'>${spec.level}</font>`
      : spec.status;
    rightMeta.push(`**级别 / 状态**\n${levelLabel}${detailParts ? ` · ${detailParts}` : ''}`);
  }
  rightMeta.push(`**规则指纹**\n\`${transition.key}\``);

  const elements: Array<Record<string, unknown>> = [
    {
      tag: 'column_set',
      flex_mode: 'none',
      columns: [
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          background_style: summaryBg,
          padding: '10px 12px 10px 12px',
          elements: [
            {
              tag: 'markdown',
              content: `**${summaryHeading}**\n${transition.summary}`,
            },
          ],
        },
      ],
    },
    {
      tag: 'column_set',
      flex_mode: 'bisect',
      horizontal_spacing: 'medium',
      columns: [
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [{ tag: 'markdown', content: leftMeta.join('\n\n') }],
        },
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [{ tag: 'markdown', content: rightMeta.join('\n\n') }],
        },
      ],
    },
  ];

  // Monitoring trend curve snapshot (Feishu Card JSON 2.0 native VChart)
  const snapshot = transition.metricSnapshot ?? transition.evidence?.metricSnapshot;
  if (snapshot && snapshot.points.length >= 2) {
    const stats = summarizeMetricSnapshot(snapshot);
    const thresholdParts: string[] = [];
    if (snapshot.threshold != null && Number.isFinite(snapshot.threshold)) {
      thresholdParts.push(`预警 ${formatMetricValue(snapshot.threshold, snapshot.unit)}`);
    }
    if (
      snapshot.criticalThreshold != null
      && Number.isFinite(snapshot.criticalThreshold)
      && snapshot.criticalThreshold !== snapshot.threshold
    ) {
      thresholdParts.push(`严重 ${formatMetricValue(snapshot.criticalThreshold, snapshot.unit)}`);
    }
    const thresholdLine = thresholdParts.length ? `　|　阈值 ${thresholdParts.join(' / ')}` : '';
    const seriesHint = snapshot.seriesLabel ? ` · \`${cardFact(snapshot.seriesLabel)}\`` : '';
    elements.push({ tag: 'hr' });
    elements.push({
      tag: 'markdown',
      content: [
        `📈 **监控曲线快照 · ${snapshot.title}**${seriesHint}　<font color='grey'>${snapshot.windowLabel}</font>`,
        `当前 **${stats.formattedLatest}**　|　峰值 **${stats.formattedMax}**　|　均值 **${stats.formattedAvg}**　|　谷值 **${stats.formattedMin}**${thresholdLine}`,
      ].join('\n'),
    });
    elements.push(buildFeishuMetricChartElement(snapshot, spec.template));
  }

  elements.push(...buildFeishuEvidenceElements(transition, isTest));

  const actionGuide =
    transition.kind === 'resolved'
      ? '告警已恢复，可在看板确认事故状态。'
      : config.notification.actionGuide;

  const hasRemediation =
    (transition.kind === 'opened' || transition.kind === 'escalated')
    && remediationPlaybooksForRule(transition.key).length > 0;

  const buttonColumns: Array<Record<string, unknown>> = [
    {
      tag: 'column',
      width: 'auto',
      elements: [
        buildFeishuUrlButton(
          '查看看板',
          transitionDetailLink(config, transition),
          hasRemediation ? 'default' : 'primary_filled',
        ),
      ],
    },
  ];
  const monitoringLink = alertMonitoringDeepLink(transition, config);
  if (monitoringLink) {
    buttonColumns.push({
      tag: 'column',
      width: 'auto',
      elements: [buildFeishuUrlButton(monitoringLink.label, monitoringLink.url, 'default')],
    });
  }
  if (hasRemediation) {
    buttonColumns.push({
      tag: 'column',
      width: 'auto',
      elements: [
        buildFeishuUrlButton(
          '一键自愈',
          remediationDeepLink(config, transition.key),
          transition.severity === 'critical' ? 'danger_filled' : 'primary_filled',
        ),
      ],
    });
  }

  elements.push(
    { tag: 'hr' },
    { tag: 'markdown', content: `<font color='grey'>💡 **处置建议**　${actionGuide}</font>` },
    {
      tag: 'column_set',
      flex_mode: 'none',
      horizontal_spacing: 'small',
      columns: buttonColumns,
    },
  );

  return {
    schema: '2.0',
    config: {
      update_multi: true,
      enable_forward: true,
      width_mode: 'default',
    },
    header: {
      template: spec.template,
      title: {
        tag: 'plain_text',
        content: `${spec.emoji} ${transition.title}`,
      },
      subtitle: {
        tag: 'plain_text',
        content: subtitleParts.join(' · '),
      },
      text_tag_list: [
        {
          tag: 'text_tag',
          text: { tag: 'plain_text', content: spec.status },
          color: spec.template,
        },
      ],
    },
    body: {
      direction: 'vertical',
      padding: '12px 12px 12px 12px',
      elements,
    },
  };
}

function buildNotificationText(transition: AlertTransition, config: AlertConfig): string {
  const label =
    transition.kind === 'resolved'
      ? '恢复'
      : transition.kind === 'escalated'
        ? '升级'
        : transition.kind === 'reminder'
          ? '持续'
          : transition.severity === 'critical'
            ? '严重'
            : '警告';
  const values: Record<(typeof ALERT_MESSAGE_TEMPLATE_VARIABLES)[number], string> = {
    product: config.notification.titlePrefix,
    status: label,
    title: transition.title,
    environment: config.global.environmentLabel,
    occurredAt: transition.at,
    severity: transition.severity === 'critical' ? '严重' : '警告',
    summary: transition.summary,
    alertKey: transition.key,
    actionGuide:
      transition.kind === 'resolved'
        ? '告警已恢复，可在看板确认事故状态。'
        : config.notification.actionGuide,
    dashboardUrl: transitionDetailLink(config, transition),
  };
  const template =
    transition.kind === 'resolved' && config.notification.recoveryTemplate
      ? config.notification.recoveryTemplate
      : config.notification.messageTemplate;
  const renderedTemplate = template
    .replace(
      /\{\{([a-zA-Z]+)\}\}/g,
      (_match, key: string) => values[key as keyof typeof values] ?? '',
    )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const rendered = `${renderedTemplate}\n${transitionEvidenceLines(transition).join('\n')}`;
  // 有白名单自愈剧本的规则，告警消息附带看板深链，运营一点即达自愈中心。
  if (
    (transition.kind === 'opened' || transition.kind === 'escalated') &&
    remediationPlaybooksForRule(transition.key).length > 0
  ) {
    return `${rendered}\n一键自愈：${remediationDeepLink(config, transition.key)}`;
  }
  return rendered;
}

export async function ensureAlertHistorySchema(p: Pool): Promise<void> {
  await p.query(`
    create table if not exists public.studio_ops_events (
      id uuid primary key default gen_random_uuid(),
      occurred_at timestamptz not null,
      component text not null,
      event_code text not null,
      outcome text not null,
      severity_hint text not null default 'warning',
      fingerprint text not null,
      safe_summary text null,
      metadata jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now()
    )
  `);
  await p.query(
    `create index if not exists studio_ops_events_occurred_idx
     on public.studio_ops_events (occurred_at desc)`,
  );
  await p.query(
    `create index if not exists studio_ops_events_code_outcome_idx
     on public.studio_ops_events (event_code, outcome, occurred_at desc)`,
  );
  await p.query(
    `create index if not exists studio_ops_events_fingerprint_idx
     on public.studio_ops_events (fingerprint, occurred_at desc)`,
  );
  await p.query(`
    create table if not exists public.studio_alert_incidents (
      alert_key text primary key,
      title text not null,
      severity text not null,
      status text not null,
      summary text null,
      first_seen_at timestamptz not null,
      last_seen_at timestamptz not null,
      last_notified_at timestamptz null,
      resolved_at timestamptz null,
      occurrence_count int not null default 1
    )
  `);
  await p.query(`
    create table if not exists public.studio_alert_notifications (
      id uuid primary key default gen_random_uuid(),
      occurred_at timestamptz not null default now(),
      alert_key text not null,
      transition text not null,
      severity text not null,
      delivered boolean not null,
      channel text not null,
      error text null,
      attempt_count int not null default 1
    )
  `);
  await p.query(
    `alter table public.studio_alert_notifications
       add column if not exists attempt_count int not null default 1`,
  );
  await p.query(
    `create index if not exists studio_alert_notifications_occurred_idx
     on public.studio_alert_notifications (occurred_at desc)`,
  );
  await p.query(`
    create table if not exists public.studio_alert_checks (
      alert_key text primary key,
      title text not null,
      category text not null default 'metric',
      enabled boolean not null default true,
      severity text not null,
      unhealthy boolean not null,
      active boolean not null,
      summary text null,
      checked_at timestamptz not null,
      failure_streak int not null default 0,
      success_streak int not null default 0
    )
  `);
  await p.query(
    `alter table public.studio_alert_checks
       add column if not exists category text not null default 'metric'`,
  );
  await p.query(
    `alter table public.studio_alert_checks
       add column if not exists enabled boolean not null default true`,
  );
  await p.query(
    `create index if not exists studio_alert_checks_checked_idx
     on public.studio_alert_checks (checked_at desc)`,
  );
  await p.query(`
    create table if not exists public.studio_alert_worker_status (
      singleton boolean primary key default true check (singleton),
      last_run_at timestamptz not null,
      enabled boolean not null,
      shadow_mode boolean not null,
      channel_configured boolean not null,
      channel text not null,
      config_updated_at timestamptz null,
      check_count int not null,
      active_count int not null,
      worker_version text not null
    )
  `);
}

export async function recordCheckSnapshots(
  p: Pool,
  observations: AlertObservation[],
  state: AlertWorkerState,
  checkedAt: string,
): Promise<void> {
  const rows = observations.map((observation) => {
    const keyState = state.keys[observation.key];
    return {
      alert_key: observation.key,
      title: observation.title,
      category:
        ALERT_RULE_DEFINITIONS.find((definition) => definition.key === observation.key)?.category ??
        'metric',
      enabled: observation.enabled !== false,
      severity: observation.severity,
      unhealthy: observation.unhealthy,
      active: keyState?.active ?? false,
      summary: sanitizeOpsSummary(observation.summary, 800),
      checked_at: checkedAt,
      failure_streak: keyState?.failureStreak ?? 0,
      success_streak: keyState?.successStreak ?? 0,
    };
  });
  await p.query(
    `insert into public.studio_alert_checks
       (alert_key, title, category, enabled, severity, unhealthy, active, summary, checked_at, failure_streak, success_streak)
     select alert_key, title, category, enabled, severity, unhealthy, active, summary, checked_at, failure_streak, success_streak
     from jsonb_to_recordset($1::jsonb) as row(
       alert_key text,
       title text,
       category text,
       enabled boolean,
       severity text,
       unhealthy boolean,
       active boolean,
       summary text,
       checked_at timestamptz,
       failure_streak int,
       success_streak int
     )
     on conflict (alert_key) do update
       set title = excluded.title,
           category = excluded.category,
           enabled = excluded.enabled,
           severity = excluded.severity,
           unhealthy = excluded.unhealthy,
           active = excluded.active,
           summary = excluded.summary,
           checked_at = excluded.checked_at,
           failure_streak = excluded.failure_streak,
           success_streak = excluded.success_streak`,
    [JSON.stringify(rows)],
  );
}

/**
 * 事故的对象归属：自定义绑定优先于代码默认映射，`host/self` 解析为本机主机名，
 * 租户命名空间键（t.<tenantId>.<check>）以 `@tenant` 后缀归属该租户的同一实体。
 * 留痕链的事故主体必须与这里同源，否则同一条事故在两处指向不同对象。
 */
export async function incidentObjectId(alertKey: string): Promise<string> {
  if (alertKey.startsWith('t.')) {
    const parts = alertKey.split('.');
    const base = parts.slice(2).join('.');
    const mapped = await resolveAlertRuleObjectTarget(base);
    const target = mapped === 'host/self' ? `host/${os.hostname()}` : mapped;
    return `${target}@${parts[1]}`;
  }
  const target = await resolveAlertRuleObjectTarget(alertKey);
  return target === 'host/self' ? `host/${os.hostname()}` : target;
}

export async function recordIncidentSnapshots(
  p: Pool,
  observations: AlertObservation[],
  state: AlertWorkerState,
  checkedAt: string,
): Promise<void> {
  for (const observation of observations) {
    const keyState = state.keys[observation.key];
    if (!keyState?.active) continue;
    await p.query(
      `insert into public.studio_alert_incidents
         (alert_key, object_id, title, severity, status, summary, first_seen_at, last_seen_at, occurrence_count, tenant_id)
       values ($1, $2, $3, $4, 'open', $5, $6, $7, 1, $8)
       on conflict (alert_key) do update
         set title = excluded.title,
             tenant_id = excluded.tenant_id,
             severity = excluded.severity,
             status = case when public.studio_alert_incidents.status = 'resolved'
                                or (public.studio_alert_incidents.status = 'silenced'
                                    and coalesce(public.studio_alert_incidents.silence_until, now()) <= now())
                           then 'open' else public.studio_alert_incidents.status end,
             summary = excluded.summary,
             first_seen_at = case when public.studio_alert_incidents.status = 'resolved'
                                  then excluded.first_seen_at else public.studio_alert_incidents.first_seen_at end,
             last_seen_at = excluded.last_seen_at,
             object_id = coalesce(public.studio_alert_incidents.object_id, excluded.object_id),
             occurrence_count = public.studio_alert_incidents.occurrence_count + 1,
             silence_until = case when public.studio_alert_incidents.status = 'silenced'
                                      and coalesce(public.studio_alert_incidents.silence_until, now()) <= now()
                                   then null else public.studio_alert_incidents.silence_until end,
             silence_reason = case when public.studio_alert_incidents.status = 'silenced'
                                       and coalesce(public.studio_alert_incidents.silence_until, now()) <= now()
                                    then null else public.studio_alert_incidents.silence_reason end,
             acknowledged_at = case when public.studio_alert_incidents.status = 'resolved' then null else public.studio_alert_incidents.acknowledged_at end,
             acknowledged_by = case when public.studio_alert_incidents.status = 'resolved' then null else public.studio_alert_incidents.acknowledged_by end,
             resolved_at = case when public.studio_alert_incidents.status = 'resolved' then null else public.studio_alert_incidents.resolved_at end`,
      [
        observation.key,
        await incidentObjectId(observation.key),
        observation.title,
        observation.severity,
        sanitizeOpsSummary(observation.summary, 800),
        keyState.firstSeenAt ?? checkedAt,
        checkedAt,
        tenantScopeFromAlertKeyPublic(observation.key),
      ],
    );
  }
}

/**
 * 状态文件可能被重建，而数据库仍保留旧的 open 事故。只对“当前检查已明确健康且达到恢复次数”
 * 或“规则已停用”的 inactive 规则做闭环；unknown 观测绝不能借机关闭事故。
 */
export async function resolveInactiveIncidentSnapshots(
  p: Pool,
  observations: AlertObservation[],
  state: AlertWorkerState,
  checkedAt: string,
): Promise<void> {
  const resolvedKeys = observations
    .filter((observation) => {
      const keyState = state.keys[observation.key];
      if (!keyState || keyState.active || observation.unknown) return false;
      if (observation.enabled === false) return true;
      return (
        !observation.unhealthy &&
        keyState.successStreak >= Math.max(1, observation.resolveAfter ?? 2)
      );
    })
    .map((observation) => observation.key);
  if (!resolvedKeys.length) return;
  await p.query(
    `update public.studio_alert_incidents
     set status = 'resolved',
         summary = '当前检查已恢复，worker 对账关闭历史事故',
         last_seen_at = $2,
         resolved_at = $2
     where status = 'open' and alert_key = any($1::text[])`,
    [resolvedKeys, checkedAt],
  );
}

export async function recordWorkerStatus(
  p: Pool,
  config: AlertConfig,
  checkedAt: string,
  checkCount: number,
  activeCount: number,
): Promise<void> {
  await p.query(
    `insert into public.studio_alert_worker_status
       (singleton, last_run_at, enabled, shadow_mode, channel_configured, channel,
        config_updated_at, check_count, active_count, worker_version)
     values (true, $1, $2, $3, $4, $5, $6, $7, $8, '2')
     on conflict (singleton) do update
       set last_run_at = excluded.last_run_at,
           enabled = excluded.enabled,
           shadow_mode = excluded.shadow_mode,
           channel_configured = excluded.channel_configured,
           channel = excluded.channel,
           config_updated_at = excluded.config_updated_at,
           check_count = excluded.check_count,
           active_count = excluded.active_count,
           worker_version = excluded.worker_version`,
    [
      checkedAt,
      config.global.enabled,
      config.notification.shadowMode || !config.notification.enabled,
      Boolean(
        config.notification.channel === 'feishu'
          ? config.notification.feishuWebhookUrl
          : config.notification.webhookUrl,
      ) || configuredAlertChannelSummary(config) !== 'none',
      config.notification.channel,
      config.updatedAt,
      checkCount,
      activeCount,
    ],
  );
}

export async function recordIncident(
  p: Pool,
  transition: AlertTransition,
  delivered: boolean,
): Promise<void> {
  if (transition.kind === 'resolved') {
    await p.query(
      `update public.studio_alert_incidents
       set status = 'resolved', summary = $2, last_seen_at = $3, resolved_at = $3,
           last_notified_at = case when $4 then $3 else last_notified_at end
       where alert_key = $1`,
      [transition.key, transition.summary, transition.at, delivered],
    );
    return;
  }
  await p.query(
    `insert into public.studio_alert_incidents
       (alert_key, object_id, title, severity, status, summary, first_seen_at, last_seen_at, last_notified_at, occurrence_count, tenant_id)
     values ($1, $7, $2, $3, 'open', $4, $9, $5, case when $6 then $5::timestamptz else null end, 1, $8)
     on conflict (alert_key) do update
       set title = excluded.title,
           tenant_id = excluded.tenant_id,
           severity = excluded.severity,
           status = case when public.studio_alert_incidents.status = 'resolved'
                              or (public.studio_alert_incidents.status = 'silenced'
                                  and coalesce(public.studio_alert_incidents.silence_until, now()) <= now())
                         then 'open' else public.studio_alert_incidents.status end,
           summary = excluded.summary,
           first_seen_at = case when public.studio_alert_incidents.status = 'resolved'
                                then excluded.first_seen_at else public.studio_alert_incidents.first_seen_at end,
           last_seen_at = excluded.last_seen_at,
           last_notified_at = case when $6 then excluded.last_seen_at else public.studio_alert_incidents.last_notified_at end,
           resolved_at = case when public.studio_alert_incidents.status = 'resolved' then null else public.studio_alert_incidents.resolved_at end,
           occurrence_count = public.studio_alert_incidents.occurrence_count + 1,
           silence_until = case when public.studio_alert_incidents.status = 'silenced'
                                    and coalesce(public.studio_alert_incidents.silence_until, now()) <= now()
                                 then null else public.studio_alert_incidents.silence_until end,
           silence_reason = case when public.studio_alert_incidents.status = 'silenced'
                                     and coalesce(public.studio_alert_incidents.silence_until, now()) <= now()
                                  then null else public.studio_alert_incidents.silence_reason end,
           acknowledged_at = case when public.studio_alert_incidents.status = 'resolved' then null else public.studio_alert_incidents.acknowledged_at end,
           acknowledged_by = case when public.studio_alert_incidents.status = 'resolved' then null else public.studio_alert_incidents.acknowledged_by end`,
    [
      transition.key,
      transition.title,
      transition.severity,
      transition.summary,
      transition.at,
      delivered,
      await incidentObjectId(transition.key),
      // 租户归属由键命名空间推导（t.<tenant>.* → tenant；裸键 → platform），
      // 自定义策略等动态键的事故因此天然带租户身份。
      tenantScopeFromAlertKeyPublic(transition.key),
      transition.firstSeenAt ?? transition.at,
    ],
  );
}

export type AlertNotificationRetryPolicy = {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
};

const DEFAULT_NOTIFICATION_RETRY_POLICY: AlertNotificationRetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 250,
  maxDelayMs: 2_000,
};

function boundedEnvNumber(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback;
}

export function alertNotificationRetryPolicy(): AlertNotificationRetryPolicy {
  return {
    maxAttempts: boundedEnvNumber(
      'RDK_ALERT_NOTIFICATION_MAX_ATTEMPTS',
      DEFAULT_NOTIFICATION_RETRY_POLICY.maxAttempts,
      1,
      5,
    ),
    baseDelayMs: boundedEnvNumber(
      'RDK_ALERT_NOTIFICATION_RETRY_BASE_MS',
      DEFAULT_NOTIFICATION_RETRY_POLICY.baseDelayMs,
      0,
      5_000,
    ),
    maxDelayMs: boundedEnvNumber(
      'RDK_ALERT_NOTIFICATION_RETRY_MAX_MS',
      DEFAULT_NOTIFICATION_RETRY_POLICY.maxDelayMs,
      0,
      30_000,
    ),
  };
}

/** Only transient transport/server failures are retried; malformed or rejected payloads are terminal. */
export function isRetryableAlertDelivery(result: { status?: number; error?: string }): boolean {
  if (result.status === 408 || result.status === 425 || result.status === 429) return true;
  if (result.status != null) return result.status >= 500 && result.status <= 599;
  return (
    !result.error?.startsWith('invalid_webhook_url') && result.error !== 'webhook_not_configured'
  );
}

type WebhookSender = typeof sendWebhookPayload;

export async function sendAlertWebhookWithRetry(
  url: string,
  payload: Parameters<WebhookSender>[1],
  options: Parameters<WebhookSender>[2],
  retryPolicy: AlertNotificationRetryPolicy = alertNotificationRetryPolicy(),
  sender: WebhookSender = sendWebhookPayload,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<{ delivered: boolean; attempts: number; status?: number; error?: string }> {
  let last: { ok: boolean; status?: number; error?: string } = {
    ok: false,
    error: 'delivery_failed',
  };
  let attempts = 0;
  for (let attempt = 1; attempt <= retryPolicy.maxAttempts; attempt += 1) {
    attempts = attempt;
    try {
      last = await sender(url, payload, options);
    } catch (error) {
      last = { ok: false, error: sanitizeOpsSummary(error, 240) || 'delivery_failed' };
    }
    if (last.ok) return { delivered: true, attempts: attempt, status: last.status };
    if (attempt >= retryPolicy.maxAttempts || !isRetryableAlertDelivery(last)) break;
    const delay = Math.min(retryPolicy.maxDelayMs, retryPolicy.baseDelayMs * 2 ** (attempt - 1));
    if (delay > 0) await sleep(delay);
  }
  const baseError = sanitizeOpsSummary(last.error, 240) || 'delivery_failed';
  return {
    delivered: false,
    attempts: Math.max(1, attempts),
    ...(last.status == null ? {} : { status: last.status }),
    error: `${baseError}${attempts > 1 ? `_after_${attempts}_attempts` : ''}`,
  };
}

/** 渠道对应的 Webhook URL（trim 后）。 */
export function alertChannelUrl(
  channel: AlertDeliveryChannel,
  config: AlertConfig,
): string {
  const field = ALERT_CHANNEL_WEBHOOK_FIELDS[channel] as
    | 'feishuWebhookUrl'
    | 'dingtalkWebhookUrl'
    | 'wecomWebhookUrl'
    | 'slackWebhookUrl'
    | 'telegramWebhookUrl'
    | 'webhookUrl';
  return String(config.notification[field] ?? '').trim();
}

/** 渠道可选密钥（钉钉加签 / 飞书加签 / 通用 Bearer）。 */
function alertChannelSecret(
  channel: AlertDeliveryChannel,
  config: AlertConfig,
): string {
  const field = ALERT_CHANNEL_SECRET_FIELDS[channel as keyof typeof ALERT_CHANNEL_SECRET_FIELDS];
  if (!field) return '';
  return String(config.notification[field as 'feishuSignSecret'] ?? '').trim();
}

/**
 * Resolve the same channel routing used by deliverTransition without sending.
 * Shared with the notification grouping layer so two alerts are only merged
 * when they would have gone to the same destination channel.
 */
export function alertTransitionChannel(
  transition: Pick<AlertTransition, 'key' | 'severity' | 'kind'>,
  config: AlertConfig,
  options?: { overrideChannel?: AlertDeliveryChannel; ignoreSuppression?: boolean },
): { channel: AlertDeliveryChannel | null; error?: string } {
  const ruleChannel = config.rules[transition.key]?.notificationChannel ?? 'default';
  if (!options?.ignoreSuppression && ruleChannel === 'none') {
    return { channel: null, error: 'rule_notification_disabled' };
  }
  // 通知策略树（Alertmanager route / Grafana notification policy）：显式 receiver
  // 优先于历史分级/升级渠道；receiver=default 时继续走下面的历史解析，保证迁移期
  // 只配置路由与分组节奏、不改变现有渠道归属。
  const policyRoute = resolveAlertNotificationRoute(transition, config);
  if (policyRoute) {
    const resolved = resolveAlertReceiverChannel(policyRoute.receiver, config);
    if (resolved.error) return { channel: null, error: resolved.error };
    if (!resolved.legacy && resolved.channel) return { channel: resolved.channel };
  }
  // 分级路由（借鉴参考平台 senderRule）：critical/warning 可各自覆盖渠道；
  // 'none' 表示该级别不发送，'' 表示继承规则设置。
  const levelChannel =
    transition.severity === 'critical'
      ? config.notification.criticalChannel
      : transition.severity === 'warning'
        ? config.notification.warningChannel
        : '';
  if (!options?.ignoreSuppression && levelChannel === 'none') {
    return { channel: null, error: 'level_notification_disabled' };
  }
  const levelOverride =
    levelChannel && levelChannel !== 'none' && levelChannel !== 'default' ? levelChannel : '';
  // 升级链渠道路由（P3）：escalated 转换可路由到指定渠道（值班/经理群语义，
  // 吸收理想 upgrade_assign_user 的渠道化等价）；'none' = 升级仅记录不外发。
  const escalationChannel =
    transition.kind === 'escalated'
      ? String(config.notification.escalation?.channel ?? '')
      : '';
  if (!options?.ignoreSuppression && escalationChannel === 'none') {
    return { channel: null, error: 'escalation_notification_disabled' };
  }
  const escalationOverride = escalationChannel !== 'none' ? escalationChannel : '';
  const rawChannel =
    options?.overrideChannel ??
    (escalationOverride ||
      levelOverride ||
      (ruleChannel === 'default' ? config.notification.channel : ruleChannel));
  if (!isAlertDeliveryChannel(rawChannel)) {
    return { channel: null, error: 'notification_channel_not_selected' };
  }
  return { channel: rawChannel };
}

export async function deliverTransition(
  transition: AlertTransition,
  config: AlertConfig,
  options?: { forceTest?: boolean; channel?: AlertDeliveryChannel },
): Promise<{ delivered: boolean; channel: string; attempts: number; error?: string }> {
  const route = alertTransitionChannel(transition, config, {
    overrideChannel: options?.channel,
    ignoreSuppression: options?.forceTest,
  });
  if (route.error || !route.channel) {
    return {
      delivered: false,
      channel: 'suppressed',
      attempts: 0,
      error: route.error ?? 'notification_channel_not_selected',
    };
  }
  const channel: AlertDeliveryChannel = route.channel;
  const channelField = ALERT_CHANNEL_WEBHOOK_FIELDS[channel];
  const appTarget = channel === 'feishu' ? feishuAppReportTarget() : null;
  const url = appTarget?.chatId ?? alertChannelUrl(channel, config);
  const message = buildNotificationText(transition, config);
  if (!options?.forceTest && transition.kind === 'resolved' && !config.global.notifyOnRecovery) {
    return {
      delivered: false,
      channel: 'suppressed',
      attempts: 0,
      error: 'recovery_notification_disabled',
    };
  }
  if (
    !options?.forceTest &&
    config.notification.minSeverity === 'critical' &&
    transition.severity !== 'critical'
  ) {
    return {
      delivered: false,
      channel: 'suppressed',
      attempts: 0,
      error: 'below_minimum_severity',
    };
  }
  const shadow =
    !options?.forceTest && (!config.notification.enabled || config.notification.shadowMode || !url);
  if (shadow) {
    console.log(`[alert-worker][shadow] ${message.replace(/\n/g, ' | ')}`);
    return {
      delivered: false,
      channel: url ? 'shadow' : 'unconfigured',
      attempts: 0,
      error: !url
        ? `${channelField}_not_configured`
        : !config.notification.enabled
          ? 'notification_disabled'
          : 'shadow_mode',
    };
  }
  if (!url) {
    return {
      delivered: false,
      channel: 'unconfigured',
      attempts: 0,
      error: `${channelField}_not_configured`,
    };
  }
  const payload = {
    schema: 'rdk.studio.alert.v1',
    transition: transition.kind,
    severity: transition.severity,
    alertKey: transition.key,
    title: transition.title,
    summary: transition.summary,
    occurredAt: transition.at,
    environment: config.global.environmentLabel,
    message,
    actionGuide:
      transition.kind === 'resolved'
        ? '告警已恢复，可在看板确认事故状态。'
        : config.notification.actionGuide,
    dashboardUrl: transitionDetailLink(config, transition),
    evidence: transition.evidence,
  };
  let feishuCard: Record<string, unknown> | undefined;
  if (channel === 'feishu') {
    feishuCard = buildFeishuAlertCard(transition, config, options);
    if (!options?.forceTest) {
      const analysis = await analyzeFeishuOps({ facts: feishuAlertFacts(transition), timeoutMs: 8_000 });
      feishuCard = withFeishuOpsAnalysis(feishuCard, analysis);
    }
  }
  const result = await sendAlertWebhookWithRetry(
    url,
    payload,
    {
      bearerSecret: undefined,
      feishuSignSecret: undefined,
      logTag: 'alert-worker',
      suppressResponseBodyInLogs: true,
    },
    alertNotificationRetryPolicy(),
    async (target, body) => {
      if (appTarget && feishuCard) {
        return sendFeishuAppCard(appTarget, feishuCard, `alert:${appTarget.chatId}:${transition.key}:${transition.kind}:${transition.at}`);
      }
      return sendAlertChannelPayload(channel, target, {
        message,
        title: transition.title,
        secret: alertChannelSecret(channel, config) || undefined,
        payload: body,
        feishuCard,
      });
    },
  );
  return {
    delivered: result.delivered,
    channel,
    attempts: result.attempts,
    ...(result.error ? { error: sanitizeOpsSummary(result.error, 240) } : {}),
  };
}

export async function sendAlertTestNotification(
  config: AlertConfig,
  channel: AlertDeliveryChannel = config.notification.channel,
  options?: { pool?: MetricSnapshotPool | null },
): Promise<{ delivered: boolean; channel: string; error?: string }> {
  const at = new Date().toISOString();
  const metricSnapshot =
    (await collectAlertMetricSnapshot({ alertKey: 'node-memory-pressure', at, config, pool: options?.pool }))
    ?? (await collectAlertMetricSnapshot({ alertKey: 'node-cpu-load', at, config, pool: options?.pool }))
    ?? (await collectAlertMetricSnapshot({ alertKey: 'public-health', at, config, pool: options?.pool }))
    ?? undefined;
  return deliverTransition(
    {
      kind: 'opened',
      key: 'public-health',
      title: '通知渠道测试',
      severity: 'warning',
      summary: '这是一条由生产可观测看板主动发送的测试通知，不代表真实故障。',
      at,
      ...(metricSnapshot ? { metricSnapshot } : {}),
    },
    config,
    { forceTest: true, channel },
  );
}

/** Worker 状态单例行：所有已配置渠道（供看板如实展示通知能力）。 */
export function configuredAlertChannelSummary(config: AlertConfig): string {
  const configured = (Object.keys(ALERT_CHANNEL_WEBHOOK_FIELDS) as AlertDeliveryChannel[]).filter(
    (channel) => (channel === 'feishu' && feishuAppReportTarget() !== null) || alertChannelUrl(channel, config),
  );
  return configured.join(',') || 'none';
}

export { ALERT_CHANNEL_LABELS };
