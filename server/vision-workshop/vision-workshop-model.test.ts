import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeVisionRaw } from './vision-workshop-raw.js';
import type { VisionCameraContext } from './vision-workshop-domain-types.js';
import { generateVisionIspCandidate, resolveVisionModelTarget, validateVisionBaseline, validateVisionIspPatches, applyVisionIspPatches, visionModelEnabled, type VisionModelInput, type VisionNumericRule } from './vision-workshop-model.js';

const tuning = { isp: { gamma: { strength: 1 }, noise: 2 }, 'a/b': { '~gain': [3] }, api_key: 'UNRELATED_SECRET' };
const rules: VisionNumericRule[] = [{ path: '/isp/gamma/strength', label: 'Gamma 强度', min: 0.5, max: 2 }, { path: '/a~1b/~0gain/0', label: '已有数值', min: 0, max: 5 }];
const raw = Buffer.alloc(8); [0, 512, 256, 1023].forEach((value, index) => raw.writeUInt16LE(value, index * 2));
const statistics = (await analyzeVisionRaw(raw, { scene: '逆光', width: 2, height: 2, bitDepth: 10, bayer: 'RGGB', packing: 'unpacked16le', stride: 4, blackLevel: 0, whiteLevel: 1023 })).statistics;
function input(overrides: Partial<VisionModelInput> = {}): VisionModelInput {
  return { baseline: tuning, rules, rawStatistics: statistics, goal: '降低高光过曝，阴影适度提亮', ...overrides };
}

test('baseline validation clones an existing JSON tree and resolves escaped pointer and array leaves', () => {
  const baseline = validateVisionBaseline(tuning, rules);
  assert.deepEqual(baseline.tuning, tuning);
  assert.notEqual(baseline.tuning, tuning);
  assert.notEqual(baseline.tuning.isp, tuning.isp);
  assert.deepEqual(baseline.rules, rules);
  assert.deepEqual(validateVisionIspPatches(tuning, rules, [{ path: '/a~1b/~0gain/0', value: 5, reason: '已有字段范围内的待验证建议' }]),
    [{ path: '/a~1b/~0gain/0', value: 5, reason: '已有字段范围内的待验证建议' }]);
});

test('invalid baseline paths, values, ranges, unsafe keys and oversized structures are rejected', () => {
  for (const override of [
    { path: 'isp/gamma/strength' }, { path: '/isp/missing' }, { path: '/isp/gamma' }, { path: '/isp/~2bad' },
    { path: '/a~1b/~0gain/01' }, { path: '/isp/constructor' }, { path: '/isp/gamma/strength\0' },
    { min: 2, max: 1 }, { min: 1.1 }, { max: Infinity }, { label: '' },
  ]) assert.throws(() => validateVisionBaseline(tuning, [{ ...rules[0], ...override }]), /vision_baseline_invalid/);
  assert.throws(() => validateVisionBaseline(tuning, [rules[0], rules[0]]), /vision_baseline_invalid/);
  assert.throws(() => validateVisionBaseline(tuning, []), /vision_baseline_invalid/);
  assert.throws(() => validateVisionBaseline(tuning, Array.from({ length: 129 }, () => rules[0])), /vision_baseline_invalid/);
  assert.throws(() => validateVisionBaseline({ ...tuning, invalid: NaN }, rules), /vision_baseline_invalid/);
  assert.throws(() => validateVisionBaseline(JSON.parse('{"__proto__":{"polluted":true},"n":1}'), [{ path: '/n', label: 'n', min: 0, max: 2 }]), /vision_baseline_invalid/);
  let accessorRead = false;
  const accessor = { ...tuning }; Object.defineProperty(accessor, 'read', { enumerable: true, get() { accessorRead = true; return 1; } });
  assert.throws(() => validateVisionBaseline(accessor, rules), /vision_baseline_invalid/);
  assert.equal(accessorRead, false);
  const cycle: Record<string, unknown> = { ...tuning }; cycle.self = cycle;
  assert.throws(() => validateVisionBaseline(cycle, rules), /vision_baseline_invalid/);
  assert.throws(() => validateVisionBaseline({ ...tuning, payload: 'x'.repeat(1024 * 1024) }, rules), /vision_baseline_invalid/);
  assert.throws(() => validateVisionBaseline({ ...tuning, payload: Array.from({ length: 100_001 }, () => 0) }, rules), /vision_baseline_invalid/);
  let deep: unknown = 0; for (let index = 0; index < 33; index++) deep = { nested: deep };
  assert.throws(() => validateVisionBaseline({ ...tuning, deep }, rules), /vision_baseline_invalid/);
});

