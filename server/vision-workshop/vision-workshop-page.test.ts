import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import { renderVisionWorkshopPage, VISION_WORKSHOP_SCRIPT } from './vision-workshop-page.js';
import { visionAcceptancePlanInput, visionAcceptanceRecordInput } from './vision-workshop-domain-types.js';
import { evaluateVisionAcceptance } from './vision-workshop-delivery.js';

type Event = { preventDefault(): void; target?: Node; key?: string; shiftKey?: boolean };
class Node {
  children: Node[] = [];
  parent: Node | null = null;
  textContent = '';
  className = '';
  value = '';
  id = '';
  type = '';
  checked = false;
  disabled = false;
  hidden = false;
  open = false;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  listeners: Record<string, Array<(event: Event) => unknown>> = {};
  files: Array<{ name: string; size: number }> = [];
  classList = {
    add: (...names: string[]) => { this.className = [...new Set([...this.className.split(' '), ...names])].join(' ').trim(); },
    toggle: (name: string, enabled: boolean) => { const names = this.className.split(' ').filter(item => item && item !== name); if (enabled) names.push(name); this.className = names.join(' '); },
  };
  constructor(readonly tagName: string) {}
  get innerHTML(): never { throw new Error('Untrusted HTML read'); }
  set innerHTML(_value: string) { throw new Error('Untrusted HTML write'); }
  get isConnected(): boolean { return this.tagName === 'body' || Boolean(this.parent?.isConnected); }
  appendChild(node: Node): Node { node.parent = this; this.children.push(node); return node; }
  replaceChildren(...nodes: Node[]) { this.children.forEach(node => { node.parent = null; }); this.children = []; nodes.forEach(node => this.appendChild(node)); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); this.parent = null; }
  setAttribute(name: string, value: string) { this.attributes[name] = String(value); }
  removeAttribute(name: string) { delete this.attributes[name]; }
  addEventListener(name: string, listener: (event: Event) => unknown) { (this.listeners[name] ||= []).push(listener); }
  querySelectorAll(selector: string) { const tags = selector.split(','); return all(this).slice(1).filter(node => tags.includes(node.tagName)); }
  focus() {}
  click() { return this.fire('click'); }
  reset() {}
  async fire(type: string) { for (const listener of this.listeners[type] || []) await listener({ preventDefault() {}, target: this }); }
}
const all = (node: Node): Node[] => [node, ...node.children.flatMap(all)];
const content = (node: Node): string => all(node).map(item => item.textContent).join(' ');
const settle = () => new Promise(resolve => setImmediate(resolve));
async function waitUntil(observed: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!observed()) {
    assert.ok(Date.now() < deadline, 'expected asynchronous UI outcome before deadline');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}
const capability = { bringup: { status: 'unavailable', reason: 'adapter_not_configured' }, capture: { status: 'unavailable' }, apply: { status: 'unavailable' }, limits: { maxRawBytes: 67108864 } };
const sample = { id: 'sample-1', filename: 'backlight.raw', metadata: { scene: '逆光', width: 2, height: 2, bitDepth: 10, bayer: 'RGGB', packing: 'unpacked16le', stride: 4, blackLevel: 0, whiteLevel: 1023 } };
const frameAnalysis = { pixelCount: 6, sampledPixels: 6, meanLuma: 0.5, stdLuma: 0.5, nearBlackRatio: 0.5, nearWhiteRatio: 0.5, channelMeans: { r: 0.5, g: 0.5, b: 0.5 }, lumaHistogram: [0.5, ...new Array<number>(30).fill(0), 0.5], channelHistograms: { r: [0.5, ...new Array<number>(30).fill(0), 0.5], g: [0.5, ...new Array<number>(30).fill(0), 0.5], b: [0.5, ...new Array<number>(30).fill(0), 0.5] }, roi: { x: 0, y: 0, width: 3, height: 2 }, method: 'png-output-statistics', limitations: ['fixture'] };
const trendSeries = [ { frameId: 'frame-1', scene: '目标卡基线档', capturedAt: '2026-10-22T09:00:00Z', meanDeltaE: 6.4, maxDeltaE: 8, grayMaxLumaDelta: 1.2, whiteBalanceOffset: { aStar: 0, bStar: 0 }, sampledPixels: 64896 }, { frameId: 'frame-2', scene: '目标卡调参后', capturedAt: '2026-10-22T09:10:00Z', meanDeltaE: 2.1, maxDeltaE: 3, grayMaxLumaDelta: 0.4, whiteBalanceOffset: { aStar: 0, bStar: 0 }, sampledPixels: 64896 } ];
const targetAnalysis = { patches: [ { name: '灰阶01', kind: 'gray', reference: { r: 0, g: 0, b: 0 }, observed: { r: 2.1, g: 1.8, b: 1.9 }, deltaE: 0.41 }, { name: '纯红', kind: 'color', reference: { r: 255, g: 0, b: 0 }, observed: { r: 248.2, g: 3.4, b: 5.1 }, deltaE: 3.12 } ], meanDeltaE: 1.76, maxDeltaE: 3.12, grayMaxLumaDelta: 0.41, whiteBalanceOffset: { aStar: 0.21, bStar: -0.14 }, sampledPixels: 46080, method: 'target-chart-v1', limitations: ['参考值为模块定义的 sRGB 数值', '不构成画质总分'] };
const baseline = { id: 'baseline-1', hash: 'baseline-hash', tuning: { sharpen: { strength: 0 } }, rules: [{ path: '/sharpen/strength', label: '锐化强度', min: 0, max: 10 }] };
const candidate = { id: 'candidate-1', title: '细节候选', hash: 'a'.repeat(64), baselineHash: baseline.hash, patches: [{ path: '/sharpen/strength', value: 2, reason: '保留边缘细节' }], source: 'model', model: 'test-model', verification: 'unverified' };
const experiment = () => ({ id: 'experiment-1', title: '逆光实验', goal: '减少噪声，保留细节', targetId: undefined as string | undefined, board: undefined as string | undefined, sensorVendor: undefined as string | undefined, sensorModel: undefined as string | undefined, sdkVersion: undefined as string | undefined, cameraInterface: undefined as string | undefined, cameraMode: undefined as string | undefined, createdAt: '2026-10-12T01:00:00Z', baseline: null as any, baselineHistory: [] as any[], samples: [] as any[], candidates: [] as any[], processedImages: [] as any[], cameraFrames: [] as any[], evaluations: [] as any[], comparisons: [] as any[], deviceRuns: [] as any[], aiDebugRuns: [] as any[], selectedCandidateId: null as string | null, bytesStored: 0 as number });
type Experiment = ReturnType<typeof experiment>;
type Request = { path: string; options: { method?: string; headers: Record<string, string>; body?: unknown; credentials: string } };
function setup(options: { localOperatorLogin?: boolean; unauthorizedListGate?: Promise<void>; requiredToken?: string; denySessionStorage?: boolean; creationCapacity?: Record<string, unknown>; creationFailure?: string; failedCalibrationEngines?: boolean; experiment?: Experiment; experiments?: Experiment[]; delivery?: any; deliveryAfterSelection?: any; failedDelivery?: boolean; failedAcceptance?: 'plan' | 'record'; deliveryAfterRecord?: any; deliveryDeferred?: (id: string) => Promise<void>; failedList?: boolean; failedListCode?: string; failedCandidate?: boolean; failedCapabilities?: boolean; capabilities?: Record<string, unknown>; token?: string; session?: string; deviceResults?: Record<string, unknown>; failedDevice?: string; failedDeviceCode?: string; failedDeviceMessage?: string; unsavedRecovery?: string; beforeDeviceRequest?: (operation: string) => void | Promise<void>; debugRun?: any; debugPollRun?: any; failedDebug?: boolean; failedDebugPoll?: boolean; readiness?: any; failedReadiness?: boolean; calibrationTasks?: any[]; calibrationAssets?: any[]; calibrationEngines?: any[]; failedCalibrationList?: boolean; failedCalibrationRun?: boolean; pluginPackages?: any[]; failedPluginPackages?: boolean; packageBlob?: Blob; binaryChunks?: Uint8Array[]; binaryDeclaredLength?: string | null; binaryEncoding?: string; binaryReadFailure?: boolean; binaryGate?: Promise<void>; frameAnalysis?: any; failedFrameAnalysis?: boolean; targetAnalysis?: any; trendSeries?: any[] } = {}) {
  const ids = new Map<string, Node>();
  const storage = new Map([['d_obs_admin_token', options.token || ''], ['d_obs_sso_session', options.session || '']]);
  const storageWrites: string[] = [];
  const body = new Node('body');
  ['logsLink', 'consoleLink', 'experimentCount', 'newExperiment', 'experimentList', 'workspace', 'feedback', 'hardwareNotice', 'atomicCapabilities', 'pluginPackageLinks', 'createModal', 'closeModal', 'createForm', 'createSubmit', 'createError', 'experimentTitle', 'experimentGoal', 'sensorModel', 'sdkVersion', 'experimentBoard', 'sensorVendor', 'cameraInterface', 'cameraMode', 'adapterTarget', 'createReadiness', 'createCapacity', 'createDeviceDetails'].forEach(id => { const node = new Node(id.endsWith('Form') ? 'form' : 'div'); node.id = id; ids.set(id, node); body.appendChild(node); });
  for (const id of ['localAccess', 'localAccessForm', 'localAccessToken', 'localAccessError', 'localAccessSubmit']) { const node = new Node(id === 'localAccessForm' ? 'form' : id === 'localAccessToken' ? 'input' : 'div'); node.hidden = true; ids.set(id, node); body.appendChild(node); }
  body.dataset.localOperatorLogin = String(options.localOperatorLogin === true);
  const steps = [0, 1, 2, 3].map(index => { const node = new Node('button'); node.dataset.step = String(index); body.appendChild(node); return node; });
  let current = options.experiment || options.experiments?.[0];
  let currentDelivery = options.delivery;
  const deliveryDefault = (id: string) => ({ contract: 'rdk.vision-workshop.delivery.v1', experimentId: id, workshopReady: false, blockers: ['acceptance_plan_required'], targets: [], selectedTargetId: null, vendorArtifacts: [], acceptancePlan: null, quality: { status: 'not_configured', failedCriteria: [], missingCriteria: [] }, tuning: { independentDeployment: 'unverified' }, restoration: { status: 'pending' } });
  let calibrationTasks = options.calibrationTasks || []; const calibrationAssets = options.calibrationAssets || [];
  const requests: Request[] = [];
  const timers = new Map<number, () => unknown>(); let nextTimerId = 0;
  const binaryStats = { reads: 0, cancels: 0, legacyBlobCalls: 0 }; const createdBlobs: Blob[] = [];
  const urlClass = class extends URL { static createObjectURL(blob: Blob) { createdBlobs.push(blob); return 'blob:test-preview'; } static revokeObjectURL() {} };
  const context = vm.createContext({
    document: {
      body, activeElement: null,
      createElement: (tag: string) => new Node(tag),
      createElementNS: (_ns: string, tag: string) => new Node(tag),
      getElementById: (id: string) => ids.get(id) || all(body).find(node => node.id === id),
      addEventListener() {},
      querySelectorAll: (selector: string) => selector === '[data-step]' ? steps : selector.includes('#workspace') ? all(ids.get('workspace')!).filter(node => ['button', 'input', 'select', 'textarea'].includes(node.tagName)) : [],
    },
    location: { pathname: '/dobs/ops-observability/vision-workshop', href: 'https://example.test/dobs/ops-observability/vision-workshop' },
    sessionStorage: { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => { if (options.denySessionStorage) throw new Error('blocked'); storage.set(key, value); storageWrites.push(key); } },
    localStorage: { getItem: () => null },
    window: { addEventListener() {} }, history: { replaceState() {} },
    URL: urlClass, setTimeout: (callback: () => unknown) => { const id = ++nextTimerId; timers.set(id, callback); return id; }, clearTimeout: (id: number) => timers.delete(id), Blob, Uint8Array, atob, btoa, crypto: webcrypto,
    fetch: async (path: string, requestOptions: Request['options']) => {
      requests.push({ path, options: requestOptions });
      let status = 200;
      let data: unknown = { ok: true };
      if (options.requiredToken && requestOptions.headers['x-admin-token'] !== options.requiredToken) { status = 403; data = { ok: false, error: 'not_authorized' }; }
      else if (path.endsWith('/capabilities')) { status = options.failedCapabilities ? 503 : 200; data = options.failedCapabilities ? { ok: false, error: 'capabilities_unavailable' } : { ok: true, ...(options.capabilities || capability) }; }
      else if (path.endsWith('/readiness')) { status = options.failedReadiness ? 503 : 200; data = options.failedReadiness ? { ok: false, error: 'readiness_unavailable' } : { ok: true, readiness: options.readiness || { evidenceSource: 'persisted-experiment', stages: [], recovery: { status: 'not_recorded' }, aiDebug: { canStart: true } } }; }
      else if (path.endsWith('/delivery')) { const id = path.split('/experiments/')[1].split('/')[0]; await options.deliveryDeferred?.(id); status = options.failedDelivery ? 503 : 200; data = options.failedDelivery ? { ok: false, error: 'delivery_store_unavailable' } : { ok: true, delivery: currentDelivery || deliveryDefault(id) }; }
      else if (path.endsWith('/acceptance-plan') && current) {
        status = options.failedAcceptance === 'plan' ? 503 : 201;
        if (status >= 400) data = { ok: false, error: 'fixture_acceptance_store_unavailable' };
        else { const plan = { ...visionAcceptancePlanInput.parse(JSON.parse(String(requestOptions.body))), id: '11111111-1111-4111-8111-111111111111', createdAt: '2026-10-29T08:00:00Z' }; currentDelivery = { ...(currentDelivery || deliveryDefault(current.id)), acceptancePlan: plan, acceptancePlans: [...(currentDelivery?.acceptancePlans || []), plan], workshopReady: false, quality: { status: 'pending', failedCriteria: [], missingCriteria: plan.criteria.filter(row => row.required).map(row => row.id) }, blockers: ['current_acceptance_record_required', 'acceptance_measurements_missing'] }; data = { ok: true, plan }; }
      }
      else if (path.endsWith('/acceptance-records') && current) {
        status = options.failedAcceptance === 'record' ? 503 : 201;
        if (status >= 400) data = { ok: false, error: 'fixture_acceptance_store_unavailable' };
        else { const input = visionAcceptanceRecordInput.parse(JSON.parse(String(requestOptions.body))); const record = { ...input, id: '22222222-2222-4222-8222-222222222222', outcomes: evaluateVisionAcceptance(currentDelivery.acceptancePlan, input), source: 'operator_recorded', measurementAuthenticity: 'unverified' }; currentDelivery = { ...currentDelivery, ...options.deliveryAfterRecord, acceptanceRecords: [...(currentDelivery.acceptanceRecords || []), record] }; data = { ok: true, record }; }
      }
      else if (path.endsWith('/delivery-target') && current) { currentDelivery = options.deliveryAfterSelection || { ...(currentDelivery || deliveryDefault(current.id)), selectedTargetId: JSON.parse(String(requestOptions.body)).targetId }; data = { ok: true, experiment: current }; }
      else if (path.endsWith('/plugin-packages')) { status = options.failedPluginPackages ? 503 : 200; data = options.failedPluginPackages ? { ok: false, error: 'package_manifest_unavailable' } : { ok: true, packages: options.pluginPackages || [] }; }
      else if (path.endsWith('/calibration/tasks') && requestOptions.method === 'POST') { const task = { ...JSON.parse(String(requestOptions.body)), id: 'task-1', status: 'queued', hardwareVerification: 'unverified', qualityVerification: 'unverified' }; calibrationTasks = [...calibrationTasks, task]; data = { ok: true, task }; }
      else if (path.endsWith('/calibration/tasks')) { status = options.failedCalibrationList ? 503 : 200; data = options.failedCalibrationList ? { ok: false, error: 'calibration_store_unavailable' } : { ok: true, tasks: calibrationTasks }; }
      else if (path.endsWith('/calibration/engines')) { status = options.failedCalibrationEngines ? 503 : 200; data = options.failedCalibrationEngines ? { ok: false, error: 'fixture_engine_service_unavailable' } : { ok: true, engines: options.calibrationEngines || [{ id: 'numpy', available: true }, { id: 'ispstudio', available: false }] }; }
      else if (path.endsWith('/calibration/assets')) data = { ok: true, assets: calibrationAssets };
      else if (path.endsWith('/calibration/tasks/task-1/run')) { calibrationTasks = calibrationTasks.map(task => ({ ...task, status: options.failedCalibrationRun ? 'failed' : 'completed', ...(options.failedCalibrationRun ? { error: 'vision_calibration_dark_capture_required' } : {}) })); status = options.failedCalibrationRun ? 422 : 200; data = options.failedCalibrationRun ? { ok: false, error: 'vision_calibration_dark_capture_required' } : { ok: true, task: calibrationTasks[0] }; }
      else if (path.endsWith('/experiment-capacity')) data = { ok: true, experimentCreationCapacity: options.creationCapacity };
      else if (path.endsWith('/experiments') && requestOptions.method === 'POST') {
        if (options.creationFailure) { status = 409; data = { ok: false, error: 'quota_exceeded', message: options.creationFailure }; }
        else { current = { ...experiment(), ...JSON.parse(String(requestOptions.body)) }; data = { ok: true, experiment: current }; }
      }
      else if (path.endsWith('/experiments') || /\/experiments\?/.test(path)) { status = options.failedList ? 503 : 200; const full = options.experiments || (current ? [current] : []); const indexed = path.includes('view=index'); data = options.failedList ? { ok: false, error: options.failedListCode || 'storage_unavailable' } : { ok: true, experiments: indexed ? full.map(item => ({ id: item.id, title: item.title, targetId: item.targetId, sensorModel: item.sensorModel, selectedCandidateId: item.selectedCandidateId, counts: { samples: item.samples.length, cameraFrames: item.cameraFrames.length, candidates: item.candidates.length } })) : full, ...(indexed ? { projection: 'experiment-index', total: full.length, offset: 0, limit: 100, nextOffset: null } : {}) }; }
      else if (/\/experiments\/[^/]+$/.test(path)) data = { ok: true, experiment: options.experiments?.find(item => path.endsWith('/' + item.id)) || current };
      else if (path.endsWith('/analysis')) { status = options.failedFrameAnalysis ? 503 : 200; data = options.failedFrameAnalysis ? { ok: false, error: 'analysis_unavailable' } : { ok: true, statistics: options.frameAnalysis || frameAnalysis }; }
      else if (path.endsWith('/target-trend')) data = { ok: true, series: options.trendSeries || trendSeries, method: 'target-chart-v1' };
      else if (path.endsWith('/frames/delete') && current) { const body = JSON.parse(String(requestOptions.body)); const removed = current.cameraFrames.filter(frame => body.frameIds.includes(frame.id)); current = { ...current, cameraFrames: current.cameraFrames.filter(frame => !body.frameIds.includes(frame.id)), bytesStored: Math.max(0, Number(current.bytesStored || 0) - removed.reduce((total, frame) => total + Number(frame.byteLength || 0), 0)) }; data = { ok: true, removed: removed.map(frame => ({ id: frame.id, reclaimedBytes: frame.byteLength || 0 })), experiment: current }; }
      else if (path.endsWith('/target-analysis')) data = { ok: true, imageId: 'frame-1', kind: 'frame', analysis: options.targetAnalysis || targetAnalysis };
      else if (path.endsWith('/samples') && current) { current = { ...current, samples: [sample] }; data = { ok: true, sample }; }
      else if (path.endsWith('/candidates') && options.failedCandidate) { status = 503; data = { ok: false, error: 'model_gateway_unavailable' }; }
      else if (path.endsWith('/selection') && current) { current = { ...current, selectedCandidateId: JSON.parse(String(requestOptions.body)).candidateId }; data = { ok: true, experiment: current }; }
      else if (path.endsWith('/ai-debug') && current) { status = options.failedDebug ? 503 : 202; const run = options.debugRun || { id: 'debug-1', source: 'model', status: 'queued', goal: 'Fixture goal', maxRounds: 4, iterations: [], createdAt: '2026-10-13T10:00:00Z' }; if (!options.failedDebug) current = { ...current, aiDebugRuns: [...current.aiDebugRuns, run] }; data = options.failedDebug ? { ok: false, error: 'vision_visual_planner_unavailable' } : { ok: true, run }; }
      else if (path.endsWith('/ai-debug/runs/debug-1/cancel') && current) { const run = { ...current.aiDebugRuns.at(-1), cancelRequested: true }; current = { ...current, aiDebugRuns: [run] }; data = { ok: true, run }; }
      else if (path.endsWith('/ai-debug/runs/debug-1/restore-original') && current) { const run = { ...current.aiDebugRuns.at(-1), final: { restored: true, reason: '实际完整配置恢复并回读' } }; current = { ...current, aiDebugRuns: [run] }; data = { ok: true, run }; }
      else if (path.endsWith('/ai-debug/runs/debug-1') && current) { status = options.failedDebugPoll ? 503 : 200; const run = options.debugPollRun || current.aiDebugRuns.at(-1); if (!options.failedDebugPoll) current = { ...current, aiDebugRuns: [run] }; data = options.failedDebugPoll ? { ok: false, error: 'vision_debug_state_unavailable' } : { ok: true, run }; }
      else if (path.includes('/device/') && current) {
        const operation = path.split('/').at(-1)!;
        await options.beforeDeviceRequest?.(operation);
        const failed = options.failedDevice === operation;
        const result = options.deviceResults?.[operation] || {};
        status = options.unsavedRecovery === operation ? 503 : failed ? 502 : 200;
        const deviceRun = options.unsavedRecovery !== operation && !['preview_frame', 'controls_get'].includes(operation)
          ? { id: 'device-run-' + current.deviceRuns.length, operation, adapterId: current.targetId, status: failed ? 'failed' : 'completed', createdAt: '2026-10-13T10:00:00Z', evidence: failed ? { code: options.failedDeviceCode || 'sdk_readback_failed' } : { result } }
          : undefined;
        if (deviceRun) current = { ...current, deviceRuns: [...current.deviceRuns, deviceRun] };
        data = options.unsavedRecovery === operation ? { ok: false, error: 'vision_recovery_recording_failed', operation, recovery: { status: operation === 'preview_stop' ? 'stopped' : 'readback_verified', experimentId: current.id }, recording: { status: 'unconfirmed', error: 'vision_storage_full' }, result, retrySdkOperation: false } : failed ? { ok: false, error: options.failedDeviceCode || 'sdk_readback_failed', ...(options.failedDeviceMessage ? { message: options.failedDeviceMessage } : {}) } : operation === 'preview_frame' ? { ok: true, frame: result } : { ok: true, result, deviceRun, ...(operation === 'tuning_export' ? { artifact: result } : {}) };
      }
      if (status === 403 && path.split('?')[0].endsWith('/experiments')) await options.unauthorizedListGate;
      const binaryBlob = options.packageBlob || new Blob(['fixture-binary']); let offset = 0; let chunks: Uint8Array[] | undefined;
      const cancel = async () => { binaryStats.cancels++; };
      return { status, ok: status < 400, json: async () => data,
        headers: { get: (name: string) => name === 'content-length' ? options.binaryDeclaredLength !== undefined ? options.binaryDeclaredLength : String(binaryBlob.size) : name === 'content-encoding' ? options.binaryEncoding || null : name === 'content-type' ? binaryBlob.type || 'application/octet-stream' : null },
        body: { cancel, getReader: () => ({ read: async () => { binaryStats.reads++; await options.binaryGate; if (options.binaryReadFailure) throw new Error('fixture_read_failed'); chunks ||= options.binaryChunks || [new Uint8Array(await binaryBlob.arrayBuffer())]; return offset < chunks.length ? { done: false, value: chunks[offset++] } : { done: true }; }, cancel, releaseLock() {} }) },
        blob: async () => { binaryStats.legacyBlobCalls++; return binaryBlob; },
      };
    },
  });
  vm.runInContext(VISION_WORKSHOP_SCRIPT, context);
  return { ids, body, steps, requests, binaryStats, createdBlobs, storageWrites, storage, async step(index: number) { await steps[index].fire('click'); await settle(); }, async nextTimer() { const entry = timers.entries().next().value; assert.ok(entry, 'no pending timer'); timers.delete(entry[0]); await entry[1](); await settle(); }, workspace: ids.get('workspace')!, feedback: ids.get('feedback')! };
}
function byText(root: Node, text: string) { const node = all(root).find(node => node.tagName === 'button' && node.textContent === text); assert.ok(node, 'button missing: ' + text); return node; }
function fieldControl(root: Node, label: string) { const node = all(root).find(node => node.tagName === 'label' && node.textContent === label); assert.ok(node, 'field missing: ' + label); return node.children[0]; }

