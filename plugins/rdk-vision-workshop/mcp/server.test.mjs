import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { dispatch } from './server.mjs';
import { decodeJpeg } from './isp-codec.mjs';
import { guideCourse } from './guide.mjs';
import { plan } from './course.mjs';
import { studioConfig } from './studio-config.mjs';
import { startWorkbench } from './workbench.mjs';
import { writeWorkbenchState } from './workbench-state.mjs';
import { steps } from './steps.mjs';

const intro={group_and_target_identified:'目标与工位记录'};
const camera={plugin_tools_available:'工具检查',current_device_identity:'probe-id',fresh_camera_image:'image.png',original_snapshot:'baseline.json'};
const data={label_schema:'labels',grouped_split:'split',dataset_version:'dataset-sha'};
const baseline={baseline_images:'固定机位',baseline_raw:'raw-1',baseline_isp:'isp.png',baseline_render:'display.png'};
const own={run_id:'run-19',completed_checkpoint:'checkpoint',validation_prediction:'prediction',onnx_contract:'io',checker_report:'checker',calibration_manifest:'calibration',x5_model_hash:'sha256:'+'b'.repeat(64)};
const disconnected={vision_device_transport_failed:'observed-probe-unreachable'};
const running={id:'run-19',state:'running',receipt:'robogo-receipt'};
const external={...running,source:'external',state:'artifact_ready'};
const next=input=>guideCourse(plan,input);
const rpc=(name,args={})=>dispatch({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}});

test('station changes require the active workbench and the local session key',async t=>{
  let active=true;
  const changed=[];
  const view=await startWorkbench({elapsedMinutes:140},0,undefined,{stationKind:'original',
    isActiveStation:async()=>active,lastStation:async()=>false,
    stationActions:async action=>{changed.push(action);active=false;return 'http://127.0.0.1:1234/';}});
  t.after(()=>new Promise(resolve=>view.server.close(resolve)));
  const url=new URL(view.url);
  const route=new URL('/station/new',url);
  const headers={'X-Workshop-Session':url.hash.slice(1)};
  assert.equal((await fetch(route,{method:'POST'})).status,404);
  assert.equal((await fetch(route,{method:'POST',headers:{...headers,Origin:'http://example.invalid'}})).status,404);
  const attempts=await Promise.all([fetch(route,{method:'POST',headers}),fetch(route,{method:'POST',headers})]);
  assert.deepEqual(attempts.map(response=>response.status).sort(),[200,409]);
  assert.deepEqual(changed,['new']);
  const inactive=await fetch(new URL('/session',url),{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({patch:{elapsedMinutes:10}})});
  assert.equal((await inactive.json()).error,'station_inactive');
  assert.equal((await (await fetch(new URL('/session',url),{headers})).json()).resume.elapsedMinutes,140);
});

test('camera status reports the workbench binding and its blocked preflight before any capture',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workshop-camera-status-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const worker=fileURLToPath(new URL('./workbench-session.mjs',import.meta.url));
  const scope=createHash('sha256').update(worker+'|persistent-workbench').digest('hex').slice(0,32);
  const directory=join(root,scope);
  await mkdir(directory);
  let checks=0;
  const experimentId=randomUUID();
  const view=await startWorkbench({},0,{async preflight(binding,report) {
    assert.equal(binding.experimentId,experimentId);
    checks++;
    report('service',{status:'passed'});
    report('board',{status:'blocked',code:'vision_device_history_capacity'});
  }});
  t.after(()=>new Promise(resolve=>view.server.close(resolve)));
  await writeFile(join(directory,'session-learner-isp-v6'),view.url);
  const entry=fileURLToPath(new URL('./server.mjs',import.meta.url));
  async function cameraStatus() {
    const child=promisify(execFile)(process.execPath,[entry],{env:{...process.env,RDK_VISION_COURSE_SESSION_DIR:root}});
    child.child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'vision_course_camera_status'}})+'\n');
    const {stdout}=await child;
    const {result}=JSON.parse(stdout);
    assert.equal(result.isError,false);
    return JSON.parse(result.content[0].text);
  }
  const unbound=await cameraStatus();
  assert.deepEqual(unbound.cameraBinding,{source:'workbench',status:'unbound',experimentId:null});
  assert.equal(unbound.latestPreflight,null);
  view.update({camera:{experimentId}});
  const bound=await cameraStatus();
  assert.deepEqual(bound.cameraBinding,{source:'workbench',status:'bound',experimentId});
  assert.equal(bound.capture,undefined);
  assert.equal(bound.baselineRequested,false);
  assert.equal(checks,0);
  const url=new URL(view.url);
  const response=await fetch(new URL('/camera/preflight',url),{method:'POST',body:'{}',
    headers:{'X-Workshop-Session':url.hash.slice(1),'Content-Type':'application/json'}});
  assert.equal(response.status,202);
  const blocked=await cameraStatus();
  assert.deepEqual(blocked.cameraBinding,bound.cameraBinding);
  assert.equal(blocked.latestPreflight.checks.board.code,'vision_device_history_capacity');
  assert.equal(blocked.latestPreflight.checks.frame.status,'waiting');
  assert.equal(checks,1);
});

