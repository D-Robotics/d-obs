#!/usr/bin/env node
/**
 * Vision workshop hardware-in-the-loop smoke check.
 *
 * Default mode is read-only on the camera device: it exercises the MCP surface,
 * capability inspection, offline planning, offline preview rendering, and blind
 * review page generation against one real experiment's archived frames.
 * Pass --online to also run one bounded auto-tune round on the real device.
 *
 * Usage:
 *   node tools/vision-hil-smoke.mjs [--base http://127.0.0.1:54325] [--token-file ~/.config/rdk-camera-workshop/credential]
 *     [--experiment <id>] [--goal "..."] [--out <dir>] [--online] [--max-rounds 1]
 *   Exits 0 only when every requested check passes.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const sha256 = data => createHash('sha256').update(data).digest('hex');

function parseArgs(argv) {
  const options = { base: 'http://127.0.0.1:54325', online: false, maxRounds: 1, goal: '画面偏暗偏灰，提升亮度与对比度，保持自然不过曝' };
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === '--online') { options.online = true; continue; }
    if (!token.startsWith('--')) continue;
    const key = token.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${token}`);
    options[key] = value;
    index++;
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
options.tokenFile ??= path.join(homedir(), '.config', 'rdk-camera-workshop', 'credential');
options.out ??= path.join(process.cwd(), '.workbuddy', 'reports', 'vision-hil-smoke', new Date().toISOString().replace(/[:.]/g, '-'));
const token = (await readFile(options.tokenFile, 'utf8')).trim();
const endpoint = options.base.replace(/\/$/, '') + '/api/ops/vision-workshop/mcp';
const headers = { 'content-type': 'application/json', 'x-admin-token': token, 'x-rdk-ops-action': 'observability' };
const checks = [];

function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'ok' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
}

async function rpc(method, params, timeoutMs = 180_000) {
  const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`MCP HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.error) throw new Error(`MCP ${payload.error.code}: ${payload.error.message}`);
  return payload.result;
}

async function tool(name, args = {}) {
  const result = await rpc('tools/call', { name, arguments: args });
  const text = result?.content?.[0]?.text ?? '';
  let value;
  try { value = JSON.parse(text); } catch { value = { text }; }
  if (result?.isError) throw new Error(`${name}: ${typeof value === 'object' ? JSON.stringify(value).slice(0, 600) : String(value).slice(0, 600)}`);
  // Platform MCP envelopes nest the actual HTTP payload under { ok, status, data }.
  if (value && typeof value === 'object' && 'status' in value && 'data' in value) value = value.data;
  return value;
}

async function restJson(pathname) {
  const response = await fetch(options.base.replace(/\/$/, '') + '/api/ops/observability/vision-workshop' + pathname, { headers: { 'x-admin-token': token, 'x-rdk-ops-action': 'observability' }, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`REST ${response.status}`);
  return response.json();
}

const requiredTools = ['vision_camera_capabilities', 'vision_auto_tune_plan', 'vision_auto_tune_evaluate', 'vision_auto_tune_preview', 'vision_auto_tune_review', 'vision_auto_tune_review_summary', 'vision_auto_tune_run'];
try {
  const listed = await rpc('tools/list', {});
  const names = new Set((listed.tools ?? []).map(entry => entry.name));
  const missing = requiredTools.filter(name => !names.has(name));
  record('tools/list contains auto-tune and capability tools', missing.length === 0, `${names.size} tools${missing.length ? '; missing ' + missing.join(', ') : ''}`);
} catch (error) {
  record('tools/list reachable', false, error.message);
}

let experimentId = options.experiment;
if (!experimentId) {
  try {
    const list = await tool('vision_experiment_list', { limit: 1 });
    experimentId = list.experiments?.[0]?.id;
    record('experiment selected', Boolean(experimentId), experimentId ?? 'no experiments available');
  } catch (error) {
    record('experiment listed', false, error.message);
  }
} else {
  record('experiment supplied', true, experimentId);
}

let firstFrameId;
let secondFrameId;
if (experimentId) {
  try {
    const capability = await tool('vision_camera_capabilities', { experimentId });
    const value = capability.capability ?? capability;
    record('camera capability manifest', value?.schema === 'rdk.camera-capability.v1' && Array.isArray(value.controls) && value.controls.length > 0, `tier ${value?.tier} / ${value?.controls?.length ?? 0} controls`);
  } catch (error) {
    record('camera capability manifest', false, error.message.slice(0, 300));
  }

  try {
    const plan = await tool('vision_auto_tune_plan', { experimentId, goal: options.goal });
    const value = plan.plan ?? plan;
    firstFrameId = value.frame?.id;
    record('offline auto-tune plan', value.schema === 'rdk.vision-auto-tune.v1' && value.offline === true && value.writesDevice === false && typeof value.score?.total === 'number',
      `score ${value.score?.total}; frame ${firstFrameId?.slice(0, 8)}; ${value.plan?.summary?.slice(0, 90) ?? ''}`);
  } catch (error) {
    record('offline auto-tune plan', false, error.message.slice(0, 300));
  }

  if (firstFrameId) {
    try {
      const preview = await tool('vision_auto_tune_preview', { experimentId, frameId: firstFrameId, goal: options.goal });
      const value = preview;
      const bytes = Buffer.from(value.preview?.contentBase64 ?? '', 'base64');
      const validPng = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && sha256(bytes) === value.preview?.sha256;
      record('offline preview render', value.simulated === true && value.writesDevice === false && validPng && value.prediction?.baseline?.score > 0,
        `png ${value.preview?.width}x${value.preview?.height} (${bytes.length} bytes); simulated score ${value.prediction?.baseline?.score} → ${value.prediction?.candidate?.score}`);
      if (validPng) {
        await mkdir(options.out, { recursive: true });
        await writeFile(path.join(options.out, 'preview.png'), bytes);
      }
    } catch (error) {
      record('offline preview render', false, error.message.slice(0, 300));
    }
  }

  try {
    // MCP projections omit per-frame controls; the native REST record preserves them.
    const experiment = await restJson('/experiments/' + encodeURIComponent(experimentId));
    const frames = (experiment.experiment?.cameraFrames ?? []).filter(frame => frame.mimeType === 'image/png' && frame.controls).map(frame => frame.id);
    if (frames.length >= 2) {
      firstFrameId ??= frames.at(-2);
      secondFrameId = frames.at(-1);
      const review = await tool('vision_auto_tune_review', { experimentId, beforeFrameId: firstFrameId, afterFrameId: secondFrameId });
      const value = review.review ?? review;
      const html = value.page?.content ?? '';
      const ok = value.blind === true && value.offline === true && html.includes('画质 A/B 盲评') && sha256(html) === value.page?.sha256
        && !html.includes(firstFrameId) && !html.includes(secondFrameId)
        && ['before', 'after'].every(label => Object.values(value.reveal ?? {}).includes(label));
      record('blind review page', ok, `${html.length} chars; reveal ${JSON.stringify({ A: value.reveal?.A, B: value.reveal?.B })}`);
      if (ok) {
        await mkdir(options.out, { recursive: true });
        await writeFile(path.join(options.out, 'review.html'), html);
        const afterSide = value.reveal.A === 'after' ? 'A' : 'B';
        const beforeSide = afterSide === 'A' ? 'B' : 'A';
        const votes = [{ preference: afterSide, confidence: 5 }, { preference: afterSide, confidence: 4 }, { preference: beforeSide, confidence: 4 }];
        const summarized = await tool('vision_auto_tune_review_summary', { experimentId, reveal: { A: value.reveal.A, B: value.reveal.B }, votes });
        const summary = summarized.summary ?? summarized;
        const summaryOk = summary?.schema === 'rdk.vision-review.summary.v1' && summary.totalVotes === 3 && summary.afterWins === 2 && summary.beforeWins === 1
          && summary.decisiveWinRate === 0.6667 && summary.offline === true && summary.writesDevice === false;
        record('blind review vote summary', summaryOk, `after ${summary?.afterWins}/${summary?.totalVotes}; decisive ${summary?.decisiveWinRate}; Wilson ${JSON.stringify(summary?.wilson95DecisiveWinRate)}`);
        if (summaryOk) await writeFile(path.join(options.out, 'review-summary.json'), JSON.stringify({ reveal: { A: value.reveal.A, B: value.reveal.B }, votes, summary }, null, 2));
      }
    } else {
      record('blind review page', true, `skipped: ${frames.length} archived PNG frame(s) with controls (needs 2)`);
    }
  } catch (error) {
    record('blind review page', false, error.message.slice(0, 300));
  }

  if (options.online) {
    try {
      const before = await tool('vision_camera_controls_get', { experimentId });
      const beforeControls = before.result?.controls ?? before.controls;
      const run = await tool('vision_auto_tune_run', { experimentId, goal: options.goal, maxRounds: Number(options.maxRounds) || 1 });
      const value = run.tune ?? run;
      const ok = value?.status === 'completed' && Array.isArray(value.rounds) && value.hardwareVerification === 'verified' && value.qualityVerification === 'unverified';
      record('online auto-tune run', ok, `kept ${value?.final?.kept}; gain ${value?.final?.scoreGain}; stop ${value?.stopReason}`);
      const after = await tool('vision_camera_controls_get', { experimentId });
      const afterControls = after.result?.controls ?? after.controls;
      const diff = Object.keys(beforeControls ?? {}).filter(key => JSON.stringify(beforeControls[key]?.value) !== JSON.stringify(afterControls?.[key]?.value));
      record('online run left camera readable', Boolean(afterControls), `changed controls: ${diff.join(', ') || 'none'}; restore manually if needed`);
    } catch (error) {
      record('online auto-tune run', false, error.message.slice(0, 400));
    }
  }
}

const failed = checks.filter(check => !check.ok);
await mkdir(options.out, { recursive: true });
await writeFile(path.join(options.out, 'summary.json'), JSON.stringify({ base: options.base, experimentId, goal: options.goal, online: options.online, checks, ok: failed.length === 0 }, null, 2));
console.log(`\n${failed.length ? 'FAILED' : 'PASSED'}: ${checks.length - failed.length}/${checks.length} checks · artifacts in ${options.out}`);
process.exit(failed.length ? 1 : 0);
