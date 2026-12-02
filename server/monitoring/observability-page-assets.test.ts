import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import express from 'express';
import { after, before, test } from 'node:test';
import {
  getObservabilityPageAssets,
  negotiateCompression,
} from './observability-page-assets.js';
import { createOpsObservabilityRouter } from './observability-routes.js';

let server: Server;
let baseUrl = '';

before(async () => {
  const app = express();
  app.use(createOpsObservabilityRouter());
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('failed to bind test server');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

test('negotiateCompression prefers br over gzip and respects q=0', () => {
  assert.equal(negotiateCompression('gzip, deflate, br'), 'br');
  assert.equal(negotiateCompression('gzip, deflate'), 'gzip');
  assert.equal(negotiateCompression('br;q=0, gzip'), 'gzip');
  assert.equal(negotiateCompression('br;q=0, gzip;q=0'), 'identity');
  assert.equal(negotiateCompression(undefined), 'identity');
});

test('observability page assets extract valid JS/CSS and slash shell size by >90%', () => {
  const assets = getObservabilityPageAssets();
  assert.ok(assets.stats.inlineRawBytes > 1_000_000);
  assert.ok(assets.stats.htmlShellRawBytes < 160_000, `shell raw too large: ${assets.stats.htmlShellRawBytes}`);
  assert.ok(assets.stats.htmlShellBrotliBytes < 35_000, `shell brotli too large: ${assets.stats.htmlShellBrotliBytes}`);
  assert.ok(assets.css.raw.length > 50_000);
  assert.ok(assets.js.raw.length > 500_000);
  assert.doesNotThrow(() => new Function(assets.js.raw.toString('utf8')), 'extracted JS must compile cleanly');
  // Pre-compressed buffers decompress losslessly back to raw source
  assert.equal(brotliDecompressSync(assets.js.brotli).toString('utf8'), assets.js.raw.toString('utf8'));
  assert.equal(gunzipSync(assets.css.gzip).toString('utf8'), assets.css.raw.toString('utf8'));
});

test('GET /ops-observability serves slim shell referencing immutable external assets and supports ?inline=1', async () => {
  const assets = getObservabilityPageAssets();
  const res = await fetch(`${baseUrl}/ops-observability`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-observability-assets'), 'external');
  assert.match(res.headers.get('content-security-policy') || '', /script-src 'self' 'sha256-/);
  assert.match(res.headers.get('permissions-policy') || '', /camera=\(\)/);
  assert.match(res.headers.get('link') || '', /rel=preload; as=script/);
  const html = await res.text();
  assert.equal(html.includes('onclick='), false, 'served HTML shell must not contain inline onclick handlers');
  assert.ok(html.includes(`./ops-observability/assets/${assets.css.filename}`));
  assert.ok(html.includes(`./ops-observability/assets/${assets.js.filename}`));
  assert.ok(html.length < 160_000);

  // External CSS/JS assets return 200 with immutable cache-control and ETag 304 support
  const jsRes = await fetch(`${baseUrl}/ops-observability/assets/${assets.js.filename}`);
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('cache-control') || '', /immutable/);
  assert.equal(jsRes.headers.get('etag'), assets.js.etag);
  assert.equal(jsRes.headers.get('vary'), 'Accept-Encoding');
  const jsText = await jsRes.text();
  assert.equal(jsText, assets.js.raw.toString('utf8'));
  assert.ok(jsText.includes(`//# sourceMappingURL=${assets.jsMap.filename}`));

  const mapRes = await fetch(`${baseUrl}/ops-observability/assets/${assets.jsMap.filename}`);
  assert.equal(mapRes.status, 200);
  assert.match(mapRes.headers.get('cache-control') || '', /immutable/);
  const mapJson = (await mapRes.json()) as { version: number; file: string; sources: string[]; mappings: string };
  assert.equal(mapJson.version, 3);
  assert.equal(mapJson.file, assets.js.filename);
  assert.ok(mapJson.sources.length >= 6, 'source map should map logical domain modules');
  assert.ok(mapJson.mappings.length > 100);

  const notModified = await fetch(`${baseUrl}/ops-observability/assets/${assets.js.filename}`, {
    headers: { 'if-none-match': assets.js.etag },
  });
  assert.equal(notModified.status, 304);

  // Unknown or traversal asset paths fail closed with 404
  const badRes = await fetch(`${baseUrl}/ops-observability/assets/..%2Fpackage.json`);
  assert.equal(badRes.status, 404);

  // Legacy ?inline=1 single-file fallback still works
  const inlineRes = await fetch(`${baseUrl}/ops-observability?inline=1`);
  assert.equal(inlineRes.status, 200);
  const inlineHtml = await inlineRes.text();
  assert.ok(inlineHtml.length > 1_000_000);
});
