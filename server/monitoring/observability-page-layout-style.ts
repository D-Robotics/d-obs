// Scoped after the base theme so embedded applications and auth screens keep their own layout.
export const TASK_LAYOUT_CSS = `
#calmRail,#taskDrawerToggle[hidden],.task-siblings[hidden],.task-layout #calmRail [hidden],#taskCatalog [hidden]{display:none!important}
body.ops-observability.task-layout:not(.auth-gate) #moduleTabs #calmRail:not([hidden]){display:flex!important;flex-direction:column;gap:4px;width:100%;padding:8px 0;min-width:0}
body.ops-observability.task-layout #moduleTabs > :not(#calmRail,#startWorkbenchTour){display:none!important}
body.ops-observability.task-layout #moduleTabs{display:flex;flex-direction:column;align-items:stretch;gap:8px;min-width:0}
body.task-layout #moduleTabs #startWorkbenchTour{margin-top:8px}
#calmRail button,#taskCatalog button,#mainContent .task-siblings{
  background:none;border:0;border-radius:8px;cursor:pointer;display:flex;align-items:center;gap:12px;text-align:left;
  font:inherit;font-weight:500;font-size:14px;color:var(--text);padding:8px 12px;min-height:44px;line-height:1.45;white-space:normal
}
#calmRail button{width:100%;flex-shrink:0}
#calmRail svg{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
#calmRail button:hover,#taskCatalog :is(summary,button):hover,#mainContent :is(.task-siblings,summary.compare-line):hover{background:var(--panel2)}
#calmRail :is([aria-current],.task-active),#taskCatalog button[aria-current]{color:var(--text);font-weight:680;background:color-mix(in srgb,var(--orange) 13%,transparent);box-shadow:inset 3px 0 var(--orange)}
#calmRail .task-count{margin-left:auto;font-size:12px;color:var(--text);font-variant-numeric:tabular-nums}
#calmRail .task-tools{margin-top:12px}
#calmRail .task-shortcuts{display:none}
body.obs-pro #calmRail .task-shortcuts{display:grid;gap:0;border-block:1px solid var(--line);padding-block:8px;margin-top:8px}
body.obs-pro #calmRail button{min-height:36px}
body.obs-pro #calmRail .task-shortcuts button{padding-left:42px;font-size:13px}
#taskCatalog{width:min(560px,calc(100vw - 32px));max-height:85dvh;box-sizing:border-box;padding:20px 24px 24px;color:var(--text);background:var(--panel);border:1px solid var(--line);border-radius:16px;overflow:auto;overscroll-behavior:contain}
#taskCatalog::backdrop{background:#14181559}
#taskCatalog .task-top{display:flex;align-items:center;justify-content:space-between;gap:12px}
#taskCatalog h2{font-size:19px;margin:0}
#taskCatalog .task-find{width:100%;padding:10px 12px;min-height:44px;background:var(--panel);color:var(--text);border:1px solid var(--line2,var(--line));font:inherit;font-size:16px;border-radius:8px;box-sizing:border-box;margin:8px 0 16px}
#taskCatalog .task-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 8px;padding:4px 0 12px}
#taskCatalog .task-subset{grid-column:1/-1;margin:8px 12px 0;font-size:13px;color:var(--muted);font-weight:500}
#taskCatalog button.task-purpose{flex-direction:column;align-items:flex-start;gap:4px}
#taskCatalog .task-purpose small{font-size:13px;line-height:1.4;font-weight:400;color:var(--muted)}
#taskCatalog .task-group{border-top:1px solid var(--line)}
#taskCatalog summary{cursor:pointer;padding:12px 4px;font-size:15px;line-height:1.5;font-weight:600}
#taskCatalog :focus-visible,#calmRail :focus-visible,body.task-layout #mainContent :is(.task-siblings,summary):focus-visible{outline:2px solid var(--orange);outline-offset:-2px}
body.task-layout #mainContent .task-siblings{min-height:36px;min-width:36px;justify-content:center;font-size:18px;color:var(--muted);padding:4px;margin-left:-8px}
body.task-layout #mainContent .page-head-copy{row-gap:8px;align-items:center}
body.task-layout:not(.obs-pro) #mainContent .page-head-copy #pageTitle{font-size:clamp(21px,2vw,28px);font-weight:680;line-height:1.4;letter-spacing:0}
body.task-layout:not(.obs-pro) #mainContent :is(.page-kicker,#pageIntro,.module-switcher:not(.keep-switcher),#obsUnifiedRulesBarA,#obsUnifiedRulesBarB,#obsUnifiedCatalogBarA,#obsUnifiedCatalogBarB,#obsUnifiedFlywheelBarA,#obsUnifiedFlywheelBarB){display:none!important}
body.task-layout #mainContent :is(#obsUnifiedRulesBarA,#obsUnifiedRulesBarB){display:none!important}
#nativeSessionTraceContent .session-failures{display:flex;align-items:center;gap:8px;min-height:40px;padding:4px 12px;cursor:pointer;font-size:14px}
#nativeSessionTraceContent .session-failures input{width:16px;height:16px;accent-color:var(--orange)}
#nativeSessionTraceContent .session-failures input:focus-visible{outline:2px solid currentColor;outline-offset:3px}
#nativeSessionTraceContent .trace-evidence-item[hidden]{display:none!important}
#nativeSessionTraceContent .trace-evidence-item[data-failed=true]{border-inline-start:3px solid var(--red);padding-inline-start:12px}
#nativeSessionTraceContent .trace-fragment-head .session-error-count{color:var(--red);font-weight:600}
body.task-layout #mainContent .view:not(.hidden){min-width:0}
body.task-layout:not(.obs-pro) #mainContent :is(.rule-list-entry,.ic-queue-row,.field-row,.cw-item,.learning-row,.trace-fragment,.ao-entry,.tenant-row,.action-loop-card){border-radius:0;box-shadow:none;border-inline:0;border-bottom:0;border-top:1px solid var(--line)}
body.task-layout:not(.obs-pro) #mainContent :is(.rule-list-entry,.field-row,.action-loop-card,.cw-item,.ao-entry){padding-block:16px}
body.task-layout #mainContent :where(.rule-list-name,.field-title,.cw-head h3,.action-loop-card-title h3,.panel-head h2){font-size:15px;line-height:1.5}
body.task-layout #mainContent .rule-workspace{border:0;background:transparent;box-shadow:none}
body.task-layout #mainContent .rule-workspace-filters{padding-inline:0;gap:12px}
body.task-layout #mainContent .rule-workspace-status{padding-inline:0}
body.task-layout:not(.obs-pro) #rulesList .rule-list-source{display:none}
body.task-layout:not(.obs-pro) #investigationContent .evidence-copy:not(:has(.event-extra[open])) .task-trim{display:none}
body.task-layout:not(.obs-pro) #investigationContent .evidence-copy:not(:has(.event-extra[open])) .task-short:after{content:'…'}
body.task-layout #taskCatalog .task-count{margin-left:10px;font-size:12px;font-weight:500;color:var(--muted)}
body.task-layout #mainContent .task-siblings{min-width:36px!important;min-height:36px!important;font-size:17px!important}
body.task-layout #mainContent .task-note[open]{margin-block:8px}
body.task-layout #mainContent .task-note>summary{list-style-position:inside}
body.task-layout #mainContent .rule-workspace-filters .task-filters[open] .task-fields label{display:grid;min-width:0}
body.task-layout #mainContent .rule-workspace-filters .task-filters[open] .task-fields select{max-width:100%}
body.task-layout #mainContent .rule-workspace-filters .task-filters[open] .task-fields{margin-top:8px}
body.task-layout #mainContent .rule-workspace-filters .task-filters[open] summary{width:fit-content}
@media(max-width:720px){
  body.task-layout #mainContent .task-siblings{min-width:40px!important;min-height:44px!important}
}
body.task-layout #mainContent .task-filters[hidden],body.task-layout.obs-pro #mainContent .signal-log-body .task-inline{display:none!important}
body.task-layout #mainContent .signal-log-body .task-inline{min-height:30px}
body.task-layout #mainContent .signal-log-body{overflow-wrap:anywhere}
body.task-layout:not(.obs-pro) #mainContent .rule-workspace-filters:has(.task-filters) label:has(#ruleSearch){grid-column:1}
body.task-layout #mainContent .task-fields label{display:grid;gap:4px}
body.task-layout #mainContent .task-filters>summary{min-width:76px;padding-inline:12px!important;border:1px solid var(--line);border-radius:8px;text-align:center}
body.task-layout #mainContent .task-filters:not([open]){max-width:clamp(96px,30vw,220px)}
body.task-layout #mainContent #serviceLevelContent{display:flex;flex-direction:column;gap:16px}
body.task-layout #mainContent #serviceLevelContent :is(.objective-stats,.priority-rest){border-radius:0;box-shadow:none;margin:0;border-width:1px 0 0;padding:0;background:transparent}
body.task-layout #mainContent #serviceLevelContent .objective-stats{order:5}
body.task-layout #mainContent #serviceLevelContent :is(.objective-stats,.priority-rest)>summary{padding:12px 4px;font-size:14px;cursor:pointer}
body.task-layout #mainContent #serviceLevelContent .hero{margin:0;gap:0}
body.task-layout #mainContent #serviceLevelContent .hero-title{font-size:18px;font-weight:600}
body.task-layout #calmRail .task-tools .task-count{font-size:11px;color:var(--muted)}
body.task-layout .task-drawer #moduleTabs #calmRail{max-width:100%}
body.task-layout:not(.obs-pro) #rulesList .rule-list-threshold{font-size:13px;line-height:1.55}
body.task-layout:not(.obs-pro) #rulesList .rule-list-state{font-size:13px}
body.task-layout:not(.obs-pro) #mainContent .rule-list-labels{background:transparent;color:var(--muted)}
body.task-layout #mainContent .task-note,body.task-layout #mainContent .task-filters{min-width:0;max-width:100%;margin:0;font-size:14px;line-height:1.55}
body.task-layout #mainContent :is(.task-note,.task-filters)>summary{font-size:13px;min-height:36px;line-height:1.5;padding:8px 0;color:var(--muted);cursor:pointer;box-sizing:border-box}
body.task-layout #mainContent .task-filters[open]>summary{margin-bottom:4px}
body.task-layout #mainContent .task-filters[open]{grid-column:1/-1}
body.task-layout #mainContent .task-filters label{min-width:0}
body.task-layout #mainContent .task-fields{display:flex;flex-wrap:wrap;gap:12px;align-items:end}
body.task-layout #mainContent .task-fields>*{flex:1 1 144px}
body.task-layout:not(.obs-pro) #mainContent .rule-workspace-filters:has(.task-filters){grid-template-columns:minmax(0,1fr) auto}
body.task-layout:not(.obs-pro) #mainContent .task-extra-text{display:none}
body.task-layout #mainContent .task-inline{display:inline-flex;align-items:center;font:inherit;font-size:13px;color:var(--text);background:transparent;border:0;text-decoration:underline;text-underline-offset:4px;min-height:36px;cursor:pointer}
body.task-layout:not(.obs-pro) #mainContent .action-loop-card:is([data-status=completed],[data-status=denied]) .action-audit-toggle{display:inline-flex;align-items:center;min-height:40px;border:none;background:transparent;color:var(--text);font:inherit;font-size:14px;cursor:pointer;padding-inline:0}
body.task-layout:not(.obs-pro) #mainContent .action-loop-card:is([data-status=completed],[data-status=denied])[data-audit=closed] .action-audit-body{display:none}
body.task-layout #mainContent :is(.operator-metrics-kpi,.database-metrics .panel,.gateway-slo article,.agent-network-stats .trace-stat,.summary-card){box-shadow:none;border-radius:6px;background:var(--panel2);border-color:transparent}
body.task-layout #mainContent :is(.database-panel-head,.cw-head,.panel-head,.settings-copy,.notification-overview-head,.rdk-logs-heading){row-gap:8px;min-width:0}
body.task-layout #mainContent :is(.cw-hint,.dc-workspace p,.gateway-traffic-caption,.settings-copy p,.model-pool-toolbar p,.rdk-logs-note){line-height:1.6;max-width:70ch}
body.task-layout #mainContent :is(.trace-toolbar,.metric-query-fields,.ic-filter-selects,.ao-toolbar,.board-workspace-head,.signals-toolbar,.cw-actions,.dc-toolbar,.plugin-toolbar,.settings-source,.field-tools){row-gap:8px}
body.task-layout #mainContent :is(.ic-row-title,.trace-fragment h3,.gateway-route-list li,.cw-head h3,.comparison,.rule-list-entry,.action-loop-card){font-variant-numeric:tabular-nums}
body.task-layout #mainContent #serviceLevelContent .comparison{display:block;min-width:0;margin:0}
body.task-layout #serviceLevelContent .comparison>.compare-item{border-top:1px solid var(--line);background:none;margin:0;padding:0;border-radius:0}
body.task-layout #serviceLevelContent .comparison .compare-line{display:grid;grid-template-columns:minmax(0,1fr) 18% 15% 22% 20px;gap:8px;padding:18px 8px;align-items:center;text-align:right;font-size:15px;color:var(--text);line-height:1.5;list-style:none;cursor:pointer;font-weight:450}
#serviceLevelContent .compare-line::-webkit-details-marker{display:none}
body.task-layout #serviceLevelContent .compare-line:after{display:none}
body.task-layout #serviceLevelContent .compare-line>:first-child{text-align:left;font-weight:600;overflow-wrap:anywhere}
body.task-layout #serviceLevelContent .compare-name small{display:block;color:var(--muted);font-size:12px;font-weight:450}
body.task-layout #serviceLevelContent .compare-line.compare-head{font-size:13px;color:var(--muted);cursor:default;padding-bottom:10px}
body.task-layout #serviceLevelContent .compare-mobile,body.task-layout:not(.obs-pro) #serviceLevelContent :is(.compare-budget,.compare-line>:nth-child(5)){display:none}
body.task-layout #serviceLevelContent .compare-actual{font-size:17px}
body.task-layout #serviceLevelContent :is(.sla_breached,.budget_exhausted) :is(.compare-gap,.compare-budget){color:var(--danger,var(--red));font-weight:600}
body.task-layout #serviceLevelContent .compare-chevron{font-size:20px;line-height:1;text-align:center;color:var(--muted)}
body.task-layout #serviceLevelContent .compare-item[open]>summary .compare-chevron{transform:rotate(90deg)}
body.task-layout #serviceLevelContent .compare-item>.slo-card{margin:0 0 16px;box-shadow:none}
body.task-layout.obs-pro #serviceLevelContent .comparison .compare-line{grid-template-columns:minmax(0,1fr) 15% 13% 19% 15% 16px;padding-block:10px;font-size:14px}
body.task-layout #serviceLevelContent .hero:has(~ .objective-stats){border:0;background:none;box-shadow:none;padding:0}
body.task-layout #serviceLevelContent .hero:has(~ .objective-stats) .hero-icon{display:none}
body.task-layout #serviceLevelContent .objective-stats>.right{padding:12px;font-size:13px}
@media(min-width:961px){
  body.task-layout:not(.obs-pro) #mainContent{padding-inline:clamp(24px,3vw,64px)}
  body.task-layout:not(.obs-pro) #mainContent .page-head{padding-bottom:16px}
  body.task-layout .app-shell:has(.task-drawer){grid-template-columns:212px minmax(0,1fr)}
}
@media(max-width:960px){
  body.task-layout #calmRail button{min-height:44px}
  body.task-layout .app-shell:has(.task-drawer){display:block}
  body.task-layout .task-drawer[popover]:not(:popover-open){display:none!important}
  body.task-layout .task-drawer:popover-open{position:fixed!important;inset:8px auto auto 8px;display:flex;flex-direction:column;background:var(--panel);max-height:90dvh;height:auto;width:min(300px,94vw);overflow:auto;padding:12px}
  body.task-layout .task-drawer #moduleTabs{display:flex!important;position:static;height:auto;overflow:auto}
}
@media(max-width:760px){
  #taskCatalog{padding:16px}
  #taskCatalog .task-options{grid-template-columns:1fr}
  body.task-layout #serviceLevelContent .comparison .compare-line,body.task-layout.obs-pro #serviceLevelContent .comparison .compare-line{grid-template-columns:minmax(0,1fr) auto 12px;gap:6px;padding:14px 4px;font-size:14px}
  body.task-layout #serviceLevelContent .comparison .compare-line.compare-head{display:none}
  body.task-layout #serviceLevelContent .compare-mobile{display:inline}
  body.task-layout #serviceLevelContent .compare-name{grid-column:1;grid-row:1}
  body.task-layout #serviceLevelContent .compare-gap{grid-column:2;grid-row:1;text-align:right;font-size:13px}
  body.task-layout #serviceLevelContent .compare-actual{grid-column:1;grid-row:2;text-align:left;font-size:14px;font-weight:450}
  body.task-layout #serviceLevelContent .compare-target{grid-column:2;grid-row:2;font-size:14px}
  body.task-layout #serviceLevelContent .compare-budget{grid-column:1/3;grid-row:3;text-align:left}
  body.task-layout #serviceLevelContent .compare-chevron{grid-column:3;grid-row:1/3}
  body.task-layout #mainContent :is(.task-filters,.task-note)>summary{min-height:44px;padding-block:12px}
}
/* Desktop workbench. Keep media queries independent of the legacy phone drawer. */
.atlas-toggle,.atlas-modes,.atlas-group,#calmRail .task-shortcuts svg{display:none}
@media(min-width:961px){
  body.ops-observability.atlas.task-layout{
    --focus-canvas:#fff;--focus-surface:#fff;--focus-subtle:#f6f8fb;--focus-line:#e0e6ee;--focus-line-strong:#cbd5e2;
    --focus-text:#172536;--focus-muted:#52647c;--focus-brand:#2459cb;--focus-brand-strong:#1847af;--focus-brand-soft:#eaf2ff;
    --status-positive:#08775f;--status-negative:#c72e28;--status-warning:#98600b;--shell-side:var(--focus-subtle);
    --rail-size:200px;--inset:clamp(24px,2.6vw,48px);--row-space:16px;--group-space:24px;
    background:var(--focus-surface)!important;color:var(--focus-text)!important;font-variant-numeric:tabular-nums;
  }
  html[data-theme=dark] body.ops-observability.atlas.task-layout{
    --focus-canvas:#111925;--focus-surface:#151f2d;--focus-subtle:#1b293b;--focus-line:#314157;--focus-line-strong:#51647c;
    --focus-text:#e5efff;--focus-muted:#adbed4;--focus-brand:#8db5ff;--focus-brand-strong:#b5ceff;--focus-brand-soft:#233c62;
    --status-positive:#68d7bc;--status-negative:#ff928e;--status-warning:#ffd182;
  }
  body.ops-observability.atlas.task-layout.obs-pro{--row-space:10px;--group-space:16px}
  body.atlas.task-layout :focus-visible{outline:2px solid var(--focus-brand)!important;outline-offset:2px}
  body.atlas.task-layout .app-shell{display:block!important;padding:0 0 0 var(--rail-size)!important;width:100%!important;max-width:none!important;margin:0!important;box-sizing:border-box}
  body.ops-observability.atlas.task-layout > header,
  body.ops-observability.atlas.task-layout .app-shell>.side-nav{
    position:fixed!important;inset:0 auto auto 0!important;background:var(--focus-subtle)!important;
    border:0!important;border-right:1px solid var(--line)!important;width:var(--rail-size)!important;box-sizing:border-box;box-shadow:none!important;
  }
  body.ops-observability.atlas.task-layout > header{
    display:grid!important;grid-template-columns:minmax(0,1fr) 36px!important;grid-template-rows:48px 40px!important;
    gap:12px!important;height:128px!important;min-height:0!important;padding:12px 14px 16px!important;
  }
  body.atlas.task-layout>header .brand{padding:0 10px!important;min-width:0!important;width:auto!important}
  body.atlas.task-layout>header .diting-wordmark{font-size:24px!important;color:var(--text)!important;letter-spacing:1px}
  body.atlas.task-layout>header .brand-copy{display:none!important}
  body.atlas.task-layout>header .atlas-toggle{display:grid;place-items:center;width:36px;height:36px;background:none;border:none;cursor:pointer;color:var(--muted);border-radius:6px}
  .atlas-toggle svg{width:18px;fill:none;stroke:currentColor;stroke-width:1.7}
  body.atlas.task-layout>header .atlas-toggle:hover{background:var(--focus-brand-soft)}
  body.ops-observability.atlas.task-layout>header #globalSearchTrigger{
    grid-column:1/-1;display:flex!important;align-items:center;gap:8px!important;width:100%!important;min-width:0!important;
    margin:0!important;padding:0 10px!important;height:40px!important;background:var(--panel)!important;
    color:var(--muted)!important;border:1px solid var(--line)!important;border-radius:7px!important
  }
  body.atlas #globalSearchTrigger strong{font-size:13px!important;font-weight:500!important}
  body.atlas #globalSearchTrigger kbd{background:none;border:0;margin-left:auto;font-size:12px}
  body.ops-observability.atlas.task-layout .app-shell>.side-nav{
    top:128px!important;height:calc(100dvh - 128px)!important;min-height:0!important;
    max-height:none!important;padding:0 14px 12px!important;display:flex!important;flex-direction:column!important;gap:8px!important;overflow:auto!important
  }
  body.ops-observability.atlas.task-layout .side-nav #moduleTabs{overflow:visible!important;padding:0!important;flex:1 0 auto!important;gap:4px}
  body.atlas #calmRail .atlas-group{display:block;font-size:12px;color:var(--muted);padding:16px 12px 6px;font-weight:500}
  body.atlas #calmRail .atlas-group:first-of-type{order:-1;padding-top:6px}
  body.atlas #calmRail button,body.atlas.obs-pro #calmRail .task-shortcuts button{
    color:var(--muted);min-height:40px;font-size:14px;padding:8px 12px;gap:12px;border-radius:7px
  }
  body.atlas #calmRail .task-shortcuts{display:grid;gap:4px;border:none;margin:0;padding:0}
  body.atlas #calmRail .task-shortcuts svg{display:block}
  body.atlas:not(.obs-pro) #calmRail .task-shortcuts button:nth-child(n+3){display:none}
  body.atlas #calmRail button:hover{background:var(--panel);color:var(--text)}
  body.atlas #moduleTabs #calmRail :is([aria-current],.task-active){
    background:var(--focus-brand-soft);color:var(--focus-brand-strong);font-weight:650;box-shadow:none
  }
  body.atlas #calmRail .task-tools{border-top:1px solid var(--line);border-radius:0;margin-top:8px}
  body.atlas .side-nav .atlas-utilities{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;padding:0 6px}
  body.atlas .side-nav #headerTelemetryStatus{display:flex!important;min-height:24px;font-size:12px;color:var(--muted)}
  body.atlas .side-nav #platformAssistantTrigger{display:flex!important;background:transparent!important;border:0!important;padding:6px!important;color:var(--text)!important}
  body.atlas #obsAccountBar{flex:none;min-width:0;overflow-wrap:anywhere}
  body.atlas #obsAccountBar select{width:100%;max-width:100%}
  body.atlas.atlas-folded.task-layout .app-shell{padding-left:52px!important}
  body.ops-observability.atlas.atlas-folded.task-layout>header{display:flex!important;align-items:flex-start!important;width:52px!important;padding:12px 7px!important;height:100dvh!important}
  body.ops-observability.atlas.atlas-folded.task-layout:is(body) .app-shell>.side-nav,
  body.ops-observability.atlas.atlas-folded.task-layout>header :is(.brand,#globalSearchTrigger){display:none!important}

  /* One heading and a predictable command area for each workspace. */
  body.ops-observability.atlas.task-layout .app-shell #mainContent{
    margin:0 auto!important;padding:28px var(--inset) 48px!important;min-width:0!important;width:100%!important;
    max-width:1920px!important;min-height:100dvh!important;box-sizing:border-box;background:var(--panel)!important
  }
  body.atlas.task-layout #mainContent .page-head{
    align-items:center!important;margin:0 0 var(--group-space)!important;padding:0!important;
    border:0!important;gap:12px!important;background:transparent!important;flex-wrap:wrap
  }
  body.atlas.task-layout #mainContent .page-head-copy{flex:1 1 auto!important;display:flex!important;align-items:center;gap:8px!important;flex-wrap:wrap}
  body.atlas.task-layout #mainContent .page-head #pageTitle{font-size:26px!important;line-height:40px!important;letter-spacing:0!important;font-weight:670!important}
  body.atlas.task-layout #mainContent .page-head :is(#obsProView,.page-kicker,#pageIntro){display:none!important}
  body.atlas.task-layout #mainContent .page-head .atlas-modes{display:flex;align-items:center;padding:3px;border-radius:8px;background:var(--panel2);margin-left:auto}
  body.atlas.task-layout #mainContent .atlas-modes button{
    padding:0 14px;min-height:32px;font-size:13px;font-weight:500;color:var(--muted);border:none;border-radius:6px;background:none;cursor:pointer
  }
  body.atlas.task-layout #mainContent .atlas-modes button[aria-pressed=true]{color:var(--text);background:var(--panel);font-weight:650;box-shadow:0 1px 4px #10284924}
  body.atlas.task-layout #mainContent .page-head #workbenchGuideIntro button{background:none!important;color:var(--muted)!important;border-color:transparent!important}
  body.atlas.task-layout #mainContent :is(.overview-stack,.database-stack,.gateway-workspace,.detail-sections){gap:var(--group-space)}
  body.atlas.task-layout #mainContent .view :is(.panel,.ia-fold,.notification-overview,.ao-panel,.detail-section,.strategy-workspace,.metric-workspace,.silence-workspace,.cw-panel){
    border-color:var(--line)!important;box-shadow:none!important;border-radius:10px!important
  }
  body.atlas.task-layout #mainContent .view :is(.section-head,.panel-head,.database-panel-head,.gateway-workspace,.action-loop-head,.ai-copilot-identity) :is(h2,h3){
    font-size:17px!important;font-weight:640!important;line-height:1.5!important;color:var(--text)
  }
  body.atlas.task-layout #mainContent .view :is(input:not([type=checkbox],[type=radio],[type=range],[type=color]),select,textarea,.btn){
    border-radius:6px!important;font-size:13px!important;box-shadow:none!important
  }
  body.atlas.task-layout #mainContent .view :is(input[type=search],input[type=text],select,.btn){min-height:34px}
  body.atlas.task-layout #mainContent .view :is(input,select,textarea){border-color:var(--line2);accent-color:var(--focus-brand)}
  body.atlas.task-layout #mainContent .view :is(.btn.primary,button.primary):not(:disabled,.danger){background:#2459cb!important;border-color:#2459cb!important;color:white!important}
  body.atlas.task-layout #mainContent .view :is(.segmented,.ic-states,.trace-mode-switch,.obs-unified-pills) :is(.active,[aria-pressed=true],[aria-selected=true]){
    background:var(--focus-brand-soft)!important;color:var(--focus-brand-strong)!important;border-color:transparent!important;box-shadow:none!important
  }
  /* Query, triage, inventory and configuration share the same reading edge. */
  body.atlas.task-layout #mainContent .view :is(.metric-query-form,.signal-log-form,.rule-workspace-filters,.ic-filters,.trace-toolbar,.ao-toolbar,.strategy-workspace-toolbar,.dc-toolbar,.model-pool-toolbar,.investigation-filter-row,.signals-toolbar,.board-workspace-head){
    background:var(--focus-subtle)!important;border:1px solid var(--line)!important;border-radius:8px!important;padding:12px 16px!important;box-shadow:none!important
  }
  body.atlas.task-layout #mainContent .view :is(.overview-incident-row,.evidence-row,.ic-queue-row,.trace-row,.learning-row,.action-loop-card,.rule-list-entry,.cw-item,.ao-entry,.tenant-row,.metric-entry,.field-row){
    border:0!important;border-bottom:1px solid var(--line)!important;border-radius:0!important;
    padding-block:var(--row-space)!important;box-shadow:none!important
  }
  body.atlas.task-layout #mainContent .view :is(.evidence-row,.ic-queue-row,.trace-row,.rule-list-entry,.cw-item,.ao-entry,.tenant-row,.metric-entry,.field-row):is(:hover,:focus-within){background:var(--focus-subtle)}
  body.atlas.task-layout #mainContent .view :is(.evidence-row,.ic-queue-row,.trace-row,.rule-list-entry,.cw-item,.ao-entry,.tenant-row,.metric-entry,.field-row):is(.active,.selected,[aria-selected=true],[aria-current=true]){
    background:var(--focus-brand-soft)!important;box-shadow:inset 3px 0 var(--focus-brand)!important
  }
  body.atlas.task-layout #mainContent .view :is(.metrics,.database-metrics,.investigation-summary){gap:12px!important}
  body.atlas.task-layout #mainContent .view :is(.metric,.database-metric,.trace-stat){background:var(--focus-subtle)!important;border:0!important;box-shadow:none!important;border-radius:8px!important}
  body.atlas.task-layout #mainContent .view :is(.metric,.database-metric,.trace-stat):before{display:none!important}
  body.atlas.task-layout #mainContent .view :is(.metric .value,.database-metric-value){font-size:24px!important;font-weight:630!important}
  body.atlas.task-layout #mainContent .view :is(.metric .label,.database-metric-label,th){font-size:13px!important;font-weight:500!important;color:var(--muted)!important}
  body.atlas.task-layout #mainContent .view table{border-spacing:0;font-variant-numeric:tabular-nums}
  body.atlas.task-layout #mainContent .view table th{background:var(--focus-subtle)!important}
  body.atlas.task-layout #mainContent .view table :is(td,th){border-color:var(--line)!important;padding-block:var(--row-space)!important;line-height:1.5}
  body.atlas.task-layout #mainContent .view tbody tr:hover{background:var(--focus-subtle)}
  body.atlas.task-layout #taskCatalog{border-radius:12px;padding:24px}
  body.atlas.task-layout #taskCatalog button[aria-current]{background:var(--focus-brand-soft);color:var(--focus-brand-strong);box-shadow:none}
}
@media(min-width:961px){
  body.atlas.task-layout .side-nav #platformAssistantTrigger{position:static!important;transform:none!important;box-shadow:none!important;min-height:32px!important;height:34px!important;font-size:13px}
  body.atlas .side-nav .atlas-utilities{justify-content:space-between}
  body.atlas.task-layout #mainContent:focus{outline:none!important}
  body.atlas.task-layout #mainContent .rule-list-entry>.btn{opacity:1!important}
  body.atlas.task-layout #mainContent .atlas-board{
    display:grid;grid-template-columns:minmax(0,1fr) clamp(340px,28vw,468px);gap:clamp(20px,2.35vw,44px);
    align-items:start;color:var(--text);font-size:14px;line-height:1.55;font-variant-numeric:tabular-nums
  }
  .atlas-board :is(.atlas-list,.atlas-detail,.atlas-sheet){min-width:0}
  .atlas-board button{background:none;color:inherit;border:0;cursor:pointer;font:inherit}
  .atlas-tabs,.atlas-pair,.atlas-key,.atlas-statuses,.atlas-score,.atlas-name,.atlas-recent{display:flex;align-items:center;gap:12px}
  .atlas-pair,.atlas-key,.atlas-tabs{justify-content:space-between;flex-wrap:wrap}
  .atlas-tabs{border-bottom:1px solid var(--line);gap:8px}
  .atlas-statuses{gap:20px;flex-wrap:wrap}
  .atlas-statuses button{padding:12px 0;min-height:48px;color:var(--muted);border-bottom:2px solid transparent;white-space:pre;font-size:15px}
  .atlas-statuses button[aria-pressed=true]{color:var(--focus-brand);border-color:currentColor;font-weight:650}
  body.atlas #mainContent .atlas-tabs select.atlas-sort{width:auto;min-width:0;color:var(--muted);background-color:var(--panel);border-color:transparent}
  .atlas-line{display:grid;align-items:center;grid-template-columns:minmax(112px,1fr) 100px 76px minmax(120px,1fr);gap:16px;padding:0 14px;text-align:right;width:100%;color:var(--muted)}
  .atlas-line>:first-child{text-align:left}
  .atlas-columns{background:var(--focus-subtle);font-size:13px;min-height:48px}
  .atlas-board button.atlas-row{min-height:72px;border-bottom:1px solid var(--line);border-radius:0;color:var(--muted);font-size:15px}
  .atlas-board button.atlas-row:hover{background:var(--focus-subtle)}
  .atlas-board button.atlas-row[aria-pressed=true]{background:var(--focus-brand-soft);box-shadow:inset 3px 0 var(--focus-brand)}
  .atlas-name,.atlas-row strong{color:var(--text);font-weight:610}
  .atlas-name{font-size:14px;overflow-wrap:anywhere;gap:10px;flex-wrap:wrap;padding-left:20px;position:relative}
  .atlas-name:before{content:'';position:absolute;left:0;width:9px;height:9px;background:var(--status-negative);border-radius:2px;transform:rotate(45deg)}
  .healthy .atlas-name:before{background:var(--status-positive);border-radius:50%}
  .at_risk .atlas-name:before{background:var(--status-warning)}
  .no_data .atlas-name:before{background:var(--muted);transform:none}
  .atlas-recent{justify-content:flex-end;gap:8px;font-size:14px}
  .atlas-recent>span:last-child{min-width:54px}
  .atlas-track{position:relative;display:block;flex:1;height:6px;border-radius:2px;background:var(--line)}
  .atlas-track i{display:block;background:var(--status-positive);height:100%;border-radius:2px}
  .over .atlas-track i{background:#de7164}
  .atlas-track b{position:absolute;top:-4px;bottom:-4px;border-left:1px solid var(--muted)}
  .atlas-key{font-size:13px;color:var(--muted);padding-block:16px}
  body.atlas.task-layout #mainContent .atlas-list .objective-stats{border:0;background:none;padding:0;color:var(--muted)}
  .atlas-detail{border:1px solid var(--line);border-radius:12px;padding:24px;overflow-wrap:anywhere;position:sticky;top:16px}
  .atlas-sheet[hidden]{display:none!important}
  .atlas-detail .atlas-sheet h2{font-size:19px!important;line-height:1.5;margin:0}
  .atlas-state{font-size:12px;padding:4px 8px;border-radius:5px;color:var(--muted);background:var(--panel2)}
  .atlas-board :is(.sla_breached,.budget_exhausted) :is(.atlas-state,.atlas-diff),.atlas-board :is(.sla_breached,.budget_exhausted)>strong,.atlas-board .over{color:var(--status-negative)}
  .atlas-board .healthy :is(.atlas-state,.atlas-diff){color:var(--status-positive)}
  .atlas-board .at_risk .atlas-state{color:var(--status-warning)}
  .atlas-owner,.atlas-score,.atlas-counts,.atlas-bar,.atlas-chart span{color:var(--muted);font-size:13px}
  .atlas-owner{margin-top:6px}
  .atlas-score{align-items:baseline;margin-top:16px;flex-wrap:wrap}
  .atlas-score strong{font-size:34px;letter-spacing:-1px;color:var(--text);line-height:1.4}
  .atlas-counts{margin-block:16px 20px}
  .atlas-counts strong{display:block;font-size:17px;color:var(--text)}
  .atlas-chart{border-top:1px solid var(--line);padding:20px 0 8px}
  .atlas-bar{display:grid;grid-template-columns:52px minmax(0,1fr) 72px;align-items:center;gap:8px;min-height:34px}
  .atlas-bar .atlas-track{height:12px;background:var(--panel2)}
  .atlas-bar .atlas-track i{background:#547fd6}
  .atlas-bar .atlas-track b{border-left-style:dashed}
  .atlas-bar strong{text-align:right;color:var(--text)}
  .atlas-sheet .atlas-advice{margin:14px 0;color:var(--muted);font-size:14px;line-height:1.65}
  .atlas-sheet .atlas-go{width:100%;min-height:42px;border-radius:6px;color:#fff;background:#2459cb;font-weight:600}
  .atlas-sheet .atlas-go:hover{background:#1947ac}
  body.atlas.task-layout #mainContent .atlas-board .atlas-sheet .slo-card{padding:0!important;margin:12px 0 0!important;background:none!important;border:0!important;display:block!important;box-shadow:none!important}
  body.atlas #mainContent .atlas-board .slo-definition{font-size:13px;color:var(--muted);margin:0;border:none}
  body.atlas #mainContent .atlas-board .slo-facts{grid-template-columns:repeat(2,minmax(0,1fr))}
  body.atlas #mainContent .atlas-board .slo-definition :is(.slo-score,.slo-head){flex-wrap:wrap}
  body.atlas:not(.obs-pro) #mainContent .atlas-board .atlas-slow{display:none}
  body.atlas.obs-pro #mainContent .atlas-board .atlas-line{grid-template-columns:minmax(112px,1fr) 90px 60px 86px 80px minmax(92px,1fr);gap:10px;font-size:13px;padding-inline:10px}
  body.atlas.obs-pro #mainContent .atlas-board .atlas-row{min-height:54px}
}
@media(min-width:961px) and (max-width:1260px){
  body.atlas.task-layout #mainContent .atlas-board{grid-template-columns:minmax(0,1fr) 300px;gap:16px}
  body.atlas #mainContent .atlas-board .atlas-line{grid-template-columns:minmax(80px,1fr) 88px 58px 80px;padding-inline:8px;gap:6px;font-size:13px}
  body.atlas #mainContent .atlas-detail{padding:16px}
  body.atlas #mainContent .atlas-recent .atlas-track{display:none}
  body.atlas.obs-pro.task-layout #mainContent .atlas-board .atlas-line{grid-template-columns:minmax(80px,1fr) 86px 54px 70px 70px 70px;gap:4px;padding-inline:6px}
}
@media(min-width:961px) and (max-width:1120px){
  body.atlas.obs-pro.task-layout #mainContent .atlas-board{grid-template-columns:1fr}
  body.atlas.obs-pro #mainContent .atlas-detail{position:static}
}
@media(min-width:961px){
  body.ops-observability.atlas.task-layout #mainContent .page-head{display:flex!important;flex-direction:row!important;justify-content:space-between!important;align-items:center!important}
  body.ops-observability.atlas.task-layout #mainContent .page-head .page-head-copy{align-self:flex-start!important;max-width:none!important;justify-content:flex-start!important;margin-left:0!important}
  body.ops-observability.atlas.task-layout #mainContent .page-head .page-head-copy #pageTitle{margin:0!important;text-align:left}
  body.atlas.task-layout #mainContent .view .overview-active-incidents{
    background:var(--panel)!important;border:1px solid var(--line)!important;
    padding:20px 24px!important
  }
  body.atlas.task-layout #mainContent .view .overview-active-incidents .overview-incident-row:first-child{padding-top:4px!important}
  body.atlas.task-layout #mainContent .view .overview-active-incidents .overview-incident-more{border-top:none!important;margin-top:4px}
  body.atlas.task-layout #mainContent .view :is(.operator-metrics-toolbar,.field-tools,.plugin-toolbar,.learning-action-strip,.aevo-bar,.rdk-logs-fields){
    padding:12px 16px!important;border-radius:8px!important;background:var(--focus-subtle)!important;border:1px solid var(--line)!important
  }
  body.atlas.task-layout #mainContent .view :is(.operator-metrics-kpis,.aevo-kpis,.cw-grid,.aevo-grid-2,.learning-grid,.rdk-logs-actions,.fields){gap:16px}
  body.atlas.task-layout #mainContent .view :is(.operator-metrics-kpi,.aevo-kpi,.gateway-route-facts>div){
    border-radius:8px!important;border-color:var(--line)!important;background:var(--focus-subtle)!important;box-shadow:none!important
  }
  body.atlas.task-layout #mainContent .view :is(.operator-metrics-kpi .value,.aevo-kpi .k-val){font-size:24px!important;font-weight:620!important}
  body.atlas.task-layout #mainContent .view :is(.plugin-catalog,.plugin-detail,.rdk-logs-card,.settings-source,.cw-panel,.aevo-section,.data-center-workspace .panel){
    box-shadow:none!important;border:1px solid var(--line)!important;border-radius:10px!important;padding:var(--group-space)!important
  }
  body.atlas.task-layout #mainContent .view :is(.settings-copy,.cw-hint,.rdk-logs-note,.operator-metrics-kpi .detail,.aevo-kpi .k-sub,.gateway-traffic-caption,.field-meta,.task-note>summary){
    color:var(--muted);font-size:13px;line-height:1.6
  }
  body.atlas.task-layout #mainContent .view :is(.form-actions,.cw-actions,.rdk-logs-actions,.plugin-actions){align-items:center;gap:8px;flex-wrap:wrap}
  body.atlas.task-layout #mainContent .view .form-actions{padding-top:16px;border-top:1px solid var(--line)}
  body.atlas.task-layout #mainContent .view :is(.fields,.field,.cw-item,.trace-row-main,.trace-identity,.aevo-section,.investigation-side-stack){min-width:0;overflow-wrap:anywhere}
  body.atlas.task-layout #mainContent .view :is(.trace-fragment,.trace-evidence-item,.trace-list-intro,.agent-network-note,.investigation-guide,.log-trend-disclosure){
    box-shadow:none!important;border-color:var(--line)!important;border-radius:8px!important
  }
  body.atlas.task-layout #mainContent .view :is(.trace-evidence-item,.trace-row,.signal-log-body,.evidence-copy,.event-extra){line-height:1.6;overflow-wrap:anywhere}
  body.atlas.task-layout #mainContent #signalsLogTable td.signal-log-body{font:13px/1.65 ui-monospace,SFMono-Regular,Consolas,monospace}
  body.atlas.task-layout #mainContent #signalsLogTable .task-inline{color:var(--focus-brand-strong);font-weight:600}
  body.atlas.task-layout #mainContent :is(.signal-log-result,.devices-table,.scroll) th{position:sticky;top:0;z-index:1}
  body.atlas.task-layout #mainContent .view :is(.evidence-title,.trace-identity,.trace-row-main,.ic-row-title,.rule-list-name){color:var(--text);line-height:1.5}
  body.atlas.task-layout #mainContent .view :is(.evidence-time,.trace-row-facts,.trace-row-coverage,.trace-row-metrics){font-variant-numeric:tabular-nums}
  body.atlas.task-layout #mainContent .atlas-detail:has(.slo-definition[open]){position:static}
  body.atlas.task-layout #mainContent .atlas-sheet .slo-definition .slo-facts :is(span,strong){font-size:13px}
  body.atlas.task-layout #mainContent .atlas-sheet .slo-definition .slo-head h3{font-size:15px!important}
}
#deskMore,.desk-time{display:none}
@media(min-width:961px){
  body.ops-observability.atlas.task-layout #mainContent .page-head :is(.atlas-modes,.task-siblings,.desk-stamped,.simple-page-kicker),
  body.atlas.task-layout #mainContent .view.desk-brief [data-secondary],
  body.atlas.task-layout #mainContent .view.desk-brief .evidence-more.desk-pending,

  body.atlas.task-layout #mainContent #globalIncidentFact:not(:has(.critical,.warning,.error)){display:none!important}
  body.atlas.task-layout #mainContent .page-head .desk-time:not(:empty){display:inline-block;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
  body.ops-observability.atlas.task-layout #mainContent .page-head .page-head-copy #obsProView{
    display:inline-flex!important;margin-left:auto;align-items:center;min-height:34px;padding:6px 10px;
    border:1px solid var(--line)!important;border-radius:6px;background:var(--panel)!important;color:var(--muted)!important;font-size:13px!important
  }
  body.ops-observability.atlas.task-layout #mainContent .page-head #obsProView[aria-pressed=true]{
    color:var(--focus-brand-strong)!important;background:var(--focus-brand-soft)!important
  }
  body.atlas.task-layout #mainContent .page-head #deskMore:not([hidden]){
    display:inline-flex;align-items:center;gap:6px;order:-1;border:0;background:none;color:var(--focus-brand-strong);
    border-radius:6px;cursor:pointer;min-height:34px;font-size:13px;padding:6px 10px
  }
  body.atlas.task-layout #mainContent .page-head #pageTitle{order:-2}
  body.atlas #deskMore:after{content:'⌄';font-size:15px}
  body.atlas #deskMore[aria-expanded=true]:after{transform:rotate(180deg)}
  body.atlas.task-layout #mainContent #deskMore:hover{background:var(--focus-brand-soft)!important}
  body.atlas.task-layout #mainContent .view.desk-brief :is(.evidence-row,.rule-list-entry,.tenant-row,.metric-entry,.ao-entry,.database-source,.trace-fragment){
    border-color:var(--line)!important
  }
  body.atlas.task-layout #mainContent #investigationContent .evidence-list{gap:0}
  body.atlas.task-layout #mainContent #investigationContent .evidence-row{align-items:center;padding-inline:12px!important}
  body.atlas.task-layout #mainContent #investigationContent .evidence-row:focus-within{box-shadow:inset 3px 0 var(--focus-brand)!important;background:var(--focus-brand-soft)}
  body.atlas.task-layout #mainContent #investigationContent .evidence-row:not(:first-child,:hover,:focus-within) .copy-evidence-id{display:none!important}
  body.atlas.task-layout #mainContent #investigationContent .evidence-row .copy-evidence-id{min-width:68px}
  body.atlas #mainContent .trace-objective{flex:1 0 100%;display:flex;align-items:center;flex-wrap:wrap;gap:8px 16px;padding:12px;background:var(--focus-brand-soft);border-radius:6px;color:var(--text);font-size:13px}
  .trace-objective .btn{margin-left:auto}
  .trace-objective-mark{font-size:13px;color:var(--status-negative)}
  body.atlas #mainContent .atlas-sheet .cohort-more{color:var(--focus-brand-strong);font-size:13px;display:block;margin:6px auto 0;padding:8px}
  body.atlas #mainContent #signalsLogTable .task-checkpoint{padding:16px;margin-block:12px;background:var(--focus-subtle);border:1px solid var(--line);border-radius:8px;color:var(--text);font-size:14px}
  .task-checkpoint div{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:10px 0;font-variant-numeric:tabular-nums}
  .task-checkpoint div span+span:before{content:'→';padding-right:8px;color:var(--muted)}
  .task-checkpoint small{font-size:13px;color:var(--muted)}
}
#deskView,#deskMenu{display:none}
@media(min-width:961px){
  body.atlas.task-layout #mainContent .page-head #deskView:not([hidden]){
    margin-left:auto;display:flex;gap:8px;align-items:center;min-height:34px;border:1px solid var(--line);
    border-radius:6px;padding:6px 12px;background:var(--panel);color:var(--muted);font-size:13px;cursor:pointer
  }
  #deskView:after{content:'⌄'}
  body.atlas.task-layout #mainContent .page-head #deskView:is(:hover,[aria-expanded=true]){color:var(--focus-brand-strong);background:var(--focus-brand-soft)}
  body.atlas.task-layout #mainContent .page-head #deskMenu:popover-open{
    display:grid;gap:4px;position:fixed;margin:0;padding:8px;width:220px;box-sizing:border-box;
    border:1px solid var(--line);border-radius:10px;background:var(--panel);box-shadow:var(--shadow);color:var(--text)
  }
  body.ops-observability.atlas.task-layout #mainContent .page-head .page-head-copy #deskMenu :is(button,#obsProView,#deskMore:not([hidden]),#workbenchGuideIntro button){
    padding:8px 12px!important;text-align:left!important;margin:0!important;justify-content:flex-start!important;
    color:var(--text)!important;border:0!important;font:inherit!important;font-size:14px!important;width:100%;min-height:38px
  }
  body.atlas.task-layout #mainContent .page-head #deskMenu #workbenchGuideIntro{margin:0}
  body.ops-observability.atlas.task-layout #mainContent .page-head .page-head-copy #deskMenu :is(button:hover,#obsProView:hover,#workbenchGuideIntro button:hover){
    background:var(--focus-brand-soft)!important
  }
  body.atlas #deskMenu #obsProView{order:-2}
  body.atlas.task-layout #mainContent .page-head #deskMenu #deskMore[hidden]{display:none!important}
  body.atlas.task-layout #mainContent .view.desk-brief .evidence-row:not(:first-child,:focus-within,:hover) .event-extra:not([open]){display:none}
  body.atlas.task-layout #mainContent .view .trace-toolbar:has(.trace-objective){display:flex!important;flex-wrap:wrap!important;gap:12px}
  body.atlas.task-layout #mainContent .view .trace-toolbar:has(.trace-objective) .trace-search{flex:1 1 200px;min-width:160px}
  body.atlas.task-layout #mainContent:has(.view:not(.hidden) .trace-objective) #overviewScopeBar{display:none!important}
}

.desk-columns,.desk-relation,.desk-reason,.desk-risk,.desk-suggestions{display:none!important}
@media(min-width:961px){
  body.atlas #taskCatalog .desk-suggestions:not(:empty){
    display:flex!important;gap:4px 8px;align-items:center;flex-wrap:wrap;margin:0 0 12px
  }
  body.atlas #taskCatalog .desk-suggestions:before{content:"直达";color:var(--muted);font-size:13px}
  body.atlas #taskCatalog .desk-suggestions button,body.atlas #mainContent .desk-risk{
    font:inherit;font-size:13px;min-height:34px;cursor:pointer;background:var(--focus-brand-soft);color:var(--focus-brand-strong);
    padding:6px 12px;border-radius:6px;border:0;width:auto
  }
  body.atlas #taskCatalog .desk-suggestions button:hover{text-decoration:underline}
  body.atlas #mainContent :is(.gateway-checks,.gateway-panel,.database-disclosure summary):focus-visible,
  body.atlas #mainContent .desk-columns select:focus-visible{outline:2px solid var(--focus-brand);outline-offset:4px}
  body.atlas #mainContent #databaseContent .desk-columns{display:flex!important;flex-direction:column;gap:4px}
  body.atlas #mainContent #databaseContent .desk-relation{display:inline!important}
  body.atlas #mainContent #databaseContent .database-disclosure summary strong:has(+.desk-relation),
  body.atlas #mainContent #databaseContent .database-table-panel .database-panel-head h3,
  body.atlas #mainContent #databaseContent .database-panel-actions>span,
  body.atlas #mainContent #databaseContent .database-disclosure>.detail-summary>span,
  body.atlas #mainContent #databaseContent .database-table-panel .database-panel-head>div:first-child:not(:has(p)),
  body.atlas #mainContent #databaseContent .database-toolbar-copy>span{display:none!important}
  body.atlas #mainContent #view-database:not(.desk-brief) .database-toolbar-copy>span{display:inline!important}
  body.atlas #mainContent #databaseContent .database-table-panel[data-columns=overview] tr>:nth-child(n+5),
  body.atlas #mainContent #databaseContent .database-table-panel[data-columns=maintenance] tr>:is(:nth-child(2),:nth-child(3),:nth-child(4)){display:none!important}
  body.atlas #mainContent #databaseContent .database-table-panel:not([data-columns=all]) .database-table{
    min-width:0!important;table-layout:fixed;width:100%
  }
  body.atlas #mainContent #databaseContent .database-table-panel[data-columns=overview] th:first-child{width:32%}
  body.atlas #mainContent #databaseContent .database-table-panel[data-columns=overview] th:nth-child(2){width:38%}
  body.atlas #mainContent #databaseContent .database-table-panel[data-columns=maintenance] th:first-child{width:26%}
  body.atlas #mainContent #databaseContent .database-table-panel:not([data-columns=all]) :is(th,td,td button,td span){
    min-width:0!important;max-width:100%;white-space:normal!important;overflow-wrap:anywhere;text-align:left;line-height:1.55
  }
  body.atlas #mainContent #databaseContent .database-table-panel:not([data-columns=all]) :is(td,th){padding:12px 14px!important;font-size:13px!important}
  body.atlas #mainContent #databaseContent .database-table-panel[data-columns=overview] tr>:nth-child(n+3){text-align:right;font-variant-numeric:tabular-nums}
  body.atlas #mainContent #databaseContent .database-table-panel[data-columns=overview] .desk-risk:not([hidden]){display:inline-flex!important;color:var(--orange);background:none}
  body.atlas #mainContent #databaseContent .database-table-tools{flex-wrap:wrap;gap:12px}
  body.atlas #mainContent #databaseContent .database-table-tools :is(input,select){min-height:36px;font-size:14px}
  body.atlas #mainContent #databaseContent .database-table-result{font-size:13px}
  body.atlas #mainContent #databaseContent .database-table-panel{position:relative}
  body.atlas #mainContent #databaseContent .database-disclosure{scroll-margin-top:16px}
  body.atlas #mainContent #databaseContent .database-table-panel .database-panel-head{padding-block:8px}
  body.atlas #mainContent #databaseContent .database-table-description small{display:block;margin:0;color:var(--muted)}
  body.atlas #mainContent #databaseContent .database-table-description .restricted{color:var(--orange)}
  body.atlas #mainContent #databaseContent .database-metric:is(.warning,.critical){box-shadow:inset 3px 0 var(--orange)!important}
  body.atlas #mainContent #databaseContent .database-metric.critical{box-shadow:inset 3px 0 var(--red)!important}
  body.atlas #mainContent #databaseContent .database-table-schema{display:inline!important;margin-right:6px}
  body.atlas #mainContent #databaseContent .database-metrics{gap:12px}
  body.atlas #mainContent #view-gateway.desk-brief .gateway-checks .desk-reason{display:block!important;margin:8px 0 0;line-height:1.55;color:var(--text)}
  body.atlas #mainContent #gatewayOverviewContent .gateway-checks li{padding:14px 0;gap:8px 16px;font-size:14px}
  body.atlas #mainContent #gatewayOverviewContent .gateway-checks li:has(.state-dot:is(.critical,.warning)){
    border-left:3px solid var(--orange);padding-left:14px
  }
  body.atlas #mainContent #gatewayOverviewContent .gateway-checks li:has(.state-dot.critical){border-left-color:var(--red)}
  body.atlas #mainContent #gatewayOverviewContent .gateway-checks :is(time,p,summary){font-size:13px;overflow-wrap:anywhere}
  body.atlas #mainContent #gatewayOverviewContent .gateway-checks .gateway-evidence{margin-top:4px}
  body.atlas #mainContent #gatewayOverviewContent .gateway-route-list li{font-size:14px;padding-block:12px}
  body.atlas #mainContent #gatewayOverviewContent .gateway-traffic-caption{font-size:13px;line-height:1.6}
}
@media(min-width:961px){
  body.atlas #mainContent #view-database.desk-brief #databaseContent :is(.database-toolbar,.database-table-panel .database-panel-head){display:none!important}
  body.atlas #mainContent #databaseContent .database-health:has(.database-refresh){grid-template-columns:auto minmax(0,1fr) auto auto}
  body.atlas #mainContent #databaseContent .database-health .database-refresh{margin-left:12px}

  body.atlas #mainContent #databaseContent .database-table-search{flex:1 1 180px;min-width:160px}
  body.atlas #mainContent #databaseContent .database-table-tools{align-items:flex-end;padding:12px 16px}
  body.atlas #mainContent #databaseContent .database-table-result{line-height:36px}
  body.atlas #mainContent #databaseContent .database-table-tools .database-export-button{min-height:36px;margin-left:auto}
  body.atlas #mainContent #gatewayOverviewContent .gateway-checks li .gateway-status{font-size:13px}
  body.atlas #mainContent #view-gateway.desk-brief #gatewayOverviewContent .gateway-checks li:has(.state-dot.healthy) .gateway-evidence{margin-top:0}
  body.atlas #mainContent #gatewayOverviewContent .gateway-panel h2{font-size:16px}
  body.atlas #mainContent #gatewayOverviewContent .gateway-traffic-caption{margin-bottom:8px}
  body.atlas #mainContent #gatewayOverviewContent .gateway-route-list li{align-items:center}
  body.atlas #mainContent #gatewayOverviewContent .gateway-route-list li:has(.gateway-route-facts){grid-template-columns:minmax(0,1fr) auto auto;column-gap:20px}
  body.atlas #mainContent #gatewayOverviewContent .gateway-route-list .gateway-route-facts:not([open]){grid-column:auto}
  body.atlas #mainContent #gatewayOverviewContent .gateway-route-list .gateway-route-facts[open]{grid-column:1/-1}
}
@media(min-width:1280px){
  body.atlas #mainContent #gatewayOverviewContent{grid-template-columns:repeat(3,minmax(0,1fr))}
  body.atlas #mainContent #view-gateway:not(.desk-brief) #gatewayOverviewContent{grid-template-columns:repeat(2,minmax(0,1fr))}
}
.desk-examples,.desk-short-label{display:none}
@media(min-width:961px){
  body.atlas #taskCatalog .task-group:not([open]) .desk-examples{display:inline;float:right;margin-right:6px;font-size:13px;line-height:23px;color:var(--muted);font-weight:400}
  body.atlas #mainContent #databaseContent .database-table-description small{width:fit-content}
  body.atlas #mainContent #databaseContent .database-health h3:after{content:'只读';margin-left:10px;font-weight:400;font-size:12px;color:var(--muted)}
  body.atlas #mainContent #view-gateway.desk-brief .gateway-checks li:has(.state-dot.healthy):has(.desk-short-label){
    grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:8px
  }
  body.atlas #mainContent #view-gateway.desk-brief .gateway-checks li:has(.state-dot.healthy) .gateway-evidence:has(.desk-short-label){
    grid-column:auto;min-height:32px!important;padding:4px 6px!important;color:var(--focus-brand-strong)!important;border:0!important;background:transparent!important
  }
  body.atlas #mainContent #view-gateway.desk-brief .gateway-checks li:has(.state-dot.healthy) .desk-short-label{display:inline}
  body.atlas #mainContent #view-gateway.desk-brief .gateway-checks li:has(.state-dot.healthy) .desk-full-label{display:none}
}
.desk-permission{display:none}
@media(min-width:961px){
  body.atlas #mainContent #view-database.desk-brief #databaseContent [data-columns=overview] .database-table-description>span:not(.desk-match),
  body.atlas #mainContent #view-database.desk-brief #databaseContent [data-columns=overview] .desk-full-heading{display:none!important}
  body.atlas #mainContent #view-database.desk-brief #databaseContent [data-columns=overview] .desk-permission{display:inline}
  body.atlas #mainContent #view-database.desk-brief #databaseContent [data-columns=overview] td{height:62px;vertical-align:middle}
  body.atlas #mainContent #view-database.desk-brief #databaseContent [data-columns=overview] th:first-child{width:39%}
  body.atlas #mainContent #view-database.desk-brief #databaseContent [data-columns=overview] th:nth-child(2){width:25%}
  body.atlas #mainContent #view-database.desk-brief #databaseContent .database-health-meta>strong{display:none}
  body.atlas #mainContent #view-database.desk-brief #databaseContent .database-table-description>span.desk-match{color:var(--focus-brand-strong)}
  body.atlas #mainContent button.desk-term{
    display:inline;color:inherit;font:inherit;letter-spacing:inherit;background:none;border:none;padding:0;min-height:0;
    white-space:normal;text-align:left;text-decoration:underline dotted;text-underline-offset:4px;text-decoration-color:var(--muted);cursor:help
  }
  body.atlas #mainContent button.desk-term:hover{color:var(--focus-brand-strong)}
  body.atlas #mainContent button.desk-term:focus-visible{outline:2px solid var(--focus-brand);outline-offset:3px}
  body.atlas .desk-definition:popover-open{
    position:fixed;inset:auto;margin:0;box-sizing:border-box;width:344px;max-width:calc(100vw - 24px);max-height:45vh;
    background:var(--panel);color:var(--text);font-size:14px;line-height:1.6;border:1px solid var(--line);border-radius:10px;
    padding:16px;box-shadow:0 6px 24px rgba(0,0,0,.15)
  }
  body.atlas .desk-definition p{margin:6px 0 0}
  body.atlas #mainContent #databaseContent [data-columns=all] .database-table-scroll{container-type:inline-size}
  body.atlas #mainContent #databaseContent [data-columns=all] .database-table{
    min-width:0!important;width:100%;table-layout:fixed;font-variant-numeric:tabular-nums
  }
  body.atlas #mainContent #databaseContent [data-columns=all] tr>:is(th,td){
    width:auto;max-width:none;min-width:0;white-space:normal;overflow-wrap:anywhere;line-height:1.55;
    font-size:13px!important;padding:12px 8px!important;vertical-align:middle
  }
  body.atlas #mainContent #databaseContent [data-columns=all] tr>:first-child{width:19%;padding-left:16px!important}
  body.atlas #mainContent #databaseContent [data-columns=all] tr>:nth-child(2){width:19%}
  body.atlas #mainContent #databaseContent [data-columns=all] tr>:nth-child(n+8){width:11%}
  body.atlas #mainContent #databaseContent [data-columns=all] tr>:nth-child(n+3):nth-child(-n+7){text-align:right}
  body.atlas #mainContent #databaseContent [data-columns=all] :is(td button,td span,td small){
    max-width:100%;min-width:0;white-space:normal!important;overflow-wrap:anywhere;line-height:1.5;text-align:left
  }
  body.atlas #mainContent #databaseContent [data-columns=all] .database-table-schema{display:block!important}
  /* Keep each record together when the rail leaves too little room for nine columns. */
  @container (max-width:1020px){
    body.atlas #mainContent #databaseContent [data-columns=all] .database-table thead .desk-term{display:none!important}
    body.atlas #mainContent #databaseContent [data-columns=all] .database-table thead{
      position:absolute;width:1px;height:1px;clip-path:inset(50%);overflow:hidden
    }
    body.atlas #mainContent #databaseContent [data-columns=all] .database-table :is(tbody,tbody tr){
      display:block;width:100%;box-sizing:border-box
    }
    body.atlas #mainContent #databaseContent [data-columns=all] .database-table tbody tr{
      display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1.4fr) repeat(3,minmax(0,1fr));gap:12px;
      padding:16px;border-bottom:1px solid var(--line)
    }
    body.atlas #mainContent #databaseContent [data-columns=all] .database-table tbody tr td{
      width:auto;padding:0!important;text-align:left!important;border:0
    }
    body.atlas #mainContent #databaseContent [data-columns=all] .database-table tbody tr td:first-child{grid-row:span 2}
    body.atlas #mainContent #databaseContent [data-columns=all] .database-table tbody tr td[colspan]{grid-column:1/-1}
    body.atlas #mainContent #databaseContent [data-columns=all] td[data-field]::before{
      content:attr(data-field);display:block;color:var(--muted);font:500 12px/1.5 system-ui;margin:0 0 4px
    }
  }

  /* Shared desktop scan line. Keep warning tones, controls and focus rings intact. */
  body.atlas.task-layout #mainContent .view :is(.metrics,.database-metrics,.investigation-summary,.agent-network-stats,.gateway-slo){
    gap:8px!important;
    align-items:stretch;
  }
  body.atlas.task-layout #mainContent .view :is(.metrics .metric,.database-metric,.agent-network-stats .trace-stat,.gateway-slo article,.investigation-summary .summary-card):not(.critical,.warning,.danger,.error,.active,.selected):not(:hover){
    background:transparent!important;box-shadow:none!important;border-radius:0!important;
  }
  body.atlas.task-layout #mainContent .view :is(.metrics .metric,.database-metric,.agent-network-stats .trace-stat,.gateway-slo article,.investigation-summary .summary-card){
    min-width:0;padding:12px 16px!important;font-variant-numeric:tabular-nums;
  }
  body.atlas.task-layout #mainContent .view :is(.metrics .metric,.database-metric,.agent-network-stats .trace-stat,.gateway-slo article,.investigation-summary .summary-card):not(.critical,.warning,.danger,.error,.active,.selected){
    border-inline-start:1px solid var(--line)!important
  }
  body.atlas.task-layout #mainContent .view :is(.metrics .metric,.database-metric,.agent-network-stats .trace-stat,.gateway-slo article,.investigation-summary .summary-card):first-child{border-inline-start:0!important}
  body.atlas.task-layout #mainContent #databaseContent .database-metrics{
    display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;
    border-block:1px solid var(--line);padding-block:8px;gap:8px 0!important;
  }
  body.atlas.task-layout #mainContent #databaseContent .database-metric:nth-child(4){border-inline-start:0!important}
  body.atlas.task-layout #mainContent #databaseContent .database-metric-value{font-size:20px!important;line-height:1.35;overflow-wrap:anywhere}
  body.atlas.task-layout #mainContent #databaseContent :is(.database-cache,.database-metric.warning,.database-metric.critical) .database-metric-value{font-size:24px!important}
  body.atlas.task-layout #mainContent #databaseContent .database-metric.database-cache:not(.warning){
    background:var(--focus-subtle)!important;border-radius:8px!important;border-inline-start:0!important
  }
  body.atlas.task-layout #mainContent #databaseContent .database-metric:is(.warning,.critical){box-shadow:inset 3px 0 var(--orange)!important}
  body.atlas.task-layout #mainContent #databaseContent .database-metric.critical{box-shadow:inset 3px 0 var(--red)!important}
  @media(min-width:1344px){
    body.atlas.task-layout #mainContent #databaseContent .database-metrics{grid-template-columns:repeat(6,minmax(0,1fr))!important}
    body.atlas.task-layout #mainContent #databaseContent .database-metric:nth-child(4){border-inline-start:1px solid var(--line)!important}
  }
  body.atlas #mainContent:has(#deskMenu #refresh) .page-head .desk-time{display:none!important}
  body.atlas #mainContent #signalsLogTable .task-lookup{display:grid;gap:4px;padding:12px 16px;background:var(--focus-subtle);border-radius:8px;margin-block:8px}
  body.atlas #mainContent #signalsLogTable .task-lookup code{white-space:normal;overflow-wrap:anywhere;font-size:13px}
  body.atlas #mainContent #signalsLogTable .task-lookup small{font-size:13px;color:var(--muted)}
  body.atlas #mainContent #signalsLogTable .task-evidence-path summary:focus-visible{outline:2px solid var(--focus-brand);outline-offset:3px}
  /* Only the Run sample disclosure. Keep all six labels above their
     values so long durations cannot push the last sample to another line. */
  body.atlas #mainContent #view-traces .trace-list-diagnostics .trace-stats{
    display:grid;grid-template-columns:repeat(6,minmax(max-content,1fr));gap:0;
    max-width:100%;box-sizing:border-box;overflow-x:auto;padding:8px 0
  }
  body.atlas #mainContent #view-traces .trace-list-diagnostics .trace-stat{
    display:grid;grid-template-columns:max-content auto;grid-template-rows:auto auto;
    justify-content:center;align-content:center;align-items:baseline;gap:4px;
    padding:8px 4px;border-radius:0;white-space:nowrap
  }
  body.atlas #mainContent #view-traces .trace-list-diagnostics .trace-stat>span{
    grid-column:1/-1;font-size:12px;text-align:center;line-height:1.6
  }
  body.atlas #mainContent #view-traces .trace-list-diagnostics .trace-stat .desk-term{white-space:nowrap}
  body.atlas #mainContent #view-traces .trace-list-diagnostics .trace-stat>strong{margin:0;font-size:16px;line-height:1.5}
  body.atlas #mainContent #view-traces .trace-list-diagnostics .trace-stat>strong:last-child{grid-column:1/-1;text-align:center}
  body.atlas #mainContent #view-traces .trace-list-diagnostics .trace-stat>small{font-size:11px;margin:0}
  body.atlas #mainContent .trace-objective .trace-objective-window{width:auto;max-width:100%;min-height:36px;font:inherit;color:inherit}
  body.atlas #mainContent #signalsLogTable .task-milestones{font-variant-numeric:tabular-nums;line-height:1.65;overflow-wrap:anywhere}
  body.atlas #mainContent #databaseContent .desk-table-options{min-width:0;max-width:100%;margin:0}
  body.atlas #mainContent #databaseContent .desk-table-options>summary{cursor:pointer;min-height:36px;box-sizing:border-box;padding:8px 12px;border-radius:8px;border:1px solid var(--line);color:var(--text);font-size:14px;line-height:20px}
  body.atlas #mainContent #databaseContent .desk-table-options[open]{flex:1 1 100%}
  body.atlas #mainContent #databaseContent .desk-table-options[open]>summary{width:fit-content}
  body.atlas #mainContent #databaseContent .desk-table-fields{display:flex;flex-wrap:wrap;gap:12px;align-items:end;margin-block:12px 4px}
  body.atlas #mainContent #databaseContent .desk-table-options summary:focus-visible,
  body.atlas #mainContent #signalsLogTable .task-local-proof button:focus-visible{outline:2px solid var(--focus-brand);outline-offset:3px}
  body.atlas #mainContent #signalsLogTable .task-local-proof [hidden]{display:none!important}
  body.atlas #mainContent #signalsLogTable .task-local-proof .task-proof-next{margin-top:8px;color:var(--focus-brand-strong);background:transparent;border:0;padding-inline:0}
  body.atlas #mainContent #signalsLogTable .task-local-proof .task-proof-file{margin-top:12px;padding-top:12px;border-top:1px solid var(--line)}
  body.atlas #mainContent #signalsLogTable .task-local-proof .task-origin-row button{background:var(--focus-brand-strong);color:var(--focus-surface);min-height:36px;padding-inline:12px}
  @media(hover:hover) and (pointer:fine){
    /* Rule names open the full detail and editor. Keep the keyboard shortcut
       beside the focused name, and keep edit visible on touch devices. */
    body.atlas.task-layout #mainContent .rule-list-entry:not(:hover):not(:focus-within)>.btn{visibility:hidden}
  }
  body.atlas #mainContent #signalsLogTable .task-local-proof{margin-block:8px;padding-block:8px;border-top:1px solid var(--line)}
  body.atlas #mainContent #signalsLogTable .task-local-proof summary{cursor:pointer;font-weight:600;color:var(--focus-brand-strong)}
  body.atlas #mainContent #signalsLogTable .task-local-proof[open]{max-width:760px;line-height:1.6}
  body.atlas #mainContent #signalsLogTable .task-local-proof .task-origin-hint{font-weight:600}
  body.atlas #mainContent #signalsLogTable .task-local-proof .task-origin-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin-block:8px}
  body.atlas #mainContent #signalsLogTable .task-origin-row code{font-size:14px;user-select:all;color:inherit}
  body.atlas #mainContent #signalsLogTable .task-local-proof .task-proof-mode{font-size:13px;color:var(--focus-brand-strong);border:0;background:transparent;padding-inline:0}
  body.atlas #mainContent #signalsLogTable .task-local-proof small{font-size:13px;display:block;color:var(--muted)}
  body.atlas #mainContent #signalsLogTable .task-local-proof input{display:block;max-width:100%;margin-block:8px;font:inherit}
  body.atlas #mainContent #signalsLogTable .task-local-proof :is(input,summary):focus-visible{outline:2px solid var(--focus-brand);outline-offset:3px}
  body.atlas #mainContent #signalsLogTable .task-local-proof [role=status]{white-space:pre-line;overflow-wrap:anywhere}
}
`;
