const operations={blc:'黑电平',lsc:'镜头阴影',ccm:'色彩矩阵',awb:'白平衡'};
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
  camera_calibration_invalid:'请选择符合格式的任务或测量 JSON。',
  camera_calibration_sample_unavailable:'所选 RAW 缺少有效采集记录。刷新后重新选择。',
  vision_calibration_invalid_request:'标定输入格式有误，请检查样本 ID、采集条件和选项。',
  vision_calibration_input_kind_mismatch:'请选择符合该算法的 RAW 样本或色卡测量。',
  vision_calibration_capture_metadata_conflict:'曝光或增益与样本归档记录不一致，请重新选择。',
  vision_calibration_ispstudio_unavailable:'服务端 ISPStudio 当前不可用。可以查看已保存的结果。',
  vision_calibration_mixed_capture_modes_or_exposure:'所选 RAW 的采集设置不一致。使用同模式、同曝光、同增益的一组重新登记。',
  vision_calibration_black_levels_or_grid_required:'镜头阴影和白平衡需要四通道黑电平。镜头阴影还需网格尺寸。',
  vision_calibration_blocked_light_dark_capture_required:'黑电平标定需要完全遮光的暗场 RAW。',
  vision_calibration_dark_sample_light_leak_saturation_or_drift:'暗场存在漏光、饱和或漂移，请核对遮光并重新采集。',
  vision_calibration_at_least_three_frames_required:'请选择至少三张符合条件的 RAW。',
  vision_calibration_illumination_nonuniform:'平场光照不够均匀，请核对照度网格记录或重新采集。',
  vision_calibration_flat_field_saturated:'平场 RAW 有饱和像素，请降低曝光后重新采集。',
  vision_calibration_ccm_training_or_heldout_residual_exceeded:'色卡拟合误差超过阈值，请核对参考色值、测量区域和训练／验证划分。',
  vision_calibration_capacity_exceeded:'服务端计算资源忙，请稍后重试当前任务。',
  vision_calibration_task_busy:'服务端正在计算该任务，请刷新记录。',
};
const message=error=>errors[error?.message]??(error?.message?.startsWith('vision_calibration_')
  ?'标定未完成。请核对素材和采集条件。技术回执 '+error.message
  :'标定暂未完成，请刷新记录后重试。');
const fail=code=>{throw new Error(code);};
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
      const spread=statistics?.[channel]?.frameMeanSpreadCodes;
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

