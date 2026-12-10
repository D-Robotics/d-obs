import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { plan } from './course.mjs';
import { startWorkbench } from './workbench.mjs';
import { workbenchBuild, workbenchSession } from './workbench-session.mjs';

const worker=fileURLToPath(new URL('./workbench-session.mjs',import.meta.url));
const scope=createHash('sha256').update(worker+'|persistent-workbench').digest('hex').slice(0,32);
const version=plan.classroomId?'v7-'+plan.classroomId:'v6';
const previousBuild='a'.repeat(64);
const resume={
  elapsedMinutes:83,
  run:{id:'original-run',state:'running',source:'external',receipt:'original receipt'},
  camera:{experimentId:randomUUID()},
  evidence:{group_and_target_identified:'existing classroom'},
};

function request(url,path='/session',body,extraHeaders={}) {
  const address=new URL(url);
  return fetch(new URL(path,address),{
    method:body?'POST':'GET',
    headers:{'X-Workshop-Session':address.hash.slice(1),...(body?{'Content-Type':'application/json'}:{}),...extraHeaders},
    body:body?JSON.stringify(body):undefined,
  });
}

async function fixture(t,{build=null,cameraIsp}={}) {
  const root=await mkdtemp(join(tmpdir(),'rdk-workbench-upgrade-'));
  const directory=join(root,scope), id=randomUUID(), station=join(directory,'stations',id);
  const registry=join(station,'session-learner-isp-'+version);
  const stateFile=join(station,'workbench-state-learner-isp-'+version+'.json');
  await mkdir(station,{recursive:true});
  await writeFile(join(directory,'active-station'),id);
  await writeFile(stateFile,JSON.stringify({version:1,resume,submission:'idle',cameraIsp}));
  const view=await startWorkbench({},0,{}, {stateFile,workbenchBuild:build});
  await writeFile(registry,view.url);
  t.after(async()=>{
    const url=await readFile(registry,'utf8');
    if(url!==view.url) {
      const stopped=await request(url,'/session/retire',{});
      assert.equal(stopped.status,200);
      assert.equal((await stopped.json()).retiring,true);
    }
    if(view.server.listening) await new Promise(resolve=>view.server.close(resolve));
    await rm(root,{recursive:true,force:true});
  });
  return {session:workbenchSession(root),view,registry,stateFile};
}
const upgradeBlocked={message:'workbench_previous_version_running',hint:/打开课堂工作台/};

test('legacy classroom keeps its address for viewing and reopens the same station after exit',async t=>{
  const {session,view,registry,stateFile}=await fixture(t);
  const state=await readFile(stateFile,'utf8');
  await assert.rejects(session.open(),upgradeBlocked);
  await assert.rejects(session.sync({patch:{elapsedMinutes:84}}),upgradeBlocked);
  assert.equal(await session.open({allowPrevious:true}),view.url);
  assert.equal((await session.sync(undefined,{allowPrevious:true})).resume.run.id,resume.run.id);
  assert.equal(await readFile(registry,'utf8'),view.url);
  assert.equal(await readFile(stateFile,'utf8'),state);

  await new Promise(resolve=>view.server.close(resolve));
  const next=await session.open();
  assert.notEqual(next,view.url);
  assert.equal(await readFile(registry,'utf8'),next);
  const restarted=await session.sync();
  assert.equal(restarted.workbenchBuild,workbenchBuild);
  assert.deepEqual(restarted.resume,resumeWithRunEvidence());
});

const resumeWithRunEvidence=()=>({...resume,blockers:{},evidence:{...resume.evidence,run_id:resume.run.id}});

