import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { preflightGatewayTarget, type GatewayTargetPreflightResult } from './gateway-admin-client.js';

type Target = { baseUrl: string; model: string; apiKey: string };
type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;
type Sent = { url: string; method?: string; headers: Record<string, string>; body: string; redirect?: RequestInit['redirect']; hasSignal: boolean };
type Responder = (signal: AbortSignal) => Response | Promise<Response>;

const LIMIT = 64 * 1024;
const target: Target = { baseUrl: 'https://provider.example/v1', model: 'provider-model', apiKey: 'fixture-upstream-key' };
const requestBody = '{"model":"provider-model","messages":[{"role":"user","content":"模型池替换前预探测，只回复\\"ok\\"。"}],"stream":false,"temperature":0,"max_tokens":8}';

/** Reference copies of preflightGatewayTarget and its bounded reader as hand-rolled before the model chat port. Test-only. */
async function referenceRead(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error('响应过大');
  }
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value;
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('响应过大');
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

async function reference(target: Target, timeoutMs: number, fetchImpl: Fetch): Promise<GatewayTargetPreflightResult> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const boundedTimeout = Math.max(1_000, Math.min(30_000, Math.round(timeoutMs)));
  const timer = setTimeout(() => controller.abort(), boundedTimeout);
  let chatUrl: URL;
  try {
    chatUrl = new URL(target.baseUrl.replace(/\/$/, ''));
    if (/\/chat\/completions\/?$/i.test(chatUrl.pathname)) {
      // already the completions endpoint
    } else if (/\/models\/?$/i.test(chatUrl.pathname)) {
      chatUrl.pathname = chatUrl.pathname.replace(/\/models\/?$/i, '/chat/completions');
    } else {
      chatUrl.pathname = `${chatUrl.pathname.replace(/\/$/, '')}/chat/completions`;
    }
  } catch {
    clearTimeout(timer);
    return { ok: false, status: null, elapsedMs: 0, errorCategory: 'invalid_response' };
  }
  try {
    const response = await fetchImpl(chatUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${target.apiKey}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        model: target.model,
        messages: [{ role: 'user', content: '模型池替换前预探测，只回复"ok"。' }],
        stream: false,
        temperature: 0,
        max_tokens: 8,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      return { ok: false, status: response.status, elapsedMs: Date.now() - startedAt, errorCategory: 'http' };
    }
    const text = await referenceRead(response, LIMIT);
    let sample = '';
    try {
      const json = JSON.parse(text) as { choices?: Array<{ message?: { content?: unknown }; text?: unknown }> };
      const choice = json.choices?.[0];
      const content = choice?.message?.content ?? choice?.text;
      sample = (typeof content === 'string' ? content : '').slice(0, 40);
    } catch {
      return { ok: false, status: response.status, elapsedMs: Date.now() - startedAt, errorCategory: 'invalid_response' };
    }
    return { ok: true, status: response.status, elapsedMs: Date.now() - startedAt, sample };
  } catch {
    const aborted = controller.signal.aborted;
    return { ok: false, status: null, elapsedMs: Date.now() - startedAt, errorCategory: aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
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

test('preflightGatewayTarget keeps the endpoint resolution, result categories and limits of the hand-rolled probe it replaced', async (t: TestContext) => {
  const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });
  const content = (text: string): unknown => ({ choices: [{ message: { content: text } }] });
  const abortable: Responder = (signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); });
  const envelope = JSON.stringify({ choices: [{ message: { content: '' } }] }).length;
  let handler: Fetch = async () => { throw new Error('no responder installed'); };
  t.mock.method(globalThis, 'fetch', (url: string | URL, init?: RequestInit) => handler(url, init));

  const scenarios: Array<{ title: string; target?: Target; timeoutMs?: number; respond: Responder; minElapsedMs?: number }> = [
    { title: 'probes a versioned base URL and caps the sample', target: { ...target, baseUrl: 'https://provider.example/v1' }, respond: () => json(content('x'.repeat(60))) },
    { title: 'accepts an answer without visible text as long as the endpoint responds', respond: () => json({}) },
    { title: 'reads the legacy choices[0].text sample', respond: () => json({ choices: [{ text: 'legacy answer' }] }) },
    { title: 'trims one trailing slash', target: { ...target, baseUrl: 'https://provider.example/v1/' }, respond: () => json(content('ok')) },
    { title: 'posts to the root of a bare host', target: { ...target, baseUrl: 'https://provider.example' }, respond: () => json(content('ok')) },
    { title: 'keeps a base URL that already is the endpoint', target: { ...target, baseUrl: 'https://provider.example/v1/chat/completions' }, respond: () => json(content('ok')) },
    { title: 'keeps a base URL that already is the endpoint with a trailing slash', target: { ...target, baseUrl: 'https://provider.example/v1/chat/completions/' }, respond: () => json(content('ok')) },
    { title: 'swaps a models URL for the completions endpoint', target: { ...target, baseUrl: 'https://provider.example/v1/models' }, respond: () => json(content('ok')) },
    { title: 'swaps a models URL case-insensitively', target: { ...target, baseUrl: 'https://provider.example/V1/MODELS/' }, respond: () => json(content('ok')) },
    { title: 'lets the URL parser normalise scheme, case and default port', target: { ...target, baseUrl: 'HTTPS://Provider.Example:443/v1' }, respond: () => json(content('ok')) },
    { title: 'keeps a query string', target: { ...target, baseUrl: 'https://provider.example/v1?route=x' }, respond: () => json(content('ok')) },
    { title: 'reports an http failure with its status', respond: () => new Response('private upstream detail', { status: 401 }) },
    { title: 'reports a server failure with its status', respond: () => new Response(null, { status: 503 }) },
    { title: 'reports a redirect as an http failure', respond: () => new Response(null, { status: 302 }) },
    { title: 'reports an unparseable body', respond: () => new Response('{invalid') },
    { title: 'reports an empty body', respond: () => new Response('') },
    { title: 'reports a missing body', respond: () => new Response(null, { status: 200 }) },
    { title: 'reports a declared oversize as a network failure without a status', respond: () => new Response('body', { headers: { 'content-length': String(LIMIT + 1) } }) },
    { title: 'reports a streamed oversize as a network failure without a status', respond: () => new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(LIMIT + 1)); } })) },
    { title: 'accepts a body exactly at the limit', respond: () => new Response(JSON.stringify({ choices: [{ message: { content: 'x'.repeat(LIMIT - envelope) } }] })) },
    { title: 'reports a failed exchange as a network error', respond: () => Promise.reject(new TypeError('fetch failed')) },
    { title: 'reports a deadline that was clamped up to one second', respond: abortable, timeoutMs: 100, minElapsedMs: 950 },
  ];

  for (const scenario of scenarios) {
    const probed = scenario.target ?? target;
    const timeoutMs = scenario.timeoutMs ?? 15_000;
    const expectedSent: Sent[] = [];
    const expected = await reference(probed, timeoutMs, recorder(expectedSent, scenario.respond));
    const actualSent: Sent[] = [];
    handler = recorder(actualSent, scenario.respond);
    const actual = await preflightGatewayTarget(probed, timeoutMs);
    assert.deepEqual(actualSent, expectedSent, scenario.title);
    const { elapsedMs: expectedElapsed, ...expectedRest } = expected;
    const { elapsedMs: actualElapsed, ...actualRest } = actual;
    assert.deepEqual(actualRest, expectedRest, scenario.title);
    assert.ok(Number.isFinite(actualElapsed) && actualElapsed >= 0, scenario.title);
    if (scenario.minElapsedMs !== undefined) assert.ok(expectedElapsed >= scenario.minElapsedMs && actualElapsed >= scenario.minElapsedMs, `${scenario.title}: ${expectedElapsed}/${actualElapsed}`);
  }
});

test('preflightGatewayTarget sends one bounded completion with the upstream credential and reports an unusable base URL before any request', async (t: TestContext) => {
  const sent: Sent[] = [];
  t.mock.method(globalThis, 'fetch', recorder(sent, () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }))));
  const { elapsedMs, ...result } = await preflightGatewayTarget(target);
  assert.deepEqual(result, { ok: true, status: 200, sample: 'ok' });
  assert.ok(Number.isFinite(elapsedMs) && elapsedMs >= 0);
  assert.deepEqual(sent, [{
    url: 'https://provider.example/v1/chat/completions',
    method: 'POST',
    headers: { authorization: 'Bearer fixture-upstream-key', 'content-type': 'application/json', accept: 'application/json' },
    body: requestBody,
    redirect: undefined,
    hasSignal: true,
  }]);
  sent.length = 0;
  assert.deepEqual(await preflightGatewayTarget({ ...target, baseUrl: 'not a url' }), { ok: false, status: null, elapsedMs: 0, errorCategory: 'invalid_response' });
  assert.deepEqual(sent, []);
});
