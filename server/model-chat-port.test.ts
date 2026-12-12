import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createModelChatPort, ModelChatError, type ModelChatTransport } from './model-chat-port.js';

type Captured = { url: string; init: RequestInit };

function capture(respond: (captured: Captured) => Response | Promise<Response>): { calls: Captured[]; transport: ModelChatTransport } {
  const calls: Captured[] = [];
  return {
    calls,
    transport: async (url, init) => {
      const captured = { url, init };
      calls.push(captured);
      return respond(captured);
    },
  };
}

const target = { baseUrl: 'https://api.example/v1', apiKey: 'secret-key', model: 'fixture-model', timeoutMs: 1_000 };
const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const failureOf = (promise: Promise<unknown>): Promise<ModelChatError> => promise.then(
  () => { throw new Error('expected the call to fail'); },
  (error: unknown) => {
    assert.ok(error instanceof ModelChatError);
    return error;
  },
);
const stream = (bytes: number, onCancel?: () => void): ReadableStream<Uint8Array> => new ReadableStream({
  start(controller) { controller.enqueue(new Uint8Array(bytes).fill(120)); },
  cancel: onCancel,
});
const padded = (bytes: number): string => {
  const content = 'x'.repeat(bytes - JSON.stringify({ choices: [{ message: { content: '' } }] }).length);
  return JSON.stringify({ choices: [{ message: { content } }] });
};

test('appends /chat/completions to the base URL verbatim and uses a caller-resolved endpoint as is', async () => {
  const urls: string[] = [];
  const { transport } = capture(({ url }) => { urls.push(url); return json({ choices: [{ message: { content: 'ok' } }] }); });
  const chat = createModelChatPort({ fetchImpl: transport });
  for (const [baseUrl, expected] of [
    ['https://api.example/v1', 'https://api.example/v1/chat/completions'],
    ['https://api.example', 'https://api.example/chat/completions'],
    ['http://127.0.0.1:3100', 'http://127.0.0.1:3100/chat/completions'],
    ['http://[::1]:3100/v1', 'http://[::1]:3100/v1/chat/completions'],
    // Trimming a trailing slash or recognising a full endpoint is each caller's decision, not the port's.
    ['https://api.example/v1/', 'https://api.example/v1//chat/completions'],
    ['https://api.example/v1/chat/completions', 'https://api.example/v1/chat/completions/chat/completions'],
  ] as const) {
    assert.equal((await chat.complete({ ...target, baseUrl }, [{ role: 'user', content: 'hi' }])).content, 'ok');
    assert.equal(urls.at(-1), expected, baseUrl);
  }
  await chat.complete({ ...target, baseUrl: 'https://ignored.example' }, [], { endpoint: 'https://api.example/v1/chat/completions/' });
  assert.equal(urls.at(-1), 'https://api.example/v1/chat/completions/');
});

test('sends one JSON body with the model, the messages and the caller fields behind bearer auth', async () => {
  const { calls, transport } = capture(() => json({}));
  const chat = createModelChatPort({ fetchImpl: transport });
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: [{ type: 'text', text: 'hi' }] }];
  await chat.complete(target, messages, { fields: { stream: false, temperature: 0.2, max_tokens: 3000 } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://api.example/v1/chat/completions');
  const { init } = calls[0]!;
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { authorization: 'Bearer secret-key', 'content-type': 'application/json', accept: 'application/json' });
  assert.equal(init.body, '{"model":"fixture-model","messages":[{"role":"system","content":"sys"},{"role":"user","content":[{"type":"text","text":"hi"}]}],"stream":false,"temperature":0.2,"max_tokens":3000}');
  assert.equal(init.redirect, undefined);
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.signal.aborted, false);
});

test('extra target headers extend the defaults and the credential is sent exactly as given', async () => {
  const { calls, transport } = capture(() => json({}));
  const chat = createModelChatPort({ fetchImpl: transport });
  await chat.complete({ ...target, headers: { 'x-fixture': '1', accept: 'text/plain' } }, []);
  await chat.complete({ ...target, apiKey: undefined }, []);
  await chat.complete({ ...target, apiKey: '' }, []);
  assert.deepEqual(calls[0]!.init.headers, { authorization: 'Bearer secret-key', 'content-type': 'application/json', accept: 'text/plain', 'x-fixture': '1' });
  assert.equal(Object.hasOwn(calls[1]!.init.headers as object, 'authorization'), false);
  assert.deepEqual(calls[2]!.init.headers, { authorization: 'Bearer ', 'content-type': 'application/json', accept: 'application/json' });
});

test('passes the redirect policy and the caller cancel signal through', async () => {
  const { calls, transport } = capture(() => json({}));
  const chat = createModelChatPort({ fetchImpl: transport });
  const controller = new AbortController();
  await chat.complete(target, [], { redirect: 'error', signal: controller.signal });
  const signal = calls[0]!.init.signal;
  assert.equal(calls[0]!.init.redirect, 'error');
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, false);
  controller.abort();
  assert.equal(signal.aborted, true);
});

