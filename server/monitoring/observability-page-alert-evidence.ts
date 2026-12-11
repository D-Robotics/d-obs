/** Historical alert context uses the workbench's authenticated and tenant-scoped API. */
export const OPS_OBSERVABILITY_ALERT_EVIDENCE_STYLE = `
    #alertDetailDrawer .drawer-head h2{min-width:0;overflow-wrap:anywhere}
    .alert-detail-disclosure{margin:10px 0 0;border-top:1px solid var(--line);min-width:0}
    .alert-detail-disclosure>summary{padding:12px 0;cursor:pointer;color:var(--text);font-size:13px;font-weight:600}
    .alert-detail-disclosure .alert-detail-grid{margin-top:0}
    .alert-detail-disclosure .alert-detail-cell{min-width:0;overflow-wrap:anywhere}
    .alert-evidence-action{margin:6px 0}
    .alert-evidence{width:100%;max-width:100%;box-sizing:border-box;margin:20px 0;border-top:1px solid var(--line);padding-top:18px;min-width:0}
    .alert-evidence h3{margin:0 0 8px;font-size:15px}
    .alert-evidence h4{font-size:13px;margin:18px 0 8px}
    .alert-evidence-note{color:var(--muted);font-size:12px;line-height:1.6;margin:6px 0 12px;overflow-wrap:anywhere}
    .alert-evidence-counts{font-size:13px;font-weight:600;margin:10px 0}
    .alert-evidence-table-wrap{overflow-x:auto;max-width:100%;border:1px solid var(--line);border-radius:8px}
    .alert-evidence-table{width:100%;border-collapse:collapse;font-size:12px}
    .alert-evidence-table th,.alert-evidence-table td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere;min-width:74px}
    .alert-evidence-table th{font-weight:600;white-space:nowrap;color:var(--muted)}
    .alert-evidence-table tr:last-child td{border-bottom:0}
    .alert-evidence-samples{display:grid;gap:10px}
    .alert-evidence-sample{border:1px solid var(--line);border-radius:8px;padding:12px;min-width:0}
    .alert-evidence-sample p{font-size:12px;line-height:1.6;overflow-wrap:anywhere;margin:6px 0}
    .alert-evidence-sample .btn{margin-top:6px}
    .alert-evidence-state{font-size:12px;line-height:1.6;padding:12px;border:1px solid var(--line);border-radius:8px}
    .alert-evidence-state.error{color:var(--danger,#b42318)}
    .alert-evidence-state .btn{display:block;margin-top:10px}
    .alert-tool-groups,.alert-tool-runs{list-style:none;margin:8px 0;padding:0;display:grid;gap:8px}
    .alert-tool-groups .btn{width:100%;display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;white-space:normal;text-align:left;overflow-wrap:anywhere}
    .alert-tool-groups .btn[aria-pressed="true"]{border-color:var(--blue);color:var(--text);background:var(--panel2)}
    .alert-tool-runs li{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px 12px;padding:8px 0;border-bottom:1px solid var(--line)}
    .alert-metric-snap{margin:12px 0 14px;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--panel2,transparent)}
    .alert-metric-snap-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;margin-bottom:6px}
    .alert-metric-snap-head strong{font-size:13px}
    .alert-metric-snap-head span{font-size:11px;color:var(--muted)}
    .alert-metric-snap-stats{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;color:var(--muted);margin-bottom:8px}
    .alert-metric-snap-stats strong{color:var(--text)}
    .alert-metric-snap-svg{width:100%;height:auto;display:block;overflow:visible}
    .alert-metric-snap-axis{display:flex;justify-content:space-between;font-size:11px;color:var(--muted);margin-top:4px}
    .alert-metric-snap-actions{display:flex;justify-content:flex-end;margin-top:8px}
  `;

