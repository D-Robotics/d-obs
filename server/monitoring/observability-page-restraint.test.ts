/** Exercise the shipped navigation on nodes parsed from the shipped page.
 * The DOM model implements capture/bubble, reparenting, native disclosures and
 * focus; routing, visibility and keyboard selection come from production code.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { integrateCollectionScriptA } from './observability-page-collection-integration.js';
import { OPS_OBSERVABILITY_HTML } from './observability-page.js';
import { OPS_OBSERVABILITY_SCRIPT_A } from './observability-page-script-a.js';
import { OPS_OBSERVABILITY_SCRIPT_B } from './observability-page-script-b.js';
import { DEFAULT_ALERT_CONFIG, toPublicAlertConfig, mergeAndValidateAlertConfig } from './alert-config.js';
import { OPS_OBSERVABILITY_SCRIPT_OBJECTS } from './observability-page-script-objects.js';
import { OPS_OBSERVABILITY_SCRIPT_C } from './observability-page-script-c.js';
import { OPS_OBSERVABILITY_SCRIPT_UI } from './observability-page-ui.js';
import { OPS_OBSERVABILITY_SCRIPT_HIERARCHY } from './observability-page-hierarchy.js';
import { OPS_OBSERVABILITY_SCRIPT_FOCUS } from './observability-page-focus.js';
import { OPS_OBSERVABILITY_SCRIPT_RESTRAINT } from './observability-page-restraint.js';

type ShellEvent = {
  target: ShellNode; currentTarget: ShellNode | null; key?: string;
  defaultPrevented: boolean; stopped: boolean; immediate: boolean;
  preventDefault(): void; stopPropagation(): void; stopImmediatePropagation(): void;
};
type Listener = { callback: (event: ShellEvent) => unknown; capture: boolean };

class ShellNode {
  children: ShellNode[] = [];
  parentElement: ShellNode | null = null;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, unknown> = {};
  listeners = new Map<string, Listener[]>();
  hidden = false; disabled = false; open = false; value = ''; type = ''; title = ''; id = ''; tabIndex = 0;
  private text = '';
  private classes = new Set<string>();
  constructor(readonly tagName: string, private focusNode: (node: ShellNode) => void, private detachNode: (node: ShellNode) => void) {}
  get className() { return [...this.classes].join(' '); }
  set className(value: string) { this.classes = new Set(value.split(/\s+/).filter(Boolean)); }
  classList = {
    contains: (name: string) => this.classes.has(name),
    add: (...names: string[]) => names.forEach(name => this.classes.add(name)),
    remove: (...names: string[]) => names.forEach(name => this.classes.delete(name)),
    toggle: (name: string, force?: boolean) => { const on = force ?? !this.classes.has(name); if (on) this.classes.add(name); else this.classes.delete(name); return on; },
  };
  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(''); }
  set textContent(value: string) { this.replaceChildren(); this.text = String(value); }
  appendText(value: string) { this.text += value; }
  set innerHTML(_value: string) { throw new Error('navigation must use safe DOM'); }
  get firstElementChild(): ShellNode | null { return this.children[0] ?? null; }
  get lastElementChild(): ShellNode | null { return this.children.at(-1) ?? null; }
  get parentNode() { return this.parentElement; }
  get nextSibling(): ShellNode | null { return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] ?? null; }
  get nextElementSibling(): ShellNode | null { return this.nextSibling; }
  appendChild(node: ShellNode) { node.remove(); node.parentElement = this; this.children.push(node); return node; }
  insertBefore(node: ShellNode, before: ShellNode | null) { if (before === node) return node; node.remove(); node.parentElement = this; this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node); return node; }
  remove() { if (this.parentElement) { this.detachNode(this); this.parentElement.children = this.parentElement.children.filter(node => node !== this); } this.parentElement = null; }
  replaceChildren(...nodes: ShellNode[]) { [...this.children].forEach(node => node.remove()); this.text = ''; nodes.forEach(node => this.appendChild(node)); }
  setAttribute(name: string, value: unknown) {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
    if (name === 'class') this.className = String(value);
    if (name === 'hidden') this.hidden = true;
    if (name === 'open') this.open = true;
    if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = String(value);
  }
  getAttribute(name: string) { return name === 'id' ? this.id || null : name === 'class' ? this.className || null : this.attributes.get(name) ?? null; }
  removeAttribute(name: string) { this.attributes.delete(name); if (name === 'hidden') this.hidden = false; if (name === 'open') this.open = false; }
  addEventListener(name: string, callback: Listener['callback'], options?: boolean | { capture?: boolean }) {
    this.listeners.set(name, [...this.listeners.get(name) ?? [], { callback, capture: options === true || typeof options === 'object' && options.capture === true }]);
  }
  removeEventListener(name: string, callback: Listener['callback']) { this.listeners.set(name, (this.listeners.get(name) ?? []).filter(listener => listener.callback !== callback)); }
  emit(name: string, key?: string) {
    const event: ShellEvent = {
      target: this, currentTarget: null, key, defaultPrevented: false, stopped: false, immediate: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.immediate = true; this.stopped = true; },
    };
    const path: ShellNode[] = [];
    for (let node: ShellNode | null = this; node; node = node.parentElement) path.push(node);
    const invoke = (node: ShellNode, capture: boolean) => {
      event.currentTarget = node;
      for (const listener of node.listeners.get(name) ?? []) {
        if (listener.capture !== capture) continue;
        listener.callback(event);
        if (event.immediate) break;
      }
    };
    for (const node of [...path].reverse()) { invoke(node, true); if (event.stopped) break; }
    if (!event.stopped) for (const node of path) { invoke(node, false); if (event.stopped) break; }
    if (name === 'click' && !event.defaultPrevented) {
      const summary = this.closest('summary');
      if (summary?.parentElement?.tagName === 'DETAILS') { summary.parentElement.open = !summary.parentElement.open; summary.parentElement.emit('toggle'); }
    }
    return event;
  }
  click() { this.emit('click'); }
  focus() { this.focusNode(this); }
  scrollIntoView() {}
  contains(node: ShellNode): boolean { return node === this || this.children.some(child => child.contains(node)); }
  matches(selector: string): boolean {
    if (selector.includes(',')) return selector.split(',').some(part => this.matches(part.trim()));
    const exclusions = [...selector.matchAll(/:not\(([^)]+)\)/g)];
    if (exclusions.some(match => this.matches(match[1]))) return false;
    const clean = selector.replace(/:not\([^)]+\)/g, '');
    if (clean.includes(':scope')) return false;
    const attrs = [...clean.matchAll(/\[([\w-]+)(?:(\^?=)["']([^"']*)["'])?\]/g)];
    const plain = clean.replace(/\[[^\]]*\]/g, '');
    const id = plain.match(/#([\w-]+)/)?.[1]; if (id && this.id !== id) return false;
    const tag = plain.match(/^[a-z][\w-]*/i)?.[0]; if (tag && this.tagName !== tag.toUpperCase()) return false;
    if ([...plain.matchAll(/\.([\w-]+)/g)].some(match => !this.classes.has(match[1]))) return false;
    return attrs.every(([, name, op, expected]) => { const value = this.getAttribute(name); return op === '=' ? value === expected : op === '^=' ? value?.startsWith(expected) : value != null; });
  }
  closest(selector: string): ShellNode | null { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
  querySelectorAll(selector: string): ShellNode[] {
    if (selector.includes(',')) return [...new Set(selector.split(',').flatMap(part => this.querySelectorAll(part.trim())))];
    if (selector.startsWith(':scope > ')) return this.children.filter(child => child.matches(selector.slice(9)));
    const parts = selector.trim().split(/\s+(?![^[]*\])/); const leaf = parts.pop()!;
    const descendants = (node: ShellNode): ShellNode[] => node.children.flatMap(child => [child, ...descendants(child)]);
    return descendants(this).filter(node => {
      if (!node.matches(leaf)) return false;
      let ancestor = node.parentElement;
      for (const part of [...parts].reverse()) { while (ancestor && !ancestor.matches(part)) ancestor = ancestor.parentElement; if (!ancestor) return false; ancestor = ancestor.parentElement; }
      return true;
    });
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}

function parseShell(create: (tag: string) => ShellNode) {
  const html = OPS_OBSERVABILITY_HTML.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  const root = create('ROOT'); const stack = [root];
  const voids = new Set(['INPUT', 'BR', 'HR', 'META', 'LINK', 'IMG', 'AREA', 'BASE', 'COL', 'EMBED', 'PARAM', 'SOURCE', 'TRACK', 'WBR']);
  for (const token of html.matchAll(/<\/?([a-z][\w:-]*)\b([^>]*)>|([^<]+)/gi)) {
    if (token[3]) { stack.at(-1)!.appendText(token[3]); continue; }
    const tag = token[1].toUpperCase();
    if (token[0].startsWith('</')) { const index = stack.findLastIndex(node => node.tagName === tag); if (index > 0) stack.length = index; continue; }
    const node = create(tag);
    for (const attr of token[2].matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g)) node.setAttribute(attr[1], attr[2] ?? attr[3] ?? attr[4] ?? '');
    stack.at(-1)!.appendChild(node); if (!voids.has(tag) && !token[0].endsWith('/>')) stack.push(node);
  }
  return root;
}

