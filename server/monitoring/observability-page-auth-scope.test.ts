import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { OPS_OBSERVABILITY_SCRIPT_UI } from './observability-page-ui.js';
import { OPS_OBSERVABILITY_SCRIPT_A } from './observability-page-script-a.js';
import { OPS_OBSERVABILITY_SCRIPT_B } from './observability-page-script-b.js';
import { OPS_OBSERVABILITY_SCRIPT_TENANTS } from './observability-page-tenants.js';

class Element {
  children: Element[] = []; parentNode: Element | null = null;
  id = ''; textContent = ''; className = ''; value = ''; disabled = false;
  style = {}; dataset = {}; attrs: Record<string, string> = {};
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  constructor(public tagName: string) {}
  appendChild(node: Element) { node.parentNode = this; this.children.push(node); return node; }
  replaceChildren(...nodes: Element[]) { this.children.forEach(n => n.parentNode = null); this.children = []; nodes.forEach(n => this.appendChild(n)); }
  setAttribute(name: string, value: string) { this.attrs[name] = String(value); }
  removeAttribute(name: string) { delete this.attrs[name]; }
  addEventListener() {} focus() {}
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(n => n !== this); }
}
type Me = { user: { id: string } | null; admin: boolean; tenants?: { tenantId: string; role: string }[] };
const owner: Me = { user: { id: 'alice' }, admin: false, tenants: [{ tenantId: 'team-a', role: 'owner' }, { tenantId: 'team-b', role: 'member' }] };
const member: Me = { ...owner, tenants: [{ tenantId: 'team-a', role: 'member' }, { tenantId: 'team-b', role: 'member' }] };
const reply = (status: number, value: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => value });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => resolve = r); return { promise, resolve }; }
const settle = () => new Promise(resolve => setImmediate(resolve));

function setup(mode: 'sso' | 'token' = 'sso') {
  const body = new Element('body'), html = new Element('html');
  const view = body.appendChild(new Element('section')); view.id = 'view-tenants'; view.className = 'view';
  view.appendChild(new Element('div')).textContent = 'private old member list';
  const nodes = (n: Element): Element[] => [n, ...n.children.flatMap(nodes)];
  const storage = new Map(mode === 'sso' ? [['d_obs_sso_session', 'fixture-session'], ['d_obs_active_tenant', 'team-a']] : [['d_obs_tenant_token', 'fixture-token']]);
  const calls: string[] = []; let reloads = 0;
  let serve: (path: string) => unknown = path => reply(200, path.endsWith('/auth/me') ? { ok: true, ...owner } : { ok: true });
  const context = vm.createContext({
    document: { body, documentElement: html, createElement: (tag: string) => new Element(tag), getElementById: (id: string) => nodes(body).find(n => n.id === id) ?? null, querySelector: () => null, querySelectorAll: (selector: string) => selector === '.view' ? [view] : [], addEventListener() {} },
    window: {}, location: { pathname: '/ops-observability', href: 'https://example.test/ops-observability', reload() { reloads++; } },
    sessionStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) },
    localStorage: { getItem: () => null },
    fetch: async (path: string) => { calls.push(path); return serve(path); },
    URL, URLSearchParams, setTimeout: () => 0, clearTimeout() {}, console: { warn() {} },
  });
  vm.runInContext(OPS_OBSERVABILITY_SCRIPT_UI + OPS_OBSERVABILITY_SCRIPT_A + OPS_OBSERVABILITY_SCRIPT_B + OPS_OBSERVABILITY_SCRIPT_TENANTS + `
    renderInitialLoading=()=>{};renderInitialError=()=>{};renderAccess=()=>{};
    globalThis.h={state,request,loadAll,obsLoadMe,handleForbidden,renderObsMemberTenantsView,clearMe(){obsAuthState.me=null},setMe(me){obsAuthState.me=me;applyAuthMode(me)},getMe(){return obsAuthState.me}};
  })();`, context);
  const h = context.h as { state: Record<string, any>; request(path: string): Promise<any>; loadAll(manual: boolean): Promise<void>; obsLoadMe(): Promise<any>; handleForbidden(code: string): boolean; renderObsMemberTenantsView(): void; clearMe(): void; setMe(me: Me): void; getMe(): Me };
  h.setMe(owner);
  return { h, view, body, calls, storage, serve(fn: typeof serve) { serve = fn; }, get reloads() { return reloads; }, text: () => nodes(body).map(n => n.textContent).join(' ') };
}

test('真实 loadAll 在 owner 降级后先清旧视图并重建权限，不再拉旧权限业务数据', async () => {
  const t = setup(); t.serve(path => reply(200, path.endsWith('/auth/me') ? { ok: true, ...member } : { ok: true }));
  await t.h.loadAll(true);
  assert.equal(t.reloads, 1); assert.equal(t.view.children.length, 0);
  assert.match(t.text(), /权限已变化/);
  assert.ok(t.calls.every(path => path.endsWith('/auth/me')));
});

test('相同账号被移出租户后刷新清除旧名单，不只是改状态文字', async () => {
  const t = setup(); t.serve(path => reply(200, path.endsWith('/auth/me') ? { ok: true, ...owner, tenants: [] } : { ok: true }));
  await t.h.loadAll(true);
  assert.equal(t.reloads, 1); assert.doesNotMatch(t.text(), /private old member list/);
});

