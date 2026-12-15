import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_ISP_PARAMS, analyzeIspImage, applyIspPipeline, buildIspDiagnosisNotes, detectIspRegressions, normalizeIspParams, solveAutoIsp, solveNeutralWb } from '../web/isp-engine.mjs';
import { measureNeutral, measureSnr } from '../web/iq-metrics.mjs';
import { decodeJpeg, encodeJpeg, encodePng } from './isp-codec.mjs';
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

test('a goal that asks to keep the brightness pins the overall exposure without dropping the lift', async () => {
  const { data, width, height } = await loadScene('backlight');
  const goal = '逆光救暗部同时保住天空不过曝';
  const free = solveAutoIsp(data, width, height, goal, 3);
  const locked = solveAutoIsp(data, width, height, `${goal}，整体亮度保持不变`, 3);
  assert.ok(Math.abs(free.afterStats.meanLuma - free.beforeStats.meanLuma) > 5, `${free.beforeStats.meanLuma} -> ${free.afterStats.meanLuma}`);
  assert.ok(Math.abs(locked.afterStats.meanLuma - locked.beforeStats.meanLuma) <= 2, `${locked.beforeStats.meanLuma} -> ${locked.afterStats.meanLuma}`);
  assert.deepEqual(locked.quality.checks.find(check => check.goal === 'keep_brightness'), { goal: 'keep_brightness', met: true });
  assert.ok(locked.refinements.some(item => item.includes('亮度锁定')), JSON.stringify(locked.refinements));
  assert.equal(locked.params.shadows, free.params.shadows);
  assert.equal(locked.params.highlights, free.params.highlights);
  assert.ok(locked.params.exposureEv < free.params.exposureEv, `${free.params.exposureEv} -> ${locked.params.exposureEv}`);
  console.log('     backlight p05', free.beforeStats.p05Luma, 'free', free.afterStats.p05Luma, 'locked', locked.afterStats.p05Luma,
    '| dark%', free.beforeStats.darkPct, 'free', free.afterStats.darkPct, 'locked', locked.afterStats.darkPct,
    '| clip%', free.beforeStats.clipPct, 'free', free.afterStats.clipPct, 'locked', locked.afterStats.clipPct);
  // A directional request is not a lock, and the English phrasing is understood.
  const directional = solveAutoIsp(data, width, height, `${goal}，不要降低亮度`, 3);
  assert.deepEqual(directional.params, free.params);
  const english = solveAutoIsp(data, width, height, 'lift the shadows and protect the sky, keep the brightness', 3);
  assert.ok(Math.abs(english.afterStats.meanLuma - english.beforeStats.meanLuma) <= 2, `${english.beforeStats.meanLuma} -> ${english.afterStats.meanLuma}`);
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

test('loading an example gives the untouched picture alone: nothing is solved, no comparison, the defaults are the first version', async () => {
  const luma = async url => {
    const frame = decodeJpeg(await readFile(url));
    return analyzeIspImage(frame.data, frame.width, frame.height, 3).meanLuma;
  };
  const load = ispExample({ scene: 'lowlight', action: 'load' });
  assert.equal(load.status.mode, 'load');
  assert.equal(load.status.previewView, 'before');
  assert.equal(load.images.length, 1);
  assert.equal(load.preview, load.images[0]);
  const frame = decodeJpeg(load.preview.bytes);
  assert.deepEqual([frame.width, frame.height], [840, 472]);
  assert.ok(Math.abs(analyzeIspImage(frame.data, frame.width, frame.height, 3).meanLuma - await luma(new URL('isp-example/lowlight/gamma-20.jpg', webRoot))) < 0.05);
  assert.deepEqual(load.comparison, { generated: false, layout: 'baseline_only', reason: 'original_only' });
  assert.equal(load.status.applied, false);
  assert.equal(load.status.autoSolver, undefined);
  assert.deepEqual(load.status.parameters, DEFAULT_ISP_PARAMS);
  assert.equal(load.status.parameterSummary, '原始未调');
  assert.equal(load.status.metrics.before.meanLuma, 43.68);
  assert.equal(load.status.metrics.after, undefined);
  assert.equal(load.status.original.exposure, 'underexposed');
  assert.deepEqual(load.status.original.findings, load.status.diagnostics);
  assert.match(load.status.note, /没有调参，也没有生成对照图/);
  assert.doesNotMatch(load.status.note, /对照图上方为调前/);
  assert.equal(load.practiceSync.mode, 'lab');
  assert.equal(load.practiceSync.scene, 'lowlight');
  assert.deepEqual(load.practiceSync.params, DEFAULT_ISP_PARAMS);
  assert.equal(load.practiceSync.pushHistory, undefined);
  // The picture is described in the solver's own words: the auto round that follows diagnoses the same defect.
  const auto = ispExample({ scene: 'lowlight', action: 'auto', goal: '提亮暗部' });
  assert.ok(auto.status.autoSolver.diagnosedDefects[0].includes(load.status.original.findings[0]));
  assert.equal(auto.comparison.generated, true);

  // With regions the original itself is judged against the acceptance lines; nothing is "after".
  const measured = ispExample({ scene: 'warm_wb', action: 'load', measure: { tone: true } });
  assert.equal(measured.status.original.cast, 'warm');
  assert.equal(measured.status.objective.acceptance.verdict, 'passed');
  assert.ok(measured.status.objective.acceptance.rows.length > 0);
  for (const row of measured.status.objective.acceptance.rows) assert.equal(row.before, row.after);
  assert.deepEqual(measured.comparison, { generated: false, layout: 'baseline_only', reason: 'original_only' });

  // A picture the workbench already tuned keeps its version: showing the original again is not an undo.
  const tuned = ispExample({ scene: 'backlight', action: 'auto', goal: '提亮暗部' });
  const again = ispExample({ action: 'load' }, { workbenchPractice: { state: { scene: 'backlight', params: tuned.status.parameters } } });
  assert.equal(again.status.scene, 'backlight');
  assert.equal(again.status.workbenchKeepsCurrentVersion, true);
  assert.deepEqual(again.status.parameters, tuned.status.parameters);
  assert.deepEqual(again.practiceSync.params, tuned.status.parameters);
  assert.equal(again.practiceSync.pushHistory, false);
  const againFrame = decodeJpeg(again.preview.bytes);
  assert.ok(Math.abs(analyzeIspImage(againFrame.data, againFrame.width, againFrame.height, 3).meanLuma - await luma(new URL('isp-example/backlight/gamma-20.jpg', webRoot))) < 0.05);

  // Loading tunes nothing: whatever would tune is refused, naming the way forward.
  const refused = fn => assert.throws(fn, error => error.message === 'invalid_arguments' && /action:"load" 只载入原图/.test(error.hint));
  refused(() => ispExample({ scene: 'lowlight', action: 'load', goal: '提亮' }));
  assert.throws(() => ispExample({ scene: 'lowlight', action: 'load', goal: '提亮' }), error => error.hint.includes('去掉 goal') && error.hint.includes('vision_course_isp_auto'));
  refused(() => ispExample({ scene: 'lowlight', action: 'load', sharpness: 0.5 }));
  refused(() => ispExample({ scene: 'lowlight', action: 'load', preset: 'auto' }));
  refused(() => ispExample({ scene: 'lowlight', action: 'load', inheritCurrent: true }));
  refused(() => ispExample({ scene: 'lowlight', action: 'load', delta: { sharpness: 0.2 } }));
  assert.throws(() => ispExample({ scene: 'lowlight', action: 'load', view: 'compare' }), error => error.message === 'invalid_arguments' && error.hint.includes('"before"'));
  assert.equal(ispExample({ scene: 'hazy', action: 'load', view: 'before' }).status.original.hazy, true);
  assert.throws(() => ispExample({ scene: 'lowlight', action: 'reload' }), /invalid_arguments/);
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
  assert.deepEqual(stringified.status.changedFromPrevious, { sharpness: [0.65, 0.8] });
  assert.equal(stringified.status.parameters.sharpness, 0.8);
  assert.equal(stringified.status.parameters.wbShift, -46);
  assert.throws(() => ispExample({ scene: 'warm_wb', delta: 'sharpness 0.15' }), /invalid_arguments/);
  assert.throws(() => ispExample({ scene: 'warm_wb', delta: '5' }), /invalid_arguments/);
  assert.throws(() => ispExample({ scene: 'warm_wb', delta: '{"exposure": 1}' }), /invalid_arguments/);
  // A bare list of tone entries is the whole-frame exposure; a bare list of anything else is still refused.
  const toneList = ispExample({ scene: 'warm_wb', measure: [{ id: 'tone', tone: true }] }).status;
  assert.deepEqual([toneList.mode, toneList.objective.items.map(item => item.id)], ['measure', ['tone']]);
  const toneRegions = ispExample({ scene: 'warm_wb', measure: JSON.stringify([{ id: 'left', tone: 'true', x: 0, y: 0, width: 200, height: 100 }]) }).status;
  assert.deepEqual(toneRegions.objective.items[0].roi, { x: 0, y: 0, width: 200, height: 100 });
  assert.throws(() => ispExample({ scene: 'warm_wb', measure: [{ id: 'paper', x: 0, y: 0, width: 40, height: 40 }] }), /invalid_measure/);
});

test('the ten parameters bundled in one object are accepted like top-level parameters', async () => {
  await loadScene('hazy');
  const bundled = ispExample({ scene: 'hazy', action: 'measure', parameters: { contrast: 1.2, sharpness: 0.4 }, measure: { tone: true } }).status;
  assert.equal(bundled.mode, 'measure');
  assert.equal(bundled.parameters.contrast, 1.2);
  assert.equal(bundled.parameters.sharpness, 0.4);
  const spelled = ispExample({ scene: 'hazy', parameters: '{"wbShift":12,"denoise":0.3}' }).status;
  assert.deepEqual([spelled.parameters.wbShift, spelled.parameters.denoise], [12, 0.3]);
  const stringNumbers = ispExample({ scene: 'hazy', parameters: { wbShift: '12', denoise: '0.3' } }).status;
  assert.deepEqual([stringNumbers.parameters.wbShift, stringNumbers.parameters.denoise], [12, 0.3]);
  // A top-level value wins over the bundled one, and anything that is not an ISP parameter is refused.
  const mixed = ispExample({ scene: 'hazy', sharpness: 0.9, parameters: { sharpness: 0.2, contrast: 1.1 } }).status;
  assert.deepEqual([mixed.parameters.sharpness, mixed.parameters.contrast], [0.9, 1.1]);
  assert.throws(() => ispExample({ scene: 'hazy', parameters: { brightness: 5, nope: 1 } }), /invalid_arguments/);
  assert.throws(() => ispExample({ scene: 'hazy', parameters: '{oops' }), /invalid_arguments/);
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
  // What changed on top of the previous version is stated with both values, so it is not recalled.
  assert.deepEqual(view.status.changedFromPrevious, {});
  // A flat increment changes only the named parameter.
  const bump = ispExample({ scene: 'hazy', inheritCurrent: true, sharpness: 0.9 }, { workbenchPractice: practice });
  assert.equal(bump.status.inheritedPreviousParams, true);
  assert.deepEqual(bump.status.changedFromPrevious, { sharpness: [0.65, 0.9] });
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
  assert.equal(first.status.changedFromPrevious, undefined);
  // An explicit increment with nothing to inherit is refused instead of silently using the defaults.
  assert.throws(() => ispExample({ scene: 'hazy', inheritCurrent: true, sharpness: 0.9 }, { workbenchPractice: null }), /nothing_to_inherit/);
  assert.throws(() => ispExample({ scene: 'hazy', inheritCurrent: true, goal: '再冷一点' }, { workbenchPractice: null }), /nothing_to_inherit/);
});

test('tuning carries objective before/after numbers and flags what got worse', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'isp-objective-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Measure only: nothing is changed, so every objective delta is zero, no card is built and the workbench is not written.
  const measureOutcome = ispExample({ scene: 'lowlight', measure: { tone: true } });
  const measureOnly = measureOutcome.status;
  assert.equal(measureOnly.mode, 'measure');
  assert.equal(measureOnly.applied, false);
  assert.equal(measureOnly.comparison.generated, false);
  assert.equal(measureOutcome.practiceSync, undefined);
  assert.equal(measureOutcome.images, undefined);
  assert.deepEqual(measureOnly.parameters, normalizeIspParams({}));
  assert.equal(measureOnly.objective.items.length, 1);
  assert.deepEqual(measureOnly.objective.items[0].delta, { meanLuma: 0, p50: 0, clippedHighPct: 0, clippedLowPct: 0 });
  assert.deepEqual(measureOnly.objective.regressions, []);
  // The workbench's current version is neither measured against nor overwritten by a measure-only round.
  const practice = { state: { scene: 'lowlight', params: { exposureEv: 0.5, contrast: 1.2 } }, historyCount: 1, canUndo: true };
  const untouched = ispExample({ scene: 'lowlight', measure: { tone: true } }, { workbenchPractice: practice });
  assert.equal(untouched.status.mode, 'measure');
  assert.equal(untouched.practiceSync, undefined);
  // Measuring the workbench's current version against the original is an explicit request.
  const current = ispExample({ scene: 'lowlight', inheritCurrent: true, measure: { tone: true } }, { workbenchPractice: practice });
  assert.equal(current.status.mode, 'lab');
  assert.equal(current.status.inheritedPreviousParams, true);
  assert.ok(current.status.objective.items[0].delta.meanLuma !== 0, JSON.stringify(current.status.objective.items[0].delta));

  // A left half one step below hard clipping, a right half neutral mid-gray; 1600 px wide so that
  // regions given in source pixels are scaled onto the 960 px render.
  const width = 1600;
  const height = 200;
  const source = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 3;
      const value = x < width / 2 ? 250 : 110;
      source[o] = value;
      source[o + 1] = value;
      source[o + 2] = value;
    }
  }
  const path = join(dir, 'half-flat.png');
  await writeFile(path, encodePng(width, height, source));
  const measure = { tone: [{ id: 'whole' }], neutral: [{ id: 'right-gray', x: 1000, y: 40, width: 400, height: 120 }] };
  const result = ispExample({ imagePath: path, exposureEv: 2, measure }).status;
  // 1600 px wide renders at the same 960 px cap as the workbench page, so both measure the same pixels.
  assert.deepEqual(result.dimensions.rendered, [960, 120]);
  const tone = result.objective.items.find(item => item.id === 'whole');
  assert.ok(tone.delta.meanLuma > 10, JSON.stringify(tone.delta));
  assert.ok(tone.after.clippedHighPct > 40, `the bright half must be reported as clipped: ${tone.after.clippedHighPct}`);
  const neutral = result.objective.items.find(item => item.id === 'right-gray');
  // Region x 1000..1400 of 1600 lands on the mid-gray half, so it stays neutral and unclipped.
  assert.ok(Math.abs(neutral.before.rgRatio - 1) < 0.01 && Math.abs(neutral.after.rgRatio - 1) < 0.01, JSON.stringify(neutral));
  assert.deepEqual(neutral.roi, { x: 600, y: 24, width: 240, height: 72 });
  const clipped = result.objective.regressions.find(item => item.metric === 'clippedHighPct');
  assert.ok(clipped, JSON.stringify(result.objective.regressions));
  assert.ok(clipped.before < 1 && clipped.after > 40);
  assert.ok(result.diagnostics.some(msg => msg.startsWith('客观指标变差：whole 高光裁切%')), result.diagnostics.join('\n'));
  assert.throws(() => ispExample({ scene: 'lowlight', measure: { brightness: true } }), /invalid_measure/);
  assert.throws(() => ispExample({ scene: 'lowlight', measure: { snr: [{ id: 'x', x: 0, y: 0, width: 2, height: 2 }] } }), /invalid_measure/);
  // Numeric strings from the host are accepted like the other parameters.
  const stringified = ispExample({ imagePath: path, measure: { neutral: [{ id: 'right-gray', x: '1000', y: '40', width: '400', height: '120' }] } }).status;
  assert.equal(stringified.objective.items[0].ok, true);
  // The request itself, a boolean and a region may each arrive stringified.
  const spelled = ispExample({ imagePath: path, measure: JSON.stringify({ tone: 'true', neutral: [JSON.stringify({ id: 'right-gray', x: 1000, y: 40, width: 400, height: 120 })] }) }).status;
  assert.equal(spelled.objective.items.length, 2);
  assert.ok(spelled.objective.items.every(item => item.ok));
  assert.throws(() => ispExample({ scene: 'lowlight', measure: '{tone:true' }), /invalid_measure/);
  // An item that cannot be quoted says why, in words, against the coordinates the caller used.
  const limited = ispExample({ imagePath: path, measure: {
    edge: [{ id: 'step', x: 600, y: 20, width: 400, height: 100 }],
    neutral: [{ id: 'outside', x: 1700, y: 0, width: 100, height: 50 }],
  } }).status;
  const step = limited.objective.items.find(item => item.id === 'step');
  assert.equal(step.ok, true);
  assert.match(step.note, /不可用作清晰度结论：边缘与图像横轴或纵轴平行，不是斜边/);
  const outside = limited.objective.items.find(item => item.id === 'outside');
  assert.equal(outside.ok, false);
  assert.match(outside.note, /无法测量：区域超出图像范围或不足 8×8 像素（输入图 1600×200 像素，坐标原点在左上角）/);
  const limitedNote = limited.diagnostics.find(msg => msg.startsWith('客观测量受限：'));
  assert.ok(limitedNote?.includes('outside ') && limitedNote.includes('step '), limited.diagnostics.join('\n'));
  const quoted = ispExample({ imagePath: path, measure: { tone: true } }).status;
  assert.equal(quoted.objective.items[0].note, undefined);
  assert.ok(!quoted.diagnostics.some(msg => msg.startsWith('客观测量受限')), quoted.diagnostics.join('\n'));
});

