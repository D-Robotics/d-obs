// Practice rounds kept on disk for conversations that never open the workbench. It gives the
// chat the same inherit and undo semantics the workbench has, without a running station.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { normalizeColorShading } from '../web/isp-engine.mjs';

const SCHEMA = 'rdk.vision-practice-file.v1';
const MAX_HISTORY = 20;
const PARAM_BOUNDS = [
  ['exposureEv', [-2, 2]], ['shadows', [-100, 100]], ['highlights', [-100, 100]],
  ['gamma', [0.55, 1.45]], ['brightness', [-60, 60]], ['contrast', [0.5, 1.8]],
  ['saturation', [0, 2]], ['wbShift', [-50, 50]], ['wbTint', [-50, 50]], ['denoise', [0, 1]], ['sharpness', [0, 2]],
];

const empty = () => ({ schema: SCHEMA, seq: 0, history: [], customImage: null, regions: [], regionsSize: null });

const REGION_KINDS = ['neutral', 'snr', 'edge', 'chart'];
const pictureSize = size => Array.isArray(size) && size.length === 2 && size.every(value => Number.isFinite(value) && value > 0)
  ? [Math.round(size[0]), Math.round(size[1])]
  : null;

/** Regions marked on the picture, in that picture's pixels. Anything malformed is dropped, not trusted. */
export function normalizePracticeRegions(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const item of input.slice(0, 24)) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !REGION_KINDS.includes(item.kind)) continue;
    const { x, y, width, height } = item;
    if (![x, y, width, height].every(value => Number.isFinite(value) && value >= 0) || width < 8 || height < 8) continue;
    out.push({
      kind: item.kind,
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 40) : `${item.kind}-${out.filter(entry => entry.kind === item.kind).length + 1}`,
      x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height),
    });
  }
  return out;
}

// Undo returns to an earlier version of the same picture or scene; another one is not a version of it.
const targetOf = round => `${round.scene ?? 'custom'}|${round.hasCustomImage ? round.customImageLabel ?? '' : ''}`;
function undoableIndex(data) {
  const last = data.history.at(-1);
  if (!last) return -1;
  const target = targetOf(last);
  for (let index = data.history.length - 2; index >= 0; index -= 1) if (targetOf(data.history[index]) === target) return index;
  return -1;
}

// The record holds every picture of the conversation; a version number counts the current picture only.
function versionOf(data) {
  const last = data.history.at(-1);
  return last ? data.history.filter(round => targetOf(round) === targetOf(last)).length : 0;
}

async function load(file) {
  let data;
  try {
    data = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return empty();
  }
  return data?.schema === SCHEMA && Array.isArray(data.history) ? { ...empty(), ...data } : empty();
}

async function save(file, data) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(temporary, JSON.stringify(data), { mode: 0o600 });
  await rename(temporary, file);
}

function snapshot(data, includeImage = false) {
  return {
    // Tells the tool that these rounds come from disk, not from an open workbench.
    onDisk: true,
    state: data.history.at(-1) ?? null,
    historyCount: versionOf(data),
    canUndo: undoableIndex(data) >= 0,
    history: data.history.slice(-8).map(({ seq, at, source, mode, scene, gamma, goal, hasCustomImage, customImageLabel, params }) => ({
      seq, at, source, mode,
      ...(scene ? { scene } : {}),
      ...(gamma !== undefined ? { gamma } : {}),
      ...(goal ? { goal } : {}),
      ...(hasCustomImage ? { hasCustomImage, customImageLabel } : {}),
      ...(params ? { params } : {}),
    })),
    regions: data.regions ?? [],
    regionsSize: data.regionsSize ?? null,
    ...(includeImage && data.customImage ? {
      customImageBase64: data.customImage.base64,
      customImageMimeType: data.customImage.mimeType,
      customImageLabel: data.customImage.label,
    } : {}),
  };
}

export async function readFilePractice(directory, includeImage = false) {
  const data = await load(join(directory, 'chat-practice.json'));
  return data.history.length ? snapshot(data, includeImage) : null;
}

