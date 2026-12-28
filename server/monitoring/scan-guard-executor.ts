import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { maxBlocks, minute, ttlSeconds, type Evidence } from './scan-guard.js';

type Firewall = {
  list(): Map<string, number>;
  add(ip: string): void;
  remove(ip: string): void;
};
const table = 'dobs_scan_guard';
const rule = [
  { match: { op: '!=', left: { meta: { key: 'iifname' } }, right: 'lo' } },
  {
    match: { op: '==', left: { payload: { protocol: 'tcp', field: 'dport' } }, right: { set: [80, 443] } },
  },
  { match: { op: 'in', left: { ct: { key: 'state' } }, right: 'new' } },
  { match: { op: '==', left: { payload: { protocol: 'ip', field: 'saddr' } }, right: '@temporary' } },
  { drop: null },
];

// Only ever change a single entry in a separately provisioned, bounded timeout set.
// Refuse to act on a missing, stale or differently scoped firewall rule.
export function nftFirewall(
  run = (args: string[]) =>
    execFileSync('/usr/sbin/nft', args, {
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 65536,
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
): Firewall {
  function mutate(op: 'create' | 'delete', ip: string) {
    if (!isIPv4(ip)) throw Error('address');
    run([
      op,
      'element',
      'ip',
      table,
      'temporary',
      '{',
      ip,
      ...(op === 'create' ? ['timeout', ttlSeconds + 's'] : []),
      '}',
    ]);
  }
  return {
    list() {
      const rows: Record<string, any>[] = JSON.parse(run(['-j', 'list', 'table', 'ip', table])).nftables;
      const sets = rows.filter((r) => r.set);
      const chains = rows.filter((r) => r.chain);
      const rules = rows.filter((r) => r.rule);
      const s = sets[0]?.set,
        c = chains[0]?.chain,
        r = rules[0]?.rule;
      if (
        sets.length !== 1 ||
        chains.length !== 1 ||
        rules.length !== 1 ||
        s.type !== 'ipv4_addr' ||
        s.name !== 'temporary' ||
        s.size !== maxBlocks ||
        s.timeout !== ttlSeconds ||
        !s.flags?.includes('timeout') ||
        c.hook !== 'input' ||
        c.name !== 'web_input' ||
        c.policy !== 'accept' ||
        c.type !== 'filter' ||
        c.prio !== -5 ||
        r.chain !== c.name ||
        !isDeepStrictEqual(
          r.expr.filter((e: object) => !('counter' in e)),
          rule,
        )
      )
        throw Error('rule_drift');
      const active = new Map<string, number>();
      for (const { elem } of s.elem ?? []) {
        if (
          !isIPv4(elem.val) ||
          !Number.isInteger(elem.expires) ||
          elem.expires < 0 ||
          elem.expires > ttlSeconds
        )
          throw Error('invalid_ttl');
        active.set(elem.val, elem.expires);
      }
      return active;
    },
    add: (ip) => mutate('create', ip),
    remove: (ip) => mutate('delete', ip),
  };
}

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
  for (const ip of active.keys()) {
    if (!protectedIp(ip)) continue;
    fw.remove(ip);
    if (fw.list().has(ip)) throw Error('release_failed');
    const record = records.find((e) => e.ip === ip);
    if (record) {
      record.status = 'released';
      save(records);
      await audit(record.id, 'released');
    }
    active.delete(ip);
  }
  // A missing or inconsistent ledger must never cause a second ban.
  if ([...active.keys()].some((ip) => !records.some((e) => e.ip === ip))) throw Error('untracked_entry');
  // Do not expand enforcement while delivery of a previous action is uncertain.
  if (
    !records.some((e) => ['verified', 'prepared', 'undelivered'].includes(e.status)) &&
    candidate &&
    isIPv4(candidate.ip) &&
    !protectedIp(candidate.ip) &&
    !records.some((e) => e.ip === candidate.ip) &&
    !active.has(candidate.ip) &&
    active.size < maxBlocks &&
    records.filter((e) => e.created > now - 60 * minute).length < maxBlocks &&
    (await deps.canBlock())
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

export function validBot(url: string) {
  return /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]+$/.test(url);
}

export async function notifyFeishu(
  entry: Entry,
  remaining: number,
  bot: string,
  secret: string,
  post = fetch,
) {
  if (!validBot(bot)) return false;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const text = [
    '谛听安全告警 · 扫描来源已临时封禁',
    '事件 ' + entry.id,
    '来源 ' + entry.ip.split('.').slice(0, 3).join('.') + '.*，仅限制该单一地址的新建 Web 连接（80 / 443）',
    '近 5 分钟非静态请求 ' +
      entry.hits +
      ' 次，失败路径 ' +
      entry.paths +
      ' 种，扫描特征 ' +
      entry.probes +
      ' 次',
    '内核规则已回读，预计解除时间 ' + new Date(Date.now() + remaining * 1000).toISOString(),
    '如需提前解除，请运维按事件 ID 核查并加入信任名单。',
  ].join('\n');
  const body = JSON.stringify({
    msg_type: 'text',
    content: { text },
    ...(secret
      ? {
          timestamp,
          sign: createHmac('sha256', timestamp + '\n' + secret)
            .update('')
            .digest('base64'),
        }
      : {}),
  });
  const res = await post(bot, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) return false;
  const reply = (await res.json()) as { code?: number; StatusCode?: number };
  return (reply.code ?? reply.StatusCode) === 0 && (reply.StatusCode ?? 0) === 0;
}
