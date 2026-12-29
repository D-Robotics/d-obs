/**
 * Externalized, content-hashed, pre-compressed (Brotli + Gzip) asset pipeline
 * for the d-obs observability workbench.
 *
 * Splits the monolithic inline HTML (~1.82 MB) into:
 *   - Slim HTML shell (~80 KB raw, ~18 KB Brotli/Gzip, Cache-Control: no-store)
 *     keeping only the tiny FOUC-prevention boot script inline in <head>.
 *   - Immutable workbench.<hash>.css (Cache-Control: public, max-age=31536000, immutable)
 *   - Immutable workbench.<hash>.js  (Cache-Control: public, max-age=31536000, immutable)
 *
 * Pre-compressing once in memory keeps per-request CPU near zero while cutting
 * cold wire transfer by ~85-90% and warm repeat loads by ~98% (disk cache hit).
 */
import { TASK_LAYOUT_CSS } from './observability-page-layout-style.js';
import { createHash } from 'node:crypto';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { DITING_LOGO_FILE, OPS_OBSERVABILITY_HTML } from './observability-page.js';

export type ContentEncodingKind = 'br' | 'gzip' | 'identity';

export interface PrecompressedAsset {
  readonly filename: string;
  readonly contentType: string;
  readonly etag: string;
  readonly raw: Buffer;
  readonly gzip: Buffer;
  readonly brotli: Buffer;
}

export interface ObservabilityPageAssets {
  readonly css: PrecompressedAsset;
  readonly js: PrecompressedAsset;
  readonly jsMap: PrecompressedAsset;
  readonly bootScriptCspHash: string;
  readonly defaultCsp: string;
  readonly preloadLinkHeader: string;
  readonly trailingSlashPreloadLinkHeader: string;
  readonly htmlShellTemplate: string;
  readonly defaultHtml: PrecompressedAsset;
  readonly trailingSlashHtml: PrecompressedAsset;
  readonly assetMap: ReadonlyMap<string, PrecompressedAsset>;
  readonly stats: {
    readonly inlineRawBytes: number;
    readonly htmlShellRawBytes: number;
    readonly htmlShellBrotliBytes: number;
    readonly htmlShellGzipBytes: number;
    readonly cssRawBytes: number;
    readonly cssBrotliBytes: number;
    readonly jsRawBytes: number;
    readonly jsBrotliBytes: number;
  };
}

function sha12(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}

const VLQ_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeVlq(value: number): string {
  let vlq = value < 0 ? ((-value) << 1) + 1 : value << 1;
  let out = '';
  do {
    let digit = vlq & 31;
    vlq >>>= 5;
    if (vlq > 0) digit |= 32;
    out += VLQ_CHARS[digit];
  } while (vlq > 0);
  return out;
}