test('a region declared neutral is the white-balance reference, solved in closed form', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'isp-anchor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Paper with a blue and magenta cast on the left, a saturated blue patch on the right.
  const width = 600;
  const height = 200;
  const paint = (paper, print = false) => {
    const source = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const onPaper = x < 360;
        // Printed bars on a second copy: a region carrying print is no reference.
        const printed = print && onPaper && x >= 60 && x < 220 && y >= 60 && y < 140 && (x % 10) < 4;
        const [r, g, b] = printed ? [70, 74, 92] : onPaper ? paper : [20, 70, 200];
        const o = (y * width + x) * 3;
        source[o] = r;
        source[o + 1] = g;
        source[o + 2] = b;
      }
    }
    return source;
  };
  const source = paint([150, 158, 196]);
  const path = join(dir, 'cast-paper.png');
  await writeFile(path, encodePng(width, height, source));
  const card = { id: '纸', x: 40, y: 40, width: 200, height: 120 };

  // The two axes reach a cast that one temperature axis cannot: blue with a red deficit.
  const direct = solveNeutralWb(measureNeutral({ width, height, data: source }, { roi: card }));
  assert.equal(direct.clamped, false);
  assert.ok(direct.wbShift > 0 && direct.wbTint > 0, JSON.stringify(direct));
  const balanced = applyIspPipeline(source, width, height, normalizeIspParams(direct), 3);
  assert.ok(measureNeutral({ width, height, data: balanced }, { roi: card }).castDeltaE2000 < 0.5);
  const oneAxis = applyIspPipeline(source, width, height, normalizeIspParams({ wbShift: direct.wbShift }), 3);
  assert.ok(measureNeutral({ width, height, data: oneAxis }, { roi: card }).castDeltaE2000 > 3, 'the temperature axis alone leaves a magenta cast');

  // Through the tool one call replaces the sweep of dry runs.
  const tuned = ispExample({ imagePath: path, action: 'auto', goal: '纸面偏蓝，校正白平衡到中性', measure: { neutral: [card], snr: [card] } }).status;
  assert.equal(tuned.neutralAnchor.applied, true);
  assert.deepEqual([tuned.parameters.wbShift, tuned.parameters.wbTint], [direct.wbShift, direct.wbTint]);
  const item = tuned.objective.items.find(entry => entry.kind === 'neutral');
  assert.ok(item.before.castDeltaE2000 > 8 && item.after.castDeltaE2000 < 1, `${item.before.castDeltaE2000} → ${item.after.castDeltaE2000}`);
  assert.deepEqual([tuned.neutralAnchor.before, tuned.neutralAnchor.after], [item.before.castDeltaE2000, item.after.castDeltaE2000]);
  assert.equal(tuned.autoQuality.checks.find(entry => entry.goal === 'reduce_color_cast').met, true);
  assert.ok(tuned.diagnostics.some(msg => msg.startsWith('中性基准校正：按「纸」')), tuned.diagnostics.join('\n'));
  assert.match(tuned.parameterSummary, /色调\+?\d/);

  // An explicit white balance wins: the region is then only measured, and the receipt says so.
  const explicit = ispExample({ imagePath: path, action: 'auto', goal: '校正白平衡', wbShift: 10, measure: { neutral: [card] } }).status;
  assert.equal(explicit.neutralAnchor, undefined);
  assert.equal(explicit.parameters.wbShift, 10);
  assert.ok(explicit.diagnostics.some(msg => msg.includes('本轮只用于测量')), explicit.diagnostics.join('\n'));

  // A dry run shows the solved candidate without applying or recording it.
  const dry = ispExample({ imagePath: path, action: 'measure', goal: '校正白平衡到中性', measure: { neutral: [card] } });
  assert.equal(dry.status.mode, 'measure');
  assert.deepEqual([dry.status.neutralAnchor.applied, dry.practiceSync], [false, null]);
  assert.ok(dry.status.objective.items[0].after.castDeltaE2000 < 1);

  // On the previous version the reference rebalances without dropping the other parameters.
  const practice = { state: { scene: 'custom', params: { sharpness: 0.8, contrast: 1.3 }, hasCustomImage: true, customImageLabel: '本地图片 · cast-paper.png' }, historyCount: 1 };
  const inherited = ispExample({ imagePath: path, inheritCurrent: true, goal: '以纸面为基准校正白平衡', measure: { neutral: [card] } }, { workbenchPractice: practice }).status;
  assert.equal(inherited.inheritedPreviousParams, true);
  assert.deepEqual([inherited.parameters.sharpness, inherited.parameters.contrast, inherited.parameters.wbShift, inherited.parameters.wbTint], [0.8, 1.3, direct.wbShift, direct.wbTint]);

  // Print makes a region unusable as a reference; it stays a measurement with its note.
  const printedPath = join(dir, 'printed-paper.png');
  await writeFile(printedPath, encodePng(width, height, paint([150, 158, 196], true)));
  const printed = ispExample({ imagePath: printedPath, action: 'auto', goal: '校正白平衡', measure: { neutral: [{ ...card, x: 60, y: 60, width: 160, height: 80 }] } }).status;
  assert.equal(printed.neutralAnchor, undefined);
  assert.match(printed.objective.items[0].note, /不是平坦区域/);

  // Regions marked in the workbench are used when asked for, and by a solving round on the same picture.
  const marked = { state: { scene: 'custom', params: {}, hasCustomImage: true, customImageLabel: '本地图片 · cast-paper.png' }, historyCount: 1,
    regions: [{ kind: 'neutral', id: '纸', x: 40, y: 40, width: 200, height: 120 }], regionsSize: [width, height] };
  const fromWorkbench = ispExample({ imagePath: path, action: 'auto', goal: '校正白平衡', measure: 'workbench' }, { workbenchPractice: marked }).status;
  assert.deepEqual([fromWorkbench.neutralAnchor.regions, fromWorkbench.objective.coordinates, fromWorkbench.objective.items[0].id], [['纸'], 'workbench', '纸']);
  assert.ok(fromWorkbench.objective.items[0].after.castDeltaE2000 < 1);
  assert.deepEqual([fromWorkbench.objective.acceptance.verdict, fromWorkbench.objective.acceptance.rows[0].passed], ['passed', true]);
  const automatic = ispExample({ imagePath: path, action: 'auto', goal: '校正白平衡' }, { workbenchPractice: marked }).status;
  assert.ok(automatic.objective && automatic.diagnostics.some(msg => msg.startsWith('已使用工作台标注的测量区域：中性区 1')), automatic.diagnostics.join('\n'));
  const measureMarked = ispExample({ imagePath: path, measure: 'workbench' }, { workbenchPractice: marked });
  assert.deepEqual([measureMarked.status.mode, measureMarked.status.objective.acceptance.rows[0].passed, measureMarked.status.objective.acceptance.verdict], ['measure', false, 'failed']);
  assert.equal(ispExample({ imagePath: path, action: 'auto', goal: '提亮暗部' }, { workbenchPractice: { ...marked, state: { ...marked.state, customImageLabel: '本地图片 · another.png' } } }).status.objective, undefined);
  const anotherPath = join(dir, 'another.png');
  await writeFile(anotherPath, encodePng(width, height, source));
  assert.throws(() => ispExample({ imagePath: anotherPath, action: 'auto', goal: '校正白平衡', measure: 'workbench' }, { workbenchPractice: marked }), /workbench_regions_mismatch/);
  assert.throws(() => ispExample({ imagePath: path, measure: 'workbench' }, { workbenchPractice: { ...marked, regions: [] } }), /workbench_regions_missing/);

  // Acceptance lines can be replaced; a line that is not a number is refused.
  const strict = ispExample({ imagePath: path, measure: { neutral: [card] }, thresholds: { castDeltaE2000: 0.5 } }).status;
  assert.deepEqual([strict.objective.acceptance.thresholds.castDeltaE2000, strict.objective.acceptance.thresholds.snrDb, strict.objective.acceptance.verdict], [0.5, 30, 'failed']);
  const looser = ispExample({ imagePath: path, action: 'auto', goal: '校正白平衡', measure: { neutral: [card], tone: true } }).status;
  assert.equal(looser.objective.acceptance.verdict, 'passed');
  assert.throws(() => ispExample({ imagePath: path, measure: { tone: true }, thresholds: { nope: 1 } }), /invalid_arguments/);
  assert.throws(() => ispExample({ imagePath: path, measure: { tone: true }, thresholds: { snrDb: -1 } }), /invalid_arguments/);

  // The report is the round's numbers as a file.
  const reportPath = join(dir, 'report.json');
  const withReport = ispExample({ imagePath: path, measure: { neutral: [card] }, reportPath }).status;
  assert.equal(withReport.savedReport.kind, 'report');
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.deepEqual([report.schema, report.regions[0].id, report.objective.acceptance.verdict], ['rdk.vision-iq-round-report.v1', '纸', 'failed']);
  assert.equal(createHash('sha256').update(await readFile(reportPath)).digest('hex'), withReport.savedReport.sha256);
  assert.throws(() => ispExample({ imagePath: path, reportPath }), /invalid_arguments/);
  assert.throws(() => ispExample({ imagePath: path, measure: { tone: true }, reportPath: join(dir, 'report.txt') }), /invalid_arguments/);

  // A cast beyond the axes is reported as clamped instead of claimed as corrected.
  const extremePath = join(dir, 'extreme-paper.png');
  await writeFile(extremePath, encodePng(width, height, paint([40, 160, 255])));
  const clamped = ispExample({ imagePath: extremePath, action: 'auto', goal: '校正白平衡', measure: { neutral: [card] } }).status;
  assert.equal(clamped.neutralAnchor.clamped, true);
  assert.ok(clamped.diagnostics.some(msg => msg.includes('取边界值')), clamped.diagnostics.join('\n'));
});

