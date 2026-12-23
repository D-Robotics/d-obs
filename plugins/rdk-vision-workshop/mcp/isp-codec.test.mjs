import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  applyGammaRgb,
  composeCompareRgb,
  decodeImageBuffer,
  decodeJpeg,
  decodePng,
  encodeJpeg,
  encodePng,
} from './isp-codec.mjs';
import { ISP_EXAMPLE_SCENES, ispExample, renderIspExampleAsset } from './isp-example.mjs';

test('pure-JS PNG and JPEG codecs round-trip baseline images with accurate gamma monotonicity', () => {
  const chartRaw = readFileSync(new URL('../web/isp-example/gamma-20.png', import.meta.url));
  const chart = decodePng(chartRaw);
  assert.equal(chart.width, 840);
  assert.equal(chart.height, 264);

  // PNG round-trip is lossless
  const rePng = decodePng(encodePng(chart.width, chart.height, chart.data));
  assert.deepEqual(rePng.data, chart.data);

  // Gamma < 1 brightens midtones, Gamma > 1 darkens midtones
  const brighter = applyGammaRgb(chart.data, 0.7);
  const darker = applyGammaRgb(chart.data, 1.3);
  const mean = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
  assert.ok(mean(brighter) > mean(chart.data) + 5);
  assert.ok(mean(darker) < mean(chart.data) - 5);

  const cmpPng = composeCompareRgb(chart.width, chart.height, chart.data, brighter, {
    topLabel: 'BASELINE  GAMMA 1.00',
    bottomLabel: 'CANDIDATE  GAMMA 0.70',
    barHeight: 36,
  });
  assert.equal(cmpPng.width, 840);
  assert.equal(cmpPng.height, 600);

  // Real Baseline JPEG round-trip on backlight scene
  const jpgRaw = readFileSync(new URL('../web/isp-example/backlight/gamma-20.jpg', import.meta.url));
  const jpg = decodeJpeg(jpgRaw);
  assert.equal(jpg.width, 840);
  assert.equal(jpg.height, 472);
  const jpgBright = applyGammaRgb(jpg.data, 0.7);
  assert.ok(mean(jpgBright) > mean(jpg.data) + 10);
  const encodedJpg = encodeJpeg(jpg.width, jpg.height, jpgBright, 88);
  assert.equal(encodedJpg[0], 0xff);
  assert.equal(encodedJpg[1], 0xd8);
  assert.equal(encodedJpg[encodedJpg.length - 2], 0xff);
  assert.equal(encodedJpg[encodedJpg.length - 1], 0xd9);
  const decodedAgain = decodeJpeg(encodedJpg);
  assert.equal(decodedAgain.width, 840);
  assert.equal(decodedAgain.height, 472);
});

test('renderIspExampleAsset serves all 7 scenes dynamically and rejects out-of-range or unknown paths', () => {
  for (const scene of ISP_EXAMPLE_SCENES) {
    const ext = scene === 'chart' ? 'png' : 'jpg';
    const prefix = scene === 'chart' ? '/isp-example/' : `/isp-example/${scene}/`;
    const [mime20, buf20] = renderIspExampleAsset(`${prefix}gamma-20.${ext}`) ?? [];
    assert.equal(mime20, ext === 'png' ? 'image/png' : 'image/jpeg');
    assert.ok(buf20 && buf20.length > 10_000);

    const [mime15, buf15] = renderIspExampleAsset(`${prefix}gamma-15.${ext}`) ?? [];
    assert.equal(mime15, mime20);
    assert.ok(buf15 && buf15.length > 10_000);
    assert.notDeepEqual(buf15, buf20);

    const [mimeCmp, bufCmp] = renderIspExampleAsset(`${prefix}compare-15.${ext}`) ?? [];
    assert.equal(mimeCmp, mime20);
    assert.ok(bufCmp && bufCmp.length > buf15.length);
  }

  // Invalid bounds, compare-20, traversal, unknown scenes return null
  assert.equal(renderIspExampleAsset('/isp-example/gamma-10.png'), null);
  assert.equal(renderIspExampleAsset('/isp-example/gamma-30.png'), null);
  assert.equal(renderIspExampleAsset('/isp-example/compare-20.png'), null);
  assert.equal(renderIspExampleAsset('/isp-example/unknown/gamma-15.jpg'), null);
  assert.equal(renderIspExampleAsset('/isp-example/../gamma-15.png'), null);

  // ispExample baseline (gamma=1) preserves exact gamma-20 bytes without re-encoding
  const baseRes = ispExample({ scene: 'lowlight', gamma: 1 });
  const rawDisk = readFileSync(new URL('../web/isp-example/lowlight/gamma-20.jpg', import.meta.url));
  assert.deepEqual(baseRes.preview.bytes, rawDisk);
});