function setup(options: { tenantToken?: string; member?: boolean; rules?: boolean; metrics?: boolean; objects?: boolean; notifications?: boolean; settings?: boolean } = {}) {
  let active: ShellNode | null = null;
  let body: ShellNode;
  const create = (tag: string): ShellNode => new ShellNode(tag.toUpperCase(), node => { active = node; }, node => { if (active && node.contains(active)) active = body; });
  const shell = parseShell(create); body = shell.querySelector('body')!; active = body;
  const originalTabs = shell.querySelectorAll('[data-module-tab]');
  const storage = new Map<string, string>();
  if (options.tenantToken) storage.set('d_obs_tenant_token', options.tenantToken);
  if (options.member) { storage.set('d_obs_sso_session', 'synthetic-member-session'); storage.set('d_obs_active_tenant', 'synthetic-team'); }
  const renders: string[] = [];
  const windowListeners = new Map<string, Array<() => void>>();
  const document = {
    body, documentElement: shell.querySelector('html'), title: '', get activeElement() { return active; },
    createElement: create, createTextNode: (text: string) => { const node = create('TEXT'); node.textContent = text; return node; },
    getElementById: (id: string) => shell.querySelector('#' + id), querySelector: shell.querySelector.bind(shell), querySelectorAll: shell.querySelectorAll.bind(shell),
    addEventListener: shell.addEventListener.bind(shell), removeEventListener: shell.removeEventListener.bind(shell),
  };
  const calls: Array<{path:string;options?:{method?:string;body?:string}}> = [];
  let serve: (path:string,options?:{method?:string;body?:string}) => Promise<any> = async () => ({ ok:true,status:200,json:async()=>({ok:true}) });
  const context = vm.createContext({
    document, window: { addEventListener(name: string, callback: () => void) { windowListeners.set(name, [...windowListeners.get(name) ?? [], callback]); } }, location: { pathname: '/ops-observability', href: 'http://localhost/ops-observability#overview', reload() {} }, history: { replaceState() {} },
    sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, String(value)), removeItem: (key: string) => storage.delete(key) },
    localStorage: { getItem: () => null, setItem() {} }, URL, console: { warn() {} },
    fetch: async (path:string,options?:{method?:string;body?:string}) => { calls.push({path,options});return serve(path,options); },
    setTimeout: () => 0, clearTimeout() {}, markRender: (name: string) => renders.push(name),
  });
  const c = OPS_OBSERVABILITY_SCRIPT_C;
  const accountStart = c.indexOf('function renderObsAccountBar('); const pruneEnd = c.indexOf('function renderObsNoTenantScreen(');
  const bindingsStart = c.indexOf("if(typeof initNavGroups==='function')"); const bindingsEnd = c.indexOf('const hashRaw=', bindingsStart);
  assert.ok(accountStart > 0 && pruneEnd > accountStart && bindingsStart > pruneEnd && bindingsEnd > bindingsStart);
  const dataStubs = ['renderRules', 'renderChannels', 'renderSettings', 'renderEvolution', 'renderServiceLevels', 'bindTenantPanel', 'loadTenants', 'loadIncidentCenter', 'renderObjects', 'renderMetrics', 'renderSignalsView', 'renderModelPool', 'loadDevicesView'].filter(name => (!options.rules || name !== 'renderRules') && (!options.metrics || name !== 'renderMetrics') && (!options.objects || name !== 'renderObjects') && (!options.notifications || name !== 'renderChannels') && (!options.settings || name !== 'renderSettings'));
  const bindingsStubs = ['saveSettings', 'closeEditor', 'testRule', 'saveRule'].filter(name => !options.settings || name !== 'saveSettings');
  vm.runInContext(OPS_OBSERVABILITY_SCRIPT_UI + '\n' + integrateCollectionScriptA(OPS_OBSERVABILITY_SCRIPT_A) + '\n' + (options.objects ? OPS_OBSERVABILITY_SCRIPT_OBJECTS : '') + '\n' + (options.notifications || options.settings ? OPS_OBSERVABILITY_SCRIPT_B : '') + '\n' + c.slice(0, pruneEnd) + '\n' + dataStubs.map(name => 'function ' + name + '(){markRender(' + JSON.stringify(name) + ')}').join('\n') + '\n' + bindingsStubs.map(name => 'function ' + name + '(){}').join('\n') + '\nfunction renderOverview(){}\nfunction renderActionLoopMount(){}\nasync function loadAll(){}\n' + OPS_OBSERVABILITY_SCRIPT_HIERARCHY + '\n' + OPS_OBSERVABILITY_SCRIPT_FOCUS + '\n' + OPS_OBSERVABILITY_SCRIPT_RESTRAINT + '\n' + c.slice(bindingsStart, bindingsEnd) + `
    globalThis.hooks={setView,state,pruneMemberNav,applyAuthMode,run:(script)=>eval(script)};
  })();`, context);
  const hooks = context.hooks as { setView(view: string, hash?: boolean): void; state: { viewSource: string }; pruneMemberNav(): void; applyAuthMode(me: unknown): void; run(script: string): unknown };
  if (options.member) { hooks.applyAuthMode({ user: { id: 'synthetic-member' }, admin: false, tenants: [{ tenantId: 'synthetic-team' }] }); hooks.pruneMemberNav(); }
  const list = (name: string) => shell.querySelector('#view-' + name + ' .module-switcher')!;
  const tab = (route: string) => shell.querySelector('[data-module-tab="' + route + '"]')!;
  const directRoutes = (name: string) => list(name).querySelectorAll('[data-module-tab]').filter(node => !node.closest('details') && !node.hidden && !node.classList.contains('hidden')).map(node => node.dataset.moduleTab);
  const menu = (name: string) => list(name).querySelector('details')!;
  return { shell, body, hooks, renders, originalTabs, list, tab, directRoutes, menu, active: () => active, byId: document.getElementById, resize: () => windowListeners.get('resize')?.forEach(callback => callback()), run: hooks.run, calls, serve:(fn:typeof serve)=>{serve=fn} };
}