test('the copy kept for later rounds is lossless, so their "before" is the first round\'s "before"', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'isp-lossless-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Noisy and warm. A JPEG copy of it measures differently, and that copy is what a later round starts from.
  let seed = 3;
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const width = 300;
  const height = 200;
  const source = syntheticFrame(width, height, () => {
    const v = Math.max(0, Math.min(255, Math.round(110 + (next() - 0.5) * 36)));
    return [v + 14, v, v - 12];
  });
  const path = join(dir, 'noisy-warm.png');
  await writeFile(path, encodePng(width, height, source));
  const measure = { snr: [{ id: 'flat', x: 40, y: 40, width: 220, height: 120 }], neutral: [{ id: 'flat', x: 40, y: 40, width: 220, height: 120 }] };
  const first = ispExample({ imagePath: path, action: 'auto', goal: '这张图偏色，帮我把白平衡校正过来', measure });
  const copy = first.practiceSync;
  assert.deepEqual([copy.customImageMimeType, Buffer.from(copy.customImageBase64, 'base64').equals(await readFile(path))], ['image/png', true]);
  const practice = {
    state: { scene: 'custom', params: first.status.parameters, hasCustomImage: true, customImageLabel: copy.customImageLabel },
    customImageBase64: copy.customImageBase64, customImageMimeType: copy.customImageMimeType, customImageLabel: copy.customImageLabel,
    historyCount: 1, canUndo: true,
  };
  const second = ispExample({ inheritCurrent: true, sharpness: 0.5, measure }, { workbenchPractice: practice });
  assert.deepEqual(
    [second.status.inheritedPreviousParams, second.status.fromWorkbenchUpload, second.practiceSync.customImageBase64 === copy.customImageBase64],
    [true, true, true],
  );
  const baseline = (outcome, kind) => JSON.stringify(outcome.status.objective.items.find(item => item.kind === kind).before);
  assert.equal(baseline(second, 'snr'), baseline(first, 'snr'));
  assert.equal(baseline(second, 'neutral'), baseline(first, 'neutral'));
  assert.ok(!second.status.diagnostics.some(msg => msg.includes('无法无损同步')), second.status.diagnostics.join('\n'));
  // What a lossy copy would have cost: one JPEG round trip moves the noise reading of the unchanged frame.
  const roi = { x: 40, y: 40, width: 220, height: 120 };
  const original = measureSnr({ width, height, data: source }, { roi }).y.snrDb;
  const lossy = measureSnr(decodeJpeg(encodeJpeg(width, height, source, 88)), { roi }).y.snrDb;
  assert.ok(Math.abs(lossy - original) > 0.3, `${original} vs ${lossy}`);
});

