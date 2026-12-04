import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { analyzeIspImage, applyIspPipeline, buildIspDiagnosisNotes, detectIspRegressions, normalizeIspParams, solveAutoIsp } from '../web/isp-engine.mjs';
import { decodeJpeg } from './isp-codec.mjs';
import { ispExample } from './isp-example.mjs';

const webRoot = new URL('../web/', import.meta.url);
const loadScene = async id => decodeJpeg(await readFile(new URL(`isp-example/${id}/gamma-20.jpg`, webRoot)));

function syntheticFrame(width, height, pixel) {
  const bytes = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      const i = (y * width + x) * 3;
      bytes[i] = r;
      bytes[i + 1] = g;
      bytes[i + 2] = b;
    }
  }
  return bytes;
}

test('a noise request no longer throttles the lift on a clean source, while visible noise keeps the strict cap', async () => {
  const { data, width, height } = await loadScene('lowlight');
  const withNoiseWording = solveAutoIsp(data, width, height, '画面偏暗、噪点明显，希望提亮暗部、压噪，同时尽量保留细节和不出现明显偏色', 3);
  const withoutNoiseWording = solveAutoIsp(data, width, height, '画面偏暗，希望提亮暗部，同时尽量保留细节和不出现明显偏色', 3);
  assert.deepEqual(withNoiseWording.params, withoutNoiseWording.params);
  assert.ok(withNoiseWording.afterStats.meanLuma >= 80, `mean luma ${withNoiseWording.afterStats.meanLuma}`);
  assert.ok(withNoiseWording.afterStats.edgeSharpness > withNoiseWording.beforeStats.edgeSharpness * 1.5);
  assert.ok(withNoiseWording.refinements.some(item => item.includes('低于可见阈值')));
  assert.equal(withNoiseWording.quality.checks.find(check => check.goal === 'reduce_noise')?.met, true);

  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const noisy = syntheticFrame(96, 96, () => {
    const v = Math.max(0, Math.min(255, Math.round(70 + (next() - 0.5) * 44)));
    return [v, v, v];
  });
  const before = analyzeIspImage(noisy, 96, 96, 3);
  assert.ok(before.noiseEstimate > 4.2, `noise estimate ${before.noiseEstimate}`);
  const denoised = solveAutoIsp(noisy, 96, 96, '噪点太多，帮我降噪', 3);
  assert.ok(denoised.afterStats.noiseEstimate < before.noiseEstimate, `${before.noiseEstimate} -> ${denoised.afterStats.noiseEstimate}`);
  assert.equal(denoised.quality.checks.find(check => check.goal === 'reduce_noise')?.met, true);
});

test('haze detected from statistics alone gets a mild correction unless dehaze was requested', () => {
  // Bright, evenly lit, low-saturation frame: no dark pixels, so the haze heuristic fires.
  const bright = syntheticFrame(160, 120, (x, y) => {
    const l = 128 + Math.round((80 * x) / 160) + ((x * 7 + y * 13) % 9);
    return [l, l - 4, l - 10];
  });
  const before = analyzeIspImage(bright, 160, 120, 3);
  assert.ok(before.p05Luma >= 100 && before.darkPct < 1 && before.hazeScore >= 0.45);

  const vague = solveAutoIsp(bright, 160, 120, '自动诊断并优化这张图的画质', 3);
  assert.ok(vague.diagnosedDefects.some(item => item.includes('雾感') && item.includes('轻度去灰')));
  assert.ok(vague.params.brightness >= -8, `brightness ${vague.params.brightness}`);
  assert.ok(vague.params.contrast <= 1.15, `contrast ${vague.params.contrast}`);

  const explicit = solveAutoIsp(bright, 160, 120, '画面发灰有雾感，请去雾', 3);
  assert.ok(explicit.params.brightness <= -12, `brightness ${explicit.params.brightness}`);
  assert.ok(explicit.params.contrast >= 1.25, `contrast ${explicit.params.contrast}`);
});

