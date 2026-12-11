#!/usr/bin/env node
import { createServer } from 'node:http';
import { readFileSync, readdirSync, realpathSync, existsSync, lstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { plan as defaultPlan } from './course.mjs';
import { guideCourse, guideSchema, normalizedModelHash, presetModelHash } from './guide.mjs';
import { createCameraSource } from './camera-source.mjs';
import { awbTaskInput, ccmTaskInput, darkTaskInput, lscTaskInput, matchingDarkTask, validateCalibrationAction } from './calibration-chat.mjs';
import { boardEvidence, externalTrainingReceipt } from './course-evidence.mjs';
import { createBoardLauncher } from './board-launcher.mjs';
import { createRoboGo, trainingProfile } from './robogo.mjs';
import { readWorkbenchState, writeWorkbenchState } from './workbench-state.mjs';
import { renderIspExampleAsset } from './isp-example.mjs';
import { normalizePracticeRegions } from './practice-file.mjs';
import { normalizeColorShading } from '../web/isp-engine.mjs';
import { validDeviceMeasure, validDeviceThresholds } from './camera-objective.mjs';

const buildFiles=['../plugin.json','../skills/rdk-vision-workshop/assets/course-plan.json',
  ...['./','../web/'].flatMap(directory=>readdirSync(new URL(directory,import.meta.url),{withFileTypes:true})
    .filter(file=>file.isFile()&&/\.(?:mjs|html|css)$/.test(file.name)&&!file.name.endsWith('.test.mjs'))
    .map(file=>directory+file.name).sort())];
export const workbenchBuild=createHash('sha256').update(JSON.stringify(buildFiles.map(path=>
  [path,createHash('sha256').update(readFileSync(new URL(path,import.meta.url))).digest('hex')]))).digest('hex');
const cameraErrors=new Set(['camera_unconfigured','camera_credential_missing','camera_configuration_invalid','camera_service_unreachable','camera_auth_required',
  'camera_archive_missing','camera_response_invalid','camera_service_error','camera_frame_integrity_failed','camera_binding_invalid']);
const captureActions=new Set(['photo','baseline','retake','render']);
const rawReplayCaptureMetadataRequired='vision_raw_replay_capture_metadata_required';
const unconfirmedCapture=new Set(['camera_capture_unconfirmed','vision_device_transport_failed']);
const evidenceErrors=new Set(['training_receipt_unconfigured','training_receipt_invalid','board_archive_unconfigured','board_receipt_pending',
  'board_model_mismatch','board_receipt_changed','board_asset_missing','board_asset_integrity_failed','evidence_file_invalid',
  'board_comparison_unavailable','board_comparison_region_invalid','training_receipt_task_unverified']);
const focusPanels=new Set(['camera','camera-preflight','camera-capture','camera-isp','isp-learner','calibration-workbench','calibration-demo','training','comparison','board','delivery']);
const uiEventTypes=new Set(['stage_view','evidence_saved','camera_bound','camera_unbound','preflight_started','capture_started','isp_decision','blind_revealed','route_selected','export_downloaded','station_switched','prompt_copied']);
const maxSseClients=16;
const maxUiEvents=12;

function gammaCurveChange(before,after) {
  const original=before?.config?.modules?.gamma;
  const candidate=after?.config?.modules?.gamma;
  if(!original||original.mode!==candidate?.mode||![0,1].includes(original.mode)) return;
  const key=original.mode===0?'auto_attr.curve':'manual_attr.curve';
  const source=original[key],target=candidate[key];
  const valid=curve=>Array.isArray(curve)&&curve.length>=64&&curve.length<=4096&&curve.length%64===0&&
    curve.every(node=>Number.isInteger(node)&&node>=0&&node<=1023);
  if(!valid(source)||!valid(target)||source.length!==target.length) return;
  let changed=0,mostChanged=0,selected=0;
  for(let offset=0;offset<source.length;offset+=64) {
    const count=source.slice(offset,offset+64).filter((value,index)=>value!==target[offset+index]).length;
    changed+=count;
    if(count>mostChanged) {mostChanged=count;selected=offset;}
  }
  if(!changed) return;
  return {changed,row:selected/64+1,rows:source.length/64,
    before:source.slice(selected,selected+64),after:target.slice(selected,selected+64)};
}

function comparisonEligible(before,after) {
  if(!gammaCurveChange(before,after)) return false;
  const withoutCurve=({config})=>{
    const gamma={...config.modules.gamma};
    delete gamma[gamma.mode===0?'auto_attr.curve':'manual_attr.curve'];
    return {...config,modules:{...config.modules,gamma}};
  };
  return isDeepStrictEqual(withoutCurve(before),withoutCurve(after));
}

const routes = new Map([
  ['/', ['text/html', '../web/index.html']],
  ['/style.css', ['text/css', '../web/style.css']],
  ['/app.mjs', ['text/javascript', '../web/app.mjs']],
  ['/calibration-exercise.mjs', ['text/javascript', '../web/calibration-exercise.mjs']],
  ['/calibration-panel.mjs', ['text/javascript', '../web/calibration-panel.mjs']],
  ['/camera-panel.mjs', ['text/javascript', '../web/camera-panel.mjs']],
  ['/capture-panel.mjs', ['text/javascript', '../web/capture-panel.mjs']],
  ['/preflight-panel.mjs', ['text/javascript', '../web/preflight-panel.mjs']],
  ['/isp-panel.mjs', ['text/javascript', '../web/isp-panel.mjs']],
  ['/isp-demo.mjs', ['text/javascript', '../web/isp-demo.mjs']],
  ['/isp-engine.mjs', ['text/javascript', '../web/isp-engine.mjs']],
  ['/image-compare.mjs', ['text/javascript', '../web/image-compare.mjs']],
  ['/iq-metrics.mjs', ['text/javascript', '../web/iq-metrics.mjs']],
  ['/isp-demo/manifest.json', ['application/json', '../web/isp-demo/manifest.json']],
  ['/board-panel.mjs', ['text/javascript', '../web/board-panel.mjs']],
  ['/zip.mjs', ['text/javascript', '../web/zip.mjs']],
  ['/guide.mjs', ['text/javascript', './guide.mjs']],
  ['/steps.mjs', ['text/javascript', './steps.mjs']],
]);
const demoManifest=JSON.parse(readFileSync(new URL('../web/isp-demo/manifest.json',import.meta.url),'utf8'));
for(const sample of demoManifest.samples) {
  for(const phase of ['before','after']) {
    const file=sample[phase]?.image;
    if(file) routes.set('/isp-demo/'+file,['image/jpeg','../web/isp-demo/'+file]);
  }
}
routes.set('/isp-example/scenes.json',['application/json','../web/isp-example/scenes.json']);
const exampleScenes=JSON.parse(readFileSync(new URL('../web/isp-example/scenes.json',import.meta.url),'utf8')).scenes;
for(const scene of exampleScenes) {
  const asset=scene.prefix+'gamma-20.'+scene.ext;
  routes.set(asset,[scene.mimeType,'../web'+asset]);
}
for(const [name,type] of [['result.json','application/json'],['preview.png','image/png'],
  ['static-calibrations.json','application/json'],['exercise.json','application/json'],
  ['flat-before.png','image/png'],['flat-after.png','image/png']]) {
  const path='/calibration-demo/'+name;
  routes.set(path,[type,'../web'+path]);
}
const files = new Map([...routes].map(([path,[type,name]])=>[path,[type,readFileSync(new URL(name,import.meta.url))]]));

function readDeveloperMachineProfile(file=process.env.RDK_VISION_COURSE_DEVMACHINE_PROFILE) {
  if(!file) return {status:'unconfigured'};
  try {
    if(!isAbsolute(file)) throw new Error();
    const stat=lstatSync(file);
    if(!stat.isFile()||stat.size>8192||process.platform!=='win32'&&(stat.uid!==process.getuid()||stat.mode&0o022)) throw new Error();
    const document=JSON.parse(readFileSync(file,'utf8'));
    const fields=['connection','dataset','startCommand','logPath','artifactPath'];
    if(!document||Object.keys(document).length!==fields.length||!fields.every(key=>
      typeof document[key]==='string'&&document[key].trim().length>0&&document[key].length<=1000&&!/[\u0000-\u001f\u007f]/.test(document[key]))) throw new Error();
    return {status:'ready',...document};
  } catch {return {status:'invalid'};}
}

function readActiveQuickstartRuntime() {
  const file=process.env.RDK_VISION_COURSE_QUICKSTART_RUNTIME!==undefined
    ? process.env.RDK_VISION_COURSE_QUICKSTART_RUNTIME
    : join(homedir(),'.config','rdk-vision-workshop','quickstart','runtime.json');
  if(!file||!isAbsolute(file)||!existsSync(file)) return;
  try {
    const info=lstatSync(file);
    const posixPrivate=process.platform==='win32'||((info.mode&0o777)===0o600&&info.uid===process.getuid?.());
    if(!info.isFile()||info.isSymbolicLink()||info.size>32768||!posixPrivate) return;
    const data=JSON.parse(readFileSync(file,'utf8'));
    if(typeof data?.experimentId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(data.experimentId)) return;
    if(!Number.isSafeInteger(data.workbenchPid)||data.workbenchPid<=0) return;
    process.kill(data.workbenchPid,0);
    return data;
  } catch {return;}
}

export async function startWorkbench(input={}, port=0, cameraSource, {
  idleMs,roboGo=createRoboGo(),stateFile,practiceReturnUrl,stationActions,isActiveStation,stationKind,lastStation,priorTraining,
  classroomPlan:plan=defaultPlan,workbenchBuild:reportedBuild=workbenchBuild,onPracticeMirror
}={}) {
  const quickstart=cameraSource===undefined?readActiveQuickstartRuntime():undefined;
  cameraSource??=createCameraSource();
  const direct=plan.training.workflow==='devmachine';
  const stored=readWorkbenchState(stateFile);
  let verifiedRun=stored?.verifiedRun;
  let lockedRun=stored?.lockedRun;
  const initial={...(stored?.resume??input)};
  if(quickstart&&initial.camera===undefined&&!stored?.resume) initial.camera={experimentId:quickstart.experimentId};
  if(initial.run?.modelSha256!==undefined&&(initial.run.id!==verifiedRun?.id||initial.run.modelSha256!==verifiedRun?.modelSha256)) {
    initial.run={...initial.run};delete initial.run.modelSha256;
  }
  let resume=guideCourse(plan,initial).resume;
  let revision=0;
  let inspected;
  let preflight;
  let preflightRunning=false;
  let cameraIsp=stored?.cameraIsp;
  if(cameraIsp?.gamma&&!cameraIsp.rounds?.length&&cameraIsp.gammaReadback) {
    cameraIsp={...cameraIsp,rounds:[{number:1,...cameraIsp.gamma,beforeReadback:cameraIsp.original,
      gammaReadback:cameraIsp.gammaReadback,legacy:true}]};
  }
  if(cameraIsp?.running) {
    const {running,...saved}=cameraIsp;
    cameraIsp={...saved,error:saved.recoveryPending?'camera_isp_restore_unconfirmed':'camera_isp_operation_interrupted'};
  }
  let ispBusy=false;
  let cameraCapture=stored?.cameraCapture;
  if(cameraCapture?.running) {
    const {running,...saved}=cameraCapture;
    cameraCapture={...saved,errors:{...saved.errors,[running]:'camera_capture_unconfirmed'}};
  }
  let cameraJob=false;
  let creatingDarkTask=false;
  let calibrationSnapshot;
  function recordCalibrationSnapshot(experimentId,catalog) {
    if(!experimentId||!Array.isArray(catalog?.engines)||!Array.isArray(catalog?.tasks)||!Array.isArray(catalog?.samples)) return;
    calibrationSnapshot={
      experimentId,
      readyEngines:catalog.engines.filter(e=>e?.available).map(e=>e.id),
      completedOps:[...new Set(catalog.tasks.filter(t=>t?.status==='completed').map(t=>t.operation))],
      taskCount:catalog.tasks.length,
      rawCount:catalog.samples.length,
    };
  }
  const calibrationRequests=new Map();
  const calibrationErrorCode=error=>/^(camera|vision)_[a-z0-9_]{1,90}$/.test(error.message)?
    error.message:'camera_calibration_invalid';
  const board=boardEvidence();
  const presetBoard=process.env.RDK_VISION_COURSE_PRESET_BOARD_ARCHIVE?boardEvidence(process.env.RDK_VISION_COURSE_PRESET_BOARD_ARCHIVE):board;
  const boardLauncherFile=process.env.RDK_VISION_COURSE_BOARD_LAUNCHER??quickstart?.launcherPath;
  const boardLauncher=createBoardLauncher(boardLauncherFile,{onChange:()=>emitEvent('board')});
  let lastRoboGoCheck, checkingRoboGo;
  let preparedTraining, submittingTraining=false, authorizationRound=0, submission=stored?.submission??'idle';
  let focusSeq=0, focusTarget=null;
  let practiceSyncSeq=0, practiceSyncState=null, practiceSyncPayload=null, practiceCustomImage=null;
  let practiceRegions=[], practiceRegionsSize=null;
  const practiceHistory=[];
  const maxPracticeHistory=20;
  // Undo returns to an earlier version of the same picture or scene; another one is not a version of it.
  const practiceTarget=round=>`${round.scene??'custom'}|${round.hasCustomImage?round.customImageLabel??'':''}`;
  const undoableIndex=()=>{
    const last=practiceHistory.at(-1);
    if(!last) return -1;
    const target=practiceTarget(last);
    for(let i=practiceHistory.length-2;i>=0;i--) if(practiceTarget(practiceHistory[i])===target) return i;
    return -1;
  };
  const uiEvents=[];
  const sseClients=new Set();
  const sseHeartbeat=setInterval(()=>{
    for(const client of sseClients) {
      try { client.write(': ping\n\n'); } catch { sseClients.delete(client); }
    }
  },25000);
  sseHeartbeat.unref();
  function emitEvent(topic, detail={}) {
    if(!sseClients.size) return;
    const payload='event: update\ndata: '+JSON.stringify({topic,revision,focusSeq,at:new Date().toISOString(),...detail})+'\n\n';
    for(const client of sseClients) {
      try { client.write(payload); } catch { sseClients.delete(client); }
    }
  }
  function closeSseClients() {
    clearInterval(sseHeartbeat);
    for(const client of sseClients) {
      try { client.end(); } catch {}
    }
    sseClients.clear();
  }
  const PRACTICE_PARAM_BOUNDS=[
    ['exposureEv',[-2,2]],['shadows',[-100,100]],['highlights',[-100,100]],
    ['gamma',[0.55,1.45]],['brightness',[-60,60]],['contrast',[0.5,1.8]],
    ['saturation',[0,2]],['wbShift',[-50,50]],['wbTint',[-50,50]],['denoise',[0,1]],['sharpness',[0,2]],
  ];
  function practiceSnapshotPublic(includeImage=false) {
    return {
      state:practiceSyncState,
      historyCount:practiceHistory.length,
      canUndo:undoableIndex()>=0,
      history:practiceHistory.slice(-8).map(h=>({
        seq:h.seq,at:h.at,source:h.source,mode:h.mode,
        ...(h.scene?{scene:h.scene}:{}),
        ...(h.hasCustomImage?{hasCustomImage:true,customImageLabel:h.customImageLabel}:{}),
        ...(h.goal?{goal:h.goal}:{}),
        ...(h.params?{params:h.params}:{}),
      })),
      regions:practiceRegions,
      regionsSize:practiceRegionsSize,
      ...(includeImage&&practiceCustomImage?{
        customImageBase64:practiceCustomImage.bytes.toString('base64'),
        customImageMimeType:practiceCustomImage.mimeType,
        customImageLabel:practiceCustomImage.label,
      }:{}),
    };
  }
  function applyPracticeSync(input) {
    if(!input||typeof input!=='object'||Array.isArray(input)) throw new Error('invalid_practice_sync');
    const mode=input.mode==='gamma'?'gamma':'lab';
    const source=input.source==='ui'?'ui':'chat';
    const scene=typeof input.scene==='string'&&/^[a-z0-9_-]{1,40}$/.test(input.scene)?input.scene:undefined;
    const gamma=typeof input.gamma==='number'&&Number.isFinite(input.gamma)?Math.min(1.45,Math.max(0.55,input.gamma)):undefined;
    const goal=typeof input.goal==='string'?input.goal.replace(/[\u0000-\u001f\u007f]/gu,' ').trim().slice(0,180):undefined;
    let params;
    if(input.params&&typeof input.params==='object'&&!Array.isArray(input.params)) {
      const clean={};
      for(const [k,bounds] of PRACTICE_PARAM_BOUNDS) {
        const v=input.params[k];
        if(typeof v==='number'&&Number.isFinite(v)) clean[k]=Math.min(bounds[1],Math.max(bounds[0],v));
      }
      params=clean;
    }
    // The spatial colour correction travels with the version: present in the payload, or absent.
    const shading=input.shading===undefined||input.shading===null?undefined:normalizeColorShading(input.shading)??undefined;
    let hasCustomImage=Boolean(practiceCustomImage);
    let customImageLabel=practiceCustomImage?.label;
    if(typeof input.customImageBase64==='string'&&input.customImageBase64.length>0) {
      const bytes=Buffer.from(input.customImageBase64,'base64');
      if(bytes.length>6*1024*1024) throw new Error('practice_image_too_large');
      const mime=input.customImageMimeType==='image/png'?'image/png':'image/jpeg';
      customImageLabel=typeof input.customImageLabel==='string'?input.customImageLabel.slice(0,120):'本地图片';
      practiceCustomImage={bytes,mimeType:mime,label:customImageLabel};
      hasCustomImage=true;
    } else if(scene&&scene!=='custom') {
      practiceCustomImage=null;
      hasCustomImage=false;
      customImageLabel=undefined;
    }
    // Regions belong to one picture: they follow an explicit list, and a new picture drops them.
    const target=`${scene??'custom'}|${customImageLabel??''}`;
    if(Array.isArray(input.regions)) {
      practiceRegions=normalizePracticeRegions(input.regions);
      practiceRegionsSize=Array.isArray(input.regionsSize)&&input.regionsSize.length===2&&input.regionsSize.every(v=>Number.isFinite(v)&&v>0)?
        input.regionsSize.map(Math.round):null;
    } else if(practiceSyncState&&practiceTarget(practiceSyncState)!==target) {
      practiceRegions=[];
      practiceRegionsSize=null;
    }
    practiceSyncSeq++;
    const nextState={
      seq:practiceSyncSeq,mode,source,at:new Date().toISOString(),
      ...(scene?{scene}:{}),
      ...(gamma!==undefined?{gamma}:{}),
      ...(params?{params}:{}),
      ...(goal?{goal}:{}),
      ...(shading?{shading}:{}),
      ...(hasCustomImage?{hasCustomImage:true,customImageLabel}:{}),
    };
    practiceSyncState=nextState;
    practiceSyncPayload={...input,_mirrored:undefined};
    if(input.pushHistory!==false) {
      const last=practiceHistory.at(-1);
      const sameKey=input.coalesce===true&&last&&source==='ui'&&last.source==='ui'&&last.scene===nextState.scene&&
        Boolean(last.hasCustomImage)===Boolean(nextState.hasCustomImage)&&Date.now()-Date.parse(last.at)<2500;
      if(sameKey) practiceHistory[practiceHistory.length-1]=nextState;
      else {
        practiceHistory.push(nextState);
        while(practiceHistory.length>maxPracticeHistory) practiceHistory.shift();
      }
    }
    const enriched={...nextState,historyCount:practiceHistory.length,canUndo:undoableIndex()>=0};
    // Every sync answers with the regions that are now on record, so a picture change that cleared
    // them on the server is seen by the page that caused it.
    Object.assign(enriched,{regions:practiceRegions,regionsSize:practiceRegionsSize});
    practiceSyncState=enriched;
    if(source!=='ui'||input._broadcastUi===true) {
      emitEvent('practice',{practice:{...enriched,regions:practiceRegions,regionsSize:practiceRegionsSize}});
    }
    if(!input._mirrored) {
      const mirrorPayload={...input,_mirrored:true};
      if(practice) void practice.then(view=>{try{view.syncPractice(mirrorPayload);}catch{}},()=>{});
      if(onPracticeMirror) {try{onPracticeMirror(mirrorPayload);}catch{}}
    }
    return enriched;
  }
  function undoPracticeSync(input={}) {
    const index=undoableIndex();
    if(index<0) throw new Error('practice_undo_unavailable');
    const current=practiceHistory.at(-1);
    practiceHistory.length=index+1;
    const prev=practiceHistory.at(-1);
    if(practiceTarget(prev)!==practiceTarget(current)) {
      practiceRegions=[];
      practiceRegionsSize=null;
    }
    practiceSyncSeq++;
    const restored={
      ...prev,
      seq:practiceSyncSeq,
      source:'undo',
      at:new Date().toISOString(),
      historyCount:practiceHistory.length,
      canUndo:undoableIndex()>=0,
    };
    practiceSyncState={...restored,regions:practiceRegions,regionsSize:practiceRegionsSize};
    practiceSyncPayload={
      mode:restored.mode,scene:restored.scene,gamma:restored.gamma,params:restored.params,goal:restored.goal,
      ...(practiceCustomImage&&restored.hasCustomImage?{
        customImageBase64:practiceCustomImage.bytes.toString('base64'),
        customImageMimeType:practiceCustomImage.mimeType,
        customImageLabel:practiceCustomImage.label,
      }:{}),
    };
    emitEvent('practice',{practice:{...restored,regions:practiceRegions,regionsSize:practiceRegionsSize}});
    if(!input._mirrored) {
      if(practice) void practice.then(view=>{try{view.undoPractice({_mirrored:true});}catch{}},()=>{});
      if(onPracticeMirror) {try{onPracticeMirror({...practiceSyncPayload,pushHistory:false,_mirrored:true});}catch{}}
    }
    return restored;
  }
  function requestFocus(panel, round) {
    if(typeof panel!=='string'||!focusPanels.has(panel)) throw new Error('invalid_focus_panel');
    if(round!==undefined&&(!Number.isSafeInteger(round)||round<1||round>10)) throw new Error('invalid_focus_panel');
    focusSeq++;
    focusTarget={seq:focusSeq,panel,...(round!==undefined?{round}:{}),at:new Date().toISOString()};
    emitEvent('focus',{focus:focusTarget});
    return focusTarget;
  }
  function recordUiEvent(type, summary, stageId) {
    if(typeof type!=='string'||!uiEventTypes.has(type)) throw new Error('invalid_ui_event');
    const cleanSummary=typeof summary==='string'?summary.replace(/[\u0000-\u001f\u007f]/gu,' ').trim().slice(0,180):'';
    if(!cleanSummary) throw new Error('invalid_ui_event');
    const cleanStage=typeof stageId==='string'&&/^[a-z0-9_]{1,40}$/.test(stageId)?stageId:undefined;
    const now=Date.now();
    const prev=uiEvents.at(-1);
    if(prev&&prev.type===type&&prev.summary===cleanSummary&&now-Date.parse(prev.at)<3000) return prev;
    const entry={at:new Date(now).toISOString(),type,summary:cleanSummary,...(cleanStage?{stageId:cleanStage}:{})};
    uiEvents.push(entry);
    if(uiEvents.length>maxUiEvents) uiEvents.splice(0,uiEvents.length-maxUiEvents);
    return entry;
  }
  function cameraConfigHealth() {
    const file=process.env.RDK_CAMERA_WORKSHOP_CONFIG??join(homedir(),'.config','rdk-camera-workshop','connection.json');
    try {
      if(!isAbsolute(file)) return 'invalid';
      const resolved=realpathSync(file);
      const st=lstatSync(resolved);
      if(!st.isFile()||st.size>65536) return 'invalid';
      if(process.platform!=='win32'&&(st.uid!==process.getuid()||(st.mode&0o777)!==0o600)) return 'invalid';
      const parsed=JSON.parse(readFileSync(resolved,'utf8'));
      const url=new URL(parsed?.url);
      if(url.username||url.password||url.search||url.hash||!url.pathname.endsWith('/api/ops/vision-workshop/mcp')||
          !(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))||
          !['admin','sso'].includes(parsed?.auth?.type)||typeof parsed?.auth?.credentialFile!=='string'||!isAbsolute(parsed.auth.credentialFile)) {
        return 'invalid';
      }
      let credPath;
      try { credPath=realpathSync(parsed.auth.credentialFile); }
      catch(err) { return err?.code==='ENOENT'?'credential_missing':'invalid'; }
      const cst=lstatSync(credPath);
      if(!cst.isFile()||cst.size===0||cst.size>16384) return 'invalid';
      if(process.platform!=='win32'&&(cst.uid!==process.getuid()||(cst.mode&0o777)!==0o600)) return 'invalid';
      return readFileSync(credPath,'utf8').trim()?'configured':'invalid';
    } catch(error) {
      return error?.code==='ENOENT'?'unconfigured':'invalid';
    }
  }
  function stationHealth() {
    const mediaDir=process.env.RDK_VISION_COURSE_STUDIO_MEDIA_DIR;
    const mediaDirConfigured=Boolean(mediaDir&&isAbsolute(mediaDir));
    if(practiceReturnUrl) {
      return {practice:true,studio:{mediaDirConfigured,liveEvents:true}};
    }
    const pf=readPreflight();
    const pfChecks=pf?.checks?Object.values(pf.checks):[];
    const preflightStatus=pf?.running?'running':pfChecks.length&&pfChecks.every(c=>c.status==='passed')?'passed':
      pfChecks.some(c=>c.status==='blocked')?'blocked':'idle';
    const isp=storedIsp();
    const cal=calibrationSnapshot&&resume.camera?.experimentId&&calibrationSnapshot.experimentId===resume.camera.experimentId?calibrationSnapshot:null;
    const devMachine=direct?readDeveloperMachineProfile():undefined;
    const launcher=boardLauncher.status(boardSelection());
    return {
      camera:{
        configStatus:cameraConfigHealth(),
        bound:Boolean(resume.camera?.experimentId),
        experimentId:resume.camera?.experimentId??null,
        title:inspected?.experiment?.title??null,
        sensorModel:inspected?.experiment?.sensorModel??null,
        preflightStatus,
        preflightCode:pf?.checks?.service?.code??pf?.checks?.board?.code??pf?.checks?.frame?.code??null,
      },
      isp:{
        hasOriginal:Boolean(isp?.original),
        roundsCompleted:isp?.rounds?.length??0,
        recoveryPending:Boolean(isp?.recoveryPending),
        changesActive:Boolean(isp?.changesActive),
      },
      calibration:{
        known:Boolean(cal),
        readyEngines:cal?cal.readyEngines:[],
        completedOps:cal?cal.completedOps:[],
        taskCount:cal?cal.taskCount:0,
        rawCount:cal?cal.rawCount:0,
      },
      training:direct?{
        mode:'devmachine',
        profileStatus:devMachine.status,
        runId:resume.run?.id??null,
        runState:resume.run?.state??null,
      }:{
        mode:'robogo',
        connected:Boolean(roboGo.connected?.()),
        runId:resume.run?.id??null,
        runState:resume.run?.state??null,
      },
      board:{
        path:resume.path??null,
        launcherReady:launcher.ready,
        launcherReason:launcher.reason??null,
        hasBoardArchive:Boolean(process.env.RDK_VISION_COURSE_BOARD_ARCHIVE),
        hasPresetArchive:Boolean(process.env.RDK_VISION_COURSE_PRESET_BOARD_ARCHIVE),
      },
      studio:{
        mediaDirConfigured,
        liveEvents:true,
      },
    };
  }
  const persist=(next=resume)=>writeWorkbenchState(stateFile,{resume:next,submission,verifiedRun,lockedRun,cameraCapture,cameraIsp});
  const selectedModelHash=()=>resume.path==='B'?presetModelHash(resume.evidence.preset_model)
    :resume.path==='C'||resume.run?.source==='robogo'&&resume.run.modelSha256!==normalizedModelHash(resume.evidence.x5_model_hash)
      ?undefined:normalizedModelHash(resume.evidence.x5_model_hash);
  const boardBinding=()=>({path:resume.path,modelHash:selectedModelHash(),experimentId:resume.camera?.experimentId});
  function boardSelection() {
    const isp=storedIsp();
    const readback=isp?.reloadReadback??isp?.rounds?.findLast(round=>round.decision?.choice==='keep')?.gammaReadback;
    const approvedIsp=readback?.config&&isp?.original?.config&&readback.hash!==isp.original.hash?
      {config:readback.config,hash:readback.hash,originalConfig:isp.original.config,originalHash:isp.original.hash}:undefined;
    return {...boardBinding(),approvedIsp,comparisonEligible:Boolean(approvedIsp&&comparisonEligible(isp.original,readback)),
      available:guideCourse(plan,resume).routing.choices.some(choice=>choice.id===resume.path&&choice.available),
      cameraBusy:cameraJob||ispBusy||preflightRunning||cameraIsp?.recoveryPending||cameraIsp?.changesActive};
  }
  const selectedBoard=()=>boardLauncher.evidence(boardBinding())??(resume.path==='B'?presetBoard:board);
  function checkTrainingWindow() {
    if(!stateFile) throw new Error('robogo_state_required');
    if(resume.run||resume.evidence.run_id) throw new Error('robogo_run_exists');
    if(submittingTraining||submission!=='idle') throw new Error('robogo_submit_unconfirmed');
    const minute=resume.elapsedMinutes;
    if(minute===undefined||minute<plan.deadlines.submitStart||minute>=plan.deadlines.submitBy) throw new Error('robogo_submit_window');
    const {training_image_unavailable:_,...remainingBlockers}=resume.blockers;
    if(guideCourse(plan,{...resume,blockers:remainingBlockers}).nextStep?.stageId!=='train') throw new Error('robogo_training_step_required');
  }
  async function prepareTraining() {
    checkTrainingWindow();
    if(await priorTraining?.()) throw new Error('robogo_other_station_run');
    const round=authorizationRound;
    const profile=await trainingProfile();
    const ref=await roboGo.prepare(profile.input);
    checkTrainingWindow();
    if(switchingStation||isActiveStation&&!await isActiveStation()) throw new Error('robogo_plan_changed');
    if(round!==authorizationRound) throw new Error('robogo_plan_changed');
    if(resume.blockers.training_image_unavailable) update({},['training_image_unavailable']);
    const confirmationId=randomUUID();
    preparedTraining={ref,confirmationId,expires:Date.now()+120000};
    return {confirmationId,parameters:profile.input};
  }
  async function submitTraining(confirmationId) {
    checkTrainingWindow();
    const prepared=preparedTraining;
    if(!prepared||Date.now()>=prepared.expires) throw new Error('robogo_plan_expired');
    if(confirmationId!==prepared.confirmationId) throw new Error('robogo_plan_changed');
    submittingTraining=true;
    preparedTraining=undefined;
    try {
      if(await priorTraining?.()) throw new Error('robogo_other_station_run');
      if(switchingStation||isActiveStation&&!await isActiveStation()) throw new Error('robogo_plan_changed');
      submission='pending';
      persist();
      const run=await roboGo.submit(prepared.ref);
      lockedRun=run;
      submission='accepted';
      verifiedRun=run;
      return update({run:{...run,checkedAtMinute:resume.elapsedMinutes}});
    } catch(error) {
      if(submission==='idle') throw error;
      if(!lockedRun) submission='pending';
      throw new Error('robogo_submit_unconfirmed');
    } finally {submittingTraining=false;}
  }
  async function refreshRoboGo(force=false) {
    const run=resume.run;
    if(run?.source!=='robogo') throw new Error('robogo_run_required');
    if(checkingRoboGo?.id===run.id) return checkingRoboGo.promise;
    if(!force&&lastRoboGoCheck?.id===run.id&&Date.now()-lastRoboGoCheck.time<15000) return read();
    const promise=(async()=>{
      const result=await roboGo.refresh(run.id,{name:run.name,receipt:run.receipt});
      if(resume.run?.source!=='robogo'||resume.run.id!==result.id) throw new Error('run_receipt_mismatch');
      const elapsedMinutes=resume.elapsedMinutes;
      verifiedRun=result;
      lockedRun=result;submission='accepted';
      const next=update({run:{...result,...(elapsedMinutes!==undefined?{checkedAtMinute:elapsedMinutes}:{}),
        ...(resume.run.etaMinute!==undefined?{etaMinute:resume.run.etaMinute}:{})},
        ...(result.modelSha256&&!resume.evidence.x5_model_hash?{evidence:{x5_model_hash:'sha256:'+result.modelSha256}}:{})});
      lastRoboGoCheck={id:run.id,time:Date.now()};
      return next;
    })();
    checkingRoboGo={id:run.id,promise};
    try {return await promise;}
    finally {if(checkingRoboGo?.promise===promise) checkingRoboGo=undefined;}
  }
  function read() { return {resume,revision}; }
  function readPreflight() {
    return preflight?.experimentId===(resume.camera?.experimentId??null)?preflight:undefined;
  }
  function queuePreflight() {
    if(preflightRunning||cameraJob||ispBusy) throw new Error('camera_capture_busy');
    const binding=resume.camera;
    const result={experimentId:binding?.experimentId??null,startedAt:new Date().toISOString(),running:true,
      checks:{service:{status:'checking'},board:{status:'waiting'},frame:{status:'waiting'}}};
    preflight=result;
    preflightRunning=true;
    emitEvent('preflight',{running:true});
    void (async()=>{
      try {
        await cameraSource.preflight(binding,(layer,receipt)=>{
          result.checks[layer]={...receipt,checkedAt:new Date().toISOString()};
          emitEvent('preflight',{layer,status:receipt.status});
        });
        if(binding?.experimentId&&binding.experimentId===resume.camera?.experimentId&&
           Object.values(result.checks).every(check=>check.status==='passed')) {
          const {board,sensorModel,mode,receiptId}=result.checks.board;
          update({evidence:{plugin_tools_available:'本轮相机服务与实时帧预检通过',
            current_device_identity:[board,sensorModel,mode,receiptId].filter(Boolean).join(' · ').slice(0,300)}},
            ['vision_device_transport_failed']);
        }
      } catch {
        result.checks.service={status:'blocked',code:'camera_service_error',checkedAt:new Date().toISOString()};
      } finally {
        result.running=false;
        result.completedAt=new Date().toISOString();
        preflightRunning=false;
        emitEvent('preflight',{running:false});
      }
    })();
    return result;
  }
  function storedIsp() {
    return cameraIsp?.experimentId===resume.camera?.experimentId?cameraIsp:undefined;
  }
  function ispStatus() {
    const status=storedIsp();
    if(!status) return;
    const {original,readback,gammaReadback,reloadReadback,exposure,rounds=[],adjustments=[],...details}=status;
    const summary=({config,...metadata})=>{
      const gamma=config?.modules?.gamma;
      const curve=gamma?.mode===0?gamma['auto_attr.curve']:gamma?.mode===1?gamma['manual_attr.curve']:null;
      const points=[0,16,32,48,63];
      return {...metadata,...(Array.isArray(curve)&&points.every(index=>Number.isFinite(curve[index]))?
        {curvePreview:{mode:gamma.mode,points:points.map(index=>curve[index])}}:{})};
    };
    const exposureSummary=()=>{
      const {beforeReadback,afterReadback,restorationReadback,...demo}=exposure;
      return {...demo,...(beforeReadback?{beforeReadback:summary(beforeReadback)}:{}),
        ...(afterReadback?{afterReadback:summary(afterReadback)}:{}),
        ...(restorationReadback?{restorationReadback:summary(restorationReadback)}:{})};
    };
    const trialSummaries=adjustments.map(item=>Object.fromEntries(Object.entries(item).map(([name,value])=>
      [name,name.endsWith('Readback')?summary(value):value])));
    return {...details,adjustments:trialSummaries,...(exposure?{exposure:exposureSummary()}:{}),
      ...(original?{original:summary(original)}:{}),...(readback?{readback:summary(readback)}:{}),
      ...(gammaReadback?{gammaReadback:summary(gammaReadback)}:{}),...(reloadReadback?{reloadReadback:summary(reloadReadback)}:{}),
      rounds:rounds.map(({beforeReadback,gammaReadback,decisionReadback,resetReadback,...round})=>{
        const curveChange=gammaCurveChange(beforeReadback,gammaReadback);
        return {...round,...(curveChange?{curveChange}:{}),
          ...(beforeReadback?{beforeReadback:summary(beforeReadback)}:{}),gammaReadback:summary(gammaReadback),
          ...(decisionReadback?{decisionReadback:summary(decisionReadback)}:{}),...(resetReadback?{resetReadback:summary(resetReadback)}:{})};
      })};
  }
  function saveIsp(value) {
    const previous=cameraIsp;
    cameraIsp=value;
    try {persist();emitEvent('isp');}
    catch(error) {cameraIsp=previous;throw error;}
  }
  function queueIsp(action,goal,{round,choice,reason,field,expected,value,trial,candidateId,values,measure,thresholds}={}) {
    const validText=(input,max)=>typeof input==='string'&&input.trim().length>0&&input.trim().length<=max&&!/[\u0000-\u001f\u007f]/u.test(input);
    const isChoice=['keep','restore'].includes(choice)&&validText(reason,180);
    const validMultiValues=values&&typeof values==='object'&&!Array.isArray(values)&&
      Object.keys(values).length>=1&&Object.keys(values).length<=8&&
      Object.entries(values).every(([k,v])=>['exposureUs','gain','redGain','blueGain','brightness','contrast','saturation','hue'].includes(k)&&typeof v==='number'&&Number.isFinite(v));
    if(!['save','gamma','gamma_prepare','gamma_apply','gamma_discard','decision','reload','revert','restore','exposure','learner_options','learner_apply','learner_decision','auto_plan','multi_apply'].includes(action)||
      (['gamma','gamma_prepare'].includes(action)&&!validText(goal,180))||
      (action==='gamma_apply'&&!/^[a-f0-9-]{36}$/u.test(candidateId??''))||
      (['learner_apply','auto_plan','multi_apply'].includes(action)&&(goal!==undefined&&!validText(goal,180)||reason!==undefined&&!validText(reason,180)))||
      (action==='decision'&&(![1,2].includes(round)||!isChoice))||
      (action==='learner_apply'&&(!/^[a-zA-Z]{1,40}$/.test(field??'')||typeof field!=='string'||!Number.isFinite(expected)||!Number.isFinite(value)))||
      (action==='multi_apply'&&!validMultiValues)||
      (measure!==undefined&&(action!=='multi_apply'||!validDeviceMeasure(measure)))||
      (thresholds!==undefined&&(action!=='multi_apply'||!validDeviceThresholds(thresholds)))||
      (action==='learner_decision'&&(!Number.isSafeInteger(trial)||!isChoice))) {
      throw new Error('camera_isp_action_invalid');
    }
    const binding=resume.camera;
    if(!binding) throw new Error('camera_binding_invalid');
    if(ispBusy||cameraJob||preflightRunning) throw new Error('camera_capture_busy');
    if(cameraIsp?.recoveryPending&&cameraIsp.experimentId!==binding.experimentId) throw new Error('camera_recovery_required');
    const current=storedIsp();
    if(action==='save'&&current?.original) return ispStatus();
    if(action!=='save'&&!current?.original) throw new Error('camera_isp_snapshot_missing');
    if((action==='restore'||action==='revert')&&current.stop) return ispStatus();
    if(['gamma','gamma_prepare','gamma_apply','reload','exposure','learner_apply','learner_options'].includes(action)&&(current.recoveryPending||current.changesActive||current.stop)) throw new Error('camera_recovery_required');
    if(['auto_plan','multi_apply'].includes(action)&&(current.recoveryPending||current.stop)) throw new Error('camera_recovery_required');
    const rounds=current?.rounds??[];
    const nextRound=rounds.length+1;
    const selected=rounds.at(-1);
    const adjustments=current?.adjustments??[];
    const active=adjustments.find(item=>item.number===current?.activeAdjustment);
    if(action==='learner_apply'&&selected&&!selected.decision) throw new Error('camera_gamma_round_locked');
    if(action==='learner_apply'&&current.gammaProposal) throw new Error('camera_gamma_proposal_pending');
    if(action==='learner_apply'&&!current.learnerOptions?.some(item=>item.id===field&&!item.disabled&&item.value===expected)) {
      throw new Error('camera_learner_control_changed');
    }
    if(action==='learner_decision'&&(!active||trial!==active.number||active.decision||!active.after||
        !current.changesActive||current.recoveryPending||current.stop)) throw new Error('camera_learner_trial_locked');
    if(action==='exposure'&&selected&&!selected.decision) throw new Error('camera_gamma_round_locked');
    if(['gamma','gamma_prepare','gamma_apply'].includes(action)&&(nextRound>2||selected&&!selected.decision||round!==undefined&&round!==nextRound)) {
      throw new Error('camera_gamma_round_locked');
    }
    if(action==='gamma_apply'&&(!current.gammaProposal||current.gammaProposal.candidateId!==candidateId||
        current.gammaProposal.number!==nextRound)) throw new Error('camera_gamma_proposal_changed');
    if(action==='gamma_discard') {
      const next={...current,stage:'saved'};
      delete next.gammaProposal;
      delete next.error;
      saveIsp(next);
      return ispStatus();
    }
    if(action==='decision'&&(round!==selected?.number||selected.decision||current.stop||choice==='keep'&&
      (!current.changesActive||current.recoveryPending||current.stage==='gamma_reloaded'))) throw new Error('camera_gamma_round_locked');
    if(action==='reload'&&(!current.gamma?.candidateId||!current.gammaReadback||!current.restored)) {
      throw new Error('camera_gamma_reload_required');
    }
    const status={...current,experimentId:binding.experimentId,running:action,
      stage:action==='save'?'snapshot':'checking',
      recoveryPending:['restore','revert'].includes(action)||['decision','learner_decision'].includes(action)&&choice==='restore'||current?.recoveryPending===true};
    delete status.error;
    if(!['gamma_apply','learner_options'].includes(action)) delete status.gammaProposal;
    if(action!=='learner_apply') {
      delete status.learnerOptions;
      delete status.learnerOptionsReadAt;
    }
    saveIsp(status);
    ispBusy=true;
    void (async()=>{
      try {
        if(action==='save') {
          status.original=await cameraSource.saveOriginalIsp(binding);
          status.stage='saved';
          saveIsp({...status});
          update({evidence:{original_snapshot:status.original.baselineId+' · sha256:'+status.original.hash}});
        } else if(action==='learner_options') {
          status.learnerOptions=await cameraSource.getLearnerOptions(binding,status.original);
          status.learnerOptionsReadAt=new Date().toISOString();
          status.stage=status.gammaProposal?'gamma_proposed':'learner_ready';
        } else if(action==='auto_plan') {
          status.autoPlan=await cameraSource.autoPlanHardwareIsp(binding,status.original,goal?.trim()??'');
          status.stage='auto_planned';
        } else if(action==='multi_apply') {
          delete status.learnerOptions;
          delete status.learnerOptionsReadAt;
          const number=(adjustments.at(-1)?.number??0)+1;
          let record={number,kind:'multi',entry:'ai_multi_tune',
            ...(goal?{goal:goal.trim()}:{}),...(reason?{reason:reason.trim()}:{})};
          await cameraSource.multiHardwareTrial(binding,status.original,{values,goal:goal?.trim(),reason:reason?.trim(),measure,thresholds},(stage,progress,writing)=>{
            status.stage=stage;
            if(progress) {
              record={...record,...progress};
              status.adjustments=[...adjustments,record];
            }
            if(writing) {
              status.activeAdjustment=number;
              status.recoveryPending=true;
              delete status.readback;
              delete status.stopPending;
            }
            saveIsp({...status});
          });
          Object.assign(status,{stage:'multi_saved',recoveryPending:false,changesActive:true});
        } else if(action==='learner_apply') {
          delete status.learnerOptions;
          delete status.learnerOptionsReadAt;
          const number=(adjustments.at(-1)?.number??0)+1;
          let record={number,field,...(goal?{goal:goal.trim()}:{}),...(reason?{reason:reason.trim()}:{}),
            entry:goal||reason?'guided':'manual'};
          await cameraSource.learnerTrial(binding,status.original,{field,expected,value},(stage,progress,writing)=>{
            status.stage=stage;
            if(progress) {
              record={...record,...progress};
              status.adjustments=[...adjustments,record];
            }
            if(writing) {
              status.activeAdjustment=number;
              status.recoveryPending=true;
              delete status.readback;
              delete status.stopPending;
            }
            saveIsp({...status});
          });
          Object.assign(status,{stage:'learner_saved',recoveryPending:false,changesActive:true});
        } else if(action==='learner_decision'&&choice==='keep') {
          const decisionReadback=await cameraSource.confirmIsp(binding,status.original,active.afterReadback.hash);
          status.adjustments=adjustments.map(item=>item===active?{...item,decisionReadback,
            decision:{choice,reason:reason.trim(),recordedAt:new Date().toISOString()}}:item);
          status.stage='learner_saved';
        } else if(action==='exposure') {
          status.exposure={};
          let writeStarted=false;
          try {
            await cameraSource.exposureTrial(binding,status.original,(stage,progress,writing)=>{
              status.stage=stage;
              if(progress) status.exposure={...status.exposure,...progress};
              if(writing) {
                status.recoveryPending=true;
                status.exposure.recoveryPending=true;
              }
              saveIsp({...status});
              if(writing) writeStarted=true;
            });
          } catch(error) {
            status.exposure.error=/^(vision|camera)_[a-z0-9_]{1,90}$/.test(error.message)?error.message:'camera_isp_recording_failed';
          } finally {
            if(writeStarted) {
              const {readback}=await cameraSource.restoreOriginalIsp(binding,status.original,{
                stopStream:false,captureRestored:false,
                onPhase(stage) {
                  status.stage=stage;
                  // Recovery must still run if the evidence disk became unavailable.
                  try {saveIsp({...status});} catch {}
                },
              });
              status.exposure={...status.exposure,restorationReadback:readback,recoveryPending:false};
            }
            status.recoveryPending=false;
            status.stage=status.exposure.error?'exposure_incomplete':'exposure_restored';
          }
        } else if(action==='gamma_prepare'||action==='gamma'||action==='gamma_apply') {
          delete status.pendingGamma;
          const onPhase=(stage,progress,applyStarted)=>{
            status.stage=stage;
            if(progress) status.pendingGamma={...status.pendingGamma,...progress};
            if(applyStarted) {
              status.recoveryPending=true;
              delete status.gammaProposal;
              delete status.readback;
              delete status.stopPending;
              delete status.gammaReadback;
            }
            saveIsp({...status});
          };
          const proposal=action==='gamma_apply'?status.gammaProposal:{
            ...await cameraSource.prepareGamma(binding,status.original,goal.trim(),onPhase),
            number:nextRound,goal:goal.trim()};
          if(action==='gamma_prepare') {
            Object.assign(status,{gammaProposal:proposal,stage:'gamma_proposed'});
            delete status.pendingGamma;
            return;
          }
          const result=await cameraSource.applyPreparedGamma(binding,status.original,proposal,onPhase);
          status.gamma={before:result.before,after:result.after,candidateId:result.candidateId};
          status.gammaReadback=result.readback;
          status.rounds=[...rounds,{number:nextRound,goal:proposal.goal,model:proposal.model,modelReasons:proposal.reasons,
            ...status.gamma,beforeReadback:result.beforeReadback,
            gammaReadback:result.readback}];
          delete status.pendingGamma;
          delete status.restored;
          delete status.reloaded;
          delete status.reloadReadback;
          delete status.comparisonIssue;
          Object.assign(status,{stage:'gamma_saved',recoveryPending:false,changesActive:true});
          saveIsp({...status});
          update({evidence:{[nextRound===1?'gamma_readback':'trial_readback']:'sha256:'+result.readback.hash+' · '+result.readback.receiptId,
            [nextRound===1?'gamma_fresh_frame':'trial_fresh_frame']:result.after.id+' · SDK '+result.after.sdkTimestampNs}});
        } else if(action==='decision'&&choice==='keep') {
          const decisionReadback=await cameraSource.confirmIsp(binding,status.original,selected.gammaReadback.hash);
          status.rounds=[...rounds.slice(0,-1),{...selected,decisionReadback,decision:{choice,reason:reason.trim(),recordedAt:new Date().toISOString()}}];
          status.stage='gamma_saved';
          saveIsp({...status});
          update({evidence:{[round===1?'gamma_decision':'trial_decision']:'保留调整 · '+reason.trim()}});
        } else if(action==='reload') {
          const result=await cameraSource.reloadGamma(binding,status.original,
            {id:status.gamma.candidateId,hash:status.gammaReadback.hash},status.restored,(stage,applyStarted)=>{
              status.stage=stage;
              if(applyStarted) status.recoveryPending=true;
              saveIsp({...status});
            });
          Object.assign(status,{stage:'gamma_reloaded',recoveryPending:false,changesActive:true,
            reloaded:result.after,reloadReadback:result.readback});
          saveIsp({...status});
          update({evidence:{selected_tuning:status.gamma.candidateId+' · sha256:'+result.readback.hash,
            independent_readback:'sha256:'+result.readback.hash+' · '+result.readback.receiptId,
            tuning_reload_frame:result.after.id+' · SDK '+result.after.sdkTimestampNs}});
        } else {
          const exposureRecovery=status.exposure?.recoveryPending===true;
          const result=await cameraSource.restoreOriginalIsp(binding,status.original,{
            previousReadback:status.stopPending?status.readback:undefined,
            stopStream:action==='restore',
            captureRestored:!exposureRecovery,
            ...(active?{scene:'课堂单项对照 · '+active.label+' · 恢复后'}:{}),
            onPhase(stage,readback) {
              status.stage=stage;
              if(readback) {
                status.readback=readback;
                status.stopPending=stage==='stop';
              }
              saveIsp({...status});
            },
          });
          delete status.comparisonIssue;
          delete status.gammaProposal;
          Object.assign(status,result,{stage:action==='restore'?'stopped':'reverted',recoveryPending:false,changesActive:false,stopPending:false});
          if(exposureRecovery) status.exposure={...status.exposure,restorationReadback:result.readback,recoveryPending:false};
          if(active) {
            const decision=action==='learner_decision'?{choice,reason:reason.trim(),recordedAt:new Date().toISOString()}:active.decision;
            status.adjustments=adjustments.map(item=>item===active?{...item,restorationReadback:result.readback,
              ...(decision?{decision}:{}),...(result.restored?{restored:result.restored}:{})}:item);
            delete status.activeAdjustment;
          }
          if(selected&&action!=='restore'&&!exposureRecovery&&!active) {
            const evidence=action==='decision'?{decisionReadback:result.readback,
              decision:{choice,reason:reason.trim(),recordedAt:new Date().toISOString()}}:
              selected.resetReadback?{}:{resetReadback:result.readback};
            status.rounds=[...rounds.slice(0,-1),{...selected,...evidence,...(result.restored&&!selected.restored?{restored:result.restored}:{})}];
          }
          saveIsp({...status});
          const evidence=action==='restore'?{restoration_and_release:'ISP sha256:'+result.readback.hash+' · 停流回执 '+result.stop.receiptId}:
            !exposureRecovery&&!active&&result.restored&&status.gamma?.before&&status.gamma?.after?{A1_B_A2:[status.gamma.before.id,status.gamma.after.id,result.restored.id].join(' · ')}:{};
          if(action==='decision') evidence[round===1?'gamma_decision':'trial_decision']='恢复原值 · '+reason.trim();
          update({evidence},['recovery_unconfirmed']);
        }
      } catch(error) {
        if(action==='gamma_apply'&&!status.recoveryPending&&error.message==='camera_isp_snapshot_changed') {
          delete status.gammaProposal;
          status.error='camera_gamma_baseline_moved';
          return;
        }
        if(['decision','learner_decision'].includes(action)&&choice==='keep'&&error.message==='camera_isp_snapshot_changed') status.recoveryPending=true;
        status.error=/^(vision|camera)_[a-z0-9_]{1,90}$/.test(error.message)?error.message:'camera_isp_recording_failed';
        if(status.recoveryPending) {
          try {update({blockers:{recovery_unconfirmed:'ISP 恢复与停流待核对 · '+status.error}});} catch {}
        }
      } finally {
        delete status.running;
        try {saveIsp({...status});} catch {}
        ispBusy=false;
      }
    })();
    return ispStatus();
  }
  function captureStatus() {
    return cameraCapture?.experimentId===resume.camera?.experimentId?cameraCapture:undefined;
  }
  function saveCapture(value) {
    const previous=cameraCapture;
    cameraCapture=value;
    try {persist();emitEvent('capture');}
    catch(error) {cameraCapture=previous;throw error;}
  }
  function recordCapture(action,value) {
    const {photo,raw,isp,render}=value.assets;
    const describe=asset=>asset.id+' · sha256:'+asset.sha256;
    const evidence={};
    if(action==='photo'&&photo) evidence.fresh_camera_image=describe(photo);
    if(action!=='photo'&&raw&&isp&&render) Object.assign(evidence,{
      baseline_images:'同一固定场景 · '+value.scene+' · RAW 与 ISP 分次采集，重渲染来自本组 RAW',
      baseline_raw:describe(raw),baseline_isp:describe(isp),baseline_render:describe(render),
    });
    if(Object.keys(evidence).length) update({evidence});
  }
  async function captureParts(action,value,binding) {
    try {
      for(const kind of action==='photo'?['photo']:action==='render'?['render']:['raw','isp','render']) {
        if(kind!=='photo'&&value.assets[kind]) continue;
        if(kind==='render'&&!value.assets.raw) break;
        value.running=kind;
        delete value.errors[kind];
        saveCapture(structuredClone(value));
        try {
          const asset=await cameraSource.capture(binding,kind,{scene:kind==='photo'?'当前相机场景':value.scene,raw:value.assets.raw});
          value.assets[kind]=asset;
          inspected=undefined;
        } catch(error) {
          value.errors[kind]=/^vision_[a-z0-9_]{1,90}$/.test(error.message)||cameraErrors.has(error.message)||
            error.message==='camera_capture_unconfirmed'?error.message:'camera_service_error';
        }
        delete value.running;
        saveCapture(structuredClone(value));
        if(unconfirmedCapture.has(value.errors[kind])) break;
      }
      recordCapture(action,value);
    } finally {cameraJob=false;}
  }
  function queueCapture(action,scene) {
    if(!captureActions.has(action)) throw new Error('camera_capture_invalid');
    if(!resume.camera) throw new Error('camera_binding_invalid');
    if(cameraJob||preflightRunning||ispBusy) throw new Error('camera_capture_busy');
    if(cameraIsp?.recoveryPending) throw new Error('camera_recovery_required');
    if((action==='baseline'||action==='retake')&&
        (typeof scene!=='string'||!scene.trim()||scene.trim().length>100||/[\u0000-\u001f\u007f]/u.test(scene))) throw new Error('camera_scene_required');
    const binding=resume.camera;
    const previous=captureStatus()??{experimentId:binding.experimentId,assets:{},errors:{}};
    const next=structuredClone(previous);
    if(action==='photo') {
      next.photoRequestId=randomUUID();
      delete next.assets.photo;
      delete next.errors.photo;
    }
    else if(action==='retake'||!previous.scene) {
      for(const kind of ['raw','isp','render']) {delete next.assets[kind];delete next.errors[kind];}
      next.scene=scene?.trim();
    }
    if(action==='render'&&(!next.assets.raw||next.assets.render)) throw new Error('camera_render_raw_required');
    if(action==='baseline'&&next.scene!==scene.trim()) throw new Error('camera_scene_changed');
    if(action==='baseline'&&next.assets.raw&&next.assets.isp&&next.assets.render&&!next.recording) return previous;
    if((action==='baseline'||action==='render')&&next.errors.render===rawReplayCaptureMetadataRequired) {
      throw new Error(next.errors.render);
    }
    if(action==='baseline'&&['raw','isp','render'].some(kind=>unconfirmedCapture.has(next.errors[kind]))||
       action==='render'&&unconfirmedCapture.has(next.errors.render)) throw new Error('camera_capture_unconfirmed');
    delete next.recording;
    cameraJob=true;
    void captureParts(action,next,binding).catch(()=>{
      if(cameraCapture?.experimentId===binding.experimentId) {
        const {running,...saved}=cameraCapture;
        cameraCapture={...saved,recording:'camera_recording_failed',
          ...(running?{errors:{...saved.errors,[running]:'camera_capture_unconfirmed'}}:{})};
      }
    });
    return captureStatus();
  }
  function update(patch, clearBlockers=[], replace=false) {
    if (!patch || typeof patch!=='object' || Array.isArray(patch) || !Array.isArray(clearBlockers) ||
        clearBlockers.some(code=>typeof code!=='string'||!Object.hasOwn(guideSchema.properties.blockers.properties,code))) {
      throw new Error('invalid_session_update');
    }
    const current=replace?{}:resume;
    const blockers={...current.blockers,...patch.blockers};
    for (const code of clearBlockers) delete blockers[code];
    const boundCloudRun=resume.run?.source==='robogo'?resume.run:undefined;
    const previousId=boundCloudRun?.id??current.run?.id??current.evidence?.run_id;
    const incomingId=patch.run?.id??patch.evidence?.run_id;
    if (previousId&&incomingId&&previousId!==incomingId) throw new Error('run_receipt_mismatch');
    if ((patch.evidence!==undefined&&(!patch.evidence||typeof patch.evidence!=='object'||Array.isArray(patch.evidence))) ||
        (patch.blockers!==undefined&&(!patch.blockers||typeof patch.blockers!=='object'||Array.isArray(patch.blockers)))) {
      throw new Error('invalid_session_update');
    }
    const candidate={...current,...patch,evidence:{...current.evidence,...patch.evidence},blockers};
    if(direct&&resume.run?.source==='external') {
      if(incomingId&&incomingId!==resume.run.id||candidate.run&&candidate.run.source!=='external') throw new Error('run_receipt_mismatch');
      candidate.run??=resume.run;
    }
    if(lockedRun) {
      if((incomingId&&incomingId!==lockedRun.id)||(candidate.run&&candidate.run.source!=='robogo')) throw new Error('run_receipt_mismatch');
      candidate.run??=lockedRun;
    }
    if(boundCloudRun&&candidate.run&&candidate.run.source!=='robogo') throw new Error('run_receipt_mismatch');
    candidate.run??=boundCloudRun;
    if(!candidate.run) delete candidate.run;
    if(candidate.run) {
      const {modelSha256:_claimed,...run}=candidate.run;
      if(run.source==='robogo'&&run.id===verifiedRun?.id&&verifiedRun.name) run.name=verifiedRun.name;
      const verified=run.source==='robogo'&&run.id===verifiedRun?.id?verifiedRun.modelSha256:undefined;
      candidate.run={...run,...(verified?{modelSha256:verified}:{})};
    }
    if (patch.path&&patch.path!==resume.path&&
        (direct&&(candidate.elapsedMinutes===undefined||candidate.elapsedMinutes<plan.deadlines.deployAt)||
        !direct&&!replace&&candidate.elapsedMinutes!==undefined&&candidate.elapsedMinutes<plan.deadlines.deployAt)) {
      throw new Error('route_not_open');
    }
    if (practiceReturnUrl&&(candidate.camera||candidate.run||candidate.path)) throw new Error('practice_hardware_unavailable');
    const next=guideCourse(plan,candidate).resume;
    if((cameraJob||ispBusy||boardLauncher.running()||cameraIsp?.recoveryPending||cameraIsp?.changesActive)&&next.camera?.experimentId!==resume.camera?.experimentId) throw new Error('camera_capture_busy');
    const changed=JSON.stringify(next)!==JSON.stringify(resume);
    if(changed||submission!=='idle'||verifiedRun) persist(next);
    if (changed) {
      if(JSON.stringify(next.camera)!==JSON.stringify(resume.camera)) inspected=undefined;
      if(next.camera?.experimentId!==resume.camera?.experimentId) {preflight=undefined;calibrationSnapshot=undefined;}
      resume=next; revision++;
      emitEvent('session',{revision});
    }
    return read();
  }
  const key=randomUUID();
  let idle;
  let practice,switchingStation=false;
  let retiring=false,mutatingRequests=0;
  function keepAlive() {
    if (!idleMs) return;
    clearTimeout(idle);
    idle=setTimeout(()=>server.close(),idleMs);
    idle.unref();
  }
  const server=createServer((req,res)=>{
    const mutating=req.method==='POST'||req.url?.startsWith('/robogo/callback');
    if(mutating) mutatingRequests++;
    void handleRequest(req,res,mutating).catch(error=>res.destroy(error)).finally(()=>{
      if(mutating) mutatingRequests--;
    });
  });
  const isJsonContent=req=>(req.headers['content-type']??'').split(';',1)[0].trim().toLowerCase()==='application/json';
  async function handleRequest(req,res,mutating) {
    const portNumber=server.address().port;
    const host='127.0.0.1:'+portNumber;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob: data:; base-uri 'none'; form-action 'none'");
    if (req.headers.host!==host) {
      if (req.headers.host==='localhost:'+portNumber) {
        res.setHeader('Content-Type','text/plain; charset=utf-8');
        res.writeHead(400).end('请使用本机回环地址 http://'+host+'（保留 # 后的会话片段）打开课堂工作台。');
        return;
      }
      res.writeHead(404).end(); return;
    }
    const url=new URL(req.url,'http://'+host);
    if(url.pathname==='/session/retire') {
      if(!reportedBuild||req.method!=='POST'||req.headers['x-workshop-session']!==key||
          req.headers.origin&&req.headers.origin!=='http://'+host) {res.writeHead(404).end();return;}
      res.setHeader('Content-Type','application/json; charset=utf-8');
      if(retiring||mutatingRequests>1||switchingStation||cameraJob||preflightRunning||ispBusy||
          cameraIsp?.recoveryPending||cameraIsp?.changesActive||boardLauncher.running()||
          submittingTraining||submission==='pending'||checkingRoboGo||creatingDarkTask||
          [...calibrationRequests.values()].some(item=>item.status==='submitting')) {
        res.writeHead(409).end(JSON.stringify({error:'station_busy'}));return;
      }
      retiring=true;
      req.resume();
      closeSseClients();
      res.setHeader('Connection','close');
      res.end(JSON.stringify({retiring:true}),()=>server.close());
      return;
    }
    if(retiring&&mutating) {
      res.writeHead(409,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({error:'station_retiring'}));
      return;
    }
    if ((req.headers['x-workshop-session']===key||url.pathname==='/course.json'&&url.searchParams.get('view')===key)&&req.headers['x-workshop-poll']!=='1'&&url.pathname!=='/events') keepAlive();
    if(req.method==='POST'&&req.headers['x-workshop-session']===key&&isActiveStation&&
        (!await isActiveStation()||switchingStation)) {
      res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({error:'station_inactive'}));
      return;
    }
    if(['/station/new','/station/original','/station/latest','/station/active'].includes(url.pathname)) {
      const action=url.pathname.slice('/station/'.length);
      if(!stationActions||req.method!==(action==='active'?'GET':'POST')||req.headers['x-workshop-session']!==key||
          req.headers.origin&&req.headers.origin!=='http://'+host) {res.writeHead(404).end();return;}
      if(action!=='active'&&(switchingStation||cameraJob||preflightRunning||ispBusy||cameraIsp?.recoveryPending||cameraIsp?.changesActive||
          boardLauncher.running()||submittingTraining||submission==='pending')) {
        res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({error:'station_busy'}));return;
      }
      if(action!=='active') switchingStation=true;
      res.setHeader('Content-Type','application/json; charset=utf-8');
      try {
        const next=await stationActions(action);
        res.end(JSON.stringify({url:next}));
      } catch {
        res.writeHead(503).end(JSON.stringify({error:'station_unavailable'}));
      } finally {if(action!=='active') switchingStation=false;}
      return;
    }
    if (url.pathname==='/practice') {
      if (practiceReturnUrl||req.headers['x-workshop-session']!==key) { res.writeHead(404).end(); return; }
      if (req.method!=='POST'||req.headers.origin&&req.headers.origin!=='http://'+host) { res.writeHead(405).end(); return; }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      try {
        practice??=startWorkbench({},0,undefined,{
          idleMs:idleMs??8*60*60*1000,classroomPlan:plan,practiceReturnUrl:'http://'+host+'/#'+key,
          onPracticeMirror:payload=>{try{applyPracticeSync(payload);}catch{}},
        }).then(view=>{
          view.server.once('close',()=>{practice=undefined;});
          if(practiceSyncPayload) {try{view.syncPractice({...practiceSyncPayload,_mirrored:true});}catch{}}
          return view;
        });
        const view=await practice;
        res.end(JSON.stringify({url:view.url}));
      } catch {
        practice=undefined;
        res.writeHead(503).end(JSON.stringify({error:'practice_unavailable'}));
      }
      return;
    }
    if (practiceReturnUrl && /^\/(?:calibration|camera|robogo|board|training)(?:\/|$)/.test(url.pathname)) { res.writeHead(404).end(); return; }
    if(url.pathname==='/robogo/callback'&&req.method==='GET') {
      try {
        if(isActiveStation&&(!await isActiveStation()||switchingStation)) throw new Error('station_inactive');
        await roboGo.callback(url.searchParams);
        authorizationRound++;preparedTraining=undefined;
        emitEvent('robogo',{connected:true});
        res.setHeader('Content-Type','text/html; charset=utf-8');
        res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
        res.writeHead(200).end('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>RoboGO 授权完成</title><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;max-width:460px;margin:48px auto;padding:0 20px;color:#0f172a;line-height:1.6}h1{font-size:18px;margin:0 0 8px}p{color:#475569;margin:0}</style></head><body><h1>RoboGO 授权已完成</h1><p>请返回原课堂工作台窗口继续查询或提交训练任务，本页面可安全关闭。</p></body></html>');
      } catch {
        res.setHeader('Content-Type','text/plain; charset=utf-8');
        res.writeHead(400).end('RoboGO 授权未完成。请回课堂工作台重新连接。');
      }
      return;
    }
    if(['/robogo/connect','/robogo/state','/robogo/refresh','/robogo/prepare','/robogo/submit'].includes(url.pathname)) {
      if(req.headers['x-workshop-session']!==key||req.headers.origin&&req.headers.origin!=='http://'+host) {
        res.writeHead(404).end();return;
      }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      try {
        if(direct&&(['/robogo/prepare','/robogo/submit'].includes(url.pathname)||
            url.pathname==='/robogo/connect'&&resume.run?.source!=='robogo')) throw new Error('robogo_devmachine_classroom');
        if(req.method==='GET'&&url.pathname==='/robogo/state') {
          const profile=stateFile?await trainingProfile().then(()=>({profileConfigured:true}),
            error=>({profileConfigured:false,profileIssue:error.message})):
            {profileConfigured:false,profileIssue:'robogo_state_required'};
          return res.end(JSON.stringify({connected:roboGo.connected(),...profile,uncertainTraining:submission==='pending',
            otherStationTraining:await priorTraining?.()}));
        }
        if(req.method!=='POST') {res.writeHead(405).end();return;}
        if(url.pathname==='/robogo/connect') {
          authorizationRound++;preparedTraining=undefined;
          return res.end(JSON.stringify(await roboGo.authorize('http://'+host)));
        }
        if(url.pathname==='/robogo/refresh') {
          let force=url.searchParams.get('force')==='1';
          if(!force&&isJsonContent(req)) {
            const chunks=[];let size=0;
            for await(const chunk of req) { if((size+=chunk.length)<=1024) chunks.push(chunk); }
            try { force=JSON.parse(Buffer.concat(chunks).toString('utf8'))?.force===true; } catch {}
          }
          return res.end(JSON.stringify(await refreshRoboGo(force)));
        }
        if(url.pathname==='/robogo/prepare') return res.end(JSON.stringify(await prepareTraining()));
        if(url.pathname==='/robogo/submit') {
          const id=req.headers['x-workshop-confirmation'];
          return res.end(JSON.stringify(await submitTraining(id)));
        }
        res.writeHead(405).end();
      } catch(error) {
        const code=/^robogo_[a-z_]+$/.test(error.message)||error.message==='run_receipt_mismatch'?error.message:'robogo_unavailable';
        res.writeHead(code==='robogo_login_required'?401:422).end(JSON.stringify({error:code}));
      }
      return;
    }
    if(url.pathname==='/board/launch') {
      if(req.headers['x-workshop-session']!==key||req.headers.origin&&req.headers.origin!=='http://'+host) {
        res.writeHead(404).end();return;
      }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      try {
        if(req.method==='GET') return res.end(JSON.stringify(boardLauncher.status(boardSelection())));
        if(req.method==='POST') {
          if(req.headers['x-workshop-isp-mode']==='comparison'&&req.headers['x-workshop-fixed-scene']!=='1') {
            throw new Error('board_launcher_comparison_scene_unconfirmed');
          }
          const job=boardLauncher.start(boardSelection(),req.headers['x-workshop-isp-mode']);
          emitEvent('board');
          return res.writeHead(202).end(JSON.stringify(job));
        }
        res.writeHead(405).end();
      } catch(error) {
        const code=/^board_launcher_[a-z_]+$/.test(error.message)?error.message:'board_launcher_start_failed';
        res.writeHead(409).end(JSON.stringify({error:code}));
      }
      return;
    }
    if(url.pathname==='/board/score') {
      if(req.method!=='POST'||req.headers['x-workshop-session']!==key||!isJsonContent(req)||
          req.headers.origin&&req.headers.origin!=='http://'+host) {res.writeHead(404).end();return;}
      res.setHeader('Content-Type','application/json; charset=utf-8');
      try {
        let body='';
        for await(const chunk of req) {
          body+=chunk;
          if(body.length>1024) throw new Error('board_comparison_region_invalid');
        }
        const request=JSON.parse(body);
        if(!request||typeof request!=='object'||Array.isArray(request)) throw new Error('board_comparison_region_invalid');
        const recorded=await selectedBoard().score(selectedModelHash(),request);
        res.end(JSON.stringify(recorded));
      } catch(error) {
        const code=evidenceErrors.has(error.message)?error.message:'board_comparison_region_invalid';
        res.writeHead(422).end(JSON.stringify({error:code}));
      }
      return;
    }
    if(req.method==='POST'&&url.pathname.startsWith('/camera/')&&boardLauncher.running()&&
        req.headers['x-workshop-session']===key) {
      res.setHeader('Content-Type','application/json; charset=utf-8');
      res.writeHead(409).end(JSON.stringify({error:'camera_capture_busy'}));return;
    }
    if(url.pathname==='/training/receipt'||url.pathname==='/board/receipt'||url.pathname==='/board/preview'||url.pathname.startsWith('/board/file/')) {
      if(req.method!=='GET'||req.headers['x-workshop-session']!==key) {res.writeHead(404).end();return;}
      try {
        if(url.pathname.startsWith('/board/file/')) {
          const result=await selectedBoard().file(selectedModelHash(),url.pathname.slice('/board/file/'.length),url.searchParams.get('receipt'));
          res.setHeader('Content-Type',result.type);res.end(result.bytes);return;
        }
        const result=url.pathname==='/training/receipt'?await externalTrainingReceipt():url.pathname==='/board/preview'?
          await selectedBoard().preview(selectedModelHash(),url.searchParams.get('known'),url.searchParams.get('batch')==='1'):
          (await selectedBoard().get(selectedModelHash())).view;
        if(direct&&url.pathname==='/training/receipt'&&
            (resume.run?.source!=='external'||result.runId!==resume.run.id)) throw new Error('training_receipt_task_unverified');
        res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(result));
      } catch(error) {
        const code=evidenceErrors.has(error.message)?error.message:'evidence_file_invalid';
        res.setHeader('Content-Type','application/json; charset=utf-8');res.writeHead(422).end(JSON.stringify({error:code}));
      }
      return;
    }
    if(url.pathname==='/calibration') {
      if(req.headers['x-workshop-session']!==key||req.headers.origin&&req.headers.origin!=='http://'+host) {
        res.writeHead(404).end();return;
      }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      try {
        const binding=resume.camera;
        let data;
        if(req.method==='GET') {
          if([...url.searchParams.keys()].some(key=>!['experimentId','action','taskId'].includes(key))) {
            throw new Error('camera_calibration_invalid');
          }
          data=Object.fromEntries(url.searchParams);
          if(!['overview','task','result','apply_plan'].includes(data.action)) throw new Error('camera_calibration_invalid');
        } else if(req.method==='POST'&&isJsonContent(req)) {
          const chunks=[];let length=0;
          for await(const chunk of req) {
            if((length+=chunk.length)>1024*1024) throw new Error('camera_calibration_file_too_large');
            chunks.push(chunk);
          }
          try { data=JSON.parse(Buffer.concat(chunks)); } catch { throw new Error('camera_calibration_invalid'); }
          if(!data||typeof data!=='object'||Array.isArray(data)||
              Object.keys(data).some(key=>!['experimentId','action','input','taskId'].includes(key))||
              !['create','run','import_measurement','create_dark','create_lsc','create_awb','create_ccm','run_async'].includes(data.action)) throw new Error('camera_calibration_invalid');
        } else {res.writeHead(405).end();return;}
        async function assertBinding() {
          if(!binding||data.experimentId!==binding.experimentId||
             isActiveStation&&(switchingStation||!await isActiveStation())||
             resume.camera?.experimentId!==binding.experimentId) throw new Error('camera_binding_invalid');
        }
        await assertBinding();
        const requestId=binding.experimentId+'/'+data.taskId;
        const guidedBuilders={create_dark:darkTaskInput,create_lsc:lscTaskInput,create_awb:awbTaskInput,create_ccm:ccmTaskInput};
        let result;
        if(Object.hasOwn(guidedBuilders,data.action)) {
          const args=validateCalibrationAction({...data.input,action:data.action,experimentId:data.experimentId});
          if(creatingDarkTask) throw new Error('camera_calibration_busy');
          creatingDarkTask=true;
          try {
            const catalog=await cameraSource.calibration(binding,'overview');
            recordCalibrationSnapshot(binding.experimentId,catalog);
            const input=guidedBuilders[data.action](args,catalog);
            const existing=catalog.tasks.find(task=>matchingDarkTask(task,input));
            await assertBinding();
            result=existing?{task:existing,reused:true}:await cameraSource.calibration(binding,'create',input);
            if(!existing&&result?.task) {
              recordCalibrationSnapshot(binding.experimentId,{...catalog,tasks:[...catalog.tasks,result.task]});
            }
          } finally {creatingDarkTask=false;}
        } else if(data.action==='run_async') {
          validateCalibrationAction({action:'run',experimentId:data.experimentId,taskId:data.taskId});
          const {task}=await cameraSource.calibration(binding,'task',undefined,data.taskId);
          await assertBinding();
          if(task.id!==data.taskId||!['ispstudio','ispcal-lsc','numpy'].includes(task.engine)) {
            throw new Error('camera_calibration_invalid');
          }
          if(task.engine==='ispstudio'&&!/^[a-f0-9]{64}$/.test(task.engineSourceSha256)) {
            throw new Error('vision_calibration_ispstudio_unavailable');
          }
          if(task.engine==='ispcal-lsc'&&!/^[a-f0-9]{64}$/.test(task.engineSourceSha256)) {
            throw new Error('vision_calibration_ispcal_lsc_unavailable');
          }
          const pending=calibrationRequests.get(requestId);
          if(!['queued','failed','interrupted'].includes(task.status)||pending?.status==='submitting') {
            result={task,pendingRequest:pending?.status==='submitting'?pending:undefined};
          } else {
            const submitting={status:'submitting'};
            for(const [request,entry] of calibrationRequests) {
              if(calibrationRequests.size<128) break;
              if(entry.status!=='submitting') calibrationRequests.delete(request);
            }
            if(calibrationRequests.size>=128) throw new Error('camera_calibration_busy');
            calibrationRequests.set(requestId,submitting);
            void cameraSource.calibration(binding,'run',undefined,data.taskId)
              .then(()=>{calibrationRequests.delete(requestId);emitEvent('calibration');})
              .catch(error=>{calibrationRequests.set(requestId,{status:'request_failed',error:calibrationErrorCode(error)});emitEvent('calibration');});
            result={task,pendingRequest:submitting};
          }
        } else {
          result=await cameraSource.calibration(binding,data.action,data.input,data.taskId);
          if(data.action==='overview') recordCalibrationSnapshot(binding.experimentId,result);
          if(data.action==='task') result={...result,pendingRequest:calibrationRequests.get(requestId)};
        }
        await assertBinding();
        if(req.method==='POST') emitEvent('calibration');
        res.end(JSON.stringify(result));
      } catch(error) {
        const code=calibrationErrorCode(error);
        res.writeHead(422).end(JSON.stringify({error:code}));
      }
      return;
    }
    if(url.pathname==='/camera/isp') {
      if(req.headers['x-workshop-session']!==key||req.headers.origin&&req.headers.origin!=='http://'+host) {
        res.writeHead(404).end();return;
      }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      if(req.method==='GET') {
        const file=url.searchParams.get('file');
        if(file) {
          const round=url.searchParams.get('round');
          const scope=url.searchParams.get('scope');
          const exposure=scope==='exposure';
          const learner=scope==='learner';
          const trial=url.searchParams.get('trial');
          const source=()=>{
            const status=storedIsp();
            if(scope==='gamma-proposal') return round===null?status?.gammaProposal:undefined;
            if(exposure) return round===null?status?.exposure:undefined;
            if(learner) return round===null?status?.adjustments?.find(item=>String(item.number)===trial):undefined;
            if(scope!==null||trial!==null) return;
            return round===null?status:status?.rounds?.find(item=>String(item.number)===round);
          };
          if(['before','after','restored','reloaded'].includes(file)) {
            const match=()=>scope===null&&round===null&&['before','after'].includes(file)?source()?.gamma?.[file]:source()?.[file];
            const asset=match();
            if(!asset||asset.sha256!==url.searchParams.get('sha256')) {
              res.writeHead(404).end(JSON.stringify({error:'camera_archive_missing'}));return;
            }
            try {
              const bytes=await cameraSource.captureFile(resume.camera,'isp',asset);
              if(match()?.sha256!==asset.sha256) throw new Error('camera_archive_missing');
              res.setHeader('Content-Type',bytes.type);res.end(bytes.bytes);
            } catch(error) {res.writeHead(422).end(JSON.stringify({error:'camera_isp_evidence_unavailable'}));}
            return;
          }
          const value=['original','readback','gammaReadback','reloadReadback','beforeReadback','decisionReadback','resetReadback',
            'afterReadback','restorationReadback'].includes(file)?source()?.[file]:undefined;
          if(!value||value.hash!==url.searchParams.get('sha256')) {
            res.writeHead(404).end(JSON.stringify({error:'camera_isp_snapshot_missing'}));return;
          }
          res.end(JSON.stringify(value,null,2));return;
        }
        res.end(JSON.stringify({isp:ispStatus()}));return;
      }
      if(req.method!=='POST'||!isJsonContent(req)) {res.writeHead(405).end();return;}
      try {
        const chunks=[];
        let size=0;
        for await(const chunk of req) {
          if((size+=chunk.length)>4096) {res.writeHead(413).end();return;}
          chunks.push(chunk);
        }
        const body=JSON.parse(Buffer.concat(chunks));
        if(!body||Array.isArray(body)||Object.keys(body).some(k=>!['action','goal','round','choice','reason','field','expected','value','trial','candidateId','values','measure','thresholds'].includes(k))) throw new Error('camera_isp_action_invalid');
        const result=queueIsp(body.action,body.goal,body);
        res.writeHead(202).end(JSON.stringify({isp:result}));
      } catch(error) {
        const code=/^camera_[a-z0-9_]{1,90}$/.test(error.message)?error.message:'camera_isp_action_invalid';
        res.writeHead(code==='camera_capture_busy'?409:422).end(JSON.stringify({error:code}));
      }
      return;
    }
    if(url.pathname==='/camera/preflight') {
      if(req.headers['x-workshop-session']!==key||req.headers.origin&&req.headers.origin!=='http://'+host) {
        res.writeHead(404).end();return;
      }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      if(req.method==='GET') {res.end(JSON.stringify({preflight:readPreflight()}));return;}
      if(req.method!=='POST'||!isJsonContent(req)) {res.writeHead(405).end();return;}
      try {
        const result=queuePreflight();
        res.writeHead(202).end(JSON.stringify({preflight:result}));
      } catch(error) {res.writeHead(409).end(JSON.stringify({error:error.message}));}
      return;
    }
    if(url.pathname==='/camera/capture'||url.pathname.startsWith('/camera/capture/file/')) {
      if(req.headers['x-workshop-session']!==key||req.headers.origin&&req.headers.origin!=='http://'+host) {
        res.writeHead(404).end();return;
      }
      try {
        if(url.pathname.startsWith('/camera/capture/file/')&&req.method==='GET') {
          const kind=url.pathname.slice('/camera/capture/file/'.length);
          const capture=captureStatus();
          const asset=capture&&Object.hasOwn(capture.assets,kind)?capture.assets[kind]:undefined;
          if(!asset||asset.id!==url.searchParams.get('id')) throw new Error('camera_archive_missing');
          const file=await cameraSource.captureFile(resume.camera,kind,asset,url.searchParams.get('preview')==='1');
          if(asset.id!==captureStatus()?.assets[kind]?.id) throw new Error('camera_archive_missing');
          res.setHeader('Content-Type',file.type);res.end(file.bytes);return;
        }
        if(url.pathname!=='/camera/capture') {res.writeHead(405).end();return;}
        res.setHeader('Content-Type','application/json; charset=utf-8');
        if(req.method==='GET') {res.end(JSON.stringify({experimentId:resume.camera?.experimentId??null,capture:captureStatus(),recordingRevision:revision}));return;}
        if(req.method!=='POST'||!isJsonContent(req)) {res.writeHead(405).end();return;}
        const chunks=[];
        let size=0;
        for await(const chunk of req) {
          if((size+=chunk.length)>2048) {res.writeHead(413).end();return;}
          chunks.push(chunk);
        }
        let body;
        try {body=JSON.parse(Buffer.concat(chunks));} catch {throw new Error('camera_capture_invalid');}
        if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['action','scene'].includes(k))) throw new Error('camera_capture_invalid');
        const capture=queueCapture(body.action,body.scene);
        res.writeHead(202).end(JSON.stringify({capture}));
      } catch(error) {
        const code=error.message===rawReplayCaptureMetadataRequired||/^camera_[a-z0-9_]{1,90}$/.test(error.message)?error.message:'camera_service_error';
        res.setHeader('Content-Type','application/json; charset=utf-8');
        res.writeHead(code==='camera_archive_missing'?404:code==='camera_capture_busy'?409:422).end(JSON.stringify({error:code}));
      }
      return;
    }
    if (url.pathname==='/camera'||url.pathname==='/camera/experiments'||url.pathname.startsWith('/camera/frame/')) {
      if(req.method!=='GET'||req.headers['x-workshop-session']!==key) { res.writeHead(404).end(); return; }
      try {
        if(url.pathname==='/camera/experiments') {
          const experiments=await cameraSource.list();
          res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify({experiments}));return;
        }
        const binding=resume.camera;
        if(!binding) throw new Error('camera_binding_invalid');
        const report=url.pathname==='/camera'||!inspected?await cameraSource.inspect(binding):inspected;
        if(binding!==resume.camera && JSON.stringify(binding)!==JSON.stringify(resume.camera)) throw new Error('camera_binding_invalid');
        if(url.pathname==='/camera') {
          inspected=report;
          res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(report));return;
        }
        const file=await cameraSource.frame(binding,url.pathname.slice('/camera/frame/'.length),report);
        if(JSON.stringify(binding)!==JSON.stringify(resume.camera)) throw new Error('camera_binding_invalid');
        res.setHeader('Content-Type',file.type);res.end(file.bytes);
      } catch(error) {
        const code=cameraErrors.has(error.message)?error.message:'camera_service_error';
        res.setHeader('Content-Type','application/json; charset=utf-8');res.writeHead(code==='camera_archive_missing'?404:422).end(JSON.stringify({error:code}));
      }
      return;
    }
    if (url.pathname==='/events') {
      if (req.method!=='GET'||req.headers['x-workshop-session']!==key||
          req.headers.origin&&req.headers.origin!=='http://'+host) { res.writeHead(404).end(); return; }
      res.writeHead(200,{
        'Content-Type':'text/event-stream; charset=utf-8',
        'Cache-Control':'no-store',
        'Connection':'keep-alive',
        'X-Accel-Buffering':'no',
      });
      if(sseClients.size>=maxSseClients) {
        const oldest=sseClients.values().next().value;
        sseClients.delete(oldest);
        try { oldest.end(); } catch {}
      }
      sseClients.add(res);
      res.write(': connected\n\n');
      res.write('event: ready\ndata: '+JSON.stringify({revision,focusSeq,...(focusTarget?{focus:focusTarget}:{}),...(practiceSyncState?{practice:practiceSyncState}:{})})+'\n\n');
      req.on('close',()=>{ sseClients.delete(res); });
      return;
    }
    if (url.pathname==='/practice/state') {
      if (req.method!=='GET'||req.headers['x-workshop-session']!==key||
          req.headers.origin&&req.headers.origin!=='http://'+host) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      res.setHeader('Cache-Control','no-store');
      res.end(JSON.stringify(practiceSnapshotPublic(url.searchParams.get('includeImage')==='1')));
      return;
    }
    if (url.pathname==='/practice/undo') {
      if (req.method!=='POST'||req.headers['x-workshop-session']!==key||
          req.headers.origin&&req.headers.origin!=='http://'+host) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      try {
        const restored=undoPracticeSync();
        res.end(JSON.stringify({ok:true,practice:restored}));
      } catch(error) { res.writeHead(409).end(JSON.stringify({error:error.message})); }
      return;
    }
    if (url.pathname==='/practice/sync') {
      if (req.method!=='POST'||req.headers['x-workshop-session']!==key||!isJsonContent(req)||
          req.headers.origin&&req.headers.origin!=='http://'+host) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      try {
        let size=0;
        const chunks=[];
        for await (const chunk of req) {
          if((size+=chunk.length)>9*1024*1024) { res.writeHead(413).end(); return; }
          chunks.push(chunk);
        }
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const state=applyPracticeSync(body);
        res.end(JSON.stringify({ok:true,practice:state}));
      } catch(error) { res.writeHead(400).end(JSON.stringify({error:error.message})); }
      return;
    }
    if (url.pathname==='/practice/custom-image') {
      if (req.method!=='GET'||req.headers['x-workshop-session']!==key||
          req.headers.origin&&req.headers.origin!=='http://'+host) { res.writeHead(404).end(); return; }
      if (!practiceCustomImage) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type',practiceCustomImage.mimeType);
      res.setHeader('Cache-Control','no-store');
      res.end(practiceCustomImage.bytes);
      return;
    }
    if (url.pathname==='/health') {
      if (req.method!=='GET'||req.headers['x-workshop-session']!==key||
          req.headers.origin&&req.headers.origin!=='http://'+host) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      res.end(JSON.stringify(stationHealth()));
      return;
    }
    if (url.pathname==='/session/focus') {
      if (req.method!=='POST'||req.headers['x-workshop-session']!==key||!isJsonContent(req)||
          req.headers.origin&&req.headers.origin!=='http://'+host) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      try {
        let size=0;
        const chunks=[];
        for await (const chunk of req) {
          if((size+=chunk.length)>2048) { res.writeHead(413).end(); return; }
          chunks.push(chunk);
        }
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const focus=requestFocus(body?.panel,body?.round);
        res.end(JSON.stringify({ok:true,focus}));
      } catch(error) { res.writeHead(400).end(JSON.stringify({error:error.message})); }
      return;
    }
    if (url.pathname==='/session/ui-event') {
      if (req.method!=='POST'||req.headers['x-workshop-session']!==key||!isJsonContent(req)||
          req.headers.origin&&req.headers.origin!=='http://'+host) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      try {
        let size=0;
        const chunks=[];
        for await (const chunk of req) {
          if((size+=chunk.length)>4096) { res.writeHead(413).end(); return; }
          chunks.push(chunk);
        }
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const entry=recordUiEvent(body?.type,body?.summary,body?.stageId);
        res.end(JSON.stringify({ok:true,event:entry}));
      } catch(error) { res.writeHead(400).end(JSON.stringify({error:error.message})); }
      return;
    }
    if (url.pathname==='/session') {
      if (req.headers['x-workshop-session']!==key) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type','application/json; charset=utf-8');
      if (req.method==='GET') {
        res.end(JSON.stringify({...read(),workbenchUi:2,calibrationWorkbench:true,calibrationChat:true,calibrationView:2,workbenchBuild:reportedBuild,
          ...(focusTarget?{focus:focusTarget}:{}),
          ...(practiceSyncState?{practice:practiceSyncState}:{}),
          ...(uiEvents.length?{recentUiEvents:uiEvents.slice(-5)}:{}),
          ...(isActiveStation?{stationActive:await isActiveStation()}:{})}));
        return;
      }
      if (req.method!=='POST'||!isJsonContent(req) ||
          req.headers.origin&&req.headers.origin!=='http://'+host) { res.writeHead(405).end(); return; }
      try {
        let size=0;
        const chunks=[];
        for await (const chunk of req) {
          size+=chunk.length;
          if (size>65536) { res.writeHead(413).end(); return; }
          chunks.push(chunk);
        }
        const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const prevCamera=resume.camera?.experimentId??null;
        const prevPath=resume.path??null;
        const updated=update(input.patch,input.clearBlockers,input.replace===true);
        if(req.headers['x-workshop-source']==='ui') {
          const nextCamera=resume.camera?.experimentId??null;
          if(nextCamera!==prevCamera) {
            recordUiEvent(nextCamera?'camera_bound':'camera_unbound',nextCamera?'绑定相机实验 '+nextCamera.slice(0,8):'解除相机实验绑定');
          } else if(resume.path&&resume.path!==prevPath) {
            recordUiEvent('route_selected','选择完成路径 '+resume.path,'route');
          } else if(input.patch?.evidence&&Object.keys(input.patch.evidence).length) {
            recordUiEvent('evidence_saved','更新记录：'+Object.keys(input.patch.evidence).slice(0,3).join(', '));
          }
        }
        res.end(JSON.stringify({...updated,...(uiEvents.length?{recentUiEvents:uiEvents.slice(-5)}:{})}));
      } catch(error) { res.writeHead(400).end(JSON.stringify({error:error.message})); }
      return;
    }
    if (req.method!=='GET') { res.writeHead(404).end(); return; }
    if (url.pathname==='/course.json') {
      res.setHeader('Content-Type','application/json; charset=utf-8');
      const local=url.searchParams.get('view')===key;
      const station=local&&stationKind?{stationKind,lastStation:await lastStation(),stationActive:await isActiveStation()}:{};
      res.end(JSON.stringify({plan,workbenchBuild:reportedBuild,...(reportedBuild?{workbenchRetirement:1}:{}),...station,...(local?{...read(),...(practiceSyncState?{practice:practiceSyncState}:{}),...(practiceReturnUrl?{practiceReturnUrl}:direct?
        {developerMachine:readDeveloperMachineProfile()}:{} )}:{})}));
      return;
    }
    if(url.pathname==='/favicon.ico') { res.writeHead(204).end(); return; }
    const file=files.get(url.pathname) ?? renderIspExampleAsset(url.pathname);
    if (!file) { res.writeHead(404).end(); return; }
    res.setHeader('Content-Type',file[0].startsWith('image/')?file[0]:file[0]+'; charset=utf-8');
    res.end(file[1]);
  }
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(port,'127.0.0.1',resolve);
  });
  server.once('close',()=>{
    clearTimeout(idle);
    closeSseClients();
    if (practice) void practice.then(view=>view.server.close(),()=>{});
  });
  keepAlive();
  return {server, read, update, syncPractice: applyPracticeSync, undoPractice: undoPracticeSync, readPractice: practiceSnapshotPublic, url:'http://127.0.0.1:'+server.address().port+'/#'+key};
}

const entry=process.argv[1];
if(entry && existsSync(entry) && import.meta.url===pathToFileURL(realpathSync(entry)).href) {
  const supported=new Set(['--resume','--port']);
  const flags=process.argv.slice(2);
  if (flags.length%2 || flags.some((v,i)=>i%2===0&&!supported.has(v))) throw new Error('usage: node mcp/workbench.mjs [--resume FILE] [--port PORT]');
  const opt=Object.fromEntries(flags.reduce((all,v,i)=>i%2===0?[...all,[v,flags[i+1]]]:all,[]));
  const source=opt['--resume']?JSON.parse(readFileSync(opt['--resume'],'utf8')):{};
  const result=await startWorkbench(source.resume??source, Number(opt['--port']??0));
  console.log(result.url);
}