test('baseline validation accepts a real ISP-sized JSON tree above fifty thousand nodes', () => {
  const payload = Object.fromEntries(Array.from({ length: 50_100 }, (_, index) => [`n${index}`, index]));
  const largeTuning = { payload };
  const largeRules: VisionNumericRule[] = [{ path: '/payload/n50099', label: '现有数值', min: 0, max: 60_000 }];
  const baseline = validateVisionBaseline(largeTuning, largeRules);
  assert.equal(Object.keys(baseline.tuning.payload as object).length, 50_100);
  assert.equal(validateVisionIspPatches(largeTuning, largeRules, [
    { path: '/payload/n50099', value: 51_000, reason: '在已声明范围内验证候选生成' },
  ])[0]!.value, 51_000);
});

test('candidate generation gives the model only validated numeric baseline projections and real Raw statistics', async () => {
  const candidate = await generateVisionIspCandidate(input(), async messages => {
    assert.match(messages[0]!.content, /未提供原图/);
    assert.match(messages[0]!.content, /非可信数据/);
    assert.match(messages[0]!.content, /通用 ISP 参数候选助手/);
    assert.doesNotMatch(messages[0]!.content, /RDK X5|Sony|IMX/);
    assert.doesNotMatch(JSON.stringify(messages), /UNRELATED_SECRET/);
    const message = JSON.parse(messages[1]!.content);
    assert.equal(message.modelInput, 'raw_statistics_and_baseline');
    assert.equal(Object.hasOwn(message, 'cameraContext'), false, 'absent context must not acquire a default identity');
    assert.deepEqual(message.rawStatistics, [statistics]);
    assert.deepEqual(message.baseline.values[0], { ...rules[0], current: 1 });
    return { model: 'fixture-model', text: '```json\n{"patches":[{"path":"/isp/gamma/strength","value":1.2,"reason":"适度提亮，需真机验证"}]}\n```' };
  });
  assert.equal(candidate.source, 'model');
  assert.equal(candidate.model, 'fixture-model');
  assert.equal(candidate.modelInput, 'raw_statistics_and_baseline');
  assert.deepEqual(candidate.patches, [{ path: '/isp/gamma/strength', value: 1.2, reason: '适度提亮，需真机验证' }]);
  assert.deepEqual(JSON.parse(candidate.text), { patches: candidate.patches });
  assert.equal(tuning.isp.gamma.strength, 1);
});

test('model receives only explicitly recorded camera facts and remains usable for another vendor', async () => {
  const cameraContext: VisionCameraContext = { board: 'Customer carrier', sensorVendor: 'OmniVision', sensorModel: 'OV5647', sdkVersion: 'verified-sdk', cameraInterface: 'MIPI CSI-2', cameraMode: 'verified-mode' };
  await generateVisionIspCandidate(input({ cameraContext }), async messages => {
    const message = JSON.parse(messages[1]!.content);
    assert.deepEqual(message.cameraContext, cameraContext);
    assert.doesNotMatch(messages[0]!.content, /RDK X5|Sony|IMX/);
    assert.match(messages[0]!.content, /视为未知/);
    return { model: 'fixture-model', text: JSON.stringify({ patches: [{ path: rules[0]!.path, value: 1.2, reason: '仅在已有范围内提出待验证建议' }] }) };
  });
  await generateVisionIspCandidate(input({ cameraContext: { sensorVendor: 'Recorded vendor' } }), async messages => {
    assert.deepEqual(JSON.parse(messages[1]!.content).cameraContext, { sensorVendor: 'Recorded vendor' });
    return { model: 'fixture-model', text: JSON.stringify({ patches: [{ path: rules[0]!.path, value: 1.2, reason: '待验证建议' }] }) };
  });
});

