/** Executes the production incident renderer; focuses on genuine filters and stale pagination. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { OPS_OBSERVABILITY_SCRIPT_A } from './observability-page-script-a.js';
import { OPS_OBSERVABILITY_SCRIPT_UI } from './observability-page-ui.js';
import { OPS_OBSERVABILITY_HTML } from './observability-page.js';
import { incidentActionsFor, type IncidentOperatorAction, type IncidentStatus } from './incident-lifecycle.js';
import { sealTrailRecord, TRAIL_GENESIS } from './loop-trail-chain.js';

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
    // buildTable 来自总览模块（不在本夹具的装载范围内）：按同样的「标题 + 单元格文本」结构替身。
    buildTable(title: string, columns: string[], rows: unknown[][], emptyText: string) {
      const panel = new DomNode('section');
      const put = (value: unknown) => { const node = new DomNode('div'); node.textContent = String(value ?? ''); panel.appendChild(node); };
      put(title); put(columns.join(' | '));
      if (!rows.length) put(emptyText);
      rows.forEach(row => put(row.map(value => String(value ?? '')).join(' | ')));
      return panel;
    },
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

const DRAWER_CONTROLS: Record<IncidentOperatorAction, string> = {
  acknowledge: '认领', assign: '指派给我', silence: '30 分钟', close: '确认结案', reopen: '重新打开', note: '保存备注',
};
const stageOf = (status: string) => status === 'open' ? 'pending' : status === 'resolved' ? 'closed' : 'processing';
const emptyTrail = { ok: true, stream: 'incident:drawer-incident', records: [], verification: { ok: true, records: 0, brokenAt: null, failure: null } };

async function openIncidentDrawerFor(status: IncidentStatus) {
  const h = setup();
  h.serve((path, method) => response(200, method === 'GET' && path.includes('/trail') ? emptyTrail
    : path.includes('/summary') ? { ok: true, summary }
      : { ok: true, incidents: [{ ...incident('drawer-incident', stageOf(status)), status }], total: 1 }));
  await h.obs.loadIncidentCenter();
  await findButton(h.list, 'drawer-incident').listeners.click[0]();
  const shell = all(h.body).find(node => node.id === 'alertDetailDrawer')!;
  const trailSection = () => shell.querySelectorAll('details').find(node => node.children[0]?.textContent === '处置留痕')!;
  return { h, shell, trailSection };
}

test('处置抽屉的按钮按生命周期转移表随状态变化，不再各写一套状态判断', async () => {
  for (const status of ['open', 'acknowledged', 'silenced', 'resolved'] as IncidentStatus[]) {
    const { shell } = await openIncidentDrawerFor(status);
    const labels = all(shell).filter(node => node.tagName === 'BUTTON').map(node => node.textContent);
    const offered = incidentActionsFor(status);
    for (const action of Object.keys(DRAWER_CONTROLS) as IncidentOperatorAction[]) {
      // 已关闭的事故沿用只提供「重新打开」的交互：结案入口不重复展示（接口仍允许再次结案更新解决方案）。
      const expected = offered.includes(action) && !(action === 'close' && status === 'resolved');
      assert.equal(labels.includes(DRAWER_CONTROLS[action]), expected, `${status} 状态下的 ${action}`);
    }
    assert.equal(labels.includes('认领'), status !== 'resolved', '已确认/已静默的事故可重新认领，已关闭的不可');
    assert.equal(labels.includes('重新打开'), status === 'resolved');
    assert.equal(labels.filter(label => label === '认领').length, status === 'resolved' ? 0 : 1);
  }
});

test('处置留痕：展开后读取留痕接口，列出时间、动作、操作人、详情与短哈希，并显示链完整徽标', async () => {
  const h = setup();
  const first = sealTrailRecord({ stream: 'incident:drawer-incident', seq: 1, prevHash: TRAIL_GENESIS, at: '2026-12-12T01:00:00.000Z', actor: { type: 'sso', ref: 'oncall-a' }, action: 'acknowledge', subject: { kind: 'incident', key: 'drawer-incident' }, detail: 'open → acknowledged; 已确认，等待处置或恢复' });
  const second = sealTrailRecord({ stream: 'incident:drawer-incident', seq: 2, prevHash: first.hash, at: '2026-12-12T02:00:00.000Z', actor: { type: 'system', ref: 'system-recycle' }, action: 'recycle', subject: { kind: 'incident', key: 'drawer-incident' }, detail: 'acknowledged → resolved; 隔日回收：超 7 天未处理自动结案' });
  h.serve(path => response(200, path.includes('/trail')
    ? { ok: true, stream: 'incident:drawer-incident', records: [first, second], verification: { ok: true, records: 2, brokenAt: null, failure: null } }
    : path.includes('/summary') ? { ok: true, summary } : { ok: true, incidents: [incident('drawer-incident', 'pending')], total: 1 }));
  await h.obs.loadIncidentCenter();
  await findButton(h.list, 'drawer-incident').listeners.click[0]();
  const shell = all(h.body).find(node => node.id === 'alertDetailDrawer')!;
  assert.ok(!h.calls.some(path => path.includes('/trail')), '留痕默认折叠，展开前不请求');
  const trail = shell.querySelectorAll('details').find(node => node.children[0]?.textContent === '处置留痕')!;
  trail.open = true; trail.listeners.toggle[0](); await h.flush();
  assert.ok(h.calls.includes('/api/ops/observability/incidents/drawer-incident/trail'));
  const content = text(trail);
  assert.match(content, /哈希链完整 · 2 条记录/);
  assert.match(content, /确认事故/);
  assert.match(content, /oncall-a/);
  assert.match(content, /open → acknowledged; 已确认，等待处置或恢复/);
  assert.match(content, /系统 · system-recycle/);
  assert.match(content, /隔日回收/);
  assert.ok(content.includes(first.hash.slice(0, 12)), '显示短哈希');
  assert.ok(!content.includes(first.hash), '不显示完整哈希');
  assert.deepEqual(trail.querySelectorAll('.ic-trail-verification').map(node => [node.className, node.getAttribute('role')]), [['ic-trail-verification ok', 'status']]);
});

test('处置留痕：链断裂时标出自第几条起断裂及原因；空、失败与不可用各有明确状态', async () => {
  const broken = await openIncidentDrawerFor('open');
  broken.h.serve(path => response(200, path.includes('/trail')
    ? { ok: true, stream: 'incident:drawer-incident', records: [
      sealTrailRecord({ stream: 'incident:drawer-incident', seq: 1, prevHash: TRAIL_GENESIS, at: '2026-12-12T01:00:00.000Z', actor: { type: 'sso', ref: 'oncall-a' }, action: 'note', subject: { kind: 'incident', key: 'drawer-incident' }, detail: 'open → open; 首条' }),
      sealTrailRecord({ stream: 'incident:drawer-incident', seq: 2, prevHash: 'f'.repeat(64), at: '2026-12-12T01:05:00.000Z', actor: { type: 'sso', ref: 'oncall-a' }, action: 'silence', subject: { kind: 'incident', key: 'drawer-incident' }, detail: 'open → silenced; 被改写的记录' }),
    ], verification: { ok: false, records: 2, brokenAt: 2, failure: 'invalid_prev_hash' } }
    : path.includes('/summary') ? { ok: true, summary } : { ok: true, incidents: [incident('drawer-incident', 'pending')], total: 1 }));
  const section = broken.trailSection();
  section.open = true; section.listeners.toggle[0](); await broken.h.flush();
  assert.match(text(section), /哈希链自第 2 条起断裂 · 前序哈希对不上/);
  assert.deepEqual(section.querySelectorAll('.ic-trail-verification').map(node => [node.className, node.getAttribute('role')]), [['ic-trail-verification broken', 'alert']]);
  assert.match(text(section), /静默告警/, '断裂的记录照常列出供人工核对');

  const degraded = await openIncidentDrawerFor('open');
  const trail = degraded.trailSection();
  degraded.h.serve(path => response(path.includes('/trail') ? 503 : 200, path.includes('/trail') ? { ok: false, error: 'incident_trail_unavailable' } : path.includes('/summary') ? { ok: true, summary } : { ok: true, incidents: [incident('drawer-incident', 'pending')], total: 1 }));
  trail.open = true; trail.listeners.toggle[0](); await degraded.h.flush();
  assert.match(text(trail), /处置留痕读取失败。/);
  const retry = all(trail).find(node => node.tagName === 'BUTTON' && node.textContent === '重试');
  assert.ok(retry, '读取失败时留在原位并提供重试');
  degraded.h.serve(path => response(200, path.includes('/trail') ? emptyTrail : path.includes('/summary') ? { ok: true, summary } : { ok: true, incidents: [incident('drawer-incident', 'pending')], total: 1 }));
  await retry.listeners.click[0](); await degraded.h.flush();
  assert.match(text(trail), /哈希链完整 · 0 条记录/);
  assert.match(text(trail), /暂无处置留痕/);
  assert.ok(!all(trail).some(node => node.tagName === 'BUTTON'), '读取成功后不再保留重试');

  const unavailable = await openIncidentDrawerFor('open');
  unavailable.h.serve(path => response(path.includes('/trail') ? 404 : 200, path.includes('/trail') ? { ok: false, error: 'incident_not_found' } : path.includes('/summary') ? { ok: true, summary } : { ok: true, incidents: [incident('drawer-incident', 'pending')], total: 1 }));
  const missing = unavailable.trailSection();
  missing.open = true; missing.listeners.toggle[0](); await unavailable.h.flush();
  assert.match(text(missing), /处置留痕不可用。/);
  assert.ok(!all(missing).some(node => node.tagName === 'BUTTON'), '不可用的留痕不提供重试');
});
