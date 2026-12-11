import assert from 'node:assert/strict';
import { createDecipheriv, createHash, createHmac } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import type { Request } from 'express';
import {
  issueObservabilityEvidenceProof,
  verifyObservabilityEvidenceProof,
} from './observability-action-proof.js';
import {
  issueGrafanaGate,
  resolveGrafanaGateSecret,
  resolveGrafanaGateSecrets,
  verifyGrafanaGate,
} from './grafana-gate.js';
import {
  buildSyntheticProbeRequestHeaders,
  isTrustedSyntheticProbeRequest,
  syntheticProbeSigningConfigured,
} from './synthetic-probe-auth.js';
import { inspectPlatformMutation, proposePlatformMutation } from './platform-assistant-authorization.js';
import { configureObservabilityAccess, resetObservabilityAccessAdapter } from './observability-access-adapter.js';
import type { PlatformAssistantOperation } from '../observability/platform-assistant.js';

/**
 * 固定向量：由引入密钥环之前的代码（主线 a7b8380）在相同夹具密钥与入参下产出，
 * 用于证明「未配置 _PREVIOUS 时行为逐字节不变」。夹具密钥只用于测试，不是任何环境的真实密钥。
 */
const PROOF = {
  current: 'f16-locator-fixture-secret-0001',
  previous: 'f16-locator-fixture-secret-0000',
  now: 1767225600000,
  underCurrent: 'eyJ2IjoxLCJzY29wZURpZ2VzdHMiOlsiNjhmN2IwZTQ2Y2JhZjBlM2FjOGYxODQ0NmQ2MmViMTY5MTQ2N2RhNTk3OTFlYzkxZTgyOTM2NjE4MGZmMWZkMCJdLCJyZWZzIjpbImV2ZW50OmFiYyIsInRyYWNlOnJ1bi1mMTYiXSwiZW52aXJvbm1lbnQiOiJwcm9kdWN0aW9uIiwicnVuSWQiOm51bGwsImlzc3VlZEF0IjoxNzY3MjI1NjAwMDAwfQ.jcAnvKW2jAXfwwFMWGcbTia57Wx0HXjUNbx0jeD7mtw',
  underPrevious: 'eyJ2IjoxLCJzY29wZURpZ2VzdHMiOlsiNjhmN2IwZTQ2Y2JhZjBlM2FjOGYxODQ0NmQ2MmViMTY5MTQ2N2RhNTk3OTFlYzkxZTgyOTM2NjE4MGZmMWZkMCJdLCJyZWZzIjpbImV2ZW50OmFiYyIsInRyYWNlOnJ1bi1mMTYiXSwiZW52aXJvbm1lbnQiOiJwcm9kdWN0aW9uIiwicnVuSWQiOm51bGwsImlzc3VlZEF0IjoxNzY3MjI1NjAwMDAwfQ.05My0hr0jmFDF-KqPBE0VEw8Ui7UHHZVock0OqFmXws',
} as const;
const GATE = {
  current: 'f16-grafana-fixture-secret-0001',
  previous: 'f16-grafana-fixture-secret-0000',
  nowMs: 1700000000000,
  underCurrent: 'v1.1700000600.vXvYUQ2ctf1AMbxhdLGPmQ.uM0wORp_zEFzPtwLgtY_OBXv551PGi7pehdHS3ePpfc',
  underPrevious: 'v1.1700000600.bQXQOHSn5p_3r37zUnHHTA.RkByUNDLHhP4cl0YypfS5GZg0shVgkQGZ3VNV2RXbI8',
} as const;
const PROBE = {
  current: 'f16-probe-fixture-secret-0001',
  previous: 'f16-probe-fixture-secret-0000',
  now: 1700000000000,
  underCurrent: {
    'x-rdk-synthetic-probe-timestamp': '1700000000000',
    'x-rdk-synthetic-probe-signature': 'be41eaa7e34402042316188a9baf73274aabbacac5b157eef56bf36b4ca0c4cd',
  },
  underPrevious: {
    'x-rdk-synthetic-probe-timestamp': '1700000000000',
    'x-rdk-synthetic-probe-signature': '88ffe0697fd92ccb1b3fd726f70238de477ac2e0743a12affffb90f518054ebe',
  },
} as const;
const ASSISTANT = {
  current: 'f16-assistant-fixture-secret-0001',
  previous: 'f16-assistant-fixture-secret-0000',
  underCurrent: 'Gs7mYFANsYxR07x6rRrKxLEVzSCFFwFLCtGRGjvRKso-1mu9vcppkF0Fpu2XR3imWHQhCrYed5_0K7htqOc-RoBX7-2RjfgM7Ya49f-eYsaLWdC6yB9YU3wuaizjK21EEd0N3dzOYCycFF83J49m1IJY4rT09XZ_43BZy88mV97MKVzOKhUm9HNBACBvi41Do6jGh3nXKghJhHaTHPddU5vdH14UPOaHezd2AmAZbmoEOSv9ismqpJYooflb5z2f0bAxetPRg1onOsnIwxSj9kQ4casoy8jCaKrLqkdM87qoHemOOczEDaUeC1P7RzXuAjtT5-5N08eiPkrVOw1M0X3GA5OtYUQXNA',
  underPrevious: '8UExQTrjP-T7tzPk3gzOJWMCdvpzRuDCRUwyfyN2A2JgNHknvLbBzAS4ztVa2aYPOtIZPN69IgQfD0XPU2CCFOkwB_-g2ozd8PtTNmirvrl1a_88QdgWY_PSPi-sCk_l1CNNLeF7LMoXsHSMcFX_Rb7kzrCqm9CZFTMKe2lFNDMkhvWdfXuomFqvbQoqXwUqNdYQhxwwzA0l9jJSJpw49voLLwUFSeoklCQASzSmcjoSiZ7NYCTtvDxtifVKQJOjYqAMVOTb2Yg8f8OSzT6DvNLT3Iu7n6zfddFjQ9L0ra2ZhfLkaqlcLomZJ2U3dXtsoVn_FfelxNvHVkyME1AC3AU9XOE8O3huKA',
} as const;

