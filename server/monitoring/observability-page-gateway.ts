export const OPS_OBSERVABILITY_GATEWAY_STYLE = `
  .gateway-workspace{display:grid;gap:16px}
  .gateway-workspace .gateway-panel{min-width:0;padding:18px}
  .gateway-panel h2{margin:0 0 12px;font-size:16px;color:var(--text)}
  .gateway-checks{list-style:none;margin:0;padding:0}
  .gateway-checks li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 16px;align-items:start;padding:12px 0;border-top:1px solid var(--line)}
  .gateway-checks p{margin:4px 0 0;color:var(--muted);overflow-wrap:anywhere}
  .gateway-checks .gateway-status{display:flex;gap:7px;align-items:center;white-space:nowrap}
  .gateway-checks time{color:var(--muted);font-size:12px}
  .gateway-checks .gateway-evidence{grid-column:1/-1;justify-self:start}
  .gateway-slo{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
  .gateway-slo article{min-width:0;border-top:1px solid var(--line);padding-top:12px}
  .gateway-slo h3{margin:0;color:var(--text);font-size:13px;font-weight:600}
  .gateway-slo strong{display:block;margin:7px 0;font-size:22px;font-variant-numeric:tabular-nums}
  .gateway-slo small{display:block;color:var(--muted);line-height:1.5}
  .gateway-panel>.btn{margin-top:14px}
  .gateway-traffic-caption{margin:6px 0 12px;color:var(--muted);font-size:12px;line-height:1.6}
  .gateway-route-list{list-style:none;padding:0;margin:0}
  .gateway-route-list li{display:grid;grid-template-columns:minmax(0,1fr) minmax(130px,.6fr);gap:4px 12px;padding:10px 0;border-top:1px solid var(--line);font-size:12px}
  .gateway-route-list strong{overflow-wrap:anywhere}
  .gateway-route-list small{grid-column:1/-1;color:var(--muted);line-height:1.4}
  @media(min-width:1050px){
    .gateway-workspace{grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}
    .gateway-traffic,.gateway-reliability{grid-column:1/-1}
  }
  @media(max-width:720px){.gateway-workspace .gateway-panel{padding:14px}.gateway-slo{grid-template-columns:1fr;gap:12px}}
`;

export const OPS_OBSERVABILITY_GATEWAY_HTML = `
    <section id="view-gateway" class="view hidden" aria-label="网关">
      <div class="module-switcher" role="tablist" aria-label="网关视图">
        <button class="module-switch-tab" type="button" role="tab" data-module-tab="gateway/overview" aria-selected="true">概况</button>
        <button class="module-switch-tab" type="button" role="tab" data-module-tab="gateway/model-pool" aria-selected="false">模型池</button>
      </div>
      <div class="view-module is-active" data-view-module="gateway/overview" role="tabpanel" aria-label="网关概况">
        <div id="gatewayOverviewContent" class="gateway-workspace"></div>
      </div>
      <div class="view-module" data-view-module="gateway/model-pool" role="tabpanel" aria-label="模型池" hidden>
        <div id="modelPoolContent"></div>
      </div>
    </section>`;

