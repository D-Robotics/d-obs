import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { encodePng } from './isp-codec.mjs';
import { workbenchSession } from './workbench-session.mjs';

const entry = fileURLToPath(new URL('./server.mjs', import.meta.url));
const scopeOf = root => createHash('sha256').update(fileURLToPath(new URL('./workbench-session.mjs', import.meta.url)) + '|persistent-workbench').digest('hex').slice(0, 32);

async function call(root, args) {
  const child = promisify(execFile)(process.execPath, [entry], { env: { ...process.env, RDK_VISION_COURSE_SESSION_DIR: root, RDK_VISION_COURSE_STUDIO_MEDIA_DIR: '' } });
  child.child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'vision_course_isp_example', arguments: args } }) + '\n');
  const { result } = JSON.parse((await child).stdout);
  return { isError: result.isError, receipt: JSON.parse(result.content[0].text) };
}

test('chat rounds are kept on disk when no workbench is open: inherit, undo and nothing else', async t => {
  const root = await mkdtemp(join(tmpdir(), 'practice-file-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const session = workbenchSession(root);
  // Nothing to read or undo before the first round, and the Gamma chart example stays stateless.
  assert.equal(await session.readPractice(), null);
  assert.deepEqual(await session.undoPractice(), { ok: false, error: 'workbench_not_running' });
  assert.deepEqual(await session.syncPractice({ mode: 'gamma', source: 'chat', scene: 'chart', gamma: 0.8 }), { synced: false });
  assert.deepEqual(await session.syncPractice({ mode: 'lab', source: 'ui', scene: 'chart', params: { gamma: 0.9 } }), { synced: false });
  assert.deepEqual(await readdir(root), []);

  const first = await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'lowlight', goal: '提亮暗部', params: { exposureEv: 0.4, contrast: 1.2, sharpness: 99 } });
  assert.deepEqual([first.synced, first.recorded], [false, true]);
  assert.deepEqual(first.practice.params, { exposureEv: 0.4, contrast: 1.2, sharpness: 2 });
  const read = await session.readPractice();
  assert.equal(read.historyCount, 1);
  assert.equal(read.canUndo, false);
  assert.equal(read.state.scene, 'lowlight');
  assert.equal(read.state.goal, '提亮暗部');
  assert.deepEqual(read.state.params, first.practice.params);
  assert.deepEqual(await session.undoPractice(), { ok: false, error: 'practice_undo_unavailable' });

  await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'lowlight', params: { exposureEv: 0.6, contrast: 1.2, sharpness: 2 } });
  assert.equal((await session.readPractice()).canUndo, true);
  const undone = await session.undoPractice();
  assert.equal(undone.ok, true);
  assert.equal(undone.practice.source, 'undo');
  assert.deepEqual(undone.practice.params, { exposureEv: 0.4, contrast: 1.2, sharpness: 2 });
  assert.equal((await session.readPractice(true)).historyCount, 1);

  // Regions marked on a picture travel with its rounds; a malformed entry is dropped, a new picture clears them.
  await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'custom', params: { contrast: 1.2 }, customImageBase64: 'AAAA', customImageMimeType: 'image/png', customImageLabel: '本地图片 · a.png',
    regions: [{ kind: 'neutral', id: '纸', x: 40, y: 40.4, width: 200, height: 120 }, { kind: 'chart', id: '色卡', x: 300, y: 40, width: 240, height: 160 }, { kind: 'nope', x: 0, y: 0, width: 10, height: 10 }, { kind: 'snr', x: -1, y: 0, width: 10, height: 10 }], regionsSize: [600, 200.6] });
  assert.deepEqual([await session.readPractice()].map(snapshot => [snapshot.regions, snapshot.regionsSize]),
    [[[{ kind: 'neutral', id: '纸', x: 40, y: 40, width: 200, height: 120 }, { kind: 'chart', id: '色卡', x: 300, y: 40, width: 240, height: 160 }], [600, 201]]]);
  await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'custom', params: { contrast: 1.3 } });
  assert.equal((await session.readPractice()).regions.length, 2);
  await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'lowlight', params: { contrast: 1.1 } });
  assert.deepEqual([await session.readPractice()].map(snapshot => snapshot.regions), [[]]);

  // The spatial colour correction belongs to the version: a round without it clears it, undo brings it back.
  const shading = { patches: [{ u: -0.3, v: 0.2, logR: 0.11, logB: -0.07 }, { u: 0.3, v: -0.2, logR: -0.09, logB: 0.12 }] };
  await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'custom', params: { wbShift: 12 }, customImageBase64: 'AAAA', customImageMimeType: 'image/png', customImageLabel: '本地图片 · a.png', shading });
  assert.deepEqual((await session.readPractice()).state.shading.patches, shading.patches);
  await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'custom', params: { wbShift: 14 } });
  assert.equal((await session.readPractice()).state.shading, undefined);
  await session.undoPractice();
  assert.deepEqual((await session.readPractice()).state.shading.patches, shading.patches);
  // Malformed corrections are dropped rather than trusted.
  await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'custom', params: { wbShift: 15 }, shading: { patches: [{ u: 9, v: 0, logR: 0.1, logB: 0 }] } });
  assert.equal((await session.readPractice()).state.shading, undefined);

  // The chat image travels with the rounds until a built-in scene replaces it.
  await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'custom', params: { wbShift: 17 }, customImageBase64: 'AAAA', customImageMimeType: 'image/png', customImageLabel: '本地图片 · a.png' });
  const withImage = await session.readPractice(true);
  assert.equal(withImage.state.hasCustomImage, true);
  assert.equal(withImage.state.customImageLabel, '本地图片 · a.png');
  assert.equal(withImage.customImageBase64, 'AAAA');
  assert.equal(withImage.customImageMimeType, 'image/png');
  assert.equal((await session.readPractice()).customImageBase64, undefined);
  await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'hazy', params: { contrast: 1.3 } });
  assert.equal((await session.readPractice(true)).customImageBase64, undefined);

  // The record holds the user's picture, so it is one private file and nothing more.
  const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter(item => item.isFile());
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'chat-practice.json');
  assert.equal((await stat(join(files[0].parentPath, files[0].name))).mode & 0o777, 0o600);

  // A history longer than twenty rounds forgets the oldest ones.
  for (let round = 0; round < 25; round += 1) await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'hazy', params: { contrast: 1.3 } });
  assert.equal((await session.readPractice()).historyCount, 20);
});

