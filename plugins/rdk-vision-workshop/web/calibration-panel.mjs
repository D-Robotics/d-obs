const operations={blc:'黑电平',lsc:'镜头阴影',ccm:'色彩矩阵',awb:'白平衡'};
const stageOrder=['blc','lsc','ccm','awb'];
const stageHeadings={
  blc:'新建黑电平（BLC）任务',
  lsc:'新建镜头阴影（LSC）任务',
  ccm:'新建色彩矩阵（CCM）任务',
  awb:'新建白平衡（AWB）任务',
};
const engineLabels={ispstudio:'ISPStudio','ispcal-lsc':'ispcal-lsc (李乔龙)',numpy:'NumPy'};
const stageEngines={
  blc:['ispstudio','numpy'],
  lsc:['ispcal-lsc','ispstudio','numpy'],
  ccm:['ispstudio','numpy'],
  awb:['ispstudio','numpy'],
};
const statuses={queued:'待计算',running:'正在计算',completed:'已计算',failed:'计算失败',interrupted:'计算中断'};
const channels=['R','Gr','Gb','B'];
const rgb=['R','G','B'];
const waiting=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const number=(value,places=3)=>Number.isFinite(value)?value.toLocaleString('zh-CN',{maximumFractionDigits:places}):'—';
const errors={
  camera_binding_invalid:'相机实验已变更，请重新打开本组标定。',
  camera_auth_required:'当前账号无法读取实验，请检查相机服务登录状态。',
  camera_archive_missing:'服务端没有这个实验或标定记录，请核对当前关联。',
  camera_unconfigured:'请先在相机插件配置相机服务连接。',
  camera_capture_unconfirmed:'相机服务返回超时。请先刷新任务，核对是否已受理。',
  camera_service_unreachable:'暂时连不上相机服务，请刷新重试。',
  camera_service_error:'相机服务暂未返回有效回执，请刷新记录。',
  camera_calibration_busy:'正在处理本组标定请求，请稍后刷新。',
  camera_calibration_file_too_large:'请选择不超过 1 MB 的 JSON 文件。',
  camera_calibration_invalid:'标定参数或 JSON 格式有误，请核对字段后重试。',
  camera_calibration_sample_unavailable:'所选 RAW 或测量资产缺少有效归档记录，请刷新后重新选择。',
  vision_calibration_invalid_request:'标定输入格式有误，请检查样本 ID、采集条件和选项。',
  vision_calibration_input_kind_mismatch:'请选择符合该算法的 RAW 样本或色卡测量。',
  vision_calibration_capture_metadata_conflict:'曝光或增益与样本归档记录不一致，请重新选择。',
  vision_calibration_ispstudio_unavailable:'服务端 ISPStudio 当前不可用，可切换 ispcal-lsc 或 NumPy 引擎。',
  vision_calibration_ispcal_lsc_unavailable:'服务端 ispcal-lsc 引擎当前不可用，可切换 ISPStudio 或 NumPy。',
  vision_calibration_ispcal_lsc_mesh_minimum_six_nodes:'ispcal-lsc 网格行列数均需 ≥ 6（推荐 17 × 17）。',
  vision_calibration_ispstudio_mesh_minimum_six_nodes:'ISPStudio 网格行列数均需 ≥ 6（推荐 17 × 17）。',
  vision_calibration_dependency_numpy_missing:'服务端缺少 NumPy 标定运行环境，请联系助教检查。',
  vision_calibration_mixed_capture_modes_or_exposure:'所选 RAW 的采集设置不一致。使用同模式、同曝光、同增益的一组重新登记。',
  vision_calibration_black_levels_or_grid_required:'镜头阴影和白平衡需要四通道黑电平，镜头阴影还需网格尺寸。',
  vision_calibration_blocked_light_dark_capture_required:'黑电平标定需要完全遮光的暗场 RAW。',
  vision_calibration_dark_sample_light_leak_saturation_or_drift:'暗场存在漏光、饱和或漂移，请核对遮光并重新采集。',
  vision_calibration_at_least_three_frames_required:'请选择至少三张符合条件的 RAW。',
  vision_calibration_illumination_nonuniform:'平场光照不够均匀，请核对照度网格记录或重新采集。',
  vision_calibration_flat_field_saturated:'平场 RAW 有饱和像素，请降低曝光后重新采集。',
  vision_calibration_awb_multiple_recorded_illuminants_required:'白平衡需要至少两组不同光源色温的灰卡 RAW。',
  vision_calibration_roi_bounds_or_bayer_alignment_invalid:'AWB 灰卡 ROI 需满足宽/高 ≥ 4 且 x、y、宽、高均为偶数（2×2 Bayer 对齐），且不能超出图像边界。',
  vision_calibration_illuminant_selection_required:'AWB 多光源标定结果上板时需指定具体光源 ID（options.illuminantId）。',
  vision_calibration_ccm_training_or_heldout_residual_exceeded:'色卡拟合误差超过阈值，请核对参考色值、测量区域和训练／验证划分。',
  vision_calibration_capacity_exceeded:'服务端计算资源忙，请稍后重试当前任务。',
  vision_calibration_task_busy:'服务端正在计算该任务，请刷新记录。',
};
const message=error=>errors[error?.message]??(error?.message?.startsWith('vision_calibration_')
  ?'标定未完成，请核对素材和采集条件。技术回执 '+error.message
  :'标定暂未完成，请刷新记录后重试。');
const fail=code=>{throw new Error(code);};

const colorCheckerRefs=[
  ['P01_DarkSkin',[0.451,0.322,0.267]],['P02_LightSkin',[0.761,0.588,0.510]],['P03_BlueSky',[0.384,0.478,0.616]],
  ['P04_Foliage',[0.341,0.424,0.263]],['P05_BlueFlower',[0.522,0.502,0.694]],['P06_BluishGreen',[0.404,0.741,0.667]],
  ['P07_Orange',[0.839,0.494,0.173]],['P08_PurplishBlue',[0.314,0.357,0.651]],['P09_ModerateRed',[0.757,0.353,0.388]],
  ['P10_Purple',[0.369,0.235,0.424]],['P11_YellowGreen',[0.616,0.737,0.251]],['P12_OrangeYellow',[0.878,0.639,0.180]],
  ['P13_Blue',[0.220,0.239,0.588]],['P14_Green',[0.275,0.580,0.286]],['P15_Red',[0.686,0.212,0.235]],
  ['P16_Yellow',[0.906,0.780,0.122]],['P17_Magenta',[0.733,0.337,0.584]],['P18_Cyan',[0.031,0.522,0.631]],
  ['P19_White',[0.953,0.953,0.949]],['P20_Neutral8',[0.784,0.784,0.784]],['P21_Neutral65',[0.627,0.627,0.627]],
  ['P22_Neutral5',[0.478,0.478,0.475]],['P23_Neutral35',[0.333,0.333,0.333]],['P24_Black',[0.204,0.204,0.204]],
];

function engineReady(engine) {
  if(!engine?.available) return false;
  if(engine.id==='ispstudio'||engine.id==='ispcal-lsc') return /^[a-f0-9]{64}$/.test(engine.sourceSha256??'');
  return true;
}

