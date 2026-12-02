export const COLLECTION_SHELL_STYLE = `
body.ops-observability #domainSwitcher[hidden]{display:none!important}
body.ops-observability:has(#view-collection:not(.hidden),#view-data:not(.hidden)) .page-head :is(.workspace-facts,#domainContext,#workspaceOptions,#simpleInspectionOptions){display:none!important}
body.ops-observability .data-workspace-nav[hidden],
body.ops-observability .data-workspace-nav nav[hidden]{display:none}
body.ops-observability .data-workspace-nav{display:grid;gap:8px;margin-bottom:16px;min-width:0}
body.ops-observability .data-workspace-nav nav{display:flex;gap:6px;flex-wrap:wrap;min-width:0}
body.ops-observability .data-workspace-nav button{min-height:36px}
body.ops-observability .data-workspace-nav [aria-current="page"]{color:var(--text);font-weight:650;background:var(--panel-2,var(--panel));border-color:var(--accent)}
body.ops-observability .data-workspace-nav .data-workspace-stage{border-bottom:1px solid var(--line);padding-bottom:8px}
body.ops-observability .data-workspace-nav-ready .cw-toolbar,
body.ops-observability .data-workspace-nav-ready .dc-toolbar > nav,
body.ops-observability .data-workspace-nav-ready #dc-refresh{display:none}
body.ops-observability .data-workspace-nav-ready .dc-toolbar{justify-content:flex-end}
body.ops-observability #actionLoopMount{scroll-margin-top:84px}
`;
/** Narrow composition patches preserve the deployed console's independent workspaces. */
function once(script:string,before:string,after:string){if(script.split(before).length!==2)throw new Error('collection_shell_baseline_mismatch');return script.replace(before,after);}
function onceAny(script:string,pairs:Array<[string,string]>){for(const [before,after] of pairs){if(script.split(before).length===2)return script.replace(before,after);}throw new Error('collection_shell_baseline_mismatch');}
export function integrateCollectionScriptA(script:string):string{
  let result=onceAny(script,[
    ["const viewNames = ['overview'","const viewNames = ['collection','data','overview'"],
    ["const viewNames = [\n        'overview'","const viewNames = [\n        'collection', 'data', 'overview'"],
  ]);
  result=once(result,'const viewModuleChildren = {',"const viewModuleChildren = {collection:['tasks','sources','modules','runs'],data:['assets','datasets','loops','tasks','overview'],");
  result=onceAny(result,[
    ['const viewMeta = {overview:',"const viewMeta = {collection:['可观测中心 / 数据','数据工作区',''],data:['可观测中心 / 数据','数据工作区',''],overview:"],
    ['const viewMeta = {\n        overview:',"const viewMeta = {\n        collection: ['可观测中心 / 数据', '数据工作区', ''],\n        data: ['可观测中心 / 数据', '数据工作区', ''],\n        overview:"],
  ]);
  result=onceAny(result,[
    ["(source==='alerts/center'||source==='alerts/objects')","(['alerts/center','alerts/objects','data/assets','data/datasets'].includes(source))"],
    ["(source === 'alerts/center' || source === 'alerts/objects')","(['alerts/center', 'alerts/objects', 'data/assets', 'data/datasets'].includes(source))"],
    ["(source==='alerts/center'||source==='alerts/objects'||source==='alerts/strategies')","(['alerts/center','alerts/objects','alerts/strategies','data/assets','data/datasets'].includes(source))"]
  ]);
  result=onceAny(result,[
    ["for(const key of source==='alerts/center'?['incident','opened']:['object'])","for(const key of source==='alerts/center'?['incident','opened']:source==='data/assets'?['asset']:source==='data/datasets'?['dataset']:['object'])"],
    ["for (const key of source === 'alerts/center' ? ['incident', 'opened'] : ['object'])","for (const key of source === 'alerts/center' ? ['incident', 'opened'] : source === 'data/assets' ? ['asset'] : source === 'data/datasets' ? ['dataset'] : ['object'])"],
    ["for(const key of source==='alerts/center'?['incident','opened']:source==='alerts/objects'?['object']:['strategy'])","for(const key of source==='alerts/center'?['incident','opened']:source==='alerts/objects'?['object']:source==='data/assets'?['asset']:source==='data/datasets'?['dataset']:['strategy'])"]
  ]);
  result=onceAny(result,[
    ["const value=input.get(key);if(value&&value.length<=240)safe.set(key,value)","if(key==='asset'||key==='dataset'){const ids=input.getAll(key).slice(0,key==='dataset'?1:300);for(const id of new Set(ids)){if(/^[A-Za-z0-9._:-]{1,128}$/.test(id))safe.append(key,id)}}else{const value=input.get(key);if(value&&value.length<=240)safe.set(key,value)}"],
    ["const value = input.get(key);\n            if (value && value.length <= 240) safe.set(key, value);","if (key === 'asset' || key === 'dataset') {\n              const ids = input.getAll(key).slice(0, key === 'dataset' ? 1 : 300);\n              for (const id of new Set(ids)) { if (/^[A-Za-z0-9._:-]{1,128}$/.test(id)) safe.append(key, id); }\n            } else {\n              const value = input.get(key);\n              if (value && value.length <= 240) safe.set(key, value);\n            }"],
  ]);
  result=once(result,'const moduleNavKey = {',"const moduleNavKey = {'collection/tasks':'collection/tasks','collection/sources':'collection/tasks','collection/modules':'collection/tasks','collection/runs':'collection/tasks','data/assets':'collection/tasks','data/datasets':'collection/tasks','data/loops':'collection/tasks','data/tasks':'collection/tasks','data/overview':'collection/tasks',");
  result=onceAny(result,[
    ["else if(name!=='devices'&&state.domain==='edge')","else if(!['devices','collection','data'].includes(name)&&state.domain==='edge')"],
    ["else if (name !== 'devices' && state.domain === 'edge')","else if (!['devices','collection','data'].includes(name) && state.domain === 'edge')"],
  ]);
  result=onceAny(result,[
    ['applyViewModules(name,source);',"applyViewModules(name,source);const collectionDomainSwitcher=$('domainSwitcher');if(collectionDomainSwitcher)collectionDomainSwitcher.hidden=['collection','data'].includes(name);if(typeof collectionWorkspace!=='undefined'&&name!=='collection')collectionWorkspace.hide();if(typeof dataCenterWorkspace!=='undefined'&&name!=='data')dataCenterWorkspace.hide();if(name==='collection'&&typeof collectionWorkspace!=='undefined')collectionWorkspace.show(resolved.child);if(name==='data'&&typeof dataCenterWorkspace!=='undefined')dataCenterWorkspace.show(resolved.child,resolved.context||(!updateHash?collectionDataContext(source):undefined));"],
    ['applyViewModules(name, source);',"applyViewModules(name, source);const collectionDomainSwitcher=$('domainSwitcher');if(collectionDomainSwitcher)collectionDomainSwitcher.hidden=['collection','data'].includes(name);if(typeof collectionWorkspace!=='undefined'&&name!=='collection')collectionWorkspace.hide();if(typeof dataCenterWorkspace!=='undefined'&&name!=='data')dataCenterWorkspace.hide();if(name==='collection'&&typeof collectionWorkspace!=='undefined')collectionWorkspace.show(resolved.child);if(name==='data'&&typeof dataCenterWorkspace!=='undefined')dataCenterWorkspace.show(resolved.child,resolved.context||(!updateHash?collectionDataContext(source):undefined));"],
  ]);
  return result;
}
export const DATA_WORKSPACE_NAV_HTML = `<div id="dataWorkspaceNav" class="data-workspace-nav" hidden>
  <nav class="data-workspace-stage" aria-label="数据工作区">
    <button type="button" class="btn" data-workspace-view="collection/tasks" data-workspace-stage="collection">采集</button>
    <button type="button" class="btn" data-workspace-view="data/assets" data-workspace-stage="assets" data-workspace-search="数据资产">数据资产</button>
    <button type="button" class="btn" data-workspace-view="data/datasets" data-workspace-stage="datasets" data-workspace-search="数据集">数据集</button>
    <button type="button" class="btn" data-workspace-view="data/loops" data-workspace-stage="loops" data-workspace-search="改善验收">改善验收</button>
  </nav>
  <nav aria-label="采集" data-workspace-children="collection" hidden>
    <button type="button" class="btn" data-workspace-view="collection/tasks">采集流程</button>
    <button type="button" class="btn" data-workspace-view="data/tasks" data-workspace-search="文件接收任务">文件接收</button>
    <button type="button" class="btn" data-workspace-view="collection/sources" data-workspace-search="采集源">采集源</button>
    <button type="button" class="btn" data-workspace-view="collection/runs" data-workspace-search="采集运行记录">运行记录</button>
    <button type="button" class="btn" data-workspace-view="collection/modules" data-workspace-search="采集模块库">模块库</button>
  </nav>
  <nav aria-label="数据资产" data-workspace-children="assets" hidden>
    <button type="button" class="btn" data-workspace-view="data/assets">资产列表</button>
    <button type="button" class="btn" data-workspace-view="data/overview" data-workspace-search="数据总览">数据总览</button>
  </nav>
</div>`;
export const COLLECTION_SHELL_IDENTITY_SCRIPT=String.raw`
      const dataWorkspaceNav=$('dataWorkspaceNav');
      if(dataWorkspaceNav){
        const sections=[$('view-collection'),$('view-data')];
        sections.forEach(section=>section?.classList.add('data-workspace-nav-ready'));
        const buttons=Array.from(dataWorkspaceNav.querySelectorAll('[data-workspace-view]'));
        const groups=Array.from(dataWorkspaceNav.querySelectorAll('[data-workspace-children]'));
        buttons.forEach(button=>button.addEventListener('click',()=>setView(button.dataset.workspaceView)));
        const previousSetView=setView;
        setView=function(){
          const previousHash=location.hash;
          const focusInWorkspace=Boolean(document.activeElement?.closest?.('#view-collection,#view-data'));
          const result=previousSetView.apply(this,arguments);
          const active=state.view==='collection'||state.view==='data';
          const route=state.viewSource;
          const stage=state.view==='collection'||route==='data/tasks'?'collection':(route==='data/overview'?'assets':state.viewChild);
          dataWorkspaceNav.hidden=!active;
          groups.forEach(group=>{group.hidden=!active||group.dataset.workspaceChildren!==stage;});
          buttons.forEach(button=>{
            const current=active&&(button.dataset.workspaceStage ? button.dataset.workspaceStage===stage : button.dataset.workspaceView===route);
            if(current)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
          });
          if(active&&focusInWorkspace&&previousHash!==location.hash){
            const currentTab=buttons.find(button=>!button.dataset.workspaceStage&&button.dataset.workspaceView===route&&button.getAttribute('aria-current')==='page');
            (currentTab||buttons.find(button=>button.dataset.workspaceStage===stage))?.focus({preventScroll:true});
          }
          return result;
        };
      }
      function collectionDataContext(source){
        const requested=resolveViewRequest(location.hash.slice(1));
        return requested.source===source?requested.context:undefined;
      }
      function collectionShellContext(){return JSON.stringify([obsAuthState.me&&obsAuthState.me.user&&obsAuthState.me.user.id,Boolean(obsAuthState.me&&obsAuthState.me.admin),obsActiveTenant(),apiHeaders(false)])}
      let collectionShellIdentity=null;
      const collectionShellPreviousAuth=applyAuthMode;
      applyAuthMode=function(me){const identity=JSON.stringify([me&&me.user&&me.user.id,Boolean(me&&me.admin),obsActiveTenant()]);if(collectionShellIdentity!==null&&collectionShellIdentity!==identity){collectionWorkspace.reset();dataCenterWorkspace.reset()}collectionShellIdentity=identity;const result=collectionShellPreviousAuth(me);if(me&&me.admin){if(state.view==='collection')collectionWorkspace.show(state.viewChild);if(state.view==='data'){
        dataCenterWorkspace.show(state.viewChild,collectionDataContext(state.viewSource));
      }}return result};
      const collectionShellPreviousLogout=obsLogout;
      obsLogout=async function(){collectionWorkspace.reset();dataCenterWorkspace.reset();return collectionShellPreviousLogout()};
      if(typeof loadAll==='function'){
        const collectionShellPreviousLoadAll=loadAll;
        loadAll=async function(force){const workspace=force&&state.view==='collection'?collectionWorkspace:force&&state.view==='data'?dataCenterWorkspace:null;const refresh=workspace&&typeof workspace.refresh==='function'?workspace.refresh():null;const result=await collectionShellPreviousLoadAll(force);if(refresh)await refresh;return result};
      }
`;
