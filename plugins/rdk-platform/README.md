# RDK 机器人平台助手（rdk-platform）

一个 WorkBuddy 通用平台插件：用同一个插件接入 **RDK 可观测平台（d-obs）** 与 **机器人学习平台**，让在 WorkBuddy 里开发机器人的用户可以直接查询指标、日志、链路、告警、事故、设备与模型池，运行平台既有的训练/评测/部署工具，并对失败做跨平台证据诊断。

## 组件

| 组件 | 位置 | 说明 |
| --- | --- | --- |
| 清单 | `.codebuddy-plugin/plugin.json` | WorkBuddy 插件清单，声明两个连接器与展示信息 |
| 连接器 `d-obs` | `mcp/dobs-bridge.mjs` | 只读 MCP 桥，5 个工具：`dobs_status` / `dobs_capabilities` / `dobs_query` / `dobs_ask` / `dobs_tasks`；从 WorkBuddy 授权表单注入的环境变量读取地址与令牌 |
| 连接器 `robot-learning` | `mcp/learning-bridge.mjs` + `mcp/learning-platform.mjs` | 发现并启动机器人学习平台自带的 MCP（`services/duck-lab-mcp/server.ts`，完整模式 63 个 `rdk_*` 工具）；未就绪时提供 `rdk_platform_status` 兜底工具说明原因 |
| 技能 `connect-platform` | `skills/connect-platform/SKILL.md` | 接入向导与连接自检 |
| 技能 `observability-query` | `skills/observability-query/SKILL.md` | d-obs 只读查询方法与常用入口 |
| 技能 `diagnose-robot-run` | `skills/diagnose-robot-run/SKILL.md` | 训练/评测/部署/板端失败的跨平台证据诊断，附 `references/playbook.md` |
| 技能 `diagnose-board` | `skills/diagnose-board/SKILL.md` | 真机 / sim2real 诊断：遥测阈值、板端健康、d-obs 设备证据，生成交互式 HTML 诊断报告；附 `references/playbook.md`、`report-schema.md`、样例 JSON/HTML 与真实 X5 样例 `live-x5-report.*` |
| 技能 `repair-policy` | `skills/repair-policy/SKILL.md` | 半自动修复闭环：修复提案 → 确认 → 重训 → 评测门禁 → 部署预检 → 板端验证 → 回滚 |
| 技能 `edge-setup` | `skills/edge-setup/SKILL.md` | 端侧接入引导：USB-C 发现板卡、只读 `inspect` 前置检查、X5 上 edge-agent / board-agent 部署计划与连通性检查 |
| 配置脚本 | `scripts/platform-setup.mjs` | `detect` / `configure` / `check`，写入 `~/.config/rdk-platform/learning.json` |
| 报告渲染器 | `scripts/render-diagnosis.mjs` | 读取诊断 JSON，输出自包含交互式 HTML 报告（分栏、证据筛选、信号阈值条、时间线、深色主题、复制与打印） |
| 端侧脚本 | `scripts/edge-setup.mjs` | `bootstrap` 一条命令接入板卡（发现 → SSH 免密 → 校时 → 离线装 Node → 注册设备 → 部署并启动 edge-agent（默认 5s 采样、60s 秒级环形缓冲 + 24h 本地落盘）→ 首报验证 → 可选自检报告）；`snapshot` 增加重启/看门狗/coredump/内核 Oops 证据；`discover` 发现 USB-C 直连板卡（192.168.128.0/24）；`inspect` SSH 只读检查板卡（Node/时钟/NTP/温度/磁盘/服务）；`snapshot` 单次 SSH 深度快照（分区温度/频率/负载/BPU/网卡/PSI/Top 进程/dmesg/journal/OOM + findings，约 1s）；`plan` 输出部署计划；`check` 探测学习平台、d-obs 与板卡 |
| 端侧资产 | `assets/edge/` | 插件内置的板端资产：`edge-agent.mjs`、`edge-app-metrics.mjs`、`edge-robot-metrics.mjs`、`rdk-edge-agent.service`（与 d-obs 仓库 `tools/`、`ops/edge-agent/` 源文件保持一致，测试会校验） |
| 授权表单 | `ai.workbuddy/token-schema.json` | d-obs 地址、令牌、认证方式、租户 ID 字段 |

