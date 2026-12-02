import type { RequestHandler, Router } from 'express';
import { readFile } from 'node:fs/promises';
import { isOpsAdminRequest, requireObservabilityAccess, requireOpsContextGuard } from './observability-route-kit.js';
import { resolveOpsActorId } from './observability-access.js';
import { querySemanticEngine, SemanticQueryError } from './semantic-engine-query.js';

const ENGINE_RECEIPT = '/opt/dobs-auto-ontology/verified-catalog.json';
const ENGINE_HEALTH = 'http://127.0.0.1:18640/api/health';
const activeQueries = new Set<string>();

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function timestamp(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 40) return null;
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : null;
}

function parseReceipt(raw: string) {
  if (raw.length > 16_384) return null;
  const record = JSON.parse(raw);
  const compiledAt = timestamp(record?.compiledAt), verifiedAt = timestamp(record?.verifiedAt);
  const proof = record?.proof;
  const start = timestamp(proof?.start), end = timestamp(proof?.end);
  if (record?.engineVersion !== '1.3.0' || !compiledAt || !verifiedAt || !start || !end ||
      start >= end || compiledAt > verifiedAt || !nonnegativeInteger(record.termCount) || !record.termCount ||
      !nonnegativeInteger(proof.executed) || !nonnegativeInteger(proof.successful) || proof.successful > proof.executed ||
      typeof proof.sql !== 'string' || proof.sql.length > 4096 || !/^\s*select\s/i.test(proof.sql)) return null;
  return {
    engineVersion:record.engineVersion, compiledAt, verifiedAt, termCount:record.termCount,
    proof:{ start, end, executed:proof.executed, successful:proof.successful, sql:proof.sql },
  };
}

async function engineReady(): Promise<boolean> {
  try {
    const response = await fetch(ENGINE_HEALTH,{signal:AbortSignal.timeout(1500),redirect:'error'});
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

const readSemanticEngine: RequestHandler = async (req,res) => {
  res.set('Cache-Control','no-store');
  if (!isOpsAdminRequest(req) || req.opsTenantAccess ||
      (req.query.tenant !== undefined && req.query.tenant !== 'platform')) {
    res.status(404).json({ok:false,error:'semantic_engine_not_found'});
    return;
  }
  try {
    const receipt = parseReceipt(await readFile(ENGINE_RECEIPT,'utf8'));
    if (!receipt) throw new Error('invalid_semantic_receipt');
    res.json({ok:true,ready:await engineReady(),receipt});
  } catch {
    res.status(503).json({ok:false,error:'semantic_engine_unavailable'});
  }
};

const askSemanticEngine: RequestHandler = async (req,res) => {
  res.set('Cache-Control','no-store');
  if (!isOpsAdminRequest(req) || req.opsTenantAccess ||
      (req.query.tenant !== undefined && req.query.tenant !== 'platform')) {
    res.status(404).json({ok:false,error:'semantic_engine_not_found'});
    return;
  }
  const body = req.body;
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (!question || question.length > 1500 || question.includes('\0') ||
      Object.keys(body).some(key=>key!=='question')) {
    res.status(400).json({ok:false,error:'invalid_semantic_question'});
    return;
  }
  const actor = resolveOpsActorId(req);
  if (activeQueries.has(actor) || activeQueries.size >= 2) {
    res.status(429).json({ok:false,error:'semantic_engine_busy'});
    return;
  }
  const client = new AbortController();
  const deadline = AbortSignal.timeout(105_000);
  const cancel = () => client.abort();
  res.once('close',cancel);
  activeQueries.add(actor);
  try {
    const result = await querySemanticEngine(question,AbortSignal.any([client.signal,deadline]));
    if (!client.signal.aborted) res.json({ok:true,...result});
  } catch (error) {
    if (client.signal.aborted) return;
    if (deadline.aborted) res.status(504).json({ok:false,error:'semantic_engine_timeout'});
    else if (error instanceof SemanticQueryError) res.status(error.status).json({ok:false,error:error.code});
    else res.status(502).json({ok:false,error:'semantic_engine_query_failed'});
  } finally {
    activeQueries.delete(actor);
    res.removeListener('close',cancel);
  }
};

export function registerSemanticEngineRoutes(router: Router): void {
  router.get('/api/ops/observability/semantic-investigation/ontology',
    requireObservabilityAccess,readSemanticEngine);
  router.post('/api/ops/observability/semantic-investigation/ontology/query',
    requireObservabilityAccess,requireOpsContextGuard,askSemanticEngine);
}
