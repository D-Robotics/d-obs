import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  confirmedWindow,
  dedicatedSources,
  exclusions,
  findBursts,
  keys,
  minute,
  sharedSource,
} from './scan-guard.js';
import {
  nftFirewall,
  notifyFeishu,
  reconcile,
  validBot,
  type Dependencies,
  type Entry,
} from './scan-guard-executor.js';
import { observe, runGuard } from './scan-guard-worker.js';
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
    dedicated: () => true,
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
  assert(sharedSource(line('/index.html', 200), ip, now));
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
    await assert.rejects(observe(files, now, now, skip, () => true));
    writeFileSync(files[0], '');
    await assert.rejects(
      observe(files, now, now, skip, () => true),
      /history_incomplete/,
    );
    writeFileSync(files[0], line('/', 200, ip, '31/Jan/2026:09:00:00'));
    assert.equal((await observe(files, now, now, skip, () => true)).candidate?.ip, ip);
    for (const extra of [
      line('/session', 200, ip, '01/Feb/2026:10:05:10'),
      sample.replaceAll(ip, '11.22.33.45'),
    ]) {
      writeFileSync(files[1], sample + '\n' + extra);
      assert.equal((await observe(files, now, now + 15000, skip, () => true)).candidate, undefined);
    }
    writeFileSync(files[1], sample.replaceAll('10:03:00', '10:04:45'));
    assert.equal((await observe(files, now, now, skip, () => true)).candidate, undefined);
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

