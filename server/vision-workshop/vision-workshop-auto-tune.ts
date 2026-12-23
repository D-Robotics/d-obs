/** Deterministic multi-parameter camera auto tuning shared by offline planning and online execution. */
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { analyzeVisionProcessedPng, decodeVisionRgbPng } from './vision-workshop-quality.js';
import { fitVisionRgbPng, renderVisionAutoTunePreview, VISION_AUTO_TUNE_PREVIEW_MODEL, VISION_BLIND_REVIEW_SCHEMA } from './vision-workshop-auto-tune-preview.js';
import { buildVisionBlindReviewPage, summarizeVisionBlindReviewVotes, VISION_BLIND_REVIEW_VOTE_SCHEMA, type VisionBlindReviewImageMeta, type VisionBlindReviewReveal, type VisionBlindReviewVote } from './vision-workshop-blind-review.js';
import {
  VisionDeviceExecutionError,
  VisionDeviceRegistry,
  visionDeviceFailureReceipt as failureReceipt,
  validateVisionCameraControls,
  type VisionDeviceContext,
} from './vision-workshop-device.js';
import { VisionWorkshopError, type VisionWorkshopService } from './vision-workshop-service.js';
import type { VisionCameraControl, VisionCameraControls, VisionDeviceOperation, VisionJsonObject, VisionOutputStatistics } from './vision-workshop-domain-types.js';
import { visionDeviceLedgerReceipt as ledgerReceipt } from './vision-workshop-device-receipt.js';
import { visionControlSemantic, type VisionControlSemantic } from './vision-workshop-camera-capability.js';

export const VISION_AUTO_TUNE_SCHEMA = 'rdk.vision-auto-tune.v1';
export const VISION_AUTO_TUNE_PLAN_SCHEMA = 'rdk.vision-auto-tune-plan.v1';

export interface VisionAutoTuneTargets {
  meanLuma: number;
  stdLuma: number;
  nearWhiteMax: number;
  nearBlackMax: number;
  wbTolerance: number;
  minScoreGain: number;
  lockBrightness: boolean;
  preferWhiteBalance: boolean;
  saturation: 'increase' | 'decrease' | null;
  gamma: 'lift' | 'lower' | null;
  sharpness: 'increase' | 'decrease' | null;
}

export interface VisionAutoTuneScore {
  total: number;
  components: { exposure: number; contrast: number; whiteBalance: number; clipping: number; detail: number; tone: number };
  targets: VisionAutoTuneTargets;
}

export interface VisionAutoTuneAssessment {
  exposure: 'dark' | 'balanced' | 'bright';
  contrast: 'low' | 'balanced' | 'high';
  clipping: 'ok' | 'highlights' | 'shadows';
  whiteBalance: 'neutral' | 'warm' | 'cool' | 'mixed';
}

export interface VisionAutoTuneChange {
  key: string;
  from: number | boolean;
  to: number | boolean;
  reason: string;
}

export interface VisionAutoTunePlan {
  schema: typeof VISION_AUTO_TUNE_PLAN_SCHEMA;
  source: 'deterministic';
  goal: string;
  targets: VisionAutoTuneTargets;
  assessment: VisionAutoTuneAssessment;
  changes: VisionAutoTuneChange[];
  values: Record<string, number | boolean>;
  summary: string;
}

export interface VisionAutoTuneEvaluation {
  improved: boolean;
  deltaScore: number;
  beforeScore: number;
  afterScore: number;
  regressions: string[];
  reasons: string[];
}

export interface VisionAutoTuneCompactStatistics {
  sampledPixels: number;
  meanLuma: number;
  stdLuma: number;
  nearBlackRatio: number;
  nearWhiteRatio: number;
  channelMeans: { r: number; g: number; b: number };
  percentiles?: VisionOutputStatistics['percentiles'];
  meanSaturation?: number;
  neutralChannelMeans?: { r: number; g: number; b: number };
  neutralPixelRatio?: number;
  blockGrid?: VisionOutputStatistics['blockGrid'];
  edgeGradientMean?: number;
  flatPatchNoiseProxy?: number;
}

export function compactVisionAutoTuneStatistics(statistics: VisionOutputStatistics): VisionAutoTuneCompactStatistics {
  const round6 = (value: number) => Number(value.toFixed(6));
  return {
    sampledPixels: statistics.sampledPixels,
    meanLuma: round6(statistics.meanLuma),
    stdLuma: round6(statistics.stdLuma),
    nearBlackRatio: round6(statistics.nearBlackRatio),
    nearWhiteRatio: round6(statistics.nearWhiteRatio),
    channelMeans: { r: round6(statistics.channelMeans.r), g: round6(statistics.channelMeans.g), b: round6(statistics.channelMeans.b) },
    ...(statistics.percentiles ? { percentiles: { p01: round6(statistics.percentiles.p01), p05: round6(statistics.percentiles.p05), p50: round6(statistics.percentiles.p50), p95: round6(statistics.percentiles.p95), p99: round6(statistics.percentiles.p99) } } : {}),
    ...(typeof statistics.meanSaturation === 'number' && Number.isFinite(statistics.meanSaturation) ? { meanSaturation: round6(statistics.meanSaturation) } : {}),
    ...(statistics.neutralChannelMeans ? { neutralChannelMeans: { r: round6(statistics.neutralChannelMeans.r), g: round6(statistics.neutralChannelMeans.g), b: round6(statistics.neutralChannelMeans.b) }, neutralPixelRatio: round6(statistics.neutralPixelRatio ?? 0) } : {}),
    ...(statistics.blockGrid ? { blockGrid: { rows: statistics.blockGrid.rows, columns: statistics.blockGrid.columns, blocks: statistics.blockGrid.blocks.map(block => ({ row: block.row, column: block.column, meanLuma: round6(block.meanLuma), nearBlackRatio: round6(block.nearBlackRatio), nearWhiteRatio: round6(block.nearWhiteRatio) })) } } : {}),
    ...(typeof statistics.edgeGradientMean === 'number' && Number.isFinite(statistics.edgeGradientMean) ? { edgeGradientMean: round6(statistics.edgeGradientMean) } : {}),
    ...(typeof statistics.flatPatchNoiseProxy === 'number' && Number.isFinite(statistics.flatPatchNoiseProxy) ? { flatPatchNoiseProxy: round6(statistics.flatPatchNoiseProxy) } : {}),
  };
}

/** Map a free-form goal to bounded target values. Unknown goals use balanced defaults. */
export function visionAutoTuneTargets(goal = ''): VisionAutoTuneTargets {
  const text = (typeof goal === 'string' ? goal : '').replace(/不过曝|不要过曝|避免过曝|别过曝|不溢出/g, '');
  const asksExposure = /提亮|暗光|偏暗|太暗|增加亮度|提升亮度|亮一点|调亮|压暗|过曝|过亮|高光|曝光|亮度|对比/.test(text);
  const asksColor = /白平衡|偏色|色温|偏黄|偏蓝|校正.{0,4}色|色彩/.test(text);
  const explicitLock = /亮度不变|保持亮度|只.{0,4}白平衡|仅.{0,4}白平衡/.test(text);
  let meanLuma = 0.47;
  if (/压暗|过曝|过亮|高光|降低曝光|太亮/.test(text)) meanLuma = 0.40;
  else if (/提亮|暗光|偏暗|太暗|增加亮度|提升亮度|亮一点|调亮/.test(text)) meanLuma = 0.53;
  const lockBrightness = explicitLock || (asksColor && !asksExposure);
  if (lockBrightness) meanLuma = 0.47; // Resolved to the source frame mean at scoring/planning time.
  const saturation = /降低饱和|过饱和|减饱和/.test(text) ? 'decrease' : /提高饱和|提升饱和|更鲜艳|鲜艳|加饱和/.test(text) ? 'increase' : null;
  const gamma = /降低伽马|降低gamma|压暗中间调/.test(text) ? 'lower' as const : /暗部细节|阴影细节|提亮暗部|通透/.test(text) ? 'lift' as const : null;
  const sharpness = /降锐|降低锐度|过锐|柔和/.test(text) ? 'decrease' as const : /提升锐度|提高锐度|更清晰|清晰度|锐度|锐化/.test(text) ? 'increase' as const : null;
  return { meanLuma, stdLuma: 0.23, nearWhiteMax: 0.08, nearBlackMax: 0.04, wbTolerance: 0.08, minScoreGain: 1.5, lockBrightness, preferWhiteBalance: asksColor, saturation, gamma, sharpness };
}

function effectiveVisionAutoTuneTargets(targets: VisionAutoTuneTargets, statistics: VisionOutputStatistics): VisionAutoTuneTargets {
  return targets.lockBrightness ? { ...targets, meanLuma: statistics.meanLuma, lockBrightness: false } : targets;
}

