# 诊断报告 JSON 字段说明

`scripts/render-diagnosis.mjs` 读取一个 JSON 对象并输出自包含 HTML。除 `title` 外所有字段都可省略，缺省值会以“未取得/证据不足”呈现；数组字段里的字符串都会被 HTML 转义。

```json
{
  "title": "报告标题（必填）",
  "kind": "sim2real | board | run | incident | diagnosis",
  "generatedAt": "ISO 时间（缺省为渲染时刻）",
  "subject": {
    "runId": "", "projectId": "", "modelId": "", "artifactId": "", "deviceId": "", "target": "",
    "timeWindow": { "from": "ISO 时间", "to": "ISO 时间" }
  },
  "verdict": {
    "level": "critical | warning | healthy | unknown",
    "headline": "一句话结论",
    "summary": "2–4 句说明，包含证据完整度与主要不确定性",
    "confidence": "high | medium | low 或 0–1 数值"
  },
  "signals": [
    {
      "id": "action-mae",
      "label": "信号名称",
      "value": 0.41,
      "threshold": 0.25,
      "unit": "（可选：ratio 表示 0–1 比例并按百分比显示；% 表示数值已是百分数；或其它单位）",
      "direction": "above | below",
      "breached": true,
      "evidence": "数值来源与样本量",
      "source": "rdk_retraining_advice",
      "history": [0.22, 0.26, 0.31, 0.38, 0.41]
    }
  ],
  "series": [
    {
      "id": "action-mae",
      "label": "曲线名称",
      "unit": "（可选：ratio / % / 其它）",
      "threshold": 0.25,
      "direction": "above | below",
      "source": "rdk_runs_replay",
      "note": "一句话说明",
      "signalId": "action-mae",
      "points": [ { "t": "ISO 时间", "v": 0.22 } ]
    }
  ],
  "topology": {
    "title": "链路拓扑",
    "nodes": [ { "id": "board", "label": "X5 板端", "role": "x5-lab-02", "detail": "补充说明", "icon": "board | agent | cloud | platform | raw | spark", "status": "ok | warn | danger | muted", "target": "layer:signals", "metrics": [ { "label": "SoC 温度", "value": "62.4 °C", "tone": "ok | warn | danger | muted" } ], "refs": ["signal:action-mae"] } ],
    "links": [ { "from": "board", "to": "dobs", "label": "心跳", "status": "ok" } ]
  },
  "health": { "score": 72, "note": "可选；省略时按信号/缺口/置信度折算并展示逐项扣分明细" },
  "timeline": [
    { "at": "ISO 时间", "until": "（可选）ISO 时间，事件结束时刻；省略时按到下一事件的间隔显示", "title": "事件", "detail": "说明", "source": "工具或 operationId", "kind": "info | ok | warn | error" }
  ],
  "evidence": [
    { "source": "学习平台 | d-obs | …", "tool": "工具名或 operationId", "time": "ISO 时间", "summary": "摘要", "detail": "可展开的原始片段", "status": "ok | warn | error | missing" }
  ],
  "hypotheses": [
    { "title": "根因假设", "confidence": "high | medium | low 或 0–1", "basis": ["支持依据"], "missing": ["缺失证据"], "nextCheck": "下一步只读验证" }
  ],
  "actions": [
    { "title": "步骤", "detail": "说明", "risk": "read-only | write | deploy | hardware", "requiresConfirmation": true, "command": "可复制的工具调用", "status": "recommended | pending-confirmation | blocked-by-retrain" }
  ],
  "gaps": ["证据缺口说明"],
  "sources": [ { "name": "学习平台", "connected": true, "note": "补充说明" } ]
}
```

## 规则

- `breached` 省略时按 `direction` 与 `value/threshold` 自动判断；`direction` 默认 `above`。
- `signals[].history`（≥2 个数值）会在信号行内渲染迷你趋势线；`series[].points` 少于 2 个点的曲线会被丢弃。
- `topology` 至少 2 个节点才会渲染；`links` 按相邻节点顺序匹配，缺省时沿用上游节点状态。
- `health.score` 省略时由渲染器折算：超阈信号占比、证据缺口数、低置信假设与结论置信度；它不是平台官方 SLA，页面会标注口径。
- 没有 `value` 或 `threshold` 的信号会显示“未取得数值/未配置阈值”，不显示进度条。
- `risk` 不是 `read-only` 时默认 `requiresConfirmation: true`；渲染器只展示标签，不执行任何动作。
- 报告中的 `command` 只是可复制文本，不代表已经执行。
- 输入文件不超过 1MB；HTML 不加载任何外部资源，可离线打开。

