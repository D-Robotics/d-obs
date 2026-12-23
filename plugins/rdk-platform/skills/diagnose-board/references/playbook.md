# 真机 / Sim2Real 症状对照手册

工具名以实时 `tools/list` 与 `dobs_capabilities` 返回为准；本手册用于快速选对入口。所有列出的学习平台工具都是只读，d-obs 查询全部只读。

## 0. 板端深度快照（任意真机症状先做，约 1 秒）

先跑 `node <插件根目录>/scripts/edge-setup.mjs snapshot --host <板卡 IP> --json`（只读，单次 SSH）。一次性带回：分区温度（thermal-cpu / thermal-ddr）、CPU 频率、三档负载、mem/swap、磁盘与 inode、BPU ratio、网卡状态与收发错误、PSI、Top 5 进程（完整命令行）、dmesg 异常行、journal error 行、rdk/hobot 服务与 OOM；输出带 `findings`（ok/warn/danger）与 `latencyMs`，可直接作为报告的证据条目。判读顺序：`findings` 的 danger/warn → `logs.dmesg` / `logs.journal` 原文 → `topProcesses` 命令行 → `thermal` / `disk` 数值。

常见对应：`uvcvideo Failed to resubmit video URB` + USB reset → 相机掉线/供电或线缆；`ntpd ... Temporary failure in name resolution` → 板卡无外网 DNS，NTP 不可能同步（需 RTC 或离线校时）；某 python/node 进程长期 >50% CPU → 推理循环/相机采集空转；`oomKill > 0` → 内存不足；网卡 rx/tx errs 增长 → 链路问题。

## 1. 训练失败 / 跑完没结果

| 要确认什么 | 学习平台 | d-obs |
| --- | --- | --- |
| run 是否存在、状态、失败阶段 | `rdk_runs_list`、`rdk_training_status(runId)` | `GET /api/ops/observability/runs/:locator`（locator 来自 overview） |
| 失败错误码与日志尾部 | `rdk_run_logs(runId)`（有界日志，保留截断标记） | `GET /api/ops/observability/logs`、`logs/facets` |
| 平台侧是否已给建议 | `rdk_retraining_advice(runId)` | — |
| 同时段系统侧异常 | — | `incidents`、`alerts/:alertKey/evidence`、`events/:eventId` |

常见判读：日志尾部出现 `training_process_failed`、`OOM`、`NaN`、`timeout` 时优先看 `rdk_run_logs` 与 `rdk_training_status` 的 `errorCode`；不要仅凭一条日志断言根因。

## 2. Sim2Real 真机效果差 / 步态异常 / 跌倒

| 要确认什么 | 学习平台 | d-obs |
| --- | --- | --- |
| 重训建议与阈值信号 | `rdk_retraining_advice(runId)` | — |
| 遥测分片、样本数、终止比例 | `rdk_telemetry_list(runId)` | `GET /api/ops/observability/devices/:deviceId/samples` |
| 回放与动作误差 | `rdk_runs_replay(runId)`、`rdk_evaluation_summarize(runId)` | — |
| 板端健康（温度、磁盘、内存、看门狗） | `rdk_board_health`、`rdk_board_station_status` | `devices`、`devices/:deviceId/commands` |
| 板端推理/策略状态 | `rdk_board_policy_status`、`rdk_board_policy_files`、`rdk_board_sessions` | — |
| 板端日志 | `rdk_board_station_command`（白名单只读命令） | `rdk-logs/capabilities`、`rdk-logs/captures`（服务端 SSH 只读采集） |
| 部署版本与回滚历史 | `rdk_deployment_status`、`rdk_deployment_history` | `actions`、`remediation`（若已接入证据行动环） |

判读口径（来自 `server/sim2real/retraining-advisor.ts`）：

- 最低证据：`evaluation.replay.source === 'board-agent'` 且 `sampleCount >= 120`，否则 `insufficient-evidence`。
- 动作 MAE（对参考轨迹）> 0.25 → 建议重训。
- 板端终止（`done === true`）样本占比 > 0.5 → 真机控制失败信号。
- 全零观测（`observation.every(v => v === 0)`）占比 > 0.3 → 推理/遥测快照陈旧足迹。
- `suggestedTraining` 只是填好的请求体，不会自动提交；重训是人工决策。

常见根因假设与验证：

- **观测陈旧**：全零观测集中在某些分片 → 查推理循环耗时、相机帧时间戳、遥测发布间隔。
- **Sim2Real 分布偏移**：训练指标健康但动作 MAE 高 → 对比仿真与真机 observation/action 分布、执行器延迟与回差。
- **部署错版本**：部署历史里 artifact SHA 与评测通过的版本不一致 → 核对 `artifactId`/SHA-256，回滚或重新部署。
- **硬件/环境**：板端过温、低电、磁盘满、相机掉线 → 先看 `rdk_board_health` 与 d-obs 设备样本，再谈策略。

## 3. 板端离线 / 不动 / 起不来

| 要确认什么 | 学习平台 | d-obs |
| --- | --- | --- |
| 是否能发现/连接设备 | `rdk_device_discover`、`rdk_board_onboarding_preflight` | `GET /api/ops/observability/devices` |
| 心跳与最近样本 | `rdk_board_station_status`、`rdk_board_health` | `devices/:deviceId/samples` |
| 策略会话与停止原因 | `rdk_board_sessions`、`rdk_board_policy_status` | — |
| 板端系统日志 | 经平台白名单只读命令 | `rdk-logs/captures`（需要采集目标与 SSH 可达） |
| 网络/采集链路 | `rdk_platform_status` | `GET /api/ops/observability/collection-workspace/runs` |

注意：d-obs 的 RDK 日志调查是**服务端 SSH** 只读采集，要求 d-obs 服务端能连到板子；WorkBuddy 本机可达不代表云端可达。板子离线期间 d-obs 只能看到最后一次心跳/样本。

## 4. 部署失败 / 预检不过 / 回滚

- 预检：`rdk_deployment_preflight`（需要 `modelId` / `runId` / `artifactId` / `deviceId` / `evaluationId` 中可用的组合）。
- 状态与历史：`rdk_deployment_status(deploymentId)`、`rdk_deployment_history`。
- 制品：`rdk_artifacts_list`、`rdk_lineage_get` 核对 run → artifact SHA → deployment 血缘。
- 回滚：`rdk_deployment_version_switch` 只是生成另一个版本的**只读预检计划**；真正执行仍需确认与平台门控。
- 证据缺口：d-obs 的 `actions` 需要对应权限（可能返回 403 `not_authorized`），不要把它当成“无事故”。

## 5. 机械臂 / D6A

- 只读：`rdk_board_arm_status`（位姿预检与能力状态）。
- 动作：`rdk_board_arm_move`、`rdk_board_arm_gripper`、`rdk_board_arm_stop` 属硬件动作，诊断阶段只读；需要动作时必须用户确认，且遵守双安全开关与工作空间钳制。

## 6. 判读与报告规则

1. 证据不足时先补证据：没有 `rdk_retraining_advice` 的样本门槛就不下“建议重训”结论。
2. 每个结论都要能追溯到工具名或 operationId + 时间 + 关键字段。
3. 平台侧与 d-obs 侧时间窗至少覆盖故障前后 30 分钟；跨时区按 UTC 对齐。
4. 报告字段与渲染方式见 `report-schema.md`；阈值是建议性的，发布门禁仍以平台 release gate 为准。
5. 不自动执行写操作；修复流程走 `repair-policy`。
