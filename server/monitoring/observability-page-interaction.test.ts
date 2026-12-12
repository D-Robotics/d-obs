/**
 * 页面交互级测试：不引 DOM 框架，用 vm + 手写最小 DOM 桩执行「页面壳实际拼装的
 * 全部脚本」（剥离单个 IIFE 包装后，函数声明成为上下文全局，参数驱动的 render
 * 函数可直接调用；事件处理器通过桩元素真实触发）。
 *
 * 三层保证：
 *  1. 求值即冒烟——真实脚本在 DOM 桩中完整求值不抛错；
 *  2. 渲染结构断言——给定夹具数据，render 函数产出的 DOM 树结构与文案正确；
 *  3. 运行时安全守卫——全流程 innerHTML 零写入（textContent 纪律的运行时证明，
 *     语法测试管不到的动态路径由这条兜住）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';

import { OPS_OBSERVABILITY_HTML } from './observability-page.js';
import { COLLECTION_WORKSPACE_HTML } from './collection-workspace-page.js';
import { DATA_CENTER_WORKSPACE_HTML } from './data-center-page.js';
import {
  INCIDENT_OPERATOR_ACTIONS,
  INCIDENT_STATUSES,
  canIncidentTransition,
  incidentActionsFor,
  incidentLifecycleDefinition,
  type IncidentOperatorAction,
} from './incident-lifecycle.js';
import { sealTrailRecord, TRAIL_GENESIS } from './loop-trail-chain.js';

function extractScript(): string {
  const blocks = [...OPS_OBSERVABILITY_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (m) => m[1],
  );
  return blocks.join('\n');
}

interface StubNode {
  tagName: string;
  children: StubNode[];
  textContent: string;
  value: string;
  type: string;
  href: string;
  id: string;
  title: string;
  disabled: boolean;
  parentNode: StubNode | null;
  attrs: Record<string, string>;
  style: Record<string, unknown>;
  listeners: Record<string, Array<(e?: unknown) => unknown>>;
  appendChild(child: StubNode): StubNode;
  insertBefore(child: StubNode, reference: StubNode | null): StubNode;
  removeChild(child: StubNode): StubNode;
  remove(): void;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  addEventListener(type: string, fn: (e?: unknown) => unknown): void;
  dispatch(type: string): Promise<void>;
  click(): void;
  focus(): void;
  classList: {
    add(...cs: string[]): void;
    remove(...cs: string[]): void;
    contains(c: string): boolean;
    toggle(c: string, force?: boolean): boolean;
  };
}

interface Harness {
  obs: Record<string, unknown>;
  body: StubNode;
  innerHTMLWrites: string[];
  fetchCalls: Array<{ url: string; method: string; body?: string }>;
  confirmCalls: string[];
  setConfirm(v: boolean): void;
  setJsonResponse(value: unknown): void;
  setIdNull(id: string): void;
  asyncErrors: Error[];
  text(node: StubNode): string;
  all(node: StubNode): StubNode[];
  byClass(node: StubNode, cls: string): StubNode[];
  byIdNode(id: string): StubNode | undefined;
}

function setup(): Harness {
  const innerHTMLWrites: string[] = [];
  const fetchCalls: Array<{ url: string; method: string; body?: string }> = [];
  const confirmCalls: string[] = [];
  let confirmResult = false;
  const asyncErrors: Error[] = [];
  let fetchJson: unknown = {};
  const timers: Array<{ id: number; fn: () => void }> = [];
  let timerSeq = 1;

  const el = (tag: string): StubNode => {
    const classes = new Set<string>();
    const listeners: Record<string, Array<(e?: unknown) => unknown>> = {};
    const node: any = {
      tagName: String(tag).toUpperCase(),
      children: [] as StubNode[],
      textContent: '',
      value: '',
      type: '',
      href: '',
      id: '',
      title: '',
      disabled: false,
      parentNode: null,
      attrs: {} as Record<string, string>,
      style: {} as Record<string, unknown>,
      dataset: {} as Record<string, string>,
      listeners,
      appendChild(child: StubNode) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      insertBefore(child: StubNode, reference: StubNode | null) {
        if (child === reference) return child;
        if (reference !== null && !node.children.includes(reference)) throw new Error('Reference is not a child');
        if (child.parentNode) child.parentNode.removeChild(child);
        const index = reference === null ? node.children.length : node.children.indexOf(reference);
        node.children.splice(index, 0, child); child.parentNode = node; return child;
      },
      removeChild(child: StubNode) {
        const i = node.children.indexOf(child);
        if (i >= 0) node.children.splice(i, 1);
        return child;
      },
      replaceChildren(...replacements: StubNode[]) {
        node.children.forEach((child: StubNode) => { child.parentNode = null; });
        node.children.splice(0, node.children.length, ...replacements);
        replacements.forEach(child => { child.parentNode = node; });
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
      },
      setAttribute(k: string, v: string) {
        node.attrs[k] = String(v);
        if (k.startsWith('data-')) node.dataset[k.slice(5).replace(/-([a-z])/g, (_: string, letter: string) => letter.toUpperCase())] = String(v);
        if (k === 'class') node.className = String(v);
        if (['id','name','type','href','value'].includes(k)) node[k] = String(v);
        if (['hidden','disabled','required','multiple'].includes(k)) node[k] = true;
      },
      getAttribute(k: string) {
        return node.attrs[k] ?? null;
      },
      removeAttribute(k: string) {
        delete node.attrs[k];
      },
      querySelector: (selector: string) => node.querySelectorAll(selector)[0] ?? null,
      querySelectorAll: (selector: string) => {
        const match = (candidate: any, part: string): boolean => {
          const attrs = [...part.matchAll(/\[([\w-]+)(?:=["']?([^\]"']+)["']?)?\]/g)];
          if (attrs.some(attr => attr[2] === undefined ? candidate.attrs[attr[1]] === undefined : candidate.attrs[attr[1]] !== attr[2])) return false;
          const base = part.replace(/\[[^\]]+\]/g,'');
          const id = base.match(/#([\w-]+)/)?.[1]; if (id && candidate.id !== id) return false;
          const classes = [...base.matchAll(/\.([\w-]+)/g)].map(item => item[1]); if (classes.some(cls => !candidate.classList.contains(cls))) return false;
          const tag = base.match(/^[a-zA-Z][\w-]*/)?.[0]; return !tag || candidate.tagName === tag.toUpperCase();
        };
        const visit = (parent: StubNode): StubNode[] => parent.children.flatMap(child => [child,...visit(child)]);
        return visit(node).filter(candidate => selector.split(',').some(part => match(candidate,part.trim())));
      },
      closest: (selector: string) => { let current = node.parentNode; while (current) { if (selector.startsWith('.') && current.classList.contains(selector.slice(1))) return current; current = current.parentNode; } return null; },
      showModal() { node.open = true; },
      close() { node.open = false; },
      reportValidity() { return node.querySelectorAll('input,select,textarea').every((control: any) => control.disabled || !control.required || (control.type === 'checkbox' ? control.checked : Boolean(control.value))); },
      addEventListener(type: string, fn: (e?: unknown) => unknown) {
        (listeners[type] ||= []).push(fn);
      },
      async dispatch(type: string) {
        for (const fn of listeners[type] ?? []) {
          try {
            await fn({ preventDefault() {}, stopPropagation() {}, target: node });
          } catch (error) {
            asyncErrors.push(error as Error);
          }
        }
      },
      click() {
        void node.dispatch('click');
      },
      focus() { documentStub.activeElement = node; },
    };
    Object.defineProperty(node, 'firstElementChild', {
      get: () => node.children[0] ?? null,
    });
    Object.defineProperty(node, 'isConnected', { get: () => node.tagName === 'BODY' || Boolean(node.parentNode) });
    let controlType = '';
    Object.defineProperty(node, 'type', { get: () => node.tagName === 'TEXTAREA' ? 'textarea' : node.tagName === 'SELECT' ? node.multiple ? 'select-multiple' : 'select-one' : controlType, set: (value: string) => { if (['TEXTAREA','SELECT'].includes(node.tagName)) throw new TypeError('control type is read only'); controlType = value; }, configurable: true });
    Object.defineProperty(node, 'selectedOptions', { get: () => node.children.filter((option: any) => option.selected) });
    Object.defineProperty(node, 'className', {
      get: () => [...classes].join(' '),
      set: (v: string) => {
        classes.clear();
        String(v)
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      },
    });
    Object.defineProperty(node, 'classList', {
      get: () => ({
        add: (...cs: string[]) =>
          cs.flatMap((c) => c.split(/\s+/)).forEach((c) => c && classes.add(c)),
        remove: (...cs: string[]) => cs.forEach((c) => classes.delete(c)),
        contains: (c: string) => classes.has(c),
        toggle: (c: string, force?: boolean) => {
          const on = force ?? !classes.has(c);
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
      }),
    });
    Object.defineProperty(node, 'innerHTML', {
      get: () => {
        throw new Error('脚本读取 innerHTML 不在预期内');
      },
      set: (v: string) => {
        innerHTMLWrites.push(String(v).slice(0, 120));
      },
    });
    return node as unknown as StubNode;
  };

  const byId = new Map<string, StubNode>();
  // 惰性挂载的节点（如告警详情抽屉）依赖 getElementById 首查返回 null；
  // 登记到 nullIds 的 id 走真实 null 语义，由脚本自行 create+append。
  const nullIds = new Set<string>();
  const docListeners: Record<string, Array<(e?: unknown) => unknown>> = {};
  const body = el('body');
  const documentStub = {
    createElement: (t: string) => el(t),
    createElementNS: (_ns: string, t: string) => el(t),
    createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
    getElementById: (id: string) => {
      if (byId.has(id)) return byId.get(id)!;
      // 动态挂载的节点（如惰性创建的抽屉）先按 id 扫真实树，模拟真实语义。
      const findById = (node: StubNode): StubNode | null => {
        if (node.id === id) return node;
        for (const child of node.children) {
          const found = findById(child);
          if (found) return found;
        }
        return null;
      };
      const attached = findById(body);
      if (attached) {
        byId.set(id, attached);
        return attached;
      }
      if (nullIds.has(id)) return null;
      const created = el('div');
      byId.set(id, created);
      return created;
    },
    querySelector: (selector: string) => (body as any).querySelector(selector),
    querySelectorAll: (selector: string) => (body as any).querySelectorAll(selector),
    addEventListener: (type: string, fn: (e?: unknown) => unknown) => {
      (docListeners[type] ||= []).push(fn);
    },
    removeEventListener() {},
    body,
    documentElement: el('html'),
    activeElement: null as StubNode | null,
    visibilityState: 'visible',
    title: '',
    execCommand: () => true,
  };

  // Parse the real newly mounted workspace fragments. Their factories must see
  // native attributes and descendants instead of fabricated placeholder IDs.
  for (const html of [COLLECTION_WORKSPACE_HTML, DATA_CENTER_WORKSPACE_HTML, OPS_OBSERVABILITY_HTML.match(/<div id="objectsContent"><\/div>/)![0]]) {
    const stack = [body];
    for (const token of html.matchAll(/<([^>]+)>|([^<]+)/g)) {
      if (token[2]) { stack[stack.length - 1].textContent += token[2]; continue; }
      if (token[1].startsWith('/')) { if (stack.length > 1) stack.pop(); continue; }
      const tag = token[1].match(/^([a-z][\w-]*)/i)?.[1]; if (!tag) continue;
      const child = el(tag);
      for (const attr of token[1].matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)) child.setAttribute(attr[1],attr[2] ?? '');
      stack[stack.length - 1].appendChild(child);
      if (child.id) byId.set(child.id,child);
      if (!['input','br','hr','img','meta'].includes(tag)) stack.push(child);
    }
  }

  const storage = new Map<string, string>();
  const context = vm.createContext({
    URLSearchParams,
    document: documentStub,
    window: {
      confirm: (msg?: string) => {
        confirmCalls.push(String(msg ?? ''));
        return confirmResult;
      },
      prompt: () => null,
      scrollTo() {},
      addEventListener() {},
    },
    location: { pathname: '/ops-observability', hash: '', href: 'http://x/ops-observability', reload() {} },
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    },
    sessionStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    },
    fetch: (url: string, init?: { method?: string; body?: string }) => {
      fetchCalls.push({ url: String(url), method: String(init?.method ?? 'GET'), body: String(init?.body ?? '') });
      const boardFixture = fetchJson && typeof fetchJson === 'object' ? (fetchJson as { board?: unknown }).board : null;
      const capturedJson = init?.method === 'PUT' && String(url).includes('/boards/') && boardFixture && init.body
        ? { ok: true, board: { ...(boardFixture as Record<string, unknown>), ...JSON.parse(init.body), revision: String(BigInt(JSON.parse(init.body).expectedRevision) + 1n) } }
        : fetchJson;
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => (capturedJson && typeof capturedJson === 'object' ? capturedJson : {}),
        text: async () => '',
      });
    },
    setTimeout: (fn: () => void, ms?: number) => {
      timers.push({ id: timerSeq, fn });
      void ms;
      return timerSeq++;
    },
    clearTimeout: (id: number) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    setInterval: () => 0,
    clearInterval: () => {},
    history: { pushState() {}, replaceState() {}, back() {}, scrollRestoration: 'auto' },
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 16),
    cancelAnimationFrame() {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    Event: class { type: string; constructor(type: string) { this.type = type; } },
    CustomEvent: class { type: string; detail: unknown; constructor(type: string, init?: { detail?: unknown }) { this.type = type; this.detail = init?.detail; } },
    console,
    URL,
    crypto: { randomUUID: () => 'test-uuid' },
    navigator: { clipboard: { writeText: async () => {} } },
  });

  // 不剥 IIFE（巨型 script 块是多个 IIFE 拼接）：在主 IIFE 闭合前注入导出钩子，
  // 把参数驱动的 render 函数挂到 globalThis.__obs，闭包内的 state/辅助函数保持原样。
  const src = (() => {
    const s = extractScript().trim();
    assert.ok(s.endsWith('})();'), '脚本块应以 IIFE 闭合结尾');
    const hook =
      ";globalThis.__obs={" +
      "renderActionCenter:typeof renderActionCenter!=='undefined'?renderActionCenter:null," +
      "readOverviewPayload:typeof readOverviewPayload!=='undefined'?readOverviewPayload:null," +
      "renderMaintenancePanel:typeof renderMaintenancePanel!=='undefined'?renderMaintenancePanel:null," +
      "setView:typeof setView!=='undefined'?setView:null," +
      "consumePendingAlertDetail:typeof consumePendingAlertDetail!=='undefined'?consumePendingAlertDetail:null," +
      "openIncidentDrawer:typeof openIncidentDrawer!=='undefined'?openIncidentDrawer:null," +
      "icLifecycle:typeof icLifecycle!=='undefined'?icLifecycle:null," +
      "icLifecycleCan:typeof icLifecycleCan!=='undefined'?icLifecycleCan:null," +
      "icLifecycleChangesStatus:typeof icLifecycleChangesStatus!=='undefined'?icLifecycleChangesStatus:null," +
      "icLifecycleActionLabel:typeof icLifecycleActionLabel!=='undefined'?icLifecycleActionLabel:null," +
      "renderLearningModules:typeof renderLearningModules!=='undefined'?renderLearningModules:null," +
      "renderOperatorMetrics:typeof renderOperatorMetrics!=='undefined'?renderOperatorMetrics:null," +
      "resolveViewRequest:typeof resolveViewRequest!=='undefined'?resolveViewRequest:null," +
      "renderSettings:typeof renderSettings!=='undefined'?renderSettings:null," +
      "loadModelPool:typeof loadModelPool!=='undefined'?loadModelPool:null," +
      "renderModelPool:typeof renderModelPool!=='undefined'?renderModelPool:null," +
      "renderBoardPanels:typeof renderBoardPanels!=='undefined'?renderBoardPanels:null," +
      "renderObjects:typeof renderObjects!=='undefined'?renderObjects:null," +
      "validateRuleDraft,conditionText,criticalText," +
      "setObsState:(patch)=>Object.assign(state,patch)," +
      "getObsState:()=>state" +
      "};})();";
    return s.slice(0, -'})();'.length) + hook;
  })();
  vm.runInContext(src, context, { timeout: 10_000 });
  const obs = (context as { __obs?: Record<string, unknown> }).__obs ?? {};
  assert.equal(typeof obs.renderActionCenter, 'function', '主 IIFE 内应能取到 renderActionCenter');
  assert.equal(typeof obs.renderMaintenancePanel, 'function', '主 IIFE 内应能取到 renderMaintenancePanel');

  const text = (node: StubNode): string =>
    (node.textContent ?? '') + (node.children ?? []).map((c) => text(c)).join('');
  const all = (node: StubNode): StubNode[] =>
    [node, ...(node.children ?? []).flatMap((c) => all(c))];
  const byClass = (node: StubNode, cls: string): StubNode[] =>
    all(node).filter((n) => n.classList && n.classList.contains(cls));

  return {
    obs,
    body: body as unknown as StubNode,
    innerHTMLWrites,
    fetchCalls,
    confirmCalls,
    setConfirm: (v: boolean) => {
      confirmResult = v;
    },
    setJsonResponse: (value: unknown) => {
      fetchJson = value;
    },
    setIdNull: (id: string) => {
      nullIds.add(id);
    },
    asyncErrors,
    text,
    all,
    byClass,
    byIdNode: (id: string): StubNode | undefined => byId.get(id),
  };
}