test('workshop shell is camera-neutral and does not prefill unrecorded hardware identity', () => {
  const html = renderVisionWorkshopPage();
  assert.match(html, /通用视觉原子能力/);
  assert.doesNotMatch(html, /IMX415|Sony|RDK X5/);
  assert.doesNotMatch(html, /id="sensorModel"[^>]*value=/);
  assert.doesNotMatch(html, /<script\s+src=/);
  new vm.Script(VISION_WORKSHOP_SCRIPT);
});

test('read requests retain the /dobs prefix and current auth, with no implicit hardware operation', async () => {
  const h = setup({ experiment: experiment(), token: 'admin-fixture', session: 'session-fixture' });
  await settle();
  assert.equal(h.requests.length, 6);
  assert.ok(h.requests.some(request => request.path.endsWith('/readiness')));
  assert.ok(h.requests.some(request => request.path.endsWith('/delivery')));
  assert.ok(h.requests.some(request => request.path.endsWith('/plugin-packages')));
  for (const request of h.requests) {
    assert.match(request.path, /^\/dobs\/api\/ops\/observability\/vision-workshop\//);
    assert.equal(request.options.credentials, 'same-origin');
    assert.equal(request.options.headers['x-admin-token'], 'admin-fixture');
    assert.equal(request.options.headers['x-rdk-sso-session'], 'session-fixture');
    assert.ok(!request.options.method);
  }
  assert.match(content(h.workspace), /点亮状态：未经平台确认/);
  assert.doesNotMatch(content(h.workspace), /相机已点亮|采集成功|已上板验证/);
});

test('storage failure is visible and never masquerades as an empty experiment list', async () => {
  const h = setup({ failedList: true });
  await settle();
  assert.match(content(h.workspace), /工作台暂时无法加载.*storage_unavailable/);
  assert.match(content(h.feedback), /storage_unavailable/);
  assert.doesNotMatch(content(h.workspace), /尚未选择实验|创建第一个实验/);
});

test('full storage explains service capacity without calling valid experiment data corrupt', async () => {
  const h = setup({ failedList: true, failedListCode: 'vision_storage_full' }); await settle();
  assert.match(content(h.workspace), /相机服务存储空间不足.*刷新实验核对已有记录/);
  assert.match(content(h.feedback), /相机服务存储空间不足/);
  assert.doesNotMatch(content(h.workspace), /存储损坏|创建第一个实验/);
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0, 'a failed read must not trigger write retries');
});

test('standalone login validates the existing credential before retaining it and only reloads read APIs', async () => {
  const credential = 'local-fixture-credential';
  const h = setup({ localOperatorLogin: true, requiredToken: credential, experiment: experiment(), session: 'unrelated-sso-session' });
  await settle();
  assert.equal(h.ids.get('localAccess')!.hidden, false);
  assert.match(content(h.ids.get('experimentList')!), /登录后显示当前账号/);
  assert.equal(h.ids.get('newExperiment')!.disabled, true);
  assert.equal(h.ids.get('consoleLink')!.hidden, true);
  h.ids.get('localAccessToken')!.value = credential;
  await h.ids.get('localAccessForm')!.fire('submit'); await settle();
  assert.equal(h.ids.get('localAccess')!.hidden, true);
  assert.equal(h.ids.get('newExperiment')!.disabled, false);
  assert.equal(h.ids.get('localAccessToken')!.value, '');
  assert.equal(h.storage.get('d_obs_admin_token'), credential);
  const authorized = h.requests.filter(row => row.options.headers['x-admin-token'] === credential);
  assert.ok(authorized.length >= 4);
  assert.ok(authorized.every(row => !row.options.headers['x-rdk-sso-session']));
  assert.ok(h.requests.every(row => !row.options.method));
  assert.doesNotMatch(content(h.body), new RegExp(credential));
  assert.doesNotMatch(renderVisionWorkshopPage(), /id="localAccessForm"/);
  assert.match(renderVisionWorkshopPage({ localOperatorLogin: true }), /id="localAccessForm"/);
});

test('rejected login and inaccessible session storage keep access fenced without retaining or echoing credentials', async () => {
  for (const blockedStorage of [false, true]) {
    const h = setup({ localOperatorLogin: true, requiredToken: 'valid-local-fixture', denySessionStorage: blockedStorage });
    await settle();
    h.ids.get('localAccessToken')!.value = blockedStorage ? 'valid-local-fixture' : 'incorrect-private-fixture';
    await h.ids.get('localAccessForm')!.fire('submit'); await settle();
    assert.equal(h.ids.get('localAccess')!.hidden, false);
    assert.equal(h.ids.get('localAccessToken')!.value, '');
    assert.deepEqual(h.storageWrites, []);
    assert.equal(h.ids.get('localAccessError')!.hidden, false);
    assert.doesNotMatch(content(h.body), /incorrect-private-fixture|valid-local-fixture/);
    assert.ok(h.requests.every(row => !row.options.method));
  }
});

test('a late unauthenticated response cannot replace a successfully logged-in workshop or reopen its login prompt', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const h = setup({ localOperatorLogin: true, requiredToken: 'valid-local-fixture', experiment: experiment(), unauthorizedListGate: gate });
  await settle();
  assert.equal(h.ids.get('localAccess')!.hidden, false);
  h.ids.get('localAccessToken')!.value = 'valid-local-fixture';
  await h.ids.get('localAccessForm')!.fire('submit'); await settle();
  assert.equal(h.ids.get('localAccess')!.hidden, true);
  release(); await settle();
  assert.equal(h.ids.get('localAccess')!.hidden, true);
  assert.doesNotMatch(content(h.workspace), /工作台暂时无法加载|not_authorized/);
  assert.ok(h.requests.every(row => !row.options.method));
});

test('import sends the real Raw bytes and all mandatory acquisition metadata', async () => {
  const h = setup({ experiment: experiment() });
  await settle(); await h.step(1);
  const file = { name: 'capture.raw', size: 8 };
  fieldControl(h.workspace, 'Raw 文件').files = [file];
  for (const [label, value] of Object.entries({ '采集场景': '逆光', '宽度（像素）': '2', '高度（像素）': '2', '有效位深': '10', 'Bayer 排列': 'RGGB', '数据布局': 'unpacked16le', 'Stride（字节 / 行）': '4', 'Black level': '0', 'White level': '1023' })) fieldControl(h.workspace, label).value = value;
  const form = all(h.workspace).find(node => node.tagName === 'form')!;
  await form.fire('submit'); await settle();
  const upload = h.requests.find(request => request.options.method === 'POST')!;
  assert.equal(upload.options.body, file);
  assert.equal(upload.options.headers['content-type'], 'application/octet-stream');
  assert.equal(upload.options.headers['X-RDK-Ops-Action'], 'observability');
  assert.deepEqual(JSON.parse(decodeURIComponent(upload.options.headers['x-vision-sample'])), { filename: 'capture.raw', scene: '逆光', width: 2, height: 2, bitDepth: 10, bayer: 'RGGB', packing: 'unpacked16le', stride: 4, blackLevel: 0, whiteLevel: 1023 });
  assert.match(content(h.feedback), /Raw 样本已导入/);
  assert.equal(byText(h.workspace, '查看 Raw 预览').disabled, false, 'successful refresh must release the UI busy state');
});

test('the form cannot invent a compatible Raw layout or upload a truncated frame', async () => {
  const h = setup({ experiment: experiment() });
  await settle(); await h.step(1);
  assert.equal(fieldControl(h.workspace, 'Bayer 排列').value, '');
  assert.equal(fieldControl(h.workspace, '数据布局').value, '');
  assert.equal(fieldControl(h.workspace, 'Black level').value, '');
  fieldControl(h.workspace, 'Raw 文件').files = [{ name: 'truncated.raw', size: 7 }];
  fieldControl(h.workspace, '高度（像素）').value = '2';
  fieldControl(h.workspace, 'Stride（字节 / 行）').value = '4';
  await all(h.workspace).find(node => node.tagName === 'form')!.fire('submit'); await settle();
  assert.match(content(h.feedback), /Raw 文件大小必须等于 stride × height/);
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});

test('model failure preserves the error and does not claim a generated candidate', async () => {
  const current = { ...experiment(), baseline, baselineHistory: [baseline], samples: [sample] };
  const h = setup({ experiment: current, failedCandidate: true });
  await settle(); await h.step(2);
  await byText(h.workspace, '生成 AI 参数候选').fire('click'); await settle();
  assert.match(content(h.feedback), /model_gateway_unavailable/);
  assert.doesNotMatch(content(h.feedback), /候选已生成/);
  assert.match(content(h.workspace), /还没有参数候选/);
  assert.equal(byText(h.workspace, '生成 AI 参数候选').disabled, false);
});

test('dynamic experiment and patch text cannot inject HTML; zero baseline values stay visible', async () => {
  const current = { ...experiment(), title: '<img src=x onerror=alert(1)>', baseline, baselineHistory: [baseline], samples: [sample], candidates: [{ ...candidate, patches: [{ ...candidate.patches[0], reason: '<script>unsafe()</script>' }] }] };
  const h = setup({ experiment: current });
  await settle(); await h.step(2);
  assert.match(content(h.workspace), /<img src=x onerror=alert\(1\)>/);
  assert.match(content(h.workspace), /0 → 2/);
  assert.match(content(h.workspace), /<script>unsafe\(\)<\/script>/);
  assert.equal(all(h.workspace).filter(node => node.tagName === 'img' || node.tagName === 'script').length, 0);
});

test('hardware diagnostic candidates are labeled separately from AI generated candidates', async () => {
  const diagnostic = { ...candidate, source: 'diagnostic', diagnosticSource: 'deterministic-hw-probe' };
  const current = { ...experiment(), baseline, baselineHistory: [baseline], samples: [sample], candidates: [diagnostic] };
  const h = setup({ experiment: current }); await settle(); await h.step(2);
  assert.match(content(h.workspace), /诊断桩（不代表 AI 运行） · deterministic-hw-probe/);
  assert.match(content(h.workspace), /仅供硬件接口连通性诊断，不可用于 AI 调试结论或最终交付/);
  assert.doesNotMatch(content(h.workspace), /AI 生成 · deterministic-hw-probe/);
});

test('final tuning requires an evaluated current candidate while the experiment record remains exportable', async () => {
  const output = { id: 'result-1', sampleId: sample.id, candidateId: candidate.id, filename: 'isp.png', verification: 'unverified' };
  const current = { ...experiment(), baseline, baselineHistory: [baseline], samples: [sample], candidates: [candidate], processedImages: [output] };
  const h = setup({ experiment: current });
  await settle(); await h.step(3);
  assert.equal(byText(h.workspace, '保存候选选择').disabled, true);
  assert.equal(byText(h.workspace, '下载 tuning 文件').disabled, true);
  assert.equal(byText(h.workspace, '下载实验记录（未验收）').disabled, false);
  const rated = setup({ experiment: { ...current, evaluations: [{ id: 'review-1', imageId: output.id, rating: 4, notes: '细节较好，暗部仍有噪声' }] } });
  await settle(); await rated.step(3);
  const selection = fieldControl(rated.workspace, '交付候选'); selection.value = candidate.id; await selection.fire('change');
  assert.equal(byText(rated.workspace, '保存候选选择').disabled, false);
  await byText(rated.workspace, '保存候选选择').fire('click'); await settle();
  assert.equal(byText(rated.workspace, '下载实验记录（未验收）').disabled, false);
  assert.match(content(rated.workspace), /参数应用与画质验收状态分别记录/);
});

test('creating an import experiment omits blank SDK fields accepted only as optional values by the real route', async () => {
  const h = setup(); await settle();
  h.ids.get('experimentTitle')!.value = '实际导入实验';
  h.ids.get('experimentGoal')!.value = '逆光场景';
  h.ids.get('sensorModel')!.value = 'IMX415';
  h.ids.get('sdkVersion')!.value = '';
  await h.ids.get('createForm')!.fire('submit'); await settle();
  const create = h.requests.find(request => request.path.endsWith('/experiments') && request.options.method === 'POST')!;
  assert.deepEqual(JSON.parse(String(create.options.body)), { title: '实际导入实验', goal: '逆光场景', sensorModel: 'IMX415' });
  assert.match(content(h.feedback), /实验已创建/);
});

test('configured adapter capabilities are disclosed as configuration, with no automatic probe', async () => {
  const h = setup({ capabilities: { ...capability, modelEnabled: false, bringup: { status: 'available', verification: 'configured-adapter' }, mcpEndpoint: '/api/ops/vision-workshop/mcp', atomicOperations: ['POST /api/ops/observability/vision-workshop/experiments/:id/device/probe'], deviceAdapters: [{ id: 'camera-sdk', label: '现场适配器', board: 'Customer board', sensorVendor: 'OmniVision', sensorModel: 'OV5647', sdkVersion: 'fixture-sdk', operations: ['probe', 'bringup'] }] } });
  await settle();
  assert.match(content(h.ids.get('hardwareNotice')!), /已登记相机连接.*在线与出图需检查/);
  assert.match(content(h.ids.get('atomicCapabilities')!), /不能证明设备在线、相机已点亮或参数已应用/);
  assert.match(content(h.ids.get('atomicCapabilities')!), /\/dobs\/api\/ops\/vision-workshop\/mcp/);
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});

test('unknown capabilities and disabled models are explicit, without false adapter or model readiness', async () => {
  const unknown = setup({ failedCapabilities: true }); await settle();
  assert.match(content(unknown.ids.get('hardwareNotice')!), /状态未确认/);
  assert.doesNotMatch(content(unknown.ids.get('hardwareNotice')!), /尚未接入/);
  const h = setup({ experiment: { ...experiment(), baseline, samples: [sample] }, capabilities: { ...capability, modelEnabled: false } });
  await settle(); await h.step(2);
  assert.equal(byText(h.workspace, '生成 AI 参数候选').disabled, true);
  assert.match(content(h.workspace), /模型网关尚未启用/);
});