const LOCATOR_ENV_KEYS = [
  'RDK_OBSERVABILITY_LOCATOR_SECRET',
  'RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS',
  'RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS_2',
  'RDK_CREDITS_ADMIN_TOKEN',
  'SSO_CLIENT_SECRET',
] as const;
type LocatorEnvVars = Record<(typeof LOCATOR_ENV_KEYS)[number], string | undefined>;
const originalEnv = Object.fromEntries(LOCATOR_ENV_KEYS.map((key) => [key, process.env[key]])) as LocatorEnvVars;

function setEnv(vars: Partial<LocatorEnvVars>): void {
  for (const key of LOCATOR_ENV_KEYS) {
    if (!(key in vars)) continue;
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

const CURRENT_ONLY: Partial<LocatorEnvVars> = {
  RDK_OBSERVABILITY_LOCATOR_SECRET: PROOF.current,
  RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS: undefined,
  RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS_2: undefined,
  RDK_CREDITS_ADMIN_TOKEN: undefined,
  SSO_CLIENT_SECRET: undefined,
};
const ROTATED: Partial<LocatorEnvVars> = { ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS: PROOF.previous };

beforeEach(() => setEnv(CURRENT_ONLY));
afterEach(() => {
  setEnv(originalEnv);
  setAssistantEnv(originalAssistantEnv);
  resetObservabilityAccessAdapter();
});

const PROOF_ISSUE = {
  accountScopeIds: ['acct-f16'],
  evidenceRefs: ['trace:run-f16', 'event:abc'],
  environment: 'production' as const,
  runId: null,
  now: PROOF.now,
};
const PROOF_VERIFY = { accountScopeId: 'acct-f16', evidenceRefs: ['trace:run-f16'], environment: 'production' as const, runId: null, now: PROOF.now };

test('证据证明：无 _PREVIOUS 时签发结果与固定向量逐字节一致，固定向量可校验', () => {
  assert.equal(issueObservabilityEvidenceProof(PROOF_ISSUE), PROOF.underCurrent);
  assert.equal(verifyObservabilityEvidenceProof(PROOF.underCurrent, PROOF_VERIFY), true);
  assert.equal(verifyObservabilityEvidenceProof(PROOF.underPrevious, PROOF_VERIFY), false);
  assert.equal(verifyObservabilityEvidenceProof(`${PROOF.underCurrent}x`, PROOF_VERIFY), false);
});

test('证据证明：轮换后旧密钥签发的证明在宽限期内可校验，新证明改用新密钥；错误的旧密钥 fail closed', () => {
  setEnv(ROTATED);
  assert.equal(verifyObservabilityEvidenceProof(PROOF.underPrevious, PROOF_VERIFY), true);
  assert.equal(verifyObservabilityEvidenceProof(PROOF.underCurrent, PROOF_VERIFY), true);
  // 证明是确定性的：轮换后新签发的证明与「当前密钥」固定向量逐字节一致，即改用了新密钥。
  assert.equal(issueObservabilityEvidenceProof(PROOF_ISSUE), PROOF.underCurrent);
  // 过期、越权范围与证据集之外的引用照旧拒绝。
  assert.equal(verifyObservabilityEvidenceProof(PROOF.underPrevious, { ...PROOF_VERIFY, now: PROOF.now + 10 * 60_000 + 1 }), false);
  assert.equal(verifyObservabilityEvidenceProof(PROOF.underPrevious, { ...PROOF_VERIFY, accountScopeId: 'acct-other' }), false);
  assert.equal(verifyObservabilityEvidenceProof(PROOF.underPrevious, { ...PROOF_VERIFY, evidenceRefs: ['trace:other'] }), false);

  setEnv({ ...ROTATED, RDK_OBSERVABILITY_LOCATOR_SECRET_PREVIOUS: 'f16-locator-fixture-wrong-previous' });
  assert.equal(verifyObservabilityEvidenceProof(PROOF.underPrevious, PROOF_VERIFY), false);
  const [payload, signature] = PROOF.underCurrent.split('.');
  const flipped = `${signature.slice(0, -1)}${signature.endsWith('a') ? 'b' : 'a'}`;
  assert.equal(verifyObservabilityEvidenceProof(`${payload}.${flipped}`, PROOF_VERIFY), false);
});

const gateSign = (payload: string, secret: string): string =>
  createHmac('sha256', secret).update(payload).digest('base64url');

test('Grafana 门禁：无 _PREVIOUS 时固定向量可校验，签发用当前密钥（独立重算签名一致）', () => {
  const env = { RDK_GRAFANA_GATE_SECRET: GATE.current };
  assert.equal(resolveGrafanaGateSecret(env), GATE.current);
  assert.deepEqual(resolveGrafanaGateSecrets(env), [GATE.current]);
  assert.equal(verifyGrafanaGate(GATE.underCurrent, { environment: env, nowMs: GATE.nowMs }), true);
  assert.equal(verifyGrafanaGate(GATE.underPrevious, { environment: env, nowMs: GATE.nowMs }), false);
  const token = issueGrafanaGate({ environment: env, nowMs: GATE.nowMs });
  assert.ok(token);
  const [version, expiresAt, nonce, signature] = token.split('.');
  assert.deepEqual([version, Number(expiresAt)], ['v1', GATE.nowMs / 1_000 + 600]);
  // 令牌格式不变（四段、不带密钥标识），签名等于用当前密钥对前三段的独立 HMAC。
  assert.equal(signature, gateSign(`${version}.${expiresAt}.${nonce}`, GATE.current));
  assert.notEqual(signature, gateSign(`${version}.${expiresAt}.${nonce}`, GATE.previous));
});

test('Grafana 门禁：轮换后旧密钥签发的门禁在宽限期内可校验，新门禁用新密钥；错误的旧密钥 fail closed', () => {
  const rotated = { RDK_GRAFANA_GATE_SECRET: GATE.current, RDK_GRAFANA_GATE_SECRET_PREVIOUS: GATE.previous };
  assert.deepEqual(resolveGrafanaGateSecrets(rotated), [GATE.current, GATE.previous]);
  assert.equal(resolveGrafanaGateSecret(rotated), GATE.current);
  assert.equal(verifyGrafanaGate(GATE.underPrevious, { environment: rotated, nowMs: GATE.nowMs }), true);
  assert.equal(verifyGrafanaGate(GATE.underCurrent, { environment: rotated, nowMs: GATE.nowMs }), true);
  // 过期照旧拒绝（TTL 600 秒 + 30 秒时钟宽限之后）。
  assert.equal(verifyGrafanaGate(GATE.underPrevious, { environment: rotated, nowMs: GATE.nowMs + 631_000 }), false);
  const token = issueGrafanaGate({ environment: rotated, nowMs: GATE.nowMs });
  assert.ok(token);
  const parts = token.split('.');
  assert.equal(parts[3], gateSign(parts.slice(0, 3).join('.'), GATE.current));
  // 宽限期结束或旧密钥配错：旧门禁失效。
  assert.equal(verifyGrafanaGate(GATE.underPrevious, { environment: { RDK_GRAFANA_GATE_SECRET: GATE.current }, nowMs: GATE.nowMs }), false);
  assert.equal(verifyGrafanaGate(GATE.underPrevious, { environment: { ...rotated, RDK_GRAFANA_GATE_SECRET_PREVIOUS: 'f16-grafana-fixture-wrong' }, nowMs: GATE.nowMs }), false);
  // 篡改签名（改首位：base64url 末位的低位在解码时被丢弃，改末位不保证改变字节）。
  const [gateVersion, gateExpires, gateNonce, gateSignature] = GATE.underPrevious.split('.');
  const tampered = `${gateVersion}.${gateExpires}.${gateNonce}.${gateSignature.startsWith('a') ? 'b' : 'a'}${gateSignature.slice(1)}`;
  assert.equal(verifyGrafanaGate(tampered, { environment: rotated, nowMs: GATE.nowMs }), false);
  // 更早一把旧密钥经 _PREVIOUS_2 进入宽限期。
  const oldest = 'f16-grafana-fixture-secret-000minus2';
  const underOldest = issueGrafanaGate({ environment: { RDK_GRAFANA_GATE_SECRET: oldest }, nowMs: GATE.nowMs });
  const twoBack = { ...rotated, RDK_GRAFANA_GATE_SECRET_PREVIOUS_2: oldest };
  assert.deepEqual(resolveGrafanaGateSecrets(twoBack), [GATE.current, GATE.previous, oldest]);
  assert.equal(verifyGrafanaGate(underOldest, { environment: twoBack, nowMs: GATE.nowMs }), true);
  assert.equal(verifyGrafanaGate(underOldest, { environment: rotated, nowMs: GATE.nowMs }), false);
});

test('Grafana 门禁：回落到运营 token 派生时环内只有一把，_PREVIOUS 不参与；未配置即 fail closed', () => {
  const admin = 'a'.repeat(64);
  const derived = createHmac('sha256', 'd-obs:grafana-gate:v1').update(admin).digest('hex');
  const env = { RDK_CREDITS_ADMIN_TOKEN: admin, RDK_GRAFANA_GATE_SECRET_PREVIOUS: GATE.previous };
  assert.deepEqual(resolveGrafanaGateSecrets(env), [derived]);
  assert.equal(resolveGrafanaGateSecret(env), derived);
  const token = issueGrafanaGate({ environment: env, nowMs: GATE.nowMs });
  assert.ok(token);
  assert.equal(verifyGrafanaGate(token, { environment: env, nowMs: GATE.nowMs }), true);
  assert.equal(verifyGrafanaGate(GATE.underPrevious, { environment: env, nowMs: GATE.nowMs }), false);
  assert.equal(verifyGrafanaGate(token, { environment: { ...env, RDK_CREDITS_ADMIN_TOKEN: 'b'.repeat(64) }, nowMs: GATE.nowMs }), false);
  assert.equal(issueGrafanaGate({ environment: {}, nowMs: GATE.nowMs }), null);
  assert.equal(verifyGrafanaGate('v1.1.nonce.signature', { environment: {} }), false);
});

const PROBE_INPUT = { sessionId: 'probe-synthetic-ai-chat-1', message: 'hello f16', now: PROBE.now };

test('合成拨测签名：无 _PREVIOUS 时签名头与固定向量逐字节一致且可校验', () => {
  const env = { RDK_SYNTHETIC_PROBE_HMAC_SECRET: PROBE.current };
  assert.equal(syntheticProbeSigningConfigured(env), true);
  assert.deepEqual(buildSyntheticProbeRequestHeaders({ ...PROBE_INPUT, env }), PROBE.underCurrent);
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underCurrent, env }), true);
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underPrevious, env }), false);
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underCurrent, env: { RDK_SYNTHETIC_PROBE_HMAC_SECRET: PROBE.previous } }), false);
});

