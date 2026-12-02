/** Presentation only. Keep original controls, routing and access owners intact. */
export const OPS_OBSERVABILITY_SIMPLE_STYLE = `
  body.ops-simple .page-head{display:flex;align-items:flex-start;gap:24px;padding-bottom:18px;margin-bottom:20px}
  body.ops-simple .page-head-copy{flex:1 1 240px;min-width:180px}
  body.ops-simple #pageTitle{font-size:28px;line-height:1.3;letter-spacing:-.02em;word-break:normal;margin-bottom:6px}
  body.ops-simple #pageKicker{display:none}
  body.ops-simple .page-head-actions{flex:0 1 auto;max-width:540px;min-width:0}
  body.ops-simple .page-head-controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  body.ops-simple .workspace-facts{flex-wrap:wrap;white-space:normal;gap:6px;font-size:11px}
  body.ops-simple #scopeStatus:not(.live):not(.hidden){display:inline-flex!important}
  body.ops-simple #scopeStatus.live{display:none}
  body.ops-simple .simple-page-help{font-size:12px;color:var(--muted)}
  body.ops-simple .simple-page-help>summary{cursor:pointer;display:inline-block}
  body.ops-simple .simple-page-help[open] #pageIntro{display:block;margin:8px 0 0;max-width:640px;font-size:13px}
  body.ops-simple .simple-page-help:has(#pageIntro:empty){display:none}
  body.ops-simple .simple-inspection-options{position:relative;font-size:12px}
  body.ops-simple .simple-inspection-options>summary{cursor:pointer;padding:9px 12px;border:1px solid var(--line);border-radius:7px;list-style:none}
  body.ops-simple .simple-inspection-options>div{position:absolute;right:0;top:calc(100% + 6px);z-index:30;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:12px;min-width:200px;box-shadow:var(--shadow)}
  body.ops-simple .simple-inspection-options:has(#runChecks.hidden),body.ops-simple .simple-inspection-options:has(#runChecks.focus-context-hidden){display:none}
  body.ops-simple .simple-inspection-options p{font-size:11px;line-height:1.6;color:var(--muted);margin:8px 0 0}
  body.ops-simple .side-nav .global-tab:not(.active){color:var(--text);opacity:1}
  body.ops-simple .panel{box-shadow:none;border-radius:10px}
  body.ops-simple .overview-stack>.panel:not(.hero):not(.action-loop-panel):before,
  body.ops-simple .overview-stack>.detail-sections:before{display:none}
  body.ops-simple .overview-stack{gap:16px}
  body.ops-simple .view{grid-template-columns:minmax(0,1fr)}
  body.ops-simple #signalsLogTable{min-width:0;max-width:100%;overflow-x:auto}
  body.ops-simple .section-head{margin-bottom:12px}
  body.ops-simple .section-head h2{font-size:16px}
  body.ops-simple .north-star-card,.ops-simple .metric,.ops-simple .incident-card{box-shadow:none;transform:none}
  body.ops-simple .module-switcher{display:flex;flex-wrap:wrap;align-items:center;overflow:visible;gap:5px;padding:5px;border-radius:9px;box-shadow:none}
  body.ops-simple .module-switch-tab{min-height:38px;padding:8px 12px;font-size:12px;white-space:nowrap;box-shadow:none}
  body.ops-simple .module-switch-tab small{display:none}
  body.ops-simple .simple-role-hidden{display:none!important}
  body.ops-simple .simple-module-more{position:relative;margin-left:auto}
  body.ops-simple .simple-module-more[hidden]{display:none!important}
  body.ops-simple .simple-module-more>summary{cursor:pointer;padding:9px 12px;color:var(--text);font-size:12px;list-style:none;border-radius:7px}
  body.ops-simple .simple-module-more>summary:after{content:' ▾';color:var(--muted)}
  body.ops-simple .simple-module-more>.simple-module-more-items{position:absolute;right:0;top:calc(100% + 5px);z-index:25;display:grid;gap:4px;min-width:190px;background:var(--panel);border:1px solid var(--line);padding:7px;border-radius:9px;box-shadow:var(--shadow)}
  body.ops-simple .simple-module-more:not([open])>.simple-module-more-items{display:none}
  body.ops-simple .simple-module-more-items .module-switch-tab{text-align:left;justify-content:flex-start;width:100%}
  body.ops-simple :is(button,a,summary,input,select,textarea):focus-visible{outline:2px solid var(--green);outline-offset:3px}
  @media(max-width:1120px){
    body.ops-simple .page-head{flex-direction:column;gap:14px;align-items:stretch}
    body.ops-simple .page-head-copy{flex:auto;min-width:0}
    body.ops-simple .page-head-actions{max-width:none;width:100%;flex:auto}
    body.ops-simple #pageTitle{font-size:26px}
  }
  @media(max-width:720px){
    body.ops-simple .page-head{gap:10px;margin-bottom:14px}
    body.ops-simple .page-head-controls{gap:6px}
    body.ops-simple .page-head-controls .btn{min-height:36px}
    body.ops-simple #pageTitle{font-size:23px}
    body.ops-simple .module-switcher{flex-wrap:wrap;overflow:visible}
    body.ops-simple .module-switch-tab{font-size:11px;padding:7px 8px;min-width:0}
    body.ops-simple .simple-module-more>summary{padding:8px;font-size:11px}
    body.ops-simple .simple-inspection-options>div{right:0;max-width:calc(100vw - 40px)}
  }
  /* Use one quiet frame for the shell, keeping semantic color in the data. */
  body.ops-simple{
    --focus-canvas:#faf9f6;--focus-surface:#fffefa;--focus-subtle:#f2f0eb;
    --focus-text:#242521;--focus-muted:#666861;--focus-line:#e4e1d9;--focus-line-strong:#cbc8bf;
    --workbench-nav:#f5f3ee;
  }
  html[data-theme="dark"] body.ops-simple{
    --focus-canvas:#1b1d1f;--focus-surface:#222426;--focus-subtle:#292c2e;
    --focus-text:#eeece7;--focus-muted:#aaa9a1;--focus-line:#373a3a;--focus-line-strong:#535654;
    --workbench-nav:#202223;
  }
  body.ops-observability.ops-simple > header{background:var(--panel)}
  body.ops-observability .diting-brand-logo{
    display:block;width:124px;max-width:100%;height:auto;object-fit:contain;
  }
  body.ops-observability header .diting-brand-logo{flex:none}
  body.ops-observability .auth-gate-brand{flex-direction:column;gap:8px}
  body.ops-observability .auth-gate-brand .diting-brand-logo{width:172px}
  body.ops-observability .diting-brand-caption{font-size:12px;color:var(--muted)}
  html[data-theme="dark"] body.ops-observability .diting-brand-logo{
    background:#fffefa;border-radius:6px;padding:2px 5px;box-sizing:border-box;
  }
  @media(max-width:720px){
    body.ops-observability header .diting-brand-logo{width:100px}
    body.ops-observability header .brand-copy{display:none}
  }
  body.ops-observability.ops-simple header .brand-copy{font-weight:700}
  body.ops-observability.ops-simple header .brand-copy small{font-size:11px}
  body.ops-observability.ops-simple header .global-search-trigger{background:var(--panel2);border-radius:6px}
  body.ops-observability.ops-simple .side-nav{background:var(--workbench-nav)}
  body.ops-observability.ops-simple .nav-main .module-tab{font-size:13px;min-height:43px;border-radius:6px}
  body.ops-observability.ops-simple .module-tab:is([data-view="gateway"],[data-view="collection/tasks"]):before{
    content:attr(data-search-icon);font-size:16px;
  }
  body.ops-observability.ops-simple .module-tab.active{
    color:var(--text);background:var(--panel2);box-shadow:inset 2px 0 0 var(--green);
  }
  body.ops-observability.ops-simple .module-tab.active:before{color:var(--green-strong)}
  body.ops-observability.ops-simple .module-tab.active .tab-count{color:var(--muted)}
  body.ops-observability.ops-simple .nav-secondary-label{margin-top:24px;color:var(--muted)}
  body.ops-observability.ops-simple .page-head{
    align-items:flex-end;padding-bottom:20px;margin-bottom:26px;border-bottom:1px solid var(--line);
  }
  body.ops-observability.ops-simple #pageTitle{
    margin:0 0 5px;color:var(--text);font-size:clamp(30px,2.8vw,39px);font-weight:680;line-height:1.16;letter-spacing:-.035em;
  }
  body.ops-observability.ops-simple .page-head-controls :is(#refresh,.simple-inspection-options>summary),
  body.ops-observability.ops-simple #workbenchGuideIntro button{
    background:transparent;border-color:transparent;box-shadow:none;
  }
  body.ops-observability.ops-simple .page-head-controls :is(#refresh,.simple-inspection-options>summary):hover,
  body.ops-observability.ops-simple #workbenchGuideIntro button:hover{background:var(--panel2);color:var(--text)}
  body.ops-observability.ops-simple #workbenchGuideIntro button{min-height:36px;padding-inline:0;color:var(--muted)}
  body.ops-observability.ops-simple #workbenchGuideIntro button:hover{color:var(--text)}
  body.ops-observability.ops-simple .overview-active-incidents{
    padding:24px 26px;background:var(--panel);border-color:var(--line);border-radius:8px;
  }
  body.ops-observability.ops-simple .overview-active-incidents .section-head{
    align-items:baseline;padding-bottom:13px;margin:0;border-bottom:1px solid var(--line);
  }
  body.ops-observability.ops-simple .overview-active-incidents .section-head h2{font-size:19px;font-weight:650}
  body.ops-observability.ops-simple .overview-incident-row .btn{
    background:transparent;border-color:transparent;color:var(--muted);min-height:38px;
  }
  body.ops-observability.ops-simple .overview-incident-row .btn:hover{background:var(--panel2);color:var(--text)}
  body.ops-observability.ops-simple .overview-incident-row.critical .btn{color:var(--text);font-weight:620}
  body.ops-observability.ops-simple .overview-restraint-attention-metrics{
    padding:5px 0;background:transparent;border:0;border-block:1px solid var(--line);border-radius:0;
  }
  body.ops-observability.ops-simple .overview-restraint-attention-metrics>.metric{padding:13px 18px}
  body.ops-observability.ops-simple .overview-restraint-attention-metrics .value{
    font-size:clamp(23px,3vw,33px);line-height:1.12;font-weight:640;font-variant-numeric:tabular-nums;letter-spacing:-.025em;
  }

  body.ops-observability.ops-simple .data-workspace-nav{gap:8px;margin-bottom:20px}
  body.ops-observability.ops-simple .data-workspace-nav .data-workspace-stage{gap:clamp(8px,2.2vw,30px);padding-bottom:0}
  body.ops-observability.ops-simple .data-workspace-nav .btn{
    height:auto;min-height:44px;padding:8px 12px;font-size:13px;font-weight:520;
    background:transparent;color:var(--muted);border:1px solid transparent;border-radius:5px;white-space:nowrap;
  }
  body.ops-observability.ops-simple .data-workspace-stage .btn{
    padding-inline:4px;border:0;border-bottom:2px solid transparent;border-radius:0;
  }
  body.ops-observability.ops-simple .data-workspace-nav .btn:hover{color:var(--text);background:var(--panel2)}
  body.ops-observability.ops-simple .data-workspace-nav .btn[aria-current="page"]{
    color:var(--text);background:var(--panel2);border-color:transparent;font-weight:650;
  }
  body.ops-observability.ops-simple .data-workspace-stage .btn[aria-current="page"]{
    color:var(--text);background:transparent;border-bottom-color:var(--green);
  }
  body.ops-observability.ops-simple .data-center-workspace{gap:14px}
  body.ops-observability.ops-simple .data-center-workspace .dc-toolbar .actions>button{
    padding-inline:8px;background:transparent;border-color:transparent;color:var(--muted);
  }
  body.ops-observability.ops-simple .data-center-workspace .dc-toolbar .actions>button:hover{background:var(--panel2);color:var(--text)}
  body.ops-observability.ops-simple #dc-workspace .panel,
  body.ops-observability.ops-simple #collectionWorkspace .cw-panel{
    background:var(--panel);border:1px solid var(--line);border-radius:8px;box-shadow:none;
  }
  body.ops-observability.ops-simple #dc-workspace .panel-head{justify-content:flex-start;align-items:center;gap:8px}
  body.ops-observability.ops-simple #dc-workspace .panel-head>div:first-child{
    flex:1 1 320px;min-width:0;padding-right:12px;
  }
  body.ops-observability.ops-simple :is(#dc-workspace,#collectionWorkspace) h2{
    font-size:18px;letter-spacing:-.015em;line-height:1.35;
  }
  body.ops-observability.ops-simple #dc-workspace .list{gap:0;border-top:1px solid var(--line)}
  body.ops-observability.ops-simple #dc-workspace .list>.row{
    padding:15px 0;background:transparent;border:0;border-bottom:1px solid var(--line);border-radius:0;
  }
  body.ops-observability.ops-simple #dc-workspace .list>.row:last-child{border-bottom:0}
  body.ops-observability.ops-simple #dc-workspace .row-title{font-size:14px;color:var(--text)}
  body.ops-observability.ops-simple #dc-workspace .row-meta{font-size:12px}
  body.ops-observability.ops-simple #dc-accessNotice:not(.bad),
  body.ops-observability.ops-simple #dc-workspace .panel > .notice:not(.bad):not(.ok){
    border:0;border-left:2px solid var(--line2);border-radius:0;background:var(--panel2);color:var(--text);
  }
  @media(max-width:1120px){
    body.ops-observability.ops-simple .page-head{align-items:stretch;gap:13px}
  }
  @media(max-width:720px){
    body.ops-observability.ops-simple .side-nav{background:var(--panel)}
    body.ops-observability.ops-simple .nav-primary .module-tab.active{box-shadow:inset 0 2px 0 var(--green)}
    body.ops-observability.ops-simple .page-head{gap:8px;padding-bottom:12px;margin-bottom:17px}
    body.ops-observability.ops-simple #pageTitle{font-size:29px}
    body.ops-observability.ops-simple:has(.data-workspace-nav:not([hidden])) .page-head{
      flex-direction:row;align-items:center;justify-content:space-between;margin-bottom:9px;
    }
    body.ops-observability.ops-simple:has(.data-workspace-nav:not([hidden])) .page-head-actions{width:auto;flex:0 0 auto}
    body.ops-observability.ops-simple .data-workspace-nav{margin-bottom:13px}
    body.ops-observability.ops-simple .overview-active-incidents{padding:16px}
    body.ops-observability.ops-simple .data-workspace-nav .btn{padding-inline:9px}
    body.ops-observability.ops-simple .data-workspace-stage .btn{padding-inline:4px}
    body.ops-observability.ops-simple #dc-workspace .panel-head>div:first-child{flex-basis:100%;margin-bottom:3px}
  }
`;

