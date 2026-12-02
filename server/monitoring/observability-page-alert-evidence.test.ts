/** Runs shipped alert drawers against a safe DOM and deferred evidence API. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { OPS_OBSERVABILITY_SCRIPT_A } from './observability-page-script-a.js';
import { OPS_OBSERVABILITY_SCRIPT_C } from './observability-page-script-c.js';
import { OPS_OBSERVABILITY_HTML } from './observability-page.js';
import { OPS_OBSERVABILITY_ALERT_EVIDENCE_SCRIPT, OPS_OBSERVABILITY_ALERT_EVIDENCE_STYLE } from './observability-page-alert-evidence.js';
import { OPS_OBSERVABILITY_TOKEN_BUDGET_SCRIPT } from './observability-page-token-budget.js';
import { OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT } from './observability-page-signal-logs.js';
import { OPS_OBSERVABILITY_RULES_WORKSPACE_SCRIPT } from './observability-page-rules-workspace.js';

class Node {
  children: Node[] = []; parentNode: Node | null = null; textContent = ''; id = ''; type = ''; className = '';
  style = { setProperty() {} }; dataset: Record<string, string> = {}; attributes: Record<string, string> = {};
  listeners: Record<string, Array<() => unknown>> = {};
  get firstElementChild() { return this.children[0] ?? null; }
  get isConnected(): boolean { return this.tagName === 'BODY' || !!this.parentNode?.isConnected; }
  classList = {
    contains: (name: string) => this.className.split(' ').includes(name),
    add: (name: string) => { this.className += ' ' + name; },
    remove: (name: string) => { this.className = this.className.split(' ').filter(item => item !== name).join(' '); },
  };
  constructor(readonly tagName: string) {}
  value = '';
  get options() { return this.children; }
  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(node => node !== this);
    this.parentNode = null;
  }
  appendChild(child: Node) { child.parentNode = this; this.children.push(child); return child; }
  replaceChildren(...children: Node[]) { this.children.forEach(child => { child.parentNode = null; }); this.children = []; children.forEach(child => this.appendChild(child)); }
  setAttribute(name: string, value: unknown) { this.attributes[name] = String(value); }
  addEventListener(name: string, fn: () => unknown) { (this.listeners[name] ||= []).push(fn); }
  set innerHTML(_value: string) { throw new Error('Alert evidence must use safe DOM'); }
}
const all = (node: Node): Node[] => [node, ...node.children.flatMap(all)];
const text = (node: Node): string => all(node).map(item => item.textContent).join(' ');
const button = (node: Node, label: string) => all(node).find(item => item.tagName === 'BUTTON' && item.textContent === label)!;
const at = '2026-10-15T09:43:57.000Z';
const evidence = (marker = 'account-a') => ({
  applicability: 'business', windowStart: '2026-10-15T09:33:57.000Z', windowEnd: at,
  eventCount: 6, runCount: 2, totalGroups: 3,
  groups: [{ accountId: marker, appVersion: '1.4.6', clientType: 'desktop', module: 'agent/tool', failureCount: 6, runCount: 2 }],
  samples: [{ eventId: 'event-a', occurredAt: at, accountId: marker, appVersion: '1.4.6', clientType: 'desktop', module: 'agent/tool', toolName: 'device_file_download_to_local', failureCategory: 'permission_denied', failureDetail: '<script>sample detail</script>' }],
});

function harness(key = 'tool-failure-repeat') {
  const body = new Node('BODY');
  const make = (tag: string, cls = '', value: unknown = '') => { const node = new Node(tag.toUpperCase()); node.className = cls; node.textContent = String(value ?? ''); return node; };
  const add = (parent: Node, tag: string, cls = '', value: unknown = '') => parent.appendChild(make(tag, cls, value));
  const def = { key, title: key === 'llm-token-budget' ? 'LLM token 消耗超预算' : '工具调用连续失败', category: 'metric' };
  const state = { config: { definitions: [def], rules: { [def.key]: { enabled: true, openAfter: 2, resolveAfter: 2 } } }, overview: { notifications: [] }, pendingAlertDetail: null as string | null, pendingAlertEvidenceAt: null as string | null };
  const calls: string[] = []; const openedEvents: unknown[] = []; const openedRuns: unknown[][] = []; let tenant = '';
  let serve: (path: string) => unknown = () => ({ ok: true, alertKey: def.key, occurredAt: at, evidence: evidence() });
  const context = vm.createContext({
    document: { body, createElementNS: (_namespace: string, tag: string) => make(tag), getElementById: (id: string) => all(body).find(node => node.id === id) ?? null },
    make, add, state, URLSearchParams,
    OpsUI: { dialog(options: { id: string }) { const shell = make('div'); shell.id = options.id; shell.appendChild(make('div')); Object.assign(shell, { opsui: { open() { shell.classList.add('open'); }, close() { shell.classList.remove('open'); } } }); return { shell }; } },
    checkStatus: () => ({ status: 'healthy', summary: '当前已恢复', checkedAt: at }),
    statusNames: { healthy: '正常' }, dataSourceName: () => 'RDK 运营遥测', when: (value: unknown) => String(value ?? '—'),
    fmt: (value: number) => value.toLocaleString('en-US'),
    conditionText: () => '阈值', criticalText: () => '', channelLabel: () => '飞书', resolvedChannel: () => 'feishu', channelConfigured: () => true, ruleAuthor: () => '内置',
    overviewIncidents: () => [], buildTable: () => make('table'), setView() {}, toast() {},
    adminTenantQuery: () => tenant ? '&tenant=' + tenant : '',
    obsActiveTenant: () => tenant,
    async request(path: string) { calls.push(path); return serve(path); },
    openOpsEventDetail(event: unknown) { openedEvents.push(event); },
    openAlertRunDrilldown(...args: unknown[]) { openedRuns.push(args); return true; },
  });
  const drawerCode = OPS_OBSERVABILITY_SCRIPT_A.slice(OPS_OBSERVABILITY_SCRIPT_A.indexOf('      function ensureAlertDetailDrawer'), OPS_OBSERVABILITY_SCRIPT_A.indexOf("      let icScope="));
  vm.runInContext(OPS_OBSERVABILITY_RULES_WORKSPACE_SCRIPT + '\n' + drawerCode + '\n' + OPS_OBSERVABILITY_ALERT_EVIDENCE_SCRIPT + '\n' + OPS_OBSERVABILITY_TOKEN_BUDGET_SCRIPT + '\n globalThis.ops={openAlertDetail,closeAlertDetail,consumePendingAlertDetail,consumePendingRemediate,queueAlertEvidenceHash:typeof queueAlertEvidenceHash===\'function\'?queueAlertEvidenceHash:null};', context);
  const ops = context.ops as { openAlertDetail(definition: { key: string; title: string; category: string }, at?: string | null, options?: { point?: string; hours?: number; incidentStartedAt?: string }): void; closeAlertDetail(): void; consumePendingAlertDetail(): void; consumePendingRemediate(): void; queueAlertEvidenceHash(raw: string): void };
  return { body, def, state, ops, calls, openedEvents, openedRuns, context, make, add, serve(fn: typeof serve) { serve = fn; }, tenant(value: string) { tenant = value; }, scope(kind: string) { Object.assign(context, { opsMemberMode: kind === 'member', opsTenantMode: kind === 'token', opsTenantToken: kind === 'token' ? 'fixture-token' : '' }); }, async flush() { await Promise.resolve(); await Promise.resolve(); } };
}

test('An active overview incident never offers logs from a previous occurrence', async () => {
  const h = harness('nginx-5xx-log');
  vm.runInContext(OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT, h.context);
  const currentSnapshot = { ok: true, alertKey: h.def.key, occurredAt: at, evidence: { ...evidence(), applicability: 'infrastructure' } };
  h.serve(() => ({ ...currentSnapshot, occurredAt: '2026-10-14T09:43:57.000Z' }));
  h.ops.openAlertDetail(h.def, null, { incidentStartedAt: '2026-10-15T09:43:00.000Z' });
  await h.flush();
  assert.match(text(h.body), /本轮告警暂无可用证据/);
  assert.equal(button(h.body, '查看对应 5xx 日志'), undefined);
  h.serve(() => currentSnapshot);
  await button(h.body, '重试读取').listeners.click[0]();
  assert.ok(button(h.body, '查看对应 5xx 日志'));
});

for (const changedIdentity of [false, true]) {
  test('5xx log return restores exact alert evidence only for the originating identity: ' + changedIdentity, async () => {
    const h = harness('nginx-5xx-log');
    const filterValues = new Map([
      ['signalLogService', 'prior-service'], ['signalLogOwner', 'prior-owner'],
      ['signalLogSeverity', '13'], ['signalLogMinutes', '60'],
    ]);
    for (const [id, value] of filterValues) {
      const select = h.add(h.body, 'select');
      select.id = id;
      select.value = value;
      h.add(select, 'option').value = value;
    }
    const url = { hash: '#alerts/center' };
    const views: string[] = [];
    Object.assign(h.context, {
      Option: class extends Node {
        constructor(text: string, value: string) { super('OPTION'); this.textContent = text; this.value = value; }
      },
      location: url,
      history: { pushState(_state: unknown, _unused: string, next: string) { url.hash = next; } },
      setView(view: string) { views.push(view); Object.assign(h.state, { viewSource: view }); },
      $: (id: string) => all(h.body).find(node => node.id === id),
    });
    Object.assign(h.state, { view: 'alerts', viewSource: 'alerts/center' });
    vm.runInContext(OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT, h.context);
    h.serve(() => ({ ok: true, alertKey: h.def.key, occurredAt: at, evidence: { ...evidence(), applicability: 'infrastructure' } }));
    h.ops.openAlertDetail(h.def);
    await h.flush();
    button(h.body, '查看对应 5xx 日志').listeners.click[0]();
    assert.equal(url.hash, '#signals/logs');
    const originalRequestCount = h.calls.length;
    if (changedIdentity) h.tenant('new-tenant');
    const restored = vm.runInContext("restoreAlertLogDrilldownFromHash('alerts/center')", h.context);
    assert.equal(restored, !changedIdentity);
    await h.flush();
    if (changedIdentity) {
      assert.equal(h.calls.length, originalRequestCount);
      assert.deepEqual(views, ['signals/logs']);
    } else {
      assert.deepEqual(views, ['signals/logs', 'alerts/center']);
      assert.equal(h.calls.at(-1), '/api/ops/observability/alerts/nginx-5xx-log/evidence?at=' + encodeURIComponent(at));
      for (const [id, value] of filterValues) assert.equal(all(h.body).find(node => node.id === id)?.value, value);
    }
  });
}

test('Token evidence keeps historical occurrence separate from the selected peak and drills to the exact contributor window', async () => {
  const h = harness('llm-token-budget');
  const peak = { at: '2026-10-15T08:43:57.000Z', windowStart: '2026-10-14T08:43:57.000Z', windowEnd: '2026-10-15T08:48:57.000Z', totalTokens: 135_000_000, runCount: 55 };
  const latest = { ...peak, at, windowEnd: at, totalTokens: 50_000_000 };
  const run = { runRef: 'run-evidence', locator: 'signed-locator', environment: 'production', startedAt: peak.at, tokens: 30_000_000 };
  h.serve(path => ({ ok: true, occurredAt: at, evidence: evidence(), tokenBudget: {
    objectId: 'service/rdkstudio-web', windowMinutes: 1440, warningThreshold: 70_000_000, criticalThreshold: 120_000_000,
    thresholdSource: 'current-config', points: [{ ...peak, at: '2026-10-15T07:43:57.000Z', totalTokens: null }, peak, latest],
    selected: path.includes('point=') ? { ...peak, topRuns: [run] } : { ...latest, topRuns: [] },
  } }));
  h.ops.openAlertDetail(h.def, at, { hours: 2 }); await h.flush();
  assert.match(text(h.body), /Token 消耗趋势.*135,000,000.*预警 70,000,000.*严重 120,000,000/);
  assert.doesNotMatch(text(h.body), /失败事件样本/);
  assert.equal(new URL(h.calls[0], 'https://example.com').searchParams.get('at'), at);
  all(h.body).find(item => item.classList.contains('token-budget-peak'))!.listeners.click[0](); await h.flush();
  const query = new URL(h.calls[1], 'https://example.com').searchParams;
  assert.equal(query.get('at'), at); assert.equal(query.get('point'), peak.at); assert.equal(query.get('hours'), '2');
  assert.match(text(h.body), /峰值窗口.*service\/rdkstudio-web.*135,000,000 tokens.*run-evidence/s);
  button(h.body, '查看 Run').listeners.click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(h.openedRuns[0].slice(0, 2))), [
    { objectId: 'service/rdkstudio-web', windowStart: peak.windowStart, windowEnd: peak.windowEnd }, run,
  ]);
  (h.openedRuns[0][2] as () => void)(); await h.flush();
  assert.equal(h.calls[2], h.calls[1]);
});

test('Token budget trends are only requested from the platform view', async () => {
  const h = harness('llm-token-budget');
  h.tenant('team-b'); h.ops.openAlertDetail(h.def, at); await h.flush();
  assert.doesNotMatch(h.calls[0], /view=token-budget/);
  assert.doesNotMatch(text(h.body), /Token 消耗趋势/);
});

test('Tool failure group selection and Run return retain the exact snapshot and group', async () => {
  const h = harness();
  const groups = [
    { id: 'a', tool: 'exec', reason: 'execution_failed', failures: 6, runs: 1 },
    { id: 'b', tool: 'exec', reason: 'not_found', failures: 1, runs: 1 },
  ];
  const run = { runRef: 'run-fixture', failures: 1, failureAt: at, locator: 'protected-locator' };
  h.serve(path => {
    const group = new URL(path, 'https://example.com').searchParams.get('group');
    return { occurredAt: at, evidence: evidence(), toolFailures: {
      objectId: 'service/rdkstudio-web', windowStart: evidence().windowStart, windowEnd: at,
      groups, totalGroups: 2, selected: group ? { ...groups[1], items: [run] } : null,
    } };
  });
  h.ops.openAlertDetail(h.def); await h.flush();
  assert.match(text(h.body), /exec · execution_failed.*6 次失败调用.*exec · not_found.*1 次失败调用/);
  const group = all(h.body).find(node => node.tagName === 'BUTTON' && text(node).includes('exec · not_found'))!;
  group.listeners.click[0](); await h.flush();
  const query = new URL(h.calls[1], 'https://example.com').searchParams;
  assert.equal(query.get('at'), at); assert.equal(query.get('group'), 'b');
  button(h.body, '查看 Run').listeners.click[0]();
  assert.equal(h.openedRuns[0][1], run);
  (h.openedRuns[0][2] as () => void)(); await h.flush();
  assert.equal(h.calls[2], h.calls[1]);
});

test('Skill evidence pins the snapshot when selecting a low point without linked Runs', async () => {
  const h = harness('north-star-skill-hit-rate');
  const low = { at: '2026-10-14T09:43:57.000Z', windowStart: '2026-10-07T09:43:57.000Z', windowEnd: '2026-10-14T09:43:57.000Z', samples: 100, hits: 56, rate: 56 };
  const latest = { ...low, at, windowEnd: at, hits: 64, rate: 64 };
  h.serve(path => ({ occurredAt: at, skillHit: {
    objectId: 'service/d-obs', warning: 65, critical: 55, minSamples: 30,
    points: [low, latest], selected: path.includes('point=') ? { ...low, linked: 0, runs: [] } : null,
  } }));
  h.ops.openAlertDetail(h.def); await h.flush();
  const point = all(h.body).find(node => node.tagName === 'BUTTON' && node.textContent.startsWith('查看低点'))!;
  point.listeners.click[0](); await h.flush();
  const query = new URL(h.calls[1], 'https://example.com').searchParams;
  assert.equal(query.get('at'), at); assert.equal(query.get('point'), low.at);
  assert.match(text(h.body), /44 条未命中.*44 条缺少可用 Run 关联/);
  assert.equal(h.openedRuns.length, 0);
});

test('Historical deep link retains occurrence time; recovered alerts show the original account, client, version, module and counts', async () => {
  const h = harness();
  h.ops.queueAlertEvidenceHash('alert=tool-failure-repeat&at=' + encodeURIComponent(at));
  assert.equal(h.state.pendingAlertDetail, h.def.key); assert.equal(h.state.pendingAlertEvidenceAt, at);
  h.ops.consumePendingAlertDetail(); await h.flush();
  assert.match(h.calls[0], /alerts\/tool-failure-repeat\/evidence\?view=tool-failures&at=2026-10-15T09%3A43%3A57\.000Z$/);
  assert.equal(h.state.pendingAlertEvidenceAt, null);
  const content = text(h.body);
  for (const value of ['本次告警证据', '发生时窗口', '当前已恢复', 'account-a', '1.4.6', '桌面客户端', 'agent/tool', '6 条失败记录', '2 个独立 Run', '3 组', 'device_file_download_to_local', 'permission_denied', '<script>sample detail</script>']) assert.ok(content.includes(value), 'missing ' + value);
  assert.match(content, /展示 1.*共 3/); assert.match(content, /样本.*1.*6/);
  button(h.body, '查看事件详情').listeners.click[0]();
  assert.equal(h.openedEvents.length, 1); assert.equal((h.openedEvents[0] as { id: string }).id, 'event-a');
});

test('Legacy deep links and ordinary rule clicks read latest evidence without account or version URL fields', async () => {
  const h = harness(); h.ops.queueAlertEvidenceHash('alert=tool-failure-repeat'); h.ops.consumePendingAlertDetail(); await h.flush();
  assert.equal(h.calls[0], '/api/ops/observability/alerts/tool-failure-repeat/evidence?view=tool-failures');
  assert.match(text(h.body), /最近告警证据/);
  h.ops.closeAlertDetail(); h.ops.openAlertDetail(h.def); await h.flush();
  assert.equal(h.calls.length, 2); assert.ok(h.calls.every(path => !path.includes('account') && !path.includes('1.4.6')));
});

test('Both initial URL and hash changes queue the occurrence snapshot in the shipped page', () => {
  assert.equal((OPS_OBSERVABILITY_SCRIPT_C.match(/queueAlertEvidenceHash\(/g) || []).length, 2);
  assert.ok(OPS_OBSERVABILITY_HTML.includes(OPS_OBSERVABILITY_ALERT_EVIDENCE_SCRIPT));
  assert.ok(OPS_OBSERVABILITY_HTML.includes(OPS_OBSERVABILITY_ALERT_EVIDENCE_STYLE));
});

test('Missing historical snapshot has a distinct explanation and retry; infrastructure fields are explicitly inapplicable', async () => {
  const h = harness(); h.serve(() => ({ ok: true, alertKey: h.def.key, occurredAt: at, evidence: null }));
  h.ops.openAlertDetail(h.def, at); await h.flush();
  assert.match(text(h.body), /没有保存.*历史.*快照/); assert.ok(button(h.body, '重试读取'));
  h.serve(() => ({ ok: true, evidence: { ...evidence(), applicability: 'infrastructure', groups: [], totalGroups: 0, samples: [] } }));
  await button(h.body, '重试读取').listeners.click[0](); await h.flush();
  assert.match(text(h.body), /基础设施.*账号.*客户端.*不适用/);
});

test('Business fields absent from telemetry say unreported and preserve each real client type', async () => {
  const h = harness(); h.serve(() => ({ ok: true, evidence: { ...evidence(), totalGroups: 5, groups: ['web-cloud', 'miniapp', 'web-self-host', 'local-dev', null].map(clientType => ({ accountId: null, appVersion: null, clientType, module: 'client', failureCount: 2, runCount: 1 })) } }));
  h.ops.openAlertDetail(h.def); await h.flush();
  for (const label of ['网页云端', '小程序', '自部署网页', '本地开发', '未上报']) assert.ok(text(h.body).includes(label));
});

for (const staleAfter of ['close', 'new-rule', 'tenant'] as const) {
  test(`Evidence responses cannot mutate a drawer after ${staleAfter}`, async () => {
    const h = harness(); let resolve!: (value: unknown) => void;
    h.serve(() => new Promise(done => { resolve = done; })); h.ops.openAlertDetail(h.def, at);
    if (staleAfter === 'close') h.ops.closeAlertDetail();
    if (staleAfter === 'new-rule') { const otherDef = { ...h.def, key: 'other-alert' }; h.state.config.rules[otherDef.key] = { enabled: true, openAfter: 2, resolveAfter: 2 }; h.serve(() => ({ ok: true, evidence: evidence('current-marker') })); h.ops.openAlertDetail(otherDef); await h.flush(); }
    if (staleAfter === 'tenant') h.tenant('tenant-b');
    resolve({ ok: true, evidence: evidence('stale-marker') }); await h.flush();
    assert.doesNotMatch(text(h.body), /stale-marker/);
    if (staleAfter === 'new-rule') assert.match(text(h.body), /current-marker/);
  });
}

test('Evidence load failure offers retry and successful retry replaces the error', async () => {
  const h = harness(); h.serve(() => { throw new Error('unavailable'); }); h.ops.openAlertDetail(h.def); await h.flush();
  assert.match(text(h.body), /告警证据加载失败/); assert.ok(button(h.body, '重试读取'));
  h.serve(() => ({ ok: true, evidence: evidence('retry-marker') })); await button(h.body, '重试读取').listeners.click[0](); await h.flush();
  assert.match(text(h.body), /retry-marker/); assert.doesNotMatch(text(h.body), /告警证据加载失败/);
});


test('The real request helper 404 error is presented as missing history, with the occurrence time retained on retry', async () => {
  const h = harness(); h.serve(() => { const error = new Error('alert_evidence_not_found'); Object.assign(error, { status: 404 }); throw error; });
  h.ops.openAlertDetail(h.def, at); await h.flush();
  assert.match(text(h.body), /没有保存.*历史.*快照/); assert.doesNotMatch(text(h.body), /告警证据加载失败/);
  await button(h.body, '重试读取').listeners.click[0](); await h.flush();
  assert.equal(h.calls.length, 2); assert.ok(h.calls.every(path => path.includes('at=' + encodeURIComponent(at))));
});

for (const invalidAt of ['invalid-time', '']) {
  test(`An invalid occurrence locator ${JSON.stringify(invalidAt)} never reads a different latest snapshot`, async () => {
    const h = harness(); h.ops.queueAlertEvidenceHash('alert=tool-failure-repeat&at=' + encodeURIComponent(invalidAt));
    assert.equal(h.state.pendingAlertEvidenceAt, invalidAt);
    h.ops.consumePendingAlertDetail(); await h.flush();
    assert.equal(h.calls.length, 0); assert.match(text(h.body), /告警发生时间无效/); assert.doesNotMatch(text(h.body), /account-a/);
  });
}

for (const staleAfter of ['close', 'new-rule', 'tenant'] as const) {
  test(`Late evidence failure cannot replace the current state after ${staleAfter}`, async () => {
    const h = harness(); let reject!: (error: unknown) => void;
    h.serve(() => new Promise((_done, fail) => { reject = fail; })); h.ops.openAlertDetail(h.def, at);
    if (staleAfter === 'close') h.ops.closeAlertDetail();
    if (staleAfter === 'new-rule') { h.serve(() => ({ ok: true, evidence: evidence('current-marker') })); h.ops.openAlertDetail(h.def); await h.flush(); }
    if (staleAfter === 'tenant') h.tenant('tenant-b');
    reject(new Error('unavailable')); await h.flush();
    assert.doesNotMatch(text(h.body), /告警证据加载失败/);
    if (staleAfter === 'new-rule') assert.match(text(h.body), /current-marker/);
  });
}

for (const invalidAt of ['2026-02-30T08:00:00Z', 'October 15, 2026 17:43:57', '2026-10-15']) {
  test(`Invalid timestamp ${invalidAt} is never normalized into a different snapshot locator`, async () => {
    const h = harness(); h.serve(() => { throw new Error('invalid_alert_evidence_time'); });
    h.ops.queueAlertEvidenceHash('alert=tool-failure-repeat&at=' + encodeURIComponent(invalidAt));
    assert.equal(h.state.pendingAlertEvidenceAt, invalidAt);
    h.ops.consumePendingAlertDetail(); await h.flush();
    assert.ok(h.calls.every(path => new URL(path, 'https://example.com').searchParams.get('at') === invalidAt));
    assert.match(text(h.body), /告警发生时间无效/); assert.doesNotMatch(text(h.body), /account-a|告警证据加载失败/);
  });
}

test('Selected tenant evidence remains visible but never offers a platform-only event detail path', async () => {
  const h = harness(); h.tenant('tenant-scoped'); h.ops.openAlertDetail(h.def, at); await h.flush();
  assert.match(text(h.body), /account-a|permission_denied/);
  assert.equal(all(h.body).filter(item => item.tagName === 'BUTTON' && item.textContent === '查看事件详情').length, 0);
  assert.match(text(h.body), /当前租户.*样本证据.*平台视图/);
  assert.ok(h.calls[0].endsWith('&tenant=tenant-scoped'));
});


for (const scope of ['member', 'token']) {
  test(`${scope} scope keeps visible samples without the platform-only detail button`, async () => {
    const h = harness(); h.scope(scope); h.ops.openAlertDetail(h.def); await h.flush();
    assert.match(text(h.body), /account-a/);
    assert.equal(all(h.body).filter(item => item.tagName === 'BUTTON' && item.textContent === '查看事件详情').length, 0);
    assert.match(text(h.body), /当前租户.*样本证据/);
  });
}

test('A reconstructed historical window explicitly states its provenance and save time', async () => {
  const h = harness(); const capturedAt = '2026-10-15T10:30:00.000Z';
  h.serve(() => ({ ok: true, occurredAt: at, evidence: { ...evidence(), source: 'historical-reconstruction', capturedAt } }));
  h.ops.openAlertDetail(h.def, at); await h.flush();
  assert.match(text(h.body), /根据原始失败记录回溯生成/); assert.ok(text(h.body).includes('保存时间：' + capturedAt));
});

test('Alert evidence drawer renders saved metricSnapshot curve with safe SVG DOM for both infra and business rules', async () => {
  const h = harness('node-memory-pressure');
  h.serve(() => ({
    ok: true,
    alertKey: 'node-memory-pressure',
    occurredAt: at,
    evidence: {
      ...evidence(),
      applicability: 'infrastructure',
      groups: [],
      samples: [],
      metricSnapshot: {
        title: '主机内存使用率',
        unit: '%',
        windowLabel: '近 1 小时',
        source: 'prometheus',
        points: [
          { t: '2026-10-15T09:00:00.000Z', v: 74.2 },
          { t: '2026-10-15T09:20:00.000Z', v: 86.5 },
          { t: '2026-10-15T09:40:00.000Z', v: 92.1 },
        ],
        threshold: 90,
        criticalThreshold: 95,
        promql: 'max(100*(1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes))',
        windowMinutes: 60,
      },
    },
  }));
  const views: string[] = [];
  Object.assign(h.context, { setView(route: string) { views.push(route); } });
  h.ops.openAlertDetail(h.def, at);
  await h.flush();
  const svgs = all(h.body).filter((item) => item.tagName === 'SVG');
  assert.equal(svgs.length, 1, '应安全渲染 1 个 SVG 曲线图');
  assert.ok(text(h.body).includes('主机内存使用率'));
  assert.ok(text(h.body).includes('92.1%'));
  assert.ok(text(h.body).includes('预警 90%'));
  assert.ok(text(h.body).includes('严重 95%'));
  const liveBtn = button(h.body, '打开实时查询 →');
  assert.ok(liveBtn, '曲线快照携带 promql 时应提供直达实时查询按钮');
  liveBtn.listeners.click[0]();
  assert.ok(views.at(-1)?.startsWith('signals/promql?query='), `应跳转 signals/promql，实际：${views.at(-1)}`);
});

test('Custom PromQL strategy #alert=strat-... routes to alerts/strategies and #remediate expands overviewDiagnostics', () => {
  const h = harness('node-memory-pressure');
  const views: string[] = [];
  let scrolled = false;
  const details = h.add(h.body, 'details') as Node & { open?: boolean };
  details.id = 'overviewDiagnostics';
  details.open = false;
  const rem = h.add(details, 'section') as Node & { scrollIntoView?: () => void };
  rem.id = 'remediationSection';
  rem.scrollIntoView = () => { scrolled = true; };
  Object.assign(h.context, {
    $: (id: string) => all(h.body).find((node) => node.id === id) ?? null,
    setView(route: string) { views.push(route); },
  });

  h.ops.queueAlertEvidenceHash('alert=strat-s42-deadbeef');
  h.ops.consumePendingAlertDetail();
  assert.equal(views.at(-1), 'alerts/strategies?strategy=s42');
  assert.equal((h.state as Record<string, unknown>).pendingStrategyId, 's42');

  (h.state as Record<string, unknown>).pendingRemediate = 'internal-health';
  h.ops.consumePendingRemediate();
  assert.equal(views.at(-1), 'overview');
  assert.equal(details.open, true, '定位自愈区块前必须先展开折叠的 overviewDiagnostics');
  assert.equal(scrolled, true, '展开后应滚动到 remediationSection');
});
