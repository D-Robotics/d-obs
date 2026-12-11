import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeWorkbenchClientJs, collectWorkbenchSemanticIssues } from './check-workbench-client-js.mts';
import { getObservabilityPageAssets } from '../server/monitoring/observability-page-assets.js';

test('analyzeWorkbenchClientJs catches unguarded event.target.closest, duplicate const, and eval', () => {
  const bad = analyzeWorkbenchClientJs(`
    const dup = 1;
    const dup = 2;
    document.addEventListener('keydown', (event) => {
      const el = event.target.closest('.box');
      if (el) eval('1');
    });
  `, undefined, undefined, undefined, { semantic: false });
  assert.equal(bad.ok, false);
  const rules = new Set(bad.issues.map((i) => i.rule));
  assert.ok(rules.has('duplicate-top-level'));
  assert.ok(rules.has('unguarded-target-closest'));
  assert.ok(rules.has('forbidden-api'));

  const good = analyzeWorkbenchClientJs(`
    document.addEventListener('keydown', (event) => {
      const el = event.target && typeof event.target.closest === 'function' ? event.target.closest('.box') : null;
      return el;
    });
  `, undefined, undefined, undefined, { semantic: false });
  assert.equal(good.ok, true);
});

test('analyzeWorkbenchClientJs reports names resolved nowhere and const reassignment', () => {
  const incident = analyzeWorkbenchClientJs(`
    const state = { loaded: false };
    function loadAll() { state.loaded = true; }
    function renderObjects() { renderObjectsBase(); }
    document.addEventListener('click', () => { state = { loaded: false }; });
  `);
  assert.equal(incident.ok, false);
  assert.deepEqual(
    incident.issues.map((i) => i.rule).sort(),
    ['const-reassignment', 'unresolved-identifier'],
  );
  assert.match(incident.issues.find((i) => i.rule === 'unresolved-identifier')?.message ?? '', /renderObjectsBase/);

  const resolved = analyzeWorkbenchClientJs(`
    const state = { loaded: false };
    function renderObjectsBase() { return state; }
    function renderObjects() { return renderObjectsBase(); }
    document.querySelector('.go')?.addEventListener('click', renderObjects);
  `);
  assert.equal(resolved.ok, true);
});

test('assembled production workbench bundle passes TypeScript AST, strict CSP HTML, & V3 Source Map audit', () => {
  const assets = getObservabilityPageAssets();
  const res = analyzeWorkbenchClientJs(
    assets.js.raw.toString('utf8'),
    assets.jsMap.raw.toString('utf8'),
    assets.jsMap.filename,
    assets.defaultHtml.raw.toString('utf8'),
  );
  assert.equal(res.ok, true, `Client JS audit issues: ${JSON.stringify(res.issues)}`);
  assert.ok(res.sourceMapSources >= 20, `expected >= 20 mapped modules, got ${res.sourceMapSources}`);
  assert.match(assets.defaultCsp, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
  assert.equal(assets.defaultCsp.includes("'unsafe-eval'"), false);
});

test('assembled production workbench bundle resolves every identifier and never reassigns a const', () => {
  const assets = getObservabilityPageAssets();
  assert.deepEqual(collectWorkbenchSemanticIssues(assets.js.raw.toString('utf8')), []);
});
