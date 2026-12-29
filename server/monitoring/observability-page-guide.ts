export const OPS_OBSERVABILITY_GUIDE_STYLE = `
  #workbenchGuideIntro{display:none;align-items:baseline;gap:6px 10px;flex-wrap:wrap;margin-top:6px;font-size:12px;color:var(--muted)}
  body[data-restraint-view="overview"]:not(.auth-gate) #workbenchGuideIntro:not([hidden]){display:flex}
  #workbenchGuideIntro .btn{min-height:32px;padding:3px 9px;color:var(--text)}
  #tourCard{box-sizing:border-box;width:min(620px,calc(100% - 24px));max-height:calc(100dvh - 32px);margin:auto;padding:20px;border:1px solid var(--line);border-radius:14px;background:var(--panel);color:var(--text);overflow:auto;overscroll-behavior:contain;box-shadow:var(--shadow)}
  #tourCard::backdrop{background:#10131b99}
  #tourCard h2{margin:0;font-size:20px}
  #tourCard p{margin:7px 0 12px;line-height:1.55}
  #tourCard .btn{min-height:40px;white-space:normal}
  .workbench-guide-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
  .workbench-guide-tasks{display:grid;gap:6px;padding:0;margin:12px 0;list-style:none}
  .workbench-guide-task{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:6px 12px;padding:8px 0;border-bottom:1px solid var(--line)}
  .workbench-guide-note{color:var(--muted);font-size:13px}
  .workbench-guide-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:14px}
  .workbench-guide-sample{background:var(--panel2);border:1px solid var(--line);border-radius:9px;padding:12px;min-width:0;overflow-wrap:anywhere}
  .workbench-guide-sample .token-budget-note{margin-bottom:0}
  .workbench-guide-window{font-size:13px;color:var(--muted);overflow-wrap:anywhere}
  .workbench-term{padding-top:4px;font-size:12px;color:var(--muted)}
  .workbench-term summary{cursor:pointer;width:fit-content;max-width:100%;color:var(--muted)}
  .workbench-term p{margin:5px 0 0;line-height:1.55;overflow-wrap:anywhere}
  @media(max-width:420px){#tourCard{padding:14px}.workbench-guide-task{grid-template-columns:minmax(0,1fr) auto}.workbench-guide-task .btn{min-width:72px}}
`;

