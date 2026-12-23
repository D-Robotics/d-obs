# Benchmark 报告：可观测平台（插件路径 vs 手工 SSH / edge-agent vs Netdata）

- 日期：2026-12-23（真机实测）
- 板卡：RDK X5 V1.0（aarch64，8 核，3GB 内存，kernel 6.1.83），USB 直连 `192.168.128.10`
- 采集端：d-obs edge-agent **1.5.0**（5s 心跳、1Hz 环形缓冲 60s、磁盘 ring 24h/32MB、采集与上报解耦、恢复时 ring 回填）
- 服务端：d-obs 本地实例 `192.168.128.100:47110` + PostgreSQL `dobs_plugin_test` + VictoriaMetrics v1.159.0（`-search.latencyOffset=2s`）
- 设备：`rdk-x5-01`（agent 1.5.0，自报 `intervalSeconds=5`）
- 原始数据：`benchmarks/results/cases-2026-12-23.json`、`benchmarks/results/agent-overhead-2026-12-23.json`
  - 旧版留档：`benchmarks/results/cases-2026-12-23-v1.4.0.json`（agent 1.4.0）、`cases-2026-12-23-preliminary.json`（首轮）

> 复现方式见 `benchmarks/README.md`。所有数字来自上述 JSON，不是估算。
> 合并说明写入 `cases-2026-12-23.json` 的 `meta.mergedReruns`：`net-isolation` 用加宽回填窗口后的完整复测记录；`oom-kill` / `disk-full` 的 `burst` 字段用「重启 agent 清空 10 分钟告警冷却 + 等待 15s burst 落库」后的单独复测值。其余字段来自同一轮全量运行。

## 1. 结果 A：板端采集开销（同一块 X5，60s 窗口，逐秒采样）

| 指标 | d-obs edge-agent 1.5.0 | Netdata v2.13.1（默认配置） | 对比 |
| --- | --- | --- | --- |
| CPU 平均（进程树，占单核%） | **2.7%** | **15.1%** | 约为 Netdata 的 1/5.5 |
| CPU 峰值 | 8.4% | 30.3% | |
| 常驻内存 RSS（均值 / 峰值） | **78 MB / 79 MB** | **437 MB / 438 MB** | 约 1/5.6 |
| 进程数峰值 | 1 | 18 | |
| 磁盘增长 | 1.2 MB/h（ring 24h 上限 32MB） | 60s 落盘 ~29KB（var 目录 4.1MB；dbengine 刷盘有周期，437MB 主要在内存缓存里，不能当长期磁盘速率） | 口径不同，仅作量级参考 |
| 查询延迟（本机） | d-obs 样本宽表 API（500 点 × ~32 指标）中位 **17 ms**（冷查询 102 ms） | Netdata 本机 API 单图表 60 点中位 **3.7 ms** | 载荷不同，仅作量级参考 |

说明与边界：

- 1.5.0 把 1Hz 采样拆成独立循环并加了恢复回填，开销与 1.4.0（2.2% / 72MB / 0.9MB/h）在同一量级；1.4.0 记录保留在 `agent-overhead-2026-12-23.json` 的 `edgeAgentV140`。
- Netdata 是**默认配置**（无 netdata.conf，go.d / python.d / apps / ML 全开，未调优），也是 `kickstart` 装完的默认体验；关闭 ML/go.d 后会明显更轻，本次没测调优后的数字。
- 两者定位不同：Netdata 是通用系统监控（1s 粒度、成百上千图表、自带看板与告警），edge-agent 只采板级 + 机器人语义 + 可靠性 32~43 个字段，换来的是低开销和与 d-obs 诊断/学习平台同一条数据契约。
- 板端 curl 调 d-obs 带 admin token 会 403（admin token 被服务端限制在回环访问，属于预期安全行为），所以 d-obs 查询延迟在服务端本机测，Netdata 在板端本机测。

