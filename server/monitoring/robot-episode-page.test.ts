import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { ROBOT_EPISODE_PAGE_SCRIPT, renderRobotEpisodePage } from './robot-episode-page.js';

class Node {
  children: Node[] = [];
  parent: Node | null = null;
  textContent = '';
  className = '';
  value = '';
  id = '';
  type = '';
  disabled = false;
  hidden = false;
  control: Node | undefined;
  attributes: Record<string, string> = {};
  listeners: Record<string, Array<(event: unknown) => unknown>> = {};
  constructor(readonly tagName: string) {}
  appendChild(node: Node): Node { node.parent = this; this.children.push(node); return node; }
  replaceChildren(...nodes: Node[]) { this.children.forEach((node) => { node.parent = null; }); this.children = []; nodes.forEach((node) => this.appendChild(node)); }
  setAttribute(name: string, value: string) { this.attributes[name] = String(value); }
  addEventListener(name: string, listener: (event: unknown) => unknown) { (this.listeners[name] ||= []).push(listener); }
  async fire(name: string) { for (const listener of this.listeners[name] || []) await listener({ preventDefault() {}, target: this }); }
}

const walk = (node: Node): Node[] => [node, ...node.children.flatMap(walk)];
const text = (node: Node): string => walk(node).map((item) => item.textContent).join(' ');
const settle = () => new Promise((resolve) => setImmediate(resolve));

const capabilities = {
  capabilities: {
    contract: 'rdk.robot-episode.v1',
    failureTypes: [
      { failureType: 'grasp_failed', defaultDomain: 'model_decision', defaultLayer: 'policy' },
      { failureType: 'occlusion', defaultDomain: 'perception_input', defaultLayer: 'policy' },
    ],
    failureLayers: ['task', 'policy', 'control', 'unknown'],
    readOnly: false,
  },
  readOnly: false,
};
const skill = {
  skillId: 'pick_place',
  version: '1.2.0',
  displayName: '抓放',
  parameters: { speed_scale: { type: 'number' } },
  preconditions: [],
  errorCodes: [{ code: 'E_GRASP_EMPTY', description: '未夹到物体', retryable: true }],
  timeoutMs: 30000,
  retry: { maxAttempts: 2, backoffMs: 500, idempotent: false },
  safety: { approval: 'operator', emergencyStop: true },
  contentHash: 'hash-1',
  registeredAt: '2026-12-22T09:00:00.000Z',
  registeredBy: 'alice',
};
const episode = {
  episodeId: 'ep-1',
  robotId: 'arm-01',
  skillId: 'pick_place',
  skillVersion: '1.2.0',
  policyVersion: 'policy-a',
  modelHash: 'model-hash-1',
  environment: 'real',
  dataSource: 'real_robot',
  scenarioKey: 'table-pick',
  startedAt: '2026-12-22T10:00:00.000Z',
  endedAt: '2026-12-22T10:00:02.000Z',
  durationMs: 2000,
  status: 'failed',
  failureType: 'grasp_failed',
  failureDomain: 'model_decision',
  failureLayer: 'policy',
  recoveryCount: 1,
  attempts: 2,
  params: { speed_scale: 0.5 },
  layerLatencyMs: { policy: 1500, control: 500 },
  crossLayerEvents: { replans: 1, takeovers: 0, safetyStops: 0 },
  assetRefs: [{ assetId: 'asset-1', kind: 'raw_frame', sha256: 'abc' }],
  fingerprint: 'fp',
  receivedAt: '2026-12-22T10:00:03.000Z',
  confirmedFailureType: null,
  confirmedFailureDomain: null,
  confirmedFailureLayer: null,
  confirmedAt: null,
};
const summary = {
  total: 1,
  succeeded: 0,
  failed: 1,
  successRate: 0,
  failureTypes: [{ failureType: 'grasp_failed', domain: 'model_decision', count: 1 }],
  failureLayers: [{ layer: 'policy', count: 1 }],
  recovery: { episodesWithRecovery: 1, totalRecoveries: 1, avgPerEpisode: 1 },
  latency: { p50Ms: 2000, p95Ms: 2000, maxMs: 2000 },
  byEnvironment: [{ environment: 'real', total: 1, succeeded: 0, successRate: 0, p50Ms: 2000, p95Ms: 2000 }],
  layerLatency: [{ environment: 'real', layer: 'policy', samples: 1, avgMs: 1500 }],
  crossLayer: { replans: 1, takeovers: 0, safetyStops: 0, episodesWithIntervention: 1 },
  funnel: {
    total: 1,
    failures: 1,
    confirmedFailures: 0,
    confirmedRate: 0,
    failuresWithAssets: 1,
    reproducibleFailures: 0,
    reproducibleRate: 0,
    provenance: { withPolicyVersion: 1, withModelHash: 1, withScenarioKey: 1, withAssets: 1 },
  },
  simRealPairs: [],
};

