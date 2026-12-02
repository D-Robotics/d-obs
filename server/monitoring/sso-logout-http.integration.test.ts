import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import { createOpsObservabilityRouter } from './observability-routes.js';
import { resetObservabilityAccessAdapter } from './observability-access-adapter.js';
import { resetSsoRelaySessionCacheForTest } from './sso-relay.js';

const sid = 'a'.repeat(64); // Synthetic fixture identity, never a real account.
const expired = 'rdk_sso_session=; Path=/; HttpOnly; Max-Age=0';
async function json(response: Response) { return await response.json() as { user?: { id: string } | null; error?: string }; }
async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address === 'object');
  return 'http://127.0.0.1:' + address.port;
}
async function close(server: Server) {
  await new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); });
}
async function fixture(run: (context: { base: string; failLogout(): void; logoutCalls(): number }) => Promise<void>) {
  const keys = ['RDK_SSO_RELAY_BASE_URL', 'RDK_CHAT_CREDITS_DB_URL', 'RDK_FLYWHEEL_ADMIN_USER_IDS'];
  const saved = keys.map(key => process.env[key]);
  let failing = false, active = true, calls = 0;
  const upstream = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/sso/me') {
      res.end(JSON.stringify({ user: active ? { id: 'synthetic-logout-user', name: 'Synthetic logout user' } : null, sessionId: sid }));
    } else if (req.url === '/api/sso/logout') {
      calls++;
      if (failing) { res.statusCode = 503; res.end(JSON.stringify({ ok: false })); }
      else { active = false; res.setHeader('set-cookie', [expired, 'rdk_sso_web_session=; Path=/; HttpOnly; Max-Age=0', 'unrelated=; Max-Age=0']); res.end(JSON.stringify({ ok: true })); }
    } else { res.statusCode = 404; res.end(JSON.stringify({ ok: false })); }
  });
  const app = express(); app.use(express.json());
  const server = createServer(app);
  try {
    process.env.RDK_SSO_RELAY_BASE_URL = await listen(upstream);
    delete process.env.RDK_CHAT_CREDITS_DB_URL;
    process.env.RDK_FLYWHEEL_ADMIN_USER_IDS = 'synthetic-logout-user';
    resetSsoRelaySessionCacheForTest();
    app.use(createOpsObservabilityRouter());
    const base = await listen(server);
    await run({ base, failLogout: () => { failing = true; }, logoutCalls: () => calls });
  } finally {
    await close(server); await close(upstream);
    keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
    resetSsoRelaySessionCacheForTest(); resetObservabilityAccessAdapter();
  }
}

test('actual logout HTTP forwards SSO cookie deletion and clears root browser credentials', async () => fixture(async ({ base }) => {
  const headers = { cookie: 'rdk_sso_session=' + sid, origin: base };
  const before = await fetch(base + '/api/ops/auth/me', { headers });
  assert.equal((await json(before)).user?.id, 'synthetic-logout-user');
  const response = await fetch(base + '/api/ops/auth/logout', { method: 'POST', headers });
  assert.equal(response.status, 200);
  const cookies = response.headers.getSetCookie();
  assert.ok(cookies.includes(expired), 'upstream session deletion must reach the browser');
  assert.ok(cookies.some(cookie => cookie.startsWith('rdk_sso_web_session=;')));
  assert.ok(!cookies.some(cookie => cookie.startsWith('unrelated=')));
  const after = await fetch(base + '/api/ops/auth/me', { headers });
  assert.equal((await json(after)).user, null);
}));

test('actual logout HTTP reports an upstream failure without pretending the browser session is gone', async () => fixture(async ({ base, failLogout }) => {
  const headers = { cookie: 'rdk_sso_session=' + sid, origin: base };
  const before = await fetch(base + '/api/ops/auth/me', { headers });
  assert.equal((await json(before)).user?.id, 'synthetic-logout-user'); failLogout();
  const response = await fetch(base + '/api/ops/auth/logout', { method: 'POST', headers });
  assert.equal(response.status, 503);
  assert.equal((await json(response)).error, 'sso_logout_unconfirmed');
  assert.equal(response.headers.getSetCookie().length, 0, 'retain the original cookie for an explicit retry');
  const after = await fetch(base + '/api/ops/auth/me', { headers });
  assert.equal((await json(after)).user?.id, 'synthetic-logout-user', 'failed revocation must remain visible as incomplete logout');
}));

test('actual logout HTTP forwards opaque cloud cookies even without a local session id', async () => fixture(async ({ base, logoutCalls }) => {
  const response = await fetch(base + '/api/ops/auth/logout', { method: 'POST', headers: { cookie: 'rdk_sso_web_session=synthetic-encrypted-cookie', origin: base } });
  assert.equal(response.status, 200);
  assert.equal(logoutCalls(), 1);
  assert.ok(response.headers.getSetCookie().some(cookie => cookie.startsWith('rdk_sso_web_session=;')));
}));

test('cross-origin logout does not revoke sessions or mutate browser cookies', async () => fixture(async ({ base, logoutCalls }) => {
  const response = await fetch(base + '/api/ops/auth/logout', { method: 'POST', headers: { cookie: 'rdk_sso_session=' + sid, origin: 'https://unrelated.example' } });
  assert.equal(response.status, 403); assert.equal(logoutCalls(), 0); assert.equal(response.headers.getSetCookie().length, 0);
}));

test('logout rejects a different scheme even when Origin has the same host and port', async () => fixture(async ({ base, logoutCalls }) => {
  const response = await fetch(base + '/api/ops/auth/logout', { method: 'POST', headers: { cookie: 'rdk_sso_session=' + sid, origin: base.replace('http:', 'https:') } });
  assert.equal(response.status, 403); assert.equal(logoutCalls(), 0); assert.equal(response.headers.getSetCookie().length, 0);
}));