test('Studio chat uses same-group evidence to register and run an offline calibration',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workshop-chat-calibration-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const worker=fileURLToPath(new URL('./workbench-session.mjs',import.meta.url));
  const scope=createHash('sha256').update(worker+'|persistent-workbench').digest('hex').slice(0,32);
  const directory=join(root,scope);
  const experimentId=randomUUID(),taskId=randomUUID();
  const sourceSha256='f'.repeat(64),outputSha256='e'.repeat(64);
  const raw=Array.from({length:3},(_,index)=>({id:randomUUID(),hash:String(index).repeat(64),
    metadata:{scene:'遮光暗场',exposureUs:24000,gain:1.25}}));
  const calls=[];
  let task,finishRun;
  const waiting=new Promise(resolve=>{finishRun=resolve;});
  t.after(finishRun);
  const view=await startWorkbench({},0,{
    async calibration(binding,action,input,selectedTaskId) {
      assert.equal(binding.experimentId,experimentId);
      calls.push(action);
      if(action==='overview') return {engines:[{id:'ispstudio',available:true,sourceSha256}],
        samples:raw,frames:[],assets:[],tasks:task?[task]:[]};
      if(action==='create') {
        assert.deepEqual(input,{operation:'blc',engine:'ispstudio',inputs:raw.map(sample=>({
          sampleId:sample.id,capture:{target:'lens_covered_dark',source:'recorded-camera-artifact',
            preprocessing:'sensor_raw_unprocessed',sensorMode:'mode1',exposureUs:24000,analogGain:1.25,lightBlocked:true},
        }))});
        task={id:taskId,operation:'blc',engine:'ispstudio',engineSourceSha256:sourceSha256,status:'queued',
          inputs:input.inputs.map(({sampleId,capture})=>({artifactId:sampleId,capture})),options:{}};
        return {task};
      }
      assert.equal(selectedTaskId,taskId);
      if(action==='task') return {task};
      if(action==='run') {
        await waiting;
        task={...task,status:'completed'};
        return {task};
      }
      if(action==='result') return {result:{operation:'blc',executor:'cpu-offline-ispstudio',
        algorithm:{sourceSha256},outputSha256,parameters:{method:'blc',values:{R:80,Gr:81,Gb:82,B:83}},
        hardwareVerification:'unverified',qualityVerification:'unverified'}};
      if(action==='apply_plan') return {plan:{taskId,operation:'blc',status:'sdk_mapping_required',
        mappingAvailability:'unavailable',writesDevice:false,hardwareVerification:'unverified',qualityVerification:'unverified'}};
      assert.fail('unexpected calibration action '+action);
    },
  });
  t.after(()=>new Promise(resolve=>view.server.close(resolve)));
  await mkdir(directory);
  const version=plan.classroomId?'v7-'+plan.classroomId:'v6';
  await writeFile(join(directory,'session-learner-isp-'+version),view.url);
  const entry=fileURLToPath(new URL('./server.mjs',import.meta.url));
  async function call(name,args,isError=false,extraEnv={}) {
    const child=promisify(execFile)(process.execPath,[entry],{env:{...process.env,RDK_VISION_COURSE_SESSION_DIR:root,...extraEnv}});
    child.child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})+'\n');
    const {result}=JSON.parse((await child).stdout);
    assert.equal(result.isError,isError,result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const status=(args={},isError)=>call('vision_course_calibration_status',args,isError);
  const write=(args,isError)=>call('vision_course_calibration',{experimentId,...args},isError);
  assert.equal((await status()).status,'camera_binding_required');
  view.update({camera:{experimentId}});
  const available=await status();
  assert.equal(available.cameraBinding.experimentId,experimentId);
  assert.equal(available.engines[0].sourceSha256,sourceSha256);
  assert.equal(available.counts.rawSamples,3);
  assert.equal(new URL(available.url).searchParams.get('panel'),'calibration');
  assert.deepEqual(calls,['overview']);
  const create={action:'create_dark',sampleIds:raw.map(sample=>sample.id),sensorMode:'mode1'};
  assert.equal((await write(create,true)).error,'vision_calibration_blocked_light_dark_capture_required');
  assert.equal((await write({...create,darkConfirmed:true,sampleIds:[...create.sampleIds.slice(0,2),randomUUID()]},true)).error,
    'camera_calibration_sample_unavailable');
  assert.equal((await write({...create,darkConfirmed:true,experimentId:randomUUID()},true)).error,'camera_binding_invalid');
  assert.equal((await write({...create,darkConfirmed:true})).task.status,'queued');
  assert.equal((await write({...create,darkConfirmed:true,sampleIds:[...create.sampleIds].reverse()})).reused,true);
  assert.equal(calls.filter(action=>action==='create').length,1);
  const run={action:'run',taskId};
  assert.equal((await write(run)).pendingRequest.status,'submitting');
  assert.equal((await write(run)).pendingRequest.status,'submitting');
  assert.equal(calls.filter(action=>action==='run').length,1);
  finishRun();
  assert.equal((await status({action:'task',experimentId,taskId})).task.status,'completed');
  assert.equal((await write(run)).task.status,'completed');
  assert.equal(calls.filter(action=>action==='run').length,1);
  const {result}=await status({action:'result',experimentId,taskId});
  assert.equal(result.outputSha256,outputSha256);
  assert.deepEqual(result.values,{R:80,Gr:81,Gb:82,B:83});
  assert.equal(result.qualityVerification,'unverified');
  const mediaDir=join(root,'studio-media');
  const previewed=await call('vision_course_calibration_status',{action:'result',experimentId,taskId},false,{RDK_VISION_COURSE_STUDIO_MEDIA_DIR:mediaDir});
  assert.equal(previewed.__type,'studio_local_preview');
  assert.equal(previewed.calibrationPreview,'ready');
  assert.match(previewed.imageUrl,/^\/api\/local-files\/workshop-photo-[a-f0-9]{64}\.png$/);
  const pngFile=await readFile(join(mediaDir,previewed.imageUrl.slice('/api/local-files/'.length)));
  assert.ok(pngFile.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')));
  assert.equal((await status({action:'apply_plan',experimentId,taskId})).plan.writesDevice,false);
  assert.equal((await write({action:'apply',taskId},true)).error,'camera_calibration_invalid');
  assert.equal(studioConfig().mcpServers['rdk-vision-workshop'].permissions.tools.vision_course_calibration_status,'readonly');
  assert.equal(studioConfig().mcpServers['rdk-vision-workshop'].permissions.tools.vision_course_calibration,'approval');
});

