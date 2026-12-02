export const OPS_OBSERVABILITY_RULES_WORKSPACE_STYLE = `
  .rule-workspace{min-width:0;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
  body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/rules"]) .workspace-facts:not(:has(.scope-status:is(.error,.unauthorized))){display:none}
  .rule-workspace-filters{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,176px) minmax(0,152px);align-items:end;gap:8px 12px;padding:12px 14px}
  .rule-workspace-filters label{display:grid;gap:4px;min-width:0;color:var(--muted);font-size:12px}
  .rule-workspace-filters :is(input,select){box-sizing:border-box;width:100%;min-width:0;min-height:38px;padding:6px 9px;border:1px solid var(--line2);border-radius:7px;background:var(--panel);color:var(--text);font:inherit;font-size:13px}
  .rule-workspace-status{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 12px;min-height:20px;padding:0 14px 10px;color:var(--muted);font-size:12px}
  #ruleLastChecked:empty{display:none}
  .rule-workspace-status #clearFilters{padding:0;border:0;background:none;color:var(--green);cursor:pointer;font:inherit}
  .rule-workspace .rule-list-labels,.rule-workspace .rule-list-entry{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(84px,.55fr) minmax(0,1.1fr) auto;gap:8px 14px;align-items:center;min-width:0;padding:10px 14px}
  .rule-list-labels{font-size:12px;color:var(--muted);background:var(--panel2)}
  .rule-list-entry{border-top:1px solid var(--line)}
  .rule-list-entry>*{min-width:0;overflow-wrap:anywhere}
  .rule-list-entry .btn{min-height:34px}
  .rule-list-name{display:block;max-width:100%;padding:0;border:0;background:none;color:var(--text);text-align:left;font:inherit;font-weight:680;cursor:pointer;overflow-wrap:anywhere}
  .rule-list-name:hover{text-decoration:underline;text-underline-offset:3px}
  .rule-list-source,.rule-list-threshold{font-size:12px;line-height:1.45}
  .rule-list-source{display:block;margin-top:3px;color:var(--muted)}
  .rule-list-state{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--muted)}
  .rule-list-state .state-dot{flex:none;margin:0}
  .ops-observability .state-dot.unknown{background:var(--muted);box-shadow:none}
  .rule-list-state[data-status=critical]{color:var(--red);font-weight:680}
  .rule-list-state[data-status=warning]{color:var(--amber,var(--text));font-weight:680}
  .rule-list-threshold{margin:0;color:var(--text)}
  .rule-list-empty{margin:0;padding:18px 14px;border-top:1px solid var(--line);color:var(--muted);font-size:13px}
  .rule-workspace-read{padding:0 14px 10px;color:var(--muted);font-size:12px}
  .rule-workspace-read:empty{display:none}
  #ruleDrawer .drawer-head p,#ruleDrawer .editor-section,#ruleDrawer .live-check{overflow-wrap:anywhere}
  #ruleDrawer .drawer-body{display:flex;flex-direction:column;min-height:0;overflow:auto}
  #ruleDrawer .editor-section{flex:none}
  #ruleDrawer .rule-editor-secondary>summary{cursor:pointer;font-size:13px;font-weight:650}
  #ruleDrawer .rule-editor-secondary[open]>summary{margin-bottom:12px}
  #ruleDrawer .rule-editor-latest{display:grid;gap:8px}
  #ruleDrawer .rule-editor-evaluation-actions{display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap}
  #ruleDrawer .rule-editor-evaluation-actions .hint{margin:0}
  #ruleDrawer .drawer-foot .feedback:empty{display:none}
  @media(max-width:980px){
    .rule-workspace .rule-list-labels{display:none}
    .rule-workspace .rule-list-entry{grid-template-columns:minmax(0,1fr) auto auto;gap:5px 10px}
    .rule-list-threshold{grid-column:1/-1;grid-row:2}
  }
  @media(max-width:720px){
    body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/rules"]){flex-direction:row;justify-content:space-between;gap:8px;margin-bottom:16px}
    body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/rules"]) .page-head-actions{width:auto;align-items:flex-end}
    .rule-workspace-filters{grid-template-columns:repeat(2,minmax(0,1fr));padding:10px 12px}
    .rule-workspace-filters label:first-child{grid-column:1/-1}
    .rule-workspace .rule-list-entry{padding:8px 12px}
    .rule-workspace-status{padding-inline:12px}
    #ruleDrawer .drawer-head,#ruleDrawer .drawer-body{padding:12px}
    #ruleDrawer .editor-section{padding:12px}
    #ruleDrawer .editor-section .fields{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
  }
`;

