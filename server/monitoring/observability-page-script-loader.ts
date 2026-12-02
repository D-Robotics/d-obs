/**
 * 工作台主数据编排器（loadAll）：处理租户只读 / 组员 / 平台管理员三种权限视图的并发拉取与降级。
 * 由 observability-page-script-b.ts 统一装配。
 */
export const OPS_OBSERVABILITY_LOADER_SCRIPT = `
      async function loadAll(manual = false) {
        const requestToken = state.overviewLoadRequestToken = (Number(state.overviewLoadRequestToken) || 0) + 1;
        const requestedHours = Number(state.overviewHours) || 24;
        const requestedEnvironment = state.traceEnvironment || 'production';
        const requestedTraceRunId = typeof traceRunIdQuery === 'function' ? traceRunIdQuery() : '';
        const currentRequest = () =>
          requestToken === state.overviewLoadRequestToken &&
          requestedHours === (Number(state.overviewHours) || 24) &&
          requestedEnvironment === (state.traceEnvironment || 'production') &&
          (typeof traceRunIdQuery !== 'function' || requestedTraceRunId === traceRunIdQuery());

        const refresh = $('refresh');
        if (typeof cancelTracePageLoad === 'function') cancelTracePageLoad(true);
        if (manual && refresh) {
          refresh.disabled = true;
          refresh.setAttribute('aria-busy', 'true');
          refresh.textContent = '刷新中…';
        }
        const meta = $('pageMeta') || $('fresh');
        if (meta) meta.textContent = manual ? '正在刷新真实巡检与策略数据…' : '正在读取真实巡检与策略数据…';
        if (typeof projectTelemetryState === 'function') {
          projectTelemetryState('unknown', manual ? 'Telemetry 刷新中' : 'Telemetry 读取中');
        }
        if (typeof renderInitialLoading === 'function') renderInitialLoading();

        try {
          if (typeof refreshObsAuthScope === 'function' && !(await refreshObsAuthScope())) return;
          if (!currentRequest()) return;

          const actionContextHeaders = Object.assign({}, apiHeaders(false), { 'X-RDK-Ops-Action': 'observability-context' });
          const objectSelection = state.objectSelection && state.objectSelection.objectId ? state.objectSelection : null;
          const objectDetailQuery = objectSelection
            ? (
              '?windowMinutes=1440' +
              (objectSelection.team ? '&team=' + encodeURIComponent(objectSelection.team) : '') +
              (objectSelection.objectType ? '&objectType=' + encodeURIComponent(objectSelection.objectType) : '')
            )
            : '?windowMinutes=1440';

          // 租户只读模式：只拉本租户 overview，平台 config/remediation/actions/objects 不请求。
          if (opsTenantMode) {
            const data = await request('/api/ops/observability/overview?hours=' + encodeURIComponent(String(requestedHours)));
            if (!currentRequest()) return;
            state.accessRendered = false;
            document.querySelector('[data-access-screen]')?.remove();
            state.overview = readOverviewPayload(data);
            state.config = null;
            state.remediation = null;
            state.actions = null;
            state.objects = null;
            state.objectDetail = null;
            if (typeof applyOverviewSnapshot === 'function') applyOverviewSnapshot(state.overview);
            else if (typeof renderOverview === 'function') renderOverview();
            if (meta) meta.textContent = '租户只读视图 · 最近检查 ' + when(state.overview.alerting.lastCheckedAt);
            setView('overview', false);
            return;
          }

          // SSO 组员模式：只拉本租户 overview（x-rdk-obs-tenant 头由 apiHeaders 带上）。
          if (opsMemberMode) {
            const data = await request('/api/ops/observability/overview?hours=' + encodeURIComponent(String(requestedHours)));
            if (!currentRequest()) return;
            state.accessRendered = false;
            document.querySelector('[data-access-screen]')?.remove();
            state.overview = readOverviewPayload(data);
            state.config = null;
            state.remediation = null;
            state.actions = null;
            state.objects = null;
            state.objectDetail = null;
            if (typeof applyOverviewSnapshot === 'function') applyOverviewSnapshot(state.overview);
            else if (typeof renderOverview === 'function') renderOverview();
            if (meta) meta.textContent = '组员视图 · ' + opsSsoActiveTenant + ' · 最近检查 ' + when(state.overview.alerting.lastCheckedAt);
            if (!(
              state.view === 'overview' ||
              state.view === 'tenants' ||
              (state.view === 'alerts' && (state.viewChild === 'center' || state.viewChild === 'strategies'))
            )) {
              setView('overview', false);
            }
            return;
          }

          const overviewPath =
            (typeof traceOverviewPath === 'function'
              ? traceOverviewPath(requestedHours)
              : '/api/ops/observability/overview?hours=' + encodeURIComponent(String(requestedHours))) +
            adminTenantQuery();

          const actionsPromise =
            typeof actionLoopReadUnavailable === 'function' && actionLoopReadUnavailable()
              ? Promise.resolve(null)
              : request('/api/ops/observability/actions', { headers: actionContextHeaders }).catch(error => {
                if (error.status === 403 && state.actionLoop) {
                  state.actionLoop.accessDenied = true;
                  state.actionLoop.error = actionLoopFriendlyError(error);
                }
                return null;
              });

          const objectDetailPromise = objectSelection
            ? request('/api/ops/observability/objects/' + encodeURIComponent(objectSelection.objectId) + objectDetailQuery)
              .catch(() => null)
            : Promise.resolve(null);

          const results = await Promise.all([
            request(overviewPath),
            request('/api/ops/observability/config'),
            request('/api/ops/observability/remediation').catch(() => null),
            actionsPromise,
            request('/api/ops/observability/objects?limit=200').catch(() => null),
            objectDetailPromise,
          ]);
          if (!currentRequest()) return;

          state.accessRendered = false;
          document.querySelector('[data-access-screen]')?.remove();
          state.overview = readOverviewPayload(results[0]);
          state.config = results[1].config;
          state.gatewayReadError = false;
          if (typeof setRuleWorkspaceReadFailed === 'function') setRuleWorkspaceReadFailed(false);
          state.remediation = results[2] ? results[2].remediation : null;
          state.actions = results[3] ? results[3].actions : null;
          state.objects = results[4] ? results[4].objects : null;
          state.objectDetail = results[5] ? results[5].detail : null;

          if (typeof applyOverviewSnapshot === 'function') applyOverviewSnapshot(state.overview);
          else if (typeof renderOverview === 'function') renderOverview();

          if (meta) {
            const tenantPrefix = obsAuthState.me && obsAuthState.me.admin && obsActiveTenant()
              ? '租户视角 ' + obsActiveTenant() + ' · '
              : '';
            meta.textContent =
              tenantPrefix +
              '每分钟评估 · 最近检查 ' + when(state.overview.alerting.lastCheckedAt) +
              ' · 配置更新 ' + when(state.config.updatedAt);
          }

          if (typeof renderEvolution === 'function') renderEvolution();
          if (typeof renderMetrics === 'function') renderMetrics();
          if (typeof renderObjects === 'function') renderObjects();
          if (typeof renderRules === 'function') renderRules();
          if (typeof renderChannels === 'function') renderChannels();
          if (typeof renderSettings === 'function') renderSettings();

          setView(state.viewSource || state.view, false);
          if (
            manual &&
            state.view === 'signals' &&
            state.viewChild === 'metrics' &&
            typeof refreshSubmittedMetricQuery === 'function'
          ) {
            refreshSubmittedMetricQuery();
          }
          if (state.pendingRemediate && typeof consumePendingRemediate === 'function') consumePendingRemediate();
          if (state.pendingAlertDetail) consumePendingAlertDetail();
        } catch (error) {
          if (!currentRequest()) return;
          if (typeof updateGatewayReadError === 'function') updateGatewayReadError(true);
          if (error && error.forbidden) {
            const message = friendlyError(error.message);
            if (typeof projectTelemetryState === 'function') projectTelemetryState('unauthorized');
            if (meta) meta.textContent = '权限已变化：' + message + '，可点击“刷新”重试';
            if (!state.overview && typeof renderLoadPanel === 'function') {
              renderLoadPanel($('overviewContent'), '权限已变化：' + message, true);
            }
          } else if (error.message !== 'not_authorized') {
            if (typeof setRuleWorkspaceReadFailed === 'function') setRuleWorkspaceReadFailed(true);
            const message = friendlyError(error.message);
            if (meta) meta.textContent = '刷新失败：' + message + '，可点击“刷新”重试';
            console.warn('[d-obs] 刷新异常（数据保持上次成功渲染）', error);
            if (!state.overview) {
              if (typeof projectTelemetryState === 'function') projectTelemetryState('error');
              if (typeof renderInitialError === 'function') renderInitialError(error.message);
              if (typeof renderLoadPanel === 'function') {
                renderLoadPanel($('overviewContent'), '加载失败：' + message, true);
              }
            } else {
              toast('加载失败：' + message, false);
            }
          }
        } finally {
          if (requestToken === state.overviewLoadRequestToken && refresh) {
            refresh.disabled = false;
            refresh.removeAttribute('aria-busy');
            refresh.textContent = '刷新数据';
          }
        }
      }
`;
