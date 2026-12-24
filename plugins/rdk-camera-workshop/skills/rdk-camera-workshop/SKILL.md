---
name: rdk-camera-workshop
description: 在 RDK Studio 或兼容 MCP 宿主中，将新型号资料核对、适配缺口、点亮、稳定性检查、看图 ISP 调试、在线/离线确定性自动调参与盲评和恢复交付串成有证据的 AI 相机流程。开启或继续视觉 Workshop 课堂不需要设备连接，按「开课入口」直接打开课堂。用于“新相机适配”“相机全流程 AI 化”“从 Datasheet 点亮相机”“自然语言相机调试”“ISP 调优”“自动调参”“画质盲评”“camera bringup”，也处理已支持相机、USB/UVC 最小闭环、MIPI 失败及相关闪连排查。通用方法可复用；实际驱动和可执行能力取当前适配器与回执，不宣称自动支持任意 Sensor。不用于 YOLO 或 VLM 部署。
trigger: RDK Camera AI, 帮我拍张照, 相机拍照, 相机点亮, 新相机适配, 新sensor, 相机全流程AI, Datasheet点亮, 相机调试, ISP, 自动调参, 盲评, 盲测, 画质评分, UVC, IMX415, MIPI, USB 闪连, RAW, RAW 采集, 采集清单, 标定, camera bringup, camera tuning
version: 1.3.1
risk: medium
requires_board: false
permissions: network
category: device
enabled: true
---

# 相机点亮与 ISP 调优

## 开课入口（先于本技能的其他步骤）

学员说「用 AI 调 ISP 参数」「自动调参」「模拟调优」，且没有明确要当前相机、实拍或板端 ISP 时，加载 `ai-isp-tuning` 技能并按其入口执行离线自动调参。已登记的板卡离线不改变这一分流，不要先做设备预检。

学员要开启、打开或继续视觉 Workshop（课堂、课表、课堂工作台）时，改用课程服务 `rdk-vision-workshop` 的 `vision_course_view({})`：在 Studio 内宿主会自动在右侧工作台打开，把回执中的 `browserLink` 一并交给学员备用，不要再调用 `studio_open_url`。开课不需要板卡、相机或设备连接，不要为此调用 `device_list_all`、`device_diagnose`、`vision_camera_probe`，也不要调用 `tool_search`、`plugin_list` 或 `exec`。本轮没有 `mcp__rdk-vision-workshop__search` 时，立即调用 `ask_user_question`，只问一个问题「本轮对话尚未加载视觉 Workshop 的课堂工具（mcp__rdk-vision-workshop__vision_course_view），现在打开课堂吗？」，选项为「打开视觉 Workshop（mcp__rdk-vision-workshop__vision_course_view）」和「暂不打开」；问题与选项里的工具引用是宿主在下一轮挂载课程服务的依据，逐字保留。学员提交后下一轮再调用 `vision_course_view`。

## 0. 双插件意图分流与防误调矩阵（优先核对）

| 用户意图 | 正确工具通道 | 禁止误调（反例） |
|---|---|---|
| 免接相机图片/本地照片/RAW 模拟调优、180 分钟课堂课表与工作台 | `rdk-vision-workshop` 的 `vision_course_isp_example` / `vision_course_next` / `vision_course_view` | 勿调 `vision_camera_probe` 或 `vision_ai_debug_start` |
| 课堂三图基线采集、课堂单项/多参数联调、课堂恢复 | `rdk-vision-workshop` 的 `vision_course_camera` / `vision_course_isp` | 勿绕过课堂工位私自创建新实验写硬件 |
| 新 Sensor 适配、点亮、采流诊断、实机多轮 AI 看图调试、效果库导出/重载、交付验收 | 本插件 `rdk-camera-workshop` 的 `vision_camera_*` / `vision_ai_debug_*` / `vision_isp_*` / `vision_workshop_delivery` | 勿用示例图模拟替代真机实拍或跳过 `probe`/`readiness` |
| 离线标定（BLC/LSC/CCM/AWB）计算与查看 | 课堂工位内优先 `vision_course_calibration*`；独立相机实验用 `vision_calibration_*` | 上板应用唯一入口为 `vision_calibration_apply`（AWB 必传 `options.illuminantId`） |

### 高频场景端到端工具链速查（按顺序执行，禁跳步）

