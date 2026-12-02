import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { OPS_OBSERVABILITY_HTML } from './observability-page.js';
import {
  OPS_OBSERVABILITY_CONSOLIDATION_BOOT_SCRIPT,
  OPS_OBSERVABILITY_CONSOLIDATION_SCRIPT,
  OPS_OBSERVABILITY_CONSOLIDATION_STYLE,
} from './observability-page-consolidation.js';
import { COLLECTION_WORKSPACE_STYLE } from './collection-workspace-page.js';
import { renderDataCenterPage } from './data-center-page.js';
import { renderEdgeLlmPage } from './edge-llm-page.js';

type EventPayload = {
  target: TestNode;
  key?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  button?: number;
  defaultPrevented: boolean;
  preventDefault(): void;
};

class TestNode {
  id = '';
  type = '';
  value = '';
  title = '';
  href = '';
  src = '';
  target = '';
  rel = '';
  hidden = false;
  open = false;
  disabled = false;
  children: TestNode[] = [];
  parentElement: TestNode | null = null;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  listeners = new Map<string, Array<(e: EventPayload) => unknown>>();
  private text = '';
  private classes = new Set<string>();
  contentWindow: { postMessage(msg: unknown, origin: string): void } | null = null;

  constructor(readonly tagName: string, private onFocus: (node: TestNode) => void) {}

