/**
 * Action-first Platform Assistant Self-Evolution workbench UI rendered at the
 * top of #evolutionModuleContent. Keeps strict DOM safety (no innerHTML),
 * identity-epoch cancellation, read-only guards, and zero unescaped regexes.
 */

export const ASSISTANT_EVOLUTION_STYLE = `
  .aevo-workspace{padding:18px;border:1px solid var(--line);border-radius:10px;background:var(--panel);margin-bottom:14px}
  .aevo-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:12px}
  .aevo-head h2{margin:0;font-size:16px}
  .aevo-sub{font-size:12px;color:var(--muted);margin-top:4px;line-height:1.5}
  .aevo-badges{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
  .aevo-pill{display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid var(--line);background:var(--panel2);color:var(--text)}
  .aevo-pill.live{border-color:var(--green);color:var(--green)}
  .aevo-pill.warn{border-color:var(--orange);color:var(--orange)}
  .aevo-pill.bad{border-color:var(--red);color:var(--red)}
  .aevo-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:12px 0}
  .aevo-kpi{padding:12px 14px;border:1px solid var(--line);border-radius:8px;background:var(--panel2)}
  .aevo-kpi .k-label{font-size:11px;color:var(--muted)}
  .aevo-kpi .k-val{font-size:21px;font-weight:650;margin:4px 0 2px;color:var(--text)}
  .aevo-kpi .k-val.good{color:var(--green)}
  .aevo-kpi .k-val.warn{color:var(--orange)}
  .aevo-kpi .k-sub{font-size:11px;color:var(--muted);line-height:1.45}
  .aevo-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:12px 0}
  .aevo-section{margin-top:14px;padding:14px;border:1px solid var(--line);border-radius:8px;background:var(--panel2)}
  .aevo-section h3{margin:0 0 6px;font-size:13.5px}
  .aevo-error{color:var(--red);font-size:12px;margin:8px 0;padding:8px 10px;border:1px solid var(--red);border-radius:6px}
  .aevo-notice{font-size:12px;color:var(--muted);padding:10px 12px;border:1px dashed var(--line);border-radius:7px;line-height:1.6;margin:8px 0}
  .aevo-diff{padding:11px 13px;border-left:3px solid var(--green);border-radius:6px;background:var(--panel);margin:10px 0;font-size:12px;line-height:1.6}
  .aevo-diff.warn{border-left-color:var(--orange)}
  .aevo-diff code{font-size:11px;padding:1px 5px;border-radius:4px;background:var(--panel2)}
  .aevo-grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:12px}
  .aevo-workspace table{width:100%;border-collapse:collapse;font-size:12px}
  .aevo-workspace th,.aevo-workspace td{padding:8px 9px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}
  .aevo-workspace td.wrap{white-space:normal;overflow-wrap:anywhere;max-width:340px}
  .aevo-workspace .table-wrap{overflow-x:auto;margin-top:8px}
  .aevo-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:8px}
  .aevo-form .full{grid-column:1 / -1}
  .aevo-form label{display:block;font-size:11px;color:var(--muted);margin-bottom:3px}
  .aevo-workspace input,.aevo-workspace select,.aevo-workspace textarea{width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:var(--text);font:inherit;font-size:12px}
  .aevo-workspace textarea{min-height:66px;resize:vertical}
  .aevo-workspace button:disabled{opacity:.5;cursor:not-allowed}
  .aevo-sim-out{margin-top:10px;padding:10px 12px;border:1px solid var(--line);border-radius:7px;background:var(--panel);font-size:12px;line-height:1.6}
  .aevo-legacy{margin-top:14px;padding:12px 14px;border:1px solid var(--line);border-radius:8px;background:var(--panel2)}
  .aevo-legacy summary{cursor:pointer;font-size:12px;font-weight:600;color:var(--muted)}
  .aevo-legacy-body{margin-top:12px}
  @media(max-width:1100px){.aevo-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.aevo-grid-2{grid-template-columns:1fr}}
  @media(max-width:640px){.aevo-kpis,.aevo-form{grid-template-columns:1fr}}
`;

