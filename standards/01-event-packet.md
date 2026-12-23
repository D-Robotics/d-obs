# 01 事件包抓拍格式 v1.0

一次告警、远程抓拍或人工取证产生的**可移植证据包**。它把「触发原因 + 触发前后的样本窗口 + 板卡快照」
封成一个 JSON 对象，既可以直接作为 d-obs 心跳的 `samples` 载荷，也可以独立存档、转 MCAP 或交给
外部工具回放。与 d-obs `/api/edge/heartbeat` 的样本形状保持一致，不引入第二套数据模型。

Schema：[`schemas/event-packet.schema.json`](schemas/event-packet.schema.json)　
样例：[`examples/event-packet.example.json`](examples/event-packet.example.json)（真机 X5，60 样本）

## 顶层字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `schemaVersion` | 是 | 固定 `"1.0"` |
| `kind` | 是 | 固定 `"edge-event-packet"` |
| `packetId` | 否 | 唯一 ID，建议 `<deviceId>-<UTC 时间>-<短随机>`；缺省由导出器生成 |
| `createdAt` | 否 | ISO 时间，导出时刻 |
| `device` | 是 | `{ id, model?, firmware?, agentVersion? }`，`id` 匹配 `^[a-z0-9][a-z0-9._-]{0,63}$` |
| `trigger` | 是 | 触发信息，见下 |
| `window` | 是 | 窗口元数据：`from`、`to`（epoch ms）、`sampleCount`（≤240），可选 `intervalHintSeconds`、`preSeconds`、`burstSeconds`、`truncated` |
| `samples` | 是 | 按 `ts` 升序的样本数组，≤ 240 条，见下 |
| `snapshot` | 否 | 板卡快照，字段与 `scripts/edge-setup.mjs snapshot --json` 同形（宽松：允许扩展字段） |
| `notes` | 否 | 自由文本，≤ 2000 字 |

### trigger

| 字段 | 说明 |
| --- | --- |
| `source` | `threshold`（阈值自动抓拍）/ `command`（平台下发的 `capture-burst`、`snapshot` 等命令）/ `manual`（人工取证）/ `burst`（`--burst` 显式抓拍） |
| `at` | 触发时刻，epoch ms |
| `reasons` | 最多 16 条字符串，如 `temp_c>85`、`disk>90`、`oom_kill_increase`、`psi>50` |
| `commandId` / `actor` | `source=command` 时可带命令 ID 与操作者 |

### samples

```json
{ "ts": 1798011043344, "metrics": { "cpu_percent": 16, "temp_c": 62.4, "app_fps": 29.5 } }
```

- `ts`：epoch 毫秒；同 `ts` 只保留一条（导出器去重）。
- `metrics`：键匹配 `^[A-Za-z_][A-Za-z0-9_.]{0,63}$`，单样本最多 **64** 个键（与 d-obs 服务端
  `METRIC_KEY_PATTERN` / `MAX_METRICS_PER_SAMPLE` 一致）；值为有限数值。
- 命名空间约定：`app_*` 为应用埋点（帧率、推理耗时等），`robot_*` 为机器人本体（电池、相机、IMU、电机等），
  其余为系统 / 板卡指标。
- 建议的窗口组成：`pre-trigger` 秒级环形缓冲（默认 60 秒，来自内存 + 磁盘 `ring.jsonl`）+
  1Hz 抓拍（默认 15 秒）+ 1 条快照摘要样本；总长超过 240 时保留最新 240 条并置 `truncated=true`。

### snapshot

与板端快照同形，常用字段：`model`、`os`、`kernel`、`arch`、`uptimeS`、`cpu`、`memory`、`disk`、
`thermal`、`bpu`、`pressure`、`network`、`topProcesses`、`logs`、`services`、`reliability`、
`findings`。其中：

- `findings[]`：`{ id, status: ok|warn|danger, label, detail }`
- `reliability`：`{ bootId, systemdState, watchdog, coredumps, oopsCount, edgeRestarts }`
- `logs`：`{ oomKill, dmesgMatchCount, dmesg[], journalErrorCount, journal[] }`

## 一致性要求（采集端 / 平台都要遵守）

1. 样本按 `ts` 升序；`window.from <= samples[0].ts`，`window.to >= samples[last].ts`。
2. `window.sampleCount === samples.length`。
3. 单样本指标超 64 或样本超 240 时必须**截断而不是报错**，并在 `window.truncated=true` 标记。
4. 时间统一 epoch ms（UTC），不带时区歧义；板卡时钟未校准时应先在 `trigger.reasons` 或 `notes` 说明。

## 导出与校验

```bash
# ring.jsonl + snapshot.json → 标准事件包（自动去重、排序、截断、校验）
node scripts/export-event-packet.mjs --ring ring.jsonl --snapshot snapshot.json \
  --device rdk-x5-01 --from 2026-12-23T07:00:00Z --to 2026-12-23T07:05:00Z \
  --trigger threshold --reason "temp_c>85" --out packet.json

# 只校验已有事件包
node scripts/export-event-packet.mjs --validate packet.json
```

真机实测（2026-12-23，rdk-x5-01）：60 条 1Hz 样本 + 快照（含 12 条 findings）→ 事件包约 13 KB，
字段全部通过 JSON Schema 校验；再经 `scripts/mcap-export.mjs` 导出为 60 条 message 的 MCAP（约 30 KB）。

## 版本策略

- `1.x`：只能新增**可选**字段，不改已有字段语义；消费方必须忽略不认识的字段。
- 不兼容变更（删字段、改语义、上限变化）→ 升 `2.0`。