function whiteBalanceChannels(statistics: VisionOutputStatistics): { r: number; g: number; b: number; source: 'neutral_pixels' | 'all_pixels' } {
  if (statistics.neutralChannelMeans && (statistics.neutralPixelRatio ?? 0) >= 0.03) {
    return { ...statistics.neutralChannelMeans, source: 'neutral_pixels' };
  }
  return { ...statistics.channelMeans, source: 'all_pixels' };
}

function whiteBalanceError(statistics: VisionOutputStatistics): number {
  const channels = whiteBalanceChannels(statistics);
  const green = Math.max(channels.g, 1e-4);
  const redOverGreen = Math.max(channels.r / green, 1e-3);
  const blueOverGreen = Math.max(channels.b / green, 1e-3);
  return (Math.abs(Math.log(redOverGreen)) + Math.abs(Math.log(blueOverGreen))) / 2;
}

function whiteBalanceBias(statistics: VisionOutputStatistics): number {
  const channels = whiteBalanceChannels(statistics);
  const green = Math.max(channels.g, 1e-4);
  return Math.log(Math.max(channels.r / green, 1e-3)) - Math.log(Math.max(channels.b / green, 1e-3));
}

/** Tonal-distribution component: penalize crushed shadows (p05) and highlighted clipping risk (p95). Missing percentiles are neutral. */
function toneQuality(statistics: VisionOutputStatistics): number {
  const p = statistics.percentiles;
  if (!p) return 1;
  const shadowPenalty = Math.min(1, Math.max(0, (0.04 - p.p05) / 0.04));
  const highlightPenalty = Math.min(1, Math.max(0, (p.p95 - 0.96) / 0.04));
  return Math.min(1, Math.max(0, 1 - 0.5 * shadowPenalty - 0.5 * highlightPenalty));
}

/** Deterministic objective score in 0..100: closer to target exposure/contrast/neutral WB with less clipping scores higher. */
export function scoreVisionAutoTune(statistics: VisionOutputStatistics, inputTargets: VisionAutoTuneTargets): VisionAutoTuneScore {
  const targets = effectiveVisionAutoTuneTargets(inputTargets, statistics);
  const exposure = Math.exp(-(((statistics.meanLuma - targets.meanLuma) / 0.16) ** 2));
  const contrast = Math.exp(-(((statistics.stdLuma - targets.stdLuma) / 0.14) ** 2));
  const balanceError = whiteBalanceError(statistics);
  const whiteBalance = Math.exp(-((balanceError / 0.12) ** 2));
  const over = Math.min(1, Math.max(0, (statistics.nearWhiteRatio - 0.05) / 0.12));
  const under = Math.min(1, Math.max(0, (statistics.nearBlackRatio - 0.03) / 0.08));
  const clipping = Math.max(0, 1 - 0.6 * over - 0.4 * under);
  const detailBase = typeof statistics.edgeGradientMean === 'number' && Number.isFinite(statistics.edgeGradientMean)
    ? Math.min(1, Math.max(0, statistics.edgeGradientMean / 0.012)) : 0.5;
  const noiseProxy = typeof statistics.flatPatchNoiseProxy === 'number' && Number.isFinite(statistics.flatPatchNoiseProxy) ? statistics.flatPatchNoiseProxy : 0;
  const noisePenalty = Math.min(1, Math.max(0, (noiseProxy - 0.008) / 0.032));
  const detail = detailBase * (1 - 0.35 * noisePenalty);
  const tone = toneQuality(statistics);
  const total = 100 * Math.min(1, Math.max(0, exposure * 0.34 + contrast * 0.20 + whiteBalance * 0.13 + clipping * 0.13 + detail * 0.07 + tone * 0.13));
  const round = (value: number) => Number(value.toFixed(4));
  return {
    total: round(total),
    components: { exposure: round(exposure), contrast: round(contrast), whiteBalance: round(whiteBalance), clipping: round(clipping), detail: round(detail), tone: round(tone) },
    targets,
  };
}

type NumericControlRow = Extract<VisionCameraControl, { value: number }>;

interface SemanticNumericRow { key: string; row: NumericControlRow }
interface SemanticBooleanRow { key: string; value: boolean; writable: boolean }
interface ManualNumericAccess extends SemanticNumericRow { autoSwitch?: SemanticBooleanRow; needsAutoOff: boolean }

const AUTO_SEMANTIC_FOR_CONTROL: Partial<Record<VisionControlSemantic, VisionControlSemantic>> = {
  exposureUs: 'autoExposure', gain: 'autoExposure',
  whiteBalanceTemperature: 'autoWhiteBalance', redGain: 'autoWhiteBalance', blueGain: 'autoWhiteBalance',
  brightness: 'autoColorProcessing', contrast: 'autoColorProcessing', saturation: 'autoColorProcessing',
  hue: 'autoColorProcessing', gamma: 'autoColorProcessing', sharpness: 'autoColorProcessing',
};

/** Resolve by exact adapter key first, then by reviewed semantic so cameras with different aliases share one solver. */
function findSemanticNumeric(controls: VisionCameraControls, semantic: VisionControlSemantic): SemanticNumericRow | undefined {
  const exact = controls[semantic];
  if (exact && typeof exact.value === 'number') return { key: semantic, row: exact as NumericControlRow };
  for (const [key, row] of Object.entries(controls)) {
    if (typeof row.value === 'number' && visionControlSemantic(key, row.nativeName) === semantic) return { key, row: row as NumericControlRow };
  }
  return undefined;
}

function findSemanticBoolean(controls: VisionCameraControls, semantic: VisionControlSemantic): SemanticBooleanRow | undefined {
  const exact = controls[semantic];
  if (exact && typeof exact.value === 'boolean') return { key: semantic, value: exact.value, writable: exact.writable === true };
  for (const [key, row] of Object.entries(controls)) {
    if (typeof row.value === 'boolean' && visionControlSemantic(key, row.nativeName) === semantic) return { key, value: row.value, writable: row.writable === true };
  }
  return undefined;
}

function manualNumericAccess(controls: VisionCameraControls, semantic: VisionControlSemantic): ManualNumericAccess | undefined {
  const found = findSemanticNumeric(controls, semantic);
  if (!found || found.row.writable === false) return undefined;
  const autoSemantic = AUTO_SEMANTIC_FOR_CONTROL[semantic];
  const autoSwitch = autoSemantic ? findSemanticBoolean(controls, autoSemantic) : undefined;
  const active = found.row.active !== false;
  if (!active && !autoSwitch?.writable) return undefined;
  return { ...found, ...(autoSwitch ? { autoSwitch } : {}), needsAutoOff: Boolean(autoSwitch?.writable && autoSwitch.value === true) };
}

function roundToStep(step: number | undefined): number {
  return step && Number.isFinite(step) && step > 0 ? step : 1;
}

function snapToStep(row: NumericControlRow, desired: number): number {
  const step = row.step && Number.isFinite(row.step) && row.step > 0 ? row.step : 1;
  const clamped = Math.min(row.max, Math.max(row.min, desired));
  const snapped = row.min + Math.round((clamped - row.min) / step) * step;
  const bounded = Math.min(row.max, Math.max(row.min, snapped));
  return Number(bounded.toFixed(6));
}

function assessVisionStatistics(statistics: VisionOutputStatistics, targets: VisionAutoTuneTargets): VisionAutoTuneAssessment {
  const effective = effectiveVisionAutoTuneTargets(targets, statistics);
  const exposure: VisionAutoTuneAssessment['exposure'] = statistics.meanLuma < effective.meanLuma - 0.04 ? 'dark' : statistics.meanLuma > effective.meanLuma + 0.04 ? 'bright' : 'balanced';
  const contrast: VisionAutoTuneAssessment['contrast'] = statistics.stdLuma < effective.stdLuma - 0.025 ? 'low' : statistics.stdLuma > effective.stdLuma + 0.04 ? 'high' : 'balanced';
  const clipping: VisionAutoTuneAssessment['clipping'] = statistics.nearWhiteRatio > effective.nearWhiteMax ? 'highlights' : statistics.nearBlackRatio > effective.nearBlackMax ? 'shadows' : 'ok';
  const warmCool = whiteBalanceBias(statistics);
  const whiteBalance: VisionAutoTuneAssessment['whiteBalance'] = Math.abs(warmCool) <= 0.03 ? 'neutral' : warmCool > 0 ? 'warm' : 'cool';
  return { exposure, contrast, clipping, whiteBalance };
}