const OVERVIEW_FIXTURE = {
  incidents: [
    { status: 'open', severity: 'critical', title: '数据库连接池耗尽' },
  ],
  alerting: { shadowMode: true, webhookConfigured: false },
  summary: { disabledChecks: 2 },
  evolution: { lastStatus: 'ok', lastSummary: '' },
};

const MODEL_POOL_FIXTURE = {
  ok: true,
  protectedFrontendModel: 'agent-main',
  health: {
    now: '2026-09-21T08:00:00Z',
    summary: { totalTargets: 3, healthy: 1 },
    targets: [
      { baseUrl: 'https://api.example.com/v1', model: 'deepseek-flash', label: 'Example primary', credentialFingerprint: 'abc123f…7890', frontendModels: ['qwen3.6-plus'], roles: ['primary'], state: 'healthy', attempts: 900, successes: 855, failures: 45, successRate: 0.95, latencyP95Ms: 1200, inFlight: 2, maxInFlight: 20 },
      { baseUrl: 'https://api.minimax.example.com/v1', model: 'MiniMax-M3', label: 'MiniMax backup', frontendModels: ['moss'], roles: ['primary'], state: 'cooldown', attempts: 100, successes: 60, failures: 40, successRate: 0.6, latencyP95Ms: 5900, inFlight: 0, maxInFlight: 10, lastHealthError: 'quota_or_limit' },
      { baseUrl: 'https://orphan.example.com/v1', model: 'unused-model', state: 'unknown' },
    ],
  },
  config: {
    modelMapping: {
      'qwen3.6-plus': { baseUrl: 'https://api.example.com/v1', model: 'deepseek-flash', label: 'Example primary', weight: 100, fallbacks: ['moss'] },
      moss: { baseUrl: 'https://api.minimax.example.com/v1', model: 'MiniMax-M3', label: 'MiniMax backup', fallbacks: [] },
      'agent-main': { baseUrl: 'https://api.example.com/v1', model: 'deepseek-flash', weight: 10, fallbacks: ['qwen3.6-plus'] },
    },
  },
};

