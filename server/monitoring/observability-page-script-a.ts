import { OPS_OBSERVABILITY_METRICS_WORKSPACE_SCRIPT } from './observability-page-metrics-workspace.js';
import { OPS_OBSERVABILITY_RULES_WORKSPACE_SCRIPT } from './observability-page-rules-workspace.js';

export const OPS_OBSERVABILITY_SCRIPT_A = `    (() => {
      const $ = id => document.getElementById(id);
      const base = location.pathname.replace(/\\/ops-observability\\/?$/, '');
      // Canonical views are listed first; legacy names remain parseable so old
      // bookmarks (#rules/#database/#session-traces) open the corresponding
      // accordion in the unified workbench instead of falling back to a blank tab.
      const viewNames = ['overview','service-levels','operator-metrics','signals','devices','data-health','database','skill-loop','evolution','investigate','alerts','traces','gateway','platform','tenants'];
      const overviewScopedViews = ['overview','traces'];
      // Keep old deep links usable while the workbench exposes one canonical
      // set of top-level views.  Object/table/learning names were used by the
      // earlier observability console and should open the matching accordion
      // instead of silently falling back to the overview.
      // 平铺视图已拆成「视图 / 子模块」两级路由：alias 指向 [视图, 默认子模块]，
      // 旧 hash（#model-pool、#metrics…）继续可达并被规范化为层级地址。
      const viewAliases = {metrics:['alerts','metrics'],rules:['alerts','rules'],channels:['alerts','channels'],strategies:['alerts','strategies'],silence:['alerts','silence'],'accounts':['platform','accounts'],objects:['alerts','objects'],object:['alerts','objects'],'alert-objects':['alerts','objects'],growth:['operator-metrics'],'agent-traces':['traces','runs'],'session-traces':['traces','session'],'model-pool':['gateway','model-pool'],'platform/model-pool':['gateway','model-pool'],settings:['platform','general'],'platform-settings':['platform','general'],'skill-flywheel':['skill-loop'],'skill-governance':['skill-loop'],learning:['skill-loop'],skills:['skill-loop'],postgres:['database'],'postgresql':['database']};
      // 每个拆分视图的子模块清单；首项是该视图裸 hash（#alerts 等）的默认落地页。
      const viewModuleChildren = {gateway:['overview','model-pool'],platform:['general','probing','logs','heal','accounts'],alerts:['center','rules','strategies','metrics','objects','channels','silence'],signals:['metrics','logs','promql','panels','quality','catalog','tokens'],traces:['runs','session'],devices:['list','logs','register'],tenants:['list','create']};
      // 侧栏高亮回退：同一视图容器上的多个侧栏按钮（模型池 / 系统设置）按子模块区分；
      // 值必须与侧栏按钮的 data-view 一致。
      const moduleNavKey = {'gateway/overview':'gateway','gateway/model-pool':'gateway','platform/general':'platform','platform/probing':'platform','platform/logs':'platform','platform/heal':'platform','platform/accounts':'platform','signals/metrics':'signals','signals/logs':'signals','signals/promql':'signals','signals/catalog':'signals','signals/tokens':'signals','traces/runs':'traces','traces/session':'traces','devices/list':'devices','devices/logs':'devices','devices/register':'devices','tenants/list':'tenants','tenants/create':'tenants','alerts/metrics':'alerts/rules','alerts/objects':'alerts/rules'};
      function resolveViewRequest(requested){const requestText=String(requested||'overview');const boundary=requestText.indexOf('?');const raw=boundary<0?requestText:requestText.slice(0,boundary);const parts=raw.split('/');const head=parts[0];const rest=parts.slice(1).join('/');const alias=viewAliases[raw]||viewAliases[head];const name=Array.isArray(alias)?alias[0]:head;const children=viewModuleChildren[name];let child=Array.isArray(alias)&&alias[1]?alias[1]:'';if(rest&&children&&children.includes(rest))child=rest;if(!child&&children)child=children[0];const source=child?name+'/'+child:head;const view={name:name,child:child,source:source};if(boundary>=0&&source===raw&&(source==='alerts/center'||source==='alerts/objects')){const input=new URLSearchParams(requestText.slice(boundary+1)),safe=new URLSearchParams();for(const key of source==='alerts/center'?['incident','opened']:['object']){const value=input.get(key);if(value&&value.length<=240)safe.set(key,value)}if(safe.size)view.context='?'+safe.toString()}else if(boundary>=0&&source===raw){const input=new URLSearchParams(requestText.slice(boundary+1)),safe=new URLSearchParams();if(source==='alerts/strategies'){const sid=String(input.get('strategy')||'').trim();if(sid&&sid.length<=120)safe.set('strategy',sid)}else if(source==='signals/promql'){const query=String(input.get('query')||'').trim(),minutes=String(input.get('minutes')||'').trim();if(query&&query.length<=1500)safe.set('query',query);if(['60','240','1440','10080'].includes(minutes))safe.set('minutes',minutes)}else if(source==='signals/metrics'){const metric=String(input.get('metric')||'').trim(),minutes=String(input.get('minutes')||'').trim(),ssoUser=String(input.get('ssoUser')||'').trim();if(metric&&metric.length<=160)safe.set('metric',metric);if(['60','240','1440','10080'].includes(minutes))safe.set('minutes',minutes);if(ssoUser&&ssoUser.length<=120)safe.set('ssoUser',ssoUser)}else if(source==='signals/logs'){const service=String(input.get('service')||'').trim(),owner=String(input.get('owner')||'').trim(),severity=String(input.get('severity')||'').trim(),minutes=String(input.get('minutes')||'').trim();if(service&&service.length<=120)safe.set('service',service);if(owner&&owner.length<=120)safe.set('owner',owner);if(['1','9','13','17'].includes(severity))safe.set('severity',severity);if(['60','240','1440'].includes(minutes))safe.set('minutes',minutes)}if(safe.size)view.context='?'+safe.toString()}return view}
      const state = { overview:null, overviewHours:24, config:null, remediation:null, actions:null, learning:null, operatorMetrics:null, modelPool:null, objects:null, objectSelection:null, objectDetail:null, objectDetailLoading:false, objectSearch:'', objectTeam:'all', objectOwnerTeam:'all', objectLabel:'all', objectType:'all', objectArchived:'all', database:null, databaseHours:24, databaseLoading:false, databaseLoadedAt:0, databaseTableSelection:null, databaseTableDetail:null, databaseTablePage:1, databaseTableLoading:false, databaseTableSortColumn:'', databaseTableSortDirection:'asc', traceEnvironment:null, traceOutcome:null, investigationOverview:null, investigationOutcome:null, investigationQuery:'', pendingRemediate:null, pendingAlertDetail:null, pendingAlertEvidenceAt:null, pendingStrategyId:null, view:'overview', viewSource:'overview', domain:'cloud', category:'all', statusFilter:'all', search:'', editingKey:null, editorDirty:false, editorReturnFocus:null, templateEditing:false, accessRendered:false };
      const viewMeta = {overview:['可观测中心 / 总览','生产可观测与告警','先判断生产影响，再处理事故、维护告警，最后下钻到链路证据。'],gateway:['可观测中心 / 网关','网关',''],platform:['可观测中心 / 平台配置','平台配置','真实业务拨测、日志签名、自愈策略与全局设置。'],investigate:['可观测中心 / 事故调查','事故调查','关联异常趋势、代表证据与影响范围，形成可复核的根因假设。'],alerts:['可观测中心 / 告警策略','告警策略','管理指标、日志与拨测规则，验证阈值并安全配置通知。'],traces:['可观测中心 / 链路追踪','链路追踪','从原生 Trace 与会话链路定位慢请求、失败步骤和模型路由。'],'operator-metrics':['可观测中心 / 用户增长与活跃','用户增长与活跃','先看新增用户与活跃趋势，再核对对话、运行量和模型消耗。'],'data-health':['可观测中心 / 数据健康','数据健康','检查关键业务数据是否持续入库，并核对数量、趋势与最近写入。'],database:['可观测中心 / 数据库','数据库','从表目录和关系图下钻，并通过脱敏只读查询获取证据。'],'skill-loop':['可观测中心 / 学习与进化','Skill 数据闭环','把埋点采集、运行反馈、候选审核和发布回流放在同一条可追溯链路。'],evolution:['可观测中心 / 学习与进化','每日自我进化','查看证据聚合、质量闸门和可审核候选；候选不会自动上线。'],metrics:['可观测中心 / 告警策略','指标与数据源','核对系统指标的数据源、状态和阈值。'],rules:['可观测中心 / 告警策略','告警策略','按指标、日志和拨测筛选，完成数据源到通知的策略闭环。'],channels:['可观测中心 / 通知模板','通知模板','先确认投递状态，再按需编辑降噪策略与渠道凭据。'],'agent-traces':['可观测中心 / 链路追踪','链路追踪','从运行、模型、工具和关联证据定位单次 Agent / 会话问题。'],'session-traces':['可观测中心 / 链路追踪','会话 Trace','按会话重放用户到 Agent 的完整链路。'],'model-pool':['可观测中心 / 模型池','模型路由池','查看模型健康与路由配置。'],settings:['可观测中心 / 系统设置','系统配置','配置评估器、Canary 真实业务拨测和日志签名。'],'service-levels':['可观测中心 / SLO','SLO 与错误预算','用 SLO 和错误预算衡量用户可感知的可靠性。'],signals:['可观测中心 / 观测查询','观测查询','查询 OTLP 落库的指标与日志，把常用查询保存为自定义面板。'],devices:['可观测中心 / 边缘设备','边缘设备','查看设备状态，通过 SSH 采集端侧运行日志。'],'platform/accounts':['可观测中心 / 平台配置 · 账号行为','账号行为视角','按 SSO 账号聚合 Agent Run、会话用量、配置变更、事故处置与事件流水（只读审计）。'],'platform/model-pool':['可观测中心 / 系统配置 · 模型池','模型路由池','查看模型池目标健康、路由优先级与网关容量。'],'platform/general':['可观测中心 / 平台配置 · 评估器','平台配置 · 评估器','所有规则每分钟独立评估；配置全局开关与环境标签。'],'platform/probing':['可观测中心 / 系统配置 · 业务拨测','真实业务拨测','Canary 账号执行真实登录、AI 对话与只读工具调用。'],'platform/logs':['可观测中心 / 系统配置 · 日志签名','日志错误签名','固定文本匹配识别日志错误；原始日志不会进入通知。'],'platform/heal':['可观测中心 / 系统配置 · 自愈策略','自愈策略','自动自愈按首个匹配剧本执行；未开启时可手动一键自愈。'],'alerts/rules':['可观测中心 / 告警策略 · 策略','告警策略','按指标、日志和拨测筛选，完成数据源到通知的策略闭环。'],'alerts/strategies':['可观测中心 / 自定义策略','自定义策略','面向租户与平台的 PromQL 阈值策略：规则行一对多，持续时长判定触发与恢复。'],'alerts/silence':['可观测中心 / 告警屏蔽','告警屏蔽','计划内维护的屏蔽窗口：屏蔽期间事故照常记录、通知暂停，结束后自动补发。'],"alerts/center":['可观测中心 / 告警中心','告警中心','待认领、处理中与已关闭的处置队列，用 MTTA / MTTR 衡量响应效率。'],'alerts/metrics':['可观测中心 / 告警策略 · 数据源','指标与数据源','核对系统指标的数据源、状态和阈值。'],'alerts/objects':['可观测中心 / 告警策略 · 对象','告警对象','对象注册表与选择入口，查看最近 run、标签与归属。'],'alerts/channels':['可观测中心 / 告警策略 · 通知','通知模板','先确认投递状态，再按需编辑降噪策略与渠道凭据。'],'signals/metrics':['可观测中心 / 观测查询 · 指标','指标查询','查询 OTLP metrics 落库后的时序数据。'],'signals/logs':['可观测中心 / 观测查询 · 日志','日志查询','按服务与级别检索 OTLP logs 落库后的低敏感字段。'],'signals/panels':['可观测中心 / 观测查询 · 看板','自定义看板','把常用指标放在一起，按需查看详细趋势。'],'signals/quality':['可观测中心 / 观测查询 · 质量','质量与反馈','run 级评分与用户反馈的按天趋势。'],'signals/catalog':['可观测中心 / 观测查询 · 字典','指标字典','有哪些指标、什么含义、怎么查；点指标名自动填入查询。'],'signals/tokens':['可观测中心 / 观测查询 · 接入凭据','生态接入凭据','按人/服务/租户签发 OTLP 上报凭据；身份只在凭据层，遥测零 PII。'],'signals/promql':['可观测中心 / 观测查询 · PromQL','PromQL 查询','直接执行 PromQL 查询 Prometheus 深度历史；平台内 OTLP 序列请用指标查询。'],'traces/runs':['可观测中心 / 链路追踪 · 运行','链路追踪','从运行、模型、工具和关联证据定位单次 Agent / 会话问题。'],'traces/session':['可观测中心 / 链路追踪','链路追踪','按会话串联多次运行，展开运行查看调用证据。'],'devices/list':['可观测中心 / 边缘设备 · 清单','设备清单','查看设备在线状态、最近心跳与板级指标。'],'devices/logs':['可观测中心 / 边缘设备 · 日志','RDK 日志调查','平台通过 SSH 实时采集端侧日志，支持筛选、停止和导出。'],'devices/register':['可观测中心 / 边缘设备 · 注册','注册设备','签发设备 token 并部署 edge-agent。'],'tenants/list':['可观测中心 / 租户管理 · 列表','租户列表','查看租户状态、最近上报时间与凭据操作。'],'tenants/create':['可观测中心 / 租户管理 · 创建','创建租户','为新团队创建租户并签发探针 token。']};
      const categoryNames = {metric:'指标',log:'日志',probe:'拨测'};
      const statusNames = {healthy:'正常',observing:'Pending',warning:'告警',critical:'严重',stale:'数据过期',disabled:'已停用',open:'进行中',acknowledged:'已确认',silenced:'已静默',resolved:'已恢复',running:'运行中',no_candidate:'暂无候选',candidate_ready:'待审核',rejected:'已拒绝',blocked:'已阻塞',error:'失败',never:'未运行'};
      const severityNames = {critical:'严重',warning:'警告'};
      // 事件结果标签（event-ingest 契约：ok | error | rejected | degraded）。
      const outcomeNames = {ok:'成功',error:'失败',rejected:'被拒',degraded:'降级'};
      const fieldNames = {windowMinutes:'查询窗口（分钟）',minSamples:'最少样本数',threshold:'告警阈值',criticalThreshold:'严重阈值',ratePercent:'失败率阈值（%）',openAfter:'Pending 连续评估次数',resolveAfter:'连续恢复次数'};
      const make = (tag, cls, value) => { const node=document.createElement(tag); if(cls)node.className=cls; if(value!==undefined&&value!==null)node.textContent=String(value); return node; };
      const add = (parent, tag, cls, value) => { const node=make(tag,cls,value); parent.appendChild(node); return node; };
      const fmt = value => Number(value||0).toLocaleString();
      const pct = value => value==null?'—':(Number(value)*100).toFixed(1)+'%';
      const when = value => {if(!value)return '—';const date=new Date(value);return Number.isFinite(date.getTime())?date.toLocaleString('zh-CN',{hour12:false}):'—'};
      // 主站会话镜像（localStorage）：桌面 / 非 https / 跨源场景下 Cookie 带不到，
      // 镜像头是唯一凭证通道；同源 https 浏览器走 HttpOnly Cookie，由服务端直接读。
      // 键名必须与 apiHeaders 的小写会话头一致——大小写不同的两个键会被 fetch 合并
      // 成一个逗号值，服务端按 64-hex 校验会把整条会话判为无效。
      function studioSessionHeaders(){try{const headers={};if(!sessionStorage.getItem('d_obs_sso_session')){const session=localStorage.getItem('rdk_sso_session_mirror');if(session)headers['x-rdk-sso-session']=session;const cloud=localStorage.getItem('rdk_sso_session_mirror_cloud');if(cloud)headers['x-rdk-sso-session-cloud']=cloud}return headers}catch{return {}}}
      // 主站 SSO 账号登录（组员/管理员）：/api/ops/auth/login 成功后把主站
      // 会话存 sessionStorage（键名与 Studio 镜像不同，避免互相踩踏）。
      function obsSsoSessionId(){try{return sessionStorage.getItem('d_obs_sso_session')||''}catch{return ''}}
      function obsActiveTenant(){try{return sessionStorage.getItem('d_obs_active_tenant')||''}catch{return ''}}
      const opsSsoSession = obsSsoSessionId();
      const opsSsoActiveTenant = obsActiveTenant();
      // /auth/me 的启动结果：{user, tenants, admin, relayConfigured}。
      const obsAuthState = {me:null};
      let obsScopeVersion=0,obsScopeBlocked=false,obsScopeRefresh=null,obsAuthReadVersion=0;
      // 独立部署没有 Studio SSO 会话；用 URL ?ops-token= 一次性注入管理
      // token 存 sessionStorage（不落 localStorage、不留在地址栏），后续请求
      // 原样带上 x-admin-token 头。Studio 部署下该值为空，行为不变。
      function standaloneAdminToken(){try{const url=new URL(location.href);const fromUrl=url.searchParams.get('ops-token');if(fromUrl){sessionStorage.setItem('d_obs_admin_token',fromUrl);url.searchParams.delete('ops-token');history.replaceState(null,'',url)}return sessionStorage.getItem('d_obs_admin_token')||''}catch{return ''}}
      const opsAdminToken = standaloneAdminToken();
      // 租户视图入口：?tenant-token= 一次性注入租户 token（同样只存
      // sessionStorage）。租户模式下请求带 x-tenant-token 头，只展示本租户
      // 的拨测检查/事故/通知只读视图；不与 admin token 同时使用。
      function standaloneTenantToken(){try{const url=new URL(location.href);const fromUrl=url.searchParams.get('tenant-token');if(fromUrl){sessionStorage.setItem('d_obs_tenant_token',fromUrl);url.searchParams.delete('tenant-token');history.replaceState(null,'',url)}return sessionStorage.getItem('d_obs_tenant_token')||''}catch{return ''}}
      const opsTenantToken = standaloneTenantToken();
      const opsTenantMode = Boolean(opsTenantToken && !opsAdminToken);
      // 组员视图模式：由 /auth/me 的结果决定（会话可能来自同源 HttpOnly Cookie 的
      // 免登通道，此时 sessionStorage 里没有会话 id，不能拿它当判据）。启动时用
      // token 存在性给一个保守初值，me 解析后由 applyAuthMode 重算——apiHeaders 是
      // 闭包，按调用时刻读取该变量。声明必须排在两个 token 常量之后（const 暂时性死区）。
      let opsMemberMode = Boolean(opsSsoSession && opsSsoActiveTenant && !opsAdminToken && !opsTenantToken);
      // obsLoadMe 会先替换 me 快照；独立保存上次应用的身份，避免旧账号的行动域
      // 拒绝缓存阻止新账号自动重试，也避免继续展示旧账号的行动与统计。
      let obsAppliedActionIdentity = null;
      function applyAuthMode(me){const user=me&&me.user;const identity=JSON.stringify([user&&user.id!=null?String(user.id):'',Boolean(me&&me.admin)]);if(identity!==obsAppliedActionIdentity){obsAppliedActionIdentity=identity;state.actions=null;if(state.actionLoop){state.actionLoop.accessDenied=false;state.actionLoop.error='';state.actionLoop.loaded=false;state.actionLoop.actions=[];state.actionLoop.stats=[]}}const tenants=(me&&me.tenants)||[];opsMemberMode=Boolean(user&&!me.admin&&tenants.length&&!opsAdminToken&&!opsTenantToken&&opsSsoActiveTenant);return opsMemberMode}
      const apiHeaders = mutation => Object.assign({'content-type':'application/json'},studioSessionHeaders(),opsAdminToken?{'x-admin-token':opsAdminToken}:{},opsTenantMode?{'x-tenant-token':opsTenantToken}:{},opsSsoSession?{'x-rdk-sso-session':opsSsoSession}:{},opsMemberMode?{'x-rdk-obs-tenant':opsSsoActiveTenant}:{},mutation?{'X-RDK-Ops-Action':'observability'}:{});
      // 确认退出后把四条本地凭证全部清掉。只清 SSO 会话会让同一标签页里的 token 直连
      // 身份继续生效（刷新后仍是管理员，且会盖掉后续的账号登录）。
      let obsLogoutPending=false;
      async function obsLogout(){if(obsLogoutPending)return;obsLogoutPending=true;try{const response=await fetch(base+'/api/ops/auth/logout',{method:'POST',credentials:'same-origin',headers:Object.assign({'content-type':'application/json'},apiHeaders(false))});const data=await response.json().catch(()=>null);if(!response.ok||!data||data.ok!==true)throw new Error('logout_unconfirmed');try{['d_obs_sso_session','d_obs_active_tenant','d_obs_admin_token','d_obs_tenant_token'].forEach(key=>sessionStorage.removeItem(key))}catch{}location.reload()}catch{toast('退出未完成，登录信息尚未清除。请检查连接后重试退出。',false)}finally{obsLogoutPending=false}}
      // 登录屏判定用公开只读端点（永远 200）：业务端点的 403 既可能是「未登录」，
      // 也可能是某个模块域的权限降级，不能拿它当判据。
      async function obsAccessEnabled(){try{const response=await fetch(base+'/api/ops/observability/access',{headers:apiHeaders(false),credentials:'same-origin'});const data=await response.json().catch(()=>null);return response.ok&&data&&data.ok?Boolean(data.enabled):null}catch{return null}}
      async function obsLoadMe(){const version=++obsAuthReadVersion;try{const response=await fetch(base+'/api/ops/auth/me',{headers:apiHeaders(false),credentials:'same-origin'});if(!response.ok)return null;const data=await response.json().catch(()=>null);if(version!==obsAuthReadVersion||!data||!data.ok||!Object.prototype.hasOwnProperty.call(data,'user')||typeof data.admin!=='boolean')return null;obsAuthState.me=data;return data}catch{return null}};
      function obsAuthScopeKey(me){return JSON.stringify([me&&me.user&&me.user.id!=null?String(me.user.id):'',Boolean(me&&me.admin),(Array.isArray(me&&me.tenants)?me.tenants:[]).map(item=>[String(item.tenantId||''),String(item.role||'member')]).sort((a,b)=>a[0].localeCompare(b[0]))])}
      // 已确认失权后先撤下旧数据；整页重建使导航、控件和各工作区共同遵循新权限。
      // 身份读回没有变化时停在可重试门禁，避免相同403带着旧凭据自动重载循环。
      function suspendObsAuthScope(){
        if(obsScopeBlocked)return;
        obsScopeBlocked=true;obsScopeVersion++;obsAuthReadVersion++;
        state.overviewLoadRequestToken=(Number(state.overviewLoadRequestToken)||0)+1;
        state.overview=null;state.config=null;state.actions=null;state.objects=null;state.objectDetail=null;state.remediation=null;
        document.querySelectorAll('.view').forEach(node=>node.replaceChildren());
        document.querySelectorAll('[role="dialog"],[aria-modal="true"]').forEach(node=>{if(node.id!=='authGate')node.remove()});
        document.body.classList.add('auth-gate');
        let gate=document.getElementById('authGate');if(!gate){gate=make('div');gate.id='authGate';document.body.appendChild(gate)}
        gate.replaceChildren();gate.setAttribute('role','dialog');gate.setAttribute('aria-modal','true');gate.setAttribute('aria-labelledby','authScopeChangedTitle');
        const box=make('section','panel access');const title=add(box,'h2','','权限已变化');title.id='authScopeChangedTitle';
        add(box,'p','','旧视图已清除；重新加载后将按最新权限进入工作区。若仍无法访问，请联系管理员。');
        const retry=add(box,'button','btn primary','重新加载权限');retry.type='button';retry.addEventListener('click',()=>location.reload());
        const logout=add(box,'button','btn','退出');logout.type='button';logout.addEventListener('click',()=>obsLogout());gate.appendChild(box);
        projectTelemetryState('unauthorized');
      }
      function refreshObsAuthScope(denied=false){
        const previous=obsAuthScopeKey(obsAuthState.me);
        if(denied)suspendObsAuthScope();
        if(!obsAuthState.me||!obsAuthState.me.user||opsAdminToken||opsTenantMode)return Promise.resolve(!obsScopeBlocked);
        if(obsScopeRefresh)return obsScopeRefresh;
        if(obsScopeBlocked&&!denied)return Promise.resolve(false);
        const pending=(async()=>{const me=await obsLoadMe();if(me&&obsAuthScopeKey(me)!==previous){suspendObsAuthScope();location.reload();return false}return !obsScopeBlocked})();
        obsScopeRefresh=pending;pending.finally(()=>{if(obsScopeRefresh===pending)obsScopeRefresh=null});return pending;
      }
      // 轻提示统一走 OpsUI.toast：ok===false 时按 role=alert/assertive 立即播报，
      // 相同文案去重、悬停或聚焦暂停自动关闭；保留 (message, ok) 旧签名。
      function toast(message, ok=true){OpsUI.toast(message,ok)}
      // 暗色主题：head 里首帧恢复 html[data-theme]，这里补上切换按钮与持久化。
      // palette 的 dark 段挂在 html[data-theme="dark"] 上（对 :root 的 --cN
      // 变量整体覆盖），body 上的 theme-dark 类仅作样式钩子保留。
      function obsApplyTheme(dark){if(!document.documentElement||!document.body)return;document.documentElement.dataset.theme=dark?'dark':'light';document.body.classList.toggle('theme-dark',dark);const btn=$('themeToggle');if(btn)btn.textContent=dark?'☀':'◐';try{localStorage.setItem('ops-theme',dark?'dark':'light')}catch{}}
      function obsInitTheme(){if(!document.documentElement||!document.body)return;const dark=document.documentElement.dataset.theme==='dark';obsApplyTheme(dark);const btn=$('themeToggle');if(btn)btn.addEventListener('click',()=>obsApplyTheme(!(document.documentElement.dataset.theme==='dark')))}
      obsInitTheme();
      function setFeedback(id,message,ok=true){const node=$(id);if(!node)return;node.textContent=message;node.className='feedback '+(ok?'ok':'bad')}
      function projectTelemetryState(kind,label){const next=['live','stale','error','unauthorized'].includes(kind)?kind:'unknown';const header=$('headerTelemetryStatus');if(header){header.className='header-live '+next;header.textContent=label||({live:'Telemetry 已接入',stale:'Telemetry 可能过期',error:'Telemetry 加载失败',unauthorized:'Telemetry 未授权',unknown:'Telemetry 未确认'})[next]}const scope=$('scopeStatus');if(scope){scope.className='scope-status '+next;scope.textContent=next==='live'?'数据持续接入':next==='stale'?'数据可能过期':next==='unauthorized'?'当前账号无权限':next==='error'?'数据加载失败':'等待真实数据'}}
      function syncDomainSwitcher(domain){const edge=domain==='edge';document.querySelectorAll('[data-domain-tab]').forEach(button=>{const active=button.dataset.domainTab===domain;button.setAttribute('aria-selected',String(active));button.classList.toggle('active',active)});const context=$('domainContext');if(context){context.textContent=edge?'端侧':'云侧';context.title=edge?'机器人与 RDK 设备数据':'服务与应用数据'}document.body.dataset.domain=domain}
      function setDomain(requested,navigate=true){const domain=requested==='edge'?'edge':'cloud';state.domain=domain;syncDomainSwitcher(domain);if(navigate)setView(domain==='edge'?'devices':'overview')}
      // 最近一次成功加载的时刻（轮询节流用：所有加载分支都经过这里）。
      let obsLastOkAt=0;
      function applyOverviewSnapshot(overview){obsLastOkAt=Date.now();state.overview=overview||null;const alerting=state.overview&&state.overview.alerting;if(!alerting||!alerting.lastCheckedAt)projectTelemetryState('unknown');else if(alerting.status==='stale')projectTelemetryState('stale');else projectTelemetryState('live');if(state.overview&&typeof renderOverview==='function')renderOverview();if(typeof updateGlobalContext==='function')updateGlobalContext(state.overview);if(typeof setNavGroupAlerts==='function')setNavGroupAlerts(state.overview)}
      function syncScopeVisibility(name){const scope=$('overviewScopeBar');if(scope)scope.classList.toggle('hidden',!overviewScopedViews.includes(name))}
      function friendlyError(message){const labels={overview_unavailable:'总览数据暂不可用，请点击刷新重试',feishuWebhookUrl_not_configured:'请先填写飞书 Webhook URL',dingtalkWebhookUrl_not_configured:'请先填写钉钉 Webhook URL',wecomWebhookUrl_not_configured:'请先填写企业微信 Webhook URL',slackWebhookUrl_not_configured:'请先填写 Slack Webhook URL',telegramWebhookUrl_not_configured:'请先填写 Telegram Webhook URL',webhookUrl_not_configured:'请先填写通用 Webhook URL',feishu_contact_point_not_configured:'请先填写飞书 Webhook URL',webhook_contact_point_not_configured:'请先填写通用 Webhook URL',notification_delivery_disabled:'请先启用真实通知并关闭影子模式',not_authorized:'当前账号没有运营配置权限',remediation_cooldown:'该剧本近期已执行，处于冷却期，请稍后重试',remediation_already_running:'已有自愈正在执行，请等待其完成',remediation_store_unavailable:'审计数据库不可用，暂无法执行自愈',remediation_start_failed:'自愈执行单元启动失败',unknown_remediation_playbook:'未知的自愈剧本',action_store_unavailable:'行动审计数据库暂不可用，请稍后重试',action_evidence_proof_invalid:'证据包已过期或已变化，请重新研判',action_evidence_proof_required:'请从事故副驾生成带证据的行动',action_approval_expired:'审批已过期，请重新审批',action_state_conflict:'行动状态已被其他人更新，请刷新后继续',action_execution_failed:'白名单剧本执行失败，请查看后置验证',action_verification_failed:'后置验证未通过，请查看失败证据并加入回归集',action_completion_requires_approval:'该行动尚未完成审批',tenant_list_unavailable:'租户数据服务暂不可用，请稍后重试',tenant_create_failed:'创建租户失败，请核对参数后重试',tenant_already_exists:'该租户 ID 已存在',tenant_id_invalid:'租户 ID 不符合规范：需小写字母开头，2–40 字符',tenant_token_rotate_failed:'token 轮换失败，请稍后重试',tenant_status_failed:'租户状态更新失败，请稍后重试',tenant_not_found:'租户不存在或已被删除',tenant_scope_only:'该模块属于平台运营视图，租户凭证不可访问',tenant_members_unavailable:'组员数据服务暂不可用，请稍后重试',tenant_member_add_failed:'添加组员失败，请稍后重试',tenant_member_role_failed:'修改组员角色失败，请稍后重试',tenant_member_remove_failed:'移除组员失败，请稍后重试',member_not_found:'该账号不是本租户组员',member_already_exists:'该账号已是本租户组员',invalid_sso_user_id:'账号 ID 格式不正确（4–128 位字母数字）',invalid_member_role:'角色只支持 owner 或 member',last_owner_role_required:'本租户只剩这一个 owner，不能降级',last_owner_required:'本租户只剩这一个 owner，不能移除',not_a_member:'你不是该租户的组员',sso_relay_disabled:'账号登录未启用（未配置主站中继），请联系管理员',login_rate_limited:'登录尝试过于频繁，请 15 分钟后再试',sso_login_failed:'登录服务暂不可用，请稍后重试',missing_user_name_or_password:'请输入账号和密码',sso_relay_unavailable:'账号登录中继暂不可用，请稍后重试或联系管理员',tenant_disabled:'该租户已被停用，请联系平台管理员',central_store_disabled:'中心库未启用，租户与组员功能暂不可用',invalid_tenant_token:'租户 token 无效或已轮换，请重新获取',invalid_tenant_status:'租户状态只支持 active 或 disabled',observability_query_failed:'可观测数据查询失败，请稍后重试',postgres_table_detail_query_failed:'数据表详情查询失败，请稍后重试',telemetry_governance_unavailable:'遥测治理服务暂不可用，请稍后重试',model_replacement_preflight_failed:'新目标预探测未通过，未写入网关配置',rollback_confirmation_required:'回滚需要 confirm:ROLLBACK 确认',rollback_snapshot_incomplete:'替换前快照不完整，无法自动回滚',rollback_api_key_required:'快照不保存 Key，请重新输入原目标 API Key',rollback_preflight_failed:'原目标预探测未通过，未写入网关配置',model_cleanup_failed:'模型清理失败，请确认网关支持删除接口后重试',model_target_in_use:'该目标仍被路由引用，请先调整路由再清理',cleanup_confirmation_required:'清理需要确认',invalid_cleanup_target:'清理目标无效',model_target_not_found:'模型目标已不存在，请刷新列表',model_rollback_failed:'回滚失败，请稍后重试',action_origin_invalid:'提案来源无效',action_repropose_outcome_required:'只有执行失败或验证未通过的行动可以重新提案',action_repropose_failed:'重新提案失败，请稍后重试',action_evidence_not_found:'原行动引用的证据已不存在或不可访问，无法重新提案'};return labels[message]||'操作失败，请稍后重试'}
      function readOverviewPayload(data){const overview=data&&data.overview;if(!overview||typeof overview!=='object'||!overview.alerting||typeof overview.alerting!=='object')throw new Error('overview_unavailable');return overview}
      function section(title,hint){const node=make('section','panel section');const head=make('div','section-head');const box=make('div');add(box,'h2','',title);if(hint)add(box,'div','hint',hint);head.appendChild(box);node.appendChild(head);return node}
      function field(parent,id,labelText,value,type='text',full=false){const box=make('div','field'+(full?' full':''));const label=add(box,'label','',labelText);label.htmlFor=id;const input=make(type==='textarea'?'textarea':'input');input.id=id;if(type!=='textarea')input.type=type;if(type==='password'){input.autocomplete='new-password';input.name='ops-secret-'+id;input.dataset.lpignore='true';input.dataset['1pIgnore']='true'}input.value=value==null?'':String(value);box.appendChild(input);parent.appendChild(box);return input}
      function selectField(parent,id,labelText,value,options,full=false){const box=make('div','field'+(full?' full':''));const label=add(box,'label','',labelText);label.htmlFor=id;const select=make('select');select.id=id;options.forEach(optionData=>{const option=make('option','',optionData[1]);option.value=optionData[0];option.selected=optionData[0]===value;select.appendChild(option)});box.appendChild(select);parent.appendChild(box);return select}
      function switchField(parent,id,labelText,checked){const label=make('label','switch');const input=make('input');input.type='checkbox';input.id=id;input.checked=Boolean(checked);label.appendChild(input);label.appendChild(document.createTextNode(labelText));parent.appendChild(label);return input}
      // 模块级403保留工作区；明确的租户失权必须立即撤下旧数据，并核对最新权限。
      let obsForbiddenNotifiedAt=0;let obsForbiddenCode='';
      // 只有这些 403 说明「你的身份/租户权限变了」——需要提示并重查身份。
      // 其余 403 是模块级能力差异（admin token 直连下行动域的预期降级、租户 token
      // 的只读限制等），按原有方式静默降级：否则每轮轮询都会弹一次误报。
      // 只列「身份/租户权限被改动」的码：invalid_tenant_token 是 gate 的 401
      // （真凭证失效），tenant_scope_only 是「租户凭证打了平台面」的正常收敛，
      // 两者都不该当作权限变化来提示。
      const OBS_IDENTITY_FORBIDDEN_CODES=['not_a_member','tenant_disabled'];
      function handleForbidden(code){
        if(!OBS_IDENTITY_FORBIDDEN_CODES.includes(code))return false;
        const now=Date.now();
        projectTelemetryState('unauthorized');
        if(code!==obsForbiddenCode||now-obsForbiddenNotifiedAt>15000){obsForbiddenNotifiedAt=now;obsForbiddenCode=code;toast('权限已变化：'+friendlyError(code),false)}
        refreshObsAuthScope(true);
        return true;
      }
      async function request(path, options){
        const version=obsScopeVersion,scope=obsAuthScopeKey(obsAuthState.me);
        const checkScope=()=>{if(obsScopeBlocked||version!==obsScopeVersion||scope!==obsAuthScopeKey(obsAuthState.me))throw new Error('obs_scope_changed')};
        checkScope();const response=await fetch(base+path,Object.assign({credentials:'same-origin',headers:apiHeaders(Boolean(options&&options.method&&options.method!=='GET'))},options||{}));checkScope();
        if(response.status===401){suspendObsAuthScope();if(!opsAdminToken&&!opsTenantMode)renderAccess();throw new Error('not_authorized')}
        if(response.status===403){const denied=await response.json().catch(()=>({}));checkScope();const code=String((denied&&(denied.error||denied.message))||'not_authorized');const deniedError=new Error(code);deniedError.status=403;deniedError.forbidden=handleForbidden(code);if(!deniedError.forbidden)refreshObsAuthScope();throw deniedError}
        const data=await response.json().catch(()=>({}));checkScope();if(!response.ok||!data.ok){const failure=new Error(data.message||data.error||(data.result&&data.result.error)||('HTTP '+response.status));failure.status=response.status;if(data&&data.preflight)failure.preflight=data.preflight;if(data&&data.snapshot)failure.snapshot=data.snapshot;throw failure}return data;
      }
      // SSH 调试不依赖中心库；该深链验证运营令牌时直接使用 SSH 设备入口。
      function accessVerificationPath(){return state.view==='devices'&&state.viewChild==='logs'?'/api/ops/observability/ssh-logs/targets':'/api/ops/observability/access'}
      function renderObsLoginBrand(){
        const brand=make('div','auth-gate-brand');
        const src=document.getElementById('ditingBrandLogo')?.getAttribute('src');
        if(src){
          const logo=add(brand,'img','diting-brand-logo');
          logo.setAttribute('src',src);
          logo.setAttribute('alt','地听');
          logo.setAttribute('width','2012');
          logo.setAttribute('height','782');
        }else{
          add(brand,'strong','','地听');
        }
        add(brand,'small','diting-brand-caption','数据与可观测中心');
        return brand;
      }
      function renderAccess(){ // admin-token 直连模式下 action/证据域仍要求 SSO 账号身份；
      // 租户 token 模式是只读降级，两种情况都不该把已渲染的看板整体盖住。
      if(opsAdminToken||opsTenantMode){projectTelemetryState('unauthorized');return}
      projectTelemetryState('unauthorized');
      // Studio 式登录门：未登录不进入工作台主体——隐藏壳层，全屏只呈现登录页。
      document.body.classList.add('auth-gate');
      // 首次导览属于已登录工作区；不要让它留在登录门后面继续占用焦点或被读屏器读取。
      const tour=document.getElementById('tourCard');if(tour)tour.remove();
      if(state.accessRendered)return;state.accessRendered=true;
      let gate=document.getElementById('authGate');
      if(!gate){gate=make('div');gate.id='authGate';document.body.appendChild(gate)}
      gate.setAttribute('role','dialog');gate.setAttribute('aria-modal','true');gate.setAttribute('aria-labelledby','authGateTitle');
      gate.replaceChildren();
      gate.appendChild(renderObsLoginBrand());
      const relayReady=Boolean(obsAuthState.me&&obsAuthState.me.relayConfigured);
      const box=make('section','panel access');box.dataset.accessScreen='true';const title=add(box,'h2','','需要运营账号登录');title.id='authGateTitle';add(box,'p','',relayReady?'本页数据受运营账号权限保护。可使用主站账号登录，也可使用运营令牌入口。':'本页数据受运营账号权限保护。当前环境仅开放运营令牌入口，请联系平台管理员获取令牌。');
      // 主站账号登录：中继可用时为主表单（组员/管理员共用）；成功后把主站
      // 会话存 sessionStorage 并整页重载，让初始化流程带会话重跑。
      if(relayReady){
        const accountForm=make('form');accountForm.className='access-form';accountForm.noValidate=true;
        const userField=field(accountForm,'obsLoginUser','主站账号','','text',false);
        userField.placeholder='账号名（与主站登录一致）';userField.autocomplete='username';
        const passField=field(accountForm,'obsLoginPassword','密码','','password',false);
        passField.placeholder='主站账号密码';
        const submit=add(accountForm,'button','btn primary','登录');submit.type='submit';
        const note=add(accountForm,'div','feedback',' ');
        accountForm.addEventListener('submit',async event=>{event.preventDefault();const userName=String(userField.value||'').trim();const password=String(passField.value||'');if(!userName||!password){note.textContent='请输入账号和密码';note.className='feedback bad';return}submit.disabled=true;submit.textContent='登录中…';
          try{const response=await fetch(base+'/api/ops/auth/login',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({userName,password})});
            const data=await response.json().catch(()=>({}));
            if(response.ok&&data.ok&&data.sessionId){sessionStorage.setItem('d_obs_sso_session',data.sessionId);location.reload();return}
            // friendlyError 现在有兜底文案，不能再靠 || 区分「未知错误码」；
            // 中继自身故障码之外的一切失败都按凭据不正确提示（避免泄露原始错误码）。
            const relayCodes=['missing_user_name_or_password','login_rate_limited','sso_relay_disabled','sso_relay_unavailable','sso_login_failed','cross_origin_login_denied','invalid_origin'];
            note.textContent=relayCodes.includes(String(data.error||''))?friendlyError(data.error):'账号或密码不正确，请重试';note.className='feedback bad';
          }catch{note.textContent='网络异常，请稍后重试';note.className='feedback bad'}
          submit.disabled=false;submit.textContent='登录'});
        box.appendChild(accountForm);
        const divider=make('div','hint');divider.style.margin='14px 0 6px';divider.textContent='也可以使用运营令牌（管理员直连）：';box.appendChild(divider);
      }
      const form=make('form');form.className='access-form';form.noValidate=true;
      const input=field(form,'opsTokenInput','运营令牌','','password',true);input.placeholder='运营令牌（ops-token）';
      const submit=add(form,'button','btn primary','登录');submit.type='submit';
      const note=add(form,'div','feedback',' ');
      form.addEventListener('submit',async event=>{event.preventDefault();const value=String(input.value||'').trim();if(!value){note.textContent='请输入运营令牌';note.className='feedback bad';return}submit.disabled=true;submit.textContent='验证中…';
        try{const response=await fetch(base+accessVerificationPath(),{headers:{'content-type':'application/json','x-admin-token':value}});
          if(response.ok){sessionStorage.setItem('d_obs_admin_token',value);location.reload();return}
          note.textContent='令牌无效或权限不足，请核对后重试';note.className='feedback bad';
        }catch{note.textContent='网络异常，请稍后重试';note.className='feedback bad'}
        submit.disabled=false;submit.textContent='登录'});
      box.appendChild(form);
      gate.appendChild(box);const fresh=$('fresh');if(fresh)fresh.textContent='真实数据和配置受运营账号权限保护';setTimeout(()=>{try{(relayReady?userField:input).focus()}catch{}},50)}
      // 管理员选中租户时用 ?tenant= 把概览切到该租户视角：服务端只对管理员生效
      // 且会校验租户存在（组员模式走 x-rdk-obs-tenant 头，不经过这里）。
      function adminTenantQuery(){try{const me=obsAuthState.me;const tenant=obsActiveTenant();return me&&me.admin&&tenant?'&tenant='+encodeURIComponent(tenant):''}catch{return ''}}
      function updateViewHeader(source,name){const meta=viewMeta[source]||viewMeta[name]||viewMeta.overview;[['pageKicker',meta[0]],['pageTitle',meta[1]],['pageIntro',meta[2]]].forEach(item=>{const node=$(item[0]);if(node)node.textContent=item[1]});document.title='地听 · '+meta[1]}
      const navGroupByView={overview:'primary','operator-metrics':'primary','signals/panels':'primary',investigate:'core','alerts/center':'core',alerts:'core',traces:'core',signals:'data','signals/quality':'data','service-levels':'data',devices:'infra','data-health':'infra',database:'infra','skill-loop':'learning',evolution:'learning',platform:'advanced',tenants:'advanced','alerts/rules':'alertconfig','alerts/strategies':'alertconfig','alerts/metrics':'alertconfig','alerts/objects':'alertconfig','alerts/channels':'alertconfig','alerts/silence':'alertconfig'};
      // 多级收起菜单的统一徽章层：分组收起时把组内关键计数提升到分组头，
      // 展开后组内 tab 上的计数继续可见；两个位置由同一份状态驱动，避免漂移。
      function navBadgeValue(id){const node=$(id);if(!node||node.hidden)return 0;const value=Number(node.textContent);return Number.isFinite(value)?value:0}
      function activeIncidentCount(o){const incidents=Array.isArray(o&&o.incidents)?o.incidents:[];return incidents.filter(item=>['open','acknowledged','silenced'].includes(item.status)).length}
      function setNavGroupAlerts(o){const count=o!=null?activeIncidentCount(o):navBadgeValue('incidentCount');const incidentBadge=$('incidentCount');if(incidentBadge){incidentBadge.textContent=count?String(count):'';incidentBadge.hidden=!count;incidentBadge.title=count?count+' 个进行中事故':''}const coreAlert=$('navCoreAlert');if(coreAlert){coreAlert.textContent=count?String(count):'';coreAlert.hidden=!count;coreAlert.title=count?count+' 个进行中事故':'';const group=coreAlert.closest('.nav-group');if(group)group.classList.toggle('has-alert',count>0)}const overviewCount=$('overviewCount');if(overviewCount){overviewCount.textContent=count?String(count):'';overviewCount.hidden=!count;overviewCount.title=count?count+' 个进行中事故':''}}
      function openNavGroupForView(name,source){const key=document.querySelector('[data-view="'+source+'"]')?source:(moduleNavKey[source]||name);const target=document.querySelector('.module-tab[data-view="'+key+'"]');const parent=target&&target.closest('.nav-group');document.querySelectorAll('.nav-group').forEach(group=>{group.open=group===parent})}
      function initNavGroups(){document.querySelectorAll('.nav-group').forEach(group=>group.addEventListener('toggle',()=>{if(group.open)document.querySelectorAll('.nav-group').forEach(other=>{if(other!==group)other.open=false})}))}
      // Grafana 大盘在 nginx 后有统一鉴权门（auth_request），顶级导航带不了
      // 工作台的凭据头。点击时先换取门禁 cookie，失败保留工作台并说明原因。
      // 新标签必须在点击栈内预开；立即断开 opener，成功后才导航到原链接。
      function initGrafanaLink(){
        const link=document.querySelector('a.module-tab[href^="/dobs/grafana/"]');if(!link)return;
        let pending=false;
        link.addEventListener('click',async event=>{
          event.preventDefault();if(pending)return;
          const target=link.getAttribute('href');pending=true;link.setAttribute('aria-busy','true');
          let tab=null;
          try{tab=window.open('about:blank','_blank');if(tab)tab.opener=null}catch{}
          const closePendingTab=()=>{try{if(tab&&!tab.closed)tab.close()}catch{}};
          try{
            const response=await fetch(base+'/api/ops/grafana/session',{credentials:'same-origin',headers:apiHeaders(false)});
            if(!response.ok){
              const data=await response.json().catch(()=>null);const code=String(data&&(data.error||data.message)||'');
              const reasons={not_authorized:'当前身份无运营访问权限，请重新登录或联系管理员',tenant_scope_only:'当前租户凭证不能访问 Grafana，请使用运营账号',not_a_member:'当前账号已无租户访问权限，请联系管理员',tenant_disabled:'当前租户已停用，请联系管理员',invalid_tenant_token:'租户凭证已失效，请重新登录',central_store_disabled:'Grafana 门禁尚未配置，请联系管理员'};
              const reason=reasons[code]||(response.status===401?'登录会话已失效，请重新登录':response.status===403?'当前身份无运营访问权限，请联系管理员':response.status===503?'Grafana 访问服务暂不可用，请稍后重试':'会话交换失败（HTTP '+response.status+'），请稍后重试');
              closePendingTab();toast('无法打开 Grafana：'+reason,false);return;
            }
            if(tab){if(!tab.closed)tab.location.replace(target);else toast('Grafana 标签页已关闭，可再次点击打开',false)}
            else location.assign(target);
          }catch{closePendingTab();toast('无法打开 Grafana：连接失败，请检查网络后重试',false)}
          finally{pending=false;link.removeAttribute('aria-busy')}
        });
      }

      function applyViewModules(name,source){const section=$('view-'+name);if(!section)return;const modules=section.querySelectorAll('[data-view-module]');if(!modules.length)return;section.setAttribute('data-active-module',source);modules.forEach(node=>{const active=node.dataset.viewModule===source;node.classList.toggle('is-active',active);if(active)node.removeAttribute('hidden');else node.setAttribute('hidden','')});section.querySelectorAll('[data-module-tab]').forEach(tab=>{const active=tab.dataset.moduleTab===source;tab.classList.toggle('is-active',active);tab.setAttribute('aria-selected',active?'true':'false')})}
      function setView(requested, updateHash=true){const resolved=resolveViewRequest(requested);const name=resolved.name;const source=resolved.source;if(!viewNames.includes(name))return setView('overview',updateHash);if(name==='devices'&&state.domain!=='edge')setDomain('edge',false);else if(name!=='devices'&&state.domain==='edge')setDomain('cloud',false);// 租户只读模式收敛到总览视图：其余视图属于平台运营域。
      if(opsTenantMode&&name!=='overview')return setView('overview',updateHash);
      // SSO 组员模式：放开总览（本租户只读）、租户（owner 管组员 /
      // member 看本租户名单）与告警中心（本租户事故处置）；其余视图属于平台运营域。
      if(opsMemberMode&&name!=='overview'&&name!=='tenants'&&!(name==='alerts'&&(resolved.child==='center'||resolved.child==='strategies')))return setView('overview',updateHash);if(typeof syncAlertRunDrilldownView==='function')syncAlertRunDrilldownView(name,resolved.child,updateHash);if(typeof syncAlertLogDrilldownView==='function')syncAlertLogDrilldownView(name,resolved.child,updateHash);state.view=name;state.viewSource=source;state.viewChild=resolved.child;updateViewHeader(source,name);syncScopeVisibility(name);openNavGroupForView(name,source);const activeView=document.querySelector('[data-view="'+source+'"]')?source:(moduleNavKey[source]||name);document.querySelectorAll('[data-view]').forEach(button=>{const active=button.dataset.view===activeView;button.classList.toggle('active',active);if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current')});viewNames.forEach(view=>{const node=$('view-'+view);if(node)node.classList.toggle('hidden',view!==name)});if(updateHash){const nextHash='#'+source+(resolved.context||'');if(resolved.context&&location.hash!==nextHash&&typeof history.pushState==='function')history.pushState(null,'',nextHash);else history.replaceState(null,'',nextHash)}applyViewModules(name,source);if(name==='overview'&&typeof loadOverviewTokenBudget==='function')loadOverviewTokenBudget();if(name==='investigate'&&typeof renderInvestigation==='function')renderInvestigation(state.investigationOverview||state.overview);if(name==='signals'){if(resolved.context&&typeof queueSignalsDeepLink==='function')queueSignalsDeepLink(resolved.child,new URLSearchParams(resolved.context.slice(1)));if(typeof renderSignalsView==='function')renderSignalsView()}if(name==='devices'&&resolved.child==='list'&&typeof loadDevicesView==='function')loadDevicesView();if(name==='service-levels')renderServiceLevels();if(name==='operator-metrics'&&typeof loadOperatorMetrics==='function')loadOperatorMetrics(false);if((name==='data-health'||name==='database')&&typeof loadPostgresDashboard==='function')loadPostgresDashboard();if((name==='skill-loop'||name==='evolution')&&typeof renderLearningModules==='function')renderLearningModules();if(name==='alerts'){if(!opsMemberMode){if(typeof renderMetrics==='function')renderMetrics();if(typeof renderObjects==='function')renderObjects();renderRules();renderChannels()}if(resolved.child==='center'&&typeof loadIncidentCenter==='function')loadIncidentCenter();if(resolved.child==='strategies'){if(resolved.context){const sid=new URLSearchParams(resolved.context.slice(1)).get('strategy');if(sid)state.pendingStrategyId=sid}if(typeof loadStrategyList==='function')loadStrategyList()}if(resolved.child==='silence'&&typeof renderSilencePage==='function')renderSilencePage()}if(name==='traces'){if(typeof renderNativeTraces==='function')renderNativeTraces();if(typeof refreshTraceSearch==='function')refreshTraceSearch()}if(name==='tenants'){if(opsMemberMode&&typeof renderObsMemberTenantsView==='function')renderObsMemberTenantsView();else{bindTenantPanel();loadTenants()}}if(name==='gateway'){if(typeof renderSettings==='function')renderSettings();if(resolved.child==='overview'&&typeof renderGatewayOverview==='function')renderGatewayOverview();if(resolved.child==='model-pool'&&typeof renderModelPool==='function')renderModelPool()}if(name==='platform'){renderSettings();renderEvolution();if(resolved.child==='accounts'&&typeof renderAccountActivity==='function')renderAccountActivity()}}
      function loadErrorHint(label){const text=String(label||'');if(text.includes('中心库未启用'))return '当前环境尚未配置中心库；完成数据库配置后即可使用租户与组员数据。';if(text.includes('权限'))return '请确认当前账号的运营权限后重试。';return '请检查网络或运营权限后重试。'}
      // 加载/失败面板统一走 OpsUI.state：失败态 role=alert/assertive + 重试按钮，
      // 加载态 role=status；结构与类名（panel.load-state）保持不变。
      function renderLoadPanel(root,label,error){if(!root)return;OpsUI.state(root,error?{kind:'error',title:label,hint:loadErrorHint(label),retry:function(){loadAll(true)}}:{kind:'loading',title:'正在加载'+label+'…',hint:'已发起真实数据请求，请稍候。'})}
      function renderInitialLoading(){if(state.config)return;renderLoadPanel($('metricsContent'),'指标与数据源',false);renderLoadPanel($('rulesList'),'告警策略',false);renderLoadPanel($('templateSummary'),'通知模板',false);renderLoadPanel($('settingsContentGeneral'),'评估器设置',false);renderLoadPanel($('settingsContentProbing'),'真实业务拨测',false);renderLoadPanel($('settingsContentLogs'),'日志错误签名',false);renderLoadPanel($('settingsContentHeal'),'自愈策略',false)}
      function renderInitialError(message){if(state.config)return;const label='加载失败：'+friendlyError(message);renderLoadPanel($('metricsContent'),label,true);renderLoadPanel($('rulesList'),label,true);renderLoadPanel($('templateSummary'),label,true);renderLoadPanel($('settingsContentGeneral'),label,true);renderLoadPanel($('settingsContentProbing'),label,true);renderLoadPanel($('settingsContentLogs'),label,true);renderLoadPanel($('settingsContentHeal'),label,true)}
      function overviewNumber(value){const parsed=Number(value);return Number.isFinite(parsed)?parsed:0}
      function overviewChecks(o){return Array.isArray(o&&o.checks)?o.checks:[]}
      function overviewIncidents(o){return Array.isArray(o&&o.incidents)?o.incidents:[]}
      function checkStatus(key){return overviewChecks(state.overview).find(check=>check.key===key)}
      function conditionText(def,rule){if(def.key==='metric-anomaly')return '偏离基线 z-score ≥ '+rule.threshold;if(['north-star-ai-human-consistency','north-star-retention-d1','north-star-first-success-rate'].includes(def.key))return def.title.replace(/回落$/,'')+'低于 '+rule.threshold+'%，且样本 ≥ '+rule.minSamples;if(def.key==='north-star-skill-hit-rate')return '7 天命中率低于 '+rule.threshold+'%，且样本 ≥ '+rule.minSamples;if(def.key==='ai-run-degraded-rate')return '样本 ≥ '+rule.minSamples+'，失败/部分完成率 ≥ '+rule.ratePercent+'%，且异常数 ≥ '+rule.threshold;if(def.key==='llm-token-budget'||def.key==='llm-token-burst')return rule.windowMinutes+' 分钟内 token 总量 ≥ '+Number(rule.threshold).toLocaleString();if(def.key==='otlp-trace-freshness')return '最近一次 span 落库距今 ≥ '+Number(rule.threshold).toLocaleString()+' 分钟（严重 ≥ '+Number(rule.criticalThreshold).toLocaleString()+' 分钟）';if(def.key==='api-5xx-spike')return rule.windowMinutes+' 分钟内计数 ≥ '+rule.threshold+'，客户端错误需独立样本 ≥ '+rule.minSamples;if(def.key==='disk-space')return '磁盘使用率 ≥ '+rule.threshold+'%（node_exporter）';if(def.key==='node-memory-pressure')return '内存使用率 ≥ '+rule.threshold+'%（node_exporter）';if(def.key==='node-cpu-load')return '每核负载 ≥ '+rule.threshold+'%（100% = 满载一核）';if(def.key==='host-tcp-syn-flood')return '5 分钟 TCP 队列溢出/丢包 ≥ '+rule.threshold+' 次';if(def.key==='host-network-egress-spike')return '物理网卡 5 分钟出站速率 ≥ '+rule.threshold+' MB/s';if(def.key==='nginx-cc-or-rate-limit')return rule.windowMinutes+' 分钟单外部 IP 非静态请求 ≥ '+rule.threshold+' 次（或 429 ≥ 20 次）';if(def.key==='host-ssh-unexpected-login')return rule.windowMinutes+' 分钟内出现 ≥ '+rule.threshold+' 次非白名单 SSH 登录';if(def.key==='slo-error-budget-burn')return '1h / 6h 错误预算燃烧率 ≥ '+rule.threshold+'x';if(def.key==='external-tls')return '证书剩余天数 < '+rule.threshold+' 天';if(def.category==='probe')return '不可用，或耗时 ≥ '+rule.threshold+' ms';return rule.windowMinutes+' 分钟窗口内计数 ≥ '+rule.threshold}
      function criticalText(def,rule){if(['north-star-skill-hit-rate','north-star-ai-human-consistency','north-star-retention-d1','north-star-first-success-rate'].includes(def.key))return '低于 '+rule.criticalThreshold+'%（样本 ≥ '+rule.minSamples+'）';if(def.key==='metric-anomaly')return '偏离基线 z-score ≥ '+rule.criticalThreshold;if(def.key==='external-tls')return '证书校验失败立即视为严重';if(def.key==='disk-space')return '严重：≥ '+rule.criticalThreshold+'%';if(def.key==='host-network-egress-spike')return '严重：≥ '+rule.criticalThreshold+' MB/s';if(def.key==='host-tcp-syn-flood')return '严重：≥ '+rule.criticalThreshold+' 次';if(def.key==='llm-token-burst')return '严重阈值：'+Number(rule.criticalThreshold).toLocaleString()+' tokens';if(def.key==='nginx-cc-or-rate-limit')return '严重：单 IP ≥ '+rule.criticalThreshold+' 次（或 429 ≥ 80 次）';if(def.key==='host-ssh-unexpected-login')return '任意非白名单 SSH 成功登录立即视为严重';if(def.key==='slo-error-budget-burn')return '严重燃烧：≥ '+rule.criticalThreshold+'x';if(def.category==='probe')return '严重延迟：≥ '+rule.criticalThreshold+' ms';return '严重阈值：'+rule.criticalThreshold}
      function resolvedChannel(rule){return rule.notificationChannel==='default'?state.config.notification.channel:rule.notificationChannel}
      function channelMeta(){const list=state.config&&state.config.notification&&Array.isArray(state.config.notification.channels)?state.config.notification.channels:[];const map={};list.forEach(item=>{map[item.channel]=item});return map}
      function channelLabel(channel){const meta=channelMeta()[channel];return meta?meta.label:(channel==='webhook'?'通用 Webhook':channel)}
      function channelConfigured(rule){const channel=resolvedChannel(rule);if(channel==='none')return false;const meta=channelMeta()[channel];if(meta)return Boolean(meta.webhookConfigured);if(channel==='feishu')return Boolean(state.config.notification.feishuWebhookConfigured);return Boolean(state.config.notification.genericWebhookConfigured)}
      function channelText(rule){if(rule.notificationChannel==='none')return '不发送';const channel=resolvedChannel(rule);return (rule.notificationChannel==='default'?'默认 · ':'')+channelLabel(channel)+(channelConfigured(rule)?'':'（未配置）')}
      function channelOptionsForEditor(){const options=[['default','继承默认渠道']];channelMeta()&&Object.keys(channelMeta()).forEach(ch=>{options.push([ch,channelLabel(ch)])});if(options.length<2){options.push(['feishu','飞书机器人'],['webhook','通用 Webhook'])}options.push(['none','不发送，仅记录']);return options}
      function dataSourceName(def){if(def.key.startsWith('external-'))return '异地拨测';if(def.key.startsWith('synthetic-'))return '真实业务链路拨测';if(def.key==='slo-error-budget-burn')return 'SLO 错误预算引擎';if(def.key==='agent-model-target-degraded')return '3100/3101 gateway target-health';if(def.key==='nginx-5xx-log'||def.key==='nginx-auth-abuse'||def.key==='nginx-cc-or-rate-limit'||def.key==='nginx-vuln-scan')return 'Nginx access.log';if(def.key==='host-ssh-bruteforce'||def.key==='host-ssh-unexpected-login')return 'systemd / sshd';if(def.key==='postgres-error-log'||def.key==='central-database')return 'PostgreSQL';if(def.key==='node-memory-pressure'||def.key==='node-cpu-load'||def.key==='disk-space'||def.key==='host-tcp-syn-flood'||def.key==='host-network-egress-spike')return 'Prometheus · 本机指标';if(def.key==='service-crash-signature'||def.key==='process-unhandled-error'||def.key==='internal-health')return 'systemd / 本机';if(def.category==='metric')return 'RDK 运营遥测';return '独立巡检 Worker'}
      function targetName(def){return def.key.startsWith('external-')?'异地探针':'主站'}
      function ruleAuthor(def,rule){if(rule.createdBy)return rule.createdBy;const inFile=Boolean(state.config.configFilePresent)&&!(state.config.defaultOnlyRuleKeys||[]).includes(def.key);return inFile?'存量':'内置'}
${OPS_OBSERVABILITY_METRICS_WORKSPACE_SCRIPT}
      // 告警详情抽屉与静态 ruleDrawer/eventDrawer 同构：fixed 遮罩承载 .drawer，
      // 保证 ✕ 不随页面滚动移出视口；Esc 与点遮罩均可关闭。
      // 告警详情抽屉统一走 OpsUI.dialog：在既有 Esc / 点遮罩关闭之上补齐焦点
      // 圈定、关闭后焦点归还与 body 滚动锁；id 与 'open' 类名保持不变。
      // api 同时挂在 shell.opsui 上，closeAlertDetail 据此走统一关闭通道。
      function ensureAlertDetailDrawer(){let shell=document.getElementById('alertDetailDrawer');if(shell)return shell;shell=OpsUI.dialog({id:'alertDetailDrawer',label:'告警详情',closeOnBackdrop:true,closeOnEscape:true}).shell;document.body.appendChild(shell);return shell}
      function showAlertDetailDrawer(shell,initialFocus){
        const alreadyOpen=shell.classList.contains('open');
        if(shell.opsui)shell.opsui.open();else shell.classList.add('open');
        if(alreadyOpen)initialFocus.focus?.({preventScroll:true});
      }
      function openAlertDetail(def,evidenceAt=null,evidenceOptions){const rule=state.config?.rules[def.key];if(!rule)return;const check=checkStatus(def.key);const status=ruleEvaluationStatus(rule,check);
        const shell=ensureAlertDetailDrawer();const drawer=shell.firstElementChild;
        drawer.replaceChildren();
        const head=make('div','drawer-head');add(head,'h2','',def.title);const closeBtn=add(head,'button','icon-btn','✕');closeBtn.type='button';closeBtn.setAttribute('aria-label','关闭告警详情');closeBtn.addEventListener('click',closeAlertDetail);drawer.appendChild(head);
        const body=make('div','drawer-body');drawer.appendChild(body);
        const statusRow=make('div','alert-detail-status');statusRow.appendChild(make('span','state-dot '+status));
        add(statusRow,'strong','',(evidenceAt?'当前状态 · ':'')+(ruleStates[status]||status));
        add(statusRow,'span','',dataSourceName(def));body.appendChild(statusRow);
        add(body,'div','check-summary',check?.summary||'暂无最近评估结果');
        if(typeof mountAlertEvidence==='function')mountAlertEvidence(body,def,evidenceAt,evidenceOptions);
        const scopedEvidence=typeof alertEvidenceHasScopedInvestigation==='function'&&alertEvidenceHasScopedInvestigation(def.key);
        const drawerActions=add(body,'div','form-actions');
        if(typeof evidenceOptions?.returnToIncident==='function'){
          const back=add(drawerActions,'button','btn alert-evidence-action','返回告警处置');back.type='button';back.addEventListener('click',evidenceOptions.returnToIncident);
        }else if(scopedEvidence&&state.view==='overview'&&typeof openOverviewIncident==='function'){
          const incidentsBtn=add(drawerActions,'button','btn alert-evidence-action','展开告警处置');incidentsBtn.type='button';incidentsBtn.addEventListener('click',()=>{closeAlertDetail();openOverviewIncident(def.key)});
        }else if(typeof openIncidentDrawer==='function'){
          const icList=typeof icData!=='undefined'&&icData&&Array.isArray(icData.incidents)?icData.incidents:[];
          const rawInc=icList.find(item=>item.key===def.key&&item.status!=='resolved')||overviewIncidents(state.overview).find(item=>item.key===def.key&&item.status!=='resolved');
          if(rawInc){
            const activeInc=rawInc.stage?rawInc:Object.assign({},rawInc,{stage:rawInc.status==='resolved'?'closed':(rawInc.acknowledgedBy||rawInc.assignee?'processing':'pending')});
            const disposeBtn=add(drawerActions,'button','btn primary alert-evidence-action','进入事故处置');disposeBtn.type='button';
            disposeBtn.addEventListener('click',()=>openIncidentDrawer(activeInc));
          }
        }
        const liveTarget=alertDetailMonitoringTarget(def.key);
        if(liveTarget&&typeof setView==='function'&&(typeof alertEvidenceCanOpenEvent!=='function'||alertEvidenceCanOpenEvent())){
          const jumpBtn=add(drawerActions,'button','btn alert-evidence-action',liveTarget.label+' →');jumpBtn.type='button';
          jumpBtn.addEventListener('click',()=>{closeAlertDetail();setView(liveTarget.route)});
        }
        if(!drawerActions.children.length)drawerActions.remove();
        const settings=add(body,'details','alert-detail-disclosure');
        add(settings,'summary','','策略与通知');
        const infoRows=[['规则标识',def.key],['配置来源',state.config.defaultOnlyRuleKeys?.includes(def.key)?'worker 内置默认值，保存后写入配置':null],['最近评估',check?.checkedAt?when(check.checkedAt):'等待首次评估'],['连续失败',check?.failureStreak==null?'—':check.failureStreak+' 次'],['连续恢复',check?.successStreak==null?'—':check.successStreak+' 次'],['触发条件',conditionText(def,rule)],['严重条件',criticalText(def,rule)],['执行周期','每 60 秒 · 持续 '+rule.openAfter+' 次 · 恢复 '+rule.resolveAfter+' 次'],['通知渠道',channelLabel(resolvedChannel(rule))+(channelConfigured(rule)?'':'（未配置有效发送模板）')],['创建人',ruleAuthor(def,rule)],['创建时间',rule.createdAt?when(rule.createdAt):'—'],['最近修改',rule.updatedBy?rule.updatedBy+' · '+(rule.updatedAt?when(rule.updatedAt):''):'—']].filter(item=>item[1]);
        const infoGrid=add(settings,'div','alert-detail-grid');infoRows.forEach(item=>{const cell=add(infoGrid,'div','alert-detail-cell');add(cell,'span','',item[0]);add(cell,'strong','',item[1])});
        const actionRow=add(settings,'div','form-actions');
        const editBtn=add(actionRow,'button','btn','编辑策略');editBtn.type='button';editBtn.addEventListener('click',()=>{closeAlertDetail();openEditor(def.key)});
        const toggleBtn=add(actionRow,'button','btn '+(rule.enabled?'danger':'primary'),rule.enabled?'暂停':'启用');toggleBtn.type='button';toggleBtn.addEventListener('click',async()=>{if(await toggleRule(def.key,!rule.enabled,toggleBtn))closeAlertDetail()});
        const incidents=overviewIncidents(state.overview).filter(item=>item.alertKey===def.key).slice(0,8);
        const notifications=(state.overview&&Array.isArray(state.overview.notifications)?state.overview.notifications:[]).filter(item=>item.alertKey===def.key).slice(0,8);
        if(incidents.length||notifications.length){
          const records=add(body,'details','alert-detail-disclosure');
          add(records,'summary','','历史与投递记录');
          if(incidents.length)records.appendChild(buildTable('告警历史',['时间','动作','操作人','摘要'],incidents.map(item=>[when(item.occurredAt||item.firstSeenAt),incidentActionLabel(item.action),item.actor,item.summary]),'暂无告警历史'));
          if(notifications.length)records.appendChild(buildTable('通知投递',['时间','状态转换','渠道','结果'],notifications.map(item=>[when(item.occurredAt),item.transition,channelLabel(item.channel),item.delivered?'已投递':(item.error||'未投递')]),'暂无通知记录'));
        }
        if(!scopedEvidence&&typeof alertEvidenceCanOpenEvent==='function'&&alertEvidenceCanOpenEvent()){
          const traceBtn=add(body,'button','btn alert-evidence-action','打开链路列表');traceBtn.type='button';traceBtn.addEventListener('click',()=>{closeAlertDetail();setView('traces')});
        }
        // 开/关一律走 OpsUI 通道：打开时锁定滚动、圈定焦点，关闭时归还焦点。
        showAlertDetailDrawer(shell,closeBtn)}
      function closeAlertDetail(){if(typeof invalidateAlertEvidence==='function')invalidateAlertEvidence();const shell=document.getElementById('alertDetailDrawer');if(!shell)return;if(shell.opsui)shell.opsui.close();else shell.classList.remove('open')}
      function alertDetailMonitoringTarget(key){
        const prom={
          'disk-space':['max(100*(1 - node_filesystem_avail_bytes{fstype!~"tmpfs|overlay|squashfs",mountpoint="/"} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay|squashfs",mountpoint="/"}))','1440'],
          'node-memory-pressure':['max(100*(1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes))','60'],
          'node-cpu-load':['100 * node_load1 / scalar(count(node_cpu_seconds_total{mode="idle"}))','60'],
          'host-tcp-syn-flood':['sum(increase(node_netstat_TcpExt_ListenOverflows[5m])) + sum(increase(node_netstat_TcpExt_ListenDrops[5m]))','60'],
          'host-network-egress-spike':['sum(rate(node_network_transmit_bytes_total{device!~"lo|docker.*|veth.*|br-.*"}[5m])) / 1048576','60'],
          'otlp-collector-export-health':['100 * max(otelcol_exporter_queue_size / clamp_min(otelcol_exporter_queue_capacity, 1))','60'],
        }[key];
        if(prom)return {label:'查看指标趋势',route:'signals/promql?'+new URLSearchParams({query:prom[0],minutes:prom[1]}).toString()};
        if(key==='central-database')return {label:'查看指标趋势',route:'signals/metrics?'+new URLSearchParams({metric:'dobs.postgres.connections',minutes:'60'}).toString()};
        if(key==='metric-anomaly'||key==='otlp-metrics-freshness')return {label:'查看指标趋势',route:'signals/metrics'};
        if(key==='nginx-5xx-log')return {label:'查看 5xx 日志',route:'signals/logs?'+new URLSearchParams({service:'rdstudio-access',severity:'17',minutes:'60'}).toString()};
        if(['nginx-auth-abuse','nginx-cc-or-rate-limit','nginx-vuln-scan'].includes(key))return {label:'查看访问日志',route:'signals/logs?'+new URLSearchParams({service:'rdstudio-access',minutes:'60'}).toString()};
        if(['host-ssh-bruteforce','host-ssh-unexpected-login'].includes(key))return {label:'查看主机日志',route:'signals/logs?'+new URLSearchParams({minutes:'60'}).toString()};
        if(['api-5xx-spike','sso-infrastructure-failure','process-unhandled-error','service-crash-signature'].includes(key))return {label:'查看错误日志',route:'signals/logs?'+new URLSearchParams({severity:'17',minutes:'60'}).toString()};
        if(key==='gateway-request-quality'||key==='gateway-audit-freshness')return {label:'查看网关监控',route:'gateway'};
        if(key==='agent-model-target-degraded')return {label:'查看模型池',route:'gateway/model-pool'};
        if(['slo-error-budget-burn','public-health','external-health','external-dns','external-tls','external-entry-asset'].includes(key))return {label:'查看 SLO 趋势',route:'service-levels'};
        if(['otlp-trace-freshness','ai-run-degraded-rate','ai-auth-or-quota','tool-failure-repeat'].includes(key))return {label:'查看链路追踪',route:'traces/runs'};
        if(['llm-token-budget','llm-token-burst','north-star-retention-d1','north-star-first-success-rate'].includes(key))return {label:'查看运营指标',route:'operator-metrics'};
        if(['north-star-skill-hit-rate','north-star-ai-human-consistency'].includes(key))return {label:'查看 Skill 闭环',route:'skill-loop'};
        if(key==='evolution-worker-health')return {label:'查看进化状态',route:'evolution'};
        if(key==='postgres-error-log')return {label:'查看数据库',route:'database'};
        if(['synthetic-login','synthetic-ai-chat','synthetic-tool-call'].includes(key))return {label:'查看拨测状态',route:'platform/probing'};
        return null;
      }
      // 告警深链（#alert=<key>）的消费点：config 未就绪时保留待办，由 loadAll
      // 成功后再次调用；内置规则打开详情抽屉，自定义 PromQL 策略直达策略页并打开对应抽屉。
      function consumePendingAlertDetail(){const key=state.pendingAlertDetail;if(!key||!state.config)return;const evidenceAt=state.pendingAlertEvidenceAt;state.pendingAlertDetail=null;state.pendingAlertEvidenceAt=null;const def=Array.isArray(state.config.definitions)?state.config.definitions.find(item=>item.key===key):null;if(def&&state.config.rules&&state.config.rules[def.key]){setView('alerts',false);openAlertDetail(def,evidenceAt);return}const stratMatch=/^(?:t\\.[^.]+\\.)?strat-([^-]+)-/.exec(key);if(stratMatch&&stratMatch[1]){closeAlertDetail();state.pendingStrategyId=stratMatch[1];setView('alerts/strategies?strategy='+encodeURIComponent(stratMatch[1]),false);return}setView('alerts',false);closeAlertDetail();toast('告警 '+key+' 无对应策略详情，已定位到告警策略列表',false)}
      function consumePendingRemediate(){const key=state.pendingRemediate;if(!key||!state.overview)return;state.pendingRemediate=null;setView('overview',false);const details=$('overviewDiagnostics');if(details){details.open=true;state.overviewDisclosures=state.overviewDisclosures||{};state.overviewDisclosures.overviewDiagnostics=true}const node=$('remediationSection');if(node){node.scrollIntoView?.({behavior:'smooth',block:'start'});node.tabIndex=-1;node.focus?.({preventScroll:true})}toast('告警 '+key+' 已定位到自愈与证据化行动队列，请先完成 evidence proof、提案与审批')}
      let icScope='all',icState='active',icSeverity='';
      let icLoadRevision=0,icPageRevision=0,icLoadedOffset=0,icLoadedContext='';
      let icData=null,icSummary=null,icSummaryError='',icPageLoading=false,icPageError='';
      let icLinkedIncident='',icLinkedRevision=0;
      const icOpenWarningGroups=new Set();
      const icDays=30;
      const icStageNames={pending:'待认领',processing:'处理中',closed:'已关闭'};
      function icDuration(firstSeenAt,resolvedAt){if(!firstSeenAt)return '—';const end=resolvedAt?new Date(resolvedAt).getTime():Date.now();const mins=Math.max(0,Math.round((end-new Date(firstSeenAt).getTime())/60000));if(mins<60)return mins+' 分钟';if(mins<1440)return (mins/60).toFixed(1)+' 小时';return (mins/1440).toFixed(1)+' 天'}
      function incidentCenterContext(){const me=obsAuthState.me;return JSON.stringify([me&&me.user&&me.user.id,Boolean(me&&me.admin),opsSsoActiveTenant,obsActiveTenant(),opsAdminToken,opsTenantToken,Boolean(opsMemberMode),adminTenantQuery()])}
      function incidentOccurrencePath(key,opened,before=null){
        const query=new URLSearchParams({opened});
        if(before)query.set('before',before);
        return '/api/ops/observability/incidents/'+encodeURIComponent(key)+'/occurrences?'+query+adminTenantQuery();
      }
      function incidentShareUrl(incident){
        const url=new URL(location.pathname,location.origin);
        const search=new URLSearchParams({incident:incident.key,opened:incident.firstSeenAt});
        url.hash='alerts/center?'+search;
        return url.toString();
      }
      async function loadLinkedIncident(){
        if(state.view!=='alerts'||state.viewChild!=='center'||(!opsMemberMode&&!state.config))return;
        const hash=location.hash;
        const prefix='#alerts/center?';
        const query=hash.startsWith(prefix)?new URLSearchParams(hash.slice(prefix.length)):null;
        const key=query?.get('incident'),opened=query?.get('opened');
        if(!key||!opened){icLinkedIncident='';icLinkedRevision++;$('incidentList')?.parentNode?.querySelector?.('.ic-linked-notice')?.remove();return}
        const context=incidentCenterContext(),selection=JSON.stringify([hash,context]);
        if(selection===icLinkedIncident)return;
        icLinkedIncident=selection;
        const revision=++icLinkedRevision;
        const current=()=>revision===icLinkedRevision&&location.hash===hash&&context===incidentCenterContext()&&state.view==='alerts'&&state.viewChild==='center';
        const root=$('incidentList');
        root?.parentNode?.querySelector?.('.ic-linked-notice')?.remove();
        try{
          const detail=await request(incidentOccurrencePath(key,opened));
          if(current())openIncidentDrawer(detail.incident,detail);
        }catch(error){
          if(!current())return;
          const unavailable=[400,403,404].includes(error.status);
          if(root?.parentNode){
            const notice=make('div','notice error ic-linked-notice');notice.setAttribute('role','alert');
            add(notice,'span','',unavailable?'这次告警已不可读取，或当前账号无权查看。':'告警链接读取失败。');
            if(!unavailable){const retry=add(notice,'button','btn','重试');retry.type='button';retry.addEventListener('click',()=>{icLinkedIncident='';loadLinkedIncident()})}
            root.parentNode.insertBefore(notice,root);
          }else toast(unavailable?'告警记录不可读取':'告警链接读取失败',false);
        }
      }
      function incidentSummaryNumber(field){const value=icSummary&&icSummary[field];return value!==null&&value!==undefined&&Number.isFinite(Number(value))?Number(value):null}
      function syncIncidentCenterFilters(){
        const pending=incidentSummaryNumber('pending'),processing=incidentSummaryNumber('processing');
        const counts={pending,processing,active:pending==null||processing==null?null:pending+processing};
        const showCounts=icScope==='all'&&!icSeverity;
        document.querySelectorAll('#incidentTabs [data-ic-state]').forEach(button=>{
          button.setAttribute('aria-pressed',String(button.dataset.icState===icState));
          const count=button.querySelector('.ic-count');
          if(count){const value=counts[button.dataset.icState];count.hidden=!showCounts;count.textContent=value==null?'—':fmt(value)}
          if(!button.dataset.icBound){
            button.dataset.icBound='1';
            button.addEventListener('click',()=>{if(icState!==button.dataset.icState){icState=button.dataset.icState;loadIncidentCenter()}});
          }
        });
        [['incidentScope',icScope,value=>{icScope=value}],['incidentSeverity',icSeverity,value=>{icSeverity=value}]].forEach(([id,value,apply])=>{
          const select=$(id);if(!select)return;
          select.value=value;
          if(!select.dataset.icBound){select.dataset.icBound='1';select.addEventListener('change',()=>{apply(select.value);loadIncidentCenter()})}
        });
      }
      function incidentListPath(offset=0){
        const params=new URLSearchParams({scope:icScope,state:icState==='closed'?'closed':'active',days:String(icDays),limit:'100'});
        if(icState==='pending'||icState==='processing')params.set('stage',icState);
        if(icSeverity)params.set('severity',icSeverity);
        if(offset)params.set('offset',String(offset));
        return '/api/ops/observability/incidents?'+params+adminTenantQuery();
      }
      function incidentCenterListState(root,title,message,error=false){
        root.replaceChildren();
        const note=add(root,'div','load-state'+(error?' error':''));
        note.setAttribute('role',error?'alert':'status');
        add(note,'strong','',title);
        if(message)add(note,'span','',message);
        if(error){const retry=add(note,'button','btn','重试队列');retry.type='button';retry.addEventListener('click',loadIncidentCenter)}
      }
      async function loadIncidentCenter(){
        if(state.viewChild!=='center'||(!opsMemberMode&&!state.config))return;
        const root=$('incidentList');if(!root)return;
        const revision=++icLoadRevision,context=incidentCenterContext();
        const current=()=>revision===icLoadRevision&&context===incidentCenterContext()&&state.viewChild==='center';
        if(icLoadedContext!==context){icSummary=null;icSummaryError='';state.incidentAnalyticsExpanded=false;icOpenWarningGroups.clear()}
        const linked=loadLinkedIncident();
        icLoadedContext=context;
        icData=null;icLoadedOffset=0;icPageRevision++;icPageLoading=false;icPageError='';
        syncIncidentCenterFilters();
        root.setAttribute('aria-busy','true');
        incidentCenterListState(root,'正在读取告警队列…');
        renderIncidentCenterSummary();
        await Promise.all([
          request(incidentListPath()).then(list=>{
            if(!current())return;
            icData=list;icLoadedOffset=list.incidents.length;renderIncidentCenter();
          }).catch(error=>{
            if(current())incidentCenterListState(root,'告警队列加载失败',friendlyError(error.message),true);
          }).finally(()=>{if(current())root.setAttribute('aria-busy','false')}),
          request('/api/ops/observability/incidents/summary?days=7'+adminTenantQuery()).then(result=>{
            if(!current())return;
            icSummary=result.summary;icSummaryError='';
          }).catch(error=>{
            if(!current())return;
            icSummary=null;icSummaryError=friendlyError(error.message);
          }).finally(()=>{if(current()){syncIncidentCenterFilters();renderIncidentCenterSummary()}}),
          linked,
        ]);
      }
      function renderIncidentAnalytics(){
        const details=make('details','detail-sections ic-analysis');details.id='incidentAnalytics';details.open=Boolean(state.incidentAnalyticsExpanded);details.addEventListener('toggle',()=>{state.incidentAnalyticsExpanded=details.open});
        const summary=make('summary','detail-summary');add(summary,'strong','','响应效率与告警趋势');add(summary,'span','', '近 '+(icSummary.windowDays||7)+' 天 · MTTA / MTTR 与级别分布');details.appendChild(summary);
        const metrics=make('div','ic-secondary-metrics');[['平均认领 MTTA','mttaMinutes',' min'],['平均恢复 MTTR','mttrMinutes',' min'],['今日新增','todayNew',''],['已关闭总计','closed','']].forEach(item=>{const card=make('div','ic-secondary-metric');add(card,'span','summary-label',item[0]);const value=incidentSummaryNumber(item[1]);add(card,'strong','summary-value',value==null?'—':fmt(value)+item[2]);metrics.appendChild(card)});details.appendChild(metrics);
        const viz=make('div','ic-viz');const ns='http://www.w3.org/2000/svg';
        const donut=(label,segs)=>{const wrap=make('div','ic-donut');const total=segs.reduce((sum,item)=>sum+item[1],0);const svg=document.createElementNS(ns,'svg');svg.setAttribute('width','110');svg.setAttribute('height','110');svg.setAttribute('viewBox','0 0 120 120');svg.setAttribute('role','img');svg.setAttribute('aria-label',label+' · '+segs.map(item=>item[0]+' '+item[1]).join(' · '));const r=44,circ=2*Math.PI*r;let offset=0;
          if(!total){const circle=document.createElementNS(ns,'circle');[['cx','60'],['cy','60'],['r','44'],['fill','none'],['stroke','var(--line)'],['stroke-width','14']].forEach(item=>circle.setAttribute(item[0],item[1]));svg.appendChild(circle)}
          segs.forEach(item=>{const length=total?item[1]/total*circ:0;if(length<=0)return;const circle=document.createElementNS(ns,'circle');[['cx','60'],['cy','60'],['r','44'],['fill','none'],['stroke',item[2]],['stroke-width','14'],['stroke-dasharray',length+' '+(circ-length)],['stroke-dashoffset',String(-offset)],['transform','rotate(-90 60 60)']].forEach(attr=>circle.setAttribute(attr[0],attr[1]));offset+=length;svg.appendChild(circle)});
          [['57',fmt(total),'20'],['74',label,'10']].forEach(item=>{const text=document.createElementNS(ns,'text');[['x','60'],['y',item[0]],['text-anchor','middle'],['font-size',item[2]],['fill','var(--text)']].forEach(attr=>text.setAttribute(attr[0],attr[1]));text.textContent=item[1];svg.appendChild(text)});wrap.appendChild(svg);const legends=make('div','ic-legends');segs.forEach(item=>{const legend=make('span','ic-legend');const dot=make('i');dot.style.background=item[2];legend.appendChild(dot);add(legend,'span','',item[0]+' '+fmt(item[1]));legends.appendChild(legend)});wrap.appendChild(legends);return wrap;
        };
        viz.appendChild(donut('按级别',[['严重',incidentSummaryNumber('criticalActive')||0,'var(--red)'],['告警',incidentSummaryNumber('warningActive')||0,'var(--orange)']]));viz.appendChild(donut('按状态',[['待认领',incidentSummaryNumber('pending')||0,'var(--red)'],['处理中',incidentSummaryNumber('processing')||0,'var(--orange)'],['已关闭',incidentSummaryNumber('closed')||0,'var(--c27)']]));
        const trend=make('div','ic-trend');add(trend,'strong','', '近 '+(icSummary.windowDays||7)+' 天告警趋势');const bars=make('div','ic-bars');const daily=Array.isArray(icSummary.daily)?icSummary.daily:[];const maximum=Math.max(1,...daily.map(item=>Number(item.count)||0));daily.forEach(item=>{const bar=make('div','ic-bar');bar.title=item.day+': '+fmt(item.count);const fill=make('i');fill.style.height=Math.max(3,Math.round((Number(item.count)||0)/maximum*52))+'px';bar.appendChild(fill);add(bar,'em','',item.day);bars.appendChild(bar)});if(!daily.length)add(bars,'span','ic-hint','暂无趋势数据');trend.appendChild(bars);viz.appendChild(trend);details.appendChild(viz);return details;
      }
      function renderIncidentNoisePreview(){
        const details=make('details','detail-sections ic-noise-preview');
        const summary=add(details,'summary','detail-summary');
        add(summary,'strong','','提醒合并预览');
        add(summary,'span','','近 7 天投递回执');
        const tools=add(details,'div','ic-action-fields');
        const field=add(tools,'label','','重复提醒窗口');
        const select=add(field,'select');select.setAttribute('aria-label','重复提醒窗口');
        [5,15,30].forEach(value=>{const option=add(select,'option','',value+' 分钟');option.value=String(value)});
        select.value='15';
        const results=add(details,'div','ic-previews');
        let revision=0,loaded=false;
        async function load(){
          const context=incidentCenterContext(),requestId=++revision;
          loaded=false;results.replaceChildren();
          const notice=add(results,'div','load-state','正在读取历史投递…');notice.setAttribute('role','status');
          const current=()=>details.isConnected&&context===incidentCenterContext()&&requestId===revision;
          try{
            const {preview}=await request('/api/ops/observability/incidents/noise-preview?bucketMinutes='+select.value+adminTenantQuery());
            if(!current())return;
            loaded=true;results.replaceChildren();
            add(results,'p','ic-hint','按规则、渠道和严重度合并同一窗口内的重复提醒，保留开启、升级和恢复。此处为历史估算。');
            if(!preview.delivered){add(results,'div','load-state','过去 7 天没有符合条件的成功投递');return}
            add(results,'strong','',fmt(preview.delivered)+' 条实际投递 · '+fmt(preview.projected)+' 条合并后估算');
            const rows=preview.rules.map(row=>[(state.config?.definitions||[]).find(def=>def.key===row.key)?.title||row.key,fmt(row.delivered),fmt(row.reminders),fmt(row.projected)]);
            results.appendChild(buildTable('按规则查看 · 最多 20 条',['规则','实际投递','重复提醒','估算投递'],rows,'暂无规则记录'));
          }catch(error){
            if(!current())return;
            results.replaceChildren();
            const message=add(results,'div','notice error','历史投递暂时不可用');message.setAttribute('role','alert');
            const retry=add(message,'button','btn','重试');retry.type='button';retry.addEventListener('click',load);
          }
        }
        details.addEventListener('toggle',()=>{if(details.open&&!loaded)load()});
        select.addEventListener('change',load);
        return details;
      }
      function renderIncidentCenterSummary(){
        const root=$('incidentSummary');if(!root)return;
        const focusInside=root.querySelector('summary')===document.activeElement;
        root.replaceChildren();
        if(icSummary&&['pending','processing','closed','criticalActive','warningActive'].every(field=>incidentSummaryNumber(field)!=null)){
          const analytics=renderIncidentAnalytics();
          root.appendChild(analytics);
          if(!opsTenantMode)root.appendChild(renderIncidentNoisePreview());
          if(focusInside)analytics.querySelector('summary')?.focus({preventScroll:true});
          return;
        }
        if(icSummary||icSummaryError){
          const note=add(root,'div','notice'+(icSummaryError?' error':''));
          note.setAttribute('role',icSummaryError?'alert':'status');
          add(note,'strong','',icSummaryError?'处置概览加载失败':'处置概览尚未确认');
          if(icSummaryError)add(note,'div','',icSummaryError);
          const retry=add(note,'button','btn','重试统计');retry.type='button';retry.addEventListener('click',loadIncidentCenter);
        }
      }
      async function loadMoreIncidentCenter(button){
        if(icPageLoading||!icData)return;
        if(icLoadedContext!==incidentCenterContext())return loadIncidentCenter();
        const pageRevision=++icPageRevision,context=icLoadedContext,offset=icLoadedOffset;
        const current=()=>pageRevision===icPageRevision&&context===incidentCenterContext()&&state.viewChild==='center';
        const hadFocus=document.activeElement===button;
        icPageLoading=true;icPageError='';button.setAttribute('aria-disabled','true');button.textContent='加载中…';
        let firstNewKey;
        try{
          const result=await request(incidentListPath(offset));if(!current())return;
          const merged=new Map(icData.incidents.map(item=>[item.key,item]));
          firstNewKey=result.incidents.find(item=>!merged.has(item.key))?.key;
          result.incidents.forEach(item=>merged.set(item.key,item));
          icData={incidents:Array.from(merged.values()),total:result.total};icLoadedOffset=offset+result.incidents.length;
        }catch(error){if(current())icPageError='更多告警加载失败 · '+friendlyError(error.message)}
        finally{
          if(current()){
            icPageLoading=false;renderIncidentCenter();
            if(hadFocus&&document.activeElement===document.body){
              const list=$('incidentList');
              const newRow=firstNewKey&&Array.from(list.querySelectorAll('.ic-row-open')).find(item=>item.dataset.incidentKey===firstNewKey);
              (newRow||list.querySelector('.ic-load-more'))?.focus({preventScroll:true});
            }
          }
        }
      }
      function renderIncidentCenter(){
        if(state.viewChild!=='center'||!icData)return;
        const root=$('incidentList');if(!root)return;
        const incidents=icData.incidents.slice().sort((a,b)=>Number(b.severity==='critical')-Number(a.severity==='critical')||String(b.firstSeenAt||'').localeCompare(String(a.firstSeenAt||'')));
        root.replaceChildren();
        if(!incidents.length)incidentCenterListState(root,icState==='closed'?'近 '+icDays+' 天没有符合筛选的已关闭告警':'没有符合筛选的'+(icStageNames[icState]||'进行中')+'告警');
        else{
          const list=add(root,'ul','ic-queue-list');
          const groupedWarnings=new Map();
          const groupKey=incident=>JSON.stringify([/^t\\.([^.]+)\\./.exec(incident.key)?.[1]||'',incident.objectId]);
          if(icState!=='closed')incidents.forEach(incident=>{
            if(incident.severity!=='warning'||!incident.objectId)return;
            const key=groupKey(incident),group=groupedWarnings.get(key)||[];
            group.push(incident);groupedWarnings.set(key,group);
          });
          function renderRow(parent,incident){
            const row=add(parent,'li','ic-queue-row');
            const main=add(row,'div','ic-row-main');
            const heading=add(main,'div','ic-row-title');
            const open=add(heading,'button','ic-row-open',incident.title||incident.key);
            open.type='button';open.dataset.incidentKey=incident.key;open.addEventListener('click',()=>openIncidentDrawer(incident));
            add(heading,'span','incident-chip severity-'+incident.severity,incident.severity==='critical'?'严重':'警告');
            add(heading,'span','ic-stage '+incident.stage,incident.status==='silenced'?'已静默':icStageNames[incident.stage]||incident.status);
            if(incident.objectId)add(main,'span','ic-row-object',incident.objectId);
            add(row,'div','ic-row-person',incident.assignee||incident.acknowledgedBy||'未认领');
            const timing=add(row,'div','ic-row-time');
            const occurred=add(timing,incident.firstSeenAt?'time':'span','',incident.firstSeenAt?when(incident.firstSeenAt):'触发时间未知');
            if(incident.firstSeenAt)occurred.setAttribute('datetime',incident.firstSeenAt);
            if(incident.firstSeenAt)add(timing,'small','',icDuration(incident.firstSeenAt,incident.resolvedAt));
          }
          const renderedGroups=new Set();
          incidents.forEach(incident=>{
            const key=groupKey(incident);
            const group=incident.severity==='warning'&&groupedWarnings.get(key);
            if(!group||group.length<2){renderRow(list,incident);return}
            if(renderedGroups.has(key))return;
            renderedGroups.add(key);
            const item=add(list,'li','ic-warning-group');
            const details=add(item,'details','detail-sections');
            details.open=icOpenWarningGroups.has(key);
            details.addEventListener('toggle',()=>{if(!details.isConnected)return;if(details.open)icOpenWarningGroups.add(key);else icOpenWarningGroups.delete(key)});
            const summary=add(details,'summary','detail-summary');
            add(summary,'strong','',incident.objectId);add(summary,'span','',group.length+' 条警告');
            const nested=add(details,'ul','ic-queue-list');
            group.forEach(warning=>renderRow(nested,warning));
          });
        }
        const footer=add(root,'div','ic-list-footer');
        add(footer,'div','ic-hint',(incidents.length<icData.total?'已显示 '+incidents.length+' / '+icData.total:incidents.length)+' 条'+(icState==='closed'?' · 近 '+icDays+' 天':''));
        if(icData.total>icLoadedOffset){
          const more=add(footer,'button','btn ic-load-more','加载更多告警');more.type='button';
          more.addEventListener('click',()=>loadMoreIncidentCenter(more));
        }
        if(icPageError)add(footer,'div','notice error',icPageError).setAttribute('role','alert');
      }
      function openIncidentDrawer(incident,occurrence=null){
        const shell=ensureAlertDetailDrawer(),drawer=shell.firstElementChild,context=incidentCenterContext();
        drawer.replaceChildren();
        const head=add(drawer,'div','drawer-head');
        add(head,'h2','',incident.title||incident.key);
        const dismiss=add(head,'button','icon-btn','✕');dismiss.type='button';dismiss.setAttribute('aria-label','关闭告警处置');
        dismiss.addEventListener('click',closeAlertDetail);
        const body=add(drawer,'div','drawer-body');
        const status=add(body,'div','alert-detail-status');
        add(status,'span','state-dot '+(incident.severity==='critical'?'critical':'warning'));
        add(status,'strong','',incident.status==='silenced'?'已静默':icStageNames[incident.stage]||incident.status);
        if(incident.summary)add(body,'div','check-summary',incident.summary);
        const historical=occurrence?.current===false;
        if(historical)add(body,'p','notice','历史告警已归档，可查看这次告警的处置记录。');
        const actions=add(body,'div','ic-action-fields');
        if(incident.firstSeenAt){
          const share=add(actions,'button','btn','复制本次告警链接');share.type='button';
          share.addEventListener('click',async()=>{
            try{await navigator.clipboard.writeText(incidentShareUrl(incident));toast('已复制本次告警链接')}
            catch{const link=add(actions,'a','btn','打开可分享链接');link.href=incidentShareUrl(incident);link.focus?.()}
          });
        }
        const definition=state.config?.definitions?.find(item=>item.key===incident.key);
        if(definition&&(!historical||definition.key==='gateway-request-quality')&&state.config.rules?.[definition.key]){
          const evidence=add(actions,'button','btn','查看告警证据');evidence.type='button';
          evidence.addEventListener('click',()=>{
            if(context!==incidentCenterContext())return;
            openAlertDetail(definition,null,{
              incidentStartedAt:incident.stage!=='closed'&&incident.key!=='llm-token-budget'?incident.firstSeenAt:null,
              gatewayOpenedAt:incident.key==='gateway-request-quality'?incident.firstSeenAt:undefined,
              returnToIncident:()=>{if(context===incidentCenterContext())openIncidentDrawer(incident,occurrence)},
            });
          });
        }
        let busy=false;
        const current=()=>context===incidentCenterContext()&&state.viewChild==='center'&&body.isConnected&&shell.classList.contains('open');
        const message=make('div','ic-action-message');message.setAttribute('role','status');
        async function submit(button,payload,input){
          if(busy||!current())return;
          button.parentNode.appendChild(message);
          message.classList.remove('error');
          busy=true;button.setAttribute('aria-disabled','true');message.textContent='';
          const textAtSubmission=input?.value;
          try{
            await request('/api/ops/observability/incidents/'+encodeURIComponent(incident.key)+'/actions'+adminTenantQuery().replace(/^&/,'?'),{
              method:'POST',body:JSON.stringify({...payload,openedAt:incident.firstSeenAt}),
            });
            if(payload.action==='note'){
              if(current()){
                if(input.value===textAtSubmission)input.value='';
                message.textContent='备注已保存';
                if(records?.open)loadTimeline();
              }
            }else{
              if(current()){closeAlertDetail();toast('处置已更新')}
              if(context===incidentCenterContext()&&state.viewChild==='center')await loadIncidentCenter();
            }
          }catch(error){
            if(current()){
              const titles={note:'备注保存失败',close:'结案失败',acknowledge:'认领失败',silence:'静默失败',reopen:'重新打开失败',assign:'指派失败'};
              const reason=error.status===409?'告警已更新，请返回队列重新打开':error.message==='incident_assignee_unavailable'?'该成员不在当前团队名单中':friendlyError(error.message);
              message.classList.add('error');
              message.textContent=titles[payload.action]+' · '+(reason==='操作失败，请稍后重试'?'请稍后重试':reason);
            }
          }finally{busy=false;button.removeAttribute('aria-disabled')}
        }
        const canWrite=!historical&&!opsTenantMode&&!opsTenantToken&&Boolean(incident.firstSeenAt);
        if(canWrite&&incident.stage==='pending'){
          const claim=add(actions,'button','btn primary','认领');claim.type='button';
          claim.addEventListener('click',()=>submit(claim,{action:'acknowledge'}));
        }
        if(canWrite&&incident.stage==='closed'){
          const reopen=add(actions,'button','btn','重新打开');reopen.type='button';
          reopen.addEventListener('click',()=>submit(reopen,{action:'reopen'}));
        }
        const facts=add(body,'div','alert-detail-grid');
        [['规则标识',incident.key],['告警对象',incident.objectId],['负责人',incident.assignee||incident.acknowledgedBy||'未认领'],['触发时间',incident.firstSeenAt&&when(incident.firstSeenAt)],['最近发生',incident.lastSeenAt&&when(incident.lastSeenAt)],['持续时长',icDuration(incident.firstSeenAt,incident.resolvedAt)],['发生次数',incident.occurrences==null?null:incident.occurrences+' 次'],['静默至',incident.silenceUntil&&when(incident.silenceUntil)]].forEach(([label,value])=>{
          if(!value)return;
          const cell=add(facts,'div','alert-detail-cell');add(cell,'span','',label);add(cell,'strong','',value);
        });
        if(incident.resolutionNote)add(body,'p','check-summary',incident.resolutionNote);
        if(canWrite&&incident.stage!=='closed'){
          const id=obsAuthState.me?.user?.id,tenant=obsActiveTenant();
          if(id){
            const assign=add(body,'details','alert-detail-disclosure');add(assign,'summary','','指派负责人');
            const self=add(assign,'button','btn','指派给我');self.type='button';
            self.addEventListener('click',()=>submit(self,{action:'assign',assigneeId:id}));
            if(tenant){
              const memberTools=add(assign,'div','ic-action-fields');
              const memberLabel=add(memberTools,'label','','团队成员');
              const members=add(memberLabel,'select');members.setAttribute('aria-label','团队成员');members.disabled=true;
              const transfer=add(memberTools,'button','btn','确认指派');transfer.type='button';transfer.disabled=true;
              transfer.addEventListener('click',()=>{if(members.value)submit(transfer,{action:'assign',assigneeId:members.value})});
              members.addEventListener('change',()=>{transfer.disabled=!members.value});
              let rosterState='idle';
              assign.addEventListener('toggle',async()=>{
                if(!assign.open||rosterState!=='idle')return;
                rosterState='loading';
                members.replaceChildren(new Option('正在读取成员…',''));
                try{
                  const data=await request('/api/ops/observability/tenants/'+encodeURIComponent(tenant)+'/members');
                  if(!current())return;
                  rosterState='loaded';
                  members.replaceChildren(new Option('选择团队成员',''));
                  data.members.forEach(member=>members.appendChild(new Option(member.displayName||member.ssoUserId,member.ssoUserId)));
                  members.disabled=data.members.length===0;
                  if(members.disabled)members.replaceChildren(new Option('暂无可指派成员',''));
                }catch(error){
                  if(current()){rosterState='idle';members.replaceChildren(new Option('成员读取失败，收起后重试',''))}
                }
              });
            }
          }
          const silence=add(body,'details','alert-detail-disclosure');add(silence,'summary','','静默告警');
          const silenceActions=add(silence,'div','ic-action-fields');
          [['30 分钟',30],['2 小时',120],['6 小时',360]].forEach(([label,minutes])=>{
            const button=add(silenceActions,'button','btn',label);button.type='button';
            button.addEventListener('click',()=>submit(button,{action:'silence',minutes,reason:'人工静默观察'}));
          });
          const resolution=add(body,'details','alert-detail-disclosure');add(resolution,'summary','','结案');
          const label=add(resolution,'label','','解决方案');
          const input=add(label,'textarea','ic-resolution');input.id='incidentResolution';input.maxLength=500;
          const close=add(resolution,'button','btn','确认结案');close.type='button';
          close.addEventListener('click',()=>{
            const reason=input.value.trim();
            if(reason.length<2){toast('请填写解决方案，至少 2 个字符',false);input.focus();return}
            submit(close,{action:'close',reason},input);
          });
        }
        if(canWrite){
          const notes=add(body,'details','alert-detail-disclosure');add(notes,'summary','','添加备注');
          const row=add(notes,'div','ic-action-fields');
          const input=add(row,'input');input.type='text';input.maxLength=500;input.setAttribute('aria-label','处置备注');
          const save=add(row,'button','btn','保存备注');save.type='button';
          save.addEventListener('click',()=>{
            const reason=input.value.trim();
            if(reason.length<2){toast('备注至少 2 个字符',false);input.focus();return}
            submit(save,{action:'note',reason},input);
          });
        }
        const records=incident.firstSeenAt?add(body,'details','alert-detail-disclosure'):null;
        let timeline=occurrence?.timeline||[],nextBefore=occurrence?.nextBefore||null,timelineLoaded=Boolean(occurrence),timelineRevision=0;
        const timelineRoot=records?make('div','ic-timeline'):null;
        function renderTimeline(){
          timelineRoot.replaceChildren();
          timelineRoot.appendChild(buildTable('处置时间线',['时间','动作','操作人','摘要'],timeline.map(item=>[when(item.occurredAt),incidentActionLabel(item.action),item.actor,item.summary]),'本次告警暂无处置记录'));
          if(nextBefore){const next=add(timelineRoot,'button','btn','加载更早记录');next.type='button';next.addEventListener('click',()=>loadTimeline(nextBefore))}
        }
        async function loadTimeline(before=null){
          if(!timelineRoot||!current())return;
          const revision=++timelineRevision;
          if(timelineLoaded)renderTimeline();else timelineRoot.replaceChildren();
          timelineRoot.querySelectorAll('button').forEach(button=>{button.disabled=true});
          const notice=add(timelineRoot,'div','load-state','正在读取处置记录…');notice.setAttribute('role','status');
          try{
            const result=await request(incidentOccurrencePath(incident.key,incident.firstSeenAt,before));
            if(revision!==timelineRevision||!current())return;
            timeline=before?timeline.concat(result.timeline):result.timeline;nextBefore=result.nextBefore;timelineLoaded=true;renderTimeline();
          }catch(error){
            if(revision!==timelineRevision||!current())return;
            notice.setAttribute('role','alert');
            notice.textContent=error.status===404?'本次告警记录不可用。':'处置记录读取失败。';
            if(error.status!==404){const retry=add(notice,'button','btn','重试');retry.type='button';retry.addEventListener('click',()=>loadTimeline(before))}
          }
        }
        if(records){
          add(records,'summary','','处置时间线');records.appendChild(timelineRoot);
          if(timelineLoaded)renderTimeline();
          records.addEventListener('toggle',()=>{if(records.open&&!timelineLoaded)loadTimeline()});
        }
        showAlertDetailDrawer(shell,dismiss);
      }
${OPS_OBSERVABILITY_RULES_WORKSPACE_SCRIPT}
`;
