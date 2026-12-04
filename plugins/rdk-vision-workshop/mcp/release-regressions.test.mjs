import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtemp,readdir,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {plan} from './course.mjs';
import {classroomClock,classroomStep,guideCourse} from './guide.mjs';
import {createRoboGo,normalizeTrainingJob,trainingProfile} from './robogo.mjs';
import {steps} from './steps.mjs';
import {startWorkbench} from './workbench.mjs';
import {readWorkbenchState} from './workbench-state.mjs';
import {darkFrameMeans,decodeAwbCurve,decodeCcmMatrix} from '../web/calibration-exercise.mjs';
import {summarizeCalibration,validateCalibrationAction} from './calibration-chat.mjs';
import {renderCalibrationResultPng} from './calibration-visual.mjs';
import {createCameraSource} from './camera-source.mjs';
import {ispExample} from './isp-example.mjs';
import {dispatch} from './server.mjs';
import {storedZip} from '../web/zip.mjs';

const fill=(...ids)=>Object.fromEntries(ids.flatMap(id=>steps[id].fields).map(k=>[k,'fixture']));
const digest=value=>createHash('sha256').update(value).digest('hex');
const beforeTraining={elapsedMinutes:46,evidence:fill('intro','connect','baseline','data')};
const ownModel='1'.repeat(64);
const anotherModel='2'.repeat(64);
const run={id:'real-a-fixture',source:'robogo',state:'running',receipt:'fixture'};
const ready=(resume)=>guideCourse(plan,resume).routing.choices.find(p=>p.id==='A').available;

async function session(input,problem,options={}) {
  const app=await startWorkbench(input,0,undefined,options);
  const base=new URL(app.url);
  const http=async(route,opts={})=>{
    const {confirmation,body,method=body===undefined?'GET':'POST'}=opts;
    const h={'X-Workshop-Session':base.hash.slice(1)};
    if(confirmation) h['X-Workshop-Confirmation']=confirmation;
    if(body!==undefined) h['Content-Type']='application/json';
    const r=await fetch(new URL(route,base),{method,headers:h,...(body!==undefined?{body:JSON.stringify(body)}:{})});
    return {status:r.status,data:r.headers.get('content-type')?.includes('json')?await r.json():await r.text()};
  };
  try {await problem(http);}
  finally {await new Promise(resolve=>app.server.close(resolve));}
}
const post=(http,route,opts={})=>http(route,{method:'POST',...opts});

test('the browser recalculates the supplied Bayer crop and agrees with the pinned reference table',async()=>{
  const asset=name=>readFile(new URL('../web/calibration-demo/'+name,import.meta.url));
  const record=JSON.parse(await asset('result.json'));
  const exercise=JSON.parse(await asset('exercise.json'));
  const table=JSON.parse(await asset('static-calibrations.json'));
  assert.equal(exercise.commit,record.commit);
  for(const name of ['exercise.json','flat-before.png','flat-after.png']) {
    assert.equal(digest(await asset(name)),record.sha256[name]);
  }
  const measured=darkFrameMeans(exercise.darkCrop);
  for(const [channel,value] of Object.entries(measured)) {
    const name='CALIBRATION_BLACK_LEVEL_'+channel.toUpperCase();
    assert.equal(value,table.luts.find(item=>item.name===name).value[1]);
  }
  exercise.darkCrop.codes[0]+=16;
  assert.deepEqual(darkFrameMeans(exercise.darkCrop),{...measured,R:measured.R+1});
  exercise.darkCrop.codes[0]=4096;
  assert.throws(()=>darkFrameMeans(exercise.darkCrop),/invalid_calibration_exercise/);
});

test('RoboGO A only unlocks with the X5 INT8 hash issued for the same original Run',async()=>{
  const artifact={kind:'int8_model',march:'bayes-e',sha256:ownModel,run_id:run.id};
  const remote={job:{id:run.id,status:'completed',artifacts:[artifact]}};
  const verified=normalizeTrainingJob(remote,run.id);
  assert.equal(verified.modelSha256,ownModel);
  assert.equal(normalizeTrainingJob({job:{...remote.job,artifacts:[{...artifact,run_id:'another-run'}]}},run.id).modelSha256,undefined);
  assert.equal(normalizeTrainingJob({job:{...remote.job,artifacts:[artifact,{...artifact,sha256:anotherModel}]}},run.id).modelSha256,undefined);
  const input={...beforeTraining,elapsedMinutes:130,run:{...verified},
    evidence:{...beforeTraining.evidence,...fill('quantize'),x5_model_hash:'sha256:'+anotherModel}};
  assert.equal(ready(input),false);
  await session(input,async http=>{
    const prior=(await http('/session')).data.resume;
    assert.equal(prior.run.modelSha256,undefined);
    assert.equal((await post(http,'/robogo/refresh')).data.resume.run.modelSha256,ownModel);
    assert.equal(ready((await http('/session')).data.resume),false);
    const forged=await http('/session',{body:{patch:{run:{...verified,modelSha256:anotherModel}}}});
    assert.equal(forged.data.resume.run.modelSha256,ownModel);
    const fixed=await http('/session',{body:{patch:{evidence:{x5_model_hash:'sha256:'+ownModel}}}});
    assert.equal(ready(fixed.data.resume),true);
    const bad=guideCourse(plan,{...fixed.data.resume,path:'A',evidence:{
      ...fixed.data.resume.evidence,...fill('deploy','live'),board_model_hash:'sha256:'+anotherModel,
      inference_result:'运行成功',target_result:'未验证',
    }});
    assert.equal(bad.completion.modelChainEvidenceRecorded,false);
  },{roboGo:{refresh:async()=>verified}});
});

