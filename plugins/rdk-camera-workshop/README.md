# 相机点亮与 ISP 调优插件

插件把自然语言目标接到 d-obs 的真实视觉原子服务。X5/亚博 IMX415 已实际接入，
历史官方采集曾取得可辨识现场新帧，后续保存记录出现 MIPI 开流失败；这些记录不表示设备当前在线。
1.2.0 将新型号接入方法、下一步原子动作、SDK 帧计数诊断和 AI 原生 ISP 字段决策接入插件，保留团队经验与已有标定链路。
`vision_camera_workflow` 读取本实验的实际缺口和下一步工具；`vision_camera_stream_analyze` 分析本实验归档的 SDK 帧号和时间，不主动采流。
AI 原生 ISP 路径从实际完整快照及可写规则提出有界 patches，经 SDK 应用、独立回读和新帧验证；UVC 走通用控制，并提供在线/离线确定性多参数自动调参与 A/B 盲评（见 1.3.0 变更）。
完整原图归档，模型接收具有来源哈希与尺寸的有界观察图，不将缩略图、参数回读或模型评价当作画质认证。
X5 已验证部分实机参数读写和恢复，但本轮没有可推荐的画质提升，也出现采集及连接不稳定；真实 RAW、模式、时钟与完整画质仍需验收。
头文件、SDK shim 与协议测试不证明硬件通过。
板端 SDK 构建、模式和独立回读限制见仓库根目录或 ZIP 内的 `docs/vision-workshop-x5-native.md`。
IMX415 的厂商 ROS 版本前提、两个接口、lane、光学条件、历史失败与恢复门禁见
[兼容性与失败恢复](skills/rdk-camera-workshop/references/imx415-compatibility-and-recovery.md)。

平台网页的接入引导和结果展示需要配套更新 d-obs 服务；ZIP 更新技能与连接器，不替换宿主界面或平台执行器。

## 1.3.1 变更

- 新增技能参考 [MIPI RAW 采集清单](skills/rdk-camera-workshop/references/mipi-raw-capture-checklist.md)：按 ISP Lab（Arm v3.52 · Linear Bayer）与上游 `x5.py` 的命名/数量/灯型要求，整理 BLC、NP、LSC、CCM、AWB、CA 的采集前提、交付与留证边界；UVC 不适用。
- `ispstudio-calibration.md` 新增「ISP Lab Web 外部参考」：记录 `hackathon.d-robotics.cc/isp-lab/` 的输入、7 个模块、与 Arm 原函数逐码核验、参考工程、JSON/PDF 交付与 24 小时会话边界；明确它不能直接替代 X5 tuning/上板复验。
- 产品指南与 X5 文档补 MIPI 实拍 RAW 标定路径与 ISP Lab 外部对照；SKILL 触发词增加 RAW 采集/采集清单/标定。

## 1.3.0 变更

- 新增**在线确定性多参数自动调参** `vision_auto_tune_run`：目标解析 → 一次写入多项实际可写控制 → 独立回读 → 复拍 0–100 客观评分；未达保留阈值或出现裁切/亮度/白平衡回归时按 1 → 0.5 → 0.25 缩小改动幅度重试，仍无改善则回滚到最优快照并复核。
- 新增**离线三件套**：`vision_auto_tune_plan`（归档帧方案与评分）、`vision_auto_tune_evaluate`（前后对照与回归项）、`vision_auto_tune_preview`（`simulated` 候选 PNG 预览，不访问设备）。
- 新增**盲评**：`vision_auto_tune_review` 生成随机左右顺序的自包含 A/B 盲评页与仅组织者可见的 reveal；`vision_auto_tune_review_summary` 汇总投票（胜率、置信度加权胜率、一致率、Wilson 95 区间）。
- 板端 UVC 服务新增**采帧稳定化**（`settleMs` 默认 400 ms、`medianFrames` 默认 3）：开流与写控件后等待 AE/AWB 收敛并取逐像素中位，消除冷启动首帧偏差与帧间抖动。
- 实测（RDK X5 + Microdia USB UVC）：稳定化后连续帧亮度标准差 0.03386 → 0.00015；三轮退化起点在线调参客观增益 +13.2 / +24.8 / +13.7 并保留；5 张真人盲评票中 2 票平局、3 张决定性票全部支持 after。
- 新增技能参考 [UVC 自动调参与盲评](skills/rdk-camera-workshop/references/auto-tune-and-blind-review.md)；ISPStudio 参考补充 2026-12-24 上游 X5 回灌读回探针实测结论。
- 边界不变：客观评分、盲评与模拟预览不替代人工画质验收；UVC 无 Bayer RAW，不做 BLC/LSC/CCM/AWB 标定。

## 两种连接路径

