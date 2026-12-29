import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { OPS_OBSERVABILITY_AUTH_SCRIPT } from './observability-page-script-auth.js';

const key = 'd_obs_identity_change:/dobs';
function storage(data: Map<string, string>) {
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  };
}
function tab(shared: Map<string, string>, local = new Map<string, string>()) {
  const listeners = new Map<string, (e: Record<string, unknown>) => unknown>();
  const calls: Array<{path: string; headers: Record<string, string>}> = [];
  const hint = { textContent: '' };
  let reloads = 0;
  let reply: () => Promise<unknown> = async () => ({ok: true, admin: false, user: null});
  const context = vm.createContext({
    base: '/dobs', URL, state: { accessRendered: true },
    window: { addEventListener: (kind: string, fn: (e: Record<string, unknown>) => unknown) => listeners.set(kind, fn) },
    document: { getElementById: (id: string) => id === 'obsSessionStatus' ? hint : null },
    location: { href: 'https://example.test/dobs/ops-observability#database', reload: () => reloads++ },
    sessionStorage: storage(local), localStorage: storage(shared),
    fetch: async (path: string, options: {headers: Record<string, string>}) => {
      calls.push({path, headers: options.headers});
      return {ok: true, json: reply};
    },
  });
  const api = vm.runInContext(OPS_OBSERVABILITY_AUTH_SCRIPT + '\n({obsResumeIdentity, announceObsIdentityChange})', context) as {
    obsResumeIdentity(): Promise<void> | undefined;
    announceObsIdentityChange(login: boolean): void;
  };
  return { api, local, hint, calls, get reloads() { return reloads; },
    fire: (kind: string, event: Record<string, unknown>) => listeners.get(kind)!(event),
    respond: (fn: typeof reply) => { reply = fn; } };
}

test('login only shares invalidation, not SSO, tenant or operator credentials', () => {
  const shared = new Map<string, string>();
  const a = tab(shared, new Map([['d_obs_sso_session', 'synthetic-alice']]));
  const b = tab(shared, new Map([['d_obs_sso_session', 'synthetic-bob'], ['d_obs_active_tenant', 'tenant-b']]));
  a.api.announceObsIdentityChange(true);
  assert.deepEqual([...shared.keys()], [key]);
  assert.match(shared.get(key)!, /^[0-9]+-[a-z0-9]*$/);
  b.fire('storage', { key: 'unrelated' });
  assert.equal(b.reloads, 0);
  b.fire('storage', { key });
  b.fire('pageshow', { persisted: true });
  assert.equal(b.reloads, 1);
  assert.equal(b.local.has('d_obs_sso_session'), false);
  assert.equal(b.local.has('d_obs_active_tenant'), false);
  assert.equal(a.local.get('d_obs_sso_session'), 'synthetic-alice');
});

test('frozen tab misses logout but drops stale identity on restart, explicit tokens stay isolated', () => {
  const shared = new Map([[key, 'previous']]);
  const b = tab(shared, new Map([['d_obs_sso_session', 'old']]));
  const operator = tab(shared, new Map([['d_obs_admin_token', 'synthetic-admin']]));
  tab(shared).api.announceObsIdentityChange(false);
  operator.fire('storage', {key});
  assert.equal(operator.reloads, 0);
  assert.equal(operator.local.get('d_obs_admin_token'), 'synthetic-admin');
  assert.equal(tab(shared, b.local).local.has('d_obs_sso_session'), false);
});

test('focus coalesces cookie-only checks and cannot restore from a failed or anonymous reply', async () => {
  const b = tab(new Map(), new Map([['d_obs_sso_session', 'stale']]));
  const first = b.api.obsResumeIdentity();
  b.fire('focus', {});
  await first;
  assert.equal(b.calls.length, 1);
  assert.equal(b.calls[0].path, '/dobs/api/ops/auth/me');
  assert.deepEqual(Object.keys(b.calls[0].headers), []);
  assert.match(b.hint.textContent, /未识别/);
  b.respond(async () => { throw new Error('offline'); });
  await b.api.obsResumeIdentity();
  assert.equal(b.reloads, 0);
  assert.match(b.hint.textContent, /重试/);
  b.respond(async () => ({ok: true, admin: true, user: {id:'alice'}}));
  await b.api.obsResumeIdentity();
  assert.equal(b.reloads, 1);
  assert.equal(b.local.has('d_obs_sso_session'), false);
});