test('a goal that asks for nothing but the colour cast changes nothing but white balance', async () => {
  // A dark, soft, noisy frame: the whole diagnosis would lift, sharpen and denoise it.
  const { data, width, height } = await loadScene('lowlight');
  const neutral = { rgRatio: 0.92, bgRatio: 1.3 };
  const defaults = normalizeIspParams({});
  const without = (params, keys) => JSON.stringify(Object.fromEntries(Object.entries(params).filter(([key]) => !keys.includes(key))));
  const wbAndExposureOnly = params => without(params, ['wbShift', 'wbTint', 'exposureEv']) === without(defaults, ['wbShift', 'wbTint', 'exposureEv']);
  const only = solveAutoIsp(data, width, height, '这张图偏蓝，帮我把白平衡校正过来，亮度保持不变', 3, { neutral });
  assert.deepEqual([wbAndExposureOnly(only.params), only.params.wbShift > 0, only.diagnosedDefects.some(line => line.startsWith('只校正白平衡'))], [true, true, true],
    JSON.stringify(only.params));
  // Holding the brightness is the one other thing the goal asked for.
  assert.ok(only.quality.checks.some(check => check.goal === 'keep_brightness' && check.met), JSON.stringify(only.quality));
  // Naming another correction, or asking for overall improvement, keeps the whole diagnosis.
  const lifted = solveAutoIsp(data, width, height, '校正白平衡，并提亮暗部', 3, { neutral });
  assert.ok(lifted.params.shadows > 0, JSON.stringify(lifted.params));
  const overall = solveAutoIsp(data, width, height, '以灰卡为准校正偏色，再整体优化一下画质', 3, { neutral });
  assert.ok(overall.params.contrast > 1 || overall.params.sharpness > 0, JSON.stringify(overall.params));
  // Without a reference the request is answered the same way: the shift comes from the frame's own
  // statistics, whether or not the wording spells out that nothing else may change.
  const cool = syntheticFrame(320, 200, x => (x < 200 ? [150, 158, 196] : [20, 70, 200]));
  const unanchored = solveAutoIsp(cool, 320, 200, '这张图偏蓝，帮我把白平衡校正过来，亮度保持不变', 3);
  assert.deepEqual([wbAndExposureOnly(unanchored.params), unanchored.params.wbShift > 0], [true, true], JSON.stringify(unanchored.params));
  const wording = solveAutoIsp(cool, 320, 200, '这张图偏蓝，只动白平衡', 3);
  assert.deepEqual([wbAndExposureOnly(wording.params), wording.params.wbShift > 0], [true, true], JSON.stringify(wording.params));
  // A frame without a cast has nothing to correct: the wording does not invent a shift.
  const neutralFrame = solveAutoIsp(data, width, height, '这张图偏蓝，只动白平衡', 3);
  assert.deepEqual([wbAndExposureOnly(neutralFrame.params), neutralFrame.quality.outcome], [true, 'kept_original'], JSON.stringify(neutralFrame.params));
  // A goal that says nothing about colour is untouched by this rule.
  const scene = solveAutoIsp(data, width, height, '画面偏暗，帮我提亮', 3, { neutral });
  assert.ok(scene.params.shadows > 0 && scene.params.exposureEv > 0.3, JSON.stringify(scene.params));
});