test('exports state which image they wrote, view selects the preview card, unchanged Gamma reports no comparison', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'isp-exports-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tunedPath = join(dir, 'tuned.jpg');
  const comparePath = join(dir, 'compare.png');
  const auto = ispExample({ scene: 'lowlight', action: 'auto', goal: '提亮暗部', outputPath: tunedPath, compareOutputPath: comparePath });
  assert.equal(auto.status.savedOutput.kind, 'tuned');
  assert.equal(auto.status.savedCompare.kind, 'comparison');
  assert.deepEqual(auto.status.savedOutput.dimensions, [840, 472]);
  assert.deepEqual(auto.status.savedCompare.dimensions, [840, 1004]);
  const tunedFile = decodeJpeg(await readFile(tunedPath));
  assert.deepEqual([tunedFile.width, tunedFile.height], [840, 472]);
  assert.equal(auto.status.previewView, 'compare');
  assert.equal(auto.preview, auto.images[0]);
  assert.deepEqual(auto.comparison, { generated: true, layout: 'before_top_after_bottom' });

  const tunedView = ispExample({ scene: 'lowlight', action: 'auto', goal: '提亮暗部', view: 'tuned' });
  assert.equal(tunedView.status.previewView, 'tuned');
  assert.equal(tunedView.preview, tunedView.images[1]);
  assert.equal(tunedView.images.length, 2);

  const beforeView = ispExample({ scene: 'lowlight', action: 'auto', goal: '提亮暗部', view: 'before' });
  assert.equal(beforeView.status.previewView, 'before');
  assert.equal(beforeView.preview, beforeView.images[2]);
  const frame = decodeJpeg(beforeView.preview.bytes);
  assert.ok(Math.abs(analyzeIspImage(frame.data, frame.width, frame.height, 3).meanLuma - 43.68) < 0.05);

  const unchanged = ispExample({ scene: 'chart' });
  assert.equal(unchanged.images.length, 1);
  assert.deepEqual(unchanged.comparison, { generated: false, reason: 'gamma_unchanged', layout: 'baseline_only' });
  assert.equal(ispExample({ scene: 'chart', gamma: 0.8 }).comparison.generated, true);
  assert.throws(() => ispExample({ scene: 'lowlight', view: 'side' }), /invalid_arguments/);
  assert.throws(() => ispExample({ scene: 'chart', view: 'tuned' }), /invalid_arguments/);
  assert.throws(() => ispExample({ scene: 'lowlight', action: 'auto', compareOutputPath: 'relative.jpg' }), /invalid_arguments/);
});

test('a round that is worse than the workbench parameters is reported against the previous round', async () => {
  await loadScene('warm_wb');
  const round1 = { exposureEv: 0.05, contrast: 1.1, saturation: 1.1, wbShift: -46, sharpness: 0.65 };
  const round2 = { ...round1, wbShift: -44, sharpness: 0.85 };
  const second = ispExample({ scene: 'warm_wb', ...round2 }, { workbenchPractice: { state: { scene: 'warm_wb', params: round1 } } });
  assert.equal(second.status.inheritedPreviousParams, false);
  const cast = second.status.regressions.find(item => item.metric === 'wbCastIndex');
  assert.ok(cast, JSON.stringify(second.status.regressions));
  assert.ok(Math.abs(cast.previous) < 4 && Math.abs(cast.current) > 6, JSON.stringify(cast));
  assert.ok(Math.abs(second.status.metrics.previous.wbCastIndex - cast.previous) < 0.05);
  assert.ok(second.status.metrics.vsPrevious.wbCastIndex > 0);
  assert.ok(second.status.diagnostics[0].includes('相对上一版变差'));

  const first = ispExample({ scene: 'warm_wb', ...round2 }, { workbenchPractice: null });
  assert.deepEqual(first.status.regressions, []);
  assert.equal(first.status.metrics.previous, undefined);

  const same = ispExample({ scene: 'warm_wb', ...round1 }, { workbenchPractice: { state: { scene: 'warm_wb', params: round1 } } });
  assert.deepEqual(same.status.regressions, []);
  assert.equal(same.status.metrics.previous, undefined);

  assert.deepEqual(detectIspRegressions(null, { wbCastIndex: 20 }), []);
});

