/**
 * Builds a perception diagnosis receipt from a terminal vision-workshop AI
 * debug run. Pure mapping: no device access, no raw frames, only bounded
 * scalars, frame hashes and closed enums accepted by the robot-episode ledger.
 */
import { createHash } from 'node:crypto';
import {
  ROBOT_PERCEPTION_QUALITY_FLAGS,
  type RobotPerceptionDiagnosisInput,
  type RobotPerceptionQualityFlag,
  type RobotPerceptionVerdict,
} from '../../shared/robot-episode.js';

export interface VisionPerceptionObservationStats {
  meanLuma?: number;
  stdLuma?: number;
  nearBlackRatio?: number;
  nearWhiteRatio?: number;
  edgeGradientMean?: number;
  flatPatchNoiseProxy?: number;
  meanSaturation?: number;
}

export interface VisionPerceptionObservation {
  frameId?: string;
  frameHash?: string;
  statistics?: VisionPerceptionObservationStats;
}

export interface VisionPerceptionIteration {
  index?: number;
  model?: string;
  before?: VisionPerceptionObservation;
  after?: VisionPerceptionObservation;
}

export interface VisionPerceptionAssessment {
  improved?: boolean;
  sceneUsable?: boolean;
  goalSatisfied?: boolean;
  issue?: 'exposure' | 'color' | 'blur' | 'noise' | 'scene' | 'acceptable' | 'unknown';
}

export interface VisionPerceptionRun {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled' | 'interrupted';
  adjustmentCount: number;
  goalSatisfied?: boolean;
  failurePhase?: 'snapshot' | 'capture' | 'model' | 'apply' | 'restore';
  createdAt: string;
  updatedAt?: string;
  completedAt?: string;
  iterations?: VisionPerceptionIteration[];
  original?: { frameId?: string; frameHash?: string; assessment?: VisionPerceptionAssessment };
  best?: { frameId?: string; frameHash?: string; iteration?: number; assessment?: VisionPerceptionAssessment };
  final?: { frameId?: string; frameHash?: string; restored?: boolean; streamVerification?: 'verified' | 'unverified' | 'failed' };
}

const TERMINAL = new Set(['completed', 'failed', 'canceled', 'interrupted']);
const MAX_METRICS = 24;
const MAX_MODEL = 200;

function validTimestamp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

