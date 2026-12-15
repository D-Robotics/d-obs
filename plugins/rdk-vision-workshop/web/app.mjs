import { classroomClock, classroomStep, detectionResults, guideCourse, guideSchema, normalizedModelHash, presetModelHash } from '/guide.mjs';
import { labels, stepEntries, steps } from '/steps.mjs';
import { storedZip } from '/zip.mjs';
import { createCalibrationPanel } from '/calibration-panel.mjs';
import { setupCalibrationExercise } from '/calibration-exercise.mjs';
import { createCameraPanel } from '/camera-panel.mjs';
import { createCapturePanel } from '/capture-panel.mjs';
import { createPreflightPanel } from '/preflight-panel.mjs';
import { createIspPanel } from '/isp-panel.mjs';
import { renderIspDemo } from '/isp-demo.mjs';
import { createCompareStage, drawToneCurve } from '/image-compare.mjs';
import {
  DEFAULT_ISP_PARAMS,
  applyIspPipeline as runLinearIsp,
  buildColorShading,
  colorShadingGainMap,
  formatIspParamSummary,
  normalizeIspParams,
  solveAutoIsp,
} from '/isp-engine.mjs';
import {
  DEFAULT_ACCEPTANCE,
  compareMeasurements,
  judgeMeasurements,
  measureNeutral,
  normalizeAcceptance,
  summarizeAcceptance,
} from '/iq-metrics.mjs';
import { createBoardPanel } from '/board-panel.mjs';

const $=id=>document.getElementById(id);
const element=(tag,text='',className='')=>{
  const node=document.createElement(tag);
  node.className=className;
  node.textContent=text;
  return node;
};
function button(text, fn, style='ghost') {
  const b=element('button',text,'button '+style);
  b.type='button';
  b.addEventListener('click',fn);
  return b;
}
function roboGoLink(receipt,style='ghost') {
  const link=element('a','打开 RoboGO 训练任务','button '+style);
  link.href='https://robogo.d-robotics.cc/train-job';
  try {
    const url=new URL(receipt);
    if(url.origin==='https://robogo.d-robotics.cc'&&!url.username&&!url.password) link.href=url.href;
  } catch {}
  link.target='_blank';link.rel='noopener noreferrer';
  return link;
}
function field(key,title,{value='',type='text',options=[],required=true,max=300,placeholder=''}={}) {
  const label=element('label',title,'field');
  const input=element(options.length?'select':type==='textarea'?'textarea':'input');
  input.name=key;
  if(options.length) for(const [k,v] of options) {const option=element('option',v);option.value=k;input.append(option);}
  else if(type!=='textarea') input.type=type;
  input.value=value??'';
  input.required=required;
  input.placeholder=placeholder;
  if(type==='number') {input.min='0';input.max=String(max);input.step='1';}
  else if(type!=='time') input.maxLength=max;
  label.append(input);
  return label;
}
const key=location.hash.slice(1);
window.addEventListener('hashchange',()=>location.reload());
const storageKey='rdk-vision-classroom-v2:'+key;
function startupIssue(title, detail, retry=false) {
  const card=element('section','','box');
  card.setAttribute('role','alert');
  card.append(element('h1',title),element('p',detail,'action-copy'));
  if(retry) card.append(button('重新读取',()=>location.reload(),'primary'));
  document.querySelector('main').replaceChildren(card);
  document.querySelector('.top-actions').remove();
}
async function loadCourse() {
  if(!key) {
    startupIssue('课堂链接缺少实验会话','回到 RDK Studio，在当前学员对话重新打开课堂工作台。复制到浏览器时，请复制包含 # 后面内容的完整链接。');
    return;
  }
  try {
    const response=await fetch('/course.json?view='+encodeURIComponent(key),{signal:AbortSignal.timeout(10000)});
    if(!response.ok) throw new Error('course_unavailable');
    const course=await response.json();
    if(!Array.isArray(course.plan?.schedule)||!Array.isArray(course.plan?.parallel)) throw new Error('course_invalid');
    if(!course.resume) {
      startupIssue('实验链接已失效','回到 RDK Studio，从当前学员对话重新打开课堂工作台，使用新打开的地址。');
      return;
    }
    return course;
  } catch {
    startupIssue('课堂数据暂时无法读取','确认 RDK Studio 仍在运行，再点“重新读取”。如果仍打不开，请从学员对话重新打开课堂工作台。',true);
  }
}
const course=await loadCourse();
if(course) startClassroom(course);

