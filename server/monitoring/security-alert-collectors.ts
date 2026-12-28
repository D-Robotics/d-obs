/**
 * 服务器安全与恶意流量预警采集器（P0）。
 *
 * 复用宿主机现有数据源（Nginx access.log、systemd ssh/sshd journal、node_exporter
 * Prometheus 指标与 AI run 中心库），不引入额外重型依赖，提供分层、低误报的攻击预警：
 *   1. 入口层：nginx-auth-abuse / nginx-cc-or-rate-limit / nginx-vuln-scan（单次读盘共享分析）
 *   2. 主机层：host-ssh-bruteforce / host-ssh-unexpected-login / host-tcp-syn-flood / host-network-egress-spike
 *   3. 资产层：llm-token-burst（短窗异常盗刷定位高耗账号）
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { BlockList, isIP, isIPv4 } from 'node:net';
import { promisify } from 'node:util';

import {
  ALERT_RULE_DEFINITIONS,
  type AlertConfig,
  type AlertRuleKey,
} from './alert-config.js';
import { sanitizeOpsSummary } from './ops-event-store.js';
import type { AlertObservation, AlertSeverity } from './studio-alert-state.js';

const execFileAsync = promisify(execFile);

export function isSecurityIPv4(ip: string): boolean {
  return isIPv4(ip);
}

// Unlike best-effort log collection, a malformed trust policy must abort enforcement.
export function compileIPv4Exclusions(entries: string[]) {
  const list = new BlockList();
  for (const raw of entries) {
    const [address, bits, ...rest] = raw.trim().split('/');
    const family = isIP(address);
    const n = bits === undefined ? (family === 4 ? 32 : 128) : Number(bits);
    if (!family || rest.length || (bits !== undefined && !/^\d{1,3}$/.test(bits))) {
      throw Error('invalid_trust_entry');
    }
    list.addSubnet(address, n, family === 4 ? 'ipv4' : 'ipv6');
  }
  return (ip: string) => !isIPv4(ip) || list.check(ip, 'ipv4');
}

export const HOST_TCP_SYN_FLOOD_PROMQL =
  'sum(increase(node_netstat_TcpExt_ListenOverflows[5m])) + sum(increase(node_netstat_TcpExt_ListenDrops[5m]))';

export const HOST_NETWORK_EGRESS_PROMQL =
  'sum(rate(node_network_transmit_bytes_total{device!~"lo|docker.*|veth.*|br-.*"}[5m])) / 1048576';

const DEFAULT_NGINX_ACCESS_LOG = '/var/log/nginx/access.log';
const DEFAULT_SSH_UNITS = ['ssh', 'sshd'] as const;
const NGINX_429_WARNING_THRESHOLD = 20;
const NGINX_429_CRITICAL_THRESHOLD = 80;

const NGINX_MONTHS = new Map(
  ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map(
    (name, index) => [name, index],
  ),
);

const STATIC_ASSET_PATH =
  /\.(?:js|mjs|css|map|png|jpg|jpeg|gif|svg|ico|webp|woff2?|ttf|eot|otf|avif)$/i;

// 桌面/Web 客户端会话过期后的被动轮询与遥测上报会产生常规 401/403，不代表鉴权爆破。
const PASSIVE_SESSION_POLLING_PATH =
  /^\/rdkstudio\/api\/(?:expert-center\/catalog|telemetry|analytics\/events|capabilities\/approval\/pending|moss\/mcp\/servers|moss\/runs\/active|moss\/projects\/workspace|agent\/config\/model-catalog|sso\/bootstrap)(?:$|\/)/i;

// 上游 LLM 网关 RPM/TPM 限流 429 已由 gateway-request-quality / ai-auth-or-quota 独立监控，
// 不应混入 Nginx 入口 L7 CC 限流击穿告警。
const UPSTREAM_LLM_GATEWAY_PATH =
  /^\/rdkstudio\/gateway\/(?:strict\/)?v1\/chat\/completions(?:$|\/)/i;

// Studio 桌面/Web 轻量本地桥心跳轮询（多端共 NAT 时单 IP 5 分钟可达 300~500 次），不计入 L7 CC 洪泛峰值。
const LIGHTWEIGHT_HEARTBEAT_PATH = /^\/rdkstudio\/api\/local-bridge\/status(?:$|\/)/i;

const VULN_SCAN_RULES: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  {
    label: '敏感文件探测',
    pattern:
      /(?:^|\/)(?:\.env(?:\.[a-z0-9_-]+)?|\.git|\.svn|\.htaccess|\.htpasswd|\.ds_store|wp-login\.php|wp-admin|wp-content|xmlrpc\.php|phpmyadmin|adminer(?:\.php)?|cgi-bin|actuator|boaform|hnap1|solr\/admin|vendor\/phpunit|eval-stdin\.php|config\.php|shell\.php)(?:[/?#]|$)/i,
  },
  {
    label: '路径穿越探测',
    pattern: /(?:\.\.\/|\.\.%2f|%2e%2e%2f|%2e%2e\/|\/etc\/passwd|\/etc\/shadow|\/proc\/self\/environ)/i,
  },
  {
    label: '注入/RCE探针',
    pattern:
      /(?:union(?:\s|%20|\+)+select\b|sleep\s*(?:\(|%28)\s*\d|benchmark\s*(?:\(|%28)|(?:\$\{|%24%7b)jndi:|(?:;|%3b|\||%7c)\s*(?:wget|curl|sh|bash|nc|python)\b|\/bin\/(?:sh|bash)\b|<script\b|%3cscript\b)/i,
  },
];

function ruleSeverity(config: AlertConfig, key: AlertRuleKey, value: number): AlertSeverity {
  return value >= config.rules[key].criticalThreshold ? 'critical' : 'warning';
}

function ruleObservation(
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

function disabledObservation(config: AlertConfig, key: AlertRuleKey): AlertObservation {
  const definition = ALERT_RULE_DEFINITIONS.find((item) => item.key === key);
  return ruleObservation(config, {
    key,
    title: definition?.title ?? key,
    severity: 'warning',
    unhealthy: false,
    summary: '规则已停用',
  });
}

function unknownObservation(config: AlertConfig, key: AlertRuleKey, summary: string): AlertObservation {
  const definition = ALERT_RULE_DEFINITIONS.find((item) => item.key === key);
  return ruleObservation(config, {
    key,
    title: definition?.title ?? key,
    severity: 'warning',
    unhealthy: false,
    unknown: true,
    summary,
  });
}

function normalizeIp(raw: string): string {
  const trimmed = raw.trim().replace(/^\[|\]$/g, '');
  if (!trimmed) return '';
  if (trimmed.toLowerCase().startsWith('::ffff:')) {
    const mapped = trimmed.slice(7);
    if (isIP(mapped) === 4) return mapped;
  }
  return isIP(trimmed) > 0 ? trimmed.toLowerCase() : '';
}

function isLoopbackIp(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('127.');
}

/** 构造 IP/CIDR 白名单匹配器；非法条目自动忽略，避免单条误填拖垮整轮巡检。 */
export function buildIpAllowlist(entries: readonly string[]): BlockList {
  const list = new BlockList();
  for (const raw of entries) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const slash = trimmed.indexOf('/');
    if (slash >= 0) {
      const addr = normalizeIp(trimmed.slice(0, slash));
      const prefix = Number(trimmed.slice(slash + 1));
      const family = isIP(addr);
      if (family === 4 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32) {
        try {
          list.addSubnet(addr, prefix, 'ipv4');
        } catch {
          // ignore invalid subnet
        }
      } else if (family === 6 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 128) {
        try {
          list.addSubnet(addr, prefix, 'ipv6');
        } catch {
          // ignore invalid subnet
        }
      }
      continue;
    }
    const addr = normalizeIp(trimmed);
    const family = isIP(addr);
    if (family === 4 || family === 6) {
      try {
        list.addAddress(addr, family === 4 ? 'ipv4' : 'ipv6');
      } catch {
        // ignore invalid address
      }
    }
  }
  return list;
}

