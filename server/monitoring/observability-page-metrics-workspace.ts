export const OPS_OBSERVABILITY_METRICS_WORKSPACE_STYLE = `
  body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/metrics"]) .workspace-facts:not(:has(.scope-status:is(.error,.unauthorized))){display:none}
  .metric-workspace{min-width:0;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
  .metric-workspace-summary,.metric-workspace-read{margin:0;padding:12px 14px;color:var(--muted);font-size:12px}
  .metric-workspace-read{padding-top:0;color:var(--amber,var(--text))}
  .metric-workspace-read:empty{display:none}
  .metric-entry{border-top:1px solid var(--line);min-width:0}
  .metric-entry summary{display:grid;grid-template-columns:minmax(0,1fr) minmax(84px,120px) 16px;align-items:center;gap:10px 16px;padding:12px 14px;cursor:pointer;list-style:none}
  .metric-entry summary::-webkit-details-marker{display:none}
  .metric-entry summary::after{content:'⌄';color:var(--muted);text-align:center}
  .metric-entry details[open]>summary::after{content:'⌃'}
  .metric-entry summary:hover{background:var(--panel2)}
  .metric-entry summary>*{min-width:0;overflow-wrap:anywhere}
  .metric-entry-name{display:block;font-size:13px;font-weight:680}
  .metric-entry-source{display:block;margin-top:3px;font-size:12px;color:var(--muted)}
  .metric-entry-state{display:flex;align-items:center;gap:7px;color:var(--muted);font-size:12px}
  .metric-entry-state .state-dot{flex:none;margin:0}
  .metric-entry-state[data-status=critical]{color:var(--red);font-weight:680}
  .metric-entry-state[data-status=warning]{color:var(--amber,var(--text));font-weight:680}
  .metric-entry-body{padding:2px 14px 14px;font-size:13px;overflow-wrap:anywhere}
  .metric-entry-body>p{margin:0 0 12px;color:var(--muted);line-height:1.6}
  .metric-entry-body dl{display:grid;grid-template-columns:100px minmax(0,1fr);gap:7px 12px;margin:0 0 14px;line-height:1.5}
  .metric-entry-body dt{color:var(--muted)}
  .metric-entry-body dd{margin:0}
  .metric-entry-body .btn{min-height:34px}
  .metric-workspace-empty{margin:0;padding:16px 14px;border-top:1px solid var(--line);color:var(--muted);font-size:13px}
  @media(max-width:720px){
    body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/metrics"]){flex-direction:row;justify-content:space-between;gap:8px;margin-bottom:16px}
    body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/metrics"]) .page-head-actions{width:auto;align-items:flex-end}
    .metric-entry summary{grid-template-columns:minmax(0,1fr) auto 12px;gap:8px;padding:12px}
    .metric-entry-body{padding-inline:12px}
    .metric-entry-body dl{grid-template-columns:76px minmax(0,1fr);gap:7px 10px}
    .metric-workspace-summary,.metric-workspace-read{padding-inline:12px}
  }
`;

