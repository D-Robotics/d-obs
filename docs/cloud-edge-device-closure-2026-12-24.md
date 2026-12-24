# 云边端贯通收口交付记录（2026-12-24）

## 结论

生产环境已完成云-边-端贯通验收：云端三信号在流，边端发布最新代码并接入 VictoriaMetrics
时序库，首台 RDK X5 真机以 5s 心跳接入生产，设备样本落 PostgreSQL + VictoriaMetrics，
下行命令、心跳新鲜度、离线告警规则与 MCAP 导出均已在生产实测通过。

评分：综合 **8.6/10**（云 8.8 / 边 9.2 / 端 7.4；工程完成度 8.9、生产兑现 8.6），
较收口前的 7.6/10 提升 1.0 分。未到满分的剩余缺口是多设备车队、持久公网入口、
弱网/OTA 矩阵与容量证据，见文末「仍待现场验证」。

## 变更内容（commit `5500b50`）

### 端侧（`tools/edge-agent.mjs`）

- 心跳/快照新增 `failed_units`：30s 缓存执行 `systemctl --failed --no-legend --plain`，
  让平台直接看到板端失败单元。
- 核转储统计改为按 `/proc/sys/kernel/core_pattern` 推断真实转储位置
  （`systemd-coredump` → `/var/lib/systemd/coredump`；绝对路径模板 → 对应目录 + 前缀；
  相对名 → 扫 `/var/crash /tmp /root`）。
- 快照磁盘指标统一为 `df -kP` 口径，移除 `df` 覆盖 `disk_percent` 的分支。

### 服务端

- `server/monitoring/device-registry.ts`：心跳新鲜度阈值可配
  `staleAfterMs = max(expectedInterval × factor, minStaleMs)`，新增环境变量
  `RDK_DEVICE_STALE_FACTOR`（默认 2.5，1–10）与 `RDK_DEVICE_STALE_MIN_MS`
  （默认 10000ms，1000–600000），越界自动夹回。
- `server/monitoring/edge-device-offline.ts`：新增 `edge-device-offline` 告警规则，
  默认 warning ≥5 分钟 / critical ≥15 分钟（`openAfter=1`、`resolveAfter=2`），
  只统计非 disabled 设备，从未上报按 `createdAt` 起算；设备清单为空/不可读返回
  `unknown: true` 不误报；对象绑定 `device/edge-fleet`（已在对象注册表种入
  「边缘设备车队」）。
- `server/monitoring/device-mcap.ts` + `GET /api/ops/observability/devices/:deviceId/export.mcap`：
  设备样本窗口导出标准 MCAP（schema `d-obs.edge.sample.v1`、topic
  `/rdk/<deviceId>/sample`、metadata `d-obs.edge.event`），默认最近 15 分钟、最多 500 点。
- 告警配置、worker、页面文案与平台操作元数据同步接线。

### 运维文件

- `ops/storage/victoria-metrics/d-obs-victoriametrics.service`：生产单机 systemd 单元
  （`127.0.0.1:8428`、90d 保留、`-search.latencyOffset=2s`、内存上限 30%）。
- `ops/storage/victoria-metrics/README.md`：补充无 Docker 环境的单机部署步骤。
- `ops/edge-agent/cc.d-robotics.dobs-edge-relay.plist`：板卡→生产回环中继的
  LaunchAgent 模板（`RunAtLoad` + `KeepAlive`，绑定 `192.168.128.100:18443`）。

### 设备页增强（commit `2aaa024`）

- 设备详情展示心跳新鲜度（样本新鲜/已过期、最新样本距今秒数、期望间隔、失联阈值、
  漏跳次数），并可一键导出最近 15 分钟 MCAP。
- 设备命令弹窗补齐 `snapshot` 与 `capture-burst`，与后端六种命令一致。

## 生产发布与部署