test('RoboGO confirmation uses the actual request and freezes the plan on restart',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workshop-submission-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const profile=join(root,'profile.json');
  const stateFile=join(root,'state.json');
  const old=process.env.RDK_VISION_ROBOGO_TRAINING_PROFILE;
  process.env.RDK_VISION_ROBOGO_TRAINING_PROFILE=profile;
  t.after(()=>{if(old===undefined) delete process.env.RDK_VISION_ROBOGO_TRAINING_PROFILE; else process.env.RDK_VISION_ROBOGO_TRAINING_PROFILE=old;});
  const configuration=(name,epochs=100)=>writeFile(profile,JSON.stringify({input:{name,epochs},display:{name:'untrusted display',epochs:100}}));
  await configuration('one',1);
  await assert.rejects(trainingProfile(),/robogo_profile_invalid/);
  let submitCount=0;
  const cloud={connected:()=>true,prepare:async input=>'plan-'+input.name,
    submit:async ref=>{submitCount++;assert.equal((JSON.parse(await readFile(stateFile,'utf8'))).submission,'pending');return {...run,receipt:ref};}};
  await session({...beforeTraining,blockers:{training_image_unavailable:'等待共享镜像'}},async http=>{
    assert.equal((await http('/robogo/state')).data.profileIssue,'robogo_profile_invalid');
    await configuration('first tab');
    assert.equal((await http('/robogo/state')).data.profileConfigured,true);
    const first=(await post(http,'/robogo/prepare')).data;
    assert.deepEqual(first.parameters,{name:'first tab',epochs:100});
    assert.equal((await http('/session')).data.resume.blockers.training_image_unavailable,undefined);
    await configuration('second tab');
    const second=(await post(http,'/robogo/prepare')).data;
    assert.equal((await post(http,'/robogo/submit',{confirmation:first.confirmationId})).data.error,'robogo_plan_changed');
    assert.equal(submitCount,0);
    const accepted=await post(http,'/robogo/submit',{confirmation:second.confirmationId});
    assert.equal(accepted.data.resume.run.receipt,'plan-second tab');
  },{roboGo:cloud,stateFile});
  await session(beforeTraining,async http=>{
    assert.equal((await http('/session')).data.resume.run.id,run.id);
    assert.equal((await http('/session',{body:{patch:beforeTraining,replace:true}})).data.resume.run.id,run.id);
    assert.equal((await post(http,'/robogo/prepare')).data.error,'robogo_run_exists');
    assert.equal(submitCount,1);
  },{roboGo:cloud,stateFile});

  const uncertainFile=join(root,'uncertain.json');
  const timeout={...cloud,submit:async()=>{throw new Error('network timeout');}};
  await session(beforeTraining,async http=>{
    const prepared=(await post(http,'/robogo/prepare')).data;
    assert.equal((await post(http,'/robogo/submit',{confirmation:prepared.confirmationId})).data.error,'robogo_submit_unconfirmed');
  },{roboGo:timeout,stateFile:uncertainFile});
  await session(beforeTraining,async http=>{
    assert.equal((await post(http,'/robogo/prepare')).data.error,'robogo_submit_unconfirmed');
  },{roboGo:cloud,stateFile:uncertainFile});
});

test('B uses the preset archive; original and restored ISP are bound without Gamma photos',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workshop-board-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const old=process.env.RDK_VISION_COURSE_PRESET_BOARD_ARCHIVE;
  process.env.RDK_VISION_COURSE_PRESET_BOARD_ARCHIVE=root;
  t.after(()=>{if(old===undefined)delete process.env.RDK_VISION_COURSE_PRESET_BOARD_ARCHIVE;else process.env.RDK_VISION_COURSE_PRESET_BOARD_ARCHIVE=old;});
  const configs=[{gain:1},{gain:2}];
  const [originalHash,loadedHash]=configs.map(x=>digest(JSON.stringify(x)));
  const files={'original-isp.json':{config:configs[0],readbackHash:originalHash},
    'loaded-isp.json':{config:configs[1],readbackHash:loadedHash},'restored-isp.json':{readbackHash:originalHash}};
  const snapshots={};
  for(const [name,value] of Object.entries(files)){
    const bytes=JSON.stringify(value);
    snapshots[name]=digest(bytes);
    await writeFile(join(root,name),bytes);
  }
  await writeFile(join(root,'receipt.json'),JSON.stringify({
    schema:'rdk.vision-course-board.v1',classes:['park','qrcode','obstacle'],status:'completed',modelSha256:ownModel,
    restoration:'verified',tuningHash:loadedHash,ispSnapshots:snapshots,
  }));
  const input={elapsedMinutes:130,path:'B',evidence:{...beforeTraining.evidence,preset_model:'课程预置 sha256:'+ownModel}};
  await session(input,async http=>{
    const board=await http('/board/receipt');
    assert.equal(board.status,200);
    assert.deepEqual(board.data.snapshotNames,Object.keys(files));
    const byName=name=>http('/board/file/'+name+'?receipt='+board.data.receiptSha256);
    for(const name of Object.keys(files)) assert.deepEqual((await byName(name)).data,files[name]);
    await writeFile(join(root,'restored-isp.json'),JSON.stringify({readbackHash:loadedHash}));
    assert.equal((await byName('restored-isp.json')).data.error,'board_asset_integrity_failed');
  });
  await session({...input,evidence:{...input.evidence,preset_model:'别的预置 sha256:'+anotherModel}},async http=>{
    assert.equal((await http('/board/receipt')).data.error,'board_model_mismatch');
  });
});

test('case practice is isolated from the original Run, board and workstation progress',async()=>{
  await session({...beforeTraining,run},async http=>{
    const original=await http('/session');
    const opened=await Promise.all([post(http,'/practice'),post(http,'/practice')]);
    assert.equal(opened[0].status,200);
    assert.equal(opened[0].data.url,opened[1].data.url);
    const practice=new URL(opened[0].data.url);
    const headers={'X-Workshop-Session':practice.hash.slice(1),'Content-Type':'application/json'};
    for(const route of ['/robogo/submit','/camera/isp','/board/run','/training','/practice']) {
      const response=await fetch(new URL(route,practice),{method:'POST',headers});
      assert.equal(response.status,404,route);
    }
    const patch=await fetch(new URL('/session',practice),{method:'POST',headers,body:JSON.stringify({patch:{run}})});
    assert.equal(patch.status,400);
    assert.deepEqual(await http('/session'),original);
  });
});

