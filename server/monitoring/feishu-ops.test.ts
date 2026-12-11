import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { DEFAULT_ALERT_CONFIG, mergeAndValidateAlertConfig } from './alert-config.js';
import { analyzeFeishuOps } from './feishu-ops-analysis.js';
import { createFeishuOpsEvents } from './feishu-ops-events.js';
import { configureOpsObservabilityPoolForTest } from './observability-store.js';
import { deliverTransition } from './studio-alert-delivery.js';
import { collectDailyErrorDigest, deliverDailyErrorDigest, type ErrorDigestPool } from './studio-error-digest.js';
import { collectWeeklyOpsDigest, deliverWeeklyOpsDigest } from './studio-weekly-digest.js';

const APP_ID = 'cli_test';
const CHAT_ID = 'oc_oncall';
const BOT_ID = 'ou_bot';
const ENCRYPT_KEY = 'test-encrypt-key';
const VERIFY_TOKEN = 'test-verify-token';
const GATEWAY = 'https://gateway.example.test/v1/chat/completions';
const REPORT_WEBHOOK = 'https://example.test/feishu';
const NOON = new Date('2026-11-25T12:06:44Z');

function env(t: TestContext, next: Record<string, string | undefined>) {
  const previous = Object.fromEntries(Object.keys(next).map((key) => [key, process.env[key]]));
  const assign = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  assign(next);
  t.after(() => assign(previous));
}

const appEnv = {
  RDK_FEISHU_APP_ID: APP_ID,
  RDK_FEISHU_APP_SECRET: 'test-secret',
  RDK_FEISHU_CHAT_ID: CHAT_ID,
  RDK_FEISHU_BOT_OPEN_ID: BOT_ID,
  RDK_FEISHU_ENCRYPT_KEY: ENCRYPT_KEY,
  RDK_FEISHU_VERIFICATION_TOKEN: VERIFY_TOKEN,
};

const modelEnv = {
  RDK_COPILOT_MODEL_ENABLED: '1',
  RDK_PLATFORM_ASSISTANT_BASE_URL: 'https://gateway.example.test/v1',
  RDK_PLATFORM_ASSISTANT_API_KEY: 'test-gateway-key',
  RDK_PLATFORM_ASSISTANT_MODEL: 'dobs-model',
};

function event(messageId: string, text: string, overrides: { chatId?: string; senderId?: string; botId?: string } = {}) {
  return {
    schema: '2.0',
    header: { app_id: APP_ID, event_type: 'im.message.receive_v1', token: VERIFY_TOKEN },
    event: {
      sender: { sender_type: 'user', sender_id: { open_id: overrides.senderId ?? 'ou_alice' } },
      message: {
        chat_type: 'group', chat_id: overrides.chatId ?? CHAT_ID, message_type: 'text', message_id: messageId,
        content: JSON.stringify({ text: `@_user_1 ${text}` }),
        mentions: [{ key: '@_user_1', id: { open_id: overrides.botId ?? BOT_ID } }],
      },
    },
  };
}

function encrypt(payload: object) {
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update(ENCRYPT_KEY).digest(), iv);
  const bytes = Buffer.concat([iv, cipher.update(JSON.stringify(payload)), cipher.final()]);
  return JSON.stringify({ encrypt: bytes.toString('base64') });
}

function sign(body: string, seconds = Math.floor(Date.now() / 1_000)) {
  const timestamp = String(seconds);
  const nonce = 'test-nonce';
  const signature = createHash('sha256').update(timestamp + nonce + ENCRYPT_KEY + body).digest('hex');
  return { 'X-Lark-Request-Timestamp': timestamp, 'X-Lark-Request-Nonce': nonce, 'X-Lark-Signature': signature };
}

