#!/usr/bin/env tsx
/**
 * 告警配置双源（PostgreSQL ⇄ 本机 0600 JSON）状态诊断与安全同步 CLI。
 *
 * 用法：
 *   npm run ops:alert-config-sync -- --status
 *   npm run ops:alert-config-sync -- --file-to-pg [--dry-run] [--file /path/to/config.json]
 *   npm run ops:alert-config-sync -- --pg-to-file [--dry-run] [--file /path/to/config.json]
 *
 * 绝不在标准输出打印 Webhook URL、密钥或 Canary 密码，仅输出摘要、哈希和差异键名。
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import {
  alertConfigFileStateFromText,
  alertConfigPath,
  normalizeStoredAlertConfig,
  sanitizeStoredAlertConfig,
  type AlertConfigSource,
} from '../server/monitoring/alert-config.js';
import {
  alertConfigPgStoreEnabled,
  readAlertConfigRawText,
  writeAlertConfigRawText,
} from '../server/monitoring/alert-config-store.js';

export type AlertConfigSyncMode = 'status' | 'file-to-pg' | 'pg-to-file';
export type AlertConfigParity = 'in_sync' | 'pg_only' | 'file_only' | 'diverged' | 'both_missing';

export interface AlertConfigSideSummary {
  present: boolean;
  parseable: boolean;
  sha256: string | null;
  bytes: number;
  updatedAt: string | null;
  ruleCount: number;
  securityAllowlistCount: number;
}

export interface AlertConfigSyncReport {
  mode: AlertConfigSyncMode;
  dryRun: boolean;
  filePath: string;
  pgEnabled: boolean;
  authoritativeSource: AlertConfigSource;
  parity: AlertConfigParity;
  pg: AlertConfigSideSummary;
  file: AlertConfigSideSummary;
  diffTopKeys: string[];
  diffRuleKeys: string[];
  applied: boolean;
  backupPath: string | null;
  note: string;
}

export interface AlertConfigSyncDeps {
  pgEnabled: () => boolean;
  readPg: () => Promise<string | null>;
  writePg: (text: string, updatedBy: string) => Promise<void>;
  readDisk: (filePath: string) => Promise<string | null>;
  writeDisk: (filePath: string, text: string) => Promise<string | null>;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function summarizeRawText(rawText: string | null): AlertConfigSideSummary {
  if (rawText === null) {
    return {
      present: false,
      parseable: false,
      sha256: null,
      bytes: 0,
      updatedAt: null,
      ruleCount: 0,
      securityAllowlistCount: 0,
    };
  }
  const state = alertConfigFileStateFromText(rawText);
  const parsed = state.parsed;
  const security =
    parsed && parsed.security && typeof parsed.security === 'object' && !Array.isArray(parsed.security)
      ? (parsed.security as Record<string, unknown>)
      : null;
  const sshCount = Array.isArray(security?.sshTrustedIps) ? security.sshTrustedIps.length : 0;
  const nginxCount = Array.isArray(security?.nginxTrustedIps) ? security.nginxTrustedIps.length : 0;
  return {
    present: true,
    parseable: state.parseable,
    sha256: sha256(rawText),
    bytes: Buffer.byteLength(rawText, 'utf8'),
    updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
    ruleCount: state.presentRuleKeys.length,
    securityAllowlistCount: sshCount + nginxCount,
  };
}

function validateRawConfig(rawText: string, label: string): void {
  const state = alertConfigFileStateFromText(rawText);
  if (!state.parseable || !state.parsed) {
    throw new Error(`${label} 不是合法的 JSON 对象，拒绝同步`);
  }
  normalizeStoredAlertConfig(sanitizeStoredAlertConfig(state.parsed));
}

function diffParsedConfigs(
  a: Record<string, unknown> | null,
  b: Record<string, unknown> | null,
): { diffTopKeys: string[]; diffRuleKeys: string[] } {
  if (!a || !b) return { diffTopKeys: [], diffRuleKeys: [] };
  const topKeys = new Set([...Object.keys(a), ...Object.keys(b)]);
  topKeys.delete('rules');
  const diffTopKeys = [...topKeys].filter((k) => !isDeepStrictEqual(a[k], b[k])).sort();
  const aRules =
    a.rules && typeof a.rules === 'object' && !Array.isArray(a.rules)
      ? (a.rules as Record<string, unknown>)
      : {};
  const bRules =
    b.rules && typeof b.rules === 'object' && !Array.isArray(b.rules)
      ? (b.rules as Record<string, unknown>)
      : {};
  const ruleKeys = new Set([...Object.keys(aRules), ...Object.keys(bRules)]);
  const diffRuleKeys = [...ruleKeys].filter((k) => !isDeepStrictEqual(aRules[k], bRules[k])).sort();
  return { diffTopKeys, diffRuleKeys };
}

async function defaultReadDisk(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
}

async function defaultWriteDisk(filePath: string, text: string): Promise<string | null> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  let backupPath: string | null = null;
  const existing = await defaultReadDisk(filePath);
  if (existing !== null) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.(\d{3})Z$/, '$1Z');
    backupPath = `${filePath}.bak-${stamp}`;
    await writeFile(backupPath, existing, { encoding: 'utf8', mode: 0o600 });
  }
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, text, { encoding: 'utf8', mode: 0o600 });
  await rename(temp, filePath);
  return backupPath;
}

export async function syncAlertConfig(
  options: { mode: AlertConfigSyncMode; dryRun?: boolean; filePath?: string },
  deps: AlertConfigSyncDeps = {
    pgEnabled: alertConfigPgStoreEnabled,
    readPg: readAlertConfigRawText,
    writePg: writeAlertConfigRawText,
    readDisk: defaultReadDisk,
    writeDisk: defaultWriteDisk,
  },
): Promise<AlertConfigSyncReport> {
  const filePath = options.filePath ?? alertConfigPath();
  const dryRun = Boolean(options.dryRun);
  const pgEnabled = deps.pgEnabled();
  const pgRaw = pgEnabled ? await deps.readPg() : null;
  const fileRaw = await deps.readDisk(filePath);

  const pgSummary = summarizeRawText(pgRaw);
  const fileSummary = summarizeRawText(fileRaw);
  const pgParsed = pgRaw !== null ? alertConfigFileStateFromText(pgRaw).parsed : null;
  const fileParsed = fileRaw !== null ? alertConfigFileStateFromText(fileRaw).parsed : null;
  const { diffTopKeys, diffRuleKeys } = diffParsedConfigs(pgParsed, fileParsed);

  const authoritativeSource: AlertConfigSource =
    pgEnabled && pgSummary.parseable ? 'postgres' : fileSummary.parseable ? 'file' : 'default';

  const parity: AlertConfigParity =
    pgRaw === null && fileRaw === null
      ? 'both_missing'
      : pgRaw !== null && fileRaw === null
        ? 'pg_only'
        : pgRaw === null && fileRaw !== null
          ? 'file_only'
          : pgSummary.sha256 === fileSummary.sha256 ||
              (pgSummary.parseable && fileSummary.parseable && !diffTopKeys.length && !diffRuleKeys.length)
            ? 'in_sync'
            : 'diverged';

  if (options.mode === 'status') {
    const note =
      authoritativeSource === 'postgres' && parity === 'diverged'
        ? 'PostgreSQL 与本机磁盘 JSON 已漂移，线上以 PostgreSQL 为准；可执行 --pg-to-file 回刷本机备份或 --file-to-pg 显式覆盖 PG。'
        : authoritativeSource === 'postgres'
          ? '线上当前以 PostgreSQL 为唯一读源，本机磁盘 JSON 仅作备份与最小 diff 基准。'
          : authoritativeSource === 'file'
            ? '当前以本机磁盘配置文件为读源（PG 未启用或尚无记录）。'
            : 'PG 与本机配置文件均不存在，当前使用内置默认值。';
    return {
      mode: 'status',
      dryRun,
      filePath,
      pgEnabled,
      authoritativeSource,
      parity,
      pg: pgSummary,
      file: fileSummary,
      diffTopKeys,
      diffRuleKeys,
      applied: false,
      backupPath: null,
      note,
    };
  }

  if (options.mode === 'file-to-pg') {
    if (!pgEnabled) throw new Error('PostgreSQL 配置存储未启用（需设置 RDK_CHAT_CREDITS_DB_URL 且未关闭 RDK_ALERT_CONFIG_PG=0）');
    if (fileRaw === null) throw new Error(`本机配置文件不存在：${filePath}`);
    validateRawConfig(fileRaw, '本机配置文件');
    const unchanged = parity === 'in_sync';
    if (!dryRun && !unchanged) {
      await deps.writePg(fileRaw, 'cli-sync-file-to-pg');
    }
    return {
      mode: 'file-to-pg',
      dryRun,
      filePath,
      pgEnabled,
      authoritativeSource: 'postgres',
      parity: !dryRun && !unchanged ? 'in_sync' : parity,
      pg: !dryRun && !unchanged ? fileSummary : pgSummary,
      file: fileSummary,
      diffTopKeys,
      diffRuleKeys,
      applied: !dryRun && !unchanged,
      backupPath: null,
      note: unchanged
        ? 'PG 与本机文件已一致，无需写入。'
        : dryRun
          ? 'dry-run：校验通过，未执行 PG 写入。'
          : '已校验并将本机配置文件同步写入 PostgreSQL。',
    };
  }

  // pg-to-file
  if (!pgEnabled) throw new Error('PostgreSQL 配置存储未启用，无法执行 --pg-to-file');
  if (pgRaw === null) throw new Error('PostgreSQL 中尚无告警配置记录');
  validateRawConfig(pgRaw, 'PostgreSQL 配置');
  const unchanged = parity === 'in_sync';
  let backupPath: string | null = null;
  if (!dryRun && !unchanged) {
    backupPath = await deps.writeDisk(filePath, pgRaw);
  }
  return {
    mode: 'pg-to-file',
    dryRun,
    filePath,
    pgEnabled,
    authoritativeSource: 'postgres',
    parity: !dryRun && !unchanged ? 'in_sync' : parity,
    pg: pgSummary,
    file: !dryRun && !unchanged ? pgSummary : fileSummary,
    diffTopKeys,
    diffRuleKeys,
    applied: !dryRun && !unchanged,
    backupPath,
    note: unchanged
      ? '本机文件与 PG 已一致，无需回刷。'
      : dryRun
        ? 'dry-run：PG 配置校验通过，未改写磁盘文件。'
        : '已将 PostgreSQL 真源安全回刷至本机 0600 配置文件（已自动留存备份）。',
  };
}

function parseArgs(argv: string[]): { mode: AlertConfigSyncMode; dryRun: boolean; filePath?: string } {
  let mode: AlertConfigSyncMode = 'status';
  let dryRun = false;
  let filePath: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--status') mode = 'status';
    else if (arg === '--file-to-pg') mode = 'file-to-pg';
    else if (arg === '--pg-to-file') mode = 'pg-to-file';
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--file' && argv[i + 1]) filePath = path.resolve(argv[++i]);
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: npm run ops:alert-config-sync -- [--status|--file-to-pg|--pg-to-file] [--dry-run] [--file <path>]',
      );
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return { mode, dryRun, filePath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  const report = await syncAlertConfig(options);
  console.log(JSON.stringify(report, null, 2));
}
