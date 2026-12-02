import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const TOKEN_FILE = '/opt/dobs-auto-ontology/query-api-token';
const SNAPSHOT_FILE = '/var/lib/dobs-auto-ontology/gateway-projection.json';
const QUERY_URL = 'http://127.0.0.1:18640/api/chat/completions';
const MAX_STREAM_BYTES = 1_048_576;
const MAX_ROWS_SHOWN = 50;
const WINDOWS = ['live_window', 'last_quality_alert'] as const;

type WindowKind = typeof WINDOWS[number];

type EvidenceWindow = {
  kind: WindowKind;
  start: string;
  end: string;
  occurredAt: string | null;
};

type Projection = {
  snapshotId: string;
  publishedAt: string;
  windows: EvidenceWindow[];
};

type Scalar = string | number | boolean | null;
type ExecutedQuery = {
  status: 'executed';
  answer: string;
  sql: string;
  columns: string[];
  rows: Scalar[][];
  totalRows: number;
};
type NoQuery = { status: 'not_answerable'; answer: string };

export class SemanticQueryError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
  }
}

function timestamp(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 45) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

async function readProjection(): Promise<Projection> {
  let value;
  try {
    const raw = await readFile(SNAPSHOT_FILE, 'utf8');
    if (raw.length > 8192) throw new Error('invalid projection');
    value = JSON.parse(raw);
  } catch {
    throw new SemanticQueryError('semantic_source_unavailable', 503);
  }
  if (value?.state === 'refreshing') throw new SemanticQueryError('semantic_source_refreshing', 409);
  const publishedAt = timestamp(value?.publishedAt);
  if (value?.state !== 'ready' || !publishedAt || !/^[a-f0-9]{32}$/.test(value.snapshotId) ||
      !Array.isArray(value.windows) || value.windows.length !== WINDOWS.length) {
    throw new SemanticQueryError('semantic_source_unavailable', 503);
  }
  const windows = WINDOWS.map((kind): EvidenceWindow => {
    const row = value.windows.find((item: {kind?: unknown} | null) => item?.kind === kind);
    const start = timestamp(row?.start), end = timestamp(row?.end);
    const occurredAt = timestamp(row?.occurredAt);
    if (!start || !end || start >= end || (kind === 'last_quality_alert' && !occurredAt)) {
      throw new SemanticQueryError('semantic_source_unavailable', 503);
    }
    return { kind, start, end, occurredAt };
  });
  if (Date.now() - Date.parse(publishedAt) > 15 * 60_000) {
    throw new SemanticQueryError('semantic_source_stale', 503);
  }
  return {snapshotId:value.snapshotId,publishedAt,windows};
}

function canonicalSQL(sql: string): string {
  return sql.trim().replace(/;\s*$/, '').replace(/\r\n/g, '\n');
}

function resultRows(value: unknown): Pick<ExecutedQuery,'columns'|'rows'|'totalRows'> {
  let decoded = value;
  for (let steps = 0; steps < 3; steps++) {
    if (typeof decoded === 'string') decoded = JSON.parse(decoded) as unknown;
    else if (Array.isArray(decoded) && decoded.length === 1 && typeof decoded[0] === 'string') {
      decoded = JSON.parse(decoded[0]) as unknown;
    } else break;
  }
  if (!Array.isArray(decoded)) throw new SemanticQueryError('semantic_execution_unverified', 502);
  const columns = new Set<string>();
  const kept = decoded.slice(0, MAX_ROWS_SHOWN).map((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new SemanticQueryError('semantic_execution_unverified', 502);
    }
    for (const [key, value] of Object.entries(row)) {
      if (key.length > 160 || (typeof value !== 'string' && typeof value !== 'boolean' &&
          value !== null && !(typeof value === 'number' && Number.isFinite(value)))) {
        throw new SemanticQueryError('semantic_execution_unverified', 502);
      }
      if (typeof value === 'string' && value.length > 8192) {
        throw new SemanticQueryError('semantic_result_too_large', 502);
      }
      columns.add(key);
    }
    return row as Record<string, Scalar>;
  });
  if (columns.size > 32) throw new SemanticQueryError('semantic_result_too_large', 502);
  const ordered = [...columns];
  return {
    columns:ordered,
    rows:kept.map(row=>ordered.map(key=>Object.hasOwn(row,key) ? row[key] : null)),
    totalRows:decoded.length,
  };
}

