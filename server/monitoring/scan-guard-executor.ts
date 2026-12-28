import { randomUUID } from 'node:crypto';
import { isSecurityIPv4 } from './security-alert-collectors.js';
import { maxBlocks, minute, ttlSeconds, type Dedicated, type Evidence, type Firewall } from './scan-guard.js';

export { nftFirewall } from './alert-remediation-runner.js';
export { notifyFeishu, validBot } from './alert-notification-channels.js';

export type Entry = Evidence & {
  id: string;
  created: number;
  attempts: number;
  retryAt: number;
  status: 'prepared' | 'verified' | 'sent' | 'released' | 'expired' | 'undelivered';
};
export type Dependencies = {
  fw: Firewall;
  save: (entries: Entry[]) => void;
  protectedIp: (ip: string) => boolean;
  dedicated: Dedicated;
  canBlock: () => Promise<boolean>;
  notify: (entry: Entry, remaining: number) => Promise<boolean>;
  audit: (id: string, status: string) => Promise<void>;
};

// Single writer (systemd oneshot + flock). Persist intent before applying; a restart
// reconciles the actual kernel set and never re-adds an expired or manually removed IP.
export async function reconcile(
  entries: Entry[],
  candidate: Evidence | undefined,
  deps: Dependencies,
  now: number,
) {
  const { fw, save, audit } = deps;
  const records = entries.filter((e) => e.created > now - 1440 * minute);
  let active = fw.list();
  const protectedIp = deps.protectedIp;
  const tracked = (ip: string) =>
    records.find((e) => e.ip === ip && ['prepared', 'verified', 'sent'].includes(e.status));
  for (const [ip, remaining] of active) {
    if (!protectedIp(ip) && deps.dedicated?.(ip, remaining) === true) continue;
    // Never remove an untracked rule. The consistency check below stops new actions.
    const record = tracked(ip);
    if (!record) continue;
    fw.remove(ip);
    if (fw.list().has(ip)) throw Error('release_failed');
    record.status = 'released';
    save(records);
    await audit(record.id, 'released');
    active.delete(ip);
  }
  // A missing or inconsistent ledger must never cause a second ban.
  if ([...active.keys()].some((ip) => !tracked(ip))) throw Error('untracked_entry');
  // Do not expand enforcement while delivery of a previous action is uncertain.
  if (
    !records.some((e) => ['verified', 'prepared', 'undelivered'].includes(e.status)) &&
    candidate &&
    isSecurityIPv4(candidate.ip) &&
    !protectedIp(candidate.ip) &&
    !records.some((e) => e.ip === candidate.ip) &&
    !active.has(candidate.ip) &&
    active.size < maxBlocks &&
    records.filter((e) => e.created > now - 60 * minute).length < maxBlocks &&
    (await deps.canBlock()) &&
    deps.dedicated?.(candidate.ip, ttlSeconds) === true
  ) {
    const entry: Entry = {
      ...candidate,
      id: randomUUID(),
      created: now,
      attempts: 0,
      retryAt: now,
      status: 'prepared',
    };
    records.push(entry);
    save(records);
    fw.add(candidate.ip);
    active = fw.list();
    if ((active.get(candidate.ip) ?? 0) < ttlSeconds - 15) throw Error('block_not_verified');
  }
  for (const e of records) {
    if (e.status === 'released' || e.status === 'expired' || e.status === 'undelivered') continue;
    const remaining = active.get(e.ip);
    if (!remaining) {
      e.status = 'expired';
      save(records);
      await audit(e.id, 'expired');
      continue;
    }
    if (e.status === 'prepared') {
      e.status = 'verified';
      save(records);
      await audit(e.id, 'verified');
    }
    if (e.status !== 'verified' || now < e.retryAt || remaining < 30) continue;
    const live = fw.list().get(e.ip);
    if (!live || live < 30) continue;
    let ok = false;
    if (e.attempts < 3) {
      e.attempts++;
      e.retryAt = now + minute * 2 ** (e.attempts - 1);
      save(records);
      ok = await deps.notify(e, live).catch(() => false);
    }
    if (!ok && e.attempts >= 3) {
      fw.remove(e.ip);
      if (fw.list().has(e.ip)) throw Error('unnotified_release_failed');
    }
    e.status = ok ? 'sent' : e.attempts >= 3 ? 'undelivered' : 'verified';
    save(records);
    await audit(e.id, ok ? 'sent' : e.status === 'undelivered' ? 'undelivered' : 'retry');
  }
  save(records);
  return records;
}
