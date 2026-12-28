import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT } from './observability-page-signal-logs.js';

// Exercise the actual shipped renderer with a controlled clock and no network.
function render(waitMs: number, attempt = 0) {
  const elements = new Map<string, ReturnType<typeof element>>();
  const timers = new Map<number, () => void>();
  const retries: number[] = [];
  let active = true;
  function element(textContent = '') {
    return {
      textContent, disabled: false, onclick: () => {},
      classList: { add() {} }, setAttribute() {}, replaceChildren() {}, insertBefore() {},
      remove() {}, focus() {},
      querySelector(key: string): unknown { return elements.get(key.slice(1)); },
    };
  }
  const context = vm.createContext({
    add(_parent: unknown, _tag: string, cls: string, label = '') {
      const node = element(label);
      elements.set(label || cls, node);
      if (cls) elements.set(cls, node);
      return node;
    },
    setTimeout(fn: () => void, ms: number) { timers.set(ms, fn); return ms; },
    clearTimeout(id: number) { timers.delete(id); },
    target: element(), attempt, current: () => active,
    refresh: (next: number) => retries.push(next),
    scope: { runRef: 'ref', environment: 'production', to: 500 },
    data: { runRef: 'ref', environment: 'production', rows: [], events: [],
      delivery: { source: 'desktop', waitMs } },
  });
  vm.runInContext(OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT, context);
  vm.runInContext('renderTaskLogRecords(target,data,scope,attempt,current,refresh)', context);
  return { elements, timers, retries, leave() { active = false; } };
}

test('late logs show sync progress, with one cancellable timer and a single manual retry', () => {
  const { elements, timers, retries } = render(60000);
  assert.match(elements.get('signal-log-result')!.textContent, /等待同步/);
  assert.deepEqual([...timers.keys()], [3000]);
  elements.get('停止自动复查')!.onclick();
  assert.equal(timers.size, 0);
  elements.get('立即复查')!.onclick();
  elements.get('立即复查')!.onclick();
  assert.deepEqual(retries, [0]);
});

test('navigation invalidates a pending retry and the last poll rounds the remaining wait up to whole seconds', () => {
  const away = render(1200, 1);
  away.leave();
  away.timers.get(2000)!();
  assert.deepEqual(away.retries, []);
  const here = render(1200, 1);
  here.timers.get(2000)!();
  assert.deepEqual(here.retries, [2]);
  for (const ended of [render(0), render(60000, 7)]) {
    assert.equal(ended.timers.size, 0);
    assert(!ended.elements.has('停止自动复查'));
    assert(ended.elements.has('立即复查'));
  }
});

test('diagnosis keeps follow-up success distinct from resolution and excludes cancelled tasks', () => {
  for (const outcome of ['error', 'completed_partial', 'cancelled', 'completed']) {
    const text: string[] = [];
    const context = vm.createContext({
      task: { category: 'network', execution: { outcome }, delivery: { source: 'desktop' },
        followup: { startedAt: '2026-12-01T01:00:00Z', outcome: 'completed' } },
      add(_parent: unknown, _tag: string, _cls: string, label = '') { text.push(label); return {}; },
      when: () => '10:00',
    });
    vm.runInContext(OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT, context);
    vm.runInContext("renderTaskDiagnosis({},task,'',()=>true,()=>{})", context);
    if (outcome === 'completed' || outcome === 'cancelled') assert.equal(text.length, 0);
    else {
      assert.match(text.join(' '), /网络连接异常.*不能据此认定原问题已解决/);
      assert.ok(text.includes('复查后续结果') && text.includes('复制排障摘要'));
    }
  }
});