test('Studio previews only the requested archived photo and preserves it after a failed retake',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workshop-chat-photo-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const worker=fileURLToPath(new URL('./workbench-session.mjs',import.meta.url));
  const scope=createHash('sha256').update(worker+'|persistent-workbench').digest('hex').slice(0,32);
  const directory=join(root,scope);
  const mediaDir=join(root,'agent-downloads');
  const experimentId=randomUUID();
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcX8AAAAASUVORK5CYII=','base64');
  const photo={id:randomUUID(),mimeType:'image/png',byteLength:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex')};
  let complete,fail=false,corrupt=false;
  const captureWait=new Promise(resolve=>{complete=resolve;});
  const view=await startWorkbench({camera:{experimentId}},0,{
    async capture() {
      if(fail) throw new Error('camera_service_error');
      await captureWait;
      return photo;
    },
    async captureFile(binding,kind,asset) {
      assert.equal(binding.experimentId,experimentId);
      assert.equal(kind,'photo');
      assert.deepEqual(asset,photo);
      return {type:photo.mimeType,bytes:corrupt?Buffer.alloc(bytes.length):bytes};
    },
  });
  t.after(()=>new Promise(resolve=>view.server.close(resolve)));
  await mkdir(directory);
  await writeFile(join(directory,'session-learner-isp-v6'),view.url);
  const entry=fileURLToPath(new URL('./server.mjs',import.meta.url));
  async function call(name,args,dir=mediaDir) {
    const child=promisify(execFile)(process.execPath,[entry],{env:{...process.env,
      RDK_VISION_COURSE_SESSION_DIR:root,RDK_VISION_COURSE_STUDIO_MEDIA_DIR:dir}});
    child.child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})+'\n');
    const {result}=JSON.parse((await child).stdout);
    assert.equal(result.isError,false);
    return JSON.parse(result.content[0].text);
  }
  const status=(photoRequestId,dir)=>call('vision_course_camera_status',{photoRequestId},dir);
  const first=await call('vision_course_camera',{action:'photo'});
  const id=first.capture.photoRequestId;
  assert.equal((await status(id)).photoPreview,'pending');
  complete();
  const delivered=await status(id);
  assert.equal(delivered.photoPreview,'ready');
  assert.equal(delivered.__type,'studio_local_preview');
  assert.equal(delivered.fileName,'相机实拍.png');
  const savedFile='workshop-photo-'+photo.sha256+'.png';
  assert.equal(delivered.imageUrl,'/api/local-files/'+savedFile);
  assert.deepEqual(await readFile(join(mediaDir,savedFile)),bytes);
  assert.equal((await status(id,'')).photoPreview,'studio_media_unavailable');
  corrupt=true;
  assert.equal((await status(id)).photoPreview,'preview_unavailable');
  fail=true;
  const second=await call('vision_course_camera',{action:'photo'});
  assert.notEqual(second.capture.photoRequestId,id);
  assert.equal((await status(id)).photoPreview,'request_changed');
  const failed=await status(second.capture.photoRequestId);
  assert.equal(failed.photoPreview,'capture_failed');
  assert.equal(failed.imageUrl,undefined);
  assert.deepEqual(await readFile(join(mediaDir,savedFile)),bytes);
});

test('Studio serves a selected ISP pair and a verified detection frame with its scores',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workshop-chat-evidence-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const entry=fileURLToPath(new URL('./server.mjs',import.meta.url));
  const worker=fileURLToPath(new URL('./workbench-session.mjs',import.meta.url));
  const scope=createHash('sha256').update(worker+'|persistent-workbench').digest('hex').slice(0,32);
  const directory=join(root,scope);
  const mediaDir=join(root,'agent-downloads');
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  const experimentId=randomUUID();
  const model='a'.repeat(64),original='b'.repeat(64),changed='c'.repeat(64);
  const photos=[Buffer.from('archived-before'),Buffer.from('archived-after')];
  const [before,after]=photos.map((bytes,index)=>({id:randomUUID(),mimeType:'image/png',byteLength:bytes.length,
    sha256:digest(bytes),tuningHash:index?changed:original}));
  const pair={number:1,before,after,beforeReadback:{hash:original}};
  const resume={camera:{experimentId},evidence:{x5_model_hash:'sha256:'+model}};
  const stateFile=join(root,'state.json');
  writeWorkbenchState(stateFile,{resume,submission:'idle',cameraIsp:{experimentId,
    rounds:[{...pair,gammaReadback:{hash:changed}}],
    adjustments:[{...pair,label:'曝光时间',beforeValue:30,afterValue:24,unit:'ms',afterReadback:{hash:changed}}]}});
  const jpeg=Buffer.from([0xff,0xd8,0xff,0xd9]);
  const report={schema:'rdk.vision-course-board.v1',classes:['park','qrcode','obstacle'],status:'completed',modelSha256:model,tuningHash:changed,
    frames:[{file:'frame-00001.jpg',phase:'after',modelSha256:model,tuningHash:changed,sdkTimestampNs:'101',
      imageSha256:digest(jpeg),forwardMs:32,detections:[{class:'obstacle',score:0.91},{class:'obstacle',score:0.8}]}]};
  const old=process.env.RDK_VISION_COURSE_BOARD_ARCHIVE;
  process.env.RDK_VISION_COURSE_BOARD_ARCHIVE=root;
  t.after(()=>{if(old===undefined) delete process.env.RDK_VISION_COURSE_BOARD_ARCHIVE;else process.env.RDK_VISION_COURSE_BOARD_ARCHIVE=old;});
  let corruptAfter=false;
  const view=await startWorkbench(resume,0,{async captureFile(binding,kind,asset) {
    assert.equal(binding.experimentId,experimentId);
    assert.equal(kind,'isp');
    return {type:'image/png',bytes:asset.id===before.id?photos[0]:corruptAfter?photos[0]:photos[1]};
  }},{stateFile});
  t.after(()=>new Promise(resolve=>view.server.close(resolve)));
  await mkdir(directory);
  await writeFile(join(directory,'session-learner-isp-v6'),view.url);
  async function call(name,args={}) {
    const child=promisify(execFile)(process.execPath,[entry],{env:{...process.env,
      RDK_VISION_COURSE_SESSION_DIR:root,RDK_VISION_COURSE_STUDIO_MEDIA_DIR:mediaDir}});
    child.child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})+'\n');
    const {result}=JSON.parse((await child).stdout);
    assert.equal(result.isError,false);
    return JSON.parse(result.content[0].text);
  }
  const gamma=await call('vision_course_isp_status',{round:1});
  assert.equal(gamma.ispPreview,'ready');
  assert.match(gamma.comparison.caption,/Gamma.*cccccccccccc/);
  assert.deepEqual(await readFile(join(mediaDir,gamma.imageUrl.split('/').at(-1))),photos[0]);
  assert.deepEqual(await readFile(join(mediaDir,gamma.comparison.imageUrl.split('/').at(-1))),photos[1]);
  const learner=await call('vision_course_isp_status',{trial:1});
  assert.match(learner.comparison.caption,/曝光时间 30 → 24 ms/);
  assert.equal((await call('vision_course_isp_status',{round:2})).ispPreview,'no_verified_pair');
  corruptAfter=true;
  const corrupt=await call('vision_course_isp_status',{round:1});
  assert.equal(corrupt.ispPreview,'preview_unavailable');
  assert.equal(corrupt.imageUrl,undefined);
  assert.equal((await call('vision_course_detection_status')).error,'board_receipt_pending');
  await writeFile(join(root,'receipt.json'),JSON.stringify(report));
  await writeFile(join(root,'frame-00001.jpg'),jpeg);
  const result=await call('vision_course_detection_status');
  assert.equal(result.detectionPreview,'ready');
  assert.match(result.fileName,/obstacle × 2（最高 91\.0%）/);
  assert.equal(result.frame.sdkTimestampNs,'101');
  assert.deepEqual(await readFile(join(mediaDir,result.imageUrl.split('/').at(-1))),jpeg);
  await writeFile(join(root,'frame-00001.jpg'),photos[0]);
  assert.equal((await call('vision_course_detection_status')).detectionPreview,'preview_unavailable');
});

