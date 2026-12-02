/**
 * Low-sensitivity AI observability semantic mapping.
 *
 * The public trace store intentionally exposes a small canonical vocabulary so
 * OpenTelemetry, Phoenix/OpenInference and Langfuse exporters can converge on
 * the same dashboards without accepting prompts, completions, tool arguments,
 * URLs or credentials.
 */

export const AI_OBSERVABILITY_SCHEMA_VERSION = 'rdk.ai.observability.v1' as const;

export type AiObservabilityScalar = string | number | boolean;
export type AiObservabilitySpanKind = 'agent' | 'generation' | 'tool' | 'retrieval' | 'http' | 'approval' | 'custom';

export interface AiSemanticAttributes {
  model?: string;
  provider?: string;
  inputTokens?: number;
  outputTokens?: number;
  toolName?: string;
  projectId?: string;
  service?: string;
  environment?: string;
  release?: string;
  /** Stable fleet identity; never use user/session/trace IDs here. */
  robotId?: string;
  deviceId?: string;
  siteId?: string;
  hostName?: string;
  firmwareVersion?: string;
  modelVersion?: string;
  sessionRef?: string;
  objectType?: string;
  objectId?: string;
  objectName?: string;
  objectVersion?: string;
  promptVersion?: string;
  httpRoute?: string;
  ssoAction?: string;
  ssoChannel?: string;
  ssoStage?: string;
  ssoErrorCategory?: string;
  ssoClientType?: string;
  ssoUpstream?: string;
  outcome?: string;
  outcome_kind?: string;
  is_error?: boolean;
  'external.name'?: string;
  'external.kind'?: AiObservabilitySpanKind;
}

const TEXT_ALIASES: Partial<Record<keyof AiSemanticAttributes, readonly string[]>> = {
  model: ['model', 'gen_ai.request.model', 'gen_ai.response.model', 'llm.request.model', 'llm.response.model', 'llm.model_name'],
  provider: ['provider', 'gen_ai.system', 'gen_ai.provider.name', 'llm.system', 'llm.provider'],
  toolName: ['toolName', 'tool.name', 'gen_ai.tool.name', 'moss.tool.name', 'openinference.tool.name'],
  projectId: ['projectId', 'project.id', 'service.project_id'],
  service: ['service', 'service.name'],
  environment: ['environment', 'deployment.environment.name', 'deployment.environment'],
  release: ['release', 'service.version', 'deployment.version'],
  robotId: ['robotId', 'robot.id', 'rdk.robot.id', 'robot.serial', 'rdk.robot.serial'],
  deviceId: ['deviceId', 'device.id', 'rdk.device.id', 'host.id'],
  siteId: ['siteId', 'site.id', 'rdk.site.id', 'deployment.site'],
  hostName: ['hostName', 'host.name', 'host.hostname'],
  firmwareVersion: ['firmwareVersion', 'firmware.version', 'rdk.firmware.version', 'device.firmware.version'],
  modelVersion: ['modelVersion', 'model.version', 'rdk.model.version', 'gen_ai.response.model.version'],
  sessionRef: ['moss.session.id', 'rdk.session.id', 'sessionRef', 'session.id', 'gen_ai.conversation.id', 'conversation.id', 'sessionKey', 'sessionId'],
  objectType: ['objectType', 'rdk.object.type'],
  objectId: ['objectId', 'rdk.object.id'],
  objectName: ['objectName', 'rdk.object.name'],
  objectVersion: ['objectVersion', 'rdk.object.version'],
  promptVersion: ['promptVersion', 'gen_ai.prompt.version', 'llm.prompt.version'],
  httpRoute: ['httpRoute', 'http.route'],
  ssoAction: ['ssoAction', 'sso.action'],
  ssoChannel: ['ssoChannel', 'sso.channel'],
  ssoStage: ['ssoStage', 'sso.stage'],
  ssoErrorCategory: ['ssoErrorCategory', 'sso.error_category'],
  ssoClientType: ['ssoClientType', 'sso.client_type'],
  ssoUpstream: ['ssoUpstream', 'sso.upstream'],
  outcome: ['outcome', 'moss.outcome'],
  outcome_kind: ['outcome_kind', 'moss.tool.outcome_kind'],
  'external.name': ['external.name'],
  'external.kind': ['external.kind'],
};

const NUMBER_ALIASES: Record<'inputTokens' | 'outputTokens', readonly string[]> = {
  inputTokens: ['inputTokens', 'gen_ai.usage.input_tokens', 'gen_ai.usage.prompt_tokens', 'llm.usage.prompt_tokens', 'llm.token_count.prompt', 'llm.token_count.prompt_tokens'],
  outputTokens: ['outputTokens', 'gen_ai.usage.output_tokens', 'gen_ai.usage.completion_tokens', 'llm.usage.completion_tokens', 'llm.token_count.completion', 'llm.token_count.completion_tokens'],
};

function text(value: unknown, max = 160): string {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
}

function scalar(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const item = value as Record<string, unknown>;
    return item.stringValue ?? item.boolValue ?? item.intValue ?? item.doubleValue ?? item.string_value ?? item.bool_value ?? item.int_value ?? item.double_value;
  }
  return value;
}

