/** The overview and alert drawer use the same rolling-window evidence. */
export const OPS_OBSERVABILITY_TOKEN_BUDGET_STYLE = `
    body.ops-observability[data-restraint-view="overview"] #incidentCount{display:none}
    body.ops-observability[data-restraint-view="overview"] .page-head-copy{flex:1 1 auto;min-width:0}
    body.ops-observability[data-restraint-view="overview"] .page-head-actions{max-width:100%}
    body.ops-observability .overview-primary>.overview-status-inline{padding:8px 12px;margin:0;border-radius:8px;gap:8px}
    body.ops-observability .overview-status-inline .hero-icon{width:24px;height:24px;font-size:13px}
    body.ops-observability .overview-primary .overview-status-inline .hero-title{font-size:13px}
    body.ops-observability .overview-status-inline .hero-detail{font-size:12px}
    .overview-token-budget{min-width:0;margin:0 0 6px;padding:14px 16px 12px;border:1px solid var(--line);border-radius:10px;background:var(--panel2,var(--c2))}
    .token-budget-head,.token-budget-facts,.token-budget-time-axis{display:flex;align-items:baseline;justify-content:space-between;gap:8px 16px;flex-wrap:wrap}
    .token-budget-head strong{font-size:14px;color:var(--text)}
    .token-budget-head span,.token-budget-note,.token-budget-time-axis,.token-budget-legend{font-size:12px;color:var(--muted);line-height:1.5;overflow-wrap:anywhere}
    .token-budget-facts{justify-content:flex-start;font-size:12px;color:var(--muted);margin:6px 0 10px}
    .token-budget-facts strong{font-variant-numeric:tabular-nums;color:var(--text)}
    .token-budget-chart{display:grid;grid-template-columns:3.6rem minmax(0,1fr);gap:4px 10px;margin:8px 0}
    .token-budget-y-axis{display:flex;flex-direction:column;justify-content:space-between;align-items:flex-end;color:var(--muted);font-size:11px;white-space:nowrap;font-variant-numeric:tabular-nums}
    .token-budget-plot{position:relative;min-width:0;height:116px;margin:5px 22px 5px 5px;color:var(--accent,var(--blue))}
    .token-budget-plot svg{width:100%;height:100%;overflow:visible;display:block}
    .token-budget-grid{stroke:var(--line);stroke-width:1}
    .token-budget-warning{stroke:var(--orange);stroke-width:1.5;stroke-dasharray:5 4}
    .token-budget-critical{stroke:var(--red);stroke-width:1.5;stroke-dasharray:5 4}
    .token-budget-series{stroke:currentColor;stroke-width:2.5;fill:none;stroke-linecap:round;stroke-linejoin:round}
    .token-budget-peak{position:absolute;left:var(--point-x);top:var(--point-y);transform:translate(-50%,-50%);width:44px;height:44px;display:grid;place-items:center;border:0;background:transparent;border-radius:50%;cursor:pointer;color:var(--accent,var(--blue))}
    .token-budget-peak:before{content:'';width:12px;height:12px;border:2px solid var(--c2);background:currentColor;border-radius:50%;box-shadow:0 0 0 1px currentColor}
    button.token-budget-peak:hover,button.token-budget-peak:focus-visible{outline:2px solid currentColor;outline-offset:-6px}
    span.token-budget-peak{pointer-events:none}
    .token-budget-time-axis{grid-column:2;flex-wrap:nowrap;padding-right:12px;font-size:11px;font-variant-numeric:tabular-nums}
    .token-budget-time-axis span:last-child{text-align:right}
    .token-budget-legend{display:flex;align-items:center;flex-wrap:wrap;gap:4px 14px}
    .token-budget-legend span{display:inline-flex;align-items:center;gap:5px}
    .token-budget-legend i{display:inline-block;width:14px;border-top:2px dashed var(--orange)}
    .token-budget-legend .critical i{border-color:var(--red)}
    .token-budget-note{margin:6px 0 0}
    .token-budget-link{margin-top:8px}
    .token-budget-window{margin:14px 0 8px;padding:10px 12px;background:var(--panel2,var(--c2));border:1px solid var(--line);border-radius:8px}
    .token-budget-runs{margin:0;padding:0;list-style:none}
    .token-budget-runs li{display:flex;align-items:center;justify-content:space-between;gap:6px 14px;flex-wrap:wrap;padding:10px 0;border-bottom:1px solid var(--line)}
    .token-budget-runs li:last-child{border-bottom:0}
    .token-budget-run-meta{min-width:0;overflow-wrap:anywhere;font-size:12px}
    .token-budget-run-meta span{display:block;margin-top:3px;color:var(--muted);font-variant-numeric:tabular-nums}
    @media(max-width:640px){
      body.ops-observability[data-restraint-view="overview"] .page-head-copy{flex:none}
      .overview-token-budget{padding:12px}
      .token-budget-chart{grid-template-columns:3rem minmax(0,1fr);column-gap:7px}
      .token-budget-y-axis,.token-budget-time-axis{font-size:10px}
      .token-budget-plot{height:96px}
    }
`;