test('classroom calibration follows its bound experiment and exposes only offline task operations',async()=>{
  const experimentId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const other='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const calls=[];
  const view=await startWorkbench({camera:{experimentId}},0,{
    async calibration(binding,action,input,taskId) {
      calls.push({binding,action,input,taskId});
      return {ok:true};
    },
  });
  const base=new URL(view.url);
  const headers={'X-Workshop-Session':base.hash.slice(1),'Content-Type':'application/json'};
  const request=(route,body)=>fetch(new URL(route,base),{headers,...(body&&{method:'POST',body:JSON.stringify(body)})});
  const taskId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  try {
    assert.equal((await fetch(new URL('/calibration?action=overview&experimentId='+experimentId,base))).status,404);
    assert.equal((await request('/calibration?action=overview&experimentId='+other)).status,422);
    assert.equal((await request('/calibration?action=run&experimentId='+experimentId)).status,422);
    assert.equal((await request('/calibration',{action:'apply',experimentId,taskId})).status,422);
    assert.equal((await request('/calibration',{action:'run',experimentId:other,taskId})).status,422);
    const task={operation:'blc',engine:'ispstudio',inputs:[{sampleId:other}]};
    assert.equal((await request('/calibration',{action:'create',experimentId,input:task})).status,200);
    assert.equal((await request('/calibration?action=apply_plan&experimentId='+experimentId+'&taskId='+taskId)).status,200);
    assert.deepEqual(calls,[
      {binding:{experimentId},action:'create',input:task,taskId:undefined},
      {binding:{experimentId},action:'apply_plan',input:undefined,taskId},
    ]);
  } finally {await new Promise(resolve=>view.server.close(resolve));}
});

test('corrupt workbench state is backed up cleanly, charset JSON is accepted, and clock shifts cleanly',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workshop-corrupt-state-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const badFile=join(root,'state.json');
  await writeFile(badFile,'{broken json');
  assert.equal(readWorkbenchState(badFile),undefined);
  const files=await readdir(root);
  assert.ok(files.some(name=>name.startsWith('state.json.corrupt-')));

  assert.equal(classroomClock(plan,130,'14:00'),'16:10');
  assert.match(classroomStep(plan,'await_route','14:00').title,/16:10/);
  assert.match(classroomStep(plan,'break','14:00').ask,/15:50/);

  const zipBlob=storedZip([['hello.txt',new TextEncoder().encode('hello workshop')]]);
  const zipBytes=new Uint8Array(await zipBlob.arrayBuffer());
  assert.equal(zipBytes[0],0x50);
  assert.equal(zipBytes[1],0x4b);

  const view=await startWorkbench({},0);
  t.after(()=>new Promise(resolve=>view.server.close(resolve)));
  const base=new URL(view.url);
  const res=await fetch(new URL('/session',base),{
    method:'POST',
    headers:{'X-Workshop-Session':base.hash.slice(1),'Content-Type':'application/json; charset=utf-8'},
    body:JSON.stringify({patch:{elapsedMinutes:12}}),
  });
  assert.equal(res.status,200);
  assert.equal((await res.json()).resume.elapsedMinutes,12);
  const png=await fetch(new URL('/isp-example/gamma-20.png',base));
  assert.equal(png.headers.get('content-type'),'image/png');
  const scenesRes=await fetch(new URL('/isp-example/scenes.json',base));
  assert.equal(scenesRes.status,200);
  const scenesData=await scenesRes.json();
  assert.deepEqual(scenesData.scenes.map(s=>s.id),['lowlight','backlight','warm_wb','hazy','macro_detail','colorchecker','chart']);
  const cmpJs=await fetch(new URL('/image-compare.mjs',base));
  assert.equal(cmpJs.status,200);
  for(const scene of ['lowlight','backlight','warm_wb','hazy','macro_detail','colorchecker']) {
    const jpg=await fetch(new URL(`/isp-example/${scene}/gamma-15.jpg`,base));
    assert.equal(jpg.status,200);
    assert.equal(jpg.headers.get('content-type'),'image/jpeg');
  }
  const demoManifestRes=await fetch(new URL('/isp-demo/manifest.json',base));
  const demoManifest=await demoManifestRes.json();
  assert.equal(demoManifest.samples.length,8);
  for(const id of ['brightness','saturation','hue']) {
    for(const phase of ['before','after']) {
      const imgRes=await fetch(new URL(`/isp-demo/${id}-${phase}.jpg`,base));
      assert.equal(imgRes.status,200);
      assert.equal(imgRes.headers.get('content-type'),'image/jpeg');
    }
  }
});