## 2. 结果 B：10 个真机故障注入案例（插件路径 vs 强模型手工 SSH）

每个案例的插件路径 = **0 次 SSH**：并发「轮询 d-obs 设备样本 API（真实采样时间戳 + `freshness` 元数据）」+「下发一次远程 `snapshot` 命令并等回执」。手工路径 = 专家会依次敲的 2–3 条只读 SSH 探针（逐条独立 SSH 往返、真实计时）。

| # | 案例 | 注入 | 插件在线检测 | 检测延迟 | 远程快照 | 手工 SSH | 恢复（回归周期） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `cpu-overload` | 4 核 Python 忙循环 | ✓ heartbeat | 4.55 s | 4.83 s | 2 条 / 0.99 s（2 命中） | 14.2 s |
| 2 | `mem-pressure` | 占用 1.8GB（mem 25%→84.6%） | ✓ heartbeat | 5.59 s | 5.40 s | 2 条 / 0.85 s（2 命中） | 3.8 s |
| 3 | `oom-kill` | `oom_score_adj=1000` 进程被内核 OOM 杀 | ✓ heartbeat | 5.75 s | 10.75 s | 2 条 / 0.81 s（2 命中） | 8.4 s |
| 4 | `disk-full` | `fallocate` 3.4GB（disk 85%→92%+） | ✓ heartbeat | 0.53 s | 1.46 s | 2 条 / 0.81 s（2 命中） | 3.7 s |
| 5 | `io-pressure` | 循环 `dd 128MB + fsync`（iowait→25%） | ✓ heartbeat | 0.53 s | 1.10 s | 2 条 / **16.00 s**（2 命中） | 14.1 s |
| 6 | `failed-unit` | 新建启动即失败的 systemd 服务 | ✓ heartbeat | 0.82 s | 1.61 s | 2 条 / 1.15 s（2 命中） | 3.5 s |
| 7 | `proc-storm` | fork 600 进程（open_fds 5088→8800） | ✓ heartbeat | 0.52 s | 4.50 s | 2 条 / 0.93 s（2 命中） | 3.7 s |
| 8 | `robot-battery-low` | robot 指标电量 4% / 10.4V / err 7 | ✓ heartbeat | 0.52 s | 1.62 s | 2 条 / 0.77 s（1 命中） | 3.8 s |
| 9 | `net-isolation` | iptables 丢弃到 d-obs:47110 出站包 40s | ✓ **freshness** | 12.20 s | 超时（隔离期命令到不了板端） | 3 条 / 2.25 s（3 命中） | 5.9 s |
| 10 | `camera-offline` | USB 解绑 UVC（video 2→0） | ✓ heartbeat | 7.53 s | 0.68 s | 2 条 / 0.74 s（1 命中） | 4.3 s |

汇总（来自 `cases-2026-12-23.json` 的 `summary`）：

- **一次远程解决率 10/10 = 100%**（不敲 SSH，仅凭 d-obs 数据面 + 远程快照命中预期证据）
- 平均检测延迟 **3.85 s**（最短 0.52 s，最长 12.20 s；含 5s 心跳相位与板端时钟偏差 ±1s）
- 平均远程快照延迟 **3.55 s**（9 个案例有回执；`net-isolation` 隔离期间命令无法送达，记 null）
- 手工 SSH 对照：平均 **2.1 条命令 / 2.53 s**（但 io 压力下探针自身被拖慢到 16.0 s）
- 平均恢复确认耗时 **6.52 s**（每轮用一次远程快照确认回到基线）

案例里值得单独说的证据：

