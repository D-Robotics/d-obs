# ISPStudio 源码标定引擎接入与复验

## 当前SDK回放与原状态恢复

- 对X5当前functional-gbrg-v2链，先从实际SDK确认手动AE／AWB，记录精确曝光／增益，再采新RAW；AUTO样本缺元数据不能补造。平台在SDK前对缺失、自动模式及数值不匹配返回409／raw_replay_preflight／not_attempted。完整SDK检查仍由板端执行，不能拿元数据可填当物理CFA或曝光测量资格。
- 每轮写入前显式调用tuning_get取得并保存**新的**SDK baselineId与hash；bringup和实验已有baseline指针不能替代这一步。SDK相同、实验同名也不证明旧基线就是本轮原状态。固定AE/AWB后再次读取用于回放的手动基线，结束按写入前的ID严格恢复、停止并probe。
- 页面和插件恢复须明确显示已保存版本的时间／哈希并传baselineId；不要用“当前参数”指代最后保存指针。页面默认恢复也要固定所见ID，空选择不能隐式回退到服务端默认。读取页面不隐式探测或覆盖基线，SDK读回由用户已授权的明确操作触发。对应界面和安装副本检查见docs/preview-stability-baseline-validation-2026-11-02.md。
- 恢复误选旧实验基线时先停止后续试写。读取板端持久isp-write.json中的original及实际哈希，按同一daemon的严格恢复协议恢复，核对独立读回、restored日志和清理状态；不从历史实验猜值，不清日志／标记、不绕过只读保护。当前实机例证及失败见docs/raw-replay-preflight-validation-2026-11-02.md。
- 安装桥返回可能有HTTP status/data包装；MCP失败文本也可能不是JSON。先保存完整回执和isError，再分层解析；解析失败后先核对已持久化设备记录及板端状态，不盲重放操作。

## 数值引擎接入

1. 阅读项目的 `docs/batch_adapter.md` 和 `docs/reconstruction_status.md`，区分源码函数、完整原软件等价及真实标定。已知完整原软件仍有未恢复分支，不能把所有原模式当可用。
2. 固定一份单独安装的数值依赖，保留包内 Python 文件身份和实际依赖版本。以可信服务配置设置 `RDK_VISION_ISPSTUDIO_ROOT` 和 `RDK_VISION_CALIBRATION_PYTHON`；不把本机目录或凭据写进插件/工具参数。
3. 用 `tools/vision-x5-calibration.py --engines` 检查依赖。`vision_calibration_engines` 在当前身份实验内返回状态与源码身份。创建时显式选择 engine，服务器绑定源码包与平台适配器的合成哈希；缺依赖/哈希变化应失败，不能无声回退。
4. 复用现有采集条件、字节哈希和多帧门限，再调用 `tools/vision_ispstudio_calibration.py` 的实际源码函数。BLC 用全帧 Bayer 均值；LSC 用每平面 mesh kernel，至少6×6且明确边界节点；AWB 只用实际灰卡 ROI 均值及增益，不伪造 CC24 色块；CCM 只拟合训练块，固定 WB/曝光，独立检验留出误差。
5. 保持筛查统计与真正输出统计分开：源 BLC 均值不能标成原先的中位数，LSC 的单元中心筛查信号不能冒充边界节点值。四种 Bayer 排列、非方形网格、CCM 留出隔离、错误处理都用实际依赖测试。
6. 运行 `tools/vision-ispstudio-calibration.test.py` 时设置 `VISION_ISPSTUDIO_TEST_ROOT`；运行 `vision-workshop-calibration.integration.test.ts` 另设置 `VISION_ISPSTUDIO_TEST_PYTHON`。不设置依赖而跳过的测试不能报告为已执行源引擎。真实 NumPy/source 计算与真实 SDK 执行分别记证据。
7. 检查已安装插件桥的 engine 白名单、远端工具 schema、manifest 哈希。现有宿主未运行时，只能报告“安装副本桥已验证”，不能报告“应用内工具发现已通过”。RPC 响应可以乱序，断言按 id 匹配。
8. 在无 SDK/model/凭据的独立临时 service 中实测网页选择引擎、上传明确合成的条件文件、创建与计算任务、下载结果，并与服务端结果比对。网页和合成数据不写入真实实验。保存截图，关闭自己创建的页与 fixture 进程。
9. 实机只接受匹配 SDK 的绑定与资格。Arm FW_API_LUT 不是 X5 效果库；X5 LSC 网格、BLC 码值域、CCM 次序/偏移、AWB 增益/模式必须分别核对。缺绑定先报告缺口，不以库加载成功冒充未公开字段的读回。
10. 遮光暗场、独立照度计平场、灰卡和色卡需要实际采集。天花板、普通白墙、数字测试图和低曝光画面不自动取得这些资格。缺素材时仍可完成上述软件检查，但不能宣布四项真实标定或画质通过。

