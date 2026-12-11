import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startWorkbench } from './workbench.mjs';
import { plan } from './course.mjs';
import { applyIspPipeline, solveNeutralWb } from '../web/isp-engine.mjs';
import { measureNeutral } from '../web/iq-metrics.mjs';
import { encodeJpeg } from './isp-codec.mjs';
import { compareCapturedFrames, validDeviceMeasure, validDeviceThresholds } from './camera-objective.mjs';

const width = 600;
const height = 200;
const paper = { x: 20, y: 20, width: 240, height: 160 };
const edge = { x: 320, y: 20, width: 80, height: 160 };

// Paper with a cast, a slanted knife edge and a saturated patch: what a frame under test looks like.
function sharpFrame() {
  const sharp = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 3;
      if (x < 300) { sharp[o] = 150; sharp[o + 1] = 158; sharp[o + 2] = 196; continue; }
      if (x < 440) {
        // A 5.7 degree edge: about 10 px of run over 100 px of rise, bright on the left.
        const level = x < 360 + (y - 100) / 10 ? 70 : 200;
        sharp[o] = level; sharp[o + 1] = level; sharp[o + 2] = level; continue;
      }
      sharp[o] = 20; sharp[o + 1] = 70; sharp[o + 2] = 200;
    }
  }
  return sharp;
}

// Optics and demosaicing always soften an edge; an ideal step is sharper than the sampling resolves.
function frame() {
  const sharp = sharpFrame();
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 3;
      if (x < 302 || x >= 438) { data.set(sharp.subarray(o, o + 3), o); continue; }
      let sum = 0;
      for (let dx = -1; dx <= 1; dx += 1) sum += sharp[o + dx * 3];
      data[o] = data[o + 1] = data[o + 2] = Math.round(sum / 3);
    }
  }
  return data;
}

test('a hardware trial is measured with the same engine as the offline path', () => {
  const source = frame();
  const solved = solveNeutralWb(measureNeutral({ width, height, data: source }, { roi: paper }));
  const beforeBytes = encodeJpeg(width, height, source, 92);
  const afterBytes = encodeJpeg(width, height, applyIspPipeline(source, width, height, solved, 3), 92);
  const measure = { tone: true, neutral: [{ id: '纸', ...paper }], snr: [{ id: '纸', ...paper }], edge: [{ id: '刀口', ...edge }] };

  const result = compareCapturedFrames(beforeBytes, afterBytes, measure, { edgeCyclesPerPixel: 0.1 });
  assert.deepEqual([result.coordinates, result.frameSize, result.items.map(item => item.kind)], ['frame', [600, 200], ['tone', 'neutral', 'snr', 'edge']]);
  const byKind = kind => result.items.find(item => item.kind === kind);
  // Regions come back in frame pixels, wherever they were measured.
  assert.deepEqual(byKind('neutral').roi, paper);
  assert.deepEqual(byKind('edge').roi, edge);
  assert.ok(byKind('neutral').before.castDeltaE2000 > 8 && byKind('neutral').after.castDeltaE2000 < 2,
    `${byKind('neutral').before.castDeltaE2000} → ${byKind('neutral').after.castDeltaE2000}`);
  assert.equal(byKind('neutral').note, undefined);
  // The edge is bright on its left: that orientation measures like any other.
  assert.deepEqual([byKind('edge').ok, byKind('edge').before.edgeDirection, byKind('edge').before.confidence], [true, 'bright_to_dark', 'usable'],
    JSON.stringify(byKind('edge').before));
  assert.ok(byKind('edge').after.cyclesPerPixel > 0.2, `MTF50 ${byKind('edge').after.cyclesPerPixel}`);
  assert.ok(Number.isFinite(byKind('snr').after.y.snrDb));
  assert.deepEqual(result.regressions, []);
  assert.equal(result.acceptance.verdict, 'passed');
  assert.ok(result.acceptance.rows.every(row => row.passed === true), JSON.stringify(result.acceptance.rows.map(row => [row.label, row.passed])));

  // A stricter sharpness line fails only that row; nothing else is dragged along.
  const strict = compareCapturedFrames(beforeBytes, afterBytes, measure, { edgeCyclesPerPixel: 0.9 });
  assert.equal(strict.acceptance.verdict, 'failed');
  assert.deepEqual(strict.acceptance.rows.filter(row => row.passed === false).map(row => row.metric), ['edgeCyclesPerPixel']);

  // An ideal step cannot be resolved: it is reported as above Nyquist and stays unjudged.
  const idealBytes = encodeJpeg(width, height, sharpFrame(), 95);
  const idealEdge = compareCapturedFrames(idealBytes, idealBytes, { edge: [{ id: '理想刀口', ...edge }] }).items[0];
  assert.deepEqual([idealEdge.ok, idealEdge.before.reason, idealEdge.after.reason], [true, 'mtf50_above_nyquist', 'mtf50_above_nyquist']);
  assert.equal(compareCapturedFrames(idealBytes, idealBytes, { edge: [{ id: '理想刀口', ...edge }] }).acceptance.rows[0].passed, null);

  // Frames of different sizes cannot be compared region by region.
  const smaller = encodeJpeg(300, 100, applyIspPipeline(source, width, height, solved, 3).filter((_, index) => index % 8 === 0), 92);
  assert.throws(() => compareCapturedFrames(beforeBytes, smaller, measure), /camera_frames_size_mismatch|invalid_image/);
  assert.throws(() => compareCapturedFrames(beforeBytes, afterBytes, { nope: true }), /invalid_measure/);
});