- **告警 1Hz 回溯（oom-kill / disk-full）**：告警触发后 agent 把「前 60s 的 1Hz 环形缓冲 + 15s 1Hz burst + 1 次快照」合并上报。复测窗口内 `oom-kill` 107 条样本、告警前 `preTriggerSamples=75`、注入后 30 条；`disk-full` 101 条、`preTriggerSamples=76`、注入后 17 条（含心跳与 ring 的毫秒级重叠样本，`minGapMs` 3–12ms；窗口最前 ~10s 只有 5s 心跳，所以 `maxGapMs≈5s` 出现在开头，不是回填缺口）。`oom_kill` 计数 +1 且快照 `dmesg` 直接带回 `Out of memory: Killed process ... (python3)`。
- **net-isolation（已从缺口变为可检测）**：在线期数据面看到的是 `freshness.stale=true`、`ageMs=12.7s`、`expectedIntervalMs=5000`、`staleAfterMs=12500`、`missedBeats=1`（阈值 = max(2.5×心跳间隔, 10s)），检测延迟 12.20 s。恢复后首个成功心跳回填了隔离期的 1Hz 样本：窗口内 28 条样本、`apiGapsOver4s=[]`、库内原始行 `maxGapMs=1002ms / minGapMs=318ms`、`outboxLinesAfter=0`。隔离期间远程快照命令收不到回执（`latencyMs=null`），所以该案例不算快照通道。
- **io-pressure**：手工探针里的 `iostat -x 1 2` 在 I/O 压力下自身跑了 ~14 s（总 16.0 s），而遥测样本 0.53 s 就检出 iowait 25%——诊断与故障负载解耦的价值在故障时反而更明显。
- **camera-offline**：`robot_video_devices` 2→0 被检出（7.53 s，依赖板端 `edge-robot-metrics --watch 5` 的刷新周期）；上一轮已修 `video_devices` 0 值不上报的 bug。
- **proc-storm**：`open_fds` 5088→8800（+3712），`ctxt_per_s` 15021，快照 4.50 s 返回。
- **failed-unit**：`failed_units` 4→5 只在远程快照里出现（心跳样本没有），检测依赖快照通道，0.82 s 检测 + 1.61 s 快照。

## 3. 怎么解读「插件 vs 强模型自己 SSH」

实测不支持「插件绝对更快」这种简单结论：

- **纯延迟**：手工 2 条 SSH 探针 0.7–1.1 s 就能拿到证据，比插件 0.5–12 s 更快或相当；这是实话。`net-isolation` 尤其明显：手工 ping 2.3–4.9 s 就能确认，插件靠缺失心跳推断需要 ~12 s。
- **插件赢在别处**（本次实测能支撑的）：
  1. **0 次 SSH**：模型全程不接触板子 root 凭据；板卡只需单向出站上报 + 轮询回执。手工路径每条命令都是 root 全权。
  2. **不在场的历史**：告警时自动回填 60s 1Hz pre-trigger + 15s burst（oom/disk 实测），SSH 只能看到当下。
  3. **断网不丢数据**：隔离 40s 期间 1Hz 采样与上报解耦，恢复后回填到 1Hz 连续（maxGap 1002ms），手工路径只能事后看 outbox/journal。
  4. **固定口径、可比对**：32–43 个字段固定命名、按 5s 入库；同一指标能跨时间/跨板对比，手工输出是文本要二次解析。
  5. **诊断不被故障拖慢**：io 压力下 SSH 探针 16.0 s，遥测 0.53 s 检出。
  6. **快照即证据包**：一条命令 0.7–10.8 s 带回 42 项（dmesg/journal/failed_units/oom/outbox_pending/ring_last_age_s 摘要），可直接进报告/存档。
- **插件没赢的**：单点、当下、已知原因的小问题，强模型 SSH 更快更直接；链路隔离类的「在线检测」延迟由心跳周期决定（12.2s vs ping 2.3s），只是它同时覆盖了 0 SSH 与恢复后数据完整性。

## 4. 已修问题与待办

本轮已修（对应上一版报告的待办）：

