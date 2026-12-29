// A single home for every leaf. Aliases stay searchable without adding visible labels.
export const workbenchDirectory: Record<string, string[][]> = {
  '常用': [
    ['overview', '总览', '首页 运行概况'],
    ['alerts/center', '告警中心', '问题中心 事故 告警列表'],
    ['actions', '行动队列', '事故副驾待办 行动记录 审批'],
    ['investigate', '事故调查', '异常 事件 证据 排查与审计'],
    ['service-levels', '服务可靠性', '服务目标 SLI SLO SLA 错误预算 燃烧率'],
  ],
  '排查问题': [
    ['traces/runs', '链路追踪', '运行分析 AI 任务 run Trace'],
    ['traces/session', '会话链路', '对话 session'],
    ['traces/agent-network', 'Agent 网络', '多智能体 交接'],
    ['signals/logs', '应用日志', '日志查询 观测查询'],
    ['signals/metrics', '指标查询', '观测查询'],
    ['signals/promql', 'PromQL 查询', '指标表达式'],
    ['platform/accounts', '账号行为审计', '账号审计 SSO'],
    ['gateway/semantic', '网关请求排查', '网关请求语义排查 模型路由'],
  ],
  '服务与设备': [
    ['gateway/overview', '网关', '网关流量 公网'],
    ['gateway/model-pool', '模型池', '模型网关'],
    ['database', '数据库', '基础设施 PostgreSQL'],
    ['grafana', 'Grafana 大盘', '基础设施'],
    ['semantic', '语义排查', '独立工作区'],
    ['devices/list', '设备清单', '设备管理 端侧大模型'],
    ['devices/logs', '设备日志', 'RDK 日志调查'],
    ['devices/register', '注册设备', '接入设备 添加设备 绑定设备'],
    ['plugins', '插件与诊断', '诊断插件'],
    ['edge', '端侧大模型', 'X5'],
  ],
  '告警设置': [
    ['alerts/rules', '内置告警规则', '告警策略 平台内置策略 系统规则 阈值 指标 日志 拨测'],
    ['alerts/strategies', '自定义告警规则', '自定义策略 PromQL 规则 查询表达式'],
    ['alerts/objects', '告警对象', '监测对象'],
    ['alerts/metrics', '指标与数据源', '告警指标'],
    ['alerts/channels', '通知模板', '渠道 路由 修改通知 告警通知'],
    ['alerts/silence', '告警屏蔽', '静默 维护窗口'],
  ],
  '数据采集': [
    ['collection/tasks', '采集任务', '数据工作区 采集流程'],
    ['collection/sources', '采集源', '数据源'],
    ['collection/modules', '采集模块'],
    ['collection/runs', '采集记录', '采集运行记录'],
    ['data/tasks', '文件接收', '接收任务'],
    ['data/assets', '数据资产'],
    ['data-health', '数据健康', '数据新鲜度'],
    ['signals/tokens', '接入凭据', '生态接入凭据 应用接入 令牌'],
  ],
  '看板与指标': [
    ['data/overview', '数据总览', '数据与实验'],
    ['operator-metrics', '用户增长'],
    ['signals/panels', '自定义看板', '仪表盘'],
    ['signals/catalog', '指标字典'],
  ],
  '实验与改进': [
    ['signals/quality', '质量与反馈'],
    ['data/datasets', '数据集', '固定测试集'],
    ['data/loops', '改善验收', '实验验收'],
    ['skill-loop', 'Skill 数据闭环', '技能'],
    ['evolution', '每日自我进化', '复盘 待审核'],
  ],
  '平台设置': [
    ['platform/general', '巡检设置', '平台配置 评估器 检查频率 定时巡检'],
    ['platform/probing', '业务拨测', '真实业务拨测'],
    ['platform/logs', '日志错误签名', '错误签名'],
    ['platform/heal', '自愈策略', '自动恢复'],
    ['tenants/list', '租户列表', '租户管理 团队权限 成员权限 分配权限'],
    ['tenants/create', '创建租户', '创建团队'],
  ],
};

