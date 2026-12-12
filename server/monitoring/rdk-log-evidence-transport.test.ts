import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { ModelChatError } from '../model-chat-port.js';
import { callRdkLogGateway, callRdkLogGatewayCompletion } from './rdk-log-evidence.js';

type Target = { baseUrl: string; model: string; apiKey: string };
type Fetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;
type Sent = { url: string; method?: string; headers: Record<string, string>; body: string; redirect?: RequestInit['redirect']; hasSignal: boolean };
type Responder = (signal: AbortSignal) => Response | Promise<Response>;
type Outcome<T> = { ok: true; value: T } | { ok: false; message: string; error: Error };

const LIMIT = 1024 * 1024;
const target: Target = { baseUrl: 'https://fixture.example/v1', model: 'fixture-alias', apiKey: 'fixture-service-key' };
const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'synthetic' }];

/** Reference copy of the hand-rolled sender rdk-log-evidence.ts used before the model chat port. Test-only. */
async function reference(target: Target, messages: Array<{ role: string; content: string }>, fetcher: Fetch): Promise<{ model: string; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetcher(`${target.baseUrl}/chat/completions`, { method: 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${target.apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ model: target.model, messages, stream: false, temperature: 0.2, max_tokens: 3000 }), signal: controller.signal });
    if (!response.ok) { await response.body?.cancel(); throw new Error('rdk_log_gateway_http_error'); }
    if (Number(response.headers.get('content-length')) > LIMIT) { await response.body?.cancel(); throw new Error('rdk_log_gateway_body_limit'); }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('rdk_log_gateway_empty_response');
    const chunks: Uint8Array[] = []; let bytes = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > LIMIT) { await reader.cancel(); throw new Error('rdk_log_gateway_body_limit'); }
        chunks.push(next.value);
      }
    } finally { reader.releaseLock(); }
    const json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: unknown; choices?: Array<{ message?: { content?: unknown }; text?: unknown }> };
    const content = json.choices?.[0]?.message?.content ?? json.choices?.[0]?.text;
    if (typeof content !== 'string' || !content.trim()) throw new Error('rdk_log_gateway_empty_response');
    const model = typeof json.model === 'string' && json.model.trim() && json.model.length <= 120 && !/[\x00-\x1f\x7f]/.test(json.model) ? json.model.trim() : target.model;
    return { model, text: content };
  } finally { clearTimeout(timer); }
}

function recorder(sent: Sent[], respond: Responder): Fetch {
  return async (url, init = {}) => {
    sent.push({
      url: String(url),
      method: init.method,
      headers: { ...(init.headers as Record<string, string>) },
      body: String(init.body),
      redirect: init.redirect,
      hasSignal: init.signal instanceof AbortSignal,
    });
    return respond(init.signal as AbortSignal);
  };
}

async function outcome<T>(run: () => Promise<T>): Promise<Outcome<T>> {
  return run().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : String(error), error: error instanceof Error ? error : new Error(String(error)) }),
  );
}

async function same(title: string, respond: Responder, unmapped?: (reference: Error, converted: Error) => void): Promise<void> {
  const expectedSent: Sent[] = [];
  const expected = await outcome(() => reference(target, messages, recorder(expectedSent, respond)));
  const actualSent: Sent[] = [];
  const actual = await outcome(() => callRdkLogGatewayCompletion(target, messages, recorder(actualSent, respond)));
  assert.deepEqual(actualSent, expectedSent, title);
  if (expected.ok) { assert.deepEqual(actual, expected, title); return; }
  if (actual.ok) assert.fail(`${title}: expected a rejection, got ${JSON.stringify(actual.value)}`);
  if (actual.message === expected.message) return;
  assert.ok(unmapped, `${title}: ${expected.message} became ${actual.message}`);
  unmapped!(expected.error, actual.error);
}

test('callRdkLogGatewayCompletion keeps the wire format, limits and error codes of the hand-rolled sender it replaced', async () => {
  const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });
  const content = (text: string, model?: unknown) => ({ model, choices: [{ message: { content: text } }] });
  let cancelled = 0;
  const oversize = (onCancel?: () => void): ReadableStream<Uint8Array> => new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(LIMIT + 1)); },
    cancel: onCancel,
  });
  const envelope = JSON.stringify({ choices: [{ message: { content: '' } }] }).length;

  await same('returns the text with the served model', () => json(content('{"ok":true}', 'served-model')));
  await same('keeps the configured alias when no model is echoed', () => json(content('{"ok":true}')));
  await same('drops a served model that contains control characters', () => json(content('{"ok":true}', 'bad\nmodel')));
  await same('drops a served model that is too long', () => json(content('{"ok":true}', 'm'.repeat(121))));
  await same('falls back to legacy choices[0].text', () => json({ choices: [{ text: 'legacy' }] }));
  await same('treats blank content as empty', () => json(content('   ')));
  await same('reports missing choices', () => json({}));
  await same('treats structured content as empty', () => json({ choices: [{ message: { content: [{ type: 'text', text: 'x' }] } }] }));
  await same('reports an http failure without the upstream body', () => new Response('sensitive upstream body', { status: 401 }));
  await same('reports a server failure', () => new Response(null, { status: 503 }));
  await same('rejects a declared oversize', () => new Response('body', { headers: { 'content-length': String(LIMIT + 1) } }));
  await same('rejects a streamed oversize and cancels it', () => new Response(oversize(() => { cancelled++; })));
  await same('accepts a body exactly at the limit', () => new Response(JSON.stringify({ choices: [{ message: { content: 'x'.repeat(LIMIT - envelope) } }] })));
  await same('reports a missing body as empty', () => new Response(null, { status: 200 }));
  await same('propagates an unparseable body', () => new Response('{invalid'), (reference, converted) => {
    assert.ok(reference instanceof SyntaxError);
    assert.ok(converted instanceof ModelChatError);
    assert.equal(converted.code, 'invalid_json');
    assert.ok(converted.cause instanceof SyntaxError);
  });
  await same('propagates a failed exchange', () => Promise.reject(new TypeError('fetch failed')), (reference, converted) => {
    assert.ok(reference instanceof TypeError);
    assert.ok(converted instanceof ModelChatError);
    assert.equal(converted.code, 'transport');
    assert.ok(converted.cause instanceof TypeError);
    assert.equal((converted.cause as Error).message, reference.message);
  });
  assert.equal(cancelled, 2);
});

test('callRdkLogGateway uses the global fetch looked up at call time when no fetcher is given', async (t: TestContext) => {
  const sent: Sent[] = [];
  t.mock.method(globalThis, 'fetch', recorder(sent, () => new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }))));
  assert.equal(await callRdkLogGateway(target, [{ role: 'user', content: 'synthetic' }]), '{"ok":true}');
  assert.deepEqual(sent, [{
    url: 'https://fixture.example/v1/chat/completions',
    method: 'POST',
    headers: { authorization: 'Bearer fixture-service-key', 'content-type': 'application/json', accept: 'application/json' },
    body: '{"model":"fixture-alias","messages":[{"role":"user","content":"synthetic"}],"stream":false,"temperature":0.2,"max_tokens":3000}',
    redirect: 'error',
    hasSignal: true,
  }]);
});