| 高频任务 | 标准原子工具链 | 关键验收与退出门禁 |
|---|---|---|
| 新 Sensor 适配缺口评估 | `vision_camera_knowledge_search/get` → `vision_workshop_runtime_status` → `vision_experiment_create`（无匹配 adapter 时省略 `targetId`）→ `vision_camera_workflow` | 仅报真实 `missingAdaptation` 与工程任务，不借用他型号 `targetId` |
| X5 / IMX415 点亮开流 | 优先一键 `vision_camera_bringup_flow(experimentId)`（内部按安全顺序串联 `probe` 恢复围栏检查 → `bringup` → `pipeline_validate` → `capture_frame` → `controls_get` 并附首帧预览）；若需分步排查则依次调用单步原子工具 | 核对每阶段回执、首帧哈希与可写参数清单；遇恢复围栏立即停止先恢复 |
| 实机有界 AI 看图调优 | `vision_camera_readiness` → `vision_camera_controls_get` → `vision_ai_debug_start(goal,maxRounds)` → 轮询 `vision_ai_debug_status` → `vision_ai_debug_preview(experimentId,runId)` 在聊天展示前后对比图 | 核对 `adjustmentCount`、原尺寸锐度/噪点遥测、独立回读与终态新帧；退化则 `vision_ai_debug_restore_original` |
| 通用能力发现 | `vision_camera_capabilities` 只读调用 probe + controls_get，归一化控件语义与自动开关依赖，输出 L0–L3 档位、控制家族、覆盖与缺口 | 只读不写设备；档位来自适配器声明与实际回执，不代表画质验收或当前硬件已验证 |
| 自动调参（在线/离线/预览/盲评） | 流程、评分口径与盲评协议见 [UVC/图片自动调参与盲评](references/auto-tune-and-blind-review.md)。在线：`vision_auto_tune_run`（一次写入多项控制→复拍评分；采帧前自动等待 AE/AWB 收敛并对连续 3 帧取中位合成，写入后设稳定窗口；未改善或出现裁切/亮度/白平衡回归时按 50%/25% 回退步长重试，仍无改善则自动回滚并复核，默认2轮）；离线：`vision_auto_tune_plan` 读归档帧给方案、`vision_auto_tune_evaluate` 对比两张归档帧、`vision_auto_tune_preview` 在归档帧上做近似控制迁移并返回模拟 PNG/预测评分（simulated，不访问设备）、`vision_auto_tune_review` 生成随机左右顺序且不泄露调前/调后标签的 HTML 盲评页与仅组织者可见的 reveal、`vision_auto_tune_review_summary` 汇总本地导出投票（胜率/置信度加权/Wilson 区间） | 在线写控制后必核对回读与最终帧；离线只读不访问设备；预览是近似模型，建模整体亮度/对比/gamma/饱和度/色温/曝光增益/锐化（半径1反锐化掩模），未建模对焦/降噪/色相旋转，不代表真机复拍；客观评分含亮度/对比/白平衡（优先低饱和中性像素）/裁切/分位影调/边缘噪声代理；盲评页由人本地投票导出 JSON 并可用 summary 汇总，单次偏好不构成验收；按语义使用实际存在的控制（亮度/对比/gamma/饱和度/曝光/增益/白平衡/RGB增益/锐度），客观评分不代表人工画质验收 |
| 离线标定到安全上板 | 一键链：`vision_calibration_auto`（本实验已归档暗场/平场/灰卡/色卡/点阵图素材自动 BLC→LSC→NP→CCM→AWB→Gamma→CA；NP/Gamma 需在 engines 或 options 显式请求；NP/Gamma/CA 仅离线可算、无上板绑定，缺省沿用本链 BLC 黑电平）；分步：`vision_calibration_engines` → `vision_calibration_task_create/run` → `vision_calibration_task_result` → `vision_calibration_apply_plan` → 授权后 `vision_calibration_apply`；MIPI 实拍 RAW 备料与外部 ISP Lab 对照见 [MIPI RAW 采集清单](references/mipi-raw-capture-checklist.md) | 先查 `apply_plan` 且用户确认后再写设备；上板后必拍新帧并保留原快照；UVC 无 Bayer RAW 不套用本行 |
| 异常恢复与交付验收 | `vision_camera_readiness` → `vision_isp_restore(baselineId)` 或 `vision_ai_debug_restore_original` → `vision_camera_capture_frame` → `vision_workshop_delivery` | 确认 `recovery.status` 闭环与新帧校验通过，缺终态证据即报未确认 |

