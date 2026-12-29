# d-obs 运维手册

README 之外的深入参考：API 清单、鉴权细节、告警规则语义、行动环生命周期、
模型池操作、故障排查。

## 1. HTTP API 清单

全部挂载在 `server/main.ts`，数据端点都在 `/api/ops/observability/` 下。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/ops-observability` | 工作台 HTML（可直接打开，数据请求才鉴权）；`#themeToggle` 切换亮/暗主题（localStorage 持久化） |
| GET | `/status` | 公开只读状态页（不鉴权）：worker 存活、检查通过率、进行中事故；输出经脱敏（URL/email 占位），不含 token/租户/通道字段 |
| GET | `/api/ops/observability/access` | 当前请求是否运营 admin（探活/自检） |
| GET | `/api/ops/observability/overview?hours=24` | 总览：检查、事故、告警状态、行动队列 |
| GET | `/api/ops/observability/overview?traceEnvironment=production&traceRunId=<run_id>` | 按单个 Run ID 精确读取低敏链路列表；列表只返回匿名 `runRef`，不会回显原始 ID |
| GET | `/api/ops/observability/account-activity?identifier=<sso_id_or_username>&hours=168&environment=production` | 按 SSO ID 或用户名聚合 Run、会话、用量、配置/登录审计、事故和运维事件 |
| GET | `/api/ops/observability/account-activity/events?identifier=<sso_id_or_username>&hours=168&limit=200&eventCode=<code>` | 查看该账号的事件明细（最多 200 条，可按事件码筛选） |
| GET | `/api/ops/observability/config` | 告警配置（definitions + rules + 通道） |
| POST | `/api/ops/observability/run-checks` | 立即评估一轮（不等 60s 周期） |
| POST | `/api/ops/observability/test-notification` | 测试通知模板真实投递 |
| GET | `/api/ops/observability/events/:eventId` | 单事件详情（上下文/关联 run） |
| GET | `/api/ops/observability/incidents/:key/actions` | 事故行动队列 |
| GET | `/api/ops/observability/database?hours=24` | PostgreSQL 运行状态与资产 |
| GET | `/api/ops/observability/database/tables/:tableName` | 表分页预览 / CSV 导出 |
| GET | `/api/ops/observability/objects?limit=200` | 告警对象注册表 |
| GET | `/api/ops/observability/operator-metrics?days=30` | 运营指标（按天） |
| GET | `/api/ops/observability/learning?days=30` | Skill 数据闭环投影 |
| GET | `/api/ops/observability/model-pool` | 模型池状态（目标健康 + 路由映射） |
| POST | `/api/ops/observability/model-pool/probe` | 单目标真实探测 |
| POST | `/api/ops/observability/model-pool/cleanup` | 清理没有路由引用的模型目标（需 confirm:CLEANUP；Agent 主路由与仍在用目标受保护） |
| PUT | `/api/ops/observability/model-pool/routing` | 调整 fallback 顺序 / 权重 |
| PUT | `/api/ops/observability/model-pool/replace` | 替换上游目标（需 confirm:REPLACE；先预探测新目标，失败不写入，旧目标存快照） |
| POST | `/api/ops/observability/model-pool/rollback` | 回滚到最近一次替换前的目标（需 confirm:ROLLBACK + 重新提供旧 Key；Key 不落盘） |
| GET/POST/DELETE | `/api/ops/observability/maintenance-windows[/:id]` | 维护窗口（静默期）：`POST {alertKey, minutes(5..10080), reason≥3}` 抑制投递；`alertKey` 支持 `*` 全局或单规则；事故照常记录，窗口结束后由状态机自动补发 |
| POST | `/api/health/external-probe-report` | 外部探针数据回传（独立 token：`x-rdk-external-probe-token` 头，64-hex 文件） |
| GET/POST | `/api/ops/observability/actions/*` | 证据化行动环（提案/审批/执行/验收/重提案） |
| POST | `/api/ops/observability/remediate` | 直连自愈（已退役：恒 410 `action_proposal_required`，引导走行动环） |