export const OPS_OBSERVABILITY_GATEWAY_SCRIPT = String.raw`
      const gatewayCheckGroups=[
        ['模型网关', [['gateway-request-quality','真实请求质量','gateway-traffic'],['agent-model-target-degraded','主备模型目标','incident'],['gateway-audit-freshness','审计采集心跳']]],
        ['OTLP 采集', [['otlp-collector-export-health','Collector 抓取与导出'],['otlp-trace-freshness','Trace 端到端入库']]],
        ['公网入口', [['public-health','入口健康'],['nginx-5xx-log','Nginx 5xx','incident'],['access-5xx-rate','访问日志 5xx 速率','incident'],['external-dns','异地 DNS'],['external-tls','异地 TLS']]],
      ];
      function gatewayPlatformAvailable(){return !opsTenantMode&&!opsMemberMode&&!adminTenantQuery()}
      function gatewayScopeNotice(root){
        OpsUI.state(root,{kind:'empty',title:'网关属于平台视图',hint:'切换到平台范围后查看。'});
      }
      function updateGatewayReadError(message){
        state.gatewayReadError=message;
        if(state.viewSource==='gateway/overview')renderGatewayOverview();
      }
      let gatewayTrafficRead=null;
      function renderGatewayTrafficRows(root,traffic){
        const rows=Array.isArray(traffic?.routes)?traffic.routes:[];
        if(!rows.length){add(root,'p','gateway-traffic-caption','此窗口没有可用的真实请求样本。');return}
        const total=rows.reduce((sum,row)=>sum+row.total,0),failed=rows.reduce((sum,row)=>sum+row.failed,0);
        add(root,'p','gateway-traffic-caption','来源 · 模型网关审计库。失败 '+fmt(failed)+' / '+fmt(total)+' 个有效已结束请求。'+(traffic.minSamples?'每条路由至少 '+fmt(traffic.minSamples)+' 个样本才单独参与告警。':'')+'各延迟指标按实际记录的样本统计。');
        const list=add(root,'ul','gateway-route-list');
        rows.forEach(row=>{
          const item=add(list,'li');
          add(item,'strong','',row.route);
          add(item,'span','','失败 '+fmt(row.failed)+' / '+fmt(row.total)+' · '+(100*row.failed/row.total).toFixed(1)+'%');
          const fallbackKnown=Number(row.fallbackObserved)>0;
          add(item,'small','',fallbackKnown
            ? '回退 '+fmt(row.fallbackRequests)+' / '+fmt(row.fallbackObserved)+'（'+(100*row.fallbackRequests/row.fallbackObserved).toFixed(1)+'%）· 回退后成功 '+fmt(row.fallbackSuccessful)+' · 记录覆盖 '+fmt(row.fallbackObserved)+' / '+fmt(row.total)
            : '此窗口暂无回退记录口径');
          add(item,'small','','超时 '+fmt(row.timeout)+' · 空回复 '+fmt(row.empty)+' · 流中断 '+fmt(row.brokenStream));
          if(Number.isSafeInteger(row.streamResponses)){
            add(item,'small','','流式首段 P95 '+(row.streamedFirstContentP95Ms===null?'暂无样本':fmt(row.streamedFirstContentP95Ms)+' ms')+'（'+fmt(row.streamedFirstContentSamples)+' / '+fmt(row.streamResponses)+'） · 非流式完整响应 P95 '+(row.bufferedCompletionP95Ms===null?'暂无样本':fmt(row.bufferedCompletionP95Ms)+' ms（'+fmt(row.bufferedResponses)+' 个成功样本）'));
          }else{
            add(item,'small','','首段 P95 '+(row.firstContentP95Ms===null?'暂无样本':fmt(row.firstContentP95Ms)+' ms（'+fmt(row.firstContentSamples)+' 个样本）'));
          }
          if(Number.isSafeInteger(row.traceContextSamples))add(item,'small','','带入站 Trace 上下文 '+fmt(row.traceContextSamples)+' / '+fmt(row.total));
        });
      }
      function renderGatewayTraffic(root,force=false){
        const currentScope=alertEvidenceIdentityContext();
        if(force||!gatewayTrafficRead||gatewayTrafficRead.scope!==currentScope||
            (!gatewayTrafficRead.loading&&Date.now()-gatewayTrafficRead.requestedAt>=45_000)){
          const read={scope:currentScope,requestedAt:Date.now(),loading:true};
          gatewayTrafficRead=read;
          request('/api/ops/observability/gateway/traffic').then(result=>{
            if(gatewayTrafficRead!==read||currentScope!==alertEvidenceIdentityContext()||!gatewayPlatformAvailable())return;
            read.result=result;
          }).catch(error=>{
            if(gatewayTrafficRead!==read||currentScope!==alertEvidenceIdentityContext()||!gatewayPlatformAvailable())return;
            read.error=error.status===403||error.status===404?'当前账号或范围无法查看真实流量。':'暂时无法读取网关审计数据。';
          }).finally(()=>{
            read.loading=false;
            const target=$('gatewayTrafficResult');
            if(gatewayTrafficRead===read&&currentScope===alertEvidenceIdentityContext()&&gatewayPlatformAvailable()&&
                state.viewSource==='gateway/overview'&&target)renderGatewayTraffic(target);
          });
        }
        root.replaceChildren();
        if(gatewayTrafficRead.loading){add(root,'p','gateway-traffic-caption','正在读取网关审计…').setAttribute('role','status');return}
        if(gatewayTrafficRead.error){
          add(root,'p','gateway-traffic-caption',gatewayTrafficRead.error).setAttribute('role','status');
          const retry=add(root,'button','btn','重试读取');retry.type='button';retry.addEventListener('click',()=>renderGatewayTraffic(root,true));return;
        }
        const {traffic,windowStart,windowEnd,collectorAge,stale}=gatewayTrafficRead.result||{};
        add(root,'p','gateway-traffic-caption',when(windowStart)+' → '+when(windowEnd)+(collectorAge===null?' · 采集心跳缺失':stale?' · 采集已过期，样本可能不完整':''));
        renderGatewayTrafficRows(root,traffic);
      }
      function renderGatewayOverview(){
        const root=$('gatewayOverviewContent');if(!root)return;
        const focus=document.activeElement?.dataset?.gatewayFocus;
        root.replaceChildren();
        if(!gatewayPlatformAvailable()){gatewayTrafficRead=null;gatewayScopeNotice(root);return}
        if(state.gatewayReadError){
          OpsUI.state(root,{kind:'error',title:'网关状态读取失败',hint:'刷新数据后重新确认当前状态。',retry:()=>loadAll(true)});
          return;
        }
        if(!state.overview){OpsUI.state(root,{kind:'loading',title:'正在读取网关状态…'});return}
        const checks=new Map((state.overview.checks||[]).map(check=>[check.key,check]));
        const knownStatuses={...statusNames,observing:'观察中',unknown:'待确认'};
        const quality=add(root,'section','panel gateway-panel gateway-traffic');add(quality,'h2','','模型网关 · 请求质量');
        const trafficRoot=add(quality,'div');trafficRoot.id='gatewayTrafficResult';
        renderGatewayTraffic(trafficRoot);
        gatewayCheckGroups.forEach(([title,rows])=>{
          const panel=add(root,'section','panel gateway-panel'+(title==='公网入口'?' gateway-public':''));add(panel,'h2','',title);
          const list=add(panel,'ul','gateway-checks');
          rows.forEach(([key,label,drilldown])=>{
            const check=checks.get(key);
            const status=check&&Object.hasOwn(knownStatuses,check.status)?check.status:'unknown';
            const item=add(list,'li','');const body=add(item,'div','');add(body,'strong','',label);
            add(body,'p','',check?.summary||'暂无检查回执');
            if(check?.checkedAt){const time=add(body,'time','','最近检查 '+when(check.checkedAt));time.dateTime=check.checkedAt}
            const indicator=add(item,'div','gateway-status');add(indicator,'span','state-dot '+status);add(indicator,'span','',knownStatuses[status]);
            const def=drilldown&&state.config?.definitions?.find(rule=>rule.key===key);
            if(check&&def&&state.config?.rules?.[key]){
              const active=(state.overview.incidents||[]).find(incident=>incident.key===key&&incident.status!=='resolved');
              const button=add(item,'button','btn gateway-evidence',active?'查看本轮告警证据':'查看最近'+label+'证据');button.type='button';button.dataset.gatewayFocus=key;
              button.addEventListener('click',()=>openAlertDetail(def,null,active?.firstSeenAt?{
                incidentStartedAt:active.firstSeenAt,...(drilldown==='gateway-traffic'?{gatewayOpenedAt:active.firstSeenAt}:{})
              }:undefined));
            }
          });
        });
        const panel=add(root,'section','panel gateway-panel gateway-reliability');add(panel,'h2','','可用性与延迟');
        const metrics=add(panel,'div','gateway-slo');
        const objectives=state.overview.serviceLevels?.objectives||[];
        [['gateway-availability','网关拨测可用性','合成 /models 请求'],['gateway-latency','网关拨测响应时间达标率','合成 /models 请求'],['ai-ttft','Studio AI 首字延迟达标率','完成 Run 与合成首字拨测']].forEach(([key,label,source])=>{
          const objective=objectives.find(item=>item.key===key);
          const card=add(metrics,'article','');add(card,'h3','',label);
          if(!objective){add(card,'strong','','暂无读数');return}
          const rate=objective.compliancePercent;
          const measured=objective.dataAvailable&&Number.isFinite(rate);
          add(card,'strong',measured&&rate<objective.targetPercent?'bad':'',measured?new Intl.NumberFormat('zh-CN',{maximumFractionDigits:4}).format(rate)+'%':'样本不足');
          add(card,'small','',source+' · 目标 '+objective.targetPercent+'% · '+objective.windowDays+' 天 · '+fmt(objective.sampleCount)+' 个样本');
        });
        const more=add(panel,'button','btn','查看服务可靠性');more.type='button';more.dataset.gatewayFocus='reliability';more.addEventListener('click',()=>setView('service-levels'));
        if(focus)Array.from(root.querySelectorAll('[data-gateway-focus]')).find(node=>node.dataset.gatewayFocus===focus)?.focus({preventScroll:true});
      }
`;
