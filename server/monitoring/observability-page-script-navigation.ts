/**
 * 工作台侧栏导航徽章、Grafana 门禁会话交换与主视图切换（applyViewModules / setView）脚本模块。
 * 由 observability-page-script-a.ts 装配在 auth 与 ui-helpers（loadErrorHint）之间。
 */
export const OPS_OBSERVABILITY_NAVIGATION_SCRIPT = `
      const navGroupByView = {
        overview: 'primary', 'operator-metrics': 'primary', 'signals/panels': 'primary',
        investigate: 'core', 'alerts/center': 'core', alerts: 'core', traces: 'core',
        signals: 'data', 'signals/quality': 'data', 'service-levels': 'data',
        devices: 'infra', 'data-health': 'infra', database: 'infra',
        'skill-loop': 'learning', evolution: 'learning',
        platform: 'advanced', tenants: 'advanced',
        'alerts/rules': 'alertconfig', 'alerts/strategies': 'alertconfig',
        'alerts/metrics': 'alertconfig', 'alerts/objects': 'alertconfig',
        'alerts/channels': 'alertconfig', 'alerts/silence': 'alertconfig',
      };

      function updateViewHeader(source, name) {
        const meta = viewMeta[source] || viewMeta[name] || viewMeta.overview;
        [['pageKicker', meta[0]], ['pageTitle', meta[1]], ['pageIntro', meta[2]]].forEach(item => {
          const node = $(item[0]);
          if (node) node.textContent = item[1];
        });
        document.title = '地听 · ' + meta[1];
      }

      function navBadgeValue(id) {
        const node = $(id);
        if (!node || node.hidden) return 0;
        const value = Number(node.textContent);
        return Number.isFinite(value) ? value : 0;
      }

      function activeIncidentCount(o) {
        const incidents = Array.isArray(o && o.incidents) ? o.incidents : [];
        return incidents.filter(item => ['open', 'acknowledged', 'silenced'].includes(item.status)).length;
      }

      function setNavGroupAlerts(o) {
        const count = o != null ? activeIncidentCount(o) : navBadgeValue('incidentCount');
        const incidentBadge = $('incidentCount');
        if (incidentBadge) {
          incidentBadge.textContent = count ? String(count) : '';
          incidentBadge.hidden = !count;
          incidentBadge.title = count ? count + ' 个进行中事故' : '';
        }
        const coreAlert = $('navCoreAlert');
        if (coreAlert) {
          coreAlert.textContent = count ? String(count) : '';
          coreAlert.hidden = !count;
          coreAlert.title = count ? count + ' 个进行中事故' : '';
          const group = coreAlert.closest('.nav-group');
          if (group) group.classList.toggle('has-alert', count > 0);
        }
        const overviewCount = $('overviewCount');
        if (overviewCount) {
          overviewCount.textContent = count ? String(count) : '';
          overviewCount.hidden = !count;
          overviewCount.title = count ? count + ' 个进行中事故' : '';
        }
      }

      function openNavGroupForView(name, source) {
        const key = document.querySelector('[data-view="' + source + '"]') ? source : (moduleNavKey[source] || name);
        const target = document.querySelector('.module-tab[data-view="' + key + '"]');
        const parent = target && target.closest('.nav-group');
        document.querySelectorAll('.nav-group').forEach(group => {
          group.open = group === parent;
        });
      }

      function initNavGroups() {
        document.querySelectorAll('.nav-group').forEach(group => group.addEventListener('toggle', () => {
          if (group.open) {
            document.querySelectorAll('.nav-group').forEach(other => {
              if (other !== group) other.open = false;
            });
          }
        }));
      }

      // Grafana 大盘在 nginx 后有统一鉴权门（auth_request），点击时先换取门禁 cookie。
      function initGrafanaLink() {
        const link = document.querySelector('a.module-tab[href^="/dobs/grafana/"]');
        if (!link) return;
        let pending = false;
        link.addEventListener('click', async event => {
          event.preventDefault();
          if (pending) return;
          const target = link.getAttribute('href');
          pending = true;
          link.setAttribute('aria-busy', 'true');
          let tab = null;
          try {
            tab = window.open('about:blank', '_blank');
            if (tab) tab.opener = null;
          } catch {}
          const closePendingTab = () => {
            try { if (tab && !tab.closed) tab.close(); } catch {}
          };
          try {
            const response = await fetch(base + '/api/ops/grafana/session', {
              credentials: 'same-origin',
              headers: apiHeaders(false),
            });
            if (!response.ok) {
              const data = await response.json().catch(() => null);
              const code = String(data && (data.error || data.message) || '');
              const reasons = {
                not_authorized: '当前身份无运营访问权限，请重新登录或联系管理员',
                tenant_scope_only: '当前租户凭证不能访问 Grafana，请使用运营账号',
                not_a_member: '当前账号已无租户访问权限，请联系管理员',
                tenant_disabled: '当前租户已停用，请联系管理员',
                invalid_tenant_token: '租户凭证已失效，请重新登录',
                central_store_disabled: 'Grafana 门禁尚未配置，请联系管理员',
              };
              const reason = reasons[code] || (
                response.status === 401 ? '登录会话已失效，请重新登录'
                  : response.status === 403 ? '当前身份无运营访问权限，请联系管理员'
                    : response.status === 503 ? 'Grafana 访问服务暂不可用，请稍后重试'
                      : '会话交换失败（HTTP ' + response.status + '），请稍后重试'
              );
              closePendingTab();
              toast('无法打开 Grafana：' + reason, false);
              return;
            }
            if (tab) {
              if (!tab.closed) tab.location.replace(target);
              else toast('Grafana 标签页已关闭，可再次点击打开', false);
            } else {
              location.assign(target);
            }
          } catch {
            closePendingTab();
            toast('无法打开 Grafana：连接失败，请检查网络后重试', false);
          } finally {
            pending = false;
            link.removeAttribute('aria-busy');
          }
        });
      }

      function applyViewModules(name, source) {
        const sectionNode = $('view-' + name);
        if (!sectionNode) return;
        const modules = sectionNode.querySelectorAll('[data-view-module]');
        if (!modules.length) return;
        sectionNode.setAttribute('data-active-module', source);
        modules.forEach(node => {
          const active = node.dataset.viewModule === source;
          node.classList.toggle('is-active', active);
          if (active) node.removeAttribute('hidden');
          else node.setAttribute('hidden', '');
        });
        sectionNode.querySelectorAll('[data-module-tab]').forEach(tab => {
          const active = tab.dataset.moduleTab === source;
          tab.classList.toggle('is-active', active);
          tab.setAttribute('aria-selected', active ? 'true' : 'false');
        });
      }

      function setView(requested, updateHash = true) {
        const resolved = resolveViewRequest(requested);
        const name = resolved.name;
        const source = resolved.source;
        if (!viewNames.includes(name)) return setView('overview', updateHash);
        if (name === 'devices' && state.domain !== 'edge') setDomain('edge', false);
        else if (name !== 'devices' && state.domain === 'edge') setDomain('cloud', false);

        // 租户只读模式收敛到总览视图；SSO 组员模式放开总览、租户与告警中心/策略。
        if (opsTenantMode && name !== 'overview') return setView('overview', updateHash);
        if (
          opsMemberMode &&
          name !== 'overview' &&
          name !== 'tenants' &&
          !(name === 'alerts' && (resolved.child === 'center' || resolved.child === 'strategies'))
        ) {
          return setView('overview', updateHash);
        }

        if (typeof syncAlertRunDrilldownView === 'function') syncAlertRunDrilldownView(name, resolved.child, updateHash);
        if (typeof syncAlertLogDrilldownView === 'function') syncAlertLogDrilldownView(name, resolved.child, updateHash);

        state.view = name;
        state.viewSource = source;
        state.viewChild = resolved.child;
        updateViewHeader(source, name);
        syncScopeVisibility(name);
        openNavGroupForView(name, source);

        const activeView = document.querySelector('[data-view="' + source + '"]') ? source : (moduleNavKey[source] || name);
        document.querySelectorAll('[data-view]').forEach(button => {
          const active = button.dataset.view === activeView;
          button.classList.toggle('active', active);
          if (active) button.setAttribute('aria-current', 'page');
          else button.removeAttribute('aria-current');
        });
        viewNames.forEach(view => {
          const node = $('view-' + view);
          if (node) node.classList.toggle('hidden', view !== name);
        });
        if (updateHash) {
          const nextHash = '#' + source + (resolved.context || '');
          if (resolved.context && location.hash !== nextHash && typeof history.pushState === 'function') {
            history.pushState(null, '', nextHash);
          } else {
            history.replaceState(null, '', nextHash);
          }
        }
        applyViewModules(name, source);

        if (name === 'overview' && typeof loadOverviewTokenBudget === 'function') loadOverviewTokenBudget();
        if (name === 'investigate' && typeof renderInvestigation === 'function') {
          renderInvestigation(state.investigationOverview || state.overview);
        }
        if (name === 'signals') {
          if (resolved.context && typeof queueSignalsDeepLink === 'function') {
            queueSignalsDeepLink(resolved.child, new URLSearchParams(resolved.context.slice(1)));
          }
          if (typeof renderSignalsView === 'function') renderSignalsView();
        }
        if (name === 'devices' && resolved.child === 'list' && typeof loadDevicesView === 'function') loadDevicesView();
        if (name === 'service-levels') renderServiceLevels();
        if (name === 'operator-metrics' && typeof loadOperatorMetrics === 'function') loadOperatorMetrics(false);
        if ((name === 'data-health' || name === 'database') && typeof loadPostgresDashboard === 'function') {
          loadPostgresDashboard();
        }
        if ((name === 'skill-loop' || name === 'evolution') && typeof renderLearningModules === 'function') {
          renderLearningModules();
        }
        if (name === 'alerts') {
          if (!opsMemberMode) {
            if (typeof renderMetrics === 'function') renderMetrics();
            if (typeof renderObjects === 'function') renderObjects();
            renderRules();
            renderChannels();
          }
          if (resolved.child === 'center' && typeof loadIncidentCenter === 'function') loadIncidentCenter();
          if (resolved.child === 'strategies') {
            if (resolved.context) {
              const sid = new URLSearchParams(resolved.context.slice(1)).get('strategy');
              if (sid) state.pendingStrategyId = sid;
            }
            if (typeof loadStrategyList === 'function') loadStrategyList();
          }
          if (resolved.child === 'silence' && typeof renderSilencePage === 'function') renderSilencePage();
        }
        if (name === 'traces') {
          if (typeof renderNativeTraces === 'function') renderNativeTraces();
          if (typeof refreshTraceSearch === 'function') refreshTraceSearch();
        }
        if (name === 'tenants') {
          if (opsMemberMode && typeof renderObsMemberTenantsView === 'function') renderObsMemberTenantsView();
          else {
            bindTenantPanel();
            loadTenants();
          }
        }
        if (name === 'gateway') {
          if (typeof renderSettings === 'function') renderSettings();
          if (resolved.child === 'overview' && typeof renderGatewayOverview === 'function') renderGatewayOverview();
          if (resolved.child === 'model-pool' && typeof renderModelPool === 'function') renderModelPool();
        }
        if (name === 'platform') {
          renderSettings();
          renderEvolution();
          if (resolved.child === 'accounts' && typeof renderAccountActivity === 'function') renderAccountActivity();
        }
      }
`;
