/**
 * Server-side record contract for the public observability API: what the store
 * keeps per run (run, spans, scores, evaluations, feedback) and the per-run
 * snapshot shape the PostgreSQL entity index persists.
 *
 * Dependency-free leaf: the in-process store, the PG index, the quality tables
 * and the snapshot repository all type against these records, and the narrow
 * modules no longer need to import the full store to name them.
 */
import type { StudioTraceSource } from '../../shared/studio-tracing.js';

export const PUBLIC_OBSERVABILITY_SPAN_SCHEMA = 'rdk.public.observability.span.v1' as const;

export type PublicObservabilityRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type PublicObservabilitySpanKind = 'agent' | 'generation' | 'tool' | 'retrieval' | 'http' | 'approval' | 'custom';
export type PublicObservabilityScalar = string | number | boolean;

export interface PublicObservabilityRunRecord {
  runId: string;
  traceId: string;
  owner: string;
  keyId: string;
  team?: string;
  objectType?: string;
  objectId?: string;
  objectName?: string;
  objectVersion?: string;
  projectId: string;
  environment: string;
  service: string;
  release?: string;
  name?: string;
  sessionRef?: string;
  metadata: Record<string, PublicObservabilityScalar>;
  status: PublicObservabilityRunStatus;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  firstSpanAt?: number;
  lastSpanAt?: number;
  spanCount: number;
  errorSpanCount: number;
  scoreCount: number;
  feedbackCount: number;
  evaluationCount: number;
  idempotencyKey?: string;
}

export interface PublicObservabilitySpanRecord {
  schema: typeof PUBLIC_OBSERVABILITY_SPAN_SCHEMA;
  runId: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  source: StudioTraceSource;
  kind: PublicObservabilitySpanKind;
  name: string;
  startTime: number;
  endTime: number;
  status: 'ok' | 'error';
  statusMessage?: string;
  attributes: Record<string, PublicObservabilityScalar>;
}

export interface PublicObservabilityScoreRecord {
  scoreId: string;
  runId: string;
  owner: string;
  name: string;
  value: number;
  dataType: string;
  source: string;
  comment?: string;
  evaluator?: string;
  dataset?: string;
  modelVersion?: string;
  promptVersion?: string;
  threshold?: number;
  status?: 'passed' | 'failed' | 'unrated';
  metadata?: Record<string, PublicObservabilityScalar>;
  createdAt: number;
}

export interface PublicObservabilityEvaluationRecord {
  evaluationId: string;
  runId: string;
  owner: string;
  name: string;
  value: number;
  evaluator: string;
  dataset?: string;
  modelVersion?: string;
  promptVersion?: string;
  threshold?: number;
  status: 'passed' | 'failed' | 'unrated';
  metadata: Record<string, PublicObservabilityScalar>;
  createdAt: number;
}

export interface PublicObservabilityFeedbackRecord {
  feedbackId: string;
  runId: string;
  owner: string;
  kind: 'up' | 'down';
  messageId?: string;
  comment?: string;
  userMessage?: string;
  assistantMessage?: string;
  timeline?: string;
  createdAt: number;
}

export interface PublicObservabilitySnapshotRun {
  run: PublicObservabilityRunRecord;
  spans: PublicObservabilitySpanRecord[];
  scores: PublicObservabilityScoreRecord[];
  feedback: PublicObservabilityFeedbackRecord[];
  evaluations: PublicObservabilityEvaluationRecord[];
}