## 命令行

```bash
node scripts/render-diagnosis.mjs --input diagnosis.json --out report.html [--snapshot snapshot.json] [--json] [--open]
```

- `--snapshot`：`scripts/edge-setup.mjs snapshot --json --out snapshot.json` 的输出。合并规则（不改原 JSON，手写条目优先）：`findings[]` → `evidence[]`（`source: "board-snapshot"`，`tool: "snapshot:<id>"`，`detail` 带分区温度 / Top 进程 / dmesg / journal 原文，danger→error）；`thermal.maxC`、`disk.percent`、`memory.usedPercent`、`pressure` 峰值、`cpu.load1`（阈值 2×核数）、`topProcesses[0].cpuPercent` → 带阈值的 `signals`（`id` 前缀 `snapshot-`）；读不到的项写进 `gaps`；`sources` 追加 `board-snapshot`。已存在的同 `id` 信号、同 `tool` 证据不会重复添加。
- `--json`：stdout 输出 `{ ok, out, bytes, signals, breached, evidence, actions }`。
- `--open`：macOS 下用默认浏览器打开报告。
- 退出码：0 成功；1 输入无效（含快照文件缺失/非法）；2 参数缺失。
- HTML 为分层单页：`#layer-verdict`、`#layer-signals`、`#layer-hypotheses`、`#layer-evidence`、`#layer-timeline`、`#layer-gaps`、`#layer-actions`、`#layer-raw`；兼容 `?tab=signals|timeline|evidence|actions|raw` 与 `?theme=light|dark|auto`。

## 跳转与交叉引用（refs / target）

报告是一张网，不是一堆并列卡片。每个条目都有稳定锚点，可被页内引用、外部深链和旧 `?tab=` 链接定位。

**锚点规则**（渲染器自动分配，冲突时追加 `-2`）：

| 条目 | 锚点 | 示例 |
| --- | --- | --- |
| 信号 | `sig-<signal.id>` | `#sig-temp-c` |
| 证据 | `ev-<序号>` | `#ev-2` |
| 证据来源分组 | `evsrc-<来源名>` | `#evsrc-d-obs` |
| 假设 / 动作 / 缺口 / 事件 | `hyp-N` / `act-N` / `gap-N` / `tl-N` | `#hyp-1` |
| 趋势曲线 | `series-<series.id>` | `#series-temp_c` |
| 拓扑节点 / 数据源 | `node-<id>` / `src-<name>` | `#node-board` |
| 信息层 | `layer-*` | `#layer-evidence` |

**`refs`**（可选，字符串数组）写在 `signals` / `evidence` / `hypotheses` / `actions` / `gaps` / `timeline` / `topology.nodes` / `sources` 上，渲染成带类型前缀的跳转 chip。语法为 `类型:键`：

- `signal:<id 或 label>`、`evidence:<序号 或 tool>`、`hyp:<序号>`、`action:<序号>`、`gap:<序号>`、`timeline:<序号>`、`series:<id 或 label>`、`node:<id 或 label>`、`source:<name>`、`evsrc:<name>`、`layer:<verdict|signals|hypotheses|evidence|timeline|gaps|actions|raw>`
- 也可以直接写锚点 id（如 `sig-temp-c`）。
- **解析不到就丢弃**，不会渲染成死链；同一目标只出现一次。

**`topology.nodes[].target`**：显式指定节点点击后跳到哪（语法同 `refs`）。省略时按节点 `label` 自动匹配证据来源分组。

**自动接上的跳转**（无需写数据）：

- 快照 4 个 KPI 卡、健康指数环 → 对应信息层。
- 数据源行 → 该来源的证据分组。
- `signal.source` / `timeline.source` / `series.source` 文本 → 匹配到的证据条目或证据分组。
- `series[].signalId` → 曲线与信号互相引用（双向自动生成 refs）。

