/**
 * 备份新鲜度规则（backup-freshness）：本机数据库转储与数据中心文件快照的最近一份距今的分钟数。
 *
 * 定时备份单元「成功退出」不代表产出了备份：数据中心快照单元曾因脚本入口判断缺陷长期空转，
 * 每小时成功退出却没有产出任何快照（评审 F22）。本规则只认磁盘上真实存在的最新产物，
 * 使「备份停了」本身成为告警。未配置相应目录的环境不评估该项（记为无法评估），不误报。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { ALERT_RULE_DEFINITIONS, type AlertConfig } from './alert-config.js';
import { getBackupFreshnessSnapshot } from './runtime-resilience.js';
import { sanitizeOpsSummary } from './ops-event-store.js';
import type { AlertObservation, AlertSeverity } from './studio-alert-state.js';

export const BACKUP_FRESHNESS_RULE_KEY = 'backup-freshness' as const;
export const BACKUP_FRESHNESS_TITLE = '备份新鲜度';
export const BACKUP_FRESHNESS_FAILURE_TITLE = '备份新鲜度巡检失败';
export const DEFAULT_STATE_SNAPSHOT_DIR = '/var/backups/d-obs-data-center';
/** 与 tools/data-center-backup.mjs 的受管快照目录名保持一致。 */
const MANAGED_SNAPSHOT = /^data-center-\d{8}T\d{9}Z-[0-9a-f-]{36}$/;

export type BackupFreshnessRule = AlertConfig['rules'][typeof BACKUP_FRESHNESS_RULE_KEY];

export interface BackupAgeItem {
  name: string;
  /** fresh：有产物且在阈值内（是否超时由调用方按阈值判定）；stale：有目录但没有任何产物；unknown：未配置或不可读。 */
  status: 'present' | 'missing' | 'unknown';
  ageMinutes?: number;
  latest?: string;
  reason?: string;
}

export function stateSnapshotDir(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.RDK_DATA_CENTER_BACKUP_DIR ?? '').trim() || DEFAULT_STATE_SNAPSHOT_DIR;
}

/** 数据库转储：复用就绪探针的新鲜度快照（目录与保留口径一致）。 */
export function dumpBackupAge(nowMs = Date.now()): BackupAgeItem {
  const snapshot = getBackupFreshnessSnapshot({ nowMs });
  if (snapshot.status === 'disabled') {
    return { name: '数据库转储', status: 'unknown', reason: snapshot.reason };
  }
  if (snapshot.ageMinutes === undefined) {
    // 目录存在但没有任何转储，或读取失败：没有可用备份，按缺失处理并保留原因。
    return { name: '数据库转储', status: 'missing', reason: snapshot.reason };
  }
  return {
    name: '数据库转储',
    status: 'present',
    ageMinutes: snapshot.ageMinutes,
    latest: snapshot.latestFile,
    ...(snapshot.status === 'stale' && snapshot.reason && snapshot.reason !== 'backup_stale'
      ? { reason: snapshot.reason }
      : {}),
  };
}

/**
 * 异地备份：备份脚本每次运行写 `offsite-status.json`（ok/reason/at）。
 * 配置了 BACKUP_OFFSITE_DEST 但缺失或失败状态时按缺失处理，让「异地被静默跳过」成为告警；
 * 未配置异地目标的环境不评估该项。
 */
export function offsiteBackupAge(
  nowMs = Date.now(),
  options: { dir?: string; configured?: boolean } = {},
): BackupAgeItem {
  const configured = options.configured
    ?? Boolean(String(process.env.BACKUP_OFFSITE_DEST ?? '').trim());
  if (!configured) return { name: '异地备份', status: 'unknown', reason: 'offsite_not_configured' };
  const dir = String(options.dir
    ?? process.env.RDK_BACKUP_DIR
    ?? process.env.BACKUP_DIR
    ?? '/var/backups/d-obs').trim();
  const statusPath = path.join(dir, 'offsite-status.json');
  if (!existsSync(statusPath)) {
    return { name: '异地备份', status: 'missing', reason: 'offsite_status_missing' };
  }
  try {
    const parsed = JSON.parse(readFileSync(statusPath, 'utf8')) as { ok?: unknown; reason?: unknown; at?: unknown };
    if (parsed.ok !== true) {
      const reason = typeof parsed.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim().slice(0, 80)
        : 'unknown';
      return { name: '异地备份', status: 'missing', reason: `offsite_failed:${reason}` };
    }
    const atMs = typeof parsed.at === 'string' ? Date.parse(parsed.at) : Number.NaN;
    if (!Number.isFinite(atMs)) {
      return { name: '异地备份', status: 'missing', reason: 'offsite_status_timestamp_invalid' };
    }
    return {
      name: '异地备份',
      status: 'present',
      ageMinutes: Math.max(0, Math.round((nowMs - atMs) / 60_000)),
      latest: statusPath,
    };
  } catch (error) {
    return {
      name: '异地备份',
      status: 'missing',
      reason: `offsite_status_unreadable:${sanitizeOpsSummary(error, 80)}`,
    };
  }
}

