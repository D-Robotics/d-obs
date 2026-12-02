# X5 / IMX415 资料核对

## 截至2026-10-16的最新实机结论与阅读入口

先读[最新实机结果与R3](#2026-10-16-新原sdk基线固定aeawb的cproc负结果及r3)和[源码审计及下一步](#2026-10-16-只读sensor源码审计收口与下一步)；下方早期`documentation_preflight_only`等表述保留当时的历史范围。
原SDK裸start实机采图及已归档boot的稀疏AE/AWB current-value往返已通过；资格只绑定该boot/SDK/profile/私有路径与采样时点。最新c983复测已通过严格连续窗口及AE/AWB保留当前数值的模式往返，共4次中性setter，CORE4/原管线完整恢复通过；资格仅绑定该boot/runtime/native/Sensor/RX tuple，不代表数值调优或画质通过。详见[本次模式边界](#2026-10-16-c983模式复测通过的严格边界)。 随后已完成[同时固定AE/AWB及恢复](#2026-10-16-c983联合固定曝光与白平衡实机通过)，仍未取得画质收益。

以下阶段记录保留当时状态；旧段中的尚未执行/0setter等不代表当前。当前结论以上方入口和末段收口为准。
EE down64、both96和固定AE/AWB的CPROC三组候选均确认恢复原配置，但没有被接受为通用画质收益，尚无最佳ISP配置。
EE MANUAL中性请求在SDK setter阶段失败，仍未取得资格；Bayer RAW、完整active效果库字节身份、物理INCK和时序正确性也未认证。
这是私有Codex监督的工程链路，不能当作已配置的平台后台Agent Run。R3虽已安装为私有运行时，不能继承旧boot/路径资格；
使用新路径须重新完成原SDK采图参考与实际模式往返。


此参考固化 2026-10-13 已完成的资料定位与兼容性核查方法。
当时用户表示模组尚未接好，核查范围为 `documentation_preflight_only`；
点亮、真实 Bayer RAW、ISP 写入/回读/恢复均没有实机通过证据。

## 可复用的核查方法

1. 从[亚博 IMX415 资料页](https://www.yahboom.com/study_module/IMX415)进入厂商资料包。
   定位 `rdk-x5-imx415.pdf`、`IMX415_主板兼容性说明（必看）.xlsx` 和 `camera.py`，
   对下载文件记录 SHA-256、核查日期与原文位置；不要把网盘提取码或板卡凭据写入知识库。
2. 用 [RDK X5 硬件说明](https://developer.d-robotics.cc/rdk_x_doc/Quick_start/hardware_introduction/rdk_x5)
   交叉核对板卡接口和排线图，用 [TROS 传感器示例](https://developer.d-robotics.cc/tros_doc/quick_demo/demo_sensor)
   核对支持平台与预览组件。区分 RDK X5 和 X5 EVB 的接口说明。
3. 查实际板端 OS、kernel、TROS 包和 SDK 版本后再选择匹配的 ISP 工具包与文档。
   分开记录厂商版本要求、官方文档列举模式和实机 probe 结果；缺少实机证据时保留待验证状态。
4. 读取厂商示例脚本确认作用和副作用。此次 `camera.py` 是 ROS 预览启动脚本，
   包含 180° 旋转和宽范围 `pkill` 清理；它不是 sensor 寄存器驱动或 ISP 调参封装，不能直接当 adapter。

## 已核对的资料事实

| 项目 | 来源结论与使用边界 |
| --- | --- |
| 模组 | 亚博 Sony IMX415，MIPI CSI-2，22pin、0.5 mm 接口，默认 I²C 地址 `0x1a`，手动对焦；这些是模组资料值，连接前仍需核对实物。 |
| X5 接口 | 官方说明为两个 22pin、每口 4 lane 的 MIPI 接口，要求同向排线，接触面背对黑色卡扣。此次未从所读官方正文独立确认板端连接器间距；不要仅凭 pin 数相同认定排线兼容。 |
| 厂商前提 | 亚博指南要求官方 RDK 镜像 ≥3.5.0，TROS Humble，`tros-humble-mipi-cam` 与 `tros-humble-hobot-stereonet` 均 ≥2.4.1。这是该厂商指南的要求，不代表已检查当前板端安装。 |
| 旧镜像分支 | 兼容性资料存在可适配和不支持命令升级的旧镜像分支；本次截图没有展示两个 <3.5.0 分支各自的镜像类别。PDF 的命令升级步骤仅面向旧 ROS 镜像。先核对镜像来源及完整版本表，不能只凭版本号分类或泛化升级步骤。 |
| 预览路径 | 官方示例覆盖 RDK X5 / X5 Module，链路包含 `mipi_cam`、`hobot_codec`、`websocket`。执行时发现实际采集索引和配置，不固定索引。 |
| 图像判断前提 | 厂商说明 IR-CUT OFF 为常规可见光色彩，ON 允许红外且可能偏红。记录开关状态并完成手动对焦，再评价色彩和锐度。 |

厂商事实以资料包中 PDF/兼容性表的对应条目为依据，重新下载时核对内容是否变化。
不要把指南的最低版本要求升级成未经验证的自动安装或改写设备流程。

## ISP 文档定位与成熟度

此次已读取的官方章节入口为：

- [Sensor bringup](https://developer.d-robotics.cc/x5_sdk_doc_v2.0.0/multimedia_development/isp_tuning_guide/Camera_sensor_bringup.html)：定位硬件准备、Sensor 驱动与应用配置检查。
- [VIN 示例](https://developer.d-robotics.cc/x5_sdk_doc_v2.0.0/samples/sample_vin.html)：列出 IMX415 3840×2160 RAW10、30 fps 的 2 lane / 4 lane 模式；未确认亚博模组实际开放哪些模式。
- [Hobot Player](https://developer.d-robotics.cc/x5_sdk_doc_v2.0.0/multimedia_development/isp_tuning_guide/Hobot_Player_User_Guide.html)：定位 RAW 查看与工具使用说明。
- [ISP tuning](https://developer.d-robotics.cc/x5_sdk_doc_v2.0.0/multimedia_development/isp_tuning_guide/isp_tuning/isp_tuning.html)：定位 tuning_tool / Tuning Server、VTunerClient、Calibration Tool 和标定流程。

上述 URL 的 SDK 文档版本仅标识此次阅读的来源，不能推导 RDKOS 3.5.0 等于该 SDK 版本。
工具包须匹配实际板端 SDK。所读工具支持表未列 macOS；按匹配包选择支持的 Windows x64 或 Ubuntu x64 GUI，
其中 Calibration Tool 与文档中的 hbplayer 工作流要求 Windows。

官方流程提供后续验证顺序：确认 RAW 正确性、保存原始 tuning、BLC/LSC/CCM/AWB 标定、动态模块和多场景检查、导出及恢复。
这是资料中的流程定位，尚未形成已跑通的 X5 操作手册。真实 RAW 还需确认 Bayer、packing、stride、位深、lane 和模式元数据；
ROS `image_raw`、JPEG、YUYV 或普通 PNG 不能替代 Bayer RAW 证据。

## 在 d-obs 中使用知识与原子能力

核对当前平台提供的只读知识接口 `GET /api/ops/observability/vision-workshop/knowledge`（`q`、`board`、`sensorModel`）
和 `GET /api/ops/observability/vision-workshop/knowledge/:knowledgeId`，或 MCP `vision_camera_knowledge_search` / `vision_camera_knowledge_get`。
这些入口沿用平台权限检查；读取知识不赋予设备写权限，也不证明设备操作已经可用。

从实际 registry、probe 与执行回执确认每个原子能力。可以复用平台设备契约、runner、RAW 布局校验/归档、版本账本和评价导出；
X5/IMX415 原生 adapter 软件 v2 已实现 HBN Camera/VIN/ISP、RAW/NV12、34 个 SDK 接口、AE/AWB/CPROC、模块快照与恢复。
官方头文件编译与软件协议测试通过；目标板 SDK 链接、模式元数据、RAW/ISP 生效与恢复仍待实机验证。
效果库加载/导出、真实 SDK RAW 回灌以及 BLC/LSC/CCM/AWB CPU 标定任务与私有 SDK 映射已落代码；原生执行仍须实际 SDK 模式资格与字段绑定。详见 [软件原子能力](x5-native-atomics.md)。
只有验证 SDK 支持真实 RAW 回放后才启用 `process_raw`；不要用平台有接口这一事实替代适配状态。
资料结论、平台实现状态、实机操作通过和图像质量通过分别报告，当前 S100/UVC 的历史证据不能覆盖 X5/IMX415。

## 自然语言插件入口

复用 d-obs 的 `camera-workshop` 模板与 [Studio 插件包](../../../../plugins/rdk-camera-workshop/README.md)。
用 `node --import tsx tools/package-camera-workshop.mts` 生成声明式 JSON 和可打包 Studio 目录。
声明式工作流只读，后续授权动作走核心视觉工具；独立 stdio 连接器只开放审定 typed 工具。
Studio 主项目已有本机 loopback companion 和技能/对话接线；此路径不支持云账号或远程地址，
不能把另一工作区的扫描结果或软件 fixture 升级为当前线上/实机成功。
安装插件不生成 native X5 adapter；未接线或未配置时按知识和实际能力报告缺口。

## X5 / IMX415 单帧查看：2026-10-14 实机跑通

此路径使用板上官方 `hobot_vio.libsrcampy`，已成功连续读取 80 帧并保存可辨识现场 JPEG。
它证明官方 Camera→VIN→ISP→VSE 的短时采集可用，不代表 d-obs native adapter、
Bayer RAW 导出、ISP 控制写入/恢复或画质标定已通过。此次原生 sensor 为 3840×2160、30 fps，
输出为 1280×720；没有测量实际稳定帧率，也未独立验收 4 lane。

### 找回设备并核对实际接口

- 先读取保存连接，再确认本次目标；多台板卡在线时请用户选择，不以“上方”猜 CSI 编号。
- 优先使用当前可用的板端执行工具；本次工具未提供任意板端命令，使用已验证的 SSH 连接，
  保留主机密钥校验。不要为找一台板卡扫描整个公司网络，也不输出凭据。
- 读取 `/etc/board_config.json` 的当前 board 条目。此次 `camera[0]` 对应 I²C6/host0，
  `camera[1]` 对应 I²C4/host2；Camera API 的 `video_index` 是 camera 数组索引，不能把 host2 填成索引2。
- 官方 RDK X5 的靠近网口接口对应 host0，远离网口接口对应 host2。
- 查相机节点 fd 占用；先复用已有采集服务，不停无关 ROS/机器人进程。

### 先缩小识别问题，再按原生模式采集

本次 IMX415 在 I²C4 的 `0x1a` 应答，寄存器 `0x4001` 读到期望值 `0x03`。
已确认型号后，可只读这个特定地址/寄存器；不做广范围 I²C 扫描：

```bash
i2ctransfer -y 4 w2@0x1a 0x40 0x01 r1
```

`open_cam` 参数为 pipe_id、video_index、fps、输出宽、输出高、原生高、原生宽。
`raw_height/raw_width` 是原生 sensor profile 的精确筛选条件，**不是输出分辨率**。
传 `1080,1920` 会排除 IMX415 的 4K profile：chip ID 读取成功但尺寸过滤失败时，
日志可能既没有该 sensor 的 WARN，也没有 Found，最终仍报 `No camera sensor found`。
本次纠正后的调用是：

```python
from hobot_vio import libsrcampy as srcampy
import cv2
import numpy as np

cam = srcampy.Camera()
try:
    ret = cam.open_cam(0, 1, 30, [1280], [720], 2160, 3840)
    if ret is not None and ret < 0:
        raise RuntimeError("Camera open failed")
    # 采集多帧让自动曝光/白平衡有时间响应；丢帧本身不证明已收敛。
    for _ in range(80):
        frame = cam.get_img(2, 1280, 720)
        if frame is None or len(frame) != 1280 * 720 * 3 // 2:
            raise RuntimeError("Unexpected NV12 frame")
    nv12 = np.frombuffer(frame, dtype=np.uint8).reshape(1080, 1280)
    bgr = cv2.cvtColor(nv12, cv2.COLOR_YUV2BGR_NV12)
    # 保存到本次创建的临时目录，拉回本机后查看实际图像。
finally:
    cam.close_cam()
```

此板 SDK 会列出 IMX415 2 lane / 4 lane profile 并提示选择。
核对当前 SDK 的选择行为；本次以非交互脚本采集成功，不能将两个 profile 同时被检测到当成两种模式均验收。
Python 接口没有显式 sensor 名称/lane 参数；需要强制 4 lane 时，用匹配版本官方 native sample
显式选择对应 profile，不猜文档中的固定 index。

`mipi mclk is not configed` 表示设备树未配置 SoC 输出 MCLK，并不是实际时钟测量；
带本地晶振的模组仍可能正常工作，本次正是在该提示下成功采集。不要仅据此改 DT。
此次系统 `/etc/version` 为 3.1.1，hobot-spdev 为 3.0.4、mipi_cam 为 2.3.6；
已有厂商指南的最低版本要求仍须按实际模组/ROS 路线核对，不能推断旧版本所有采集路径都不可用。

短采集结束后调用 `close_cam()`，回查无残留相机 fd，再展示本次 JPEG。
图像朝向、近处失焦、遮挡或强高光应按实际画面描述；不把出图成功升级为画质通过。

源码语义可核对官方 [Python binding](https://github.com/D-Robotics/x5-hobot-spdev/blob/506ec790a80c01ebe552929e6efb572d562b3b14/src/python/vpp_python.cpp)
和 [sensor 筛选实现](https://github.com/D-Robotics/x5-hobot-spdev/blob/506ec790a80c01ebe552929e6efb572d562b3b14/src/vp_sensors/vp_sensors.c)。

### 同次 ISP 排障与平台回归

先核对实际头文件和链接库，再选择 ISP 适配器。本次旧板 `hobot-multimedia-dev 3.0.2`
没有新版 EE、2DNR、3DNR 强度 getter/setter，CPROC 使用旧 `color_process_attr` 名称。
现有平台 v2 需要新版 typed API；官方 Camera 能出图不代表 v2 已兼容。
预检中的接口名称仅用于发现明确缺口，完整源码编译和运行时 ABI 检查仍不可省略。

保留 profile 的 `rx_attr.phy` 协议类型，只把 CSI host 编号写入 VIN `mipi_rx`。
本次错误地写入 `phy=2` 得到内核范围错误；DPHY/CPHY 与 host0/2 是不同编号空间。
检查重复库路径：本次真实 HBN 库在 `/usr/hobot/lib`，`/usr/lib/libvpf.so` 是另一库。
旧板原始效果库位于 `/usr/hobot/bin/imx415_tuning.json`；归档字节和 SHA，不改原文件。

把 SDK 返回、公开参数回读、视频流恢复和图像质量分别记录。
本次效果库切换返回 0，但预期 CPROC 值没有改变；恢复场景又使 MIPI 重启失败。
曝光和关闭 2DNR/3DNR 的实际图像没有可靠清晰度改善，不能将噪点增加记为增强细节。
发生流故障后保留 `cleanupRequired/unconfirmed`，不得重复热切换或关闭时再重放。
平台已补软件回归：有效新帧须先于恢复确认，失败 fence 跨 daemon 重启保留，
AI 自动恢复至多一次；人工恢复先保存 pending 状态。停止使用不重启 live flow 的
native stop 路径，不能把会重启现场流的 replay cleanup 当成停止。

2026-10-14 19:01，只重启官方相机服务后完成 90 次成功取图并保存现场图像，随后正常关闭，原始效果库 SHA 未变。
该 Python 接口未提供独立核验的 sensor frame ID/时间戳；此历史成功不能覆盖 10-15 的失败，也不证明当前稳定出图。
这是一项单次恢复证据，不据此注册原生 v2、宣称热切换稳定或默认自动重启服务。

### 2026-10-15 用户附件复核与镜像分支

用户提供的 7 页 `rdk-x5-imx415.pdf` SHA-256 为
`ffb3b559879673f6add256d51bcc7f43eeeace54d122c695c3b7bbdcbededd9c`，
与知识条目已有厂商 PDF 哈希一致。第1/4页直接支持条件为 RDKOS >=3.5.0，
TROS Humble，`tros-humble-mipi-cam` 与 `tros-humble-hobot-stereonet` 均 >=2.4.1。
这些是厂商 ROS 路线条件，不能升级成旧版原生采集绝对无法出图的结论。

第4节依赖、系统及 miniboot 升级步骤明确面向旧版 ROS 镜像。
本次兼容性截图展示一个 >=3.5.0 支持分支与两个 <3.5.0 分支：一条为厂商提供适配，
另一条不支持且不能命令升级；截图可见单元格没有给出这两个旧镜像的具体类别。
先核对板卡镜像来源/类型及完整版本表，不能将任意 3.1.1 套入某条升级路径。
文档中的命令只是待核查方案；读资料不授权 apt 升级、改 miniboot 或烧录。

2026-10-16 再次收到带 `(1)` 后缀的附件，完整七页及内嵌图片复核后哈希仍相同。
新补充的视觉观察是第3页示例模组金属器件可辨 `24.000` 标记，提示该教程示例可能使用24MHz振荡器；
它没有绑定当前实物的 PCB 修订或 INCK 走线，不能证明当前模组实际输入频率。
完整时钟来源、五种合法输入与配置/测量的区别，见插件
[时钟证据边界](../../../../plugins/rdk-camera-workshop/skills/rdk-camera-workshop/references/imx415-compatibility-and-recovery.md#inck配置时钟与物理测量分开)。
当前 host 的 `csi2_cfg(24000000)` 是接收端配置时钟；`snr_clock:null` 与 `snrclk:none` 也不是模组 INCK 测量。
不因照片或“常见24MHz”重放已测过的初始化表，不把已有约30fps的完整候选当物理时钟认证。

同日官方原始程序在未加载临时桥时，2-lane 与 4-lane 配置均未取到帧，
日志为 MIPI PHY stop-state 等待失败、开流 -36；重启一次相机服务后仍失败。
本轮未进行 ISP 参数写入。先解决受支持镜像/驱动组合与稳定开流，再调光学条件和 ISP；
当前版本未达厂商直接支持条件是重要排查线索，但未证明它是 -36 的唯一根因。
已纠正平台知识中的“相机尚未到手”：实际为已有历史官方新帧、后续开流不稳定，
原生适配器/RAW/恢复/画质保持未验收。

### 2026-10-15 升级镜像后的复验

用户升级并重新连接后，实际系统为 RDKOS 3.5.0、multimedia 3.0.5、
multimedia-dev 3.0.4、spdev 3.0.9，TROS mipi-cam 2.5.2 / hobot-stereonet 2.5.5。
USB 网络及带主机密钥校验的 SSH 已通。这是升级后的新观察，旧版 3.1.1 的 SDK 缺口不能沿用为当前结论。

原生 ABI 2 在板端实际编译、链接并加载成功，HBN 库来自 `/usr/hobot/lib`。
使用该板实际头文件的 backend/modules/replay 三套隔离 SDK 测试通过；不代表真实采集、控制或恢复通过。
当前官方 VP 位于 `/app/multimedia_samples/vp_sensors`，两份 IMX415 profile 新增依赖
`imx415_common.c/.h`；只把该明确的 Sensor 公共文件链接进后端，不把通用发现/GPIO 实现一起编进产品。
GCC 的 `-Wmisleading-indentation` 会拒绝旧宏写法：补明确 braces，保留 `-Werror`，不能将编译警告误记为 SDK 缺接口。
测试验证的是静态 profile 不被会话修改，应先保存实际初值，不把旧 SDK 的 flyby 默认值硬编码进断言。

此轮官方 Python 点亮未发现 Sensor；两个接口对 `0x1a` 的定向访问均报 Remote I/O。
用户断电重插后，按当前官方 IMX415 profile 分别调用两口的受控复位/探测，仍无应答。
原生后端在 `hbn_camera_attach_to_vin` 返回 `-207`；当前安装的 `hb_camera_error.h`
将 207 定义为 `HB_CAM_I2C_WRITE_FAIL`。按当前版本头文件解释，不能把它与旧版 `-36/-37` 混为同一故障。
芯片识别未通过时停止 ISP setter，不以 lane 切换、降噪/锐化或效果库重载修复无 I²C 应答。
此轮没有新图、没有 ISP 参数写入；采集句柄已关闭，不能将成功构建记为相机点亮。

官方 multimedia sample 与 `hobot_vio.libsrcampy` 可能使用不同探测实现，不能只凭共用函数名推断复位已执行。
当前 sample 的 IMX415 chip-ID callback 包含唤醒及待机操作，ID 为 `0x0514`；
旧脚本读 `0x4001 == 0x03` 的方法有版本范围。使用当前实际 header/profile 及回执，不把 SDK 版本差异误判为更换了 Sensor 型号。
板端 RTC 曾显示 2000 年，主机接收时间与 SDK/板端时间必须区分；不为了消除构建时间提示顺手修改设备时钟。

### 2026-10-15 后续重试：原生新帧恢复，持续预览仍有故障

后续同日重试在原接口恢复了 Sensor 应答；原生 ABI 2 实际取得 3840×2160 NV12，
一次连续 95 次采集成功且 frame ID / SDK timestamp 递增，临时只读预览又完成 505 张图并正常关闭。
这覆盖了“当前始终无应答”的旧观察，但不能覆盖恢复、持续运行和画质尚未验收的边界。
用户报告 IR-CUT 已 OFF，后续实拍明显粉红偏色减轻；近处文字模糊而远处较清楚，
焦点偏远只作为光学排查假设，需真实调焦前后同场景验证。不能用软件锐化宣称修复失焦。

34 个 SDK 模块定向 getter 中，24 个配置模块与 7 个诊断模块可读取；
`hdr_exposure/autofocus/rgbir` 返回 -35。安装头文件将 35 定义为 GET_CONTROL_FAIL，
不是 NOT_SUPPORT（23）。不可全局忽略 -35；私有 disabledIspModules 只按实际 SDK、
Sensor profile、模式及错误证据显式收窄范围，参与 layoutHash，核心 AE/AWB/CPROC 不可排除，
导出明确 configured_public_modules_partial，保留排除项真实错误和完整声明效果库归档。
该能力收窄与模块恢复 scope 通过软件回归，尚未证明硬件写入／恢复可用。

临时预览按有限生命周期运行。过短生命周期会使用户进入页面时服务已退出；
后续一次预览取得 168 张图后报 camera_frame_failed/-43 并正常关闭，网页因此断开。
43 在安装 HBN 头文件中为 NODE_DEQUE_ERROR，但当前桥对 get/copy/release 共用返回值，
仅凭此码不能定位具体步骤或认定线缆、取帧节奏为根因。
失败页面应清除旧图并显示真实状态；重连只能在旧句柄确认关闭后有限重建，不能无限重启、
把旧帧标作新帧或修改 ISP 以掩盖取帧故障。所有这些重试的 ISP setter 次数仍为 0。


### 2026-10-15 调焦后复验：4-lane 有界采集与 CPROC 失败恢复

对上述持续预览故障继续核查时，2-lane 配置的取帧 `-43` 与同次内核中的
MIPI CRC / PHY fatal、SIF 尺寸错误同时出现。这是关联证据，不证明 `-43` 的所有情况
都由同一硬件原因引起；仍需区分 get、copy/cache、release 等具体失败阶段。

随后在 CSI host2 使用当前 SDK 的**完整官方 4-lane profile**，其参数为
lane=4、mipiclk=2880、settle=10、config_index=1；不能只修改 2-lane profile 的 lane 字段。
一次 90 秒有界采集共 299 次成功取图，观察期间没有新增 CRC / PHY 错误；
后续只读预览取得 407 张图，恢复重建次数为 0，并正常关闭。
这些结果支持该板、模组和当次配置下的短时采集可用，不承诺永久稳定，也不代表测得实际 sensor fps。
用户已手动调焦；卡片主要文字可辨识，细字仍偏软，灯部过曝、光晕和暗部颗粒仍存在，
不能将出图或调焦完成直接记为 ISP 画质验收通过。

公开模块基线还发现 `module_control.version` 在 SDK getter 成功时仍出现越界漂移。
成功返回与字段语义有效是两项检查；此类问题须凭实际回读证据显式排除该模块的语义能力，
不能把 version 归零、伪造字段值，也不能为适配错误排除规则而捏造非零 SDK 错误码。
本轮配置基线的公开范围因此为 23 个配置模块的部分 scope；
SDK 返回错误的排除项、SDK 成功但语义无效的排除项和完整效果库字节归档应分别记录。
范围及证据需绑定实际 SDK、Sensor profile、模式和 layout，不能导出为全部模块已通过回读。

CPROC 已做两次实际受控 trial，包装层均返回 `-5`；随后以原始配置 hash、
独立 getter 和新帧确认恢复。此次没有已验证的画质改善，不能推荐候选值。
`-5` 既可能来自 SDK 错误，也可能来自 native 的 `normalized_readback_compare` 失败
所返回的 `-EIO`；在最终阶段诊断明确之前，不能断言固件拒绝了写入。
对失败保留阶段与原码，恢复确认后才能继续新的受控尝试。

同次资料核对显示，官方效果库中 `CP_1_2.state` 为 2，对应 AUTO，不能理解成 CPROC 已关闭。
CPROC 的公开 getter 提供 mode 回读，不应将当时 AE/AWB 模式回读尚需资格证据的限制机械套用到 CPROC。
但 SDK 接口存在、合法参数范围、实际写入回读与新帧有效仍是分开的条件。
官方文件中声明 BT.709 limited 也只证明文件配置，不能替代运行时色彩矩阵/范围资格或真实输出校验。


### 2026-10-15 最终逐模块定位：核心三模块 scope 的 CPROC 闭环

后续逐模块诊断进一步定位：前述两次包装层 `-5` 出在 `color_process` 的写入/验证路径，
不能继续将其记作 `cproc` 被固件拒绝。`cproc` 的独立 getter 实际返回 mode=1，
四个 manual 字段均与本次请求一致。模块名相近不代表同一 SDK 接口；
批量配置失败必须保留实际失败模块与阶段，不能把整体失败归到正在评价的参数。

本轮随后使用明确的私有配置 `ispConfigurationModules=[exposure,awb,cproc]`，
将可恢复配置快照限定为这三个核心模块，其余 31 个接口只作诊断并保留各自错误/语义状态。
配置范围参与 layoutHash，不能与 23 模块或全模块快照互换，也不能仅凭这个配置开放写权限。
本次实际只修改 CPROC；AE/AWB 没有模式写入资格证据，保持不写。
三个模块在快照中不等于三个模块均已完成写入验收，更不等于 23 模块完整恢复通过。

在上述明确 scope 内，中性手动参考、contrast=1.05 及恢复原始配置三次操作，
实际配置 hash 和新帧验证均通过；scene_generation=0，没有进行效果库场景切换，
journal 最终为 restored，采集后端正常关闭。这证明了本次 CPROC 写入、独立回读、
新帧和原始状态恢复的闭环，不证明效果库热切换、其他模块写入或长期稳定性。

四张现场图像的独立比较仍未证明画质改善：启动早期 original（frame 3）较亮且偏粉，
后续 neutral、contrast=1.05 与 restored（frame 728）更暗，
其中 contrast 候选与 restored 外观十分接近；文字边缘仍偏软，直射灯仍过曝并有光晕。
恢复原配置后仍存在的变暗/颗粒减少，可能来自 AE/AWB 随时间收敛，不能归功于 CPROC。
后续如需比较，应先取得稳定暖机基线，同时记录曝光、增益与白平衡实际回读，
确认多帧波动，再做同场景单变量对照；本轮结果保持“控制闭环通过，画质改善未证明”。


### 2026-10-15 最终暖机对照：保留原始 AUTO

为减少上述启动早期曝光变化的干扰，随后先完成约 20 秒、67 帧暖机；
最后 10 个样本的曝光/增益波动均不超过 2%。本次记录的四个阶段中，
实际曝光均为 23975.30898 µs、增益均为 1；这些回读只支持已观察到的曝光/增益稳定，
AWB 收敛尚未独立取得资格证据，不能据此宣称全部自动算法已收敛。

该轮三次配置操作均完成实际 hash 与新帧验证，journal 最终 restored、
scene_generation=0，后端正常关闭。独立逐张比较暖机后的 original、contrast=1.05
和 restored，未发现可靠的文字细节或噪点改善；保留并确认恢复原始 AUTO。
本轮不推荐 contrast=1.05 为改善值，结论仍为“CPROC 控制与恢复闭环通过，画质改善未证明”。


### 2026-10-15 AUTO 单叶试验与同 stateDir 显式恢复

以下实测绑定 RDKOS 3.5.0、multimedia 3.0.5 / multimedia-dev 3.0.4，
IMX415 3840×2160 linear RAW10、30 fps 的完整官方 4-lane profile。
这是 candidate native + bounded product API 验收，不代表正式插件发布、完整效果库验收或最佳参数。
各轮“完整配置 hash”均覆盖该轮显式配置 scope，不能解释为全部 34 个 SDK 接口或完整效果库字节已回读。

NR2D 在 AUTO 模式只改 `auto_attr.sigma_scale[0][0]`，由 2.0 改为 2.1；
original、candidate、restored 各归档 3 张新帧，独立回读和新帧确认原配置恢复，
原配置 hash 缩写为 `220603a1…5220ac`。候选的平面区域 temporal 指标为 0.880，
原始为 0.873；文字梯度为 3.791，原始为 3.796。这些是同次图像代理指标，
temporal 数值不是标定 SNR，不能据此宣称降噪改善；本轮没有证明画质提升，保留 2.0。

EE 在 AUTO 模式只改 `auto_attr.sharp_gain[0][0]`，由 48 改为 52。
实际 SDK 存储为 `uint16_t[20][2]`；公开单叶 descriptor 保持只读和 `NAN` 范围，
本次 `48..128` 仅是从已安装 preset 提取的私有 operator policy，
不是官方字段范围或已验证硬件安全范围，不得写入公有 schema。
候选 setter、独立回读及写后新帧曾成功，随后 capture 返回 `-43`；
第一次显式恢复虽然完成 set/read，写后新帧验证仍返回 `-43`。
此时保持 `unconfirmed`、`cleanupRequired=true`、`changed=true`，停止新调参；
原生 stop/close 已完成也不能代替配置恢复的新帧证据。

后续已实际跑通的显式恢复顺序如下，复用原私有配置、同一 `stateDir`、journal 和 SDK snapshots：

1. 重建 `Camera`，从 journal 保留原始配置和 `recoveryScope=modules`，不重取当前值作为原始基线。
   先执行 `preview_stop` 清理 fence，再 `backend.open` 初始化后端。
2. 执行 `preview_start` 取得当前流。本次 SDK 在仅 open、未 start 时 getter 返回 `-35`，
   因此必须先开流再准备恢复；这一步没有 ISP setter，也没有重放候选参数。
3. 预检 `write_intent(original, recovering=True, recovery_scope="modules", restarted=True)`
   实际返回 `modules`，并确认已安装效果库文件 hash 与原快照的声明 hash 一致。
   只凭 journal 的 modules 标记不足以跳过此检查；若 intent 变为 library，停止本流程，不能热切库。
4. 显式调用 `restore_tuning` 恢复 journal 原配置。核对请求、应用、独立回读的完整配置 scope hash，
   本次原 hash 缩写为 `2b2b049e…baf1`；再验证并归档 3 张新帧及 SDK 帧号/时间戳，不能只验 setter 返回码。
5. 核对 journal 最终 `outcome=restored`、`recoveryScope=null`，
   `unconfirmed/cleanupRequired/changed` 均为 false，最终 `closed=true`。
   本次 `sceneGeneration=0`，没有执行效果库场景切换。

重建 `Camera` 和 `start` 本身不会自动恢复 journal；`apply_full` 则会重新判断恢复 intent。
失败后只执行原生 stop/close 并保留 journal，不无限重试，也不在关闭时追加恢复：
当 `changed=true` 且 cleanup fence 已清除时，`Camera.close` 会自动再次恢复原配置，
因此显式恢复失败或 modules 预检不通过后，应采用已验证的 backend stop/close 路径，避免重复恢复或意外切库。
已确认 `restored` 后才能结束本轮恢复，并另行判断是否具备继续试验的条件。

此次 EE 故障对应的内核记录仅见 `sensor_frame_end_stop_wait` 的 FE 等待约 108 ms 超时，
没有同次新增 CRC / PHY fatal 记录；不能把先前 2-lane 的硬件错误直接套用，也不能认定 EE 写入导致故障。
候选拍摄视角有变化、仅试一个候选且出现采集故障，不能给予 EE 画质认可或推荐 52。
恢复闭环通过只证明本次恢复，不证明候选改善或连续采集稳定。

本次用户执行冷启动时，必须同时断开板卡电源和 Type-C，随后才观察到 `boot_id` 变化。
仅软重插连接不能当作完整断电；以后需核对实际 `boot_id` 与启动状态，再报告是否冷启动。
机密连接地址、token 和现场用户图片留在仓库外的私有证据目录，知识库只保存脱敏接口顺序与实测边界。

同日恢复后的只读预览补充：前 78 秒 / 262 帧无错误，但继续到第 543 帧时仍出现
`x5w_frame_failed stage=get code=-43`；这次全程 `ispWrites=0`，不能将故障唯一归因于 EE 调整。
关闭旧后端并立即重建后，`hbn_camera_attach_to_vin` 返回 `-207`；
板上 SDK 的 `hb_camera_error.h` 将 207 定义为 `HB_CAM_I2C_WRITE_FAIL`。
内核仅见 FE 等待约 109 ms 超时，尚未确定具体寄存器、底层 errno、供电、线缆或复位时序原因。
本机代码没有复用旧 ctx，成功帧均走 release；`closed=true` 只表示 API 清理完成，
不保证传感器可立即重新初始化，也不能排除 SDK 全局状态或驱动残留。
后续独立新进程采到 279 帧、无恢复重试并正常关闭，说明并非持续无法出图；
此前短时通过记录必须与后续失败一起保留，不能升级为长期稳定结论。

重新取景后另做 CPROC 对比：原始 AUTO → 手动中性配置
（bright=0、contrast=1、saturation=1、hue=0）→ 仅 contrast=1.10 → 恢复原始 AUTO。
三次写操作均有独立读回及写后新帧，最终 scope 为 exposure/AWB/CPROC 的原配置 hash
`076efebd…5f2df` 一致，journal restored、恢复标志清除、sceneGeneration=0、正常关闭。
四张实际图像没有可靠可见的文字可读性改善；候选相对中性的主句梯度约 +0.61%，
局部 P90-P10 对比约 -0.78%，均不足以推荐 1.10，保留 AUTO。
恢复图虽具有相同配置 hash、曝光及增益，局部亮度仍有变化，说明配置恢复不等于图像状态完全等效；
单帧微小统计变化不能作为调参的因果或 SNR 证据。

后续另一次零 ISP 写入预览采到 744 帧后失去新帧，USB 网络 ARP/Ping 与既有局域网连接也同时不回应。
须将“SDK 取帧/相机初始化失败”和“整板不可达”分别保留，不能一概写成 ISP 故障或已确定的供电故障。
该次连接丢失前，多个独立窗口的 SDK frame_id 对 SDK timeval 增长率约 46.435/s，
与 profile 声明的 30 fps 不一致。它目前只是计数/时序异常线索，尚未用独立硬件帧计数或时钟测量验收；
不能直接宣布实际帧率、晶振型号或时钟不匹配根因，也不据此改写 Sensor 寄存器。

### 2026-10-15 晚间：独立时序实测与未通过的候选

后续已用 VIN `fps_stats` 和 SIF `vio_delay` 独立补证：原 profile 声明 30fps，
实际 VIN 约 46.46fps，SIF 相邻 FS 为 21/22ms。停流但保留既有 camera handle，
通过 SDK 读回 VMAX=2250、HMAX=1066 及 24MHz/720Mbps 的 PLL 配置；
板上实际 sensor ELF 的 4-lane 表与官方固定版本逐项一致。
因此已超出“只有稀疏预览帧号”的证据阶段，但模组实装 INCK 仍未直接测量。

仅在私有隔离后端中验证完整 upstream 37.125MHz/891Mbps/4-lane 时序候选：
有效变化共 19 字节，RX aggregate=3564Mbps，HMAX=1100、VMAX=2250，
保留原窗口、保留位及 AE/AWB 模式，MODE operating 后等待 100ms 再启动 XMSTA。
首轮主机计数约 29.993fps、SDK 时间约 30.000fps，SIF FS 为 33/34ms。
在该候选下完成 EE 48→52→48 的写入、完整 scope 回读、9 张图和恢复，
275 次 SDK 取帧、时间戳跨度约 57.93 秒无取帧错误；没有可靠可见的文字改善。
另一次 600 秒预览却在启动时 0 帧 / get -43，内核同时出现 PHY fatal 0x10c、
boundary/sequence fatal、IPI 0x22 reset 与 SIF size 0/0。
**候选不作为默认配置，也不能宣称时钟或稳定性问题已全部修复。**

Sensor/RX 时序不能用 ISP modules journal 代替恢复：先保存独立时序 journal，
原生关闭确认后 fresh 原 backend/profile，核对 RX=2880Mbps、原时序寄存器及
严格递增的新帧号/时间戳，才能标记完整恢复。此次正常退出和一次真实失败退出均已通过。
关闭未确认时不得新建 pipeline；恢复失败保留 unconfirmed，不在 close 中无限重放。

另做 contrast=1.2 的三帧/阶段对比，颗粒更明显、文字无可靠改善，已回原值。
其首张候选近似旧参数、首张恢复近似候选，提示队列或参数反映延迟；
新帧号和 getter hash 不足以单独证明像素已经受新参数影响。
后续 EE 在写后排除 12 帧再比较，仍只属当前缓冲配置的缓解，不是通用队列资格证据。
这些是 Codex 编排的受控实机实验，不冒充模型网关自主 Agent Run 或画质验收。

脱敏实测记录见 [时序与 ISP 证据](../../../artifacts/x5-imx415-timing-20261015/hardware-evidence.json)。

随后只改变 RX settle：由 10 改为 SDK 支持的 0 默认路径，完整时钟候选其余项不变。
单次有界试验 67 次取图、SDK 约30fps、PHY计数为0，退出后 fresh 原 profile 的寄存器与新帧恢复已验证。
再次启动的临时预览在约80秒窗口内 VIN=2486帧、avg_fps=30.003，PHY/CRC/边界/顺序错误均为0。
这是新的有界进展，尚未完成冷启动/多次重开资格或长期稳定验收，不能覆盖前一次 settle10 的失败。
官方 FAQ 将0称自动计算；公开 PHY 源码的0分支保留/读取默认 settle，非零才设置 override，
同时另按 aggregate/lane 选择 HS 频率范围。不要宣称已经执行891Mbps专用自动标定；
该公开源码与板上 kernel 的二进制同一性、最终有效 settle/reset 行为仍未完全核对。
临时预览在有界时间后自动执行 Sensor 恢复、关闭、fresh原RX与新帧核验，不替换全局 sensor 库。

### 2026-10-15 文字场景：AUTO 单分量与像素稳态边界

默认 settle=0 的600秒上限预览已结束：回执1991张预览帧、0次ISP写入、closed=true，
退出后fresh原Sensor/RX完整恢复并独立取得3帧。600秒是请求上限，不是回执独立实测时长；
1991是预览取图数，不能代替VIN总帧数或证明全程30fps。

固定文字场景另保存3840×2160 NV12原始3张、0次ISP setter。随后按原始/候选/恢复各3张：
EE AUTO `sharp_gain[0][0]` 48→56，以及NR2D AUTO `sigma_scale[0][0]` 2.0→1.6，
各有2次setter（含恢复）、独立回读、配置hash及恢复后新帧；两轮独立视觉审查均无可靠文字改善。
这几轮均closed、ISP journal确认恢复，且另经fresh原profile验证Sensor/RX完整恢复；
不替换全局sensor库，不将恢复成功等同于候选有效或画质验收。

首轮NR的前两张恢复图仍可见过渡，说明固定discard12、getter hash和递增frame_id不足以证明像素已稳。
复验在每次capture前持续drain约2.028–2.130秒，实际每次8–23帧，不是每次20帧以上；
原始/候选/恢复共9张，ISP及Sensor/RX均确认恢复。独立视觉审查仍无可靠文字改善；
恢复3张的颗粒与清晰度一致，未再见上一组明显平滑过渡，保留EE48、NR sigma第1分量2.0。
每次记录实际drain时长、帧数及多帧对比；2秒只属本次缓解，`pixelConvergenceQualified=false`，
不能升级为跨SDK、缓冲配置或场景的通用等待门槛。

复用本轮方法时先确认AUTO活动增益槽与插值依据。回读第一槽变更和模式未变，不证明该槽正在参与输出；
analog gain=1也不等于total gain=1，不能单独证明活动槽或插值关系。
2.0→1.6只称sigma第1分量变化，不称“总降噪强度降低20%”。
文字左侧偏糊、右侧较清是持续观察；对焦、景深和卡面/传感器平面倾斜仍是待对照假设，
不能诊断镜头或sensor损坏，也不以数字锐化替代已丢失的细节。
收据SHA-256及分阶段恢复状态保存在上述脱敏JSON；用户原图和原始回执留在私有证据中。

### 2026-10-15 远距离文字对照与 EE64

用户确认焦环未动；物理调整时预览0次ISP写入。拉远并使卡面近似平行后，原EE48下的细笔画
比近景更可分，左糊右清的差距也减轻。这只支持光学几何影响的定性线索：物距、姿态、视场同时变化，
没有单变量物理对照，不能量化锐度收益、认定唯一焦点/景深/倾斜原因或诊断硬件损坏。

在该远景另试EE AUTO `sharp_gain[0][0]` 48→64（该系数+33.33%）。本次operator factorMax=1.34，
结合已安装preset的私有envelope执行；它不是官方推荐参数或硬件范围。候选和恢复的实际计划各恰有
一个edge_enhancement字段，没有改AE/AWB。原始/候选/恢复各3张4K图，9张metadata均记录
exposure=21592.59282052517us、reported gain=1；同一文字ROI各组内部一致，未见明显过渡。
独立视觉审查没有可靠新增笔画或可读内容，背景人员移动不纳入文字ROI，保留48、不晋升best。
ISP原hash、新帧、journal及Sensor/RX fresh原profile恢复均确认，closed=true。

另用安装的官方SDK头编译sizeof/offsetof布局，只解析已归档baseline raw：AE again/dgain/ispgain均1；
EE autoLevel=10，gain轴为1/2/4/8/16/32/64/96/128/255，sharpGain前两行均[48,48]。
这是SDK已归档配置值，没有重新读取当前硬件；即使gain和前两行相同，也未证明effective EE、活动slot
或实际插值结果，不能替代算法生效证据。解析日志及EE64收据哈希保存于脱敏JSON。
仍在运行的局部预览不写closed或完成，后续按真实退出/恢复收据更新。

### 2026-10-15 EE raw current 往返观测

另一次仅作配置观测的probe，将同一EE AUTO首系数48→64→48，实际候选/恢复计划各仅一个叶子；
9次raw SDK getter按原始/候选/恢复各3次，manual/current sharpGainUp为47→63→47，down恒47，
模式AUTO未变，AE again/dgain/ispgain均1。它增强参数采用证据，但仍没有帧applied序号、活动AUTO槽
或插值权重保证，不能标记逐帧应用认证，也不推导表值与current恒差1的通用公式。
该probe没有归档图像；恢复后两次AE曝光发生变化，不作画质ABA，也不替代此前远景9张PNG的质量评价。
ISP scoped恢复、native关闭及独立Sensor/RX完整恢复均通过；默认仍保留EE48/NR sigma首分量2.0。

[官方SDK §5.7.4](https://developer.d-robotics.cc/x5_sdk_doc_v2.0.0/en/multimedia_development/5-ISP_Tune_API_zh_CN.html#interface-description)
说明tuning JSON state2的AUTO可读取current与auto；
[EE头文件](https://github.com/D-Robotics/x5-hobot-multimedia-dev/blob/main/usr/include/isp_feature/isp_ee.h)
将manual结构说明为current配置。normalizer清零AUTO manual分支是可恢复配置hash的稳定化，不能把0当模块关闭。
分别保留raw current诊断和可恢复config hash；软件快照不能替代像素生效或最佳画质验收。
最终4K预览19:55:47以600秒上限启动，最近报告仍运行；没有退出回执前不记closed。

### 2026-10-15 固定光学条件后的色调与来源核查

固定场景完成15张4K对照：原AUTO→保留实际sat1.1的手动参考（contrast1/bright0/hue0）→contrast1.12→再bright-4→恢复。
前12张exposure约20641.975us、gain1一致；恢复3张曝光漂移，不用于亮度因果ABA。
独立审查两候选均无可靠灰雾或文字收益，不保留；ISP scoped原hash/新帧/journal、native关闭和Sensor/RX完整恢复通过。
这些数值是失败候选记录，不是推荐。光学固定后继续已支持的ISP评价，反复要求调焦不能替代完整ISP工程检查；
截至该轮probe，Gamma/WDR数值接入、AE/AWB模式往返及active tuning来源仍属待办；模式往返的后续实测见下文。

一次native-only来源trace受SIGALRM打断finally，未见closehook且无receipt；确认PID/FD owners消失后显式恢复，
原时序全journal/RX、closed及18帧通过。初始frame_id=0合法，最后3帧正号/时间戳递增才构成最终新帧证明。
仅私有脚本改用单调deadline、owned relay、幂等stop和closing guard，7/7 AST测试通过；没有更新或安装插件代码。
随后getter-only安全探测12秒请求上限内28预览帧、0ISP writes，closed和独立Sensor/RX完整恢复通过。
AE/AWB分别以0/1初始化，getter均SDK0并返回0；当时只证明AUTO场景覆盖初值，没有Manual往返，未据此解除模式资格；后续已另作往返实测。
该native trace只见sensor DSO加载、未见tuning JSON open/read且SDK log为空，active来源仍未确认；
probe自身receipt写入与tuning读取分开，已有service或内置数据尚未排除。Python effectLibrary snapshot自行读文件不能当SDK加载证据。
最终600秒上限预览最近报告仍运行，不提前写closed；默认EE48/NR2.0、最佳画质仍未验收。

### 2026-10-15 后续实测：AE/AWB 当前数值模式往返通过

在同一RDKOS3.5.0/multimedia3.0.5-dev3.0.4、IMX415 4K RAW10 4-lane私有时序profile，
分别保留当前AE/AWB数值，仅作AUTO→MANUAL→AUTO：共437帧、4次setter。
每模块以seed0/1初始化getter均实返MANUAL1，38次manual观测均为1；恢复后seed均返AUTO0，
38次恢复观测均为0，normalized原hash匹配并取得新图；native关闭及独立Sensor/RX完整恢复通过。
这更新了此前“只读AUTO探测尚无往返”的时点，不覆盖旧probe的证据边界。
资格仅限本SDK/profile和本次current-value模式往返，未改手动数值；不扩大WB数值范围，
不宣称numeric response、RAW replay或最佳画质通过。正常adapter的`modeReadbackEvidence`配置仍空，
私有验证结果不自动替代产品适配器的显式证据绑定。完整active effect来源仍未确认。

### 2026-10-15 固定 AE/AWB 的 Gamma 与 WDR 负结果

模式往返资格后，在同SDK/profile冻结当前AE/AWB数值，分别做有界私有试验。
Gamma共789帧/9次setter、21张4K图，测量阶段曝光21.28395065665245ms、WB B增益2.6005859375固定；
current转manual-neutral无可见差别。64点LUT在0..1023内保持单调、X不变，分别下压16/32，
独立实际PNG审查均只压暗，无可靠文字、暗部或噪声收益，不晋升best。
WDR共704帧/8次setter、18张4K图，测量阶段曝光20.691359415650368ms、WB B增益2.6044921875固定；
current manual-neutral无差异，contrast384→448在本轮文档字段边界[-1023,1023]内，仍无可靠收益。
两轮各自曝光/WB/目标模块的normalized原hash全部恢复、取得恢复新帧，并确认native关闭及Sensor/RX完整恢复。
三项候选均被独立图像复核否决为最佳；保留原Gamma/WDR配置，不把16/32/448固化为推荐值。
这些是源码知识中的受控工程记录，不是模型网关自主Run、产品适配器安装或新ZIP发布。
Gamma/WDR已完成的私有数值试验与正常adapter的证据绑定、范围资格分别管理；
WDR strength128的后续否决、像素恢复边界和新boot基线见下文；不推定未验证根因。

### 2026-10-15 WDR strength128：配置恢复与像素恢复分开

后续固定AE/AWB试验`54fb284a2994b8d2`共693帧、8次setter、18张4K图，
WDR strength从0试到128（本轮所用文档字段范围0..128，非推荐值）；
曝光20.555555820465088ms、WB B增益2.6103515625固定。独立图像复核认为候选更亮、更雾，
无可靠文字细节收益，否决为best。同管线恢复AUTO后，exposure/AWB/WDR的normalized原hash均匹配，
但恢复图仍偏亮；journal的`completed_all_originals_restored`只能证明本scope配置恢复，
不能升级为像素恢复。持久观感变化的机制未定，不归因为某个SDK、AE或WDR缺陷。
本轮确认native关闭和独立Sensor/RX恢复；该恢复也不代表完整ISP像素状态复原。

随后fresh只读基线`e24cdce4101ecb62`共206帧、0次ISP写入，导出7模块快照与3张新图；
同纸面ROI报告的码值均值为175/179/203，观感回到原先范围，但该统计不属于校准画质指标，
不证明逐像素一致或故障根因。snapshot SHA-256为
`f597f83820d647b708f4f7d3405971e0bca09cac86bea546cdccdfbc9caa6e84`。
这份公共模块快照不是完整厂商效果库替代品；重放仍需匹配profile/layout和私有原快照。

### 2026-10-15 重新上电：新boot基线和资格边界

此前SSH超时对应用户明确确认的拔线/断电，不作为ISP崩溃证据。重新连接后boot为
`98bc59d6-7599-4c16-ae9f-db5f4358194a`；只读预检核对系统包和全局sensor/tuning哈希未变。
新boot只读基线`730f2b0bb10f096c`共215帧、0次ISP写入、7模块快照和3张新图，
native正常关闭、Sensor/RX独立恢复通过；snapshot SHA-256为
`6fceee7987a31a34d7c17226faadb0b50cf53b34a200350c399c1239b461282d`。
新图几乎灰色、缺少文字，不能把采集成功记为文字清晰度或ISP画质通过。
只读预览`2335ace886b41d67`后来主动结束，共1163帧，closed和Sensor/RX完整恢复已核对；不作为画质通过。

旧boot的AE/AWB current-value AUTO/MANUAL/AUTO资格只适用于当时SDK/profile/运行条件；
新boot重新资格验证前不自动沿用；本boot后续复验结果见下文。正常adapter的`modeReadbackEvidence`仍空，
私有Codex监督试验仍不属于模型网关自主Run。全局tuning文件哈希已核对，active加载来源仍未确认；
不把本轮负结果、只读基线导出或实时出图包装成“最佳ISP配置已完成”。

### 2026-10-15 新boot模式复验、RAW首尝试和20ms失败恢复

新boot再次执行`79a06eaf48943881`：435帧、4次setter，AE/AWB各保留当前数值做
AUTO→MANUAL→AUTO。两模块manual均38次、恢复分别38/37次观测，seed0/1 getter
分别返回MANUAL1和恢复AUTO0，normalized原hash匹配，5张PNG字节哈希核对通过；
native关闭与Sensor/RX独立恢复通过。此前“新boot待资格”仅是当时时点，已由本次限定资格替代。
资格仍绑定同boot/SDK/profile/私有运行路径，不扩大手动数值范围，也未填正常adapter的证据配置。

RAW首尝试`f1f557e5f004df72`先取得101张NV12预热帧，0次ISP写入，首次RAW采集返回-95，
无重试、未验收RAW帧。该回执的native失败stage为空，不能推定为Bayer、驱动或其它根因；
无RAW replay或标定，顺序RAW/NV12也不属于同帧配对。正常关闭和Sensor/RX恢复已确认。

20ms曝光试验`86a164b8f3bde520`共389帧、6次setter，目标float32秒值
`0.019999999552965164`，实际getter为`0.020000001415610313`，相差1个float32 ULP。
严格包装层返回`strict_module_set_failed_exposure`/-5，本轮状态为
`failed_but_originals_restored`，没有完成SHR物理积分时间诊断或候选画质评价。
exposure/AWB/CPROC各normalized原hash和完整scope hash恢复；AE/AWB seed0/1均返AUTO0，
journal记载3张恢复新图，本次知识整理未本地下载这些PNG字节，不冒充字节复核。
最终native关闭，fresh原RX2880、SDK计数约46.435/s及原Sensor寄存器恢复通过。
不要把getter的近似20ms值升级为已证明Sensor物理曝光响应，更不能当作画质已改善。

### 2026-10-15 私有实验运行时持久化的范围

18个文件已保存为用户私有的版本目录`native-imx415-20261015-r1`；安装器报告manifest
SHA-256为`cbd7fec1f6bd70a37408106fa92162b56508b1c360d9f5b83ab97ab11ad09979`。
只读依赖和文件哈希验证通过，`cameraOpened=false`，没有安装服务，也没有切换当前临时运行路径
或搬移路径绑定的资格。该目录是可恢复的私有实验运行时，不是正式插件安装、开机运行服务或合格ISP配置；
新boot/新路径仍需对应模式资格验证。当前灰色场景不足以作文字细节验收，RAW后续诊断结果待各自新回执。


### 2026-10-15 Bayer元数据诊断及再次断连

独立getter诊断`16e9bb5b0b56c814`共75张NV12帧、0次ISP写入。
同创建的camera句柄调用`hbn_camera_get_sns_info(CAMERA_SENSOR_PARAM)`实返-1；
`cam_parameter_t`624字节、sensor结构288字节、pattern容量10字节。
输出的10个零字节来自预先清零，`dataValid=false`，不能把它们当作有效Sensor/Bayer返回。
本轮只证明该查询失败，不推定是SDK版本、具体驱动函数或字符串格式的唯一根因，
不通过猜RGGB或套用tuning文件来绕过RAW Bayer门禁。三张新4K图字节哈希核对，
仍缺少可识别文字；本轮native关闭及独立原Sensor/RX恢复通过。

20ms固定1 ULP差异的私有后续观察脚本已通过20项离线测试，尚未实机执行。
它保留严格setter -5，仅在固定方向float32 bits pair、其余normalized字节完全一致、
失败后新双seed为MANUAL时允许继续只读观察SHR；不放宽生产比较、不重发修正值，
不把诊断继续升级为setter成功、20ms物理响应合格或画质收益。

后续只读debugfs查询期间连接中断；电脑仍枚举sunrise5，但实际闪连网卡消失，
Studio也无可用板卡网卡，ping/SSH均不回应，原因未确认。之前相机/ISP/时序恢复已核对；
本机已结束断连查询客户端，远端只读reader终止尚无法确认。恢复连接后先查boot和
精确匹配的本任务reader、清理其读取，再做新帧验证；不得再次无超时读取debugfs tune。
新boot或运行路径变化须重新做模式资格；当前没有可交付的“最佳ISP配置”。


### 2026-10-16 重连资格、显式恢复与 PHY 启动失败

本日脱敏回执见[重连与恢复证据](../../../artifacts/x5-imx415-recovery-20261016/hardware-evidence.json)；仅为源码知识中的私有工程试验，未发布插件或验收最佳ISP。
只读基线`4a92da40cc81e796`成功：213帧、0次ISP写入、7模块快照与3张4K图字节核对，closed及Sensor/RX完整恢复通过。
私有profile资格`772026c312d3a025`在13帧、0次ISP写入时取帧-43，closed=false、Sensor/RX恢复未确认；
独立原SDK显式恢复取得3张新图并核对字节，nativeClosed和原Sensor/RX验证通过，仍是0次ISP写入。
恢复后资格`598cf7c6b33cfa7d`共306帧、2次setter后取帧-43；虽然closed及Sensor/RX最终恢复通过，
AE journal仍pending，不能称ISP恢复完成。其baseline/manual两张图只存哈希、缺本地图像字节，不作画质判断。
随后原SDK显式恢复独立确认AE normalized原hash一致，0次ISP写入；约30.029秒取得385帧，
另有3张正号递增终态帧，原Sensor/RX及nativeClosed通过；该轮3张PNG字节尚未本地下载。

原SDK带早期warm/standby资格`077f20f83eb220ed`114帧、0次ISP写入后取帧-43，closed=false且恢复未确认。
移除该分支后，`233bfc8f84edb126`在同一已失败boot上0帧、0次ISP写入，启动-36、native关闭未确认；
这不是干净新boot对照。软件重启前后boot从`ac905bb3-e6e9-4463-a554-2b3cb4443bb1`变为
`ab920dc0-5005-40a0-9d00-e0a00223b8aa`，全局sensor/tuning哈希未变；新原SDK资格`6ec535196d394403`
仍0帧、0次ISP写入，start-36/stop-37，closed=false、Sensor/RX恢复未确认，软件重启未恢复采集。
本次内核明确记录MIPI2 PHY stop-state检查失败、lane state=0x0、start error=-1；不据此判定硬件根因。
ISP/EE试验已停止，等待用户完成一次电源与Type-C完整掉电后再验证；后续结果单独追加，不覆盖失败回执。
根因未定，只保留“early warm/早期stream-state写入影响”和“密集ISP getter与采集交互”两条未证实假设，
不把它们或硬件、SDK缺陷、私有时序当作已确定原因。

内核的`sensor_cali_name=imx415_tuning.json`及context 0文件名关联加强了运行管线关联该校准名称的证据，
仍不能证明完整加载路径或active效果库完整字节/哈希。私有运行时R2共27文件及7依赖，manifest SHA-256为
`cfbd640a598fa21365876351d319d79dcd042d336404cb35f223d64e2edbd3ec`；重启前后文件/依赖验证通过、cameraOpened=false。
没有安装服务、覆盖全局sensor库或生产插件，不是合格ISP配置；新boot仍须真实模式往返资格。
EE helper 8项、试验脚本11项、stock profile 10项仅为软件准备，尚未验收任何新EE候选。
复用时分别查closed、Sensor/RX、ISP pending/原hash及新图字节；任一恢复未确认先处理它，不能以出图或时序恢复代替ISP恢复和画质验收。


### 2026-10-16 完整掉电后原 SDK 采图恢复（后续状态）

用户随后确认电源与Type-C完整断开再恢复闪连，新boot为`fe654112-dbe2-4f84-a26b-090d3e265cca`；
只读预检再次验证R2及全局sensor/tuning哈希。裸原SDK采图`82007553e1633695`成功：0次ISP写入，
3张正号frame_id/时间戳严格递增的4K图字节均核对，SDK-id速率约46.43528/s、43项原寄存器和原Sensor/RX验证通过、nativeClosed=true。
该回执没有总帧数及closed字段，只报告上述3张终态帧和nativeClosed；不补造总帧数。
复用脚本残留`linkedFailedRun=772026c312d3a025`仅关联旧原寄存器参考，本次归类为完整掉电后的原SDK采图，
不作为跨boot恢复或模式资格。此前“等待完整掉电”已结束；完整掉电后采图恢复仍不能确定前次故障根因。

[脱敏JSON](../../../artifacts/x5-imx415-recovery-20261016/hardware-evidence.json)已把旧PHY失败保留为历史，当前改为裸原SDK启动、0.5秒稀疏getter模式观察
`81dd34963bc0ed1e`进行中，结果留空。新stock shim去掉early open/attach/read/warm，停流后才对照
绑定本boot成功cold回执的43项期望，再做SAFE fresh原profile验证；13项软件测试通过。
另4项稀疏采样离线测试通过；少量模式样本不等于连续模式资格，尚无新EE候选或ISP画质验收。


### 2026-10-16 本boot采样模式往返通过；EE中性阶段尚在执行

后续`81dd34963bc0ed1e`已完成：444帧、4次ISP setter，AE/AWB各保留当前数值作AUTO→MANUAL→AUTO，
manual与恢复各6次采样、getter最小间隔0.5秒；seed0/1分别回读MANUAL1与恢复AUTO0，normalized原hash均匹配。
5张PNG字节已核对，closed/nativeClosed及Sensor/RX完整恢复通过，无ISP pending。
资格绑定本boot`fe654112-dbe2-4f84-a26b-090d3e265cca`、该私有运行路径、原SDK profile及native SHA-256
`04e8ca307e9f5192a1a60286a1608abf197929367edb6b37d79d2c998c8cbd59`；journal SHA-256为
`e1cd20f8e9a1f7e8b171553874069947b8dd91ee3a240cf5b414b722abc81aea`。
它只证明这些采样时点的往返，不是连续每帧模式认证，不扩大手动数值/增益范围，也不自动写入正常adapter资格。
完整掉电、裸SDK启动和采样节流没有单变量隔离，不能认定其中哪项修复了之前根因。

[脱敏JSON](../../../artifacts/x5-imx415-recovery-20261016/hardware-evidence.json)当前EE中性阶段`016a598c854f54c3`仍在执行、结果留空；尚未接受任何新EE候选。
采样EE脚本13项（含sampling）及原C helper 8项仅为软件准备；模式资格不替代EE数值响应、像素等价或画质验收。


### 2026-10-16 EE手动中性资格失败，原scope已恢复

EE中性阶段`016a598c854f54c3`已结束：398帧、7次ISP setter（AE/AWB冻结各1次、EE SDK失败1次、4模块恢复），
日志明确`stage=sdk_set code=-65545`，不是normalized比较失败；错误码的具体含义与根因未知。
AE/AWB/CPROC/EE的normalized原hash及完整scope hash恢复，AE/AWB双seed均返AUTO0，3张恢复新帧严格递增；
closed/nativeClosed、Sensor/RX完整恢复通过，pending为空。原始/冻结参考/恢复共9张PNG字节已核对。
journal SHA-256为`eb2acef61d0cfc05f95f0f53486cd35f6b69daf578b545d9cbbe6e64a8ba54f0`。
EE MANUAL资格仍false，未取得合格manual-neutral参考，也未执行任何新EE候选；配置恢复不等于像素或画质验收。
即使部分manual标量能与公开表范围对照，也不能据此认证整个请求；LUT/degamma的零值及读写domain差异均未证明是原因。

[脱敏JSON](../../../artifacts/x5-imx415-recovery-20261016/hardware-evidence.json)下一步仅记准备中的EE AUTO首ISO down槽64试验，尚未执行，64不是推荐值。
已归档的旧AUTO up首槽48→64曾观察current up47→63、down仍47，仅作为分方向排查线索，
不证明本boot down槽已响应。继续保持AUTO，不重试未取得资格的MANUAL；新结果须有独立回执及真实图像对比。


### 2026-10-16 EE AUTO down64有当前值响应，无可靠文字收益

`a798f93f9b7f0082`完成：560帧、8次ISP setter，原始/冻结参考/down64/冻结时恢复/全部恢复各3张，
15张实际PNG字节均核对。EE保持AUTO，首ISO表[up,down]从[48,48]到[48,64]，
current从[47,47]到[47,58]，恢复为[47,47]；首槽活动、插值权重及逐帧应用关系仍未认证。
root与独立图像复核均未见可靠文字笔画或可读内容提升，不接受down64；全图光照漂移不能归因EE。
4scope原hash及完整scope hash恢复、pending为空，closed/nativeClosed及原Sensor/RX验证通过。
journal SHA-256为`09ccc29cff02201dd68b89f1c77b62a0c01767f02dfce2de2297623cae9a3a4a`。
这证明本次AUTO down字段的配置/current响应，不能反推MANUAL已取得资格，也不能当作画质验收。

[脱敏JSON](../../../artifacts/x5-imx415-recovery-20261016/hardware-evidence.json)已记录该候选否决及原参数恢复；下一组AUTO [96,96]为独立有界试验
`915eb3fddcd4548c`进行中，结果留空，不预写成功或推荐值。两组候选不能因当前值变大就自动晋升best。


### 2026-10-16 EE AUTO both96同样否决，恢复默认

`915eb3fddcd4548c`完成：555帧、8次ISP setter，15张源PNG字节已核对。
EE AUTO首ISO表[48,48]→[96,96]，current[47,47]→[84,84]→恢复[47,47]；
root与独立图像复核均无可靠文字笔画/轮廓提升，纸面与蓝色标签也未见明确降噪，不保留该候选。
4scope原hash及完整scope hash恢复，closed/nativeClosed及Sensor/RX完整恢复通过、无pending。
journal SHA-256为`692fa91e48060f500bc75c587c2775f246c0d6519c63017e5e05620f4746ec73`。
EE继续保留原AUTO表[48,48]；MANUAL资格仍false，数值响应不升级为画质收益。

[脱敏JSON](../../../artifacts/x5-imx415-recovery-20261016/hardware-evidence.json)下一项仅在本地准备固定AE/AWB的CPROC contrast1.15、brightness-4对照，
尚无runId或执行结果；它不同于先前未锁AE/AWB的观测，仍不能预判有效。私有runtime R3仅准备并上传，尚未安装；
R2验证和本boot采样资格不能自动授予R3新的资格或代表插件已发布。


### 2026-10-16 新原SDK基线、固定AE/AWB的CPROC负结果及R3

只读基线`b4e1a52b9635767d`完成：207帧、0次ISP写入、7模块快照与3张PNG字节核对；
closed/nativeClosed及Sensor/RX完整恢复通过。config digest为`18e0f1b86bbfe25343d4f3cd366541568e07a79ab29f65af73fb3d1d8280eb6a`，
snapshot SHA-256为`00f106b2bd33e2f34770e65b529df1d3fb8b81f843e3397b9eb6a1b2264128d0`；
这是公开模块范围的可恢复基线，仍非optimized，也未认证active效果库完整字节身份。

固定AE/AWB的CPROC `d0ea6b88071831ce`完成552帧、8次ISP setter，15张源PNG字节均核对。
实际MANUAL contrast=1.149999976158142、brightness=-4，保留原saturation/hue，EE始终原AUTO。
root与独立复核认为既有文字对比稍强，但没有新增可分辨笔画，纸面颗粒增强，上方白区/全图输出clip扩大，
因此不接受为通用最佳配置；这些仅是NV12转PNG后的码值/观感，不能说Sensor RAW饱和或动态范围已测量。
4scope原hash及完整scope hash恢复、无pending，closed/nativeClosed及Sensor/RX完整恢复通过。
journal SHA-256为`d1649f3daf89732cd695b7efd06e252dc4f13ab942bf9678b5aafa167e9e7ed0`；候选已恢复原值，未交付最佳ISP。

R3现已实际安装为私有实验运行时，40文件/9依赖验证通过、cameraOpened=false；manifest SHA-256为
`ca4c938ec441615091a74f6ee1fee667a34db8a7ad3f782225c4283034eb318c`。它不复制历史图像、boot寄存器参考或模式资格回执，
不启服务或覆盖全局sensor库，不是生产插件发布；新路径仍需fresh原SDK采图与对应模式往返，安装不授予资格。
[脱敏JSON](../../../artifacts/x5-imx415-recovery-20261016/hardware-evidence.json)上述记录完成时，下一步为只读审计bare-start时序候选可行性；审计收口见下节，尚未执行新时序候选；
物理INCK仍未知、timingCorrectnessQualified=false，不宣称修好时钟。此前“CPROC仅准备/R3未安装”是历史时点，以上为后续实际终态。


### 2026-10-16 只读Sensor源码审计收口与下一步

[固定3.5.0初始化选择](https://github.com/D-Robotics/x5-libcam-sensor/blob/5cc4c711fe24263da2f87ee02e32c962f3c38034/imx415/imx415_utility.c)与[4lane表](https://github.com/D-Robotics/x5-libcam-sensor/blob/5cc4c711fe24263da2f87ee02e32c962f3c38034/imx415/inc/imx415_setting.h)只读审计完成：声明24MHz，按fps/config_index选择，未见37.125MHz完整normal-start入口。
该utility不消费sensor_clk/extra_mode/sensor_param来切换初始化表；旧19寄存器精确匹配不授予新profile启动资格。
81000和line/1.2不能单独判错或随意修改；源码不等于已安装DSO，实际时序/SHR/曝光单位仍未认证。

上述只读审计时仅做空namespace预检，/usr/include范围缺少6个私有/legacy头是当时状态，libserial有限.so搜索也不证明全盘缺失。
后续已补齐匹配SDK/header构建闭包，原版私有Sensor DSO编译及私有/实装DSO的typed metadata ABI核对通过；metadata预检未调sensor回调/attach/stream/ISP setter，不授予profile运行资格。
用户已答复不清楚PCB/晶振但授权继续有界试验，不再等待规格答复；物理INCK仍未知、timingCorrectnessQualified=false。
原SDK独立观测`cd053f7c90dd60e7`中，20.00172秒取得929个连续唯一缓冲帧；first-last主机/SDK跨度19.98477651/19.984795秒，928个ID步，交付间隔约46.43535/主机秒。
1224行逐帧样本及3张PNG字节核对通过；这确认本次ISP缓冲连续交付cadence，不是物理INCK/37.125MHz测量，也不替代后续候选的独立宿主原DSO恢复。
此前control `28bbed0875c2c5c0`的私有重建原库B与独立宿主Aafter均0帧、start-36/stop-37、PHY stop-state=0x0；nativeClosed=false、fullProfileRestored=false，当时启动恢复未通过。
任务进程组已退出且宿主原库哈希未变，只证明清理/文件边界，不能写成管线恢复成功。该control失败保持原记录，不复用“control已通过”；后续有界startup结果如下。[审计证据](../../../artifacts/x5-imx415-recovery-20261016/hardware-evidence.json)保留来源哈希与边界。


随后`b41c8662d573f4e2`在私有namespace以完整init候选完成首次startup/cadence观察：302个连续唯一measurement缓冲帧、301个ID步，SDK约30.000025/秒、主机约30.023338/秒，RX3564/settle0及43项停流寄存器核对通过。
随后独立宿主原DSO新进程取得466个连续唯一帧、465步，SDK约46.435297/秒、主机约46.469547/秒，RX2880/settle10及43项原寄存器、两子native close和父fullProfileRestored均通过；宿主原库哈希未改。
两份逐帧samples及6张PNG字节独立核对；0次ISP setter/外部手动寄存器写入，但候选init包含19项时序值和1项状态差异，不能说Sensor配置未改。
此前originalControlPassed仍false、sensorInitTableExecutedProven仍false；本次只授予有界startup/cadence观测和独立宿主恢复证据，物理INCK、SHR/曝光单位、完整timing正确性及画质仍未认证。
该次6帧为杯子/顶灯、无文字卡，不能与旧文字场景判清晰度；当时计划的后续稳定性试验结果见下文。


后续首轮稳定性试验`3259e4a367765ed1`中，候选与独立宿主原库均在`hbn_camera_attach_to_vin`返回-207，0帧，未进入计划的60秒measurement；两子nativeClosed=true、进程组已退出，但父fullProfileRestored=false，该轮原管线恢复未确认。
匹配SDK头将207定义为HB_CAM_I2C_WRITE_FAIL，内核记录camera_init_result失败；这与此前PHY start-36是不同阶段，尚不能据此认定线缆、供电或其它唯一根因。
第二轮不执行，R4未安装、备用PHY/stopcheck变体未启用；该时点下一步为只读I2C核查；后续attach-only及full恢复结果如下，不能以b41c历史成功覆盖失败。


原SDK attach/init-only `36bc6270d4e2b1f9`随后返回0，6项powered readback符合原表、nativeClosed=true，但streamStarted=false/fullProfileRestored=false，不属于开流或恢复。
独立fresh宿主full恢复`3a0a69178a135ae9`再次0帧、PHY/vflow start-36/stop-37，nativeClosed=false/fullProfileRestored=false，进程已退出、宿主5e原库未改；该次仍未恢复，错误阶段与之前attach-207分开。
本次真实SDK日志由`/usr/bin/logcat -d -v threadtime '*:V'`的默认buffer取得，`-b main`未含本次内容、旧`/usr/hobot/bin/logcat`路径不存在；筛选4个已知任务PID后388条ALOG，实际runtime gpio_num=1/gpio_pin351与DT信息吻合，不据此操作未证明翻译关系的sysfs429。
独立0623 native的严格编译/config gate及23项离线测试通过后，实机试验`dc29cfce9fa2e8ad`已失败：候选actual need0/start0/nocheck0，kernel确认LP11检查确实移至init，却仍以0x0超时、SDK−10、0帧，未到sensor_start；候选nativeClosed=true。随后独立原库actual 0/1/0在start阶段LP11失败（SDK−36、nativeClosed=false、0帧）。两进程组已退出，原参数0/1/0读回通过、无额外fallback写入，parameterRestored=true而fullProfileRestored=false。marks/kernel窗口SHA与子回执均已核对，不能把参数恢复当开流恢复。

最后两次有界诊断`f99a638f7fded5bc`与`77a74c98962b089d`采用同一私有Sensor152a/native2af2，actual need1/start1/nocheck0，typed配置ppi_pg0（非硬件status）。候选分别在60.005/60.028秒取得1801/1802个连续唯一缓冲帧，主机间隔速率30.000038/30.004201每秒、SDK29.999993–30.000010每秒；各轮0跳号/重复，独立kernel窗口均有实际check HS→entry HS且候选无LP11检查。原receipt的hsReceptionCheckExecutedProven/stopCompatibilityQualified=false保持原文，外侧kernel证据另记，HS仅证明clock lane。

每次候选组退出后均实际写need1→0并读回0/1/0，才启动fresh宿主原库；原库各10秒取得467/466帧（SDK约46.43526每秒、主机约46.55596/46.50661每秒，保留差异）。两轮各6张PNG/逐帧样本字节、43项原/候选停流寄存器、RX、native close、组退出、最终原参数及父fullProfileRestored均已核对。这是两次独立60秒观测及两次原库恢复，不能称连续120秒、长期/冷启动稳定、唯一根因修复或ISP画质成功。最新f99a画面下半部已有较大的Yahboom文字卡、上方仍有顶灯；本轮A/B未锁AE/AWB，不能判定ISP清晰度收益，也不再要求用户移动/调焦。物理INCK、SHR/曝光单位、RAW/标定与完整效果库身份仍未认证；不再继续盲试。R4-stopcompat私人备份已安装且只读validator通过：17复制+3生成文件、7项SDK依赖，manifest `248cb7fdf8440304b3471e63b592ffed4cc231bccf754e16ea3bafc896637ffe`；未加载DSO/激活相机、未建service/替换全局库，不继承旧模式/RAW/时钟/画质资格。安装后只读checkpoint确认原driver/tuning/libcam哈希不变、原参数0/1/0与有界等待保留、3个所查相机控制节点无owner PID。匹配此profile的新AE/AWB模式资格仅研究方案，尚无新setter。

## 2026-10-16 新boot c983的仅文件恢复与原SDK新基线

重启后boot已变为`c9831385-9d42-4783-a278-e32fa58de6a4`，旧临时目录消失；R4备份manifest仍为248cb7…7ffe。严格file-only rehydrate已核对176份payload、原/候选source-manifest的74/82项与9项SDK文件，未加载DSO/开相机/执行ABI/改参数/迁移旧资格；native Makefile仍依赖外部VP源码，不构成自足可重编译闭包。随后root另行在本boot重跑两份无callback纯ABI；确定性metadata hash相同不等于沿用旧运行资格。

新原SDK裸采图`d0a369ed91fb4d53`在本boot成功：760条逐帧样本中465条measurement、464连续ID步，主机/SDK间隔速率46.435446/46.435282每秒，3张新4K PNG字节核对；43项实际新寄存器、原RX、native close及parent reaped/group absent通过。原参数由boot初始0/0/0变为原SDK的0/1/0。本地新43项reference SHA为`e9b6b8d67d356038aa51846b36e5078cb3fb92e96340baece1c09a05d1307932`，该新基线记录完成时尚未上传，随后上传验证见下段；不使用旧boot参考。旧fe654的两次60秒candidate仅为历史，本boot新profile尚无startup/mode资格；43项离线mode测试通过但实机0setter。当前文字卡只剩下缘入镜，不请求用户移动/调焦，未取得ISP画质收益。

本boot模式试验`f6e8d70173a932b0`已在pre-ISP连续门禁失败，实机仍0setter、未建立CORE4原快照，模式资格未授予。候选304次get均return0/unique，但头部91…95→107缺11个ID；warm最后release至测量首次get-start有0.530258084秒无get空窗，跳点SDK跨0.4秒而主机仅0.029443375秒。root源码时序审计与该轨迹支持“warm后重型cv2/numpy准备造成旧队列积压”的受控解释，这是推断，不能认定Sensor漏帧。完整头样本保留，不放宽门禁；仅准备将重型import前移至start前、durable intent放到warm前的一次明确修复复测，尚无结果。

新43项参考已真实上传，并由本次manifest `ba4dd651759520eab9c9e159cedc3147fb43850c3cd12216a3410048a5d1e4ca`校验。独立host恢复取得470条measurement和3张新图，Sensor/RX、参数0/1/0、native close及两组退出通过；父fullProfileRestored=false、CORE4 pending保留，原因是pre-ISP门禁前无原快照，并非把0setter伪报为改过ISP。

## 2026-10-16 c983模式复测通过的严格边界

明确修复采样器准备顺序后，复测`3f26eac7d0a14b63`通过原严格门禁：301条measurement/300个连续ID步，主机/SDK间隔速率30.000251/30.000015每秒、比值1.00000787，保留完整头部样本。AE/AWB各做一次保留当前数值的AUTO→MANUAL→AUTO，共4次实际ISP setter（wrapper code0）；5个phase各6个≥0.5秒间隔样本、保持≥3秒。它是中性模式往返，不是0setter，也不是曝光/增益/白平衡数值调优。15张候选PNG、16份raw、journal与CORE4最终归一化原值恢复已核对，pending为空。

候选43项寄存器/RX/native close通过后，进程组退出、实际写need1→0并读回，另启宿主原库取得465条measurement/3张新图、43项原寄存器及close；父fullProfileRestored=true、两组退出。资格仅绑定当前boot c983、该私有runtime路径、native2af2/Sensor152a/RX3564/need1-start1-nocheck0及layout/scope；不同R4备份路径、重启和新binary不继承。MANUAL数值响应、EE MANUAL、RAW、物理INCK、完整效果库身份和最佳画质仍未通过。

f6e8失败/fullProfileRestored=false保留为反例；source-order修复与本次无缺口结果支持软件采样/积压解释，不证明物理时钟或Sensor漏帧原因。本次仍是稀疏模式观察而非每帧模式认证。

最后只读checkpoint（SHA `b8675b6b55c66f5664f64638bf59c99b430613595210a51edf51b2132a7ab1df`）确认原global三哈希/参数未变、无owner/两组退出、完整恢复关闭，无pending且未激活全局候选profile。当前交付为`current-30fps-core4-baseline-20261016.zip`（16项/13,714,449字节，SHA `4ae2eb976579035bfc09780e93a07779af0671e6d933071f4beb6decf3cbb10c`）：当前实验profile默认CORE4恢复基线，非最佳画质。旧7module包仅为历史。source2226修复版45项离线测试通过；独立C11/Werror typed normalizer复算16raw通过（审阅JSON SHA `92d42b6b60354f9744d3bea65ff242a49276cd47056ed234bc4534e21a4b1f3f`）。分别中性模式不证明同时AE+AWB冻结。原journal模块status残留manual_write_pending属于元数据瑕疵，保留原字节；restoreStatus verified/roundtrip、最终原值hash/parent pending[]/checkpoint决定最终状态。


## 2026-10-16 c983联合固定曝光与白平衡实机通过

随后独立协议`4dabf9c6a1804eea`完成AUTO/AUTO→AE MANUAL/AWB AUTO→两者MANUAL→先恢复AWB→再恢复AE，
共4次保留当前数值的mode setter（wrapper均0），未改变曝光、增益或白平衡数值。
5阶段各保持至少3秒、6次保留性采样及3张新4K PNG；两者同时MANUAL的3张图构成本次联合固定基线，
并非画质改善。各模块30次实际getter的最短间隔分别为0.502199375/0.502430834秒，包含跨阶段检查。

新开流前严格连续窗口取得301条measurement、300个连续ID步，主机/SDK间隔率29.999282/30.000006每秒；
SDK/主机时间比0.999975867，无重复或跳号。准备仍在start前完成，未删头部样本或放宽连续门禁。
15张候选图、16份raw及独立宿主恢复的3张图均归档；CORE4原值、43项寄存器/RX和native close通过。
两模块恢复共用固定60秒期限，本次用24.001秒；故障测试确认AWB恢复失败仍尝试AE，恢复不重复。
父进程按candidate组退出→need1清为0并读回→fresh宿主原库恢复执行；宿主465条measurement、43项原值及close通过。
最终checkpoint为无owner/两组消失、参数0/1/0与有界等待、全局库未变、无pending、完整恢复关闭。

父receipt SHA为`b239cca4dac661f581d24a7b87c8fbaf295f86b8e04deb58ab460c9d2130b204`，
journal为`d7781af9a26fac83018f8b36d076410796d6c948518f4c63531c33084b15d463`，
checkpoint为`bbfcbbc8409026c700655c4c47e83c403f57ac013430c564dfc5a4fa66ee4d07`。
联合资格仅绑定当前boot/同一私有runtime/native2af2/Sensor152a/RX3564、CORE4/layout及本次journal，
不能继承到备份路径、其他boot或产品adapter；MANUAL数值响应、EE MANUAL、RAW、物理INCK、active效果库身份和画质仍未认证。
新协议58项本机测试及独立审查通过；这是Codex监督工程证据，未发布为插件可执行原子或后台Agent Run。


## 2026-10-16 曝光数值预检与真实SDK量化读回

`efc2d3c5588340af`和`04732f9651cb4148`均为脚本自己的浮点模型预检拒绝：每轮实际只有4次模式setter、0次曝光数值setter，最终原配置恢复。
双浮点模型同时一致、附近9个离线格点可选等条件没有SDK实证，不能据它们断言SDK无法表示或拒绝曝光值；
它们只适合作为分析假设，不应代替真实typed字段、MANUAL状态、实际范围、受控写入及严格回读。

随后`0554f0638a534d3b`保留实际范围门禁，真实请求一次曝光值：SDK字段由0.020728396251797676请求到0.01658271625638008秒；
strict wrapper返回−5，实际日志阶段为`normalized_readback_compare`。
单次诊断getter返回0，实际SDK字段为0.01658024825155735秒，mode1、其余三个增益仍1。
该raw SHA为`b2ae1e875a68caa7c699240905a2d24666e6b29b820d7f6c20949e0e96359ebb`。
这是实际读回的量化现象，不是物理曝光时长标定，也不允许放宽原严格比较或将失败值认定为成功候选。

原MANUAL raw严格回滚成功（0.239秒），后续AUTO/CORE4和独立原驱动恢复均通过。
本轮真实6次setter为4次模式＋1次被严格比较拒绝的数值候选＋1次数值回滚；没有候选B图或画质收益。
父receipt SHA为`b9bb2f46c31a84d7ad9612e974eaf6c5bd03e0aca269df19beea968e8302fc5b`。
若下一轮用实际SDK返回值构造新候选，应另绑来源raw/版本/布局/模式，重新严格写入、采图和恢复；
这不等于继承失败候选的资格，不把该单个曝光值推广为其他场景或新Sensor的默认值。


## 2026-10-16 实际曝光读回值重新写入与 A/B/A 对照

`1e4722a9f32346fb`使用上轮失败诊断 getter 真正返回的 SDK 字段值，作为**新的一次候选**。开相机前绑定0554来源 parent/journal/raw哈希及相同boot、Sensor、native、layout；只复制该曝光标量到新 live 配置的4字节字段，其余字段保持。不是将失败回执改成成功，也不推导通用曝光步长。

本次 live SDK 曝光字段为`0.021037038415670395`，候选及严格回读为`0.01658024825155735`，实际比例`0.7881455518570902`；不是精确×0.8，更不代表已量到物理曝光秒数。候选写入和原手动 raw 回滚的 strict wrapper 都返回0，回滚耗时约0.334秒。实际共6次ISP写入：4次模式写入、1次曝光数值候选、1次原数值回滚。A1原手动、B候选、A2原手动各3张新4K图；B/A2各6组≥0.5秒间隔/≥3秒的CORE4采样，21张候选阶段图及独立原管线3张图字节均核对。

parent SHA`248bd5424d7bf4699c4a9811026c90b55ed79233165b4d80c2d0623499ac284d`、数值journal SHA`6b10ac15f72c8e50ea3c1d1375b0c18cb21f7329badd3fb77475ae557e10c04f`。原AE/AWB AUTO、CORE4、Sensor/RX、43项寄存器、native关闭、两进程组消失及need1→0后独立原管线恢复通过。最终只读checkpoint SHA`59048422684a278c53bb6a1d4c1bff47cdf8c3afff9c991c7034e194146f8612`核对原全局库哈希未变、参数0/1/0/notimeout0/wait3000、所查控制节点无owner。

图像审核：候选明显变暗，未见标题/标语多出可辨笔画；不接受为最佳画质配置。标语ROI的三帧显示灰度均值约172.311→153.473→171.730，仅是处理后8bit输出码值描述，不能当线性光量、RAW噪声/SNR、MTF或物理曝光标定。本次只通过该tuple下的一次SDK数值写入保持、A/B/A采图及恢复闭环；不授予物理INCK、SHR时序、RAW、EE MANUAL、长期稳定性或画质资格。脚本测试28项通过；知识进入插件源码不等于已发布可执行自动调参工具。


## 2026-10-16 RAW 传输诊断打通与顺序图像边界

默认原驱动路径的 `e5d880cb57494df6` 在 NV12 连续测量阶段先失败（−43），尚未调用 RAW：候选和独立原管线均没有取得完整恢复。0 setter、close、参数回读和进程退出不能代替功能恢复，原失败回执保持不变。
随后 `d4996410a4da4281` 在私有兼容 profile 下完成60秒/1801条measurement（主机间隔率约30.000208），再独立原管线取得465条measurement及3张新图，完整恢复。它支持该受控启动序列能恢复采集，不证明唯一故障根因、物理INCK或长期稳定。

`47aa5a1fbe754f0c` 使用从兼容 native 派生的只读 RAW 诊断库，重新实测10秒连续窗口：301帧、整窗出队率30.000142、首末帧主机间隔率30.000238。新二进制不继承旧模式/数值资格，本次0次ISP setter、0次手工Sensor寄存器写入。取得3份实际3840×2160 RAW10：各16,588,800字节、stride7680、16bit LE右对齐；实际format/layout/cache/唯一对齐及每次release均验证成功。

SDK `hbn_camera_get_sns_info` 三次仍返回−1。诊断输出保留Bayer未知，只允许四个无颜色标签的奇偶采样平面观察；没有猜排列、RAW回灌或标定。源驱动的 `BAYER_PATTERN_RGGB` 是CFA族，`BAYER_START_GB`/`BAYER_RGGB_START_GBRG` 是起点，两者合读为**驱动声明GBRG起始**，不能只看RGGB字符串认定左上是R，更不能把声明当实测物理Bayer认证。

三份RAW各比调用前最后NV12元数据新1帧，并与随后首条NV12的ID/SDK时间一致；保存PNG则晚67/65/66帧，约2.233332/2.166666/2.200000秒。故只能称顺序RAW与ISP观察，不能称同帧配对或用其作精密RAW↔ISP定量标定。实际局部可辨RAW文字，ISP有描边；奇偶平面各半水平/垂直采样、统一显示拉伸且编码不同，不据此宣布镜头根因或画质已改善。

独立原管线再次取得465条measurement、3张新4K PNG、43项原寄存器及close通过；候选/原管线共1361条metadata、3 RAW及6 PNG的实际字节、时钟/ID、私有bind来源、RX、恢复参数与组退出由两次本机独立审查核对。父receipt SHA `1a6d86e3f6bc03412b5e906baae42f4660e4bc5d6badbd18140c64f4b00e43c0`，只读终态checkpoint SHA `586fedd461f4406ad7336ad87d3466e99636203f2a4966bdedcd1d13225ccd14`：无owner、原全局三哈希未变、参数0/1/0/notimeout0/wait3000，完整恢复关闭。SIF size warning/vsize0也在本次成功启动中出现，单条同类日志不具故障特异性。

连续门禁还须防止“10秒窗口里只有两帧”：同时核对成功帧数/整个窗口时长、实际首尾覆盖与边界空窗，不能仅凭两帧间隔约30fps通过。新诊断9项本机测试含稀疏窗口及长首/尾空窗拒绝，未修改旧冻结脚本或旧回执。此项打通的是私有工程RAW传输诊断；不等于产品 `capture_raw/process_raw` 已支持未知Bayer，也不授予最佳ISP配置。


## 2026-10-16 最新边界：EE 减量尚未写入，当前 HS 启动失败

根据RAW局部与已有增锐负例，新准备一次私有EE AUTO首ISO系数对 `[48,48]→[32,32]`，目标是观察亮/暗侧描边是否降低。官方Tuning guide表3.17-2给出sharpGain[2]范围[0,1024]；此处32仅为本次私有响应候选，不是最佳preset，不开放产品中仍只读的字段，也不重试失败的EE MANUAL。真实SDK头编译的纯helper只计算两uint16的候选字节，未执行SDK回调；冻结的2af/152a采集库保持原样，协议包含fresh强10秒检查、当前AE/AWB联合固定、A/B/A、strict回读、EE原raw回滚及独立原管线。7项本机测试和独立预审通过。

实际 `9b3cbf2f82a948cc` 却在进入ISP之前失败：兼容候选与独立原配置均在Sensor start回调返回后，MIPI2高速接收检查等待约3.002秒，PHY_RX=0x0，VIN启动失败/SDK−36；均0帧、0图片、0 ISP setter，未取得候选32/32图像或响应结果。SDK停流−37使两个child `nativeClosed=false`；进程退出后内核设备释放/deinit/reset记录和所有权消失仍不能证明功能恢复。不要归因EE，也不要将早先47aa成功误作最新状态。

父receipt SHA `c6aff38665785cc00f442612b3bdddb3f96423dffe938229d018196a80a5a269` 的 `fullProfileRestored=false` 保留。最后只读checkpoint SHA `29726e35b298d91a860fa71302c2f614e98041249c22ea4040c7ce75414f9c02` 实查原全局三哈希、参数0/1/0/notimeout0/wait3000、无控制节点owner及两owned进程组消失；`streamRecovered=false`、32候选未应用、画质未验收。原47aa三份RAW成功仍属有效历史证据。

头文件的hbn_camera_reset描述stop→deinit→init→start；现有证据未证明它比本轮已执行的新进程生命周期增加独立供电/时钟恢复，当前也无有效旧handle。因此不因接口名称直接重试、跳过HS检查或扩展寄存器/时钟写入。Sensor start done仅是控制调用成功，必须以真实HS/有效新帧确认输出。继续调ISP前需要新的链路恢复证据，并分清模组输出与接收侧；0x0本身不能确定排线、供电或INCK中的唯一原因。


## 2026-10-16 新 boot c988：初始化 I²C 失败与显式清理取证

连接恢复后实查 boot 为 `c988b143-56b6-4558-a5e9-7351b1c2be42`，旧 `/tmp` 私有运行目录已消失。旧 c983 的成功、模式/数值资格及 43 项实机参考不能继承到新 boot；从本机存证恢复脚本、源码并重新编译，只恢复工程输入。历史 43 项值仅作为比较 criterion，本轮没有生成新的成功 reference。

新 boot 两次原配置尝试 `c27becf824f44e2d`、`a80fdd01ae034a5d` 均在 Sensor 初始化数组的第一条 `I²C 4@0x1a: 0x3000=0x01` 写入失败。实际 SDK −207 对应 `HB_CAM_I2C_WRITE_FAIL`，尚未进入 MIPI CSI 接收初始化，均 0 帧、0 图片、0 ISP setter。它与旧 boot 的“Sensor start 后 HS 等待失败/−36”是不同故障阶段，不能继续把最新阻塞笼统归为 MIPI 高速开流。设置 `CAM_LOGLEVEL=4`、`LOGLEVEL=4` 后，stdout 仍未给出 SDK 细节；实测通过 `logcat -d -t 800` 找到第二次实际 PID 6176 的初始化与 11 次 retry 记录。定位时须绑定本次 PID/时间和第一条失败操作，不把“增加日志级别”当作已经取得详细日志。

新的私有显式清理诊断实测记录 VIN/ISP close、camera destroy、flow destroy 和 memory close 调用，camera/memory 实际返回 0，资源 flags 由 127 清为 0，调用者 context 变为 NULL；另有内核 deinit 和无 owner 证据。这是当前失败路径的清理证据，不能代替新帧或完整功能恢复。VIN/ISP close 与 flow destroy 是 void API，不能伪造其成功返回码；flow destroy 日志另有两条 null node，保留原日志，不仅凭它认定节点 ownership 或重复释放。尚未进入接收初始化时，实际参数仍为 `need_stop_check=0/stop_check_instart=0/nocheck=0`，不为匹配旧 postcondition 预先改值。fresh runner v2 先保存 cycle 的主错误/SDK code、真实释放与帧事实，再把参数或 owner 等后置检查错误单列 `finalizationErrors`；后置参数不匹配不得覆盖原始 −207，也不得产生成功 reference 或 fullProfileRestored。

随后从板上实际官方源码编译独立 `vp_sensor_fixed_mipi_host` probe。按 board ID 302 跳过 CSI 1/3，按设备树在 CSI 0/I²C 6/reset GPIO 353 和 CSI 2/I²C 4/reset GPIO 351 做官方复位及芯片读取；两个接口的 `0x1a` 均未成功读取 chip ID，probe 返回 −1（进程退出码 255）。它会尝试 wakeup/standby 寄存器写入，不能标作全只读扫描；失败读取后日志中的 `0x0000` 也不能当成识别到的真实芯片 ID。该次未创建相机 context、未执行 ISP 写入；官方 reset/probe 的失败仍不确定排线、模组供电、器件状态或时钟中的唯一原因。

当前已询问现场模组供电与排线锁扣，等待实物确认；恢复链路后须重新取得本 boot 的真实新帧和参考，再继续 ISP 对照。本记录不宣称 ISP 调好、MIPI 无法修复、硬件损坏或物理 INCK 已确定，保留所有旧成功和新失败的各自证据边界。


## 2026-10-16 清理 ownership 更正：停止 v1，added 节点由 flow 释放

随后对本次实际安装的 `libvpf` 做二进制核验，得到比示例调用顺序更直接的 ownership 证据：`vnode_open` 初始引用为 0，`vflow_add_vnode` 增加引用，`vflow_destroy` 遍历节点时在旧引用为 1 的路径自行调用 `vnode_close`。因此，先显式关闭已 added 的 VIN/ISP 再销毁 flow 存在对已释放节点再次访问的风险；旧“销毁 flow 未必关闭 added 节点，所以先逐一 close”的推断撤回。上节 v1 的 flags 清零、context NULL、内核 deinit 和无 owner 仍是当时实际观察，不能作为该释放顺序安全的证明；v1 停止使用，不将它推广到插件。官方示例之间的不同顺序不能替代对本机 SDK 实现的核验，也不能笼统认为示例顺序均安全。

新的私有 v2 清理方案为：记录 stop 原始错误且继续清理，先销毁 flow，由 flow 释放已 added 的节点；仅对未 added 且仍由调用者持有的节点显式 close，再销毁 camera、关闭 memory。96 字节诊断 ABI 升为 v2，分别记录直接 node-close 调用与交给 flow 的 VIN/ISP 释放路径，不能把后者伪装成直接 close 调用或 void API 返回码。新版 helper、mock/消毒器测试及新实机运行须分别取证；旧 v1 的硬件回执不授予 v2 开流或 ISP 资格。用户随后已回报物理重插，下一次运行仍须读取实际 boot、核对原配置并取得新帧，不能沿用 c988 失败或旧成功作为当前状态。


## 2026-10-16 ABI v2 的本次实机边界：初始化失败退出已观察

随后实机 `4ec6c1537f7e44ab` 使用 fresh runner v3（SHA `a7403b007cfac50793f9e0a9bac996c2946ce0d98d88fdf555b6a2ef33a1d06d`）、原配置私有 native（SHA `fe54afe11829ae57d6ebbf073deeda9b9663b0d44b752c16b124b8e6eb2d4adf`）及 96 字节 ABI v2。boot 仍为 c988，用户回报检查重插不代表已经重启。Sensor attach/init 仍返回 −207，0 帧、0 ISP setter；主错误保留 `camera_stream_start_failed/−207`，实际参数 0/0/0 的后置不匹配另记 `finalizationErrors`，未覆盖主错误。未生成新成功 reference，`streamObservedAndReleased=false`、`fullProfileRestored=false`。

本次清理实际返回 0、context NULL、flags 127→0；VIN/ISP 直接 close 计数均 0，`flow_owned_vin_released/flow_owned_isp_released` 均 1，flow destroy、camera destroy、memory close 均被调用，camera/memory 实际 code 均 0。日志有内核关闭记录，owned 进程组消失、无 owner，未出现 v1 的 `vnode is null`。flow-owned 两标记只记录 void destroy 返回后本地 ownership 清除，不伪造 SDK 成功返回码。本次因初始化先失败，`flow_stop_called=0`；因此它只验到该初始化失败退出路径，**没有验到 stop −37 后继续清理的实机恢复，也没有验到新流、连续采图或 ISP 改善**。只读终态 checkpoint SHA `291da3612e26e9ea6165f2a9aef7fc67b6bf25b2c505b595468dcbe67a80dc43`。私有 helper 的实机观察和正式 native 改动回归、插件发布及运行时能力须分别判断。


## 2026-10-16 后续恢复：本 boot 已重新出图和完成模式回环

本节更新当前状态，不删除上节初始化 −207 的失败事实。`1a099e07387d485a` 以 ABI v2、原 Sensor/原 native 新采465个连续唯一帧（实际10.01379秒，约46.43596次dequeue/秒），43项停流寄存器、新PNG和owned close通过。随后`9752644c1dcb43ad`的私有30fps配置取得301个连续唯一帧（10.03339秒，约29.99982次/秒），退出后独立宿主原配置再次出图并关闭；全局Sensor和效果库未被替换。这些是当前boot的新采流证据，不是物理INCK认证或长期稳定承诺。

I²C恢复过程中，实际已知0x3000指针读取在临时power/control=on时成功；随后auto→on→auto三阶段均成功，最后恢复auto。第一组缺少紧邻的on前失败读取，因此不能认定runtime PM就是−207根因，也不能把永久禁止休眠写成修复方案。控制器空闲suspended不等于通信故障；GPIO352属于GPU供电使能，不能当相机电源操作。

当前boot模式回环`aa4c6df809324f3a`已完成：新30fps门禁后，AE和AWB分别执行当前数值AUTO→MANUAL→AUTO，共4次严格setter，各阶段至少3秒/6次间隔采样，共15张模式PNG；CORE4原始快照、raw回读、图像字节及自动模式恢复经离线复核通过，随后独立原配置新采图和owned退出通过。绑定实际native e1202f…、Sensor152a27…、layout4443c3…及本次journal，不继承旧boot模式资格。前一试验08455d…在快照配置缺sdkVersion时停止，实际0 setter，独立原配置恢复通过；该失败保留。新包装器必须在开流前核对snapshot必需的sensorConfig、sdkVersion、csiPort、cameraMode和stateDir。

以上尚不意味着ISP画质改善。EE数值试验仍须新的固定AE/AWB同场景A1/B/A2、实际写入回读、恢复和图像评价；模式可切换不授予任意数值范围、EE MANUAL、Bayer RAW或生产插件发布资格。私有研究脚本没有自动变成已部署的MCP原子能力。


## 2026-10-16 当前boot的EE减量实机对照

`33a3a1759be74d35` 基于新模式回环实际证据执行joint AE/AWB当前值冻结及EE AUTO首ISO pair48/48→32/32→48/48，共6次setter（4模式+2EE）。current上下沿47/47→31/31→47/47，六次间隔采样和严格CORE4回读均通过；24张流程PNG及独立原配置3张PNG字节核对，原配置重新出图、43项寄存器、owned退出及终态无owner/原文件和参数恢复通过。不能把这次普通关闭路径成功提升为stop−37故障恢复实测。

实际A1/B/A2文字局部未看到可靠新增可辨笔画，雾感和蓝紫色偏仍在，候选已恢复，不作为最佳配置。局部码值和梯度变化仅是processed PNG观测；不当作RAW噪声、MTF或色彩标定。已明确区分“参数写入响应已验证”和“画质未接受”，不因回读31就认定优化成功。完整效果库活动字节身份、物理INCK、曝光时序及当前RAW完整解释仍未认证；研究协议未自动发布为产品原子。


## 2026-10-16 后续取景变化：白平衡数值候选未执行

在确认原图纸面B/G约1.12–1.14后，准备了仅手动B gain减0.25的私有响应试验，单步相对变化最多20%，不把它称为SDK范围或AWB标定。9项本机字节/边界/错误及回滚测试通过。实际`9d3d5022028547f4`的新图已是偏红天花板与直射灯管，文字卡消失；当前图像条件检查阻止了数值setter。因此该轮实际是4次中性AE/AWB模式setter、0次蓝增益setter，不记为白平衡候选画质失败或数值响应通过。

本轮CORE4原值回读、自动模式和新恢复帧通过，随后独立原profile新采图、关闭及终态无owner/原参数0/1/0通过；保持原配置。已请求恢复文字卡或指定新固定目标，没有再请求调焦/断电。新准备的文字卡图像匹配已离线验证：3张历史真实卡面图813–869个几何inlier，当前天花板图被拒绝。旧图只作视觉锚点，不能当新基线；匹配helper尚未接入板端运行或生产原子。下一次应在任何中性模式setter之前先检查当前目标，再按新图判断偏色方向，不能沿用“上一轮偏蓝”对当前偏红场景执行减蓝。

## 2026-10-16 最终现场WB选择与复现边界

文字目标恢复后，完成只减蓝、红蓝平衡、微调三轮A/B/A；当前办公室最佳选定WB gain R/Gr/Gb/B为1.9091796875/1.0498046875/1.0498046875/2.3720703125，AE AUTO，其他模块保持原配置。该数值不是通用IMX415出厂推荐。两次新进程重载`d2e77d49b4334ab6`、`6b0d64bea9784377`均严格回读、15秒最佳态观察、实际SDK导出和新图通过，随后恢复原配置并独立原驱动重新出图/关闭。最终纸面B/G约1.16–1.18→1.02，蓝偏降低；文字未见可靠细节提升，光晕仍在。未做多光源色卡、物理INCK/曝光或Bayer RAW认证。

可复用方法是持续单消费者FramePump，取新帧复制给保存/分析线程，控制与取帧复用实际ctx互斥，退出先join再native关闭；几何目标匹配替代固定位置模板，重图像分析不能堵取帧。639实机2908帧/24图、无pump错误，已观察最大取帧间隙约50ms；旧同线程写PNG有秒级间隙及−43，不能外推唯一根因。fine轮即时原驱动恢复init−207的原回执保留，后续独立恢复4aad通过。预设、实际SDK快照、原图与恢复证据分别保存，协议qualityAccepted=false不改写成平台模型验收。当前私有重放只做加载观察后恢复关闭，不常驻、不全局覆盖、不自动开机生效；新boot和新光源需新资格及基线。知识沉淀不等于生产原子已发布。

## 2026-10-16 系统调试覆盖范围与终态

此前“仅白平衡配置完成”不能关闭用户新增的曝光/降噪/锐化完整目标。后续11轮完整实机对照覆盖AE36/42/48/54/60、空间NR有效ISO全3分量0.5/1/1.125/1.25/1.5、时域NR96/128、EE32/48/80及CP contrast1/1.05/1.10；246新PNG哈希核对，2失败尝试独立保留。组合77d57a8a7bdd4fd5、重放5b8fadf22ba54b41均新进程实际加载、15秒/6回读、新图、实际SDK导出、恢复和独立原驱动重新出图通过。

当前现场选择AE AUTO/FIX target54、NR2D全有效档sigma×1.25、CP MANUAL contrast1.05、原WB，保留原EE和3DNR；这不是新型号通用预设。纸卡曝光/对比更合适，文字模糊和光晕仍在，局部码值波动/灯区截断有取舍，不声称SNR、MTF或全区域降噪提升。CORE4快照与额外NR属性范围明确，未假造完整厂商tuning。结束恢复原默认、无owner，独立配置存档不等于开机启用。

复用[系统方法及持续采流源码](../../../../plugins/rdk-camera-workshop/skills/rdk-camera-workshop/references/systematic-isp-search.md)：每模块实际descriptor决定offset；候选临时失败仍可能已写，finally尝试全部恢复，最终全scope回读；单项双向粗调、局部细调、组合A/B/A和独立重载后才按完整目标验收。3DNR128上限截成原字节需标no-op。纯helper4测试、组合故障恢复7测试通过不代表平台已注册或生产发布该能力。
