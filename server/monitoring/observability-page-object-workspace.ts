export const OPS_OBSERVABILITY_OBJECT_WORKSPACE_STYLE = `
  body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/objects"]) .workspace-facts:not(:has(.scope-status:is(.error,.unauthorized))){display:none}
  .ao-workspace{min-width:0}
  .ao-workspace [hidden]{display:none!important}
  .ao-panel,.ao-secondary{border:1px solid var(--line);border-radius:10px;background:var(--panel);min-width:0}
  .ao-toolbar{display:grid;grid-template-columns:minmax(0,1fr) 160px auto;align-items:end;gap:10px;padding:12px 14px}
  .ao-workspace label{display:grid;gap:4px;min-width:0;font-size:12px;color:var(--muted)}
  .ao-workspace :is(input,select),#objectRegistryDialog :is(input,select,textarea){box-sizing:border-box;width:100%;min-width:0;min-height:38px;padding:7px 9px;border:1px solid var(--line2);border-radius:7px;background:var(--panel);color:var(--text);font:inherit;font-size:13px}
  .ao-toolbar .btn{min-height:38px}
  .ao-summary,.ao-read,.ao-empty{margin:0;padding:0 14px 12px;color:var(--muted);font-size:12px;line-height:1.6}
  .ao-read:empty{display:none}
  .ao-read button{margin-left:8px}
  .ao-entry{border-top:1px solid var(--line);min-width:0}
  .ao-entry>details>summary{display:grid;grid-template-columns:minmax(0,1fr) minmax(90px,.3fr) minmax(130px,.4fr) 12px;align-items:center;gap:10px 16px;padding:12px 14px;list-style:none;cursor:pointer}
  .ao-entry>details>summary::-webkit-details-marker{display:none}
  .ao-entry>details>summary::after{content:'⌄';color:var(--muted)}
  .ao-entry>details[open]>summary::after{content:'⌃'}
  .ao-entry>details>summary:hover{background:var(--panel2)}
  .ao-entry :is(summary,dl)>*{min-width:0;overflow-wrap:anywhere}
  .ao-name{display:block;font-size:13px;font-weight:680}
  .ao-sub,.ao-type,.ao-last{display:block;color:var(--muted);font-size:12px;line-height:1.5}
  .ao-sub{margin-top:3px}
  .ao-incident{display:block;margin-top:3px;font-size:12px;color:var(--red)}
  .ao-incident[data-unknown=true]{color:var(--muted)}
  .ao-entry-body{padding:0 14px 14px;font-size:13px;overflow-wrap:anywhere}
  .ao-entry-body dl{display:grid;grid-template-columns:90px minmax(0,1fr);gap:7px 12px;margin:0 0 12px;line-height:1.6}
  .ao-entry-body dt{color:var(--muted)}
  .ao-entry-body dd{margin:0;white-space:pre-wrap}
  .ao-entry-actions{display:flex;gap:8px;align-items:start;flex-wrap:wrap}
  .ao-remove{margin-top:12px;color:var(--muted);font-size:12px}
  .ao-remove>summary{cursor:pointer}
  .ao-secondary{margin-top:14px;padding:12px 14px}
  .ao-secondary>summary{font-size:13px;font-weight:650;cursor:pointer}
  .ao-secondary[open]>summary{margin-bottom:12px}
  .ao-coverage-filter{max-width:220px;margin-bottom:12px}
  .ao-coverage-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(180px,.8fr);gap:8px 16px;padding:10px 0;border-top:1px solid var(--line);font-size:12px;overflow-wrap:anywhere}
  .ao-coverage-row p{margin:3px 0 0;color:var(--muted)}
  .ao-binding-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:start;gap:8px 18px;padding:10px 0;border-top:1px solid var(--line)}
  .ao-binding-row p{margin:4px 0 0;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
  .ao-binding-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:12px}
  #objectRegistryDialog .drawer{width:min(600px,100vw);max-height:100dvh;display:flex;flex-direction:column;min-height:0}
  #objectRegistryDialog .drawer-body{overflow:auto;min-height:0}
  #objectRegistryDialog .fields{grid-template-columns:repeat(2,minmax(0,1fr))}
  #objectRegistryDialog .drawer-foot{flex:none;display:flex;gap:8px 12px;flex-wrap:wrap;align-items:center}
  #objectRegistryDialog .drawer-foot .feedback{flex:1 1 220px;font-size:12px;overflow-wrap:anywhere}
  #objectRegistryDialog textarea{min-height:112px;resize:vertical;font-family:ui-monospace,monospace}
  @media(max-width:980px){.ao-entry>details>summary{grid-template-columns:minmax(0,1fr) auto 12px}.ao-last{grid-column:1/3;grid-row:2}.ao-entry>details>summary::after{grid-column:3;grid-row:1}}
  @media(max-width:720px){
    body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/objects"]){flex-direction:row;justify-content:space-between;gap:8px;margin-bottom:16px}
    body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/objects"]) .page-head-actions{width:auto;align-items:flex-end}
    .ao-toolbar{grid-template-columns:minmax(0,1fr) auto;padding:12px}
    .ao-toolbar label:first-child{grid-column:1/-1}
    .ao-entry>details>summary{padding:12px;gap:6px 10px}
    .ao-entry-body{padding-inline:12px}
    .ao-entry-body dl{grid-template-columns:64px minmax(0,1fr);gap:7px 10px}
    .ao-binding-row,.ao-coverage-row{grid-template-columns:minmax(0,1fr)}
    .ao-secondary{padding:12px}
    #objectRegistryDialog .fields{grid-template-columns:minmax(0,1fr)}
  }
`;

