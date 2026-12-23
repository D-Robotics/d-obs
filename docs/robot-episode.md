# 机器人技能契约与 Episode 回执（`rdk.robot-episode.v1`）

本模块给可观测平台补上机器人任务侧的最小事实层：**技能契约版本登记 + Episode 执行回执 + 失败分类人工确认 + 汇总/对照 + 冻结快照 + Benchmark 回归门禁 + 感知诊断回执 + 可移植导出**。

边界：平台只记录“声明了什么”“发生了什么”和“对照结果”。它**不执行技能、不下发动作命令、不校验安全限位、不执行策略或调度评测**；这些仍在机器人执行器 / 运行时 / 学习平台。执行链路不依赖本模块可用性——上报或回执写入失败只影响记录，不影响动作。

## 接口前缀

`/api/ops/observability/robot-episodes`，返回体带 `contract: "rdk.robot-episode.v1"`；快照文档带 `contract: "rdk.robot-episode.snapshot.v1"`。与 RSI 账本一致：运营身份必填（`requireSshLogAccess` + 运营操作者作用域，租户视角 403），写入需 `x-rdk-ops-action: observability` 与同源检查，`x-rdk-ops-read-only: 1` 拒绝全部写入。所有接口已登记到平台操作目录（分组“机器人执行”），助手与 MCP 可见。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/capabilities` | 固定范围、失败分类与默认归因域/层、配对口径、隐私、快照/Benchmark/诊断能力与限额 |
| GET/POST | `/skills` | 列出 / 登记技能契约版本；同 `skillId+version` 内容相同幂等，内容不同 `409 robot_episode_skill_version_conflict` |
| GET/POST | `/episodes` | 过滤列表 / 上报 Episode 回执；技能版本必须已登记（否则 `409 robot_episode_skill_not_registered`） |
| GET | `/episodes/:episodeId` | 单条回执与人工确认结果 |
| GET | `/episodes/:episodeId/lineage` | 双向血缘：进入的冻结快照、关联 Benchmark/门禁运行、关联感知诊断 |
| POST | `/episodes/:episodeId/classification` | 人工确认失败类型/归因域/失败层（只允许一次，修订号校验） |
| GET | `/summary` | 成功率、失败类型与失败层分布、恢复次数、延迟分位、分层耗时、跨层事件、闭环漏斗、sim/real 对照 |
| GET/POST | `/snapshots` | 列出 / 冻结不可变 Episode 数据集快照 |
| GET | `/snapshots/:snapshotId` | 读取冻结快照完整内容（校验内容哈希） |
| GET/POST | `/benchmarks` | 列出（含最新门禁）/ 创建 Benchmark 定义 |
| GET/POST | `/benchmarks/:benchmarkId/runs` | 列出 / 运行回归门禁对照 |
| GET/POST | `/perception-diagnoses` | 列出 / 写入感知诊断回执（视觉工坊等） |
| GET | `/perception-diagnoses/:diagnosisId` | 读取单条感知诊断回执 |
| GET | `/export` | 导出可移植账本包（全量或 `sinceRevision` 增量），用于对象存储归档 / PostgreSQL 投影 |

错误码统一前缀 `robot_episode_`：`invalid_request`、`invalid_snapshot`、`invalid_benchmark`、`invalid_benchmark_run`、`invalid_perception_diagnosis`(400)、`identity_required`/`operator_scope_required`(401/403)、`not_found`/`snapshot_not_found`/`snapshot_episode_not_found`/`benchmark_not_found`/`diagnosis_not_found`(404)、`conflict`/`skill_not_registered`/`skill_version_conflict`/`stale_revision`/`not_a_failure`/`already_confirmed`/`episode_limit`/`skill_limit`/`state_quota`/`snapshot_conflict`/`empty_snapshot`/`snapshot_limit`/`snapshot_quota`/`benchmark_conflict`/`benchmark_limit`/`run_conflict`/`benchmark_run_limit`/`diagnosis_conflict`/`diagnosis_limit`(409)、`corrupt_state`/`corrupt_snapshot`/`state_unavailable`(503)。

## 技能契约字段

必填：`skillId`、`version`、`parameters`（≤32 项，每项 `{type: number|string|boolean|enum|object, required?, description?, enum?, minimum?, maximum?}`）、`preconditions`（≤16 条）、`errorCodes`（≤32 项 `{code, description, retryable}`）、`timeoutMs`（1–600000）、`retry`（`{maxAttempts:1–5, backoffMs:0–60000, idempotent}`）、`safety`（`{approval: none|operator|two_person|safety_controller, emergencyStop, limits?:{maxLinearSpeedMps?, maxAngularSpeedRadps?, maxForceN?, maxPayloadKg?}}`）。

`errorCodes` 是技能执行器的错误码空间；回执的 `failureType` 用下面的闭合分类，两套不混用。契约内容哈希固定后不可改写，变更必须发新版本。

## Episode 回执

必填：`episodeId`（幂等键）、`robotId`、`skillId`、`skillVersion`、`environment: sim|real`、`startedAt`、`endedAt`、`status: succeeded|failed|aborted|timeout`。

- 非 `succeeded` 必须给 `failureType`，`succeeded` 不得给；`endedAt >= startedAt`。
- 可选：`taskId`、`policyVersion`（策略/模型版本）、`modelHash`（模型产物内容哈希，≤128）、`scenarioKey`（同场景跨 sim/real 配对键）、`dataSource`（`real_robot/simulation/teleoperation/human_video/synthetic/other`）、`simHarnessVersion`、`simSeed`（0–2147483647 或 ≤128 字符串，入库统一为字符串）、`recoveryCount`(0–100)、`attempts`(1–100)、`traceId`/`spanId`（关联既有 Trace）、`failureLayer`、`layerLatencyMs`、`crossLayerEvents`、`params`、`assetRefs`。
- `failureLayer`：失败发生的控制层，**省略按 `failureType` 默认映射**；`layerLatencyMs` 为分层耗时（`task/policy/control` 各 0–600000）；`crossLayerEvents` 为跨层事件计数（`replans/takeovers/safetyStops`，各 0–100000 整数，缺省为 0）。`succeeded` 不得携带 `failureLayer`。
- `params` 只收契约级**标量**参数（≤24 项，字符串 ≤200 字符或有限数/布尔），不接受嵌套对象、自由文本或原始载荷。
- `assetRefs` 只收资产引用（≤32 项 `{assetId, kind: raw_frame|video|rosbag|pointcloud|log|trajectory|other, sha256?}`）；原始帧、视频、rosbag 不进库。
- 同 `episodeId` 同内容幂等返回（`created:false`，不涨修订号），同 `episodeId` 不同内容 `409 robot_episode_conflict`。
- 平台计算 `durationMs`、默认归因域/层与 `recordedRevision`；上报的 `failureType` 保留在 `failureType`，人工确认写入 `confirmedFailureType/confirmedFailureDomain/confirmedFailureLayer`，不覆盖上报值。汇总与过滤按“确认值优先、否则上报值”生效；确认也会刷新 `recordedRevision` 以便增量导出。

### 失败分类与默认归因域

| failureType | 默认域 | failureType | 默认域 |
| --- | --- | --- | --- |
| `collision` 碰撞 | `environment` | `grasp_failed` 抓取失败 | `model_decision` |
| `slip` 打滑 | `environment` | `localization_lost` 定位丢失 | `perception_input` |
| `occlusion` 遮挡 | `perception_input` | `safety_intervention` 安全拦截 | `interface_contract` |
| `perception_degraded` 感知退化（过曝/欠曝/色偏/噪声/对焦） | `perception_input` | `contract_violation` 技能契约违反 | `interface_contract` |
| `comm_interrupted` 通信中断 | `hardware_link` | `hardware_fault` 硬件故障 | `hardware_link` |
| `model_timeout` 模型超时 | `deployment_perf` | `policy_error` 策略决策错误 | `model_decision` |
| `contact_force_anomaly` 接触力异常 | `hardware_link` | `unknown` 未知 | `unknown` |

归因域枚举：`model_decision` / `perception_input` / `hardware_link` / `deployment_perf` / `interface_contract` / `environment` / `unknown`；人工确认时可显式覆盖 `failureDomain`。视觉工坊的感知诊断以 `perception_degraded`/`occlusion` 等类型写入，不另起分类。

### 分层归因（控制层 × 失败类型）

按具身系统的时间尺度把控制层分为 `task`（Sys 2 任务决策，<1Hz）、`policy`（Sys 1 动作策略，10–30Hz）、`control`（Sys 0 全身运控，50–100Hz）。平台不进高频控制流，只接收回执级聚合字段（耗时、事件计数、失败层）。

| failureType | 默认失败层 | failureType | 默认失败层 |
| --- | --- | --- | --- |
| `collision` / `slip` | `control` | `grasp_failed` | `policy` |
| `occlusion` / `perception_degraded` | `policy` | `localization_lost` | `policy` |
| `comm_interrupted` | `control` | `safety_intervention` | `control` |
| `model_timeout` | `policy` | `contract_violation` | `task` |
| `contact_force_anomaly` | `control` | `hardware_fault` | `control` |
| `policy_error` | `policy` | `unknown` | `unknown` |

- 上报可显式指定 `failureLayer`；人工确认可覆盖为 `confirmedFailureLayer`（未指定则取确认类型的默认层）。生效层按“确认层优先、否则上报层/默认映射”计算，列表支持 `failureLayer` 过滤。
- 分层耗时 `layerLatencyMs` 按环境统计均值（`layerLatency`）；跨层事件聚合为 `crossLayer`（重规划、接管、安全拦截及涉及 Episode 数）。

## 汇总口径（`GET /summary`）

- `successRate = succeeded / total`，无样本为 `null`（不以 0 冒充）。
- `failureTypes` 统计确认优先的失败类型并带默认域；`recovery` 给恢复样本占比与总次数；`latency` 用最近秩法给 `p50Ms`/`p95Ms`/`maxMs`。
- `byEnvironment` 分 sim/real 的成功率与分位；`simRealPairs` 只纳入同时存在 sim 与 real 回执的 `scenarioKey`（最多 20 个），`successRateDelta = real − sim`。
- `failureLayers`：生效失败层分布；`layerLatency`：按环境与层聚合的报告耗时均值（只统计有值样本）；`crossLayer`：跨层事件总计与涉及 Episode 数。
- `funnel`（闭环转化漏斗）：`total → failures → confirmedFailures → failuresWithAssets → reproducibleFailures`，比率分母均为 `failures`，无失败为 `null`。**可复现失败样本**判定：已有 `confirmedFailureType`、具备 `scenarioKey`、`policyVersion` 和至少一条 `assetRefs`，且仿真样本还必须具备 `simHarnessVersion` 与 `simSeed`。`provenance` 统计全部 Episode 中 `policyVersion/modelHash/scenarioKey/assetRefs` 的覆盖数。
- 汇总不替代 Benchmark 运行，不做策略晋级判定；它只是当前回执的聚合账本。

## 冻结快照与双向血缘

- `POST /snapshots` 二选一：`episodeIds` 显式冻结，或 `filter`（`status/failureType/failureLayer/skillId/environment/scenarioKey/robotId/policyVersion/confirmedOnly/reproducibleOnly`）冻结创建时刻命中的全部 Episode。`filter` 必须至少命中 1 条（否则 `409 robot_episode_empty_snapshot`）；显式 ID 缺失返回 `404 robot_episode_snapshot_episode_not_found`。
- 快照是**不可变文件**：`<stateDir>/snapshots/<sha256(owner)>/<snapshotId>.json`（`0700/0600`，写入临时文件 `fsync` 后 `link` 原子创建，已存在不覆盖）。文档记录 `contract`、创建时的完整 Episode 记录、`selection`、`sourceRevision` 与 `contentHash`；读取时同时校验信封哈希与重算内容哈希，篡改或缺失返回 `503 robot_episode_corrupt_snapshot`。
- 同 `snapshotId` 同请求（含名称/说明/选择条件）幂等返回原快照；不同请求 `409 robot_episode_snapshot_conflict`。快照创建后不受账本后续变更影响。
- 单身份最多 50 个快照、单个快照文件 ≤16 MiB（`409 robot_episode_snapshot_quota`）。
- 双向血缘：快照保存冻结 Episode 的 `episodeId` 与 `fingerprint`；`GET /episodes/:episodeId/lineage` 返回进入的快照、基于这些快照的 Benchmark（含运行数与最新门禁）、以及 `episodeId` 关联的感知诊断。

## Benchmark 定义与回归门禁

- `POST /benchmarks` 固定 `snapshotId`、`baselinePolicyVersion` 与门禁阈值；定义含 `snapshotContentHash`，创建后不可变（同 `benchmarkId` 同内容幂等，不同内容 `409 robot_episode_benchmark_conflict`）。阈值默认：`minSuccessRateDelta=-0.05`、`maxP95LatencyDeltaMs=null`（不检查）、`maxAvgRecoveryDelta=null`、`failOnNewFailureType=true`、`requireSameScenarioCoverage=true`、`minSamplesPerPolicy=1`。
- `POST /benchmarks/:benchmarkId/runs` 只接受 `candidatePolicyVersion`（基线由定义固定）与可选 `runId`；**只在冻结快照内**按 `policyVersion` 切分 Episode 计算基线与候选的：Episode 数、成功率、失败类型分布、失败层分布、P50/P95 延迟、平均恢复次数、覆盖的 `scenarioKey`。
- 输出 `delta`（候选 − 基线）、`newFailureTypes`、`resolvedFailureTypes`、`missingScenarios`/`extraScenarios` 与 `gate`：
  - `insufficient_data`：任一侧样本数低于 `minSamplesPerPolicy`（不静默放行）；
  - `fail`：成功率跌幅超过阈值、出现新失败类型、P95 延迟增幅超阈值、平均恢复次数增幅超阈值、缺失基线场景（按阈值开关）。
  - `pass`：无上述违规。门禁只表示“是否允许进入人工评审/合并”，不自动阻断或发布。
- 运行记录不可变，同 `runId` 同请求幂等，不同请求或跨 Benchmark 复用 `409 robot_episode_run_conflict`；单身份最多 100 个 Benchmark、500 次门禁运行。`GET /benchmarks` 返回每个定义的最新运行摘要。

## 感知诊断回执（`rdk.perception-diagnosis.v1`）

- `POST /perception-diagnoses` 接收视觉工坊等感知诊断结果：`diagnosisId`（幂等键）、`source: vision_workshop|other`、`verdict: healthy|perception_degraded|occlusion|inconclusive`、可选 `experimentId/runId/episodeId/robotId/frameId/frameHash/model/qualityFlags/failurePhase/metrics/adjustments/goalSatisfied/startedAt/endedAt/evidenceRefs`。
- 闭映射：`perception_degraded → failureType=perception_degraded`、`occlusion → occlusion`，归因域固定 `perception_input`、失败层取默认 `policy`；`healthy` 与 `inconclusive` 不产生 `failureType`。`qualityFlags` 枚举：`overexposed/underexposed/color_cast/noise/defocus/occlusion/low_contrast/motion_blur`；`failurePhase`：`snapshot/capture/model/apply/restore`。
- `metrics` 只收 ≤24 项标量；`frameHash` 只收 64 位十六进制 SHA-256；不接受原始帧或自由文本。同 `diagnosisId` 同内容幂等，不同内容 `409 robot_episode_diagnosis_conflict`；单身份最多 2,000 条。
- 视觉工坊接入：`VisionAiDebugManager` 在运行进入终态（`completed/failed/canceled/interrupted`）时通过 sink 调用 `buildVisionPerceptionDiagnosis` 生成回执并写入账本。映射：完成且 `goalSatisfied` → `healthy`；完成但目标未达成且场景不可用/`issue=scene` → `occlusion`；完成但未达目标 → `perception_degraded`；未完成 → `inconclusive`（带 `failurePhase`）。指标取最佳帧对应观测的 `meanLuma/stdLuma/nearBlackRatio/nearWhiteRatio/meanSaturation/edgeGradientMean/flatPatchNoiseProxy` 与迭代轮数，质量标记来自模型评估 `issue` 与统计阈值。回执写入是旁路观测，失败不影响调试运行。

## 导出、归档与投影

- `GET /export` 输出一个 JSON 账本包：`skills`、`episodes`、`snapshots`（含冻结的 Episode 文档）、`benchmarks`、`benchmarkRuns`、`perceptionDiagnoses`、`revision`、`sinceRevision`、`full`、`generatedAt` 与 `manifest: {counts, sha256}`；`manifest.sha256` 为上述内容（不含 `generatedAt`/`manifest`）的规范化哈希。
- `sinceRevision=0` 为全量（兼容旧记录的 `recordedRevision=0`）；传上次返回的 `revision` 则只返回之后新增或更新的记录（Episode 确认、新快照、新门禁运行、新诊断等），用于外部 PostgreSQL 投影或对象存储归档的增量同步。快照内容只在快照记录被导出时附带，且读取时逐字节校验内容哈希。
- 当前账本仍是**单进程本地文件**（按身份 `<sha256(owner)>.json` 原子写入 + 校验哈希，单身份 2,000 条 Episode / 16 MiB 状态上限），多实例并发写入不在本版范围；若需长期资产存储，按 `GET /export` 周期归档到对象存储或投影到 PostgreSQL，并保留 `snapshots/` 目录。备份应同时包含状态目录与 `snapshots/` 子目录。

## 工作台页面

- 独立页面：`GET /ops-observability/robot-episodes`，同时从可观测中心左侧导航“机器人执行”进入（视觉工作台旁）。
- 页面只做读取与人工确认：汇总卡片、失败分布、环境对照、Episode 列表与详情（契约级参数、资产引用、Trace 关联、模型哈希、仿真 harness/seed、数据来源、分层耗时与跨层事件、双向血缘）、闭环转化漏斗与溯源覆盖、失败层分布与分层耗时/跨层事件、同场景 sim/real 配对表、冻结数据集快照、Benchmark 与回归门禁（含原因）、感知诊断回执、技能契约声明查看、失败归因确认表单（类型/失败层/归因域）。
- 页面不提供快照创建、Benchmark 运行、诊断写入入口（这些经上报/运营接口完成），也不包含技能执行、命令下发、契约编辑或原始载荷上传入口。
- 筛选支持环境、状态、失败类型、失败层、技能；确认请求带 `expectedRevision` 与 `x-rdk-ops-action: observability`；只读访问（`x-rdk-ops-read-only: 1` / 能力声明 `readOnly`）下按钮禁用。
- 鉴权复用现有运营凭据：读取 `sessionStorage` 的 `d_obs_admin_token` / `d_obs_sso_session`（以及 SSO 镜像），URL 上的 `ops-token` 会写入会话后从地址栏移除。无运营身份时 API 返回 403，页面给出返回可观测中心登录的提示。

## 持久化与限额

- 状态目录：`RDK_ROBOT_EPISODE_STATE_DIR`，默认 `~/.local/state/d-obs/robot-episodes`；每运营身份 `<sha256(owner)>.json`，目录 `0700`、文件 `0600`，内容带 sha256 校验、临时文件写入同步后原子 rename；损坏时 `503 robot_episode_corrupt_state`，不静默重建空账本。快照目录 `snapshots/<sha256(owner)>/` 同样 `0700/0600`。
- 单身份上限：2,000 条 Episode、300 个技能契约版本、50 个快照、100 个 Benchmark、500 次门禁运行、2,000 条感知诊断、账本文件 16 MiB（配额耗尽 `409`，不覆盖旧记录）。
- 写入在进程内按身份串行化；旧账本（无新数组字段）读取时自动补空数组，旧记录 `recordedRevision=0`。

## 验证

```bash
node --import tsx --test server/monitoring/robot-episode-service.test.ts server/monitoring/robot-episode-routes.test.ts server/monitoring/robot-episode-page.test.ts
node --import tsx --test server/vision-workshop/vision-workshop-perception.test.ts
node --import tsx --test server/architecture-imports.test.ts server/architecture-schema.test.ts
```

服务层测试覆盖契约版本冲突、幂等、闭合分类与标量参数/资产引用校验、分层归因与合法值校验、跨层事件与分层时延、闭环漏斗与溯源覆盖、快照冻结/幂等/不可变/篡改检测/重载、Benchmark 门禁（通过/退化/新失败类型/延迟/恢复/覆盖/样本不足）、双向血缘、感知诊断映射与校验、导出全量/增量、修订号与单次确认、汇总与 sim/real 配对、身份隔离、重载与损坏账本；路由测试覆盖身份/租户拒绝、CSRF 与同源守卫、只读拒绝、操作目录登记、独立页面、分层过滤、快照/Benchmark/诊断/血缘/导出端到端流程；页面测试覆盖渲染、汇总/漏斗/分层/快照/Benchmark/诊断展示、按修订号提交确认、只读禁用与无 `innerHTML` 写入；视觉测试覆盖回执映射、超长 ID 约束与 AI 调试终态 sink（含 sink 失败隔离）。

## 后续可选（本版未含）

- 多进程/多实例账本协调、PostgreSQL 原生投影器（当前以 `GET /export` 作为投影源）与对象存储直写。
- 快照保留策略与归档清理（当前快照只增不删）。
