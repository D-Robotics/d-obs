# ISPStudio 离线标定接入

先用 `vision_calibration_engines`（experimentId）检查实际服务依赖，再创建任务：
`vision_calibration_task_create` 传 `engine: "ispstudio"`、operation、已有 inputs 和 options。
不传 engine 继续使用 NumPy。服务器保存引擎与适配器源码的合成哈希；依赖变化必须重新建任务，
不能把失败偷偷回退为 NumPy，也不能用本地目录、命令或 Arm 固件 JSON 作为任务参数。

按 BLC → LSC → CCM → AWB（以及可选的 NP / Gamma / CA 离线计算）推进，每阶段先检查素材与数值，再走 apply-plan、实际适配器
`vision_calibration_apply`、新帧和完整恢复。计算成功、SDK 映射成功、画质通过分别记录。
缺少当前模式的 SDK binding、真实采集条件或物理标定材料时保留未验证状态。

先显式 `vision_camera_probe`，再读 `vision_camera_readiness.calibrationMapping` 中的 BLC/LSC/CCM/AWB
逐项状态。`declared` 仅表示保存的探测回执声明了该绑定，仍需 SDK 实际应用及画质验收；
`saved_sdk_binding_missing` 表示该次探测没有绑定此项。没有该字段的旧回执、失败或模式不匹配的
最近探测保持 unknown，不用较早成功记录替代。探测是显式操作，规划和 readiness 不连接设备。
`vision_calibration_apply_plan.runtimeMapping` 返回同一证据来源、probeRunId 和时间；
接口总体声明 `calibration_apply` 不能替代具体标定绑定。配置更新后重新探测，再核对应用前提。

| operation | 源码入口与平台适配 | 材料与限制 |
|---|---|---|
| blc | full-frame Bayer mean，跨帧取中位数，输出 R/Gr/Gb/B 码值 | 至少三帧实际遮光暗场，匹配曝光/增益/温度；不是照片中随意找黑块 |
| lsc | 每个 Bayer 平面调用 calc_mesh_gainmap，跨帧中位数 | 至少三帧均匀平场、四通道黑电平、独立照度计网格；网格至少6×6。输出是边界外推节点而非单元中心 |
| ccm | calibrate_ccm，明确参考色值、固定单位 WB/曝光、只拟合训练块 | 至少18个有彩度训练块，另至少3个留出块；记录 D65 白点及光源。先前 BLC/LSC/WB 必须固定且记录。拒绝未收敛和过大留出误差 |
| awb | 实际灰卡 ROI 的 grey_patch_stats，反比得到增益 | 至少两个记录光源、每组至少三帧、明确 CCT/ROI/黑电平。仅静态白平衡增益，不是完整 Arm AWB 光源分类/网格 |

LSC 是四平面适配变体，CCM 锁定预处理并使用平台参考与留出集；不可称为原版完整工作流等价。
保留源函数、源码哈希、screeningMethod、SDK 单位/范围/量化与实际输入输出哈希。
离线预览不能代替板端真实 ISP 输出，色差统计不能代替合格测试卡的实测验收。

## Gamma / NP / CA 离线计算（2026-12-24 新增，暂无上板绑定）

这三项已接入同一离线任务管线（`operation: "gamma" | "noise" | "ca"`，默认 NumPy 引擎），
但**只有 CPU 计算与 apply-plan 约束，没有 `calibration_apply` 的 SDK 映射分支**。
`apply-plan.runtimeMapping.reason` 为 `offline_compute_only_sdk_apply_not_adapted`，
页面和回执必须显示“可离线计算、未上板”，不能标成已完成上板验证。

