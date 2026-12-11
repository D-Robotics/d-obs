# 视觉 Pipeline · 180 分钟 Workshop

在 Studio 逐步完成 X5 + IMX415 点亮、Gamma、RoboGO 异步训练、A/B/C 分流和个人成果归档。依据 [飞书课程方案](https://horizonrobotics.feishu.cn/docx/UdhhdVXYXoPLgfxmZ32cJBSAnRb)。

1. 解压，在 Studio AI 能力的扩展中心从目录导入插件。选择包含 plugin.json 的目录。
2. 若宿主没有自动注册 MCP，从实际安装目录运行 `node mcp/studio-config.mjs`。在 Studio 设置的 MCP 服务导入配置，保留其他服务。检查实验预检与状态查询，拍摄、ISP 操作和 `vision_course_sync` 按 Studio 的审批权限执行。
3. 在 Studio 新对话发送下面这一行，在 Studio 弹出的安全确认卡上点确认，然后点击助手返回的本机浏览器链接。课堂可以先打开，板卡和相机到对应课程环节再连接。

   > 开启视觉 Workshop：mcp__rdk-vision-workshop__vision_course_view

   直接说「开启视觉 Workshop」也可以：助手会给出开课选项，选中「打开视觉 Workshop」并提交即可。链接点击无响应时，把包含 `#` 后片段的完整地址复制到这台电脑的浏览器。课程入口工具在当前对话不可用时，可在已安装的插件目录运行 `node mcp/server.mjs --classroom-link`，使用打印的地址继续同一个本机实验。
4. 点选课堂流程中的任意模块可以先看内容，包括训练条件、Run 检查和部署路径。训练提交和选择部署路径仍按课堂时段及实际条件开放。学员从 RoboGO 或相机工具取得真实回执，再添加到当前实验。助手可以用 `vision_course_sync` 同步已取得的回执。用「设定进度」标记彩排时间，课堂用「开始计时」。Gamma 实拍从相机工具添加，先选图并写理由，再揭晓参数。
5. 在「本组相机实验」关联 Camera Workshop 的实际实验。工作台沿用该相机插件的本机私有连接配置，可查看帧时间、ISP 实际回读和相机 AI Run。点击「附入成果包」可保存帧与对应回执；有同一 Run 的前后实拍和匹配回读时，可直接打开对照。归档帧按采集时间核对，关联实验不会启动采集或调参。
6. 保存进度 JSON 可以在另一轮继续。添加实际文件后下载个人成果 ZIP，打开检查手册、清单、附件、完成路径和待完成项。浏览器重新打开时需重新选择附件。

含 Workshop 的 RDK Camera AI 合包与本独立插件共用 `rdk-vision-workshop` MCP 服务。若 Studio 显示服务冲突，在扩展中心停用不使用的版本。若以前手动注册了同名服务，在设置中移除那个旧连接，再检测当前启用的插件。

「当前一步」直接带学员进入对应页面。连接预检可写入本组服务和设备回执。保存原始 ISP 后完成两轮 Gamma。第 1 轮从示范目标跟做，第 2 轮填写自己的目标。每轮单独保存相机实拍、独立回读和取舍。用同一份期初配置开始两轮，保留候选后先恢复期初配置。讲师可在实验切换曝光、增益、对比度、锐度和白平衡的既有实机对照。

关联相机实验后，可以在 Studio 桌面聊天里说「用视觉 Workshop 拍一张，直接显示在对话里」。插件等本轮照片归档后把实拍交给聊天。新版 Studio 自动提供本机媒体目录。手动注册课程 MCP 的旧版 Studio 可在 MCP 配置中将 `RDK_VISION_COURSE_STUDIO_MEDIA_DIR` 指向当前 Studio 数据目录下的 `agent-downloads`（绝对路径），再重新连接课程 MCP。已在运行的旧实验需要在导出进度并结束实验后重开，才能返回本轮拍照请求 ID。

也可以说「把第 1 轮 Gamma 调前调后实拍放在聊天里」或「显示本组最近一张带框检测图」。Gamma 和单项 ISP 都使用该轮归档和独立回读。带框图附当前帧的类别、框数和最高置信度，连续取景留在板端检测工作台。并排对照需要支持对照图的 Studio 版本。

实验可在训练卡记录 RoboGO 原 Run 及其状态回执。参加者已有外部训练产物时，组织者可给课程 MCP 配置 `RDK_VISION_COURSE_TRAINING_RECEIPT`，指向本组 `vision-course-x5-evidence-v1` 回执，工作台在读取时标明训练来源。训练回执与 RoboGO 平台任务分别记录。

组织者可以把课程板端运行目录同步到本机，设置 `RDK_VISION_COURSE_BOARD_ARCHIVE`。B 可配置独立的 `RDK_VISION_COURSE_PRESET_BOARD_ARCHIVE`，工作台按已登记的预置 SHA-256 核对该目录。学员读取相应板端结果，核对模型、帧、ISP 和恢复，再保存到成果包。运行和同步方法见[板端操作说明](device/README.md)。

Camera Workshop 默认从用户配置目录的 `connection.json` 读取服务设置。若使用自定义位置，可给 Studio 中课程 MCP 设置环境变量 `RDK_CAMERA_WORKSHOP_CONFIG`，值为该私有文件的绝对路径。凭据保留在相机插件的私有文件中。

MCP 打开的本机工作台跨对话保留，重新调用 `vision_course_view` 可返回同一实验。工作台闲置 8 小时后停止服务，重启后从本机恢复记录和待核对提交。跨场次可用独立的 `RDK_VISION_COURSE_SESSION_DIR` 区分实验。升级前下载进度并关闭旧工作台，升级后按需导入。也可独立运行 `node mcp/workbench.mjs`，打开终端打印的本机地址，并用 `--resume FILE` 恢复进度。要通过插件提交训练请从 Studio 的 MCP 入口打开实验。

工作台和课程工具处理本机实验记录。相机、RoboGO、PTQ 和板端操作由实际宿主工具执行。参考 [完整课程操作稿](skills/rdk-vision-workshop/references/course-runbook.md)。

## 在 Studio 对话里调示例图

- 「用 AI 调节 ISP 的参数」直接对内置暗光示例自动调参并给出前后对比，不需要相机或板卡；之后可以指定逆光、偏黄、薄雾、细节、色卡或测试卡场景，也可以换成自己的图片。
- 「暗光示例怎么调？先给建议。」返回 11 项参数、诊断和候选指标，保留当前画面与历史。
- 「应用这组建议，展示前后对比。」用同一张示例图生成对照，工作台打开时同步结果。图上方是调前，下方是调后。
- 「只看调后那张图」传 `view:"tuned"`，对话卡片显示调后单帧；`view:"before"` 显示调前单帧。要保存对照拼图用 `compareOutputPath`，`outputPath` 保存的是调后单帧。
- 「调完给出色差和噪声的前后数值」时传 `measure` 指定测量区域（坐标用输入图像素）：`neutral` 灰卡或应为白色的区域，`snr` 无纹理平坦区，`edge` 明暗刀口，`tone: true` 整幅图曝光分布。回执的 `objective` 给出同一区域的调前、调后与差值，并列出被调坏的项；数值基于未校准的 8 位 sRGB，不代表相机硬件指标。只传图和 `measure` 是只测不调，不出对照图，也不改动工作台当前版本。
- 「这块纸应该是中性白，按它校正白平衡」：把该区域放进 `measure.neutral` 并用 `action:"auto"`。白平衡有色温与色调两个轴，按该区域一次解出；回执 `neutralAnchor` 给出解与基准区前后色差。
- 在实验室图上框选测量区域：点「中性区」「平坦区」或「刀口」后拖拽框选，每类最多两块，区域随这张图的调参记录保存。图下的「客观测量」表给出各区域的调前、当前、验收线与结果，验收线可直接改；对话里说「按我标的区域校正白平衡」即可，不需要报坐标。「导出报告」把参数、区域、数值和判定存成 JSON。
- 「先别改，试试色温再冷一点色差会怎样」传 `action:"measure"` 配 `measure`：只测量不应用，可带 `inheritCurrent:true`、相对目标或若干参数做试算，不改动当前版本，也不新增调参记录。参数没有变化的轮次同样不新增记录。
- 「校正白平衡，亮度保持不变」这类目标会锁定整幅平均亮度：自动调参后按均亮回补曝光，`autoQuality.checks` 给出 `keep_brightness` 是否达成。
- 右侧工作台没有打开时，对话里的 11 参数调参轮次记录在本机 `~/.rdk-vision-workshop/<目录>/chat-practice.json`（含上传的图片，仅当前用户可读），下一轮可以继续增量微调与撤销；回执以 `practiceRecorded:true` 标明。删除该文件即清空记录。
- Studio 新对话找不到工具时，可复制「用 mcp__rdk-vision-workshop__vision_course_isp_example 给暗光示例提亮暗部、保护高光，先给建议」。按 Studio 卡片确认后仍未执行时，可从本机工作台「示例图练习」继续。

## RoboGO 原 Run

学员从训练卡「连接 RoboGO」进入官方 SSO 授权。进程重启后重新授权。工作台每约 20 秒只读核对原 Run，直至失败或核实 X5 INT8 产物，也可按「刷新原 Run」。若原 Run 的响应没有附带唯一且明确标为 X5 INT8 的制品摘要，A 保持待核对。下载后把 .bin 的 SHA-256 与原 Run、PTQ 和上板回执比对。

组织方核对本组 RoboGO 镜像、算力、计费、挂载和配额后，在 `~/.config/rdk-vision-workshop/training-profile.json` 保存实验模板，也可用 `RDK_VISION_ROBOGO_TRAINING_PROFILE` 指定私有 JSON 的绝对路径。模板与凭据分开保存。工作台会重新读取文件，可在已授权实验补齐。JSON 的 `input` 使用官方 `training_jobs.prepare_create` 所需字段，按课程设置 YOLOv8s、640 和 100 轮。确认页显示预检的实际参数，确认后发起一次提交。结果不明确时，从 RoboGO 任务列表核对并绑定原任务。实验也可在 RoboGO 网页提交，再录入原任务 ID。


### 自然语言图片 ISP 调试（7 套高代表性场景 + 本地图片 + 7 项实时模拟 + 8 项讲师实拍对照）

课堂提供 7 套免接相机即可练习的典型 ISP 示例场景：`lowlight`（暗光机器人工作台）、`backlight`（逆光通道机器人 HDR）、`warm_wb`（暖黄偏色室内桌面）、`hazy`（起雾泛白智慧仓库）、`macro_detail`（多色精密零件与刻度尺）、`colorchecker`（24 色卡 + 21 阶灰阶 + 西门子星标板）和 `chart`（经典合成测试卡，MCP 空参默认）。在 Studio 对话里既可以直接用自然语言调节任意示例场景或任意本地图片（`imagePath`）的全部 7 项 ISP 参数（曝光 EV / Gamma / 亮度 / 对比度 / 饱和度 / 白平衡冷暖 / 锐度 USM）及 `preset`（如 `recommended` / `dehaze` / `cool_wb` / `lowlight_rescue`），即时生成带 5 项量化指标与自动诊断告警的前后对照图并支持 `outputPath` 导出；调用后还会通过 SSE 自动同步到已打开的工作台「示例图练习」滑块与卷帘视图。工作台内同样支持「导入本地图」「下载调优图」、卷帘对比、2.5× 同步放大镜与实时双层 RGB/亮度直方图；「讲师八项演示」展示曝光、增益、对比度、锐度、白平衡、亮度、饱和度、色调共 8 组带真实回读哈希的 X5 实拍对照。

### 学员单项 ISP 实操

先保存期初 ISP，再读取本组的可写参数。曝光、增益、对比度、锐度、白平衡按当前实验协议和模式显示；一次只提交一个数值。白平衡的各通道是独立选项。X5 的原生锐度需要相机服务支持单字段候选，且快照带手动可写范围。

记录同一区域的调前和调后新帧、独立回读及保留或恢复理由。保留后先恢复期初 ISP 才能开始另一项。新增流程的真实板端验收按实验单独记录。
