import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acceptSpatialCorrection, measureNeutral } from '../web/iq-metrics.mjs';
import { COLOR_SHADING_GAIN_LOG2_LIMIT, applyIspPipeline, buildColorShading, normalizeColorShading } from '../web/isp-engine.mjs';
import { encodePng } from './isp-codec.mjs';
import { ispExample } from './isp-example.mjs';

const width = 400;
const height = 300;
// Neutral gray under a cast that changes over the frame: blue strengthens towards the bottom,
// red weakens towards the right. A global white balance can only average it.
function shadedFrame() {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 3;
      data[o] = Math.round(150 * (1.04 - (0.1 * x) / width));
      data[o + 1] = 150;
      data[o + 2] = Math.round(150 * (0.9 + (0.22 * y) / height));
    }
  }
  return data;
}
const patches = [
  { id: '左上', x: 15, y: 15, width: 50, height: 50 },
  { id: '右上', x: 335, y: 15, width: 50, height: 50 },
  { id: '左下', x: 15, y: 235, width: 50, height: 50 },
  { id: '右下', x: 335, y: 235, width: 50, height: 50 },
];

test('each neutral patch keeps its own correction and the gain stays within bounds', () => {
  const data = shadedFrame();
  const image = { width, height, data };
  const samples = patches.map(patch => {
    const roi = { x: patch.x, y: patch.y, width: patch.width, height: patch.height };
    const reading = measureNeutral(image, { roi });
    return { u: (patch.x + 25) / width - 0.5, v: (patch.y + 25) / height - 0.5, logR: -Math.log2(reading.rgRatio), logB: -Math.log2(reading.bgRatio) };
  });
  const shading = buildColorShading(samples);
  assert.equal(shading.patches.length, 4);
  assert.ok(Math.max(...Object.values(shading.gainLog2).map(Math.abs)) <= COLOR_SHADING_GAIN_LOG2_LIMIT);
  const corrected = { width, height, data: applyIspPipeline(data, width, height, {}, 3, shading) };
  for (const patch of patches) {
    const roi = { x: patch.x, y: patch.y, width: patch.width, height: patch.height };
    const before = measureNeutral(image, { roi }).castDeltaE2000;
    const after = measureNeutral(corrected, { roi }).castDeltaE2000;
    assert.ok(before > 4 && after < 0.6, `${patch.id}: ${before} → ${after}`);
  }
  // Between patches the correction is blended; at an unmarked place it is not exact but stays small.
  const between = measureNeutral(corrected, { roi: { x: 90, y: 90, width: 60, height: 60 } }).castDeltaE2000;
  assert.ok(between < 1.5, String(between));
  // A gain beyond the bound is limited, never refused; malformed input is refused.
  const strong = buildColorShading([{ u: 0, v: 0, logR: 2, logB: -3 }]);
  assert.deepEqual([strong.patches[0].logR, strong.patches[0].logB, strong.limited], [COLOR_SHADING_GAIN_LOG2_LIMIT, -COLOR_SHADING_GAIN_LOG2_LIMIT, true]);
  // Two patches at the same place are one correction.
  assert.equal(buildColorShading([{ u: 0.1, v: 0.1, logR: 0.02, logB: 0 }, { u: 0.101, v: 0.1, logR: 0.05, logB: 0 }]).patches.length, 1);
  assert.equal(normalizeColorShading(null), null);
  assert.equal(normalizeColorShading({ patches: [] }), null);
  assert.equal(normalizeColorShading({ patches: [{ u: 0, v: 0, logR: 'x', logB: 0 }] }), null);
  assert.equal(normalizeColorShading({ patches: [{ u: 0, v: 0, logR: 9, logB: 0 }] }), null);
  assert.deepEqual(normalizeColorShading(shading).patches, shading.patches);
  // Without a correction the pipeline is exactly what it was.
  const plain = new Uint8Array(12 * 10 * 3).map((_, index) => (index * 7) % 256);
  assert.ok(Buffer.from(applyIspPipeline(plain, 12, 10, { gamma: 1.1 }, 3)).equals(Buffer.from(applyIspPipeline(plain, 12, 10, { gamma: 1.1 }, 3, null))));
});

