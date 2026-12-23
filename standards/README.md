# d-obs 边缘可观测与诊断标准 v1.0

本目录是 d-obs 与 RDK 板卡之间的**开放接口约定**：其他厂商的采集端、查看器、诊断工具可以照着接，
不需要部署我们的服务端；也是本仓库内部实现（`tools/edge-agent.mjs`、`server/monitoring/*`、
`plugins/rdk-platform/*`）必须遵守并自测的契约。许可证 Apache-2.0（仓库根 `LICENSE`）。

## 四份规范

| 编号 | 文档 | 机器可读 schema | 实现 | 校验命令 |
| --- | --- | --- | --- | --- |
| 01 | [事件包抓拍格式](01-event-packet.md) | [`schemas/event-packet.schema.json`](schemas/event-packet.schema.json) | `scripts/export-event-packet.mjs`、`tools/edge-agent.mjs` | `node standards/validate.mjs schemas/event-packet.schema.json examples/event-packet.example.json` |
| 02 | [只读工具签名](02-readonly-tools.md) | [`schemas/readonly-tools.schema.json`](schemas/readonly-tools.schema.json) | `plugins/rdk-platform/mcp/dobs-bridge.mjs` | `node standards/validate.mjs schemas/readonly-tools.schema.json examples/readonly-tools.example.json` |
| 03 | [MCAP 导出约定](03-mcap-export.md) | —（输出由 MCAP 官方规范约束） | `scripts/mcap-export.mjs` | 见 03 文档；`scripts/standards.test.mjs` |
| 04 | [诊断报告 schema](04-diagnosis-report.md) | [`schemas/diagnosis-report.schema.json`](schemas/diagnosis-report.schema.json) | `plugins/rdk-platform/scripts/render-diagnosis.mjs`（v3.3.0） | `node standards/validate.mjs schemas/diagnosis-report.schema.json examples/diagnosis-report.example.json` |

## 三条硬约束（所有实现都要满足）

1. **只读优先**：Agent 可见的工具 `annotations.readOnlyHint=true` 且 `destructiveHint=false`；
   任何写操作只能通过独立的命令白名单通道、带回执与审计，不能混进只读工具面。
2. **上限可预期**：单样本 ≤ 64 指标、单事件包 ≤ 240 样本，超出按固定优先级截断并在 `window.truncated` 标记。
3. **证据可机读**：结论必须挂证据（事件包 / 快照 findings / 报告 `evidence[].refs`），报告与事件包都有
   版本号（`schemaVersion` / `REPORT_VERSION`），跨版本时显式声明。

## 示例与校验

```bash
# 用真机数据生成事件包（ring.jsonl + snapshot）
node scripts/export-event-packet.mjs --ring ring.jsonl --snapshot snapshot.json \
  --device rdk-x5-01 --trigger manual --out standards/examples/event-packet.example.json

# 校验 + 转 MCAP
node standards/validate.mjs standards/schemas/event-packet.schema.json standards/examples/event-packet.example.json
node scripts/mcap-export.mjs --packet standards/examples/event-packet.example.json --out event.mcap

# 全部回归（含工具签名与报告）
node --test scripts/standards.test.mjs
```

`examples/` 下三份样例都来自真实 X5 板卡（2026-12-23）与本地 d-obs 实例，未手工编造字段。