本次软件与现场证据索引：`docs/ispstudio-integration-2026-10-30.md`。
复用插件的[运行说明](../../../../plugins/rdk-camera-workshop/skills/rdk-camera-workshop/references/ispstudio-calibration.md)，不要复制一套硬件消费者。

遇到 ENOSPC 时保留失败日志，只清理本轮可确认归属的临时数据；容量恢复后串行重跑受影响检查。
launchctl bootout 后立即 bootstrap 可能短暂返回错误，先检查服务是否已卸载、plist 是否合法，再有界重试；不能把尝试当已恢复服务。

## 匹配 X5 SDK 的功能资格与恢复

独占诊断前先读[daemon 服务管理](daemon-supervision.md)，识别当前 cgroup／unit；
已管理的 daemon 必须停启同一 service，不再复用旧的直接进程重启脚本。
慢预览或编码期间的旧帧另按[队列新鲜度流程](preview-queue-freshness.md)实测，
启动丢帧、SDK时间戳递增与真正排空队列是不同证据。

1. 复用 `tools/vision-x5-native/diagnostics/qualify_calibration.py`，由正常 daemon 账号独占运行，并由 supervisor 负责停止／重新启动原 daemon。识别实际 Python argv[1]，不要把自己的 `--camera-script` 参数或 runuser 父进程误认作 SDK owner。`read_private_json` 绑定实际 euid，root 不等于正常 daemon 账号。
2. AWB 非格点的探测请求可观察底层写入后的量化，但 wrapper 的严格 `-5` 必须记作拒绝。当前匹配 libvpf 的正 float32 增益实测向下取整到1/1024；只在 SDK 版本、实际库哈希和证据绑定后使用 `gainQuantization` 下发前编码，不删除严格比较或改用浮点容差。对齐后单独写入／回读成功才形成编码资格。
3. 对 LSC/CCM/AWB 做小幅功能写入，分别保留原始字节、两次不同哨兵独立 getter、新帧和 finally 恢复；最后比较整个 normalized 配置、关闭和复开。功能参数不能冒充从真实材料算出的标定结果。
4. 遇到 module_control 返回无效 flags，读取真实 SDK 类型和二进制证据。已检查版本的 vendor getter 未初始化 V0/V1 selector；可选 `MODULE_CONTROL_GETTER=initialized-v0` 请求检查消息尺寸、状态、V0、合法14位及双哨兵一致。新构建必须重新绑定 RAW capture/replay 的 native SHA 并实测，不能直接继承旧二进制资格。
5. 检查 durable original，而非只看当前回读。旧 getter 污染的原始引用可能导致退出时再次错误恢复。保留旧日志和哈希，用独立归档、哈希固定的用户原始配置显式恢复；先记 pending，再经原有完整 SDK 写入、严格回读及新帧验证写 restored。不要添加自动接受当前值／静默清 journal 的通用分支。恢复后验证日志、关闭、daemon 账号、持久配置及平台 probe。
6. 私有配置不能放 `/tmp` 作为最终启动依赖；保留私有备份并原子替换，维护 owner600。新 native 保持在已资格 GPIO shim 的原父目录，不能丢掉 sibling 绑定。Linux protected_regular 可能拒绝 root 直接重写 sunrise 的 /tmp 文件；使用新建临时文件、正确 owner、原子 rename，不关闭系统保护。
7. 新构建实测 RAW 功能帧及普通场景真实 ISP 回放，然后 finally 恢复试验前配置。VIN getter 仍为空实现时，保留 `unavailable_qualified_stub` 与功能 profile 范围，不把采集成功写成 getter 或物理 CFA 已合格。板端壁钟失准时用 SDK 单调时间和本机收据；记录 make 的 clock-skew 警告及实际编译执行结果。

