---
name: edge-setup
description: 当用户要把 RDK 开发板（X5 等）接入可观测平台或学习平台、安装 edge-agent / board-agent、检查板端心跳与离线补传时使用，例如“怎么把板子接进来”“安装 edge-agent”“板子没上报心跳”“端侧怎么接入”“板子通过 Type-C 连电脑了”“edge-setup”。
---

# 端侧接入引导

依赖连接器 `robot-learning`（平台侧板端状态）与 `d-obs`（设备心跳与日志调查）。脚本 `scripts/edge-setup.mjs` 负责一键接入、发现板卡、只读前置检查、深度快照与部署计划；**`bootstrap` 会在用户明确要求接入后修改板卡与 d-obs**（SSH 公钥、时钟、Node、edge-agent 服务、设备注册），其余子命令只读。助手不擅自执行 `bootstrap`，除非用户已确认接入。

## 最短路径：一条命令接入（推荐）

板卡通过 Type-C 连上电脑（或给了 IP）后，直接运行、**不需要任何参数**：

```bash
node <插件根目录>/scripts/edge-setup.mjs bootstrap [--report <out.html>]
```

它依次完成（每步幂等，可重复运行，失败修好后直接重跑）：

1. 发现 USB-C 板卡（`192.168.128.0/24`）；
2. 配置 root 免密 SSH：本机已有密钥则复用；需要密码时用 `--password <板卡密码>`（或环境变量 `RDK_BOARD_PASSWORD`）自动装公钥，没有 sshpass 时用 macOS 自带 `expect`；也可以先手动 `ssh-copy-id root@<板卡>` 一次；
3. 读取 d-obs 连接：优先环境变量 `DOBS_URL`/`DOBS_TOKEN`，其次 WorkBuddy d-obs 连接器桥接缓存的 `~/.config/rdk-platform/dobs.json`（0600，助手调用过 `dobs_status` 即会写入），再次兼容旧 `~/.config/d-obs-agent/connection.json`；需要**管理员**令牌（注册新设备用）；
4. 只读体检（型号/系统/Node/时钟/服务）；
5. 设备 ID：优先 `--device-id`，其次沿用板卡 `/etc/default/rdk-edge-agent` 里的旧 ID，否则按型号+IP 生成（如 `rdk-x5-10`）；
6. 板卡上报地址：d-obs 是 `127.0.0.1` 时自动换成与板卡同网段的本机地址（USB-C 下是 `192.168.128.100`）；
7. 时钟偏差 > 5 分钟时自动 `date -u -s` 校准（无 RTC 时重启后仍需联网 NTP 或重跑）；
8. 板卡没有 Node ≥ 22 时离线安装 v22.12.0（优先本地缓存 `~/.cache/rdk-platform/`，否则从 npmmirror/nodejs.org 下载；`--node-tarball` 可指定本地包）；
9. 在 d-obs 注册设备并签发 token（`--device-token-file` 或环境变量 `RDK_DEVICE_TOKEN_FILE` 可跳过注册）；
10. 部署 `edge-agent.mjs`、`edge-app-metrics.mjs`、`edge-robot-metrics.mjs`、`rdk-edge-agent@.service`，写入 0600 设备 token 与 `/etc/default/rdk-edge-agent`（默认 5 秒采样间隔、60 秒环形缓冲、24h 本地环形日志；`--interval <5-3600>` 可调），启动/重启 `rdk-edge-agent@<id>`；设备 ID 变更时会停用旧单元；
11. 跑 `--once` 冒烟并在 d-obs 确认设备 `online` 且样本入库（报告最近样本指标数）；
12. `--report <out.html>` 时生成**接入自检报告**：每一步作为证据 + 合并板卡深度快照的交互式 HTML（可直接展示给用户）。

常用参数：`--dry-run`（只读预演，先看将做什么）、`--host <ip>`、`--device-id <id>`、`--password <板卡密码>`、`--board-report-url <url>`、`--device-token-file <file>`、`--node-tarball <file>`、`--report <out.html>`、`--json`。凭据只从环境变量/0600 文件读取，不出现在命令行参数、stdout 或报告里。

## 流程（分步 / 排查时用）