test('合成拨测签名：轮换后旧密钥签名在宽限期内可校验，新签名改用新密钥；错误的旧密钥 fail closed', () => {
  const rotated = { RDK_SYNTHETIC_PROBE_HMAC_SECRET: PROBE.current, RDK_SYNTHETIC_PROBE_HMAC_SECRET_PREVIOUS: PROBE.previous };
  // 签名是确定性的：轮换后新签发等于「当前密钥」固定向量，即改用了新密钥。
  assert.deepEqual(buildSyntheticProbeRequestHeaders({ ...PROBE_INPUT, env: rotated }), PROBE.underCurrent);
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underPrevious, env: rotated }), true);
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underCurrent, env: rotated }), true);
  // 时钟窗、会话标识与消息改动照旧拒绝。
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underPrevious, env: rotated, now: PROBE.now + 2 * 60_000 + 1 }), false);
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underPrevious, env: rotated, message: 'tampered' }), false);
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underPrevious, env: rotated, sessionId: 'probe-not-synthetic' }), false);
  const wrong = { RDK_SYNTHETIC_PROBE_HMAC_SECRET: PROBE.current, RDK_SYNTHETIC_PROBE_HMAC_SECRET_PREVIOUS: 'f16-probe-fixture-wrong' };
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underPrevious, env: wrong }), false);
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underPrevious, env: { RDK_SYNTHETIC_PROBE_HMAC_SECRET: PROBE.current } }), false);
  // 更早一把旧密钥经 _PREVIOUS_2 进入宽限期；不足 16 字节的旧密钥被忽略。
  const oldest = 'f16-probe-fixture-secret-000minus2';
  const underOldest = buildSyntheticProbeRequestHeaders({ ...PROBE_INPUT, env: { RDK_SYNTHETIC_PROBE_HMAC_SECRET: oldest } });
  const twoBack = { ...rotated, RDK_SYNTHETIC_PROBE_HMAC_SECRET_PREVIOUS_2: oldest };
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: underOldest, env: twoBack }), true);
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underPrevious, env: { ...rotated, RDK_SYNTHETIC_PROBE_HMAC_SECRET_PREVIOUS: 'short' } }), false);
});