test('已确认的租户拒绝立即清视图，迟到的200解析不能返回旧数据', async () => {
  const t = setup(); const oldJson = deferred<unknown>();
  t.serve(path => path.endsWith('/old') ? { ok: true, status: 200, json: () => oldJson.promise } : path.endsWith('/auth/me') ? reply(200, { ok: true, ...owner, tenants: [] }) : reply(403, { ok: false, error: 'not_a_member' }));
  const old = t.h.request('/api/old'); await settle();
  await assert.rejects(t.h.request('/api/denied'), /not_a_member/);
  assert.equal(t.view.children.length, 0, '不等待 me 响应或重新加载才遮蔽旧数据');
  oldJson.resolve({ ok: true, privateData: 'old tenant' });
  await assert.rejects(old, /obs_scope_changed/); await settle();
  assert.equal(t.reloads, 1);
});

test('旧账号的迟到403不能清掉已经切换的新账号视图', async () => {
  const t = setup(); const late = deferred<unknown>(); t.serve(() => late.promise);
  const result = t.h.request('/api/late'); await settle();
  t.h.setMe({ ...owner, user: { id: 'new-account' } });
  late.resolve(reply(403, { ok: false, error: 'not_a_member' }));
  await assert.rejects(result, /obs_scope_changed/);
  assert.equal(t.reloads, 0); assert.equal(t.view.children.length, 1);
});

test('同一身份模块级403不清屏、不循环重载', async () => {
  const t = setup(); t.serve(path => path.endsWith('/auth/me') ? reply(200, { ok: true, ...owner }) : reply(403, { ok: false, error: 'not_authorized' }));
  await assert.rejects(t.h.request('/api/module'), /not_authorized/); await settle();
  assert.equal(t.reloads, 0); assert.equal(t.view.children.length, 1);
});

test('拒绝后身份读回相同或503时保持权限门，避免自动重载循环', async () => {
  for (const failMe of [false, true]) {
    const t = setup(); t.serve(path => path.endsWith('/auth/me') ? failMe ? reply(503, { ok: false }) : reply(200, { ok: true, ...owner }) : reply(403, { ok: false, error: 'tenant_disabled' }));
    await assert.rejects(t.h.request('/api/denied'), /tenant_disabled/); await settle();
    assert.equal(t.reloads, 0); assert.equal(t.view.children.length, 0); assert.match(t.text(), /重新加载权限/);
    const before = t.calls.length; await t.h.loadAll(false); assert.equal(t.calls.length, before, '门禁后暂停业务轮询');
  }
});

test('普通身份读取503不误删草稿；成员顺序变化不触发失权重载', async () => {
  for (const failMe of [false, true]) {
    const t = setup(); t.serve(path => path.endsWith('/auth/me') ? failMe ? reply(503, { ok: false }) : reply(200, { ok: true, ...owner, tenants: [...owner.tenants!].reverse() }) : reply(200, { ok: true, overview: { alerting: {} } }));
    await t.h.loadAll(true); assert.equal(t.reloads, 0); assert.equal(t.view.children.length, 1);
  }
});

test('并发 me 查询只有最新的有效响应能够更新身份', async () => {
  const t = setup(); const first = deferred<unknown>(); let count = 0;
  t.serve(() => ++count === 1 ? first.promise : reply(200, { ok: true, ...member }));
  const older = t.h.obsLoadMe(); await settle(); const newer = await t.h.obsLoadMe();
  first.resolve(reply(200, { ok: true, ...owner })); assert.equal(await older, null);
  assert.equal(t.h.getMe(), newer); assert.equal(t.h.getMe().tenants![0].role, 'member');
});

test('租户token失权清数据并给重试，不能带原token自动重载循环', async () => {
  const t = setup('token'); t.serve(() => reply(403, { ok: false, error: 'tenant_disabled' }));
  await assert.rejects(t.h.request('/api/denied'), /tenant_disabled/); await settle();
  assert.equal(t.reloads, 0); assert.equal(t.view.children.length, 0); assert.match(t.text(), /重新加载权限/);
});

test('会话401使其它旧200无效，不能在登录门之后重新写回旧内容', async () => {
  const t = setup(); const late = deferred<unknown>();
  t.serve(path => path.endsWith('/old') ? { ok: true, status: 200, json: () => late.promise } : reply(401, { ok: false }));
  const old = t.h.request('/api/old'); await settle();
  await assert.rejects(t.h.request('/api/expired'), /not_authorized/);
  assert.equal(t.view.children.length, 0);
  late.resolve({ ok: true, members: ['old data'] }); await assert.rejects(old, /obs_scope_changed/);
});

test('明确匿名 me 重新进入登录流程，格式错误的 me 则不能替换已知身份', async () => {
  const expired = setup(); expired.serve(() => reply(200, { ok: true, user: null, admin: false }));
  await expired.h.loadAll(true); assert.equal(expired.reloads, 1); assert.equal(expired.view.children.length, 0);
  const malformed = setup(); malformed.serve(() => reply(200, { ok: true }));
  assert.equal(await malformed.h.obsLoadMe(), null); assert.equal(malformed.h.getMe(), owner);
});

test('成员深链在启动身份未读回前不发租户请求，避免拒绝使启动身份读回失效', async () => {
  const t = setup(); t.h.clearMe(); t.h.renderObsMemberTenantsView(); await settle();
  assert.equal(t.calls.length, 0, '等待启动 me 后再读取成员，不和启动鉴权竞跑');
});