test('the version number counts the rounds of the current picture, not of every picture in the record', async t => {
  const root = await mkdtemp(join(tmpdir(), 'practice-versions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const session = workbenchSession(root);
  const picture = (label, params) => session.syncPractice({ mode: 'lab', source: 'chat', scene: 'custom', params, customImageBase64: 'AAAA', customImageMimeType: 'image/png', customImageLabel: label });
  // Three conversations on three pictures share one record; each picture keeps its own count.
  assert.equal((await picture('本地图片 · a.png', { contrast: 1.1 })).practice.historyCount, 1);
  assert.equal((await picture('本地图片 · b.png', { sharpness: 0.5 })).practice.historyCount, 1);
  assert.equal((await picture('本地图片 · a.png', { contrast: 1.2 })).practice.historyCount, 2);
  const scene = await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'hazy', params: { contrast: 1.3 } });
  assert.deepEqual([scene.practice.historyCount, scene.practice.canUndo], [1, false]);
  assert.equal((await session.readPractice()).historyCount, 1);
  const third = await picture('本地图片 · a.png', { contrast: 1.3 });
  assert.deepEqual([third.practice.historyCount, third.practice.canUndo], [3, true]);
  // Undo still returns to the earlier version of the same picture.
  const undone = await session.undoPractice();
  assert.deepEqual([undone.practice.params.contrast, undone.practice.historyCount, undone.practice.canUndo], [1.2, 2, true]);
});

