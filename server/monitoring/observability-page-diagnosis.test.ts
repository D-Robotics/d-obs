import assert from 'node:assert/strict';
import { OPS_OBSERVABILITY_SCRIPT_SIGNALS as signals } from './observability-page-script-signals.js';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { OPS_OBSERVABILITY_UI_HELPERS_SCRIPT as ui } from './observability-page-script-ui-helpers.js';
import { OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT as logs } from './observability-page-signal-logs.js';

test('explain the slow metric without hiding the precise original comparison', () => {
  const output: string[] = [];
  const { metricAlertReading: read, appendMetricExplanation: render } = runInNewContext(
    ui.slice(0, ui.indexOf('function loadErrorHint')) + '({metricAlertReading,appendMetricExplanation})',
    { add(_: unknown, tag: string, _cls: string, value: string) { if (value) output.push(value); return { tag }; } });
  const key = 'metric-anomaly';
  const text = '窗口内 1 条序列达到告警条件，z=18.94：dobs.gateway.buffered_response_p95_ms 最新桶均值 11674 vs 基线 1791.5±821.875，同路由同响应方式 41 个样本（仅预警 z≥6）';
  assert.ok(render({}, { key }, text));
  assert.match(output[0]!, /网关完整响应耗时.*11.67 秒.*1.792 秒/);
  assert.match(output.join(''), /95% 位置/);
  assert.equal(output.at(-1), text);
  assert.equal(read(key, '最高 z=7：custom.count 最新 2 vs 基线 0±0.01'), 'custom.count升高 · 最近 2，平时 0');
  assert.match(read(key, '最高偏离 z=4（dobs.gateway.window_10m.failed），未达告警阈值'), /失败数.*未达到预警/);
  assert.equal(read(key, '最高 z=7：custom.count 最新 .. vs 基线 0±0.01'), null);
  assert.equal(read('other', text), null);
  assert.equal(read(key, '采集失败'), null);
  const sparse = 'dobs.gateway.buffered_response_p95_ms 同路由同响应方式仅 8 个样本，低于 20，保留趋势';
  assert.ok(render({}, { key }, sparse));
  assert.match(output.at(-3)!, /网关完整响应耗时.*样本不足.*8 个.*20 个/);
  assert.equal(output.at(-1), sparse);
  assert.equal(read(key, sparse.replace('仅 8', '仅 20')), null);
  assert.match(read(key, '当前检查已恢复，worker 对账关闭历史事故'), /已恢复.*自动关闭/);
  assert.match(read(key, '近 240 分钟内最高偏离 z=4（dobs.nginx.active），未达告警阈值'), /连接数.*未达到预警/);
});

test('separate a device call, a confirmed tool error and the cause of an aborted desktop task', () => {
  const clues = runInNewContext(logs.slice(logs.indexOf('function legacyFailureClues'), logs.indexOf('function taskEvidencePath')) + 'legacyFailureClues');
  const input = { delivery: { source: 'desktop' }, execution: { toolCallCount: 5 },
    failurePath: { symptom: 'operation_aborted', firstEventMs: 100 },
    verified: { deviceCommands: 1, recordedTools: 3 } };
  const result = clues(input);
  assert.match(result.summary, /首个事件.*设备命令/);
  assert.match(result.detail.join(''), /列表不完整.*不能证明/);
  assert.match(result.next, /返回时间/);
  assert.match(clues({ ...input, verified: { toolFailures: ['timeout'] } }).summary, /工具执行超时/);
  assert.match(clues({ ...input, verified: {} }).next, /不能.*用户主动/);
  assert.equal(clues({ ...input, delivery: { source: 'cloud' } }), null);
  assert.equal(clues({ ...input, delivery: { source: 'desktop', spanCount: 1 } }), null);
  assert.equal(clues({ ...input, failurePath: null }), null);
});

test('preserve exact anomaly readings even when chart ticks would abbreviate or round them', () => {
  const read = runInNewContext(signals.slice(signals.indexOf('function anomalyReading'),
    signals.indexOf('async function loadMetricAnomalies')) + 'anomalyReading');
  assert.equal(read('rdk.sso.upstream.requests', 301.5), '301.5');
  assert.equal(read('dobs.gateway.buffered_response_p95_ms', 11674), '11674 毫秒');
  assert.equal(read('large', 1234567), '1234567');
  assert.equal(read('empty', 0), '0');
  assert.equal(read('unknown', null), '—');
});