test('策略列表使用实际节点筛选状态，缺少评估与保存后的旧结果保持待评估', () => {
  const h = setup({ rules: true });
  const keys = ['normal', 'old', 'missing', 'paused', 'stale', 'pending', 'warning', 'critical'];
  const definitions = keys.map(key => ({ key, title: key, category: key === 'warning' ? 'log' : 'metric', description: 'fixture' }));
  const rules = Object.fromEntries(keys.map(key => [key, { enabled: key !== 'paused', windowMinutes: 5, threshold: 3 }]));
  Object.assign(rules.old, { updatedAt: '2026-11-17T12:02:00Z' });
  const checks = keys.filter(key => key !== 'missing').map(key => ({ key, status: ({ critical: 'critical', warning: 'warning', pending: 'observing', stale: 'stale', paused: 'warning' } as Record<string, string>)[key] || 'healthy', checkedAt: '2026-11-17T12:01:00Z' }));
  h.run(`state.config=${JSON.stringify({ definitions, rules })};state.overview=${JSON.stringify({ checks, alerting: { lastCheckedAt: '2026-11-17T12:01:00Z' } })};renderRules();`);
  const root = h.byId('rulesList')!;
  assert.deepEqual(root.children.map(row => row.dataset.ruleKey), ['critical', 'warning', 'pending', 'stale', 'old', 'missing', 'normal', 'paused']);
  const stateText = (key: string) => root.children.find(row => row.dataset.ruleKey === key)!.querySelector('.rule-list-state')!.textContent;
  assert.equal(stateText('missing'), '待评估');
  assert.equal(stateText('old'), '待评估');
  assert.equal(stateText('paused'), '已停用');
  assert.equal(h.byId('ruleCount')!.textContent, '2');

  const input = h.byId('ruleSearch')!; input.value = 'warn'; input.emit('input');
  assert.deepEqual(root.children.map(row => row.dataset.ruleKey), ['warning']);
  assert.equal(h.byId('clearFilters')!.hidden, false);
  h.byId('clearFilters')!.click();
  assert.equal(h.active(), input); assert.equal(input.value, '');
  const state = h.byId('ruleStateFilter')!, type = h.byId('ruleTypeFilter')!;
  state.value = 'firing'; state.emit('change');
  type.value = 'log'; type.emit('change');
  assert.deepEqual(root.children.map(row => row.dataset.ruleKey), ['warning']);
  assert.equal(h.byId('ruleSummary')!.textContent, '显示 1 / 8 条策略');
  assert.equal(h.byId('ruleCount')!.textContent, '2');
});

test('策略刷新复用实际列表节点、保留编辑焦点，点击使用新定义', () => {
  const h = setup({ rules: true });
  h.run(`state.config={definitions:[{key:'fixture',title:'旧标题',category:'log'}],rules:{fixture:{enabled:true,windowMinutes:5,threshold:3}}};renderRules();`);
  const root = h.byId('rulesList')!, row = root.children[0], edit = row.querySelector('.btn')!;
  edit.focus();
  h.run(`state.config={definitions:[{key:'fixture',title:'新标题',category:'log'}],rules:{fixture:{enabled:true,windowMinutes:5,threshold:4}}};renderRules();`);
  assert.equal(root.children[0], row); assert.equal(h.active(), edit);
  assert.equal(row.querySelector('.rule-list-threshold')!.textContent, '5 分钟窗口内计数 ≥ 4');
  h.run(`openAlertDetail=def=>{globalThis.selectedTitle=def.title};`);
  row.querySelector('.rule-list-name')!.click();
  assert.equal(h.run('selectedTitle'), '新标题');
  h.run('setRuleWorkspaceReadFailed(true)');
  assert.match(h.byId('ruleReadStatus')!.textContent, /刷新失败.*上次/);
  h.run('setRuleWorkspaceReadFailed(false)');
  assert.equal(h.byId('ruleReadStatus')!.textContent, '');
});

