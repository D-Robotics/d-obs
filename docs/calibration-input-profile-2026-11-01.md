# 标定输入域、源 BLC 实机功能链与插件大网格回执

2026-11-01。完成这一轮软件接入和限定实机功能复验，**整体尚未交付通过**。
真实暗场、均匀平场与独立照度、灰卡和色卡仍缺；下述合成输入没有物理标定或画质资格。

接续 [逐项绑定状态](calibration-binding-admission-2026-11-01.md) 和
[ISP 功能复验](ispstudio-functional-qualification-2026-11-01.md)。证据保存在
[本轮目录](../.codex/artifacts/calibration-input-profile-20261101/)，索引为
[validation-summary.json](../.codex/artifacts/calibration-input-profile-20261101/validation-summary.json)。

## 输入域不再只靠一个自洽结果哈希

旧结果虽然携带输入文件哈希，但没有把 RAW 位深、Bayer、步长、预处理和采集来源作为统一的、
哈希覆盖的结果域交给 SDK 映射。这些字段决定 RAW10 码值能否转成特定 SDK 域，不能从系数猜测。

新计算结果在生成 `outputSha256` 前加入 `rdk.calibration-input-profile.v1`：

- RAW：归属输入 ID/哈希、布局八字段及白名单采集条件，保留 `synthetic-fixture` 来源。
- CCM：测量空间、预处理、参考编码、白点、光源和原图尺寸，不把显示 RGB 当作线性传感器 RGB。
- 平台从不可变任务、归属 RAW 元数据和测量资产字节独立重建并比对。修改域后重算自洽输出哈希也会失败。
- 新执行缺域失败；旧归档仍可读取和导出，应用规划明确 `legacy-unavailable`，不补造上下文。

私有 SDK 绑定可增加 `inputProfile` 与 `sdkProfile`，同时核对布局／预处理与
SDK、sensor config、CSI、camera mode、native、libvpf、归档效果库的真实身份。
声明 SDK 域时必须声明输入域。现有未增加这两项的私有绑定保持兼容，不因此取得新资格。
这些检查不放宽既有字段范围、量化、只读几何和独立 SDK 回读。

## 真正走通源 BLC 结果到实际 ISP 输出

使用冻结 ISPStudio 数值源码，经当前 worker 计算三帧明确合成的全尺寸输入：
3840×2160、RAW10、GBRG、unpacked16le、stride 7680；R/Gr/Gb/B 中心值为 54/58/62/66，
三帧分别变化 −1/0/+1。原始字节仅在内存使用，没有把现场天花板画面标为暗场。

源算法得到 54/58/62/66。独立私有诊断绑定以已限定线性域的四倍比例映射成 SDK BLS
216/232/248/264，并更新当前正增益有效的线性 ABLS 行，共 44 个既有数值字段。
HDR、非活动行和默认 sensor BLS 未扩展。本绑定标为 functional-diagnostic-only，**未写入正常配置**。

两轮独占试验都由 sunrise 账号调用真实 `Camera.calibration_apply`，执行真实效果库加载和新帧检查。
错误 RAW 域、错误 native 身份均在写入前拒绝。随后固定 AE/AWB 并重新读取锚点，用实际原生 ISP
运行四组 NV12 输出：

| 输出 | 效果库与输入 | 核对 |
|---|---|---|
| A1 | 原库＋非均匀非对称合成 RAW | 记录完整输出哈希 |
| B | 源计算生成库＋同一 RAW | 与 A1 不同 |
| 参考 | 原库＋R/Gr/Gb/B 分别减少 4/8/12/16 的 RAW | 完整字节与 B 相同 |
| A2 | 原库＋原 RAW | 完整字节与 A1 相同 |

每轮还取得 8 帧普通现场 RAW 功能回归、完成 4 次真实离线 ISP 回放，最后恢复试验前完整配置和库，
关闭流水线，重启原账号正常 daemon，核对正常配置字节不变。
第二轮包含最新相机错误回执代码。两轮报告均为 `source_blc_sdk_functional_chain_passed`、
`fullRestoration=true`、`pipelineClosed=true`。

这是整数、该线性 profile 的数值映射与实际 ISP 功能资格。BLC 全字段 getter 仍不可用，
`fullFieldReadbackAvailable=false` 保留；通过真实像素输出补充功能证据，没有伪造 getter。
未扩展到物理 CFA、真实暗场、分数码量化、不同增益／温度／HDR 或画质改善。

## 映射拒绝和真实写入失败分别报告

相机只对完整映射阶段的异常标记 `phase=calibration_mapping, writeOutcome=not_attempted`。
平台只在 `calibration_apply` 且两个字段精确匹配时采纳该含义；真实 SDK 写入后的异常、缺失标记、
错误阶段或其他操作仍保持 `unconfirmed`。先前存在的恢复限制不会被清掉。

正常 daemon 的真实 HTTP 复验使用已有空绑定，对上述有效源结果返回 422
`calibration_sdk_binding_required`，明确写入未尝试；持久 journal 和正常配置字节不变。
最终 probe 仍为 bindings=[]、streaming=false、cleanupRequired=false、writeOutcome=idle。
页面区分输入域不匹配、设备绑定配置错误和 SDK 身份错误，给出对应处理说明。