实机修复证据见 `docs/ispstudio-sdk-repair-2026-10-30.md`。BLC 域缩放、LSC 几何和物理标定仍不由以上步骤自动取得资格。

继续排查 BLS 域或 LSC 激活时，复用 `docs/ispstudio-functional-qualification-2026-11-01.md` 的证据与诊断脚本：

- getter 返回成功但 payload 仍为哨兵时，先保留请求／响应数值证据；只能对有效消息头的精确空填充有界重读，每次重新取得完整双读。异常实际值仍失败，不重试写入。
- LSC AUTO 的公共手动尺寸是 inactive 零值。激活 MANUAL 必须从同一私有 SDK 快照原样带入匹配 4×33×33、32/16 段布局的有效尺寸；只允许保留，不开放尺寸编辑。AE/AWB 模式切换后先 tuning_get 重新锚定，再构造后续完整请求。
- BLS 域比较用同一实际离线 ISP 比对改变库参数与改变 RAW 码值的完整输出字节；固定 native/SDK/库哈希并分别报告输入位深和 BLS 域。均匀 Bayer 输入可能使 Gr/Gb 完全不可分，应使用明确非均匀合成输入取得唯一对应，并保存 A1/B/A2；它不证明物理 CFA、暗场或画质。
- 最终 run9 的四倍域与 R/Gr/Gb/B 顺序只适用于该线性 profile，不能自动部署真实标定 binding。常数 LSC 平面的功能请求不是源算法实采标定结果。
- 冷 daemon 的 controls_get 在写入前失败时，控制写入尚未尝试。保留 `controls_preflight/not_attempted` 与实际 adapterCode；真实写入超时仍保留 unconfirmed。正常顺序先点亮，再读控／写控，失败不自动点亮或重试写入。
- MCP probe 是有界投影，完整终态从同身份实验的保存 deviceRuns 读取；不要把投影中省略 facts 误判成板端没有状态。

逐项标定绑定复查见 `docs/calibration-binding-admission-2026-11-01.md`。先显式 probe 保存板端
`calibrationBindings`，再用 readiness 的四项 `calibrationMapping` 和 apply-plan 的 `runtimeMapping`
核对同一 probeRunId、设备及 SDK。总体 `calibration_apply` 只是接口声明。最近探测失败、旧回执缺字段
或模式不匹配保持 unknown，不回退到较早成功声明；已知缺项可保留离线计算，补齐绑定后显式重新探测。
压缩 MCP probe 也保留有界绑定列表及 cleanup/write/streaming 状态，不能只留哈希使 Agent 丢失关键门槛。
网页用隔离 fixture 验证“缺绑定禁用应用 → 新声明后重新探测更新按钮”，不点击假 SDK 的应用按钮，最终确认 writes=0。

输入域接入与实机功能链记录见 `docs/calibration-input-profile-2026-11-01.md`。新结果的 `inputProfile`
必须在 outputSha256 计算前纳入，平台从原任务与归属资产独立比对；只有自洽结果哈希不能证明输入域正确。
旧归档可读但不补造域信息。可选私有绑定应同时检查输入布局／预处理、SDK／native／libvpf／归档库身份。
明确合成数据的源 BLC 计算→真实 SDK 库加载→同 RAW 功能参考→精确恢复只能证明该整数线性功能域；
正常配置仍不能据此获得真实暗场 binding。映射前失败单独报告 `calibration_mapping/not_attempted`，
真实写入后的失败继续 unconfirmed；不要清除先前未确认恢复状态。