/** 数据中心文件快照：取受管快照目录中修改时间最新的一份。 */
export function stateSnapshotBackupAge(nowMs = Date.now(), dir = stateSnapshotDir()): BackupAgeItem {
  if (!dir || !existsSync(dir)) {
    return { name: '数据中心文件快照', status: 'unknown', reason: 'snapshot_dir_not_present' };
  }
  try {
    const latest = readdirSync(dir)
      .filter((name) => MANAGED_SNAPSHOT.test(name))
      .map((name) => ({ name, mtimeMs: statSync(path.join(dir, name)).mtimeMs }))
      .sort((left, right) => right.mtimeMs - left.mtimeMs)[0];
    if (!latest) return { name: '数据中心文件快照', status: 'missing', reason: 'no_snapshot_found' };
    return {
      name: '数据中心文件快照',
      status: 'present',
      ageMinutes: Math.max(0, Math.round((nowMs - latest.mtimeMs) / 60_000)),
      latest: latest.name,
    };
  } catch (error) {
    return { name: '数据中心文件快照', status: 'unknown', reason: sanitizeOpsSummary(error, 80) || 'snapshot_dir_unreadable' };
  }
}

export interface BackupFreshnessEvaluation {
  /** 参与判定的各项中最旧的一份距今分钟数；有目录但无产物时为 null（按最严重处理）。 */
  oldestAgeMinutes: number | null;
  unhealthy: boolean;
  unknown: boolean;
  severity: AlertSeverity;
  summary: string;
}

function describeItem(item: BackupAgeItem): string {
  if (item.status === 'present') {
    return `${item.name}最近一份 ${item.ageMinutes} 分钟前${item.reason ? `（${item.reason}）` : ''}`;
  }
  if (item.status === 'missing') return `${item.name}无可用产物（${item.reason ?? 'none_found'}）`;
  return `${item.name}未评估（${item.reason ?? 'not_configured'}）`;
}

export function evaluateBackupFreshness(items: readonly BackupAgeItem[], rule: BackupFreshnessRule): BackupFreshnessEvaluation {
  const judged = items.filter((item) => item.status !== 'unknown');
  const missing = judged.filter((item) => item.status === 'missing');
  const ages = judged.filter((item) => item.status === 'present').map((item) => item.ageMinutes ?? 0);
  const oldest = missing.length ? null : (ages.length ? Math.max(...ages) : null);
  const thresholdBreached = ages.some((age) => age >= rule.threshold);
  const critical = missing.length > 0 || ages.some((age) => age >= rule.criticalThreshold);
  const unknown = judged.length === 0;
  const severity: AlertSeverity = critical ? 'critical' : 'warning';
  const parts = [items.map(describeItem).join('；')];
  if (unknown) {
    parts.push('；没有可评估的备份目录，无法判断备份是否仍在进行');
  } else {
    parts.push(`；阈值 ≥${rule.threshold} 分钟 / 严重 ≥${rule.criticalThreshold} 分钟`);
  }
  return {
    oldestAgeMinutes: oldest,
    unhealthy: !unknown && (missing.length > 0 || thresholdBreached),
    unknown,
    severity,
    summary: sanitizeOpsSummary(parts.join(''), 400),
  };
}

function ruleObservation(
  config: AlertConfig,
  input: Omit<AlertObservation, 'openAfter' | 'resolveAfter' | 'enabled'>,
): AlertObservation {
  const rule = config.rules[BACKUP_FRESHNESS_RULE_KEY];
  return { ...input, enabled: rule.enabled, openAfter: rule.openAfter, resolveAfter: rule.resolveAfter };
}

export function buildBackupFreshnessObservation(
  config: AlertConfig,
  items: readonly BackupAgeItem[],
): AlertObservation {
  const rule = config.rules[BACKUP_FRESHNESS_RULE_KEY];
  if (!rule.enabled) {
    return ruleObservation(config, {
      key: BACKUP_FRESHNESS_RULE_KEY,
      title: ALERT_RULE_DEFINITIONS.find((item) => item.key === BACKUP_FRESHNESS_RULE_KEY)?.title ?? BACKUP_FRESHNESS_TITLE,
      severity: 'warning',
      unhealthy: false,
      summary: '规则已停用',
    });
  }
  const evaluation = evaluateBackupFreshness(items, rule);
  return ruleObservation(config, {
    key: BACKUP_FRESHNESS_RULE_KEY,
    title: BACKUP_FRESHNESS_TITLE,
    severity: evaluation.severity,
    unhealthy: evaluation.unhealthy,
    ...(evaluation.unknown ? { unknown: true } : {}),
    summary: evaluation.summary,
  });
}

export function collectBackupFreshnessObservation(config: AlertConfig, deps: { nowMs?: number } = {}): AlertObservation {
  const rule = config.rules[BACKUP_FRESHNESS_RULE_KEY];
  if (!rule.enabled) return buildBackupFreshnessObservation(config, []);
  const nowMs = deps.nowMs ?? Date.now();
  try {
    return buildBackupFreshnessObservation(config, [
      dumpBackupAge(nowMs),
      stateSnapshotBackupAge(nowMs),
      offsiteBackupAge(nowMs),
    ]);
  } catch (error) {
    return ruleObservation(config, {
      key: BACKUP_FRESHNESS_RULE_KEY,
      title: BACKUP_FRESHNESS_FAILURE_TITLE,
      severity: 'warning',
      unhealthy: true,
      summary: sanitizeOpsSummary(error, 240) || '无法读取备份目录',
    });
  }
}
