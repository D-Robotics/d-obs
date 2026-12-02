/**
 * Cross-workspace interaction layer for the observability console.
 *
 * This stays inside the existing safe-DOM page. It adds a command palette and a
 * compact context rail so operators can move by intent (incident, rule, trace,
 * SLO) without changing any data source or mutation boundary.
 */
export const OPS_OBSERVABILITY_UX_STYLE = `
    .global-search-trigger{display:flex;align-items:center;gap:10px;min-height:40px;width:100%;padding:5px 10px;border:1px solid var(--c351);border-radius:8px;background:var(--c2);color:var(--text);text-align:left;cursor:pointer;transition:border-color .15s ease,box-shadow .15s ease,transform .15s ease}
    .global-search-trigger:hover{border-color:var(--c169);box-shadow:0 4px 12px var(--c23);transform:translateY(-1px)}.global-search-trigger:focus-visible{outline:2px solid var(--c11);outline-offset:2px}.global-search-trigger:before{content:'⌕';display:grid;place-items:center;width:24px;height:24px;border-radius:6px;background:var(--c352);color:var(--green);font-size:15px}.global-search-copy{display:grid;gap:1px;min-width:0}.global-search-copy strong{font-size:11px;line-height:1.2}.global-search-copy small{color:var(--muted);font-size:9px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.global-search-trigger kbd{margin-left:auto;padding:3px 7px;border:1px solid var(--c353);border-bottom-width:2px;border-radius:5px;background:var(--c44);color:var(--c354);font:10px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap}
    .workspace-facts{display:flex;align-items:center;justify-content:flex-end;gap:8px;color:var(--muted);font-size:9px;white-space:nowrap}.workspace-fact{display:inline-flex;align-items:center;gap:5px}.workspace-fact:before{content:'';width:6px;height:6px;border-radius:50%;background:var(--c19)}.workspace-fact.warn:before{background:var(--orange)}.workspace-fact.bad:before{background:var(--red)}.workspace-fact strong{color:var(--c355);font-size:10px}
    .command-palette-backdrop{position:fixed;inset:0;z-index:60;display:none;align-items:flex-start;justify-content:center;padding:12vh 18px 24px;background:var(--c356);backdrop-filter:blur(3px)}.command-palette-backdrop.open{display:flex}.command-palette{width:min(640px,100%);overflow:hidden;border:1px solid var(--c357);border-radius:13px;background:var(--c2);box-shadow:0 22px 60px var(--c358)}.command-palette-head{display:flex;align-items:flex-start;gap:10px;padding:16px 18px 12px;border-bottom:1px solid var(--c359)}.command-palette-head-copy{min-width:0}.command-palette-head h2{margin:0;font-size:15px;line-height:1.25}.command-palette-head p{margin:4px 0 0;color:var(--muted);font-size:10px}.command-palette-close{margin-left:auto;min-width:56px}.command-search-wrap{position:relative;padding:12px 14px 10px}.command-search-wrap:before{content:'⌕';position:absolute;left:26px;top:20px;color:var(--c354);font-size:15px;z-index:1}.command-search{width:100%;height:40px;padding:6px 11px 6px 31px;border:1px solid var(--c360);border-radius:8px;background:var(--c159);color:var(--text);font-size:12px;outline:none}.command-search:focus{border-color:var(--green);box-shadow:0 0 0 3px var(--c310);background:var(--c2)}.command-results{display:grid;gap:3px;max-height:min(420px,52vh);overflow:auto;padding:4px 8px 10px}.command-section-label{padding:8px 9px 4px;color:var(--c361);font-size:9px;font-weight:700;letter-spacing:.08em}.command-item{display:grid;grid-template-columns:30px minmax(0,1fr) auto;align-items:center;gap:10px;width:100%;padding:9px 10px;border:1px solid transparent;border-radius:8px;background:var(--c2);text-align:left;cursor:pointer}.command-item:hover,.command-item[aria-selected="true"]{border-color:var(--c362);background:var(--c363)}.command-item:focus-visible{outline:2px solid var(--c11);outline-offset:-1px}.command-item-icon{display:grid;place-items:center;width:28px;height:28px;border-radius:7px;background:var(--c364);color:var(--green);font-size:13px}.command-item-copy{display:grid;gap:2px;min-width:0}.command-item-copy strong{font-size:11px;color:var(--c365)}.command-item-copy span{color:var(--muted);font-size:9px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.command-item kbd{padding:3px 6px;border:1px solid var(--c170);border-radius:5px;background:var(--c44);color:var(--c366);font:9px ui-monospace,SFMono-Regular,Menlo,monospace}.command-empty{padding:28px 16px;color:var(--muted);font-size:11px;text-align:center}.command-palette-foot{display:flex;gap:12px;padding:10px 15px;border-top:1px solid var(--c359);background:var(--c159);color:var(--c361);font-size:9px}.command-palette-foot span{display:inline-flex;align-items:center;gap:4px}.command-palette-foot kbd{padding:1px 4px;border:1px solid var(--c367);border-radius:3px;background:var(--c2);font:9px ui-monospace,SFMono-Regular,Menlo,monospace}
    .north-star-target{display:flex;align-items:center;justify-content:space-between;gap:7px;min-height:22px;padding-top:4px;border-top:1px dashed var(--c368);color:var(--muted);font-size:9px}.north-star-target .target-miss{color:var(--c369);font-weight:650}.north-star-card.target-miss{border-color:var(--c370);background:var(--c55)}.north-star-card.target-miss .north-star-bar span{background:linear-gradient(90deg,var(--c371),var(--c372))}
    @media(max-width:1120px){.workspace-facts{justify-content:flex-start;padding:0 4px 2px}}
    @media(max-width:720px){.global-search-trigger kbd{display:none}.command-palette-backdrop{padding:7vh 10px 14px}.command-palette-foot{flex-wrap:wrap;gap:7px}}
    body.palette-open{overflow:hidden}
    @media(prefers-reduced-motion:reduce){.global-search-trigger{transition:none}}

    /* Visual hierarchy pass: separate the canvas, workspace surfaces and data rows.
       The workbench has many valid panels; the contrast below makes the operator's
       scan path (context → decision → evidence) legible without changing markup. */
    body.ops-observability{background:var(--bg);background-image:linear-gradient(180deg,color-mix(in srgb,var(--panel) 42%,transparent),transparent 340px)}
    body.ops-observability main{isolation:isolate}
    body.ops-observability main:before{content:"";position:absolute;z-index:-1;inset:0 0 auto;height:280px;pointer-events:none;background:radial-gradient(700px 220px at 45% 0,color-mix(in srgb,var(--green) 7%,transparent),transparent 72%)}
    body.ops-observability .view:not(.hidden){display:grid;gap:16px}
    body.ops-observability .overview-stack{gap:16px}
    body.ops-observability .panel{position:relative;border-color:color-mix(in srgb,var(--text) 11%,transparent);box-shadow:var(--shadow-soft),0 10px 24px color-mix(in srgb,var(--text) 4%,transparent)}
    body.ops-observability .panel>.section-head{position:relative;padding-bottom:11px;border-bottom:1px solid color-mix(in srgb,var(--text) 8%,transparent)}
    body.ops-observability .panel>.section-head:after{content:"";position:absolute;left:0;bottom:-1px;width:34px;height:2px;border-radius:99px;background:var(--green)}
    body.ops-observability .panel>.section-head .hint{max-width:760px}
    body.ops-observability .situation-hero{margin-bottom:2px;box-shadow:0 16px 34px color-mix(in srgb,var(--green) 13%,transparent),var(--shadow-soft)}
    body.ops-observability .north-star-panel{background:linear-gradient(135deg,color-mix(in srgb,var(--panel) 94%,var(--green)),var(--panel) 62%)}
    body.ops-observability .north-star-card{background:color-mix(in srgb,var(--panel) 82%,var(--bg));transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease}
    body.ops-observability .north-star-card:hover{transform:translateY(-2px);box-shadow:0 8px 20px color-mix(in srgb,var(--text) 8%,transparent)}
    body.ops-observability .unified-focus{gap:16px}
    body.ops-observability .action-center,body.ops-observability .coverage-panel{background:var(--panel)}
    body.ops-observability .pulse-grid{gap:14px}
    body.ops-observability .pulse-card{background:color-mix(in srgb,var(--panel) 90%,var(--bg));}
    body.ops-observability .pulse-card .pulse-link{opacity:.9}
    body.ops-observability .detail-sections{background:color-mix(in srgb,var(--panel) 90%,var(--bg));}
    body.ops-observability .detail-sections[open]{box-shadow:var(--shadow-soft),0 8px 20px color-mix(in srgb,var(--text) 4%,transparent)}
    body.ops-observability .detail-sections>*:not(.detail-summary){background:var(--panel)}
    body.ops-observability .rules-head,body.ops-observability .metric-head,body.ops-observability .template-head{background:color-mix(in srgb,var(--bg) 76%,var(--panel));border-color:color-mix(in srgb,var(--text) 10%,transparent)}
    body.ops-observability .rule-row,body.ops-observability .metric-row,body.ops-observability .template-row{background:var(--panel);transition:background-color .14s ease,box-shadow .14s ease}
    body.ops-observability .rule-row:hover,body.ops-observability .metric-row:hover,body.ops-observability .template-row:hover{background:color-mix(in srgb,var(--green) 4%,var(--panel));box-shadow:inset 3px 0 0 color-mix(in srgb,var(--green) 55%,transparent)}
    body.ops-observability .rule-row:nth-child(even),body.ops-observability .metric-row:nth-child(even),body.ops-observability .template-row:nth-child(even){background:color-mix(in srgb,var(--bg) 20%,var(--panel))}
    body.ops-observability .table-panel,body.ops-observability .strategy-card,body.ops-observability .template-list{overflow:hidden}
    body.ops-observability .table-title{background:color-mix(in srgb,var(--bg) 55%,var(--panel));padding-top:16px;padding-bottom:13px}
    body.ops-observability .table-title h2{font-size:16px}
    body.ops-observability .nav-group{padding-top:4px}
    body.ops-observability .nav-group+.nav-group{margin-top:14px}
    body.ops-observability .nav-section-toggle{letter-spacing:.015em}
    body.ops-observability .nav-group-items{margin-top:4px}
    body.ops-observability .module-tab.active{font-weight:720}
    @media(max-width:720px){
      body.ops-observability .view:not(.hidden),body.ops-observability .overview-stack{gap:12px}
      body.ops-observability .panel>.section-head{padding-bottom:9px}
      body.ops-observability .unified-focus{gap:12px}
    }
`;