test('指标目录优先异常、保留展开与焦点，刷新失败明确标记上次数据', () => {
  const h = setup({ metrics: true });
  const definitions = ['normal', 'warning', 'missing', 'paused', 'no-rule'].map(key => ({ key, title: key, category: 'metric', description: '数据源说明' }));
  const rules = Object.fromEntries(definitions.filter(def => def.key !== 'no-rule').map(({ key }) => [key, { enabled: key !== 'paused', threshold: 3, criticalThreshold: 6, windowMinutes: 5 }]));
  h.run(`state.config=${JSON.stringify({ definitions, rules })};state.overview={checks:[{key:'normal',status:'healthy'},{key:'warning',status:'warning'}]};renderMetrics();`);
  const list = h.byId('metricWorkspaceList')!;
  assert.deepEqual(list.children.map(row => row.dataset.metricKey), ['warning', 'missing', 'no-rule', 'normal', 'paused']);
  assert.equal(list.children[1].querySelector('.metric-entry-state')!.textContent, '待评估');
  assert.equal(list.children.at(-1)!.querySelector('.metric-entry-state')!.textContent, '已停用');
  assert.equal(list.children[2].querySelector('.btn')!.hidden, true);
  assert.ok(list.children.every(row => !row.querySelector('details')!.open));
  const row = list.children[0], summary = row.querySelector('summary')!;
  summary.click(); summary.focus();
  assert.equal(row.querySelector('details')!.open, true);
  h.run(`state.config.rules.warning.threshold=4;state.config.definitions[1].title='新标题';renderMetrics();setRuleWorkspaceReadFailed(true);`);
  assert.equal(list.children[0], row);
  assert.equal(h.active(), summary);
  assert.equal(row.querySelector('details')!.open, true);
  assert.match(row.textContent, /5 分钟窗口内计数 ≥ 4/);
  assert.match(h.byId('metricReadStatus')!.textContent, /刷新失败.*上次/);
  h.run(`openEditor=key=>{globalThis.metricEdited=key};`);
  row.querySelector('.btn')!.click();
  assert.equal(h.run('metricEdited'), 'warning');
  h.run(`state.config={definitions:[],rules:{}};setRuleWorkspaceReadFailed(false);renderMetrics();`);
  assert.equal(h.byId('metricReadStatus')!.textContent, '');
  assert.match(list.textContent, /暂无指标定义/);
});

test('指标统计范围遵循实际计算口径，不把日级快照配置当成七天样本窗口', () => {
  const h = setup({ metrics: true });
  assert.equal(h.run(`metricStatisticsWindow({key:'north-star-skill-hit-rate'},{windowMinutes:360})`), '近 7 天 skill_matched 样本');
  assert.equal(h.run(`metricStatisticsWindow({key:'north-star-retention-d1'},{windowMinutes:360})`), '近 30 天注册账号 cohort');
  assert.equal(h.run(`conditionText({key:'north-star-retention-d1',title:'新账号次日留存回落'},{threshold:5,minSamples:30})`), '新账号次日留存低于 5%，且样本 ≥ 30');
  assert.equal(h.run(`criticalText({key:'north-star-retention-d1'},{criticalThreshold:2.5,minSamples:30})`), '低于 2.5%（样本 ≥ 30）');
  assert.equal(h.run(`conditionText({key:'metric-anomaly'},{threshold:6})`), '偏离基线 z-score ≥ 6');
});

const objectReply = (value: object, status = 200) => ({ ok: status < 400, status, json: async () => ({ ok: status < 400, ...value }) });
const registeredFixture = [{ owner: 'fixture', objectId: 'service/studio', objectType: 'service', displayName: 'Studio 服务', labels: { team: 'studio' }, signalKinds: ['logs'], lastSeenAt: '2026-11-17T12:01:00Z' }];
const fixtureObjectConfig = { definitions: [{ key: 'fixture', title: '示例策略', category: 'metric' }], rules: { fixture: { enabled: true, threshold: 3 } } };

test('对象首层区分失败与空列表，数据源无巡检结果保持未确认，刷新保留筛选和展开', async () => {
  const h = setup({ objects: true });
  h.run(`state.config=${JSON.stringify(fixtureObjectConfig)};renderObjects();`);
  h.serve(async () => objectReply({ error: 'object_registry_unavailable' }, 503));
  await h.run('loadObjectRegistry(true)');
  assert.match(h.byId('aoRegistryNotice')!.textContent, /读取失败/);
  assert.equal(h.byId('aoRegistryList')!.textContent, '');
  assert.doesNotMatch(h.byId('aoCoverageList')!.textContent, /本轮无告警/);
  assert.match(h.byId('aoCoverageList')!.textContent, /状态未确认/);
  h.serve(async path => objectReply(path.includes('object-registry') ? { objects: registeredFixture } : { bindings: [{ ruleKey: 'fixture', objectId: 'service/default', source: 'default' }] }));
  await h.run('loadObjectRegistry(true)');
  const list = h.byId('aoRegistryList')!, row = list.children[0], summary = row.querySelector('summary')!;
  summary.click(); summary.focus();
  h.byId('aoSearch')!.value = 'studio'; h.byId('aoSearch')!.emit('input');
  h.serve(async () => objectReply({ error: 'object_registry_unavailable' }, 503));
  await h.run('loadObjectRegistry(true)');
  assert.equal(list.children[0], row); assert.equal(row.querySelector('details')!.open, true);
  assert.equal(h.active(), summary); assert.equal(h.byId('aoSearch')!.value, 'studio');
  assert.match(h.byId('aoRegistryNotice')!.textContent, /上次读取/);
  assert.match(h.byId('aoBindingsSummary')!.textContent, /读取失败/);
  assert.equal(h.byId('aoSaveBindings')!.disabled, true);
  h.serve(async path => objectReply(path.includes('object-registry') ? { objects: [] } : { bindings: [] }));
  await h.run('loadObjectRegistry(true)');
  assert.match(list.textContent, /暂无接入对象/);
  assert.equal(h.byId('aoRegistryNotice')!.textContent, '');
});

test('对象覆盖不会把任意远端主机当成本机，绑定失权撤下已读取对象', async () => {
  const h = setup({ objects: true });
  h.run(`state.config={definitions:[{key:'node-cpu-load',title:'CPU',category:'metric'}],rules:{'node-cpu-load':{enabled:true}}};renderObjects();`);
  h.serve(async path => objectReply(path.includes('object-registry') ? { objects: [{ ...registeredFixture[0], objectId: 'host/remote', objectType: 'host', displayName: '远端设备主机' }] } : { bindings: [] }));
  await h.run('loadObjectRegistry(true)');
  assert.match(h.byId('aoCoverageList')!.textContent, /服务器 · 本机/);
  assert.doesNotMatch(h.byId('aoCoverageList')!.textContent, /远端设备主机/);
  h.serve(async () => objectReply({ error: 'not_authorized' }, 403));
  await h.run('loadObjectRegistry(true)');
  assert.equal(h.byId('aoRegistryList')!.textContent, '');
  assert.match(h.byId('aoRegistryNotice')!.textContent, /没有读取.*权限/);
  assert.equal(h.byId('aoCreate')!.hidden, true);
});

