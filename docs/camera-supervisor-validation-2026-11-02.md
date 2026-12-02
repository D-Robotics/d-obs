# 板端相机 daemon 服务管理与恢复复验（2026-11-02）

本轮发现正常 daemon 虽以 sunrise（UID1000）运行，却仍属于旧 root SSH 会话的
`session-25524.scope`，没有服务负责异常退出后的拉起。这是实际部署的稳定性缺口。
已将它交接给独立的 `rdk-camera-workshop.service`，保留普通用户、私有配置、SDK／native
与效果库身份；正常配置的 `calibrationBindings` 仍为空，没有借此开放标定应用。

## 实现与检查

- 新增 `tools/vision-camera-systemd.py`，只输出 unit，不安装或执行特权命令，不读取或复制私有配置。
  它拒绝 root 账户名、相对／上级路径与换行注入，处理命令参数中的引号、反斜线、空格、美元和百分号。
- unit 使用普通用户、0077 umask、异常退出后延迟2秒重启、60秒最多3次启动及130秒停止等待。
  不继承 SSH 的 loader／D-Bus 环境；现有 daemon 根据私有配置自行准备哈希绑定的 GPIO preload。
  服务重启不重放 ISP 写入、不清除恢复日志，也不覆盖 SDK 资格要求。
- 将工具、测试与维护说明接入平台打包脚本和插件；安装副本仅更新本项的4个文件及清单。
  文件由75增至77，其余安装文件字节不变。未发布至插件市场，未宣称 Qoder 原生 Agent 验收通过。

异常重启、停止及启动限流的语义依据 [systemd.service 官方说明](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html)；
路径与运行账户依据 [systemd.exec 官方说明](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)。
兼容性与实际行为以当前板端 systemd249 的解析和运行结果为准。

## 实机结果

交接前核对19个实验、无活动 AI、相机空闲、无待恢复写入、唯一正确 owner。目标板先通过
`systemd-analyze verify`，再停止确切旧 PID、安装服务并验证健康、账户、cgroup 和代码／配置哈希。
服务已设为 enabled；这只证明启动项配置，不等于实际板端重启验收。

空闲故障注入通过：PID3052652被终止后，服务自动拉起 PID3054642，约3.696秒后经认证健康检查成功；
`NRestarts` 从0变为1，新进程仍为UID1000，属于 `/system.slice/rdk-camera-workshop.service`，
恢复日志字节未变。故障前已停止 SDK 预览并重新探测空闲，未在调参或采集中注入崩溃。

交接后和故障恢复后，均通过真实 SDK 恢复历史原配置、严格哈希回读、采集实际4K PNG、停止；
随后预览复开、再次采集、停止和最终空闲探测也通过。3张图片的下载字节哈希与 SDK／平台一致，
其 tuningHash 均为原配置 `53a1c1a209759db6a1fa315cea7dd1798928cbbda16f47d0eaa90dd0963b923a`。

| 阶段 | 实际帧 ID | PNG SHA-256 |
|---|---|---|
| 服务交接后 | `0c9bdbfb-3801-4722-a0d2-6150ce8df633` | `58a173e51ea0f29323598102828f2b318ebedf36fa4a95372c197448b0e9d138` |
| 异常恢复后 | `7062e499-908e-45e3-9edd-adcf61a5900b` | `83b8174581e2ac208bb7dfe5d1041cb914aa7a66cac67edf0861e228d21b57ea` |
| 预览复开后 | `6db93d71-de87-4b3c-871a-533a3ca38bf8` | `a242bf7e0747bacf10ab1d391d4b48a3f133c1e65a17919644d520fa784ca7d8` |

此外，板端用独立、不触碰 SDK 的临时 unit 实际运行带空格、美元、百分号、引号和反斜线的路径，
验证 Python 收到的 argv 与工作目录均逐字匹配。临时 unit、进程及目录已清理。
本项3个 Python 测试、12个打包测试及 TypeScript typecheck 通过；未用重复全平台 CI 扩大本项结论。

5分钟单消费者连续观察通过：每10秒采样，共31帧、304.662秒，SDK 时间戳逐次递增，
全部尺寸为3840×2160、原配置哈希一致。过程中 PID 和重启次数不变；前后 RSS 均78376KiB，
线程数均10、FD数均48。最终已停止预览并确认 streaming=false、cleanupRequired=false、
writeOutcome=idle。它只验证这一采样范围，不是满帧率、长稳或实时端到端时延验收。

另保留一个待查观察：单次最新采样的 SDK tv_timeval 与随后板端 monotonic 时间数值相差19.640秒，
采样报告在查询前约0.733秒刚更新。这两个时钟的原点尚未取得资格，不能直接宣布存在19秒显示延迟；
也不能仅凭时间戳递增宣布实时性通过。后续需核对时钟域及慢消费者下的 NV12 队列新鲜度，
原始观测见 `preview-clock-observation.json`。
后续已通过受控暂停实验证实慢消费者队列积压，并完成独立修复；此19.640秒数值差仍不能
直接作为显示延迟。最新相机脚本、资格及正常服务证据见
[预览队列修复记录](preview-queue-freshness-validation-2026-11-02.md)。

## 保留的失败与范围

1. 首次目标板 verify 拒绝给 `WorkingDirectory` 添加的引号。发生在交接之前，原进程未停止；
   修正生成器后 verify 和实际 argv／目录运行测试通过。板上其他既有 drop-in 的可执行权限警告未擅自修改。
2. 首次打包测试拒绝未加入归档白名单的测试文件。补齐固定白名单后，12项通过，未放宽资产检查。
3. 首次预览观察脚本错误要求 Sensor 帧号单调递增。当前 NV12 资格明确标记帧号未认证，实际返回0，
   使用 SDK 时间戳判新帧；生产契约本来如此，未修改或放宽 daemon 的判新帧逻辑。
   保留首次失败记录，按实际声明的时间戳及可选非零帧号规则重新观察。

原始证据在 `.codex/artifacts/camera-supervisor-20261102/`：`handoff.json`、
`runtime-validation.json`、`systemd-parser.json`、`preview-soak.json`、`installed-sync.json`、
测试日志与各次失败记录。此前完整 CI 范围见 [全平台 CI 记录](platform-ci-validation-2026-11-02.md)。

本轮解决的是板端进程管理与限定故障恢复。真实暗场／平场／独立照度／灰卡／色卡、
物理 VIN getter 资格、真实 AI／画质验收、Qoder 原生 Agent 调用、物理 USB 断连和板端重启、
长时间运行及全平台线上账号业务流程仍不据此放行。整体任务继续，未作为完整交付。
