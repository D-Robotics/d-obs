# 地听（d-obs）— RDK 可观测平台

项目许可证、贡献流程和适配层边界见 [docs/open-source.md](./docs/open-source.md)；贡献规范见
[CONTRIBUTING.md](./CONTRIBUTING.md)，安全问题见 [SECURITY.md](./SECURITY.md)。当前产品评分口径
见 [docs/scorecard.md](./docs/scorecard.md)；内部生产质量评分与产品化评分分开记录。

面向 D-Robotics 生产环境的独立可观测平台：**Web 服务与告警 worker 两个进程**提供运营工作台（Web UI）、
告警评估与投递、链路追踪、运营指标、数据库只读资产与模型池控制面，可独立部署、
独立扩缩容、独立演进。与业务站点的耦合只通过 HTTP 端点、版本化 contract 和共享数据库，
不依赖任何业务站点的 composition root。

运行要求：Node.js 22 或更高版本；生产环境使用 PostgreSQL 持久化状态，Prometheus/
Grafana、VictoriaMetrics 和外部探针按部署规模选配。未配置数据库时服务仍可启动，
但只提供无状态或降级能力。

## 文档导航

- [产品文档](./docs/product-document.md)：定位、核心场景和验收标准
- [数据闭环中心](./docs/data-center.md)：云端与终端采集、数据资产、固定数据集版本、视觉实验纳管和改善验收
- [部署手册](./docs/deploy.md)：发布、反代、Grafana 和生产配置
- [运维手册](./docs/operations.md)：API、告警规则、行动环和排障
- [接入指南](./docs/onboarding.md)：新服务器 / 新应用 / 边缘设备 / 租户拨测的路径选择与步骤
- [SSH 端侧日志](./docs/ssh-log-collection.md)：通过平台后端读取 RDK 运行日志、实时查看与导出
- [RDK 日志调查](./docs/rdk-log-investigation.md)：版本模板、多源复现、带引用 AI 分析与 Agent MCP 原子能力
- [AI 原生接入](./docs/ecosystem.md)：OTLP、边缘设备、MCP 和评估接口
- [机器人技能契约与 Episode](./docs/robot-episode.md)：技能契约登记、Episode 执行回执、失败分类与 sim/real 汇总
- [可编辑业务看板](./docs/editable-dashboards.md)：PromQL、业务变量、运营共享、Grafana JSON 与通用 OpenTelemetry Collector
- [租户接入](./docs/tenant-onboarding.md)：自助注册、探针和数据隔离
- [容量验收](./docs/capacity.md)：OTLP 压测门槛与扩容触发器
- [架构边界](./docs/decisions/D-010-observability-domain-boundary.md)：与业务站点的依赖约束
- [开源与贡献](./docs/open-source.md) · [贡献规范](./CONTRIBUTING.md) · [安全策略](./SECURITY.md)

## 平台总览

d-obs 由 **Web 服务**（运营工作台、公开状态页、OTLP/公共 API 接入）与**告警 worker**
（规则评估、通知投递、升级链、自愈、行动后置验证）两个进程组成，共享同一个
PostgreSQL；与业务站点只通过 HTTP 端点、版本化 contract 和共享数据库耦合。

```mermaid
flowchart LR
    subgraph observed["被观测对象"]
        services["业务服务 / 网关 / 日志"]
        aiapp["AI 应用（OTLP SDK / Phoenix / Langfuse）"]
        edges["RDK 边缘设备（edge-agent）"]
        probe["外部拨测探针"]
    end

    subgraph dobs["d-obs 进程组"]
        web["Web 服务<br/>运营工作台 · 公开状态页<br/>OTLP/HTTP · OTLP/gRPC · /metrics"]
        worker["告警 Worker<br/>规则评估 · 通知投递 · 升级链<br/>自愈剧本 · 行动后置验证"]
    end

    pg[("PostgreSQL<br/>检查 · 事故 · 审计 · 租户 · 信号投影")]
    gateway["模型网关 admin API"]
    grafana["Prometheus / Grafana（选配）"]

    subgraph channels["通知渠道"]
        feishu["飞书"]
        dingtalk["钉钉"]
        wecom["企业微信"]
        slack["Slack"]
        telegram["Telegram"]
        webhook["通用 Webhook"]
    end

    watchdog["异机看门狗 obs-self-probe"]

    services -->|"健康 / 日志 / 拨测信号"| web
    probe -->|"/api/health/external-probe-report"| web
    aiapp -->|"/v1/traces · /v1/metrics · /v1/logs"| web
    edges -->|"heartbeat · /edge-metrics"| web
    web --> pg
    worker -->|"每 60 秒评估"| pg
    web <-->|"目标健康 · 路由 · 探测"| gateway
    worker --> channels
    web --- grafana
    watchdog -->|"/status · /ops-observability 探测"| web
    watchdog -.->|"宕机告警旁路（不经过 d-obs）"| channels
```

运营工作台为服务端渲染单页，亮 / 暗双主题；⌘K 唤起命令面板，移动端底部 tab 导航。

**当前态势** — 进行中告警、SLO 错误预算与待办行动集中在首屏：

![运营工作台 · 当前态势](docs/images/workbench-overview.png)

**告警中心** — 待认领处置队列、MTTA / MTTR、级别与状态分布、按日告警趋势：

![告警中心](docs/images/alert-center.png)

**告警对象** — 对象作为一等实体贯通规则、事故、通知与观测数据，OTLP resource 自动登记：

![告警对象](docs/images/alert-objects.png)

**模型路由池** — 网关目标健康与容量、路由优先级（fallback 顺序 + 权重）拓扑：

![模型路由池](docs/images/model-pool.png)

## 能力总览