test('对象异步读回绑定身份，切换到组员后丢弃迟到响应且清空旧对象', async () => {
  const h = setup({ objects: true });
  h.run(`state.config=${JSON.stringify(fixtureObjectConfig)};renderObjects();`);
  let resolve!: (value: ReturnType<typeof objectReply>) => void;
  const pending = new Promise<ReturnType<typeof objectReply>>(done => { resolve = done; });
  h.serve(async path => path.includes('object-registry') ? pending : objectReply({ bindings: [] }));
  const reading = h.run('loadObjectRegistry(true)');
  h.run(`obsScopeVersion++;opsMemberMode=true;state.config=null;renderObjects();`);
  resolve(objectReply({ objects: registeredFixture })); await reading;
  assert.equal(h.byId('aoRegistryList')!.textContent, '');
  assert.equal(h.byId('aoCreate')!.hidden, true);
});

test('绑定保存只提交变更；在途新选择保留，服务端读回核对后才确认', async () => {
  const h = setup({ objects: true });
  h.run(`state.config=${JSON.stringify(fixtureObjectConfig)};renderObjects();`);
  let binding = { ruleKey: 'fixture', objectId: 'service/default', source: 'default' };
  let resolve!: (value: ReturnType<typeof objectReply>) => void;
  const pending = new Promise<ReturnType<typeof objectReply>>(done => { resolve = done; });
  h.serve(async (path, options) => {
    if (options?.method === 'PUT') { binding = { ...binding, objectId: 'service/studio', source: 'custom' }; return pending; }
    return objectReply(path.includes('object-registry') ? { objects: registeredFixture } : { bindings: [binding] });
  });
  await h.run('loadObjectRegistry(true)');
  const select = h.byId('aoBindingList')!.querySelector('select')!;
  select.value = 'service/studio'; select.emit('change');
  const saving = h.run('saveObjectBindings()');
  select.value = ''; select.emit('change');
  resolve(objectReply({})); await saving;
  const writes = h.calls.filter(call => call.options?.method === 'PUT');
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(writes[0].options!.body!), { bindings: { fixture: 'service/studio' } });
  assert.equal(select.value, ''); assert.equal(select.dataset.initial, 'service/studio');
  assert.match(h.byId('aoBindingFeedback')!.textContent, /当前新选择尚未保存/);
});

function notificationFixture() {
  const raw = structuredClone(DEFAULT_ALERT_CONFIG);
  raw.notification.feishuWebhookUrl = 'https://hooks.example.invalid/synthetic';
  raw.notification.shadowMode = true; raw.notification.enabled = true;
  raw.notification.escalation = { ackTimeoutMinutes: 17, maxEscalations: 4, channel: 'feishu' };
  raw.global.cooldownMinutes = 37;
  return raw;
}

test('通知概览取消单模板搜索和宽表；编辑保留非预设数值、展开、焦点及唯一字段', () => {
  const h = setup({ notifications: true }), config = toPublicAlertConfig(notificationFixture());
  h.run(`state.config=${JSON.stringify(config)};renderChannels();`);
  const summary = h.byId('templateSummary')!;
  assert.match(summary.textContent, /影子模式/);
  assert.equal(summary.querySelector('input'), null);
  assert.equal(summary.querySelector('.template-row'), null);
  assert.equal(summary.querySelectorAll('.notification-contact-row').length, 6);
  h.byId('notificationEdit')!.click();
  assert.equal(h.byId('escalationAckMinutes')!.value, '17');
  assert.equal(h.byId('escalationMax')!.value, '4');
  assert.equal(h.byId('policyCooldown')!.value, '37');
  assert.equal(h.shell.querySelectorAll('#criticalChannel').length, 1);
  assert.equal(h.shell.querySelectorAll('#warningChannel').length, 1);
  const input = h.byId('templateTitlePrefix')!, disclosure = input.closest('details')!;
  disclosure.open = true; input.value = '当前新草稿'; input.focus(); input.emit('input');
  h.run('renderChannels();setRuleWorkspaceReadFailed(true)');
  assert.equal(input.value, '当前新草稿'); assert.equal(h.active(), input); assert.equal(disclosure.open, true);
  assert.match(h.byId('notificationReadStatus')!.textContent, /上次读取/);
  h.byId('closeTemplateEditor')!.click();
  assert.equal(summary.hidden, false); assert.equal(h.active(), h.byId('notificationEdit'));
  h.byId('notificationEdit')!.click(); assert.equal(input.value, '当前新草稿');
});

test('通知保存只提交变更，拒绝重复提交且保留在途新输入', async () => {
  const h = setup({ notifications: true }); let raw = notificationFixture();
  h.run(`state.config=${JSON.stringify(toPublicAlertConfig(raw))};renderChannels();revealNotificationEditor();`);
  let resolve!: (value: ReturnType<typeof objectReply>) => void;
  const pending = new Promise<ReturnType<typeof objectReply>>(done => { resolve = done; });
  h.serve(async (_path, options) => {
    raw = mergeAndValidateAlertConfig(raw, JSON.parse(options!.body!)); return pending;
  });
  const prefix = h.byId('templateTitlePrefix')!; prefix.value = '已提交内容'; prefix.emit('input');
  const saving = h.run('saveChannels()');
  await h.run('saveChannels()');
  prefix.value = '之后的新输入'; prefix.emit('input');
  resolve(objectReply({ config: toPublicAlertConfig(raw) })); await saving;
  const writes = h.calls.filter(call => call.options?.method === 'PUT');
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(writes[0].options!.body!), { notification: { titlePrefix: '已提交内容' } });
  assert.equal(prefix.value, '之后的新输入');
  assert.equal(h.byId('escalationAckMinutes')!.value, '17');
  assert.match(h.byId('channelFeedback')!.textContent, /当前新输入尚未保存/);
});

test('通知地址与密钥留空不重写；失败和不完整保存回执保留草稿，确认后清空已提交密钥', async () => {
  const h = setup({ notifications: true }); let raw = notificationFixture();
  h.run(`state.config=${JSON.stringify(toPublicAlertConfig(raw))};renderChannels();revealNotificationEditor();`);
  const secret = h.byId('feishuSign')!; secret.value = 'synthetic-new-sign'; secret.emit('input');
  h.serve(async () => objectReply({ error: 'fixture_save_unavailable' }, 503));
  await h.run('saveChannels()'); assert.equal(secret.value, 'synthetic-new-sign');
  h.serve(async () => objectReply({ config: { notification: { enabled: true } } }));
  await h.run('saveChannels()'); assert.equal(secret.value, 'synthetic-new-sign');
  assert.match(h.byId('channelFeedback')!.textContent, /保存结果未确认/);
  h.serve(async (_path, options) => { raw = mergeAndValidateAlertConfig(raw, JSON.parse(options!.body!)); return objectReply({ config: toPublicAlertConfig(raw) }); });
  await h.run('saveChannels()');
  assert.equal(secret.value, '');
  const last = JSON.parse(h.calls.at(-1)!.options!.body!);
  assert.deepEqual(last, { notification: { feishuSignSecret: 'synthetic-new-sign' } });
  assert.equal(h.byId('feishuUrl')!.value, '');
});