export const OPS_OBSERVABILITY_TOKEN_BUDGET_SCRIPT = `
      const tokenBudgetNumber=new Intl.NumberFormat('zh-CN');
      const tokenBudgetAxisNumber=new Intl.NumberFormat('zh-CN',{notation:'compact',maximumFractionDigits:1});
      const tokenBudgetTick=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
      function tokenBudgetQuery(at,options={}){
        const params=new URLSearchParams({view:'token-budget',hours:String(options.hours||24)});
        if(at!=null)params.set('at',at);
        if(options.point)params.set('point',options.point);
        if(options.summary)params.set('summary','1');
        return '?'+params.toString()+adminTenantQuery();
      }
      function tokenBudgetError(error){
        if(error.message==='invalid_token_budget_point')return '此时点已超出可查范围，请返回总览选择新的时点。';
        if(error.message==='token_budget_evidence_not_found')return '没有可用的 Token 评估或历史证据。';
        if(error.status===401||error.status===403)return '当前身份无法读取 Token 告警证据。';
        return '暂时无法读取 Token 数据，请重试。';
      }
      function overviewTokenBudgetDefinition(){
        if(!alertEvidenceCanOpenEvent()||state.overview?.tenantScope)return null;
        return state.config?.definitions?.find(def=>def.key==='llm-token-budget')||null;
      }
      let overviewTokenBudgetRead=null;
      function loadOverviewTokenBudget(retry=false){
        const root=$('overviewTokenBudget');
        const def=overviewTokenBudgetDefinition();
        if(!root||!def||state.view!=='overview')return;
        const scope=alertEvidenceIdentityContext();
        const hours=Number(state.overviewHours)||24;
        const checkedAt=state.overview?.checks?.find(check=>check.key===def.key)?.checkedAt||state.overview?.alerting?.lastCheckedAt;
        const key=JSON.stringify([scope,hours,checkedAt]);
        if(root.tokenBudgetKey===key&&!retry)return;
        root.tokenBudgetKey=key;
        root.replaceChildren();
        const previous=overviewTokenBudgetRead;
        if(!retry&&previous?.scope===scope&&previous.hours===hours&&previous.budget){
          renderTokenBudgetChart(root,previous.budget,point=>openAlertDetail(def,null,{hours,point,peak:true}));
          if(previous.key!==key)add(root,'p','token-budget-note','正在更新 · 当前显示上次趋势').setAttribute('role','status');
        }else{
          add(root,'p','token-budget-note','正在读取 Token 消耗趋势…').setAttribute('role','status');
        }
        if(retry||!overviewTokenBudgetRead||overviewTokenBudgetRead.key!==key){
          overviewTokenBudgetRead={key,scope,hours,promise:request('/api/ops/observability/alerts/llm-token-budget/evidence'+tokenBudgetQuery(null,{hours,summary:true}))};
        }
        const read=overviewTokenBudgetRead;
        const current=()=>root.isConnected&&root.tokenBudgetKey===key&&alertEvidenceIdentityContext()===scope&&(Number(state.overviewHours)||24)===hours;
        read.promise.then(result=>{
          if(!current())return;
          read.budget=result.tokenBudget;
          const peakFocused=root.querySelector('.token-budget-peak')===document.activeElement;
          root.replaceChildren();
          if(!result.tokenBudget){add(root,'p','token-budget-note','暂无可用的 Token 消耗趋势。');return}
          renderTokenBudgetChart(root,result.tokenBudget,point=>openAlertDetail(def,null,{hours,point,peak:true}));
          if(peakFocused)root.querySelector('button.token-budget-peak')?.focus({preventScroll:true});
        }).catch(error=>{
          if(!current())return;
          root.replaceChildren();
          add(root,'p','token-budget-note',tokenBudgetError(error)).setAttribute('role','status');
          const button=add(root,'button','btn token-budget-link','重试读取趋势');button.type='button';
          button.addEventListener('click',()=>loadOverviewTokenBudget(true));
        });
      }
      function tokenBudgetSvg(root,tag,attributes){
        const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
        Object.entries(attributes).forEach(([name,value])=>node.setAttribute(name,String(value)));
        root.appendChild(node);return node;
      }
      function renderTokenBudgetChart(root,budget,openPoint,selectedAt){
        const head=add(root,'div','token-budget-head');
        add(head,'strong','','Token 消耗趋势');
        const minutes=budget.windowMinutes;
        add(head,'span','',budget.objectId+' · 滚动 '+(minutes%60===0?minutes/60+' 小时':minutes+' 分钟'));
        const points=(Array.isArray(budget.points)?budget.points:[]).filter(point=>Number.isFinite(Date.parse(point.at)));
        const available=points.filter(point=>Number.isFinite(point.totalTokens));
        if(!available.length){
          add(root,'p','token-budget-note','所选时段暂无留存 Run 样本，无法绘制趋势。').setAttribute('role','status');
          return;
        }
        const peak=available.reduce((best,point)=>point.totalTokens>=best.totalTokens?point:best);
        const first=points[0],last=points[points.length-1];
        const start=Date.parse(first.at),duration=Date.parse(last.at)-start;
        const warning=budget.warningThreshold,critical=budget.criticalThreshold;
        const maxValue=Math.max(peak.totalTokens,warning,critical,1);
        const halfStep=Math.pow(10,Math.floor(Math.log10(maxValue)));
        const top=Math.ceil(maxValue/(halfStep/2))*(halfStep/2);
        const x=point=>duration?(Date.parse(point.at)-start)/duration*100:50;
        const y=value=>100-value/top*100;
        const facts=add(root,'div','token-budget-facts');
        const latest=add(facts,'span','','末点 ');
        add(latest,'strong','',last.totalTokens==null?'暂无样本':tokenBudgetNumber.format(last.totalTokens));
        const peakLabel=add(facts,'span','','采样峰值 ');
        add(peakLabel,'strong','',tokenBudgetNumber.format(peak.totalTokens)+' · '+tokenBudgetTick.format(new Date(peak.at)));
        const chart=add(root,'div','token-budget-chart');
        const axis=add(chart,'div','token-budget-y-axis');axis.setAttribute('aria-hidden','true');
        [top,top/2,0].forEach(value=>add(axis,'span','',tokenBudgetAxisNumber.format(value)));
        const plot=add(chart,'div','token-budget-plot');
        const svg=tokenBudgetSvg(plot,'svg',{viewBox:'0 0 100 100',preserveAspectRatio:'none','aria-hidden':'true'});
        const line=(height,cls)=>tokenBudgetSvg(svg,'line',{x1:0,x2:100,y1:height,y2:height,class:cls,'vector-effect':'non-scaling-stroke'});
        [0,50,100].forEach(height=>line(height,'token-budget-grid'));
        line(y(warning),'token-budget-warning');line(y(critical),'token-budget-critical');
        let path='',draw=false;
        points.forEach(point=>{
          if(!Number.isFinite(point.totalTokens)){draw=false;return}
          path+=(draw?' L ':' M ')+x(point)+' '+y(point.totalTokens);
          draw=true;
        });
        tokenBudgetSvg(svg,'path',{d:path,class:'token-budget-series','vector-effect':'non-scaling-stroke'});
        points.forEach((point,index)=>{
          if(point!==peak&&Number.isFinite(point.totalTokens)&&!Number.isFinite(points[index-1]?.totalTokens)&&!Number.isFinite(points[index+1]?.totalTokens)){
            const px=x(point),py=y(point.totalTokens);
            tokenBudgetSvg(svg,'path',{d:'M '+(px-.35)+' '+py+' h .7',class:'token-budget-series','vector-effect':'non-scaling-stroke'});
          }
        });
        if(openPoint&&selectedAt!==peak.at){
          const peakButton=add(plot,'button','token-budget-peak');peakButton.type='button';
          peakButton.style.setProperty('--point-x',x(peak)+'%');peakButton.style.setProperty('--point-y',y(peak.totalTokens)+'%');
          peakButton.title='查看峰值证据 · '+when(peak.at);
          peakButton.setAttribute('aria-label','查看峰值证据 '+when(peak.at)+'，'+tokenBudgetNumber.format(peak.totalTokens)+' tokens');
          peakButton.addEventListener('click',()=>openPoint(peak.at));
          add(peakLabel,'span','',' · 点峰值查看证据');
        }else{
          const marker=add(plot,'span','token-budget-peak');
          marker.style.setProperty('--point-x',x(peak)+'%');marker.style.setProperty('--point-y',y(peak.totalTokens)+'%');
          marker.setAttribute('aria-hidden','true');
        }
        const timeAxis=add(chart,'div','token-budget-time-axis');
        add(timeAxis,'span','',tokenBudgetTick.format(new Date(first.at)));if(duration)add(timeAxis,'span','',tokenBudgetTick.format(new Date(last.at)));
        const legend=add(root,'div','token-budget-legend');
        [['warning','预警',warning],['critical','严重',critical]].forEach(([cls,label,value])=>{
          const item=add(legend,'span',cls);add(item,'i').setAttribute('aria-hidden','true');add(item,'b','',label+' '+tokenBudgetNumber.format(value));
        });
        const crossing=(threshold,label)=>{
          const over=available.find(point=>point.totalTokens>=threshold);
          if(!over)return '采样点均低于'+label;
          return over===available[0]?'首个有样本时点已超'+label:'图中最早超'+label+' '+tokenBudgetTick.format(new Date(over.at));
        };
        add(root,'p','token-budget-note',['按留存 Run 回算',budget.thresholdSource==='latest-evaluation'?'最近评估阈值':'当前配置阈值',crossing(warning,'预警'),crossing(critical,'严重')].join(' · '));
      }
      function renderTokenBudgetEvidence(root,budget,options,loadPoint,returnToEvidence){
        renderTokenBudgetChart(root,budget,loadPoint,options.point||budget.selected?.at);
        const selected=budget.selected;
        if(!selected)return;
        const window=add(root,'div','token-budget-window');
        add(window,'strong','',options.peak?'峰值窗口':'证据窗口');
        add(window,'p','token-budget-note',budget.objectId+' · '+when(selected.windowStart)+' → '+when(selected.windowEnd));
        add(window,'p','token-budget-note',selected.totalTokens==null?'此窗口暂无留存 Run 样本。':tokenBudgetNumber.format(selected.totalTokens)+' tokens · '+tokenBudgetNumber.format(selected.runCount)+' 个 Run');
        if(selected.at===budget.asOf&&Number.isFinite(budget.evaluatedTokens)){
          add(window,'p','token-budget-note','评估器记录 '+tokenBudgetNumber.format(budget.evaluatedTokens)+' tokens · '+tokenBudgetNumber.format(budget.evaluatedRunCount)+' 个 Run');
        }
        const runs=Array.isArray(selected.topRuns)?selected.topRuns:[];
        if(!runs.length){
          if(selected.runCount>0)add(root,'p','token-budget-note',budget.contributorsAvailable===false?'当前无法读取贡献 Run。':'此窗口暂无可定位的贡献 Run。');
          return;
        }
        add(root,'h4','','Token 贡献最大的 Run');
        const list=add(root,'ol','token-budget-runs');
        runs.forEach(run=>{
          const row=add(list,'li');
          const meta=add(row,'div','token-budget-run-meta');
          add(meta,'strong','',run.runRef||'Run 未关联');
          add(meta,'span','',when(run.startedAt)+' · '+tokenBudgetNumber.format(run.tokens)+' tokens');
          if(!run.locator||typeof openAlertRunDrilldown!=='function'){add(row,'span','token-budget-note','链路不可定位');return}
          const button=add(row,'button','btn','查看 Run');button.type='button';
          button.setAttribute('aria-label','查看 Run '+run.runRef);
          button.addEventListener('click',()=>{
            if(!openAlertRunDrilldown({objectId:budget.objectId,windowStart:selected.windowStart,windowEnd:selected.windowEnd},run,returnToEvidence))toast('无法打开此 Run，请重新读取告警证据。',false);
          });
        });
      }
`;
