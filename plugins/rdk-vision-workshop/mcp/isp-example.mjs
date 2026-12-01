import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const sceneCatalog = JSON.parse(readFileSync(new URL('../web/isp-example/scenes.json', import.meta.url), 'utf8')).scenes;
const sceneMap = new Map(sceneCatalog.map(item => [item.id, item]));
export const ISP_EXAMPLE_SCENES = sceneCatalog.map(item => item.id);

function readImage(scene, name, label) {
  const rel = scene.id === 'chart'
    ? '../web/isp-example/' + name + '.' + scene.ext
    : '../web/isp-example/' + scene.id + '/' + name + '.' + scene.ext;
  const bytes = readFileSync(new URL(rel, import.meta.url));
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex'), label, mimeType: scene.mimeType };
}

export function ispExample(args = {}) {
  if (Object.keys(args).some(key => key !== 'gamma' && key !== 'scene')) throw new Error('invalid_arguments');
  const { gamma = 1, scene: sceneId = 'chart' } = args;
  if (typeof sceneId !== 'string' || !sceneMap.has(sceneId)) throw new Error('isp_example_scene_unknown');
  const scene = sceneMap.get(sceneId);
  const index = Math.round(gamma * 20);
  if (typeof gamma !== 'number' || !Number.isFinite(gamma) || index < 11 || index > 29 ||
      Math.abs(gamma - index / 20) > 1e-9) throw new Error('isp_example_gamma_out_of_range');
  const labelPrefix = scene.id === 'chart' ? '课堂合成测试卡' : scene.shortTitle;
  const baseline = readImage(scene, 'gamma-20', labelPrefix + ' · Gamma 1.00');
  const images = [baseline];
  const caption = 'Gamma 1.00 → ' + (index / 20).toFixed(2);
  const preview = index === 20 ? baseline : readImage(scene, 'compare-' + index, labelPrefix + ' · ' + caption);
  if (index !== 20) images.push(readImage(scene, 'gamma-' + index, labelPrefix + ' · Gamma ' + (index / 20).toFixed(2)));
  return {
    status: {
      source: scene.source,
      scene: scene.id,
      sceneTitle: scene.title,
      captureSummary: scene.captureSummary,
      parameter: 'gamma',
      baseline: 1,
      gamma: index / 20,
      range: { min: 0.55, max: 1.45, step: 0.05 },
      deviceUsed: false,
      observation: scene.observation,
      ...(scene.device ? { device: scene.device, date: scene.date, frameId: scene.frameId, sourceImageSha256: scene.sourceImageSha256, readbackHash: scene.readbackHash } : {}),
      availableScenes: sceneCatalog.map(item => ({ id: item.id, title: item.shortTitle, source: item.source, recommendedGamma: item.recommendedGamma })),
    },
    images,
    preview,
  };
}
