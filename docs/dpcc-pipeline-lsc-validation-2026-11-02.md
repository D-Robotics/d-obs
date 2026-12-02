# DPCC 兼容处理与源 LSC 功能链实机验收

后续进展：[CCM/AWB 平台、安装桥与真实 SDK 功能链](ccm-awb-platform-sdk-validation-2026-11-02.md)已通过，修复模式绑定、相对增益编码和 registry 漏注册；现场画质与整体交付仍未通过。

2026-11-02。**源 LSC 的合成 RAW→真实 SDK 应用→同 RAW 对照→完整恢复功能链通过原有门限。**
这修复了插件/平台缺少 SDK 模式兼容处理的具体问题；不代表真实平场、镜头或颜色画质验收，整体目标继续进行。
接续 [前一轮失败调查](lsc-source-sdk-investigation-2026-11-01.md) 和 [整体验收进度](platform-plugin-audit-2026-11-01.md)。
全部证据位于 [dpcc-message-repair-20261101](../.codex/artifacts/dpcc-message-repair-20261101/)。目录沿用试验启动日期。

## 定位到的实际问题

SDK 在 DPCC MANUAL 且模块关闭时返回了与该模式不一致的坏点表字段：enable=6、out_mode=128，
数据前缀对应 AUTO 表。直接清理 GET 请求中的有效 BPT 字段、尝试有效 selector，结果仍相同。
因此，静态看到的 GET 请求未初始化并不是已经验证的修复；没有将诊断桥替换成正式 getter。
原始失败记录及两份有界二进制样本保留。

真实 SDK 证明的顺序是：按当前归档 ADPCC 工厂表构造完整 AUTO 请求，严格 setter→独立 getter，
确认其他模块不变并获取真正的新快照，再关闭 GE/DPCC、应用 LSC。原来的相机 native、SDK 库及
严格比较保持不变；没有伪造 getter、忽略错误或增加比较容差。

## 平台和插件改动

- 新增纯 C 工厂参数序列化组件，从实际 SDK 类型导出尺寸/字段布局；不调用 SDK 或设备。
  私有绑定验证组件字节和布局哈希，以及原有输入域、SDK/native/libvpf/归档效果库身份。
- `pipelinePreparation` 只在显式匹配的 LSC 绑定启用。保存首次原始版本及日志，兼容切换后获取实际
  新快照再执行最终应用；任何已尝试 setter 的失败保留 unconfirmed 和原始恢复范围。
  当前 AUTO 则跳过工厂表 setter，后续应用不覆盖首次恢复基线。
- probe 的处理声明通过 readiness/apply-plan/UI/MCP 传递，明确先切 AUTO 再关闭 GE/DPCC。
  平台携带最近同设备/SDK 探测的 `pipelinePreparationSha256`；缺失、过期、已移除的声明在写前拒绝。
  新元数据采用排序 JSON 哈希，原 SDK 配置的既有哈希算法不变。
- 大 SDK 回执保留本次处理步骤、哈希、实际新帧和未验收边界，不向模型复制大表或组件私有路径。
- 本地已安装 Qoder 插件保持原宿主清单与连接，核对 73 个旧源码后窄范围更新为 75 个源码；
  保留原副本，没有提交其他会话改动。板端仅更新已实测 Python 和可选纯组件，普通配置绑定仍为空。

## 最终真实 SDK 结果

源结果与上一轮相同：三帧明确合成的 3840×2160 RAW10 GBRG，黑电平50码，四个独立二次渐变平面。
源结果文件 SHA256 为 `6532498ad0aa80508bdc219236f1be0f69e8f895623e99993d32e2ad0c7a3221`。
4356 个 SDK 系数独立回读与 SciPy oracle 一致，矩阵 SHA256 为
`1f677c852a962bd7c035cfe3b3057a2965c92a3a8ad0bfeb107c3a2d79a636b7`。
未改输入、系数、阈值来获得通过。

最终 [run4](../.codex/artifacts/dpcc-message-repair-20261101/integrated-lsc-pipeline-run4.json)
直接调用产品 `Camera.execute('calibration_apply', ...)`，不依赖外部 SDK 诊断桥。
先证明实际产品切换，再在同一处理状态做 unity A1／源 LSC B／unity A2，第二次应用确认不重复切 AUTO。

