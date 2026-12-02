# Workshop 2 候选与交付

复用 [现场手册](../../../../docs/vision-workshop-workshop2.md)、`vision-workshop-delivery.ts` 和现有 Studio 交付面板。以下流程已通过隔离软件测试；目标板 SDK 链接、真实加载与画质须另取实机证据。历史采图与本轮候选验收分别查证，不把旧的“尚未接好”延续为当前设备事实。

1. 明确选定交付目标。普通候选、AI best、厂商效果库各有服务器生成的标识。保存观察记录不得暗中改选目标；丢失已选目标不能退回其他候选。
2. 为实际场景保存验收计划，写清光照、必需项目、单位、方法和阈值。新计划有新版本 ID，旧记录不能自动通过新计划。数值结果由服务器比较；视觉结论须有操作员文字依据，缺项保持 incomplete。
3. 记录本实验的实际图像。读取文件再次校验字节哈希，至少一张图须匹配选定参数版本与场景；跨账号、跨实验、未知图像或破损字节均拒绝。测量报告与操作员结论保存来源，不能升级成独立认证。
4. 原生 SDK 快照属于会话恢复引用。生成厂商候选需私有 `effectLibraryExportBinding` 绑定 SDK、模式、原模板、基线模块及字段映射；映射必须覆盖全部实际变化并验证范围和数组形状。缺绑定或遗漏字段时阻断生成。
5. 导出后校验并归档真实 JSON 字节，账本仅保存元数据。下载和 ZIP 再次读取、校验哈希；重复归档也重读原文件。完整实验包包含 `delivery.json`、精确 vendor JSON 与手册。
6. 加载厂商候选显式传 `artifactRole: vendor_effect_library_candidate`。只有对应私有生成回执、SDK 独立 getter、真实新帧和匹配参数身份才能形成加载记录。旧协议加载相同字节不能自动取得该资格；新 session 资格还须有实际 native pipeline open 边界。
7. 写入或恢复失败后保留栅栏。成功查询/probe 不能清除先前未确认恢复；恢复原始版本须有匹配原始 hash 的实际回读与新帧。交付页只汇总已存证据，不执行探测或硬件操作。
8. 下载手册时从实际计划和记录重算结果，保留不完整项、原始版本、候选/图像哈希和恢复状态。`workshopReady` 的范围是项目记录链，不代表独立质量认证。

回归运行 `vision-workshop-delivery.test.ts`、`vision-workshop-delivery-reload.test.ts`、`vision-workshop-export.test.ts` 与 Python ISP/camera/HTTP 测试。发布正式候选后，还要在实际 Node 下测试编译 JS 和成对账号桥；源码测试不能替代部署产物测试。

Studio 验证包含账号切换后正文读取的晚到响应、精确 JSON/Markdown 下载及中英窄屏。折叠 `details` 后 Tab 循环只计算实际可见控件，嵌套相机窗口的 Esc 只关闭相机并归还焦点。通用 DialogShell 的隐藏末控件不能作为最后一个可聚焦元素。

## 网页标准、实际结果与下载（2026-10-29 已验证）

网页使用 `vision-workshop-acceptance-page.ts`，复用现有 acceptance-plan／acceptance-records。
先填写实际场景、照明、必验项目；数值项目明确单位、方法和阈值，不预填通用画质通过值。
新标准有新 ID。选择当前配置哈希与场景匹配的 1–8 张实际图，再保存真实观察／测量。
空白不转换成 0，观察结论须有说明，数值须附报告。允许只保存已知失败，未填写的必验项
仍为缺失。显式复制当前记录才载入已有结果，草稿还要绑定 target.hash，不能仅绑定稳定
vendor target ID。合法的 constructor／toString 项目 ID 用无原型字典保存，避免对象原型键冲突。

用隔离副本验证表单写入和导出：复制真实归档记录及校验过的资产，在独立目录运行实际
产品 service／routes；只启用标准、记录、目标选择的元数据 POST，SDK 与模型适配器为空。
清楚标注软件 fixture，合成数值不能当真实测量。核对主数据未变、保存记录、导出 manifest／
delivery／手册、实际落盘及资产哈希。网页实测长报告与 fieldset 在窄窗口的布局，不能仅凭
DOM mock 判定没有横向溢出。

HTTP 200 不证明浏览器下载成功。当前页面已将失败过的 Response.blob() 改为有界流读取，
检查声明与实际长度，累计最多 193 MiB，再创建内存 Blob。后端 ZIP 数据上限是 192 MiB，
留有界归档头空间。Content-Encoding 不是 identity 时，Content-Length 是压缩传输长度，
不直接与已解码字节相等比较；实际累计上限始终生效。图像／厂商文件另核对其归档哈希。
保存前核对当前实验与登录身份，切换上下文不得落盘旧文件。用真实按钮及下载完成事件
取落盘路径，与该次 HTTP 实际输出哈希、ZIP CRC 逐项比对；不得以接口 200 或提示替代。


## 原生ISP历史导出的证据完整性

分别选真实含requestedPatches的历史Run与含RAW实验，核对独立report.json、手册逐轮表、完整manifest三者一致。
原生patch路径／数值／理由、独立readbackHash、模型观察图的源图与预览哈希、失败阶段和final.streamVerification均需保留；
不能因只识别UVC requestedValues就写成没有参数写入。投影只保留已知字段，不带私有adapter附加字段或模型图像Base64。
历史配置恢复限定于该Run终态，缺旧采流字段保持unverified，采流失败与配置恢复分别报告。

ZIP实际目录为ai-debug/<runId>/original_tuning.json、best_tuning.json及report.json；不存在的快照按实际省略。
不要在验证脚本中假设另有index.json。浏览器明确选包含RAW后，等download完成事件并核对落盘文件，
逐项比较当前REST、manifest、CRC、全部资产SHA和参数文件，不跨请求要求动态exportedAt的整包hash恒定。
保留未验收状态；导出成功不等于新的相机、模型或画质通过。


## 新构建不能继承历史宿主验证

每次新候选默认宿主安装／原生Agent／硬件均未验证。历史安装回执单列，并明确不适用于当前候选字节；
同一版本号、旧宿主安装或本机stdio自检不能自动把新包标成verified。
重新生成各宿主的市场包与单插件包，逐项核对CRC、77等当前清单数、字节／SHA、私有信息、移动路径和关键恢复说明。
安装副本若有已知手动文案差异，记录精确差异并按当前规范源正文核对，拒绝其它意外变化，不能盲目要求全部字节相同后回退正确源码。
候选CLI连接实际服务的自检只证明协议与目录，仍需原生宿主的安装发现和真实工具调用回执。