test('飞书回调验证挑战和签名，只回复指定群内 @，防重投并隔离续问', async (t) => {
  env(t, appEnv);
  const replies: string[] = [];
  const previous: Array<string | undefined> = [];
  const received = new EventTarget();
  let allowFacts: () => void = () => {};
  let factsGate = new Promise<void>((resolve) => { allowFacts = resolve; });
  const events = createFeishuOpsEvents({
    currentFacts: async () => {
      await factsGate;
      return ['平台台账有 1 起事故'];
    },
    analyze: async ({ previous: turn, facts }) => {
      previous.push(turn?.question);
      return { status: 'available', assessment: '还有一起事故', uncertainty: '待核对最近巡检', nextCheck: '查看事故台账', facts };
    },
    reply: async (_app, id, text) => {
      assert.ok(text.includes('AI 研判'));
      assert.ok(text.includes('平台台账有 1 起事故'));
      replies.push(id);
      received.dispatchEvent(new Event(id));
      return { ok: true };
    },
  });
  const app = express().use(events.router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    allowFacts();
    await events.drain();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/api/ops/integrations/feishu/events`;
  const post = (body: string, headers = {}) => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body, signal: AbortSignal.timeout(3_000),
  });

  const handshake = await post(encrypt({ challenge: 'verification', token: VERIFY_TOKEN, type: 'url_verification' }));
  assert.deepEqual(await handshake.json(), { challenge: 'verification' });
  const initial = encrypt(event('om_first', '还有什么问题？'));
  assert.equal((await post(initial)).status, 401);
  assert.equal((await post(initial, sign(initial, Math.floor(Date.now() / 1_000) - 301))).status, 401);
  assert.equal((await post(initial + ' ', sign(initial))).status, 401);
  for (const rejected of [
    encrypt(event('om_elsewhere', '查状态', { chatId: 'oc_elsewhere' })),
    encrypt(event('om_otherbot', '查状态', { botId: 'ou_other' })),
  ]) assert.equal((await post(rejected, sign(rejected))).status, 200);
  assert.deepEqual(replies, []);

  const firstReply = once(received, 'om_first', { signal: AbortSignal.timeout(3_000) });
  assert.equal((await post(initial, sign(initial))).status, 200);
  assert.equal((await post(initial, sign(initial))).status, 200);
  assert.deepEqual(replies, []);
  allowFacts();
  await firstReply;
  factsGate = Promise.resolve();

  for (const [id, senderId] of [['om_followup', 'ou_alice'], ['om_otheruser', 'ou_bob']] as const) {
    const body = encrypt(event(id, '下一步呢？', { senderId }));
    const replied = once(received, id, { signal: AbortSignal.timeout(3_000) });
    assert.equal((await post(body, sign(body))).status, 200);
    await replied;
  }
  assert.deepEqual(replies, ['om_first', 'om_followup', 'om_otheruser']);
  assert.deepEqual(previous, [undefined, '还有什么问题？', undefined]);
});

test('群内问答读取平台巡检，屏蔽供应商原始诊断并回复原消息', async (t) => {
  env(t, { ...appEnv, ...modelEnv });
  const gatewaySummary = '第 1 次升级：通知 20 分钟无人确认。10 分钟内匹配 target 4 个，退化 3 个（并发耗尽 2 个），主备均退化，1 个状态源缺失、2 个过期；private-provider.invalid';
  configureOpsObservabilityPoolForTest({
    async query(sql, params) {
      if (/select\s+count\(\*\)::int total from public\.studio_alert_incidents/.test(sql)) {
        assert.equal(params?.[0], 'platform');
        return { rows: [{ total: 1 }] };
      }
      if (sql.includes('limit 10 offset 0')) {
        assert.equal(params?.[0], 'platform');
        return { rows: [{ alert_key: 'agent-model-target-degraded', severity: 'critical', status: 'open' }] };
      }
      if (sql.includes('as gateway_summary')) {
        assert.ok(sql.includes("tenant_id = 'platform'"));
        assert.ok(sql.includes("checked_at >= now() - interval '3 minutes'"));
        return { rows: [{ enabled: 10, active: 1, stale: 2, gateway_summary: gatewaySummary }] };
      }
      return { rows: [] };
    },
  });
  t.after(() => configureOpsObservabilityPoolForTest(null));

  const received = new EventTarget();
  const realFetch = globalThis.fetch;
  const events = createFeishuOpsEvents();
  const server = express().use(events.router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await events.drain();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  let prompt = '';
  let sent: { msg_type: string; content: string; uuid: string } | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const data = JSON.parse(String(init.body));
    if (url === GATEWAY) {
      prompt = data.messages[1].content;
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        assessment: '有 3 个 Target 退化', uncertainty: '仍有观测缺失', nextCheck: '核对状态源', evidenceIds: [3],
      }) } }] });
    }
    if (url.endsWith('/auth/v3/tenant_access_token/internal')) {
      return Response.json({ code: 0, tenant_access_token: 'test-tenant-token', expire: 3600 });
    }
    assert.equal(url, 'https://open.feishu.cn/open-apis/im/v1/messages/om_gateway/reply');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-tenant-token');
    sent = data;
    received.dispatchEvent(new Event('reply'));
    return Response.json({ code: 0 });
  });
  const body = encrypt(event('om_gateway', '模型 Target 现在怎样？'));
  const reply = once(received, 'reply', { signal: AbortSignal.timeout(3_000) });
  const response = await realFetch(`http://127.0.0.1:${address.port}/api/ops/integrations/feishu/events`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...sign(body) }, body,
  });
  assert.equal(response.status, 200);
  await reply;
  assert.match(prompt, /1 起进行中事故/);
  assert.match(prompt, /3 个退化，其中 2 个并发耗尽/);
  assert.doesNotMatch(prompt, /private-provider/);
  assert.equal(sent?.msg_type, 'text');
  assert.match(sent?.uuid ?? '', /^[a-f0-9]{32}$/);
  assert.match(JSON.parse(sent?.content ?? '{}').text, /有 3 个 Target 退化/);
});

