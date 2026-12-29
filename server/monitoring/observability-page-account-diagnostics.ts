export const ACCOUNT_DIAGNOSTICS_STYLE = `
  .account-filters{display:grid;grid-template-columns:1.5fr 1fr 1.5fr 1fr auto;gap:12px;align-items:end;padding:12px}
  .account-filters label{display:block;font-size:12px;color:var(--muted);margin-bottom:5px}
  .account-filters input,.account-filters select{width:100%;min-width:0}
  .account-filters>div,#accountActivityResult,.account-details{min-width:0}
  #accountActivityResult{padding:0 12px 12px;overflow-wrap:anywhere}
  #accountActivityResult .account-diagnostics{padding:12px 0;line-height:1.65;font-size:13px;border-top:1px solid var(--line)}
  #accountActivityResult .account-diagnostics summary{cursor:pointer;font-weight:600}
  .account-details{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:8px 16px;margin:10px 0}
  .account-details dt{color:var(--muted);font-size:12px}.account-details dd{margin:0;overflow-wrap:anywhere}
  #accountActivityResult .summary-card:nth-child(2) .summary-value{font-size:16px;line-height:1.5}
  #accountActivityResult .summary-card{min-width:0}
  @media (max-width:1050px){.account-filters{grid-template-columns:repeat(2,minmax(0,1fr))}}
  @media (max-width:520px){#accountSearchBtn{grid-column:1/-1}#accountActivityResult .form-actions{flex-wrap:wrap}#accountActivityResult .rule-summary{grid-template-columns:repeat(2,minmax(0,1fr))}}
`;

export const ACCOUNT_DIAGNOSTICS_SCRIPT = `
  const accountFailureLabels=new Map(Object.entries({
    first_chunk_timeout:'首个模型输出超时',stream_idle_timeout:'流式输出中断超时',gateway_timeout:'网关超时，具体环节未确认',
    gateway_auto_upstream_timeout:'网关报告上游超时',headers_timeout:'响应头超时',admission_timeout:'准入超时',
    connect_timeout:'连接超时',dns_error:'域名解析失败',connection_reset:'连接重置',connection_refused:'连接被拒绝',
    network_error:'网络异常',tool_blocked:'工具被阻断',blocked:'执行受阻',aborted:'运行中止',timeout:'超时',
    provider_error:'模型服务错误'
  }));
  function accountFailureLabel(code){return accountFailureLabels.get(code)||code||'未确认'}
  function accountCoverage(row){
    if(!row.run_id)return '无运行 ID，无法核对';
    if(row.has_run==null||row.has_trace==null)return '待核对';
    if(row.has_run&&row.has_trace)return '已关联';
    return (!row.has_run&&!row.has_trace)?'缺 Run 和 Trace':(!row.has_run?'缺 Run':'缺 Trace');
  }
  function renderAccountCoverage(root,r){
    const c=r.coverage;
    if(r.warnings&&r.warnings.length)add(root,'p','hint',r.warnings.join(' '));
    if(!c){add(root,'p','hint','上报完整性暂时无法核对，请稍后重试。');return}
    const missing=c.missingRuns+c.missingTraces+c.unlinked;
    add(root,'p','hint',missing
      ?'按会话轮次核对上报：缺 Run '+c.missingRuns+' 轮，缺 Trace '+c.missingTraces+' 轮，无运行 ID '+c.unlinked+' 轮。缺项可能重叠。成功请求可能按策略采样，缺少链路不能判定为失败。延迟上报后可重新查询。'
      :(r.turns.total?'会话均已关联运行和链路。':'所选条件下暂无会话轮次。'));
  }
  function showAccountDiagnostics(panel,row,outcome,open){
    panel.replaceChildren();
    const d=row.inference_diagnostics||{};
    const reason=d.reason||row.error_category;
    const summary=add(panel,'summary','',when(row.started_at)+' · '+outcome+(reason?' · '+accountFailureLabel(reason):'')+' · 运行诊断');
    const ms=n=>Number.isFinite(n)?n+' ms':'未记录';
    const fields=[
      ['运行 ID',row.run_id],['网关主机',d.gatewayHost],['请求模型',d.requestedModel||row.model],['实际模型',d.actualModel||'未确认'],
      ['实际平台',d.platform||'未确认'],['提供方',d.provider],['网关请求 ID',d.requestId],['网关运行摘要',d.gatewayRunRef],
      ['阶段',d.stage],['原因代码',reason],['超时限制',ms(d.timeoutMs)],['收到响应头',ms(d.firstByteMs)],
      ['本次请求耗时',ms(d.elapsedMs)],['请求次数',d.attempts]
    ];
    if(!d.actualModel&&d.previousModel)fields.push(['此前确认的模型（仅供参考）',d.previousModel]);
    if(!d.platform&&d.previousPlatform)fields.push(['此前确认的平台（仅供参考）',d.previousPlatform]);
    const tools=row.failed_tool_summary||[];
    if(tools.length)fields.push(['未成功的工具',tools.map(t=>t.toolName+' ('+t.category+')').join('、')]);
    const grid=make('dl','account-details');
    for(const [name,value] of fields){
      const field=make('div');add(field,'dt','',name);add(field,'dd','',String(value??'未记录'));grid.appendChild(field);
    }
    panel.appendChild(grid);
    if(!d.actualModel)add(panel,'div','hint','本次请求没有模型身份回执，不能据请求模型或此前结果判断实际模型。');
    panel.open=open;
    return summary;
  }
`;
