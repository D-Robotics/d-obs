export const OPS_OBSERVABILITY_SIGNAL_LOGS_STYLE = `
  .signal-log-form{margin-bottom:10px}
  .signal-log-fields{grid-template-columns:minmax(0,1fr) minmax(0,140px) minmax(0,170px) auto}
  .signal-log-form .metric-query-account select{max-width:320px;padding:8px;border:1px solid var(--line2);border-radius:7px;color:var(--text);background:var(--panel);font:inherit}
  .signal-log-alert-context{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px 16px;padding:9px 12px;margin:0 0 12px;border:1px solid var(--line);border-radius:8px;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
  .signal-log-alert-context:empty{display:none}
  .alert-log-actions{display:flex;flex-wrap:wrap;gap:8px}
  .signal-log-alert-context strong{display:block;color:var(--text);margin-bottom:3px}
  .signal-log-trend{padding:14px 16px;margin:0 0 14px;border:1px solid var(--line);border-radius:10px;min-width:0}
  .signal-log-trend:empty{display:none}
  .signal-log-trend h3{margin:0;font-size:14px}
  .signal-log-context,.signal-log-time-axis{color:var(--muted);font-size:12px;margin:6px 0;overflow-wrap:anywhere}
  .signal-log-bars{height:104px;display:grid;grid-template-columns:repeat(var(--bucket-count),minmax(0,1fr));gap:2px;border-bottom:1px solid var(--line);margin-top:10px}
  .signal-log-bar{position:relative;border:0;background:transparent;padding:0;border-radius:4px;cursor:pointer;color:var(--red);min-width:0}
  .signal-log-bar:before{content:'';position:absolute;bottom:0;left:12%;right:12%;height:var(--bucket-height);background:currentColor;border-radius:3px 3px 0 0;opacity:.55}
  .signal-log-bar.is-peak:before,.signal-log-bar[aria-pressed="true"]:before{opacity:1}
  .signal-log-bar:hover,.signal-log-bar:focus-visible,.signal-log-bar[aria-pressed="true"]{outline:1px solid currentColor;outline-offset:-1px}
  .signal-log-time-axis,.signal-log-selection{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px 14px}
  .signal-log-selection{border-top:1px solid var(--line);margin-top:10px;padding-top:8px;font-size:12px}
  .signal-log-peak-control{margin-top:6px;max-width:100%;white-space:normal;text-align:left}
  #signalsLogTable{min-width:0;max-width:100%}
  .signal-log-result{margin:0 0 8px;font-size:12px;line-height:1.5;color:var(--muted);overflow-wrap:anywhere}
  #signalsLogTable .signal-log-rows{width:100%;table-layout:fixed}
  #signalsLogTable :is(th,td){overflow-wrap:anywhere;white-space:normal}
  #signalsLogTable td.signal-log-body{white-space:pre-wrap}
  .signal-log-rows th:nth-child(1){width:152px}
  .signal-log-rows th:nth-child(2){width:21%}
  .signal-log-rows th:nth-child(3){width:76px}
  #signalLogNotice:not(:empty){margin-bottom:10px}
  @media(max-width:720px){
    .signal-log-fields{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
    .signal-log-fields>label:first-child{grid-column:auto}
    .signal-log-trend{padding:10px;margin-bottom:10px}
    .signal-log-bars{height:64px;margin-top:6px}
    #signalsLogTable .signal-log-rows,#signalsLogTable tbody{display:block}
    #signalsLogTable thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
    #signalsLogTable tbody tr{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:4px 9px;padding:8px 0;border-top:1px solid var(--line)}
    #signalsLogTable td{padding:0;border:0;min-width:0}
    #signalsLogTable .signal-log-body{grid-column:1/-1}
  }
`;