test('页面脚本在 DOM 桩中完整求值：render 函数成为可调用全局', () => {
  const h = setup();
  assert.equal(typeof h.obs.renderActionCenter, 'function');
  assert.equal(typeof h.obs.renderMaintenancePanel, 'function');
  assert.equal(h.innerHTMLWrites.length, 0, '求值阶段不得写 innerHTML');
});


test('回落率策略允许较低严重阈值，方向与服务端校验一致', () => {
  const h = setup();
  const validate = h.obs.validateRuleDraft as (def: { key: string }, values: { threshold: number; criticalThreshold: number }) => { message: string } | null;
  for (const key of ['north-star-skill-hit-rate', 'north-star-ai-human-consistency', 'north-star-retention-d1', 'north-star-first-success-rate']) {
    assert.equal(validate({ key }, { threshold: 65, criticalThreshold: 55 }), null);
    assert.equal(validate({ key }, { threshold: 65, criticalThreshold: 65 }), null);
    assert.match(validate({ key }, { threshold: 65, criticalThreshold: 75 })!.message, /不能高于/);
  }
  assert.match(validate({ key: 'llm-token-budget' }, { threshold: 65, criticalThreshold: 55 })!.message, /不能低于/);
});

test('总览响应缺失时返回可处理的错误，而不是读取 null.alerting', () => {
  const h = setup();
  const readOverview = h.obs.readOverviewPayload as (value: unknown) => unknown;
  assert.equal(typeof readOverview, 'function');
  assert.throws(() => readOverview({ overview: null }), /overview_unavailable/);
  const overview = { alerting: { status: 'healthy' } };
  assert.equal(readOverview({ overview }), overview);
});