export async function readOntologyQueryStream(response: Response): Promise<ExecutedQuery | NoQuery> {
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    await response.body?.cancel();
    throw new SemanticQueryError('semantic_engine_invalid_response', 502);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let buffer = '', bytes = 0;
  let done = false;
  let result: {response?: unknown; sql_code?: unknown; sql_response_from_db?: unknown} | undefined;
  const submitted = new Set<string>();
  function consume(frame: string) {
    const payload = frame.split(/\r?\n/)
      .filter(line=>line.startsWith('data:')).map(line=>line.slice(5).replace(/^ /,'')).join('\n');
    if (!payload) return;
    if (done) throw new SemanticQueryError('semantic_engine_invalid_response', 502);
    if (payload === '[DONE]') {
      done = true;
      return;
    }
    const event = JSON.parse(payload);
    if (!event || typeof event !== 'object') throw new SemanticQueryError('semantic_engine_invalid_response',502);
    if (event.type === 'error') throw new SemanticQueryError('semantic_engine_query_failed', 502);
    if (event.type === 'sql' && typeof event.sql === 'string' && event.sql.length <= 12_000) {
      submitted.add(canonicalSQL(event.sql));
    }
    if (event.type === 'result') {
      if (result || !event.answer || typeof event.answer !== 'object' || Array.isArray(event.answer)) {
        throw new SemanticQueryError('semantic_engine_invalid_response',502);
      }
      result = event.answer;
    }
  }
  try {
    while (!done) {
      const next = await reader.read();
      if (next.done) {
        buffer += decoder.decode();
        if (buffer.trim()) consume(buffer);
        break;
      }
      bytes += next.value.byteLength;
      if (bytes > MAX_STREAM_BYTES) throw new SemanticQueryError('semantic_result_too_large', 502);
      buffer += decoder.decode(next.value, {stream:true});
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) consume(frame);
    }
  } finally {
    await reader.cancel().catch(()=>{});
  }
  if (!done || !result || typeof result.response !== 'string' || !result.response.trim() || result.response.length > 16_000) {
    throw new SemanticQueryError('semantic_engine_invalid_response', 502);
  }
  const sql = typeof result.sql_code === 'string' ? result.sql_code.trim() : '';
  if (!sql && !submitted.size) return {status:'not_answerable',answer:result.response.trim()};
  if (!sql || sql.length > 12_000 || !/^\s*(select|with)\b/i.test(sql) ||
      !/\b(gateway_route_metrics|audit_windows)\b/i.test(sql) || !submitted.has(canonicalSQL(sql))) {
    throw new SemanticQueryError('semantic_execution_unverified', 502);
  }
  return {status:'executed',answer:result.response.trim(),sql,...resultRows(result.sql_response_from_db)};
}

export async function querySemanticEngine(question: string, signal: AbortSignal) {
  const snapshot = await readProjection();
  const startTime = Date.now();
  let token: string;
  try {
    token = (await readFile(TOKEN_FILE,'utf8')).trim();
    if (!/^auto_ontology_[A-Za-z0-9_-]{16,240}$/.test(token)) throw new Error('invalid credential');
  } catch {
    throw new SemanticQueryError('semantic_engine_unavailable',503);
  }
  const prompt = [
    'Answer in the language of the question using the read-only gateway_semantics source.',
    'The projection contains only two real audit windows, not a continuous time series.',
    'live_window is the latest synchronized production audit window. last_quality_alert is the latest gateway quality alert snapshot.',
    'If the question says latest/current without mentioning an alert, use live_window. If it specifies an alert, use last_quality_alert.',
    'Do not sum both windows together unless they are explicitly requested separately. They can overlap.',
    'If the data cannot answer the question, state the data limit. Do not invent values or claim a query was run.',
    'Fallback success rate uses confirmed executions as denominator; null counts mean unavailable.',
    'Answer only from public.audit_windows and public.gateway_route_metrics. Use exact executed query rows for numeric conclusions.',
    'Source window bounds (UTC): ' + JSON.stringify(snapshot.windows),
    'Question: ' + question,
  ].join('\n');
  const upstream = await fetch(QUERY_URL,{
    method:'POST',
    headers:{'Content-Type':'application/json','Accept':'text/event-stream','x-api-key':token,'x-auto-ontology-source':'dobs-semantic-investigation'},
    body:JSON.stringify({question:prompt}),
    redirect:'error',
    signal,
  });
  if (!upstream.ok) {
    await upstream.body?.cancel();
    throw new SemanticQueryError(upstream.status === 429 ? 'semantic_engine_busy' : 'semantic_engine_unavailable',
      upstream.status === 429 ? 429 : 503);
  }
  const result = await readOntologyQueryStream(upstream);
  const after = await readProjection();
  if (after.snapshotId !== snapshot.snapshotId) throw new SemanticQueryError('semantic_source_changed',409);
  return {
    ...result,
    engine:'NVIDIA Auto Ontology',
    receiptId:randomUUID(),
    completedAt:new Date().toISOString(),
    elapsedMs:Date.now()-startTime,
    evidence:{ ...snapshot, source:'gateway_semantics', tables:['public.audit_windows','public.gateway_route_metrics'] },
  };
}
