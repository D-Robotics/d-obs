import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import type { TelemetryPermission } from '../../shared/telemetry-data-governance.js';
import {
  auditReferenceCandidates,
  createContentFreeAuditEvent,
  TelemetryAuditGuard,
  type TelemetryAuditEvent,
} from './governance-audit.js';
import {
  issueGovernanceCursor,
  verifyGovernanceCursor,
  type TelemetryAccessDecision,
} from './governance-access-control.js';
import {
  isCentralTelemetryAuditConfigured,
  telemetryAuditReferenceSecrets,
} from './governance-postgres-audit-sink.js';

/**
 * 固定向量：由引入密钥环之前的代码（主线 a7b8380）在相同夹具密钥与入参下产出。
 * 夹具密钥只用于测试，不是任何环境的真实密钥。
 */
const AUDIT = {
  current: 'f16-audit-fixture-secret-0001',
  previous: 'f16-audit-fixture-secret-0000',
  input: {
    actorId: 'actor-f16',
    actorRole: 'account_owner',
    accountScopeId: 'acct-f16',
    action: 'read',
    targetType: 'run',
    targetIdentifier: 'run-f16',
    decision: 'allowed',
    purposeCode: 'ops_review',
    requestCorrelationId: 'corr-f16',
    result: 'authorized',
    occurredAt: 1767225600000,
  },
  refsUnderCurrent: {
    actorRef: 'ref_7ZEYG7fK-AIIJk_e-sOgGARLJRt_OCiBdPD4A8ZsTOs',
    accountScopeRef: 'ref_vACxL2sWgOkOFRakaYPyhWWNjcCZasy2-M8dZcXwBDg',
    targetRef: 'ref_FIYM1b5lQ9g2GzYxV-u-o8_11m_TjUJQxBT8XO_J0pk',
    requestCorrelationRef: 'ref_g9qWyX4OB9wst_Y3riX_54YJjRqs3EMllSfURr6L2eg',
  },
  refsUnderPrevious: {
    actorRef: 'ref_FtiDPPXSkFVvNKzq_TIALjdSmfehzZbk3Hgx_Topu0s',
    accountScopeRef: 'ref_whB5-KpThaIr0z_JNzWqvEI11Yk_Ew1H8Xb02_8Op-k',
    targetRef: 'ref_ZJnpl6IS0R0bUtIVBLb0S8EzO_AMRc4RQMg2f5i6C34',
    requestCorrelationRef: 'ref_wnBGEkMAebJLZTF2FumXcQ8nND0lFctBTpde0zhzaEI',
  },
} as const;
const CURSOR = {
  current: 'f16-governance-fixture-secret-0001',
  previous: 'f16-governance-fixture-secret-0000',
  now: 1767225600000,
  legacyUnderCurrent: 'v1.Fwmc1BdnXQ3FpPqa.TViGWI8NU4t0mNQLVdqhArAJm9Bxkovdet1yzq83IlQUnNAsVqs9s4ZMoBCqo8WStqPtGsweHqsaICWfAlrhXPEUeGvEqtvsZ9TQHSkS3bncyFhDTj7e4jXPtxbaW1fvf-nr6qMqFpajMzLvpoDbSgXf0LmbrIgSMhjnp9ct73GhpGALZN_S57WJ1J-5kj0XFmirLstDKPVcXAYefwj-RSL1m4rfnVK_dPeYvP7nl-BpuCoRAGF_diBGhsJ5fbNLUyBDRXd8UP0nmh8bACchkQjA-pGe6g.fEW0Xq6WnK005ouarQQ-3g',
  legacyUnderPrevious: 'v1.FkCiLgS96-_IPeuX.LEa1EfAMHTCHKGNgZYiNx2obK5kxfutUjjHbOXtUkcQHUlRWMpRLdgm1MKzv4U2rYxUcjncHioTVigUNB2SXg1gGA5e9zJDiKsOQY_w_Y9DipkkMpyiSCXewWh31_AUfpGpVbGuTE3hprtPeLf1TtKjxjdmN_H_9h3AjEjocC94dsCYiLcg8paRkPoatueZ-kq83l2hmNttupVuifNJs5vu_NW0U06VMvteQgPv8cTUWrcKEVwrp7ut0QJsqJ8MKHi5WhxXHMTqj-TaPp4WPmfIerGACGODn9Qs.LLra4rP6uzbMexyUM-4PHQ',
} as const;

