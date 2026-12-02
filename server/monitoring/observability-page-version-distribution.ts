export const OPS_OBSERVABILITY_VERSION_DISTRIBUTION_STYLE = `
    .overview-supporting-detail{margin-top:0}.client-version-panel{padding:16px}.client-version-panel .section-head{margin-bottom:14px}.client-version-layout{display:grid;grid-template-columns:180px minmax(0,1fr);gap:22px;align-items:start}.client-version-summary{display:flex;flex-direction:column;min-height:132px;padding:16px;border-radius:8px;background:linear-gradient(145deg,var(--c331),var(--c194));color:var(--muted);font-size:12px}.client-version-summary>strong{margin:5px 0 2px;color:var(--c102);font-size:28px;line-height:1}.client-version-summary small{font-size:11px}.client-version-coverage{margin-top:auto;padding-top:14px;border-top:1px solid var(--c127)}.client-version-coverage span,.client-version-coverage small{display:block}.client-version-coverage strong{display:block;margin:3px 0;color:var(--green);font-size:18px}.client-version-list{display:grid;gap:9px}.client-version-row{display:grid;grid-template-columns:minmax(128px,.75fr) minmax(120px,1.5fr) 88px;align-items:center;gap:12px}.client-version-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;font-size:12px}.client-version-meta strong{overflow:hidden;color:var(--c240);text-overflow:ellipsis;white-space:nowrap}.client-version-meta span{flex:none;color:var(--muted);font-variant-numeric:tabular-nums}.client-version-bar{height:8px;overflow:hidden;border-radius:999px;background:var(--c161)}.client-version-bar-fill{display:block;height:100%;min-width:2px;border-radius:inherit;background:linear-gradient(90deg,var(--c3),var(--c19))}.client-version-last{color:var(--muted);font-size:11px;text-align:right;white-space:nowrap}.client-version-empty{padding:24px;border:1px dashed var(--line);border-radius:8px;color:var(--muted);text-align:center}.client-version-more{padding-top:3px;color:var(--muted);font-size:11px;text-align:right}
    @media(max-width:1100px){.client-version-row{grid-template-columns:minmax(128px,.75fr) minmax(140px,1.5fr)}.client-version-last{display:none}}
    @media(max-width:700px){.client-version-layout{grid-template-columns:1fr}.client-version-summary{min-height:0}.client-version-coverage{margin-top:14px}.client-version-row{grid-template-columns:minmax(130px,.8fr) minmax(130px,1.2fr)}}
    @media(max-width:520px){.client-version-panel{padding:13px}.client-version-row{grid-template-columns:1fr}.client-version-meta{margin-bottom:-3px}}
`;

export const OPS_OBSERVABILITY_VERSION_DISTRIBUTION_SCRIPT = `
      function renderClientVersionDistribution(data,desktopRuns=false){
        const panel=make('section','panel client-version-panel');
        const head=add(panel,'div','section-head');
        const title=add(head,'div','');
        add(title,'h2','',desktopRuns?'最近 7 天桌面运行版本':'最近 7 天客户端打开版本');
        add(title,'div','hint',desktopRuns?'按账号去重，取最近一次桌面版 Studio 的 Agent 运行版本。':'按账号或匿名标识去重，取最近一次打开时的版本。');
        if(data?.status!=='ok'){
          add(panel,'div','client-version-empty','暂时无法读取客户端版本数据，请刷新重试。');
          return panel;
        }
        if(!data.activeClients){
          add(panel,'div','client-version-empty',desktopRuns?'最近 7 天没有符合统计口径的桌面运行。':'最近 7 天没有符合统计口径的打开记录。');
          return panel;
        }
        const body=add(panel,'div','client-version-layout');
        const summary=add(body,'div','client-version-summary');
        add(summary,'span','',desktopRuns?'桌面运行账号':'活跃标识');
        add(summary,'strong','',fmt(data.activeClients));
        const coverage=add(summary,'div','client-version-coverage');
        add(coverage,'span','','版本上报覆盖率');
        add(coverage,'strong','',pct(data.coverageRate));
        add(coverage,'small','',fmt(data.reportedClients)+' 已上报 · '+fmt(data.unknownClients)+' 未上报');

        const list=add(body,'div','client-version-list');
        data.items.slice(0,12).forEach(item=>{
          const share=Math.max(0,Math.min(1,Number(item.share)||0));
          const row=add(list,'div','client-version-row');
          const meta=add(row,'div','client-version-meta');
          add(meta,'strong','',item.version?'v'+item.version:'未上报');
          add(meta,'span','',fmt(item.clients)+' · '+pct(share));
          const track=add(row,'div','client-version-bar');
          add(track,'span','client-version-bar-fill').style.width=(share*100).toFixed(1)+'%';
          add(row,'small','client-version-last','最近 '+when(item.lastSeenAt));
        });
        if(data.items.length>12)add(list,'div','client-version-more','另有 '+(data.items.length-12)+' 个分组');
        return panel;
      }
      const renderOverviewWithoutVersionDistribution=renderOverview;
      renderOverview=function(){
        const previous=$('overviewClientVersions');
        const summaryFocused=previous?.querySelector('summary')===document.activeElement;
        renderOverviewWithoutVersionDistribution();
        const overview=state.overview;
        if(!overview||overview.tenantScope)return;
        const root=$('overviewContent');
        const data=overview.clientVersions;
        const desktop=overview.desktopRunVersions;
        const counts=[];
        if(data?.status==='ok')counts.push(fmt(data.activeClients)+' 个打开标识');
        if(desktop?.status==='ok')counts.push(fmt(desktop.activeClients)+' 个桌面运行账号');
        const description=counts.join(' · ')||'版本数据暂不可用';
        const details=overviewDisclosure('overviewClientVersions','发布与客户端版本',description);
        if(previous)details.open=previous.open;
        details.appendChild(renderClientVersionDistribution(data));
        details.appendChild(renderClientVersionDistribution(desktop,true));
        root.insertBefore(details,root.querySelector('.detail-sections'));
        if(summaryFocused)details.querySelector('summary')?.focus({preventScroll:true});
      };
`;