test('camera context rejects unapproved connection fields, getters and malformed facts before model invocation', async () => {
  let calls = 0;
  const call = async () => { calls++; return { model: 'fixture', text: '{}' }; };
  for (const context of [{ host: 'private.example' }, { sensorModel: '' }, { sdkVersion: 'bad\nversion' }, { cameraMode: 'x'.repeat(257) }, { board: 1 }]) await assert.rejects(generateVisionIspCandidate(input({ cameraContext: context as VisionCameraContext }), call), /vision_model_invalid_camera_context/);
  let read = false; const getter = {}; Object.defineProperty(getter, 'board', { enumerable: true, get() { read = true; return 'unknown'; } });
  await assert.rejects(generateVisionIspCandidate(input({ cameraContext: getter }), call), /vision_model_invalid_camera_context/);
  assert.equal(read, false); assert.equal(calls, 0);
});

test('an invented path, out-of-range value, duplicate, missing reason or extra operation fails the whole model candidate', async () => {
  const valid = { path: '/isp/gamma/strength', value: 1.2, reason: '待验证' };
  for (const patches of [
    [{ ...valid, path: '/isp/invented' }], [{ ...valid, value: 2.001 }], [{ ...valid, value: 0.499 }],
    [{ ...valid, value: '1.2' }], [valid, valid], [{ ...valid, reason: '' }], [{ ...valid, reason: 'x'.repeat(241) }],
    [{ ...valid, op: 'remove' }], Array.from({ length: 33 }, () => valid), [valid, { ...valid, path: '/bad' }],
  ]) await assert.rejects(generateVisionIspCandidate(input(), async () => ({ model: 'fixture', text: JSON.stringify({ patches }) })), /vision_model_invalid_output/);
  await assert.rejects(generateVisionIspCandidate(input(), async () => ({ model: 'fixture', text: JSON.stringify({ patches: [] }) })), /vision_model_no_adjustment/);
  for (const value of [0.5, 2]) {
    assert.equal(validateVisionIspPatches(tuning, rules, [{ ...valid, value }])[0]!.value, value);
  }
});

test('model outages, absent statistics, invalid baseline and bounded-output failures never create a fallback candidate', async () => {
  await assert.rejects(generateVisionIspCandidate(input(), async () => { throw new Error('PRIVATE_PROVIDER_KEY'); }), error => {
    assert.equal((error as Error).message, 'vision_model_unavailable'); return true;
  });
  for (const text of ['', 'not-json', '{}', 'x'.repeat(65_537),
    JSON.stringify({ patches: [{ path: rules[0]!.path, value: 1.2, reason: '候选' }], execute: 'ssh' })]) {
    await assert.rejects(generateVisionIspCandidate(input(), async () => ({ model: 'fixture', text })), /vision_model_invalid_output/);
  }
  await assert.rejects(generateVisionIspCandidate(input(), async () => ({ model: 'fixture', text: '{"patches":[]}' })), /vision_model_no_adjustment/);
  let called = false;
  const caller = async () => { called = true; return { model: 'fixture', text: '{}' }; };
  await assert.rejects(generateVisionIspCandidate(input({ baseline: {} }), caller), /vision_baseline_invalid/);
  await assert.rejects(generateVisionIspCandidate(input({ rawStatistics: { ...statistics, sampleCount: 0 } }), caller), /vision_raw_statistics_invalid/);
  await assert.rejects(generateVisionIspCandidate(input({ rawStatistics: Array.from({ length: 17 }, () => statistics) }), caller), /vision_raw_statistics_invalid/);
  await assert.rejects(generateVisionIspCandidate(input({ goal: '' }), caller), /vision_model_invalid_goal/);
  assert.equal(called, false);
});