**写端点统一约定**：`x-admin-token` + `x-rdk-ops-action: observability` 双头。
`remediate`（直连自愈）与 `run-evolution`（直触进化）已退役为 410 fail-closed，
必须走行动环。

在工作台“账号行为审计”输入 SSO ID 或用户名，选择运行环境和时间窗。环境默认为生产（`production`），本地开发客户端 `local-dev` 归入开发（`development`）。可另选 `staging`、`test`，或传 `runId` 精确查找。环境和运行 ID 仅筛选 Run 与会话，账号注册、活跃天数和操作流水保持全环境口径。

- “诊断”展示网关主机、请求 ID、运行摘要、请求与回执模型、失败阶段、原因、超时限制、收到响应头的耗时与未成功的工具。实际身份未知时不以请求模型或此前回执补全。响应头耗时不能当成首个模型输出耗时。
- “查链路”带上运行环境与运行 ID。上报完整性按账号、环境与运行 ID 核对每个会话轮次。无 ID 的旧记录单列，延迟上报、成功请求采样和保留期到期都可能导致暂时或永久缺少链路。缺项计数可以重叠，不计入故障率。
- 生产任务失败率、首字时间和工具调用 SLO 排除本地开发任务。单次开发故障可从账号页查找，无需等待聚合告警。

## 2. 告警规则语义

三类监控：

- **metric**：中心库聚合（AI run 退化率、token 预算、API 5xx、SLO 燃烧率等）
- **log**：Nginx access.log / PostgreSQL 错误日志的采样观察
- **probe**：真实业务链路拨测（登录→`/api/sso/me` 等）与外部拨测（异地 TLS/入口）

状态机：`healthy → observing(Pending × openAfter) → warning/critical → resolved(× resolveAfter)`。
阈值、窗口、样本下限、每规则的独立通知通道都在工作台“告警策略”里编辑，
保存写回 `config.json`（`/var/lib/rdstudio-alert-worker/config.json`，0600 权限）并
记录配置审计。

**影子模式**：`notification.shadowMode=true` 时只评估和记录、不真实投递——
新环境接入建议先影子跑 24h。

**通知渠道**：`notification.channel` 支持 `feishu` / `dingtalk` / `wecom` /
`slack` / `telegram` / `webhook`（通用 JSON POST）。各渠道消息格式在
`alert-notification-channels.ts`；对外 API（`/config`）只回 `*Configured` /
`*Host` 标志，永不回原始 webhook/secret。

**维护窗口（静默期）**：`POST /api/ops/observability/maintenance-windows` 建
5 分钟～7 天的窗口，期间事故照常 open/记录但**不投递**；窗口结束后下一轮
状态机转移（含补发路径）自动恢复投递。与 Grafana mute-timings 语义一致。

**值班升级链**：worker 每轮对 `status='open'` 且 `ack` 超时
（`RDK_ALERT_ACK_TIMEOUT_MINUTES`，默认 15，clamp 5..720）的事故自动升级
重发通知（每事故最多 3 次，`escalation_count` 计数）；在工作台确认事故
（acknowledge）即止住升级。升级重发在通知记录里是独立的 transition。

## 3. 行动环（所有变更的安全路径）

任何会改生产状态的写操作（自愈剧本、模型池路由变更、目标替换）都走：

```
提案（proposal，绑证据，标记 origin：human / ai-copilot）
  → 服务器签发 evidence-proof（短时效 HMAC，防重放）
  → 另一名 admin 审批（双人控制）
  → 白名单剧本执行（如 reload-nginx 前先 nginx -t 校验）
  → 后置验证（HTTP 手动触发 + worker 周期自动推进 executing 行动）
  → 验收（accept）/标记回归（mark-regression）
  → 失败/验证未通过 → 一键重新提案（repropose，证据重新校验）
```

