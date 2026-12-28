/**
 * 告警详情抽屉、实时看板跳转路由与深链（#alert= / #remediate=）消费脚本模块。
 * 由 observability-page-script-a.ts 统一装配。
 */
export const OPS_OBSERVABILITY_ALERT_DETAIL_SCRIPT = `
      // 告警详情抽屉统一走 OpsUI.dialog：Esc / 点遮罩关闭、焦点圈定、关闭归还焦点与 body 滚动锁。
      function ensureAlertDetailDrawer() {
        let shell = document.getElementById('alertDetailDrawer');
        if (shell) return shell;
        shell = OpsUI.dialog({
          id: 'alertDetailDrawer',
          label: '告警详情',
          closeOnBackdrop: true,
          closeOnEscape: true,
        }).shell;
        document.body.appendChild(shell);
        return shell;
      }

      function showAlertDetailDrawer(shell, initialFocus) {
        const alreadyOpen = shell.classList.contains('open');
        if (shell.opsui) shell.opsui.open();
        else shell.classList.add('open');
        if (alreadyOpen) initialFocus.focus?.({ preventScroll: true });
      }

      function openAlertDetail(def, evidenceAt = null, evidenceOptions) {
        const rule = state.config?.rules[def.key];
        if (!rule) return;
        const check = checkStatus(def.key);
        const status = ruleEvaluationStatus(rule, check);
        const shell = ensureAlertDetailDrawer();
        const drawer = shell.firstElementChild;
        drawer.replaceChildren();

        const head = make('div', 'drawer-head');
        add(head, 'h2', '', def.title);
        const closeBtn = add(head, 'button', 'icon-btn', '✕');
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', '关闭告警详情');
        closeBtn.addEventListener('click', closeAlertDetail);
        drawer.appendChild(head);

        const body = make('div', 'drawer-body');
        drawer.appendChild(body);
        const statusRow = make('div', 'alert-detail-status');
        statusRow.appendChild(make('span', 'state-dot ' + status));
        add(statusRow, 'strong', '', (evidenceAt ? '当前状态 · ' : '') + (ruleStates[status] || status));
        add(statusRow, 'span', '', dataSourceName(def));
        body.appendChild(statusRow);
        if(typeof appendMetricExplanation!=='function'||!appendMetricExplanation(body,def,check?.summary)){
          add(body, 'div', 'check-summary', check?.summary || '暂无最近评估结果');
        }

        if (typeof mountAlertEvidence === 'function') {
          mountAlertEvidence(body, def, evidenceAt, evidenceOptions);
        }
        const scopedEvidence =
          typeof alertEvidenceHasScopedInvestigation === 'function' &&
          alertEvidenceHasScopedInvestigation(def.key);

        const drawerActions = add(body, 'div', 'form-actions');
        if (typeof evidenceOptions?.returnToIncident === 'function') {
          const back = add(drawerActions, 'button', 'btn alert-evidence-action', '返回告警处置');
          back.type = 'button';
          back.addEventListener('click', evidenceOptions.returnToIncident);
        } else if (scopedEvidence && state.view === 'overview' && typeof openOverviewIncident === 'function') {
          const incidentsBtn = add(drawerActions, 'button', 'btn alert-evidence-action', '展开告警处置');
          incidentsBtn.type = 'button';
          incidentsBtn.addEventListener('click', () => {
            closeAlertDetail();
            openOverviewIncident(def.key);
          });
        } else if (typeof openIncidentDrawer === 'function') {
          const icList = typeof icData !== 'undefined' && icData && Array.isArray(icData.incidents)
            ? icData.incidents
            : [];
          const rawInc =
            icList.find(item => item.key === def.key && item.status !== 'resolved') ||
            overviewIncidents(state.overview).find(item => item.key === def.key && item.status !== 'resolved');
          if (rawInc) {
            const activeInc = rawInc.stage
              ? rawInc
              : Object.assign({}, rawInc, {
                stage: rawInc.status === 'resolved'
                  ? 'closed'
                  : (rawInc.acknowledgedBy || rawInc.assignee ? 'processing' : 'pending'),
              });
            const disposeBtn = add(drawerActions, 'button', 'btn primary alert-evidence-action', '进入事故处置');
            disposeBtn.type = 'button';
            disposeBtn.addEventListener('click', () => openIncidentDrawer(activeInc));
          }
        }

        const liveTarget = alertDetailMonitoringTarget(def.key);
        if (
          liveTarget &&
          typeof setView === 'function' &&
          (typeof alertEvidenceCanOpenEvent !== 'function' || alertEvidenceCanOpenEvent())
        ) {
          const jumpBtn = add(drawerActions, 'button', 'btn alert-evidence-action', liveTarget.label + ' →');
          jumpBtn.type = 'button';
          jumpBtn.addEventListener('click', () => {
            closeAlertDetail();
            setView(liveTarget.route);
          });
        }
        if (!drawerActions.children.length) drawerActions.remove();

        const settings = add(body, 'details', 'alert-detail-disclosure');
        add(settings, 'summary', '', '策略与通知');
        const infoRows = [
          ['规则标识', def.key],
          ['配置来源', state.config.defaultOnlyRuleKeys?.includes(def.key) ? 'worker 内置默认值，保存后写入配置' : null],
          ['最近评估', check?.checkedAt ? when(check.checkedAt) : '等待首次评估'],
          ['连续失败', check?.failureStreak == null ? '—' : check.failureStreak + ' 次'],
          ['连续恢复', check?.successStreak == null ? '—' : check.successStreak + ' 次'],
          ['触发条件', conditionText(def, rule)],
          ['严重条件', criticalText(def, rule)],
          ['执行周期', '每 60 秒 · 持续 ' + rule.openAfter + ' 次 · 恢复 ' + rule.resolveAfter + ' 次'],
          ['通知渠道', channelLabel(resolvedChannel(rule)) + (channelConfigured(rule) ? '' : '（未配置有效发送模板）')],
          ['创建人', ruleAuthor(def, rule)],
          ['创建时间', rule.createdAt ? when(rule.createdAt) : '—'],
          ['最近修改', rule.updatedBy ? rule.updatedBy + ' · ' + (rule.updatedAt ? when(rule.updatedAt) : '') : '—'],
        ].filter(item => item[1]);
        const infoGrid = add(settings, 'div', 'alert-detail-grid');
        infoRows.forEach(item => {
          const cell = add(infoGrid, 'div', 'alert-detail-cell');
          add(cell, 'span', '', item[0]);
          add(cell, 'strong', '', item[1]);
        });

        const actionRow = add(settings, 'div', 'form-actions');
        const editBtn = add(actionRow, 'button', 'btn', '编辑策略');
        editBtn.type = 'button';
        editBtn.addEventListener('click', () => {
          closeAlertDetail();
          openEditor(def.key);
        });
        const toggleBtn = add(
          actionRow,
          'button',
          'btn ' + (rule.enabled ? 'danger' : 'primary'),
          rule.enabled ? '暂停' : '启用',
        );
        toggleBtn.type = 'button';
        toggleBtn.addEventListener('click', async () => {
          if (await toggleRule(def.key, !rule.enabled, toggleBtn)) closeAlertDetail();
        });

        const incidents = overviewIncidents(state.overview).filter(item => item.alertKey === def.key).slice(0, 8);
        const notifications = (
          state.overview && Array.isArray(state.overview.notifications) ? state.overview.notifications : []
        ).filter(item => item.alertKey === def.key).slice(0, 8);
        if (incidents.length || notifications.length) {
          const records = add(body, 'details', 'alert-detail-disclosure');
          add(records, 'summary', '', '历史与投递记录');
          if (incidents.length) {
            records.appendChild(
              buildTable(
                '告警历史',
                ['时间', '动作', '操作人', '摘要'],
                incidents.map(item => [
                  when(item.occurredAt || item.firstSeenAt),
                  incidentActionLabel(item.action),
                  item.actor,
                  item.summary,
                ]),
                '暂无告警历史',
              ),
            );
          }
          if (notifications.length) {
            records.appendChild(
              buildTable(
                '通知投递',
                ['时间', '状态转换', '渠道', '结果'],
                notifications.map(item => [
                  when(item.occurredAt),
                  item.transition,
                  channelLabel(item.channel),
                  item.delivered ? '已投递' : (item.error || '未投递'),
                ]),
                '暂无通知记录',
              ),
            );
          }
        }

        if (!scopedEvidence && typeof alertEvidenceCanOpenEvent === 'function' && alertEvidenceCanOpenEvent()) {
          const traceBtn = add(body, 'button', 'btn alert-evidence-action', '打开链路列表');
          traceBtn.type = 'button';
          traceBtn.addEventListener('click', () => {
            closeAlertDetail();
            setView('traces');
          });
        }
        showAlertDetailDrawer(shell, closeBtn);
      }

      function closeAlertDetail() {
        if (typeof invalidateAlertEvidence === 'function') invalidateAlertEvidence();
        const shell = document.getElementById('alertDetailDrawer');
        if (!shell) return;
        if (shell.opsui) shell.opsui.close();
        else shell.classList.remove('open');
      }

      function alertDetailMonitoringTarget(key) {
        const prom = {
          'disk-space': [
            'max(100*(1 - node_filesystem_avail_bytes{fstype!~"tmpfs|overlay|squashfs",mountpoint="/"} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay|squashfs",mountpoint="/"}))',
            '1440',
          ],
          'node-memory-pressure': [
            'max(100*(1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes))',
            '60',
          ],
          'node-cpu-load': [
            '100 * node_load1 / scalar(count(node_cpu_seconds_total{mode="idle"}))',
            '60',
          ],
          'host-tcp-syn-flood': [
            'sum(increase(node_netstat_TcpExt_ListenOverflows[5m])) + sum(increase(node_netstat_TcpExt_ListenDrops[5m]))',
            '60',
          ],
          'host-network-egress-spike': [
            'sum(rate(node_network_transmit_bytes_total{device!~"lo|docker.*|veth.*|br-.*"}[5m])) / 1048576',
            '60',
          ],
          'otlp-collector-export-health': [
            '100 * max(otelcol_exporter_queue_size / clamp_min(otelcol_exporter_queue_capacity, 1))',
            '60',
          ],
        }[key];
        if (prom) {
          return {
            label: '查看指标趋势',
            route: 'signals/promql?' + new URLSearchParams({ query: prom[0], minutes: prom[1] }).toString(),
          };
        }
        if (key === 'central-database') {
          return {
            label: '查看指标趋势',
            route: 'signals/metrics?' + new URLSearchParams({ metric: 'dobs.postgres.connections', minutes: '60' }).toString(),
          };
        }
        if (key === 'metric-anomaly' || key === 'otlp-metrics-freshness') {
          return { label: '查看指标趋势', route: 'signals/metrics' };
        }
        if (key === 'nginx-5xx-log' || key === 'access-5xx-rate') {
          return {
            label: '查看 5xx 日志',
            route: 'signals/logs?' + new URLSearchParams({ service: 'rdstudio-access', severity: '17', minutes: '60' }).toString(),
          };
        }
        if (['nginx-auth-abuse', 'nginx-cc-or-rate-limit', 'nginx-vuln-scan'].includes(key)) {
          return {
            label: '查看访问日志',
            route: 'signals/logs?' + new URLSearchParams({ service: 'rdstudio-access', minutes: '60' }).toString(),
          };
        }
        if (['host-ssh-bruteforce', 'host-ssh-unexpected-login'].includes(key)) {
          return {
            label: '查看主机日志',
            route: 'signals/logs?' + new URLSearchParams({ minutes: '60' }).toString(),
          };
        }
        if (['api-5xx-spike', 'sso-infrastructure-failure', 'process-unhandled-error', 'service-crash-signature'].includes(key)) {
          return {
            label: '查看错误日志',
            route: 'signals/logs?' + new URLSearchParams({ severity: '17', minutes: '60' }).toString(),
          };
        }
        if (key === 'gateway-request-quality' || key === 'gateway-audit-freshness') {
          return { label: '查看网关监控', route: 'gateway' };
        }
        if (key === 'agent-model-target-degraded') return { label: '查看模型池', route: 'gateway/model-pool' };
        if (['slo-error-budget-burn', 'public-health', 'external-health', 'external-dns', 'external-tls', 'external-entry-asset'].includes(key)) {
          return { label: '查看 SLO 趋势', route: 'service-levels' };
        }
        if (['otlp-trace-freshness', 'ai-run-degraded-rate', 'ai-auth-or-quota', 'deepseek-search-balance', 'tool-failure-repeat'].includes(key)) {
          return { label: '查看链路追踪', route: 'traces/runs' };
        }
        if (['llm-token-budget', 'llm-token-burst', 'north-star-retention-d1', 'north-star-first-success-rate'].includes(key)) {
          return { label: '查看运营指标', route: 'operator-metrics' };
        }
        if (['north-star-skill-hit-rate', 'north-star-ai-human-consistency'].includes(key)) {
          return { label: '查看 Skill 闭环', route: 'skill-loop' };
        }
        if (key === 'evolution-worker-health') return { label: '查看进化状态', route: 'evolution' };
        if (key === 'postgres-error-log') return { label: '查看数据库', route: 'database' };
        if (['synthetic-login', 'synthetic-ai-chat', 'synthetic-tool-call'].includes(key)) {
          return { label: '查看拨测状态', route: 'platform/probing' };
        }
        return null;
      }

      // 告警深链（#alert=<key>）的消费点：config 未就绪时保留待办，由 loadAll 成功后再次调用。
      function consumePendingAlertDetail() {
        const key = state.pendingAlertDetail;
        if (!key || !state.config) return;
        const evidenceAt = state.pendingAlertEvidenceAt;
        state.pendingAlertDetail = null;
        state.pendingAlertEvidenceAt = null;
        const def = Array.isArray(state.config.definitions)
          ? state.config.definitions.find(item => item.key === key)
          : null;
        if (def && state.config.rules && state.config.rules[def.key]) {
          setView('alerts', false);
          openAlertDetail(def, evidenceAt);
          return;
        }
        const stratMatch = /^(?:t\\.[^.]+\\.)?strat-([^-]+)-/.exec(key);
        if (stratMatch && stratMatch[1]) {
          closeAlertDetail();
          state.pendingStrategyId = stratMatch[1];
          setView('alerts/strategies?strategy=' + encodeURIComponent(stratMatch[1]), false);
          return;
        }
        setView('alerts', false);
        closeAlertDetail();
        toast('告警 ' + key + ' 无对应策略详情，已定位到告警策略列表', false);
      }

      function consumePendingRemediate() {
        const key = state.pendingRemediate;
        if (!key || !state.overview) return;
        state.pendingRemediate = null;
        setView('overview', false);
        const details = $('overviewDiagnostics');
        if (details) {
          details.open = true;
          state.overviewDisclosures = state.overviewDisclosures || {};
          state.overviewDisclosures.overviewDiagnostics = true;
        }
        const node = $('remediationSection');
        if (node) {
          node.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
          node.tabIndex = -1;
          node.focus?.({ preventScroll: true });
        }
        toast('告警 ' + key + ' 已定位到自愈与证据化行动队列，请先完成 evidence proof、提案与审批');
      }
`;
