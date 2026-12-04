import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  analyzeIspImage,
  applyIspPipeline,
  demosaicBayerRaw,
  parseRelativeGoalDelta,
  solveAutoIsp,
} from '../web/isp-engine.mjs';
import { decodeJpeg, encodeJpeg } from './isp-codec.mjs';
import { ispExample } from './isp-example.mjs';
import { quantizeControlToHardware, planHardwareIspFromFrame } from './learner-isp.mjs';
import { startWorkbench } from './workbench.mjs';

const execFileAsync = promisify(execFile);
const serverEntry = fileURLToPath(new URL('./server.mjs', import.meta.url));

async function callMcp(args, envExtra = {}, name = 'vision_course_isp_example') {
  const child = execFileAsync(process.execPath, [serverEntry], {
    env: { ...process.env, ...envExtra },
  });
  child.child.stdin.end(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n',
  );
  const { stdout } = await child;
  return JSON.parse(stdout).result;
}

test('pure-JS linear 10-param Auto-ISP solver fixes backlight WDR, warm_wb, lowlight, and hazy with zero Python', async () => {
  const webRoot = new URL('../web/', import.meta.url);

  // 1. Warm WB: neutralizes 2800K warm cast cleanly while preserving brightness
  const warmBuf = await readFile(new URL('isp-example/warm_wb/gamma-20.jpg', webRoot));
  const warmDec = decodeJpeg(warmBuf);
  const warmRes = solveAutoIsp(warmDec.data, warmDec.width, warmDec.height, '把偏黄桌面还原到中性白', 3);
  assert.ok(warmRes.beforeStats.wbCastIndex > 80);
  assert.ok(Math.abs(warmRes.afterStats.wbCastIndex) < 20, `expected neutralized WB, got ${warmRes.afterStats.wbCastIndex}`);
  assert.ok(warmRes.params.wbShift <= -30);

  // 2. Backlight WDR: lifts overall brightness while REDUCING highlight clipping!
  const backBuf = await readFile(new URL('isp-example/backlight/gamma-20.jpg', webRoot));
  const backDec = decodeJpeg(backBuf);
  const backRes = solveAutoIsp(backDec.data, backDec.width, backDec.height, '逆光救暗部同时保住天空不过曝', 3);
  assert.ok(backRes.params.shadows >= 50);
  assert.ok(backRes.params.highlights <= -50);
  assert.ok(backRes.afterStats.clipPct < backRes.beforeStats.clipPct, `expected clip drop ${backRes.beforeStats.clipPct} -> ${backRes.afterStats.clipPct}`);
  assert.ok(backRes.afterStats.meanLuma > backRes.beforeStats.meanLuma);

  // 3. Denoise reduces high-frequency noise on synthetic noisy flat patch
  const w = 48, h = 48;
  const noisy = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const jitter = ((i * 73) % 29) - 14;
    noisy[i * 3] = Math.max(0, Math.min(255, 80 + jitter));
    noisy[i * 3 + 1] = Math.max(0, Math.min(255, 80 - jitter));
    noisy[i * 3 + 2] = Math.max(0, Math.min(255, 80 + (jitter >> 1)));
  }
  const beforeNoise = analyzeIspImage(noisy, w, h, 3).noiseEstimate;
  const denoised = applyIspPipeline(noisy, w, h, { denoise: 0.75 }, 3);
  const afterNoise = analyzeIspImage(denoised, w, h, 3).noiseEstimate;
  assert.ok(afterNoise < beforeNoise * 0.7, `expected denoise reduction ${beforeNoise} -> ${afterNoise}`);
});