| 能力 | 入口 | 说明 |
| --- | --- | --- |
| **运营工作台** | `GET /ops-observability` | 单页工作台（服务端渲染 HTML，无前端构建）。当前态势、SLO 错误预算、事故调查、告警策略管理、通知模板、链路追踪、运营指标、数据健康、数据库目录、Skill 数据闭环、每日自我进化、系统设置、**模型池**；**亮/暗双主题**（右上角 ◐ 切换，localStorage 持久化，590+ 色板 token 化） |
| **巡检与告警** | worker 进程 | 指标/日志/拨测三类规则，每 60 秒评估，Pending→告警→恢复状态机；**6 渠道投递**（飞书/钉钉/企微/Slack/Telegram/通用 Webhook，含重试、降噪、恢复通知、影子模式）；critical/warning 可分别覆盖投递渠道；**维护窗口**（静默期，事故照常记录不投递，窗口后自动补发）；**值班升级链**（ack 超时自动升级重发，每事故最多 3 次，确认即止） |
| **告警中心与对象注册** | 工作台“告警中心 / 告警对象” | 以对象为一等实体贯通规则、事故、通知和观测数据；自动登记主机、服务、网关、数据库、设备及 OTLP resource；提供级别/状态摘要、按日趋势和对象下钻 |
| **公开状态页** | `GET /status` | 免鉴权只读：worker 存活、检查通过率、进行中事故摘要；输出脱敏（URL/email 占位），无 token/租户/通道泄漏 |
| **机器健康检查** | `GET /healthz` / `GET /readyz` | liveness 不访问数据库；readiness 检查中心库与遥测治理恢复状态，失败返回 503 和结构化原因 |
| **事故管理** | 工作台“事故调查” | 事故工作台、负责人、活动记录、事故副驾（证据化根因假设，本部署为确定性证据引擎） |
| **证据化行动环** | `/api/ops/observability/actions` | 所有变更类操作走“提案→带证据 proof→他人审批→白名单剧本执行→后置验证”闭环；不提供裸执行。行动标记来源（人工/副驾建议）并统计采纳率；worker 周期自动推进 `executing` 行动的后置验证；失败行动可一键重新提案 |
| **自愈** | worker | 白名单剧本（nginx reload 前置校验、重启 alert-worker 等），冷却期 + 双人审批 |
| **链路追踪** | 工作台“链路追踪” | Agent 原生 Trace（Langfuse 公开看板嵌入）+ 运行证据链（`GET /api/ops/observability/runs/:locator`，按 run 下钻模型/工具/审批） |
| **运营指标** | 工作台“运营指标” | 按天 token 消耗（含按模型拆分的用量占比）、新增用户、DAU、对话次数、Agent Run |
| **数据库资产** | 工作台“数据库” | PostgreSQL 运行状态、表目录/关系图、分页预览、整表 CSV 导出 |
| **基础设施看板** | 工作台“Grafana 大盘” / `ops/grafana/` | Prometheus 数据源、主机/边缘设备/OTLP 网关看板；Grafana 通过受保护的反代入口访问 |
| **模型池控制面** | 工作台“模型池” | 3100/3101 网关目标健康（成功率/P95/并发/冷却）、单目标真实探测、无路由引用目标的一键清理、路由优先级（fallback 顺序+权重）、目标替换（先预探测新目标，失败不写入；旧目标存快照可一键回滚；Agent 主路由受保护） |
| **外部拨测接入** | `POST /api/health/external-probe-report` | 异地探针把 DNS/TLS/健康/入口数据回传，计入告警评估 |
| **租户组员与账号登录** | 工作台登录屏 / 租户管理面板 | 主站账号密码登录（SSO 中继），组员按租户获得隔离只读视图，owner 管理组员与角色（[docs/tenant-members.md](./docs/tenant-members.md)） |
| **公共可观测 API** | `/api/ops/observability/*`、`/api/v1/observability/*` | 运营工作台 API 与应用侧 run/trace/feedback/evaluation API；写入可用 Bearer/API key 保护 |
| **AI 原生生态接入** | `/v1/traces` / `/v1/metrics` / `/v1/logs` / OTLP/gRPC / `/metrics` | OTLP/HTTP JSON、HTTP protobuf、标准 OTLP/gRPC（traces/metrics/logs 三信号）、GenAI/OpenInference 语义映射、Phoenix/Langfuse OTLP 兼容入口、Prometheus 抓取；OTLP metrics/logs 落库（默认保留 14 天） |
| **观测查询与自定义面板** | 工作台“观测查询” | 平台内查询 OTLP 落库指标与日志（折线图 + 表格），常用查询可保存为自定义面板卡片，不必跳转外部 UI |
| **边缘设备面** | 工作台“边缘设备” / `POST /api/edge/heartbeat` | RDK 板级设备注册（独立 256-bit token，库内只存哈希）、心跳在线状态、板级指标下钻（CPU/内存/温度/BPU/失败 systemd 单元/核转储）；心跳新鲜度按 `max(上报间隔 × 倍率, 下限)` 判定并支持环境变量调参；`tools/edge-agent.mjs` 支持 HTTPS 强制、弱网本地缓冲、指数退避、抖动、agent 版本和下行命令回执（ping/snapshot/restart-service 等）；`edge-device-offline` 规则按离线时长分级告警；设备样本窗口可导出标准 MCAP（`GET /api/ops/observability/devices/:deviceId/export.mcap`）供 Foxglove/Lichtblick/Rerun 回放 |
| **AI 评估与质量门禁** | `/api/v1/observability/runs/:runId/evaluations` | 把离线/在线评估写回同一个 run，记录 evaluator、dataset、模型/Prompt 版本、阈值和 passed/failed/unrated 状态；只接收低敏感结果字段 |
| **token 成本归因** | 工作台“用户增长” | `studio_model_prices` 单价表（每百万 token），按模型聚合成本（输入/输出/合计），未定价模型优雅降级 |
| **事故副驾模型通道（可选）** | `RDK_COPILOT_MODEL_ENABLED=1` | 启用后副驾先走模型池主路由生成证据约束假设（服务端逐条校验 evidence ref，只读不执行）；失败/未启用回落确定性证据引擎 |

### 证据化行动环

所有变更类操作不提供裸执行，走同一闭环；行动标记来源（人工 / 副驾建议）并统计采纳率，
worker 周期自动推进 `executing` 行动的后置验证，失败行动可一键重新提案：

```mermaid
flowchart LR
    p["提案 pending_approval<br/>附证据 proof · 标记 human / ai-copilot"]
    ap["approved"]
    dj["denied"]
    ex["executing<br/>白名单剧本执行"]
    ok["succeeded"]
    vf["verification_failed"]

    p -->|"他人审批"| ap
    p -->|"拒绝"| dj
    ap --> ex
    ex -->|"后置验证通过"| ok
    ex -->|"后置验证失败"| vf
    vf -->|"重新提案"| p
```

## 快速开始

安装 Node.js 22+ 后：

```bash
npm install
npm run doctor       # 启动前检查 Node、中心库、凭据、TLS 和 Worker 状态目录
npm start
# → [d-obs] observability workbench listening on http://127.0.0.1:47110/ops-observability
```