test('processed camera observations stay separate from Bayer RAW and redact arbitrary metadata', async () => {
  const frameStatistics = { method: 'png-output-statistics', pixelCount: 4, sampledPixels: 4,
    meanLuma: 0.3, stdLuma: 0.1, nearBlackRatio: 0, nearWhiteRatio: 0,
    channelMeans: { r: 0.3, g: 0.3, b: 0.3 }, roi: { x: 0, y: 0, width: 2, height: 2 },
    lumaHistogram: [1, ...new Array<number>(31).fill(0)],
    channelHistograms: { r: [1, ...new Array<number>(31).fill(0)], g: [1, ...new Array<number>(31).fill(0)], b: [1, ...new Array<number>(31).fill(0)] },
    limitations: ['UNTRUSTED_PROVIDER_METADATA'], privateKey: 'UNRELATED_SECRET' };
  const candidate = await generateVisionIspCandidate(input({ rawStatistics: undefined, frameStatistics }), async messages => {
    assert.match(messages[0]!.content, /不能冒充 Bayer Raw/);
    const body = JSON.parse(messages[1]!.content);
    assert.equal(body.modelInput, 'processed_frame_statistics_and_baseline');
    assert.equal(Object.hasOwn(body, 'rawStatistics'), false);
    assert.equal(body.frameStatistics[0].method, 'png-output-statistics');
    assert.doesNotMatch(JSON.stringify(messages), /UNRELATED_SECRET|UNTRUSTED_PROVIDER_METADATA/);
    return { model: 'fixture', text: JSON.stringify({ patches: [{ path: rules[0]!.path, value: 1.2, reason: '待设备回读和实际场景确认' }] }) };
  });
  assert.equal(candidate.modelInput, 'processed_frame_statistics_and_baseline');
  const call = async () => { throw new Error('must not call'); };
  await assert.rejects(generateVisionIspCandidate(input({ frameStatistics }), call), /vision_model_mixed_evidence/);
  for (const bad of [{ ...frameStatistics, method: 'spatial_bayer_blocks' }, { ...frameStatistics, meanLuma: 1.01 }, { ...frameStatistics, pixelCount: 5 }]) {
    await assert.rejects(generateVisionIspCandidate(input({ rawStatistics: undefined, frameStatistics: bad }), call), /vision_frame_statistics_invalid/);
  }
});

test('native device quantization is enforced for baseline and model candidates', () => {
  const config = { controls: { exposureUs: 15600, gamma: 84 } };
  const deviceRules = [{ path: '/controls/exposureUs', label: '曝光 µs', min: 1000, max: 62600, step: 100 },
    { path: '/controls/gamma', label: 'Gamma', min: 64, max: 300, step: 1 }];
  assert.deepEqual(validateVisionBaseline(config, deviceRules).rules, deviceRules);
  assert.equal(validateVisionIspPatches(config, deviceRules, [{ path: '/controls/gamma', value: 89, reason: '小幅调整' }])[0]!.value, 89);
  for (const value of [89.5, 300.1]) assert.throws(() => validateVisionIspPatches(config, deviceRules, [{ path: '/controls/gamma', value, reason: 'invalid' }]), /vision_patch_invalid/);
  assert.throws(() => validateVisionBaseline(config, [{ ...deviceRules[0], step: 0 }]), /vision_baseline_invalid/);
  assert.throws(() => validateVisionBaseline({ controls: { exposureUs: 15650 } }, [deviceRules[0]]), /vision_baseline_invalid/);
});

const envNames = ['RDK_VISION_AI_ENABLED', 'RDK_VISION_AI_KEY', 'RDK_VISION_AI_MODEL', 'RDK_VISION_AI_URL',
  'RDK_LOG_AI_GATEWAY_KEY', 'RDK_LOG_AI_MODEL', 'RDK_LOG_AI_GATEWAY_URL', 'RDK_GATEWAY_ADMIN_URL'];
function isolateEnvironment(action: () => Promise<void> | void): Promise<void> {
  const saved = envNames.map(name => process.env[name]);
  for (const name of envNames) delete process.env[name];
  return Promise.resolve().then(action).finally(() => envNames.forEach((name, index) => {
    if (saved[index] === undefined) delete process.env[name]; else process.env[name] = saved[index];
  }));
}

