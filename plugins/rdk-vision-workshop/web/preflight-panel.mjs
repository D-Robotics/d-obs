const checks={service:'相机服务',board:'X5 板端连接',frame:'当前画面'};
const states={waiting:'待检查',checking:'检查中',passed:'通过',blocked:'待处理'};
const fixes={
  camera_credential_missing:'已找到相机连接配置，但缺少凭据文件。请在相机插件重新配置相机凭据，再刷新。',
  camera_binding_required:'请选择本组相机实验，再重新检查 X5。',
  camera_unconfigured:'先在相机插件设置服务地址和连接凭据，再回来检查。',
  camera_configuration_invalid:'运行相机插件的连接自检，核对服务地址和私有连接配置。',
  camera_auth_required:'检查 Studio 是否登录了有权访问本组实验的账号，再重新检查。',
  camera_service_unreachable:'相机服务暂时连不上。若服务在本机，确认它已启动；若在远程，检查网络和服务地址。',
  camera_service_error:'相机服务本次未完成检查。请运行相机插件的连接自检，再重新检查。',
  camera_response_invalid:'相机服务回执不完整。请助教核对插件和相机服务版本。',
  camera_archive_missing:'重新选择当前身份可访问的相机实验。',
  vision_device_adapter_required:'让助教确认本组的板端适配器，再重新关联实验。',
  vision_device_transport_failed:'检查板卡供电、Studio 设备连接和相机服务的板端转发。',
  camera_capture_unconfirmed:'板端未及时响应。检查连接和转发，再重试预检。',
  camera_sdk_unavailable:'让助教检查设备 SDK 与相机模式。',
  camera_recovery_required:'先用相机插件核对并恢复 ISP 与采流，再检查画面。',
  camera_stream_not_running:'在相机实验里点亮并打开预览，再重试。',
  camera_live_frame_stale:'预览帧未推进。检查当前采流后再试。',
  vision_device_preview_frame_stale:'预览帧未推进。检查当前采流后再试。',
  camera_live_receipt_invalid:'相机服务缺少可验证的实时帧回执。请助教检查服务版本。',
};
const pending={status:'waiting'};
const freshnessMs=120000;

export function createPreflightPanel({key,$,element,button,notify,getBinding,showCamera,isCameraVisible}) {
  let binding;
  let observation;
  let posting=false;
  let checking=false;
  let expired=false;
  let pollError;
  const fresh=()=>!pollError&&observation?.completedAt&&Date.now()-Date.parse(observation.completedAt)<freshnessMs;
  async function request(method='GET',background=false) {
    const response=await fetch('/camera/preflight',{method,signal:AbortSignal.timeout(10000),headers:{'X-Workshop-Session':key,
      ...(background?{'X-Workshop-Poll':'1'}:{}),
      ...(method==='POST'?{'Content-Type':'application/json'}:{})}});
    if(response.status===404) throw new Error('实验链接已失效，请从 Studio 学员对话重新打开课堂工作台。');
    const result=await response.json();
    if(!response.ok) throw new Error(result.error==='camera_capture_busy'?'相机有操作正在进行，请稍后重试。':'预检暂时无法运行。');
    return result.preflight;
  }
  async function poll() {
    if(checking||posting||!key||document.hidden) return;
    const current=binding;
    checking=true;
    try {
      const next=await request('GET',true);
      if(current!==binding||posting) return;
      const nextExpired=Boolean(next?.completedAt&&Date.now()-Date.parse(next.completedAt)>=freshnessMs);
      if(JSON.stringify(next)!==JSON.stringify(observation)||expired!==nextExpired||pollError) {
        observation=next;expired=nextExpired;pollError=undefined;render();
      }
    } catch(error) {
      if(current!==binding||posting) return;
      const hint=error.message.startsWith('实验链接已失效')?error.message:'暂时读不到预检结果。确认 Studio 仍在运行，或点击“刷新状态”。';
      if(pollError!==hint) {pollError=hint;render();}
    }
    finally {checking=false;}
  }
  async function start() {
    if(posting||observation?.running) return;
    const current=binding;
    posting=true;
    render();
    try {
      const next=await request('POST');
      if(current===binding) {observation=next;expired=false;}
    } catch(error) {notify(error.message);}
    finally {posting=false;render();}
  }
  function render() {
    const status=$('preflight-status'),list=$('preflight-checks'),actions=$('preflight-actions');
    const busy=posting||observation?.running;
    const ready=!pollError&&!expired&&Object.keys(checks).every(key=>observation?.checks[key]?.status==='passed');
    status.textContent=pollError?'预检状态未更新':busy?'检查中':expired?'回执已过期':ready?'三项通过':observation?'查看检查结果':'待检查';
    status.className='status-tag'+(ready?' ok':'');
    list.replaceChildren();actions.replaceChildren();
    if(pollError) {
      list.append(element('p',pollError+(observation?' 下方显示上次读取的记录。':''),'preflight-error'));
      actions.append(button('刷新状态',poll,'primary'));
    }
    for(const [id,label] of Object.entries(checks)) {
      const result=observation?.checks[id]??pending;
      const card=element('article','','preflight-check');
      card.append(element('h3',label),element('span',states[result.status]??states.waiting,
        'status-tag'+(result.status==='passed'&&!expired&&!pollError?' ok':result.status==='blocked'?' blocked':'')));
      if(result.code) card.append(element('p',fixes[result.code]??('检查未完成 · '+result.code),'preflight-error'));
      if(result.status==='passed'&&id==='board') card.append(element('p',[result.board,result.sensorModel,result.mode].filter(Boolean).join(' · ')));
      if(result.status==='passed'&&id==='frame') card.append(element('p',result.width+' × '+result.height+' · 已验证 SDK 帧时间推进'));
      if(result.checkedAt) card.append(element('p','检查时间 '+new Date(result.checkedAt).toLocaleTimeString('zh-CN',{hour12:false})));
      list.append(card);
    }
    const check=button(observation?'重新检查':'运行连接预检',start,'primary');
    check.disabled=Boolean(busy);if(!pollError) actions.append(check);
    if(!binding&&!isCameraVisible?.()) actions.append(button('去关联相机实验',showCamera,'plain'));
    else if(!busy&&!isCameraVisible?.()&&['camera_archive_missing','vision_device_adapter_required'].some(code=>
      Object.values(observation?.checks??{}).some(result=>result.code===code))) {
      actions.append(button('核对本组相机实验',showCamera,'plain'));
    }
  }
  function syncBinding() {
    const next=getBinding()?.experimentId??null;
    if(next===binding) {render();return;}
    binding=next;observation=undefined;expired=false;pollError=undefined;
    render();void poll();
  }
  return {syncBinding,poll,render,receipt:()=>fresh()?observation:undefined};
}