/** One deterministic plan: compute bounded multi-control changes from real statistics and recorded ranges. */
export function planVisionAutoTune(statistics: VisionOutputStatistics, controlsInput: VisionCameraControls, options: { goal?: string; targets?: VisionAutoTuneTargets } = {}): VisionAutoTunePlan {
  const goal = typeof options.goal === 'string' ? options.goal : '';
  const targets = options.targets ?? visionAutoTuneTargets(goal);
  const controls = validateVisionCameraControls(controlsInput);
  const effective = effectiveVisionAutoTuneTargets(targets, statistics);
  const assessment = assessVisionStatistics(statistics, targets);
  const changes: VisionAutoTuneChange[] = [];
  const values: Record<string, number | boolean> = {};
  const notes: string[] = [];
  const add = (key: string, from: number | boolean, to: number | boolean, reason: string) => {
    if (from === to || Object.hasOwn(values, key)) return;
    changes.push({ key, from, to, reason });
    values[key] = to;
  };

  const warmCoolBias = whiteBalanceBias(statistics);
  const balanceError = whiteBalanceError(statistics);
  const autoWB = findSemanticBoolean(controls, 'autoWhiteBalance');
  const autoWhiteBalanceOn = autoWB?.value;
  const temperature = findSemanticNumeric(controls, 'whiteBalanceTemperature');
  const availableTemperature = temperature && temperature.row.writable !== false
    && (temperature.row.active !== false || Boolean(autoWB?.writable)) ? temperature : undefined;
  let whiteBalanceAddressed = false;
  if (availableTemperature && Math.abs(warmCoolBias) > 0.02 && balanceError > 0.03) {
    const wantsManual = autoWhiteBalanceOn !== true || (autoWB?.writable && (targets.preferWhiteBalance || Math.abs(warmCoolBias) > 0.12));
    if (wantsManual) {
      const step = roundToStep(availableTemperature.row.step);
      const delta = Math.max(-300, Math.min(300, Math.round((warmCoolBias * 1800) / step) * step));
      const desired = snapToStep(availableTemperature.row, availableTemperature.row.value + delta);
      if (desired !== availableTemperature.row.value) {
        if (autoWhiteBalanceOn === true && autoWB?.writable) add(autoWB.key, true, false, '切换到手动白平衡以执行色温校正');
        add(availableTemperature.key, availableTemperature.row.value, desired, warmCoolBias > 0 ? '画面偏暖，提高色温并校正白平衡' : '画面偏冷，降低色温并校正白平衡');
        whiteBalanceAddressed = true;
      }
    }
  } else if (availableTemperature && autoWhiteBalanceOn === false && Math.abs(warmCoolBias) > 0.03) {
    notes.push('白平衡偏差低于校正死区，保持当前色温');
  }
  // Generic fallback for cameras that only expose RGB white-balance gains instead of a temperature control.
  if (!whiteBalanceAddressed && !availableTemperature && Math.abs(warmCoolBias) > 0.02 && balanceError > 0.03
    && (targets.preferWhiteBalance || Math.abs(warmCoolBias) > 0.12)) {
    const warm = warmCoolBias > 0;
    const candidates: Array<{ semantic: VisionControlSemantic; direction: 1 | -1 }> = warm
      ? [{ semantic: 'redGain', direction: -1 }, { semantic: 'blueGain', direction: 1 }]
      : [{ semantic: 'blueGain', direction: -1 }, { semantic: 'redGain', direction: 1 }];
    const autoBlocks = autoWhiteBalanceOn === true && !autoWB?.writable;
    if (!autoBlocks) {
      for (const candidate of candidates) {
        const access = manualNumericAccess(controls, candidate.semantic);
        if (!access) continue;
        const span = Math.max(0, access.row.max - access.row.min);
        const step = roundToStep(access.row.step);
        const magnitude = Math.max(step, Math.min(span * 0.25, Math.round((span * Math.min(0.25, Math.abs(warmCoolBias) * 0.8)) / step) * step));
        const desired = snapToStep(access.row, access.row.value + candidate.direction * magnitude);
        if (desired === access.row.value) continue;
        if (autoWhiteBalanceOn === true && autoWB?.writable) add(autoWB.key, true, false, '切换到手动白平衡以调整 RGB 增益');
        add(access.key, access.row.value, desired, candidate.semantic === 'redGain'
          ? (candidate.direction < 0 ? '画面偏暖，降低红色增益校正偏色' : '画面偏冷，提高红色增益校正偏色')
          : (candidate.direction < 0 ? '画面偏冷，降低蓝色增益校正偏色' : '画面偏暖，提高蓝色增益校正偏色'));
        whiteBalanceAddressed = true;
        break;
      }
    }
  }

  const exposureError = effective.meanLuma - statistics.meanLuma;
  const highlightsHigh = statistics.nearWhiteRatio > effective.nearWhiteMax;
  const shadowsHigh = statistics.nearBlackRatio > effective.nearBlackMax;
  const p95 = statistics.percentiles?.p95;
  const highlightPressure = statistics.nearWhiteRatio > effective.nearWhiteMax * 0.55 || (typeof p95 === 'number' && p95 > 0.975);
  const brightnessAccess = manualNumericAccess(controls, 'brightness');
  if (brightnessAccess && !targets.lockBrightness && Math.abs(exposureError) > 0.015) {
    if (exposureError > 0 && highlightsHigh) notes.push('高光占比已偏高，暂不继续提亮');
    else {
      let delta = Math.max(-20, Math.min(20, Math.round(exposureError * 360)));
      if (exposureError > 0 && highlightPressure) {
        delta = Math.min(delta, Math.max(2, Math.round(Math.abs(delta) * 0.25)));
        notes.push('高光余量偏紧，缩小提亮步长以避免溢出');
      }
      const desired = snapToStep(brightnessAccess.row, brightnessAccess.row.value + delta);
      if (desired !== brightnessAccess.row.value) {
        if (brightnessAccess.needsAutoOff && brightnessAccess.autoSwitch) add(brightnessAccess.autoSwitch.key, true, false, '关闭自动色彩处理以调整亮度');
        add(brightnessAccess.key, brightnessAccess.row.value, desired, exposureError > 0 ? '平均亮度低于目标，提升亮度' : '平均亮度高于目标，降低亮度');
      }
    }
  } else if (!brightnessAccess && !targets.lockBrightness && Math.abs(exposureError) > 0.015) {
    // Cameras without a brightness control fall back to actual exposure time, then gain.
    if (exposureError > 0 && highlightsHigh) notes.push('高光占比已偏高，暂不继续提亮');
    else {
      const exposureAccess = manualNumericAccess(controls, 'exposureUs');
      const gainAccess = manualNumericAccess(controls, 'gain');
      const exposureUsable = exposureAccess && (exposureError < 0 || exposureAccess.row.value < exposureAccess.row.max);
      if (exposureAccess && exposureUsable) {
        const factor = 2 ** Math.max(-0.6, Math.min(0.6, exposureError * 2.2));
        const desired = snapToStep(exposureAccess.row, exposureAccess.row.value * factor);
        if (desired !== exposureAccess.row.value) {
          if (exposureAccess.needsAutoOff && exposureAccess.autoSwitch) add(exposureAccess.autoSwitch.key, true, false, '关闭自动曝光以调整曝光时间');
          add(exposureAccess.key, exposureAccess.row.value, desired, exposureError > 0 ? '平均亮度低于目标，延长曝光时间' : '平均亮度高于目标，缩短曝光时间');
        }
      } else if (gainAccess && exposureError > 0.04) {
        const factor = 2 ** Math.max(0, Math.min(0.5, exposureError * 1.2));
        const desired = snapToStep(gainAccess.row, gainAccess.row.value * factor);
        if (desired !== gainAccess.row.value) {
          if (gainAccess.needsAutoOff && gainAccess.autoSwitch) add(gainAccess.autoSwitch.key, true, false, '关闭自动曝光以调整增益');
          add(gainAccess.key, gainAccess.row.value, desired, '平均亮度低于目标且无可用曝光/亮度控制，提高增益');
        }
      }
    }
  }

  const contrastError = effective.stdLuma - statistics.stdLuma;
  const contrastAccess = manualNumericAccess(controls, 'contrast');
  if (contrastAccess && !targets.lockBrightness && Math.abs(contrastError) > 0.02) {
    if (contrastError > 0 && (highlightsHigh || shadowsHigh)) notes.push('裁切占比偏高，暂不提高对比度');
    else {
      const delta = Math.max(-14, Math.min(14, Math.round(contrastError / 0.0035)));
      const desired = snapToStep(contrastAccess.row, contrastAccess.row.value + delta);
      if (desired !== contrastAccess.row.value) {
        if (contrastAccess.needsAutoOff && contrastAccess.autoSwitch) add(contrastAccess.autoSwitch.key, true, false, '关闭自动色彩处理以调整对比度');
        add(contrastAccess.key, contrastAccess.row.value, desired, contrastError > 0 ? '对比度偏低，提高对比度' : '对比度偏高，降低对比度');
      }
    }
  }

  const gammaAccess = manualNumericAccess(controls, 'gamma');
  if (gammaAccess && targets.gamma && !targets.lockBrightness) {
    const p05 = statistics.percentiles?.p05;
    const shadowDeficit = exposureError > 0.02 || (typeof p05 === 'number' && p05 < 0.09);
    if (targets.gamma === 'lift' && shadowDeficit && !highlightsHigh) {
      const span = gammaAccess.row.max - gammaAccess.row.min;
      const step = roundToStep(gammaAccess.row.step);
      const magnitude = Math.max(step, Math.min(span * 0.12, Math.round((span * 0.06) / step) * step));
      const desired = snapToStep(gammaAccess.row, gammaAccess.row.value + magnitude);
      if (desired !== gammaAccess.row.value) {
        if (gammaAccess.needsAutoOff && gammaAccess.autoSwitch) add(gammaAccess.autoSwitch.key, true, false, '关闭自动色彩处理以调整伽马');
        add(gammaAccess.key, gammaAccess.row.value, desired, '提升伽马以抬起暗部中间调');
      }
    } else if (targets.gamma === 'lower' && (exposureError < -0.02 || (highlightsHigh && exposureError <= 0.02))) {
      const span = gammaAccess.row.max - gammaAccess.row.min;
      const step = roundToStep(gammaAccess.row.step);
      const magnitude = Math.max(step, Math.min(span * 0.12, Math.round((span * 0.06) / step) * step));
      const desired = snapToStep(gammaAccess.row, gammaAccess.row.value - magnitude);
      if (desired !== gammaAccess.row.value) {
        if (gammaAccess.needsAutoOff && gammaAccess.autoSwitch) add(gammaAccess.autoSwitch.key, true, false, '关闭自动色彩处理以调整伽马');
        add(gammaAccess.key, gammaAccess.row.value, desired, '降低伽马以压暗中间调');
      }
    }
  }

  const saturationAccess = manualNumericAccess(controls, 'saturation');
  if (saturationAccess && targets.saturation) {
    const span = saturationAccess.row.max - saturationAccess.row.min;
    const delta = Math.max(3, Math.min(12, Math.round(span * 0.08)));
    const desired = snapToStep(saturationAccess.row, saturationAccess.row.value + (targets.saturation === 'increase' ? delta : -delta));
    if (desired !== saturationAccess.row.value) {
      if (saturationAccess.needsAutoOff && saturationAccess.autoSwitch) add(saturationAccess.autoSwitch.key, true, false, '关闭自动色彩处理以调整饱和度');
      add(saturationAccess.key, saturationAccess.row.value, desired, targets.saturation === 'increase' ? '按目标提升饱和度' : '按目标降低饱和度');
    }
  }

  const sharpnessAccess = manualNumericAccess(controls, 'sharpness');
  if (sharpnessAccess && targets.sharpness) {
    const noise = statistics.flatPatchNoiseProxy;
    const noiseHigh = typeof noise === 'number' && Number.isFinite(noise) && noise > 0.012;
    if (targets.sharpness === 'increase' && noiseHigh) {
      notes.push('平坦区噪声代理偏高，暂不提高锐度');
    } else {
      const span = sharpnessAccess.row.max - sharpnessAccess.row.min;
      const step = roundToStep(sharpnessAccess.row.step);
      const magnitude = Math.max(step, Math.min(span * 0.2, Math.round((span * 0.15) / step) * step));
      const desired = snapToStep(sharpnessAccess.row, sharpnessAccess.row.value + (targets.sharpness === 'increase' ? magnitude : -magnitude));
      if (desired !== sharpnessAccess.row.value) {
        if (sharpnessAccess.needsAutoOff && sharpnessAccess.autoSwitch) add(sharpnessAccess.autoSwitch.key, true, false, '关闭自动色彩处理以调整锐度');
        add(sharpnessAccess.key, sharpnessAccess.row.value, desired, targets.sharpness === 'increase' ? '按目标提高锐度' : '按目标降低锐度');
      }
    }
  }

  const summary = changes.length
    ? changes.map(change => `${change.key} ${String(change.from)}→${String(change.to)}`).join('；')
    : notes[0] ?? '当前画面已处于目标区间，无需调整';
  return { schema: VISION_AUTO_TUNE_PLAN_SCHEMA, source: 'deterministic', goal, targets, assessment, changes, values, summary };
}

