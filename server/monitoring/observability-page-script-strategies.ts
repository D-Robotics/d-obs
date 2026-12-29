import { ACCOUNT_DIAGNOSTICS_SCRIPT } from './observability-page-account-diagnostics.js';
import { OPS_OBSERVABILITY_SILENCE_SCRIPT } from './observability-page-silence-workspace.js';

export const OPS_OBSERVABILITY_STRATEGIES_STYLE = `
  .strategy-workspace{min-width:0}
  .strategy-workspace-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px;font-size:12px;color:var(--muted)}
  #strategyListNotice:not(:empty){margin-bottom:12px}
  #strategyList{min-width:0;border-top:1px solid var(--line)}
  .strategy-item{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:start;gap:8px 16px;padding:14px 0;border-bottom:1px solid var(--line)}
  .strategy-item>*{min-width:0;overflow-wrap:anywhere}
  .strategy-item-name{display:block;padding:0;border:0;background:none;text-align:left;cursor:pointer;color:var(--text);font:inherit;font-weight:650;overflow-wrap:anywhere}
  .strategy-item-name:hover{text-decoration:underline;text-underline-offset:3px}
  .strategy-item p{margin:4px 0 0;color:var(--muted);font-size:12px;line-height:1.6}
  .strategy-item-state{font-size:12px;color:var(--text);padding:7px 0}
  .strategy-item-actions{display:flex;align-items:center;gap:6px}
  .strategy-item-actions .btn{min-height:34px}
  .strategy-item-more{position:relative}
  .strategy-item-more summary{list-style:none;cursor:pointer;border:1px solid var(--line);border-radius:7px;padding:6px 10px;color:var(--muted);font-size:12px}
  .strategy-item-menu{position:absolute;top:100%;right:0;z-index:8;display:grid;gap:4px;min-width:140px;padding:7px;background:var(--panel);border:1px solid var(--line);border-radius:7px;box-shadow:var(--shadow)}
  .strategy-item-more:not([open]) .strategy-item-menu{display:none}
  .strategy-item-menu .btn{text-align:left;white-space:nowrap}
  .strategy-list-empty{padding:18px 0;font-size:13px;color:var(--muted)}
  #strategyDrawer .drawer-body{display:flex;flex-direction:column;gap:12px;min-height:0;overflow:auto}
  #strategyDrawer .editor-section{flex:none}
  #strategyDrawer .drawer-head h2{overflow-wrap:anywhere}
  #strategyDrawer .drawer-foot{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px 12px;flex-wrap:wrap}
  #strategyDrawer .drawer-foot .feedback{flex:1 1 240px;overflow-wrap:anywhere;font-size:12px}
  #strategyDrawer .drawer-foot .feedback:empty{display:none}
  #strategyDrawer .strategy-rule-card{border:1px solid var(--line);border-radius:8px;padding:12px;margin-bottom:10px}
  .strategy-rule-header{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
  .strategy-rule-header h3{margin:0;font-size:14px}
  .strategy-rule-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 12px}
  .strategy-rule-fields .field.full{grid-column:1/-1}
  #strategyDrawer textarea{min-height:88px;resize:vertical;font-family:ui-monospace,monospace;overflow-wrap:anywhere}
  #strategyDrawer .strategy-rule-advanced{margin-top:12px}
  #strategyDrawer details>summary{cursor:pointer;color:var(--text);font-size:13px}
  #strategyDrawer details[open]>summary{margin-bottom:10px}
  #strategyDrawer .strategy-rule-advanced .fields{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
  #strategyDrawer .field>:is(input,select,textarea){width:100%;min-width:0;box-sizing:border-box}
  #strategyDrawer :is(input,select,textarea):disabled{opacity:1;color:var(--muted)}
  @media(max-width:720px){
    .strategy-item{grid-template-columns:minmax(0,1fr) auto;gap:5px 12px}
    .strategy-item-state{grid-column:1;grid-row:2;padding:0}
    .strategy-item-actions{grid-column:2;grid-row:1/3}
    #strategyDrawer .drawer-body,#strategyDrawer .editor-section{padding:12px}
    #strategyDrawer .fields{grid-template-columns:repeat(2,minmax(0,1fr))}
  }
`;