每条行动带 `origin`（`human` 人工发起 / `ai-copilot` 副驾生成），从提案、审批、
执行到结果全链路可追溯；行动环顶部展示两类来源的采纳率（提案数、批准率、
后置验证通过数），让"AI 建议 → 人工采纳"的转化可见。执行失败或验证未通过
的行动，工作台给出红色恢复横幅与该剧本的历史成功记录，并支持
`POST /api/ops/observability/actions/:id/repropose` 重新提案（仅
`failed` / `verification_failed` 状态可发起，原证据必须仍可访问，服务端
`action_reproposed` 审计）。

单人环境同样无法绕过双人制：`remediate` 行动在服务端无条件拒绝提案人自批
（`action_separation_of_duties_required`，见 `observability-action-loop.ts` 的
决策层与执行层双重校验）。单人部署如需执行处置，应临时将第二名管理员加入
`RDK_FLYWHEEL_ADMIN_USER_IDS` 完成审批，或直接由告警 worker 的 auto-remediation
（白名单剧本，默认关闭）执行。

**worker 自动后置验证**：告警 worker 每轮循环末尾会对当前环境所有
`executing` 状态的行动跑一次只读的验证推进（复用 HTTP 验证的同一语义：
按 `execution.runId` 精确查 `studio_remediation_runs`，终态才推进，run
尚未可见时给 2 分钟宽限）。该 pass 只读 run 状态并推进行动状态，**从不执行
任何剧本**；推进结果打印在 worker 日志（`action post-check advanced`），
失败只告警不中断告警评估。行动卡上的"执行中"因此不再依赖有人点开页面手动
验证。

## 4. 模型池操作

前置：模型网关 admin API 可达（`RDK_GATEWAY_ADMIN_URL`，默认同机 3100）。

- **看**：目标列表 = label / model / baseUrl / Key 指纹（脱敏）/ 状态
  （healthy/half_open/cooldown/degraded）/ 成功率 / P95 / 并发 / 角色。
- **探测**：对单目标发一次真实调用，成功会刷状态与延迟统计。
- **清理**：列表会标出没有任何 frontend 路由引用的目标，可逐个或批量清理；服务端会再次读取健康状态校验目标仍存在且未被使用，再调用网关的 `/admin/model/remove`。仍在路由中的目标必须先调整路由，Agent 主路由始终受保护。
- **调路由**：选一个 frontend 映射，填 fallback 顺序（逗号分隔、不可重复）和权重。
  **Agent 主路由受保护**，界面上不可选，避免预算保护被覆盖。
- **替换目标**：完整 HTTPS baseUrl + 上游模型名 + 新 Key（仅本次提交，不落盘明文），
  `confirm:'REPLACE'`。提交时服务端先对新目标做一次**真实预探测**（小流量真实
  completion），失败（`model_replacement_preflight_failed`）则不写网关配置；
  通过后才写入，并把旧目标（baseUrl/model/label + Key 指纹，**不含 Key**）存入
  运营审计快照。预探测失败的原因（HTTP 状态/延迟/错误类别）会回显在页面 toast。
- **回滚**：`POST .../model-pool/rollback`（`confirm:'ROLLBACK'`）从最近一次
  替换审计里恢复旧目标。旧 Key 从不落盘，所以回滚需要**重新输入原 Key**
  （`rollback_api_key_required`），输入后同样先预探测（
  `rollback_preflight_failed`）再写入；快照不完整时 fail-closed 返回
  `rollback_snapshot_incomplete` 并附快照时间供人工核对。

所有写操作都有运营审计（谁、何时、改了什么）。

## 5. 故障排查

