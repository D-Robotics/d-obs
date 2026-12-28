/** Dedicated, opt-in oneshot. Never called from the ordinary alert worker. */
import { createReadStream, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { isSecurityIPv4 } from './security-alert-collectors.js';
import { normalizeStoredAlertConfig } from './alert-config.js';
import { recordOpsEvent } from './ops-event-store.js';
import { sharedPool } from '../pg-shared-pool.js';
import {
  confirmedWindow,
  dedicatedSources,
  ttlSeconds,
  type Dedicated,
  exclusions,
  findBursts,
  keys,
  minute,
  parseAccess,
  sharedSource,
  type Check,
} from './scan-guard.js';
import {
  nftFirewall,
  notifyFeishu,
  reconcile,
  validBot,
  type Dependencies,
  type Entry,
} from './scan-guard-executor.js';

const ledger = '/var/lib/d-obs-scan-guard/state.json';
const localPolicy = '/etc/d-obs-scan-guard.json';

export async function observe(
  files: string[],
  at: number,
  now: number,
  skip: (ip: string) => boolean,
  dedicated: Dedicated = () => false,
) {
  const recent: string[] = [];
  let bytes = 0,
    earliest = Infinity;
  const protectedSources = new Set<string>();
  for (const file of files) {
    const info = statSync(file);
    if (!info.isFile() || info.size > 128 * 1024 * 1024) throw Error('log_not_bounded');
    const input = createReadStream(file);
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        const row = parseAccess(line);
        if (!row) {
          const ip = line.split(' ', 1)[0];
          if (isSecurityIPv4(ip)) protectedSources.add(ip);
          continue;
        }
        earliest = Math.min(earliest, row.at);
        if (row.at < now - 1440 * minute) continue;
        if (sharedSource(line, row.ip, now)) protectedSources.add(row.ip);
        if (row.at >= at - 6 * minute && row.at <= at && !skip(row.ip)) {
          bytes += line.length;
          if (bytes > 12 * 1024 * 1024) throw Error('window_overflow');
          recent.push(line);
        }
      }
    } finally {
      input.destroy();
    }
    if (statSync(file).ino !== info.ino) throw Error('rotated');
  }
  if (earliest > now - 1440 * minute) throw Error('history_incomplete');
  const log = recent.join('\n');
  const exempt = (ip: string) => protectedSources.has(ip) || skip(ip) || !dedicated(ip, 0);
  const previous = new Set(findBursts(log, at - minute, skip).map((r) => r.ip));
  const candidates = findBursts(log, at, skip).filter((r) => previous.has(r.ip));
  // A sudden fan-out could indicate a routing/logging change. Escalate via the
  // ordinary alerts only. No arbitrary first victim or mass denial.
  return {
    candidate:
      candidates.length === 1 && !exempt(candidates[0].ip) && dedicated(candidates[0].ip, ttlSeconds)
        ? candidates[0]
        : undefined,
    exempt,
  };
}