test('the latest attachment named by its own path next to the flag for it is one source', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'isp-attachment-source-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = process.env.RDK_VISION_COURSE_CHAT_ATTACHMENTS_DIR;
  process.env.RDK_VISION_COURSE_CHAT_ATTACHMENTS_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.RDK_VISION_COURSE_CHAT_ATTACHMENTS_DIR;
    else process.env.RDK_VISION_COURSE_CHAT_ATTACHMENTS_DIR = previous;
  });
  const path = join(dir, '1797000000000-paper.png');
  await writeFile(path, encodePng(120, 80, syntheticFrame(120, 80, () => [150, 158, 196])));
  // A later round of the same conversation passes the path from the earlier receipt and the flag together.
  const both = ispExample({ imagePath: path, useLatestAttachment: true, measure: { tone: true } }).status;
  assert.deepEqual([both.mode, both.imagePath === path], ['measure', true]);
  // A path to another picture next to the flag is still two sources.
  const other = join(dir, '1797000000001-other.png');
  await writeFile(other, encodePng(120, 80, syntheticFrame(120, 80, () => [200, 160, 140])));
  const later = new Date(Date.now() + 5000);
  await utimes(other, later, later);
  assert.throws(() => ispExample({ imagePath: path, useLatestAttachment: true, measure: { tone: true } }), /invalid_arguments/);
});