test('returns the parsed reply with choices[0].message plus content and reasoning accessors', async () => {
  const body = { model: 'served', choices: [{ message: { role: 'assistant', content: 'hello', reasoning_content: 'thinking' } }] };
  const { transport } = capture(() => json(body));
  const reply = await createModelChatPort({ fetchImpl: transport }).complete(target, []);
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.raw, body);
  assert.deepEqual(reply.message, { role: 'assistant', content: 'hello', reasoning_content: 'thinking' });
  assert.equal(reply.content, 'hello');
  assert.equal(reply.reasoning, 'thinking');
});

test('content falls back to legacy choices[0].text and reasoning to message.reasoning', async () => {
  const { transport } = capture(() => json({ choices: [{ text: 'legacy', message: { content: null, reasoning: 'r' } }] }));
  const reply = await createModelChatPort({ fetchImpl: transport }).complete(target, []);
  assert.deepEqual(reply.message, { content: null, reasoning: 'r' });
  assert.equal(reply.content, 'legacy');
  assert.equal(reply.reasoning, 'r');
  const { transport: empty } = capture(() => json({ choices: [{ text: 'legacy', message: { content: '' } }] }));
  // An empty string is a present answer: only null/undefined falls back.
  assert.equal((await createModelChatPort({ fetchImpl: empty }).complete(target, [])).content, '');
});

test('missing, empty or non-string choices yield undefined accessors instead of throwing', async () => {
  for (const [body, content] of [
    [{}, undefined],
    [{ choices: [] }, undefined],
    [{ choices: [{}] }, undefined],
    [{ choices: [null, { message: { content: 'second' } }] }, undefined],
    [{ choices: [{ message: { content: [{ type: 'text', text: 'x' }] } }] }, undefined],
    [{ choices: [{ message: { content: 42 } }] }, undefined],
    [{ choices: 'ab' }, undefined],
    [null, undefined],
    [[], undefined],
    ['text', undefined],
    [42, undefined],
    [{ choices: { 0: { message: { content: 'indexed' } } } }, 'indexed'],
  ] as const) {
    const { transport } = capture(() => json(body));
    const reply = await createModelChatPort({ fetchImpl: transport }).complete(target, []);
    assert.equal(reply.content, content, JSON.stringify(body));
    assert.equal(reply.reasoning, undefined, JSON.stringify(body));
  }
});

test('maps a non-2xx answer to a typed error with status and a bounded body excerpt', async () => {
  const { calls, transport } = capture(() => new Response('{"error":"rate limited"}', { status: 429 }));
  const error = await failureOf(createModelChatPort({ fetchImpl: transport, now: () => 5 }).complete(target, []));
  assert.ok(error instanceof ModelChatError);
  assert.equal(error.name, 'ModelChatError');
  assert.equal(error.code, 'http');
  assert.equal(error.status, 429);
  assert.equal(error.bodyExcerpt, '{"error":"rate limited"}');
  assert.equal(error.message, 'model chat endpoint answered HTTP 429');
  assert.equal(error.elapsedMs, 0);
  assert.equal(calls.length, 1);
});

test('the error body excerpt is bounded and the rest of the body is cancelled', async () => {
  let cancelled = false;
  const { transport } = capture(() => new Response(stream(5_000, () => { cancelled = true; }), { status: 502 }));
  const error = await failureOf(createModelChatPort({ fetchImpl: transport }).complete(target, []));
  assert.ok(error instanceof ModelChatError);
  assert.equal(error.code, 'http');
  assert.equal(error.status, 502);
  assert.equal(error.bodyExcerpt, 'x'.repeat(512));
  assert.equal(cancelled, true);
});

test('the status stays the verdict when the error body cannot be read', async () => {
  const { transport } = capture(() => new Response(new ReadableStream({ start(controller) { controller.error(new Error('private upstream detail')); } }), { status: 503 }));
  const error = await failureOf(createModelChatPort({ fetchImpl: transport }).complete(target, []));
  assert.ok(error instanceof ModelChatError);
  assert.equal(error.code, 'http');
  assert.equal(error.status, 503);
  assert.equal(error.bodyExcerpt, '');
  assert.doesNotMatch(error.message, /private upstream detail/);
});