打开 `http://127.0.0.1:47110/ops-observability`，默认进“当前态势”。
导航：左侧分组（处置与证据 / 数据与资产 / 学习与进化 / 系统配置），模型池在
“系统配置”分组；⌘K / `/` 唤起命令面板；移动端用底部 tab。

AI 应用接入与生态配置见 [docs/ecosystem.md](./docs/ecosystem.md)。平台支持
OpenTelemetry OTLP/HTTP JSON、HTTP protobuf 和可选的标准 OTLP/gRPC receiver；Phoenix、
Langfuse 以及其他支持 OTLP 的 SDK 可以直接上报，平台只保留低敏感 AI 语义字段，不接收
prompt、completion 或工具参数。评估结果和质量门禁的请求示例见该文档的“AI 评估与质量门禁”
小节；默认不保存原始用户内容。

## 被观测对象接入（新服务器 / 新应用 / 边缘设备）

接入口径是**对象自动注册**：接入方按约定上报数据，resource 身份属性
（`device.id` / `robot.id` / `host.name` / `service.name` / `project.id`）自动登记为
告警对象，对象清单无需手工维护。按接入对象选路径：

| 接入对象 | 路径 |
| --- | --- |
| RDK 边缘设备 / 开发板 | 工作台注册设备 + `tools/edge-agent.mjs` 心跳（可 SSH 时一键 `ops/edge-agent/bootstrap.sh`） |
| 一般 Linux 服务器 | node_exporter 进 Prometheus（指标历史）+ OTLP 携带 `host.name`（对象登记） |
| 云端应用 / AI 应用 | OTLP 三信号 `/v1/traces` · `/v1/metrics` · `/v1/logs`（HTTP JSON / protobuf / gRPC，Phoenix/Langfuse 兼容） |
| 只需存活拨测的项目 | `POST /api/ops/tenants/register` 自助注册 + `tenant-probe@<project>.timer` 每分钟拨测 |
| 业务/运维事件埋点 | `POST /api/ops/events` 批量上报（复用探针 token） |

路径选择、逐步操作、告警绑定口径（内置规则绑 `host/self`，新对象专属告警需补
`ALERT_RULE_OBJECT_TARGETS` 映射）与验证清单见 [docs/onboarding.md](./docs/onboarding.md)。

## 已验证的告警状态机（端到端实测）

worker 内部规则的状态转换与升级链：

```mermaid
stateDiagram-v2
    [*] --> healthy: 检查通过
    healthy --> open: 连续 openAfter 轮失败，开事故并通知
    open --> escalated: ack 超时自动升级重发（每事故 ≤3 次，确认即止）
    open --> healthy: 连续 resolveAfter 轮成功，发恢复通知
    escalated --> healthy: 确认或恢复

    note right of open
        external 拨测规则不经过此状态机：
        探针上报 active 即开 critical 事故，恢复上报即 resolved
    end note
```

以下闭环在真实环境驱动过一轮（RL 平台探针 + worker 双进程 + shadow 通知）：

- **worker 内部规则**：连续 2 轮失败（`openAfter=2`）→ incident `open` + 通知落库
  （影子模式 `delivered=false, channel=unconfigured`）→ 连续 2 轮成功
  （`resolveAfter=2`）→ incident `resolved` + 恢复通知记录。
- **external 拨测规则**：探针上报 `active=true` 检查项 → ingest 即刻 `open`
  critical 事故；恢复上报后事故 `resolved`。worker 不参与 external 状态机，
  探针侧自算 ok/active。
- **心跳降级**：external 检查项超过 3 分钟未上报 → 总览上该检查降级为
  critical（“异地拨测心跳超过 3 分钟未上报”）；worker 超 3 分钟未运行 →
  看板顶部 Telemetry 状态变“可能过期”。

### 接入步骤（新环境，已实测）

以下步骤已在真实环境完整验证过（以强化学习平台 sim2real-web 为被观测目标）。

1. **数据面**：建库并初始化 schema：

   ```bash
   createdb d_obs
   psql -h localhost -d d_obs -f tools/init-schema.sql   # 幂等，可重复执行
   export RDK_CHAT_CREDITS_DB_URL='postgres://user@localhost:5432/d_obs'
   ```

   告警状态、事故、审计、外部拨测、run/trace 投影都会自动入库（worker 首轮也会
   自动补齐全部表）。

2. **运营鉴权**（必配，否则所有 API fail-closed）：

   ```bash
   export RDK_CREDITS_ADMIN_TOKEN='<随机长 token>'
   ```

   浏览器 API 调用会带 `x-admin-token`（timing-safe 比对）。不配置该变量时
   token 通道直接关闭（不允许匿名 admin）。

3. **外部探针接入**（把第三方服务的健康状态接进来，以强化学习平台为例）：

   ```bash
   # 生成探针 token（64 hex），并让 d-obs 指向它
   openssl rand -hex 32 > /path/to/external-probe-token
   export RDK_EXTERNAL_PROBE_TOKEN_PATH=/path/to/external-probe-token

   # 上报（RL 平台探针，检查 /healthz 和入口页）
   RDK_RL_PROBE_TARGET=http://127.0.0.1:18102 \
   RDK_RL_PROBE_REPORT_URL=http://127.0.0.1:47110 \
   RDK_RL_PROBE_TOKEN_FILE=/path/to/external-probe-token \
   node tools/rl-platform-probe.mjs
   # → [rl-probe] healthz=ok entry=ok report=202

   # 然后在工作台“告警策略→告警对象”里就能看到 external-health /
   # external-entry-asset 的状态与趋势（active 检查项自动生成事故记录）
   ```

   持续观测：把探针脚本挂到 systemd timer 或 cron（每次一条上报，状态在 d-obs 侧
   持久化并进入告警评估）。改观测目标只需覆盖 `RDK_RL_PROBE_TARGET`。

4. **告警投递**（可选，不配则只评估入库不外发）：在工作台“告警策略→通知模板”里
   配置通知渠道（飞书/钉钉/企微/Slack/Telegram/通用 Webhook）；或用 shadow 模式
   先影子验证。变更期间可在工作台“告警策略→维护窗口”临时静默（事故照常记录，
   窗口结束自动补发）；事故通知无人确认时升级链自动重发（默认 15 分钟超时、
   最多 3 次，`RDK_ALERT_ACK_TIMEOUT_MINUTES` 可调）。

