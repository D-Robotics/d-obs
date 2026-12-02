import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evaluateSmokeDiagnostics,
  findChromeBinary,
  parseCliArgs,
} from './e2e-browser-smoke.mts';

test('parseCliArgs parses flags safely without exposing token values on argv', () => {
  const opts = parseCliArgs([
    '--url',
    'https://rdkstudio.d-robotics.cc/dobs/ops-observability',
    '--admin-token-env',
    'D_OBS_SMOKE_TOKEN',
    '--no-proxy',
    '--timeout-ms',
    '30000',
    '--json',
  ]);
  assert.equal(opts.url, 'https://rdkstudio.d-robotics.cc/dobs/ops-observability');
  assert.equal(opts.adminTokenEnv, 'D_OBS_SMOKE_TOKEN');
  assert.equal(opts.noProxy, true);
  assert.equal(opts.timeoutMs, 30_000);
  assert.equal(opts.json, true);
});

test('findChromeBinary prefers explicit path then env then known OS paths', () => {
  const found = findChromeBinary(
    '',
    { CHROME_PATH: '/custom/chrome' },
    (p) => p === '/custom/chrome' || p === '/usr/bin/chromium',
  );
  assert.equal(found, '/custom/chrome');

  const fallback = findChromeBinary('', {}, (p) => p === '/usr/bin/google-chrome');
  assert.equal(fallback, '/usr/bin/google-chrome');

  assert.equal(findChromeBinary('', {}, () => false), null);
});

test('evaluateSmokeDiagnostics ignores expected 401/403 in unauthenticated mode but fails on 5xx and JS exceptions', () => {
  const unauthOk = evaluateSmokeDiagnostics({
    authenticated: false,
    targetOrigin: 'https://rdkstudio.d-robotics.cc',
    exceptions: [],
    consoleErrors: [],
    logErrors: [{ text: 'Failed to load resource: the server responded with a status of 403 ()' }],
    httpResponses: [
      { url: 'https://rdkstudio.d-robotics.cc/dobs/ops-observability', status: 200 },
      { url: 'https://rdkstudio.d-robotics.cc/dobs/api/ops/observability/overview', status: 403 },
    ],
  });
  assert.equal(unauthOk.ok, true);
  assert.equal(unauthOk.ignoredUnauthProbes, 2);

  const authFail = evaluateSmokeDiagnostics({
    authenticated: true,
    targetOrigin: 'http://127.0.0.1:47110',
    exceptions: ['TypeError: cannot read property of null'],
    consoleErrors: [],
    logErrors: [],
    httpResponses: [
      { url: 'http://127.0.0.1:47110/api/ops/observability/overview', status: 502 },
      { url: 'http://127.0.0.1:47110/api/ops/observability/config', status: 403 },
    ],
  });
  assert.equal(authFail.ok, false);
  assert.equal(authFail.fatal.length, 3);
  assert.deepEqual(
    authFail.fatal.map((e) => e.kind),
    ['exception', 'http_error', 'http_error'],
  );

  const strictProd503 = evaluateSmokeDiagnostics({
    authenticated: true,
    degradedNoDb: false,
    targetOrigin: 'https://rdkstudio.d-robotics.cc',
    exceptions: [],
    consoleErrors: [],
    logErrors: [],
    httpResponses: [
      { url: 'https://rdkstudio.d-robotics.cc/dobs/api/ops/observability/config', status: 503 },
    ],
  });
  assert.equal(strictProd503.ok, false, '503 must fail hard when not in degradedNoDb mode');

  const localNoDb503 = evaluateSmokeDiagnostics({
    authenticated: true,
    degradedNoDb: true,
    targetOrigin: 'http://127.0.0.1:47110',
    exceptions: [],
    consoleErrors: [],
    logErrors: [{ text: 'Failed to load resource: the server responded with a status of 503 ()' }],
    httpResponses: [
      { url: 'http://127.0.0.1:47110/api/ops/observability/config', status: 503 },
    ],
  });
  assert.equal(localNoDb503.ok, true);
  assert.equal(localNoDb503.ignoredNoDb503s, 2);

  const ssoActionGate403 = evaluateSmokeDiagnostics({
    authenticated: true,
    degradedNoDb: false,
    targetOrigin: 'https://rdkstudio.d-robotics.cc',
    exceptions: [],
    consoleErrors: [],
    logErrors: [
      {
        text: 'Failed to load resource: the server responded with a status of 403 ()',
        url: 'https://rdkstudio.d-robotics.cc/dobs/api/ops/observability/actions',
      },
    ],
    httpResponses: [
      { url: 'https://rdkstudio.d-robotics.cc/dobs/api/ops/observability/actions', status: 403 },
      { url: 'https://rdkstudio.d-robotics.cc/dobs/api/ops/observability/config', status: 200 },
    ],
  });
  assert.equal(ssoActionGate403.ok, true, 'SSO-only /actions 403 under admin-token session is expected');
});
