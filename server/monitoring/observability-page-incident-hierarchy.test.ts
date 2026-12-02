/** Executes the production incident renderer; focuses on genuine filters and stale pagination. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { OPS_OBSERVABILITY_SCRIPT_A } from './observability-page-script-a.js';
import { OPS_OBSERVABILITY_SCRIPT_UI } from './observability-page-ui.js';
import { OPS_OBSERVABILITY_HTML } from './observability-page.js';

class DomNode {
  tagName: string;
  children: DomNode[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, Array<() => unknown>> = {};
  dataset: Record<string, string> = {};
  style: Record<string, unknown> = {};
  parentNode: DomNode | null = null;
  className = ''; textContent = ''; id = ''; type = ''; value = ''; disabled = false; open = false; hidden = false;
  get firstElementChild() { return this.children[0] ?? null; }
  get isConnected(): boolean { return this.tagName === 'BODY' || !!this.parentNode?.isConnected; }
  classList = { add: (...names: string[]) => { this.className += ' ' + names.join(' '); }, toggle() {}, contains: (name: string) => this.className.split(' ').includes(name), remove() {} };
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  appendChild(node: DomNode) { if (node.parentNode) node.parentNode.children = node.parentNode.children.filter(item => item !== node); node.parentNode = this; this.children.push(node); return node; }
  replaceChildren(...nodes: DomNode[]) { this.children.forEach(node => { node.parentNode = null; }); this.children = []; nodes.forEach(node => this.appendChild(node)); }
  setAttribute(key: string, value: unknown) { this.attrs[key] = String(value); }
  getAttribute(key: string) { return this.attrs[key] ?? null; }
  removeAttribute(key: string) { delete this.attrs[key]; }
  addEventListener(type: string, listener: () => unknown) { (this.listeners[type] ||= []).push(listener); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string): DomNode[] { return this.children.flatMap(all).filter(node => selector.startsWith('.') ? node.classList.contains(selector.slice(1)) : node.tagName === selector.toUpperCase()); }
  set innerHTML(_value: string) { throw new Error('Incident analytics must use safe DOM rendering'); }
}
const all = (node: DomNode): DomNode[] => [node, ...node.children.flatMap(all)];
const text = (node: DomNode): string => all(node).map(child => child.textContent).join(' ');
const findButton = (root: DomNode, label: string) => all(root).find(node => node.tagName === 'BUTTON' && (node.textContent === label || node.attrs['aria-label'] === label))!;
const response = (status: number, data: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const summary = { pending: 1, processing: 1, closed: 3, criticalActive: 1, warningActive: 1, todayNew: 2, mttaMinutes: 5, mttrMinutes: 12, windowDays: 7, daily: [{ day: '10-10', count: 2 }] };
const incident = (key: string, stage: string, severity = 'warning') => ({ key, title: key, stage, severity, status: stage === 'pending' ? 'open' : 'acknowledged', firstSeenAt: '2026-10-10T00:00:00Z' });

function setup() {
  const body = new DomNode('body');
  const queue = OPS_OBSERVABILITY_HTML.match(/<div class="panel ic-queue">([\s\S]*?)<div id="incidentSummary"[^>]*><\/div>/)?.[1];
  assert.ok(queue);
  const tabs = body.appendChild(new DomNode('div'));
  tabs.id = 'incidentTabs';
  for (const match of queue.matchAll(/<button[^>]+data-ic-state="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)) {
    const button = tabs.appendChild(new DomNode('button'));
    button.dataset.icState = match[1];
    button.textContent = match[2].split('<')[0].trim();
    if (match[2].includes('ic-count')) button.appendChild(new DomNode('span')).className = 'ic-count';
  }
  const ids = new Map(['incidentList', 'incidentSummary', 'incidentScope', 'incidentSeverity', 'toast'].map(id => {
    const existing = id === 'toast' || OPS_OBSERVABILITY_HTML.includes('id="' + id + '"');
    assert.ok(existing, id);
    const node = body.appendChild(new DomNode(id === 'incidentScope' || id === 'incidentSeverity' ? 'select' : 'div'));
    node.id = id;
    return [id, node] as const;
  }));
  const stage = (name: string) => tabs.children.find(node => node.dataset.icState === name)!;
  const demoIncidents = [incident('pending-marker', 'pending'), incident('processing-marker', 'processing', 'critical')];
  let serve: (path: string, method: string) => unknown = path => {
    if (path.includes('/summary')) return response(200, { ok: true, summary });
    const params = new URL(path, 'http://localhost').searchParams;
    const rows = demoIncidents.filter(item => (!params.has('stage') || params.get('stage') === item.stage) && (!params.has('severity') || params.get('severity') === item.severity));
    return response(200, { ok: true, incidents: rows, total: rows.length });
  };
  const calls: string[] = [];
  const storage = new Map<string, string>();
  const context = vm.createContext({
    document: {
      body, documentElement: new DomNode('html'),
      createElement: (tag: string) => new DomNode(tag), createElementNS: (_ns: string, tag: string) => new DomNode(tag),
      getElementById: (id: string) => all(body).find(node => node.id === id) ?? null, querySelector: () => null,
      querySelectorAll: (selector: string) => selector === '#incidentTabs [data-ic-state]' ? tabs.children : [],
      addEventListener() {},
    },
    window: {}, location: { pathname: '/ops-observability' },
    localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
    fetch: (path: string, init?: { method?: string }) => { calls.push(path); return Promise.resolve(serve(path, init?.method || 'GET')); },
    setTimeout: () => 0, clearTimeout() {}, console: { warn() {} }, URL, URLSearchParams,
  });
  vm.runInContext(`${OPS_OBSERVABILITY_SCRIPT_UI}
${OPS_OBSERVABILITY_SCRIPT_A}
    state.viewChild='center';state.config={definitions:[]};
    obsAuthState.me={user:{id:'user-a'},admin:true};
    globalThis.obs={loadIncidentCenter,renderIncidentCenter,
      getData:()=>icData,getError:()=>icPageError,
      setIdentity:(userId,tenant)=>{obsAuthState.me={user:{id:userId},admin:true};sessionStorage.setItem('d_obs_active_tenant',tenant);}
    };
  })();`, context);
  const obs = context.obs as { loadIncidentCenter(): Promise<void>; renderIncidentCenter(): void; getData(): { incidents: Array<{ key: string; title: string }> }; getError(): string; setIdentity(user: string, tenant: string): void };
  const list = ids.get('incidentList')!;
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  return { obs, calls, body, list, flush, stage, scope: ids.get('incidentScope')!, severity: ids.get('incidentSeverity')!, summary: ids.get('incidentSummary')!, serve(fn: typeof serve) { serve = fn; } };
}

test('Stage counts and filters share one control; pending and processing filter at the server', async () => {
  const h = setup(); await h.obs.loadIncidentCenter();
  assert.equal(h.stage('active').getAttribute('aria-pressed'), 'true');
  assert.equal(h.stage('active').querySelector('.ic-count')?.textContent, '2');
  h.stage('pending').listeners.click[0](); await h.flush();
  assert.equal(h.stage('pending').getAttribute('aria-pressed'), 'true');
  assert.match(text(h.list), /pending-marker/); assert.doesNotMatch(text(h.list), /processing-marker/);
  assert.ok(h.calls.some(path => path.includes('state=active') && path.includes('stage=pending')));
  h.stage('processing').listeners.click[0](); await h.flush();
  assert.match(text(h.list), /processing-marker/); assert.doesNotMatch(text(h.list), /pending-marker/);
  h.severity.value = 'critical'; h.severity.listeners.change[0](); await h.flush();
  assert.equal(h.stage('processing').querySelector('.ic-count')?.hidden, true);
  assert.ok(h.calls.some(path => path.includes('stage=processing') && path.includes('severity=critical')));
  h.scope.value = 'mine'; h.scope.listeners.change[0](); await h.flush();
  assert.ok(h.calls.some(path => path.includes('scope=mine') && path.includes('stage=processing')));
  h.stage('active').listeners.click[0](); await h.flush();
  assert.equal(h.stage('active').getAttribute('aria-pressed'), 'true');
  assert.equal(new URL(h.calls.at(-2)!, 'https://example.com').searchParams.has('stage'), false);
});

test('Response metrics and charts are secondary native details without fake click actions', async () => {
  const h = setup(); await h.obs.loadIncidentCenter();
  const details = all(h.summary).find(node => node.id === 'incidentAnalytics')!;
  assert.equal(details.tagName, 'DETAILS'); assert.equal(details.open, false);
  assert.match(text(details), /平均认领 MTTA.*平均恢复 MTTR/);
  assert.equal(all(details).filter(node => node.tagName === 'BUTTON' || node.listeners.click?.length).length, 0);
  assert.ok(h.list.querySelector('.ic-queue-list'));
  details.open = true; details.listeners.toggle[0]();
  await h.obs.loadIncidentCenter();
  assert.equal(all(h.summary).find(node => node.id === 'incidentAnalytics')!.open, true);
});

test('Incomplete summary leaves unknown counts and the full queue visible', async () => {
  const h = setup();
  h.serve(path => response(200, path.includes('/summary') ? { ok: true, summary: {} } : { ok: true, incidents: [incident('still-visible', 'pending')], total: 1 }));
  await h.obs.loadIncidentCenter();
  assert.match(text(h.summary), /处置概览尚未确认/);
  assert.match(text(h.list), /still-visible/);
  assert.equal(h.stage('pending').querySelector('.ic-count')?.textContent, '—');
  assert.equal(all(h.summary).filter(node => node.className === 'ic-viz').length, 0);
  assert.ok(findButton(h.summary, '重试统计'));
});

test('Pagination retains the stage in the original server query', async () => {
  const h = setup();
  h.serve(path => response(200, path.includes('/summary') ? { ok: true, summary } : { ok: true, incidents: path.includes('offset=1') ? [incident('older-pending', 'pending')] : [incident('newer-pending', 'pending')], total: 2 }));
  await h.obs.loadIncidentCenter(); h.stage('pending').listeners.click[0](); await h.flush();
  assert.match(text(h.list), /已显示 1 \/ 2 条/);
  await findButton(h.list, '加载更多告警').listeners.click[0]();
  assert.match(text(h.list), /older-pending/);
  assert.ok(h.calls.some(path => path.includes('offset=1') && path.includes('stage=pending')));
});

for (const change of ['identity', 'tenant', 'reload']) {
  for (const status of [200, 503]) {
    test(`Stale pagination ${status} cannot replace data/errors after ${change} changes`, async () => {
      const h = setup();
      h.serve(path => response(200, path.includes('/summary') ? { ok: true, summary } : { ok: true, incidents: [incident('original', 'pending')], total: 2 }));
      await h.obs.loadIncidentCenter();
      let resolvePage!: (value: unknown) => void;
      h.serve(path => path.includes('offset=1') ? new Promise(resolve => { resolvePage = resolve; }) : response(200, path.includes('/summary') ? { ok: true, summary } : { ok: true, incidents: [incident('current-marker', 'pending')], total: 1 }));
      const pending = findButton(h.list, '加载更多告警').listeners.click[0]();
      if (change === 'identity') h.obs.setIdentity('user-b', '');
      if (change === 'tenant') h.obs.setIdentity('user-a', 'tenant-b');
      await h.obs.loadIncidentCenter();
      resolvePage(response(status, status === 200 ? { ok: true, incidents: [incident('stale-marker', 'pending')], total: 2 } : { ok: false, error: 'central_store_disabled' }));
      await pending;
      assert.deepEqual(Array.from(h.obs.getData().incidents, item => item.key), ['current-marker']);
      assert.equal(h.obs.getError(), ''); assert.doesNotMatch(text(h.list), /stale-marker|更多告警加载失败/);
    });
  }
}

test('Pagination deduplicates by incident key when newer records shift server offsets', async () => {
  const h = setup();
  h.serve(path => response(200, path.includes('/summary') ? { ok: true, summary } : path.includes('offset=2') ? { ok: true, incidents: [{ ...incident('existing', 'pending'), title: 'updated-marker' }, incident('older', 'pending')], total: 3 } : { ok: true, incidents: [incident('existing', 'pending'), incident('second', 'processing')], total: 3 }));
  await h.obs.loadIncidentCenter(); await findButton(h.list, '加载更多告警').listeners.click[0]();
  const records = Array.from(h.obs.getData().incidents);
  assert.equal(records.length, 3); assert.equal(records.filter(item => item.key === 'existing').length, 1);
  assert.equal(records.find(item => item.key === 'existing')!.title, 'updated-marker');
});

test('A failed incident action keeps the drawer and the submitted note until a successful retry', async () => {
  const h = setup();
  let postStatus = 503;
  let submissions = 0;
  h.serve((path, method) => {
    if (method === 'POST') {
      submissions++;
      return response(postStatus, postStatus === 200 ? { ok: true } : { ok: false, error: 'incident_action_failed' });
    }
    return response(200, path.includes('/summary') ? { ok: true, summary } : { ok: true, incidents: [incident('test-incident', 'pending')], total: 1 });
  });
  await h.obs.loadIncidentCenter();
  await findButton(h.list, 'test-incident').listeners.click[0]();
  const shell = all(h.body).find(node => node.id === 'alertDetailDrawer')!;
  const input = all(shell).find(node => node.attrs['aria-label'] === '处置备注')!;
  input.value = '检查网关日志后继续观察';
  const save = findButton(shell, '保存备注');
  save.listeners.click[0](); await h.flush();
  assert.ok(shell.classList.contains('open')); assert.match(text(shell), /备注保存失败/);
  assert.equal(input.value, '检查网关日志后继续观察'); assert.equal(save.getAttribute('aria-disabled'), null);
  postStatus = 200;
  save.listeners.click[0](); await h.flush();
  assert.equal(submissions, 2); assert.equal(input.value, ''); assert.match(text(shell), /备注已保存/);
});