## Studio 拍照和课程基线

- 打开或继续视觉 Workshop 时，先从 `rdk-vision-workshop` 调用 `vision_course_view({"presentation":"browser"})`，把工作台链接交给学员。
- 日常拍照按回执回答；仅在课程基线阶段或用户要求采三图时列 RAW/ISP/重渲染（`baselineRequested:false` 表示未采三图）。
- 查询能力时调用 `vision_workshop_runtime_status`，有已绑定实验再查 `vision_camera_workflow`；连接失败用 `vision_connection_status` 说明配置缺口。
- 合并版拍照用 `vision_course_camera(action:"photo")`，展示已拍/基线图用只读 `vision_course_camera_status`（仅明确要求重拍才新采）；独立相机版用 `vision_camera_capture_frame`。能力缺失时说明缺项，禁改用板端脚本猜路径或私切 ISP 模式，只读请求保持只读。

## 能力与操作范围

使用当前运行中发现的 `vision_*` 工具；Studio 原生桥的名称前缀为
`mcp__rdk-camera-workshop__`。安装插件不安装 Sensor 驱动或原生 ISP adapter。
先检索知识再读设备能力，不以资料推断已点亮；知识带 `sections` 时按需用 `knowledge_get(section)` 读取，目录可 `search` + `nextOffset` 翻页。
通用知识的 `not_admitted` 非当前实验准入结论；`controls_set` 与原生 `apply_tuning` 为不同写通道，互不推导。先查 `readiness.aiDebug.canStart`，由真实 `probe` 规则、恢复和执行回执限定范围。

按场景先读对应参考（历史实机记录仅作参考，本次状态取当前 probe/getter/新帧/恢复回执）：
- 新型号接入 / 全流程 AI / 跨接线或模式调试：[新 Sensor 的 AI 工作流与证据状态机](references/new-sensor-ai-workflow.md)
- X5 / 亚博 IMX415 兼容、lane、旧 SDK、开流失败、恢复或 USB 网络：[兼容性与失败恢复](references/imx415-compatibility-and-recovery.md)
- 系统调曝光/降噪/锐化、组合复验、偶发彩条/RAW 校验失败/内置图案与 30fps 接收策略：[系统调试与组合复验流程](references/systematic-isp-search.md)（单消费者采流助手与离线只读观察/候选脚本源码见该文档，未接入宿主时不宣称 MCP 已上线）
- 快速点亮、USB 最小闭环、选型供货、雾感彩噪或演示：[点亮与 ISP 现场操作指引](references/bringup-and-isp-field-playbook.md)（知识 `teamExperience` 同步提供）
- ISPStudio 源码标定引擎接入与验收：[源码标定引擎与真实验收](references/ispstudio-calibration.md)（含 2026-12-24 上游 X5 回灌读回探针实测与 ISP Lab Web 外部参考）
- 接 MIPI 模组后的 Linear RAW 采集与交付：[MIPI RAW 采集清单](references/mipi-raw-capture-checklist.md)（BLC/NP/LSC/CCM/AWB/CA 命名、数量、灯型与交付边界；UVC 不适用）
- UVC / 图片确定性自动调参、回退重试、盲评页与投票汇总口径：[UVC/图片自动调参与盲评](references/auto-tune-and-blind-review.md)

## 任务边界与阶段规划

- 按目标与已有证据选择 USB 闭环、Studio MIPI、原生 ISP 或场景验收阶段，从缺口续跑；不把供应商既有驱动复用当 AI 从零适配。用户报告的历史版本、供货或画质案例须本次核实；标定缺失 warning 须匹配版本的默认/回退库与实际出图均取证后才判不阻塞。
- `bringup` 仅启动已适配驱动/模式，不自动生成、编译或部署新驱动。无驱动时先核对资料与缺口，形成工程任务交用户授权的宿主开发工具补丁、构建、隔离测试并接入适配器；不自造 MCP 名称、不打包私有 SSH helper、不用任意 shell 绕过原子接口。
- 开场先说明当前能做什么、卡点与下一步；结束时先报目标达成度、当前实际参数、终态新帧及噪点/细节/颜色/曝光退化，再按需列历史推荐与哈希。恢复错误优先于旧成功状态，缺终态证据报未确认。

## 先确认本次可以执行什么