test('workbench SSE /events, /health, /session/focus, and bidirectional UI events work and retire cleanly',async t=>{
  const view=await startWorkbench({},0);
  const base=new URL(view.url);
  const key=base.hash.slice(1);
  const auth={'X-Workshop-Session':key};

  // Unauthorized requests are rejected.
  assert.equal((await fetch(new URL('/health',base))).status,404);
  assert.equal((await fetch(new URL('/events',base))).status,404);

  // /health reports structured readiness without secrets.
  const healthRes=await fetch(new URL('/health',base),{headers:auth});
  assert.equal(healthRes.status,200);
  const health=await healthRes.json();
  assert.equal(typeof health.camera.configStatus,'string');
  assert.equal(health.camera.bound,false);
  assert.equal(health.studio.liveEvents,true);
  assert.equal(JSON.stringify(health).includes('.config'),false);

  // Connect to SSE stream and verify real-time ready + focus + session push.
  const sseController=new AbortController();
  t.after(()=>sseController.abort());
  const sseRes=await fetch(new URL('/events',base),{headers:auth,signal:sseController.signal});
  assert.equal(sseRes.status,200);
  assert.match(sseRes.headers.get('content-type')??'',/text\/event-stream/);
  const reader=sseRes.body.getReader();
  const decoder=new TextDecoder();
  let streamText='';
  async function waitForEvent(pattern) {
    const deadline=Date.now()+4000;
    while(Date.now()<deadline) {
      if(pattern.test(streamText)) return;
      const {done,value}=await reader.read();
      if(done) break;
      streamText+=decoder.decode(value,{stream:true});
    }
    assert.match(streamText,pattern);
  }
  await waitForEvent(/event: ready/);

  // Focus validation + SSE delivery.
  const badFocus=await fetch(new URL('/session/focus',base),{
    method:'POST',headers:{...auth,'Content-Type':'application/json'},
    body:JSON.stringify({panel:'invalid-panel'}),
  });
  assert.equal(badFocus.status,400);
  const goodFocus=await fetch(new URL('/session/focus',base),{
    method:'POST',headers:{...auth,'Content-Type':'application/json'},
    body:JSON.stringify({panel:'camera-isp',round:2}),
  });
  assert.equal(goodFocus.status,200);
  assert.equal((await goodFocus.json()).focus.seq,1);
  await waitForEvent(/"topic":"focus".*"panel":"camera-isp".*"round":2/);

  // Session update triggers SSE session event and UI source records recentUiEvents.
  const saveRes=await fetch(new URL('/session',base),{
    method:'POST',headers:{...auth,'Content-Type':'application/json','X-Workshop-Source':'ui'},
    body:JSON.stringify({patch:{evidence:{group_and_target_identified:'第 1 组 · 看清暗部二维码'}}}),
  });
  assert.equal(saveRes.status,200);
  await waitForEvent(/"topic":"session".*"revision":1/);

  // Explicit UI event + readback on /session.
  const uiRes=await fetch(new URL('/session/ui-event',base),{
    method:'POST',headers:{...auth,'Content-Type':'application/json'},
    body:JSON.stringify({type:'prompt_copied',summary:'复制步骤指令：写下一个观察目标',stageId:'intro'}),
  });
  assert.equal(uiRes.status,200);
  const sess=await (await fetch(new URL('/session',base),{headers:auth})).json();
  assert.equal(sess.focus.panel,'camera-isp');
  assert.equal(sess.focus.round,2);
  assert.equal(sess.recentUiEvents.length,2);
  assert.equal(sess.recentUiEvents[0].type,'evidence_saved');
  assert.equal(sess.recentUiEvents[1].type,'prompt_copied');

  // Natural-language /practice/sync SSE push, child practice seeding, and authenticated custom-image serving.
  const unauthPractice=await fetch(new URL('/practice/sync',base),{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'lab',scene:'warm_wb'}),
  });
  assert.equal(unauthPractice.status,404);
  const syncRes=await fetch(new URL('/practice/sync',base),{
    method:'POST',headers:{...auth,'Content-Type':'application/json'},
    body:JSON.stringify({mode:'lab',scene:'warm_wb',params:{exposureEv:0.1,gamma:0.95,contrast:1.05,saturation:1.1,wbShift:-36,sharpness:0.25},goal:'对话校正白平衡'}),
  });
  assert.equal(syncRes.status,200);
  const syncBody=await syncRes.json();
  assert.equal(syncBody.practice.seq,1);
  assert.equal(syncBody.practice.params.wbShift,-36);
  await waitForEvent(/"topic":"practice".*"scene":"warm_wb".*"wbShift":-36/);

  // Child practice workbench opened after chat sync inherits seeded state & forwards custom local image.
  const practiceOpen=await fetch(new URL('/practice',base),{method:'POST',headers:auth});
  assert.equal(practiceOpen.status,200);
  const {url:practiceUrl}=await practiceOpen.json();
  const pBase=new URL(practiceUrl);
  const pKey=pBase.hash.slice(1);
  const pCourse=await (await fetch(new URL('/course.json?view='+pKey,pBase))).json();
  assert.equal(pCourse.practice.scene,'warm_wb');
  assert.equal(pCourse.practice.params.wbShift,-36);

  const tinyJpg=Buffer.from([0xff,0xd8,0xff,0xd9]).toString('base64');
  const customSync=await fetch(new URL('/practice/sync',base),{
    method:'POST',headers:{...auth,'Content-Type':'application/json'},
    body:JSON.stringify({mode:'lab',params:{contrast:1.4,sharpness:0.8},customImageBase64:tinyJpg,customImageMimeType:'image/jpeg',customImageLabel:'本地图.jpg'}),
  });
  assert.equal(customSync.status,200);
  const unauthImg=await fetch(new URL('/practice/custom-image',pBase));
  assert.equal(unauthImg.status,404);
  const authImg=await fetch(new URL('/practice/custom-image',pBase),{headers:{'X-Workshop-Session':pKey}});
  assert.equal(authImg.status,200);
  assert.equal(authImg.headers.get('content-type'),'image/jpeg');
  assert.equal((await authImg.arrayBuffer()).byteLength,4);

  // Retire must close active SSE clients cleanly without hanging.
  const retireRes=await fetch(new URL('/session/retire',base),{method:'POST',headers:auth});
  assert.equal(retireRes.status,200);
  assert.equal((await retireRes.json()).retiring,true);
  sseController.abort();
});