test('两级路由：旧 hash 别名规范化为 视图/子模块，未知视图回落总览', () => {
  const h = setup();
  const resolve = h.obs.resolveViewRequest as (r: string) => Record<string, string>;
  assert.equal(typeof resolve, 'function', '应能取到 resolveViewRequest');
  const canon = (r: string) => JSON.stringify(resolve(r));
  assert.equal(canon('model-pool'), JSON.stringify({ name: 'gateway', child: 'model-pool', source: 'gateway/model-pool' }));
  assert.equal(canon('settings/probing'), JSON.stringify({ name: 'platform', child: 'probing', source: 'platform/probing' }));
  assert.equal(canon('platform'), JSON.stringify({ name: 'platform', child: 'general', source: 'platform/general' }));
  assert.equal(canon('alerts'), JSON.stringify({ name: 'alerts', child: 'center', source: 'alerts/center' }), '裸 #alerts 默认落在告警中心（响应队列优先）');
  assert.equal(canon('alerts/rules'), JSON.stringify({ name: 'alerts', child: 'rules', source: 'alerts/rules' }));
  assert.equal(canon('alerts/channels'), JSON.stringify({ name: 'alerts', child: 'channels', source: 'alerts/channels' }));
  assert.equal(canon('agent-traces'), JSON.stringify({ name: 'traces', child: 'runs', source: 'traces/runs' }), '旧 Agent Trace 深链回落运行证据链');
  assert.equal(canon('session-traces'), JSON.stringify({ name: 'traces', child: 'session', source: 'traces/session' }));
  assert.equal(canon('signals'), JSON.stringify({ name: 'signals', child: 'metrics', source: 'signals/metrics' }));
  const setView = h.obs.setView as (r: string, u?: boolean) => unknown;
  setView('bogus/whatever', false);
  assert.equal((h.obs.getObsState as () => Record<string, unknown>)().view, 'overview', '未知视图回落总览');
});

test('告警深链 #alert=<key>：定位告警视图并打开详情抽屉，未知键回落列表', () => {
  const h = setup();
  const obs = h.obs;
  const consume = obs.consumePendingAlertDetail as () => void;
  assert.equal(typeof consume, 'function', '应能取到 consumePendingAlertDetail');
  const state = obs.getObsState as () => Record<string, unknown>;
  h.setIdNull('alertDetailDrawer');
  (obs.setObsState as (p: Record<string, unknown>) => unknown)({
    pendingAlertDetail: 'nginx-5xx-log',
    config: {
      definitions: [{ key: 'nginx-5xx-log', category: 'log', title: 'Nginx 5xx 日志异常' }],
      rules: {
        'nginx-5xx-log': {
          enabled: true,
          windowMinutes: 5,
          threshold: 3,
          criticalThreshold: 10,
          minSamples: 1,
          openAfter: 2,
          resolveAfter: 2,
          notificationChannel: 'default',
          createdAt: '2026-09-24T00:00:00Z',
        },
      },
      objects: null,
      global: {
        enabled: true,
        environmentLabel: 'production / 47110',
        autoRemediation: false,
        remediationCooldownMinutes: 10,
        remindersEnabled: false,
        notifyOnRecovery: true,
        cooldownMinutes: 30,
        maxNotificationsPerHour: 20,
      },
      notification: {
        channel: 'feishu',
        channels: [],
        enabled: true,
        shadowMode: false,
        minSeverity: 'warning',
        criticalChannel: '',
        warningChannel: '',
      },
    },
  });
  h.setJsonResponse({ ok: true, objects: [] });
  consume();
  assert.equal(state().view, 'alerts', '深链应定位到告警视图');
  assert.equal(state().pendingAlertDetail, null, '深链待办应被消费');
  const drawer = h.all(h.body).find((n) => n.id === 'alertDetailDrawer');
  assert.ok(drawer, '详情抽屉应挂载到 body');
  assert.ok(drawer!.classList.contains('open'), '抽屉应处于打开状态');
  assert.ok(h.text(drawer!).includes('Nginx 5xx 日志异常'), '抽屉标题应为命中策略');

  // 未知键（如租户命名空间探针）：回落到告警策略列表，不打开抽屉。
  (obs.setObsState as (p: Record<string, unknown>) => unknown)({
    pendingAlertDetail: 't.acme.probe-login',
  });
  consume();
  assert.equal(state().view, 'alerts');
  assert.equal(state().pendingAlertDetail, null);
  assert.ok(!drawer!.classList.contains('open'), '未知键不得打开详情抽屉');
  assert.equal(h.innerHTMLWrites.length, 0);
});

test('Skill 闭环明细：拓扑下渲染待审候选与已发布 Skill 两张真实条目表', () => {
  const h = setup();
  const obs = h.obs;
  assert.equal(
    typeof obs.renderLearningModules, 'function', '应能取到 renderLearningModules');
  const flywheel = {
    skillHitRate: 0.747,
    reviewPending: 429,
    storePublished: 6,
    storeInstalls: 4,
    runsWithRetry: 440,
    lifecycle: {
      candidateWritten: 62,
      shadowStarted: 1,
      canaryStarted: 0,
      canaryPassed: 0,
      personalPromoted: 0,
      publicApproved: 0,
    },
    reviewQueueRecent: [
      {
        name: '已验证：修复电源监测页面没有BPU电压的问题',
        category: 'auto_distilled',
        source: 'auto_distilled',
        aiScore: 40,
        submittedAt: '2026-09-24T06:09:55Z',
      },
    ],
    storeRecent: [
      {
        name: 'MagicBox 情感陪伴 demo 儿童展示提示词设计',
        category: 'MagicBox',
        authorName: null,
        installs: 0,
        publishedAt: '2026-08-05T23:15:33Z',
      },
    ],
  };
  const payload = (flywheelPatch: Record<string, unknown>) => ({
    learning: {
      generatedAt: '2026-09-24T08:10:13Z',
      skill: {
        status: 'ok',
        overview: { windowDays: 30, flywheel: { ...flywheel, ...flywheelPatch }, dataHealth: {} },
      },
    },
  });
  (obs.setObsState as (p: Record<string, unknown>) => unknown)({ learning: payload({}) });
  (obs.renderLearningModules as () => void)();
  const root = h.byIdNode('skillLoopContent');
  assert.ok(root, 'skillLoopContent 容器应已渲染');
  const text = h.text(root);
  assert.ok(text.includes('闭环明细'), '应存在闭环明细区');
  assert.ok(text.includes('待人工审核候选 · 最近 1 条'), '待审明细表应带条数');
  assert.ok(text.includes('修复电源监测页面没有BPU电压的问题'), '待审候选名应渲染');
  assert.ok(text.includes('已发布 Skill · 最近 1 条'), '商店明细表应带条数');
  assert.ok(text.includes('MagicBox 情感陪伴 demo 儿童展示提示词设计'), '已发布名称应渲染');
  assert.ok(text.includes('40'), 'AI 分应渲染');

  // 台账表缺失（null）：如实显示暂不可用，不冒充空队列。
  (obs.setObsState as (p: Record<string, unknown>) => unknown)({
    learning: payload({ reviewQueueRecent: null, storeRecent: null }),
  });
  (obs.renderLearningModules as () => void)();
  const degraded = h.text(root);
  assert.ok(degraded.includes('待审明细暂不可用'), '待审明细缺失应有明确降级文案');
  assert.ok(degraded.includes('商店明细暂不可用'), '商店明细缺失应有明确降级文案');
  assert.equal(h.innerHTMLWrites.length, 0);
});

