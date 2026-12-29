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

import { crc32, deflateRawSync } from 'node:zlib';
import { OPS_OBSERVABILITY_SCRIPT_TRACES as traceScript } from './observability-page-script-traces.js';
import { OPS_OBSERVABILITY_SCRIPT_OVERVIEW_WINDOW as windows } from './observability-page-script-c.js';

// Same single-volume DEFLATE layout as the Studio exporter, including a
// sibling file that must never be interpreted as a task summary.
function studioZip(names:string[],stored=false){
  const headers:Buffer[]=[], index:Buffer[]=[];
  let offset=0;
  for(const name of names){
    const bytes=Buffer.from(name==='agent-run-observability.json'
      ? JSON.stringify([{...diagnostic,sse:{eventCounts:{tool_start:7,tool_result:5}}}]) : 'private text');
    const packed=stored?bytes:deflateRawSync(bytes);
    const h=Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt16LE(stored?0:8,8);
    h.writeUInt32LE(crc32(bytes),14);h.writeUInt32LE(packed.length,18);
    h.writeUInt32LE(bytes.length,22);h.writeUInt16LE(name.length,26);
    const c=Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50);h.copy(c,6,4,30);c.writeUInt32LE(offset,42);
    headers.push(h,Buffer.from(name),packed);index.push(c,Buffer.from(name));
    offset+=30+name.length+packed.length;
  }
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(names.length,8);end.writeUInt16LE(names.length,10);
  end.writeUInt32LE(Buffer.concat(index).length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...headers,...index,end]);
}
const readArchive=runInNewContext(logs.slice(logs.indexOf('async function inspectDesktopFile'),
  logs.indexOf('function renderDesktopFileCheck'))+'inspectDesktopFile',
  {crypto:webcrypto,TextEncoder,TextDecoder,DecompressionStream});
const archive=(bytes:Buffer)=>readArchive(new File([new Uint8Array(bytes)],'studio.zip'),{...task,fileCheck:desktopFileCheck(id)});
const rootEntry='agent-run-observability.json';

test('Studio ZIP matches only the root summary and compares local returns',async()=>{
  for(const stored of [true,false]){
    const result=await archive(studioZip(['agent-session.jsonl',rootEntry],stored));
    assert.match(result,/本机文件匹配.*启动 7 次，返回 5 次.*不能据此判断执行失败/);
    assert.doesNotMatch(result,/private|12345678/);
  }
  assert.match(await archive(studioZip(['other/'+rootEntry])),/没有运行摘要/);
});
test('Studio ZIP refuses duplicate, truncated, oversize and corrupt entries',async()=>{
  assert.match(await archive(studioZip([rootEntry,rootEntry])),/无法安全读取/);
  const bytes=studioZip([rootEntry],true);
  assert.match(await archive(bytes.subarray(1,20)),/无法安全读取/);
  bytes[30+rootEntry.length]^=1;
  assert.match(await archive(bytes),/无法安全读取/);
  const zip=studioZip([rootEntry]);
  zip.writeUInt32LE(1,22);zip.writeUInt32LE(1,zip.length-22-46-rootEntry.length+24);
  assert.match(await archive(zip),/无法安全读取/);
  assert.match(await readArchive({name:'large.zip',size:134217729},{}),/128 MB/);
});
test('old task milestones never substitute a follow-up or an invalid clock',()=>{
  const record={...task,review:{step:'partial_tools'},execution:{...task.execution,toolCallCount:167},verified:{recordedTools:41}};
  assert.match(lookup(record).timeline,/首个事件.*首次文字.*中止.*41 \/ 167/);
  assert.equal(lookup({...record,execution:{...record.execution,elapsedMs:8000}}).timeline,'');
  assert.equal(lookup({...record,failurePath:{firstEventMs:600,firstTextMs:5}}).timeline,'');
});
test('fixed cohort exits to a normal period even when already selected',async()=>{
  for(const hours of ['2','24','168']){
    const calls:string[]=[];
    const state={traceOutcome:'tools1h',overviewHours:24,traceEnvironment:'production',traceQuery:'keep'};
    const leave=runInNewContext(windows+traceScript.slice(traceScript.indexOf('function objectiveTraceLabel'),traceScript.indexOf('function traceServerOutcome'))+'leaveObjectiveForWindow',{
      state,$:()=>null,nativeTraceWorkspace:{scopeChanged:()=>calls.push('cancel'),refresh:()=>calls.push('refresh')},loadAll:()=>calls.push('load')});
    await leave('1');
    assert.equal(state.traceOutcome,'tools1h');
    await leave(hours);await leave(hours);
    assert.equal(state.traceOutcome,'all');assert.equal(state.overviewHours,Number(hours));
    assert.equal(state.traceQuery,'keep');assert.equal(state.traceEnvironment,'production');
    assert.deepEqual(calls,['cancel','refresh','load']);
  }
});