/** Objective before/after gate: require a real score gain with no material clipping or exposure regression. */
export function evaluateVisionAutoTuneStep(before: VisionOutputStatistics, after: VisionOutputStatistics, inputTargets: VisionAutoTuneTargets): VisionAutoTuneEvaluation {
  const fixedTargets = effectiveVisionAutoTuneTargets(inputTargets, before);
  const beforeScore = scoreVisionAutoTune(before, fixedTargets);
  const afterScore = scoreVisionAutoTune(after, fixedTargets);
  const deltaScore = Number((afterScore.total - beforeScore.total).toFixed(4));
  const regressions: string[] = [];
  const reasons: string[] = [];
  if (after.nearWhiteRatio - before.nearWhiteRatio > 0.04) { regressions.push('highlights'); reasons.push('高光裁切占比明显上升'); }
  else if (before.percentiles && after.percentiles && after.percentiles.p95 - before.percentiles.p95 > 0.025 && after.percentiles.p95 >= 0.985) {
    regressions.push('highlights'); reasons.push('高光分位 p95 明显升高并接近溢出');
  }
  if (after.nearBlackRatio - before.nearBlackRatio > 0.025) { regressions.push('shadows'); reasons.push('暗部裁切占比明显上升'); }
  else if (before.percentiles && after.percentiles && before.percentiles.p05 - after.percentiles.p05 > 0.025 && after.percentiles.p05 <= 0.015) {
    regressions.push('shadows'); reasons.push('暗部最低 5% 分位继续下压，暗部细节被裁切');
  }
  const beforeExposureError = Math.abs(before.meanLuma - fixedTargets.meanLuma);
  const afterExposureError = Math.abs(after.meanLuma - fixedTargets.meanLuma);
  if (inputTargets.lockBrightness) {
    if (Math.abs(after.meanLuma - before.meanLuma) > 0.03) { regressions.push('exposure'); reasons.push('目标要求保持亮度，但平均亮度变化超过 0.03'); }
  } else {
    // Allow small global-mean drift when clipping/tone improves, but reject material exposure degradation.
    const exposureScoreDrop = beforeScore.components.exposure - afterScore.components.exposure;
    if (afterExposureError > beforeExposureError + 0.10 || exposureScoreDrop > 0.12) {
      regressions.push('exposure'); reasons.push('平均亮度暴露评分明显下降或偏离目标过多');
    }
  }
  if (whiteBalanceError(after) - whiteBalanceError(before) > 0.06) { regressions.push('white_balance'); reasons.push('白平衡偏差明显增大'); }
  const improved = deltaScore >= fixedTargets.minScoreGain && !regressions.length;
  if (!improved && !regressions.length) reasons.push(`客观评分仅提升 ${deltaScore}，低于 ${fixedTargets.minScoreGain} 保留阈值`);
  if (improved) reasons.push(`客观评分提升 ${deltaScore}`);
  return { improved, deltaScore, beforeScore: beforeScore.total, afterScore: afterScore.total, regressions, reasons };
}

function code(error: unknown): string {
  if (error instanceof VisionWorkshopError) return error.code;
  if (error instanceof Error && /^vision_[a-z0-9_]+$/.test(error.message)) return error.message;
  return 'vision_auto_tune_operation_failed';
}

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const timestamp = () => new Date().toISOString();

interface CapturedObservation {
  frameId: string;
  frameHash: string;
  tuningHash: string;
  controls: VisionCameraControls;
  statistics: VisionOutputStatistics;
}

interface ControlSnapshot {
  tuning: VisionJsonObject;
  tuningHash: string;
  controls: VisionCameraControls;
}

export interface VisionAutoTuneOfflineFrame {
  id: string;
  scene?: string;
  hash: string;
  mimeType: string;
  width: number;
  height: number;
  tuningHash?: string;
  capturedAt?: string;
}

export interface VisionAutoTunePlanResult {
  schema: typeof VISION_AUTO_TUNE_SCHEMA;
  source: 'deterministic';
  offline: true;
  writesDevice: false;
  frame: VisionAutoTuneOfflineFrame;
  statistics: VisionAutoTuneCompactStatistics;
  score: VisionAutoTuneScore;
  plan: VisionAutoTunePlan;
}

export interface VisionAutoTuneEvaluateResult {
  schema: typeof VISION_AUTO_TUNE_SCHEMA;
  source: 'deterministic';
  offline: true;
  writesDevice: false;
  before: { frame: VisionAutoTuneOfflineFrame; statistics: VisionAutoTuneCompactStatistics; score: number };
  after: { frame: VisionAutoTuneOfflineFrame; statistics: VisionAutoTuneCompactStatistics; score: number };
  evaluation: VisionAutoTuneEvaluation;
}

export interface VisionAutoTuneAttemptReceipt {
  attempt: number;
  scale: number;
  plan: VisionAutoTunePlan;
  applied: Record<string, number | boolean>;
  readback: VisionCameraControls;
  after: { frameId: string; tuningHash: string; statistics: VisionAutoTuneCompactStatistics; score: number };
  evaluation: VisionAutoTuneEvaluation;
}

