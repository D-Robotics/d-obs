# 03 MCAP 导出约定 v1.0

事件包（`kind=edge-event-packet`）与板卡样本可以导出为 **MCAP**，这是机器人/自动驾驶领域通用的开放
容器格式；Lichtblick、Foxglove、Rerun 等查看器以及 `@mcap/core` 等库都能直接读取，数据不绑定任何
一家厂商或云端账号。

实现：`scripts/mcap-export.mjs`（零依赖，顺序数据段，无 chunk / 无 summary，CRC 关闭）。

## 1. 文件布局

```
MAGIC(8)
Header            profile = "d-obs/edge-event/1", library = "d-obs-mcap-export 1.0.0"
Schema 1          name = "d-obs.edge.sample.v1",   encoding = "jsonschema"
Channel 1         topic = "/rdk/<deviceId>/sample",  message_encoding = "json"
Message × N       log_time = publish_time = ts(ms) × 1_000_000，data = {"ts": <ms>, "metrics": {...}}
Schema 2          name = "d-obs.edge.snapshot.v1", encoding = "jsonschema"      （事件包带 snapshot 时）
Channel 2         topic = "/rdk/<deviceId>/snapshot", message_encoding = "json"
Message × 1       data = snapshot JSON
Metadata          name = "d-obs.edge.event"，见下
DataEnd           data_section_crc = 0（不校验）
Footer            summary_start = 0, summary_offset_start = 0, summary_crc = 0
MAGIC(8)
```

- Schema 的 `data` 是 JSON Schema 文本（`jsonschema` 编码），便于查看器校验/提示字段；
  `sample` 的 schema 为 `{type: object, required: [ts, metrics], ...}`。
- Message 的 `data` 为 **无长度前缀** 的 UTF-8 JSON（记录长度本身界定边界）；`Schema.data` 才带 uint32 前缀。
- 时间：`log_time`/`publish_time` 为纳秒，取样本 `ts`（毫秒）× 1e6；快照消息取 `window.to`（缺省 `trigger.at`）。

## 2. Metadata `d-obs.edge.event`

| key | 说明 |
| --- | --- |
| `packetId` | 事件包 ID |
| `schemaVersion` | 事件包版本（`1.0`） |
| `deviceId` / `model` / `firmware` / `agentVersion` | 设备信息 |
| `triggerSource` | `threshold` / `command` / `manual` / `burst` |
| `triggerReasons` | 触发原因，`;` 连接 |
| `windowFrom` / `windowTo` | 窗口起止（epoch ms） |
| `sampleCount` | 样本数 |
| `exportedAt` | 导出时刻（ISO） |

## 3. 用法

```bash
# 事件包 → MCAP
node scripts/mcap-export.mjs --packet standards/examples/event-packet.example.json --out event.mcap

# ring.jsonl → MCAP（无事件包元数据时）
node scripts/mcap-export.mjs --ring ring.jsonl --device rdk-x5-01 --out samples.mcap
```

## 4. 兼容性与边界（诚实说明）

- **已用官方解析器验证**：`@mcap/core@2.x` 的 `McapStreamReader` 能顺序读出全部 schema / channel /
  message / metadata；样例为 60 样本 + 1 快照 = 61 条 message、2 个 channel、30,269 字节。
- 当前导出器不写 chunk、message index 与 summary 段；**按流顺序读取**的查看器/工具可用；
  需要随机访问或索引的查看器（如 Foxglove 的大文件跳转）应走后续版本（v1.1 计划：chunk + summary）。
- 不做压缩；1 秒 × 1 小时的 24 键样本约 2 MB 量级，事件包窗口（≤240 样本）通常 < 100 KB。
- 导出的是「已发生的事实」：`metrics`、快照与触发原因，不含推断或结论；结论在诊断报告里。

## 5. 与其他工具的配合

| 场景 | 工具 | 是否需要云端 |
| --- | --- | --- |
| 本地打开 MCAP 看曲线/3D/相机 | Lichtblick（免费开源，MPL-2.0 开放核心）或 Foxglove 桌面版 | 否 |
| 自动化分析 / 二次开发 | `@mcap/core`、mcap CLI、Python `mcap` | 否 |
| 车队级录制管理、跨设备检索 | 不在 MCAP 规范内，也不依赖 Foxglove 云端；由 d-obs 事件包 + 索引承担 | — |

注意 Lichtblick 只覆盖本地回放层，不提供 Foxglove 商业版的云端数据平台（车队录制上传/索引/检索）
与部分性能优化、AI 能力（详见 `docs/open-source.md`）。
