// Objective measurement of a real camera's before and after frames, with the same engine as the
// offline path, so a hardware change and a simulated change are judged by one yardstick.
import {
  DEFAULT_ACCEPTANCE,
  compareMeasurements,
  detectMeasureRegressions,
  judgeMeasurements,
  normalizeAcceptance,
  normalizeMeasureSpec,
  scaleMeasureSpec,
  summarizeAcceptance,
} from '../web/iq-metrics.mjs';
import { decodeImageAuto, resizeRgb } from './isp-codec.mjs';

// Percentiles and clipping do not need every pixel of a large frame.
const TONE_WIDTH = 960;
const REGION_KINDS = ['neutral', 'snr', 'edge', 'chart'];

const crop = (decoded, roi) => {
  const x = Math.max(0, Math.min(decoded.width - 8, Math.round(roi.x)));
  const y = Math.max(0, Math.min(decoded.height - 8, Math.round(roi.y)));
  const width = Math.max(8, Math.min(decoded.width - x, Math.round(roi.width)));
  const height = Math.max(8, Math.min(decoded.height - y, Math.round(roi.height)));
  const data = new Uint8Array(width * height * 3);
  for (let row = 0; row < height; row += 1) {
    const start = ((y + row) * decoded.width + x) * 3;
    data.set(decoded.data.subarray(start, start + width * 3), row * width * 3);
  }
  return { width, height, data };
};

/**
 * Regions are given in frame pixels. Colour, noise and sharpness are measured on the region at the
 * frame's own resolution (downscaling would hide noise and soften edges); tone is measured on a
 * reduced copy of the whole frame.
 */
export function compareCapturedFrames(beforeBytes, afterBytes, measure, thresholds) {
  const spec = normalizeMeasureSpec(measure);
  const before = decodeImageAuto(beforeBytes);
  const after = decodeImageAuto(afterBytes);
  if (before.width !== after.width || before.height !== after.height) throw new Error('camera_frames_size_mismatch');
  const size = { width: before.width, height: before.height };
  const items = [];
  if (spec.tone?.length) {
    const smallBefore = resizeRgb(before.data, before.width, before.height, TONE_WIDTH);
    const smallAfter = resizeRgb(after.data, after.width, after.height, TONE_WIDTH);
    const scaled = scaleMeasureSpec({ tone: spec.tone }, smallBefore.width / before.width, smallBefore.height / before.height);
    const measured = compareMeasurements(smallBefore, smallAfter, scaled, { source: size });
    measured.items.forEach((item, index) => {
      const region = spec.tone[index].roi;
      items.push(region ? { ...item, roi: region } : item);
    });
  }
  // Colour, noise and sharpness read only their own region, so the region is measured as cut out.
  for (const kind of REGION_KINDS) {
    for (const { id, roi } of spec[kind] ?? []) {
      const region = roi ?? { x: 0, y: 0, width: before.width, height: before.height };
      const measured = compareMeasurements(crop(before, region), crop(after, region), { [kind]: [{ id }] }, { source: size });
      items.push(...measured.items.map(item => (item.ok ? { ...item, roi: region } : item)));
    }
  }
  const rows = judgeMeasurements(items, thresholds);
  return {
    basis: '未校准的 8 位 sRGB（板端渲染图）；色差、信噪比、锐度按区域在原始分辨率测量，曝光分布在缩放图上统计',
    coordinates: 'frame',
    frameSize: [before.width, before.height],
    items,
    regressions: detectMeasureRegressions(items),
    acceptance: {
      thresholds: { ...DEFAULT_ACCEPTANCE, ...normalizeAcceptance(thresholds) },
      rows,
      ...summarizeAcceptance(rows),
    },
  };
}

/** Anything that is not a region list in frame pixels is refused before a camera is touched. */
export function validDeviceMeasure(measure) {
  if (measure === undefined) return true;
  if (!measure || typeof measure !== 'object' || Array.isArray(measure)) return false;
  try {
    normalizeMeasureSpec(measure);
    return true;
  } catch {
    return false;
  }
}

export function validDeviceThresholds(thresholds) {
  if (thresholds === undefined) return true;
  try {
    normalizeAcceptance(thresholds);
    return true;
  } catch {
    return false;
  }
}