test('运营指标折线图：日序列渲染 SVG 折线与数据点，系列切换复用同一图表', async () => {
  const h = setup();
  const obs = h.obs;
  const render = obs.renderOperatorMetrics as (root: StubNode) => void;
  assert.equal(typeof render, 'function', '应能取到 renderOperatorMetrics');
  const daily = Array.from({ length: 7 }, (_, i) => ({
    day: '2026-09-' + String(18 + i).padStart(2, '0'),
    newAccounts: 40 + i,
    activeUsers: 1000 + i * 10,
    conversations: 300 + i,
    runs: 260 + i,
    promptTokens: 1_000_000 * (i + 1),
    completionTokens: 50_000,
    totalTokens: 1_050_000 * (i + 1),
  }));
  const metricsFixture = {
    ok: true,
    metrics: {
      windowDays: 7,
      totals: {
        totalTokens: daily.reduce((s, r) => s + r.totalTokens, 0),
        promptTokens: daily.reduce((s, r) => s + r.promptTokens, 0),
        completionTokens: daily.reduce((s, r) => s + r.completionTokens, 0),
        newAccounts: 280,
        conversations: 2100,
        runs: 1820,
        activeUsersPeak: 1060,
      },
      sources: {},
      totalAccounts: 4620,
      daily,
    },
  };
  h.setJsonResponse(metricsFixture);
  (obs.setView as (r: string, u?: boolean) => unknown)('operator-metrics', false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const root = h.byIdNode('operatorMetricsContent');
  assert.ok(root, 'operatorMetricsContent 容器应存在');
  render(root!);
  const text = h.text(root);
  assert.ok(text.includes('用户总数'), '应渲染用户总数卡片');
  assert.ok(text.includes('4,620'), '用户总数应渲染全量累计值');
  assert.ok(text.includes('每日 新增用户趋势'), '用户增长页默认系列应为新增用户');
  const growthChart = h.all(root).find((n) => n.id === 'operatorGrowthChart');
  assert.ok(growthChart, '主图应有独立增长容器');
  assert.deepEqual(h.all(growthChart).filter((n) => n.tagName === 'BUTTON').map((n) => n.textContent), ['新增用户', '日活 DAU']);
  const chart = h.all(growthChart).find((n) => String(n.attrs?.['class'] ?? '').includes('omc-chart-svg'));
  assert.ok(chart, '应渲染折线图 SVG');
  const dots = h.all(chart).filter((n) => n.tagName.toUpperCase() === 'CIRCLE');
  assert.equal(dots.length, 7, '7 天应渲染 7 个数据点');
  assert.ok(dots[0].children.some((c) => (c as { textContent?: string }).textContent?.includes('2026-09-18')), '数据点悬停应含完整日期');
  const lastTip = dots[6].children.find((c) => (c as { textContent?: string }).textContent === '2026-09-24 · 46');
  assert.ok(lastTip, '默认增长系列末位数据点悬停应含当日精确新增用户数');

  const dauButton = h.all(growthChart).find((n) => n.tagName === 'BUTTON' && n.textContent === '日活 DAU');
  assert.ok(dauButton);
  await dauButton.dispatch('click');
  const usageDetails = h.all(root).find((n) => n.id === 'operatorMetricsDetails-usage');
  assert.ok(usageDetails, '用量曲线通过明确的使用量与成本入口展开');
  (usageDetails as unknown as { open: boolean }).open = true;
  await usageDetails.dispatch('toggle');
  const usageChart = h.all(usageDetails).find((n) => n.id === 'operatorUsageChart');
  assert.ok(usageChart);
  const conversationButton = h.all(usageChart).find((n) => n.tagName === 'BUTTON' && n.textContent === '对话次数');
  assert.ok(conversationButton);
  await conversationButton.dispatch('click');
  const refreshedUsage = h.all(root).find((n) => n.id === 'operatorUsageChart');
  assert.ok(refreshedUsage);
  const tokenButton = h.all(refreshedUsage).find((n) => n.tagName === 'BUTTON' && n.textContent === 'token 消耗');
  assert.ok(tokenButton, '使用量详情中应存在 token 系列切换按钮');
  await (tokenButton as StubNode).dispatch('click');
  const textAfter = h.text(root);
  assert.ok(textAfter.includes('每日 日活 DAU趋势'), '切换使用量指标保持主图的增长选择');
  assert.ok(textAfter.includes('每日 token 消耗趋势'), '使用量图标题应为 token 消耗');
  assert.ok(textAfter.includes('万'), 'token 坐标轴应使用紧凑数量级');
  const tokenChartRoot = h.all(root).find((n) => n.id === 'operatorUsageChart');
  assert.ok(tokenChartRoot);
  const tokenChart = h.all(tokenChartRoot).find((n) => String(n.attrs?.['class'] ?? '').includes('omc-chart-svg'));
  assert.ok(tokenChart, '切换后仍应渲染折线图 SVG');
  const tokenDots = h.all(tokenChart).filter((n) => n.tagName.toUpperCase() === 'CIRCLE');
  assert.equal(tokenDots.length, 7);
  assert.ok(tokenDots[6].children.some((c) => c.textContent === '2026-09-24 · 7,350,000'), 'token 系列末位数据点应含当日精确 token 值');

  // 旧 payload 缺 totalAccounts：如实显示 —，不冒充 0。
  (obs.setObsState as (p: Record<string, unknown>) => unknown)({
    operatorMetrics: { metrics: { ...metricsFixture.metrics, totalAccounts: undefined } },
  });
  render(root!);
  assert.ok(h.text(root).includes('每日 token 消耗趋势'), '重新渲染后保留使用量图的 token 选择');
  assert.ok(h.text(root).includes('每日 日活 DAU趋势'), '重新渲染后保留主图的 DAU 选择');
  const openUsage = h.all(root).find((n) => n.id === 'operatorMetricsDetails-usage');
  assert.equal((openUsage as unknown as { open: boolean }).open, true, '刷新保留使用量详情展开状态');
  const totalCard = h.byClass(root, 'operator-metrics-kpi').find((n) => (n.children ?? []).some((c) => (c as { textContent?: string }).textContent === '用户总数'));
  assert.ok(totalCard, '缺 totalAccounts 时仍应渲染用户总数卡片');
  const totalValue = (totalCard as StubNode).children.find((c) => c.classList && c.classList.contains('value'));
  assert.equal((totalValue as { textContent?: string } | undefined)?.textContent, '—', '缺 totalAccounts 应显示 — 而非 0');
  assert.equal(h.innerHTMLWrites.length, 0);
});

test('系统设置子模块：setView 记录子模块，renderSettings 分发四张配置卡', () => {
  const h = setup();
  const state = h.obs.getObsState as () => Record<string, unknown>;
  (h.obs.setView as (r: string, u?: boolean) => unknown)('platform/heal', false);
  assert.equal(state().view, 'platform');
  assert.equal(state().viewChild, 'heal');
  assert.equal(state().viewSource, 'platform/heal');
  (h.obs.setObsState as (p: Record<string, unknown>) => unknown)({
    config: {
      global: { enabled: true, environmentLabel: 'production / test', autoRemediation: false, remediationCooldownMinutes: 10 },
      synthetic: { intervalMinutes: 15, username: 'canary', passwordConfigured: true },
      logSignatures: { application: ['SyntaxError'], postgres: ['FATAL:'] },
      unmanagedRuleKeys: [],
      defaultOnlyRuleKeys: [],
      configFilePresent: true,
    },
  });
  (h.obs.renderSettings as () => void)();
  for (const id of ['settingsContentGeneral', 'settingsContentProbing', 'settingsContentLogs', 'settingsContentHeal']) {
    const node = h.byIdNode(id);
    assert.ok(node, `容器 ${id} 应存在`);
    assert.ok(
      h.byClass(node as StubNode, 'settings-card').length === 1,
      `容器 ${id} 应恰好渲染一张配置卡`,
    );
  }
  const paneInputs: Record<string, string> = {
    settingsContentGeneral: 'globalEnabled',
    settingsContentProbing: 'syntheticUser',
    settingsContentLogs: 'appSignatures',
    settingsContentHeal: 'autoRemediation',
  };
  for (const [paneId, inputId] of Object.entries(paneInputs)) {
    const pane = h.byIdNode(paneId);
    assert.ok(pane, `容器 ${paneId} 应存在`);
    const found = h
      .all(pane as StubNode)
      .find((n) => (n as unknown as { id?: string }).id === inputId || n.attrs?.id === inputId);
    assert.ok(found, `配置控件 ${inputId} 应渲染在 ${paneId} 子树内`);
  }
  assert.equal(h.innerHTMLWrites.length, 0);
});

test('行动中心：critical 事故 + 影子模式渲染两条待办与 CTA', () => {
  const h = setup();
  const panel = (h.obs.renderActionCenter as (o: unknown) => StubNode)(OVERVIEW_FIXTURE);
  const items = h.byClass(panel, 'remediate-item');
  assert.ok(items.length >= 2, `预期 ≥2 条待办，实际 ${items.length}`);
  const text = h.text(panel);
  assert.ok(text.includes('个生产事故待处置'), '事故待办标题');
  assert.ok(text.includes('影子模式'), '影子模式提醒');
  const links = h.all(panel).filter((n) => n.href === '#overview');
  assert.ok(links.length >= 1, 'CTA 链接指向工作台锚点');
  assert.equal(h.innerHTMLWrites.length, 0);
});

test('行动中心：空数据渲染空态文案', () => {
  const h = setup();
  const panel = (h.obs.renderActionCenter as (o: unknown) => StubNode)({
    incidents: [],
    alerting: { shadowMode: false, webhookConfigured: true },
    summary: { disabledChecks: 0 },
    evolution: { lastStatus: 'ok' },
  });
  assert.ok(h.text(panel).includes('当前没有需要运营介入的事项'));
  assert.equal(h.innerHTMLWrites.length, 0);
});

test('维护窗口：渲染字段走 textContent，删除交互经过 confirm 与 DELETE 请求', async () => {
  const h = setup();
  const panel = (h.obs.renderMaintenancePanel as (o: unknown) => StubNode)({
    maintenanceWindows: [
      {
        id: 7,
        active: true,
        scope: 'rule',
        alertKey: 'api-5xx',
        reason: '数据库计划升级',
        startsAt: '2026-09-20T10:00:00Z',
        endsAt: '2026-09-20T12:00:00Z',
        createdBy: 'ops-1',
      },
    ],
  });
  const text = h.text(panel);
  assert.ok(text.includes('api-5xx'), '规则键渲染');
  assert.ok(text.includes('数据库计划升级'), '维护原因渲染');
  assert.ok(text.includes('创建人 ops-1'), '创建人渲染');

  const del = h.all(panel).find((n) => n.tagName === 'BUTTON' && n.textContent === '删除');
  assert.ok(del, '存在删除按钮');

  // confirm=false：确认被拒绝，不发请求。
  h.setConfirm(false);
  await del.dispatch('click');
  assert.equal(h.confirmCalls.length, 1, '删除前必须弹确认');
  assert.equal(h.fetchCalls.filter((c) => c.method === 'DELETE').length, 0, '拒绝后无请求');

  // confirm=true：发出 DELETE 且带上动作守卫头的要求由 request() 承担。
  h.setConfirm(true);
  await del.dispatch('click');
  assert.ok(
    h.fetchCalls.some((c) => c.method === 'DELETE' && c.url.includes('/maintenance-windows/7')),
    `DELETE URL 应包含窗口 id：${JSON.stringify(h.fetchCalls)}`,
  );
  assert.equal(h.innerHTMLWrites.length, 0);
});

test('模型池：拓扑与指标条按真实夹具渲染，保存权重走 PUT 并受校验拦截', async () => {
  const h = setup();
  const obs = h.obs;
  assert.equal(typeof obs.renderModelPool, 'function', '应能取到 renderModelPool');
  h.setJsonResponse(MODEL_POOL_FIXTURE);
  await (obs.loadModelPool as () => Promise<void>)();
  const root = h.byIdNode('modelPoolContent');
  assert.ok(root, 'modelPoolContent 应已渲染');

  const svg = h.all(root as StubNode).find((n) => String(n.attrs?.['class'] ?? '') === 'mp-topo-svg');
  assert.ok(svg, '应渲染路由拓扑 SVG');
  const svgNodes = h.all(svg as StubNode);
  assert.equal(svgNodes.filter((n) => n.attrs && n.attrs['data-route']).length, 3, '左侧应渲染 3 条业务路由');
  assert.equal(
    svgNodes.filter((n) => String(n.attrs?.['class'] ?? '').includes('mp-edge-primary')).length,
    3,
    '每条路由应有一条主目标实线',
  );
  assert.equal(
    svgNodes.filter((n) => String(n.attrs?.['class'] ?? '').includes('mp-edge-fallback')).length,
    2,
    'qwen→moss 与 agent-main→qwen 应各有一条虚线',
  );
  assert.ok(svgNodes.some((n) => n.textContent === '权重 100'), '权重标签应随线宽展示');
  assert.ok(
    svgNodes.some((n) => String(n.attrs?.['class'] ?? '').includes('mp-state-cooldown')),
    '冷却目标应有状态点着色',
  );

  const rows = h.all(root as StubNode).filter((n) => n.tagName === 'TR');
  assert.equal(rows.length, 4, '表头 + 3 个目标行');
  const pageText = h.text(root as StubNode);
  assert.ok(pageText.includes('900 次'), '调用量渲染');
  assert.ok(pageText.includes('成功 855 · 失败 45'), '成功失败拆分渲染');
  assert.ok(pageText.includes('95.0%'), '成功率渲染');
  assert.ok(pageText.includes('2 / 20'), '并发渲染');
  const fills = h.byClass(root as StubNode, 'mp-bar-fill');
  assert.ok(fills.some((n) => n.style.width === '90.0%'), '主力目标流量占比 90%');
  assert.ok(
    h.byClass(root as StubNode, 'mp-bar-good').length >= 1 && h.byClass(root as StubNode, 'mp-bar-bad').length >= 1,
    '成功率条按阈值变色',
  );

  const editorRows = h.byClass(root as StubNode, 'mp-route-row');
  assert.equal(editorRows.length, 3, '每条映射一行编辑器');
  const qwenRow = editorRows.find((r) => r.id === 'mp-route-qwen3_6-plus');
  assert.ok(qwenRow, '路由行 id 供拓扑点击定位');
  const lockedRow = editorRows.find((r) => r.classList.contains('locked'));
  assert.ok(lockedRow, 'agent-main 应渲染为锁定行');
  assert.ok(h.text(lockedRow as StubNode).includes('受保护'), '锁定行说明文案');

  const weightInput = h.all(qwenRow as StubNode).find((n) => n.tagName === 'INPUT' && n.type === 'number');
  assert.ok(weightInput, '权重输入框存在');
  assert.equal(weightInput!.value, '100', '权重预填当前值');
  const saveBtn = h.all(qwenRow as StubNode).find((n) => n.tagName === 'BUTTON');
  assert.ok(saveBtn, '保存按钮存在');

  weightInput!.value = '2000';
  await (saveBtn as StubNode).dispatch('click');
  assert.equal(h.fetchCalls.filter((c) => c.method === 'PUT').length, 0, '非法权重不得发请求');
  assert.ok(h.text(qwenRow as StubNode).includes('0-1000'), '校验反馈');

  h.setJsonResponse({ ok: true });
  weightInput!.value = '80';
  await (saveBtn as StubNode).dispatch('click');
  const put = h.fetchCalls.find((c) => c.method === 'PUT' && c.url.includes('/model-pool/routing'));
  assert.ok(put, '保存应发出 PUT /model-pool/routing');
  assert.ok(String(put?.body).includes('"frontendModel":"qwen3.6-plus"'), 'PUT body 带路由名');
  assert.ok(String(put?.body).includes('"weight":80'), 'PUT body 带新权重');

  assert.equal(h.innerHTMLWrites.length, 0, '全程不得写 innerHTML');
  assert.deepEqual(h.asyncErrors, [], '交互过程不得产生未捕获异常');
});

test('全局守卫：全部交互完成后 innerHTML 写入数仍为 0', () => {
  const h = setup();
  (h.obs.renderActionCenter as (o: unknown) => StubNode)(OVERVIEW_FIXTURE);
  (h.obs.renderMaintenancePanel as (o: unknown) => StubNode)({ maintenanceWindows: [] });
  (h.obs.setObsState as (p: Record<string, unknown>) => unknown)({ modelPool: MODEL_POOL_FIXTURE });
  (h.obs.renderModelPool as () => void)();
  assert.equal(h.innerHTMLWrites.length, 0, `发现 innerHTML 写入：${h.innerHTMLWrites.join(' | ')}`);
  assert.deepEqual(h.asyncErrors, [], '交互过程中不得产生未捕获异常');
});

test('看板：复合路由、工具条渲染、面板卡片、服务变量与删除面板的 PUT 持久化', async () => {
  const h = setup();
  const resolve = h.obs.resolveViewRequest as (r: string) => Record<string, string>;
  assert.equal(
    JSON.stringify(resolve('signals/panels')),
    JSON.stringify({ name: 'signals', child: 'panels', source: 'signals/panels' }),
    '看板复合路由应直达子页签',
  );

  const fixture = {
    id: 'b1',
    revision: '1',
    name: '回归看板',
    position: 0,
    spec: {
      windowMinutes: 60,
      range: null,
      filters: null,
      panels: [
        { title: 'P1', metric: 'm.one', windowMinutes: null, chart: 'line', width: 1, warnValue: null, critValue: null },
        { title: 'P2', metric: 'm.two', windowMinutes: 60, chart: 'stat', width: 2, warnValue: null, critValue: null },
      ],
    },
  };
  h.setJsonResponse({ ok: true, boards: [fixture] });
  (h.obs.setView as (r: string, u?: boolean) => unknown)('signals/panels', false);
  await new Promise((r) => setTimeout(r, 0));
  (h.obs.renderBoardPanels as () => void)();

  const grid = h.byIdNode('signalsPanelGrid');
  assert.ok(grid, '看板网格容器应存在');
  let cards = h.byClass(grid, 'signals-panel-card');
  assert.equal(cards.length, 2, '应渲染两张面板卡片');
  assert.equal(h.byClass(cards[0], 'panel-actions').length, 0, '查看模式只呈现查询结果');
  await h.byIdNode('boardEditBtn')!.dispatch('click');
  cards = h.byClass(grid, 'signals-panel-card');
  assert.equal(h.byClass(cards[0], 'panel-actions').length, 1, '编辑模式呈现面板操作，时间窗口在编辑器中定义');

  h.setJsonResponse({ ok: true, board: fixture });
  const svc = h.byIdNode('boardServiceFilter');
  svc!.value = 'svc-a';
  await svc!.dispatch('change');
  const putWithFilters = [...h.fetchCalls].reverse().find((c) => c.method === 'PUT' && c.url.includes('/boards/b1'));
  assert.ok(putWithFilters, '服务变量变更应触发看板 PUT');
  assert.match(putWithFilters!.body!, /"filters":\{"service":"svc-a"\}/);
  assert.equal(JSON.parse(putWithFilters!.body!).expectedRevision, '1');

  const del = h.all(h.byClass(cards[0], 'panel-actions')[0]).find((c) => c.textContent === '删除');
  await del!.dispatch('click');
  const modal = h.byClass(h.body, 'board-modal')[0];
  assert.ok(modal, '删除应弹出确认弹窗');
  const modalDel = h.all(modal).find((n) => n.textContent === '删除' && n.tagName === 'BUTTON');
  assert.ok(modalDel, '确认弹窗应有删除按钮');
  await modalDel!.dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  const putAfterDelete = [...h.fetchCalls].reverse().find((c) => c.method === 'PUT' && c.url.includes('/boards/b1'));
  const body = JSON.parse(putAfterDelete!.body!);
  assert.equal(body.spec.panels.length, 1, '删除面板后 spec 应只剩一张');
  assert.equal(body.spec.panels[0].title, 'P2');
  assert.equal(body.expectedRevision, '2');
});

test('告警对象：本机数据源聚合为服务器身份，扩展层渲染不得中断数据装载', async () => {
  const h = setup();
  const definitions = [
    { key: 'node-cpu-load', category: 'metric', title: 'CPU 负载' },
    { key: 'internal-health', category: 'health', title: '内部健康' },
    { key: 'nginx-5xx-log', category: 'log', title: 'Nginx 5xx' },
  ];
  const overview = {
    incidents: [],
    checks: [{ key: 'node-cpu-load', category: 'metric', checkedAt: '2026-09-24T10:00:00Z', status: 'ok' }],
  };
  (h.obs.setObsState as (p: Record<string, unknown>) => unknown)({ config: { definitions }, overview, objects: null });
  h.setJsonResponse({ ok: true, objects: [] });

  const renderObjects = h.obs.renderObjects as () => void;
  assert.equal(typeof renderObjects, 'function', 'renderObjects 应可从钩子取得');
  renderObjects();

  const root = h.byIdNode('objectsContent');
  assert.ok(root, '对象容器应存在');
  const layerNodes = h.all(root).filter((n) => n.getAttribute('data-alert-objects-layer') === '1');
  assert.equal(layerNodes.length, 1, '扩展层应渲染且只渲染一份');

  const tableText = h.text(root);
  assert.ok(tableText.includes('服务器 · 本机'), '本机指标/systemd 数据源应聚合为服务器身份');
  assert.ok(tableText.includes('网关'), 'Nginx 数据源应归入网关分类');
  assert.ok(tableText.includes('2 条规则'), '两个本机数据源应聚合到同一服务器对象');

  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.asyncErrors, [], '渲染与注册表读取不得产生未捕获异常');
});

