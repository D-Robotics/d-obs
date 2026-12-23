# benchmarks — 可复现实验

本目录把「标准 / 数字 / benchmark」落成可重跑的脚本与原始结果，所有结论都以真机实测为准，不写估算。

## 目录

| 文件 | 作用 |
| --- | --- |
| `run-cases.mjs` | 10 个真机故障注入案例：插件路径（d-obs 只读数据面 + 远程快照，0 次 SSH）vs 强模型手工 SSH 排查 |
| `run-agent-overhead.mjs` | 板端采集开销：d-obs edge-agent vs Netdata（CPU%、RSS、磁盘增长、查询延迟） |
| `results/cases-*.json` | 案例实验原始记录（时间戳、样本、快照、手工探针输出摘要、评分） |
| `results/agent-overhead-*.json` | 开销对比原始记录（逐秒 CPU/RSS 采样） |
| `report.md` | 汇总报告（数字 + 结论 + 边界） |

## 环境

- 板卡：RDK X5（aarch64，8 核，3GB 内存），USB 直连 `192.168.128.10`（`root` 免密 SSH）
- d-obs：本地实例 `http://192.168.128.100:47110`（Mac 局域网地址），数据库 `dobs_plugin_test`
- 时序库：VictoriaMetrics 单机版 `http://127.0.0.1:8428`
  - **注意**：VM 默认 `-search.latencyOffset=30s`，刚写入的点 30 秒内查不到。本地评测启动参数加了 `-search.latencyOffset=2s`，否则插件轮询路径会额外多出 ~30s 的可见性延迟（见 `report.md` 已知问题）。
- 设备：`rdk-x5-01`，edge-agent 1.5.0，心跳 5s；1Hz 轻量采样与上报解耦（独立循环），环形缓冲 60s + 磁盘 ring 24h；断网恢复时用 ring 回填 outbox 缺失的 1Hz 样本（单次心跳 ≤240）。

启动示例（本地 Mac）：

```bash
# 1) VictoriaMetrics
victoria-metrics-prod -storageDataPath=/tmp/vm-data -httpListenAddr=127.0.0.1:8428 \
  -retentionPeriod=7d -search.latencyOffset=2s -loggerLevel=WARN

# 2) d-obs（沙箱里 ps 被禁，测试机用 /tmp/dobs-testbin 的 ps shim）
PATH="/tmp/dobs-testbin:$PATH" \
RDK_CHAT_CREDITS_DB_URL='postgres://d-robotics@127.0.0.1:5432/dobs_plugin_test' \
RDK_CREDITS_ADMIN_TOKEN='admin-token' \
RDK_DEVICE_TSDB_URL='http://127.0.0.1:8428' \
RDK_OBSERVABILITY_HOST='0.0.0.0' PORT=47110 \
npx tsx server/main.ts
```

## 运行

```bash
# 10 个故障注入案例（约 9 分钟；全部注入都可逆并带自动恢复兜底）
node benchmarks/run-cases.mjs

# 只跑某几个
node benchmarks/run-cases.mjs --only io-pressure,camera-offline

# 板端开销：先只测 edge-agent，再加 --netdata 对比 Netdata
node benchmarks/run-agent-overhead.mjs --seconds 60
node benchmarks/run-agent-overhead.mjs --seconds 60 --netdata
```

环境变量：`BENCH_BOARD`（默认 `192.168.128.10`）、`BENCH_DOBS_URL`、`BENCH_ADMIN_TOKEN`、`BENCH_DEVICE`、`BENCH_PG_DB`、`BENCH_OUT`。

## 10 个案例与注入方式

