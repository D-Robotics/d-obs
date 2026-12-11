import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { Router, raw, type Request } from 'express';
import { formatBeijingTimestamp } from './alert-time-format.js';
import { analyzeFeishuOps, feishuGatewayTargetFact, feishuOpsAnalysisText, knownFeishuRuleTitle } from './feishu-ops-analysis.js';
import { configuredFeishuApp, replyAsFeishuApp } from './feishu-ops-app.js';
import { listOpsIncidents } from './observability-store.js';
import { getOpsObservabilityPool } from './ops-observability-pool.js';
import { sanitizeOpsSummary } from './ops-event-store.js';

const EVENT_PATH = '/api/ops/integrations/feishu/events';
const SEEN_FOR_MS = 6 * 60 * 60_000;
const CONTEXT_FOR_MS = 30 * 60_000;
const MAX_ACTIVE = 4;

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function equal(expected: string, value: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(value);
  return left.length === right.length && timingSafeEqual(left, right);
}

function validSignature(req: Request, body: Buffer, encryptKey: string, now: number): boolean {
  const timestamp = req.header('X-Lark-Request-Timestamp') ?? '';
  const nonce = req.header('X-Lark-Request-Nonce') ?? '';
  const signature = req.header('X-Lark-Signature') ?? '';
  if (!/^\d{10}$/.test(timestamp) || Math.abs(now - Number(timestamp) * 1_000) > 5 * 60_000
    || !nonce || nonce.length > 256 || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const expected = createHash('sha256').update(timestamp + nonce + encryptKey).update(body).digest('hex');
  return equal(expected, signature);
}

function decryptFeishuEvent(body: Buffer, key: string) {
  const envelope = object(JSON.parse(body.toString('utf8')));
  const bytes = Buffer.from(string(envelope?.encrypt), 'base64');
  if (bytes.length < 32 || bytes.length % 16 !== 0) return undefined;
  const decipher = createDecipheriv('aes-256-cbc', createHash('sha256').update(key).digest(), bytes.subarray(0, 16));
  return object(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(16)), decipher.final()]).toString('utf8')));
}

function parseMention(body: Record<string, unknown>, chatId: string, botOpenId: string) {
  const event = object(body.event);
  const message = object(event?.message);
  const sender = object(event?.sender);
  const senderId = string(object(sender?.sender_id)?.open_id);
  const messageId = string(message?.message_id);
  if (!/^ou_[a-zA-Z0-9]{1,80}$/.test(senderId) || !/^om_[a-zA-Z0-9]{1,100}$/.test(messageId)
    || sender?.sender_type !== 'user' || message?.chat_type !== 'group'
    || message.chat_id !== chatId || message.message_type !== 'text') return null;
  const mentions = Array.isArray(message.mentions) ? message.mentions.map(object) : [];
  let text = '';
  try {
    text = string(object(JSON.parse(string(message.content)))?.text);
  } catch {
    return null;
  }
  if (!mentions.some((mention) => {
    const key = string(mention?.key);
    return /^@_user_\d+$/.test(key) && object(mention?.id)?.open_id === botOpenId && text.includes(key);
  })) return null;
  const question = sanitizeOpsSummary(text.replace(/@_user_\d+/g, ''), 600);
  return { messageId, senderId, question };
}

async function readCurrentFacts(): Promise<string[]> {
  const { incidents, total } = await listOpsIncidents({ tenantScope: 'platform', state: 'active', limit: 10 });
  const facts = [
    `查询于 ${formatBeijingTimestamp(new Date().toISOString())}。平台事故台账有 ${total} 起进行中事故，包含待确认、处理中和静默状态。`,
  ];
  const pool = await getOpsObservabilityPool();
  const checks = await pool.query(`
    select count(*)::int as enabled,
           count(*) filter (where active and checked_at >= now() - interval '3 minutes')::int as active,
           count(*) filter (where checked_at < now() - interval '3 minutes')::int as stale,
           max(summary) filter (where alert_key = 'agent-model-target-degraded'
             and checked_at >= now() - interval '3 minutes') as gateway_summary
    from public.studio_alert_checks
    where tenant_id = 'platform' and enabled
  `).then((result) => result.rows[0]).catch(() => undefined);
  facts.push(checks && Number(checks.enabled) > 0
    ? `平台巡检启用 ${Number(checks.enabled)} 项，其中 ${Number(checks.active)} 项有近 3 分钟内的触发记录，${Number(checks.stale)} 项超过 3 分钟未更新。`
    : '本次没有可用的平台巡检记录。');
  const gatewayFact = feishuGatewayTargetFact(string(checks?.gateway_summary));
  if (gatewayFact) facts.push(gatewayFact);
  if (total > incidents.length) facts.push(`以下仅核对最近更新的 ${incidents.length} 起事故。`);
  const statuses: Record<string, string> = { open: '待确认', acknowledged: '已确认', silenced: '已静默' };
  for (const incident of incidents) {
    const title = knownFeishuRuleTitle(incident.key);
    if (!title) continue;
    facts.push(`${title}，${incident.severity === 'critical' ? '严重' : '警告'}，${statuses[incident.status] ?? '进行中'}${incident.lastSeenAt ? `，最近一次记录 ${formatBeijingTimestamp(incident.lastSeenAt)}` : ''}。`);
  }
  return facts;
}