大 LSC 表须从真实计算和安装桥验证 model-facing 投影，完整 REST／导出／SDK 参数保持不变。
保留任务、输入／输出及表格哈希、输入域来源、绑定限制，明确摘要不是系数；按 taskId 应用，不能把摘要送回 SDK。
保存完整记录入口，核对跨账号拒绝、原始结果文件哈希及零写入。测试断开进程清理时等待真实 job 目录和忙锁
释放，不用固定20毫秒假设清理完成，也不增加生产写入重试。

继续源 LSC 网格验收时，复用 `docs/lsc-source-sdk-investigation-2026-11-01.md`：

- 核对实际 SDK 私有快照的 32 段 x、16 段 y 及完整图幅，再核对声明的半区布局和源节点定义。
  不从不存在的顶层 width/height 配置字段推断尺寸；以归属输入域、实际 SDK 段尺寸及 SDK 身份交叉检查。
  原始快照尺寸只保留，不开放只读几何编辑；匹配声明不是已证明硬件插值。
- 同时绑定源算法、输入黑电平及当前模块处理条件，输入光源／ROI等只按合法字段白名单匹配。
  在匹配 SDK 中用 unity/gain2 与变换 RAW 的完整输出字节比较黑电平域；本次唯一匹配50码，不能外推其他库。
- SDK 系数独立读回和 SciPy 系数 oracle 相同仍不能替代实际空间响应。保留 A1/B/A2 和预先声明的各通道门限；
  这次 V 的残余比约0.332未通过0.25门限，不降低门限，不把限定 BLC 成功继承给 LSC。
- 对默认处理链的绿色响应不匹配，先区分 GE、DPCC等处理与表格映射。禁止为方便隔离而忽略SDK读回错误。
  此 SDK 关闭 DPCC 后坏点表字段失真，完整写入保持失败；getter内部请求未初始化是静态证据，具体填充语义仍需消息级验证。
- 诊断日志钩子不能依赖未知结构字段，也不能介入 finally 的恢复路径。发生钩子异常时保留恢复失败的原记录，
  先用固定原始归档执行独立恢复、核对实际回读和新帧／复开／停止，再恢复试验；不要把后续恢复改写成前次恢复成功。
- 超大 SDK 应用回执投影保留 calibrationEvidence 中的输出、输入域、SDK、网格／流水线条件和未验收状态，
  不能只留整条回执哈希使插件看不见本次究竟验证了什么。

## 工作台与插件易用性复查

独立服务可能只挂工作台，没有可观测中心。检查实际浏览器的无凭据访问，不能只用带凭据API证明网页可用。配置了管理员凭据时，标准本机入口拒绝匿名并提供本页登录；先验证再保存会话凭据，保持与插件相同身份。默认生产／多用户入口不启用本机表单，不能为截图绕过鉴权。

用隔离、无SDK／模型的fixture验证错误凭据、存储失败和迟到的匿名响应，再登录实际本机服务核对账号实验数量。保留标定类型、引擎及File对象仅限当前实验；不要试图程序填充FileList。引擎503要明确显示并保留选择，不可自动换算法。实际浏览器的文件选择可用系统原生选择器完成，不为测试擅自扩展浏览器文件权限。

窄屏按实际 `innerWidth` 测量；浏览器缩放会使工具设置尺寸与CSS像素不同。嵌套grid可能由折叠的文件表单撑宽，用真实面板宽度和根scrollWidth定位，修正min-content而不是隐藏根溢出。视口测试结束恢复原设置。导入记录不自动叫真实采集，fixture标签始终保留。

核对真正运行的入口与import，而非假设它使用仓库的标准脚本。对已有私有入口只做所需的局部变更、保留私有备份和鉴权回调；重载本机服务后分别检查匿名拒绝、凭据请求、真实浏览器和安装桥。源码绿、安装桥绿、原生宿主验收和生产版本须分别报告。磁盘过低时先检查账本与本轮临时目录，不重放未知写入、不清他人文件；空间变化与失败原因没有直接证据时保留未确认结论。

本轮完整记录见 `docs/platform-plugin-audit-2026-11-01.md`，它明确保留未覆盖的全平台、宿主与稳定性要求。

