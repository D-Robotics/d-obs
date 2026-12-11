/** Read-only A1/B/A2 observations from owned, hash-checked camera archives. */
import { z } from 'zod';
import { analyzeVisionProcessedPng } from './vision-workshop-quality.js';
import type { VisionCameraFrame } from './vision-workshop-domain-types.js';
import { VisionWorkshopError, type VisionWorkshopService } from './vision-workshop-service.js';

const frameIds = z.array(z.string().min(1).max(100)).min(3).max(8);
export const visionCameraResponseInput = z.object({
  baselineFrameIds: frameIds, candidateFrameIds: frameIds, restoredFrameIds: frameIds,
  roi: z.object({ x: z.number().int().min(0), y: z.number().int().min(0), width: z.number().int().positive(), height: z.number().int().positive() }).strict().optional(),
}).strict().refine(input => {
  const ids = [...input.baselineFrameIds, ...input.candidateFrameIds, ...input.restoredFrameIds];
  return new Set(ids).size === ids.length;
}, 'Each archived frame may occur only once');
export type VisionCameraResponseInput = z.infer<typeof visionCameraResponseInput>;
const jsonQuery = z.string().max(3000).transform(value => { try { return JSON.parse(value); } catch { return null; } });
export const visionCameraResponseQuery = z.object({
  baselineFrameIds: jsonQuery, candidateFrameIds: jsonQuery, restoredFrameIds: jsonQuery, roi: jsonQuery.optional(),
}).strict().pipe(visionCameraResponseInput);

const mismatch = (reason: string): never => { throw new VisionWorkshopError('vision_response_evidence_mismatch', reason, 409); };
const identityFields = ['adapterId', 'board', 'sensorVendor', 'sensorModel', 'sdkVersion', 'cameraInterface', 'cameraMode', 'scene', 'width', 'height'] as const;
const range = (values: number[]) => ({ minimum: Math.min(...values), maximum: Math.max(...values), mean: values.reduce((a, b) => a + b, 0) / values.length });

export async function analyzeVisionCameraResponse(service: Pick<VisionWorkshopService, 'getExperiment' | 'readCameraFrame'>, owner: string, experimentId: string, request: VisionCameraResponseInput) {
  const input = visionCameraResponseInput.parse(request);
  const experiment = await service.getExperiment(owner, experimentId);
  const groupIds = [input.baselineFrameIds, input.candidateFrameIds, input.restoredFrameIds];
  const groups = groupIds.map(ids => ids.map(id => {
    const frame = experiment.cameraFrames.find(frame => frame.id === id);
    if (!frame) throw new VisionWorkshopError('not_found', 'Camera frame does not belong to this experiment', 404);
    return frame;
  }));
  const first = groups[0]![0]!;
  if (![first.adapterId, first.board, first.sensorModel, first.sdkVersion, first.scene].every(value => typeof value === 'string' && value.trim().length)) mismatch('Record the adapter, board, sensor, SDK and scene before comparing');
  let previousTimestamp = -Infinity;
  for (const [index, frames] of groups.entries()) for (const frame of frames) {
    if (frame.source !== 'runner' || frame.mimeType !== 'image/png') mismatch('Use archived runner PNG camera frames');
    if (identityFields.some(key => frame[key] !== first[key])) mismatch('All groups must share recorded camera identity, scene and dimensions');
    if (!frame.tuningHash || !/^[a-f0-9]{64}$/.test(frame.tuningHash)) mismatch('Each frame needs its actual configuration hash');
    const expectedHash = index === 1 ? groups[1]![0]!.tuningHash : first.tuningHash;
    if (frame.tuningHash !== expectedHash) mismatch('A1 and A2 must share one configuration; B must use one configuration');
    const timestamp = frame.capturedAt === undefined ? NaN : Date.parse(frame.capturedAt);
    if (!Number.isFinite(timestamp) || timestamp <= previousTimestamp) mismatch('Recorded capture times must increase strictly through A1, B and A2');
    previousTimestamp = timestamp;
  }
  if (groups[1]![0]!.tuningHash === first.tuningHash) mismatch('The B configuration must differ from A1/A2');

  const analyzeGroup = async (frames: VisionCameraFrame[]) => {
    const observations = [];
    // Decode sequentially: never retain all 24 potentially large PNG buffers.
    for (const frame of frames) {
      const stored = await service.readCameraFrame(owner, experimentId, frame.id);
      // readCameraFrame verifies the archive bytes against SHA256 and byteLength.
      if (stored.frame.hash !== frame.hash || stored.frame.tuningHash !== frame.tuningHash) mismatch('Archived frame binding changed during analysis');
      observations.push({ frameId: frame.id, sha256: frame.hash, byteLength: frame.byteLength, capturedAt: frame.capturedAt!, statistics: await analyzeVisionProcessedPng(stored.data, input.roi) });
    }
    return { tuningHash: frames[0]!.tuningHash!, frames: observations, meanLuma: range(observations.map(frame => frame.statistics.meanLuma)) };
  };
  const baseline = await analyzeGroup(groups[0]!); const candidate = await analyzeGroup(groups[1]!); const restored = await analyzeGroup(groups[2]!);
  const candidateRange = candidate.meanLuma; const baselineRange = baseline.meanLuma;
  return {
    contract: 'rdk.vision-camera-response.v1' as const, experimentId, inputKind: 'processed-camera-frame' as const,
    camera: Object.fromEntries(identityFields.map(key => [key, first[key] ?? null])),
    roi: baseline.frames[0]!.statistics.roi, baseline, candidate, restored,
    observations: {
      candidateMeanLumaDelta: candidateRange.mean - baselineRange.mean,
      restoredMeanLumaDelta: restored.meanLuma.mean - baselineRange.mean,
      candidateLumaRange: candidateRange.maximum < baselineRange.minimum ? 'below-baseline-range' as const : candidateRange.minimum > baselineRange.maximum ? 'above-baseline-range' as const : 'overlaps-baseline-range' as const,
      restoredLumaRangeOverlapsBaseline: restored.meanLuma.maximum >= baselineRange.minimum && restored.meanLuma.minimum <= baselineRange.maximum,
    },
    qualityVerification: 'unverified' as const, qualityAccepted: false, physicalExposureVerified: false, fullConfigurationRestorationVerified: false,
    limitations: [
      'A1/B/A2 use different captured images, not identical Bayer Raw. Recorded scene and identity do not independently verify fixed lighting, focus or physical hardware.',
      'Mean luma uses normalized processed PNG output code values, without linearization. A brightness response or overlapping A2 range does not prove physical exposure, SDK timing or complete configuration restoration.',
      'These statistics do not measure readable strokes, sharpness, MTF, SNR or color accuracy. No image-quality improvement is accepted; inspect real images and separate acceptance evidence.',
      'Capture timestamps and tuning hashes are archived runner evidence, not a fresh device probe, continuous-cadence qualification or independent SDK readback.',
    ],
  };
}