const DRAWER_INCIDENT = (status: string) => ({
  key: 'api-5xx-spike', title: 'API 5xx 激增', status, severity: 'critical',
  stage: status === 'open' ? 'pending' : status === 'resolved' ? 'closed' : 'processing',
  summary: '5xx 比例连续 5 分钟超过 5%', firstSeenAt: '2026-12-12T01:00:00.000Z', lastSeenAt: '2026-12-12T01:05:00.000Z', occurrences: 2,
});
const DRAWER_CONTROL: Record<IncidentOperatorAction, string> = {
  acknowledge: '认领', assign: '指派给我', silence: '30 分钟', close: '确认结案', reopen: '重新打开', note: '保存备注',
};
const trailRecord = (seq: number, prevHash: string, action: IncidentOperatorAction | 'recycle', detail: string, actor: { type: 'sso' | 'system'; ref: string } = { type: 'sso', ref: 'oncall-a' }) =>
  sealTrailRecord({ stream: 'incident:api-5xx-spike', seq, prevHash, at: `2026-12-12T0${seq}:00:00.000Z`, actor, action, subject: { kind: 'incident', key: 'api-5xx-spike' }, detail });

test('页面内联的生命周期定义与服务端转移表同源：可用性判断逐一等于转移表', () => {
  const h = setup();
  // vm 上下文里的对象原型不同，按序列化后的内容比较。
  const embedded = JSON.parse(JSON.stringify(h.obs.icLifecycle as unknown)) as { transitions: Array<{ action: string; to: string }> };
  assert.deepEqual(embedded, JSON.parse(JSON.stringify(incidentLifecycleDefinition())), '工作台只有这一份定义');
  const can = h.obs.icLifecycleCan as (action: string, status: string) => boolean;
  const changes = h.obs.icLifecycleChangesStatus as (action: string, status: string) => boolean;
  const label = h.obs.icLifecycleActionLabel as (action: string) => string;
  for (const action of INCIDENT_OPERATOR_ACTIONS) {
    for (const status of [...INCIDENT_STATUSES, 'legacy-unknown']) {
      assert.equal(can(action, status), canIncidentTransition(action, status), `${action} @ ${status}`);
      const definition = embedded.transitions.find((item) => item.action === action)!;
      assert.equal(changes(action, status), can(action, status) && definition.to !== 'unchanged' && definition.to !== status, `${action} @ ${status}`);
    }
  }
  assert.equal(label('close'), '结案');
  assert.equal(label('recycle'), '隔日回收');
  assert.equal(label('unknown-action'), 'unknown-action');
});