| operation | 计算 | 材料与关键 options |
|---|---|---|
| gamma | 参考 OETF（sRGB / Rec.709 / linear / custom）→ PCHIP 单调 tone 曲线 → 量化 LUT；`engine: "ispstudio"` 走上游 4096 点 + MATLAB 半程取整路径 | **inputs 必须为空数组**；`reference`、`tonePoints`（[[x,y]…]，非降）、`bitDepth` 8–16、`lutNodes` 65/129/257、`customCurve`。Gamma 是风格/编码选择，不是唯一物理答案 |
| noise（NP） | 暗场得 offset 与噪声底；两档平场按帧间方差逐像素估计 `variance = floor² + gain·signal`，输出四通道 `noiseFloorDn` / `conversionGainDn` / `offsetDn` 与 16–1024 点 sigma LUT | 暗场 ≥3 帧且遮光；平场恰为两档曝光/增益（每档 ≥2 帧、同光源、无饱和）。只适用于线性 sensor RAW；UVC 处理流不适用。`lutSize`、`maxFitSignalFraction` |
| ca | 点阵图 RAW 1–8 帧：Gr 平面连通域检测，R/Gr/Gb/B 各自平面加权亚像素质心，换算全分辨率后拟合 R/B 相对绿色的 2 或 3 阶多项式偏移场 | `target: "neutral_dot_chart"`；`dotPolarity`、`minDots`/`maxDots`、`polynomialOrder`、`maxShiftPx`、`maxResidualPx`、`minDotAreaPlanePx`。输出多项式系数、残差 RMS 与逐点样本，不是寄存器 LUT |

- 一键链 `vision_calibration_auto` 顺序为 BLC → LSC → NP → CCM → AWB → Gamma → CA：
  NP 仅在 `engines.noise` 或 `options.noise` 显式给出时运行（需 `materials.dark` + `materials.flat` 两档）；
  Gamma 仅在 `engines.gamma` 或 `options.gamma` 给出时运行；CA 在提供 `materials.dotChart` 时运行。
  未给出时步骤数不变，兼容旧回执。
- ISPStudio 适配器仅额外覆盖 Gamma（`operations` 含 `gamma`）；NP 与 CA 请用 NumPy 引擎，
  传 `engine: "ispstudio"` 会直接报 `vision_calibration_ispstudio_operation_unsupported`。
- 若要在 X5 上板：Gamma 需声明节点数、位深、LUT 打包与 GC 模式字段并独立回读；
  NP 需声明通道顺序、LUT 大小、定点缩放与增益归一化；CA 需把多项式偏移场打散为
  mesh/寄存器表并声明几何与定点格式——这些 SDK binding 与板端分支尚未实现，先保留未上板状态。

## 服务安装

服务管理员单独安装 ISPStudio Python 包及其 NumPy/Pillow/SciPy 等实际依赖，配置可信环境变量
`RDK_VISION_ISPSTUDIO_ROOT`（含 ispstudio/ 的绝对路径）和 `RDK_VISION_CALIBRATION_PYTHON`
（匹配环境的 Python 可执行文件）。本地 workbench 私有配置也支持
`calibration: {ispstudioRoot, pythonExecutable}`。部署路径不进入工具参数或共享回执。
建议固定一份经过验证的源码快照；插件只分发平台适配器，不自动复制第三方原始源码、模型或运行库。

## 用李乔龙的工具计算本组 LSC

通过 `vision_calibration_engines` 检查 `ispcal-lsc` 是否可用。该引擎只支持镜头阴影校正，使用
`isp-calibration-tool` 固定提交 `889d1a02e8a4eaca16b4df44cc54b24ab7a100f0` 的网格计算函数。
服务侧配置 `RDK_VISION_ISPCAL_REPOSITORY` 指向包含该提交的本机 Git 仓库，本地工作台也可用
`calibration.ispcalRepository` 配置。工具参数只接收本组样本和采集条件。

用至少三张同照明、同模式及同曝光增益的均匀平场 RAW，提供独立照度计读数、四通道黑电平和
至少 6×6 的网格。创建任务选 `operation: "lsc"` 和 `engine: "ispcal-lsc"`，再运行计算。
结果包含固定提交和源码摘要，应按该摘要匹配 X5 的 LSC 几何和 SDK 处理条件，再应用并独立回读。
用同机位与固定曝光验证四角对中心的亮度比，恢复后的新帧也纳入比较。

无界面检查 `python tools/vision-x5-calibration.py --engines`。可用仅代表依赖导入成功，
不能据此声称当前采集、上板或画质已验收。相关执行器固定最长120秒，客户端错误只返回静态代码。