export interface VisionAutoTuneRoundReceipt {
  round: number;
  plan: VisionAutoTunePlan;
  applied: Record<string, number | boolean>;
  readback: VisionCameraControls;
  before: { frameId: string; statistics: VisionAutoTuneCompactStatistics; score: number };
  after: { frameId: string; tuningHash: string; statistics: VisionAutoTuneCompactStatistics; score: number };
  evaluation: VisionAutoTuneEvaluation;
  accepted: boolean;
  rolledBack: boolean;
  attempts?: VisionAutoTuneAttemptReceipt[];
  restored?: {
    frameId: string;
    tuningHash: string;
    statistics: VisionAutoTuneCompactStatistics;
    score: number;
    controls: VisionCameraControls;
  };
}

export interface VisionAutoTuneRunReceipt {
  schema: typeof VISION_AUTO_TUNE_SCHEMA;
  source: 'deterministic';
  status: 'completed';
  goal: string;
  maxRounds: number;
  rounds: VisionAutoTuneRoundReceipt[];
  original: { frameId: string; tuningHash: string; controls: VisionCameraControls; statistics: VisionAutoTuneCompactStatistics; score: number };
  final: {
    frameId: string; tuningHash: string; controls: VisionCameraControls; statistics: VisionAutoTuneCompactStatistics; score: number;
    kept: 'original' | 'improved'; scoreGain: number; controlChanges: VisionAutoTuneChange[];
  };
  stopReason: 'within_target' | 'max_rounds_reached' | 'rollback_on_regression';
  hardwareVerification: 'verified';
  qualityVerification: 'unverified';
  limitations: string[];
}

/** Deterministic offline planning/evaluation over archived camera frames, plus bounded online execution. */
export class VisionAutoTuneManager {
  constructor(private service: VisionWorkshopService, private devices: VisionDeviceRegistry) {}

  private async readOfflineFrame(owner: string, experimentId: string, frameId?: string) {
    const experiment = await this.service.getExperiment(owner, experimentId);
    const frames = experiment.cameraFrames.filter(frame => frame.mimeType === 'image/png' && frame.controls);
    const frame = frameId ? frames.find(entry => entry.id === frameId) : frames.at(-1);
    if (!frame) throw new VisionWorkshopError('vision_auto_tune_frame_required', frameId ? 'Archived camera PNG frame with recorded controls was not found' : 'No archived camera PNG frame with recorded controls is available; capture a real frame first', 409);
    const stored = await this.service.readCameraFrame(owner, experimentId, frame.id);
    const statistics = await analyzeVisionProcessedPng(stored.data);
    const controls = validateVisionCameraControls(frame.controls);
    return { experiment, frame, statistics, controls, data: stored.data };
  }

  private offlineFrameInfo(frame: VisionAutoTuneOfflineFrame): VisionAutoTuneOfflineFrame {
    return { id: frame.id, hash: frame.hash, mimeType: frame.mimeType, width: frame.width, height: frame.height, ...(frame.scene ? { scene: frame.scene } : {}), ...(frame.tuningHash ? { tuningHash: frame.tuningHash } : {}), ...(frame.capturedAt ? { capturedAt: frame.capturedAt } : {}) };
  }

  private async readAfterFrame(owner: string, experimentId: string, before: Awaited<ReturnType<VisionAutoTuneManager['readOfflineFrame']>>, afterFrameId?: string) {
    if (afterFrameId) return this.readOfflineFrame(owner, experimentId, afterFrameId);
    const experiment = await this.service.getExperiment(owner, experimentId);
    const ordered = experiment.cameraFrames.filter(frame => frame.mimeType === 'image/png' && frame.controls);
    const index = ordered.findIndex(frame => frame.id === before.frame.id);
    const next = index >= 0 ? ordered[index + 1] : undefined;
    if (!next) throw new VisionWorkshopError('vision_auto_tune_frame_required', 'Supply afterFrameId or archive a later PNG frame after the before frame', 409);
    return this.readOfflineFrame(owner, experimentId, next.id);
  }

  /**
   * Offline simulated preview: apply candidate controls to an archived frame with a bounded encoded-domain transfer.
   * The result is explicitly simulated (`writesDevice: false`) and never replaces a real device capture.
   */
  async preview(owner: string, experimentId: string, input: { frameId?: string; goal?: string; values?: Record<string, number | boolean> } = {}) {
    const { experiment, frame, statistics, controls, data } = await this.readOfflineFrame(owner, experimentId, input.frameId);
    const goal = input.goal ?? experiment.goal;
    const targets = visionAutoTuneTargets(goal);
    const plan = planVisionAutoTune(statistics, controls, { goal, targets });
    const candidateValues = input.values ?? plan.values;
    const observedScore = scoreVisionAutoTune(statistics, targets);
    const publicFrame = this.offlineFrameInfo(frame);
    if (!Object.keys(candidateValues).length) {
      const fitted = await fitVisionRgbPng(await decodeVisionRgbPng(data), 960, 900_000);
      const previewStats = await analyzeVisionProcessedPng(fitted.data);
      const score = scoreVisionAutoTune(previewStats, targets);
      return {
        schema: VISION_AUTO_TUNE_SCHEMA, source: 'deterministic', offline: true, writesDevice: false, simulated: true, model: VISION_AUTO_TUNE_PREVIEW_MODEL,
        goal, frame: publicFrame, observed: compactVisionAutoTuneStatistics(statistics), observedScore: observedScore.total,
        plan, targetValues: candidateValues,
        prediction: { baseline: { statistics: compactVisionAutoTuneStatistics(previewStats), score: score.total }, candidate: { statistics: compactVisionAutoTuneStatistics(previewStats), score: score.total }, evaluation: evaluateVisionAutoTuneStep(previewStats, previewStats, targets) },
        transform: { model: VISION_AUTO_TUNE_PREVIEW_MODEL, applied: [], warnings: ['当前没有需要调整的控制，预览与基线画面一致'] },
        preview: { mimeType: 'image/png', width: fitted.width, height: fitted.height, sourceWidth: frame.width, sourceHeight: frame.height, sha256: fitted.sha256, contentBase64: fitted.data.toString('base64') },
        limitations: [
          '当前画面已处于目标区间或未产生可执行改动，未应用任何候选控制。',
          '预览为归档帧的离线缩放 PNG，不代表设备新采集。',
        ],
      };
    }
    const rendered = await renderVisionAutoTunePreview(data, controls, candidateValues, { maxWidth: 960, maxEncodedBytes: 900_000 });
    const baselineScore = scoreVisionAutoTune(rendered.baseline.statistics, targets);
    const candidateScore = scoreVisionAutoTune(rendered.candidate.statistics, targets);
    const evaluation = evaluateVisionAutoTuneStep(rendered.baseline.statistics, rendered.candidate.statistics, targets);
    return {
      schema: VISION_AUTO_TUNE_SCHEMA, source: 'deterministic', offline: true, writesDevice: false, simulated: true, model: rendered.model,
      goal, frame: publicFrame, observed: compactVisionAutoTuneStatistics(statistics), observedScore: observedScore.total,
      plan, targetValues: candidateValues,
      prediction: {
        baseline: { statistics: compactVisionAutoTuneStatistics(rendered.baseline.statistics), score: baselineScore.total },
        candidate: { statistics: compactVisionAutoTuneStatistics(rendered.candidate.statistics), score: candidateScore.total },
        evaluation,
      },
      transform: { model: rendered.model, applied: rendered.applied, warnings: rendered.warnings },
      preview: { mimeType: 'image/png', width: rendered.previewWidth, height: rendered.previewHeight, sourceWidth: rendered.sourceWidth, sourceHeight: rendered.sourceHeight, sha256: rendered.candidate.sha256, contentBase64: rendered.candidate.data.toString('base64') },
      limitations: [
        '预览为基于控件范围的近似编码域迁移模型（not a calibrated ISP/camera model），不代表真实设备复拍或已验证画质。',
        '预览模拟亮度、对比度、gamma、饱和度、色温、曝光/增益/通道比例与锐化（近似反锐化掩模）；对焦、降噪、色相旋转及自动开关的局部/空间效果未建模。',
        '预测统计基于为返回预算缩放的 PNG，与原始全分辨率统计可能有小幅差异；最终以在线复拍与人工评价为准。',
      ],
    };
  }