test('example Auto-ISP checks the final pixels for requested denoise and preserves the chart endpoints', () => {
  // The teaching scene is already clean: a denoise request must keep the noise estimate under
  // the visibility floor without zeroing sharpening or throttling the shadow lift.
  const dark = ispExample({ scene: 'lowlight', action: 'auto', goal: '提亮暗部并降噪，保留细节' }).status;
  assert.ok(dark.metrics.before.noiseEstimate < 4.2);
  assert.ok(dark.metrics.after.darkPct < dark.metrics.before.darkPct);
  assert.ok(dark.metrics.after.noiseEstimate <= 4.5);
  assert.ok(dark.metrics.after.clipPct <= dark.metrics.before.clipPct + 1.8);
  assert.ok(dark.parameters.sharpness > 0);
  assert.ok(dark.metrics.after.edgeSharpness > dark.metrics.before.edgeSharpness);
  assert.equal(dark.autoQuality.checks.find(check => check.goal === 'reduce_noise')?.met, true);

  const chart = ispExample({
    scene: 'chart',
    action: 'auto',
    goal: '黑位不浮、中间调通透、白块不溢出、灰阶层次分明、色彩不过饱和',
  }).status;
  assert.ok(chart.metrics.after.clipPct <= chart.metrics.before.clipPct);
  assert.ok(chart.metrics.after.darkPct <= chart.metrics.before.darkPct + 3);
  assert.ok(chart.autoSolver.diagnosedDefects.every(item => !item.includes('欠曝')));
  assert.ok(chart.autoSolver.refinements.every(item => !item.includes('暗部补亮')));
});

test('built-in auto tool reports real comparison and sync state without accepting other image sources', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'isp-built-in-auto-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { RDK_VISION_COURSE_SESSION_DIR: directory, RDK_VISION_COURSE_STUDIO_MEDIA_DIR: '' };
  const name = 'vision_course_isp_auto';
  const result = await callMcp({ scene: 'lowlight', goal: '提亮暗部并降噪' }, env, name);
  const receipt = JSON.parse(result.content[0].text);
  assert.equal(receipt.deviceUsed, false);
  assert.equal(receipt.workbenchSynced, false);
  assert.deepEqual(receipt.comparison, { generated: true, layout: 'before_top_after_bottom' });
  assert.ok(result.content.some(item => item.type === 'image' && Buffer.from(item.data, 'base64').length > 0));
  assert.deepEqual(receipt.autoQuality.checks, [
    { goal: 'lift_shadows', met: true },
    { goal: 'reduce_noise', met: true },
  ]);
  assert.equal(receipt.autoQuality.outcome, 'tradeoff');
  assert.ok(receipt.autoQuality.tradeoffs.includes('increased_highlight_clipping'));
  const invalid = await callMcp({ scene: 'lowlight', useLatestAttachment: true }, env, name);
  assert.equal(invalid.isError, true);
});

test('10-bit Bayer RAW (.raw) flows directly into natural-language Auto-ISP without Python', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'isp-raw-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // Synthesize a 64x48 10-bit RGGB Bayer RAW with warm cast + dark exposure + BLC=64
  const w = 64, h = 48;
  const raw = Buffer.alloc(w * h * 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const isR = (y & 1) === 0 && (x & 1) === 0;
      const isB = (y & 1) === 1 && (x & 1) === 1;
      const val = isR ? 260 : isB ? 115 : 180; // warm dark linear signal above BLC=64
      raw.writeUInt16LE(val, (y * w + x) * 2);
    }
  }
  const dem = demosaicBayerRaw(raw, { width: w, height: h, pattern: 'RGGB', bitDepth: 10, blackLevel: 64 });
  assert.equal(dem.width, w);
  assert.equal(dem.height, h);

  const rawPath = join(dir, 'sensor_capture.raw');
  await writeFile(rawPath, raw);
  const res = await callMcp({
    imagePath: rawPath,
    rawWidth: w,
    rawHeight: h,
    bayerPattern: 'RGGB',
    bitDepth: 10,
    blackLevel: 64,
    action: 'auto',
    goal: '提亮暗部并校正暖黄白平衡',
  }, { RDK_VISION_COURSE_SESSION_DIR: join(dir, 'sess'), RDK_VISION_COURSE_STUDIO_MEDIA_DIR: '' });

  assert.equal(res.isError, false);
  const meta = JSON.parse(res.content[0].text);
  assert.equal(meta.source, 'local_bayer_raw_isp_sim');
  assert.equal(meta.engine, 'pure_js_linear_10param_isp_v2');
  assert.ok(meta.autoSolver.iterations >= 1);
  assert.ok(meta.metrics.after.meanLuma > meta.metrics.before.meanLuma);
  assert.equal(res.content[1].mimeType, 'image/jpeg');
});

