# 相机插件修复与实机复验（2026-10-28）

本轮修复了本地 Qoder 相机插件服务和 X5 原生适配层的实际问题。真实模型流程、直接控制、正式无注入 RAW、同 RAW 离线 ISP 输出、恢复、冷启动及解压包验证已通过本记录列明的实测；现场画质与物理标定仍未通过。最新状态见文末“10 月 29 日继续复验”；较早的[验证回执](../.codex/artifacts/camera-repair-20261028/final-delivery-validation.json)按当时版本保留。本记录不代表生产发布或整个平台全部验收完成。

## 问题与修复

| 实际问题 | 修复与验证 |
| --- | --- |
| Qoder 服务引用旧 checkout，保留诊断候选路径，没有加载真实视觉模型 | 本地常驻入口改用当前实现，加载当前已登录操作者的私有模型配置；旧诊断候选保留为诊断记录 |
| 真实 ISP 快照超过 Run 的存储节点预算 | SDK 操作回执保留有界哈希摘要；原始、最佳快照保留完整配置，并按两份合法快照及历史预检容量 |
| probe 刷新 snapshotId，未改参数也可能比较失败 | 最佳状态确认使用实际 tuning_export 和独立 readbackHash；板端恢复状态比较保留全部配置及私有效果库身份，区分锚点编号与实际设置 |
| 仅凭旧文档缺少模式读回资格，AE/AWB 一直只读 | 当前 SDK 的不同哨兵 getter、AUTO→MANUAL→AUTO、新帧、原始配置恢复与关闭均实测通过，配置私有资格证据 |
| 写 20 ms 曝光后实际返回 20000.001415 µs，严格比较失败 | 根据实际 SDK 行周期在发送前计算整行的 float 乘积；独立 getter 与严格比较保留 |
| CPROC AUTO 下无显式模式入口；切换后 color_process 的未描述字段变化又被拦截 | 增加 autoColorProcessing，保持原有 ABI 控制编号；补齐关联只读字段，不扩大它们的写权限 |
| 常驻 LaunchAgent 与手动服务抢端口并反复退出 | 结束临时主服务，让 LaunchAgent 接管当前修复版，实际监听 PID 与 launchd PID 一致 |

## 实机证据

板卡为当前登记的一套 RDK X5、Sony IMX415、RDKOS 3.5.0、multimedia 3.0.5 / dev 3.0.4。相机模式仍带 fps-unqualified 标记。

- 原插件实验历史保留；新增复验实验 `9e7741ed-3bf5-4114-b5a8-d17755dc6013`。
- 手动曝光、AWB 模式、CPROC 模式及亮度修改全部完成 SDK 写入、实际回读与新帧采集。三次恢复均回读 `6ede0009df3e49063ed98a1dada726ea149feb204299dacec6cc0dfdf7b8c526`，随后板端 journal 为 restored。
- 真实 MCP 预览完成 stop → start(camera) → 新帧；Qoder 已安装的 bridge 也实际查询了最终 Run 和新的预览回执。
- 插件入口真实视觉 Run `f8419aa7-7736-42ca-8c41-94e0fa443e83` 完成。实际返回模型为 `deepseek-flash@latest`，模型看图后自主提出 NR2D sigma 从 2 调到 3；独立候选读回哈希为 `078a6e4e80e570de05c02f037f0e36b46b730946d75ffde5cfc5d90273c88b49`，采集了不同的新帧。
- 模型未确认可靠改善，执行器恢复本轮原始哈希 `dec4c8dc33fa0178a9a20f65eb27a76861f5a01c652107c22337195888b20f96`，终态新帧 `46291f0d-1ed5-4b25-b85e-26f6d6698e8a`。状态为 completed、restored=true、streamVerification=verified；画质仍为 unverified。

脱敏 [JSON 证据](../.codex/artifacts/camera-repair-20261028/evidence.json)、三张原尺寸图及驱动分析证据保存在同一目录。图像逐一校验归档 SHA。它们是不同采集时刻的 ISP 输出，不是同 RAW 对比。

另用 Qoder 实际安装的 bridge 验证非整行请求 12358 µs：SDK 量化后返回 12358.024716 µs，并完成严格比较及恢复。当前实际 SDK 行周期为 12.345679 µs；该值来自读取，不由帧率或型号推算。

## 尚未通过的真实条件