  /** Offline blind A/B review package: randomized sides, hidden labels, self-contained HTML vote page. */
  async review(owner: string, experimentId: string, input: { beforeFrameId: string; afterFrameId?: string }) {
    const before = await this.readOfflineFrame(owner, experimentId, input.beforeFrameId);
    const after = await this.readAfterFrame(owner, experimentId, before, input.afterFrameId);
    const prepare = async (data: Buffer) => {
      const fitted = await fitVisionRgbPng(await decodeVisionRgbPng(data), 760, 380_000);
      return { data: fitted.data, width: fitted.width, height: fitted.height, sha256: fitted.sha256 };
    };
    const preparedBefore = await prepare(before.data);
    const preparedAfter = await prepare(after.data);
    const beforeOnSideA = randomInt(2) === 0;
    const sideA = beforeOnSideA ? preparedBefore : preparedAfter;
    const sideB = beforeOnSideA ? preparedAfter : preparedBefore;
    const reviewId = randomUUID();
    const createdAt = new Date().toISOString();
    const page = buildVisionBlindReviewPage({
      reviewId, createdAt,
      sideA: { mimeType: 'image/png', ...sideA },
      sideB: { mimeType: 'image/png', ...sideB },
    });
    const reveal: VisionBlindReviewReveal = { A: beforeOnSideA ? 'before' : 'after', B: beforeOnSideA ? 'after' : 'before', beforeFrameId: before.frame.id, afterFrameId: after.frame.id };
    const images: { A: VisionBlindReviewImageMeta; B: VisionBlindReviewImageMeta } = {
      A: { width: sideA.width, height: sideA.height, sha256: sideA.sha256 },
      B: { width: sideB.width, height: sideB.height, sha256: sideB.sha256 },
    };
    await this.service.saveBlindReview(owner, experimentId, { reviewId, createdAt, reveal, images, pageSha256: page.pageSha256 });
    return {
      schema: VISION_BLIND_REVIEW_SCHEMA, source: 'deterministic', offline: true, writesDevice: false, blind: true, stored: true,
      reviewId, createdAt,
      page: { mimeType: 'text/html', fileName: 'vision-review-' + reviewId + '.html', sha256: page.pageSha256, content: page.pageHtml },
      reveal,
      images,
      scoring: '将导出的投票 JSON 中的 preference（A/B/tie）按 reveal 映射：A→before 或 after；提交到服务端（vision_auto_tune_review_submit）后按同一映射统计调后胜率 / 平局率与平均置信度。',
      limitations: [
        '盲评页对评审者隐藏 A/B 对应调前/调后的映射；reveal 仅给组织者保存，不要提供给评审者。页面内嵌的仍是可被查看的图片数据，属于受控盲评而非防作弊实验。',
        '盲评页是离线自包含 HTML，只导出本地投票 JSON（可复制）；需要组织者用 vision_auto_tune_review_submit 提交后服务端才持久化投票，页面本身不联网。',
        '内嵌图像为评审缩放 PNG，不改变归档原始帧；单次偏好不构成画质验收，需要多人、多场景与双盲汇总。',
      ],
    };
  }

  /** Persist one blind-review vote (from an exported JSON or direct input) and return the updated aggregate of the stored review. */
  async submitReviewVote(owner: string, experimentId: string, input: { reviewId: string; preference: 'A' | 'B' | 'tie'; confidence?: number; notes?: string; reviewerId?: string }) {
    const result = await this.service.addBlindReviewVote(owner, experimentId, input);
    const review = await this.service.getBlindReview(owner, experimentId, input.reviewId);
    return {
      schema: VISION_BLIND_REVIEW_VOTE_SCHEMA, source: 'deterministic', offline: true, writesDevice: false, stored: true,
      reviewId: review.reviewId, vote: result.vote, totalVotes: result.totalVotes, updated: result.updated,
      summary: summarizeVisionBlindReviewVotes({ reveal: { A: review.reveal.A, B: review.reveal.B }, votes: review.votes }),
    };
  }

  /** Aggregate stored and/or exported blind-review votes for one review; owner/experiment scope is always enforced. */
  async summarizeReview(owner: string, experimentId: string, input: { reviewId?: string; reveal?: { A: 'before' | 'after'; B: 'before' | 'after' }; votes?: VisionBlindReviewVote[] }) {
    await this.service.getExperiment(owner, experimentId);
    if (input.reviewId) {
      const review = await this.service.getBlindReview(owner, experimentId, input.reviewId);
      const reveal = { A: review.reveal.A, B: review.reveal.B };
      if (input.reveal && (input.reveal.A !== reveal.A || input.reveal.B !== reveal.B)) throw new VisionWorkshopError('vision_review_reveal_mismatch', '提供的 reveal 与已保存盲评的 A/B 映射不一致', 409);
      const votes: VisionBlindReviewVote[] = [...review.votes, ...(input.votes ?? [])];
      if (!votes.length) throw new VisionWorkshopError('vision_review_votes_required', '该盲评尚无投票；请先提交投票或提供导出的投票', 409);
      return { summary: summarizeVisionBlindReviewVotes({ reveal, votes }), reviewId: review.reviewId, storedVotes: review.votes.length };
    }
    if (!input.reveal || !input.votes || !input.votes.length) throw new VisionWorkshopError('vision_review_input_invalid', '未指定 reviewId 时必须提供 reveal 与至少一条 votes', 400);
    return { summary: summarizeVisionBlindReviewVotes({ reveal: input.reveal, votes: input.votes }), storedVotes: 0 };
  }

  async plan(owner: string, experimentId: string, input: { frameId?: string; goal?: string } = {}): Promise<{ plan: VisionAutoTunePlanResult }> {
    const { experiment, frame, statistics, controls } = await this.readOfflineFrame(owner, experimentId, input.frameId);
    const goal = input.goal ?? experiment.goal;
    const targets = visionAutoTuneTargets(goal);
    const plan = planVisionAutoTune(statistics, controls, { goal, targets });
    const score = scoreVisionAutoTune(statistics, targets);
    const publicFrame: VisionAutoTuneOfflineFrame = { id: frame.id, hash: frame.hash, mimeType: frame.mimeType, width: frame.width, height: frame.height, ...(frame.scene ? { scene: frame.scene } : {}), ...(frame.tuningHash ? { tuningHash: frame.tuningHash } : {}), ...(frame.capturedAt ? { capturedAt: frame.capturedAt } : {}) };
    return { plan: { schema: VISION_AUTO_TUNE_SCHEMA, source: 'deterministic', offline: true, writesDevice: false, frame: publicFrame, statistics: compactVisionAutoTuneStatistics(statistics), score, plan } };
  }

  async evaluate(owner: string, experimentId: string, input: { beforeFrameId: string; afterFrameId?: string; goal?: string }): Promise<{ evaluation: VisionAutoTuneEvaluateResult }> {
    const beforeStored = await this.readOfflineFrame(owner, experimentId, input.beforeFrameId);
    let afterStored: Awaited<ReturnType<VisionAutoTuneManager['readOfflineFrame']>>;
    if (input.afterFrameId) afterStored = await this.readOfflineFrame(owner, experimentId, input.afterFrameId);
    else {
      const experiment = await this.service.getExperiment(owner, experimentId);
      const ordered = experiment.cameraFrames.filter(frame => frame.mimeType === 'image/png' && frame.controls);
      const index = ordered.findIndex(frame => frame.id === beforeStored.frame.id);
      const next = index >= 0 ? ordered[index + 1] : undefined;
      if (!next) throw new VisionWorkshopError('vision_auto_tune_frame_required', 'Supply afterFrameId or archive a later PNG frame after the before frame', 409);
      afterStored = await this.readOfflineFrame(owner, experimentId, next.id);
    }
    const goal = input.goal ?? beforeStored.experiment.goal;
    const targets = visionAutoTuneTargets(goal);
    const evaluation = evaluateVisionAutoTuneStep(beforeStored.statistics, afterStored.statistics, targets);
    const frameInfo = (entry: typeof beforeStored): VisionAutoTuneOfflineFrame => ({ id: entry.frame.id, hash: entry.frame.hash, mimeType: entry.frame.mimeType, width: entry.frame.width, height: entry.frame.height, ...(entry.frame.scene ? { scene: entry.frame.scene } : {}), ...(entry.frame.tuningHash ? { tuningHash: entry.frame.tuningHash } : {}), ...(entry.frame.capturedAt ? { capturedAt: entry.frame.capturedAt } : {}) });
    return {
      evaluation: {
        schema: VISION_AUTO_TUNE_SCHEMA, source: 'deterministic', offline: true, writesDevice: false,
        before: { frame: frameInfo(beforeStored), statistics: compactVisionAutoTuneStatistics(beforeStored.statistics), score: evaluation.beforeScore },
        after: { frame: frameInfo(afterStored), statistics: compactVisionAutoTuneStatistics(afterStored.statistics), score: evaluation.afterScore },
        evaluation,
      },
    };
  }

