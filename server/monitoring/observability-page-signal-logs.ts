export const OPS_OBSERVABILITY_SIGNAL_LOGS_STYLE = `
  .run-story{min-width:0;line-height:1.6;overflow-wrap:anywhere;font-size:14px;color:var(--text)}
  .run-story small{display:block;color:var(--muted);font-size:12px}
  .run-story{padding:14px;border:1px solid var(--line);border-radius:10px;margin-block:12px}
  .run-story h4{margin:0;font-size:15px}
  .run-story .run-lead{margin:6px 0}
  .run-steps{padding:0;list-style:none;margin:10px 0}
  .run-steps li{display:grid;align-items:center;grid-template-columns:24px minmax(0,1fr) auto minmax(60px,auto);gap:10px;padding:9px 6px;border-top:1px solid var(--line)}
  .run-order{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
  .run-steps li>small{text-align:right}
  .run-steps :is(.critical,.warning) .run-step-outcome{color:var(--text);background:var(--task-warn,transparent);border-inline-start:3px solid var(--red);padding:2px 7px;border-radius:2px;font-weight:650}
  .run-actions{display:flex;flex-wrap:wrap;gap:7px;margin-top:12px}
  @media(max-width:680px){
    .run-story{padding:10px}
    .run-steps li{grid-template-columns:18px minmax(0,1fr) auto;gap:4px}
    .run-steps li>small{grid-column:3}.run-steps li>div{grid-row:span 2}.run-order{grid-row:span 2}
  }
  #mainContent #signalLogAlertContext:has(.task-logs-only)~:is(.signal-log-form,.log-trend-disclosure){display:none}
  #signalsLogTable .task-log-status{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;text-align:left;font-size:13px;line-height:1.65;color:var(--text);padding:10px 0;overflow-wrap:anywhere}
  #signalsLogTable .task-log-status>span{flex:1 1 230px}
  #signalsLogTable .task-log-status .btn:focus-visible{outline:2px solid currentColor;outline-offset:2px}
  #signalsLogTable .task-diagnosis{margin:12px 0;padding:4px 0 4px 14px;border-left:3px solid var(--accent);overflow-wrap:anywhere}
  #signalsLogTable :is(.task-diagnosis,.task-history){font-size:13px;line-height:1.65;color:var(--text);white-space:normal}
  #signalsLogTable :is(.task-diagnosis,.task-history) p{margin:5px 0}
  #signalsLogTable .task-evidence-path summary{display:list-item;cursor:pointer;padding:11px 0;min-height:44px;box-sizing:border-box;font-weight:600;color:var(--green-strong)}
  #signalsLogTable .task-evidence-path summary:focus-visible{outline:2px solid currentColor;outline-offset:2px}
  #signalsLogTable .task-evidence-path ol{padding:0;margin:8px 0;list-style:none}
  #signalsLogTable .task-evidence-path li{display:flex;gap:2px 12px;flex-wrap:wrap;justify-content:space-between;padding:6px 0;border-top:1px solid var(--line)}
  #signalsLogTable .task-evidence-path li span{color:var(--muted);font-variant-numeric:tabular-nums}
  #signalsLogTable .task-history{margin:8px 0 12px;overflow-wrap:anywhere}
  #signalsLogTable .task-history summary{cursor:pointer;font-weight:600;width:fit-content;padding:5px 0}
  #signalsLogTable .task-history summary:focus-visible,#signalsLogTable .task-diagnosis button:focus-visible{outline:2px solid currentColor;outline-offset:3px}
  #signalsLogTable .task-history .coverage-row{display:flex;gap:4px 20px;flex-wrap:wrap}
  #signalsLogTable .task-history .coverage-row strong{min-width:80px}
  @media(max-width:700px){
    #signalsLogTable .task-history .coverage-row{display:grid;grid-template-columns:1fr 1.25fr;gap:2px 8px}
    #signalsLogTable .task-history .coverage-row strong{grid-column:1/-1}
  }
  #signalsLogTable .task-history p{border-top:1px solid var(--line);padding-top:6px}
  #signalsLogTable .task-log-events{margin:12px 0;overflow-wrap:anywhere}
  #signalsLogTable .task-log-events p{padding:8px 0;border-bottom:1px solid var(--line);margin:0}
  #signalLogAlertContext>div:first-child{flex:1 1 270px}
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
      let taskLogTimer=null;
      function cancelTaskLogTimer(){
        if(taskLogTimer!==null)clearTimeout(taskLogTimer);
        taskLogTimer=null;
      }
      let signalLogScope=null;
      let signalLogPeak=null;
      let signalLogTrend=null;
      let alertLogNavigation=null;
      let signalLogRead=null;
      let signalLogResultKey=null;
      let signalLogFacetsRead=null;
      const signalLogFilterIds=['signalLogService','signalLogOwner','signalLogSeverity','signalLogMinutes'];
      // Keep only a display reference and a bounded interval in memory. Never infer a service from a model name.
      function runLogWindow(detail){
        const run=detail?.run, start=Date.parse(run?.startedAt);
        if(!run?.runRef||!Number.isFinite(start)||start<=0||start>Date.now()||!signalQueryAvailable())return null;
        const finish=Date.parse(run.completedAt);
        const end=Number.isFinite(finish)&&finish>=start?finish:start;
        const spans=(detail.traces||[]).flatMap(group=>group.spans||[]);
        const names=[...new Set(spans.map(span=>span.service?.name).filter(Boolean))];
        const from=start-120000,to=Math.min(end+120000,Date.now());
        if(from>=to||to-from>14*86400000)return null;
        return {from,to,identity:signalLogIdentity(),service:names.length===1?names[0]:'',runRef:run.runRef,
          environment:run.environment,summaryOnly:spans.length===0};
      }
      function prepareRunLogWindow(windowInfo){
        if(!windowInfo||windowInfo.identity!==signalLogIdentity()||!signalQueryAvailable())return false;
        clearAlertLogNavigation();resetSignalLogDrilldown();
        const prior=signalLogFilterIds.map(id=>$(id).value);
        signalLogScope={...windowInfo,prior};signalLogPeak=null;signalLogTrend=null;
        const service=windowInfo.service;
        signalLogOption($('signalLogService'),service,service||'全部应用');
        $('signalLogOwner').value='';$('signalLogSeverity').value='9';
        signalLogOption($('signalLogMinutes'),'alert','任务前后各 2 分钟');
        updateSignalLogOwnerSummary();
        $('signalLogAlertContext')?.replaceChildren();
        return true;
      }
      // Keep the opaque locator and alert return callback in this page only.
      // Reopen through the permission-checked detail reader, never from a cached response.
      function openTaskLogs(){
        const run=state.traceDetailOverview;
        const fromAlert=typeof alertRunDrilldown!=='undefined'?alertRunDrilldown:null;
        if(!signalLogScope?.runRef||!run?.locator||!alertRunDrilldownAllowed()){
          resetSignalLogDrilldown(true);toast('任务已变化，请重新打开任务后再查日志',false);return;
        }
        const source={run:{locator:run.locator,runRef:signalLogScope.runRef},fromAlert,
          identity:traceDetailIdentityKey(),hash:location.hash.slice(1),view:state.viewSource||'traces/runs'};
        // A shorter linked-log result can clamp the browser's saved document scroll.
        // Preserve the row's viewport offset, never a DOM node or a copy of the detail.
        if(!fromAlert&&state.view==='traces'&&state.viewChild==='runs'){
          const row=$('nativeTraceResults')?.querySelector?.('.trace-row-openable.selected');
          if(run.runRef===source.run.runRef&&Number.isFinite(run.returnRowTop)){
            source.run.returnRowTop=run.returnRowTop;
          }else if(row?.dataset.runRef===source.run.runRef&&row.getBoundingClientRect){
            source.run.returnRowTop=row.getBoundingClientRect().top;
          }
        }
        signalLogScope.taskReturn=source;
        resetTraceDetailForPage();
        $('nativeTraceDetail')?.remove();
        setView('signals/logs',false);
        if(state.view==='signals'&&state.viewChild==='logs')history.pushState(null,'','#signals/logs');
        else resetSignalLogDrilldown(true);
      }
      function restoreTaskFromLogs(raw){
        const scope=signalLogScope,source=scope?.taskReturn;
        if(!source||raw!==source.hash)return false;
        const allowed=scope.identity===signalLogIdentity()&&source.identity===traceDetailIdentityKey()&&
          alertRunDrilldownAllowed()&&signalQueryAvailable();
        resetSignalLogDrilldown(true);
        if(!allowed)return false;
        setView(source.view,false);
        if(state.view==='traces'&&['runs','session'].includes(state.viewChild))openRunObservability(source.run,source.fromAlert);
        return true;
      }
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
        if(signalLogScope?.runRef&&(name!=='signals'||child!=='logs'))resetSignalLogDrilldown(true);
        if(alertLogNavigation&&(name!=='signals'||child!=='logs'||updateHash))clearAlertLogNavigation();
      }
      function restoreAlertLogDrilldownFromHash(raw){
        if(restoreTaskFromLogs(raw))return true;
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
        if(signalLogScope?.runRef&&signalLogScope.identity===signalLogIdentity()){
          const scope=signalLogScope;
          target.replaceChildren();
          const copy=add(target,'div');
          add(copy,'strong','',(scope.linked?'本任务日志':'同一时段 · 可能包含其他任务')+' · '+scope.runRef+' · '+traceEnvironmentName(scope.environment));
          add(copy,'span','',when(scope.from)+' → '+when(scope.to));
          add(copy,'span','',scope.linked?'仅显示本任务的记录。桌面端迟报回执按服务端入库时间核对。':
            (scope.summaryOnly?'仅有任务摘要。':'')+'当前按时间查询，未按任务编号绑定。同一时段的错误只是线索。');
          if(scope.taskReturn){
            const toggle=add(target,'button','btn'+(scope.linked?' task-logs-only':' primary'),scope.linked?'查看同一时段':'只看本任务');
            toggle.type='button';
            toggle.addEventListener('click',()=>{
              if(scope!==signalLogScope||scope.identity!==signalLogIdentity())return;
              scope.linked=!scope.linked;
              runSignalsLogQuery();
              target.querySelector('button')?.focus({preventScroll:true});
            });
            const back=add(target,'button','btn','返回原任务');back.type='button';
            back.addEventListener('click',()=>{
              if(scope!==signalLogScope||scope.returning)return;
              scope.returning=true;back.disabled=true;
              history.back();
              setTimeout(()=>{
                if(scope!==signalLogScope||state.view!=='signals'||location.hash!=='#signals/logs')return;
                const hash=scope.taskReturn.hash;
                history.replaceState(null,'',hash?'#'+hash:location.pathname+location.search);
                restoreTaskFromLogs(hash);
              },500);
            });
          }
          const clear=add(target,'button','btn','退出任务时段');clear.type='button';
          clear.addEventListener('click',()=>{resetSignalLogDrilldown(true);runSignalsLogQuery()});
          return;
        }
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
      function resetSignalLogDrilldown(restore=false){
        cancelTaskLogTimer();
        const previous=signalLogScope;
        if(previous?.runRef){
          $('signalLogAlertContext')?.replaceChildren();
          if(restore&&previous.identity===signalLogIdentity()){
            signalLogFilterIds.forEach((id,i)=>signalLogOption($(id),previous.prior[i],previous.prior[i]));
          }else if(previous.identity!==signalLogIdentity()){
            $('signalLogService').value='';$('signalLogOwner').value='';$('signalLogSeverity').value='9';
          }
          updateSignalLogOwnerSummary();
        }
        signalLogScope=null;signalLogPeak=null;signalLogTrend=null;
        const time=$('signalLogMinutes');
        if(time.value==='alert')time.value='240';
        Array.from(time.options).find(option=>option.value==='alert')?.remove();
      }
      function changeSignalLogFilter(event){
        if(typeof pendingSignalsDeepLink!=='undefined'&&pendingSignalsDeepLink?.child==='logs')pendingSignalsDeepLink=null;
        updateSignalLogOwnerSummary();
        if(signalLogScope&&(
          event.target.id==='signalLogMinutes'||(!signalLogScope.runRef&&$('signalLogService').value!==signalLogScope.service)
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
          const basis=row.correlationBasis==='platform_mirror'?'任务编号与平台事件（同一条记录）':
            row.correlationBasis==='studio_failure'?'任务编号与服务端记录的执行结果':
            row.correlationBasis==='studio_run'||row.correlationBasis==='studio_receipt'?'任务编号':
            row.correlationBasis==='trace_span'?'链路和执行片段':'';
          add(tr,'td','signal-log-body',(row.body||'')+(basis?' ｜ 匹配依据：'+basis:'')).setAttribute('role','cell');
        });
      }
      function taskFailureAdvice(category,hint){
        if(category==='unknown'){
          if(hint==='gateway')return ['模型网关','核对网关响应和上游服务状态，确认请求是否送达模型服务。'];
          if(hint==='stream')return ['流式回复','检查回复是否中途停止，再核对网络连接和服务端的结束记录。'];
          if(hint==='completion')return ['回复生成','核对模型调用的返回状态和最后一个回复步骤。'];
        }
        switch(category){
          case 'network':return ['网络连接异常','核对任务发生时的网络和代理连接，再检查请求有没有到达服务端。'];
          case 'service_unavailable':return ['服务暂不可用','查看同一时段的服务告警和网关响应，确认服务恢复后再复测。'];
          case 'empty_response':return ['回复为空','返回原任务，检查模型调用和回复步骤，确认是否有内容返回。'];
          case 'timeout':return ['请求超时','返回原任务，先检查耗时最长的步骤，再核对服务响应时间。'];
          case 'external_agent':return ['外部助手异常','核对转交步骤和外部助手的返回结果。'];
          case 'context_length_exceeded':return ['输入超出长度限制','精简输入或新建会话，用同一目标复测。'];
          case 'rate_limit':return ['请求过于频繁','核对服务配额和限流记录，等待限流解除。'];
          case 'authentication':case 'permission_denied':return ['身份或权限异常','检查登录状态和任务所需权限。'];
          default:return ['原因未确定','先核对下方的日志和平台事件，再返回原任务查看异常步骤。'];
        }
      }
      function legacyFailureClues(task){
        if(task.delivery?.source!=='desktop'||!task.failurePath)return null;
        const codes={
          policy_denied:['工具操作被策略拒绝','对照工具权限与允许访问的路径。'],
          timeout:['工具执行超时','核对工具耗时和超时设置。'],
          device_command_failed:['设备命令执行失败','查看设备端的退出码和错误输出。'],
          dependency_unavailable:['工具依赖不可用','核对设备连接和依赖服务状态。'],
          not_found:['工具所需资源未找到','核对目标文件、设备或服务是否存在。'],
          repeat_guard:['重复调用被拦截','从首次失败的调用查起，后续拦截可能只是连带结果。'],
          execution_failed:['工具执行失败','核对该工具的参数与执行结果。']
        };
        const facts=task.verified||{},path=task.failurePath;
        const partial={
          tool_followup_cap_reached:['工具调用后的继续执行轮数已达上限','检查最后几次工具结果，把未完成步骤拆开验证。'],
          max_tokens:['模型输出达到长度上限','核对回复截断处，缩短输出或分段完成。'],
          max_turns_reached:['任务达到最大轮数','检查是否反复执行同一操作，再拆分任务。'],
          acceptance_audit:['任务未通过全部验收','逐项比对预期结果和实际产物，确认缺少哪一步。'],
          tool_loop_guard:['重复调用触发保护','检查重复的参数和首次报错，再决定是否重试。'],
          actuation_guard:['实际执行结果需要复核','核对设备状态和执行回执，避免重复操作。'],
          tool_intent_only:['工具执行后只记录了后续计划','核对计划中的操作是否真正执行。']
        };
        const failures=Object.keys(codes).filter(code=>facts.toolFailures?.includes(code));
        const detail=[];
        const device=Number.isSafeInteger(facts.deviceCommands)&&facts.deviceCommands>0&&facts.deviceCommands<=facts.recordedTools;
        const calls=task.execution.toolCallCount;
        const knownCalls=Number.isSafeInteger(calls)&&calls>=0;
        const clipped=knownCalls&&device&&calls>facts.recordedTools;
        if(device){
          detail.push('任务记录中有 '+facts.recordedTools+' 条工具名称，其中 '+facts.deviceCommands+' 条为设备命令。'+
            (clipped?'名称列表不完整。不能用列表末尾推断最后一次实际调用。':'')+'调用记录不能证明设备命令失败。');
        }
        if(task.execution.outcome==='completed_partial'&&Object.hasOwn(partial,facts.partialReason)){
          const [summary,next]=partial[facts.partialReason];
          detail.push('桌面任务结束标记 · partial_reason='+facts.partialReason+'。这是部分完成的判定依据，不能说明底层服务出了故障。');
          if(failures.length)detail.push('同任务还记录了'+failures.map(c=>codes[c][0]).join('、')+'。');
          return {summary:'桌面端记录：'+summary+'。',next,detail,partial:true};
        }
        if(failures.length){
          const summary='平台记录：'+failures.map(code=>codes[code][0]).join('、')+'。';
          detail.push('仅核对同一任务的工具报错。工具报错不一定是整次任务失败的原因。');
          return {summary,next:codes[failures[0]][1],detail};
        }
        if(task.delivery.spanCount||!path.symptom)return null;
        const noReply=path.symptom==='empty_response';
        const stage=path.firstTextMs>0?'已有文字输出记录':path.firstEventMs>0?'已收到首个事件，未记录文字输出':'仅确认任务已启动';
        const lastDevice=device&&facts.lastDeviceCall===true;
        const retry=Number.isSafeInteger(task.execution.retryCount)&&task.execution.retryCount>0;
        const beforeText=!path.firstTextMs&&path.firstEventMs>0&&knownCalls&&calls===0&&!device;
        const toolSummary=clipped?'工具名称只保留了 '+facts.recordedTools+' / '+calls+' 条，其中有设备命令，无法确定最后一次调用。':
          lastDevice?'最后记录的工具是设备命令。':device?'记录中包含设备命令。':
          beforeText?'未记录工具调用。':'';
        const summary='可确认的进度：'+stage+'。'+toolSummary+
          (retry?'任务中有 '+task.execution.retryCount+' 次自动重试。':'');
        let next;
        if(noReply){
          next=path.firstTextMs>0?'已有文字事件，但收尾时没有可见回复。先查最终回复的组装与过滤记录。':
            '核对模型返回内容和任务收尾记录，再查桌面端是否显示。';
          detail.push('任务结束时的空回复标记只说明最终可见内容为空。中途产生文字不能证明已交付最终回复。');
        }else if(retry){
          next='有自动重试，先查第一轮的首条报错，再对照最后一轮的中止时间。';
        }else if(beforeText){
          next='先查首段文字返回前的请求取消、超时或断连记录。';
        }else if(clipped){
          next='按完整任务编号查桌面日志，补齐调用和返回时间，再核对中止前未返回的命令。';
        }else if(device){
          next='对照设备命令退出码、返回时间和任务中止时间，检查有无未返回的调用。';
        }else{
          next='先查桌面端停止、超时或断连记录，不能据此判断是用户主动停止。';
        }
        const elapsed=task.execution.elapsedMs;
        const point=path.firstTextMs||path.firstEventMs;
        if(Number.isSafeInteger(elapsed)&&Number.isSafeInteger(point)&&point>0&&elapsed>=point){
          detail.push('建议核对的日志区间：任务启动后 '+point+' 至 '+elapsed+' 毫秒，从'+
            (path.firstTextMs?'首次文字输出':'首个事件')+'到任务结束。区间长度不代表等待时长。');
        }
        if(lastDevice&&!clipped)detail.push('设备命令名称在调用开始时记录。核对最后一次调用有没有退出码或返回结果，不能把缺少结果当作命令失败。');
        if(!noReply)detail.push('中止信号没有注明发起方，不能认定为用户取消。');
        detail.push('未找到可核实的原始步骤或同任务工具报错。请按任务编号核对桌面端日志，不能只凭时间认定根因。');
        // A missing terminal event cannot establish which actor cancelled the run.
        const label=noReply&&path.firstTextMs>0?'生成过文字，结束时没有可见回复':
          !noReply&&beforeText?'收到首个事件后操作中止，未记录文字输出':null;
        return {summary,next,detail,label};
      }
      function taskEvidencePath(task,status){
        const path=task.failurePath, fact=task.execution;
        if(!path)return null;
        const first=path.firstEventMs, text=path.firstTextMs;
        const positive=n=>Number.isSafeInteger(n)&&n>0;
        const offset=n=>'启动后 '+n+' 毫秒';
        const rows=[];
        const counts=path.errorSegments||{};
        const parts=[['client','客户端'],['transport','请求传输'],['agent','助手执行'],['other','其他环节']]
          .filter(([key])=>positive(counts[key])).map(([key,title])=>title+' '+counts[key]+' 个');
        const signal=parts.length?'报错片段分布：'+parts.join('、')+'。同一故障可能影响多个环节。':'';
        if(fact.startedAt)rows.push(['任务启动',when(fact.startedAt)]);
        if(positive(first))rows.push(['首个事件',offset(first)]);
        if(positive(text))rows.push(['开始生成文字',offset(text)]);
        if(fact.completedAt)rows.push(['任务结束 · '+status,when(fact.completedAt)]);
        if(task.delivery?.archivedAt)rows.push(['服务端入库',when(task.delivery.archivedAt)]);
        const verified=task.verified;
        const receipt=verified?.failureReceipt||task.rows?.some(row=>row.correlationBasis==='studio_failure');
        const checked=[task.delivery?.hasReceipt?'入库回执':'',receipt?'失败回执':''].filter(Boolean);
        const sources=checked.length?'按完整任务编号核对了'+checked.join('和')+'。':'';
        const title=task.delivery?.spanCount?'任务记录与链路':checked.length?'任务记录与回执':'任务执行记录';
        const basis=task.delivery?.spanCount?(parts.length?'有报错片段':'有执行片段'): '缺原始链路';
        const logs=verified?.linkedLog?'有关联日志':checked.length?'仅有'+(receipt?'失败回执':'入库回执'):
          task.rows?.length?'有关联日志':task.delivery?.waitMs?'日志等待同步':'缺应用日志';
        const coverage=basis+' · '+logs;
        const note=task.delivery?.spanCount?'仅统计当前任务下可读取的执行片段。':'未收到原始执行片段。以下节点取自任务记录，无法还原每一步调用。';
        const operations=Array.isArray(path.errorSteps)?path.errorSteps:[];
        const details=operations.map(step=>(step.stage==='model'?'模型请求':'工具调用')+'报错 '+step.count+' 次，首条耗时 '+step.durationMs+' 毫秒。');
        const totals=[['输入',verified?.inputTokens],['输出',verified?.outputTokens]]
          .filter(([,n])=>positive(n)).map(([name,n])=>name+' '+n);
        if(totals.length)details.push('任务用量记录（Token） · '+totals.join('，')+'。用量无法证明用户收到了回复。');
        if(!task.delivery?.spanCount&&positive(fact.toolCallCount))details.push('任务记录包含 '+fact.toolCallCount+' 次工具调用，当前缺少逐步结果。');
        if(!task.delivery?.spanCount&&!checked.length&&!task.rows?.length)details.push('可用任务编号和启动时间核对桌面端日志，不能按邻近时间推断根因。');
        const lead=operations.length===1
          ?(operations[0].stage==='model'?'优先核对模型请求与网关返回状态。':'优先核对工具执行结果和调用参数。')
          :operations.length?'模型请求和工具调用均有报错，需逐项核对。':'';
        return {rows,title,note,sources,signal,lead,details,coverage};
      }
      function taskSymptom(task){
        const path=task.failurePath;
        if(!path||task.delivery?.source!=='desktop'||(task.category&&task.category!=='unknown'))return null;
        switch(task.diagnosticSignal){
          case 'scene_mismatch':
            return ['完成校验未通过 · 3D 装配与保存的场景不符','桌面端记录的完成说明与已保存场景不一致。先对照当时保存的场景，逐项核对回复中的组件型号、数量和装配状态。'];
          case 'conflicting_status':
            return ['错误码不一致 · 401 / 400','桌面端提示鉴权失败，摘要还提到网关 400。先核对原请求参数和网关状态，暂不能判定密钥无效。'];
          case 'key_rejected':
            return ['模型请求鉴权失败 · 401','桌面端记录了密钥被拒绝。核对模型对应的服务商、密钥配置和网关鉴权记录。'];
          case 'key_reported':
            return ['桌面端提示鉴权失败 · 401','先核对模型请求和网关返回码，密钥是否失效仍需确认。'];
          case 'upstream_timeout':
            return ['上游响应超时 · 504','桌面端记录了网关超时。对比网关等待时长与模型服务耗时。'];
        }
        if(path.symptom==='operation_aborted'){
          const generated=path.firstTextMs>0;
          return [generated?'开始生成文字后，操作中止':'操作中止，未记录首次文字输出',
            '桌面端报告操作中止，具体触发原因未确定。'+(generated?'先核对中止前的工具调用和未完成的操作。':'先核对停止操作、请求超时和连接中断记录。')];
        }
        if(path.symptom==='empty_response')return ['任务结束时没有可见回复',
          '桌面端报告没有最终回复。'+(path.firstTextMs>0?'已有文字生成记录，优先检查回复是否在收尾或显示时丢失。':'先检查模型是否返回内容，再核对回复是否显示。')];
        return null;
      }
      // A time window is a lookup aid, never a join key. Use only this
      // run's validated milestones, never a later task or its upload time.
      function desktopLogWindow(task){
        const {execution:fact,checkpoint,delivery,failurePath:path}=task;
        if(delivery?.source!=='desktop'||delivery.spanCount!==0||!fact||checkpoint?.source!=='scoped_run')return null;
        const start=Date.parse(fact.startedAt),end=Date.parse(fact.completedAt);
        const duration=fact.elapsedMs;
        if(!Number.isSafeInteger(duration)||duration<0||!Number.isFinite(start)||!Number.isFinite(end)||end<start)return null;
        const points=[[0,'任务启动'],[path?.firstEventMs,'首个事件'],[path?.firstTextMs,'首次文字输出'],[checkpoint.tool?.offsetMs,'工具报错']];
        const span=end-start;
        const inconsistent=(path?.firstTextMs>0&&path.firstTextMs<path.firstEventMs)||points.some(([offset],index)=>index&&offset!=null&&
          (!Number.isSafeInteger(offset)||offset<0||offset>span||offset>duration));
        const [offset,name]=points.reduce((last,item)=>!inconsistent&&Number.isSafeInteger(item[0])&&
          item[0]>=last[0]&&(item[0]>0||item[1]==='工具报错')?item:last,points[0]);
        const review=task.review;
        const whole=review?.step==='retry'||review?.step==='partial_tools';
        const from=new Date(start+(whole?0:offset)).toISOString();
        const until=new Date(end).toISOString();
        const range=from.slice(0,10)===until.slice(0,10)?from.slice(0,10)+' '+from.slice(11,23)+' – '+until.slice(11,23):from.slice(0,23)+' – '+until.slice(0,23);
        const hint=inconsistent?'时间记录不一致，按整段任务核对。':name==='工具报错'?'先查该工具的返回结果与退出码。':
          name==='首次文字输出'?'先核对生成后的中止或交付记录。':name==='首个事件'?'先核对首次文字输出前的请求记录。':'缺少中间步骤，按整段任务核对。';
        const hints={
          retry:'从首次请求开始，逐轮核对重试前的第一条错误。最后的中止提示可能掩盖更早的失败。',
          partial_tools:'工具清单不全。先补齐每次设备命令的发起、返回和退出码，再判断卡在哪一步。',
          device_return:'按调用编号配对命令和返回结果，优先检查最后一条没有返回的命令。缺少回执不能证明执行失败。',
          completion:'任务结束时未得到可见回复。依次核对最终文字、组装与过滤结果、发送回执。',
          before_text:'首次响应后未记录工具调用或文字，优先查首段文字返回前的取消、超时和断连记录。'
        };
        const advice=review&&Object.hasOwn(hints,review.step)?hints[review.step]:null;
        const proof=[];
        if(advice){
          if(review.missingToolNames>0)proof.push('缺 '+review.missingToolNames+' 个工具名称，不能确定最后一次实际调用');
          if(review.consecutiveDeviceStarts>1)proof.push('保留的末尾 '+review.consecutiveDeviceStarts+' 项均为设备命令启动记录，不代表命令相同或执行失败');
          if(review.step==='retry')proof.push('共记录 '+fact.retryCount+' 次自动重试，缺少每轮的独立报错');
          if(review.step==='completion'&&path.firstTextMs)proof.push('有中途文字记录，不能证明最终回复已交付');
          if(review.step==='before_text'&&!inconsistent&&path.firstEventMs)proof.push('首个事件后 '+(span-path.firstEventMs)+' 毫秒任务结束，未记录首次文字输出');
        }
        // Both endpoints use the browser's zone, including the offset on
        // that date. UTC remains the portable handoff and clipboard value.
        let local='';
        try{
          const clock=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',
            hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23',timeZoneName:'longOffset'});
          const first=clock.format(new Date(from)),last=clock.format(new Date(until));
          local='本机时间 '+first+' – '+last;
        }catch{ /* The exact UTC range is still available. */ }
        const context=desktopPriorEvidence(review,fact);
        const milestones=[];
        if(review&&!inconsistent&&span===duration){
          const seconds=ms=>Number((ms/1000).toFixed(3))+' 秒';
          if(path.firstEventMs>0)milestones.push('首个事件 +'+seconds(path.firstEventMs));
          if(path.firstTextMs>0)milestones.push('首次文字 +'+seconds(path.firstTextMs));
          milestones.push((review.step==='completion'?'结束时无最终回复':'中止')+' +'+seconds(span));
          const calls=fact.toolCallCount,listed=task.verified?.recordedTools;
          if(Number.isSafeInteger(listed)&&listed>0&&Number.isSafeInteger(calls)&&calls>=listed)
            milestones.push('有名称的工具记录 '+listed+' / '+calls);
        }
        // A measured interval is not a timeout and cannot establish cancellation.
        let interval='';
        if(milestones.length&&review.step==='before_text'&&path.firstEventMs>0&&!path.firstTextMs)
          interval='首个事件后 '+(span-path.firstEventMs)+' 毫秒中止，未记录首次文字。';
        if(milestones.length&&review.step==='completion'&&path.firstTextMs>0)
          interval='首次文字后 '+(span-path.firstTextMs)+' 毫秒结束，未见最终回复。';
        return {interval,label:'从'+(whole?'任务启动':name)+'查到任务结束',range:range+' UTC',local,context,
          hint:!inconsistent&&advice?advice:hint,proof:proof.join('。'),timeline:milestones.join(' → ')};
      }
      function desktopPriorEvidence(review,fact){
        const previous=review?.previous;
        if(!Array.isArray(previous)||!previous.length||previous.length>2)return '';
        const previousStatus={completed:'完成',completed_partial:'部分完成',error:'失败',failed:'失败',timeout:'超时',cancelled:'取消'};
        const count=n=>Number.isSafeInteger(n)&&n>=0;
        if(!previous.every((r,i)=>r&&Object.hasOwn(previousStatus,r.outcome)&&count(r.tools)&&count(r.retries)&&
          count(r.gapMs)&&r.gapMs<=86400000&&(!i||r.gapMs>previous[i-1].gapMs)))return '';
        const prior=previous[0];
        const scope='同一会话、设备、版本和模型下，';
        const retry=review.step==='retry'&&count(fact.retryCount)&&fact.retryCount>0;
        if(retry&&previous.length===2&&previous.every(r=>r.outcome==='cancelled'&&r.retries===fact.retryCount)){
          return scope+'前两条任务都在重试 '+fact.retryCount+' 次后取消。先对比三条任务第一轮的首条报错，不能判定取消与本次中止同因。';
        }
        const seconds=Math.floor(prior.gapMs/1000);
        const gap=seconds<1?'不到 1 秒':seconds<60?seconds+' 秒':seconds<3600?'约 '+Math.floor(seconds/60)+' 分钟':'约 '+Math.floor(seconds/3600)+' 小时';
        const lead=scope+'上一条可比任务在本次开始前 '+gap+'结束（'+previousStatus[prior.outcome]+'）。';
        if(prior.sameSymptom&&prior.outcome==='error')return lead+'两次提示相同，优先对比中断位置，原因可能不同。';
        if(prior.outcome!=='completed'||!count(fact.toolCallCount))return lead+'仅供对照，不能认定两次执行原因相同。';
        const difference='工具调用从 '+prior.tools+' 次变为 '+fact.toolCallCount+' 次。';
        const focus={before_text:'本次没有记录工具调用，先查请求为何在输出文字前中断。',
          completion:'先查本次生成的内容有没有送到界面。',partial_tools:'先补齐本次缺少的调用明细。',
          device_return:'先找本次发出后没有对应结果的命令。',retry:'先对照重试前的错误。'};
        return lead+difference+(focus[review.step]||'')+'任务内容可能不同，次数差异不能说明原因。';
      }
      // Read the Studio export in this page only. Do not add local data to
      // task, clipboard, network, analytics, storage or shared page state.
      async function inspectDesktopFile(file,task,snapshot=false){
        const limit=8*1024*1024;
        const name=String(file?.name||'').toLowerCase();
        const zip=name.endsWith('.zip');
        const target=snapshot?'dock-ui-snapshot.json':'agent-run-observability.json';
        const manual='请先解压诊断包，再选择 '+target+'（不超过 8 MB）。';
        if(!file?.size||(!zip&&file.size>limit))return '请选择非空且不超过 8 MB 的 '+target+'。';
        if(zip&&file.size>128*1024*1024)return '诊断包超过 128 MB。'+manual;
        if(!zip&&!name.endsWith('.json'))return '请选择 Studio 导出的 ZIP 或 JSON 文件。';
        const key=task.fileCheck;
        const start=Date.parse(task.execution?.startedAt);
        if(!key?.salt||!key.digest||!Number.isFinite(start)||!globalThis.crypto?.subtle)return '无法核对任务，请刷新并使用安全连接。';
        let data;
        let text;
        try{text=zip?await readStudioArchive(file,limit,target):await file.text()}
        catch{return zip?'无法安全读取此 ZIP。'+manual:'读取失败，请重选原文件。'}
        if(text===null)return snapshot?'没有界面快照，请从原会话重新导出，旧版可能没有保存。':'压缩包中没有运行摘要。请核对原会话，旧版可能没有保存这项记录。';
        try{data=JSON.parse(text)}catch{return '无法读取 JSON，请重新选择原始诊断摘要。'}
        if(snapshot)return inspectDesktopSnapshot(data,key,start);
        if(!Array.isArray(data)){
          if(data?.status==='empty'&&Array.isArray(data.summaries)&&!data.summaries.length)return '诊断包没有任务记录，请核对设备和会话。';
          return '文件格式不匹配，请使用诊断包里的 agent-run-observability.json。';
        }
        if(data.length>1000)return '记录超过 1000 条，请导出对应会话的诊断摘要。';
        const valid=data.filter(row=>typeof row?.runId==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.runId));
        const encoder=new TextEncoder();
        const matches=[];
        for(const row of valid){
          const hash=await crypto.subtle.digest('SHA-256',encoder.encode(key.salt+':'+row.runId));
          const digest=Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
          if(digest===key.digest)matches.push(row);
        }
        if(!matches.length)return '没有匹配本任务的记录。请核对原设备和会话，旧版可能未保存此记录。';
        if(matches.length!==1)return '同一任务出现多条记录，无法唯一核对。请检查原始文件。';
        const run=matches[0];
        if(run.schema!=='agent_run_observability.v1')return '当前只支持 Studio v1 运行摘要，请检查导出的文件。';
        if(!Number.isSafeInteger(run.startedAt)||Math.abs(start-run.startedAt)>120000)return '编号匹配，但开始时间不一致。请核对设备时钟和原始文件。';
        const end=run.completion;
        if(!end||typeof end!=='object'||Array.isArray(end))return '缺少任务结束摘要，请检查原始诊断包。';
        if(end.status&&end.status!=='unknown'&&end.status!=='error'&&end.status!=='interrupted')
          return '本地任务状态与线上失败记录不一致。请先核对最终状态，暂不推断原因。';
        const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=10000000;
        const points=[];
        const causes={timeout:'请求超时，核对等待时限和连接状态。',network:'网络异常，核对连接中断时间。',
          authentication:'身份验证失败，检查登录状态和服务配置。',rate_limit:'请求受到限流，查看重试间隔。',
          permission_denied:'权限不足，核对被拒绝的操作。',context_length:'上下文超限，核对输入长度。'};
        if(typeof end.errorCategory==='string'&&Object.hasOwn(causes,end.errorCategory))points.push('结束记录提示'+causes[end.errorCategory]);
        if(end.stopReason==='length'||end.stopReason==='max_tokens')points.push('输出达到长度上限，请检查回复是否被截断。');
        if(end.toolLoopGuardFallback===true)points.push('触发了连续调用保护，请核对重复操作前的首条错误。');
        const events=run.sse?.eventCounts;
        const starts=events?.tool_start,results=events?.tool_result;
        if(count(starts)&&count(results)&&starts+results>0){
          const comparison=count(task.execution.toolCallCount)&&starts!==task.execution.toolCallCount
            ?'与线上启动次数不一致，先核对记录范围。'
            :starts!==results?'次数不一致，按调用编号核对，不能据此判断执行失败。':'数量一致，仍需核对返回状态。';
          points.push('本机工具启动 '+starts+' 次，返回 '+results+' 次。'+comparison);
        }
        const tools=run.tools;
        if(Array.isArray(tools)&&tools.length<=1000){
          let failed=0,device=0;
          for(const t of tools){
            if(!count(t?.count)||!count(t?.errors)||t.errors>t.count)continue;
            failed+=t.errors;
            if(t.toolName==='device_exec')device+=t.errors;
          }
          if(device)points.push('设备命令报错 '+device+' 次。请按调用编号核对退出码和错误输出。');
          if(failed>device)points.push('其他工具报错 '+(failed-device)+' 次，先查首条失败记录。');
        }
        if(Array.isArray(end.failedToolNames)&&end.failedToolNames.length<=1000&&
          end.failedToolNames.includes('device_exec')&&!points.some(x=>x.startsWith('设备命令报错')))
          points.push('结束摘要列出设备命令失败，请核对退出码。');
        const approvals=run.approvals,send=run.channelDeliveries;
        if(count(approvals?.denied)&&count(approvals.decisions)&&approvals.denied>0&&approvals.denied<=approvals.decisions)
          points.push('有 '+approvals.denied+' 次审批未通过，核对被拒绝的操作。');
        if(count(send?.failures)&&count(send.attempts)&&send.failures>0&&send.failures<=send.attempts)
          points.push('渠道发送失败 '+send.failures+' 次，核对接收端和发送回执。');
        if(task.review?.step==='completion'&&count(end.finalTextChars))
          points.push(end.finalTextChars?'本地最终文字非空，与线上无可见回复存在差异，核对发送和界面显示。':'本地最终文字为 0 字，先检查生成与组装环节。');
        return '本机文件匹配 · '+(points.length?points.join(' '):'没有明确的错误线索，请核对原始日志。')+
          ' 文件来源未验证，单项报错不能直接判定整次任务的根因。';
      }
      // Only after explicit opt-in. Do not read message text, shell output,
      // device IP, filenames or session-level errors as evidence for a run.
      async function inspectDesktopSnapshot(data,key,start){
        const device=data?.device?.id,session=data?.studioSessionId;
        const valid=id=>typeof id==='string'&&id.length>0&&id.length<=256&&id===id.trim();
        if(!key.originDigest||!valid(device)||!valid(session))return '缺少板卡或会话编号，无法核对。请选原会话导出的界面快照。';
        const digest=async value=>{
          const bytes=new TextEncoder().encode(key.salt+':'+value);
          return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
        };
        if(await digest(JSON.stringify([device,session]))!==key.originDigest)
          return '板卡或会话不一致。请回 Studio 切换板卡，再搜索原会话。';
        const messages=data.chatMessages;
        if(!Array.isArray(messages)||messages.length>4000)return '快照消息缺失或超过 4000 条，无法核对本任务。';
        const matches=[];
        for(const m of messages){
          if(m?.role==='ai'&&typeof m.runId==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(m.runId)
            && await digest(m.runId)===key.digest)matches.push(m);
        }
        if(!matches.length)return '板卡和会话匹配，但快照未包含本任务。请在保存原对话的电脑上重新导出。';
        if(matches.length!==1)return '同一任务有多条回复，无法唯一核对。请检查原始记录。';
        const message=matches[0];
        if(message.startedAt!=null&&(!Number.isSafeInteger(message.startedAt)||Math.abs(message.startedAt-start)>120000))
          return '快照与线上开始时间不一致，暂不采用工具状态。';
        const blocks=message.blocks;
        if(!Array.isArray(blocks)||blocks.length>2000)return '已匹配任务，但没有可核对的工具明细或记录过多。';
        const seen=new Set();
        let failed=0,cancelled=0,ok=0,unknown=0,ordinal=0;
        let exit='',conflict=false;
        // Only fixed, structured Studio values on this exact assistant turn.
        // Block order is display order, not a causal timeline.
        const reasons={tool_wait_timeout:'等待工具返回超时',max_tokens:'达到输出长度上限',
          max_turns_reached:'达到对话轮数上限',tool_followup_cap_reached:'达到工具跟进上限',
          provider_error_after_tool_results:'工具返回后模型请求报错',reply_incomplete:'回复不完整',
          self_check_failed:'自检未通过',action_no_tool_completion_claim:'完成声明缺少工具执行记录'};
        const stops=new Set();
        for(const b of blocks){
          if(b?.type==='continue-run'&&typeof b.stopReason==='string'&&Object.hasOwn(reasons,b.stopReason))
            stops.add(reasons[b.stopReason]);
          if(b?.type!=='terminal'||b.toolName!=='device_exec')continue;
          ordinal++;
          if(!valid(b.toolCallId)){unknown++;continue}
          if(seen.has(b.toolCallId))return '同一命令有重复记录，暂不统计。请核对原始命令结果。';
          seen.add(b.toolCallId);
          if(b.observationEnded!==undefined||b.runDetached!==undefined&&b.runDetached!==false)unknown++;
          else if(b.status==='success'||b.status==='error'){
            const code=b.exitCode;
            if(Number.isSafeInteger(code)&&code>=0&&code<=255){
              if(!exit&&code!==0)exit='快照中第 '+ordinal+' 条设备命令退出码为 '+code+'。';
              if((code===0)!==(b.status==='success'))conflict=true;
            }
            if(b.status==='error')failed++;else ok++;
          }
          else if(b.status==='cancelled')cancelled++;
          else unknown++;
        }
        const counts=failed+ok+cancelled+unknown
          ?'设备命令显示成功 '+ok+' 次、报错 '+failed+' 次、取消 '+cancelled+' 次、未确认 '+unknown+' 次。'
          :'没有设备命令明细。';
        const stop=stops.size===1?'界面记录的暂停原因：'+[...stops][0]+'。':stops.size>1?'出现多种暂停提示，请按原会话逐项核对。':'';
        const advice=conflict?'退出码与界面状态不一致，请先核对原始回执。':exit?'先核对此命令的错误输出和后续重试。':failed?'先查报错命令的退出码和错误输出。':unknown?'先核对未确认的命令，避免重复执行。':'请核对原始运行日志。';
        return '本机快照 · 板卡、会话和任务匹配。'+(message.startedAt==null?'快照未提供开始时间。':'')+
          stop+exit+counts+advice+'仅反映界面当时的记录，不能确认整次任务的根因。';
      }
      // Read only the requested Studio entry. Never unpack sibling files.
      async function readStudioArchive(file,limit,target){
        if(!['agent-run-observability.json','dock-ui-snapshot.json'].includes(target))throw Error('unsupported entry');
        const ensure=ok=>{if(!ok)throw Error('unsupported archive')};
        const view=async(start,length)=>{
          ensure(start>=0&&length>=0&&start+length<=file.size);
          return new DataView(await file.slice(start,start+length).arrayBuffer());
        };
        const u16=(v,i)=>v.getUint16(i,true),u32=(v,i)=>v.getUint32(i,true);
        // Studio uses single-disk ZIP without comments or ZIP64.
        const end=await view(file.size-22,22);
        const count=u16(end,10),size=u32(end,12),offset=u32(end,16);
        ensure(u32(end,0)===0x06054b50&&!u32(end,4)&&u16(end,8)===count&&count<=512&&
          !u16(end,20)&&size<=524288&&offset+size===file.size-22);
        const index=await view(offset,size);
        const sameName=(v,i,len)=>len===target.length&&Array.from(target).every((c,k)=>c.charCodeAt(0)===v.getUint8(i+k));
        let pos=0,entry;
        for(let i=0;i<count;i++){
          ensure(u32(index,pos)===0x02014b50);
          const n=u16(index,pos+28);
          if(sameName(index,pos+46,n)){
            ensure(!entry&&!u16(index,pos+34));
            entry={flags:u16(index,pos+8),method:u16(index,pos+10),crc:u32(index,pos+16),
              packed:u32(index,pos+20),length:u32(index,pos+24),at:u32(index,pos+42)};
          }
          pos+=46+n+u16(index,pos+30)+u16(index,pos+32);
        }
        ensure(pos===size);
        if(!entry)return null;
        const {flags,method,crc,packed,length,at}=entry;
        ensure((flags&~0x800)===0&&(method===0||method===8)&&length>0&&length<=limit&&packed<=limit+65536);
        const header=await view(at,30+target.length);
        ensure(u32(header,0)===0x04034b50&&u16(header,6)===flags&&u16(header,8)===method&&
          u32(header,14)===crc&&u32(header,18)===packed&&u32(header,22)===length&&
          sameName(header,30,u16(header,26)));
        const start=at+30+target.length+u16(header,28);
        ensure(start+packed<=offset);
        const src=file.slice(start,start+packed).stream();
        const reader=(method===8?src.pipeThrough(new DecompressionStream('deflate-raw')):src).getReader();
        const bytes=new Uint8Array(length);
        let used=0;
        try{
          while(true){
            const {done,value}=await reader.read();
            if(done)break;
            ensure(used+value.length<=length);
            bytes.set(value,used);used+=value.length;
          }
        }finally{await reader.cancel()}
        ensure(used===length);
        // Standard ZIP CRC-32 checks accidental corruption, not provenance.
        const table=Uint32Array.from({length:256},(_,x)=>{
          for(let i=0;i<8;i++)x=x&1?(x>>>1)^0xedb88320:x>>>1;
          return x;
        });
        let sum=0xffffffff;
        for(const b of bytes)sum=(sum>>>8)^table[(sum^b)&255];
        ensure(((~sum)>>>0)===crc);
        return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      }
      function renderDesktopFileCheck(parent,task,current){
        const area=add(parent,'details','task-local-proof');
        const key=task.fileCheck;
        add(area,'summary','','找回原会话 · 用本机诊断包核对原因');
        const when=new Date(task.execution.startedAt);
        const info=[key.board||'板卡型号未知',key.version?'Studio '+key.version:'',Number.isFinite(when.getTime())?'任务开始于 '+when.toLocaleString('zh-CN')+'（本机时间）':''];
        add(area,'p','task-origin-hint',info.filter(Boolean).join(' · '));
        const stamp=key.sessionCreatedMs;
        const hasSearch=Number.isSafeInteger(stamp)&&stamp>0;
        const find=add(area,'div','task-origin-find');
        add(find,'p','',hasSearch?'在原电脑打开 Studio，用同一账号选中板卡，在「历史任务 → 搜索任务」粘贴搜索词。':'在原电脑用同一账号打开 Studio，选中板卡，按任务时间查「历史任务」和「已归档」。');
        const next=add(area,'button','btn task-proof-next','已有诊断包，直接核对');
        next.type='button';
        const fileStep=add(area,'div','task-proof-file');
        const reveal=()=>{
          fileStep.hidden=false;next.hidden=true;
          next.setAttribute('aria-expanded','true');
        };
        fileStep.hidden=true;
        next.setAttribute('aria-expanded','false');
        if(hasSearch){
          const search='ui-'+stamp+'-';
          const row=add(find,'div','task-origin-row');
          add(row,'code','',search);
          const copy=add(row,'button','btn','复制会话搜索词');
          copy.type='button';
          copy.onclick=async()=>{
            try{await navigator.clipboard.writeText(search);copy.textContent='已复制搜索词'}
            catch{copy.textContent='请手动选中左侧搜索词'}
            if(area.isConnected&&current())reveal();
          };
          add(find,'small','','用任务时间确认会话。找不到？查「已归档」或换用连接过这块板卡的电脑。');
          copy.title='搜索词来自会话创建时间，板卡型号不能确定电脑';
        }else{
          next.textContent='找到会话后，下载并核对诊断包';
        }
        add(fileStep,'p','','在会话中点“开始新任务”旁的下载图标，选择 rdkstudio-run-diagnostics- 开头的 ZIP，无需解压。');
        const hint=add(fileStep,'small','','仅本机核对，不上传、不保存、不写入复制内容。也可选 agent-run-observability.json。');
        const input=add(fileStep,'input','');
        next.onclick=()=>{reveal();input.focus({preventScroll:true});fileStep.scrollIntoView({block:'nearest'})};
        input.type='file';input.accept='.zip,.json';input.setAttribute('aria-label','选择诊断包 ZIP 或运行摘要 JSON');
        const status=add(fileStep,'p','');
        status.setAttribute('role','status');
        let version=0,snapshot=false;
        if(key.originDigest){
          const mode=add(fileStep,'button','btn task-proof-mode','缺少运行摘要？改用界面快照补查');
          mode.type='button';
          const original=hint.textContent,label=mode.textContent;
          mode.onclick=()=>{
            snapshot=!snapshot;
            version++;input.value='';status.textContent='';
            mode.textContent=snapshot?'返回运行摘要核对':label;
            hint.textContent=snapshot?'请选择原 ZIP 或 dock-ui-snapshot.json。快照可能含对话，只在本机比对编号和设备命令状态，不展示正文、不上传。':original;
            input.setAttribute('aria-label',snapshot?'选择诊断包 ZIP 或界面快照 JSON':'选择诊断包 ZIP 或运行摘要 JSON');
            input.focus();
          };
        }
        input.onchange=async()=>{
          const file=input.files?.[0];input.value='';
          if(!file)return;
          const id=++version;
          status.textContent=snapshot?'正在本机核对界面快照…':'正在本机核对任务…';
          let result;
          try{result=await inspectDesktopFile(file,task,snapshot)}
          catch{result='读取失败，请重新选择诊断摘要。'}
          if(current()&&area.isConnected&&id===version)status.textContent=result;
        };
      }
      function renderTaskDiagnosis(target,task,status,current,refresh){
        const fact=task.execution;
        if(!['error','failed','timeout','completed_partial'].includes(fact.outcome))return;
        const panel=add(target,'section','task-diagnosis');
        const path=taskEvidencePath(task,status);
        const lookup=path&&typeof window!=='undefined'&&window.matchMedia?.('(min-width:961px)').matches?desktopLogWindow(task):null;
        const symptom=taskSymptom(task);
        const [label,action]=symptom||taskFailureAdvice(task.category||(fact.outcome==='timeout'?'timeout':'unknown'),task.diagnosticHint);
        const sceneMismatch=symptom&&task.diagnosticSignal==='scene_mismatch';
        const clues=sceneMismatch?null:legacyFailureClues(task);
        if(sceneMismatch){
          path.details.unshift('依据同一任务的桌面端完成校验记录。可确认拒绝完成的原因，尚不能判断具体缺少哪个组件或是否保存失败。');
          if(path.lead){
            path.details.push(path.lead+'报错步骤不一定是根因。');
            path.lead='';
          }
        }
        const modelError=path&&task.failurePath.errorSteps?.find(step=>step.stage==='model');
        const statusSignal=symptom&&!sceneMismatch&&task.diagnosticSignal;
        const headline=clues?.partial?'部分完成的原因':symptom?(clues?.label||label):label==='原因未确定'?label:task.diagnosticHint?'原因未确定 · 错误摘要提及「'+label+'」':'任务记录提示「'+label+'」，仍需核实';
        const heading=add(panel,'strong','',headline);
        if(lookup&&task.supplement){
          const labels={headers_timeout:'等候响应头超时',first_chunk_timeout:'等待首段模型输出超时',
            stream_idle_timeout:'输出过程中等待超时',connect_timeout:'建立连接超时',dns_error:'域名解析出错',
            tls_error:'加密连接异常',connection_reset:'连接被重置',connection_refused:'连接被拒绝',
            gateway_auto_upstream_timeout:'网关报告上游等待超时',admission_timeout:'请求准入超时'};
          const reason=task.supplement.reason;
          const facts=[];
          if(Object.hasOwn(labels,reason))facts.push(labels[reason]);
          if(task.supplement.deviceFailure)facts.push('设备命令有失败记录');
          if(facts.length){
            const note='同任务桌面诊断：'+facts.join('、')+'。先核对当前请求和命令返回，单项报错不一定造成最终失败。';
            add(panel,'p','task-failure-source',note);
            path.details.unshift(note);
          }
        }
        if(statusSignal){
          path.details.unshift('错误码来自本任务的桌面端错误摘要，未经独立网关日志核实。');
        }
        let disclosure;
        const comparison=task.verified?.nextComparable;
        const compare=task.delivery?.source==='desktop'&&comparison&&Number.isSafeInteger(comparison.gapMs);
        if(compare&&path){
          const seconds=Math.floor(comparison.gapMs/1000);
          const gap=seconds<1?'不到 1 秒':seconds<60?'约 '+seconds+' 秒':seconds<3600?'约 '+Math.floor(seconds/60)+' 分钟':'约 '+Math.floor(seconds/3600)+' 小时';
          const outcome=({completed:'完成',completed_partial:'部分完成',error:'失败',failed:'失败',timeout:'超时',cancelled:'取消'})[comparison.outcome];
          if(outcome){
            const basis='同一会话、设备、版本和模型下，24 小时内首个可比较任务在本次结束后'+gap+'启动，结果为'+outcome+'。';
            path.details.push(basis+(comparison.repeated?'再次出现相同的失败提示。':'不能据此认定是同一请求或原问题已解决。'));
            if(clues&&!clues.partial&&!task.delivery.spanCount){
              if(comparison.repeated)clues.comparison='后续任务再次出现相同提示，不能据此认定原因相同。请对比两次中断的位置。';
              else if(comparison.outcome==='completed')clues.comparison='同设备在结束后'+gap+'启动的另一任务已完成，不能据此认定原任务已恢复。';
            }
          }
        }
        if(clues){
          const title=lookup&&({retry:'先查重试前的错误',device_return:'先核对设备命令返回',partial_tools:'先补齐调用记录',
            completion:'核对最终回复',before_text:'核对首次文字前的中止'})[task.review?.step];
          if(title)heading.textContent=headline+' · '+title;
          if(lookup&&task.review){
            // Give a decision rule, not a diagnosis inferred from missing events.
            const check={device_return:'找到退出码后，先看命令是否成功。若只有发起记录，无法判断设备执行结果。',
              partial_tools:'先查缺少的命令记录。未确认设备是否执行前，请勿重复下发。',
              retry:'先看第一轮的首条报错，再对比每轮提示是否相同。',
              before_text:'先查是否收到取消请求。若没有，再查超时和断连。',
              completion:'若最终文字已发出，查界面显示。若没有发出，查回复的组装与过滤。'};
            if(Object.hasOwn(check,task.review.step)){
              path.details.unshift(clues.next);
              clues.next=lookup.interval?lookup.interval+' '+check[task.review.step]:check[task.review.step];
            }
          }
          add(panel,'p','',clues.summary);
          add(panel,'p','',clues.next+(clues.partial?'':' 任务根因仍需核实。'));
          path.details.push(...clues.detail);
          if(!clues.partial)path.details.push(action);
        }else add(panel,'p','',action);
        if(path){
          if(statusSignal&&modelError)add(panel,'p','task-failure-source','模型请求报错 '+modelError.count+' 次 · 首条耗时 '+modelError.durationMs+' 毫秒');
          else if(path.lead)add(panel,'p','',path.lead+'报错步骤不一定是根因。');
          else if(path.signal)add(panel,'p','',path.signal);
          if(lookup&&task.fileCheck)renderDesktopFileCheck(panel,task,current);
          const evidence=add(panel,'details','task-evidence-path');
          disclosure=evidence;
          add(evidence,'summary','',path.coverage+(lookup?' · 查看核对时段与证据':' · 查看证据'));
          if(lookup){
            const box=add(evidence,'div','task-lookup');
            add(box,'strong','',lookup.label);
            if(lookup.local)add(box,'span','task-local-clock',lookup.local);
            add(box,'code','',lookup.range);
            if(lookup.timeline)add(box,'p','task-milestones','任务记录 · '+lookup.timeline);
            if(lookup.context)add(box,'p','task-prior',lookup.context);
            if(lookup.proof)add(box,'p','',lookup.proof+'。');
            add(box,'small','',lookup.hint+'请用同一任务编号核对桌面日志，时间相近不代表相关。');
          }

          if(path.lead)add(evidence,'p','',path.signal);
          path.details.forEach(detail=>add(evidence,'p','',detail));
          add(evidence,'p','',path.note+path.sources);
          const steps=add(evidence,'ol','');
          path.rows.forEach(([name,value])=>{
            const item=add(steps,'li','');
            add(item,'strong','',name);
            add(item,'span','',value);
          });
        }
        const later=task.followup;
        const result=({completed:'成功',completed_partial:'部分完成',error:'失败',failed:'失败',timeout:'超时',cancelled:'已取消'})[later?.outcome];
        const check=later&&result?'同会话 24 小时内最近任务'+result+'，不能据此认定原问题已解决。':
          task.delivery?.source==='desktop'?'未查到 24 小时内的同会话后续任务。':'尚未核实后续执行结果。';
        const laterTime=later&&result?'后续任务开始于 '+when(later.startedAt)+'。':'';
        if(disclosure&&laterTime)add(disclosure,'p','',laterTime);
        if(clues?.comparison&&path){
          add(panel,'p','',clues.comparison);
          add(disclosure,'p','',check);
        }else add(panel,'p','',check+(disclosure?'':laterTime));
        add(panel,'p','','复测前请排除重复执行风险。');
        const actions=add(panel,'div','alert-log-actions');
        const copy=add(actions,'button','btn','复制排障摘要');copy.type='button';
        copy.onclick=async()=>{
          if(!current())return;
          const summary=[task.runRef,traceEnvironmentName(task.environment),when(fact.startedAt),status,
            headline,...(lookup?[lookup.label,lookup.range,...(lookup.context?[lookup.context]:[]),...(lookup.proof?[lookup.proof]:[]),lookup.hint,'须核对同一任务，时段仅用于查找']:[]),...(clues?[clues.summary,clues.next,clues.partial?'':'任务根因仍需核实。',clues.comparison].filter(Boolean):[]),...(path?[path.coverage,path.title,path.note,path.sources,path.signal,path.lead,...path.details,...path.rows.map(row=>row.join(' '))].filter(Boolean):[]),'重试 '+fact.retryCount+' 次','执行片段 '+task.delivery.spanCount+' 个',
            '应用日志 '+task.rows.length+(task.truncated?' 条（已截断）':' 条'),'平台事件 '+task.events.length+' 条',check+laterTime,...(clues?[]:[action])].join(' · ');
          const ok=await copyEvidenceText(summary);
          if(current())toast(ok?'已复制排障摘要':'复制失败，请手动选择内容',ok);
        };
        if(task.delivery?.source==='desktop'&&!task.delivery.waitMs){
          const reload=add(actions,'button','btn','复查后续结果');reload.type='button';
          reload.onclick=()=>{if(current()&&!reload.disabled){reload.disabled=true;refresh(0)}};
        }
      }
      function renderDesktopHistory(target,task,scope,current){
        const box=add(target,'details','task-history');
        add(box,'summary','','查看该账号的桌面上报覆盖');
        const body=add(box,'div');body.setAttribute('aria-live','polite');
        let loaded=false;
        async function load(){
          if(loaded||!current())return;
          loaded=true;body.textContent='正在核对入库记录、执行片段和日志回执…';
          try{
            const path='/api/ops/observability/runs/'+encodeURIComponent(scope.taskReturn.run.locator)+'?view=task-logs&history=desktop';
            const data=(await request(path,{headers:contextRequestHeaders()})).taskLogs;
            if(!current())return;
            if(data?.runRef!==task.runRef||data.environment!==task.environment||!Array.isArray(data.history)||!data.history.length)throw new Error('history_unavailable');
            body.replaceChildren();
            add(body,'span','','同账号、同环境，按入库时间统计近 35 天内启动且可核实的桌面任务。未上报的任务无法计入。');
            for(const row of data.history){
              const line=add(body,'p','coverage-row');
              add(line,'strong','',row.days===1?'近 24 小时':'近 '+row.days+' 天');
              for(const text of ['入库 '+row.total+' 条','有执行片段 '+row.traced+' 条','迟报 '+row.delayed+' 条','失败 '+row.failed+' 条'])add(line,'span','',text);
            }
            const last=data.history[data.history.length-1];
            add(body,'p','',last.firstSeen?'从该账号首条可核实回执对应的任务（'+when(last.firstSeen)+'）起，已核对 '+last.receipts+' 条，等待中 '+last.pending+' 条，超过两分钟仍缺 '+last.missing+' 条。':
              '当前范围内未找到可核实的桌面回执，暂无法判断回执覆盖率。');
            add(body,'span','','结束至少两分钟后入库记为迟报。回执仅证明服务端收到任务，受日志保留期限制。');
          }catch(error){
            if(!current())return;
            if([401,403,404].includes(error.status)){
              cancelTaskLogTimer();target.replaceChildren();add(target,'p','','当前任务不可访问，请回到列表重新打开。');return;
            }
            loaded=false;body.textContent='暂时无法核对覆盖情况。';
            const retry=add(body,'button','btn','重新核对');retry.type='button';retry.onclick=load;
          }
        }
        box.ontoggle=()=>{if(box.open)load()};
      }
      function renderTaskLogRecords(target,task,scope,attempt,current,refresh){
        if(!task||task.runRef!==scope.runRef||task.environment!==scope.environment||
           !Array.isArray(task.rows)||!Array.isArray(task.events))throw new Error('invalid_task_logs');
        target.replaceChildren();
        const fact=task.execution,delivery=task.delivery||{};
        const desktop=delivery.source==='desktop',archived=Date.parse(delivery.archivedAt||'');
        const delayed=desktop&&delivery.delayMs>=120000;
        const delaySeconds=Math.floor(delivery.delayMs/1000);
        const delayText=delaySeconds>=3600?Math.floor(delaySeconds/3600)+' 小时 '+Math.floor(delaySeconds%3600/60)+' 分钟':Math.floor(delaySeconds/60)+' 分钟';
        if(fact&&fact.source==='run_fact'){
          const status=({completed:'成功',completed_partial:'部分完成',cancelled:'已取消',error:'失败',failed:'失败',timeout:'超时'})[fact.outcome]||fact.outcome||'未知';
          add(target,'p','signal-log-result','任务执行记录 · '+status+' · 耗时 '+fact.elapsedMs+' 毫秒 · 工具调用 '+fact.toolCallCount+' 次 · 重试 '+fact.retryCount+' 次');
          if(desktop&&Number.isFinite(archived)){
            const detail=add(target,'div','signal-log-context','桌面端已上报 · '+when(archived)+
              (delayed?'（任务结束后 '+delayText+' 入库）':'')+
              (delivery.hasReceipt?' · 已核对日志回执':' · 依据：服务端任务记录')+
              (delivery.spanCount?' · '+delivery.spanCount+' 个执行片段':' · 未收到执行片段'));
            detail.classList.add('task-log-archive');
          }
          if(desktop&&task.checkpoint?.source==='scoped_run'&&typeof window!=='undefined'&&window.matchMedia?.('(min-width:961px)').matches){
            const checkpoint=task.checkpoint;
            const path=task.failurePath||{};
            const factLines=[];
            if(path.firstEventMs)factLines.push([path.firstEventMs,'首次响应']);
            if(path.firstTextMs)factLines.push([path.firstTextMs,'首次文字输出']);
            if(checkpoint.tool)factLines.push([checkpoint.tool.offsetMs,'最近一次工具报错（共 '+checkpoint.tool.count+' 次）']);
            const proof=add(target,'section','task-checkpoint');
            const label=({span_error:'已定位报错步骤',tool_event:'已匹配工具错误',text_seen:'已产生文字',response_seen:'已收到响应',termination_only:'仅能确认任务结束'})[checkpoint.stage];
            add(proof,'strong','',delivery.spanCount?'有原始链路片段 · '+label:'无原始链路 · '+label);
            const line=add(proof,'div','');
            for(const [ms,name] of factLines.sort((a,b)=>a[0]-b[0]))add(line,'span','',name+' +'+ms+' ms');
            add(line,'span','',status+(Number.isFinite(fact.elapsedMs)?' +'+fact.elapsedMs+' ms':''));
            add(proof,'small','','依据任务记录'+(checkpoint.tool?'、同任务工具事件':'')+(task.verified?.failureReceipt?'和失败回执':'')+'。时间相对任务启动，不能单凭先后判断原因。');
          }
          renderTaskDiagnosis(target,task,status,current,refresh);
          if(desktop)renderDesktopHistory(target,task,scope,current);
        }
        const events=add(target,'section','task-log-events');
        add(events,'strong','','按任务编号关联的平台事件 · '+task.events.length+(task.events.length===100?'（最多展示 100 条）':''));
        if(!task.events.length)add(events,'p','',task.operations==='unavailable'?
          '平台事件暂时无法读取，请稍后刷新。':'没有带此任务编号的平台事件。');
        task.events.forEach(item=>{
          add(events,'p','',[item.occurredAt?when(item.occurredAt):'时间未知',item.kind,item.outcome,item.summary].filter(Boolean).join(' · '));
        });
        const logs=add(target,'div','task-log-matches');
        renderSignalLogRows(logs,task.rows,'本任务的应用日志 · '+(task.truncated?'最近 200 条':task.rows.length+' 条'));
        target.insertBefore(logs,events);
        const partial=delivery.source==='web-cloud'&&delivery.hasStart!==delivery.hasEnd;
        const next=[3,6,12,20,30,30,20][attempt];
        const wait=delivery.waitMs>0&&next?Math.min(next,Math.ceil(delivery.waitMs/1000)):0;
        if(!task.rows.length||partial||wait){
          const earliest=Date.parse(task.oldestReceivedAt||'');
          const older=!wait&&Number.isFinite(earliest)&&Math.max(scope.to,archived||0)<earliest;
          if(wait&&!task.rows.length)logs.querySelector('.signal-log-result').textContent='本任务的应用日志 · 等待同步';
          const panel=logs.querySelector('.signals-empty')||add(logs,'div');
          panel.replaceChildren();panel.classList.add('task-log-status');
          const message=add(panel,'span');message.setAttribute('role','status');
          const missing=partial?(delivery.hasStart?'已收到开始日志，尚缺结束日志。':'已收到结束日志，尚缺开始日志。'):
            task.rows.length?'已收到部分日志。':'';
          message.textContent=wait?missing+(desktop?'正在等待桌面回执。':'日志正在同步。')+wait+' 秒后自动复查。':
            older?'未找到可核实的应用日志。该时段早于最早入库的日志（'+when(earliest)+'）。请返回原任务查看执行记录。':
            (missing||'未找到可核实的应用日志。')+(desktop?'可先查看任务执行记录。':'日志可能延迟或缺少关联编号。')+
              '同一时段的其他日志仅供参考。';
          if(!older){
            const retry=add(panel,'button','btn','立即复查');retry.type='button';
            retry.onclick=()=>{if(current()&&!retry.disabled){retry.disabled=true;refresh(0)}};
            if(wait){
              const stop=add(panel,'button','btn','停止自动复查');stop.type='button';
              stop.onclick=()=>{
                if(!current())return;
                cancelTaskLogTimer();stop.remove();message.textContent=missing+'已停止自动复查，可随时手动刷新。';retry.focus();
              };
              taskLogTimer=setTimeout(()=>{if(current())refresh(attempt+1)},wait*1000);
            }
          }
          if(!wait&&task.retentionDays)message.textContent+=' 日志保留 '+task.retentionDays+' 天。';
        }
      }
      async function loadTaskLogRecords(scope,target,notice,identity,attempt=0,refreshing=false){
        cancelTaskLogTimer();
        const revision=++signalLogRevision;
        signalLogRead=null;signalLogResultKey=null;
        const current=()=>revision===signalLogRevision&&scope===signalLogScope&&scope.linked&&
          identity===signalLogIdentity()&&target.isConnected&&state.view==='signals'&&state.viewChild==='logs';
        if(!refreshing)target.replaceChildren();
        else target.querySelectorAll('.task-log-status button').forEach(button=>button.disabled=true);
        target.setAttribute('aria-busy','true');
        metricQueryFeedback(notice,refreshing?'正在复查，保留上次结果…':'正在核对任务编号与链路…');
        try{
          const path='/api/ops/observability/runs/'+encodeURIComponent(scope.taskReturn.run.locator)+'?view=task-logs';
          const data=await request(path,{headers:contextRequestHeaders()});
          if(!current())return;
          const hadRows=target.querySelectorAll('.task-log-matches tbody tr').length;
          const restore=target.contains(document.activeElement);
          renderTaskLogRecords(target,data.taskLogs,scope,attempt,current,
            next=>loadTaskLogRecords(scope,target,notice,identity,next,true));
          const title=$('signalLogAlertContext')?.querySelector?.('strong');
          if(title)title.textContent='本任务日志 · '+data.taskLogs.rows.length+' 条关联记录 · '+scope.runRef+' · '+traceEnvironmentName(scope.environment);
          const added=data.taskLogs.rows.length-hadRows;
          metricQueryFeedback(notice,refreshing&&added>0?'已收到 '+added+' 条新日志。':'');
          if(restore)(target.querySelector('.task-log-status button')||$('signalLogAlertContext')?.querySelector('button'))?.focus({preventScroll:true});
        }catch(error){
          if(!current())return;
          const denied=[401,403,404].includes(error.status);
          if(!refreshing||denied||error.message==='invalid_task_logs')target.replaceChildren();
          else{
            const pending=target.querySelector('.task-log-status');
            if(pending)pending.textContent='上次读取的结果 · 自动复查已停止。';
          }
          metricQueryFeedback(notice,denied?'当前任务不可访问或链接已过期，请回到列表重新打开。':
            '任务日志读取失败。可重试或查看同一时段。',denied?undefined:()=>runSignalsLogQuery());
        }finally{if(current())target.removeAttribute('aria-busy')}
      }
      async function runSignalsLogQuery(){
        const target=$('signalsLogTable'),chart=$('signalsLogTrend');
        if(!target||!chart||!signalQueryAvailable()||state.view!=='signals'||state.viewChild!=='logs')return;
        const identity=signalLogIdentity(),notice=$('signalLogNotice');
        if(signalLogScope?.runRef&&signalLogScope.identity!==identity)resetSignalLogDrilldown();
        if(alertLogNavigation&&alertLogNavigation.identity!==identity)clearAlertLogNavigation();
        renderAlertLogContext();
        if(signalLogScope&&signalLogScope.identity!==identity)resetSignalLogDrilldown();
        if(signalLogTrend&&signalLogTrend.identity!==identity){signalLogPeak=null;signalLogTrend=null}
        const service=$('signalLogService').value,owner=$('signalLogOwner').value;
        const severity=Number($('signalLogSeverity').value||9),minutes=Number($('signalLogMinutes').value)||240;
        const scope=signalLogScope,peak=signalLogPeak;
        cancelTaskLogTimer();
        if(scope?.linked&&scope.taskReturn)return loadTaskLogRecords(scope,target,notice,identity);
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
          const disclosure=chart.parentElement;
          if(disclosure?.classList.contains('log-trend-disclosure')){
            const heading=disclosure.querySelector('summary');
            if(heading)heading.textContent=peak?'已筛选错误峰值 · 展开恢复完整时段':'查看错误趋势与峰值';
            if(peak)disclosure.open=true;
          }
          if(focusWasInChart)chart.querySelector('.signal-log-bar[aria-pressed="true"],.signal-log-peak-control')?.focus({preventScroll:true});
          const window=metricResponseWindow(data.window)||(range&&{fromMs:range.from,toMs:range.to});
          const time=window?when(window.fromMs)+' → '+when(window.toMs):(metricTimeLabels[minutes]||minutes+' 分钟');
          const count=data.logs.length===200?'展示最近 200 条':'返回 '+data.logs.length+' 条日志';
          renderSignalLogRows(target,data.logs,count+' · '+time);
          if(scope?.runRef){
            const result=add(target,'p','obs-reading',data.logs.length?'当前结果与任务时间重叠。核对应用和请求标识，再判断是否相关。':'这个时段没有匹配日志。核对应用、日志级别和接入状态，不能据此判断故障已经恢复。');
            result.setAttribute('role','status');
          }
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