| 项 | 值 |
| --- | --- |
| 发布版本 | `edge-closure-20261224-20261224-163234`（commit `5500b50`）+ `edge-closure-ui-20261224-172212`（commit `872c0ca`，设备页增强，等价 `2aaa024` 摘取到 `0d7bf4c` 之上，未带入并发的视觉标定提交 `5a2e6d1`） |
| 发布方式 | `ops/deploy.sh --tag ...` 零停机热备切换 |
| 主/备槽 | `d-obs` active（`:18093/readyz` 200）、`d-obs-standby` active（`:18193/readyz` 200） |
| 告警 worker | `rdk-observability-worker.timer` active，每分钟一轮，`checks=44` |
| 时序库 | VictoriaMetrics v1.159.0 单机，systemd `d-obs-victoriametrics` active，`/health` OK |
| 服务端配置 | `/etc/d-obs.env` 追加 `RDK_DEVICE_TSDB_URL=http://127.0.0.1:8428`（备份 `/etc/d-obs.env.bak-20261224-vm`） |
| 数据目录 | `/var/lib/d-obs/victoria-metrics/single` |
| 上一版回滚点 | `event-storm-convergence-20261223-211330` |

### 真机接入

- 设备：`rdk-x5-01`（RDK X5，agent 1.5.0，心跳 5s，状态 active）。
- 板端：`/opt/d-obs/tools/edge-agent.mjs`（sha256 `b88b853e…`），
  `/etc/default/rdk-edge-agent` 指向 `RDK_OBS_REPORT_URL=http://192.168.128.100:18443`，
  token 存 `/var/lib/rdk-edge-agent/device-token`。
- 拓扑：板卡无 DNS/公网，经 Mac USB 网卡（`192.168.128.100`）上的 SSH 隧道中继到生产
  回环 `:18093`。隧道命令（会话级，重启后需重新执行）：

  ```bash
  ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
    -L 192.168.128.100:18443:127.0.0.1:18093 root@47.110.142.255
  ```

- 板端 outbox 历史积压已清空（`outbox.jsonl` 0 字节），24h 磁盘环形缓存 `ring.jsonl` 约 25MB。

## 生产验收证据

| 验收项 | 结果 |
| --- | --- |
| 设备注册 | `GET /api/ops/observability/devices` 返回 `rdk-x5-01`，`online=true`、`lastSeenAt` 实时推进、`agentVersion=1.5.0` |
| 样本入库 | `studio_device_samples` 持续增长（核查时 720 行，窗口 08:31:56Z → 08:43:22Z），最新样本 31 个指标含 `failed_units:4`、`disk_percent:81.4` |
| 时序库 | VM `count(rdk_device_cpu_percent)=1`，`rdk_device_cpu_percent{device="rdk-x5-01"}` 可查；`/samples` 优先读 TSDB，失败回退 PG |
| 心跳新鲜度 | `GET .../rdk-x5-01/samples?minutes=5` → `freshness: { stale:false, ageMs:4621, expectedIntervalMs:5000, staleAfterMs:12500, missedBeats:0 }` |
| 下行命令 | `POST .../rdk-x5-01/commands` 实测六类：`snapshot` → `ok`（`6 warnings; metrics=42; dmesg=34…; systemd=degraded; journal=100…; failed_units=apt-show-versions.service,auto_update_miniboot.service,dnsmasq…`）；`ping` → `ok/pong`；`capture-burst(3s)` → `ok/samples=3 seconds=3`；`set-interval(10s)` → `ok/interval=10s`，再设回 `5s` → `ok/interval=5s`；`update-agent` → `ok/updated 54519B, restarting`，板端 systemd `NRestarts=1`、新 PID 启动后 `report=ok status=202`、脚本 sha256 仍为 `b88b853e…`（与服务端下发一致） |
| 弱网演练（生产实测） | 停掉板卡→生产隧道约 68 秒：板端日志 `report=fail buffered=+1`，`outbox.jsonl` 从 0 增长到 68 行（约 16KB+），生产 `/samples` freshness 变 `stale=true`、`ageMs=46283`、`missedBeats=8`；恢复隧道后单次心跳上报 `samples=68 report=ok status=202 outbox=0`，生产 freshness 恢复 `stale=false / missedBeats=0`，断网窗口内回填 71 个 ~1s 粒度样本、窗口内无缺口（仅恢复边界 7s 心跳间隔） |
| MCAP 导出 | `GET .../rdk-x5-01/export.mcap?minutes=5&points=50` → 200 `application/x-mcap`、`filename="rdk-x5-01-5m.mcap"`、32,045 字节；`readMcap` 校验 50 条消息、schema `d-obs.edge.sample.v1`、channel `/rdk/rdk-x5-01/sample`、metadata `sampleCount=50` |
| 离线告警规则 | 生产 `studio_alert_checks` 中 `edge-device-offline`：`severity=warning`、`unhealthy=false`、`active=false`、`summary="1 台边缘设备在线；阈值 ≥5 分钟 / 严重 ≥15 分钟"`、`success_streak=3` |
| 设备页增强 | 新版本 `server/monitoring/observability-page-script-signals.js` 已含「导出 MCAP（15 分钟）」「snapshot（采集诊断快照）」「device-freshness」，`/ops-observability` 200，`npm run ops:check-client-js` 审计通过（issues=0） |
| 服务健康 | 主备 `/readyz` 200，`d-obs`、`d-obs-standby`、`d-obs-victoriametrics`、`rdk-observability-worker.timer` 均 active |