const snapshot = {
  snapshotId: 'snap-1',
  name: '失败样本',
  contentHash: 'snap-hash-1',
  requestHash: 'req-hash-1',
  sourceRevision: 1,
  episodeCount: 1,
  selection: { kind: 'filter', filter: { status: 'failed' } },
  createdAt: '2026-12-22T11:00:00.000Z',
  createdBy: 'alice',
  recordedRevision: 2,
};
const benchmarkRun = {
  runId: 'run-1',
  benchmarkId: 'bench-1',
  snapshotId: 'snap-1',
  snapshotContentHash: 'snap-hash-1',
  baselinePolicyVersion: 'policy-a',
  candidatePolicyVersion: 'policy-b',
  sourceRevision: 2,
  baseline: { policyVersion: 'policy-a', episodes: 1, succeeded: 1, successRate: 1, failureTypes: [], failureLayers: [], p50Ms: 1000, p95Ms: 1000, avgRecoveryCount: 0, scenarioKeys: ['table-pick'] },
  candidate: { policyVersion: 'policy-b', episodes: 1, succeeded: 0, successRate: 0, failureTypes: [{ failureType: 'grasp_failed', domain: 'model_decision', count: 1 }], failureLayers: [{ layer: 'policy', count: 1 }], p50Ms: 2000, p95Ms: 2000, avgRecoveryCount: 1, scenarioKeys: ['table-pick'] },
  delta: { successRate: -1, p50Ms: 1000, p95Ms: 1000, avgRecoveryCount: 1 },
  newFailureTypes: ['grasp_failed'],
  resolvedFailureTypes: [],
  missingScenarios: [],
  extraScenarios: [],
  gate: { decision: 'fail', reasons: [{ code: 'success_rate_regression', detail: 'successRate delta -1 < -0.05' }, { code: 'new_failure_type', detail: 'grasp_failed' }] },
  requestHash: 'run-req-1',
  createdAt: '2026-12-22T11:05:00.000Z',
  createdBy: 'alice',
  recordedRevision: 3,
};
const benchmark = {
  benchmarkId: 'bench-1',
  name: '回归门禁',
  snapshotId: 'snap-1',
  snapshotContentHash: 'snap-hash-1',
  baselinePolicyVersion: 'policy-a',
  thresholds: { minSuccessRateDelta: -0.05, maxP95LatencyDeltaMs: null, maxAvgRecoveryDelta: null, failOnNewFailureType: true, requireSameScenarioCoverage: true, minSamplesPerPolicy: 1 },
  contentHash: 'bench-hash-1',
  createdAt: '2026-12-22T11:02:00.000Z',
  createdBy: 'alice',
  recordedRevision: 3,
  runCount: 1,
  latestRun: benchmarkRun,
};
const diagnosis = {
  diagnosisId: 'vision:run-1',
  source: 'vision_workshop',
  experimentId: 'exp-1',
  runId: 'run-1',
  verdict: 'perception_degraded',
  failureType: 'perception_degraded',
  failureDomain: 'perception_input',
  failureLayer: 'policy',
  qualityFlags: ['overexposed', 'color_cast'],
  metrics: { meanLuma: 0.7 },
  adjustments: 2,
  goalSatisfied: false,
  frameHash: 'c'.repeat(64),
  evidenceRefs: [],
  fingerprint: 'fp-1',
  receivedAt: '2026-12-22T11:10:00.000Z',
  recordedRevision: 4,
};
const lineage = {
  episodeId: 'ep-1',
  snapshots: [{ ...snapshot, benchmarkCount: 1 }],
  benchmarks: [benchmark],
  perceptionDiagnoses: [{ diagnosisId: 'vision:run-1', verdict: 'perception_degraded', source: 'vision_workshop', receivedAt: '2026-12-22T11:10:00.000Z' }],
};