  get nodeType() { return 1; }
  get parentNode() { return this.parentElement; }
  get firstChild() { return this.children[0] ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  get nextSibling(): TestNode | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 ? this.parentElement.children[idx + 1] ?? null : null;
  }
  get previousElementSibling(): TestNode | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx > 0 ? this.parentElement.children[idx - 1] ?? null : null;
  }
  get className() { return [...this.classes].join(' '); }
  set className(val: string) { this.classes = new Set(String(val).split(/\s+/).filter(Boolean)); }
  readonly classList = {
    add: (...names: string[]) => names.forEach(n => this.classes.add(n)),
    remove: (...names: string[]) => names.forEach(n => this.classes.delete(n)),
    contains: (name: string) => this.classes.has(name),
    toggle: (name: string, force?: boolean) => {
      const next = force ?? !this.classes.has(name);
      if (next) this.classes.add(name);
      else this.classes.delete(name);
      return next;
    },
  };
  get textContent(): string { return this.text + this.children.map(c => c.textContent).join(''); }
  set textContent(val: string) { this.text = String(val); this.replaceChildren(); }
  appendText(val: string) { this.text += val; }
  set innerHTML(_val: string) { throw new Error('consolidation layer must never write innerHTML'); }

  appendChild(node: TestNode) {
    node.remove();
    node.parentElement = this;
    this.children.push(node);
    return node;
  }
  insertBefore(node: TestNode, before: TestNode | null) {
    if (before === node) return node;
    node.remove();
    node.parentElement = this;
    const idx = before ? this.children.indexOf(before) : this.children.length;
    this.children.splice(idx < 0 ? this.children.length : idx, 0, node);
    return node;
  }
  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter(c => c !== this);
    }
    this.parentElement = null;
  }
  replaceChildren(...nodes: TestNode[]) {
    [...this.children].forEach(c => c.remove());
    nodes.forEach(n => this.appendChild(n));
  }
  setAttribute(key: string, value: unknown) {
    const str = String(value);
    this.attributes.set(key, str);
    if (key === 'id') this.id = str;
    if (key === 'class') this.className = str;
    if (key === 'hidden') this.hidden = true;
    if (key === 'open') this.open = true;
    if (key === 'type') this.type = str;
    if (key === 'href') this.href = str;
    if (key === 'title') this.title = str;
    if (key.startsWith('data-')) {
      this.dataset[key.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())] = str;
    }
  }
  getAttribute(key: string) {
    if (key === 'id') return this.id || null;
    if (key === 'class') return this.className || null;
    if (key === 'type') return this.type || this.attributes.get('type') || null;
    if (key === 'href') return this.href || this.attributes.get('href') || null;
    return this.attributes.get(key) ?? null;
  }
  removeAttribute(key: string) {
    this.attributes.delete(key);
    if (key === 'hidden') this.hidden = false;
  }
  addEventListener(type: string, fn: (e: EventPayload) => unknown) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  dispatchEvent(e: { type?: string }) {
    this.dispatch(e.type || 'input');
    return true;
  }
  dispatch(type: string, patch: Partial<EventPayload> = {}) {
    const ev: EventPayload = {
      target: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...patch,
    };
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
    return ev;
  }
  click() { return this.dispatch('click'); }
  focus() { this.onFocus(this); }
  contains(node: TestNode | null): boolean {
    if (!node) return false;
    return node === this || this.children.some(c => c.contains(node));
  }
  matches(selector: string): boolean {
    if (selector.includes(',')) return selector.split(',').some(s => this.matches(s.trim()));
    const attrs = [...selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
    const plain = selector.replace(/\[[^\]]*\]/g, '').trim();
    const id = plain.match(/#([\w-]+)/)?.[1];
    if (id && this.id !== id) return false;
    const tag = plain.match(/^[a-z][\w-]*/i)?.[0];
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    for (const cls of plain.matchAll(/\.([\w-]+)/g)) {
      if (!this.classes.has(cls[1])) return false;
    }
    return attrs.every(([, key, expected]) => {
      const actual = this.getAttribute(key);
      return expected !== undefined ? actual === expected : actual != null;
    });
  }
  querySelectorAll(selector: string): TestNode[] {
    const parts = selector.trim().split(/\s+(?![^[]*\])/);
    const leaf = parts.pop()!;
    const all = (n: TestNode): TestNode[] => n.children.flatMap(c => [c, ...all(c)]);
    return all(this).filter(node => {
      if (!node.matches(leaf)) return false;
      let cur = node.parentElement;
      for (const part of [...parts].reverse()) {
        if (part === '>') continue;
        while (cur && !cur.matches(part)) cur = cur.parentElement;
        if (!cur) return false;
        cur = cur.parentElement;
      }
      return true;
    });
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}

function parseShellHtml(onFocus: (n: TestNode) => void) {
  const cleaned = OPS_OBSERVABILITY_HTML
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const root = new TestNode('ROOT', onFocus);
  const stack = [root];
  const voids = new Set(['INPUT', 'BR', 'HR', 'META', 'LINK', 'IMG', 'AREA', 'BASE', 'COL', 'EMBED', 'PARAM', 'SOURCE', 'TRACK', 'WBR']);
  for (const token of cleaned.matchAll(/<\/?([a-z][\w:-]*)\b([^>]*)>|([^<]+)/gi)) {
    if (token[3]) { stack.at(-1)!.appendText(token[3]); continue; }
    const tag = token[1].toUpperCase();
    if (token[0].startsWith('</')) {
      const idx = stack.findLastIndex(n => n.tagName === tag);
      if (idx > 0) stack.length = idx;
      continue;
    }
    const node = new TestNode(tag, onFocus);
    for (const attr of token[2].matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g)) {
      node.setAttribute(attr[1], attr[2] ?? attr[3] ?? attr[4] ?? '');
    }
    stack.at(-1)!.appendChild(node);
    if (!voids.has(tag) && !token[0].endsWith('/>')) stack.push(node);
  }
  return root;
}

