import { OPS_OBSERVABILITY_SETTINGS_WORKSPACE_SCRIPT } from './observability-page-settings-workspace.js';
import { OPS_OBSERVABILITY_NOTIFICATION_WORKSPACE_SCRIPT } from './observability-page-notification-workspace.js';

export const OPS_OBSERVABILITY_SCRIPT_B = `
      let ruleEditorSession=0;
      let ruleEvaluationRunning=false;
      function ruleFieldNames(def){return [...new Set([...def.fields,'openAfter','resolveAfter'])]}
      function openEditor(key){
        const def=state.config?.definitions.find(item=>item.key===key),rule=state.config?.rules[key];
        const shell=$('ruleDrawer');if(!def||!rule||!shell)return;
        if(!state.editingKey)state.editorReturnFocus=document.activeElement;
        ruleEditorSession++;
        state.editingKey=key;state.editorDirty=false;
        $('editorTitle').textContent=def.title;
        $('editorSubtitle').textContent=[categoryNames[def.category],dataSourceName(def)].filter(Boolean).join(' · ');
        const root=$('editorBody');root.replaceChildren();root.scrollTop=0;

        const condition=add(root,'section','editor-section');
        add(condition,'h3','','触发条件');
        const fields=add(condition,'div','fields');
        switchField(add(fields,'div','field full'),'editorEnabled','启用这条规则',rule.enabled);
        ruleFieldNames(def).forEach(name=>{
          const input=field(fields,'editor-'+name,editorFieldLabel(def,name),rule[name],'number');
          input.dataset.ruleField=name;
          input.min=['ratePercent','threshold','criticalThreshold'].includes(name)?'0':'1';
        });
        add(condition,'div','expression').id='editorExpression';
        const validationNode=add(condition,'div','feedback');validationNode.id='editorValidation';validationNode.setAttribute('role','status');

        const preview=add(root,'section','editor-section rule-editor-latest');
        add(preview,'h3','','最近一次评估');
        add(preview,'div','live-check').id='editorLiveCheck';
        const evaluation=add(preview,'div','rule-editor-evaluation-actions');
        const test=add(evaluation,'button','btn','重新评估');test.type='button';test.id='testRule';test.disabled=ruleEvaluationRunning;
        test.addEventListener('click',testRule);
        add(evaluation,'span','hint','按已保存的配置运行全量评估');
        const evalFeedback=add(preview,'div','feedback');evalFeedback.id='editorEvaluationFeedback';evalFeedback.setAttribute('role','status');

        const notify=add(root,'details','editor-section rule-editor-secondary');
        add(notify,'summary','','通知渠道');
        const notificationFields=add(notify,'div','fields');
        selectField(notificationFields,'editorChannel','通知渠道',rule.notificationChannel,channelOptionsForEditor(),true);
        add(notify,'div','hint').id='editorChannelWarning';

        const source=add(root,'details','editor-section rule-editor-secondary');
        add(source,'summary','','数据源与规则说明');
        const sourceGrid=add(source,'div','source-grid');
        [['规则键',key],['数据源',dataSourceName(def)],['监测目标',targetName(def)],['评估间隔','60 秒']].forEach(([label,value])=>{
          const cell=add(sourceGrid,'div','source-item');add(cell,'span','',label);add(cell,'strong','',value);
        });
        if(state.config.defaultOnlyRuleKeys?.includes(key))add(source,'p','hint','当前使用 worker 的内置默认值，保存后会写入配置。');
        add(source,'div','expression',def.description);
        add(source,'div','recommendation',recommendationFor(def));

        const refresh=()=>{
          const draft=editorValues(def),validation=validateRuleDraft(def,draft);
          const merged=Object.assign({},rule,draft);
          $('editorExpression').textContent=validation?'':conditionText(def,merged)+' · 连续 '+draft.openAfter+' 次触发，连续 '+draft.resolveAfter+' 次正常后恢复';
          $('editorExpression').hidden=Boolean(validation);
          $('editorChannelWarning').textContent=draft.notificationChannel==='none'?'只评估和记录':channelConfigured(merged)?channelText(merged):'所选渠道尚未配置投递地址。';
          root.querySelectorAll('.invalid').forEach(input=>input.classList.remove('invalid'));
          setFeedback('editorValidation',validation?.message||'',!validation);
          if(validation)$(validation.id)?.classList.add('invalid');
        };
        root.querySelectorAll('input,select').forEach(input=>input.addEventListener('input',()=>{
          state.editorDirty=true;setFeedback('editorFeedback','');setFeedback('editorEvaluationFeedback','');refresh();
        }));
        refresh();updateEditorCheck(def);setFeedback('editorFeedback','');
        shell.classList.add('open');shell.setAttribute('aria-hidden','false');document.body.style.overflow='hidden';
        $('closeEditor')?.focus({preventScroll:true});
      }
      function editorValues(def){
        const values={enabled:$('editorEnabled').checked,notificationChannel:$('editorChannel').value};
        ruleFieldNames(def).forEach(name=>{values[name]=$('editor-'+name).valueAsNumber});
        return values;
      }
      function closeEditor(){
        const shell=$('ruleDrawer');if(!shell?.classList.contains('open'))return;
        const focus=state.editorReturnFocus;
        shell.classList.remove('open');shell.setAttribute('aria-hidden','true');document.body.style.overflow='';
        ruleEditorSession++;state.editingKey=null;state.editorDirty=false;state.editorReturnFocus=null;
        const target=focus?.isConnected&&focus.getClientRects().length?focus:(state.viewSource==='alerts/rules'?$('ruleSearch'):$('refresh'));
        target?.focus({preventScroll:true});
      }
      function bindRuleEditor(){
        const shell=$('ruleDrawer');if(!shell)return;
        $('closeEditor')?.addEventListener('click',closeEditor);
        $('cancelEditor')?.addEventListener('click',closeEditor);
        $('saveRule')?.addEventListener('click',saveRule);
        shell.addEventListener('click',event=>{if(event.target===shell)closeEditor()});
        shell.addEventListener('keydown',event=>{
          if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeEditor();return}
          if(event.key!=='Tab')return;
          const controls=Array.from(shell.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),summary'))
            .filter(node=>node.getClientRects().length);
          const first=controls[0],last=controls[controls.length-1],active=document.activeElement;
          if(event.shiftKey&&active===first){event.preventDefault();last?.focus()}
          if(!event.shiftKey&&active===last){event.preventDefault();first?.focus()}
        });
      }
      async function toggleRule(key,enabled,button){
        if(button?.disabled||!state.config?.rules[key])return false;
        if(button)button.disabled=true;
        try{
          const values=Object.assign({},state.config.rules[key],{enabled});
          const data=await request('/api/ops/observability/config',{method:'PUT',body:JSON.stringify({rules:{[key]:values}})});
          state.config=data.config;renderRules();renderMetrics();renderChannels();
          toast((enabled?'已启用':'已停用')+'告警策略');return true;
        }catch(error){
          toast('修改策略状态失败：'+friendlyError(error.message),false);return false;
        }finally{if(button)button.disabled=false}
      }
      async function testRule(){
        const key=state.editingKey,def=state.config?.definitions.find(item=>item.key===key),button=$('testRule');
        if(!def||!button||ruleEvaluationRunning)return;
        if(state.editorDirty){setFeedback('editorEvaluationFeedback','请先保存修改，再重新评估。',false);return}
        const session=ruleEditorSession,previous=Date.parse(checkStatus(key)?.checkedAt||'')||0;
        const current=()=>session===ruleEditorSession&&state.editingKey===key&&!state.editorDirty;
        ruleEvaluationRunning=true;button.disabled=true;button.textContent='评估中…';
        setFeedback('editorEvaluationFeedback','正在运行评估…');
        try{
          await request('/api/ops/observability/run-checks',{method:'POST',body:'{}'});
          await loadAll(true);
          if(!current())return;
          updateEditorCheck(def);
          const check=checkStatus(key);
          if(check&&Date.parse(check.checkedAt)>previous){
            const status=ruleEvaluationStatus(state.config.rules[key],check);
            setFeedback('editorEvaluationFeedback','已读到新评估 · '+ruleStates[status]);
          }else setFeedback('editorEvaluationFeedback','评估任务已返回，暂未读到此规则的新结果。',false);
        }catch(error){
          if(current())setFeedback('editorEvaluationFeedback','运行评估失败：'+friendlyError(error.message),false);
        }finally{
          ruleEvaluationRunning=false;
          const active=$('testRule');if(active){active.disabled=false;active.textContent='重新评估'}
        }
      }
      async function saveRule(){
        const key=state.editingKey,def=state.config?.definitions.find(item=>item.key===key);
        if(!def)return;
        const values=editorValues(def),validation=validateRuleDraft(def,values),button=$('saveRule');
        if(!button||button.disabled)return;
        if(validation){setFeedback('editorFeedback',validation.message,false);$(validation.id)?.focus();return}
        const session=ruleEditorSession;
        button.disabled=true;setFeedback('editorFeedback','正在保存…');
        try{
          const data=await request('/api/ops/observability/config',{method:'PUT',body:JSON.stringify({rules:{[key]:values}})});
          state.config=data.config;renderRules();renderMetrics();renderChannels();
          if(session===ruleEditorSession){
            if(JSON.stringify(values)===JSON.stringify(editorValues(def)))closeEditor();
            else setFeedback('editorFeedback','已保存提交时的内容，当前修改尚未保存。');
          }
          toast(data.unchanged?'没有改动，配置文件未修改':'告警规则已保存，下一轮评估生效');
        }catch(error){
          if(session===ruleEditorSession)setFeedback('editorFeedback','保存失败：'+friendlyError(error.message),false);
        }finally{button.disabled=false}
      }
${OPS_OBSERVABILITY_NOTIFICATION_WORKSPACE_SCRIPT}
${OPS_OBSERVABILITY_SETTINGS_WORKSPACE_SCRIPT}
      async function loadAll(manual=false){const requestToken=state.overviewLoadRequestToken=(Number(state.overviewLoadRequestToken)||0)+1;const requestedHours=Number(state.overviewHours)||24;const requestedEnvironment=state.traceEnvironment||'production';const requestedTraceRunId=typeof traceRunIdQuery==='function'?traceRunIdQuery():'';const currentRequest=()=>requestToken===state.overviewLoadRequestToken&&requestedHours===(Number(state.overviewHours)||24)&&requestedEnvironment===(state.traceEnvironment||'production')&&(typeof traceRunIdQuery!=='function'||requestedTraceRunId===traceRunIdQuery());const refresh=$('refresh');if(typeof cancelTracePageLoad==='function')cancelTracePageLoad(true);if(manual&&refresh){refresh.disabled=true;refresh.setAttribute('aria-busy','true');refresh.textContent='刷新中…'}const meta=$('pageMeta')||$('fresh');if(meta)meta.textContent=manual?'正在刷新真实巡检与策略数据…':'正在读取真实巡检与策略数据…';if(typeof projectTelemetryState==='function')projectTelemetryState('unknown',manual?'Telemetry 刷新中':'Telemetry 读取中');if(typeof renderInitialLoading==='function')renderInitialLoading();try{if(typeof refreshObsAuthScope==='function'&&!await refreshObsAuthScope())return;if(!currentRequest())return;const actionContextHeaders=Object.assign({},apiHeaders(false),{'X-RDK-Ops-Action':'observability-context'});const objectSelection=state.objectSelection&&state.objectSelection.objectId?state.objectSelection:null;const objectDetailQuery=objectSelection?('?windowMinutes=1440'+(objectSelection.team?'&team='+encodeURIComponent(objectSelection.team):'')+(objectSelection.objectType?'&objectType='+encodeURIComponent(objectSelection.objectType):'')):'?windowMinutes=1440';// 租户只读模式：只拉本租户 overview，平台 config/remediation/actions/objects
      // 域不请求也不渲染，避免 403 模块级降级噪音。
      if(opsTenantMode){const data=await request('/api/ops/observability/overview?hours='+encodeURIComponent(String(requestedHours)));if(!currentRequest())return;state.accessRendered=false;document.querySelector('[data-access-screen]')?.remove();state.overview=readOverviewPayload(data);state.config=null;state.remediation=null;state.actions=null;state.objects=null;state.objectDetail=null;if(typeof applyOverviewSnapshot==='function')applyOverviewSnapshot(state.overview);else if(typeof renderOverview==='function')renderOverview();if(meta)meta.textContent='租户只读视图 · 最近检查 '+when(state.overview.alerting.lastCheckedAt);setView('overview',false);return}
      // SSO 组员模式：只拉本租户 overview（x-rdk-obs-tenant 头由 apiHeaders
      // 带上）；组员/owner 管理界面在租户视图里按需加载。平台 config 等域
      // 不请求，与探针 token 模式同样避免 403 降级噪音。
      if(opsMemberMode){const data=await request('/api/ops/observability/overview?hours='+encodeURIComponent(String(requestedHours)));if(!currentRequest())return;state.accessRendered=false;document.querySelector('[data-access-screen]')?.remove();state.overview=readOverviewPayload(data);state.config=null;state.remediation=null;state.actions=null;state.objects=null;state.objectDetail=null;if(typeof applyOverviewSnapshot==='function')applyOverviewSnapshot(state.overview);else if(typeof renderOverview==='function')renderOverview();if(meta)meta.textContent='组员视图 · '+opsSsoActiveTenant+' · 最近检查 '+when(state.overview.alerting.lastCheckedAt);// 组员可见面：总览 / 租户 / 告警中心（本租户处置）；其余视图回落总览。
      if(!(state.view==='overview'||state.view==='tenants'||(state.view==='alerts'&&(state.viewChild==='center'||state.viewChild==='strategies'))))setView('overview',false);return}const results=await Promise.all([request((typeof traceOverviewPath==='function'?traceOverviewPath(requestedHours):'/api/ops/observability/overview?hours='+encodeURIComponent(String(requestedHours)))+adminTenantQuery()),request('/api/ops/observability/config'),request('/api/ops/observability/remediation').catch(()=>null),(typeof actionLoopReadUnavailable==='function'&&actionLoopReadUnavailable()?Promise.resolve(null):request('/api/ops/observability/actions',{headers:actionContextHeaders}).catch(error=>{if(error.status===403&&state.actionLoop){state.actionLoop.accessDenied=true;state.actionLoop.error=actionLoopFriendlyError(error)}return null})),request('/api/ops/observability/objects?limit=200').catch(()=>null),objectSelection?request('/api/ops/observability/objects/'+encodeURIComponent(objectSelection.objectId)+objectDetailQuery).catch(()=>null):Promise.resolve(null)]);if(!currentRequest())return;state.accessRendered=false;document.querySelector('[data-access-screen]')?.remove();state.overview=readOverviewPayload(results[0]);state.config=results[1].config;state.gatewayReadError=false;if(typeof setRuleWorkspaceReadFailed==='function')setRuleWorkspaceReadFailed(false);state.remediation=results[2]?results[2].remediation:null;state.actions=results[3]?results[3].actions:null;state.objects=results[4]?results[4].objects:null;state.objectDetail=results[5]?results[5].detail:null;if(typeof applyOverviewSnapshot==='function')applyOverviewSnapshot(state.overview);else if(typeof renderOverview==='function')renderOverview();if(meta)meta.textContent=(obsAuthState.me&&obsAuthState.me.admin&&obsActiveTenant()?'租户视角 '+obsActiveTenant()+' · ':'')+'每分钟评估 · 最近检查 '+when(state.overview.alerting.lastCheckedAt)+' · 配置更新 '+when(state.config.updatedAt);if(typeof renderEvolution==='function')renderEvolution();if(typeof renderMetrics==='function')renderMetrics();if(typeof renderObjects==='function')renderObjects();if(typeof renderRules==='function')renderRules();if(typeof renderChannels==='function')renderChannels();if(typeof renderSettings==='function')renderSettings();setView(state.viewSource||state.view,false);if(manual&&state.view==='signals'&&state.viewChild==='metrics'&&typeof refreshSubmittedMetricQuery==='function')refreshSubmittedMetricQuery();if(state.pendingRemediate&&typeof consumePendingRemediate==='function')consumePendingRemediate();if(state.pendingAlertDetail)consumePendingAlertDetail()}catch(error){if(!currentRequest())return;if(typeof updateGatewayReadError==='function')updateGatewayReadError(true);if(error&&error.forbidden){// 403：账号仍在线但权限变了（被移出租户 / 租户停用 / 模块域降级）。
        // 保留已渲染视图，只更新状态与提示；解释性 toast 已由 request() 发出。
        const message=friendlyError(error.message);if(typeof projectTelemetryState==='function')projectTelemetryState('unauthorized');if(meta)meta.textContent='权限已变化：'+message+'，可点击“刷新”重试';if(!state.overview&&typeof renderLoadPanel==='function')renderLoadPanel($('overviewContent'),'权限已变化：'+message,true)}else if(error.message!=='not_authorized'){if(typeof setRuleWorkspaceReadFailed==='function')setRuleWorkspaceReadFailed(true);const message=friendlyError(error.message);if(meta)meta.textContent='刷新失败：'+message+'，可点击“刷新”重试';console.warn('[d-obs] 刷新异常（数据保持上次成功渲染）',error);if(!state.overview){if(typeof projectTelemetryState==='function')projectTelemetryState('error');if(typeof renderInitialError==='function')renderInitialError(error.message);if(typeof renderLoadPanel==='function')renderLoadPanel($('overviewContent'),'加载失败：'+message,true)}else{toast('加载失败：'+message,false)}}}finally{if(requestToken===state.overviewLoadRequestToken&&refresh){refresh.disabled=false;refresh.removeAttribute('aria-busy');refresh.textContent='刷新数据'}}}
`;
