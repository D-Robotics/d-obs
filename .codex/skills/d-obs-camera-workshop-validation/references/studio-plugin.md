# Studio 原生相机插件

此工作流用于相机插件开发和验收，复用 d-obs 相机原子服务。RDK Studio 仓库提供 `plugins/rdk-camera-workshop/` 包；含 manifest、产品技能、MCP 声明及薄 stdio companion。使用须具备包含原生相机桥与界面的 Studio 源码/构建版本；单独导入插件包不能替旧版宿主增加原生界面。

## 调用边界

```text
Studio 原生工作区 / 按 Run 装配的相机 MCP 工具
  → Studio 同源 /api/vision-workshop
  → d-obs 已注册的相机 REST/MCP 原子服务
  → 已配置 SDK runner 与真实设备
```

- Studio 服务端配置 `RDK_VISION_WORKSHOP_URL`，只使用已配置 loopback 目标；浏览器仅访问同源路径，不拿上游 URL、SDK token 或模型 key。旧公开外链配置接口已移除。
- 独占本机 desktop/local-dev 使用 loopback 监听和 loopback upstream；多用户形态必须具备专用签名账号桥和真实 SSO 身份，缺少时 fail closed，不转成共享匿名管理员。接入与验证见 [账号桥工作流](studio-account-bridge.md)。
- 插件状态来自实际 scanner/registry，按所选 `@bundled`、`@user` 或 `@project` ID 启停。停用后，UI 和工具均拒绝新执行。
- 工具以本次可信宿主身份装配，不进入全局用户连接池。原生 Moss 与外部 runtime 通过已有 RDK 桥提供工具，不能再附加未配置的同名 stdio 连接。
- 只读工具显式分类；AI start、控制设置、恢复、采集和通用 execute 保留 MCP 写入审批边界。Plan 模式的写入请求在传输前拒绝。
- 产品技能需真正进入原生技能匹配；目录里显示一个 skill 不证明模型能获取它。插件要求实际 adapter 就绪，不强迫先选择 Studio SSH 设备，也不把未选择 SSH 当作板端已在线。

## 原生交互验收

1. 在 **AI → 扩展中心 → RDK Camera Workshop → 打开相机插件工作区** 进入，或从设备诊断上下文进入同一个原生组件。不能用 iframe、BrowserView、外链或第二套调试页面代替。
2. 核对插件已安装/已启用、相机服务连接状态与 adapter 的实际身份/模式。创建新实验时选择器须显示“尚未保存”，不能仍显示旧实验。
3. 输入自然语言目标，启动异步 Run；观察实际图片、模型判断、请求值与回读。闭窗重开找回同一进度，模型判断不写成人工评分。
4. 新 Run 尚未采图时不能残留旧图片；历史推荐图与最终配置回读后新采图分开展示。恢复错误优先于旧 final 成功字段，不能同时宣布“已恢复”。
5. 停止按钮先显示等待恢复回执，再在 canceled 终态核对完整配置 SHA 与新采终态图。cancelRequested 不是实际恢复完成。
6. 在 Studio 点击下载成果，用 ZIP 内 manifest、每个 Run 的 original/best tuning 和 report 核对配置/图片哈希及来源。
7. 中英文切换、刷新恢复、插件中心入口和诊断信息按受影响范围验证。

## 安装版旧宿主的本机兼容验证

安装版没有原生相机路由时，先保留 404 原始结果；不要把完整 MCP 连接器说成已补上原生工作区。
可以按用户授权范围验证独立完整插件的自然语言调用，作为本机兼容路径：

1. 对比插件中心、实际 MCP `tools/list` 和**新 Moss Run** 的 `toolCallNames`。旧宿主的插件 registry
   与 `data/mcp.json` 可能分别服务于不同运行时；前者启用不证明后者接到工具。需要增补时，备份、
   比对原文件未变、只添加独立服务配置，保留所有原连接及权限。原生 companion 可用的宿主不重复注册。
2. 独立完整 bridge 必须有仓库外的 0600 `connection.json` 和实际凭据；匿名本机网页可访问，不表示
   随意填写的 `x-admin-token` 可通过鉴权。`tools/vision-workshop-local.mts` 支持
   `adminCredentialFile`，读取真实私有管理员凭据供本机连接器使用；它仅监听 loopback，不代表云账号桥。
3. 模型配置中的空 API Key 不等于已登录 Studio 没有模型能力。先核对受管网关凭据的实际解析机制；
   仅复用当前已验证会话用户对应的凭据，绝不取缓存中另一个用户、共享服务密钥或伪造身份。
   不把凭据写入插件包、命令行、链接、SSE 摘要或共享报告。模型实际看图返回前不记 AI 成功。
   安装自检须走真实stdio目录及runtime_status成功契约，不把content数组存在或普通文本当作成功。
   使用隔离HTTP服务分别注入空回执、错误契约和缺少工具，核对实际安装CLI非零退出、对应JSON诊断、
   私有正文不回显及配置字节不变。目录链ready只代表工具齐备；模型配置、硬件资格、宿主Agent调用各自取证。