export const OPS_OBSERVABILITY_ALERT_EVIDENCE_SCRIPT = `
      let alertEvidenceRequestRevision=0;
      function queueAlertEvidenceHash(raw){
        const params=new URLSearchParams(String(raw||''));
        state.pendingAlertDetail=params.get('alert')||null;
        const at=params.get('at');
        // Keep the original locator for the API's strict ISO/calendar validation. Date.parse alone normalizes February 30.
        state.pendingAlertEvidenceAt=at;
      }
      function invalidateAlertEvidence(){alertEvidenceRequestRevision++}
      function alertEvidenceIdentityContext(){
        const me=typeof obsAuthState==='object'&&obsAuthState?obsAuthState.me:null;
        return JSON.stringify([
          me&&me.user&&me.user.id,Boolean(me&&me.admin),
          typeof opsSsoActiveTenant==='undefined'?null:opsSsoActiveTenant,
          typeof obsActiveTenant==='function'?obsActiveTenant():null,
          typeof opsAdminToken==='undefined'?null:opsAdminToken,
          typeof opsTenantToken==='undefined'?null:opsTenantToken,
          typeof opsMemberMode==='undefined'?false:Boolean(opsMemberMode),
          typeof adminTenantQuery==='function'?adminTenantQuery():''
        ]);
      }
      function alertEvidenceCanOpenEvent(){
        return !(typeof adminTenantQuery==='function'&&adminTenantQuery())&&
          !(typeof opsMemberMode!=='undefined'&&opsMemberMode)&&
          !(typeof opsTenantMode!=='undefined'&&opsTenantMode)&&
          !(typeof opsTenantToken!=='undefined'&&opsTenantToken);
      }
      function alertEvidenceHasScopedInvestigation(key){
        return alertEvidenceCanOpenEvent()&&['llm-token-budget','north-star-skill-hit-rate','tool-failure-repeat','nginx-5xx-log','access-5xx-rate','api-5xx-spike','gateway-request-quality'].includes(key);
      }
      function renderInvalidAlertEvidenceTime(root){
        root.replaceChildren();add(root,'h3','','本次告警证据');
        const invalid=add(root,'div','alert-evidence-state error','链接中的告警发生时间无效，请从告警卡片重新进入。');
        invalid.setAttribute('role','alert');
      }
      function alertEvidenceField(value){return value===null||value===undefined||String(value).trim()===''?'未上报':String(value)}
      function alertEvidenceClient(value){
        const names={desktop:'桌面客户端','web-cloud':'网页云端','web-self-host':'自部署网页','local-dev':'本地开发',web:'本地网页',miniapp:'小程序',cli:'命令行'};
        return names[value]||alertEvidenceField(value);
      }
      function alertEvidenceTable(parent,groups){
        const wrap=add(parent,'div','alert-evidence-table-wrap');
        const table=add(wrap,'table','alert-evidence-table');
        add(table,'caption','sr-only','账号、版本、客户端与功能模块的失败分布');
        const header=add(add(table,'thead'),'tr');
        ['SSO 账号','版本','客户端','功能模块','失败次数','独立 Run'].forEach(label=>add(header,'th','',label).setAttribute('scope','col'));
        const body=add(table,'tbody');
        groups.forEach(group=>{
          const row=add(body,'tr');
          [alertEvidenceField(group.accountId),alertEvidenceField(group.appVersion),alertEvidenceClient(group.clientType),alertEvidenceField(group.module),String(group.failureCount??'—'),String(group.runCount??'—')].forEach(value=>add(row,'td','',value));
        });
      }
      function alertMetricFmt(value,unit){
        const n=Number(value);if(!Number.isFinite(n))return '-';
        const r=Math.abs(n)>=100?Math.round(n*10)/10:Math.abs(n)>=1?Math.round(n*100)/100:Math.round(n*1000)/1000;
        const s=Number.isInteger(r)?r.toLocaleString('en-US'):r.toLocaleString('en-US',{maximumFractionDigits:2});
        if(!unit)return s;
        return unit==='%'||unit==='x'?s+unit:s+' '+unit;
      }
      function alertMetricShortTime(iso,spanHours){
        const ms=Date.parse(String(iso||''));if(!Number.isFinite(ms))return '';
        const d=new Date(ms+8*3600000);const p=v=>String(v).padStart(2,'0');
        return spanHours>=36?p(d.getUTCMonth()+1)+'-'+p(d.getUTCDate()):p(d.getUTCHours())+':'+p(d.getUTCMinutes());
      }
      function renderAlertMetricSnapshot(parent,snapshot){
        if(!snapshot||!Array.isArray(snapshot.points)||snapshot.points.length<2)return;
        const pts=snapshot.points.map(pt=>({t:String(pt.t||''),v:Number(pt.v)})).filter(pt=>Number.isFinite(pt.v)&&Number.isFinite(Date.parse(pt.t)));
        if(pts.length<2)return;
        const unit=String(snapshot.unit||'');
        const vals=pts.map(pt=>pt.v);
        const latest=vals[vals.length-1],minV=Math.min(...vals),maxV=Math.max(...vals),avgV=vals.reduce((a,b)=>a+b,0)/vals.length;
        const box=add(parent,'section','alert-metric-snap');
        const head=add(box,'div','alert-metric-snap-head');
        add(head,'strong','',String(snapshot.title||'监控曲线快照')+(snapshot.seriesLabel?' · '+snapshot.seriesLabel:''));
        add(head,'span','',String(snapshot.windowLabel||''));
        const stats=add(box,'div','alert-metric-snap-stats');
        [['当前',latest],['峰值',maxV],['均值',avgV],['谷值',minV]].forEach(([label,v])=>{
          const item=add(stats,'span','',label+' ');add(item,'strong','',alertMetricFmt(v,unit));
        });
        if(Number.isFinite(Number(snapshot.threshold))){
          const item=add(stats,'span','','阈值 ');
          let txt=alertMetricFmt(Number(snapshot.threshold),unit);
          if(Number.isFinite(Number(snapshot.criticalThreshold))&&Number(snapshot.criticalThreshold)!==Number(snapshot.threshold)){
            txt+=' / '+alertMetricFmt(Number(snapshot.criticalThreshold),unit);
          }
          add(item,'strong','',txt);
        }
        const NS='http://www.w3.org/2000/svg';
        const svgEl=(tag,attrs)=>{const el=document.createElementNS(NS,tag);Object.entries(attrs).forEach(([k,v])=>el.setAttribute(k,String(v)));return el};
        const W=440,H=132,PL=12,PR=12,PT=14,PB=14;
        const allY=[...vals];
        if(Number.isFinite(Number(snapshot.threshold)))allY.push(Number(snapshot.threshold));
        if(Number.isFinite(Number(snapshot.criticalThreshold)))allY.push(Number(snapshot.criticalThreshold));
        let lo=Math.min(...allY),hi=Math.max(...allY);
        if(unit==='%'&&lo>0&&!snapshot.lowerIsWorse)lo=0;
        if(hi<=lo){hi=lo+1}
        const pad=(hi-lo)*0.08;hi+=pad;if(lo>0&&lo-pad>=0)lo-=pad;
        const sx=i=>PL+(i/(pts.length-1))*(W-PL-PR);
        const sy=v=>PT+(1-(v-lo)/(hi-lo))*(H-PT-PB);
        const svg=svgEl('svg',{class:'alert-metric-snap-svg',viewBox:'0 0 '+W+' '+H,role:'img','aria-label':String(snapshot.title||'监控趋势曲线')});
        [0,0.5,1].forEach(frac=>{
          const y=PT+frac*(H-PT-PB);
          svg.appendChild(svgEl('line',{x1:PL,y1:y.toFixed(1),x2:W-PR,y2:y.toFixed(1),stroke:'currentColor','stroke-opacity':'0.12','stroke-width':'1'}));
        });
        const linePts=pts.map((pt,i)=>sx(i).toFixed(1)+','+sy(pt.v).toFixed(1)).join(' ');
        const areaD='M'+PL+','+(H-PB)+' L'+pts.map((pt,i)=>sx(i).toFixed(1)+','+sy(pt.v).toFixed(1)).join(' L')+' L'+(W-PR)+','+(H-PB)+' Z';
        svg.appendChild(svgEl('path',{d:areaD,fill:'var(--blue,#3370ff)','fill-opacity':'0.14'}));
        svg.appendChild(svgEl('polyline',{points:linePts,fill:'none',stroke:'var(--blue,#3370ff)','stroke-width':'2','stroke-linejoin':'round','stroke-linecap':'round'}));
        const drawThresh=(val,color,label)=>{
          const y=sy(val);
          svg.appendChild(svgEl('line',{x1:PL,y1:y.toFixed(1),x2:W-PR,y2:y.toFixed(1),stroke:color,'stroke-width':'1.2','stroke-dasharray':'4,3'}));
          const t=svgEl('text',{x:W-PR-2,y:Math.max(10,y-3).toFixed(1),'text-anchor':'end',fill:color,'font-size':'10'});
          t.textContent=label+' '+alertMetricFmt(val,unit);
          svg.appendChild(t);
        };
        if(Number.isFinite(Number(snapshot.threshold)))drawThresh(Number(snapshot.threshold),'#ed7b2f','预警');
        if(Number.isFinite(Number(snapshot.criticalThreshold))&&Number(snapshot.criticalThreshold)!==Number(snapshot.threshold)){
          drawThresh(Number(snapshot.criticalThreshold),'#d83931','严重');
        }
        const lx=sx(pts.length-1),ly=sy(latest);
        svg.appendChild(svgEl('circle',{cx:lx.toFixed(1),cy:ly.toFixed(1),r:'3.5',fill:'var(--blue,#3370ff)'}));
        box.appendChild(svg);
        const spanH=Math.max(0,(Date.parse(pts[pts.length-1].t)-Date.parse(pts[0].t))/3600000);
        const axis=add(box,'div','alert-metric-snap-axis');
        add(axis,'span','',alertMetricShortTime(pts[0].t,spanH));
        add(axis,'span','',alertMetricShortTime(pts[Math.floor(pts.length/2)].t,spanH));
        add(axis,'span','',alertMetricShortTime(pts[pts.length-1].t,spanH));
        if(typeof setView==='function'&&alertEvidenceCanOpenEvent()&&(snapshot.promql||snapshot.metric)){
          const mins=['60','240','1440','10080'].includes(String(snapshot.windowMinutes||''))?String(snapshot.windowMinutes):'60';
          const route=snapshot.promql
            ?'signals/promql?'+new URLSearchParams({query:String(snapshot.promql),minutes:mins}).toString()
            :'signals/metrics?'+new URLSearchParams({metric:String(snapshot.metric),minutes:mins}).toString();
          const row=add(box,'div','alert-metric-snap-actions');
          const open=add(row,'button','btn','打开实时查询 →');open.type='button';
          open.addEventListener('click',()=>{if(typeof closeAlertDetail==='function')closeAlertDetail();setView(route)});
        }
      }
      function renderAlertEvidence(root,payload,at,returnToEvidence){
        root.replaceChildren();
        add(root,'h3','',at?'本次告警证据':'最近告警证据');
        const evidence=payload.evidence;
        if(!evidence){
          const empty=add(root,'div','alert-evidence-state');empty.setAttribute('role','status');
          add(empty,'p','',at?'此告警发生时没有保存可用的历史证据快照。早期告警无法还原账号、版本与功能模块，请查看已有事件或告警历史。':'暂无已保存的告警证据快照；等待下一次告警评估采集。');
          return false;
        }
        if(payload.occurredAt)add(root,'p','alert-evidence-note','告警发生时间：'+when(payload.occurredAt));
        if(evidence.source==='historical-reconstruction')add(root,'p','alert-evidence-note','根据原始失败记录回溯生成，保存时间：'+(evidence.capturedAt?when(evidence.capturedAt):'未记录')+'。');
        add(root,'p','alert-evidence-note','发生时窗口：'+when(evidence.windowStart)+' → '+when(evidence.windowEnd)+'。此处保留发生时证据；上方状态是当前评估，告警恢复后仍可查看。');
        renderAlertMetricSnapshot(root,evidence.metricSnapshot);
        if(typeof mountAlertLogLink==='function')mountAlertLogLink(root,payload.alertKey,evidence,returnToEvidence);
        if(evidence.applicability==='infrastructure'){
          add(root,'p','alert-evidence-note','此为基础设施告警，SSO 账号、版本、客户端与用户功能模块维度不适用。');
          return true;
        }
        const groups=Array.isArray(evidence.groups)?evidence.groups:[];
        const samples=Array.isArray(evidence.samples)?evidence.samples:[];
        add(root,'div','alert-evidence-counts',String(evidence.eventCount??'—')+' 条失败记录 · '+String(evidence.runCount??'—')+' 个独立 Run · '+String(evidence.totalGroups??groups.length)+' 组账号 / 版本 / 客户端 / 模块组合');
        if(groups.length)alertEvidenceTable(root,groups);
        else add(root,'p','alert-evidence-note','此窗口没有可展示的账号与客户端分组。');
        if(Number(evidence.totalGroups)>groups.length)add(root,'p','alert-evidence-note','分组展示 '+groups.length+' 组，共 '+evidence.totalGroups+' 组；仅展示主要分组，其余分组未展开。');
        add(root,'h4','','失败事件样本');
        add(root,'p','alert-evidence-note','样本展示 '+samples.length+' 条，共 '+String(evidence.eventCount??'—')+' 条失败记录；样本用于定位，可能未包含全部事件。未上报表示该事件未携带对应字段。');
        const list=add(root,'div','alert-evidence-samples');
        samples.forEach(sample=>{
          const item=add(list,'article','alert-evidence-sample');
          add(item,'strong','',when(sample.occurredAt));
          add(item,'p','','SSO 账号：'+alertEvidenceField(sample.accountId)+' · 版本：'+alertEvidenceField(sample.appVersion)+' · 客户端：'+alertEvidenceClient(sample.clientType));
          add(item,'p','','功能模块：'+alertEvidenceField(sample.module)+' · 工具：'+alertEvidenceField(sample.toolName));
          add(item,'p','','失败分类：'+alertEvidenceField(sample.failureCategory));
          add(item,'p','','失败详情：'+alertEvidenceField(sample.failureDetail));
          if(sample.eventId&&alertEvidenceCanOpenEvent()){
            const open=add(item,'button','btn','查看事件详情');open.type='button';
            open.addEventListener('click',()=>{
              closeAlertDetail();
              openOpsEventDetail({id:sample.eventId,occurredAt:sample.occurredAt,component:sample.module||'告警证据',eventCode:sample.toolName||sample.failureCategory||'failure',summary:sample.failureDetail||'',outcome:'failure',metadata:{tool_name:sample.toolName,failure_category:sample.failureCategory}});
            });
          }else if(sample.eventId){
            add(item,'p','alert-evidence-note','当前租户可见的样本证据已展示；事件详情下钻仅在平台视图提供。');
          }
        });
        return true;
      }
      function renderGatewayAlertEvidence(root,result,at,returnToEvidence){
        root.replaceChildren();
        add(root,'h3','','模型网关请求质量证据');
        const evidence=result.evidence;
        if(!evidence){
          add(root,'p','alert-evidence-state',at?'该时刻未保存可用的告警证据。':'暂无本轮告警证据。可在网关概况查看当前流量。').setAttribute('role','status');
          return;
        }
        const isReconstructed=evidence.source==='historical-reconstruction';
        add(root,'p','alert-evidence-note','告警发生时间：'+when(result.occurredAt)+' · 审计窗口：'+when(evidence.windowStart)+' → '+when(evidence.windowEnd)+'。');
        if(isReconstructed)add(root,'p','alert-evidence-note','根据原窗口内仍可核对的审计记录回溯。窗口结束后更新的记录未计入。');
        renderAlertMetricSnapshot(root,evidence.metricSnapshot);
        if(result.gatewayTraffic&&typeof renderGatewayTrafficRows==='function'){
          renderGatewayTrafficRows(root,result.gatewayTraffic);
          const samples=Array.isArray(result.gatewayTraffic.failureSamples)?result.gatewayTraffic.failureSamples:[];
          if(samples.length){
            const heading=add(root,'details','alert-detail-disclosure');
            add(heading,'summary','','最近失败样本 · '+samples.length+' 条');
            const labels={empty_response:'空回复',incomplete_stream:'流中断',reasoning_only:'只有推理内容',
              upstream_timeout:'上游超时',stream_idle_timeout:'流空闲超时',upstream_error:'上游错误',
              capacity_rejected:'容量拒绝',network_error:'网络错误',no_content:'没有正文',
              proxy_5xx:'代理 5xx',http_5xx:'HTTP 5xx'};
            const list=add(heading,'ul','gateway-route-list');
            samples.forEach(sample=>{
              const item=add(list,'li');
              add(item,'strong','',sample.route);
              add(item,'span','',(labels[sample.reason]||'请求失败')+(sample.status===null?'':' · HTTP '+sample.status));
              add(item,'small','','请求开始 '+when(sample.startedAtMs)+(sample.durationMs===null?'':' · 总耗时 '+fmt(sample.durationMs)+' ms')+
                (sample.firstContentMs===null?'':' · 首段内容 '+fmt(sample.firstContentMs)+' ms'));
              const run=sample.sampleRef&&result.traceLinks?.[sample.sampleRef];
              if(run&&typeof openAlertRunDrilldown==='function'){
                const button=add(item,'button','btn','查看关联 Trace');button.type='button';
                button.addEventListener('click',()=>openAlertRunDrilldown({objectId:'gateway/model-3100-3101',
                  windowStart:evidence.windowStart,windowEnd:evidence.windowEnd},run,returnToEvidence));
              }
            });
          }
        }else{
          add(root,'p','alert-evidence-state','历史快照没有按路由统计，原窗口的审计数据当前不可用。').setAttribute('role','status');
        }
        if(typeof mountAlertLogLink==='function')mountAlertLogLink(root,result.alertKey,evidence,returnToEvidence);
      }
      function renderToolFailureEvidence(root,result,selectGroup,returnToEvidence){
        const data=result.toolFailures;
        add(root,'h3','','工具失败证据');
        add(root,'p','alert-evidence-note','告警发生 '+when(result.occurredAt)+' · '+when(data.windowStart)+' → '+when(data.windowEnd));
        add(root,'p','alert-evidence-note','按该告警窗口内留存事件聚合。Run 关联以工具失败事件为准。');
        if(!data.groups.length){
          add(root,'p','alert-evidence-state',data.toolIdentified?'该触发工具暂无留存失败事件。':'此快照未保存可识别的触发工具。');
          return;
        }
        const list=add(root,'ul','alert-tool-groups');
        data.groups.forEach(group=>{
          const row=add(list,'li');
          const label=group.tool+' · '+(group.reason||'原因未标明');
          const counts=group.failures+' 次失败调用 · '+group.runs+' 个 Run';
          if(!group.id){add(row,'span','alert-evidence-note',label+' · '+counts);return}
          const button=add(row,'button','btn');button.type='button';
          add(button,'strong','',label);add(button,'span','',counts);
          button.setAttribute('aria-pressed',String(group.id===data.selected?.id));
          button.addEventListener('click',()=>selectGroup(group.id));
        });
        if(data.totalGroups>data.groups.length)add(root,'p','alert-evidence-note','展示 '+data.groups.length+' / '+data.totalGroups+' 组。');
        const selected=data.selected;
        if(!selected)return;
        const heading=add(root,'h4','','所选分组的关联 Run');
        heading.tabIndex=-1;
        if(!selected.items.length){
          add(root,'p','alert-evidence-state',data.canReadRuns?'此分组暂无可定位的 Run。':'Run 详情读取暂不可用。');
          return heading;
        }
        if(selected.items.length<selected.runs)add(root,'p','alert-evidence-note','当前展示 '+selected.items.length+' / '+selected.runs+' 个关联 Run。');
        const runs=add(root,'ul','alert-tool-runs');
        selected.items.forEach(run=>{
          const row=add(runs,'li'),copy=add(row,'div');
          add(copy,'strong','',run.runRef);
          add(copy,'p','alert-evidence-note',run.failures+' 次调用失败 · 最近失败 '+when(run.failureAt));
          const link=add(row,'button','btn','查看 Run');link.type='button';
          link.setAttribute('aria-label','查看 Run '+run.runRef);
          link.addEventListener('click',()=>{
            if(!openAlertRunDrilldown(data,run,returnToEvidence))toast('无法打开此 Run，请重新读取告警证据。',false);
          });
        });
        return heading;
      }
      function renderSkillHitEvidence(root,result,selectPoint,returnToEvidence){
        const data=result.skillHit;
        add(root,'h3','','Skill 命中率趋势');
        add(root,'p','alert-evidence-note',(result.currentAnchor?'最近巡检时点 '+when(result.currentAnchor):'告警发生 '+when(result.occurredAt))+' · 按留存事件回算，每个点覆盖此前 7 天');
        const legend=add(root,'div','token-budget-legend');
        [['warning','预警低于',data.warning],['critical','严重低于',data.critical]].forEach(([cls,label,value])=>{
          const item=add(legend,'span',cls);add(item,'i').setAttribute('aria-hidden','true');
          add(item,'b','',label+' '+value+'%');
        });
        add(root,'p','alert-evidence-note','当前配置阈值 · 至少 '+fmt(data.minSamples)+' 条样本才参与告警评估');
        const points=data.points;
        const available=points.filter(p=>Number.isFinite(p.rate));
        if(!available.length){add(root,'p','alert-evidence-state','此告警附近暂无留存样本。');return}
        const last=points[points.length-1];
        const eligible=available.filter(p=>p.samples>=data.minSamples);
        const low=(eligible.length?eligible:available).reduce((a,b)=>b.rate<=a.rate?b:a);
        const percent=p=>p.rate===null?'暂无样本':p.rate.toFixed(1)+'%';
        const buttonLabel=p=>'查看 '+when(p.at)+' 的未命中 Run · '+percent(p)+' · '+fmt(p.samples)+' 条样本';
        add(root,'p','alert-evidence-note',(result.currentAnchor?'巡检时点回算 ':'告警时点回算 ')+percent(last)+' · '+fmt(last.samples)+' 条样本');
        const chart=add(root,'div','token-budget-chart');
        const axis=add(chart,'div','token-budget-y-axis');axis.setAttribute('aria-hidden','true');
        ['100%','50%','0%'].forEach(label=>add(axis,'span','',label));
        const plot=add(chart,'div','token-budget-plot');
        const svg=tokenBudgetSvg(plot,'svg',{viewBox:'0 0 100 100',preserveAspectRatio:'none','aria-hidden':'true'});
        const line=(value,cls)=>tokenBudgetSvg(svg,'line',{x1:0,x2:100,y1:100-value,y2:100-value,class:cls,'vector-effect':'non-scaling-stroke'});
        [0,50,100].forEach(value=>line(value,'token-budget-grid'));
        line(data.warning,'token-budget-warning');line(data.critical,'token-budget-critical');
        const x=index=>points.length>1?index*100/(points.length-1):50;
        let path='',draw=false;
        points.forEach((point,index)=>{
          if(!Number.isFinite(point.rate)){draw=false;return}
          path+=(draw?' L ':' M ')+x(index)+' '+(100-point.rate);draw=true;
          const pointButton=add(plot,'button','token-budget-peak');pointButton.type='button';
          pointButton.style.setProperty('--point-x',x(index)+'%');
          pointButton.style.setProperty('--point-y',(100-point.rate)+'%');
          pointButton.title=buttonLabel(point);pointButton.setAttribute('aria-label',pointButton.title);
          pointButton.setAttribute('aria-pressed',String(point.at===data.selected?.at));
          pointButton.addEventListener('click',()=>selectPoint(point.at));
        });
        tokenBudgetSvg(svg,'path',{d:path,class:'token-budget-series','vector-effect':'non-scaling-stroke'});
        const timeAxis=add(chart,'div','token-budget-time-axis');
        add(timeAxis,'span','',tokenBudgetTick.format(new Date(points[0].at)));
        add(timeAxis,'span','',tokenBudgetTick.format(new Date(last.at)));
        const lowButton=add(root,'button','btn','查看'+(eligible.length?'':'样本不足时段的')+'低点 · '+percent(low)+' · '+fmt(low.samples)+' 条样本');
        lowButton.type='button';lowButton.addEventListener('click',()=>selectPoint(low.at));
        const selected=data.selected;
        if(!selected)return;
        const heading=add(root,'h4','','选中窗口的未命中 Run');heading.tabIndex=-1;
        add(root,'p','alert-evidence-note',when(selected.windowStart)+' → '+when(selected.windowEnd));
        const misses=selected.samples-selected.hits;
        add(root,'p','alert-evidence-note',percent(selected)+' · '+fmt(selected.samples)+' 条样本 · '+fmt(misses)+' 条未命中'+
          (misses?' · '+fmt(misses-selected.linked)+' 条缺少可用 Run 关联':''));
        if(!selected.runs.length){
          add(root,'p','alert-evidence-state',!misses?'该窗口没有未命中样本。':!selected.linked?
            '该窗口的未命中样本均缺少可验证的 Run 关联。':!data.canReadRuns?'Run 明细读取暂不可用。':'该窗口暂无可读取的关联 Run。');
          return heading;
        }
        if(selected.totalRuns>selected.runs.length)add(root,'p','alert-evidence-note','展示 '+selected.runs.length+' / '+selected.totalRuns+' 个 Run');
        const list=add(root,'ul','alert-tool-runs');
        selected.runs.forEach(run=>{
          const row=add(list,'li'),copy=add(row,'div');
          add(copy,'strong','',run.runRef);
          add(copy,'p','alert-evidence-note',run.misses+' 条未命中样本 · 最近未命中 '+when(run.failureAt));
          const button=add(row,'button','btn','查看 Run');button.type='button';
          button.setAttribute('aria-label','查看 Run '+run.runRef);
          button.addEventListener('click',()=>{
            if(!openAlertRunDrilldown({objectId:data.objectId,windowStart:selected.windowStart,windowEnd:selected.windowEnd},run,returnToEvidence))toast('无法打开此 Run，请重新读取告警证据。',false);
          });
        });
        return heading;
      }
      function mountAlertEvidence(body,def,at,options={}){
        const root=add(body,'section','alert-evidence');root.setAttribute('aria-live','polite');
        if(at!==null&&at!==undefined&&!Number.isFinite(Date.parse(at))){
          renderInvalidAlertEvidenceTime(root);return;
        }
        const scope=alertEvidenceIdentityContext();
        const shell=document.getElementById('alertDetailDrawer');
        const revision=++alertEvidenceRequestRevision;
        const current=()=>revision===alertEvidenceRequestRevision&&scope===alertEvidenceIdentityContext()&&root.isConnected&&shell&&shell.classList.contains('open');
        const tokenBudget=def.key==='llm-token-budget'&&alertEvidenceCanOpenEvent()&&typeof tokenBudgetQuery==='function';
        const toolFailures=def.key==='tool-failure-repeat'&&alertEvidenceCanOpenEvent()&&typeof openAlertRunDrilldown==='function';
        const skillHit=def.key==='north-star-skill-hit-rate'&&alertEvidenceCanOpenEvent()&&typeof tokenBudgetSvg==='function';
        const gatewayTraffic=def.key==='gateway-request-quality'&&alertEvidenceCanOpenEvent();
        let toolAt=at;
        let selectedOptions=options;
        let loadRevision=0;
        const retry=()=>{const button=add(root,'button','btn','重试读取');button.type='button';button.addEventListener('click',load)};
        const load=async(focusWindow=false)=>{
          if(!root.isConnected)return;
          const requestRevision=++loadRevision;
          const active=()=>current()&&requestRevision===loadRevision;
          root.replaceChildren();root.setAttribute('aria-busy','true');
          add(root,'h3','',at?'本次告警证据':'最近告警证据');
          const loading=add(root,'div','alert-evidence-state',tokenBudget?'正在读取 Token 告警证据…':'正在读取告警发生时的证据…');loading.setAttribute('role','status');
          try{
            const tenantQuery=adminTenantQuery();
            const toolQuery=new URLSearchParams({view:'tool-failures'});
            if(toolAt)toolQuery.set('at',toolAt);
            if(selectedOptions.group)toolQuery.set('group',selectedOptions.group);
            const skillQuery=new URLSearchParams({view:'skill-hit'});
            if(toolAt)skillQuery.set('at',toolAt);
            if(!toolAt&&selectedOptions.asOf)skillQuery.set('asOf',selectedOptions.asOf);
            if(selectedOptions.point)skillQuery.set('point',selectedOptions.point);
            const query=tokenBudget?tokenBudgetQuery(at,selectedOptions):toolFailures?'?'+toolQuery:skillHit?'?'+skillQuery:
              gatewayTraffic?'?view=gateway-traffic'+(at?'&at='+encodeURIComponent(at):options.gatewayOpenedAt?'&opened='+encodeURIComponent(options.gatewayOpenedAt):''):
              (at?'?at='+encodeURIComponent(at)+tenantQuery:tenantQuery.replace(/^&/,'?'));
            const result=await request('/api/ops/observability/alerts/'+encodeURIComponent(def.key)+'/evidence'+query);
            if(!active())return;
            const incidentStart=Date.parse(options.incidentStartedAt);
            const evidenceTime=Date.parse(result.currentAnchor||result.occurredAt);
            if(Number.isFinite(incidentStart)&&!(evidenceTime>=incidentStart)){
              root.replaceChildren();add(root,'h3','','本轮告警证据');
              add(root,'p','alert-evidence-state','本轮告警暂无可用证据。').setAttribute('role','status');retry();return;
            }
            if(tokenBudget){
              root.replaceChildren();
              const heading=add(root,'h3','',at?'本次告警证据':'Token 告警证据');
              if(result.occurredAt)add(root,'p','alert-evidence-note',(at?'告警发生时间 · ':'最近评估 · ')+when(result.occurredAt));
              if(!result.tokenBudget){
                add(root,'div','alert-evidence-state','暂无可用的 Token 趋势证据。');retry();return;
              }
              if(focusWindow===true){heading.tabIndex=-1;heading.focus?.()}
              renderTokenBudgetEvidence(root,result.tokenBudget,selectedOptions,point=>{
                selectedOptions={...selectedOptions,point,peak:true};load(true);
              },()=>openAlertDetail(def,at,{...selectedOptions,point:result.tokenBudget.selected?.at}));
            }else if(skillHit&&result.skillHit){
              toolAt=result.occurredAt;
              selectedOptions={...selectedOptions,asOf:result.currentAnchor};
              root.replaceChildren();
              const heading=renderSkillHitEvidence(root,result,point=>{
                selectedOptions={...selectedOptions,point};load(true);
              },()=>openAlertDetail(def,toolAt,selectedOptions));
              if(focusWindow===true)heading?.focus?.();
            }else if(toolFailures&&result.toolFailures){
              toolAt=result.occurredAt;
              root.replaceChildren();
              const heading=renderToolFailureEvidence(root,result,group=>{
                selectedOptions={...selectedOptions,group};load(true);
              },()=>openAlertDetail(def,toolAt,selectedOptions));
              if(focusWindow===true)heading?.focus?.();
              if(result.evidence){
                const extra=add(root,'details');add(extra,'summary','','账号、版本与失败事件样本');
                renderAlertEvidence(add(extra,'div'),result,toolAt);
              }
            }else if(gatewayTraffic){
              renderGatewayAlertEvidence(root,result,at,()=>openAlertDetail(def,result.occurredAt||at,selectedOptions));
            }else if(!renderAlertEvidence(root,result,at,()=>openAlertDetail(def,result.occurredAt||at,selectedOptions)))retry();
          }catch(error){
            if(!active())return;
            if(error&&error.message==='invalid_alert_evidence_time'){
              renderInvalidAlertEvidenceTime(root);
            }else if(error&&error.message==='alert_evidence_not_found'){
              if(gatewayTraffic)renderGatewayAlertEvidence(root,{},at);else renderAlertEvidence(root,{evidence:null},at);retry();
            }else if(skillHit&&error.message==='invalid_skill_hit_point'){
              root.replaceChildren();add(root,'h3','','Skill 命中率趋势');
              add(root,'p','alert-evidence-state error','此低点无法读取，请重新选择。').setAttribute('role','alert');
              selectedOptions={...selectedOptions,point:null,asOf:null};retry();
            }else if(toolFailures&&error.message==='invalid_tool_failure_group'){
              root.replaceChildren();add(root,'h3','','工具失败证据');
              add(root,'p','alert-evidence-state error','该分组已无法读取，请重新选择。').setAttribute('role','alert');
              selectedOptions={...selectedOptions,group:null};retry();
            }else if(tokenBudget){
              root.replaceChildren();add(root,'h3','','Token 告警证据');
              add(root,'div','alert-evidence-state error',tokenBudgetError(error)).setAttribute('role','alert');
              if(error.message!=='invalid_token_budget_point')retry();
            }else{
              root.replaceChildren();add(root,'h3','',at?'本次告警证据':'最近告警证据');
              const failed=add(root,'div','alert-evidence-state error');failed.setAttribute('role','alert');
              add(failed,'strong','','告警证据加载失败');
              add(failed,'p','','暂时无法读取发生时证据，请重试。');
              retry();
            }
          }finally{if(active())root.setAttribute('aria-busy','false')}
        };
        load();
      }
  `;