function captureSettings(sample) {
  const {width,height,bitDepth,bayer,whiteLevel,exposureUs,gain}=sample.metadata??{};
  if(Number.isFinite(exposureUs)&&exposureUs>=1&&exposureUs<=60_000_000&&
    Number.isFinite(gain)&&gain>=.0001&&gain<=65_536) {
    return JSON.stringify([width,height,bitDepth,bayer,whiteLevel,exposureUs,gain]);
  }
}
function arrayOfNumbers(value,length) {
  return Array.isArray(value)&&value.length===length&&value.every(Number.isFinite);
}
function matrixOfNumbers(value,rows,cols) {
  return Array.isArray(value)&&value.length===rows&&value.every(row=>arrayOfNumbers(row,cols));
}
function parseLuxList(text) {
  const parts=String(text??'').trim().split(/[\s,;，；]+/).filter(Boolean);
  if(parts.length<5||parts.length>256) return null;
  const nums=parts.map(Number);
  return nums.every(v=>Number.isFinite(v)&&v>0)?nums:null;
}
function readBlackLevels(prefix,$) {
  const keys=[['R','r'],['Gr','gr'],['Gb','gb'],['B','b']];
  const out={};
  for(const [ch,suffix] of keys) {
    const raw=$(prefix+suffix)?.value?.trim();
    if(raw===''||raw===undefined) return null;
    const val=Number(raw);
    if(!Number.isFinite(val)||val<0||val>65534) return null;
    out[ch]=val;
  }
  return out;
}

function resultVisual(operation,parameters,element) {
  const {values,statistics,grid}=parameters??{};
  const visual=element('div','','calibration-visual');
  function stat(label,value) {
    const item=element('div');
    item.append(element('dt',label),element('dd',value));
    return item;
  }
  function table(headers,rows,className) {
    const node=element('table','',className);
    const head=node.createTHead().insertRow();
    for(const label of headers) {
      const col=element('th',label);col.scope='col';head.append(col);
    }
    const body=node.createTBody();
    for(const [name,...values] of rows) {
      const row=body.insertRow();
      const label=element('th',name);label.scope='row';row.append(label);
      for(const value of values) row.append(element('td',value));
    }
    return node;
  }
  if(operation==='blc'&&channels.every(channel=>Number.isFinite(values?.[channel])&&values[channel]>=0)) {
    const max=Math.max(1,...channels.map(channel=>values[channel]));
    const chart=element('dl','','calibration-channels');
    for(const channel of channels) {
      const row=element('div','','calibration-channel-row');
      const mark=element('span','','calibration-channel-meter');mark.setAttribute('aria-hidden','true');
      const bar=element('span');bar.dataset.channel=channel;
      bar.style.width=(values[channel]/max*100)+'%';mark.append(bar);
      const reading=element('dd',number(values[channel])+' DN','calibration-numeric');
      const spread=statistics?.[channel]?.frameMeanSpreadCodes??statistics?.[channel]?.frameMedianSpreadCodes;
      if(Number.isFinite(spread)) reading.append(element('small','帧间极差 '+number(spread)+' DN'));
      row.append(element('dt',channel),mark,reading);
      chart.append(row);
    }
    visual.append(chart,element('p','DN 是原始像素码值。条形用于比较四个 Bayer 通道的黑电平。','calibration-small'));
  }
  if(operation==='lsc'&&Number.isInteger(grid?.rows)&&Number.isInteger(grid?.cols)&&
      grid.rows>=2&&grid.cols>=2&&grid.rows<=33&&grid.cols<=33&&
      channels.every(channel=>matrixOfNumbers(values?.[channel],grid.rows,grid.cols))) {
    const levels=channels.flatMap(channel=>values[channel].flat());
    const low=Math.min(...levels),high=Math.max(...levels);
    const heatmaps=element('div','','calibration-heatmaps');
    for(const channel of channels) {
      const map=values[channel];
      const tile=element('figure','','calibration-heatmap');
      const canvas=element('canvas');canvas.width=grid.cols;canvas.height=grid.rows;
      canvas.setAttribute('role','img');
      canvas.setAttribute('aria-label',channel+' 通道校正增益热图');
      const ctx=canvas.getContext('2d');
      if(ctx) {
        map.forEach((row,y)=>row.forEach((gain,x)=>{
          const t=high===low?0:(gain-low)/(high-low);
          ctx.fillStyle='rgb('+[28+224*t,62+112*t,116-61*t].map(Math.round).join(',')+')';
          ctx.fillRect(x,y,1,1);
        }));
      }
      const valuesInChannel=map.flat();
      const range=number(Math.min(...valuesInChannel))+'–'+number(Math.max(...valuesInChannel))+'×';
      const caption=element('figcaption');
      caption.append(element('strong',channel),element('span',range));
      tile.append(caption,canvas);heatmaps.append(tile);
    }
    const legend=element('div','','calibration-gradient-label');
    const gradient=element('span');gradient.setAttribute('aria-hidden','true');
    legend.append(element('span',number(low)+'×'),gradient,element('span',number(high)+'×'));
    visual.append(heatmaps,legend,element('p',grid.rows+' × '+grid.cols+' 校正网格。颜色越暖，补偿增益越大。四图共用一条色标。','calibration-small'));
  }
  if(operation==='ccm'&&matrixOfNumbers(values,3,3)) {
    const matrix=table(['输出／输入',...rgb],values.map((row,index)=>
      [rgb[index],...row.map(value=>number(value,4))]),'calibration-table calibration-matrix');
    visual.append(matrix);
    const summaries=element('dl','','calibration-statistics');
    for(const [key,label] of [['trainRmseLinear','拟合误差'],['heldoutRmseLinear','独立验证误差']]) {
      if(Number.isFinite(statistics?.[key])) summaries.append(stat(label,number(statistics[key],5)));
    }
    if(summaries.childElementCount) visual.append(summaries,element('p','误差单位为线性 RGB 均方根误差。','calibration-small'));
  }
  if(operation==='awb'&&Array.isArray(values)&&values.length&&values.every(light=>
      light&&typeof light.illuminantId==='string'&&Number.isFinite(light.colorTemperatureK)&&
      ['redGain','greenGain','blueGain'].every(key=>Number.isFinite(light[key])))) {
    const rows=[...values].sort((a,b)=>a.colorTemperatureK-b.colorTemperatureK).map(light=>[
      light.illuminantId+' · '+number(light.colorTemperatureK,0)+' K',
      ...['redGain','greenGain','blueGain'].map(key=>number(light[key])+'×'),
    ]);
    visual.append(table(['光源','R','G','B'],rows,'calibration-table'),
      element('p','每行是一组实测光源的白平衡增益。绿通道为基准。','calibration-small'));
  }
  if(!visual.childElementCount) visual.append(element('p','此回执没有可视化的数值。可下载完整结果核对。','action-copy'));
  return visual;
}