test('download keeps authentication and prefix for both candidate tuning and ZIP', async () => {
  const output = { id: 'result-1', sampleId: sample.id, candidateId: candidate.id, filename: 'isp.png' };
  const current = { ...experiment(), baseline, baselineHistory: [baseline], samples: [sample], candidates: [candidate], processedImages: [output], evaluations: [{ id: 'review-1', imageId: output.id, rating: 4, notes: '候选效果可用' }], selectedCandidateId: candidate.id };
  const h = setup({ experiment: current, token: 'download-admin', session: 'download-session' });
  await settle(); await h.step(3);
  await byText(h.workspace, '下载 tuning 文件').fire('click');
  await byText(h.workspace, '下载实验记录（未验收）').fire('click');
  const downloads = h.requests.filter(request => request.path.endsWith('/tuning') || request.path.endsWith('/bundle'));
  assert.equal(downloads.length, 2);
  for (const download of downloads) {
    assert.match(download.path, /^\/dobs\/api\/ops\/observability\/vision-workshop\/experiments\/experiment-1\//);
    assert.equal(download.options.credentials, 'same-origin');
    assert.equal(download.options.headers['x-admin-token'], 'download-admin');
    assert.equal(download.options.headers['x-rdk-sso-session'], 'download-session');
  }
});

test('unrecorded camera context stays unknown and a generic import experiment does not invent defaults', async () => {
  const h = setup(); await settle();
  h.ids.get('experimentTitle')!.value = '通用导入实验'; h.ids.get('experimentGoal')!.value = '真实画质目标';
  await h.ids.get('createForm')!.fire('submit'); await settle();
  const create = h.requests.find(request => request.options.method === 'POST')!;
  assert.deepEqual(JSON.parse(String(create.options.body)), { title: '通用导入实验', goal: '真实画质目标' });
  assert.match(content(h.workspace), /板卡 \/ 设备平台 未记录/);
  assert.match(content(h.workspace), /Sensor 未记录/);
  assert.doesNotMatch(content(h.workspace), /IMX415|Sony|RDK X5/);
});

test('manually recorded alternate camera context is transmitted as facts without changing raw formats', async () => {
  const h = setup(); await settle();
  h.ids.get('experimentTitle')!.value = '另一相机实验'; h.ids.get('experimentGoal')!.value = '真实画质目标';
  for (const [id, value] of Object.entries({ experimentBoard: 'Customer carrier', sensorVendor: 'OmniVision', sensorModel: 'OV5647', sdkVersion: 'verified-sdk', cameraInterface: 'MIPI CSI-2', cameraMode: 'verified-mode' })) h.ids.get(id)!.value = value;
  await h.ids.get('createForm')!.fire('submit'); await settle();
  const create = h.requests.find(request => request.options.method === 'POST')!;
  assert.deepEqual(JSON.parse(String(create.options.body)), { title: '另一相机实验', goal: '真实画质目标', board: 'Customer carrier', sensorVendor: 'OmniVision', sensorModel: 'OV5647', sdkVersion: 'verified-sdk', cameraInterface: 'MIPI CSI-2', cameraMode: 'verified-mode' });
  await h.step(1);
  const packing = fieldControl(h.workspace, '数据布局');
  assert.deepEqual(packing.children.map(option => option.value), ['', 'unpacked16le', 'mipi-raw10', 'mipi-raw12']);
});

test('selecting a server-configured adapter delegates identity matching to the backend using only targetId', async () => {
  const profile = { id: 'camera-profile', label: '已配置相机', board: 'Customer carrier', sensorVendor: 'OmniVision', sensorModel: 'OV5647', sdkVersion: 'verified-sdk', cameraInterface: 'MIPI CSI-2', cameraMode: 'verified-mode', operations: ['probe'] };
  const h = setup({ capabilities: { ...capability, deviceAdapters: [profile] } }); await settle();
  h.ids.get('experimentTitle')!.value = '适配器实验'; h.ids.get('experimentGoal')!.value = '真实画质目标';
  h.ids.get('sensorModel')!.value = 'manual-draft';
  const adapter = h.ids.get('adapterTarget')!; adapter.value = profile.id; await adapter.fire('change');
  assert.equal(h.ids.get('sensorModel')!.value, 'OV5647'); assert.equal(h.ids.get('sensorModel')!.disabled, true);
  await h.ids.get('createForm')!.fire('submit'); await settle();
  const create = h.requests.find(request => request.options.method === 'POST')!;
  assert.deepEqual(JSON.parse(String(create.options.body)), { title: '适配器实验', goal: '真实画质目标', targetId: 'camera-profile' });
  assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 0);
});

const cameraProfile = { id: 'usb-camera', label: '真实 USB 相机适配器', board: 'RDK S100', sensorModel: 'verified-uvc', sdkVersion: 'verified-v4l2', cameraInterface: 'USB UVC', cameraMode: '1280x720 MJPEG', operations: ['probe', 'pipeline_validate', 'bringup', 'preview_start', 'preview_stop', 'preview_frame', 'controls_get', 'controls_set', 'capture_frame', 'apply_tuning', 'restore_tuning'] };
const cameraCapabilities = { ...capability, modelEnabled: true, deviceAdapters: [cameraProfile] };
const cameraExperiment = () => ({ ...experiment(), targetId: cameraProfile.id, board: cameraProfile.board, sensorModel: cameraProfile.sensorModel, sdkVersion: cameraProfile.sdkVersion });

test('native ISP tuning, direct controls and Bayer RAW readiness are reported as separate capabilities', async () => {
  const profile = { ...cameraProfile, id: 'native-x5', board: 'RDK X5', sensorVendor: 'Sony', sensorModel: 'IMX415', sdkVersion: 'sdk-x5', cameraInterface: 'MIPI CSI-2', cameraMode: 'x5-native-v2', operations: cameraProfile.operations.filter(operation => operation !== 'controls_set').concat('tuning_get') };
  const controls = {
    autoExposure: { value: true, writable: false, active: true, qualificationRequired: 'exposure_mode_readback_unavailable_in_public_sdk_docs' },
    exposureUs: { value: 28987, min: 100, max: 30000, writable: false, active: false, qualificationRequired: 'exposure_mode_readback_unavailable_in_public_sdk_docs' },
    brightness: { value: 0, min: -127, max: 127, writable: false, active: false, nativeName: 'hbn_isp_cproc_attr_t.manual_attr.bright' },
  };
  const current = { ...cameraExperiment(), targetId: profile.id, board: profile.board, sensorVendor: profile.sensorVendor, sensorModel: profile.sensorModel, sdkVersion: profile.sdkVersion, cameraInterface: profile.cameraInterface, cameraMode: profile.cameraMode, deviceRuns: [{ operation: 'controls_get', status: 'completed', createdAt: '2026-10-28T00:00:00Z', evidence: { result: { controls } } }] };
  const capabilities = { ...cameraCapabilities, modelEnabled: false, aiDebug: { status: 'unavailable', reason: 'vision_model_disabled' }, deviceAdapters: [profile] };
  const h = setup({ experiment: current, capabilities }); await settle();
  assert.match(content(h.workspace), /原生 ISP 写入与恢复.*已配置/);
  assert.match(content(h.workspace), /直接相机控制写入.*只读/);
  assert.match(content(h.workspace), /Bayer RAW 采集与回放.*未提供已资格化/);
  assert.match(content(h.workspace), /缺少曝光模式回读资格，自动\/手动切换未开放/);
  assert.match(content(h.workspace), /当前 ISP 模式未启用该字段的手动控制/);
  assert.doesNotMatch(content(h.workspace), /先关闭自动模式并应用，再调整此项/);
  assert.equal(byText(h.workspace, '设置参数并回读').disabled, true);
});

test('USB camera actions use configured capabilities and never enable unsupported RAW or ISP processing', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities, token: 'fixture-auth' }); await settle();
  assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 0);
  assert.equal(byText(h.workspace, '探测相机').disabled, false);
  assert.equal(byText(h.workspace, '开始实时预览').disabled, false);
  await byText(h.workspace, '探测相机').fire('click'); await settle();
  const probe = h.requests.find(request => request.path.endsWith('/device/probe'))!;
  assert.deepEqual(JSON.parse(String(probe.options.body)), {});
  assert.equal(probe.options.headers['x-admin-token'], 'fixture-auth');
  assert.equal(probe.options.headers['X-RDK-Ops-Action'], 'observability');
  await h.step(1);
  assert.equal(byText(h.workspace, '从设备采集 RAW').disabled, true);
  assert.equal(byText(h.workspace, '保存视频画面').disabled, false);
  assert.match(content(h.workspace), /没有 Bayer RAW 采集能力/);
  await h.step(3);
  assert.equal(byText(h.workspace, '在 SDK 中处理 RAW').disabled, true);
});

test('camera controls send only changed values and show actual SDK readback rather than the requested value', async () => {
  const descriptors = { exposureUs: { value: 100, min: 10, max: 200, step: 1, writable: true }, autoExposure: { value: false, writable: true }, gain: { value: 2, min: 1, max: 5, writable: false } };
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities, deviceResults: { controls_get: { controls: descriptors }, controls_set: { controls: { ...descriptors, exposureUs: { ...descriptors.exposureUs, value: 124 } } } } }); await settle();
  await byText(h.workspace, '读取相机参数').fire('click'); await settle();
  assert.equal(fieldControl(h.workspace, '曝光时间').value, '100');
  assert.equal(fieldControl(h.workspace, '增益').disabled, true);
  fieldControl(h.workspace, '曝光时间').value = '125';
  await all(h.workspace).find(node => node.tagName === 'form')!.fire('submit'); await settle();
  const update = h.requests.find(request => request.path.endsWith('/device/controls_set'))!;
  assert.deepEqual(JSON.parse(String(update.options.body)), { values: { exposureUs: 125 } });
  assert.equal(fieldControl(h.workspace, '曝光时间').value, '124');
  assert.match(content(h.workspace), /实际回读：124/);
  fieldControl(h.workspace, '曝光时间').value = '201';
  await all(h.workspace).find(node => node.tagName === 'form')!.fire('submit'); await settle();
  assert.equal(h.requests.filter(request => request.path.endsWith('/device/controls_set')).length, 1);
  assert.match(content(h.feedback), /超出设备支持范围/);
});

test('a bound experiment keeps its camera controls visible outside the engineering tools', async () => {
  const controls = {
    exposureUs: { value: 30000.001, min: 10, max: 40000, writable: true, unit: 'us' },
    gain: { value: 2, min: 1, max: 5, writable: false },
  };
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities, deviceResults: { controls_get: { controls } } });
  await settle();
  const manual = all(h.workspace).find(node => node.id === 'manualEngineeringTools')!;
  assert.equal(manual.open, false);
  assert.equal(all(manual).some(node => node.id === 'livePreview'), false);
  assert.match(content(h.workspace), /尚未读取相机参数/);
  await h.step(2);
  await byText(h.workspace, '读取相机参数').fire('click');
  assert.equal(all(h.workspace).filter(node => node.id === 'livePreview').length, 1);
  assert.match(content(h.workspace), /30\.00 ms（精确值 30000\.001 µs）.*可调/);
  assert.match(content(h.workspace), /实际回读：2.*只读/);
});

test('empty numeric fields and an unconfirmed control update cannot submit a second camera write', async () => {
  const controls = { gain: { value: 2, min: 0, max: 5, writable: true } };
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities, deviceResults: { controls_get: { controls } }, failedDevice: 'controls_set' });
  await settle();
  await byText(h.workspace, '读取相机参数').fire('click');
  const writes = () => h.requests.filter(request => request.path.endsWith('/device/controls_set')).length;
  fieldControl(h.workspace, '增益').value = '';
  await all(h.workspace).find(node => node.tagName === 'form')!.fire('submit');
  assert.match(content(h.feedback), /请填写参数：增益/);
  assert.equal(writes(), 0);
  fieldControl(h.workspace, '增益').value = '0';
  await all(h.workspace).find(node => node.tagName === 'form')!.fire('submit');
  await settle();
  assert.equal(writes(), 1);
  assert.match(content(h.workspace), /重新读取参数后再调整/);
  assert.equal(all(h.workspace).some(node => node.textContent === '设置参数并回读'), false);
  await byText(h.workspace, '读取相机参数').fire('click');
  assert.equal(fieldControl(h.workspace, '增益').value, '2');
});

test('refreshing after another caller loads tuning discards the previously read camera controls', async () => {
  const current = cameraExperiment();
  const controls = { gain: { value: 2, min: 0, max: 5, writable: true } };
  const h = setup({ experiment: current, capabilities: cameraCapabilities, deviceResults: { controls_get: { controls } } });
  await settle();
  await byText(h.workspace, '读取相机参数').fire('click');
  assert.equal(fieldControl(h.workspace, '增益').value, '2');
  current.deviceRuns.push({ id: 'other-caller-tuning-load', operation: 'tuning_load', status: 'completed', createdAt: '2026-10-13T10:01:00Z' });
  await byText(h.workspace, '刷新实验').fire('click');
  assert.match(content(h.workspace), /重新读取参数后再调整/);
  assert.equal(all(h.workspace).some(node => node.textContent === '设置参数并回读'), false);
  controls.gain.value = 4;
  await byText(h.workspace, '读取相机参数').fire('click');
  assert.equal(fieldControl(h.workspace, '增益').value, '4');
});

test('device readback failure refreshes the failure record and never reports successful application', async () => {
  const h = setup({ experiment: { ...cameraExperiment(), baseline, candidates: [candidate] }, capabilities: cameraCapabilities, failedDevice: 'apply_tuning' }); await settle(); await h.step(2);
  await byText(h.workspace, '应用候选并回读').fire('click'); await settle();
  assert.match(content(h.feedback), /sdk_readback_failed/);
  assert.doesNotMatch(content(h.feedback), /已应用并回读匹配/);
  assert.equal(byText(h.workspace, '应用候选并回读').disabled, false);
});

test('live preview uses authenticated frame bytes and stops through the same bound adapter', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities, deviceResults: { preview_start: { running: true }, preview_frame: { contentBase64: 'AA==', mimeType: 'image/png', width: 1, height: 1 }, preview_stop: { running: false } } }); await settle();
  await byText(h.workspace, '开始实时预览').fire('click'); await settle();
  assert.ok(h.requests.some(request => request.path.endsWith('/device/preview_frame')));
  const preview = all(h.workspace).find(node => node.id === 'livePreview')!;
  assert.ok(all(preview).some(node => node.tagName === 'img'));
  assert.equal(byText(h.workspace, '开始实时预览').disabled, true);
  await byText(h.workspace, '停止实时预览').fire('click'); await settle();
  assert.ok(h.requests.some(request => request.path.endsWith('/device/preview_stop')));
  assert.equal(byText(h.workspace, '开始实时预览').disabled, false);
});

test('continuous SDK preview carries the last timestamp and resets the cursor after stop', async () => {
  const frame = { contentBase64: 'AA==', mimeType: 'image/png', width: 1, height: 1, evidence: { sdkTimestampNs: '101' } };
  const options = { experiment: cameraExperiment(), capabilities: cameraCapabilities, deviceResults: { preview_frame: frame } };
  const h = setup(options); await settle();
  await byText(h.workspace, '开始实时预览').fire('click'); await settle();
  let frames = h.requests.filter(request => request.path.endsWith('/device/preview_frame'));
  assert.deepEqual(JSON.parse(String(frames[0].options.body)), {});
  options.deviceResults.preview_frame = { ...frame, evidence: { sdkTimestampNs: '202' } };
  await h.nextTimer();frames = h.requests.filter(request => request.path.endsWith('/device/preview_frame'));
  assert.deepEqual(JSON.parse(String(frames[1].options.body)), { afterSdkTimestampNs: '101' });
  await byText(h.workspace, '停止实时预览').fire('click'); await settle();
  await byText(h.workspace, '开始实时预览').fire('click'); await settle();
  frames = h.requests.filter(request => request.path.endsWith('/device/preview_frame'));
  assert.deepEqual(JSON.parse(String(frames[2].options.body)), {});
});

test('preview without qualified SDK timestamps sends no invented cursor', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities, deviceResults: { preview_frame: { contentBase64: 'AA==', mimeType: 'image/png', width: 1, height: 1 } } }); await settle();
  await byText(h.workspace, '开始实时预览').fire('click');await settle();await h.nextTimer();
  const frames = h.requests.filter(request => request.path.endsWith('/device/preview_frame'));
  assert.equal(frames.length, 2);assert.ok(frames.every(frame => Object.keys(JSON.parse(String(frame.options.body))).length === 0));
});

test('preview labels platform receipt time and does not present an unsynchronized device clock as current', async () => {
  const frame = { contentBase64: 'AA==', mimeType: 'image/png', width: 1, height: 1, capturedAt: '2000-01-06T11:00:00.000Z', receivedAt: '2026-11-02T02:00:00.000Z', receivedAtSource: 'platform_receipt_after_sdk_frame_validation' };
  const options = { experiment: cameraExperiment(), capabilities: cameraCapabilities, deviceResults: { preview_frame: frame } };
  const h = setup(options);await settle();await byText(h.workspace, '开始实时预览').fire('click');await settle();
  assert.match(content(h.workspace), /平台接收/);assert.doesNotMatch(content(h.workspace), /2000/);
  options.deviceResults.preview_frame = { ...frame, receivedAtSource: '' };
  await h.nextTimer();assert.match(content(h.workspace), /设备时间（未校时）/);assert.doesNotMatch(content(h.workspace), /2000/);
});

test('a lost preview frame requires a confirmed stop before restart, including a failed stop', async () => {
  const options = { experiment: cameraExperiment(), capabilities: cameraCapabilities, failedDevice: '', deviceResults: { preview_frame: { contentBase64: 'AA==', mimeType: 'image/png', width: 1, height: 1 } } };
  const h = setup(options); await settle();
  await byText(h.workspace, '开始实时预览').fire('click');
  options.failedDevice = 'preview_frame'; await h.nextTimer();
  assert.match(content(h.feedback), /板端可能仍在开流/);
  assert.ok(!all(h.workspace).some(node => node.id === 'livePreview' && all(node).some(child => child.tagName === 'img')), 'a stale frame must not appear live');
  options.failedDevice = 'preview_stop';
  await byText(h.workspace, '停止实时预览').fire('click'); await settle();
  assert.equal(byText(h.workspace, '开始实时预览').disabled, true);
  const starts = h.requests.filter(request => request.path.endsWith('/device/preview_start')).length;
  await byText(h.workspace, '开始实时预览').fire('click');
  assert.equal(h.requests.filter(request => request.path.endsWith('/device/preview_start')).length, starts);
  options.failedDevice = '';
  await byText(h.workspace, '停止实时预览').fire('click'); await settle();
  assert.equal(byText(h.workspace, '开始实时预览').disabled, false);
  await byText(h.workspace, '开始实时预览').fire('click'); await h.nextTimer();
  assert.equal(byText(h.workspace, '开始实时预览').disabled, true);
  assert.ok(all(h.workspace).some(node => node.id === 'livePreview' && all(node).some(child => child.tagName === 'img')));
});

test('an unconfirmed preview start cannot be replayed until a stop is confirmed', async () => {
  const options = { experiment: cameraExperiment(), capabilities: cameraCapabilities, failedDevice: 'preview_start' };
  const h = setup(options); await settle();
  await byText(h.workspace, '开始实时预览').fire('click'); await settle();
  assert.equal(byText(h.workspace, '开始实时预览').disabled, true);
  assert.match(content(h.workspace), /启动结果尚未确认/);
  assert.ok(!h.requests.some(request => request.path.endsWith('/device/preview_frame')));
  await byText(h.workspace, '开始实时预览').fire('click');
  assert.equal(h.requests.filter(request => request.path.endsWith('/device/preview_start')).length, 1);
  options.failedDevice = '';
  await byText(h.workspace, '停止实时预览').fire('click'); await settle();
  assert.equal(byText(h.workspace, '开始实时预览').disabled, false);
});

test('switching experiments stops a preview even after frame retrieval failed', async () => {
  const first = cameraExperiment(); const second = { ...cameraExperiment(), id: 'experiment-2', title: '另一台相机' };
  const options = { experiments: [first, second], capabilities: cameraCapabilities, failedDevice: 'preview_frame' };
  const h = setup(options); await settle();
  await byText(h.workspace, '开始实时预览').fire('click');
  options.failedDevice = 'preview_stop';
  const secondButton = all(h.ids.get('experimentList')!).find(node => node.tagName === 'button' && content(node).includes(second.title))!;
  await secondButton.fire('click'); await settle();
  assert.match(content(h.feedback), /sdk_readback_failed/);
  assert.ok(!h.requests.some(request => request.path.endsWith('/experiments/experiment-2')));
  options.failedDevice = '';
  await secondButton.fire('click'); await settle();
  assert.equal(h.requests.filter(request => request.path.endsWith('/experiments/experiment-1/device/preview_stop')).length, 2);
  assert.ok(h.requests.some(request => request.path.endsWith('/experiments/experiment-2')));
  assert.equal(byText(h.workspace, '开始实时预览').disabled, false);
});

test('a late rejected frame while stopping cannot poison the next confirmed preview session', async () => {
  let rejectOldFrame!: (reason: Error) => void;
  let frames = 0;
  const oldFrame = new Promise<void>((_resolve, reject) => { rejectOldFrame = reject; });
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities,
    beforeDeviceRequest: operation => operation === 'preview_frame' && ++frames === 1 ? oldFrame : undefined,
    deviceResults: { preview_frame: { contentBase64: 'AA==', mimeType: 'image/png', width: 1, height: 1 } } });
  await settle();
  const firstStart = byText(h.workspace, '开始实时预览').fire('click'); await settle(); await settle();
  assert.equal(frames, 1);
  const stopping = byText(h.workspace, '停止实时预览').fire('click'); await settle();
  assert.equal(byText(h.workspace, '开始实时预览').disabled, true);
  rejectOldFrame(new Error('old_preview_disconnected')); await firstStart;await stopping;await settle();
  await byText(h.workspace, '开始实时预览').fire('click');
  assert.doesNotMatch(content(h.feedback), /old_preview_disconnected/);
  assert.equal(byText(h.workspace, '开始实时预览').disabled, true);
  await h.nextTimer(); assert.equal(frames, 3, 'the new preview must continue polling');
});

