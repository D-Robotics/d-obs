# 板端 daemon 服务交接与限定故障恢复

当相机进程随旧 SSH 会话运行、需要人工重启，或准备独占 SDK 诊断时使用。
先识别当前 owner 的 argv、UID、cgroup 和实际服务管理器，不把 nohup 或健康响应当自动恢复证明。

1. 核对全部实验没有活动 AI；显式 probe 确认预览已停、writeOutcome idle、无 cleanupRequired。
   核对持久恢复日志实际结果、唯一 Python camera owner、私有配置模式和 SDK/native/脚本/效果库哈希。
   只读配置或环境时不输出 token；旧 argv/environment 只在维护进程内存保留供失败回滚。
2. 复用 `tools/vision-camera-systemd.py` 渲染普通用户的 system unit。它只输出文本，
   不负责授权或安装；核对用户实际 UID 非0、同名主组、路径存在且账户有权限。
   不凭空复制 SSH 的 LD_PRELOAD、D-Bus、SSH_*、root cwd；现有 GPIO preload 由 daemon 的私有哈希绑定准备。
3. 在停止旧进程之前，用目标板 `systemd-analyze verify` 验证候选。
   当前 systemd249 的 `WorkingDirectory=` 是原样绝对路径，不能加整个值的引号；
   `ExecStart` 则需逐参数引号／反斜线处理，`$` 写成 `$$`，unit 的 `%` specifier 写成 `%%`。
   这些不是 shell 规则。用独立、无 SDK 的临时 unit 实跑字面路径和 argv 验证解析，再清理自己的 unit/目录。
4. 确认目标 service 不存在，不覆盖其他操作者的 unit。向确切旧 PID 发 SIGTERM，等待唯一 owner 退出；
   以原普通用户启动新 service，核对认证健康、真实 UID/cgroup/argv、唯一 owner 和所有冻结文件哈希。
   交接失败则先停止／移除本次新 unit，确认不存在第二个 owner，再用原 argv/environment/账户回滚。
5. 显式恢复既有原配置并严格比对 SDK 实际 readbackHash；采集新图、下载比对 SDK/平台/字节哈希，
   停止并重新 probe 空闲。不能以 systemctl active 代替 SDK 可用。
6. 需要验证异常自动恢复时，只在重新确认空闲后向 unit 的主 PID 注入 SIGKILL。
   核对新 PID、NRestarts 增加1、认证恢复耗时、普通账户、唯一 owner 和恢复日志字节。
   随后重做原配置恢复／新帧／停止／复开／最终空闲；不在未知写入中故障注入或自动重放调参。
7. 保留 `Restart=on-failure`、延时及启动限流。达到限流先查 journal／恢复状态，不无限 reset/start。
   启用开机启动仅证明配置；实际板端重启、USB拔插、SDK挂起和长期稳定需另做验收。
8. 将工具及测试加入打包的固定来源／测试白名单，完整校验安装清单后只同步本项文件并备份。
   无关安装字节保持原样；安装桥与原生宿主工具调用分别验收。

已经纳入 service 的正常 daemon，后续独占诊断必须先 `systemctl stop rdk-camera-workshop`，
在 finally 中用同一 service start 并复查；不要再运行历史 runuser/nohup 重启脚本与 systemd 争抢相机。
异常自动重启不能证明持久 ISP 写入已恢复，更不能清空 cleanup 标记或补造物理标定资格。

实机例证：`docs/camera-supervisor-validation-2026-11-02.md`。其已通过的5分钟观察只覆盖
10秒间隔的单消费者采样；不扩展为满帧率、长稳或画质认证。NV12 frameIdQualification 未认证时，
按实际声明的 SDK 时间戳判新帧，不把0帧号伪造成 Sensor 计数，也不因此放宽时间戳单调检查。
