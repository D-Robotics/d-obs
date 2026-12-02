export const OPS_OBSERVABILITY_SILENCE_STYLE = `
  .silence-workspace{min-width:0}
  body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/silence"]) .workspace-facts:not(:has(.scope-status:is(.error,.unauthorized))){display:none}
  .silence-workspace-note,.silence-workspace-summary{margin:0 0 12px;color:var(--muted);font-size:12px;line-height:1.6}
  #silenceCreate{margin:0 0 16px;border:1px solid var(--line);border-radius:8px;padding:12px}
  #silenceCreate>summary{cursor:pointer;font-size:13px;color:var(--text);font-weight:650}
  .silence-create-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 14px;margin-top:12px}
  .silence-create-fields label{display:grid;gap:5px;color:var(--muted);font-size:12px;min-width:0}
  .silence-create-fields :is(input,select,textarea){box-sizing:border-box;width:100%;min-width:0;min-height:38px;padding:8px 10px;border:1px solid var(--line2);border-radius:7px;background:var(--panel);color:var(--text);font:inherit;font-size:13px}
  .silence-create-fields .silence-create-wide{grid-column:1/-1}
  .silence-create-fields [hidden]{display:none!important}
  .silence-create-fields textarea{resize:vertical;min-height:64px}
  .silence-create-actions{display:flex;align-items:center;gap:10px 16px;flex-wrap:wrap;margin-top:12px}
  #silenceFeedback{font-size:12px;overflow-wrap:anywhere}
  #silenceNotice:not(:empty){margin-bottom:12px}
  #silenceList:empty{display:none}
  .silence-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(170px,.7fr) auto;align-items:start;gap:10px 18px;border-top:1px solid var(--line);padding:14px 0;font-size:13px}
  .silence-row>*{min-width:0;overflow-wrap:anywhere}
  .silence-row h3{margin:0;font-size:14px;font-weight:650}
  .silence-row p{margin:4px 0 0;font-size:12px;line-height:1.6;color:var(--muted)}
  .silence-row .silence-state{font-size:12px;color:var(--text)}
  .silence-row .btn{min-height:34px;white-space:normal}
  .silence-empty{padding:16px 0;color:var(--muted);font-size:13px}
  #silenceHistory{margin-top:14px;border-top:1px solid var(--line);padding-top:12px}
  #silenceHistory>summary{font-size:13px;color:var(--muted);cursor:pointer}
  .silence-remove-panel{width:min(480px,100%)}
  .silence-remove-panel .drawer-body{display:grid;align-content:start;gap:10px;overflow-wrap:anywhere}
  .silence-remove-panel .drawer-body p{margin:0;font-size:13px;line-height:1.6}
  .silence-remove-panel .drawer-foot{flex-wrap:wrap}
  #silenceRemoveFeedback:not(:empty){flex-basis:100%;font-size:12px}
  @media(max-width:720px){
    body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/silence"]){flex-direction:row;justify-content:space-between;gap:8px;margin-bottom:16px}
    body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/silence"]) .page-head-actions{width:auto;align-items:flex-end}
    .silence-row{grid-template-columns:minmax(0,1fr) auto;gap:5px 10px;padding:12px 0}
    .silence-row .silence-row-time{grid-column:1/-1;grid-row:2}
    .silence-row .silence-row-action{grid-column:2;grid-row:1}
    .silence-create-fields{grid-template-columns:minmax(0,1fr)}
    .silence-create-fields .silence-create-wide{grid-column:auto}
  }
`;

