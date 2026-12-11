import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { secretKeyId } from '../secret-ring.js';
import type { StudioDeploymentEnvironment } from '../../shared/studio-observability.js';
import {
  inspectAdministratorEventLocator,
  inspectAdministratorRunLocator,
  issueEventLocator,
  issueRunLocator,
  issueScopeCursor,
  resolveObservabilityLocatorSecret,
  resolveObservabilityLocatorSecrets,
  runDisplayRef,
  scopedDisplayRef,
  verifyEventLocator,
  verifyRunLocator,
  verifyScopeCursor,
} from './run-locator.js';

/**
 * 固定向量：由引入密钥环之前的代码（主线 a7b8380）在相同夹具密钥与入参下产出，
 * 用于证明「未配置 _PREVIOUS 时行为逐字节不变」以及「旧格式四段令牌仍可校验」。
 * 夹具密钥只用于测试，不是任何环境的真实密钥。
 */
const FIXTURE = {
  current: 'f16-locator-fixture-secret-0001',
  previous: 'f16-locator-fixture-secret-0000',
  now: 1767225600000,
  refsUnderCurrent: {
    run: 'run-db05144d3f9da987',
    user: 'user-2465ec18e9bbfd17',
    session: 'session-cdfdb32b3df8fa41',
    device: 'device-76ee85f1911f676a',
  },
  legacyUnderCurrent: {
    run: 'v1.BGjv88nnrGcxP85G.z0NZ8qix1uSMFCbzdmCOpnEELNrQ-J8IQ1FohQR2H9dr5YTBTt-XRro6JgPhI14cIMDHn5B6Stng1FpO3tzZNOxKmfq-mQ_pAB_k5UvvyiWqM5KLGBFSPJdSyC0XjG2oRqyRTRvTgC5oj4WT2wKGxdZgL4nEO4THfCuF3_SAdwtkbwqcupibBFUDvMQXnixAGcarEh0FMBo.xsua9tQZzywlxvSTHGCICg',
    event: 'v1.IbDCoVuRbIgFVCQp.f0XGiT95jk_83Ruib0-fs_tIrO3KAZdjTM1847a7yvBczNy42JXR1dswOb8-q6MxRkOM4zFz4vn9Co_IAXmteolRCU5CCJdnqoL3VFyKhTHXWiV0VCgHgSGeRRy112cIX0fKrU-VNVMNOpOy59bHVuqmA3RJIHt6Ehd5Tr11PQKx4iHv_2dNUe8pxOmX_2L4nUG7DVgpImeo1Ki1AfJGc-nQkjw3ui-nSUAWzafSuUssJXY_PvbXF_M.5vpUI8R-Xcjgi-0woTYpfA',
    cursor: 'v1.GmL0DZen3DEJSFCt.k13usoATJuXQJtFce-c-E9uLq1u38x7NjHnWGxEfMMmateZ_DueXMBVh_CQ-glGrGer2UbyUKMJDTc9QfJP_dIrbteefN4YrjdpM5qWHqb9mRJUviP50Kn53LZ-up_O4_tZMPYpqwHSGvcFc8Nw-qwU6cAkIK6K93rfYMLndMfybvBnk8AaGg8KEoxBCb1ZH4W4_7ry6MNApG5K1i9hVB12lo77yt92FG0TAUluNxmEuTceJd0xASVUP_xwagLl-CyKIDULzqH8xD9Y3EddpmDWKBBRD7Mosd0L-xPdg9hctE32l552ihxM-daX8fRqtaUhQv52G92Fe-gLZscPDwMQX6l2EOPzpRPI.Q2Mqy15_8pEtfZ_WOJuz7A',
  },
  legacyUnderPrevious: {
    run: 'v1.nOYPsl-5s457Ls3t.mZda3XLlQht03gMFc8vZtlmlIloMBf01MBwa4Pw2mr8J1-6VuR9_ubh2mc0HvNIDrAwr2jt0yX2ZYb29kNGfzV0h1HRioglTfDFUwgjPn0a20cUL0Aqg1rK_FCSE-oLP_fU4LdFRtPr6mITAwK77NRPcD8mMM5C4WJYyNP0wvZLuYYVc_vXKKfaIdrma_Dc52cDgUvGbp3w.Dg47WCMc4I1-I0htx1B8-g',
    event: 'v1.bjFQWJ-6EDN8OljG.1JzyJYAXS8NN54i2gjrZctGENga93_aAFgLIV6h7guBy1PX7DgjkdrgPqDi8dv9ooknebsWJeyznsntUDu3WaBVV1q5bJO5jXCvrPCgehVbuIyMchaWEcgDaYj92ZFk1wI7gEf-AsR82HZgTpnlaLpQCarZuukSd6iMXF-4_yiWrWryV_MZH_oGdosa4LFPYjLF9hQV3xkpFSAydHohCS_VvW9FyrT8CFkwVZCn_NGt5vA7r6AmgFXg.abnv7puov2Hc86DYGeLl3g',
    cursor: 'v1.70qO0_HYj7787Xqm.5XaGHnQMCVm4xFL346ihKG95LXU_qhdAbBNGXvD3MYeeFj9KK9PX-wSXme-EZtzplQ3Qg_hcSsxi8VwloFChP-oqnZh3COhvz08x7AoSruvRYway5weSPL0BVlV7KHzZQBHiCsUG1_D3VUVZbRbHe4u9HmS2L2KmQ6MUulj7X9aBSmYAujy-nFh-rwdOUrEK3VWPQQVC2hv1Wt3QK13OH3jj2Hss1AbdjfGs5h8BLlHnhyp9JJap67YIzx14EoYhmDx09R_-WuiT7WDpYpPsZBZiAd-vbWg2R_nK1oEXpVGMwTNHhae0GpHbLIlVw4yg6-u-b_Sus5JSG3YgwuyWn0IMrRdjCTDvp4I.tGPj0L-iQbpoUc-LjM8weQ',
  },
} as const;

