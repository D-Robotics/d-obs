import { OPS_OBSERVABILITY_METRIC_QUERY_SCRIPT } from './observability-page-metric-query.js';
import { OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT } from './observability-page-signal-logs.js';
import { OPS_OBSERVABILITY_BOARD_EDITOR_SCRIPT } from './observability-page-board-editor.js';

/**
 * 观测查询（指标/日志/自定义面板）与边缘设备视图的客户端逻辑。
 * 依赖外层脚本提供的共享工具：state、base、$、make、add、apiHeaders、toast、when。
 */

export const OPS_OBSERVABILITY_SCRIPT_SIGNALS =
  `
      // ============ 零依赖折线图渲染器（观测查询 / 设备 / 自定义面板共用） ============
      const SIGNALS_CHART_COLORS = ['#3b82f6','#10b981','#f59e0b','#ef4444','#8b5cf6','#06b6d4','#ec4899','#84cc16'];
      function signalsFormatValue(value){const n=Number(value)||0;const abs=Math.abs(n);if(abs>=1e9)return (n/1e9).toFixed(1)+'G';if(abs>=1e6)return (n/1e6).toFixed(1)+'M';if(abs>=1e3)return (n/1e3).toFixed(1)+'k';if(abs>=10)return n.toFixed(0);if(abs>=1)return n.toFixed(2);if(abs===0)return '0';return n.toFixed(3)}
      function signalsFormatTs(ts,windowMinutes){const date=new Date(Number(ts));if(!Number.isFinite(date.getTime()))return '';const pad=v=>String(v).padStart(2,'0');if(windowMinutes<=1440)return pad(date.getHours())+':'+pad(date.getMinutes());return (date.getMonth()+1)+'/'+date.getDate()+' '+pad(date.getHours())+':00'}
      // series: [{name, points:[{ts,value}]}]; 渲染 SVG 折线 + 网格 + 图例。
      function renderSignalsChart(container,series,windowMinutes,mode,onZoom,unit,window){const formatValue=value=>boardFormatValue(value,unit);container.replaceChildren();const usable=series.filter(item=>item.points&&item.points.length);if(!usable.length){container.appendChild(make('div','signals-empty','所选范围内没有数据点'));return}
        const width=Math.max(320,container.clientWidth||640);const height=200;const padL=52;const padR=12;const padT=10;const padB=24;
        let minV=Infinity,maxV=-Infinity,minT=Infinity,maxT=-Infinity;usable.forEach(item=>item.points.forEach(p=>{minV=Math.min(minV,p.value);maxV=Math.max(maxV,p.value);minT=Math.min(minT,p.ts);maxT=Math.max(maxT,p.ts)}));
        if(window){minT=Math.min(minT,window.fromMs);maxT=Math.max(maxT,window.toMs)}if(minT===maxT){maxT=minT+60000}if(minV===maxV){maxV=minV+1}const padV=(maxV-minV)*0.08;minV-=padV;maxV+=padV;
        const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 '+width+' '+height);svg.setAttribute('role','img');svg.setAttribute('aria-label','时序折线图');
        const x=ts=>padL+((ts-minT)/(maxT-minT))*(width-padL-padR);const y=v=>padT+(1-(v-minV)/(maxV-minV))*(height-padT-padB);
        for(let i=0;i<=3;i++){const value=minV+(maxV-minV)*(i/3);const gy=y(value);const line=document.createElementNS('http://www.w3.org/2000/svg','line');line.setAttribute('x1',padL);line.setAttribute('x2',width-padR);line.setAttribute('y1',gy);line.setAttribute('y2',gy);line.setAttribute('stroke','rgba(148,163,184,.18)');line.setAttribute('stroke-width','1');svg.appendChild(line);
          const label=document.createElementNS('http://www.w3.org/2000/svg','text');label.setAttribute('x',padL-6);label.setAttribute('y',gy+4);label.setAttribute('text-anchor','end');label.setAttribute('font-size','10');label.setAttribute('fill','var(--muted)');label.textContent=formatValue(value);svg.appendChild(label)}
        const tickCount=window?(width<450?3:5):Math.min(5,usable[0].points.length);for(let i=0;i<tickCount;i++){const ts=minT+(maxT-minT)*(tickCount===1?0:i/(tickCount-1));const tx=x(ts);const tlabel=document.createElementNS('http://www.w3.org/2000/svg','text');tlabel.setAttribute('x',Math.min(Math.max(tx,padL),width-padR));tlabel.setAttribute('y',height-6);tlabel.setAttribute('text-anchor','middle');tlabel.setAttribute('font-size','10');tlabel.setAttribute('fill','var(--muted)');tlabel.textContent=signalsFormatTs(ts,windowMinutes||240);svg.appendChild(tlabel)}
        if(mode==='bar'){const slot=(width-padL-padR)/Math.max(1,usable[0].points.length);const barW=Math.max(1.5,slot/usable.length*0.72);usable.forEach((item,index)=>{const color=SIGNALS_CHART_COLORS[index%SIGNALS_CHART_COLORS.length];item.points.forEach(p=>{const top=y(p.value);const bottom=height-padB;const rect=document.createElementNS('http://www.w3.org/2000/svg','rect');rect.setAttribute('x',(x(p.ts)-slot/2+index*(slot/usable.length)).toFixed(1));rect.setAttribute('y',top.toFixed(1));rect.setAttribute('width',barW.toFixed(1));rect.setAttribute('height',Math.max(0.5,bottom-top).toFixed(1));rect.setAttribute('fill',color);rect.setAttribute('opacity','0.85');const tip=document.createElementNS('http://www.w3.org/2000/svg','title');tip.textContent=item.name+' '+formatValue(p.value);rect.appendChild(tip);svg.appendChild(rect)})})}
        else{usable.forEach((item,index)=>{
            const color=SIGNALS_CHART_COLORS[index%SIGNALS_CHART_COLORS.length];
            const connected=index=>index>0&&(!item.bucketMs||item.points[index].ts-item.points[index-1].ts<=item.bucketMs*1.5);
            const d=item.points.map((point,i)=>(connected(i)?'L':'M')+x(point.ts).toFixed(1)+' '+y(point.value).toFixed(1)).join(' ');
            const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d',d);path.setAttribute('fill','none');path.setAttribute('stroke',color);path.setAttribute('stroke-width','1.6');path.setAttribute('stroke-linejoin','round');svg.appendChild(path);
            item.points.forEach((point,i)=>{
              if(connected(i)||(i+1<item.points.length&&connected(i+1)))return;
              const dot=document.createElementNS('http://www.w3.org/2000/svg','circle');dot.setAttribute('cx',x(point.ts));dot.setAttribute('cy',y(point.value));dot.setAttribute('r','3');dot.setAttribute('fill',color);svg.appendChild(dot);
            });
          })}
        const crosshair=document.createElementNS('http://www.w3.org/2000/svg','line');crosshair.setAttribute('y1',padT);crosshair.setAttribute('y2',height-padB);crosshair.setAttribute('stroke','rgba(148,163,184,.5)');crosshair.setAttribute('stroke-width','1');crosshair.setAttribute('visibility','hidden');svg.appendChild(crosshair);
        container.appendChild(svg);
        const tip=make('div','signals-chart-tip');tip.style.display='none';container.appendChild(tip);
        svg.addEventListener('mousemove',event=>{const bounds=svg.getBoundingClientRect();const scale=(bounds.width||width)/width;const mx=(event.clientX-bounds.left)/scale;if(mx<padL||mx>width-padR){tip.style.display='none';crosshair.setAttribute('visibility','hidden');return}
          const hoverTs=minT+(mx-padL)/(width-padL-padR)*(maxT-minT);let nearest=usable[0].points[0].ts;usable.forEach(item=>item.points.forEach(p=>{if(Math.abs(p.ts-hoverTs)<Math.abs(nearest-hoverTs))nearest=p.ts}));
          crosshair.setAttribute('x1',x(nearest).toFixed(1));crosshair.setAttribute('x2',x(nearest).toFixed(1));crosshair.setAttribute('visibility','visible');
          tip.replaceChildren();add(tip,'strong','',signalsFormatTs(nearest,windowMinutes||240));usable.forEach((item,index)=>{const bp=item.points.find(point=>point.ts===nearest);const row=make('span');const swatch=make('span','swatch');swatch.style.background=SIGNALS_CHART_COLORS[index%SIGNALS_CHART_COLORS.length];row.appendChild(swatch);row.appendChild(document.createTextNode(item.name+' · '+(bp?formatValue(bp.value):'此时无数据点')));tip.appendChild(row)});
          tip.style.display='flex';const tw=tip.offsetWidth||120;tip.style.left=Math.min(Math.max(x(nearest)*scale-tw/2,0),Math.max(0,(container.clientWidth||320)-tw))+'px';tip.style.top='4px'});
        svg.addEventListener('mouseleave',()=>{tip.style.display='none';crosshair.setAttribute('visibility','hidden')});
        if(onZoom){svg.style.cursor='crosshair';let brushStartX=null;const brushRect=make('div','signals-chart-brush');brushRect.style.display='none';container.appendChild(brushRect);
          svg.addEventListener('pointerdown',event=>{if(event.button!==0)return;brushStartX=event.clientX;brushRect.style.display='none';tip.style.display='none';try{svg.setPointerCapture(event.pointerId)}catch{}});
          svg.addEventListener('pointermove',event=>{if(brushStartX==null)return;const offset=event.clientX-brushStartX;if(Math.abs(offset)<4){brushRect.style.display='none';return}
            const bounds=container.getBoundingClientRect();brushRect.style.display='block';brushRect.style.left=Math.min(brushStartX,event.clientX)-bounds.left+'px';brushRect.style.width=Math.abs(offset)+'px';brushRect.style.top='0px';brushRect.style.height='100%'});
          svg.addEventListener('pointerup',event=>{if(brushStartX==null)return;const offset=event.clientX-brushStartX;const startX=brushStartX;brushStartX=null;brushRect.style.display='none';if(Math.abs(offset)<8)return;
            const bounds=svg.getBoundingClientRect();const scale=width/(bounds.width||width);const toTs=clientX=>((clientX-bounds.left)*scale-padL)/(width-padL-padR)*(maxT-minT)+minT;
            const a=Math.max(minT,toTs(Math.min(startX,event.clientX)));const b=Math.min(maxT,toTs(Math.max(startX,event.clientX)));
            if(b-a>60_000)onZoom(a,b)});}
        const legend=make('div','signals-legend');usable.forEach((item,index)=>{const entry=make('span');const swatch=make('span','swatch');swatch.style.background=SIGNALS_CHART_COLORS[index%SIGNALS_CHART_COLORS.length];entry.appendChild(swatch);entry.appendChild(document.createTextNode(item.name+(item.points.length?(' ('+item.points.length+')'):'')));legend.appendChild(entry)});container.appendChild(legend)}

      // ============ 指标查询 ============
      async function readSignalsResponse(response){const data=await response.json().catch(()=>null);if(!response.ok||!data||!data.ok){const error=new Error(data&&(data.error||data.message)||('HTTP '+response.status));error.status=response.status;throw error}return data}
      function signalsLoadError(error){if(error&&error.status===401)return '登录会话已失效，请重新登录';if(error&&error.status===403)return '当前身份没有访问权限，请使用运营账号';if(error&&error.message==='central_store_disabled')return '观测存储未启用，请联系管理员';if(error&&error.status===404)return '查询服务未接入当前环境';return '数据读取失败，请稍后重试'}
${OPS_OBSERVABILITY_METRIC_QUERY_SCRIPT}
      let promqlScope=null;
      let promqlRevision=0;
      let promqlResultKey=null;
      let promqlPlot=null;
      let promqlPendingAuth=null;
      let pendingSignalsDeepLink=null;
      function applySignalsSelectValue(select,value){
        if(!select||!value)return;
        const options=select.options?Array.from(select.options):null;
        if(options&&options.length&&!options.some(option=>option.value===value))return;
        select.value=value;
      }
      function queueSignalsDeepLink(child,params){
        if(!params)return;
        if(child==='promql'){
          const query=String(params.get('query')||'').trim();
          const minutes=String(params.get('minutes')||'').trim();
          if(!query&&!minutes)return;
          pendingSignalsDeepLink={child:'promql',query,minutes};
          if(query&&$('promqlInput'))$('promqlInput').value=query;
          if(minutes)applySignalsSelectValue($('promqlMinutes'),minutes);
          updatePromqlNativeLink();
          return;
        }
        if(child==='metrics'){
          const metric=String(params.get('metric')||'').trim();
          const minutes=String(params.get('minutes')||'').trim();
          const ssoUser=String(params.get('ssoUser')||'').trim();
          if(!metric&&!minutes&&!ssoUser)return;
          pendingSignalsDeepLink={child:'metrics',metric,minutes,ssoUser};
          if(metric&&$('signalMetricInput'))$('signalMetricInput').value=metric;
          if(minutes)applySignalsSelectValue($('signalMinutes'),minutes);
          if($('signalSsoUser'))$('signalSsoUser').value=ssoUser;
          const summary=$('metricAccountSummary');
          if(summary)summary.textContent=ssoUser?'账号筛选已填写':'按账号筛选';
          return;
        }
        if(child==='logs'){
          const service=String(params.get('service')||'').trim();
          const owner=String(params.get('owner')||'').trim();
          const severity=String(params.get('severity')||'').trim();
          const minutes=String(params.get('minutes')||'').trim();
          if(!service&&!owner&&!severity&&!minutes)return;
          pendingSignalsDeepLink={child:'logs',service,owner,severity,minutes};
          if(typeof resetSignalLogDrilldown==='function'&&$('signalLogMinutes'))resetSignalLogDrilldown();
          const svc=$('signalLogService');
          if(service&&svc){if(svc.options&&typeof signalLogOption==='function')signalLogOption(svc,service,service);else svc.value=service}
          const own=$('signalLogOwner');
          if(own){if(owner){if(own.options&&typeof signalLogOption==='function')signalLogOption(own,owner,owner);else own.value=owner}else own.value=''}
          if(severity)applySignalsSelectValue($('signalLogSeverity'),severity);
          if(minutes)applySignalsSelectValue($('signalLogMinutes'),minutes);
          if(typeof updateSignalLogOwnerSummary==='function')updateSignalLogOwnerSummary();
        }
      }
      function promqlParams(){
        return new URLSearchParams({query:String($('promqlInput')?.value||'').trim(),minutes:String(Number($('promqlMinutes')?.value)||240)});
      }
      function clearPromqlResult(){
        promqlResultKey=null;promqlPlot?.disconnect();promqlPlot=null;
        $('promqlResult')?.replaceChildren();
      }
      function syncPromqlScope(){
        const identity=metricQueryIdentity();
        if(promqlScope&&identity!==promqlScope){
          promqlRevision++;promqlPendingAuth=null;clearPromqlResult();
          $('promqlResult')?.removeAttribute('aria-busy');
          $('promqlNotice')?.replaceChildren();
          if($('promqlInput'))$('promqlInput').value='';
          updatePromqlNativeLink();
        }
        promqlScope=identity;
        return identity;
      }
      function promqlDraftChanged(){
        if(pendingSignalsDeepLink?.child==='promql')pendingSignalsDeepLink=null;
        if(signalQueryAvailable())syncPromqlScope();
        promqlRevision++;promqlPendingAuth=null;updatePromqlNativeLink();
        $('promqlResult')?.removeAttribute('aria-busy');
        const message=promqlResultKey&&promqlResultKey!==promqlParams().toString()?'条件已修改 · 下方显示上次结果':'';
        metricQueryFeedback($('promqlNotice'),message);
      }
      async function runPromqlQuery(){
        const target=$('promqlResult'),notice=$('promqlNotice');if(!target)return;
        if(!signalQueryAvailable()){
          if(!promqlParams().get('query'))return;
          promqlPendingAuth=promqlParams().toString();
          metricQueryFeedback(notice,'正在确认访问权限…');return;
        }
        promqlPendingAuth=null;
        const identity=syncPromqlScope(),params=promqlParams();
        const query=params.get('query'),minutes=Number(params.get('minutes')),key=params.toString();
        if(!query){metricQueryFeedback(notice,'请输入 PromQL 表达式。');$('promqlInput')?.focus();return}
        const revision=++promqlRevision;
        const current=()=>revision===promqlRevision&&identity===metricQueryIdentity()&&!obsScopeBlocked&&key===promqlParams().toString();
        target.setAttribute('aria-busy','true');
        metricQueryFeedback(notice,promqlResultKey?'正在查询 · 下方显示上次结果':'正在执行 PromQL…');
        try{
          const data=await request('/api/ops/observability/prom/query?'+params);
          if(!current())return;
          if(!Array.isArray(data.series))throw new Error('invalid_promql_result');
          clearPromqlResult();
          const window=metricResponseWindow(data.window);
          const range=window?when(window.fromMs)+' → '+when(window.toMs):(metricTimeLabels[minutes]||minutes+' 分钟');
          const head=add(target,'div','metric-query-result-head');
          add(head,'h2','',query);
          add(head,'p','',data.series.length?range+' · '+data.series.length+' 条序列':range);
          if(data.series.length){promqlPlot=renderQueryPlot(target,data.series,minutes,window);renderMetricSampleTable(target,data.series)}
          else add(target,'div','signals-empty','所选范围内没有数据点');
          promqlResultKey=key;metricQueryFeedback(notice,'');
        }catch(error){
          if(!current())return;
          const denied=error.status===403;
          if(denied)clearPromqlResult();
          const invalid=error.message==='invalid_promql',unconfigured=error.message==='prometheus_not_configured';
          const reason=denied?signalsLoadError(error):invalid?'PromQL 表达式未通过服务端校验':unconfigured?'服务端尚未配置 Prometheus 查询':'Prometheus 查询失败';
          const retry=denied||invalid||unconfigured?null:()=>{$('promqlRunBtn')?.focus({preventScroll:true});runPromqlQuery()};
          metricQueryFeedback(notice,reason+(promqlResultKey?' · 下方显示上次结果':''),retry);
        }finally{if(current())target.removeAttribute('aria-busy')}
      }
      // 原生界面深链：把当前表达式与时间范围带进 Prometheus graph，消除「超过 14 天」边界的上下文断裂。
      function updatePromqlNativeLink(){const link=$('promqlNativeLink');if(!link)return;const query=String(($('promqlInput')||{}).value||'').trim();const minutes=Number(($('promqlMinutes')||{}).value||240);const base=String(link.getAttribute('href')||'/dobs/prometheus/graph').split('?')[0];if(!query){link.setAttribute('href',base);return}
        const range={60:'1h',240:'4h',1440:'24h',10080:'7d'}[minutes]||'4h';link.setAttribute('href',base+'?g0.expr='+encodeURIComponent(query)+'&g0.range_input='+encodeURIComponent(range)+'&g0.tab=0')}
${OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT}

${OPS_OBSERVABILITY_BOARD_EDITOR_SCRIPT}
      function openTextModal(title,label,initial,onSave){const identity=boardIdentityKey();const dialog=openBoardDialog(title,false);const input=boardField(dialog.box,label,'input',initial||'');input.type='text';const row=add(dialog.box,'div','board-modal-actions');const cancel=add(row,'button','btn','取消'),ok=add(row,'button','btn primary','确定');cancel.type=ok.type='button';cancel.addEventListener('click',dialog.close);const submit=()=>{if(identity!==boardIdentityKey()){dialog.close();return}const value=String(input.value||'').trim();if(!value){toast('内容不能为空',false);return}dialog.close();onSave(value)};ok.addEventListener('click',submit);input.addEventListener('keydown',event=>{if(event.key==='Enter')submit()});input.focus()}
      function openConfirmModal(title,message,onOk){const identity=boardIdentityKey();const dialog=openBoardDialog(title,false);add(dialog.box,'p','board-confirm-text',message);const row=add(dialog.box,'div','board-modal-actions');const cancel=add(row,'button','btn','取消'),ok=add(row,'button','btn danger','删除');cancel.type=ok.type='button';cancel.addEventListener('click',dialog.close);ok.addEventListener('click',()=>{dialog.close();if(identity===boardIdentityKey())onOk()})}
      function createBoardFlow(){openTextModal('新建看板','看板名称','',name=>createBoardFromSpec(name,{windowMinutes:240,panels:[]}))}
      function renameBoardFlow(){const board=currentBoard(),identity=boardIdentityKey();if(!boardEditing(board))return;const initialName=board.name,dialog=openBoardDialog('重命名看板',false),input=boardField(dialog.box,'看板名称','input',initialName),error=add(dialog.box,'p','error',''),row=add(dialog.box,'div','board-modal-actions'),cancel=add(row,'button','btn','取消'),save=add(row,'button','btn primary','确定');cancel.type=save.type='button';cancel.addEventListener('click',dialog.close);save.addEventListener('click',async()=>{if(save.disabled)return;const latest=boardEditorContext(board.id,identity);if(!latest||!dialog.open())return;const name=String(input.value||'').trim().slice(0,120);if(!name){error.textContent='内容不能为空';return}if(latest.name!==initialName&&latest.name!==name){error.textContent='看板名称已变更，草稿仍保留，请重新打开后核对';return}latest.name=name;save.disabled=true;const saved=await persistBoardSpec();save.disabled=false;if(identity!==boardIdentityKey()||!dialog.open())return;renderBoardSelect();renderBoardMetadata();if(saved){dialog.close();toast('已重命名')}else error.textContent='名称草稿仍保留，请先处理看板保存提示'});input.focus()}
      function deleteBoardFlow(){const board=currentBoard(),identity=boardIdentityKey();if(!boardEditing(board))return;const active=boardSaves.get(board.id);if(active&&(active.running||active.pending||active.failed||active.conflict)){toast('请先处理未保存的修改，再删除看板',false);return}const expectedRevision=boardRevision(board.revision);if(!expectedRevision){toast('看板版本未确认，请刷新或升级服务',false);return}openConfirmModal('删除看板','删除看板「'+board.name+'」及其 '+board.spec.panels.length+' 个面板配置？查询历史不受影响。',async()=>{const latest=boardEditorContext(board.id,identity);if(!latest)return;const job=boardSaves.get(board.id);if(latest.revision!==expectedRevision||job&&(job.running||job.pending||job.failed||job.conflict)){toast('看板已变更，请核对后重新删除',false);return}const deletion={identity,board:latest,running:true,operation:'delete',pending:null,failed:null,message:'正在删除…'};boardSaves.set(board.id,deletion);renderBoard();try{const response=await fetch(base+'/api/ops/observability/boards/'+encodeURIComponent(board.id),{method:'DELETE',headers:apiHeaders(true),credentials:'same-origin',body:JSON.stringify({expectedRevision})});await readBoardResponse(response,identity);if(identity!==boardIdentityKey())return;boardSaves.delete(board.id);state.boards=state.boards.filter(item=>item.id!==board.id);if(state.currentBoardId===board.id)setCurrentBoard((state.boards[0]||{}).id||'');renderBoardSelect();renderBoard();toast('看板已删除')}catch(error){if(identity!==boardIdentityKey())return;if(error&&error.status===409){deletion.failed=boardDraftPayload(latest);boardConflict(deletion)}else if(boardContextCurrent(latest,identity))toast('删除失败：'+signalsLoadError(error),false)}finally{deletion.running=false;deletion.operation=null;if(boardSaves.get(board.id)===deletion&&!deletion.conflict)boardSaves.delete(board.id);if(identity===boardIdentityKey())renderBoard()}})}
      function downloadBoardJson(name,data){const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=name;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
      function exportBoardFlow(){const board=currentBoard();if(!board){toast('没有可导出的看板',false);return}downloadBoardJson(board.name+'.board.json',{kind:'d-obs-board',version:1,name:board.name,spec:board.spec,exportedAt:new Date().toISOString()});toast('已导出看板模板')}
      function showBoardCompatibility(title,report){if(!(report.warnings||[]).length&&!(report.skipped>0))return;const dialog=openBoardDialog(title,true);add(dialog.box,'p','hint','已转换 '+Number(report.mapped||0)+' 个面板，跳过 '+Number(report.skipped||0)+' 个。');const list=add(dialog.box,'ul','board-compatibility-report');(report.details&&report.details.length?report.details.map(item=>(item.panelTitle?item.panelTitle+'：':'')+item.message):report.warnings||[]).forEach(message=>add(list,'li','',String(message)));const close=add(dialog.box,'button','btn','关闭');close.type='button';close.addEventListener('click',dialog.close)}
      async function exportGrafanaFlow(){const board=currentBoard(),identity=boardIdentityKey();if(!board){toast('当前没有可导出的看板',false);return}try{const response=await fetch(base+'/api/ops/observability/boards/'+encodeURIComponent(board.id)+'/export/grafana',{headers:apiHeaders(false),credentials:'same-origin'});if(!response.ok)await readBoardResponse(response,identity);const dashboard=await response.json();if(!boardContextCurrent(board,identity))return;downloadBoardJson(board.name+'.grafana.json',dashboard);toast('已导出 Grafana 格式');if(dashboard.xDObs)showBoardCompatibility('Grafana 导出说明',dashboard.xDObs)}catch(error){if(boardContextCurrent(board,identity))toast('导出失败：'+signalsLoadError(error),false)}}
      async function importBoardFile(file){const identity=boardIdentityKey();let template;try{template=JSON.parse(await file.text())}catch{toast('模板文件不是合法 JSON',false);return}if(identity!==boardIdentityKey())return;try{const response=await fetch(base+'/api/ops/observability/boards/import',{method:'POST',headers:apiHeaders(true),credentials:'same-origin',body:JSON.stringify({template})});const data=await readBoardResponse(response,identity);if(identity!==boardIdentityKey())return;state.boards.push(data.board);setCurrentBoard(data.board.id);state.boardEditMode=true;renderBoardSelect();renderBoard();if(data.source==='grafana'){toast('已导入 Grafana 看板：'+data.mapped+' 个面板，跳过 '+data.skipped+' 个');showBoardCompatibility('Grafana 导入说明',data)}else toast('已导入看板「'+data.board.name+'」')}catch(error){if(identity===boardIdentityKey())toast(error&&error.message==='invalid_board_template'?'模板结构不合法（支持 d-obs 与 Grafana 格式）':'导入失败，请检查模板与网络',false)}}
      function importBoardFlow(){const input=$('boardImportFile');if(!input)return;input.value='';input.click()}
      async function sendSelfTestMetric(){const btn=$('selftestMetricBtn');if(btn)btn.disabled=true;const hint=$('selftestMetricHint');
        try{const response=await fetch(base+'/api/ops/observability/selftest/metric',{method:'POST',headers:apiHeaders(true),credentials:'same-origin'});const data=await response.json().catch(()=>null);
          if(hint)hint.classList.remove('hidden');
          if(response.ok&&data&&data.ok){if(hint)hint.textContent='已写入 '+data.accepted+' 个数据点（指标 rdk.obs.selftest）。数据异步落库约需 5 秒，随后在「指标查询」中查询 rdk.obs.selftest 即可查看；连续发送多个数据点将呈现为曲线，AI 生成看板与自然语言查询亦可识别该指标。';toast('测试指标已写入')}
          else{if(hint)hint.textContent='自检写入失败：'+(data&&data.error?data.error:'请检查中心库配置');toast('自检写入失败',false)}}
        catch{toast('自检失败，请检查网络',false)}
        if(btn)btn.disabled=false}
      async function sendSelfTestLog(){const btn=$('selftestLogBtn');if(btn)btn.disabled=true;const hint=$('selftestMetricHint');
        try{const response=await fetch(base+'/api/ops/observability/selftest/log',{method:'POST',headers:apiHeaders(true),credentials:'same-origin'});const data=await response.json().catch(()=>null);
          if(hint)hint.classList.remove('hidden');
          if(response.ok&&data&&data.ok){if(hint)hint.textContent='已写入 '+data.accepted+' 条测试日志（service=d-obs-selftest，INFO）。数据异步落库约需 5 秒，随后到「日志查询」最低级别选 INFO、服务填 d-obs-selftest 即可查看。';toast('测试日志已写入')}
          else{if(hint)hint.textContent='自检写入失败：'+(data&&data.error?data.error:'请检查中心库配置');toast('自检写入失败',false)}}
        catch{toast('自检失败，请检查网络',false)}
        if(btn)btn.disabled=false}
      function aiBoardFlow(){const identity=boardIdentityKey();openTextModal('AI 生成看板','用一句中文描述想监控什么（如：结账服务流量与性能总览）','',question=>{
        toast('正在生成看板…');
        fetch(base+'/api/ops/observability/boards/from-nl',{method:'POST',headers:apiHeaders(true),credentials:'same-origin',body:JSON.stringify({question:question})}).then(r=>readBoardResponse(r,identity)).then(data=>{if(identity!==boardIdentityKey())return;
          if(data&&data.ok){setCurrentBoard(data.board.id);toast(data.source==='model'?'AI 看板已生成（'+data.board.spec.panels.length+' 个面板）':'已按规则生成单面板看板');loadBoards();return}
          if(data&&data.error==='nl_board_no_match'){toast('未匹配到落库指标：请调整表述，或先在指标查询中确认该指标存在数据',false);return}
          if(data&&data.error==='too_many_boards'){toast('看板数量已达上限（20）',false);return}
          toast('生成失败，请稍后重试',false)}).catch(error=>{if(identity===boardIdentityKey())toast(error&&error.message==='nl_board_no_match'?'未匹配到落库指标：请调整表述，或先在指标查询中确认该指标存在数据':error&&error.message==='too_many_boards'?'看板数量已达上限（20）':'生成失败：'+signalsLoadError(error),false)})})}

      // ============ 边缘设备 ============
      state.deviceRevealToken=state.deviceRevealToken||'';
      async function loadDevicesView(){const target=$('devicesContent');if(!target)return;target.replaceChildren();const loading=make('div','shell-status');loading.setAttribute('role','status');add(loading,'span','shell-spinner','');add(loading,'strong','','正在读取设备清单');add(loading,'small','','查询注册设备、心跳与在线状态…');target.appendChild(loading);
        try{const response=await fetch(base+'/api/ops/observability/devices',{headers:apiHeaders(false),credentials:'same-origin'});const data=await response.json().catch(()=>null);target.replaceChildren();if(!response.ok||!data||!data.ok){const failed=make('div','signals-empty','设备清单读取失败（需要运营权限与中心库）');target.appendChild(failed);return}
          const devices=data.devices||[];state.deviceRevealToken='';
          const table=make('table','devices-table');const thead=make('thead');const headRow=make('tr');[['设备','device'],['归属','tenant'],['型号 / 固件','model'],['状态','status'],['最近心跳','seen'],['操作','ops']].forEach(h=>add(headRow,'th','',h[0]));thead.appendChild(headRow);table.appendChild(thead);const tbody=make('tbody');
          if(!devices.length){const emptyRow=make('tr');const emptyCell=add(emptyRow,'td','',"还没有注册设备：在上方注册并部署 edge-agent 后，心跳会自动出现在这里");emptyCell.colSpan=6;tbody.appendChild(emptyRow)}
          devices.forEach(device=>{const tr=make('tr');const idCell=add(tr,'td');add(idCell,'strong','',device.deviceId);if(device.displayName&&device.displayName!==device.deviceId)add(idCell,'div','',device.displayName);
            add(tr,'td','',device.tenantId);const modelCell=add(tr,'td','');add(modelCell,'div','',device.model||'—');if(device.firmware)add(modelCell,'small','','固件 '+device.firmware);if(device.agentVersion)add(modelCell,'small','','Agent '+device.agentVersion);
            const statusCell=add(tr,'td');if(device.status==='disabled')add(statusCell,'span','device-pill offline','已停用');else add(statusCell,'span','device-pill '+(device.online?'online':'offline'),device.online?'在线':'离线');
            add(tr,'td','',device.lastSeenAt?when(device.lastSeenAt):'从未上报');
            const opsCell=add(tr,'td');const detailBtn=add(opsCell,'button','btn','指标');detailBtn.type='button';detailBtn.addEventListener('click',()=>toggleDeviceDetail(device.deviceId,detailBtn));const cmdsBtn=add(opsCell,'button','btn','命令');cmdsBtn.type='button';cmdsBtn.addEventListener('click',()=>openDeviceCommandsModal(device.deviceId));const rotateBtn=add(opsCell,'button','btn','轮换 token');rotateBtn.type='button';rotateBtn.addEventListener('click',()=>rotateDeviceTokenFlow(device.deviceId));const toggleBtn=add(opsCell,'button','btn',device.status==='disabled'?'启用':'停用');toggleBtn.type='button';toggleBtn.addEventListener('click',async()=>{try{const next=device.status==='disabled'?'active':'disabled';const r=await fetch(base+'/api/ops/observability/devices/'+encodeURIComponent(device.deviceId)+'/status',{method:'POST',headers:apiHeaders(true),credentials:'same-origin',body:JSON.stringify({status:next})});if(r.ok){toast(next==='active'?'设备已启用':'设备已停用');loadDevicesView()}else toast('操作失败',false)}catch{toast('操作失败',false)}});
            tbody.appendChild(tr)});table.appendChild(tbody);const sshEntry=make('div','ssh-logs-device-link');add(sshEntry,'span','','调试 ISP 或应用运行日志，可通过 SSH 实时采集。');const sshButton=add(sshEntry,'button','btn','打开 RDK 日志调查');sshButton.type='button';sshButton.addEventListener('click',()=>setView('devices/logs'));target.appendChild(sshEntry);target.appendChild(table)}catch{target.replaceChildren();target.appendChild(make('div','signals-empty','设备清单读取失败，请检查网络'))}}
      function openDeviceCommandsModal(deviceId){
        const overlay=make('div','board-modal');const box=make('div','board-modal-box');add(box,'h3','','设备命令 · '+deviceId);
        const typeLabel=add(box,'label','board-field');add(typeLabel,'span','','命令类型');const typeSelect=add(typeLabel,'select');
        [['ping','ping（连通性检查）'],['set-interval','set-interval（调整上报间隔）'],['snapshot','snapshot（采集诊断快照）'],['capture-burst','capture-burst（抓拍 1Hz 窗口）'],['update-agent','update-agent（拉取最新 agent 并重启）']].forEach(opt=>{const option=make('option');option.value=opt[0];option.textContent=opt[1];typeSelect.appendChild(option)});
        const secondsLabel=add(box,'label','board-field');add(secondsLabel,'span','','秒数（set-interval 5-3600；capture-burst 1-120）');const secondsInput=add(secondsLabel,'input');secondsInput.type='number';secondsInput.value='60';
        const issueBtn=add(box,'button','btn primary','下发命令');issueBtn.type='button';
        const listWrap=make('div');box.appendChild(listWrap);
        const row=make('div','board-modal-actions');const closeBtn=add(row,'button','btn','关闭');closeBtn.type='button';box.appendChild(row);
        overlay.appendChild(box);document.body.appendChild(overlay);
        const close=()=>overlay.remove();overlay.addEventListener('click',event=>{if(event.target===overlay)close()});closeBtn.addEventListener('click',close);
        async function reload(){listWrap.replaceChildren();try{const response=await fetch(base+'/api/ops/observability/devices/'+encodeURIComponent(deviceId)+'/commands',{headers:apiHeaders(false),credentials:'same-origin'});const data=await response.json().catch(()=>null);listWrap.replaceChildren();if(!data||!data.ok){add(listWrap,'div','signals-empty','命令清单读取失败');return}
          const commands=data.commands||[];if(!commands.length){add(listWrap,'div','signals-empty','还没有下发过命令');return}
          const table=make('table','signals-log-table');const thead=make('thead');const headRow=make('tr');['时间','类型','状态','结果'].forEach(h=>add(headRow,'th','',h));thead.appendChild(headRow);table.appendChild(thead);const tbody=make('tbody');
          commands.forEach(cmd=>{const tr=make('tr');add(tr,'td','',when(cmd.createdAt));add(tr,'td','',cmd.type);const st=add(tr,'td');add(st,'span','signals-log-sev '+(cmd.status==='ok'?'INFO':cmd.status==='failed'?'ERROR':'WARN'),cmd.status);add(tr,'td','',cmd.result||'—');tbody.appendChild(tr)});
          table.appendChild(tbody);listWrap.appendChild(table)}catch{listWrap.replaceChildren();add(listWrap,'div','signals-empty','命令清单读取失败')}}
        issueBtn.addEventListener('click',async()=>{const payload=typeSelect.value==='set-interval'?{intervalSeconds:Number(secondsInput.value)||60}:typeSelect.value==='capture-burst'?{seconds:Number(secondsInput.value)||30}:{};issueBtn.disabled=true;
          try{const response=await fetch(base+'/api/ops/observability/devices/'+encodeURIComponent(deviceId)+'/commands',{method:'POST',headers:apiHeaders(true),credentials:'same-origin',body:JSON.stringify({type:typeSelect.value,payload:payload})});const data=await response.json().catch(()=>null);if(response.ok&&data&&data.ok){toast('命令已下发，设备将在下一轮心跳时领取执行');await reload()}else toast(data&&data.error==='invalid_command_payload'?'参数不合法':'下发失败',false)}catch{toast('下发失败，请检查网络',false)}
          issueBtn.disabled=false});
        reload()}
      async function downloadDeviceMcap(deviceId,button){button.disabled=true;try{const response=await fetch(base+'/api/ops/observability/devices/'+encodeURIComponent(deviceId)+'/export.mcap?minutes=15&points=500',{headers:apiHeaders(false),credentials:'same-origin'});if(!response.ok){const data=await response.json().catch(()=>null);toast(data&&data.error==='no_samples'?'窗口内没有可导出的样本':'导出失败',false);return}const blob=await response.blob();const url=URL.createObjectURL(blob);const link=make('a');link.href=url;link.download=deviceId+'-15m.mcap';document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);toast('已导出 MCAP（15 分钟）')}catch{toast('导出失败，请检查网络',false)}finally{button.disabled=false}}
      function toggleDeviceDetail(deviceId,button){const existing=$('device-detail-'+deviceId);if(existing){existing.remove();button.textContent='指标';return}button.textContent='收起';const table=button.closest('table');if(!table)return;const row=button.closest('tr');const holder=make('tr');const cell=add(holder,'td');cell.colSpan=6;const detail=make('div','device-detail');detail.id='device-detail-'+deviceId;const detailHead=make('div','device-detail-head');add(detailHead,'strong','','设备指标（最近 24 小时）');const exportBtn=add(detailHead,'button','btn','导出 MCAP（15 分钟）');exportBtn.type='button';exportBtn.addEventListener('click',()=>downloadDeviceMcap(deviceId,exportBtn));detail.appendChild(detailHead);const freshLine=make('div','device-freshness');detail.appendChild(freshLine);const chartWrap=make('div','signals-chart-wrap');detail.appendChild(chartWrap);cell.appendChild(detail);if(row&&row.parentNode)row.parentNode.insertBefore(holder,row.nextSibling);
        fetch(base+'/api/ops/observability/devices/'+encodeURIComponent(deviceId)+'/samples?minutes=1440&points=240',{headers:apiHeaders(false),credentials:'same-origin'}).then(r=>r.json()).then(data=>{if(!data||!data.ok){chartWrap.appendChild(make('div','signals-empty','样本读取失败'));return}
          const f=data.freshness||null;if(f){const expected=Number.isFinite(Number(f.expectedIntervalMs))?Math.round(Number(f.expectedIntervalMs)/1000):null;const age=Number.isFinite(Number(f.ageMs))?Math.max(0,Math.round(Number(f.ageMs)/1000)):null;const staleAfter=Number.isFinite(Number(f.staleAfterMs))?Math.round(Number(f.staleAfterMs)/1000):null;add(freshLine,'span','device-pill '+(f.stale?'offline':'online'),f.stale?'样本已过期':'样本新鲜');add(freshLine,'span','','最新样本 '+(age==null?'—':age+' 秒前')+(expected!=null?' · 期望间隔 '+expected+' 秒':'')+(staleAfter!=null?' · 失联阈值 '+staleAfter+' 秒':'')+(Number(f.missedBeats)>0?' · 漏跳 '+f.missedBeats+' 次':''))}
          const samples=data.samples||[];const keys={};samples.forEach(s=>Object.keys(s.metrics||{}).forEach(k=>{keys[k]=true}));const preferred=['cpu_percent','mem_percent','temp_c','disk_percent','load1','bpu0_util'].filter(k=>keys[k]);const chosen=preferred.length?preferred.slice(0,4):Object.keys(keys).slice(0,4);
          const series=chosen.map(k=>({name:k,points:samples.map(s=>({ts:s.ts,value:Number(s.metrics[k])||0}))}));renderSignalsChart(chartWrap,series,1440)}).catch(()=>{chartWrap.appendChild(make('div','signals-empty','样本读取失败'))})}
      async function registerDeviceFlow(){const deviceId=String(($('newDeviceId')||{}).value||'').trim();const displayName=String(($('newDeviceName')||{}).value||'').trim();const model=String(($('newDeviceModel')||{}).value||'').trim();if(!deviceId){toast('请填写设备 ID（小写字母/数字/点/连字符）',false);return}
        try{const response=await fetch(base+'/api/ops/observability/devices',{method:'POST',headers:apiHeaders(true),credentials:'same-origin',body:JSON.stringify({deviceId:deviceId,displayName:displayName,model:model})});const data=await response.json().catch(()=>null);if(response.ok&&data&&data.ok){state.deviceRevealToken=data.token;toast('设备已注册');loadDevicesView();const hint=$('newDeviceTokenHint');if(hint){hint.classList.remove('hidden');hint.textContent='设备 '+data.device.deviceId+' 的 token（只显示一次，立即保存）：'+data.token+'  |  部署：RDK_OBS_REPORT_URL 指向本服务，RDK_DEVICE_TOKEN_FILE 存入该 token，运行 tools/edge-agent.mjs'}}else toast(data&&data.error==='invalid_device_id'?'设备 ID 不合法（小写字母/数字开头，2-64 位）':'注册失败',false)}catch{toast('注册失败，请检查网络',false)}}
      async function rotateDeviceTokenFlow(deviceId){if(!window.confirm('轮换设备 '+deviceId+' 的 token？旧 token 立即失效。'))return;
        try{const response=await fetch(base+'/api/ops/observability/devices/'+encodeURIComponent(deviceId)+'/token',{method:'POST',headers:apiHeaders(true),credentials:'same-origin'});const data=await response.json().catch(()=>null);if(response.ok&&data&&data.ok){const hint=$('newDeviceTokenHint');if(hint){hint.classList.remove('hidden');hint.textContent='设备 '+deviceId+' 的新 token（只显示一次，立即保存）：'+data.token}toast('token 已轮换')}else toast('轮换失败',false)}catch{toast('轮换失败',false)}}
      // ============ 质量与反馈趋势 ============
      let qualityScope='',qualityRequest=0,qualityDays=30,qualityPairResult=null,qualitySelection={definition:'',baseline:'',candidate:''};
      function qualityCount(value){return Number(value||0).toLocaleString('zh-CN')}
      function qualityNumber(value){return value==null?'—':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:3}).format(value)}
      function qualityRate(yes,total){return total?new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1}).format(yes/total):'—'}
      function qualityTable(parent,headings,rows){
        const scroller=add(parent,'div','scroll');scroller.style.maxWidth='100%';
        const table=add(scroller,'table','signals-log-table');
        const head=add(add(table,'thead'),'tr');
        headings.forEach(label=>{const th=add(head,'th','',label);th.scope='col'});
        const body=add(table,'tbody');
        rows.forEach(items=>{const row=add(body,'tr');items.forEach(value=>{const td=add(row,'td','',value);td.style.overflowWrap='anywhere'})});
      }
      function qualitySelect(parent,label,options,value,key){
        const wrapper=add(parent,'label','',label);
        const input=add(wrapper,'select');input.dataset.qualityFocus=key;
        input.style.maxWidth='min(54vw, 30rem)';
        options.forEach(([id,title])=>{const option=add(input,'option','',title);option.value=id});
        input.value=value;return input;
      }
      function qualityDefinitionKey(def){
        return def.id||JSON.stringify([def.kind,def.environment,def.name,def.source,def.evaluator,def.dataset,def.dataType,def.threshold,def.experiment]);
      }
      function qualityDefinitionLabel(def){
        return [def.name,def.kind==='evaluation'?'评估':'评分',def.evaluator,def.environment,def.dataset||'无数据集',def.experiment].filter(Boolean).join(' · ');
      }
      function qualityVariantKey(row){return row.id||JSON.stringify([row.modelVersion,row.promptVersion,row.variant])}
      function qualityVariantLabel(row){return [row.modelVersion&&'模型 '+row.modelVersion,row.promptVersion&&'提示词 '+row.promptVersion,row.variant].filter(Boolean).join(' · ')||'版本未标注'}
      const qualityPairLabels={new_failure:'新增失败',fixed:'已修复',candidate_missing:'候选缺失',baseline_missing:'基线缺失',unrated:'无法判定',unchanged:'结果相同'};
      function renderQualityPairResult(parent,result){
        parent.replaceChildren();
        if(result.state==='too_many_records'){
          add(parent,'p','hint','重放记录超过 20,000 条，请缩短统计窗口后重试。');return;
        }
        if(result.state!=='ready'){
          add(parent,'p','hint','当前窗口内没有可对照的两个已记录版本。');return;
        }
        const counts=result.counts||{};
        const rows=[['已配对',result.pairedCount],['已识别案例',result.caseCount],
          ['新增失败',counts.new_failure],['已修复',counts.fixed],['候选缺失',counts.candidate_missing],
          ['基线缺失',counts.baseline_missing],['无法判定',counts.unrated],['结果相同',counts.unchanged],
          ['基线缺少案例引用',result.baselineUnidentified],['候选缺少案例引用',result.candidateUnidentified]];
        qualityTable(parent,['配对结果','数量'],rows.map(([label,value])=>[label,qualityCount(value)]));
        add(parent,'p','hint','在同账号、同环境、同评分定义及同一已记录数据集内，采用每版本每案例最新的一条结果。案例序号仅用于本次对照。');
        if(!result.pairedCount)add(parent,'p','hint','当前没有双方均具备同一案例引用的结果。');
        if(!result.details?.length)return;
        const changed=add(parent,'details');add(changed,'summary','','查看差异案例 · 最多 50 条');
        const stateName={passed:'通过',failed:'失败',unrated:'未判定'};
        qualityTable(changed,['案例','结论','基线结果','候选结果'],result.details.map(row=>[
          '案例 '+row.caseNumber,qualityPairLabels[row.state],stateName[row.baseline]||'缺失',stateName[row.candidate]||'缺失',
        ]));
      }
      function appendQualityPairControl(parent,def,baseline,candidate){
        if(!def.id||!baseline.id||!candidate.id||!def.dataset){
          add(parent,'p','hint','记录数据集和两个版本后可按案例配对。');return;
        }
        const scope=qualityScope;
        const token=obsScopeVersion;
        const params=new URLSearchParams({days:String(qualityDays),definitionId:def.id,baselineId:baseline.id,candidateId:candidate.id});
        const key=params.toString();
        const row=add(parent,'div','signals-toolbar');row.style.marginTop='12px';
        const action=add(row,'button','btn','按案例配对');action.type='button';
        const output=add(parent,'div');output.setAttribute('aria-live','polite');
        const current=()=>scope===qualityScope&&token===obsScopeVersion&&!obsScopeBlocked&&output.isConnected;
        if(qualityPairResult?.key===key&&qualityPairResult.scope===scope)renderQualityPairResult(output,qualityPairResult.data);
        action.addEventListener('click',async()=>{
          if(action.disabled||!current())return;
          action.disabled=true;output.replaceChildren();add(output,'p','hint','正在核对已记录的案例引用…');
          try{
            const response=await fetch(base+'/api/ops/observability/data-center/quality-comparison?'+key,{headers:apiHeaders(false),credentials:'same-origin'});
            const data=await response.json().catch(()=>null);
            if(!current())return;
            if(!response.ok||!data?.ok||!data.comparison)throw new Error('quality-pair-unavailable');
            qualityPairResult={key,scope,data:data.comparison};
            renderQualityPairResult(output,data.comparison);
          }catch{
            if(current()){output.replaceChildren();add(output,'p','hint','暂时无法配对，请重试。')}
          }finally{action.disabled=false}
        });
      }
      function drawQualityDefinitions(target,trend){
        const definitions=Array.isArray(trend.definitions)?trend.definitions:[];
        if(!definitions.length){add(target,'p','signals-empty','所选窗口内暂无评分定义或评估结果。');return}
        const controls=add(target,'div','signals-toolbar');controls.style.marginTop='16px';
        const selected=definitions.find(def=>qualityDefinitionKey(def)===qualitySelection.definition)||definitions[0];
        qualitySelection.definition=qualityDefinitionKey(selected);
        const picker=qualitySelect(controls,'评分或评估',definitions.map(def=>[qualityDefinitionKey(def),qualityDefinitionLabel(def).slice(0,160)]),qualitySelection.definition,'definition');
        const context=add(target,'p','hint');
        context.style.overflowWrap='anywhere';
        context.textContent=[selected.environment,'来源 '+selected.source,'类型 '+selected.dataType,selected.threshold==null?'阈值未标注':'通过阈值 ≥ '+qualityNumber(selected.threshold),(selected.dataset?'数据集 '+selected.dataset:'数据集未标注'),
          '版本覆盖 '+qualityCount(selected.versionedSamples)+'/'+qualityCount(selected.samples)].join(' · ');
        const detail=add(target,'div');
        const variants=selected.variants||[];
        if(trend.definitionCount>definitions.length||selected.variantCount>variants.length){
          add(target,'p','hint','按样本量展示 '+definitions.length+'/'+trend.definitionCount+' 个定义、当前定义 '+variants.length+'/'+selected.variantCount+' 个版本。');
        }
        picker.addEventListener('change',()=>{qualitySelection={definition:picker.value,baseline:'',candidate:''};target.replaceChildren();drawQualityDefinitions(target,trend);target.querySelector('[data-quality-focus=definition]')?.focus()});
        const comparable=variants.filter(row=>row.modelVersion||row.promptVersion||row.variant);
        if(comparable.length<2){
          add(detail,'p','hint','出现两个已标注版本后可做基线与候选对照。');
          qualityTable(detail,['版本','有效样本','平均分','通过数 / 可判定','有案例引用'],variants.map(row=>[
            qualityVariantLabel(row),qualityCount(row.samples),qualityNumber(row.mean),qualityCount(row.passed)+' / '+qualityCount(row.rated),qualityCount(row.caseReferences)]));
          return;
        }
        const choices=comparable.map(row=>[qualityVariantKey(row),qualityVariantLabel(row).slice(0,160)]);
        if(!choices.some(([key])=>key===qualitySelection.baseline))qualitySelection.baseline=choices[0][0];
        if(!choices.some(([key])=>key===qualitySelection.candidate)||qualitySelection.candidate===qualitySelection.baseline)qualitySelection.candidate=choices.find(([key])=>key!==qualitySelection.baseline)[0];
        const versions=add(detail,'div','signals-toolbar');
        const baseline=qualitySelect(versions,'基线',choices,qualitySelection.baseline,'baseline');
        const candidate=qualitySelect(versions,'候选',choices,qualitySelection.candidate,'candidate');
        const output=add(detail,'div');
        function compare(){
          output.replaceChildren();
          const a=comparable.find(row=>qualityVariantKey(row)===baseline.value);
          const b=comparable.find(row=>qualityVariantKey(row)===candidate.value);
          if(!a||!b||a===b){add(output,'p','hint','请选择两个不同版本。');return}
          const delta=a.mean==null||b.mean==null?null:b.mean-a.mean;
          const deltaRate=a.rated&&b.rated?(b.passed/b.rated-a.passed/a.rated)*100:null;
          qualityTable(output,['指标','基线','候选','候选 − 基线'],[
            ['有效样本',qualityCount(a.samples),qualityCount(b.samples),'—'],
            ['平均分',qualityNumber(a.mean),qualityNumber(b.mean),delta==null?'—':(delta>0?'+':'')+qualityNumber(delta)],
            ['通过率',qualityRate(a.passed,a.rated),qualityRate(b.passed,b.rated),deltaRate==null?'—':(deltaRate>0?'+':'')+qualityNumber(deltaRate)+' 个百分点'],
            ['通过数 / 可判定',qualityCount(a.passed)+' / '+qualityCount(a.rated),qualityCount(b.passed)+' / '+qualityCount(b.rated),'—'],
            ['有案例引用',qualityCount(a.caseReferences),qualityCount(b.caseReferences),'—'],
          ]);
          add(output,'p','hint','以上为版本总体统计。按稳定案例引用进一步定位新增失败。');
          appendQualityPairControl(output,selected,a,b);
        }
        baseline.addEventListener('change',()=>{qualitySelection.baseline=baseline.value;compare()});
        candidate.addEventListener('change',()=>{qualitySelection.candidate=candidate.value;compare()});
        compare();
      }
      async function loadQualitySummary(){
        const target=$('signalsQualityContent');if(!target)return;
        const scope=obsAuthScopeKey(obsAuthState.me),version=obsScopeVersion;
        if(scope!==qualityScope){qualityScope=scope;qualityDays=30;qualityPairResult=null;qualitySelection={definition:'',baseline:'',candidate:''};target.replaceChildren()}
        const id=++qualityRequest,days=qualityDays;
        const active=document.activeElement;
        const focused=target.contains(active)&&active?.dataset.qualityFocus;
        const current=()=>id===qualityRequest&&version===obsScopeVersion&&!obsScopeBlocked&&scope===obsAuthScopeKey(obsAuthState.me);
        if(!target.children.length)add(target,'div','signals-empty','正在读取评分与反馈…');
        target.setAttribute('aria-busy','true');
        let response,data;
        try{
          response=await fetch(base+'/api/ops/observability/quality/summary?days='+days,{headers:apiHeaders(false),credentials:'same-origin'});
          data=await response.json().catch(()=>null);
        }catch{}
        if(!current())return;
        target.setAttribute('aria-busy','false');
        target.replaceChildren();
        if(!response?.ok||!data?.ok){
          add(target,'p','signals-empty',response?.status===403?'当前身份没有质量数据读取权限。':'质量数据暂时无法读取。');
          if(response?.status!==403){const retry=add(target,'button','btn','重试');retry.type='button';retry.addEventListener('click',loadQualitySummary)}
          return;
        }
        const trend=data.trend||{},totals=trend.totals||{};
        const controls=add(target,'div','signals-toolbar');
        const range=qualitySelect(controls,'统计窗口',[['7','近 7 天'],['30','近 30 天'],['90','近 90 天']],String(days),'days');
        range.addEventListener('change',()=>{qualityDays=Number(range.value);void loadQualitySummary()});
        if(!trend.configured){add(target,'p','signals-empty','中心持久化未启用，暂无质量数据可查询。');return}
        const kpis=add(target,'div','signals-legend');
        [['反馈',qualityCount(totals.feedbackCount)],['好评率',qualityRate(totals.positiveCount,totals.feedbackCount)],
          ['原始评分',qualityCount(totals.scoreCount)],['原始评估',qualityCount(totals.evaluationCount)]].forEach(([label,value])=>{
            const item=add(kpis,'span');add(item,'strong','',value);add(item,'span','',' '+label);
          });
        drawQualityDefinitions(add(target,'div'),trend);
        const recent=(trend.series||[]).filter(row=>row.feedbackCount||row.scoreCount).slice(-14);
        if(recent.length){
          const history=add(target,'details');add(history,'summary','','每日反馈与评分记录 · UTC');
          qualityTable(history,['统计日','反馈','好评率','原始评分'],recent.map(row=>[
            row.day,qualityCount(row.feedbackCount),qualityRate(row.positiveCount,row.feedbackCount),qualityCount(row.scoreCount)]));
        }
        if(focused&&(document.activeElement===document.body||document.activeElement===active))target.querySelector('[data-quality-focus='+focused+']')?.focus({preventScroll:true});
      }
      // ============ 失败后迭代周期（研发反馈周期） ============
      async function loadRunIterationCycle(){const target=$('runIterationContent');if(!target)return;try{const response=await fetch(base+'/api/ops/observability/runs/iteration-cycle?days=30',{headers:apiHeaders(false),credentials:'same-origin'});const data=await response.json().catch(()=>null);target.replaceChildren();if(!response.ok||!data||!data.ok){target.appendChild(make('div','signals-empty','迭代周期读取失败（需要中心库 RDK_CHAT_CREDITS_DB_URL）'));return}
          const s=data.summary||{};const fmt=v=>v==null?'—':(Math.round(v*10)/10)+' 分钟';
          if(!s.runsTotal){target.appendChild(make('div','signals-empty','窗口内没有运行记录'));return}
          const kpis=make('div','signals-legend');[['运行总数',String(s.runsTotal)],['失败运行',String(s.failedRuns)],['成功率',s.successRate==null?'—':Math.round(s.successRate*100)+'%'],['失败后重试中位',fmt(s.retry&&s.retry.medianMinutes)],['24 小时内重试率',s.retry&&s.retry.within24hRate!=null?Math.round(s.retry.within24hRate*100)+'%':'—'],['修复中位（到下一次成功）',fmt(s.recovery&&s.recovery.medianMinutes)]].forEach(item=>{const node=make('span');add(node,'strong','',item[1]);add(node,'span','',' '+item[0]);node.style.gap='4px';kpis.appendChild(node)});target.appendChild(kpis);
          if(!s.failedRuns){target.appendChild(make('div','signals-empty','窗口内没有失败运行，迭代周期暂无配对样本'));return}
          if(!s.retry||!s.retry.paired){target.appendChild(make('div','signals-empty','72 小时窗口内没有「失败 → 再次运行」的配对样本'));return}
          const note=make('div','signals-empty');note.style.textAlign='left';add(note,'span','','重试配对 '+(s.retry.paired??0)+' 组（≤1 小时 '+(s.retry.within1hRate!=null?Math.round(s.retry.within1hRate*100):'—')+'%），修复配对 '+((s.recovery&&s.recovery.paired)??0)+' 组；p80 重试 '+fmt(s.retry.p80Minutes)+'、p80 修复 '+fmt(s.recovery&&s.recovery.p80Minutes)+'；中性运行 '+(s.neutralRuns??0)+' 条（如 completed_partial）不参与配对。');target.appendChild(note);
          if(Array.isArray(s.byCategory)&&s.byCategory.length){const table=make('table','signals-log-table');const thead=make('thead');const headRow=make('tr');['失败类别','失败运行','修复配对','修复中位','修复 p80'].forEach(h=>add(headRow,'th','',h));thead.appendChild(headRow);const tbody=make('tbody');s.byCategory.forEach(c=>{const tr=make('tr');add(tr,'td','',c.category||'未分类');add(tr,'td','',String(c.failed));add(tr,'td','',String(c.recoveryPaired));add(tr,'td','',c.medianMinutes==null?'—':(Math.round(c.medianMinutes*10)/10)+' 分钟');add(tr,'td','',c.p80Minutes==null?'—':(Math.round(c.p80Minutes*10)/10)+' 分钟');tbody.appendChild(tr)});table.appendChild(tbody);target.appendChild(table)}}catch{target.replaceChildren();target.appendChild(make('div','signals-empty','迭代周期读取失败，请检查网络'))}}

      // ============ 生态接入凭据（人/服务/租户三级） ============
      const ingestSubjectNames={user:'用户',service:'服务',tenant:'租户'};
      function showIngestTokenSecret(token,prefix){const hint=$('ingestTokenSecretHint');if(hint){hint.classList.remove('hidden');hint.textContent=prefix+token+'  |  上报示例：OTEL_EXPORTER_OTLP_HEADERS=\\'Authorization=Bearer '+token.slice(0,8)+'…\\'（完整值见上方，只显示一次）'}}
      async function loadIngestTokens(){const target=$('ingestTokensContent');if(!target)return;try{const response=await fetch(base+'/api/ops/observability/ingest-tokens',{headers:apiHeaders(false),credentials:'same-origin'});const data=await response.json().catch(()=>null);target.replaceChildren();if(!response.ok||!data||!data.ok){target.appendChild(make('div','signals-empty','凭据清单读取失败（需要中心库）'));return}
          const tokens=data.tokens||[];if(!tokens.length){target.appendChild(make('div','signals-empty','还没有签发凭据；上方选择对象类型与 ID 后点「签发」'));return}
          const table=make('table','signals-log-table');const thead=make('thead');const headRow=make('tr');['对象','类型','显示名','owner 前缀','状态','最近上报','操作'].forEach(h=>add(headRow,'th','',h));thead.appendChild(headRow);table.appendChild(thead);const tbody=make('tbody');
          tokens.forEach(row=>{const tr=make('tr');add(tr,'td','',row.subjectId||'—');add(tr,'td','',ingestSubjectNames[row.subjectType]||row.subjectType);add(tr,'td','',row.displayName||'—');add(tr,'td','',String(row.owner||'').slice(0,22)+'…');const st=add(tr,'td');add(st,'span','signals-log-sev '+(row.status==='active'?'INFO':'ERROR'),row.status==='active'?'active':'revoked');add(tr,'td','',when(row.lastSeenAt));const op=add(tr,'td');const rotate=add(op,'button','btn','轮换');rotate.type='button';rotate.addEventListener('click',()=>ingestTokenAction(row.tokenId,'rotate'));const revoke=add(op,'button','btn','吊销');revoke.type='button';revoke.addEventListener('click',()=>ingestTokenAction(row.tokenId,'revoke'));tbody.appendChild(tr)});
          table.appendChild(tbody);target.appendChild(table)}catch{target.replaceChildren();target.appendChild(make('div','signals-empty','凭据清单读取失败，请检查网络'))}}
      async function ingestTokenAction(tokenId,action){if(action==='rotate'&&!window.confirm('轮换该凭据？旧 token 立即失效。'))return;
        try{const response=await fetch(base+'/api/ops/observability/ingest-tokens/'+encodeURIComponent(tokenId)+'/'+action,{method:'POST',headers:apiHeaders(true),credentials:'same-origin'});const data=await response.json().catch(()=>null);if(!response.ok||!data||!data.ok){toast(action==='rotate'?'轮换失败':'吊销失败',false);return}
          if(action==='rotate')showIngestTokenSecret(data.token,'轮换成功，新 token（只显示一次）：');else toast('已吊销');loadIngestTokens()}catch{toast('操作失败，请检查网络',false)}}
      async function issueIngestTokenFlow(){const subjectType=String(($('ingestTokenSubjectType')||{}).value||'');const subjectId=String(($('ingestTokenSubjectId')||{}).value||'').trim();const displayName=String(($('ingestTokenDisplayName')||{}).value||'').trim();if(!subjectId){toast('请填写对象 ID（如 sso 用户 ID / 服务名 / 租户 ID）',false);return}
        try{const response=await fetch(base+'/api/ops/observability/ingest-tokens',{method:'POST',headers:apiHeaders(true),credentials:'same-origin',body:JSON.stringify({subjectType:subjectType,subjectId:subjectId,displayName:displayName})});const data=await response.json().catch(()=>null);if(response.ok&&data&&data.ok){toast('凭据已签发');showIngestTokenSecret(data.token,'对象 '+data.record.subjectId+' 的 token（只显示一次，立即保存）：');loadIngestTokens()}else toast(data&&data.error==='invalid_subject_id'?'对象 ID 格式不合法（2-128 位字母数字与.@_:-）':'签发失败',false)}catch{toast('签发失败，请检查网络',false)}}

      // ============ 自然语言查询与指标字典 ============
      let signalNlQueryRevision=0;
      function renderNlChart(series,minutes,window){
        const target=$('nlQueryResult');if(!target)return;
        const chart=add(target,'div','signals-chart-wrap');
        renderSignalsChart(chart,series,minutes,undefined,undefined,undefined,window);
      }
      async function executePromql(promql,minutes,current){
        const target=$('nlQueryResult');if(!target||!current())return;
        const status=add(target,'div','signals-empty','正在执行 PromQL…');
        try{
          const data=await request('/api/ops/observability/prom/query?query='+encodeURIComponent(promql)+'&minutes='+encodeURIComponent(String(minutes)));
          if(!current())return;
          status.remove();renderNlChart(data.series||[],minutes);
        }catch(error){
          if(current())status.textContent=error.message==='prometheus_not_configured'?'当前环境未接入 Prometheus，表达式可复制到 Prometheus 查询。':'Prometheus 查询失败 · '+signalsLoadError(error);
        }
      }
      async function runNlQuery(){
        const input=$('nlQueryInput'),target=$('nlQueryResult');if(!input||!target)return;
        if(!signalQueryAvailable()){metricQueryFeedback(target,'正在确认访问权限，可稍后查询。');return}
        const scope=syncMetricQueryScope(),question=String(input.value||'').trim();
        if(!question){metricQueryFeedback(target,'请描述要查询的指标和时间。');return}
        const revision=++signalNlQueryRevision;
        const current=()=>scope===metricQueryIdentity()&&!obsScopeBlocked&&revision===signalNlQueryRevision&&String(input.value||'').trim()===question;
        metricQueryFeedback(target,'正在理解问题…');
        try{
          const result=await request('/api/ops/observability/nl-query',{method:'POST',body:JSON.stringify({question})});
          if(!current())return;
          target.replaceChildren();
          const spec=result.spec||{},minutes=spec.windowMinutes||240;
          if(!spec.metric){metricQueryFeedback(target,'未识别到指标，可调整问题或使用指标字典。');return}
          if(spec.explanation)add(target,'p','signals-note',spec.explanation);
          if(result.promql&&(spec.plane==='prometheus'||spec.plane==='otlp')){
            const code=add(target,'code','metric-generated-query',result.promql);
            const run=add(target,'button','btn','执行 PromQL');run.type='button';
            run.addEventListener('click',()=>executePromql(code.textContent,minutes,current));
          }
          if(spec.plane==='otlp'){
            const loading=add(target,'p','signals-empty','正在查询 '+spec.metric+' …');
            const params='/api/ops/observability/metrics/query?metric='+encodeURIComponent(spec.metric)+'&minutes='+encodeURIComponent(String(minutes))+'&points=240';
            try{
              const data=await request(params);if(!current())return;
              if(!Array.isArray(data.series))throw new Error('invalid_metric_result');
              loading.remove();
              renderNlChart(metricQuerySeries(data.series),minutes,metricResponseWindow(data.window));
            }catch(error){if(current()){loading.textContent='平台内指标查询失败 · '+signalsLoadError(error);loading.setAttribute('role','alert')}}
          }
        }catch(error){
          if(current())metricQueryFeedback(target,error.message==='nl_query_no_match'?'未识别到指标，可调整问题或使用指标字典。':'智能查询失败 · '+signalsLoadError(error),runNlQuery);
        }
      }
      async function loadMetricCatalog(){const target=$('metricCatalogContent');if(!target)return;try{const response=await fetch(base+'/api/ops/observability/metrics/catalog',{headers:apiHeaders(false),credentials:'same-origin'});const data=await response.json().catch(()=>null);target.replaceChildren();if(!response.ok||!data||!data.ok){target.appendChild(make('div','signals-empty','指标字典读取失败'));return}
          const groups=new Map();for(const entry of (data.catalog||[])){if(!groups.has(entry.category))groups.set(entry.category,[]);groups.get(entry.category).push(entry)}
          for(const [category,entries] of groups){const details=make('details','detail-sections');const summary=add(details,'summary','detail-summary');add(summary,'strong','',category+'（'+entries.length+'）');details.appendChild(summary);
            const table=make('table','signals-log-table');const thead=make('thead');const headRow=make('tr');['指标','说明','标签'].forEach(h=>add(headRow,'th','',h));thead.appendChild(headRow);table.appendChild(thead);const tbody=make('tbody');
            entries.forEach(entry=>{const tr=make('tr');const nameTd=add(tr,'td');if(entry.metric.startsWith('otlp://')||entry.metric.includes('*')){add(nameTd,'strong','',entry.zhName);add(nameTd,'div','hint',entry.metric)}else{const btn=add(nameTd,'button','btn','');btn.type='button';btn.textContent=entry.zhName+' · '+entry.metric;btn.addEventListener('click',()=>{const input=$('signalMetricInput');if(input&&entry.metric&&!entry.metric.includes('*')){syncMetricQueryScope();input.value=entry.metric;metricQueryDraftChanged();setView('signals/metrics');input.focus();}})}add(tr,'td','',entry.description);add(tr,'td','',entry.labels.join(', ')||'—');tbody.appendChild(tr)});
            table.appendChild(tbody);details.appendChild(table);target.appendChild(details)}}catch{target.replaceChildren();target.appendChild(make('div','signals-empty','指标字典读取失败，请检查网络'))}}

      // Chart ticks abbreviate and round values. The comparison table keeps the source precision.
      function anomalyReading(metric,value){
        if(!Number.isFinite(value))return '—';
        return String(value)+(metric.endsWith('_ms')?' 毫秒':'');
      }
      async function loadMetricAnomalies(){const target=$('metricAnomaliesContent');if(!target)return;const minutes=Number(($('anomalyMinutes')||{}).value||240);target.replaceChildren();target.appendChild(make('div','signals-empty','正在扫描统计异常…'));
        try{const response=await fetch(base+'/api/ops/observability/metrics/anomalies?minutes='+encodeURIComponent(String(minutes)),{headers:apiHeaders(false),credentials:'same-origin'});const data=await response.json().catch(()=>null);target.replaceChildren();if(!response.ok||!data||!data.ok){target.appendChild(make('div','signals-empty','异常检测失败（需要中心库）'));return}
          const anomalies=data.anomalies||[];const scanned=(data.scanned||{}).metrics||0;
          const head=add(target,'div','signals-legend');add(head,'span','','已扫描 '+scanned+' 个指标的窗口数据');
          if(!anomalies.length){target.appendChild(make('div','signals-empty','窗口内没有统计异常（或样本不足）'));return}
          if(typeof metricComparison==='function'){
            const first=anomalies[0];
            const help=add(target,'details','incident-raw');
            add(help,'summary','','变化最明显 · '+metricComparison(first.metric,first.value,first.baseline));
            explainMetric(help,anomalies.some(item=>item.metric.endsWith('_p95_ms')));
            add(help,'p','','此处按偏离分数 3.5 初筛，告警另有条件。标签用来区分同一指标的不同来源。');
          }
          const table=make('table','signals-log-table');
          const headings=['指标','标签','最近值','平时水平','偏离分数 (z)','时间'];
          const header=add(add(table,'thead'),'tr');
          headings.forEach(h=>add(header,'th','',h).scope='col');
          const tbody=add(table,'tbody');
          anomalies.forEach(item=>{
            const tr=add(tbody,'tr');
            const field=(i,value)=>{
              const td=add(tr,'td','',value);
              td.dataset.label=headings[i];
              return td;
            };
            const name=typeof metricMeaning==='function'&&metricMeaning(item.metric);
            const cell=field(0,name||item.metric);
            if(name&&name!==item.metric)add(cell,'div','',item.metric);
            const labels=item.labels||{};
            const tags=Object.keys(labels);
            if(tags.length){
              const groups=add(field(1),'details');
              add(groups,'summary','',tags.length+' 个标签');
              add(groups,'div','',JSON.stringify(labels));
            }else field(1,'无');
            field(2,anomalyReading(item.metric,item.value));
            field(3,anomalyReading(item.metric,item.baseline));
            field(4,String(item.score));
            field(5,when(item.ts));
          });
          target.appendChild(table)}catch{target.replaceChildren();target.appendChild(make('div','signals-empty','异常检测失败，请检查网络'))}}
      function renderSignalsView(){
        switch(state.viewChild){
          case 'logs':
            if(pendingSignalsDeepLink&&pendingSignalsDeepLink.child==='logs'){
              const dl=pendingSignalsDeepLink;
              const svc=$('signalLogService');
              if(dl.service&&svc){if(svc.options&&typeof signalLogOption==='function')signalLogOption(svc,dl.service,dl.service);else svc.value=dl.service}
              const own=$('signalLogOwner');
              if(own){if(dl.owner){if(own.options&&typeof signalLogOption==='function')signalLogOption(own,dl.owner,dl.owner);else own.value=dl.owner}else own.value=''}
              if(dl.severity)applySignalsSelectValue($('signalLogSeverity'),dl.severity);
              if(dl.minutes)applySignalsSelectValue($('signalLogMinutes'),dl.minutes);
              if(typeof updateSignalLogOwnerSummary==='function')updateSignalLogOwnerSummary();
              if(signalQueryAvailable())pendingSignalsDeepLink=null;
            }
            loadLogFacets();runSignalsLogQuery();break;
          case 'metrics':
            if(signalQueryAvailable()){
              loadSignalMetricNames();
              if(pendingSignalsDeepLink&&pendingSignalsDeepLink.child==='metrics'){
                const dl=pendingSignalsDeepLink;pendingSignalsDeepLink=null;
                if(dl.metric&&$('signalMetricInput'))$('signalMetricInput').value=dl.metric;
                if(dl.minutes)applySignalsSelectValue($('signalMinutes'),dl.minutes);
                if($('signalSsoUser'))$('signalSsoUser').value=dl.ssoUser||'';
                const summary=$('metricAccountSummary');
                if(summary)summary.textContent=dl.ssoUser?'账号筛选已填写':'按账号筛选';
                if(dl.metric)runSignalsMetricQuery();
              }
            }else if(pendingSignalsDeepLink&&pendingSignalsDeepLink.child==='metrics'&&pendingSignalsDeepLink.metric){
              metricQueryFeedback($('signalsMetricNotice'),'正在确认访问权限…');
            }
            break;
          case 'promql':
            if(signalQueryAvailable()){
              syncPromqlScope();
              if(pendingSignalsDeepLink&&pendingSignalsDeepLink.child==='promql'){
                const dl=pendingSignalsDeepLink;pendingSignalsDeepLink=null;
                if(dl.query&&$('promqlInput'))$('promqlInput').value=dl.query;
                if(dl.minutes)applySignalsSelectValue($('promqlMinutes'),dl.minutes);
                updatePromqlNativeLink();
                if(dl.query)runPromqlQuery();
              }else if(promqlPendingAuth===promqlParams().toString()){
                runPromqlQuery();
              }
            }else if(pendingSignalsDeepLink&&pendingSignalsDeepLink.child==='promql'&&pendingSignalsDeepLink.query){
              metricQueryFeedback($('promqlNotice'),'正在确认访问权限…');
            }
            break;
          case 'panels':loadBoards();break;
          case 'quality':loadQualitySummary();loadRunIterationCycle();break;
          case 'tokens':loadIngestTokens();break;
          case 'catalog':loadMetricCatalog();break;
        }
      }
      (function bindSignalsControls(){const bind=(id,event,handler)=>{const node=$(id);if(node)node.addEventListener(event,handler)};
        bind('signalQueryBtn','click',runSignalsMetricQuery);
        bind('signalMetricInput','input',metricQueryDraftChanged);
        bind('signalMinutes','change',metricQueryDraftChanged);
        bind('signalSsoUser','input',metricQueryDraftChanged);
        bind('signalSsoUser','keydown',event=>{if(event.key==='Enter')runSignalsMetricQuery()});
        bind('signalMetricInput','keydown',event=>{if(event.key==='Enter')runSignalsMetricQuery()});
        bind('signalSavePanelBtn','click',saveSignalsPanel);
        bind('signalLogQueryBtn','click',runSignalsLogQuery);
        ['signalLogService','signalLogOwner','signalLogSeverity','signalLogMinutes'].forEach(id=>bind(id,'change',changeSignalLogFilter));
        bind('promqlRunBtn','click',runPromqlQuery);
        bind('promqlInput','keydown',event=>{if(event.key==='Enter')runPromqlQuery()});
        bind('promqlInput','input',promqlDraftChanged);
        bind('promqlMinutes','change',promqlDraftChanged);
        updatePromqlNativeLink();
        bind('anomalyDetectBtn','click',loadMetricAnomalies);
        bind('boardSelect','change',event=>{setCurrentBoard(String(event.target.value||''));renderBoard()});
        bind('boardWindow','change',event=>{const board=currentBoard();if(!board)return;if(event.target.value==='custom'){renderBoard();return}board.spec.range=null;board.spec.windowMinutes=Number(event.target.value)||240;persistBoardSpec();renderBoard()});
        bind('boardServiceFilter','change',event=>{const board=currentBoard();if(!board)return;const service=String(event.target.value||'');board.spec.filters=service?{service:service}:null;persistBoardSpec();renderBoardPanels()});
        bind('boardEditBtn','click',toggleBoardEdit);
        bind('boardSaveRetryBtn','click',retryBoardSave);
        bind('boardSaveCopyBtn','click',duplicateBoardFlow);
        bind('boardSaveReloadBtn','click',reloadConflictedBoard);
        bind('boardVariablesEditBtn','click',openBoardVariablesModal);
        bind('boardTemplateBtn','click',boardTemplatesFlow);
        bind('boardDuplicateBtn','click',duplicateBoardFlow);
        bind('boardVisibility','change',event=>{const board=currentBoard();if(!boardEditing(board))return;board.visibility=event.target.value==='team'?'team':'private';persistBoardSpec();renderBoardSelect()});
        bind('boardRangeApplyBtn','click',applyBoardRange);
        bind('boardRangeClearBtn','click',clearBoardRange);
        bind('boardRangeToggleBtn','click',toggleBoardRangeBar);
        bind('boardAutoRefresh','change',event=>setBoardAutoRefresh(Number(event.target.value)||0));
        bind('boardKioskBtn','click',toggleBoardKiosk);
        bind('boardAiBtn','click',aiBoardFlow);
        bind('boardAddPanelBtn','click',()=>openPanelModal(null,-1));
        bind('boardRefreshBtn','click',renderBoardPanels);
        bind('boardNewBtn','click',createBoardFlow);
        bind('boardRenameBtn','click',renameBoardFlow);
        bind('boardImportBtn','click',importBoardFlow);
        bind('boardExportBtn','click',exportBoardFlow);
        bind('boardGrafanaExportBtn','click',exportGrafanaFlow);
        bind('boardDeleteBtn','click',deleteBoardFlow);
        bind('boardImportFile','change',event=>{const file=event.target.files&&event.target.files[0];if(file)importBoardFile(file)});
        bind('registerDeviceBtn','click',registerDeviceFlow);
        bind('nlQueryBtn','click',runNlQuery);
        bind('promqlNativeLink','click',event=>{if(opsAdminToken&&!opsSsoSession&&!(obsAuthState.me&&obsAuthState.me.user)){event.preventDefault();toast('Prometheus 原生界面需要 SSO 运营账号登录；当前管理 token 可继续使用本页 PromQL 查询',false)}});
        bind('nlQueryInput','keydown',event=>{if(event.key==='Enter')runNlQuery()});
        bind('nlQueryInput','input',()=>{signalNlQueryRevision++;$('nlQueryResult')?.replaceChildren()});
        bind('ingestTokenIssueBtn','click',issueIngestTokenFlow);
        bind('selftestMetricBtn','click',sendSelfTestMetric);
        bind('selftestLogBtn','click',sendSelfTestLog)})();
`