## 插件可以携带大 LSC 结果而不复制全部系数

原先标定 result 和 apply-plan 别名没有经过模型投影；LSC 表及统计原样返回，规划又重复携带值。
现在只有大 result/apply-plan 返回 `bounded_calibration_mcp_receipt`。保留任务、源算法、完整输出、
输入域和系数哈希、网格形状／范围／元素数、SDK 绑定限制及硬件／画质未验收状态。
输入列表省略项有明确计数，完整 profile 仍有精确哈希。

`coefficientsIncluded=false` 明确摘要不能作为系数。`completeRecordUrl` 指向原有鉴权 REST；
应用仍传归属 `taskId`，服务器读取并校验完整结果。REST、原始结果文件、导出和 SDK 参数不变。
小结果继续返回完整值，未凭摘要重新计算或更改 `outputSha256`。

安装的 Qoder 插件桥发现 50 个工具，连接隔离的真实平台路由和冻结 ISPStudio 源码，对三帧合成平场
计算 33×33×4 LSC。完整结果 229,039 字符，模型结果 7,328；完整规划 393,067，模型规划 11,848
（均按格式化 JSON 字符计）。核对全表哈希、4,356 个系数、源身份、输入来源、绑定缺失及未验收标记。
另一个实际 NumPy 集成同时核对完整 REST、原始文件、导出字节及跨账号 404。
隔离试验最终 1 次 probe、0 次 SDK 写入；临时凭据、连接、服务及数据清理，默认真实连接字节不变。
安装源清单全部 73 项校验，原文件保留私有备份。这不代表 Qoder 原生 Agent 已完成认证和调用。

## 正常运行与回归

正常板端已原子更新相机与 ISP Python 包装，保留旧版备份，使用原 sunrise 账号运行。
正常 native、GPIO shim、鉴权和配置不变，四项真实标定绑定仍为空。
更新后真实平台完成：probe→bringup→恢复历史原始配置→拍图→停预览→重开→拍图→停止→probe。
独立回读恢复哈希为 `53a1c1a209759db6a1fa315cea7dd1798928cbbda16f47d0eaa90dd0963b923a`；
最后无开流、无待清理及未确认写入。新图 ID 为
`3bcaed9b-744a-44d2-8a72-43ecdfc39c63`、`df5189a8-6bbf-40dc-9740-e1e97bb109f0`。
本机服务重载后保留 17 个实验，未启用匿名访问，匿名请求 403；不是生产发布。

最终完整工作台 469 项通过、0 跳过，实际源码集成 18 项、投影 10 项、Python ISP 78 项、
相机 56 项、数值算法 15 项及 HTTP 15 项通过，typecheck 通过；安装副本相应测试另行留证。

保留首次失败记录：完整套件的断开调用测试原先用固定 20 毫秒假定 job 清理结束，实际 busy lease
正确等待异步清理，导致下一次 probe 得到 429。测试改为有界等待只读 probe 及 job 目录释放，
仍要求父／子进程死亡；生产锁和写入行为未改。新增投影后，原源码集成直接访问 MCP 全系数的旧断言
也相应改为同时核对摘要身份与完整 REST 数值，两份失败日志没有删除。
本轮页面错误提示有回归测试，没有新增浏览器视觉验收。

## 关键身份与未完成项

| 对象 | SHA256 |
|---|---|
| 冻结源引擎 | `a3d43afebd2f1d76388f1ccae72e1e3d1c9bf8abd9d9bdec85eadf6158535687` |
| 正常 native | `3f6ec72006d283154a2f0a5fb7a8a24993c014ad051e6331edfbaeda9e824f6d` |
| libvpf | `bce0b6195ec13f3f144511aaaaa8479e2bed9375a03b7e73373fbbb03054bae9` |
| 相机包装 | `f90ac557b30abf60767f09b1a75f4eb7bea9c39ac9c7a2a8e6e6f860e6898437` |
| ISP 包装 | `28ef4b48f2f8902304929f2d20020c70d50270472cf3b9999e781563bab5437c` |
| 源 BLC 结果文件 | `8e10b4ddef5b9c89e26f3096dc970c8cfe70e8ce0eb8f1ab8ad221727481d35e` |
| 源 BLC 输出身份 | `0edaf79eecb51725838195484f3a5c1842aa9d69fbcc6626d2efaff721c5a7be` |
| SDK 候选库 | `d5d0bfc7017498646d0f1b98a78d3f5fad66ddd7c2413f22beaa2a3d9061ed8f` |
| 实机 run1 报告 | `6b9bae95d5edbceda783e9205be1541c7a4e595f604100cfd6b30ea433b46ed4` |
| 实机 run2 报告 | `4753998ad0753fae06ff46a24f47f0c589fc4b2de92e4101291935cf75860454` |

VIN getter 的原 SDK 空实现、物理 CFA 和四项真实材料标定、同 RAW 校准画质、Qoder 原生宿主、
物理断连／板卡重启／长稳和其他平台模块完整验收，仍没有完成证据。
此前 Qoder 服务认证受代理影响，本轮没有修改代理设置。不能把本轮功能进展汇总为全平台交付通过。