## 前置条件

- WorkBuddy 桌面端（本地插件市场 `workbuddy-plugins-local`）。
- Node.js >= 22（`mcp.json` 的 `command` 为 `node`，使用 PATH 中的 Node）。
- 可访问的 d-obs 服务；本地默认 `http://127.0.0.1:47110`（也可填工作台地址 `http://127.0.0.1:47110/ops-observability` 或完整的 `/api/ops/mcp` 地址）。
- 机器人学习平台仓库（`@d-robotics/robot-learning-platform`），已执行 `npm ci`，且 Node 满足其 `package.json` 的 `engines.node`。本地平台服务默认 `http://127.0.0.1:18102`。

## 安装

插件源在本仓库 `plugins/rdk-platform/`。复制到 WorkBuddy 本地插件市场并注册：

```bash
mkdir -p ~/.workbuddy/plugins/marketplaces/workbuddy-plugins-local
cp -R plugins/rdk-platform ~/.workbuddy/plugins/marketplaces/workbuddy-plugins-local/
# 如本机有 plugin-creator 校验脚本，可执行：
# python3 <plugin-creator>/scripts/validate_plugin.py ~/.workbuddy/plugins/marketplaces/workbuddy-plugins-local/rdk-platform
# python3 <plugin-creator>/scripts/register_plugin.py ~/.workbuddy/plugins/marketplaces/workbuddy-plugins-local/rdk-platform
```

注册后刷新 WorkBuddy 插件页，在本地市场安装并启用「RDK 机器人平台助手」。

## 首次连接

### 1. 授权 d-obs 连接器

在插件连接器里打开「d-obs 可观测平台」授权表单，填写：

| 字段 | 说明 |
| --- | --- |
| `DOBS_URL` | d-obs 服务根地址（本地 `http://127.0.0.1:47110`），也可填工作台地址或完整的 `/api/ops/mcp` 地址；只有反向代理把 d-obs 挂在子路径时才带路径前缀 |
| `DOBS_TOKEN` | 管理员令牌、SSO 会话或租户令牌，只保存在本机加密存储 |
| `DOBS_AUTH_TYPE` | `admin`（默认）/ `sso` / `tenant`，可留空 |
| `DOBS_TENANT` | 仅 SSO 租户组员或租户令牌需要，可留空 |

授权后对助手说「检查平台连接」，它会调用 `dobs_status` 验证真实连接。`dobs_status` 成功时桥接会把连接（URL + 令牌）以 0600 缓存到 `~/.config/rdk-platform/dobs.json`，之后 `edge-setup bootstrap` 注册新设备、`check` 查设备数时可直接复用，不需要再手工填；设置 `RDK_PLATFORM_NO_DOBS_CACHE=1` 可关闭缓存。

> 也兼容已有的 `~/.config/d-obs-agent/connection.json`（`dobs-agent` 插件的连接文件）；环境变量未配置时自动回退到该文件。

### 2. 连接机器人学习平台

机器人学习平台 MCP 在本机启动，不需要把令牌填进对话。对助手说「连接机器人学习平台」或「检查平台连接」，`connect-platform` 技能会：

1. 调用 `rdk_platform_status`；若返回 `learning_platform_not_configured`：
2. 运行 `node scripts/platform-setup.mjs detect` 查找本机仓库（支持 `RDK_ROBOT_LEARNING_PLATFORM_ROOT`、`~/.config/rdk-platform/learning.json`、已有 `~/.config/rdk-robot-learning-platform/plugin.json`、当前目录祖先及主目录/当前目录下 3 层内名称含 `robot-learning` 的仓库）；
3. 运行 `node scripts/platform-setup.mjs configure --root <仓库路径>` 写入 `~/.config/rdk-platform/learning.json`（0600）；
4. 提醒用户**新开对话或重新启用 robot-learning 连接器**，之后 `rdk_platform_status` 返回平台服务健康与身份信息。

平台服务未启动时，在仓库内运行 `npm start`。

远程学习平台需要登录凭据时，不要发到对话里。可在本机执行：

```bash
RDK_PLATFORM_LEARNING_COOKIE='...' node scripts/platform-setup.mjs configure --root <仓库路径> --base-url https://学习平台地址
# 或 RDK_PLATFORM_LEARNING_USERNAME / RDK_PLATFORM_LEARNING_PASSWORD
```

