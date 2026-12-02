# ISPStudio 接入：BLS 域、LSC 模式切换与连续回放功能复验

日期：2026-11-01。**工程功能复验通过；完整标定、画质验收与正式交付未通过。**

证据目录：[isp-mapping-qualification-20261101](../.codex/artifacts/isp-mapping-qualification-20261101/)。
此前引擎接入与 SDK 修复分别见 [引擎接入](ispstudio-integration-2026-10-30.md)、[SDK 修复](ispstudio-sdk-repair-2026-10-30.md)。

## 修复与实际结果

| 项目 | 本轮结果 | 证据范围 |
|---|---|---|
| module_control 空成功读回 | 已定位并修复 | SDK 状态为成功、消息头有效，但 payload 仍为第二个哨兵；只对这种情况最多重读三组，每组仍需两次完整且一致的独立结果 |
| LSC AUTO → MANUAL | 已修复并实机通过 | 从同一私有 SDK 快照带回原始 32/16 段尺寸；4×33×33 手动矩阵严格读回、新帧、最后完整恢复 |
| BLS 域与四通道顺序 | 当前 profile 功能通过 | 合成非均匀 RAW 经真实 ISP；BLS +64 与 RAW10 −16 的完整 NV12 字节唯一相同，索引 0/1/2/3 分别唯一匹配声明回放排列的 R/Gr/Gb/B |
| 连续离线回放 | 15 次成功 | A2 与 A1 完整输出 SHA256 一致；8 帧真实 RAW 回归通过；全配置恢复并关闭 |
| 正常平台链路 | 通过 | 真实 RAW 采集、ISP 回放、历史原配置恢复、真实 PNG、停止复开再采 PNG |
| 已安装插件桥 | 通过 | 50 个工具；正常服务点亮、probe、tuning_get、采图、停止；不是 Qoder 原生 Agent 认证通过 |
| 冷启动控制提示 | 已修复并实机通过 | HTTP/MCP 返回 409 `vision_camera_bringup_required`；账本为 `not_attempted`，未调用控制写入；点亮后采图成功 |

LSC 的 inactive 手动尺寸在 AUTO 公共快照中被规范化为零。旧映射不能把这些零当作手动网格。
新的例外仅允许携带与私有原始 SDK 字节完全相同的尺寸，且绑定现有模块 ID、字段类型和数组形状；
尺寸仍不可由调用者改写，不开放其他只读字段。新增标定输出哈希格式检查，缺失／非法哈希在任何 SDK 写入前失败。

可选 initialized-V0 getter 的重读不重试写入；异常消息头、未知位、有效却不一致的两次结果仍立即失败。
新构建在最终 15 次回放中实际遇到并处理了 6 次空成功读回。永久空读回仍有界失败，调用者输出不被污染。

## 实验身份与限制

实测板型为 X5／IMX415、4 lane／host2、RAW10；SDK 为 RDKOS3.5.0 multimedia3.0.5-dev3.0.4。
输入为 3840×2160、右对齐 unpacked16le、每帧 16588800 字节。物理 CFA 和模式名称中的 30fps 未由本轮认证。

| 身份 | SHA256 |
|---|---|
| libvpf.so.1 | `bce0b6195ec13f3f144511aaaaa8479e2bed9375a03b7e73373fbbb03054bae9` |
| 最终 native | `3f6ec72006d283154a2f0a5fb7a8a24993c014ad051e6331edfbaeda9e824f6d` |
| 最终 ISP wrapper | `04dedcc8b89fe8c658db4e2a45d4677f07499272e26eb29b5e6bd398a36027a5` |
| 原效果库 | `0404bb5a9acc4a7bd11ef9cfc39489dfe4bbeaf88a0db31881a2ebb4e3d2eb7c` |
| 最终独占报告 | `ce617514afdd271921c2dade7ecc8ef40b0efa82083fb5555130a97bb76a37c7` |