function setup(options: { readOnly?: boolean } = {}) {
  const ids = ['consoleLink', 'visionLink', 'refresh', 'readOnlyNotice', 'feedback', 'filters', 'summary', 'funnel', 'episodes', 'detail', 'layers', 'pairs', 'snapshots', 'benchmarks', 'diagnoses', 'skills'];
  const byId = new Map<string, Node>();
  for (const id of ids) {
    const node = new Node('div');
    node.id = id;
    byId.set(id, node);
  }
  const requests: Array<{ path: string; options: any }> = [];
  const session = new Map<string, string>([['d_obs_admin_token', 'admin-fixture'], ['d_obs_sso_session', 'sso-fixture']]);
  const local = new Map<string, string>();
  const document = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => new Node(tag),
  };
  const window: any = {
    document,
    location: { pathname: '/dobs/ops-observability/robot-episodes', href: 'https://example.test/dobs/ops-observability/robot-episodes', origin: 'https://example.test', search: '' },
    history: { replaceState() {} },
    URL,
    URLSearchParams,
    sessionStorage: { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, value: string) => { session.set(key, value); } },
    localStorage: { getItem: (key: string) => local.get(key) ?? null, setItem: (key: string, value: string) => { local.set(key, value); } },
    fetch: async (path: string, request: any) => {
      requests.push({ path, options: request });
      const suffix = path.replace('/dobs/api/ops/observability/robot-episodes', '');
      const method = request.method || 'GET';
      let data: any = { ok: true, contract: 'rdk.robot-episode.v1' };
      if (suffix === '/capabilities') data = { ...data, capabilities: capabilities.capabilities, readOnly: Boolean(options.readOnly) };
      else if (suffix === '/skills') data = { ...data, revision: 1, skills: [skill] };
      else if (suffix.startsWith('/episodes?') || suffix === '/episodes') data = { ...data, revision: 1, episodes: [episode] };
      else if (suffix.startsWith('/episodes/') && suffix.endsWith('/lineage')) data = { ...data, ...lineage };
      else if (suffix.startsWith('/episodes/') && suffix.endsWith('/classification') && method === 'POST') data = { ...data, revision: 2, episode: { ...episode, confirmedFailureType: 'occlusion', confirmedFailureDomain: 'perception_input' } };
      else if (suffix.startsWith('/summary')) data = { ...data, revision: 1, summary };
      else if (suffix === '/snapshots') data = { ...data, revision: 1, snapshots: [snapshot] };
      else if (suffix === '/benchmarks') data = { ...data, revision: 1, benchmarks: [benchmark] };
      else if (suffix.startsWith('/perception-diagnoses')) data = { ...data, revision: 1, diagnoses: [diagnosis] };
      return { ok: true, status: 200, async json() { return data; } };
    },
  };
  window.window = window;
  vm.runInNewContext(ROBOT_EPISODE_PAGE_SCRIPT, window);
  return { byId, requests, text: (id: string) => text(byId.get(id)!), clickButton: async (rootId: string, label: string) => {
    const button = walk(byId.get(rootId)!).find((node) => node.tagName === 'button' && node.textContent === label);
    assert.ok(button, 'expected button ' + label);
    await button.fire('click');
    await settle();
  }, walk: (id: string) => walk(byId.get(id)!) };
}

test('renders robot episode page shell and script without inline HTML sinks', () => {
  const html = renderRobotEpisodePage();
  assert.match(html, /<title>地听 · 机器人执行回执<\/title>/);
  for (const id of ['filters', 'summary', 'funnel', 'episodes', 'detail', 'layers', 'pairs', 'snapshots', 'benchmarks', 'diagnoses', 'skills', 'feedback']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /返回可观测中心/);
  new vm.Script(ROBOT_EPISODE_PAGE_SCRIPT);
  assert.doesNotMatch(ROBOT_EPISODE_PAGE_SCRIPT, /innerHTML/);
  assert.match(ROBOT_EPISODE_PAGE_SCRIPT, /robot-episodes/);
});

