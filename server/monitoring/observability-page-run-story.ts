/** Summarise only bound, visible steps. Offsets are relative to a fragment, not a global clock. */
export const OPS_RUN_STORY = String.raw`
      function renderRunStory(root,detail,waterfall){
        const run=detail.run||{}, coverage=detail.coverage||{};
        const failed=traceRunFailed(run.outcome);
        const groups=waterfall.groups.filter(group=>group.rows.length);
        const records=groups.flatMap(group=>group.rows);
        const issue=waterfall.issues.find(item=>item.tone==='critical'&&!item.hasIssueChild)
          ||waterfall.issues[0];
        const limited=coverage.state!=='complete'||coverage.truncated||coverage.spanCount>records.length||traceList(coverage.missingSegments).length>0||
          traceList(detail.traces).some(group=>traceList(group.integrity).length>0);
        const story=add(root,'section','run-story');
        const title=add(story,'h4','','任务执行过程');
        const lead=add(story,'p','run-lead');
        if(typeof runLogWindow==='function'&&typeof prepareRunLogWindow==='function'&&
            !document.querySelector('.guide-coaching:not([hidden])')){
          const context=runLogWindow(detail);
          if(context){
            if(typeof openTaskLogs==='function'){
              const diagnose=add(story,'button','btn primary',failed||run.outcome==='completed_partial'?'排查本次任务':'查看本任务日志');
              diagnose.type='button';
              diagnose.title='按任务编号和链路关联日志';
              diagnose.addEventListener('click',()=>{
                if(state.traceDetailData!==detail||!prepareRunLogWindow({...context,linked:true}))return;
                openTaskLogs();
              });
            }
            const link=add(story,'button','btn','按任务时间查日志');link.type='button';
            link.title='查看同一时段的日志，可能包含其他任务';
            link.addEventListener('click',()=>{
              if(state.traceDetailData!==detail||!prepareRunLogWindow(context))return;
              if(typeof openTaskLogs==='function')openTaskLogs();
              else{closeRunObservability();setView('signals/logs')}
            });
          }
        }
        if(!records.length){
          lead.textContent='链路中没有可核实的执行步骤。'+(failed&&story.querySelector?.('button.btn.primary')?'点「排查本次任务」，按任务编号核对执行记录、失败回执和日志。':'请查看下方的链路覆盖说明。');
          return;
        }
        const duration=item=>Number.isFinite(item.span.durationMs)&&item.span.durationMs>=0?item.span.durationMs:null;
        const longest=records.reduce((a,b)=>(duration(b)??-1)>(duration(a)??-1)?b:a);
        const anchor=issue||longest;
        const group=groups.find(group=>group.rows.some(item=>item.row===anchor.row))||groups[0];
        const focus=group.rows.findIndex(item=>item.row===issue?.row);
        const start=Math.max(0,Math.min(group.rows.findIndex(item=>item.row===anchor.row)-1,group.rows.length-4));
        const visible=group.rows.slice(start,start+4);
        const plain=item=>{
          const name=item.name.toLowerCase();
          if(/(?:^|[._:/ -])(llm|chat_completion|chat.completions|model_call|model_request)(?:$|[._:/ -])/.test(name))return '调用模型';
          if(/(?:^|[._:/ -])(tool|tool_call|execute_tool)(?:$|[._:/ -])/.test(name))return '执行工具';
          if(/(?:^|[._:/ -])(retrieval|retrieve)(?:$|[._:/ -])/.test(name))return '检索资料';
          if(/(?:^|[._:/ -])(handoff|delegate)(?:$|[._:/ -])/.test(name))return '转交任务';
          if(name==='reply')return '返回回复';
          return item.name==='未命名 span'?'未命名步骤':item.name;
        };
        title.textContent='任务执行过程 · '+(visible.length<records.length?'节选 '+visible.length+' / '+records.length:'共 '+records.length)+' 步';
        const picked=focus>=0?group.rows[focus]:null;
        if(picked){
          const result=traceSpanOutcomeLabel(picked.span);
          lead.textContent=(run.outcome==='completed'?'任务已完成，但有步骤异常。':'')+'先看'+(records.length>1?'第 '+(focus+1)+' 步':'')+'“'+plain(picked)+'”'+(records.length>1?'':'这一步')+'（'+result+'）。'+
            (picked.span.outcome==='timeout'?'按发生时间核对响应耗时和上游日志。':picked.span.outcome==='denied'?'请核对访问范围。':'对照前后步骤和错误记录，确认异常来自哪里。');
        }else if(failed)lead.textContent='任务失败，但已有步骤没有记录明确的失败位置。请结合任务时间查看错误日志。';
        else lead.textContent=duration(longest)>0?'记录中用时最长的是“'+plain(longest)+'”，耗时 '+traceDuration(duration(longest))+'。步骤可能嵌套或同时进行。':'按片段内的起始时刻查看已记录的步骤。';
        const timeline=add(story,'ol','run-steps');
        visible.forEach((item,index)=>{
          const li=add(timeline,'li',item.tone);
          add(li,'span','run-order',String(start+index+1));
          const text=add(li,'div');
          const label=plain(item);
          add(text,'strong','',label);
          if(label!==item.name)add(text,'small','',item.name);
          const outcome=traceSpanOutcomeLabel(item.span);
          add(li,'span','run-step-outcome',outcome==='未知'?'结果未上报':outcome);
          add(li,'small','',duration(item)===null?'耗时未知':traceDuration(duration(item)));
        });
        const note=[groups.length>1?'展示片段 '+(groups.indexOf(group)+1)+' / '+groups.length+' 内的开始顺序':'按起始时刻排列',
          limited?'记录不完整，缺失处未推断':'',issue?'异常步骤是排查线索，原因仍需核实':''].filter(Boolean);
        add(story,'small','run-source',note.join(' · '));
        const actions=add(story,'div','run-actions');
        function control(label,key,action){
          const button=add(actions,'button','btn',label);button.type='button';button.dataset.traceFocusKey='detail:story:'+key;
          button.addEventListener('click',()=>{if(story.isConnected&&state.traceDetailData===detail)action()});
        }
        control('查看全部步骤','all',()=>waterfall.showAll());
        if(issue?.key)control('定位异常步骤','issue',()=>waterfall.showIssue(issue));
      }
`;