test('offline calibration demo decodes real CCM matrix and 5-point AWB curve, and visual PNG renderer outputs valid PNGs for all 4 ops',async()=>{
  const table=JSON.parse(await readFile(new URL('../web/calibration-demo/static-calibrations.json',import.meta.url),'utf8'));
  const ccm=decodeCcmMatrix(table);
  assert.equal(ccm.length,3);
  for(const row of ccm) {
    assert.equal(row.length,3);
    assert.ok(Math.abs(row.reduce((a,b)=>a+b,0)-1)<0.005);
  }
  const awb=decodeAwbCurve(table);
  assert.equal(awb.length,5);
  assert.equal(awb[0].kelvin,6494);
  assert.equal(awb[4].kelvin,2849);
  assert.ok(awb[4].blueGain>1.5&&awb[4].redGain<1);

  const fixtures=[
    {operation:'blc',parameters:{values:{R:80,Gr:82,Gb:81,B:84}}},
    {operation:'lsc',parameters:{grid:{rows:4,cols:4},values:{
      R:[[1.4,1.2,1.2,1.4],[1.2,1.0,1.0,1.2],[1.2,1.0,1.0,1.2],[1.4,1.2,1.2,1.4]],
      Gr:[[1.3,1.1,1.1,1.3],[1.1,1.0,1.0,1.1],[1.1,1.0,1.0,1.1],[1.3,1.1,1.1,1.3]],
      Gb:[[1.3,1.1,1.1,1.3],[1.1,1.0,1.0,1.1],[1.1,1.0,1.0,1.1],[1.3,1.1,1.1,1.3]],
      B:[[1.5,1.2,1.2,1.5],[1.2,1.0,1.0,1.2],[1.2,1.0,1.0,1.2],[1.5,1.2,1.2,1.5]],
    }}},
    {operation:'ccm',parameters:{values:ccm,statistics:{trainRmseLinear:0.012,heldoutRmseLinear:0.018}}},
    {operation:'awb',parameters:{values:[
      {illuminantId:'A',colorTemperatureK:2856,redGain:1.1,greenGain:1.0,blueGain:2.3},
      {illuminantId:'D65',colorTemperatureK:6500,redGain:1.8,greenGain:1.0,blueGain:1.3},
    ]}},
  ];
  const pngMagic=Buffer.from('89504e470d0a1a0a','hex');
  for(const fx of fixtures) {
    const rendered=renderCalibrationResultPng(fx);
    assert.ok(rendered,'expected PNG for '+fx.operation);
    assert.ok(rendered.bytes.subarray(0,8).equals(pngMagic));
    assert.equal(rendered.sha256,digest(rendered.bytes));
    assert.ok(rendered.bytes.length>400);
  }
});

test('multi-engine guided calibration (BLC/LSC/CCM/AWB), run_async SSE push, health readiness, and apply_plan handoff',async t=>{
  const experimentId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const rawIds=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333',
    '44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555','66666666-6666-4666-8666-666666666666'];
  const assetId='77777777-7777-4777-8777-777777777777';
  const ispcalSha='a'.repeat(64);
  const created=[];
  const tasks=[];
  const catalog={
    engines:[
      {id:'numpy',available:true},
      {id:'ispcal-lsc',available:true,sourceSha256:ispcalSha},
      {id:'ispstudio',available:false,error:'ispstudio_unavailable'},
    ],
    samples:rawIds.map((id,idx)=>({id,source:'runner',hash:String(idx).repeat(64),
      metadata:{width:640,height:480,bitDepth:12,bayer:'RGGB',whiteLevel:4095,exposureUs:10000,gain:1.5,scene:'s'+idx}})),
    frames:[],
    assets:[{id:assetId,kind:'ccm-measurement',sha256:'c'.repeat(64)}],
    tasks,
  };
  let runResolve;
  const view=await startWorkbench({camera:{experimentId}},0,{
    async calibration(binding,action,input,taskId) {
      if(action==='overview') return {...catalog,tasks:[...tasks]};
      if(action==='create') {
        const task={id:'99999999-9999-4999-8999-99999999990'+tasks.length,operation:input.operation,engine:input.engine,
          engineSourceSha256:input.engine==='ispcal-lsc'?ispcalSha:undefined,status:'queued',
          inputs:input.inputs.map(i=>({artifactId:i.sampleId??i.artifactId,capture:i.capture})),options:input.options??{}};
        tasks.push(task);
        created.push(input);
        return {task};
      }
      if(action==='task') return {task:tasks.find(item=>item.id===taskId)};
      if(action==='run') {
        await new Promise(resolve=>{runResolve=resolve;});
        const found=tasks.find(item=>item.id===taskId);
        found.status='completed';
        return {task:found};
      }
      throw new Error('unexpected_'+action);
    },
  });
  const base=new URL(view.url);
  const auth={'X-Workshop-Session':base.hash.slice(1),'Content-Type':'application/json'};
  const post=body=>fetch(new URL('/calibration',base),{method:'POST',headers:auth,body:JSON.stringify({experimentId,...body})});

  // Connect SSE to confirm calibration push fires on create + async run completion.
  const sseController=new AbortController();
  t.after(async()=>{
    sseController.abort();
    view.server.closeAllConnections?.();
    await new Promise(resolve=>view.server.close(resolve));
  });
  const sseRes=await fetch(new URL('/events',base),{headers:{'X-Workshop-Session':base.hash.slice(1)},signal:sseController.signal});
  const reader=sseRes.body.getReader();
  const decoder=new TextDecoder();
  let streamText='';
  async function waitSse(pattern) {
    const deadline=Date.now()+4000;
    while(Date.now()<deadline) {
      if(pattern.test(streamText)) return;
      const {done,value}=await reader.read();
      if(done) break;
      streamText+=decoder.decode(value,{stream:true});
    }
    assert.match(streamText,pattern);
  }
  await waitSse(/event: ready/);

  // 1. BLC auto-picks numpy when ispstudio is unavailable.
  const blcRes=await post({action:'create_dark',input:{sampleIds:rawIds.slice(0,3),sensorMode:'m0',darkConfirmed:true}});
  assert.equal(blcRes.status,200);
  const blcTask=(await blcRes.json()).task;
  assert.equal(blcTask.engine,'numpy');
  await waitSse(/"topic":"calibration"/);

  // 2. LSC auto-picks ispcal-lsc when ready.
  const lscRes=await post({action:'create_lsc',input:{sampleIds:rawIds.slice(0,3),sensorMode:'m0',illuminantId:'D65',
    blackLevels:{R:80,Gr:80,Gb:80,B:80},grid:{rows:17,cols:17},luxSamples:[1000,998,1001,999,1002]}});
  assert.equal(lscRes.status,200);
  const lscTask=(await lscRes.json()).task;
  assert.equal(lscTask.engine,'ispcal-lsc');

  // 3. CCM & AWB guided create endpoints work with numpy.
  const ccmRes=await post({action:'create_ccm',input:{assetId}});
  assert.equal(ccmRes.status,200);
  assert.equal((await ccmRes.json()).task.operation,'ccm');

  const awbRes=await post({action:'create_awb',input:{sensorMode:'m0',blackLevels:{R:80,Gr:80,Gb:80,B:80},groups:[
    {illuminantId:'D65',colorTemperatureK:6500,roi:{x:100,y:100,width:100,height:100},sampleIds:rawIds.slice(0,3)},
    {illuminantId:'A',colorTemperatureK:2856,roi:{x:100,y:100,width:100,height:100},sampleIds:rawIds.slice(3,6)},
  ]}});
  assert.equal(awbRes.status,200);
  assert.equal((await awbRes.json()).task.operation,'awb');

  // 4. run_async supports ispcal-lsc and emits SSE on completion.
  const runRes=await post({action:'run_async',taskId:lscTask.id});
  assert.equal(runRes.status,200);
  assert.equal((await runRes.json()).pendingRequest.status,'submitting');
  const beforeLen=streamText.length;
  runResolve();
  await waitSse(new RegExp('[\\s\\S]{'+beforeLen+'}.*"topic":"calibration"'));

  // 5. /health reflects calibration engine readiness & completed ops after overview.
  assert.equal((await fetch(new URL('/calibration?action=overview&experimentId='+experimentId,base),{headers:auth})).status,200);
  const health=await (await fetch(new URL('/health',base),{headers:auth})).json();
  assert.equal(health.calibration.known,true);
  assert.deepEqual(health.calibration.readyEngines,['numpy','ispcal-lsc']);
  assert.deepEqual(health.calibration.completedOps,['lsc']);

  // 6. apply_plan handoff includes nextDeviceTool ONLY when declared.
  const declared=summarizeCalibration('apply_plan',{plan:{taskId:lscTask.id,operation:'lsc',status:'ready',
    mappingAvailability:'declared',runtimeMapping:{status:'declared'},hardwareVerification:'unverified',
    qualityVerification:'unverified',writesDevice:false,prerequisites:[]}},experimentId);
  assert.equal(declared.plan.nextDeviceTool.tool,'vision_calibration_apply');
  assert.deepEqual(declared.plan.nextDeviceTool.arguments,{experimentId,taskId:lscTask.id});
  const unavail=summarizeCalibration('apply_plan',{plan:{taskId:lscTask.id,operation:'lsc',status:'ready',
    mappingAvailability:'unavailable',runtimeMapping:{status:'unavailable'},hardwareVerification:'unverified',
    qualityVerification:'unverified',writesDevice:false,prerequisites:[]}},experimentId);
  assert.equal(unavail.plan.nextDeviceTool,undefined);
  sseController.abort();
});