| 空间标准差 B/A1 | 本次值 | 原定上限 |
|---|---:|---:|
| Y | 0.017045291 | 0.25 |
| U | 0.000000000 | 0.25 |
| V | 0.000294984 | 0.25 |

A1/A2 输出逐字节相同；8 次真实 RAW 采集的布局、范围和 SDK 时间戳检查通过。
缺失/过期处理声明，以及错误网格、黑电平、模块条件均在写入前拒绝；全流程原配置独立回读、
恢复新帧、关闭通过，普通 daemon 以 sunrise 恢复，正式配置字节不变。

| 记录 | 结果与保留原因 |
|---|---|
| 消息级探测 | GET 初始化假设未证实修复；完整恢复通过 |
| 工厂 AUTO 转换 | 真 setter/getter/新帧与完整恢复通过 |
| source-lsc-auto-bypass run1 | 外部准备序列下原空间门限通过 |
| integrated run1 | 新布局元数据误用既有配置哈希，写前拒绝；修正新元数据哈希，不改旧配置算法 |
| integrated run2 | 产品准备序列、源 LSC 对照和恢复通过 |
| integrated run3 | 新声明门槛拒绝验证脚本漏传选项；原始恢复通过，失败保留 |
| integrated run4 | 修正验证脚本后最终全链通过，含声明缺失/过期负例 |

最终 Camera SHA256：`48004c0204cdfcd92b3c5615768ac4d4a06e3a3a38168a76604a40fc34466558`；ISP 包装器：`b4d950bb02df3a547b84e2a2cba24f1adc9cb48faae6bb9a5a4f36763a31bdfe`。
核心 native 仍为 `3f6ec72006d283154a2f0a5fb7a8a24993c014ad051e6331edfbaeda9e824f6d`。
完整归档库仍为 `0404bb5a9acc4a7bd11ef9cfc39489dfe4bbeaf88a0db31881a2ebb4e3d2eb7c`。

## 普通使用复验与范围

真实平台恢复历史原始配置 SHA256 `53a1c1a209759db6a1fa315cea7dd1798928cbbda16f47d0eaa90dd0963b923a`，
两张实际普通场景图、停止/重开/再停止通过，最终 streaming=false、cleanupRequired=false、writeOutcome=idle。
未把普通天花板场景作为校准素材。

长期验收实验达到128条普通设备操作记录上限后，安装桥探测被明确拒绝，未调用 SDK。
保留原记录和恢复/停止额度；网页新增明确处理提示，插件参考也说明新建实验继续，不提高上限或删证据。
新建的只读验收实验 `07ad9741-ce77-4827-bcb3-399a2d4cc973` 上，实际已安装桥发现50工具，
probe 与四项 readiness 同一个 probeRunId、正常绑定为空，未发生标定写入。
服务重载后的账号实验由17增为18（新增验收实验），原17项未删，匿名仍403；未发布生产服务。

本轮工作台完整471项、零跳过通过（含真实 ISPStudio 源引擎）；新增 HTTP/MCP 处理声明注入验证后
该集成文件19项通过。ISP 包装器和实际安装副本各88项，相机56项、打包12项通过，页面111项和类型检查通过。
纯 C 组件在匹配 SDK 编译并通过布局单测；纯 Python→实际 codec 字节与独立请求一致，
错误二进制/布局/表结构/增益顺序/非有限/范围均被拒绝。

**仍未完成：** 实际暗场/均匀平场/独立照度、灰卡/色卡现场验收；源 CCM/AWB 的完整真实 SDK
功能对照及真实画质；VIN stub 的驱动级修复与物理 RAW 资格；Qoder 原生 Agent 实际工具调用；
全部平台模块与长期稳定性。Qoder 原生认证/代理问题仍按先前证据保留，没有更改代理或规避待确认例外。
本轮解决的是已定位的 SDK 模式冲突与插件兼容编排缺口，不支持将所有历史问题归为插件故障。