test('Feishu clock is contiguous, with early submission overlapping baseline and a separate deployment cutoff',()=>{
  assert.equal(plan.totalMinutes,180);
  assert.deepEqual(plan.deadlines,{submitStart:45,submitBy:50,runCheckpoint:120,deployAt:130,deliverAt:160,perBoardMinutes:2});
  assert.equal(plan.schedule.at(-1).end,180);
  for (let k=1;k<plan.schedule.length;k++) assert.equal(plan.schedule[k-1].end,plan.schedule[k].start);
  assert.equal(plan.parallel.find(s=>s.id==='train').start,plan.schedule.find(s=>s.id==='baseline').start);
  assert.deepEqual(plan.training.classes,['park','qrcode','obstacle']);
});

test('submits once during baseline, then advances with the original run running in the background',()=>{
  const evidence={...intro,...camera,...data};
  assert.equal(next({elapsedMinutes:40,evidence}).nextStep.stageId,'baseline');
  assert.equal(next({elapsedMinutes:45,evidence:{...evidence,...baseline}}).nextStep.stageId,'train');
  const runningResult=next({elapsedMinutes:49,evidence:{...evidence,...baseline},run:running});
  assert.equal(runningResult.nextStep.stageId,'formats');
  assert.equal(runningResult.training.state,'running');
  assert.equal(runningResult.resume.evidence.run_id,'run-19');
  const gamma=next({elapsedMinutes:68,evidence:{...runningResult.resume.evidence,format_observation:'RAW formats'},run:running});
  assert.equal(gamma.nextStep.stageId,'gamma_demo');
  assert.equal(gamma.training.id,'run-19');
  assert.throws(()=>next({evidence:{run_id:'different-run'},run:running}),/run_receipt_mismatch/);
});

test('samples carry an explicit RAW gap, and personal blind review follows tea break',()=>{
  const evidence={...intro,...camera,...baseline,format_observation:'Formats',gamma_decision:'保留原值',gamma_readback:'Getter',
    gamma_fresh_frame:'B.png',trial_readback:'Getter 2',trial_fresh_frame:'B2.png',trial_decision:'看不出改善'};
  delete evidence.baseline_raw;
  assert.deepEqual(next({elapsedMinutes:42,evidence}).nextStep.requiredEvidence.map(x=>x.key),['baseline_raw']);
  evidence.baseline_raw_sample='相机 RAW 实采受阻，样例 RAW-1';
  assert.equal(next({elapsedMinutes:105,evidence,run:running}).nextStep.stageId,'break');
  const blind=next({elapsedMinutes:110,evidence,run:running});
  assert.equal(blind.nextStep.stageId,'blind');
  assert.ok(blind.completion.unfinished.includes('本人 Bayer RAW 实采'));
  assert.equal(next({elapsedMinutes:115,evidence:{...evidence,blind_review:'原始'},run:running}).nextStep.stageId,'reproduce');
});

test('at the deployment deadline, A needs completed own artifacts, B requires a preset, C records a demo',()=>{
  const evidence={...intro,...camera,...data,...own,preset_model:'class sha256:'+'a'.repeat(64)};
  const route=next({elapsedMinutes:130,evidence,run:running});
  assert.equal(route.nextStep.stageId,'route');
  assert.equal(route.routing.recommended,'B');
  assert.equal(route.routing.choices[0].available,false);
  const ready=next({elapsedMinutes:130,evidence,run:external});
  assert.equal(ready.routing.recommended,'A');
  const late=next({elapsedMinutes:130,evidence:intro,blockers:disconnected});
  assert.equal(late.routing.recommended,'C');
  const demo=next({elapsedMinutes:135,evidence:{...intro,demo_reference:'approved-demo.mp4',demo_viewed:'viewing-notes'},
    blockers:disconnected,path:'C'});
  assert.equal(demo.nextStep.requiredEvidence[0].key,'device_unused');
  assert.equal(demo.completion.learnerBoardEvidenceRecorded,false);
});