凭据只写入本机 0600 配置文件，由桥接进程映射为平台 MCP 读取的 `RDK_SIM2REAL_MCP_*` 环境变量。

## 一键接入板卡（USB-C）

装好插件、授权 d-obs（并已成功调用过一次 `dobs_status`）后，把板卡用 Type-C 连上电脑，直接说「把板子接进来」，或自己运行：

```bash
node scripts/edge-setup.mjs bootstrap [--report onboarding.html]
```

零参数即可跑完：发现板卡 → 配置 root 免密 SSH → 校准时钟 → 板卡缺 Node 时离线安装 v22.12.0 → 在 d-obs 注册设备并签发 token → 部署 edge-agent / 埋点助手 / 机器人指标助手 / systemd 单元并启动（默认 5 秒采样间隔，可用 `--interval <5-3600>` 调整）→ `--once` 冒烟并确认 d-obs 设备在线且样本入库。每一步幂等，失败修好后直接重跑，不会重复安装或丢设备身份。

| 情况 | 要做什么 |
| --- | --- |
| 板卡还不能免密 SSH | 加 `--password <板卡密码>`（或先执行一次 `ssh-copy-id root@<板卡>`）；本机有 sshpass 用 sshpass，没有则用 macOS 自带 expect |
| 想先看会做什么 | 加 `--dry-run`：只读预演，不改板卡与 d-obs |
| 想调整采样间隔 | 加 `--interval 10`（默认 5 秒；也可在 d-obs 工作台用 `set-interval` 下发，范围 5–3600 秒） |
| d-obs 在 `127.0.0.1` | 自动把板卡上报地址换成同 USB 网段的本机地址（如 `192.168.128.100`）；也可用 `--board-report-url` 显式指定 |
| 板卡已有设备 ID | 默认沿用 `/etc/default/rdk-edge-agent` 里的 `RDK_DEVICE_ID`（如 `rdk-x5-01`），也可用 `--device-id` 指定；默认规则是 `rdk-<型号>-<IP 末段>`（X5 直连 = `rdk-x5-10`） |
| 已有设备 token、不想让插件注册 | `--device-token-file <file>`（配合 `--device-id` / `RDK_DEVICE_ID`） |
| 板卡不能访问外网下 Node 包 | 在有网的机器下载 `node-v22.12.0-linux-arm64.tar.gz`，用 `--node-tarball <file>` 传入 |
| 想要一份接入结果报告 | 加 `--report onboarding.html`：把每一步证据 + 板卡深度快照合并成可交互的自检报告（可视为诊断报告的「接入版」） |

`--json` 输出结构化结果（步骤状态、设备 ID、验证结果、报告路径）；退出码 0 表示全部步骤通过。板卡侧的人工排查与快照（`inspect`/`snapshot`）、学习平台 board-agent 安装（`plan` 的 boardAgent 步骤）保持原有分步命令。

## 使用示例

- 「检查平台连接」/「平台怎么配置」
- 「查一下最近一小时平台主要异常」「列出离线设备及最近日志」「模型池健康吗」
- 「看下这个 run 为什么失败，结合可观测平台的日志和指标一起看」
- 「部署没通过，帮我查平台证据和板端遥测」
- 「板端 X5 离线了，看下设备和最近日志」
- 「真机走两步就摔，帮我看看 sim2real 哪里出了问题，生成诊断报告」
- 「按这个诊断修一下策略，重训并验证」
- 「怎么把这块 X5 接进平台？检查一下端侧接入状态」

真实案例（同目录，离线可开）：
- `x5-vision-deck.html` —— 7 页 16:9 演示 deck（自动播放 / ← → 翻页 / R 重播 / A 开关自动 / 数字键跳页），用这块 X5 的真实数据六步讲清一次排障；
- `case-x5-vision.html` —— 同一案例的可滚动图文版；多场景说明见 `scenarios.html`。

## 交互式诊断报告

`diagnose-board` / `diagnose-robot-run` 会把平台侧与 d-obs 侧的只读证据汇总成 JSON，再用 `scripts/render-diagnosis.mjs` 生成单文件 HTML 报告：

```bash
node scripts/render-diagnosis.mjs --input diagnosis.json --out report.html --json
```