最终 run9 使用 96..132 的非均匀数字输入，避免均匀输入两个绿色通道不可区分的问题。改变的 BLS/ABLS 库字节只传给独立离线图，源相机保持原效果库。
LSC 的常数平面功能参数由诊断程序构造，经实际标定映射接口、真实 setter/getter 和新帧验证；**它不是 ISPStudio 从实拍平场算出的标定结果**。
临时均匀平面绑定也不是非均匀镜头网格位置资格。没有向真实实验上传这些合成输入或创建假的合格标定任务。

4 倍码值关系只对上述哈希固定的线性 profile、效果库及试验输入成立；未外推 HDR、全部增益、温度、位深或其他 SDK。
VIN getter 仍是原厂空实现，保留功能 profile 的 `unavailable_qualified_stub`；物理 Bayer 排列与真实光学标定继续未验证。
已分析的旧 BLS driver setter/getter 是空返回，但实际 BLS 算法使用 compand 路径，因此不能凭旧入口空实现推断 BLC 不生效。

## 正常运行链路与终态

保留私有原配置、wrapper 和恢复日志备份后，原子切换正常板端 native/wrapper，并重新绑定 RAW capture/replay 的 native 哈希。
daemon 继续使用原 sunrise 账号、持久配置和既有 GPIO shim，未依赖诊断临时配置启动。
`calibrationBindings` 继续为空，不将诊断资格自动提升为物理标定资格。

平台实验 `2a2d0e85-ad03-4f12-ad37-83192f489acd` 新增真实普通场景 RAW
`8680078e-5641-4f1f-91bc-b24d9ca13721`，实际回放图 `7c7583c2-46f4-4f61-aa19-0ff6b0de1fb3`。
随后显式恢复历史原配置，严格读回哈希为 `53a1c1a209759db6a1fa315cea7dd1798928cbbda16f47d0eaa90dd0963b923a`。
停止复开前后实际 PNG 分别为 `77fc8982-c8d1-4ad0-b31b-afdebeb2c95c`、`28b0848b-0f9f-49e9-9d21-5eec1674b13a`。

已安装插件同步 6 个源码／说明文件，73 项 manifest 校验通过；保留旧副本。新桥进程再次实测真实平台及正常板端。
最终保存 probe：`streaming=false`、`cleanupRequired=false`、`writeOutcome=idle`、`lastWrite.outcome=restored`。
新私有 snapshotId 与历史不同，但选定模式的全部模块字段与原配置一致；没有用丢弃字段或浮点容差制造恢复成功。

所有失败报告保留：旧 getter 的 `-74`、均匀输入绿色歧义、只读字段拒绝，以及诊断脚本漏填哈希造成的写后回执错误。
脚本缺少点亮前置步骤的正常平台首轮也保留为失败；补齐前置后另存 run2，不覆盖失败证据。

## 未完成的交付条件

现场仍没有暗场、合格平场与独立照度测量、灰卡及色卡，因此四项真实标定、同 RAW 的校准候选画质比较与色差验收仍未完成。
Qoder 原生 Agent 的服务认证／模型初始化先前受代理影响，本轮没有改动代理或取得宿主成功回执。
本轮没有生产部署、正式发布或声称长时间、物理拔线／板卡重启稳定性通过。

Python ISP 74 项及其余相关 Python 套件通过；设备／HTTP／MCP／页面组合 157 项、桥 27 项、打包 9 项及 typecheck 通过。
完整相机套件首轮 453 项通过、2 项源引擎测试因未设依赖变量跳过；随后指定冻结的真实源码和 Python，集成 14 项全部通过、0 跳过，补齐这两项执行。没有把跳过算作执行，也没有把合成测试当作现场标定。

最终软件测试及证据身份见 [validation-summary.json](../.codex/artifacts/isp-mapping-qualification-20261101/validation-summary.json)；软件测试、诊断输入功能通过和真实画质验收保持分开。