RDK Studio 主项目已有 `rdk-camera-workshop` 原生 companion：本地/desktop 模式通过
`RDK_VISION_WORKSHOP_URL` 连接本机 loopback d-obs。启用插件后，技能和工具进入实际对话。
此原生路径目前不支持远程 HTTPS/云账号透传，也不运行包内 stdio 配置。
不要把本地协议验证当作线上 Studio 或真机验收。

本包也提供独立 Node stdio 连接器，供支持插件 MCP 的宿主或手动添加 MCP 服务器使用：
设置 command 为 `node`，args 为解压后的 `mcp/bridge.mjs` 绝对路径。
相对路径的 `.mcp.json` 是插件扫描格式；实际启用仍以宿主工具目录为准。
若 Studio 已走原生 companion，继续使用原生路径，避免重复注册同名工具。

## 独立连接器配置

默认读取 `~/.config/rdk-camera-workshop/connection.json`，或由环境变量
`RDK_CAMERA_WORKSHOP_CONFIG` 指定仓库外私有文件。连接格式：

```json
{
  "url": "https://你的服务地址/dobs/api/ops/vision-workshop/mcp",
  "auth": { "type": "sso", "credentialFile": "/私有目录/现有会话文件" },
  "timeoutMs": 130000
}
```

`auth.type` 为 `sso` 时发送 `x-rdk-sso-session`；为 `admin` 时发送 `x-admin-token`。
配置与现有凭据文件只放在插件外，POSIX 文件使用所属用户的 0600 权限。
Windows 用文件 owner-only ACL 保护；连接器不自动验证 Windows ACL。
HTTPS 或 loopback HTTP 可以作为目标；拒绝重定向、userinfo、query/hash 和其他 API 路径。
输入最多 24 MiB，输出最多 96 MiB，覆盖单张 IMX415 4K RAW 的 Base64 回执；
服务自身限额仍生效。工具调用串行、目录查询最多四路；写入不自动重试。
配置缺失、身份无权、服务不可用或缺少工具均返回真实错误，不生成成功工具目录。

### 自检与批量核验

诊断输出统一为 JSON：`configure` 与 `doctor` 成功结果在 stdout，失败为
`{"status":"failed","code","advice"}` 写入 stderr 并以非零码退出。
`doctor` 同时校验配置与实际运行状态契约；空内容、非JSON、失败或不匹配的回执，以及缺少运行状态工具均非零退出。
`connected` 表示匹配的服务成功返回有效运行状态；`capabilities` 仅汇总模型配置、AI原子能力声明和登记适配器数量，硬件仍为 `unverified`。
回执 `chains` 按 core、knowledge、bringup、preview、aiDebug、isp、calibration、delivery 八条
工作流报告服务端 typed 工具齐备度，`missing` 列出缺口工具名；delivery 缺失表示
服务端版本较旧，先升级服务端再执行 workshop 交付与验收。`chainVerification=tool-directory-only` 表示只检查工具目录，不能据此宣布设备、RAW或标定已通过。

- 命令行：`node mcp/setup.mjs doctor`；批量核验按退出码逐台收集，失败台的
  stderr JSON 含 `code` 与 `advice`，可直接汇总为工位清单。
- 对话内：`vision_connection_status` 仅校验配置、不联网，失败返回 `code` 与
  同一来源的 `hint` 修复提示；所有工具回执的错误码均附该提示，
  写路径另保留 outcome unknown 与恢复警示。回执不包含本机路径。

### 课堂形态操作配方（提交面工具组合）

以下配方只使用已提交的工具面，供彩排与助教排障；正式画质验收仍走 acceptance/quality 链路。

- **白平衡有界对照**（V2 环节五的机制基础）：
  `vision_camera_controls_get` 读取四通道增益与范围 → 对话描述偏色目标 →
  `vision_camera_controls_set` 单次有界 B（或 R）增益调整 →
  `preview_frame` 取新帧 → 前后 B/G、R/G 比值对照（留样统计直方图或
  `wb_paper_observation.py`；课堂演练复算用 `tools/vision-x5-wb-drill.py`）→
  恢复原值并复核比值回落。2026-10-16 实机正例与 10-22 归档复算见课程方案 V2 文档。
  **X5 机制精确图**（10-23 真机测绘）：WB 增益字段路径为 `awb.manual_attr.gain.{rgain,grgain,gbgain,bgain}`
  （vision-x5-isp.py 编译器描述），可写性由 `modeReadbackEvidence.awb/exposure` 授予，
  数值边界用 `awbGainLimits` 运营者策略；保存前提为核心模块读回往返（exposure/awb/cproc，
  journal schema `x5-mode-roundtrip-qualification-v1`）。通用 controls 面在该证据缺位时全只读。
  演练工具 `wb-drill.py` Phase B 预检会输出结构化 verdict 指示此门禁。
