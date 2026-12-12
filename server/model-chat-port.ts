/**
 * 模型对话端口（内核端口 + 传输适配器）：只做 OpenAI 兼容 `/chat/completions` 的 HTTP 机制——
 * 拼 URL、带请求头、超时、非 2xx 映射、有界读响应体、解析 JSON 并暴露 `choices[0].message`。
 *
 * 目标解析、env 回退、重试、错误码与结果提取语义都留在调用方。本模块是叶子：除 Node 内置能力外
 * 不依赖任何模块，任何领域都可以依赖它而不产生导入环。
 */
export type ModelChatTarget = {
  /** API 根地址；端口向 `<baseUrl>/chat/completions` 发请求，原样拼接，除非调用方给出 `endpoint`。 */
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs: number;
  headers?: Record<string, string>;
};

export type ModelChatMessage = { role: string; content: string | Array<Record<string, unknown>> };

/** 发出的 JSON 请求体；`model` 与 `messages` 由端口补齐，其余字段由调用方给出。 */
export type ModelChatRequest = {
  model: string;
  messages: ModelChatMessage[];
  stream?: false;
  temperature?: number;
  max_tokens?: number;
  enable_thinking?: boolean;
  tools?: unknown[];
  tool_choice?: unknown;
};

export type ModelChatErrorCode =
  | 'http'
  | 'timeout'
  | 'aborted'
  | 'transport'
  | 'response_too_large'
  | 'invalid_json'
  | 'empty_body';

export class ModelChatError extends Error {
  readonly code: ModelChatErrorCode;
  /** 收到响应时为其 HTTP 状态；请求未能完成时为 null。 */
  readonly status: number | null;
  /** 非 2xx 响应体的开头片段；可能含上游诊断信息，是否对外暴露由调用方决定。 */
  readonly bodyExcerpt: string;
  readonly elapsedMs: number;

  constructor(
    code: ModelChatErrorCode,
    message: string,
    details: { status?: number | null; bodyExcerpt?: string; elapsedMs?: number; cause?: unknown } = {},
  ) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = 'ModelChatError';
    this.code = code;
    this.status = details.status ?? null;
    this.bodyExcerpt = details.bodyExcerpt ?? '';
    this.elapsedMs = details.elapsedMs ?? 0;
  }
}

export type ModelChatReply = {
  status: number;
  /** 解析后的响应 JSON，原样保留。 */
  raw: unknown;
  /** `choices[0].message`，仅当它存在且是对象时。 */
  message?: Record<string, unknown>;
  /** `choices[0].message.content`，缺省时退回旧式 `choices[0].text`；不是字符串则为 undefined。 */
  content?: string;
  /** `choices[0].message.reasoning_content`，缺省时退回 `reasoning`；不是字符串则为 undefined。 */
  reasoning?: string;
};

export type ModelChatTransport = (url: string, init: RequestInit) => Promise<Response>;

export type ModelChatCallOptions = {
  /** 调用方已自行解析好的完整端点 URL（例如基址本就指向 `/chat/completions` 或 `/models`）。 */
  endpoint?: string;
  /** 请求体里排在 `model`、`messages` 之后的字段。 */
  fields?: Omit<ModelChatRequest, 'model' | 'messages'>;
  /** 调用方自己的取消信号，与超时一并作用于请求。 */
  signal?: AbortSignal;
  redirect?: RequestInit['redirect'];
  /** 响应体上限（字节）；声明值或实际读取超出都会取消读取。不设则不限制。 */
  maxResponseBytes?: number;
};

export type ModelChatPort = {
  complete(target: ModelChatTarget, messages: ModelChatMessage[], options?: ModelChatCallOptions): Promise<ModelChatReply>;
};

const ERROR_BODY_EXCERPT_BYTES = 512;