/** Records a chat round. The return value says it was recorded rather than synced to a workbench. */
export async function syncFilePractice(directory, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_practice_sync');
  const file = join(directory, 'chat-practice.json');
  const data = await load(file);
  if (input.pushHistory === false && data.history.length) {
    const last = data.history.at(-1);
    return { synced: false, recorded: true, practice: { ...last, historyCount: versionOf(data), canUndo: undoableIndex(data) >= 0 } };
  }
  const params = {};
  if (input.params && typeof input.params === 'object' && !Array.isArray(input.params)) {
    for (const [key, bounds] of PARAM_BOUNDS) {
      const value = input.params[key];
      if (typeof value === 'number' && Number.isFinite(value)) params[key] = Math.min(bounds[1], Math.max(bounds[0], value));
    }
  }
  let customImage = data.customImage;
  if (typeof input.customImageBase64 === 'string' && input.customImageBase64.length > 0) {
    if (input.customImageBase64.length > 8 * 1024 * 1024) throw new Error('practice_image_too_large');
    customImage = {
      base64: input.customImageBase64,
      mimeType: input.customImageMimeType === 'image/png' ? 'image/png' : 'image/jpeg',
      label: typeof input.customImageLabel === 'string' ? input.customImageLabel.slice(0, 120) : '本地图片',
    };
  } else if (typeof input.scene === 'string' && input.scene !== 'custom') {
    customImage = null;
  }
  const scene = typeof input.scene === 'string' && /^[a-z0-9_-]{1,40}$/.test(input.scene) ? input.scene : undefined;
  const gamma = typeof input.gamma === 'number' && Number.isFinite(input.gamma) ? Math.min(1.45, Math.max(0.55, input.gamma)) : undefined;
  const goal = typeof input.goal === 'string' ? input.goal.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 180) : undefined;
  data.seq += 1;
  const next = {
    seq: data.seq,
    mode: input.mode === 'gamma' ? 'gamma' : 'lab',
    source: input.source === 'ui' ? 'ui' : 'chat',
    at: new Date().toISOString(),
    ...(scene ? { scene } : {}),
    ...(gamma !== undefined ? { gamma } : {}),
    ...(Object.keys(params).length ? { params } : {}),
    ...(goal ? { goal } : {}),
    ...(normalizeColorShading(input.shading) ? { shading: normalizeColorShading(input.shading) } : {}),
    ...(customImage ? { hasCustomImage: true, customImageLabel: customImage.label } : {}),
  };
  // Regions belong to one picture: they follow an explicit list, and a new picture drops them.
  if (Array.isArray(input.regions)) {
    data.regions = normalizePracticeRegions(input.regions);
    data.regionsSize = pictureSize(input.regionsSize);
  } else if (data.history.length && targetOf(data.history.at(-1)) !== targetOf(next)) {
    data.regions = [];
    data.regionsSize = null;
  }
  data.history.push(next);
  while (data.history.length > MAX_HISTORY) data.history.shift();
  data.customImage = customImage;
  const practice = { ...next, historyCount: versionOf(data), canUndo: undoableIndex(data) >= 0 };
  await save(file, data);
  return { synced: false, recorded: true, practice };
}

/** The last round as a sync payload, for a workbench that opens after rounds were kept on disk. */
export function practicePayloadFrom(snapshot) {
  const state = snapshot?.state;
  if (!state) return null;
  return {
    mode: state.mode,
    source: 'chat',
    scene: state.scene,
    gamma: state.gamma,
    params: state.params,
    goal: state.goal,
    ...(snapshot.customImageBase64 ? {
      customImageBase64: snapshot.customImageBase64,
      customImageMimeType: snapshot.customImageMimeType,
      customImageLabel: snapshot.customImageLabel,
    } : {}),
    ...(snapshot.regions?.length ? { regions: snapshot.regions, regionsSize: snapshot.regionsSize } : {}),
  };
}

export async function undoFilePractice(directory) {
  const file = join(directory, 'chat-practice.json');
  const data = await load(file);
  const index = undoableIndex(data);
  if (index < 0) throw new Error('practice_undo_unavailable');
  const current = data.history.at(-1);
  data.history.length = index + 1;
  if (targetOf(data.history.at(-1)) !== targetOf(current)) {
    data.regions = [];
    data.regionsSize = null;
  }
  data.seq += 1;
  const restored = {
    ...data.history.at(-1),
    seq: data.seq,
    source: 'undo',
    at: new Date().toISOString(),
    historyCount: versionOf(data),
    canUndo: undoableIndex(data) >= 0,
  };
  await save(file, data);
  return { ok: true, practice: restored };
}