test('测试通知不隐式保存：有草稿不发送，已投递必须核对真实回执且失败单独保留', async () => {
  const h = setup({ notifications: true });
  h.run(`state.config=${JSON.stringify(toPublicAlertConfig(notificationFixture()))};renderChannels();revealNotificationEditor();`);
  const prefix = h.byId('templateTitlePrefix')!; prefix.value = '未保存'; prefix.emit('input');
  await h.run("testNotificationChannel('feishu')"); assert.equal(h.calls.length, 0);
  prefix.value = DEFAULT_ALERT_CONFIG.notification.titlePrefix; prefix.emit('input');
  h.serve(async () => objectReply({ result: { delivered: true, channel: 'slack' } }));
  await h.run("testNotificationChannel('feishu')");
  assert.match(h.byId('templateSummary')!.textContent, /本次测试未确认/);
  h.serve(async () => objectReply({ result: { delivered: true, channel: 'feishu' } }));
  await h.run("testNotificationChannel('feishu')");
  assert.ok(h.calls.every(call => call.options?.method === 'POST' && call.path.endsWith('/test-notification')));
  assert.match(h.byId('templateSummary')!.textContent, /本次测试已投递/);
});

test('通知保存迟到响应不能恢复已切换身份的设置或密钥草稿', async () => {
  const h = setup({ notifications: true });
  h.run(`state.config=${JSON.stringify(toPublicAlertConfig(notificationFixture()))};renderChannels();revealNotificationEditor();`);
  h.byId('feishuSign')!.value = 'synthetic-private-draft';
  let resolve!: (value: ReturnType<typeof objectReply>) => void;
  const pending = new Promise<ReturnType<typeof objectReply>>(done => { resolve = done; });
  h.serve(async () => pending); const saving = h.run('saveChannels()');
  h.run('obsScopeVersion++;opsMemberMode=true;state.config=null;renderChannels();');
  resolve(objectReply({ config: toPublicAlertConfig(notificationFixture()) })); await saving;
  assert.equal(h.byId('policyContent')!.textContent, '');
  assert.equal(h.byId('channelContent')!.textContent, '');
  assert.equal(h.byId('templateSummary')!.textContent, '');
});

test('通知隐藏字段校验会展开所有祖先，空数字不能默认为0并提交', async () => {
  const h = setup({ notifications: true });
  h.run(`state.config=${JSON.stringify(toPublicAlertConfig(notificationFixture()))};renderChannels();revealNotificationEditor();`);
  const url = h.byId('feishuUrl')!, inner = url.closest('details')!, outer = inner.parentElement!.closest('details')!;
  url.value = 'invalid-url'; url.emit('input'); inner.open = false; outer.open = false;
  await h.run('saveChannels()');
  assert.equal(inner.open, true); assert.equal(outer.open, true); assert.equal(h.active(), url);
  assert.equal(h.calls.length, 0);
  url.value = ''; h.byId('policyCooldown')!.value = '';
  await h.run('saveChannels()');
  assert.match(h.byId('channelFeedback')!.textContent, /5–1440/);
  assert.equal(h.calls.length, 0);
});

function settingsFixture() {
  const raw = notificationFixture(); raw.synthetic.username = 'canary-fixture'; raw.synthetic.password = 'synthetic-password'; raw.synthetic.intervalMinutes = 17; return raw;
}

test('平台配置刷新复用字段，保留密码草稿、焦点和展开，非配置模块不出现系统保存', () => {
  const h = setup({ settings: true });
  h.run(`state.config=${JSON.stringify(toPublicAlertConfig(settingsFixture()))};setView('platform/probing');`);
  const password = h.byId('syntheticPassword')!, disclosure = password.closest('details')!;
  disclosure.open = true; password.value = 'synthetic-private-draft'; password.focus(); password.emit('input');
  h.run('renderSettings();setRuleWorkspaceReadFailed(true)');
  assert.equal(h.byId('syntheticPassword'), password);
  assert.equal(password.value, 'synthetic-private-draft'); assert.equal(h.active(), password); assert.equal(disclosure.open, true);
  assert.match(h.byId('settingsReadStatus')!.textContent, /上次读取/);
  assert.equal(h.byId('syntheticInterval')!.value, '17');
  h.hooks.setView('platform/model-pool');
  assert.equal(h.byId('settingsActions')!.hidden, true); assert.equal(h.byId('settingsNotices')!.hidden, true);
  h.hooks.setView('platform/accounts'); assert.equal(h.byId('settingsActions')!.hidden, true);
});

test('平台设置只保存当前子页的修改，其它子页草稿和空白密码不会夹带提交', async () => {
  const h = setup({ settings: true }); let raw = settingsFixture();
  h.run(`state.config=${JSON.stringify(toPublicAlertConfig(raw))};setView('platform/general');`);
  const environment = h.byId('globalEnvironment')!; environment.value = 'local-environment-draft'; environment.emit('input');
  h.hooks.setView('platform/probing'); const user = h.byId('syntheticUser')!; user.value = 'canary-next'; user.emit('input');
  h.serve(async (_path, options) => { raw = mergeAndValidateAlertConfig(raw, JSON.parse(options!.body!)); return objectReply({ config: toPublicAlertConfig(raw) }); });
  await h.run('saveSettings()');
  assert.deepEqual(JSON.parse(h.calls[0].options!.body!), { synthetic: { username: 'canary-next' } });
  assert.equal(environment.value, 'local-environment-draft'); assert.equal(raw.global.environmentLabel, 'production');
  assert.equal(h.byId('syntheticPassword')!.value, ''); assert.equal(raw.synthetic.password, 'synthetic-password');
  assert.equal(h.byId('saveSettings')!.textContent, '保存拨测设置');
});