4. 只能经已连接 Studio 访问设备时，复用 `tools/vision-studio-device-proxy.py` 与
   `tools/vision-studio-device-relay.py`。前者绑定本机 loopback、固定用户/设备/身份/操作；后者放在板端
   0700 私有目录，`relay.json` 为 0600，固定板端 loopback daemon 端口与 token。
   请求/响应通过 Studio 文件接口，不向 exec 填大文件或任意命令。保持串行、拒绝重定向，写入超时
   不重试，返回未确认。SDK daemon 的启动、独占、恢复和停止仍需另行验证；代理不会自动启动相机。
5. 先用新自然语言会话完成实验、probe、bringup、pipeline、新图、AI start，再查询真正的异步 Run。
   模型选择 stop、调整次数为零且原始回读/终态新图一致，是有效的无改善分支；不能写成 AI 改善。
6. 导出 ZIP 后实际下载并校验 CRC、手册、Run 报告和图片哈希。厂商候选另经目标加载、独立 getter、
   新帧和关闭重开后的新 native session 验证；工程候选和 AI 选择分开标注。

本路径已在安装版 Studio 1.4.4 的真实 Moss 与 X5/IMX415 验证，范围见
`docs/workshop2-fixes-validation-2026-10-20.md`。不是正式发布、完整原生界面或十组并发验收。
RAW 的 `raw_embedded_frame_id/-95` 表示当前模式的帧号写入会污染像素；不能删除 guard、
屏蔽像素或只关闭注入便授予 Bayer/帧身份资格。无注入模式仍需独立 SDK/格式与身份验证。
BPU 示例可复用 `tools/vision-x5-bpu-preview.py` 的单消费者 NV12 路径，须测采集到 JPEG 的整体速度；
板端 FPS、单次 forward 与 Studio 实际显示速度分别记录。

## 知识补丁与两种插件包

知识改动须同时检查 d-obs 完整插件和 Studio 原生薄包。平台知识搜索返回摘要，详情 GET 才返回
`vendorPrerequisites`、`diagnosticCases` 和 `historicalObservations`；不能只更新摘要或本地技能，
让实际分发的插件继续携带旧知识。结构化条目的来源是
`server/vision-workshop/vision-workshop-x5-imx415-knowledge.ts`，包内 JSON 必须与完整对象深度一致。
历史实测按日期保存，不能将旧成功写成实时在线，也不能让后续失败抹掉此前成功证据。

完整包使用 `tools/package-camera-workshop.mts <output>`；Studio 薄包使用
`tools/package-camera-workshop-studio.mts --studio-source <Studio仓库> --output <output>`。
后者从实际 Studio 源目录读取 manifest、原生 `.mcp.json`、`mcp/server.mjs`、技能、reference 和
知识 JSON；保留原生 companion，不用完整包的独立 stdio bridge 替换。两个包版本独立，知识版本一致。
共享脏工作区中保留原有 native 流程和其他未提交改动，仅窄合并知识增量。

候选包须验证 ZIP CRC、SOURCE-MANIFEST 每文件 SHA/覆盖范围、相对 Markdown 引用及知识完整性。
对入包文件做内网地址、凭据、个人路径和编译二进制检查；临时诊断 bridge、私有连接配置和现场日志不入包。
Studio 还需验证原生 MCP 文件与改动前字节一致，以及实际技能扫描器能读取带宿主扩展字段的 frontmatter；
通用技能校验器不认识扩展字段时，不删除宿主字段来凑通过。

本地生成 ZIP 不会更新已运行的宿主、服务或插件中心下载。平台下载端读取
`plugins/vision-workshop-packages/` 的发布清单及平台/Studio ZIP，不自动采用本地输出目录。
不得覆盖旧版冻结发布证据来冒充新版已发布；用户要求发布时另走发布流程。

## 已保存实机证据

2026-10-13 的 [Studio 插件证据目录](../../../artifacts/studio-camera-plugin-20261013/)保存 native MCP 发现/调用、真实 Studio UI Run、取消恢复和 UI 下载验证。`run-receipt.json` 是通过 Studio 发起的新 Run；`cancel-run-receipt.json` 记录实际 canceled、restore_tuning、controls_get 与终态新采图。

本次相机仍为 S100 USB UVC；原始配置已恢复，画质没有通过完整验收。Bayer RAW、原生 SoC ISP 与多用户云桥没有实机接通，不用插件包存在来宣布这些能力可用。全部检查结果以本次证据目录的最终 validation 与日志为准。

2026-10-14 已发布 1.1.0 插件接线到实际 Studio 主备服务，见 [相机软件发布记录](../../../../docs/releases/2026-10-14-camera-isp-v2.md)。实际生产进程为 web-cloud，连接与 AI 调优返回 `vision_workshop_account_bridge_unavailable`。主备健康 200 和匿名接口 401 只证明发布及权限门禁；不能记为已登录云端相机执行验收。没有使用伪造 SSO 或匿名管理员绕过账号桥。

2026-10-15 已补齐并发布原生工作区、签名账号桥与 DSH 软件准备 action，见
[新的发布记录](../../../../docs/releases/2026-10-15-studio-camera-native.md)。上段 10-14 状态作为历史保留。
新发布已验证主备与公网资源、生产 Node 下的隔离软件闭环；真实生产 SSO 登录态和 IMX415 实机仍未验收。