报告采用**应用外壳**布局：左侧全高侧边栏（报告身份 + 健康指数 + 两级目录 + 图例，随页面滚动固定），右侧独立内容区（吸顶面包屑 + 分层内容），每层独立成块，避免信息平铺堆叠；窄屏下侧边栏收成抽屉，由顶栏汉堡按钮唤出。在此之上叠加一层**数据可视化**（全部由同一份归一化数据推导，不做无数据的装饰）：

- **健康指数环 + 推导明细**：由超阈信号占比、证据缺口、低置信假设与结论置信度折算成 0–100；「指数怎么算的」可展开，逐项列出扣分、权重与跳转入口，并给出满分条与扣分条（数据源直接给分时只标注来源，不伪造推导）。页面标注口径（非官方 SLA）。
- **链路拓扑 + 节点指标**：节点状态（正常/需关注/异常/未知）+ 连线标签，每个节点可挂最多 4 个量化指标（心跳间隔、样本数、错误率等），层首汇总各状态节点数。
- **指标趋势曲线**：每条 `series` 渲染成面积折线图。曲线颜色只表示指标身份（刻意避开红/绿/橙状态色），是否超阈由徽标 + 阈值虚线 + 标题色点表达；Y 轴只跟随数据区间，阈值在区间外时画在边缘并标注方向；所有曲线共用同一时间轴，任一图表移动鼠标或聚焦数据点会同步读数。
- **假设 × 证据覆盖矩阵**：按 `hypotheses[].refs` 统计每条假设引用了哪些证据，单元格可跳转，右侧给出覆盖率；未被任何假设引用的证据单独列出。证据卡片带 `E<n>` 编号作为矩阵列名。
- **时间线密度条 + 持续区间**：层首按 `kind` 着色的密度条；`until` 给出结束时刻的事件渲染持续区间条并标注时长（省略时按到下一事件的间隔，不足 1 分钟不标注）。
- **信号占比条 + 迷你趋势线**：超阈/阈值内/未取得的分布条；每个信号行附带 `history` 迷你趋势线与阈值刻度标注。
- **图标体系**：每个信息层、拓扑节点、趋势卡片都有语义图标。
- **侧边栏导航（两级手风琴）**：8 个信息层按"回答什么问题"归入 **判断 / 归因 / 过程 / 行动** 4 组，默认只展开当前正在读的那一组（4 行），滚动时自动跟随展开、手动点过的组会被固定；折叠组显示摘要徽标（结论等级 / `N 假设` / `N 事件` / `N 动作`）。目录项带序号、计数徽标与当前层高亮竖条；顶栏面包屑按 `序号 / 组名 / 层名` 随滚动同步。
- **跳转网**：每个信号/证据/假设/动作/缺口/事件/曲线/拓扑节点都有稳定锚点；`refs` 渲染成带类型前缀的跳转 chip，来源文本自动匹配到证据，KPI 卡、健康环、数据源行、拓扑节点都可点击。深链会自动展开折叠区、解除筛选隐藏并高亮。

1. **01 结论**：结论、置信度、健康指数环、诊断快照（命中信号/证据/假设/缺口 KPI）、数据源与链路拓扑。
2. **02 关键信号**：指标趋势曲线 + 信号占比条；超阈信号优先展示，阈值内信号置后；每行含当前值、建议阈值、偏差、阈值条、迷你趋势线与证据说明，判读口径折叠。
3. **03 根因假设**：按置信度排序，首要假设突出；支持依据与缺失证据左右分栏，下一步验证单独一条；超过 2 条时其余折叠。
4. **04 证据链**：按来源分组，可按来源筛选；卡片显示工具、时间、摘要与状态，原始片段折叠。
5. **05 事件时间线**：左侧时间、中间事件轴、右侧事件卡片与来源。
6. **06 数据缺口**：单独成层，提醒哪些缺口降低置信度。
7. **07 修复计划**：按「只读排查 → 变更操作 → 部署与真机验证」三阶段推进，写操作/部署/硬件动作标注“需人工确认”。
8. **08 原始数据**：完整 JSON 默认折叠，可复制。