test('an unclassified source with two dense windows cannot be selected or enforced', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-guard-'));
  try {
    const file = join(dir, 'access');
    writeFileSync(file, line('/', 200, ip, '31/Jan/2026:09:00:00') + '\n' + sample);
    const result = await observe([file], now, now, skip);
    assert.equal(result.candidate, undefined);
    assert(result.exempt(ip));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('shared gateway evidence overrides a previous dedicated classification', () => {
  for (const row of [
    line('/', 200),
    line('/app/login', 302),
    line('/app/workspace', 401),
    line('/login', 308),
    line('/favicon.ico', 200),
  ]) {
    assert(sharedSource(row, ip, now), row);
  }
});

test('dedication is exact, short-lived, unambiguous and must outlast the whole ban', () => {
  const proof = { ip, verifiedAt: now - minute, expiresAt: now + 60 * minute };
  const verified = dedicatedSources([proof], () => now);
  assert(verified(ip, 1800));
  assert(!verified('11.22.33.45', 1800));
  for (const input of [
    undefined,
    null,
    {},
    [ip],
    [proof, proof],
    [{ ...proof, ip: ip + '/32' }],
    [{ ...proof, verifiedAt: now + 1 }],
    [{ ...proof, expiresAt: now + 1440 * minute }],
    [{ ...proof, expiresAt: now }],
    [{ ...proof, expiresAt: now + 30 * minute }],
    [{ ...proof, expiresAt: String(proof.expiresAt) }],
    [proof, null],
  ]) {
    assert(!dedicatedSources(input, () => now)(ip, 1800));
  }
});

test('a stale candidate cannot bypass a missing, revoked or shortened lease at enforcement', async () => {
  for (const revoke of ['missing', 'revoked', 'short']) {
    const h = harness();
    let valid = revoke !== 'missing';
    h.deps.dedicated = (_, seconds) => valid && (revoke !== 'short' || seconds < 1800);
    h.deps.canBlock = async () => {
      if (revoke === 'revoked') valid = false;
      return true;
    };
    await reconcile([], hit, h.deps, now);
    assert.equal(h.active.size, 0);
    assert.equal(h.sent.length, 0);
    assert.deepEqual(h.read(), []);
  }
});

test('withdraw a tracked ban on revocation or shared traffic, even when checks have recovered', async () => {
  for (const reason of ['ownership', 'shared', 'shortened']) {
    const h = harness();
    h.deps.notify = async () => false;
    await reconcile([], hit, h.deps, now);
    assert.equal(h.read()[0].status, 'verified');
    h.deps.canBlock = async () => false;
    h.deps.dedicated = (_, remaining) =>
      reason === 'shortened' ? remaining < 1200 : reason !== 'ownership';
    h.deps.protectedIp = () => reason === 'shared';
    await reconcile(h.read(), undefined, h.deps, now + minute);
    assert.equal(h.active.size, 0);
    assert.deepEqual(h.events, ['verified', 'retry', 'released']);
    assert.equal(h.read()[0].status, 'released');
  }
});

test('even an operator-classified address is vetoed by shared activity or a trusted range', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-guard-'));
  try {
    const file = join(dir, 'combined');
    const previous = line('/', 200, ip, '31/Jan/2026:09:00:00');
    const proof = dedicatedSources(
      [{ ip, verifiedAt: now - minute, expiresAt: now + 60 * minute }],
      () => now,
    );
    for (const extra of [
      line('/', 200),
      line('/index.html', 200),
      line('/app/login', 302),
      line('/app/task', 401),
      line('/oauth', 403),
      line('/session', 308),
      line('/app', 200, ip, '31/Jan/2026:10:05:00'),
      ip + ' invalid record',
    ]) {
      writeFileSync(file, [previous, sample, extra].join('\n'));
      const result = await observe([file], now, now, skip, proof);
      assert.equal(result.candidate, undefined, extra);
      assert(result.exempt(ip), extra);
    }
    writeFileSync(file, previous + '\n' + sample);
    assert.equal((await observe([file], now, now, exclusions([ip]), proof)).candidate, undefined);
    assert.equal((await observe([file], now, now, skip, proof)).candidate?.ip, ip);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('probe throttling preserves both alarms without counting 429 as proof for a ban', async () => {
  const { collectNginxSecurityObservations } = await import('./security-alert-collectors.js');
  const raw = batch((i) => probes[i % 3] + '?trial=' + i, 429);
  const observations = await collectNginxSecurityObservations(DEFAULT_ALERT_CONFIG, {
    nowMs: now,
    readAccessLogTail: async () => raw,
  });
  for (const key of keys) assert(observations.some((o) => o.key === key && o.unhealthy));
  assert.deepEqual(findBursts(raw, now, skip), []);
});

test('policy or log loss releases only tracked temporary entries and surfaces the error', async () => {
  for (const unavailable of ['policy', 'logs']) {
    const h = harness();
    const t = Date.now();
    await reconcile([], hit, h.deps, t);
    const read = async () => {
      if (unavailable === 'policy') throw Error('policy_unavailable');
      return {
        armed: true,
        enabled: false,
        ready: false,
        skip,
        dedicated: () => true,
        n: DEFAULT_ALERT_CONFIG.notification,
        at: t,
        revision: '',
      };
    };
    await assert.rejects(runGuard(h.read(), h.deps, read, []), /policy_unavailable|history_incomplete/);
    assert.equal(h.active.size, 0);
    assert.deepEqual(h.events, ['verified', 'sent', 'released']);
    h.active.set('11.22.33.45', 150);
    await assert.rejects(runGuard(h.read(), h.deps, read, []), /untracked_entry/);
    assert(h.active.has('11.22.33.45'));
  }
});

test('final policy reload prevents a stale decision after ownership is revoked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-guard-'));
  try {
    const file = join(dir, 'combined');
    const t = Date.now();
    const stamp = (time: number) => {
      const [_, day, month, year, clock] = new Date(time).toUTCString().split(' ');
      return day + '/' + month + '/' + year + ':' + clock;
    };
    writeFileSync(
      file,
      line('/', 200, ip, stamp(t - 26 * 60 * minute)) +
        '\n' +
        sample.replaceAll('01/Feb/2026:10:03:00', stamp(t - 2 * minute)),
    );
    const h = harness();
    let reads = 0;
    await runGuard(
      [],
      h.deps,
      async () => ({
        armed: true,
        enabled: true,
        ready: true,
        skip,
        dedicated: ++reads === 1 ? () => true : () => false,
        n: DEFAULT_ALERT_CONFIG.notification,
        at: t,
        revision: 'unchanged',
      }),
      [file],
      async () => {
        throw Error('unexpected_notification');
      },
    );
    assert.equal(reads, 2);
    assert.equal(h.active.size, 0);
    assert.deepEqual(h.events, []);
    assert.deepEqual(h.read(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