- **采集与上报解耦**：1Hz 轻量采样从主循环拆成独立循环；上报 15s 超时/失败、告警 burst 都不再阻塞采样（`tools/edge-agent.mjs`）。
- **网络隔离在线可见性**：`samples` API 返回 `freshness`（`lastSampleTs / ageMs / expectedIntervalMs / staleAfterMs / missedBeats / stale`）；agent 心跳自报 `intervalSeconds` 并落到 `studio_devices.heartbeat_interval_seconds`，标称间隔优先于时间戳中位数（避免 1Hz 回填把 5s 心跳误算成 1s）。配置见 `server/monitoring/device-registry.ts`。
- **断网恢复回填**：outage 期间 1Hz 样本写入本地 ring；恢复后首个成功心跳把 ring 中 outbox 缺失的样本（≤240，从失败前一个心跳周期起）合并上报；服务端 upsert 改为 `metrics = old || new`，回填的 27 键轻量样本不会覆盖同时间戳的 32 键完整样本。
- **samples API 不再伪造 1Hz 网格**：`queryDeviceSamplesFromTsdb` 优先走 VictoriaMetrics `/api/v1/export` 返回真实采样时间戳，只在原始值总量 >20 万时回退 `query_range` 聚合（`server/monitoring/device-tsdb.ts`）。
- **并发 schema 竞态 503**：`ensureSchema` 之前每个请求都 `alter table ... drop/add constraint`，并发下撞 `constraint already exists` 把 `/commands` 打成 503；改为一次性串行升级并缓存（`server/monitoring/device-registry.ts`）。
- **VictoriaMetrics 可见性延迟固化**：`ops/storage/victoria-metrics/docker-compose.yml` 两个 `vmselect` 固定 `-search.latencyOffset=2s`；README 补充单机参数与集群 `-dedup.minScrapeInterval=15s` 对 1s/5s 设备样本的去重提醒。
- **`video_devices` 0 值上报**（上一轮）与快照新增 `outbox_pending` / `ring_last_age_s` 可靠性字段。

仍待办（后续 P0/P1）：

1. **`disk_percent` 两个口径**：心跳用 statfs 算出 ~81%，快照用 `df` 算出 ~85%，同一 key 两种值；需要统一（以 statfs 为准或快照同时回传两项）。
2. **coredump 检测依赖 `core_pattern`**：本板 `core_pattern=core`，core 文件落在进程 cwd，不进 `/var/lib/systemd/coredump`，快照 `coredumps` 恒为 0；应按 `core_pattern` 适配或写明限制。
3. **`failed_units` 只在快照里**：心跳样本没有该字段，检测依赖快照；要做持续告警应纳入周期心跳（占用 2 个指标预算）。
4. **`freshness` 阈值可配置与对外呈现**：当前 `staleAfterMs = max(2.5×interval, 10s)` 写死；接 Grafana/告警时需要把 `ageMs`/`stale` 推进告警规则与面板。
5. **长周期与多板**：Go 黑匣子 2.0（1s 原始热存 72h zstd、事件流、MCAP 片段）、eBPF 可选、千台压测、多板型适配、coredump 符号化（详见平台优化方案 P0–P3）。

## 5. 评分与边界

- 本次 10 案例：**一次远程解决率 100%（10/10）**，平均检测 3.85 s，平均快照 3.55 s，平均恢复确认 6.52 s；相对纯 SSH 的差异化成立在「0 SSH、带历史、断网不丢、可比对、诊断不随故障变慢」，不成立在「绝对更快」（SSH 单探针 0.7–1.1 s、net ping 2.3 s）。
- 采集开销：edge-agent 1.5.0 约为 Netdata 默认配置的 1/5.5 CPU、1/5.6 内存，代价是数据面窄（32–43 字段 vs 数千图表）。
- 局限（不要在对外材料里省略）：单板 X5、每案例 1 次无重复统计、合成为人工故障注入、Netdata 未调优、手工探针是「专家最小集」而非完整排查轨迹；板端与 Mac 时钟偏差约 ±1s，检测延迟按板端样本时间计算。