支持 `#layer-signals` 等锚点直达、`?tab=signals|evidence|actions|raw`（兼容旧链接）、`?theme=light|dark`，支持打印/PDF（打印时自动展开折叠内容）。样例见 `skills/diagnose-board/references/sample-report.html`；用真实 X5 心跳与 `inspect` 数据生成的报告见 `skills/diagnose-board/references/live-x5-report.html`（原始数据 `live-x5-report.json`）。

## 配置与文件

| 文件 | 用途 |
| --- | --- |
| `~/.config/rdk-platform/learning.json` | 学习平台连接绑定（root、可选 node/mode/baseUrl/凭据），0600 |
| `~/.config/rdk-platform/dobs.json` | d-obs 连接缓存（URL、认证方式、令牌），0600，0600 校验且由桥接自动写入，供 `bootstrap`/`check` 复用；`RDK_PLATFORM_NO_DOBS_CACHE=1` 关闭 |
| `~/.cache/rdk-platform/` | `bootstrap` 下载的 Node 安装包缓存（`node-v22.12.0-linux-*.tar.gz`） |
| `~/.config/rdk-robot-learning-platform/plugin.json` | 已有 Studio 插件绑定，只读复用 root/node |
| `~/.config/d-obs-agent/connection.json` | 已有 d-obs-agent 连接文件，环境变量未配置时回退读取 |
| `${PLUGIN_DATA}/learning.json` | `mcp.json` 中 `RDK_RLP_CONFIG` 指向的插件数据文件，存在时优先读取 |

## 安全边界

- **d-obs 只读**：桥接只暴露 5 个只读工具；每次请求携带 `x-rdk-ops-read-only: 1`，要求服务端 `readOnlyExecutionSupported: true`，只允许执行目录中 `mutating: false` 的 operationId；不跟随重定向；响应中的当前凭据会被替换为 `[redacted]`。
- **学习平台**：桥接只负责发现与启动平台自带 MCP，不复制业务逻辑；工具权限、审批、运动安全开关仍由平台执行。插件技能要求写操作/板端动作先经用户确认。
- **凭据**：包内不含任何密钥、令牌、Cookie；d-obs 令牌通过 WorkBuddy 连接器表单加密存储，桥接会在首次成功调用时把它以 `0600` 缓存到 `~/.config/rdk-platform/dobs.json` 供本机接入脚本使用（`RDK_PLATFORM_NO_DOBS_CACHE=1` 可关闭，缓存文件权限宽松会被拒绝读取）；学习平台凭据仅存于本机 0600 配置文件，不打印到输出。
- **包内路径**：所有引用为相对路径；`mcp.json` 仅使用 `${PLUGIN_ROOT}` / `${PLUGIN_DATA}`。

## 端侧实测记录（RDK X5，USB-C 直连）

2026-12-22 实测：X5 通过 Type-C 连上电脑后本机出现 `192.168.128.100/24` 网卡，板卡地址 `192.168.128.10`（root 免密 SSH）。`discover` 自动找到板卡；`inspect` 报出真实前置问题：X5 V1.0 / Ubuntu 22.04.5 / 内核 6.1.83 / **无 Node** / **NTP 未同步且 hwclock 停在 2000-01-01** / 根分区 85% / board-agent 运行中。

随后按 `plan` 完成：离线安装 Node v22.12.0 → 修复 `bootstrap.sh` 注册缺 `x-rdk-ops-action: observability` 头（原 400 `missing_ops_action_guard`）→ 注册 `rdk-x5-01` 并启动 `rdk-edge-agent@rdk-x5-01` → d-obs 收到 4 条真实心跳（温度 58.1–59.0°C、内存 22%、负载 1.6–3.9、磁盘 80.5%）。报告见 `skills/diagnose-board/references/live-x5-report.html`。

2026-12-23 一键接入实测：`edge-setup.mjs bootstrap --report x5-onboarding.html` 对同一块 X5 零参数跑通 12 步（发现 → 复用免密 SSH → 沿用已有的 `rdk-x5-01` 身份 → 自动把 `127.0.0.1:47110` 换成板卡可达的 `192.168.128.100:47110` → 注册并轮换设备 token → 部署并重启 `rdk-edge-agent@rdk-x5-01` → `--once` 冒烟 → d-obs 确认 online、agent 1.4.0、最近样本 32 个指标），并生成约 116 KB 的自检报告（步骤证据 + 板卡深度快照合并）；`--dry-run` 只读预演同样通过。

