import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { confirmedWindow, exclusions, findBursts, keys, minute, sharedSource } from './scan-guard.js';
import {
  nftFirewall,
  notifyFeishu,
  reconcile,
  validBot,
  type Dependencies,
  type Entry,
} from './scan-guard-executor.js';
import { observe } from './scan-guard-worker.js';
import { DEFAULT_ALERT_CONFIG } from './alert-config.js';
import { requestRemediation, isRemediationPlaybookActionEnabled } from './alert-remediation.js';

const now = Date.parse('2026-02-01T10:05:00Z');
const ip = '11.22.33.44'; // log fixture only
const skip = exclusions([]);
const probes = ['/cgi-bin/', '/wp-login.php', '/actuator/health'];
const line = (path: string, status = 404, addr = ip, time = '01/Feb/2026:10:03:00', method = 'GET') =>
  [addr, '- - [' + time + ' +0000] "' + method, path, 'HTTP/1.1"', status, '1 "-" "-"'].join(' ');
const batch = (path: (i: number) => string, code = 404) =>
  Array.from({ length: 810 }, (_, i) => line(path(i), code)).join('\n');
const sample = batch((i) => (i < 24 ? probes[i % 3] : '/bad/' + i));
const [hit] = findBursts(sample, now, skip);
const hook = 'https://open.feishu.cn/open-apis/bot/v2/hook/test-only';
function harness() {
  const active = new Map<string, number>();
  const events: string[] = [];
  const sent: Entry[] = [];
  let saved: Entry[] = [];
  const deps: Dependencies = {
    fw: {
      list: () => new Map(active),
      add: (a) => {
        active.set(a, 1799);
      },
      remove: (a) => {
        active.delete(a);
      },
    },
    canBlock: async () => true,
    protectedIp: skip,
    notify: async (e) => {
      sent.push({ ...e });
      return true;
    },
    save: (rows) => {
      saved = structuredClone(rows);
    },
    audit: async (_, s) => {
      events.push(s);
    },
  };
  return { active, events, sent, deps, read: () => saved };
}

test('policy must not be armed by the automatic remediation path', async () => {
  assert.equal(
    isRemediationPlaybookActionEnabled('start-scan-guard'),
    process.env.DOBS_SCAN_GUARD_INSTALLED === '1',
  );
  const out = await requestRemediation(DEFAULT_ALERT_CONFIG, 'start-scan-guard', 'auto', 'alert-worker');
  assert.equal(out.accepted, false);
  assert.equal(out.reason, 'action_approval_required');
});

