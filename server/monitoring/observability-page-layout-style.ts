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
`;
