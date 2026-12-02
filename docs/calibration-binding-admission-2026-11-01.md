# 标定绑定的逐项状态与网页、插件一致性

2026-11-01。**完成状态传递与易用性修复；没有新增物理标定资格，没有完成整体交付。**

前次 BLS/LSC 功能复验见 [ISP 功能记录](ispstudio-functional-qualification-2026-11-01.md)。
本次证据位于 [calibration-binding-admission-20261101](../.codex/artifacts/calibration-binding-admission-20261101/)。

## 问题与改动

应用规划原先只检查适配器总体是否声明 `calibration_apply`，无法分辨某一项 BLC/LSC/CCM/AWB
有没有板端绑定。当前实机适配器已整体禁用标定应用，原有写入保护有效，但界面缺少逐项原因。
这容易把算法依赖、平台接口、板端映射和物理标定混为一谈。

现在板端 `probe` 记录当前配置声明的 `calibrationBindings`，平台同身份、同设备与同 SDK 的
`readiness.calibrationMapping` 和 `apply-plan.runtimeMapping` 使用同一份最近探测证据：

| 状态 | 含义 | 限制 |
|---|---|---|
| `unavailable / saved_sdk_binding_missing` | 该次探测没有配置此项绑定 | 补齐设备侧绑定后重新探测；可继续离线计算 |
| `declared` | 该次探测声明此项绑定 | 仍需实际 SDK 应用、独立回读与画质验收 |
| `unknown` | 尚未探测、旧回执缺字段、最近失败、布局不合法或模式不同 | 不推断全部绑定存在，也不用较早成功探测替代 |
| `unavailable / matching_calibration_adapter_required` | 没有匹配的应用接口 | 私有绑定声明不能越过适配器范围 |

这些 GET 接口只投影保存证据，不连接板卡。证据带 `probeRunId` 和时间，不声称始终代表设备此刻状态。
旧 SDK 未报告新字段时保持兼容、明确 unknown，最终写入仍由现有 SDK 校验决定。
最近探测明确缺绑定时，网页禁用该项应用、保留离线计算，显示具体原因，并提供显式重新探测按钮。

MCP 超大 probe 原先压缩时可能只留下完整回执哈希。现在压缩回执同时保留有界的四项绑定列表、
SDK 是否可用、开流、清理与写入状态；全量环境仍以哈希引用，避免既丢失决策条件又重复巨大环境信息。

## 正常板端与安装插件复验

正常板端只增加一项只读 probe 字段，未改标定绑定、原生库或 tuning；源码差异核对后保留私有备份，
由原 sunrise 账号重启。相机脚本 SHA256 为 `5b539fc7f2a3194ecb1c85aa2b70101b6cef01bba95156656659b35040090067`。
native 保持 `3f6ec72006d283154a2f0a5fb7a8a24993c014ad051e6331edfbaeda9e824f6d`，私有配置字节未改变。

更新前平台即使存入新板端的绑定列表，也没有逐项投影；更新后读取同一账本即可看到原因。
已安装插件新进程发现 50 个工具，调用真实平台和正常板端 probe，再读取 readiness：四项均为
`saved_sdk_binding_missing`，都引用 `dfb0ee0b-7152-4a98-8b84-ab10d30c3c07`。
probe 压缩响应保留 `calibrationBindings=[]`、`streaming=false`、`cleanupRequired=false`、`writeOutcome=idle`。
安装副本同步相机脚本、测试和说明，73 项 manifest 全部校验，保留旧副本。

本轮没有对真实实验构造标定任务、没有伪造现场条件、没有调用标定写入。
本机工作台服务重载，入口与鉴权保持原样，17 个实验仍可读取；不是生产发布或 Qoder 原生 Agent 验收。

## 网页和回归

隔离网页 fixture 使用真正的路由和 ISPStudio 源码，对明确合成的三帧数据执行 BLC。
模拟适配器最初只声明 AWB，网页分别显示 AWB 声明、BLC 缺失；BLC 应用按钮禁用，计算可用。
显式更新 fixture 的声明并点击“探测板端标定映射”后，按钮随新回执更新，仍标注“未上板／未验收”。
没有点击模拟 SDK 的应用按钮，最终计数为 2 次 probe、0 次写入；临时服务、数据与标签页已清理。

390 和 1440 CSS 像素实际浏览器检查均无水平溢出，控制台没有错误；临时视口已重置。

![缺少绑定时禁用应用，保留离线计算](../.codex/artifacts/calibration-binding-admission-20261101/binding-missing-mobile.jpg)

![重新探测声明后更新应用按钮，保留未验收标记](../.codex/artifacts/calibration-binding-admission-20261101/binding-declared-desktop.jpg)

完整工作台 462 项通过、0 跳过，包括配置真实源码依赖的 ISPStudio 集成；单独引擎集成 15 项、
映射／网页／投影 122 项、Python 相机 56 项及安装副本 56 项通过，typecheck 通过。
软件 fixture 与实际板端只读回执分别留证，不能合并成真实标定或画质成功。

## 仍未完成

真实暗场、合格平场与独立照度、灰卡、色卡仍缺；本次没有借状态修复开放空的真实标定绑定。
同 RAW 校准候选画质、Qoder 原生 Agent、物理断连／板卡重启／长稳及整个平台其他模块的完整验收仍未完成。
完整测试与源码身份见 [validation-summary.json](../.codex/artifacts/calibration-binding-admission-20261101/validation-summary.json)。
