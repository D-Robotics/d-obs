# Workshop 2：RAW SDK 回读缺口与复验要求

**2026-10-29 更新**：保留以下原始缺口和失败记录。当前精确绑定的 X5／IMX415 SDK 组合已通过独立功能资格、正式插件无注入 RAW 采集、同 RAW 离线 ISP 回放及原始配置恢复。VIN getter 依然不可用；新的功能资格不冒充配置读回。详见 [正式插件复验记录](camera-plugin-repair-2026-10-28.md#10-月-29-日正式插件同-raw-回放已通过)。其它版本、物理 CFA 标定和画质验收仍未自动放行。

2026-10-21。用于提供给相机 SDK／驱动维护者核查；尚未发送给外部人员。

当前一套 RDK X5、Sony IMX415、RDKOS 3.5.0，登记的多媒体环境为 `multimedia3.0.5-dev3.0.4`。使用的是已单独记录的相机模式和驱动配置，不能直接外推到其他镜像或模组。

## 当前卡在哪里

正式 RAW 路径需要独立读取当前 VIN 配置。`hbn_vnode_get_attr` 返回 0，但本轮所需的 CIM 配置字段没有得到可信回读。资格检查因此返回 `raw_profile_native_readback_mismatch`，相机插件保持正式 RAW 不可用。

需要确认的字段为：

| 字段 | 当前资格路径要求 |
| --- | --- |
| `cim_attr.func.enable_frame_id` | 0，确认没有把帧号注入像素 |
| `cim_attr.func.time_stamp_en` | 1 |
| `cim_attr.mipi_rx` | 与当前实际管线的接收端口一致 |
| `cim_attr.func.time_stamp_mode` | `TS_IPI_VSYNC` |
| `cim_attr.func.ts_src` | 1 |

不能以 API 返回 0 判断结构已被填入。诊断中还有输出结构其他部分变化、所需 CIM 字段仍缺少可信值的情况，整个结构的 `memcmp` 结果也不能单独证明这五项配置。

对本轮留存的 `vs_sif_nat.ko` 做只读分析，发现对应 CIM get-attr 路径没有提供所需的属性填充。缓存帧号、时间戳和状态查询也没有补齐这些配置读回。该模块 SHA256 为 `cf966d62e8040ad3bad04f7a7d57afa794a7697682956ae7ce5bdb8920250e39`；分析范围限于此文件，不据此认定所有 SDK 版本都有相同行为。

## 已有证据与边界

- 诊断路径曾取得三张 RAW10、unpacked16le、GBRG、3840×2160 的实际字节，每张 16588800 字节，SDK 时间戳推进，帧号为 0。它们是诊断采样，未获得正式 RAW 资格。
- 正式资格失败的试验未执行 RAW 采集调用，保留真实失败记录。
- NV12／PNG／JPEG 出图、Gamma 调整和 BPU 示例的验证不能替代 RAW 配置回读。
- 未关闭资格保护、未把返回值改成成功、未通过复制旧图补齐现场证据。

## 需要补齐的材料

1. 与当前镜像、内核和相机模组配套的 SDK／驱动二进制或源码，含头文件、ABI、版本／提交号与校验值。
2. 说明上述五项配置的受支持读取方式；若当前 get-attr 不支持，提供独立的实际状态查询接口及含义，不能只返回最后一次传入的配置副本。
3. 提供该接口在当前 X5＋IMX415 配置下的最小示例，说明 RAW 布局、时间戳来源、帧号和嵌入数据的处理。

已有 `sensor_adapter_workflow` 资料包主要是流程资料，未包含这项缺失的 SDK 实现。训练 GPU 与数据集待定属于另一条工作线。

## 收到材料后的复验

先固定版本和原驱动校验值，在独占设备与可恢复环境中构建；用真实 getter 核对配置，再取多张 RAW 并校验布局、字节数、哈希和 SDK 新帧证据。RAW 与显示图只有取得同帧关联证据时才标成配对。随后验证正常 ISP 出图、恢复、停止、重新开流及资源释放，最后在实际 Studio 候选包中重新执行 RAW 指令卡并更新手册。

当前保护实现见 [x5_camera_backend.c](/Users/d-robotics/Desktop/超级智能体/d-obs/tools/vision-x5-native/x5_camera_backend.c:332)，整体状态见[单组修复与复核记录](workshop2-repair-validation-2026-10-20.md)。

## 2026-10-28：替代状态路径的实机调查

使用新增诊断源码 `tools/vision-x5-native/diagnostics/inspect_raw_state.c`，在同一板卡上独占执行普通管线 → 关闭帧号注入的 RAW 配置 → 普通管线，每段读取 8 个 SDK VIN 缓冲区，并正常 stop/close。结束后恢复原 sunrise daemon，通过原 Qoder MCP 重新启动预览和读取参数。

- 普通管线的 SDK frameId 与首个 16 位字都从 1 递增到 8；关闭注入的配置中，frameId 为 0，首字为实际非零图像码值（322、324、259 等），时间戳持续推进。此结果支持该配置能取得未显示帧号覆盖的诊断 RAW，不能说硬件无法采 RAW。
- 三段均为 3840×2160、stride=7680；诊断没有输出正式 RAW 资产或画质结论。只查看首几个字不能替代完整像素、布局、来源和回放验证。
- VIN getter 虽返回 0，五个必需字段仍为初始化的 `0xa5a5a5a5`，证实这些字段没有得到实际填充。
- 根据当前匹配驱动分析，以只读方式映射 SIF2 的 `0x18c/0x190/0x1bc`；开流时两种配置都读到 `1/0/65`。这些值没有区分注入开关，因此**不能把其中某一位直接当作注入状态证明**。诊断没有写 MMIO 寄存器。
- 驱动 `sif_handle_frame_start` 的独立分析表明 SDK frameId 是否赋值受驱动状态控制；它与硬件寄存器的含义不能简单等同。SDK 时间戳的具体来源也应沿真实驱动路径核查。

完整脱敏[运行回执](../.codex/artifacts/camera-repair-20261028/raw-state-diagnostic.json)与[驱动帧信息分析](../.codex/artifacts/camera-repair-20261028/codex-sif-frame-evidence.json)已留存。下一步应调查可验证的功能资格路径或实际状态查询；匹配源码／修复 SDK 是可能的路径，并非已经证明的唯一解。当前正式资格没有放宽，RAW 回放和同 RAW 比较仍未通过。

随后已用当前 SDK 配套 `isp_feedback` 的独立离线图，将同一份诊断实采 RAW 两次提交板端 ISP，均取得严格匹配提交帧号/timeval 的 4K NV12，释放成功；按匹配 IMX415 源码和二进制声明修正离线 Bayer start=2、pattern=0 后，严重紫色异常也消除。该结果证实替换 SDK 不是继续适配的前置条件。当前插件回放错误地依赖另一个空实现 `hbn_vflow_unbind_vnode`，需要改用正确的离线生命周期；这些独立诊断尚未接成正式平台 RAW 准入和回放闭环，自动算法状态、效果库/参数迁移与画质也未验收。详见[本轮后续修复记录](camera-plugin-repair-2026-10-28.md)。
