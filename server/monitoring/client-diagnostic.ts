// Version 1. Only bounded offsets and fixed event codes cross the telemetry boundary.
const events = [
  'admission',
  'dispatch',
  'lookup',
  'connected',
  'tls',
  'sent',
  'wire_headers',
  'headers',
  'first_content',
  'stream_error',
  'aborted',
  'transport_error',
  'http_error',
  'done',
  'failed',
  'timeout',
  'cancelled',
] as const;
export type ClientEvent = (typeof events)[number];
const durations = ['dnsMs', 'tcpMs', 'tlsMs', 'sentMs', 'wireHeadersMs', 'firstContentMs'] as const;
export type ClientDiagnostic = {
  version: 1;
  route: 'auto' | 'strict' | 'custom' | 'admission';
  deviceRef?: string;
  endpointRef?: string;
  endpointScope?: 'loopback' | 'private' | 'public' | 'unknown';
  requestCount?: number;
  connection?: 'new' | 'reused';
  httpStatus?: number;
  log: { event: ClientEvent; atMs: number }[];
} & Partial<Record<(typeof durations)[number], number>>;

export function clientDiagnostic(input: unknown): ClientDiagnostic | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const raw = input as Record<string, unknown>;
  const route = raw.route;
  if (
    raw.version !== 1 ||
    (route !== 'auto' && route !== 'strict' && route !== 'custom' && route !== 'admission')
  )
    return;
  const output: ClientDiagnostic = { version: 1, route, log: [] };
  if (route === 'custom') {
    const { endpointScope, requestCount } = raw;
    if (
      endpointScope === 'loopback' ||
      endpointScope === 'private' ||
      endpointScope === 'public' ||
      endpointScope === 'unknown'
    )
      output.endpointScope = endpointScope;
    if (
      typeof requestCount === 'number' &&
      Number.isSafeInteger(requestCount) &&
      requestCount >= 1 &&
      requestCount <= 10000
    )
      output.requestCount = requestCount;
  }
  for (const key of ['deviceRef', 'endpointRef'] as const) {
    const v = raw[key];
    if (typeof v === 'string' && /^[a-f0-9]{16}$/.test(v)) output[key] = v;
  }
  if (raw.connection === 'new' || raw.connection === 'reused') output.connection = raw.connection;
  for (const key of [...durations, 'httpStatus'] as const) {
    const n = raw[key];
    if (
      typeof n === 'number' &&
      Number.isSafeInteger(n) &&
      (key === 'httpStatus' ? n >= 100 && n <= 599 : n >= 0 && n <= 86400000)
    )
      output[key] = n;
  }
  if (Array.isArray(raw.log))
    for (const item of raw.log.slice(-24)) {
      if (
        !item ||
        !events.includes(item.event) ||
        !Number.isSafeInteger(item.atMs) ||
        item.atMs < (output.log.at(-1)?.atMs ?? 0) ||
        item.atMs > 86400000
      )
        continue;
      output.log.push({ event: item.event, atMs: item.atMs });
    }
  return output;
}

export function safeDiagnosticLabel(value: string) {
  return !/(?:sk-|gh[pousr]_|xox[a-z]-|bearer|api[_-]?key|access[_-]?token|password|passwd|secret|token[._:-]|AKIA[A-Z0-9]{16}|AIza[\w-]{20}|eyJ[\w-]+\.|[a-z0-9_]{44,})/i.test(
    value,
  );
}