const CLIENT_MODULE_ANCHORS: ReadonlyArray<{ marker: string; source: string }> = [
  { marker: 'function installTaskDirectory()', source: 'server/monitoring/observability-page-directory.ts' },
  { marker: 'function installServiceComparison()', source: 'server/monitoring/observability-page-comparison.ts' },
  { marker: 'function installPageHierarchy()', source: 'server/monitoring/observability-page-simplify.ts' },
  { marker: 'const viewNames =', source: 'server/monitoring/observability-page-script-routing.ts' },
  { marker: 'function studioSessionHeaders()', source: 'server/monitoring/observability-page-script-auth.ts' },
  { marker: 'const navGroupByView =', source: 'server/monitoring/observability-page-script-navigation.ts' },
  { marker: 'function loadErrorHint(', source: 'server/monitoring/observability-page-script-ui-helpers.ts' },
  { marker: 'function ensureAlertDetailDrawer(', source: 'server/monitoring/observability-page-script-alert-detail.ts' },
  { marker: "let icScope='all'", source: 'server/monitoring/observability-page-script-incident-center.ts' },
  { marker: 'function loadAlertEvidence(', source: 'server/monitoring/observability-page-alert-evidence.ts' },
  { marker: 'function loadOverviewTokenBudget(', source: 'server/monitoring/observability-page-token-budget.ts' },
  { marker: 'function loadStrategyList(', source: 'server/monitoring/observability-page-script-strategies.ts' },
  { marker: 'function renderInvestigation(', source: 'server/monitoring/observability-page-script-investigation.ts' },
  { marker: 'function initCopilot(', source: 'server/monitoring/observability-page-script-copilot.ts' },
  { marker: 'function refreshTraceSearch(', source: 'server/monitoring/observability-page-script-traces.ts' },
  { marker: 'function loadPostgresDashboard(', source: 'server/monitoring/observability-page-script-database.ts' },
  { marker: 'function renderOverview(', source: 'server/monitoring/observability-page-script-overview.ts' },
  { marker: 'function renderModelPool(', source: 'server/monitoring/observability-page-script-model-pool.ts' },
  { marker: 'function renderGatewayOverview(', source: 'server/monitoring/observability-page-gateway.ts' },
  { marker: 'function renderServiceLevels(', source: 'server/monitoring/observability-page-script-slo.ts' },
  { marker: 'function renderObjects(', source: 'server/monitoring/observability-page-script-objects.ts' },
  { marker: 'async function loadAll(', source: 'server/monitoring/observability-page-script-loader.ts' },
  { marker: 'function loadOperatorMetrics(', source: 'server/monitoring/observability-page-operator-metrics.ts' },
  { marker: 'function renderLearningModules(', source: 'server/monitoring/observability-page-learning.ts' },
  { marker: 'function renderSignalsView(', source: 'server/monitoring/observability-page-script-signals.ts' },
  { marker: 'function bindTenantPanel(', source: 'server/monitoring/observability-page-tenants.ts' },
  { marker: 'function renderSimpleOverview(', source: 'server/monitoring/observability-page-simple-overview.ts' },
  { marker: 'function simplePresentationHeader(', source: 'server/monitoring/observability-page-simple-presentation.ts' },
  { marker: 'function restraintInitTabs(', source: 'server/monitoring/observability-page-restraint.ts' },
];

export function buildWorkbenchSourceMap(generatedFile: string, jsText: string): string {
  const lines = jsText.split('\n');
  const sources: string[] = ['server/monitoring/observability-page-workbench.js'];
  const sourceIndexByName = new Map<string, number>([[sources[0], 0]]);
  const sourceLines = new Map<number, string[]>([[0, []]]);

  let currentSourceIdx = 0;
  let prevSourceIdx = 0;
  let prevOrigLine = 0;
  const mappingSegments: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const anchor of CLIENT_MODULE_ANCHORS) {
      if (line.includes(anchor.marker)) {
        let idx = sourceIndexByName.get(anchor.source);
        if (idx === undefined) {
          idx = sources.length;
          sources.push(anchor.source);
          sourceIndexByName.set(anchor.source, idx);
          sourceLines.set(idx, []);
        }
        currentSourceIdx = idx;
        break;
      }
    }
    const bucket = sourceLines.get(currentSourceIdx)!;
    const origLine = bucket.length;
    bucket.push(line);

    // Generated col 0 -> (sourceIdx, origLine, origCol 0)
    const seg =
      encodeVlq(0)
      + encodeVlq(currentSourceIdx - prevSourceIdx)
      + encodeVlq(origLine - prevOrigLine)
      + encodeVlq(0);
    mappingSegments.push(seg);
    prevSourceIdx = currentSourceIdx;
    prevOrigLine = origLine;
  }

  return JSON.stringify({
    version: 3,
    file: generatedFile,
    sourceRoot: '',
    sources,
    sourcesContent: sources.map((_, idx) => (sourceLines.get(idx) ?? []).join('\n')),
    names: [],
    mappings: mappingSegments.join(';'),
  });
}

