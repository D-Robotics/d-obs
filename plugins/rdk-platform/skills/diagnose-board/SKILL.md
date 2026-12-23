---
name: diagnose-board
description: 当用户要诊断真机运行异常、sim2real 效果差距、板端故障、部署后效果变差时使用，例如“真机跑偏了”“机器人走两步就摔”“sim2real 效果不对”“板子不动了”“部署完效果变差”“帮我看看板端遥测”“生成诊断报告”。
---

# 真机与 Sim2Real 诊断

同时使用 `robot-learning`（平台侧：run、遥测、评测、板端健康）和 `d-obs`（系统侧：设备心跳、事故、日志、RDK 日志调查）两个连接器。**所有取证都是只读**；写操作、部署和硬件动作必须由用户明确确认后再走 `repair-policy` 技能。

## 流程

1. **定位对象**：从用户输入或 `rdk_runs_list` / `rdk_device_discover` / `rdk_workspace_overview` 拿到 `runId`、`deviceId`、`modelId`、`artifactId` 和时间窗。没有明确对象时先查列表再向用户确认，不要猜 ID。
2. **平台侧取证**（按症状选，参考 `references/playbook.md`）：
   - 训练/策略：`rdk_training_status`、`rdk_run_logs`、`rdk_telemetry_list`、`rdk_runs_replay`、`rdk_evaluation_summarize`、`rdk_retraining_advice`。
   - 板端：`rdk_board_health`、`rdk_board_station_status`、`rdk_board_policy_status`、`rdk_board_policy_files`、`rdk_board_sessions`、`rdk_deployment_status`、`rdk_deployment_history`。
   - 机械臂：`rdk_board_arm_status`（只读；动作类工具不要在诊断阶段调用）。
   - 工具报错时如实记录错误码（例如 `SIM2REAL_RUN_NOT_FOUND`、`SIM2REAL_DEVICE_NOT_FOUND`、`SIM2REAL_NO_BOARD_CONNECTED`），不要重试同一失败调用。
3. **d-obs 侧取证**：
   - 先 `dobs_status` 确认连接；用 `dobs_capabilities` 搜 `devices`、`incidents`、`logs`、`rdk-logs`、`runs`，以返回目录为准。
   - 用 `dobs_query` 查 `GET /api/ops/observability/devices`、`devices/:deviceId/samples`、`incidents`、`logs`、`runs/:locator`；需要板端日志时先看 `GET /api/ops/observability/rdk-logs/capabilities` 是否已配置采集目标。
   - **在线/断网判别看 `samples` 响应的 `freshness`**：`lastSampleTs` / `ageMs` / `staleAfterMs` / `missedBeats` / `stale`（按设备自报心跳间隔计算，缺省用最近间隔中位数）。`freshness.stale=true` 即设备上报中断（断网、上报通道被丢包或 agent 卡死），此时 samples 里仍是旧样本、不代表设备正常；`missedBeats≥1` 说明已漏拍，可直接作为网络隔离/上报中断的证据。
   - d-obs 未连接或查询失败时，在报告 `gaps` 里写清缺失项，不要编造。
   - **本机可 SSH 到板卡时（USB-C 直连，典型 `192.168.128.10`）先跑深度快照**：`node <插件根目录>/scripts/edge-setup.mjs snapshot --host <板卡 IP> --json --out <snapshot.json>`（只读，单次 SSH 约 1 秒）。把 `findings` 作为证据来源 `board-snapshot` 写入报告，`logs.dmesg` / `logs.journal` / `topProcesses` / `thermal` 的原文作为证据片段，`reliability` 提供重启/看门狗/coredump/内核 Oops/edge-agent 重启次数等板级可靠性证据；这是分区温度、Top 进程命令行、内核与 systemd 错误日志的唯一入口。实测能直接抓到 `uvcvideo Failed to resubmit video URB`、USB reset、ntpd 无 DNS 持续报错、相机进程长期 50%+ CPU。**不用手工抄**：渲染时加 `--snapshot <snapshot.json>`，渲染器自动把 findings 转成 evidence、把温度/磁盘/内存/PSI/负载/最高 CPU 进程转成带阈值的 signals，并补齐 gaps 与 sources（手写条目优先）。
4. **判读**（阈值是建议值，不是发布门禁）：
   - `rdk_retraining_advice` 的 `verdict`：`retrain-recommended` / `healthy` / `insufficient-evidence`。
   - 三个建议信号：动作 MAE > 0.25、终止（done/fall）占比 > 0.5、全零观测（陈旧快照）占比 > 0.3。
   - 板端回放样本 < 120 条时结论必须是“证据不足”，先补遥测再谈重训。
   - 时间对齐：把平台事件和 d-obs 设备样本/事故按同一时间窗对齐，区分「已证实」「推断」「证据缺失」。
5. **生成可视化报告**：
   - 按 `references/report-schema.md` 组装诊断 JSON，写入临时文件（例如 `/tmp/rdk-diagnosis-<时间戳>.json`）。
   - 运行 `node <插件根目录>/scripts/render-diagnosis.mjs --input <json> --out <html> --json`（相对本 SKILL.md 是 `../../scripts/render-diagnosis.mjs`），把 `<html>` 路径作为交付物展示给用户。有板卡快照时加 `--snapshot <snapshot.json>`，快照 findings 与阈值信号会自动并入。
   - 回复里给出精简版结论：现象、命中信号、首要根因假设、证据缺口、下一步；并说明报告支持分栏查看、证据筛选、深色主题和打印。
   - 有连续采样时务必填 `series`（趋势曲线）、`signals[].history`（迷你趋势线）和 `topology`（链路拓扑）：没有真实数据就不要编造点，缺了就不填，页面会自动省略对应图形。
   - 把条目之间的因果关系写进 `refs`（如假设 → 信号、动作 → 假设、缺口 → 证据），报告会自动渲染成跳转 chip；`topology.nodes[].target` 指定拓扑节点点击后跳到哪。解析不到的 ref 会被丢弃，不会产生死链。
   - 可参考 `references/sample-report.json` 与 `sample-report.html` 的字段和版式；真实 X5 数据样例见 `references/live-x5-report.json` / `live-x5-report.html`。
6. **衔接修复**：用户要求修复/重训/部署时，使用 `repair-policy` 技能，按“先只读排查 → 人工确认 → 重训 → 评测门禁 → 部署预检 → 板端验证”的顺序执行。

## 边界

- 不自动调用 `rdk_training_submit`、`rdk_artifact_promote`、`rdk_deployment_*` 写操作、`rdk_board_policy_stage/load/start/reset`、`rdk_board_arm_*`、`rdk_board_stop` 等；必须先向用户展示将要执行的动作并得到确认。
- 不编造数值或日志；未取得的信号在报告里写“—”，并在 `gaps` 标注。
- 急停、看门狗等本地安全逻辑不依赖云端；不要建议绕过三重安全开关或降低安全门限。
