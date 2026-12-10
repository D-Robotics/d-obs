#!/usr/bin/env node
/**
 * Objective image-quality report for one frame.
 *
 *   node tools/vision-iq-report.mjs <image> [options]
 *     --chart "x,y x,y x,y x,y" [--cols 6 --rows 4]   outer corners of the patch grid (TL TR BR BL)
 *     --neutral "id:x,y,w,h"                          a gray card or white patch (repeatable)
 *     --snr "id:x,y,w,h"                              a flat region (repeatable)
 *     --edge "id:x,y,w,h"  |  --edge auto             a slanted edge (repeatable; auto scans for candidates)
 *     --zones 3|5                                      uniformity grid, for a uniformly lit flat target
 *     --tone "id:x,y,w,h"  |  --tone full             tone distribution (repeatable)
 *     --json <path>                                    also write the full report as JSON
 *
 * Reads baseline JPEG and PNG only. Every number is relative to the 8-bit sRGB input: no black
 * level, opto-electronic conversion function or sensor metadata is applied.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import { decodeImageAuto } from '../plugins/rdk-vision-workshop/mcp/isp-codec.mjs';
import { isFlatReference, measureEdge, measureImageQuality } from '../plugins/rdk-vision-workshop/web/iq-metrics.mjs';

const USAGE = `用法: node tools/vision-iq-report.mjs <图片> [--chart "x,y x,y x,y x,y"] [--cols 6 --rows 4]
       [--neutral "名称:x,y,宽,高"] [--snr "名称:x,y,宽,高"] [--edge "名称:x,y,宽,高" | auto]
       [--zones 3|5] [--tone "名称:x,y,宽,高" | full] [--json 输出.json]`;

function parse(argv) {
  const [image, ...rest] = argv;
  if (!image || image === '-h' || image === '--help') {
    console.log(USAGE);
    process.exit(image ? 0 : 1);
  }
  const options = { neutral: [], snr: [], edge: [], tone: [], cols: 6, rows: 4, autoEdge: false };
  const regions = (list, raw) => {
    for (const item of raw.split(';').map(part => part.trim()).filter(Boolean)) {
      const [id, coords] = item.split(':');
      const [x, y, width, height] = (coords ?? '').split(',').map(Number);
      if (!id || ![x, y, width, height].every(Number.isFinite)) throw new Error(`区域写法应为 名称:x,y,宽,高，收到：${item}`);
      list.push({ id, roi: { x, y, width, height } });
    }
  };
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i];
    const value = () => {
      if (rest[i + 1] === undefined) throw new Error(`${flag} 缺少取值`);
      i += 1;
      return rest[i];
    };
    if (flag === '--chart') {
      const numbers = value().split(/[\s,]+/).map(Number);
      if (numbers.length !== 8 || !numbers.every(Number.isFinite)) throw new Error('--chart 需要四角坐标 "x,y x,y x,y x,y"');
      options.chart = { corners: [0, 1, 2, 3].map(index => [numbers[index * 2], numbers[index * 2 + 1]]) };
    } else if (flag === '--cols') options.cols = Number(value());
    else if (flag === '--rows') options.rows = Number(value());
    else if (flag === '--neutral') regions(options.neutral, value());
    else if (flag === '--snr') regions(options.snr, value());
    else if (flag === '--tone') {
      const raw = value();
      if (raw === 'full') options.tone.push({ id: 'full' });
      else regions(options.tone, raw);
    } else if (flag === '--edge') {
      const raw = value();
      if (raw === 'auto') options.autoEdge = true;
      else regions(options.edge, raw);
    } else if (flag === '--zones') options.zones = Number(value());
    else if (flag === '--json') options.json = value();
    else throw new Error(`未知参数：${flag}\n${USAGE}`);
  }
  return { image, options };
}

/** Scan the frame for windows that contain a usable slanted edge, strongest contrast first. */
function findEdges(frame, { window = 192, limit = 5 } = {}) {
  const found = [];
  for (let y = 0; y + window <= frame.height; y += Math.floor(window / 2)) {
    for (let x = 0; x + window <= frame.width; x += Math.floor(window / 2)) {
      const roi = { x, y, width: window, height: window };
      let result;
      try {
        result = measureEdge(frame, { roi });
      } catch {
        continue;
      }
      if (result.ok) found.push({ id: `auto-${found.length + 1}`, roi, contrast: result.edgeContrast, usable: result.confidence === 'usable' });
    }
  }
  return found
    .sort((a, b) => Number(b.usable) - Number(a.usable) || b.contrast - a.contrast)
    .slice(0, limit)
    .map(({ id, roi }) => ({ id, roi }));
}

const pad = (text, width) => String(text).padEnd(width);
const flat = item => (isFlatReference(item) ? '' : `  非平坦区域（强边缘像素占 ${item.texturePct}%），仅供参考`);
const pct = value => (value === null ? '—' : `${(100 * value).toFixed(1)}%`);