export const OPS_OBSERVABILITY_RULES_WORKSPACE_SCRIPT = `
      const ruleStates={critical:'严重',warning:'告警中',observing:'观察中',stale:'数据过期',unknown:'待评估',healthy:'正常',disabled:'已停用'};
      const ruleStateOrder=Object.keys(ruleStates);
      const ruleListRows=new Map();
      function ruleEvaluationStatus(rule,check){
        if(!rule.enabled)return 'disabled';
        if(!check||check.status==='disabled'||!Object.prototype.hasOwnProperty.call(ruleStates,check.status))return 'unknown';
        if(rule.updatedAt&&check.checkedAt&&Date.parse(rule.updatedAt)>Date.parse(check.checkedAt))return 'unknown';
        return check.status;
      }
      function ruleMatchesState(status,rule,filter){
        if(filter==='all')return true;
        if(filter==='enabled')return Boolean(rule.enabled);
        if(filter==='firing')return status==='critical'||status==='warning';
        return status===filter;
      }
      function syncRuleFilterControls(){
        const status=$('ruleStateFilter'),type=$('ruleTypeFilter');
        if(status&&status.value!==state.statusFilter)status.value=state.statusFilter;
        if(type&&type.value!==state.category)type.value=state.category;
        const clear=$('clearFilters');if(clear)clear.hidden=!state.search&&state.statusFilter==='all'&&state.category==='all';
      }
      function setRuleWorkspaceReadFailed(failed){
        if(typeof setMetricWorkspaceReadFailed==='function')setMetricWorkspaceReadFailed(failed);
        if(typeof setObjectWorkspaceReadFailed==='function')setObjectWorkspaceReadFailed(failed);
        if(typeof setNotificationWorkspaceReadFailed==='function')setNotificationWorkspaceReadFailed(failed);
        if(typeof setSettingsWorkspaceReadFailed==='function')setSettingsWorkspaceReadFailed(failed);
        const notice=$('ruleReadStatus');if(!notice)return;
        const text=failed&&state.config?'刷新失败 · 当前显示上次读取的策略和评估结果':'';
        if(notice.textContent!==text)notice.textContent=text;
      }
      function bindRuleWorkspace(){
        const search=$('ruleSearch');if(!search)return;
        search.value='';
        search.addEventListener('focus',()=>search.removeAttribute('readonly'),{once:true});
        search.addEventListener('input',()=>{state.search=search.value.trim();renderRules()});
        $('ruleStateFilter')?.addEventListener('change',event=>{state.statusFilter=event.target.value;renderRules()});
        $('ruleTypeFilter')?.addEventListener('change',event=>{state.category=event.target.value;renderRules()});
        $('clearFilters')?.addEventListener('click',()=>{
          search.value='';state.search='';state.statusFilter='all';state.category='all';renderRules();search.focus();
        });
      }
      function makeRuleListRow(key){
        const node=make('article','rule-list-entry');node.dataset.ruleKey=key;node.setAttribute('role','listitem');
        const main=add(node,'div');
        const name=add(main,'button','rule-list-name');name.type='button';
        name.addEventListener('click',()=>{
          const def=state.config?.definitions.find(item=>item.key===key);if(def)openAlertDetail(def);
        });
        const source=add(main,'span','rule-list-source');
        const status=add(node,'div','rule-list-state');
        const dot=add(status,'span','state-dot');dot.setAttribute('aria-hidden','true');
        const label=add(status,'span');
        const threshold=add(node,'p','rule-list-threshold');
        const edit=add(node,'button','btn','编辑');edit.type='button';edit.addEventListener('click',()=>openEditor(key));
        return {node,name,source,status,dot,label,threshold,edit};
      }
      function renderRules(){
        const root=$('rulesList');
        if(!root||!Array.isArray(state.config?.definitions))return;
        const checks=new Map(overviewChecks(state.overview).map(check=>[check.key,check]));
        const rows=state.config.definitions.flatMap(def=>{
          const rule=state.config.rules[def.key];
          return rule?[{def,rule,status:ruleEvaluationStatus(rule,checks.get(def.key))}]:[];
        });
        const triggered=rows.filter(({rule,status})=>ruleMatchesState(status,rule,'firing')).length;
        const badge=$('ruleCount');if(badge){badge.textContent=triggered?String(triggered):'';badge.hidden=!triggered}
        if(typeof setNavGroupAlerts==='function')setNavGroupAlerts(state.overview);
        syncRuleFilterControls();
        const search=state.search.toLowerCase();
        const shown=rows.filter(({def,rule,status})=>
          (state.category==='all'||def.category===state.category)&&ruleMatchesState(status,rule,state.statusFilter)&&
          (!search||[def.title,def.description,def.key,dataSourceName(def)].join(' ').toLowerCase().includes(search))
        ).sort((a,b)=>ruleStateOrder.indexOf(a.status)-ruleStateOrder.indexOf(b.status));
        const summary=$('ruleSummary');
        const total=shown.length===rows.length?rows.length+' 条策略':'显示 '+shown.length+' / '+rows.length+' 条策略';
        if(summary&&summary.textContent!==total)summary.textContent=total;
        const lastChecked=$('ruleLastChecked'),checkedAt=state.overview?.alerting?.lastCheckedAt;
        const recency=checkedAt?'最近巡检 '+when(checkedAt):'等待巡检数据';
        if(lastChecked&&lastChecked.textContent!==recency)lastChecked.textContent=recency;
        const focused=document.activeElement;
        const visible=new Set(shown.map(({def})=>def.key));
        for(const [key,row] of ruleListRows){
          if(!visible.has(key)){row.node.remove();ruleListRows.delete(key)}
        }
        if(!shown.length){
          if(!root.querySelector('.rule-list-empty')){
            root.replaceChildren(make('p','rule-list-empty',rows.length?'没有匹配的告警策略':'暂无告警策略'));
          }
          return;
        }
        if(root.firstElementChild&&!root.firstElementChild.dataset.ruleKey)root.replaceChildren();
        shown.forEach(({def,rule,status},index)=>{
          let row=ruleListRows.get(def.key);
          if(!row){row=makeRuleListRow(def.key);ruleListRows.set(def.key,row)}
          const source=[categoryNames[def.category],dataSourceName(def)].filter(Boolean).join(' · ');
          const threshold=conditionText(def,rule);
          if(row.name.textContent!==def.title){
            row.name.textContent=def.title;row.name.setAttribute('aria-label','查看 '+def.title+' 详情');
            row.edit.setAttribute('aria-label','编辑 '+def.title);
          }
          if(row.source.textContent!==source)row.source.textContent=source;
          if(row.threshold.textContent!==threshold)row.threshold.textContent=threshold;
          if(row.status.dataset.status!==status){
            row.status.dataset.status=status;row.dot.className='state-dot '+status;row.label.textContent=ruleStates[status];
          }
          const position=root.children[index];
          if(position!==row.node)root.insertBefore(row.node,position||null);
        });
        if(focused&&focused!==document.activeElement&&root.contains(focused))focused.focus({preventScroll:true});
      }
`;