const originMeta = {
  desktop_outcome: 'error', origin_session: 'ui-1767300000000-aBc4567',
  origin_device: 'fixture-board-private', origin_model: 'RDK X5 (private)', origin_version: '1.3.5',
  origin_start_ms: Date.parse(task.execution.startedAt)
};
const originKey = desktopFileCheck(id, originMeta)!;
const deviceCard = {type:'terminal',toolName:'device_exec',status:'error',toolCallId:'private-command',lines:['private output']};
const reply = {runId:id,role:'ai',startedAt:diagnostic.startedAt,text:'private text',blocks:[deviceCard]};
const snap = {studioSessionId:originMeta.origin_session,device:{id:originMeta.origin_device},chatMessages:[reply]};
const readSnap = (data:unknown)=>readArchive({size:512,name:'dock-ui-snapshot.json',text:async()=>JSON.stringify(data)},
  {...task,fileCheck:originKey},true);

test('Studio search exposes only a generated date and allowlisted board family',()=>{
  assert.equal(originKey.sessionCreatedMs,1767300000000);
  assert.equal(originKey.board,'RDK X5');
  assert.equal(originKey.version,'1.3.5');
  assert.ok(originKey.originDigest);
  assert.doesNotMatch(JSON.stringify(originKey),/aBc4567|fixture|private|12345678-0123/);
  const invalid=desktopFileCheck(id,{...originMeta,origin_device:'unknown',origin_start_ms:1,origin_model:'private',origin_version:'3.private'})!;
  assert.deepEqual(Object.keys(invalid),['salt','digest']);
  assert.equal(desktopFileCheck(id,{...originMeta,desktop_outcome:'completed'})!.originDigest,undefined);
  assert.equal(desktopFileCheck(id,{...originMeta,origin_session:'free-form'})!.sessionCreatedMs,undefined);
});