test('stop fences polling and waits for its own active frame before issuing one SDK stop', async () => {
  let release!: () => void;const held = new Promise<void>(resolve => { release = resolve; });
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities,
    beforeDeviceRequest: operation => operation === 'preview_frame' ? held : undefined,
    deviceResults: { preview_frame: { contentBase64: 'AA==', mimeType: 'image/png', width: 1, height: 1 } } });await settle();
  const starting = byText(h.workspace, '开始实时预览').fire('click');await settle();await settle();
  const stopping = byText(h.workspace, '停止实时预览').fire('click');await settle();
  const prematureStops = h.requests.filter(request => request.path.endsWith('/device/preview_stop')).length;
  const imageWasCleared = !all(h.workspace).some(node => node.id === 'livePreview' && all(node).some(child => child.tagName === 'img'));
  release();await starting;await stopping;await settle();
  assert.equal(prematureStops, 0);assert.equal(imageWasCleared, true);
  assert.equal(h.requests.filter(request => request.path.endsWith('/device/preview_stop')).length, 1);
  assert.equal(h.requests.filter(request => request.path.endsWith('/device/preview_frame')).length, 1);
  assert.equal(byText(h.workspace, '开始实时预览').disabled, false);assert.match(content(h.workspace), /设备已确认停止/);
});

test('an explicit device read waits for the page-owned preview frame without replaying either operation', async () => {
  let release!: () => void;const held = new Promise<void>(resolve => { release = resolve; });let frames = 0;
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities,
    beforeDeviceRequest: operation => operation === 'preview_frame' && ++frames === 2 ? held : undefined,
    deviceResults: { preview_frame: { contentBase64: 'AA==', mimeType: 'image/png', width: 1, height: 1 } } });await settle();
  await byText(h.workspace, '开始实时预览').fire('click');await settle();
  const readingFrame = h.nextTimer();await settle();const readingControls = byText(h.workspace, '读取相机参数').fire('click');await settle();
  const prematureReads = h.requests.filter(request => request.path.endsWith('/device/controls_get')).length;
  release();await readingFrame;await readingControls;await settle();
  assert.equal(prematureReads, 0);assert.equal(h.requests.filter(request => request.path.endsWith('/device/controls_get')).length, 1);assert.equal(frames, 2);
});

test('a failed owned preview read aborts queued ordinary work and still permits explicit stop', async () => {
  let rejectFrame!: (error: Error) => void;const held = new Promise<void>((_resolve, reject) => { rejectFrame = reject; });
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities,
    beforeDeviceRequest: operation => operation === 'preview_frame' ? held : undefined });await settle();
  const starting = byText(h.workspace, '开始实时预览').fire('click');await settle();await settle();
  const readingControls = byText(h.workspace, '读取相机参数').fire('click');await settle();
  rejectFrame(new Error('fixture_owned_frame_failed'));await starting;await readingControls;await settle();
  assert.equal(h.requests.filter(request => request.path.endsWith('/device/controls_get')).length, 0);
  assert.equal(byText(h.workspace, '开始实时预览').disabled, true);
  await byText(h.workspace, '停止实时预览').fire('click');await settle();
  assert.equal(h.requests.filter(request => request.path.endsWith('/device/preview_stop')).length, 1);assert.equal(byText(h.workspace, '开始实时预览').disabled, false);
});

test('actual camera frames can seed bounded AI candidates and be rated without claiming identical RAW input', async () => {
  const frame = { id: 'frame-1', filename: 'actual.png', width: 1280, height: 720, mimeType: 'image/png', tuningHash: baseline.hash, hash: 'frame-hash' };
  const after = { ...frame, id: 'frame-2', candidateId: candidate.id, tuningHash: candidate.hash };
  const h = setup({ experiment: { ...cameraExperiment(), baseline, candidates: [candidate], cameraFrames: [frame, after], evaluations: [{ imageId: after.id, rating: 4, notes: '真实视频画面观察' }] }, capabilities: cameraCapabilities }); await settle(); await h.step(2);
  assert.equal(byText(h.workspace, '生成 AI 参数候选').disabled, false);
  assert.match(content(h.workspace), /UVC 使用处理后画面统计/);
  await h.step(3);
  assert.match(content(h.workspace), /独立视频采集帧/);
  assert.equal(byText(h.workspace, '保存当前区域的客观统计').disabled, true);
  const selection = fieldControl(h.workspace, '交付候选');
  assert.ok(selection.children.some(option => option.value === candidate.id));
  assert.ok(h.requests.some(request => request.path.endsWith('/frames/frame-1')));
});

test('comparison options stay distinguishable when several outputs share one RAW sample', async () => {
  const first = { id: 'first', sampleId: sample.id, width: 100, height: 80, filename: 'target-baseline.png', mimeType: 'image/png', tuningHash: baseline.hash };
  const second = { ...first, id: 'second', filename: 'target-candidate.png' };
  const h = setup({ experiment: { ...experiment(), baseline, samples: [sample], processedImages: [first, second] } }); await settle(); await h.step(3);
  const options = fieldControl(h.workspace, '左侧结果').children.map(option => option.textContent);
  assert.ok(options.includes('基础输出 · target-baseline.png'), 'labels: ' + options.join(' | '));
  assert.ok(options.includes('基础输出 · target-candidate.png'), 'labels: ' + options.join(' | '));
  assert.equal(new Set(options).size, options.length);
});

test('storage usage is visible and unreferenced frames need an explicit confirm before deletion', async () => {
  const redundant = { id: 'frame-1', filename: 'redundant.png', width: 100, height: 80, mimeType: 'image/png', byteLength: 9437184, createdAt: '2026-10-28T09:00:00Z', hash: 'hash-1' };
  const cited = { id: 'frame-2', filename: 'cited.png', width: 100, height: 80, mimeType: 'image/png', byteLength: 9437184, createdAt: '2026-10-28T09:05:00Z', hash: 'hash-2', tuningHash: baseline.hash };
  const h = setup({ experiment: { ...cameraExperiment(), baseline, candidates: [{ ...candidate, frameIds: [cited.id], frameHashes: [cited.hash] }], cameraFrames: [redundant, cited], bytesStored: 18874368 }, capabilities: { ...cameraCapabilities, limits: { ...cameraCapabilities.limits, maxExperimentBytes: 536870912 } } });
  await settle(); await h.step(1);
  assert.match(content(h.workspace), /实验存储额度 已用 18\.0 MB \/ 上限 512 MB/);
  const cardOf = (name: string) => { const heading = all(h.workspace).find(node => node.tagName === 'h3' && node.textContent === name); assert.ok(heading, 'card missing: ' + name); return heading.parent!; };
  const remove = all(cardOf('redundant.png')).find(node => node.tagName === 'button' && node.textContent === '删除留样')!;
  await remove.click(); await settle();
  assert.equal(h.requests.filter(request => request.path.endsWith('/frames/delete')).length, 0);
  assert.ok(all(h.workspace).some(node => node.textContent === '确认删除（不可恢复）'));
  await remove.click(); await settle();
  const call = h.requests.find(request => request.path.endsWith('/frames/delete'));
  assert.ok(call); assert.deepEqual(JSON.parse(String(call.options.body)), { frameIds: ['frame-1'] });
  assert.match(h.feedback.textContent, /留样已删除，存储额度已回收/);
  assert.match(content(h.workspace), /cited\.png/);
  assert.doesNotMatch(content(h.workspace), /redundant\.png/);
  assert.match(content(h.workspace), /已用 9\.0 MB \/ 上限 512 MB/);
});

test('camera-only comparison defaults to two different frames and rejects a duplicated frame', async () => {
  const first = { id: 'frame-1', filename: 'before.png', width: 100, height: 80, mimeType: 'image/png', capturedAt: '2000-01-01T01:00:00Z', createdAt: '2026-10-27T09:14:12Z' };
  const second = { ...first, id: 'frame-2', filename: 'after.png', createdAt: '2026-10-27T09:16:04Z' };
  const h = setup({ experiment: { ...cameraExperiment(), cameraFrames: [first, second] }, capabilities: cameraCapabilities }); await settle(); await h.step(3);
  const left = fieldControl(h.workspace, '左侧结果'); const right = fieldControl(h.workspace, '右侧结果');
  assert.notEqual(left.value, right.value);
  right.value = left.value; await right.fire('change');
  assert.match(content(h.workspace), /左右选择了同一张图/);
  assert.equal(byText(h.workspace, '保存当前区域的客观统计').disabled, true);
});

test('archived camera frame labels prefer the server record time over a stale device clock', async () => {
  const frame = { id: 'frame-1', filename: 'actual.png', width: 1280, height: 720, mimeType: 'image/png', capturedAt: '2000-01-01T01:00:00Z', createdAt: '2026-10-27T09:14:12Z' };
  const h = setup({ experiment: { ...cameraExperiment(), cameraFrames: [frame] }, capabilities: cameraCapabilities }); await settle(); await h.step(3);
  const label = fieldControl(h.workspace, '左侧结果').children[0].textContent;
  assert.match(label, /2026/);
  assert.doesNotMatch(label, /2000/);
});

test('same RAW comparison sends an exact bounded ROI and retains output-version evidence', async () => {
  const before = { id: 'before', sampleId: sample.id, width: 100, height: 80, filename: 'before.png', mimeType: 'image/png', tuningHash: baseline.hash };
  const after = { ...before, id: 'after', filename: 'after.png', candidateId: candidate.id, tuningHash: candidate.hash };
  const h = setup({ experiment: { ...experiment(), baseline, candidates: [candidate], samples: [sample], processedImages: [before, after] } }); await settle(); await h.step(3);
  assert.equal(byText(h.workspace, '保存当前区域的客观统计').disabled, false);
  const scope = fieldControl(h.workspace, '观察区域'); scope.value = 'roi'; await scope.fire('change');
  for (const [key, value] of Object.entries({ x: 10, y: 15, width: 30, height: 20 })) fieldControl(h.workspace, 'ROI ' + key).value = String(value);
  await byText(h.workspace, '保存当前区域的客观统计').fire('click'); await settle();
  const compare = h.requests.find(request => request.path.endsWith('/comparisons'))!;
  assert.deepEqual(JSON.parse(String(compare.options.body)), { baselineImageId: before.id, candidateImageId: after.id, roi: { x: 10, y: 15, width: 30, height: 20 } });
  assert.match(content(h.feedback), /不代表画质达标/);
});

test('saved baseline recovery and RAW bundle inclusion use explicit versions and retain authentication', async () => {
  const h = setup({ experiment: { ...cameraExperiment(), baseline, samples: [sample], baselineHistory: [baseline, { ...baseline, id: 'old-baseline', hash: 'c'.repeat(64) }] }, capabilities: cameraCapabilities, session: 'recovery-fixture' }); await settle(); await h.step(3);
  const restore = fieldControl(h.workspace, '恢复到已保存参数版本'); restore.value = 'baseline:old-baseline'; await restore.fire('change');
  assert.match(content(h.workspace), new RegExp('恢复目标配置哈希：' + 'c'.repeat(64)));
  await byText(h.workspace, '恢复所选参数并回读').fire('click'); await settle();
  const recovery = h.requests.find(request => request.path.endsWith('/device/restore_tuning'))!;
  assert.deepEqual(JSON.parse(String(recovery.options.body)), { baselineId: 'old-baseline' });
  assert.equal(recovery.options.headers['x-rdk-sso-session'], 'recovery-fixture');
  fieldControl(h.workspace, '交付包中的 RAW').value = '1'; await byText(h.workspace, '下载实验记录（未验收）').fire('click');
  assert.ok(h.requests.some(request => request.path.endsWith('/bundle?includeRaw=1')));
});

test('saved baseline is labelled as an archive and default recovery names its exact version', async () => {
  const saved = { ...baseline, createdAt: '2026-11-01T10:00:00Z' };
  const h = setup({ experiment: { ...cameraExperiment(), baseline: saved, baselineHistory: [saved] }, capabilities: cameraCapabilities });
  await settle(); await h.step(2);
  assert.match(content(h.workspace), /基础 tuning 已保存/);
  assert.match(content(h.workspace), /已保存基线不是实时读数，启动相机也不会更新它/);
  assert.match(content(h.workspace), /不代表设备当前参数/);
  assert.match(content(h.workspace), /配置哈希：baseline-has/);
  assert.doesNotMatch(content(h.workspace), /基础 tuning 已导入/);
  assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 0, 'viewing an archived baseline must not read or write hardware');
  await h.step(3);
  const restore = fieldControl(h.workspace, '恢复到已保存参数版本');
  assert.equal(restore.value, 'baseline:' + saved.id);
  assert.match(content(restore), /已保存基线/);
  assert.match(content(h.workspace), /已保存基线不一定是本轮写入前的原始参数/);
  await byText(h.workspace, '恢复所选参数并回读').fire('click'); await settle();
  const recovery = h.requests.find(request => request.path.endsWith('/device/restore_tuning'))!;
  assert.deepEqual(JSON.parse(String(recovery.options.body)), { baselineId: saved.id });
});

test('recovery does not fall back to the server baseline pointer when no version is selected', async () => {
  const h = setup({ experiment: { ...cameraExperiment(), baseline }, capabilities: cameraCapabilities });
  await settle(); await h.step(3);
  fieldControl(h.workspace, '恢复到已保存参数版本').value = '';
  await byText(h.workspace, '恢复所选参数并回读').fire('click'); await settle();
  assert.match(content(h.feedback), /请明确选择已保存的参数版本/);
  assert.equal(h.requests.filter(request => request.path.endsWith('/device/restore_tuning')).length, 0);
});

test('camera receipt presents compact device facts with lengthy driver output collapsed and frame-aware progress', async () => {
  const result = { facts: { cameraName: 'Verified UVC', interface: 'USB', rawSupported: false, socIspSupported: false, driverInfo: 'Long driver output '.repeat(200), formats: 'MJPEG modes '.repeat(100) } };
  const h = setup({ experiment: { ...cameraExperiment(), cameraFrames: [{ id: 'frame-1', filename: 'frame.png', width: 2, height: 1, mimeType: 'image/png' }], deviceRuns: [{ operation: 'probe', status: 'completed', evidence: { result } }] }, capabilities: cameraCapabilities }); await settle();
  assert.match(content(h.ids.get('experimentList')!), /1 张实际相机画面/);
  const details = all(h.workspace).find(node => node.tagName === 'details' && content(node).includes('查看设备原始回执'))!;
  assert.ok(details); assert.equal(details.attributes.open, undefined);
  assert.ok(all(details).some(node => node.tagName === 'code' && node.textContent.includes('Long driver output')));
  const largePrimary = all(h.workspace).filter(node => node.tagName === 'div' && node.className === 'meta-value' && node.textContent.length > 120);
  assert.equal(largePrimary.length, 0);
  assert.match(content(h.workspace), /相机采图/);
  assert.match(content(h.workspace), /参数调优/);
});

test('inactive manual controls stay disabled until automatic mode changes and a fresh readback confirms activation', async () => {
  const descriptors = { exposureUs: { value: 100, min: 10, max: 200, step: 1, writable: true, active: false }, autoExposure: { value: true, writable: true } };
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities, deviceResults: { controls_get: { controls: descriptors }, controls_set: { controls: { ...descriptors, autoExposure: { value: false, writable: true }, exposureUs: { ...descriptors.exposureUs, active: true } } } } }); await settle();
  await byText(h.workspace, '读取相机参数').fire('click'); await settle();
  assert.equal(fieldControl(h.workspace, '曝光时间').disabled, true);
  assert.equal(fieldControl(h.workspace, '自动曝光').disabled, false);
  assert.match(content(h.workspace), /先将“自动曝光”设为关闭.*回读确认后/);
  fieldControl(h.workspace, '曝光时间').value = '150';
  fieldControl(h.workspace, '自动曝光').value = 'false';
  await all(h.workspace).find(node => node.tagName === 'form')!.fire('submit'); await settle();
  const update = h.requests.find(request => request.path.endsWith('/device/controls_set'))!;
  assert.deepEqual(JSON.parse(String(update.options.body)), { values: { autoExposure: false } });
  assert.equal(fieldControl(h.workspace, '曝光时间').disabled, false);
});

test('saving camera baseline rereads the device rather than using an earlier probe snapshot', async () => {
  const stale = { config: { kind: 'uvc-controls-v1', controls: { gamma: 100 } }, rules: [{ path: '/controls/gamma', label: 'Gamma', min: 72, max: 500, step: 1 }] };
  const fresh = { ...stale, config: { ...stale.config, controls: { gamma: 120 } } };
  const h = setup({ experiment: { ...cameraExperiment(), deviceRuns: [{ operation: 'probe', status: 'completed', evidence: { result: { facts: { cameraName: 'Fixture UVC' }, baseline: stale } } }] }, capabilities: cameraCapabilities, deviceResults: { probe: { facts: { cameraName: 'Fixture UVC' }, baseline: fresh } } }); await settle();
  await byText(h.workspace, '保存设备当前参数为基线').fire('click'); await settle();
  const mutationPaths = h.requests.filter(request => request.options.method === 'POST').map(request => request.path.split('/').at(-1));
  assert.deepEqual(mutationPaths, ['probe', 'baseline']);
  const saved = h.requests.find(request => request.path.endsWith('/baseline'))!;
  assert.deepEqual(JSON.parse(String(saved.options.body)), fresh);
});

test('manual color controls explain the available mode switch without promising unavailable qualification', async () => {
  const controls = { brightness: { value: 0, min: -127, max: 127, writable: false, active: false },
    autoColorProcessing: { value: true, writable: true }, redGain: { value: 1, min: 1, max: 2, writable: false, active: false },
    autoWhiteBalance: { value: true, writable: false, qualificationRequired: 'awb_mode_readback_unavailable_in_public_sdk_docs' } };
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities, deviceResults: { controls_get: { controls } } }); await settle();
  await byText(h.workspace, '读取相机参数').fire('click'); await settle();
  assert.match(content(h.workspace), /先将“自动色彩处理”设为关闭.*回读确认后/);
  assert.doesNotMatch(content(h.workspace), /先将“自动白平衡”设为关闭/);
  assert.equal(fieldControl(h.workspace, '亮度').disabled, true);
  assert.equal(fieldControl(h.workspace, '红通道增益').disabled, true);
  assert.equal(h.requests.filter(request => request.path.endsWith('/device/controls_set')).length, 0);
});

const debugCapabilities = { ...cameraCapabilities, aiDebug: { status: 'available' } };
const debugRun = (status = 'running') => ({ id: 'debug-1', source: 'model', status, goal: '保留文字细节，改善过曝', maxRounds: 4, iterations: [] as any[], cancelRequested: false, original: { hash: 'a'.repeat(64), frameId: 'original-frame', frameHash: 'a'.repeat(64), controls: { exposureUs: { value: 100, min: 10, max: 200, writable: true } } }, createdAt: '2026-10-13T10:00:00Z', updatedAt: '2026-10-13T10:00:00Z' });

test('AI-native debugging starts from a natural-language goal without manual baseline or sample preparation', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: debugCapabilities, token: 'debug-auth', debugRun: debugRun('queued') }); await settle();
  const manual = all(h.workspace).find(node => node.tagName === 'details' && node.className.includes('manual-tools'))!;
  assert.equal(manual.open, false);
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, false);
  fieldControl(h.workspace, '希望改善的画面问题').value = '文字和物体需要清晰，减少高光溢出';
  await byText(h.workspace, '让 AI 开始调试').fire('click'); await settle();
  const start = h.requests.find(request => request.path.endsWith('/ai-debug'))!;
  assert.deepEqual(JSON.parse(String(start.options.body)), { goal: '文字和物体需要清晰，减少高光溢出', maxRounds: 4 });
  assert.equal(start.options.headers['x-admin-token'], 'debug-auth');
  assert.equal(start.options.headers['X-RDK-Ops-Action'], 'observability');
  assert.equal(h.requests.filter(request => request.path.endsWith('/baseline') || request.path.endsWith('/evaluations') || request.path.endsWith('/samples')).length, 0);
  assert.equal(byText(h.workspace, 'AI 正在调试…').disabled, true);
  assert.equal(byText(h.workspace, '探测相机').disabled, true);
});

test('cancel requests remain pending until the async device run reports completion of recovery', async () => {
  const running = debugRun(); const canceled = { ...running, status: 'canceled', cancelRequested: true, stopReason: '用户停止', final: { restored: true, reason: '原始参数实际回读匹配' }, updatedAt: '2026-10-13T10:01:00Z' };
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [running] }, capabilities: debugCapabilities, debugPollRun: canceled }); await settle();
  await byText(h.workspace, '停止并恢复原始参数').fire('click'); await settle();
  assert.match(content(h.workspace), /已请求停止 · 等待恢复回执/);
  assert.equal(byText(h.workspace, '正在停止并恢复…').disabled, true);
  assert.ok(h.requests.some(request => request.path.endsWith('/ai-debug/runs/debug-1/cancel')));
  await h.nextTimer();
  assert.match(content(h.workspace), /已停止/);
  assert.equal(byText(h.workspace, '停止并恢复原始参数').disabled, true);
  assert.doesNotMatch(content(h.workspace), /正在停止并恢复/);
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, false);
  assert.equal(byText(h.workspace, '探测相机').disabled, false);
});

