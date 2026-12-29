// Keep inputs, status regions and action handlers mounted across density and route changes.
export const SIMPLIFY_SCRIPT = `
      function installPageHierarchy(){
        const main=$('mainContent');
        if(!main)return;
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