### 上游变更与核对（2026-12-24）

- 固定提交 `889d1a02` 位于上游分支 `numeric-calibration-closeout`（该分支头即此提交），不在 `main`
  历史中；上游 `main` 已推进到 `fcd833f1`（2026-12-21），与固定提交 `ahead_by 27 / behind_by 53` 分叉。
  `RDK_VISION_ISPCAL_REPOSITORY` 指向的仓库需包含该提交（完整克隆，或单独 fetch 该分支/提交）；
  仅 `--depth 1` 的 main 浅克隆会得到 `calibration_ispcal_lsc_unavailable`。
- 逐函数比较固定提交与 `main` 的 `ispcal/modules/shading.py`：`_block_means`、`_edge_extrapolate`、
  `quantize_mesh` 完全一致，现有 `ispcal-lsc` 引擎的计算结果不因上游 main 变化而变。不要仅为追新改 pin：
  改 pin 会改变 `sourceSha256`，既有任务结果需重新建任务并复核。
- 上游 main 新增、本平台尚未接入的能力：
  - 完整 Arm-IQ 3.52 静态表模块：BLC、LSC 网格/径向、Gamma/Gamma-FE、CCM（24/140 色、LUT3D）、AWB、CA、
    Noise、Scaler、Iridix、3A TA，以及 `ispcal.capability` 门面与 `workbench` Web 工作台。
  - RAW→X5 调校文件：`workbench/ispcal/x5.py` 可从 SC132GS Linear 1088×1280 BGGR RAW10（1/2/4/8/16 倍
    黑场 + A/TL84/D65 平场）生成 `sc132gs_tuning.json`，更新线性 ABLS 黑电平与 33×33 四平面 LSC
    （U4.10 量化），并保留模板其余策略。配套 `workbench/tools/x5/replay.c` 与 `verify_replay.py` 可在 X5 上
    用 dummy camera + ISP DDR 输入回灌 RAW，核对 `hbn_isp_get_lsc_calib_data` 读回，不启动真实 MIPI 相机。
  - 本板核对：`/usr/hobot/lib/sensor/sc132gs_tuning.json` 的 SHA-256 为
    `bb6a64d4a10bf4f140b07f9f283ddf49fbd2a481b51804a00c59b1cc5a61c7da`，与上游 `x5.py` 固定的
    `TEMPLATE_SHA256` 一致；OS 3.5.0，`libcam/libvpf/libhbmem` 与 `/usr/include` 下 `hbn_isp_api.h`、
    `hb_camera_interface.h`、`isp_cfg.h` 存在（上游编译命令的 `-I/usr/hobot/include` 在本板需改为
    `-I/usr/include`）。该路径不需要板端 `calibration_apply`，但需要 SC132GS 实拍 RAW 才具物理标定资格；
    当前只有 USB UVC 摄像头、无 MIPI 模组，只能做功能链验证，不能替代镜头阴影/画质验收。

### X5 回灌读回探针实测（2026-12-24）

在 RDK X5（OS 3.5.0）上用现有模板 `/usr/hobot/lib/sensor/sc132gs_tuning.json`
（SHA-256 `bb6a64d4…`，原件只读、未改动）跑通上游 `workbench/tools/x5/replay.c` + `verify_replay.py`：

- 编译：`gcc -std=gnu11 -O2 -Wall -Werror -I/usr/include -L/usr/hobot/lib replay.c -lcam -lvpf -lhbmem -lpthread -ldl`
  （`-Werror` 零告警）。
- 输入：合成均匀场 RAW10 容器（1088×1280，LE16，有效值 320，2,785,280 字节），回灌 24 帧；
  dummy camera + ISP DDR 输入，不启动真实 MIPI 相机。
- 结果：`replay_rc=0`；`LSC_CALIB rc=0 valid_num=7`，7 组 8712 字节 LSC（30,492 个系数）与模板逐字节一致；
  `LSC_ATTR mode=0`，`ALSC_3` 线性表 10 档 gains/strength、`interMode=2`、`damping=0.5` 按 float32 精确匹配；
  NV12 `y_mean=156.90`、`y_block_cv=0.0856`、无 0/255 饱和；五项 `CLEAN rc=0`。