test('a relative request for more sharpness or less noise is chosen from what the regions measure', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'isp-relative-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // The noisy dark frame with a slanted edge that the engine tests use.
  let seed = 11;
  const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const gauss = () => { const u = Math.max(1e-9, next()); const v = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const width = 640;
  const height = 400;
  const sharp = syntheticFrame(width, height, (x, y) => {
    const level = x < 380 ? 62 : x < 480 ? (x < 430 + (y - 200) / 8 ? 30 : 150) : 48;
    const noise = gauss() * 7;
    return [level + noise, level + noise * 0.9 + 2, level + noise * 1.1 - 2];
  });
  const softened = { width, height, data: new Uint8Array(sharp) };
  for (let y = 1; y < height - 1; y += 1) for (let x = 382; x < 478; x += 1) for (let c = 0; c < 3; c += 1) {
    let sum = 0;
    for (let dx = -1; dx <= 1; dx += 1) sum += sharp[(y * width + x + dx) * 3 + c];
    softened.data[(y * width + x) * 3 + c] = Math.round(sum / 3);
  }
  const path = join(dir, 'noisy.png');
  await writeFile(path, encodePng(width, height, softened.data));
  const measure = { snr: [{ id: 'flat', x: 60, y: 80, width: 200, height: 150 }], edge: [{ id: 'edge', x: 405, y: 120, width: 60, height: 130 }] };
  const firstOutcome = ispExample({ imagePath: path, action: 'auto', goal: '这张图噪点很多，帮我降噪', measure });
  const first = firstOutcome.status;
  assert.equal(first.parameters.sharpness, 0);
  assert.equal(first.parameters.denoise, 0.9);
  const practice = {
    state: { scene: 'custom', params: first.parameters, hasCustomImage: true, customImageLabel: first.shortTitle },
    customImageBase64: firstOutcome.practiceSync.customImageBase64, customImageMimeType: firstOutcome.practiceSync.customImageMimeType, customImageLabel: firstOutcome.practiceSync.customImageLabel,
    regions: measure.snr.concat(measure.edge).map(({ id, x, y, width: w, height: h }) => ({ kind: id === 'flat' ? 'snr' : 'edge', id, x, y, width: w, height: h })),
    regionsSize: [width, height], historyCount: 1, canUndo: false,
  };
  const sharper = ispExample({ inheritCurrent: true, goal: '在这一版基础上再清晰一点，别把噪点放大' }, { workbenchPractice: practice }).status;
  assert.equal(sharper.inheritedPreviousParams, true);
  assert.deepEqual(sharper.appliedDelta, {});
  assert.ok(sharper.measuredTuning?.sharpness, JSON.stringify(sharper.measuredTuning));
  assert.ok(sharper.parameters.sharpness > 0 && sharper.parameters.denoise === 0.9, JSON.stringify(sharper.parameters));
  assert.deepEqual(sharper.changedFromPrevious, { sharpness: [0, sharper.parameters.sharpness] });
  assert.match(sharper.measuredTuning.sharpness.note, /相对当前版本/);
  // The gain is measured, not assumed: the chosen step is the smallest one that keeps ninety percent of the best gain.
  const trial = sharper.measuredTuning.sharpness;
  assert.ok(trial.met === true && trial.chosen === Math.min(...trial.candidates.filter(row => row.mtf50 - trial.startMtf50 >= (Math.max(...trial.candidates.map(row => row.mtf50)) - trial.startMtf50) * 0.9 - 1e-9).map(row => row.sharpness)), JSON.stringify(trial.candidates));
  // At the top step the request is answered honestly instead of by an invented setting.
  const top = ispExample({ inheritCurrent: true, goal: '再清晰一点' }, { workbenchPractice: { ...practice, state: { ...practice.state, params: { ...first.parameters, sharpness: 1.5 } }, regions: measure.edge.map(({ id, x, y, width: w, height: h }) => ({ kind: 'edge', id, x, y, width: w, height: h })) } }).status;
  assert.deepEqual([top.measuredTuning?.sharpness?.met, top.parameters.sharpness, top.appliedDelta], [false, 1.5, {}]);
  assert.match(top.measuredTuning.sharpness.note, /没有更高的档位/);
  // Without a usable edge the request falls back to the fixed step, as before.
  const blind = ispExample({ inheritCurrent: true, goal: '再清晰一点' }, { workbenchPractice: { ...practice, regions: [] } }).status;
  assert.deepEqual([blind.parameters.sharpness, blind.measuredTuning], [0.25, undefined]);
});

test('the server rejects a malformed measure with a hint that explains the accepted shape', async () => {
  const { dispatch } = await import('./server.mjs');
  const reply = await dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'vision_course_isp_example', arguments: { scene: 'lowlight', measure: { nope: [] } } } });
  assert.equal(reply.result.isError, true);
  const error = JSON.parse(reply.result.content[0].text);
  assert.equal(error.error, 'invalid_measure');
  assert.match(error.hint, /neutral\/snr\/edge/);
});
