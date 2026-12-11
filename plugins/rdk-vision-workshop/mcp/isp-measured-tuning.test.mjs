import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compareMeasurements, measureEdge, measureSnr } from '../web/iq-metrics.mjs';
import { applyIspPipeline, normalizeIspParams } from '../web/isp-engine.mjs';
import { refineWithMeasurements } from '../web/isp-measured-tuning.mjs';
import { encodePng } from './isp-codec.mjs';
import { ispExample } from './isp-example.mjs';

const width = 640;
const height = 400;
const flat = { id: '平坦区', roi: { x: 60, y: 80, width: 200, height: 200 } };
const knife = { id: '刀口', roi: { x: 390, y: 40, width: 80, height: 320 } };

// A low-light frame with visible noise: a flat patch, a slanted edge softened by three pixels,
// and a darker area on the right.
function noisyFrame(sigma = 7) {
  let seed = 11;
  const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const gauss = () => { const u = Math.max(1e-9, next()); const v = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const sharp = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 3;
      const level = x < 380 ? 62 : x < 480 ? (x < 430 + (y - 200) / 8 ? 30 : 150) : 48;
      const noise = gauss() * sigma;
      sharp[o] = Math.max(0, Math.min(255, Math.round(level + noise)));
      sharp[o + 1] = Math.max(0, Math.min(255, Math.round(level + noise * 0.9 + 2)));
      sharp[o + 2] = Math.max(0, Math.min(255, Math.round(level + noise * 1.1 - 2)));
    }
  }
  const data = new Uint8Array(sharp);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 382; x < 478; x += 1) {
      for (let c = 0; c < 3; c += 1) {
        let sum = 0;
        for (let dx = -1; dx <= 1; dx += 1) sum += sharp[(y * width + x + dx) * 3 + c];
        data[(y * width + x) * 3 + c] = Math.round(sum / 3);
      }
    }
  }
  return data;
}

const readings = (source, params) => {
  const after = applyIspPipeline(source, width, height, normalizeIspParams(params), 3);
  const items = compareMeasurements({ width, height, data: source }, { width, height, data: after }, { snr: [flat], edge: [knife] }, { source: { width, height } }).items;
  const item = kind => items.find(entry => entry.kind === kind);
  return { snrDb: item('snr').after.y.snrDb, mtf50: item('edge').after.ok ? item('edge').after.cyclesPerPixel : null };
};

test('noise reduction takes the smallest strength that measurably quiets the marked patch', () => {
  const source = noisyFrame();
  const base = { denoise: 0.15, sharpness: 0.3 };
  const quiet = refineWithMeasurements({ data: source, width, height, params: base, regions: { snr: [flat] }, goal: '这张暗光图噪点很多，帮我降噪', thresholds: {} });
  assert.equal(quiet.trials.denoise.goal, 'reduce_noise');
  assert.ok(quiet.trials.denoise.chosen > base.denoise, JSON.stringify(quiet.trials.denoise));
  assert.ok(quiet.trials.denoise.candidates.length >= 1);
  const before = readings(source, base);
  const after = readings(source, quiet.params);
  assert.ok(after.snrDb >= before.snrDb + 1, `${before.snrDb} → ${after.snrDb}`);
  // The acceptance line is reported as unmet when the noise is too heavy to reach it.
  assert.equal(quiet.trials.denoise.met, after.snrDb >= 30);
  assert.match(quiet.trials.denoise.note, after.snrDb >= 30 ? /取达到目标的最小降噪/ : /仍低于目标/);

  // A patch that is already clean is not smoothed further.
  const clean = refineWithMeasurements({ data: source, width, height, params: { denoise: 0.75 }, regions: { snr: [flat] }, goal: '帮我降噪', thresholds: {} });
  assert.equal(clean.params.denoise, 0.75);
  assert.match(clean.trials.denoise.note, /没有更高的降噪档位/);

  // Nothing is changed for a goal that asks for neither.
  const untouched = refineWithMeasurements({ data: source, width, height, params: base, regions: { snr: [flat], edge: [knife] }, goal: '自动优化一下画质', thresholds: {} });
  assert.deepEqual(untouched.params, normalizeIspParams(base));
  assert.deepEqual(untouched.trials, {});
});