test('vision inference is opt-in, uses dedicated credentials, and permits only HTTPS or loopback HTTP targets', async () => {
  await isolateEnvironment(async () => {
    process.env.RDK_LOG_AI_GATEWAY_KEY = 'fixture-log-key'; process.env.RDK_LOG_AI_MODEL = 'fixture-log-model';
    process.env.RDK_LOG_AI_GATEWAY_URL = 'http://127.0.0.1:3100/v1';
    assert.equal(visionModelEnabled(), false);
    process.env.RDK_VISION_AI_ENABLED = '1';
    assert.equal(visionModelEnabled(), true);
    assert.deepEqual(resolveVisionModelTarget(), { apiKey: 'fixture-log-key', model: 'fixture-log-model', baseUrl: 'http://127.0.0.1:3100/v1' });
    process.env.RDK_VISION_AI_KEY = 'fixture-vision-key'; process.env.RDK_VISION_AI_MODEL = 'fixture-vision-model';
    process.env.RDK_VISION_AI_URL = 'https://fixture.example/v1/';
    assert.deepEqual(resolveVisionModelTarget(), { apiKey: 'fixture-vision-key', model: 'fixture-vision-model', baseUrl: 'https://fixture.example/v1' });
    for (const url of ['http://remote.example/v1', 'file:///tmp/model', 'https://user:secret@example.com/v1', 'https://example.com/v1?token=x', 'https://example.com/v1#fragment']) {
      process.env.RDK_VISION_AI_URL = url;
      assert.equal(resolveVisionModelTarget(), null);
      assert.equal(visionModelEnabled(), false);
    }
    process.env.RDK_VISION_AI_URL = 'http://[::1]:3100/v1';
    assert.equal(visionModelEnabled(), true);
    process.env.RDK_VISION_AI_ENABLED = '0';
    await assert.rejects(generateVisionIspCandidate(input()), /vision_model_disabled/);
  });
});

test('default gateway call has a timeout signal, rejects redirects and oversized bodies without leaking upstream errors', async () => {
  await isolateEnvironment(async () => {
    process.env.RDK_VISION_AI_ENABLED = '1'; process.env.RDK_VISION_AI_KEY = 'fixture-vision-key';
    process.env.RDK_VISION_AI_MODEL = 'fixture-model'; process.env.RDK_VISION_AI_URL = 'https://fixture.example/v1';
    const savedFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url, init) => {
        assert.equal(url, 'https://fixture.example/v1/chat/completions');
        assert.equal(init?.redirect, 'error');
        assert.ok(init?.signal instanceof AbortSignal);
        assert.equal((init?.headers as Record<string, string>).authorization, 'Bearer fixture-vision-key');
        assert.equal(JSON.parse(String(init?.body)).model, 'fixture-model');
        return new Response(JSON.stringify({ model: 'served-fixture-model', choices: [{ message: { content: '{"patches":[{"path":"/isp/gamma/strength","value":1.25,"reason":"需验证"}]}' } }] }));
      };
      const proposal = await generateVisionIspCandidate(input());
      assert.ok(proposal.source === 'model');
      assert.equal(proposal.patches[0]!.value, 1.25);
      assert.equal(proposal.model, 'served-fixture-model');
      globalThis.fetch = async () => new Response('UPSTREAM_PRIVATE_ERROR', { status: 403 });
      await assert.rejects(generateVisionIspCandidate(input()), /^Error: vision_model_unavailable$/);
      globalThis.fetch = async () => new Response('body', { headers: { 'content-length': String(1024 * 1024 + 1) } });
      await assert.rejects(generateVisionIspCandidate(input()), /vision_model_unavailable/);
      let cancelled = false;
      globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)); }, cancel() { cancelled = true; } }));
      await assert.rejects(generateVisionIspCandidate(input()), /vision_model_unavailable/);
      assert.equal(cancelled, true);
    } finally { globalThis.fetch = savedFetch; }
  });
});