2026-12-23 二期优化实测（同一块 X5，`bootstrap --interval 5`）：agent 升级 1.4.0，12 步全 ok；`/etc/default/rdk-edge-agent` 写入 5 秒采样间隔、60 秒环形缓冲、24h 磁盘环形日志；约 1 分钟后 `/var/lib/rdk-edge-agent/ring.jsonl` 已有 60 行 1Hz 样本（18.3 KB，单行约 300 字节，24h 约 26MB，低于 32MB 上限）；d-obs 样本间隔变为 5 秒（33 个指标），运行板端 `edge-robot-metrics.mjs --auto` 后最新样本出现 `robot_video_devices=2`（板载双 video 节点）；远程 `snapshot` 命令回执 41 个指标，含 `coredumps=0`、`oops_count=0`、`watchdog_present=1`、`systemd_degraded=1`、`edge_restarts=0`、`dmesg_errors=191`、`journal_errors=100`、`failed_units=4`。同时修复了一个真实 bug：`inspect` 读取带引号的 `RDK_DEVICE_ID='rdk-x5-01'` 时未去引号，导致二次运行 `bootstrap` 报设备 ID 不合法。

## 本地验证

在仓库根目录执行：

```bash
node --test plugins/rdk-platform/mcp/dobs-bridge.test.mjs
node --test plugins/rdk-platform/mcp/learning-bridge.test.mjs
node --test plugins/rdk-platform/scripts/render-diagnosis.test.mjs
node --test plugins/rdk-platform/scripts/edge-setup.test.mjs
node plugins/rdk-platform/scripts/platform-setup.mjs detect
node plugins/rdk-platform/scripts/platform-setup.mjs check
node plugins/rdk-platform/scripts/edge-setup.mjs discover
node plugins/rdk-platform/scripts/edge-setup.mjs inspect --host 192.168.128.10
node plugins/rdk-platform/scripts/edge-setup.mjs check
node plugins/rdk-platform/mcp/learning-bridge.mjs --check
```

测试覆盖：d-obs 环境变量配置与 URL 归一化、只读契约、凭据脱敏、错误码；应用外壳（侧边栏 / 抽屉 / 面包屑 / 布局约束）；学习平台仓库发现/校验、兜底 MCP、子进程环境映射；诊断报告字段归一化、HTML 转义防注入、交互控件、视觉层（健康指数/趋势/拓扑/迷你趋势）与 CLI；端侧 USB 候选、`discover`/`inspect` 解析、计划与连通性检查。测试使用本地 fixture 与临时目录，不代表生产 d-obs 连接或每个宿主的安装验收。

## 实测 benchmark（2026-12-23，X5 真机，edge-agent 1.5.0）

仓库 `benchmarks/` 下有可复跑脚本与原始数据（`benchmarks/report.md`）：

- **10 个故障注入案例**（CPU/内存/OOM/磁盘写满/IO 压力/服务失败/进程风暴/机器人电量/网络隔离/摄像头掉线）：
  插件路径（0 SSH，轮询 d-obs 样本 + `freshness` + 远程快照）**一次远程解决率 10/10**，平均检测延迟 3.85s
  （0.52–12.20s），远程快照平均 3.55s；手工 SSH 对照平均 2.1 条命令 / 2.53s（io 压力下探针自身被拖慢到 16.0s）。
  网络隔离靠 `samples` 响应的 `freshness.stale/ageMs/missedBeats` 在线检出（12.2s），恢复后 ring/outbox 回填 1Hz 数据
  （库内原始行 maxGap 1002ms，无缺口）；隔离期间远程快照命令到不了板端，记 null。
- **板端开销**（同板 60s 窗口）：edge-agent 1.5.0 平均 CPU 2.7% / RSS 78MB / 1 进程；
  Netdata v2.13.1 默认配置 15.1% / 437MB / 18 进程（未调优，仅同板量级参考）。
- 告警案例（OOM / 磁盘写满）实测回填了告警前约 60s 的 1Hz 环形缓冲 + 15s burst
  （窗口 107 / 101 条样本，pre-trigger 75 / 76 条）——「模型不在场也能回看故障前 60 秒」的实测依据。