- 本机离线复核：`verify_replay.py --require-lsc-auto --frame-sha256 84b148d5…` 通过（`frame_hash_checked=true`）。
- 边界：合成 RAW 只验证“给定模板的 LSC 能被 SDK 正确读回、缓存同步/回灌链正确”，
  `frame_binding_proven=false`，不是物理标定，也不能替代实拍画质验收。运行期间 UVC 服务保持
  `active`（`NRestarts=0`），回灌后通过 runner `controls_get` 确认 UVC 链路正常、控件基线未变。
- 产物归档：`.workbuddy/reports/ispcal-replay-20261224/`（`out/`、`verify.json`、`verify-local.json`、
  `input.sha256`、`output.sha256`、`sc132gs_tuning.json`）。

### 外部参考：ISP Lab Web（Arm v3.52 · Linear Bayer，2026-12-24 核对）

`https://hackathon.d-robotics.cc/isp-lab/` 是浏览器端的「ISP 客观标定 · ISP Lab」
（页面标注 `Arm v3.52 · Linear Bayer`），把 Arm-IQ 3.52 线性静态表标定做成了零安装工作台：

- 输入：扣黑前的 Linear Bayer RAW（`BLC_1x.raw`、`NP_BRIGHT1/NP_DARK`、`LSC_A/TL84/D65.raw`、
  `CCM_A.raw`、`AWB_H.raw`、`CA.raw` 等；文件名可带分辨率/Bayer/位宽/封装/字节序/对齐）；
  每批 ≤64 帧、≤768 MiB，单帧 ≤256 MiB。提交后先做 preflight，让用户核对推断的格式与采集条件。
- 计算：覆盖 BLC / NP / Gamma / CA / LSC / CCM / AWB；复算原片并与 Arm 原函数在相同参数下逐码
  比对（exact / within-tolerance / review），缺失模块标 `missing` / `partial`。
- 交互：参数预览与修改表（Gamma、BLC 导出位数、LSC 亮度/色度强度、CCM 饱和度/选区、AWB 选区/
  色温/权重等可改后重算）；可额外传参考工程（`.mat` / `.txt` / `static_calibrations*.json`，
  ≤8 个、≤16 MiB）套用其设置；支持对话询问与生成采集清单 PDF。
- 输出：`static_calibrations(Linear ISP).json` + `report.pdf`；结果仅当前浏览器可见、保留 24 小时，
  处理完即清理服务器原片。接口为浏览器会话式（`X-ISP` 头 + 同源校验 + `api/jobs/...`），无公开
  机器对机 API，不适合直接嵌入本平台 runner。
- 关系与边界：它和上游 main 新增的完整 Arm-IQ 3.52 静态表模块同源，但输出的是
  `static_calibrations(Linear ISP).json`，不是 X5 tuning JSON，上板仍需 `x5.py` 转换或匹配 SDK 的
  `calibration_apply`。它不做连线、采帧、自动调参、盲评与恢复；当前 UVC 没有 Bayer RAW，用不了它。
  接入 MIPI 后可按 [MIPI RAW 采集清单](mipi-raw-capture-checklist.md) 备料，把它作为外部参考或
  交叉验证，不能替代实拍复验。

## SDK 数值与恢复

新计算结果的 `inputProfile` 纳入原始 `outputSha256`：RAW 保留实际输入字节绑定的布局、码值域和
记录的采集条件；CCM 保留线性测量空间、预处理与参考编码。平台独立对照原任务／测量资产，
不能靠重算一个自洽哈希替换这些信息。旧归档缺字段时仍可读取和导出，显示 `legacy-unavailable`，
不自动补造位深或模式。SDK 请求携带原结果对象，不修改其哈希覆盖内容。

