# 连接与自检

用于 Qoder / WorkBuddy 的本地插件。插件通过 stdio MCP 访问用户自己的 d-obs 相机服务；不包含托管后台、相机驱动、厂商 SDK 或预配置设备。

首次安装无需凭据即可调用本地 `vision_connection_status` 查看配置缺项；该工具不联系远端，不把配置有效当作服务就绪。先询问缺失的服务地址、认证类型与已有私有凭据文件位置。只接收文件路径，不让用户把 token 粘到对话、命令行或插件文件中。已有配置可直接自检；不要替用户重新配置。

在插件根目录执行 `node mcp/setup.mjs help` 查看配置用法。`configure` 接收完整 MCP URL、`sso` 或 `admin` 类型和凭据文件绝对路径。服务 URL 必须为 HTTPS，或本机 loopback HTTP，路径以 `/api/ops/vision-workshop/mcp` 结尾。使用本次服务实际支持的认证方式，不把 SSO 身份改为管理员。

默认配置为用户目录下 `.config/rdk-camera-workshop/connection.json`；`--config` 可指定其他绝对路径，自定义路径同时需要宿主 MCP 环境变量 `RDK_CAMERA_WORKSHOP_CONFIG`。连接配置与凭据均须位于插件及源码仓库外，POSIX 权限 600；Windows 需用户用 ACL 限制为本人访问。配置脚本不覆盖已有文件，也不修改宿主设置。

运行 `node mcp/setup.mjs doctor`。它执行本地配置验证、真实 stdio `tools/list`，以及只读 `vision_workshop_runtime_status` 的成功状态与版本契约校验；空内容、非JSON、失败回执和缺少运行状态工具均非零退出。输出不含服务正文、凭据或设备地址。`connected` 表示服务成功返回有效运行状态，不证明设备在线、MIPI 出图、RAW/ISP 可用或画质通过。`capabilities` 只汇总模型配置、AI能力声明和登记适配器数。回执 `chains` 按 core、knowledge、bringup、preview、aiDebug、isp、calibration、delivery 八条工作流报告服务端 typed 工具齐备度，`chainVerification=tool-directory-only`；`missing` 列出缺口工具名，应先升级服务端再使用相应工作流。

宿主无法替换插件根目录变量或找不到 Node 时，从固定安装目录运行 `node mcp/setup.mjs client-config`，将其生成的绝对 Node/bridge 路径配置添加到宿主自定义 MCP 连接。不要覆盖其他连接；升级移动插件后重新生成。相同服务名的连接只保留一个启用实例。保留包目录以维持路径有效。

修复连接后在宿主重新加载插件，从实际工具目录选择 `vision_workshop_runtime_status` 和 `vision_camera_knowledge_search` 复查，再列出实际设备与实验。只具备知识工具时可以规划，不能报告设备接入成功。缺少 typed 工具时升级服务或报告缺口，不能使用通用 shell 旁路。

## 打开本机网页工作台

插件连接成功不代表浏览器已登录。配置了管理员凭据的独立回环服务，应在工作台本页使用现有凭据登录；网页与插件应连接同一服务并使用同一身份，才能看到相同实验。不要把凭据放进 URL、对话或命令行。验证成功后凭据只存当前标签页会话；不会自动采图或执行调参。公网／多用户服务继续使用既有 SSO 登录，不使用本机登录入口。

标定任务中已选的类型、引擎和任务文件只在当前实验页面内保留；切换实验后重新选择。引擎检查失败时先重新检查，已选 ISPStudio 不会被自动换成 NumPy。