  async run(owner: string, experimentId: string, input: { goal?: string; maxRounds?: number } = {}): Promise<{ tune: VisionAutoTuneRunReceipt }> {
    const maxRounds = input.maxRounds ?? 2;
    if (!Number.isSafeInteger(maxRounds) || maxRounds < 1 || maxRounds > 3) throw new VisionWorkshopError('vision_auto_tune_input_invalid', 'maxRounds must be an integer 1–3', 400);
    if (input.goal !== undefined && (typeof input.goal !== 'string' || !input.goal.trim() || input.goal.length > 2000)) throw new VisionWorkshopError('vision_auto_tune_input_invalid', 'Supply a bounded goal string', 400);
    const experiment = await this.service.getExperiment(owner, experimentId);
    const goal = input.goal ?? experiment.goal;
    if (!experiment.targetId || !experiment.board || !experiment.sensorModel || !experiment.sdkVersion) throw new VisionWorkshopError('vision_device_adapter_required', 'Bind a real camera adapter before auto tuning', 409);
    const adapter = this.devices.get(experiment.targetId);
    const profile = adapter.profile;
    const required: VisionDeviceOperation[] = ['probe', 'controls_get', 'controls_set', 'capture_frame'];
    const missing = required.filter(operation => !profile.operations.includes(operation));
    if (missing.length) throw new VisionWorkshopError('vision_auto_tune_atomic_unavailable', `Auto tuning requires actual probe, controls_get, controls_set and capture_frame support; missing: ${missing.join(', ')}`, 503);
    const hasRestore = profile.operations.includes('restore_tuning');
    const session = this.devices.acquireSession(experiment.targetId);
    const context: Omit<VisionDeviceContext, 'jobId'> = { experimentId, board: experiment.board, sensorModel: experiment.sensorModel, sdkVersion: experiment.sdkVersion, sensorVendor: experiment.sensorVendor, cameraInterface: experiment.cameraInterface, cameraMode: experiment.cameraMode };
    const targets = visionAutoTuneTargets(goal);
    const deviceIdentity = { adapterId: profile.id, board: profile.board, sensorVendor: profile.sensorVendor, sensorModel: profile.sensorModel, sdkVersion: profile.sdkVersion, cameraInterface: profile.cameraInterface, cameraMode: profile.cameraMode };

    const recordRun = async (operation: VisionDeviceOperation, status: 'completed' | 'failed', evidence: Record<string, unknown>) => {
      try {
        await this.service.recordDeviceRun(owner, experimentId, { operation, ...deviceIdentity, status, evidence: evidence as VisionJsonObject });
      } catch {
        // Evidence persistence failure must not hide the primary device result.
      }
    };
    const execute = async (operation: VisionDeviceOperation, inputs: Record<string, unknown>) => {
      try {
        return await session.execute(operation, context, inputs);
      } catch (error) {
        if (operation !== 'controls_get') {
          await recordRun(operation, 'failed', { ...(operation === 'controls_set' ? { outcome: 'unconfirmed' as const } : {}), ...(error instanceof VisionDeviceExecutionError ? failureReceipt(error.receipt) : {}), code: code(error) });
        }
        throw error;
      }
    };
    const snapshotFromProbe = async (expectedHash?: string): Promise<ControlSnapshot> => {
      const probed = await execute('probe', {});
      const baseline = probed.result.baseline as { config?: unknown } | undefined;
      const config = baseline?.config;
      if (!config || typeof config !== 'object' || Array.isArray(config) || !Object.keys(config as object).length) throw new VisionWorkshopError('vision_auto_tune_snapshot_required', 'Adapter did not return an actual restorable baseline snapshot', 502);
      const tuning = JSON.parse(JSON.stringify(config)) as VisionJsonObject;
      const tuningHash = hash(JSON.stringify(tuning));
      if (expectedHash && tuningHash !== expectedHash) throw new VisionWorkshopError('vision_auto_tune_snapshot_changed', 'Captured frame configuration does not match the adapter baseline snapshot', 409);
      const actual = validateVisionCameraControls((await execute('controls_get', {})).result.controls);
      return { tuning, tuningHash, controls: actual };
    };
    const capture = async (scene: string): Promise<CapturedObservation> => {
      const captured = await execute('capture_frame', { scene });
      const result = captured.result;
      const data = typeof result.contentBase64 === 'string' ? Buffer.from(result.contentBase64, 'base64') : Buffer.alloc(0);
      if (!data.length || result.mimeType !== 'image/png' || typeof result.sha256 !== 'string' || hash(data) !== result.sha256 || data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new VisionWorkshopError('vision_auto_tune_frame_invalid', 'Auto tuning requires actual hashed PNG camera pixels', 502);
      if (typeof result.tuningHash !== 'string' || !/^[a-f0-9]{64}$/.test(result.tuningHash)) throw new VisionWorkshopError('vision_auto_tune_snapshot_required', 'Capture must report its actual full configuration hash', 502);
      const controls = validateVisionCameraControls(result.controls);
      const frame = await this.service.addCameraFrame(owner, experimentId, { filename: typeof result.filename === 'string' ? result.filename : undefined, mimeType: 'image/png', adapterId: profile.id, controls, scene, tuningHash: result.tuningHash, ...(typeof result.capturedAt === 'string' ? { capturedAt: result.capturedAt } : {}) }, data);
      await recordRun('capture_frame', 'completed', { jobId: captured.jobId, frameId: frame.id, tuningHash: result.tuningHash, ...ledgerReceipt({ sha256: result.sha256 }) });
      const statistics = await analyzeVisionProcessedPng(data);
      return { frameId: frame.id, frameHash: frame.hash, tuningHash: result.tuningHash, controls, statistics };
    };
    const verifyReadback = (readback: VisionCameraControls, applied: Record<string, number | boolean>) => {
      for (const [key, value] of Object.entries(applied)) {
        const actual = readback[key]?.value;
        if (actual !== value) throw new VisionWorkshopError('vision_device_readback_mismatch', 'Control readback does not match the applied deterministic plan', 502);
      }
    };
    const restoreSnapshot = async (target: ControlSnapshot, reason: string): Promise<{ controls: VisionCameraControls; method: 'restore_tuning' | 'controls_set' }> => {
      if (hasRestore) {
        const restored = await execute('restore_tuning', { tuning: target.tuning, tuningHash: target.tuningHash });
        if (restored.result.appliedHash !== target.tuningHash || restored.result.readbackHash !== target.tuningHash) throw new VisionWorkshopError('vision_device_readback_mismatch', 'Snapshot restoration was not confirmed by hash readback', 502);
        await recordRun('restore_tuning', 'completed', { jobId: restored.jobId, reason, ...ledgerReceipt(restored.result) });
        const actual = validateVisionCameraControls((await execute('controls_get', {})).result.controls);
        return { controls: actual, method: 'restore_tuning' };
      }
      const values = Object.fromEntries(Object.entries(target.controls).flatMap(([key, row]) => {
        if (row.writable === false || typeof row.value === 'boolean') return [[key, row.value]] as const;
        return 'min' in row && typeof row.value === 'number' ? [[key, row.value]] as const : [];
      }));
      const restored = await execute('controls_set', { values: validateControlSnapshotValues(values) });
      const readback = validateVisionCameraControls(restored.result.controls);
      verifyReadback(readback, values);
      await recordRun('controls_set', 'completed', { jobId: restored.jobId, reason, ...ledgerReceipt(restored.result) });
      return { controls: readback, method: 'controls_set' };
    };

    let originalSnapshot: ControlSnapshot | undefined;
    let hasWritten = false;
    let restorationError: string | undefined;
    try {
      await this.service.assertDeviceRunCapacity(owner, experimentId, 'controls_set');
      const probeSnapshot = await snapshotFromProbe();
      originalSnapshot = probeSnapshot;
      const beforeCapture = await capture('自动调优前现场');
      if (beforeCapture.tuningHash !== probeSnapshot.tuningHash) throw new VisionWorkshopError('vision_auto_tune_snapshot_changed', 'Camera configuration changed between probe snapshot and first capture', 409);
      const beforeStats = beforeCapture.statistics;
      const originalScore = scoreVisionAutoTune(beforeStats, targets);
      let best: {
        snapshot: ControlSnapshot; frameId: string; tuningHash: string; controls: VisionCameraControls; statistics: VisionOutputStatistics; score: number;
        changes: VisionAutoTuneChange[];
      } = { snapshot: probeSnapshot, frameId: beforeCapture.frameId, tuningHash: beforeCapture.tuningHash, controls: beforeCapture.controls, statistics: beforeStats, score: originalScore.total, changes: [] };
      let current = best;
      const rounds: VisionAutoTuneRoundReceipt[] = [];
      let stopReason: VisionAutoTuneRunReceipt['stopReason'] = 'max_rounds_reached';
      const maxAttempts = 3;
      for (let round = 1; round <= maxRounds; round++) {
        let attemptPlan = planVisionAutoTune(current.statistics, current.controls, { goal, targets });
        if (!attemptPlan.changes.length) { stopReason = 'within_target'; break; }
        const attempts: VisionAutoTuneAttemptReceipt[] = [];
        let acceptedReceipt: VisionAutoTuneRoundReceipt | undefined;
        let rejectedReceipt: VisionAutoTuneRoundReceipt | undefined;
        let scale = 1;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          const applied = validateControlValuesForReadback(attemptPlan.values);
          hasWritten = true;
          const setResult = await execute('controls_set', { values: applied });
          const appliedReadback = validateVisionCameraControls(setResult.result.controls);
          verifyReadback(appliedReadback, applied);
          await recordRun('controls_set', 'completed', { jobId: setResult.jobId, round, ...(attempt > 1 ? { attempt, scale } : {}), ...ledgerReceipt(setResult.result) });
          const afterCapture = await capture(attempt === 1 ? `自动调优 第 ${round} 轮` : `自动调优 第 ${round} 轮回退重试 ${attempt - 1}`);
          const afterSnapshot = await snapshotFromProbe(afterCapture.tuningHash);
          const afterScore = scoreVisionAutoTune(afterCapture.statistics, targets);
          const evaluation = evaluateVisionAutoTuneStep(current.statistics, afterCapture.statistics, targets);
          const attemptReceipt: VisionAutoTuneAttemptReceipt = {
            attempt, scale, plan: attemptPlan, applied, readback: appliedReadback,
            after: { frameId: afterCapture.frameId, tuningHash: afterCapture.tuningHash, statistics: compactVisionAutoTuneStatistics(afterCapture.statistics), score: afterScore.total },
            evaluation,
          };
          attempts.push(attemptReceipt);
          if (evaluation.improved) {
            acceptedReceipt = {
              round, plan: attemptPlan, applied, readback: appliedReadback,
              before: { frameId: current.frameId, statistics: compactVisionAutoTuneStatistics(current.statistics), score: current.score },
              after: attemptReceipt.after, evaluation, accepted: true, rolledBack: false, attempts,
            };
            best = {
              snapshot: afterSnapshot, frameId: afterCapture.frameId, tuningHash: afterCapture.tuningHash, controls: afterCapture.controls,
              statistics: afterCapture.statistics, score: afterScore.total,
              changes: mergeVisionAutoTuneChanges(current.changes, attemptPlan.changes),
            };
            current = best;
            break;
          }
          const severe = stepSevereRegression(current.statistics, afterCapture.statistics, evaluation);
          if (!severe && attempt < maxAttempts) {
            const nextPlan = scaleVisionAutoTunePlan(attemptPlan, current.controls, 0.5);
            if (nextPlan.changes.length) {
              scale = Number((scale * 0.5).toFixed(2));
              await restoreSnapshot(current.snapshot, 'rejected_attempt_rollback');
              attemptPlan = nextPlan;
              continue;
            }
          }
          rejectedReceipt = {
            round, plan: attemptPlan, applied, readback: appliedReadback,
            before: { frameId: current.frameId, statistics: compactVisionAutoTuneStatistics(current.statistics), score: current.score },
            after: attemptReceipt.after, evaluation, accepted: false, rolledBack: false, attempts,
          };
          break;
        }
        if (acceptedReceipt) {
          rounds.push(acceptedReceipt);
          continue;
        }
        if (!rejectedReceipt) { stopReason = 'rollback_on_regression'; break; }
        const receipt = rejectedReceipt;
        // All bounded attempts were rejected: roll back to the best verified configuration and verify a fresh frame.
        const restored = await restoreSnapshot(best.snapshot, 'rejected_step_rollback');
        const finalCapture = await capture('自动调优回滚复核');
        if (best.snapshot.tuningHash && finalCapture.tuningHash !== best.snapshot.tuningHash) throw new VisionWorkshopError('vision_auto_tune_snapshot_changed', 'Camera configuration does not match the best snapshot after rollback', 409);
        const restoredScore = scoreVisionAutoTune(finalCapture.statistics, targets);
        receipt.rolledBack = true;
        receipt.restored = { frameId: finalCapture.frameId, tuningHash: finalCapture.tuningHash, statistics: compactVisionAutoTuneStatistics(finalCapture.statistics), score: restoredScore.total, controls: restored.controls };
        rounds.push(receipt);
        current = { ...best, frameId: finalCapture.frameId, tuningHash: finalCapture.tuningHash, statistics: finalCapture.statistics, score: restoredScore.total };
        stopReason = 'rollback_on_regression';
        break;
      }
      // If the last action was an accepted adjustment, capture already reflects the best state. If loop exited by budget or no-op,
      // the device is also at the best state. Record final objective statistics from the last best frame.
      const finalTuning = current.tuningHash;
      const finalStats = current.statistics;
      const finalScore = scoreVisionAutoTune(finalStats, targets);
      const kept = current.tuningHash === probeSnapshot.tuningHash ? 'original' as const : 'improved' as const;
      const tune: VisionAutoTuneRunReceipt = {
        schema: VISION_AUTO_TUNE_SCHEMA, source: 'deterministic', status: 'completed', goal, maxRounds, rounds,
        original: { frameId: beforeCapture.frameId, tuningHash: probeSnapshot.tuningHash, controls: probeSnapshot.controls, statistics: compactVisionAutoTuneStatistics(beforeStats), score: originalScore.total },
        final: {
          frameId: current.frameId, tuningHash: finalTuning, controls: current.controls, statistics: compactVisionAutoTuneStatistics(finalStats), score: finalScore.total,
          kept, scoreGain: Number((finalScore.total - originalScore.total).toFixed(4)), controlChanges: current.changes,
        },
        stopReason, hardwareVerification: 'verified', qualityVerification: 'unverified',
        limitations: [
          '客观评分仅衡量亮度、对比度、白平衡偏差、裁切占比、分位影调与边缘/噪声代理；不替代人工观看或独立画质验收。',
          'USB/UVC 相机输出为机内处理帧，不是 Bayer RAW；此调参针对 UVC 控制参数。',
          '每轮写入多个控制后立即实拍复核；评分未提升或出现裁切/亮度/白平衡回归时先按 50%/25% 回退步长重试，仍无改善则回滚并复核。',
        ],
      };
      return { tune };
    } catch (error) {
      if (originalSnapshot && hasWritten) {
        try { await restoreSnapshot(originalSnapshot, 'exception_rollback'); }
        catch (restoreError) { restorationError = code(restoreError); }
      }
      if (restorationError) throw new VisionWorkshopError('vision_auto_tune_restore_unconfirmed', `Auto tune failed and original restoration was unconfirmed: ${restorationError}`, 502);
      throw error;
    } finally {
      session.release();
    }
  }
}