test('11:30 preflight stays visible during ISP and route selection opens at 11:40',async()=>{
  const fill=id=>Object.fromEntries(steps[id].fields.map(key=>[key,'receipt']));
  const evidence={...intro,...camera,...baseline,...data,...fill('formats'),...fill('gamma_demo'),...fill('gamma_trial'),...fill('blind')};
  const late={...running,etaMinute:150,checkedAtMinute:120};
  const checking=next({elapsedMinutes:120,evidence,run:late});
  assert.equal(checking.nextStep.stageId,'reproduce');
  assert.equal(checking.training.preflight,'prepare_backup');
  assert.equal(checking.training.etaMinute,150);
  assert.equal(checking.routing.eligible,false);
  assert.equal(next({elapsedMinutes:120,evidence,run:running}).training.preflight,'due');
  const ready={...evidence,...own,...fill('reproduce')};
  const before=next({elapsedMinutes:129,evidence:ready,run:external});
  assert.equal(before.nextStep.stageId,'await_route');
  assert.equal(before.routing.eligible,false);
  const view=await startWorkbench(before.resume);
  try {
    assert.throws(()=>view.update({path:'A'}),/route_not_open/);
    assert.equal(view.update({elapsedMinutes:130,path:'A'}).resume.path,'A');
  } finally {await new Promise(resolve=>view.server.close(resolve));}
});

test('original Studio resume retains real software records and invalidates fresh device evidence',()=>{
  const r=next({evidence:{...intro,...camera,...data,...own,live_detections:'old-picture'},blockers:disconnected});
  assert.equal(r.nextStep.stageId,'connect');
  assert.equal(r.resume.evidence.x5_model_hash,own.x5_model_hash);
  assert.equal(r.resume.evidence.original_snapshot,camera.original_snapshot);
  assert.ok(r.evidenceToRecheck.includes('live_detections'));
  assert.ok(!Object.hasOwn(r.resume.evidence,'fresh_camera_image'));
  const restoring=next({elapsedMinutes:160,evidence:{...intro,...camera,...own,restoration_and_release:'old'},
    blockers:{recovery_unconfirmed:'failed-restore'},path:'A'});
  assert.equal(restoring.nextStep.kind,'recovery');
  assert.equal(restoring.completion.recoveryConfirmedInRecord,false);
});

test('running the model and finding the target are independent, and preset evidence stays separate',()=>{
  const fill=id=>Object.fromEntries(steps[id].fields.map(key=>[key,'fixture']));
  const evidence={...intro,...camera,...own,...fill('reproduce'),...fill('deploy'),...fill('live'),
    board_model_hash:own.x5_model_hash,inference_result:'运行成功',target_result:'未检出',preset_model:'备用 .bin'};
  assert.equal(next({elapsedMinutes:145,evidence,path:'A',run:external}).completion.learnerBoardEvidenceRecorded,true);
  const {independent_readback,...withoutReproduction}=evidence;
  const technicalRun=next({elapsedMinutes:145,evidence:withoutReproduction,path:'A',run:external}).completion;
  assert.equal(technicalRun.modelChainEvidenceRecorded,true);
  assert.equal(technicalRun.lessonEvidenceComplete,false);
  assert.ok(technicalRun.unfinished.includes('重载自己的 tuning'));
  assert.ok(!technicalRun.unfinished.includes('本工位部署与实时检测'));
  assert.equal(next({elapsedMinutes:145,evidence,path:'B'}).completion.learnerBoardEvidenceRecorded,false);
  const unobserved={...evidence,target_result:'未验证'};
  const pending=next({elapsedMinutes:145,evidence:unobserved,path:'A',run:external});
  assert.equal(pending.completion.learnerBoardEvidenceRecorded,false);
  assert.ok(pending.nextStep.requiredEvidence.some(row=>row.key==='target_result'));
  const failed={...evidence,inference_result:'运行失败',target_result:'未验证'};
  assert.equal(next({elapsedMinutes:145,evidence:failed,path:'A'}).completion.learnerBoardEvidenceRecorded,false);
  assert.throws(()=>next({evidence:{...failed,target_result:'未检出'}}),/invalid_detection_results/);
});

test('native MCP validates inputs and exposes the workbench through its registered loopback route',async()=>{
  const bad=await rpc('vision_course_next',{passed:true});
  assert.equal(bad.result.isError,true);
  const step=JSON.parse((await rpc('vision_course_stage',{stageId:'live'})).result.content[0].text).stage;
  assert.ok(step.requiredEvidence.some(k=>k.key==='tuning_in_detection_pipeline'));
  const policy=studioConfig().mcpServers['rdk-vision-workshop'].permissions;
  assert.equal(policy.tools.vision_course_view,'readonly');
  assert.equal(policy.tools.vision_course_camera,'approval');
  assert.equal(policy.tools.vision_course_camera_status,'readonly');
  assert.equal(policy.tools.vision_course_preflight,'readonly');
  const invalidPreflight=await rpc('vision_course_preflight',{run:'yes'});
  assert.equal(invalidPreflight.result.isError,true);
  assert.equal(policy.default,'deny');
  const view=await startWorkbench({evidence:intro,elapsedMinutes:130});
  try {
    const url=new URL(view.url);
    assert.equal(url.hostname,'127.0.0.1');
    const generic=await (await fetch(new URL('/course.json',url))).json();
    assert.ok(!generic.resume);
    const selected=new URL('/course.json',url);
    selected.searchParams.set('view',url.hash.slice(1));
    const actual=await (await fetch(selected)).json();
    assert.equal(actual.resume.elapsedMinutes,130);
    assert.match(await (await fetch(url)).text(),/从相机出图到板端检测/);
    const endpoint=new URL('/session',url);
    assert.equal((await fetch(endpoint)).status,404);
    const headers={'X-Workshop-Session':url.hash.slice(1),'Content-Type':'application/json'};
    view.update({run:running});
    const sync=await(await fetch(endpoint,{headers})).json();
    assert.equal(sync.revision,1);
    assert.equal(sync.resume.run.id,running.id);
    const recorded=await fetch(endpoint,{headers,method:'POST',body:JSON.stringify({patch:{evidence:{preset_model:'来源与哈希'}}})});
    assert.equal((await recorded.json()).revision,2);
    assert.equal(view.read().resume.evidence.preset_model,'来源与哈希');
    assert.throws(()=>view.update({run:{...running,id:'other-run'}}),/run_receipt_mismatch/);
    assert.equal((await fetch(endpoint,{headers:{...headers,Origin:'https://other.example'},method:'POST',body:'{}'})).status,405);
  } finally {await new Promise(resolve=>view.server.close(resolve));}
});