export const OPS_OBSERVABILITY_SIMPLE_PRESENTATION_SCRIPT = `
      document.body.classList.add('ops-simple');
      if(typeof viewMeta!=='undefined')viewMeta.overview=['可观测中心 / 总览','总览','确认运行状态，处理当前待办。'];
      function simplePresentationHeader(){
        const intro=$('pageIntro');
        if(intro&&intro.parentNode&&!intro.closest('details')){
          const help=make('details','simple-page-help');help.id='simplePageHelp';
          add(help,'summary','','页面说明');intro.parentNode.insertBefore(help,intro);help.appendChild(intro);
        }
        const check=$('runChecks');
        if(check&&check.parentNode&&!check.closest('details')){
          const options=make('details','simple-inspection-options');options.id='simpleInspectionOptions';
          add(options,'summary','','巡检选项');check.parentNode.insertBefore(options,check);
          const body=add(options,'div');body.appendChild(check);add(body,'p','','重新运行巡检。刷新只读取当前数据。');
        }
      }
      const simpleTabDefaults={signals:['signals/metrics','signals/logs','signals/promql'],alerts:['alerts/center'],gateway:['gateway/overview','gateway/model-pool'],platform:['platform/general'],devices:['devices/list'],tenants:['tenants/list']};
      const simpleTabGroups=[];
      function simpleVisibleTab(tab){
        if(tab.hidden||tab.disabled||tab.getAttribute('aria-disabled')==='true'||tab.classList.contains('hidden')||tab.classList.contains('simple-role-hidden'))return false;
        let parent=tab.parentElement;
        while(parent){if(parent.hidden||parent.classList.contains('hidden')||(parent.tagName==='DETAILS'&&!parent.open))return false;parent=parent.parentElement}
        return true;
      }
      function simpleClosePopovers(restore=false){
        document.querySelectorAll('.simple-module-more[open],.simple-inspection-options[open]').forEach(detail=>{
          const focused=detail.contains(document.activeElement);detail.open=false;
          if(restore&&focused){const summary=detail.querySelector('summary');if(summary)summary.focus()}
        });
      }
      function simpleUpdateModuleTabs(){
        simpleTabGroups.forEach(group=>{
          const focused=document.activeElement;const focusedTab=group.tabs.includes(focused);
          const source=group.section.getAttribute('data-active-module');
          const signature=source||'';
          if(group.signature!==undefined&&group.signature!==signature)group.more.open=false;
          group.signature=signature;
          const direct=[];const extra=[];
          group.tabs.forEach(tab=>{
            const denied=(typeof opsTenantMode!=='undefined'&&opsTenantMode)||
              (typeof opsMemberMode!=='undefined'&&opsMemberMode&&!['alerts/center','alerts/strategies','tenants/list'].includes(tab.dataset.moduleTab));
            tab.classList.toggle('simple-role-hidden',Boolean(denied));
            (!denied&&(group.primary.includes(tab.dataset.moduleTab)||tab.dataset.moduleTab===source)?direct:extra).push(tab);
          });
          direct.forEach(tab=>{if(tab.parentNode!==group.bar)group.bar.insertBefore(tab,group.more)});
          extra.forEach(tab=>{if(tab.parentNode!==group.items)group.items.appendChild(tab)});
          const available=extra.some(tab=>!tab.hidden&&!tab.classList.contains('hidden')&&!tab.classList.contains('simple-role-hidden'));
          group.more.hidden=!available;
          if(focusedTab&&focused.isConnected&&simpleVisibleTab(focused)&&(!document.activeElement||document.activeElement===document.body))focused.focus({preventScroll:true});
        });
      }
      function simpleInitModuleTabs(){
        Object.entries(simpleTabDefaults).forEach(([name,primary])=>{
          const section=$('view-'+name);const bar=section&&section.querySelector('.module-switcher');if(!bar)return;
          const tabs=Array.from(bar.querySelectorAll('[data-module-tab]'));if(tabs.length<2)return;
          // Reuse a pre-existing progressive menu in a future source baseline.
          let more=bar.querySelector('details.module-more,details.restraint-module-more,details.simple-module-more');let items;
          if(more){more.classList.add('simple-module-more');items=more.querySelector('.module-more-items,.restraint-module-options,.restraint-module-more-items,.simple-module-more-items');}
          else{more=make('details','simple-module-more');more.id='simpleMore-'+name;add(more,'summary','','更多');bar.appendChild(more);}
          if(!items){items=add(more,'div','simple-module-more-items')}else items.classList.add('simple-module-more-items');
          const group={section,bar,tabs,more,items,primary,signature:undefined};simpleTabGroups.push(group);
          if(bar.dataset.restraintBound!=='true')bar.addEventListener('keydown',event=>{
            const tab=event.target&&typeof event.target.closest==='function'?event.target.closest('[data-module-tab]'):null;
            if(!tab||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
            const visible=Array.from(bar.querySelectorAll('[data-module-tab]')).filter(simpleVisibleTab);
            const index=visible.indexOf(tab);if(index<0||!visible.length)return;
            event.preventDefault();event.stopImmediatePropagation();
            const next=event.key==='Home'?0:event.key==='End'?visible.length-1:(index+(event.key==='ArrowRight'?1:-1)+visible.length)%visible.length;
            visible[next].focus();visible[next].click();
          },true);
          more.addEventListener('keydown',event=>{if(event.key==='Escape'&&more.open){event.preventDefault();event.stopPropagation();more.open=false;const summary=more.querySelector('summary');if(summary)summary.focus()}});
        });
        simpleUpdateModuleTabs();
      }
      const simplePresentationBaseApplyViewModules=applyViewModules;
      applyViewModules=function(name,source){const result=simplePresentationBaseApplyViewModules(name,source);simpleUpdateModuleTabs();return result};
      if(typeof applyAuthMode==='function'){
        const simplePresentationBaseApplyAuthMode=applyAuthMode;
        applyAuthMode=function(me){const result=simplePresentationBaseApplyAuthMode(me);simpleUpdateModuleTabs();return result};
      }
      document.addEventListener('click',event=>{
        document.querySelectorAll('.simple-module-more[open],.simple-inspection-options[open]').forEach(detail=>{if(!detail.contains(event.target))detail.open=false});
      });
      document.addEventListener('keydown',event=>{
        if(event.key!=='Escape')return;
        const target=event.target&&typeof event.target.closest==='function'?event.target.closest('.simple-inspection-options'):null;
        if(target&&target.open){event.preventDefault();target.open=false;const summary=target.querySelector('summary');if(summary)summary.focus()}
      });
      simplePresentationHeader();simpleInitModuleTabs();
`;