const digestPool: ErrorDigestPool = { query: async (sql) => {
  if (sql.includes('from check_rows')) return { rows: [{ enabled: 12, active: 1, stale: 2 }] };
  if (sql.includes('current_incidents')) return { rows: [{ open_count: 1, critical_count: 1 }] };
  if (sql.includes('recent_errors')) return { rows: [{ total_events: 7 }] };
  if (sql.includes('from latest')) return { rows: [{ total: 5, errors: 1 }] };
  if (sql.includes('window_incidents')) return { rows: [{ opened: 2, resolved: 0, mttr_avg: null, mttr_p80: null }] };
  if (sql.includes('date_trunc')) return { rows: [] };
  if (sql.includes('studio_alert_notifications')) return { rows: [{ attempts: 2, delivered: 1, failed: 1 }] };
  throw new Error('Unexpected fixture query');
} };

const transition = {
  kind: 'resolved', key: 'api-5xx-spike', title: '应用错误激增',
  severity: 'warning', summary: '原卡片的事故摘要', at: NOON.toISOString(),
  durationMinutes: 12, successStreak: 3,
} as const;

function config() {
  return mergeAndValidateAlertConfig(DEFAULT_ALERT_CONFIG, {
    global: { notifyOnRecovery: true },
    notification: { enabled: true, shadowMode: false, channel: 'feishu', feishuWebhookUrl: REPORT_WEBHOOK },
  });
}

