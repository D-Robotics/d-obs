/** Independent of the alert thresholds: traffic volume alone never authorizes a block. */
import {
  analyzeNginxSecurityAccessLog,
  compileIPv4Exclusions,
  isSecurityIPv4,
} from './security-alert-collectors.js';

export const keys = ['nginx-vuln-scan', 'nginx-cc-or-rate-limit'] as const;
export const ttlSeconds = 1800;
export const maxBlocks = 3;
export const minute = 60_000;
const recent = 5 * minute;
const reserved = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
];

export function exclusions(entries: string[]) {
  return compileIPv4Exclusions([...reserved, ...entries]);
}

export type Firewall = {
  list(): Map<string, number>;
  add(ip: string): void;
  remove(ip: string): void;
};

export type Evidence = {
  ip: string;
  latest: number;
  hits: number;
  denied: number;
  paths: number;
  probes: number;
};

// Ownership must be attested independently of traffic. Never infer it from
// missing successes, session headers or a preponderance of failed requests.
export type Dedicated = (ip: string, remainingSeconds: number) => boolean;
export function dedicatedSources(input: unknown, clock = Date.now): Dedicated {
  const leases = new Map<string, { verifiedAt: number; expiresAt: number }>();
  const invalid = () => false;
  if (!Array.isArray(input)) return invalid;
  for (const lease of input) {
    if (!lease || !isSecurityIPv4(lease.ip) || leases.has(lease.ip)) return invalid;
    const { ip, verifiedAt, expiresAt } = lease;
    if (
      !Number.isSafeInteger(verifiedAt) ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= verifiedAt ||
      expiresAt - verifiedAt > 1440 * minute
    )
      return invalid;
    leases.set(ip, { verifiedAt, expiresAt });
  }
  return (ip, remainingSeconds) => {
    const lease = leases.get(ip);
    const now = clock();
    return !!lease && lease.verifiedAt <= now && lease.expiresAt > now + remainingSeconds * 1000;
  };
}

const families = [
  /^\/(?:cgi-bin|boaform|hnap1)(?:\/|$)/i,
  /^\/(?:wp-login\.php|wp-admin|wp-content|xmlrpc\.php)(?:\/|$)/i,
  /^\/(?:actuator|solr\/admin|phpmyadmin|adminer\.php)(?:\/|$)/i,
  /^\/(?:\.git|\.env|\.svn|\.htaccess|\.htpasswd)(?:\/|$)/i,
  /^\/(?:vendor\/phpunit|eval-stdin\.php|shell\.php)(?:\/|$)/i,
];

// Only the socket address in column 1. Never trust arbitrary XFF, UA, query or referrer.
export function parseAccess(line: string) {
  const m =
    /^(\d{1,3}(?:\.\d{1,3}){3}) \S+ \S+ \[(\d\d\/[a-z]{3}\/\d{4}):(\d\d:\d\d:\d\d [+-]\d{4})\] "([A-Z]+) (\/[^ "\r\n]*) HTTP\/[\d.]+" (\d{3}) /i.exec(
      line,
    );
  if (!m || !isSecurityIPv4(m[1])) return;
  const at = Date.parse(m[2].replaceAll('/', ' ') + ' ' + m[3]);
  if (!Number.isFinite(at)) return;
  return { ip: m[1], at, method: m[4], path: m[5].split('?', 1)[0], status: Number(m[6]) };
}

export function findBursts(log: string, now: number, skip: (ip: string) => boolean): Evidence[] {
  const sources = new Map<string, string[]>();
  for (const line of log.split('\n')) {
    const r = parseAccess(line);
    if (!r || r.at > now || r.at < now - recent || skip(r.ip)) continue;
    const bucket = sources.get(r.ip) ?? [];
    bucket.push(line);
    sources.set(r.ip, bucket);
  }
  const result: Evidence[] = [];
  for (const [ip, lines] of sources) {
    if (lines.length < 600) continue;
    const paths = new Set<string>();
    let denied = 0;
    let latest = 0;
    for (const line of lines) {
      const r = parseAccess(line)!;
      if (![400, 401, 403, 404, 405].includes(r.status)) continue;
      denied++;
      paths.add(r.path.toLowerCase());
      latest = Math.max(latest, r.at);
    }
    if (denied < 500 || denied < 0.6 * lines.length || paths.size < 100) continue;
    const distinct = [...paths];
    if (families.filter((pattern) => distinct.some((p) => pattern.test(p))).length < 3) continue;
    const scan = analyzeNginxSecurityAccessLog(lines.join('\n'), {
      nowMs: now,
      authWindowMinutes: 5,
      vulnWindowMinutes: 5,
      ccWindowMinutes: 5,
    });
    const hits = scan.ccOrRateLimit.topIp?.count ?? 0;
    const probes = scan.vulnScan.total;
    if (hits >= 600 && probes >= 15) result.push({ ip, latest, hits, denied, paths: paths.size, probes });
  }
  return result;
}

// A successful landing is evidence too. Login challenges and redirects
// may precede the first successful request from a shared gateway.
export function sharedSource(history: string, ip: string, now: number) {
  for (const line of history.split('\n')) {
    if (!line.startsWith(ip + ' ')) continue;
    const r = parseAccess(line);
    if (!r) return true;
    if (r.at < now - 1440 * minute) continue;
    if (
      r.at > now ||
      (r.status >= 200 && r.status < 300) ||
      // Permanent protocol upgrades (308) also occur on arbitrary failed probes.
      // Authentication paths below veto enforcement regardless of response code.
      [101, 300, 301, 302, 303, 304, 305, 307, 401].includes(r.status) ||
      /(?:^|\/)(?:auth|login|sign-in|oauth2?|sso|session|callback)(?:\/|$)/i.test(r.path)
    )
      return true;
  }
  return false;
}

export interface Check {
  alert_key: string;
  checked_at: Date;
  active: boolean;
  enabled: boolean;
  unhealthy: boolean;
  failure_streak: number;
}

export function confirmedWindow(checks: Check[], now: number) {
  if (checks.length !== keys.length) return false;
  const at = checks[0].checked_at.getTime();
  return (
    at <= now &&
    at >= now - 95_000 &&
    keys.every((key) =>
      checks.some(
        (c) =>
          c.alert_key === key &&
          c.enabled &&
          c.active &&
          c.unhealthy &&
          c.failure_streak >= 2 &&
          c.checked_at.getTime() === at,
      ),
    )
  );
}
