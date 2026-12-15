// Noise reduction and sharpness chosen from what the picture measures on the regions that were
// marked, instead of from fixed strengths: the smallest value that reaches the measured target.
import { DEFAULT_ACCEPTANCE, compareMeasurements, normalizeAcceptance } from './iq-metrics.mjs';
import { applyIspPipeline, normalizeIspParams } from './isp-engine.mjs';

const DENOISE_STEPS = [0.15, 0.3, 0.45, 0.6, 0.75];
const SHARPNESS_STEPS = [0.3, 0.6, 0.9, 1.2, 1.5];
// Gains below these are not worth a stronger setting: they are within run-to-run jitter of the picture.
const NOISE_GAIN_DB = 3;
const SHARPNESS_GAIN_SHARE = 0.9;
const SHARPNESS_LAST_STEP_SHARE = 0.05;
const NOISE_LAST_STEP_DB = 0.5;
// When the acceptance line is out of reach, a step is still worth taking from this much measured gain on.
const NOISE_MIN_USEFUL_DB = 1;
// Sharpening amplifies noise: a step that costs more than this on a flat patch is refused.
const SHARPNESS_NOISE_COST_DB = 3;

const mean = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const round = (value, digits = 2) => (Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null);

// An increment ("a little sharper") is judged against the version it builds on, and needs less of a
// gain to be worth a step than a fresh solve judged against the original picture.
const SHARPNESS_INCREMENT_GAIN = 0.03;

/**
 * `regions` are `{ snr: [{ id, roi }], edge: [{ id, roi }] }` in the pixels of `data`.
 * Returns the parameters to use, every candidate that was measured, and whether the measured
 * result meets the two goals. Nothing is changed for a goal the caller did not ask for. With
 * `increment`, only settings stronger than the ones in `params` are tried and gains are measured
 * against what those settings already achieve.
 */
