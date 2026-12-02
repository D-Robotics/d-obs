import { OPS_OBSERVABILITY_SETTINGS_WORKSPACE_SCRIPT } from './observability-page-settings-workspace.js';
import { OPS_OBSERVABILITY_NOTIFICATION_WORKSPACE_SCRIPT } from './observability-page-notification-workspace.js';
import { OPS_OBSERVABILITY_LOADER_SCRIPT } from './observability-page-script-loader.js';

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
${OPS_OBSERVABILITY_LOADER_SCRIPT}
`;