test('告警、日报和周报每次取当次证据，应用机器人以同一身份投递', async (t) => {
  env(t, { ...appEnv, ...modelEnv, RDK_FEISHU_APP_SEND_REPORTS: '1' });
  const prompts: string[] = [];
  const thinking: unknown[] = [];
  const cards: string[] = [];
  const ids = new Set<string>();
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url === GATEWAY) {
      prompts.push(body.messages[1].content);
      thinking.push(body.enable_thinking);
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        assessment: '优先核对现有告警', uncertainty: '根因仍待核实', nextCheck: '查看最近巡检', evidenceIds: [1, 2],
      }) } }] });
    }
    if (url.endsWith('/auth/v3/tenant_access_token/internal')) {
      assert.deepEqual(body, { app_id: APP_ID, app_secret: 'test-secret' });
      return Response.json({ code: 0, tenant_access_token: 'test-tenant-token', expire: 3600 });
    }
    assert.equal(url, 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-tenant-token');
    assert.equal(body.receive_id, CHAT_ID);
    assert.equal(body.msg_type, 'interactive');
    ids.add(body.uuid);
    cards.push(body.content);
    return Response.json({ code: 0 });
  });
  const daily = await collectDailyErrorDigest(digestPool, { now: NOON });
  const weekly = await collectWeeklyOpsDigest(digestPool, { now: NOON });
  assert.equal(weekly.weekly.incidents.mttrAvgMinutes, null);
  assert.equal((await deliverTransition(transition, config())).delivered, true);
  assert.equal((await deliverDailyErrorDigest(daily, config())).delivered, true);
  assert.equal((await deliverWeeklyOpsDigest(weekly, config())).delivered, true);
  assert.equal(prompts.length, 3);
  assert.deepEqual(thinking, [false, false, false]);
  assert.equal(cards.length, 3);
  assert.equal(ids.size, 3);
  for (const card of cards) {
    assert.ok(card.includes('AI 研判'));
    assert.ok(card.includes('优先核对现有告警'));
    assert.ok(card.includes('依据'));
  }
  assert.ok(cards[0]?.includes('20:06:44 北京时间'));
  assert.ok(prompts[0]?.includes('事故持续 12 分钟'));
  assert.ok(!prompts[0]?.includes('原卡片的事故摘要'));
  assert.ok(prompts[1]?.includes('24 小时'));
  assert.ok(prompts[2]?.includes('168 小时'));
  assert.ok(!prompts[2]?.includes('平均恢复时间'));
});

test('网关引用不存在的事实时，原 Webhook 卡照常发送并标明研判不可用', async (t) => {
  env(t, { ...modelEnv, RDK_FEISHU_APP_SEND_REPORTS: undefined });
  let webhookCard: string | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === GATEWAY) return Response.json({ choices: [{ message: { content: JSON.stringify({
      assessment: '无根据的结论', uncertainty: '待核实', nextCheck: '检查告警', evidenceIds: [999],
    }) } }] });
    assert.equal(url, REPORT_WEBHOOK);
    webhookCard = String(init.body);
    return Response.json({ code: 0 });
  });
  assert.equal((await deliverTransition(transition, config())).delivered, true);
  assert.match(webhookCard ?? '', /本次未生成 AI 研判/);
  assert.doesNotMatch(webhookCard ?? '', /无根据的结论/);
});

test('默认时限的研判对网关 5xx 重试一次，告警的紧凑时限内不重试', async (t) => {
  env(t, modelEnv);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return calls > 1
      ? Response.json({ choices: [{ message: { content: JSON.stringify({
        assessment: '告警仍在持续', uncertainty: '根因待核实', nextCheck: '查看最近巡检', evidenceIds: [1],
      }) } }] })
      : new Response('bad gateway', { status: 502 });
  });
  assert.equal((await analyzeFeishuOps({ facts: ['1 起事故'] })).status, 'available');
  assert.equal(calls, 2);
  calls = 0;
  assert.deepEqual(
    await analyzeFeishuOps({ facts: ['1 起事故'], timeoutMs: 8_000 }),
    { status: 'unavailable', reason: '模型请求失败或超时' },
  );
  assert.equal(calls, 1);
});

test('网关未启用时，AI 研判明确降级且不发模型请求', async (t) => {
  env(t, { RDK_COPILOT_MODEL_ENABLED: undefined });
  const fetch = t.mock.method(globalThis, 'fetch');
  assert.deepEqual(await analyzeFeishuOps({ facts: ['1 起事故'] }), { status: 'unavailable', reason: '模型研判未启用' });
  assert.equal(fetch.mock.callCount(), 0);
});
