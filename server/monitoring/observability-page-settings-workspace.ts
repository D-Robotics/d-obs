export const OPS_OBSERVABILITY_SETTINGS_WORKSPACE_STYLE = `
  body.ops-observability[data-restraint-view=platform] .page-head:has(~ #view-platform:is([data-active-module="platform/general"],[data-active-module="platform/probing"],[data-active-module="platform/logs"],[data-active-module="platform/heal"])) .workspace-facts:not(:has(.scope-status:is(.error,.unauthorized))){display:none}
  #settingsActions[hidden],#settingsNotices[hidden],#settingsNotices [hidden]{display:none!important}
  #view-platform .settings-card{padding:14px;min-width:0}
  #view-platform .settings-card h2{margin:0 0 14px;font-size:15px}
  #view-platform .settings-card .fields{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px}
  #view-platform .settings-card .field{min-width:0}
  #view-platform .settings-card .field>label{font-size:12px;color:var(--muted)}
  #view-platform .settings-card :is(input:not([type=checkbox]),textarea){box-sizing:border-box;min-width:0;width:100%;padding:7px 9px;border:1px solid var(--line2);border-radius:7px;background:var(--panel);color:var(--text);font:inherit;font-size:13px}
  #view-platform .settings-card input:not([type=checkbox]){min-height:38px}
  #view-platform .settings-card textarea{min-height:170px;line-height:1.6;resize:vertical}
  .settings-copy,.settings-status,.settings-config-note{margin:0 0 14px;font-size:12px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere}
  .settings-status[data-status=warning]{color:var(--amber,var(--text))}
  .settings-card details>summary{cursor:pointer;font-size:13px;font-weight:650}
  .settings-card details[open]>summary{margin-bottom:12px}
  .settings-card .settings-credentials{margin-top:16px;border-top:1px solid var(--line);padding-top:12px}
  .settings-card .btn{margin-top:12px;min-height:34px}
  #settingsNotices{margin-bottom:12px;min-width:0;scroll-margin-top:88px}
  #settingsNotices .settings-source{border:1px solid var(--line);border-radius:9px;background:var(--panel);padding:12px 14px;font-size:12px;line-height:1.6}
  #settingsNotices .settings-source>summary{cursor:pointer;font-size:13px;font-weight:650}
  #settingsNotices .settings-source[open]>summary{margin-bottom:10px}
  .settings-source-keys{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--muted);margin:8px 0 12px}
  #settingsPinFeedback{display:block;font-size:12px;margin-top:8px;overflow-wrap:anywhere}
  #settingsReadStatus{margin:0 0 12px;font-size:12px;line-height:1.6;color:var(--muted)}
  #settingsReadStatus:empty{display:none}
  #settingsActions{position:sticky;bottom:16px;z-index:5;display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin-top:14px;padding:12px 110px 12px 14px;background:var(--panel);border:1px solid var(--line);border-radius:9px;box-shadow:0 4px 18px color-mix(in srgb,var(--text) 8%,transparent)}
  #settingsActions .feedback{flex:1 1 240px;margin:0;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
  #settingsActions .feedback:empty{display:none}
  @media(max-width:720px){
    #view-platform .settings-card{padding:12px}
    #view-platform .settings-card .fields{grid-template-columns:minmax(0,1fr)}
    #settingsActions{bottom:80px;padding:12px 104px 12px 12px}
    body.ops-observability[data-restraint-view=platform] .page-head:has(~ #view-platform:is([data-active-module="platform/general"],[data-active-module="platform/probing"],[data-active-module="platform/logs"],[data-active-module="platform/heal"])){flex-direction:row;justify-content:space-between;gap:8px;margin-bottom:16px}
    body.ops-observability[data-restraint-view=platform] .page-head:has(~ #view-platform:is([data-active-module="platform/general"],[data-active-module="platform/probing"],[data-active-module="platform/logs"],[data-active-module="platform/heal"])) .page-head-actions{width:auto;align-items:flex-end}
  }
`;