5. **告警 worker**（独立进程，持续评估）：

   ```bash
   npm run worker                # 前台持续运行（每 60s 评估一轮）
   npm run worker:check-config   # 只校验配置
   ```

   独立部署时用 `RDK_ALERT_CONFIG_PATH` 指定配置文件（默认 production 路径
   `/var/lib/rdstudio-alert-worker/config.json`，本地开发 `~/.rdk-studio/alert-config.json`）。

6. **模型池（可选）**：如果模型网关（D-Robotics 模型路由网关）与 d-obs 同机或可达：

   ```bash
   export RDK_GATEWAY_ADMIN_URL='http://127.0.0.1:3100'
   export GATEWAY_ADMIN_KEY='<网关 admin key>'
   ```

   之后工作台“模型池”里的探测/路由/替换才可用；不配则模型池面板只读降级。

### 浏览器打开（独立部署）

**与业务站同源部署时（推荐）：已在业务站登录的账号直接打开工作台即可**——
主站会话 Cookie（`rdk_sso_session`，`Path=/; HttpOnly`）会随请求到达 d-obs，
服务端转发主站 `/api/sso/me` 验证后解析出身份，无需二次输入密码。账号登录
（`/api/ops/auth/login`）也会把主站下发的 `Set-Cookie` 透传回浏览器，使 d-obs
登录同时成为主站登录态。详见 [docs/tenant-members.md](./docs/tenant-members.md)。

免登不可用（跨源/桌面/未配中继）时，仍可用带 token 的入口地址打开工作台：

```text
http://<host>:<port>/ops-observability?ops-token=<RDK_CREDITS_ADMIN_TOKEN 的值>
```

token 会一次性写入 sessionStorage（随后从地址栏移除），后续 API 请求自动带上
`x-admin-token`。注意：行动环（evidence-proof 行动队列）要求 SSO 账号身份且在
`RDK_FLYWHEEL_ADMIN_USER_IDS` 白名单内，admin-token 直连下该模块显示"当前账号没有
运营配置权限"，属预期降级——告警、事故、规则、模型池、数据库面板不受影响。

前端把 403 分成两类：**身份级**（`not_a_member` / `tenant_disabled` —— 组员被移出、
租户被停用）会提示「权限已变化」并重查 `/auth/me`，不清空已渲染内容；**模块级**
（`not_authorized` / `tenant_scope_only` —— 行动域对令牌直连的收敛、租户凭证打平台面）
按原有方式静默降级，不提示、不重查身份——否则每轮轮询都会弹一次误报。新增错误码时
请按这个分类决定是否加入 `OBS_IDENTITY_FORBIDDEN_CODES`。

## 多团队租户（自助接入 + 数据隔离）

一支团队 = 一个租户：自带探针 token（库里只存 sha256 哈希，明文只在创建响应里
出现一次）、独立的 external 检查/事故/通知数据（`tenant_id` 列过滤，检查 key
命名空间化为 `t.<tenantId>.<checkKey>`）、只读的工作台视图。平台管理员
（admin token）看全部租户数据并管理租户生命周期。

### 接入流程（团队自助）

1. 平台管理员在部署环境配置注册 token（不配 = 自助注册关闭，fail-closed）：

   ```bash
   export RDK_TENANT_REGISTRATION_TOKEN='<任意强随机串>'
   ```

2. 团队自助注册租户（一次性拿到探针 token，请立即保存）：

   ```bash
   curl -X POST http://<d-obs-host>:<port>/api/ops/tenants/register \
     -H 'content-type: application/json' \
     -H 'x-registration-token: <注册 token>' \
     -d '{"tenantId":"team-alpha","displayName":"强化学习平台组"}'
   # → {"ok":true,"tenant":{...},"probeToken":"<64-hex>","probe":{...}}
   ```

3. 部署探针（以 `tools/rl-platform-probe.mjs` 为例，租户模式加
   `RDK_RL_PROBE_AS_TENANT=1`，token 文件里放探针 token）：

   ```bash
   RDK_RL_PROBE_TARGET=http://<被观测服务> \
   RDK_RL_PROBE_REPORT_URL=http://<d-obs-host>:<port> \
   RDK_RL_PROBE_TOKEN_FILE=/path/to/tenant-token \
   RDK_RL_PROBE_AS_TENANT=1 \
   node tools/rl-platform-probe.mjs
   ```

   请求头自动切换为 `x-rdk-tenant-probe-token`；探针上报走
   `/api/health/external-probe-report`，租户身份命中的检查项写入
   `t.<tenantId>.<key>` 命名空间，故障直接 open 事故、恢复即 resolved。

4. 团队用只读工作台（token 一次性注入 sessionStorage）：

   ```text
   http://<host>:<port>/ops-observability?tenant-token=<探针 token>
   ```

   租户视图收敛到总览：只显示本租户的检查/事故/通知；平台业务信号
   （events/runs/SLO/Trace/进化面板）不进入租户视图；变更类端点一律 403
   （`tenant_read_only`）。

### 平台管理员租户管理

```bash
# 列出租户（含最近上报时间）
curl http://<host>:<port>/api/ops/observability/tenants -H 'x-admin-token: <admin token>'

# 创建（也可走自助注册）、轮换探针 token、停用/启用
curl -X POST .../tenants -d '{"tenantId":"x","displayName":"y"}'
curl -X POST .../tenants/<tenantId>/token
curl -X POST .../tenants/<tenantId>/status -d '{"status":"disabled"}'
```

停用后该租户 token 立即失效（上报 401、工作台 401）；轮换后旧 token 失效、
新 token 立即可用。所有租户管理操作进入配置审计流。

### 隔离语义（已实测）

- 探针上报：平台探针（token 文件）与租户探针（库内哈希）两个凭证域互不
  通用；无效/停用 token 一律 401。
- 数据：`studio_alert_checks/incidents/notifications` 按 `tenant_id` 过滤；
  租户 A 故障不污染租户 B 视图；平台业务表（agent_run_records、
  studio_ops_events 等）不按租户查询，租户视图恒为空。
- 事故操作：租户视图只读；管理员对命名空间 key 的操作按
  `t.<tenantId>.` 前缀推导归属校验。

### 配置参考