test('事故处置抽屉：按钮可用性取自内联的生命周期定义；被拒绝的处置给出明确提示', async () => {
  const h = setup();
  h.setIdNull('alertDetailDrawer');
  (h.obs.setObsState as (patch: Record<string, unknown>) => unknown)({ view: 'alerts', viewChild: 'center' });
  const open = (status: string) => {
    (h.obs.openIncidentDrawer as (incident: unknown) => void)(DRAWER_INCIDENT(status));
    return h.all(h.body).find((node) => node.id === 'alertDetailDrawer')!;
  };
  for (const status of INCIDENT_STATUSES) {
    const shell = open(status);
    const labels = h.all(shell).filter((node) => node.tagName === 'BUTTON').map((node) => node.textContent);
    // 已关闭的事故沿用只提供「重新打开」的交互：结案入口不重复展示。
    for (const action of INCIDENT_OPERATOR_ACTIONS.filter((item) => item !== 'assign')) {
      assert.equal(labels.includes(DRAWER_CONTROL[action]), incidentActionsFor(status).includes(action) && !(action === 'close' && status === 'resolved'), `${status} 状态下的 ${action}`);
    }
  }

  const stale = open('acknowledged');
  h.setJsonResponse({ ok: false, error: 'invalid_incident_transition' });
  const claim = h.all(stale).find((node) => node.tagName === 'BUTTON' && node.textContent === '认领')!;
  await claim.dispatch('click');
  assert.ok(h.fetchCalls.some((call) => call.method === 'POST' && call.url === '/api/ops/observability/incidents/api-5xx-spike/actions'));
  assert.match(h.text(stale), /认领失败 · 事故状态已变化，该操作当前不可用，请返回队列重新打开/);
  assert.equal(h.innerHTMLWrites.length, 0);
  assert.deepEqual(h.asyncErrors, []);
});

