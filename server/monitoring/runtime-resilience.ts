/**
 * Runtime resilience primitives for d-obs standalone server:
 *   1. Real-time Node.js event-loop lag telemetry (perf_hooks monitorEventLoopDelay)
 *   2. Per-lane concurrency isolation & backpressure shedding for heavy uploads
 *      and LLM inference endpoints so they can never starve core observability
 *      reads, /healthz, /readyz, or OTLP ingest.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export interface BackupFreshnessSnapshot {
  status: 'up' | 'stale' | 'disabled';
  latestFile?: string;
  ageMinutes?: number;
  sizeBytes?: number;
  hasSha256?: boolean;
  maxAgeMinutes: number;
  reason?: string;
}

export function getBackupFreshnessSnapshot(options?: {
  backupDir?: string;
  maxAgeMinutes?: number;
  nowMs?: number;
}): BackupFreshnessSnapshot {
  const dir = String(options?.backupDir ?? process.env.RDK_BACKUP_DIR ?? process.env.BACKUP_DIR ?? '/var/backups/d-obs').trim();
  const envMax = Number(process.env.RDK_BACKUP_MAX_AGE_MINUTES ?? '');
  const maxAgeMinutes =
    Number.isFinite(options?.maxAgeMinutes) && (options?.maxAgeMinutes ?? 0) > 0
      ? Number(options?.maxAgeMinutes)
      : Number.isFinite(envMax) && envMax > 0
        ? envMax
        : 120;
  if (!dir || !existsSync(dir)) {
    return { status: 'disabled', maxAgeMinutes, reason: 'backup_dir_not_present' };
  }
  try {
    const dumps = readdirSync(dir)
      .filter((name) => /^d-obs-db-.*\.dump$/.test(name))
      .map((name) => {
        const full = path.join(dir, name);
        const st = statSync(full);
        return { name, full, mtimeMs: st.mtimeMs, sizeBytes: st.size };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    const latest = dumps[0];
    if (!latest) {
      return { status: 'stale', maxAgeMinutes, reason: 'no_dump_files_found' };
    }
    const nowMs = options?.nowMs ?? Date.now();
    const ageMinutes = Math.max(0, Math.round((nowMs - latest.mtimeMs) / 60_000));
    const hasSha256 = existsSync(`${latest.full}.sha256`);
    const fresh = ageMinutes <= maxAgeMinutes && latest.sizeBytes > 1024 && hasSha256;
    return {
      status: fresh ? 'up' : 'stale',
      latestFile: latest.name,
      ageMinutes,
      sizeBytes: latest.sizeBytes,
      hasSha256,
      maxAgeMinutes,
      ...(fresh ? {} : { reason: !hasSha256 ? 'missing_sha256' : latest.sizeBytes <= 1024 ? 'dump_too_small' : 'backup_stale' }),
    };
  } catch (error) {
    return {
      status: 'stale',
      maxAgeMinutes,
      reason: error instanceof Error ? error.message.slice(0, 120) : 'backup_read_error',
    };
  }
}

export interface EventLoopLagSnapshot {
  status: 'up' | 'degraded';
  p99Ms: number;
  meanMs: number;
  maxMs: number;
  warnThresholdMs: number;
}

export type BackpressureLaneName = 'heavy_upload' | 'ai_inference';

export interface BackpressureLaneStats {
  inFlight: number;
  limit: number;
  rejected: number;
}

export interface BackpressureLimits {
  heavyUploadMax?: number;
  aiInferenceMax?: number;
}

const DEFAULT_WARN_THRESHOLD_MS = 500;
const NS_PER_MS = 1_000_000;

let eventLoopHistogram: IntervalHistogram | null = null;

function ensureEventLoopMonitor(): IntervalHistogram {
  if (!eventLoopHistogram) {
    eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 });
    eventLoopHistogram.enable();
  }
  return eventLoopHistogram;
}

function roundMs(ns: number): number {
  if (!Number.isFinite(ns) || ns <= 0) return 0;
  return Math.round((ns / NS_PER_MS) * 100) / 100;
}

export function getEventLoopLagSnapshot(warnThresholdMs?: number): EventLoopLagSnapshot {
  const hist = ensureEventLoopMonitor();
  const envWarn = Number(process.env.RDK_EVENT_LOOP_LAG_WARN_MS ?? '');
  const threshold = Number.isFinite(warnThresholdMs) && (warnThresholdMs ?? 0) > 0
    ? Number(warnThresholdMs)
    : Number.isFinite(envWarn) && envWarn > 0
      ? envWarn
      : DEFAULT_WARN_THRESHOLD_MS;
  const p99Ms = roundMs(hist.percentile(99));
  const meanMs = roundMs(hist.mean);
  const maxMs = roundMs(hist.max);
  return {
    status: p99Ms >= threshold ? 'degraded' : 'up',
    p99Ms,
    meanMs,
    maxMs,
    warnThresholdMs: threshold,
  };
}

export function classifyBackpressureLane(method: string, pathname: string): BackpressureLaneName | null {
  const upperMethod = method.toUpperCase();
  if (upperMethod === 'POST' || upperMethod === 'PUT') {
    if (
      pathname.startsWith('/api/data-center/ingest/')
      || pathname === '/api/ops/observability/data-center/assets/upload'
      || /^\/api\/ops\/observability\/vision-workshop\/experiments\/[^/]+\/(?:samples|results|device\/tuning_load)$/.test(pathname)
    ) {
      return 'heavy_upload';
    }
    if (
      pathname === '/api/ops/observability/assistant/chat'
      || pathname.startsWith('/api/ops/observability/copilot/')
    ) {
      return 'ai_inference';
    }
  }
  return null;
}

const activeLaneStats: Record<BackpressureLaneName, BackpressureLaneStats> = {
  heavy_upload: { inFlight: 0, limit: 6, rejected: 0 },
  ai_inference: { inFlight: 0, limit: 12, rejected: 0 },
};

export function getBackpressureStats(): Record<BackpressureLaneName, BackpressureLaneStats> {
  return {
    heavy_upload: { ...activeLaneStats.heavy_upload },
    ai_inference: { ...activeLaneStats.ai_inference },
  };
}

export function createHeavyRouteBackpressureMiddleware(limits: BackpressureLimits = {}): RequestHandler {
  const envUpload = Number(process.env.RDK_BACKPRESSURE_UPLOAD_MAX ?? '');
  const envAi = Number(process.env.RDK_BACKPRESSURE_AI_MAX ?? '');
  const laneLimits: Record<BackpressureLaneName, number> = {
    heavy_upload:
      Number.isInteger(limits.heavyUploadMax) && (limits.heavyUploadMax ?? 0) > 0
        ? Number(limits.heavyUploadMax)
        : Number.isInteger(envUpload) && envUpload > 0
          ? envUpload
          : 6,
    ai_inference:
      Number.isInteger(limits.aiInferenceMax) && (limits.aiInferenceMax ?? 0) > 0
        ? Number(limits.aiInferenceMax)
        : Number.isInteger(envAi) && envAi > 0
          ? envAi
          : 12,
  };

  // Use isolated counters per middleware instance while also mirroring the global
  // production instance stats for /readyz visibility.
  const localState: Record<BackpressureLaneName, BackpressureLaneStats> = {
    heavy_upload: { inFlight: 0, limit: laneLimits.heavy_upload, rejected: 0 },
    ai_inference: { inFlight: 0, limit: laneLimits.ai_inference, rejected: 0 },
  };
  activeLaneStats.heavy_upload = localState.heavy_upload;
  activeLaneStats.ai_inference = localState.ai_inference;

  return (req: Request, res: Response, next: NextFunction): void => {
    const lane = classifyBackpressureLane(req.method, req.path);
    if (!lane) {
      next();
      return;
    }
    const bucket = localState[lane];
    if (bucket.inFlight >= bucket.limit) {
      bucket.rejected += 1;
      res
        .status(503)
        .set('Retry-After', '2')
        .set('Cache-Control', 'no-store')
        .json({
          ok: false,
          error: 'overload_protection',
          lane,
          inFlight: bucket.inFlight,
          limit: bucket.limit,
        });
      return;
    }
    bucket.inFlight += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      bucket.inFlight = Math.max(0, bucket.inFlight - 1);
    };
    res.once('finish', release);
    res.once('close', release);
    next();
  };
}