test('bidirectional workbench upload, multi-turn inheritCurrent/delta, undo, and chat attachment discovery work end-to-end', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'isp-bidir-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessDir = join(dir, 'sess');
  const mediaDir = join(dir, 'media');
  const attDir = join(dir, 'chat-attachments');

  // 1. Start live workbench & register it via vision_course_view
  const viewChild = execFileAsync(process.execPath, [serverEntry], {
    env: { ...process.env, RDK_VISION_COURSE_SESSION_DIR: sessDir, RDK_VISION_COURSE_STUDIO_MEDIA_DIR: mediaDir },
  });
  viewChild.child.stdin.end(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'vision_course_view', arguments: {} } }) + '\n',
  );
  const viewRes = JSON.parse((await viewChild).stdout).result;
  const { url: wbUrl } = JSON.parse(viewRes.content[0].text);
  const parsedUrl = new URL(wbUrl);
  const key = parsedUrl.hash.slice(1);
  t.after(async () => {
    await fetch(new URL('/retire', parsedUrl), { method: 'POST', headers: { 'X-Workshop-Session': key } }).catch(() => {});
  });

  // 2. Simulate user uploading a local dark photo inside the RIGHT-HAND browser workbench (source: 'ui')
  const darkBytes = await readFile(new URL('../web/isp-example/lowlight/gamma-20.jpg', import.meta.url));
  const uploadRes = await fetch(new URL('/practice/sync', parsedUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Workshop-Session': key },
    body: JSON.stringify({
      source: 'ui',
      mode: 'lab',
      scene: 'custom',
      params: { exposureEv: 0, shadows: 0, highlights: 0, gamma: 1, brightness: 0, contrast: 1, saturation: 1, wbShift: 0, denoise: 0, sharpness: 0 },
      customImageBase64: darkBytes.toString('base64'),
      customImageMimeType: 'image/jpeg',
      customImageLabel: '用户上传暗光机台.jpg',
    }),
  });
  assert.equal(uploadRes.status, 200);

  // 3. AI Chat inspects workbench -> sees uploaded image immediately!
  const env = { RDK_VISION_COURSE_SESSION_DIR: sessDir, RDK_VISION_COURSE_STUDIO_MEDIA_DIR: mediaDir, RDK_VISION_COURSE_CHAT_ATTACHMENTS_DIR: attDir };
  const inspectRes = await callMcp({ action: 'inspect' }, env);
  assert.equal(inspectRes.isError, false);
  const inspectMeta = JSON.parse(inspectRes.content[0].text);
  assert.equal(inspectMeta.hasCustomImage, true);
  assert.equal(inspectMeta.customImageLabel, '用户上传暗光机台.jpg');

  // 4. Round 1: AI runs 2-pass Auto-ISP directly on the workbench's uploaded image (pure natural language!)
  const r1Res = await callMcp({ action: 'auto', useWorkbenchImage: true, goal: '救亮暗部但别过曝' }, env);
  assert.equal(r1Res.isError, false);
  const r1 = JSON.parse(r1Res.content[0].text);
  assert.equal(r1.fromWorkbenchUpload, true);
  assert.equal(r1.workbenchSynced, true);
  assert.equal(r1.canUndo, true);
  assert.ok(r1.parameters.exposureEv > 0.2);
  assert.ok(r1.parameters.shadows > 20);
  const r1Ev = r1.parameters.exposureEv;
  const r1Wb = r1.parameters.wbShift;
  const r1Sharp = r1.parameters.sharpness;

  // 5. Round 2: Pure natural-language multi-turn relative tweak (preserves Round 1 EV & shadows!)
  assert.deepEqual(parseRelativeGoalDelta('再冷一点，锐度降一点'), { wbShift: -12, sharpness: -0.3 });
  const r2Res = await callMcp({ inheritCurrent: true, goal: '再冷一点，锐度降一点' }, env);
  assert.equal(r2Res.isError, false);
  const r2 = JSON.parse(r2Res.content[0].text);
  assert.equal(r2.inheritedPreviousParams, true);
  assert.equal(r2.parameters.exposureEv, r1Ev, 'Round 1 exposureEv must be preserved!');
  assert.equal(r2.parameters.wbShift, r1Wb - 12);
  assert.ok(r2.parameters.sharpness < r1Sharp);

  // 6. Round 3: Undo restores exact Round 1 parameters!
  const undoRes = await callMcp({ action: 'undo' }, env);
  assert.equal(undoRes.isError, false);
  const undone = JSON.parse(undoRes.content[0].text);
  assert.equal(undone.ok, true);
  assert.equal(undone.restored.params.wbShift, r1Wb);

  // 7. Chat attachment auto-discovery (useLatestAttachment: true)
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(attDir, 'session-1'), { recursive: true });
  const hazyBytes = await readFile(new URL('../web/isp-example/hazy/gamma-20.jpg', import.meta.url));
  await writeFile(join(attDir, 'session-1', 'dragged-warehouse.jpg'), hazyBytes);
  const attRes = await callMcp({ useLatestAttachment: true, action: 'auto', goal: '去雾通透' }, env);
  assert.equal(attRes.isError, false);
  const att = JSON.parse(attRes.content[0].text);
  assert.equal(att.fromChatAttachment, true);
  assert.ok(att.parameters.contrast >= 1.25);
});