test('a cooperative worker refuses retirement during camera recovery or an in-flight write',async t=>{
  await t.test('camera recovery',async t=>{
    const {session,view,registry}=await fixture(t,{build:previousBuild,cameraIsp:{
      experimentId:resume.camera.experimentId,recoveryPending:true,changesActive:true,
    }});
    assert.equal((await request(view.url,'/session/retire',{}, {'X-Workshop-Session':'invalid'})).status,404);
    assert.equal((await request(view.url,'/session/retire',{}, {Origin:'https://example.invalid'})).status,404);
    await assert.rejects(session.open(),upgradeBlocked);
    assert.equal(await session.open({allowPrevious:true}),view.url);
    assert.equal(await readFile(registry,'utf8'),view.url);
    assert.equal(view.server.listening,true);
  });

  await t.test('in-flight session write',async t=>{
    const {view,session}=await fixture(t,{build:previousBuild});
    const arrived=once(view.server,'request');
    const url=new URL(view.url);
    const pending=httpRequest(new URL('/session',url),{method:'POST',
      headers:{'X-Workshop-Session':url.hash.slice(1),'Content-Type':'application/json'}});
    const received=once(pending,'response');
    pending.write('{"patch":');
    try {
      await arrived;
      await assert.rejects(session.open(),upgradeBlocked);
      assert.equal(view.server.listening,true);
      pending.end('{"elapsedMinutes":84}}');
      const [response]=await received;
      assert.equal(response.statusCode,200);
      response.resume();
    } finally {pending.destroy();}
  });
});

test('a cooperative idle worker retires before the replacement reuses its station',async t=>{
  const {session,view,registry,stateFile}=await fixture(t,{build:previousBuild});
  const closed=once(view.server,'close');
  const old=await readFile(stateFile,'utf8');
  const next=await session.open();
  await closed;
  assert.notEqual(next,view.url);
  assert.equal(await readFile(registry,'utf8'),next);
  assert.equal(await readFile(stateFile,'utf8'),old);
  const live=await session.sync();
  assert.equal(live.workbenchBuild,workbenchBuild);
  assert.deepEqual(live.resume,resumeWithRunEvidence());
  assert.equal(await session.open(),next);
});

test('practice calls replace an idle previous-build workbench instead of skipping the sync',async t=>{
  const {session,view,registry}=await fixture(t,{build:previousBuild});
  const closed=once(view.server,'close');
  const params={exposureEv:0.5,shadows:0,highlights:0,gamma:1,brightness:0,contrast:1,saturation:1,wbShift:0,denoise:0,sharpness:0};
  const synced=await session.syncPractice({mode:'lab',source:'chat',scene:'lowlight',params});
  await closed;
  assert.equal(synced.synced,true);
  assert.notEqual(synced.url,view.url);
  assert.equal(await readFile(registry,'utf8'),synced.url);
  const state=await session.readPractice();
  assert.equal(state?.state?.scene,'lowlight');
  assert.equal(state?.historyCount,1);
  // A second round gives the workbench something to undo, and undo returns to the first one.
  assert.equal((await session.syncPractice({mode:'lab',source:'chat',scene:'lowlight',params:{...params,exposureEv:1}})).synced,true);
  assert.equal((await session.readPractice())?.state?.params?.exposureEv,1);
  const undone=await session.undoPractice();
  assert.equal(undone?.ok,true);
  assert.equal((await session.readPractice())?.state?.params?.exposureEv,0.5);
  // Undo stays within one picture or scene: a round on another scene is not a version of this one.
  await session.syncPractice({mode:'lab',source:'chat',scene:'backlight',params:{...params,exposureEv:-0.5}});
  assert.equal((await session.readPractice())?.canUndo,false);
  assert.deepEqual(await session.undoPractice(),{ok:false,error:'practice_undo_unavailable'});
  assert.equal((await session.readPractice())?.state?.scene,'backlight');
});

test('a busy previous-build workbench is left alone by practice calls',async t=>{
  const {session,view,registry}=await fixture(t,{build:previousBuild,cameraIsp:{
    experimentId:resume.camera.experimentId,recoveryPending:true,changesActive:true,
  }});
  const synced=await session.syncPractice({mode:'lab',source:'chat',scene:'lowlight',params:{}});
  assert.deepEqual(synced,{synced:false});
  assert.equal(await session.readPractice(),null);
  assert.equal(view.server.listening,true);
  assert.equal(await readFile(registry,'utf8'),view.url);
});
