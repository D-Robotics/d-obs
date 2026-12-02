/** Controls, result scope and sample inspection for the OTLP metric query. */
export const OPS_OBSERVABILITY_METRIC_QUERY_SCRIPT = `
      let metricQueryScope='';
      let metricNamesRead=null;
      let metricQueryRevision=0;
      let metricQuerySnapshot=null;
      let metricLastSubmitted=null;
      let metricChartResize=null;
      const metricTimeLabels={60:'最近 1 小时',240:'最近 4 小时',1440:'最近 24 小时',10080:'最近 7 天'};
      function signalQueryAvailable(){return !obsScopeBlocked&&Boolean(obsAuthState.me?.admin||opsAdminToken||state.config)}
      function metricQueryIdentity(){
        return JSON.stringify([obsScopeVersion,obsAuthScopeKey(obsAuthState.me),obsActiveTenant(),opsAdminToken,opsTenantToken]);
      }
      function syncMetricQueryScope(){
        const identity=metricQueryIdentity();
        if(metricQueryScope&&metricQueryScope!==identity){
          metricNamesRead=null;metricQueryRevision++;metricQuerySnapshot=null;metricLastSubmitted=null;
          metricChartResize?.disconnect();metricChartResize=null;
          ['signalMetricInput','signalSsoUser','nlQueryInput'].forEach(id=>{const field=$(id);if(field)field.value=''});
          ['signalMetricList','signalMetricListFeedback','signalsMetricNotice','signalsMetricChart','nlQueryResult'].forEach(id=>$(id)?.replaceChildren());
          $('signalsMetricChart')?.removeAttribute('aria-busy');
          if($('metricAccountSummary'))$('metricAccountSummary').textContent='按账号筛选';
        }
        metricQueryScope=identity;
        return identity;
      }
      function metricQueryFeedback(target,message,retry){
        if(!target)return;
        target.replaceChildren();
        if(message)add(target,'span','',message);
        if(retry){const button=add(target,'button','btn','重试');button.type='button';button.addEventListener('click',retry)}
      }
      async function loadSignalMetricNames(retry=false){
        const list=$('signalMetricList');if(!list)return;
        const scope=syncMetricQueryScope();
        if(metricNamesRead&&!retry)return;
        const read={};metricNamesRead=read;
        const current=()=>read===metricNamesRead&&scope===metricQueryIdentity()&&!obsScopeBlocked;
        const feedback=$('signalMetricListFeedback');
        metricQueryFeedback(feedback,'');
        try{
          const result=await request('/api/ops/observability/metrics/series?limit=500');
          if(!current())return;
          if(!Array.isArray(result.series))throw new Error('invalid_metric_series');
          const names=[...new Set(result.series.map(row=>row.metric).filter(name=>typeof name==='string'&&name))].sort();
          list.replaceChildren();
          names.forEach(name=>{add(list,'option').value=name});
          if(!names.length)metricQueryFeedback(feedback,'暂无可选指标，可直接输入完整指标名。');
        }catch(error){
          if(current())metricQueryFeedback(feedback,'指标列表读取失败，仍可直接输入指标名。',()=>loadSignalMetricNames(true));
        }
      }
      function metricQueryDraft(){
        return {metric:String($('signalMetricInput')?.value||'').trim(),minutes:Number($('signalMinutes')?.value)||240,ssoUser:String($('signalSsoUser')?.value||'').trim()};
      }
      function metricQueryDraftChanged(){
        if(typeof pendingSignalsDeepLink!=='undefined'&&pendingSignalsDeepLink?.child==='metrics')pendingSignalsDeepLink=null;
        if(signalQueryAvailable())syncMetricQueryScope();
        metricQueryRevision++;
        const draft=metricQueryDraft(),summary=$('metricAccountSummary');
        if(summary)summary.textContent=draft.ssoUser?'账号筛选已填写':'按账号筛选';
        $('signalsMetricChart')?.removeAttribute('aria-busy');
        const same=metricQuerySnapshot&&JSON.stringify(draft)===JSON.stringify(metricQuerySnapshot.criteria);
        const message=metricQuerySnapshot&&!same?'条件已修改 · 当前显示上次查询结果':(metricLastSubmitted&&!same?'条件已修改，点击查询指标更新。':'');
        metricQueryFeedback($('signalsMetricNotice'),message);
      }
      function metricQuerySeries(rows){
        return rows.map(row=>{
          const labels=Object.entries(row.labels||{}).map(([key,value])=>key+'='+String(value)).join(' · ');
          const points=(Array.isArray(row.points)?row.points:[]).filter(point=>Number.isFinite(point.ts)&&Number.isFinite(point.value));
          return {name:labels||'无标签',points,bucketMs:Number(row.bucketMs)||0};
        }).filter(series=>series.points.length);
      }
      function metricResponseWindow(window){
        return window&&Number.isFinite(window.fromMs)&&Number.isFinite(window.toMs)&&window.toMs>window.fromMs?window:null;
      }
      function renderQueryPlot(parent,series,minutes,window){
        const chart=add(parent,'div','signals-chart-wrap metric-query-plot');
        const draw=()=>renderSignalsChart(chart,series,minutes,undefined,undefined,undefined,window);
        draw();
        if(typeof ResizeObserver!=='function')return null;
        let width=chart.clientWidth;
        const observer=new ResizeObserver(()=>{
          if(!chart.isConnected){observer.disconnect();return}
          if(!chart.clientWidth||width===chart.clientWidth)return;
          width=chart.clientWidth;draw();
        });
        observer.observe(chart);
        return observer;
      }
      function renderMetricSampleTable(parent,series){
        const details=add(parent,'details','detail-sections metric-sample-details');
        add(details,'summary','detail-summary','查看数据点');
        details.addEventListener('toggle',()=>{
          if(!details.open||details.children.length>1)return;
          const controls=add(details,'div','metric-sample-tools');
          const label=add(controls,'label','','序列');
          const select=add(label,'select');
          series.forEach((item,index)=>{const option=add(select,'option','',item.name);option.value=String(index)});
          const wrap=add(details,'div','metric-sample-scroll');
          wrap.tabIndex=0;wrap.setAttribute('role','region');wrap.setAttribute('aria-label','指标数据点');
          function render(){
            const item=series[Number(select.value)||0];
            if(!item)return;
            wrap.replaceChildren();
            const table=add(wrap,'table','signals-log-table');
            add(table,'caption','sr-only',item.name+' · '+item.points.length+' 个返回数据点');
            const header=add(add(table,'thead'),'tr');
            [item.bucketMs?'分桶起点':'时间',item.bucketMs?'桶均值':'值'].forEach(text=>add(header,'th','',text).setAttribute('scope','col'));
            const rows=add(table,'tbody');
            item.points.forEach(point=>{const row=add(rows,'tr');add(row,'td','',when(point.ts));add(row,'td','',String(point.value))});
          }
          select.addEventListener('change',render);render();
        });
      }
      function renderMetricQuerySnapshot(target,snapshot){
        metricChartResize?.disconnect();metricChartResize=null;
        target.replaceChildren();
        const {criteria,window,series}=snapshot;
        const header=add(target,'div','metric-query-result-head');
        add(header,'h2','',criteria.metric);
        const range=window?when(window.fromMs)+' → '+when(window.toMs):(metricTimeLabels[criteria.minutes]||criteria.minutes+' 分钟');
        add(header,'p','',[range,criteria.ssoUser?'账号 '+criteria.ssoUser:null,series.length?series.length+' 条序列':null].filter(Boolean).join(' · '));
        if(!series.length){add(target,'div','signals-empty',criteria.ssoUser?'此窗口内该账号没有匹配的指标数据点。':'所选范围内没有数据点');return}
        metricChartResize=renderQueryPlot(target,series,criteria.minutes,window);
        renderMetricSampleTable(target,series);
      }
      async function runSignalsMetricQuery(){
        const target=$('signalsMetricChart'),notice=$('signalsMetricNotice');if(!target)return;
        if(!signalQueryAvailable()){metricQueryFeedback(notice,'正在确认访问权限，可稍后查询。');return}
        const scope=syncMetricQueryScope();
        const criteria=metricQueryDraft();
        if(!criteria.metric){metricQueryFeedback(notice,'请选择或输入指标名。');$('signalMetricInput')?.focus();return}
        metricLastSubmitted=criteria;
        const revision=++metricQueryRevision;
        const current=()=>revision===metricQueryRevision&&scope===metricQueryIdentity()&&!obsScopeBlocked&&JSON.stringify(criteria)===JSON.stringify(metricQueryDraft());
        target.setAttribute('aria-busy','true');
        metricQueryFeedback(notice,metricQuerySnapshot?'正在查询 · 当前显示上次结果':'正在查询指标…');
        const params=new URLSearchParams({metric:criteria.metric,minutes:String(criteria.minutes),points:'240'});
        if(criteria.ssoUser)params.set('ssoUserId',criteria.ssoUser);
        try{
          const data=await request('/api/ops/observability/metrics/query?'+params);
          if(!current())return;
          if(!Array.isArray(data.series))throw new Error('invalid_metric_result');
          const series=metricQuerySeries(data.series);
          metricQuerySnapshot={criteria,series,window:metricResponseWindow(data.window)};
          renderMetricQuerySnapshot(target,metricQuerySnapshot);
          metricQueryFeedback(notice,'');
        }catch(error){
          if(current()){
            if(error.status===403||error.status===401||error.message==='not_authorized'){
              metricQuerySnapshot=null;metricChartResize?.disconnect();metricChartResize=null;target.replaceChildren();
            }
            const reason=signalsLoadError(error);
            const message=reason==='数据读取失败，请稍后重试'?'指标查询失败，请稍后重试':'指标查询失败 · '+reason;
            metricQueryFeedback(notice,message+(metricQuerySnapshot?' · 当前显示上次结果':''),runSignalsMetricQuery);
          }
        }finally{if(current())target.removeAttribute('aria-busy')}
      }
      function refreshSubmittedMetricQuery(){
        syncMetricQueryScope();
        if(metricLastSubmitted&&JSON.stringify(metricLastSubmitted)===JSON.stringify(metricQueryDraft()))return runSignalsMetricQuery();
      }
`;
