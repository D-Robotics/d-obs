---
name: repair-policy
description: 当诊断后需要修改策略、修复配置、重训、重新评测、重新部署或回滚时使用，例如“帮我修好”“改一下策略再训一次”“重训并部署”“修复这个问题”“回滚到上一版”“调整奖励/观测后验证”。半自动闭环：助手给方案、你确认后才执行写操作。
---

# 半自动修复与验证闭环

前置：已有诊断结论（`diagnose-board` 或 `diagnose-robot-run` 的报告）。**助手不自动改代码、不自动调参、不自动提交重训、不自动部署**；每一步写操作都先展示“要做什么、风险、回滚方式、验证指标”，得到用户明确确认后再执行。

## 流程

1. **选修复类型**（一次只改一类变量，避免无法归因）：
   - 板端/运行时：推理间隔、相机帧时间戳、遥测发布、温度/供电——先只读排查，必要时由用户在板上修复。
   - 观测/奖励/课程/超参：给出具体候选修改（文件、字段、旧值→新值、理由、预期影响的信号）；需要编辑仓库文件时先展示 diff 并征得同意，不直接落盘。
   - 数据：补采集、清洗、重新标注、调整数据集版本；用 `rdk_lineage_get` 确认来源。
   - 部署/版本：版本错配时优先回滚到已验收制品，而不是立刻重训。
2. **形成修复提案**（先不执行）：
   - 变更：改什么、为什么、对应哪条诊断证据。
   - 风险：`read-only` / `write` / `deploy` / `hardware`，以及失败时怎么回滚。
   - 验证：重训后用哪些指标验收（评测门禁、`rdk_retraining_advice` 的 verdict、动作 MAE、终止占比、全零观测占比、板端健康）。
   - 向用户确认；未确认前停在提案阶段。
3. **重训（确认后）**：
   - 用 `rdk_training_submit` 提交；参数来自诊断里的 `suggestedTraining` 或用户指定；记下新 `runId`。
   - 轮询 `rdk_training_status(newRunId)`；失败时用 `rdk_run_logs(newRunId)` 定位，回到第 1 步，不要连续盲目重提。
4. **评测门禁**：`rdk_evaluation_summarize(newRunId)`、`rdk_evaluations_list`、`rdk_runs_replay(newRunId)`；未通过就停止，不进入部署。
5. **部署预检**：`rdk_deployment_preflight`；确认制品 SHA 与评测通过的版本一致（`rdk_lineage_get`）。预检有阻塞项就停止并报告。
6. **板端验证（确认后）**：
   - `rdk_board_policy_stage` → `rdk_board_policy_load` → `rdk_board_policy_start`（三重安全开关；每一步单独确认）。
   - 观察 `rdk_board_sessions`、`rdk_telemetry_list`、`rdk_board_health`；再跑 `rdk_retraining_advice` 看三项信号是否回落。
   - 板端异常立即停止；`rdk_board_stop` / `rdk_board_arm_stop` 随时可用，但也要说明后再调用。
7. **回滚与收尾**：
   - 部署后效果变差：用 `rdk_deployment_version_switch` 生成回滚预检，确认后切回上一版并重新验证；保留失败证据。
   - 记录本次变更、验证结果与缺口；可把结论沉淀到 d-obs 数据中心或团队文档（需要用户确认）。

## 禁止事项

- 不在用户未确认时调用任何写工具：`rdk_training_submit`、`rdk_training_cancel`、`rdk_artifact_promote`、`rdk_deployment_*` 写操作、`rdk_board_policy_stage/load/start/reset`、`rdk_board_arm_move/gripper/stop`、`rdk_board_stop`、`rdk_device_connect/disconnect`、`rdk_project_create`、`rdk_dataset_register`、`rdk_model_register`。
- 不绕过三重安全开关、不降低安全阈值、不跳过评测门禁；急停与看门狗是本地安全，不依赖云端。
- 不声称“已修好”而没有重训/评测/板端遥测证据；证据不足时写“未验证”。
- 不把 d-obs 的 RSI 自进化（它改的是助手归因规则）当成修改机器人策略。