export function refineWithMeasurements({ data, width, height, stride = 3, params, regions, goal, thresholds, shading = undefined, increment = false }) {
  const base = normalizeIspParams(params);
  const text = String(goal ?? '');
  const wantsNoise = /降噪|压噪|噪点|颗粒|更干净|denoise|noise|clean/i.test(text);
  const wantsSharp = /更清晰|提高清晰|锐化|加锐|提锐|增强细节|sharpen|sharper|crisper/i.test(text);
  const limit = { ...DEFAULT_ACCEPTANCE, ...normalizeAcceptance(thresholds) };
  const before = { width, height, data };
  const source = { width, height };
  const flat = (regions?.snr ?? []).filter(item => item.roi);
  const edges = (regions?.edge ?? []).filter(item => item.roi);
  const render = candidate => ({ width, height, data: applyIspPipeline(data, width, height, candidate, stride, shading) });
  const measure = (candidate, spec) => compareMeasurements(before, render(candidate), spec, { source }).items;
  const snrOf = items => mean(items.filter(item => item.kind === 'snr' && item.ok && !item.note).map(item => item.after.y.snrDb));
  const edgeOf = items => mean(items.filter(item => item.kind === 'edge' && item.ok && item.before.ok && item.after.ok &&
    item.before.confidence === 'usable' && item.after.confidence === 'usable').map(item => item.after.cyclesPerPixel));

  const result = { params: base, trials: {}, checks: {} };
  const spec = { ...(flat.length ? { snr: flat } : {}), ...(edges.length ? { edge: edges } : {}) };
  const start = measure(base, spec);
  let startSnr = snrOf(start);
  const startEdge = edgeOf(start);
  const original = compareMeasurements(before, before, spec, { source }).items;
  const originalSnr = mean(original.filter(item => item.kind === 'snr' && item.ok && !item.note).map(item => item.before.y.snrDb));
  const originalEdge = mean(original.filter(item => item.kind === 'edge' && item.ok && item.before.ok && item.before.confidence === 'usable').map(item => item.before.cyclesPerPixel));

  if (wantsNoise && flat.length) {
    const trial = { goal: 'reduce_noise', regions: flat.map(item => item.id), startSnrDb: round(startSnr), candidates: [], chosen: base.denoise, note: '' };
    // The target is the acceptance line when the patch is below it, otherwise a visible gain.
    const target = Number.isFinite(startSnr) ? Math.max(limit.snrDb, startSnr + NOISE_GAIN_DB) : null;
    if (!Number.isFinite(startSnr)) trial.note = '平坦区无法测量信噪比，降噪沿用自动求解的值';
    else if (startSnr >= Math.max(limit.snrDb, 40)) trial.note = `平坦区信噪比已有 ${round(startSnr, 1)} dB，噪声不明显，未加重降噪`;
    else {
      let previous = startSnr;
      for (const value of DENOISE_STEPS) {
        if (value <= base.denoise) continue;
        const snrDb = snrOf(measure({ ...base, denoise: value }, { snr: flat }));
        trial.candidates.push({ denoise: value, snrDb: round(snrDb, 1) });
        if (snrDb >= target) { trial.chosen = value; trial.met = true; break; }
        // Out of reach of the line: keep the strongest step that still bought something visible.
        if (snrDb - startSnr >= NOISE_MIN_USEFUL_DB) trial.chosen = value;
        // A step that no longer buys anything is where strengthening stops.
        if (snrDb - previous < NOISE_LAST_STEP_DB) break;
        previous = snrDb;
      }
      if (!trial.candidates.length) {
        trial.met = false;
        trial.note = increment
          ? `当前版本的降噪已是 ${base.denoise}，平坦区信噪比 ${round(startSnr, 1)} dB，没有更高的降噪档位`
          : `自动求解已把降噪用到 ${base.denoise}，平坦区信噪比 ${round(startSnr, 1)} dB，没有更高的降噪档位`;
      } else {
        const end = trial.candidates.at(-1).snrDb;
        trial.met ??= false;
        trial.note = trial.met
          ? `平坦区信噪比 ${round(startSnr, 1)} → ${round(end, 1)} dB，取达到目标的最小降噪 ${trial.chosen}`
          : trial.chosen !== base.denoise
            ? `平坦区信噪比 ${round(startSnr, 1)} → ${round(end, 1)} dB，仍低于目标 ${round(target, 1)} dB：降噪取到 ${trial.chosen} 后再加重不再提升`
            : `降噪加到 ${trial.candidates.at(-1).denoise} 只把平坦区信噪比从 ${round(startSnr, 1)} 提到 ${round(end, 1)} dB，改善不足 1 dB，未加重降噪`;
      }
      if (trial.chosen !== base.denoise) result.params = { ...result.params, denoise: trial.chosen };
    }
    result.trials.denoise = trial;
    result.checks.reduce_noise = trial.met ?? null;
  }

  if (wantsSharp && edges.length) {
    const current = result.params;
    // A noise goal that was just met by a stronger denoise is a constraint here, not something to trade away.
    const noiseGoal = result.trials.denoise?.chosen > base.denoise ? result.trials.denoise : null;
    const trial = { goal: 'improve_edge_detail', regions: edges.map(item => item.id), startMtf50: round(startEdge, 3), originalMtf50: round(originalEdge, 3), candidates: [], chosen: base.sharpness, denoise: current.denoise, note: '' };
    // Sharpening must not make the picture noisier than it was, nor push a clean patch under the line.
    const noiseGoalSnr = noiseGoal ? (noiseGoal.candidates.find(row => row.denoise === noiseGoal.chosen)?.snrDb ?? startSnr) : null;
    const noiseFloor = Math.max((Number.isFinite(originalSnr) ? originalSnr : startSnr) - SHARPNESS_NOISE_COST_DB,
      Number.isFinite(startSnr) && startSnr >= limit.snrDb ? limit.snrDb : 0,
      noiseGoalSnr !== null ? noiseGoalSnr - SHARPNESS_NOISE_COST_DB : 0);
    if (!Number.isFinite(startEdge)) trial.note = '没有可用的刀口（需倾斜、合焦的明暗交界），锐度沿用自动求解的值';
    else {
      // Heavy noise reduction softens the very edge the goal is about, so the search also steps
      // denoising down: a pair is judged by the sharpness it measures at an acceptable noise level.
      const current = result.params;
      const lower = increment ? [] : DENOISE_STEPS.filter(value => value < current.denoise).sort((a, b) => b - a).slice(0, noiseGoal ? 0 : 2);
      const denoiseLevels = [...new Set([current.denoise, ...lower])];
      const sharpnessSteps = increment ? SHARPNESS_STEPS.filter(value => value > current.sharpness) : SHARPNESS_STEPS;
      const reference = increment ? startEdge : originalEdge;
      const needed = increment ? SHARPNESS_INCREMENT_GAIN : SHARPNESS_LAST_STEP_SHARE;
      const feasible = [];
      for (const denoise of denoiseLevels) {
        let previous = startEdge;
        for (const sharpness of sharpnessSteps) {
          const items = measure({ ...current, denoise, sharpness }, spec);
          const snrDb = snrOf(items);
          const mtf50 = edgeOf(items);
          const row = { denoise, sharpness, mtf50: round(mtf50, 3), snrDb: round(snrDb, 1) };
          trial.candidates.push(row);
          if (!Number.isFinite(mtf50)) break;
          // Stronger sharpening only costs more noise: an infeasible step ends this level.
          if (Number.isFinite(snrDb) && snrDb < noiseFloor) { row.refused = 'noise'; break; }
          feasible.push(row);
          if ((row.mtf50 - previous) / previous < SHARPNESS_LAST_STEP_SHARE) break;
          previous = row.mtf50;
        }
      }
      const bestRow = feasible.reduce((best, row) => (!best || row.mtf50 > best.mtf50 ? row : best), null);
      // The goal is met only against the picture the user started from; an increment, against the
      // version it builds on.
      if (bestRow && bestRow.mtf50 >= reference * (1 + needed)) {
        const reached = feasible.find(row => row.mtf50 - reference >= (bestRow.mtf50 - reference) * SHARPNESS_GAIN_SHARE) ?? bestRow;
        trial.chosen = reached.sharpness;
        trial.denoise = reached.denoise;
        trial.met = true;
        trial.note = `刀口 MTF50 ${increment ? '相对当前版本' : '相对原图'} ${round(reference, 3)} → ${reached.mtf50}，取拿到九成实测增益的最小一档（锐度 ${reached.sharpness}${reached.denoise !== current.denoise ? `，降噪由 ${current.denoise} 降到 ${reached.denoise}` : ''}）；平坦区信噪比 ${reached.snrDb} dB`;
      } else if (increment) {
        trial.met = false;
        const best = bestRow?.mtf50 ?? startEdge;
        trial.note = sharpnessSteps.length
          ? `在当前版本上再加大锐度，刀口 MTF50 最高到 ${round(best, 3)}，相对当前版本 ${round(startEdge, 3)} 提升不足 3%，未加大锐度`
          : `当前版本的锐度已是 ${current.sharpness}，没有更高的档位`;
      } else {
        trial.met = false;
        const best = bestRow?.mtf50 ?? Math.max(...trial.candidates.map(row => row.mtf50 ?? 0), startEdge);
        trial.note = `锐度加大后刀口 MTF50 最高到 ${round(best, 3)}，相对原图 ${round(originalEdge, 3)} 提升不足 5%，未加大锐度`;
      }
      if (trial.chosen !== base.sharpness || trial.denoise !== current.denoise) {
        result.params = { ...result.params, sharpness: trial.chosen, denoise: trial.denoise };
      }
    }
    result.trials.sharpness = trial;
    result.checks.improve_edge_detail = trial.met ?? null;
  }
  return result;
}
