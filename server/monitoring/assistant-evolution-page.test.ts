import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { ASSISTANT_EVOLUTION_SCRIPT } from './assistant-evolution-page.js';
import { OPS_OBSERVABILITY_HTML } from './observability-page.js';

class MockElement {
  children: MockElement[] = [];
  parentNode: MockElement | null = null;
  attributes: Record<string, string> = {};
  listeners: Record<string, Function> = {};
  style: Record<string, string> = {};
  textContent = '';
  className = '';
  disabled = false;
  hidden = false;
  open = false;
  value = '';
  type = '';
  required = false;
  maxLength = 0;
  placeholder = '';
  constructor(public tag: string) {}
  get firstChild() {
    return this.children[0] ?? null;
  }
  appendChild(node: MockElement) {
    if (node.parentNode) node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
    this.children.push(node);
    node.parentNode = this;
    return node;
  }
  insertBefore(node: MockElement, before: MockElement | null) {
    if (node.parentNode) node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
    const idx = before ? this.children.indexOf(before) : -1;
    node.parentNode = this;
    if (idx < 0) this.children.push(node);
    else this.children.splice(idx, 0, node);
    return node;
  }
  replaceChild(next: MockElement, prev: MockElement) {
    const idx = this.children.indexOf(prev);
    if (idx >= 0) {
      this.children.splice(idx, 1, next);
      next.parentNode = this;
      prev.parentNode = null;
    }
    return prev;
  }
  cloneNode() {
    const copy = new MockElement(this.tag);
    copy.className = this.className;
    copy.textContent = this.textContent;
    copy.attributes = { ...this.attributes };
    return copy;
  }
  setAttribute(key: string, value: string) {
    this.attributes[key] = value;
  }
  addEventListener(key: string, fn: Function) {
    this.listeners[key] = fn;
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((n) => n !== this);
      this.parentNode = null;
    }
  }
  querySelector(selector: string): MockElement | null {
    const attr = selector.replace(/^\[|\]$/g, '');
    return all(this).find((n) => n.attributes[attr] !== undefined) ?? null;
  }
}

const all = (node: MockElement): MockElement[] => [node, ...node.children.flatMap(all)];
const textOf = (node: MockElement) => all(node).map((n) => n.textContent).join(' ');

function setup() {
  const root = new MockElement('div');
  const badge = new MockElement('span');
  const headerWrap = new MockElement('div');
  const runBtn = new MockElement('button');
  runBtn.textContent = '立即生成候选';
  headerWrap.appendChild(runBtn);

  const calls: Array<{ path: string; options?: any }> = [];
  const toasts: Array<{ msg: string; ok: boolean }> = [];
  let serve: (path: string, options?: any) => Promise<any> = async () => ({
    ok: true,
    readOnly: false,
    signals: [],
    signalStats: { totalTasks: 0, failedTasks: 0, notHelpfulTasks: 0, toolFailureObservations: 0 },
    overview: {
      revision: 1,
      initialVersionId: 'v0-id',
      activeVersionId: 'v0-id',
      activeVersionLabel: 'v0',
      candidateVersionId: null,
      runtimeEnabled: false,
      runtimeActive: false,
      activeRules: [],
      candidateVersion: null,
      latestReplay: null,
      benchmark: { caseCount: 0, rehearsalOnly: false, slices: { frozen: 0, adaptive: 0, holdout: 0 }, sources: {} },
      versions: [{ id: 'v0-id', label: 'v0', status: 'initial', ruleCount: 0, enabledRuleCount: 0, createdAt: '2026-12-01T00:00:00Z' }],
      rollbackTargets: [],
      decisions: [],
      effectiveness: { activeVersionHits: 0, activeCompletionRate: null, activeHelpfulRate: null, baselineCompletionRate: null, perRule: [] },
      counts: { acceptedRounds: 0, inheritedRounds: 0, activeRules: 0, enabledRules: 0, replays: 0, pendingCandidate: false },
      capabilities: { maxMatchedRulesPerTurn: 4, maxGuidanceCharsPerTurn: 2400 },
    },
  });

  const context = vm.createContext({
    apiHeaders: () => ({}),
    obsAuthState: { me: { user: { id: 'alice' }, admin: true } },
    state: { view: 'evolution' },
    $: (id: string) => {
      if (id === 'evolutionModuleContent') return root;
      if (id === 'evolutionCount') return badge;
      if (id === 'runEvolution') return headerWrap.children[0];
      return null;
    },
    make: (tag: string, cls = '') => {
      const node = new MockElement(tag);
      node.className = cls;
      return node;
    },
    add: (parent: MockElement, tag: string, cls: string, value = '') => {
      const node = new MockElement(tag);
      node.className = cls;
      node.textContent = value;
      parent.appendChild(node);
      return node;
    },
    learningNumber: (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0),
    learningPercent: (v: number | null) => (v == null ? '—' : (v * 100).toFixed(1) + '%'),
    when: (v: unknown) => String(v ?? '—'),
    toast: (msg: string, ok = true) => toasts.push({ msg, ok }),
    renderLearningModules() {},
    setView() {},
    loadAll: async () => {},
    applyAuthMode: (me: any) => {
      context.obsAuthState.me = me;
    },
    request: async (path: string, options?: any) => {
      calls.push({ path, options });
      return serve(path, options);
    },
  });

  vm.runInContext(
    ASSISTANT_EVOLUTION_SCRIPT +
      ';globalThis.aevo={state:aevoState,load:aevoLoad,render:aevoRender,mutate:aevoMutate};',
    context,
  );
  return { root, badge, headerWrap, calls, toasts, context, aevo: context.aevo, serve: (fn: typeof serve) => { serve = fn; } };
}