function validateControlSnapshotValues(values: Record<string, number | boolean>): Record<string, number | boolean> {
  if (!Object.keys(values).length) throw new VisionWorkshopError('vision_auto_tune_restore_unavailable', 'No restorable controls are available', 409);
  return values;
}

function validateControlValuesForReadback(values: Record<string, number | boolean>): Record<string, number | boolean> {
  if (!Object.keys(values).length) throw new VisionWorkshopError('vision_auto_tune_input_invalid', 'Empty adjustment values', 400);
  return values;
}

/** Scale a numeric plan toward its current values for bounded backtracking; boolean auto switches are kept only with retained numeric changes. */
function scaleVisionAutoTunePlan(plan: VisionAutoTunePlan, controlsInput: VisionCameraControls, factor: number): VisionAutoTunePlan {
  const controls = validateVisionCameraControls(controlsInput);
  const scaledNumeric = new Map<string, VisionAutoTuneChange>();
  for (const change of plan.changes) {
    if (typeof change.to !== 'number' || typeof change.from !== 'number') continue;
    const row = controls[change.key];
    if (!row || typeof row.value !== 'number' || row.writable === false || !('min' in row) || typeof row.min !== 'number') continue;
    const desired = change.from + (change.to - change.from) * factor;
    const snapped = snapToStep(row as NumericControlRow, desired);
    if (snapped !== change.from) scaledNumeric.set(change.key, { ...change, to: snapped, reason: `${change.reason}（${Math.round(factor * 100)}% 回退步长重试）` });
  }
  if (!scaledNumeric.size) return { ...plan, changes: [], values: {}, summary: '回退步长后没有可执行的数值改动' };
  const changes = plan.changes.flatMap(change => {
    if (typeof change.to === 'number') {
      const scaled = scaledNumeric.get(change.key);
      return scaled ? [scaled] : [];
    }
    return [change];
  });
  const values = Object.fromEntries(changes.map(change => [change.key, change.to]));
  return { ...plan, changes, values, summary: changes.map(change => `${change.key} ${String(change.from)}→${String(change.to)}`).join('；') };
}

function stepSevereRegression(before: VisionOutputStatistics, after: VisionOutputStatistics, evaluation: VisionAutoTuneEvaluation): boolean {
  if (after.nearWhiteRatio - before.nearWhiteRatio > 0.15 || after.nearBlackRatio - before.nearBlackRatio > 0.15) return true;
  if (after.nearWhiteRatio > 0.35 || after.nearBlackRatio > 0.35) return true;
  if (evaluation.deltaScore < -35) return true;
  return false;
}

function mergeVisionAutoTuneChanges(previous: VisionAutoTuneChange[], next: VisionAutoTuneChange[]): VisionAutoTuneChange[] {
  const merged = previous.map(change => ({ ...change }));
  for (const change of next) {
    const existing = merged.find(entry => entry.key === change.key);
    if (existing) existing.to = change.to;
    else merged.push({ ...change });
  }
  return merged;
}