test('a correction is kept only when the measured patches are better off', () => {
  assert.equal(acceptSpatialCorrection([{ id: 'a', before: 3.1, after: 1.2 }, { id: 'b', before: 0.5, after: 0.3 }]), true);
  assert.equal(acceptSpatialCorrection([{ id: 'a', before: 3.1, after: 1.2 }, { id: 'b', before: 0.5, after: 0.9 }]), true, 'a patch within half a ΔE is not clearly worse');
  assert.equal(acceptSpatialCorrection([{ id: 'a', before: 3.1, after: 1.2 }, { id: 'b', before: 0.5, after: 1.4 }]), false);
  assert.equal(acceptSpatialCorrection([{ id: 'a', before: 1.2, after: 1.2 }]), false, 'no improvement');
  assert.equal(acceptSpatialCorrection([{ id: 'a', before: 1.2, after: null }]), false);
  assert.equal(acceptSpatialCorrection([]), false);
});

test('the tuning tool corrects the cast where it differs, reports it, and carries it with the round', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'isp-shading-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'shaded-gray.png');
  await writeFile(path, encodePng(width, height, shadedFrame()));
  const measure = { neutral: patches.map(({ id, x, y, width: w, height: h }) => ({ id, x, y, width: w, height: h })) };
  const tuned = ispExample({ imagePath: path, action: 'auto', goal: '校正白平衡到中性', measure }).status;
  assert.equal(tuned.colorShading.applied, true, JSON.stringify(tuned.colorShading));
  assert.equal(tuned.colorShading.patches.length, 4);
  assert.equal(tuned.shading.patches.length, 4);
  const worst = Math.max(...tuned.objective.items.map(item => item.after.castDeltaE2000));
  assert.ok(worst < 1, `worst patch ${worst}`);
  assert.equal(tuned.objective.acceptance.verdict, 'passed');
  assert.match(tuned.parameterSummary, /空间色偏校正/);
  assert.ok(tuned.diagnostics.some(msg => msg.startsWith('空间色偏校正：各中性区取自己的残余校正')), tuned.diagnostics.join('\n'));
  assert.equal(tuned.autoQuality.checks.find(entry => entry.goal === 'reduce_color_cast').met, true);

  // The global correction alone would have left the other patches off: measure them with the same
  // two white-balance values and nothing else.
  const pure = ispExample({ imagePath: path, action: 'auto', goal: '只校正白平衡', measure }).status;
  const solved = pure.neutralAnchor.solved;
  const globalOnly = ispExample({ imagePath: path, action: 'measure', wbShift: solved.wbShift, wbTint: solved.wbTint, measure }).status;
  assert.equal(globalOnly.shading, undefined);
  const corners = Math.max(...globalOnly.objective.items.map(item => item.after.castDeltaE2000));
  assert.ok(corners > 2, `the global values alone leave the far patches at ${corners}`);
  assert.ok(Math.max(...pure.objective.items.map(item => item.after.castDeltaE2000)) < 1);

  // The round carries the correction to the workbench record and the report.
  const outcome = ispExample({ imagePath: path, action: 'auto', goal: '校正白平衡到中性', measure, reportPath: join(dir, 'report.json') });
  assert.deepEqual(outcome.practiceSync.shading.patches, tuned.shading.patches);
  const report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'));
  assert.deepEqual([report.colorShading.applied, report.shading.patches.length], [true, 4]);

  // An increment on that version keeps the correction; resetting to the defaults of a fresh target does not.
  const practice = { state: { scene: 'custom', params: tuned.parameters, shading: tuned.shading, hasCustomImage: true, customImageLabel: '本地图片 · shaded-gray.png' }, historyCount: 1 };
  const bump = ispExample({ imagePath: path, inheritCurrent: true, brightness: -4 }, { workbenchPractice: practice }).status;
  assert.deepEqual([bump.colorShading.applied, bump.colorShading.inherited, bump.shading.patches], [true, true, tuned.shading.patches]);
  assert.ok(bump.diagnostics.some(msg => msg.includes('空间色偏校正')), bump.diagnostics.join('\n'));
  const fresh = ispExample({ imagePath: path, brightness: -4 }).status;
  assert.equal(fresh.shading, undefined);

  // A uniform cast needs no spatial step, and the receipt says so.
  const flat = new Uint8Array(width * height * 3).fill(0);
  for (let i = 0; i < width * height; i += 1) { flat[i * 3] = 150; flat[i * 3 + 1] = 158; flat[i * 3 + 2] = 196; }
  const uniformPath = join(dir, 'uniform.png');
  await writeFile(uniformPath, encodePng(width, height, flat));
  const uniform = ispExample({ imagePath: uniformPath, action: 'auto', goal: '校正白平衡到中性', measure }).status;
  assert.deepEqual([uniform.colorShading.applied, uniform.colorShading.reason, uniform.shading], [false, 'spatial_cast_negligible', undefined]);
});