可信私有 binding 可设置 `inputProfile`，RAW 使用 `{kind:"raw-sample",metadata:{width,height,bitDepth,
bayer,packing,stride,blackLevel,whiteLevel},capture:{source,preprocessing,sensorMode,...}}`；CCM 使用
`{kind:"measurement",measurement:{measurementSpace,preprocessing,referenceEncoding,referenceWhitePoint,
imageWidth,imageHeight,...}}`。每份输入都必须匹配，缺字段或不同模式在 SDK 写入前拒绝。
另设 `sdkProfile` 时必须同时设置输入 profile；schema 为 `rdk.x5-calibration-sdk-profile.v1`，
包含 `sdkVersion/sensorConfig/cameraMode/csiPort` 和 `nativeSha256/libvpfSha256/librarySha256`。
它核对实际二进制及私有归档效果库来源，不充当 BLC 全字段 getter 或物理画质证明。
不要把诊断用 `synthetic-fixture` profile 当真实标定绑定；实际资格还需采集条件、增益策略、
分数码值量化、几何与留出图像分别验证。

板端在调用 setter／效果库加载前拒绝映射时，错误回执带 `phase:calibration_mapping` 与
`writeOutcome:not_attempted`，平台保留相同阶段与未写入证据。只有明确的该阶段回执才使用此分类；
实际写入后的读回失败、断连或缺回执仍为 unconfirmed。不要为一次未写入请求清除以前的恢复限制，
也不要为真正未确认的写入自动重放。

SDK 功能探测与标定任务分别留证。`diagnostics/qualify_calibration.py` 必须由正常 daemon
账号独占运行、保留完整原始值并恢复；LSC/CCM/AWB 的小幅试写通过不构成标定结果。
当前已检查的 X5 SDK 白平衡增益按正 float32 的 Q10 格点向下取整。匹配版本及实际
libvpf 哈希后，可在可信 AWB binding 中设置 `gainQuantization`，字段为
`kind: x5-hbn-awb-q10-floor-v1`、`sdkVersion`、`libvpfSha256`、`evidenceRef`。
映射在下发前对齐，回执保留请求与编码值；SDK 严格独立回读比较继续生效。
不匹配 SDK 的配置应失败，不能用浮点容差掩盖已发生的量化写入。

LSC 从 AUTO 切到 MANUAL 时，归一化快照中的 inactive `x_size/y_size` 为零，不能把这些零
写入手动模块。适配器只对匹配的 4×33×33、32/16 段描述符，从同一私有 SDK 快照原样带入
网格尺寸；调用者不能修改这些只读值。物理网格位置与平场标定仍需单独取得资格。
标定结果必须先带有合法的 `outputSha256`，再进入任何 SDK 写入。

匹配 SDK 的可选 `MODULE_CONTROL_GETTER=initialized-v0` 原生构建用于修复未初始化版本
选择器的 vendor getter；其双哨兵检查和范围限制不能替代真实恢复验证。遇到旧日志包含
无效 module mask，保留旧日志并明确恢复试验前归档配置，不能自动把当前值认作原始值。
详细构建和独占诊断说明见包内 `tools/vision-x5-native/README.md`。
对有效消息头却完全保留哨兵的空读回，最多重新读取三组；每组仍要求两次完整且相同的独立
读回。其他协议异常立即失败，写入不重试。不要把“SDK 返回成功”直接当作字段已有有效值。

LSC 大网格的 MCP result/apply-plan 会明确标为 `bounded_calibration_mcp_receipt`：保留完整输出、
输入 profile、系数表的哈希及绑定／未验收状态，网格只返回形状、数值范围和元素数。
`coefficientsIncluded=false` 时不能把摘要作为系数或重算结果哈希。需要全表时使用返回的
`completeRecordUrl` 经原有身份鉴权读取；应用仍直接传本实验 `taskId`，由平台读取并校验完整结果。
REST、实验导出与实际 SDK 输入都保持全量。小结果仍返回完整值，旧归档缺 profile 仍保持未知。

需要绑定源 LSC 时，可选的 `lscGeometryProfile` 同时校验 SDK 私有快照的 32/16 段尺寸、
输入尺寸、声明的半区布局、目标节点位置、源网格定义及源算法身份。它还校验明确声明的
`inputBlackLevels` 和 `moduleControl={mask,value}`；这些是计算域条件，不能用错误黑电平
或另一条前处理流程的结果替代。绑定匹配仍标记硬件网格插值未验收，不自动获得物理镜头资格。
RAW 输入绑定可选择同时匹配遮光状态、光源 ID、色温和 Bayer 对齐 ROI，类型与边界均须合法。
大 SDK 应用回执的 MCP 摘要保留这些校验结论、输出身份和未验收状态，完整 SDK 回执仍按哈希追溯。