test('AI iteration evidence shows visual reasons and actual readback while never recording a human score', async () => {
  const run = { ...debugRun('completed'), stopReason: '已完成本次观察', best: { frameId: 'after-frame', frameHash: 'b'.repeat(64), iteration: 1, reason: '高光区减小，文字仍可辨认' }, final: { restored: false, reason: '保留实际最佳控制版本' }, iterations: [{ index: 1, source: 'model', model: 'verified-vision-model', action: 'adjust', notes: '<script>必须保留文字</script>', assessment: { issue: 'exposure', improved: true, sceneUsable: true, goalSatisfied: false, reason: '文字与边缘仍存在，亮部有细节' }, before: { frameId: 'original-frame', frameHash: 'a'.repeat(64), controls: { exposureUs: { value: 100 } } }, requestedValues: { exposureUs: 80 }, readback: { exposureUs: { value: 80 } }, after: { frameId: 'after-frame', frameHash: 'b'.repeat(64) }, createdAt: '2026-10-13T10:00:30Z' }] };
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities }); await settle();
  assert.match(content(h.workspace), /来源：AI 视觉判断.*verified-vision-model/);
  assert.match(content(h.workspace), /文字与边缘仍存在，亮部有细节/);
  assert.match(content(h.workspace), /实际回读.*曝光.*100.*80.*80/);
  assert.match(content(h.workspace), /<script>必须保留文字<\/script>/);
  assert.ok(h.requests.some(request => request.path.endsWith('/frames/after-frame')));
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  await byText(h.workspace, '恢复本次运行前的参数').fire('click'); await settle();
  const restore = h.requests.find(request => request.path.endsWith('/restore-original'))!;
  assert.deepEqual(JSON.parse(String(restore.options.body)), {});
  assert.equal(h.requests.filter(request => request.path.endsWith('/device/controls_set') || request.path.endsWith('/evaluations')).length, 0);
});

test('debug progress retrieval failure stays explicit and keeps polling without inventing completion', async () => {
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [debugRun()] }, capabilities: debugCapabilities, failedDebugPoll: true }); await settle();
  await h.nextTimer();
  assert.match(content(h.workspace), /进度读取失败.*vision_debug_state_unavailable.*设备任务状态尚未确认/);
  assert.equal(byText(h.workspace, 'AI 正在调试…').disabled, true);
  await h.nextTimer();
  assert.equal(h.requests.filter(request => request.path.endsWith('/ai-debug/runs/debug-1')).length, 2);
});

test('unavailable visual planner blocks autonomous debugging even when statistics-only candidate generation is enabled', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: { ...cameraCapabilities, aiDebug: { status: 'unavailable', reason: '实际看图模型未启用' } } }); await settle();
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true);
  assert.match(content(h.workspace), /实际看图模型未启用/);
  assert.equal(h.requests.filter(request => request.path.endsWith('/ai-debug')).length, 0);
});

test('frame candidate eligibility ignores old-baseline samples and caps only matching current PNG evidence', async () => {
  const oldFrames = Array.from({ length: 20 }, (_, index) => ({ id: 'old-' + index, mimeType: 'image/png', tuningHash: 'old-baseline' }));
  const empty = setup({ experiment: { ...cameraExperiment(), baseline, cameraFrames: oldFrames }, capabilities: cameraCapabilities }); await settle(); await empty.step(2);
  assert.equal(byText(empty.workspace, '生成 AI 参数候选').disabled, true);
  const current = setup({ experiment: { ...cameraExperiment(), baseline, cameraFrames: [...oldFrames, { id: 'current-frame', mimeType: 'image/png', tuningHash: baseline.hash }] }, capabilities: cameraCapabilities }); await settle(); await current.step(2);
  assert.equal(byText(current.workspace, '生成 AI 参数候选').disabled, false);
});

test('noise and detail regression stay model observations and restored device output is distinct from a historical AI best', async () => {
  const run = { ...debugRun('completed'), goalSatisfied: false, best: { frameId: 'rejected-best', frameHash: 'b'.repeat(64), reason: '先前模型推荐，实际需检查' },
    final: { restored: true, reason: 'operator_restored_original', frameId: 'fresh-restored', frameHash: 'c'.repeat(64), hash: 'a'.repeat(64), streamVerification: 'verified', visualVerification: 'unverified' },
    iterations: [{ index: 2, source: 'model', model: 'verified-vision-model', action: 'restore', notes: '噪点和文字损失明显，恢复原始参数', assessment: { issue: 'noise', improved: false, sceneUsable: true, goalSatisfied: false, reason: '变暗后颗粒增加，不是画质改善', regressions: ['noise', 'detail'] }, before: { frameId: 'rejected-best', frameHash: 'b'.repeat(64) }, createdAt: '2026-10-13T10:00:30Z' }] };
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities }); await settle();
  assert.match(content(h.workspace), /AI 观察：噪点 \/ 颗粒/);
  assert.match(content(h.workspace), /AI 观察到画质回退：噪点或颗粒增加、文字或边缘细节丢失/);
  assert.match(content(h.workspace), /AI 曾推荐的历史观察（当前设备已恢复）/);
  assert.match(content(h.workspace), /最终设备实际画面.*恢复原始参数并回读后重新采集/);
  assert.doesNotMatch(content(h.workspace), /当前最佳观察结果/);
  assert.ok(h.requests.some(request => request.path.endsWith('/frames/fresh-restored')));
  assert.equal(h.requests.filter(request => request.path.endsWith('/evaluations')).length, 0);
});

test('AI admission rejects every missing executor prerequisite even when global AI is available', async () => {
  for (const missing of ['probe', 'controls_get', 'controls_set', 'capture_frame', 'restore_tuning']) {
    const incomplete = { ...cameraProfile, operations: cameraProfile.operations.filter(operation => operation !== missing && !(missing === 'controls_set' && operation === 'apply_tuning')) };
    const h = setup({ experiment: cameraExperiment(), capabilities: { ...debugCapabilities, deviceAdapters: [incomplete] } }); await settle();
    assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true, missing);
    assert.match(content(h.workspace), /AI 调试条件尚未齐备.*下一步：补齐/);
    assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  }
});

test('native ISP history shows actual requested leaves and separates getter success from new-frame verification', async () => {
  const readbackHash = 'a'.repeat(64);
  const run = { ...debugRun('completed'), iterations: [{ index: 1, action: 'adjust', source: 'model', requestedPatches: [{ path: '/modules/nr2d/auto_attr.sigma_scale_0_0', value: 2.1, reason: '本轮实际允许的叶子' }], readbackHash, notes: '检查细节与噪声', assessment: { improved: false, sceneUsable: true, goalSatisfied: false, issue: 'noise', reason: '尚无可靠提升' }, before: {}, after: { tuningHash: readbackHash }, createdAt: '2026-10-15T09:00:00Z' }] };
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities }); await settle();
  assert.match(content(h.workspace), /原生 ISP 字段/); assert.match(content(h.workspace), /auto_attr.sigma_scale_0_0/);
  assert.match(content(h.workspace), /完整配置回读与调整后新帧一致/);
  const noFrame = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [{ ...run, iterations: [{ ...run.iterations[0], after: undefined }] }] }, capabilities: debugCapabilities }); await settle();
  assert.match(content(noFrame.workspace), /完整配置已回读，尚未获得匹配的新帧验证/);
});

test('native ISP history identifies a same-direction candidate blocked before writing', async () => {
  const run = { ...debugRun('completed'), stopReason: 'repeated_adjustment_without_improvement',
    iterations: [{ index: 4, action: 'adjust', source: 'model', before: {}, createdAt: '2026-11-25T10:11:00Z',
      blockedRepeatedAdjustments: [{ path: '/modules/gamma/auto_attr.curve', value: 0.4, reason: '继续增大强度' }] }] };
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities }); await settle();
  assert.match(content(h.workspace), /同一个参数方向两次未见改善/);
  assert.match(content(h.workspace), /第 4 轮 · 停止重复试调/);
  assert.match(content(h.workspace), /重复同向的候选未写入相机/);
  assert.doesNotMatch(content(h.workspace), /第 4 轮 · 调整并验证/);
});

test('native apply_tuning can satisfy the configured write capability without a controls_set fallback', async () => {
  const native = { ...cameraProfile, operations: cameraProfile.operations.filter(operation => operation !== 'controls_set') };
  assert.ok(native.operations.includes('apply_tuning'));
  const h = setup({ experiment: cameraExperiment(), capabilities: { ...debugCapabilities, deviceAdapters: [native] } }); await settle();
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, false);
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});

test('connection guidance distinguishes import, missing binding and mismatched hardware', async () => {
  const imported = setup({ experiment: experiment(), capabilities: debugCapabilities }); await settle();
  assert.match(content(imported.workspace), /当前是文件导入实验.*新建设备实验/);
  assert.equal(byText(imported.workspace, '让 AI 开始调试').disabled, true);
  const missing = setup({ experiment: cameraExperiment(), capabilities: { ...debugCapabilities, deviceAdapters: [] } }); await settle();
  assert.match(content(missing.workspace), /绑定的相机连接已不可用.*恢复该连接/);
  const mismatched = setup({ experiment: { ...cameraExperiment(), sdkVersion: 'another-sdk' }, capabilities: debugCapabilities }); await settle();
  assert.match(content(mismatched.workspace), /实验与设备信息不匹配.*新建实验/);
  assert.equal(byText(mismatched.workspace, '让 AI 开始调试').disabled, true);
  assert.equal(byText(mismatched.workspace, '检查设备连接').disabled, true);
});

test('explicit connection check retains a real failure without auto-starting the driver', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: debugCapabilities, failedDevice: 'probe' }); await settle();
  assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 0);
  await byText(h.workspace, '检查设备连接').fire('click'); await settle();
  assert.match(content(h.workspace), /最近设备连接检查失败.*sdk_readback_failed/);
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true);
  const calls = h.requests.filter(request => request.path.includes('/device/'));
  assert.equal(calls.length, 1);
  assert.ok(calls[0].path.endsWith('/probe'));
  assert.match(content(h.workspace), /启动已有驱动.*不会生成新相机驱动/);
});

test('opening creation selects the sole registered camera and still permits explicit file import', async () => {
  const h = setup({ capabilities: debugCapabilities }); await settle();
  await h.ids.get('newExperiment')!.fire('click');
  assert.equal(h.ids.get('adapterTarget')!.value, cameraProfile.id);
  assert.equal(h.ids.get('sensorModel')!.value, cameraProfile.sensorModel);
  assert.equal(h.ids.get('createDeviceDetails')!.open, false);
  assert.match(content(h.ids.get('createReadiness')!), /自动填写.*先检查连接/);
  h.ids.get('adapterTarget')!.value = ''; await h.ids.get('adapterTarget')!.fire('change');
  assert.match(content(h.ids.get('createReadiness')!), /文件导入实验/);
  assert.equal(h.ids.get('createDeviceDetails')!.open, true);
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});

test('AI uses the actual experiment goal instead of silently substituting a generic scene', async () => {
  const h = setup({ experiment: { ...cameraExperiment(), goal: '缩短运动物体拖影，同时保留暗部细节' }, capabilities: debugCapabilities }); await settle();
  assert.equal(fieldControl(h.workspace, '希望改善的画面问题').value, '缩短运动物体拖影，同时保留暗部细节');
});

test('completed execution is not styled as accepted quality and historical evidence is collapsed', async () => {
  for (const goalSatisfied of [false, true, undefined]) {
    const run = { ...debugRun('completed'), goalSatisfied, final: { restored: false, hash: 'a'.repeat(64), frameId: 'final-frame' }, best: { hash: 'a'.repeat(64), frameId: 'historical-frame' } };
    const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities }); await settle();
    const summary = all(h.workspace).find(node => node.id === 'debugOutcome')!;
    assert.ok(!summary.className.split(' ').includes('ok'));
    assert.match(content(summary), goalSatisfied === false ? /本次目标未达成/ : goalSatisfied === true ? /AI 判断目标达到，画质待验收/ : /效果尚未确认/);
    assert.match(content(h.workspace), /本次最终参数.*保留本次选定参数.*画质验收.*尚未完成/);
    const history = all(h.workspace).filter(node => node.tagName === 'details' && /历史 AI 推荐|查看每轮判断/.test(content(node)));
    assert.equal(history.length, 2); assert.ok(history.every(node => !node.open));
    assert.ok(h.requests.some(request => request.path.endsWith('/frames/final-frame')));
  }
});

test('restoration error overrides stale restored final and suppresses its purported current image', async () => {
  const run = { ...debugRun('completed'), goalSatisfied: true, restorationError: 'getter_failed', final: { restored: true, hash: 'a'.repeat(64), frameId: 'stale-final' } };
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities }); await settle();
  assert.match(content(h.workspace), /设备最终状态未确认.*当前参数未确认/);
  assert.match(content(h.workspace), /恢复未确认：getter_failed/);
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true);
  assert.doesNotMatch(content(h.workspace), /最终设备状态：已恢复|此图在恢复原始参数并回读后重新采集/);
  assert.ok(!h.requests.some(request => request.path.endsWith('/frames/stale-final')));
});

test('missing final evidence and final image failure never fall back to historical output', async () => {
  const missing = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [{ ...debugRun('completed'), final: { restored: true } }] }, capabilities: debugCapabilities }); await settle();
  assert.match(content(missing.workspace), /设备最终状态未确认/);
  const run = { ...debugRun('completed'), goalSatisfied: false, final: { restored: true, hash: 'a'.repeat(64), frameId: 'stale-final', imageError: 'capture_failed' }, best: { frameId: 'history' } };
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities }); await settle();
  assert.match(content(h.workspace), /本次终态画面.*终态采图失败/);
  assert.match(content(h.workspace), /历史推荐图不能当作当前设备画面/);
  assert.ok(!h.requests.some(request => request.path.endsWith('/frames/stale-final')));
});

test('restored original assessment overrides the historical best goal result', async () => {
  const run = { ...debugRun('completed'), goalSatisfied: true,
    original: { ...debugRun().original, hash: 'a'.repeat(64), assessment: { goalSatisfied: false, sceneUsable: true, reason: '原始画面仍有反光' } },
    final: { restored: true, hash: 'a'.repeat(64), frameId: 'restored-original' } };
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities }); await settle();
  const summary = all(h.workspace).find(node => node.id === 'debugOutcome')!;
  assert.match(content(summary), /本次目标未达成/);
  assert.match(content(h.workspace), /最终配置的 AI 观察：原始画面仍有反光/);
  assert.doesNotMatch(content(summary), /AI 判断目标达到/);
});

test('explicit failed SDK stream blocks AI even when stale readiness and matching restored hashes say otherwise', async () => {
  const run = { ...debugRun('completed'), final: { restored: true, hash: 'a'.repeat(64), streamVerification: 'failed', imageError: 'vision_device_sdk_error', frameId: 'stale-final' } };
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities }); await settle();
  assert.match(content(h.workspace), /SDK 取帧失败，设备流恢复未确认/);
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true);
  await byText(h.workspace, '让 AI 开始调试').fire('click'); await settle();
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  assert.ok(!h.requests.some(request => request.path.endsWith('/frames/stale-final')));
  assert.doesNotMatch(content(h.workspace), /最终设备状态：已恢复/);
});

test('legacy configuration confirmation keeps stream verification unknown without blocking solely on absent stream metadata', async () => {
  const run = { ...debugRun('completed'), final: { restored: true, hash: 'a'.repeat(64), frameId: 'legacy-final' } };
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities, readiness: { stages: [], recovery: { status: 'confirmed', streamVerification: 'unverified' }, aiDebug: { canStart: true } } }); await settle();
  assert.match(content(h.workspace), /参数回读已确认；设备流的新帧核验尚未记录/);
  assert.match(content(h.workspace), /已有终态图记录 · 流核验未记录/);
  assert.doesNotMatch(content(h.workspace), /已保存并核验终态新帧/);
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, false);
});

test('final configuration claims require the original or best configuration hash to match', async () => {
  const run = { ...debugRun('completed'), final: { restored: true, hash: 'b'.repeat(64), streamVerification: 'verified', frameId: 'wrong-final' } };
  const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities }); await settle();
  assert.match(content(h.workspace), /设备最终状态未确认/);
  assert.doesNotMatch(content(h.workspace), /最终设备状态：已恢复/);
  assert.ok(!h.requests.some(request => request.path.endsWith('/frames/wrong-final')));
});

test('readiness recovery fence from an earlier run is visible and prevents AI while latest run has no restoration error', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: debugCapabilities, readiness: { stages: [], recovery: { status: 'unconfirmed', reason: 'vision_ai_debug_stream_recovery_required', streamVerification: 'failed' }, aiDebug: { canStart: false, reason: 'vision_ai_debug_stream_recovery_required' } } }); await settle();
  assert.match(content(h.workspace), /SDK 取帧失败，设备流恢复未确认/);
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true);
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});

test('SDK qualification and failed stream receipts are readable without automatically replaying device operations', async () => {
  for (const [id, reason, expected] of [['connection', 'native_sdk_runtime_unavailable', /原生 SDK 当前不可用.*配置登记不能证明运行兼容/], ['pipeline', 'camera_stream_capture_failed', /实际取帧失败.*不自动重启或重放失败操作/]] as const) {
    const h = setup({ experiment: cameraExperiment(), capabilities: debugCapabilities, readiness: { stages: [{ id, reason, status: 'failed', evidenceIds: ['failed-receipt'], missingOperations: [] }], recovery: { status: 'not_recorded' }, aiDebug: { canStart: false, reason } } }); await settle();
    assert.match(content(h.workspace), expected);
    assert.doesNotMatch(content(h.workspace), /可尝试 AI 调试/);
    assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true);
    assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  }
});

test('unread readiness disables AI and blocks programmatic clicks without implicit retries', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: debugCapabilities, failedReadiness: true }); await settle();
  assert.match(content(h.workspace), /调试与恢复条件尚未读取/);
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true);
  await byText(h.workspace, '让 AI 开始调试').fire('click'); await settle();
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});

test('saved daemon cleanup and unknown write observations explain recovery without AI history or automatic actions', async () => {
  for (const [reason, expected] of [['camera_stream_cleanup_required', /保存的探测回执要求清理采集流/], ['isp_write_unconfirmed_restore_required', /保存的 ISP 写入结果未确认/]] as const) {
    const h = setup({experiment:cameraExperiment(),capabilities:debugCapabilities,readiness:{stages:[],recovery:{status:'unconfirmed',streamVerification:'unverified',source:'saved-device-probe',probeRunId:'recorded-probe',reason},aiDebug:{canStart:false,reason}}}); await settle();
    assert.match(content(h.workspace),expected); assert.match(content(h.workspace),/先显式停止.*重新检查设备连接/);
    assert.equal(byText(h.workspace,'让 AI 开始调试').disabled,true);
    assert.equal(byText(h.workspace,'检查设备连接').disabled,false,'a new explicit probe remains available to clear stale saved observations');
    assert.equal(h.requests.filter(request=>request.options.method==='POST').length,0);
  }
});

const calibrationOperations = ['POST /api/ops/observability/vision-workshop/experiments/:id/calibration/tasks'];
const fileJson = (value: unknown) => { const bytes = Buffer.from(JSON.stringify(value)); return { name: 'recorded-input.json', size: bytes.length, text: async () => bytes.toString(), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }; };

test('engineering stages consume persisted readiness without implicit hardware execution or false online status', async () => {
  const readiness = { evidenceSource: 'persisted-experiment', recovery: { status: 'unconfirmed' }, aiDebug: { canStart: false }, stages: [{ id: 'connection', status: 'configured', reason: 'device_connection_requires_probe', missingOperations: [], evidenceIds: [] }, { id: 'isp', status: 'failed', reason: 'saved_operation_failed', missingOperations: ['process_raw'], evidenceIds: ['failed-1'] }] };
  const h = setup({ experiment: cameraExperiment(), capabilities: debugCapabilities, readiness }); await settle();
  assert.match(content(h.workspace), /本实验路线.*仅投影本实验已保存的证据/);
  assert.match(content(h.workspace), /参数恢复尚未确认.*接口已配置 · 待执行.*最近执行失败/);
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true);
  assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 0);
  await byText(h.workspace, '3 · 离线标定与采集条件').fire('click');
  assert.match(content(h.workspace), /离线标定 · 真实材料与任务/);
  assert.equal(all(h.workspace).find(node => node.id === 'manualEngineeringTools')!.open, true);
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});