test('server-computed target chart evidence reaches prompt and payload; client metrics fail closed', async () => {
  const frameStatistics = { method: 'png-output-statistics', pixelCount: 4, sampledPixels: 4,
    meanLuma: 0.3, stdLuma: 0.1, nearBlackRatio: 0, nearWhiteRatio: 0,
    channelMeans: { r: 0.3, g: 0.3, b: 0.3 }, roi: { x: 0, y: 0, width: 2, height: 2 },
    lumaHistogram: [1, ...new Array<number>(31).fill(0)],
    channelHistograms: { r: [1, ...new Array<number>(31).fill(0)], g: [1, ...new Array<number>(31).fill(0)], b: [1, ...new Array<number>(31).fill(0)] },
    limitations: ['fixture'] };
  const targetAnalysis = { method: 'target-chart-v1', meanDeltaE: 6.4, maxDeltaE: 18.2, grayMaxLumaDelta: 3.1, whiteBalanceOffset: { aStar: -1.2, bStar: 4.8 }, patchDeltaE: [{ name: '纯蓝', deltaE: 18.2 }, { name: '灰阶06', deltaE: 2.9 }] };
  const candidate = await generateVisionIspCandidate(input({ rawStatistics: undefined, frameStatistics, targetAnalysis }), async messages => {
    assert.match(messages[0]!.content, /目标卡/);
    assert.match(messages[0]!.content, /不是画质总分/);
    const body = JSON.parse(messages[1]!.content);
    assert.equal(body.targetAnalysis.method, 'target-chart-v1');
    assert.equal(body.targetAnalysis.patchDeltaE[0].name, '纯蓝');
    assert.equal(body.targetAnalysis.maxDeltaE, 18.2);
    return { model: 'fixture', text: JSON.stringify({ patches: [{ path: rules[0]!.path, value: 1.4, reason: '按目标卡蓝向偏移定向补偿，待设备回读验证' }] }) };
  });
  assert.equal(candidate.source, 'model');
  const injected = { ...targetAnalysis, method: 'client-claimed-score', meanDeltaE: -5 };
  await assert.rejects(
    generateVisionIspCandidate(input({ rawStatistics: undefined, frameStatistics, targetAnalysis: injected }), async () => ({ model: 'fixture', text: JSON.stringify({ patches: [] }) })),
    /vision_target_analysis_invalid/,
  );
  await assert.rejects(
    generateVisionIspCandidate(input({ rawStatistics: undefined, frameStatistics, targetAnalysis: { ...targetAnalysis, patchDeltaE: [{ name: 'x'.repeat(80), deltaE: 1 }] } }), async () => ({ model: 'fixture', text: JSON.stringify({ patches: [] }) })),
    /vision_target_analysis_invalid/,
  );
});

test('X5 native quantization rules align exposure lines, Q2.10 AWB gains, and Q3.5 analog gain', () => {
  const linePeriodUs = 14.8148;
  const expInit = Math.fround((Math.round(10_000 / linePeriodUs) * linePeriodUs) / 1e6);
  const awbInit = Math.fround(Math.round(1.5 * 1024) / 1024);
  const againInit = Math.fround(2 ** (Math.round(Math.log2(2) * 32) / 32));
  const x5Baseline = {
    kind: 'x5-hbn-isp-v2',
    modules: {
      exposure: { 'manual_attr.exp_time': expInit, 'manual_attr.again': againInit },
      awb: { 'manual_attr.gain.r': awbInit },
    },
  };
  const x5Rules = [
    { path: '/modules/exposure/manual_attr.exp_time', label: '手动曝光', min: 0.0001, max: 0.033, precision: 'float32' as const, nativeLinePeriodUs: linePeriodUs },
    { path: '/modules/exposure/manual_attr.again', label: '模拟增益', min: 1, max: 16, precision: 'float32' as const, nativeLog2GainSteps: 32 },
    { path: '/modules/awb/manual_attr.gain.r', label: 'AWB R', min: 0.5, max: 4, precision: 'float32' as const, nativeFixedScale: 1024 },
  ];
  const validated = validateVisionBaseline(x5Baseline, x5Rules);
  assert.equal(validated.rules[0]!.nativeLinePeriodUs, linePeriodUs);
  assert.equal(validated.rules[1]!.nativeLog2GainSteps, 32);
  assert.equal(validated.rules[2]!.nativeFixedScale, 1024);

  const patches = validateVisionIspPatches(x5Baseline, x5Rules, [
    { path: '/modules/exposure/manual_attr.exp_time', value: 0.012345, reason: '对齐曝光行周期' },
    { path: '/modules/exposure/manual_attr.again', value: 2.345, reason: '对齐 Q3.5 对数增益' },
    { path: '/modules/awb/manual_attr.gain.r', value: 1.7777, reason: '对齐 Q2.10 AWB 增益' },
  ]);
  assert.equal(patches[0]!.value, Math.fround((Math.round(0.012345 * 1e6 / linePeriodUs) * linePeriodUs) / 1e6));
  assert.equal(patches[1]!.value, Math.fround(2 ** (Math.round(Math.log2(2.345) * 32) / 32)));
  assert.equal(patches[2]!.value, Math.fround(Math.round(1.7777 * 1024) / 1024));

  assert.throws(() => validateVisionBaseline(x5Baseline, [
    { path: '/modules/exposure/manual_attr.again', label: '冲突规则', min: 1, max: 16, precision: 'float32' as const, nativeFixedScale: 1024, nativeLog2GainSteps: 32 },
  ]), /vision_baseline_invalid/);
});