function firstValue(input: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = scalar(input[key]);
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

/** A declared conversation identity is usable only when every supplied alias agrees. */
export function resolveAiSessionBinding(
  attributes: Record<string, unknown> = {},
  declaredSessionId?: unknown,
): { sessionId?: string; conflict: boolean } {
  const identifiers = new Set<string>();
  const source = attributes && typeof attributes === 'object' && !Array.isArray(attributes) ? attributes : {};
  // Moss's internal agent session key can differ from the client conversation.
  // An explicit Studio binding identifies the canonical domain; never strip
  // prefixes from the internal key to guess a client conversation ID.
  const canonical = source['rdk.session.id'] !== undefined;
  const aliases = (TEXT_ALIASES.sessionRef ?? []).filter(key =>
    !canonical || (key !== 'moss.session.id' && key !== 'sessionKey'));
  if (canonical) {
    const internal = [source['moss.session.id'], source.sessionKey].filter(value => value !== undefined && value !== '');
    if (internal.some(value => typeof scalar(value) !== 'string') ||
      new Set(internal.map(value => String(scalar(value)).trim())).size > 1) return { conflict: true };
  }
  const supplied = [declaredSessionId, ...aliases.map(key => source[key])];
  for (const suppliedId of supplied) {
    const raw = scalar(suppliedId);
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'string' || !/^[A-Za-z0-9._:/-]{1,200}$/.test(raw.trim())) {
      return { conflict: true };
    }
    identifiers.add(raw.trim());
  }
  if (identifiers.size > 1) return { conflict: true };
  const sessionId = [...identifiers][0];
  return { ...(sessionId ? { sessionId } : {}), conflict: false };
}

function finiteNumber(value: unknown): number | undefined {
  const parsed = Number(scalar(value));
  return Number.isFinite(parsed) ? Math.max(0, Math.min(1_000_000_000, parsed)) : undefined;
}

/** Maps OTel/OpenInference/Langfuse aliases into the d-obs low-sensitivity vocabulary. */
export function normalizeAiSemanticAttributes(
  value: Record<string, unknown> = {},
  resource: Record<string, unknown> = {},
): AiSemanticAttributes {
  const merged = { ...resource, ...value };
  const result: AiSemanticAttributes = {};
  for (const key of Object.keys(TEXT_ALIASES) as Array<keyof AiSemanticAttributes>) {
    if (key === 'sessionRef') continue;
    const aliases = TEXT_ALIASES[key];
    if (!aliases) continue;
    const resolved = text(firstValue(merged, aliases));
    if (resolved) {
      if (key === 'external.kind') {
        const allowed: readonly AiObservabilitySpanKind[] = ['agent', 'generation', 'tool', 'retrieval', 'http', 'approval', 'custom'];
        if (allowed.includes(resolved as AiObservabilitySpanKind)) result[key] = resolved as never;
      } else {
        result[key] = resolved as never;
      }
    }
  }
  const session = resolveAiSessionBinding(merged);
  if (session.sessionId) result.sessionRef = session.sessionId;
  for (const key of ['inputTokens', 'outputTokens'] as const) {
    const resolved = finiteNumber(firstValue(merged, NUMBER_ALIASES[key]));
    if (resolved !== undefined) result[key] = resolved;
  }
  const errorValue = firstValue(merged, ['is_error', 'error', 'gen_ai.error']);
  if (typeof errorValue === 'boolean') result.is_error = errorValue;
  else if (typeof errorValue === 'string' && ['true', '1', 'yes'].includes(errorValue.toLowerCase())) result.is_error = true;
  return result;
}

export function inferAiSpanKind(name: string, attributes: AiSemanticAttributes = {}): AiObservabilitySpanKind {
  const kind = text(attributes['external.kind'], 32);
  if (kind) return kind as AiObservabilitySpanKind;
  const operation = text((attributes as Record<string, unknown>)['gen_ai.operation.name'], 48).toLowerCase();
  const normalized = `${operation} ${name}`.toLowerCase();
  if (/approval|authorize|consent/.test(normalized)) return 'approval';
  if (/retriev|embedding|vector|search/.test(normalized)) return 'retrieval';
  if (/tool|function|mcp/.test(normalized) || attributes.toolName) return 'tool';
  if (/http|request|fetch|grpc/.test(normalized)) return 'http';
  if (/generation|chat|completion|llm|language|model|embedding/.test(normalized) || attributes.model) return 'generation';
  if (/agent|workflow|run|turn|chain/.test(normalized)) return 'agent';
  return 'custom';
}

/** OpenInference and Langfuse use a string enum for span kind. */
export function mapAiSpanKindHint(value: unknown): AiObservabilitySpanKind | undefined {
  const normalized = text(value, 40).toLowerCase();
  if (!normalized) return undefined;
  if (['llm', 'generation', 'chat', 'completion'].includes(normalized)) return 'generation';
  if (['tool', 'function'].includes(normalized)) return 'tool';
  if (['retriever', 'retrieval', 'embedding'].includes(normalized)) return 'retrieval';
  if (['agent', 'chain', 'workflow'].includes(normalized)) return 'agent';
  if (['guardrail', 'evaluator', 'approval'].includes(normalized)) return 'approval';
  return undefined;
}

export function resolveAiRunId(attributes: Record<string, unknown>, traceId: string): string {
  return text(firstValue(attributes, [
    'moss.run.id',
    'rdk.run.id',
    'run.id',
  ]), 200) || traceId;
}
