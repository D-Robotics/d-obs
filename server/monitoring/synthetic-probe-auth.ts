import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { resolveSecretRing } from '../secret-ring.js';

export const SYNTHETIC_PROBE_TIMESTAMP_HEADER = 'x-rdk-synthetic-probe-timestamp';
export const SYNTHETIC_PROBE_SIGNATURE_HEADER = 'x-rdk-synthetic-probe-signature';
const MAX_CLOCK_SKEW_MS = 2 * 60_000;
const SIGNATURE_VERSION = 'rdk-synthetic-probe.v1';
const MIN_SECRET_BYTES = 16;

type EnvLike = Record<string, string | undefined>;
type HeaderLike = Record<string, unknown>;

function longEnough(material: string): boolean {
  return Buffer.byteLength(material, 'utf8') >= MIN_SECRET_BYTES;
}

/**
 * 签名密钥环：当前密钥在前，其后为宽限期旧密钥（`RDK_SYNTHETIC_PROBE_HMAC_SECRET_PREVIOUS`、
 * `…_PREVIOUS_2`）。当前密钥仍是回落链上第一个非空值，不足 16 字节时视为未配置（与单密钥时代一致）。
 */
function probeSigningMaterial(env: EnvLike): string[] {
  const ring = resolveSecretRing({
    primaryEnv: 'RDK_SYNTHETIC_PROBE_HMAC_SECRET',
    fallbacks: ['SSO_DIRECT_AES_KEY'],
    env,
    accepts: longEnough,
  });
  return ring.current && longEnough(ring.current) ? [...ring.all] : [];
}

export function syntheticProbeSigningConfigured(env: EnvLike = process.env): boolean {
  return probeSigningMaterial(env).length > 0;
}

function probeSigningKey(material: string): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(material, 'utf8'),
      Buffer.from('rdk-studio/synthetic-probe/salt/v1', 'utf8'),
      Buffer.from('request-authentication', 'utf8'),
      32,
    ),
  );
}

function headerValue(headers: HeaderLike, name: string): string {
  const value = headers[name] ?? headers[name.toLowerCase()] ?? headers[name.toUpperCase()];
  return Array.isArray(value) ? String(value[0] ?? '').trim() : String(value ?? '').trim();
}

function probePayload(timestamp: number, sessionId: string, message: string): string {
  const messageHash = createHash('sha256').update(message, 'utf8').digest('hex');
  return [SIGNATURE_VERSION, String(timestamp), sessionId, messageHash].join('\n');
}

function isSyntheticProbeSessionId(sessionId: string): boolean {
  return /-synthetic-(?:ai-chat|tool-call)-\d+$/.test(sessionId);
}

export function buildSyntheticProbeRequestHeaders(input: {
  sessionId: string;
  message: string;
  now?: number;
  env?: EnvLike;
}): Record<string, string> {
  const sessionId = String(input.sessionId || '').trim();
  const message = String(input.message || '');
  if (!isSyntheticProbeSessionId(sessionId)) {
    throw new Error('synthetic probe session id is invalid');
  }
  const material = probeSigningMaterial(input.env ?? process.env);
  if (!material.length) throw new Error('synthetic probe signing secret is not configured');
  // 签名永远只用当前密钥（环内第一把）。
  const key = probeSigningKey(material[0]);
  const timestamp = Math.trunc(input.now ?? Date.now());
  const signature = createHmac('sha256', key)
    .update(probePayload(timestamp, sessionId, message), 'utf8')
    .digest('hex');
  return {
    [SYNTHETIC_PROBE_TIMESTAMP_HEADER]: String(timestamp),
    [SYNTHETIC_PROBE_SIGNATURE_HEADER]: signature,
  };
}

export function isTrustedSyntheticProbeRequest(input: {
  headers: HeaderLike;
  sessionId: string;
  message: string;
  now?: number;
  env?: EnvLike;
}): boolean {
  const sessionId = String(input.sessionId || '').trim();
  if (!isSyntheticProbeSessionId(sessionId)) return false;
  const timestampText = headerValue(input.headers, SYNTHETIC_PROBE_TIMESTAMP_HEADER);
  const signature = headerValue(input.headers, SYNTHETIC_PROBE_SIGNATURE_HEADER).toLowerCase();
  if (!/^\d{13}$/.test(timestampText) || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const timestamp = Number(timestampText);
  const now = Math.trunc(input.now ?? Date.now());
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > MAX_CLOCK_SKEW_MS) return false;
  const material = probeSigningMaterial(input.env ?? process.env);
  if (!material.length) return false;
  // 请求头格式不变（不带密钥标识）：依次用环内每把密钥校验，次数以环大小为上界。
  const payload = probePayload(timestamp, sessionId, String(input.message || ''));
  const actual = Buffer.from(signature, 'hex');
  return material.some((value) => {
    const expected = createHmac('sha256', probeSigningKey(value)).update(payload, 'utf8').digest();
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}
