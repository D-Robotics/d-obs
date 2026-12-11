/**
 * Short-lived browser handoff credential for the Grafana reverse-proxy gate.
 *
 * The d-obs admin credential must never be copied into a browser cookie.  A
 * gate is an opaque, expiring HMAC token; it can only be used by the dedicated
 * Grafana auth subrequest and cannot be replayed as an operations credential.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolveSecretRing } from '../secret-ring.js';

const VERSION = 'v1';
const DEFAULT_TTL_SECONDS = 10 * 60;
const MAX_TTL_SECONDS = 60 * 60;
const CLOCK_SKEW_SECONDS = 30;

export type GrafanaGateEnvironment = {
  RDK_GRAFANA_GATE_SECRET?: string;
  /** 轮换宽限期旧密钥（各放一个值，由近到远）；只参与校验，不签发。 */
  RDK_GRAFANA_GATE_SECRET_PREVIOUS?: string;
  RDK_GRAFANA_GATE_SECRET_PREVIOUS_2?: string;
  RDK_CREDITS_ADMIN_TOKEN?: string;
};

/**
 * 签发与校验共用的密钥环：当前密钥在前，其后为宽限期旧密钥。
 * 专用密钥未配置时从运营 token 派生，此时环内只有这一把（门禁 cookie 寿命 ≤ 60 分钟，重新握手即可）。
 */
export function resolveGrafanaGateSecrets(
  environment: GrafanaGateEnvironment = process.env,
): string[] {
  const ring = resolveSecretRing({ primaryEnv: 'RDK_GRAFANA_GATE_SECRET', env: environment });
  if (ring.current) return [...ring.all];
  const adminToken = String(environment.RDK_CREDITS_ADMIN_TOKEN ?? '').trim();
  if (!adminToken) return [];
  return [createHmac('sha256', 'd-obs:grafana-gate:v1').update(adminToken).digest('hex')];
}

/** Resolve a dedicated secret, with an upgrade-safe fallback derived from the admin token. */
export function resolveGrafanaGateSecret(
  environment: GrafanaGateEnvironment = process.env,
): string {
  return resolveGrafanaGateSecrets(environment)[0] ?? '';
}

function sign(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

/** Issue an opaque gate token. Returns null when no gate secret is configured. */
export function issueGrafanaGate(
  options: {
    environment?: GrafanaGateEnvironment;
    nowMs?: number;
    ttlSeconds?: number;
  } = {},
): string | null {
  const secret = resolveGrafanaGateSecret(options.environment);
  if (!secret) return null;
  const nowSeconds = Math.floor((options.nowMs ?? Date.now()) / 1_000);
  const ttl = Math.max(
    60,
    Math.min(MAX_TTL_SECONDS, Math.floor(Number(options.ttlSeconds ?? DEFAULT_TTL_SECONDS))),
  );
  const payload = `${VERSION}.${nowSeconds + ttl}.${randomBytes(16).toString('base64url')}`;
  return `${payload}.${sign(payload, secret)}`;
}

/** Validate only Grafana gate tokens; admin tokens are intentionally not accepted here. */
export function verifyGrafanaGate(
  token: unknown,
  options: { environment?: GrafanaGateEnvironment; nowMs?: number } = {},
): boolean {
  const secrets = resolveGrafanaGateSecrets(options.environment);
  if (!secrets.length) return false;
  const parts = String(token ?? '').split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) return false;
  const expiresAt = Number(parts[1]);
  if (!Number.isSafeInteger(expiresAt)) return false;
  const nowSeconds = Math.floor((options.nowMs ?? Date.now()) / 1_000);
  if (expiresAt <= nowSeconds - CLOCK_SKEW_SECONDS) return false;
  // Reject malformed/far-future values even though only holders of the secret
  // can forge a valid signature. This keeps the token contract bounded.
  if (expiresAt > nowSeconds + MAX_TTL_SECONDS + CLOCK_SKEW_SECONDS) return false;
  if (!parts[2] || !parts[3]) return false;
  // 令牌格式不变（不带密钥标识）：依次用环内每把密钥校验，次数以环大小为上界。
  const actual = Buffer.from(parts[3]);
  const payload = parts.slice(0, 3).join('.');
  return secrets.some((secret) => {
    const expected = Buffer.from(sign(payload, secret));
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  });
}

export const GRAFANA_GATE_TTL_SECONDS = DEFAULT_TTL_SECONDS;