**RAW（修复前）**：当时 VIN 的 `hbn_vnode_get_attr` 没有给出必需的实际 CIM 配置。对板端匹配的 `vs_sif_nat.ko`（SHA256 `cf966d62e8040ad3bad04f7a7d57afa794a7697682956ae7ce5bdb8920250e39`）只读分析发现 `cim_video_get_attr` 仅记录日志并返回，没有填写属性。正常 NV12 管线仍使用帧号注入；不能将覆盖了 photosite 的字节当作完整 Bayer 数据。现有工程与板端尚未找到配套 CIM 驱动实现源码或已修复 SDK，但不能据此断言只有替换 SDK 一条修复路径：独立状态查询及经实测的硬件状态读取也需要调查。当前保护同时包含适配层自身产生的 `-95`，不能一概解释为底层硬件不支持 RAW。正式 RAW 采集、回放和同 RAW 对比仍未验收。详细字段与复验要求见 [RAW SDK 缺口](workshop2-raw-sdk-qualification-blocker.md)。

**画质**：现场仍为天花板、灯带及设备，用户确认目前无法放置测试卡。没有有效的 ΔE、SNR、MTF 或物理 CFA 标定结果。模型只看源哈希绑定的 640×360 预览，未宣称验证 4K 逐像素细节。板端墙钟错误，证据使用主机归档时间和推进的 SDK 时间戳。

## 软件检查

截至本轮后续修复，相机工作台 Node 回归 391/391、typecheck 通过；X5 preflight 20、frame 13、camera 52、ISP 66、feedback FFI 6、calibration 14、HTTP 14 项均通过。匹配板端头文件的原生构建和 backend/modules/replay 三组隔离测试通过；它们的通过范围与上述实机证据分别记录。

## 后续实测与易用性修补

RAW 替代路径调查已完成一轮普通→无注入→普通配置的独占实测。无注入配置的实际首字不再等于递增帧号，SDK 时间戳推进；但 getter 仍缺失，所查寄存器又不能区分模式。此结果更支持继续完成适配层的功能资格，而不是宣称硬件不能采 RAW。详见 [RAW 调查更新](workshop2-raw-sdk-qualification-blocker.md)。

Qoder **实际安装的插件**随后连续完成 10 次停止→启动→4K 新帧，10 个 SHA 不同且 SDK 时间戳逐次推进，[回执](../.codex/artifacts/camera-repair-20261028/preview-restart-cycles.json)已保存。检查覆盖当前单设备、camera 预览模式的短轮复开，不代表长期连续运行、多设备并发或 BPU 模式全部通过。

控制页现在针对实际可写的自动模式，指出应先关闭“自动曝光／自动白平衡／自动色彩处理”并提交、等真实回读后再调整数值；模式没有写资格时不提示用户执行不可用切换。数值项依旧按真实回读权限启用。72 项页面回归与类型检查通过，修复已在本机常驻服务生效，服务重启后实际插件再次取到新帧。未据此升级为整个平台 UX 或生产发布验收完成。

继续诊断发现 LSC getter 的 `valid_num=6`，数组第 6–9 行仍保留不稳定的未使用数据，适配层原先错误地将其纳入配置身份。现按 SDK 声明的有效数量清除尾部数据，保留有效数量、有效矩阵及越界数量检查。原生回归通过，新库重新验证 AE/AWB/CPROC 的哨兵 getter、模式切换、完整规范化恢复与关闭，已在板端切换；新会话之间的实际配置比较一致。实际安装插件再次通过曝光/AWB/CPROC 写入、新帧和恢复，恢复哈希为 `2aeaba4d3fa3d86002c9912a15bbd88241844a109b8368e8d254e19defa63a16`。最新工作区相机回归 389/389。

当前 SDK 的 `hbn_vflow_unbind_vnode` 经匹配二进制分析也确认为空实现。原回放适配误以为它已经解绑，再绑定时报 `-50`；保留图的替代诊断又遇到节点出队/入队错误。板端配套的官方 `isp_feedback` 则使用独立、没有 VIN→ISP 绑定的离线管线，并初始化虚拟 Sensor 元数据。它不生成输入画面。本轮以实采 RAW（SHA256 `6047f277cfd93b08d34d22b05397f276465aa80d76c11406ebc021e5786201ac`）两次提交该官方路径，均得到 3840×2160 NV12，实际输出帧号和 timeval 与各自提交值严格一致，资源释放成功。[运行回执](../.codex/artifacts/camera-repair-20261028/raw-official-feedback-diagnostic.json)与[匹配 SDK 分析](../.codex/artifacts/camera-repair-20261028/codex-vpf-replay-evidence.json)已保留。