export const OPS_OBSERVABILITY_SILENCE_SCRIPT = `
      let silenceScope='';
      let silenceData=null;
      let silenceRead=null;
      let silenceRevision=0;
      let silenceAttemptedAt=0;
      let silenceCreating=null;
      let silenceDenied=false;
      let silenceRemoveDialog=null;
      const silenceRows=new Map(),silenceRemoving=new Set();
      function silenceCanAccess(){return !obsScopeBlocked&&!opsMemberMode&&!opsTenantMode&&Boolean(obsAuthState.me?.admin||opsAdminToken||state.config)}
      function silenceStatus(item,now=Date.now()){
        const from=Date.parse(item.startsAt),to=Date.parse(item.endsAt);
        if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to)return 'unknown';
        if(to<=now)return 'ended';
        return from>now?'pending':'active';
      }
      function silenceRemainingText(endsAt){
        const remaining=Date.parse(endsAt)-Date.now();
        if(!Number.isFinite(remaining))return '时间未确认';
        if(remaining<=0)return '已结束';
        const minutes=Math.ceil(remaining/60000);
        return minutes<60?minutes+' 分钟':minutes<1440?(minutes/60).toFixed(1)+' 小时':(minutes/1440).toFixed(1)+' 天';
      }
      function syncSilenceScope(){
        const identity=strategyIdentity();
        if(silenceScope&&silenceScope!==identity){
          silenceRevision++;silenceData=null;silenceRead=null;silenceCreating=null;silenceAttemptedAt=0;silenceDenied=false;
          silenceRows.clear();silenceRemoving.clear();
          ['silenceList','silenceHistoryList','silenceNotice','silenceFeedback','silenceSummary'].forEach(id=>$(id)?.replaceChildren());
          if($('silenceAlertKey'))$('silenceAlertKey').value='';
          if($('silenceReason'))$('silenceReason').value='';
          if($('silenceMinutes'))$('silenceMinutes').value='60';
          if($('silenceScope'))$('silenceScope').value='all';
          if($('silenceCreate'))$('silenceCreate').open=false;
          if($('silenceHistory'))$('silenceHistory').open=false;
          silenceRemoveDialog?.destroy();silenceRemoveDialog=null;
        }
        silenceScope=identity;return identity;
      }
      function silenceFeedback(message,retry=false){
        const target=$('silenceNotice');if(!target)return;
        target.replaceChildren();if(message)add(target,'span','',message);
        if(retry){const button=add(target,'button','btn','重试');button.type='button';button.addEventListener('click',()=>loadSilenceWindows(true))}
      }
      async function loadSilenceWindows(force=false){
        const root=$('silenceList');if(!root||!silenceCanAccess())return;
        const identity=syncSilenceScope();
        if(silenceRead||silenceCreating||silenceRemoving.size||(!force&&Date.now()-silenceAttemptedAt<1000))return;
        silenceAttemptedAt=Date.now();
        const revision=++silenceRevision,read={};silenceRead=read;
        const current=()=>revision===silenceRevision&&identity===strategyIdentity()&&silenceCanAccess();
        root.setAttribute('aria-busy','true');
        silenceFeedback(silenceData?'正在刷新 · 下方显示上次读取的屏蔽窗口':'正在读取屏蔽窗口…');
        try{
          const result=await request('/api/ops/observability/maintenance-windows');
          if(!current())return;
          if(!Array.isArray(result.windows)||!result.windows.every(item=>item&&Number.isInteger(item.id)&&item.id>0))throw new Error('invalid_maintenance_windows');
          silenceData=result.windows;silenceDenied=false;silenceFeedback('');
        }catch(error){
          if(!current())return;
          if(error.status===403){silenceData=null;silenceDenied=true;silenceFeedback('当前身份没有读取屏蔽窗口的权限。')}
          else silenceFeedback('屏蔽窗口读取失败'+(silenceData?' · 下方显示上次读取的结果':''),true);
        }finally{
          if(silenceRead===read)silenceRead=null;
          if(current()){root.removeAttribute('aria-busy');renderSilenceWindows()}
        }
      }
      function silenceScopeName(item){
        if(!item.alertKey)return '全部规则';
        return state.config?.definitions?.find(def=>def.key===item.alertKey)?.title||item.alertKey;
      }
      function makeSilenceRow(id){
        const node=make('article','silence-row');node.dataset.silenceId=String(id);node.setAttribute('role','listitem');
        const main=add(node,'div');const name=add(main,'h3');const reason=add(main,'p');const actor=add(main,'p');
        const time=add(node,'div','silence-row-time');const status=add(time,'strong','silence-state');const range=add(time,'p');
        const action=add(node,'button','btn silence-row-action');action.type='button';
        action.addEventListener('click',()=>confirmSilenceRemoval(id));
        return {node,name,reason,actor,status,range,action};
      }
      function renderSilenceWindows(){
        const root=$('silenceList'),history=$('silenceHistoryList');if(!root||!history)return;
        if($('silenceCreate'))$('silenceCreate').hidden=silenceDenied||!silenceCanAccess();
        const focused=document.activeElement;
        const windows=silenceData||[],now=Date.now(),ended=windows.filter(item=>silenceStatus(item,now)==='ended');
        const active=windows.filter(item=>silenceStatus(item,now)==='active');
        const pending=windows.filter(item=>silenceStatus(item,now)==='pending');
        const unknown=windows.filter(item=>silenceStatus(item,now)==='unknown');
        const summary=$('silenceSummary');
        if(summary)summary.textContent=silenceData?'平台范围 · '+(windows.length===100?'最近 100 个窗口中 ':'')+active.length+' 个生效中'+(pending.length?' · '+pending.length+' 个待开始':'')+(unknown.length?' · '+unknown.length+' 个时间未确认':''):'';
        const disclosure=$('silenceHistory');
        if(disclosure)disclosure.hidden=!ended.length;
        if($('silenceHistorySummary'))$('silenceHistorySummary').textContent='已结束的窗口 · '+ended.length;
        const ids=new Set(windows.map(item=>item.id));
        for(const [id,row] of silenceRows){if(!ids.has(id)){row.node.remove();silenceRows.delete(id)}}
        if(!silenceData){root.replaceChildren();history.replaceChildren();return}
        const current=windows.filter(item=>silenceStatus(item,now)!=='ended').sort((a,b)=>{
          const order={active:0,pending:1,unknown:2};
          return order[silenceStatus(a,now)]-order[silenceStatus(b,now)]||Date.parse(a.endsAt)-Date.parse(b.endsAt);
        });
        function render(target,items){
          if(target.firstElementChild&&!target.firstElementChild.dataset.silenceId)target.replaceChildren();
          items.forEach((item,index)=>{
            let row=silenceRows.get(item.id);if(!row){row=makeSilenceRow(item.id);silenceRows.set(item.id,row)}
            const status=silenceStatus(item,now),name=silenceScopeName(item);
            row.name.textContent=name;row.reason.textContent=item.reason||'原因未记录';
            row.actor.textContent=[item.alertKey&&item.alertKey!==name?item.alertKey:null,item.createdBy?'创建人 '+item.createdBy:null].filter(Boolean).join(' · ');
            row.status.textContent=status==='active'?'生效中 · 剩余 '+silenceRemainingText(item.endsAt):status==='pending'?'尚未开始':status==='ended'?'已结束':'时间未确认';
            row.range.textContent=when(item.startsAt)+' → '+when(item.endsAt);
            row.action.textContent=status==='ended'?'删除记录':'移除屏蔽';
            row.action.setAttribute('aria-label',row.action.textContent+' '+name);
            row.action.disabled=silenceRemoving.has(item.id);
            if(target.children[index]!==row.node)target.insertBefore(row.node,target.children[index]||null);
          });
        }
        render(root,current);render(history,ended.slice().sort((a,b)=>Date.parse(b.endsAt)-Date.parse(a.endsAt)));
        if(!current.length)root.replaceChildren(make('p','silence-empty','当前没有生效中或待开始的屏蔽窗口'));
        if(focused&&(root.contains(focused)||history.contains(focused))){
          if(history.contains(focused)&&!disclosure?.open)$('silenceHistorySummary')?.focus({preventScroll:true});
          else if(focused!==document.activeElement)focused.focus({preventScroll:true});
        }
      }
      function silenceCreateDraft(){return {alertKey:$('silenceScope')?.value==='rule'?String($('silenceAlertKey')?.value||'').trim():'',minutes:Number($('silenceMinutes')?.value)||60,reason:String($('silenceReason')?.value||'').trim()}}
      function updateSilenceCreateScope(){
        if($('silenceRuleField'))$('silenceRuleField').hidden=$('silenceScope')?.value!=='rule';
      }
      function renderSilencePage(){
        if(!silenceCanAccess())return;
        syncSilenceScope();
        const options=$('silenceRuleOptions');
        if(options){options.replaceChildren();(state.config?.definitions||[]).forEach(def=>{const option=add(options,'option');option.value=def.key;option.label=def.title})}
        updateSilenceCreateScope();renderSilenceWindows();loadSilenceWindows();
      }
      function invalidateSilenceRead(){
        silenceRevision++;silenceRead=null;$('silenceList')?.removeAttribute('aria-busy');
      }
      async function silenceCreateAction(){
        if(!silenceCanAccess()||silenceDenied||silenceCreating)return;
        const identity=syncSilenceScope(),draft=silenceCreateDraft();
        if($('silenceScope')?.value==='rule'&&!draft.alertKey){setFeedback('silenceFeedback','请填写需要屏蔽的规则键。',false);$('silenceAlertKey')?.focus();return}
        if(draft.alertKey&&!/^[a-z0-9][a-z0-9.-]{0,159}$/.test(draft.alertKey)){setFeedback('silenceFeedback','规则键格式不正确。',false);$('silenceAlertKey')?.focus();return}
        if(draft.reason.length<3||draft.reason.length>400){setFeedback('silenceFeedback','请填写 3–400 个字符的屏蔽原因。',false);$('silenceReason')?.focus();return}
        const create={};silenceCreating=create;invalidateSilenceRead();
        $('silenceCreateBtn').disabled=true;setFeedback('silenceFeedback','正在创建…');
        try{
          const result=await request('/api/ops/observability/maintenance-windows',{method:'POST',body:JSON.stringify(draft)});
          if(identity!==strategyIdentity()||!silenceCanAccess())return;
          const item=result.window;
          if(!item||!Number.isInteger(item.id)||item.id<=0||item.alertKey!==draft.alertKey||item.reason!==draft.reason||Date.parse(item.endsAt)-Date.parse(item.startsAt)!==draft.minutes*60000)throw new Error('invalid_maintenance_window');
          if(silenceData)silenceData=[item,...silenceData.filter(row=>row.id!==item.id)];
          renderSilenceWindows();
          const same=JSON.stringify(draft)===JSON.stringify(silenceCreateDraft());
          if(same){
            $('silenceReason').value='';$('silenceAlertKey').value='';$('silenceCreate').open=false;
            $('silenceCreateSummary')?.focus({preventScroll:true});
          }
          setFeedback('silenceFeedback',same?'':'已创建提交的窗口，当前输入保留。');
          toast('屏蔽窗口已创建 · '+silenceScopeName(item)+' · 结束于 '+when(item.endsAt));
        }catch(error){if(identity===strategyIdentity())setFeedback('silenceFeedback','创建结果未确认，请先核对窗口列表。',false)}
        finally{
          if(silenceCreating===create){silenceCreating=null;if(identity===strategyIdentity()){$('silenceCreateBtn').disabled=false;loadSilenceWindows(true)}}
        }
      }
      function confirmSilenceRemoval(id){
        const item=silenceData?.find(row=>row.id===id);if(!item||!silenceCanAccess()||silenceDenied||silenceRemoving.has(id))return;
        if(!silenceRemoveDialog?.shell.isConnected){
          silenceRemoveDialog?.destroy();
          silenceRemoveDialog=OpsUI.dialog({id:'silenceRemoveDialog',label:'移除屏蔽窗口',panelClass:'drawer silence-remove-panel'});
          document.body.appendChild(silenceRemoveDialog.shell);
        }
        const dialog=silenceRemoveDialog,identity=strategyIdentity();dialog.panel.replaceChildren();
        const head=add(dialog.panel,'div','drawer-head');add(head,'h2','','移除屏蔽窗口');
        const close=add(head,'button','btn','关闭');close.type='button';close.addEventListener('click',dialog.close);
        const body=add(dialog.panel,'div','drawer-body');
        add(body,'strong','',silenceScopeName(item));
        add(body,'p','',when(item.startsAt)+' → '+when(item.endsAt));
        add(body,'p','',item.reason||'原因未记录');
        add(body,'p','',silenceStatus(item)==='ended'?'此窗口已结束，将删除这条记录。':'移除后，此窗口停止抑制通知。');
        const foot=add(dialog.panel,'div','drawer-foot');
        const feedback=add(foot,'span','feedback');feedback.id='silenceRemoveFeedback';feedback.setAttribute('role','status');
        const cancel=add(foot,'button','btn','取消');cancel.type='button';cancel.addEventListener('click',dialog.close);
        const remove=add(foot,'button','btn primary','确认移除');remove.type='button';
        remove.addEventListener('click',async()=>{
          if(identity!==strategyIdentity()||remove.disabled)return;
          remove.disabled=true;
          if(await silenceDeleteAction(id)){dialog.close();$('silenceCreateSummary')?.focus({preventScroll:true})}
          else{setFeedback('silenceRemoveFeedback','移除未完成，请刷新列表核对。',false);remove.disabled=false}
        });
        dialog.open();cancel.focus({preventScroll:true});
      }
      async function silenceDeleteAction(id){
        const item=silenceData?.find(row=>row.id===id);if(!item||!silenceCanAccess()||silenceDenied||silenceRemoving.has(id))return false;
        const identity=strategyIdentity();silenceRemoving.add(id);invalidateSilenceRead();silenceFeedback('');renderSilenceWindows();
        try{
          await request('/api/ops/observability/maintenance-windows/'+encodeURIComponent(String(id)),{method:'DELETE'});
          if(identity!==strategyIdentity()||!silenceCanAccess())return false;
          silenceData=silenceData.filter(row=>row.id!==id);renderSilenceWindows();
          toast('屏蔽窗口已移除');return true;
        }catch(error){if(identity===strategyIdentity())silenceFeedback('移除失败，请刷新窗口列表后重试。',true);return false}
        finally{if(identity===strategyIdentity()){silenceRemoving.delete(id);renderSilenceWindows()}}
      }
      (function bindSilenceControls(){
        $('silenceScope')?.addEventListener('change',updateSilenceCreateScope);
        $('silenceCreateBtn')?.addEventListener('click',silenceCreateAction);
        $('refresh')?.addEventListener('click',()=>{if(state.view==='alerts'&&state.viewChild==='silence')loadSilenceWindows(true)});
      })();
`;