## 预览断连与宿主运行时的分层复验

把“正在取帧”与“板端可能仍在开流”分开保存。启动请求丢失回执、取帧失败均不能推断停止成功；停止确认前不重放启动。切换实验或开始AI也先处理可能活动的旧预览；停止失败保持限制。失败时清除会被误认作直播的旧图。取帧的成功和异常都检查同一代次与实验，旧请求迟到的异常不能覆盖新预览。用可控延迟、取帧失败、停止失败、切换实验和停止后重开验证，而不只测正常启停。

在安装副本桥上做实机预览循环时，时间戳读取实际 `frame.evidence.sdkTimestampNs`，后续请求显式携带上一帧游标，核对递增并最终停止。新 `tuning_get` 会创建新私有snapshotId，配置哈希变化不能单独证明ISP值改变或恢复失败；比较完整选定模式字段、效果库身份与既有same_configuration语义，保留快照引用，不为“相同哈希”丢掉字段或放宽SDK读回。新快照比较只证明实际比较的两次读回，不倒推未保存的历史状态。

本机服务在线但隧道进程消失时，先确认SSH仍可达与精确进程归属。相同目的地和回环监听的隧道可由用户级服务监督；保持既有认证和最小暴露，不重试设备写操作。分别验证进程终止后新监听、实际平台到设备请求及最终停止；进程恢复不等于物理拔线、板卡重启或长稳通过。

Qoder插件启用、安装桥doctor成功、GUI网络诊断正常和本地Agent认证成功是不同证据。只看本次测试任务的日志，区分模型初始化失败与相机工具失败；没有工具回执不能宣称宿主装配成功。对实际失败的官方域名用无凭据TLS探测区分CONNECT403与服务响应，不上传日志或复制其他应用密钥。需要绕过代理过滤时按界面操作规则取得本次授权；未获答复不保存设置、不执行另备的直连启动器，不把尚未验证的配置方案写成修复。

磁盘不足复验用小型I/O故障注入，不填满真实磁盘。有效清单的迁移落盘失败不能落入JSON／schema损坏的catch；ENOSPC／EDQUOT保持明确的存储不足错误，其他I/O失败也不伪称数据损坏。分别验证锁发布前和迁移期间失败，核对清单原字节未变、锁和队列释放、恢复后迁移可重读、HTTP/MCP不泄漏私有路径与凭据、失败前未调用SDK。设备写入后的真实结果仍查独立账本和板端状态，不能把错误类型修正当作写入结果或恢复证明。

## 源 LSC 的 DPCC AUTO 兼容准备（已实机验证）

复用 `docs/dpcc-pipeline-lsc-validation-2026-11-02.md` 和产品 `apply_calibration_pipeline`，不要继续
假设初始化 GET 消息就能修复 DPCC。有效 BPT/selector 消息探测仍重现 MANUAL+关闭时的模式/数据冲突。

1. 用相同源结果和原空间门限复验，先确认 SDK 私有工厂 ADPCC 表及完整身份。
2. 编译只序列化请求的 `x5_factory_profiles.c`，不替换已合格的相机 native；绑定实际二进制和布局哈希。
   先做纯字节 oracle 和错误表拒绝，再进行设备 setter。
3. probe 保存 `calibrationPreparations.lsc` 的 canonical 排序 JSON profile 哈希；readiness/apply-plan
   必须显示 AUTO→关闭 GE/DPCC 的步骤。平台携带当前声明，缺失/过期/移除均应写前拒绝。
   新 metadata 使用排序哈希，不能改旧 SDK tuning 的 insertion-order 哈希以求一致。
4. 保留最初原始和恢复日志，工厂 AUTO 真 setter→独立完整 active 字段 getter，确认其他模块未变；
   只从之后真实 SDK 生成的新快照构造 LSC+bypass 请求。不能派生虚构 getter，不加字段容差或忽略错误。
   已是 AUTO 则跳过工厂写入；后续失败仍保留首次原始和 unconfirmed，不把错误写后伪称写前。