test('readiness retrieval failure stays unknown and does not prevent exporting existing experiment records', async () => {
  const h = setup({ experiment: experiment(), failedReadiness: true }); await settle();
  assert.match(content(h.workspace), /阶段证据尚未确认.*readiness_unavailable/);
  await h.step(3); assert.equal(byText(h.workspace, '下载实验记录（未验收）').disabled, false);
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});

test('UVC does not gain native effect-library writes from a global platform capability', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: { ...cameraCapabilities, atomicOperations: calibrationOperations } }); await settle(); await h.step(2);
  assert.match(content(h.workspace), /当前设备未提供原生 SDK 效果库接口.*UVC 控制配置不能作为完整 ISP/);
  for (const name of ['读取 SDK 参数并保存基线', '导出当前 SDK 效果库', '加载 SDK 效果库并回读']) assert.equal(byText(h.workspace, name).disabled, true);
  assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 0);
});

test('SDK effect-library export rejects incorrect actual file hashes and retains the failed feedback', async () => {
  const nativeProfile = { ...cameraProfile, operations: [...cameraProfile.operations, 'tuning_export'] }; const bytes = Buffer.from('{"actual":"sdk-file"}');
  const h = setup({ experiment: cameraExperiment(), capabilities: { ...cameraCapabilities, deviceAdapters: [nativeProfile] }, deviceResults: { tuning_export: { filename: 'actual-library.json', mimeType: 'application/json', contentBase64: bytes.toString('base64'), sha256: '0'.repeat(64) } } }); await settle(); await h.step(2);
  await byText(h.workspace, '导出当前 SDK 效果库').fire('click'); await waitUntil(() => content(h.feedback).includes('效果库文件哈希不匹配，未下载'));
  assert.match(content(h.feedback), /效果库文件哈希不匹配，未下载/);
  assert.doesNotMatch(content(h.feedback), /已校验并下载/);
  assert.ok(h.requests.some(request => request.path.endsWith('/device/tuning_export')));
});

test('SDK effect-library loading requires an owned restorable baseline and explicit conditions before submitting actual bytes', async () => {
  const nativeProfile = { ...cameraProfile, operations: [...cameraProfile.operations, 'tuning_load'] }; const sdkFile = fileJson({ actualSdkModule: { value: 2 } });
  const h = setup({ experiment: { ...cameraExperiment(), baseline }, capabilities: { ...cameraCapabilities, deviceAdapters: [nativeProfile] } }); await settle(); await h.step(2);
  const file = fieldControl(h.workspace, '匹配当前 Sensor 与模式的效果库文件'); file.files = [sdkFile];
  const confirmed = fieldControl(h.workspace, '已保存原始效果库，并核对相机、SDK 和模式'); const form = file.parent!.parent!;
  await form.fire('submit'); await settle(); assert.equal(h.requests.filter(request => request.path.endsWith('/device/tuning_load')).length, 0);
  (confirmed as any).checked = true; await form.fire('submit'); await waitUntil(() => h.requests.some(request => request.path.endsWith('/device/tuning_load')));
  const request = h.requests.find(request => request.path.endsWith('/device/tuning_load'))!; assert.ok(request);
  const bytes = Buffer.from(await sdkFile.text()); assert.deepEqual(JSON.parse(String(request.options.body)), { contentBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex') });
  assert.equal(request.options.headers['X-RDK-Ops-Action'], 'observability');
});

test('calibration inputs stay explicit and bounded while task creation does not automatically compute or write a device', async () => {
  const h = setup({ experiment: { ...experiment(), samples: [sample] }, capabilities: { ...capability, atomicOperations: calibrationOperations } }); await settle(); await h.step(2);
  assert.match(content(h.workspace), /至少 3 帧.*记录已遮光.*不在页面自动补造/);
  const file = fieldControl(h.workspace, '已记录采集条件的任务输入文件');
  file.files = [fileJson({ command: 'not-allowed', inputs: [{ sampleId: sample.id }] })]; await file.parent!.parent!.fire('submit'); await settle();
  assert.match(content(h.feedback), /不接受命令或文件路径/); assert.equal(h.requests.filter(request => request.path.endsWith('/calibration/tasks') && request.options.method === 'POST').length, 0);
  const input = { inputs: [{ sampleId: sample.id, capture: { target: 'lens_covered_dark', source: 'synthetic-fixture', preprocessing: 'sensor_raw_unprocessed', sensorMode: 'fixture-mode', exposureUs: 1000, analogGain: 1, lightBlocked: true } }] };
  file.files = [fileJson(input)]; await file.parent!.parent!.fire('submit'); await settle();
  const request = h.requests.find(request => request.path.endsWith('/calibration/tasks') && request.options.method === 'POST')!; assert.deepEqual(JSON.parse(String(request.options.body)), { operation: 'blc', engine: 'numpy', ...input });
  assert.match(content(h.workspace), /待显式计算 · 不会自动排队运行/);
  assert.equal(h.requests.filter(request => request.path.endsWith('/run') || request.path.includes('/device/')).length, 0);
});

test('ISPStudio choice requires a live engine check and is explicitly carried in the created task', async () => {
  const h = setup({ experiment: { ...experiment(), samples: [sample] }, capabilities: { ...capability, atomicOperations: calibrationOperations }, calibrationEngines: [{ id: 'numpy', available: true }, { id: 'ispstudio', available: true, sourceSha256: 'a'.repeat(64) }] }); await settle(); await h.step(2);
  await byText(h.workspace, '读取标定任务与测量资产').fire('click');
  assert.match(content(h.workspace), /ISPStudio 已就绪/);
  const panel = h.workspace.querySelectorAll('section').find(node => node.id === 'calibrationTools')!;
  const selects = panel.querySelectorAll('select'); const engine = selects.find(node => node.children.some(child => child.value === 'ispstudio'))!;
  engine.value = 'ispstudio'; await engine.fire('change'); assert.match(content(h.workspace), /至少 18 个彩色训练块/);
  const input = { inputs: [{ sampleId: sample.id, capture: { target: 'lens_covered_dark', source: 'recorded-camera-artifact', preprocessing: 'sensor_raw_unprocessed', sensorMode: 'raw10', exposureUs: 1000, analogGain: 1, lightBlocked: true } }] };
  const file = panel.querySelectorAll('input').find(node => node.type === 'file')!;
  file.files = [fileJson(input)];
  await byText(h.workspace, '创建离线标定任务').parent!.fire('submit'); await settle();
  const request = h.requests.find(row => row.path.endsWith('/calibration/tasks') && row.options.method === 'POST')!;
  assert.equal(JSON.parse(String(request.options.body)).engine, 'ispstudio');
  assert.equal(h.requests.some(row => row.path.includes('/device/')), false);
});

test('calibration draft survives navigation and failed engine checks without changing the selected engine or losing its file', async () => {
  const options = { experiment: { ...experiment(), samples: [sample] }, capabilities: { ...capability, atomicOperations: calibrationOperations }, failedCalibrationEngines: false, calibrationEngines: [{ id: 'numpy', available: true }, { id: 'ispstudio', available: true, sourceSha256: 'a'.repeat(64) }] };
  const h = setup(options); await settle(); await h.step(2);
  await byText(h.workspace, '读取标定任务与测量资产').fire('click');
  let panel = h.workspace.querySelectorAll('section').find(node => node.id === 'calibrationTools')!;
  const operation = fieldControl(panel, '标定类型'); operation.value = 'lsc'; await operation.fire('change');
  const engine = fieldControl(panel, '计算引擎'); engine.value = 'ispstudio'; await engine.fire('change');
  const input = { inputs: [{ sampleId: sample.id, capture: { target: 'uniform_flat', source: 'synthetic-fixture' } }] };
  const file = panel.querySelectorAll('input').find(node => node.type === 'file')!; file.files = [fileJson(input)]; await file.fire('change');
  await h.step(1); await h.step(2);
  options.failedCalibrationEngines = true; await byText(h.workspace, '读取标定任务与测量资产').fire('click');
  panel = h.workspace.querySelectorAll('section').find(node => node.id === 'calibrationTools')!;
  assert.equal(fieldControl(panel, '标定类型').value, 'lsc');
  assert.equal(fieldControl(panel, '计算引擎').value, 'ispstudio');
  assert.match(content(panel), /计算引擎检查失败.*fixture_engine_service_unavailable.*不会替换已选引擎/);
  assert.ok(content(panel).includes('已选择：' + file.files[0].name));
  assert.equal(byText(panel, '创建离线标定任务').disabled, true);
  await byText(panel, '创建离线标定任务').parent!.fire('submit');
  assert.equal(h.requests.filter(row => row.options.method === 'POST').length, 0);
  options.failedCalibrationEngines = false; await byText(h.workspace, '读取标定任务与测量资产').fire('click');
  await byText(h.workspace, '创建离线标定任务').parent!.fire('submit'); await settle();
  const request = h.requests.find(row => row.path.endsWith('/calibration/tasks') && row.options.method === 'POST')!;
  assert.deepEqual(JSON.parse(String(request.options.body)), { operation: 'lsc', engine: 'ispstudio', ...input });
  assert.equal(h.requests.some(row => row.path.includes('/device/')), false);
});

test('completed CPU calibration remains unverified and an actual calculation failure is persisted in the task list', async () => {
  const completed = { id: 'task-1', operation: 'lsc', status: 'completed', inputs: [{ artifactId: 'saved-raw' }], hardwareVerification: 'unverified', qualityVerification: 'unverified' };
  const h = setup({ experiment: experiment(), capabilities: { ...capability, atomicOperations: calibrationOperations }, calibrationTasks: [completed], failedCalibrationRun: true }); await settle(); await h.step(2);
  await byText(h.workspace, '读取标定任务与测量资产').fire('click'); await settle();
  assert.match(content(h.workspace), /已计算 · 未上板 \/ 未验收/); assert.equal(byText(h.workspace, '应用标定并核对 SDK 回读').disabled, true);
  await byText(h.workspace, '执行离线计算').fire('click'); await settle();
  assert.match(content(h.workspace), /计算失败.*vision_calibration_dark_capture_required/);
  assert.match(content(h.feedback), /vision_calibration_dark_capture_required/);
  assert.equal(byText(h.workspace, '下载标定结果 JSON').disabled, true);
});
test('missing per-operation board binding disables application while keeping computation and explicit re-probe usable', async () => {
  const completed={id:'task-1',operation:'blc',status:'completed',inputs:[],hardwareVerification:'unverified',qualityVerification:'unverified'};
  const native={...cameraProfile,operations:[...cameraProfile.operations,'calibration_apply','tuning_get']};
  const readiness={recovery:{status:'not_recorded'},stages:[],aiDebug:{canStart:true},calibrationMapping:{blc:{status:'unavailable',reason:'saved_sdk_binding_missing',probeRunId:'probe-1'}}};
  const options={experiment:{...cameraExperiment(),baseline},capabilities:{...cameraCapabilities,deviceAdapters:[native],atomicOperations:calibrationOperations},calibrationTasks:[completed],readiness};
  const h=setup(options);await settle();await h.step(2);await byText(h.workspace,'读取标定任务与测量资产').fire('click');await settle();
  assert.match(content(h.workspace),/最近设备探测未配置 BLC 绑定.*离线计算仍可继续/);
  assert.equal(byText(h.workspace,'应用标定并核对 SDK 回读').disabled,true);
  assert.equal(byText(h.workspace,'执行离线计算').disabled,false);
  assert.equal(h.requests.filter(request=>request.path.includes('/device/')).length,0);
  options.readiness.calibrationMapping.blc={status:'declared',reason:'saved_sdk_binding_declared_qualification_unverified',probeRunId:'probe-2'};
  await byText(h.workspace,'探测板端标定映射').fire('click');await settle();
  assert.equal(h.requests.filter(request=>request.path.endsWith('/device/probe')).length,1);
  assert.equal(h.requests.filter(request=>request.path.endsWith('/device/calibration_apply')).length,0);
  assert.equal(byText(h.workspace,'应用标定并核对 SDK 回读').disabled,false);
  assert.match(content(h.workspace),/最近设备探测已声明 BLC 绑定.*画质仍待验证/);
});

test('calibration storage failure is unknown instead of an empty successful task list', async () => {
  const h = setup({ experiment: experiment(), capabilities: { ...capability, atomicOperations: calibrationOperations }, failedCalibrationList: true }); await settle(); await h.step(2);
  await byText(h.workspace, '读取标定任务与测量资产').fire('click'); await settle();
  assert.match(content(h.workspace), /标定记录读取失败.*calibration_store_unavailable.*任务状态尚未确认/);
  assert.match(content(h.workspace), /不能视为没有失败或已有标定结果/);
});
test('calibration input profile errors explain source conditions and no SDK write without retrying a device',async()=>{
  const h=setup({experiment:experiment(),capabilities:{...capability,atomicOperations:calibrationOperations},calibrationTasks:[{id:'task-1',operation:'blc',status:'failed',error:'vision_calibration_input_profile_mismatch',inputs:[]}]});
  await settle();await h.step(2);await byText(h.workspace,'读取标定任务与测量资产').fire('click');await settle();
  assert.match(content(h.workspace),/标定输入信息与原任务或设备条件不符.*尚未写入设备.*位深和工作模式/);
  assert.equal(h.requests.filter(request=>request.path.includes('/device/')).length,0);
  const missing=setup({experiment:experiment(),capabilities:{...capability,atomicOperations:calibrationOperations},calibrationTasks:[{id:'task-2',operation:'blc',status:'failed',error:'vision_calibration_input_binding_required',inputs:[]}]});
  await settle();await missing.step(2);await byText(missing.workspace,'读取标定任务与测量资产').fire('click');await settle();
  assert.match(content(missing.workspace),/输入绑定尚未正确配置.*设备侧补齐匹配的输入条件/);
  assert.doesNotMatch(content(missing.workspace),/用当前计算器生成匹配结果/);
  assert.equal(missing.requests.filter(request=>request.path.includes('/device/')).length,0);
  const mesh=setup({experiment:experiment(),capabilities:{...capability,atomicOperations:calibrationOperations},calibrationTasks:[{id:'task-3',operation:'lsc',status:'failed',error:'vision_calibration_lsc_geometry_snapshot_mismatch',inputs:[]}]});
  await settle();await mesh.step(2);await byText(mesh.workspace,'读取标定任务与测量资产').fire('click');await settle();
  assert.match(content(mesh.workspace),/镜头阴影校正网格.*当前 SDK 尺寸或源算法定义不匹配.*尚未写入设备.*再重新探测/);
  assert.equal(mesh.requests.filter(request=>request.path.includes('/device/')).length,0);
  const domain=setup({experiment:experiment(),capabilities:{...capability,atomicOperations:calibrationOperations},calibrationTasks:[{id:'task-4',operation:'lsc',status:'failed',error:'vision_calibration_lsc_input_offset_mismatch',inputs:[]}]});
  await settle();await domain.step(2);await byText(domain.workspace,'读取标定任务与测量资产').fire('click');await settle();
  assert.match(content(domain.workspace),/黑电平与设备绑定的计算域不符.*尚未写入设备.*再重新计算/);
  assert.equal(domain.requests.filter(request=>request.path.includes('/device/')).length,0);
});

test('optional package failures and malformed external download paths never block a camera experiment', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: debugCapabilities, failedPluginPackages: true }); await settle();
  assert.match(content(h.ids.get('pluginPackageLinks')!), /可选插件包暂不可用/); assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, false);
  const bad = setup({ experiment: experiment(), pluginPackages: [{ kind: 'studio', name: 'bad', version: 'fake', bytes: 10, sha256: 'a'.repeat(64), downloadPath: 'https://external.test/file.zip' }] }); await settle();
  assert.match(content(bad.ids.get('pluginPackageLinks')!), /暂无经过核对的可下载插件包/);
  assert.equal(all(bad.ids.get('pluginPackageLinks')!).filter(node => node.tagName === 'button').length, 0);
});

test('package download uses authenticated fixed paths and verifies the real archive against the displayed version', async () => {
  const bytes = Buffer.from('synthetic-package-fixture'); const hash = createHash('sha256').update(bytes).digest('hex');
  const h = setup({ experiment: experiment(), token: 'token-fixture', pluginPackages: [{ kind: 'studio', name: 'RDK Camera Workshop', version: '1.0.0-fixture', bytes: bytes.length, sha256: hash, downloadPath: '/api/ops/observability/vision-workshop/plugin-packages/studio/download', requirements: ['Compatible local Studio host'] }], packageBlob: new Blob([bytes]) }); await settle();
  assert.match(content(h.ids.get('pluginPackageLinks')!), /1.0.0-fixture.*多账号云端桥接当前不可用.*不会升级旧客户端/);
  await byText(h.ids.get('pluginPackageLinks')!, '下载 Studio 插件包').fire('click'); for (let i = 0; i < 8; i++) await settle();
  const request = h.requests.find(request => request.path.endsWith('/plugin-packages/studio/download'))!; assert.ok(request); assert.equal(request.options.headers['x-admin-token'], 'token-fixture');
  assert.match(content(h.feedback), /插件包哈希已核对并下载/);
});

test('frame statistics render a bounded code-value histogram beside the numeric summary', async () => {
  const h = setup({ experiment: { ...cameraExperiment(), cameraFrames: [{ id: 'frame-1', filename: 'frame.png', width: 2, height: 1, mimeType: 'image/png' }] }, capabilities: cameraCapabilities });
  await settle(); await h.step(0);
  await byText(h.workspace, '读取画面统计').fire('click'); await settle();
  const svg = all(h.workspace).find(node => node.tagName === 'svg');
  assert.ok(svg, 'histogram svg missing');
  assert.equal(svg!.attributes['aria-label'], '采样码值分布直方图');
  assert.equal(svg!.children.filter(node => node.tagName === 'rect').length, 32);
  assert.equal(svg!.children.filter(node => node.tagName === 'polyline').length, 3);
  assert.match(content(h.workspace), /不构成画质评分/);
  assert.ok(h.requests.some(request => request.path.endsWith('/frames/frame-1/analysis')), 'analysis request missing');
});

test('camera frames can be evaluated against the target chart with bounded summaries and explicit limitations', async () => {
  const h = setup({ experiment: { ...cameraExperiment(), cameraFrames: [{ id: 'frame-1', filename: 'frame.png', width: 2, height: 1, mimeType: 'image/png' }] }, capabilities: cameraCapabilities });
  await settle(); await h.step(0);
  await byText(h.workspace, '按测试卡评估').fire('click'); await settle();
  assert.match(content(h.workspace), /目标卡客观评估/);
  assert.match(content(h.workspace), /色块平均 ΔE76/);
  assert.match(content(h.workspace), /1\.76/);
  assert.match(content(h.workspace), /逐色块明细（2 块 · 采样 46080 像素）/);
  assert.match(content(h.workspace), /不构成画质总分/);
  const request = h.requests.find(request => request.path.endsWith('/frames/frame-1/target-analysis'))!;
  assert.ok(request, 'target-analysis request missing');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.body, undefined, 'frame identity lives in the path, not the body');
});

test('candidate generation can pass a target chart frame for server-side objective scoring', async () => {
  const h = setup({ experiment: { ...cameraExperiment(), baseline, cameraFrames: [{ id: 'chart-frame', filename: 'chart.png', width: 2, height: 1, mimeType: 'image/png', tuningHash: baseline.hash }] }, capabilities: cameraCapabilities });
  await settle(); await h.step(2);
  const chartSelect = fieldControl(h.workspace, '目标卡评估帧（可选）');
  chartSelect.value = 'chart-frame';
  await byText(h.workspace, '生成 AI 参数候选').fire('click'); await settle();
  const request = h.requests.find(request => request.path.endsWith('/candidates'))!;
  assert.ok(request, 'candidates request missing');
  const body = JSON.parse(String(request.options.body));
  assert.equal(body.targetAnalysisFrameId, 'chart-frame');
  assert.match(content(h.workspace), /逐色块 ΔE/);
});

