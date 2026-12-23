# 04 诊断报告 schema v1.0（报告版本 3.3.0）

`render-diagnosis.mjs` 的输入 JSON 契约：结构化、可存档、可 diff 的「假设 × 证据」报告。
渲染器只读入这份 JSON 输出自包含 HTML（不加载外部资源、可离线打开、输入 ≤ 1 MB）。
字段级细节与插件内参考保持同步：`plugins/rdk-platform/skills/diagnose-board/references/report-schema.md`。

Schema：[`schemas/diagnosis-report.schema.json`](schemas/diagnosis-report.schema.json)　
样例：[`examples/diagnosis-report.example.json`](examples/diagnosis-report.example.json)（真实 X5 报告）

## 顶层结构

除 `title` 外**所有字段可省略**；缺省值以「未取得 / 证据不足」呈现。未知扩展字段允许存在（前向兼容）。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `title` | string | **必填**，报告标题 |
| `kind` | enum | `sim2real \| board \| run \| incident \| diagnosis` |
| `generatedAt` | string | ISO 时间，缺省为渲染时刻 |
| `subject` | object | `runId/projectId/modelId/artifactId/deviceId/target` 与 `timeWindow{from,to}` |
| `verdict` | object | `level: critical\|warning\|healthy\|unknown`、`headline`、`summary`、`confidence: high\|medium\|low 或 0–1` |
| `signals[]` | array | `{ id, label, value?, threshold?, unit?, direction?: above\|below, breached?, evidence?, source?, history?: number[], refs?: string[] }` |
| `series[]` | array | `{ id, label, unit?, threshold?, direction?, source?, note?, signalId?, points: [{t,v}] }`（<2 点的曲线被丢弃） |
| `topology` | object | `{ title?, nodes: [{id,label,role?,detail?,icon?,status?,target?,metrics?:[{label,value,tone?}],refs?}], links?: [{from,to,label?,status?}] }`（至少 2 节点才渲染） |
| `health` | object | `{ score?, note? }`；`score` 省略时按超阈信号占比、证据缺口数、低置信假设与结论置信度折算 |
| `timeline[]` | array | `{ at, until?, title, detail?, source?, kind?: info\|ok\|warn\|error, refs? }` |
| `evidence[]` | array | `{ source, tool?, time?, summary, detail?, status?: ok\|warn\|error\|missing, refs? }` |
| `hypotheses[]` | array | `{ title, confidence?, basis?: string[], missing?: string[], nextCheck?, refs? }` |
| `actions[]` | array | `{ title, detail?, risk?: read-only\|write\|deploy\|hardware, requiresConfirmation?, command?, status?, refs? }` |
| `gaps[]` | array | 字符串或 `{ text, refs? }` |
| `sources[]` | array | `{ name, connected?, note? }` |

## 判定规则（渲染器实现）

- `signal.breached` 省略时按 `direction`（默认 `above`）与 `value / threshold` 自动判断。
- `risk !== 'read-only'` 时 `requiresConfirmation` 默认 `true`；渲染器只展示标签，**不执行任何动作**。
- `action.command` 只是可复制文本，不代表已执行。
- `evidence[].status=missing` 与 `gaps` 会计入健康指数并显示为证据缺口。
- 每条结论应能通过 `refs`（`signal:id`、`series:id`、`evidence:n`、`hypothesis:n`、`gap:n`、`action:n`）
  回溯到证据；`render-diagnosis.mjs --snapshot` 会把板卡快照 findings 自动合并为 `evidence`（`source=board-snapshot`，
  `tool=snapshot:<id>`），`danger → error`、`ok → ok`，并把缺失项写进 `gaps`。

## 校验

```bash
node standards/validate.mjs standards/schemas/diagnosis-report.schema.json \
  standards/examples/diagnosis-report.example.json
node --test scripts/standards.test.mjs
```

## 兼容性

- 报告版本在 HTML 页脚显示（当前 `REPORT_VERSION = 3.3.0`）；`1.x` 语义下新增字段只能是可选字段。
- 渲染器必须在字段缺失时仍能产出可读报告（缺字段 ≠ 合法证据）；字段类型与 `schemas/diagnosis-report.schema.json` 一致。