type Turn = { question: string; answer: string; startedAt: number };
type EventDependencies = {
  currentFacts: typeof readCurrentFacts;
  analyze: typeof analyzeFeishuOps;
  reply: typeof replyAsFeishuApp;
};

export function createFeishuOpsEvents(dependencies: EventDependencies = {
  currentFacts: readCurrentFacts, analyze: analyzeFeishuOps, reply: replyAsFeishuApp,
}) {
  const router = Router();
  const seen = new Map<string, number>();
  const turns = new Map<string, Turn>();
  const active = new Set<Promise<void>>();
  let draining = false;

  router.post(EVENT_PATH, raw({ type: 'application/json', limit: '128kb', inflate: false }), (req, res) => {
    const app = configuredFeishuApp();
    const encryptKey = process.env.RDK_FEISHU_ENCRYPT_KEY?.trim() ?? '';
    const verificationToken = process.env.RDK_FEISHU_VERIFICATION_TOKEN?.trim() ?? '';
    const botOpenId = process.env.RDK_FEISHU_BOT_OPEN_ID?.trim() ?? '';
    if (!app || !encryptKey || !verificationToken || !/^ou_[a-zA-Z0-9]+$/.test(botOpenId)) {
      res.sendStatus(404);
      return;
    }
    const now = Date.now();
    const rawBody: unknown = req.body;
    if (!Buffer.isBuffer(rawBody)) {
      res.sendStatus(400);
      return;
    }
    const signed = validSignature(req, rawBody, encryptKey, now);
    if (!signed && req.header('X-Lark-Signature') !== undefined) {
      res.sendStatus(401);
      return;
    }
    let body: ReturnType<typeof decryptFeishuEvent>;
    try {
      body = decryptFeishuEvent(rawBody, encryptKey);
    } catch {
      res.sendStatus(401);
      return;
    }
    if (!body) {
      res.sendStatus(401);
      return;
    }
    if (body.type === 'url_verification') {
      const challenge = string(body.challenge);
      if (!challenge || challenge.length > 512 || !equal(verificationToken, string(body.token))) res.sendStatus(401);
      else res.json({ challenge });
      return;
    }
    const header = object(body.header);
    if (!signed || body.schema !== '2.0' || header?.app_id !== app.appId
      || !equal(verificationToken, string(header?.token))) {
      res.sendStatus(401);
      return;
    }
    const mention = header?.event_type === 'im.message.receive_v1' ? parseMention(body, app.chatId, botOpenId) : null;
    if (!mention) {
      res.json({});
      return;
    }

    for (const [key, expiry] of seen) if (expiry <= now) seen.delete(key);
    for (const [key, turn] of turns) if (turn.startedAt + CONTEXT_FOR_MS <= now) turns.delete(key);
    const deliveryKey = `${app.appId}:${mention.messageId}`;
    if (seen.has(deliveryKey)) {
      res.json({});
      return;
    }
    if (draining || active.size >= MAX_ACTIVE || seen.size >= 4_096) {
      res.sendStatus(503);
      return;
    }

    const conversation = `${app.appId}:${app.chatId}:${mention.senderId}`;
    const previous = turns.get(conversation);
    seen.set(deliveryKey, now + SEEN_FOR_MS);
    res.json({});
    const task = (async () => {
      let reply = '可以问我「现在哪些告警还在处理？」';
      let assessment: string | undefined;
      if (mention.question) {
        let facts: string[] | undefined;
        try {
          facts = await dependencies.currentFacts();
        } catch {
          reply = '当前无法读取平台事故台账，请稍后再试或在 d-obs 看板查询。';
        }
        if (facts) {
          const analysis = await dependencies.analyze({ facts, question: mention.question, previous });
          reply = analysis.status === 'available'
            ? `AI 研判\n${feishuOpsAnalysisText(analysis)}`
            : `${feishuOpsAnalysisText(analysis)}\n当前台账\n${facts.join('\n')}`;
          if (analysis.status === 'available') assessment = analysis.assessment;
        }
      }
      const first = await dependencies.reply(app, mention.messageId, reply);
      const result = first.ok || (first.status != null && first.status < 500 && first.status !== 429)
        ? first : await dependencies.reply(app, mention.messageId, reply);
      if (!result.ok) {
        console.warn('[feishu-ops] reply delivery failed');
        return;
      }
      if (assessment && (turns.get(conversation)?.startedAt ?? 0) <= now) {
        turns.delete(conversation);
        if (turns.size >= 256) turns.delete(turns.keys().next().value ?? '');
        turns.set(conversation, { question: mention.question, answer: assessment, startedAt: now });
      }
    })().catch(() => console.warn('[feishu-ops] reply processing failed'));
    active.add(task);
    void task.finally(() => active.delete(task));
  });

  return {
    router,
    async drain() {
      draining = true;
      if (!active.size) return;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([Promise.allSettled(active), new Promise<void>((resolve) => { timeout = setTimeout(resolve, 5_000); })]);
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}
