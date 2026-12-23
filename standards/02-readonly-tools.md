# 02 只读工具签名 v1.0

Agent 访问可观测平台（d-obs）与机器人学习平台的**只读契约**。目的是让「模型能看什么、怎么调、被拒绝时
报什么错」可以被第三方复核，也让其他可观测后端照着实现一个兼容的只读 MCP 适配器。

Schema：[`schemas/readonly-tools.schema.json`](schemas/readonly-tools.schema.json)　
样例：[`examples/readonly-tools.example.json`](examples/readonly-tools.example.json)（由 `dobs-bridge.mjs` 的
`tools` 导出直接生成）

## 1. 只读契约（调用前必须通过）

适配器在真正查询前，先探测后端 `GET /api/ops/observability/assistant/capabilities`，必须同时满足：

- `readOnlyExecutionSupported === true`
- `operations` 为数组，且**每一项** `mutating === false`、`id` 为字符串

任一不满足立即拒绝并返回 `dobs_read_only_contract_required`，不做任何执行。这样旧后端或未来误开的
写操作不会通过 Agent 到达设备/平台。

调用 `dobs_query` 时还要二次校验：`operationId` 必须存在于上述只读 operation 列表中，否则返回
`dobs_operation_denied`。后端实时目录（当前 134 个只读 operation、31 个分组）通过 `dobs_capabilities`
获取，**不写死在适配器里**。

## 2. d-obs 只读 MCP 工具（5 个）

传输：stdio，JSON-RPC 2.0，协议版本 `2024-11-05 / 2025-03-26 / 2025-06-18`。所有工具
`annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: <见下>, openWorldHint: true }`，
`inputSchema.additionalProperties = false`。

| 工具 | 用途 | 入参（required 加粗） | 幂等 | 备注 |
| --- | --- | --- | --- | --- |
| `dobs_status` | 检查真实连接、当前身份可见的只读查询数量、平台 AI 模型状态 | 无 | 是 | 未配置/鉴权失败返回真实错误码，不伪装成功 |
| `dobs_ask` | 用中文对话查询平台数据（复用平台 AI 助手） | **`message`** (string), `taskId` (string), `context` (object), `history` (≤12 条 `{role: user\|assistant, content}`) | 否 | 需要后端 `modelEnabled=true`；否则 `dobs_platform_model_unavailable_use_capabilities_and_query` |
| `dobs_capabilities` | 发现当前身份可查询的模块、operationId 与参数说明 | `group` (string), `search` (string) | 是 | 按 `group` / 全文 `search` 过滤 |
| `dobs_query` | 执行目录中某个只读 operationId，查指标/日志/链路/事件/设备/告警/事故/模型池 | **`operationId`**, `params` (object), `query` (object), `body` (object) | 是 | 仅允许 `mutating=false` 的 operation；否则 `dobs_operation_denied` |
| `dobs_tasks` | 列出当前身份的对话任务；带 `taskId` 时恢复历史与查询回执 | `taskId` (string) | 是 | 需要后端 `taskPersistenceSupported=true` |

校验上限：字符串参数 ≤ 16000 字符；`history` ≤ 12 条；单行 JSON-RPC 请求 ≤ 128 KB；响应 ≤ 8 MB。
错误返回统一为 `dobs_<snake_case>` 错误码（`isError: true`），便于模型区分「配置问题 / 参数问题 / 权限问题」。

## 3. 写操作边界（刻意不在本目录里）

- 平台写操作（如下发 `capture-burst` / `snapshot` / `restart-service` 命令）**不通过只读工具**，走
  `POST /api/ops/observability/collection-workspace/receivers/device-heartbeat/:deviceId/commands`，
  受命令白名单与回执/审计约束；Agent 只能在报告 `actions[]` 中给出建议命令，不能直接执行。
- 设备/平台注册、修改告警规则等同样不在只读范围内。

## 4. 学习平台侧（上游 Provider）

机器人学习平台自带的 MCP 适配器（`rdk_*` 工具，当前 63 个）由平台自己持有鉴权和权限，本插件只做
launcher（`mcp/learning-bridge.mjs`）并在平台未就绪时用 `rdk_platform_status` 返回真实原因。
它不属于本规范的「d-obs 只读目录」，但应遵守同一原则：只读工具加只读注解、写操作单独受控。

## 5. 第三方接入检查清单

1. `initialize` 返回 `protocolVersion` 与 `serverInfo`；`tools/list` 只暴露带 `readOnlyHint: true`、
   `destructiveHint: false` 的工具。
2. 每个工具都提供 `inputSchema`（`type: object`、`additionalProperties: false`）。
3. 有等价的 capability 探测，拒绝没有显式只读声明的后端。
4. 把本目录的 `tools[]` 导出为 `examples/readonly-tools.example.json` 同形 JSON 并通过 schema 校验：

```bash
node --test scripts/standards.test.mjs
```