test('the chat browser link and CLI reuse the open classroom without altering progress',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workshop-classroom-link-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const worker=fileURLToPath(new URL('./workbench-session.mjs',import.meta.url));
  const scope=createHash('sha256').update(worker+'|persistent-workbench').digest('hex').slice(0,32);
  const directory=join(root,scope);
  await mkdir(directory);
  const view=await startWorkbench({elapsedMinutes:25});
  t.after(()=>new Promise(resolve=>view.server.close(resolve)));
  const version=plan.classroomId?'v7-'+plan.classroomId:'v6';
  await writeFile(join(directory,'session-learner-isp-'+version),view.url);

  const entry=fileURLToPath(new URL('./server.mjs',import.meta.url));
  const env={...process.env,RDK_VISION_COURSE_SESSION_DIR:root};
  const exec=promisify(execFile);
  async function open(args) {
    const child=exec(process.execPath,[entry],{env});
    child.child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'vision_course_view',arguments:args}})+'\n');
    const {result}=JSON.parse((await child).stdout);
    return {isError:result.isError,...JSON.parse(result.content[0].text)};
  }

  const original=view.read();
  const browser=await open({presentation:'browser'});
  assert.equal(browser.isError,false);
  assert.equal(browser.url,view.url);
  assert.equal(browser.browserLink,`[打开课堂工作台（本机浏览器）](${view.url})`);
  assert.equal(browser.openInStudio,undefined);
  const studio=await open({presentation:'studio'});
  assert.deepEqual(studio.openInStudio,{url:view.url,target:'local'});
  assert.equal(studio.browserLink,browser.browserLink);
  const byDefault=await open({});
  assert.equal(byDefault.openInStudio,undefined);
  assert.equal(byDefault.browserLink,browser.browserLink);
  assert.equal(byDefault.studioNavigation,undefined);
  assert.equal((await open({presentation:'unknown'})).isError,true);
  // Inside Studio (the host injects the media dir) the default also opens the right-hand panel.
  const mediaDir=join(root,'media');
  await mkdir(mediaDir);
  async function openInStudio(args) {
    const child=exec(process.execPath,[entry],{env:{...env,RDK_VISION_COURSE_STUDIO_MEDIA_DIR:mediaDir}});
    child.child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'vision_course_view',arguments:args}})+'\n');
    const {result}=JSON.parse((await child).stdout);
    return {isError:result.isError,...JSON.parse(result.content[0].text)};
  }
  const panel=await openInStudio({});
  assert.deepEqual(panel.studioNavigation,{url:view.url,target:'local'});
  assert.deepEqual(panel.openInStudio,{url:view.url,target:'local'});
  assert.equal(panel.browserLink,browser.browserLink);
  assert.match(panel.instruction,/不要再调用 studio_open_url/);
  const linkOnly=await openInStudio({presentation:'browser'});
  assert.equal(linkOnly.studioNavigation,undefined);
  assert.equal(linkOnly.openInStudio,undefined);
  assert.equal(linkOnly.browserLink,browser.browserLink);
  const cli=await exec(process.execPath,[entry,'--classroom-link'],{env});
  assert.equal(cli.stdout.trim(),view.url);
  assert.deepEqual(view.read(),original);
});

test('inside Studio the example tool publishes the selected view and reports honestly what was generated',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workshop-isp-view-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const mediaDir=join(root,'media');
  await mkdir(mediaDir);
  const entry=fileURLToPath(new URL('./server.mjs',import.meta.url));
  const env={...process.env,RDK_VISION_COURSE_SESSION_DIR:root,RDK_VISION_COURSE_STUDIO_MEDIA_DIR:mediaDir};
  const exec=promisify(execFile);
  async function call(name,args) {
    const child=exec(process.execPath,[entry],{env});
    child.child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})+'\n');
    const {result}=JSON.parse((await child).stdout);
    return {isError:result.isError,receipt:JSON.parse(result.content[0].text),content:result.content};
  }
  // Unchanged Gamma returns the baseline only: no comparison may be claimed.
  const unchanged=await call('vision_course_isp_example',{scene:'chart'});
  assert.equal(unchanged.isError,false);
  assert.deepEqual(unchanged.receipt.comparison,{generated:false,reason:'gamma_unchanged',layout:'baseline_only'});
  assert.equal(unchanged.content.some(item=>item.type==='image'),false);
  // view:"tuned" publishes the tuned single frame as the Studio card instead of the composite.
  const tuned=await call('vision_course_isp_example',{scene:'lowlight',action:'auto',goal:'提亮暗部',view:'tuned'});
  assert.equal(tuned.isError,false);
  assert.equal(tuned.receipt.previewView,'tuned');
  assert.equal(tuned.receipt.__type,'studio_local_preview');
  assert.match(tuned.receipt.fileName,/调优结果/);
  const published=await readFile(join(mediaDir,tuned.receipt.imageUrl.split('/').at(-1)));
  assert.equal(published[0],0xff);
  assert.equal(published[1],0xd8);
  assert.deepEqual(tuned.receipt.comparison,{generated:true,layout:'before_top_after_bottom'});
  const exported=await call('vision_course_isp_example',{scene:'lowlight',action:'auto',goal:'提亮暗部',
    outputPath:join(root,'tuned.jpg'),compareOutputPath:join(root,'compare.jpg')});
  assert.equal(exported.receipt.savedOutput.kind,'tuned');
  assert.equal(exported.receipt.savedCompare.kind,'comparison');
  assert.deepEqual(exported.receipt.savedCompare.dimensions,[840,1004]);
  // view only exists for the 10-parameter mode; the exact-Gamma mode rejects it instead of ignoring it.
  assert.equal((await call('vision_course_isp_example',{scene:'chart',view:'tuned'})).isError,true);
});

