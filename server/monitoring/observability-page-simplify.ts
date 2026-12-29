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
        trigger.title='切换视图、展开次要信息或查看本页指南';
        head.append(trigger,settings);
        const positions=new Map();
        function placeSettings(enabled,pro,limit){
          const canGroup=enabled&&typeof settings.showPopover==='function';
          trigger.hidden=!canGroup;
          const label=pro?'专业 · 指南':'标准 · 指南';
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
          'gateway/overview':['流量明细','.gateway-traffic-caption,.gateway-checks li:has(.state-dot.healthy) time'],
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
          'collection/sources':[4,5],'alerts/rules':[5,7],'alerts/objects':[4,5],'alerts/metrics':[5,6],
          'investigate':[4,5],'traces/session':[5,7],'signals/logs':[4,5],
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
          placeSettings(enabled,pro,limit);
          const next=[];
          const extras=view?.querySelectorAll('.module-switcher:not(.keep-switcher),.obs-unified-bar:has(.related-entry)')||[];
          if(enabled&&pro&&!limit)for(const e of extras){
            // The board owns its toolbar. Sibling signal panels remain mounted
            // even when inactive and must not offer an empty disclosure here.
            if(key==='signals/panels'&&e.matches('.module-switcher'))continue;
            const modulePanel=e.closest('.view-module');
            if(modulePanel&&getComputedStyle(modulePanel).display==='none')continue;
            if(!e.contains(document.activeElement)&&!e.querySelector('input,select,[role=alert]'))next.push(e);
          }
          const active=e=>e.contains(document.activeElement)||e.matches('[open],.selected,.active,[aria-current=true],[aria-selected=true]')||
            e.querySelector('details[open],[aria-expanded=true],input:checked,[role=alert],.error,.cw-error,.danger,.invalid');
          if(enabled&&entry){
            const rows=Array.from(view.querySelectorAll(entry[1])).filter(e=>!e.closest('.hidden,[hidden],.task-log-matches,.task-log-events,.trace-detail'));
            for(const [index,e] of rows.entries()){
              if((limit&&index<limit)||active(e))continue;
              if(!limit&&key!=='service-levels'&&(/失败|过期|报错|错误|不足|不可|未接入|暂停|缺失|敏感|密钥|无权|删除|拒绝|未启用|无数据|异常|未确认|加载中|超时|未配置|未同步|受限|已停用/.test(e.textContent)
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
          const message=expanded?'收起':limit?'再显示 '+next.length+' 条':'显示'+(entry?.[0]||'详情');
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
          'gateway/overview':'.gateway-traffic-caption',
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