test('loads ledger, shows summary and episode, and confirms failure attribution with revision', async () => {
  const h = setup();
  await settle();
  await settle();
  assert.ok(h.requests.some((item) => item.path.endsWith('/capabilities')));
  assert.ok(h.requests.some((item) => item.path.endsWith('/episodes')));
  assert.ok(h.requests.some((item) => item.path.endsWith('/summary')));
  for (const request of h.requests) {
    assert.equal(request.options.credentials, 'same-origin');
    assert.equal(request.options.headers['x-admin-token'], 'admin-fixture');
    assert.equal(request.options.headers['x-rdk-sso-session'], 'sso-fixture');
  }
  assert.match(h.text('summary'), /执行汇总/);
  assert.match(h.text('summary'), /失败分布/);
  assert.match(h.text('summary'), /抓取失败/);
  assert.match(h.text('episodes'), /ep-1/);
  assert.match(h.text('episodes'), /动作策略 \(Sys 1\)/);
  assert.match(h.text('detail'), /Episode 详情 · ep-1/);
  assert.match(h.text('detail'), /speed_scale/);
  assert.match(h.text('detail'), /模型哈希/);
  assert.match(h.text('detail'), /model-hash-1/);
  assert.match(h.text('funnel'), /闭环转化漏斗/);
  assert.match(h.text('funnel'), /可复现失败样本/);
  assert.match(h.text('layers'), /分层观测/);
  assert.match(h.text('layers'), /重规划 1 次/);
  assert.match(h.text('snapshots'), /冻结数据集快照/);
  assert.match(h.text('snapshots'), /snap-1/);
  assert.match(h.text('snapshots'), /失败样本/);
  assert.match(h.text('benchmarks'), /Benchmark 与回归门禁/);
  assert.match(h.text('benchmarks'), /bench-1/);
  assert.match(h.text('benchmarks'), /未通过/);
  assert.match(h.text('benchmarks'), /success_rate_regression/);
  assert.match(h.text('diagnoses'), /感知诊断回执/);
  assert.match(h.text('diagnoses'), /vision:run-1/);
  assert.match(h.text('diagnoses'), /感知退化/);
  assert.match(h.text('detail'), /双向血缘/);
  assert.match(h.text('detail'), /snap-1/);
  assert.match(h.text('detail'), /bench-1/);
  assert.match(h.text('skills'), /pick_place/);
  assert.ok(h.requests.some((item) => item.path.endsWith('/perception-diagnoses?limit=50')));
  assert.ok(h.requests.some((item) => item.path.endsWith('/episodes/ep-1/lineage')));
  assert.equal((h.byId.get('consoleLink') as any).href, '/dobs/ops-observability');

  await h.clickButton('detail', '确认归因');
  await settle();
  const posts = h.requests.filter((item) => item.options.method === 'POST');
  assert.equal(posts.length, 1);
  assert.match(posts[0].path, /\/episodes\/ep-1\/classification$/);
  assert.equal(posts[0].options.headers['X-RDK-Ops-Action'], 'observability');
  assert.equal(posts[0].options.headers['content-type'], 'application/json');
  const body = JSON.parse(posts[0].options.body);
  assert.deepEqual(body, { expectedRevision: 1, failureType: 'grasp_failed', failureDomain: 'model_decision', failureLayer: 'policy' });
  assert.match(h.text('feedback'), /已确认 ep-1/);
});

test('read-only access disables failure confirmation', async () => {
  const h = setup({ readOnly: true });
  await settle();
  await settle();
  assert.equal(h.byId.get('readOnlyNotice')!.hidden, false);
  const confirm = h.walk('detail').find((node) => node.tagName === 'button' && node.textContent === '确认归因');
  assert.ok(confirm);
  assert.equal(confirm.disabled, true);
  assert.equal(h.requests.some((item) => item.options.method === 'POST'), false);
});
