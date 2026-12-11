import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  openRingToken,
  PREVIOUS_SECRET_ENV_SUFFIXES,
  previousSecretEnvNames,
  resolveSecretRing,
  sealRingToken,
  secretKeyId,
  type RingKey,
} from './secret-ring.js';

const CURRENT = 'f16-ring-fixture-current-secret';
const PREVIOUS = 'f16-ring-fixture-previous-secret';
const OLDEST = 'f16-ring-fixture-oldest-secret';

function keyOf(secret: string): RingKey {
  return { id: secretKeyId(secret), key: createHash('sha256').update(`f16-ring-test\0${secret}`).digest() };
}

/** 引入密钥环之前的密封格式：`v1.<iv>.<cipher>.<tag>`，不带密钥标识。 */
function legacySeal(secret: string, aad: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(secret).key, iv);
  cipher.setAAD(Buffer.from(aad));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${encrypted.toString('base64url')}.${cipher
    .getAuthTag()
    .toString('base64url')}`;
}

const AAD = 'f16-ring-test-aad';
const PLAINTEXT = JSON.stringify({ v: 1, note: '密钥环往返' });

test('无 _PREVIOUS 时环恰好一把，当前密钥按回落链取第一个非空值', () => {
  const ring = resolveSecretRing({
    primaryEnv: 'F16_DEDICATED',
    fallbacks: ['F16_UPSTREAM_A', 'F16_UPSTREAM_B'],
    env: { F16_DEDICATED: `  ${CURRENT}  `, F16_UPSTREAM_A: 'upstream-a' },
  });
  assert.equal(ring.primaryEnv, 'F16_DEDICATED');
  assert.equal(ring.current, CURRENT);
  assert.deepEqual(ring.all, [CURRENT]);

  const fallback = resolveSecretRing({
    primaryEnv: 'F16_DEDICATED',
    fallbacks: ['F16_UPSTREAM_A', 'F16_UPSTREAM_B'],
    env: { F16_DEDICATED: '   ', F16_UPSTREAM_A: 'upstream-a', F16_UPSTREAM_B: 'upstream-b' },
  });
  assert.equal(fallback.current, 'upstream-a');
  assert.deepEqual(fallback.all, ['upstream-a']);
});

test('旧密钥按 _PREVIOUS、_PREVIOUS_2 由近到远排列，空白与重复值被忽略', () => {
  assert.deepEqual(PREVIOUS_SECRET_ENV_SUFFIXES, ['_PREVIOUS', '_PREVIOUS_2']);
  assert.deepEqual(previousSecretEnvNames('F16_DEDICATED'), [
    'F16_DEDICATED_PREVIOUS',
    'F16_DEDICATED_PREVIOUS_2',
  ]);
  const ring = resolveSecretRing({
    primaryEnv: 'F16_DEDICATED',
    env: {
      F16_DEDICATED: CURRENT,
      F16_DEDICATED_PREVIOUS: PREVIOUS,
      F16_DEDICATED_PREVIOUS_2: OLDEST,
      // 回落链与上游变量上的 _PREVIOUS 不参与：旧密钥只认专用变量。
      F16_UPSTREAM_A_PREVIOUS: 'not-a-ring-member',
    },
    fallbacks: ['F16_UPSTREAM_A'],
  });
  assert.deepEqual(ring.all, [CURRENT, PREVIOUS, OLDEST]);

  const deduped = resolveSecretRing({
    primaryEnv: 'F16_DEDICATED',
    env: {
      F16_DEDICATED: CURRENT,
      F16_DEDICATED_PREVIOUS: CURRENT,
      F16_DEDICATED_PREVIOUS_2: ` ${PREVIOUS} `,
      F16_DEDICATED_PREVIOUS_3: OLDEST,
    },
  });
  assert.deepEqual(deduped.all, [CURRENT, PREVIOUS]);
});

test('不满足准入条件的旧密钥被忽略；当前密钥的可用性仍由调用方判定', () => {
  const ring = resolveSecretRing({
    primaryEnv: 'F16_DEDICATED',
    env: { F16_DEDICATED: 'short', F16_DEDICATED_PREVIOUS: 'too-short', F16_DEDICATED_PREVIOUS_2: PREVIOUS },
    accepts: (value) => value.length >= 16,
  });
  // 当前密钥原样返回（短值也照返回），由模块沿用原有的最小长度判定。
  assert.equal(ring.current, 'short');
  assert.deepEqual(ring.all, ['short', PREVIOUS]);
});

test('未配置当前密钥时环为空，单独配置的旧密钥不会让环非空', () => {
  const ring = resolveSecretRing({
    primaryEnv: 'F16_DEDICATED',
    env: { F16_DEDICATED_PREVIOUS: PREVIOUS, F16_DEDICATED_PREVIOUS_2: OLDEST },
  });
  assert.equal(ring.current, '');
  assert.deepEqual(ring.all, []);
  // 缺省读取 process.env。
  const previous = process.env.F16_RING_PROCESS_ENV_PROBE;
  process.env.F16_RING_PROCESS_ENV_PROBE = 'from-process-env';
  try {
    assert.equal(resolveSecretRing({ primaryEnv: 'F16_RING_PROCESS_ENV_PROBE' }).current, 'from-process-env');
  } finally {
    if (previous === undefined) delete process.env.F16_RING_PROCESS_ENV_PROBE;
    else process.env.F16_RING_PROCESS_ENV_PROBE = previous;
  }
});

test('密钥标识是 sha256 的前 8 位小写十六进制：稳定且可区分', () => {
  for (const secret of [CURRENT, PREVIOUS, OLDEST]) {
    assert.match(secretKeyId(secret), /^[0-9a-f]{8}$/);
    assert.equal(secretKeyId(secret), createHash('sha256').update(secret, 'utf8').digest('hex').slice(0, 8));
    assert.equal(secretKeyId(secret), secretKeyId(secret));
  }
  assert.equal(new Set([CURRENT, PREVIOUS, OLDEST].map(secretKeyId)).size, 3);
  assert.notEqual(secretKeyId(CURRENT), secretKeyId(`${CURRENT} `));
});

test('密封用当前密钥并带密钥标识；按标识选钥，只解密一次', () => {
  const keys = [keyOf(CURRENT), keyOf(PREVIOUS)];
  const token = sealRingToken(keys, AAD, PLAINTEXT);
  const parts = token.split('.');
  assert.equal(parts.length, 5);
  assert.equal(parts[0], 'v1');
  assert.equal(parts[1], secretKeyId(CURRENT));
  assert.deepEqual(openRingToken(keys, AAD, token, 2_048), { id: secretKeyId(CURRENT), plaintext: PLAINTEXT });
  // 标识不在环内（例如又轮换过一次、旧密钥已移除）：fail closed。
  assert.equal(openRingToken([keyOf(OLDEST)], AAD, token, 2_048), null);
  assert.equal(openRingToken([], AAD, token, 2_048), null);
  // 只给旧密钥时也解不开新密钥密封的令牌。
  assert.equal(openRingToken([keyOf(PREVIOUS)], AAD, token, 2_048), null);
  // 旧密钥密封的带标识令牌在宽限期内可解。
  const oldToken = sealRingToken([keyOf(PREVIOUS)], AAD, PLAINTEXT);
  assert.deepEqual(openRingToken(keys, AAD, oldToken, 2_048), { id: secretKeyId(PREVIOUS), plaintext: PLAINTEXT });
  // 空环不能密封。
  assert.throws(() => sealRingToken([], AAD, PLAINTEXT), /secret ring is empty/);
});

test('旧格式四段令牌逐把试解：环内任一密钥密封的都能打开，尝试次数以环大小为上界', () => {
  const keys = [keyOf(CURRENT), keyOf(PREVIOUS), keyOf(OLDEST)];
  for (const secret of [CURRENT, PREVIOUS, OLDEST]) {
    const legacy = legacySeal(secret, AAD, PLAINTEXT);
    assert.equal(legacy.split('.').length, 4);
    assert.deepEqual(openRingToken(keys, AAD, legacy, 2_048), { id: secretKeyId(secret), plaintext: PLAINTEXT });
  }
  // 密钥不在环内：三把各试一次后 fail closed。
  const foreign = legacySeal('f16-ring-fixture-foreign-secret', AAD, PLAINTEXT);
  assert.equal(openRingToken(keys, AAD, foreign, 2_048), null);
  assert.equal(openRingToken([keyOf(CURRENT)], AAD, legacySeal(PREVIOUS, AAD, PLAINTEXT), 2_048), null);
});

test('格式不符、篡改、AAD 或长度越界一律 fail closed，且不抛出', () => {
  const keys = [keyOf(CURRENT), keyOf(PREVIOUS)];
  const token = sealRingToken(keys, AAD, PLAINTEXT);
  const [v, kid, iv, cipher, tag] = token.split('.');
  for (const bad of [null, undefined, '', 42, 'v2.x.y.z', 'v1.x.y', 'v1.x.y.z.w.t']) {
    assert.equal(openRingToken(keys, AAD, bad, 2_048), null);
  }
  // 非十六进制或长度不对的标识。
  assert.equal(openRingToken(keys, AAD, `v1.ZZZZZZZZ.${iv}.${cipher}.${tag}`, 2_048), null);
  assert.equal(openRingToken(keys, AAD, `v1.abcdef.${iv}.${cipher}.${tag}`, 2_048), null);
  // 换标识不能把令牌挪到另一把密钥上。
  assert.equal(openRingToken(keys, AAD, `v1.${secretKeyId(PREVIOUS)}.${iv}.${cipher}.${tag}`, 2_048), null);
  // 篡改密文与标签（改首位：末位在 base64url 里可能只是被解码器丢弃的填充位）。
  const flipFirst = (value: string): string => `${value.startsWith('a') ? 'b' : 'a'}${value.slice(1)}`;
  assert.equal(openRingToken(keys, AAD, `v1.${kid}.${iv}.${flipFirst(cipher)}.${tag}`, 2_048), null);
  assert.equal(openRingToken(keys, AAD, `v1.${kid}.${iv}.${cipher}.${flipFirst(tag)}`, 2_048), null);
  assert.equal(openRingToken(keys, AAD, `v1.${kid}.${iv}.${cipher}`, 2_048), null);
  // AAD 域分离。
  assert.equal(openRingToken(keys, 'f16-ring-test-other-aad', token, 2_048), null);
  assert.equal(openRingToken(keys, AAD, legacySeal(CURRENT, 'f16-ring-test-other-aad', PLAINTEXT), 2_048), null);
  // 密文长度上界：恰好等于上界可解，超出一字节即拒绝。
  const cipherBytes = Buffer.from(cipher, 'base64url').length;
  assert.equal(openRingToken(keys, AAD, token, cipherBytes - 1), null);
  assert.deepEqual(openRingToken(keys, AAD, token, cipherBytes), { id: kid, plaintext: PLAINTEXT });
  assert.equal(v, 'v1');
});