test('a measure that is not a list of frame regions is refused before any camera is touched', () => {
  assert.equal(validDeviceMeasure(undefined), true);
  assert.equal(validDeviceMeasure({ tone: true, neutral: [paper] }), true);
  assert.equal(validDeviceMeasure('workbench'), false);
  assert.equal(validDeviceMeasure({ tone: [{ x: 1 }] }), false);
  assert.equal(validDeviceThresholds(undefined), true);
  assert.equal(validDeviceThresholds({ snrDb: 20 }), true);
  assert.equal(validDeviceThresholds({ snrDb: -1 }), false);
  assert.equal(validDeviceThresholds({ nope: 1 }), false);
});

test('the hardware tool refuses a malformed measure or a measure on another action', async t => {
  const root = await mkdtemp(join(tmpdir(), 'workshop-device-measure-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const worker = fileURLToPath(new URL('./workbench-session.mjs', import.meta.url));
  const scope = createHash('sha256').update(worker + '|persistent-workbench').digest('hex').slice(0, 32);
  const directory = join(root, scope);
  await mkdir(directory);
  const view = await startWorkbench({}, 0);
  t.after(() => new Promise(resolve => view.server.close(resolve)));
  const version = plan.classroomId ? 'v7-' + plan.classroomId : 'v6';
  await writeFile(join(directory, 'session-learner-isp-' + version), view.url);

  const entry = fileURLToPath(new URL('./server.mjs', import.meta.url));
  async function call(args) {
    const child = promisify(execFile)(process.execPath, [entry], { env: { ...process.env, RDK_VISION_COURSE_SESSION_DIR: root, RDK_VISION_COURSE_STUDIO_MEDIA_DIR: '' } });
    child.child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'vision_course_isp', arguments: args } }) + '\n');
    return JSON.parse((await child).stdout).result;
  }
  const outcome = args => call(args).then(result => [result.isError, JSON.parse(result.content[0].text).error]);
  assert.deepEqual(await outcome({ action: 'multi_apply', values: { brightness: 5 }, measure: 'workbench' }), [true, 'camera_isp_action_invalid']);
  assert.deepEqual(await outcome({ action: 'multi_apply', values: { brightness: 5 }, measure: { tone: [{ x: 1 }] } }), [true, 'camera_isp_action_invalid']);
  assert.deepEqual(await outcome({ action: 'multi_apply', values: { brightness: 5 }, thresholds: { snrDb: -1 } }), [true, 'camera_isp_action_invalid']);
  assert.deepEqual(await outcome({ action: 'save', measure: { tone: true } }), [true, 'camera_isp_action_invalid']);
  // A well-formed measure passes validation and stops where every unbound classroom stops: at the camera.
  const accepted = await outcome({ action: 'multi_apply', values: { brightness: 5 }, measure: { tone: true } });
  assert.equal(accepted[0], true);
  assert.match(accepted[1], /^camera_binding_(required|invalid)$/);
});