export function createModelChatPort(options: { fetchImpl?: ModelChatTransport; now?: () => number } = {}): ModelChatPort {
  // 全局 fetch 在每次调用时才取，调用方事后替换 globalThis.fetch（测试桩）依然生效。
  const transport: ModelChatTransport = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  const now = options.now ?? Date.now;
  return {
    async complete(target, messages, call = {}) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), target.timeoutMs);
      const signal = call.signal ? AbortSignal.any([controller.signal, call.signal]) : controller.signal;
      const startedAt = now();
      const elapsedMs = (): number => Math.max(0, now() - startedAt);
      try {
        const response = await transport(call.endpoint ?? `${target.baseUrl}/chat/completions`, {
          method: 'POST',
          ...(call.redirect ? { redirect: call.redirect } : {}),
          headers: {
            ...(target.apiKey === undefined ? {} : { authorization: `Bearer ${target.apiKey}` }),
            'content-type': 'application/json',
            accept: 'application/json',
            ...target.headers,
          },
          body: JSON.stringify({ model: target.model, messages, ...call.fields }),
          signal,
        });
        if (!response.ok) {
          throw new ModelChatError('http', `model chat endpoint answered HTTP ${response.status}`, {
            status: response.status,
            bodyExcerpt: await readExcerpt(response.body),
            elapsedMs: elapsedMs(),
          });
        }
        const body = await readBody(response, call.maxResponseBytes);
        if (!body.ok) {
          throw new ModelChatError(
            body.reason,
            body.reason === 'response_too_large'
              ? `model chat response exceeded ${call.maxResponseBytes} bytes`
              : 'model chat response had no body',
            { status: response.status, elapsedMs: elapsedMs() },
          );
        }
        let raw: unknown;
        try {
          raw = JSON.parse(body.text);
        } catch (error) {
          throw new ModelChatError('invalid_json', 'model chat response is not valid JSON', {
            status: response.status,
            elapsedMs: elapsedMs(),
            cause: error,
          });
        }
        const choices = record(raw)?.choices;
        const choice = Array.isArray(choices) ? choices[0] : record(choices)?.[0];
        const message = record(record(choice)?.message);
        return {
          status: response.status,
          raw,
          message,
          content: text(message?.content ?? record(choice)?.text),
          reasoning: text(message?.reasoning_content ?? message?.reasoning),
        };
      } catch (error) {
        if (error instanceof ModelChatError) throw error;
        // 只有自己的计时器触发才算超时；调用方取消与传输失败各自成类。
        const code: ModelChatErrorCode = controller.signal.aborted ? 'timeout' : call.signal?.aborted ? 'aborted' : 'transport';
        throw new ModelChatError(
          code,
          code === 'timeout' ? `model chat request timed out after ${target.timeoutMs}ms`
            : code === 'aborted' ? 'model chat request was aborted by the caller' : 'model chat request failed',
          { elapsedMs: elapsedMs(), cause: error },
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

type ModelChatBody = { ok: true; text: string } | { ok: false; reason: 'response_too_large' | 'empty_body' };

async function readBody(response: Response, maxBytes: number | undefined): Promise<ModelChatBody> {
  if (!response.body) return { ok: false, reason: 'empty_body' };
  if (maxBytes !== undefined && Number(response.headers.get('content-length')) > maxBytes) {
    // 结论是“过大”，释放连接失败不应把它换成别的错误。
    await response.body.cancel().catch(() => undefined);
    return { ok: false, reason: 'response_too_large' };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (maxBytes !== undefined && size > maxBytes) {
        await reader.cancel();
        return { ok: false, reason: 'response_too_large' };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return { ok: true, text: Buffer.concat(chunks).toString('utf8') };
}

async function readExcerpt(stream: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!stream) return '';
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < ERROR_BODY_EXCERPT_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    // 状态码已是结论；出错或停滞的错误体不能把它盖掉。
  } finally {
    try {
      await reader.cancel();
    } catch {
      // 错误体只是附带信息，取消失败不影响结论。
    }
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8').slice(0, ERROR_BODY_EXCERPT_BYTES);
}
