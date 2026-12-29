/** Account-scoped session timelines from the same low-sensitivity run store as Agent Trace. */
export const OPS_OBSERVABILITY_SCRIPT_NATIVE_SESSIONS = `
      const nativeSessionTrace={sessions:[],page:null,key:'',expanded:new Set(),failedOnly:new Set(),renderState:null,environment:'production',loading:false,error:'',query:'',unassignedRunCount:0,requestToken:0,controller:null,overviewRef:null,backgroundLoading:false};
      let nativeTraceIdentity=null;
      function nativeSessionKey(){return JSON.stringify([Number(state.overviewHours)||24,nativeSessionTrace.environment,traceDetailIdentityKey()])}
      function nativeSessionRuns(session){return traceList(session&&session.runs)}
      function mergeNativeSessions(previous,incoming){const groups=new Map();traceList(previous).concat(traceList(incoming)).forEach(session=>{const ref=traceText(session&&session.sessionRef,'',100);if(!ref)return;let group=groups.get(ref);if(!group){group={sessionRef:ref,runs:[],seen:new Set()};groups.set(ref,group)}nativeSessionRuns(session).forEach(run=>{const runRef=traceText(run&&run.runRef,'',100);if(!runRef||group.seen.has(runRef)||traceText(run.sessionRef,'',100)!==ref)return;group.seen.add(runRef);group.runs.push(run)})});return Array.from(groups.values()).map(group=>{const runs=group.runs.sort((a,b)=>String(a.startedAt||'').localeCompare(String(b.startedAt||'')));const times=runs.map(run=>traceText(run.startedAt,'',40)).filter(Boolean).sort();return {sessionRef:group.sessionRef,runs,startedAt:times[0]||null,lastRunAt:times[times.length-1]||null,runCount:runs.length,spanCount:runs.reduce((total,run)=>total+(Number(traceCoverage(run).spanCount)||0),0),completeRunCount:runs.filter(run=>traceCoverage(run).state==='complete').length,errorCount:runs.filter(run=>traceRunFailed(run.outcome)).length}}).sort((a,b)=>String(b.lastRunAt||'').localeCompare(String(a.lastRunAt||'')))}
      function nativeSessionError(error){return ({not_authorized:'当前账号无权读取会话链路。',authentication_required:'登录状态已失效，请重新登录。',invalid_trace_cursor:'会话分页凭据已过期，请重新加载。',trace_environment_mismatch:'会话环境不匹配，本次数据已拒绝合并。',session_observability_unavailable:'会话链路存储暂不可用，请稍后重试。',telemetry_audit_unavailable:'审计服务暂不可用，本次读取已停止。'})[traceText(error&&error.message,'',100)]||'会话链路读取失败，请稍后重试。'}
      function ensureNativeSessionTraces(force=false){const ui=nativeSessionTrace;const key=nativeSessionKey();if(force||ui.key!==key||(!ui.loading&&ui.overviewRef!==state.overview)){ui.overviewRef=state.overview;loadNativeSessionTraces(true,{background:!force&&ui.key===key})}}
      async function loadNativeSessionTraces(reset,options){const ui=nativeSessionTrace;const key=nativeSessionKey();const scopeChanged=ui.key!==key;const contextChanged=Boolean(ui.key)&&scopeChanged;ui.overviewRef=state.overview;if(ui.loading&&!reset)return;const cursor=reset?'':traceText(ui.page&&ui.page.nextCursor,'',4096);if(!reset&&!cursor)return;const token=++ui.requestToken;if(ui.controller)ui.controller.abort();const controller=new AbortController();ui.controller=controller;if(scopeChanged){ui.expanded.clear();ui.failedOnly.clear()}ui.key=key;ui.backgroundLoading=Boolean(options&&options.background&&ui.sessions.length);ui.loading=true;ui.error='';if(scopeChanged){ui.sessions=[];ui.page=null;ui.unassignedRunCount=0;if(contextChanged)resetTraceDetailForPage()}renderNativeSessionTraces();
        try{const path='/api/ops/observability/sessions?hours='+encodeURIComponent(String(Number(state.overviewHours)||24))+'&environment='+encodeURIComponent(ui.environment)+'&limit=40'+(cursor?'&cursor='+encodeURIComponent(cursor):'');const data=await request(path,{signal:controller.signal,headers:contextRequestHeaders()});if(token!==ui.requestToken||key!==nativeSessionKey())return;if(!data||data.ok!==true||!data.page||data.page.environment!==ui.environment)throw new Error('trace_environment_mismatch');ui.sessions=mergeNativeSessions(reset?[]:ui.sessions,data.sessions);ui.page=data.page;ui.unassignedRunCount=(reset?0:ui.unassignedRunCount)+Math.max(0,Number(data.unassignedRunCount)||0);ui.error=''}
        catch(error){if(error&&error.name==='AbortError')return;if(token===ui.requestToken&&key===nativeSessionKey()){ui.error=nativeSessionError(error);if(['not_authorized','authentication_required'].includes(error&&error.message)){ui.sessions=[];ui.page=null;ui.expanded.clear();ui.failedOnly.clear();resetTraceDetailForPage()}}}finally{if(token===ui.requestToken){ui.loading=false;ui.controller=null;if(state.view==='traces'&&state.viewChild==='session')renderNativeSessionTraces()}}
      }
      function renderNativeSessionRow(root,session){
        const card=add(root,'details','trace-fragment');
        card.dataset.sessionRef=session.sessionRef;
        card.dataset.traceListDisclosureKey='session:'+session.sessionRef;
        card.open=nativeSessionTrace.expanded.has(session.sessionRef);
        const key=nativeSessionTrace.key;
        card.addEventListener('toggle',()=>{
          if(card.isConnected===false||key!==nativeSessionTrace.key)return;
          if(card.open)nativeSessionTrace.expanded.add(session.sessionRef);
          else nativeSessionTrace.expanded.delete(session.sessionRef);
        });
        const summary=add(card,'summary','trace-fragment-head');
        summary.dataset.traceFocusKey='session-list:session:'+session.sessionRef;
        const identity=add(summary,'div');
        add(identity,'strong','',session.sessionRef);
        add(identity,'span','',when(session.startedAt)+' → '+when(session.lastRunAt));
        add(summary,'span',session.errorCount?'session-error-count':'',fmt(session.runCount)+' 次运行 · '+fmt(session.spanCount)+' spans · '+fmt(session.errorCount)+' 次失败');
        const filter=nativeSessionTrace.failedOnly;
        const successes=[];
        if(session.errorCount>0&&session.errorCount<session.runCount){
          const label=add(card,'label','session-failures');
          const toggle=add(label,'input');
          toggle.type='checkbox';toggle.checked=filter.has(session.sessionRef);
          toggle.dataset.traceFocusKey='session-list:failed:'+session.sessionRef;
          add(label,'span','','只看失败任务（'+fmt(session.errorCount)+'）');
          toggle.addEventListener('change',()=>{
            if(card.isConnected===false||key!==nativeSessionTrace.key)return;
            if(toggle.checked)filter.add(session.sessionRef);else filter.delete(session.sessionRef);
            successes.forEach(row=>{row.hidden=toggle.checked});
          });
        }else filter.delete(session.sessionRef);
        const list=add(card,'div','trace-evidence-list');
        nativeSessionRuns(session).forEach(run=>{
          const row=add(list,'article','trace-evidence-item');
          if(traceRunFailed(run.outcome))row.dataset.failed='true';
          else{successes.push(row);row.hidden=filter.has(session.sessionRef)}
          const head=add(row,'div');
          add(head,'strong','',traceText(run.runRef,'Agent Run',100));
          add(head,'span','',when(run.startedAt));
          const coverage=traceCoverage(run);
          const duration=Number.isFinite(run.elapsedMs)&&run.elapsedMs>=0?traceDuration(run.elapsedMs):null;
          add(row,'p','',[run.model||'未知模型',traceOutcomeName(run.outcome),duration,traceCoverageName(coverage.state)].filter(Boolean).join(' · '));
          const tokens=traceRunTokens(run),tools=traceList(run.toolSequence).slice(0,3);
          add(row,'small','',[tokens==='—'?'Token 未上报':tokens+' tokens',fmt(coverage.spanCount)+' spans',tools.join(' → ')].filter(Boolean).join(' · '));
          const locatable=Boolean(traceText(run.locator,'',4096)),ref=traceText(run.runRef,'',100);
          const open=add(row,'button','btn',locatable?'查看 Run':'缺少 Run 定位信息');open.type='button';
          open.dataset.traceReturnRun=ref;open.dataset.traceFocusKey='session-list:run:'+ref;
          open.disabled=!locatable;
          if(locatable)open.addEventListener('click',()=>openRunObservability(run));
        });
      }
      function renderNativeSessionResults(root,count){const ui=nativeSessionTrace;const query=ui.query.trim().toLowerCase();const sessions=ui.sessions.filter(session=>!query||[session.sessionRef,...nativeSessionRuns(session).map(traceSearchText)].join(' ').toLowerCase().includes(query));root.replaceChildren();count.textContent='显示 '+fmt(sessions.length)+' / '+fmt(ui.sessions.length)+' 个已加载会话';if(!sessions.length){if(ui.error)return;const empty=make('div','trace-empty');add(empty,'strong','',ui.loading?'正在读取会话链路…':(ui.sessions.length?'没有匹配的会话':'当前窗口暂无已关联会话'));add(empty,'span','',ui.sessions.length?'可搜索会话引用、Run、模型或工具。':'仅对实际带有会话引用的运行按会话聚合；未关联会话的运行可在运行证据链查看。');root.appendChild(empty);return}sessions.forEach(session=>renderNativeSessionRow(root,session))}
      function renderNativeSessionTraces(){const root=$('nativeSessionTraceContent');if(!root)return;const ui=nativeSessionTrace;const renderState=[ui.sessions,ui.page,ui.key,ui.environment,ui.loading,ui.backgroundLoading,ui.error,ui.query,ui.unassignedRunCount,Number(state.overviewHours)||24,state.traceDetailLocator,state.traceDetailRunRef,state.traceDetailOverview,state.traceDetailStatus,state.traceDetailData,state.traceDetailError];const sharedDetail=$('nativeTraceDetail');if(ui.renderState&&sharedDetail&&sharedDetail.parentElement===root&&renderState.every((value,index)=>value===ui.renderState[index]))return;captureTracePageInteraction();ui.renderState=renderState;root.setAttribute('aria-busy',String(ui.loading));root.replaceChildren();renderTraceListHeader(root,'session');
        if(ui.unassignedRunCount)add(root,'div','trace-list-note',fmt(ui.unassignedRunCount)+' 次已加载运行未关联会话');
        const explorer=make('section','panel trace-explorer');const toolbar=make('div','trace-toolbar');const environmentLabel=make('label','trace-environment');add(environmentLabel,'span','','运行环境');const select=make('select');select.setAttribute('aria-label','筛选会话运行环境');select.dataset.traceFocusKey='session-list:environment';[['production','生产'],['staging','预发'],['development','开发'],['test','测试']].forEach(option=>{const node=add(select,'option','',option[1]);node.value=option[0]});select.value=ui.environment;select.addEventListener('change',event=>{ui.environment=event.target.value;loadNativeSessionTraces(true)});environmentLabel.appendChild(select);toolbar.appendChild(environmentLabel);const searchLabel=make('label','trace-search');add(searchLabel,'span','','搜索会话');const search=make('input','search');search.type='search';search.placeholder='搜索会话引用、Run、模型或工具';search.value=ui.query;search.autocomplete='off';search.setAttribute('aria-controls','nativeSessionTraceResults');search.dataset.traceFocusKey='session-list:search';searchLabel.appendChild(search);toolbar.appendChild(searchLabel);const refresh=add(toolbar,'button','btn','刷新会话');refresh.type='button';refresh.dataset.traceFocusKey='session-list:refresh';refresh.setAttribute('aria-disabled',String(ui.loading));refresh.addEventListener('click',()=>{if(!ui.loading)loadNativeSessionTraces(true)});const count=add(toolbar,'span','trace-count','');count.setAttribute('role','status');count.setAttribute('aria-live','off');explorer.appendChild(toolbar);if(ui.error){const notice=add(explorer,'div','trace-list-failure');notice.setAttribute('role','alert');add(notice,'span','',ui.error+(ui.sessions.length?' 当前显示上次读取的会话样本。':''));const retry=add(notice,'button','btn','重新加载');retry.type='button';retry.dataset.traceFocusKey='session-list:refresh';retry.addEventListener('click',()=>loadNativeSessionTraces(true))}const results=make('div','trace-results');results.id='nativeSessionTraceResults';explorer.appendChild(results);renderNativeSessionResults(results,count);search.addEventListener('input',event=>{count.setAttribute('aria-live','polite');ui.query=event.target.value;renderNativeSessionResults(results,count)});
        if(!ui.error){const pager=make('div','trace-pagination');pager.setAttribute('role','status');pager.setAttribute('aria-live',ui.backgroundLoading?'off':'polite');if(ui.loading){add(pager,'span','shell-spinner','');add(pager,'strong','',ui.backgroundLoading?'后台更新会话样本，当前列表仍可使用。':'正在读取'+traceEnvironmentName(ui.environment)+'会话…')}else if(ui.page&&ui.page.nextCursor){const more=add(pager,'button','btn','加载更多运行并合并会话');more.type='button';more.addEventListener('click',()=>loadNativeSessionTraces(false))}else add(pager,'span','',traceEnvironmentName(ui.environment)+'环境当前窗口已全部加载');explorer.appendChild(pager)}root.appendChild(explorer);renderTraceSharedDetail(root);queueTraceInteractionRestore()
      }
      // Session requests and render state are private to the session module.
      const nativeSessionTraceLifecycle=createSessionTraceLifecycle({
        state:nativeSessionTrace,isActive(){return state.view==='traces'&&state.viewChild==='session'},refreshView:renderNativeTraces,
        clearView(){nativeSessionTrace.failedOnly.clear();const root=$('nativeSessionTraceContent');if(root)root.replaceChildren()}
      });
      const nativeTraceWorkspace=createTraceWorkspaceLifecycle({runs:nativeRunTraceLifecycle,sessions:nativeSessionTraceLifecycle});
      function resetNativeTraceIdentity(){nativeTraceWorkspace.scopeChanged({reason:'identity'})}
      const nativeTraceBaseAuth=applyAuthMode;applyAuthMode=function(me){const identity=JSON.stringify([me&&me.user&&me.user.id,Boolean(me&&me.admin),typeof obsActiveTenant==='function'?obsActiveTenant():'']);if(nativeTraceIdentity!==null&&identity!==nativeTraceIdentity)resetNativeTraceIdentity();nativeTraceIdentity=identity;return nativeTraceBaseAuth(me)};
      const nativeTraceBaseLogout=obsLogout;obsLogout=async function(){nativeTraceWorkspace.dispose();return nativeTraceBaseLogout()};
`;
