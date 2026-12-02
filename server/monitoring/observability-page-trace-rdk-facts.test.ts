import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { OPS_OBSERVABILITY_SCRIPT_TRACE_DETAIL } from './observability-page-script-trace-detail.js';

function harness(admin = true, targetCount = 1, hold = false) {
  interface Element {
    tagName: string;
    textContent: string;
    isConnected: boolean;
    nodes: Element[];
    dataset: Record<string, string>;
    attributes: Map<string, string>;
    click: () => Promise<void>;
    type: string;
    setAttribute(key: string, value: string): void;
    removeAttribute(key: string): void;
    getAttribute(key: string): string | null;
    addEventListener(key: string, callback: () => Promise<void>): void;
    appendChild(node: Element): Element;
  }
  function element(tagName = '', textContent = ''): Element {
    return {
      tagName, textContent, isConnected: true, nodes: [] as Element[], dataset: {} as Record<string, string>,
      attributes: new Map<string, string>(), click: async () => {}, type: '',
      setAttribute(key: string, value: string) { this.attributes.set(key, value); },
      removeAttribute(key: string) { this.attributes.delete(key); },
      getAttribute(key: string) { return this.attributes.get(key) ?? null; },
      addEventListener(key: string, callback: () => Promise<void>) { if (key === 'click') this.click = callback; },
      appendChild(node: Element) { this.nodes.push(node); return node; },
    };
  }
  const root = element();
  const grid = element();
  const run = { deviceRef: 'device-opaque', deviceModel: 'RDK X5' };
  const visits: string[] = [];
  const requests: string[] = [];
  let resolve!: (value: { targetCount: number }) => void;
  const inFlight = new Promise<{ targetCount: number }>(done => { resolve = done; });
  const context = vm.createContext({
    obsAuthState: { me: { admin } }, obsScopeBlocked: false, opsMemberMode: false, opsTenantMode: false, opsAdminToken: '',
    state: { traceDetailData: { run } }, adminTenantQuery: () => '', traceDetailIdentityKey: () => 'scope-a',
    setView: (view: string) => visits.push(view),
    request: (path: string) => { requests.push(path); return hold ? inFlight : Promise.resolve({ targetCount }); },
    make: (type: string, _style: string, text: string) => element(type, text),
    add: (parent: Element, type: string, _style: string, text: string) => parent.appendChild(element(type, text)),
    traceText: (text: string) => String(text), root, grid, run,
  });
  vm.runInContext(OPS_OBSERVABILITY_SCRIPT_TRACE_DETAIL + '\nrenderTraceRdkFacts(root,grid,run);', context);
  return { root, grid, visits, requests, context, resolve };
}

test('Run metadata is preserved; device log navigation uses verified admin capability without automatic target selection', async () => {
  const denied = harness(false);
  assert.match(JSON.stringify(denied.grid), /RDK X5.*device-opaque.*未上报/);
  assert.equal(denied.root.nodes.length, 0);
  assert.deepEqual(denied.requests, []);

  const allowed = harness();
  const button = allowed.root.nodes[0].nodes.find(node => node.tagName === 'button');
  await button?.click();
  assert.deepEqual(allowed.requests, ['/api/ops/observability/rdk-logs/capabilities']);
  assert.deepEqual(allowed.visits, ['devices/logs']);
  const absent = harness(true, 0);
  await absent.root.nodes[0].nodes.find(node => node.tagName === 'button')?.click();
  assert.match(JSON.stringify(absent.root), /没有可选的已配置目标/);
  assert.deepEqual(absent.visits, []);
});

test('a late log capability result cannot navigate after identity revocation', async () => {
  const h = harness(true, 1, true);
  const click = h.root.nodes[0].nodes.find(node => node.tagName === 'button')?.click();
  h.context.obsAuthState.me.admin = false;
  h.resolve({ targetCount: 1 });
  await click;
  assert.deepEqual(h.visits, []);
});