test('scanner requires distinct failed paths, multiple families and failures from one source', () => {
  assert.equal(hit.ip, ip);
  assert.equal(hit.probes, 24);
  for (const raw of [
    batch((i) => '/api/page/' + i, 200),
    batch((i) => '/api/retry?i=' + i, 401),
    batch((i) => '/cgi-bin/' + i),
    batch((i) => probes[i % 3]),
    batch((i) => '/err/' + i, 500),
    sample
      .split('\n')
      .map((l, i) => (i % 2 ? l.replace(ip, '11.22.33.45') : l))
      .join('\n'),
  ]) {
    assert.deepEqual(findBursts(raw, now, skip), []);
  }
  assert.deepEqual(findBursts(sample, now + 6 * minute, skip), []);
  assert.deepEqual(findBursts(sample, now - 3 * minute, skip), []);
});
test('invalid trust list fails closed; proxy range, private, reserved and IPv6 bypass enforcement', () => {
  const trusted = exclusions(['11.22.33.0/24', '12.1.2.3']);
  for (const addr of [
    ip,
    '12.1.2.3',
    '127.0.0.1',
    '10.0.0.2',
    '100.70.1.3',
    '192.0.2.1',
    '::1',
    '::ffff:11.22.33.44',
    '1.1.1.1/2',
  ])
    assert(trusted(addr));
  assert.throws(() => exclusions(['11.22.0.0/33']));
  assert.deepEqual(findBursts(sample, now, trusted), []);
});
test('success veto protects NAT, app sessions, cached static and websocket users', () => {
  for (const row of [
    line('/api/me', 200),
    line('/stream', 101),
    line('/app.js', 304),
    line('/', 200, ip, '01/Feb/2026:07:00:00'),
    line('/index.html', 200, ip, undefined, 'POST'),
  ]) {
    assert(sharedSource(row, ip, now));
  }
  assert(!sharedSource(line('/index.html', 200), ip, now));
});
test('stale, mixed, disabled or unconfirmed d-obs checks cannot authorize blocking', () => {
  const checks = keys.map((alert_key) => ({
    alert_key,
    active: true,
    enabled: true,
    unhealthy: true,
    checked_at: new Date(now),
    failure_streak: 2,
  }));
  assert(confirmedWindow(checks, now));
  assert(!confirmedWindow(checks, now + 96000));
  for (const patch of [
    { enabled: false },
    { active: false },
    { unhealthy: false },
    { failure_streak: 1 },
    { checked_at: new Date(now - 1) },
  ]) {
    assert(!confirmedWindow([checks[0], { ...checks[1], ...patch }], now));
  }
  assert(!confirmedWindow([checks[0], checks[0]], now));
});
test('log rotation, missing history, late success and many-source veto', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-guard-'));
  try {
    const files = ['prior', 'current'].map((f) => join(dir, f));
    writeFileSync(files[1], sample);
    await assert.rejects(observe(files, now, now, skip));
    writeFileSync(files[0], '');
    await assert.rejects(observe(files, now, now, skip), /history_incomplete/);
    writeFileSync(files[0], line('/', 200, ip, '31/Jan/2026:09:00:00'));
    assert.equal((await observe(files, now, now, skip)).candidate?.ip, ip);
    for (const extra of [
      line('/session', 200, ip, '01/Feb/2026:10:05:10'),
      sample.replaceAll(ip, '11.22.33.45'),
    ]) {
      writeFileSync(files[1], sample + '\n' + extra);
      assert.equal((await observe(files, now, now + 15000, skip)).candidate, undefined);
    }
    writeFileSync(files[1], sample.replaceAll('10:03:00', '10:04:45'));
    assert.equal((await observe(files, now, now, skip)).candidate, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('only notify after kernel confirmation, deduplicate, no extension or immediate re-ban', async () => {
  const h = harness();
  await reconcile([], hit, h.deps, now);
  assert.deepEqual(h.events, ['verified', 'sent']);
  assert.equal(h.sent.length, 1);
  h.active.set(ip, 1600);
  await reconcile(h.read(), hit, h.deps, now + minute);
  assert.equal(h.active.get(ip), 1600);
  h.active.clear();
  await reconcile(h.read(), hit, h.deps, now + 31 * minute);
  assert.equal(h.sent.length, 1);
  assert.equal(h.active.size, 0);
  assert.equal(h.read()[0].status, 'expired');
});
test('failure to apply, log or verify a block never sends a success message', async () => {
  for (const mode of ['fail', 'skip', 'state', 'badTTL']) {
    const h = harness();
    if (mode === 'state')
      h.deps.save = () => {
        throw Error('disk');
      };
    else
      h.deps.fw.add = () => {
        if (mode === 'fail') throw Error('apply');
        if (mode === 'badTTL') h.active.set(ip, 2);
      };
    await assert.rejects(reconcile([], hit, h.deps, now));
    assert.equal(h.sent.length, 0);
  }
});
test('recovery after interruption, updated allowlist releases existing block', async () => {
  const h = harness();
  h.deps.fw.add = (a) => {
    h.active.set(a, 1798);
    throw Error('crash');
  };
  await assert.rejects(reconcile([], hit, h.deps, now));
  assert.equal(h.read()[0].status, 'prepared');
  await reconcile(h.read(), hit, h.deps, now + minute);
  assert.equal(h.sent.length, 1);
  h.deps.protectedIp = () => true;
  await reconcile(h.read(), hit, h.deps, now + 2 * minute);
  assert.equal(h.active.size, 0);
  assert.equal(h.read()[0].status, 'released');
});
test('three attempts with backoff then stop, and no ban when authority changes', async () => {
  const h = harness();
  h.deps.canBlock = async () => false;
  await reconcile([], hit, h.deps, now);
  assert(!h.active.size);
  h.deps.canBlock = async () => true;
  let calls = 0;
  h.deps.notify = async () => {
    calls++;
    throw Error('timeout');
  };
  for (const m of [0, 0.5, 1, 2, 3, 4, 5, 8]) await reconcile(h.read(), hit, h.deps, now + m * minute);
  assert.equal(h.active.size, 0);
  await reconcile(h.read(), { ...hit, ip: '11.22.33.45' }, h.deps, now + 9 * minute);
  assert.equal(h.active.size, 0);
  assert.equal(calls, 3);
  assert.equal(h.read()[0].status, 'undelivered');
});
test('cap scope to 3 per hour and reject unexpected firewall shape or untrusted argv', async () => {
  const h = harness();
  for (let i = 0; i < 5; i++)
    await reconcile(h.read(), { ...hit, ip: '11.22.33.' + (41 + i) }, h.deps, now + i * minute);
  assert.equal(h.active.size, 3);
  const fw = nftFirewall(() => JSON.stringify({ nftables: [] }));
  assert.throws(() => fw.list(), /rule_drift/);
  assert.throws(() => fw.add(ip + '/24'));
});
test('Feishu mock validates payload, business result and no redirect or raw IP', async () => {
  const h = harness();
  await reconcile([], hit, h.deps, now);
  for (const [code, status] of [
    [0, 200],
    [5, 200],
    [0, 503],
  ]) {
    const ok = await notifyFeishu(h.sent[0], 1700, hook, 'fixture', async (_, init) => {
      const text = String(init?.body);
      assert(!text.includes(ip));
      assert(text.includes(h.sent[0].id));
      assert(JSON.parse(text).sign);
      assert.equal(init?.redirect, 'error');
      return Response.json({ code }, { status });
    });
    assert.equal(ok, status === 200 && code === 0);
  }
  assert(!validBot(hook.replace('open.feishu.cn', 'open.feishu.cn.invalid')));
  assert(!(await notifyFeishu(h.sent[0], 1700, hook, '', async () => Response.json({}))));
});
test('retry recovers without extending the first block or sending a second success', async () => {
  const h = harness();
  let calls = 0;
  h.deps.notify = async () => ++calls === 2;
  await reconcile([], hit, h.deps, now);
  h.active.set(ip, 1720);
  await reconcile(h.read(), hit, h.deps, now + minute);
  await reconcile(h.read(), hit, h.deps, now + 2 * minute);
  assert.equal(calls, 2);
  assert.equal(h.active.get(ip), 1720);
  assert.deepEqual(h.events, ['verified', 'retry', 'sent']);
});

test('guard preserves trust boundaries and rejects malformed policy before enforcement', () => {
  const excluded = exclusions(['11.22.33.40/30', '2001:db8::1']);
  assert.equal(excluded('11.22.33.40'), true);
  assert.equal(excluded('11.22.33.43'), true);
  assert.equal(excluded('11.22.33.44'), false);
  assert.equal(excluded('::ffff:11.22.33.44'), true);
  assert.equal(excluded('100.127.255.255'), true);
  assert.equal(excluded('100.128.0.0'), false);
  for (const invalid of ['11.22.33.44/', '11.22.33.44/24/0', 'unknown']) {
    assert.throws(() => exclusions([invalid]), /invalid_trust_entry/);
  }
});

test('firewall adapter confines mutations to the single expiring web set', () => {
  const calls: string[][] = [];
  const fw = nftFirewall((args) => {
    calls.push(args);
    return '';
  });
  fw.add(ip);
  fw.remove(ip);
  assert.throws(() => fw.add('::1'), /address/);
  assert.throws(() => fw.remove(ip + '/24'), /address/);
  assert.deepEqual(calls, [
    ['create', 'element', 'ip', 'dobs_scan_guard', 'temporary', '{', ip, 'timeout', '1800s', '}'],
    ['delete', 'element', 'ip', 'dobs_scan_guard', 'temporary', '{', ip, '}'],
  ]);
});