function loadEntries(): Entry[] {
  try {
    const file = statSync(ledger);
    if (file.uid !== 0 || file.mode & 0o077 || !file.isFile()) throw Error('ledger_permissions');
    const entries = JSON.parse(readFileSync(ledger, 'utf8'));
    if (!Array.isArray(entries)) throw Error('ledger_format');
    return entries;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

async function snapshot() {
  const url = process.env.RDK_CHAT_CREDITS_DB_URL;
  if (!url) throw Error('central_db_missing');
  const db = await sharedPool(url);
  const {
    rows: [row],
  } = await db.query(
    'select raw_text, exists(select 1 from public.studio_alert_maintenance_windows ' +
      "where starts_at<=now() and ends_at>now() and alert_key in ('','nginx-vuln-scan','nginx-cc-or-rate-limit')) paused " +
      'from public.studio_alert_config where singleton=true',
  );
  if (!row) throw Error('config_missing');
  const config = normalizeStoredAlertConfig(JSON.parse(String(row.raw_text)));
  const { rows } = await db.query(
    'select alert_key,enabled,active,unhealthy,checked_at,failure_streak ' +
      "from public.studio_alert_checks where alert_key in ('nginx-vuln-scan','nginx-cc-or-rate-limit')",
  );
  const file = statSync(localPolicy);
  if (file.uid !== 0 || file.mode & 0o022 || !file.isFile()) throw Error('policy_permissions');
  const policy = JSON.parse(readFileSync(localPolicy, 'utf8'));
  if (policy.directPeerVerified !== true || !Array.isArray(policy.neverBlock) || !policy.neverBlock.length)
    throw Error('missing_exemptions');
  const skip = exclusions([
    ...policy.neverBlock,
    ...config.security.nginxTrustedIps,
    ...config.security.sshTrustedIps,
    ...[process.env.RDK_ALERT_NGINX_TRUSTED_IPS, process.env.RDK_ALERT_SSH_TRUSTED_IPS].flatMap((s) =>
      (s ?? '').split(/[,\s]+/).filter(Boolean),
    ),
    ...Object.values(networkInterfaces()).flatMap((n) => n?.map((r) => r.address) ?? []),
  ]);
  const checks = rows as unknown as Check[];
  const n = config.notification;
  const ready = n.enabled && !n.shadowMode && n.channel === 'feishu' && validBot(n.feishuWebhookUrl);
  const armed =
    ready &&
    policy.enabled === true &&
    config.global.enabled &&
    !row.paused &&
    keys.every((k) => config.rules[k].enabled);
  const enabled = armed && confirmedWindow(checks, Date.now());
  return {
    armed,
    enabled,
    ready,
    skip,
    dedicated: dedicatedSources(policy.dedicatedSources),
    n,
    at: checks[0]?.checked_at.getTime(),
    revision: row.raw_text,
  };
}

const accessLogs = ['/var/log/nginx/access.log.1', '/var/log/nginx/access.log'];

export async function runGuard(
  entries: Entry[],
  io: Pick<Dependencies, 'fw' | 'save' | 'audit'>,
  readPolicy: typeof snapshot,
  files: string[],
  post?: Parameters<typeof notifyFeishu>[4],
) {
  let s: Awaited<ReturnType<typeof snapshot>>;
  let review: Awaited<ReturnType<typeof observe>>;
  try {
    s = await readPolicy();
    const now = Date.now();
    // Check for new evidence of sharing even after the alert has recovered.
    review =
      s.armed && (s.enabled || io.fw.list().size > 0)
        ? await observe(files, s.enabled ? s.at : now, now, s.skip, s.dedicated)
        : { exempt: () => true, candidate: undefined };
  } catch (error) {
    // Missing policy or incomplete history invalidates existing authorizations.
    // Preflight never enters this path. Only tracked temporary entries can be released.
    await reconcile(
      entries,
      undefined,
      {
        ...io,
        protectedIp: () => true,
        dedicated: () => false,
        canBlock: async () => false,
        notify: async () => false,
      },
      Date.now(),
    );
    throw error;
  }
  const candidate = s.enabled ? review.candidate : undefined;
  await reconcile(
    entries,
    candidate,
    {
      ...io,
      protectedIp: review.exempt,
      dedicated: s.dedicated,
      canBlock: async () => {
        const fresh = await readPolicy();
        return (
          !!candidate &&
          fresh.enabled &&
          !fresh.skip(candidate.ip) &&
          fresh.dedicated(candidate.ip, ttlSeconds) &&
          fresh.at === s.at &&
          fresh.revision === s.revision
        );
      },
      notify: async (e, remaining) =>
        s.ready && notifyFeishu(e, remaining, s.n.feishuWebhookUrl, s.n.feishuSignSecret, post),
    },
    Date.now(),
  );
}

export async function tick() {
  if (process.env.RDK_OBSERVABILITY_ENVIRONMENT !== 'production' || process.getuid?.() !== 0)
    throw Error('not_production_worker');
  const fw = nftFirewall();
  const entries = loadEntries();
  if (process.argv.includes('--preflight')) {
    const s = await snapshot();
    if (!s.armed || !s.ready) throw Error('not_ready');
    if (!s.at || s.at > Date.now() || Date.now() - s.at > 95000) throw Error('stale_checks');
    await observe(accessLogs, s.at, Date.now(), s.skip, s.dedicated);
    fw.list();
    return;
  }
  await runGuard(
    entries,
    {
      fw,
      save: (entries) => {
        writeFileSync(ledger + '.tmp', JSON.stringify(entries), { mode: 0o600, flush: true });
        renameSync(ledger + '.tmp', ledger);
      },
      audit: async (id, status) => {
        console.log('scan_guard', id, status);
        const error = status === 'undelivered' || status === 'retry';
        await recordOpsEvent({
          component: 'scan-guard',
          eventCode: 'scan_guard_' + status,
          outcome: error ? 'degraded' : 'ok',
          severityHint: error ? 'warning' : 'info',
          safeSummary: 'Web scan guard ' + status,
          metadata: { decisionId: id },
          fingerprintParts: [id, status],
        });
      },
    },
    snapshot,
    accessLogs,
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  tick()
    .then(() => process.exit(0))
    .catch(() => {
      console.error('scan_guard_check_failed');
      process.exit(1);
    });
}