test('其它页的无效草稿不阻止日志签名保存，当前页的空数字不会当作0提交', async () => {
  const h = setup({ settings: true }); let raw = settingsFixture();
  h.run(`state.config=${JSON.stringify(toPublicAlertConfig(raw))};setView('platform/probing');`);
  const interval = h.byId('syntheticInterval')!; interval.value = ''; interval.emit('input');
  await h.run('saveSettings()'); assert.equal(h.calls.length, 0); assert.match(h.byId('settingsFeedback')!.textContent, /5–1440/);
  h.hooks.setView('platform/logs'); const signatures = h.byId('appSignatures')!; signatures.value = '  SyntheticError\n\nfixture failure  '; signatures.emit('input');
  h.serve(async (_path, options) => { raw = mergeAndValidateAlertConfig(raw, JSON.parse(options!.body!)); return objectReply({ config: toPublicAlertConfig(raw) }); });
  await h.run('saveSettings()');
  assert.deepEqual(JSON.parse(h.calls[0].options!.body!), { logSignatures: { application: ['SyntheticError', 'fixture failure'] } });
  assert.equal(interval.value, '');
});

test('安全白名单设置支持校验非法 IP 并仅提交改动的 security 字段', async () => {
  const h = setup({ settings: true }); let raw = settingsFixture();
  h.run(`state.config=${JSON.stringify(toPublicAlertConfig(raw))};setView('platform/logs');`);
  const ssh = h.byId('sshTrustedIps')!; ssh.value = 'not-an-ip!!'; ssh.emit('input');
  await h.run('saveSettings()');
  assert.equal(h.calls.length, 0);
  assert.match(h.byId('settingsFeedback')!.textContent, /IPv4\/IPv6/);
  ssh.value = '10.20.0.0/16\n203.0.113.5'; ssh.emit('input');
  h.serve(async (_path, options) => { raw = mergeAndValidateAlertConfig(raw, JSON.parse(options!.body!)); return objectReply({ config: toPublicAlertConfig(raw) }); });
  await h.run('saveSettings()');
  assert.deepEqual(JSON.parse(h.calls[0].options!.body!), { security: { sshTrustedIps: ['10.20.0.0/16', '203.0.113.5'] } });
  assert.deepEqual(raw.security.sshTrustedIps, ['10.20.0.0/16', '203.0.113.5']);
});

test('平台保存期间的新输入和切换后的其它页草稿保留，重复提交被拒绝', async () => {
  const h = setup({ settings: true }); let raw = settingsFixture();
  h.run(`state.config=${JSON.stringify(toPublicAlertConfig(raw))};setView('platform/probing');`);
  const password = h.byId('syntheticPassword')!; password.value = 'synthetic-submitted'; password.emit('input');
  let resolve!: (value: ReturnType<typeof objectReply>) => void;
  const pending = new Promise<ReturnType<typeof objectReply>>(done => { resolve = done; });
  h.serve(async (_path, options) => { raw = mergeAndValidateAlertConfig(raw, JSON.parse(options!.body!)); return pending; });
  const saving = h.run('saveSettings()'); await h.run('saveSettings()');
  password.value = 'synthetic-new-draft'; password.emit('input');
  h.hooks.setView('platform/general'); h.byId('globalEnvironment')!.value = 'new-other-page'; h.byId('globalEnvironment')!.emit('input');
  resolve(objectReply({ config: toPublicAlertConfig(raw) })); await saving;
  assert.equal(h.calls.length, 1); assert.equal(password.value, 'synthetic-new-draft');
  assert.equal(h.byId('globalEnvironment')!.value, 'new-other-page');
  assert.match(h.byId('settingsFeedback')!.textContent, /本页有未保存修改/);
  h.hooks.setView('platform/probing'); assert.match(h.byId('settingsFeedback')!.textContent, /本页新输入尚未保存/);
});

test('平台保存失败或不完整回执保留草稿，失权后迟到响应不恢复表单', async () => {
  const h = setup({ settings: true });
  h.run(`state.config=${JSON.stringify(toPublicAlertConfig(settingsFixture()))};setView('platform/general');`);
  const environment = h.byId('globalEnvironment')!; environment.value = 'saved-if-confirmed'; environment.emit('input');
  h.serve(async () => objectReply({ config: { global: { environmentLabel: 'saved-if-confirmed' } } }));
  await h.run('saveSettings()'); assert.equal(environment.value, 'saved-if-confirmed'); assert.match(h.byId('settingsFeedback')!.textContent, /保存结果未确认/);
  let resolve!: (value: ReturnType<typeof objectReply>) => void;
  const pending = new Promise<ReturnType<typeof objectReply>>(done => { resolve = done; }); h.serve(async () => pending);
  const saving = h.run('saveSettings()'); h.run('obsScopeVersion++;opsMemberMode=true;state.config=null;renderSettings();');
  resolve(objectReply({ config: toPublicAlertConfig(settingsFixture()) })); await saving;
  assert.equal(h.byId('settingsContentGeneral')!.textContent, ''); assert.equal(h.byId('settingsContentProbing')!.textContent, '');
  assert.equal(h.byId('settingsActions')!.hidden, true);
});

test('固定内置规则只提交当前来源键，并保留其它设置草稿', async () => {
  const h = setup({ settings: true }); const config = toPublicAlertConfig(settingsFixture());
  const custom = { ...config, configFilePresent: true, defaultOnlyRuleKeys: ['node-cpu-load'] };
  h.run(`state.config=${JSON.stringify(custom)};setView('platform/general');`);
  const environment = h.byId('globalEnvironment')!; environment.value = 'retained-draft'; environment.emit('input');
  h.serve(async () => objectReply({ config: { ...custom, defaultOnlyRuleKeys: [] } }));
  await h.run('pinSettingsDefaults()');
  assert.deepEqual(JSON.parse(h.calls[0].options!.body!), { pinRuleKeys: ['node-cpu-load'] });
  assert.equal(environment.value, 'retained-draft'); assert.match(h.byId('settingsPinFeedback')!.textContent, /1 条规则固定/);
});

test('实际页面默认只铺开三个查询入口、一个平台配置入口和一个告警入口', () => {
  const h = setup();
  assert.deepEqual(h.directRoutes('signals'), ['signals/metrics', 'signals/logs', 'signals/promql']);
  assert.deepEqual(h.directRoutes('platform'), ['platform/general']);
  assert.deepEqual(h.directRoutes('alerts'), ['alerts/center']);
  for (const name of ['signals', 'platform', 'alerts']) {
    const menus = h.list(name).querySelectorAll('details'); assert.equal(menus.length, 1);
    assert.match(menus[0].querySelector('summary')!.textContent, /更多/); assert.equal(menus[0].open, false);
  }
  const chain = [integrateCollectionScriptA(OPS_OBSERVABILITY_SCRIPT_A), OPS_OBSERVABILITY_SCRIPT_HIERARCHY, OPS_OBSERVABILITY_SCRIPT_FOCUS, OPS_OBSERVABILITY_SCRIPT_RESTRAINT, OPS_OBSERVABILITY_SCRIPT_C];
  let previous = -1;
  for (const script of chain) { const offset = OPS_OBSERVABILITY_HTML.indexOf(script); assert.ok(offset > previous, 'the tested navigation chain must match the shipped script order'); previous = offset; }
});

