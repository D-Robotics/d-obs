import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktopRunReview, desktopFailureSignal, desktopFailureEvidence, taskFailurePath, safeFailureCategory, taskLogDelivery, signalRetentionDays, studioLogAttributes, type NormalizedLogRecord } from './ai-ecosystem-logs-store.js';

const id = '12345678-0000-4000-a000-000000000001';
const start = '[agent:trace:run_start] run_start · runId=' + id + ' · sessionId=masked';
function fields(body: string, service = 'rdstudio-web-opt') {
  const row: NormalizedLogRecord = {
    body, service, environment: 'production', traceId: null, spanId: null,
    attributes: { 'studio.run.id': 'forged', 'studio.run.phase': 'forged', preserved: true },
    severityText: 'INFO', severityNumber: 9, timestampMs: Date.now(),
  };
  return studioLogAttributes(row);
}
test('Studio journal lifecycle captures the complete ID and phase on both slots', () => {
  for (const phase of ['run_start', 'run_done']) {
    for (const unit of ['rdstudio-web-opt', 'rdstudio-web-opt-standby']) {
      assert.deepEqual(fields(start.replaceAll('run_start', phase), unit),
        { preserved: true, 'studio.run.id': id, 'studio.run.phase': phase });
    }
  }
});
test('unrelated, malformed and ambiguous messages cannot supply a task key', () => {
  for (const body of ['echo ' + start, 'electron_main: runId=' + id, start + ' · runId=' + id,
    start.replace('run_start', 'run_done'), start.replace(id, id + '0'), start.replace(id, 'partial')]) {
    assert.deepEqual(fields(body), { preserved: true });
  }
  assert.deepEqual(fields(start, 'another-app'), { preserved: true });
});
test('log retention respects explicit overrides and defaults to 14 days on blank config', () => {
  const key = 'RDK_OBSERVABILITY_SIGNAL_RETENTION_DAYS';
  const previous = process.env[key];
  try {
    delete process.env[key];
    assert.equal(signalRetentionDays(), 14);
    for (const [value, expected] of [['', 14], ['  ', 14], ['bad', 14], ['1', 1], ['7', 7], ['999', 365]] as const) {
      process.env[key] = value;
      assert.equal(signalRetentionDays(), expected);
    }
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});
test('a single desktop write receipt has an exact, typed ID and no free-form suffix', () => {
  const receipt = '[agent:trace:run_recorded] desktop · runId=' + id;
  assert.deepEqual(fields(receipt), { preserved: true, 'studio.run.id': id, 'studio.run.phase': 'run_recorded' });
  assert.deepEqual(fields(receipt + ' extra'), { preserved: true });
  assert.deepEqual(fields(receipt.replace('desktop', 'web')), { preserved: true });
});

test('desktop sync follows server commit, including when the client was offline', () => {
  const pending = taskLogDelivery(1_000_000, 1_000, false, ['platform_mirror'], 2, 1_010_000);
  assert.equal(pending.waitMs, 110_000);
  assert.equal(pending.delayMs, 999_000);
  assert.equal(pending.hasReceipt, false);
  assert.equal(taskLogDelivery(1_000_000, 1_000, false, ['studio_receipt'], 2, 1_010_000).waitMs, 0);
  assert.equal(taskLogDelivery(1_000_000, 1_000, false, [], 2, 1_120_000).waitMs, 0);
});

test('cloud delivery waits for either missing phase and never polls unverified records', () => {
  for (const phases of [[], ['run_start'], ['run_done']]) {
    assert.equal(taskLogDelivery(null, 4_000, true, phases, 0, 5_000).waitMs, 119_000);
  }
  assert.equal(taskLogDelivery(null, 4_000, true, ['run_start', 'run_done'], 0, 5_000).waitMs, 0);
  assert.equal(taskLogDelivery(null, 4_000, false, [], 0, 5_000).waitMs, 0);
});

test('failure guidance uses only known categories, never error text', () => {
  for (const value of ['network', 'timeout', 'empty_response', 'service_unavailable']) {
    assert.equal(safeFailureCategory(value), value);
  }
  for (const value of ['network: private details', 'constructor', '__proto__', null, 500]) {
    assert.equal(safeFailureCategory(value), 'unknown');
  }
});

test('desktop failure journal accepts only bounded terminal errors from the Studio service', () => {
  const prefix = '[agent:trace:run_failed] desktop · runId=' + id + ' · outcome=';
  for (const value of ['error', 'failed', 'timeout', 'completed_partial']) {
    assert.equal(fields(prefix + value)['studio.run.phase'], 'run_failed');
  }
  for (const value of ['cancelled', 'completed', 'error · raw', 'error\nprivate']) {
    assert.deepEqual(fields(prefix + value), { preserved: true });
  }
  assert.deepEqual(fields(prefix + 'error', 'external'), { preserved: true });
});

test('desktop failure paths expose only fixed symptoms, observed offsets and error counts', () => {
  const meta = {desktop_outcome:'error',duration_ms:4000,first_event_ms:10,first_text_ms:100,
    client_errors:'2',transport_errors:1,agent_errors:'3',signature:'operation_aborted',error_detail:'private'};
  assert.deepEqual(taskFailurePath(meta), {symptom:'operation_aborted',firstEventMs:10,firstTextMs:100,
    errorSegments:{client:2,transport:1,agent:3,other:0}});
  assert.equal(taskFailurePath({...meta,signature:'empty_response'})?.symptom,'empty_response');
  assert.equal(taskFailurePath({...meta,signature:'private'})?.symptom,null);
  assert.equal(taskFailurePath({...meta,first_text_ms:0})?.firstTextMs,null);
  assert.equal(taskFailurePath({...meta,first_text_ms:5000})?.firstTextMs,null);
  assert.equal(taskFailurePath({...meta,first_text_ms:5})?.firstTextMs,null);
});

test('a missing or cancelled record does not create failure evidence', () => {
  assert.equal(taskFailurePath({}),undefined);
  assert.equal(taskFailurePath({desktop_outcome:'cancelled',signature:'operation_aborted'}),undefined);
  assert.equal(taskFailurePath({desktop_outcome:'completed',client_errors:1,signature:'operation_aborted'})?.symptom,null);
});

test('operation leads require scoped error evidence and omit free text and invalid timings', () => {
  const steps = [{ stage:'model', count:1, durationMs:3, statusMessage:'private' },
    {stage:'tool', count:1, durationMs:-1}, {stage:'user text',count:1,durationMs:2}];
  assert.deepEqual(taskFailurePath({agent_errors:'1',error_steps:steps})?.errorSteps,
    [{stage:'model',count:1,durationMs:3}]);
  assert.equal(taskFailurePath({desktop_outcome:'error',error_steps:steps})?.errorSteps,undefined);
  assert.equal(taskFailurePath({agent_errors:'1',error_steps:[{stage:'tool',count:2,durationMs:0}]})?.errorSteps,undefined);
});

test('desktop failure evidence separates receipt facts and measured counts from speculative content', () => {
  const row = { desktop_outcome: 'error', input_tokens: '142', output_tokens: 0,
    receipt: true, failure_receipt: false, linked_log: false, error_detail: 'secret' };
  assert.deepEqual(desktopFailureEvidence(row), { inputTokens: 142, outputTokens: null,
    receipt: true, failureReceipt: false, linkedLog: false });
  assert.equal(desktopFailureEvidence({ ...row, desktop_outcome: 'completed' }), undefined);
  for (const n of [true, null, 'secret', 1.1, -1, '999999999999999999']) {
    assert.equal(desktopFailureEvidence({ ...row, input_tokens: n })?.inputTokens, null);
  }
});

test('desktop evidence keeps only bounded counts and distinct known failure categories', () => {
  const row = { desktop_outcome: 'failed', recorded_tools: 3, device_commands: '2',
    tool_failures: ['timeout', 'timeout', 'policy_denied', 'raw command', null, {}] };
  assert.deepEqual(desktopFailureEvidence(row), { deviceCommands: 2, recordedTools: 3,
    toolFailures: ['policy_denied', 'timeout'], inputTokens: null, outputTokens: null,
    receipt: false, failureReceipt: false, linkedLog: false });
  assert.equal(desktopFailureEvidence({ ...row, recorded_tools: 1 })?.deviceCommands, undefined);
  assert.equal(desktopFailureEvidence({ ...row, tool_failures: 'timeout' })?.toolFailures, undefined);
  assert.equal(desktopFailureEvidence({ ...row, desktop_outcome: 'success' }), undefined);
});

test('bound subsequent observations and require a known producer marker on partial tasks only', () => {
  const row = { desktop_outcome: 'completed_partial', partial_reason: 'acceptance_audit', next_gap_ms: '0',
    next_outcome: 'completed', next_repeated: true, recorded_tools: 3, device_commands: 2, device_tail: true };
  const result = desktopFailureEvidence(row);
  assert.equal(result?.lastDeviceCall, true);
  assert.equal(result?.partialReason, 'acceptance_audit');
  assert.deepEqual(result?.nextComparable, { gapMs: 0, outcome: 'completed', repeated: false });
  assert.equal(desktopFailureEvidence({ ...row, desktop_outcome: 'error' })?.partialReason, undefined);
  assert.equal(desktopFailureEvidence({ ...row, partial_reason: 'untrusted' })?.partialReason, undefined);
  assert.equal(desktopFailureEvidence({ ...row, next_outcome: 'error' })?.nextComparable?.repeated, true);
  assert.equal(desktopFailureEvidence({ ...row, device_commands: 9 })?.lastDeviceCall, undefined);
  for (const gap of [-1, '3.5', 86_400_001, null, {}, 'private']) {
    assert.equal(desktopFailureEvidence({ ...row, next_gap_ms: gap })?.nextComparable, undefined);
  }
});

test('desktop evidence only projects enumerated status signals for failures without a known producer category', () => {
  for (const code of ['conflicting_status','key_rejected','key_reported','upstream_timeout','scene_mismatch']) {
    const row = { desktop_outcome: 'error', failure_signal: code };
    assert.equal(desktopFailureSignal(row), code);
    assert.equal(desktopFailureSignal({...row, error_category:'network'}), undefined);
    for (const desktop_outcome of ['completed','completed_partial','cancelled',null]) {
      assert.equal(desktopFailureSignal({...row,desktop_outcome}), undefined);
    }
  }
  for (const failure_signal of ['constructor', 'raw secret', {}, null, undefined]) {
    assert.equal(desktopFailureSignal({desktop_outcome:'error',failure_signal}), undefined);
  }
});

test('missing spans never invent timing, raw attributes, classifications or successful recovery', async () => {
  const {failureCheckpoint} = await import('./ai-ecosystem-logs-store.js');
  const row = { desktop_outcome:'error', duration_ms:700, first_event_ms:30,
    tool_error_count:'2', last_tool_error_ms:'480', error_detail:'private' };
  assert.deepEqual(failureCheckpoint(row), {stage:'tool_event',source:'scoped_run',tool:{count:2,offsetMs:480}});
  assert.equal(failureCheckpoint({...row,last_tool_error_ms:701})?.stage,'response_seen');
  assert.equal(failureCheckpoint({...row,last_tool_error_ms:null,first_event_ms:null})?.stage,'termination_only');
  assert.equal(failureCheckpoint({...row,desktop_outcome:'completed'}), undefined);
});

test('legacy reviews select a verification step using scoped, bounded evidence', () => {
  const run = { desktop_outcome:'error', span_count:'0', signature:'operation_aborted',
    total_calls:167, recorded_tools:41, device_commands:'41', device_tail:true, device_suffix:'41',
    tool_error_count:'0', retry_count:0, duration_ms:5000, first_event_ms:91, first_text_ms:2651 };
  assert.deepEqual(desktopRunReview(run), {step:'partial_tools',missingToolNames:126,consecutiveDeviceStarts:41});
  assert.equal(desktopRunReview({...run,total_calls:41})?.step,'device_return');
  assert.equal(desktopRunReview({...run,total_calls:41,retry_count:2})?.step,'retry');
  assert.equal(desktopRunReview({...run,signature:'empty_response'})?.step,'completion');
  const early={...run,total_calls:0,recorded_tools:0,device_commands:0,device_tail:null,device_suffix:'0',first_text_ms:0};
  assert.equal(desktopRunReview(early)?.step,'before_text');
  assert.equal(desktopRunReview({...early,first_event_ms:0}),undefined);
  for(const invalid of [{span_count:1},{span_count:null},{signature:'unrecognised'},{desktop_outcome:'completed'},
    {tool_error_count:1},{tool_error_count:null},{total_calls:40},{retry_count:-1},{device_suffix:42},
    {device_suffix:0},{device_commands:42},{recorded_tools:51},{total_calls:'1e4'}]){
    assert.equal(desktopRunReview({...run,...invalid}),undefined);
  }
});

test('prior context is bounded and cannot disclose identifiers or override the current finding', () => {
  const run = { desktop_outcome:'error', span_count:'0', signature:'operation_aborted',
    total_calls:2, recorded_tools:2, device_commands:0, device_tail:false, device_suffix:0,
    tool_error_count:0, retry_count:2, duration_ms:5000, first_event_ms:15, first_text_ms:22 };
  const record={gapMs:250,peers:1,outcome:'cancelled',tools:3,retries:2,run_id:'hidden',sameSymptom:true};
  const read=(...prior_runs: unknown[])=>desktopRunReview({...run,prior_runs});
  const a=read(record,{...record,gapMs:86400000});
  assert.equal(a?.step,'retry');
  assert.equal(a?.previous?.length,2);
  assert.deepEqual(a?.previous?.[0],{gapMs:250,outcome:'cancelled',tools:3,retries:2,sameSymptom:false});
  for(const diff of [{gapMs:-1},{gapMs:86400001},{outcome:'free text'},{tools:null},{retries:-1},{peers:2}]){
    assert.equal(read({...record,...diff})?.previous,undefined);
  }
  assert.equal(read(record,record)?.previous?.length,1);
  assert.equal(read(record,record,record)?.previous,undefined);
});