test('a conversation without the workbench inherits and undoes across server processes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'practice-chat-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const round1 = (await call(root, { scene: 'hazy', exposureEv: -0.3, contrast: 1.25, goal: '去灰' })).receipt;
  assert.equal(round1.workbenchSynced, false);
  assert.equal(round1.practiceRecorded, true);
  assert.equal(round1.canUndo, false);

  // The round the assistant tried in Studio: an increment that must keep the earlier correction.
  const round2 = (await call(root, { scene: 'hazy', inheritCurrent: true, sharpness: 0.9 })).receipt;
  assert.equal(round2.inheritedPreviousParams, true);
  assert.equal(round2.parameters.exposureEv, -0.3);
  assert.equal(round2.parameters.contrast, 1.25);
  assert.equal(round2.parameters.sharpness, 0.9);
  assert.equal(round2.historyCount, 2);
  assert.equal(round2.canUndo, true);

  const inspect = (await call(root, { scene: 'hazy', action: 'inspect' })).receipt;
  assert.equal(inspect.workbenchOpen, false);
  assert.equal(inspect.practiceRecorded, true);
  assert.equal(inspect.currentParameters.sharpness, 0.9);

  // A round that leaves the parameters alone is not a version of its own.
  const measured = (await call(root, { scene: 'hazy', inheritCurrent: true, measure: { tone: true } })).receipt;
  assert.equal(measured.historyCount, 2);
  const viewed = (await call(root, { scene: 'hazy', inheritCurrent: true, view: 'tuned' })).receipt;
  assert.equal(viewed.historyCount, 2);
  // Measuring is a dry run: numbers and a comparison against the original, nothing applied or recorded.
  const dry = (await call(root, { scene: 'hazy', action: 'measure', inheritCurrent: true, measure: { tone: true } })).receipt;
  assert.deepEqual([dry.mode, dry.applied, dry.inheritedPreviousParams, dry.parameters.sharpness, dry.workbenchSynced, dry.historyCount, dry.practiceRecorded],
    ['measure', false, true, 0.9, false, undefined, undefined]);
  assert.notEqual(dry.objective.items[0].delta.meanLuma, 0);
  const trial = (await call(root, { scene: 'hazy', action: 'measure', inheritCurrent: true, wbShift: 20, measure: { tone: true } })).receipt;
  assert.deepEqual([trial.mode, trial.applied, trial.parameters.wbShift, trial.parameters.sharpness], ['measure', false, 20, 0.9]);
  const after = (await call(root, { scene: 'hazy', action: 'inspect' })).receipt;
  assert.deepEqual([after.historyCount, after.currentParameters.wbShift, after.currentParameters.sharpness], [2, 0, 0.9]);
  assert.equal((await call(root, { scene: 'hazy', action: 'measure' })).isError, true);
  const undone = (await call(root, { scene: 'hazy', action: 'undo' })).receipt;
  assert.deepEqual([undone.mode, undone.ok, undone.restored.params.sharpness], ['undo', true, 0]);
  assert.equal((await call(root, { scene: 'hazy', action: 'undo' })).isError, true);

  // An explicit request to inherit with nothing to inherit is refused instead of silently reset.
  const refused = await call(root, { scene: 'warm_wb', inheritCurrent: true, sharpness: 0.9 });
  assert.equal(refused.isError, true);
  assert.equal(refused.receipt.error, 'nothing_to_inherit');
  assert.match(refused.receipt.hint, /去掉 inheritCurrent/);
  const relative = await call(root, { scene: 'warm_wb', inheritCurrent: true, goal: '再冷一点' });
  assert.equal(relative.receipt.error, 'nothing_to_inherit');
  // With action:"auto" the first call on a target solves, as before.
  const firstAuto = (await call(root, { scene: 'warm_wb', inheritCurrent: true, action: 'auto', goal: '把偏黄桌面还原到中性白' })).receipt;
  assert.equal(firstAuto.inheritedPreviousParams, false);
  assert.ok(firstAuto.autoSolver);
  // Undo stays within one picture or scene: the first round of a new one has nothing to go back to.
  assert.equal(firstAuto.canUndo, false);
  assert.equal((await call(root, { scene: 'warm_wb', action: 'undo' })).isError, true);
  const warm2 = (await call(root, { scene: 'warm_wb', inheritCurrent: true, contrast: 1.2 })).receipt;
  assert.equal(warm2.canUndo, true);
  const warmUndone = (await call(root, { scene: 'warm_wb', action: 'undo' })).receipt;
  assert.deepEqual([warmUndone.restored.scene, warmUndone.restored.params.wbShift, warmUndone.restored.canUndo], ['warm_wb', firstAuto.parameters.wbShift, false]);

  // A local picture is found again by name, so the next round can build on it.
  const picture = join(root, 'paper.png');
  const rgb = new Uint8Array(120 * 90 * 3);
  for (let i = 0; i < 120 * 90; i += 1) { rgb[i * 3] = 150; rgb[i * 3 + 1] = 152; rgb[i * 3 + 2] = 170; }
  await writeFile(picture, encodePng(120, 90, rgb));
  const local1 = (await call(root, { imagePath: picture, wbShift: 17, goal: '纸面偏蓝' })).receipt;
  assert.equal(local1.practiceRecorded, true);
  const local2 = (await call(root, { imagePath: picture, inheritCurrent: true, sharpness: 0.5 })).receipt;
  assert.equal(local2.inheritedPreviousParams, true);
  assert.equal(local2.parameters.wbShift, 17);
});