test('linkage polish: rejected Gamma round is never approvedIsp, POST /session returns recentUiEvents, and RoboGO callback renders standalone HTML',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'linkage-polish-wb-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const experimentId=randomUUID();
  const modelSha256='c'.repeat(64);
  const originalConfig={kind:'x5-hbn-isp-v2',modules:{gamma:{mode:0,'auto_attr.curve':Array.from({length:64},(_,i)=>i*16)}}};
  const rejectedConfig={kind:'x5-hbn-isp-v2',modules:{gamma:{mode:0,'auto_attr.curve':Array.from({length:64},(_,i)=>Math.min(1023,i*16+20))}}};
  const keptConfig={kind:'x5-hbn-isp-v2',modules:{gamma:{mode:0,'auto_attr.curve':Array.from({length:64},(_,i)=>Math.min(1023,i*16+10))}}};
  const originalHash=digest(JSON.stringify(originalConfig));
  const rejectedHash=digest(JSON.stringify(rejectedConfig));
  const keptHash=digest(JSON.stringify(keptConfig));
  const launcherFile=join(dir,'launcher.json');
  await writeFile(launcherFile,JSON.stringify({
    archiveRoot:dir,experimentId,
    profiles:{A:{executable:process.execPath,args:['-e','process.exit(0)'],modelSha256,supportsApprovedIsp:true,supportsIspComparison:true}},
  }),{mode:0o600});
  const oldLauncher=process.env.RDK_VISION_COURSE_BOARD_LAUNCHER;
  process.env.RDK_VISION_COURSE_BOARD_LAUNCHER=launcherFile;
  t.after(()=>{ if(oldLauncher===undefined) delete process.env.RDK_VISION_COURSE_BOARD_LAUNCHER; else process.env.RDK_VISION_COURSE_BOARD_LAUNCHER=oldLauncher; });

  const stateFile=join(dir,'state.json');
  const resume={
    elapsedMinutes:135,path:'A',camera:{experimentId},
    evidence:{...fill('intro','connect','quantize'),x5_model_hash:modelSha256},
    run:{source:'external',id:'run-1',state:'artifact_ready',receipt:'fixture'},
  };
  await writeFile(stateFile,JSON.stringify({
    version:1,resume,submission:'idle',
    cameraIsp:{
      experimentId,
      original:{config:originalConfig,hash:originalHash},
      rounds:[{number:1,gammaReadback:{config:rejectedConfig,hash:rejectedHash},decision:{choice:'restore',reason:'过曝放弃'}}],
    },
  }));
  let callbackCount=0;
  const view=await startWorkbench({},0,undefined,{
    stateFile,
    roboGo:{connected:()=>callbackCount>0,async callback() { callbackCount++; },async authorize() { return {url:'https://sso.d-robotics.cc/auth'}; }},
  });
  t.after(()=>new Promise(resolve=>view.server.close(resolve)));
  const base=new URL(view.url);
  const auth={'X-Workshop-Session':base.hash.slice(1)};

  // 1. Rejected Gamma round (choice:'restore') must NOT enable canUseApprovedIsp.
  const launchRejected=await(await fetch(new URL('/board/launch',base),{headers:auth})).json();
  assert.equal(launchRejected.canUseApprovedIsp,false);

  // 2. Kept Gamma round (choice:'keep') DOES enable canUseApprovedIsp.
  const stateKeep=join(dir,'state-keep.json');
  await writeFile(stateKeep,JSON.stringify({
    version:1,resume,submission:'idle',
    cameraIsp:{
      experimentId,
      original:{config:originalConfig,hash:originalHash},
      rounds:[
        {number:1,gammaReadback:{config:keptConfig,hash:keptHash},decision:{choice:'keep',reason:'暗部清晰'}},
        {number:2,gammaReadback:{config:rejectedConfig,hash:rejectedHash},decision:{choice:'restore',reason:'偏灰恢复'}},
      ],
    },
  }));
  const viewKeep=await startWorkbench({},0,undefined,{stateFile:stateKeep});
  t.after(()=>new Promise(resolve=>viewKeep.server.close(resolve)));
  const baseKeep=new URL(viewKeep.url);
  const launchKept=await(await fetch(new URL('/board/launch',baseKeep),{headers:{'X-Workshop-Session':baseKeep.hash.slice(1)}})).json();
  assert.equal(launchKept.canUseApprovedIsp,true);
  assert.equal(launchKept.canCompareIsp,true);

  // 3. POST /session returns recentUiEvents after UI action.
  const postRes=await fetch(new URL('/session',base),{
    method:'POST',
    headers:{...auth,'Content-Type':'application/json','X-Workshop-Source':'ui'},
    body:JSON.stringify({patch:{evidence:{group_and_target_identified:'第1组目标'}}}),
  });
  assert.equal(postRes.status,200);
  const postBody=await postRes.json();
  assert.ok(Array.isArray(postBody.recentUiEvents)&&postBody.recentUiEvents.length>=1);

  // 4. GET /robogo/callback returns standalone 200 HTML instead of 303 redirect to workbench.
  const cbRes=await fetch(new URL('/robogo/callback?code=ok&state=s',base),{redirect:'manual'});
  assert.equal(cbRes.status,200);
  assert.match(cbRes.headers.get('content-type')??'',/text\/html/);
  const cbHtml=await cbRes.text();
  assert.match(cbHtml,/RoboGO 授权已完成/);
});

