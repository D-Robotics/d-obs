# CCM/AWB 平台、安装插件与真实 SDK 功能验收

后续：[CCM 非格点精度与灰轴保持复验](ccm-precision-validation-2026-11-02.md)已补齐源1/256到SDK1/128的编码，并通过安装桥和实际像素对照；现场画质仍未验收。

2026-11-02。**CCM 和两组 AWB 已经由已安装插件桥→实际平台任务→真实 SDK 应用→同 RAW 对照→完整恢复通过。**
素材明确为合成图和合成灰场，没有真实色卡／灰卡，不授予现场画质或完整平台交付资格。
接续 [DPCC/源 LSC 功能链](dpcc-pipeline-lsc-validation-2026-11-02.md)；证据位于
[ccm-awb-functional-20261102](../.codex/artifacts/ccm-awb-functional-20261102/)。

## 本轮实际修复的三个集成问题

1. **CCM 模式绑定错误。** 旧诊断使用 configMode=1，手动矩阵可以缓存并严格读回，但同 RAW 输出与单位矩阵
   完全一致。匹配的设备库明确把 wire0 映射为 engine MANUAL1，wire1 映射为 AUTO2；算法库的 SetConfigure
   保存配置，MANUAL 模式才应用该配置。已用 REA 保存实际 libvpf/device/engine/libccm 的完整反编译证据，
   再通过实际图像对照验证 configMode=0。没有修改 SDK getter、比较规范化或放宽容差。
2. **AWB 相对增益不能直接下发。** 第二光源的红增益约0.857，匹配 SDK 手动范围为1..3.996，
   setter 返回−65545。新私有 gainNormalization 声明显式共同倍率 max(1,1/min(R,G,B))，保持通道比例后
   再执行已资格的 Q10 floor 编码。超范围写前拒绝，不逐通道截断；共同倍率可能提高亮度，回执明确保留
   commonExposureScale 与 brightnessVerification=unverified。
3. **平台 registry 漏注册接口。** 实际板端诊断 probe 已声明 CCM/AWB/LSC，实际平台仍显示
   matching_calibration_adapter_required。私有设备 registry 原先没有 calibration_apply；现在仅给正确身份、
   已实现该接口的 native adapter 补注册。备份和前后哈希保留，其他 adapter 不变。普通板端配置绑定仍为空，
   逐项探测仍禁用应用；注册接口不等于配置真实标定或开放任意 SDK 写入。

## 产品侧保护和用户前提

- 可选 processingProfile 绑定真实 SDK 的 WB/LSC/开关/偏移处理状态；大数组使用准确 count 和数组哈希。
  必须同时匹配输入域与 SDK 身份，未知字段、错误条件和外部状态变化在标定 setter 前拒绝，不自动切换来迁就输入。
- CCM 的 modeProfile=x5-hbn-ccm-manual-zero-v1 绑定实际 device/engine/CCM 算法库，
  强制匹配的 field/module/configMode0；不能将其他模块的 MANUAL1 直接用于 CCM。
- AWB 的显式共同倍率编码依赖同版本输入、SDK、处理状态及 Q10 身份，输出保留源增益、共同倍率、
  编码前增益、最终 SDK 字段和亮度未验收状态。原始源结果未改写，SDK 严格回读保持原样。
- apply-plan、网页提示及 MCP 大回执保留手动模式、固定 WB/LSC 条件、编码倍率及曝光/截断复验要求，
  不只保留整条 SDK 回执哈希。源码／安装副本／真实 SDK／原生宿主仍按各自证据范围报告。

## 实际平台源计算

实验 d94b9661-da56-4a5a-b099-2f7208f697a9，实际账号拥有的素材、测量制品及任务均留在服务中，
没有把手工诊断桩称为模型或源引擎结果。

| 项目 | 实际结果 |
|---|---|
| 源引擎 | 冻结 ISPStudio，源码身份 a3d43afebd2f1d76388f1ccae72e1e3d1c9bf8abd9d9bdec85eadf6158535687 |
| CCM 任务 | 55cb6256-86f8-4d66-b106-5500ebf87239，ccm_exact.calibrate_ccm |
| CCM 输入 | 3840×2160 RAW10 GBRG 合成24色块，BLC50／LSC单位／WB单位的声明线性域；18训练＋6留出 |
| CCM 输出 | 非对称矩阵，行向量约 [1.125,−0.0625,−0.0625]、[−0.03125,1.09375,−0.0625]、[−0.0625,−0.03125,1.09375] |
| 拟合／留出 | 独立留出 RMSE≈3.60e−17，仅是已知合成线性参考，不是实际色卡 ΔE |
| AWB 任务 | 217f29f4-4af7-4908-981f-923d367f1c02，source_port.awb.grey_patch_stats |
| AWB 输入 | 两光源标签各三帧合成 RAW 灰场，明确 ROI／黑电平50／输入哈希；没有实际光源测量 |

CCM 输出身份：8cfa08daf68929270bfdc41d17b0000c93ef71acde6b4e3118c00a590ca0a4b3。
AWB 输出身份：fe3df7baf3a6c0fad13604a9649c1519d6b9aa881494fb0854ca3dc918e7a869。
SDK 直接按这些账号任务的 taskId 读取完整源结果，未使用模型摘要作为系数。