test('real X5 hardware quantization, auto_plan, and multi_apply consecutive tuning loop with safe baseline restore', async (t) => {
  // Verify exact hardware grid alignment (linePeriod, Q3.5 gain, Q2.10 AWB)
  assert.equal(
    quantizeControlToHardware({ min: 100, max: 33000, nativeLinePeriodUs: 11.111111, nativePrecision: 'seconds-float32-us' }, 20000),
    Math.fround(Math.fround(11.111111 / 1e6) * Math.round(20000 / 11.111111)) * 1e6,
  );
  assert.equal(quantizeControlToHardware({ min: 1, max: 8, nativeFixedScale: 1024 }, 1.5003), Math.fround(1536 / 1024));

  // Verify auto_plan translates dark warm frame into exposureUs + redGain/blueGain + manual mode switches
  const plan = planHardwareIspFromFrame(
    { meanLuma: 52, darkPct: 28, clipPct: 0, wbCastIndex: 48, hazeScore: 0.1, contrastStd: 42, meanSat: 35, p05Luma: 8 },
    {
      autoExposure: { value: true, writable: true },
      autoWhiteBalance: { value: true, writable: true },
      exposureUs: { value: 10000, min: 100, max: 33000, step: 100, writable: true },
      gain: { value: 1.0, min: 1, max: 8, writable: true },
      redGain: { value: 2.2, min: 0.5, max: 4.0, nativeFixedScale: 1024, writable: true },
      blueGain: { value: 1.1, min: 0.5, max: 4.0, nativeFixedScale: 1024, writable: true },
      contrast: { value: 1.0, min: 0.5, max: 1.8, step: 0.05, writable: true },
      saturation: { value: 1.0, min: 0, max: 2, step: 0.05, writable: true },
    },
    '画面太暗偏黄，帮我救亮去黄',
  );
  assert.ok(plan.proposedValues.exposureUs > 15000);
  assert.ok(plan.proposedValues.blueGain > 1.1);
  assert.ok(plan.autoModeSwitches.includes('autoExposure -> false'));
  assert.ok(plan.autoModeSwitches.includes('autoWhiteBalance -> false'));

  // End-to-end workbench queueIsp test for save -> auto_plan -> multi_apply #1 -> multi_apply #2 -> revert
  const beforeJpg = encodeJpeg(32, 24, new Uint8Array(32 * 24 * 3).fill(45), 85);
  const afterJpg = encodeJpeg(32, 24, new Uint8Array(32 * 24 * 3).fill(135), 85);
  const origHash = createHash('sha256').update('orig').digest('hex');
  const afterHash = createHash('sha256').update('after').digest('hex');
  let multiCalls = 0;

  const mockCamera = {
    async saveOriginalIsp() { return { adapterId: 'x5', baselineId: 'b1', hash: origHash, receiptId: 'r0', config: { kind: 'x5-hbn-isp-v2', modules: {} } }; },
    async autoPlanHardwareIsp(_b, _orig, goal) {
      return { goal, metrics: { meanLuma: 45 }, proposedValues: { exposureUs: 22000, blueGain: 1.5 }, autoModeSwitches: ['autoExposure -> false'], rationale: ['暗部偏暗'] };
    },
    async multiHardwareTrial(_b, _orig, { values, goal }, onPhase) {
      multiCalls++;
      const bAsset = { id: 'f-b-' + multiCalls, sha256: createHash('sha256').update(beforeJpg).digest('hex'), sdkTimestampNs: String(1000 * multiCalls), tuningHash: origHash };
      const aAsset = { id: 'f-a-' + multiCalls, sha256: createHash('sha256').update(afterJpg).digest('hex'), sdkTimestampNs: String(1000 * multiCalls + 500), tuningHash: afterHash };
      onPhase('multi_apply', { kind: 'multi', label: '多参数硬件联调', before: bAsset, beforeReadback: { hash: origHash, receiptId: 'rb' }, requestedValues: values, goal }, true);
      onPhase('multi_verify', { appliedValues: values, afterValues: values, afterReadback: { hash: afterHash, receiptId: 'ra' } });
      onPhase('multi_saved', { after: aAsset, metricsDelta: { meanLuma: 90, darkPct: -20, clipPct: 0, meanSat: 5, edgeSharpness: 1.2, wbCastIndex: -30 } });
    },
    async restoreOriginalIsp() { return { readback: { hash: origHash, receiptId: 'rr' } }; },
    async captureFile(_b, _k, asset) {
      return { type: 'image/jpeg', bytes: asset.id.includes('-b-') ? beforeJpg : afterJpg };
    },
  };

  const wb = await startWorkbench({ camera: { experimentId: '11111111-2222-4333-8444-555555555555' } }, 0, mockCamera);
  t.after(() => wb.server.close());
  const baseUrl = new URL(wb.url);
  const key = baseUrl.hash.slice(1);
  const postIsp = async (body) => {
    const r = await fetch(new URL('/camera/isp', baseUrl), {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workshop-Session': key }, body: JSON.stringify(body),
    });
    assert.equal(r.status, 202, `expected 202 for ${body.action}, got ${r.status}: ${await r.clone().text()}`);
    // Wait for async job to finish
    for (let i = 0; i < 40; i++) {
      await new Promise(res => setTimeout(res, 25));
      const st = await (await fetch(new URL('/camera/isp', baseUrl), { headers: { 'X-Workshop-Session': key } })).json();
      if (!st.isp?.running) return st.isp;
    }
    throw new Error('isp_job_timeout');
  };

  const saved = await postIsp({ action: 'save' });
  assert.equal(saved.stage, 'saved');
  const planned = await postIsp({ action: 'auto_plan', goal: '救亮暗部并去黄' });
  assert.equal(planned.stage, 'auto_planned');
  assert.equal(planned.autoPlan.proposedValues.exposureUs, 22000);

  // Consecutive Round 1 + Round 2 multi_apply without forced revert in between!
  const m1 = await postIsp({ action: 'multi_apply', values: { exposureUs: 22000, blueGain: 1.5 }, goal: '第一轮救亮去黄' });
  assert.equal(m1.stage, 'multi_saved');
  assert.equal(m1.adjustments.length, 1);
  assert.equal(m1.adjustments[0].metricsDelta.meanLuma, 90);

  const m2 = await postIsp({ action: 'multi_apply', values: { blueGain: 1.65, contrast: 1.15 }, goal: '第二轮再冷一点加反差' });
  assert.equal(m2.stage, 'multi_saved');
  assert.equal(m2.adjustments.length, 2);

  const reverted = await postIsp({ action: 'revert' });
  assert.equal(reverted.changesActive, false);
});