LSC 可选的 `pipelinePreparation` 为匹配 SDK 声明 `dpcc-auto-factory-then-bypass-ge-dpcc`：
先从归档的 ADPCC 工厂表构造完整 AUTO 请求、严格写入与回读，再用真实新快照关闭 GE/DPCC 并应用
源网格；全程保留最初原始版本和恢复日志。已处于 AUTO 时不重复写工厂表。
处理声明通过 `calibrationPreparations.lsc` 进入 probe、readiness、apply-plan 和 MCP；
`qualification=declared-not-qualified` 只表示配置声明。平台自动携带最近同设备/SDK 探测的
`pipelinePreparationSha256`；缺失、过期或已移除的声明在写入前拒绝，重新探测后再核对应用前提。
兼容组件的编译、私有字段和身份要求见分发的 native README。不要把诊断绑定复制到普通配置。
合成 RAW 的真实 SDK 对照只能证明功能链，不能证明现场镜头、黑电平、颜色或光学画质合格。

`vision_device_history_capacity` 表示本实验操作账本已满，SDK 尚未执行；先恢复原始版本并停止相机，
再新建实验继续，不删除验收记录、不提高上限、不自动重放先前写入。普通账本上限 128 条，恢复留证保留至 144 条。
即使恢复留证额度用尽或平台存储不可写，显式 `vision_isp_restore` / `vision_camera_preview_stop`
仍可在账号归属、设备独占和实际 SDK 校验通过后执行；不能因此跳过这些检查。
若返回 `vision_recovery_recording_failed`，分别读取 `recovery.status` 与 `recording`：
`readback_verified` 仅表示所选参数的实际哈希回读匹配，`stopped` 表示设备返回 `running:false`；
二者均不证明画质合格。`recording.status:unconfirmed` 表示本次回执保存未确认，不是 SDK 未执行；写入后的同步也可能失败，先核对已有记录。
不要自动重试设备操作，不要将响应哈希或旧实验链接当成本次已保存记录；先恢复存储空间或新建实验，
再探测并重新留证。校验失败仍按实际 SDK 错误处理，不能套用“恢复已完成”。

开始 AI 前读取 `vision_camera_readiness`：`aiDebug.maxRoundsAvailable` 按保存记录与服务配置配额给出可选上限，
`aiDebug.archiveCapacity.rounds` 说明各轮数需要的图像、操作记录及拒绝原因。页面、路线与执行器使用同一检查。
`vision_ai_debug_history_capacity` 表示剩余账本不足以完成所选轮数；`vision_ai_debug_archive_capacity`
表示图像数量、元数据或配置存储额度不足。先减少轮数或恢复可用额度；必要时核对恢复、停止后新建续调实验。
续调只带入设备与目标，不复制旧样本、候选或验收状态；重新探测、保存基线并留证。
这些是读取时的配额评估，不是磁盘预分配、当前在线或画质证明，开始执行前还会重新核对。

CCM/AWB 私有绑定可通过 `processingProfile` 固定实际 SDK 的 WB、LSC、模块开关、CCM 偏移等计算域。
它要求同时匹配输入域和 SDK 身份；大网格可声明 SDK 元素数及精确数组哈希，避免复制系数。
实际处理状态不符时写前拒绝，不自动切换模式或接受当前值。回执中的
`processingProfileVerification=matched_declared_sdk_processing_state` 仅证明本次 SDK 状态匹配声明，
不证明测量条件或物理色卡真实合格。错误后核对采集条件和应用前提，不能自动重试写入。

匹配的 X5 CCM `configMode` 与 AE/AWB 枚举不同：0 才选择 MANUAL，1 选择 AUTO。
AUTO 下手动矩阵能被缓存及回读，却可能不参与图像处理。经过真实库身份绑定的
`modeProfile.kind=x5-hbn-ccm-manual-zero-v1` 要求 `modeField=configMode, modeValue=0`，
并校验实际 device/engine/CCM 算法库；不把这个数值泛化到其他 SDK。SDK 同 RAW 响应、矩阵方向和恢复
须另有实测，模式声明或系数读回不能替代。未配置真实标定绑定的普通相机仍保持缺项。