export const OPS_OBSERVABILITY_SCRIPT_STRATEGIES = `
      let strategyListData=null;
      let strategyDraft=null;
      let strategyEditingId=null;
      let strategyDrawerShell=null;
      let strategyScope='';
      let strategyListRevision=0;
      let strategyListRead=null;
      let strategyListAttemptedAt=0;
      let strategyListError='';
      let strategySaving=null;
      let strategyEditorIdentity=null;
      let strategyEditorWritable=false;
      const strategyRows=new Map();
      const strategyPending=new Set();
      const STRATEGY_DURATION_OPTIONS=[[0,'立即'],[60,'连续 1 分钟'],[120,'连续 2 分钟'],[180,'连续 3 分钟'],[300,'连续 5 分钟'],[600,'连续 10 分钟'],[900,'连续 15 分钟'],[1800,'连续 30 分钟'],[3600,'连续 1 小时']];
      const STRATEGY_COMPARATOR_OPTIONS=[['gt','大于 >'],['gte','大于等于 ≥'],['lt','小于 <'],['lte','小于等于 ≤'],['eq','等于 ='],['ne','不等于 ≠']];
      function strategyIdentity(){return JSON.stringify([obsScopeVersion,obsAuthScopeKey(obsAuthState.me),obsActiveTenant(),adminTenantQuery(),opsAdminToken,opsTenantToken])}
      function strategyReadAvailable(){return !obsScopeBlocked&&Boolean(obsAuthState.me?.user||opsAdminToken||state.config)}
      function strategyCurrent(id){return strategyListData?.strategies.find(item=>item.id===id)}
      function strategyListEntryValid(item){return item&&typeof item.id==='string'&&typeof item.name==='string'&&typeof item.enabled==='boolean'&&Array.isArray(item.rules)&&item.rules.length>0}
      function strategyCanWrite(strategy){
        if(!strategyListData?.canWrite||strategyScope!==strategyIdentity()||obsScopeBlocked)return false;
        return !strategy||Boolean(obsAuthState.me?.admin||opsAdminToken||strategy.tenantId===obsActiveTenant());
      }
      function syncStrategyScope(){
        const identity=strategyIdentity();
        if(strategyScope&&strategyScope!==identity){
          strategyListRevision++;strategyListRead=null;strategyListAttemptedAt=0;strategyListData=null;strategyListError='';strategySaving=null;
          strategyPending.clear();strategyRows.clear();$('strategyList')?.replaceChildren();
          closeStrategyEditor();
        }
        strategyScope=identity;return identity;
      }
      function strategyListFeedback(message,retry){
        const target=$('strategyListNotice');if(!target)return;
        target.replaceChildren();if(message)add(target,'span','',message);
        if(retry){const button=add(target,'button','btn','重试');button.type='button';button.addEventListener('click',()=>loadStrategyList(true))}
      }
      function closeStrategyMenus(exceptId=null){
        for(const [id,row] of strategyRows){
          if(id===exceptId||!row.more.open)continue;
          const focused=row.more.contains(document.activeElement);
          row.more.open=false;
          if(focused)row.summary.focus({preventScroll:true});
        }
      }
      function consumePendingStrategy(){
        const id=state.pendingStrategyId;
        if(!id||!strategyListData)return;
        state.pendingStrategyId=null;
        const target=strategyCurrent(id);
        if(target)openStrategyEditor(target);
        else toast('未找到对应自定义策略，已定位到策略列表',false);
      }
      async function loadStrategyList(force=false){
        const root=$('strategyList');if(!root||!strategyReadAvailable())return;
        const identity=syncStrategyScope();
        if(state.pendingStrategyId&&strategyListData&&!strategyListRead)consumePendingStrategy();
        if(strategyListRead||strategyPending.size||strategySaving||(!force&&Date.now()-strategyListAttemptedAt<1000))return;
        strategyListAttemptedAt=Date.now();
        const revision=++strategyListRevision,read={};strategyListRead=read;
        const current=()=>revision===strategyListRevision&&identity===strategyIdentity()&&!obsScopeBlocked;
        strategyListError='';root.setAttribute('aria-busy','true');
        strategyListFeedback(strategyListData?'正在刷新 · 下方显示上次读取的策略':'正在读取策略…');
        try{
          const data=await request('/api/ops/observability/strategies'+(adminTenantQuery()?'?'+adminTenantQuery().slice(1):''));
          if(!current())return;
          if(!Array.isArray(data.strategies)||!data.strategies.every(strategyListEntryValid)||typeof data.canWrite!=='boolean')throw new Error('invalid_strategy_list');
          strategyListData=data;strategyListFeedback('');
          if(strategyDraft&&((strategyEditingId&&!strategyCurrent(strategyEditingId))||(strategyEditorWritable&&!strategyCanWrite(strategyCurrent(strategyEditingId)))))closeStrategyEditor();
          if(state.pendingStrategyId)consumePendingStrategy();
        }catch(error){
          if(!current())return;
          const forbidden=error.status===403;
          if(forbidden){strategyListData=null;closeStrategyEditor()}
          strategyListError=forbidden?'当前身份没有读取策略的权限':'策略读取失败';
          strategyListFeedback(strategyListError+(strategyListData?' · 下方显示上次读取的策略':''),!forbidden);
        }finally{
          if(strategyListRead===read)strategyListRead=null;
          if(current()){root.removeAttribute('aria-busy');renderStrategyList()}
        }
      }
      function makeStrategyListItem(id){
        const node=make('article','strategy-item');node.dataset.strategyId=id;node.setAttribute('role','listitem');
        const main=add(node,'div');
        const name=add(main,'button','strategy-item-name');name.type='button';
        name.addEventListener('click',()=>{const strategy=strategyCurrent(id);if(strategy)openStrategyEditor(strategy)});
        const meta=add(main,'p');
        const enabled=add(node,'span','strategy-item-state');
        const actions=add(node,'div','strategy-item-actions');
        const edit=add(actions,'button','btn');edit.type='button';edit.addEventListener('click',()=>{const strategy=strategyCurrent(id);if(strategy)openStrategyEditor(strategy)});
        const more=add(actions,'details','strategy-item-more');const summary=add(more,'summary','','更多');
        more.addEventListener('toggle',()=>{if(more.open)closeStrategyMenus(id)});
        const menu=add(more,'div','strategy-item-menu');
        const toggle=add(menu,'button','btn');toggle.type='button';toggle.addEventListener('click',()=>toggleStrategyEnabled(strategyCurrent(id),toggle));
        const remove=add(menu,'button','btn','删除');remove.type='button';remove.addEventListener('click',()=>deleteStrategyAction(strategyCurrent(id)));
        return {node,name,meta,enabled,edit,more,summary,toggle,remove};
      }
      function renderStrategyList(){
        const root=$('strategyList');if(!root)return;
        const list=strategyListData?.strategies||[],create=$('strategyCreateBtn'),summary=$('strategyListSummary');
        if(create)create.hidden=!strategyCanWrite();
        if(summary)summary.textContent=strategyListData?list.length+' 条策略':'';
        const visible=new Set(list.map(item=>item.id));
        for(const [id,row] of strategyRows){if(!visible.has(id)){row.node.remove();strategyRows.delete(id)}}
        if(!list.length){
          if(strategyListData){root.replaceChildren(make('p','strategy-list-empty','当前视角没有自定义策略'))}
          else root.replaceChildren();
          return;
        }
        if(root.firstElementChild&&!root.firstElementChild.dataset.strategyId)root.replaceChildren();
        const focus=document.activeElement;
        list.forEach((strategy,index)=>{
          let row=strategyRows.get(strategy.id);
          if(!row){row=makeStrategyListItem(strategy.id);strategyRows.set(strategy.id,row)}
          const writable=strategyCanWrite(strategy),busy=strategyPending.has(strategy.id);
          row.name.textContent=strategy.name;row.name.setAttribute('aria-label','查看 '+strategy.name);
          const scope=strategy.tenantId==='platform'?'公共':strategy.tenantId;
          row.meta.textContent=[scope,strategy.rules.length+' 个条件',strategy.description].filter(Boolean).join(' · ');
          row.enabled.textContent=strategy.enabled?'已启用':'已停用';
          row.edit.textContent=writable?'编辑':'查看';row.edit.setAttribute('aria-label',(writable?'编辑 ':'查看策略 ')+strategy.name);
          row.edit.disabled=busy;
          row.more.hidden=!writable;row.summary.setAttribute('aria-label','更多操作 '+strategy.name);
          row.toggle.textContent=strategy.enabled?'停用':'启用';row.toggle.disabled=busy;
          row.remove.disabled=busy;
          if(root.children[index]!==row.node)root.insertBefore(row.node,root.children[index]||null);
        });
        if(focus&&focus!==document.activeElement&&root.contains(focus))focus.focus({preventScroll:true});
      }
      function strategyChannelOptions(){
        const options=[['default','继承默认渠道']];
        const channels=state.config?.notification?.channels||[];
        channels.forEach(item=>options.push([item.channel,channelLabel(item.channel)]));
        if(options.length<2)options.push(['feishu','飞书机器人'],['dingtalk','钉钉机器人'],['wecom','企业微信'],['slack','Slack'],['telegram','Telegram'],['webhook','通用 Webhook']);
        options.push(['none','不发送，仅记录']);return options;
      }
      function emptyStrategyRule(){return {query:'',durationSeconds:300,comparator:'gt',threshold:'',severity:'warning',sendIntervalMinutes:0,noDataAlert:false}}
      function emptyStrategyDraft(){return {name:'',description:'',enabled:true,notificationChannel:'default',rules:[emptyStrategyRule()]}}
      function strategyDraftFrom(strategy){
        return {name:strategy.name,description:strategy.description,enabled:strategy.enabled,notificationChannel:strategy.notificationChannel,rules:strategy.rules.map(rule=>({
          query:rule.query,durationSeconds:rule.durationSeconds,comparator:rule.comparator,threshold:String(rule.threshold),severity:rule.severity,sendIntervalMinutes:rule.sendIntervalMinutes,noDataAlert:rule.noDataAlert
        }))};
      }
      function strategyPayload(draft=strategyDraft){
        return {name:draft.name.trim(),description:draft.description.trim(),enabled:draft.enabled,notificationChannel:draft.notificationChannel,rules:draft.rules.map(rule=>({
          ...rule,query:rule.query.trim(),threshold:String(rule.threshold).trim()===''?NaN:Number(rule.threshold)
        }))};
      }
      function strategyReplace(strategy){
        if(!strategyListData)return;
        strategyListData.strategies=strategyListData.strategies.map(item=>item.id===strategy.id?strategy:item);
      }
      function beginStrategyMutation(){
        strategyListRevision++;strategyListRead=null;
        $('strategyList')?.removeAttribute('aria-busy');strategyListFeedback('');
      }
      async function toggleStrategyEnabled(strategy,toggle){
        if(!strategy||!strategyCanWrite(strategy)||strategyPending.has(strategy.id))return;
        const identity=strategyIdentity(),id=strategy.id;
        beginStrategyMutation();strategyPending.add(id);renderStrategyList();
        try{
          const payload=strategyPayload(strategyDraftFrom(strategy));payload.enabled=!strategy.enabled;
          const data=await request('/api/ops/observability/strategies/'+encodeURIComponent(id),{method:'PUT',body:JSON.stringify(payload)});
          if(identity!==strategyIdentity())return;
          if(!data.strategy||data.strategy.id!==id||data.strategy.enabled!==payload.enabled)throw new Error('invalid_strategy_result');
          strategyReplace(data.strategy);toast(payload.enabled?'策略已启用':'策略已停用');
        }catch(error){if(identity===strategyIdentity())toast('修改失败：'+friendlyError(error.message),false)}
        finally{if(identity===strategyIdentity()){strategyPending.delete(id);renderStrategyList();closeStrategyMenus()}}
      }
      async function deleteStrategyAction(strategy){
        if(!strategy||!strategyCanWrite(strategy)||strategyPending.has(strategy.id))return;
        if(!window.confirm('确认删除策略「'+strategy.name+'」？删除后停止评估，保留历史事故。'))return;
        const identity=strategyIdentity(),id=strategy.id;
        beginStrategyMutation();strategyPending.add(id);renderStrategyList();
        try{
          await request('/api/ops/observability/strategies/'+encodeURIComponent(id),{method:'DELETE'});
          if(identity!==strategyIdentity())return;
          strategyListData.strategies=strategyListData.strategies.filter(item=>item.id!==id);toast('策略已删除');
        }catch(error){if(identity===strategyIdentity())toast('删除失败：'+friendlyError(error.message),false)}
        finally{if(identity===strategyIdentity()){strategyPending.delete(id);renderStrategyList()}}
      }
      function ensureStrategyDrawer(){
        if(strategyDrawerShell?.isConnected)return strategyDrawerShell;
        const dialog=OpsUI.dialog({id:'strategyDrawer',label:'自定义策略'});
        const close=dialog.close;
        dialog.close=()=>{close();strategyDraft=null;strategyEditingId=null;strategyEditorIdentity=null};
        document.body.appendChild(dialog.shell);strategyDrawerShell=dialog.shell;return dialog.shell;
      }
      function closeStrategyEditor(){strategyDrawerShell?.opsui?.close()}
      function strategyEditorFeedback(message,error=false){setFeedback('strategyEditorFeedback',message,!error)}
      function openStrategyEditor(strategy){
        syncStrategyScope();
        const writable=strategyCanWrite(strategy);
        if(!strategy&&!writable)return;
        strategyDraft=strategy?strategyDraftFrom(strategy):emptyStrategyDraft();
        strategyEditingId=strategy?.id||null;strategyEditorIdentity=strategyIdentity();strategyEditorWritable=writable;
        const shell=ensureStrategyDrawer(),drawer=shell.firstElementChild;drawer.replaceChildren();
        const head=add(drawer,'div','drawer-head');
        const copy=add(head,'div');add(copy,'h2','',strategy?.name||'新建自定义策略');
        const subtitle=strategy?[(strategy.tenantId==='platform'?'公共':strategy.tenantId),writable?'编辑策略':'只读'].join(' · '):'PromQL 阈值策略';
        add(copy,'p','',subtitle);
        const close=add(head,'button','btn','关闭');close.type='button';close.setAttribute('aria-label','关闭自定义策略');close.addEventListener('click',closeStrategyEditor);
        const body=add(drawer,'div','drawer-body');
        const base=add(body,'section','editor-section');
        const fields=add(base,'div','fields');
        const name=field(fields,'strategyName','策略名称',strategyDraft.name);name.maxLength=80;
        name.addEventListener('input',()=>{strategyDraft.name=name.value});
        const enabled=switchField(add(fields,'div','field'),'strategyEnabled','启用这条策略',strategyDraft.enabled);
        enabled.addEventListener('change',()=>{strategyDraft.enabled=enabled.checked});
        add(body,'div').id='strategyRuleRows';
        const addRow=add(body,'button','btn','添加条件');addRow.type='button';addRow.hidden=!writable;addRow.id='strategyAddCondition';
        addRow.addEventListener('click',()=>{
          const invalid=validateStrategyDraft(false);
          if(invalid){strategyEditorFeedback(invalid.message,true);$(invalid.id)?.focus();return}
          strategyDraft.rules.push(emptyStrategyRule());renderStrategyRuleRows();strategyRuleInput(strategyDraft.rules.length-1,'query')?.focus();
        });
        const more=add(body,'details','editor-section');
        add(more,'summary','','描述与通知渠道');
        const extra=add(more,'div','fields');
        const description=field(extra,'strategyDescription','描述',strategyDraft.description,'text',true);description.maxLength=300;
        description.addEventListener('input',()=>{strategyDraft.description=description.value});
        const channel=selectField(extra,'strategyChannel','通知渠道',strategyDraft.notificationChannel,strategyChannelOptions(),true);
        if(!Array.from(channel.options).some(option=>option.value===strategyDraft.notificationChannel))channel.appendChild(new Option(strategyDraft.notificationChannel,strategyDraft.notificationChannel));
        channel.value=strategyDraft.notificationChannel;
        channel.addEventListener('change',()=>{strategyDraft.notificationChannel=channel.value});
        const foot=add(drawer,'div','drawer-foot');
        const feedback=add(foot,'span','feedback');feedback.id='strategyEditorFeedback';feedback.setAttribute('role','status');
        if(writable){const save=add(foot,'button','btn primary',strategy?'保存修改':'创建策略');save.type='button';save.id='strategySaveBtn';save.disabled=Boolean(strategySaving);save.addEventListener('click',saveStrategy)}
        else add(foot,'span','hint','当前身份可查看此策略');
        renderStrategyRuleRows();
        if(!writable)drawer.querySelectorAll('input,select,textarea').forEach(input=>{input.disabled=true});
        shell.opsui.open();
      }
      function strategyRuleInput(index,key){return $('strategy-rule-'+index+'-'+key)}
      function strategyRuleSelect(parent,index,key,labelText,value,options){
        const select=selectField(parent,'strategy-rule-'+index+'-'+key,labelText,String(value),options.map(([key,label])=>[String(key),label]));
        if(!Array.from(select.options).some(option=>option.value===String(value)))select.appendChild(new Option(String(value),String(value),true,true));
        select.value=String(value);return select;
      }
      function renderStrategyRuleRows(){
        const root=$('strategyRuleRows');if(!root||!strategyDraft)return;
        const writable=strategyCanWrite(strategyCurrent(strategyEditingId));root.replaceChildren();
        if($('strategyAddCondition'))$('strategyAddCondition').disabled=strategyDraft.rules.length>=10;
        strategyDraft.rules.forEach((rule,index)=>{
          const card=add(root,'section','strategy-rule-card');
          const header=add(card,'div','strategy-rule-header');add(header,'h3','','条件 '+(index+1));
          if(writable&&strategyDraft.rules.length>1){
            const remove=add(header,'button','btn','移除此条件');remove.type='button';
            remove.setAttribute('aria-label','移除条件 '+(index+1));remove.addEventListener('click',()=>{strategyDraft.rules.splice(index,1);renderStrategyRuleRows()});
          }
          const fields=add(card,'div','strategy-rule-fields');
          const query=field(fields,'strategy-rule-'+index+'-query','PromQL 表达式',rule.query,'textarea',true);
          query.maxLength=2000;query.spellcheck=false;query.addEventListener('input',()=>{rule.query=query.value});
          const comparator=strategyRuleSelect(fields,index,'comparator','比较方式',rule.comparator,STRATEGY_COMPARATOR_OPTIONS);
          comparator.addEventListener('change',()=>{rule.comparator=comparator.value});
          const threshold=field(fields,'strategy-rule-'+index+'-threshold','阈值',rule.threshold,'number');threshold.step='any';
          threshold.addEventListener('input',()=>{rule.threshold=threshold.value});
          const durations=[...STRATEGY_DURATION_OPTIONS];
          if(!durations.some(([value])=>value===rule.durationSeconds))durations.push([rule.durationSeconds,'连续 '+rule.durationSeconds+' 秒']);
          const duration=strategyRuleSelect(fields,index,'duration','持续时间',rule.durationSeconds,durations);
          duration.addEventListener('change',()=>{rule.durationSeconds=Number(duration.value)});
          const severity=strategyRuleSelect(fields,index,'severity','告警级别',rule.severity,[['warning','警告'],['critical','严重']]);
          severity.addEventListener('change',()=>{rule.severity=severity.value});
          const advanced=add(card,'details','strategy-rule-advanced');add(advanced,'summary','','重复通知与无数据');
          const options=add(advanced,'div','fields');
          const intervals=[[0,'不重复'],[10,'每 10 分钟'],[30,'每 30 分钟'],[60,'每 1 小时'],[240,'每 4 小时']];
          if(!intervals.some(([value])=>value===rule.sendIntervalMinutes))intervals.push([rule.sendIntervalMinutes,'每 '+rule.sendIntervalMinutes+' 分钟']);
          const interval=strategyRuleSelect(options,index,'interval','重复通知间隔',rule.sendIntervalMinutes,intervals);
          interval.addEventListener('change',()=>{rule.sendIntervalMinutes=Number(interval.value)});
          const noData=switchField(add(options,'div','field'),'strategy-rule-'+index+'-nodata','无数据时告警',rule.noDataAlert);
          noData.addEventListener('change',()=>{rule.noDataAlert=noData.checked});
          if(!writable)card.querySelectorAll('input,select,textarea').forEach(input=>{input.disabled=true});
        });
      }
      function validateStrategyDraft(requireName=true){
        const draft=strategyDraft;
        if(!draft)return {message:'请重新打开策略编辑。'};
        if(requireName&&(!draft.name.trim()||draft.name.trim().length>80))return {message:'策略名称需要 1–80 个字符。',id:'strategyName'};
        if(!draft.rules.length||draft.rules.length>10)return {message:'一条策略需要 1–10 个条件。'};
        const payload=strategyPayload(draft);
        for(let i=0;i<payload.rules.length;i++){
          const rule=payload.rules[i];
          if(!rule.query||rule.query.length>2000)return {message:'请填写条件 '+(i+1)+' 的 PromQL 表达式，最多 2000 个字符。',id:'strategy-rule-'+i+'-query'};
          if(!Number.isFinite(rule.threshold))return {message:'请填写条件 '+(i+1)+' 的有效阈值。',id:'strategy-rule-'+i+'-threshold'};
          if(!Number.isFinite(rule.durationSeconds)||rule.durationSeconds<0||rule.durationSeconds>86400)return {message:'持续时间需在 0–86400 秒之间。',id:'strategy-rule-'+i+'-duration'};
          if(!Number.isFinite(rule.sendIntervalMinutes)||rule.sendIntervalMinutes<0||rule.sendIntervalMinutes>1440)return {message:'通知间隔需在 0–1440 分钟之间。',id:'strategy-rule-'+i+'-interval'};
        }
        return null;
      }
      async function saveStrategy(){
        if(!strategyDraft||strategySaving||!strategyCanWrite(strategyCurrent(strategyEditingId)))return;
        const invalid=validateStrategyDraft();
        if(invalid){strategyEditorFeedback(invalid.message,true);$(invalid.id)?.focus();return}
        const draft=strategyDraft,id=strategyEditingId,identity=strategyEditorIdentity,payload=strategyPayload();
        const save={};strategySaving=save;beginStrategyMutation();
        const button=$('strategySaveBtn');if(button)button.disabled=true;
        strategyEditorFeedback('正在保存…');
        try{
          const path='/api/ops/observability/strategies'+(id?'/'+encodeURIComponent(id):(adminTenantQuery()?'?'+adminTenantQuery().slice(1):''));
          const data=await request(path,{method:id?'PUT':'POST',body:JSON.stringify(payload)});
          if(identity!==strategyIdentity())return;
          if(!strategyListEntryValid(data.strategy)||(id&&data.strategy.id!==id)||JSON.stringify(strategyPayload(strategyDraftFrom(data.strategy)))!==JSON.stringify(payload))throw new Error('invalid_strategy_result');
          if(id)strategyReplace(data.strategy);
          else if(strategyListData){strategyListData.strategies.push(data.strategy)}
          renderStrategyList();
          if(strategyDraft===draft){
            if(JSON.stringify(payload)===JSON.stringify(strategyPayload()))closeStrategyEditor();
            else{
              strategyEditingId=data.strategy.id;
              if($('strategySaveBtn'))$('strategySaveBtn').textContent='保存修改';
              strategyEditorFeedback('已保存提交时的内容，当前修改尚未保存。');
            }
          }
          toast(id?'策略已保存':'策略已创建');
        }catch(error){if(strategyDraft===draft&&identity===strategyIdentity())strategyEditorFeedback('保存失败，请重试。',true)}
        finally{
          if(strategySaving===save){
            strategySaving=null;
            if(identity===strategyIdentity()&&$('strategySaveBtn'))$('strategySaveBtn').disabled=false;
          }
        }
      }
      (function bindStrategyCreate(){
        $('strategyCreateBtn')?.addEventListener('click',()=>openStrategyEditor(null));
        $('refresh')?.addEventListener('click',()=>{if(state.view==='alerts'&&state.viewChild==='strategies')loadStrategyList(true)});
        $('strategyList')?.addEventListener('keydown',event=>{
          const menu=event.target&&typeof event.target.closest==='function'?event.target.closest('.strategy-item-more'):null;
          if(event.key==='Escape'&&menu?.open){event.preventDefault();event.stopPropagation();closeStrategyMenus()}
        });
        document.addEventListener('click',event=>{
          for(const row of strategyRows.values())if(row.more.open&&!row.more.contains(event.target))row.more.open=false;
        });
        window.addEventListener?.('resize',()=>closeStrategyMenus());
      })();
${OPS_OBSERVABILITY_SILENCE_SCRIPT}

      // ---- 账号行为视角（#platform/accounts，只读审计） ----
      ${ACCOUNT_DIAGNOSTICS_SCRIPT}
      let accountActivityData=null,accountRequest=0;
      function bindAccountFilters(){
        const form=$('accountEnvironment');if(!form||form.dataset.bound)return;
        form.dataset.bound='1';
        ['accountEnvironment','accountHours'].forEach(id=>$(id).addEventListener('change',()=>{
          if($('accountIdentifier').value.trim())loadAccountActivity();
        }));
        $('accountRunId').addEventListener('keydown',e=>{if(e.key==='Enter')loadAccountActivity()});
        $('accountDeviceRef').addEventListener('keydown',e=>{if(e.key==='Enter')loadAccountActivity()});
        ['accountIdentifier','accountRunId','accountDeviceRef'].forEach(id=>$(id).addEventListener('input',()=>{
          accountRequest++;accountActivityData=null;$('accountActivityResult').replaceChildren();$('accountSearchBtn').disabled=false;
        }));
      }
      function renderAccountActivity(){bindAccountFilters();const btn=$('accountSearchBtn');if(btn&&!btn.dataset.bound){btn.dataset.bound='1';btn.addEventListener('click',()=>loadAccountActivity())}const input=$('accountIdentifier');if(input&&!input.dataset.bound){input.dataset.bound='1';input.addEventListener('keydown',event=>{if(event.key==='Enter')loadAccountActivity()})}const root=$('accountActivityResult');if(!root)return;if(!accountActivityData){root.replaceChildren();return}const r=accountActivityData;root.replaceChildren();const RUN_OUTCOME_LABELS={completed:'完成',completed_partial:'部分完成',error:'失败',cancelled:'已取消'};
        const humanDuration=ms=>{const v=Number(ms)||0;if(v>=3600000)return (v/3600000).toFixed(1)+' 小时';if(v>=90000)return (v/60000).toFixed(1)+' 分钟';if(v>=1000)return (v/1000).toFixed(1)+' s';return v+' ms'};
        const humanTokens=n=>{const v=Number(n)||0;if(v>=100000000)return (v/100000000).toFixed(2)+' 亿';if(v>=10000)return (v/10000).toFixed(1)+' 万';return String(v)};
        
        const ids=make('div','hint');ids.style.margin='4px 0 10px';ids.textContent='运行和会话 · '+({production:'生产',development:'开发',staging:'预发布',test:'测试'}[r.environment]||'环境未知')+' · '+(r.resolvedIds||[]).join('、')+(r.registeredAt?(' · 注册于 '+when(r.registeredAt)+(r.registeredSource?('（'+r.registeredSource+'）'):'')):'');root.appendChild(ids);
        const summary=make('div','rule-summary');[['Agent Run',r.runs.total,'',r.runs.errors+' 次失败 · '+(r.runs.partial||0)+' 次部分完成 · '+humanTokens(r.runs.totalTokens)+' token'],['最近活动',r.runs.lastStartedAt?when(r.runs.lastStartedAt):'—','',r.turns.lastRecordedAt?('会话 '+when(r.turns.lastRecordedAt)):'无会话记录'],['会话轮次',r.turns.total,'',r.turns.errors+' 轮未完成'],['账号活跃天数（全环境）',r.usage.activeDays,'',r.usage.lastDay?('最近 '+r.usage.lastDay):'—']].forEach(item=>{const card=make('div','panel summary-card');add(card,'div','summary-label',item[0]);add(card,'div','summary-value '+item[2],String(item[1]));add(card,'div','summary-note',item[3]);summary.appendChild(card)});root.appendChild(summary);
        renderAccountCoverage(root,r);
        const diagnosticPanel=make('details','account-diagnostics');
        const failure=r.runs.recent.find(row=>row.outcome==='error'||row.outcome==='completed_partial');
        if(r.runs.recent.length){
          const row=failure||r.runs.recent[0];
          showAccountDiagnostics(diagnosticPanel,row,RUN_OUTCOME_LABELS[row.outcome]||row.outcome,!!failure||!!$('accountRunId').value);
          root.appendChild(diagnosticPanel);
        }
        const jumpBar=make('div','form-actions');jumpBar.style.margin='8px 0 2px';const metricBtn=add(jumpBar,'button','btn','按此账号查指标');metricBtn.type='button';metricBtn.title='跳转观测查询并预填 sso_user_id 过滤（指标序列需应用上报账号标签后才出数）';metricBtn.addEventListener('click',()=>{const sso=(r.resolvedIds&&r.resolvedIds.length?String(r.resolvedIds[0]):'')||String(($('accountIdentifier')||{}).value||'').trim();const input=$('signalSsoUser');if(input)input.value=sso;setView('signals')});root.appendChild(jumpBar);
        if(r.runs.recent.length){const panel=make('section','panel table-panel');const head=make('div','table-title');add(head,'h2','','最近 Agent Run');add(head,'span','summary-note','「查链路」按 run_id 精确定位低敏链路');panel.appendChild(head);const scroll=make('div','scroll');const table=make('table');const thead=make('thead');const hr=make('tr');['开始','结果','实际模型','网关耗时','token','总耗时','客户端','操作'].forEach(h=>add(hr,'th','',h));thead.appendChild(hr);table.appendChild(thead);const tbody=make('tbody');
          r.runs.recent.forEach(row=>{const tr=make('tr');add(tr,'td','',when(row.started_at));add(tr,'td','',RUN_OUTCOME_LABELS[String(row.outcome||'')]||String(row.outcome||'—'));add(tr,'td','',String(row.gateway_evidence?.model||row.inference_diagnostics?.actualModel||'未确认'));add(tr,'td','',Number.isFinite(row.gateway_evidence?.durationMs)?row.gateway_evidence.durationMs+' ms':'—');add(tr,'td','',humanTokens((Number(row.prompt_tokens)||0)+(Number(row.completion_tokens)||0)));add(tr,'td','',humanDuration(row.elapsed_ms));add(tr,'td','',String(row.client_type||'—'));const op=make('td');
            const diagnostics=add(op,'button','btn','诊断');diagnostics.type='button';
            diagnostics.addEventListener('click',()=>{
              const target=showAccountDiagnostics(diagnosticPanel,row,RUN_OUTCOME_LABELS[row.outcome]||row.outcome,true);
              target.focus();target.scrollIntoView({block:'nearest'});
            });
            const q=add(op,'button','btn','查链路');q.type='button';q.title='按 run_id 精确定位该运行';q.addEventListener('click',()=>{state.traceRunId=String(row.run_id||'');state.traceQuery=String(row.run_id||'');const environment=String(row.environment||'').trim().toLowerCase();state.traceEnvironment=['production','staging','development','test'].includes(environment)?environment:(String(row.client_type||'').toLowerCase()==='local-dev'?'development':'production');state.traceOutcome='all';setView('traces')});op.appendChild(q);tr.appendChild(op);tbody.appendChild(tr)});
          table.appendChild(tbody);scroll.appendChild(table);panel.appendChild(scroll);root.appendChild(panel)}
        if(r.turns.recent.length)root.appendChild(buildTable('最近会话轮次',['时间','结果','上报状态','运行 ID','渠道','工具类型数','版本'],r.turns.recent.map(row=>[when(row.recorded_at),(RUN_OUTCOME_LABELS[row.outcome]||row.outcome||'—')+(row.failure_reason?' · '+accountFailureLabel(row.failure_reason):''),accountCoverage(row),String(row.run_id||'—'),String(row.channel||'—'),String(row.tools_count??0),String(row.app_version||'—')]),'暂无会话记录'));
        add(root,'h3','','账号活动（全环境）');
        if(r.loginAudit.length)root.appendChild(buildTable('登录记录',['时间','动作'],r.loginAudit.map(row=>[when(row.occurred_at),row.action==='sso_login'?'登录':'退出']),'暂无登录记录'));
        if(r.configAudit.length)root.appendChild(buildTable('配置变更',['时间','动作','摘要'],r.configAudit.map(row=>[when(row.occurred_at),String(row.action||''),String(row.summary||'')]),'暂无配置变更'));
        if(r.incidentActivity.length)root.appendChild(buildTable('事故处置',['时间','事故','动作','摘要'],r.incidentActivity.map(row=>[when(row.occurred_at),String(row.alert_key||''),String(row.action||''),String(row.summary||'')]),'暂无处置记录'));
        if(r.opsEvents.length)root.appendChild(buildTable('事件流水',['时间','组件','事件','结果','摘要'],r.opsEvents.map(row=>[when(row.occurred_at),String(row.component||''),String(row.event_code||''),String(row.outcome||''),String(row.safe_summary||'')]),'暂无事件'));
        {const detailBar=make('div','form-actions');detailBar.style.margin='10px 0 4px';const codeSel=make('select');codeSel.id='accountEventCode';codeSel.style.maxWidth='220px';codeSel.appendChild(new Option('全部事件类型',''));detailBar.appendChild(codeSel);
          const loadBtn=add(detailBar,'button','btn','加载事件明细（≤200 条）');loadBtn.type='button';
          const detailRoot=make('div');detailRoot.id='accountEventDetail';detailBar.appendChild(detailRoot);
          root.appendChild(detailBar);
          loadBtn.addEventListener('click',async()=>{loadBtn.disabled=true;detailRoot.replaceChildren();detailRoot.appendChild(make('div','signals-empty','正在加载事件明细…'));try{const identifier=String(($('accountIdentifier')||{}).value||'').trim();const hours=Number(($('accountHours')||{}).value||168);const code=String((($('accountEventCode')||{}).value)||'');const query='/api/ops/observability/account-activity/events?identifier='+encodeURIComponent(identifier)+'&hours='+hours+'&limit=200'+(code?'&eventCode='+encodeURIComponent(code):'');const data=await request(query);const logData=data&&data.log?data.log:null;detailRoot.replaceChildren();if(!logData){detailRoot.appendChild(make('div','empty','明细加载失败'));return}
            const codeSel2=$('accountEventCode');if(codeSel2&&codeSel2.options.length<=1){(logData.codes||[]).forEach(item=>codeSel2.appendChild(new Option(item.eventCode+' ('+item.total+')',item.eventCode)))}
            if(!(logData.events||[]).length){detailRoot.appendChild(make('div','empty','所选条件下没有事件记录'));return}
            detailRoot.appendChild(buildTable('事件明细（最近 '+(logData.events.length)+' 条）',['时间','组件','事件','结果','摘要'],logData.events.map(row=>[when(row.occurred_at),String(row.component||''),String(row.event_code||''),String(row.outcome||''),String(row.safe_summary||'')]),'暂无事件'))}catch(error){detailRoot.replaceChildren();detailRoot.appendChild(make('div','empty','明细加载失败：'+friendlyError(error.message)))}finally{loadBtn.disabled=false}})}
        if(!r.runs.total&&!r.turns.total&&!r.configAudit.length&&!r.incidentActivity.length&&!r.opsEvents.length){root.appendChild(make('div','empty','时间窗内没有该账号的任何行为记录'))}}
      async function loadAccountActivity(){
        const identifier=$('accountIdentifier').value.trim();if(!identifier){toast('请输入账号 ID 或用户名',false);return}
        const current=++accountRequest;
        const deviceRef=$('accountDeviceRef').value.trim().toLowerCase();
        if(deviceRef&&!/^[a-f0-9]{16}$/.test(deviceRef)){toast('请输入 16 位客户端匿名编号',false);return}
        const search=new URLSearchParams({identifier,hours:$('accountHours').value,environment:$('accountEnvironment').value,runId:$('accountRunId').value.trim(),deviceRef});
        const btn=$('accountSearchBtn');btn.disabled=true;
        const root=$('accountActivityResult');root.replaceChildren(make('div','signals-empty','正在检索账号行为…'));
        try{
          const data=await request('/api/ops/observability/account-activity?'+search);
          if(current!==accountRequest)return;
          accountActivityData=data&&data.ok?data.report:null;
          renderAccountActivity();
        }catch(error){
          if(current!==accountRequest)return;
          accountActivityData=null;
          root.replaceChildren(make('div','empty','检索失败，请检查条件并重试。'+friendlyError(error.message)));
        }finally{if(current===accountRequest)btn.disabled=false}
      }
`;