test('target trend draws the server-computed deltaE series over selected chart frames', async () => {
  const trendSeries = [ { frameId: 'frame-1', scene: '目标卡基线档', capturedAt: '2026-10-22T09:00:00Z', meanDeltaE: 6.4, maxDeltaE: 8, grayMaxLumaDelta: 1.2, whiteBalanceOffset: { aStar: 0, bStar: 0 }, sampledPixels: 64896 }, { frameId: 'frame-2', scene: '目标卡调参后', capturedAt: '2026-10-22T09:10:00Z', meanDeltaE: 2.1, maxDeltaE: 3, grayMaxLumaDelta: 0.4, whiteBalanceOffset: { aStar: 0, bStar: 0 }, sampledPixels: 64896 } ];
  const h = setup({ experiment: { ...cameraExperiment(), cameraFrames: [{ id: 'frame-1', filename: 'a.png', width: 2, height: 1, mimeType: 'image/png', capturedAt: '2026-10-22T09:00:00Z' }, { id: 'frame-2', filename: 'b.png', width: 2, height: 1, mimeType: 'image/png', capturedAt: '2026-10-22T09:10:00Z' }] }, capabilities: cameraCapabilities });
  await settle(); await h.step(0);
  const boxes = all(h.workspace).filter(node => node.tagName === 'input' && node.type === 'checkbox');
  assert.equal(boxes.length, 2, 'checkbox per png frame');
  boxes.forEach(box => { box.checked = true; box.fire('change'); });
  await byText(h.workspace, '绘制 ΔE 趋势').fire('click'); await settle();
  const svg = all(h.workspace).find(node => node.tagName === 'svg' && node.attributes['aria-label'] === '目标卡 ΔE 趋势');
  assert.ok(svg, 'trend svg missing');
  assert.equal(svg!.children.filter(node => node.tagName === 'circle').length, 2);
  assert.ok(h.requests.some(request => request.path.endsWith('/target-trend') && request.options.method === 'POST'), 'trend request missing');
  assert.match(content(h.workspace), /数值下降仅表示这些采样色块更接近参考值/);
  assert.match(content(h.workspace), /须核对真实测试卡、照明和图像参数版本/);
  assert.match(content(h.workspace), /不能据此判定整体画质通过/);
  assert.doesNotMatch(content(h.workspace), /下降 = 调参有效/);
  assert.match(content(h.workspace), /末帧 2\.10/);
});

test('delivery view carries the target chart trend as objective evidence', async () => {
  const h = setup({ experiment: { ...cameraExperiment(), baseline, cameraFrames: [{ id: 'frame-1', filename: 'a.png', width: 2, height: 1, mimeType: 'image/png', capturedAt: '2026-10-22T09:00:00Z' }, { id: 'frame-2', filename: 'b.png', width: 2, height: 1, mimeType: 'image/png', capturedAt: '2026-10-22T09:10:00Z' }] }, capabilities: cameraCapabilities });
  await settle(); await h.step(3);
  assert.match(content(h.workspace), /目标卡 ΔE 趋势/);
  const trend = all(h.workspace).find(node => node.className === 'target-fig'); assert.ok(trend);
  const boxes = all(trend).filter(node => node.tagName === 'input' && node.type === 'checkbox');
  assert.equal(boxes.length, 2, 'checkbox per png frame in delivery');
  boxes.forEach(box => { box.checked = true; });
  await byText(h.workspace, '绘制 ΔE 趋势').fire('click'); await settle();
  assert.ok(all(h.workspace).find(node => node.tagName === 'svg' && node.attributes['aria-label'] === '目标卡 ΔE 趋势'), 'delivery trend svg missing');
  assert.ok(h.requests.some(request => request.path.endsWith('/target-trend')), 'trend request missing in delivery');
});

const deliveryFixture = (overrides: Record<string, unknown> = {}) => ({
  contract: 'rdk.vision-workshop.delivery.v1', experimentId: 'experiment-1', workshopReady: false,
  blockers: ['acceptance_criteria_failed', 'acceptance_measurements_missing'],
  targets: [{ id: 'vendor-1', label: '实采厂商文件', source: 'vendor-library', hash: 'a'.repeat(64) }, { id: 'ai-1', label: '另一参数版本', source: 'ai-run', hash: 'b'.repeat(64) }], selectedTargetId: 'vendor-1', vendorArtifacts: [],
  acceptancePlan: { scene: '实际天花板', lighting: '固定照明', criteria: [{ id: 'card', label: '测试卡实际就位' }, { id: 'goal', label: '画质目标与实测值' }] },
  quality: { status: 'recorded_fail', failedCriteria: ['card'], missingCriteria: ['goal'] },
  tuning: { independentDeployment: 'fresh_session_reload_recorded' }, restoration: { status: 'original_restoration_recorded' }, ...overrides,
});

test('delivery UI distinguishes successful SDK reload and restoration from failed or absent IQ evidence', async () => {
  const h = setup({ experiment: experiment(), delivery: deliveryFixture() }); await settle(); await h.step(3);
  assert.match(content(h.workspace), /尚未满足交付条件.*未通过：测试卡实际就位.*尚缺结果：画质目标与实测值/);
  assert.match(content(h.workspace), /新 SDK 会话独立重载已记录.*完整恢复与新帧已记录/);
  assert.match(content(h.workspace), /独立画质认证.*未验证/);
  assert.equal(byText(h.workspace, '下载实验记录（未验收）').disabled, false);
  assert.ok(!all(h.workspace).some(node => node.textContent === '下载调优交付包'));
  assert.equal(h.requests.filter(request => request.options.method === 'POST' || request.path.includes('/device/')).length, 0);
});

test('missing or cross-experiment delivery reports remain unknown and never prevent evidence export', async () => {
  for (const options of [{ failedDelivery: true }, { delivery: deliveryFixture({ experimentId: 'another-experiment', workshopReady: true, blockers: [] }) }, { delivery: deliveryFixture({ blockers: undefined, workshopReady: true }) }]) {
    const h = setup({ experiment: experiment(), ...options }); await settle(); await h.step(3);
    assert.match(content(h.workspace), /交付状态未确认/);
    assert.doesNotMatch(content(h.workspace), /本项目的验收与重载记录齐备/);
    assert.equal(byText(h.workspace, '下载实验记录（未验收）').disabled, false);
  }
});

test('recorded project readiness never claims independently authenticated image quality', async () => {
  const h = setup({ experiment: experiment(), delivery: deliveryFixture({ workshopReady: true, blockers: [], quality: { status: 'recorded_pass', failedCriteria: [], missingCriteria: [] } }) }); await settle(); await h.step(3);
  assert.match(content(h.workspace), /本项目的验收与重载记录齐备.*测量真实性和独立画质认证仍未验证/);
  assert.equal(byText(h.workspace, '下载调优交付包').disabled, false);
  const inconsistent = setup({ experiment: experiment(), delivery: deliveryFixture({ workshopReady: true }) }); await settle(); await inconsistent.step(3);
  assert.equal(byText(inconsistent.workspace, '下载实验记录（未验收）').disabled, false);
});

test('delivery version selection is explicit metadata only, clears old acceptance presentation and preserves auth', async () => {
  const h = setup({ experiment: experiment(), token: 'fixture-delivery-actor', delivery: deliveryFixture(), deliveryAfterSelection: deliveryFixture({ selectedTargetId: 'ai-1', blockers: ['current_acceptance_record_required'], quality: { status: 'pending', failedCriteria: [], missingCriteria: [] }, tuning: { independentDeployment: 'unverified' } }) });
  await settle(); await h.step(3);
  const target = fieldControl(h.workspace, '验收绑定的参数版本');
  assert.equal(byText(h.workspace, '保存验收绑定版本').disabled, true);
  target.value = 'invented-target'; await target.fire('change'); await byText(h.workspace, '保存验收绑定版本').fire('click');
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  target.value = 'ai-1'; await target.fire('change'); await byText(h.workspace, '保存验收绑定版本').fire('click'); await settle();
  const posts = h.requests.filter(request => request.options.method === 'POST'); assert.equal(posts.length, 1);
  assert.equal(posts[0].path, '/dobs/api/ops/observability/vision-workshop/experiments/experiment-1/delivery-target');
  assert.deepEqual(JSON.parse(String(posts[0].options.body)), { targetId: 'ai-1' });
  assert.equal(posts[0].options.headers['x-admin-token'], 'fixture-delivery-actor'); assert.equal(posts[0].options.headers['X-RDK-Ops-Action'], 'observability');
  assert.match(content(h.workspace), /当前参数版本缺少匹配的验收记录.*等待验收记录/);
  assert.doesNotMatch(content(h.workspace), /未通过：测试卡实际就位/);
  assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 0);
});

test('vendor JSON download verifies actual archived bytes and uses the bound experiment path', async () => {
  const blob = new Blob(['{"actual":"qualified-vendor-fixture"}'], { type: 'application/json' }); const hash = createHash('sha256').update(Buffer.from(await blob.arrayBuffer())).digest('hex');
  for (const mismatch of [false, true]) {
    const h = setup({ experiment: experiment(), token: 'fixture-download-actor', packageBlob: blob, delivery: deliveryFixture({ vendorArtifacts: [{ id: 'artifact-1', hash: mismatch ? '0'.repeat(64) : hash, byteLength: blob.size }], tuning: { artifactId: 'artifact-1', candidateSha256: mismatch ? '0'.repeat(64) : hash, independentDeployment: 'fresh_session_reload_recorded' } }) }); await settle(); await h.step(3);
    await byText(h.workspace, '下载厂商 tuning JSON').fire('click'); for (let i = 0; i < 8; i++) await settle();
    assert.match(content(h.feedback), mismatch ? /厂商 tuning 字节或哈希与归档版本不符，未下载/ : /厂商 tuning 文件哈希已核对/);
    const download = h.requests.find(request => request.path.endsWith('/vendor-artifacts/artifact-1/download'))!; assert.ok(download);
    assert.match(download.path, /^\/dobs\/api\/ops\/observability\/vision-workshop\/experiments\/experiment-1\//); assert.equal(download.options.headers['x-admin-token'], 'fixture-download-actor');
    assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  }
});

test('delayed experiment metadata cannot relabel old actions or overwrite a newer selection', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const first = { ...experiment(), title: '第一实验' }; const second = { ...experiment(), id: 'experiment-2', title: '第二实验' };
  const h = setup({ experiments: [first, second], deliveryDeferred: id => id === second.id ? gate : Promise.resolve() }); await settle(); await h.step(3);
  const choose = (title: string) => { const item = all(h.ids.get('experimentList')!).find(node => node.tagName === 'button' && content(node).includes(title)); assert.ok(item); return item.fire('click'); };
  await choose(second.title); await settle();
  await byText(h.workspace, '下载实验记录（未验收）').fire('click');
  assert.ok(h.requests.some(request => request.path.endsWith('/experiments/experiment-1/bundle')));
  assert.ok(!h.requests.some(request => request.path.endsWith('/experiments/experiment-2/bundle')));
  await choose(first.title); await settle(); release(); await settle(); await settle();
  assert.match(content(h.workspace), /第一实验/); assert.doesNotMatch(content(h.workspace), /第二实验/);
  assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 0);
});

const acceptancePlanId = '11111111-1111-4111-8111-111111111111';
const acceptanceFrameId = '33333333-3333-4333-8333-333333333333';
const acceptancePlan = { id: acceptancePlanId, scene: '软件验收场景', lighting: 'fixture 固定条件', criteria: [
  { id: 'card', label: '真实参考材料', kind: 'visual', required: true },
  { id: 'metric', label: '软件数值项', kind: 'measurement', required: true, unit: 'fixture units', operator: 'lte', maximum: 1, method: 'explicit synthetic software input, not an IQ measurement' },
] };
const acceptanceDelivery = (overrides: Record<string, unknown> = {}) => deliveryFixture({ acceptancePlan, acceptancePlans: [acceptancePlan], acceptanceRecords: [], ...overrides });
const acceptanceExperiment = () => ({ ...experiment(), cameraFrames: [{ id: acceptanceFrameId, filename: 'actual.png', scene: acceptancePlan.scene, tuningHash: 'a'.repeat(64), hash: 'c'.repeat(64), mimeType: 'image/png', createdAt: '2026-10-29T08:00:00Z' }] });
function formOf(root: Node, label: string) { let node = byText(root, label); while (node.tagName !== 'form' && node.parent) node = node.parent; assert.equal(node.tagName, 'form'); return node; }
function fieldset(root: Node, legend: string) { const node = all(root).find(node => node.tagName === 'fieldset' && node.children[0]?.textContent === legend); assert.ok(node, 'fieldset missing: ' + legend); return node; }
async function fill(control: Node, value: string) { control.value = value; await control.fire('input'); }
async function choose(control: Node, value: string) { control.value = value; await control.fire('change'); }
async function chooseAcceptanceImage(form: Node) { const images = fieldset(form, '选择本次验收的真实图像（1–8 张）'); const check = all(images).find(node => node.type === 'checkbox'); assert.ok(check); check.checked = true; await check.fire('change'); }

test('acceptance standard form saves explicit scene, threshold and method; blank limits never become zero', async () => {
  const h = setup({ experiment: experiment(), delivery: deliveryFixture({ acceptancePlan: null }) }); await settle(); await h.step(3);
  let form = formOf(h.workspace, '保存新验收标准'); const row = fieldset(form, '验收项目 1');
  await fill(fieldControl(form, '验收场景'), 'fixture场景'); await fill(fieldControl(form, '实际照明与固定条件'), 'fixture照明');
  await fill(fieldControl(row, '项目名称'), '零阈值软件校验'); await choose(fieldControl(row, '记录方式'), 'measurement');
  await fill(fieldControl(row, '测量单位'), 'fixture units'); await fill(fieldControl(row, '判定或测量方法'), 'only software validation'); await choose(fieldControl(row, '阈值关系'), 'lte');
  await form.fire('submit'); await settle(); assert.match(content(h.feedback), /空白不能作为 0/); assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  await fill(fieldControl(row, '最高值'), '0'); await form.fire('submit'); await settle();
  const posts = h.requests.filter(request => request.path.endsWith('/acceptance-plan') && request.options.method === 'POST'); assert.equal(posts.length, 1);
  const body = JSON.parse(String(posts[0].options.body)); assert.deepEqual(body, { scene: 'fixture场景', lighting: 'fixture照明', criteria: [{ id: 'criterion_1', label: '零阈值软件校验', kind: 'measurement', required: true, method: 'only software validation', unit: 'fixture units', operator: 'lte', maximum: 0 }] });
  assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 0);
  assert.match(content(h.workspace), /等待验收记录/); assert.equal(byText(h.workspace, '下载实验记录（未验收）').disabled, false);
});

test('acceptance standard copying preserves actual zero bounds and observation methods without inheriting acceptance', async () => {
  const plan = { ...acceptancePlan, criteria: [{ ...acceptancePlan.criteria[0], method: '人工核对实际材料' }, { ...acceptancePlan.criteria[1], operator: 'between', minimum: 0, maximum: 1 }] };
  const h = setup({ experiment: experiment(), delivery: acceptanceDelivery({ acceptancePlan: plan }) }); await settle(); await h.step(3);
  await byText(h.workspace, '使用当前标准重新编辑').fire('click');
  const form = formOf(h.workspace, '保存新验收标准'); assert.equal(fieldControl(fieldset(form, '验收项目 2'), '最低值').value, '0');
  await form.fire('submit'); await settle(); const body = JSON.parse(String(h.requests.find(request => request.path.endsWith('/acceptance-plan'))!.options.body));
  assert.equal(body.criteria[0].method, '人工核对实际材料'); assert.equal(body.criteria[1].minimum, 0); assert.equal(body.criteria[1].maximum, 1); assert.match(content(h.workspace), /当前参数版本缺少匹配的验收记录/);
});

test('acceptance form requires a required criterion and finite ordered numerical limits', async () => {
  const h = setup({ experiment: experiment(), delivery: acceptanceDelivery() }); await settle(); await h.step(3); await byText(h.workspace, '使用当前标准重新编辑').fire('click');
  const form = formOf(h.workspace, '保存新验收标准'); const first = fieldset(form, '验收项目 1'); const second = fieldset(form, '验收项目 2');
  for (const row of [first, second]) { const required = fieldControl(row, '必验项目'); required.checked = false; await required.fire('change'); }
  await form.fire('submit'); assert.match(content(h.feedback), /至少需要一个必验项目/);
  const required = fieldControl(first, '必验项目'); required.checked = true; await required.fire('change');
  await choose(fieldControl(second, '阈值关系'), 'between'); await fill(fieldControl(second, '最低值'), '2'); await fill(fieldControl(second, '最高值'), '1');
  await form.fire('submit'); assert.match(content(h.feedback), /最低值不能高于最高值/);
  await fill(fieldControl(second, '最低值'), 'Infinity'); await form.fire('submit'); assert.match(content(h.feedback), /有限数值/);
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});

test('partial failed visual acceptance leaves numerical observations absent rather than fabricating zero or pass', async () => {
  const h = setup({ experiment: acceptanceExperiment(), delivery: acceptanceDelivery(), deliveryAfterRecord: { quality: { status: 'recorded_fail', failedCriteria: ['card'], missingCriteria: ['metric'] }, blockers: ['acceptance_criteria_failed', 'acceptance_measurements_missing'], workshopReady: false } }); await settle(); await h.step(3);
  const form = formOf(h.workspace, '保存实际验收记录'); await chooseAcceptanceImage(form); const visual = fieldset(form, '真实参考材料 · 必验');
  await choose(fieldControl(visual, '观察结论'), 'fail'); await fill(fieldControl(visual, '本项观察或测量依据'), 'fixture: reference material unavailable'); await form.fire('submit'); await settle();
  const request = h.requests.find(request => request.path.endsWith('/acceptance-records'))!; assert.ok(request); const body = JSON.parse(String(request.options.body));
  assert.deepEqual(body, { planId: acceptancePlanId, candidateId: 'vendor-1', imageIds: [acceptanceFrameId], observations: [{ criterionId: 'card', verdict: 'fail', notes: 'fixture: reference material unavailable' }] });
  assert.match(content(h.workspace), /未通过：真实参考材料.*尚缺结果：软件数值项/); assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 0);
});

test('actual numeric zero is preserved only with an explicit report and never receives a client-authored verdict', async () => {
  const h = setup({ experiment: acceptanceExperiment(), delivery: acceptanceDelivery() }); await settle(); await h.step(3);
  const form = formOf(h.workspace, '保存实际验收记录'); await chooseAcceptanceImage(form); const measurement = fieldset(form, '软件数值项 · 必验');
  await fill(fieldControl(measurement, '实际测量值（fixture units）'), '0'); await form.fire('submit'); assert.match(content(h.feedback), /必须提供实际测量报告/); assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  await fill(fieldControl(form, '完整测量报告（有数值结果时必填）'), 'explicit synthetic software input, not a real image measurement'); await form.fire('submit'); await settle();
  const body = JSON.parse(String(h.requests.find(request => request.path.endsWith('/acceptance-records'))!.options.body)); assert.deepEqual(body.observations, [{ criterionId: 'metric', value: 0 }]); assert.equal(typeof body.report, 'string'); assert.ok(!('verdict' in body.observations[0]));
});

test('blank acceptance and unsupported claims do not create a record; visual pass requires observed reasons', async () => {
  const h = setup({ experiment: acceptanceExperiment(), delivery: acceptanceDelivery() }); await settle(); await h.step(3); const form = formOf(h.workspace, '保存实际验收记录');
  await form.fire('submit'); assert.match(content(h.feedback), /请选择 1–8 张/); await chooseAcceptanceImage(form); await form.fire('submit'); assert.match(content(h.feedback), /至少填写一项实际观察结论或测量值/);
  const visual = fieldset(form, '真实参考材料 · 必验'); await choose(fieldControl(visual, '观察结论'), 'pass'); await form.fire('submit'); assert.match(content(h.feedback), /需要实际观察结论与依据/);
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});

test('acceptance evidence lists only actual matching scene and tuning and disables saving without any match', async () => {
  const frame = acceptanceExperiment().cameraFrames[0];
  const h = setup({ experiment: { ...experiment(), cameraFrames: [{ ...frame, scene: 'other' }, { ...frame, id: '44444444-4444-4444-8444-444444444444', tuningHash: 'f'.repeat(64) }] }, delivery: acceptanceDelivery() }); await settle(); await h.step(3);
  assert.equal(byText(h.workspace, '保存实际验收记录').disabled, true); assert.match(content(h.workspace), /当前参数版本和验收场景没有匹配图像/); assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});