| 变量 | 必填 | 作用 |
| --- | --- | --- |
| `RDK_CHAT_CREDITS_DB_URL` | ✅ | 中心 PostgreSQL 连接串（数据面真源） |
| `RDK_CREDITS_ADMIN_TOKEN` | ✅ | 运营 token（`x-admin-token` 头） |
| `RDK_GRAFANA_GATE_SECRET` |  | Grafana 浏览器门禁的独立 HMAC 密钥；不配置时从运营 token 派生，建议生产单独配置并轮换。支持 `_PREVIOUS` / `_PREVIOUS_2` 宽限期旧密钥（见「密钥轮换」） |
| `RDK_TENANT_REGISTRATION_TOKEN` |  | 租户自助注册 token（`x-registration-token` 头；不配 = 注册端点关闭，fail-closed） |
| `RDK_SSO_RELAY_BASE_URL` |  | 主站 SSO 中继地址（生产 `http://127.0.0.1:18090`）。配了才有账号登录与**同源 Cookie 免登**；不配 = 登录端点 503 fail-closed，token 入口不受影响 |
| `RDK_SSO_RELAY_LOGIN_RATE_MAX` |  | 登录端点**按客户端地址**的限流上限（默认 20 次/15 分钟） |
| `RDK_SSO_RELAY_LOGIN_ACCOUNT_RATE_MAX` |  | 登录端点**按目标账号**的限流上限（默认 10 次/15 分钟），挡单账号爆破 |
| `RDK_DB_PANEL_TABLES` |  | **数据库面板表白名单**（逗号/空白分隔，`table` 或 `schema.table`；显式设 `*` = 整库可见）。未配置时使用内置默认名单（`DEFAULT_POSTGRES_DASHBOARD_TABLES`，与 `ops/db-panel-allowlist.txt` 同步），只放行本服务运行时读写的可观测相关表——用于收敛 admin token 对共用中心库的整库只读面（目录、关系图、表详情、整表 CSV 四个面一致生效） |
| `RDK_TRUST_PROXY` |  | 反代信任范围。默认 `loopback`（只在直连对端是回环时采信 X-Forwarded-For，匹配同机 nginx）；`0`/`off` 关闭；也可填 CIDR 列表。影响登录限流按真实客户端 IP 计数。**注意**：与本仓库 `server/studio-deployment.ts` 里的 `EXPRESS_TRUST_PROXY`（上游部署自检用的声明式开关，不配置 express）不是同一个东西 |
| `PORT` |  | HTTP 端口，默认 `47110` |
| `RDK_OBSERVABILITY_HOST` |  | HTTP 监听地址，默认 `127.0.0.1`；容器或需要远程直连时显式设置，例如 `0.0.0.0`，并配置对应认证与网络入口 |
| `RDK_DATA_DIR` |  | 本地状态/配置目录（默认数据布局） |
| `RDK_GATEWAY_ADMIN_URL` / `GATEWAY_ADMIN_KEY` |  | 模型池网关 admin API 地址与密钥（默认 `127.0.0.1:3100`） |
| `RDK_PUBLIC_OBSERVABILITY_API_TOKEN` |  | OTLP 与公共观测写入 token；配置后所有 `/v1/*` 写入必须使用该 Bearer/API key |
| `RDK_ALLOW_DYNAMIC_OBSERVABILITY_TOKENS` |  | 仅开发环境允许未配置固定 token 时按凭据动态派生 scope；生产默认拒绝，建议始终配置固定 token |
| `RDK_OBSERVABILITY_METRICS_TOKEN` |  | Prometheus `/metrics` 的 Bearer/API key；生产环境默认必配 |
| `RDK_OBSERVABILITY_REQUIRE_METRICS_TOKEN` |  | 是否强制 `/metrics` 认证（默认生产环境开启，设 `0` 仅用于内网兼容迁移） |
| `RDK_OTLP_MAX_REQUESTS_PER_MINUTE` |  | 单凭据/IP 的 OTLP 请求限额（默认 600），超限返回 429 + `Retry-After` |
| `RDK_OBSERVABILITY_EDGE_METRICS_TOKEN` |  | 端侧 `/edge-metrics` 的专用 Bearer/API key；未配置时只允许回环抓取 |
| `RDK_OTLP_GRPC_HOST` / `RDK_OTLP_GRPC_PORT` |  | 可选 OTLP/gRPC receiver 监听地址与端口；配置 `RDK_OTLP_GRPC_PORT` 后启用，默认 host 为 `127.0.0.1` |
| `RDK_OTLP_GRPC_TLS_CERT_FILE` / `RDK_OTLP_GRPC_TLS_KEY_FILE` |  | OTLP/gRPC TLS 证书与私钥；生产非回环监听时必配 |
| `RDK_OTLP_GRPC_TLS_CA_FILE` / `RDK_OTLP_GRPC_TLS_REQUIRE_CLIENT_CERT` |  | 可选客户端 CA 与 mTLS 客户端证书强制开关 |
| `RDK_OTLP_GRPC_REQUIRE_TLS` |  | 强制 OTLP/gRPC 使用 TLS；生产非回环监听默认自动开启 |
| `RDK_ALERT_INTERNAL_HEALTH_URL` |  | internal-health 检查目标 |
| `STUDIO_LANGFUSE_PUBLIC_DASHBOARD_URL` |  | Langfuse 公开看板 URL，配置后 Agent Trace 面板嵌入它 |
| `RDK_OBSERVABILITY_ENVIRONMENT` |  | 环境标注（production/dev），写入事件投影 |
| `RDK_EXTERNAL_PROBE_TOKEN_PATH` |  | 平台外部探针 token 文件路径（默认 `/var/lib/rdstudio-alert-worker/external-probe-token`） |
| `RDK_ALERT_SHADOW_MODE` |  | 告警通知影子模式（默认 true = 只记录不外发）。仅在告警配置文件尚无通道时作为首次迁移兜底 |
| `RDK_ALERT_WEBHOOK_URL` / `RDK_ALERT_WEBHOOK_SECRET` / `RDK_ALERT_FEISHU_WEBHOOK` / `RDK_ALERT_FEISHU_SIGN_SECRET` |  | 通用 Webhook / 飞书通道的首次迁移兜底（同上前提） |
| `RDK_ALERT_STATE_PATH` |  | 告警 worker 状态文件路径 |
| `RDK_ALERT_WORKER_LOCK_REQUIRED` / `RDK_ALERT_WORKER_LOCK_KEY` |  | Worker 是否必须持有 PostgreSQL advisory lock（生产默认开启）及锁名；防止双 Worker 重复评估和通知 |
| `RDK_HEALTH_REQUIRE_DATABASE` |  | `/readyz` 是否必须连通 PostgreSQL（生产默认开启；开发环境可保持降级可用） |
| `RDK_ALERT_DISK_PATH` / `RDK_ALERT_SYSTEMD_SERVICE` / `RDK_ALERT_NGINX_ACCESS_LOG` / `RDK_ALERT_POSTGRES_CONTAINER` / `RDK_ALERT_PUBLIC_HEALTH_URL` / `RDK_ALERT_GATEWAY_TARGET_HEALTH_FILES` |  | 告警 worker 各内置检查的目标与日志路径（磁盘、systemd 服务、nginx 日志、PG 容器、公网健康、网关目标健康文件） |
| `RDK_ALERT_LOG_ERRORS` |  | `1` = 把告警/事件写入失败打到日志（默认静默） |
| `RDK_SYNTHETIC_PROBE_HMAC_SECRET` |  | 合成探针签名密钥（≥16 字节）。不配则回落到 `SSO_DIRECT_AES_KEY`；两者都没有时**拒绝执行**未签名探针。支持 `_PREVIOUS` / `_PREVIOUS_2` |
| `RDK_OBSERVABILITY_LOCATOR_SECRET` |  | Run locator（含范围游标、证据证明）的 AEAD 密钥材料。不配则回落 `RDK_CREDITS_ADMIN_TOKEN` → `SSO_CLIENT_SECRET`；生产环境无可用材料会**直接抛错**。轮换经 `_PREVIOUS` / `_PREVIOUS_2` 宽限期旧密钥平滑过渡，既有令牌不失效（见「密钥轮换」） |
| `RDK_TELEMETRY_AUDIT_REFERENCE_SECRET` |  | 遥测审计引用密钥（≥16 字节）。不配则回落 `SSO_CLIENT_SECRET`；都没有时审计视为未配置，受保护的 Trace 读操作**按 fail-closed 拒绝**。支持 `_PREVIOUS` / `_PREVIOUS_2` |
| `RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET` |  | 平台助手变更确认令牌（AES-256-GCM，5 分钟）的密钥。不配则回落 `RDK_OBSERVABILITY_LOCATOR_SECRET` → `RDK_CREDITS_ADMIN_TOKEN`；全部没有时确认与执行变更 fail-closed。支持 `_PREVIOUS` / `_PREVIOUS_2` |
| `STUDIO_LANGFUSE_PUBLIC_DASHBOARD_URL` 之外的 `STUDIO_LANGFUSE_PROJECT_REF` / `STUDIO_LANGFUSE_TRACE_ORIGIN` / `STUDIO_LANGFUSE_ALLOWED_ORIGINS` |  | Langfuse 看板嵌入的项目标识、Trace 跳转 origin 与允许的 iframe 来源 |
| `STUDIO_OTEL_COLLECTOR_MODE` / `STUDIO_TRACE_COLLECTOR_EXPORT` |  | Trace 采集/导出模式开关 |
| `RDK_CENTRAL_TELEMETRY_LOG_ERRORS` |  | `1` = 中央遥测上报失败打日志 |
| `RDK_STUDIO_AGENT_TTFT_PROBE_ENABLED` / `_URL` / `_MODEL` / `_INTERVAL_MINUTES` / `_TIMEOUT_MS` 与 `RDK_STUDIO_AGENT_TTFT_SLO_MS` |  | Agent 首字延迟（TTFT）探测与 SLO 阈值 |
| `RDK_FLYWHEEL_ADMIN_USER_IDS` |  | SSO admin 用户 ID 逗号表（与业务站共用身份时用）。**不配 = 任何 SSO 账号都不是管理员，行动环对所有人 403** |
| `RDK_OBSERVABILITY_SIGNAL_RETENTION_DAYS` |  | OTLP logs / OTLP metric 样本 / 设备样本的保留天数（默认 14，1–365）；每 30 分钟周期清理 |
| `RDK_DEVICE_OFFLINE_MINUTES` |  | 边缘设备心跳超时多少分钟判为离线（默认 5，1–120） |
| `RDK_DEVICE_STALE_FACTOR` / `RDK_DEVICE_STALE_MIN_MS` |  | 设备样本新鲜度阈值：`staleAfterMs = max(上报间隔 × 倍率, 下限)`；倍率默认 2.5（1–10），下限默认 10000ms（1000–600000）。慢心跳设备（如 60s 间隔）按倍率放宽，避免误报 `stale` |
| `RDK_DEVICE_TSDB_URL` |  | 设备指标时序库（VictoriaMetrics 单机版）基地址，如 `http://127.0.0.1:8428`；配置后设备样本异步写一份到 TSDB，样本历史查询优先读它，失败/无数据回退 PostgreSQL；不配 = 维持 PostgreSQL-only |
| `RDK_DEVICE_TSDB_WRITE_URL` / `RDK_DEVICE_TSDB_QUERY_URL` |  | 覆盖写入/查询地址（集群：`http://127.0.0.1:8480/insert/0/api/v1/import` 与 `http://127.0.0.1:8481/select/0/prometheus`） |
| `RDK_DEVICE_TSDB_TIMEOUT_MS` / `RDK_DEVICE_TSDB_DISABLED` |  | 单次请求超时（默认 3000，200–30000）/ `1` = 关闭时序库接入 |
| `RDK_COPILOT_MODEL_ENABLED` |  | `1` = 事故副驾启用模型研判通道（需同时配置 `GATEWAY_ADMIN_KEY` 可用的模型池）；未配 = 只用确定性证据引擎，行为与以前一致 |
| `RDK_ALERT_CONFIG_PG` |  | `0` = 关闭告警配置的 PG 读源/同步，完全回到本地 JSON 文件行为；默认（配了中心库即启用）读顺序为 PG → 文件 → 安全默认 |
| `RDK_CAMERA_MCP_PAUSED` |  | `1` = 服务器侧暂停 Camera AI MCP：视觉工作台的 MCP 入口恒返回 503 `vision_workshop_mcp_paused`，平台 MCP 的能力目录隐藏并拒绝视觉工作台操作；REST 工作台与 Studio 桥接不受影响。该开关在进程启动时读取，恢复须移除变量后重启，不随代码发布自动改变 |

