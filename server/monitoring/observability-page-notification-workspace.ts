export const OPS_OBSERVABILITY_NOTIFICATION_WORKSPACE_STYLE = `
  body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/channels"]) .workspace-facts:not(:has(.scope-status:is(.error,.unauthorized))){display:none}
  #templateSummary,#templateEditorZone,.notification-credential{scroll-margin-top:88px}
  #templateSummary[hidden],#templateEditorZone [hidden]{display:none!important}
  .notification-read{margin:0 0 12px;font-size:12px;line-height:1.6;color:var(--muted)}
  .notification-read:empty{display:none}
  .notification-overview,.notification-contacts,.notification-section{min-width:0;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
  .notification-overview{padding:14px}
  #policyContent{display:grid;gap:12px}
  .notification-overview .notification-hint{margin:12px 0 0;color:var(--muted);font-size:12px;line-height:1.6}
  .notification-overview-head{display:flex;justify-content:space-between;align-items:center;gap:10px 16px;flex-wrap:wrap}
  .notification-overview-head h2{margin:0;font-size:15px}
  .notification-overview-head .status-chip{font-size:12px;white-space:normal;overflow-wrap:anywhere;max-width:100%}
  .notification-overview-head .btn{margin-left:auto;min-height:36px}
  .notification-overview dl{display:grid;grid-template-columns:90px minmax(0,1fr);gap:8px 16px;margin:14px 0 0;font-size:13px;line-height:1.5}
  .notification-overview dt{color:var(--muted)}
  .notification-overview dd{margin:0;overflow-wrap:anywhere}
  .notification-contacts{margin-top:14px}
  .notification-contact-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(80px,110px) auto;gap:10px 16px;align-items:center;padding:12px 14px;min-width:0}
  .notification-contact-row+.notification-contact-row{border-top:1px solid var(--line)}
  .notification-contact-row>div{min-width:0;overflow-wrap:anywhere}
  .notification-contact-name{font-size:13px;font-weight:650}
  .notification-contact-detail,.notification-contact-state{font-size:12px;color:var(--muted);line-height:1.5}
  .notification-contact-detail{margin-top:3px}
  .notification-contact-row .btn{min-height:34px}
  .notification-section{padding:14px}
  .notification-section h3{margin:0 0 12px;font-size:14px}
  .notification-section>summary{cursor:pointer;font-size:14px;font-weight:650}
  .notification-section[open]>summary{margin-bottom:14px}
  #templateEditorZone :is(input:not([type=checkbox]),select,textarea){box-sizing:border-box;width:100%;min-width:0;min-height:38px;padding:7px 9px;border:1px solid var(--line2);border-radius:7px;background:var(--panel);color:var(--text);font:inherit;font-size:13px}
  #templateEditorZone .fields{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px}
  #templateEditorZone .field{min-width:0}
  #templateEditorZone .field>label{font-size:12px;color:var(--muted)}
  #templateEditorZone textarea{min-height:100px;resize:vertical}
  #templateEditorZone .notification-copy{font-family:ui-monospace,monospace;line-height:1.6;min-height:180px}
  #templateEditorZone .notification-hint{margin:12px 0 0;color:var(--muted);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
  #templateEditorZone .channel-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:12px}
  .notification-credential{border-top:1px solid var(--line);padding:12px 0;min-width:0}
  .notification-credential>summary{cursor:pointer;font-size:13px;overflow-wrap:anywhere}
  .notification-credential[open]>summary{margin-bottom:14px}
  .notification-test-actions{display:flex;gap:10px 14px;align-items:center;flex-wrap:wrap;margin-top:12px}
  .notification-test-hint{font-size:12px;line-height:1.5;color:var(--muted)}
  .notification-test-actions .feedback{font-size:12px;overflow-wrap:anywhere}
  .notification-save-actions{position:sticky;bottom:16px;z-index:5;display:flex;align-items:center;gap:10px 16px;flex-wrap:wrap;padding:12px 110px 12px 14px;border:1px solid var(--line);border-radius:9px;background:var(--panel);box-shadow:0 4px 18px color-mix(in srgb,var(--text) 8%,transparent)}
  .notification-save-actions .feedback{flex:1 1 260px;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
  .notification-save-actions .feedback:empty{display:none}
  @media(max-width:720px){
    body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/channels"]){flex-direction:row;justify-content:space-between;gap:8px;margin-bottom:16px}
    body.ops-observability[data-restraint-view=alerts] .page-head:has(~ #view-alerts[data-active-module="alerts/channels"]) .page-head-actions{width:auto;align-items:flex-end}
    .notification-overview,.notification-section{padding:12px}
    .notification-overview dl{grid-template-columns:70px minmax(0,1fr);gap:8px 10px}
    .notification-contact-row{grid-template-columns:minmax(0,1fr) auto;gap:6px 10px;padding:12px}
    .notification-contact-state{grid-column:1;grid-row:2}
    .notification-contact-row>.btn{grid-column:2;grid-row:1/3}
    #templateEditorZone .fields{grid-template-columns:minmax(0,1fr)}
    #templateEditorZone .template-editor-head{align-items:center;flex-wrap:wrap;margin:0}
    .notification-save-actions{bottom:80px;padding:12px 104px 12px 12px}
  }
`;

