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

function precompress(filename: string, contentType: string, text: string): PrecompressedAsset {
  const raw = Buffer.from(text, 'utf8');
  const etag = `"${sha12(text)}"`;
  const gzip = gzipSync(raw, { level: 6 });
  const brotli = brotliCompressSync(raw, {
    params: {
      [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
      [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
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
  const combinedCss = styleChunks.join('\n').trim();
  if (!combinedCss) {
    throw new Error('observability page HTML missing inline <style> blocks');
  }

  // Extract the main workbench <script> right before </body> (keeping the tiny <head> FOUC script inline)
  const lastScriptOpen = bodyPart.lastIndexOf('<script>');
  const lastScriptClose = bodyPart.lastIndexOf('</script>');
  if (lastScriptOpen < 0 || lastScriptClose < lastScriptOpen) {
    throw new Error('observability page HTML missing main workbench <script> block');
  }
  const combinedJs = bodyPart.slice(lastScriptOpen + '<script>'.length, lastScriptClose);
  if (combinedJs.length < 1_000) {
    throw new Error(`extracted workbench JS unexpectedly small (${combinedJs.length} bytes)`);
  }

  const cssHash = sha12(combinedCss);
  const jsHash = sha12(combinedJs);
  const cssFilename = `workbench.${cssHash}.css`;
  const jsFilename = `workbench.${jsHash}.js`;

  const cssAsset = precompress(cssFilename, 'text/css; charset=utf-8', combinedCss);
  const jsAsset = precompress(jsFilename, 'text/javascript; charset=utf-8', combinedJs);

  const linkTag = `  <link rel="stylesheet" href="./ops-observability/assets/${cssFilename}" />\n`;
  const scriptTag = `<script src="./ops-observability/assets/${jsFilename}"></script>`;

  const cleanedHead = `${headWithoutStyles.replace(/\n{3,}/g, '\n')}\n${linkTag}`;
  const cleanedBody = `${bodyPart.slice(0, lastScriptOpen)}${scriptTag}${bodyPart.slice(lastScriptClose + '</script>'.length)}`;
  const htmlShellTemplate = cleanedHead + cleanedBody;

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
  ]);

  return {
    css: cssAsset,
    js: jsAsset,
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