### 登录限流为何是两段

登录尝试要在两处过闸：d-obs 自己（按地址 + 按账号，见 `RDK_SSO_RELAY_LOGIN_*`）与主站的 `ssoCredentialLimiter`（20 次/15 分钟，按 `req.ip`）。d-obs 的全部转发都来自回环地址，因此**主站侧默认会把所有 d-obs 用户算作同一个来源**，额度退化成全平台共享。

d-obs 会把真实客户端地址用 `X-Forwarded-For` / `X-Real-IP` 转发给主站，使其按真实来源分桶——**前提是主站设了 `EXPRESS_TRUST_PROXY=1`**（主站只在此时 `app.set('trust proxy', 1)`）。主站未设该变量时这两个头被忽略，行为与本改动前一致（仍为共享额度），不会因此变差。

排查时注意：`RDK_TRUST_PROXY` 配得过宽（信任任意来源的 XFF）会让 d-obs 采信攻击者伪造的地址，这不仅绕过 d-obs 自己的限流，也会把伪造地址转发给主站——这是同一个配置错误，务必只填受信代理。

### 密钥与兜底链

几处密钥有「专用变量 → 上游变量」的兜底链，未配置时的后果各不相同，部署时建议显式配置专用变量：

| 用途 | 专用变量 | 回落顺序 | 都没有时 |
| --- | --- | --- | --- |
| 合成探针签名 | `RDK_SYNTHETIC_PROBE_HMAC_SECRET` | → `SSO_DIRECT_AES_KEY` | 拒绝执行未签名探针（fail-closed） |
| Run locator 密封（含范围游标、证据证明） | `RDK_OBSERVABILITY_LOCATOR_SECRET` | → `RDK_CREDITS_ADMIN_TOKEN` → `SSO_CLIENT_SECRET` | 生产环境抛错；非生产用进程内随机值（重启即失效） |
| 平台助手变更确认令牌 | `RDK_PLATFORM_ASSISTANT_AUTHORIZATION_SECRET` | → `RDK_OBSERVABILITY_LOCATOR_SECRET` → `RDK_CREDITS_ADMIN_TOKEN` | 确认与执行变更 fail-closed |
| 遥测审计引用 | `RDK_TELEMETRY_AUDIT_REFERENCE_SECRET` | → `SSO_CLIENT_SECRET` | 审计视为未配置，受保护的 Trace 读操作 fail-closed 拒绝 |
| Grafana 门禁 | `RDK_GRAFANA_GATE_SECRET` | → 由运营 token 派生 | 门禁握手返回 503 |