export const OPS_OBSERVABILITY_METRICS_WORKSPACE_SCRIPT = `
      const metricWorkspaceRows=new Map();
      let metricWorkspaceReadFailed=false;
      function setMetricWorkspaceReadFailed(failed){
        metricWorkspaceReadFailed=failed;
        const notice=$('metricReadStatus');
        if(notice)notice.textContent=failed&&state.config?'刷新失败 · 当前显示上次读取的指标和评估结果':'';
      }
      function makeMetricWorkspaceRow(key){
        const node=make('article','metric-entry');node.dataset.metricKey=key;node.setAttribute('role','listitem');
        const details=add(node,'details');
        const summary=add(details,'summary');
        const main=add(summary,'span');
        const name=add(main,'span','metric-entry-name'),source=add(main,'span','metric-entry-source');
        const status=add(summary,'span','metric-entry-state');
        const dot=add(status,'span','state-dot');dot.setAttribute('aria-hidden','true');
        const label=add(status,'span');
        const body=add(details,'div','metric-entry-body'),description=add(body,'p');
        const facts=add(body,'dl'),values={};
        [['key','规则键'],['condition','预警条件'],['critical','严重条件'],['window','统计范围'],['checked','最近评估']].forEach(([key,title])=>{
          add(facts,'dt','',title);values[key]=add(facts,'dd');
        });
        const edit=add(body,'button','btn','编辑阈值');edit.type='button';edit.addEventListener('click',()=>openEditor(key));
        return {node,details,summary,name,source,status,dot,label,description,values,edit};
      }
      function metricStatisticsWindow(def,rule){
        if(def.key==='north-star-skill-hit-rate')return '近 7 天 skill_matched 样本';
        if(def.key==='north-star-ai-human-consistency')return '全部已完成 AI 与人工裁决的审核样本';
        if(def.key==='north-star-retention-d1'||def.key==='north-star-first-success-rate')return '近 30 天注册账号 cohort';
        if(def.key==='slo-error-budget-burn')return '1 小时 / 6 小时错误预算';
        if(def.key==='otlp-trace-freshness')return '最近一次 span 落库距今的分钟数';
        return rule.windowMinutes?rule.windowMinutes+' 分钟':'每 60 秒评估';
      }
      function renderMetrics(){
        const root=$('metricsContent');if(!root||!Array.isArray(state.config?.definitions))return;
        let panel=root.querySelector('.metric-workspace');
        if(!panel){
          metricWorkspaceRows.clear();panel=make('section','metric-workspace');
          const summary=add(panel,'p','metric-workspace-summary');summary.id='metricWorkspaceSummary';
          const notice=add(panel,'p','metric-workspace-read');notice.id='metricReadStatus';notice.setAttribute('role','status');
          const list=add(panel,'div');list.id='metricWorkspaceList';list.setAttribute('role','list');list.setAttribute('aria-label','指标与评估状态');
          root.replaceChildren(panel);
        }
        const rows=state.config.definitions.filter(def=>def.category==='metric').map(def=>{
          const rule=state.config.rules[def.key],check=checkStatus(def.key);
          return {def,rule,check,status:rule?ruleEvaluationStatus(rule,check):'unknown'};
        }).sort((a,b)=>ruleStateOrder.indexOf(a.status)-ruleStateOrder.indexOf(b.status));
        const badge=$('metricCount');if(badge){badge.textContent='';badge.hidden=true}
        const summary=$('metricWorkspaceSummary'),copy=rows.length+' 项指标 · 按评估状态排序';
        if(summary.textContent!==copy)summary.textContent=copy;
        setMetricWorkspaceReadFailed(metricWorkspaceReadFailed);
        const list=$('metricWorkspaceList'),visible=new Set(rows.map(({def})=>def.key)),focused=document.activeElement;
        for(const [key,row] of metricWorkspaceRows)if(!visible.has(key)){row.node.remove();metricWorkspaceRows.delete(key)}
        if(!rows.length){list.replaceChildren(make('p','metric-workspace-empty','暂无指标定义'));return}
        if(list.firstElementChild&&!list.firstElementChild.dataset.metricKey)list.replaceChildren();
        const update=(node,value)=>{if(node.textContent!==value)node.textContent=value};
        rows.forEach(({def,rule,check,status},index)=>{
          let row=metricWorkspaceRows.get(def.key);if(!row){row=makeMetricWorkspaceRow(def.key);metricWorkspaceRows.set(def.key,row)}
          update(row.name,def.title);update(row.source,dataSourceName(def));update(row.description,def.description||'暂无数据源说明');
          row.summary.setAttribute('aria-label',def.title+'，'+ruleStates[status]+'，展开阈值与说明');
          row.status.dataset.status=status;row.dot.className='state-dot '+status;update(row.label,ruleStates[status]);
          update(row.values.key,def.key);update(row.values.condition,rule?conditionText(def,rule):'尚未取得规则配置');
          update(row.values.critical,rule?criticalText(def,rule):'尚未取得规则配置');
          update(row.values.window,rule?metricStatisticsWindow(def,rule):'尚未取得规则配置');
          update(row.values.checked,check?.checkedAt?when(check.checkedAt):'等待首次评估');
          row.edit.hidden=!rule;row.edit.setAttribute('aria-label','编辑 '+def.title+' 阈值');
          if(list.children[index]!==row.node)list.insertBefore(row.node,list.children[index]||null);
        });
        if(focused&&focused!==document.activeElement&&list.contains(focused))focused.focus({preventScroll:true});
      }
`;