export const OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT = `
      let signalLogRevision=0;
      let signalLogScope=null;
      let signalLogPeak=null;
      let signalLogTrend=null;
      let alertLogNavigation=null;
      let signalLogRead=null;
      let signalLogResultKey=null;
      let signalLogFacetsRead=null;
      const signalLogFilterIds=['signalLogService','signalLogOwner','signalLogSeverity','signalLogMinutes'];
      function signalLogIdentity(){return alertEvidenceIdentityContext()}
      function signalLogOption(select,value,label){
        if(!Array.from(select.options).some(option=>option.value===value))select.appendChild(new Option(label,value));
        select.value=value;
      }
      function clearAlertLogNavigation(){
        const source=alertLogNavigation;
        if(!source)return;
        alertLogNavigation=null;
        resetSignalLogDrilldown();
        if(source.identity===signalLogIdentity())signalLogFilterIds.forEach((id,index)=>signalLogOption($(id),source.previousFilters[index],source.previousFilters[index]));
        else{$('signalLogService').value='';$('signalLogOwner').value='';$('signalLogSeverity').value='9';$('signalLogMinutes').value='240'}
        updateSignalLogOwnerSummary();
        $('signalLogAlertContext')?.replaceChildren();
      }
      function syncAlertLogDrilldownView(name,child,updateHash){
        if(alertLogNavigation&&(name!=='signals'||child!=='logs'||updateHash))clearAlertLogNavigation();
      }
      function restoreAlertLogDrilldownFromHash(raw){
        const source=alertLogNavigation;
        if(!source||raw!==source.hash)return false;
        clearAlertLogNavigation();
        if(source.identity!==signalLogIdentity()||!alertEvidenceCanOpenEvent())return false;
        setView(source.view,false);
        if(source.focus?.isConnected)source.focus.focus?.({preventScroll:true});
        source.returnToEvidence();
        return true;
      }
      function renderAlertLogContext(){
        const target=$('signalLogAlertContext');if(!target)return;
        if(!alertLogNavigation){target.replaceChildren();return}
        if(target.children.length)return;
        const source=alertLogNavigation;
        const copy=add(target,'div');
        add(copy,'strong','','告警原窗口');
        add(copy,'span','',when(source.from)+' → '+when(source.to)+' · '+source.service);
        const back=add(target,'button','btn','返回告警证据');back.type='button';
        back.addEventListener('click',()=>{
          if(alertLogNavigation!==source||source.returning||source.identity!==signalLogIdentity())return;
          source.returning=true;history.back();
          setTimeout(()=>{
            if(alertLogNavigation!==source)return;
            history.replaceState(null,'',source.hash?'#'+source.hash:location.pathname+location.search);
            restoreAlertLogDrilldownFromHash(source.hash);
          },350);
        });
      }
      function mountAlertLogLink(root,key,evidence,returnToEvidence){
        const gateway=key==='gateway-request-quality';
        const services=gateway?['rdk-gateway','rdk-gateway-standby']:['rdstudio-access'];
        if((!gateway&&!['nginx-5xx-log','access-5xx-rate','api-5xx-spike'].includes(key))||!alertEvidenceCanOpenEvent())return;
        const from=Date.parse(evidence.windowStart),to=Date.parse(evidence.windowEnd);
        if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to)return;
        add(root,'p','alert-evidence-note',gateway
          ?'按网关进程和告警窗口查看相关日志。'
          :'查看 Studio 访问日志中的 HTTP 5xx。日志采样范围与告警评估口径可能不同。');
        const identity=signalLogIdentity();
        const actions=add(root,'div','alert-log-actions');
        services.forEach(service=>{
          const button=add(actions,'button','btn',gateway?'查看 '+service+' 日志':'查看对应 5xx 日志');button.type='button';
          button.addEventListener('click',()=>{
            if(identity!==signalLogIdentity()||!alertEvidenceCanOpenEvent())return;
            const previousFilters=signalLogFilterIds.map(id=>$(id).value);
            const source={from,to,service,identity,previousFilters,returnToEvidence,view:state.viewSource||state.view,hash:location.hash.slice(1),returning:false};
            signalLogScope={from,to,identity,service,http5xx:!gateway};
            signalLogPeak=null;signalLogTrend=null;
            signalLogOption($('signalLogService'),service,service);
            $('signalLogOwner').value='';$('signalLogSeverity').value=gateway?'9':'17';
            updateSignalLogOwnerSummary();
            signalLogOption($('signalLogMinutes'),'alert','告警发生时窗口');
            closeAlertDetail();
            source.focus=document.activeElement;
            if(typeof returnToEvidence==='function')alertLogNavigation=source;
            setView('signals/logs',!alertLogNavigation);
            if(alertLogNavigation===source)history.pushState(null,'','#signals/logs');
          });
        });
      }
      async function loadLogFacets(){
        const service=$('signalLogService'),owner=$('signalLogOwner');
        if(!service||!owner||!signalQueryAvailable())return;
        const identity=signalLogIdentity();
        if(signalLogFacetsRead?.identity===identity&&Date.now()<signalLogFacetsRead.nextReadAt)return;
        const notice=$('signalLogFacetsNotice');
        const read={identity,nextReadAt:Infinity};signalLogFacetsRead=read;
        metricQueryFeedback(notice,'');
        try{
          const {facets}=await request('/api/ops/observability/logs/facets');
          if(read!==signalLogFacetsRead||identity!==signalLogIdentity())return;
          if(!Array.isArray(facets))throw new Error('invalid_log_facets');
          const serviceValue=service.value,ownerValue=owner.value,owners=new Map(),services=new Set();
          facets.forEach(f=>{
            if(f.owner)owners.set(f.owner,f.ownerLabel||f.owner);
            if(f.service)services.add(f.service);
          });
          service.replaceChildren(new Option('全部应用',''));
          [...services].sort().forEach(name=>{
            const label=name==='rdstudio-error-digest'?name+'（已废弃，由 d-obs-daily-digest 接替）':name;
            service.appendChild(new Option(label,name));
          });
          owner.replaceChildren(new Option('全部来源',''));
          owners.forEach((label,name)=>owner.appendChild(new Option(label,name)));
          signalLogOption(service,serviceValue,serviceValue);
          signalLogOption(owner,ownerValue,ownerValue);
          updateSignalLogOwnerSummary();
          read.nextReadAt=Date.now()+60_000;
        }catch(error){
          if(read!==signalLogFacetsRead||identity!==signalLogIdentity())return;
          if(error.status===403)return;
          metricQueryFeedback(notice,'应用和来源列表读取失败。',()=>{signalLogFacetsRead=null;loadLogFacets()});
        }
      }
      function updateSignalLogOwnerSummary(){
        const owner=$('signalLogOwner'),summary=$('signalLogOwnerSummary');
        if(summary)summary.textContent=owner?.value?'来源 · '+(owner.selectedOptions?.[0]?.textContent||owner.value):'按来源筛选';
      }
      function resetSignalLogDrilldown(){
        signalLogScope=null;signalLogPeak=null;signalLogTrend=null;
        const time=$('signalLogMinutes');
        if(time.value==='alert')time.value='240';
        Array.from(time.options).find(option=>option.value==='alert')?.remove();
      }
      function changeSignalLogFilter(event){
        if(typeof pendingSignalsDeepLink!=='undefined'&&pendingSignalsDeepLink?.child==='logs')pendingSignalsDeepLink=null;
        updateSignalLogOwnerSummary();
        if(signalLogScope&&(
          event.target.id==='signalLogMinutes'||$('signalLogService').value!==signalLogScope.service
        ))resetSignalLogDrilldown();
        signalLogPeak=null;signalLogTrend=null;runSignalsLogQuery();
      }
      function renderSignalLogTrend(root,trend,service,http5xx){
        root.replaceChildren();
        const {buckets}=trend;
        if(!buckets.length)return;
        const first=buckets[0],last=buckets[buckets.length-1];
        const peak=buckets.reduce((a,b)=>b.count>a.count?b:a);
        add(root,'h3','',http5xx?'HTTP 5xx 错误量':'错误日志量（ERROR+）');
        const context=add(root,'p','signal-log-context',(service||'全部应用')+' · '+Math.round((first.endMs-first.startMs)/60000)+' 分钟/桶');
        context.setAttribute('aria-label','错误趋势时间范围');
        if(peak.count===0){
          add(root,'p','signal-log-context','所选范围没有匹配的已入库错误日志。');
          return;
        }
        const same=bucket=>signalLogPeak?.startMs===bucket.startMs&&signalLogPeak?.endMs===bucket.endMs;
        const select=bucket=>{signalLogPeak=bucket;runSignalsLogQuery()};
        const bars=add(root,'div','signal-log-bars');
        bars.style.setProperty('--bucket-count',String(buckets.length));
        buckets.forEach(bucket=>{
          const label=when(bucket.startMs)+' 至 '+when(bucket.endMs)+'，'+bucket.count.toLocaleString()+' 条错误';
          const bar=add(bars,bucket.count?'button':'span','signal-log-bar'+(bucket===peak?' is-peak':''));
          bar.style.setProperty('--bucket-height',(100*bucket.count/peak.count)+'%');
          if(!bucket.count){bar.setAttribute('aria-hidden','true');return}
          bar.type='button';bar.title=label;bar.setAttribute('aria-label',label);
          bar.setAttribute('aria-pressed',String(same(bucket)));
          bar.addEventListener('click',()=>select(bucket));
        });
        const axis=add(root,'div','signal-log-time-axis');
        add(axis,'span','',when(first.startMs));add(axis,'span','',when(last.endMs));
        if(signalLogPeak){
          const row=add(root,'div','signal-log-selection');
          add(row,'strong','','已筛选 '+when(signalLogPeak.startMs)+' → '+when(signalLogPeak.endMs)+' · '+signalLogPeak.count.toLocaleString()+' 条错误');
          const reset=add(row,'button','btn','清除峰值筛选');reset.type='button';
          reset.addEventListener('click',()=>{signalLogPeak=null;runSignalsLogQuery()});
        }else{
          const action=add(root,'button','btn signal-log-peak-control','筛选峰值 · '+peak.count.toLocaleString()+' 条 · '+when(peak.startMs));
          action.type='button';action.addEventListener('click',()=>select(peak));
        }
      }
      function renderSignalLogRows(target,logs,context){
        target.replaceChildren();
        add(target,'p','signal-log-result',context);
        if(!logs.length){add(target,'div','signals-empty','所选范围内没有日志记录');return}
        const table=add(target,'table','signals-log-table signal-log-rows');table.setAttribute('role','table');
        table.setAttribute('aria-label','日志结果');
        const head=add(table,'thead');head.setAttribute('role','rowgroup');
        const header=add(head,'tr');header.setAttribute('role','row');
        ['时间','应用','级别','正文'].forEach(label=>{const th=add(header,'th','',label);th.setAttribute('scope','col');th.setAttribute('role','columnheader')});
        const body=add(table,'tbody');body.setAttribute('role','rowgroup');
        logs.forEach(row=>{
          const tr=add(body,'tr');tr.setAttribute('role','row');
          add(tr,'td','',when(row.timestampMs)).setAttribute('role','cell');
          add(tr,'td','',row.service||'—').setAttribute('role','cell');
          const level=String(row.severityText||'—');
          const severityCell=add(tr,'td');severityCell.setAttribute('role','cell');
          add(severityCell,'span','signals-log-sev '+level,level);
          add(tr,'td','signal-log-body',row.body||'').setAttribute('role','cell');
        });
      }
      async function runSignalsLogQuery(){
        const target=$('signalsLogTable'),chart=$('signalsLogTrend');
        if(!target||!chart||!signalQueryAvailable()||state.view!=='signals'||state.viewChild!=='logs')return;
        const identity=signalLogIdentity(),notice=$('signalLogNotice');
        if(alertLogNavigation&&alertLogNavigation.identity!==identity)clearAlertLogNavigation();
        renderAlertLogContext();
        if(signalLogScope&&signalLogScope.identity!==identity)resetSignalLogDrilldown();
        if(signalLogTrend&&signalLogTrend.identity!==identity){signalLogPeak=null;signalLogTrend=null}
        const service=$('signalLogService').value,owner=$('signalLogOwner').value;
        const severity=Number($('signalLogSeverity').value||9),minutes=Number($('signalLogMinutes').value)||240;
        const scope=signalLogScope,peak=signalLogPeak;
        const key=JSON.stringify([identity,service,owner,severity,minutes,scope]);
        if(signalLogTrend?.key!==key){signalLogTrend=null;chart.replaceChildren()}
        const query=new URLSearchParams({minutes:String(minutes),severityMin:String(peak?Math.max(17,severity):severity),limit:'200'});
        if(service)query.set('service',service);
        if(owner)query.set('owner',owner);
        if(scope?.http5xx)query.set('http5xx','1');
        const range=peak?{from:peak.startMs,to:peak.endMs}:scope;
        if(range){query.set('fromMs',String(range.from));query.set('toMs',String(range.to))}
        if(!peak)query.set('errorBuckets','1');
        const resultKey=JSON.stringify([identity,query.toString()]);
        if(signalLogRead?.key===resultKey)return;
        const revision=++signalLogRevision;
        const read={key:resultKey};signalLogRead=read;
        const current=()=>revision===signalLogRevision&&identity===signalLogIdentity()&&target.isConnected&&state.view==='signals'&&state.viewChild==='logs';
        if(signalLogResultKey!==resultKey){signalLogResultKey=null;target.replaceChildren()}
        target.setAttribute('aria-busy','true');
        metricQueryFeedback(notice,signalLogResultKey?'正在刷新日志 · 下方显示上次结果':'正在查询日志…');
        try{
          const data=await request('/api/ops/observability/logs?'+query.toString());
          if(!current())return;
          if(!Array.isArray(data.logs))throw new Error('invalid_logs');
          if(!peak&&Array.isArray(data.errorBuckets))signalLogTrend={identity,key,buckets:data.errorBuckets};
          const focusWasInChart=chart.contains(document.activeElement);
          if(signalLogTrend)renderSignalLogTrend(chart,signalLogTrend,service,Boolean(scope?.http5xx));
          if(focusWasInChart)chart.querySelector('.signal-log-bar[aria-pressed="true"],.signal-log-peak-control')?.focus({preventScroll:true});
          const window=metricResponseWindow(data.window)||(range&&{fromMs:range.from,toMs:range.to});
          const time=window?when(window.fromMs)+' → '+when(window.toMs):(metricTimeLabels[minutes]||minutes+' 分钟');
          const count=data.logs.length===200?'展示最近 200 条':'返回 '+data.logs.length+' 条日志';
          renderSignalLogRows(target,data.logs,count+' · '+time);
          signalLogResultKey=resultKey;
          metricQueryFeedback(notice,'');
        }catch(error){
          if(!current())return;
          if(error.status===403){
            chart.replaceChildren();target.replaceChildren();signalLogPeak=null;signalLogTrend=null;signalLogResultKey=null;
            metricQueryFeedback(notice,signalsLoadError(error));return;
          }
          const message=signalLogResultKey?'日志刷新失败 · 下方显示上次结果':'日志查询失败';
          metricQueryFeedback(notice,message,()=>{$('signalLogQueryBtn')?.focus({preventScroll:true});runSignalsLogQuery()});
        }finally{
          if(signalLogRead===read)signalLogRead=null;
          if(current())target.removeAttribute('aria-busy');
        }
      }
`;
