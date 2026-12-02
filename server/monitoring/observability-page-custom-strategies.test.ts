/** Run the shipped strategy editor against deferred reads and writes. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { OPS_OBSERVABILITY_SCRIPT_A } from './observability-page-script-a.js';
import { OPS_OBSERVABILITY_SCRIPT_UI } from './observability-page-ui.js';
import { OPS_OBSERVABILITY_SCRIPT_STRATEGIES } from './observability-page-script-strategies.js';

class Node {
  children: Node[] = [];
  parentElement: Node | null = null;
  id = ''; className = ''; textContent = ''; type = ''; checked = false; selected = false; disabled = false; hidden = false; open = false;
  dataset: Record<string, string> = {}; attrs: Record<string, string> = {}; style = {};
  listeners: Record<string, Array<() => unknown>> = {};
  private selectedValue: string | undefined;
  constructor(readonly tagName: string, private onFocus: (node: Node) => void) {}
  get value(): string { return this.tagName === 'SELECT' ? this.selectedValue ?? this.options.find(option => option.selected)?.value ?? this.options[0]?.value ?? '' : this.selectedValue ?? ''; }
  set value(value: unknown) { this.selectedValue = String(value); }
  get options() { return this.children.filter(child => child.tagName === 'OPTION'); }
  get firstElementChild() { return this.children[0] ?? null; }
  get isConnected(): boolean { return this.tagName === 'BODY' || Boolean(this.parentElement?.isConnected); }
  classList = {
    add: (name: string) => { this.className += ' ' + name; },
    remove: (name: string) => { this.className = this.className.split(' ').filter(value => value !== name).join(' '); },
    contains: (name: string) => this.className.split(' ').includes(name),
  };
  appendChild(node: Node) { node.remove(); node.parentElement = this; this.children.push(node); return node; }
  insertBefore(node: Node, before: Node | null) { if (before === node) return node; node.remove(); node.parentElement = this; this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node); return node; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; }
  replaceChildren(...nodes: Node[]) { [...this.children].forEach(child => child.remove()); this.textContent = ''; nodes.forEach(node => this.appendChild(node)); }
  setAttribute(name: string, value: unknown) { this.attrs[name] = String(value); }
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  removeAttribute(name: string) { delete this.attrs[name]; }
  addEventListener(name: string, listener: () => unknown) { (this.listeners[name] ||= []).push(listener); }
  focus() { this.onFocus(this); }
  contains(node: Node): boolean { return this === node || this.children.some(child => child.contains(node)); }
  async emit(name: string) { await Promise.all((this.listeners[name] || []).map(listener => listener())); }
  querySelectorAll(selector: string): Node[] {
    const all = (node: Node): Node[] => node.children.flatMap(child => [child, ...all(child)]);
    return all(this).filter(node => selector.split(',').some(part => {
      const simple = part.trim().replace(/:not\([^)]*\)/g, '');
      if (simple.startsWith('.')) return node.className.split(' ').includes(simple.slice(1));
      if (simple.startsWith('#')) return node.id === simple.slice(1);
      return simple.toUpperCase() === node.tagName;
    }));
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}

const sampleRule = { query: 'up{job="fixture"}', durationSeconds: 185, comparator: 'gt', threshold: 0.05, severity: 'warning', sendIntervalMinutes: 7, noDataAlert: true };
const sample = { id: 'fixture', tenantId: 'platform', name: '错误率策略', description: 'fixture', enabled: true, notificationChannel: 'slack', rules: [sampleRule] };
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };

function setup(options: { silence?: boolean } = {}) {
  let focused: Node | null = null, tenant = '';
  const make = (tag: string, className = '', value?: unknown) => { const node = new Node(tag.toUpperCase(), target => { focused = target; }); node.className = className; if (value != null) node.textContent = String(value); return node; };
  const body = make('body');
  for (const id of ['strategyList', 'strategyListNotice', 'strategyListSummary', 'strategyCreateBtn', 'refresh']) { const node = make('div'); node.id = id; body.appendChild(node); }
  if (options.silence) for (const id of ['silenceList', 'silenceHistory', 'silenceHistorySummary', 'silenceHistoryList', 'silenceCreate', 'silenceCreateSummary', 'silenceCreateBtn', 'silenceNotice', 'silenceFeedback', 'silenceSummary', 'silenceScope', 'silenceRuleField', 'silenceAlertKey', 'silenceMinutes', 'silenceReason']) { const node = make('div'); node.id = id; body.appendChild(node); }
  const byId = (id: string) => body.querySelector('#' + id)!;
  const calls: Array<{ path: string; options?: { method?: string; body?: string } }> = [];
  let serve: (path: string, options?: { method?: string; body?: string }) => Promise<any> = async () => ({ ok: true, strategies: [sample], canWrite: true });
  const me = { user: { id: 'fixture-admin' }, admin: true };
  const context = vm.createContext({
    document: { body, get activeElement() { return focused; }, getElementById: byId, createElement: make, createTextNode: (value: string) => make('text', '', value), addEventListener() {} },
    window: { confirm: () => true }, make,
    add: (parent: Node, tag: string, cls?: string, value?: unknown) => parent.appendChild(make(tag, cls, value)),
    $: byId, state: { config: null }, obsAuthState: { me }, obsScopeVersion: 0, obsScopeBlocked: false, opsAdminToken: '', opsTenantToken: '', opsMemberMode: false, opsTenantMode: false,
    obsAuthScopeKey: (value: unknown) => JSON.stringify(value), obsActiveTenant: () => tenant, adminTenantQuery: () => tenant ? '&tenant=' + tenant : '',
    request: async (path: string, options?: { method?: string; body?: string }) => { calls.push({ path, options }); return serve(path, options); },
    channelLabel: (value: string) => value, when: String, friendlyError: String, toast() {}, setTimeout: () => 0, clearTimeout() {},
    Option: function(text: string, value: string, _defaultSelected = false, selected = false) { const node = make('option', '', text); node.value = value; node.selected = selected; return node; },
  });
  const fields = [
    OPS_OBSERVABILITY_SCRIPT_A.slice(OPS_OBSERVABILITY_SCRIPT_A.indexOf('function setFeedback('), OPS_OBSERVABILITY_SCRIPT_A.indexOf('function projectTelemetryState(')),
    OPS_OBSERVABILITY_SCRIPT_A.slice(OPS_OBSERVABILITY_SCRIPT_A.indexOf('function field('), OPS_OBSERVABILITY_SCRIPT_A.indexOf('function renderLoadPanel(')),
  ].join('\n');
  vm.runInContext(OPS_OBSERVABILITY_SCRIPT_UI + fields + '\n' + OPS_OBSERVABILITY_SCRIPT_STRATEGIES + '\n globalThis.api={loadStrategyList,open:(id)=>openStrategyEditor(strategyCurrent(id)),saveStrategy,validateStrategyDraft,scope:syncStrategyScope,loadSilenceWindows,silenceCreateAction,silenceDeleteAction,silenceStatus};', context);
  const api = context.api as { loadStrategyList(force?: boolean): Promise<void>; open(id: string): void; saveStrategy(): Promise<void>; validateStrategyDraft(): unknown; scope(): void; loadSilenceWindows(force?: boolean): Promise<void>; silenceCreateAction(): Promise<void>; silenceDeleteAction(id: number): Promise<void>; silenceStatus(item: object, now: number): string };
  return { api, body, calls, byId, context, serve: (fn: typeof serve) => { serve = fn; }, tenant(value: string) { tenant = value; }, get focused() { return focused; } };
}
const text = (node: Node): string => node.textContent + node.children.map(text).join(' ');

test('自定义策略读取失败保留上次列表，只有有效空响应显示没有策略', async () => {
  const h = setup();
  h.serve(async () => { throw new Error('strategy_list_unavailable'); });
  await h.api.loadStrategyList(true);
  assert.match(text(h.byId('strategyListNotice')), /策略读取失败/);
  assert.doesNotMatch(text(h.byId('strategyList')), /没有自定义策略/);
  h.serve(async () => ({ ok: true, strategies: [sample], canWrite: true }));
  await h.api.loadStrategyList(true);
  h.serve(async () => { throw new Error('strategy_list_unavailable'); });
  await h.api.loadStrategyList(true);
  assert.match(text(h.byId('strategyList')), /错误率策略/);
  assert.match(text(h.byId('strategyListNotice')), /上次读取/);
  h.serve(async () => ({ ok: true })); await h.api.loadStrategyList(true);
  assert.match(text(h.byId('strategyListNotice')), /策略读取失败/);
  assert.match(text(h.byId('strategyList')), /错误率策略/);
  h.serve(async () => ({ ok: true, strategies: [], canWrite: true }));
  await h.api.loadStrategyList(true);
  assert.match(text(h.byId('strategyList')), /当前视角没有自定义策略/);
  assert.equal(text(h.byId('strategyListNotice')), '');
});

test('自定义策略深链等待启动身份，403 会撤下旧策略和写入口', async () => {
  const h = setup();
  h.context.obsAuthState = { me: null };
  await h.api.loadStrategyList(true); assert.equal(h.calls.length, 0);
  h.context.obsAuthState = { me: { user: { id: 'fixture-admin' }, admin: true } };
  await h.api.loadStrategyList(true);
  h.serve(async () => { throw Object.assign(new Error('strategy_access_denied'), { status: 403 }); });
  await h.api.loadStrategyList(true);
  assert.equal(text(h.byId('strategyList')), '');
  assert.equal(h.byId('strategyCreateBtn').hidden, true);
  assert.match(text(h.byId('strategyListNotice')), /没有读取策略的权限/);
});

test('非预设时长与重复间隔按原值回显和保存，空阈值不能保存为零', async () => {
  const h = setup(); await h.api.loadStrategyList(true); h.api.open(sample.id);
  assert.equal(h.byId('strategy-rule-0-duration').value, '185');
  assert.equal(h.byId('strategy-rule-0-interval').value, '7');
  assert.equal(h.byId('strategyChannel').value, 'slack');
  let payload: any;
  h.serve(async (_path, options) => { payload = JSON.parse(options!.body!); return { ok: true, strategy: { ...sample, ...payload } }; });
  await h.api.saveStrategy();
  assert.equal(payload.rules[0].durationSeconds, 185); assert.equal(payload.rules[0].sendIntervalMinutes, 7);
  assert.equal(payload.rules[0].noDataAlert, true); assert.equal(payload.notificationChannel, 'slack');
  h.api.open(sample.id);
  const threshold = h.byId('strategy-rule-0-threshold'); threshold.value = ''; await threshold.emit('input');
  const before = h.calls.length; await h.api.saveStrategy();
  assert.equal(h.calls.length, before);
  assert.match(text(h.byId('strategyEditorFeedback')), /有效阈值/);
  assert.equal(h.focused, threshold);
});

test('保存返回时保留后来输入的草稿，重复提交不产生第二次写入', async () => {
  const h = setup(); await h.api.loadStrategyList(true); h.api.open(sample.id);
  const write = deferred<any>(); h.serve(async () => write.promise);
  const saving = h.api.saveStrategy(); const before = h.calls.length;
  await h.api.saveStrategy(); assert.equal(h.calls.length, before);
  const name = h.byId('strategyName'); name.value = '继续编辑的名称'; await name.emit('input');
  write.resolve({ ok: true, strategy: sample }); await saving;
  assert.equal(h.byId('strategyName').value, '继续编辑的名称');
  assert.match(text(h.byId('strategyEditorFeedback')), /当前修改尚未保存/);
});

test('租户 owner 查看公共策略时只读，旧身份的迟到读取不能覆盖新范围', async () => {
  const h = setup();
  h.context.obsAuthState = { me: { user: { id: 'owner' }, admin: false, tenants: [{ tenantId: 'fixture-team', role: 'owner' }] } };
  h.tenant('fixture-team'); await h.api.loadStrategyList(true); h.api.open(sample.id);
  assert.equal(h.byId('strategySaveBtn'), null); assert.equal(h.byId('strategyName').disabled, true);
  const old = deferred<any>(); h.serve(async () => old.promise); const inFlight = h.api.loadStrategyList(true);
  h.tenant('other-team');
  h.serve(async () => ({ ok: true, strategies: [{ ...sample, id: 'new-scope', tenantId: 'other-team', name: '新范围策略' }], canWrite: true }));
  await h.api.loadStrategyList(true); old.resolve({ ok: true, strategies: [sample], canWrite: true }); await inFlight;
  assert.match(text(h.byId('strategyList')), /新范围策略/);
  assert.doesNotMatch(text(h.byId('strategyList')), /错误率策略/);
});

test('屏蔽窗口直接读取独立接口，故障保持未知，成功后按当前时钟区分生效、待开始和结束', async () => {
  const h = setup({ silence: true }), now = Date.now();
  const at = (offset: number) => new Date(now + offset * 60_000).toISOString();
  const windows = [
    { id: 1, alertKey: '', startsAt: at(-20), endsAt: at(-10), reason: '历史维护' },
    { id: 2, alertKey: 'disk-space', startsAt: at(20), endsAt: at(40), reason: '未来维护' },
    { id: 3, alertKey: 'nginx-5xx-log', startsAt: at(-5), endsAt: at(10), reason: '发布维护' },
  ];
  assert.equal(h.api.silenceStatus(windows[0], now), 'ended');
  assert.equal(h.api.silenceStatus(windows[1], now), 'pending');
  assert.equal(h.api.silenceStatus(windows[2], now), 'active');
  assert.equal(h.api.silenceStatus({ startsAt: 'unknown', endsAt: at(10) }, now), 'unknown');
  h.serve(async () => { throw new Error('maintenance_windows_unavailable'); });
  await h.api.loadSilenceWindows(true);
  assert.match(text(h.byId('silenceNotice')), /读取失败/);
  assert.doesNotMatch(text(h.byId('silenceList')), /没有.*屏蔽/);
  h.serve(async path => { assert.equal(path, '/api/ops/observability/maintenance-windows'); return { ok: true, windows }; });
  await h.api.loadSilenceWindows(true);
  assert.deepEqual(h.byId('silenceList').children.map(row => row.dataset.silenceId), ['3', '2']);
  assert.match(text(h.byId('silenceSummary')), /1 个生效中.*1 个待开始/);
  h.byId('silenceHistory').open = true;
  h.serve(async () => { throw new Error('unavailable'); });
  await h.api.loadSilenceWindows(true);
  assert.match(text(h.byId('silenceNotice')), /上次读取/);
  assert.equal(h.byId('silenceHistory').open, true);
  assert.match(text(h.byId('silenceList')), /发布维护.*生效中/);
});

test('屏蔽创建绑定原范围、防止重复提交，并保留提交期间新输入', async () => {
  const h = setup({ silence: true });
  h.serve(async () => ({ ok: true, windows: [] })); await h.api.loadSilenceWindows(true);
  h.byId('silenceScope').value = 'rule'; h.byId('silenceAlertKey').value = 'nginx-5xx-log';
  h.byId('silenceMinutes').value = '60'; h.byId('silenceReason').value = '发布维护';
  const write = deferred<any>(); let submitted: any;
  h.serve(async (_path, options) => {
    if (options?.method === 'POST') { submitted = JSON.parse(options.body!); return write.promise; }
    return { ok: true, windows: [] };
  });
  const creating = h.api.silenceCreateAction(), before = h.calls.length;
  await h.api.silenceCreateAction(); assert.equal(h.calls.length, before);
  h.byId('silenceReason').value = '下一段维护';
  const from = Date.now();
  write.resolve({ ok: true, window: { id: 9, ...submitted, startsAt: new Date(from).toISOString(), endsAt: new Date(from + 60 * 60_000).toISOString() } });
  await creating;
  assert.equal(submitted.alertKey, 'nginx-5xx-log'); assert.equal(submitted.minutes, 60);
  assert.equal(h.byId('silenceReason').value, '下一段维护');
  assert.match(text(h.byId('silenceFeedback')), /当前输入保留/);
  h.context.opsMemberMode = true;
  const calls = h.calls.length; await h.api.silenceCreateAction(); assert.equal(h.calls.length, calls);
});

test('屏蔽移除失败保留当前窗口，重试成功只移除指定记录', async () => {
  const h = setup({ silence: true }), now = Date.now();
  const windows = [1, 2].map(id => ({ id, alertKey: id === 1 ? '' : 'nginx-5xx-log', startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 60_000).toISOString(), reason: '合成维护' }));
  h.serve(async () => ({ ok: true, windows })); await h.api.loadSilenceWindows(true);
  const remove = h.byId('silenceList').children[0].querySelector('button')!;
  await remove.emit('click');
  assert.match(text(h.byId('silenceRemoveDialog')), /移除屏蔽窗口.*合成维护.*确认移除/);
  const cancel = h.byId('silenceRemoveDialog').querySelectorAll('button').find(button => button.textContent === '取消')!;
  await cancel.emit('click');
  h.serve(async () => { throw new Error('delete_unavailable'); });
  await h.api.silenceDeleteAction(1);
  assert.deepEqual(h.byId('silenceList').children.map(row => row.dataset.silenceId), ['1', '2']);
  assert.match(text(h.byId('silenceNotice')), /移除失败/);
  h.serve(async path => { assert.equal(path, '/api/ops/observability/maintenance-windows/1'); return { ok: true }; });
  await h.api.silenceDeleteAction(1);
  assert.deepEqual(h.byId('silenceList').children.map(row => row.dataset.silenceId), ['2']);
  assert.equal(text(h.byId('silenceNotice')), '');
});
