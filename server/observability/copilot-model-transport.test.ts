import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { callGatewayChat } from './copilot-model.js';

type Target = { baseUrl: string; model: string; apiKey: string };
type Options = { maxTokens?: number; retryTransient?: boolean; thinking?: boolean };
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Sent = { url: string; method?: string; headers: Record<string, string>; body: string; redirect?: RequestInit['redirect']; hasSignal: boolean };
type Responder = (signal: AbortSignal) => Response | Promise<Response>;
type Outcome<T> = { ok: true; value: T } | { ok: false; message: string; error: Error };

/** Reference copy of the hand-rolled sender copilot-model.ts used before the model chat port. Test-only. */
async function referenceOnce(target: Target, messages: Array<{ role: string; content: string }>, timeoutMs: number, options: Options, fetchImpl: Fetch): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${target.baseUrl.replace(/\/$/, '')}/chat/completions`;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${target.apiKey}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        model: target.model,
        messages,
        stream: false,
        temperature: 0.2,
        max_tokens: options.maxTokens ?? 1_200,
        ...(options.thinking === false ? { enable_thinking: false } : {}),
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`gateway_http_${response.status}`);
    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
    };
    const choice = json.choices?.[0];
    const content = choice?.message?.content ?? choice?.text;
    if (typeof content !== 'string' || !content.trim()) throw new Error('gateway_empty_response');
    return content;
  } finally {
    clearTimeout(timer);
  }
}

async function reference(target: Target, messages: Array<{ role: string; content: string }>, timeoutMs: number, options: Options, fetchImpl: Fetch, logs: unknown[]): Promise<string> {
  const attempts = options.retryTransient ? 2 : 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = Date.now();
    try { return await referenceOnce(target, messages, timeoutMs, options, fetchImpl); }
    catch (error) {
      const raw = error instanceof Error ? error.message : '';
      const code = /^gateway_http_[0-9]{3}$/.test(raw) || raw === 'gateway_empty_response' ? raw
        : error instanceof Error && error.name === 'AbortError' ? 'gateway_timeout' : 'gateway_transport_error';
      const transient = /^gateway_http_(429|5[0-9]{2})$/.test(code) || ['gateway_timeout','gateway_transport_error','gateway_empty_response'].includes(code);
      logs.push({ code, attempt, elapsedMs: Date.now() - started, retrying: transient && attempt < attempts });
      if (!transient || attempt === attempts) throw new Error(code);
    }
  }
  throw new Error('gateway_transport_error');
}

function recorder(sent: Sent[], respond: Responder): Fetch {
  return async (url, init = {}) => {
    sent.push({
      url,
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

function withoutElapsed(record: Record<string, unknown>): Record<string, unknown> {
  const { elapsedMs, ...rest } = record;
  void elapsedMs;
  return rest;
}

test('callGatewayChat keeps the wire format, retry behaviour and error codes of the hand-rolled sender it replaced', async (t: TestContext) => {
  const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });
  const content = (text: string) => ({ choices: [{ message: { content: text } }] });
  const abortable: Responder = (signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); });
  const stalls: Responder = (signal) => new Response(new ReadableStream({
    start(controller) { signal.addEventListener('abort', () => controller.error(signal.reason)); },
  }));
  const base: Target = { baseUrl: 'https://gateway.example.test/v1', model: 'frontend-model', apiKey: 'fixture-key' };
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'user' }];
  let handler: Fetch = async () => { throw new Error('no responder installed'); };
  t.mock.method(globalThis, 'fetch', (url: string, init?: RequestInit) => handler(url, init));
  const warnLogs: unknown[][] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnLogs.push(args); });

  const scenarios: Array<{ title: string; respond: Responder; options?: Options; timeoutMs?: number; target?: Target }> = [
    { title: 'returns the first choice content', respond: () => json(content('ok')) },
    { title: 'falls back to legacy choices[0].text', respond: () => json({ choices: [{ text: 'legacy' }] }) },
    { title: 'treats reasoning-only output as empty', respond: () => json({ choices: [{ message: { reasoning_content: 'r'.repeat(250), content: '' } }] }) },
    { title: 'retries an empty answer once', respond: () => json(content('   ')), options: { retryTransient: true } },
    { title: 'reports missing choices', respond: () => json({}) },
    { title: 'reports a 500 with its status and no upstream detail', respond: () => json({ error: 'private upstream detail' }, 500) },
    { title: 'retries a 429', respond: () => new Response('slow down', { status: 429 }), options: { retryTransient: true } },
    { title: 'never retries a 400', respond: () => new Response(null, { status: 400 }), options: { retryTransient: true } },
    { title: 'reports a redirect status as an http failure', respond: () => new Response(null, { status: 302 }) },
    { title: 'treats an unparseable body as a transport failure', respond: () => new Response('{invalid', { status: 200 }) },
    { title: 'retries a timeout', respond: abortable, options: { retryTransient: true }, timeoutMs: 20 },
    { title: 'applies the deadline while reading the body', respond: stalls, timeoutMs: 20 },
    { title: 'retries a network failure', respond: () => Promise.reject(new TypeError('fetch failed')), options: { retryTransient: true } },
    { title: 'sends the caller token budget', respond: () => json(content('ok')), options: { maxTokens: 4_096 } },
    { title: 'disables thinking only on request', respond: () => json(content('ok')), options: { thinking: false } },
    { title: 'leaves thinking untouched when it is not switched off', respond: () => json(content('ok')), options: { thinking: true } },
    { title: 'tolerates one trailing slash on the base URL', target: { ...base, baseUrl: 'https://gateway.example.test/v1/' }, respond: () => json(content('ok')) },
    { title: 'posts to the root of a bare host', target: { ...base, baseUrl: 'http://127.0.0.1:3100' }, respond: () => json(content('ok')) },
  ];

  for (const scenario of scenarios) {
    const target = scenario.target ?? base;
    const options = scenario.options ?? {};
    const timeoutMs = scenario.timeoutMs ?? 1_000;
    const expectedSent: Sent[] = [];
    const expectedLogs: unknown[] = [];
    const expected = await outcome(() => reference(target, messages, timeoutMs, options, recorder(expectedSent, scenario.respond), expectedLogs));
    const actualSent: Sent[] = [];
    handler = recorder(actualSent, scenario.respond);
    const before = warnLogs.length;
    const actual = await outcome(() => callGatewayChat(target, messages, timeoutMs, options));
    const actualLogs = warnLogs.slice(before).map(([prefix, payload]) => {
      assert.equal(prefix, '[gateway-chat]');
      return withoutElapsed(JSON.parse(payload as string));
    });
    assert.deepEqual(
      actual.ok ? actual : { ok: false, message: actual.message },
      expected.ok ? expected : { ok: false, message: expected.message },
      scenario.title,
    );
    assert.deepEqual(actualSent, expectedSent, scenario.title);
    assert.deepEqual(actualLogs, expectedLogs.map((entry) => withoutElapsed(entry as Record<string, unknown>)), scenario.title);
  }
});