`SSO_DIRECT_AES_KEY` 与 `SSO_CLIENT_SECRET` 虽属主站，但 d-obs 确实会读取它们作为上述兜底，排查时不要误以为「d-obs 完全不碰主站密钥」。

### 密钥轮换（密钥环）

上表各用途都走密钥环：**签发 / 密封 / 写入永远只用当前密钥，校验同时接受宽限期旧密钥** `<专用变量>_PREVIOUS`、`<专用变量>_PREVIOUS_2`（各放一个值，由近到远，最多两把）。旧密钥变量一律挂在**专用变量**名下，与当前密钥取自专用变量还是回落链无关——轮换的是上游密钥时，同样把上游旧值写进 `<专用变量>_PREVIOUS`。未配置任何 `_PREVIOUS` 时环内只有一把，派生结果与单密钥时代逐字节一致。

轮换步骤：

1. 把当前生效的旧值写进 `<专用变量>_PREVIOUS`，重启（或重载环境）使其生效。此步不改变任何签发结果。
2. 把专用变量（或上游回落变量）换成新值，再重启。此后新签发的令牌用新密钥（带密钥标识的令牌标识随之变化）；轮换前签发的仍在自身有效期内可校验。
3. 宽限期至少覆盖最长的派生存活期，之后移除 `_PREVIOUS`：locator / 范围游标 / 证据证明 ≤ 30 分钟，平台助手确认令牌 5 分钟，Grafana 门禁默认 10 分钟（上限 60 分钟），合成拨测签名按 2 分钟时钟窗。宽限期内再轮换一次时用 `_PREVIOUS_2` 保留更早一把。

各形态说明：

- **带密钥标识的 AEAD 令牌**（Run / 事件 locator、范围游标、治理游标）：新格式 `v1.<kid>.<iv>.<cipher>.<tag>`，`kid` 为密钥 sha256 的前 8 位十六进制，校验按标识选钥、只解密一次；引入密钥环之前的 `v1.<iv>.<cipher>.<tag>` 没有标识，宽限期内逐把试解，次数以环大小为上界。AAD 域分离不变。
- **不带标识的签名 / 密封**（证据证明、Grafana 门禁、合成拨测签名、平台助手确认令牌）：格式不变，宽限期内逐把校验，次数以环大小为上界，比较仍是常量时间。
- **HMAC 引用**（审计引用 `ref_…`、展示引用 `run-…` / `session-…` / `device-…`）：写入方始终用当前密钥，格式与 schema 不变。审计表只追加、服务端不按引用反查；跨轮换边界按引用关联审计行时，用 `auditReferenceCandidates(密钥环, 域, 标识)` 对环内每把密钥各算一个候选，再以参数化查询（如 `actor_ref = any($1)`）匹配，不得把密钥材料拼进语句。展示引用每次响应现算、不落库，无需处理。
- Grafana 门禁回落到运营 token 派生时环内只有一把；`x-admin-token` 本身是直接比较，不设 `_PREVIOUS`（轮换后客户端换新 token 重新握手）。

仍随轮换失效、需刷新的：工作台页面内「告警证据 → 运行详情」下钻用展示引用做同会话一致性比对，轮换后已打开的页面在该次告警证据刷新前会显示冲突（刷新页面即恢复，不涉及持久化数据）。

### 鉴权语义（与上游同源，独立部署可用）

- 请求带 `x-admin-token` 且与 `RDK_CREDITS_ADMIN_TOKEN` 常量时间相等 → 通过。
- token 缺失或错误：多用户部署一律拒绝；单用户本地部署允许匿名本地运营
  （`deploymentAllowsAnonymousLocalOperator`）。
- 变更类端点额外要求 `x-rdk-ops-action: observability` 头（误用浏览器直发会被 400 拦截）。
- 浏览器工作台 401/403 时会展示“需要运营账号登录”引导；admin-token 直连模式下
  行动域的 403 只降级行动模块，不再遮蔽整个看板。