const AUDIT_ENV_KEYS = [
  'RDK_TELEMETRY_AUDIT_REFERENCE_SECRET',
  'RDK_TELEMETRY_AUDIT_REFERENCE_SECRET_PREVIOUS',
  'RDK_TELEMETRY_AUDIT_REFERENCE_SECRET_PREVIOUS_2',
  'SSO_CLIENT_SECRET',
  'RDK_CHAT_CREDITS_DB_URL',
] as const;
const originalAuditEnv = Object.fromEntries(AUDIT_ENV_KEYS.map((key) => [key, process.env[key]]));

function setAuditEnv(vars: Record<string, string | undefined>): void {
  for (const key of AUDIT_ENV_KEYS) {
    if (!(key in vars)) continue;
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function refValues(event: TelemetryAuditEvent): Record<string, string> {
  return {
    actorRef: event.actorRef,
    accountScopeRef: event.accountScopeRef,
    targetRef: event.targetRef,
    requestCorrelationRef: event.requestCorrelationRef,
  };
}

async function appendWith(secrets: readonly string[]): Promise<TelemetryAuditEvent> {
  const appended: TelemetryAuditEvent[] = [];
  // 与 createCentralPostgresTelemetryAuditGuard 相同的装配：守卫拿到的永远是环的当前密钥。
  const guard = new TelemetryAuditGuard(
    { append: async (event) => void appended.push(event) },
    secrets[0],
  );
  await guard.append(AUDIT.input);
  return appended[0];
}

type RefKey = keyof typeof AUDIT.refsUnderCurrent;
/** 审计事件的四个引用域：域分隔符、原始标识与事件字段一一对应。 */
const REF_CASES: Array<[domain: string, value: string, key: RefKey]> = [
  ['actor', AUDIT.input.actorId, 'actorRef'],
  ['account-scope', AUDIT.input.accountScopeId, 'accountScopeRef'],
  ['run', AUDIT.input.targetIdentifier, 'targetRef'],
  ['request', AUDIT.input.requestCorrelationId, 'requestCorrelationRef'],
];

const AUDIT_DEFAULT: Record<string, string | undefined> = {
  RDK_TELEMETRY_AUDIT_REFERENCE_SECRET: AUDIT.current,
  RDK_TELEMETRY_AUDIT_REFERENCE_SECRET_PREVIOUS: undefined,
  RDK_TELEMETRY_AUDIT_REFERENCE_SECRET_PREVIOUS_2: undefined,
  SSO_CLIENT_SECRET: undefined,
  RDK_CHAT_CREDITS_DB_URL: 'postgresql://f16-fixture.invalid/unused',
};

beforeEach(() => setAuditEnv(AUDIT_DEFAULT));
afterEach(() => setAuditEnv(originalAuditEnv));

test('审计引用：无 _PREVIOUS 时写入方用当前密钥，四个引用与固定向量逐字节一致', async () => {
  assert.deepEqual(telemetryAuditReferenceSecrets(), [AUDIT.current]);
  assert.equal(isCentralTelemetryAuditConfigured(), true);
  const event = await appendWith(telemetryAuditReferenceSecrets());
  assert.deepEqual(refValues(event), AUDIT.refsUnderCurrent);
  assert.deepEqual(refValues(createContentFreeAuditEvent(AUDIT.input, AUDIT.current)), AUDIT.refsUnderCurrent);
  // 单一候选即固定向量本身。
  for (const [domain, value, key] of REF_CASES) {
    assert.deepEqual(auditReferenceCandidates([AUDIT.current], domain, value), [AUDIT.refsUnderCurrent[key]]);
  }
  // 回落链不变：专用变量空白时取 SSO_CLIENT_SECRET。
  setAuditEnv({ RDK_TELEMETRY_AUDIT_REFERENCE_SECRET: '   ', SSO_CLIENT_SECRET: AUDIT.current });
  assert.deepEqual(telemetryAuditReferenceSecrets(), [AUDIT.current]);
  assert.deepEqual(refValues(await appendWith(telemetryAuditReferenceSecrets())), AUDIT.refsUnderCurrent);
});

test('审计引用：轮换后新事件用新密钥，旧密钥下的引用仍在候选集内，可按引用匹配历史行', async () => {
  setAuditEnv({ RDK_TELEMETRY_AUDIT_REFERENCE_SECRET_PREVIOUS: AUDIT.previous });
  const secrets = telemetryAuditReferenceSecrets();
  assert.deepEqual(secrets, [AUDIT.current, AUDIT.previous]);
  const event = await appendWith(secrets);
  assert.deepEqual(refValues(event), AUDIT.refsUnderCurrent);
  // 轮换前落库的引用 = 旧密钥下的固定向量；按引用匹配时对环内每把密钥各算一个候选。
  assert.deepEqual(refValues(createContentFreeAuditEvent(AUDIT.input, AUDIT.previous)), AUDIT.refsUnderPrevious);
  for (const [domain, value, key] of REF_CASES) {
    assert.deepEqual(auditReferenceCandidates(secrets, domain, value), [AUDIT.refsUnderCurrent[key], AUDIT.refsUnderPrevious[key]]);
  }
  // 宽限期结束（移除 _PREVIOUS）后旧引用不再可由本进程推导；已落库的行本身不受影响。
  setAuditEnv({ RDK_TELEMETRY_AUDIT_REFERENCE_SECRET_PREVIOUS: undefined });
  for (const [domain, value, key] of REF_CASES) {
    assert.deepEqual(auditReferenceCandidates(telemetryAuditReferenceSecrets(), domain, value), [AUDIT.refsUnderCurrent[key]]);
  }
});

test('审计引用：错误的 _PREVIOUS 不会把旧引用纳入候选集；只配 _PREVIOUS 不算配置（fail closed）', async () => {
  setAuditEnv({ RDK_TELEMETRY_AUDIT_REFERENCE_SECRET_PREVIOUS: 'f16-audit-fixture-wrong-previous' });
  const secrets = telemetryAuditReferenceSecrets();
  assert.deepEqual(secrets, [AUDIT.current, 'f16-audit-fixture-wrong-previous']);
  assert.equal(auditReferenceCandidates(secrets, 'actor', AUDIT.input.actorId).includes(AUDIT.refsUnderPrevious.actorRef), false);
  assert.deepEqual(refValues(await appendWith(secrets)), AUDIT.refsUnderCurrent);
  // 重复值去重。
  setAuditEnv({ RDK_TELEMETRY_AUDIT_REFERENCE_SECRET_PREVIOUS: AUDIT.current, RDK_TELEMETRY_AUDIT_REFERENCE_SECRET_PREVIOUS_2: AUDIT.previous });
  assert.deepEqual(telemetryAuditReferenceSecrets(), [AUDIT.current, AUDIT.previous]);
  // 只配旧密钥：当前密钥为空，审计视为未配置。
  setAuditEnv({ RDK_TELEMETRY_AUDIT_REFERENCE_SECRET: undefined, RDK_TELEMETRY_AUDIT_REFERENCE_SECRET_PREVIOUS: AUDIT.previous, SSO_CLIENT_SECRET: undefined });
  assert.deepEqual(telemetryAuditReferenceSecrets(), []);
  assert.equal(isCentralTelemetryAuditConfigured(), false);
  // 不足 16 字符的当前密钥同样视为未配置。
  setAuditEnv({ RDK_TELEMETRY_AUDIT_REFERENCE_SECRET: 'short' });
  assert.equal(isCentralTelemetryAuditConfigured(), false);
});

const DECISION: Extract<TelemetryAccessDecision, { allowed: true }> = {
  allowed: true,
  accountScopeId: 'acct-f16',
  actorId: 'actor-f16',
  role: 'account_owner',
  permission: 'trace:read' as TelemetryPermission,
  authorizationRevision: 'rev-f16',
};

function issueCursor(secret: string, position = 'pos-f16'): string | null {
  return issueGovernanceCursor({ decision: DECISION, position, secret, now: CURSOR.now, ttlMs: 30 * 60_000 });
}

test('治理游标：无旧密钥时固定向量的旧格式四段游标仍可校验，新游标带密钥标识', () => {
  assert.equal(CURSOR.legacyUnderCurrent.split('.').length, 4);
  assert.deepEqual(verifyGovernanceCursor({ token: CURSOR.legacyUnderCurrent, decision: DECISION, secret: CURSOR.current, now: CURSOR.now }), { position: 'pos-f16' });
  const fresh = issueCursor(CURSOR.current);
  assert.ok(fresh);
  assert.match(fresh, /^v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(verifyGovernanceCursor({ token: fresh, decision: DECISION, secret: CURSOR.current, now: CURSOR.now }), { position: 'pos-f16' });
});

test('治理游标：轮换后旧密钥签发的游标（旧格式与带标识格式）在 previousSecrets 下可校验，新游标用新密钥', () => {
  const underPrevious = issueCursor(CURSOR.previous, 'pos-f16-previous');
  const rotated = { decision: DECISION, secret: CURSOR.current, previousSecrets: [CURSOR.previous], now: CURSOR.now };
  assert.deepEqual(verifyGovernanceCursor({ token: CURSOR.legacyUnderPrevious, ...rotated }), { position: 'pos-f16-old' });
  assert.deepEqual(verifyGovernanceCursor({ token: underPrevious, ...rotated }), { position: 'pos-f16-previous' });
  // 没有把旧密钥交给校验方时，旧游标 fail closed。
  assert.equal(verifyGovernanceCursor({ token: CURSOR.legacyUnderPrevious, decision: DECISION, secret: CURSOR.current, now: CURSOR.now }), null);
  // 新游标用新密钥：只给旧密钥时校验失败。
  const fresh = issueCursor(CURSOR.current);
  assert.equal(fresh?.split('.')[1] === underPrevious?.split('.')[1], false);
  assert.equal(verifyGovernanceCursor({ token: fresh, decision: DECISION, secret: CURSOR.previous, now: CURSOR.now }), null);
});

test('治理游标：错误的旧密钥、篡改与越权上下文一律 fail closed', () => {
  const flipFirst = (value: string): string => `${value.startsWith('a') ? 'b' : 'a'}${value.slice(1)}`;
  const wrong = { decision: DECISION, secret: CURSOR.current, previousSecrets: ['f16-governance-fixture-wrong-previous'], now: CURSOR.now };
  assert.equal(verifyGovernanceCursor({ token: CURSOR.legacyUnderPrevious, ...wrong }), null);
  const underPrevious = issueCursor(CURSOR.previous);
  assert.ok(underPrevious);
  assert.equal(verifyGovernanceCursor({ token: underPrevious, ...wrong }), null);
  const fresh = issueCursor(CURSOR.current);
  assert.ok(fresh);
  const [, kid, iv, cipher, tag] = fresh.split('.');
  assert.equal(verifyGovernanceCursor({ token: `v1.00000000.${iv}.${cipher}.${tag}`, ...wrong }), null);
  assert.equal(verifyGovernanceCursor({ token: `v1.${kid}.${iv}.${flipFirst(cipher)}.${tag}`, decision: DECISION, secret: CURSOR.current, now: CURSOR.now }), null);
  assert.equal(verifyGovernanceCursor({ token: `${fresh}.extra`, decision: DECISION, secret: CURSOR.current, now: CURSOR.now }), null);
  // 作用域 / 授权修订 / 权限 / 过期与密钥环无关，照旧拒绝。
  const ok = { decision: DECISION, secret: CURSOR.current, now: CURSOR.now };
  assert.equal(verifyGovernanceCursor({ token: fresh, ...ok, decision: { ...DECISION, accountScopeId: 'acct-other' } }), null);
  assert.equal(verifyGovernanceCursor({ token: fresh, ...ok, decision: { ...DECISION, authorizationRevision: 'rev-other' } }), null);
  assert.equal(verifyGovernanceCursor({ token: fresh, ...ok, decision: { ...DECISION, permission: 'telemetry.read' } }), null);
  assert.equal(verifyGovernanceCursor({ token: fresh, ...ok, now: CURSOR.now + 30 * 60_000 }), null);
  assert.equal(verifyGovernanceCursor({ token: fresh, ...ok, decision: { allowed: false, publicReason: 'not_found' } }), null);
});