5. 执行产品调用后在同样处理状态做 unity A1/源网格 B/unity A2，保持各通道0.25门限及A1=A2全字节要求，
   最后恢复完整原始、取新帧、关闭和复开。当前两次产品功能通过仅涵盖明确合成 RAW，不授予真实平场资格。
6. 长期验收实验普通设备账本达到128条会在SDK前拒绝，恢复留证保留至144条；显式恢复/停止不会因留证额度用尽而拒绝SDK。保留证据，先确认原状态
   恢复停止，再新建独立验收实验；不要提高配额、删除旧记录或把拒绝当硬件失败重试。

run1元数据哈希和run3验证脚本漏传声明的失败均保留；修复后run4通过。普通配置不启用诊断绑定。

## CCM/AWB 源结果的真实响应与安装桥验收

先复用本次相同源算法的已知合成 CCM/灰卡输入来验证计算域，再推进现场材料。细节和原始失败保留在
`docs/ccm-awb-platform-sdk-validation-2026-11-02.md`，不能把合成条件继承成物理标定或 AI 画质验收。

- 区分模块枚举：此 SDK 的 CCM wire configMode0→engine MANUAL1，wire1→AUTO2。AUTO 可缓存并回读
  手动矩阵却不参与输出。用 REA 对实际 libvpf/device/engine/libccm 库身份追踪，再用非对称矩阵、同 RAW
  和单位矩阵下的独立变换 RAW 比较；转置参考应明确较差。严格 getter、真实新帧与 A1=A2 全字节检查仍保留。
- 使用显式 `modeProfile=x5-hbn-ccm-manual-zero-v1` 绑定实际 device/engine/算法库，并固定 input/sdk/processing
  条件。不要把 AE/AWB 的 MANUAL1 沿用给 CCM，不从缓存系数 getter 宣称处理已生效。
- 用 `processingProfile` 对实际 SDK WB/LSC/模块开关/偏移做写前校验，大数组只接受准确元素数和 canonical
  数组哈希。不改变模式以迁就不匹配条件，不把另一个数值处理阶段的结果作为同域输入。
- 此 SDK AWB 手动增益要求1..3.996，Q10 floor 仅解决编码，不会让小于1的源相对增益合法。显式
  `gainNormalization=x5-hbn-awb-minimum-unity-v1` 用共同倍率 max(1,1/min(R,G,B)) 保留颜色比例，之后再编码。
  超范围拒绝，不逐通道截断；回执和应用前提必须说明 commonExposureScale 与亮度未验收，现场另验曝光/截断。
- 核对平台实际 registry：SDK 实现、probe 私有绑定和 registry 的 calibration_apply 注册是独立环节。缺注册
  即使 probe 看到绑定也不可应用。只对正确身份的已实现 endpoint 补注册；普通绑定为空仍保持不可用。
- 使用产品 `create_server(config,camera)` 在独占诊断 Camera 上暴露实际 HTTP 处理器，由已安装桥调用同身份
  平台任务的 probe→readiness/apply-plan→tuning_get→calibration_apply。服务 SDK 原始/日志不能被导入的摘要替代；
  本地 ready/done 握手结束后先关闭自己的 HTTP server，再做同 RAW 对照和完整原始恢复。阶段超时保留失败，
  不重试未知设备写入。主 daemon 由 supervisor 在 finally 恢复原 argv/env、账号与持久配置。
- 原测试只等8次 setImmediate 不能证明 WebCrypto 线程池完成，已在全回归观察到误失败。对实际哈希请求/错误
  反馈做有界条件等待；保留首轮失败，不把增加生产写入重试作为测试修复。

- 跨实验恢复历史基线时，恢复回执仍须严格等于固定原始哈希；后续 tuning_get 可以生成新 snapshotId。
  对新读取独立核对全部参数和库身份，不要求会话引用 ID 相同；这只用于观察新快照，不放宽生产 setter/getter
  或恢复比较。已知有格点矩阵通过不授予任意 CCM 系数的硬件量化资格，下一轮需对正负非格点参数独立验证。

## CCM 非格点精度与灰轴保持