test('合成拨测签名：回落链与未配置语义不变', () => {
  const sso = 'f16-probe-fixture-sso-direct-key-0001';
  const viaFallback = buildSyntheticProbeRequestHeaders({ ...PROBE_INPUT, env: { SSO_DIRECT_AES_KEY: sso } });
  const viaDedicated = buildSyntheticProbeRequestHeaders({ ...PROBE_INPUT, env: { RDK_SYNTHETIC_PROBE_HMAC_SECRET: sso } });
  assert.deepEqual(viaFallback, viaDedicated);
  assert.equal(syntheticProbeSigningConfigured({ SSO_DIRECT_AES_KEY: sso }), true);
  // 专用变量为空白时按回落链取上游密钥（与 locator / 审计引用 / 平台助手的链式语义一致）。
  assert.deepEqual(buildSyntheticProbeRequestHeaders({ ...PROBE_INPUT, env: { RDK_SYNTHETIC_PROBE_HMAC_SECRET: '   ', SSO_DIRECT_AES_KEY: sso } }), viaDedicated);
  // 都没有：拒绝签名与信任（fail closed）。
  assert.equal(syntheticProbeSigningConfigured({}), false);
  assert.equal(syntheticProbeSigningConfigured({ RDK_SYNTHETIC_PROBE_HMAC_SECRET: 'too-short', RDK_SYNTHETIC_PROBE_HMAC_SECRET_PREVIOUS: PROBE.previous }), false);
  assert.equal(isTrustedSyntheticProbeRequest({ ...PROBE_INPUT, headers: PROBE.underPrevious, env: { RDK_SYNTHETIC_PROBE_HMAC_SECRET: 'too-short', RDK_SYNTHETIC_PROBE_HMAC_SECRET_PREVIOUS: PROBE.previous } }), false);
  assert.throws(() => buildSyntheticProbeRequestHeaders({ ...PROBE_INPUT, env: {} }), /synthetic probe signing secret is not configured/);
  assert.throws(() => buildSyntheticProbeRequestHeaders({ ...PROBE_INPUT, sessionId: 'not-synthetic', env: { RDK_SYNTHETIC_PROBE_HMAC_SECRET: PROBE.current } }), /synthetic probe session id is invalid/);
});