export const OPS_OBSERVABILITY_SCRIPT_UX = `
      const commandItems=[
        ...Array.from(document.querySelectorAll('.module-tab[data-search-primary]'),tab=>({
          view:tab.dataset.view,label:tab.getAttribute('aria-label')||tab.textContent.trim(),hint:tab.getAttribute('title')||'',
          keywords:tab.dataset.searchKeywords,icon:tab.dataset.searchIcon,group:'常用',primary:true
        })),
        ...Array.from(document.querySelectorAll('[data-workspace-search]'),tab=>({
          view:tab.dataset.workspaceView,label:tab.dataset.workspaceSearch,hint:'数据工作区',icon:'▤',group:'数据'
        })),
        {view:'investigate',label:'事故调查',hint:'异常证据与影响范围',keywords:'根因假设',icon:'⌕',group:'调查'},
        {view:'signals/logs',label:'日志查询',hint:'检索应用日志',keywords:'OTLP logs 低敏感字段',icon:'⌕',group:'调查'},
        {view:'signals/promql',label:'PromQL 查询',hint:'查询 Prometheus 历史指标',icon:'⌕',group:'调查'},
        {view:'signals/catalog',label:'指标字典',hint:'查找指标名称与口径',icon:'⌕',group:'调查'},
        {view:'operator-metrics',label:'用户增长',hint:'新增用户与活跃趋势',keywords:'用户增长与活跃 运营指标 DAU 对话 Agent Run token',icon:'◔',group:'趋势'},
        {view:'service-levels',label:'服务可靠性',hint:'SLO 与错误预算',keywords:'燃烧率 用户旅程',icon:'◒',group:'趋势'},
        {view:'signals/panels',label:'自定义看板',hint:'常用图表与大屏',keywords:'面板 模板 仪表盘',icon:'▦',group:'趋势'},
        {view:'signals/quality',label:'质量与反馈',hint:'评分与用户反馈趋势',icon:'◔',group:'趋势'},
        {view:'devices/logs',label:'RDK 日志调查',hint:'采集设备运行日志',keywords:'内核 服务 文件 ISP 调试',icon:'⌁',group:'基础设施'},
        {view:'devices/register',label:'注册设备',hint:'签发凭据并部署 edge-agent',icon:'◉',group:'基础设施'},
        {view:'data-health',label:'数据健康',hint:'数据新鲜度与接入状态',keywords:'数据入库',icon:'◉',group:'基础设施'},
        {view:'database',label:'数据库',hint:'运行状态与只读资产',keywords:'PostgreSQL PG 表目录',icon:'▥',group:'基础设施'},
        {view:'skill-loop',label:'Skill 数据闭环',hint:'反馈、审核与发布回流',icon:'↻',group:'学习'},
        {view:'evolution',label:'每日自我进化',hint:'候选证据与质量闸门',icon:'✦',group:'学习'},
        {view:'alerts/rules',label:'告警策略',hint:'规则与阈值',keywords:'指标 日志 拨测 启停',icon:'◫',group:'管理'},
        {view:'alerts/strategies',label:'自定义策略',hint:'公共与租户 PromQL 阈值',icon:'◫',group:'管理'},
        {view:'alerts/metrics',label:'指标与数据源',hint:'告警指标的数据源与状态',icon:'⌁',group:'管理'},
        {view:'alerts/objects',label:'告警对象',hint:'对象归属与接入状态',icon:'◉',group:'管理'},
        {view:'alerts/channels',label:'通知模板',hint:'通知路由与降噪',keywords:'通知渠道',icon:'✉',group:'管理'},
        {view:'alerts/silence',label:'告警屏蔽',hint:'计划内维护窗口',keywords:'静默',icon:'◫',group:'管理'},
        {view:'signals/tokens',label:'接入凭据',hint:'签发遥测上报凭据',keywords:'生态接入 token OpenTelemetry',icon:'⚙',group:'管理'},
        {view:'tenants',label:'租户管理',hint:'团队与组员',keywords:'团队接入 探针 token 停启用',icon:'⧉',group:'管理'},
        {view:'gateway/model-pool',label:'模型池',hint:'目标健康与路由',keywords:'优先级 替换',icon:'◈',group:'管理'},
        {view:'platform',label:'平台配置',hint:'评估器与全局设置',icon:'⚙',group:'管理'},
        {view:'platform/probing',label:'业务拨测',hint:'Canary 真实探测',icon:'⚙',group:'管理'},
        {view:'platform/logs',label:'日志签名',hint:'日志错误识别规则',icon:'⚙',group:'管理'},
        {view:'platform/heal',label:'自愈策略',hint:'自动恢复与冷却',icon:'⚙',group:'管理'},
        {view:'platform/accounts',label:'账号行为',hint:'SSO 账号行为审计',icon:'⚙',group:'管理'}
      ];
      const commandState={open:false,query:'',selected:0,returnFocus:null,inertTargets:[],entityItems:[],entityContext:'',searchSequence:0,searchTimer:null,searchLoading:false,searchError:''};
      function commandRoute(item){const target=String(item&&item.deepLink||item&&item.view||'');return target.startsWith('#')?target.slice(1):target}
      function commandAllowed(item){const route=commandRoute(item);if(!route)return false;const resolved=resolveViewRequest(route);if(!viewNames.includes(resolved.name))return false;if(opsTenantMode)return resolved.name==='overview';if(opsMemberMode)return resolved.name==='overview'||resolved.name==='tenants'||(resolved.name==='alerts'&&(resolved.child==='center'||resolved.child==='strategies'));return true}
      function commandMatches(item){const query=commandState.query.trim().toLocaleLowerCase();return !query||(item.label+' '+item.hint+' '+item.group+' '+(item.keywords||'')).toLocaleLowerCase().includes(query)}
      function commandVisibleItems(){const query=commandState.query.trim();const modules=commandItems.filter(item=>commandAllowed(item)&&commandMatches(item)&&(query||item.primary));if(commandState.entityContext&&commandState.entityContext!==commandSearchContext()){commandState.entityItems=[];commandState.entityContext=''}const entities=(commandState.entityContext===commandSearchContext()?commandState.entityItems||[]:[]).filter(commandAllowed);return entities.concat(modules)}
      function commandSearchContext(){const me=typeof obsAuthState!=='undefined'&&obsAuthState.me;const user=me&&me.user;const tenant=typeof obsActiveTenant==='function'?obsActiveTenant():'';return JSON.stringify([Boolean(opsTenantMode),Boolean(opsMemberMode),user&&user.id||'',Boolean(me&&me.admin),tenant,typeof obsAuthState!=='undefined'&&obsAuthState.version||0])}
      function commandIcon(type){return type==='incident'?'!':'◉'}
      function commandOpenItem(item){if(!commandAllowed(item)||(item.group==='实体'&&commandState.entityContext!==commandSearchContext())){renderCommandResults();return}setCommandPalette(false);setView(commandRoute(item))}
      function syncCommandSelection(){const root=$('commandPaletteResults');if(!root)return;const buttons=root.querySelectorAll('button.command-item');buttons.forEach((button,itemIndex)=>{button.setAttribute('aria-selected',String(itemIndex===commandState.selected));const kbd=button.querySelector('kbd');if(kbd)kbd.textContent=itemIndex===commandState.selected?'Enter':''})}
      function renderCommandResults(){const root=$('commandPaletteResults');if(!root)return;root.replaceChildren();const items=commandVisibleItems();commandState.selected=items.length?Math.max(0,Math.min(commandState.selected,items.length-1)):0;if(commandState.searchLoading){add(root,'div','command-section-label','实体');add(root,'div','command-empty','正在搜索对象和事故…')}if(commandState.searchError){const error=add(root,'div','command-empty',commandState.searchError);error.setAttribute('role','alert')}if(!items.length&&!commandState.searchLoading&&!commandState.searchError){add(root,'div','command-empty','没有匹配的模块或实体。');return}let group='';items.forEach((item,index)=>{const itemGroup=item.group||'实体';if(itemGroup!==group){group=itemGroup;add(root,'div','command-section-label',group)}const button=add(root,'button','command-item');button.type='button';button.setAttribute('role','option');button.setAttribute('aria-selected',String(index===commandState.selected));const icon=add(button,'span','command-item-icon',item.icon||commandIcon(item.type));icon.setAttribute('aria-hidden','true');const copy=add(button,'span','command-item-copy');add(copy,'strong','',item.label);add(copy,'span','',item.hint);add(button,'kbd',index===commandState.selected?'Enter':'');button.addEventListener('mouseenter',()=>{if(commandState.selected===index)return;commandState.selected=index;syncCommandSelection()});button.addEventListener('click',()=>commandOpenItem(item));root.appendChild(button)})}
      function searchEntities(){const query=commandState.query.trim();if(commandState.searchTimer)clearTimeout(commandState.searchTimer);const sequence=++commandState.searchSequence;const identity=commandSearchContext();commandState.entityItems=[];commandState.entityContext='';commandState.searchError='';if(query.length<2||opsTenantMode){commandState.searchLoading=false;renderCommandResults();return}commandState.searchLoading=true;renderCommandResults();commandState.searchTimer=setTimeout(async()=>{const current=()=>sequence===commandState.searchSequence&&identity===commandSearchContext();try{if(!current())return;const data=await request('/api/ops/observability/search?q='+encodeURIComponent(query)+'&limit=12'+(typeof adminTenantQuery==='function'?adminTenantQuery():''));if(!current())return;const rows=Array.isArray(data&&data.results)?data.results:[];commandState.entityItems=rows.map(item=>({type:item.type,label:item.title||item.id,hint:(item.type==='incident'?'事故':'对象')+' · '+(item.status||'未知')+' · '+item.id,icon:commandIcon(item.type),group:'实体',view:item.view||'alerts',deepLink:item.deepLink||('#'+(item.view||'alerts'))})).filter(commandAllowed);commandState.entityContext=identity;}catch{if(!current())return;commandState.entityItems=[];commandState.searchError='实体搜索暂不可用，可继续查找模块。'}finally{if(sequence===commandState.searchSequence){commandState.searchLoading=false;if(identity!==commandSearchContext()){commandState.entityItems=[];commandState.entityContext='';commandState.searchError=''}commandState.selected=0;renderCommandResults()}}},180)}
      function paletteInertNodes(){const selectors=['header','.app-shell','.side-nav','main'];const nodes=[];selectors.forEach(selector=>{document.querySelectorAll(selector).forEach(node=>{if(!nodes.includes(node))nodes.push(node)})});return nodes}
      function setPaletteInert(inert){const nodes=paletteInertNodes();if(inert){commandState.inertTargets=nodes.map(node=>({node:node,inert:Boolean(node.inert),attribute:node.hasAttribute&&node.hasAttribute('inert')}));nodes.forEach(node=>{node.inert=true;node.setAttribute('inert','')})}else{commandState.inertTargets.forEach(entry=>{entry.node.inert=entry.inert;if(entry.attribute)entry.node.setAttribute('inert','');else if(entry.node.removeAttribute)entry.node.removeAttribute('inert')});commandState.inertTargets=[]}}
      function commandPaletteFocusable(){const palette=$('commandPaletteBackdrop');if(!palette)return[];return Array.from(palette.querySelectorAll('button:not([disabled]),input:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])')).filter(node=>!node.hidden&&(!node.getClientRects||node.getClientRects().length||node.offsetParent!==null))}
      function commandPaletteContains(node,palette){return Boolean(node&&palette&&(palette===node||(palette.contains&&palette.contains(node))))}
      function setCommandPalette(open){const backdrop=$('commandPaletteBackdrop');const input=$('commandPaletteSearch');if(!backdrop)return;if(commandState.open===open)return;commandState.open=open;const trigger=$('globalSearchTrigger');backdrop.classList.toggle('open',open);backdrop.setAttribute('aria-hidden',String(!open));document.body.classList.toggle('palette-open',open);setPaletteInert(open);if(open){commandState.returnFocus=document.activeElement&&document.activeElement.closest?document.activeElement:null;commandState.query='';commandState.entityItems=[];commandState.searchLoading=false;commandState.searchError='';if(input)input.value='';const items=commandVisibleItems();const bySource=items.findIndex(item=>item.view===state.viewSource);const currentIndex=bySource>=0?bySource:items.findIndex(item=>item.view===state.view);commandState.selected=currentIndex>=0?currentIndex:0;renderCommandResults();setTimeout(()=>{if(input)input.focus()},0)}else{commandState.searchSequence++;if(commandState.searchTimer)clearTimeout(commandState.searchTimer);commandState.entityItems=[];commandState.searchLoading=false;commandState.searchError='';if(input)input.blur();const restore=commandState.returnFocus&&document.body.contains(commandState.returnFocus)?commandState.returnFocus:trigger;if(restore&&restore.focus)restore.focus();commandState.returnFocus=null;}}
      function updateGlobalContext(o){if(!o)return;const active=(o.incidents||[]).filter(item=>['open','acknowledged','silenced'].includes(item.status));const critical=active.filter(item=>item.severity==='critical').length;const incidents=$('globalIncidentFact');if(incidents){incidents.textContent=active.length?(active.length+' 个进行中'+(critical?' · '+critical+' 严重':'')):'无进行中事故';incidents.classList.toggle('bad',critical>0);incidents.classList.toggle('warn',active.length>0&&critical===0)}}
      const uxBaseSetView=setView;
      setView=function(requested,updateHash=true){uxBaseSetView(requested,updateHash);updateGlobalContext(state.overview)};
      const quickSearch=$('globalSearchTrigger');if(quickSearch){quickSearch.addEventListener('click',()=>setCommandPalette(true));quickSearch.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();setCommandPalette(true)}})}
      $('closeCommandPalette')?.addEventListener('click',()=>setCommandPalette(false));
      const commandInput=$('commandPaletteSearch');if(commandInput){commandInput.addEventListener('input',event=>{commandState.query=event.target.value||'';commandState.selected=0;renderCommandResults();searchEntities()});commandInput.addEventListener('keydown',event=>{const items=commandVisibleItems();if(event.key==='ArrowDown'){event.preventDefault();commandState.selected=items.length?Math.min(commandState.selected+1,items.length-1):0;renderCommandResults()}else if(event.key==='ArrowUp'){event.preventDefault();commandState.selected=items.length?Math.max(commandState.selected-1,0):0;renderCommandResults()}else if(event.key==='Enter'&&items[commandState.selected]){event.preventDefault();commandOpenItem(items[commandState.selected])}})}
      $('commandPaletteBackdrop')?.addEventListener('click',event=>{if(event.target===$('commandPaletteBackdrop'))setCommandPalette(false)});
      function ensureNavigationLabels(){document.querySelectorAll('.module-tab[data-view]').forEach(button=>{const label=button.getAttribute('title')||String(button.textContent||'').replace(/[—–-]?\\s*\\d+$/,'').trim();if(label){if(!button.getAttribute('aria-label'))button.setAttribute('aria-label',label);if(!button.getAttribute('title'))button.setAttribute('title',label)}});document.querySelectorAll('.nav-section-toggle').forEach(summary=>{const label=String(summary.textContent||'').replace(/\\s+/g,' ').trim();if(label){if(!summary.getAttribute('aria-label'))summary.setAttribute('aria-label',label);if(!summary.getAttribute('title'))summary.setAttribute('title',label)}})}
      document.addEventListener('keydown',event=>{const typing=event.target&&event.target.matches&&event.target.matches('input,textarea,select,[contenteditable="true"]');if((event.metaKey||event.ctrlKey)&&event.key.toLocaleLowerCase()==='k'){event.preventDefault();setCommandPalette(!commandState.open);return}if(event.key==='Escape'&&commandState.open){event.preventDefault();setCommandPalette(false);return}if(commandState.open&&event.key==='Tab'){const palette=$('commandPaletteBackdrop');const focusable=commandPaletteFocusable();if(!focusable.length)return;const first=focusable[0];const last=focusable[focusable.length-1];const active=document.activeElement;if(!commandPaletteContains(active,palette)){event.preventDefault();(event.shiftKey?last:first).focus();return}if(event.shiftKey&&active===first){event.preventDefault();last.focus()}else if(!event.shiftKey&&active===last){event.preventDefault();first.focus()}return}if(event.key==='/'&&!typing&&!commandState.open&&state.view!=='investigate'){event.preventDefault();setCommandPalette(true)}});
      ensureNavigationLabels();
      updateGlobalContext(state.overview);
`;