test('explain producer termination, repeated calls and text events without asserting an unobserved cause', () => {
  const clues = runInNewContext(logs.slice(logs.indexOf('function legacyFailureClues'), logs.indexOf('function taskEvidencePath')) + 'legacyFailureClues');
  const task = { delivery: { source: 'desktop' }, execution: { outcome: 'completed_partial' },
    failurePath: {}, verified: { partialReason: 'tool_followup_cap_reached', toolFailures: ['repeat_guard'] } };
  const hint = clues(task);
  assert.match(hint.summary, /轮数已达上限/);
  assert.match(hint.detail.join(''), /partial_reason=tool_followup_cap_reached.*重复调用/);
  assert.match(clues({ ...task, verified: { partialReason: 'acceptance_audit' } }).summary, /未通过全部验收/);
  assert.equal(clues({ ...task, verified: { partialReason: 'constructor' } }), null);
  const failure = { ...task, execution: { outcome: 'error', retryCount: 2 },
    failurePath: { symptom: 'operation_aborted' }, verified: { lastDeviceCall: true, deviceCommands: 1, recordedTools: 3 } };
  assert.match(clues(failure).summary, /最后记录的工具是设备命令.*2 次自动重试/);
  assert.match(clues(failure).next, /首条报错/);
  assert.match(clues({ ...failure, failurePath: { symptom: 'empty_response', firstTextMs: 10 } }).next, /收尾时没有可见回复/);
});

test('desktop summary signals preserve uncertainty, reject untrusted labels and never override a known category', () => {
  const read = runInNewContext(logs+'\ntaskSymptom');
  const base = { delivery:{source:'desktop'}, category:'unknown', failurePath:{} };
  const readCode = (diagnosticSignal:string) => read({...base, diagnosticSignal}).join(' ');
  assert.match(readCode('conflicting_status'), /401.*400.*暂不能判定密钥无效/);
  assert.match(readCode('key_rejected'), /鉴权失败.*401.*网关/);
  assert.match(readCode('key_reported'), /仍需确认/);
  assert.match(readCode('upstream_timeout'), /超时.*504/);
  assert.equal(read({...base, diagnosticSignal:'secret'}), null);
  assert.equal(read({...base, category:'network',diagnosticSignal:'key_rejected'}), null);
  assert.equal(read({...base, delivery:{source:'server'},diagnosticSignal:'upstream_timeout'}), null);
});

test('separate the scene acceptance decision from concurrent tool errors and preserve the evidence boundary', () => {
  const read = runInNewContext(logs+'\ntaskSymptom');
  const task={delivery:{source:'desktop'},category:'unknown',diagnosticSignal:'scene_mismatch',
    failurePath:{errorSteps:[{stage:'tool'}]},error_detail:'private part name'};
  const text=read(task).join(' ');
  assert.match(text,/完成校验未通过.*3D 装配.*保存的场景.*型号/);
  assert.doesNotMatch(text,/private|网关|工具执行失败/);
  assert.equal(read({...task,category:'network'}),null);
  assert.equal(read({...task,delivery:{source:'cloud'}}),null);
  assert.equal(read({...task,failurePath:null}),null);
});

test('legacy failure windows use bounded task offsets without claiming downtime', () => {
  const read = runInNewContext(logs.slice(logs.indexOf('function legacyFailureClues'),logs.indexOf('function taskEvidencePath'))+'legacyFailureClues');
  const task={delivery:{source:'desktop',spanCount:0},execution:{elapsedMs:600},failurePath:{symptom:'operation_aborted',firstEventMs:12,firstTextMs:30}};
  assert.match(read(task).detail.join(''),/30 至 600 毫秒.*不代表等待时长/);
  for(const elapsedMs of [29,-1,null,Infinity,1.2]){
    assert.doesNotMatch(read({...task,execution:{elapsedMs}}).detail.join(''),/建议核对的日志区间/);
  }
});

test('incomplete desktop call names cannot identify the final operation', () => {
  const read = runInNewContext(logs.slice(logs.indexOf('function legacyFailureClues'),logs.indexOf('function taskEvidencePath'))+'legacyFailureClues');
  const task={delivery:{source:'desktop',spanCount:0},execution:{toolCallCount:167},
    failurePath:{symptom:'operation_aborted',firstEventMs:91,firstTextMs:2651},
    verified:{deviceCommands:41,recordedTools:41,lastDeviceCall:true}};
  const result=read(task);
  assert.match(result.summary,/41 \/ 167.*无法确定最后一次/);
  assert.doesNotMatch(result.summary,/最后记录的工具是设备命令/);
  assert.match(result.next,/补齐调用和返回时间/);
  const early=read({...task,execution:{toolCallCount:0},verified:{},failurePath:{symptom:'operation_aborted',firstEventMs:91}});
  assert.match(early.label,/操作中止.*未记录文字输出/);
  assert.match(early.next,/首段文字返回前/);
  assert.match(early.detail.join(''),/不能认定为用户取消/);
  const empty=read({...task,failurePath:{...task.failurePath,symptom:'empty_response'}});
  assert.match(empty.label,/生成过文字.*没有可见回复/);
  assert.match(empty.next,/组装与过滤/);
});
