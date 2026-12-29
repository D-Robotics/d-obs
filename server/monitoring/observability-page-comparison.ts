// The full diagnostic card stays in place, including evidence, source and owner.
// Map by exact objective title only when unique. Incomplete snapshots retain the native view.
export const COMPARISON_SCRIPT = `
      function installServiceComparison(){
        if(typeof renderServiceLevels!=='function')return;
        const wide=matchMedia('(min-width:961px)');
        wide.addEventListener('change',()=>{if(state.overview?.serviceLevels)renderServiceLevels()});
        let filter='全部',sort='近期风险优先',chosen='';
        function objectiveReading(item){
          const status=({__proto__:null,healthy:'达标',at_risk:'预算告急',sla_breached:'未达标',budget_exhausted:'未达标'})[item.status];
          const valid=status&&item.dataAvailable!==false&&Number.isFinite(item.compliancePercent)&&Number.isFinite(item.targetPercent)
            &&item.targetPercent>0&&item.targetPercent<=100&&item.compliancePercent>=0&&item.compliancePercent<=100
            &&!(item.sampleCount<item.minimumSamples);
          const category=valid?status:'样本不足';
          const delta=valid?item.targetPercent-item.compliancePercent:null;
          const rate=key=>{
            const n=item.burnRate?.[key];
            return Number.isFinite(n)&&n>=0&&item.targetPercent<100&&item.dataAvailable!==false?n:null;
          };
          const fast=rate('fast'),slow=rate('slow');
          const rounded=valid?Number(item.compliancePercent.toFixed(2)):null;
          const precision=valid&&rounded!==item.compliancePercent&&(rounded===100||rounded===item.targetPercent||rounded===0);
          const value=valid?(precision?Number(item.compliancePercent.toFixed(4)):item.compliancePercent.toFixed(2))+'%':'—';
          return {item,category,delta,fast,slow,value};
        }
        function displayObjectives(root,data,shortNames,focus){
          const original=new Map(Array.from(root.querySelectorAll('.slo-card'),card=>[card.querySelector('h3').textContent,card]));
          if(original.size!==data.objectives.length||data.objectives.some(o=>!Number.isFinite(o.targetPercent)||o.targetPercent<=0||o.targetPercent>100))return;
          const rows=data.objectives.map(objectiveReading);
          const tabs=['全部','未达标','预算告急','样本不足','达标'];
          const stats=root.querySelector('.objective-stats');
          const region=make('div','atlas-board');
          const list=add(region,'section','atlas-list');
          const toolbar=add(list,'div','atlas-tabs');
          const group=add(toolbar,'div','atlas-statuses');
          group.setAttribute('role','group');group.setAttribute('aria-label','按服务状态筛选');
          const order=add(toolbar,'select','atlas-sort');
          order.setAttribute('aria-label','服务排序');order.dataset.atlasFocus='sort';
          for(const label of ['近期风险优先','目标差距优先','按名称'])add(order,'option','',label);
          order.value=sort;
          const head=add(list,'div','atlas-line atlas-columns');
          for(const [label,cls] of [['服务指标',''],['28 天达标率',''],['目标',''],['预算剩余','compare-budget'],['近 6 小时','atlas-slow'],['近 1 小时','']])add(head,'span',cls,label);
          const body=add(list,'div','atlas-rows');
          const key=add(list,'div','atlas-key');
          add(key,'span','','◆ 未达标　● 达标');
          add(key,'span','','1× 表示错误率达到允许上限');
          const stamp=new Date(data.generatedAt);
          if(Number.isFinite(stamp.getTime()))add(key,'time','','快照 '+stamp.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})).dateTime=stamp.toISOString();
          if(stats)list.append(stats);
          const aside=add(region,'div','atlas-detail');
          aside.id='atlasObjective';aside.setAttribute('aria-label','所选服务详情');aside.setAttribute('role','region');
          const panels=new Map();
          const burn=n=>n==null?'样本不足':(n>0&&n<0.005?'<0.01':n!==1&&n.toFixed(2)==='1.00'?(n>1?'>1':'<1'):n.toFixed(2))+'×';
          const count=n=>Number.isFinite(n)?n.toLocaleString('zh-CN'):'—';
          const scale=Math.max(2,...rows.map(r=>r.fast||0))*1.1;
          function meter(parent,n,max,limit){
            const track=add(parent,'span','atlas-track');
            track.setAttribute('aria-hidden','true');
            add(track,'i').style.width=Math.min(100,n/max*100)+'%';
            add(track,'b').style.left=Math.min(100,limit/max*100)+'%';
          }
          const destinations={
            'tool-call-success':['traces/runs','链路追踪','按失败工具和错误类型排查。'],
            'ai-ttft':['traces/runs','链路追踪','查看首字等待时间，核对模型调用耗时。'],
            'ai-run-success':['traces/runs','链路追踪','查看失败任务和对应的应用日志。'],
            'gateway-availability':['gateway/overview','网关','检查错误响应和请求量。'],
            'gateway-latency':['gateway/overview','网关','对照请求量和响应时间。'],
            'login-reliability':['signals/logs','应用日志','按登录或注册错误筛选。'],
            'public-availability':['platform/probing','业务拨测','检查拨测结果和超时记录。']
          };
          function detail(row){
            const {item,category,value,delta,fast,slow}=row;
            const panel=add(aside,'section','atlas-sheet '+(category==='样本不足'?'no_data':item.status));
            const top=add(panel,'div','atlas-pair');
            add(top,'h2','',item.title);
            add(top,'strong','atlas-state',category);
            add(panel,'div','atlas-owner',item.owner||item.userJourney);
            const score=add(panel,'div','atlas-score');
            add(score,'strong','',value);
            add(score,'span','','目标 '+item.targetPercent+'%');
            const distance=Math.abs(delta);
            const diff=delta===null?'样本不足，暂不判断是否达标':delta===0?'正好达标':
              (delta>0?'低于':'高于')+'目标 '+(distance<0.001?'不足 0.001':Number(distance.toFixed(3)))+' 个百分点';
            add(panel,'strong','atlas-diff',diff);
            if(item.status==='sla_breached'&&delta!==null)add(panel,'div','atlas-owner','已低于服务承诺参考线（SLA）');
            const numbers=add(panel,'div','atlas-pair atlas-counts');
            for(const [label,n] of [['28 天样本',item.sampleCount],['未达标样本',item.badCount]]){
              const cell=add(numbers,'div');add(cell,'span','',label);add(cell,'strong','',count(n));
            }
            const limit=Number((100-item.targetPercent).toFixed(6));
            const graph=add(panel,'div','atlas-pair atlas-chart');
            add(graph,'strong','','未达标样本占比');add(graph,'span','','虚线为上限 '+limit+'%');
            const readings=[['28 天',delta===null?null:100-item.compliancePercent],['6 小时',slow===null?null:slow*limit],['1 小时',fast===null?null:fast*limit]];
            const max=Math.max(limit,...readings.map(r=>r[1]||0),0.001)*1.12;
            for(const [window,n] of readings){
              const bar=add(panel,'div','atlas-bar');
              add(bar,'span','',window);
              if(n!==null)meter(bar,n,max,limit);else add(bar,'span');
              add(bar,'strong','',n===null?'样本不足':(n>0&&n<0.0005?'<0.001':n.toFixed(3))+'%');
            }
            const destination=Object.hasOwn(destinations,item.key)&&destinations[item.key];
            if(destination&&(typeof commandAllowed!=='function'||commandAllowed({view:destination[0]}))){
              add(panel,'p','atlas-advice',(fast===null?'近 1 小时样本不足。':'近 1 小时错误率为上限的 '+burn(fast)+'。')+destination[2]);
              const cohort=({'tool-call-success':'tools','ai-run-success':'ai','ai-ttft':'slow'})[item.key];
              const go=add(panel,'button','atlas-go',cohort?'查看近 1 小时异常任务':'打开'+destination[1]+' ↗');
              go.type='button';go.dataset.atlasFocus='go:'+item.title;
              function openTarget(hours){
                if(cohort){
                  cancelTracePageLoad();
                  resetTraceDetailForPage();
                  state.traceEnvironment='production';state.traceQuery='';state.traceRunId='';
                  state.traceOutcome=cohort+hours+'h';
                }
                setView(destination[0]);
                if(cohort&&!state.tracePageLoading)loadTracePage(true);
                $('mainContent').focus({preventScroll:true});window.scrollTo(0,0);
              }
              go.onclick=()=>openTarget(1);
              if(cohort){
                const longer=add(panel,'button','cohort-more','查看近 6 小时');
                longer.type='button';longer.onclick=()=>openTarget(6);
              }
            }
            const card=original.get(item.title);
            const source=card.querySelector('.slo-definition');
            if(source){
              const summary=source.querySelector('summary');
              summary.textContent='计算口径与数据来源';summary.dataset.atlasFocus='source:'+item.title;
              for(const el of [...card.children])if(el!==source)source.append(el);
              add(source,'p','','短期占比由燃烧率乘以允许失败比例估算，可能有舍入误差。');
            }
            panel.append(card);
            return panel;
          }
          function choose(title){
            chosen=title;
            for(const el of body.children)el.setAttribute('aria-pressed',String(el.dataset.objective===title));
            for(const [name,panel] of panels)panel.hidden=name!==title;
          }
          const highlighted=rows.find(r=>r.item===state.highlightObjective);
          if(highlighted&&root.dataset.focusObjective!==highlighted.item.title){chosen=highlighted.item.title;filter='全部'}
          function draw(){
            for(const button of group.children)button.setAttribute('aria-pressed',String(button.dataset.filter===filter));
            const visible=rows.filter(r=>filter==='全部'||filter===r.category);
            const risk=(x,y)=>tabs.indexOf(x.category)-tabs.indexOf(y.category)||(y.fast??-1)-(x.fast??-1);
            visible.sort((x,y)=>sort==='按名称'?x.item.title.localeCompare(y.item.title,'zh-CN'):
              (sort==='目标差距优先'?0:risk(x,y))||(y.delta??-101)-(x.delta??-101)||risk(x,y));
            body.replaceChildren();
            for(const row of visible){
              const {item,value,category,fast,slow}=row;
              const button=add(body,'button','atlas-line atlas-row '+(category==='样本不足'?'no_data':item.status));
              button.type='button';button.dataset.objective=item.title;button.dataset.atlasFocus='row:'+item.title;
              button.setAttribute('aria-controls',aside.id);
              const name=add(button,'span','atlas-name',shortNames[item.title]||item.title);
              name.title=item.title+' · '+category;
              if(row===highlighted)add(name,'small','','本次告警');
              else if(category==='预算告急')add(name,'small','',category);
              add(button,'strong','',value);
              add(button,'span','',item.targetPercent+'%');
              const budget=item.errorBudget?.remainingPercent;
              add(button,'span','compare-budget',Number.isFinite(budget)?budget.toFixed(1)+'%':'—');
              add(button,'span','atlas-slow',burn(slow));
              const recent=add(button,'span','atlas-recent'+(fast>1?' over':''));
              if(fast!==null)meter(recent,fast,scale,1);
              add(recent,'span','',burn(fast));
              button.setAttribute('aria-label',[item.title,category,'28 天达标率 '+value,'目标 '+item.targetPercent+'%','近一小时 '+burn(fast)].join('，'));
              button.onclick=()=>choose(item.title);
              button.onkeydown=e=>{
                if(!['ArrowUp','ArrowDown'].includes(e.key))return;
                e.preventDefault();e.stopPropagation();
                const next=e.key==='ArrowUp'?button.previousElementSibling:button.nextElementSibling;
                if(next){next.focus();next.click()}
              };
              if(!panels.has(item.title))panels.set(item.title,detail(row));
            }
            choose(visible.some(r=>r.item.title===chosen)?chosen:visible[0].item.title);
          }
          for(const label of tabs){
            const total=rows.filter(r=>label==='全部'||label===r.category).length;
            if(!total)continue;
            const tab=add(group,'button','',label+'  '+total);
            tab.type='button';tab.dataset.filter=label;tab.dataset.atlasFocus='filter:'+label;
            tab.onclick=()=>{filter=label;draw()};
          }
          order.onchange=()=>{sort=order.value;draw()};
          const previous=filter;filter='全部';draw();
          if(rows.some(r=>r.category===previous)){filter=previous;draw()}
          root.replaceChildren(region);
          if(focus)Array.from(root.querySelectorAll('[data-atlas-focus]')).find(el=>el.dataset.atlasFocus===focus)?.focus({preventScroll:true});
        }
        const renderCards=renderServiceLevels;
        renderServiceLevels=function(){
          const root=$('serviceLevelContent');
          if(!root)return renderCards();
          const focus=root.contains(document.activeElement)?document.activeElement.dataset.atlasFocus:null;
          const open=new Set(Array.from(root.querySelectorAll('details[open]'),d=>d.dataset.objectiveKey).filter(Boolean));
          const selected=document.activeElement?.parentElement?.dataset.objectiveKey;
          renderCards();
          const data=state.overview?.serviceLevels,items=data?.objectives;
          const cards=Array.from(root.querySelectorAll('.slo-card'));
          if(!Array.isArray(items)||!cards.length||items.length!==cards.length)return;
          const named=new Map(items.map(o=>[o.title,o]));
          if(named.size!==items.length||cards.some(c=>!named.has(c.querySelector('h3')?.textContent)))return;
          const title=card=>card.querySelector('h3').textContent;
          const restore=(d,k)=>{
            d.dataset.objectiveKey=k;d.open=open.has(k);
            if(k===selected)queueMicrotask(()=>{if(d.isConnected&&state.view==='service-levels')d.querySelector('summary')?.focus({preventScroll:true})});
          };
          const stats=root.querySelector('.objective-stats');
          if(stats)restore(stats,'stats');
          const rest=root.querySelector('.priority-rest');
          if(rest)restore(rest,'rest');
          const hero=root.querySelector('.hero');
          if(hero&&stats){
            const old=hero.querySelector('.right');
            if(old)stats.appendChild(old);
            const status=hero.querySelector('.hero-title');
            const message=hero.querySelector('.hero-detail');
            const summary=data.summary;
            if(status&&message&&summary&&['healthy','noData','atRisk','slaBreached','exhausted','total'].every(k=>Number.isFinite(summary[k]))&&summary.total===items.length){
              const count=summary.slaBreached+summary.exhausted;
              status.textContent=[count&&count+' 项未达标',summary.atRisk&&summary.atRisk+' 项预算告急',
                summary.noData&&summary.noData+' 项样本不足',summary.healthy&&summary.healthy+' 项达标'].filter(Boolean).join(' · ');
              message.textContent='近 28 天 · 共 '+items.length+' 项';
            }
          }
          const measured=o=>o.status!=='no_data'&&Number.isFinite(o.compliancePercent)&&Number.isFinite(o.targetPercent);
          const rank=o=>o===state.highlightObjective?-1:({sla_breached:0,budget_exhausted:0,at_risk:1,no_data:2,healthy:3}[o.status]??2);
          const gap=o=>measured(o)?o.targetPercent-o.compliancePercent:0;
          const shortNames={'登录基础设施可靠性':'账号登录与注册','工具调用成功率':'工具调用','AI 首字延迟（TTFT）':'AI 首字响应','AI 对话成功率':'AI 对话','托管 Agent 网关可用性':'托管网关可用性','托管 Agent 网关响应效率':'托管网关响应'};
          for(const grid of root.querySelectorAll('.slo-grid')){
            const rows=cards.filter(c=>c.parentElement===grid);
            if(!rows.length)continue;
            rows.sort((a,b)=>{
              const x=named.get(title(a)),y=named.get(title(b));
              return rank(x)-rank(y)||gap(y)-gap(x);
            });
            grid.classList.add('comparison');
            const head=add(grid,'div','compare-line compare-head');
            for(const label of ['服务','实际达标率','目标','差距（百分点）','预算剩余',''])add(head,'span','',label);
            for(const card of rows){
              const item=named.get(title(card)),key='row:'+item.title;
              const d=add(grid,'details','compare-item '+item.status);
              const summary=add(d,'summary','compare-line');
              const label=add(summary,'span','compare-name',shortNames[item.title]||item.title);
              const alert=item===state.highlightObjective;
              if(alert)add(label,'small','','本次告警');
              if(item.status==='at_risk')add(label,'small','','预算告急');
              if(item.status==='sla_breached')add(label,'small','compare-reference','低于 SLA 参考线');
              const a=add(summary,'strong','compare-actual');
              add(a,'span','compare-mobile','实际 ');
              add(a,'span','',measured(item)?item.compliancePercent.toFixed(3)+'%':'—');
              const target=add(summary,'span','compare-target');
              add(target,'span','compare-mobile','目标 ');
              add(target,'span','',Number.isFinite(item.targetPercent)?item.targetPercent+'%':'—');
              const delta=gap(item),n=Math.abs(delta);
              const diff=add(summary,'span','compare-gap',measured(item)?(n===0?'正好达标':(delta>0?'低 ':'高 ')+(n<0.001?'不足 0.001':Number(n.toFixed(3)))):(item.status==='no_data'?'样本不足':'待确认'));
              if(measured(item)&&n)add(diff,'span','compare-mobile',' 个百分点');
              const budget=item.errorBudget?.remainingPercent;
              const amount=add(summary,'span','compare-budget');
              add(amount,'span','compare-mobile','预算剩余 ');
              add(amount,'span','',Number.isFinite(budget)?budget.toFixed(1)+'%':'—');
              add(summary,'span','compare-chevron','›').setAttribute('aria-hidden','true');
              d.appendChild(card);
              restore(d,key);
              if(alert&&root.dataset.focusObjective!==item.title)d.open=true;
              const source=card.querySelector('.slo-definition');
              if(source)restore(source,'source:'+item.title);
            }
          }
          if(wide.matches&&!opsTenantMode&&!opsMemberMode&&data.policy?.windowDays===28&&data.policy.fastWindowMinutes===60&&data.policy.slowWindowMinutes===360){
            displayObjectives(root,data,shortNames,focus);
          }
          root.dataset.focusObjective=state.highlightObjective?.title||'';
        };
      }
`;