test('sharpness is chosen against the original picture and never makes the patch noisier than it was', () => {
  const source = noisyFrame();
  const original = readings(source, { denoise: 0, sharpness: 0 });
  // The solver's answer to "sharper, without amplifying noise" is heavy denoising plus a little sharpening.
  const base = { denoise: 0.9, sharpness: 0.3 };
  const start = readings(source, base);
  assert.ok(start.mtf50 < original.mtf50, 'the fixed strengths leave the edge softer than the source');
  const sharper = refineWithMeasurements({ data: source, width, height, params: base, regions: { snr: [flat], edge: [knife] }, goal: '这张图有点软，帮我加锐，更清晰一点，不要放大噪点', thresholds: {} });
  const after = readings(source, sharper.params);
  assert.equal(sharper.trials.sharpness.met, true, sharper.trials.sharpness.note);
  assert.ok(after.mtf50 >= original.mtf50 * 1.05, `${original.mtf50} → ${after.mtf50}`);
  assert.ok(after.snrDb >= original.snrDb - 3, `noise ${original.snrDb} → ${after.snrDb}`);
  assert.ok(sharper.trials.sharpness.candidates.some(row => row.refused === 'noise' || row.snrDb === null) || sharper.trials.sharpness.candidates.length > 3);
  assert.match(sharper.trials.sharpness.note, /相对原图/);

  // A noise goal met by a stronger denoise is not traded away for sharpness.
  const both = refineWithMeasurements({ data: source, width, height, params: { denoise: 0.15, sharpness: 0.3 }, regions: { snr: [flat], edge: [knife] }, goal: '先降噪，再把细节提起来，更清晰一点', thresholds: {} });
  assert.ok(both.trials.denoise.chosen > 0.15);
  assert.ok(both.params.denoise >= both.trials.denoise.chosen, `${both.params.denoise} vs ${both.trials.denoise.chosen}`);

  // Without a usable edge the strength stays where the solver put it, and the receipt says why.
  const noEdge = refineWithMeasurements({ data: source, width, height, params: { denoise: 0.3, sharpness: 0.3 }, regions: { edge: [{ id: '竖边', roi: { x: 374, y: 40, width: 16, height: 320 } }] }, goal: '更清晰一点', thresholds: {} });
  assert.equal(noEdge.params.sharpness, 0.3);
  assert.match(noEdge.trials.sharpness.note, /没有可用的刀口/);
  assert.equal(measureEdge({ width, height, data: source }, { roi: { x: 374, y: 40, width: 16, height: 320 } }).ok, false);
});

test('the tuning tool applies the measured strengths and explains them', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'isp-measured-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'noisy.png');
  await writeFile(path, encodePng(width, height, noisyFrame()));
  const measure = { snr: [{ id: '平坦区', x: 60, y: 80, width: 200, height: 200 }], edge: [{ id: '刀口', x: 390, y: 40, width: 80, height: 320 }] };
  const tuned = ispExample({ imagePath: path, action: 'auto', goal: '这张图有点软，帮我加锐，更清晰一点，不要放大噪点', measure }).status;
  assert.ok(tuned.measuredTuning.sharpness, JSON.stringify(tuned.measuredTuning));
  assert.ok(tuned.diagnostics.some(msg => msg.startsWith('锐度按实测选参：')), tuned.diagnostics.join('\n'));
  const item = kind => tuned.objective.items.find(entry => entry.kind === kind);
  assert.equal(item('edge').after.cyclesPerPixel, readings(noisyFrame(), tuned.parameters).mtf50);
  assert.equal(tuned.autoQuality.checks.find(entry => entry.goal === 'improve_edge_detail').met, true);
  // An explicit round is the user's choice and is not second-guessed.
  const explicit = ispExample({ imagePath: path, sharpness: 1.2, denoise: 0.2, measure }).status;
  assert.equal(explicit.measuredTuning, undefined);
  assert.deepEqual([explicit.parameters.sharpness, explicit.parameters.denoise], [1.2, 0.2]);
  // A dry run shows the measured choice for its own goal without recording it.
  const dry = ispExample({ imagePath: path, action: 'measure', goal: '更清晰一点', measure });
  assert.equal(dry.status.mode, 'measure');
  assert.ok('chosen' in dry.status.measuredTuning.sharpness);
  assert.equal(dry.practiceSync, null);
  // A flat patch that cannot be measured is left alone.
  const textured = refineWithMeasurements({ data: noisyFrame(), width, height, params: { denoise: 0.15 }, regions: { snr: [{ id: '字', roi: { x: 384, y: 100, width: 60, height: 120 } }] }, goal: '降噪', thresholds: {} });
  assert.equal(textured.params.denoise, 0.15);
  assert.match(textured.trials.denoise.note, /无法测量信噪比/);
});