function startClassroom({plan,resume,revision=0,practiceReturnUrl,practice:initialPractice,stationKind,lastStation,stationActive,developerMachine}) {
const direct=plan.training.workflow==='devmachine';
const stages=new Map([...plan.schedule,...plan.parallel].map(stage=>[stage.id,stage]));
const mainStageIds=new Set(plan.schedule.map(stage=>stage.id));
const parallelStageIds=new Set(plan.parallel.map(stage=>stage.id));
const runStatus={not_submitted:'待提交',submitted:'已受理',queued:'排队中',running:'后台训练',completed:'训练完成',artifact_ready:'INT8 已就绪',failed:'训练失败',missed:'提交窗口已结束'};
let state={resume:resume??{},anchor:null,manual:false,startClock:null};
let files=[];
let report, updateDialog, timer, lastMinute;
let viewedStage;
const timelineItems=new Map();
let sessionRevision=revision;
let updates=0;
let updateQueue=Promise.resolve();
let importingProgress=false;
let photoSlot;
let photos={};
let blindOrder;
let revealed=false;
let routeExpanded=false;
let trainingEvidence, boardProof;
let comparisonReadback;
let roboGoStatus={}, roboGoBusy=false, roboGoNote='', lastRoboGoCall=0, lastRoboGoStateCall=0;
let activeToolTab='';
let stationHealthData=null, sseConnected=false, lastFocusSeq=0;
const attachedCameraEvidence=new Map();
const toolPanels=Array.from($('tool-panels').children).filter(panel=>!practiceReturnUrl||panel.id!=='isp-demo');
const activePanels={
  connect:['camera-preflight','camera'],
  baseline:['camera-capture'],formats:['camera-capture'],
  await_route:['training'],
  deploy:['board'],live:['board'],preset_deploy:['board'],
};

const timelineDetails=$('timeline').closest('details');
const wide=matchMedia('(min-width: 1000px)');
let lastWide=null;
function syncTimeline() {
  if(wide.matches) {
    timelineDetails.open=true;
    lastWide=true;
    return;
  }
  if(lastWide!==false) {
    timelineDetails.open=false;
    lastWide=false;
  }
}
timelineDetails.addEventListener('toggle',()=>{
  if(wide.matches&&!timelineDetails.open) timelineDetails.open=true;
});
wide.addEventListener('change',syncTimeline);
window.addEventListener('resize',syncTimeline);
syncTimeline();

function renderToolTabs() {
  const tabs=$('tool-tabs');
  const panels=Array.from($('tool-panels').children).filter(panel=>!panel.hidden);
  tabs.replaceChildren();
  if(!panels.length) {
    $('station-tools').hidden=true;
    return;
  }
  $('station-tools').hidden=false;
  if(!panels.some(panel=>panel.id===activeToolTab)) activeToolTab=panels[0].id;
  for(const panel of panels) {
    const selected=panel.id===activeToolTab;
    panel.dataset.tabHidden=selected?'false':'true';
    const tab=element('button',panel.dataset.toolLabel||panel.id,'tool-tab');
    tab.type='button';
    tab.role='tab';
    tab.setAttribute('aria-selected',String(selected));
    tab.setAttribute('aria-controls',panel.id);
    tab.onclick=()=>{
      activeToolTab=panel.id;
      if(panel.tagName==='DETAILS') panel.open=true;
      renderToolTabs();
    };
    tabs.append(tab);
  }
}

function showPanel(id, focusId=id) {
  const panel=$(id);
  if(!panel||panel.hidden) {notify('此操作还缺本步所需的产物或记录。');return;}
  if($('tool-panels').contains(panel)) {
    activeToolTab=panel.id;
    $('station-tools').open=true;
    if(panel.tagName==='DETAILS') panel.open=true;
    renderToolTabs();
  } else if(panel.tagName==='DETAILS') {
    panel.open=true;
  }
  const target=$(focusId)??panel;
  const title=target.querySelector('h2,h3,summary')??target;
  title.tabIndex=-1;
  title.focus({preventScroll:true});
  target.scrollIntoView({block:'start'});
}

let modalStage=null;
function compareFrames(frames) {
  const controls=['frame-scale','frame-x','frame-y'].map($);
  [controls[0].value,controls[1].value,controls[2].value]=['1','50','50'];
  $('frame-dialog-images').replaceChildren(...frames.map(({src,label})=>{
    const figure=element('figure','','comparison-frame');
    const view=element('div','','zoom-photo');
    const image=element('img');image.src=src;image.alt=label;
    view.append(image);figure.append(view,element('figcaption',label));
    return figure;
  }));
  const zoom=()=>{
    const [scale,x,y]=controls.map(control=>control.valueAsNumber);
    $('frame-scale-value').textContent=scale+'×';
    controls[1].disabled=controls[2].disabled=scale===1;
    for(const image of $('frame-dialog-images').querySelectorAll('img')) {
      image.style.transformOrigin=x+'% '+y+'%';
      image.style.transform='scale('+scale+')';
    }
  };
  for(const control of controls) control.oninput=zoom;
  zoom();

  const modeBar=$('frame-dialog-mode');
  const stageWrap=$('frame-dialog-stage');
  const zoomImages=$('frame-dialog-images');
  const zoomControls=$('frame-dialog-controls');
  const setModalMode=next=>{
    const curtain=next==='curtain'&&frames.length===2;
    stageWrap.hidden=!curtain;
    zoomImages.hidden=curtain;
    zoomControls.hidden=curtain;
    $('frame-mode-curtain').className='isp-seg-btn'+(curtain?' active':'');
    $('frame-mode-curtain').setAttribute('aria-pressed',String(curtain));
    $('frame-mode-zoom').className='isp-seg-btn'+(!curtain?' active':'');
    $('frame-mode-zoom').setAttribute('aria-pressed',String(!curtain));
  };
  if(frames.length===2) {
    modeBar.hidden=false;
    if(!modalStage) {
      modalStage=createCompareStage({element,button,defaultMode:'split',showHistogram:true,showLoupe:true});
      stageWrap.replaceChildren(modalStage.root);
    }
    modalStage.setImages({
      beforeSrc:frames[0].src,afterSrc:frames[1].src,
      beforeLabel:frames[0].label,afterLabel:frames[1].label,
      beforeAlt:frames[0].label,afterAlt:frames[1].label,
    });
    modalStage.setPosition(50);
    $('frame-mode-curtain').onclick=()=>setModalMode('curtain');
    $('frame-mode-zoom').onclick=()=>setModalMode('zoom');
    setModalMode('curtain');
  } else {
    modeBar.hidden=true;
    setModalMode('zoom');
  }
  $('frame-dialog').showModal();
  if(frames.length===2&&modalStage) requestAnimationFrame(()=>modalStage.refreshScope());
}

const pageParams=new URLSearchParams(location.search);
const initialPanel=pageParams.get('panel');
const ispPanel=createIspPanel({key,$,element,button,openDialog,field,notify,getBinding:()=>report?.resume.camera,
  showCamera:()=>showPanel('camera'),
  compareFrames,onEvidenceChange:renderDeliveryChecklist,initialRound:initialPanel==='isp'?Number(pageParams.get('round')):null,
  pick:(pair,readback)=>{
    for(const photo of Object.values(photos)) URL.revokeObjectURL(photo.url);
    photos=Object.fromEntries(pair.map((file,index)=>[index?'candidate':'original',{file,url:URL.createObjectURL(file)}]));
    comparisonReadback={label:'候选独立 ISP 回读',hash:readback.hash};
    resetBlindOrder();render();showPanel('comparison');
  },
});
const preflightPanel=createPreflightPanel({key,$,element,button,notify,showCamera:()=>showPanel('camera'),
  isCameraVisible:()=>$('step-workspace').contains($('camera')),
  getBinding:()=>report?.resume.camera});
const capturePanel=createCapturePanel({key,$,element,button,field,openDialog,notify,
  getBinding:()=>report?.resume.camera,
  canRefresh:()=>updates===0,
  attach:entries=>{addCameraFiles(entries);render();notify('已附入相机原件与回执。');},
});
function openCalibrationPanel(id) {
  $(id).open=true;
  showPanel(id);
}
const calibrationPanel=createCalibrationPanel({key,$,element,button,notify,getBinding:()=>report?.resume.camera,
  showCamera:()=>showPanel('camera'),showCapture:()=>showPanel('camera-capture'),
  showExample:()=>openCalibrationPanel('calibration-demo'),
  isExampleOpen:()=>$('step-workspace').contains($('calibration-demo'))&&$('calibration-demo').open});
const cameraPanel=createCameraPanel({key,$,element,button,field,openDialog,notify,
  getBinding:()=>report?.resume.camera,
  bind:camera=>save({camera},camera?'已关联本组相机实验。':'已解除关联。'),
  canRefresh:()=>updates===0,
  attach:entries=>{addCameraFiles(entries);render();notify('已附入本实验成果包。');},
  compare:entries=>{
    addCameraFiles(entries);
    for(const photo of Object.values(photos)) URL.revokeObjectURL(photo.url);
    photos=Object.fromEntries(entries.map((entry,index)=>[index?'candidate':'original',{
      file:attachedCameraEvidence.get(entry.frame.id).file,url:URL.createObjectURL(entry.file),
    }]));
    const proof=entries[1]?.readback;
    comparisonReadback=proof&&{label:'同帧 ISP 回读',hash:proof.hash};
    resetBlindOrder();render();showPanel('comparison');
  },
});
const boardPanel=createBoardPanel({key,$,element,button,notify,getReport:()=>report,save,
  attach:(assets,receipt)=>{
    const prior=new Set(boardProof?.fileNames??[]);
    const retained=files.filter(asset=>!prior.has(asset.name));
    const added=[...retained,...assets];
    if(added.length>32||added.reduce((total,file)=>total+file.size,0)>128*1024*1024) throw new Error('成果包最多保存 32 个文件，合计 128 MB。');
    files=added;
    boardProof={receipt,path:report.routing.selected,fileNames:assets.map(asset=>asset.name)};
    render();
  },
  compare:(frames,assets,readback)=>{
    for(const photo of Object.values(photos)) URL.revokeObjectURL(photo.url);
    photos=Object.fromEntries(frames.map((file,index)=>[index?'candidate':'original',{
      file,sha256:assets[index].sha256,url:URL.createObjectURL(file),
    }]));
    comparisonReadback=readback&&{label:'同次 Gamma 曲线回读',hash:readback.actualCurrentCurveSha256};
    resetBlindOrder();render();showPanel('comparison');
  },
});

try {
  const saved=JSON.parse(localStorage.getItem(storageKey));
  if(saved) {
    guideCourse(plan,saved.resume);
    state={...state,...saved,resume:resume??saved.resume};
  }
} catch {}

const minute=()=>state.anchor!==null?Math.min(180,Math.max(0,Math.floor((Date.now()-state.anchor)/60000))):state.resume.elapsedMinutes;
const formatted=n=>classroomClock(plan,n,state.startClock);

function renderEntryChoice() {
  const choice=$('entry-choice');
  const time=minute();
  const {camera,evidence,run,path}=report.resume;
  const hasProgress=time!==undefined||camera||run||path||Object.keys(evidence).length>0;

  // Keep header station control updated without cluttering above-the-fold with a giant banner.
  const topStation=$('top-new-station');
  topStation.hidden=Boolean(practiceReturnUrl)||!stationKind||stationActive===false||(stationKind==='original'&&!hasProgress);
  topStation.textContent=stationKind==='fresh'?'返回原实验':'新建实验';

  // Only show the banner when switching context is genuinely needed (practice return, inactive station, or secondary station switcher).
  const needsBanner=Boolean(practiceReturnUrl)||stationActive===false||stationKind==='fresh'||Boolean(lastStation&&stationKind==='original');
  choice.hidden=!needsBanner;
  if(choice.hidden) return;
  $('entry-title').textContent=practiceReturnUrl?'ISP 图像调试实验室':
    stationActive===false?'当前页面不是活跃实验':
    stationKind==='fresh'?'当前在新建实验':'已有其他实验记录';
  $('entry-summary').textContent=practiceReturnUrl?'可在 7 套典型 ISP 病灶与标板场景（或导入本地图）间自由切换，支持 11 项线性 ISP 实时模拟、AI 自动诊断、卷帘对比、2.5× 放大镜与双向实时同步。':
    stationActive===false?'此页面仅用于查看历史记录。要继续操作设备或保存进度，请切回当前实验。':
    stationKind==='fresh'?'此实验从第一步独立记录，原有实验数据已保留。':
    '本机已有另一份新建实验，可直接切换，或继续当前实验。';
  $('entry-continue').hidden=!practiceReturnUrl&&stationActive!==false;
  $('entry-continue').textContent=practiceReturnUrl?'返回原实验':'打开当前实验';
  $('entry-station').hidden=Boolean(practiceReturnUrl)||stationActive===false||stationKind!=='fresh';
  $('entry-station').textContent='返回原实验';
  $('entry-last-station').hidden=Boolean(practiceReturnUrl)||!lastStation||stationKind!=='original'||stationActive===false;
  $('entry-practice').hidden=true;
}

$('entry-continue').onclick=()=>{
  if(practiceReturnUrl) {location.assign(practiceReturnUrl);return;}
  if(stationActive===false) {void changeStation('active',$('entry-continue'));return;}
};
async function changeStation(action,control) {
  control.disabled=true;
  try {
    const response=await fetch('/station/'+action,{method:action==='active'?'GET':'POST',headers:{'X-Workshop-Session':key}});
    const data=await response.json();
    if(!response.ok) throw new Error(data.error);
    location.assign(data.url);
  } catch(error) {
    notify(error.message==='station_busy'?'请等训练提交确认，完成检测或相机恢复后再切换。':
      '实验暂时无法切换，请刷新后重试。原有记录已保留。');
    control.disabled=false;
  }
}
function handleStationSwitch(control) {
  if(stationKind==='fresh') {void changeStation('original',control);return;}
  openDialog('新建实验',[
    element('p','课堂计时、实验记录和训练绑定从第一步开始。原实验记录可随时回看。同组已有训练任务时，请在新实验记录原 Run。'),
  ],()=>{void changeStation('new',control);},'新建实验');
}
$('entry-station').onclick=()=>handleStationSwitch($('entry-station'));
$('top-new-station').onclick=()=>handleStationSwitch($('top-new-station'));
$('entry-last-station').onclick=()=>void changeStation('latest',$('entry-last-station'));
const stationLink=$('station-link');
stationLink.hidden=!key||Boolean(practiceReturnUrl);
stationLink.onclick=()=>{
  const link=new URL('/',location.href);
  link.hash=location.hash;
  const addressField=element('label','本机浏览器地址','field');
  const address=element('input');
  address.type='url';
  address.value=link.href;
  address.readOnly=true;
  addressField.append(address);
  const tip=element('p','复制完整地址，在这台电脑的浏览器粘贴打开。');
  openDialog('当前实验链接',[tip,addressField],()=>{},'完成');
  address.focus();
  address.select();
};
async function openIspPractice(event) {
  const control=event.currentTarget;
  control.disabled=true;
  try {
    const result=await fetch('/practice',{method:'POST',headers:{'X-Workshop-Session':key}});
    if(!result.ok) throw new Error('practice_unavailable');
    const {url}=await result.json();
    location.assign(url);
  } catch {
    notify('独立练习暂时打不开。可重试，或继续原实验。');
    control.disabled=false;
  }
}
$('top-practice').onclick=openIspPractice;
$('entry-practice').onclick=openIspPractice;

function notify(message) {
  $('notice').textContent=message; $('notice').hidden=false;
  clearTimeout(timer); timer=setTimeout(()=>$('notice').hidden=true,5000);
}
function derive() {
  const time=minute();
  return guideCourse(plan,{...state.resume,...(time!==undefined?{elapsedMinutes:time}:{})});
}
function storeState() {
  try {localStorage.setItem(storageKey,JSON.stringify(state));} catch {}
}
function applySession(result) {
  if (result.revision<sessionRevision || updates>1) return;
  sessionRevision=result.revision;
  state.resume=result.resume;
  storeState();
  render();
}
async function writeSession(patch,clearBlockers,replace=false,signal) {
  const reply=await fetch('/session',{method:'POST',headers:{'Content-Type':'application/json','X-Workshop-Session':key,'X-Workshop-Source':'ui'},
    body:JSON.stringify({patch,clearBlockers,replace}),signal});
  const result=await reply.json();
  if(!reply.ok) throw new Error(result.error??'session_update_failed');
  return result;
}
function reportUiEvent(type,summary,stageId) {
  if(!key||practiceReturnUrl) return;
  void fetch('/session/ui-event',{
    method:'POST',
    headers:{'Content-Type':'application/json','X-Workshop-Session':key},
    body:JSON.stringify({type,summary,...(stageId?{stageId}:{})}),
  }).catch(()=>{});
}
function updateSyncBadge(connected) {
  sseConnected=connected;
  const badge=$('live-sync-badge');
  if(!badge) return;
  badge.className='live-sync'+(connected?' connected':'');
  const label=badge.querySelector('span');
  if(label) label.textContent=connected?'实时联动':'轮询同步';
}
function healthPill(label,tone,onClick) {
  const node=element('button','','health-pill'+(tone?' '+tone:''));
  node.type='button';
  node.append(element('i'),element('span',label));
  node.addEventListener('click',onClick);
  return node;
}
function renderStationHealth() {
  const bar=$('station-health');
  if(!bar||practiceReturnUrl) return;
  bar.hidden=false;
  const pills=$('station-health-pills');
  pills.replaceChildren();
  const h=stationHealthData;
  if(!h||h.practice) {
    pills.append(healthPill('工位检查中…','',()=>void refreshStationHealth(true)));
    return;
  }
  const camCfg=h.camera?.configStatus;
  const camCfgLabel=camCfg==='configured'?'相机服务已配':camCfg==='credential_missing'?'缺少相机凭据':camCfg==='invalid'?'相机配置异常':'相机服务未配';
  const camCfgTone=camCfg==='configured'?'ok':camCfg==='unconfigured'?'warn':'blocked';
  pills.append(healthPill(camCfgLabel,camCfgTone,()=>openHealthDiagnostics()));

  const bound=Boolean(h.camera?.bound);
  const pf=h.camera?.preflightStatus;
  const bindLabel=!bound?'未关联实验':pf==='passed'?'实时流预检通过':pf==='running'?'预检进行中':pf==='blocked'?'相机预检受阻':
    '已关联 · '+(h.camera?.title?h.camera.title.slice(0,12):'待预检');
  const bindTone=!bound?'warn':pf==='passed'?'ok':pf==='blocked'?'blocked':'';
  pills.append(healthPill(bindLabel,bindTone,()=>showPanel(bound?'camera-preflight':'camera')));

  const tr=h.training;
  const trLabel=tr?.runId?'训练已登记':tr?.mode==='devmachine'?
    (tr.profileStatus==='ready'?'开发机卡就绪':tr.profileStatus==='invalid'?'开发机卡异常':'开发机待配置'):
    (tr?.connected?'RoboGO 已授权':'RoboGO 待授权');
  const trTone=tr?.runId||tr?.profileStatus==='ready'||tr?.connected?'ok':tr?.profileStatus==='invalid'?'blocked':'warn';
  pills.append(healthPill(trLabel,trTone,()=>showPanel('training')));

  const bd=h.board;
  const bdLabel=bd?.path==='C'?'路径 C（演示）':bd?.launcherReady?'板端执行器就绪':
    (bd?.hasBoardArchive||bd?.hasPresetArchive)?'板端归档可用':'板端检测待配';
  const bdTone=bd?.launcherReady||bd?.hasBoardArchive||bd?.hasPresetArchive?'ok':'';
  pills.append(healthPill(bdLabel,bdTone,()=>showPanel($('board').hidden?'delivery':'board')));

  const cal=h.calibration;
  const calLabel=!bound?'标定待关联':!cal?.known?'标定就绪':cal.completedOps?.length?'标定 '+cal.completedOps.length+'/4':
    cal.readyEngines?.length?'标定引擎 '+cal.readyEngines.length+' 个':'标定引擎待查';
  const calTone=!bound?'':cal?.completedOps?.length||cal?.readyEngines?.length?'ok':'warn';
  pills.append(healthPill(calLabel,calTone,()=>openCalibrationPanel('calibration-workbench')));
}
function openHealthDiagnostics() {
  const h=stationHealthData;
  const list=element('div','','health-diag-list');
  const rows=h?[
    ['相机服务连接',h.camera?.configStatus==='configured'?'已配置':'待处理',
      h.camera?.configStatus==='configured'?'已检测到本机相机连接配置与凭据文件。若查询失败，请在终端执行 node mcp/setup.mjs doctor 核对服务可达性。':
        '尚未配置 ~/.config/rdk-camera-workshop/connection.json（或 RDK_CAMERA_WORKSHOP_CONFIG）。请按相机插件 README 运行 node mcp/setup.mjs configure 配置服务与凭据，或先使用顶部「示例图练习」。'],
    ['相机实验与实时流',h.camera?.bound?(h.camera.preflightStatus==='passed'?'已通过':'待预检'):'未关联',
      h.camera?.bound?'已绑定实验 '+(h.camera.title||h.camera.experimentId.slice(0,8))+(h.camera.sensorModel?' · '+h.camera.sensorModel:'')+'。点击「设备预检」核对板卡在线与两帧推进；若尚未开流，请先在 Studio 对话里让相机插件点亮相机。':
        '请点「相机实验 → 关联相机实验」绑定本组实验；若还没有实验，可直接在左侧 Studio 对话里说「用 RDK Camera AI 点亮相机」。'],
    ['离线标定引擎',h.calibration?.known?(h.calibration.readyEngines?.length?'已就绪':'待检查'):(h.camera?.bound?'展开核对':'未关联'),
      h.calibration?.known?'可用引擎：'+(h.calibration.readyEngines?.length?h.calibration.readyEngines.join(' / '):'无')+' · 已完成 '+(h.calibration.completedOps?.length??0)+'/4 步（BLC/LSC/CCM/AWB）· 本组 RAW '+h.calibration.rawCount+' 张。':
        '支持 BLC/LSC/CCM/AWB 四步离线标定（ISPStudio / ispcal-lsc / NumPy）。展开「本组离线标定」后自动探测服务端可用引擎；未连相机也可使用「离线标定示例」四合一演练。'],
    ['训练通道',h.training?.runId?'已记录 Run':h.training?.mode==='devmachine'?(h.training.profileStatus==='ready'?'开发机就绪':'待配置'):(h.training?.connected?'已授权':'待授权'),
      h.training?.mode==='devmachine'?'本场使用开发机连接卡（RDK_VISION_COURSE_DEVMACHINE_PROFILE）。未配置时向助教报组号，可先做相机和 ISP 步骤。':
        '本场使用 RoboGO 异步训练。在「训练与量化」面板点击「连接 RoboGO」授权后即可查询或提交原 Run。'],
    ['板端检测与 Studio 联动',h.board?.launcherReady?'就绪':h.studio?.mediaDirConfigured?'Studio 预览已接通':'部分待配',
      'Studio 聊天内嵌出图通道：'+(h.studio?.mediaDirConfigured?'已接通（RDK_VISION_COURSE_STUDIO_MEDIA_DIR）':'未检测到 Studio 媒体目录（外部浏览器模式正常）')+'；工作台实时推送：'+(sseConnected?'SSE 实时联动已连接':'自动轮询同步')+'。'],
  ]:[['工位状态','读取中','正在获取本机工位配置状态…']];
  for(const [title,tag,desc] of rows) {
    const item=element('div','','health-diag-item');
    const head=element('div','','health-diag-head');
    head.append(element('strong',title),element('span',tag,'status-tag'+(tag.includes('已')||tag==='就绪'?' ok':'')));
    item.append(head,element('p',desc));
    list.append(item);
  }
  openDialog('本组工位能力体检',[list],()=>void refreshStationHealth(true),'重新检查');
}
async function refreshStationHealth(force=false) {
  if(!key||practiceReturnUrl||(!force&&document.hidden)) return;
  try {
    const res=await fetch('/health',{headers:{'X-Workshop-Session':key,...(!force?{'X-Workshop-Poll':'1'}:{})}});
    if(!res.ok) return;
    stationHealthData=await res.json();
    renderStationHealth();
  } catch {}
}
function applyPanelQuery(search,roundOverride) {
  const params=new URLSearchParams(search||'');
  const panel=params.get('panel');
  const round=roundOverride??(panel==='isp'&&params.get('round')?Number(params.get('round')):undefined);
  const map={capture:'camera-capture',preflight:'camera-preflight',isp:'camera-isp',calibration:'calibration-workbench',board:'board',camera:'camera',training:'training',comparison:'comparison',delivery:'delivery'};
  const targetId=map[panel]??panel;
  if(!targetId) return false;
  if(targetId==='calibration-workbench') $('calibration-workbench').open=true;
  if(targetId==='board'&&$('board').hidden) return false;
  showPanel(targetId);
  if(targetId==='camera-isp'&&Number.isSafeInteger(round)) {
    const card=document.getElementById('isp-gamma-round-'+round)??document.querySelector(`[data-isp-round="${round}"]`);
    if(card) card.scrollIntoView({block:'nearest'});
  }
  return true;
}
function handleRemoteFocus(focus) {
  if(!focus||!Number.isSafeInteger(focus.seq)||focus.seq<=lastFocusSeq) return;
  lastFocusSeq=focus.seq;
  if(focus.panel==='calibration-workbench') $('calibration-workbench').open=true;
  if(focus.panel==='board'&&$('board').hidden) return;
  if(focus.panel==='isp-learner') {
    showPanel('camera-isp');
    const learner=$('isp-learner');
    if(learner&&!learner.hidden) learner.scrollIntoView({block:'nearest'});
    return;
  }
  showPanel(focus.panel);
  if(focus.panel==='camera-isp'&&Number.isSafeInteger(focus.round)) {
    const card=document.getElementById('isp-gamma-round-'+focus.round)??document.querySelector(`[data-isp-round="${focus.round}"]`);
    if(card) card.scrollIntoView({block:'nearest'});
  }
}
function publish(patch, clearBlockers=[]) {
  if (!resume) return;
  updates++;
  updateQueue=updateQueue.then(async()=>{
    applySession(await writeSession(patch,clearBlockers));
  }).catch(()=>notify('进度暂存在此窗口。同步失败，可保存进度 JSON 留存。')).finally(()=>{updates--;cameraPanel.syncBinding();capturePanel.syncBinding();});
}
function save(patch,message='已保存') {
  if(importingProgress) {
    const error=new Error('正在导入进度，请等待操作结果。');
    notify(error.message);
    throw error;
  }
  try {
    const previous=state.resume;
    const time=minute();
    const update={...(time!==undefined?{elapsedMinutes:time}:{}),...patch};
    const next=guideCourse(plan,{...state.resume,...update});
    state.resume=next.resume;
    storeState();
    const changes={...update};
    for (const item of ['evidence','blockers']) {
      if (changes[item]) changes[item]=Object.fromEntries(Object.entries(changes[item]).filter(([k,v])=>previous[item]?.[k]!==v));
    }
    const clearBlockers=patch.blockers?Object.keys(previous.blockers??{}).filter(k=>!Object.hasOwn(patch.blockers,k)):[];
    publish(changes,clearBlockers);
    render();
    if (message) notify(message);
  } catch(error) {
    notify(error.message==='run_receipt_mismatch'?'Run ID 与上次记录不一致，请检查原任务。':error.message==='invalid_detection_results'?
      '推理失败时，请把本次目标检出结果选为「未验证」。':'内容无法保存，请核对必填项和时间。');
    throw error;
  }
}
function openDialog(title,fields,onSave,verb='保存') {
  $('dialog-title').textContent=title;$('dialog-fields').replaceChildren(...fields);
  $('dialog-fields').className='fields';
  $('dialog-save').textContent=verb;
  updateDialog=onSave;
  if(!$('dialog').open) $('dialog').showModal();
}
$('dialog-close').onclick=()=>$('dialog').close();
$('dialog-form').onsubmit=event=>{
  event.preventDefault();
  try { updateDialog(Object.fromEntries(new FormData(event.currentTarget)));$('dialog').close(); }
  catch {}
};
function editEvidence(title,keys,required=true) {
  openDialog(title,keys.map(k=>field(k,labels[k],{value:report.resume.evidence[k],required:required&&k!=='misses_false_positives',
    placeholder:k==='group_and_target_identified'?'例如：第 3 组，想看清右侧暗部二维码和路锥边缘':'填写实际记录、编号、文件名或哈希',
    ...(detectionResults[k]?{options:[['','请选择实际结果'],...detectionResults[k].map(value=>[value,value])]}:{})})),data=>{
    save({evidence:{...report.resume.evidence,...Object.fromEntries(Object.entries(data).filter(([,v])=>v.trim()))}});
  });
}
function editRun() {
  const old=report.resume.run??{};
  const source=old.source??(direct?'external':'robogo');
  openDialog('记录原训练任务',[
    ...(!direct?[field('source','任务来源',{value:source,options:[['robogo','RoboGO 原 Run'],['external','外部训练']]})]:[]),
    field('id','原任务 ID',{value:report.training.id??'',placeholder:direct?'从本组任务回执或启动日志复制':'从 RoboGO 的任务详情复制'}),
    field('state','实际状态',{value:old.state??'submitted',options:[['submitted','已受理'],['queued','排队中'],['running','运行中'],['completed','训练完成'],['artifact_ready','INT8 已就绪'],['failed','失败']]}),
    field('receipt','状态回执',{value:old.receipt,placeholder:'Run 链接或对应记录'}),
    field('eta','预计完成于开场后第几分钟（可选）',{type:'number',max:1440,value:old.etaMinute,required:false}),
  ],data=>save({run:{id:data.id.trim(),source:data.source??source,state:data.state,receipt:data.receipt.trim(),
    ...(minute()!==undefined?{checkedAtMinute:minute()}:{}),...(data.eta!==''?{etaMinute:Number(data.eta)}:{})}}));
}
function roboGoErrorText(code) {
  const map={
    robogo_login_required:'RoboGO 授权已失效，请重新连接。原 Run 和已保存状态仍在。',
    robogo_profile_required:'本组没有配置课程训练镜像和算力。可在 RoboGO 核对已有任务并绑定原 Run。',
    robogo_other_station_run:'这台电脑的另一实验已有 RoboGO 提交记录。请找回原 Run 并在此绑定。',
    robogo_profile_invalid:'课程训练配置格式不正确，请助教检查。',
    robogo_tool_rejected:'RoboGO 拒绝了本次请求，请核对任务 ID、镜像、算力和本组权限。',
    robogo_run_name_required:'无法用原 Run ID 找到任务名称。请在「更新原任务状态」中保存 RoboGO 任务详情链接。',
    robogo_run_receipt_invalid:'RoboGO 没有返回可核对的原 Run 状态，保留了上一次记录。',
    robogo_submit_unconfirmed:'暂时无法确认提交结果，请先到 RoboGO 任务列表核对，避免重复提交。',
    robogo_submit_window:'本组提交窗口是 '+formatted(plan.deadlines.submitStart)+'–'+formatted(plan.deadlines.submitBy)+'。请核对课堂进度。',
    robogo_training_step_required:'请先核对并记录课程数据集。',
    robogo_plan_expired:'本次提交预检已过期，请重新核对课程任务。',
    robogo_plan_changed:'该确认页对应的计划已更新，请重新核对后提交。',
    robogo_state_required:'请从 Studio 打开实验，让插件保存提交状态后再提交。',
    robogo_devmachine_classroom:'本场课堂使用开发机直连模式，不在此处发起新的 RoboGO 提交。',
    robogo_run_exists:'当前实验已绑定原训练任务，请直接核对或刷新原 Run，避免重复提交。',
    robogo_run_required:'当前实验尚未绑定 RoboGO 原 Run，请先登记或提交训练任务。',
    robogo_run_id_invalid:'原 Run ID 格式不合法，请从 RoboGO 任务详情页重新复制。',
    robogo_oauth_registration_failed:'RoboGO OAuth 客户端注册失败，请检查网络连接后重试。',
    run_receipt_mismatch:'RoboGO 返回的 Run ID 与本组已记录任务不一致，已保留原记录，请核对任务详情。',
  };
  return map[code]??'暂时无法读取 RoboGO。已保存的状态仍在。';
}
async function roboGo(action,method='POST',confirmationId,background=false) {
  const response=await fetch('/robogo/'+action,{method,headers:{'X-Workshop-Session':key,
    ...(background?{'X-Workshop-Poll':'1'}:{}),
    ...(confirmationId?{'X-Workshop-Confirmation':confirmationId}:{})}});
  const result=await response.json();
  if(!response.ok) {
    if(result.error==='robogo_login_required') roboGoStatus.connected=false;
    throw new Error(roboGoErrorText(result.error));
  }
  return result;
}
async function connectRoboGo() {
  const popup=window.open('about:blank','_blank','popup');
  if(!popup) {notify('请允许这个工作台打开 RoboGO 授权窗口。');return;}
  popup.opener=null;
  try {popup.location.replace((await roboGo('connect')).url);}
  catch(error) {popup.close();notify(error.message);}
}
async function pollRoboGo(force=false) {
  if(!key||roboGoBusy||updates||(!force&&document.hidden)) return;
  const run=report?.resume.run;
  const activeRun=run?.source==='robogo'&&run.state!=='failed'&&!run.modelSha256;
  const minStateGap=activeRun?4000:15000;
  if(!force&&Date.now()-lastRoboGoStateCall<minStateGap) return;
  lastRoboGoStateCall=Date.now();
  roboGoBusy=true;
  try {
    const prior=roboGoStatus;
    roboGoStatus=await roboGo('state','GET',undefined,!force);
    if(prior.connected!==roboGoStatus.connected||prior.profileConfigured!==roboGoStatus.profileConfigured||
      prior.uncertainTraining!==roboGoStatus.uncertainTraining||prior.profileIssue!==roboGoStatus.profileIssue) renderRoboGo();
    const shouldCheck=run?.source==='robogo'&&(force||activeRun);
    if(!roboGoStatus.connected||!shouldCheck||(!force&&Date.now()-lastRoboGoCall<20000)) return;
    lastRoboGoCall=Date.now();
    const result=await roboGo(force?'refresh?force=1':'refresh','POST',undefined,!force);
    if(!updates&&result.revision>sessionRevision) applySession(result);
    roboGoNote=(force?'已手动核对原 Run · ':'已自动核对原 Run · ')+new Date().toLocaleTimeString('zh-CN');
  } catch(error) {roboGoNote=error.message;}
  finally {roboGoBusy=false;renderRoboGo();renderParallelTraining();}
}
async function prepareRoboGo() {
  try {
    const {parameters,confirmationId}=await roboGo('prepare');
    openDialog('核对 RoboGO 提交配置',[
      element('p','以下是本次实际发给 RoboGO 的配置。请核对课程数据集、镜像、算力和计费，再确认提交。','action-copy'),
      element('pre',JSON.stringify(parameters,null,2),'robogo-parameters'),
    ],()=>void submitRoboGo(confirmationId),'确认提交一次');
  } catch(error) {notify(error.message);}
}
async function submitRoboGo(confirmationId) {
  let submitted=false;
  try {
    const result=await roboGo('submit','POST',confirmationId);
    if(!updates) applySession(result);
    roboGoNote='RoboGO 已返回原 Run 回执，等待时可继续 ISP。';
    submitted=true;
  } catch(error) {roboGoNote=error.message;notify(error.message);}
  finally {
    if(submitted) { renderRoboGo(); renderParallelTraining(); }
    else void pollRoboGo(true);
  }
}
function renderRoboGo() {
  const run=report?.resume.run;
  const ownExternal=run?.source==='external';
  const actions=$('robogo-actions');
  actions.replaceChildren();
  const note=$('robogo-note');
  const checks=$('training-readiness');
  $('training-title').textContent=direct?'本组开发机与模型产物':'训练与量化进度';
  if(direct) {
    checks.replaceChildren();
    const ready=developerMachine?.status==='ready';
    note.textContent=run?'继续核对原任务日志与产物。':
      ready?'按本组连接卡准备。到 '+formatted(plan.deadlines.submitStart)+' 只启动一次。':
        '本组开发机连接卡'+(developerMachine?.status==='invalid'?'格式有误':'尚未配置')+'。请向助教报组号，先做相机和 ISP。';
    if(ready) {
      for(const [label,prop] of [['连接方式','connection'],['课程数据','dataset'],['启动命令','startCommand'],
        ['训练日志','logPath'],['ONNX／INT8 位置','artifactPath']]) {
        const card=element('div','','preflight-check');
        card.append(element('h3',label),element('code',developerMachine[prop],'station-command'));
        checks.append(card);
      }
    }
    if(run?.source==='robogo') {
      actions.append(roboGoLink(run.receipt));
      if(roboGoStatus.connected) actions.append(button('刷新原 RoboGO Run',()=>pollRoboGo(true)));
      else actions.append(button('授权查询原 RoboGO Run',connectRoboGo));
    }
    return;
  }
  note.textContent=ownExternal?'当前实验已使用外部训练回执。':roboGoNote||
    (roboGoStatus.connected?'RoboGO 已授权。登记原 Run 后自动查询状态。':'授权后可在工作台查询原 Run。');
  checks.replaceChildren();
  if(ownExternal) return;
  const datasetReady=steps.data.fields.every(item=>report?.resume.evidence[item]);
  for(const [label,value,ready] of [
    ['课堂数据',datasetReady?'类别、划分与版本已记录':'核对类别顺序、训练与验证划分',datasetReady],
    ['RoboGO',roboGoStatus.connected?'账号已授权':'等待本组授权',roboGoStatus.connected],
    ['训练模板',roboGoStatus.profileConfigured?'已读到本机模板，提交前再核对实际镜像和算力':
      roboGoStatus.profileIssue==='robogo_profile_invalid'?'格式无效，请助教核对模板':'待助教提供训练镜像与本组配置',roboGoStatus.profileConfigured],
  ]) {
    const item=element('div','','preflight-check');
    item.append(element('h3',label),element('span',ready?'已记录':'待核对','status-tag'+(ready?' ok':'')),element('p',value));
    checks.append(item);
  }
  if(!roboGoStatus.connected) actions.append(button('连接 RoboGO',connectRoboGo));
  if(run?.source==='robogo') {
    if(roboGoStatus.connected) actions.append(button('刷新原 Run',()=>pollRoboGo(true)));
    actions.append(roboGoLink(run.name?'https://robogo.d-robotics.cc/train-job/detail/'+run.name:run.receipt));
  }
  if(!run&&roboGoStatus.otherStationTraining) {
    const previous=roboGoStatus.otherStationTraining;
    note.textContent=previous.runId?'另一实验已有原 Run '+previous.runId+'。请登记该任务继续。':
      '另一实验的训练提交待确认。请在 RoboGO 找到原任务，再登记 Run。';
    actions.append(button('登记原 Run',editRun,'primary'),roboGoLink(undefined));
    return;
  }
  const elapsed=report?.resume.elapsedMinutes;
  const insideWindow=elapsed>=plan.deadlines.submitStart&&elapsed<plan.deadlines.submitBy;
  const canCheckSharedImage=insideWindow&&datasetReady&&roboGoStatus.profileConfigured&&
    Boolean(report?.resume.blockers.training_image_unavailable)&&!report?.training.id;
  if((report?.nextStep?.stageId==='train'||canCheckSharedImage)&&!roboGoStatus.uncertainTraining) {
    if(roboGoStatus.connected&&roboGoStatus.profileConfigured) actions.append(button('核对并提交课程训练',prepareRoboGo,'primary'));
    else {
      actions.append(roboGoLink(undefined));
      if(roboGoStatus.connected&&!roboGoStatus.profileConfigured) note.textContent='本组未配置课程训练模板。可在 RoboGO 网页提交一次，并在这里登记原 Run。';
    }
  }
  if(roboGoStatus.uncertainTraining) {
    note.textContent='上一笔提交结果仍待核对。请在 RoboGO 查找原任务并登记，工作台会查询该 Run。';
    actions.append(roboGoLink(undefined));
  }
}
async function readExternalTraining() {
  try {
    const response=await fetch('/training/receipt',{headers:{'X-Workshop-Session':key}});
    const data=await response.json();
    if(data.error==='training_receipt_task_unverified') throw new Error('请先登记本组原任务。回执须包含相同任务 ID，再读取训练与 PTQ。');
    if(!response.ok) throw new Error(data.error==='training_receipt_unconfigured'?'实验还没有配置本组训练回执。已有 RoboGO Run 时，可记录平台上的原任务。':'训练与量化回执格式或绑定错误，请核对出处。');
    const old=report.resume.run;
    if(report.training.id&&old?.source!=='external') throw new Error('本组已有原 Run，请核对并继续更新原任务。');
    const checkpoint=report.resume.evidence.completed_checkpoint;
    if(checkpoint?.startsWith('sha256:')&&checkpoint!==data.evidence.completed_checkpoint) {
      throw new Error('本次回执的权重与已记录的本组权重不一致，请核对来源。');
    }
    const id=report.training.id??'本组 RTX 训练 · '+data.checkpointSha256.slice(0,12);
    trainingEvidence=data;
    save({run:{id,source:'external',state:'artifact_ready',receipt:'训练与量化回执 sha256:'+data.receiptSha256,
      ...(minute()!==undefined?{checkedAtMinute:minute()}:{} )},evidence:{...report.resume.evidence,
        run_id:id,...data.evidence}},'已读取本组训练与量化回执。');
  } catch(error) {notify(error.message);}
}
function editBlockers() {
  const map={vision_device_transport_failed:'X5 连接失败',dataset_unconfirmed:'数据集待选',training_image_unavailable:'RoboGO 训练资源不可用',
    devmachine_unavailable:'本组开发机或数据未就绪',
    training_run_failed:'原训练任务失败',ptq_image_unavailable:'PTQ 资源不可用',course_runner_unavailable:'板端执行入口缺失',recovery_unconfirmed:'ISP 恢复待确认'};
  openDialog('更新异常排查记录',Object.keys(guideSchema.properties.blockers.properties).map(k=>
    field(k,map[k],{required:false,value:report.resume.blockers[k],placeholder:'填写当前情况；已解决则留空'})),
  data=>save({blockers:Object.fromEntries(Object.entries(data).filter(([,v])=>v.trim()))}));
}

function loadPhotosIntoComparison(pair, readback) {
  for(const photo of Object.values(photos)) URL.revokeObjectURL(photo.url);
  photos=Object.fromEntries(pair.map((file,index)=>[index?'candidate':'original',{file,url:URL.createObjectURL(file)}]));
  comparisonReadback=readback&&{label:'候选独立 ISP 回读',hash:readback.hash};
  resetBlindOrder();
  render();
}

function renderComparison() {
  const stage=viewedStage??report.nextStep?.stageId;
  const visible=['gamma_demo','gamma_trial','blind','reproduce'].includes(stage)||Object.keys(photos).length>0;
  $('comparison').hidden=!visible;
  if (!visible) return;
  const inBlindStage=stage==='blind';
  const blind=inBlindStage&&!revealed;
  const slots=blind&&blindOrder?blindOrder:['original','candidate'];
  const slotLabels={original:'原始画面',candidate:'调整后的新图'};
  const content=$('comparison-images');
  const actions=$('comparison-actions');
  const ready=Boolean(photos.original&&photos.candidate);
  content.replaceChildren();actions.replaceChildren();
  $('comparison-title').textContent=inBlindStage?'盲选对照 · 先看图再揭晓':'Gamma 实拍对照';
  $('comparison-state').textContent=blind&&ready?'盲选中 · 标签已隐藏':inBlindStage&&revealed?'已揭晓前后':ready?'两张图已就绪':'等待放图';
  $('comparison-state').className='status-tag'+(revealed||ready&&!blind?' ok':'');
  $('comparison-help').textContent=blind&&ready?'两张图的顺序已随机打乱并隐藏标签。比较同一观察区域，选出更符合目标的一张并写理由，再揭晓前后。':
    inBlindStage&&!ready?'放入调前、调后两张图后，系统会自动打乱顺序并隐藏标签，进入盲选。':
    '放入同一场景的调前与调后实拍，可同步放大同一区域核对细节变化。';

  if(inBlindStage&&!ready) {
    const latest=ispPanel.latestBlindPair();
    if(latest) {
      actions.append(button('载入第 '+latest.round+' 轮 Gamma 实拍进入盲选',()=>{
        loadPhotosIntoComparison(latest.pair,latest.readback);
        notify('已载入第 '+latest.round+' 轮实拍并隐藏标签。');
      },'primary'));
    }
  }

  for (const [index,slot] of slots.entries()) {
    const title=blind&&ready?`画面 ${index+1}`:(inBlindStage&&!ready?`待放图片 ${index+1}（${slotLabels[slot]}）`:slotLabels[slot]);
    const figure=element('figure','','comparison-frame');
    if (photos[slot]) {
      const image=element('img');image.src=photos[slot].url;image.alt=title;figure.append(image);
    } else figure.append(element('div','点击右侧按钮导入图片','comparison-placeholder'));
    const caption=element('figcaption',title);
    if (!blind||!ready) caption.append(button(photos[slot]?'更换':'添加图片',()=>{
      photoSlot=slot;$('comparison-file').click();
    },'plain'));
    figure.append(caption);content.append(figure);
  }
  if(ready) actions.append(button('放大同一区域',()=>compareFrames(slots.map((slot,index)=>({
    src:photos[slot].url,label:blind?`画面 ${index+1}`:slotLabels[slot],
  }))),'ghost'));
  if(ready&&!blind) {
    if(comparisonReadback) {
      const proof=element('details','','proof-details');
      proof.append(element('summary','已关联 ISP 回读'),element('code',comparisonReadback.hash,'comparison-readback'));
      actions.append(proof);
    } else actions.append(element('small','当前图片未关联同次 ISP 回读。可从相机实验或板端回执重新打开配对实拍。','comparison-readback'));
  }
  // Allow recording blind selection whenever in blind view with both photos ready (never deadlock on earlier missing stages).
  if (blind&&ready) {
    actions.prepend(button('记录选择并揭晓',()=>openDialog('这两张图，你更偏好哪张？',[
      field('choice','你更偏好的画面',{options:[['first','画面 1'],['second','画面 2'],['same','差异不明显']]}),
      field('reason','观察区域和理由',{placeholder:'例如暗处轮廓更清楚，亮处细节还在',max:210}),
    ],data=>{
      const preference=data.choice==='same'?'差异不明显':slotLabels[blindOrder[data.choice==='first'?0:1]];
      revealed=true;
      save({evidence:{...report.resume.evidence,blind_review:preference+' · '+data.reason.trim()}},'已记录盲选。两张图的身份已揭晓。');
      reportUiEvent('blind_revealed','盲选揭晓：'+preference,'blind');
    },'保存并揭晓'),'primary'));
    actions.append(button('重新选图',()=>{
      for(const photo of Object.values(photos)) URL.revokeObjectURL(photo.url);
      photos={};blindOrder=undefined;revealed=false;comparisonReadback=undefined;render();
    },'plain'));
  }
}
function resetBlindOrder() {
  blindOrder=crypto.getRandomValues(new Uint8Array(1))[0]%2?['candidate','original']:['original','candidate'];
  revealed=false;
}
function addCameraFiles(entries) {
  const incoming=entries.filter(entry=>!attachedCameraEvidence.has(entry.frame.id));
  if(files.length+incoming.length>32||files.reduce((total,file)=>total+file.size,0)+incoming.reduce((total,entry)=>total+entry.file.size,0)>128*1024*1024) {
    const error=new Error('成果包最多保存 32 个文件，合计 128 MB。');notify(error.message);throw error;
  }
  for(const entry of incoming) {
    files.push(entry.file);
    attachedCameraEvidence.set(entry.frame.id,entry);
  }
}
$('comparison-file').onchange=event=>{
  const file=event.target.files[0];event.target.value='';
  if (!file||!photoSlot) return;
  const prior=photos[photoSlot];
  const priorIsArchived=prior&&[...attachedCameraEvidence.values()].some(entry=>entry.file===prior.file);
  const retained=prior&&!priorIsArchived?files.filter(item=>item!==prior.file):files;
  if (!['image/png','image/jpeg','image/webp'].includes(file.type)||retained.length>=32||retained.reduce((n,f)=>n+f.size,0)+file.size>128*1024*1024) {
    notify('请选择 PNG、JPG 或 WebP 图片。成果包最多 32 个文件、128 MB。');return;
  }
  if (prior) URL.revokeObjectURL(prior.url);
  photos[photoSlot]={file,url:URL.createObjectURL(file)};
  files=[...retained,file];
  comparisonReadback=undefined;
  resetBlindOrder();
  render();
};
function renderDetection() {
  const path=report.routing.selected;
  const evidence=report.resume.evidence;
  const own=path==='A';
  const stage=report.nextStep?.stageId;
  const prefix=own?'':'preset_';
  const runtime=prefix+'inference_result';
  const target=prefix+'target_result';
  const visible=['live','preset_deploy'].includes(stage)||(path==='A'||path==='B')&&Boolean(evidence[runtime]);
  $('detection').hidden=!visible;
  if (!visible) return;
  $('detection-summary').replaceChildren(...[[path+' · '+(own?'本组':'预置'),'模型来源'],
    [evidence[runtime]??'待回执','推理是否运行'],[evidence[target]??'待观察','目标是否检出']].map(([value,label])=>{
    const card=element('div');card.append(element('span',label),element('strong',value));return card;
  }));
  const fields=own?['board_model_hash','tuning_in_detection_pipeline','fresh_frames','live_detections']:
    ['preset_board_model_hash','preset_stream_isp','preset_live_frame','preset_live_detections'];
  $('detection-evidence').replaceChildren(...fields.map(item=>element('li',`${labels[item]} · ${evidence[item]??'等待本轮回执'}`)));
  if(evidence[target]&&evidence[target]!=='未验证'&&evidence.misses_false_positives) {
    $('detection-evidence').append(element('li','现场观察 · '+evidence.misses_false_positives));
  }
  const proof=boardProof?.path===path?boardProof:undefined;
  const frame=proof?.receipt.latestDetection;
  const validFrame=frame&&proof.fileNames.includes('板端-'+frame.file);
  $('detection-actions').replaceChildren(...(validFrame?
    [button('记录本帧目标结果',()=>openDialog('记录本帧目标结果',[
      element('p','核对已留证的板端帧 · SDK '+frame.sdkTimestampNs),
      field('label','观察类别',{options:[['','请选择观察类别'],['park','park'],['qrcode','qrcode'],['obstacle','obstacle']]}),
      field('answer','目标是否检出',{options:[['未验证','未验证'],['检出','检出'],['未检出','未检出']]}),
      field('note','观察依据',{max:180,placeholder:'例如目标完整入镜，框覆盖了目标'}),
    ],({label,answer,note})=>{
      if(boardProof!==proof||report.routing.selected!==path) {
        notify('板端回执已变，请打开当前实拍后记录。');throw new Error('board_receipt_changed');
      }
      save({evidence:{...report.resume.evidence,[target]:answer,
        misses_false_positives:label+' · SDK '+frame.sdkTimestampNs+' · '+note.trim()}},'已保存目标判定');
    }),'primary')]:evidence[runtime]?
    [button('复核检测结果',()=>editEvidence('本次检测结果',[runtime,target,'misses_false_positives']),'plain')]:[]));
}

function renderRoutes() {
  const area=$('route');
  const banner=$('route-ready-banner');
  area.replaceChildren();
  const modulePreview=viewedStage==='deploy';
  const canChoose=report.routing.eligible||report.nextStep?.stageId==='route';
  const isRouteContext=modulePreview||(!viewedStage&&(
    report.nextStep?.stageId==='route'||
    (Boolean(report.routing.selected)&&['deploy','live','preset_deploy','demo','restore','deliver'].includes(report.nextStep?.stageId))
  ));

  // If routing is open by clock, never inject A/B/C cards into unrelated earlier steps; show a dedicated banner instead.
  const showBanner=!practiceReturnUrl&&!isRouteContext&&canChoose&&!report.routing.selected;
  banner.hidden=!showBanner;
  if(showBanner) {
    const rec=report.routing.choices.find(item=>item.id===report.routing.recommended);
    $('route-ready-title').textContent='已到 '+formatted(report.routing.decisionAt)+' 分流时间';
    $('route-ready-detail').textContent='当前建议路径：'+rec.id+' · '+rec.name+'。可先补完当前步骤，或直接前往选择部署路径。';
  }
  if (!isRouteContext) return;
  if (!canChoose) area.append(element('p','课堂分流在 '+formatted(report.routing.decisionAt)+' 开放。可以先了解各路径需要的模型和设备。','action-copy'));
  const chosen=report.routing.choices.find(path=>path.id===report.routing.selected);
  const chooser=report.nextStep?.stageId==='route'||!chosen||modulePreview?area:element('details','','proof-details route-review');
  if(chooser!==area) {
    chooser.open=routeExpanded;
    chooser.ontoggle=()=>{if(chooser.isConnected) routeExpanded=chooser.open;};
    chooser.append(element('summary','已选 '+chosen.id+' · '+chosen.name+' · 查看其他路径'));
    area.append(chooser);
  }
  const group=element('div','','routes');
  for(const p of report.routing.choices) {
    const active=report.routing.selected===p.id;
    const box=button('',()=>{
      routeExpanded=false;
      save({path:p.id},'已选择 '+p.id+' 路径');
    },'');
    box.className='route-card'+(active?' active':'');
    box.disabled=!canChoose||!p.available;
    box.setAttribute('aria-pressed',String(active));
    box.append(element('strong',p.id+' · '+p.name),element('small',p.description),
      element('small',p.reason));
    if(active) box.append(element('span','已选择','status-tag ok'));
    else if(canChoose&&report.routing.recommended===p.id) box.append(element('span','当前建议','status-tag'));
    else if(!canChoose||!p.available) box.append(element('span',!canChoose?'未到时间':'条件未齐','status-tag'));
    group.append(box);
  }
  chooser.append(group);
  if(canChoose) chooser.append(backupButton());
}
$('route-ready-open').onclick=()=>selectStage('deploy');

function backupButton() {
  return button('登记预置模型或演示',()=>editEvidence('登记备用来源',['preset_model','demo_reference'],false));
}
function selectStage(id) {
  viewedStage=id;
  reportUiEvent('stage_view',id?'切换到自由查看：'+(stages.get(id)?.topic??id):'回到当前建议步骤',id);
  const example=$('calibration-demo');
  if(id==='formats'&&!example.dataset.visited) {
    example.open=true;
    example.dataset.visited='true';
  }
  renderWorkspace();
  renderTimeline();
  renderStep();
  renderComparison();
  preflightPanel.render();
  calibrationPanel.syncBinding();
  renderToolTabs();
  const title=$('step-title');
  if(!wide.matches) {
    timelineDetails.open=false;
    title.tabIndex=-1;
    title.focus({preventScroll:true});
  }
  const bounds=title.getBoundingClientRect();
  if(!wide.matches||bounds.top<0||bounds.bottom>innerHeight) title.scrollIntoView({block:'start'});
}
function viewedStep() {
  const id={deploy:'route',wait_run:'check_run'}[viewedStage]??viewedStage;
  const {title,ask,tool,actions,fields}=classroomStep(plan,id,state.startClock);
  return {stageId:id,title,instruction:ask,tool,actions,entry:stepEntries[id],
    requiredEvidence:fields.map(item=>({key:item,label:labels[item]}))};
}
function renderTimeline() {
  const mainList=$('timeline');
  const parallelList=$('timeline-parallel');
  const allVisible=report.stages.filter(stage=>stages.has(stage.id));
  const mainStages=allVisible.filter(stage=>mainStageIds.has(stage.id)).sort((a,b)=>a.start-b.start);
  const parallelStages=allVisible.filter(stage=>parallelStageIds.has(stage.id)).sort((a,b)=>a.start-b.start);
  const current=allVisible.find(stage=>stage.status==='current');
  const selected=viewedStage??current?.id;
  const completedMain=mainStages.filter(stage=>stage.status==='evidence_recorded').length;
  $('timeline-progress').textContent=`${completedMain} / ${mainStages.length}`;
  $('timeline-bar-fill').style.setProperty('--progress',Math.round(completedMain/Math.max(1,mainStages.length)*100)+'%');
  $('timeline-parallel-wrap').hidden=!parallelStages.length;

  function renderList(listNode, items) {
    for(const {id,topic,start,end,status} of items) {
      if(!timelineItems.has(id)) {
        const row=element('li');
        const control=button('',()=>{
          const recommended=report.stages.some(stage=>stage.id===id&&stage.status==='current');
          selectStage(recommended?undefined:id);
        },'');
        control.className='stage-button';
        control.setAttribute('aria-controls','classroom-step');
        const marker=element('span','','marker');
        marker.setAttribute('aria-hidden','true');
        const copy=element('span'),time=element('span','','stage-time');
        copy.append(element('span',topic,'stage-name'),time);
        control.append(marker,copy);
        row.append(control);
        listNode.append(row);
        timelineItems.set(id,{row,control,time});
      }
      const {row,control,time}=timelineItems.get(id);
      row.className='state-'+status;
      if(id===selected) control.setAttribute('aria-current','location');
      else control.removeAttribute('aria-current');
      time.textContent=formatted(start)+'–'+formatted(end)+
        (status==='current'?' · 当前建议':status==='evidence_recorded'?' · 已完成':status==='blocked'?' · 待处理':'');
    }
  }
  renderList(mainList,mainStages);
  renderList(parallelList,parallelStages);
}
function renderStep() {
  const browsing=Boolean(viewedStage);
  const next=browsing?viewedStep():report.nextStep;
  const localized=next?classroomStep(plan,next.stageId,state.startClock):null;
  const displayTitle=browsing?next.title:
    (next?.stageId==='await_route'?localized.title:next?.title)??(report.completion.lessonEvidenceComplete?'本实验记录已齐备':'当前记录可交接');
  const displayHelp=browsing?next.instruction:
    (next?.stageId==='break'||next?.stageId==='await_route'?localized.ask:next?.instruction)??'查看成果包和未完成事项，保留本组的实际记录。';
  $('step-context').textContent=browsing?'自由查看 · '+stages.get(viewedStage).topic:'当前建议步骤';
  $('step-title').textContent=displayTitle;
  $('step-help').textContent=displayHelp;
  $('step-tag').hidden=false;
  $('step-tag').textContent=browsing?'自由查看':next?.kind==='resolve_blocker'?'需要处理':next?.kind==='recovery'?'先恢复设备':next?.kind==='select_path'?'等待选择':next?'进行中':'本轮结果';
  $('step-tag').className='status-tag'+(!browsing&&['resolve_blocker','recovery'].includes(next?.kind)?' blocked':'');
  $('step-back-recommended').hidden=!browsing;
  $('step-tools').hidden=!next?.tool;
  $('tool-chain').textContent=next?.tool??'';
  const slot=$('step-form'), footer=$('step-footer');
  slot.replaceChildren(); footer.replaceChildren();
  const instructions=browsing||next?.kind==='action'?next.actions??steps[next.stageId]?.actions:undefined;
  if (instructions) {
    const list=element('ol','','action-checklist');
    for (const item of instructions) list.append(element('li',item));
    slot.append(list);
  }
  if(next?.requiredEvidence.length) {
    const ul=element('ul','','review-list');
    for(const row of next.requiredEvidence) {
      const label=direct&&row.key==='run_id'?'本组开发机任务 ID 或已核实的训练记录':row.label;
      const recorded=Boolean(report.resume.evidence[row.key]);
      ul.append(element('li',label+(recorded?' ✓':'')));
    }
    slot.append(element('div','本步需要完成','route-heading'),ul);
    // Allow direct recording both in suggested mode AND when browsing a stage from the timeline.
    if(!next.actions&&!['gamma_demo','gamma_trial'].includes(next.stageId)) {
      const actionVerb=next.stageId==='intro'?'写下我的观察目标':'填写本步记录';
      footer.append(button(actionVerb,()=>editEvidence(next.title,next.requiredEvidence.map(x=>x.key)),next.entry?'ghost':'primary'));
    }
  }
  if(browsing) {
    if(next?.entry&&!$('step-workspace').contains($(next.entry.section))) {
      footer.prepend(button(next.entry.label,()=>showPanel(next.entry.section),'plain'));
    }
    if(['train','check_run','break'].includes(next.stageId)) {
      footer.append(button(direct?'记录原任务':'记录 RoboGO Run',editRun,'ghost'));
    }
    if(next && next.stageId!=='route') footer.append(button('复制给 Studio 助手',async()=>{
      try {
        await navigator.clipboard.writeText(displayHelp+(next.tool?'\n优先使用实际可用的工具：'+next.tool:'')+'\n请给出本组真实回执。');
        notify('已复制本步指令，可直接粘贴到左侧 Studio 对话发送');
        reportUiEvent('prompt_copied','复制步骤指令：'+next.title,next.stageId);
      } catch {notify('无法访问剪贴板，可选中文案复制。');}
    },'plain'));
    renderRoutes();
    return;
  }
  if(next?.entry&&!$('step-workspace').contains($(next.entry.section))) {
    footer.prepend(button(next.entry.label,()=>showPanel(next.entry.section),'plain'));
  }
  if(next?.stageId==='connect'&&report.resume.camera) footer.append(button('定位原始 ISP',()=>showPanel('camera-isp'),'plain'));
  if(next?.stageId==='baseline'&&next.requiredEvidence.some(x=>x.key==='baseline_raw')) {
    footer.append(button('登记 RAW 实采受阻',()=>editEvidence('记录 RAW 样例和实采缺口',['baseline_raw_sample']),'plain'));
  }
  if(['data','check_run','train','break'].includes(next?.stageId)) {
    if(!direct) footer.append(roboGoLink(report.training.source==='robogo'?report.training.receipt:undefined));
    if(!direct||next.stageId!=='data') footer.append(button(direct?'记录原任务':'记录 RoboGO Run',editRun,next.stageId==='check_run'?'primary':'ghost'));
  }
  if(['data','train'].includes(next?.stageId)&&!report.training.id&&!roboGoStatus.uncertainTraining) {
    footer.append(button(direct?'入口未就绪，先做 ISP':'跳过本组训练',()=>openDialog('先继续相机与 ISP',[
      element('p','继续相机和 ISP 步骤。到分流时，可使用课程预置模型或记录讲师演示。'),
    ],()=>save({blockers:{[direct?'devmachine_unavailable':'training_image_unavailable']:'本组暂缓启动训练，分流时按实际产物选择。'}},
      '已跳过训练，继续当前课堂步骤'),'跳过训练'),'plain'));
  }
  if(next?.stageId==='await_route') footer.append(backupButton());
  if(['resolve_blocker','recovery'].includes(next?.kind)) footer.append(button('更新异常记录',editBlockers,'primary'));
  if(next && next.stageId!=='route') footer.append(button('复制给 Studio 助手',async()=>{
    try {
      await navigator.clipboard.writeText(displayHelp+(next.tool?'\n优先使用实际可用的工具：'+next.tool:'')+'\n请给出本组真实回执。');
      notify('已复制本步指令，可直接粘贴到左侧 Studio 对话发送');
      reportUiEvent('prompt_copied','复制步骤指令：'+next.title,next.stageId);
    } catch {notify('无法访问剪贴板，可选中文案复制。');}
  },'plain'));
  renderRoutes();
}
$('step-back-recommended').onclick=()=>{
  selectStage(undefined);
  $('step-title').tabIndex=-1;
  $('step-title').focus({preventScroll:true});
};

function renderWorkspace() {
  const next=viewedStage?viewedStep():report.nextStep;
  const primary=$('step-workspace');
  const tools=$('tool-panels');
  const selected=[...(activePanels[next?.stageId]??(next?.entry?[next.entry.section]:next?[]:['delivery']))];
  if(viewedStage==='deploy') selected.push('training','board');
  if(next?.stageId==='formats') selected.unshift('calibration-demo','calibration-workbench','isp-demo');
  if(viewedStage==='break') selected.push('training');
  if(next?.stageId==='connect'&&report.resume.camera) selected.push('camera-capture','camera-isp');
  if(selected.includes('camera-capture')&&!report.resume.camera) selected.unshift('camera');
  const uniqueSelected=[...new Set(selected)];
  for(const panel of toolPanels) {
    if(uniqueSelected.includes(panel.id)) {
      delete panel.dataset.tabHidden;
      continue;
    }
    const following=toolPanels.slice(toolPanels.indexOf(panel)+1).find(item=>item.parentElement===tools);
    if(panel.parentElement!==tools) tools.insertBefore(panel,following??null);
  }
  for(const [index,id] of uniqueSelected.entries()) {
    const panel=$(id);
    if(panel&&primary.children[index]!==panel) primary.insertBefore(panel,primary.children[index]??null);
  }
  primary.classList.toggle('connect-panels',next?.stageId==='connect');
  $('isp-title').textContent=next?.stageId==='connect'?'保存期初 ISP':'ISP 调参 · 两轮 Gamma 与单项练习';
  renderToolTabs();
}
function renderParallelTraining() {
  const training=report?.training;
  if(!training) return;
  const elapsed=report.resume.elapsedMinutes;
  const panel=$('parallel-training');
  panel.hidden=Boolean(practiceReturnUrl)||!training.id||!['submitted','queued','running'].includes(training.state);
  if(panel.hidden) return;
  $('parallel-training-title').textContent=(training.id?'RoboGO 原 Run':'RoboGO 训练')+' · '+(runStatus[training.state]??'待核对');
  if(training.source==='external') $('parallel-training-title').textContent=(direct?'本组开发机任务':'本组外部训练')+' · '+(runStatus[training.state]??'待核对');
  const last=training.checkedAtMinute===undefined?'': '最近核对 '+formatted(training.checkedAtMinute);
  const cutoff=elapsed>=training.deployAt?'已到分流时间':'部署分流 '+formatted(training.deployAt);
  $('parallel-training-detail').textContent=[roboGoNote||last,cutoff].filter(Boolean).join(' · ');
  $('parallel-training-open').textContent=training.id?'查看训练与量化':'查看训练条件';
  $('parallel-training-isp').hidden=!(training.id&&['submitted','queued','running'].includes(training.state));
}
function renderDeliveryChecklist() {
  if(!report) return;
  const summary=ispPanel.evidenceIndex();
  const path=report.routing.selected;
  const {evidence}=report.resume;
  const target=path==='B'?evidence.preset_target_result:evidence.target_result;
  const model=path==='B'?presetModelHash(evidence.preset_model):normalizedModelHash(evidence.x5_model_hash);
  const currentProof=Boolean(model&&boardProof?.receipt.modelSha256===model&&
    (path==='A'||path==='B')&&boardProof.path===path);
  const demoRecorded=Boolean(path==='C'&&evidence.demo_reference);
  const demoWithoutDevice=Boolean(path==='C'&&!evidence.original_snapshot&&evidence.device_unused);
  const restored=summary.restored||Boolean(evidence.restoration_and_release)||demoWithoutDevice;
  const rows=[
    ...(path!=='C'||evidence.original_snapshot||summary.rounds?[['两轮 Gamma 实拍与回读',summary.rounds===2,summary.rounds+' / 2 轮已齐备',
      summary.rounds<2?button('去 ISP 面板',()=>showPanel('camera-isp'),'plain'):null]]:[]),
    [path==='C'?'讲师演示':'板端检测',demoRecorded||Boolean(currentProof&&target&&target!=='未验证'),path==='C'?
      (demoRecorded?'已记录演示来源':'等待演示来源'):currentProof?
        (target&&target!=='未验证'?target:'已有板端回执，待记录目标判定'):'等待本组板端回执',null],
    ['期初 ISP 恢复与停流',restored,
      summary.restored?'独立回读一致，已停止采流':evidence.restoration_and_release?'已登记恢复回执':
        demoWithoutDevice?'已记录本组未启用设备':'等待恢复与停流',
      !restored?button('去恢复并停流',()=>showPanel('camera-isp'),'plain'):null],
  ];
  $('delivery-checklist').replaceChildren(...rows.map(([title,complete,detail,action])=>{
    const row=element('li');
    const right=element('div','','delivery-checklist-right');
    right.append(element('span',detail,complete?'evidence-ready':''));
    if(action) right.append(action);
    row.append(element('strong',title),right);
    return row;
  }));
}
function removeAttachment(index) {
  const removed=files[index];
  if(!removed) return;
  files=files.filter((_,i)=>i!==index);
  for(const [frameId,entry] of attachedCameraEvidence.entries()) {
    if(entry.file===removed) attachedCameraEvidence.delete(frameId);
  }
  render();
  notify('已移除附件：'+removed.name);
}
function render() {
  report=derive();
  const current=minute();
  lastMinute=current;
  $('clock-value').textContent=current===undefined?'未开始':(state.manual?'固定 · ':'')+formatted(current);
  $('clock-meta').textContent='课堂进度 · '+(state.startClock||plan.referenceStart)+' 开场';
  $('start').textContent=state.anchor!==null?'计时中':state.manual?'恢复计时':current===undefined?'开始计时':'继续计时';
  $('start').disabled=state.anchor!==null;
  renderWorkspace();
  renderTimeline();
  renderStep();
  renderEntryChoice();
  if(!practiceReturnUrl) {
    cameraPanel.render();
    calibrationPanel.syncBinding();
    preflightPanel.syncBinding();
    ispPanel.syncBinding();
    capturePanel.syncBinding();
    renderComparison();
    renderDetection();
    boardPanel.syncModel();boardPanel.render();
    renderToolTabs();
  }
  $('training-state').textContent=direct&&report.training.state==='not_submitted'?'待启动':runStatus[report.training.state]??'待检查';
  $('training-state').className='status-tag'+(['failed','missed'].includes(report.training.state)?' blocked':report.training.state==='artifact_ready'?' ok':'');
  $('training-help').textContent=report.training.instruction;
  $('run-edit').textContent=report.training.id?'更新原任务状态':direct?'登记已有任务':'记录已有 Run';
  const training=$('training-detail');
  training.replaceChildren();
  if(report.training.id) training.append(element('span',(report.training.source==='external'?'外部训练':report.training.source==='robogo'?'RoboGO 原 Run':'来源待核对')+' · '+report.training.id,'run-ref'),
    button('补充模型与 PTQ 回执',()=>editEvidence('补充本人模型与 PTQ',steps.quantize.fields,false),'plain'));
  if(report.resume.run?.modelSha256) training.append(element('p','原 Run 的 X5 INT8 SHA-256 · '+report.resume.run.modelSha256,'run-ref'));
  if(trainingEvidence?.modelSha256&&report.resume.evidence.x5_model_hash==='sha256:'+trainingEvidence.modelSha256) {
    training.append(element('p',`${trainingEvidence.dataset} · ${trainingEvidence.device} · ${trainingEvidence.epochs}/${trainingEvidence.requestedEpochs} 轮`,'last-checked'));
  }
  if(report.training.checkedAtMinute!==undefined) training.append(element('small','最近核对 · '+formatted(report.training.checkedAtMinute),'last-checked'));
  if(report.training.etaMinute!==undefined) training.append(element('small','预计完成 · '+formatted(report.training.etaMinute),'last-checked'));
  const preflight=$('training-preflight');
  const cutoff=formatted(plan.deadlines.deployAt);
  const checkpoint=formatted(plan.deadlines.runCheckpoint);
  const preflightMessages={due:checkpoint+' 预检到点，请核对原任务，记录状态和预计完成时间。可以接着做当前 ISP。',
    checked:'已记录 '+checkpoint+' 预查。继续本组 ISP，'+cutoff+' 开放分流。',
    prepare_backup:'本组产物预计赶不上 '+cutoff+'，或原任务未受理／失败。现在登记预置模型或讲师演示。'};
  preflight.hidden=!report.training.preflight;
  preflight.replaceChildren();
  if(!preflight.hidden) {
    const actions=element('div','','button-row');
    if(report.training.id) {
      if(!direct||report.training.source==='robogo') actions.append(roboGoLink(report.training.receipt,'plain'));
      actions.append(button('更新原任务状态',editRun));
    }
    if(report.training.preflight==='prepare_backup') actions.append(backupButton());
    preflight.append(element('p',preflightMessages[report.training.preflight]),actions);
  }
  const {submitStart,submitBy,checkpointAt,deployAt}=report.training;
  $('milestones').replaceChildren(...[[formatted(submitStart)+'–'+formatted(submitBy),direct?'启动一次':'分批提交'],
    [formatted(checkpointAt),'助教预检'],[formatted(deployAt),'分流与部署']].map(([time,label])=>{
    const entry=element('div');entry.append(element('strong',time),element('span',label));return entry;
  }));
  $('evidence-count').textContent=Object.keys(report.resume.evidence).length+' 项记录';
  $('delivery-help').textContent=report.completion.lessonEvidenceComplete
    ?'所有课堂核心记录已齐备，下载 ZIP 成果包并解压核对即可。'
    :'可随时导出当前进度与附件，未完成的环节会在手册中标明。';
  const assets=$('attachments');
  assets.replaceChildren(...files.map((file,index)=>{
    const item=element('li','','attachment-item');
    item.append(element('span',file.name+' · '+Math.max(1,Math.round(file.size/1024))+' KB'),
      button('移除',()=>removeAttachment(index),'plain'));
    return item;
  }));
  const review=$('review');
  const summary=element('ul','','review-list');
  for(const [k,v] of Object.entries(report.resume.evidence)) {
    const label=direct&&k==='run_id'?'本组开发机任务 ID 或已核实的训练记录':labels[k];
    summary.append(element('li',label+' · '+v));
  }
  review.replaceChildren(button('更新异常排查记录',editBlockers),summary.childElementCount?summary:element('p','暂未填写课堂记录。','action-copy'));
  renderRoboGo();
  renderParallelTraining();
  renderDeliveryChecklist();
}
$('parallel-training-open').onclick=()=>showPanel('training');
$('parallel-training-isp').onclick=()=>showPanel(report.resume.camera?'camera-isp':'camera');
$('run-edit').onclick=editRun;
$('read-training').onclick=readExternalTraining;
$('start').onclick=()=>{
  if(importingProgress||state.anchor!==null) return;
  const elapsed=minute()??0;
  state.anchor=Date.now()-elapsed*60000;
  state.manual=false;
  save({elapsedMinutes:elapsed},elapsed?'已恢复课堂实时计时':'课堂计时已开始');
};
$('clock-config').onclick=()=>{
  const startField=field('startClock','本场实际开场时刻（如上午 09:30、下午 14:00）',{type:'time',value:state.startClock||plan.referenceStart,required:true});
  const stageField=field('stagePreset','按环节快速定位（可选）',{value:'',required:false,options:[
    ['','保持下方分钟数'],
    ...plan.schedule.map(s=>[String(s.start),`${formatted(s.start)} · ${s.topic}（第 ${s.start} 分钟）`]),
  ]});
  const minuteField=field('minute','开场后经过的分钟（0–180）',{type:'number',max:180,value:minute()??0});
  const modeField=field('mode','计时方式',{value:state.manual?'rehearsal':'live',options:[
    ['live','从当前进度继续实时计时（推荐）'],
    ['rehearsal','固定在此刻用于彩排演示（暂停走时）'],
  ]});
  stageField.querySelector('select').onchange=event=>{
    if(event.currentTarget.value!=='') minuteField.querySelector('input').value=event.currentTarget.value;
  };
  openDialog('校准课堂时间与开场时刻',[startField,stageField,minuteField,modeField],data=>{
    if(importingProgress) return;
    const n=Math.max(0,Math.min(180,Number(data.minute)));
    const nextStart=/^\d{1,2}:\d{2}$/.test(data.startClock)?data.startClock:plan.referenceStart;
    state.startClock=nextStart===plan.referenceStart?null:nextStart;
    const run=report.resume.run;
    const adjusted=run?.checkedAtMinute!==undefined && run.checkedAtMinute>n
      ?Object.fromEntries(Object.entries(run).filter(([prop])=>prop!=='checkedAtMinute')):run;
    if(data.mode==='rehearsal') {
      state.anchor=null;state.manual=true;
    } else {
      state.anchor=Date.now()-n*60000;state.manual=false;
    }
    save({elapsedMinutes:n,...(adjusted?{run:adjusted}:{})},data.mode==='rehearsal'?'已固定到彩排时刻':'已校准课堂时间并继续计时');
  },'应用时间');
};
$('import').onclick=()=>$('progress-file').click();
$('progress-file').onchange=async event=>{
  const file=event.target.files[0];event.target.value='';
  if(importingProgress||!file) return;
  if(file.size>1024*1024) {notify('请选择小于 1 MB 的进度 JSON。');return;}
  const control=$('import');
  importingProgress=true;
  control.disabled=true;
  control.textContent='正在导入…';
  updates++;
  try {
    let proposed;
    try {
      const input=JSON.parse(await file.text());
      proposed=guideCourse(plan,input.resume??input).resume;
    } catch {
      notify('无法读取进度。请选择工作台导出的进度 JSON 或工具的原始 JSON。');
      return;
    }
    await updateQueue;
    const accepted=await writeSession(proposed,[],true,AbortSignal.timeout(10000));
    if(!accepted.resume||!Number.isInteger(accepted.revision)||accepted.revision<sessionRevision) {
      throw new Error('session_update_unconfirmed');
    }
    state={resume:accepted.resume,anchor:null,manual:accepted.resume.elapsedMinutes!==undefined,startClock:state.startClock};
    files=[];
    attachedCameraEvidence.clear();
    trainingEvidence=undefined;boardProof=undefined;
    for(const photo of Object.values(photos)) URL.revokeObjectURL(photo.url);
    photos={};blindOrder=undefined;revealed=false;comparisonReadback=undefined;
    applySession(accepted);
    notify('已导入实验进度');
  } catch(error) {
    const guidance={
      camera_capture_busy:'请先在原实验完成采集、检测或 ISP 恢复，再导入其他相机的进度。',
      run_receipt_mismatch:'导入文件里的 Run 与当前实验的原训练任务不一致。请选用当前实验的进度文件。',
      station_inactive:'请打开当前实验，再导入进度。',
      route_not_open:'导入的分流路径与当前课堂时间不符。请核对课程配置。',
      practice_hardware_unavailable:'请回到课堂实验导入带设备或训练记录的进度。',
    };
    notify(guidance[error.message]?'进度未导入。原实验已保留。'+guidance[error.message]:
      '暂时无法确认进度导入结果。此窗口保留了原进度，请刷新核对后再试。');
  } finally {
    updates--;
    importingProgress=false;
    control.disabled=false;
    control.textContent='导入进度';
    cameraPanel.syncBinding();
  }
};
function download(blob,name) {
  const url=URL.createObjectURL(blob);
  const a=element('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
$('resume').onclick=()=>download(new Blob([JSON.stringify({resume:report.resume},null,2)],{type:'application/json'}),'视觉-Pipeline-接续进度.json');
$('attach').onclick=()=>$('evidence-file').click();
$('evidence-file').onchange=event=>{
  const next=[...files,...event.target.files];event.target.value='';
  if(next.length>32||next.reduce((n,f)=>n+f.size,0)>128*1024*1024) {notify('成果包最多添加 32 个文件，总大小 128 MB。');return;}
  files=next;render();
};
$('export').onclick=async()=>{
  const pending=$('export');pending.disabled=true;
  const snapshot=report;
  const comparison=photos.original&&photos.candidate?{...photos,readback:comparisonReadback}:undefined;
  const encode=s=>new TextEncoder().encode(s);
  try {
    const ispEvidence=await ispPanel.evidence();
    const capturedFiles=[...files,...(ispEvidence?.files??[])];
    const artifacts=[],entries=[];
    for(const [i,file] of capturedFiles.entries()) {
      const bytes=new Uint8Array(await file.arrayBuffer());
      const safe=file.name.replace(/[^\p{L}\p{N}. _-]/gu,'_').replace(/^\.+/,'').slice(-96)||'evidence';
      const path='attachments/'+(i+1)+'-'+safe;
      const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
      artifacts.push({path,bytes:bytes.length,sha256});
      entries.push([path,bytes]);
    }
    const cameraEvidence=[...attachedCameraEvidence.values()].map(entry=>({experimentId:entry.experimentId,frame:entry.frame,
      ...(entry.readback?{readback:entry.readback}:{})}));
    const meta={schema:'rdk.vision-workshop-delivery.v1',exportedAt:new Date().toISOString(),generatedFrom:practiceReturnUrl?'classroom_practice':'learner_record',clockMode:state.manual?'rehearsal':'observed_or_unstarted',
      path:snapshot.routing.selected,completion:snapshot.completion,artifacts,resume:snapshot.resume};
    const cameraPreflight=preflightPanel.receipt();
    if(cameraPreflight) meta.cameraPreflight=cameraPreflight;
    if(ispEvidence) meta.ispSession=ispEvidence.receipt;
    if(cameraEvidence.length) meta.cameraEvidence=cameraEvidence;
    if(trainingEvidence?.modelSha256&&snapshot.resume.evidence.x5_model_hash==='sha256:'+trainingEvidence.modelSha256) meta.trainingEvidence=trainingEvidence;
    if(boardProof) meta.boardEvidence=boardProof.receipt;
    if(comparison) {
      const findPhoto=photo=>artifacts[capturedFiles.indexOf(photo.file)]?.path??artifacts.find(item=>item.sha256===photo.sha256)?.path;
      const original=findPhoto(comparison.original);
      const candidate=findPhoto(comparison.candidate);
      if(original&&candidate) meta.gammaComparison={original,candidate,readback:comparison.readback??null};
    }
    const handbookLabel=key=>direct&&key==='run_id'?'本组开发机任务 ID 或已核实的训练记录':labels[key];
    const gammaRounds=meta.ispSession?.rounds??[];
    const notes=['# 视觉 Pipeline 个人手册','','完成路径 · '+(meta.path??'待选择'),
      '课程记录 · '+(snapshot.completion.lessonEvidenceComplete?'本组出具了所需回执':'还有待完成项'),
      '实际附件 · '+artifacts.length,
      ...(gammaRounds.length?['','## Gamma 两轮记录','',
        ...gammaRounds.map(round=>'- 第 '+round.number+' 轮 · '+(round.goal??'旧版记录')+' · '+
          (round.decision?(round.decision.choice==='keep'?'保留调整':'恢复原值')+' · '+round.decision.reason:'待记录取舍'))]:[]),
      ...(meta.ispSession?.adjustments?.length?['','## 学员单项 ISP 实验','',
        ...meta.ispSession.adjustments.map(item=>'- 第 '+item.number+' 次 · '+item.label+' · '+
          (item.after?item.beforeValue+' → '+item.afterValue+' '+item.unit:'实拍或回读待补')+' · '+
          (item.decision?(item.decision.choice==='keep'?'保留':'恢复')+'：'+item.decision.reason:'取舍待记录')+
          (item.restorationReadback?' · 恢复已回读':''))]:[]),
      ...(meta.ispSession?.exposure?.after?['','## 讲师现场曝光对照','',
        '- 曝光时间 · '+(meta.ispSession.exposure.beforeUs/1000).toFixed(3)+' ms → '+(meta.ispSession.exposure.afterUs/1000).toFixed(3)+' ms',
        '- 模拟增益 · '+meta.ispSession.exposure.gain.toFixed(3)+'×',
        '- 期初 ISP · '+(meta.ispSession.exposure.restorationReadback?'回读已核对':'待恢复核对')]:[]),
      '','## 已有记录','',
      ...Object.entries(snapshot.resume.evidence).map(([k,v])=>'- '+handbookLabel(k)+'：'+v),
      '','## 待完成与阻塞','',...snapshot.completion.unfinished.map(v=>'- '+v),
      ...Object.values(snapshot.resume.blockers).map(v=>'- '+v),
      ...(snapshot.nextStep?['- 下一步：'+snapshot.nextStep.instruction]:[]),''];
    download(storedZip([['manifest.json',encode(JSON.stringify(meta,null,2))],
      ['resume.json',encode(JSON.stringify({resume:snapshot.resume},null,2))],
      ['handbook.md',encode(notes.join('\n'))],...entries]),practiceReturnUrl?'视觉-Pipeline-练习成果.zip':'视觉-Pipeline-个人成果.zip');
    reportUiEvent('export_downloaded','导出个人成果 ZIP（'+artifacts.length+' 个附件）','deliver');
    notify('已生成成果包。请打开 ZIP 核对文件。');
  } catch {notify('成果包生成失败，请检查附件。');}
  finally {pending.disabled=false;}
};
if(practiceReturnUrl) {
  document.body.classList.add('is-practice');
  $('practice-content').hidden=false;
  const gamma=$('practice-gamma'), note=$('practice-observation');
  const scenesWrap=$('practice-scenes'), presetsWrap=$('practice-presets');
  const stage=createCompareStage({element,button,defaultMode:'split',showHistogram:true,showLoupe:true});
  $('practice-stage').replaceChildren(stage.root);

  const fallbackScene={
    id:'chart',title:'课堂合成测试卡 · Gamma 练习',shortTitle:'合成测试卡（默认）',
    source:'synthetic_course_chart',badge:'合成测试卡 · 无需相机',
    description:'拖动滑块与卷帘对比不同 Gamma（0.55–1.45）对暗部笔画、背景细纹与亮部阶梯的影响；也可以在 Studio 对话里说「把课程示例图的 Gamma 调到 0.80」或「看 24 色卡示例」。',
    placeholder:'例如：Gamma 0.80 下左侧暗部笔画更清楚，同时右上高光阶梯依然可分辨。',
    recommendedGamma:0.80,captureSummary:'课堂标准合成测试卡（暗部文字 + 灰阶阶梯 + 细纹）',
    ext:'png',prefix:'/isp-example/',
  };
  let scenes=[fallbackScene];
  let currentScene=fallbackScene;
  let sceneButtons=[];
  let practiceMode='lab'; // 'lab' | 'gamma'

  // Live 11-parameter Linear-Light Canvas ISP Lab state (bit-exact with Node MCP engine + bidirectional sync)
  const labInputs={
    exposureEv:$('lab-ev'),shadows:$('lab-shadows'),highlights:$('lab-highlights'),
    gamma:$('lab-gamma'),brightness:$('lab-bright'),contrast:$('lab-contrast'),
    saturation:$('lab-sat'),wbShift:$('lab-wb'),wbTint:$('lab-tint'),denoise:$('lab-denoise'),
    sharpness:$('lab-sharp'),
  };
  const labCanvasBefore=document.createElement('canvas');
  const labCanvasAfter=document.createElement('canvas');
  let labSourceData=null;
  let labOutputData=null;
  let labSceneLoadedId='';
  let labLoadSeq=0;
  let suppressUiSync=false;
  let uiSyncTimer=null;

  const labParams=()=>normalizeIspParams({
    exposureEv:Number(labInputs.exposureEv.value),
    shadows:Number(labInputs.shadows.value),
    highlights:Number(labInputs.highlights.value),
    gamma:Number(labInputs.gamma.value),
    brightness:Number(labInputs.brightness.value),
    contrast:Number(labInputs.contrast.value),
    saturation:Number(labInputs.saturation.value),
    wbShift:Number(labInputs.wbShift.value),
    wbTint:Number(labInputs.wbTint.value),
    denoise:Number(labInputs.denoise.value),
    sharpness:Number(labInputs.sharpness.value),
  });
  const setLabParams=raw=>{
    const p=normalizeIspParams(raw??{});
    labInputs.exposureEv.value=String(p.exposureEv);
    labInputs.shadows.value=String(p.shadows);
    labInputs.highlights.value=String(p.highlights);
    labInputs.gamma.value=String(p.gamma);
    labInputs.brightness.value=String(p.brightness);
    labInputs.contrast.value=String(p.contrast);
    labInputs.saturation.value=String(p.saturation);
    labInputs.wbShift.value=String(p.wbShift);
    labInputs.wbTint.value=String(p.wbTint);
    labInputs.denoise.value=String(p.denoise);
    labInputs.sharpness.value=String(p.sharpness);
  };
  const updateUndoButton=canUndo=>{
    const btn=$('practice-lab-undo');
    if(btn) btn.disabled=!canUndo;
  };

  // Objective measurement: regions marked on the picture, judged against acceptance lines.
  const MEASURE_LABEL={neutral:'中性区',snr:'平坦区',edge:'刀口',chart:'色卡'};
  const emptyMeasureRegions=()=>({neutral:[],snr:[],edge:[],chart:[]});
  const MEASURE_FORMAT={
    castDeltaE2000:value=>value.toFixed(2),
    snrDb:value=>value.toFixed(1)+' dB',
    edgeCyclesPerPixel:value=>value.toFixed(3),
    chartMeanDeltaE2000:value=>value.toFixed(2),
    clippedHighPct:value=>value.toFixed(2)+'%',
    clippedLowPct:value=>value.toFixed(2)+'%',
  };
  let measureRegions=emptyMeasureRegions();
  // What the last measurement read; the committed rounds behind each table row; and two ways of
  // looking at the result that change nothing in it: an amplified difference and a gain heatmap.
  let lastMeasured=null;
  let trendHistory={};
  let trendCommitPending=false;
  let trendLastSig='';
  let labAmplify=1;
  let labShowGainMap=false;
  const labCanvasShow=document.createElement('canvas');
  const escapeHtml=value=>String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  // The spatial colour correction of the current version, as the chat tool fitted it from neutral patches.
  let labShading=null;
  const renderShadingState=()=>{
    const tag=$('shading-state');
    const clear=$('shading-clear');
    if(!tag||!clear) return;
    const mapBtn=$('shading-map');
    tag.hidden=!labShading;
    clear.hidden=!labShading;
    if(mapBtn) {mapBtn.hidden=!labShading;mapBtn.setAttribute('aria-pressed',String(labShowGainMap));}
    if(!labShading) return;
    const gains=labShading.patches.flatMap(item=>[item.logR,item.logB]);
    const percent=value=>(value>=0?'+':'')+Math.round((Math.pow(2,value)-1)*1000)/10+'%';
    tag.textContent='空间色偏校正 · 按 '+labShading.patches.length+' 块中性区 · '+percent(Math.min(...gains))+' 到 '+percent(Math.max(...gains))+(labShowGainMap?'；热力图：暖色加红、青色减红、蓝加蓝、黄减蓝，满色为 ±25%':'');
  };
  // The gain the correction applies at each place, as a translucent picture under the regions.
  const renderGainMap=()=>{
    const map=labShading&&labShowGainMap?colorShadingGainMap(labShading,48):null;
    if(!map) {stage.setOverlay(null);return;}
    const canvas=document.createElement('canvas');canvas.width=map.cols;canvas.height=map.rows;
    const ctx=canvas.getContext('2d');const img=ctx.createImageData(map.cols,map.rows);
    for(let i=0;i<map.cols*map.rows;i++) {
      const r=Math.max(-1,Math.min(1,map.data[2*i]/map.limit));
      const b=Math.max(-1,Math.min(1,map.data[2*i+1]/map.limit));
      img.data[4*i]=Math.round(128+127*Math.max(0,r)+127*Math.max(0,-b));
      img.data[4*i+1]=Math.round(128+127*Math.max(0,-r)+127*Math.max(0,-b));
      img.data[4*i+2]=Math.round(128+127*Math.max(0,-r)+127*Math.max(0,b));
      img.data[4*i+3]=255;
    }
    ctx.putImageData(img,0,0);
    stage.setOverlay(canvas);
  };
  let measureKind='';
  let measureTimer=null;
  let acceptance={...DEFAULT_ACCEPTANCE};
  try {
    const saved=JSON.parse(localStorage.getItem('rdk-vision-acceptance-v1')||'null');
    if(saved&&typeof saved==='object') acceptance={...acceptance,...normalizeAcceptance(saved)};
  } catch {}
  const measureRegionsArray=()=>Object.entries(measureRegions).flatMap(([kind,list])=>list.map(region=>({...region,kind})));
  const flatRegions=()=>measureRegionsArray().map(({kind,id,x,y,width,height})=>({kind,id,x,y,width,height}));
  // The number a marked region measures, before and now, for its label on the picture.
  const regionMeasureLabel=(kind,id)=>{
    const item=lastMeasured?.items.find(entry=>entry.kind===kind&&entry.id===id);
    if(!item) return null;
    const num=(metric,value)=>value===null||value===undefined?'—':MEASURE_FORMAT[metric](value);
    const pair=(metric,a,b)=>num(metric,a)+' → '+num(metric,b);
    if(!item.ok) return '不可测';
    if(kind==='neutral') return 'ΔE '+pair('castDeltaE2000',item.before.castDeltaE2000,item.after.castDeltaE2000);
    if(kind==='snr') return 'SNR '+pair('snrDb',item.before.y.snrDb,item.after.y.snrDb);
    if(kind==='chart') return '色准 ΔE '+pair('chartMeanDeltaE2000',item.before.all.meanDeltaE2000,item.after.all.meanDeltaE2000);
    return item.before.ok&&item.after.ok?'MTF50 '+pair('edgeCyclesPerPixel',item.before.cyclesPerPixel,item.after.cyclesPerPixel):'刀口不可用';
  };
  const renderRegionOverlays=()=>{
    if(!labSourceData) {stage.setRegions([]);return;}
    const {width,height}=labSourceData;
    stage.setRegions(measureRegionsArray().map(region=>{
      const text=regionMeasureLabel(region.kind,region.id);
      return {...region,label:text?region.id+' · '+text:region.id,x:region.x/width,y:region.y/height,width:region.width/width,height:region.height/height};
    }));
  };
  const syncMeasureButtons=()=>{
    for(const node of document.querySelectorAll('#measure-kind [data-kind]')) {
      const active=node.dataset.kind===measureKind;
      node.className='isp-seg-btn'+(active?' active':'');
      node.setAttribute('aria-pressed',String(active));
    }
    $('measure-clear').disabled=!measureRegionsArray().length;
    $('measure-export').disabled=!labSourceData;
  };
  const setMeasureKind=kind=>{
    measureKind=measureKind===kind?'':kind;
    stage.armRegion(measureKind,drawnRegion);
    $('measure-hint').textContent=measureKind
      ?(measureKind==='chart'?'在图上拖拽框住整张 24 色卡，左上角是第一块；再点一次退出标注':'在图上拖拽框选'+MEASURE_LABEL[measureKind]+'，每类最多两块；再点一次退出标注')
      :'点一类后在图上拖拽框选，区域随调参记录保存';
    syncMeasureButtons();
  };
  function drawnRegion({kind,x,y,width,height}) {
    if(!labSourceData) return;
    const w=labSourceData.width;
    const h=labSourceData.height;
    // Two per kind at most: a third one replaces the older of the two.
    const kept=measureRegions[kind].slice(-1);
    measureRegions[kind]=[...kept,{id:'',x:Math.round(x*w),y:Math.round(y*h),width:Math.max(8,Math.round(width*w)),height:Math.max(8,Math.round(height*h))}]
      .map((region,index)=>({...region,id:MEASURE_LABEL[kind]+' '+(index+1)}));
    measureKind='';
    stage.armRegion('',null);
    $('measure-hint').textContent='点一类后在图上拖拽框选，区域随调参记录保存';
    renderRegionOverlays();
    syncMeasureButtons();
    scheduleMeasure();
    pushPracticeUiState({regions:flatRegions(),regionsSize:[w,h]});
  }
  const adoptRemoteRegions=list=>{
    const next=emptyMeasureRegions();
    for(const region of Array.isArray(list)?list:[]) {
      if(next[region.kind]) next[region.kind].push({id:region.id,x:region.x,y:region.y,width:region.width,height:region.height});
    }
    const incoming=Object.entries(next).flatMap(([kind,items])=>items.map(region=>({kind,...region})));
    if(JSON.stringify(incoming)===JSON.stringify(flatRegions())) return;
    measureRegions=next;
    renderRegionOverlays();
    syncMeasureButtons();
    scheduleMeasure();
  };
  const currentMeasurements=()=>{
    if(!labSourceData||!labOutputData||!labCanvasAfter.width) return null;
    const image=data=>({width:labSourceData.width,height:labSourceData.height,data});
    const spec={tone:[{id:'整幅图'}]};
    for(const [kind,list] of Object.entries(measureRegions)) {
      if(list.length) spec[kind]=list.map(({id,x,y,width,height})=>({id,roi:{x,y,width,height}}));
    }
    const compared=compareMeasurements(image(labSourceData.data),image(labOutputData.data),spec,{source:{width:labSourceData.width,height:labSourceData.height}});
    const rows=judgeMeasurements(compared.items,acceptance);
    return {...compared,rows,...summarizeAcceptance(rows)};
  };
  const renderMeasureResults=()=>{
    const box=$('measure-results');
    const measured=currentMeasurements();
    lastMeasured=measured;
    // One point per committed round, whatever committed it: a button, a released slider or a chat
    // round. The same settings recorded twice in a row are the same round.
    if(trendCommitPending&&measured) {
      trendCommitPending=false;
      const sig=JSON.stringify([labParams(),labShading?labShading.patches:null]);
      if(sig!==trendLastSig) {
        trendLastSig=sig;
        for(const row of measured.rows) {
          if(row.after===null||row.after===undefined) continue;
          const key=[row.kind,row.id,row.metric].join('|');
          const list=trendHistory[key]??[];
          list.push(row.after);
          if(list.length>12) list.shift();
          trendHistory[key]=list;
        }
      }
    }
    renderRegionOverlays();
    if(!measured) {box.hidden=true;box.replaceChildren();return;}
    const verdict={passed:'验收通过',failed:'验收未通过',unjudged:'暂无可判定的项'}[measured.verdict];
    const head=element('div','','isp-measure-head');
    const verdictTag=element('span',verdict,'isp-measure-verdict '+(measured.verdict==='passed'?'is-pass':measured.verdict==='failed'?'is-fail':''));
    verdictTag.dataset.verdict=measured.verdict;
    const countsTag=element('span',`通过 ${measured.counts.passed} · 未通过 ${measured.counts.failed} · 不可判 ${measured.counts.unjudged}`,'isp-measure-counts');
    countsTag.dataset.counts=`${measured.counts.passed}/${measured.counts.failed}/${measured.counts.unjudged}`;
    head.append(
      element('strong','客观测量'),
      verdictTag,
      countsTag,
      element('small','数值基于未校准的 8 位 sRGB，只说明这张图的前后变化；验收线可直接在表格里改。标「仅供参考」的区域含文字或纹理，不参与判定。'),
    );
    const table=element('table','','isp-measure-table');
    const thead=element('thead');
    const hr=element('tr');
    for(const title of ['区域','指标','调前','当前','验收线','结果','趋势']) {
      const th=element('th',title);th.scope='col';hr.append(th);
    }
    thead.append(hr);
    const tbody=element('tbody');
    for(const row of measured.rows) {
      const item=measured.items.find(entry=>entry.kind===row.kind&&entry.id===row.id);
      const tr=element('tr');
      tr.append(element('td',row.id+(item?.note?'（仅供参考）':item?.ok===false?'（不可测）':'')));
      tr.append(element('td',row.label));
      tr.append(element('td',row.before===null||row.before===undefined?'—':MEASURE_FORMAT[row.metric](row.before)));
      tr.append(element('td',row.after===null||row.after===undefined?'—':MEASURE_FORMAT[row.metric](row.after)));
      const limitCell=element('td');
      const input=element('input');input.type='number';input.min='0';input.step='any';input.value=String(row.limit);
      input.setAttribute('aria-label',row.label+' 验收线');
      input.onchange=()=>{
        const value=Number(input.value);
        if(!Number.isFinite(value)||value<0) {input.value=String(row.limit);return;}
        acceptance={...acceptance,[row.metric]:value};
        try {localStorage.setItem('rdk-vision-acceptance-v1',JSON.stringify(acceptance));} catch {}
        scheduleMeasure();
      };
      limitCell.append(input);
      tr.append(limitCell);
      const result=row.passed===null?'不可判':row.passed?'通过':'未通过';
      const resultCell=element('td',result,row.passed===null?'isp-measure-none':row.passed?'isp-measure-pass':'isp-measure-fail');
      if(item?.note) resultCell.title=item.note;
      tr.append(resultCell);
      // The last committed rounds of this row, drawn small; the numbers are in the tooltip.
      const trendCell=element('td');
      const history=trendHistory[[row.kind,row.id,row.metric].join('|')]??[];
      if(history.length>=2) {
        const min=Math.min(...history),max=Math.max(...history),span=max-min||1;
        const points=history.map((value,index)=>`${(index/(history.length-1))*58+1},${16-((value-min)/span)*14}`).join(' ');
        const label='最近 '+history.length+' 轮：'+history.map(value=>MEASURE_FORMAT[row.metric](value)).join('、');
        trendCell.innerHTML='<svg class="isp-trend" viewBox="0 0 60 18" width="60" height="18" role="img" aria-label="'+label+'"><polyline points="'+points+'" fill="none" stroke="#1f2d44" stroke-width="1.5"/><title>'+label+'</title></svg>';
      } else trendCell.textContent='—';
      tr.append(trendCell);
      tbody.append(tr);
    }
    table.append(thead,tbody);
    box.replaceChildren(head,table);
    box.hidden=false;
  };
  const scheduleMeasure=()=>{
    clearTimeout(measureTimer);
    measureTimer=setTimeout(renderMeasureResults,180);
  };
  for(const node of document.querySelectorAll('#measure-kind [data-kind]')) node.onclick=()=>setMeasureKind(node.dataset.kind);
  $('shading-clear').onclick=()=>{
    labShading=null;
    renderLabFrame(true);
    notify('已撤掉空间色偏校正，回到整幅白平衡。');
  };
  $('measure-clear').onclick=()=>{
    measureRegions=emptyMeasureRegions();
    renderRegionOverlays();
    syncMeasureButtons();
    scheduleMeasure();
    pushPracticeUiState({regions:[],...(labSourceData?{regionsSize:[labSourceData.width,labSourceData.height]}:{})});
  };
  $('measure-export').onclick=()=>{
    const measured=currentMeasurements();
    if(!measured) return;
    const params=labParams();
    const report={
      schema:'rdk.vision-iq-round-report.v1',
      generatedAt:new Date().toISOString(),
      source:currentScene.source,
      scene:currentScene.id,
      dimensions:{rendered:[labSourceData.width,labSourceData.height]},
      parameters:params,
      parameterSummary:formatIspParamSummary(params),
      regions:measureRegionsArray(),
      objective:{
        basis:'未校准的 8 位 sRGB；只说明这张图的前后变化，不代表相机硬件指标',
        items:measured.items,
        regressions:measured.regressions,
        acceptance:{thresholds:{...acceptance},rows:measured.rows,verdict:measured.verdict,counts:measured.counts},
      },
    };
    download(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}),'画质客观测量报告-'+new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')+'.json');
    notify('已导出客观测量报告。');
  };

  // Looking aids. They change what is shown, never what is measured or saved.
  const syncAmplifyButtons=()=>{
    for(const node of document.querySelectorAll('#diff-amplify [data-factor]')) {
      const active=Number(node.dataset.factor)===labAmplify;
      node.className='isp-seg-btn'+(active?' active':'');
      node.setAttribute('aria-pressed',String(active));
    }
  };
  for(const node of document.querySelectorAll('#diff-amplify [data-factor]')) {
    node.onclick=()=>{labAmplify=Number(node.dataset.factor);syncAmplifyButtons();renderLabFrame(false);};
  }
  syncAmplifyButtons();
  $('shading-map').onclick=()=>{labShowGainMap=!labShowGainMap;renderLabFrame(false);};

  // A printable report: what the table says, with the two pictures and the parameters.
  const reportHtml=()=>{
    const measured=lastMeasured;
    const verdict={passed:'验收通过',failed:'验收未通过',unjudged:'暂无可判定的项'}[measured.verdict];
    const fmt=(metric,value)=>value===null||value===undefined?'—':MEASURE_FORMAT[metric](value);
    const result=row=>row.passed===null?'不可判':row.passed?'通过':'未通过';
    const rows=measured.rows.map(row=>'<tr><td>'+escapeHtml(row.id)+'</td><td>'+escapeHtml(row.label)+'</td><td>'+fmt(row.metric,row.before)+'</td><td>'+fmt(row.metric,row.after)+'</td><td>'+row.limit+'</td><td>'+result(row)+'</td></tr>').join('');
    return '<h1 id="report-print-title">画质客观测量报告</h1>'
      +'<p class="isp-report-meta">'+escapeHtml(currentScene.title)+' · '+escapeHtml(new Date().toLocaleString('zh-CN'))+'<br>'+escapeHtml(formatIspParamSummary(labParams())+(labShading?' + 空间色偏校正':''))+'</p>'
      +'<div class="isp-report-cards"><div><small>验收判定</small><strong>'+verdict+'</strong></div><div><small>通过</small><strong>'+measured.counts.passed+'</strong></div><div><small>未通过</small><strong>'+measured.counts.failed+'</strong></div><div><small>不可判</small><strong>'+measured.counts.unjudged+'</strong></div></div>'
      +'<table class="isp-measure-table"><thead><tr><th scope="col">区域</th><th scope="col">指标</th><th scope="col">调前</th><th scope="col">当前</th><th scope="col">验收线</th><th scope="col">结果</th></tr></thead><tbody>'+rows+'</tbody></table>'
      +'<div class="isp-report-images"><figure><figcaption>调前</figcaption><img alt="调前" src="'+labCanvasBefore.toDataURL('image/png')+'"></figure><figure><figcaption>调后</figcaption><img alt="调后" src="'+labCanvasAfter.toDataURL('image/png')+'"></figure></div>'
      +'<p class="isp-report-foot">数值基于未校准的 8 位 sRGB，只说明这张图的前后变化，不代表相机硬件指标。</p>';
  };
  $('report-preview').onclick=()=>{
    if(!lastMeasured) return;
    $('report-print-body').innerHTML=reportHtml();
    $('report-print').showModal();
  };
  $('report-print-close').onclick=()=>$('report-print').close();
  $('report-print-run').onclick=()=>{document.body.classList.add('is-printing-report');window.print();};
  window.addEventListener('afterprint',()=>document.body.classList.remove('is-printing-report'));

  // One-click demonstrations: each loads a picture and applies what the chat tool would do to it.
  const DEMO_SCENES={
    cast:['warm_wb','把偏黄的桌面还原到中性白，亮度保持不变'],
    lowlight:['lowlight','画面偏暗、噪点明显，希望提亮暗部、压噪，同时尽量保留细节和不出现明显偏色'],
    hazy:['hazy','画面发灰有雾感，请去雾'],
  };
  const runSceneDemo=(sceneId,goal)=>{
    const scene=scenes.find(item=>item.id===sceneId);
    if(!scene) return;
    labShading=null;labShowGainMap=false;
    selectScene(scene,false);
    loadLabImageUrl(scene.prefix+'gamma-20.'+scene.ext,scene.id,()=>{
      if(!labSourceData) return;
      const solved=solveAutoIsp(labSourceData.data,labSourceData.width,labSourceData.height,goal,4);
      setLabParams(solved.params);
      renderLabFrame(true);
      notify('一键演示：'+scene.shortTitle+' · AI 自动调参（'+solved.iterations+' 轮闭环）');
    });
  };
  const runShadingDemo=()=>{
    const w=800,h=600;
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d');const img=ctx.createImageData(w,h);
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const o=(y*w+x)*4;
      img.data[o]=Math.round(150*(1.04-(0.1*x)/w));img.data[o+1]=150;img.data[o+2]=Math.round(150*(0.9+(0.22*y)/h));img.data[o+3]=255;
    }
    ctx.putImageData(img,0,0);
    labShading=null;labShowGainMap=true;
    selectCustomImage(canvas.toDataURL('image/png'),'演示 · 角落偏色（合成平场）','白纸应该处处是中性白，但各处偏色不同',false,()=>{
      if(!labSourceData) return;
      const {width,height,data}=labSourceData;
      const patches=[{id:'中性区 1',x:20,y:20,width:100,height:100},{id:'中性区 2',x:680,y:20,width:100,height:100},{id:'中性区 3',x:20,y:480,width:100,height:100},{id:'中性区 4',x:680,y:480,width:100,height:100}];
      const roiOf=patch=>({x:patch.x,y:patch.y,width:patch.width,height:patch.height});
      const readings=patches.map(patch=>measureNeutral({width,height,data},{roi:roiOf(patch)}));
      const total=readings.reduce((sum,reading)=>sum+reading.samples,0);
      const mean=pick=>readings.reduce((sum,reading)=>sum+reading[pick]*reading.samples,0)/total;
      const solved=solveAutoIsp(data,width,height,'白纸应该处处是中性白，各处偏色不同就分别校正，亮度保持不变',4,{neutral:{rgRatio:mean('rgRatio'),bgRatio:mean('bgRatio')}});
      setLabParams(solved.params);
      const centre=(start,size,whole)=>size>=whole*0.98?0:(start+size/2)/whole-0.5;
      const limit=value=>Math.max(-0.32,Math.min(0.32,value));
      let built=null;
      // The gain acts before the tone curve while the residual is read after it: fold the residual back, twice at most.
      for(let pass=0;pass<2;pass++) {
        const after=runLinearIsp(data,width,height,solved.params,4,built??undefined);
        const samples=patches.map(patch=>{
          const reading=measureNeutral({width,height,data:after},{roi:roiOf(patch)});
          return {u:centre(patch.x,patch.width,width),v:centre(patch.y,patch.height,height),logR:-Math.log2(reading.rgRatio),logB:-Math.log2(reading.bgRatio)};
        });
        built=built
          ? {...built,patches:built.patches.map(item=>{const found=samples.find(entry=>Math.hypot(entry.u-item.u,entry.v-item.v)<0.02);return found?{...item,logR:limit(item.logR+found.logR),logB:limit(item.logB+found.logB)}:item;})}
          : buildColorShading(samples);
      }
      labShading=built;
      measureRegions={...emptyMeasureRegions(),neutral:patches};
      renderRegionOverlays();
      renderLabFrame(true);
      pushPracticeUiState({regions:flatRegions(),regionsSize:[width,height]});
      notify('一键演示：角落偏色 · 四块中性区整幅校正后再按各处残余校正，热力图显示各处增益');
    });
  };
  for(const node of document.querySelectorAll('#demo-strip [data-demo]')) {
    node.onclick=()=>{
      const kind=node.dataset.demo;
      // The calibration example lives in the classroom workspace, which the lab page hides: go back to it.
      if(kind==='calibration') {
        if(practiceReturnUrl) {const target=new URL(practiceReturnUrl,location.href);target.searchParams.set('panel','calibration-demo');location.assign(target.href);return;}
        openCalibrationPanel('calibration-demo');return;
      }
      if(kind==='shading') {runShadingDemo();return;}
      const [sceneId,goal]=DEMO_SCENES[kind];
      runSceneDemo(sceneId,goal);
    };
  }
  // A later push replaces an earlier pending one; what only the earlier one carried (regions, an
  // uploaded picture) is kept, so a slider moved right after marking a region cannot drop it.
  let pendingPracticeExtra={};
  const pushPracticeUiState=(extra={})=>{
    if(!key||suppressUiSync) return;
    Object.assign(pendingPracticeExtra,extra);
    clearTimeout(uiSyncTimer);
    uiSyncTimer=setTimeout(async()=>{
      // A sync that goes out is a round the server keeps; the table remembers it too.
      if(practiceMode==='lab') {trendCommitPending=true;scheduleMeasure();}
      const pending=pendingPracticeExtra;
      pendingPracticeExtra={};
      try {
        const body={
          source:'ui',
          mode:practiceMode,
          scene:currentScene.id,
          ...(practiceMode==='gamma'?{gamma:Number(gamma.value)}:{params:labParams()}),
          shading:labShading,
          ...pending,
        };
        const res=await fetch('/practice/sync',{
          method:'POST',
          headers:{'Content-Type':'application/json','X-Workshop-Session':key},
          body:JSON.stringify(body),
        });
        if(res.ok) {
          const data=await res.json();
          if(data?.practice) {
            if(Number.isSafeInteger(data.practice.seq)) lastPracticeSeq=Math.max(lastPracticeSeq,data.practice.seq);
            updateUndoButton(Boolean(data.practice.canUndo));
            if(Array.isArray(data.practice.regions)) adoptRemoteRegions(data.practice.regions);
          }
        }
      } catch {}
    }, pendingPracticeExtra.customImageBase64?30:260);
  };
  const baseLabPresets=[
    {label:'暗部救回',params:{...DEFAULT_ISP_PARAMS,exposureEv:0.7,shadows:52,highlights:-25,gamma:0.72,brightness:2,contrast:1.10,saturation:1.12,denoise:0.30,sharpness:0.40}},
    {label:'逆光 WDR',params:{...DEFAULT_ISP_PARAMS,exposureEv:-0.2,shadows:68,highlights:-75,gamma:0.80,contrast:1.10,saturation:1.12,denoise:0.20,sharpness:0.35}},
    {label:'去灰通透',params:{...DEFAULT_ISP_PARAMS,exposureEv:-0.1,highlights:-10,gamma:1.20,brightness:-18,contrast:1.55,saturation:1.45,wbShift:-4,denoise:0.10,sharpness:0.50}},
    {label:'冷色纠偏',params:{...DEFAULT_ISP_PARAMS,exposureEv:0.1,gamma:0.95,contrast:1.05,saturation:1.10,wbShift:-36,sharpness:0.25}},
    {label:'细节锐化',params:{...DEFAULT_ISP_PARAMS,gamma:0.95,contrast:1.15,saturation:1.25,denoise:0.10,sharpness:1.10}},
    {label:'过锐副作用',params:{...DEFAULT_ISP_PARAMS,gamma:1.00,contrast:1.20,saturation:1.30,sharpness:2.00}},
  ];
  let activeLabPresets=baseLabPresets;
  const syncLabPresets=p=>{
    const wrap=$('practice-lab-presets');
    for(const chip of wrap.querySelectorAll('button')) {
      const preset=activeLabPresets[Number(chip.dataset.presetIndex)];
      const norm=preset?normalizeIspParams(preset.params):null;
      const active=Boolean(norm)&&Object.entries(norm).every(([k,v])=>Math.abs((p[k]??0)-v)<1e-6);
      chip.className='button '+(active?'primary':'ghost');
      chip.setAttribute('aria-pressed',String(active));
    }
  };
  const renderLabPresetButtons=()=>{
    activeLabPresets=currentScene.recommendedLab
      ? [{label:'本场景推荐调法',params:normalizeIspParams(currentScene.recommendedLab)},...baseLabPresets]
      : baseLabPresets;
    $('practice-lab-presets').replaceChildren(...activeLabPresets.map((preset,idx)=>{
      const chip=button(preset.label,()=>{
        setLabParams(preset.params);
        renderLabFrame(true);
      },'ghost');
      chip.dataset.presetIndex=String(idx);
      chip.setAttribute('aria-pressed','false');
      return chip;
    }));
    syncLabPresets(labParams());
  };
  const renderLabReadouts=p=>{
    $('lab-ev-val').textContent=(p.exposureEv>0?'+':'')+p.exposureEv.toFixed(2)+' EV';
    $('lab-shadows-val').textContent=(p.shadows>0?'+':'')+String(p.shadows);
    $('lab-highlights-val').textContent=(p.highlights>0?'+':'')+String(p.highlights);
    $('lab-gamma-val').textContent=p.gamma.toFixed(2);
    $('lab-bright-val').textContent=(p.brightness>0?'+':'')+String(p.brightness);
    $('lab-contrast-val').textContent=p.contrast.toFixed(2);
    $('lab-sat-val').textContent=p.saturation.toFixed(2);
    $('lab-wb-val').textContent=p.wbShift===0?'0 中性':(p.wbShift>0?'+'+p.wbShift+' 暖':String(p.wbShift)+' 冷');
    $('lab-tint-val').textContent=p.wbTint===0?'0 中性':(p.wbTint>0?'+'+p.wbTint+' 偏绿':String(p.wbTint)+' 偏品红');
    $('lab-denoise-val').textContent=p.denoise.toFixed(2);
    $('lab-sharp-val').textContent=p.sharpness.toFixed(2);
    drawToneCurve($('practice-tone-curve'),p);
    syncLabPresets(p);
  };
  const renderLabFrame=(syncMode=false)=>{
    const p=labParams();
    renderLabReadouts(p);
    if(!labSourceData||!labOutputData) return;
    const processed=runLinearIsp(labSourceData.data,labSourceData.width,labSourceData.height,p,4,labShading??undefined);
    labOutputData.data.set(processed);
    labCanvasAfter.getContext('2d').putImageData(labOutputData,0,0);
    const summaryText=formatIspParamSummary(p)+(labShading?' 空间色偏校正':'');
    renderShadingState();
    scheduleMeasure();
    // An amplified difference is for looking only: the measured and saved picture is the real one.
    let shownCanvas=labCanvasAfter;
    let shownMeta='线性 RGB 域 11 参数实时模拟 · 与对话同源';
    if(labAmplify>1) {
      if(labCanvasShow.width!==labCanvasAfter.width||labCanvasShow.height!==labCanvasAfter.height) {
        labCanvasShow.width=labCanvasAfter.width;labCanvasShow.height=labCanvasAfter.height;
      }
      const ctx=labCanvasShow.getContext('2d');
      const img=ctx.createImageData(labCanvasAfter.width,labCanvasAfter.height);
      const base=labSourceData.data,out=labOutputData.data;
      for(let i=0;i<out.length;i+=4) for(let c=0;c<3;c++) img.data[i+c]=Math.max(0,Math.min(255,base[i+c]+(out[i+c]-base[i+c])*labAmplify));
      for(let i=3;i<img.data.length;i+=4) img.data[i]=255;
      ctx.putImageData(img,0,0);
      shownCanvas=labCanvasShow;
      shownMeta='差别放大 ×'+labAmplify+'（调前 + 差值 × '+labAmplify+'）· 仅用于观察，不是调后图';
    }
    stage.setCanvases({
      beforeCanvas:labCanvasBefore,afterCanvas:shownCanvas,
      beforeLabel:'基线 · 原始问题底图',
      afterLabel:'调优 · '+summaryText,
      beforeMeta:currentScene.shortTitle,
      afterMeta:shownMeta,
    });
    renderGainMap();
    if(syncMode&&syncMode!=='drag') trendCommitPending=true;
    if(syncMode) pushPracticeUiState(syncMode==='drag'?{coalesce:true}:{});
  };
  const loadLabImageUrl=(src,id,onLoaded)=>{
    const seq=++labLoadSeq;
    const img=new Image();
    img.onload=()=>{
      if(seq!==labLoadSeq) return;
      const maxW=960;
      const scale=img.naturalWidth>maxW?maxW/img.naturalWidth:1;
      const w=Math.max(2,Math.round(img.naturalWidth*scale));
      const h=Math.max(2,Math.round(img.naturalHeight*scale));
      labCanvasBefore.width=w;labCanvasBefore.height=h;
      labCanvasAfter.width=w;labCanvasAfter.height=h;
      const bctx=labCanvasBefore.getContext('2d',{willReadFrequently:true});
      bctx.drawImage(img,0,0,w,h);
      labSourceData=bctx.getImageData(0,0,w,h);
      labOutputData=bctx.createImageData(w,h);
      labSceneLoadedId=id;
      renderRegionOverlays();
      syncMeasureButtons();
      if(practiceMode==='lab') renderLabFrame(false);
      else if(currentScene.id==='custom') updateGamma();
      if(onLoaded) onLoaded();
    };
    img.src=src;
  };
  const loadLabBase=scene=>loadLabImageUrl(scene.prefix+'gamma-20.'+scene.ext,scene.id);
  let customObjectUrl=null;
  const selectCustomImage=(src,label,goalText='',uploadToBackend=false,onReady=null)=>{
    currentScene={
      id:'custom',title:label||'本地图片 · 11 参数线性 ISP 实验室',shortTitle:label||'本地图片',
      source:'local_image_10param_browser_sim',badge:'本地图片 · 双向实时联动',
      diagnosis:goalText?'当前调优目标：'+goalText:'已载入本地图片，可点「AI 自动诊断调优」或直接在左侧 Studio 对话里让 AI 帮你调这张图。',
      description:'本地图片采用纯 JS 线性 RGB 域 11 参数实时处理，不上传云端、不写板卡。',
      recommendedNote:'提示：上传后可在左侧对话直接说「帮我自动优化右边这张图」或「暗部再提一点、别过曝」。',
      placeholder:'记录本张本地图片的 ISP 调优目标与最终参数取舍。',
      captureSummary:label||'本地导入图片',
      ext:'jpg',prefix:'',
    };
    $('example-title').textContent=currentScene.title;
    $('practice-badge').textContent=currentScene.badge;
    $('practice-desc').textContent=currentScene.description;
    $('practice-diagnosis').hidden=false;
    $('practice-diagnosis').textContent=currentScene.diagnosis;
    $('practice-lab-tip').hidden=false;
    $('practice-lab-tip').textContent=currentScene.recommendedNote;
    $('practice-meta').hidden=false;
    $('practice-meta').textContent=currentScene.captureSummary;
    for(const btn of sceneButtons) {btn.className='button ghost';btn.setAttribute('aria-pressed','false');}
    renderLabPresetButtons();
    setPracticeMode('lab');
    loadLabImageUrl(src,'custom:'+Date.now(),()=>{
      if(uploadToBackend) {
        try {
          // Lossless, so the chat tool measures the same pixels this page measures; only a PNG too
          // large to sync is sent as JPEG.
          const png=labCanvasBefore.toDataURL('image/png');
          const dataUrl=png.length<=4*1024*1024?png:labCanvasBefore.toDataURL('image/jpeg',0.88);
          const b64=dataUrl.split(',')[1];
          if(b64) pushPracticeUiState({customImageBase64:b64,customImageMimeType:dataUrl.startsWith('data:image/png')?'image/png':'image/jpeg',customImageLabel:label});
        } catch {}
      }
      onReady?.();
    });
  };

  renderLabPresetButtons();
  $('practice-lab-auto').onclick=()=>{
    if(!labSourceData) return;
    const solved=solveAutoIsp(labSourceData.data,labSourceData.width,labSourceData.height,'',4);
    setLabParams(solved.params);
    renderLabFrame(true);
    const msg=[
      `AI 自动诊断（${solved.iterations} 轮闭环）：${solved.diagnosedDefects.join('；')}`,
      ...(solved.refinements.length?[`二轮校验：${solved.refinements.join('；')}`]:[]),
    ].join(' · ');
    $('practice-diagnosis').hidden=false;
    $('practice-diagnosis').textContent=msg;
    notify('已完成 2-Pass AI 自动诊断并应用 11 项线性 ISP 参数。');
  };
  $('practice-lab-undo').onclick=async()=>{
    if(!key) return;
    try {
      const res=await fetch('/practice/undo',{method:'POST',headers:{'X-Workshop-Session':key}});
      if(!res.ok) { notify('当前没有可撤销的上一版参数。'); return; }
      const data=await res.json();
      if(data?.practice) void applyRemotePractice(data.practice);
    } catch { notify('撤销失败，请稍后重试。'); }
  };
  $('practice-lab-reset').onclick=()=>{setLabParams({});labShading=null;renderLabFrame(true);};
  $('practice-upload-btn').onclick=()=>$('practice-upload').click();
  $('practice-upload').onchange=event=>{
    const file=event.target.files?.[0];
    if(!file) return;
    if(customObjectUrl) URL.revokeObjectURL(customObjectUrl);
    customObjectUrl=URL.createObjectURL(file);
    setLabParams({});
    trendHistory={};trendCommitPending=false;trendLastSig='';
    selectCustomImage(customObjectUrl,'本地图片 · '+file.name,'',true);
    notify('已载入本地图并同步到工作台，现在可在左侧 Studio 对话直接让 AI 帮你调这张图。');
    event.target.value='';
  };
  $('practice-download-tuned').onclick=()=>{
    if(!labCanvasAfter.width||!labCanvasAfter.height) return;
    labCanvasAfter.toBlob(blob=>{
      if(!blob) return;
      download(blob,'ISP-调优成图-'+currentScene.id+'.jpg');
      notify('已下载当前 11 参数线性 ISP 调优成图。');
    },'image/jpeg',0.92);
  };
  for(const input of Object.values(labInputs)) input.oninput=()=>renderLabFrame('drag');

  const setPracticeMode=nextMode=>{
    practiceMode=nextMode==='lab'?'lab':'gamma';
    const isLab=practiceMode==='lab';
    $('practice-mode-gamma').className='isp-seg-btn'+(!isLab?' active':'');
    $('practice-mode-gamma').setAttribute('aria-pressed',String(!isLab));
    $('practice-mode-lab').className='isp-seg-btn'+(isLab?' active':'');
    $('practice-mode-lab').setAttribute('aria-pressed',String(isLab));
    $('practice-gamma-controls').hidden=isLab;
    $('practice-lab-controls').hidden=!isLab;
    $('practice-mode-tag').textContent=isLab?'前端 11 参数实时像素模拟 · 不写板卡':'单参数 Gamma 实时渲染 · 与对话一致';
    if(isLab) {
      if(currentScene.id!=='custom'&&labSceneLoadedId!==currentScene.id) loadLabBase(currentScene);
      else renderLabFrame();
    } else {
      updateGamma();
    }
  };
  $('practice-mode-gamma').onclick=()=>setPracticeMode('gamma');
  $('practice-mode-lab').onclick=()=>setPracticeMode('lab');

  const draftKeyFor=id=>storageKey+':observation:course-gamma'+(id==='chart'?'':':'+id);
  const updateGamma=()=>{
    const value=Number(gamma.value);
    const idx=Math.round(value*20);
    $('practice-gamma-value').value=value.toFixed(2);
    if(currentScene.id==='custom') {
      if(labSourceData&&labOutputData) {
        const processed=runLinearIsp(labSourceData.data,labSourceData.width,labSourceData.height,normalizeIspParams({gamma:value}),4);
        labOutputData.data.set(processed);
        labCanvasAfter.getContext('2d').putImageData(labOutputData,0,0);
        stage.setCanvases({
          beforeCanvas:labCanvasBefore,afterCanvas:labCanvasAfter,
          beforeLabel:'基线 · Gamma 1.00',
          afterLabel:'候选 · Gamma '+value.toFixed(2),
          beforeMeta:currentScene.shortTitle,
          afterMeta:'本地图片前端精确 Gamma 实时模拟 · 不写板卡',
        });
      }
    } else {
      stage.setImages({
        beforeSrc:currentScene.prefix+'gamma-20.'+currentScene.ext,
        afterSrc:currentScene.prefix+'gamma-'+idx+'.'+currentScene.ext,
        beforeLabel:'基线 · Gamma 1.00',
        afterLabel:'候选 · Gamma '+value.toFixed(2),
        beforeMeta:currentScene.shortTitle,
        afterMeta:currentScene.readbackHash?'回读 '+currentScene.readbackHash.slice(0,12):'离线曲线模拟',
        beforeAlt:currentScene.shortTitle+' · 基线',
        afterAlt:currentScene.shortTitle+' · Gamma '+value.toFixed(2),
      });
    }
    for(const chip of presetsWrap.querySelectorAll('button')) {
      const active=Math.abs(Number(chip.dataset.gamma)-value)<1e-6;
      chip.className='button '+(active?'primary':'ghost');
      chip.setAttribute('aria-pressed',String(active));
    }
  };
  const renderPresets=()=>{
    const values=[
      {g:0.70,label:'0.70 提暗'},
      {g:0.85,label:'0.85 柔亮'},
      {g:1.00,label:'1.00 基线'},
      {g:1.20,label:'1.20 压实'},
      {g:1.35,label:'1.35 高反差'},
    ];
    if(currentScene.recommendedGamma&&!values.some(item=>Math.abs(item.g-currentScene.recommendedGamma)<1e-6)) {
      values.push({g:currentScene.recommendedGamma,label:currentScene.recommendedGamma.toFixed(2)+' 推荐'});
      values.sort((a,b)=>a.g-b.g);
    }
    presetsWrap.replaceChildren(...values.map(item=>{
      const btn=button(item.label,()=>{
        gamma.value=item.g.toFixed(2);
        updateGamma();
        pushPracticeUiState();
      },'ghost');
      btn.dataset.gamma=item.g.toFixed(2);
      return btn;
    }));
  };
  const selectScene=(scene,resetToRecommended=false)=>{
    currentScene=scene;
    trendHistory={};trendCommitPending=false;trendLastSig='';
    $('example-title').textContent=scene.title;
    $('practice-badge').textContent=scene.badge||'无需连接相机';
    $('practice-desc').textContent=scene.description;
    const diag=$('practice-diagnosis');
    if(scene.diagnosis) {diag.hidden=false;diag.textContent=scene.diagnosis;}
    else {diag.hidden=true;diag.textContent='';}
    const tip=$('practice-lab-tip');
    if(scene.recommendedNote) {tip.hidden=false;tip.textContent=scene.recommendedNote;}
    else {tip.hidden=true;tip.textContent='';}
    note.placeholder=scene.placeholder||fallbackScene.placeholder;
    const meta=$('practice-meta');
    if(scene.captureSummary) {
      meta.hidden=false;
      meta.textContent=scene.captureSummary+(scene.readbackHash?' · 回读 '+scene.readbackHash.slice(0,12):'');
    } else {
      meta.hidden=true;
    }
    for(const [i,btn] of sceneButtons.entries()) {
      const active=scenes[i]?.id===scene.id;
      btn.className='button '+(active?'primary':'ghost');
      btn.setAttribute('aria-pressed',String(active));
    }
    if(resetToRecommended&&Number.isFinite(scene.recommendedGamma)) {
      gamma.value=scene.recommendedGamma.toFixed(2);
    }
    if(scene.recommendedLab) {
      setLabParams(resetToRecommended?scene.recommendedLab:{});
    } else {
      setLabParams({});
    }
    renderPresets();
    renderLabPresetButtons();
    try {note.value=localStorage.getItem(draftKeyFor(scene.id))??'';} catch {note.value='';}
    loadLabBase(scene);
    if(practiceMode==='lab') renderLabFrame(resetToRecommended);
    else {
      updateGamma();
      if(resetToRecommended) pushPracticeUiState();
    }
  };
  gamma.oninput=()=>{
    updateGamma();
    pushPracticeUiState({coalesce:true});
  };
  note.oninput=()=>{
    try {localStorage.setItem(draftKeyFor(currentScene.id),note.value);} catch {}
  };
  $('practice-export').disabled=false;
  $('practice-note').onsubmit=event=>{
    event.preventDefault();
    if(!note.value.trim()) {note.focus();return;}
    const scope=stage.getStats();
    const compactStats=s=>s?{meanLuma:Number(s.meanLuma.toFixed(2)),darkPct:Number(s.darkPct.toFixed(2)),clipPct:Number(s.clipPct.toFixed(2)),meanSat:Number(s.meanSat.toFixed(2)),edgeSharpness:Number(s.edgeSharpness.toFixed(2))}:undefined;
    const record={
      schema:'rdk.isp-example-observation.v1',
      mode:practiceMode,
      scene:currentScene.id,
      sceneTitle:currentScene.title,
      source:practiceMode==='lab'?currentScene.source+'_7param_browser_sim':currentScene.source,
      parameter:practiceMode==='lab'?'multi_isp_lab':'gamma',
      baseline:1,
      gamma:practiceMode==='lab'?labParams().gamma:Number(gamma.value),
      ...(practiceMode==='lab'?{labParameters:labParams()}:{}),
      ...(scope.before&&scope.after?{histogramSummary:{before:compactStats(scope.before),after:compactStats(scope.after)}}:{}),
      observation:note.value.trim(),
      ...(currentScene.device?{device:currentScene.device,date:currentScene.date,frameId:currentScene.frameId,sourceImageSha256:currentScene.sourceImageSha256,readbackHash:currentScene.readbackHash}:{}),
      exportedAt:new Date().toISOString(),
    };
    download(new Blob([JSON.stringify(record,null,2)],{type:'application/json'}),'ISP-示例图观察记录-'+currentScene.id+'.json');
  };
  let lastPracticeSeq=0;
  async function applyRemotePractice(payload) {
    if(!payload||!Number.isSafeInteger(payload.seq)||payload.seq<=lastPracticeSeq) return;
    lastPracticeSeq=payload.seq;
    updateUndoButton(Boolean(payload.canUndo));
    // Our own echo carries whatever regions the server held when it answered, which may be older than
    // what was just marked here: only another writer's regions replace the local ones.
    if(payload.source==='ui') return;
    if(Array.isArray(payload.regions)) adoptRemoteRegions(payload.regions);
    clearTimeout(uiSyncTimer);
    suppressUiSync=true;
    try {
      if(payload.hasCustomImage) {
        try {
          const res=await fetch('/practice/custom-image?seq='+payload.seq,{headers:{'X-Workshop-Session':key}});
          if(res.ok) {
            const blob=await res.blob();
            if(customObjectUrl) URL.revokeObjectURL(customObjectUrl);
            customObjectUrl=URL.createObjectURL(blob);
            setLabParams(payload.params??{});
            labShading=payload.shading??null;
            selectCustomImage(customObjectUrl,payload.customImageLabel||'AI 同步本地图',payload.goal??'',false);
            if(payload.source!=='restore') notify(payload.source==='undo'?'已撤销到上一版本地图 ISP 参数。':'已实时同步 AI 对话调参（本地图片）。');
            return;
          }
        } catch {}
      }
      const target=payload.scene?scenes.find(s=>s.id===payload.scene):null;
      labShading=payload.shading??null;
      if(target) selectScene(target,false);
      if(payload.mode==='gamma'&&Number.isFinite(payload.gamma)) {
        gamma.value=payload.gamma.toFixed(2);
        setPracticeMode('gamma');
        updateGamma();
      } else {
        setLabParams(payload.params??{});
        setPracticeMode('lab');
        renderLabFrame(false);
      }
      if(payload.goal) {
        $('practice-diagnosis').hidden=false;
        $('practice-diagnosis').textContent='AI 对话调优目标：'+payload.goal+(target?.diagnosis?' · '+target.diagnosis:'');
      }
      if(payload.source!=='restore') notify(payload.source==='undo'?'已撤销到上一版 ISP 参数。':'已实时同步 AI 对话 ISP 参数。');
    } finally {
      suppressUiSync=false;
    }
  }
  async function connectPracticeEvents() {
    if(!key) return;
    let retryMs=1000;
    for(;;) {
      try {
        const response=await fetch('/events',{headers:{'X-Workshop-Session':key}});
        if(!response.ok||!response.body) throw new Error();
        retryMs=1000;
        const reader=response.body.getReader();
        const decoder=new TextDecoder();
        let buf='';
        for(;;) {
          const {done,value}=await reader.read();
          if(done) break;
          buf+=decoder.decode(value,{stream:true});
          let split;
          while((split=buf.indexOf('\n\n'))!==-1) {
            const block=buf.slice(0,split);
            buf=buf.slice(split+2);
            let dataLine='';
            for(const line of block.split('\n')) {
              if(line.startsWith('data:')) dataLine+=(dataLine?'\n':'')+line.slice(5).trim();
            }
            if(!dataLine) continue;
            try {
              const evt=JSON.parse(dataLine);
              if(evt.practice) void applyRemotePractice(evt.practice);
            } catch {}
          }
        }
      } catch {}
      await new Promise(r=>setTimeout(r,retryMs));
      retryMs=Math.min(retryMs*2,10000);
    }
  }
  renderLabReadouts(labParams());
  selectScene(fallbackScene,false);
  fetch('/isp-example/scenes.json').then(r=>r.ok?r.json():null).then(data=>{
    if(!Array.isArray(data?.scenes)||!data.scenes.length) return;
    scenes=data.scenes;
    sceneButtons=scenes.map(scene=>button(scene.shortTitle,()=>selectScene(scene,true),'ghost'));
    scenesWrap.replaceChildren(...sceneButtons);
    // A picture imported in this workbench is restored on reopening; live echoes of our own moves are still ignored.
    if(initialPractice) void applyRemotePractice(initialPractice.source==='ui'?{...initialPractice,source:'restore'}:initialPractice);
    else selectScene(scenes[0],true);
    void connectPracticeEvents();
  }).catch(()=>{});
}
setupCalibrationExercise({$,element,openWorkbench:()=>openCalibrationPanel('calibration-workbench')});
void renderIspDemo({$,element,button});
render();

if(!practiceReturnUrl) {
  $('station-health-diag').onclick=openHealthDiagnostics;
  cameraPanel.syncBinding();
  void refreshStationHealth(true);
  if(!direct||state.resume.run?.source==='robogo') {
    void pollRoboGo(true);
    setInterval(()=>void pollRoboGo(),4000);
  }
  setInterval(()=>{
    if(!importingProgress&&minute()!==lastMinute&&!$('dialog').open) {
      if(state.anchor!==null) save({elapsedMinutes:minute()},null);
      else render();
    }
  },5000);
  async function syncRemoteSession(force=false) {
    if(updates||(!force&&document.hidden)) return;
    try {
      const response=await fetch('/session',{headers:{'X-Workshop-Session':key,'X-Workshop-Poll':'1'}});
      if(!response.ok) return;
      const result=await response.json();
      if(typeof result.stationActive==='boolean'&&result.stationActive!==stationActive) {
        stationActive=result.stationActive;
        renderEntryChoice();
      }
      if(!updates&&result.revision>sessionRevision) {
        applySession(result);
        cameraPanel.syncBinding();
        void refreshStationHealth();
      }
      if(result.focus) handleRemoteFocus(result.focus);
    } catch {}
  }
  let sseController=null, sseRetryMs=1000, sseRetryTimer=null;
  async function connectLiveEvents() {
    if(document.hidden||sseController) return;
    const controller=new AbortController();
    sseController=controller;
    try {
      const response=await fetch('/events',{headers:{'X-Workshop-Session':key},signal:controller.signal});
      if(!response.ok||!response.body) throw new Error('events_unavailable');
      updateSyncBadge(true);
      sseRetryMs=1000;
      const reader=response.body.getReader();
      const decoder=new TextDecoder();
      let buffer='';
      for(;;) {
        const {done,value}=await reader.read();
        if(done) break;
        buffer+=decoder.decode(value,{stream:true});
        let split;
        while((split=buffer.indexOf('\n\n'))!==-1) {
          const block=buffer.slice(0,split);
          buffer=buffer.slice(split+2);
          let eventName='', dataLine='';
          for(const line of block.split('\n')) {
            if(line.startsWith('event:')) eventName=line.slice(6).trim();
            else if(line.startsWith('data:')) dataLine+=(dataLine?'\n':'')+line.slice(5).trim();
          }
          if(!dataLine) continue;
          let payload;
          try { payload=JSON.parse(dataLine); } catch { continue; }
          if(eventName==='ready') {
            if(Number.isSafeInteger(payload.focusSeq)) lastFocusSeq=Math.max(lastFocusSeq,payload.focusSeq);
            if(payload.focus&&Number.isSafeInteger(payload.focus.seq)) lastFocusSeq=Math.max(lastFocusSeq,payload.focus.seq);
            continue;
          }
          if(payload.focus) handleRemoteFocus(payload.focus);
          const topic=payload.topic;
          if(topic==='session') void syncRemoteSession(true);
          else if(topic==='robogo') { void pollRoboGo(true); void refreshStationHealth(true); }
          else if(topic==='preflight') { void preflightPanel.poll(); void refreshStationHealth(true); }
          else if(topic==='capture') { void capturePanel.poll(); void refreshStationHealth(true); }
          else if(topic==='isp') { void ispPanel.poll(); void refreshStationHealth(true); }
          else if(topic==='calibration') { void calibrationPanel.refreshRecords(); void refreshStationHealth(true); }
          else if(topic==='board') { void boardPanel.poll(); void refreshStationHealth(true); }
          else if(topic==='practice') { notify('AI 对话已更新示例图 ISP 参数，点右上角「示例图练习」可继续拖拽微调。'); }
        }
      }
    } catch {
      // Fall back to bounded polling and reconnect with backoff.
    } finally {
      if(sseController===controller) sseController=null;
      updateSyncBadge(false);
      if(!document.hidden) {
        clearTimeout(sseRetryTimer);
        sseRetryTimer=setTimeout(()=>void connectLiveEvents(),sseRetryMs);
        sseRetryMs=Math.min(sseRetryMs*2,10000);
      }
    }
  }
  void connectLiveEvents();
  window.addEventListener('rdk-studio-navigate',event=>{
    const detail=event?.detail??{};
    if(typeof detail.href==='string') {
      try {
        const parsed=new URL(detail.href);
        if(parsed.origin===location.origin&&parsed.hash===location.hash) {
          history.replaceState(null,'',parsed.pathname+parsed.search+parsed.hash);
          applyPanelQuery(parsed.search);
          void syncRemoteSession(true);
          return;
        }
      } catch {}
    }
    if(typeof detail.search==='string') applyPanelQuery(detail.search);
  });
  // Fallback polling runs at relaxed cadence while SSE is connected, and normal cadence if disconnected.
  let pollTick=0;
  setInterval(()=>{
    if(document.hidden) return;
    pollTick++;
    const slow=sseConnected;
    if(resume&&(pollTick%7===0||!slow)) void syncRemoteSession();
    if(pollTick%6===0||(!slow&&pollTick%2===0)) void cameraPanel.poll();
    if(pollTick%6===0||!slow) {
      void capturePanel.poll();
      void preflightPanel.poll();
      void ispPanel.poll();
    }
    if(pollTick%8===0) void refreshStationHealth();
  },2000);
  setInterval(()=>{
    if(document.hidden) return;
    if(!$('board').hidden||!sseConnected) void boardPanel.poll();
  },700);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden) {
      if(sseController) { sseController.abort(); sseController=null; }
      clearTimeout(sseRetryTimer);
      updateSyncBadge(false);
    } else {
      void connectLiveEvents();
      void syncRemoteSession(true);
      void preflightPanel.poll();
      void refreshStationHealth(true);
      if(!direct||state.resume.run?.source==='robogo') void pollRoboGo();
    }
  });
  if(initialPanel) applyPanelQuery(location.search);
}
}