test('事故处置抽屉：处置留痕列出记录并在链断裂时显示告警徽标，备注保存后自动刷新', async () => {
  const h = setup();
  h.setIdNull('alertDetailDrawer');
  const first = trailRecord(1, TRAIL_GENESIS, 'acknowledge', 'open → acknowledged; 已确认，等待处置或恢复');
  const tampered = { ...trailRecord(2, first.hash, 'silence', 'acknowledged → silenced; 已静默 30 分钟：人工静默观察'), detail: '被改写的详情' };
  (h.obs.setObsState as (patch: Record<string, unknown>) => unknown)({ view: 'alerts', viewChild: 'center' });
  h.setJsonResponse({ ok: true, stream: 'incident:api-5xx-spike', records: [first, tampered], verification: { ok: false, records: 2, brokenAt: 2, failure: 'hash_mismatch' } });
  (h.obs.openIncidentDrawer as (incident: unknown) => void)(DRAWER_INCIDENT('acknowledged'));
  const shell = h.all(h.body).find((node) => node.id === 'alertDetailDrawer')!;
  const trail = h.all(shell).find((node) => node.tagName === 'DETAILS' && node.children[0]?.textContent === '处置留痕')!;
  assert.ok(trail, '处置抽屉里有「处置留痕」');
  assert.equal(h.fetchCalls.filter((call) => call.url.endsWith('/trail')).length, 0, '默认折叠，展开前不请求');
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  (trail as unknown as { open: boolean }).open = true;
  await trail.dispatch('toggle');
  await settle();
  assert.equal(h.fetchCalls.filter((call) => call.url === '/api/ops/observability/incidents/api-5xx-spike/trail').length, 1);
  const content = h.text(trail);
  assert.match(content, /哈希链自第 2 条起断裂 · 内容哈希对不上/);
  assert.match(content, /确认事故/);
  assert.match(content, /oncall-a/);
  assert.match(content, /被改写的详情/);
  assert.ok(content.includes(first.hash.slice(0, 12)), '显示短哈希');
  assert.ok(!content.includes(first.hash), '不显示完整哈希');
  const badge = h.all(trail).find((node) => node.classList.contains('ic-trail-verification'))!;
  assert.ok(badge.classList.contains('broken'));
  assert.equal(badge.getAttribute('role'), 'alert');

  h.setJsonResponse({ ok: true, stream: 'incident:api-5xx-spike', records: [first, trailRecord(2, first.hash, 'note', 'acknowledged → acknowledged; 检查网关日志后继续观察')], verification: { ok: true, records: 2, brokenAt: null, failure: null } });
  const note = h.all(shell).find((node) => node.attrs['aria-label'] === '处置备注')!;
  note.value = '检查网关日志后继续观察';
  await h.all(shell).find((node) => node.tagName === 'BUTTON' && node.textContent === '保存备注')!.dispatch('click');
  await settle();
  assert.equal(h.fetchCalls.filter((call) => call.method === 'POST').length, 1, '备注提交一次');
  assert.equal(h.fetchCalls.filter((call) => call.url.endsWith('/trail')).length, 2, '备注保存后刷新留痕');
  assert.match(h.text(shell), /备注已保存/);
  assert.match(h.text(trail), /哈希链完整 · 2 条记录/);
  assert.equal(h.all(trail).find((node) => node.classList.contains('ic-trail-verification'))!.getAttribute('role'), 'status');
  assert.equal(h.innerHTMLWrites.length, 0, '留痕列表全程 textContent 写入');
  assert.deepEqual(h.asyncErrors, []);
});