export const OPS_OBSERVABILITY_OBJECT_WORKSPACE_SCRIPT = `
      const aoTypes={service:'应用',host:'服务器',device:'设备',robot:'机器人',project:'项目',database:'数据库',gateway:'网关',unknown:'未分类'};
      let aoScope='',aoData=null,aoBindingsData=null,aoRead=0,aoReading=null,aoAttemptedAt=0,aoRegistryError='',aoBindingsError='',aoDenied=false,aoDialog=null,aoSavingBindings=false,aoOverviewReadFailed=false;
      const aoRows=new Map(),aoBindingRows=new Map();
      function objectWorkspaceIdentity(){return JSON.stringify([obsScopeVersion,obsAuthScopeKey(obsAuthState.me),obsActiveTenant(),adminTenantQuery(),opsAdminToken,opsTenantToken])}
      function aoCanAccess(){return !obsScopeBlocked&&!opsMemberMode&&!opsTenantMode&&Boolean(obsAuthState.me?.admin||opsAdminToken||state.config)}
      function aoKey(item){return JSON.stringify([item.owner,item.objectId])}
      function aoShortTarget(target){return target==='host/self'?'host/本机（自动解析主机名）':target}
      function aoSyncScope(){
        const identity=objectWorkspaceIdentity();if(identity===aoScope)return;
        aoScope=identity;aoRead++;aoData=null;aoBindingsData=null;aoReading=null;aoAttemptedAt=0;aoRegistryError='';aoBindingsError='';aoDenied=false;aoSavingBindings=false;aoOverviewReadFailed=false;
        aoRows.clear();aoBindingRows.clear();if(aoDialog){aoDialog.destroy();aoDialog=null}
        $('objectsContent')?.replaceChildren();
      }
      function aoNotice(id,message,retry){
        const root=$(id);if(!root)return;root.replaceChildren();if(!message)return;
        add(root,'span','',message);if(retry){const button=add(root,'button','btn','重试');button.type='button';button.addEventListener('click',()=>loadObjectRegistry(true))}
      }
      async function loadObjectRegistry(force=false){
        aoSyncScope();if(!aoCanAccess())return;
        if(aoReading&&!force)return aoReading;
        if(!force&&Date.now()-aoAttemptedAt<1000)return;
        aoAttemptedAt=Date.now();const identity=aoScope,read=++aoRead;
        const current=()=>identity===objectWorkspaceIdentity()&&read===aoRead&&aoCanAccess();
        const promise=Promise.allSettled([request('/api/ops/observability/object-registry'),request('/api/ops/observability/object-bindings')]).then(results=>{
          if(!current())return;
          const [registry,bindings]=results;
          aoDenied=results.some(item=>item.status==='rejected'&&item.reason?.status===403);
          if(aoDenied){if(aoDialog){aoDialog.destroy();aoDialog=null}aoData=null;aoBindingsData=null;aoRegistryError='当前身份没有读取告警对象的权限。';aoBindingsError='';renderObjectWorkspace();return}
          if(registry.status==='fulfilled'&&Array.isArray(registry.value.objects)&&registry.value.objects.every(item=>item&&typeof item.objectId==='string'&&typeof item.owner==='string')){
            aoData=registry.value.objects;aoRegistryError='';const loaded=$('objectLoadedAt');if(loaded)loaded.textContent=when(new Date().toISOString());
          }else aoRegistryError='对象注册表读取失败'+(aoData?' · 下方显示上次读取的结果':'');
          if(bindings.status==='fulfilled'&&Array.isArray(bindings.value.bindings)&&bindings.value.bindings.every(item=>item&&typeof item.ruleKey==='string'&&typeof item.objectId==='string'&&['default','custom'].includes(item.source))){aoBindingsData=bindings.value.bindings;aoBindingsError=''}
          else aoBindingsError='规则绑定读取失败'+(aoBindingsData?' · 下方显示上次读取的结果':'');
          renderObjectWorkspace();
        }).finally(()=>{if(identity===objectWorkspaceIdentity()&&read===aoRead)aoReading=null});
        aoReading=promise;return promise;
      }
      function ensureObjectWorkspace(){
        const root=$('objectsContent');if(!root||root.querySelector('.ao-workspace'))return;
        const workspace=add(root,'div','ao-workspace');workspace.dataset.alertObjectsLayer='1';workspace.setAttribute('data-alert-objects-layer','1');
        const panel=add(workspace,'section','ao-panel'),toolbar=add(panel,'div','ao-toolbar');
        const searchLabel=add(toolbar,'label','','查找对象'),search=add(searchLabel,'input');search.id='aoSearch';search.type='search';search.placeholder='名称、对象 ID 或标签';
        search.addEventListener('input',()=>{clearLinkedRegistryObject();renderObjectRows()});
        const typeLabel=add(toolbar,'label','','对象分类'),type=add(typeLabel,'select');type.id='aoTypeFilter';
        [['all','全部分类'],...Object.entries(aoTypes)].forEach(([value,label])=>{const option=add(type,'option','',label);option.value=value});
        type.addEventListener('change',()=>{clearLinkedRegistryObject();renderObjectRows()});
        const create=add(toolbar,'button','btn','手动登记');create.id='aoCreate';create.type='button';create.addEventListener('click',()=>openObjectRegistryEditor());
        const summary=add(panel,'p','ao-summary');summary.id='aoSummary';
        const linked=add(panel,'div','ao-read');linked.id='aoLinkedObject';linked.hidden=true;linked.setAttribute('role','status');
        add(linked,'span').id='aoLinkedLabel';
        const showAll=add(linked,'button','btn','取消定位');showAll.type='button';showAll.addEventListener('click',()=>{clearLinkedRegistryObject();renderObjectRows();search.focus()});
        const notice=add(panel,'div','ao-read');notice.id='aoRegistryNotice';notice.setAttribute('role','status');
        const overviewNotice=add(panel,'p','ao-read');overviewNotice.id='aoOverviewNotice';overviewNotice.setAttribute('role','status');
        const list=add(panel,'div');list.id='aoRegistryList';list.setAttribute('role','list');list.setAttribute('aria-label','接入对象');
        const coverage=add(workspace,'details','ao-secondary');coverage.id='aoCoverage';add(coverage,'summary','','策略覆盖与数据源').id='aoCoverageSummary';
        const filterLabel=add(coverage,'label','ao-coverage-filter','数据源分类'),filter=add(filterLabel,'select');filter.id='aoCoverageType';
        filter.addEventListener('change',renderObjectCoverage);
        const groups=add(coverage,'div');groups.id='aoCoverageList';
        const binding=add(workspace,'details','ao-secondary');binding.id='aoBindings';add(binding,'summary','','规则与对象绑定').id='aoBindingsSummary';
        add(binding,'p','ao-summary','自定义绑定优先于默认映射；清除自定义后恢复默认，下一轮评估生效。');
        const bindNotice=add(binding,'div','ao-read');bindNotice.id='aoBindingsNotice';bindNotice.setAttribute('role','status');
        const binds=add(binding,'div');binds.id='aoBindingList';
        const actions=add(binding,'div','ao-binding-actions'),save=add(actions,'button','btn','保存绑定变更');save.id='aoSaveBindings';save.type='button';save.addEventListener('click',saveObjectBindings);
        const feedback=add(actions,'span','feedback');feedback.id='aoBindingFeedback';feedback.setAttribute('role','status');
      }
      function renderObjects(){
        aoSyncScope();renderObjectWorkspace();
        if(state.view==='alerts'&&state.viewChild==='objects'&&(aoData===null||Date.now()-aoAttemptedAt>30000))loadObjectRegistry();
      }
      function renderObjectWorkspace(){
        ensureObjectWorkspace();if(!$('aoRegistryList'))return;
        if(!aoCanAccess()){aoNotice('aoRegistryNotice','等待确认运营权限…',false);$('aoCreate').hidden=true;return}
        $('aoCreate').hidden=aoDenied;
        aoNotice('aoRegistryNotice',aoRegistryError||(aoData===null?'正在读取对象注册表…':''),Boolean(aoRegistryError&&!aoDenied));
        aoNotice('aoBindingsNotice',aoBindingsError||(aoBindingsData===null?'正在读取规则绑定…':''),Boolean(aoBindingsError&&!aoDenied));
        $('aoBindingsSummary').textContent='规则与对象绑定'+(aoBindingsError?' · 读取失败':'');
        setObjectWorkspaceReadFailed(aoOverviewReadFailed);
        renderObjectRows();renderObjectCoverage();renderObjectBindings();
      }
      function setObjectWorkspaceReadFailed(failed){aoOverviewReadFailed=failed;const notice=$('aoOverviewNotice');if(notice)notice.textContent=failed&&state.overview?'巡检读取失败 · 事故与策略状态使用上次总览快照':''}
      function makeObjectRow(item){
        const key=aoKey(item),node=make('article','ao-entry');node.dataset.objectKey=key;node.setAttribute('role','listitem');
        const details=add(node,'details'),summary=add(details,'summary'),main=add(summary,'span');
        const name=add(main,'span','ao-name'),id=add(main,'span','ao-sub'),incident=add(main,'span','ao-incident'),type=add(summary,'span','ao-type'),last=add(summary,'span','ao-last');
        const body=add(details,'div','ao-entry-body'),facts=add(body,'dl'),values={};
        [['owner','来源'],['signals','信号'],['incidents','事故'],['labels','标签'],['first','首次登记']].forEach(([key,label])=>{add(facts,'dt','',label);values[key]=add(facts,'dd')});
        const actions=add(body,'div','ao-entry-actions'),edit=add(actions,'button','btn','编辑资料');edit.type='button';edit.addEventListener('click',()=>openObjectRegistryEditor(aoData?.find(row=>aoKey(row)===key)));
        const remove=add(body,'details','ao-remove');add(remove,'summary','','移除手动登记记录');add(remove,'p','','移除这条手动记录后，该对象的历史观测与事故仍会保留。');
        const confirm=add(remove,'button','btn','确认移除');confirm.type='button';
        const feedback=add(remove,'span','feedback');feedback.setAttribute('role','status');
        confirm.addEventListener('click',async()=>{
          const target=aoData?.find(row=>aoKey(row)===key);if(!target||target.owner!=='manual'||!aoCanAccess()||aoDenied||confirm.disabled)return;
          const identity=objectWorkspaceIdentity();confirm.disabled=true;feedback.textContent='正在移除…';
          try{await request('/api/ops/observability/object-registry?owner=manual&objectId='+encodeURIComponent(target.objectId),{method:'DELETE'});
            if(identity!==objectWorkspaceIdentity()||!aoCanAccess())return;
            aoRead++;aoReading=null;aoData=aoData.filter(row=>aoKey(row)!==key);renderObjectWorkspace();$('aoSearch')?.focus();toast('手动记录已移除');
          }catch(error){if(identity===objectWorkspaceIdentity())feedback.textContent='移除未确认，请刷新列表核对。'}finally{if(identity===objectWorkspaceIdentity())confirm.disabled=false}
        });
        return {node,details,summary,name,id,incident,type,last,values,edit,remove};
      }
      function linkedRegistryObject(){
        const raw=String(location.hash||'');const prefix='#alerts/objects?';
        return state.view==='alerts'&&state.viewChild==='objects'&&raw.startsWith(prefix)
          ? new URLSearchParams(raw.slice(prefix.length)).get('object')||'' : '';
      }
      function clearLinkedRegistryObject(){
        if(!linkedRegistryObject())return;
        history.replaceState(null,'','#alerts/objects');
      }
      function renderObjectRows(){
        const list=$('aoRegistryList');if(!list)return;
        const update=(node,value)=>{if(node.textContent!==value)node.textContent=value};
        const search=String($('aoSearch').value||'').trim().toLowerCase(),type=$('aoTypeFilter').value||'all';
        const linked=linkedRegistryObject();const all=aoData||[],incidents=Array.isArray(state.overview?.incidents)?state.overview.incidents:null;
        const count=item=>incidents?incidents.filter(row=>row.objectId===item.objectId&&['open','acknowledged','silenced'].includes(row.status)).length:0;
        const shown=all.filter(item=>linked?item.objectId===linked:(type==='all'||item.objectType===type)&&(!search||[item.displayName,item.objectId,item.owner,JSON.stringify(item.labels||{})].join(' ').toLowerCase().includes(search))).sort((a,b)=>count(b)-count(a)||(Date.parse(b.lastSeenAt)||0)-(Date.parse(a.lastSeenAt)||0));
        update($('aoSummary'),aoData?(shown.length===all.length?all.length+' 个接入对象':'显示 '+shown.length+' / '+all.length+' 个对象')+(all.length===200?' · 最近上报的 200 个对象':''):'');
        const linkedNotice=$('aoLinkedObject');if(linkedNotice)linkedNotice.hidden=!linked;
        const linkedLabel=$('aoLinkedLabel');if(linkedLabel)update(linkedLabel,linked?'定位到 '+linked+(shown.length>1?' · 请选择来源':''):'');
        const visible=new Set(shown.map(aoKey)),existing=new Set(all.map(aoKey)),focused=document.activeElement;
        for(const [key,row] of aoRows)if(!existing.has(key)){row.node.remove();aoRows.delete(key)}
        if(!shown.length){list.replaceChildren();if(aoData)add(list,'p','ao-empty',linked?'当前可见注册记录中没有这个对象':all.length?'没有匹配的对象':'暂无接入对象，可通过 OTLP 自动登记或手动登记');return}
        if(list.firstElementChild&&!list.firstElementChild.dataset.objectKey)list.replaceChildren();
        for(const [key,row] of aoRows)if(!visible.has(key))row.node.remove();
        shown.forEach((item,index)=>{
          const key=aoKey(item);let row=aoRows.get(key);if(!row){row=makeObjectRow(item);aoRows.set(key,row)}if(linked&&shown.length===1&&row.linkedObject!==linked){row.details.open=true;row.linkedObject=linked}else if(!linked)row.linkedObject=''
          update(row.name,item.displayName||item.objectId);update(row.id,item.objectId);update(row.type,aoTypes[item.objectType]||item.objectType);
          update(row.last,item.lastSeenAt?(item.owner==='manual'?'最近登记 ':'最近上报 ')+when(item.lastSeenAt):'上报时间未确认');
          update(row.values.owner,item.owner==='manual'?'手动登记':item.owner);
          update(row.values.signals,(item.signalKinds||[]).join(' / ')||'尚无信号');
          const currentCount=count(item);row.incident.hidden=Boolean(incidents&&!currentCount);row.incident.dataset.unknown=String(!incidents);update(row.incident,incidents?currentCount+' 条进行中事故':'事故状态未确认');
          update(row.values.incidents,incidents?currentCount+' 条进行中事故（'+(aoOverviewReadFailed?'上次总览快照':'当前总览范围')+'）':'事故状态未确认');
          update(row.values.labels,Object.entries(item.labels||{}).map(([key,value])=>key+' = '+(typeof value==='object'?JSON.stringify(value):String(value))).join('\\n')||'暂无标签');
          update(row.values.first,item.firstSeenAt?when(item.firstSeenAt):'未记录');row.remove.hidden=item.owner!=='manual';
          row.edit.setAttribute('aria-label','编辑 '+(item.displayName||item.objectId)+' 资料');
          if(list.children[index]!==row.node)list.insertBefore(row.node,list.children[index]||null);
        });
        if(focused&&focused!==document.activeElement&&list.contains(focused))focused.focus({preventScroll:true});
      }
      function renderObjectCoverage(){
        const root=$('aoCoverageList'),filter=$('aoCoverageType');if(!root)return;
        const groups=new Map(),hosts=(aoData||[]).filter(item=>item.objectType==='host'&&item.owner==='platform'&&item.labels?.signal_source==='node_exporter'&&item.labels?.role==='production'),host=hosts.length===1?hosts[0]:null;
        for(const def of state.config?.definitions||[]){
          let name=dataSourceName(def);if(['Prometheus · 本机指标','systemd / 本机'].includes(name))name='服务器 · '+(host?.displayName||'本机')+(host?.labels?.ip?' ('+host.labels.ip+')':'');
          const type=name.startsWith('服务器')?'服务器':name.includes('Nginx')||name.includes('网关')?'网关':name.includes('PostgreSQL')?'数据库':name.includes('拨测')?'拨测':name.includes('SLO')?'可靠性':name.includes('遥测')?'应用':'巡检';
          const group=groups.get(name)||{name,type,rules:0,firing:0,unknown:0,disabled:0,observing:0};group.rules++;
          const rule=state.config.rules?.[def.key],status=rule?ruleEvaluationStatus(rule,checkStatus(def.key)):'unknown';
          if(['critical','warning'].includes(status))group.firing++;if(['unknown','stale'].includes(status))group.unknown++;if(status==='disabled')group.disabled++;if(status==='observing')group.observing++;
          groups.set(name,group);
        }
        const types=[...new Set([...groups.values()].map(item=>item.type))],signature=JSON.stringify(types);
        if(filter.dataset.options!==signature){const chosen=filter.value;filter.replaceChildren();[['all','全部分类'],...types.map(type=>[type,type])].forEach(([value,label])=>{const option=add(filter,'option','',label);option.value=value});filter.value=types.includes(chosen)?chosen:'all';filter.dataset.options=signature}
        root.replaceChildren();
        const unconfirmed=[...groups.values()].reduce((sum,item)=>sum+item.unknown,0);$('aoCoverageSummary').textContent='策略覆盖与数据源'+(unconfirmed?' · '+unconfirmed+' 条状态未确认':'');
        for(const item of groups.values())if(filter.value==='all'||item.type===filter.value){
          const row=add(root,'div','ao-coverage-row'),main=add(row,'div');add(main,'strong','',item.name);add(main,'p','',item.type+' · '+item.rules+' 条规则');
          add(row,'span','',item.firing||item.unknown?item.firing+' 条告警中'+(item.unknown?' · '+item.unknown+' 条状态未确认':''):item.disabled===item.rules?'策略均已停用':item.observing?item.observing+' 条观察中':'本轮无告警'+(item.disabled?' · '+item.disabled+' 条停用':''));
        }
        if(!groups.size)add(root,'p','ao-empty',state.config?'暂无覆盖策略':'等待策略配置与巡检数据');
      }
      function renderObjectBindings(){
        const root=$('aoBindingList');if(!root)return;
        $('aoSaveBindings').disabled=aoSavingBindings||aoDenied||!aoBindingsData||Boolean(aoBindingsError);
        if(!aoBindingsData){root.replaceChildren();aoBindingRows.clear();return}
        const defs=state.config?.definitions||[],keys=new Set(defs.map(def=>def.key)),targets=[...new Set((aoData||[]).map(item=>item.objectId))].sort(),focused=document.activeElement;
        for(const [key,row] of aoBindingRows)if(!keys.has(key)){row.node.remove();aoBindingRows.delete(key)}
        defs.forEach((def,index)=>{
          const binding=aoBindingsData.find(item=>item.ruleKey===def.key);let row=aoBindingRows.get(def.key);
          if(!row){const node=make('div','ao-binding-row'),main=add(node,'div'),name=add(main,'strong'),effective=add(main,'p'),label=add(node,'label','','自定义绑定'),select=add(label,'select');select.setAttribute('aria-label',def.title+' 自定义绑定');row={node,name,effective,select,dirty:false};select.addEventListener('change',()=>{row.dirty=true});aoBindingRows.set(def.key,row)}
          row.name.textContent=def.title;row.effective.textContent=binding?(binding.source==='custom'?'自定义 · ':'默认 · ')+aoShortTarget(binding.objectId):'当前生效对象未确认';
          const initial=binding?.source==='custom'?binding.objectId:'',dirty=row.dirty||(row.select.dataset.initial!==undefined&&row.select.value!==row.select.dataset.initial);
          const selected=dirty?row.select.value:initial,options=[...new Set([...targets,initial,selected].filter(Boolean))],signature=JSON.stringify(options);
          if(row.select.dataset.options!==signature){row.select.replaceChildren();const none=add(row.select,'option','','使用默认映射');none.value='';options.forEach(value=>{const option=add(row.select,'option','',aoShortTarget(value)+(targets.includes(value)?'':'（当前注册表未列出）'));option.value=value});row.select.dataset.options=signature}
          row.select.value=selected;row.select.dataset.initial=initial;
          row.select.disabled=aoDenied||Boolean(aoBindingsError)||!binding;
          if(root.children[index]!==row.node)root.insertBefore(row.node,root.children[index]||null);
        });
        if(focused&&focused!==document.activeElement&&root.contains(focused))focused.focus({preventScroll:true});
      }
      async function saveObjectBindings(){
        if(!aoCanAccess()||aoDenied||aoSavingBindings||!aoBindingsData||aoBindingsError)return;
        const bindings={};for(const [key,row] of aoBindingRows)if(row.select.value!==row.select.dataset.initial)bindings[key]=row.select.value||null;
        if(!Object.keys(bindings).length){setFeedback('aoBindingFeedback','没有改动');return}
        const identity=objectWorkspaceIdentity();aoSavingBindings=true;$('aoSaveBindings').disabled=true;setFeedback('aoBindingFeedback','正在保存…');
        try{
          await request('/api/ops/observability/object-bindings',{method:'PUT',body:JSON.stringify({bindings})});
          if(identity!==objectWorkspaceIdentity()||!aoCanAccess())return;
          await loadObjectRegistry(true);if(identity!==objectWorkspaceIdentity())return;
          const confirmed=!aoBindingsError&&Object.entries(bindings).every(([key,value])=>{const actual=aoBindingsData?.find(item=>item.ruleKey===key);return actual&&(value===null?actual.source==='default':actual.source==='custom'&&actual.objectId===value)});
          if(!confirmed)throw new Error('binding_save_unconfirmed');
          for(const [key,value] of Object.entries(bindings)){const row=aoBindingRows.get(key);if(row){row.select.dataset.initial=value||'';row.dirty=row.select.value!==(value||'')}}
          const newer=Object.keys(bindings).some(key=>{const row=aoBindingRows.get(key);return row&&row.select.value!==row.select.dataset.initial});
          setFeedback('aoBindingFeedback',newer?'已保存提交时的绑定，当前新选择尚未保存。':'绑定已保存，下一轮评估生效。',true);
        }catch(error){if(identity===objectWorkspaceIdentity())setFeedback('aoBindingFeedback','保存结果未确认，请刷新核对；当前选择已保留。',false)}
        finally{if(identity===objectWorkspaceIdentity()){aoSavingBindings=false;renderObjectBindings()}}
      }
      function openObjectRegistryEditor(item){
        if(!aoCanAccess()||aoDenied)return;
        if(item&&!aoData?.some(row=>aoKey(row)===aoKey(item)))return;
        if(aoDialog)aoDialog.destroy();
        const identity=objectWorkspaceIdentity(),dialog=OpsUI.dialog({id:'objectRegistryDialog',label:item?'编辑对象资料':'手动登记对象',closeOnEscape:true,closeOnBackdrop:true});aoDialog=dialog;
        document.body.appendChild(dialog.shell);dialog.panel.className='drawer';
        const head=add(dialog.panel,'div','drawer-head');add(head,'h2','',item?'编辑对象资料':'手动登记对象');const close=add(head,'button','icon-btn','关闭');close.type='button';close.addEventListener('click',dialog.close);
        const body=add(dialog.panel,'div','drawer-body'),fields=add(body,'div','fields');
        const type=selectField(fields,'aoEditType','对象分类',item?.objectType||'service',Object.entries(aoTypes));type.disabled=Boolean(item);
        const id=field(fields,'aoEditId','对象 ID',item?.objectId||'');id.readOnly=Boolean(item);id.maxLength=160;id.placeholder='如 service/studio-web';
        const name=field(fields,'aoEditName','显示名',item?.displayName||'');name.maxLength=160;
        const labels=field(fields,'aoEditLabels','标签（JSON 对象）',JSON.stringify(item?.labels||{},null,2),'textarea',true);
        add(body,'p','hint','标签最多 16 项，键和值最长 120 个字符。保持原文时保留已有标签。');
        const initialLabels=labels.value,foot=add(dialog.panel,'div','drawer-foot'),feedback=add(foot,'span','feedback');feedback.setAttribute('role','status');
        const cancel=add(foot,'button','btn','取消');cancel.type='button';cancel.addEventListener('click',dialog.close);
        const save=add(foot,'button','btn primary',item?'保存资料':'登记对象');save.type='button';
        const draft=()=>JSON.stringify([type.value,id.value,name.value,labels.value]);
        save.addEventListener('click',async()=>{
          if(save.disabled||identity!==objectWorkspaceIdentity()||!aoCanAccess()||aoDenied)return;
          const objectId=id.value.trim(),displayName=name.value.trim();let parsed;
          if(!/^[a-z]+\\/[^\\s/]+(?:\\/[^\\s/]+)*$/.test(objectId)||objectId.length>160){feedback.textContent='对象 ID 请使用 type/id 格式，且不含空格。';id.focus();return}
          try{parsed=JSON.parse(labels.value);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||Object.keys(parsed).length>16||Object.entries(parsed).some(([key,value])=>!key.trim()||key.length>120||typeof value!=='string'||value.length>120))throw new Error()}
          catch(error){if(!item||labels.value!==initialLabels){feedback.textContent='标签请填写 JSON 对象，值使用文本，最多 16 项。';labels.focus();return}}
          const submitted=draft(),payload=item?{owner:item.owner,objectId,displayName,...(labels.value===initialLabels?{}:{labels:parsed})}:{objectType:type.value,objectId,displayName,labels:parsed};
          save.disabled=true;feedback.textContent='正在保存…';
          try{
            await request('/api/ops/observability/object-registry',{method:item?'PATCH':'POST',body:JSON.stringify(payload)});
            if(identity!==objectWorkspaceIdentity()||!aoCanAccess())return;
            await loadObjectRegistry(true);if(identity!==objectWorkspaceIdentity())return;
            const actual=aoData?.find(row=>row.objectId===objectId&&row.owner===(item?.owner||'manual'));
            if(aoRegistryError||!actual||actual.displayName!==(displayName||(!item?objectId:''))||(payload.labels&&JSON.stringify(Object.entries(actual.labels||{}).sort())!==JSON.stringify(Object.entries(payload.labels).map(([key,value])=>[key.trim(),String(value).trim()]).sort())))throw new Error('object_save_unconfirmed');
            if(draft()===submitted){dialog.close();toast(item?'对象资料已保存':'对象已登记')}
            else feedback.textContent='已保存提交时的内容，当前新输入尚未保存。';
          }catch(error){if(identity===objectWorkspaceIdentity())feedback.textContent='保存结果未确认，请刷新列表核对；输入已保留。'}
          finally{if(identity===objectWorkspaceIdentity())save.disabled=false}
        });
        dialog.open();name.focus();
      }
      $('refresh')?.addEventListener('click',()=>{if(state.view==='alerts'&&state.viewChild==='objects')loadObjectRegistry(true)});
`;