export function createCalibrationPanel({key,$,element,button,getBinding,showCamera,showCapture,showExample,isExampleOpen}) {
  const panel=$('calibration-workbench'), status=$('calibration-status');
  const body=$('calibration-body'), tasks=$('calibration-tasks'), outcome=$('calibration-outcome');
  const refresh=$('calibration-refresh'), darkForm=$('calibration-dark-form'), createDark=$('calibration-create-dark');
  const samples=$('calibration-dark-samples'), archive=$('calibration-materials'), count=$('calibration-sample-count');
  const fileForm=$('calibration-file-form'), measurementForm=$('calibration-measurement-form');
  const sensorMode=$('calibration-sensor-mode'), confirmed=$('calibration-dark-confirmed');
  const recovery=$('calibration-recovery'), noRaw=$('calibration-no-raw');
  let binding,catalog,selectedTask,busy=false,generation=0;
  let candidates=new Map(),selected=new Set();

  function setStatus(text,tone='') {
    status.textContent=text;
    status.dataset.tone=tone;
  }
  function updateControls() {
    const ready=catalog?.engines.some(engine=>engine.id==='ispstudio'&&engine.available&&engine.sourceSha256);
    const settings=candidates.get(selected.values().next().value)?.settings;
    body.hidden=!catalog;
    refresh.hidden=!binding;
    refresh.disabled=busy;
    $('calibration-create').disabled=busy||!ready;
    $('calibration-import').disabled=busy||!catalog;
    $('calibration-task-file').disabled=busy;
    $('calibration-measurement-file').disabled=busy;
    sensorMode.disabled=busy;
    confirmed.disabled=busy;
    const modeValid=/^[A-Za-z0-9_-]{1,128}$/.test(sensorMode.value.trim());
    createDark.disabled=busy||!ready||selected.size<3||!modeValid||!confirmed.checked;
    const next=!ready?'ISPStudio 暂时不可用。':!modeValid?'填写相机模式 ID 后才能登记。':!confirmed.checked?'请确认采集条件和遮光。':'已具备登记条件。';
    count.textContent=selected.size+' 张已选'+(selected.size<3?'，还需 '+(3-selected.size)+' 张同条件 RAW。':'。 '+next);
    for(const check of samples.querySelectorAll('input')) {
      check.disabled=busy||!check.checked&&(selected.size>=32||(settings&&candidates.get(check.value)?.settings!==settings));
    }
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
  function renderMaterials() {
    samples.replaceChildren();archive.replaceChildren();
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
    noRaw.hidden=candidates.size>0;
    darkForm.hidden=!noRaw.hidden;
    $('calibration-raw-help').textContent=!catalog.samples.length
      ?'本组还没有 Bayer RAW。遮住镜头，在同一相机模式、曝光和增益下采集并归档至少三张。'
      :'现有归档中找不到三张同条件、带曝光与增益记录的 RAW。请补采后刷新。';
    for(const {sample} of candidates.values()) {
      const {scene,exposureUs,gain,width,height,bitDepth,bayer}=sample.metadata;
      const label=element('label','','calibration-sample');
      const check=element('input');check.type='checkbox';check.value=sample.id;check.checked=selected.has(sample.id);
      check.onchange=()=>{
        if(check.checked) selected.add(sample.id);else selected.delete(sample.id);
        confirmed.checked=false;updateControls();
      };
      const text=element('span','','calibration-sample-info');
      const heading=element('span','','calibration-sample-name');
      const sampleRef=element('code',sample.id.slice(-8));sampleRef.title=sample.id;
      heading.append(element('strong',scene||'Bayer RAW'),sampleRef);
      text.append(heading,
        element('small',[width&&height?width+' × '+height:'',bitDepth?bitDepth+' bit':'',bayer,
          number(exposureUs/1000)+' ms',number(gain)+'×'].filter(Boolean).join(' · ')));
      label.append(check,text);samples.append(label);
    }
    const engines=catalog.engines.find(engine=>engine.id==='ispstudio');
    if(engines?.sourceSha256) {
      const source=element('p','ISPStudio 引擎 SHA-256 ','calibration-small');
      source.append(element('code',engines.sourceSha256));archive.append(source);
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
      tasks.append(element('p','还没有任务。选取同条件暗场 RAW，或导入标定任务。','calibration-empty action-copy'));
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
      const provenance=element('p',[task.engine==='ispstudio'?'ISPStudio':'NumPy',count?count+' 份素材':'',task.id.slice(-8)].filter(Boolean).join(' · '),'calibration-small');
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
    renderMaterials();renderTasks();
    const ready=catalog.engines.some(engine=>engine.id==='ispstudio'&&engine.available&&engine.sourceSha256);
    const inventory=catalog.samples.length+' 张 RAW · '+catalog.tasks.length+' 项任务';
    return inventory+(ready?'':' · ISPStudio 暂不可用');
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
    showOutcome(task,[element('h4',name+'结果'),resultVisual(task.operation,result.parameters,element),
      element('p','计算已完成。板端应用和画质仍待实拍验证。','calibration-small'),actions,sources]);
  }
  async function readPlan(task) {
    const {plan}=await request('apply_plan',{taskId:task.id});
    const mapping=plan.runtimeMapping;
    const explanations={declared:'该设备已声明 SDK 映射。应用前核对运行模式与原始 ISP 快照。',
      unavailable:'当前设备缺少匹配的 SDK 映射。请联系助教核对板卡、传感器和 SDK 版本。',
      unknown:'还需核对当前设备支持的 SDK 映射。'};
    const explanation=explanations[mapping?.status]??(plan.mappingAvailability==='unavailable'
      ?explanations.unavailable:explanations.unknown);
    const identifiers=Object.entries({板卡:plan.target?.board,传感器:plan.target?.sensorModel,SDK:plan.target?.sdkVersion}).filter(([,value])=>value);
    const info=element('p',identifiers.map(([label,value])=>label+' '+value).join(' · '),'calibration-small');
    const actions=element('div','','button-row');
    actions.append(button('下载应用规划',()=>saveJson(plan,task.operation+'-apply-plan-'+task.id+'.json'),'ghost'),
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
      const asyncRun=task.engine==='ispstudio';
      let readback=await request(asyncRun?'run_async':'run',{taskId:task.id},true);
      if(asyncRun) {
        for(let checks=0;checks<35&&generation===current&&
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
      const input={sampleIds:[...selected],sensorMode:sensorMode.value.trim(),darkConfirmed:confirmed.checked};
      const result=await request('create_dark',{input},true);
      await load();
      const text=result.reused?'已找到这组素材的已有任务。':'黑电平任务已登记。可以开始离线计算。';
      return {text,tone:'success',focus:()=>focusTask(result.task.id)};
    });
  };
  fileForm.onsubmit=event=>{
    event.preventDefault();
    void perform('正在登记标定任务…',async current=>{
      const task=await readFile($('calibration-task-file'));
      if(current!==generation) fail('camera_binding_invalid');
      if(!task||!Object.hasOwn(operations,task.operation)||!Array.isArray(task.inputs)) fail('camera_calibration_invalid');
      const result=await request('create',{input:{...task,engine:'ispstudio'}},true);
      await load();fileForm.reset();
      return {text:'任务已登记。可以开始离线计算。',tone:'success',focus:()=>focusTask(result.task.id)};
    });
  };
  measurementForm.onsubmit=event=>{
    event.preventDefault();
    void perform('正在归档色卡测量…',async current=>{
      const input=await readFile($('calibration-measurement-file'));
      if(current!==generation) fail('camera_binding_invalid');
      await request('import_measurement',{input},true);
      await load();measurementForm.reset();
      return {text:'色卡测量已归档。可在本组素材中查看测量 ID。',tone:'success'};
    });
  };
  $('calibration-connect').onclick=showCamera;
  $('calibration-capture').onclick=showCapture;
  for(const id of ['calibration-example','calibration-raw-example']) $(id).onclick=showExample;
  for(const [id,action] of [['calibration-capture',showCapture],['calibration-example',showExample],['calibration-raw-example',showExample]]) {
    $(id).hidden=!action;
  }
  sensorMode.oninput=confirmed.onchange=updateControls;
  refresh.onclick=loadRecords;
  panel.addEventListener('toggle',()=>{if(panel.open&&!catalog) void loadRecords();});
  function syncBinding() {
    const next=getBinding()?.experimentId;
    if(next===binding) {
      if(!recovery.hidden) $('calibration-example').hidden=!showExample||Boolean(isExampleOpen?.());
      return;
    }
    generation++;
    binding=next;catalog=undefined;busy=false;selectedTask=undefined;
    selected.clear();candidates.clear();
    tasks.replaceChildren();outcome.replaceChildren();archive.replaceChildren();samples.replaceChildren();
    darkForm.reset();fileForm.reset();measurementForm.reset();
    recovery.hidden=Boolean(binding);
    setStatus(binding?'展开后读取本组素材和任务。':'本组相机实验尚未关联。');
    if(!binding) showRecovery('关联后可使用本组的 Bayer RAW 和测量记录。');
    updateControls();
    if(panel.open&&binding) void loadRecords();
  }
  setStatus('本组相机实验尚未关联。');
  showRecovery('关联后可使用本组的 Bayer RAW 和测量记录。');
  updateControls();
  return {syncBinding};
}