test('linkage polish: exposureTrial avoids probe, restoreOriginalIsp handles archive capacity, and robogo 401 refreshes before clearing',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'linkage-polish-cam-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const experimentId=randomUUID(),baselineId=randomUUID();
  const originalConfig={kind:'x5-hbn-isp-v2',modules:{exposure:{mode:1,'manual_attr.exp_time':0.02,'manual_attr.again':1}}};
  const originalHash=digest(JSON.stringify(originalConfig));
  const ops=[];
  let mode='checks_failed';
  const server=createServer(async(req,res)=>{
    const reply=(body,status=200)=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify({ok:status<400,...body}));
    if(req.url.endsWith('/experiments/'+experimentId)) {
      return reply({experiment:{id:experimentId,targetId:'cam-1',cameraFrames:[],deviceRuns:[],
        baseline:{id:baselineId,hash:originalHash,tuning:originalConfig},baselineHistory:[]}});
    }
    const op=req.url.split('/').at(-1);
    ops.push(op);
    const deviceRun={id:randomUUID(),adapterId:'cam-1',status:'completed'};
    if(op==='pipeline_validate'&&mode==='checks_failed') return reply({error:'vision_device_checks_failed'},422);
    if(op==='probe'&&mode==='archive_capacity') return reply({error:'vision_device_archive_capacity'},409);
    if(op==='restore_tuning') return reply({operation:op,deviceRun,result:{appliedHash:originalHash,readbackHash:originalHash,evidence:{config:originalConfig}}});
    if(op==='preview_stop') return reply({operation:op,deviceRun,result:{running:false}});
    return reply({},404);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const secret=join(dir,'secret'),cfg=join(dir,'connection.json');
  await writeFile(secret,'tok',{mode:0o600});
  await writeFile(cfg,JSON.stringify({url:`http://127.0.0.1:${server.address().port}/api/ops/vision-workshop/mcp`,auth:{type:'admin',credentialFile:secret}}),{mode:0o600});
  const cam=createCameraSource(cfg);
  const original={config:originalConfig,hash:originalHash,baselineId,adapterId:'cam-1'};

  // exposureTrial calls pipeline_validate (never probe) and maps vision_device_checks_failed -> camera_isp_stream_required.
  await assert.rejects(()=>cam.exposureTrial({experimentId},original,()=>{}),{message:'camera_isp_stream_required'});
  assert.ok(ops.includes('pipeline_validate'));
  assert.ok(!ops.includes('probe'));

  // restoreOriginalIsp tolerates vision_device_archive_capacity and finishes restore_tuning + preview_stop.
  mode='archive_capacity';
  const restored=await cam.restoreOriginalIsp({experimentId},original,{onPhase(){},stopStream:true,captureRestored:false});
  assert.equal(restored.readback.hash,originalHash);
  assert.equal(restored.readback.verification,'restore_tuning_sdk_readback');

  // robogo.mjs refreshes token on 401 once before failing.
  let tokenCount=0,mcpCalls=0;
  const rg=createRoboGo(async(url,opts)=>{
    const href=String(url);
    if(href.endsWith('/register')) return new Response(JSON.stringify({client_id:'cid'}),{status:200,headers:{'Content-Type':'application/json'}});
    if(href.endsWith('/token')) {
      tokenCount++;
      return new Response(JSON.stringify({access_token:'tok-'+tokenCount,refresh_token:'ref-1',expires_in:600}),{status:200,headers:{'Content-Type':'application/json'}});
    }
    mcpCalls++;
    if(mcpCalls===1) return new Response('{}',{status:401,headers:{'Content-Type':'application/json'}});
    const body=JSON.parse(opts.body);
    if(body.method==='initialize') return new Response(JSON.stringify({jsonrpc:'2.0',id:body.id,result:{protocolVersion:'2025-06-18'}}),{status:200,headers:{'Content-Type':'application/json','mcp-session-id':'s-1'}});
    if(body.method==='notifications/initialized') return new Response('',{status:202});
    return new Response(JSON.stringify({jsonrpc:'2.0',id:body.id,result:{structuredContent:{ok:true,data:{job:{job_id:'job-1',name:'job-one',status:'running'}}}}}),{status:200,headers:{'Content-Type':'application/json'}});
  });
  const authUrl=new URL((await rg.authorize('http://127.0.0.1:19080')).url);
  await rg.callback(new URLSearchParams({code:'c1',state:authUrl.searchParams.get('state')}));
  const refreshed=await rg.refresh('job-1',{name:'job-one'});
  assert.equal(refreshed.id,'job-1');
  assert.equal(tokenCount,2);
});