这证明当前板端具备真实回放的底层路径，不需要先换 SDK 才能继续开发适配；但它尚未接回插件的正式操作。首轮输出有明显紫色偏色，虚拟节点的 Bayer 配置仍需与真实 IMX415 对齐，两张输出的自动算法状态也没有固定，不能作为参数候选或画质比较。官方[ISP 示例说明](https://developer.d-robotics.cc/sdk_doc/versions/latest/en/samples/sample_isp.html)也要求为回放匹配真实 Sensor 的 Bayer 配置。正式 RAW 资格、完整效果库/参数迁移、正常异常恢复和平台闭环仍待实现与验收。

继续核对官方 sensor 源码 revision `8c4159238e5a0db768d273853e4dce0039522cba`，IMX415 的 Bayer start 为 `GB`；匹配板端驱动的两处实际调用也都是 `(bitDepth=10, bayerStart=2, bayerPattern=0)`。将离线 dummy 的 `sensor_param` 按此配置后，同一 RAW 再次两次回放成功，输出身份严格一致，严重紫色异常消除；仍有过曝、暖色及初始自动算法影响，未作颜色准确性验收。[更新回执](../.codex/artifacts/camera-repair-20261028/raw-official-feedback-gbrg-diagnostic.json)和[实际输出](../.codex/artifacts/camera-repair-20261028/raw-feedback-gbrg-0.png)可核对。它仍是独立工程诊断，不能计入插件正式候选。

切换原生库后的首次冷启动曾发生 `hbn_camera_attach_to_vin=-217`，保留真实失败后，关闭并重新启动唯一 daemon 的新进程才恢复。原因尚未证实，不能凭暖管线复开成功宣称冷启动稳定性通过。新库另完成两轮实际插件停止→启动→4K 新帧，见[当前库复开回执](../.codex/artifacts/camera-repair-20261028/preview-restart-lsc-valid.json)。最后一次诊断后，实际插件已重新探测、预览、保存新基线并读取正常的自动模式；最新基线哈希 `0507ed78355e923303de73d74da5a630c243359bff29b308af2a39cd761167e4`。

## 10 月 29 日：正式插件同 RAW 回放已通过

本节更新前述 RAW 阻塞状态。当前 SDK 的两个 getter/unbind 空实现没有被改成返回成功；适配层改为经独立功能资格的采集，以及匹配 SDK 的独立离线反馈管线。

- 新增 `qualify_raw`：独占执行三个新 SDK 图，依次开启／关闭／开启帧号写入，每段验证 8 个 VIN 帧，并在关闭写入的图验证 8 个真实 NV12 帧。首像素、帧号、完整 RAW10 字范围／布局和实际 SDK 时间戳均检查，三个图全部释放。[资格回执](../.codex/artifacts/camera-repair-20261028/offline-feedback-qualification.json)绑定 native、sensor、libvpf、dummy sensor 和内核驱动的精确 SHA。
- 新的功能资格与旧 getter 资格分开。每帧仍检查已绑定 getter 的五个字段保持两种哨兵值、frameId=0、有效 SDK timeval、完整 right-aligned RAW10；Python 再检查推进与实际队列新鲜度。回执明确标记 VIN 配置读回不可用，GBRG 来源于绑定驱动声明，物理 CFA 标定未验收。
- 回放保留物理图，独立建立没有 VIN→ISP 绑定的离线图。加载源完整效果库，先用真实 RAW 完成 SDK 冷初始化，再迁移并独立回读处理设置，最后严格核对实际输出的提交帧号和 timeval。首两帧为初始化／稳定帧，第三帧才归档。失败保留资源所有权，清理未确认时不返回成功图。
- RAW 必须带采集前后实际读回的手动曝光和模拟增益，回放禁止用候选改变已拍 RAW 的这些物理设置。虚拟 Sensor 的 integration time 映射和原物理曝光分开返回；Sensor 曝光调度表只保留为采集元数据，不冒充离线处理模块。
- 实测发现旧 `color_process` 是 CPROC 的关联观测接口。将两者当独立配置会在对比度候选应用后重写陈旧别名，引发真实 `normalized_readback_compare -5`。现在保留其只读观测，以 CPROC 为配置接口。旧快照保留原始范围，不静默重写为新版本；新会话必须获取新基线。

正式安装的 Qoder bridge 在实验 `d0b2fca9-fe5f-4026-9f6e-d63ee6ff33dc` 上完成：锁定模式 → 实采 RAW → 真实模型候选 → 同 RAW 两次基线与一次候选 ISP 输出 → 对比归档 → 恢复原参数 → 终态新帧。

- RAW SHA：`556ad6a8153a4d27e94059de7d573391079c371ec138026012deb88f366a7390`。
- 候选 `a040dbb3-8145-47cc-9d18-9e92adb67da0`，来源 model，实际记录模型 `qwen3.6-plus`；本轮指定 CPROC 对比度范围作写入回归，不能把它描述为不受人工约束的自主搜索。
- 两次相同基线处理的 PNG SHA 完全相同；真实候选输出 SHA 不同。源恢复哈希 `bed4ef28da73cfd2ae59006fd266440e63fbcd232881e03c062ec50670e8fa6b` 与原始基线一致，并采集新的终态图。
- [完整脱敏回执](../.codex/artifacts/camera-repair-20261028/formal-offline-plugin-success.json)、原尺寸基线／候选／恢复 PNG 均已归档。没有测试卡，场景仍有过曝、噪声和模糊，不能据字节不同宣布画质改善或给出有效 ΔE／MTF／SNR。

本轮还修复了两项真实平台问题：原生实验历史超过 2 MiB 时，在 MCP 压缩之前就被通用响应限制拦截；现仅对相机历史提供有界捕获容量，再返回带完整记录哈希的摘要。操作记录达到 128 条时，旧流程可能先执行 SDK，再记账失败；现在持有设备会话直到完成归档，执行前检查额度，并为恢复／停止保留独立的 16 条记录额度。原有 128 条记录的真实实验已通过保留额度完成恢复，未删除历史。

## 10 月 29 日最终复核：冷启动、异常恢复与真实 AI

本节保留这次复核的状态；后续进展见下一节。按时间保留的“尚未接回”“原因未证实”等描述属于当时失败记录。软件链路通过与标定画质通过分开记录。

### 失败归属与为何以前没发现

VIN getter 和 flow unbind 的空实现来自当前板端 SDK／内核组合；插件此前既没有合适的替代实现，也存在自己的控制别名、恢复上下文、失败对象复用、操作额度及历史响应缺陷。因此不能全部归咎于驱动，也不能说只是使用条件问题。早先预览出图和诊断桩候选没有覆盖完整无注入 Bayer RAW、同 RAW 真实 ISP 反馈、冷 daemon 恢复及真实模型输入；当时“没报错”不构成本轮能力已经通过的证据。

### 最终实机证据

- 实验 `77f81fca-59e6-40b6-aca9-fa3541754695` 再次通过正式无注入 RAW、两次相同基线回放字节一致、真实模型候选输出不同、对比归档、原始配置恢复及新帧。[最终同 RAW 回执](../.codex/artifacts/camera-repair-20261028/formal-offline-final-plugin-success.json)。此次候选实际响应模型为 `deepseek-v4.1-flash`；较早回执的 `qwen3.6-plus` 是请求别名，不能用于证明网关最终路由的模型身份。现记录网关响应实际模型，旧记录保持原样。
- `-217` 经 SDK 错误定义、匹配 libcam 分析及真实 syscall trace 确认为 GPIO351 权限就绪竞态：SDK 导出 GPIO 后，现有 udev 的组权限尚未生效。组件仅在该精确路径实际返回 EACCES 时等待并重试真实 open，不改权限、用户、SDK 返回值或图像。3 秒单线程／单字段共享预算防止 SDK 重复 open 将延迟倍增，显式新启动重置预算，持续拒绝仍失败。[竞态证据](../.codex/artifacts/camera-repair-20261028/gpio-permission-race.json)。最终组件 SHA `59e620a6d301a2b38ccbe076c12e84ea09d3dbb5198cf3dc1169f63cd021492e`，原生库 SHA `5b4987ce4f763328efeaadbea3e8258bd6f3cce0963bcbfb38ad4cc9ecd43c63`。
- 最终版本通过 10 次**新 daemon 进程、新 SDK 图**冷启动、4K 新帧和停止；10 张 PNG 哈希不同，SDK 时间戳推进，末次另通过真实 RAW。[冷启动回执](../.codex/artifacts/camera-repair-20261028/cold-sdk-reopen-final-shared-budget.json)。这不代表长期运行、多设备及其他版本资格。
- 确认亮度实际写入后在 SDK 调用之外 SIGKILL daemon，持久 journal 保留；新进程在尚未初始化 SDK 时拒绝新写入，显式恢复自行建立上下文，原始哈希一致且有终态新帧。[异常恢复回执](../.codex/artifacts/camera-repair-20261028/actual-daemon-crash-recovery.json)。没有声称通过 SDK 调用中途崩溃的恢复。
- 冷机真实 AI Run `35a36a98-eeec-4b0b-9bcc-7f03601512bd` 自行启动相机、采集当前新帧，实际响应模型 `MiniMax-M3` 正确判断近乎全黑、sceneUsable=false、goalSatisfied=false，没有修改参数；随后恢复原始配置并获取新帧。[真实 AI 回执](../.codex/artifacts/camera-repair-20261028/fresh-scene-real-ai-run.json)。completed 表示流程结束，不能解读为画质目标通过。
- Run `5431999b-03ef-4a72-8ee9-d9930288d7a0` 在真实原图采集后的模型阶段被取消、尚未调参，最终状态 `canceled`、restored=true、streamVerification=verified。[取消回执](../.codex/artifacts/camera-repair-20261028/fresh-scene-real-ai-cancel.json)。检查脚本曾误用 `cancelled` 拼写导致自身断言失败；按实际 API 契约重新核对回执，不把该脚本错误归为产品失败，也不虚称测试了写入中取消。

### 当时画面与验收边界

最新 VIN RAW 本身近黑：样本 `4542c9c2-6d06-4931-b7cf-f5d9cf0ce380` 码值约 38–67，R/G/B 均值约 50，没有饱和像素；此前明亮场景 RAW 均值和饱和比例明显不同。因此近黑并非单纯 PNG 显示或对比度计算问题。额外只读持续取 130 帧、约 12 秒，SDK 设置回读稳定但画面仍暗，没有据此加入无效的启动等待策略。[只读观察](../.codex/artifacts/camera-repair-20261028/read-only-dark-convergence.json)。SDK 设置读回不等于独立测量的物理曝光时序，现场照明／镜头条件的具体原因未独立确认。

另以较早真实明亮归档图单独检查模型图像输入，能辨认主要亮区几何位置，物体具体身份仍有不确定；[归档图模型检查](../.codex/artifacts/camera-repair-20261028/real-model-archived-image-perception.json)不能替代当前新帧，也不能替代真实调参 Run。现场无法放测试卡，没有有效 ΔE、SNR、MTF、物理 CFA 或帧率标定。当前整体验收仍不能写成“全部画质通过”。

最新工作区 `vision-workshop*.test.ts` 381/381、AI 冷启动／栅栏／额度 39/39（包含在前述 381 中）、typecheck 和两个宿主发行包搬移／哈希／文档闭包测试通过。最终解压包的 Python 与板端原生构建结果另见交付验证回执。当前操作限定本机服务、已安装插件与这块板卡；没有生产发布。

最终补充检查：网关及插件集成 13 项通过，与前述 381 合计 394；解压包 Python 182 项、HTTP 14 项通过，匹配板端 SDK 的 `all syntax-check test diagnostics` 构建和五组原生隔离测试通过。新隔离目录不存在旧产物，编译／测试逐项执行；板端错误墙钟导致 make clock-skew 警告，未调整系统时钟。交付源码的六个原生 C／头文件及两个核心 Python 文件与板端实际版本逐一一致。

本机原 Qoder 插件 56 个文件全部符合旧清单、无额外文件，已在私有目录完整备份后替换为 67 文件完整包。实际安装路径的新 bridge 进程自报 `1.3.0-preview.1`，probe 和真实 4K 新帧均通过；没有声称已重载用户正在运行的 Qoder UI 会话。四个发行 ZIP 的 CRC、逐文件清单和文档包内引用全部通过，包保存在上述回执相邻的 `delivery/` 目录，未发布到市场。

该次复核状态为 **软件及列明实机功能通过，完整画质验收被真实场景／标定材料阻塞**。当次结束时没有待恢复写入和运行中的 AI 调优任务，相机恢复自动模式。未经真实验收，不把 prepared package 或 completed Run 解释为整个目标完成。

## 10 月 29 日继续复验：模式编辑锚点与独立厂商文件

当前新帧已能辨认天花板、灯具、白色吊装设备与红色亮点，不能继续使用此前“现场近黑”的判断。明亮恢复发生在实际效果库加载和 SDK 会话重建前后，但尚未独立确认是照明变化还是配置／会话造成。图像仍有高光溢出、颗粒及模糊，未通过画质签收。

本轮补齐并修复了以下实际问题：

- 本地 adapter 未登记 `tuning_load`，即使板端实现存在也会在调用 SDK 前失败；现已登记并完成实际加载。
- 独立厂商文件的字段绑定此前缺失。当前按实际模板、SDK、模式、布局和四个 CPROC 手动字段建立私有绑定；未开放未知字段、模式或 BLC。真实 JSON 的 `CP_1_2.state=2/1` 分别通过自动／手动 getter、新帧与原版恢复验证。
- MCP 投影遗漏了独立重载的模块哈希等关键证明字段，导致 SDK 已成功而客户端无法核实；现保留这些有界字段。
- 交付判断此前只接受全模块标签，误拒绝 SDK 明确排除 HDR／AF／RGBIR、CPROC 关联只读观测的合法完整声明。现在要求 23 个实际配置模块、3 个有匹配资格的不可用模块、1 个依赖观测严格覆盖全部 27 个编译接口，且源与重载范围完全一致；任意缩小范围仍被拒绝。
- AI 原先只能使用已有数值规则，无法提出合格的模式切换。现在仅允许实际可写、与原生 mode 一致的 AE／AWB／CPROC 布尔开关；模式和数值必须分轮处理。
- 真实曝光验收发现模式切换后仍引用 AUTO 的旧编辑锚点，随后被 `isp_readonly_module_field` 正确拦截。[原始失败及恢复](../.codex/artifacts/camera-repair-20261028/real-ai-mode-exposure-before-edit-anchor-fix.json)保留。现在用 `tuning_get` 建立当前模式的新编辑快照，保留独立的完整原版恢复快照；没有放宽只读检查。
- 原生曝光规则携带实际 SDK 行周期，模型请求 0.02 秒后量化为 `0.020000001415610313` 秒；实际 getter 与配置哈希严格核对。元数据失效或来源不合格时拒绝，不能由型号或帧率猜测行周期。

### 真实模型经已安装插件执行

曝光 Run `86cbe76f-5c21-43ab-849c-6e1be20cd435`：真实 MiniMax-M3／deepseek-v4.1-flash 决策依次关闭 AE、提交量化曝光、恢复。两次调整均完成独立读回、对应配置的新帧；SDK 实际值为 `0.020000001415610313` 秒。原始与终态哈希均为 `e5a5f86b7117f5f9486695a0e81fcebd4c845aa36ec4471053d32cd927060efe`，随后插件显式原版恢复也通过。[曝光完整回执](../.codex/artifacts/camera-repair-20261028/real-ai-mode-exposure.json)。

CPROC Run `a0e4574b-5d92-4000-9a0d-8f73c84a33a2`：真实 deepseek-v4.1-flash 依次关闭自动模式、提交对比度 `1.03125`、恢复。读回与新帧绑定通过，原始与终态哈希均为 `aeac06a403b03c7c4f446dcea54064b4f656286905e640bd02c4bdf69786e309`，插件显式原版恢复也通过。[CPROC 完整回执](../.codex/artifacts/camera-repair-20261028/real-ai-mode-cproc.json)。

这两次 Run 的目标明确指定功能验收步骤和数值，用于证明真实模型、SDK 和恢复流程；不能将它们写成自主发现了最佳参数或画质改善。AWB 原子模式读回已有资格，本轮未新增真实 AI 切换 AWB 的证据。

### 独立文件、安装与验收状态

实验 `e73f0744-a136-42d7-bffd-2be968652ec3` 将实际 CPROC 对比度 `1.0625` 导出为厂商 JSON，SHA 为 `a7abc41dd748e0064faa1ff5f7dc9122414736abc43e1576cbed7c6df2fb4693`。原配置恢复后重新启动 daemon／SDK 图，仅以已归档厂商 artifactId 重载；导出与重载 SDK session 不同，实际模块哈希与源值相同，新帧和原版恢复通过。[独立重载与导出包验证](../.codex/artifacts/camera-repair-20261028/qualified-vendor-fresh-session-reload.json)。覆盖范围是当前公开 getter 的所选模式配置，未知效果库字段和物理标定仍未验证。

真实实验 ZIP 为 62,470,204 字节，CRC、JSON 格式和 5 张原图哈希已核对。操作员记录仅引用用户已说明的“目前无法放置测试卡”，该项为 fail；画质目标缺少测量值。当前交付门禁仅剩 `acceptance_criteria_failed`、`acceptance_measurements_missing`，`workshopReady=false`，未伪造人工好评或 ΔE／SNR／MTF。

Qoder 真实界面确认插件提供的连接器可用、51 个工具已加载、`vision_ai_debug_restore_original` 可见；旧的同名自定义连接器已关闭并保留定义。CLI doctor 实际验证 49 个远端工具与全部能力链就绪，界面另含 2 个连接／版本本地工具。最终包 67 文件、4 个 ZIP CRC、逐文件哈希与 Markdown 本地引用闭包均通过。已安装缓存完整备份后更新，插件版本与 MCP initialize 均为 `1.3.0-preview.1`；无市场发布。

服务端 396 项回归、最新模式提示 14 项回归和 typecheck 通过；桥与宿主包 27 项通过。最终解压包 Python 183 项、HTTP 14 项通过。[8 个交付／工作区／板端源码一致性检查](../.codex/artifacts/camera-repair-20261028/current-board-source-bindings.json)通过，原生二进制与先前已构建、实测版本一致。

另一次不指定参数的真实看图 Run `93460035-a273-4962-bb3b-2add2a71c55e` 识别出灯具、吊装设备与出风口，选择 stop、没有调参，随后完整恢复并采集新帧。[自主 Run 与终态图](../.codex/artifacts/camera-repair-20261028/fresh-visible-final-ai-run.json)保留，`goalSatisfied=false`。模型的能力解释仍不充分：它主要讨论当前活动数值，没有使用已提供的合格模式开关。现已澄清提示中模式与数值的区别，以及首轮三张图通常是同一原图；不能将这次 stop 写成自主调优成功，也不能用模型文字反推设备不支持手动模式或认定光学根因。

最新终态的板端 journal 为 restored、无 cleanupRequired，只有一个相机 daemon，实际加载已绑定的 native／GPIO 组件。[终态板端回执](../.codex/artifacts/camera-repair-20261028/current-terminal-board-state.json)。当前没有运行中的 AI 任务。Qoder 界面证据见[实际连接器复核](../.codex/artifacts/camera-repair-20261028/qoder-installed-connector-ui.json)。

因此完整交付仍未通过：缺少测试卡条件与真实画质测量，没有证实自主调优改善，物理 CFA／曝光时序／帧率也未标定。此次修复和功能验收包保留为准备件，不作为“全部做好”的最终交付；不再要求用户重复确认其已明确无法提供的测试卡条件。

## 10 月 29 日界面复核：交付状态、版本绑定与实际下载

继续核对发现，网页工作台没有读取 `/delivery` 的实际状态，却始终把实验导出按钮标成“下载调优交付包”，也没有显示新 SDK 会话重载、验收失败和材料缺失之间的区别。这是实际界面缺陷，已修复；不能把后端门禁正确解释成整个产品交互已经完成。

“评估与交付”现在显示本实验的实际验收条件、未通过／缺结果项目、厂商文件新会话重载和原版恢复。未通过或状态未确认时，导出按钮为“下载实验记录（未验收）”；仅当项目记录条件齐备时使用交付包名称，仍明确独立画质认证未验证。读取失败或实验 ID 不匹配不会显示旧的通过状态，也不会阻止下载已有实验记录。

参数版本选择同时支持普通候选、AI 运行版本和实际厂商文件；显式保存只更新交付元数据，不加载设备，旧版本验收不会自动延用。厂商 JSON 下载从当前实验固定路径读取，并核对归档文件字节与 SHA；手册可单独下载。实验切换等待异步证据期间，旧界面操作继续绑定旧实验，过期响应不能覆盖新选择。

真实浏览器使用实验 `e73f0744-a136-42d7-bffd-2be968652ec3` 的当前已归档记录做隔离、只读回放；页面显示测试卡缺失、画质结果缺失，厂商新会话重载和完整原版恢复各自保持已记录。产品按钮实际下载了厂商 JSON 和 62,470,204 字节实验 ZIP，落盘 SHA 与原档一致，ZIP CRC 和包内 recorded_fail／workshopReady=false 通过核对。浏览器测试没有 POST 或 SDK 操作，不冒充当前现场执行。[浏览器回放与落盘验证](../.codex/artifacts/camera-repair-20261028/delivery-ui-browser-validation.json)。

![真实记录回放中的交付状态与文件入口](../.codex/artifacts/camera-repair-20261028/delivery-ui-actual-records.jpg)

本机常驻服务已重载，实际 HTML 与工作区源码逐字节一致，真实 `/delivery` 仍返回两个画质验收缺口。[运行中服务验证](../.codex/artifacts/camera-repair-20261028/delivery-ui-running-service.json)。新增 6 项交互回归覆盖失败材料、未知／跨实验回执、项目记录通过与独立认证的区别、显式版本更新、厂商下载哈希和异步实验切换；网页 78 项、全部 Workshop 402 项及 typecheck 通过。前述实机及包验证按原版本保留，本轮未修改 native、板端 Python 或已安装 bridge。整体目标仍未完成，继续保留真实物理与画质限制。

## 完成度审计与当前阻塞

[11 项完成度审计](../.codex/artifacts/camera-repair-20261028/completion-audit-20261029.json)重新检查了实际 RAW／ISP 回执、10 次冷启动、异常恢复、两条真实模型功能链、独立厂商文件、Qoder 界面、网页与浏览器下载、当前源码和 67 个安装文件。已报告的软件功能故障有各自限定范围内的通过证据，不能扩展为所有设备、长期稳定性或整个生产平台的无限范围保证。

2026-10-29 14:00 新采 4K 帧 `496300cf-8515-41f8-9c3f-b060f32e6b53`，SHA 为 `a5f2a9ff3c55491ac89a1858fdb988f66a60a2af0d424f8030d4cd886caf6aaa`。实际画面仍为天花板、灯具和白色吊装设备，没有测试卡；不是沿用旧近黑图。AE／AWB／CPROC 实际读回 AUTO，帧配置哈希与最近完整恢复的原始版本一致。

同一真实条件缺失在连续三轮恢复后的目标执行中持续存在：前两轮分别完成模式／独立文件和网页交付修复，本轮重新采图、复核证据后确认仍无法进行合格画质验收。完整目标状态为 **blocked，尚未最终交付**。继续重复模型 Run、改阈值或生成虚拟色卡不能补足真实场景、物理 CFA／时序与有效画质测量证据。没有要求用户重复提供其已明确无法放置的测试卡，也没有将已完成的功能链替代原目标。

### 15:52 恢复目标后的空闲续用复核

距 14:00 观测约 6,731 秒后，同一 daemon PID 2277800 通过实际已安装插件读回控制并重新采到 3840×2160 新帧；SDK 时间也推进约 6,731.5 秒，图像 SHA 不同，配置哈希仍与完整恢复原版一致。验证中没有 setter、daemon 重启或模型调用，板端 journal 为 restored，无 cleanupRequired。前端源码与 402 项回归对应的状态一致。[空闲续用实测](../.codex/artifacts/camera-repair-20261028/post-idle-fresh-frame-validation.json)。

该证据证明这两次观测间隔后的续用，不是连续采流或内存泄漏长期认证。最新画面仍为天花板、灯具和吊装设备，没有测试卡；实际后端仍为 recorded_fail／workshopReady=false，完整目标继续未完成。上节 blocked 是前一轮审计结果，本轮恢复目标后按新的阻塞复核计数保留状态。

## 完整网页验收入口与大包下载修复

继续审查完整用户路径后，发现之前遗漏了一个易用性缺口：网页只能查看验收状态，保存标准和实际结果仍需 MCP。现已补齐[验收表单模块](../server/vision-workshop/vision-workshop-acceptance-page.ts)，复用原有后端权限、标准版本、图像校验和验收计算，不增加 SDK 操作或更改通过条件。

- 网页可创建场景、照明、观察／测量项目、必验要求、单位、阈值与方法；标准保存为新版本，旧记录不会自动延用。
- 结果只引用当前参数哈希和场景匹配的本实验图像，一次 1–8 张。空白测量保持缺失，输入的 0 保留为数值 0；视觉结论必须有依据，数值结果必须有报告。
- 保存的当前记录可直接查看，并由操作者显式载入草稿继续补充。草稿绑定实验、标准、目标及配置哈希；同一厂商目标 ID 的新配置不能继承旧草稿。
- 采图入口可填写实际场景，便于后续精确绑定；该文字不证明物理卡片或照明满足要求。写入失败保留输入并显示错误，不自动重放。
- 真实浏览器发现长报告在 680 像素窗口撑开页面、复选框过大，已修复换行与布局。复核 document.scrollWidth=680，与窗口宽度一致。

实际产品前后端针对真实实验的隔离副本完成：保存新标准 → 保存部分失败观察 → 复制当前记录继续补充 → 保存带明确报告的软件数值 0 → 刷新／重启后查看持久结果 → 下载手册与 ZIP。0 明确标注为合成软件输入，**不是相机的 ΔE、SNR、MTF 或任何真实画质测量**。真实画质目标留空，测试卡项目 fail，project readiness 始终 false。主服务实验 manifest 的 SHA 前后一致；本轮没有 SDK 或模型调用。[浏览器与真实后端软件验收](../.codex/artifacts/camera-repair-20261028/acceptance-forms-browser-validation.json)。

![隔离副本中保存的失败项目与明确的软件 0 值](../.codex/artifacts/camera-repair-20261028/acceptance-forms-real-backend-review.jpg)

这次还真实复现了下载故障：62,480,559 字节 ZIP 的 HTTP 返回 200，独立读取和 CRC 正常，原 Response.blob() 路径却在浏览器报告 Failed to fetch，30 秒未完成下载。现先按 193 MiB 上限分段读取实际字节，再构造内存 Blob；声明长度、实际总量、空文件、截断与读取错误分别处理。编码响应区分压缩传输长度和解码长度，切换实验或登录身份后拒绝保存旧上下文文件。没有通过修改浏览器安全策略或伪造下载事件解决，也未将磁盘阈值推断认定为根因。

修复后真实产品按钮约 3 秒完成 ZIP 下载，落盘 SHA 与该 HTTP 响应实际发出的字节完全相同；CRC、5 张图和 1 份厂商 JSON 的哈希通过，新标准与实际记录也在包内。手册保留失败、缺失及软件输入的明确范围。[运行中主服务验证](../.codex/artifacts/camera-repair-20261028/acceptance-forms-running-service.json)确认当前 HTML 与工作区源码一致、表单和有界读取已生效，真实实验仍为 recorded_fail／workshopReady=false。

新增 21 项交互／下载边界回归，网页共 99 项，全部 Workshop 423 项和 typecheck 通过，包括合法特殊 criterion ID、配置哈希变化、空白与 0、报告要求、8 张图上限、读取失败、长度错误、实际超限和上下文切换。真实标定画质、自主改善、物理 CFA／曝光时序／帧率仍未通过；本轮成果继续作为修复与验证证据，不作为完整交付完成。
