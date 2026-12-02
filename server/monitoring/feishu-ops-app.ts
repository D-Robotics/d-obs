import { createHash } from 'node:crypto';

const FEISHU_API = 'https://open.feishu.cn/open-apis';

type FeishuApp = { appId: string; appSecret: string; chatId: string };
type FeishuResult = { ok: boolean; status?: number; error?: string };

export function configuredFeishuApp(): FeishuApp | null {
  const appId = process.env.RDK_FEISHU_APP_ID?.trim() ?? '';
  const appSecret = process.env.RDK_FEISHU_APP_SECRET?.trim() ?? '';
  const chatId = process.env.RDK_FEISHU_CHAT_ID?.trim() ?? '';
  return /^cli_[a-zA-Z0-9]+$/.test(appId) && appSecret && /^oc_[a-zA-Z0-9]+$/.test(chatId)
    ? { appId, appSecret, chatId } : null;
}

export function feishuAppReportTarget(): FeishuApp | null {
  return process.env.RDK_FEISHU_APP_SEND_REPORTS === '1' ? configuredFeishuApp() : null;
}

async function feishuPost(path: string, body: object, token?: string) {
  const response = await fetch(`${FEISHU_API}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  const data = await response.json().catch(() => null) as {
    code?: number;
    tenant_access_token?: string;
    expire?: number;
  } | null;
  return { response, data };
}

let cachedToken: { appId: string; secretHash: string; token: string; expiresAt: number } | undefined;

async function tenantToken(app: FeishuApp): Promise<string | FeishuResult> {
  const secretHash = createHash('sha256').update(app.appSecret).digest('hex');
  if (cachedToken?.appId === app.appId && cachedToken.secretHash === secretHash
    && cachedToken.expiresAt > Date.now()) return cachedToken.token;
  const { response, data } = await feishuPost('/auth/v3/tenant_access_token/internal', {
    app_id: app.appId, app_secret: app.appSecret,
  });
  if (!response.ok || data?.code !== 0 || !data.tenant_access_token) {
    return { ok: false, status: response.status, error: 'feishu_app_token_failed' };
  }
  if (typeof data.expire === 'number' && Number.isFinite(data.expire)) {
    cachedToken = { appId: app.appId, secretHash, token: data.tenant_access_token, expiresAt: Date.now() + Math.max(0, data.expire - 60) * 1_000 };
  }
  return data.tenant_access_token;
}

export function feishuDeliveryId(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

async function sendFeishuMessage(app: FeishuApp, path: string, body: object): Promise<FeishuResult> {
  try {
    const token = await tenantToken(app);
    if (typeof token !== 'string') return token;
    const { response, data } = await feishuPost(path, body, token);
    if (response.status === 401 && cachedToken?.token === token) cachedToken = undefined;
    if (response.ok && data?.code === 0) return { ok: true, status: response.status };
    return {
      ok: false,
      status: data?.code === 230020 ? 429 : response.status,
      error: typeof data?.code === 'number' && data.code !== 0 ? `feishu_${data.code}` : 'feishu_app_delivery_failed',
    };
  } catch {
    return { ok: false, error: 'feishu_app_transport_failed' };
  }
}

export function sendFeishuAppCard(app: FeishuApp, card: Record<string, unknown>, deliveryId: string): Promise<FeishuResult> {
  return sendFeishuMessage(app, '/im/v1/messages?receive_id_type=chat_id', {
    receive_id: app.chatId,
    msg_type: 'interactive',
    content: JSON.stringify(card),
    uuid: feishuDeliveryId(deliveryId),
  });
}

export function replyAsFeishuApp(app: FeishuApp, messageId: string, text: string): Promise<FeishuResult> {
  return sendFeishuMessage(app, `/im/v1/messages/${encodeURIComponent(messageId)}/reply`, {
    msg_type: 'text',
    content: JSON.stringify({ text: text.replace(/[<>]/g, (character) => character === '<' ? '‹' : '›') }),
    uuid: feishuDeliveryId(`reply:${messageId}`),
  });
}
