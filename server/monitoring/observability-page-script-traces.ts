import { GUIDE_TERMS } from './observability-page-guide-content.js';
import { OPS_OBSERVABILITY_SCRIPT_TRACE_LIFECYCLE } from './observability-page-trace-lifecycle.js';
import { OPS_OBSERVABILITY_SCRIPT_TRACE_PAGINATION } from './observability-page-script-trace-pagination.js';

import { OPS_OBSERVABILITY_TRACE_ALERT_DRILLDOWN } from './observability-page-trace-alert-drilldown.js';
import { OPS_OBSERVABILITY_SCRIPT_TRACE_DETAIL } from './observability-page-script-trace-detail.js';
import { OPS_OBSERVABILITY_SCRIPT_NATIVE_SESSIONS } from './observability-page-script-native-sessions.js';

/** Native Agent run tracing. It is available even when an external trace backend is absent. */
export const OPS_OBSERVABILITY_SCRIPT_TRACES =
  OPS_OBSERVABILITY_SCRIPT_TRACE_LIFECYCLE + OPS_OBSERVABILITY_TRACE_ALERT_DRILLDOWN + `
      state.traceQuery=state.traceQuery||'';state.traceRunId=state.traceRunId||'';state.traceOutcome=state.traceOutcome||'all';state.traceSearchLoaded=state.traceSearchLoaded||'';
      state.traceDetailLocator=state.traceDetailLocator||null;state.traceDetailRunRef=state.traceDetailRunRef||null;state.traceDetailOverview=state.traceDetailOverview||null;state.traceDetailStatus=state.traceDetailStatus||'idle';state.traceDetailData=state.traceDetailData||null;state.traceDetailError=state.traceDetailError||null;state.traceDetailRequestToken=Number(state.traceDetailRequestToken)||0;state.traceDetailController=state.traceDetailController||null;
      const traceDetailInteraction={identity:'',scope:'',node:null,body:null,bodyKey:null,status:null,announcement:'',disclosures:new Map(),scroll:new Map(),focus:null,pageScroll:null,focusOnOpen:false,restorePending:false,waterfall:{only:false,selected:''}};
      const tracePageInteraction={identity:'',focus:null,disclosures:new Map(),ticket:0};
      function traceDetailIdentityKey(){return JSON.stringify([nativeTraceIdentity,typeof obsActiveTenant==='function'?obsActiveTenant():''])}
      function traceDetailScopeKey(){return state.traceDetailLocator?JSON.stringify([traceDetailIdentityKey(),state.traceDetailLocator]):''}
      function traceInteractionNodes(root,selector){return root&&root.querySelectorAll?Array.from(root.querySelectorAll(selector)):[]}
      function traceInteractionKey(node,name){return node&&node.dataset&&node.dataset[name]||''}
      function traceNodeInside(root,node){for(let current=node;current;current=current.parentElement)if(current===root)return true;return false}
      function traceFocusDescriptor(node,root){if(!node)return null;const key=traceInteractionKey(node,'traceFocusKey');if(key)return {key};const parent=node.parentElement;if(String(node.tagName).toLowerCase()==='summary'&&traceInteractionKey(parent,'traceDisclosureKey'))return {disclosure:parent.dataset.traceDisclosureKey};if(node===root)return {root:true};return null}
      function traceDetailFocusable(root){return traceInteractionNodes(root,'a[href],button,input,select,textarea,summary,[tabindex]').filter(node=>{if(node.disabled||node.getAttribute('aria-disabled')==='true'||node.getAttribute('tabindex')!==null&&Number(node.getAttribute('tabindex'))<0||String(node.type).toLowerCase()==='hidden')return false;for(let current=node;current&&current!==root;current=current.parentElement){if(current.hidden||current.getAttribute('aria-hidden')==='true')return false;const style=typeof getComputedStyle==='function'?getComputedStyle(current):current.style;if(style&&(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'))return false;if(String(current.tagName).toLowerCase()==='details'&&!current.open){const summary=Array.from(current.children).find(child=>String(child.tagName).toLowerCase()==='summary');if(!summary||!traceNodeInside(summary,node))return false}}if(String(node.tagName).toLowerCase()==='summary'){const parent=node.parentElement;if(!parent||String(parent.tagName).toLowerCase()!=='details'||Array.from(parent.children).find(child=>String(child.tagName).toLowerCase()==='summary')!==node)return false}return !node.getClientRects||node.getClientRects().length>0})}
      function bindTraceDetailKeyboard(root){if(root.dataset.traceKeyboardBound)return;root.dataset.traceKeyboardBound='true';root.addEventListener('keydown',event=>{if(event.key!=='Tab'||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||state.view!=='traces'||root!==traceDetailInteraction.node||!traceNodeInside(root,document.activeElement))return;const nodes=traceDetailFocusable(root);const active=document.activeElement;let target=null;if(!nodes.length)target=root;else if(active===root||!nodes.includes(active))target=event.shiftKey?nodes[nodes.length-1]:nodes[0];else if(event.shiftKey&&active===nodes[0])target=nodes[nodes.length-1];else if(!event.shiftKey&&active===nodes[nodes.length-1])target=nodes[0];if(target){event.preventDefault();target.focus()}})}
      function clearTraceDetailInteraction(){traceDetailInteraction.identity='';traceDetailInteraction.scope='';traceDetailInteraction.node=null;traceDetailInteraction.body=null;traceDetailInteraction.bodyKey=null;traceDetailInteraction.status=null;traceDetailInteraction.announcement='';traceDetailInteraction.disclosures.clear();traceDetailInteraction.scroll.clear();traceDetailInteraction.focus=null;traceDetailInteraction.pageScroll=null;traceDetailInteraction.focusOnOpen=false;traceDetailInteraction.restorePending=false;traceDetailInteraction.waterfall={only:false,selected:''};state.traceDetailLoadedAt=null}
      function captureTraceDetailInteraction(){const ui=traceDetailInteraction;const root=ui.node;if(!root||ui.scope!==traceDetailScopeKey())return;ui.disclosures=new Map(traceInteractionNodes(root,'details[data-trace-disclosure-key]').map(node=>[node.dataset.traceDisclosureKey,Boolean(node.open)]));ui.scroll=new Map([['detail',{top:Number(root.scrollTop)||0,left:Number(root.scrollLeft)||0}],...traceInteractionNodes(root,'[data-trace-scroll-key]').map(node=>[node.dataset.traceScrollKey,{top:Number(node.scrollTop)||0,left:Number(node.scrollLeft)||0}])]);const active=document.activeElement;const idle=!active||String(active.tagName).toLowerCase()==='body'||active.isConnected===false;if(traceNodeInside(root,active))ui.focus=traceFocusDescriptor(active,root);else if(!idle||!ui.restorePending)ui.focus=null;const page=document.scrollingElement;if(page&&!ui.focusOnOpen&&!(idle&&ui.restorePending))ui.pageScroll={top:Number(page.scrollTop)||0,left:Number(page.scrollLeft)||0}}
      function captureTracePageInteraction(){const identity=traceDetailIdentityKey();if(traceDetailInteraction.identity&&traceDetailInteraction.identity!==identity)resetNativeTraceIdentity();const ui=tracePageInteraction;if(ui.identity!==identity){ui.identity=identity;ui.focus=null;ui.disclosures.clear()}captureTraceDetailInteraction();const active=document.activeElement;const detail=traceDetailInteraction.node;const idle=!active||String(active.tagName).toLowerCase()==='body'||active.isConnected===false;if(!idle||!traceDetailInteraction.restorePending)ui.focus=active&&!traceNodeInside(detail,active)?traceFocusDescriptor(active,null):null;if(ui.focus&&active&&!idle){ui.focus.start=active.selectionStart;ui.focus.end=active.selectionEnd}const roots=[$('nativeTraceContent'),$('nativeSessionTraceContent')];ui.disclosures=new Map(roots.flatMap(root=>traceInteractionNodes(root,'details[data-trace-list-disclosure-key]')).map(node=>[node.dataset.traceListDisclosureKey,Boolean(node.open)]))}
      function restoreTraceDetailInteraction(root){const ui=traceDetailInteraction;if(!root||ui.scope!==traceDetailScopeKey())return;traceInteractionNodes(root,'details[data-trace-disclosure-key]').forEach(node=>{if(ui.disclosures.has(node.dataset.traceDisclosureKey))node.open=ui.disclosures.get(node.dataset.traceDisclosureKey)});[['detail',root],...traceInteractionNodes(root,'[data-trace-scroll-key]').map(node=>[node.dataset.traceScrollKey,node])].forEach(entry=>{const saved=ui.scroll.get(entry[0]);if(saved){entry[1].scrollTop=saved.top;entry[1].scrollLeft=saved.left}})}
      function queueTraceInteractionRestore(){traceDetailInteraction.restorePending=true;const ticket=++tracePageInteraction.ticket;const identity=traceDetailIdentityKey();const scope=traceDetailScopeKey();setTimeout(()=>{if(ticket!==tracePageInteraction.ticket||identity!==traceDetailIdentityKey()||scope!==traceDetailScopeKey())return;const ui=traceDetailInteraction;ui.restorePending=false;const root=ui.node;restoreTraceDetailInteraction(root);const roots=[$('nativeTraceContent'),$('nativeSessionTraceContent')];roots.flatMap(node=>traceInteractionNodes(node,'details[data-trace-list-disclosure-key]')).forEach(node=>{if(tracePageInteraction.disclosures.has(node.dataset.traceListDisclosureKey))node.open=tracePageInteraction.disclosures.get(node.dataset.traceListDisclosureKey)});const opening=ui.focusOnOpen;let target=null;if(ui.focusOnOpen&&root){target=root;ui.focusOnOpen=false}else if(ui.focus&&root){if(ui.focus.root)target=root;else if(ui.focus.key)target=traceInteractionNodes(root,'[data-trace-focus-key]').find(node=>node.dataset.traceFocusKey===ui.focus.key);else if(ui.focus.disclosure){const disclosure=traceInteractionNodes(root,'details[data-trace-disclosure-key]').find(node=>node.dataset.traceDisclosureKey===ui.focus.disclosure);target=disclosure&&Array.from(disclosure.children).find(node=>String(node.tagName).toLowerCase()==='summary')}if(!target)target=root}else if(tracePageInteraction.focus&&tracePageInteraction.focus.key){target=traceInteractionNodes($(state.viewChild==='session'?'nativeSessionTraceContent':'nativeTraceContent'),'[data-trace-focus-key]').find(node=>node.dataset.traceFocusKey===tracePageInteraction.focus.key)}const active=document.activeElement;const idle=!active||String(active.tagName).toLowerCase()==='body'||active.isConnected===false;if(target&&target.focus&&!target.disabled&&(idle||traceNodeInside(root,active)||active===target)){target.focus({preventScroll:!opening});const saved=tracePageInteraction.focus;if(saved&&typeof saved.start==='number'&&target.setSelectionRange)try{target.setSelectionRange(saved.start,saved.end)}catch{}}if(ui.pageScroll&&document.scrollingElement){document.scrollingElement.scrollTop=ui.pageScroll.top;document.scrollingElement.scrollLeft=ui.pageScroll.left}},0)}
      state.traceEnvironment=state.traceEnvironment||'production';state.tracePageLoading=Boolean(state.tracePageLoading);state.tracePageError=state.tracePageError||'';state.tracePageRequestToken=Number(state.tracePageRequestToken)||0;state.tracePageController=state.tracePageController||null;
      function traceList(value){return Array.isArray(value)?value:[]}
      function traceText(value,fallback,max){const text=String(value==null?'':value).replace(/[\\u0000-\\u001f\\u007f]+/g,' ').trim().slice(0,max||160);return text||String(fallback||'')}
      function nativeRunTraces(){return Array.isArray(state.overview&&state.overview.runTraces)?state.overview.runTraces:[]}
      function nativeTracePage(){const page=state.overview&&state.overview.runTracePage||{};const environment=['production','staging','development','test'].includes(page.environment)?page.environment:state.traceEnvironment;return {environment:environment||'production',limit:Number(page.limit)||40,nextCursor:traceText(page.nextCursor,'',4096)}}
      function traceEnvironmentName(value){return ({production:'生产',staging:'预发',development:'开发',test:'测试'})[String(value||'')]||'生产'}
      function objectiveTraceLabel(key){
        const label=({tools1h:'工具报错',tools6h:'工具报错',slow1h:'首字超时',slow6h:'首字超时',ai1h:'对话未完成',ai6h:'对话未完成'})[key];
        return label?label+' · 近 '+(key.endsWith('6h')?'6':'1')+' 小时':'';
      }
      // An SLO drilldown is a fixed cohort (1h/6h). A normal window
      // intentionally leaves it, even if the global selector already says 24h.
      function leaveObjectiveForWindow(value){
        if(!['2','24','168'].includes(value)||!objectiveTraceLabel(state.traceOutcome))return;
        state.traceOutcome='all';
        return changeOverviewWindow(value,true);
      }
      function traceServerOutcome(){
        if(objectiveTraceLabel(state.traceOutcome)&&!state.traceRunId)return state.traceOutcome;
        return state.traceOutcome==='error'||state.traceOutcome==='completed'?state.traceOutcome:'all';
      }
      function traceOverviewPath(hours){const runId=traceRunIdQuery();return '/api/ops/observability/overview?hours='+encodeURIComponent(String(hours||24))+'&traceEnvironment='+encodeURIComponent(state.traceEnvironment||'production')+'&traceLimit=40'+(state.view==='traces'&&state.viewChild==='runs'&&traceServerOutcome()!=='all'?'&traceOutcome='+traceServerOutcome():'')+(runId?'&traceRunId='+encodeURIComponent(runId):'')}
      function traceRunIdQuery(){if(objectiveTraceLabel(state.traceOutcome)&&!state.traceRunId)return '';const explicit=traceText(state.traceRunId,'',200);if(explicit&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(explicit))return explicit;const value=traceText(state.traceQuery,'',200);return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)?value:''}
      function refreshTraceSearch(){if(alertRunDrilldown||state.view==='traces'&&state.viewChild==='session')return false;const runId=traceRunIdQuery();if(runId===state.traceSearchLoaded&&!state.tracePageLoading)return false;const hadServerSearch=Boolean(state.traceSearchLoaded);const hadPageLoading=Boolean(state.tracePageLoading);if(hadPageLoading)cancelTracePageLoad();state.traceSearchLoaded=runId;if(runId||hadServerSearch||hadPageLoading){loadTracePage(true);return true}return false}
      function cancelTracePageLoad(preserveSearch=false){state.tracePageRequestToken+=1;if(state.tracePageController)state.tracePageController.abort();state.tracePageController=null;state.tracePageLoading=false;state.tracePageError='';if(!preserveSearch)state.traceSearchLoaded=''}
      function resetTraceDetailForPage(){if(alertRunDrilldown){const detail=$('nativeTraceDetail');if(detail)detail.remove();alertRunDrilldown=null;}state.traceDetailRequestToken+=1;if(state.traceDetailController)state.traceDetailController.abort();state.traceDetailController=null;state.traceDetailLocator=null;state.traceDetailRunRef=null;state.traceDetailOverview=null;state.traceDetailStatus='idle';state.traceDetailData=null;state.traceDetailError=null;clearTraceDetailInteraction()}
      // Run/detail state belongs to this module; callers publish scope events.
      const nativeRunTraceLifecycle=createRunTraceLifecycle({
        cancelPage:cancelTracePageLoad,resetDetail:resetTraceDetailForPage,
        clearList(){if(state.overview){state.overview.runTraces=[];state.overview.runTracePage=null}const root=$('nativeTraceContent');if(root)root.replaceChildren()},
        clearDetail(){const detail=$('nativeTraceDetail');if(detail)detail.remove()},
        isActive(){return state.view==='traces'&&state.viewChild!=='session'},refreshView:renderNativeTraces
      });
${OPS_OBSERVABILITY_SCRIPT_TRACE_PAGINATION}
      // 合成拨测入口已移除：该路由未在本服务挂载，按钮只会 404；配套的随机 id
      // 生成与 loading 状态一并删除，避免留下无人引用的死代码。
      function traceCoverage(trace){const value=trace&&trace.coverage&&trace.coverage.state;const valid=['complete','partial','summary_only','unavailable'].includes(value);const coverage=Object.assign({reasonCodes:valid?[]:['legacy'],missingSegments:[],observedSegments:[],spanCount:0,traceCount:Number(trace&&trace.traceCount)||0},trace&&trace.coverage||{});coverage.state=valid?value:'summary_only';return coverage}
      function traceCoverageName(value){return ({complete:'完整',partial:'部分链路',summary_only:'仅摘要',unavailable:'暂不可用',loading:'加载中',error:'请求失败'})[String(value||'')]||'状态未知'}
      function traceCoverageTone(value){return value==='complete'?'healthy':(value==='partial'?'warning':(value==='unavailable'||value==='error'?'critical':'stale'))}
      function traceSegmentName(value){return ({client:'客户端',studio_transport:'Studio 传输',moss:'Moss',moss_root:'Moss 根节点',moss_children:'Moss 子节点',terminal:'终态',remote_ingestion:'远端入库'})[String(value||'')]||traceText(value,'未知片段',60)}
      function traceReasonName(value){return ({legacy:'旧版本未采集完整链路',unsampled:'采样策略未保留详情',not_received:'尚未收到详细步骤（span）',within_grace:'仍在等待链路片段入库',query_failed:'链路存储暂不可查询',export_degraded:'高级导出已降级',invalid_parent:'存在缺失父节点',invalid_timing:'存在无效时间范围',identifier_conflict:'标识兼容字段冲突',multiple_fragments:'一次运行包含多个独立 trace 片段',duplicate_identity:'存在重复 span 标识',topology_cycle:'链路拓扑存在循环',version_unsupported:'生产方版本不支持完整链路',truncated:'结果达到安全上限'})[String(value||'')]||'链路完整性需要复核'}
      function traceProducerText(trace){const producer=trace&&trace.producer||{};const surface=traceClientLabel(producer.surface||trace.clientType);const versions=[producer.studioVersion?('Studio '+producer.studioVersion):null,producer.mossVersion?('Moss '+producer.mossVersion):null,producer.mocVersion?('MOC '+producer.mocVersion):null].filter(Boolean);return [surface,versions.join(' · ')].filter(Boolean).join(' · ')||'生产方版本未知'}
      function traceEvidenceText(trace){const evidence=trace&&trace.evidence||{};const parts=[];if(evidence.runSummary)parts.push('Run 摘要');if(Number(evidence.operations)>0)parts.push(Number(evidence.operations)+' 条运维证据');if(Number(evidence.productEvents)>0)parts.push(Number(evidence.productEvents)+' 条产品证据');return parts.join(' · ')||'暂无关联证据'}
      function traceSearchText(trace){const coverage=traceCoverage(trace);return [trace.runRef,trace.model,trace.outcome,trace.errorCategory,trace.clientType,trace.channel,trace.appVersion,trace.deviceModel,trace.sessionRef,trace.userRef,trace.deviceRef,traceCoverageName(coverage.state),traceProducerText(trace),traceEvidenceText(trace),traceList(coverage.reasonCodes).map(traceReasonName).join(' '),traceList(trace.toolSequence).join(' ')].filter(Boolean).join(' ').toLowerCase()}
      function tracePercentile(values,p){if(!values.length)return 0;const sorted=values.slice().sort((a,b)=>a-b);return sorted[Math.min(sorted.length-1,Math.max(0,Math.ceil(sorted.length*p)-1))]||0}
      function traceDuration(value){const ms=Math.max(0,Number(value)||0);if(ms<1000)return ms+' ms';if(ms<60000)return (ms/1000).toFixed(ms<10000?1:0)+' s';return (ms/60000).toFixed(1)+' min'}
      function traceClientLabel(value){return ({'web-cloud':'网页','web-self-host':'网页自托管',desktop:'桌面',miniapp:'小程序','local-dev':'本地开发'})[String(value||'')]||traceText(value,'未知终端',40)}
      function traceContextItems(trace){
        const tokens=traceRunTokens(trace);
        return [['客户端',traceClientLabel(trace.clientType)],['渠道',trace.channel],['版本',trace.appVersion?('v'+String(trace.appVersion).replace(/^v/,'')):null],['设备',trace.deviceModel],['会话引用',trace.sessionRef],['对象引用',trace.userRef],['设备引用',trace.deviceRef],['Token',tokens==='—'?null:tokens],['客户端耗时',Number(trace.clientSpanCount)>0&&Number.isFinite(trace.clientDurationMs)?traceDuration(trace.clientDurationMs):null]].filter(item=>item[1]);
      }
      function renderTraceContext(trace){const items=traceContextItems(trace);const context=make('details','trace-context trace-detail-disclosure');context.dataset.traceDisclosureKey='detail:context';context.setAttribute('aria-label','运行元信息');const summary=make('summary','trace-context-summary');add(summary,'strong','','运行元信息');add(summary,'span','',items.length?items.length+' 个低敏字段':'未上报');context.appendChild(summary);const body=make('div','trace-context-body');if(!items.length)add(body,'span','trace-context-empty','该 Run 没有上报客户端、会话或设备元信息。');else{const grid=make('div','trace-context-grid');items.forEach(item=>{const cell=make('div','trace-context-item');add(cell,'span','',item[0]);add(cell,'strong','',item[1]);grid.appendChild(cell)});body.appendChild(grid)}add(body,'small','trace-context-note','对话正文、模型实际输入和工具内容见上方正文区；未采集或过期的内容会标明状态。');context.appendChild(body);return context}
      function traceRunFailed(value){return ['error','failed','timeout'].includes(value)}
      function traceOutcomeName(value){return value==='timeout'?'超时':(traceRunFailed(value)?'失败':outcomeName(value))}
      function traceOutcomeStatus(value){return traceRunFailed(value)?'critical':(value==='completed'?'healthy':(value==='completed_partial'?'warning':'stale'))}
      function traceOutcomeMatches(trace,filter){
        if(objectiveTraceLabel(filter))return state.overview?.runTracePage?.outcomeFilter===filter;
        if(filter==='all')return true;
        if(filter==='attention')return traceRunFailed(trace.outcome)||trace.outcome==='completed_partial'||traceCoverage(trace).state!=='complete'||!trace.locator;
        return filter==='error'?traceRunFailed(trace.outcome):trace.outcome===filter;
      }
      function traceRunTokens(run){
        const reported=[run.promptTokens,run.completionTokens];
        return reported.every(value=>Number.isFinite(value)&&value>=0)?fmt(run.promptTokens+run.completionTokens):'—';
      }
      function focusTraceRow(runRef,returnRowTop){if(!runRef)return;const session=state.view==='traces'&&state.viewChild==='session';const host=$(session?'nativeSessionTraceContent':'nativeTraceContent');const selector=session?'[data-trace-return-run]':'.trace-row';let nodes=traceInteractionNodes(host,selector);if(!host||!host.querySelectorAll)nodes=Array.from(document.querySelectorAll(selector));let target=nodes.find(node=>node.dataset&&(node.dataset.runRef===runRef||node.dataset.traceReturnRun===runRef));for(let current=target&&target.parentElement;current;current=current.parentElement)if(String(current.tagName).toLowerCase()==='details'&&!current.open){target=Array.from(current.children).find(node=>String(node.tagName).toLowerCase()==='summary');break}if(!target)target=traceInteractionNodes(host,'[data-trace-focus-key]').find(node=>node.dataset.traceFocusKey===(session?'session-list:search':'run-list:search'));if(target&&target.focus)target.focus({preventScroll:true});
        if(!session&&Number.isFinite(returnRowTop)&&target?.dataset?.runRef===runRef&&target.getBoundingClientRect){
          const scroller=document.scrollingElement;
          if(!scroller)return;
          const align=()=>{
            const bounds=target.getBoundingClientRect();
            const height=scroller.clientHeight;
            // After rotation the old coordinate may no longer be on screen.
            const anchor=height>0&&(returnRowTop>=height||returnRowTop+bounds.height<=0)
              ?Math.max(0,(height-bounds.height)/2):returnRowTop;
            const delta=bounds.top-anchor;
            if(Math.abs(delta)>=0.5)scroller.scrollTop+=delta;
          };
          align();
          if(typeof requestAnimationFrame==='function'){
            const identity=traceDetailIdentityKey(),top=scroller.scrollTop;
            requestAnimationFrame(()=>{
              if(state.view==='traces'&&state.viewChild==='runs'&&!state.traceDetailLocator&&
                  identity===traceDetailIdentityKey()&&document.activeElement===target&&target.isConnected&&
                  scroller.scrollTop===top&&target.dataset.runRef===runRef)align();
            });
          }
        }
      }
      function closeRunObservability(){if(leaveAlertRunDrilldown())return;const returnRef=state.traceDetailRunRef,returnRowTop=state.traceDetailOverview?.returnRowTop;const identity=traceDetailIdentityKey(),child=state.viewChild;resetTraceDetailForPage();renderNativeTraces();setTimeout(()=>{if(identity===traceDetailIdentityKey()&&!state.traceDetailLocator&&state.view==='traces'&&child===state.viewChild)focusTraceRow(returnRef,returnRowTop)},0)}
      if(!state.traceDetailEscapeBound){state.traceDetailEscapeBound=true;document.addEventListener('keydown',event=>{if(event.key==='Escape'&&state.view==='traces'&&state.traceDetailLocator&&!event.defaultPrevented){event.preventDefault();closeRunObservability()}})}
      function traceDetailErrorMessage(error){const code=traceText(error&&error.code,'',80);return ({authentication_required:'登录状态已失效，请重新登录后再试。',not_authorized:'当前账号没有读取该链路的权限。',run_not_found:'该运行不存在、已过期，或不属于当前账号。',run_observability_unavailable:'链路详情服务暂不可用，请稍后重试。',telemetry_audit_unavailable:'审计服务暂不可用，为保护数据，本次读取已停止。',invalid_locator:'运行定位信息无效或已过期。',alert_run_scope_mismatch:'读到的运行与所选告警证据不匹配，请返回告警证据重新选择。',telemetry_governance_unavailable:'链路数据治理服务暂不可用，请稍后重试。'})[code]||'链路详情读取失败，请稍后重试。'}
      function traceDetailRetryable(error){const code=traceText(error&&error.code,'',80);return Boolean(!error||error.retryable!==false)&&!['authentication_required','not_authorized','run_not_found','invalid_locator','alert_run_scope_mismatch'].includes(code)&&![401,403,404].includes(error&&error.status)}
      function refreshDisplayedTraceDetail(){
        const ui=traceDetailInteraction;
        if(state.view!=='traces'||!ui.node?.isConnected||ui.scope!==traceDetailScopeKey()){
          renderNativeTraces();return;
        }
        if(state.traceDetailData||state.traceDetailStatus!=='error')captureTraceDetailInteraction();
        renderNativeTraceDetail(ui.node);
        queueTraceInteractionRestore();
      }
      async function loadRunObservability(locator){
        const selected=traceText(locator,'',4096);if(!selected||selected!==state.traceDetailLocator)return;
        const identity=traceDetailIdentityKey();const token=++state.traceDetailRequestToken;if(state.traceDetailController)state.traceDetailController.abort();const controller=new AbortController();state.traceDetailController=controller;
        const hadDetail=Boolean(state.traceDetailData)&&traceDetailInteraction.scope===traceDetailScopeKey();state.traceDetailStatus=hadDetail?'refreshing':'loading';state.traceDetailError=null;refreshDisplayedTraceDetail();
        const current=()=>{if(token!==state.traceDetailRequestToken||selected!==state.traceDetailLocator)return false;if(identity!==traceDetailIdentityKey()||alertRunDrilldown&&!alertRunDrilldownAllowed()){resetNativeTraceIdentity();renderNativeTraces();return false}return true};
        const failed=(error)=>{if(!current())return;state.traceDetailStatus='error';state.traceDetailError=error;if(!hadDetail||!traceDetailRetryable(error)){state.traceDetailData=null;traceDetailInteraction.disclosures.clear();traceDetailInteraction.scroll.clear();traceDetailInteraction.bodyKey=null;traceDetailInteraction.waterfall={only:false,selected:''}}refreshDisplayedTraceDetail()};
        try{const response=await fetch(base+'/api/ops/observability/runs/'+encodeURIComponent(selected),{credentials:'same-origin',signal:controller.signal,headers:contextRequestHeaders()});const data=await response.json().catch(()=>({}));if(!current())return;if(!response.ok||!data.ok||!data.detail){failed({code:traceText(data.error,response.status===401?'authentication_required':(response.status===403?'not_authorized':(response.status===404?'run_not_found':'request_failed')),80),requestCorrelationId:traceText(data.requestCorrelationId,'',80),retryable:data.retryable!==false,status:response.status});return}if(!alertRunDrilldownMatches(data.detail)){failed({code:'alert_run_scope_mismatch',retryable:false});return}state.traceDetailStatus='ready';state.traceDetailData=data.detail;state.traceDetailError=null;state.traceDetailLoadedAt=new Date().toISOString();refreshDisplayedTraceDetail()}
        catch(error){if(error&&error.name==='AbortError')return;failed({code:'request_failed',requestCorrelationId:'',retryable:true})}
        finally{if(current()){state.traceDetailController=null;const root=$('nativeTraceDetail');if(root){root.setAttribute('aria-busy','false');const refresh=traceInteractionNodes(root,'[data-trace-focus-key]').find(node=>node.dataset.traceFocusKey==='detail:refresh');if(refresh)refresh.setAttribute('aria-disabled','false')}}}
      }
      function openRunObservability(trace,alertSource=null){const locator=traceText(trace&&trace.locator,'',4096);if(!locator)return;if(locator!==state.traceDetailLocator||alertSource!==alertRunDrilldown){resetTraceDetailForPage();traceDetailInteraction.focusOnOpen=true}alertRunDrilldown=alertSource;state.traceDetailLocator=locator;state.traceDetailRunRef=traceText(trace.runRef,'运行详情',100);state.traceDetailOverview=trace;loadRunObservability(locator)}
      function retryRunObservability(){if(state.traceDetailLocator)loadRunObservability(state.traceDetailLocator)}
` +
  OPS_OBSERVABILITY_SCRIPT_TRACE_DETAIL +
  `      function renderTraceEvidence(root,detail){const evidence=detail.evidence||{};const availability=evidence.availability||{};const section=make('details','trace-detail-section trace-detail-disclosure trace-evidence-section');section.dataset.traceDisclosureKey='detail:evidence';const head=make('summary','trace-section-head');add(head,'strong','','关联证据');add(head,'span','',fmt(traceList(evidence.items).length)+' 条 · '+[['事实',availability.runFact],['摘要',availability.runSummary],['运维',availability.operations],['产品',availability.productEvents]].map(item=>item[0]+' '+traceAvailabilityName(item[1])).join(' / '));section.appendChild(head);const sources=make('div','trace-evidence-sources');[['运行事实',availability.runFact],['Run 摘要',availability.runSummary],['运维事件',availability.operations],['产品事件',availability.productEvents]].forEach(item=>{const card=make('div','trace-evidence-source '+traceText(item[1],'missing',24));add(card,'span','',item[0]);add(card,'strong','',traceAvailabilityName(item[1]));sources.appendChild(card)});section.appendChild(sources);const items=traceList(evidence.items);if(!items.length)section.appendChild(make('div','trace-evidence-empty','当前没有可展示的关联证据。'));else{const list=make('div','trace-evidence-list');items.forEach(item=>{const row=make('article','trace-evidence-item');const top=make('div');add(top,'strong','',traceEvidenceSourceName(item.source));add(top,'span','',when(item.occurredAt));row.appendChild(top);add(row,'p','',traceText(item.summary,item.kind||'关联记录',240));add(row,'small','',[traceText(item.sourceRef,'安全引用',80),'依据：权威 Run ID',item.outcome?('结果：'+traceText(item.outcome,'',40)):null].filter(Boolean).join(' · '));list.appendChild(row)});section.appendChild(list)}root.appendChild(section)}
      function safeAdvancedTraceUrl(value){try{const parsed=new URL(String(value||''));if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.search||parsed.hash)return null;return parsed.href}catch{return null}}
      function renderTraceAdvanced(root,detail){const advanced=detail.advancedExport||{availability:'unavailable'};const section=make('section','trace-advanced');add(section,'strong','','高级追踪');if(advanced.availability==='available'){const safeUrl=safeAdvancedTraceUrl(advanced.url);if(safeUrl){const link=add(section,'a','btn','在高级追踪中打开');link.href=safeUrl;link.target='_blank';link.rel='noopener noreferrer';link.dataset.traceFocusKey='detail:advanced';add(section,'span','','此链接由服务器按权限和已验证映射生成。')}else add(section,'span','','高级链路地址未通过 HTTPS 安全检查，已隐藏。')}else{const labels={not_authorized:'当前权限未开放外部高级追踪，本地运行详情仍可查看。',not_configured:'高级追踪尚未配置，本地详情不受影响。',not_mapped:'该 trace 没有已验证的高级映射。',unavailable:'高级追踪暂不可用，本地详情仍可查看。'};add(section,'span','',labels[advanced.availability]||'高级追踪当前不可用。')}root.appendChild(section)}
      function renderTraceRegressionAction(parent,detail){
        const run=detail.run||{};
        const locator=state.traceDetailLocator;
        if(!locator||typeof obsAuthState==='undefined'||!obsAuthState.me?.user||!obsAuthState.me?.admin||!['error','failed','timeout','completed_partial'].includes(run.outcome))return;
        const trigger=add(parent,'button','btn','保存到回归数据集');
        trigger.type='button';trigger.dataset.traceFocusKey='detail:regression';
        trigger.addEventListener('click',()=>{
          if(document.getElementById('traceRegressionDialog'))return;
          const scope=traceDetailScopeKey(),identity=traceDetailIdentityKey();
          const current=()=>scope===traceDetailScopeKey()&&identity===traceDetailIdentityKey()&&!obsScopeBlocked;
          const dialog=make('dialog','panel');dialog.id='traceRegressionDialog';
          dialog.style.width='min(31rem, calc(100vw - 28px))';dialog.style.maxHeight='85dvh';dialog.style.overflow='auto';
          dialog.setAttribute('aria-labelledby','traceRegressionTitle');
          const form=add(dialog,'form');form.style.display='grid';form.style.gap='12px';
          const title=add(form,'h2','','保存失败运行回归案例');title.id='traceRegressionTitle';
          add(form,'p','hint','固定保存已授权运行的低敏元信息和人工填写的预期行为。同名数据集自动生成新版本。');
          const field=(label,kind,max,value)=>{
            const wrap=add(form,'label','board-field');add(wrap,'span','',label);const control=add(wrap,kind);
            control.maxLength=max;control.required=true;control.value=value;if(kind==='textarea')control.rows=3;return control;
          };
          const project=field('项目','input',120,'Studio AI');
          const dataset=field('数据集名称','input',160,'AI 回归案例');
          const expected=field('预期行为','textarea',500,'');
          expected.placeholder='描述正常条件和可核验的预期结果';
          add(form,'small','hint','请勿填写账号、密钥或复制原始对话。');
          const status=add(form,'div','hint');status.setAttribute('role','status');
          const row=add(form,'div','board-modal-actions');
          const close=add(row,'button','btn','取消');close.type='button';
          const save=add(row,'button','btn primary','确认并保存');save.type='submit';
          let writing=false;
          close.addEventListener('click',()=>dialog.close());
          dialog.addEventListener('cancel',event=>{if(writing)event.preventDefault()});
          dialog.addEventListener('close',()=>{dialog.remove();if(current()&&trigger.isConnected)trigger.focus({preventScroll:true})},{once:true});
          form.addEventListener('submit',async event=>{
            event.preventDefault();
            if(writing||!current())return;
            const payload={locator,project:project.value.trim(),datasetName:dataset.value.trim(),expectedBehavior:expected.value.trim()};
            if(!payload.project||!payload.datasetName||!payload.expectedBehavior){status.textContent='请完整填写项目、数据集和预期行为。';return}
            writing=true;save.disabled=true;close.disabled=true;status.textContent='正在校验运行并固定数据集版本…';
            try{
              const response=await fetch(base+'/api/ops/observability/data-center/regression-cases',{method:'POST',headers:apiHeaders(true),credentials:'same-origin',body:JSON.stringify(payload)});
              const data=await response.json().catch(()=>null);
              if(!current()){dialog.close();return}
              if(!response.ok||!data?.ok||!data.dataset){
                status.textContent=({data_center_trace_case_not_found:'该运行已过期或不可访问，请刷新运行详情。',data_center_trace_case_requires_failure:'只能保存失败或部分完成的运行。',data_center_trace_case_dataset_full:'该数据集已满，请选择新的数据集名称。',telemetry_governance_unavailable:'链路治理暂未就绪，请稍后再试。',data_center_identity_required:'需要使用 SSO 登录后保存。'})[data?.error]||'保存暂未完成，请保留本表单并重试。';
                return;
              }
              form.replaceChildren(title);add(form,'p','','已保存至 '+data.dataset.name+' · v'+data.dataset.version);
              const actions=add(form,'div','board-modal-actions');const inspect=add(actions,'button','btn primary','查看数据集');inspect.type='button';
              inspect.addEventListener('click',()=>{dialog.close();setView('data/datasets')});
              const done=add(actions,'button','btn','关闭');done.type='button';done.addEventListener('click',()=>dialog.close());inspect.focus();
            }catch{if(current())status.textContent='未收到保存回执。保留表单重试，已保存的相同案例会复用。';else dialog.close()}
            finally{writing=false;save.disabled=false;close.disabled=false}
          });
          document.body.appendChild(dialog);dialog.showModal();expected.focus();
        });
      }
      function renderNativeTraceDetail(root){
        const ui=traceDetailInteraction;root.tabIndex=-1;root.setAttribute('role','dialog');root.setAttribute('aria-modal','false');root.setAttribute('aria-labelledby','nativeTraceDetailTitle');root.setAttribute('aria-label','Agent Run 链路详情');root.setAttribute('aria-busy',String(['loading','refreshing'].includes(state.traceDetailStatus)));bindTraceDetailKeyboard(root);
        if(!ui.body){root.replaceChildren();renderTraceDetailHeader(root,state.traceDetailData);ui.status=make('div','trace-detail-state');ui.status.setAttribute('role','status');ui.status.setAttribute('aria-live','polite');ui.status.setAttribute('aria-atomic','true');root.appendChild(ui.status);ui.body=make('div','trace-detail-body');root.appendChild(ui.body)}
        const refresh=traceInteractionNodes(root,'[data-trace-focus-key]').find(node=>node.dataset.traceFocusKey==='detail:refresh');if(refresh)refresh.setAttribute('aria-disabled',String(Boolean(state.traceDetailController)));
        const phase=state.traceDetailStatus;const detail=state.traceDetailData;const error=state.traceDetailError;const message=phase==='loading'?'正在按当前账号范围读取运行详情…':(phase==='refreshing'?'正在更新运行详情，当前正文保持可读。':(phase==='error'?traceDetailErrorMessage(error)+(detail?' 当前显示上次读取的详情，本次刷新未成功。':''):'运行详情已读取'));const announcement=JSON.stringify([phase,message,error&&error.requestCorrelationId]);
        if(ui.announcement!==announcement){ui.announcement=announcement;ui.status.className='trace-detail-state '+(['loading','refreshing'].includes(phase)?'loading':(phase==='error'?'error':'ready sr-only'));ui.status.replaceChildren();add(ui.status,'strong','',message);if(phase!=='ready'&&state.traceDetailLoadedAt)add(ui.status,'small','','上次读取：'+when(state.traceDetailLoadedAt));if(error&&error.requestCorrelationId)add(ui.status,'small','','请求参考：'+error.requestCorrelationId);if(phase==='error'&&traceDetailRetryable(error)){const retry=add(ui.status,'button','btn primary','安全重试');retry.type='button';retry.dataset.traceFocusKey='detail:retry';retry.addEventListener('click',retryRunObservability)}}
        const key=[detail,state.traceDetailOverview];if(ui.bodyKey&&key.every((value,index)=>value===ui.bodyKey[index]))return;ui.bodyKey=key;ui.body.replaceChildren();if(!detail){if(!['loading','error'].includes(phase))add(ui.body,'p','trace-detail-state','请选择一条可用运行记录。');return}
        const waterfall=buildTraceWaterfalls(detail,ui.waterfall);
        renderTraceRunSummary(ui.body,detail);
        renderTraceRegressionAction(ui.body,detail);
        renderTraceCoverageNotice(ui.body,detail);
        renderRunStory(ui.body,detail,waterfall);
        renderTraceIssues(ui.body,detail,waterfall);
        renderTraceBoundConversation(ui.body,detail);
        renderTraceConversation(ui.body,detail);
        renderTraceRunFacts(ui.body,detail);
        ui.body.appendChild(waterfall.section);
        renderTraceEvidence(ui.body,detail);
        if(state.traceDetailOverview)ui.body.appendChild(renderTraceContext(Object.assign({},state.traceDetailOverview,{sessionRef:detail.run&&detail.run.sessionRef,deviceRef:detail.run&&detail.run.deviceRef})));
        renderTraceAdvanced(ui.body,detail);
        restoreTraceDetailInteraction(root)
      }
      function renderNativeTraceResults(root,status){
        const all=nativeRunTraces();
        const serverRunId=traceRunIdQuery();
        const serverSearchActive=Boolean(serverRunId&&state.traceSearchLoaded===serverRunId);
        const query=serverSearchActive?'':String(state.traceQuery||'').trim().toLowerCase();
        const outcome=state.traceOutcome||'all';
        const traces=all.filter(item=>traceOutcomeMatches(item,outcome)&&(!query||traceSearchText(item).includes(query)));
        root.replaceChildren();
        const sharedReason=$('nativeTraceContent')?.querySelector?.('.trace-common');
        if(sharedReason)sharedReason.remove();
        status.textContent=all.length||(!state.tracePageLoading&&!state.tracePageError)?'显示 '+traces.length+' / '+all.length+' 条已加载':'';
        if(!state.tracePageLoading&&!state.tracePageError&&state.overview?.runTracePage?.outcomeFilter===outcome&&outcome!=='all'){
          status.textContent=(objectiveTraceLabel(outcome)||(outcome==='error'?'失败':'成功'))+' · '+(serverRunId?'指定任务':'所选时段')+' · '+(nativeTracePage().nextCursor?'已载入 '+all.length+' 条，仍有更多':'共 '+all.length+' 条')+(query?'，当前页匹配 '+traces.length+' 条':'');
        }
        // Keep the full description for assistive technology. Never abbreviate a server-scoped count.
        else if(all.length){
          const description=status.textContent;
          status.textContent='';
          add(status,'span','trace-count-full',description);
          const compact=add(status,'span','trace-count-short',traces.length+'/'+all.length);
          compact.setAttribute('aria-hidden','true');
          compact.title=description;
        }
        if(!traces.length){
          if(state.tracePageError&&!all.length)return;
          const empty=add(root,'div','trace-empty');
          if(state.tracePageLoading&&!all.length){
            empty.setAttribute('role','status');add(empty,'strong','','正在读取运行…');return;
          }
          const filtered=!all.length&&outcome!=='all'&&state.overview?.runTracePage?.outcomeFilter===outcome;
          add(empty,'strong','',filtered&&objectiveTraceLabel(outcome)?'没有可核对的关联任务，检查环境、时段和上报覆盖。':filtered?(serverRunId?'指定任务':'所选时段和环境')+'没有'+(outcome==='error'?'失败':'成功')+'的运行':all.length?'已加载记录中没有匹配的 Run':'最近 '+(state.overviewHours||24)+' 小时暂无 Agent Run');
          if(filtered&&outcome==='error')add(empty,'span','','单个工具失败后，任务仍可能完成。可切换「需关注」，或从告警中心查看工具失败证据。');
          if(!all.length&&!filtered&&state.overview?.ai?.total>0)add(empty,'span','','总览统计与链路样本的范围可能不同，请核对运行环境、筛选条件及链路上报情况。');
          if(all.length&&nativeTracePage().nextCursor)add(empty,'span','','尚未查完。点「加载更多」继续查找符合条件的任务。');
          if(all.length||state.traceQuery||state.traceRunId||state.traceOutcome!=='all'||state.traceSearchLoaded){
            const reset=add(empty,'button','btn','清空筛选');reset.type='button';
            reset.addEventListener('click',()=>{
              state.traceQuery='';state.traceRunId='';state.traceOutcome='all';
              if(!refreshTraceSearch())renderNativeTraces();
            });
          }
          return;
        }
        // Repeated diagnostic explanations belong to this result set, not every row.
        const reasons=new Map();
        for(const trace of traces){
          const reason=traceList(traceCoverage(trace).reasonCodes)[0];
          if(reason)reasons.set(reason,(reasons.get(reason)||0)+1);
        }
        const common=[...reasons].filter(([,count])=>count>=3).sort((a,b)=>b[1]-a[1])[0];
        if(common){
          const note=add($('nativeTraceContent')?.querySelector?.('.trace-list-diagnostics-body')||root,'div','trace-common');
          add(note,'span','ia-standard',common[1]+' 条记录 · '+traceReasonName(common[0])+'。任务结果以状态为准。');
          add(note,'span','ia-professional',common[1]+' 条记录 · '+traceReasonName(common[0]));
        }
        traces.forEach(trace=>{
          const tone=traceOutcomeStatus(trace.outcome);
          const coverage=traceCoverage(trace),coverageTone=traceCoverageTone(coverage.state);
          const locator=traceText(trace.locator,'',4096);
          const selected=Boolean(locator&&locator===state.traceDetailLocator);
          const row=add(root,'article','trace-row '+tone+(locator?' trace-row-openable':'')+(selected?' selected':''));
          row.dataset.runRef=traceText(trace.runRef,'',100);
          row.dataset.traceFocusKey='run-list:run:'+row.dataset.runRef;
          row.setAttribute('aria-label',(trace.runRef||'Agent Run')+'，'+traceOutcomeName(trace.outcome)+'，覆盖状态'+traceCoverageName(coverage.state));
          if(locator){
            row.tabIndex=0;row.setAttribute('role','button');
            row.setAttribute('aria-controls','nativeTraceDetail');row.setAttribute('aria-expanded',String(selected));
            // Capture the actual list position before the drawer changes layout or moves focus.
            // Keep it on the local navigation object, never on the shared overview.
            const openRow=()=>{
              const top=row.getBoundingClientRect?.().top;
              openRunObservability(Number.isFinite(top)?{...trace,returnRowTop:top}:trace);
            };
            row.addEventListener('click',openRow);
            row.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openRow()}});
          }else row.setAttribute('aria-disabled','true');

          const main=add(row,'div','trace-row-main');
          const identity=add(main,'div','trace-identity');
          const title=add(identity,'div');
          add(title,'strong','',trace.runRef||'未提供 Run 引用');
          add(title,'span','',when(trace.startedAt)+(trace.model?' · '+trace.model:''));
          add(identity,'span','trace-outcome '+tone,'任务'+traceOutcomeName(trace.outcome));
          if(objectiveTraceLabel(outcome))add(identity,'span','trace-objective-mark',objectiveTraceLabel(outcome).split(' · ')[0]);
          const coverageLine=add(main,'div','trace-row-coverage');
          add(coverageLine,'span','trace-coverage-pill '+coverageTone,'记录 · '+traceCoverageName(coverage.state));
          const simpleCoverage=({complete:'运行记录完整',partial:'运行记录不完整',summary_only:'仅收到任务摘要',unavailable:'运行记录暂不可用',loading:'正在获取运行记录',error:'运行记录读取失败'})[coverage.state]||'记录完整度待确认';
          const plain=add(coverageLine,'span','ia-standard',simpleCoverage+(Number(coverage.spanCount)>0?' · '+fmt(coverage.spanCount)+' 个步骤':''));
          if(Number(coverage.spanCount)>0)add(coverageLine,'span','ia-span-count',fmt(coverage.spanCount)+' 步（spans）');
          if(traceRunFailed(trace.outcome)||trace.outcome==='completed_partial'){
            const errors=trace.evidence?.errorSpanCount;
            if(Number.isSafeInteger(errors)&&errors>0&&errors<=coverage.spanCount)
              add(coverageLine,'span','trace-error-fact',errors+' 个报错片段');
            else if(!coverage.spanCount&&trace.clientType==='desktop')
              add(coverageLine,'span','trace-error-fact','核对任务与回执');
          }
          const missing=traceList(coverage.missingSegments).map(traceSegmentName);
          if(missing.length)add(coverageLine,'span','trace-missing-pill','缺少 '+missing.join('、'));
          const reason=traceList(coverage.reasonCodes)[0];
          if(reason){
            const reasonNote=add(coverageLine,'span','trace-reason-pill',traceReasonName(reason));
            if(common&&common[0]===reason){
              reasonNote.classList.add('reason-shared');
              coverageLine.title=traceReasonName(reason);
            }
          }
          plain.title=[missing.length?'缺少 '+missing.join('、'):'',reason?traceReasonName(reason):''].filter(Boolean).join(' · ');

          const facts=add(row,'div','trace-row-facts');
          const metrics=add(facts,'div','trace-row-metrics');
          const duration=Number.isFinite(trace.elapsedMs)&&trace.elapsedMs>=0?traceDuration(trace.elapsedMs):'—';
          [['耗时',duration],['Token',traceRunTokens(trace)]].forEach(([label,value])=>{
            const cell=add(metrics,'div');
            add(cell,'span','',label);add(cell,'strong','',value);
          });
          const names=traceList(trace.toolSequence);
          if(trace.errorCategory||trace.outcome==='completed_partial'||names.length){
            const tools=add(facts,'div','trace-tools');
            if(trace.errorCategory||trace.outcome==='completed_partial'){
              add(tools,'span','trace-error',trace.errorCategory||'最终回复未完整收口');
            }
            names.slice(0,2).forEach(tool=>add(tools,'span','',tool));
            if(names.length>2)add(tools,'span','trace-overflow','+'+(names.length-2)+' 个工具');
          }
          if(!locator){
            const unavailable=add(row,'div','trace-row-unavailable');
            add(unavailable,'strong','','该记录暂未签发安全定位信息');
            add(unavailable,'span','',traceProducerText(trace));
          }
        });
      }
      function renderTracePageFailure(parent){
        const error=state.tracePageError;
        if(!error)return;
        const notice=add(parent,'div','trace-list-failure');
        notice.setAttribute('role','alert');
        const messages={
          trace_unavailable:'运行数据暂时无法读取，不能判断是否有失败任务。',
          trace_outcome_mismatch:'筛选条件已变化，请重新查询。',
          invalid_trace_cursor:'分页凭据已过期或与当前环境不匹配。',
          trace_environment_mismatch:'返回的运行环境与筛选不匹配。'
        };
        const canRetryPage=error!=='invalid_trace_cursor'&&error!=='trace_environment_mismatch'&&Boolean(nativeTracePage().nextCursor);
        add(notice,'span','',messages[error]||(nativeRunTraces().length?'更多运行加载失败，当前列表仍可查看。':'运行列表加载失败。'));
        const retry=add(notice,'button','btn',canRetryPage?'重试加载更多':'重新加载当前环境');
        retry.type='button';retry.dataset.traceFocusKey=canRetryPage?'run-list:more':'run-list:retry';
        retry.addEventListener('click',()=>loadTracePage(!canRetryPage));
      }
      function renderTracePagination(parent){
        const page=nativeTracePage(),count=nativeRunTraces().length;
        if(state.tracePageError){if(count)renderTracePageFailure(parent);return}
        if(!count&&state.tracePageLoading)return;
        const pager=add(parent,'div','trace-pagination');
        if(page.nextCursor){
          add(pager,'span','',traceEnvironmentName(page.environment)+'环境已加载 '+fmt(count)+' 条');
          const more=add(pager,'button','btn',state.tracePageLoading?'正在加载…':'加载更多');
          more.type='button';more.dataset.traceFocusKey='run-list:more';
          more.setAttribute('aria-disabled',String(state.tracePageLoading));
          more.addEventListener('click',()=>{if(!state.tracePageLoading)loadTracePage(false)});
        }else if(state.overview?.runTracePage){
          add(pager,'span','',traceEnvironmentName(page.environment)+'环境'+(traceServerOutcome()==='error'?'失败运行':traceServerOutcome()==='completed'?'成功运行':'')+'当前窗口已全部加载 · '+fmt(count)+' 条');
        }else if(count)add(pager,'span','','已加载 '+fmt(count)+' 条运行');
      }
      function traceFilterToggle(toolbar,environment,search){
        const toggle=add(toolbar,'button','btn trace-compact-only trace-more-toggle','');
        toggle.type='button';
        toggle.dataset.traceFocusKey='run-list:search-options';
        search.id='runTraceQuery';environment.id='runTraceEnvironment';
        toggle.setAttribute('aria-controls','runTraceEnvironment runTraceQuery');
        function sync(){
          const expanded=Boolean(state.traceMoreOpen);
          const filtered=Boolean(String(search.value||'').trim()||state.traceRunId);
          const scope=environment.value==='production'?'':traceEnvironmentName(environment.value);
          toolbar.dataset.filtersOpen=String(expanded);
          toggle.setAttribute('aria-expanded',String(expanded));
          toggle.textContent=expanded?'收起':scope?(filtered?scope+' · 已筛':scope+' ▾'):filtered?'已搜索':'搜索 ▾';
          toggle.setAttribute('aria-label',(expanded?'收起':'展开')+'搜索和环境筛选，'+traceEnvironmentName(environment.value)+'环境'+(filtered?'，已搜索':''));
        }
        toggle.addEventListener('click',()=>{
          state.traceMoreOpen=!state.traceMoreOpen;
          sync();
          if(state.traceMoreOpen)search.focus();
        });
        toolbar.addEventListener('keydown',event=>{
          if(event.key==='Escape'&&state.traceMoreOpen&&toggle.offsetWidth){
            event.preventDefault();event.stopPropagation();
            state.traceMoreOpen=false;sync();toggle.focus();
          }
        });
        search.addEventListener('input',sync);
        sync();
      }
      function renderTraceListHeader(root,mode){
        const intro=add(root,'div','trace-list-intro');
        const hero=add(intro,'div','trace-native-hero');
        hero.appendChild(renderTraceModeSwitch(mode));
        const privacy=add(hero,'span','trace-privacy','低敏 · 账号隔离');
        privacy.title='列表仅展示低敏运行信息；详情按账号权限读取，敏感字段脱敏';
        return intro;
      }
      function renderTraceSampleDiagnostics(intro,all,environment){
        if(!all.length)return;
        const details=add(intro,'details','trace-list-diagnostics');
        details.dataset.traceListDisclosureKey='run-list:diagnostics';
        details.open=tracePageInteraction.disclosures.get(details.dataset.traceListDisclosureKey)||false;
        const summary=add(details,'summary','','');
        add(summary,'span','trace-info-label','统计与字段解释');
        add(summary,'span','trace-info-short','说明');
        summary.setAttribute('aria-label','统计与字段解释');
        summary.dataset.traceFocusKey='run-list:diagnostics';
        const body=add(details,'div','trace-list-diagnostics-body');
        add(body,'p','trace-list-note trace-compact-only','仅展示低敏信息，详情按账号权限读取。');
        add(body,'p','trace-list-note',traceEnvironmentName(environment)+' · '+(objectiveTraceLabel(state.traceOutcome)||'最近 '+(state.overviewHours||24)+' 小时')+' · 统计仅基于已加载记录');
        const elapsed=all.map(item=>item.elapsedMs).filter(value=>Number.isFinite(value)&&value>=0);
        const firstText=all.map(item=>item.firstTextMs).filter(value=>Number.isFinite(value)&&value>0);
        const errors=all.filter(item=>traceRunFailed(item.outcome)).length;
        const retries=all.filter(item=>Number(item.retryCount)>0).length;
        const complete=all.filter(item=>traceCoverage(item).state==='complete').length;
        const stats=add(body,'div','panel trace-stats');stats.setAttribute('aria-label','已加载运行样本统计');
        [['Run 样本',fmt(all.length),''],['完整链路',fmt(complete),pct(complete/all.length)+' 覆盖'],['失败',fmt(errors),pct(errors/all.length)],['P95 总耗时',elapsed.length?traceDuration(tracePercentile(elapsed,.95)):'—',''],['P95 首字',firstText.length?traceDuration(tracePercentile(firstText,.95)):'—',''],['发生重试',fmt(retries),pct(retries/all.length)]].forEach(([label,value,note])=>{
          const card=add(stats,'article','trace-stat');
          if(label==='失败'&&errors)card.classList.add('critical');
          if(label==='完整链路'&&!complete)card.classList.add('warning');
          add(card,'span','',label);add(card,'strong','',value);
          if(note)add(card,'small','',note);
        });
        const help=add(body,'div','trace-field-help');
        add(help,'p','','Run 是一次任务执行。每个 Span 是其中一步。'+${JSON.stringify(GUIDE_TERMS['记录完整度'])});
        add(help,'p','','Token 是模型处理内容的用量，不能直接换算成字数或费用。首字耗时从发送请求算到收到第一段输出。');
        add(help,'p','',${JSON.stringify(GUIDE_TERMS.P95)});
        renderTraceIngestionSummary(body,all);
      }
      function renderTraceIngestionSummary(root,traces){
        let unsupported=0,received=0,pending=0,unknown=0;
        traces.forEach(trace=>{
          const coverage=traceCoverage(trace),reasons=traceList(coverage.reasonCodes);
          const hasSpans=Number(coverage.spanCount)>0;
          const olderVersion=reasons.includes('version_unsupported')||reasons.includes('legacy');
          const awaitingSpans=!hasSpans&&!olderVersion&&(reasons.includes('not_received')||reasons.includes('within_grace'));
          if(hasSpans)received++;
          if(olderVersion)unsupported++;
          if(awaitingSpans)pending++;
          if(coverage.state==='unavailable'&&!olderVersion&&!awaitingSpans)unknown++;
        });
        const panel=add(root,'section','trace-coverage-notice '+(unsupported||pending||unknown?'warning':'healthy'));
        const title=add(panel,'div','trace-coverage-title');
        add(title,'strong','','链路采集');
        add(title,'span','',fmt(received)+' 次运行已收到步骤记录（Span）');
        const notes=[];
        if(unsupported)notes.push('生产方版本不支持完整链路 '+fmt(unsupported)+' 次');
        if(pending)notes.push('尚未收到步骤记录 '+fmt(pending)+' 次');
        if(unknown)notes.push('采集状态待确认 '+fmt(unknown)+' 次');
        if(notes.length){
          add(panel,'p','',notes.join(' · '));
          const help=add(panel,'details','trace-ingestion-help');
          help.dataset.traceListDisclosureKey='trace-list:ingestion-help';
          add(help,'summary','','查看缺失原因与处理方式');
          if(unsupported)add(help,'p','','版本不支持的运行需升级生产方并启用链路上报。历史运行摘要不会自动补成完整链路。');
          if(pending)add(help,'p','','可打开运行核对缺失片段及上报状态。');
          if(unknown)add(help,'p','','当前无法确认部分运行的采集状态，可刷新后重查。');
        }
      }
      function renderTraceSharedDetail(parent){const scope=traceDetailScopeKey();let detail=traceDetailInteraction.node||$('nativeTraceDetail');if(!scope){if(!detail||detail.className!=='trace-detail-placeholder'){if(detail)detail.remove();detail=make('aside','trace-detail-placeholder');detail.id='nativeTraceDetail';detail.hidden=true}traceDetailInteraction.node=detail;parent.appendChild(detail);return}if(!detail||traceDetailInteraction.scope!==scope){if(detail)detail.remove();const opening=traceDetailInteraction.focusOnOpen;clearTraceDetailInteraction();traceDetailInteraction.focusOnOpen=opening;traceDetailInteraction.identity=traceDetailIdentityKey();traceDetailInteraction.scope=scope;detail=make('aside','panel trace-detail');detail.id='nativeTraceDetail';traceDetailInteraction.node=detail}renderNativeTraceDetail(detail);parent.appendChild(detail)}
      function renderTraceModeSwitch(active){const wrap=make('div','trace-mode-switch');wrap.setAttribute('role','group');wrap.setAttribute('aria-label','链路列表视图');[['runs','按运行'],['session','按会话']].forEach(item=>{const tab=add(wrap,'button','ic-tab'+(active===item[0]?' is-active':''),item[1]);tab.type='button';tab.dataset.traceFocusKey='trace-list:mode:'+item[0];tab.setAttribute('aria-pressed',String(active===item[0]));tab.addEventListener('click',()=>{if(active===item[0])return;captureTracePageInteraction();const environment=active==='session'?nativeSessionTrace.environment:state.traceEnvironment;let reloadRuns=false;if(item[0]==='session')nativeSessionTrace.environment=environment;else{const page=nativeTracePage();reloadRuns=page.environment!==environment;if(state.traceEnvironment!==environment)cancelTracePageLoad();state.traceEnvironment=environment;if(reloadRuns){resetTraceDetailForPage();if(state.overview){state.overview.runTraces=[];state.overview.runTracePage={environment,limit:page.limit,nextCursor:null}}}}traceDetailInteraction.restorePending=true;setView('traces/'+item[0]);if(reloadRuns){const selected=traceInteractionNodes($('nativeTraceContent'),'[data-trace-focus-key]').find(node=>node.dataset.traceFocusKey===tab.dataset.traceFocusKey);if(selected&&selected.focus)selected.focus({preventScroll:true});loadTracePage(true)}})});return wrap}
      function renderNativeTraces(){
        captureTracePageInteraction();const sessionView=state.view==='traces'&&state.viewChild==='session';if(sessionView){ensureNativeSessionTraces();renderNativeSessionTraces();return}
        const root=$('nativeTraceContent');if(!root)return;const host=$('nativeRunTraceHost');if(host&&root.parentElement!==host)host.appendChild(root);root.replaceChildren();if(!state.overview){const loading=make('section','panel trace-loading','正在读取 Agent Run 链路…');loading.setAttribute('role','status');loading.setAttribute('aria-live','polite');root.appendChild(loading);return}
        const all=nativeRunTraces(),page=nativeTracePage();
        const selectedEnvironment=state.traceEnvironment||page.environment;
        if(state.traceRunId&&objectiveTraceLabel(state.traceOutcome))state.traceOutcome='all';
        const served=state.overview.runTracePage;
        if(state.view==='traces'&&!state.tracePageLoading&&!state.tracePageError&&served?.outcomeFilter&&!alertRunDrilldown){
          if(served.available===false)state.tracePageError='trace_unavailable';
          else if(served.outcomeFilter!==traceServerOutcome()){loadTracePage(true);return}
        }
        renderTraceSampleDiagnostics(renderTraceListHeader(root,'runs'),all,selectedEnvironment);
        const workspace=make('div','trace-workspace'+(state.traceDetailLocator?' has-detail':''));const explorer=make('section','panel trace-explorer');const toolbar=make('div','trace-toolbar');const environmentLabel=make('label','trace-environment');add(environmentLabel,'span','','运行环境');const environmentSelect=make('select');environmentSelect.setAttribute('aria-label','筛选运行环境');[['production','生产'],['staging','预发'],['development','开发'],['test','测试']].forEach(option=>{const node=add(environmentSelect,'option','',option[1]);node.value=option[0]});environmentSelect.value=selectedEnvironment;environmentSelect.disabled=state.tracePageLoading;environmentSelect.addEventListener('change',event=>{state.traceEnvironment=event.target.value;loadTracePage(true)});environmentLabel.appendChild(environmentSelect);toolbar.appendChild(environmentLabel);const searchLabel=make('label','trace-search');add(searchLabel,'span','','搜索链路');const search=make('input','search');search.type='search';search.placeholder='任务编号、模型、工具或错误';search.setAttribute('aria-label','搜索链路');search.value=state.traceQuery;search.autocomplete='off';search.setAttribute('aria-controls','nativeTraceResults');searchLabel.appendChild(search);toolbar.appendChild(searchLabel);const filters=make('div','trace-filters');filters.setAttribute('role','group');filters.setAttribute('aria-label','按运行结果筛选');[['all','全部'],['attention','需关注'],['completed','成功'],['error','失败']].forEach(option=>{const button=add(filters,'button','btn '+(state.traceOutcome===option[0]?'active':''),option[1]);button.type='button';button.setAttribute('aria-pressed',String(state.traceOutcome===option[0]));button.dataset.traceFocusKey='run-list:filter:'+option[0];button.addEventListener('click',()=>{const prior=traceServerOutcome();state.traceOutcome=option[0];
        if(prior!==traceServerOutcome()&&state.overview?.runTracePage?.outcomeFilter){cancelTracePageLoad(true);loadTracePage(true)}
        else renderNativeTraces()})});toolbar.appendChild(filters);
        if(objectiveTraceLabel(state.traceOutcome)){
          const cohort=add(toolbar,'div','trace-objective');
          search.placeholder='在已加载的异常任务中查找';
          add(cohort,'strong','',objectiveTraceLabel(state.traceOutcome));
          add(cohort,'span','',state.traceOutcome.startsWith('tools')?'按同账号、环境、任务匹配。工具出错后任务仍可完成。':
            state.traceOutcome.startsWith('slow')?'仅含首字延迟超过阈值的已完成任务，不含合成拨测。':'仅含报错和部分完成的对话。');
          if(typeof window!=='undefined'&&window.matchMedia?.('(min-width:961px)').matches){
            const select=add(cohort,'select','trace-objective-window');
            select.setAttribute('aria-label','切换统计周期，退出当前指标筛选');
            const prompt=add(select,'option','','切换统计周期');
            prompt.value='';prompt.disabled=true;prompt.selected=true;
            for(const [hours,label] of [['2','2 小时'],['24','24 小时'],['168','7 天']]){
              add(select,'option','','全部任务 · 最近 '+label).value=hours;
            }
            select.onchange=()=>leaveObjectiveForWindow(select.value);
          }
          const back=add(cohort,'button','btn','返回服务指标');back.type='button';back.onclick=()=>setView('service-levels');
        }
        traceFilterToggle(toolbar,environmentSelect,search);
        const count=add(toolbar,'span','trace-count','');count.setAttribute('role','status');count.setAttribute('aria-live','off');explorer.appendChild(toolbar);if(!all.length)renderTracePageFailure(explorer);const results=make('div','trace-results');results.id='nativeTraceResults';explorer.appendChild(results);renderTracePagination(explorer);workspace.appendChild(explorer);renderTraceSharedDetail(workspace);root.appendChild(workspace);renderNativeTraceResults(results,count);search.dataset.traceFocusKey='run-list:search';environmentSelect.dataset.traceFocusKey='run-list:environment';search.addEventListener('input',event=>{count.setAttribute('aria-live','polite');state.traceRunId='';state.traceQuery=event.target.value;const loading=refreshTraceSearch();if(!loading)renderNativeTraceResults(results,count)});queueTraceInteractionRestore();
      }
` + OPS_OBSERVABILITY_SCRIPT_NATIVE_SESSIONS;