export function createCalibrationPanel({key,$,element,button,notify,getBinding,showCamera,showCapture,showExample,isExampleOpen}) {
  const panel=$('calibration-workbench'), status=$('calibration-status');
  const body=$('calibration-body'), tasks=$('calibration-tasks'), outcome=$('calibration-outcome');
  const refresh=$('calibration-refresh'), darkForm=$('calibration-dark-form'), createDark=$('calibration-create-dark');
  const samples=$('calibration-dark-samples'), archive=$('calibration-materials'), count=$('calibration-sample-count');
  const fileForm=$('calibration-file-form'), measurementForm=$('calibration-measurement-form');
  const sensorMode=$('calibration-sensor-mode'), confirmed=$('calibration-dark-confirmed');
  const recovery=$('calibration-recovery'), noRaw=$('calibration-no-raw');
  const enginesBar=$('calibration-engines-bar'), pipelineBar=$('calibration-pipeline');
  const engineSelect=$('calibration-engine'), newTitle=$('calibration-new-title');

  const lscForm=$('calibration-lsc-form'), lscSamples=$('calibration-lsc-samples'), lscCount=$('calibration-lsc-count');
  const lscMode=$('calibration-lsc-mode'), lscIlluminant=$('calibration-lsc-illuminant');
  const lscRows=$('calibration-lsc-rows'), lscCols=$('calibration-lsc-cols'), lscLux=$('calibration-lsc-lux');
  const createLsc=$('calibration-create-lsc');

  const ccmForm=$('calibration-ccm-form'), ccmUploadForm=$('calibration-ccm-upload-form');
  const ccmAsset=$('calibration-ccm-asset'), ccmCount=$('calibration-ccm-count'), createCcm=$('calibration-create-ccm');

  const awbForm=$('calibration-awb-form'), awbMode=$('calibration-awb-mode');
  const awbGroupsEl=$('calibration-awb-groups'), awbCount=$('calibration-awb-count'), createAwb=$('calibration-create-awb');

  let binding,catalog,selectedTask,busy=false,generation=0,activeStage='blc';
  let candidates=new Map(),selected=new Set(),selectedLsc=new Set();
  const stageEngineChoice=new Map();
  let cachedBlcValues=null;
  let awbGroups=[
    {illuminantId:'D65',colorTemperatureK:'6500',x:'160',y:'120',width:'160',height:'120',sampleIds:new Set()},
    {illuminantId:'A',colorTemperatureK:'2856',x:'160',y:'120',width:'160',height:'120',sampleIds:new Set()},
  ];

  function setStatus(text,tone='') {
    status.textContent=text;
    status.dataset.tone=tone;
  }
  function readyEngineList(stage=activeStage) {
    const allowed=stageEngines[stage]??['ispstudio','numpy'];
    return allowed.filter(id=>engineReady(catalog?.engines?.find(item=>item.id===id)));
  }
  function selectedEngine() {
    const val=engineSelect?.value;
    const ready=readyEngineList();
    return ready.includes(val)?val:(ready[0]??null);
  }
  function renderEnginesAndPipeline() {
    if(!catalog) return;
    enginesBar.replaceChildren();
    const sorted=[...catalog.engines].sort((a,b)=>
      ['ispcal-lsc','ispstudio','numpy'].indexOf(a.id)-['ispcal-lsc','ispstudio','numpy'].indexOf(b.id));
    for(const eng of sorted) {
      const ok=engineReady(eng);
      const pill=element('span','','calibration-engine-pill'+(ok?' ok':''));
      pill.append(element('i'),element('span',(engineLabels[eng.id]??eng.id)+' · '+(ok?'就绪':'未就绪')));
      if(eng.sourceSha256) pill.title='SHA-256: '+eng.sourceSha256;
      enginesBar.append(pill);
    }
    pipelineBar.replaceChildren();
    stageOrder.forEach((stage,index)=>{
      const stageTasks=catalog.tasks.filter(t=>t.operation===stage);
      const done=stageTasks.filter(t=>t.status==='completed').length;
      const active=stageTasks.some(t=>t.status==='running'||t.status==='queued');
      const btn=element('button','','calibration-stage-btn'+(stage===activeStage?' is-active':'')+(done?' is-done':''));
      btn.type='button';
      btn.setAttribute('role','tab');
      btn.setAttribute('aria-selected',String(stage===activeStage));
      btn.dataset.stage=stage;
      btn.append(
        element('strong',(index+1)+'. '+stage.toUpperCase()+' '+operations[stage]),
        element('span',done?'已完成 ×'+done:active?'进行中':'待标定'),
      );
      btn.onclick=()=>{activeStage=stage;syncStageView();};
      pipelineBar.append(btn);
    });
  }
  function syncEngineOptions() {
    if(!catalog) return;
    const allowed=stageEngines[activeStage]??['ispstudio','numpy'];
    const preferred=stageEngineChoice.get(activeStage);
    engineSelect.replaceChildren();
    for(const id of allowed) {
      const eng=catalog.engines.find(item=>item.id===id);
      const ok=engineReady(eng);
      const opt=element('option',(engineLabels[id]??id)+(ok?'':'（服务端未就绪）'));
      opt.value=id;
      opt.disabled=!ok;
      engineSelect.append(opt);
    }
    const ready=readyEngineList();
    if(preferred&&ready.includes(preferred)) engineSelect.value=preferred;
    else if(ready.length) engineSelect.value=ready[0];
  }
  function syncStageView() {
    newTitle.textContent=stageHeadings[activeStage]??'新建标定任务';
    for(const stage of stageOrder) {
      $('calibration-stage-'+stage).hidden=stage!==activeStage;
    }
    syncEngineOptions();
    renderEnginesAndPipeline();
    updateControls();
  }
  function latestCompletedBlc() {
    return catalog?.tasks?.findLast(task=>task.operation==='blc'&&task.status==='completed');
  }
  async function fillBlcInto(prefix) {
    const blcTask=latestCompletedBlc();
    if(!blcTask) {
      notify?.('本组还没有已完成的黑电平（BLC）任务，请先完成第 1 步。');
      return;
    }
    const apply=vals=>{
      $('calibration-'+prefix+'-bl-r').value=String(vals.R);
      $('calibration-'+prefix+'-bl-gr').value=String(vals.Gr);
      $('calibration-'+prefix+'-bl-gb').value=String(vals.Gb);
      $('calibration-'+prefix+'-bl-b').value=String(vals.B);
      updateControls();
      notify?.('已自动填入本组最新 BLC 四通道黑电平。');
    };
    if(cachedBlcValues?.taskId===blcTask.id) {
      apply(cachedBlcValues.values);
      return;
    }
    await perform('正在读取本组已算 BLC…',async()=>{
      const {result}=await request('result',{taskId:blcTask.id});
      const vals=result?.parameters?.values;
      if(!channels.every(ch=>Number.isFinite(vals?.[ch]))) fail('camera_calibration_invalid');
      cachedBlcValues={taskId:blcTask.id,values:vals};
      apply(vals);
      return {text:'已填入最新黑电平参数。',tone:'success'};
    });
  }
  function renderAwbGroups() {
    awbGroupsEl.replaceChildren();
    const usedElsewhere=(excludeIndex)=>{
      const set=new Set();
      awbGroups.forEach((group,idx)=>{if(idx!==excludeIndex) for(const sid of group.sampleIds) set.add(sid);});
      return set;
    };
    awbGroups.forEach((group,idx)=>{
      const card=element('div','','calibration-awb-group');
      const head=element('div','','calibration-awb-group-head');
      head.append(element('span','光源组 #'+(idx+1)));
      if(awbGroups.length>2) {
        head.append(button('移除',()=>{awbGroups.splice(idx,1);renderAwbGroups();updateControls();},'plain'));
      }
      const meta=element('div','','calibration-form-grid');
      const idLabel=element('label','光源 ID','field');
      const idInput=element('input'); idInput.value=group.illuminantId; idInput.maxLength=128; idInput.required=true;
      idInput.oninput=()=>{group.illuminantId=idInput.value.trim();updateControls();};
      idLabel.append(idInput);
      const ctLabel=element('label','色温（K）','field');
      const ctInput=element('input'); ctInput.type='number'; ctInput.min='1000'; ctInput.max='25000'; ctInput.value=group.colorTemperatureK; ctInput.required=true;
      ctInput.oninput=()=>{group.colorTemperatureK=ctInput.value;updateControls();};
      ctLabel.append(ctInput);
      meta.append(idLabel,ctLabel);

      const roiWrap=element('div','','calibration-roi-grid');
      for(const [fieldKey,labelText] of [['x','ROI X'],['y','ROI Y'],['width','宽 W'],['height','高 H']]) {
        const lbl=element('label',labelText,'field');
        const inp=element('input'); inp.type='number'; inp.min=fieldKey==='x'||fieldKey==='y'?'0':'4'; inp.step='2'; inp.value=group[fieldKey]; inp.required=true;
        inp.oninput=()=>{group[fieldKey]=inp.value;updateControls();};
        lbl.append(inp);roiWrap.append(lbl);
      }

      const list=element('div','','calibration-samples');
      const taken=usedElsewhere(idx);
      const firstId=group.sampleIds.values().next().value;
      const groupSettings=candidates.get(firstId)?.settings;
      for(const {sample,settings} of candidates.values()) {
        const {scene,exposureUs,gain,width,height,bayer}=sample.metadata;
        const lbl=element('label','','calibration-sample');
        const check=element('input'); check.type='checkbox'; check.value=sample.id;
        check.checked=group.sampleIds.has(sample.id);
        check.disabled=busy||(!check.checked&&(taken.has(sample.id)||group.sampleIds.size>=16||(groupSettings&&settings!==groupSettings)));
        check.onchange=()=>{
          if(check.checked) group.sampleIds.add(sample.id); else group.sampleIds.delete(sample.id);
          renderAwbGroups();updateControls();
        };
        const info=element('span','','calibration-sample-info');
        const nameRow=element('span','','calibration-sample-name');
        const code=element('code',sample.id.slice(-8)); code.title=sample.id;
        nameRow.append(element('strong',scene||'Bayer RAW'),code);
        info.append(nameRow,element('small',[width&&height?width+'×'+height:'',bayer,number(exposureUs/1000)+' ms',number(gain)+'×'].filter(Boolean).join(' · ')));
        lbl.append(check,info);
        list.append(lbl);
      }
      card.append(head,meta,roiWrap,list);
      awbGroupsEl.append(card);
    });
  }
  function updateControls() {
    const engine=selectedEngine();
    const hasEngine=Boolean(engine);
    const needRaw=activeStage!=='ccm';
    body.hidden=!catalog;
    refresh.hidden=!binding;
    refresh.disabled=busy;
    engineSelect.disabled=busy||!catalog;
    noRaw.hidden=!catalog||!needRaw||candidates.size>0;
    darkForm.hidden=candidates.size===0;
    lscForm.hidden=candidates.size===0;
    awbForm.hidden=candidates.size===0;

    $('calibration-create').disabled=busy||!catalog||!catalog.engines.some(engineReady);
    $('calibration-import').disabled=busy||!catalog;
    $('calibration-ccm-upload').disabled=busy||!catalog;
    $('calibration-task-file').disabled=busy;
    $('calibration-measurement-file').disabled=busy;
    $('calibration-ccm-upload-file').disabled=busy;
    $('calibration-lsc-fill-blc').disabled=busy||!latestCompletedBlc();
    $('calibration-awb-fill-blc').disabled=busy||!latestCompletedBlc();
    $('calibration-awb-add-group').disabled=busy||awbGroups.length>=8;

    // BLC controls
    const settings=candidates.get(selected.values().next().value)?.settings;
    sensorMode.disabled=busy;
    confirmed.disabled=busy;
    const modeValid=/^[A-Za-z0-9_-]{1,128}$/.test(sensorMode.value.trim());
    createDark.disabled=busy||!hasEngine||selected.size<3||!modeValid||!confirmed.checked;
    const nextDark=!hasEngine?'服务端暂无可用标定引擎。':!modeValid?'填写相机模式 ID 后才能登记。':!confirmed.checked?'请确认采集条件和遮光。':'已具备登记条件（引擎：'+(engineLabels[engine]??engine)+'）。';
    count.textContent=selected.size+' 张已选'+(selected.size<3?'，还需 '+(3-selected.size)+' 张同条件 RAW。':'。 '+nextDark);
    for(const check of samples.querySelectorAll('input')) {
      check.disabled=busy||!check.checked&&(selected.size>=32||(settings&&candidates.get(check.value)?.settings!==settings));
    }

    // LSC controls
    const lscSettings=candidates.get(selectedLsc.values().next().value)?.settings;
    const lscModeOk=/^[A-Za-z0-9_-]{1,128}$/.test(lscMode.value.trim());
    const lscLightOk=/^[A-Za-z0-9_-]{1,128}$/.test(lscIlluminant.value.trim());
    const lscBl=readBlackLevels('calibration-lsc-bl-',$);
    const rows=Number(lscRows.value), cols=Number(lscCols.value);
    const minGrid=engine==='numpy'?2:6;
    const gridOk=Number.isInteger(rows)&&Number.isInteger(cols)&&rows>=minGrid&&rows<=33&&cols>=minGrid&&cols<=33;
    const lux=parseLuxList(lscLux.value);
    createLsc.disabled=busy||!hasEngine||selectedLsc.size<3||!lscModeOk||!lscLightOk||!lscBl||!gridOk||!lux;
    const lscHint=!hasEngine?'服务端暂无可用 LSC 引擎。'
      :selectedLsc.size<3?'还需 '+(3-selectedLsc.size)+' 张同条件平场 RAW。'
      :!lscModeOk||!lscLightOk?'请填写相机模式与光源标识。'
      :!lscBl?'请填写四通道黑电平（或点「一键填入已算 BLC」）。'
      :!gridOk?(engine==='numpy'?'网格范围 2–33。':'所选引擎要求网格行列数 ≥ 6（推荐 17 × 17）。')
      :!lux?'请填写至少 5 个照度计正数读数（逗号分隔）。'
      :'已具备登记条件（引擎：'+(engineLabels[engine]??engine)+'）。';
    lscCount.textContent=selectedLsc.size+' 张平场已选 · '+lscHint;
    for(const check of lscSamples.querySelectorAll('input')) {
      check.disabled=busy||!check.checked&&(selectedLsc.size>=32||(lscSettings&&candidates.get(check.value)?.settings!==lscSettings));
    }

    // CCM controls
    const assetCount=catalog?.assets?.length??0;
    ccmAsset.disabled=busy||!assetCount;
    createCcm.disabled=busy||!hasEngine||!ccmAsset.value;
    ccmCount.textContent=!assetCount
      ?'尚无已归档色卡测量，请先下载模板、填入实测线性 RGB 并上传归档。'
      :!hasEngine?'服务端暂无可用 CCM 引擎。'
      :'共 '+assetCount+' 份色卡测量资产可选（引擎：'+(engineLabels[engine]??engine)+'）。';

    // AWB controls
    const awbModeOk=/^[A-Za-z0-9_-]{1,128}$/.test(awbMode.value.trim());
    const awbBl=readBlackLevels('calibration-awb-bl-',$);
    const lightSet=new Set();
    let totalAwbSamples=0;
    const groupsValid=awbGroups.length>=2&&awbGroups.every(g=>{
      const idOk=/^[A-Za-z0-9_-]{1,128}$/.test(g.illuminantId)&&!lightSet.has(g.illuminantId);
      if(idOk) lightSet.add(g.illuminantId);
      const ct=Number(g.colorTemperatureK);
      const x=Number(g.x),y=Number(g.y),w=Number(g.width),h=Number(g.height);
      totalAwbSamples+=g.sampleIds.size;
      return idOk&&Number.isFinite(ct)&&ct>=1000&&ct<=25000&&
        Number.isInteger(x)&&x>=0&&x%2===0&&Number.isInteger(y)&&y>=0&&y%2===0&&
        Number.isInteger(w)&&w>=4&&w%2===0&&Number.isInteger(h)&&h>=4&&h%2===0&&
        g.sampleIds.size>=3&&g.sampleIds.size<=16;
    })&&totalAwbSamples<=32;
    createAwb.disabled=busy||!hasEngine||!awbModeOk||!awbBl||!groupsValid;
    awbCount.textContent=!hasEngine?'服务端暂无可用 AWB 引擎。'
      :!awbModeOk?'请填写相机模式 ID。'
      :!awbBl?'请填写四通道黑电平（或点「一键填入已算 BLC」）。'
      :!groupsValid?'至少 2 组不同光源 ID，每组需填写合法色温与 2×2 Bayer 偶数对齐 ROI（宽/高 ≥ 4）并勾选 ≥ 3 张不重复灰卡 RAW。'
      :'已配置 '+awbGroups.length+' 组光源、共 '+totalAwbSamples+' 张灰卡 RAW（引擎：'+(engineLabels[engine]??engine)+'）。';
    const awbCards=[...awbGroupsEl.querySelectorAll('.calibration-awb-group')];
    awbCards.forEach((card,idx)=>{
      const group=awbGroups[idx];
      if(!group) return;
      const taken=new Set();
      awbGroups.forEach((other,j)=>{if(j!==idx) for(const sid of other.sampleIds) taken.add(sid);});
      const firstId=group.sampleIds.values().next().value;
      const groupSettings=candidates.get(firstId)?.settings;
      for(const check of card.querySelectorAll('.calibration-samples input[type=checkbox]')) {
        const sid=check.value;
        check.disabled=busy||(!check.checked&&(taken.has(sid)||group.sampleIds.size>=16||(groupSettings&&candidates.get(sid)?.settings!==groupSettings)));
      }
      for(const fieldInput of card.querySelectorAll('input:not([type=checkbox]),button')) {
        fieldInput.disabled=busy;
      }
    });

    for(const action of tasks.querySelectorAll('button')) action.disabled=busy;
    panel.setAttribute('aria-busy',String(busy));
  }
  async function request(action,args={},mutating=false) {
    const expected=binding,issued=generation;
    const values={experimentId:expected,action,...args};
    const url='/calibration'+(mutating?'':'?'+new URLSearchParams(values));
    let response;
    try {
      response=await fetch(url,{headers:{'X-Workshop-Session':key,...(mutating?{'Content-Type':'application/json'}:{})},
        ...(mutating?{method:'POST',body:JSON.stringify(values)}:{})});
    } catch {fail('camera_service_unreachable');}
    if(expected!==binding||issued!==generation) fail('camera_binding_invalid');
    const result=await response.json().catch(()=>null);
    if(expected!==binding||issued!==generation) fail('camera_binding_invalid');
    if(!response.ok||!result) fail(result?.error??'camera_service_error');
    return result;
  }
  function saveJson(data,name) {
    const href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}));
    const link=element('a');link.href=href;link.download=name;link.click();
    setTimeout(()=>URL.revokeObjectURL(href),1000);
  }
  function downloadCcmTemplate() {
    const ref=catalog?.samples?.[0]??catalog?.frames?.[0];
    const width=ref?.metadata?.width??ref?.width??1920;
    const height=ref?.metadata?.height??ref?.height??1080;
    const sourceArtifactId=ref?.id??'00000000-0000-4000-8000-000000000001';
    const cellW=Math.max(16,Math.floor(width/10));
    const cellH=Math.max(16,Math.floor(height/8));
    const template={
      target:'recorded_color_chart',
      measurementSpace:'camera-linear-rgb',
      preprocessing:'blc_lsc_awb_applied_linear_raw',
      referenceEncoding:'srgb',
      referenceWhitePoint:'D65',
      referenceIlluminantId:'D65',
      imageWidth:width,
      imageHeight:height,
      illuminant:{id:'D65',colorTemperatureK:6500,source:'recorded-camera-artifact'},
      patches:colorCheckerRefs.map(([patchId,refRgb],index)=>{
        const col=index%6,row=Math.floor(index/6);
        const linear=refRgb.map(v=>Number((v<=0.04045?v/12.92:Math.pow((v+0.055)/1.055,2.4)).toFixed(4)));
        return {
          patchId,
          sourceArtifactId,
          roi:{x:col*(cellW+8)+8,y:row*(cellH+8)+8,width:cellW,height:cellH},
          measuredLinearRgb:linear.map(v=>Math.min(0.95,Math.max(0.01,v))),
          referenceRgb:refRgb,
          split:index<18?'train':'heldout',
        };
      }),
    };
    saveJson(template,'ccm-colorchecker-measurement-template.json');
    notify?.('已下载 24 色卡线性测量模板 JSON，填入实测线性 RGB 后上传归档即可。');
  }
  function renderSamplePicker(container,selectedSet,onChange) {
    container.replaceChildren();
    for(const {sample} of candidates.values()) {
      const {scene,exposureUs,gain,width,height,bitDepth,bayer}=sample.metadata;
      const label=element('label','','calibration-sample');
      const check=element('input');check.type='checkbox';check.value=sample.id;check.checked=selectedSet.has(sample.id);
      check.onchange=()=>{
        if(check.checked) selectedSet.add(sample.id);else selectedSet.delete(sample.id);
        onChange();
      };
      const text=element('span','','calibration-sample-info');
      const heading=element('span','','calibration-sample-name');
      const sampleRef=element('code',sample.id.slice(-8));sampleRef.title=sample.id;
      heading.append(element('strong',scene||'Bayer RAW'),sampleRef);
      text.append(heading,
        element('small',[width&&height?width+' × '+height:'',bitDepth?bitDepth+' bit':'',bayer,
          number(exposureUs/1000)+' ms',number(gain)+'×'].filter(Boolean).join(' · ')));
      label.append(check,text);container.append(label);
    }
  }
  function renderMaterials() {
    archive.replaceChildren();
    candidates=new Map();
    const groups=new Map();
    for(const sample of catalog.samples) {
      const settings=captureSettings(sample);
      if(!settings) continue;
      const group=groups.get(settings)??[];
      group.push({sample,settings});groups.set(settings,group);
    }
    for(const group of groups.values()) {
      if(group.length<3) continue;
      for(const row of group) candidates.set(row.sample.id,row);
    }
    selected=new Set([...selected].filter(id=>candidates.has(id)));
    selectedLsc=new Set([...selectedLsc].filter(id=>candidates.has(id)));
    for(const g of awbGroups) g.sampleIds=new Set([...g.sampleIds].filter(id=>candidates.has(id)));

    const firstSample=candidates.values().next().value?.sample?.metadata;
    if(firstSample?.width&&firstSample?.height) {
      for(const g of awbGroups) {
        if(Number(g.x)+Number(g.width)>firstSample.width||Number(g.y)+Number(g.height)>firstSample.height) {
          g.width=String(Math.max(16,Math.floor(firstSample.width/4)&~1));
          g.height=String(Math.max(16,Math.floor(firstSample.height/4)&~1));
          g.x=String(Math.floor((firstSample.width-Number(g.width))/2)&~1);
          g.y=String(Math.floor((firstSample.height-Number(g.height))/2)&~1);
        }
      }
    }

    $('calibration-raw-help').textContent=!catalog.samples.length
      ?'本组还没有 Bayer RAW。在同一相机模式、曝光和增益下采集并归档至少三张，或切到「3. CCM」使用色卡测量 JSON。'
      :'现有归档中找不到三张同条件、带曝光与增益记录的 RAW。请补采后刷新。';
    renderSamplePicker(samples,selected,()=>{confirmed.checked=false;updateControls();});
    renderSamplePicker(lscSamples,selectedLsc,updateControls);
    renderAwbGroups();

    // Populate CCM asset select
    const prevAsset=ccmAsset.value;
    ccmAsset.replaceChildren();
    if(!catalog.assets.length) {
      const opt=element('option','（请先上传归档色卡测量 JSON）'); opt.value=''; ccmAsset.append(opt);
    } else {
      for(const asset of [...catalog.assets].reverse()) {
        const opt=element('option',(asset.kind||'色卡测量')+' · '+asset.id.slice(-8));
        opt.value=asset.id; ccmAsset.append(opt);
      }
      if(catalog.assets.some(a=>a.id===prevAsset)) ccmAsset.value=prevAsset;
    }

    // Provenance & engine info
    for(const eng of catalog.engines) {
      const line=element('p',(engineLabels[eng.id]??eng.id)+' · '+(engineReady(eng)?'可用':'不可用')+' ','calibration-small');
      if(eng.sourceSha256) line.append(element('code',eng.sourceSha256.slice(0,16)+'…'));
      else if(eng.error) line.append(element('code',eng.error));
      archive.append(line);
    }
    const list=element('ul','','review-list');
    for(const [items,label] of [[catalog.samples,'Bayer RAW'],[catalog.frames,'实拍图'],[catalog.assets,'线性色卡测量']]) {
      for(const item of items) {
        const line=element('li',(item.metadata?.scene||item.scene||label)+' · ');
        line.append(element('code',item.id));list.append(line);
      }
    }
    archive.append(list.childElementCount?list:element('p','目前没有可引用的素材。','action-copy'));
  }
  function renderTasks() {
    tasks.replaceChildren();
    if(!catalog.tasks.length) {
      tasks.append(element('p','还没有标定任务。按上方 1→4 流水线选取 RAW 或色卡测量，登记后即可离线计算。','calibration-empty action-copy'));
      return;
    }
    for(const task of [...catalog.tasks].reverse()) {
      const card=element('article','','calibration-task');card.dataset.task=task.id;
      const head=element('div','','calibration-task-head');
      const title=element('h4',operations[task.operation]??task.operation);
      const tag=element('span',statuses[task.status]??task.status,
        'status-tag'+(task.status==='completed'?' ok':['failed','interrupted'].includes(task.status)?' blocked':''));
      head.append(title,tag);
      const count=task.inputs?.length;
      const provenance=element('p',[engineLabels[task.engine]??task.engine??'NumPy',count?count+' 份素材':'',task.id.slice(-8)].filter(Boolean).join(' · '),'calibration-small');
      card.append(head,provenance);
      if(task.error) card.append(element('p',message({message:task.error}),'calibration-task-error'));
      const actions=element('div','','button-row');
      if(['queued','failed','interrupted'].includes(task.status)) {
        const action=button(task.status==='queued'?'开始离线计算':'重新计算',()=>void run(task),'primary');
        action.dataset.primary='true';actions.append(action);
      }
      if(task.status==='completed') {
        const result=button('查看结果',()=>void inspect(task,'result'),'ghost');
        const plan=button('应用条件',()=>void inspect(task,'apply_plan'),'plain');
        result.setAttribute('aria-controls',outcome.id);plan.setAttribute('aria-controls',outcome.id);
        actions.append(result,plan);
      }
      if(actions.childElementCount) card.append(actions);
      if(selectedTask===task.id) card.classList.add('is-selected');
      tasks.append(card);
    }
  }
  async function load() {
    catalog=await request('overview');
    recovery.hidden=true;
    renderMaterials();
    renderTasks();
    syncStageView();
    const readyNames=catalog.engines.filter(engineReady).map(e=>engineLabels[e.id]??e.id);
    const inventory=catalog.samples.length+' 张 RAW · '+catalog.tasks.length+' 项任务';
    return inventory+(readyNames.length?' · 可用引擎：'+readyNames.join(' / '):' · 暂无可用离线引擎');
  }
  function showRecovery(text) {
    recovery.hidden=false;
    $('calibration-recovery-text').textContent=text;
    $('calibration-connect').hidden=Boolean(binding)||!showCamera;
    $('calibration-example').hidden=!showExample||Boolean(isExampleOpen?.());
  }
  const loadRecords=()=>perform('正在读取本组记录…',async()=>{
    const text=await load();
    return {text};
  });
  async function perform(pending,work) {
    if(busy||!binding) return;
    const current=++generation;
    busy=true;setStatus(pending);updateControls();
    let result;
    try {
      result=await work(current);
      if(generation===current) setStatus(result.text,result.tone);
    } catch(error) {
      if(generation!==current) return;
      setStatus(message(error),'error');
      if(!catalog) showRecovery('可以刷新记录，也可以先完成离线示例。');
    } finally {
      if(generation===current) {
        busy=false;updateControls();result?.focus?.();
      }
    }
  }
  function focusOutcome() {
    const heading=outcome.querySelector('h4');
    if(!heading) return;
    heading.tabIndex=-1;heading.focus({preventScroll:true});heading.scrollIntoView({block:'nearest'});
  }
  function focusTask(id) {
    const card=[...tasks.children].find(node=>node.dataset.task===id);
    const target=card?.querySelector('button')??card?.querySelector('h4');
    if(!target) return;
    if(target.tagName==='H4') target.tabIndex=-1;
    target.focus({preventScroll:true});target.scrollIntoView({block:'nearest'});
  }
  function showOutcome(task,children) {
    selectedTask=task.id;
    outcome.replaceChildren(...children);
    for(const card of tasks.children) card.classList.toggle('is-selected',card.dataset.task===task.id);
  }
  async function readResult(task) {
    const {result}=await request('result',{taskId:task.id});
    if(task.operation==='blc'&&channels.every(ch=>Number.isFinite(result?.parameters?.values?.[ch]))) {
      cachedBlcValues={taskId:task.id,values:result.parameters.values};
    }
    const name=operations[task.operation];
    const sources=element('details','','proof-details');
    sources.append(element('summary','计算来源'));
    const provenance=element('p',[result.executor,(result.inputArtifacts?.length??task.inputs?.length)?
      (result.inputArtifacts?.length??task.inputs?.length)+' 份输入':''].filter(Boolean).join(' · '),'calibration-small');
    sources.append(provenance);
    for(const [label,value] of [['输出 SHA-256',result.outputSha256],
      ['引擎 SHA-256',result.algorithm?.sourceSha256??task.engineSourceSha256]]) {
      if(typeof value!=='string'||!value) continue;
      const hash=element('p',label+' ','calibration-small');hash.append(element('code',value));sources.append(hash);
    }
    const actions=element('div','','button-row');
    actions.append(button('下载结果 JSON',()=>saveJson(result,task.operation+'-calibration-'+task.id+'.json'),'ghost'),
      button('应用条件',()=>void inspect(task,'apply_plan'),'plain'));
    showOutcome(task,[element('h4',name+'结果 · '+(engineLabels[task.engine]??task.engine??'NumPy')),resultVisual(task.operation,result.parameters,element),
      element('p','离线计算已完成。板端应用和画质仍待实拍验证。','calibration-small'),actions,sources]);
  }
  async function readPlan(task) {
    const {plan}=await request('apply_plan',{taskId:task.id});
    const mapping=plan.runtimeMapping;
    const explanations={declared:'该设备已声明 SDK 映射。经你确认后可由 Studio 相机助手执行上板并自动回读验证。',
      unavailable:'当前设备缺少匹配的 SDK 映射。请联系助教核对板卡、传感器和 SDK 版本。',
      unknown:'还需核对当前设备支持的 SDK 映射。'};
    const explanation=explanations[mapping?.status]??(plan.mappingAvailability==='unavailable'
      ?explanations.unavailable:explanations.unknown);
    const identifiers=Object.entries({板卡:plan.target?.board,传感器:plan.target?.sensorModel,SDK:plan.target?.sdkVersion}).filter(([,value])=>value);
    const info=element('p',identifiers.map(([label,value])=>label+' '+value).join(' · '),'calibration-small');
    const actions=element('div','','button-row');
    if(mapping?.status==='declared') {
      const awbNote=task.operation==='awb'
        ?'，并传入 options: { illuminantId: "'+(plan.availableIlluminantIds?.[0]??'<色温/光源ID>')+'" }'
          +(plan.availableIlluminantIds?.length?'（可选光源：'+plan.availableIlluminantIds.join(' / ')+'）':'')
        :'';
      const promptText='请用 vision_calibration_apply 将本组实验 '+binding+' 的 '+operations[task.operation]+' 标定任务 '+task.id+' 应用到相机'+awbNote+'，回读参数并拍验证帧对比画质。';
      actions.append(button('复制上板应用指令给 Studio 助手',async()=>{
        try {
          await navigator.clipboard.writeText(promptText);
          notify?.('已复制上板指令，直接粘贴发送给左侧 Studio 助手即可触发审批上板。');
        } catch {
          notify?.('请将以下指令发给 Studio 助手：'+promptText);
        }
      },'primary'));
    }
    if(showCapture) actions.append(button('去拍照对比画质',showCapture,'ghost'));
    actions.append(button('下载应用规划',()=>saveJson(plan,task.operation+'-apply-plan-'+task.id+'.json'),'plain'),
      button('返回结果',()=>void inspect(task,'result'),'plain'));
    showOutcome(task,[element('h4','应用条件 · '+operations[task.operation]),element('p',explanation,'action-copy'),
      ...(identifiers.length?[info]:[]),actions]);
  }
  async function inspect(task,action) {
    await perform(action==='result'?'正在读取计算结果…':'正在核对应用条件…',async()=>{
      await (action==='result'?readResult(task):readPlan(task));
      return {text:action==='result'?'已读取本组标定结果。':'已读取本组应用条件。',focus:focusOutcome};
    });
  }
  async function run(task) {
    await perform('正在提交离线计算…',async current=>{
      const asyncRun=task.engine==='ispstudio'||task.engine==='ispcal-lsc';
      let readback=await request(asyncRun?'run_async':'run',{taskId:task.id},true);
      if(asyncRun) {
        for(let checks=0;checks<110&&generation===current&&
            (readback.task.status==='running'||readback.pendingRequest?.status==='submitting');checks++) {
          setStatus(readback.task.status==='running'?'服务端正在计算，可留在这里查看结果。':'等待服务端确认本次计算…');
          await waiting(1100);
          if(generation!==current) fail('camera_binding_invalid');
          readback=await request('task',{taskId:task.id});
        }
      }
      await load();
      if(readback.task.status==='completed') {
        try {await readResult(readback.task);}
        catch {
          return {text:'计算已完成。暂时读不到回执，请从当前任务重新查看结果。',tone:'error',focus:()=>focusTask(task.id)};
        }
        return {text:'标定计算完成。',tone:'success',focus:focusOutcome};
      }
      if(readback.task.status==='failed'||readback.pendingRequest?.status==='request_failed') {
        return {text:message({message:readback.task.error??readback.pendingRequest?.error}),tone:'error',focus:()=>focusTask(task.id)};
      }
      if(readback.task.status==='running') return {text:'服务端仍在计算。稍后刷新记录查看结果。'};
      if(readback.task.status==='interrupted') return {text:'计算已中断，可在当前任务重新计算。',tone:'error',focus:()=>focusTask(task.id)};
      return {text:'服务端尚未确认开始计算。请先刷新记录，核对任务状态。'};
    });
  }
  async function readFile(input) {
    const file=input.files[0];
    if(!file) fail('camera_calibration_invalid');
    if(file.size>1024*1024) fail('camera_calibration_file_too_large');
    try {return JSON.parse(await file.text());}
    catch {fail('camera_calibration_invalid');}
  }
  darkForm.onsubmit=event=>{
    event.preventDefault();
    if(createDark.disabled) return;
    void perform('正在登记黑电平任务…',async()=>{
      const engine=selectedEngine();
      const input={sampleIds:[...selected],sensorMode:sensorMode.value.trim(),darkConfirmed:confirmed.checked,...(engine?{engine}:{})};
      const result=await request('create_dark',{input},true);
      await load();
      const text=result.reused?'已找到这组素材的已有黑电平任务。':'黑电平任务已登记，可以开始离线计算。';
      return {text,tone:'success',focus:()=>focusTask(result.task.id)};
    });
  };
  lscForm.onsubmit=event=>{
    event.preventDefault();
    if(createLsc.disabled) return;
    void perform('正在登记镜头阴影任务…',async()=>{
      const engine=selectedEngine();
      const blackLevels=readBlackLevels('calibration-lsc-bl-',$);
      const luxSamples=parseLuxList(lscLux.value);
      const input={
        sampleIds:[...selectedLsc],sensorMode:lscMode.value.trim(),illuminantId:lscIlluminant.value.trim(),
        blackLevels,grid:{rows:Number(lscRows.value),cols:Number(lscCols.value)},luxSamples,...(engine?{engine}:{}),
      };
      const result=await request('create_lsc',{input},true);
      await load();
      const text=result.reused?'已找到这组素材的已有镜头阴影任务。':'镜头阴影任务已登记，可以开始离线计算。';
      return {text,tone:'success',focus:()=>focusTask(result.task.id)};
    });
  };
  ccmUploadForm.onsubmit=event=>{
    event.preventDefault();
    void perform('正在归档色卡测量…',async current=>{
      const input=await readFile($('calibration-ccm-upload-file'));
      if(current!==generation) fail('camera_binding_invalid');
      const created=await request('import_measurement',{input},true);
      await load();ccmUploadForm.reset();
      if(created?.asset?.id) ccmAsset.value=created.asset.id;
      updateControls();
      return {text:'色卡测量已归档，可直接登记色彩矩阵任务。',tone:'success'};
    });
  };
  ccmForm.onsubmit=event=>{
    event.preventDefault();
    if(createCcm.disabled) return;
    void perform('正在登记色彩矩阵任务…',async()=>{
      const engine=selectedEngine();
      const input={assetId:ccmAsset.value,...(engine?{engine}:{})};
      const result=await request('create_ccm',{input},true);
      await load();
      const text=result.reused?'已找到该测量资产的已有 CCM 任务。':'色彩矩阵任务已登记，可以开始离线计算。';
      return {text,tone:'success',focus:()=>focusTask(result.task.id)};
    });
  };
  awbForm.onsubmit=event=>{
    event.preventDefault();
    if(createAwb.disabled) return;
    void perform('正在登记白平衡任务…',async()=>{
      const engine=selectedEngine();
      const blackLevels=readBlackLevels('calibration-awb-bl-',$);
      const groups=awbGroups.map(g=>({
        illuminantId:g.illuminantId.trim(),
        colorTemperatureK:Number(g.colorTemperatureK),
        roi:{x:Number(g.x),y:Number(g.y),width:Number(g.width),height:Number(g.height)},
        sampleIds:[...g.sampleIds],
      }));
      const input={sensorMode:awbMode.value.trim(),blackLevels,groups,...(engine?{engine}:{})};
      const result=await request('create_awb',{input},true);
      await load();
      const text=result.reused?'已找到这组光源的已有白平衡任务。':'白平衡任务已登记，可以开始离线计算。';
      return {text,tone:'success',focus:()=>focusTask(result.task.id)};
    });
  };
  fileForm.onsubmit=event=>{
    event.preventDefault();
    void perform('正在登记标定任务…',async current=>{
      const task=await readFile($('calibration-task-file'));
      if(current!==generation) fail('camera_binding_invalid');
      if(!task||!Object.hasOwn(operations,task.operation)||!Array.isArray(task.inputs)) fail('camera_calibration_invalid');
      const ready=readyEngineList(task.operation);
      const engine=task.engine??ready[0]??'numpy';
      const result=await request('create',{input:{...task,engine}},true);
      await load();fileForm.reset();
      return {text:'任务已登记，可以开始离线计算。',tone:'success',focus:()=>focusTask(result.task.id)};
    });
  };
  measurementForm.onsubmit=event=>{
    event.preventDefault();
    void perform('正在归档色卡测量…',async current=>{
      const input=await readFile($('calibration-measurement-file'));
      if(current!==generation) fail('camera_binding_invalid');
      await request('import_measurement',{input},true);
      await load();measurementForm.reset();
      return {text:'色卡测量已归档，可在色彩矩阵步骤或素材列表查看。',tone:'success'};
    });
  };

  $('calibration-connect').onclick=showCamera;
  $('calibration-capture').onclick=showCapture;
  $('calibration-lsc-fill-blc').onclick=()=>void fillBlcInto('lsc');
  $('calibration-awb-fill-blc').onclick=()=>void fillBlcInto('awb');
  $('calibration-ccm-template').onclick=downloadCcmTemplate;
  $('calibration-awb-add-group').onclick=()=>{
    if(awbGroups.length>=8) return;
    const defaults=[['TL84','4000'],['D50','5000'],['CWF','4150'],['H','2300'],['D75','7500'],['LED','5600']];
    const pick=defaults.find(([id])=>!awbGroups.some(g=>g.illuminantId===id))??['L'+(awbGroups.length+1),'5000'];
    awbGroups.push({illuminantId:pick[0],colorTemperatureK:pick[1],x:'160',y:'120',width:'160',height:'120',sampleIds:new Set()});
    renderAwbGroups();updateControls();
  };
  for(const id of ['calibration-example','calibration-raw-example']) $(id).onclick=showExample;
  for(const [id,action] of [['calibration-capture',showCapture],['calibration-example',showExample],['calibration-raw-example',showExample]]) {
    $(id).hidden=!action;
  }
  engineSelect.addEventListener('change',()=>{
    if(engineSelect.value) stageEngineChoice.set(activeStage,engineSelect.value);
    updateControls();
  });
  for(const input of [sensorMode,confirmed,lscMode,lscIlluminant,lscRows,lscCols,lscLux,
    $('calibration-lsc-bl-r'),$('calibration-lsc-bl-gr'),$('calibration-lsc-bl-gb'),$('calibration-lsc-bl-b'),
    ccmAsset,awbMode,$('calibration-awb-bl-r'),$('calibration-awb-bl-gr'),$('calibration-awb-bl-gb'),$('calibration-awb-bl-b')]) {
    if(input) input.addEventListener(input.type==='checkbox'||input.tagName==='SELECT'?'change':'input',updateControls);
  }
  refresh.onclick=loadRecords;
  panel.addEventListener('toggle',()=>{if(panel.open&&!catalog) void loadRecords();});

  function syncBinding() {
    const next=getBinding()?.experimentId;
    if(next===binding) {
      if(!recovery.hidden) $('calibration-example').hidden=!showExample||Boolean(isExampleOpen?.());
      return;
    }
    generation++;
    binding=next;catalog=undefined;busy=false;selectedTask=undefined;cachedBlcValues=null;
    selected.clear();selectedLsc.clear();candidates.clear();
    for(const g of awbGroups) g.sampleIds.clear();
    tasks.replaceChildren();outcome.replaceChildren();archive.replaceChildren();
    samples.replaceChildren();lscSamples.replaceChildren();awbGroupsEl.replaceChildren();
    darkForm.reset();lscForm.reset();ccmForm.reset();ccmUploadForm.reset();awbForm.reset();fileForm.reset();measurementForm.reset();
    recovery.hidden=Boolean(binding);
    setStatus(binding?'展开后读取本组素材和任务。':'本组相机实验尚未关联。');
    if(!binding) showRecovery('关联后可使用本组的 Bayer RAW 和测量记录。');
    updateControls();
    if(panel.open&&binding) void loadRecords();
  }
  async function refreshRecords() {
    if(!binding||busy) return;
    if(!panel.open&&!catalog) return;
    try {
      const text=await load();
      setStatus(text);
    } catch {}
  }
  setStatus('本组相机实验尚未关联。');
  showRecovery('关联后可使用本组的 Bayer RAW 和测量记录。');
  updateControls();
  return {syncBinding,refreshRecords};
}
