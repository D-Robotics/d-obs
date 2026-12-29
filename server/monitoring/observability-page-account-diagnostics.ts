export const ACCOUNT_DIAGNOSTICS_STYLE = `
  .account-filters{display:grid;grid-template-columns:1.35fr .85fr 1.5fr 1.2fr .95fr auto;gap:12px;align-items:end;padding:12px}
  .client-events{display:flex;flex-wrap:wrap;gap:6px 18px;list-style:none;padding:0;margin:10px 0;font-size:13px}
  .client-events time{color:var(--muted);font-variant-numeric:tabular-nums;margin-right:5px}
  .account-filters label{display:block;font-size:12px;color:var(--muted);margin-bottom:5px}
  .account-filters input,.account-filters select{width:100%;min-width:0}
  .account-filters>div,#accountActivityResult,.account-details{min-width:0}
  #accountActivityResult{padding:0 12px 12px;overflow-wrap:anywhere}
  #accountActivityResult .account-diagnostics{padding:12px 0;line-height:1.65;font-size:13px;border-top:1px solid var(--line)}
  #accountActivityResult .account-diagnostics summary{cursor:pointer;font-weight:600}
  .account-finding{background:var(--panel2);border-left:3px solid var(--muted);padding:10px 14px;margin:10px 0}
  .account-finding strong{display:block;font-size:14px}
  .account-finding p{margin:3px 0 0}
  .account-finding .account-details{margin-bottom:0;grid-template-columns:repeat(4,minmax(0,1fr))}
  @media(max-width:1000px){.account-finding .account-details{grid-template-columns:repeat(2,minmax(0,1fr))}}
  @media(max-width:520px){.account-diagnostics .account-details{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}}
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
    network_error:'网络异常',tls_error:'TLS 证书或握手异常',tool_blocked:'工具被阻断',blocked:'执行受阻',aborted:'运行中止',timeout:'超时',
    provider_error:'模型服务错误',FLAGSHIP_STATUS_UNAVAILABLE:'账号权益校验失败'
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
  function accountFields(panel,fields){
    const grid=make('dl','account-details');
    for(const [name,value] of fields){
      const field=make('div');add(field,'dt','',name);add(field,'dd','',String(value??'未记录'));grid.appendChild(field);
    }
    panel.appendChild(grid);
  }
  function accountGatewayFinding(panel,g,d,ms){
    const box=add(panel,'div','account-finding','');
    if(g.status!=='matched'){
      const note={unavailable:'网关审计暂不可用，请稍后重查。',unverified:'缺少可核验的账号绑定或请求时间。',
        ambiguous:'同一运行有多个候选请求，无法唯一定位。',conflict:'网关与客户端记录有冲突，请核对请求 ID。',
        not_found:'未找到匹配记录。日志可能尚未入库或已过期，无法判断请求是否到达网关。'};
      add(box,'strong','','网关日志未关联');add(box,'p','',note[g.status]||'证据不足。');return;
    }
    const phase={
      before_headers:'等待响应头超时',after_headers:'收到响应头后等待首段内容超时',stream:'接收流式内容时超时',
      upstream:'上游模型服务异常',gateway_admission:'网关准入阶段失败',gateway:'网关请求异常',
      proxy:'代理响应异常',late_content:'网关首段内容晚于客户端等待时限',pending:'网关尚无完成记录',
      complete:'网关请求完成',unknown:'故障环节待确认'
    };
    const title=g.phase==='before_headers'&&Number.isFinite(d.client?.wireHeadersMs)?'Studio 等待响应头超时':phase[g.phase];
    add(box,'strong','',(title||phase.unknown)+' · 已关联网关日志');
    if(g.phase==='before_headers'&&Number.isFinite(d.client?.wireHeadersMs)){
      add(box,'p','','客户端网络层已收到响应头，Studio 等待响应交付时超时。');
    }else if(['before_headers','after_headers','stream'].includes(g.phase)){
      add(box,'p','','网关在等待时限内完成。请排查代理、网络和客户端接收过程。');
    }
    const result={pending:'未结束',success:'成功',failed:'失败'};
    accountFields(box,[
      ['网关节点',g.node||'未确认'],['实际平台',g.platform||d.platform||'未确认'],
      ['实际模型',g.model||d.actualModel||'未确认'],['网关结果',(result[g.gatewayResult]||'未知')+(g.httpStatus?' · HTTP '+g.httpStatus:'')],
      ['网关总耗时',ms(g.durationMs)],['网关首段内容',ms(g.firstContentMs)],['上游耗时',ms(g.upstreamMs)],['客户端等待',ms(d.elapsedMs)]
    ]);
  }
  function accountTimeoutPhase(row,d){
    const c=d.client;
    if(!c||row.gateway_evidence?.phase||!['first_chunk_timeout','headers_timeout'].includes(d.reason))return;
    const logged=event=>c.log?.some(item=>item.event===event);
    if(d.stage==='prepare'||d.stage==='admission'||d.stage==='stream'||d.stage==='completed'||
      Number.isFinite(c.firstContentMs)||logged('first_content'))return;
    if(Number.isFinite(d.firstByteMs)||logged('headers'))
      return d.reason==='first_chunk_timeout'?'Studio 收到响应头后等待首段输出超时':undefined;
    if(Number.isFinite(c.wireHeadersMs)||logged('wire_headers'))
      return '网络层已收到响应头，Studio 等待响应交付时超时';
    if(d.stage==='request'&&Number.isFinite(c.sentMs)&&!c.httpStatus&&!logged('http_error'))
      return '等待响应头超时';
  }
  function accountClientDiagnosis(panel,row,d,ms,timeoutPhase){
    const c=d.client;
    if(!c){add(panel,'p','hint','该次运行没有客户端诊断记录。');return}
    const box=add(panel,'section','account-finding','');
    const route={auto:'内置自动路由',strict:'内置指定模型',custom:'自定义模型',admission:'准入检查'};
    add(box,'strong','','客户端诊断 · '+(route[c.route]||'来源未知'));
    const reused=c.connection==='reused';
    const phase=n=>reused?'复用连接':ms(n);
    const scope={loopback:'本机',private:'内网',public:'外部',unknown:'范围未知'};
    const address=c.route==='custom'?[scope[c.endpointScope],c.endpointRef&&'已脱敏 · '+c.endpointRef].filter(Boolean).join(' · '):d.gatewayHost;
    const fields=[
      ['客户端', [row.client_type,row.app_version].filter(Boolean).join(' ')||'未知'],
      ['客户端匿名编号',c.deviceRef],['服务地址',address||'未记录'],
      ['网络层状态',c.httpStatus?'HTTP '+c.httpStatus:'未收到状态码'],
      ['DNS 解析',phase(c.dnsMs)],['TCP 连接',phase(c.tcpMs)],['TLS 握手',phase(c.tlsMs)],
      ['发出请求',ms(c.sentMs)],['网络层收到响应头',ms(c.wireHeadersMs)],
      ['Studio 收到响应头',ms(d.firstByteMs)],['首段输出',ms(c.firstContentMs)],['最后一次请求耗时',ms(d.elapsedMs)]
    ];
    const beforeDispatch=d.stage==='prepare'||(c.route==='admission'&&row.error_category==='FLAGSHIP_STATUS_UNAVAILABLE');
    accountFields(box,beforeDispatch?[...fields.slice(0,2),['检查耗时',ms(d.elapsedMs)]]:fields);
    if(d.stage==='prepare')add(box,'p','','当前请求仅记录了初始化过程，没有记录到发送事件。');
    if(timeoutPhase){
      add(box,'p','',timeoutPhase==='等待响应头超时'?'请求已发出，等待响应头超时。仅凭客户端记录无法确定根因。':timeoutPhase+'。');
    }else if(d.reason==='first_chunk_timeout'&&!row.gateway_evidence?.phase){
      add(box,'p','','客户端记录不足，无法确认超时发生在哪一段。');
    }
    if(!c.log?.length)return;
    const names={admission:'准入检查',dispatch:'开始请求',lookup:'域名解析完成',connected:'已连接',tls:'握手完成',sent:'发送请求',
      wire_headers:'网络层收到响应头',headers:'Studio 收到响应头',first_content:'首段输出',stream_error:'流异常',
      aborted:'请求中止',transport_error:'传输失败',http_error:'HTTP 异常',done:'输出完成',failed:'失败',timeout:'超时',cancelled:'用户取消'};
    add(box,'div','hint',beforeDispatch?'客户端日志 · 从检查开始计时':'最后一次请求日志 · 从请求开始计时');
    const list=add(box,'ol','client-events','');
    for(const item of c.log){
      const li=add(list,'li','','');add(li,'time','','+'+ms(item.atMs));add(li,'span','',names[item.event]||'未识别事件');
    }
  }
  function showAccountDiagnostics(panel,row,outcome,open){
    panel.replaceChildren();
    const d=row.inference_diagnostics||{};
    const reason=d.reason||row.error_category;
    const timeoutPhase=accountTimeoutPhase(row,d);
    const summary=add(panel,'summary','',when(row.started_at)+' · '+outcome+(reason?' · '+(timeoutPhase||accountFailureLabel(reason)):'')+' · 运行诊断');
    const ms=n=>Number.isFinite(n)?n+' ms':'未记录';
    const g=row.gateway_evidence;
    const linked=g?.status==='matched';
    if(g)accountGatewayFinding(panel,g,d,ms);
    accountClientDiagnosis(panel,row,d,ms,timeoutPhase);
    const count=n=>Number.isSafeInteger(n)&&n>=0?n+' 次':'未记录';
    const fields=[
      ['运行 ID',row.run_id],['请求模型',d.requestedModel||(!d.client&&row.model)||'未记录'],
      ...(d.client?.route==='custom'?(d.requestId?[['服务请求 ID',d.requestId]]:[]):
        [['网关请求 ID',linked?g.requestId:d.requestId],['网关运行摘要',d.gatewayRunRef]]),
      ['客户端阶段',d.stage],['原因代码',reason],['超时限制',ms(d.timeoutMs)],
      d.client?.route==='custom'?['本轮请求次数',count(d.client.requestCount)]:['本次尝试次数',count(d.attempts)],
      ['本轮重试次数',count(row.retry_count)],['本轮总耗时',ms(row.elapsed_ms)],['提供方',d.provider]
    ];
    if(!d.client)fields.push(['网关主机',d.gatewayHost],['收到响应头',ms(d.firstByteMs)],['本次请求耗时',ms(d.elapsedMs)]);
    if(!linked)fields.push(['实际模型',d.actualModel||'未确认'],['实际平台',d.platform||'未确认']);
    if(linked&&g.proxyStatus)fields.push(['代理响应','HTTP '+g.proxyStatus]);
    if(!d.actualModel&&d.previousModel)fields.push(['此前确认的模型（仅供参考）',d.previousModel]);
    if(!d.platform&&d.previousPlatform)fields.push(['此前确认的平台（仅供参考）',d.previousPlatform]);
    const tools=row.failed_tool_summary||[];
    if(tools.length)fields.push(['未成功的工具',tools.map(t=>t.toolName+' ('+t.category+')').join('、')]);
    accountFields(panel,fields);
    if(reason==='FLAGSHIP_STATUS_UNAVAILABLE')add(panel,'div','hint','权益校验失败，尚未请求模型。');
    else if(!d.actualModel)add(panel,'div','hint',linked&&g.model?'客户端未收到模型回执，模型信息来自网关审计。':'本次请求没有模型身份回执，不能据请求模型或此前结果判断实际模型。');
    panel.open=open;
    return summary;
  }
`;