1. 用 `vision_camera_knowledge_search/get` 检索板型与型号（X5 亚博 IMX415：`x5-yahboom-imx415`；RDK S100 / IMX219：`s100-imx219-mipi`，仅文档核对无实机证据且无 S100 adapter），文档事实与实机证据分开汇报。
2. 读取真实 `/capabilities`：有 `vision_workshop_runtime_status` 时直接调用；否则先用 `vision_workshop_capabilities` 发现目录，再通过 `vision_workshop_execute` 执行目录中的 GET（运行状态与操作目录不可混用）。
3. 只选择当前登记且板型、Sensor、接口、SDK、模式匹配的 `targetId`；缺原生适配器/接线/模式时说明缺口并停止对应硬件操作，不得以 S100/UVC 记录覆盖 X5 MIPI / Bayer RAW / 原生 ISP。
4. 列出或读取当前身份实验。有 typed `vision_experiment_list/get/create` 则使用，否则经 `vision_workshop_execute` 执行。已有匹配 adapter 时绑定；新型号尚无 adapter 时省略 `targetId` 创建未绑定实验，用 `vision_camera_workflow` 读 `missingAdaptation` 推进工程规划（不借用其他 Sensor 的 `targetId`，硬件执行前才绑定真实 adapter）。不自行构造主机、shell、下载地址、SDK 索引或凭据。
5. 用 `vision_camera_workflow({experimentId})` 读阶段诊断与 `nextActions`（不探测设备）；用 `vision_camera_stream_analyze` 分析已归档 SDK 帧；用 `vision_camera_response_analyze` 对同实验 A1/B/A2 各 3–8 张归档 PNG 及可选 ROI 做像素输出观察（亮度降低或 A2 回归不代表文字清晰、物理标定或完整恢复，不用分数替代看图）。

## 自然语言点亮与调优

- **点亮与开流**：工具列表含 `vision_camera_bringup_flow` 时优先一键调用（自动完成 `probe` 恢复围栏检查 → `bringup` → `pipeline_validate` → 首帧 `capture_frame` + Studio 内联看图 → `controls_get` 可调清单）；需单步排查时依次调用 `vision_camera_probe` → `vision_pipeline_validate` → `vision_camera_bringup`（X5 HBN 首版按 `probe → bringup → pipeline_validate` 顺序，开流前 `actual_stream_required` 为待点亮；先点亮、采新帧并保存原始快照再调优），保存尺寸、时间、配置哈希与来源，无可辨识新帧不报正常。单帧查看可用只读 `vision_camera_frame_preview`。
- **有界 AI 调优**：先核对 `controls_get` 支持范围/可写态与恢复能力，再用 `vision_ai_debug_start` 提交目标（`maxRounds` 1–6 默认 4，课堂/限时压缩到 1–2 并在目标写明上限）并轮询 `status`（`adjustmentCount` 为实写轮数）。调试完成或阶段性检视时调用只读 `vision_ai_debug_preview` 把真实相机原始帧与最优/终态帧合成为带亮度/暗部/高光/原尺寸锐度与噪点差值的对照图内联展示给用户。模型看原始/最佳/当前实图，不在技能写死参数序列。
- **原生 ISP AI 路径**：要求 `probe.baseline` 为完整 `x5-hbn-isp-v2`（需 ABI 2 库；ABI 1 仅支持 MANUAL CPROC，缺库保持只读）及真实允许 `rules`，且支持 `apply_tuning`/`tuning_export`。数值调整用 `patches:[{path,value,reason}]`（每轮 ≤3 规则叶子）；具 SDK 模式读回资格的布尔开关可用 `values` 单独切换（模式与数值不可混写，切后先 `tuning_get` 建该模式新基线再于下轮调值；AUTO 旧锚点不可写 MANUAL；完整原始快照独立保留）。UVC/普通路径按实际 `controls` 用 `values`；AUTO 下不把 `manual_attr` 当生效值。
- **RAW 与手动前提**：原生 ISP / RAW 仅在适配器声明支持时调用 `vision_raw_capture`、`vision_isp_generate/process_raw/apply/restore`；允许路径取自真实基线，不编造厂商字段。基线导入可用 typed `vision_tuning_baseline_import` 或目录中的 baseline 操作。IR-CUT 与手动调焦无软件接口时交操作员处理。
- **诚实评价**：核对每轮新帧、真实回读、停止原因与恢复回执；模型 `improved/done`、全图变暗或统计变化不等同画质通过，不代填人工评分、不编造 SNR；构图变化或自动算法未稳时保留比较限制，目标退化时否决候选。