function precompress(filename: string, contentType: string, text: string): PrecompressedAsset {
  const raw = Buffer.from(text, 'utf8');
  const etag = `"${sha12(text)}"`;
  const gzip = gzipSync(raw, { level: 9 });
  const brotli = brotliCompressSync(raw, {
    params: {
      [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
      [zlibConstants.BROTLI_PARAM_QUALITY]: 9,
    },
  });
  return { filename, contentType, etag, raw, gzip, brotli };
}

export function negotiateCompression(acceptEncoding: string | string[] | undefined): ContentEncodingKind {
  const raw = Array.isArray(acceptEncoding) ? acceptEncoding.join(',') : String(acceptEncoding ?? '');
  if (!raw) return 'identity';
  const lower = raw.toLowerCase();
  // Respect explicit q=0 rejections (e.g. "br;q=0")
  const allows = (token: string): boolean => {
    const match = lower.match(new RegExp(`(?:^|[,\\s])${token}(?:\\s*;\\s*q=([0-9.]+))?(?:[,\\s]|$)`));
    if (!match) return false;
    if (match[1] === undefined) return true;
    return Number(match[1]) > 0;
  };
  if (allows('br')) return 'br';
  if (allows('gzip')) return 'gzip';
  return 'identity';
}

export function selectEncodedBuffer(
  asset: PrecompressedAsset,
  encoding: ContentEncodingKind,
): { body: Buffer; contentEncoding: ContentEncodingKind | null } {
  if (encoding === 'br') return { body: asset.brotli, contentEncoding: 'br' };
  if (encoding === 'gzip') return { body: asset.gzip, contentEncoding: 'gzip' };
  return { body: asset.raw, contentEncoding: null };
}

export function buildObservabilityPageAssets(sourceHtml: string): ObservabilityPageAssets {
  const headCloseIdx = sourceHtml.indexOf('</head>');
  if (headCloseIdx < 0) {
    throw new Error('observability page HTML missing </head>');
  }
  const headPart = sourceHtml.slice(0, headCloseIdx);
  const bodyPart = sourceHtml.slice(headCloseIdx);

  // Extract all <style> blocks inside <head> preserving exact cascade order
  const styleChunks: string[] = [];
  const headWithoutStyles = headPart.replace(/<style>([\s\S]*?)<\/style>/g, (_m, cssBody: string) => {
    styleChunks.push(cssBody);
    return '';
  });
  const combinedCss = styleChunks.length ? [...styleChunks, TASK_LAYOUT_CSS].join('\n').trim() : '';
  if (!combinedCss) {
    throw new Error('observability page HTML missing inline <style> blocks');
  }

  // Extract cryptographic SHA-256 hash of the small <head> FOUC boot script for strict CSP
  const bootScriptMatch = headWithoutStyles.match(/<script>([\s\S]*?)<\/script>/);
  const bootScriptCspHash = bootScriptMatch
    ? `'sha256-${createHash('sha256').update(bootScriptMatch[1], 'utf8').digest('base64')}'`
    : '';

  // Extract the main workbench <script> right before </body> (keeping the tiny <head> FOUC script inline)
  const lastScriptOpen = bodyPart.lastIndexOf('<script>');
  const lastScriptClose = bodyPart.lastIndexOf('</script>');
  if (lastScriptOpen < 0 || lastScriptClose < lastScriptOpen) {
    throw new Error('observability page HTML missing main workbench <script> block');
  }
  const rawCombinedJs = bodyPart.slice(lastScriptOpen + '<script>'.length, lastScriptClose);
  if (rawCombinedJs.length < 1_000) {
    throw new Error(`extracted workbench JS unexpectedly small (${rawCombinedJs.length} bytes)`);
  }

  // Move the lone inline onclick handler on #edgeLlmWorkspaceLink into JS so the served HTML
  // contains zero inline event attributes and can run under strict hash-based script-src CSP.
  const edgeLinkBindJs =
    `\n;(function(){const el=document.getElementById('edgeLlmWorkspaceLink');if(el&&!el.dataset.edgeHrefBound){el.dataset.edgeHrefBound='1';el.addEventListener('click',function(){var p=location.pathname;this.href=(p.endsWith('/')?p.slice(0,-1):p)+'/edge-llm';});}})();\n`;
  const combinedJs = rawCombinedJs + edgeLinkBindJs;

  const cssHash = sha12(combinedCss);
  const jsHash = sha12(combinedJs);
  const cssFilename = `workbench.${cssHash}.css`;
  const jsFilename = `workbench.${jsHash}.js`;
  const jsMapFilename = `${jsFilename}.map`;

  const jsMapJson = buildWorkbenchSourceMap(jsFilename, combinedJs);
  const jsWithSourceMap = `${combinedJs}\n//# sourceMappingURL=${jsMapFilename}\n`;

  const cssAsset = precompress(cssFilename, 'text/css; charset=utf-8', combinedCss);
  const jsAsset = precompress(jsFilename, 'text/javascript; charset=utf-8', jsWithSourceMap);
  const jsMapAsset = precompress(jsMapFilename, 'application/json; charset=utf-8', jsMapJson);

  const headLinks =
    `  <link rel="stylesheet" href="./ops-observability/assets/${cssFilename}" />\n`
    + `  <link rel="preload" as="script" href="./ops-observability/assets/${jsFilename}" />\n`;
  const scriptTag = `<script src="./ops-observability/assets/${jsFilename}"></script>`;

  const cleanedHead = `${headWithoutStyles.replace(/\n{3,}/g, '\n')}\n${headLinks}`;
  const bodyWithoutInlineOnclick = bodyPart
    .slice(0, lastScriptOpen)
    .replace(/\s+onclick="var p=location\.pathname;this\.href=\(p\.endsWith\('\/'\)\?p\.slice\(0,-1\):p\)\+'\/edge-llm'"/, '');
  const cleanedBody = `${bodyWithoutInlineOnclick}${scriptTag}${bodyPart.slice(lastScriptClose + '</script>'.length)}`;
  const htmlShellTemplate = cleanedHead + cleanedBody;

  const defaultCsp = buildObservabilityCsp(bootScriptCspHash);
  const preloadLinkHeader =
    `<./ops-observability/assets/${cssFilename}>; rel=preload; as=style, <./ops-observability/assets/${jsFilename}>; rel=preload; as=script`;
  const trailingSlashPreloadLinkHeader =
    `<./assets/${cssFilename}>; rel=preload; as=style, <./assets/${jsFilename}>; rel=preload; as=script`;

  const defaultHtmlText = htmlShellTemplate.replace('__LANGFUSE_DASHBOARD_EMBED__', '');
  const trailingSlashHtmlText = rewriteTrailingSlashAssetPaths(defaultHtmlText);

  const defaultHtml = precompress('ops-observability.html', 'text/html; charset=utf-8', defaultHtmlText);
  const trailingSlashHtml = precompress(
    'ops-observability-slash.html',
    'text/html; charset=utf-8',
    trailingSlashHtmlText,
  );

  const assetMap = new Map<string, PrecompressedAsset>([
    [cssFilename, cssAsset],
    [jsFilename, jsAsset],
    [jsMapFilename, jsMapAsset],
  ]);

  return {
    css: cssAsset,
    js: jsAsset,
    jsMap: jsMapAsset,
    bootScriptCspHash,
    defaultCsp,
    preloadLinkHeader,
    trailingSlashPreloadLinkHeader,
    htmlShellTemplate,
    defaultHtml,
    trailingSlashHtml,
    assetMap,
    stats: {
      inlineRawBytes: Buffer.byteLength(sourceHtml, 'utf8'),
      htmlShellRawBytes: defaultHtml.raw.length,
      htmlShellBrotliBytes: defaultHtml.brotli.length,
      htmlShellGzipBytes: defaultHtml.gzip.length,
      cssRawBytes: cssAsset.raw.length,
      cssBrotliBytes: cssAsset.brotli.length,
      jsRawBytes: jsAsset.raw.length,
      jsBrotliBytes: jsAsset.brotli.length,
    },
  };
}

export function buildObservabilityCsp(bootScriptCspHash: string, extraFrameOrigin = ''): string {
  const scriptSrc = bootScriptCspHash ? `'self' ${bootScriptCspHash}` : `'self'`;
  const frameSrc = extraFrameOrigin ? `'self' ${extraFrameOrigin}` : `'self'`;
  return [
    `default-src 'self'`,
    `script-src ${scriptSrc}`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: blob:`,
    `font-src 'self' data:`,
    `connect-src 'self'`,
    `frame-src ${frameSrc}`,
    `frame-ancestors 'self'`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
  ].join('; ');
}

export function rewriteTrailingSlashAssetPaths(html: string): string {
  return html
    .replaceAll(`./ops-observability/brand/${DITING_LOGO_FILE}`, `./brand/${DITING_LOGO_FILE}`)
    .replaceAll('./ops-observability/assets/', './assets/');
}

let cachedAssets: ObservabilityPageAssets | null = null;

export function getObservabilityPageAssets(): ObservabilityPageAssets {
  if (!cachedAssets) {
    cachedAssets = buildObservabilityPageAssets(OPS_OBSERVABILITY_HTML);
  }
  return cachedAssets;
}