const ASSISTANT_PROCESS_KEYS = [
  'RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET',
  'RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET_PREVIOUS',
  'RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET_PREVIOUS_2',
  'RDK_CHAT_CREDITS_DB_URL',
] as const;
type AssistantEnvVars = Record<(typeof ASSISTANT_PROCESS_KEYS)[number], string | undefined>;
const originalAssistantEnv = Object.fromEntries(
  ASSISTANT_PROCESS_KEYS.map((key) => [key, process.env[key]]),
) as AssistantEnvVars;
/** 只配当前专用密钥（无旧密钥），并声明确认存储可用（不实际连库）。 */
const ASSISTANT_CURRENT: AssistantEnvVars = {
  RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET: ASSISTANT.current,
  RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET_PREVIOUS: undefined,
  RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET_PREVIOUS_2: undefined,
  RDK_CHAT_CREDITS_DB_URL: 'postgresql://unused-fixture.invalid/db',
};
/** 已轮换一次：当前专用密钥 + `_PREVIOUS`。 */
const ASSISTANT_ROTATED: AssistantEnvVars = {
  ...ASSISTANT_CURRENT,
  RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET_PREVIOUS: ASSISTANT.previous,
};
function setAssistantEnv(vars: Partial<AssistantEnvVars>): void {
  for (const key of ASSISTANT_PROCESS_KEYS) {
    if (!(key in vars)) continue;
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

const operation: PlatformAssistantOperation = {
  id: 'PATCH /f16/:id', description: 'f16 夹具', group: 'f16', path: '/f16/:id', method: 'PATCH', mutating: true,
};
const args = { params: { id: 'object-1' } };
/** 与捕获固定向量时相同的请求身份：SSO 账号 actor-f16，无凭据头、无租户、无视图。 */
function useFixtureActor(): void {
  configureObservabilityAccess({
    getSessionSsoUser: () => ({ id: 'actor-f16' }),
    isMultiUserWebDeployment: () => true,
    allowsAnonymousLocalOperator: () => false,
    resolveChatPrincipalAccountId: () => '',
  });
}
const request = (): Request => ({ header: () => undefined, query: {}, opsTenantAccess: undefined }) as unknown as Request;
const INVALID = /platform_assistant_invalid_or_expired_authorization/;

/** 不经被测代码，按改动前的派生方式独立解出令牌明文；密钥不符时认证失败返回 null。 */
function assistantPlaintext(token: string, secret: string): Record<string, unknown> | null {
  try {
    const encrypted = Buffer.from(token, 'base64url');
    const key = createHash('sha256').update('d-obs:assistant-exact-mutation:v1\0').update(secret).digest();
    const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(0, 12));
    decipher.setAAD(Buffer.from('d-obs:assistant-mutation:v1'));
    decipher.setAuthTag(encrypted.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString('utf8'),
    ) as Record<string, unknown>;
  } catch {
    return null;
  }
}

test('平台助手确认令牌：无 _PREVIOUS 时固定向量可解封，密钥派生与改动前逐字节一致', () => {
  useFixtureActor();
  setAssistantEnv(ASSISTANT_CURRENT);
  assert.equal(inspectPlatformMutation(request(), ASSISTANT.underCurrent, 100_001).operationId, operation.id);
  assert.deepEqual(inspectPlatformMutation(request(), ASSISTANT.underCurrent, 100_001).args, args);
  // 独立解封：密钥 = sha256('d-obs:assistant-exact-mutation:v1\0' ‖ 专用密钥)，令牌格式不变。
  const plaintext = assistantPlaintext(ASSISTANT.underCurrent, ASSISTANT.current);
  assert.equal(plaintext?.version, 1);
  assert.equal(plaintext?.operationId, operation.id);
  assert.equal(plaintext?.expiresAt, 400_000);
  assert.equal(assistantPlaintext(ASSISTANT.underCurrent, ASSISTANT.previous), null);
  // 旧密钥下的令牌在没有配置旧密钥时 fail closed。
  assert.throws(() => inspectPlatformMutation(request(), ASSISTANT.underPrevious, 100_001), INVALID);
});

test('平台助手确认令牌：轮换后旧密钥令牌在宽限期内可解封，新令牌改用新密钥；错误的旧密钥 fail closed', () => {
  useFixtureActor();
  setAssistantEnv(ASSISTANT_ROTATED);
  assert.equal(inspectPlatformMutation(request(), ASSISTANT.underPrevious, 100_001).operationId, operation.id);
  assert.equal(inspectPlatformMutation(request(), ASSISTANT.underCurrent, 100_001).operationId, operation.id);
  // 新签发的令牌只认当前密钥。
  const fresh = proposePlatformMutation(request(), operation, args, 100_000).token;
  assert.equal(assistantPlaintext(fresh, ASSISTANT.current)?.operationId, operation.id);
  assert.equal(assistantPlaintext(fresh, ASSISTANT.previous), null);
  assert.equal(inspectPlatformMutation(request(), fresh, 100_001).operationId, operation.id);
  // 过期与篡改照旧拒绝。
  assert.throws(() => inspectPlatformMutation(request(), ASSISTANT.underPrevious, 400_000), INVALID);
  const bytes = Buffer.from(ASSISTANT.underPrevious, 'base64url');
  bytes[bytes.length - 1] ^= 1;
  assert.throws(() => inspectPlatformMutation(request(), bytes.toString('base64url'), 100_001), INVALID);

  setAssistantEnv({ ...ASSISTANT_CURRENT, RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET_PREVIOUS: 'f16-assistant-fixture-wrong' });
  assert.throws(() => inspectPlatformMutation(request(), ASSISTANT.underPrevious, 100_001), INVALID);
  // 更早一把旧密钥经 _PREVIOUS_2 进入宽限期；移除后失效。
  const oldest = 'f16-assistant-fixture-secret-000minus2';
  setAssistantEnv({ ...ASSISTANT_CURRENT, RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET: oldest });
  const underOldest = proposePlatformMutation(request(), operation, args, 100_000).token;
  setAssistantEnv({ ...ASSISTANT_ROTATED, RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET_PREVIOUS_2: oldest });
  assert.equal(inspectPlatformMutation(request(), underOldest, 100_001).operationId, operation.id);
  setAssistantEnv(ASSISTANT_ROTATED);
  assert.throws(() => inspectPlatformMutation(request(), underOldest, 100_001), INVALID);
});

test('平台助手确认令牌：回落链与未配置语义不变', () => {
  useFixtureActor();
  // 专用密钥空白 → RDK_OBSERVABILITY_LOCATOR_SECRET（当前密钥），没有旧密钥时旧令牌 fail closed。
  setAssistantEnv({ ...ASSISTANT_CURRENT, RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET: '   ' });
  const viaFallback = proposePlatformMutation(request(), operation, args, 100_000).token;
  assert.equal(assistantPlaintext(viaFallback, PROOF.current)?.operationId, operation.id);
  assert.equal(assistantPlaintext(viaFallback, ASSISTANT.current), null);
  assert.equal(inspectPlatformMutation(request(), viaFallback, 100_001).operationId, operation.id);
  assert.throws(() => inspectPlatformMutation(request(), ASSISTANT.underPrevious, 100_001), INVALID);
  // 轮换的是回落链上的上游密钥时，旧值同样写进专用变量的 _PREVIOUS。
  setAssistantEnv({ ...ASSISTANT_CURRENT, RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET: '   ', RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET_PREVIOUS: ASSISTANT.previous });
  assert.equal(inspectPlatformMutation(request(), ASSISTANT.underPrevious, 100_001).operationId, operation.id);
  assert.equal(inspectPlatformMutation(request(), viaFallback, 100_001).operationId, operation.id);
  // 再退一级：运营 token。
  setEnv({ ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET: undefined, RDK_CREDITS_ADMIN_TOKEN: 'f16-assistant-fixture-admin-token' });
  setAssistantEnv({ ...ASSISTANT_CURRENT, RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET: '   ' });
  const viaAdmin = proposePlatformMutation(request(), operation, args, 100_000).token;
  assert.equal(assistantPlaintext(viaAdmin, 'f16-assistant-fixture-admin-token')?.operationId, operation.id);
  // 全部未配置：fail closed。
  setEnv({ ...CURRENT_ONLY, RDK_OBSERVABILITY_LOCATOR_SECRET: undefined, RDK_CREDITS_ADMIN_TOKEN: undefined });
  setAssistantEnv({ ...ASSISTANT_CURRENT, RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET: undefined });
  assert.throws(() => proposePlatformMutation(request(), operation, args), /platform_assistant_authorization_unconfigured/);
  assert.throws(() => inspectPlatformMutation(request(), ASSISTANT.underCurrent), INVALID);
});
