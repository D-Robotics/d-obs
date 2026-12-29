import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT as logs } from './observability-page-signal-logs.js';
import { OPS_OBSERVABILITY_SCRIPT_DATABASE as database } from './observability-page-script-database.js';

const lookup = runInNewContext(logs.slice(logs.indexOf('function desktopLogWindow'), logs.indexOf('function renderTaskDiagnosis')) + 'desktopLogWindow');
const notice = runInNewContext(database.slice(database.indexOf('function databaseCacheNotice'), database.indexOf('function renderPostgresDashboard')) + 'databaseCacheNotice');
const task = {
  execution: {startedAt:'2026-01-02T23:59:59.000Z', completedAt:'2026-01-03T00:00:02.000Z', elapsedMs:3000},
  delivery: {source:'desktop', spanCount:0, archivedAt:'2026-01-04T04:00:00Z'},
  checkpoint: {source:'scoped_run', tool:{offsetMs:2450}},
  failurePath: {firstEventMs:22, firstTextMs:580}
};

test('desktop lookup starts at the latest scoped event and excludes upload delay', () => {
  const point = lookup(task);
  assert.match(point.label, /工具报错/);
  assert.equal(point.range, '2026-01-03 00:00:01.450 – 00:00:02.000 UTC');
  const midnight = lookup({...task, checkpoint:{source:'scoped_run'}});
  assert.match(midnight.label, /文字输出/);
  assert.match(midnight.range, /2026-01-02T23:59:59.580.*2026-01-03T00:00:02.000 UTC/);
});

test('no speculative window for unscoped, mismatched, reversed or incomplete tasks', () => {
  for (const update of [
    {delivery:{source:'web-cloud',spanCount:0}}, {delivery:{source:'desktop',spanCount:1}},
    {checkpoint:{source:'other_run'}}, {execution:{...task.execution,completedAt:null}},
    {execution:{...task.execution,completedAt:'2026-01-01T15:00:00Z'}}
  ]) assert.equal(lookup({...task,...update}),null);
  const invalid=lookup({...task, failurePath:{firstTextMs:3001}});
  assert.match(invalid.label,/任务启动/);
  assert.match(invalid.hint,/时间记录不一致/);
});

test('a healthy recent value never masks another issue, an unsampled window or a current low rate', () => {
  const health = {reasons:['累计缓存命中率低于 95%'],recentCache:{hitRatio:0.95}};
  assert.ok(notice(health));
  assert.equal(notice({...health,reasons:[...health.reasons,'存在等待']}),null);
  for (const hitRatio of [0, .94999, null, undefined, NaN]) {
    assert.equal(notice({...health,recentCache:{hitRatio}}),null);
  }
});

test('early retries and clipped tool names require the entire run', () => {
  const base = {...task, execution:{...task.execution,retryCount:2}, checkpoint:{source:'scoped_run'}};
  const retry = lookup({...base,review:{step:'retry'}});
  assert.match(retry.range,/23:59:59.000/);
  assert.match(retry.proof,/2 次自动重试/);
  const partial = lookup({...base,review:{step:'partial_tools',missingToolNames:126,consecutiveDeviceStarts:41}});
  assert.match(partial.range,/23:59:59.000/);
  assert.match(partial.proof,/缺 126.*不能确定.*41.*不代表命令相同或执行失败/);
  const early = lookup({...base,failurePath:{firstEventMs:100},review:{step:'before_text'}});
  assert.match(early.proof,/2900 毫秒/);
  assert.match(lookup({...base,review:{step:'completion'}}).hint,/组装与过滤/);
  assert.match(lookup({...base,review:{step:'device_return'}}).hint,/配对命令/);
});

test('local lookup includes dates and repeated cancellations stay contextual',()=>{
  const row={outcome:'cancelled',tools:0,retries:2,gapMs:3000};
  const read=(previous:unknown[])=>lookup({...task,execution:{...task.execution,retryCount:2,toolCallCount:18},
    review:{step:'retry',previous}});
  const result=read([row,{...row,gapMs:6000}]);
  assert.match(result.local,/本机时间.*2026.*GMT.*2026.*GMT/);
  assert.match(result.context,/前两条任务.*重试 2 次.*不能判定/);
  assert.match(read([{...row,outcome:'completed'}]).context,/从 0 次变为 18 次.*不能说明原因/);
  assert.equal(read([row,row]).context,'');
  assert.equal(read([{...row,outcome:'malformed'}]).context,'');
});

import { webcrypto } from 'node:crypto';
import { desktopFileCheck, desktopSupplement } from '../observability/ai-ecosystem-logs-store.js';
const inspect = runInNewContext(logs.slice(logs.indexOf('async function inspectDesktopFile'),logs.indexOf('function renderDesktopFileCheck'))+'inspectDesktopFile',{crypto:webcrypto,TextEncoder});
const id='12345678-0123-4567-89ab-123456789012';
const diagnostic={schema:'agent_run_observability.v1',runId:id,startedAt:Date.parse(task.execution.startedAt),
  completion:{status:'error',finalTextChars:0,errorDetail:'private-detail',errorCategory:'timeout'},
  tools:[{toolName:'device_exec',count:2,errors:1}],approvals:{decisions:3,denied:1},channelDeliveries:{attempts:2,failures:1}};
const inspectRows=(rows:unknown)=>inspect({size:100,name:'report.json',text:async()=>JSON.stringify(rows)},
  {...task,review:{step:'completion'},fileCheck:desktopFileCheck(id)});

test('local desktop evidence matches one UUID and never projects raw diagnostic text',async()=>{
  const first=desktopFileCheck(id)!;
  assert.notEqual(first.digest,desktopFileCheck(id)!.digest);
  assert.equal(JSON.stringify(first).includes(id),false);
  assert.equal(desktopFileCheck('wrong'),undefined);
  const text=await inspectRows([{...diagnostic,runId:id.replace('1','2')},diagnostic]);
  assert.match(text,/本机文件匹配.*超时.*设备命令报错 1 次.*审批.*发送失败.*0 字.*来源未验证/);
  assert.doesNotMatch(text,/private-detail|12345678/);
});

test('local desktop file refuses ambiguous, stale, inconsistent and unsupported evidence',async()=>{
  assert.match(await inspectRows([diagnostic,diagnostic]),/多条/);
  assert.match(await inspectRows([{...diagnostic,runId:id.replace('1','2')}]),/没有匹配/);
  assert.match(await inspectRows([{...diagnostic,startedAt:diagnostic.startedAt-120001}]),/时间不一致/);
  assert.match(await inspectRows([{...diagnostic,completion:{status:'completed'}}]),/不一致/);
  assert.match(await inspectRows([{...diagnostic,schema:'other'}]),/只支持/);
  assert.match(await inspect({size:8388609},{}),/8 MB/);
  assert.match(await inspectRows({status:'empty',summaries:[]}),/没有任务记录/);
});

test('only bounded facts supplement a failed desktop run with missing spans',()=>{
  const meta={span_count:'0',desktop_outcome:'error',client_reason:'headers_timeout',device_failure:true};
  assert.deepEqual(desktopSupplement(meta),{reason:'headers_timeout',deviceFailure:true});
  assert.equal(desktopSupplement({...meta,span_count:1}),undefined);
  assert.equal(desktopSupplement({...meta,desktop_outcome:'completed'}),undefined);
  assert.equal(desktopSupplement({...meta,client_reason:'sensitive',device_failure:'true'}),undefined);
});