## 安装桥与真实 SDK 对照

独占诊断 Camera 复用产品 create_server 的真实鉴权／上下文／锁／HTTP 处理器。
已安装 stdio bridge 依次做 probe→readiness/apply-plan→tuning_get→calibration_apply；
任务、源输出与真实 SDK 回执独立关联。ready/done 握手结束后关闭自己的 HTTP server，再执行 RAW 对照。
每阶段保存完整原始、失败日志、恢复新帧、关闭及正常 sunrise daemon 重启证据，正式配置字节不变。
这不是 Qoder 原生 Agent 认证或工具调用通过。

| 最终阶段 | SDK 同 RAW 功能结果 | 原始恢复 |
|---|---|---|
| CCM run4 | 正确参考 MSE=0.041667；转置参考 MSE=2.458333；最大色块均值差1码 | 完整回读＋新帧＋关闭通过 |
| AWB D65 run2 | 与独立编码增益 RAW 参考全输出字节一致；UV 均值128/128 | 同上 |
| AWB A run3 | 共同倍率约7/6；与独立参考全输出字节一致；UV 均值128/128 | 同上 |

全部 A1/A2 完整输出字节相同，源候选输出不同于 A1。CCM 原门限为最大色块均值差≤2码，
正确参考 MSE 小于转置的0.25倍；AWB 原门限为参考差≤2码、灰场 UV 偏离128≤2码。
没有改输入或降低门限获得通过。8次真实 RAW 布局/范围/时间戳回归通过；不据此授予物理 CFA 或 VIN getter 资格。

| 光源标签 | 源 R/G/B | 实际 SDK R/G/B | 共同倍率 |
|---|---|---|---:|
| synthetic-D65 | 1.5075377 / 1 / 1.9867550 | 1.5068359375 / 1.0 / 1.986328125 | 1 |
| synthetic-A | 0.8571429 / 1 / 1.3636364 | 1.0 / 1.166015625 / 1.5908203125 | 1.1666667 |

三个实际平台设备 Run：d8b55b03-53f3-4dcc-a7e1-3c4d65491c0c、96bf9b2c-3d24-4007-843c-2246c8fcc999、
79646b69-452c-45f7-977c-b3970c7a0574。最终包装器 SHA256：e3257092653bc1a85034caea53dfc5a58e21b64e8a8463e6a47a29d71a268104。
Camera 仍为 48004c0204cdfcd92b3c5615768ac4d4a06e3a3a38168a76604a40fc34466558，核心 native 仍为 3f6ec72006d283154a2f0a5fb7a8a24993c014ad051e6331edfbaeda9e824f6d。

## 保留的失败及复验

- CCM run1：AUTO 缓存系数，同 RAW 无响应；完整恢复通过。
- CCM run3：安装桥确认 registry 缺接口，未进入标定应用；诊断原始恢复通过。
- AWB A run1：小于1的源相对增益被真实 SDK 拒绝；失败和恢复各自保留。
- 正常使用首轮脚本：严格恢复哈希53a1…成功，新读取仅 snapshotId 变化，脚本错误要求新哈希仍相同。保持生产恢复语义，改为独立核对新快照全部参数，失败原记录保留。
- 工作台首轮471通过／1失败：文件加载测试只等8次 setImmediate，未证明 WebCrypto 异步完成。
  改为等待实际请求／错误反馈的有界条件后，完整472项、零跳过通过，没有增加生产写入重试。

最终软件检查：ISP及安装副本各95项、工作台472项（含真实源引擎，零跳过）、页面与投影122项、打包12项，
类型检查通过。插件75个源码哈希逐项核对、保留旧副本，仅更新本轮代码和说明；无生产发布或跨会话提交。
本地服务现有19个实验保留，其中新增1个本轮源计算验收实验，匿名仍403。

## 普通配置终态

更新后，平台按同一身份恢复历史原始版本，严格 readbackHash 为
53a1c1a209759db6a1fa315cea7dd1798928cbbda16f47d0eaa90dd0963b923a。
后续新快照仅身份 ID 改变，全部 ISP 参数一致。两张普通场景实际采图、停止/重开/再次采图/停止通过，
最终 streaming=false、cleanupRequired=false、writeOutcome=idle。安装桥再次探测50工具，
四项标定绑定均为空且 readiness 使用同一个最新 probeRunId 显示 saved_sdk_binding_missing。
诊断绑定没有启用到普通配置，没有将当前天花板场景用作标定材料。

## 仍未完成的最终目标

合格暗场、均匀平场和独立照度、灰卡／色卡的现场标定与画质验收仍无材料；VIN getter 的 SDK stub
及物理 RAW 资格没有解决，真实 AI 画质调优与 Qoder 原生 Agent 的认证/工具调用仍未通过，
本轮 CCM 使用定点可表示的已知矩阵，任意非格点系数的硬件量化规则仍待独立资格；全部平台模块、物理拔插／板卡重启及长期稳定性也未由本轮证明。没有改代理或绕过待确认设置。
已证明的是这三个真实集成缺口的修复与合成输入功能链，不能宣布整个平台最终交付完成。