| 症状 | 检查 |
| --- | --- |
| 工作台一直“正在读取…” | API 403 → 检查 `RDK_CREDITS_ADMIN_TOKEN` 是否配了、浏览器是否带 token；503 → 数据库连不上 |
| `model_pool_unavailable` | 网关 admin API 不可达：`curl $RDK_GATEWAY_ADMIN_URL/admin/health` |
| 告警不触发 | worker 进程在跑吗（`npm run worker`）；`npm run worker:check-config`；是否处于影子模式 |
| 通知没发出 | 工作台→通知模板：webhook 配置、降噪窗口、恢复通知设置；`test-notification` 实测 |
| Agent Trace 面板提示未配置 | `STUDIO_LANGFUSE_PUBLIC_DASHBOARD_URL` 未设置或看板未设 Public |
| 表预览失败 | `RDK_CHAT_CREDITS_DB_URL` 指向的库不可达或权限不足；历史“AI 查询”入口已下线，如需恢复参考上游单仓 |
| 探针上报 401 | token 文件不是 64-hex，或 d-obs 的 `RDK_EXTERNAL_PROBE_TOKEN_PATH` 与探针侧 `RDK_RL_PROBE_TOKEN_FILE` 不一致 |
| 探针上报 503 | `studio_external_probe_status`/`studio_alert_checks`/`studio_alert_incidents` 建表失败：重跑 `tools/init-schema.sql`（幂等） |
| 自愈面板 500 `remediation_schema_unavailable` | `studio_remediation_runs` 缺失：`init-schema.sql` 已含同源 DDL（含 RLS 与 environment check），重跑即可 |
| 行动队列显示“当前账号没有运营配置权限” | 预期行为：行动域要求 SSO 账号身份，admin-token 直连（`?ops-token=`）下模块级降级，其余面板不受影响 |
| 总览 external 检查变 critical“心跳未上报” | 探针超过 3 分钟没有上报（timer 停了或 `RDK_RL_PROBE_TARGET` 指向变了）；重新上报即恢复 |
| worker 开了告警但 `studio_alert_incidents` 空表 | 事故表缺 `acknowledged_at`/`silence_until` 等列，upsert 失败被静默吞掉：重跑 `init-schema.sql`（幂等补列） |
| 租户注册 401/503 | 401 = `x-registration-token` 不匹配；503 = 服务端未配置 `RDK_TENANT_REGISTRATION_TOKEN`（fail-closed，自助注册关闭） |
| 租户探针上报 401 | 租户被停用、token 已轮换（旧 token 立即失效），或注册响应里的明文 token 没保存完整（只出现一次） |
| 租户工作台 401 | `x-tenant-token` 不匹配任何活跃租户：admin 用 `GET /api/ops/observability/tenants` 核对状态，必要时 `POST .../tenants/<id>/token` 轮换 |
| 租户视图里平台面板全空 | 预期行为：events/runs/SLO/Trace/进化面板是平台域数据，租户视图恒为空；租户请求变更类端点一律 403 `tenant_read_only` |
| 链路页输入 Run UUID 显示 0 条 | 先确认“运行环境”与 Run 所属环境一致；现在 UUID 会走服务端精确查询，不依赖匿名 `runRef` 文本匹配。账号行为页的“查链路”会自动带上 Run ID 和本地开发环境映射 |
| 链路样本有 Run 但“完整链路”为 0 | 打开该 Run 查看覆盖状态和缺失片段；检查 `studio_trace_spans` 是否收到 `client`、`studio_transport`、`moss_root`、`moss_children`、`terminal` 五段，以及 `agent_run_observability` 摘要。只要任一段未入库，状态保持 partial/summary-only |
| Run 有摘要但详情暂不可用 | 先查 `studio_trace_spans` 的 `run_id/account_scope_id/environment` 是否一致，再查治理 tombstone 和 35 天保留窗口；详情接口按已签发 locator 读取，不支持直接把原始 Run ID拼到详情 URL |
| OTLP 采集链路断供 | 按“入口鉴权 → OTLP 接收 → 队列/落库 → trace/metric/log 投影 → 看板查询”逐段看接收/拒绝、队列深度/丢弃、摄取耗时和最近样本时间；若只看到 Run 事实而没有 span，优先检查 Studio relay 的 OTLP 转发与 API key |

## 6. 数据与 schema

d-obs 不自带独立迁移工具；数据表（`studio_alert_*`、`studio_ops_events`、
`agent_run_records`、`studio_observability_actions` 等）由代码启动时幂等建表 +
上游迁移提供。与主站共用一个中心库时，d-obs 只读写自己域内的表，不碰业务表
（唯一例外是 `ops_ai` 脱敏视图与只读的运营指标聚合）。