export function isIpAllowed(rawIp: string, allowlist: BlockList, trustLoopback = true): boolean {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  if (trustLoopback && isLoopbackIp(ip)) return true;
  const family = isIP(ip);
  if (family !== 4 && family !== 6) return false;
  try {
    return allowlist.check(ip, family === 4 ? 'ipv4' : 'ipv6');
  } catch {
    return false;
  }
}

function mergeEnvIps(configured: readonly string[] | undefined, envVarName: string): string[] {
  const fromEnv = String(process.env[envVarName] ?? '')
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return [...new Set([...(configured ?? []), ...fromEnv])];
}

function parseNginxTimestamp(raw: string): number {
  const match =
    /(\d{1,2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})/.exec(raw);
  if (!match) return Number.NaN;
  const month = NGINX_MONTHS.get(match[2]!);
  if (month == null) return Number.NaN;
  const localUtc = Date.UTC(
    Number(match[3]),
    month,
    Number(match[1]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  );
  const offsetMs = (Number(match[8]) * 60 + Number(match[9])) * 60_000;
  return match[7] === '+' ? localUtc - offsetMs : localUtc + offsetMs;
}

function topEntry(counts: Map<string, number>): { key: string; count: number } | null {
  let topKey = '';
  let topCount = 0;
  for (const [key, count] of counts) {
    if (count > topCount) {
      topKey = key;
      topCount = count;
    }
  }
  return topCount > 0 ? { key: topKey, count: topCount } : null;
}

function increment(map: Map<string, number>, key: string): void {
  if (!key) return;
  map.set(key, (map.get(key) ?? 0) + 1);
}

function safePath(rawTarget: string): string {
  const noQuery = rawTarget.split('?')[0]?.split('#')[0] ?? rawTarget;
  return sanitizeOpsSummary(noQuery, 64) || '/';
}

function safeIdentifier(raw: string, max = 48): string {
  const cleaned = sanitizeOpsSummary(raw, max).replace(/[^a-zA-Z0-9._:@/-]/g, '');
  return cleaned || 'unknown';
}

function extractNginxClientIp(line: string): string {
  const tokens = line.trimStart().split(/\s+/, 3);
  for (const token of tokens.slice(0, 2)) {
    const ip = normalizeIp(token);
    if (ip) return ip;
  }
  return '';
}

export interface NginxSecurityAnalysis {
  authAbuse: {
    total: number;
    status401: number;
    status403: number;
    uniqueIps: number;
    topIp: { key: string; count: number } | null;
    topPath: { key: string; count: number } | null;
  };
  ccOrRateLimit: {
    rateLimited429: number;
    totalNonStatic: number;
    topIp: { key: string; count: number } | null;
    topIpPath: { key: string; count: number } | null;
    /** 未被白名单豁免的外部 IP 收到的非静态 5xx 响应数，已从 topIp 峰值中剔除。 */
    serverError5xx: number;
    top5xxIp: { key: string; count: number } | null;
  };
  vulnScan: {
    total: number;
    uniqueIps: number;
    topIp: { key: string; count: number } | null;
    topCategory: { key: string; count: number } | null;
    topPath: { key: string; count: number } | null;
  };
}

export interface NginxSecurityAnalyzeOptions {
  nowMs?: number;
  authWindowMinutes: number;
  ccWindowMinutes: number;
  vulnWindowMinutes: number;
  trustedIps?: readonly string[];
}

/**
 * 纯函数：单次遍历 Nginx access.log，同时产出鉴权爆破、CC/限流、漏洞扫描三类安全指标。
 */
export function analyzeNginxSecurityAccessLog(
  rawLog: string,
  options: NginxSecurityAnalyzeOptions,
): NginxSecurityAnalysis {
  const nowMs = options.nowMs ?? Date.now();
  const authCutoff = nowMs - Math.max(1, options.authWindowMinutes) * 60_000;
  const ccCutoff = nowMs - Math.max(1, options.ccWindowMinutes) * 60_000;
  const vulnCutoff = nowMs - Math.max(1, options.vulnWindowMinutes) * 60_000;
  const minCutoff = Math.min(authCutoff, ccCutoff, vulnCutoff);
  const trusted = buildIpAllowlist(options.trustedIps ?? []);

  let authTotal = 0;
  let status401 = 0;
  let status403 = 0;
  const authIpCounts = new Map<string, number>();
  const authPathCounts = new Map<string, number>();

  let rateLimited429 = 0;
  let totalNonStatic = 0;
  let serverError5xx = 0;
  const ccIpCounts = new Map<string, number>();
  const ccIp5xxCounts = new Map<string, number>();
  const ccIpPathCounts = new Map<string, Map<string, number>>();

  let vulnTotal = 0;
  const vulnIpCounts = new Map<string, number>();
  const vulnCategoryCounts = new Map<string, number>();
  const vulnPathCounts = new Map<string, number>();

  for (const line of rawLog.split(/\r?\n/)) {
    if (!line) continue;
    const tsMatch = /\[([^\]]+)\]/.exec(line);
    if (!tsMatch?.[1]) continue;
    const tsMs = parseNginxTimestamp(tsMatch[1]);
    if (!Number.isFinite(tsMs) || tsMs < minCutoff) continue;

    const statusMatch = /"\s+(\d{3})\s+/.exec(line);
    const status = statusMatch?.[1] ? Number(statusMatch[1]) : Number.NaN;
    if (!Number.isFinite(status)) continue;

    const reqLine = /"([^"]*)"/.exec(line)?.[1] ?? '';
    const rawTarget = reqLine.split(/\s+/)[1] ?? reqLine;
    const cleanPath = safePath(rawTarget);
    const ip = extractNginxClientIp(line);
    const isTrusted = Boolean(ip && isIpAllowed(ip, trusted, true));

    if (
      tsMs >= authCutoff &&
      (status === 401 || status === 403) &&
      !isTrusted &&
      !PASSIVE_SESSION_POLLING_PATH.test(cleanPath)
    ) {
      authTotal += 1;
      if (status === 401) status401 += 1;
      else status403 += 1;
      increment(authIpCounts, ip);
      increment(authPathCounts, cleanPath);
    }

    if (tsMs >= ccCutoff) {
      if (status === 429 && !isTrusted && !UPSTREAM_LLM_GATEWAY_PATH.test(cleanPath)) {
        rateLimited429 += 1;
      }
      if (!STATIC_ASSET_PATH.test(cleanPath) && !LIGHTWEIGHT_HEARTBEAT_PATH.test(cleanPath)) {
        totalNonStatic += 1;
        if (ip && !isTrusted) {
          // 服务端 5xx 引发的客户端重试（接口故障后按固定频率重试上报）不是 CC 攻击，不计入峰值；
          // 否则任一接口故障都会被归为安全事件。单 IP 5xx 过量时仍按攻击过载告警，见观测构造处。
          if (status >= 500) {
            serverError5xx += 1;
            increment(ccIp5xxCounts, ip);
          } else {
            increment(ccIpCounts, ip);
            let perIpPaths = ccIpPathCounts.get(ip);
            if (!perIpPaths) {
              perIpPaths = new Map();
              ccIpPathCounts.set(ip, perIpPaths);
            }
            increment(perIpPaths, cleanPath);
          }
        }
      }
    }

    if (tsMs >= vulnCutoff && rawTarget && !isTrusted) {
      for (const signature of VULN_SCAN_RULES) {
        if (signature.pattern.test(rawTarget)) {
          vulnTotal += 1;
          increment(vulnIpCounts, ip);
          increment(vulnCategoryCounts, signature.label);
          increment(vulnPathCounts, cleanPath);
          break;
        }
      }
    }
  }

  const ccTopIp = topEntry(ccIpCounts);
  const ccTopIpPath = ccTopIp ? topEntry(ccIpPathCounts.get(ccTopIp.key) ?? new Map()) : null;

  return {
    authAbuse: {
      total: authTotal,
      status401,
      status403,
      uniqueIps: authIpCounts.size,
      topIp: topEntry(authIpCounts),
      topPath: topEntry(authPathCounts),
    },
    ccOrRateLimit: {
      rateLimited429,
      totalNonStatic,
      topIp: ccTopIp,
      topIpPath: ccTopIpPath,
      serverError5xx,
      top5xxIp: topEntry(ccIp5xxCounts),
    },
    vulnScan: {
      total: vulnTotal,
      uniqueIps: vulnIpCounts.size,
      topIp: topEntry(vulnIpCounts),
      topCategory: topEntry(vulnCategoryCounts),
      topPath: topEntry(vulnPathCounts),
    },
  };
}