const ENV_KEYS = [
  'RDK_OBSERVABILITY_LOCATOR_SECRET',
  'RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS',
  'RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS_2',
  'RDK_CREDITS_ADMIN_TOKEN',
  'SSO_CLIENT_SECRET',
  'NODE_ENV',
] as const;
type EnvVars = Record<(typeof ENV_KEYS)[number], string | undefined>;
/** 进入本文件时的进程环境；每个用例结束后逐项还原。 */
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]])) as EnvVars;
const OWNER = { kind: 'owner', accountScopeId: 'acct-f16' } as const;
const EVENT_ID = '0f0e0d0c-0b0a-4908-8706-050403020100';
const NEW_TOKEN = /^v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function setEnv(vars: Partial<EnvVars>): void {
  for (const key of ENV_KEYS) {
    if (!(key in vars)) continue;
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

/** 切换到指定密钥配置后签发一套令牌（run / event / 范围游标）；环境保持在该配置，由用例自行切换。 */
function issueAll(vars: Partial<EnvVars>): { run: string | null; event: string | null; cursor: string | null } {
  setEnv(vars);
  return {
    run: issueRunLocator({ accountScopeId: 'acct-f16', environment: 'production', runId: 'run-f16', now: FIXTURE.now, ttlMs: 30 * 60_000 }),
    event: issueEventLocator({ accountScopeId: 'acct-f16', environment: 'production', eventId: EVENT_ID, now: FIXTURE.now, ttlMs: 30 * 60_000 }),
    cursor: issueScopeCursor({
      accountScopeId: 'acct-f16', environment: 'production', sortTime: FIXTURE.now - 5, tieBreaker: 'tie-f16',
      windowStart: FIXTURE.now - 60_000, windowEnd: FIXTURE.now, snapshotAt: FIXTURE.now, now: FIXTURE.now, ttlMs: 30 * 60_000,
    }),
  };
}

function verifyAll(tokens: { run: unknown; event: unknown; cursor: unknown }): {
  run: string | null;
  event: string | null;
  cursor: number | null;
} {
  const run = verifyRunLocator(tokens.run, OWNER, FIXTURE.now);
  const event = verifyEventLocator(tokens.event, OWNER, FIXTURE.now);
  const cursor = verifyScopeCursor(tokens.cursor, OWNER, 'production', FIXTURE.now);
  return { run: run?.runId ?? null, event: event?.eventId ?? null, cursor: cursor?.sortTime ?? null };
}

const VERIFIED = { run: 'run-f16', event: EVENT_ID, cursor: FIXTURE.now - 5 };
const REJECTED = { run: null, event: null, cursor: null };
/** 只配当前密钥（无旧密钥）：与引入密钥环之前的部署等价。 */
const CURRENT_ONLY: Partial<EnvVars> = {
  RDK_OBSERVABILITY_LOCATOR_SECRET: FIXTURE.current,
  RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS: undefined,
  RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS_2: undefined,
  RDK_CREDITS_ADMIN_TOKEN: undefined,
  SSO_CLIENT_SECRET: undefined,
  NODE_ENV: undefined,
};
/** 已轮换一次：当前密钥 + `_PREVIOUS`。 */
const ROTATED: Partial<EnvVars> = { ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS: FIXTURE.previous };

beforeEach(() => setEnv(CURRENT_ONLY));
afterEach(() => setEnv(originalEnv));

test('无 _PREVIOUS：HMAC 展示引用与引入密钥环之前的固定向量逐字节一致，环恰好一把', () => {
  assert.deepEqual(resolveObservabilityLocatorSecrets(), [FIXTURE.current]);
  assert.equal(resolveObservabilityLocatorSecret(), FIXTURE.current);
  assert.equal(runDisplayRef('acct-f16', 'production', 'run-f16'), FIXTURE.refsUnderCurrent.run);
  assert.equal(scopedDisplayRef('user', 'acct-f16', 'production', 'acct-f16'), FIXTURE.refsUnderCurrent.user);
  assert.equal(scopedDisplayRef('session', 'acct-f16', 'production', 'session-f16'), FIXTURE.refsUnderCurrent.session);
  assert.equal(scopedDisplayRef('device', 'acct-f16', 'staging', 'device-f16'), FIXTURE.refsUnderCurrent.device);
  assert.equal(scopedDisplayRef('device', 'acct-f16', 'not-an-environment' as StudioDeploymentEnvironment, 'device-f16'), null);
});

test('无 _PREVIOUS：固定向量里的旧格式四段令牌（v1.<iv>.<cipher>.<tag>）仍可校验', () => {
  assert.ok(Object.values(FIXTURE.legacyUnderCurrent).every((token) => token.split('.').length === 4));
  assert.deepEqual(verifyAll(FIXTURE.legacyUnderCurrent), VERIFIED);
});

test('新签发令牌带密钥标识 v1.<kid>.<iv>.<cipher>.<tag>，kid 为当前密钥标识；回落链语义不变', () => {
  const tokens = issueAll(CURRENT_ONLY);
  for (const token of Object.values(tokens)) {
    assert.ok(token);
    assert.match(token, NEW_TOKEN);
    assert.equal(token.split('.')[1], secretKeyId(FIXTURE.current));
  }
  assert.deepEqual(verifyAll(tokens), VERIFIED);

  // 回落链与改动前一致：专用变量 → 运营 token → SSO_CLIENT_SECRET（取第一个非空值），
  // 经回落链取到的密钥与直接写进专用变量的同一值逐字节等价。
  const ADMIN = 'f16-locator-fixture-admin-token';
  const SSO = 'f16-locator-fixture-sso-secret';
  const viaDedicated = issueAll({ ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET: ADMIN });
  const displayUnderAdmin = runDisplayRef('acct-f16', 'production', 'run-f16');
  const chained = issueAll({ ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET: '   ', RDK_CREDITS_ADMIN_TOKEN: ADMIN, SSO_CLIENT_SECRET: SSO });
  assert.equal(resolveObservabilityLocatorSecret(), ADMIN);
  assert.deepEqual(resolveObservabilityLocatorSecrets(), [ADMIN]);
  assert.equal(chained.run?.split('.')[1], secretKeyId(ADMIN));
  assert.equal(runDisplayRef('acct-f16', 'production', 'run-f16'), displayUnderAdmin);
  assert.deepEqual(verifyAll(chained), VERIFIED);
  assert.deepEqual(verifyAll(viaDedicated), VERIFIED);
  setEnv({ RDK_CREDITS_ADMIN_TOKEN: undefined });
  assert.equal(resolveObservabilityLocatorSecret(), SSO);
});

test('轮换：_PREVIOUS 设为旧密钥后，旧密钥下的令牌（旧格式与带标识格式）仍可校验，新令牌改用新密钥', () => {
  const underPrevious = issueAll({ ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET: FIXTURE.previous });
  assert.equal(underPrevious.run?.split('.')[1], secretKeyId(FIXTURE.previous));

  setEnv(ROTATED);
  assert.deepEqual(resolveObservabilityLocatorSecrets(), [FIXTURE.current, FIXTURE.previous]);
  assert.equal(resolveObservabilityLocatorSecret(), FIXTURE.current);
  // 轮换前签发的两种格式都还在宽限期内。
  assert.deepEqual(verifyAll(FIXTURE.legacyUnderPrevious), VERIFIED);
  assert.deepEqual(verifyAll(underPrevious), VERIFIED);
  // 管理员路径同样接受旧密钥下的令牌。
  assert.equal(inspectAdministratorRunLocator(FIXTURE.legacyUnderPrevious.run, FIXTURE.now)?.runId, 'run-f16');
  assert.equal(inspectAdministratorEventLocator(underPrevious.event, FIXTURE.now)?.eventId, EVENT_ID);

  // 新签发的令牌用新密钥：标识换成新密钥，且在只有旧密钥的环里校验失败。
  const fresh = issueAll(ROTATED);
  assert.equal(fresh.run?.split('.')[1], secretKeyId(FIXTURE.current));
  assert.deepEqual(verifyAll(fresh), VERIFIED);
  setEnv({ ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET: FIXTURE.previous });
  assert.deepEqual(verifyAll(fresh), REJECTED);
});

test('_PREVIOUS_2：更早一把旧密钥下的令牌在宽限期内仍可校验，移除后失效', () => {
  const oldest = 'f16-locator-fixture-secret-000minus1';
  const underOldest = issueAll({ ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET: oldest });
  setEnv({ ...ROTATED, RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS_2: ` ${oldest} ` });
  assert.deepEqual(resolveObservabilityLocatorSecrets(), [FIXTURE.current, FIXTURE.previous, oldest]);
  assert.deepEqual(verifyAll(underOldest), VERIFIED);
  assert.deepEqual(verifyAll(FIXTURE.legacyUnderPrevious), VERIFIED);
  setEnv({ RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS_2: undefined });
  assert.deepEqual(verifyAll(underOldest), REJECTED);
});

test('错误的 _PREVIOUS：旧令牌 fail closed；篡改、跨账号与过期一律拒绝', () => {
  const underPrevious = issueAll({ ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET: FIXTURE.previous });
  setEnv({ ...ROTATED, RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS: 'f16-locator-fixture-wrong-previous' });
  assert.deepEqual(resolveObservabilityLocatorSecrets(), [FIXTURE.current, 'f16-locator-fixture-wrong-previous']);
  assert.deepEqual(verifyAll(FIXTURE.legacyUnderPrevious), REJECTED);
  assert.deepEqual(verifyAll(underPrevious), REJECTED);
  assert.equal(inspectAdministratorRunLocator(FIXTURE.legacyUnderPrevious.run, FIXTURE.now), null);

  const fresh = issueAll(CURRENT_ONLY);
  assert.ok(fresh.run && fresh.event && fresh.cursor);
  const flipFirst = (value: string): string => `${value.startsWith('a') ? 'b' : 'a'}${value.slice(1)}`;
  const [, kid, iv, cipher, tag] = fresh.run.split('.');
  // 改标识不能把令牌挪到别的密钥上。
  assert.equal(verifyRunLocator(`v1.${secretKeyId(FIXTURE.previous)}.${iv}.${cipher}.${tag}`, OWNER, FIXTURE.now), null);
  assert.equal(verifyRunLocator(`v1.00000000.${iv}.${cipher}.${tag}`, OWNER, FIXTURE.now), null);
  assert.equal(verifyRunLocator(`v1.${kid}.${iv}.${flipFirst(cipher)}.${tag}`, OWNER, FIXTURE.now), null);
  assert.equal(verifyRunLocator(`v1.${kid}.${iv}.${cipher}.${flipFirst(tag)}`, OWNER, FIXTURE.now), null);
  assert.equal(verifyRunLocator(`${fresh.run}.extra`, OWNER, FIXTURE.now), null);
  // 跨账号与过期。
  assert.equal(verifyRunLocator(fresh.run, { kind: 'owner', accountScopeId: 'acct-other' }, FIXTURE.now), null);
  assert.equal(verifyRunLocator(fresh.run, { kind: 'administrator', selectedAccountScopeId: 'acct-other' }, FIXTURE.now), null);
  assert.equal(verifyRunLocator(fresh.run, OWNER, FIXTURE.now + 30 * 60_000), null);
  assert.equal(verifyEventLocator(fresh.event, OWNER, FIXTURE.now + 30 * 60_000), null);
  assert.equal(verifyScopeCursor(fresh.cursor, OWNER, 'staging', FIXTURE.now), null);
});

test('生产环境无可用材料：签发抛错、校验返回 null；单独配置 _PREVIOUS 或长度不足都不算配置', () => {
  setEnv({ ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET: undefined, NODE_ENV: 'production' });
  assert.throws(() => resolveObservabilityLocatorSecret(), /stable observability locator secret is not configured/);
  assert.throws(() => issueRunLocator({ accountScopeId: 'acct-f16', environment: 'production', runId: 'run-f16' }), /stable observability locator secret is not configured/);
  assert.equal(verifyRunLocator(FIXTURE.legacyUnderCurrent.run, OWNER, FIXTURE.now), null);
  setEnv({ RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS: FIXTURE.previous });
  assert.throws(() => resolveObservabilityLocatorSecret(), /stable observability locator secret is not configured/);
  setEnv({ RDK_OBSERVABILITY_LOCATOR_SECRET: 'too-short', RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS: undefined });
  assert.throws(() => resolveObservabilityLocatorSecret(), /stable observability locator secret is not configured/);
});

test('非生产无可用材料：回落进程内随机值且环内只有一把；短于 16 字符或重复的旧密钥被忽略', () => {
  setEnv({ ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET: undefined, RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS: FIXTURE.previous });
  const secrets = resolveObservabilityLocatorSecrets();
  assert.equal(secrets.length, 1);
  assert.equal(secrets[0], resolveObservabilityLocatorSecret());
  assert.deepEqual(verifyAll(FIXTURE.legacyUnderPrevious), REJECTED);
  setEnv({ ...ROTATED, RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS: 'short', RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS_2: FIXTURE.current });
  assert.deepEqual(resolveObservabilityLocatorSecrets(), [FIXTURE.current]);
});