1. **发现板卡（USB-C 直连）**：`node <插件根目录>/scripts/edge-setup.mjs discover`（相对本 SKILL.md 是 `../../scripts/edge-setup.mjs`）。它扫描本机 `192.168.128.0/24` 网卡（RDK USB gadget 网段），探测 22 端口，返回候选与可达板卡。实测 X5 通过 Type-C 连接后板卡地址是 `192.168.128.10`、PC 侧是 `192.168.128.100`。
2. **只读检查板卡前置条件**：`node <插件根目录>/scripts/edge-setup.mjs inspect --host 192.168.128.10`。SSH 执行只读脚本，输出：
   - 型号 / 系统 / 内核 / 架构 / Node / Python；
   - 时钟偏差、NTP 同步状态、温度、根分区、内存；
   - `rdk-board-agent`、`rdk-edge-agent@*`、`rdk-board-telemetry-uploader` 服务状态与 token 文件权限；
   - `checks` 与 `hints`（Node 缺失、时钟偏差、磁盘告警、NTP 未同步等）。
   需要结构化输出加 `--json`。
   - **找 bug / 排障时改用深度快照**：`node <插件根目录>/scripts/edge-setup.mjs snapshot --host 192.168.128.10 [--json] [--out <file>]`。单次 SSH 往返（实测约 1 秒）带回：分区温度（thermal-cpu / thermal-ddr）、CPU 频率与 governor、三档负载与进程数、mem/swap、根分区与 inode、BPU ratio、各网卡状态与收发错误/丢包、PSI（内核支持时）、Top 进程（完整命令行）、dmesg 异常行、journal error 行、rdk/hobot 服务状态与 OOM，并给出 `findings`（ok/warn/danger）与 `latencyMs`；`reliability` 段记录 bootId、systemd 状态、看门狗、coredump 数、内核 Oops 数与 edge-agent 重启次数，异常项转为 findings（kernel-oops / coredumps / systemd-state / watchdog / edge-restarts）。只读，不改板卡；`--out` 写出的 JSON 可直接通过 `render-diagnosis.mjs --snapshot <file>` 自动变成报告里的 signals / evidence / gaps（不用手工抄 findings）。
   - **抓瞬态问题**：在板卡上直接跑 `node /opt/d-obs/tools/edge-agent.mjs --once --burst 30`（1Hz 抓 30 秒后一次上报，需已配置 `/etc/default/rdk-edge-agent`）；或 `--dry-run [--burst N]` 只打印样本不上报。常驻 agent 在温度>85℃、磁盘>90%、内存>95%、swap>80%、load1>2×核数、PSI some>50 或 OOM 增长时会自动抓拍 `RDK_EDGE_ALERT_BURST_SECONDS`（默认 15 秒，10 分钟一次，设 0 关闭），并把触发前的秒级样本一并上报：内存环形缓冲 `RDK_EDGE_RING_SECONDS`（默认 60 秒）+ 磁盘环形日志 `ring.jsonl`（默认保留 24 小时 / 上限 32MB，agent 重启后仍在，能从磁盘回溯触发前窗口）+ 一次系统快照摘要（含 `coredumps`/`oops_count`/`watchdog_present`/`systemd_degraded`/`edge_restarts`），能看清「事发前」发生了什么。
   - **应用层埋点（帧率 / 推理耗时 / ROS 节点）**：应用把自己的数值指标写入 `/run/rdk-edge-agent/app-metrics.json`（`RDK_EDGE_APP_METRICS_FILE` 可改路径），agent 每轮读入为 `app_<key>`（最多 12 个，带 ts 且 5 分钟未更新视为过期）。写入助手：`node /opt/d-obs/tools/edge-app-metrics.mjs fps=29.5 infer_ms=12.3 ros_nodes=4`（默认合并已有字段）；Python 直接写 `{"ts": time.time(), "metrics": {"fps": 29.5}}` 原子替换即可。
   - **机器人本体埋点（电池 / 相机 / IMU / 电机 / ROS）**：电池由 agent 直接读 `/sys/class/power_supply/*`（`robot_battery_percent/voltage_v/current_a/temp_c/charging`）；其它本体值用 `node /opt/d-obs/tools/edge-robot-metrics.mjs --auto`（自动相机数量与电池、可加 `--ros2` 统计节点/主题数）或 `node /opt/d-obs/tools/edge-robot-metrics.mjs motor_rpm=1200 imu_temp_c=42` 写入 `/run/rdk-edge-agent/robot-metrics.json`（`--watch 5 --ros2` 常驻刷新，`--reset` 清空），agent 合并为 `robot_*`（文件最多 12 键 + 电池 4 键，5 分钟未更新视为过期）。
   - **云端主动取证（下行命令）**：d-obs 平台 → 设备命令（设备下次心跳认领并回执）：`ping`、`set-interval`、`update-agent`、`capture-burst`（`{seconds: 1–120}` 立刻 1Hz 抓拍并上报）、`snapshot`（板端收一次系统快照摘要：dmesg/journal 错误计数、失败 unit 数、coredump、内核 Oops、看门狗、systemd degraded、edge-agent 重启次数、容量温度内存，并上报 `dmesg_errors`/`journal_errors`/`failed_units`/`coredumps`/`oops_count`/`watchdog_present`/`systemd_degraded`/`edge_restarts`）、`restart-service`（`{unit}` 仅白名单：`rdk-*`、`d-obs-*`、`rdk-edge-agent@*`、`systemd-timesyncd`）。发放入口 `POST /api/ops/observability/collection-workspace/receivers/device-heartbeat/:deviceId/commands`（admin/ops 写权限），查询 `GET .../:deviceId/commands` 看 pending/delivered/ok/failed 与回执文本。