## 原生 ISP 与标定

- **准入与快照**：先查 `vision_camera_readiness`（仅投影保存证据，不探测设备）；`recovery.status=unconfirmed` 时先恢复并核对回读与新帧再开新调试。手动编排写入前必先 `vision_isp_tuning_get` 独立保存本轮 `baselineId` 与哈希（`bringup` 不更新基线；模式切换后 `tuning_get` 得到的 MANUAL 基线不覆盖原始恢复版本），恢复时显式传原始 `baselineId` 并核对 `appliedHash/readbackHash`。
- **效果库与回执边界**：完整效果库与公开模块快照范围不同。`vision_isp_tuning_load` 优先传已导出归档 `artifactId`（与外部 `contentBase64`+`sha256` 互斥，不传文件路径或复制大文件）。带 `projection: bounded_mcp_receipt` 仅为摘要，完整值在实验基线/REST。写后必做独立 SDK 回读与恢复取证；候选按 float32 / seconds-float32-us 精度量化复查。
- **RAW 回灌与离线标定**：X5 RAW 回放要求 RAW 元数据含正曝光/增益且目标 AE/AWB 为 MANUAL 并严格匹配（不可补造旧元数据）；`raw_replay_preflight` / `writeOutcome:not_attempted` 表示未写 SDK，按缺口修正前提；`vision_isp_process_raw` 须核对哈希、回读、匹配输出帧 ID/提交时间及 live 恢复。标定用 `vision_calibration_asset_import/list`、`vision_calibration_engines`、`vision_calibration_task_create/list/get/run/result`（ISPStudio 显式 `engine:"ispstudio"`）；先查 `vision_calibration_apply_plan` 再经授权调用 `vision_calibration_apply(taskId,options)`（服务读可信结果，禁伪造参数）；算法结果不等于光学/画质真机验收。

## 禁止事项

- 写工具（`controls_set`、`ai_debug_start/restore`、`isp_apply/restore/tuning_load`、`calibration_asset_import/task_create/task_run/apply`）严格保持宿主审批边界。
- 不伪造硬件验证、标定、独立 readback 或恢复成功；按证据分别报告成熟度。
- 不用板端 shell、任意路径、寄存器写入或 I²C 扫描绕过平台原子能力与授权。

## 失败、取消与交付

- 超时或断连可能已写入：先查 `deviceRuns` 与实际控制，禁止盲目重放。取消后轮询至真实恢复回执，无法确认报 `unknown/failed`。
- 离线配置恢复与恢复后开流/新帧分别核对；hash 匹配但取帧失败时保留流恢复未确认，不清除 recovery fence。普通 ROS `image_raw`、JPEG/PNG、NV12/YUYV 与 UVC 控制不可冒充 Bayer RAW 或 X5 原生 ISP 证据。

## Workshop 交付与验收

- 用 `vision_workshop_delivery` 查交付缺口、目标与记录；无设备可先 `vision_acceptance_plan_save` 存验收计划；用 `vision_delivery_target_select` 显式选定交付版本。
- `vision_acceptance_record` 仅经明确授权录入操作者实测或观察并绑定图像与参数哈希，不代填分数；模型判断、PNG 统计与外部测量分别标注，`recorded_pass` 非独立画质认证。
- 厂商候选库须具匹配真实 SDK/模式/模板/模块的服务端字段绑定并完整覆盖改动字段；导出返回 `vendorArtifact.id` 时优先按 `artifactId` 加载，导入外部字节须显式 `artifactRole: vendor_effect_library_candidate`，缺回执或校验即停。
- 交付 ZIP 须含 `delivery.json`、调优手册、实拍与版本证据（有候选才归档 `vendor-tuning/<id>.json`），核对独立回读、新帧、新会话重载（`fresh_session_reload_recorded` 仅限匹配 profile）与原值恢复。
- **离线诊断脚本与 30fps 接收策略**：归档相位/色调/笔画/白纸偏色/macOS OCR/X5 Gamma 候选构造等 8 份只读离线脚本，以及 `x5-common-auto-gamma-band-v1` 与 `receiverCompatibility` 30fps 实测口径，均详见 [系统调试与组合复验流程](references/systematic-isp-search.md)（脚本仅读本地归档，不注册 MCP 工具、不授予正式 RAW/标定/画质通过资格）。