export const OPS_OBSERVABILITY_NOTIFICATION_WORKSPACE_SCRIPT = `
      const notificationChannelFields={
        feishu:{label:'飞书机器人',url:'feishuWebhookUrl',input:'feishuUrl',clear:'clearFeishuWebhookUrl',clearId:'clearFeishu',flag:'feishuWebhookConfigured',host:'feishuWebhookHost',secret:'feishuSignSecret',secretId:'feishuSign',secretFlag:'feishuSignSecretConfigured'},
        dingtalk:{label:'钉钉机器人',url:'dingtalkWebhookUrl',input:'dingtalkUrl',clear:'clearDingtalkWebhookUrl',clearId:'clearDingtalk',flag:'dingtalkWebhookConfigured',host:'dingtalkWebhookHost',secret:'dingtalkSignSecret',secretId:'dingtalkSign',secretFlag:'dingtalkSignSecretConfigured'},
        wecom:{label:'企业微信机器人',url:'wecomWebhookUrl',input:'wecomUrl',clear:'clearWecomWebhookUrl',clearId:'clearWecom',flag:'wecomWebhookConfigured',host:'wecomWebhookHost'},
        slack:{label:'Slack',url:'slackWebhookUrl',input:'slackUrl',clear:'clearSlackWebhookUrl',clearId:'clearSlack',flag:'slackWebhookConfigured',host:'slackWebhookHost'},
        telegram:{label:'Telegram',url:'telegramWebhookUrl',input:'telegramUrl',clear:'clearTelegramWebhookUrl',clearId:'clearTelegram',flag:'telegramWebhookConfigured',host:'telegramWebhookHost'},
        webhook:{label:'通用 Webhook',url:'webhookUrl',input:'genericUrl',clear:'clearWebhookUrl',clearId:'clearGeneric',flag:'genericWebhookConfigured',host:'genericWebhookHost',secret:'bearerSecret',secretId:'genericBearer',secretFlag:'bearerSecretConfigured'}
      };
      const notificationControls=new Map(),notificationContactRows=new Map(),notificationCredentialRows=new Map(),notificationTests=new Map();
      let notificationScope='',notificationBuilt=false,notificationSaving=false,notificationTesting='',notificationReadFailed=false,notificationReturnFocus=null;
      function notificationIdentity(){return JSON.stringify([obsScopeVersion,obsAuthScopeKey(obsAuthState.me),obsActiveTenant(),adminTenantQuery(),opsAdminToken,opsTenantToken])}
      function notificationCanWrite(){return !obsScopeBlocked&&!opsMemberMode&&!opsTenantMode&&Boolean(obsAuthState.me?.admin||opsAdminToken||state.config)}
      function syncNotificationScope(){
        const identity=notificationIdentity();if(identity===notificationScope)return;
        notificationScope=identity;notificationBuilt=false;notificationSaving=false;notificationTesting='';notificationReadFailed=false;notificationReturnFocus=null;
        notificationControls.clear();notificationContactRows.clear();notificationCredentialRows.clear();notificationTests.clear();state.templateEditing=false;
        $('notificationSaveActions')?.remove();$('templateSummary')?.replaceChildren();$('policyContent')?.replaceChildren();$('channelContent')?.replaceChildren();
        $('templateEditorZone')?.classList.add('hidden');
      }
      function notificationChannels(){
        const provided=Array.isArray(state.config?.notification?.channels)?state.config.notification.channels:[];
        return Object.entries(notificationChannelFields).map(([channel,meta])=>{
          const entry=provided.find(item=>item.channel===channel);
          return {channel,label:entry?.label||meta.label,configured:entry?.webhookConfigured??state.config?.notification?.[meta.flag],host:entry?.webhookHost||state.config?.notification?.[meta.host]||''};
        });
      }
      function notificationChannelName(channel){return notificationChannels().find(item=>item.channel===channel)?.label||channel}
      function notificationRaw(control){return control.node.type==='checkbox'?control.node.checked:String(control.node.value)}
      function notificationDirty(){return [...notificationControls.values()].some(control=>notificationRaw(control)!==control.initial)}
      function notificationReadPath(value,path){return path.reduce((item,key)=>item?.[key],value)}
      function notificationInitial(control,config){
        if(control.kind==='url'||control.kind==='secret')return '';
        if(control.kind==='clear')return false;
        const value=notificationReadPath(config,control.path);
        if(control.kind==='boolean')return Boolean(value);
        return value==null?String(control.fallback??''):String(value);
      }
      function syncNotificationControls(submitted){
        for(const [id,control] of notificationControls){
          const raw=notificationRaw(control),initial=notificationInitial(control,state.config),preserve=submitted&&raw!==submitted.get(id);
          control.initial=initial;
          if(!preserve){if(control.node.type==='checkbox')control.node.checked=initial;else control.node.value=initial}
        }
      }
      function setNotificationWorkspaceReadFailed(failed){
        notificationReadFailed=failed;const notice=$('notificationReadStatus');
        if(notice)notice.textContent=failed&&state.config?'刷新失败 · 当前显示上次读取的通知设置':'';
      }
      function ensureNotificationSummary(){
        const root=$('templateSummary');if(!root||root.querySelector('.notification-overview'))return;
        root.replaceChildren();notificationContactRows.clear();
        const card=add(root,'section','notification-overview'),head=add(card,'div','notification-overview-head');
        add(head,'h2','','通知发送');const status=add(head,'span','status-chip');status.id='notificationStatus';
        const edit=add(head,'button','btn','编辑通知设置');edit.id='notificationEdit';edit.type='button';edit.addEventListener('click',()=>revealNotificationEditor(edit));
        const facts=add(card,'dl');[['notificationDefault','默认渠道'],['notificationLevel','通知级别'],['notificationRecovery','恢复通知']].forEach(([id,title])=>{add(facts,'dt','',title);add(facts,'dd').id=id});
        const note=add(card,'p','notification-hint');note.id='notificationRouteSummary';
        const channels=add(root,'section','notification-contacts');channels.setAttribute('aria-label','通知渠道配置状态');
        for(const channel of Object.keys(notificationChannelFields)){
          const row=add(channels,'div','notification-contact-row'),main=add(row,'div'),name=add(main,'div','notification-contact-name'),detail=add(main,'div','notification-contact-detail'),status=add(row,'span','notification-contact-state');
          const button=add(row,'button','btn','配置');button.type='button';button.addEventListener('click',()=>revealNotificationEditor(button,channel));
          notificationContactRows.set(channel,{name,detail,status,button});
        }
      }
      function renderChannels(){
        syncNotificationScope();if(!state.config?.notification||!$('templateSummary'))return;
        ensureNotificationSummary();const config=state.config,channels=notificationChannels(),current=channels.find(item=>item.channel===config.notification.channel);
        const update=(id,text)=>{const node=$(id);if(node&&node.textContent!==text)node.textContent=text};
        const unresolved=[config.notification.criticalChannel,config.notification.warningChannel,...(config.notification.escalation?.maxEscalations>0?[config.notification.escalation.channel]:[])].some(channel=>channel&&channel!=='none'&&channel!=='default'&&channels.find(item=>item.channel===channel)?.configured!==true);
        update('notificationStatus',config.global.enabled===false?'评估器已停用':!config.notification.enabled?'暂停发送':config.notification.shadowMode?'影子模式 · 只记录':current?.configured!==true?'默认渠道未就绪':unresolved?'已启用 · 部分路由未就绪':'自动通知已启用');
        update('notificationDefault',notificationChannelName(config.notification.channel)+' · '+(current?.configured===true?'已配置':current?.configured===false?'未配置':'配置状态未确认'));
        update('notificationLevel',config.notification.minSeverity==='critical'?'仅严重':'告警及严重');update('notificationRecovery',config.global.notifyOnRecovery?'已开启':'已关闭');
        const overrides=[['严重',config.notification.criticalChannel],['告警',config.notification.warningChannel],...(config.notification.escalation?.maxEscalations>0?[['升级',config.notification.escalation.channel]]:[])].filter(([,channel])=>channel);
        update('notificationRouteSummary',overrides.length?'分级覆盖：'+overrides.map(([level,channel])=>level+' → '+(channel==='none'?'不发送':channel==='default'?'默认渠道':notificationChannelName(channel)+(channels.find(item=>item.channel===channel)?.configured===true?'':'（渠道未就绪）'))).join('；'):'各策略可继承默认渠道或单独指定渠道。');
        for(const item of channels){const row=notificationContactRows.get(item.channel);if(!row)continue;
          row.name.textContent=item.label+(item.channel===config.notification.channel?' · 默认':'');
          row.detail.textContent=item.host||(item.configured===true?'地址已保存':item.configured===false?'地址未配置':'等待配置状态');
          const test=notificationTests.get(item.channel);row.status.textContent=(item.configured===true?'已配置':item.configured===false?'未配置':'配置状态未确认')+(test?.delivered?' · 本次测试已投递':test?.failed?' · 本次测试未确认':'');
          row.button.setAttribute('aria-label','配置 '+item.label);
        }
        $('templateSummary').hidden=state.templateEditing;$('templateEditorZone').classList.toggle('hidden',!state.templateEditing);
        setNotificationWorkspaceReadFailed(notificationReadFailed);
        if(notificationBuilt){if(!notificationSaving&&!notificationDirty())syncNotificationControls();updateNotificationCredentialStates();updateNotificationActions()}
      }
      function addNotificationControl(parent,id,label,path,kind='text',options={}){
        let node;
        if(kind==='boolean'||kind==='clear'){const box=add(parent,'div','field');switchField(box,id,label,false);node=$(id)}
        else if(kind==='select')node=selectField(parent,id,label,'',options.choices||[]);
        else node=field(parent,id,label,'',kind==='url'||kind==='secret'?'password':kind==='number'?'number':kind==='textarea'?'textarea':'text',Boolean(options.full));
        if(options.maxLength)node.maxLength=options.maxLength;
        if(kind==='number'){node.min=String(options.min);node.max=String(options.max);node.step='1'}
        if(kind==='url'||kind==='secret'){node.autocomplete='new-password';node.placeholder='留空保留已保存的值'}
        const control={node,path,kind,label,...options,initial:kind==='boolean'||kind==='clear'?false:''};notificationControls.set(id,control);
        const changed=()=>{if(!notificationSaving)setFeedback('channelFeedback','');updateNotificationActions()};node.addEventListener('input',changed);node.addEventListener('change',changed);
        return node;
      }
      function buildNotificationEditor(){
        if(notificationBuilt)return;notificationControls.clear();notificationCredentialRows.clear();
        const root=$('policyContent');root.replaceChildren();
        const basic=add(root,'section','notification-section');add(basic,'h3','','发送设置');const fields=add(basic,'div','fields');
        addNotificationControl(fields,'notifyEnabled','启用自动通知',['notification','enabled'],'boolean');
        addNotificationControl(fields,'notifyShadow','影子模式（只记录，不自动外发）',['notification','shadowMode'],'boolean');
        const channelOptions=notificationChannels().map(item=>[item.channel,item.label]);
        addNotificationControl(fields,'defaultChannel','默认渠道',['notification','channel'],'select',{choices:channelOptions});
        addNotificationControl(fields,'minSeverity','最低通知级别',['notification','minSeverity'],'select',{choices:[['warning','告警及严重'],['critical','仅严重']]});
        const timing=add(root,'details','notification-section');add(timing,'summary','','提醒、恢复与发送上限');const times=add(timing,'div','fields');
        addNotificationControl(times,'policyReminders','持续故障发送提醒',['global','remindersEnabled'],'boolean');
        addNotificationControl(times,'policyRecovery','恢复时通知',['global','notifyOnRecovery'],'boolean');
        addNotificationControl(times,'policyCooldown','提醒冷却（分钟）',['global','cooldownMinutes'],'number',{min:5,max:1440});
        addNotificationControl(times,'policyBudget','每小时通知上限',['global','maxNotificationsPerHour'],'number',{min:1,max:200});
        const route=add(root,'details','notification-section');add(route,'summary','','分级路由与无人确认升级');const routes=add(route,'div','fields');
        const choices=[['','继承规则设置'],['default','默认渠道'],...channelOptions,['none','不发送']];
        addNotificationControl(routes,'criticalChannel','严重级渠道（覆盖）',['notification','criticalChannel'],'select',{choices});
        addNotificationControl(routes,'warningChannel','告警级渠道（覆盖）',['notification','warningChannel'],'select',{choices});
        addNotificationControl(routes,'escalationChannel','升级通知渠道',['notification','escalation','channel'],'select',{choices:[['','继承升级前渠道'],...choices.slice(1)],fallback:''});
        addNotificationControl(routes,'escalationAckMinutes','无人确认升级时限（分钟）',['notification','escalation','ackTimeoutMinutes'],'number',{min:5,max:720,fallback:15});
        addNotificationControl(routes,'escalationMax','升级次数上限（0 表示不升级）',['notification','escalation','maxEscalations'],'number',{min:0,max:10,fallback:3});
        const text=add(root,'details','notification-section');add(text,'summary','','通知正文与处置指引');const copies=add(text,'div','fields');
        addNotificationControl(copies,'templateTitlePrefix','标题前缀',['notification','titlePrefix'],'text',{maxLength:80,required:true});
        addNotificationControl(copies,'templateDashboardUrl','告警看板链接',['notification','dashboardUrl'],'text',{maxLength:2048,required:true,isLink:true});
        addNotificationControl(copies,'templateActionGuide','默认处置指引',['notification','actionGuide'],'textarea',{full:true,maxLength:500,required:true});
        addNotificationControl(copies,'templateMessage','告警正文模板',['notification','messageTemplate'],'textarea',{full:true,maxLength:2000,required:true}).classList.add('notification-copy');
        addNotificationControl(copies,'templateRecovery','恢复通知正文（留空沿用告警正文）',['notification','recoveryTemplate'],'textarea',{full:true,maxLength:2000});
        add(text,'p','notification-hint','告警正文必须包含 {{title}} 与 {{summary}}。可用变量：{{product}}、{{status}}、{{title}}、{{environment}}、{{occurredAt}}、{{severity}}、{{summary}}、{{alertKey}}、{{actionGuide}}、{{dashboardUrl}}。');
        const channelRoot=$('channelContent');channelRoot.replaceChildren();const credentials=add(channelRoot,'details','notification-section');credentials.id='notificationCredentials';add(credentials,'summary','','渠道地址与密钥');
        add(credentials,'p','notification-hint','测试会向已保存的渠道发送一条真实通知，忽略暂停发送和影子模式。');
        for(const [channel,meta] of Object.entries(notificationChannelFields)){
          const details=add(credentials,'details','notification-credential'),summary=add(details,'summary');details.dataset.notificationChannel=channel;
          const fields=add(details,'div','fields');addNotificationControl(fields,meta.input,'Webhook URL',['notification',meta.url],'url',{maxLength:2048,channel});
          if(meta.secret)addNotificationControl(fields,meta.secretId,channel==='webhook'?'Bearer Secret':'签名密钥',['notification',meta.secret],'secret',{maxLength:512,channel});
          addNotificationControl(fields,meta.clearId,'清除此渠道已保存的地址',['notification',meta.clear],'clear',{channel});
          const actions=add(details,'div','notification-test-actions'),test=add(actions,'button','btn','发送测试通知');test.type='button';test.setAttribute('aria-label','发送 '+meta.label+' 测试通知');test.addEventListener('click',()=>testNotificationChannel(channel));
          const feedback=add(actions,'span','feedback');feedback.setAttribute('role','status');const hint=add(actions,'span','notification-test-hint');
          notificationCredentialRows.set(channel,{details,summary,test,feedback,hint});
        }
        const actions=add($('templateEditorZone'),'div','notification-save-actions');actions.id='notificationSaveActions';const save=add(actions,'button','btn primary','保存通知设置');save.id='saveChannels';save.type='button';save.addEventListener('click',()=>saveChannels());
        const feedback=add(actions,'span','feedback');feedback.id='channelFeedback';feedback.setAttribute('role','status');
        notificationBuilt=true;syncNotificationControls();updateNotificationCredentialStates();updateNotificationActions();
      }
      function revealNotificationEditor(returnFocus,channel){
        if(!notificationCanWrite())return;notificationReturnFocus=returnFocus||document.activeElement;buildNotificationEditor();state.templateEditing=true;renderChannels();
        if(channel){$('notificationCredentials').open=true;const row=notificationCredentialRows.get(channel);if(row){row.details.open=true;notificationControls.get(notificationChannelFields[channel].input)?.node.focus({preventScroll:true});row.details.scrollIntoView({block:'nearest'})}}
        else{$('templateEditTitle')?.focus({preventScroll:true});$('templateEditorZone').scrollIntoView({block:'start'})}
      }
      function closeNotificationEditor(){
        state.templateEditing=false;renderChannels();const target=notificationReturnFocus?.isConnected?notificationReturnFocus:$('notificationEdit');target?.focus({preventScroll:true});$('templateSummary')?.scrollIntoView({block:'start'});
      }
      function updateNotificationCredentialStates(){
        for(const item of notificationChannels()){
          const row=notificationCredentialRows.get(item.channel),meta=notificationChannelFields[item.channel];if(!row)continue;
          row.summary.textContent=item.label+' · '+(item.configured===true?'已配置':item.configured===false?'未配置':'配置状态未确认')+(item.host?' · '+item.host:'');
          notificationControls.get(meta.input).node.placeholder=item.configured?'已配置，留空保留':'https://...';
          if(meta.secret)notificationControls.get(meta.secretId).node.placeholder=state.config.notification[meta.secretFlag]?'已配置，留空保留':'可选';
          const test=notificationTests.get(item.channel);row.feedback.textContent=notificationTesting===item.channel?'正在发送测试通知…':test?.delivered?'本次测试已投递 · '+when(test.at):test?.failed?'测试投递未确认，请核对渠道后重试。':'';
        }
      }
      function updateNotificationActions(){
        const dirty=notificationDirty(),save=$('saveChannels');if(save)save.disabled=notificationSaving||Boolean(notificationTesting)||!notificationCanWrite();
        for(const item of notificationChannels()){
          const row=notificationCredentialRows.get(item.channel);if(!row)continue;
          row.test.disabled=notificationSaving||Boolean(notificationTesting)||dirty||!notificationCanWrite()||item.configured!==true;
          row.test.title=dirty?'请先保存当前改动，再发送测试通知':item.configured!==true?'请先配置并保存此渠道地址':'';row.hint.textContent=dirty?'请先保存当前改动，再发送测试通知。':item.configured!==true?'配置并保存渠道地址后可测试。':'';
        }
      }
      function notificationPatch(){
        const patch={},escalation={};
        const put=(path,value)=>{if(path.length===3){escalation[path[2]]=value;return}if(!patch[path[0]])patch[path[0]]={};patch[path[0]][path[1]]=value};
        for(const [id,control] of notificationControls){
          let value=notificationRaw(control);const changed=value!==control.initial;
          if(control.kind==='number'){
            if(!String(value).trim()||!Number.isInteger(Number(value))||Number(value)<control.min||Number(value)>control.max)return {error:control.label+'请填写 '+control.min+'–'+control.max+' 的整数。',id};value=Number(value);
          }else if(['text','textarea','select','url'].includes(control.kind))value=String(value).trim();
          if(control.required&&!value)return {error:'请填写'+control.label+'。',id};
          if(control.maxLength&&String(value).length>control.maxLength)return {error:control.label+'超出允许长度。',id};
          if(control.isLink){try{new URL(value)}catch{return {error:'请填写有效的告警看板链接。',id}}}
          if(control.kind==='url'&&value){
            try{const url=new URL(value);if((url.protocol!=='https:'&&!(url.protocol==='http:'&&['127.0.0.1','localhost'].includes(url.hostname)))||url.username||url.password)throw new Error()}
            catch{return {error:'Webhook 请使用有效的 HTTPS 地址，本机测试可使用 HTTP。',id}}
            if(notificationControls.get(notificationChannelFields[control.channel].clearId)?.node.checked)return {error:'清除地址时请先清空新地址输入。',id};
          }
          if(control.kind==='secret'||control.kind==='url'){if(value)put(control.path,value)}
          else if(control.kind==='clear'){if(value)put(control.path,true)}
          else if(changed)put(control.path,value);
        }
        const message=$('templateMessage').value.trim(),tokens=message.match(/\\{\\{[^}]+\\}\\}/g)||[],allowed=['product','status','title','environment','occurredAt','severity','summary','alertKey','actionGuide','dashboardUrl'].map(value=>'{{'+value+'}}');
        if(!tokens.includes('{{title}}')||!tokens.includes('{{summary}}'))return {error:'告警正文必须包含 {{title}} 和 {{summary}}。',id:'templateMessage'};
        if(tokens.some(token=>!allowed.includes(token)))return {error:'告警正文包含不支持的模板变量。',id:'templateMessage'};
        if(Object.keys(escalation).length){if(!patch.notification)patch.notification={};patch.notification.escalation={ackTimeoutMinutes:15,maxEscalations:3,channel:'',...state.config.notification.escalation,...escalation}}
        return {patch};
      }
      function notificationSaveConfirmed(config,patch){
        if(!config?.notification||!config.global||!Array.isArray(config.definitions)||!config.rules)return false;
        for(const [section,values] of Object.entries(patch))for(const [key,value] of Object.entries(values)){
          const meta=Object.values(notificationChannelFields).find(item=>item.url===key||item.secret===key||item.clear===key);
          if(meta&&key===meta.url){if(config.notification[meta.flag]!==true||config.notification[meta.host]!==new URL(value).host)return false}
          else if(meta&&key===meta.secret){if(config.notification[meta.secretFlag]!==true)return false}
          else if(meta&&key===meta.clear){if(config.notification[meta.flag]!==false)return false}
          else if(JSON.stringify(config[section]?.[key])!==JSON.stringify(value)){
            if(key!=='escalation'||!Object.entries(value).every(([field,expected])=>config.notification.escalation?.[field]===expected))return false;
          }
        }
        return true;
      }
      async function saveChannels(){
        if(!notificationCanWrite()||notificationSaving||notificationTesting||!notificationBuilt)return;
        const draft=notificationPatch();if(draft.error){setFeedback('channelFeedback',draft.error,false);const node=$(draft.id);let disclosure=node?.closest('details');while(disclosure){disclosure.open=true;disclosure=disclosure.parentElement?.closest('details')}node?.focus();return}
        if(!Object.keys(draft.patch).length){syncNotificationControls();updateNotificationActions();setFeedback('channelFeedback','没有改动');return}
        const identity=notificationIdentity(),submitted=new Map([...notificationControls].map(([id,control])=>[id,notificationRaw(control)]));
        notificationSaving=true;updateNotificationActions();setFeedback('channelFeedback','正在保存…');
        try{
          const data=await request('/api/ops/observability/config',{method:'PUT',body:JSON.stringify(draft.patch)});
          if(identity!==notificationIdentity()||!notificationCanWrite())return;
          if(!notificationSaveConfirmed(data.config,draft.patch))throw new Error('notification_save_unconfirmed');
          state.config=data.config;syncNotificationControls(submitted);renderChannels();
          setFeedback('channelFeedback',notificationDirty()?'已保存提交时的内容，当前新输入尚未保存。':data.unchanged?'没有改动，配置保持原值。':'通知设置已保存。',true);
          if(typeof renderRules==='function')renderRules();if(typeof renderMetrics==='function')renderMetrics();if(typeof loadAll==='function')loadAll();
        }catch(error){if(identity===notificationIdentity())setFeedback('channelFeedback','保存结果未确认，请刷新核对；当前输入已保留。',false)}
        finally{if(identity===notificationIdentity()){notificationSaving=false;updateNotificationCredentialStates();updateNotificationActions()}}
      }
      async function testNotificationChannel(channel){
        if(!notificationCanWrite()||notificationSaving||notificationTesting||notificationDirty()||notificationChannels().find(item=>item.channel===channel)?.configured!==true)return;
        const identity=notificationIdentity();notificationTesting=channel;updateNotificationCredentialStates();updateNotificationActions();
        try{
          const data=await request('/api/ops/observability/test-notification',{method:'POST',body:JSON.stringify({channel})});
          if(identity!==notificationIdentity()||!notificationCanWrite())return;
          if(data.result?.delivered!==true||data.result.channel!==channel)throw new Error('notification_delivery_unconfirmed');
          notificationTests.set(channel,{delivered:true,at:new Date().toISOString()});
        }catch(error){if(identity===notificationIdentity())notificationTests.set(channel,{failed:true})}
        finally{if(identity===notificationIdentity()){notificationTesting='';updateNotificationCredentialStates();updateNotificationActions();renderChannels()}}
      }
`;