test('native exposure patches use the actual SDK integer-line grid before float32 identity',()=>{
 const period=12.345679351710714;const current=Math.fround(810*period/1e6);
 const config={kind:'x5-hbn-isp-v2',modules:{exposure:{'manual_attr.exp_time':current}}};
 const rules=[{path:'/modules/exposure/manual_attr.exp_time',label:'Actual SDK seconds fixture',min:Math.fround(8*period/1e6),max:Math.fround(2430*period/1e6),precision:'float32' as const,nativeLinePeriodUs:period}];
 const patches=validateVisionIspPatches(config,rules,[{path:rules[0].path,value:.02,reason:'Explicit line-grid protocol fixture'}]);
 assert.equal(patches[0].value,Math.fround(1620*period/1e6));assert.notEqual(patches[0].value,Math.fround(.02));
 assert.deepEqual(validateVisionIspPatches(config,rules,patches),patches);
 assert.equal((applyVisionIspPatches(config,rules,patches).modules as any).exposure['manual_attr.exp_time'],patches[0].value);
 assert.equal(validateVisionBaseline(config,rules).rules[0].nativeLinePeriodUs,period);
 for(const patch of [{value:0},{value:.04}])assert.throws(()=>validateVisionIspPatches(config,rules,[{path:rules[0].path,reason:'Invalid range',...patch}]));
 for(const alteration of [{nativeLinePeriodUs:0},{nativeLinePeriodUs:NaN},{nativeLinePeriodUs:Infinity},{nativeLinePeriodUs:1e-300},{precision:'seconds-float32-us'},{step:.0001}])assert.throws(()=>validateVisionBaseline(config,[{...rules[0],...alteration}]));
 assert.throws(()=>validateVisionBaseline({...config,kind:'other'},rules));
 assert.throws(()=>validateVisionBaseline({kind:config.kind,modules:{cproc:{value:current}}},[{...rules[0],path:'/modules/cproc/value'}]));
 assert.throws(()=>validateVisionBaseline({kind:config.kind,modules:{exposure:{'manual_attr.exp_time':.010001}}},rules));
});

test('native Q3.5 analog gain and Q2.10 AWB gain rules quantize patches cleanly to SDK grids', () => {
  const again = Math.fround(2 ** (16 / 32));
  const rgain = Math.fround(2048 / 1024);
  const config = { kind: 'x5-hbn-isp-v2', modules: { exposure: { 'manual_attr.again': again }, awb: { 'manual_attr.gain.rgain': rgain } } };
  const rules = [
    { path: '/modules/exposure/manual_attr.again', label: 'exposure.manual_attr.again', min: 1, max: 32, precision: 'float32' as const, nativeLog2GainSteps: 32 },
    { path: '/modules/awb/manual_attr.gain.rgain', label: 'awb.manual_attr.gain.rgain', min: 1, max: 4, precision: 'float32' as const, nativeFixedScale: 1024 },
  ];
  const validated = validateVisionBaseline(config, rules);
  assert.equal(validated.rules[0].nativeLog2GainSteps, 32);
  assert.equal(validated.rules[1].nativeFixedScale, 1024);
  const patches = validateVisionIspPatches(config, rules, [
    { path: rules[0].path, value: 2.345, reason: 'Snap Q3.5 analog gain' },
    { path: rules[1].path, value: 1.777, reason: 'Snap Q2.10 AWB gain' },
  ]);
  assert.equal(patches[0].value, Math.fround(2 ** (Math.round(Math.log2(2.345) * 32) / 32)));
  assert.equal(patches[1].value, Math.fround(Math.round(1.777 * 1024) / 1024));
  assert.deepEqual(validateVisionIspPatches(config, rules, patches), patches);
  assert.throws(() => validateVisionBaseline({ kind: 'x5-hbn-isp-v2', modules: { exposure: { 'manual_attr.again': 1.2345 } } }, [rules[0]]));
  assert.throws(() => validateVisionBaseline({ kind: 'x5-hbn-isp-v2', modules: { awb: { 'manual_attr.gain.rgain': 1.2345 } } }, [rules[1]]));
});
