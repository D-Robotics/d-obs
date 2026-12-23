---
name: observability-query
description: 当用户要查询 d-obs 可观测平台的指标、日志、链路、告警、事故、设备、模型池、看板等数据时使用，例如“查最近一小时的异常”“看下错误日志”“设备在线吗”“模型池健康吗”“帮我查告警和事故”“这个服务最近怎么样”。
---

# 查询 d-obs 可观测平台

依赖连接器 `d-obs`（只读）。所有工具都受服务端只读契约约束，不能写入或执行变更。

## 流程

1. 先调用 `dobs_status` 确认连接、模型状态与可见分组。失败时按错误码处理：`dobs_not_configured` / `dobs_http_401` / `dobs_http_403` → 让用户在插件连接器里重新授权；不要重试同一失败请求。
2. 用 `dobs_capabilities` 发现准确 `operationId`：
   - 已知模块用 `group` 过滤，或用 `search` 搜关键词（如 `logs`、`metrics`、`incidents`、`devices`、`model-pool`、`boards`、`events`、`runs`）。
   - 不要凭记忆编造 `operationId`；以返回目录为准，并阅读 `parameters.params` / `query` / `body` 的说明。
3. 用 `dobs_query` 执行：`params` 填路径参数，`query` 填查询串，`body` 填请求体。只读 POST（如 `POST /api/ops/observability/boards/query`）是允许的。
   - 示例（设备心跳样本）：`{"operationId":"GET /api/ops/observability/devices/:deviceId/samples","params":{"deviceId":"rdk-x5-01"},"query":{"minutes":60}}`。`params` 直接放路径参数，不要再套一层 `params.params`，否则服务端返回 `invalid_operation_params`；`operationId` 必须是目录里的模板（带 `:deviceId`），不能自己拼具体设备 ID。
4. 需要自然语言总览且 `dobs_status` 显示 `modelEnabled: true` 时，可用 `dobs_ask`；追问传上次返回的 `taskId`。模型不可用时直接用 capabilities + query，不要反复尝试 `dobs_ask`。
5. 回答时给出实际数据与时间范围；保留 `truncated`、`sourceAvailability` 等截断与来源状态，不要把不完整结果说成完整数据。

## 常用入口（以当前身份 capabilities 实际返回为准）

- 总览：`GET /api/ops/observability/overview`
- 日志：`GET /api/ops/observability/logs`、`GET /api/ops/observability/logs/facets`
- 指标：`GET /api/ops/observability/metrics/catalog`、`metrics/query`、`metrics/anomalies`、`prom/query`
- 事故：`GET /api/ops/observability/incidents`、`incidents/summary`、`incidents/:alertKey/correlate`、`alerts/:alertKey/evidence`
- 事件：`GET /api/ops/observability/events/:eventId`（需要 UUID eventId）
- 设备：`GET /api/ops/observability/devices`、`devices/:deviceId/samples`
- 对象与运行：`GET /api/ops/observability/objects`、`runs/:locator`（locator 来自 overview，不能填原始 runId）
- 模型池：`GET /api/ops/observability/model-pool`、`gateway/traffic`
- 看板：`GET /api/ops/observability/boards`、`boards/templates`、`POST /api/ops/observability/boards/query`

## 只读边界

用户要求改配置、确认/静默事故、下发设备命令、创建或修改看板等写操作时，说明本插件只读，请到 d-obs 工作台操作或走平台的提案与审批流程。不要尝试用 `dobs_query` 执行变更操作。