- **检测计数对照**（为下游检测调优的最小组合，服务器侧反馈接线为研发项）：
  `vision_camera_preview_start`（mode `bpu-detection`）逐帧回执含检测数与哈希 →
  调参前后各取数帧 → 对照基线/候选检测数。检测计数尚未进入 AI 调参上下文（见课程方案 V2 §8）。

## 点亮的实际范围

当前点亮使用已经适配的传感器驱动与媒体模式启动设备，再检查实际出图。
X5 后端目前选择官方 IMX415 既有模式；不会根据硬件说明书生成新驱动、设备树或自动编译部署。
尚未支持的新相机按 [新型号 AI 工程流程](skills/rdk-camera-workshop/references/new-sensor-ai-workflow.md)
整理带来源的电气、时序和 SDK 资料，通过宿主已有开发工具完成驱动或 adapter 补丁、匹配头文件编译及实机验证，再进入采流与调参。
插件提供编排方法、工具和适配资料工作表；没有宣称一个通用 API 已能为任意 Sensor 自动生成并发布驱动。

## 使用与边界

可说：“检查 X5 的 IMX415 接入条件”“点亮这颗相机并预览”“改善暗部细节，保留原始配置可恢复”。
“做 ISP 调优”会先检查 Bayer RAW、原生 tuning/schema 与恢复能力；缺少实际适配器时报告缺口。
所有写入继续经过宿主和 d-obs 权限，连接器不执行 shell、下载驱动或绕过平台。
断连/超时不自动重试写入，应先查询 deviceRuns；软件测试不代表硬件或画质通过。

下载效果库时，先从 `vision_isp_tuning_export` 取得归档 ID、SHA-256 和字节数，再用独立连接器的
`vision_isp_tuning_download` 保存所选文件。Studio 支持对话附件时可直接下载，其他宿主使用本机
`Downloads` 中的保存路径。原始 SDK 库和厂商候选各有独立 ID，加载候选时只使用 `vendorArtifact.id`。

d-obs 插件中心另提供 `camera-workshop.json`：这是只读知识/面板/助手指引包，
不是 Studio ZIP，也不会单独赋予硬件写权限。完整执行由核心视觉工具承担。

## 包内软件与板端准备

包内 `tools/` 包含原生相机服务、只读预检、帧转换、ISP 快照/回读、离线标定算法，以及
既有 UVC/通用 runner。必须一起保留相邻 Python 文件；原生源码位于
`tools/vision-x5-native/`，以目标 X5 的真实 SDK headers/libraries 和官方传感器配置编译。
包不含 SDK、传感器寄存器表、驱动、private config、运行态 fixture 或编译后的二进制。
仅附带三份原生 C 的隔离 SDK shim 测试源码，使 `make test` 在提供匹配的官方 headers
和传感器配置后可运行；这些测试不注册平台 adapter，不访问硬件，也不证明实机通过。
离线标定需要服务器已有 NumPy；库/模块/mode 不支持时返回真实未就绪，不能用 fixture 替代。

先在当前 X5 上只读预检，记录实际 SDK/系统版本、CSI 与 I²C sysfs 事实，再按
包内 `docs/vision-workshop-x5-native.md` 的契约配置私有 daemon 和平台 adapter。
SDK 版本、模式、端口、排线和原始效果库需要实际核对；插件安装不会自动连接板卡、
编译/安装库、注册 adapter 或上线服务。`SOURCE-MANIFEST.json` 提供包内文件 SHA-256。

交付与验收工作区支持显式标准、阈值与图像/参数绑定的操作者记录、厂商候选 JSON 归档及可复用调优手册。记录满足阈值、SDK 重载记录和独立画质认证分别展示；真实效果仍以指定设备与场景验收为准。

## 团队经验已进入插件

[现场操作指引](skills/rdk-camera-workshop/references/bringup-and-isp-field-playbook.md)覆盖 USB 最小闭环、Studio 真实 MIPI、专家操作记录、相机选型与供货、验证素材起点、版本优先排障、Tuning guide、真实场景对比、告警分级与内部验收。知识详情的 `teamExperience` 与插件中心的团队经验面板提供对应检索；完整 ZIP 同时附带 `knowledge/camera-field-experience.json`，离线也可读取。

历史版本、供货与画质案例均标为用户报告，未独立复核，不修改设备准入或画质状态。新 Sensor 驱动生成、设备树生成及自动编译部署仍未实现。

可以说：“按团队经验规划这颗相机从当前状态到 ISP 验收的步骤”“I²C 有地址但 tuning 进不去，先查版本与真实链路”“根据 Tuning guide 改善雾感和彩噪，并保存前后图与恢复记录”。