test('inside Studio the first look at an example is the original alone, kept as the first version that undo returns to',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workshop-isp-load-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const mediaDir=join(root,'media');
  await mkdir(mediaDir);
  const entry=fileURLToPath(new URL('./server.mjs',import.meta.url));
  const env={...process.env,RDK_VISION_COURSE_SESSION_DIR:root,RDK_VISION_COURSE_STUDIO_MEDIA_DIR:mediaDir};
  const exec=promisify(execFile);
  async function call(name,args) {
    const child=exec(process.execPath,[entry],{env});
    child.child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})+'\n');
    const {result}=JSON.parse((await child).stdout);
    return {isError:result.isError,receipt:JSON.parse(result.content[0].text)};
  }
  const load=await call('vision_course_isp_example',{scene:'lowlight',action:'load'});
  assert.equal(load.isError,false);
  assert.equal(load.receipt.mode,'load');
  assert.equal(load.receipt.previewView,'before');
  assert.equal(load.receipt.__type,'studio_local_preview');
  assert.match(load.receipt.fileName,/调前原图/);
  assert.deepEqual(load.receipt.comparison,{generated:false,layout:'baseline_only',reason:'original_only'});
  assert.equal(load.receipt.practiceRecorded,true);
  assert.equal(load.receipt.historyCount,1);
  assert.equal(load.receipt.canUndo,false);
  const published=decodeJpeg(await readFile(join(mediaDir,load.receipt.imageUrl.split('/').at(-1))));
  assert.deepEqual([published.width,published.height],[840,472]);
  // The auto round that follows is the second version; undo returns to the original's defaults.
  const auto=await call('vision_course_isp_auto',{scene:'lowlight',goal:'提亮暗部'});
  assert.equal(auto.receipt.historyCount,2);
  assert.equal(auto.receipt.canUndo,true);
  assert.deepEqual(auto.receipt.comparison,{generated:true,layout:'before_top_after_bottom'});
  const undone=await call('vision_course_isp_example',{action:'undo'});
  assert.equal(undone.isError,false);
  assert.equal(undone.receipt.restored.historyCount,1);
  assert.equal(undone.receipt.restored.params.sharpness,0);
  // Asking for the original again keeps that version instead of adding one.
  const again=await call('vision_course_isp_example',{action:'load'});
  assert.equal(again.isError,false);
  assert.equal(again.receipt.workbenchKeepsCurrentVersion,true);
  assert.equal(again.receipt.historyCount,1);
  // Both tools say which comes first.
  const tools=await dispatch({jsonrpc:'2.0',id:1,method:'tools/list'});
  const example=tools.result.tools.find(item=>item.name==='vision_course_isp_example');
  assert.ok(example.inputSchema.properties.action.enum.includes('load'));
  assert.match(example.description,/第一次打开某张示例图或图片时先传 action:"load"/);
  const autoTool=tools.result.tools.find(item=>item.name==='vision_course_isp_auto');
  assert.match(autoTool.description,/第一次打开示例图先用 vision_course_isp_example 的 action:"load" 只给原图/);
  assert.doesNotMatch(autoTool.description,/首选工具/);
});

test('ISP advice keeps the current Gamma and history until the candidate is applied',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workshop-isp-advice-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const worker=fileURLToPath(new URL('./workbench-session.mjs',import.meta.url));
  const scope=createHash('sha256').update(worker+'|persistent-workbench').digest('hex').slice(0,32);
  const directory=join(root,scope);
  await mkdir(directory);
  const view=await startWorkbench({},0);
  t.after(()=>new Promise(resolve=>view.server.close(resolve)));
  const version=plan.classroomId?'v7-'+plan.classroomId:'v6';
  await writeFile(join(directory,'session-learner-isp-'+version),view.url);
  view.syncPractice({scene:'chart',mode:'gamma',gamma:0.85,source:'ui'});

  const entry=fileURLToPath(new URL('./server.mjs',import.meta.url));
  async function call(args) {
    const child=promisify(execFile)(process.execPath,[entry],{env:{...process.env,
      RDK_VISION_COURSE_SESSION_DIR:root,RDK_VISION_COURSE_STUDIO_MEDIA_DIR:''}});
    child.child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'vision_course_isp_example',arguments:args}})+'\n');
    return JSON.parse((await child).stdout).result;
  }
  const initial=view.readPractice();
  const current=JSON.parse((await call({action:'inspect'})).content[0].text);
  assert.equal(current.practiceMode,'gamma');
  assert.deepEqual(current.currentParameters,{gamma:0.85});
  const result=await call({action:'recommend',scene:'lowlight',goal:'提亮暗部，保护高光'});
  assert.equal(result.isError,false);
  assert.equal(result.content.length,1);
  const advice=JSON.parse(result.content[0].text);
  assert.equal(advice.applied,false);
  assert.ok(advice.autoSolver.diagnosedDefects.length);
  assert.ok(advice.candidateMetrics.after.darkPct < advice.candidateMetrics.before.darkPct);
  assert.deepEqual(view.readPractice(),initial);
  assert.equal((await call({action:'recommend',scene:'lowlight',outputPath:join(root,'unexpected.jpg')})).isError,true);
  const applied=await call({action:'tune',scene:'lowlight',...advice.parameters});
  assert.equal(applied.isError,false);
  assert.deepEqual(view.readPractice().state.params,advice.parameters);
  assert.equal(view.readPractice().historyCount,initial.historyCount+1);
});