test('旧深链把当前模块升到可见栏，往返复用原节点和路由监听', () => {
  const h = setup(); const originals = h.originalTabs;
  for (const [route, name, base] of [['signals/catalog', 'signals', 3], ['platform/probing', 'platform', 1], ['alerts/objects', 'alerts', 1]] as const) {
    const original = h.tab(route); h.hooks.setView(route, false);
    assert.equal(h.hooks.state.viewSource, route); assert.equal(original.closest('details'), null);
    assert.equal(original.getAttribute('aria-selected'), 'true'); assert.equal(h.directRoutes(name).length, base + 1);
    assert.equal(h.shell.querySelector('[data-view-module="' + route + '"]')!.hidden, false);
  }
  for (let cycle = 0; cycle < 3; cycle += 1) {
    h.hooks.setView('signals', false); const menu = h.menu('signals'); menu.open = true;
    const catalog = h.tab('signals/catalog'); catalog.click();
    assert.equal(h.hooks.state.viewSource, 'signals/catalog', 'the original C click listener must still route');
    assert.equal(h.tab('signals/catalog'), catalog); assert.equal(h.menu('signals').open, false);
    assert.equal(catalog.listeners.get('click')?.length, 1, 'reparenting must not add a second routing listener');
  }
  const current = h.shell.querySelectorAll('[data-module-tab]');
  assert.equal(current.length, originals.length); assert.equal(new Set(current).size, originals.length);
  for (const original of originals) assert.equal(current.filter(node => node === original).length, 1);
  for (const name of ['signals', 'platform', 'alerts']) assert.equal(h.list(name).querySelectorAll('details').length, 1);
});

test('方向键不会走进关闭的更多菜单，End 和 Home 仅在可见标签间选择', () => {
  const h = setup(); h.hooks.setView('signals', false);
  const metrics = h.tab('signals/metrics'); metrics.focus();
  const event = metrics.emit('keydown', 'End'); assert.equal(event.defaultPrevented, true);
  assert.equal(h.hooks.state.viewSource, 'signals/promql'); assert.equal(h.active(), h.tab('signals/promql'));
  h.active()!.emit('keydown', 'ArrowRight');
  assert.equal(h.hooks.state.viewSource, 'signals/metrics'); assert.equal(h.active(), metrics);
  h.hooks.setView('signals/catalog', false); h.tab('signals/catalog').focus(); h.active()!.emit('keydown', 'Home');
  assert.equal(h.hooks.state.viewSource, 'signals/metrics'); assert.equal(h.active(), metrics);
  assert.equal(h.menu('signals').open, false);
});

test('更多菜单内部可操作，Escape 关闭后焦点回到摘要，外部点击与路由切换都关闭', () => {
  const h = setup(); h.hooks.setView('signals', false); const menu = h.menu('signals'); const summary = menu.querySelector('summary')!;
  summary.click(); assert.equal(menu.open, true);
  menu.emit('click'); assert.equal(menu.open, true, 'inside clicks must not dismiss the menu');
  h.tab('signals/catalog').focus(); const escape = h.active()!.emit('keydown', 'Escape');
  assert.equal(escape.defaultPrevented, true); assert.equal(menu.open, false); assert.equal(h.active(), summary);
  const refresh = h.byId('refresh')!; refresh.focus(); refresh.emit('keydown', 'Escape'); assert.equal(h.active(), refresh, 'closed-menu Escape must not steal focus');
  summary.click(); h.body.click(); assert.equal(menu.open, false);
  summary.click(); h.tab('signals/catalog').focus(); h.resize(); assert.equal(menu.open, false); assert.equal(h.active(), summary);
  summary.click(); h.hooks.setView('platform/model-pool', false); assert.equal(menu.open, false);
});

test('同一路由轮询保留展开的更多菜单和菜单内焦点，真正换页才关闭', () => {
  const h = setup();
  for (const [route, name] of [['signals/metrics', 'signals'], ['platform/general', 'platform'], ['alerts/rules', 'alerts']] as const) {
    h.hooks.setView(route, false);
    const menu = h.menu(name); const summary = menu.querySelector('summary')!;
    const tabs = h.list(name).querySelectorAll('[data-module-tab]');
    summary.click(); assert.equal(menu.open, true);
    const focused = menu.querySelector('[data-module-tab]')!; assert.ok(focused); focused.focus();
    for (let poll = 0; poll < 3; poll += 1) {
      h.hooks.setView(route, false);
      assert.equal(h.hooks.state.viewSource, route);
      assert.equal(h.menu(name), menu, 'polling must reuse the disclosure node');
      assert.equal(menu.open, true, 'reapplying the current route must not dismiss an in-progress choice');
      assert.equal(h.active(), focused, 'polling must leave the focused menu choice in place');
      assert.deepEqual(h.list(name).querySelectorAll('[data-module-tab]'), tabs, 'polling must preserve tab nodes and their order');
    }
    h.hooks.setView('overview', false); assert.equal(menu.open, false);
  }
});

test('权限隐藏的标签不会因菜单重排或方向键重新显示，组员和租户深链继续被拒绝', () => {
  const h = setup(); h.hooks.setView('signals', false);
  const logs = h.tab('signals/logs'); logs.hidden = true; logs.classList.add('hidden');
  h.hooks.setView('signals/metrics', false); h.tab('signals/metrics').focus(); h.active()!.emit('keydown', 'ArrowRight');
  assert.equal(h.hooks.state.viewSource, 'signals/promql'); assert.equal(logs.hidden, true); assert.equal(logs.classList.contains('hidden'), true);
  const member = setup({ member: true });
  for (const route of ['signals/catalog', 'platform/probing', 'alerts/rules']) {
    const before = member.renders.length; member.hooks.setView(route, false);
    assert.equal(member.hooks.state.viewSource, 'overview'); assert.equal(member.renders.length, before);
  }
  member.hooks.setView('alerts/strategies', false); assert.equal(member.hooks.state.viewSource, 'alerts/strategies');
  const token = setup({ tenantToken: 'synthetic-tenant-preview' });
  for (const route of ['signals/catalog', 'platform/probing', 'alerts/strategies']) {
    const before = token.renders.length; token.hooks.setView(route, false);
    assert.equal(token.hooks.state.viewSource, 'overview'); assert.equal(token.renders.length, before);
  }
});
