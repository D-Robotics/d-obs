---
name: connect-platform
description: 当用户要接入、配置或检查 RDK 可观测平台（d-obs）和机器人学习平台连接时使用，例如“接入平台”“连接 d-obs”“连接机器人学习平台”“检查平台连接”“平台怎么配置”“为什么连不上平台”“平台插件怎么用”。
---

# 连接 RDK 平台

本插件通过两个连接器工作：

- `d-obs`：只读查询可观测平台，工具为 `dobs_status`、`dobs_capabilities`、`dobs_query`、`dobs_ask`、`dobs_tasks`。
- `robot-learning`：机器人学习平台 MCP（完整模式下提供 `rdk_*` 工具）；未找到或未就绪时只提供 `rdk_platform_status` 兜底工具，用来读取真实原因。

## 步骤

1. 先同时调用 `dobs_status` 和 `rdk_platform_status`，以真实返回为准，不要猜测状态。
2. 按结果处理：
   - **d-obs 需要授权、返回 `dobs_not_configured`，或返回 `dobs_http_401` / `dobs_http_403`**：告诉用户在 WorkBuddy 的插件连接器里打开「d-obs 可观测平台」的授权表单，填写平台地址、访问令牌、认证方式（`admin` / `sso` / `tenant`）和可选租户 ID。令牌只填在表单里；不要让用户发到对话里，也不要写入任何文件。
   - **d-obs 返回 `dobs_http_404`**：先检查地址是否误填了 `/dobs` 子路径；d-obs 本地默认根地址是 `http://127.0.0.1:47110`，工作台地址是 `http://127.0.0.1:47110/ops-observability`，只有反向代理确实挂在子路径时才带前缀。
   - **robot-learning 返回 `learning_platform_not_configured` 或其他 `learning_platform_*` 错误**：
     a. 运行 `node <插件根目录>/scripts/platform-setup.mjs detect`（相对本 SKILL.md 是 `../../scripts/platform-setup.mjs`），查看候选仓库与 `current` 状态。
     b. 找到 `ok: true` 的候选后，运行 `node <插件根目录>/scripts/platform-setup.mjs configure --root <仓库路径>`；用户已给出路径时直接用该路径。
     c. 没找到时询问用户机器人学习平台仓库位置，或提示先克隆仓库并在仓库内执行 `npm ci`。
     d. 配置成功后提醒用户：**新开一个对话，或重新启用 robot-learning 连接器**，再检查一次。当前进程仍处于兜底模式，不会自动加载完整工具。
   - **robot-learning 已找到但 `rdk_platform_status` 返回 `ok: false` 或健康状态不健康**：说明平台服务未启动。让用户在机器人学习平台仓库运行 `npm start`（本地默认 `http://127.0.0.1:18102`），再调用 `rdk_platform_status` 复查。
3. 可选：运行 `node <插件根目录>/scripts/platform-setup.mjs check`，获取配置检查与 `/healthz` 探测的 JSON 结果。
4. 最后用简短表格汇总：连接器、状态（已连接 / 待授权 / 待配置 / 服务未启动）、关键信息（平台地址、平台版本、可见查询数、Node 版本）。

## 约束

- 不要在对话里索要、回显或保存令牌、Cookie、密码。
- 本步骤只读取状态，不修改 d-obs 或学习平台的业务数据。
- 连接失败时如实转述错误码与修复提示，不要反复重试同一失败请求。
- 如果用户需要远程学习平台的登录凭据，不要让其发到对话里：说明可在本机通过环境变量 `RDK_PLATFORM_LEARNING_COOKIE` 或 `RDK_PLATFORM_LEARNING_USERNAME` / `RDK_PLATFORM_LEARNING_PASSWORD` 运行 `configure` 写入本机 0600 配置文件。