export async function collectNginxSecurityObservations(
  config: AlertConfig,
  deps?: {
    readAccessLogTail?: (accessPath: string) => Promise<string>;
    nowMs?: number;
  },
): Promise<AlertObservation[]> {
  const authRule = config.rules['nginx-auth-abuse'];
  const ccRule = config.rules['nginx-cc-or-rate-limit'];
  const vulnRule = config.rules['nginx-vuln-scan'];
  if (!authRule.enabled && !ccRule.enabled && !vulnRule.enabled) {
    return [
      disabledObservation(config, 'nginx-auth-abuse'),
      disabledObservation(config, 'nginx-cc-or-rate-limit'),
      disabledObservation(config, 'nginx-vuln-scan'),
    ];
  }

  const accessPath =
    String(process.env.RDK_ALERT_NGINX_ACCESS_LOG ?? '').trim() || DEFAULT_NGINX_ACCESS_LOG;
  let rawLog: string;
  try {
    if (deps?.readAccessLogTail) {
      rawLog = await deps.readAccessLogTail(accessPath);
    } else {
      const { stdout } = await execFileAsync('tail', ['-n', '10000', accessPath], {
        timeout: 8_000,
        maxBuffer: 16_000_000,
      });
      rawLog = String(stdout);
    }
  } catch (error) {
    const reason = `Nginx access.log 不可读，跳过安全巡检：${sanitizeOpsSummary(error, 180)}`;
    return [
      authRule.enabled
        ? unknownObservation(config, 'nginx-auth-abuse', reason)
        : disabledObservation(config, 'nginx-auth-abuse'),
      ccRule.enabled
        ? unknownObservation(config, 'nginx-cc-or-rate-limit', reason)
        : disabledObservation(config, 'nginx-cc-or-rate-limit'),
      vulnRule.enabled
        ? unknownObservation(config, 'nginx-vuln-scan', reason)
        : disabledObservation(config, 'nginx-vuln-scan'),
    ];
  }

  const trustedIps = mergeEnvIps(config.security?.nginxTrustedIps, 'RDK_ALERT_NGINX_TRUSTED_IPS');
  const analysis = analyzeNginxSecurityAccessLog(rawLog, {
    nowMs: deps?.nowMs,
    authWindowMinutes: authRule.windowMinutes,
    ccWindowMinutes: ccRule.windowMinutes,
    vulnWindowMinutes: vulnRule.windowMinutes,
    trustedIps,
  });

  const observations: AlertObservation[] = [];

  if (!authRule.enabled) {
    observations.push(disabledObservation(config, 'nginx-auth-abuse'));
  } else {
    const a = analysis.authAbuse;
    const topIpNote = a.topIp ? `，主要来源 ${a.topIp.key}（${a.topIp.count} 次）` : '';
    const topPathNote = a.topPath ? `，主要路径 ${a.topPath.key}（${a.topPath.count} 次）` : '';
    observations.push(
      ruleObservation(config, {
        key: 'nginx-auth-abuse',
        title: 'Nginx 鉴权爆破与越权探测',
        severity: ruleSeverity(config, 'nginx-auth-abuse', a.total),
        unhealthy: a.total >= authRule.threshold,
        summary: `${authRule.windowMinutes} 分钟内 401/403 共 ${a.total} 次（401 ${a.status401} 次、403 ${a.status403} 次，涉及 ${a.uniqueIps} 个 IP${topIpNote}${topPathNote}；阈值 ≥${authRule.threshold} / 严重 ≥${authRule.criticalThreshold}）`,
      }),
    );
  }

  if (!ccRule.enabled) {
    observations.push(disabledObservation(config, 'nginx-cc-or-rate-limit'));
  } else {
    const c = analysis.ccOrRateLimit;
    const peakCount = c.topIp?.count ?? 0;
    const hitRateLimitWarning = c.rateLimited429 >= NGINX_429_WARNING_THRESHOLD;
    const hitRateLimitCritical = c.rateLimited429 >= NGINX_429_CRITICAL_THRESHOLD;
    // 单 IP 被服务端拒绝的量已达严重阈值：可能是攻击把上游打过载，不能因剔除 5xx 而失去可见性。
    const hit5xxCritical = (c.top5xxIp?.count ?? 0) >= ccRule.criticalThreshold;
    const unhealthy = peakCount >= ccRule.threshold || hitRateLimitWarning || hit5xxCritical;
    const severity: AlertSeverity =
      peakCount >= ccRule.criticalThreshold || hitRateLimitCritical || hit5xxCritical
        ? 'critical'
        : 'warning';
    const topIpNote = c.topIp
      ? `单 IP 峰值 ${c.topIp.count} 次（来源 ${c.topIp.key}${c.topIpPath ? `，路径 ${c.topIpPath.key}` : ''}）`
      : c.top5xxIp
        ? '无服务端 5xx 之外的外部高频 IP'
        : '无外部高频 IP';
    const excluded5xxNote = c.top5xxIp
      ? `；已剔除服务端 5xx 响应 ${c.serverError5xx} 次（单来源最高 ${c.top5xxIp.key} ${c.top5xxIp.count} 次，${
          hit5xxCritical
            ? '已达单 IP 严重阈值，需判别是否为攻击导致过载'
            : '多为接口故障后的客户端重试，不计入 CC 峰值，由 Nginx 5xx 规则覆盖'
        }）`
      : '';
    observations.push(
      ruleObservation(config, {
        key: 'nginx-cc-or-rate-limit',
        title: 'Nginx CC 洪泛或限流击穿',
        severity,
        unhealthy,
        summary: `${ccRule.windowMinutes} 分钟内 ${topIpNote}，429 限流 ${c.rateLimited429} 次，非静态请求共 ${c.totalNonStatic} 次（单 IP 阈值 ≥${ccRule.threshold} / 严重 ≥${ccRule.criticalThreshold}；429 阈值 ≥${NGINX_429_WARNING_THRESHOLD} / 严重 ≥${NGINX_429_CRITICAL_THRESHOLD}）${excluded5xxNote}`,
      }),
    );
  }

  if (!vulnRule.enabled) {
    observations.push(disabledObservation(config, 'nginx-vuln-scan'));
  } else {
    const v = analysis.vulnScan;
    const topIpNote = v.topIp ? `，主要来源 ${v.topIp.key}（${v.topIp.count} 次）` : '';
    const topCatNote = v.topCategory ? `，类型 ${v.topCategory.key}` : '';
    const topPathNote = v.topPath ? `，路径 ${v.topPath.key}` : '';
    observations.push(
      ruleObservation(config, {
        key: 'nginx-vuln-scan',
        title: 'Nginx 漏洞探测与敏感路径扫描',
        severity: ruleSeverity(config, 'nginx-vuln-scan', v.total),
        unhealthy: v.total >= vulnRule.threshold,
        summary: `${vulnRule.windowMinutes} 分钟内命中漏洞/敏感路径探针 ${v.total} 次（涉及 ${v.uniqueIps} 个 IP${topIpNote}${topCatNote}${topPathNote}；阈值 ≥${vulnRule.threshold} / 严重 ≥${vulnRule.criticalThreshold}）`,
      }),
    );
  }

  return observations;
}