此匹配 SDK 手动 AWB 增益范围为1到3.996。源灰卡计算的相对增益可能小于1，不能原样下发，也不能
逐通道截断。可显式配置 `gainNormalization.kind=x5-hbn-awb-minimum-unity-v1`，先用共同倍率
`max(1,1/min(R,G,B))` 保留颜色比例，再按已绑定的 Q10 floor 编码。仍超范围则写前拒绝。
回执保留源增益、编码值、`commonExposureScale` 和亮度未验收状态；共同倍率可能提高亮度，须验曝光/截断。
平台 registry 也必须显式注册已实现的 `calibration_apply`，然后按最近 probe 的逐项绑定判断可用；
注册接口不能替代具体绑定，普通配置绑定为空时仍不可标定应用。

源 CCM 为1/256网格并保留行和，此匹配 SDK 实际使用 signed12 / fractional7。
可显式声明 `coefficientQuantization`，包含实际 libcommon 哈希与证据；同时需要输入、SDK、处理状态和
MANUAL0身份。`x5-hbn-ccm-s0507-nearest-away-v1` 复现 SDK 独立舍入；
`x5-hbn-ccm-s0507-row-sum-v1` 在可表示行和约束下，以最小系数误差调整整数码值，不使用色块数据选系数。
回执保留源矩阵、编码矩阵、每项码值修正及行和；不要把原浮点 getter 或编码误差当画质认证。
全零编码矩阵在此算法中会被跳过，必须写前拒绝；编码后超出算法范围的端点也拒绝，不截断凑成功。

板端长期运行用独立系统服务管理 daemon，避免依附某次 SSH 会话。插件包提供
`tools/vision-camera-systemd.py`：传入普通用户、已安装脚本和私有配置的绝对路径，只输出待审查 unit，
不安装、不提权、不重启。先用目标板 `systemd-analyze verify` 验证，再在无 AI、无写入、恢复已确认、
相机空闲且仅有一个已核对的 owner 时交接。配置仍保持0600，SDK 与标定绑定不变。
`rdk-camera-workshop.service` 的异常退出自动重启不等于 ISP 已恢复；重连后仍须核对恢复日志、实际回读和新帧。
达到启动限流时先查故障和恢复状态，不循环 reset/start。维护诊断需先 `systemctl stop rdk-camera-workshop`，
结束后显式 start；停止服务不会自动重启，不能另起第二个 daemon。

普通 NV12 预览在慢客户端或 PNG 编码期间可能积压旧帧。只在点亮时丢帧不能覆盖后续成图。
匹配实机可由管理员配置 `previewQueueDrainProfile`，kind 为
`imx415-host2-nv12-six-buffer-discard-v1`，固定 SDK／模式／host2、native／libvpf／driver 哈希、
`discardFrames:5` 和独立证据引用；不允许由模型填写或绕过二进制身份检查。
普通预览和归档图的 `evidence.queueDrain` 记录实际启用的有界排空策略及哈希，缺项不补造资格。
SDK 时间戳递增只说明不是重复返回同一时间戳，不等于没有队列积压；时钟原点未核对时，不能直接
用 `tv_timeval` 减主机 monotonic 宣称显示延迟。恢复、新图与实际画质仍各自验收。

普通成图的完整 ISP 配置在取帧前后分别回读，帧哈希绑定该次已验证的配置；编码期间后来变化的
设备状态不能覆盖旧帧的参数标签。正常预览和归档均保留完整尺寸与无损 RGB；预览可用较快的
PNG压缩，归档保留原压缩方式，超限只对同一帧重新编码并继续执行大小限制。
`evidence.encoding` 是编码回执，不代表画质优化。平台预览的 `receivedAt`／`receivedAtSource`
表示实际校验后接收时刻；`capturedAt` 仍保留设备原值，设备时钟未同步时不能把它当绝对采集时间。
