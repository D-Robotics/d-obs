/**
 * 工作台路由、视图元数据、状态容器、基础 DOM 工具与导航同步脚本模块。
 * 由 observability-page-script-a.ts 统一装配，保持完整前端运行语义不变。
 */
export const OPS_OBSERVABILITY_ROUTING_SCRIPT = `
      // Canonical views are listed first; legacy names remain parseable so old
      // bookmarks (#rules/#database/#session-traces) open the corresponding
      // accordion in the unified workbench instead of falling back to a blank tab.
      const viewNames = [
        'overview', 'service-levels', 'operator-metrics', 'signals', 'devices',
        'data-health', 'database', 'skill-loop', 'evolution', 'investigate',
        'alerts', 'traces', 'gateway', 'platform', 'tenants',
      ];
      const overviewScopedViews = ['overview', 'traces'];

      // 平铺视图已拆成「视图 / 子模块」两级路由：alias 指向 [视图, 默认子模块]，
      // 旧 hash（#model-pool、#metrics…）继续可达并被规范化为层级地址。
      const viewAliases = {
        metrics: ['alerts', 'metrics'],
        rules: ['alerts', 'rules'],
        channels: ['alerts', 'channels'],
        strategies: ['alerts', 'strategies'],
        silence: ['alerts', 'silence'],
        accounts: ['platform', 'accounts'],
        objects: ['alerts', 'objects'],
        object: ['alerts', 'objects'],
        'alert-objects': ['alerts', 'objects'],
        growth: ['operator-metrics'],
        'agent-traces': ['traces', 'runs'],
        'session-traces': ['traces', 'session'],
        'model-pool': ['gateway', 'model-pool'],
        'platform/model-pool': ['gateway', 'model-pool'],
        settings: ['platform', 'general'],
        'platform-settings': ['platform', 'general'],
        'skill-flywheel': ['skill-loop'],
        'skill-governance': ['skill-loop'],
        learning: ['skill-loop'],
        skills: ['skill-loop'],
        postgres: ['database'],
        postgresql: ['database'],
      };

      // 每个拆分视图的子模块清单；首项是该视图裸 hash（#alerts 等）的默认落地页。
      const viewModuleChildren = {
        gateway: ['overview', 'model-pool'],
        platform: ['general', 'probing', 'logs', 'heal', 'accounts'],
        alerts: ['center', 'rules', 'strategies', 'metrics', 'objects', 'channels', 'silence'],
        signals: ['metrics', 'logs', 'promql', 'panels', 'quality', 'catalog', 'tokens'],
        traces: ['runs', 'session'],
        devices: ['list', 'logs', 'register'],
        tenants: ['list', 'create'],
      };

      // 侧栏高亮回退：同一视图容器上的多个侧栏按钮按子模块区分；值与 data-view 一致。
      const moduleNavKey = {
        'gateway/overview': 'gateway',
        'gateway/model-pool': 'gateway',
        'platform/general': 'platform',
        'platform/probing': 'platform',
        'platform/logs': 'platform',
        'platform/heal': 'platform',
        'platform/accounts': 'platform',
        'signals/metrics': 'signals',
        'signals/logs': 'signals',
        'signals/promql': 'signals',
        'signals/catalog': 'signals',
        'signals/tokens': 'signals',
        'traces/runs': 'traces',
        'traces/session': 'traces',
        'devices/list': 'devices',
        'devices/logs': 'devices',
        'devices/register': 'devices',
        'tenants/list': 'tenants',
        'tenants/create': 'tenants',
        'alerts/metrics': 'alerts/rules',
        'alerts/objects': 'alerts/rules',
      };

      function resolveViewRequest(requested) {
        const requestText = String(requested || 'overview');
        const boundary = requestText.indexOf('?');
        const raw = boundary < 0 ? requestText : requestText.slice(0, boundary);
        const parts = raw.split('/');
        const head = parts[0];
        const rest = parts.slice(1).join('/');
        const alias = viewAliases[raw] || viewAliases[head];
        const name = Array.isArray(alias) ? alias[0] : head;
        const children = viewModuleChildren[name];
        let child = Array.isArray(alias) && alias[1] ? alias[1] : '';
        if (rest && children && children.includes(rest)) child = rest;
        if (!child && children) child = children[0];
        const source = child ? name + '/' + child : head;
        const view = { name, child, source };

        if (boundary >= 0 && source === raw && (source === 'alerts/center' || source === 'alerts/objects')) {
          const input = new URLSearchParams(requestText.slice(boundary + 1));
          const safe = new URLSearchParams();
          for (const key of source === 'alerts/center' ? ['incident', 'opened'] : ['object']) {
            const value = input.get(key);
            if (value && value.length <= 240) safe.set(key, value);
          }
          if (safe.size) view.context = '?' + safe.toString();
        } else if (boundary >= 0 && source === raw) {
          const input = new URLSearchParams(requestText.slice(boundary + 1));
          const safe = new URLSearchParams();
          if (source === 'alerts/strategies') {
            const sid = String(input.get('strategy') || '').trim();
            if (sid && sid.length <= 120) safe.set('strategy', sid);
          } else if (source === 'signals/promql') {
            const query = String(input.get('query') || '').trim();
            const minutes = String(input.get('minutes') || '').trim();
            if (query && query.length <= 1500) safe.set('query', query);
            if (['60', '240', '1440', '10080'].includes(minutes)) safe.set('minutes', minutes);
          } else if (source === 'signals/metrics') {
            const metric = String(input.get('metric') || '').trim();
            const minutes = String(input.get('minutes') || '').trim();
            const ssoUser = String(input.get('ssoUser') || '').trim();
            if (metric && metric.length <= 160) safe.set('metric', metric);
            if (['60', '240', '1440', '10080'].includes(minutes)) safe.set('minutes', minutes);
            if (ssoUser && ssoUser.length <= 120) safe.set('ssoUser', ssoUser);
          } else if (source === 'signals/logs') {
            const service = String(input.get('service') || '').trim();
            const owner = String(input.get('owner') || '').trim();
            const severity = String(input.get('severity') || '').trim();
            const minutes = String(input.get('minutes') || '').trim();
            if (service && service.length <= 120) safe.set('service', service);
            if (owner && owner.length <= 120) safe.set('owner', owner);
            if (['1', '9', '13', '17'].includes(severity)) safe.set('severity', severity);
            if (['60', '240', '1440'].includes(minutes)) safe.set('minutes', minutes);
          }
          if (safe.size) view.context = '?' + safe.toString();
        }
        return view;
      }

      const state = {
        overview: null, overviewHours: 24, config: null, remediation: null, actions: null,
        learning: null, operatorMetrics: null, modelPool: null, objects: null,
        objectSelection: null, objectDetail: null, objectDetailLoading: false,
        objectSearch: '', objectTeam: 'all', objectOwnerTeam: 'all', objectLabel: 'all',
        objectType: 'all', objectArchived: 'all',
        database: null, databaseHours: 24, databaseLoading: false, databaseLoadedAt: 0,
        databaseTableSelection: null, databaseTableDetail: null, databaseTablePage: 1,
        databaseTableLoading: false, databaseTableSortColumn: '', databaseTableSortDirection: 'asc',
        traceEnvironment: null, traceOutcome: null,
        investigationOverview: null, investigationOutcome: null, investigationQuery: '',
        pendingRemediate: null, pendingAlertDetail: null, pendingAlertEvidenceAt: null, pendingStrategyId: null,
        view: 'overview', viewSource: 'overview', domain: 'cloud',
        category: 'all', statusFilter: 'all', search: '',
        editingKey: null, editorDirty: false, editorReturnFocus: null,
        templateEditing: false, accessRendered: false,
      };

      const viewMeta = {
        overview: ['可观测中心 / 总览', '生产可观测与告警', '先判断生产影响，再处理事故、维护告警，最后下钻到链路证据。'],
        gateway: ['可观测中心 / 网关', '网关', ''],
        platform: ['可观测中心 / 平台配置', '平台配置', '真实业务拨测、日志签名、自愈策略与全局设置。'],
        investigate: ['可观测中心 / 事故调查', '事故调查', '关联异常趋势、代表证据与影响范围，形成可复核的根因假设。'],
        alerts: ['可观测中心 / 告警策略', '告警策略', '管理指标、日志与拨测规则，验证阈值并安全配置通知。'],
        traces: ['可观测中心 / 链路追踪', '链路追踪', '从原生 Trace 与会话链路定位慢请求、失败步骤和模型路由。'],
        'operator-metrics': ['可观测中心 / 用户增长与活跃', '用户增长与活跃', '先看新增用户与活跃趋势，再核对对话、运行量和模型消耗。'],
        'data-health': ['可观测中心 / 数据健康', '数据健康', '检查关键业务数据是否持续入库，并核对数量、趋势与最近写入。'],
        database: ['可观测中心 / 数据库', '数据库', '从表目录和关系图下钻，并通过脱敏只读查询获取证据。'],
        'skill-loop': ['可观测中心 / 学习与进化', 'Skill 数据闭环', '把埋点采集、运行反馈、候选审核和发布回流放在同一条可追溯链路。'],
        evolution: ['可观测中心 / 学习与进化', '每日自我进化', '查看证据聚合、质量闸门和可审核候选；候选不会自动上线。'],
        metrics: ['可观测中心 / 告警策略', '指标与数据源', '核对系统指标的数据源、状态和阈值。'],
        rules: ['可观测中心 / 告警策略', '告警策略', '按指标、日志和拨测筛选，完成数据源到通知的策略闭环。'],
        channels: ['可观测中心 / 通知模板', '通知模板', '先确认投递状态，再按需编辑降噪策略与渠道凭据。'],
        'agent-traces': ['可观测中心 / 链路追踪', '链路追踪', '从运行、模型、工具和关联证据定位单次 Agent / 会话问题。'],
        'session-traces': ['可观测中心 / 链路追踪', '会话 Trace', '按会话重放用户到 Agent 的完整链路。'],
        'model-pool': ['可观测中心 / 模型池', '模型路由池', '查看模型健康与路由配置。'],
        settings: ['可观测中心 / 系统设置', '系统配置', '配置评估器、Canary 真实业务拨测和日志签名。'],
        'service-levels': ['可观测中心 / SLO', 'SLO 与错误预算', '用 SLO 和错误预算衡量用户可感知的可靠性。'],
        signals: ['可观测中心 / 观测查询', '观测查询', '查询 OTLP 落库的指标与日志，把常用查询保存为自定义面板。'],
        devices: ['可观测中心 / 边缘设备', '边缘设备', '查看设备状态，通过 SSH 采集端侧运行日志。'],
        'platform/accounts': ['可观测中心 / 平台配置 · 账号行为', '账号行为视角', '按 SSO 账号聚合 Agent Run、会话用量、配置变更、事故处置与事件流水（只读审计）。'],
        'platform/model-pool': ['可观测中心 / 系统配置 · 模型池', '模型路由池', '查看模型池目标健康、路由优先级与网关容量。'],
        'platform/general': ['可观测中心 / 平台配置 · 评估器', '平台配置 · 评估器', '所有规则每分钟独立评估；配置全局开关与环境标签。'],
        'platform/probing': ['可观测中心 / 系统配置 · 业务拨测', '真实业务拨测', 'Canary 账号执行真实登录、AI 对话与只读工具调用。'],
        'platform/logs': ['可观测中心 / 系统配置 · 日志签名', '日志错误签名', '固定文本匹配识别日志错误；原始日志不会进入通知。'],
        'platform/heal': ['可观测中心 / 系统配置 · 自愈策略', '自愈策略', '自动自愈按首个匹配剧本执行；未开启时可手动一键自愈。'],
        'alerts/rules': ['可观测中心 / 告警策略 · 策略', '告警策略', '按指标、日志和拨测筛选，完成数据源到通知的策略闭环。'],
        'alerts/strategies': ['可观测中心 / 自定义策略', '自定义策略', '面向租户与平台的 PromQL 阈值策略：规则行一对多，持续时长判定触发与恢复。'],
        'alerts/silence': ['可观测中心 / 告警屏蔽', '告警屏蔽', '计划内维护的屏蔽窗口：屏蔽期间事故照常记录、通知暂停，结束后自动补发。'],
        'alerts/center': ['可观测中心 / 告警中心', '告警中心', '待认领、处理中与已关闭的处置队列，用 MTTA / MTTR 衡量响应效率。'],
        'alerts/metrics': ['可观测中心 / 告警策略 · 数据源', '指标与数据源', '核对系统指标的数据源、状态和阈值。'],
        'alerts/objects': ['可观测中心 / 告警策略 · 对象', '告警对象', '对象注册表与选择入口，查看最近 run、标签与归属。'],
        'alerts/channels': ['可观测中心 / 告警策略 · 通知', '通知模板', '先确认投递状态，再按需编辑降噪策略与渠道凭据。'],
        'signals/metrics': ['可观测中心 / 观测查询 · 指标', '指标查询', '查询 OTLP metrics 落库后的时序数据。'],
        'signals/logs': ['可观测中心 / 观测查询 · 日志', '日志查询', '按服务与级别检索 OTLP logs 落库后的低敏感字段。'],
        'signals/panels': ['可观测中心 / 观测查询 · 看板', '自定义看板', '把常用指标放在一起，按需查看详细趋势。'],
        'signals/quality': ['可观测中心 / 观测查询 · 质量', '质量与反馈', 'run 级评分与用户反馈的按天趋势。'],
        'signals/catalog': ['可观测中心 / 观测查询 · 字典', '指标字典', '有哪些指标、什么含义、怎么查；点指标名自动填入查询。'],
        'signals/tokens': ['可观测中心 / 观测查询 · 接入凭据', '生态接入凭据', '按人/服务/租户签发 OTLP 上报凭据；身份只在凭据层，遥测零 PII。'],
        'signals/promql': ['可观测中心 / 观测查询 · PromQL', 'PromQL 查询', '直接执行 PromQL 查询 Prometheus 深度历史；平台内 OTLP 序列请用指标查询。'],
        'traces/runs': ['可观测中心 / 链路追踪 · 运行', '链路追踪', '从运行、模型、工具和关联证据定位单次 Agent / 会话问题。'],
        'traces/session': ['可观测中心 / 链路追踪 · 会话', '会话 Trace', '按会话串联多次运行，展开运行查看调用证据。'],
        'devices/list': ['可观测中心 / 边缘设备 · 清单', '设备清单', '查看设备在线状态、最近心跳与板级指标。'],
        'devices/logs': ['可观测中心 / 边缘设备 · 日志', 'RDK 日志调查', '平台通过 SSH 实时采集端侧日志，支持筛选、停止和导出。'],
        'devices/register': ['可观测中心 / 边缘设备 · 注册', '注册设备', '签发设备 token 并部署 edge-agent。'],
        'tenants/list': ['可观测中心 / 租户管理 · 列表', '租户列表', '查看租户状态、最近上报时间与凭据操作。'],
        'tenants/create': ['可观测中心 / 租户管理 · 创建', '创建租户', '为新团队创建租户并签发探针 token。'],
      };

      const categoryNames = { metric: '指标', log: '日志', probe: '拨测' };
      const statusNames = {
        healthy: '正常', observing: 'Pending', warning: '告警', critical: '严重',
        stale: '数据过期', disabled: '已停用', open: '进行中', acknowledged: '已确认',
        silenced: '已静默', resolved: '已恢复', running: '运行中',
        no_candidate: '暂无候选', candidate_ready: '待审核', rejected: '已拒绝',
        blocked: '已阻塞', error: '失败', never: '未运行',
      };
      const severityNames = { critical: '严重', warning: '警告' };
      // 事件结果标签（event-ingest 契约：ok | error | rejected | degraded）。
      const outcomeNames = { ok: '成功', error: '失败', rejected: '被拒', degraded: '降级' };
      const fieldNames = {
        windowMinutes: '查询窗口（分钟）',
        minSamples: '最少样本数',
        threshold: '告警阈值',
        criticalThreshold: '严重阈值',
        ratePercent: '失败率阈值（%）',
        openAfter: 'Pending 连续评估次数',
        resolveAfter: '连续恢复次数',
      };

      const make = (tag, cls, value) => {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (value !== undefined && value !== null) node.textContent = String(value);
        return node;
      };
      const add = (parent, tag, cls, value) => {
        const node = make(tag, cls, value);
        parent.appendChild(node);
        return node;
      };
      const fmt = value => Number(value || 0).toLocaleString();
      const pct = value => value == null ? '—' : (Number(value) * 100).toFixed(1) + '%';
      const when = value => {
        if (!value) return '—';
        const date = new Date(value);
        return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '—';
      };
`;
