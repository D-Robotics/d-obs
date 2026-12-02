# 离线实验包与原生ISP导出复验

2026-11-02。证据：`.codex/artifacts/offline-bundle-20261102/`。
本轮验收当前已保存实验的离线导出，不需要板端在线；没有启动模型、SDK或修改实验参数。

## 已确认并修复的问题

真实历史原生ISP实验66cdd77e-97d9-4488-8513-f672d54c82e4中，模型曾实际请求CPROC对比度patch，
运行记录保留requestedPatches、独立readbackHash、模型观察图来源和最终streamVerification。
修复前实际HTTP实验包CRC及资产哈希通过，但独立AI报告漏掉上述字段；手册逐轮表只处理UVC requestedValues，
原生patch轮会被写成“没有新参数写入”。native-before-fix.json保留9处报告字段缺口；这是平台导出问题。

现保留原生patch的path/value/reason、配置读回哈希、采流验证、失败阶段及模型观察图的源图／预览图尺寸与哈希。
只投影已知字段，不导出模型图像Base64、私有token或任意adapter附加字段。
缺少旧版采流状态时写unverified，不推定为成功。
手册逐轮表显示原生请求及独立配置回读哈希，不用请求值冒充字段实际回读。
历史恢复文案限定为“本次运行终态”，不再声称当前设备仍是当时参数；采流失败与参数恢复分别记录。

改前新增回归2项失败（全文件12通过／2失败），改后14项通过。
最后33个相机测试文件492通过、0失败、0跳过，typecheck与目标diff检查通过。
实际ISPStudio源码依赖启用；当前server/shared/package等源码哈希与最后门禁保持一致。
未用上轮全平台Node22／Node25结果冒充本轮新源码的全量执行。

首次临时HTTP脚本误以为存在ai-debug/index.json，实际格式为ai-debug/<runId>/三个文件，
因此停在错误断言；first-harness-failure.json单独记录此脚本问题。没有为其增加虚假索引或修改产品契约。

## 实际HTTP与文件核对

| 实验包 | 字节数 | 核对结果 |
| --- | ---: | --- |
| 原生ISP历史实验 | 61,658,170 | ZIP CRC、全部归档资产、原始／最佳参数JSON及报告字段通过；报告缺口为零。 |
| 当前RAW／视觉／恢复实验77f81fca-59e6-40b6-aca9-fa3541754695，含RAW | 80,894,561 | 25条ZIP目录、15份资产哈希通过，含3份RAW、8张相机图和4张ISP输出。两条历史AI报告及参数文件齐备。 |

两个实际HTTP导出均核对manifest.experiment与导出前后服务记录完全相同；匿名及错误凭据403。
厂商文件、图像及RAW的归档字节与清单SHA-256逐项核对，目录无重复或路径逃逸；没有用HTTP 200代替字节验收。
原始与最佳参数文件另记录文件SHA-256及配置hash；本次原生实验两者匹配。

## 实际网页与安装插件

本机开发服务受控重载一次，19个实验逐对象不变，无活动AI，私有服务入口字节不变。
真实网页登录后打开“评估与交付”，明确选择“包含原始RAW文件”，点击“下载实验记录（未验收）”。
浏览器下载完成事件确认落盘 `/Users/d-robotics/Downloads/vision-workshop.zip`：

- 字节数80,894,561，SHA-256 `88d8448af9e5492a067dc59f2f61ed2366cd9dcb734709b9f398f65bab071192`。
- 落盘ZIP独立CRC通过，25条目录与HTTP导出一致，15份资产逐字节哈希相同。
- 落盘manifest中的实验对象与当前REST记录完全相同；3份RAW均在包内。
- 页面、delivery.json仍是workshopReady=false、qualityVerification=unverified，没有变成已交付tuning。
- 已安装stdio桥发现50工具，export(includeRaw=true)返回同实验受保护下载地址且不回传大段Base64。
  这不是Qoder原生Agent验收。

浏览器折叠summary的DOM角色为generic，button角色定位不匹配；按实际截图位置展开后继续。
该自动化定位问题不记为产品故障。验收标签页最后关闭，下载的未验收记录包保留，原平台素材不变。

为大包下载留空间，前轮已结束的139,300,512字节诊断副本无损压缩为8,530,559字节。
解压SHA-256与原字节一致，见ai-runtime-current-20261102/diagnostic-copy-compression.json；
仅处理自建诊断副本，没有清理平台或板端原始数据。

## 交付边界与下一步

本轮验证已有真实证据的导出与保真，不是新的模型推理、相机采集、物理标定或画质验收。
板卡USB连接、Qoder原生宿主、生产SSO及现场画质条件仍未通过，整体保持进行中。
列表请求当前还返回完整实验对象，前轮19份记录的格式化诊断副本达139MB；
下一步应实测列表传输与加载，确认是否需要让网页和插件只取列表摘要，再按需读取完整实验。