| # | id | 注入（安全可逆） | 预期证据 |
| --- | --- | --- | --- |
| 1 | `cpu-overload` | 4 个 Python 忙循环（90s 自终止 + `pkill`） | `cpu_percent ≥ 40%`、`load1` 上升 |
| 2 | `mem-pressure` | Python 触碰 1.8GB 匿名页 90s | `mem_percent ≥ 70%` |
| 3 | `oom-kill` | `oom_score_adj=1000` 进程持续申请直到被内核 OOM | `oom_kill` 计数 +1 |
| 4 | `disk-full` | `fallocate` 占位 3.4GB 到 >90% | `disk_percent ≥ 90%`（触发告警 → 1Hz pre-trigger+burst 回填） |
| 5 | `io-pressure` | 循环 `dd 128MB + fsync` | `disk_write_kbps ≥ 5000` 或 `cpu_iowait ≥ 10` |
| 6 | `failed-unit` | 新建启动即失败的 systemd 单元 | `failed_units` 比基线 +1（快照字段） |
| 7 | `proc-storm` | fork 600 个 `sleep` 进程 | `open_fds` 比基线 +800 以上、`ctxt_per_s` 上升 |
| 8 | `robot-battery-low` | 写 `robot-metrics.json`：电量 4% / 电压 10.4V / error_code 7 | 样本出现 `robot_battery_percent ≤ 5` |
| 9 | `net-isolation` | `iptables` 丢弃本机→d-obs:47110 出站包 40s | `samples` 响应 `freshness.stale=true` 且 `ageMs ≥ 12s`（missedBeats≥1）；恢复后 ring/outbox 回填，窗口 1Hz 不断档 |
| 10 | `camera-offline` | USB 解绑 UVC 摄像头（`bind` 恢复） | `robot_video_devices` 2→0、`dmesg` USB disconnect |

每个案例的流程：

1. 取注入前基线样本 + 基线远程快照（`failed_units` / `oom_kill` 等做增量对比）；
2. 注入，记录 `t0`；
3. **插件路径**：并发做「样本轮询（`samples` API 真实采样时间戳 + `freshness` 元数据）」和「下发一次 `snapshot` 命令（0 SSH）」，任一命中即算在线检测，记录命中通道（heartbeat / snapshot / freshness）与延迟；
4. **手工路径**：按案例执行 2–3 条专家会敲的只读 SSH 探针（独立 SSH 往返、真实计时），记录命令数、耗时、命中情况；
5. 清理，再取一次远程快照确认回到基线（记录恢复耗时，即回归周期）；
6. 评分：是否零 SSH 命中、检测延迟、快照延迟、恢复耗时；对告警/隔离案例额外检查库内原始行密度（burst 回填 / outbox 补传 / 心跳缺口）。

## 已知边界（写报告时必须带上）

- 板卡时钟与 Mac 偏差约 0.5–1s；检测延迟用板端样本时间 `ts - t0` 计算，因此个别案例会出现 <1s 或负值（如 disk-full 复测 -0.56s，仅代表误差量级），报告里按 ±1s 解读。
- 手工 SSH 路径取「专家最小探针集」而非穷举；不同模型的真实排查路径会更长，但这里不做假设性夸口。
- `samples` API 现在优先走 VictoriaMetrics `/api/v1/export` 返回**真实采样时间戳**（不再用 query_range 的 step 前值把 5s 心跳铺满 1s），并附带 `freshness`（`lastSampleTs/ageMs/expectedIntervalMs/staleAfterMs/missedBeats/stale`，按设备自报间隔优先）。长窗口原始值超过 20 万时才退回 query_range 聚合，那条路径不用于本报告的短窗口。
- `net-isolation` 在线检测靠 `freshness.stale`（阈值 = max(2.5×心跳间隔, 10s)，5s 心跳即 12.5s）；隔离期间远程 `snapshot` 命令无法下发到板端（回执超时，`latencyMs=null`），所以该案例只统计数据面检测与恢复后回填；检测延迟天然比手工 ping 慢（8–12s vs 2–5s），换来 0 SSH 与恢复后 1Hz 完整回填。
- 告警 burst 有 10 分钟冷却：同一轮里 `oom-kill` 触发后 `disk-full` 会被跳过。最终结果中 `oom-kill`/`disk-full` 的 `burst` 字段来自「重启 agent 清空冷却 + 等 15s burst 落库」的单独复测（`meta.mergedReruns` 有记录）；第一次全量运行留档在 `cases-2026-12-23-v1.4.0.json`（旧 agent）和 git 历史里。
- `camera-offline` 依赖板端 `edge-robot-metrics.mjs --watch` 采样 `/dev/video*`；`video_devices` 的 0 值也会上报（之前 `if (videos.length)` 的 bug 已修）。
- `failed-unit` 的 `failed_units` 只在远程快照里出现（心跳样本没有），所以检测依赖快照通道。
- `disk_percent` 心跳（statfs ≈ 81%）与快照（`df` ≈ 85%）仍有口径差（已知问题，见 report §4）。
