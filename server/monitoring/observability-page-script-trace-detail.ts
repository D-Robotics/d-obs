import { GUIDE_TERMS } from './observability-page-guide-content.js';
import { OPS_RUN_STORY } from './observability-page-run-story.js';
import { OPS_OBSERVABILITY_SCRIPT_TRACE_CONTENT } from './observability-page-script-trace-content.js';

/** Detail layout and waterfall helpers used by the native Agent trace explorer. */
export const OPS_OBSERVABILITY_SCRIPT_TRACE_DETAIL = OPS_RUN_STORY + OPS_OBSERVABILITY_SCRIPT_TRACE_CONTENT + `      function traceFact(parent,label,value){const item=make('div','trace-detail-fact');add(item,'span','',label);add(item,'strong','',value||'—');parent.appendChild(item)}
      function renderTraceDetailHeader(root,detail){const header=make('div','trace-detail-head');const copy=make('div');add(copy,'div','copilot-kicker','运行详情');const title=add(copy,'h3','trace-detail-title',detail&&detail.run&&detail.run.runRef||state.traceDetailRunRef||'运行详情');title.id='nativeTraceDetailTitle';if(alertRunDrilldown){const source=alertRunDrilldown;add(copy,'p','trace-alert-scope',source.objectId+' · '+traceEnvironmentName(source.environment)+' · '+when(source.windowStart)+' → '+when(source.windowEnd))}else add(copy,'p','','按当前账号权限读取，敏感字段已脱敏。');header.appendChild(copy);const actions=make('div','trace-detail-actions');const refresh=add(actions,'button','btn trace-detail-refresh','刷新详情');refresh.type='button';refresh.dataset.traceFocusKey='detail:refresh';refresh.setAttribute('aria-label','刷新当前运行详情');refresh.addEventListener('click',()=>{if(!state.traceDetailController)retryRunObservability()});const close=add(actions,'button','btn trace-detail-close',alertRunDrilldown?'返回告警证据':'关闭');close.type='button';close.dataset.traceFocusKey='detail:close';close.setAttribute('aria-label',alertRunDrilldown?'返回告警证据':'关闭运行详情并返回列表');close.addEventListener('click',closeRunObservability);header.appendChild(actions);root.appendChild(header)}
      function renderTraceRunSummary(root,detail){
        const run=detail.run||{};
        const summary=add(root,'div','trace-run-summary');
        const result=run.outcome?traceOutcomeName(run.outcome):'状态待确认';
        add(summary,'strong','trace-outcome '+traceOutcomeStatus(run.outcome),result);
        if(Number.isFinite(run.elapsedMs))add(summary,'span','','总耗时 '+traceDuration(run.elapsedMs));
        const code=traceText(state.traceDetailOverview?.errorCategory,'',80);
        if(code)add(summary,'span','trace-run-error',code);
      }
      function renderTraceCoverageNotice(root,detail){
        const coverage=detail.coverage||{};
        const stateName=coverage.state||'unavailable';
        const notice=add(root,'section','trace-coverage-notice '+traceCoverageTone(stateName));
        notice.setAttribute('role','group');notice.setAttribute('aria-label','链路覆盖状态');
        const title=add(notice,'div','trace-coverage-title');
        add(title,'strong','',traceCoverageName(stateName));
        const spanCount=Number.isFinite(coverage.spanCount)?fmt(coverage.spanCount):'—';
        const traceCount=Number.isFinite(coverage.traceCount)?fmt(coverage.traceCount):'—';
        add(title,'span','',spanCount+' 个步骤（Span） · '+traceCount+' 个片段');
        const missing=traceList(coverage.missingSegments);
        if(missing.length){
          const box=add(notice,'div','trace-missing');
          add(box,'span','','缺失片段');
          missing.forEach(item=>add(box,'strong','',traceSegmentName(item)));
        }
        const reasons=traceList(coverage.reasonCodes).map(traceReasonName);
        if(detail.run?.producer?.surface==='desktop'&&stateName!=='complete')reasons.push('桌面 Run 的覆盖取决于客户端持续上报');
        const candidates=traceList(detail.unboundCandidates?.spans);
        if(candidates.length)reasons.push(fmt(candidates.length)+' 条未绑定片段仅作线索');
        if(coverage.truncated)reasons.push('已达到展示上限');
        if(reasons.length)add(notice,'p','',reasons.join(' · '));
        const help=add(notice,'details','term-explainer trace-field-help');
        help.dataset.traceDisclosureKey='detail:field-help';
        const trigger=add(help,'summary','','怎么看步骤和记录完整度？');
        trigger.dataset.traceFocusKey='detail:field-help';
        add(help,'p','',${JSON.stringify(GUIDE_TERMS['记录完整度'])});
        add(help,'p','',${JSON.stringify(GUIDE_TERMS['链路编号'])});
        if(stateName==='unavailable'){
          const retry=add(notice,'button','btn','重新读取覆盖状态');retry.type='button';
          retry.dataset.traceFocusKey='detail:coverage-retry';retry.addEventListener('click',retryRunObservability);
        }
      }
      function traceCanInvestigateRdkLogs(){
        return typeof obsAuthState==='object'&&typeof obsScopeBlocked!=='undefined'&&!obsScopeBlocked&&
          !opsMemberMode&&!opsTenantMode&&!adminTenantQuery()&&Boolean(obsAuthState.me?.admin||opsAdminToken);
      }
      function renderTraceRdkFacts(root,grid,run){
        if(!run.deviceModel&&!run.deviceRef)return;
        if(run.deviceModel)traceFact(grid,'设备型号（运行记录）',traceText(run.deviceModel,'—',96));
        if(run.deviceRef)traceFact(grid,'设备引用（运行记录）',traceText(run.deviceRef,'—',96));
        traceFact(grid,'运行时固件 / SDK','未上报');
        if(!traceCanInvestigateRdkLogs())return;
        const action=add(root,'div','trace-detail-fact');add(action,'span','','RDK 日志调查');
        add(action,'p','trace-evidence-empty','采集前请选择已确认的设备。运行记录未绑定 SSH 目标。');
        const button=add(action,'button','btn','打开设备日志调查');button.type='button';button.dataset.traceFocusKey='detail:rdk-logs';
        const notice=add(action,'span');notice.setAttribute('role','status');
        button.addEventListener('click',async()=>{
          if(!traceCanInvestigateRdkLogs()||button.getAttribute('aria-busy')==='true')return;
          const identity=traceDetailIdentityKey();
          const stillCurrent=()=>button.isConnected&&state.traceDetailData?.run===run&&
            traceCanInvestigateRdkLogs()&&identity===traceDetailIdentityKey();
          button.setAttribute('aria-busy','true');
          notice.textContent='正在确认设备日志工作区…';
          try{
            const capabilities=await request('/api/ops/observability/rdk-logs/capabilities');
            if(!stillCurrent())return;
            if(!(Number(capabilities.targetCount)>0)){notice.textContent='设备日志工作区没有可选的已配置目标。';return}
            notice.textContent='';
            setView('devices/logs');
          }catch(error){
            if(stillCurrent())notice.textContent=error.status===403?'当前身份无法打开设备日志调查。':'无法读取日志工作区，请重试。';
          }finally{if(button.isConnected)button.removeAttribute('aria-busy')}
        });
      }
      function renderTraceRunFacts(root,detail){
        const run=detail.run||{},producer=run.producer||{};
        const grid=add(root,'section','trace-detail-facts');grid.setAttribute('aria-label','运行事实');
        traceFact(grid,'开始时间',when(run.startedAt));
        traceFact(grid,'完成时间',when(run.completedAt));
        traceFact(grid,'首字延迟',Number(run.firstTextMs)>0?traceDuration(run.firstTextMs):'—');
        traceFact(grid,'重试 / 工具',fmt(run.retryCount)+' / '+fmt(run.toolCallCount));
        traceFact(grid,'运行环境',traceText(run.environment,'未知',40));
        traceFact(grid,'生产方',[traceClientLabel(producer.surface),producer.studioVersion&&'Studio '+producer.studioVersion,producer.mossVersion&&'Moss '+producer.mossVersion,producer.mocVersion&&'MOC '+producer.mocVersion].filter(Boolean).join(' · '));
        renderTraceRdkFacts(root,grid,run);
      }
      function traceSpanDepth(span,byRef){let depth=0;let current=span;const seen=new Set([span.spanRef]);while(current&&current.parentSpanRef&&depth<12){if(seen.has(current.parentSpanRef))return 0;seen.add(current.parentSpanRef);const parent=byRef.get(current.parentSpanRef);if(!parent)break;depth+=1;current=parent}return depth}
      function traceSpanTone(span){
        if(span.status==='error'||['error','failed','timeout'].includes(span.outcome))return 'critical';
        return ['cancelled','denied','blocked','incomplete'].includes(span.outcome)?'warning':'healthy';
      }
      function traceSpanOutcomeLabel(span){
        if(span.outcome==='timeout')return '超时';
        if(traceSpanTone(span)==='critical')return '失败';
        return ({ok:'成功',cancelled:'已取消',denied:'已拒绝',blocked:'被阻断',incomplete:'未完成',replayed:'已重放',suppressed:'已抑制'})[span.outcome]||traceText(span.outcome,'未知',40);
      }
      function renderTraceSpanAttributes(parent,span,spanKey){const entries=Object.entries(span&&span.attributes||{}).slice(0,16);if(!entries.length)return;const details=make('details','trace-span-attributes');details.dataset.traceDisclosureKey='attributes:'+(spanKey||span.spanRef||'unknown');const summary=make('summary','','安全属性 · '+entries.length);details.appendChild(summary);const grid=make('div','trace-attribute-grid');entries.forEach(entry=>{const item=make('div');add(item,'span','',traceText(entry[0],'属性',80));add(item,'strong','',traceText(entry[1],'—',160));grid.appendChild(item)});details.appendChild(grid);parent.appendChild(details)}
      function renderTraceFragment(group,index,groupCount){
        const fragment=make('section','trace-fragment');
        const header=add(fragment,'div','trace-fragment-head');
        const copy=add(header,'div');
        const spans=traceList(group.spans).slice().sort((a,b)=>(Number(a.startOffsetMs)||0)-(Number(b.startOffsetMs)||0)||String(a.spanRef||'').localeCompare(String(b.spanRef||'')));
        add(copy,'strong','',groupCount>1?'片段 '+(index+1):'时间线');
        add(copy,'span','',traceText(group.traceRef,'安全 trace 引用',80)+' · '+fmt(spans.length)+' 个 span · '+traceDuration(group.durationMs));
        const integrity=traceList(group.integrity);
        if(integrity.length){
          const warning=add(fragment,'div','trace-integrity','检测到链路完整性漂移');
          integrity.slice(0,12).forEach(issue=>add(warning,'span','',traceReasonName(issue.code==='orphan_parent'?'invalid_parent':issue.code)));
        }
        if(!spans.length){
          add(fragment,'div','trace-waterfall-empty','该片段没有可展示的 span。');
          return {fragment,rows:[]};
        }
        const total=Math.max(1,Number(group.durationMs)||Math.max(...spans.map(span=>(Number(span.startOffsetMs)||0)+(Number(span.durationMs)||0)),1));
        const byRef=new Map(spans.map(span=>[span.spanRef,span]));
        const list=add(fragment,'div','trace-waterfall');
        const rows=spans.map(span=>{
          const tone=traceSpanTone(span);
          const row=add(list,'article','trace-span-row '+tone+(span.orphan?' orphan':''));
          const key=group.traceRef&&span.spanRef?JSON.stringify([group.traceRef,span.spanRef]):'';
          if(key){
            row.tabIndex=-1;row.dataset.traceFocusKey='detail:span:'+key;
          }
          const label=add(row,'div','trace-span-label');
          label.style.paddingLeft=String(Math.min(6,traceSpanDepth(span,byRef))*12)+'px';
          const top=add(label,'div');
          const name=traceText(span.name,'未命名 span',100);
          add(top,'strong','',name);
          add(top,'span','trace-span-outcome '+tone,traceSpanOutcomeLabel(span));
          add(label,'small','',[traceSegmentName(span.sourceSegment),span.service?.name,span.mocVersion?'MOC '+span.mocVersion:null,span.orphan?'父节点缺失':null].filter(Boolean).join(' · '));
          const track=add(row,'div','trace-span-track');
          const bar=add(track,'span','trace-span-bar '+tone);
          const start=Math.max(0,Number(span.startOffsetMs)||0);
          const duration=Math.max(0,Number(span.durationMs)||0);
          const left=Math.min(100,start/total*100);
          bar.style.left=left.toFixed(3)+'%';
          bar.style.width=Math.min(100-left,Math.max(1.2,duration/total*100)).toFixed(3)+'%';
          bar.setAttribute('aria-label','起点 '+traceDuration(span.startOffsetMs)+'，持续 '+traceDuration(span.durationMs));
          add(track,'small','',traceDuration(span.durationMs));
          renderTraceSpanContent(row,span);
          renderTraceSpanAttributes(row,span,String(group.traceRef||'')+':'+String(span.spanRef||''));
          return {row,span,key,name,tone};
        });
        return {fragment,rows};
      }
      function renderTraceCandidateSpans(parent,detail){const spans=traceList(detail&&detail.unboundCandidates&&detail.unboundCandidates.spans);if(!spans.length)return;const block=make('div','trace-candidates');const head=make('div','trace-section-head');add(head,'h4','','未绑定片段（软关联线索）');add(head,'span','','按账号归属+时间窗关联，不作为权威链路证据');block.appendChild(head);const hint=make('div','trace-waterfall-empty');add(hint,'span','','客户端片段已上报但 run-start 绑定失败（如 invalid_run_start），未能挂载到本运行；以下为同期同归属的未绑定片段，仅作排查线索，不做时序回填。');block.appendChild(hint);const list=make('div','trace-waterfall');spans.slice(0,12).forEach(span=>{const row=make('article','trace-span-row warning');const label=make('div','trace-span-label');const top=make('div');add(top,'strong','',traceText(span.name,'未命名 span',100));add(top,'span','trace-span-outcome warning',span.propagationReason?traceText(span.propagationReason,'',40):'未绑定');label.appendChild(top);add(label,'small','',[traceText(span.serviceName,'',80),Number(span.startOffsetMs)?'起点 +'+traceDuration(span.startOffsetMs):null,span.durationMs!=null?traceDuration(span.durationMs):null,span.clientOperationId?'操作 '+traceText(span.clientOperationId,'',26):null].filter(Boolean).join(' · '));row.appendChild(label);list.appendChild(row)});block.appendChild(list);parent.appendChild(block);return block}
      function buildTraceWaterfalls(detail,preferences={only:false,selected:''}){
        const traces=traceList(detail.traces);
        const section=make('details','trace-detail-section trace-detail-disclosure trace-waterfall-section');
        section.dataset.traceDisclosureKey='detail:waterfalls';
        const head=add(section,'summary','trace-section-head');
        add(head,'strong','','调用瀑布');
        const groups=traces.map((group,index)=>renderTraceFragment(group,index,traces.length));
        const entries=groups.flatMap(group=>group.rows);
        const issues=groups.flatMap(group=>{
          const rows=group.rows.filter(item=>item.tone!=='healthy');
          const parents=new Set(rows.map(item=>item.span.parentSpanRef).filter(Boolean));
          return rows.map(item=>({...item,hasIssueChild:parents.has(item.span.spanRef)}));
        }).sort((a,b)=>Number(b.tone==='critical')-Number(a.tone==='critical')||Number(a.hasIssueChild)-Number(b.hasIssueChild));
        add(head,'span','',fmt(entries.length)+' 个 span · '+fmt(traces.length)+' 个片段');
        let filter,filteredCount;
        if(issues.length){
          const toolbar=add(section,'div','trace-waterfall-toolbar');
          filter=add(toolbar,'button','btn','仅看异常步骤');filter.type='button';
          filter.dataset.traceFocusKey='detail:waterfall-filter';
          filteredCount=add(toolbar,'span','trace-waterfall-count');filteredCount.setAttribute('role','status');
          filter.addEventListener('click',()=>{preferences.only=!preferences.only;applyFilter()});
        }else preferences.only=false;
        if(preferences.selected&&!issues.some(item=>item.key===preferences.selected))preferences.selected='';
        if(!traces.length&&!traceList(detail.unboundCandidates?.spans).length){
          const empty=add(section,'div','trace-waterfall-empty');
          add(empty,'strong','','没有可展示的 span');
          add(empty,'span','',detail.coverage?.state==='summary_only'?'该运行仅保留摘要。':'当前查询没有返回详细片段。');
        }
        groups.forEach(group=>section.appendChild(group.fragment));
        const candidates=renderTraceCandidateSpans(section,detail);
        function applyFilter(){
          if(filter){
            filter.setAttribute('aria-pressed',String(preferences.only));
            filteredCount.textContent=preferences.only?fmt(issues.length)+' / '+fmt(entries.length)+' 个 span':fmt(entries.length)+' 个 span';
          }
          groups.forEach(group=>{
            group.fragment.hidden=preferences.only&&!group.rows.some(item=>item.tone!=='healthy');
            group.rows.forEach(item=>{
              item.row.hidden=preferences.only&&item.tone==='healthy';
              if(item.key&&item.key===preferences.selected)item.row.setAttribute('aria-current','true');
              else if(item.row.getAttribute('aria-current')==='true')item.row.removeAttribute('aria-current');
            });
          });
          if(candidates)candidates.hidden=Boolean(preferences.only);
        }
        function reveal(target){
          section.open=true;applyFilter();
          target?.focus?.({preventScroll:true});
          const panel=traceInteractionNodes(section.parentElement?.parentElement,'.trace-detail-head')[0];
          if(panel&&target?.getBoundingClientRect){
            const scroller=panel.parentElement;
            scroller.scrollTop+=target.getBoundingClientRect().top-panel.getBoundingClientRect().bottom-12;
          }
        }
        applyFilter();
        return {
          section,issues,groups,
          showAll(){preferences.only=false;preferences.selected='';reveal(head)},
          showIssue(item){preferences.selected=item.key;reveal(item.row)},
          showAllIssues(){preferences.only=true;reveal(filter)},
        };
      }
      function renderTraceIssues(root,detail,waterfall){
        const issues=waterfall.issues;
        if(!issues.length){
          if(['error','failed','timeout','partial','completed_partial','degraded','cancelled'].includes(detail.run?.outcome)){
            add(root,'p','trace-no-issues','已采集的链路中暂无可定位的异常步骤。');
          }
          return;
        }
        const section=add(root,'section','trace-issue-summary');
        add(section,'h4','','异常步骤');
        const list=add(section,'ul','trace-issue-list');
        issues.slice(0,3).forEach(item=>{
          const row=add(list,'li');
          const label=traceSpanOutcomeLabel(item.span);
          if(!item.key){add(row,'span','',item.name+' · '+label);return}
          const button=add(row,'button','trace-issue-jump');
          button.type='button';button.dataset.traceFocusKey='detail:issue:'+item.key;
          add(button,'strong','',item.name);
          add(button,'span','trace-span-outcome '+item.tone,label);
          const service=traceText(item.span.service?.name,'',80);
          add(button,'small','',[service,traceDuration(item.span.durationMs)].filter(Boolean).join(' · '));
          button.addEventListener('click',()=>waterfall.showIssue(item));
        });
        if(issues.length>3){
          const all=add(section,'button','btn trace-issues-all','查看全部 '+fmt(issues.length)+' 个异常步骤');
          all.type='button';all.dataset.traceFocusKey='detail:issues-all';
          all.addEventListener('click',()=>waterfall.showAllIssues());
        }
      }
      function traceEvidenceSourceName(value){return ({run_fact:'运行事实',run_summary:'Run 摘要',ops_event:'运维事件',product_event:'产品事件'})[String(value||'')]||'关联证据'}
      function traceAvailabilityName(value){return ({available:'可用',missing:'未发现',unavailable:'暂不可用',unsupported:'不支持'})[String(value||'')]||'未知'}
`;