export const DIRECTORY_SCRIPT = `
      function installTaskDirectory(){
        const nav=$('moduleTabs'), main=$('mainContent'), heading=$('pageTitle');
        if(!nav||!main||!heading||!main.querySelector('.page-head-copy')||!window.HTMLDialogElement||!window.MutationObserver)return;
        const groups=${JSON.stringify(workbenchDirectory)};
        const pages=Object.values(groups).flat();
        const byRoute=new Map(pages.map(row=>[row[0],row]));
        const pro=()=>document.body.classList.contains('obs-pro');
        const current=()=>state.viewSource||state.view;
        const links=['traces/runs','signals/logs','signals/metrics','devices/list'];
        const external={
          edge:()=>$('edgeLlmWorkspaceLink'),
          semantic:()=>$('semanticInvestigationWorkspaceLink'),
          grafana:()=>nav.querySelector('a[href*="grafana"]')
        };
        function permitted(key){
          if(opsTenantMode||opsMemberMode||document.body.classList.contains('auth-gate'))return false;
          if(Object.hasOwn(external,key))return !!external[key]();
          if(key==='actions')return true;
          const resolved=resolveViewRequest(key);
          return viewNames.includes(resolved.name)&&resolved.source===key&&!!$('view-'+resolved.name)
            && (typeof commandAllowed!=='function'||commandAllowed({view:key}));
        }
        // Older shells do not provide the mobile drawer or the density switch.
        if(!$('obsProView')){
          const mode=add(main.querySelector('.page-head-copy'),'button','btn','专业视图');
          mode.type='button';mode.id='obsProView';mode.setAttribute('aria-pressed','false');
          mode.onclick=()=>mode.setAttribute('aria-pressed',String(document.body.classList.toggle('obs-pro')));
        }
        const rail=make('div','task-rail');
        rail.id='calmRail';nav.prepend(rail);
        const glyphs=['M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z','M4 17h16l-2-4V9a6 6 0 0 0-12 0v4zM10 20q2 2 4 0','M3 6l2 2 4-5M12 6h9M3 16l2 2 4-5M12 16h9','M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0M15 15l6 6','M2 12h5l3-9 4 18 3-9h5','M4 5h16M4 12h16M4 19h16'];
        function icon(button,i){
          const ns='http://www.w3.org/2000/svg';
          const svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
          const shape=document.createElementNS(ns,'path');shape.setAttribute('d',glyphs[i]);svg.append(shape);button.prepend(svg);
        }
        const box=add(document.body,'dialog','task-catalog');box.id='taskCatalog';
        const top=add(box,'div','task-top');
        add(top,'h2','','全部工具').id='taskCatalogTitle';box.setAttribute('aria-labelledby','taskCatalogTitle');
        const close=add(top,'button','','关闭');close.type='button';close.onclick=()=>box.close();
        const search=add(box,'input','task-find');
        search.type='search';search.placeholder='查找页面或旧名称';search.setAttribute('aria-label','查找工具');
        const results=add(box,'div','task-results');
        const notice=add(box,'div','task-none','没有匹配的工具，请换个关键词。');notice.setAttribute('role','status');
        const drawer=nav.closest('.side-nav');
        if(drawer&&!$('iaDirectoryToggle')&&typeof drawer.showPopover==='function'){
          const small=window.matchMedia('(max-width:960px)');
          const trigger=make('button','btn','☰ 目录');
          trigger.type='button';trigger.id='taskDrawerToggle';trigger.popoverTargetElement=drawer;
          document.querySelector('body > header')?.prepend(trigger);
          drawer.classList.add('task-drawer');
          const layout=()=>{
            trigger.hidden=!small.matches||opsTenantMode||opsMemberMode;
            if(!trigger.hidden)drawer.setAttribute('popover','auto');else drawer.removeAttribute('popover');
          };
          small.addEventListener('change',layout);
          layout();
          new MutationObserver(layout).observe(document.body,{attributes:true,attributeFilter:['class']});
        }
        function dismiss(){
          if(box.open)box.close();
          if(drawer?.popover&&drawer.matches(':popover-open'))drawer.hidePopover();
        }
        function openPage(route){
          if(!permitted(route))return;
          dismiss();
          if(Object.hasOwn(external,route)){external[route]()?.click();return}
          const actions=route==='actions';
          if(!actions||current()!=='overview')setView(actions?'overview':route);
          const panel=$('actionLoopMount');
          if(actions&&panel){
            for(const d of panel.querySelectorAll('#actionLoopEmptyDetails,.simple-overview-action-access'))d.open=true;
            panel.tabIndex=-1;panel.focus({preventScroll:true});panel.scrollIntoView({block:'center'});
          }else{
            main.focus({preventScroll:true});window.scrollTo(0,0);main.scrollTop=0;
            if(actions&&typeof toast==='function')toast('行动队列尚未加载，请在总览刷新数据',false);
          }
        }
        const quick=new Map();
        function button(parent,row){
          const el=add(parent,'button','task-link',row[1]+(Object.hasOwn(external,row[0])?' ↗':''));el.type='button';el.dataset.task=row[0];
          el.addEventListener('click',()=>openPage(row[0]));return el;
        }
        groups['常用'].forEach((row,i)=>{
          const el=button(rail,row);icon(el,i);quick.set(row[0],el);
        });
        add(rail,'small','atlas-group','工作台');
        const section=add(rail,'small','atlas-group','排查');
        section.before(quick.get('service-levels'));
        section.after(quick.get('investigate'));
        glyphs.push('M3 4h10v4H3zM5 8v10h5M5 12h5M10 10h11v4H10zM10 16h7v4h-7z','M5 2h14v20H5zM9 7h6M9 11h6M9 15h3','M4 20v-6M11 20V4M18 20V9','M3 4h18v12H3zM12 16v4M7 20h10');
        const shortcuts=add(rail,'div','task-shortcuts');
        links.forEach((key,i)=>{
          const el=button(shortcuts,byRoute.get(key));quick.set(key,el);icon(el,i+6);
        });
        const all=add(rail,'button','task-tools','全部工具');all.type='button';all.setAttribute('aria-haspopup','dialog');
        all.setAttribute('aria-controls',box.id);icon(all,5);
        const badge=add(quick.get('alerts/center'),'span','task-count');
        const review=add(all,'span','task-count','待审核');review.title='学习与进化有候选待审核';
        function flags(){
          const n=$('incidentCount'),r=$('navReviewNotice');
          badge.hidden=!n||n.hidden||!n.textContent.trim();
          if(!badge.hidden)badge.textContent=n.textContent;
          review.hidden=!r||r.hidden;
        }
        const rulePurpose={
          'alerts/rules':'调整现有阈值',
          'alerts/strategies':'用 PromQL 新建或编辑'
        };
        // Shortcuts navigate to existing controls. Never run the destination
        // action (not even an export) on behalf of a search result.
        const shortcutsByIntent=[
          ['database','表关系图','关系与 Schema 外键 表结构 ER 图','relations'],
          ['database','表维护状态','死行 比例 索引扫描率 自动清理 autovacuum analyze','maintenance'],
          ['database','导出表清单','导出表目录 CSV 下载清单','export'],
          ['database','搜索数据库表','表名 权限 只读预览 查表','tables'],
          ['gateway/overview','网关检查详情','网关回执 主备模型目标 采集心跳 公网入口 OTLP','receipts'],
          ['gateway/overview','网关可用性与延迟','首字延迟达标率 网关拨测','latency'],
          ['gateway/overview','网关请求质量','失败率 网关流量 路由回退','traffic']
        ].map(([view,label,terms,intent])=>{
          const hint=byRoute.get(view)[1];
          return {view,label,hint,keywords:terms+' '+hint+label,intent,icon:'↳',group:'直达操作'};
        });
        const suggestions=add(box,'div','desk-suggestions');
        box.insertBefore(suggestions,results);
        let cancelJump;
        function canJump(item){
          return desktop.matches&&permitted(item.view)&&
            (item.view!=='gateway/overview'||typeof gatewayPlatformAvailable!=='function'||gatewayPlatformAvailable());
        }
        function jump(item){
          if(!canJump(item))return;
          cancelJump?.();
          if(typeof commandState!=='undefined'&&commandState.open)setCommandPalette(false);
          dismiss();
          if(current()!==item.view)openPage(item.view);
          const alive=()=>current()===item.view&&canJump(item);
          const observer=new MutationObserver(scheduleJump);
          let frame=0;
          const timeout=setTimeout(()=>{
            stop();
            if(alive()&&typeof toast==='function')toast('暂时无法定位，请检查本页加载状态后重试。',false);
          },12000);
          function stop(){
            observer.disconnect();clearTimeout(timeout);cancelAnimationFrame(frame);
            window.removeEventListener('pointerdown',stop,true);
            window.removeEventListener('keydown',stop,true);
            cancelJump=null;
          }
          function scheduleJump(){
            if(!frame)frame=requestAnimationFrame(locate);
          }
          function locate(){
            frame=0;
            if(!alive()){stop();return}
            const selector={
              relations:'#database-relations-disclosure > summary',
              maintenance:'#database-table-disclosure .desk-columns select',
              export:'#database-table-disclosure .database-export-button',
              tables:'#database-table-disclosure input[type=search]',
              receipts:'#gatewayOverviewContent .gateway-checks',
              latency:'#gatewayOverviewContent .gateway-reliability',
              traffic:'#gatewayOverviewContent .gateway-traffic'
            }[item.intent];
            const target=main.querySelector(selector);
            if(!target)return;
            if(item.intent==='receipts'){
              const more=$('deskMore');
              if(!more||more.hidden)return;
              if(more.getAttribute('aria-expanded')!=='true'){
                if(!more.getClientRects().length)return;
                more.click();scheduleJump();return;
              }
            }
            const section=target.closest('details.database-disclosure');
            if(section&&!section.open)section.open=true;
            const tableOptions=target.closest('details.desk-table-options');
            if(tableOptions&&!tableOptions.open)tableOptions.open=true;
            if(!target.getClientRects().length)return;
            stop();
            if(item.intent==='maintenance'){
              target.value='maintenance';
              target.dispatchEvent(new Event('change'));
            }
            if(target.tabIndex<0)target.tabIndex=-1;
            target.focus({preventScroll:true});
            target.scrollIntoView({block:'center',inline:'nearest'});
          }
          cancelJump=stop;
          window.addEventListener('pointerdown',stop,true);
          window.addEventListener('keydown',stop,true);
          observer.observe(main,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','class','aria-expanded']});
          scheduleJump();
        }
        function showIntents(q){
          suggestions.replaceChildren();
          if(!desktop.matches)return;
          const matches=shortcutsByIntent.filter(item=>{
            if(!canJump(item))return false;
            if(!q)return current()===item.view;
            const terms=(item.label+' '+item.keywords).toLowerCase();
            return q.split(/\\s+/).every(word=>terms.includes(word));
          });
          for(const item of matches){
            const go=add(suggestions,'button','',item.label);
            go.type='button';go.dataset.intent=item.intent;
            go.onclick=()=>jump(item);
          }
        }
        let expanded='';
        function renderCatalog(){
          const q=search.value.trim().toLowerCase();
          showIntents(q);
          results.replaceChildren();
          for(const [title,rows] of Object.entries(groups)){
            const alias=['看板与指标','实验与改进'].includes(title)?'分析与实验':'';
            const entries=rows.filter(row=>permitted(row[0])&&(!q||[title,alias,rulePurpose[row[0]],...row].join(' ').toLowerCase().includes(q)));
            if(!entries.length)continue;
            const group=add(results,'details','task-group');group.name='task-categories';
            const summary=add(group,'summary','',title);
            const examples={
              '常用':['alerts/center','actions'],
              '排查问题':['traces/runs','signals/logs'],
              '服务与设备':['database','gateway/overview','devices/list'],
              '告警设置':['alerts/rules','alerts/silence'],
              '数据采集':['collection/sources','data-health'],
              '看板与指标':['signals/panels','signals/catalog'],
              '实验与改进':['data/datasets','data/loops'],
              '平台设置':['platform/probing','tenants/list']
            };
            if(!q){
              const names=(examples[title]||[]).filter(key=>entries.includes(byRoute.get(key))).map(key=>byRoute.get(key)[1]);
              if(names.length)add(summary,'span','desk-examples',names.join(' · '));
            }
            if(title==='实验与改进'&&!review.hidden)add(summary,'span','task-count','待审核');
            const list=add(group,'div','task-options');
            if(q)group.removeAttribute('name');
            group.open=!!q||title===expanded;
            summary.addEventListener('click',()=>{expanded=group.open?'':title});
            for(const row of entries){
              if(!q&&title==='服务与设备'&&['gateway/overview','devices/list'].includes(row[0])){
                add(list,'h3','task-subset',row[0]==='devices/list'?'设备与插件':'服务与网关');
              }
              const el=button(list,row);
              if(rulePurpose[row[0]]){
                el.classList.add('task-purpose');
                add(el,'small','',rulePurpose[row[0]]);
              }
              const count=row[0]==='skill-loop'?$('skillLoopCount'):row[0]==='evolution'?$('evolutionCount'):null;
              if(count&&!count.hidden)add(el,'span','task-count',count.textContent);
              if(row[0]===current())el.setAttribute('aria-current','page');
            }
          }
          notice.hidden=results.childElementCount>0||suggestions.childElementCount>0;
        }
        all.onclick=()=>{
          if(opsTenantMode||opsMemberMode)return;
          expanded=Object.keys(groups).find(k=>groups[k].some(row=>row[0]===current()))||'';
          if(expanded==='常用')expanded=document.activeElement===switchPage?'告警设置':'';
          if(current()==='platform/accounts'&&document.activeElement===switchPage)expanded='平台设置';
          search.value='';renderCatalog();box.showModal();search.focus();
        };
        box.addEventListener('keydown',e=>{
          if(e.key==='Escape'&&!e.isComposing){e.preventDefault();e.stopPropagation();box.close()}
        });
        search.addEventListener('input',renderCatalog);
        search.addEventListener('keydown',e=>{
          if(e.isComposing)return;
          const hits=box.querySelectorAll('.desk-suggestions button,.task-results details[open] button');
          const exact=desktop.matches&&Array.from(hits).find(el=>el.textContent.trim()===search.value.trim());
          if(e.key==='Enter'&&exact){e.preventDefault();exact.click();return}
          if(e.key==='Enter'&&hits.length===1){e.preventDefault();hits[0].click()}
          if(e.key==='ArrowDown'&&hits.length){e.preventDefault();hits[0].focus()}
        });
        // Palette and rail share the same action target and permission check.
        const queueItem={view:'overview',label:'行动队列',hint:'查看待办、审批和行动记录',keywords:'事故副驾 历史记录 审计',icon:'☷',group:'排查'};
        const palette=typeof commandItems!=='undefined'&&Array.isArray(commandItems)&&typeof commandOpenItem==='function';
        if(palette){
          for(const item of commandItems){
            if(!Object.hasOwn(rulePurpose,item.view))continue;
            const row=byRoute.get(item.view);
            item.keywords=[item.keywords,item.label,row[2]].join(' ');
            item.label=row[1];item.hint=rulePurpose[item.view];
          }
          const originalOpen=commandOpenItem;
          commandOpenItem=function(item){
            if(shortcutsByIntent.includes(item))return jump(item);
            if(item!==queueItem)return originalOpen(item);
            if(!permitted('actions'))return;
            setCommandPalette(false);openPage('actions');
          };
        }
        // One local selector replaces parallel module switchers and cross-links.
        // Keep the original tabs for expert use, embedded guides and deep links.
        const switchPage=make('button','task-siblings','⌄');
        switchPage.type='button';switchPage.setAttribute('aria-haspopup','dialog');
        switchPage.setAttribute('aria-label','切换相关页面');switchPage.title='切换相关页面';
        heading.after(switchPage);
        switchPage.onclick=()=>all.click();
        // Reuse the same search, assistant, theme and mode handlers on all routes.
        const desktop=matchMedia('(min-width:961px)');
        const brand=document.querySelector('body > header .brand');
        const toggle=make('button','atlas-toggle');
        toggle.type='button';toggle.setAttribute('aria-controls','moduleTabs');
        glyphs.push('M3 4h18v16H3zM10 4v16');
        icon(toggle,10);brand?.after(toggle);
        const utilities=make('div','atlas-utilities');
        const anchors=new Map();
        let folded=false;
        function fitRail(enabled){
          const wide=desktop.matches&&enabled&&!!drawer&&!!brand;
          document.body.classList.toggle('atlas',wide);
          document.body.classList.toggle('atlas-folded',wide&&folded);
          toggle.hidden=!wide;
          const investigate=quick.get('investigate'),levels=quick.get('service-levels');
          if(!wide&&levels.previousElementSibling!==investigate)levels.before(investigate);
          if(wide&&section.nextElementSibling!==investigate)section.after(investigate);
          toggle.title=folded?'展开侧栏':'收起侧栏';
          toggle.setAttribute('aria-label',toggle.title);
          toggle.setAttribute('aria-expanded',String(!folded));
          if(wide){
            if(!utilities.isConnected)nav.after(utilities);
            for(const id of ['platformAssistantTrigger','themeToggle','headerTelemetryStatus']){
              const node=$(id);
              if(!node||node.parentNode===utilities)continue;
              const anchor=document.createComment(id);
              anchors.set(node,anchor);node.before(anchor);utilities.append(node);
            }
          }else{
            for(const [node,anchor] of anchors)anchor.replaceWith(node);
            anchors.clear();utilities.remove();
          }
        }
        toggle.onclick=()=>{folded=!folded;fitRail(true);window.dispatchEvent(new Event('resize'))};
        desktop.addEventListener('change',sync);
        const modes=make('div','atlas-modes');
        modes.setAttribute('role','group');modes.setAttribute('aria-label','视图密度');
        const mode=$('obsProView');
        mode.after(modes);
        const standard=add(modes,'button','','标准'),professional=add(modes,'button','','专业');
        for(const el of [standard,professional]){
          el.type='button';
          el.title=el===professional?'显示更多指标、快捷操作与紧凑列表':'优先显示结论和常用操作';
          el.onclick=()=>{if(pro()!==(el===professional))mode.click()};
        }
        function sync(){
          const enabled=!opsMemberMode&&!opsTenantMode&&!document.body.classList.contains('auth-gate');
          if(!enabled&&box.open)box.close();
          if(palette){
            for(const action of shortcutsByIntent){
              const at=commandItems.indexOf(action);
              if(enabled&&canJump(action)&&at<0)commandItems.push(action);
              if((!enabled||!canJump(action))&&at>=0)commandItems.splice(at,1);
            }
            const index=commandItems.indexOf(queueItem);
            if(enabled&&index<0)commandItems.push(queueItem);
            if(!enabled&&index>=0)commandItems.splice(index,1);
          }
          if(document.body.classList.contains('task-layout')!==enabled)document.body.classList.toggle('task-layout',enabled);
          rail.hidden=!enabled;
          fitRail(enabled);
          search.placeholder=desktop.matches?'搜页面或操作，例如「表维护」「网关回执」':'查找页面或旧名称';
          if(box.open)showIntents(search.value.trim().toLowerCase());
          standard.setAttribute('aria-pressed',String(!pro()));
          professional.setAttribute('aria-pressed',String(pro()));
          switchPage.hidden=!enabled||!byRoute.has(current())||!current().includes('/')||pro();
          if(!enabled)return;
          const active=current();
          for(const [key,el] of quick){
            el.hidden=!permitted(key);
            if(active===key)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');
          }
          all.classList.toggle('task-active',!quick.has(active)||(!pro()&&links.includes(active)&&(!desktop.matches||links.indexOf(active)>1)));
          const label=byRoute.get(active)?.[1];
          if(label&&heading.textContent!==label){heading.textContent=label;document.title='地听 · '+label}
          flags();
        }
        const routeObserver=new MutationObserver(sync);
        routeObserver.observe(heading,{childList:true});
        routeObserver.observe(document.body,{attributes:true,attributeFilter:['class']});
        for(const id of ['incidentCount','navReviewNotice']){
          const el=$(id);if(el)new MutationObserver(flags).observe(el,{childList:true,attributes:true,attributeFilter:['hidden']});
        }
        window.addEventListener('hashchange',()=>{if(box.open)box.close()});
        sync();
      }
`;