test('snapshot is opt-in and strictly scoped to device, session and one assistant run',async()=>{
  assert.match(await inspectRows(snap),/文件格式不匹配/);
  assert.match(await readSnap({...snap,studioSessionId:'other'}),/会话不一致/);
  assert.match(await readSnap({...snap,device:{id:'other'}}),/板卡或会话不一致/);
  assert.match(await readSnap({...snap,device:null}),/缺少板卡/);
  assert.match(await readSnap({...snap,chatMessages:[{...reply,role:'user'},{...reply,runId:'different'}]}),/未包含本任务/);
  assert.match(await readSnap({...snap,chatMessages:[reply,reply]}),/无法唯一/);
  assert.match(await readSnap({...snap,chatMessages:[{...reply,startedAt:reply.startedAt+120001}]}),/时间不一致/);
  assert.match(await readSnap({...snap,chatMessages:Array(4001).fill(null)}),/超过 4000/);
});
test('snapshot counts terminal cards conservatively, excluding private text and detached outcomes',async()=>{
  const cards=[deviceCard,{...deviceCard,toolCallId:'2',status:'cancelled'},{...deviceCard,toolCallId:'3',observationEnded:true},
    {...deviceCard,toolCallId:'4',runDetached:true},{...deviceCard,toolCallId:'5',status:'success'},
    {...deviceCard,toolCallId:''},{...deviceCard,toolName:'other'}];
  const result=await readSnap({...snap,chatMessages:[{...reply,blocks:cards}]});
  assert.match(result,/成功 1 次、报错 1 次、取消 1 次、未确认 3 次/);
  assert.doesNotMatch(result,/private|aBc4567|12345678-0123/);
  assert.match(await readSnap({...snap,chatMessages:[{...reply,blocks:[deviceCard,deviceCard]}]}),/重复记录/);
  assert.match(await readSnap({...snap,chatMessages:[{...reply,blocks:[]}]}),/没有设备命令/);
});
test('snapshot mode never opens the run summary entry by mistake',async()=>{
  const file=new File([new Uint8Array(studioZip([rootEntry]))],'diagnostics.zip');
  assert.match(await readArchive(file,{...task,fileCheck:originKey},true),/没有界面快照/);
});

test('desktop intervals require a consistent same-run duration and positive milestone', () => {
  const early={...task,checkpoint:{source:'scoped_run'},failurePath:{firstEventMs:91},review:{step:'before_text'}};
  assert.match(lookup(early).interval,/2909 毫秒中止/);
  assert.match(lookup({...task,review:{step:'completion'}}).interval,/2420 毫秒结束/);
  assert.equal(lookup({...early,execution:{...task.execution,elapsedMs:3001}}).interval,'');
  assert.equal(lookup({...early,failurePath:{firstEventMs:4000}}).interval,'');
  assert.equal(lookup({...early,failurePath:{firstEventMs:0}}).interval,'');
});

const checkBlocks=(blocks:unknown[])=>readSnap({...snap,chatMessages:[{...reply,blocks}]});
test('matched Studio cards show a bounded exit code in display order without disclosing output',async()=>{
  const result=await checkBlocks([{...deviceCard,toolCallId:'1',status:'success',exitCode:0},
    {...deviceCard,exitCode:127},{...deviceCard,toolCallId:'3',exitCode:2}]);
  assert.match(result,/第 2 条设备命令退出码为 127/);
  assert.doesNotMatch(result,/private|退出码为 2|原始回执/);
  assert.match(result,/不能确认整次任务的根因/);
  assert.match(await checkBlocks([{...deviceCard,status:'success',exitCode:1}]),/不一致/);
  assert.match(await checkBlocks([{...deviceCard,exitCode:0}]),/不一致/);
});
test('unobserved, invalid or conflicting cards cannot lend a task an exit code',async()=>{
  for(const patch of [{runDetached:true},{observationEnded:true},{status:'running'},{status:'cancelled'},
    {toolName:'other'},{toolCallId:''},{exitCode:256},{exitCode:-9},{exitCode:'2'},{exitCode:1.5}]){
    assert.doesNotMatch(await checkBlocks([{...deviceCard,exitCode:2,...patch}]),/退出码为/);
  }
  assert.doesNotMatch(await checkBlocks([{...deviceCard,exitCode:2},deviceCard]),/退出码为/);
});
test('pause evidence only describes allowlisted reasons within the matched turn',async()=>{
  const paused={type:'continue-run',stopReason:'tool_wait_timeout',hint:'private'};
  const result=await checkBlocks([paused,paused,{...paused,stopReason:'private'}]);
  assert.match(result,/等待工具返回超时/);
  assert.doesNotMatch(result,/private/);
  assert.match(await checkBlocks([paused,{...paused,stopReason:'max_tokens'}]),/多种暂停/);
  assert.doesNotMatch(await checkBlocks([{...paused,type:'other'},{...paused,stopReason:'constructor'}]),/暂停原因/);
});
