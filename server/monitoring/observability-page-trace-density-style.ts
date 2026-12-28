/** Compact native trace lists without changing routing, data, or error semantics. */
export const OPS_OBSERVABILITY_TRACE_DENSITY_STYLE = `
  body.ops-observability:has(#view-traces:not(.hidden)) main{max-width:none;padding:24px 28px 40px}
  body.ops-observability:has(#view-traces:not(.hidden)) main>*{max-width:none}
  body.ops-observability:has(#view-traces:not(.hidden)) .page-head{margin-bottom:14px;padding-bottom:12px}
  body.ops-observability:has(#view-traces:not(.hidden)) .page-head .page-kicker{display:none}
  body.ops-observability:has(#view-traces:not(.hidden)) .page-head .page-intro{display:none}
  body.ops-observability #view-traces>.module-switcher{margin-bottom:14px}
  body.ops-observability #nativeTraceContent,body.ops-observability #nativeSessionTraceContent{gap:12px}
  body.ops-observability #nativeTraceContent .trace-native-hero:has(.trace-mode-switch),body.ops-observability #nativeSessionTraceContent .trace-native-hero:has(.trace-mode-switch){justify-content:flex-start;padding:0;min-height:0}
  body.ops-observability #nativeTraceContent .trace-stat{padding:10px 14px}
  body.ops-observability #nativeTraceContent .trace-stat strong{font-size:22px;line-height:1.3;margin-top:2px}
  body.ops-observability #nativeTraceContent .trace-stat small{font-size:11px;line-height:1.5}
  body.ops-observability #nativeTraceContent .trace-list-note,body.ops-observability #nativeSessionTraceContent .trace-list-note{font-size:12px;line-height:1.5}
  body.ops-observability #nativeTraceContent .trace-toolbar,body.ops-observability #nativeSessionTraceContent .trace-toolbar{padding:12px 14px;gap:10px}
  body.ops-observability #nativeTraceContent .trace-list-intro{display:flex;justify-content:space-between;align-items:start;flex-wrap:wrap;gap:8px 16px;min-width:0}
  body.ops-observability #nativeTraceContent .trace-list-diagnostics{min-width:0;color:var(--muted);font-size:12px}
  body.ops-observability #nativeTraceContent .trace-list-diagnostics[open]{width:100%}
  body.ops-observability #nativeTraceContent .trace-list-diagnostics>summary{cursor:pointer;min-height:38px;padding:10px 2px;line-height:1.5;color:var(--text);font-weight:600}
  body.ops-observability #nativeTraceContent .trace-list-diagnostics-body{display:grid;gap:10px;min-width:0;margin-bottom:4px}
  body.ops-observability #nativeTraceContent .trace-list-diagnostics-body>p{margin:0}
  body.ops-observability #view-traces .trace-list-failure{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px;margin:8px 14px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font-size:13px}
  body.ops-observability #nativeTraceContent .trace-toolbar{display:grid;grid-template-columns:minmax(84px,.6fr) minmax(170px,1.5fr) auto auto;align-items:center}
  body.ops-observability #nativeTraceContent :is(.trace-environment,.trace-search){width:auto;max-width:none}
  body.ops-observability #nativeTraceContent .trace-filters .btn{min-width:0;padding-inline:8px}
  body.ops-observability #nativeTraceResults .trace-row{position:relative;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:6px 20px;padding:11px 24px 11px 0;margin:0}
  body.ops-observability #nativeTraceResults :is(.trace-row-main,.trace-row-facts){min-width:0;display:grid;align-content:start;gap:4px}
  body.ops-observability #nativeTraceResults .trace-row.critical,body.ops-observability #nativeTraceResults .trace-row.warning{margin-left:-8px;padding-left:5px}
  body.ops-observability #nativeTraceResults .trace-row-openable::after{content:'';position:absolute;top:50%;right:5px;width:7px;height:7px;border-right:2px solid var(--muted);border-top:2px solid var(--muted);transform:translateY(-50%) rotate(45deg)}
  body.ops-observability #nativeTraceResults .trace-identity{grid-template-columns:minmax(0,1fr) auto;gap:5px 8px}
  body.ops-observability #nativeTraceResults .trace-identity strong{font-size:13px;line-height:1.5;white-space:normal;overflow-wrap:anywhere}
  body.ops-observability #nativeTraceResults .trace-identity span:not(.state-dot):not(.trace-outcome){font-size:11px;line-height:1.5;white-space:normal;overflow-wrap:anywhere}
  body.ops-observability #nativeTraceResults .trace-row-coverage{gap:4px 6px;font-size:11px;line-height:1.45;overflow-wrap:anywhere}
  body.ops-observability #nativeTraceResults .trace-missing-pill,body.ops-observability #nativeTraceResults .trace-reason-pill{white-space:normal;max-width:100%}
  body.ops-observability #nativeTraceResults .trace-row-metrics{display:flex;align-items:baseline;flex-wrap:wrap;gap:3px 14px;color:var(--muted);font-size:12px}
  body.ops-observability #nativeTraceResults .trace-row-metrics div{display:inline-flex;gap:5px}
  body.ops-observability #nativeTraceResults .trace-row-metrics strong{color:var(--text);font-weight:600;font-variant-numeric:tabular-nums}
  body.ops-observability #nativeTraceResults .trace-tools{gap:4px}
  body.ops-observability #nativeTraceResults .trace-tools span{padding:3px 6px;font-size:11px;line-height:1.45;overflow-wrap:anywhere;max-width:100%}
  body.ops-observability #nativeTraceResults .trace-row-unavailable{grid-column:1/-1;display:flex;align-items:baseline;flex-wrap:wrap;gap:3px 8px;font-size:11px;color:var(--muted)}
  body.ops-observability #nativeTraceResults .trace-row-unavailable strong{color:var(--text);font-weight:600}
  body.ops-observability #nativeSessionTraceResults .trace-evidence-item{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 16px;padding:12px}
  body.ops-observability #nativeSessionTraceResults .trace-evidence-item>div{grid-column:1;flex-wrap:wrap;gap:4px 12px;min-width:0}
  body.ops-observability #nativeSessionTraceResults .trace-evidence-item>div strong{font-size:13px;line-height:1.5;overflow-wrap:anywhere}
  body.ops-observability #nativeSessionTraceResults .trace-evidence-item>p{grid-column:1;margin:0;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
  body.ops-observability #nativeSessionTraceResults .trace-evidence-item>small{grid-column:1;font-size:11px;line-height:1.5;overflow-wrap:anywhere}
  body.ops-observability #nativeSessionTraceResults .trace-evidence-item>.btn{grid-column:2;grid-row:1/4;align-self:center;min-height:44px}
  body.ops-observability #nativeTraceDetail :is(.trace-detail-fact span,.trace-context-item span,.trace-fragment-head span,.trace-span-label small,.trace-evidence-item small,.trace-section-head span){font-size:11px;line-height:1.5}
  body.ops-observability #nativeTraceDetail :is(.trace-detail-fact strong,.trace-context-item strong,.trace-span-label strong,.trace-evidence-source strong,.trace-evidence-item p){font-size:12px;line-height:1.5}
  body.ops-observability #nativeTraceDetail :is(.trace-coverage-notice p,.trace-coverage-title span,.trace-evidence-source span,.trace-span-attributes summary){font-size:11px;line-height:1.5}
  @media(max-width:1120px){body.ops-observability:has(#view-traces:not(.hidden)) .page-head-copy{flex:auto;min-width:0}}
  @media(max-width:1100px){
    body.ops-observability:has(#view-traces:not(.hidden)) .page-head{flex-direction:column;align-items:flex-start;gap:12px}
    body.ops-observability:has(#view-traces:not(.hidden)) .page-head-actions{width:100%;max-width:100%;min-width:0;margin-left:0;align-self:stretch;flex-wrap:wrap}
    body.ops-observability:has(#view-traces:not(.hidden)) .page-head-controls{min-width:0;max-width:100%;flex-wrap:wrap}
    body.ops-observability:has(#view-traces:not(.hidden)) .workspace-facts{flex-wrap:wrap;white-space:normal}
    body.ops-observability #nativeTraceContent .trace-toolbar{grid-template-columns:minmax(74px,.44fr) minmax(0,1fr) auto;gap:6px 8px}
    body.ops-observability #nativeTraceContent .trace-search{grid-column:2/-1}
    body.ops-observability #nativeTraceContent .trace-filters{grid-column:1/3;display:flex;flex-wrap:wrap;gap:4px}
    body.ops-observability #nativeTraceContent .trace-count{justify-self:end;text-align:right;min-width:0}
    body.ops-observability #nativeTraceResults .trace-row{grid-template-columns:minmax(0,1fr) minmax(104px,.54fr)}
  }
  @media(max-width:720px){
    body.ops-observability:has(#view-traces:not(.hidden)) main{padding:20px 14px 32px}
    body.ops-observability:has(#view-traces:not(.hidden)) #globalIncidentFact{display:none}
    body.ops-observability:has(#view-traces:not(.hidden)) .page-head{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 10px;margin-bottom:10px}
    body.ops-observability:has(#view-traces:not(.hidden)) .page-head-actions{display:contents}
    body.ops-observability:has(#view-traces:not(.hidden)) .workspace-facts{grid-column:2;grid-row:1;align-self:start}
    body.ops-observability:has(#view-traces:not(.hidden)) .workspace-fact{white-space:normal;max-width:100%;overflow-wrap:anywhere}
    body.ops-observability:has(#view-traces:not(.hidden)) .page-head-controls{grid-column:1/-1;grid-row:2;justify-content:flex-start}
    body.ops-observability #nativeTraceContent .trace-stat{padding:10px 12px}
    body.ops-observability #nativeTraceResults .trace-row{grid-template-columns:minmax(0,1fr);gap:5px}
    body.ops-observability #nativeTraceResults .trace-row-facts{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 12px}
    body.ops-observability #nativeSessionTraceResults .trace-evidence-item{grid-template-columns:minmax(0,1fr)}
    body.ops-observability #nativeSessionTraceResults .trace-evidence-item>.btn{grid-column:1;grid-row:auto;justify-self:start}
  }
  #nativeTraceContent .trace-compact-only,#nativeTraceContent .trace-info-short{display:none}
  #nativeTraceContent .trace-error-fact{font-size:13px;color:var(--text);font-weight:600}
  @media(max-width:600px){
    body.ops-observability #mainContent #nativeTraceContent .trace-list-intro .trace-native-hero:has(.trace-mode-switch){width:auto}
    body.ops-observability #mainContent #nativeTraceContent .trace-list-intro:has(.trace-list-diagnostics:not([open])):has(.trace-mode-switch){
      display:flex;align-items:center;justify-content:space-between;gap:4px;flex-wrap:wrap;margin:0
    }
    #mainContent #nativeTraceContent .trace-list-intro:has(.trace-list-diagnostics) .trace-privacy,
    #mainContent #nativeTraceContent .trace-list-diagnostics:not([open]) .trace-info-label{display:none}
    #mainContent #nativeTraceContent .trace-list-diagnostics:not([open]) .trace-info-short{display:inline}
    body.ops-observability #mainContent #nativeTraceContent .trace-list-intro .trace-list-diagnostics:not([open]){width:auto;flex:none}
    body.ops-observability #mainContent #nativeTraceContent .trace-list-intro .trace-list-diagnostics:not([open])>summary{min-height:44px;line-height:24px;padding:10px 0}
    #mainContent #nativeTraceContent .trace-list-diagnostics-body .trace-compact-only{display:block}
    body.ops-observability #mainContent #nativeTraceContent .trace-explorer .trace-toolbar{
      display:flex;flex-flow:row wrap;align-items:center;justify-content:space-between;gap:4px;padding:4px 8px
    }
    #mainContent #nativeTraceContent .trace-explorer .trace-toolbar:not([data-filters-open="true"]) :is(.trace-environment,.trace-search){display:none}
    body.ops-observability #mainContent #nativeTraceContent .trace-toolbar .trace-more-toggle{
      display:inline-flex;align-items:center;justify-content:center;min-height:44px;min-width:56px;padding:4px 6px;font-size:13px
    }
    #mainContent #nativeTraceContent .trace-explorer .trace-toolbar[data-filters-open="true"] .trace-environment{flex:0 0 80px}
    #mainContent #nativeTraceContent .trace-explorer .trace-toolbar[data-filters-open="true"] .trace-search{flex:1 0 calc(100% - 88px);min-width:0}
    body.ops-observability #mainContent #nativeTraceContent .trace-explorer .trace-toolbar .trace-filters{display:flex;flex:0 1 auto;gap:4px}
    body.ops-observability #mainContent #nativeTraceContent .trace-explorer .trace-toolbar .trace-filters .btn{min-height:44px;min-width:40px;padding-inline:4px}
    body.ops-observability #mainContent #nativeTraceContent .trace-explorer .trace-toolbar .trace-count{width:auto;min-height:0;padding:0;max-width:none;font-size:12px}
    #mainContent #nativeTraceContent .trace-toolbar .trace-count-full{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
    body.ops-observability #mainContent #nativeTraceContent .trace-toolbar .trace-count-short{display:inline;white-space:nowrap}
    body.ops-observability #mainContent #nativeTraceContent .trace-toolbar .trace-count-short:before{content:'匹配 ';display:inline}
    @media(max-width:369px){
      body.ops-observability #mainContent #nativeTraceContent .trace-explorer .trace-toolbar .trace-count:has(.trace-count-short){flex-basis:100%;text-align:right;line-height:16px}
      body.ops-observability #mainContent #nativeTraceContent .trace-toolbar .trace-count-short:before{content:'匹配 / 载入  ';display:inline}
    }
    #mainContent #nativeTraceContent .trace-toolbar .trace-count:empty{display:none}
    #mainContent #nativeTraceContent .trace-toolbar .trace-count:not(:has(.trace-count-short)){flex-basis:100%}
    #mainContent #nativeTraceContent .trace-toolbar :focus-visible{outline:2px solid currentColor;outline-offset:1px}
  }
`;