test('aborts through the signal when the deadline passes and reports a typed timeout', async () => {
  let clock = 1_000;
  let seen: AbortSignal | null | undefined;
  const transport: ModelChatTransport = (_url, init) => {
    seen = init.signal;
    clock += 7;
    return new Promise((_resolve, reject) => { init.signal?.addEventListener('abort', () => reject(init.signal?.reason)); });
  };
  const error = await failureOf(createModelChatPort({ fetchImpl: transport, now: () => clock }).complete({ ...target, timeoutMs: 20 }, []));
  assert.ok(error instanceof ModelChatError);
  assert.equal(error.code, 'timeout');
  assert.equal(error.status, null);
  assert.equal(error.message, 'model chat request timed out after 20ms');
  assert.equal(error.elapsedMs, 7);
  assert.equal((error.cause as Error).name, 'AbortError');
  assert.ok(seen?.aborted);
});

test('the deadline also covers a stalled response body', async () => {
  const transport: ModelChatTransport = (_url, init) => Promise.resolve(new Response(new ReadableStream({
    start(controller) { init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason)); },
  })));
  const error = await failureOf(createModelChatPort({ fetchImpl: transport }).complete({ ...target, timeoutMs: 20 }, []));
  assert.ok(error instanceof ModelChatError);
  assert.equal(error.code, 'timeout');
});

test('clears the deadline once the exchange has settled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { calls, transport } = capture(() => json({}));
  await createModelChatPort({ fetchImpl: transport }).complete(target, []);
  t.mock.timers.tick(10_000);
  assert.equal((calls[0]!.init.signal as AbortSignal).aborted, false);
});

test('a caller cancel and a failed exchange are distinct typed errors that keep their cause', async () => {
  const cause = new TypeError('fetch failed');
  const chat = createModelChatPort({ fetchImpl: () => Promise.reject(cause) });
  const controller = new AbortController();
  controller.abort();
  const canceled = await failureOf(chat.complete(target, [], { signal: controller.signal }));
  assert.ok(canceled instanceof ModelChatError);
  assert.equal(canceled.code, 'aborted');
  assert.equal(canceled.status, null);
  assert.equal(canceled.message, 'model chat request was aborted by the caller');
  const failed = await failureOf(chat.complete(target, []));
  assert.ok(failed instanceof ModelChatError);
  assert.equal(failed.code, 'transport');
  assert.equal(failed.status, null);
  assert.equal(failed.message, 'model chat request failed');
  assert.equal(failed.cause, cause);
});

test('rejects responses over the byte limit by declared and by streamed size, cancelling the stream', async () => {
  let cancelled = 0;
  const declared = capture(() => new Response(stream(1025, () => { cancelled++; }), { headers: { 'content-length': '1025' } }));
  const declaredError = await failureOf(createModelChatPort({ fetchImpl: declared.transport }).complete(target, [], { maxResponseBytes: 1024 }));
  assert.equal(declaredError.code, 'response_too_large');
  assert.equal(declaredError.status, 200);
  assert.equal(declaredError.message, 'model chat response exceeded 1024 bytes');
  assert.equal(declared.calls.length, 1);
  const streamed = capture(() => new Response(stream(1025, () => { cancelled++; })));
  const streamedError = await failureOf(createModelChatPort({ fetchImpl: streamed.transport }).complete(target, [], { maxResponseBytes: 1024 }));
  assert.equal(streamedError.code, 'response_too_large');
  assert.equal(cancelled, 2);
  // Exactly at the limit is accepted, and without a limit nothing is checked.
  const envelope = JSON.stringify({ choices: [{ message: { content: '' } }] }).length;
  const atLimit = createModelChatPort({ fetchImpl: capture(() => new Response(padded(1024))).transport });
  assert.equal((await atLimit.complete(target, [], { maxResponseBytes: 1024 })).content, 'x'.repeat(1024 - envelope));
  const unbounded = createModelChatPort({ fetchImpl: capture(() => new Response(padded(4096), { headers: { 'content-length': '99999999' } })).transport });
  assert.equal((await unbounded.complete(target, [])).content, 'x'.repeat(4096 - envelope));
});

test('reports an unparseable or missing body instead of a reply', async () => {
  for (const [response, code] of [
    [new Response('not json'), 'invalid_json'],
    [new Response(''), 'invalid_json'],
    [new Response(new ReadableStream({ start(controller) { controller.close(); } })), 'invalid_json'],
    [new Response(null, { status: 204 }), 'empty_body'],
  ] as const) {
    const error = await failureOf(createModelChatPort({ fetchImpl: () => Promise.resolve(response) }).complete(target, []));
    assert.ok(error instanceof ModelChatError);
    assert.equal(error.code, code);
    assert.equal(error.status, response.status);
    if (code === 'invalid_json') assert.ok(error.cause instanceof SyntaxError);
    else assert.equal(error.message, 'model chat response had no body');
  }
});

test('without an injected transport the global fetch is looked up at call time', async (t) => {
  const chat = createModelChatPort();
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => { urls.push(url); return json({ choices: [{ message: { content: 'ok' } }] }); });
  assert.equal((await chat.complete(target, [])).content, 'ok');
  assert.deepEqual(urls, ['https://api.example/v1/chat/completions']);
});