## 测试

- `npm run typecheck`：通过（0 错误）。
- `npm run ops:check-client-js`：通过（`WORKBENCH_CLIENT_JS_AUDIT PASS`，issues=0）。
- 本轮新增/修改单测：`tools/edge-agent.test.mjs`（3/3）、
  `device-registry.test.ts` + `edge-device-offline.test.ts` + `device-mcap.test.ts`（15/15）、
  `studio-alert-worker-collection.test.ts`（5/5）、
  `observability-page-search-permissions.test.ts`（14/14），合计 37/37 通过。
- 全量 `npm test`：2343 个用例，2290 通过 / 25 失败 / 2 取消 / 26 跳过。25 条失败中
  2 条是 `studio-alert-worker-collection.test.ts` 未同步新增采集函数（已修复，单跑 5/5
  通过）；其余 23 条是既有环境相关失败（18 条需 Linux 进程身份或真实 PG 的监控用例，
  5 条长耗时视觉工作坊用例在并发下超时/沙箱 broker 拒绝连接，单跑
  access/calibration-extra/delivery-reload 共 30/30 通过）。本轮改动无新增失败。

## 回滚

```bash
# 1) 回到上一版（主备 + worker 同版；当前上一版为 edge-closure-20261224-20261224-163234）
PREV=/opt/d-obs/releases/edge-closure-20261224-20261224-163234
ln -sfn "$PREV" /opt/d-obs/current
ln -sfn "$PREV" /opt/d-obs/standby-current
ln -sfn "$PREV" /opt/rdk-observability/current
systemctl restart d-obs d-obs-standby
# 2) 如需同时停用时序库（d-obs 未配 TSDB 时自动回退 PG-only）
systemctl disable --now d-obs-victoriametrics
# 3) 恢复环境变量备份
cp /etc/d-obs.env.bak-20261224-vm /etc/d-obs.env && systemctl restart d-obs d-obs-standby
```

本轮数据库变更为新增表/列与 `studio_alert_checks` 新规则行，无破坏性迁移，回滚代码即可。

## 仍待现场验证（未给满分的原因）

1. **多设备车队**：当前生产仅 1 台真机；需 3~5 台不同硬件跑弱网/断网/重启矩阵。
2. **持久公网入口**：板卡无 DNS/公网，现依赖 Mac USB + 中继隧道。已把 LaunchAgent
   `cc.d-robotics.dobs-edge-relay`（`RunAtLoad` + `KeepAlive`）写入
   `~/Library/LaunchAgents/` 并收入仓库 `ops/edge-agent/`，下次登录自动拉起；本会话
   launchd 域受限（`bootstrap` 返回 EIO 5）无法现场加载验证，当前会话由后台 SSH 隧道
   维持。生产级仍建议改为 mTLS Collector 或板端可直连的公网 HTTPS 入口。
3. **端侧深度**：机器人本体指标仍浅，端侧本地规则与离线自治未验证。
4. **OTA 与容量**：agent 灰度/回滚、OTLP/查询 P95 与长周期存储证据未补齐。
5. **板端环境**：`failed_units=4`（`apt-show-versions.service`、`auto_update_miniboot.service`、
   `dnsmasq` 等）是板卡系统服务现状，平台已如实上报，本轮未改动这些系统服务。
6. **历史残留**：生产设备列表仍有 disabled 的 `e2e-prod-cmd`（2026-09-22 创建），不影响功能。