export const OPS_OBSERVABILITY_GUIDE_SCRIPT = String.raw`
        const guideTerms={
          threshold:['阈值是什么？','阈值是规则用来判断是否异常的界线。部分规则还要求达到最低样本量或连续多次越线。'],
          samples:['样本不足是什么意思？','样本是参与计算的记录。数量低于规则要求时，比例仍可参考，但这个时点不参与该规则的告警评估。'],
          run:['Run 是什么？','一次任务执行就是一个 Run。先看结果、耗时和异常步骤，再展开调用瀑布查看执行过程。']
        };
        const guideButton=document.getElementById('startWorkbenchTour');
        let intro=null;

        function guideAvailable(){
          return !document.body.classList.contains('auth-gate')&&!obsScopeBlocked&&
            Boolean(state.overview||obsAuthState.me?.user);
        }
        function addGuideTerm(root,term){
          if(!root)return;
          const [question,answer]=guideTerms[term];
          const help=add(root,'details','workbench-term');
          add(help,'summary','',question);
          add(help,'p','',answer);
          return help;
        }
        function guideDirectoryPath(route){
          if(!document.getElementById('calmRail')||opsTenantMode||opsMemberMode)return '';
          return ({overview:'总览','alerts/center':'告警中心','traces/runs':'全部工具 → 排查问题 → 链路追踪',
            'signals/logs':'全部工具 → 排查问题 → 应用日志','devices/list':'全部工具 → 服务与设备 → 设备清单',
            'collection/tasks':'全部工具 → 数据采集 → 采集任务'})[route]||'';
        }
        function guideAction(parent,label,action,primary=false){
          const button=add(parent,'button',primary?'btn primary':'btn',label);
          button.type='button';
          button.addEventListener('click',action);
          return button;
        }
        function openWorkbenchGuide(){
          if(!guideAvailable()||document.getElementById('tourCard'))return;
          const card=make('dialog');card.id='tourCard';
          card.setAttribute('role','dialog');
          card.setAttribute('aria-labelledby','workbenchGuideTitle');
          const peakAt='2026-01-15T06:00:00Z';
          const practice={
            objectId:'service/demo-assistant',windowMinutes:120,warningThreshold:70000,criticalThreshold:100000,
            points:[
              {at:'2026-01-15T05:00:00Z',totalTokens:42000},
              {at:'2026-01-15T05:30:00Z',totalTokens:58000},
              {at:peakAt,totalTokens:126000},
              {at:'2026-01-15T06:30:00Z',totalTokens:81000}
            ]
          };
          const windowText=practice.objectId+' · '+when('2026-01-15T04:00:00Z')+' → '+when(peakAt);
          let returned=false;
          function finish(){
            card.close();
            card.remove();
          }
          function goTo(route){
            if(!guideAvailable())return finish();
            finish();
            document.querySelector('.mobile-expanded .mobile-more-toggle')?.click();
            setView(route);
            document.getElementById('mainContent')?.focus();
          }
          function render(step,focus=true){
            const titles={tasks:'使用指南',overview:'在总览找到异常',evidence:'查看峰值证据',run:'查看一次运行'};
            card.replaceChildren();
            const head=add(card,'div','workbench-guide-head');
            const title=add(head,'h2','',titles[step]);
            title.id='workbenchGuideTitle';
            title.tabIndex=-1;
            guideAction(head,'关闭指南',finish);
            if(step==='tasks'){
              const tasks=add(card,'ul','workbench-guide-tasks');
              const destinations=[['看异常','待处置告警和异常趋势','overview','打开总览']];
              if(!opsTenantMode&&!opsMemberMode)destinations.push(
                ['查日志','按应用和时间找错误','signals/logs','打开日志查询'],
                ['查 Run','按运行查结果和失败步骤','traces/runs','打开链路追踪']
              );
              for(const [name,description,route,label] of destinations){
                const row=add(tasks,'li','workbench-guide-task');
                const copy=add(row,'div');
                add(copy,'strong','',name);
                add(copy,'div','workbench-guide-note',guideDirectoryPath(route)||description);
                guideAction(row,label,()=>goTo(route));
              }
              const actions=add(card,'div','workbench-guide-actions');
              guideAction(actions,'开始只读练习',()=>{returned=false;render('overview')},true);
              add(actions,'span','workbench-guide-note','用演示告警练习找证据和返回。');
            }else{
              add(card,'p','workbench-guide-note','演示数据 · 只读练习');
              const sample=add(card,'div','workbench-guide-sample');
              const actions=add(card,'div','workbench-guide-actions');
              if(step==='overview'){
                add(sample,'strong','','Token 消耗超预算');
                add(sample,'p','','点击图上最高点，查看当时的应用和时间范围。');
                renderTokenBudgetChart(sample,practice,()=>render('evidence'));
                addGuideTerm(sample,'threshold');
                guideAction(actions,'查看演示峰值',()=>render('evidence'),true);
              }else{
                add(sample,'p','workbench-guide-window',windowText).id='workbenchPracticeWindow';
                if(step==='evidence'){
                  add(sample,'strong','','已选峰值 · 126,000 tokens');
                  if(returned)add(sample,'p','workbench-guide-note','已恢复原峰值和时间窗口。').setAttribute('role','status');
                  add(sample,'p','',returned?'你已完成从异常到 Run 的证据查找。':'严重阈值为 100,000 tokens。打开贡献最大的 Run，查看它的结果。');
                  if(returned)guideAction(actions,'完成练习',()=>render('tasks'),true);
                  guideAction(actions,'查看 Run',()=>render('run'),!returned);
                }else{
                  add(sample,'strong','','演示 Run · run-demo-token');
                  add(sample,'p','','部分完成 · 24 秒 · 消耗 82,000 tokens');
                  add(sample,'p','','异常步骤：模型请求超时。');
                  addGuideTerm(sample,'run');
                  guideAction(actions,'返回告警证据',()=>{returned=true;render('evidence')},true);
                }
              }
              guideAction(actions,'返回指南',()=>render('tasks'));
            }
            if(focus)title.focus();
          }
          card.addEventListener('cancel',event=>{event.preventDefault();finish()});
          document.body.appendChild(card);
          render('tasks',false);
          card.showModal();
          card.querySelector('h2')?.focus();
        }

        guideButton?.addEventListener('click',openWorkbenchGuide);
        const pageCopy=document.querySelector('.page-head-copy');
        if(pageCopy){
          intro=add(pageCopy,'div');intro.id='workbenchGuideIntro';intro.hidden=true;
          guideAction(intro,'新手入门',openWorkbenchGuide).setAttribute('aria-haspopup','dialog');
          add(intro,'span','','从一个告警练习查看证据');
        }
        if(typeof renderOverview==='function'){
          const render=renderOverview;
          renderOverview=function(){
            const result=render.apply(this,arguments);
            if(intro)intro.hidden=!guideAvailable();
            return result;
          };
        }
        if(typeof renderTokenBudgetChart==='function'){
          const render=renderTokenBudgetChart;
          renderTokenBudgetChart=function(root){
            const result=render.apply(this,arguments);
            if(!root.closest('#tourCard'))addGuideTerm(root,'threshold');
            return result;
          };
        }
        if(typeof renderSkillHitEvidence==='function'){
          const render=renderSkillHitEvidence;
          renderSkillHitEvidence=function(root){
            const heading=render.apply(this,arguments);
            const help=addGuideTerm(root,'samples');
            root.querySelector('.token-budget-legend')?.after(help);
            return heading;
          };
        }
        if(typeof renderTraceDetailHeader==='function'){
          const render=renderTraceDetailHeader;
          renderTraceDetailHeader=function(root){
            render.apply(this,arguments);
            const title=root.querySelector('#nativeTraceDetailTitle');
            addGuideTerm(title?.parentElement,'run');
          };
        }
`;