test('assembled HTML compiles cleanly and mounts assistant evolution above collapsed legacy worker', () => {
  const html = OPS_OBSERVABILITY_HTML;
  assert.match(html, /平台助手自进化引擎/);
  assert.match(html, /可验证进化实验/);
  assert.match(html, /兼容视图：旧版每日代码进化 Worker/);
  for (const match of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
    new vm.Script(match[1]);
    new Function(match[1]);
  }
});

test('assistant evolution UI loads overview, isolates delayed responses across identity switches, and enforces read-only guards', async () => {
  const h = setup();
  await h.aevo.load(true);
  assert.equal(h.calls[0].path, '/api/ops/observability/evolution/playbooks/overview');
  assert.match(textOf(h.root), /平台助手自进化引擎/);
  assert.match(textOf(h.root), /基线待激活 · v0/);

  // Delayed response from Alice must never leak into Bob after identity switch.
  let release: (v: any) => void = () => {};
  h.serve(() => new Promise((resolve) => { release = resolve; }));
  const pending = h.aevo.load(true);
  h.context.applyAuthMode({ user: { id: 'bob' }, admin: true });
  release({
    overview: {
      revision: 9,
      activeVersionLabel: 'v9-alice-private',
      runtimeActive: true,
      activeRules: [],
      versions: [],
      rollbackTargets: [],
      effectiveness: { perRule: [] },
      counts: { enabledRules: 1, activeRules: 1, inheritedRounds: 1, replays: 1, pendingCandidate: false },
      capabilities: { maxMatchedRulesPerTurn: 4, maxGuidanceCharsPerTurn: 2400 },
    },
    signals: [],
  });
  await pending;
  assert.equal(h.aevo.state.overview, null);
  assert.doesNotMatch(textOf(h.root), /v9-alice-private/);

  // Read-only disables mutation buttons while keeping refresh & dry-run simulator enabled.
  h.serve(async () => ({
    readOnly: true,
    signals: [],
    signalStats: { totalTasks: 0, failedTasks: 0, notHelpfulTasks: 0, toolFailureObservations: 0 },
    overview: {
      revision: 1,
      initialVersionId: 'v0-id',
      activeVersionId: 'v0-id',
      activeVersionLabel: 'v0',
      candidateVersionId: null,
      runtimeEnabled: false,
      runtimeActive: false,
      activeRules: [],
      candidateVersion: null,
      latestReplay: null,
      benchmark: { caseCount: 0, rehearsalOnly: false, slices: { frozen: 0, adaptive: 0, holdout: 0 }, sources: {} },
      versions: [],
      rollbackTargets: [],
      effectiveness: { perRule: [] },
      counts: { enabledRules: 0, activeRules: 0, inheritedRounds: 0, replays: 0, pendingCandidate: false },
      capabilities: { maxMatchedRulesPerTurn: 4, maxGuidanceCharsPerTurn: 2400 },
    },
  }));
  await h.aevo.load(true);
  const rehearsalBtn = all(h.root).find((n) => n.textContent === '加载运维演练集生成候选（演示沙箱）')!;
  const simBtn = all(h.root).find((n) => n.textContent === '试跑匹配')!;
  assert.equal(rehearsalBtn.disabled, true);
  assert.equal(simBtn.disabled, false);
});

test('header primary #runEvolution trigger invokes assistant evolution proposal instead of dead 410 redirect', async () => {
  const h = setup();
  await h.aevo.load(true);
  const beforePosts = h.calls.filter((c) => c.options?.method === 'POST').length;
  h.headerWrap.children[0].listeners.click();
  await new Promise((r) => setImmediate(r));
  const postCall = h.calls.find((c) => c.options?.method === 'POST' && c.path.endsWith('/propose'));
  assert.ok(postCall, 'primary header button should trigger /propose');
  assert.equal(beforePosts, 0);
});