多团队租户相关的表与列同样幂等预置：`studio_obs_tenants`（token 只存 sha256
哈希）、各告警表的 `tenant_id` 列（缺省 `'platform'`）、
`studio_external_probe_status` 的 `(tenant_id, source)` 复合主键。老库升级由
ingest 代码自动迁移（删除单列 source 主键、补复合主键），也可以直接重跑
`tools/init-schema.sql`。

值班升级链与维护窗口的 schema 也是双端幂等：`studio_alert_incidents` 的
`escalation_count` / `last_escalated_at` 列、`studio_alert_maintenance_windows`
表在 web 端 store（`observability-store.ts`）与 worker
（`studio-alert-worker.ts`）各自 ensure——即使某个库只跑过老版本 worker（或
从没跑过 worker），看板/状态页也不会因缺列查询失败。

## 飞书群值班助手

飞书群自定义 Webhook 机器人只负责推送。要在群里问「现在哪些告警还在处理？」或继续追问，使用飞书企业自建应用的机器人能力。启用 `im:message.group_at_msg:readonly` 和 `im:message:send_as_bot`，选择「将事件发送至开发者服务器」，订阅 `im.message.receive_v1`，发布应用并把机器人加入专用告警群。[飞书机器人能力说明](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/guide/faq)

在服务端环境文件 `/etc/d-obs.env` 配置以下变量，加载新配置后再到飞书验证回调地址 `https://rdkstudio.d-robotics.cc/dobs/api/ops/integrations/feishu/events`。服务端只接受对应飞书应用及指定告警群的加密、签名事件。配置 URL 时会单独验证飞书的加密 challenge 和 Verification Token。[飞书加密事件指南](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/encrypt-key-encryption-configuration-case)

| 变量 | 值 |
| --- | --- |
| `RDK_FEISHU_APP_ID`、`RDK_FEISHU_APP_SECRET` | 企业自建应用的 App ID 和 App Secret。 |
| `RDK_FEISHU_CHAT_ID` | 允许提问的原生产告警群 chat ID（`oc_…`）。 |
| `RDK_FEISHU_BOT_OPEN_ID` | 机器人在应用下的 open ID（`ou_…`）。 |
| `RDK_FEISHU_ENCRYPT_KEY`、`RDK_FEISHU_VERIFICATION_TOKEN` | 飞书应用事件订阅页面的 Encrypt Key 和 Verification Token。 |
| `RDK_FEISHU_APP_SEND_REPORTS=1` | 切换飞书告警、日报和周报到同一应用机器人发送。默认使用现有 Webhook 联系点。切换后的飞书目的群由服务端 Chat ID 配置。 |
| `RDK_COPILOT_MODEL_ENABLED=1` | 启用 AI 研判。模型连接复用 [平台 AI 助手](platform-assistant.md) 的服务端网关配置。 |

告警、稳定性日报和运营周报以当次观测生成「AI 研判」，列出依据、待核实项和下一步只读排查。模型不可用时照常投递原报告，并标明本次研判未生成。群内 @ 问答查询平台事故台账及巡检，模型的观测输入只包含聚合事实和内置规则名称，续问上下文按应用、群与提问者在进程内保留 30 分钟。机器人通过回复原消息作答。切换时先使用测试群核对问答和报告投递身份，再将 Chat ID 指向原告警群。测试完成后，现有告警通知开关仍控制报告投递。

生成研判的不只有 Web 进程：告警卡片来自评估单元 `rdk-observability-worker.service`，日报与周报来自各自的定时单元。这三个单元都必须通过 drop-in（`EnvironmentFile=`）加载与 `d-obs.service` 相同的助手环境文件，否则卡片标注「模型网关未配置」。研判请求关闭上游模型的思考模式，避免隐藏推理耗尽投递时限；告警研判的时限为 8 秒，日报、周报与群内问答为 16 秒。