function observationFor(run: VisionPerceptionRun, frameHash: string | undefined): VisionPerceptionObservation | undefined {
  const observations: VisionPerceptionObservation[] = [];
  for (const iteration of run.iterations ?? []) {
    if (iteration.before) observations.push(iteration.before);
    if (iteration.after) observations.push(iteration.after);
  }
  if (frameHash) {
    const exact = observations.find((item) => item.frameHash === frameHash && item.statistics);
    if (exact) return exact;
  }
  for (let index = observations.length - 1; index >= 0; index -= 1) {
    if (observations[index]!.statistics) return observations[index];
  }
  return observations[observations.length - 1];
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function qualityFlagsFrom(
  assessment: VisionPerceptionAssessment | undefined,
  stats: VisionPerceptionObservationStats | undefined,
): RobotPerceptionQualityFlag[] {
  const flags = new Set<RobotPerceptionQualityFlag>();
  const issue = assessment?.issue;
  if (issue === 'exposure') {
    if ((stats?.nearWhiteRatio ?? 0) > 0.15) flags.add('overexposed');
    if ((stats?.nearBlackRatio ?? 0) > 0.15) flags.add('underexposed');
  } else if (issue === 'color') {
    flags.add('color_cast');
  } else if (issue === 'blur') {
    flags.add('defocus');
  } else if (issue === 'noise') {
    flags.add('noise');
  } else if (issue === 'scene') {
    flags.add('occlusion');
  }
  if (assessment?.sceneUsable === false) flags.add('occlusion');
  return ROBOT_PERCEPTION_QUALITY_FLAGS.filter((flag) => flags.has(flag));
}

function safeObservationId(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 100 ? trimmed : undefined;
}

function diagnosisIdFor(runId: string): string {
  const sanitized = runId.replace(/[^A-Za-z0-9_.:-]/g, '_');
  const candidate = 'vision:' + sanitized;
  if (candidate.length <= 128) return candidate;
  return 'vision:' + createHash('sha256').update(runId).digest('hex');
}

/**
 * Returns null while the run is not terminal. Terminal runs always produce a
 * receipt; completed runs are healthy/degraded/occluded, any failed/canceled/
 * interrupted run is inconclusive with the recorded failure phase.
 */
export function buildVisionPerceptionDiagnosis(
  experimentId: string,
  run: VisionPerceptionRun,
): RobotPerceptionDiagnosisInput | null {
  if (!TERMINAL.has(run.status)) return null;
  const assessment = run.best?.assessment ?? run.original?.assessment;
  const frameHash = run.best?.frameHash ?? run.original?.frameHash ?? run.final?.frameHash;
  const frameId = run.best?.frameId ?? run.original?.frameId ?? run.final?.frameId;
  const observation = observationFor(run, frameHash);
  const stats = observation?.statistics;
  let verdict: RobotPerceptionVerdict;
  if (run.status === 'completed') {
    if (run.goalSatisfied) verdict = 'healthy';
    else if (assessment?.sceneUsable === false || assessment?.issue === 'scene') verdict = 'occlusion';
    else verdict = 'perception_degraded';
  } else {
    verdict = 'inconclusive';
  }
  const qualityFlags = verdict === 'healthy' ? [] : qualityFlagsFrom(assessment, stats);
  const metrics: Record<string, number | boolean | string> = {};
  if (stats) {
    for (const key of [
      'meanLuma',
      'stdLuma',
      'nearBlackRatio',
      'nearWhiteRatio',
      'meanSaturation',
      'edgeGradientMean',
      'flatPatchNoiseProxy',
    ] as const) {
      const value = stats[key];
      if (typeof value === 'number' && Number.isFinite(value)) metrics[key] = round(value);
    }
  }
  metrics.iterations = run.iterations?.length ?? 0;
  if (Object.keys(metrics).length > MAX_METRICS) {
    for (const key of Object.keys(metrics).slice(MAX_METRICS)) delete metrics[key];
  }
  const model = (run.iterations ?? [])
    .map((item) => item.model)
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0 && item.length <= MAX_MODEL)
    .at(-1);
  const startedAt = validTimestamp(run.createdAt);
  const rawEndedAt = validTimestamp(run.completedAt) ?? validTimestamp(run.updatedAt) ?? validTimestamp(run.createdAt);
  const endedAt = startedAt && rawEndedAt && Date.parse(rawEndedAt) >= Date.parse(startedAt) ? rawEndedAt : startedAt;
  const failurePhase = run.status === 'completed' ? undefined : run.failurePhase;
  const experiment = safeObservationId(experimentId);
  const runRef = safeObservationId(run.id);
  return {
    diagnosisId: diagnosisIdFor(run.id),
    source: 'vision_workshop',
    ...(experiment ? { experimentId: experiment } : {}),
    ...(runRef ? { runId: runRef } : {}),
    ...(frameId ? { frameId: safeObservationId(frameId) ?? undefined } : {}),
    ...(frameHash && /^[a-f0-9]{64}$/.test(frameHash) ? { frameHash } : {}),
    ...(model ? { model } : {}),
    verdict,
    ...(qualityFlags.length ? { qualityFlags } : {}),
    ...(failurePhase ? { failurePhase } : {}),
    ...(Object.keys(metrics).length ? { metrics } : {}),
    adjustments: Math.max(0, Math.min(100, Math.trunc(run.adjustmentCount))),
    goalSatisfied: Boolean(run.goalSatisfied),
    ...(startedAt ? { startedAt } : {}),
    ...(endedAt ? { endedAt } : {}),
  };
}