test('classroom Gamma example previews the same chart without opening a camera session', async t=>{
  const directory=await mkdtemp(join(tmpdir(),'workshop-isp-example-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const entry=fileURLToPath(new URL('./server.mjs',import.meta.url));
  async function call(args, mediaDir='') {
    const child=promisify(execFile)(process.execPath,[entry],{env:{...process.env,
      RDK_VISION_COURSE_SESSION_DIR:join(directory,'session'),
      RDK_VISION_COURSE_STUDIO_MEDIA_DIR:mediaDir}});
    child.child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'vision_course_isp_example',arguments:args}})+'\n');
    return JSON.parse((await child).stdout).result;
  }
  const initial=await call({});
  const status=JSON.parse(initial.content[0].text);
  assert.equal(status.source,'synthetic_course_chart');
  assert.equal(status.deviceUsed,false);
  assert.equal(status.gamma,1);
  assert.equal(initial.content.length,2);
  const adjusted=await call({gamma:0.8});
  assert.equal(adjusted.content[1].data,initial.content[1].data);
  assert.notEqual(adjusted.content[2].data,initial.content[1].data);
  const mediaDir=join(directory,'media');
  const studio=JSON.parse((await call({gamma:0.8},mediaDir)).content[0].text);
  assert.equal(studio.__type,'studio_local_preview');
  const preview=await readFile(join(mediaDir,studio.imageUrl.split('/').at(-1)));
  assert.deepEqual(preview.subarray(0,8),Buffer.from([137,80,78,71,13,10,26,10]));
  assert.equal(preview.readUInt32BE(16),840);
  assert.equal(preview.readUInt32BE(20),600);
  const studioRepeat=JSON.parse((await call({gamma:0.8},mediaDir)).content[0].text);
  assert.deepEqual(await readFile(join(mediaDir,studioRepeat.imageUrl.split('/').at(-1))),preview);
  assert.equal((await call({gamma:0.83})).isError,true);
  assert.equal((await call({gamma:1.5})).isError,true);
  // Multi-scene representative ISP teaching suite + 24-ColorChecker publish crisp JPEG previews
  assert.deepEqual(status.availableScenes.map(item=>item.id),['lowlight','backlight','warm_wb','hazy','macro_detail','colorchecker','chart']);
  for(const [scene,gamma,expectedSource] of [
    ['lowlight',0.7,'isp_teaching_reference_scene'],
    ['backlight',0.7,'isp_teaching_reference_scene'],
    ['warm_wb',0.95,'isp_teaching_reference_scene'],
    ['hazy',1.25,'isp_teaching_reference_scene'],
    ['macro_detail',0.95,'isp_teaching_reference_scene'],
    ['colorchecker',0.8,'synthetic_studio_colorchecker'],
  ]) {
    const res=await call({scene,gamma});
    assert.equal(res.isError,false);
    const meta=JSON.parse(res.content[0].text);
    assert.equal(meta.scene,scene);
    assert.equal(meta.source,expectedSource);
    assert.equal(meta.deviceUsed,false);
    assert.equal(meta.gamma,gamma);
    assert.equal(res.content[1].mimeType,'image/jpeg');
    assert.equal(res.content[2].mimeType,'image/jpeg');
    const studioScene=JSON.parse((await call({scene,gamma},mediaDir)).content[0].text);
    assert.equal(studioScene.__type,'studio_local_preview');
    assert.match(studioScene.imageUrl,/\.jpg$/);
    const published=await readFile(join(mediaDir,studioScene.imageUrl.split('/').at(-1)));
    assert.equal(published[0],0xff);
    assert.equal(published[1],0xd8);
  }
  assert.equal((await call({scene:'unknown'})).isError,true);

  // Full 7-parameter natural-language ISP tuning: recommended preset, custom overrides, diagnostics, local imagePath + outputPath
  const wbRes=await call({scene:'warm_wb',preset:'recommended',goal:'把 2800K 暖黄桌面校正回中性白'},mediaDir);
  assert.equal(wbRes.isError,false);
  const wbMeta=JSON.parse(wbRes.content[0].text);
  assert.equal(wbMeta.__type,'studio_local_preview');
  assert.equal(wbMeta.mode,'lab');
  assert.equal(wbMeta.scene,'warm_wb');
  assert.equal(wbMeta.parameters.wbShift,-36);
  assert.equal(wbMeta.deviceUsed,false);
  assert.ok(wbMeta.metrics.after.meanSat<wbMeta.metrics.before.meanSat-30);
  assert.ok(Array.isArray(wbMeta.diagnostics)&&wbMeta.diagnostics.length>=1);
  const wbImg=await readFile(join(mediaDir,wbMeta.imageUrl.split('/').at(-1)));
  assert.equal(wbImg[0],0xff);assert.equal(wbImg[1],0xd8);

  const sharpRes=await call({scene:'macro_detail',preset:'over_sharpen_demo'});
  assert.equal(sharpRes.isError,false);
  const sharpMeta=JSON.parse(sharpRes.content[0].text);
  assert.equal(sharpMeta.parameters.sharpness,2);
  assert.ok(sharpMeta.metrics.delta.edgeSharpness>2);
  assert.ok(sharpMeta.diagnostics.some(msg=>msg.includes('锐度 USM')));

  // Local arbitrary user imagePath + outputPath export
  const sampleLocalPath=join(directory,'user-photo.jpg');
  const exportPath=join(directory,'user-photo-tuned.jpg');
  const sampleBytes=await readFile(new URL('../web/isp-example/hazy/gamma-20.jpg',import.meta.url));
  await writeFile(sampleLocalPath,sampleBytes);
  const localRes=await call({
    imagePath:sampleLocalPath,
    exposureEv:-0.1,gamma:1.2,brightness:-18,contrast:1.55,saturation:1.45,wbShift:-4,sharpness:0.5,
    goal:'本地起雾照片去灰并导出',outputPath:exportPath,
  },mediaDir);
  assert.equal(localRes.isError,false);
  const localMeta=JSON.parse(localRes.content[0].text);
  assert.equal(localMeta.source,'local_image_7param_isp_sim');
  assert.equal(localMeta.savedOutput.path,exportPath);
  assert.match(localMeta.savedOutput.sha256,/^[a-f0-9]{64}$/);
  assert.ok(localMeta.metrics.delta.edgeSharpness>2);
  const exported=await readFile(exportPath);
  assert.equal(exported[0],0xff);assert.equal(exported[1],0xd8);

  // Strict validation on invalid params and source conflicts
  assert.equal((await call({scene:'warm_wb',imagePath:sampleLocalPath})).isError,true);
  assert.equal((await call({scene:'warm_wb',wbShift:99})).isError,true);
  assert.equal((await call({scene:'warm_wb',sharpness:3})).isError,true);
  assert.equal((await call({imagePath:'/nonexistent/file.jpg',contrast:1.2})).isError,true);
  // No station or classroom state is created: the only trace is the chat's own 10-parameter rounds.
  const entries=await readdir(join(directory,'session'),{recursive:true,withFileTypes:true});
  assert.deepEqual(entries.filter(entry=>entry.isFile()).map(entry=>relative(join(directory,'session'),join(entry.parentPath,entry.name))).map(path=>path.replace(/^[^/]+\//,'')), ['chat-practice.json']);
});