export const ASSISTANT_EVOLUTION_SCRIPT = `
  const aevoApi='/api/ops/observability/evolution/playbooks';
  const aevoKindLabels={workflow_playbook:'工作流 Playbook',failure_recovery:'故障恢复',guardrail:'安全护栏'};
  const aevoIntentLabels={incident_triage:'事故排查',alert_tuning:'告警调优',board_management:'看板管理',trace_investigation:'链路排查',account_audit:'账号审计',device_ops:'设备运维',log_query:'日志查询',slo_check:'SLO 检查',action_proposal:'行动提案',model_pool:'模型池',collection_ops:'采集任务',general:'通用运维'};
  const aevoGateLabels={comparison_budget_exceeded:'评测预算不足',prompt_budget_exceeded:'提示词注入长度超限',invalid_catalog_operation:'包含未注册的平台操作',frozen_regression:'历史好评任务出现回归',adaptive_regression:'弱点案例出现回归',holdout_regression:'独立留出案例出现回归',noise_hit_regression:'对无关任务发生误触发干扰',missing_adaptive_cases:'缺少待优化的弱点案例',adaptive_improvement_required:'候选未能改善弱点案例',holdout_transfer_required:'候选未能在独立留出集上迁移生效',no_rule_change:'规则内容未发生变化'};
  const aevoErrLabels={assistant_evo_no_real_signals:'当前账号还没有待优化的真实失败或点踩任务；可以先使用 AI 助手产生真实记录，或点击「加载运维演练集」体验完整闭环。',assistant_evo_candidate_pending:'已有待验收候选，请先接受或拒绝后再生成新候选。',assistant_evo_proposal_no_change:'当前所有痛点信号已被活跃策略覆盖，暂无新增规则可提炼。',assistant_evo_stale_revision:'策略状态刚被更新，已自动刷新最新修订号，请重试。',assistant_evo_gate_failed:'候选未通过回放门禁，禁止上线。',assistant_evo_accepted_rules_required:'当前尚无已接受的规则可启用，请先完成一轮候选验收。',assistant_evo_operator_scope_required:'仅平台管理员账号可使用助手自进化工作台。',assistant_evo_identity_required:'请使用个人 SSO 管理员身份登录后操作。'};
  const aevoState={overview:null,signals:[],signalStats:null,availableOps:[],loading:false,busy:false,error:'',loadedAt:0,epoch:0,identity:'',readOnly:false,simMsg:'',simView:'signals/panels',simOp:'',simStatus:'',simCode:'',simResult:null,simBusy:false,customOpen:false,customTitle:'',customKind:'workflow_playbook',customView:'',customIntent:'incident_triage',customOp:'',customErr:'',customRec:'',customGuidance:'',lineageOpen:false};

  function aevoIdentity(){return JSON.stringify([apiHeaders(false),obsAuthState.me&&obsAuthState.me.user&&obsAuthState.me.user.id,Boolean(obsAuthState.me&&obsAuthState.me.admin)])}
  function aevoReset(){aevoState.epoch++;Object.assign(aevoState,{overview:null,signals:[],signalStats:null,availableOps:[],loading:false,busy:false,error:'',loadedAt:0,readOnly:false,simResult:null,simBusy:false,customOpen:false,customTitle:'',customView:'',customOp:'',customErr:'',customRec:'',customGuidance:'',lineageOpen:false});aevoState.identity=aevoIdentity()}
  function aevoFriendlyError(raw){const msg=String(raw||'');return aevoErrLabels[msg]||msg||'请求失败'}
  function aevoBtn(root,label,cls,action,disabled,mutation=true){const b=add(root,'button','btn'+(cls?' '+cls:''),label);b.type='button';b.disabled=Boolean(disabled||aevoState.busy||aevoState.loading||(mutation&&aevoState.readOnly));b.addEventListener('click',action);return b}
  function aevoShortOp(op){return String(op||'').replace('/api/ops/observability/','/')}
  function aevoTriggerText(trigger){
    if(!trigger)return '—';
    const parts=[];
    if(trigger.operationIds&&trigger.operationIds.length)parts.push('操作 '+trigger.operationIds.map(aevoShortOp).join('、'));
    if(trigger.httpStatuses&&trigger.httpStatuses.length)parts.push('HTTP '+trigger.httpStatuses.join('/'));
    if(trigger.errorCodes&&trigger.errorCodes.length)parts.push('错误码 '+trigger.errorCodes.join('/'));
    if(trigger.assistantErrorCodes&&trigger.assistantErrorCodes.length)parts.push('助手异常 '+trigger.assistantErrorCodes.join('/'));
    if(trigger.views&&trigger.views.length)parts.push('视图 '+trigger.views.join('/'));
    if(trigger.intentTags&&trigger.intentTags.length)parts.push('意图 '+trigger.intentTags.map(t=>aevoIntentLabels[t]||t).join('/'));
    return parts.join(' · ')||'—';
  }
  function aevoSyncBadge(){
    const badge=$('evolutionCount');if(!badge)return;
    const ov=aevoState.overview;const sigs=aevoState.signals||[];
    const count=(ov&&ov.counts&&ov.counts.pendingCandidate?1:0)+sigs.length;
    if(count>0){badge.textContent=String(count);badge.hidden=false}
  }
  function aevoTable(root,headers,rows,emptyText){
    if(!rows.length){add(root,'div','aevo-notice',emptyText||'暂无数据');return}
    const wrap=make('div','table-wrap');const t=make('table');const thead=make('thead');const hr=make('tr');
    headers.forEach(h=>add(hr,'th','',h));thead.appendChild(hr);t.appendChild(thead);
    const tbody=make('tbody');
    rows.forEach(row=>{const tr=make('tr');row.forEach((cell,idx)=>{
      if(cell&&typeof cell==='object'&&cell.node){const td=make('td',cell.cls||'');td.appendChild(cell.node);tr.appendChild(td)}
      else add(tr,'td',idx>=headers.length-2?'wrap':'',String(cell??'—'));
    });tbody.appendChild(tr)});
    t.appendChild(tbody);wrap.appendChild(t);root.appendChild(wrap);
  }

  function aevoRender(){
    const root=$('evolutionModuleContent');if(!root)return;
    let panel=root.querySelector('[data-assistant-evolution]');
    if(panel)panel.remove();
    panel=make('section','aevo-workspace');panel.setAttribute('data-assistant-evolution','');panel.setAttribute('aria-label','平台助手自进化引擎');
    root.insertBefore(panel,root.firstChild||null);
    if(aevoState.identity!==aevoIdentity())aevoReset();

    const ov=aevoState.overview;
    const head=make('div','aevo-head');
    const titleBox=make('div');
    add(titleBox,'h2','','平台助手自进化引擎');
    add(titleBox,'div','aevo-sub','从真实助手失败、点踩与工具报错中自动提炼排查 Playbook / 避坑恢复规则 → 三组确定性回放验收 → 直接注入 AI 助手运行时生效，并持续追踪命中实效。');
    head.appendChild(titleBox);
    const badges=make('div','aevo-badges');
    if(ov){
      add(badges,'span','aevo-pill '+(ov.runtimeActive?'live':'warn'),ov.runtimeActive?('运行时生效 · '+ov.activeVersionLabel):('基线待激活 · '+ov.activeVersionLabel));
      if(ov.counts&&ov.counts.pendingCandidate)add(badges,'span','aevo-pill warn','1 个候选待验收');
      if(ov.benchmark&&ov.benchmark.rehearsalOnly)add(badges,'span','aevo-pill','当前回放：演示沙箱');
    }
    head.appendChild(badges);
    panel.appendChild(head);

    if(aevoState.error){const e=add(panel,'div','aevo-error',aevoState.error);e.setAttribute('role','alert')}
    if(aevoState.loading&&!ov){add(panel,'div','aevo-notice','正在扫描真实助手任务与策略账本…').setAttribute('role','status');return}
    if(!ov){
      add(panel,'div','aevo-notice','进入此页后自动读取当前管理员账号的助手策略账本与真实痛点信号。');
      aevoBtn(panel,'重新读取','',()=>aevoLoad(true),false,false);
      return;
    }
    if(aevoState.readOnly)add(panel,'div','aevo-notice','当前为只读模式：可查看策略版本、痛点信号并试跑模拟，写操作已禁用。');

    const stats=aevoState.signalStats||{};const eff=ov.effectiveness||{};
    const kpis=make('div','aevo-kpis');
    const activeRate=eff.activeCompletionRate==null?'—':learningPercent(eff.activeCompletionRate);
    const baseRate=eff.baselineCompletionRate==null?'—':learningPercent(eff.baselineCompletionRate);
    [
      ['当前生效策略',ov.activeVersionLabel+(ov.runtimeActive?' · 已上线':' · 未注入'),'启用规则 '+ov.counts.enabledRules+' 条 · 累计继承 '+ov.counts.inheritedRounds+' 轮',ov.runtimeActive?'good':''],
      ['真实痛点信号',String((aevoState.signals||[]).length),'扫描 '+learningNumber(stats.totalTasks)+' 个助手任务（失败 '+learningNumber(stats.failedTasks)+' / 点踩 '+learningNumber(stats.notHelpfulTasks)+'）+ '+learningNumber(stats.toolFailureObservations)+' 次工具失败',(aevoState.signals||[]).length?'warn':''],
      ['线上命中实效',activeRate,'已指导 '+learningNumber(eff.activeVersionHits)+' 次对话 · 好评率 '+(eff.activeHelpfulRate==null?'—':learningPercent(eff.activeHelpfulRate))+'（基线完成率 '+baseRate+'）',eff.activeCompletionRate!=null&&eff.activeCompletionRate>=0.8?'good':''],
      ['回放与安全边界',ov.counts.replays+' 次回放','最多注入 '+ov.capabilities.maxMatchedRulesPerTurn+' 条/轮 · 上限 '+ov.capabilities.maxGuidanceCharsPerTurn+' 字符 · 绝不自动改权限',''],
    ].forEach(item=>{
      const card=make('div','aevo-kpi');add(card,'div','k-label',item[0]);add(card,'div','k-val '+(item[3]||''),item[1]);add(card,'div','k-sub',item[2]);kpis.appendChild(card);
    });
    panel.appendChild(kpis);

    // Primary action bar
    const bar=make('div','aevo-bar');
    const hasPending=Boolean(ov.candidateVersion);
    const hasRealSignals=(aevoState.signals||[]).length>0;
    aevoBtn(bar,'基于真实数据生成优化候选','primary',()=>aevoMutate('/propose',{expectedRevision:ov.revision,mode:'auto'}),hasPending||!hasRealSignals);
    aevoBtn(bar,'加载运维演练集生成候选（演示沙箱）','',()=>aevoMutate('/propose',{expectedRevision:ov.revision,mode:'rehearsal'}),hasPending);
    if(ov.activeVersionId!==ov.initialVersionId&&ov.counts.enabledRules>0){
      aevoBtn(bar,ov.runtimeActive?'暂停助手运行时注入':'启用助手运行时注入','',()=>aevoMutate('/runtime',{expectedRevision:ov.revision,enabled:!ov.runtimeActive}),false);
    }
    aevoBtn(bar,'重新扫描','',()=>aevoLoad(true),false,false);
    panel.appendChild(bar);

    // Candidate review & deterministic replay gate
    if(ov.candidateVersion){
      const cand=ov.candidateVersion;const repRec=ov.latestReplay;const rep=repRec&&repRec.report;
      const cBox=make('div','aevo-section');
      add(cBox,'h3','','待验收候选 · '+cand.label+'（继承自 '+ov.activeVersionLabel+'）');
      const diff=make('div','aevo-diff'+(rep&&!rep.gate.passed?' warn':''));
      add(diff,'strong','',cand.proposalSummary||'策略更新候选');
      if(cand.addedRule){
        const r=cand.addedRule;
        add(diff,'div','','类型：'+(aevoKindLabels[r.kind]||r.kind)+' · 触发条件：'+aevoTriggerText(r.trigger));
        add(diff,'div','','推荐操作：'+(r.recommendedOperations.length?r.recommendedOperations.map(aevoShortOp).join(' → '):'无特定前置操作'));
        add(diff,'div','','注入指引：'+r.guidance);
      }else if(cand.disabledRuleId){
        add(diff,'div','','停用规则：'+cand.disabledRuleId);
      }
      cBox.appendChild(diff);

      if(rep){
        const sliceLabels={frozen:'历史回归 (frozen)',adaptive:'新增弱点 (adaptive)',holdout:'独立留出 (holdout)'};
        aevoTable(cBox,['评测切片','当前 '+ov.activeVersionLabel,'候选 '+cand.label,'不继承对照','改善 / 回归','误触发噪声'],['frozen','adaptive','holdout'].map(s=>{
          const cur=rep.scenarios.active.slices[s];const nxt=rep.scenarios.candidate.slices[s];const ctrl=rep.scenarios.noRetention.slices[s];const d=rep.comparisons.activeToCandidate[s];
          return [sliceLabels[s]+'（'+cur.total+'）',learningPercent(cur.passRate),learningPercent(nxt.passRate),learningPercent(ctrl.passRate),d.improvedCaseIds.length+' / '+d.regressedCaseIds.length,String(nxt.noiseHits)];
        }));
        const gateEl=add(cBox,'div','rsi-gate '+(rep.gate.passed?'good':'bad'),rep.gate.passed?'门禁全部通过（零回归 + 目录已核验 + 提示词在预算内），可一键上线到平台助手。':'门禁未通过：'+rep.gate.reasons.map(code=>aevoGateLabels[code]||code).join('；'));
        gateEl.style.marginTop='10px';
      }
      const cAct=make('div','aevo-bar');
      aevoBtn(cAct,'接受并上线到 AI 助手','primary',()=>aevoMutate('/accept',{expectedRevision:ov.revision}),!rep||!rep.gate.passed);
      aevoBtn(cAct,'重新回放验证','',()=>aevoMutate('/replay',{expectedRevision:ov.revision}),false);
      aevoBtn(cAct,'拒绝候选','',()=>aevoMutate('/reject',{expectedRevision:ov.revision}),false);
      cBox.appendChild(cAct);
      panel.appendChild(cBox);
    }

    // Two-column core view: Active Rules + Distilled Real Signals
    const cols=make('div','aevo-grid-2');

    // Left: Active Playbook Rules & Live Performance
    const rulesBox=make('div','aevo-section');
    add(rulesBox,'h3','','当前生效策略规则（'+ov.counts.enabledRules+' / '+ov.counts.activeRules+' 条）');
    const perfMap={};(eff.perRule||[]).forEach(item=>{perfMap[item.ruleId]=item});
    aevoTable(rulesBox,['规则与类型','触发条件','推荐操作与指引','线上命中','操作'],(ov.activeRules||[]).map(rule=>{
      const p=perfMap[rule.id];
      const hitText=p?(p.hits+' 次 · 完成 '+p.completed+' · 赞 '+p.helpful+'/踩 '+p.notHelpful):'等待命中';
      const opWrap=make('div');
      if(rule.enabled){
        aevoBtn(opWrap,'停用','',()=>aevoMutate('/propose',{expectedRevision:ov.revision,mode:'custom',disableRuleId:rule.id}),hasPending);
      }else{
        add(opWrap,'span','hint','已停用');
      }
      return [
        rule.title+'（'+(aevoKindLabels[rule.kind]||rule.kind)+(rule.enabled?'':' · 已停用')+'）',
        aevoTriggerText(rule.trigger),
        (rule.recommendedOperations.length?'推荐：'+rule.recommendedOperations.map(aevoShortOp).join('、')+'；':'')+rule.guidance,
        hitText,
        {node:opWrap},
      ];
    }),'当前处于初始基线 v0（0 条已学规则）。使用真实痛点信号或运维演练集生成并接受候选后，规则会立即生效于 AI 助手。');

    // Custom rule author disclosure
    const customDetails=make('details');customDetails.style.marginTop='10px';customDetails.open=aevoState.customOpen;
    customDetails.addEventListener('toggle',()=>{aevoState.customOpen=customDetails.open});
    add(customDetails,'summary','','+ 手动编写规则（同样经过目录校验与回放门禁）');
    const cForm=make('form','aevo-form');
    const fTitle=make('input');fTitle.required=true;fTitle.maxLength=120;fTitle.placeholder='例如：排查告警前先查关联根因';fTitle.value=aevoState.customTitle;fTitle.addEventListener('input',()=>{aevoState.customTitle=fTitle.value});
    const fKind=make('select');Object.entries(aevoKindLabels).forEach(p=>add(fKind,'option','',p[1]).value=p[0]);fKind.value=aevoState.customKind;fKind.addEventListener('change',()=>{aevoState.customKind=fKind.value});
    const fIntent=make('select');Object.entries(aevoIntentLabels).forEach(p=>add(fIntent,'option','',p[1]).value=p[0]);fIntent.value=aevoState.customIntent;fIntent.addEventListener('change',()=>{aevoState.customIntent=fIntent.value});
    const fView=make('input');fView.placeholder='可选视图，如 alerts/center、signals/panels';fView.value=aevoState.customView;fView.addEventListener('input',()=>{aevoState.customView=fView.value});
    const fOp=make('input');fOp.placeholder='可选触发操作，如 PUT /api/ops/observability/boards/:boardId';fOp.value=aevoState.customOp;fOp.addEventListener('input',()=>{aevoState.customOp=fOp.value});
    const fErr=make('input');fErr.placeholder='可选错误码，如 stale_revision、action_evidence_required';fErr.value=aevoState.customErr;fErr.addEventListener('input',()=>{aevoState.customErr=fErr.value});
    const fRec=make('input');fRec.placeholder='推荐操作 ID（逗号分隔），如 GET /api/ops/observability/boards';fRec.value=aevoState.customRec;fRec.addEventListener('input',()=>{aevoState.customRec=fRec.value});
    const fGuide=make('textarea');fGuide.required=true;fGuide.maxLength=360;fGuide.placeholder='具体、可执行的排查步骤或避坑指引（8–360 字）';fGuide.value=aevoState.customGuidance;fGuide.addEventListener('input',()=>{aevoState.customGuidance=fGuide.value});
    [['规则标题',fTitle,false],['规则类型',fKind,false],['触发意图',fIntent,false],['触发视图（可选）',fView,false],['触发操作 ID（可选）',fOp,false],['触发错误码（可选）',fErr,false],['推荐前置操作 ID（逗号分隔）',fRec,true],['注入助手的操作指引',fGuide,true]].forEach(pair=>{
      const wrap=make('div',pair[2]?'full':'');add(wrap,'label','',pair[0]);wrap.appendChild(pair[1]);cForm.appendChild(wrap);
    });
    const subWrap=make('div','full');
    const subBtn=add(subWrap,'button','btn primary','提交为待验证候选');subBtn.type='submit';subBtn.disabled=hasPending||aevoState.busy||aevoState.readOnly;
    cForm.appendChild(subWrap);
    cForm.addEventListener('submit',ev=>{
      ev.preventDefault();
      const recOps=fRec.value.split(',').map(s=>s.trim()).filter(Boolean);
      const trigger={};
      if(fView.value.trim())trigger.views=[fView.value.trim().toLowerCase()];
      if(fIntent.value)trigger.intentTags=[fIntent.value];
      if(fOp.value.trim())trigger.operationIds=[fOp.value.trim()];
      if(fErr.value.trim())trigger.errorCodes=[fErr.value.trim()];
      const slug='operator.'+Date.now().toString(36);
      aevoMutate('/propose',{expectedRevision:ov.revision,mode:'custom',customRule:{id:slug,title:fTitle.value.trim(),kind:fKind.value,trigger,recommendedOperations:recOps,avoidOperations:[],guidance:fGuide.value.trim(),priority:75,enabled:true,source:'operator',sourceCaseIds:[]}});
    });
    customDetails.appendChild(cForm);rulesBox.appendChild(customDetails);
    cols.appendChild(rulesBox);

    // Right: Real Distilled Signals
    const sigBox=make('div','aevo-section');
    add(sigBox,'h3','','真实助手痛点与工具失败信号（'+(aevoState.signals||[]).length+' 类）');
    aevoTable(sigBox,['痛点模式','频次','触发特征','建议沉淀策略'],(aevoState.signals||[]).slice(0,10).map(sig=>[
      sig.title,
      sig.count+' 次',
      (sig.failedOperationId?aevoShortOp(sig.failedOperationId):'助手回复异常')+(sig.httpStatus?' · HTTP '+sig.httpStatus:'')+(sig.errorCode?' · '+sig.errorCode:'')+(sig.assistantErrorCode?' · '+sig.assistantErrorCode:''),
      sig.suggestedRule?sig.suggestedRule.guidance:'—',
    ]),'当前账号还没有捕获到助手失败、点踩或工具报错。随着你正常使用右侧 AI 助手并点击「有用 / 没帮助」，真实痛点会自动聚合到这里。');
    cols.appendChild(sigBox);
    panel.appendChild(cols);

    // Live Dry-Run Simulator
    const simBox=make('div','aevo-section');
    add(simBox,'h3','','实时策略试跑（验证当前策略会被如何注入 AI 助手）');
    const sForm=make('form','aevo-form');
    const sMsg=make('input');sMsg.placeholder='输入一句真实运维提问，例如：帮我把错误率看板改名为排障看板';sMsg.value=aevoState.simMsg;sMsg.addEventListener('input',()=>{aevoState.simMsg=sMsg.value});
    const sView=make('select');[['overview','总览 overview'],['signals/panels','自定义看板 signals/panels'],['alerts/center','告警中心 alerts/center'],['service-levels','服务等级 service-levels'],['traces','链路追踪 traces'],['devices','设备管理 devices'],['gateway','模型网关 gateway']].forEach(p=>add(sView,'option','',p[1]).value=p[0]);sView.value=aevoState.simView;sView.addEventListener('change',()=>{aevoState.simView=sView.value});
    const sOp=make('input');sOp.placeholder='可选模拟失败操作，如 PUT /api/ops/observability/boards/:boardId';sOp.value=aevoState.simOp;sOp.addEventListener('input',()=>{aevoState.simOp=sOp.value});
    const sErr=make('input');sErr.placeholder='可选模拟错误码/状态，如 stale_revision 或 409';sErr.value=aevoState.simCode;sErr.addEventListener('input',()=>{aevoState.simCode=sErr.value});
    [['模拟用户提问',sMsg,false],['所在页面视图',sView,false],['模拟工具调用失败（可选）',sOp,false],['模拟错误码或 HTTP 状态（可选）',sErr,false]].forEach(pair=>{
      const wrap=make('div');add(wrap,'label','',pair[0]);wrap.appendChild(pair[1]);sForm.appendChild(wrap);
    });
    const sBtnWrap=make('div','full');
    const sBtn=add(sBtnWrap,'button','btn','试跑匹配');sBtn.type='submit';sBtn.disabled=aevoState.simBusy;
    sForm.appendChild(sBtnWrap);
    sForm.addEventListener('submit',async ev=>{
      ev.preventDefault();
      if(aevoState.simBusy)return;
      const epoch=aevoState.epoch;const id=aevoIdentity();aevoState.simBusy=true;aevoRender();
      try{
        const body={};
        if(sMsg.value.trim())body.message=sMsg.value.trim();
        if(sView.value)body.view=sView.value;
        if(sOp.value.trim())body.failedOperationId=sOp.value.trim();
        const codeVal=sErr.value.trim();
        if(codeVal){
          const num=Number(codeVal);
          if(Number.isInteger(num)&&num>=100&&num<=599)body.httpStatus=num;
          else if(codeVal.indexOf('platform_assistant_')===0)body.assistantErrorCode=codeVal;
          else body.errorCode=codeVal;
        }
        const data=await request(aevoApi+'/simulate',{method:'POST',body:JSON.stringify(body)});
        if(epoch===aevoState.epoch&&id===aevoIdentity())aevoState.simResult=data.simulation;
      }catch(error){
        if(epoch===aevoState.epoch&&id===aevoIdentity())aevoState.error='试跑失败：'+aevoFriendlyError(error.message);
      }finally{
        if(epoch===aevoState.epoch&&id===aevoIdentity()){aevoState.simBusy=false;aevoRender()}
      }
    });
    simBox.appendChild(sForm);
    if(aevoState.simResult){
      const sr=aevoState.simResult;const out=make('div','aevo-sim-out');
      add(out,'strong','','试跑版本 '+sr.versionLabel+(sr.runtimeActive?'（已生效于助手）':'（当前未注入运行时）')+' · 识别意图：'+(sr.intentTags||[]).map(t=>aevoIntentLabels[t]||t).join('、'));
      if(!sr.injectedFragments||!sr.injectedFragments.length){
        add(out,'div','hint','未命中任何规则（保持零干扰，不会向助手注入多余提示）。');
      }else{
        sr.injectedFragments.forEach(f=>{
          const item=make('div','aevo-diff');
          add(item,'strong','',f.title+'（'+(aevoKindLabels[f.kind]||f.kind)+'）');
          if(f.recommendedOperations&&f.recommendedOperations.length)add(item,'div','','推荐调用：'+f.recommendedOperations.map(aevoShortOp).join(' → '));
          add(item,'div','',f.guidance);
          out.appendChild(item);
        });
      }
      simBox.appendChild(out);
    }
    panel.appendChild(simBox);

    // Version lineage & one-click rollback
    const lin=make('details');lin.style.marginTop='12px';lin.open=aevoState.lineageOpen;
    lin.addEventListener('toggle',()=>{aevoState.lineageOpen=lin.open});
    add(lin,'summary','','版本谱系、决策审计与一键回退（共 '+(ov.versions||[]).length+' 个版本）');
    if(ov.rollbackTargets&&ov.rollbackTargets.length){
      const rbBar=make('div','aevo-bar');
      const rbSel=make('select');rbSel.style.maxWidth='260px';rbSel.setAttribute('aria-label','选择回退目标版本');
      ov.rollbackTargets.forEach(t=>add(rbSel,'option','',t.label+'（'+t.ruleCount+' 条规则）').value=t.id);
      rbBar.appendChild(rbSel);
      aevoBtn(rbBar,'回退到此版本','',()=>aevoMutate('/rollback',{expectedRevision:ov.revision,versionId:rbSel.value}),hasPending);
      lin.appendChild(rbBar);
    }
    aevoTable(lin,['版本','状态','规则数','变更说明','时间'],(ov.versions||[]).slice().reverse().map(v=>[
      v.label+(v.id===ov.activeVersionId?'（当前）':''),
      ({initial:'基线',pending:'待验收',accepted:'已接受',rejected:'已拒绝'})[v.status]||v.status,
      String(v.enabledRuleCount)+' / '+String(v.ruleCount),
      v.proposalSummary||v.addedRuleTitle||'初始基线版本',
      when(v.createdAt),
    ]));
    panel.appendChild(lin);
    const legacy=root.querySelector&&root.querySelector('[data-legacy-evolution-worker]');
    if(legacy&&legacy.parentNode===root)root.appendChild(legacy);
    aevoSyncBadge();
  }

  async function aevoLoad(force){
    if(aevoState.identity!==aevoIdentity())aevoReset();
    if(aevoState.loading||aevoState.busy)return;
    if(!force&&aevoState.loadedAt&&Date.now()-aevoState.loadedAt<15000){aevoRender();return}
    const epoch=++aevoState.epoch;const id=aevoState.identity;aevoState.loading=true;aevoState.error='';aevoRender();
    try{
      const data=await request(aevoApi+'/overview');
      if(epoch!==aevoState.epoch||id!==aevoIdentity())return;
      aevoState.overview=data.overview;aevoState.signals=data.signals||[];aevoState.signalStats=data.signalStats||null;
      aevoState.availableOps=data.availableOperations||[];aevoState.readOnly=Boolean(data.readOnly);aevoState.loadedAt=Date.now();
    }catch(error){
      if(epoch===aevoState.epoch&&id===aevoIdentity()){aevoState.overview=null;aevoState.error='助手自进化状态读取失败：'+aevoFriendlyError(error.message)}
    }finally{
      if(epoch===aevoState.epoch&&id===aevoIdentity()){aevoState.loading=false;aevoRender()}
    }
  }

  async function aevoMutate(suffix,body){
    if(aevoState.busy||aevoState.loading||aevoState.readOnly)return;
    const epoch=aevoState.epoch;const id=aevoIdentity();aevoState.busy=true;aevoState.error='';aevoRender();
    try{
      const data=await request(aevoApi+suffix,{method:'POST',body:JSON.stringify(body)});
      if(epoch!==aevoState.epoch||id!==aevoIdentity())return;
      if(data.overview)aevoState.overview=data.overview;
      if(data.signals)aevoState.signals=data.signals;
      if(data.signalStats)aevoState.signalStats=data.signalStats;
      if(suffix==='/propose'&&body&&body.mode==='custom'){aevoState.customTitle='';aevoState.customRec='';aevoState.customGuidance='';aevoState.customOpen=false}
      aevoState.loadedAt=Date.now();
    }catch(error){
      if(epoch===aevoState.epoch&&id===aevoIdentity()){
        aevoState.error=aevoFriendlyError(error.message);
        if(error.status===409)aevoState.loadedAt=0;
      }
    }finally{
      if(epoch===aevoState.epoch&&id===aevoIdentity()){
        aevoState.busy=false;
        if(aevoState.loadedAt===0)await aevoLoad(true);
        else aevoRender();
      }
    }
  }

  // Wire header primary button (#runEvolution) on the evolution view to run real
  // assistant evolution candidate generation instead of jumping to a 410 notice.
  (function bindPrimaryEvolutionTrigger(){
    const btn=$('runEvolution');
    if(!btn||typeof btn.cloneNode!=='function'||!btn.parentNode||typeof btn.parentNode.replaceChild!=='function')return;
    const copy=btn.cloneNode(true);
    btn.parentNode.replaceChild(copy,btn);
    copy.addEventListener('click',()=>{
      if(!aevoState.overview){void aevoLoad(true);return}
      const ov=aevoState.overview;
      if(ov.candidateVersion){toast('已有待验收候选 '+ov.candidateVersion.label+'，请在下方查看回放报告后决定是否上线。',true);return}
      const hasReal=(aevoState.signals||[]).length>0;
      void aevoMutate('/propose',{expectedRevision:ov.revision,mode:hasReal?'auto':'rehearsal'});
    });
  })();

  const aevoPrevRenderLearning=renderLearningModules;renderLearningModules=function(){aevoPrevRenderLearning();aevoRender()};
  const aevoPrevSetView=setView;setView=function(requested,updateHash=true){const result=aevoPrevSetView(requested,updateHash);if(state.view==='evolution'){aevoRender();void aevoLoad(false)}return result};
  const aevoPrevLoadAll=loadAll;loadAll=async function(manual=false){const result=await aevoPrevLoadAll(manual);if(state.view==='evolution')await aevoLoad(Boolean(manual));return result};
  const aevoPrevApplyAuth=applyAuthMode;applyAuthMode=function(me){const result=aevoPrevApplyAuth(me);if(aevoState.identity!==aevoIdentity()){aevoReset();aevoRender()}return result};
`;