export interface SshLoginRecord {
  method: string;
  user: string;
  ip: string;
}

export interface SshSecurityAnalysis {
  bruteforce: {
    total: number;
    trustedFailedCount: number;
    uniqueIps: number;
    topIp: { key: string; count: number } | null;
    topUser: { key: string; count: number } | null;
  };
  unexpectedLogins: {
    total: number;
    trustedCount: number;
    records: SshLoginRecord[];
  };
}

export interface SshSecurityAnalyzeOptions {
  nowMs?: number;
  bruteforceWindowMinutes: number;
  loginWindowMinutes: number;
  trustedIps?: readonly string[];
}

function parseJournalIsoPrefix(line: string): number | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?)([+-]\d{2}:?\d{2}|Z)\s+/.exec(line);
  if (!match) return null;
  const tz = match[2] === 'Z' ? 'Z' : match[2]!.includes(':') ? match[2]! : `${match[2]!.slice(0, 3)}:${match[2]!.slice(3)}`;
  const ms = Date.parse(`${match[1]}${tz}`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 纯函数：解析 ssh/sshd journal（支持 `-o short-iso` 与 `-o cat` / syslog 行），
 * 产出 SSH 暴力破解统计与非白名单成功登录列表。
 */
export function analyzeSshAuthJournal(
  rawLog: string,
  options: SshSecurityAnalyzeOptions,
): SshSecurityAnalysis {
  const nowMs = options.nowMs ?? Date.now();
  const bruteCutoff = nowMs - Math.max(1, options.bruteforceWindowMinutes) * 60_000;
  const loginCutoff = nowMs - Math.max(1, options.loginWindowMinutes) * 60_000;
  const trusted = buildIpAllowlist(options.trustedIps ?? []);

  let bruteTotal = 0;
  let trustedFailedCount = 0;
  const bruteIpCounts = new Map<string, number>();
  const bruteUserCounts = new Map<string, number>();
  let lastInvalidPair = '';
  const recordBruteFailure = (ip: string, user = ''): void => {
    if (ip && isIpAllowed(ip, trusted, true)) {
      trustedFailedCount += 1;
      return;
    }
    bruteTotal += 1;
    increment(bruteIpCounts, ip);
    if (user) increment(bruteUserCounts, user);
  };

  const unexpectedRecords: SshLoginRecord[] = [];
  let trustedCount = 0;

  for (const line of rawLog.split(/\r?\n/)) {
    if (!line) continue;
    const lineTs = parseJournalIsoPrefix(line);
    const inBruteWindow = lineTs === null || lineTs >= bruteCutoff;
    const inLoginWindow = lineTs === null || lineTs >= loginCutoff;

    if (inLoginWindow) {
      const accepted =
        /\bAccepted\s+(password|publickey|keyboard-interactive(?:\/[^\s]+)?|gssapi-with-mic|hostbased|none)\s+for\s+(\S+)\s+from\s+([0-9a-fA-F:.]+)/.exec(
          line,
        );
      if (accepted) {
        const method = accepted[1]!;
        const user = safeIdentifier(accepted[2]!);
        const ip = normalizeIp(accepted[3]!);
        if (ip) {
          if (isIpAllowed(ip, trusted, true)) {
            trustedCount += 1;
          } else {
            unexpectedRecords.push({ method, user, ip });
          }
        }
        lastInvalidPair = '';
        continue;
      }
    }

    if (!inBruteWindow) continue;

    const failedAuth =
      /\bFailed\s+(?:password|publickey)\s+for\s+(invalid user\s+)?(\S+)\s+from\s+([0-9a-fA-F:.]+)/.exec(
        line,
      );
    if (failedAuth) {
      const isInvalid = Boolean(failedAuth[1]);
      const user = safeIdentifier(failedAuth[2]!);
      const ip = normalizeIp(failedAuth[3]!);
      const pair = `${user}@${ip}`;
      // OpenSSH 对非法账号密码登录常连续输出 "Invalid user X from IP" + "Failed password for invalid user X from IP"，
      // 去重紧邻同源同账号的配对记录，避免单次试探被放大 2 倍。
      if (isInvalid && pair === lastInvalidPair) {
        lastInvalidPair = '';
        continue;
      }
      lastInvalidPair = '';
      recordBruteFailure(ip, user);
      continue;
    }

    const invalidUser = /\bInvalid user\s+(\S+)\s+from\s+([0-9a-fA-F:.]+)/.exec(line);
    if (invalidUser) {
      const user = safeIdentifier(invalidUser[1]!);
      const ip = normalizeIp(invalidUser[2]!);
      lastInvalidPair = `${user}@${ip}`;
      recordBruteFailure(ip, user);
      continue;
    }

    const authAbort =
      /\b(?:Connection closed|Disconnected)\s+(?:by|from)\s+authenticating user\s+(\S+)\s+([0-9a-fA-F:.]+)/.exec(
        line,
      );
    if (authAbort) {
      const user = safeIdentifier(authAbort[1]!);
      const ip = normalizeIp(authAbort[2]!);
      lastInvalidPair = '';
      recordBruteFailure(ip, user);
      continue;
    }

    const maxAttempts =
      /\bmaximum authentication attempts exceeded for\s+(?:invalid user\s+)?(\S+)\s+from\s+([0-9a-fA-F:.]+)/i.exec(
        line,
      );
    if (maxAttempts) {
      const user = safeIdentifier(maxAttempts[1]!);
      const ip = normalizeIp(maxAttempts[2]!);
      lastInvalidPair = '';
      recordBruteFailure(ip, user);
      continue;
    }

    const pamFailure = /\bPAM\s+\d+\s+more authentication failures\b.*\brhost=([0-9a-fA-F:.]+)/.exec(line);
    if (pamFailure) {
      const ip = normalizeIp(pamFailure[1]!);
      lastInvalidPair = '';
      recordBruteFailure(ip);
      continue;
    }

    lastInvalidPair = '';
  }

  return {
    bruteforce: {
      total: bruteTotal,
      trustedFailedCount,
      uniqueIps: bruteIpCounts.size,
      topIp: topEntry(bruteIpCounts),
      topUser: topEntry(bruteUserCounts),
    },
    unexpectedLogins: {
      total: unexpectedRecords.length,
      trustedCount,
      records: unexpectedRecords,
    },
  };
}

function configuredSshUnits(): string[] {
  const configured = String(process.env.RDK_ALERT_SSH_UNITS ?? '')
    .split(',')
    .map((unit) => unit.trim())
    .filter((unit) => /^[a-zA-Z0-9_.@-]{1,64}$/.test(unit));
  return configured.length ? configured : [...DEFAULT_SSH_UNITS];
}

async function readDefaultSshJournal(windowMinutes: number): Promise<string> {
  const units = configuredSshUnits();
  const args = [
    ...units.flatMap((unit) => ['-u', unit]),
    '--since',
    `${Math.max(1, windowMinutes)} minutes ago`,
    '--no-pager',
    '-o',
    'short-iso',
  ];
  try {
    const { stdout } = await execFileAsync('journalctl', args, {
      timeout: 8_000,
      maxBuffer: 8_000_000,
    });
    return String(stdout);
  } catch (journalError) {
    const fallbackFile = String(process.env.RDK_ALERT_SSH_LOG_FILE ?? '').trim();
    if (!fallbackFile) throw journalError;
    return readFile(fallbackFile, 'utf8');
  }
}

export async function collectSshSecurityObservations(
  config: AlertConfig,
  deps?: {
    readSshJournal?: (windowMinutes: number) => Promise<string>;
    nowMs?: number;
  },
): Promise<AlertObservation[]> {
  const bruteRule = config.rules['host-ssh-bruteforce'];
  const loginRule = config.rules['host-ssh-unexpected-login'];
  if (!bruteRule.enabled && !loginRule.enabled) {
    return [
      disabledObservation(config, 'host-ssh-bruteforce'),
      disabledObservation(config, 'host-ssh-unexpected-login'),
    ];
  }

  const maxWindow = Math.max(
    bruteRule.enabled ? bruteRule.windowMinutes : 1,
    loginRule.enabled ? loginRule.windowMinutes : 1,
  );
  let rawLog: string;
  try {
    rawLog = deps?.readSshJournal
      ? await deps.readSshJournal(maxWindow)
      : await readDefaultSshJournal(maxWindow);
  } catch (error) {
    const reason = `SSH 日志不可读，跳过主机 SSH 安全巡检：${sanitizeOpsSummary(error, 180)}`;
    return [
      bruteRule.enabled
        ? unknownObservation(config, 'host-ssh-bruteforce', reason)
        : disabledObservation(config, 'host-ssh-bruteforce'),
      loginRule.enabled
        ? unknownObservation(config, 'host-ssh-unexpected-login', reason)
        : disabledObservation(config, 'host-ssh-unexpected-login'),
    ];
  }

  const trustedIps = mergeEnvIps(config.security?.sshTrustedIps, 'RDK_ALERT_SSH_TRUSTED_IPS');
  const analysis = analyzeSshAuthJournal(rawLog, {
    nowMs: deps?.nowMs,
    bruteforceWindowMinutes: bruteRule.windowMinutes,
    loginWindowMinutes: loginRule.windowMinutes,
    trustedIps,
  });

  const observations: AlertObservation[] = [];

  if (!bruteRule.enabled) {
    observations.push(disabledObservation(config, 'host-ssh-bruteforce'));
  } else {
    const b = analysis.bruteforce;
    const topIpNote = b.topIp ? `，主要来源 ${b.topIp.key}（${b.topIp.count} 次）` : '';
    const topUserNote = b.topUser ? `，高频试探账号 ${b.topUser.key}` : '';
    const trustedFailNote =
      b.trustedFailedCount > 0 ? `，已豁免白名单来源失败 ${b.trustedFailedCount} 次` : '';
    observations.push(
      ruleObservation(config, {
        key: 'host-ssh-bruteforce',
        title: '主机 SSH 暴力破解',
        severity: ruleSeverity(config, 'host-ssh-bruteforce', b.total),
        unhealthy: b.total >= bruteRule.threshold,
        summary: `${bruteRule.windowMinutes} 分钟内外部 SSH 认证失败 ${b.total} 次（涉及 ${b.uniqueIps} 个 IP${topIpNote}${topUserNote}${trustedFailNote}；阈值 ≥${bruteRule.threshold} / 严重 ≥${bruteRule.criticalThreshold}）`,
      }),
    );
  }

  if (!loginRule.enabled) {
    observations.push(disabledObservation(config, 'host-ssh-unexpected-login'));
  } else {
    const u = analysis.unexpectedLogins;
    const sampleText = u.records
      .slice(0, 3)
      .map(
        (rec) =>
          `${rec.user}@${rec.ip}（${rec.method}${rec.method === 'password' || rec.method === 'none' || rec.method.startsWith('keyboard-interactive') ? '·高危' : ''}）`,
      )
      .join('、');
    const allowlistHint =
      trustedIps.length === 0
        ? '；当前未配置 SSH 白名单 IP，任何非回环登录均会触发预警'
        : `；白名单内正常登录 ${u.trustedCount} 次`;
    observations.push(
      ruleObservation(config, {
        key: 'host-ssh-unexpected-login',
        title: '主机 SSH 非白名单登录',
        severity: ruleSeverity(config, 'host-ssh-unexpected-login', u.total),
        unhealthy: u.total >= loginRule.threshold,
        summary:
          u.total > 0
            ? `${loginRule.windowMinutes} 分钟内检测到 ${u.total} 次非白名单 SSH 成功登录：${sampleText}${u.total > 3 ? ` 等共 ${u.total} 次` : ''}${allowlistHint}`
            : `${loginRule.windowMinutes} 分钟内无非白名单 SSH 登录（白名单内正常登录 ${u.trustedCount} 次）`,
      }),
    );
  }

  return observations;
}

/** 主机 TCP 队列溢出 / SYN Flood 预警（node_exporter，经 Prometheus）。 */
export async function collectHostTcpSynFloodObservation(
  config: AlertConfig,
  queryProm: (query: string) => Promise<number | null>,
): Promise<AlertObservation> {
  const key = 'host-tcp-syn-flood' as const;
  const rule = config.rules[key];
  if (!rule.enabled) return disabledObservation(config, key);
  const raw = await queryProm(HOST_TCP_SYN_FLOOD_PROMQL);
  if (raw == null || !Number.isFinite(raw)) {
    return unknownObservation(
      config,
      key,
      'node_exporter TCP 队列指标不可用（Prometheus 未配置或目标离线）',
    );
  }
  const count = Math.max(0, Math.round(raw));
  return ruleObservation(config, {
    key,
    title: '主机 TCP 连接队列溢出',
    severity: ruleSeverity(config, key, count),
    unhealthy: count >= rule.threshold,
    summary: `最近 5 分钟 TCP ListenOverflows + ListenDrops 增量 ${count} 次（预警 ≥${rule.threshold} / 严重 ≥${rule.criticalThreshold}）`,
  });
}

/** 主机异常出站带宽激增预警（node_exporter 物理网卡，经 Prometheus）。 */
export async function collectHostNetworkEgressObservation(
  config: AlertConfig,
  queryProm: (query: string) => Promise<number | null>,
): Promise<AlertObservation> {
  const key = 'host-network-egress-spike' as const;
  const rule = config.rules[key];
  if (!rule.enabled) return disabledObservation(config, key);
  const raw = await queryProm(HOST_NETWORK_EGRESS_PROMQL);
  if (raw == null || !Number.isFinite(raw)) {
    return unknownObservation(
      config,
      key,
      'node_exporter 网络吞吐指标不可用（Prometheus 未配置或目标离线）',
    );
  }
  const mbps = Math.max(0, Math.round(raw * 100) / 100);
  return ruleObservation(config, {
    key,
    title: '主机异常出站带宽激增',
    severity: ruleSeverity(config, key, mbps),
    unhealthy: mbps >= rule.threshold,
    summary: `宿主机非容器网卡近 5 分钟出站速率 ${mbps} MB/s（预警 ≥${rule.threshold} MB/s / 严重 ≥${rule.criticalThreshold} MB/s）`,
  });
}

export interface LlmTokenBurstRow {
  token_total?: unknown;
  run_count?: unknown;
  top_account_id?: unknown;
  top_account_tokens?: unknown;
  top_account_runs?: unknown;
}

/** 短窗 LLM 盗刷预警观测构建（纯函数）。 */
export function buildLlmTokenBurstObservation(
  config: AlertConfig,
  row: LlmTokenBurstRow | undefined,
): AlertObservation {
  const key = 'llm-token-burst' as const;
  const rule = config.rules[key];
  if (!rule.enabled) return disabledObservation(config, key);
  const total = Math.max(0, Number(row?.token_total ?? 0) || 0);
  const runCount = Math.max(0, Number(row?.run_count ?? 0) || 0);
  const rawTopAccount = String(row?.top_account_id ?? '').trim();
  const topAccount = rawTopAccount ? safeIdentifier(rawTopAccount, 64) : '匿名账号';
  const topTokens = Math.max(0, Number(row?.top_account_tokens ?? 0) || 0);
  const topRuns = Math.max(0, Number(row?.top_account_runs ?? 0) || 0);
  const share = total > 0 && topTokens > 0 ? Math.min(100, Math.round((topTokens / total) * 100)) : 0;
  const topNote =
    topTokens > 0
      ? `；最高消耗账号 ${topAccount} 占 ${share}%（${topTokens.toLocaleString()} tokens / ${topRuns} run）`
      : '';
  return ruleObservation(config, {
    key,
    title: 'LLM 短窗异常盗刷预警',
    severity: ruleSeverity(config, key, total),
    unhealthy: total >= rule.threshold,
    summary: `${rule.windowMinutes} 分钟内 ${runCount} 个 run 共消耗 ${total.toLocaleString()} tokens（预警 ≥${rule.threshold.toLocaleString()}，严重 ≥${rule.criticalThreshold.toLocaleString()}）${topNote}`,
  });
}
