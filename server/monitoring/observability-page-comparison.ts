// The full diagnostic card stays in place, including evidence, source and owner.
// Map by exact objective title only when unique. Incomplete snapshots retain the native view.
export const COMPARISON_SCRIPT = `
      function installServiceComparison(){
        if(typeof renderServiceLevels!=='function')return;
        const renderCards=renderServiceLevels;
        renderServiceLevels=function(){
          const root=$('serviceLevelContent');
          if(!root)return renderCards();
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
          root.dataset.focusObjective=state.highlightObjective?.title||'';
        };
      }
`;
