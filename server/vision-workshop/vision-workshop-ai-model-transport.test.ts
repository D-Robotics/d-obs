import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { VisionOutputStatistics } from './vision-workshop-domain-types.js';
import { planVisionCameraDebug, type VisionAiDebugInput, type VisionDebugModelCaller } from './vision-workshop-ai-model.js';
import { resolveVisionModelTarget, visionModelEnabled } from './vision-workshop-model.js';

type Request = Parameters<VisionDebugModelCaller>[0];
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Sent = { url: string; method?: string; headers: Record<string, string>; body: string; redirect?: RequestInit['redirect']; hasSignal: boolean };
type Responder = (signal: AbortSignal) => Response | Promise<Response>;
type Outcome<T> = { ok: true; value: T } | { ok: false; message: string };

const LIMIT = 256 * 1024;

/** Reference copy of the default caller vision-workshop-ai-model.ts used before the model chat port. Test-only. */
async function reference(request: Request): Promise<{ model: string; toolCalls: Array<{ name: string; arguments: string }> }> {
  if (!visionModelEnabled()) throw new Error('vision_model_disabled');
  const target = resolveVisionModelTarget();
  if (!target) throw new Error('vision_model_unavailable');
  const enableThinking = process.env.RDK_VISION_AI_THINKING === '1';
  const timeout = AbortSignal.timeout(enableThinking ? 90_000 : 55_000);
  const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout;
  const response = await fetch(`${target.baseUrl}/chat/completions`, { method: 'POST', redirect: 'error', signal,
    headers: { authorization: `Bearer ${target.apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ model: target.model, messages: request.messages, tools: request.tools,
      tool_choice: request.tool_choice, stream: false, temperature: 0.15, max_tokens: enableThinking ? 6000 : 3000, enable_thinking: enableThinking }) });
  if (!response.ok) { await response.body?.cancel(); throw new Error('vision_ai_debug_model_http_' + response.status); }
  if (Number(response.headers.get('content-length')) > LIMIT) { await response.body?.cancel(); throw new Error('vision_ai_debug_model_output_limit'); }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('vision_ai_debug_model_unavailable');
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength;
      if (size > LIMIT) { await reader.cancel(); throw new Error('vision_ai_debug_model_output_limit'); }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const model = typeof result?.model === 'string' && result.model.trim() && result.model.length <= 120
    && !/[\x00-\x1f\x7f]/.test(result.model) ? result.model.trim() : target.model;
  const calls = result?.choices?.[0]?.message?.tool_calls;
  if (!Array.isArray(calls)) return { model, toolCalls: [] };
  return { model, toolCalls: calls.map((call: any) => ({ name: call?.function?.name, arguments: call?.function?.arguments })) };
}

const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('vision-workshop-ai-model-transport fixture')]);
const image = { mimeType: 'image/png' as const, contentBase64: png.toString('base64') };
const input = (extra: Partial<VisionAiDebugInput> = {}): VisionAiDebugInput => ({ goal: '减轻高光并保留可识别文字', round: 0, maxRounds: 4,
  controls: { exposureUs: { value: 15600, min: 1000, max: 62600, step: 100, writable: true, active: false }, autoExposure: { value: true, writable: true } },
  originalImage: image, currentImage: image, bestImage: image, currentStatistics: { method: 'png-output-statistics' } as VisionOutputStatistics, history: [], ...extra });
const valid = { action: 'adjust', values: { autoExposure: false, exposureUs: 8000 }, notes: '关闭自动曝光后小幅降低曝光并重新观察真实图像。',
  assessment: { improved: false, sceneUsable: true, goalSatisfied: false, issue: 'exposure', reason: '当前图像仍有局部反光，尚未调整。', regressions: [] }, done: false };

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
    (error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : String(error) }),
  );
}

const envNames = ['RDK_VISION_AI_ENABLED', 'RDK_VISION_AI_KEY', 'RDK_VISION_AI_MODEL', 'RDK_VISION_AI_URL', 'RDK_VISION_AI_THINKING',
  'RDK_LOG_AI_GATEWAY_KEY', 'RDK_LOG_AI_MODEL', 'RDK_LOG_AI_GATEWAY_URL', 'RDK_GATEWAY_ADMIN_URL'];

test('the default vision caller keeps the wire format, limits and error codes of the hand-rolled sender it replaced', async (t: TestContext) => {
  const saved = envNames.map((name) => process.env[name]);
  for (const name of envNames) delete process.env[name];
  process.env.RDK_VISION_AI_ENABLED = '1';
  process.env.RDK_VISION_AI_KEY = 'fixture-vision-key';
  process.env.RDK_VISION_AI_MODEL = 'configured-routing-alias';
  process.env.RDK_VISION_AI_URL = 'http://127.0.0.1:3217/v1';
  t.after(() => envNames.forEach((name, index) => { if (saved[index] === undefined) delete process.env[name]; else process.env[name] = saved[index]; }));

  const toolCall = (model?: unknown): Response => new Response(JSON.stringify({ model, choices: [{ message: {
    tool_calls: [{ function: { name: 'camera_debug_decision', arguments: JSON.stringify(valid) } }] } }] }));
  let cancelled = 0;
  const canceled = new AbortController();
  canceled.abort();
  const scenarios: Array<{ title: string; respond: Responder; extra?: Partial<VisionAiDebugInput>; thinking?: boolean }> = [
    { title: 'applies the tool decision and records the served model', respond: () => toolCall('actual-provider-vision') },
    { title: 'keeps the configured alias when the served model is unsafe', respond: () => toolCall('unsafe\nmodel') },
    { title: 'keeps the configured alias when none is echoed', respond: () => toolCall() },
    { title: 'propagates a forbidden answer with its status', respond: () => new Response('UPSTREAM_PRIVATE_ERROR', { status: 403 }) },
    { title: 'propagates a server failure with its status', respond: () => new Response(null, { status: 500 }) },
    { title: 'rejects a declared oversize', respond: () => new Response('body', { headers: { 'content-length': String(LIMIT + 1) } }) },
    { title: 'rejects a streamed oversize and cancels it', respond: () => new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(LIMIT + 1)); }, cancel() { cancelled++; } })) },
    { title: 'asks the model again when no tool call comes back', respond: () => new Response(JSON.stringify({ choices: [{ message: { content: 'plain text' } }] })) },
    { title: 'treats a literal null body as an answer without a tool call', respond: () => new Response('null') },
    { title: 'maps an unparseable body to unavailable', respond: () => new Response('{invalid') },
    { title: 'maps a missing body to unavailable', respond: () => new Response(null, { status: 200 }) },
    { title: 'maps a failed exchange to unavailable', respond: () => Promise.reject(new TypeError('fetch failed')) },
    { title: 'widens the token budget when thinking is enabled', respond: () => toolCall('actual-provider-vision'), thinking: true },
    { title: 'cancels with the caller signal', respond: (signal) => (signal.aborted ? Promise.reject(signal.reason) : toolCall('actual-provider-vision')), extra: { signal: canceled.signal } },
  ];

  let handler: Fetch = async () => { throw new Error('no responder installed'); };
  t.mock.method(globalThis, 'fetch', (url: string, init?: RequestInit) => handler(url, init));
  for (const scenario of scenarios) {
    if (scenario.thinking) process.env.RDK_VISION_AI_THINKING = '1';
    else delete process.env.RDK_VISION_AI_THINKING;
    const request = input(scenario.extra);
    const expectedSent: Sent[] = [];
    handler = recorder(expectedSent, scenario.respond);
    const expected = await outcome(() => planVisionCameraDebug(request, reference));
    const actualSent: Sent[] = [];
    handler = recorder(actualSent, scenario.respond);
    const actual = await outcome(() => planVisionCameraDebug(request));
    assert.deepEqual(
      actual.ok ? actual : { ok: false, message: actual.message },
      expected.ok ? expected : { ok: false, message: expected.message },
      scenario.title,
    );
    assert.deepEqual(actualSent, expectedSent, scenario.title);
    const body = JSON.parse(actualSent[0]!.body) as { max_tokens?: number; enable_thinking?: boolean; stream?: unknown };
    assert.deepEqual([body.max_tokens, body.enable_thinking, body.stream], [scenario.thinking ? 6000 : 3000, Boolean(scenario.thinking), false], scenario.title);
  }
  // The oversize stream is cancelled once by the reference run and once by the converted run.
  assert.equal(cancelled, 2);
});