3. **生成部署计划**：`node <插件根目录>/scripts/edge-setup.mjs plan`。输出：
   - 板端前提（Linux arm64、Node.js >= 22、systemd、时钟正确）；
   - 发现与检查步骤；
   - `edge-agent` 一键命令（`ops/edge-agent/bootstrap.sh`）与手动步骤（来自 d-obs 仓库 `tools/edge-agent.mjs` 与 `ops/edge-agent/rdk-edge-agent.service`）；
   - `board-agent` 安装步骤（来自学习平台仓库 `scripts/install-x5-board-agent.sh` 与 `services/sim2real-web/rdk-board-agent.service`）；
   - d-obs 设备 token 获取入口：d-obs 工作台「接入凭据」或管理员发放；令牌只放板端文件，不写进对话。
   - 需要结构化输出时加 `--json`。
4. **检查当前接入状态**：`node <插件根目录>/scripts/edge-setup.mjs check`。它探测学习平台 `/healthz`、d-obs 可达性（`DOBS_URL` / `DOBS_TOKEN`，没有时只报告未配置），并自动发现可达板卡做 SSH 检查（`--host` 可指定）。把结果用表格汇总：平台地址、版本、ready、板端代理配置、d-obs 是否可达、设备数、板卡检查项。
5. **平台侧验证**：
   - 学习平台：`rdk_platform_status`、`rdk_device_discover`、`rdk_board_health`、`rdk_board_onboarding_preflight`。
   - d-obs：`dobs_status` 后 `dobs_query` 查 `GET /api/ops/observability/devices` 与 `devices/:deviceId/samples`；确认设备在线、心跳有样本，且响应里的 `freshness.stale=false`（`ageMs` 小于 `staleAfterMs`）。
   - 如果 `rdk-logs/capabilities` 显示 `targetConfiguration: unconfigured`，说明服务端 SSH 采集目标未配置；需要管理员在 d-obs 侧配置后才能用 RDK 日志调查。
6. **失败排查**：按 `inspect` / `check` 输出的 hint 处理。实测过的真实坑：
   - **板卡没有 Node**：X5 默认镜像 `node: command not found`。离线装法：PC 下载 `node-v22.12.0-linux-arm64.tar.xz` → `scp` 到板卡 → `tar -xJf` 解压到 `/opt/node` → 软链 `/usr/local/bin/node`（`npm`/`npx` 同理），再 `node --version` 验证。
   - **板卡时钟回退到 2000 年**：无 RTC 电池且无外网 NTP 时 `hwclock` 停在 2000-01-01，重启后 `date` 跟着回退。后果：TLS 校验失败；d-obs 丢弃超过 7 天回填窗口的样本（心跳 202 但 accepted=0）。先 `date -s` 校时或配 NTP，重启后复查 `inspect`。
   - **bootstrap.sh 注册 400 `missing_ops_action_guard`**：旧版 `ops/edge-agent/bootstrap.sh` 注册设备时缺 `x-rdk-ops-action: observability` 请求头；当前仓库已修复，旧版本先补头。
   - 其他：板子与 d-obs 网络不通、token 文件权限不是 0600、`RDK_OBS_REPORT_URL` 未带正确前缀、根分区使用率过高（实测 85% 会告警）。
7. **真机诊断**：接入成功后用 `diagnose-board` 技能把真实心跳样本、`inspect` 与 `snapshot` 的 findings（尤其 dmesg/journal、分区温度、Top 进程）汇总成报告，参考 `skills/diagnose-board/references/live-x5-report.json`（真实 X5 数据样例）。实测 X5 的 snapshot 会直接暴露：ntpd 因无外网 DNS 持续报错、USB 摄像头 reset / `uvcvideo Failed to resubmit video URB`、`vision-uvc-camera.py` 长期占用 50%+ CPU——这些都不在浅层 inspect 里。

## 约束

- 不在对话里索要、回显设备 token；只告诉用户放到板端文件（`0600`）。
- `bootstrap` 会改板卡与 d-obs（装 SSH 公钥、校时、装 Node、部署并启动服务、注册设备），只在用户明确要求接入/确认后运行；先跑 `--dry-run` 给用户看计划更稳妥。密码只通过 `--password` 或 `RDK_BOARD_PASSWORD` 传入，不要在对话里回显。
- `discover` 只做 TCP 探测；`inspect` / `snapshot` 只做只读 SSH 检查；不擅自执行安装、注册、写配置等修改板卡的动作。
- 板端离线时 d-obs 只能看到最后心跳/样本；离线补传依赖 edge-agent 本地 outbox（最多 5000 条、7 天内样本）。