**`gaps`** 支持两种写法：字符串（无引用）或 `{ "text": "...", "refs": [...] }`。

**深链行为**：点击或直接打开 `#anchor` 时会自动展开祖先 `<details>`（如"其余假设"）、解除被证据筛选隐藏的分组、滚动定位并高亮 2.2 秒；`?tab=<name>` 旧链接继续可用。

## 页面骨架

渲染器固定输出应用外壳，不受数据影响：

- `.app` 两栏网格：左侧 `.sidebar`（桌面 `position:sticky; height:100vh`）+ 右侧 `.main`。
- 侧边栏内容：品牌、报告身份卡（`kind` / `title` / 结论徽标 / 置信度 / 健康指数）、两级目录、图例。
- 目录是**两级手风琴**：8 个信息层按"回答什么问题"归入 4 组，默认只展开当前正在读的那一组。
  | 组 | 说明 | 包含的信息层 |
  |---|---|---|
  | 判断 | 发生了什么 | 01 结论、02 关键信号 |
  | 归因 | 为什么 | 03 根因假设、04 证据链 |
  | 过程 | 怎么演变 · 还缺什么 | 05 事件时间线、06 数据缺口 |
  | 行动 | 下一步 · 可复核 | 07 修复计划、08 原始数据 |
  - 组头是 `<button class="toc-group-head">`（`aria-expanded` / `aria-controls`），折叠时显示该组摘要徽标（结论等级 / `N 假设` / `N 事件` / `N 动作`），展开后隐藏提示与徽标。
  - 滚动或跳转时自动展开命中项所在组并收起其它未固定的组；手动点过的组会被记住（`pinnedGroups`），不会被自动收起。
  - 面包屑格式为 `序号 / 组名 / 层名`（窄屏隐藏组名）。
- `.main` 内是吸顶 `.topbar`（移动端汉堡按钮 + 当前层面包屑 + 主题/复制/打印）与 `.page` 内容区。
- 窄屏（≤1020px）侧边栏变为固定定位抽屉：顶栏汉堡按钮或 `Esc` 唤出/关闭，遮罩点击关闭，选中目录项后自动收起并锁定背景滚动。
- 打印时侧边栏、顶栏与交互控件全部隐藏，内容按流式排布。

## 可视化口径

渲染器固定遵循下面几条，避免"图好看但读不出结论"：

- **曲线颜色只表示指标身份**（`s1…s6` 六色循环，刻意避开红/绿/橙三种状态色）。是否超阈由三处共同表达：卡片上的「超过阈值 / 阈值内」徽标、阈值虚线（超阈时变红）、标题旁的色点。
- **Y 轴只跟随数据区间**：阈值落在数据区间之外时不会拉伸坐标轴，而是把阈值线画在绘图区边缘并标注 `阈值 X ↑ 高于当前区间` / `↓ 低于当前区间`；卡片右上角同时给出 `阈值` 统计（`余量` / `超出`）。
- **所有曲线共用同一时间轴**：只要 `points[].t` 都能解析为时间，就按全局最小/最大时刻对齐 X 轴；任一图表移动鼠标或聚焦数据点，所有图表同步到同一时刻读数（`data-keymode="time"`，无法解析时退化为按序号 `index` 同步）。
- **健康指数必须可验证**：本地折算时渲染 `<details class="health-why">`，列出每一项的扣分、权重与跳转入口，并给出满分条与扣分条；`health.score` 由数据源直接给出时不伪造推导，只标注来源。
- **假设必须有覆盖度**：`hypotheses[].refs` 中指向证据的引用会汇成「假设 × 证据覆盖」矩阵，单元格可跳转；未被任何假设引用的证据单独列出。证据卡片带 `E<n>` 编号作为矩阵列名。
- **时间线表达时长**：`timeline[].until` 给出结束时刻时渲染持续区间条并标注时长；省略时按到下一事件的间隔显示，间隔不足 1 分钟不标注以免噪声。层首另有事件密度条，按 `kind` 着色。
- **拓扑节点带量化指标**：`topology.nodes[].metrics` 渲染成带状态色的键值卡片（最多 4 个），层首汇总各状态节点数。