function createConsolidationHarness(options: { member?: boolean; tenant?: boolean } = {}) {
  let activeElement: TestNode | null = null;
  const focus = (n: TestNode) => { activeElement = n; };
  const shell = parseShellHtml(focus);
  const htmlEl = shell.querySelector('html')!;
  const body = shell.querySelector('body')!;
  const docListeners = new Map<string, Array<(e: EventPayload) => unknown>>();
  const state = { view: 'overview', viewSource: 'overview', viewChild: '' };
  const viewModuleChildren: Record<string, string[]> = { gateway: ['overview', 'model-pool'], alerts: ['center', 'rules', 'strategies', 'metrics', 'objects', 'channels', 'silence'], signals: ['metrics', 'logs', 'promql', 'panels', 'quality', 'catalog', 'tokens'] };
  const viewAliases: Record<string, string[]> = {};
  const moduleNavKey: Record<string, string> = {};
  const viewMeta: Record<string, string[]> = {};
  const simpleTabDefaults: Record<string, string[]> = { gateway: ['gateway/overview', 'gateway/model-pool'] };
  const commandItems: Array<{ view: string; label: string }> = [];
  const navigations: string[] = [];
  let assistantOpened = 0;

  // Mount minimal PlatformAssistant DOM nodes to test quick chips & openAssistantWithPrompt
  const assistantDialog = new TestNode('SECTION', focus); assistantDialog.id = 'platformAssistantDialog';
  const workCtx = new TestNode('P', focus); workCtx.id = 'platformAssistantWorkContext';
  const assistantInput = new TestNode('TEXTAREA', focus); assistantInput.id = 'platformAssistantInput';
  assistantDialog.appendChild(workCtx);
  assistantDialog.appendChild(assistantInput);
  body.appendChild(assistantDialog);

  const document = {
    documentElement: htmlEl,
    body,
    get activeElement() { return activeElement; },
    createElement: (tag: string) => new TestNode(tag.toUpperCase(), focus),
    getElementById: (id: string) => shell.querySelector('#' + id),
    querySelector: (sel: string) => shell.querySelector(sel),
    querySelectorAll: (sel: string) => shell.querySelectorAll(sel),
    addEventListener: (type: string, fn: (e: EventPayload) => unknown) => {
      docListeners.set(type, [...(docListeners.get(type) ?? []), fn]);
    },
  };

  const context = vm.createContext({
    document,
    window: {} as Record<string, unknown>,
    location: { pathname: '/dobs/ops-observability', origin: 'https://rdkstudio.d-robotics.cc' },
    Event: class MockEvent { constructor(public type: string) {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
    state,
    viewModuleChildren,
    viewAliases,
    moduleNavKey,
    viewMeta,
    simpleTabDefaults,
    commandItems,
    opsMemberMode: Boolean(options.member),
    opsTenantMode: Boolean(options.tenant),
    opsAdminToken: '',
    PlatformAssistant: { open: () => { assistantOpened += 1; } },
    setView: (route: string) => {
      navigations.push(route);
      const [name, child] = String(route).split('/');
      state.view = name;
      state.viewSource = route;
      state.viewChild = child || '';
    },
    applyAuthMode: (me: { admin?: boolean }) => {
      context.opsMemberMode = Boolean(me && !me.admin);
      return context.opsMemberMode;
    },
    renderAccess: () => {
      const gate = document.createElement('div');
      gate.id = 'authGate';
      const box = document.createElement('section');
      const form1 = document.createElement('form'); form1.className = 'access-form';
      const pass = document.createElement('input'); pass.id = 'obsLoginPassword'; pass.type = 'password';
      const btn1 = document.createElement('button'); btn1.type = 'submit'; btn1.className = 'btn primary'; btn1.textContent = '登录';
      form1.appendChild(pass); form1.appendChild(btn1);
      const hint = document.createElement('div'); hint.className = 'hint'; hint.textContent = '也可以使用运营令牌：';
      const form2 = document.createElement('form'); form2.className = 'access-form';
      const tok = document.createElement('input'); tok.id = 'opsTokenInput'; tok.type = 'password';
      const btn2 = document.createElement('button'); btn2.type = 'submit'; btn2.className = 'btn primary'; btn2.textContent = '登录';
      form2.appendChild(tok); form2.appendChild(btn2);
      box.appendChild(form1); box.appendChild(hint); box.appendChild(form2);
      gate.appendChild(box);
      body.appendChild(gate);
    },
    renderOverview: () => {
      const ov = document.getElementById('overviewContent')!;
      ov.replaceChildren();
      const details = document.createElement('details'); details.id = 'overviewDiagnostics';
      const legacy = document.createElement('section'); legacy.className = 'panel incident-section';
      legacy.textContent = '旧版事故工作台';
      details.appendChild(legacy);
      ov.appendChild(details);
    },
    loadAll: async () => {},
  });

  vm.runInContext(OPS_OBSERVABILITY_CONSOLIDATION_BOOT_SCRIPT, context);
  const hadPendingBeforeRun = htmlEl.classList.contains('obs-auth-pending');
  vm.runInContext(OPS_OBSERVABILITY_CONSOLIDATION_SCRIPT, context);

  return {
    shell, htmlEl, body, document, context, state, navigations,
    viewModuleChildren, viewAliases, commandItems, hadPendingBeforeRun,
    assistantOpened: () => assistantOpened,
    dispatchDocKey: (key: string) => {
      for (const fn of docListeners.get('keydown') ?? []) {
        fn({ target: body, key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
      }
    },
  };
}

test('pre-auth boot curtain prevents shell flash and releases cleanly on login or auth resolution', () => {
  const h = createConsolidationHarness();
  assert.equal(h.hadPendingBeforeRun, true, 'boot script must mark obs-auth-pending before first paint');
  assert.equal(h.htmlEl.classList.contains('obs-auth-pending'), true, 'remains pending before auth settles');

  h.context.renderAccess();
  assert.equal(h.htmlEl.classList.contains('obs-auth-pending'), false, 'renderAccess must immediately release curtain');

  const passToggle = h.shell.querySelector('.obs-password-toggle');
  const passInput = h.document.getElementById('obsLoginPassword')!;
  assert.ok(passToggle, 'password visibility toggle should be added');
  assert.equal(passInput.type, 'password');
  passToggle!.click();
  assert.equal(passInput.type, 'text');
  passToggle!.click();
  assert.equal(passInput.type, 'password');

  const tokenDisclosure = h.document.getElementById('obsTokenLoginDisclosure')!;
  assert.ok(tokenDisclosure, 'admin token form should collapse into a disclosure when SSO login is active');
  assert.equal(tokenDisclosure.tagName, 'DETAILS');
  const tokenSubmit = tokenDisclosure.querySelector('button[type="submit"]')!;
  assert.equal(tokenSubmit.classList.contains('primary'), false, 'secondary token login should not compete as primary CTA');
  assert.equal(tokenSubmit.textContent, '使用令牌登录');
});

test('3-space workspace switcher partitions sidebar without losing routes and respects member restrictions', () => {
  const h = createConsolidationHarness();
  const switcher = h.document.getElementById('workspaceSpaceSwitcher')!;
  const mobileSwitcher = h.document.getElementById('workspaceSpaceSwitcherMobile')!;
  assert.ok(switcher, 'workspace switcher should mount in header for desktop');
  assert.equal(switcher.parentElement?.tagName, 'HEADER');
  assert.equal(switcher.hidden, false);
  assert.ok(mobileSwitcher, 'mobile workspace switcher should mount inside moduleTabs');
  assert.equal(mobileSwitcher.hidden, false);

  // Default ops space: overview visible, collection/tasks & devices hidden by space class
  const overviewTab = h.shell.querySelector('.module-tab[data-view="overview"]')!;
  const collectionTab = h.shell.querySelector('.module-tab[data-view="collection/tasks"]')!;
  const devicesTab = h.shell.querySelector('.module-tab[data-view="devices"]')!;
  assert.equal(overviewTab.classList.contains('obs-space-hidden'), false);
  assert.equal(collectionTab.classList.contains('obs-space-hidden'), true);
  assert.equal(devicesTab.classList.contains('obs-space-hidden'), true);

  // Deep-link into skill-loop auto-switches to data space
  h.context.setView('skill-loop');
  assert.equal(collectionTab.classList.contains('obs-space-hidden'), false);
  assert.equal(overviewTab.classList.contains('obs-space-hidden'), true);

  // Deep-link into devices auto-switches to edge space
  h.context.setView('devices');
  assert.equal(devicesTab.classList.contains('obs-space-hidden'), false);
  assert.equal(collectionTab.classList.contains('obs-space-hidden'), true);

  // Member role hides both desktop and mobile workspace switchers and rules switcher bar
  h.context.applyAuthMode({ admin: false });
  assert.equal(switcher.hidden, true, 'restricted member role must not see admin 3-space switcher');
  assert.equal(mobileSwitcher.hidden, true, 'restricted member role must not see mobile 3-space switcher');
  assert.equal(h.document.getElementById('obsUnifiedRulesBarA')!.hidden, true);
});

test('gateway semantic investigation embeds as native gateway/semantic tab and intercepts sidebar link', () => {
  const h = createConsolidationHarness();
  assert.ok(h.viewModuleChildren.gateway.includes('semantic'));
  assert.deepEqual([...h.viewAliases['semantic-investigation']], ['gateway', 'semantic']);

  const tab = h.shell.querySelector('#view-gateway [data-module-tab="gateway/semantic"]');
  if (h.document.getElementById('view-gateway')) {
    assert.ok(tab, 'gateway switcher must include 请求语义排查 tab');
  }

  const legacyLink = h.document.getElementById('semanticInvestigationWorkspaceLink');
  if (legacyLink) {
    const ev = legacyLink.click();
    assert.equal(ev.defaultPrevented, true, 'clicking sidebar semantic link should stay inside SPA');
    assert.equal(h.navigations.at(-1), 'gateway/semantic');
  } else if (h.document.getElementById('view-gateway')) {
    h.context.setView('gateway/semantic');
  }

  if (h.document.getElementById('view-gateway')) {
    const frame = h.document.getElementById('gatewaySemanticFrame');
    assert.ok(frame, 'navigating to gateway/semantic lazily creates embedded semantic iframe');
    assert.match(frame!.src, /\/semantic-investigation\?embed=1&theme=light/);
  }
});

test('overview deduplicates legacy inline incident workbench and AI assistant exposes context-aware quick chips', () => {
  const h = createConsolidationHarness();
  h.context.renderOverview();
  const redirect = h.shell.querySelector('#overviewDiagnostics .obs-legacy-redirect');
  const fallback = h.document.getElementById('obsLegacyOverviewWorkbench');
  assert.ok(redirect, 'overview diagnostics should show unified redirect strip');
  assert.ok(fallback, 'legacy workbench remains accessible in collapsed fallback');
  assert.equal(fallback!.tagName, 'DETAILS');
  assert.ok(fallback!.querySelector('.incident-section'));

  // AI quick chips adapt per view
  h.context.setView('gateway/overview');
  const chips = h.shell.querySelectorAll('#obsAiQuickBar .obs-ai-quick-chip');
  assert.ok(chips.length >= 2);
  assert.match(chips[0].textContent, /模型池|Fallback/);
  chips[0].click();
  assert.equal(h.document.getElementById('platformAssistantInput')!.value, chips[0].textContent);

  // ObsShell declarative API opens assistant & onboarding hub
  h.context.window.ObsShell.openAssistantWithPrompt('查看最近 5xx');
  assert.equal(h.assistantOpened(), 1);
  assert.equal(h.document.getElementById('platformAssistantInput')!.value, '查看最近 5xx');

  h.context.window.ObsShell.openOnboarding();
  const onboarding = h.document.getElementById('obsOnboardingBackdrop')!;
  assert.equal(onboarding.hidden, false);
  assert.equal(onboarding.querySelectorAll('.obs-onboarding-card').length, 4);
  h.dispatchDocKey('Escape');
  assert.equal(onboarding.hidden, true);
});

test('all standalone sub-workspaces use unified Diting warm light/dark design tokens', async () => {
  assert.equal(COLLECTION_WORKSPACE_STYLE.includes('#215d53'), false, 'collection workspace must not hardcode teal primary');
  assert.match(COLLECTION_WORKSPACE_STYLE, /var\(--green,#c2410c\)/);

  const dcHtml = renderDataCenterPage();
  assert.equal(dcHtml.includes('#147c73'), false, 'data center must not use legacy teal accent');
  assert.match(dcHtml, /--bg:#faf9f6/);
  assert.match(dcHtml, /--accent:#c2410c/);

  const semFile = fileURLToPath(new URL('./semantic-investigation-page.ts', import.meta.url));
  if (existsSync(semFile)) {
    const mod = await import('./semantic-investigation-page.js');
    const semHtml = mod.renderSemanticInvestigationPage();
    assert.equal(semHtml.includes('#eeeff6'), false, 'semantic investigation must not use legacy purple-gray canvas');
    assert.equal(semHtml.includes('#5441b4'), false, 'semantic investigation must not use legacy purple focus');
    assert.match(semHtml, /html\.ob-embed/);
    assert.match(semHtml, /dobs-theme/);
  }

  const llmHtml = renderEdgeLlmPage();
  assert.equal(llmHtml.includes('#08786d'), false, 'edge-llm must not use legacy teal accent');
  assert.match(llmHtml, /--bg:#faf9f6/);
  assert.match(llmHtml, /ops-theme/);

  assert.match(OPS_OBSERVABILITY_HTML, /obs-auth-pending/);
  assert.ok(OPS_OBSERVABILITY_CONSOLIDATION_STYLE.includes('.obs-space-switcher'));
});