export const OPS_OBSERVABILITY_SETTINGS_WORKSPACE_SCRIPT = `
      const settingsPanes={general:{title:'评估器设置',root:'settingsContentGeneral'},probing:{title:'拨测设置',root:'settingsContentProbing'},logs:{title:'日志签名',root:'settingsContentLogs'},heal:{title:'自愈设置',root:'settingsContentHeal'}};
      const settingsControls=new Map(),settingsMessages=new Map();
      let settingsScope='',settingsBuilt=false,settingsSaving='',settingsPinning=false,settingsReadFailed=false,settingsSourceUi=null,settingsCanaryState=null,settingsAutoState=null;
      function settingsIdentity(){return JSON.stringify([obsScopeVersion,obsAuthScopeKey(obsAuthState.me),obsActiveTenant(),adminTenantQuery(),opsAdminToken,opsTenantToken])}
      function settingsCanWrite(){return !obsScopeBlocked&&!opsMemberMode&&!opsTenantMode&&Boolean(obsAuthState.me?.admin||opsAdminToken||state.config)}
      function settingsCurrentPane(){return state.view==='platform'&&settingsPanes[state.viewChild]?state.viewChild:''}
      function settingsText(node,value){if(node&&node.textContent!==value)node.textContent=value}
      function settingsRaw(control){return control.kind==='boolean'?control.node.checked:String(control.node.value)}
      function settingsInitial(control){
        if(control.kind==='secret')return '';
        const value=state.config?.[control.section]?.[control.key];
        return control.kind==='boolean'?Boolean(value):control.kind==='lines'?(Array.isArray(value)?value.join('\\n'):''):value==null?'':String(value);
      }
      function settingsSyncScope(){
        const identity=settingsIdentity();if(identity===settingsScope)return;
        settingsScope=identity;settingsBuilt=false;settingsSaving='';settingsPinning=false;settingsReadFailed=false;settingsSourceUi=null;
        settingsControls.clear();settingsMessages.clear();
        Object.values(settingsPanes).forEach(pane=>$(pane.root)?.replaceChildren());$('settingsNotices')?.replaceChildren();
        const actions=$('settingsActions');if(actions)actions.hidden=true;
      }
      function addSettingsControl(parent,pane,id,label,section,key,kind='text',options={}){
        let node;
        if(kind==='boolean'){const box=add(parent,'div','field full');node=switchField(box,id,label,false)}
        else node=field(parent,id,label,'',kind==='lines'?'textarea':kind==='secret'?'password':kind==='number'?'number':'text',Boolean(options.full));
        if(options.maxLength)node.maxLength=options.maxLength;
        if(kind==='number'){node.min=String(options.min);node.max=String(options.max);node.step='1'}
        const control={node,pane,section,key,kind,label,...options,initial:kind==='boolean'?false:'',edited:false};settingsControls.set(id,control);
        const change=()=>{control.edited=true;settingsMessages.delete(pane);renderSettingsActions()};node.addEventListener('input',change);node.addEventListener('change',change);
        return node;
      }
      function syncSettingsControls(submitted){
        for(const [id,control] of settingsControls){
          const raw=settingsRaw(control),initial=settingsInitial(control);control.initial=initial;
          if(submitted?.has(id)&&raw===submitted.get(id))control.edited=false;
          if(!control.edited){if(control.kind==='boolean')control.node.checked=initial;else control.node.value=initial}
        }
      }
      function buildSettingsWorkspace(){
        for(const [pane,definition] of Object.entries(settingsPanes)){
          const root=$(definition.root);if(!root)continue;root.replaceChildren();
          const card=add(root,'section','panel settings-card');
          if(pane==='general'){
            add(card,'h2','','巡检开关');const fields=add(card,'div','fields');
            addSettingsControl(fields,pane,'globalEnabled','启用告警评估','global','enabled','boolean');
            addSettingsControl(fields,pane,'globalEnvironment','环境标签','global','environmentLabel','text',{full:true,required:true,maxLength:80});
            add(card,'p','settings-copy','通知投递与降噪在通知模板中配置。');
          }else if(pane==='probing'){
            add(card,'h2','','Canary 配置');settingsCanaryState=add(card,'p','settings-status');settingsCanaryState.setAttribute('role','status');
            const fields=add(card,'div','fields');
            addSettingsControl(fields,pane,'syntheticInterval','拨测间隔（分钟）','synthetic','intervalMinutes','number',{min:5,max:1440});
            addSettingsControl(fields,pane,'syntheticUser','Canary 账号','synthetic','username','text',{maxLength:160});
            const credentials=add(card,'details','settings-credentials');add(credentials,'summary','','修改 Canary 密码');
            const secretFields=add(credentials,'div','fields');addSettingsControl(secretFields,pane,'syntheticPassword','Canary 密码','synthetic','password','secret',{full:true,maxLength:256});
            add(credentials,'p','settings-copy','留空保留已保存的密码。');
            const rules=add(card,'button','btn','查看三条拨测策略');rules.type='button';rules.addEventListener('click',()=>{
              state.category='probe';state.statusFilter='all';state.search='synthetic-';const search=$('ruleSearch');if(search)search.value=state.search;setView('alerts/rules');renderRules();
            });
            add(card,'p','settings-copy','拨测会执行真实登录、AI 对话和只读工具调用，并消耗少量 AI 额度。凭据已保存不代表拨测已成功，以实际评估为准。');
          }else if(pane==='logs'){
            add(card,'h2','','固定文本匹配与安全白名单');add(card,'p','settings-copy','应用 journal 与 PostgreSQL 日志每行一个签名，不使用正则；安全白名单支持每行一条 IPv4/IPv6 或 CIDR，原始日志不会进入通知。');
            const fields=add(card,'div','fields');
            addSettingsControl(fields,pane,'appSignatures','应用 journal 签名','logSignatures','application','lines',{full:true});
            addSettingsControl(fields,pane,'pgSignatures','PostgreSQL 签名','logSignatures','postgres','lines',{full:true});
            addSettingsControl(fields,pane,'sshTrustedIps','SSH 可信来源 IP / CIDR','security','sshTrustedIps','lines',{full:true,ipList:true});
            addSettingsControl(fields,pane,'nginxTrustedIps','Nginx CC 豁免 IP / CIDR','security','nginxTrustedIps','lines',{full:true,ipList:true});
          }else{
            add(card,'h2','','自动恢复');settingsAutoState=add(card,'p','settings-status');
            const fields=add(card,'div','fields');
            addSettingsControl(fields,pane,'autoRemediation','新事故或升级时申请自动执行白名单剧本','global','autoRemediation','boolean');
            addSettingsControl(fields,pane,'remediationCooldown','剧本冷却（分钟）','global','remediationCooldownMinutes','number',{min:1,max:720});
            const explanation=add(card,'details','settings-credentials');add(explanation,'summary','','执行条件与手动处置');
            add(explanation,'p','settings-copy','自动恢复按首个匹配的剧本申请执行，仍受生产环境、剧本开关与冷却门禁约束。手动处置沿告警证据中的提案与审批流程进行。');
          }
        }
        const notices=$('settingsNotices');if(notices){
          notices.replaceChildren();const read=add(notices,'p');read.id='settingsReadStatus';read.setAttribute('role','status');
          const missing=add(notices,'p','settings-config-note'),source=add(notices,'details','settings-source'),summary=add(source,'summary','','配置来源');summary.id='settingsSourceSummary';
          const origin=add(source,'p','settings-copy'),defaults=add(source,'p','settings-source-keys'),external=add(source,'p','settings-source-keys');
          const pin=add(source,'button','btn','固定内置规则到配置文件');pin.type='button';pin.addEventListener('click',pinSettingsDefaults);
          const feedback=add(source,'span','feedback');feedback.id='settingsPinFeedback';feedback.setAttribute('role','status');
          settingsSourceUi={missing,source,summary,origin,defaults,external,pin};
        }
        settingsBuilt=true;syncSettingsControls();
      }
      function renderSettings(){
        settingsSyncScope();const pane=settingsCurrentPane(),actions=$('settingsActions'),notices=$('settingsNotices');
        if(actions)actions.hidden=!pane||!state.config||!settingsCanWrite();if(notices)notices.hidden=!pane;
        if(!state.config)return;if(!settingsBuilt)buildSettingsWorkspace();syncSettingsControls();
        const config=state.config,keys=['synthetic-login','synthetic-ai-chat','synthetic-tool-call'],known=keys.every(key=>typeof config.rules?.[key]?.enabled==='boolean'),enabled=keys.filter(key=>config.rules?.[key]?.enabled).length,ready=Boolean(config.synthetic?.username&&config.synthetic.passwordConfigured);
        if(settingsCanaryState){settingsText(settingsCanaryState,(ready?'Canary 凭据已保存':'Canary 凭据未完整')+(known?' · '+enabled+' 条拨测策略已启用':' · 策略启用状态待确认'));settingsCanaryState.dataset.status=!ready&&known&&enabled?'warning':'info'}
        const password=settingsControls.get('syntheticPassword');if(password)password.node.placeholder=config.synthetic?.passwordConfigured?'已配置，留空保留':'填写后保存';
        if(settingsAutoState)settingsAutoState.textContent=config.global.autoRemediation?'自动执行申请已启用，仍受剧本准入与冷却限制。':'自动执行申请未启用。';
        if(settingsSourceUi){
          const defaults=Array.isArray(config.defaultOnlyRuleKeys)?config.defaultOnlyRuleKeys:[],external=Array.isArray(config.unmanagedRuleKeys)?config.unmanagedRuleKeys:[];
          const sourceLabel=config.configSource==='postgres'?'PostgreSQL 真源':config.configSource==='file'?'本机配置文件':'内置默认值';
          const ui=settingsSourceUi;ui.missing.hidden=config.configFilePresent!==false;ui.missing.textContent='配置文件尚未建立，当前显示内置默认值。首次保存会创建配置文件。';
          ui.summary.textContent='配置来源 · '+sourceLabel+(defaults.length?' · '+defaults.length+' 条内置规则未固定':'')+(external.length?' · '+external.length+' 条外部规则':'');
          ui.origin.textContent=config.configSource==='postgres'?'当前读源：PostgreSQL（集群一致读源；面板保存会同步写回本机配置备份，手工改写磁盘 JSON 不会生效，跨源同步请使用 npm run ops:alert-config-sync）。':config.configFilePresent===true?'当前读源：本机配置文件（未启用中心库同步或已回落本机文件）。':config.configFilePresent===false?'当前使用内置默认配置。':'配置文件状态未确认。';
          ui.defaults.hidden=!defaults.length;ui.defaults.textContent='未固定的内置规则会跟随默认配置更新；固定后将当前值写入配置文件。\\n'+defaults.join('、');
          ui.external.hidden=!external.length;ui.external.textContent='以下规则由其它系统管理，本面板不编辑或删除：\\n'+external.join('、');
          ui.pin.hidden=!defaults.length;ui.pin.disabled=settingsPinning||Boolean(settingsSaving)||!settingsCanWrite();
        }
        setSettingsWorkspaceReadFailed(settingsReadFailed);renderSettingsActions();
      }
      function renderSettingsActions(){
        const pane=settingsCurrentPane(),button=$('saveSettings'),actions=$('settingsActions');if(actions)actions.hidden=!pane||!state.config||!settingsCanWrite();if(!button||!pane)return;
        button.textContent='保存'+settingsPanes[pane].title;button.disabled=Boolean(settingsSaving)||settingsPinning||!settingsCanWrite();
        const message=settingsSaving?{text:'正在保存'+settingsPanes[settingsSaving].title+'…',ok:true}:settingsMessages.get(pane);
        const dirty=[...settingsControls.values()].some(control=>control.pane===pane&&settingsRaw(control)!==control.initial);
        setFeedback('settingsFeedback',message?.text||(dirty?'本页有未保存修改':''),message?.ok!==false);
      }
      function updateSettingsNoticeVisibility(){
        const root=$('settingsNotices'),config=state.config;if(!root)return;
        const source=Boolean(config&&(config.configSource==='postgres'||config.configFilePresent!==true||config.defaultOnlyRuleKeys?.length||config.unmanagedRuleKeys?.length||$('settingsPinFeedback')?.textContent));
        if(settingsSourceUi)settingsSourceUi.source.hidden=!source;
        root.hidden=!settingsCurrentPane()||!config||!(source||settingsReadFailed);
      }
      function setSettingsWorkspaceReadFailed(failed){settingsReadFailed=failed;const read=$('settingsReadStatus');if(read)settingsText(read,failed&&state.config?'刷新失败 · 当前显示上次读取的设置，草稿已保留':'');updateSettingsNoticeVisibility()}
      function settingsPatch(pane){
        const patch={};for(const [id,control] of settingsControls){if(control.pane!==pane)continue;
          let value=settingsRaw(control);
          if(control.kind==='number'){if(!String(value).trim()||!Number.isInteger(Number(value))||Number(value)<control.min||Number(value)>control.max)return {error:control.label+'请填写 '+control.min+'–'+control.max+' 的整数。',id};value=Number(value)}
          else if(control.kind==='text')value=String(value).trim();
          else if(control.kind==='lines'){value=String(value).split(/\\r?\\n/).map(line=>line.trim()).filter(Boolean);if(control.ipList){if(value.length>50||value.some(line=>!/^[0-9a-fA-F:.]{2,45}(?:\\/\\d{1,3})?$/.test(line)))return {error:control.label+'最多 50 行，每行需为合法 IPv4/IPv6 或 CIDR。',id}}else if(value.length>30||value.some(line=>line.length<2||line.length>160))return {error:control.label+'最多 30 行，每行 2–160 个字符。',id}}
          if(control.required&&!value)return {error:'请填写'+control.label+'。',id};
          if(control.maxLength&&String(value).length>control.maxLength)return {error:control.label+'超出允许长度。',id};
          if(control.kind==='secret'){if(!value)continue}
          else {const currentVal=control.kind==='lines'?(Array.isArray(state.config?.[control.section]?.[control.key])?state.config[control.section][control.key]:[]):state.config?.[control.section]?.[control.key];if(JSON.stringify(value)===JSON.stringify(currentVal))continue}
          if(!patch[control.section])patch[control.section]={};patch[control.section][control.key]=value;
        }return {patch};
      }
      function settingsSaveConfirmed(config,patch){
        if(!config?.global||!config.synthetic||!Array.isArray(config.logSignatures?.application)||!Array.isArray(config.logSignatures?.postgres)||!Array.isArray(config.definitions)||!config.rules||typeof config.global.enabled!=='boolean'||typeof config.global.autoRemediation!=='boolean'||typeof config.global.environmentLabel!=='string'||typeof config.synthetic.username!=='string'||typeof config.synthetic.passwordConfigured!=='boolean'||!Number.isFinite(config.synthetic.intervalMinutes)||!Number.isFinite(config.global.remediationCooldownMinutes)||typeof config.notification?.enabled!=='boolean')return false;
        return Object.entries(patch).every(([section,values])=>Object.entries(values).every(([key,value])=>key==='password'?config.synthetic.passwordConfigured===true:JSON.stringify(config[section]?.[key])===JSON.stringify(value)));
      }
      async function saveSettings(){
        const pane=settingsCurrentPane();if(!pane||!settingsCanWrite()||settingsSaving||settingsPinning||!settingsBuilt)return;
        const draft=settingsPatch(pane);if(draft.error){settingsMessages.set(pane,{text:draft.error,ok:false});renderSettingsActions();const node=settingsControls.get(draft.id)?.node;let disclosure=node?.closest('details');while(disclosure){disclosure.open=true;disclosure=disclosure.parentElement?.closest('details')}node?.focus();return}
        const controls=[...settingsControls].filter(([,control])=>control.pane===pane),submitted=new Map(controls.map(([id,control])=>[id,settingsRaw(control)]));
        if(!Object.keys(draft.patch).length){controls.forEach(([,control])=>{control.edited=false});syncSettingsControls();settingsMessages.set(pane,{text:'本页没有改动。',ok:true});renderSettingsActions();return}
        const identity=settingsIdentity();settingsSaving=pane;renderSettingsActions();
        try{
          const data=await request('/api/ops/observability/config',{method:'PUT',body:JSON.stringify(draft.patch)});
          if(identity!==settingsIdentity()||!settingsCanWrite())return;if(!settingsSaveConfirmed(data.config,draft.patch))throw new Error('settings_save_unconfirmed');
          state.config=data.config;syncSettingsControls(submitted);
          const newer=controls.some(([,control])=>settingsRaw(control)!==control.initial);
          settingsMessages.set(pane,{text:newer?'已保存提交时的内容，本页新输入尚未保存。':settingsPanes[pane].title+'已保存。',ok:true});
          renderSettings();if(typeof loadAll==='function')loadAll();
        }catch(error){if(identity===settingsIdentity())settingsMessages.set(pane,{text:'保存结果未确认，请刷新核对；本页草稿已保留。',ok:false})}
        finally{if(identity===settingsIdentity()){settingsSaving='';renderSettingsActions()}}
      }
      async function pinSettingsDefaults(){
        const keys=state.config?.defaultOnlyRuleKeys;if(!settingsCurrentPane()||!settingsCanWrite()||settingsSaving||settingsPinning||!Array.isArray(keys)||!keys.length||!settingsSourceUi)return;
        const submitted=[...keys],identity=settingsIdentity();settingsPinning=true;settingsSourceUi.pin.disabled=true;renderSettingsActions();setFeedback('settingsPinFeedback','正在固定配置…');
        try{
          const data=await request('/api/ops/observability/config',{method:'PUT',body:JSON.stringify({pinRuleKeys:submitted})});
          if(identity!==settingsIdentity()||!settingsCanWrite())return;
          if(data.config?.configFilePresent!==true||!Array.isArray(data.config?.defaultOnlyRuleKeys)||submitted.some(key=>data.config.defaultOnlyRuleKeys.includes(key))||!settingsSaveConfirmed(data.config,{}))throw new Error('settings_pin_unconfirmed');
          state.config=data.config;renderSettings();setFeedback('settingsPinFeedback','已将 '+submitted.length+' 条规则固定到配置文件。',true);settingsSourceUi.summary.focus({preventScroll:true});if(typeof loadAll==='function')loadAll();
        }catch(error){if(identity===settingsIdentity())setFeedback('settingsPinFeedback','固定结果未确认，请刷新配置来源后核对。',false)}
        finally{if(identity===settingsIdentity()){settingsPinning=false;renderSettings()}}
      }
`;