复用 `docs/ccm-precision-validation-2026-11-02.md` 和其中源任务、纯 SDK codec oracle 与像素证据：

1. 先核对冻结源的量化域，此源 CCM 为1/256且保持行和1；SDK算法调用的是 S0507，不从浮点 getter 推断硬件精度。
2. 对匹配 libccm/libcommon 用 REA 追踪真实数值转换和全零矩阵跳过分支，保存完整 Evidence；只在同一身份
   注册明确 coefficientQuantization，继续保留 input/sdk/processing/MANUAL0/range 前提。
3. 用实际 libcommon 的纯函数验证正负格点、半步和 float32 邻值。SDK乘128及加0.5都是float32，不用Python
   半偶 round 替代。独立加载要提供实际 libalog→libebase 及 libm，不伪造日志符号，不把导入失败当相机故障。
4. 编码后超出算法可重新接收的端点、非有限和全零矩阵写前拒绝。源输出不能改写；原／编码矩阵、行和及码值修正
   进入完整回执和 MCP 有界摘要。数值误差不是 ΔE，不能据此称物理画质通过。
5. 逐项Q7会破坏部分源行和；需要中性轴保持时显式选择 row-sum profile，在最近可表示行和约束下最小化系数平方误差，
   只用矩阵，不用训练/留出块作修正选择。用独立整数邻域穷举验证算法，不只写镜像测试。
6. 经已安装桥实际应用源任务后做同RAW的单位A1/候选B/独立编码RAW参考/转置及半偶参考/A2。灰阶坡道比较
   预先固定内部ROI的全部字节，块边界的解马赛克伪色不能冒充中性轴损失；A1/A2继续比较全帧字节。
7. 同一Camera、耐久原始和恢复日志贯穿多次写入；独立验证全零/错误codec在写前拒绝，最后完整恢复、新帧、关闭、
   正常daemon重启及普通平台恢复/复开。纯数值通过、像素域通过和光学画质资格继续分开，普通配置不复制合成绑定。


## 平台存储故障下的恢复与留证

先在隔离服务与存储中重现 144 条记录和 ENOSPC/EDQUOT，确认是否在 SDK 前误阻止恢复；不要填满真实磁盘。
显式恢复/停止只读完整原子 manifest，并校验账号、已保存版本、设备身份与独占；不把此读取路径用于普通写入或 AI 准入。
SDK 成功后回执写入异常，分别记录实际回读/停止状态与保存未确认，不盲目重试 SDK，也不补一条矛盾的设备失败。
尤其验证“记录已提交、同步随后 EIO”：不能从异常断言回执从未保存。HTTP/MCP 应保持错误，网页说明先核对已有记录。
MCP 的响应哈希只是内容身份，不附加虚构的已归档回执链接。实际 SDK 错误仍保留原失败，不套用恢复已完成。
再用已安装桥与真实正常 SDK，在隔离历史/锁故障下逐项恢复及停止；最后探测空闲、无清理项、写入状态 idle。
恢复留证原子链已复验不代表整机磁盘故障、断电、长期稳定性或物理标定画质通过。详细证据见本轮恢复与存储复验文档。


## AI 开始前的容量与续调交互

同时检查 readiness、workflow、页面轮数与实际 start；不能只验证执行器会拒绝已满账本。
用接近边界的真实保存记录复核：开始前为初始化快照、每次调整、各次最佳状态回读留出普通记录额度，
终态恢复仍使用独立恢复留证范围。以六轮、每轮验证最佳状态的隔离执行核对预算，不能只测拒绝。
服务端同一检查还需覆盖原图/调整/终态图数量、每图最大字节、完整原始/最佳配置及元数据、全局配置额度。
readiness 只提供保存状态下的可行轮数，不预分配磁盘，不宣称设备在线；start 必须重新检查再取设备 lease。
页面只展示可行轮数，满额禁用需新留证的设备操作，保留停止/恢复/只读查询。续调表单只预填设备与目标，
不要复制旧验收状态或把新建实验当作实际恢复证明。浏览器 fixture 禁止所有 POST，并核对 SDK/model 调用为零。