- 1.5.0 采集与上报解耦：上报 15s 超时/失败不再阻塞 1Hz 采样；心跳自报 `intervalSeconds`，
  `samples` API 返回 `freshness`（`lastSampleTs/ageMs/staleAfterMs/missedBeats/stale`）。
- 注意：VictoriaMetrics 必须设 `-search.latencyOffset=2s`（默认 30s 会让新样本 30 秒后查不到，见
  `ops/storage/victoria-metrics/README.md`）；`samples` API 优先用 `/api/v1/export` 返回真实时间戳。

## 已知限制

- **板端采样与留存**：`bootstrap` 默认 5 秒一次心跳（`set-interval` / `RDK_EDGE_AGENT_INTERVAL_SECONDS` 可调 5–3600 秒）；edge-agent 单样本最多 64 个指标（超出按固定优先级截断）。每秒一次轻量采集（仅读 `/proc`、`/sys` 与本地文件）进入 pre-trigger 环形缓冲：内存保留 `RDK_EDGE_RING_SECONDS`（默认 60 秒），同时追加到本地 `ring.jsonl`（默认保留 `RDK_EDGE_RING_DISK_HOURS=24` 小时、上限 32MB，agent 重启后仍可回溯）。阈值触发时自动把磁盘里的秒级窗口 + 1Hz 抓拍（`--burst` / 默认 15 秒）+ 一次快照（dmesg/journal/OOM/coredump/Oops/失败单元）合并上报；也支持远程命令 `capture-burst` / `snapshot`。1Hz 轻量采样与心跳上报是独立循环：上报失败/15s 超时不再阻塞采样，离线期间样本继续写入 `ring.jsonl`，恢复后首个成功心跳把 outbox 缺失的 1Hz 样本（≤240）回填上报。
- **机器人本体指标**：电池从 `/sys/class/power_supply` 直接读（`robot_battery_*`）；相机/IMU/电机/ROS 节点等由应用或 `tools/edge-robot-metrics.mjs`（`--auto` / `--watch N --ros2` / `key=value`）写入 `/run/rdk-edge-agent/robot-metrics.json`，agent 合并为 `robot_*`（文件最多 12 键 + 电池 4 键，超过 5 分钟未更新视为过期）。应用层指标（帧率/推理耗时/ROS 节点数等）仍走 `/run/rdk-edge-agent/app-metrics.json`（助手 `tools/edge-app-metrics.mjs`），合并为 `app_*`。PSI、分区温度、cpufreq、BPU ratio 依赖内核/板卡暴露的文件，缺失时静默跳过（不影响其他指标）。阈值触发的自动抓拍默认只在温度>85℃、磁盘>90%、内存>95%、swap>80%、load1>2×核数、PSI>50 或 OOM 增长时触发，10 分钟冷却。下行命令（ping / set-interval / update-agent / capture-burst / snapshot / restart-service）均由设备下次心跳认领并回执，`restart-service` 仅允许 `rdk-*` / `d-obs-*` / `rdk-edge-agent@*` / `systemd-timesyncd` 白名单服务。
- 学习平台连接器依赖本机存在完整仓库与 `node_modules`（`tsx`、`rdk-docs-mcp`），首次使用需要 `npm ci`；未提供仓库时只能看到 `rdk_platform_status` 的修复提示。
- 学习平台配置写入后需要新开对话或重新启用连接器才会加载完整 63 个工具（当前进程不会自动切换）。
- d-obs 远程部署时，板端日志调查、SSH 采集等能力仍要求 d-obs 服务端可达目标设备，WorkBuddy 本机可达不代表云端可达。
- 板卡需 Node.js >= 22 才能运行 d-obs 的 edge-agent；X5 默认镜像不带 Node（实测 `node: command not found`）。`bootstrap` 会自动离线安装 v22.12.0（首次需联网下载约 30 MB 到 `~/.cache/rdk-platform/`，也可 `--node-tarball` 指定本地包）；手动部署则需自行离线拷贝。
- 板卡无 RTC 电池且无外网 NTP 时，重启后时钟会回退到 2000-01-01（实测），会导致 TLS 校验失败、d-obs 丢弃超过 7 天的回填样本；`bootstrap` 每次运行会自动校准一次，`inspect` 会给出校时提示。
- 本插件为本地目录注册的预览版本；WorkBuddy 宿主内的实际安装与交互需在客户端插件页确认。