test('diagnostics neither claim invisible noise reduction nor detail recovered from clipped whites', async () => {
  const clean = ispExample({ scene: 'lowlight', action: 'auto', goal: '提亮暗部并降噪' }).status;
  assert.ok(clean.diagnostics.some(msg => msg.includes('降噪无可见变化')));
  assert.ok(clean.diagnostics.every(msg => !msg.includes('降噪生效')));

  const { data, width, height } = await loadScene('backlight');
  const solved = solveAutoIsp(data, width, height, '逆光救暗部同时保住天空不过曝', 3);
  const notes = buildIspDiagnosisNotes(solved.beforeStats, solved.afterStats, solved.params, {
    diagnosedDefects: solved.diagnosedDefects,
    refinements: solved.refinements,
  });
  // Few of this scene's bright pixels are truly saturated: the drop comes from darkening them.
  assert.ok(solved.beforeStats.hardClipPct < solved.beforeStats.clipPct * 0.5);
  assert.ok(notes.some(msg => msg.includes('不会找回已损失的细节') && msg.includes('7%')), notes.join('\n'));
  assert.ok(notes.every(msg => !msg.includes('高光过曝风险')));

  // A frame with truly saturated whites reports how much of the clipped area is pure white.
  const blown = syntheticFrame(64, 64, x => (x < 38 ? [120, 120, 120] : [255, 255, 255]));
  const blownBefore = analyzeIspImage(blown, 64, 64, 3);
  const blownAfter = analyzeIspImage(applyIspPipeline(blown, 64, 64, { exposureEv: -0.5 }, 3), 64, 64, 3);
  assert.equal(blownBefore.hardClipPct, blownBefore.clipPct);
  assert.ok(blownAfter.clipPct < blownBefore.clipPct - 1);
  assert.ok(buildIspDiagnosisNotes(blownBefore, blownAfter, { exposureEv: -0.5 }, null)
    .some(msg => msg.includes('其中 100% 原已接近纯白')));

  const notesWithoutStats = buildIspDiagnosisNotes(
    { clipPct: 0, darkPct: 10, wbCastIndex: 0, edgeSharpness: 8, noiseEstimate: 1, meanLuma: 50, dynamicRange: 120, channelMeans: [50, 50, 50] },
    { clipPct: 0, darkPct: 5, wbCastIndex: 0, edgeSharpness: 9, noiseEstimate: 1, meanLuma: 70, dynamicRange: 150, channelMeans: [70, 70, 70] },
    { denoise: 0.3 },
    null,
  );
  assert.ok(notesWithoutStats.some(msg => msg.includes('降噪无可见变化')), notesWithoutStats.join('\n'));
});

test('model-stringified delta and booleans are accepted at the tool boundary', async () => {
  await loadScene('warm_wb');
  const round1 = { exposureEv: 0.05, contrast: 1.1, saturation: 1.1, wbShift: -46, sharpness: 0.65 };
  const practice = { state: { scene: 'warm_wb', params: round1 }, historyCount: 1, canUndo: true };
  const stringified = ispExample(
    { scene: 'warm_wb', inheritCurrent: 'true', delta: '{"sharpness": 0.15}' },
    { workbenchPractice: practice },
  );
  assert.equal(stringified.status.inheritedPreviousParams, true);
  assert.deepEqual(stringified.status.appliedDelta, { sharpness: 0.15 });
  assert.equal(stringified.status.parameters.sharpness, 0.8);
  assert.equal(stringified.status.parameters.wbShift, -46);
  assert.throws(() => ispExample({ scene: 'warm_wb', delta: 'sharpness 0.15' }), /invalid_arguments/);
  assert.throws(() => ispExample({ scene: 'warm_wb', delta: '5' }), /invalid_arguments/);
  assert.throws(() => ispExample({ scene: 'warm_wb', delta: '{"exposure": 1}' }), /invalid_arguments/);
});

test('an explicit inheritCurrent keeps the previous round: no re-solve, no overwrite, flat increments on top', async () => {
  await loadScene('hazy');
  const tuned = { gamma: 1.2, brightness: -24, contrast: 1.55, saturation: 1.45, sharpness: 0.65 };
  const practice = { state: { scene: 'hazy', params: tuned }, historyCount: 3, canUndo: true };
  // "只看调后那张" after several rounds must show the current parameters, not a fresh solution.
  const view = ispExample({ scene: 'hazy', action: 'auto', inheritCurrent: true, view: 'tuned' }, { workbenchPractice: practice });
  assert.equal(view.status.inheritedPreviousParams, true);
  assert.equal(view.status.autoSolver, undefined);
  assert.deepEqual(view.status.parameters, normalizeIspParams(tuned));
  assert.equal(view.status.previewView, 'tuned');
  assert.deepEqual(view.status.regressions, []);
  // A flat increment changes only the named parameter.
  const bump = ispExample({ scene: 'hazy', inheritCurrent: true, sharpness: 0.9 }, { workbenchPractice: practice });
  assert.equal(bump.status.inheritedPreviousParams, true);
  assert.equal(bump.status.parameters.sharpness, 0.9);
  assert.equal(bump.status.parameters.gamma, 1.2);
  assert.equal(bump.status.parameters.contrast, 1.55);
  // Without inheritCurrent the same call still solves from scratch.
  const fresh = ispExample({ scene: 'hazy', action: 'auto', view: 'tuned' }, { workbenchPractice: practice });
  assert.equal(fresh.status.inheritedPreviousParams, false);
  assert.ok(fresh.status.autoSolver);
  assert.notDeepEqual(fresh.status.parameters, normalizeIspParams(tuned));
  // No previous round for this target: nothing to inherit, so the first call solves.
  const first = ispExample({ scene: 'hazy', action: 'auto', inheritCurrent: true, view: 'tuned' }, { workbenchPractice: null });
  assert.equal(first.status.inheritedPreviousParams, false);
  assert.ok(first.status.autoSolver);
});
