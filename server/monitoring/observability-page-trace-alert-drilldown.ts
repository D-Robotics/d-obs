/** Open an alert contributor through the normal protected Run detail reader. */
export const OPS_OBSERVABILITY_TRACE_ALERT_DRILLDOWN = String.raw`
      let alertRunDrilldown=null;
      function alertRunDrilldownAllowed(){
        return !(typeof obsScopeBlocked!=='undefined'&&obsScopeBlocked)&&
          !(typeof opsTenantMode!=='undefined'&&opsTenantMode)&&
          !(typeof opsMemberMode!=='undefined'&&opsMemberMode)&&
          !(typeof obsActiveTenant==='function'&&obsActiveTenant());
      }
      function alertRunScopeContains(scope,timestamp){
        const time=Date.parse(timestamp);
        return Number.isFinite(time)&&time>=Date.parse(scope.windowStart)&&time<=Date.parse(scope.windowEnd);
      }
      function openAlertRunDrilldown(scope,run,returnToEvidence){
        if(!alertRunDrilldownAllowed()||!['overview','alerts','gateway'].includes(state.view)||!scope||!run)return false;
        const objectId=scope.objectId;
        const locator=run.locator;
        const from=Date.parse(scope.windowStart),to=Date.parse(scope.windowEnd);
        if(typeof objectId!=='string'||!/^[a-z][a-z0-9_-]*\/[a-zA-Z0-9._:@-]{1,160}$/.test(objectId)||
          !Number.isFinite(from)||!Number.isFinite(to)||from>=to||
          !alertRunScopeContains(scope,run.failureAt||run.startedAt)||
          (run.failureAt&&(!Number.isFinite(Date.parse(run.startedAt))||Date.parse(run.startedAt)>Date.parse(run.failureAt)))||
          !['production','staging','development','test'].includes(run.environment)||
          !/^run-[0-9a-f]{16}$/.test(run.runRef)||typeof locator!=='string'||locator.length>4096||
          !/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(locator))return false;
        const source={
          objectId,windowStart:new Date(from).toISOString(),windowEnd:new Date(to).toISOString(),
          identity:traceDetailIdentityKey(),environment:run.environment,runRef:run.runRef,
          failureAt:run.failureAt||null,startedAt:run.startedAt,
          view:state.viewSource||state.view,hash:location.hash.slice(1),
          returnToEvidence,returning:false,
        };
        closeAlertDetail();
        source.returnFocus=document.activeElement;
        setView('traces/runs',false);
        if(state.view!=='traces'||state.viewChild!=='runs')return false;
        history.pushState(null,'','#traces/runs');
        openRunObservability(run,source);
        return true;
      }
      function alertRunDrilldownMatches(detail){
        const run=detail&&detail.run;
        return !alertRunDrilldown||Boolean(run&&run.runRef===alertRunDrilldown.runRef&&
          run.environment===alertRunDrilldown.environment&&
          (alertRunDrilldown.failureAt?Date.parse(run.startedAt)===Date.parse(alertRunDrilldown.startedAt):
            alertRunScopeContains(alertRunDrilldown,run.startedAt)));
      }
      function syncAlertRunDrilldownView(name,child,updateHash){
        if(alertRunDrilldown&&(name!=='traces'||child!=='runs'||updateHash))resetTraceDetailForPage();
      }
      function restoreAlertRunDrilldownFromHash(raw){
        const source=alertRunDrilldown;
        if(!source||raw!==source.hash)return false;
        resetTraceDetailForPage();
        if(!alertRunDrilldownAllowed()||source.identity!==traceDetailIdentityKey())return false;
        setView(source.view,false);
        if(source.returnFocus&&source.returnFocus.isConnected&&source.returnFocus.focus)source.returnFocus.focus({preventScroll:true});
        if(typeof source.returnToEvidence==='function')source.returnToEvidence();
        return true;
      }
      function leaveAlertRunDrilldown(){
        const source=alertRunDrilldown;
        if(!source)return false;
        if(!source.returning){
          source.returning=true;
          history.back();
          if(alertRunDrilldown!==source)return true;
          // Some browser contexts ignore a script-driven history traversal.
          // The close control must still restore the selected evidence.
          setTimeout(()=>{
            if(alertRunDrilldown!==source)return;
            history.replaceState(null,'',source.hash?'#'+source.hash:location.pathname+location.search);
            restoreAlertRunDrilldownFromHash(source.hash);
          },350);
        }
        return true;
      }
`;
