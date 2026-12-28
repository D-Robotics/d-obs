/**
 * 工作台主题切换、状态投影、错误文案映射、表单组件与规则展示格式化脚本模块。
 * 由 observability-page-script-a.ts 统一装配。
 */
export const OPS_OBSERVABILITY_UI_HELPERS_SCRIPT = `
      function metricMeaning(name){
        const names=new Map([
          ['dobs.gateway.first_content_p95_ms','网关首段内容等待时间'],
          ['dobs.gateway.buffered_response_p95_ms','网关完整响应耗时'],
          ['rdk.sso.duration_ms','登录服务耗时'],['rdk.sso.upstream.duration_ms','上游登录服务耗时'],
          ['rdk.sso.requests','登录请求数'],['rdk.sso.upstream.requests','上游登录请求数'],
          ['dobs.nginx.active','网站当前连接数']
        ]);
        const counts=new Map([['requests','请求'],['failed','失败'],['timeout','超时'],['empty','空回复'],
          ['broken_stream','回复中断'],['fallback','切换模型'],['fallback_recovered','切换后恢复'],['trace_context','带链路信息的请求']]);
        const prefix='dobs.gateway.window_10m.';
        const count=name.startsWith(prefix)&&counts.get(name.slice(prefix.length));
        return count?'网关每 10 分钟的'+count+'数':names.get(name)||name;
      }
      function metricComparison(name,value,baseline){
        const time=name.endsWith('_ms');
        const format=n=>time?(Math.abs(n)>=1000?Number((n/1000).toPrecision(4))+' 秒':n+' 毫秒'):String(n);
        const change=value===baseline?'':value>baseline?'升高':'降低';
        return metricMeaning(name)+(name.endsWith('_p95_ms')?'（较慢请求）':'')+change+
          ' · 最近 '+format(value)+'，平时 '+format(baseline);
      }
      function metricAlertReading(key,text){
        if(key!=='metric-anomaly'||typeof text!=='string')return null;
        const hit=text.match(/z=[0-9.]+：([a-zA-Z_][a-zA-Z_0-9.:-]*) 最新(?:桶均值)? (-?[0-9.]+) vs 基线 (-?[0-9.]+)±/);
        if(hit&&[hit[2],hit[3]].every(v=>Number.isFinite(Number(v)))){
          const count=text.match(/窗口内 ([0-9]+) 条序列/);
          const lead=count&&Number(count[1])>1?count[1]+' 组波动中，最明显的是':'';
          return lead+metricComparison(hit[1],Number(hit[2]),Number(hit[3]));
        }
        if(text==='当前检查已恢复，worker 对账关闭历史事故')return '指标检查已恢复，系统已自动关闭这条告警';
        if(text==='指标样本或网关请求量不完整，暂无法确认恢复')return '可用数据不足，暂时无法确认是否已恢复';
        const sparse=text.match(/^([a-zA-Z_0-9.:-]+) 同路由同响应方式仅 ([0-9]+) 个样本，低于 ([0-9]+)，保留趋势$/);
        if(sparse&&Number(sparse[2])<Number(sparse[3])){
          return metricMeaning(sparse[1])+' · 样本不足，暂时只看趋势（'+sparse[2]+' 个，至少需要 '+sparse[3]+' 个）';
        }
        const low=text.match(/^(?:近 [0-9]+ 分钟内)?最高偏离 z=[0-9.]+（([a-zA-Z_0-9.:-]+)），未达告警阈值/);
        if(low)return metricMeaning(low[1])+'有波动，未达到预警条件';
        const watch=text.match(/^仅作观察或由网关质量规则评估：([a-zA-Z_0-9.:-]+)（z=/);
        if(watch)return metricMeaning(watch[1])+'有波动，这条规则不单独告警';
        const clear=text.match(/^近 ([0-9]+) 分钟内无指标统计异常/);
        return clear?'近 '+clear[1]+' 分钟，已检查的指标没有明显波动':null;
      }
      function explainMetric(parent,p95){
        add(parent,'p','','“平时”是所选时段较早数据的中间值（基线）。“最近”是最新时段的读数。偏离分数（z）越高，变化越反常，不能用它判断故障有多严重。');
        if(p95)add(parent,'p','','P95 把请求按耗时从短到长排列，取 95% 位置的耗时。这里比较的是各时段记录的 P95，不是所有请求的平均耗时。');
        add(parent,'p','','先看同一时间的请求量和失败数，再查对应日志，确认用户是否受到影响。');
      }
      function appendMetricExplanation(parent,item,text){
        const label=metricAlertReading(item.key,text);
        if(!label)return false;
        const details=add(parent,'details','incident-raw');
        add(details,'summary','',label);
        if(text.includes('保留趋势')){
          add(details,'p','','只比较经过同一路径、采用同一种回复方式的请求。请求太少时，一次慢响应就可能拉高读数。等请求增多后再复查，也可以先看同一时间有没有请求失败。');
        }else if(text.includes('对账关闭')){
          add(details,'p','','以下是关闭时的记录。要了解现在的情况，请查看最新一次检查。');
        }else if(text.includes('暂无法确认恢复')){
          add(details,'p','','先核对指标上报时间和网关请求记录，再刷新检查结果。');
        }else explainMetric(details,text.includes('_p95_ms'));
        add(details,'p','',text);
        return true;
      }
      function loadErrorHint(label) {
        const text = String(label || '');
        if (text.includes('中心库未启用')) return '当前环境尚未配置中心库；完成数据库配置后即可使用租户与组员数据。';
        if (text.includes('权限')) return '请确认当前账号的运营权限后重试。';
        return '请检查网络或运营权限后重试。';
      }

      function toast(message, ok = true) {
        OpsUI.toast(message, ok);
      }

      function obsApplyTheme(dark) {
        if (!document.documentElement || !document.body) return;
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        document.body.classList.toggle('theme-dark', dark);
        const btn = $('themeToggle');
        if (btn) btn.textContent = dark ? '☀' : '◐';
        try { localStorage.setItem('ops-theme', dark ? 'dark' : 'light'); } catch {}
      }

      function obsInitTheme() {
        if (!document.documentElement || !document.body) return;
        const dark = document.documentElement.dataset.theme === 'dark';
        obsApplyTheme(dark);
        const btn = $('themeToggle');
        if (btn) {
          btn.addEventListener('click', () => obsApplyTheme(!(document.documentElement.dataset.theme === 'dark')));
        }
      }
      obsInitTheme();

      function setFeedback(id, message, ok = true) {
        const node = $(id);
        if (!node) return;
        node.textContent = message;
        node.className = 'feedback ' + (ok ? 'ok' : 'bad');
      }

      function projectTelemetryState(kind, label) {
        const next = ['live', 'stale', 'error', 'unauthorized'].includes(kind) ? kind : 'unknown';
        const header = $('headerTelemetryStatus');
        if (header) {
          header.className = 'header-live ' + next;
          header.textContent = label || ({
            live: 'Telemetry 已接入',
            stale: 'Telemetry 可能过期',
            error: 'Telemetry 加载失败',
            unauthorized: 'Telemetry 未授权',
            unknown: 'Telemetry 未确认',
          })[next];
        }
        const scope = $('scopeStatus');
        if (scope) {
          scope.className = 'scope-status ' + next;
          scope.textContent = next === 'live' ? '数据持续接入'
            : next === 'stale' ? '数据可能过期'
              : next === 'unauthorized' ? '当前账号无权限'
                : next === 'error' ? '数据加载失败'
                  : '等待真实数据';
        }
      }

      function syncDomainSwitcher(domain) {
        const edge = domain === 'edge';
        document.querySelectorAll('[data-domain-tab]').forEach(button => {
          const active = button.dataset.domainTab === domain;
          button.setAttribute('aria-selected', String(active));
          button.classList.toggle('active', active);
        });
        const context = $('domainContext');
        if (context) {
          context.textContent=edge?'端侧':'云侧';
          context.title = edge ? '机器人与 RDK 设备数据' : '服务与应用数据';
        }
        document.body.dataset.domain = domain;
      }

      function setDomain(requested, navigate = true) {
        const domain = requested === 'edge' ? 'edge' : 'cloud';
        state.domain = domain;
        syncDomainSwitcher(domain);
        if (navigate) setView(domain === 'edge' ? 'devices' : 'overview');
      }

      let obsLastOkAt = 0;
      function applyOverviewSnapshot(overview) {
        obsLastOkAt = Date.now();
        state.overview = overview || null;
        const alerting = state.overview && state.overview.alerting;
        if (!alerting || !alerting.lastCheckedAt) projectTelemetryState('unknown');
        else if (alerting.status === 'stale') projectTelemetryState('stale');
        else projectTelemetryState('live');
        if (state.overview && typeof renderOverview === 'function') renderOverview();
        if (typeof updateGlobalContext === 'function') updateGlobalContext(state.overview);
        if (typeof setNavGroupAlerts === 'function') setNavGroupAlerts(state.overview);
      }

      function syncScopeVisibility(name) {
        const scope = $('overviewScopeBar');
        if (scope) scope.classList.toggle('hidden', !overviewScopedViews.includes(name));
      }

      const FRIENDLY_ERROR_LABELS = {
        overview_unavailable: '总览数据暂不可用，请点击刷新重试',
        feishuWebhookUrl_not_configured: '请先填写飞书 Webhook URL',
        dingtalkWebhookUrl_not_configured: '请先填写钉钉 Webhook URL',
        wecomWebhookUrl_not_configured: '请先填写企业微信 Webhook URL',
        slackWebhookUrl_not_configured: '请先填写 Slack Webhook URL',
        telegramWebhookUrl_not_configured: '请先填写 Telegram Webhook URL',
        webhookUrl_not_configured: '请先填写通用 Webhook URL',
        feishu_contact_point_not_configured: '请先填写飞书 Webhook URL',
        webhook_contact_point_not_configured: '请先填写通用 Webhook URL',
        notification_delivery_disabled: '请先启用真实通知并关闭影子模式',
        not_authorized: '当前账号没有运营配置权限',
        remediation_cooldown: '该剧本近期已执行，处于冷却期，请稍后重试',
        remediation_already_running: '已有自愈正在执行，请等待其完成',
        remediation_store_unavailable: '审计数据库不可用，暂无法执行自愈',
        remediation_start_failed: '自愈执行单元启动失败',
        unknown_remediation_playbook: '未知的自愈剧本',
        action_store_unavailable: '行动审计数据库暂不可用，请稍后重试',
        action_evidence_proof_invalid: '证据包已过期或已变化，请重新研判',
        action_evidence_proof_required: '请从事故副驾生成带证据的行动',
        action_approval_expired: '审批已过期，请重新审批',
        action_state_conflict: '行动状态已被其他人更新，请刷新后继续',
        action_execution_failed: '白名单剧本执行失败，请查看后置验证',
        action_verification_failed: '后置验证未通过，请查看失败证据并加入回归集',
        action_completion_requires_approval: '该行动尚未完成审批',
        tenant_list_unavailable: '租户数据服务暂不可用，请稍后重试',
        tenant_create_failed: '创建租户失败，请核对参数后重试',
        tenant_already_exists: '该租户 ID 已存在',
        tenant_id_invalid: '租户 ID 不符合规范：需小写字母开头，2–40 字符',
        tenant_token_rotate_failed: 'token 轮换失败，请稍后重试',
        tenant_status_failed: '租户状态更新失败，请稍后重试',
        tenant_not_found: '租户不存在或已被删除',
        tenant_scope_only: '该模块属于平台运营视图，租户凭证不可访问',
        tenant_members_unavailable: '组员数据服务暂不可用，请稍后重试',
        tenant_member_add_failed: '添加组员失败，请稍后重试',
        tenant_member_role_failed: '修改组员角色失败，请稍后重试',
        tenant_member_remove_failed: '移除组员失败，请稍后重试',
        member_not_found: '该账号不是本租户组员',
        member_already_exists: '该账号已是本租户组员',
        invalid_sso_user_id: '账号 ID 格式不正确（4–128 位字母数字）',
        invalid_member_role: '角色只支持 owner 或 member',
        last_owner_role_required: '本租户只剩这一个 owner，不能降级',
        last_owner_required: '本租户只剩这一个 owner，不能移除',
        not_a_member: '你不是该租户的组员',
        sso_relay_disabled: '账号登录未启用（未配置主站中继），请联系管理员',
        login_rate_limited: '登录尝试过于频繁，请 15 分钟后再试',
        sso_login_failed: '登录服务暂不可用，请稍后重试',
        missing_user_name_or_password: '请输入账号和密码',
        sso_relay_unavailable: '账号登录中继暂不可用，请稍后重试或联系管理员',
        tenant_disabled: '该租户已被停用，请联系平台管理员',
        central_store_disabled: '中心库未启用，租户与组员功能暂不可用',
        invalid_tenant_token: '租户 token 无效或已轮换，请重新获取',
        invalid_tenant_status: '租户状态只支持 active 或 disabled',
        observability_query_failed: '可观测数据查询失败，请稍后重试',
        postgres_table_detail_query_failed: '数据表详情查询失败，请稍后重试',
        telemetry_governance_unavailable: '遥测治理服务暂不可用，请稍后重试',
        model_replacement_preflight_failed: '新目标预探测未通过，未写入网关配置',
        rollback_confirmation_required: '回滚需要 confirm:ROLLBACK 确认',
        rollback_snapshot_incomplete: '替换前快照不完整，无法自动回滚',
        rollback_api_key_required: '快照不保存 Key，请重新输入原目标 API Key',
        rollback_preflight_failed: '原目标预探测未通过，未写入网关配置',
        model_cleanup_failed: '模型清理失败，请确认网关支持删除接口后重试',
        model_target_in_use: '该目标仍被路由引用，请先调整路由再清理',
        cleanup_confirmation_required: '清理需要确认',
        invalid_cleanup_target: '清理目标无效',
        model_target_not_found: '模型目标已不存在，请刷新列表',
        model_rollback_failed: '回滚失败，请稍后重试',
        action_origin_invalid: '提案来源无效',
        action_repropose_outcome_required: '只有执行失败或验证未通过的行动可以重新提案',
        action_repropose_failed: '重新提案失败，请稍后重试',
        action_evidence_not_found: '原行动引用的证据已不存在或不可访问，无法重新提案',
      };

      function friendlyError(message) {
        return FRIENDLY_ERROR_LABELS[message] || '操作失败，请稍后重试';
      }

      function readOverviewPayload(data) {
        const overview = data && data.overview;
        if (!overview || typeof overview !== 'object' || !overview.alerting || typeof overview.alerting !== 'object') {
          throw new Error('overview_unavailable');
        }
        return overview;
      }

      function section(title, hint) {
        const node = make('section', 'panel section');
        const head = make('div', 'section-head');
        const box = make('div');
        add(box, 'h2', '', title);
        if (hint) add(box, 'div', 'hint', hint);
        head.appendChild(box);
        node.appendChild(head);
        return node;
      }

      function field(parent, id, labelText, value, type = 'text', full = false) {
        const box = make('div', 'field' + (full ? ' full' : ''));
        const label = add(box, 'label', '', labelText);
        label.htmlFor = id;
        const input = make(type === 'textarea' ? 'textarea' : 'input');
        input.id = id;
        if (type !== 'textarea') input.type = type;
        if (type === 'password') {
          input.autocomplete = 'new-password';
          input.name = 'ops-secret-' + id;
          input.dataset.lpignore = 'true';
          input.dataset['1pIgnore'] = 'true';
        }
        input.value = value == null ? '' : String(value);
        box.appendChild(input);
        parent.appendChild(box);
        return input;
      }

      function selectField(parent, id, labelText, value, options, full = false) {
        const box = make('div', 'field' + (full ? ' full' : ''));
        const label = add(box, 'label', '', labelText);
        label.htmlFor = id;
        const select = make('select');
        select.id = id;
        options.forEach(optionData => {
          const option = make('option', '', optionData[1]);
          option.value = optionData[0];
          option.selected = optionData[0] === value;
          select.appendChild(option);
        });
        box.appendChild(select);
        parent.appendChild(box);
        return select;
      }

      function switchField(parent, id, labelText, checked) {
        const label = make('label', 'switch');
        const input = make('input');
        input.type = 'checkbox';
        input.id = id;
        input.checked = Boolean(checked);
        label.appendChild(input);
        label.appendChild(document.createTextNode(labelText));
        parent.appendChild(label);
        return input;
      }

      function renderLoadPanel(root, label, error) {
        if (!root) return;
        OpsUI.state(
          root,
          error
            ? { kind: 'error', title: label, hint: loadErrorHint(label), retry: function () { loadAll(true); } }
            : { kind: 'loading', title: '正在加载' + label + '…', hint: '已发起真实数据请求，请稍候。' },
        );
      }

      function renderInitialLoading() {
        if (state.config) return;
        renderLoadPanel($('metricsContent'), '指标与数据源', false);
        renderLoadPanel($('rulesList'), '告警策略', false);
        renderLoadPanel($('templateSummary'), '通知模板', false);
        renderLoadPanel($('settingsContentGeneral'), '评估器设置', false);
        renderLoadPanel($('settingsContentProbing'), '真实业务拨测', false);
        renderLoadPanel($('settingsContentLogs'), '日志错误签名', false);
        renderLoadPanel($('settingsContentHeal'), '自愈策略', false);
      }

      function renderInitialError(message) {
        if (state.config) return;
        const label = '加载失败：' + friendlyError(message);
        renderLoadPanel($('metricsContent'), label, true);
        renderLoadPanel($('rulesList'), label, true);
        renderLoadPanel($('templateSummary'), label, true);
        renderLoadPanel($('settingsContentGeneral'), label, true);
        renderLoadPanel($('settingsContentProbing'), label, true);
        renderLoadPanel($('settingsContentLogs'), label, true);
        renderLoadPanel($('settingsContentHeal'), label, true);
      }

      function overviewNumber(value) {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : 0;
      }
      function overviewChecks(o) { return Array.isArray(o && o.checks) ? o.checks : []; }
      function overviewIncidents(o) { return Array.isArray(o && o.incidents) ? o.incidents : []; }
      function checkStatus(key) { return overviewChecks(state.overview).find(check => check.key === key); }

      function conditionText(def, rule) {
        if (def.key === 'metric-anomaly') return '偏离分数（z）达到 ' + rule.threshold;
        if (['north-star-ai-human-consistency', 'north-star-retention-d1', 'north-star-first-success-rate'].includes(def.key)) {
          return def.title.replace(/回落$/, '') + '低于 ' + rule.threshold + '%，且样本 ≥ ' + rule.minSamples;
        }
        if (def.key === 'north-star-skill-hit-rate') return '7 天命中率低于 ' + rule.threshold + '%，且样本 ≥ ' + rule.minSamples;
        if (def.key === 'ai-run-degraded-rate') {
          return '样本 ≥ ' + rule.minSamples + '，失败/部分完成率 ≥ ' + rule.ratePercent + '%，且异常数 ≥ ' + rule.threshold;
        }
        if (def.key === 'llm-token-budget' || def.key === 'llm-token-burst') {
          return rule.windowMinutes + ' 分钟内 token 总量 ≥ ' + Number(rule.threshold).toLocaleString();
        }
        if (def.key === 'otlp-trace-freshness') {
          return '最近一次 span 落库距今 ≥ ' + Number(rule.threshold).toLocaleString() +
            ' 分钟（严重 ≥ ' + Number(rule.criticalThreshold).toLocaleString() + ' 分钟）';
        }
        if (def.key === 'api-5xx-spike') {
          return rule.windowMinutes + ' 分钟内计数 ≥ ' + rule.threshold + '，客户端错误需独立样本 ≥ ' + rule.minSamples;
        }
        if (def.key === 'disk-space') return '磁盘使用率 ≥ ' + rule.threshold + '%（node_exporter）';
        if (def.key === 'edge-device-offline') return '离线 ≥ ' + rule.threshold + ' 分钟（边缘设备心跳中断）';
        if (def.key === 'node-memory-pressure') return '内存使用率 ≥ ' + rule.threshold + '%（node_exporter）';
        if (def.key === 'node-cpu-load') return '每核负载 ≥ ' + rule.threshold + '%（100% = 满载一核）';
        if (def.key === 'host-tcp-syn-flood') return '5 分钟 TCP 队列溢出/丢包 ≥ ' + rule.threshold + ' 次';
        if (def.key === 'host-network-egress-spike') return '物理网卡 5 分钟出站速率 ≥ ' + rule.threshold + ' MB/s';
        if (def.key === 'nginx-cc-or-rate-limit') {
          return rule.windowMinutes + ' 分钟单外部 IP 非静态请求（不含服务端 5xx 响应）≥ ' + rule.threshold + ' 次（或 429 ≥ 20 次）';
        }
        if (def.key === 'access-5xx-rate') {
          return rule.windowMinutes + ' 分钟内单一「方法·类别·状态码」签名的入库访问日志 5xx ≥ ' + rule.threshold + ' 次';
        }
        if (def.key === 'host-ssh-unexpected-login') {
          return rule.windowMinutes + ' 分钟内出现 ≥ ' + rule.threshold + ' 次非白名单 SSH 登录';
        }
        if (def.key === 'slo-error-budget-burn') return '1h / 6h 错误预算燃烧率 ≥ ' + rule.threshold + 'x';
        if (def.key === 'external-tls') return '证书剩余天数 < ' + rule.threshold + ' 天';
        if (def.category === 'probe') return '不可用，或耗时 ≥ ' + rule.threshold + ' ms';
        return rule.windowMinutes + ' 分钟窗口内计数 ≥ ' + rule.threshold;
      }

      function criticalText(def, rule) {
        if ([
          'north-star-skill-hit-rate', 'north-star-ai-human-consistency',
          'north-star-retention-d1', 'north-star-first-success-rate',
        ].includes(def.key)) {
          return '低于 ' + rule.criticalThreshold + '%（样本 ≥ ' + rule.minSamples + '）';
        }
        if (def.key === 'metric-anomaly') return '偏离分数（z）达到 ' + rule.criticalThreshold;
        if (def.key === 'external-tls') return '证书校验失败立即视为严重';
        if (def.key === 'disk-space') return '严重：≥ ' + rule.criticalThreshold + '%';
        if (def.key === 'edge-device-offline') return '严重：≥ ' + rule.criticalThreshold + ' 分钟';
        if (def.key === 'host-network-egress-spike') return '严重：≥ ' + rule.criticalThreshold + ' MB/s';
        if (def.key === 'host-tcp-syn-flood') return '严重：≥ ' + rule.criticalThreshold + ' 次';
        if (def.key === 'llm-token-burst') return '严重阈值：' + Number(rule.criticalThreshold).toLocaleString() + ' tokens';
        if (def.key === 'nginx-cc-or-rate-limit') {
          return '严重：单 IP ≥ ' + rule.criticalThreshold + ' 次（或 429 ≥ 80 次，或单 IP 服务端 5xx ≥ ' + rule.criticalThreshold + ' 次）';
        }
        if (def.key === 'host-ssh-unexpected-login') return '任意非白名单 SSH 成功登录立即视为严重';
        if (def.key === 'slo-error-budget-burn') return '严重燃烧：≥ ' + rule.criticalThreshold + 'x';
        if (def.category === 'probe') return '严重延迟：≥ ' + rule.criticalThreshold + ' ms';
        return '严重阈值：' + rule.criticalThreshold;
      }

      function resolvedChannel(rule) {
        return rule.notificationChannel === 'default' ? state.config.notification.channel : rule.notificationChannel;
      }

      function channelMeta() {
        const list = state.config && state.config.notification && Array.isArray(state.config.notification.channels)
          ? state.config.notification.channels
          : [];
        const map = {};
        list.forEach(item => { map[item.channel] = item; });
        return map;
      }

      function channelLabel(channel) {
        const meta = channelMeta()[channel];
        return meta ? meta.label : (channel === 'webhook' ? '通用 Webhook' : channel);
      }

      function channelConfigured(rule) {
        const channel = resolvedChannel(rule);
        if (channel === 'none') return false;
        const meta = channelMeta()[channel];
        if (meta) return Boolean(meta.webhookConfigured);
        if (channel === 'feishu') return Boolean(state.config.notification.feishuWebhookConfigured);
        return Boolean(state.config.notification.genericWebhookConfigured);
      }

      function channelText(rule) {
        if (rule.notificationChannel === 'none') return '不发送';
        const channel = resolvedChannel(rule);
        return (rule.notificationChannel === 'default' ? '默认 · ' : '') +
          channelLabel(channel) +
          (channelConfigured(rule) ? '' : '（未配置）');
      }

      function channelOptionsForEditor() {
        const options = [['default', '继承默认渠道']];
        const meta = channelMeta();
        if (meta) Object.keys(meta).forEach(ch => { options.push([ch, channelLabel(ch)]); });
        if (options.length < 2) options.push(['feishu', '飞书机器人'], ['webhook', '通用 Webhook']);
        options.push(['none', '不发送，仅记录']);
        return options;
      }

      function dataSourceName(def) {
        if (def.key.startsWith('external-')) return '异地拨测';
        if (def.key.startsWith('synthetic-')) return '真实业务链路拨测';
        if (def.key === 'slo-error-budget-burn') return 'SLO 错误预算引擎';
        if (def.key === 'agent-model-target-degraded') return '3100/3101 gateway target-health';
        if (['nginx-5xx-log', 'nginx-auth-abuse', 'nginx-cc-or-rate-limit', 'nginx-vuln-scan'].includes(def.key)) {
          return 'Nginx access.log';
        }
        if (def.key === 'host-ssh-bruteforce' || def.key === 'host-ssh-unexpected-login') return 'systemd / sshd';
        if (def.key === 'access-5xx-rate') return '中心库访问日志';
        if (def.key === 'edge-device-offline') return '边缘设备心跳';
        if (def.key === 'postgres-error-log' || def.key === 'central-database') return 'PostgreSQL';
        if ([
          'node-memory-pressure', 'node-cpu-load', 'disk-space',
          'host-tcp-syn-flood', 'host-network-egress-spike',
        ].includes(def.key)) {
          return 'Prometheus · 本机指标';
        }
        if (['service-crash-signature', 'process-unhandled-error', 'internal-health'].includes(def.key)) {
          return 'systemd / 本机';
        }
        if (def.category === 'metric') return 'RDK 运营遥测';
        return '独立巡检 Worker';
      }

      function targetName(def) {
        if (def.key === 'edge-device-offline') return '边缘设备';
        return def.key.startsWith('external-') ? '异地探针' : '主站';
      }

      function ruleAuthor(def, rule) {
        if (rule.createdBy) return rule.createdBy;
        const inFile = Boolean(state.config.configFilePresent) &&
          !(state.config.defaultOnlyRuleKeys || []).includes(def.key);
        return inFile ? '存量' : '内置';
      }
`;
