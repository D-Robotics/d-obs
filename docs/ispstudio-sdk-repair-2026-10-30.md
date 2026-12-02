# ISPStudio 接入后的 X5 SDK 功能修复

日期：2026-10-30。本记录是工程功能验证，**不是四项真实标定或画质验收通过，不构成交付／发布**。

## 已定位与修复

故障不全在插件。当前 SDK 的 `hbn_isp_get_module_control` 请求没有初始化版本选择器和 payload，成功返回可能带无效 module mask。实际 libvpf 的反汇编、SDK 类型头和独立双哨兵请求相互印证；不是已证实的指针宽度／ABI 错配。

新增显式 `MODULE_CONTROL_GETTER=initialized-v0` 构建，以 SDK 消息 API 发出初始化的 V0 请求；逐次检查状态、消息尺寸、V0、14位有效范围及两次不同哨兵结果一致。默认构建保留原 getter，不向其他 SDK 自动推广。没有放宽严格回读比较或把未知位静默清零。

AWB 的另一处问题在适配层：该 SDK 对正 float32 增益执行 Q10 向下取整。未对齐的请求确实改变了硬件值，但严格 wrapper 返回 `-5`，这类试验保留为失败／拒绝，未改写成通过。新增可信、SDK 版本及实际 libvpf SHA256 绑定的 `gainQuantization` 配置，标定映射先编码到格点，再下发并独立严格回读；保留请求值和编码值。

| 身份 | SHA256 |
|---|---|
| 实测 libvpf.so.1 | `bce0b6195ec13f3f144511aaaaa8479e2bed9375a03b7e73373fbbb03054bae9` |
| initialized-v0 原生构建 | `47dcb1e69aa6cdfc07a6fdd849a05d6aa3018e9eec3044af37b7f0a4723050da` |
| 试验前归档原始完整配置 | `53a1c1a209759db6a1fa315cea7dd1798928cbbda16f47d0eaa90dd0963b923a` |

匹配现场：RDK X5／IMX415，RDKOS3.5.0、multimedia3.0.5-dev3.0.4、4 lane／host2。模式名称中的30fps未经本轮物理时序认证。RAW CFA 为哈希绑定驱动声明的 GBRG，物理 CFA 校准未验证。

## 实际运行结果

证据位于 [.codex/artifacts/ispstudio-sdk-qualification-20261030](../.codex/artifacts/ispstudio-sdk-qualification-20261030/)。

- 独占 SDK 最终 run6 返回0：9组 AWB 量化观察、1组对齐后的实际请求、LSC 4356系数小幅变化、CCM 首系数变化；各次都有独立 getter、新帧和模块恢复。未对齐 AWB 的 `-5` 按拒绝保留。全配置 normalized bytes 与独占试验开始一致，关闭成功。
- 同一新构建采集8帧真实3840×2160 RAW10，16588800字节／帧，右对齐 unpacked16le；SDK 时间戳递增，所有码值均在0..1023。实际最低60或61，最高1023。普通天花板／灯具场景，不是暗场或平场。
- 正常平台调用再次完成 probe、预览启动、指定历史原始配置恢复、真实 RAW 采集、PNG留样、停止后复开和再次PNG留样。RAW 样本 `f9ed1ceb-72ee-4550-b669-f00ddea91381`，SHA256 `9f8e58ef666355b4e0fa1b2f44b561a287c8c5dc31369ba2e57525dfd2032ee3`。
- 通过平台切换手动曝光／白平衡，保存实际基线，采集另一个普通场景 RAW `950b4300-3edd-42d1-a225-40226f1244b5`，`process_raw` 返回真实 ISP 图像 `f895ee94-9915-4d7b-9903-c59f1248c074`。finally 清理后显式恢复试验前完整配置，哈希一致。没有生成假标定任务或把回放图当标定改善。
- 正常 daemon 以原 sunrise 账号恢复运行，使用持久私有正式配置及新 native 文件，旧配置和 Python 源码留有私有备份；不依赖临时配置启动。当前 calibrationBindings 仍未开放，避免将功能试写资格扩大成真实标定资格。

VIN 属性 getter 的原厂空实现没有被修好：RAW 通过先前已取得的哈希绑定功能 profile 与每帧约束取得**功能采集资格**，证据明确保留 `vinConfigurationReadback: unavailable_qualified_stub`。不能把真实 RAW 采到解释为 VIN 属性 getter 已正常或物理 CFA 通过。

## 恢复日志修复

旧 getter 曾将无效 `module.u32Key=64897354` 写入 durable original。只恢复现场当前值不能消除这个错误原始引用；daemon 退出还可能再次尝试错误回滚。

本轮保留了完整旧私有日志及其哈希。独占恢复程序绑定上述 native／libvpf／试验前原始配置哈希，核对确为本次错误 mask，验证归档快照后，把用户明确指定的试验前配置作为 pending 恢复目标，再走原有 library apply、独立完整读回和新帧检查。只有成功后才写 restored；失败不会清掉未确认状态。没有给通用服务增加“接受当前值为原始值”的分支。

`original-reference-recovery-report.json` 记录完整恢复，pipeline关闭成功，durable outcome 为 restored。后续正常平台恢复也确认哈希一致；最终 probe 为 streaming=true、cleanupRequired=false、writeOutcome=idle、lastWrite.outcome=restored。

## 软件验证和仍缺的资格

最终 Python ISP 70项、Camera 55项通过；板端匹配真实 SDK 头文件的 `make test` 通过，包括 module-control getter 的请求和失败分支、backend、module、replay、feedback、GPIO；宿主与 Studio 打包9项通过，TypeScript typecheck通过。板端时钟为2000年，make 保留 clock-skew 警告；编译与测试实际执行成功。真实时序以 SDK 时间戳和本机接收时刻取证，不用板端壁钟证明采集日期。

Qoder 安装副本已同步 SDK 源码、诊断和说明，SOURCE-MANIFEST 73项全部校验通过；桥回归27项通过。安装副本的新进程实际发现50个工具，查询 ISPStudio 当前引擎身份，并通过平台执行 probe、tuning_get 和4K新帧归档。宿主原生应用本轮未启动，不宣称应用内发现或发布完成。最后留样仍可见天花板、灯具、明显亮部饱和与噪点，没有测试卡，未作画质合格判断。

当前没有合格暗场、均匀平场与独立照度测量、灰卡或色卡。BLC 的 RAW 码值到 BLS 域缩放／增益策略、LSC 的非均匀几何绑定、CCM/WB 的光学和预处理语义仍需逐项资格。上述缺口不能被测试参数、源码均值或一个成功 SDK 调用代替。完整画质验收和正式交付继续保持未通过。

2026-11-01 追加功能资格与正常运行版本见 [BLS 域与 LSC 模式复验](ispstudio-functional-qualification-2026-11-01.md)。
该次修复空成功读回和 LSC 尺寸传递，完成 15 次真实离线 ISP 回放及当前线性 profile 的 BLS 域／通道唯一匹配；物理标定与画质仍未通过。
