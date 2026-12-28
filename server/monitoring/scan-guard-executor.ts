import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { maxBlocks, ttlSeconds } from './scan-guard.js';
import type { Entry, Firewall } from './scan-guard-reconcile.js';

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
