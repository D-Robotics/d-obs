/**
 * 密钥环：同一用途的「当前密钥 + 轮换宽限期旧密钥」。
 *
 * 沿用 `RDK_STUDIO_COOKIE_SECRET_PREVIOUS` 的既有惯例：签名与密封永远只用当前密钥，
 * 校验接受环内任一密钥；旧密钥只在宽限期内保留，宽限期结束即移除。
 *
 * 解析约定：
 * - 当前密钥 = `[专用变量, ...回落链]` 中第一个去空白后非空的值，与各模块引入密钥环之前的
 *   解析逐字一致；当前密钥是否「足以使用」（最小长度等）仍由各模块自行判定。
 * - 旧密钥 = `${专用变量}_PREVIOUS`、`${专用变量}_PREVIOUS_2`，每个变量只放一个值，按「由近到远」
 *   排序。它与当前密钥取自专用变量还是回落链无关：轮换上游密钥时，把上游旧值写进
 *   `<专用变量>_PREVIOUS` 即可。空白、与环内已有值重复、或不满足 `accepts`
 *   （本不足以充当当前密钥）的旧值一律忽略。
 * - 未配置旧密钥时环恰好一把，派生结果与单密钥时代逐字节一致。
 *
 * 叶子模块：只依赖 node:crypto，不得引用任何领域模块。
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export type SecretRingEnv = Readonly<Record<string, string | undefined>>;

/** 旧密钥变量后缀，按宽限期由近到远排列；环大小上界 = 1 + 该列表长度。 */
export const PREVIOUS_SECRET_ENV_SUFFIXES: readonly string[] = ['_PREVIOUS', '_PREVIOUS_2'];

export interface SecretRing {
  /** 专用变量名；旧密钥变量名由它加后缀派生。 */
  readonly primaryEnv: string;
  /** 当前密钥（回落链上第一个非空值）；未配置时为空字符串。 */
  readonly current: string;
  /** 当前密钥在前、其后为旧密钥，已去重；未配置当前密钥时为空数组。 */
  readonly all: readonly string[];
}

export interface SecretRingOptions {
  primaryEnv: string;
  /** 回落链（专用变量之后依次尝试）；省略即只有专用变量。 */
  fallbacks?: readonly string[];
  /** 缺省为 `process.env`。 */
  env?: SecretRingEnv;
  /**
   * 旧密钥的准入条件：只有「本足以充当当前密钥」的值才进入宽限期。
   * 缺省为非空。当前密钥不受它约束（保持各模块原有的判定与失败方式）。
   */
  accepts?: (value: string) => boolean;
}

function read(env: SecretRingEnv, name: string): string {
  return String(env[name] ?? '').trim();
}

/** 与专用变量对应的旧密钥变量名，按宽限期由近到远排列。 */
export function previousSecretEnvNames(primaryEnv: string): string[] {
  return PREVIOUS_SECRET_ENV_SUFFIXES.map((suffix) => `${primaryEnv}${suffix}`);
}

export function resolveSecretRing(options: SecretRingOptions): SecretRing {
  const env = options.env ?? process.env;
  const current =
    [options.primaryEnv, ...(options.fallbacks ?? [])].map((name) => read(env, name)).find(Boolean) ?? '';
  if (!current) return { primaryEnv: options.primaryEnv, current: '', all: [] };
  const accepts = options.accepts ?? (() => true);
  const all = [current];
  for (const name of previousSecretEnvNames(options.primaryEnv)) {
    const value = read(env, name);
    // 空白、重复或不足以充当当前密钥的旧值不进入宽限期。
    if (!value || all.includes(value) || !accepts(value)) continue;
    all.push(value);
  }
  return { primaryEnv: options.primaryEnv, current, all };
}

/**
 * 密钥标识：密钥材料 sha256 的前 8 个十六进制字符。可公开嵌入令牌，只用于选钥，
 * 不构成对密钥材料的泄露（与 JWT `kid`、PGP key id 同类）。
 */
export function secretKeyId(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex').slice(0, 8);
}

/** 环内一把已派生的密钥：`id` 用于选钥，`key` 为 32 字节 AES-256 密钥。当前密钥排在首位。 */
export interface RingKey {
  readonly id: string;
  readonly key: Buffer;
}

export interface OpenedRingToken {
  /** 打开令牌的那把密钥的标识。 */
  readonly id: string;
  readonly plaintext: string;
}

const TOKEN_VERSION = 'v1';
const KEY_ID_PATTERN = /^[0-9a-f]{8}$/;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** 用当前密钥（`keys[0]`）密封为 `v1.<kid>.<iv>.<cipher>.<tag>`；AAD 保持各调用方原有的域分离。 */
export function sealRingToken(keys: readonly RingKey[], aad: string, plaintext: string): string {
  const current = keys[0];
  if (!current) throw new Error('secret ring is empty');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', current.key, iv);
  cipher.setAAD(Buffer.from(aad));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [
    TOKEN_VERSION,
    current.id,
    iv.toString('base64url'),
    encrypted.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
  ].join('.');
}

function openWith(
  entry: RingKey,
  encodedIv: string,
  encodedCiphertext: string,
  encodedTag: string,
  aad: string,
  maxCiphertextBytes: number,
): string | null {
  try {
    const iv = Buffer.from(encodedIv, 'base64url');
    const ciphertext = Buffer.from(encodedCiphertext, 'base64url');
    const tag = Buffer.from(encodedTag, 'base64url');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length > maxCiphertextBytes) {
      return null;
    }
    const decipher = createDecipheriv('aes-256-gcm', entry.key, iv);
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/**
 * 打开带密钥标识的 `v1.<kid>.<iv>.<cipher>.<tag>`（按标识选钥，只解密一次），或
 * 引入密钥环之前的 `v1.<iv>.<cipher>.<tag>`（无标识，依次尝试环内每把密钥，尝试次数以环大小为上界）。
 * 认证失败、格式不符、标识不在环内一律返回 null（fail closed）。
 */
export function openRingToken(
  keys: readonly RingKey[],
  aad: string,
  token: unknown,
  maxCiphertextBytes: number,
): OpenedRingToken | null {
  const parts = String(token ?? '').split('.');
  if (parts[0] !== TOKEN_VERSION) return null;
  let candidates: readonly RingKey[];
  let body: string[];
  if (parts.length === 5) {
    if (!KEY_ID_PATTERN.test(parts[1])) return null;
    candidates = keys.filter((entry) => entry.id === parts[1]);
    body = parts.slice(2);
  } else if (parts.length === 4) {
    candidates = keys;
    body = parts.slice(1);
  } else {
    return null;
  }
  for (const entry of candidates) {
    const plaintext = openWith(entry, body[0], body[1], body[2], aad, maxCiphertextBytes);
    if (plaintext !== null) return { id: entry.id, plaintext };
  }
  return null;
}