test('acceptance write failure keeps the entered evidence without automatically replaying the metadata write', async () => {
  const h = setup({ experiment: acceptanceExperiment(), delivery: acceptanceDelivery(), failedAcceptance: 'record' }); await settle(); await h.step(3);
  const form = formOf(h.workspace, '保存实际验收记录'); await chooseAcceptanceImage(form); const visual = fieldset(form, '真实参考材料 · 必验'); await choose(fieldControl(visual, '观察结论'), 'fail'); await fill(fieldControl(visual, '本项观察或测量依据'), 'actual fixture failure evidence'); await form.fire('submit'); await settle();
  assert.equal(h.requests.filter(request => request.path.endsWith('/acceptance-records')).length, 1); assert.match(content(h.feedback), /fixture_acceptance_store_unavailable/);
  const retained = fieldset(formOf(h.workspace, '保存实际验收记录'), '真实参考材料 · 必验'); assert.equal(fieldControl(retained, '观察结论').value, 'fail'); assert.equal(fieldControl(retained, '本项观察或测量依据').value, 'actual fixture failure evidence');
});

test('an old acceptance form cannot submit into a newer standard version', async () => {
  const report = acceptanceDelivery(); const h = setup({ experiment: acceptanceExperiment(), delivery: report }); await settle(); await h.step(3); const oldForm = formOf(h.workspace, '保存实际验收记录'); await chooseAcceptanceImage(oldForm);
  const visual = fieldset(oldForm, '真实参考材料 · 必验'); await choose(fieldControl(visual, '观察结论'), 'fail'); await fill(fieldControl(visual, '本项观察或测量依据'), 'old-version evidence');
  const newerPlan = { ...acceptancePlan, id: '55555555-5555-4555-8555-555555555555' }; report.acceptancePlan = newerPlan; await byText(h.workspace, '刷新实验').fire('click'); await settle(); await oldForm.fire('submit');
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  assert.equal(fieldControl(fieldset(formOf(h.workspace, '保存实际验收记录'), '真实参考材料 · 必验'), '观察结论').value, '');
});

test('archived capture scene is an explicit human input rather than an inferred acceptance condition', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities }); await settle(); await h.step(0);
  await fill(fieldControl(h.workspace, '归档画面的实际场景（可选）'), '  实际固定场景  '); await byText(h.workspace, '保存当前画面').fire('click'); await settle();
  const capture = h.requests.find(request => request.path.endsWith('/device/capture_frame'))!; assert.ok(capture); assert.deepEqual(JSON.parse(String(capture.options.body)), { scene: '实际固定场景' });
  assert.equal(h.requests.filter(request => request.path.endsWith('/acceptance-records')).length, 0);
});

test('saved acceptance can be reviewed and explicitly copied as a draft, preserving real zero and failed observations', async () => {
  const record = { id: 'record-1', planId: acceptancePlanId, candidateId: 'vendor-1', tuningHash: 'a'.repeat(64), imageIds: [acceptanceFrameId], report: 'synthetic software report, not IQ', observations: [{ criterionId: 'card', verdict: 'fail', notes: 'fixture reference unavailable' }, { criterionId: 'metric', value: 0 }] };
  const h = setup({ experiment: acceptanceExperiment(), delivery: acceptanceDelivery({ acceptanceRecords: [record], quality: { recordId: record.id, status: 'recorded_fail', failedCriteria: ['card'], missingCriteria: [] } }) }); await settle(); await h.step(3);
  const form = formOf(h.workspace, '保存实际验收记录'); assert.equal(fieldControl(fieldset(form, '软件数值项 · 必验'), '实际测量值（fixture units）').value, '');
  assert.match(content(h.workspace), /当前版本已保存的实际结果.*软件数值项：0 fixture units/);
  await byText(h.workspace, '使用当前记录继续填写').fire('click'); assert.equal(fieldControl(fieldset(form, '软件数值项 · 必验'), '实际测量值（fixture units）').value, '0');
  assert.equal(fieldControl(fieldset(form, '真实参考材料 · 必验'), '观察结论').value, 'fail'); assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  await form.fire('submit'); await settle(); const body = JSON.parse(String(h.requests.find(request => request.path.endsWith('/acceptance-records'))!.options.body)); assert.deepEqual(body.observations, record.observations); assert.equal(body.report, record.report);
  const mismatch = setup({ experiment: acceptanceExperiment(), delivery: acceptanceDelivery({ acceptanceRecords: [{ ...record, tuningHash: 'f'.repeat(64) }], quality: { recordId: record.id } }) }); await settle(); await mismatch.step(3);
  assert.ok(!all(mismatch.workspace).some(node => node.tagName === 'button' && node.textContent === '使用当前记录继续填写'));
});

test('acceptance image selection refuses a ninth reference before submitting the bounded record', async () => {
  const frame = acceptanceExperiment().cameraFrames[0]; const frames = Array.from({ length: 9 }, (_, index) => ({ ...frame, id: '33333333-3333-4333-8333-' + String(index + 1).padStart(12, '0') }));
  const h = setup({ experiment: { ...experiment(), cameraFrames: frames }, delivery: acceptanceDelivery() }); await settle(); await h.step(3); const form = formOf(h.workspace, '保存实际验收记录');
  const checks = all(fieldset(form, '选择本次验收的真实图像（1–8 张）')).filter(node => node.type === 'checkbox'); assert.equal(checks.length, 9);
  for (const check of checks) { check.checked = true; await check.fire('change'); } assert.equal(checks[8].checked, false); assert.match(content(h.feedback), /最多引用 8 张/);
  const visual = fieldset(form, '真实参考材料 · 必验'); await choose(fieldControl(visual, '观察结论'), 'fail'); await fill(fieldControl(visual, '本项观察或测量依据'), 'fixture bounded references'); await form.fire('submit'); await settle();
  const body = JSON.parse(String(h.requests.find(request => request.path.endsWith('/acceptance-records'))!.options.body)); assert.equal(body.imageIds.length, 8); assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 0);
});

test('acceptance drafts are bound to configuration hash even when a vendor target keeps its ID', async () => {
  const report = acceptanceDelivery(); const current = acceptanceExperiment(); current.cameraFrames.push({ ...current.cameraFrames[0], id: '44444444-4444-4444-8444-444444444444', tuningHash: 'f'.repeat(64) });
  const h = setup({ experiment: current, delivery: report }); await settle(); await h.step(3); const oldForm = formOf(h.workspace, '保存实际验收记录'); await chooseAcceptanceImage(oldForm);
  const visual = fieldset(oldForm, '真实参考材料 · 必验'); await choose(fieldControl(visual, '观察结论'), 'fail'); await fill(fieldControl(visual, '本项观察或测量依据'), 'old-configuration evidence');
  report.targets = report.targets.map(item => item.id === 'vendor-1' ? { ...item, hash: 'f'.repeat(64) } : item); await byText(h.workspace, '刷新实验').fire('click'); await settle();
  await oldForm.fire('submit'); assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  assert.equal(fieldControl(fieldset(formOf(h.workspace, '保存实际验收记录'), '真实参考材料 · 必验'), '观察结论').value, '');
});

test('binary downloads read bounded bytes before Blob creation and do not use the failing network Blob loader', async () => {
  const blob = new Blob(['actual fixture archive bytes'], { type: 'application/zip' }); const h = setup({ experiment: experiment(), packageBlob: blob }); await settle(); await h.step(3);
  await byText(h.workspace, '下载实验记录（未验收）').fire('click'); await settle(); assert.equal(h.binaryStats.legacyBlobCalls, 0); assert.ok(h.binaryStats.reads >= 2); assert.equal(h.createdBlobs.length, 1);
  assert.equal(await h.createdBlobs[0].text(), await blob.text()); assert.equal(h.createdBlobs[0].type, 'application/zip'); assert.match(content(h.feedback), /已准备下载/);
});

test('invalid declared binary size rejects before reading or allocating a download', async () => {
  for (const length of [String(194 * 1048576), 'NaN', '9007199254740992']) {
    const h = setup({ experiment: experiment(), binaryDeclaredLength: length }); await settle(); await h.step(3); await byText(h.workspace, '下载实验记录（未验收）').fire('click'); await settle();
    assert.match(content(h.feedback), /文件声明大小无效或超过/); assert.equal(h.binaryStats.reads, 0); assert.equal(h.binaryStats.cancels, 1); assert.equal(h.createdBlobs.length, 0);
  }
});

test('actual binary limit remains enforced when the server does not declare its size', async () => {
  const chunk = new Uint8Array(1048576); const h = setup({ experiment: experiment(), binaryDeclaredLength: null, binaryChunks: Array.from({ length: 194 }, () => chunk) }); await settle(); await h.step(3);
  await byText(h.workspace, '下载实验记录（未验收）').fire('click'); await settle(); assert.match(content(h.feedback), /文件实际大小超过/); assert.equal(h.binaryStats.cancels, 1); assert.equal(h.createdBlobs.length, 0);
});

test('empty, truncated and failed binary bodies are never announced as saved downloads', async () => {
  for (const options of [{ packageBlob: new Blob([]) }, { packageBlob: new Blob(['short']), binaryDeclaredLength: '6' }, { binaryReadFailure: true }]) {
    const h = setup({ experiment: experiment(), ...options }); await settle(); await h.step(3); await byText(h.workspace, '下载实验记录（未验收）').fire('click'); await settle();
    assert.match(content(h.feedback), /下载失败/); assert.doesNotMatch(content(h.feedback), /已准备下载/); assert.equal(h.createdBlobs.length, 0);
  }
});

test('encoded binary length is not mistaken for the decoded file byte length', async () => {
  const h = setup({ experiment: experiment(), packageBlob: new Blob(['decoded fixture']), binaryDeclaredLength: '4', binaryEncoding: 'gzip' }); await settle(); await h.step(3);
  await byText(h.workspace, '下载实验记录（未验收）').fire('click'); await settle(); assert.equal(h.createdBlobs.length, 1); assert.equal(await h.createdBlobs[0].text(), 'decoded fixture');
});

test('a completed download body cannot cross a login identity change', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const options = { experiment: experiment(), token: 'fixture-first-actor', binaryGate: gate }; const h = setup(options); await settle(); await h.step(3);
  const pending = byText(h.workspace, '下载实验记录（未验收）').fire('click'); await settle(); h.storage.set('d_obs_admin_token', 'fixture-second-actor'); release(); await pending; await settle();
  assert.match(content(h.feedback), /登录身份已切换/); assert.equal(h.createdBlobs.length, 0); assert.equal(h.requests.find(request => request.path.endsWith('/bundle'))!.options.headers['x-admin-token'], 'fixture-first-actor');
});

test('a completed experiment download cannot be saved under another selected experiment', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const first = { ...experiment(), title: '下载原实验' }; const second = { ...experiment(), id: 'experiment-2', title: '下载新实验' };
  const h = setup({ experiments: [first, second], binaryGate: gate }); await settle(); await h.step(3); const pending = byText(h.workspace, '下载实验记录（未验收）').fire('click'); await settle();
  const selectOther = all(h.ids.get('experimentList')!).find(node => node.tagName === 'button' && content(node).includes(second.title)); assert.ok(selectOther); await selectOther.fire('click'); await settle(); release(); await pending; await settle();
  assert.match(content(h.feedback), /当前实验或登录身份已切换/); assert.equal(h.createdBlobs.length, 0);
});

test('accepted criterion IDs such as constructor and toString remain plain observation keys', async () => {
  const plan = { ...acceptancePlan, criteria: [{ ...acceptancePlan.criteria[0], id: 'constructor' }, { ...acceptancePlan.criteria[1], id: 'toString' }] };
  const h = setup({ experiment: acceptanceExperiment(), delivery: acceptanceDelivery({ acceptancePlan: plan }) }); await settle(); await h.step(3); const form = formOf(h.workspace, '保存实际验收记录'); await chooseAcceptanceImage(form);
  const visual = fieldset(form, '真实参考材料 · 必验'); await choose(fieldControl(visual, '观察结论'), 'fail'); await fill(fieldControl(visual, '本项观察或测量依据'), 'fixture prototype-safe ID');
  await fill(fieldControl(fieldset(form, '软件数值项 · 必验'), '实际测量值（fixture units）'), '0'); await fill(fieldControl(form, '完整测量报告（有数值结果时必填）'), 'software fixture only'); await form.fire('submit'); await settle();
  const body = JSON.parse(String(h.requests.find(request => request.path.endsWith('/acceptance-records'))!.options.body)); assert.deepEqual(body.observations, [{ criterionId: 'constructor', verdict: 'fail', notes: 'fixture prototype-safe ID' }, { criterionId: 'toString', value: 0 }]);
});


test('a verified stop with an unsaved receipt clears live state and explains the recording failure without replay', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: cameraCapabilities, unsavedRecovery: 'preview_stop', deviceResults: { preview_start: { running: true }, preview_frame: { contentBase64: 'AA==', mimeType: 'image/png', width: 1, height: 1 }, preview_stop: { running: false } } }); await settle();
  await byText(h.workspace, '开始实时预览').fire('click'); await settle();
  await byText(h.workspace, '停止实时预览').fire('click'); await settle();
  assert.match(content(h.feedback), /设备已完成.*平台回执保存未确认/);
  assert.match(content(h.workspace), /设备已确认停止.*停止回执保存未确认/);
  assert.doesNotMatch(content(h.feedback), /预览已停止。/);
  assert.equal(h.requests.filter(request => request.path.endsWith('/device/preview_stop')).length, 1);
  assert.ok(!all(h.workspace).some(node => node.id === 'livePreview' && all(node).some(child => child.tagName === 'img')));
});


test('AI round choices respect saved capacity instead of sending a default round count that cannot fit', async()=>{
 const h=setup({experiment:cameraExperiment(),capabilities:debugCapabilities,readiness:{stages:[],recovery:{status:'not_recorded'},aiDebug:{canStart:true,maxRoundsAvailable:2}}});await settle();
 const rounds=all(h.workspace).find(n=>n.attributes['aria-label']==='AI 调试最多轮数')!;
 assert.deepEqual(rounds.children.map(n=>n.value),['1','2']);assert.equal(rounds.value,'2');
 await byText(h.workspace,'让 AI 开始调试').fire('click');await settle();
 const request=h.requests.find(r=>r.path.endsWith('/ai-debug'));assert.ok(request);assert.equal(JSON.parse(String(request.options.body)).maxRounds,2);
});

test('a full experiment offers a new bound experiment without copying acceptance or operating the camera',async()=>{
 const exp=cameraExperiment();const h=setup({experiment:exp,capabilities:debugCapabilities,readiness:{stages:[],recovery:{status:'not_recorded'},deviceHistory:{records:132,ordinaryRemaining:0,maxRoundsAvailable:0},aiDebug:{canStart:false,maxRoundsAvailable:0,reason:'vision_device_history_capacity'}}});await settle();
 assert.equal(byText(h.workspace,'让 AI 开始调试').disabled,true);
 assert.equal(byText(h.workspace,'检查设备连接').disabled,true);
 await byText(h.workspace,'新建续调实验').fire('click');await settle();
 assert.equal(h.ids.get('createModal')!.hidden,false);assert.equal(h.ids.get('adapterTarget')!.value,exp.targetId);
 assert.equal(h.ids.get('experimentTitle')!.value,exp.title+'（续调）');assert.equal(h.ids.get('experimentGoal')!.value,exp.goal);
 assert.match(content(h.ids.get('createReadiness')!),/重新探测.*重新留证/);
 assert.ok(!h.requests.some(r=>r.options.method==='POST'));
});

test('experiment creation shows remaining headroom and preserves the draft on a raced quota rejection', async () => {
  const message = '相机服务的实验数量已达上限。可继续使用已有实验；如果需要新建，请联系助教核对服务额度。';
  const h = setup({ creationCapacity: { status: 'available', globalRemaining: 14, accountRemaining: 2 }, creationFailure: message });
  await settle();
  await h.ids.get('newExperiment')!.fire('click'); await settle();
  assert.match(h.ids.get('createCapacity')!.textContent, /还可创建 2 个实验/);
  h.ids.get('experimentTitle')!.value = '保留这个名称'; h.ids.get('experimentGoal')!.value = '保留这个目标';
  await h.ids.get('createForm')!.fire('submit'); await settle();
  assert.match(h.ids.get('createError')!.textContent, /已达上限.*联系助教/);
  assert.equal(h.ids.get('createModal')!.hidden, false);
  assert.equal(h.ids.get('experimentTitle')!.value, '保留这个名称');
  assert.equal(h.ids.get('experimentGoal')!.value, '保留这个目标');
  assert.equal(h.requests.filter(r => r.options.method === 'POST').length, 1);
});

test('the current byte quota policy does not disable the SDK probe for a long-lived experiment', async () => {
 const h=setup({experiment:cameraExperiment(),capabilities:debugCapabilities,readiness:{stages:[],recovery:{status:'not_recorded'},deviceHistory:{records:145,limit:'archive-bytes'},aiDebug:{canStart:true,maxRoundsAvailable:6}}});
 await settle();
 assert.equal(byText(h.workspace,'检查设备连接').disabled,false);
});


test('transport failure gives connection guidance, preserves an uncertain outcome and never automatically retries', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: debugCapabilities, failedDevice: 'probe',
    failedDeviceCode: 'vision_device_transport_failed', failedDeviceMessage: 'Unable to complete the device operation; query device state before retrying' });
  await settle(); await byText(h.workspace, '检查设备连接').fire('click'); await settle();
  assert.match(content(h.workspace), /最近与设备服务通信失败.*板卡供电.*闪连.*检查设备连接/);
  assert.match(content(h.feedback), /通信失败不代表设备操作未执行.*不自动重放/);
  assert.doesNotMatch(content(h.feedback), /Unable to complete/);
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true);
  assert.equal(h.requests.filter(request => request.path.includes('/device/')).length, 1);
});

test('saved transport failure explains the AI gate without executing any device request', async () => {
  const h = setup({ experiment: cameraExperiment(), capabilities: debugCapabilities, readiness: {
    stages: [{ id: 'connection', status: 'failed', reason: 'vision_device_transport_failed', evidenceIds: ['failed-probe'], missingOperations: [] }],
    recovery: { status: 'not_recorded' }, aiDebug: { canStart: false, reason: 'vision_device_transport_failed' },
  } });
  await settle(); assert.match(content(h.workspace), /最近与设备服务通信失败.*检查设备连接/);
  assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true);
  assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
});


test('reloaded terminal cancel requests do not claim restoration is still in progress', async () => {
  for (const status of ['canceled', 'failed', 'interrupted']) {
    const run = { ...debugRun(status), cancelRequested: true, restorationError: 'vision_device_transport_failed' };
    const h = setup({ experiment: { ...cameraExperiment(), aiDebugRuns: [run] }, capabilities: debugCapabilities });
    await settle(); assert.doesNotMatch(content(h.workspace), /正在停止并恢复/);
    assert.equal(byText(h.workspace, '停止并恢复原始参数').disabled, true);
    assert.match(content(h.workspace), /参数恢复尚未确认/);
    assert.equal(byText(h.workspace, '让 AI 开始调试').disabled, true);
    assert.equal(h.requests.filter(request => request.options.method === 'POST').length, 0);
  }
});


test('initial browsing uses lightweight counts and fetches full history only for the selected experiment', async () => {
  const first = { ...experiment(), id: 'first', title: '一号目录', samples: [sample] };
  const second = { ...experiment(), id: 'second', title: '二号目录', cameraFrames: [{ id: 'saved-frame' }] };
  const h = setup({ experiments: [first, second] }); await settle();
  assert.ok(h.requests.some(request => request.path.endsWith('/experiments?view=index&limit=100&offset=0')));
  assert.ok(!h.requests.some(request => request.path.endsWith('/experiments') && !request.options.method));
  assert.match(content(h.ids.get('experimentList')!), /一号目录.*1 张 RAW 样本.*二号目录.*1 张实际相机画面/);
  assert.ok(!h.requests.some(request => request.path.endsWith('/experiments/second')));
  await all(h.ids.get('experimentList')!).find(node => node.tagName === 'button' && content(node).includes('二号目录'))!.fire('click'); await settle();
  assert.ok(h.requests.some(request => request.path.endsWith('/experiments/second'))); assert.match(content(h.workspace), /二号目录/);
});