function print(report) {
  const out = [];
  out.push(`图像: ${report.file}  ${report.dimensions[0]}×${report.dimensions[1]}  ${report.format}`);
  out.push(`口径: ${report.basis}`);
  if (report.colorAccuracy) {
    const chart = report.colorAccuracy;
    if (!chart.ok) out.push(`[色差] 失败: ${chart.reason}`);
    else {
      out.push(`[色差] ${chart.chart.cols}×${chart.chart.rows} 色卡，以左上为第 1 块、逐行排列`);
      out.push(`  全部 ${chart.all.patches} 块:  ΔE2000 均值 ${chart.all.meanDeltaE2000} / 最大 ${chart.all.maxDeltaE2000}   ΔE76 均值 ${chart.all.meanDeltaE76} / 最大 ${chart.all.maxDeltaE76}`);
      out.push(`  有彩 ${chart.color.patches} 块:  ΔE2000 均值 ${chart.color.meanDeltaE2000} / 最大 ${chart.color.maxDeltaE2000}`);
      out.push(`  中性 ${chart.neutral.patches} 块:  ΔE2000 均值 ${chart.neutral.meanDeltaE2000} / 最大 ${chart.neutral.maxDeltaE2000}   平均 a* ${chart.neutralCast.meanA}  b* ${chart.neutralCast.meanB}`);
      for (const patch of chart.patches) {
        out.push(`    ${pad(patch.index + 1, 3)}${pad(patch.name, 14)} 测得 sRGB ${pad(patch.meanSrgb.join(','), 14)} ΔE2000 ${patch.deltaE2000}   ΔE76 ${patch.deltaE76}`);
      }
    }
  }
  for (const item of report.neutral) {
    out.push(item.ok
      ? `[中性灰] ${pad(item.id, 12)} 区域 ${item.roi.x},${item.roi.y} ${item.roi.width}×${item.roi.height}  sRGB ${item.meanSrgb.join(',')}  a* ${item.lab.a}  b* ${item.lab.b}  偏色 ΔE2000 ${item.castDeltaE2000}  R/G ${item.rgRatio}  B/G ${item.bgRatio}${flat(item)}`
      : `[中性灰] ${item.id} 失败: ${item.reason}`);
  }
  for (const item of report.snr) {
    out.push(item.ok
      ? `[信噪比] ${pad(item.id, 12)} 区域 ${item.roi.x},${item.roi.y} ${item.roi.width}×${item.roi.height}  SNR R ${item.r.snrDb}  G ${item.g.snrDb}  B ${item.b.snrDb}  Y ${item.y.snrDb} dB   σ ${item.y.sigma8Bit} 码值${flat(item)}`
      : `[信噪比] ${item.id} 失败: ${item.reason}`);
  }
  for (const item of report.edge) {
    out.push(item.ok
      ? `[锐度]   ${pad(item.id, 12)} 区域 ${item.roi.x},${item.roi.y} ${item.roi.width}×${item.roi.height}  MTF50 ${item.cyclesPerPixel} 周期/像素 (${pct(item.nyquistFraction)} Nyquist)  10–90 上升 ${item.rise10to90Px} px  边缘角 ${item.edgeAngleDeg}°  对比度 ${item.edgeContrast}  ${item.confidence === 'usable' ? '可用' : `弱边缘(${item.weakReasons.join(',')})，不可作为锐度结论`}`
      : `[锐度]   ${item.id} 失败: ${item.reason}`);
  }
  if (report.uniformity) {
    const uniformity = report.uniformity;
    if (!uniformity.ok) out.push(`[均匀度] 失败: ${uniformity.reason}`);
    else {
      out.push(`[均匀度] ${uniformity.zones}×${uniformity.zones} 分区，中心 sRGB ${uniformity.centerSrgb.join(',')}；亮度以中心为 100%`);
      out.push(`  四角均值 ${uniformity.cornerMeanRatioPercent}%  四角最低 ${uniformity.cornerMinRatioPercent}%  边缘均值 ${uniformity.edgeMeanRatioPercent ?? '—'}%  最低分区 ${uniformity.lowestZone.id} ${uniformity.lowestZone.ratioPercent}%  色度 shading 最大 ΔE2000 ${uniformity.maxDeltaE2000ToCenter}`);
      out.push(uniformity.grid.reduce((lines, zone) => lines + (zone.col === 0 && zone.row > 0 ? '\n         ' : '') + pad(`${zone.ratioPercent ?? '—'}%`, 10), '  各分区: '));
    }
  }
  for (const item of report.tone) {
    out.push(item.ok
      ? `[曝光]   ${pad(item.id, 12)} 区域 ${item.roi.x},${item.roi.y} ${item.roi.width}×${item.roi.height}  均亮 ${item.meanLuma}  P1/P50/P99 ${item.percentiles.p1}/${item.percentiles.p50}/${item.percentiles.p99}  高光裁切 ${item.clippedHighPct}%  暗部裁切 ${item.clippedLowPct}%`
      : `[曝光]   ${item.id} 失败: ${item.reason}`);
  }
  console.log(out.join('\n'));
}

function main() {
  const { image, options } = parse(process.argv.slice(2));
  const bytes = readFileSync(image);
  let frame;
  try {
    frame = decodeImageAuto(bytes);
  } catch {
    throw new Error(`无法解码 ${image}：仅支持基线 JPEG 与 PNG（${extname(image) || '无扩展名'}）`);
  }
  if (options.chart) options.chart = { ...options.chart, cols: options.cols, rows: options.rows };
  if (options.autoEdge) options.edge = [...options.edge, ...findEdges(frame).map(({ id, roi }) => ({ id, roi }))];
  const report = { file: image, format: frame.format, ...measureImageQuality(frame, options) };
  print(report);
  if (options.json) writeFileSync(options.json, `${JSON.stringify(report, null, 2)}\n`);
}

try {
  main();
} catch (error) {
  console.error(`错误: ${error.message}`);
  process.exit(1);
}
