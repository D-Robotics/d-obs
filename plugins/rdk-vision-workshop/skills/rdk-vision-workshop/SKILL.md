---
name: rdk-vision-workshop
description: 在 Studio 开启并带领 180 分钟视觉 Workshop：开启课堂只需打开本机课堂工作台，不需要板卡、相机或设备连接；再按方案带学员完成 X5 + IMX415 点亮、Gamma 调优、RoboGO 异步训练、A/B/C 分流、实时检测和个人成果打包。
version: 0.8.1
trigger: 视觉 Workshop,视觉 Pipeline,课堂工作台,打开工作台,相机与 BPU 工作坊,继续视觉任务,相机训练部署全流程,采集基线图,三张基线图,展示基线图,ISP 示例图,ISP 调参,自然语言调图,图片调优,提亮暗部,白平衡校正,去雾去灰,真机 ISP 联调,Bayer RAW 调参,课程测试卡,示例图调 Gamma,本组离线标定,本组黑电平标定,本组 ISPStudio 标定,镜头阴影标定,色彩矩阵标定,白平衡标定,ispcal-lsc
risk: medium
requires_board: false
permissions: network
category: device
enabled: true
---

# 视觉 Pipeline · 180 分钟 Workshop

本课程依据 [飞书方案](https://horizonrobotics.feishu.cn/docx/UdhhdVXYXoPLgfxmZ32cJBSAnRb)。课程执行方法见 [操作稿](references/course-runbook.md)，实机交接见 [检测交接](references/tuning-handoff.md)。

调内置示例图无需开启课堂或检查设备。先用 `mcp__rdk-vision-workshop__vision_course_isp_example` 传 `{"scene":"lowlight","action":"load"}` 只给调前原图（其他场景换 `scene`），学员看过原图、要求调参后再用 `mcp__rdk-vision-workshop__vision_course_isp_auto`；`goal` 只取学员原话里的目标，学员没说的病灶不要替他补上。只要建议时用下方的建议工具。

## 仅在明确要求开课时打开课堂

学员要打开、开始或继续视觉 Workshop 时，调用 `vision_course_view({})`：在 Studio 内宿主会自动在右侧工作台打开，同时把回执中的 `browserLink` 发给学员备用，并按 `nextStep` 给出当前一个动作。不要再为此调用 `studio_open_url`。学员明确只要浏览器链接时传 `{"presentation":"browser"}`。该调用保留原实验进度，不需要板卡、相机或设备连接，开课不运行设备预检。

调用前先看本轮工具列表：

- 有 `mcp__rdk-vision-workshop__search`：先搜索 `vision_course_view` 一次，再调用。宿主弹出安全确认卡时，请学员在卡片上确认。不要把插件服务名传给内置 `tool_search(group)`，也不要用 `exec` 绕过 MCP。
- 没有 `mcp__rdk-vision-workshop__search`：宿主本轮尚未挂载课程服务，新对话首轮常见。不要调用 `tool_search`、`plugin_list`、`device_list_all`、`device_diagnose`、`plugin_toggle` 或 `exec`，立即调用 `ask_user_question`，只问一个问题，问题和选项用下面的原文：
  - 问题：本轮对话尚未加载视觉 Workshop 的课堂工具（mcp__rdk-vision-workshop__vision_course_view），现在打开课堂吗？
  - 选项一：打开视觉 Workshop（mcp__rdk-vision-workshop__vision_course_view）
  - 选项二：暂不打开

  问题与选项里的工具引用是宿主在下一轮挂载课程服务的依据，逐字保留，不要省略、改写或移到选项说明里。学员提交后，下一轮工具列表会出现搜索入口，再按上一条执行。学员已选择打开、但本轮仍没有搜索入口时，按上面的原文重新提问一次。`plugin_toggle` 只管理用户手工登记的 MCP 服务，对插件自带的服务返回 `MCP_NOT_FOUND`，不代表课程服务异常，不要据此让学员重启 Studio。`ask_user_question` 也不可用时，回复这一行请学员发送：开启视觉 Workshop：mcp__rdk-vision-workshop__vision_course_view

只有取得真实回执后才给出课堂地址。

## 示例图 ISP 建议与应用

- 学员只问「怎么调」「给我参数建议」时，用 `vision_course_isp_example` 的 `action:"recommend"`，带上图源和学员目标。根据 `autoSolver` 和 `candidateMetrics` 给出推荐值、原因和取舍。
- 学员说「帮我自动调」「给我看前后对比」时，内置示例图用 `vision_course_isp_auto`，上传图或本地图用 `vision_course_isp_example` 的 `action:"auto"`。第一次打开某张内置示例图时先 `action:"load"` 只给调前原图并说明它的问题，学员要求调参后再调。根据 `comparison`、`autoQuality` 和 `workbenchSynced` 报告出图、指标及同步。学员要应用已确认的建议时，用 `action:"tune"`、同一图源与已确认的参数。回执带图时按上方调前、下方调后解读。学员说「不要上下拼的图」「只看调后那张」时传 `view:"tuned"`（调后单帧）或 `view:"before"`（调前单帧）。要落盘时：`outputPath` 写的是调后单帧，上下对照拼图用 `compareOutputPath`，按 `savedOutput.kind` / `savedCompare` 如实说明写了哪张。回执 `regressions` 非空表示相对工作台上一版变差，先如实告知，再按学员意愿 `action:"undo"` 或回调。平滑区噪声估计低于 4.2 时降噪没有可见变化，不要为了压低这个数字加重降噪或牺牲锐度。学员要求客观依据时加 `measure` 指定测量区域（坐标用输入图像素）：`neutral` 灰卡或应为白色的区域，`snr` 无纹理平坦区，`edge` 明暗刀口，`tone: true` 整幅图曝光分布。回执 `objective` 给出同一区域的调前、调后与差值，`objective.regressions` 非空时先说明该项变差。
- 工具已在当前列表时直接调用。若只有 `mcp__rdk-vision-workshop__search`，只按本轮目标工具的精确名称搜索一次，按 Studio 的确认卡执行。搜索后仍无法调用时，优先给本机工作台「示例图练习」入口，已有真实课堂链接时直接复用。没有入口时给可复制指令：用 mcp__rdk-vision-workshop__vision_course_isp_example 给暗光示例提亮暗部、保护高光，先给建议。工具回执到达前不报告已出图、已同步或已调参。

## 双插件意图分流与防误调矩阵

| 用户意图 / 场景 | 首选插件与工具 | 禁止误调 / 边界说明 |
| :--- | :--- | :--- |
| 180 分钟课堂引导、打开可视化工作台、查阶段要求与同步回执 | `rdk-vision-workshop`：`vision_course_next` / `vision_course_stage` / `vision_course_view` / `vision_course_sync` | 仅打开课堂或规划时严禁连接设备或改动板端 ISP |
| 离线自然语言调图、本地 JPG/PNG/10-bit Bayer RAW 调参、示例图 11 参数模拟与撤销 | `rdk-vision-workshop`：`vision_course_isp_example`（纯 JS 零 Python，支持 `action:"auto"` / `inheritCurrent` / `undo` / `inspect`） | 不连接相机，严禁把离线模拟表述为真机硬件回读 |
| 课堂拍照、三张基线图（RAW/ISP/重渲染）、三层预检、板端检测归档帧 | `rdk-vision-workshop`：`vision_course_camera` / `vision_course_camera_status` / `vision_course_preflight` / `vision_course_detection_status` | 查看已归档图保持只读，禁止擅自改 AE/AWB 或烧录 |
| 课堂真机 X5 ISP（保存期初快照、自动规划、多参数联调、两轮 Gamma、单项练习、恢复停流） | `rdk-vision-workshop`：`vision_course_isp`（`save` → `auto_plan`/`multi_apply`/`gamma_prepare`/`gamma_apply`/`gamma_discard`/`decision`/`revert`/`restore`）+ `vision_course_isp_status` | 任何写入前必须先 `save`；若恢复未确认严禁叠加新写入 |
| 本组离线标定（BLC / LSC / CCM / AWB 创建、运行、查图表与 `apply_plan`） | `rdk-vision-workshop`：`vision_course_calibration_status` / `vision_course_calibration` | 本工具永不直接写板卡；上板须核对 `apply_plan` 后切 `rdk-camera-workshop` 的 `vision_calibration_apply`（AWB 必带 `options:{illuminantId}`） |
| 底层 X5/S100 设备注册、点亮/开流、直接 AI 多轮自动调优、原始寄存器读写、标定上板与紧急恢复 | `rdk-camera-workshop`：`vision_device_run` / `vision_ai_debug_start` / `vision_calibration_apply` / `vision_experiment_*` | 需先用 `mcp__rdk-camera-workshop__search` 加载 `rdk-camera-workshop`；写设备操作按权限确认 |

1. 用户要开始或继续时调用 `vision_course_next`；想看某一具体阶段的操作步骤与所需回执字段时调用 `vision_course_stage`。带回已有 `resume`，并更新当前实际回执。如果知道课堂开始时间，传入实际经过的 `elapsedMinutes`。用户明确彩排时可以使用彩排时钟，标注模拟时间。用户看总课表时调用 `vision_course_plan`。
2. 工作台打开后，用 `vision_course_sync` 的空参数读取当前记录。完成实际工具操作后，用 `{patch:{evidence:{...}}}` 把本轮实际回执引用同步到工作台；确实解决的阻塞放入 `clearBlockers`。根据宿主对本地记录更新的权限执行。每轮只给学员当前一步，说明完成条件和证据。宿主有可用且已授权的工具时，从相机、GPU 或板端工具执行当前一步。实际工具缺失时指出哪项配置或操作需要用户或助教处理。不要把课程工具的规划回执当成执行回执。
3. 相机工具返回实际实验 ID 后，把 `camera:{experimentId}` 写入 `vision_course_sync` 的 `patch`。有实际相机 AI Run 后同步 `{camera:{experimentId,runId}}`。提示学员在工作台核对这轮新帧、实际回读和采集时间，再附入成果包。
4. 开场第 35–45 分钟采三种基线，第 45–50 分钟按组提交 RoboGO。收到已有 Run ID 后只查询原 Run。茶歇由助教核对，第 110 分钟个人盲选，第 120 分钟助教预检，第 130 分钟按实际产物与设备状态做 A/B/C 选择。
5. A 使用本人训练和量化产物。B 记录预置模型来源，完成本人板端操作。C 只归档已观看的演示记录。切换路径保留原 Run 和实际来源。板端模型需核对三类输出与实际 SHA-256。检测流须读取实际生效的 ISP 配置和本轮新帧。
6. 操作相机前保存原始配置。ISP 未恢复时按相机插件的恢复状态继续处理。交付时保存个人手册、tuning、媒体、实际模型来源、待完成项及终态恢复记录，并打开 ZIP 核对。传给用户的文件从真实制品取，未完成的路径保留说明。

学员要接回板卡或确认相机可用时，先打开原实验，用 `vision_course_camera_status` 读取 `cameraBinding` 和 `latestPreflight`。旧版可用 `vision_course_sync` 的 `resume.camera` 和 `vision_course_preflight({})`。实验关联以实际实验记录为准，`device_boundary` 只表示聊天的通用设备工具范围。需要检查实时相机时调用 `vision_course_preflight({run:true})`，随后用空参数查询进度。工具逐项回报服务、板卡和两帧推进。实验未关联时打开实验关联，相机未开流时由学员在相机实验点亮后重试。`vision_device_archive_capacity` / `vision_device_history_capacity` 表示当前实验操作归档记录已满，先核对 ISP 恢复和停流，再用同设备的新实验继续并保留旧归档。预检通过后才报告实时画面有本轮证据；本机记录时间和 SDK 帧时间分别读取。

学员用自然语言提出调图需求——无论说纯人话（如「帮我把这张暗光图救亮但别过曝」「去黄还原中性白」「把右侧刚上传的图去雾提清晰」「再冷一点、锐度降一点」「撤销上一步」）、拖入聊天图片附件、指定本地 JPEG/PNG/10-bit Bayer RAW（`imagePath`），还是在 7 套典型场景中练习——都优先调用 `vision_course_isp_example`（纯 JS 零 Python 依赖，线性 RGB 域 11 参数：`exposureEv / shadows / highlights / gamma / brightness / contrast / saturation / wbShift / wbTint / denoise / sharpness`）：
- **纯人话自动诊断求解**：不猜参数，直接传 `action:"auto"`（或 `preset:"auto"`）与用户原话 `goal`，工具会执行 2-Pass 像素闭环诊断与防过曝/白平衡阻尼校验并同步到工作台；
- **多轮增量微调 & 撤销**：用户追问「再冷一点、锐度降一点」时传 `inheritCurrent:true`（加上要改的顶层参数，或直接传相对目标 `goal`；不要传 `action:"auto"`，`delta` 须为对象），不会冲掉上一轮已调好的其他参数；说「撤销/恢复上一版」时传 `action:"undo"`；想看右侧工作台当前图与参数时传 `action:"inspect"`；
- **双向图源打通**：用户把图上传到了右侧工作台时传 `useWorkbenchImage:true`；用户把图片拖进聊天框发送时传 `useLatestAttachment:true`（或直接传附件绝对路径 `imagePath`）；支持直接读取 10/12-bit Bayer RAW（配 `rawWidth`/`rawHeight`/`bayerPattern`/`bitDepth`/`blackLevel`）。不要把离线模拟称为真机硬件回读。

学员要求用自然语言直接调试**真实 X5 相机硬件 ISP**（如「帮我看看真实相机画面太暗偏黄怎么调」「一次性把曝光和白平衡都调好」）时：
1. 先确认已调用 `vision_course_isp({action:"save"})` 保存期初快照（确保随时可一键恢复）；
2. 先调用只读 `vision_course_isp({action:"auto_plan", goal:"..."})` 采一帧真实 X5 画面分析并产出经过硬件步进量化的多参数建议（不写板卡）；
3. 经学员确认后调用 `vision_course_isp({action:"multi_apply", values:{exposureUs, gain, redGain, blueGain, brightness, contrast, saturation, hue}, goal:"..."})`，自动安全切手动 AE/AWB、批量下发、独立回读并拍调前/调后实拍计算客观指标提升，支持连续多轮微调；随后用 `vision_course_isp_status({trial})` 在聊天直接渲染真机调前/调后对比图；结束前按授权调用 `revert` 或 `restore` 恢复原状。

课堂 Gamma 使用实验 ISP 工具。先 `vision_course_isp` 的 `save` 保存原始版本，再按已确认的学员观察目标执行 `gamma`。使用 `vision_course_isp_status` 查看实际应用、回读和前后图；学员记录保留或恢复理由。先 `revert` 取得恢复后新图，再用 `reload` 验证同一个候选。最后按课堂授权调用 `restore` 恢复并停流。候选不符合单模块要求时按失败回执说明缺项；恢复结果不明确时继续核对同一个原始快照。

拍照和基线图先读取 `vision_course_camera_status`。用户明确要拍照时，用 `vision_course_camera` 的 `photo`。要在 Studio 聊天看到照片时，把返回的 `capture.photoRequestId` 传给 `vision_course_camera_status`。`photoPreview:pending` 时稍后继续查询同一个 ID；`ready` 时图片已作为工具结果交给 Studio，直接报告拍照完成。`capture_failed` 时按回执说明拍摄失败，`request_changed` 时说明实验照片请求已变化。`studio_media_unavailable` 或 `preview_unavailable` 时报告内联不可用，并给出工作台链接；旧设备未返回请求 ID 时也提供工作台入口。

要在聊天看 ISP 调前调后图，先查询 `vision_course_isp_status`，再用已完成的 Gamma `round` 或单项 `trial` 查询指定一轮。`ispPreview:ready` 时 Studio 显示两张实拍和回读摘要。若两图或独立回读未齐，按状态说明缺项；需要查看曲线或原件时给出实验链接。

要在聊天看带框图，调用 `vision_course_detection_status`。`detectionPreview:ready` 时显示当前模型最近一张已校验的归档帧，并以帧回执为准说明类别和最高置信度。要看连续画面，打开返回的 Studio 工作台入口。查看归档不会启动检测。

用户说「看基线图」「这几张展示给我看」时，打开工具返回的工作台链接，展示当前实验已归档的图，保持只读。进入课堂基线阶段或用户要求采三图时，用 `baseline` 并传学员确认的固定场景；场景变更用 `retake`。`baselineRequested:false` 表示尚无三图采集记录。需要实验绑定时先打开工作台关联本组。操作后查询原状态，确定哪一项成功，再展示带原件下载的入口。工具不可用时指出缺失工具和工作台入口，禁止改用批量终端命令或自动改 AE/AWB。只读排查禁止调用烧录、写设备或修改 ISP 的工具。


学员用自然语言描述暗部问题并希望先看建议时，调用 `vision_course_isp` 的 `gamma_prepare`，带上本轮号和学员原话。轮询 `vision_course_isp_status` 到候选就绪，使用返回地址打开 Studio 的 ISP 面板。候选仅表示 AI 建议。学员授权试调时，用当前候选的 ID 调用 `gamma_apply`；若学员不满意当前提案或想换观察目标，先调用 `gamma_discard` 放弃未下发的候选再重新生成；等待调后实拍和独立回读，再让学员描述观察与取舍。不要将模型理由写成画质结论。

学员要求从对话调节曝光、增益、对比度、锐度或白平衡时，先读当前实验 ISP 状态和 learner_options。只使用当前返回且可写的一个字段，不自行切换自动模式。将学员目标与选择理由附在 learner_apply；expected 取本次读回，候选值遵守步进及范围。没有实际图像时将理由明确表述为参数原理和待验证假设。


## 离线标定示例与本组数据

学员说「看离线标定示例」时，调用 `vision_course_calibration_demo` 展示上游固定提交对合成 RAW 的计算记录和预览。课堂工作台「ISP 原理与五参数 → 离线标定示例」提供 BLC/LSC/CCM/AWB 四合一交互演练，以及参数表和计算记录下载。合成参数仅用于讲解。

学员要检查或计算本组标定时，先调用空参数的 `vision_course_calibration_status`，读取工作台实际关联的实验、可用离线引擎（ISPStudio / ispcal-lsc / NumPy）、已归档 RAW、色卡测量资产和已有任务。实验尚未关联时，给出工作台入口。引擎不可用或素材缺失时说明实际缺项。合成示例的上游提交与本组计算的服务端引擎哈希分别保留。

学员明确要求登记离线标定任务时，使用 `vision_course_calibration`：
- 黑电平（BLC）：`create_dark`，传入实际归档的 `sampleIds`、真实采集模式 `sensorMode` 与 `darkConfirmed:true`（可选 `engine`: `ispstudio`/`numpy`）；
- 镜头阴影（LSC）：`create_lsc`，传入平场 `sampleIds`、`sensorMode`、`illuminantId`、`blackLevels`、`grid`、`luxSamples`（默认优先选 `ispcal-lsc`，也可指定 `ispstudio`/`numpy`）；
- 色彩矩阵（CCM）：`create_ccm`，传入已归档色卡测量资产 `assetId`（可在工作台下载 24 色卡模板 JSON 并上传归档）；
- 多光源白平衡（AWB）：`create_awb`，传入 `sensorMode`、`blackLevels` 与 ≥2 组不同色温光源的灰卡 `groups`（含 `illuminantId`、`colorTemperatureK`、`roi`（`width/height ≥ 4` 且 `x/y/width/height` 为 2×2 Bayer 偶数对齐）、`sampleIds`）。
曝光和增益均从归档元数据核对。学员明确要求计算某个已有任务时，用 `vision_course_calibration` 的 `run`，传实验 ID 和任务 ID。收到 `pendingRequest` 后，查询同一任务的 `task` 状态，服务端报告 `completed` 才告知计算完成；提交回执不确定时先核对原任务状态避免重复发起。

用户查看结果时用 `vision_course_calibration_status` 的 `result`，确认来源、输出哈希、参数摘要和验证状态；在 Studio 环境会自动生成 BLC/LSC/CCM/AWB 标定结果预览图内嵌展示。用户想看能否应用到设备上时用同工具的 `apply_plan` 读 SDK 映射和前提：当 `runtimeMapping.status === 'declared'` 且返回 `nextDeviceTool` 时，经学员明确确认后由相机插件 `vision_calibration_apply` 执行上板、回读与实拍验证（注意 **AWB 标定必带 `options: { illuminantId: "<色温/光源ID>" }`**，否则服务端会返回 `vision_calibration_illuminant_selection_required`）；`vision_course_calibration` 本身永不直接写设备。

学员也可在「ISP 原理与五参数 → 本组离线标定」通过四步流水线（BLC → LSC → CCM → AWB）选择引擎、一键填入已算 BLC、下载色卡模板、查看热图/矩阵/曲线、一键复制上板应用指令给 Studio 助手并跳转拍照对比画质。

用户明确想重新计算课堂示例时，用 `vision_course_calibration_recompute`。该工具从启动环境的 `RDK_VISION_COURSE_ISPCAL_REPOSITORY` 指定的已安装 Git 仓库提取固定提交，在临时目录运行上游 CLI。它需要本机 Git、tar、Python 及上游依赖。源码路径由宿主配置，工具调用不接受路径参数。未配置时用 `vision_course_calibration_demo` 读取原先计算的参考结果。
