# 诊断对照表

> 平台工具名与 d-obs operationId 可能随版本变化；执行前用 `dobs_capabilities` 和平台工具实际返回确认。租户身份只能看到租户可见的操作。

## 训练失败 / 无结果

- 平台：`rdk_runs_list` → `rdk_training_status` → `rdk_run_logs` → `rdk_retraining_advice`；怀疑资源问题时用 `rdk_training_preflight`、`rdk_compute_resources_list`。
- 可观测：`dobs_capabilities` 搜 `events` / `logs` / `metrics`；查 `GET /api/ops/observability/logs`（按服务与关键词/runId）、`GET /api/ops/observability/events/:eventId`（若事件带 eventId）、`GET /api/ops/observability/metrics/query`、`GET /api/ops/observability/incidents`（同时段事故）。

## 部署预检失败 / 部署未通过

- 平台：`rdk_deployment_status`、`rdk_deployment_history`、`rdk_deployment_preflight`、`rdk_artifacts_list`、`rdk_lineage_get`。
- 可观测：`GET /api/ops/observability/objects`（按制品/设备查对象画像）、`logs`（部署服务错误）、`devices/:deviceId/samples`（板端温度/电量/资源）、`incidents`。

## 板端离线 / 板端异常

- 平台：`rdk_board_health`、`rdk_board_station_status`、`rdk_device_discover`、`rdk_board_onboarding_preflight`。
- 可观测：`GET /api/ops/observability/devices`、`devices/:deviceId/samples`、`GET /api/ops/observability/rdk-logs/targets`、`rdk-logs/captures`（已有采集证据时）、`logs`。

## 评测指标异常

- 平台：`rdk_evaluations_list`、`rdk_runs_replay`、`rdk_telemetry_list`、`rdk_evaluation_summarize`、`rdk_retraining_advice`。
- 可观测：`GET /api/ops/observability/metrics/query`、`runs/iteration-cycle`、`quality/summary`。

## 通用可观测入口

- 总览：`GET /api/ops/observability/overview`
- 事故：`GET /api/ops/observability/incidents`、`GET /api/ops/observability/incidents/:alertKey/correlate`
- 日志：`GET /api/ops/observability/logs`
- 指标：`GET /api/ops/observability/metrics/query`、`GET /api/ops/observability/metrics/anomalies`
- 设备：`GET /api/ops/observability/devices`、`GET /api/ops/observability/devices/:deviceId/samples`
- 对象：`GET /api/ops/observability/objects`
- 运行链路：`GET /api/ops/observability/runs/:locator`（locator 来自 overview，不能填原始 runId）

## 证据分级建议

- **已证实**：平台工具或 d-obs 查询直接返回的状态、错误码、时间点。
- **推断**：多个证据一致但缺少直接因果，例如“板端离线期间温度持续超阈值”。
- **证据缺失**：查询失败、无权限、数据源不可用或时间窗内无记录；明确写出来，不补猜测。
