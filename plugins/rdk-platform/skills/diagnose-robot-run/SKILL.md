---
name: diagnose-robot-run
description: 当用户要诊断机器人训练、评测、部署或板端运行失败原因时使用，例如“这个 run 为什么失败”“训练没出结果”“部署没通过”“板端离线了”“机器人跑不起来”“帮我查这个 run 的证据”“跨平台诊断一下”。
---

# 跨平台证据诊断

同时使用 `robot-learning`（机器人学习平台侧发生了什么）与 `d-obs`（系统侧发生了什么）两个连接器。结论必须有证据；任一连接器不可用时如实说明缺口，先按 `connect-platform` 技能修复连接。

## 流程

1. **定位对象**：从用户输入或平台读取 `runId` / `projectId` / `deviceId` / `artifactId` / 时间窗。
   - 平台侧按症状选择：`rdk_workspace_overview`、`rdk_runs_list`、`rdk_training_status`、`rdk_run_logs`、`rdk_deployment_status`、`rdk_deployment_history`、`rdk_board_health`、`rdk_retraining_advice`、`rdk_lineage_get`、`rdk_evaluations_list`。只调用与症状相关的工具。
2. **取平台证据**：记录关键字段（状态、失败阶段、错误码、退出原因、时间、资源或设备 ID）。`rdk_run_logs` 是有界日志，保留截断标记。
3. **取可观测证据**：
   - 先调用 `dobs_status` 确认连接；再用 `dobs_capabilities` 搜索 `events`、`logs`、`metrics`、`incidents`、`devices`、`runs` 等。
   - 用 `dobs_query` 查询对应 operationId（如 `GET /api/ops/observability/logs`、`metrics/query`、`incidents`、`devices/:deviceId/samples`、`events/:eventId`），时间窗覆盖故障前后至少 30 分钟。
   - 模型可用时可调用 `dobs_ask`，但问题里要带明确 ID 与时间窗；回答仍需落到实际查询回执。
4. **交叉验证**：把平台事件时间线与 d-obs 的日志、指标、事故、设备心跳对齐；区分「已证实」「推断」「证据缺失」。
5. **输出**：
   - 现象（一句话）
   - 证据（平台侧 + 可观测侧，带工具名或 operationId、时间）
   - 根因假设（按可能性排序，标注置信度与缺失证据）
   - 下一步建议（只读检查优先；重训、部署、板端动作必须由用户明确确认后再调用对应平台工具）
   - 需要可视化时，按 `diagnose-board` 技能的 `references/report-schema.md` 组装 JSON，运行 `node <插件根目录>/scripts/render-diagnosis.mjs --input <json> --out <html> --json`，把生成的 HTML 报告展示给用户。
   - 用户确认要修复时，转到 `repair-policy` 技能；真机/sim2real 场景优先用 `diagnose-board` 的 playbook。

## 边界

- 不自动执行写操作、部署或板端/机械臂动作；`rdk_training_submit`、`rdk_artifact_promote`、`rdk_board_policy_start`、`rdk_board_arm_move` 等必须先向用户确认。
- 不编造证据；查不到就写“未查询到”，不要用推测填充。
- 常见症状到工具与 operationId 的对照见 `references/playbook.md`；目录以实时 `dobs_capabilities` 与平台工具返回为准。