test('continuous ISP edits apply string deltas to the current settings despite a conflicting auto action',()=>{
  const args={scene:'lowlight',action:'auto',inheritCurrent:true,delta:{wbShift:'-12'}};
  const workbenchPractice={state:{scene:'lowlight',params:{wbShift:5,brightness:16}}};
  const result=ispExample(args,{workbenchPractice});
  assert.equal(result.status.parameters.wbShift,-7);
  assert.equal(result.status.parameters.brightness,16);
  assert.equal(args.delta.wbShift,'-12');
  assert.throws(()=>ispExample({...args,delta:{wbShift:'NaN'}},{workbenchPractice}),/invalid_arguments/);
});

test('linkage polish: calibration AWB handoff/ROI/spread, server hints, symlink rejection, SKILL MCP discovery and timeout',async t=>{
  const expId=randomUUID(),taskId=randomUUID();
  const rawIds=[randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID()];

  // 1. AWB apply_plan includes options.illuminantId.
  const awbPlan=summarizeCalibration('apply_plan',{plan:{taskId,operation:'awb',status:'ready',
    mappingAvailability:'declared',runtimeMapping:{status:'declared'},availableIlluminantIds:['D65','A'],
    hardwareVerification:'unverified',qualityVerification:'unverified',writesDevice:false,prerequisites:[]}},expId);
  assert.equal(awbPlan.plan.nextDeviceTool.arguments.options.illuminantId,'D65');
  assert.deepEqual(awbPlan.plan.nextDeviceTool.availableIlluminantIds,['D65','A']);

  // 2. AWB ROI rejects odd / < 4 coordinates with vision_calibration_roi_bounds_or_bayer_alignment_invalid.
  assert.throws(()=>validateCalibrationAction({
    action:'create_awb',experimentId:expId,sensorMode:'m0',blackLevels:{R:64,Gr:64,Gb:64,B:64},
    groups:[
      {illuminantId:'D65',colorTemperatureK:6500,roi:{x:1,y:0,width:10,height:10},sampleIds:rawIds.slice(0,3)},
      {illuminantId:'A',colorTemperatureK:2856,roi:{x:0,y:0,width:10,height:10},sampleIds:rawIds.slice(3,6)},
    ],
  }),{message:'vision_calibration_roi_bounds_or_bayer_alignment_invalid'});

  // 3. calibration-visual.mjs renders BLC with frameMedianSpreadCodes.
  const png=renderCalibrationResultPng({operation:'blc',executor:'cpu-offline-numpy',
    parameters:{values:{R:64,Gr:64,Gb:64,B:64},statistics:{R:{frameMedianSpreadCodes:1.25},Gr:{frameMedianSpreadCodes:0.8}}}});
  assert.ok(png&&png.bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')));

  // 4. server.mjs attaches self-healing hint on known errors.
  const badRes=await dispatch({jsonrpc:'2.0',id:99,method:'tools/call',params:{name:'vision_course_calibration',arguments:{
    action:'create_awb',experimentId:expId,sensorMode:'m0',blackLevels:{R:64,Gr:64,Gb:64,B:64},
    groups:[
      {illuminantId:'D65',colorTemperatureK:6500,roi:{x:3,y:0,width:10,height:10},sampleIds:rawIds.slice(0,3)},
      {illuminantId:'A',colorTemperatureK:2856,roi:{x:0,y:0,width:10,height:10},sampleIds:rawIds.slice(3,6)},
    ],
  }}});
  const badPayload=JSON.parse(badRes.result.content[0].text);
  assert.equal(badPayload.error,'vision_calibration_roi_bounds_or_bayer_alignment_invalid');
  assert.match(badPayload.hint,/Bayer/);

  // 5. isp-example.mjs rejects symlink imagePath and outputPath.
  const tmp=await mkdtemp(join(tmpdir(),'isp-symlink-'));
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  const realFile=join(tmp,'real.png'),linkIn=join(tmp,'link-in.png'),linkOut=join(tmp,'link-out.png');
  await writeFile(realFile,Buffer.from('89504e470d0a1a0a','hex'));
  await symlink(realFile,linkIn);
  await symlink(realFile,linkOut);
  assert.throws(()=>ispExample({imagePath:linkIn}),/invalid_arguments/);
  assert.throws(()=>ispExample({scene:'lowlight',preset:'lowlight_rescue',outputPath:linkOut}),/invalid_arguments/);

  // 6. SKILL.md names the configured vision MCP search tools and .mcp.json has 120s timeout.
  const skillText=await readFile(new URL('../skills/rdk-vision-workshop/SKILL.md',import.meta.url),'utf8');
  assert.match(skillText,/`mcp__rdk-vision-workshop__search`/);
  assert.match(skillText,/`mcp__rdk-camera-workshop__search`/);
  assert.doesNotMatch(skillText,/先调用一次 `tool_search`/);
  const mcpCfg=JSON.parse(await readFile(new URL('../.mcp.json',import.meta.url),'utf8'));
  assert.ok(mcpCfg.mcpServers['rdk-vision-workshop'].requestTimeoutMs>=120000);
});
