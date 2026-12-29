// Keep inputs, status regions and action handlers mounted across density and route changes.
export const SIMPLIFY_SCRIPT = `
      function installPageHierarchy(){
        const main=$('mainContent');
        if(!main)return;
        // One reading path per page. The original controls stay mounted, with
        // their handlers, disclosure state, typed drafts and permission checks.
        const desktopWindow=matchMedia('(min-width:961px)');
        const options=make('button','desk-more');
        options.type='button';options.id='deskMore';
        const head=main.querySelector('.page-head-copy');
        if(!head)return;
        head.append(options);
        const settings=make('div','desk-menu');
        settings.id='deskMenu';settings.setAttribute('popover','auto');
        settings.setAttribute('aria-label','视图设置与使用指南');
        const trigger=make('button','desk-trigger');
        trigger.id='deskView';trigger.type='button';
        trigger.setAttribute('aria-controls',settings.id);
        trigger.popoverTargetElement=settings;
        trigger.title='切换视图、更多选项与本页指南';
        trigger.setAttribute('aria-label','视图选项与本页指南');
        head.append(trigger,settings);
        const positions=new Map();
        function placeSettings(enabled,pro,limit){
          const canGroup=enabled&&typeof settings.showPopover==='function';
          trigger.hidden=!canGroup;
          const label=pro?'专业视图':'标准视图';
          if(trigger.textContent!==label)trigger.textContent=label;
          for(const node of [$('obsProView'),options,$('workbenchGuideIntro')]){
            if(!node)continue;
            if(canGroup&&!(node===options&&limit)){
              if(!positions.has(node)){
                const slot=document.createComment('desktop view');
                positions.set(node,slot);node.before(slot);settings.append(node);
              }
            }else if(positions.has(node)){
              positions.get(node).replaceWith(node);positions.delete(node);
            }
          }
          if(!canGroup&&typeof settings.hidePopover==='function'&&settings.matches(':popover-open'))settings.hidePopover();
        }
        settings.addEventListener('beforetoggle',e=>{
          if(e.newState!=='open')return;
          const r=trigger.getBoundingClientRect();
          settings.style.left=Math.max(8,Math.min(innerWidth-236,r.right-220))+'px';
          settings.style.top=Math.max(8,Math.min(r.bottom+6,innerHeight-220))+'px';
        });
        settings.addEventListener('toggle',()=>trigger.setAttribute('aria-expanded',String(settings.matches(':popover-open'))));
        settings.addEventListener('click',e=>{
          if(typeof e.target?.closest==='function'&&e.target.closest('button')&&settings.matches(':popover-open'))settings.hidePopover();
        });
        window.addEventListener('hashchange',()=>{if(typeof settings.hidePopover==='function'&&settings.matches(':popover-open'))settings.hidePopover()});
        // Keep the original grid, row listeners, exports and drawer intact.
        // One column preset applies to filtered, paged and refreshed rows alike.
        // A database reload and a workspace refresh have separate request scopes.
        // Move the original workspace control, retaining all role-specific handlers.
        const globalRefresh=$('refresh');
        const workspaceSlot=document.createComment('workspace refresh');
        function syncRefreshLabel(){
          if(globalRefresh?.parentElement===settings&&!globalRefresh.disabled&&globalRefresh.textContent!=='刷新工作区'){
            globalRefresh.textContent='刷新工作区';
          }
        }
        if(globalRefresh)new MutationObserver(syncRefreshLabel).observe(globalRefresh,{childList:true,attributes:true,attributeFilter:['disabled']});
        function placeRefresh(scoped){
          if(!globalRefresh)return;
          if(scoped&&typeof settings.showPopover==='function'){
            if(globalRefresh.parentElement!==settings){
              globalRefresh.before(workspaceSlot);
              settings.append(globalRefresh);
            }
            syncRefreshLabel();
          }else if(workspaceSlot.parentNode){
            // The shell can already have restored the control on a breakpoint change.
            if(globalRefresh.parentElement===settings)workspaceSlot.replaceWith(globalRefresh);
            else workspaceSlot.remove();
            if(!globalRefresh.disabled)globalRefresh.textContent='刷新数据';
          }
        }
        let tableMode='overview';
        function placeDatabaseActions(){
          const root=$('databaseContent');
          if(!root)return;
          const wide=desktopWindow.matches&&document.body.classList.contains('atlas');
          const refresh=root.querySelector('.database-refresh');
          const destination=root.querySelector(wide?'.database-health':'.database-toolbar');
          if(refresh&&destination&&refresh.parentElement!==destination){
            destination.append(refresh);
            refresh.textContent=wide?'刷新数据库':'刷新';
          }
          const download=root.querySelector('.database-export-button');
          const tools=wide?(root.querySelector('.desk-table-fields')||root.querySelector('.database-table-tools')):root.querySelector('.database-table-panel .database-panel-actions');
          if(download&&tools&&download.parentElement!==tools)tools.append(download);
        }
        // Keep the same controls and listeners, including export permissions.
        // Restore the original inline form outside the desktop layout.
        let tableOptionsOpen=false;
        function groupTableTools(){
          const tools=$('databaseContent')?.querySelector('.database-table-tools');
          if(!tools)return;
          const columns=tools.querySelector('.desk-columns');
          const permission=tools.querySelector('.database-table-filter:not(.desk-columns)');
          if(!columns||!permission)return;
          const existing=tools.querySelector('.desk-table-options');
          const wide=desktopWindow.matches&&document.body.classList.contains('atlas');
          if(!wide){
            if(existing)existing.replaceWith(...existing.querySelector('.desk-table-fields').children);
            return;
          }
          if(existing)return;
          const group=make('details','desk-table-options');
          const title=add(group,'summary');
          const fields=add(group,'div','desk-table-fields');
          const focused=document.activeElement;
          permission.before(group);
          fields.append(permission,columns);
          const download=tools.querySelector('.database-export-button');
          if(download)fields.append(download);
          const describe=()=>{
            const active=Array.from(fields.querySelectorAll('select')).filter(el=>el.selectedIndex>0).map(el=>el.selectedOptions[0].textContent);
            const text=[download?'权限、列与导出':'权限与显示列',...active].join(' · ');
            if(title.textContent!==text)title.textContent=text;
          };
          group.open=tableOptionsOpen;
          group.addEventListener('toggle',()=>{if(group.isConnected)tableOptionsOpen=group.open});
          group.addEventListener('change',describe);
          describe();
          if(fields.contains(focused)){group.open=true;focused.focus({preventScroll:true})}
        }
        desktopWindow.addEventListener('change',()=>{placeDatabaseActions();groupTableTools()});
        // Keep the original term searchable. Plain Chinese is the visible label
        // in standard view and the popover keeps both names for handoffs.
        const definitions=new Map([
          ['Run 样本',['已加载任务','Run 指任务的一次执行。只统计当前加载的记录，筛选和翻页都会改变范围。']],
          ['完整链路',['步骤记录完整','链路记录一次执行经过的步骤。记录完整的任务也可能失败，判断是否完成要看任务结果。']],
          ['P95 总耗时',['总耗时（95%）','P95 是把耗时从短到长排列后，约 95% 的任务不超过的时间。少量更慢的任务要单独查看。']],
          ['P95 首字',['首字等待（95%）','从请求开始到出现第一段文字。统计有首字耗时记录的任务，约 95% 不超过此值，未记录首字的任务不参与。']],
          ['发生重试',['自动重试过','一次任务可能自动再试多次，这里按任务计数。查看第一轮的错误，才能知道为什么重试。']],
          ['退出码',['命令结束时的结果','设备命令结束时返回的数字。通常 0 表示成功，其他值要结合命令说明和错误输出判断。没有退出码时，先确认命令是否结束。']],
          ['回执',['收到记录的确认','桌面上报回执只说明服务端收到了任务。命令回执要与同一次调用配对，再看返回内容。缺回执时先核对上报时间，避免重复执行。']],
          ['UTC',['统一时间标准','不同地区用同一套时钟核对日志。上方本机时间按当前浏览器的时区换算，跨地区交接请使用 UTC。']],
          ['原始链路',['每一步的执行记录','链路记录一次任务经过的步骤和耗时。旧版本可能只上报了结果。缺少链路时，优先核对同一任务的日志。']],
          ['执行片段',['单个步骤的记录','一个执行片段（Span）记录一次请求或操作。片段报错后可能重试成功，先核对整项任务的结果。']],
          ['调用编号',['单次操作的编号','一次任务可以发出多条命令。按同一调用编号匹配发出和返回的记录，不能只看时间先后。']],
          ['自动重试',['失败后自动再试','这是同一任务内的再次尝试。查看每轮的第一条报错，最后的提示可能只记录了中止。']],
          ['入库',['记录保存到服务端','离线补传会使保存时间晚于任务发生时间。查桌面日志时用任务开始和结束时间。']],
          ['Idle 事务',['未结束的空闲事务','事务已经开始，连接却在等下一条指令。持续时间过长可能占着锁，先核对连接来源和事务开始时间。']],
          ['事务回滚率',['事务回滚比例','回滚表示本次更改被撤销。这里看回滚在提交和回滚总数中的占比，主动撤销也会计入。']],
          ['缓存命中率',['缓存命中率','命中率是直接从数据库缓存读到数据的比例。大数字显示近期值，采样不足时显示累计值。低于 95% 的提示会标明时间范围。近期正常而累计偏低时，先查看慢查询，再核对是否刚做过全量备份。近期按实际采样时长计算，最多 15 分钟。累计值从上次统计重置算起。未命中也可能由操作系统缓存提供，排查时需对照慢查询和磁盘读取。']],
          ['死行 / 比例',['待清理行占比','这里显示旧行版本的估算数量和占比。更新或删除会留下旧版本，先核对自动清理时间和变化趋势。']],
          ['索引扫描率',['索引扫描占比','通过索引进行的扫描占全部扫描的比例。小表顺序扫描可能更快，不必只凭这个比例调整索引。']],
          ['最近 Autovacuum',['最近自动清理','数据库上次自动清理旧行版本的时间。空值表示没有可用记录，无法判断清理是否停用。']],
          ['最近 Analyze',['最近统计更新','数据库上次自动更新表统计信息的时间。查询变慢时，可以对照最近的大批量数据变更。']],
          ['OTLP 采集',['监控数据采集','OTLP 是传送链路、指标和日志的协议。采集异常时，先区分采集器导出失败和数据尚未入库。']],
          ['Collector 抓取与导出',['采集器接收与转发','Collector 是采集器。对比接收和导出状态，确认数据是否已经转交给下游。']],
          ['Trace 端到端入库',['链路数据入库','Trace 把同一次请求的执行片段串起来。迟迟查不到链路时，先核对上报和最近入库时间。']],
          ['Nginx 5xx',['入口服务错误','Nginx 是接收请求的入口。5xx 表示服务端未能正常处理请求，需对照入口与上游日志判断出错位置。']],
          ['异地 TLS',['公网加密连接','TLS 保护浏览器与入口之间的连接。检查证书有效期、域名匹配和握手结果。']],
          ['异地 DNS',['公网域名解析','DNS 将域名解析成网络地址。先确认能否解析，再核对返回地址与入口是否一致。']]
        ]);
        const glossary=make('aside','desk-definition');
        glossary.id='deskDefinition';
        glossary.setAttribute('popover','auto');
        glossary.setAttribute('aria-label','术语说明');
        document.body.append(glossary);
        let origin;
        function closeDefinition(){
          if(glossary.matches(':popover-open'))glossary.hidePopover();
          origin=null;
        }
        function explainTerms(view,pro){
          if(origin&&(!view?.contains(origin)||!origin.offsetWidth))closeDefinition();
          if(!view)return;
          // Only annotate static explanatory text. Never touch raw log rows,
          // summaries, clipboard input, editable controls or nested buttons.
          const seen=new Set();
          for(const text of view.querySelectorAll('.task-diagnosis>p,.task-lookup small,.task-lookup p,.task-lookup code,.task-evidence-path>p,.task-history p')){
            if(text.childElementCount){
              for(const mark of text.querySelectorAll('[data-task-term]'))seen.add(mark.dataset.taskTerm);
              continue;
            }
            if(text.closest('button,summary,a,[contenteditable]'))continue;
            const value=text.textContent;
            const key=['退出码','回执','UTC','原始链路','执行片段','调用编号','自动重试','入库'].find(k=>!seen.has(k)&&value.includes(k));
            if(!key)continue;
            seen.add(key);
            const mark=make('span','');
            mark.dataset.taskTerm=key;
            mark.textContent=key;
            const i=value.indexOf(key);
            text.replaceChildren(value.slice(0,i),mark,value.slice(i+key.length));
          }
          const nodes=view.querySelectorAll('.database-metric-label,.database-table-panel thead th,.gateway-panel>h2,.gateway-checks li>div:first-child>strong,.trace-stat>span,[data-task-term]');
          for(const node of nodes){
            let link=node.querySelector('.desk-term');
            const term=link?.dataset.term||node.textContent.trim();
            const entry=definitions.get(term);
            if(!entry||(!link&&node.childElementCount))continue;
            const [plain,meaning]=entry;
            if(!link){
              link=make('button','desk-term');
              link.type='button';
              link.dataset.term=term;
              link.popoverTargetElement=glossary;
              link.addEventListener('click',()=>{
                if(glossary.matches(':popover-open'))return;
                origin=link;
                const box=link.getBoundingClientRect();
                glossary.replaceChildren();
                add(glossary,'strong','',term===plain?term:plain+' · '+term);
                add(glossary,'p','',meaning);
                glossary.style.left=Math.max(12,Math.min(box.left,innerWidth-356))+'px';
                const below=box.bottom+186<innerHeight;
                glossary.style.top=below?box.bottom+8+'px':'auto';
                glossary.style.bottom=below?'auto':innerHeight-box.top+8+'px';
              });
              node.replaceChildren(link);
            }
            const name=pro||node.dataset.taskTerm?term:plain;
            if(link.textContent!==name){
              link.textContent=name;
              link.setAttribute('aria-label',name+'，查看术语说明');
            }
          }
        }
        desktopWindow.addEventListener('change',()=>{
          closeDefinition();
          if(!desktopWindow.matches){
            for(const link of main.querySelectorAll('.desk-term'))link.replaceWith(link.dataset.term);
            for(const span of main.querySelectorAll('[data-task-term]'))span.replaceWith(span.dataset.taskTerm);
          }
        });
        window.addEventListener('resize',closeDefinition);
        main.addEventListener('scroll',closeDefinition,true);
        function prepareTable(view){
          placeDatabaseActions();
          const panel=view.querySelector('#database-table-disclosure .database-table-panel');
          if(!panel||panel.querySelector('.desk-columns'))return;
          const tools=panel.querySelector('.database-table-tools');
          if(!tools)return;
          const label=make('label','desk-columns database-table-filter');
          add(label,'span','','显示列');
          const select=add(label,'select');
          select.setAttribute('aria-label','表目录显示列');
          const presets=[['overview','表概览'],['maintenance','维护状态'],['all','全部列']];
          for(const [value,name] of presets)add(select,'option','',name).value=value;
          select.value=tableMode;
          const apply=()=>{
            tableMode=select.value;
            panel.dataset.columns=tableMode;
            const scroll=panel.querySelector('.database-table-scroll');
            if(scroll)scroll.scrollLeft=0;
          };
          select.addEventListener('change',apply);
          tools.insertBefore(label,tools.querySelector('.database-table-result'));
          apply();
          const title=view.querySelector('#database-relations-disclosure summary strong');
          if(title){
            const short=make('strong','desk-relation','表关系图');
            title.after(short);
          }
          // The renderer owns the filtered rows. Keep maintenance warnings
          // visible even when only table names and sizes are requested.
          const description=panel.querySelector('thead th:nth-child(2)');
          if(description){
            const full=make('span','desk-full-heading',description.textContent);
            description.replaceChildren(full);
            add(description,'span','desk-permission','查询权限');
          }
          const rows=panel.querySelector('tbody');
          if(rows){
            for(const th of panel.querySelectorAll('thead th'))th.setAttribute('aria-label',th.textContent);
            const fields=['表名','备注与 AI 权限','估算行数','总占用','索引占用','死行数量与占比','索引扫描率','最近自动清理','最近统计更新'];
            const mark=()=>{
              for(const row of rows.rows){
                if(row.cells.length!==fields.length||row.cells[0].dataset.field)continue;
                for(const cell of row.cells)cell.dataset.field=fields[cell.cellIndex];
              }
              const query=tools.querySelector('input[type=search]')?.value.trim().toLowerCase();
              for(const note of rows.querySelectorAll('.database-table-description>span')){
                note.title=note.textContent;
                note.classList.toggle('desk-match',!!query&&note.textContent.toLowerCase().includes(query));
              }
              const count=rows.querySelectorAll('.database-ratio.warning,.database-ratio.critical').length;
              const text=count?'维护状态 · '+count+' 项关注':'维护状态';
              if(select.options[1].text!==text)select.options[1].text=text;
              const risk=panel.querySelector('.desk-risk');
              if(risk){
                risk.hidden=!count;
                risk.textContent=count?'当前列表 '+count+' 张表死行占比偏高':'';
              }
            };
            const risk=add(tools,'button','desk-risk');
            risk.type='button';
            risk.onclick=()=>{
              const group=select.closest('.desk-table-options');
              if(group)group.open=true;
              select.value='maintenance';select.dispatchEvent(new Event('change',{bubbles:true}));select.focus();
            };
            new MutationObserver(mark).observe(rows,{childList:true});
            mark();
          }
        }
        function prepareGateway(view){
          // Use the renderer's status, never infer severity from error text.
          for(const item of view.querySelectorAll('.gateway-checks li:not([data-reading])')){
            const status=item.querySelector('.state-dot');
            const title=item.querySelector('strong');
            if(!status||!title)continue;
            item.dataset.reading='ready';
            const evidence=item.querySelector('.gateway-evidence');
            if(evidence&&evidence.textContent.startsWith('查看最近')){
              evidence.setAttribute('aria-label',evidence.textContent);
              evidence.title=evidence.textContent;
              const full=make('span','desk-full-label',evidence.textContent);
              evidence.replaceChildren(full);
              add(evidence,'span','desk-short-label','证据');
            }
            const ok=status.classList.contains('healthy');
            if(ok)continue;
            const lead=item.querySelector('summary')||item.querySelector('p');
            if(!lead)continue;
            const message=lead.textContent.trim();
            const reason=message.split(/[；。]/)[0]||message;
            const brief=make('p','desk-reason',reason.length>82?reason.slice(0,82)+'…':reason);
            title.after(brief);
          }
        }
        const choices=new Set();
        const routes={
          'overview':['运行详情','.field-reading,.field-foot,.overview-incident-copy small,.focus-summary-meta,.field-tools .field-link,.field-lane .field-link'],
          'alerts/center':['告警详情','.ic-row-object,.ic-row-time time,.focus-summary-meta,.ic-filter-selects'],
          'alerts/rules':['全部规则','.rule-list-entry'],
          'alerts/metrics':['全部指标','.metric-entry'],
          'alerts/objects':['全部对象','.ao-entry'],
          'alerts/channels':['联系人详情','.notification-contact-detail,.notification-hint'],
          'investigate':['全部证据','.evidence-row'],
          'traces/runs':['任务详情','.trace-tools,.trace-row-facts,.trace-row-metrics'],
          'traces/session':['全部会话','.trace-fragment'],
          'traces/agent-network':['分析详情','.trace-stat small,.panel p'],
          'gateway/overview':['检查详情','.gateway-traffic-caption:has(+.gateway-route-list),.gateway-checks li[data-reading] > div:first-child > :is(p:not(.desk-reason),details,time),.gateway-checks li:has(.state-dot.healthy) .gateway-evidence:has(.desk-short-label)'],
          'gateway/model-pool':['节点详情','.mp-node-sub,.model-pool-toolbar p'],
          'signals/logs':['更多日志','#signalsLogTable .signals-log-table tbody>tr'],
          'signals/metrics':['查询工具','.metric-query-tools,.metric-query-account'],
          'signals/promql':['查询工具','.obs-reading,.metric-query-tools'],
          'signals/catalog':['完整字典','.domain-note,.detail-sections>details'],
          'signals/tokens':['全部凭据','.signals-log-table tbody>tr'],
          'database':['指标说明','.database-metric-detail,.database-panel-head p'],
          'data-health':['全部来源','.database-source'],
          'operator-metrics':['统计说明','.operator-metrics-kpi .detail,.focus-summary-meta'],
          'service-levels':['指标说明','.atlas-advice,.atlas-owner,.atlas-key time,.objective-stats'],
          'skill-loop':['分析说明','.stl-sub,.learning-head p,.learning-section-head p'],
          'evolution':['评估说明','.aevo-sub,.aevo-kpi .k-sub'],
          'devices/list':['设备详情','.field-meta,.field-row small'],
          'devices/register':['接入说明','.hint,.obs-reading'],
          'tenants/create':['创建说明','.hint'],
          'tenants/list':['全部租户','.tenant-row'],
          'collection/tasks':['任务说明','.cw-hint,.cw-receiver-details'],
          'collection/sources':['全部采集源','.cw-item'],
          'collection/modules':['模块说明','.cw-hint,.cw-receiver-details'],
          'data/overview':['流程说明','.flow-step p,.summary-card .btn']
        };
        const limits={
          'collection/sources':[4,5],'alerts/rules':[4,5],'alerts/objects':[4,5],'alerts/metrics':[5,6],
          'investigate':[4,5],'traces/session':[3,4],'signals/logs':[4,5],
          'signals/catalog':[4,5],'signals/tokens':[4,5],'data-health':[4,5],'tenants/list':[4,5]
        };
        const route=()=>state.viewSource||state.view;
        const currentView=()=>main.querySelector('.view:not(.hidden)');
        let watched,queuedFrame,marked=[],last;
        function reconcile(){
          queuedFrame=0;
          const view=currentView(),key=route();
          if(view!==watched){
            content.disconnect();watched=view;
            if(view)content.observe(view,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
          }
          const enabled=desktopWindow.matches&&document.body.classList.contains('atlas')&&!!view;
          const pro=document.body.classList.contains('obs-pro');
          const id=key+(pro?'_pro':'_standard');
          const entry=routes[key];
          const expanded=choices.has(id);
          const limit=limits[key]?.[pro?1:0];
          const database=enabled&&key==='database';
          const gateway=enabled&&key==='gateway/overview';
          explainTerms(enabled?view:null,pro);
          placeRefresh(database||(enabled&&(key==='data-health'||key==='traces/session'&&!!view.querySelector('#nativeSessionTraceContent .trace-toolbar button'))));
          if(database){prepareTable(view);groupTableTools()}
          if(gateway)prepareGateway(view);
          placeSettings(enabled,pro,limit||database||gateway);
          const next=[];
          const extras=view?.querySelectorAll('.module-switcher:not(.keep-switcher),.obs-unified-bar:has(.related-entry)')||[];
          if(enabled&&pro&&!limit)for(const e of extras){
            // The board owns its toolbar. Sibling signal panels remain mounted
            // even when inactive and must not offer an empty disclosure here.
            if(key==='signals/panels'&&e.matches('.module-switcher'))continue;
            const modulePanel=e.closest('.view-module');
            if(modulePanel&&getComputedStyle(modulePanel).display==='none')continue;
            if(!gateway&&!database&&!e.contains(document.activeElement)&&!e.querySelector('input,select,[role=alert]'))next.push(e);
          }
          const active=e=>e.contains(document.activeElement)||e.matches('[open],.selected,.active,[aria-current=true],[aria-selected=true]')||
            e.querySelector('details[open],[aria-expanded=true],input:checked,[role=alert],.error,.cw-error,.danger,.invalid');
          if(enabled&&entry){
            const rows=Array.from(view.querySelectorAll(entry[1])).filter(e=>!e.closest('.hidden,[hidden],.task-log-matches,.task-log-events,.trace-detail'));
            for(const [index,e] of rows.entries()){
              if((limit&&index<limit)||(!gateway&&active(e))||e.contains(document.activeElement))continue;
              if(!gateway&&!limit&&key!=='service-levels'&&(/失败|过期|报错|错误|不足|不可|未接入|暂停|缺失|敏感|密钥|无权|删除|拒绝|未启用|无数据|异常|未确认|加载中|超时|未配置|未同步|受限|已停用/.test(e.textContent)
                || e.querySelector('input:not([type=hidden]),textarea,select')&&!['signals/metrics','alerts/center'].includes(key)))continue;
              if(e.matches('.ic-filter-selects')&&Array.from(e.querySelectorAll('select')).some(t=>t.selectedIndex>0))continue;
              if(key==='service-levels'&&e.matches('.atlas-owner')&&e.textContent.includes('参考线'))continue;
              if(key==='signals/metrics'&&e.matches('.metric-query-account')&&e.querySelector('input')?.value)continue;
              next.push(e);
            }
          }
          for(const e of marked)if(!next.includes(e))e.removeAttribute('data-secondary');
          for(const e of next)if(!e.hasAttribute('data-secondary'))e.setAttribute('data-secondary','');
          marked=next;
          const activeOptions=enabled&&next.length>0;
          if(key==='investigate'&&view){
            const more=view.querySelector('.evidence-more');
            if(more)more.classList.toggle('desk-pending',activeOptions&&!expanded);
          }
          options.hidden=!activeOptions;
          options.setAttribute('aria-expanded',String(expanded));
          const message=expanded?'收起':gateway?'展开检查详情':database?'指标与备注':limit?'再显示 '+next.length+' 条':'显示'+(entry?.[0]||'详情');
          if(options.textContent!==message)options.textContent=message;
          options.title=expanded?'收起次要信息':'展开'+(entry?.[0]||'详情');
          if(last&&last!==view)last.classList.remove('desk-brief');
          view?.classList.toggle('desk-brief',activeOptions&&!expanded);
          last=view;
        }
        const update=()=>{if(!queuedFrame)queuedFrame=requestAnimationFrame(reconcile)};
        const content=new MutationObserver(update);
        const events=new MutationObserver(update);
        events.observe(document.body,{attributes:true,attributeFilter:['class']});
        events.observe($('pageTitle'),{childList:true});
        desktopWindow.addEventListener('change',update);
        window.addEventListener('hashchange',update);
        options.onclick=()=>{
          const id=route()+(document.body.classList.contains('obs-pro')?'_pro':'_standard');
          if(choices.has(id))choices.delete(id);else choices.add(id);
          update();
        };
        main.addEventListener('click',e=>{
          if(route()!=='traces/session')return;
          const pager=e.target instanceof Element?e.target.closest('.trace-pagination button'):null;
          if(!pager)return;
          choices.add(route()+(document.body.classList.contains('obs-pro')?'_pro':'_standard'));
          update();
        },true);
        main.addEventListener('keydown',e=>{
          if(e.key!=='ArrowDown'||!last?.classList.contains('desk-brief')||!limits[route()])return;
          const row=e.target instanceof Element?e.target.closest('.evidence-row,.trace-fragment,.rule-list-entry,.tenant-row'):null;
          if(row&&row.nextElementSibling?.hasAttribute('data-secondary')){
            choices.add(route()+(document.body.classList.contains('obs-pro')?'_pro':'_standard'));
            last.classList.remove('desk-brief');update();
          }
        },true);
        const fresh=$('fresh');
        if(fresh){
          const time=make('time','desk-time');fresh.after(time);
          const stamp=()=>{
            const full=fresh.textContent.trim();
            const today=new Date();
            const match=/^(?:最近评估|最后更新)\\s*\\d{4}[/-]\\d{1,2}[/-]\\d{1,2}\\s+(\\d{1,2}:\\d{2})(?::\\d{2})?$/.exec(full);
            const sameDay=match&&full.split(/\\s+/).some(value=>value.replace(/-/g,'/').replace(/\\/0/g,'/')===[today.getFullYear(),today.getMonth()+1,today.getDate()].join('/'));
            time.textContent=sameDay?match[1]+' 更新':'';
            time.title=full;time.setAttribute('aria-label',full);
            fresh.classList.toggle('desk-stamped',!!sameDay);
          };
          new MutationObserver(stamp).observe(fresh,{childList:true,subtree:true,characterData:true});
          stamp();
        }
        update();
        const expert=()=>document.body.classList.contains('obs-pro');
        const isStandard=()=>document.body.classList.contains('task-layout')&&!expert();
        const filterHost=$('ruleSearch')?.closest('.rule-workspace-filters');
        const filters=['ruleStateFilter','ruleTypeFilter'].map($);
        if(filterHost&&filters.every(el=>el&&el.closest('label')?.parentNode===filterHost)){
          const group=add(filterHost,'details','task-filters');
          const summary=add(group,'summary');
          const fields=add(group,'div','task-fields');
          const labels=filters.map(el=>el.closest('label'));
          const update=()=>{
            const active=filters.filter(el=>el.value&&el.value!=='all').map(el=>el.selectedOptions[0]?.textContent);
            const value=active.length?active.join(' · '):'筛选';
            if(summary.textContent!==value)summary.textContent=value;
          };
          const layout=()=>{
            const standard=isStandard();
            const parent=standard?fields:filterHost;
            if(labels[0].parentNode!==parent){
              const active=document.activeElement;
              parent.append(...labels);
              if(filters.includes(active)){group.open=true;active.focus({preventScroll:true})}
            }
            group.hidden=!standard;
            update();
          };
          filterHost.addEventListener('change',update);
          $('clearFilters')?.addEventListener('click',()=>queueMicrotask(update));
          const count=$('ruleSummary');
          if(count)new MutationObserver(update).observe(count,{childList:true});
          new MutationObserver(layout).observe(document.body,{attributes:true,attributeFilter:['class']});
          layout();
        }
        // Text-only notes can be folded. Never collapse status, form, empty or error content.
        const notes={

          'gateway/model-pool':'.model-pool-toolbar p',
          'gateway/semantic':'.obs-semantic-embed-copy p',
          'devices/logs':'.rdk-logs-heading p',
          'database':'.database-toolbar-copy p,.database-panel-head p',
          'data-health':'.database-toolbar-copy p,.database-panel-head p',
          'signals/catalog':'.domain-note',
          'signals/quality':'.domain-note',
          'signals/metrics':'#metricStarters',
          'skill-loop':'.learning-head p,.learning-section-head p',
          'evolution':'.aevo-head p',
          'traces/agent-network':'.agent-network-note',
          'alerts/silence':'.silence-workspace-note',
          'collection':'.cw-panel > .cw-hint',
          'data':'.panel-head > div > p'
        };
        const keep=/失败|过期|错误|不足|不可|未接入|暂停|缺失|敏感|凭据|密钥|授权|无权|删除|仅限|拒绝|等待|未启用|无数据|异常|未确认|未配置|未同步|受限|加载|已停用/;
        function note(node){
          if(node.closest('details,[role=status],[role=alert]')||node.hasAttribute('aria-live')||node.matches('[hidden],.hidden')||node.id&&node.id!=='metricStarters')return;
          const starters=node.id==='metricStarters';
          if(starters?!node.querySelector('button'):node.childElementCount||node.textContent.length<35||keep.test(node.textContent))return;
          const fold=make('details','task-note');
          add(fold,'summary','',starters?'常用查询':'查看说明');
          node.before(fold);fold.append(node);
        }
        function logText(cell){
          if(cell.childElementCount||cell.textContent.length<=80||cell.closest('.task-log-status'))return;
          const full=cell.textContent;
          const basis=full.lastIndexOf(' ｜ 匹配依据：');
          const body=basis>=0?full.slice(0,basis):full;
          if(body.length<=80)return;
          const prefix=Array.from(body).slice(0,64).join('');
          const part=make('span','',prefix);
          const more=make('span','task-extra-text',body.slice(prefix.length));
          const toggle=make('button','task-inline','… 展开');
          toggle.type='button';toggle.setAttribute('aria-expanded','false');
          toggle.onclick=()=>{
            const open=more.classList.toggle('task-extra-text')===false;
            toggle.setAttribute('aria-expanded',String(open));toggle.textContent=open?'收起':'… 展开';
          };
          cell.replaceChildren(part,more);
          if(basis>=0)cell.append(document.createTextNode(full.slice(basis)));
          cell.append(toggle);
        }
        function actionLabels(root){
          for(const node of root.querySelectorAll('#actionLoopEmptyDetails > summary span,.simple-overview-action-empty summary span')){
            if(node.textContent.startsWith('事故副驾待办 0 项 · 不含告警'))node.textContent=node.textContent.replace('事故副驾待办 0 项 · 不含告警','行动队列 · 无待办');
          }
          const h=$('actionLoopHeading');
          if(h&&['行动','行动记录'].includes(h.textContent))h.textContent='行动队列';
        }
        const roots=new Map();
        const queued=new Set();
        function enhance(root){
          if(root.id==='view-overview')actionLabels(root);
          if(root.id==='view-signals'){
            for(const cell of root.querySelectorAll('.signal-log-body'))logText(cell);
          }
          if(root.id==='view-investigate'){
            for(const text of root.querySelectorAll('.evidence-copy:has(.event-extra) .evidence-summary')){
              if(text.childElementCount||text.textContent.length<=72)continue;
              const full=text.textContent;
              const prefix=Array.from(full).slice(0,64).join('');
              text.replaceChildren(document.createTextNode(prefix));
              add(text,'span','task-trim',full.slice(prefix.length));
              text.classList.add('task-short');
            }
          }
          const selector=notes[state.viewSource]||notes[state.view];
          if(selector)for(const n of root.querySelectorAll(selector))note(n);
          for(const d of root.querySelectorAll('details.task-note')){
            if(d.open===false&&d.querySelector('p')&&keep.test(d.querySelector('p').textContent)){d.open=true;continue}
            if(d.dataset.density!==String(expert())){
              d.open=expert();d.dataset.density=String(expert());
            }
          }
        }
        function schedule(){
          if(opsTenantMode||opsMemberMode)return;
          const root=$('view-'+state.view);
          if(!root||queued.has(root))return;
          if(!['overview','signals','investigate'].includes(state.view)&&!notes[state.viewSource]&&!notes[state.view])return;
          if(!roots.has(root)){
            const observer=new MutationObserver(()=>{if(root===$('view-'+state.view))schedule()});
            observer.observe(root,{childList:true,subtree:true});roots.set(root,observer);
          }
          queued.add(root);
          requestAnimationFrame(()=>{
            queued.delete(root);
            if(root===$('view-'+state.view)&&!opsTenantMode&&!opsMemberMode)enhance(root);
          });
        }
        new MutationObserver(schedule).observe($('pageTitle'),{childList:true});
        new MutationObserver(schedule).observe(document.body,{attributes:true,attributeFilter:['class']});
        schedule();
      }
`;
