/**
 * 告警中心处置队列、MTTA/MTTR 统计、提醒合并预览与事故处置抽屉脚本模块。
 * 由 observability-page-script-a.ts 统一装配。
 */
import { incidentLifecycleDefinition } from './incident-lifecycle.js';

export const OPS_OBSERVABILITY_INCIDENT_CENTER_SCRIPT = `
      let icScope='all', icState = 'active', icSeverity = '';
      let icLoadRevision = 0, icPageRevision = 0, icLoadedOffset = 0, icLoadedContext = '';
      let icData = null, icSummary = null, icSummaryError = '', icPageLoading = false, icPageError = '';
      let icLinkedIncident = '', icLinkedRevision = 0;
      const icOpenWarningGroups = new Set();
      const icDays = 30;
      const icStageNames = { pending: '待认领', processing: '处理中', closed: '已关闭' };
      // 事故生命周期定义与服务端转移表同源（构建期内联）：处置按钮是否可用只从这里推导。
      const icLifecycle = ${JSON.stringify(incidentLifecycleDefinition())};
      const icTrailFailureNames = new Map([
        ['invalid_record', '记录格式无效'], ['invalid_seq', '序号不连续'], ['invalid_prev_hash', '前序哈希对不上'],
        ['hash_mismatch', '内容哈希对不上'], ['invalid_stream', '流标识不一致'],
      ]);

      function icLifecycleCan(action, status) {
        return icLifecycle.transitions.some(item => item.action === action && (item.from === '*' || item.from.includes(status)));
      }

      // 快捷按钮只在会改变状态时出现；已处于目标状态时用行内表单（如延长静默、重新认领）。
      function icLifecycleChangesStatus(action, status) {
        const item = icLifecycle.transitions.find(entry => entry.action === action);
        return Boolean(item) && icLifecycleCan(action, status) && item.to !== 'unchanged' && item.to !== status;
      }

      function icLifecycleActionLabel(action) {
        const item = icLifecycle.actions.find(entry => entry.action === action);
        return item ? item.label : action;
      }

      function icTrailActorLabel(actor) {
        if (!actor || !actor.ref) return '—';
        return actor.type === 'system' ? '系统 · ' + actor.ref : actor.ref;
      }

      function icDuration(firstSeenAt, resolvedAt) {
        if (!firstSeenAt) return '—';
        const end = resolvedAt ? new Date(resolvedAt).getTime() : Date.now();
        const mins = Math.max(0, Math.round((end - new Date(firstSeenAt).getTime()) / 60000));
        if (mins < 60) return mins + ' 分钟';
        if (mins < 1440) return (mins / 60).toFixed(1) + ' 小时';
        return (mins / 1440).toFixed(1) + ' 天';
      }

      function incidentCenterContext() {
        const me = obsAuthState.me;
        return JSON.stringify([
          me && me.user && me.user.id,
          Boolean(me && me.admin),
          opsSsoActiveTenant,
          obsActiveTenant(),
          opsAdminToken,
          opsTenantToken,
          Boolean(opsMemberMode),
          adminTenantQuery(),
        ]);
      }

      function incidentOccurrencePath(key, opened, before = null) {
        const query = new URLSearchParams({ opened });
        if (before) query.set('before', before);
        return '/api/ops/observability/incidents/' + encodeURIComponent(key) + '/occurrences?' + query + adminTenantQuery();
      }

      function incidentShareUrl(incident) {
        const url = new URL(location.pathname, location.origin);
        const search = new URLSearchParams({ incident: incident.key, opened: incident.firstSeenAt });
        url.hash = 'alerts/center?' + search;
        return url.toString();
      }

      async function loadLinkedIncident() {
        if (state.view !== 'alerts' || state.viewChild !== 'center' || (!opsMemberMode && !state.config)) return;
        const hash = location.hash;
        const prefix = '#alerts/center?';
        const query = hash.startsWith(prefix) ? new URLSearchParams(hash.slice(prefix.length)) : null;
        const key = query?.get('incident'), opened = query?.get('opened');
        if (!key || !opened) {
          icLinkedIncident = '';
          icLinkedRevision++;
          $('incidentList')?.parentNode?.querySelector?.('.ic-linked-notice')?.remove();
          return;
        }
        const context = incidentCenterContext();
        const selection = JSON.stringify([hash, context]);
        if (selection === icLinkedIncident) return;
        icLinkedIncident = selection;
        const revision = ++icLinkedRevision;
        const current = () =>
          revision === icLinkedRevision &&
          location.hash === hash &&
          context === incidentCenterContext() &&
          state.view === 'alerts' &&
          state.viewChild === 'center';
        const root = $('incidentList');
        root?.parentNode?.querySelector?.('.ic-linked-notice')?.remove();
        try {
          const detail = await request(incidentOccurrencePath(key, opened));
          if (current()) openIncidentDrawer(detail.incident, detail);
        } catch (error) {
          if (!current()) return;
          const unavailable = [400, 403, 404].includes(error.status);
          if (root?.parentNode) {
            const notice = make('div', 'notice error ic-linked-notice');
            notice.setAttribute('role', 'alert');
            add(notice, 'span', '', unavailable ? '这次告警已不可读取，或当前账号无权查看。' : '告警链接读取失败。');
            if (!unavailable) {
              const retry = add(notice, 'button', 'btn', '重试');
              retry.type = 'button';
              retry.addEventListener('click', () => {
                icLinkedIncident = '';
                loadLinkedIncident();
              });
            }
            root.parentNode.insertBefore(notice, root);
          } else {
            toast(unavailable ? '告警记录不可读取' : '告警链接读取失败', false);
          }
        }
      }

      function incidentSummaryNumber(field) {
        const value = icSummary && icSummary[field];
        return value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null;
      }

      function syncIncidentCenterFilters() {
        const pending = incidentSummaryNumber('pending');
        const processing = incidentSummaryNumber('processing');
        const counts = { pending, processing, active: pending == null || processing == null ? null : pending + processing };
        const showCounts = icScope === 'all' && !icSeverity;
        document.querySelectorAll('#incidentTabs [data-ic-state]').forEach(button => {
          button.setAttribute('aria-pressed', String(button.dataset.icState === icState));
          const count = button.querySelector('.ic-count');
          if (count) {
            const value = counts[button.dataset.icState];
            count.hidden = !showCounts;
            count.textContent = value == null ? '—' : fmt(value);
          }
          if (!button.dataset.icBound) {
            button.dataset.icBound = '1';
            button.addEventListener('click', () => {
              if (icState !== button.dataset.icState) {
                icState = button.dataset.icState;
                loadIncidentCenter();
              }
            });
          }
        });
        [
          ['incidentScope', icScope, value => { icScope = value; }],
          ['incidentSeverity', icSeverity, value => { icSeverity = value; }],
        ].forEach(([id, value, apply]) => {
          const select = $(id);
          if (!select) return;
          select.value = value;
          if (!select.dataset.icBound) {
            select.dataset.icBound = '1';
            select.addEventListener('change', () => {
              apply(select.value);
              loadIncidentCenter();
            });
          }
        });
      }

      function incidentListPath(offset = 0) {
        const params = new URLSearchParams({
          scope: icScope,
          state: icState === 'closed' ? 'closed' : 'active',
          days: String(icDays),
          limit: '100',
        });
        if (icState === 'pending' || icState === 'processing') params.set('stage', icState);
        if (icSeverity) params.set('severity', icSeverity);
        if (offset) params.set('offset', String(offset));
        return '/api/ops/observability/incidents?' + params + adminTenantQuery();
      }

      function incidentCenterListState(root, title, message, error = false) {
        root.replaceChildren();
        const note = add(root, 'div', 'load-state' + (error ? ' error' : ''));
        note.setAttribute('role', error ? 'alert' : 'status');
        add(note, 'strong', '', title);
        if (message) add(note, 'span', '', message);
        if (error) {
          const retry = add(note, 'button', 'btn', '重试队列');
          retry.type = 'button';
          retry.addEventListener('click', loadIncidentCenter);
        }
      }

      async function loadIncidentCenter() {
        if (state.viewChild !== 'center' || (!opsMemberMode && !state.config)) return;
        const root = $('incidentList');
        if (!root) return;
        const revision = ++icLoadRevision;
        const context = incidentCenterContext();
        const current = () =>
          revision === icLoadRevision &&
          context === incidentCenterContext() &&
          state.viewChild === 'center';
        if (icLoadedContext !== context) {
          icSummary = null;
          icSummaryError = '';
          state.incidentAnalyticsExpanded = false;
          icOpenWarningGroups.clear();
        }
        const linked = loadLinkedIncident();
        icLoadedContext = context;
        icData = null;
        icLoadedOffset = 0;
        icPageRevision++;
        icPageLoading = false;
        icPageError = '';
        syncIncidentCenterFilters();
        root.setAttribute('aria-busy', 'true');
        incidentCenterListState(root, '正在读取告警队列…');
        renderIncidentCenterSummary();
        await Promise.all([
          request(incidentListPath()).then(list => {
            if (!current()) return;
            icData = list;
            icLoadedOffset = list.incidents.length;
            renderIncidentCenter();
          }).catch(error => {
            if (current()) incidentCenterListState(root, '告警队列加载失败', friendlyError(error.message), true);
          }).finally(() => {
            if (current()) root.setAttribute('aria-busy', 'false');
          }),
          request('/api/ops/observability/incidents/summary?days=7' + adminTenantQuery()).then(result => {
            if (!current()) return;
            icSummary = result.summary;
            icSummaryError = '';
          }).catch(error => {
            if (!current()) return;
            icSummary = null;
            icSummaryError = friendlyError(error.message);
          }).finally(() => {
            if (current()) {
              syncIncidentCenterFilters();
              renderIncidentCenterSummary();
            }
          }),
          linked,
        ]);
      }

      function renderIncidentAnalytics() {
        const details = make('details', 'detail-sections ic-analysis');
        details.id = 'incidentAnalytics';
        details.open = Boolean(state.incidentAnalyticsExpanded);
        details.addEventListener('toggle', () => { state.incidentAnalyticsExpanded = details.open; });
        const summary = make('summary', 'detail-summary');
        add(summary, 'strong', '', '响应效率与告警趋势');
        add(summary, 'span', '', '近 ' + (icSummary.windowDays || 7) + ' 天 · MTTA / MTTR 与级别分布');
        details.appendChild(summary);

        const metrics = make('div', 'ic-secondary-metrics');
        [
          ['平均认领 MTTA', 'mttaMinutes', ' min'],
          ['平均恢复 MTTR', 'mttrMinutes', ' min'],
          ['今日新增', 'todayNew', ''],
          ['已关闭总计', 'closed', ''],
        ].forEach(item => {
          const card = make('div', 'ic-secondary-metric');
          add(card, 'span', 'summary-label', item[0]);
          const value = incidentSummaryNumber(item[1]);
          add(card, 'strong', 'summary-value', value == null ? '—' : fmt(value) + item[2]);
          metrics.appendChild(card);
        });
        details.appendChild(metrics);

        const viz = make('div', 'ic-viz');
        const ns = 'http://www.w3.org/2000/svg';
        const donut = (label, segs) => {
          const wrap = make('div', 'ic-donut');
          const total = segs.reduce((sum, item) => sum + item[1], 0);
          const svg = document.createElementNS(ns, 'svg');
          svg.setAttribute('width', '110');
          svg.setAttribute('height', '110');
          svg.setAttribute('viewBox', '0 0 120 120');
          svg.setAttribute('role', 'img');
          svg.setAttribute('aria-label', label + ' · ' + segs.map(item => item[0] + ' ' + item[1]).join(' · '));
          const r = 44;
          const circ = 2 * Math.PI * r;
          let offset = 0;
          if (!total) {
            const circle = document.createElementNS(ns, 'circle');
            [['cx', '60'], ['cy', '60'], ['r', '44'], ['fill', 'none'], ['stroke', 'var(--line)'], ['stroke-width', '14']]
              .forEach(item => circle.setAttribute(item[0], item[1]));
            svg.appendChild(circle);
          }
          segs.forEach(item => {
            const length = total ? item[1] / total * circ : 0;
            if (length <= 0) return;
            const circle = document.createElementNS(ns, 'circle');
            [
              ['cx', '60'], ['cy', '60'], ['r', '44'], ['fill', 'none'],
              ['stroke', item[2]], ['stroke-width', '14'],
              ['stroke-dasharray', length + ' ' + (circ - length)],
              ['stroke-dashoffset', String(-offset)],
              ['transform', 'rotate(-90 60 60)'],
            ].forEach(attr => circle.setAttribute(attr[0], attr[1]));
            offset += length;
            svg.appendChild(circle);
          });
          [['57', fmt(total), '20'], ['74', label, '10']].forEach(item => {
            const text = document.createElementNS(ns, 'text');
            [['x', '60'], ['y', item[0]], ['text-anchor', 'middle'], ['font-size', item[2]], ['fill', 'var(--text)']]
              .forEach(attr => text.setAttribute(attr[0], attr[1]));
            text.textContent = item[1];
            svg.appendChild(text);
          });
          wrap.appendChild(svg);
          const legends = make('div', 'ic-legends');
          segs.forEach(item => {
            const legend = make('span', 'ic-legend');
            const dot = make('i');
            dot.style.background = item[2];
            legend.appendChild(dot);
            add(legend, 'span', '', item[0] + ' ' + fmt(item[1]));
            legends.appendChild(legend);
          });
          wrap.appendChild(legends);
          return wrap;
        };

        viz.appendChild(donut('按级别', [
          ['严重', incidentSummaryNumber('criticalActive') || 0, 'var(--red)'],
          ['告警', incidentSummaryNumber('warningActive') || 0, 'var(--orange)'],
        ]));
        viz.appendChild(donut('按状态', [
          ['待认领', incidentSummaryNumber('pending') || 0, 'var(--red)'],
          ['处理中', incidentSummaryNumber('processing') || 0, 'var(--orange)'],
          ['已关闭', incidentSummaryNumber('closed') || 0, 'var(--c27)'],
        ]));

        const trend = make('div', 'ic-trend');
        add(trend, 'strong', '', '近 ' + (icSummary.windowDays || 7) + ' 天告警趋势');
        const bars = make('div', 'ic-bars');
        const daily = Array.isArray(icSummary.daily) ? icSummary.daily : [];
        const maximum = Math.max(1, ...daily.map(item => Number(item.count) || 0));
        daily.forEach(item => {
          const bar = make('div', 'ic-bar');
          bar.title = item.day + ': ' + fmt(item.count);
          const fill = make('i');
          fill.style.height = Math.max(3, Math.round((Number(item.count) || 0) / maximum * 52)) + 'px';
          bar.appendChild(fill);
          add(bar, 'em', '', item.day);
          bars.appendChild(bar);
        });
        if (!daily.length) add(bars, 'span', 'ic-hint', '暂无趋势数据');
        trend.appendChild(bars);
        viz.appendChild(trend);
        details.appendChild(viz);
        return details;
      }

      function renderIncidentNoisePreview() {
        const details = make('details', 'detail-sections ic-noise-preview');
        const summary = add(details, 'summary', 'detail-summary');
        add(summary, 'strong', '', '提醒合并预览');
        add(summary, 'span', '', '近 7 天投递回执');
        const tools = add(details, 'div', 'ic-action-fields');
        const fieldLabel = add(tools, 'label', '', '重复提醒窗口');
        const select = add(fieldLabel, 'select');
        select.setAttribute('aria-label', '重复提醒窗口');
        [5, 15, 30].forEach(value => {
          const option = add(select, 'option', '', value + ' 分钟');
          option.value = String(value);
        });
        select.value = '15';
        const results = add(details, 'div', 'ic-previews');
        let revision = 0, loaded = false;

        async function load() {
          const context = incidentCenterContext();
          const requestId = ++revision;
          loaded = false;
          results.replaceChildren();
          const notice = add(results, 'div', 'load-state', '正在读取历史投递…');
          notice.setAttribute('role', 'status');
          const current = () => details.isConnected && context === incidentCenterContext() && requestId === revision;
          try {
            const { preview } = await request(
              '/api/ops/observability/incidents/noise-preview?bucketMinutes=' + select.value + adminTenantQuery(),
            );
            if (!current()) return;
            loaded = true;
            results.replaceChildren();
            add(results, 'p', 'ic-hint', '按规则、渠道和严重度合并同一窗口内的重复提醒，保留开启、升级和恢复。此处为历史估算。');
            if (!preview.delivered) {
              add(results, 'div', 'load-state', '过去 7 天没有符合条件的成功投递');
              return;
            }
            add(results, 'strong', '', fmt(preview.delivered) + ' 条实际投递 · ' + fmt(preview.projected) + ' 条合并后估算');
            const rows = preview.rules.map(row => [
              (state.config?.definitions || []).find(def => def.key === row.key)?.title || row.key,
              fmt(row.delivered),
              fmt(row.reminders),
              fmt(row.projected),
            ]);
            results.appendChild(buildTable('按规则查看 · 最多 20 条', ['规则', '实际投递', '重复提醒', '估算投递'], rows, '暂无规则记录'));
          } catch {
            if (!current()) return;
            results.replaceChildren();
            const message = add(results, 'div', 'notice error', '历史投递暂时不可用');
            message.setAttribute('role', 'alert');
            const retry = add(message, 'button', 'btn', '重试');
            retry.type = 'button';
            retry.addEventListener('click', load);
          }
        }
        details.addEventListener('toggle', () => { if (details.open && !loaded) load(); });
        select.addEventListener('change', load);
        return details;
      }

      function renderIncidentSignalHygiene() {
        const hygiene = state.overview && state.overview.signalHygiene;
        if (!hygiene || !Array.isArray(hygiene.items)) return null;
        const details = make('details', 'detail-sections ic-hygiene');
        details.id = 'incidentSignalHygiene';
        const summary = make('summary', 'detail-summary');
        add(summary, 'strong', '', '信号健康度与降噪分诊');
        const badgeText =
          '信噪比 ' + hygiene.signalToNoiseScore + '/100 · 优先 ' + hygiene.actionableCount +
          ' · 慢性漂移 ' + hygiene.chronicDriftCount + ' · 遗留过期 ' + hygiene.retiredStaleCount;
        add(summary, 'span', '', badgeText);
        details.appendChild(summary);
        const body = make('div', 'ic-hygiene-body');
        add(body, 'p', 'section-note', hygiene.summary || '');
        const bucketLabel = { actionable: '优先处置', chronicDrift: '慢性漂移', retiredStale: '历史遗留' };
        if (hygiene.items.length) {
          body.appendChild(
            buildTable(
              '分诊清单',
              ['分类', '规则键', '状态', '累计触发', '降噪建议'],
              hygiene.items.slice(0, 30).map(item => [
                bucketLabel[item.bucket] || item.bucket,
                item.key,
                item.status,
                item.occurrences ? fmt(item.occurrences) : '—',
                item.recommendation,
              ]),
              '当前无异常或噪音项',
            ),
          );
        }
        details.appendChild(body);
        return details;
      }

      function renderIncidentCenterSummary() {
        const root = $('incidentSummary');
        if (!root) return;
        const focusInside = root.querySelector('summary') === document.activeElement;
        root.replaceChildren();
        const hygienePanel = !opsTenantMode ? renderIncidentSignalHygiene() : null;
        if (icSummary && ['pending', 'processing', 'closed', 'criticalActive', 'warningActive'].every(f => incidentSummaryNumber(f) != null)) {
          const analytics = renderIncidentAnalytics();
          root.appendChild(analytics);
          if (hygienePanel) root.appendChild(hygienePanel);
          if (!opsTenantMode) root.appendChild(renderIncidentNoisePreview());
          if (focusInside) analytics.querySelector('summary')?.focus({ preventScroll: true });
          return;
        }
        if (hygienePanel) root.appendChild(hygienePanel);
        if (icSummary || icSummaryError) {
          const note = add(root, 'div', 'notice' + (icSummaryError ? ' error' : ''));
          note.setAttribute('role', icSummaryError ? 'alert' : 'status');
          add(note, 'strong', '', icSummaryError ? '处置概览加载失败' : '处置概览尚未确认');
          if (icSummaryError) add(note, 'div', '', icSummaryError);
          const retry = add(note, 'button', 'btn', '重试统计');
          retry.type = 'button';
          retry.addEventListener('click', loadIncidentCenter);
        }
      }

      async function loadMoreIncidentCenter(button) {
        if (icPageLoading || !icData) return;
        if (icLoadedContext !== incidentCenterContext()) return loadIncidentCenter();
        const pageRevision = ++icPageRevision;
        const context = icLoadedContext;
        const offset = icLoadedOffset;
        const current = () =>
          pageRevision === icPageRevision &&
          context === incidentCenterContext() &&
          state.viewChild === 'center';
        const hadFocus = document.activeElement === button;
        icPageLoading = true;
        icPageError = '';
        button.setAttribute('aria-disabled', 'true');
        button.textContent = '加载中…';
        let firstNewKey;
        try {
          const result = await request(incidentListPath(offset));
          if (!current()) return;
          const merged = new Map(icData.incidents.map(item => [item.key, item]));
          firstNewKey = result.incidents.find(item => !merged.has(item.key))?.key;
          result.incidents.forEach(item => merged.set(item.key, item));
          icData = { incidents: Array.from(merged.values()), total: result.total };
          icLoadedOffset = offset + result.incidents.length;
        } catch (error) {
          if (current()) icPageError = '更多告警加载失败 · ' + friendlyError(error.message);
        } finally {
          if (current()) {
            icPageLoading = false;
            renderIncidentCenter();
            if (hadFocus && document.activeElement === document.body) {
              const list = $('incidentList');
              const newRow = firstNewKey &&
                Array.from(list.querySelectorAll('.ic-row-open')).find(item => item.dataset.incidentKey === firstNewKey);
              (newRow || list.querySelector('.ic-load-more'))?.focus({ preventScroll: true });
            }
          }
        }
      }

      function renderIncidentCenter() {
        if (state.viewChild !== 'center' || !icData) return;
        const root = $('incidentList');
        if (!root) return;
        const incidents = icData.incidents.slice().sort(
          (a, b) => Number(b.severity === 'critical') - Number(a.severity === 'critical') ||
            String(b.firstSeenAt || '').localeCompare(String(a.firstSeenAt || '')),
        );
        root.replaceChildren();
        if (!incidents.length) {
          incidentCenterListState(
            root,
            icState === 'closed'
              ? '近 ' + icDays + ' 天没有符合筛选的已关闭告警'
              : '没有符合筛选的' + (icStageNames[icState] || '进行中') + '告警',
          );
        } else {
          const list = add(root, 'ul', 'ic-queue-list');
          const groupedWarnings = new Map();
          const groupKey = incident => JSON.stringify([/^t\\.([^.]+)\\./.exec(incident.key)?.[1] || '', incident.objectId]);
          if (icState !== 'closed') {
            incidents.forEach(incident => {
              if (incident.severity !== 'warning' || !incident.objectId) return;
              const key = groupKey(incident);
              const group = groupedWarnings.get(key) || [];
              group.push(incident);
              groupedWarnings.set(key, group);
            });
          }

          function renderRow(parent, incident) {
            const row = add(parent, 'li', 'ic-queue-row');
            const main = add(row, 'div', 'ic-row-main');
            const heading = add(main, 'div', 'ic-row-title');
            const open = add(heading, 'button', 'ic-row-open', incident.title || incident.key);
            open.type = 'button';
            open.dataset.incidentKey = incident.key;
            open.addEventListener('click', () => openIncidentDrawer(incident));
            add(heading, 'span', 'incident-chip severity-' + incident.severity, incident.severity === 'critical' ? '严重' : '警告');
            add(heading, 'span', 'ic-stage ' + incident.stage, incident.status === 'silenced' ? '已静默' : icStageNames[incident.stage] || incident.status);
            if (incident.objectId) add(main, 'span', 'ic-row-object', incident.objectId);
            add(row, 'div', 'ic-row-person', incident.assignee || incident.acknowledgedBy || '未认领');
            const timing = add(row, 'div', 'ic-row-time');
            const occurred = add(timing, incident.firstSeenAt ? 'time' : 'span', '', incident.firstSeenAt ? when(incident.firstSeenAt) : '触发时间未知');
            if (incident.firstSeenAt) occurred.setAttribute('datetime', incident.firstSeenAt);
            if (incident.firstSeenAt) add(timing, 'small', '', icDuration(incident.firstSeenAt, incident.resolvedAt));
          }

          const renderedGroups = new Set();
          incidents.forEach(incident => {
            const key = groupKey(incident);
            const group = incident.severity === 'warning' && groupedWarnings.get(key);
            if (!group || group.length < 2) {
              renderRow(list, incident);
              return;
            }
            if (renderedGroups.has(key)) return;
            renderedGroups.add(key);
            const item = add(list, 'li', 'ic-warning-group');
            const details = add(item, 'details', 'detail-sections');
            details.open = icOpenWarningGroups.has(key);
            details.addEventListener('toggle', () => {
              if (!details.isConnected) return;
              if (details.open) icOpenWarningGroups.add(key);
              else icOpenWarningGroups.delete(key);
            });
            const summary = add(details, 'summary', 'detail-summary');
            add(summary, 'strong', '', incident.objectId);
            add(summary, 'span', '', group.length + ' 条警告');
            const nested = add(details, 'ul', 'ic-queue-list');
            group.forEach(warning => renderRow(nested, warning));
          });
        }

        const footer = add(root, 'div', 'ic-list-footer');
        add(
          footer,
          'div',
          'ic-hint',
          (incidents.length < icData.total ? '已显示 ' + incidents.length + ' / ' + icData.total : incidents.length) +
            ' 条' + (icState === 'closed' ? ' · 近 ' + icDays + ' 天' : ''),
        );
        if (icData.total > icLoadedOffset) {
          const more = add(footer, 'button', 'btn ic-load-more', '加载更多告警');
          more.type = 'button';
          more.addEventListener('click', () => loadMoreIncidentCenter(more));
        }
        if (icPageError) add(footer, 'div', 'notice error', icPageError).setAttribute('role', 'alert');
      }

      function openIncidentDrawer(incident, occurrence = null) {
        const shell = ensureAlertDetailDrawer();
        const drawer = shell.firstElementChild;
        const context = incidentCenterContext();
        drawer.replaceChildren();

        const head = add(drawer, 'div', 'drawer-head');
        add(head, 'h2', '', incident.title || incident.key);
        const dismiss = add(head, 'button', 'icon-btn', '✕');
        dismiss.type = 'button';
        dismiss.setAttribute('aria-label', '关闭告警处置');
        dismiss.addEventListener('click', closeAlertDetail);

        const body = add(drawer, 'div', 'drawer-body');
        const status = add(body, 'div', 'alert-detail-status');
        add(status, 'span', 'state-dot ' + (incident.severity === 'critical' ? 'critical' : 'warning'));
        add(status, 'strong', '', incident.status === 'silenced' ? '已静默' : icStageNames[incident.stage] || incident.status);
        if (incident.summary && (typeof appendMetricExplanation!=='function'||!appendMetricExplanation(body,incident,incident.summary))) add(body, 'div', 'check-summary', incident.summary);
        const historical = occurrence?.current === false;
        if (historical) add(body, 'p', 'notice', '历史告警已归档，可查看这次告警的处置记录。');

        const actions = add(body, 'div', 'ic-action-fields');
        if (incident.firstSeenAt) {
          const share = add(actions, 'button', 'btn', '复制本次告警链接');
          share.type = 'button';
          share.addEventListener('click', async () => {
            try {
              await navigator.clipboard.writeText(incidentShareUrl(incident));
              toast('已复制本次告警链接');
            } catch {
              const link = add(actions, 'a', 'btn', '打开可分享链接');
              link.href = incidentShareUrl(incident);
              link.focus?.();
            }
          });
        }

        const definition = state.config?.definitions?.find(item => item.key === incident.key);
        if (definition && (!historical || definition.key === 'gateway-request-quality') && state.config.rules?.[definition.key]) {
          const evidence = add(actions, 'button', 'btn', '查看告警证据');
          evidence.type = 'button';
          evidence.addEventListener('click', () => {
            if (context !== incidentCenterContext()) return;
            openAlertDetail(definition, null, {
              incidentStartedAt: incident.stage !== 'closed' && incident.key !== 'llm-token-budget' ? incident.firstSeenAt : null,
              gatewayOpenedAt: incident.key === 'gateway-request-quality' ? incident.firstSeenAt : undefined,
              returnToIncident: () => { if (context === incidentCenterContext()) openIncidentDrawer(incident, occurrence); },
            });
          });
        }

        let busy = false;
        const current = () =>
          context === incidentCenterContext() &&
          state.viewChild === 'center' &&
          body.isConnected &&
          shell.classList.contains('open');
        const message = make('div', 'ic-action-message');
        message.setAttribute('role', 'status');

        async function submit(button, payload, input) {
          if (busy || !current()) return;
          button.parentNode.appendChild(message);
          message.classList.remove('error');
          busy = true;
          button.setAttribute('aria-disabled', 'true');
          message.textContent = '';
          const textAtSubmission = input?.value;
          try {
            await request(
              '/api/ops/observability/incidents/' + encodeURIComponent(incident.key) + '/actions' + adminTenantQuery().replace(/^&/, '?'),
              { method: 'POST', body: JSON.stringify({ ...payload, openedAt: incident.firstSeenAt }) },
            );
            if (payload.action === 'note') {
              if (current()) {
                if (input.value === textAtSubmission) input.value = '';
                message.textContent = '备注已保存';
                if (records?.open) loadTimeline();
                if (trail?.open) loadTrail();
              }
            } else {
              if (current()) {
                closeAlertDetail();
                toast('处置已更新');
              }
              if (context === incidentCenterContext() && state.viewChild === 'center') await loadIncidentCenter();
            }
          } catch (error) {
            if (current()) {
              const titles = {
                note: '备注保存失败', close: '结案失败', acknowledge: '认领失败',
                silence: '静默失败', reopen: '重新打开失败', assign: '指派失败',
              };
              const reason = error.message === 'invalid_incident_transition'
                ? '事故状态已变化，该操作当前不可用，请返回队列重新打开'
                : error.status === 409
                ? '告警已更新，请返回队列重新打开'
                : error.message === 'incident_assignee_unavailable'
                  ? '该成员不在当前团队名单中'
                  : friendlyError(error.message);
              message.classList.add('error');
              message.textContent = titles[payload.action] + ' · ' + (reason === '操作失败，请稍后重试' ? '请稍后重试' : reason);
            }
          } finally {
            busy = false;
            button.removeAttribute('aria-disabled');
          }
        }

        const canWrite = !historical && !opsTenantMode && !opsTenantToken && Boolean(incident.firstSeenAt);
        const canAct = action => canWrite && icLifecycleCan(action, incident.status);
        if (canAct('acknowledge')) {
          const claim = add(actions, 'button', 'btn primary', '认领');
          claim.type = 'button';
          claim.addEventListener('click', () => submit(claim, { action: 'acknowledge' }));
        }
        if (canAct('reopen')) {
          const reopen = add(actions, 'button', 'btn', '重新打开');
          reopen.type = 'button';
          reopen.addEventListener('click', () => submit(reopen, { action: 'reopen' }));
        }

        const facts = add(body, 'div', 'alert-detail-grid');
        [
          ['规则标识', incident.key],
          ['告警对象', incident.objectId],
          ['负责人', incident.assignee || incident.acknowledgedBy || '未认领'],
          ['触发时间', incident.firstSeenAt && when(incident.firstSeenAt)],
          ['最近发生', incident.lastSeenAt && when(incident.lastSeenAt)],
          ['持续时长', icDuration(incident.firstSeenAt, incident.resolvedAt)],
          ['发生次数', incident.occurrences == null ? null : incident.occurrences + ' 次'],
          ['静默至', incident.silenceUntil && when(incident.silenceUntil)],
        ].forEach(([label, value]) => {
          if (!value) return;
          const cell = add(facts, 'div', 'alert-detail-cell');
          add(cell, 'span', '', label);
          add(cell, 'strong', '', value);
        });
        if (incident.resolutionNote) add(body, 'p', 'check-summary', incident.resolutionNote);

        // 转移表允许对已结案事故再次 close（更新解决方案），但已关闭态沿用只提供「重新打开」的交互。
        const canResolve = canAct('close') && incident.stage !== 'closed';
        if (canAct('assign') || canAct('silence') || canResolve) {
          const id = obsAuthState.me?.user?.id;
          const tenant = obsActiveTenant();
          if (canAct('assign') && id) {
            const assign = add(body, 'details', 'alert-detail-disclosure');
            add(assign, 'summary', '', '指派负责人');
            const self = add(assign, 'button', 'btn', '指派给我');
            self.type = 'button';
            self.addEventListener('click', () => submit(self, { action: 'assign', assigneeId: id }));
            if (tenant) {
              const memberTools = add(assign, 'div', 'ic-action-fields');
              const memberLabel = add(memberTools, 'label', '', '团队成员');
              const members = add(memberLabel, 'select');
              members.setAttribute('aria-label', '团队成员');
              members.disabled = true;
              const transfer = add(memberTools, 'button', 'btn', '确认指派');
              transfer.type = 'button';
              transfer.disabled = true;
              transfer.addEventListener('click', () => {
                if (members.value) submit(transfer, { action: 'assign', assigneeId: members.value });
              });
              members.addEventListener('change', () => { transfer.disabled = !members.value; });
              let rosterState = 'idle';
              assign.addEventListener('toggle', async () => {
                if (!assign.open || rosterState !== 'idle') return;
                rosterState = 'loading';
                members.replaceChildren(new Option('正在读取成员…', ''));
                try {
                  const data = await request('/api/ops/observability/tenants/' + encodeURIComponent(tenant) + '/members');
                  if (!current()) return;
                  rosterState = 'loaded';
                  members.replaceChildren(new Option('选择团队成员', ''));
                  data.members.forEach(member => members.appendChild(new Option(member.displayName || member.ssoUserId, member.ssoUserId)));
                  members.disabled = data.members.length === 0;
                  if (members.disabled) members.replaceChildren(new Option('暂无可指派成员', ''));
                } catch {
                  if (current()) {
                    rosterState = 'idle';
                    members.replaceChildren(new Option('成员读取失败，收起后重试', ''));
                  }
                }
              });
            }
          }

          if (canAct('silence')) {
            const silence = add(body, 'details', 'alert-detail-disclosure');
            add(silence, 'summary', '', '静默告警');
            const silenceActions = add(silence, 'div', 'ic-action-fields');
            [['30 分钟', 30], ['2 小时', 120], ['6 小时', 360]].forEach(([label, minutes]) => {
              const button = add(silenceActions, 'button', 'btn', label);
              button.type = 'button';
              button.addEventListener('click', () => submit(button, { action: 'silence', minutes, reason: '人工静默观察' }));
            });
          }

          if (canResolve) {
            const resolution = add(body, 'details', 'alert-detail-disclosure');
            add(resolution, 'summary', '', '结案');
            const label = add(resolution, 'label', '', '解决方案');
            const input = add(label, 'textarea', 'ic-resolution');
            input.id = 'incidentResolution';
            input.maxLength = 500;
            const close = add(resolution, 'button', 'btn', '确认结案');
            close.type = 'button';
            close.addEventListener('click', () => {
              const reason = input.value.trim();
              if (reason.length < 2) {
                toast('请填写解决方案，至少 2 个字符', false);
                input.focus();
                return;
              }
              submit(close, { action: 'close', reason }, input);
            });
          }
        }

        if (canAct('note')) {
          const notes = add(body, 'details', 'alert-detail-disclosure');
          add(notes, 'summary', '', '添加备注');
          const row = add(notes, 'div', 'ic-action-fields');
          const input = add(row, 'input');
          input.type = 'text';
          input.maxLength = 500;
          input.setAttribute('aria-label', '处置备注');
          const save = add(row, 'button', 'btn', '保存备注');
          save.type = 'button';
          save.addEventListener('click', () => {
            const reason = input.value.trim();
            if (reason.length < 2) {
              toast('备注至少 2 个字符', false);
              input.focus();
              return;
            }
            submit(save, { action: 'note', reason }, input);
          });
        }

        const records = incident.firstSeenAt ? add(body, 'details', 'alert-detail-disclosure') : null;
        let timeline = occurrence?.timeline || [];
        let nextBefore = occurrence?.nextBefore || null;
        let timelineLoaded = Boolean(occurrence);
        let timelineRevision = 0;
        const timelineRoot = records ? make('div', 'ic-timeline') : null;

        function renderTimeline() {
          timelineRoot.replaceChildren();
          timelineRoot.appendChild(
            buildTable(
              '处置时间线',
              ['时间', '动作', '操作人', '摘要'],
              timeline.map(item => [when(item.occurredAt), incidentActionLabel(item.action), item.actor, item.summary]),
              '本次告警暂无处置记录',
            ),
          );
          if (nextBefore) {
            const next = add(timelineRoot, 'button', 'btn', '加载更早记录');
            next.type = 'button';
            next.addEventListener('click', () => loadTimeline(nextBefore));
          }
        }

        async function loadTimeline(before = null) {
          if (!timelineRoot || !current()) return;
          const revision = ++timelineRevision;
          if (timelineLoaded) renderTimeline();
          else timelineRoot.replaceChildren();
          timelineRoot.querySelectorAll('button').forEach(button => { button.disabled = true; });
          const notice = add(timelineRoot, 'div', 'load-state', '正在读取处置记录…');
          notice.setAttribute('role', 'status');
          try {
            const result = await request(incidentOccurrencePath(incident.key, incident.firstSeenAt, before));
            if (revision !== timelineRevision || !current()) return;
            timeline = before ? timeline.concat(result.timeline) : result.timeline;
            nextBefore = result.nextBefore;
            timelineLoaded = true;
            renderTimeline();
          } catch (error) {
            if (revision !== timelineRevision || !current()) return;
            notice.setAttribute('role', 'alert');
            notice.textContent = error.status === 404 ? '本次告警记录不可用。' : '处置记录读取失败。';
            if (error.status !== 404) {
              const retry = add(notice, 'button', 'btn', '重试');
              retry.type = 'button';
              retry.addEventListener('click', () => loadTimeline(before));
            }
          }
        }

        if (records) {
          add(records, 'summary', '', '处置时间线');
          records.appendChild(timelineRoot);
          if (timelineLoaded) renderTimeline();
          records.addEventListener('toggle', () => { if (records.open && !timelineLoaded) loadTimeline(); });
        }

        // 处置留痕：服务端哈希链的可读投影，与处置时间线（活动记录）并列；按规则键读取，覆盖该事故的全部发生。
        const trail = add(body, 'details', 'alert-detail-disclosure ic-trail');
        add(trail, 'summary', '', '处置留痕');
        const trailRoot = add(trail, 'div', 'ic-trail-root');
        let trailLoaded = false;
        let trailRevision = 0;

        function renderTrail(data) {
          trailRoot.replaceChildren();
          const verification = data.verification || {};
          const items = Array.isArray(data.records) ? data.records : [];
          const intact = verification.ok === true;
          const failureName = verification.failure ? icTrailFailureNames.get(verification.failure) : '';
          const badge = add(trailRoot, 'div', 'ic-trail-verification ' + (intact ? 'ok' : 'broken'), intact
            ? '哈希链完整 · ' + items.length + ' 条记录'
            : '哈希链自第 ' + (verification.brokenAt || items.length || 1) + ' 条起断裂' + (failureName ? ' · ' + failureName : ''));
          badge.setAttribute('role', intact ? 'status' : 'alert');
          trailRoot.appendChild(
            buildTable(
              '处置留痕',
              ['时间', '动作', '操作人', '详情', '哈希'],
              items.map(item => [
                when(item.at),
                icLifecycleActionLabel(item.action),
                icTrailActorLabel(item.actor),
                item.detail,
                String(item.hash || '').slice(0, 12) || '—',
              ]),
              intact ? '暂无处置留痕' : '没有可展示的留痕记录',
            ),
          );
        }

        async function loadTrail() {
          if (!current()) return;
          const revision = ++trailRevision;
          trailRoot.replaceChildren();
          const notice = add(trailRoot, 'div', 'load-state', '正在读取处置留痕…');
          notice.setAttribute('role', 'status');
          try {
            const data = await request(
              '/api/ops/observability/incidents/' + encodeURIComponent(incident.key) + '/trail' + adminTenantQuery().replace(/^&/, '?'),
            );
            if (revision !== trailRevision || !current()) return;
            trailLoaded = true;
            renderTrail(data);
          } catch (error) {
            if (revision !== trailRevision || !current()) return;
            notice.setAttribute('role', 'alert');
            notice.textContent = error.status === 404 ? '处置留痕不可用。' : '处置留痕读取失败。';
            if (error.status !== 404) {
              const retry = add(notice, 'button', 'btn', '重试');
              retry.type = 'button';
              retry.addEventListener('click', () => loadTrail());
            }
          }
        }

        trail.addEventListener('toggle', () => { if (trail.open && !trailLoaded) loadTrail(); });
        showAlertDetailDrawer(shell, dismiss);
      }
`;