### 运维命令

```bash
npm run typecheck            # tsc --noEmit 全闭包类型检查
npm run doctor               # 部署前配置体检
node tools/d-obs-doctor.mjs --json  # 机器可读结果（供 CI 读取）
npm test                     # 核心回归测试（告警状态机、鉴权、租户、探针上报）
npm run build                # 编译 dist/，并复制 OTLP protobuf schema
npm start                    # 工作台 + 全部 JSON API（含模型池探测/路由/替换）
npm run worker               # 告警评估循环（另开一个进程）
npm run worker:check-config  # 校验告警配置
npm run smoke:otlp           # OTLP 写入压测（先按 docs/capacity.md 设置环境变量）
```

测试用 Node 内置 test runner（`node --import tsx --test`），零额外测试框架
依赖；覆盖告警状态机（Pending→open→escalated/reminder→resolved、unknown
不误恢复）、运营鉴权 fail-closed 语义、租户 ID/token 规则、探针上报解析，
以及"数据库不可用时不崩溃"的回归。CI（`.github/workflows/ci.yml`）在每次
push/PR 时跑 typecheck + test + 无数据库冒烟启动。

进程模型：`npm start`（Web 服务）+ `npm run worker`（评估循环）双进程，共享同一
数据库。行动环/自愈的执行由 worker 按白名单剧本派生，不阻塞 Web 进程。

### 告警配置的存储语义（PG 主读 + 文件镜像）

告警配置面板保存时仍按**原子文件写**（最小 diff 机制依赖磁盘原文），同时尽力同步
中心库 `studio_alert_config`；读取顺序为 **PG → 文件 → 安全默认**：PG 可达且行存在
即以 PG 为准（web 与 worker 多实例读到同一份，不再分叉）；PG 为空而文件有内容时
自动导入；PG 不可用整体回落文件语义，行为与单文件时期一致。显式设
`RDK_ALERT_CONFIG_PG=0` 可完全关闭 PG 层。

### 备份与恢复演练（ops/backup）

中心库（事故/审计/租户/trace 投影的唯一真源）必须有备份和**演练过的**恢复路径：

```bash
# 手动备份（pg_dump custom 格式 → 完整性校验 → sha256 → 保留期清理）
RDK_CHAT_CREDITS_DB_URL='postgres://...' ops/backup/pg-backup.sh

# 恢复演练：把最新备份恢复到临时库 d_obs_drill_<ts>，抽查关键表后自动删除
RDK_CHAT_CREDITS_DB_URL='postgres://...' ops/backup/restore-drill.sh
```

生产用 systemd：`cp ops/backup/d-obs-backup.{service,timer} /etc/systemd/system/ &&
systemctl enable --now d-obs-backup.timer`（每日 03:30，读 `/etc/d-obs.env`）。
可选环境变量：`BACKUP_DIR`（默认 /var/backups/d-obs）、`BACKUP_KEEP_DAYS`（默认 14）、
`BACKUP_OFFSITE_DEST`（rsync 异地目标）、`PGDUMP_BIN`/`PGRESTORE_BIN`（PG 在容器里时
指向 docker exec 包装）。脚本只清理自己 `d-obs-db-*.dump` 命名的文件。

### 平台自身看门狗（异机部署，必配）

d-obs 是告警平台：它自己宕机时，**没有谁能替它发告警**——除非有一台异机在盯着它。
`tools/obs-self-probe.mjs` 就是那个看门狗，部署在**不同于 d-obs 主机**的机器上：

```bash
# /etc/d-obs-self-probe.env（异机上）
RDK_OBS_SELF_PROBE_TARGET=https://<d-obs 对外地址>
RDK_OBS_SELF_PROBE_FEISHU_WEBHOOK='https://open.feishu.cn/open-apis/bot/v2/hook/xxx'  # 或 RDK_OBS_SELF_PROBE_WEBHOOK_URL
# 可选：RDK_OBS_SELF_PROBE_REPORT_URL + RDK_OBS_SELF_PROBE_TOKEN_FILE（顺手上报工作台仪表盘）

systemctl enable --now d-obs-self-probe.timer   # ops/probes/ 下的 service+timer，每分钟一跑
```

行为：检查 `/status` 与 `/ops-observability`；连续 2 轮失败（可调）**直接把宕机告警
POST 到飞书/Webhook——这条通知路径不经过 d-obs**；持续失败按 30 分钟限频重发；
连续 2 轮恢复后发恢复通知。防抖状态存 `/var/lib/d-obs-self-probe/state.json`。


## 目录结构

| 目录 | 内容 |
| --- | --- |
| `server/monitoring/` | 工作台页面与页面脚本、路由、告警、对象注册、投递、自愈、行动环、模型池 |
| `server/vision-workshop/` | 相机点亮与 ISP 标定的视觉工作台：实验、设备中继、离线标定、AI 调试、验收交付 |
| `server/observability/` | run locator、trace list store、治理审计 |
| `server/flywheel/` | 运营指标 / 增长聚合 store |
| `server/credits/` | 模型池网关 admin client 与凭据管理 |
| `server/evolution/` | 每日自我进化（候选治理） |
| `server/public-api/` | 公共可观测 run/trace、反馈和评估 API |
| `shared/` | 版本化 contract |
| `portal/` | 项目介绍页及静态资源 |
| `ops/grafana/` | Grafana 数据源、看板和 provisioning 配置 |
| `server/main.ts` | 独立入口 |
| `benchmarks/` | 可复跑真机实验：10 个故障注入案例（插件路径 vs 手工 SSH）+ 板端开销（edge-agent vs Netdata），报告见 `benchmarks/report.md` |
| `standards/` | 开放约定与 schema：事件包、只读工具契约、MCAP 导出、诊断报告 |

更多运维细节（API 清单、告警规则语义、行动环流程、故障排查）见
[docs/operations.md](docs/operations.md)。

## 边界约束（D-010）

- 跨域访问只经 `shared` versioned contract 或 route facade；不引入业务站点
  composition root 依赖。
- 鉴权不复制：复用 account/owner policy adapter 语义，token 与 SSO 双通道。
- 详见 `docs/decisions/D-010-observability-domain-boundary.md`。

## 致谢

初始代码源自 D-Robotics 内部机器人工作台单仓（develop @ c87e605d4）的可观测域，
按其架构决策 D-010 的边界抽取成独立项目；服务器侧能力与主仓保持同源同步。