test('rounds synced to an open workbench are mirrored, so they outlive it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'practice-mirror-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const session = workbenchSession(root);
  const url = new URL(await session.open());
  t.after(async () => {
    const stopped = await fetch(new URL('/session/retire', url), {
      method: 'POST', headers: { 'X-Workshop-Session': url.hash.slice(1), 'Content-Type': 'application/json' }, body: '{}',
    }).catch(() => null);
    assert.ok(!stopped || stopped.status === 200 || stopped.status === 404, `retire ${stopped?.status}`);
  });
  const synced = await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'lowlight', params: { exposureEv: 0.5 } });
  assert.equal(synced.synced, true);
  // While the workbench runs it stays the source of truth.
  const live = await session.readPractice();
  assert.equal(live.onDisk, undefined);
  assert.equal(live.state.params.exposureEv, 0.5);
  const retired = await fetch(new URL('/session/retire', url), {
    method: 'POST', headers: { 'X-Workshop-Session': url.hash.slice(1), 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(retired.status, 200);
  let fromDisk = null;
  for (let attempt = 0; attempt < 40 && !fromDisk; attempt += 1) {
    const read = await session.readPractice();
    if (read?.onDisk) fromDisk = read;
    else await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.equal(fromDisk?.state?.params?.exposureEv, 0.5, 'the round must still be there once the workbench is gone');
  const next = await session.syncPractice({ mode: 'lab', source: 'chat', scene: 'lowlight', params: { exposureEv: 0.7 } });
  assert.equal(next.recorded, true);
  assert.deepEqual(await session.undoPractice().then(result => [result.ok, result.practice.params.exposureEv]), [true, 0.5]);
});

test('regions marked in the workbench outlive it without a chat round', async t => {
  const root = await mkdtemp(join(tmpdir(), 'practice-regions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const session = workbenchSession(root);
  const url = new URL(await session.open());
  const retire = () => fetch(new URL('/session/retire', url), { method: 'POST', headers: { 'X-Workshop-Session': url.hash.slice(1), 'Content-Type': 'application/json' }, body: '{}' });
  t.after(() => retire().catch(() => null));
  // Importing a picture and marking a region on it are the two workbench actions that reach the
  // disk record; a slider drag does not.
  const rgb = new Uint8Array(600 * 200 * 3);
  for (let i = 0; i < 600 * 200; i += 1) { rgb[i * 3] = 150; rgb[i * 3 + 1] = 158; rgb[i * 3 + 2] = 196; }
  const imported = await session.syncPractice({ mode: 'lab', source: 'ui', scene: 'custom', params: { sharpness: 0.5 },
    customImageBase64: Buffer.from(encodePng(600, 200, rgb)).toString('base64'), customImageMimeType: 'image/png', customImageLabel: '本地图片 · a.png' });
  assert.equal(imported.synced, true);
  const marked = await session.syncPractice({ mode: 'lab', source: 'ui', scene: 'custom', params: { sharpness: 0.5 },
    regions: [{ kind: 'neutral', id: '纸', x: 40, y: 40, width: 200, height: 120 }], regionsSize: [600, 200] });
  assert.equal(marked.synced, true);
  await session.syncPractice({ mode: 'lab', source: 'ui', scene: 'custom', params: { sharpness: 0.9 } });
  const onDiskNow = JSON.parse(await readFile(join(root, scopeOf(root), 'chat-practice.json'), 'utf8'));
  assert.deepEqual([onDiskNow.history.length, onDiskNow.history.map(round => round.source), onDiskNow.history.at(-1).params.sharpness, onDiskNow.regions.length], [2, ['ui', 'ui'], 0.5, 1]);
  // Once the workbench is gone the marked picture is still there for the chat.
  assert.equal((await retire()).status, 200);
  let fromDisk = null;
  for (let attempt = 0; attempt < 40 && !fromDisk; attempt += 1) {
    const read = await session.readPractice(true);
    if (read?.onDisk) fromDisk = read;
    else await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.deepEqual([fromDisk?.state?.hasCustomImage, fromDisk?.regions?.map(region => [region.kind, region.id, region.x]), fromDisk?.regionsSize],
    [true, [['neutral', '纸', 40]], [600, 200]]);
  const measuredCall = await call(root, { useWorkbenchImage: true, action: 'measure', measure: 'workbench' });
  const measured = measuredCall.receipt;
  assert.equal(measuredCall.isError, false, JSON.stringify(measured));
  assert.deepEqual([measured.mode, measured.objective.coordinates, measured.objective.items[0].id], ['measure', 'workbench', '纸']);
});

test('a workbench opened after chat-only rounds starts from the last round on disk', async t => {
  const root = await mkdtemp(join(tmpdir(), 'practice-seed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const session = workbenchSession(root);
  const picture = join(root, 'paper.png');
  const rgb = new Uint8Array(120 * 90 * 3);
  for (let i = 0; i < 120 * 90; i += 1) { rgb[i * 3] = 150; rgb[i * 3 + 1] = 152; rgb[i * 3 + 2] = 170; }
  await writeFile(picture, encodePng(120, 90, rgb));
  const recorded = (await call(root, { imagePath: picture, wbShift: 17, goal: '纸面偏蓝' })).receipt;
  assert.equal(recorded.practiceRecorded, true);
  const url = new URL(await session.open());
  t.after(async () => {
    await fetch(new URL('/session/retire', url), {
      method: 'POST', headers: { 'X-Workshop-Session': url.hash.slice(1), 'Content-Type': 'application/json' }, body: '{}',
    }).catch(() => null);
  });
  // Opening the workbench is enough: the page can show the round before any tuning call reads it.
  const shown = await (await fetch(new URL('/practice/state', url), { headers: { 'X-Workshop-Session': url.hash.slice(1) } })).json();
  assert.deepEqual([shown.state?.params?.wbShift, shown.state?.hasCustomImage, shown.historyCount], [17, true, 1]);
  // The first read carries the round over, picture included, and the workbench is the source from then on.
  const seeded = await session.readPractice(true);
  assert.equal(seeded.onDisk, undefined);
  assert.equal(seeded.state.params.wbShift, 17);
  assert.equal(seeded.state.hasCustomImage, true);
  assert.match(seeded.customImageBase64, /^[A-Za-z0-9+/=]+$/);
  assert.equal(seeded.historyCount, 1);
  const next = (await call(root, { imagePath: picture, inheritCurrent: true, sharpness: 0.5 })).receipt;
  assert.deepEqual([next.workbenchSynced, next.inheritedPreviousParams, next.parameters.wbShift, next.parameters.sharpness], [true, true, 17, 0.5]);
});
