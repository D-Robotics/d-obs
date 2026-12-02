# 视觉 Pipeline 0.2.0 的 Studio 使用记录

2026 年 11 月 17 日，在 Studio 1.5.8 中安装视觉 Workshop 0.2.0，并用本组已完成的训练和 PTQ 回执启动了一次真实的 Moss 对话。插件保留了已有进度，把下一步定位为连接 X5。本轮 X5 连接失败，板端模型加载、ISP 回读和实时检测均待实测。 [验收记录](../.codex/artifacts/vision-workshop-studio-resume-20261117/README.md)

## 安装并检查工具

1. 解压 0.2.0 安装包。在 Studio 打开 **AI 能力 → 扩展中心 → 添加 → 从目录导入插件**，选含 `plugin.json` 的目录。回到扩展中心，检查「四小时相机与 BPU 视觉 Workshop」显示 **0.2.0** 且已启用。 [安装包](../.codex/artifacts/vision-workshop-guided-20261117/rdk-vision-workshop-0.2.0.zip)
2. 进入 **设置 → MCP 服务**，对 `rdk-vision-workshop` 点击 **检测**。预期显示 **可用，已发现 3 个工具**，即 `vision_course_next`、`vision_course_plan` 和 `vision_course_stage`，权限均为 `readonly`。缺少连接时，从实际安装目录运行 `node mcp/studio-config.mjs`，在同一页面导入该配置，保留其他服务和 `default: deny`。
3. 本次目录导入遇到 `stable observability locator secret is not configured`。当时已存在指向标准安装路径的 MCP 配置，因此将通过包内哈希校验的目录放入 `~/.rdkstudio/plugins/rdk-vision-workshop`，并在原连接中增加 `vision_course_next: readonly`。随后通过 Studio 界面复查启用状态和工具检测。正常安装优先用第 1 步。 [本次安装回执](../.codex/artifacts/vision-workshop-studio-resume-20261117/install-receipt.json)

## 从已有任务继续

1. 同一 Studio 任务直接输入“继续上次视觉 Pipeline，按已有回执带我完成下一步”。换任务时，提供上次工具结果中的 `resume` 对象，或提供原始回执里的数据集版本、训练任务和权重、ONNX 检查、校准清单及 INT8 模型哈希。这次使用的是 `/personal/yolo_dataset`、RTX 4090 上完成的 YOLOv8s 100 轮训练，以及 32 张训练图的 PTQ 记录。 [本组训练与 PTQ 回执](../.codex/artifacts/vision-pipeline-x5-20261117/pipeline-receipt.json)
2. 展开 Agent 消息里的 **工具调用**，确认出现 `mcp__rdk-vision-workshop__vision_course_next`。如果当前会话需要先发现工具，可要求 Agent 用 `load_tools` 查询 `vision_course_next`，再调用返回的完整工具名。`vision_course_plan` 用于查看总课表，`vision_course_stage` 用于查看单个阶段的验收要求。
3. 看工具输出的 `nextStep` 和 `awaitingUser`，据此完成当前动作。这次实际返回 `connect / resolve_blocker`，并保留了数据、训练和 PTQ 的已有引用。`resume` 记录的是接续所用的回执引用。每次拿到新回执后更新它，随任务一起保存，方便下一次继续。 [Studio 实际调用结果](../.codex/artifacts/vision-workshop-studio-resume-20261117/studio-tool-result.json)

可复制到新 Studio 任务的提示词

> 继续上次视觉 Pipeline。请用视觉 Workshop 的 `vision_course_next` 读取我附上的 `resume`，沿用已经完成的训练和 PTQ。按当前实际回执告诉我下一步、完成条件和需要我做的动作。板卡连接后继续加载本组模型和 ISP，并留存实时检测结果。

## X5 连通后继续

1. 给接好 IMX415 的 X5 上电，用可传数据的 Type-C 连接，或在 Studio 连接该板的局域网 SSH。重新探测并取得本轮的设备身份和新相机帧，再更新工具的阻塞状态。上次相机探针返回 `vision_device_transport_failed`，登记地址的 SSH 也超时。 [本轮设备记录](../.codex/artifacts/vision-workshop-studio-resume-20261117/board-link-current.log)
2. 核对本组 `.bin` 的 SHA-256，在 X5 上实际加载并用课程静态图跑一次 BPU 推理。核对 640×640 NV12 输入、六个输出头及 `park / qrcode / obstacle` 标签顺序。现有默认预览绑定 YOLO11n，课程模型需要匹配的三类检测入口。 [模型配置](../.codex/artifacts/vision-pipeline-x5-20261117/model-profile.json) · [板端接续说明](../.codex/artifacts/vision-pipeline-x5-20261117/BOARD-HANDOFF.md)
3. 在同一路相机流里保存原始 ISP 快照，加载与本机 IMX415 模式匹配的参数，用独立 getter 回读后跑实时检测。保留带框图像或视频、SDK 帧时间戳、模型与 ISP 哈希、类别和置信度、BPU 延迟及实际帧率。结束时恢复原始 ISP，核对回读并停止预览。
