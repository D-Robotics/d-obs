# 高可用与零停机热切路径

## 1. 单机零停机滚动热切（已落地）

与同机 `rdstudio-web-opt-standby`、`rdk-gateway-ecs-standby` 保持同一架构模式，通过 Nginx `backup` 上游与独立热备槽位消除发布重启期间的 502 空窗：

- **上游定义**：`ops/ha/00-d-obs-upstream.conf` 定义 `upstream d_obs_app`（主 `127.0.0.1:18093` + 备 `127.0.0.1:18193 backup`），`rdkstudio-ssl.conf` 内所有 `/dobs` 反代均指向 `http://d_obs_app`。
- **热备单元**：`ops/ha/d-obs-standby.service` 运行于 `127.0.0.1:18193`，工作目录 `/opt/d-obs/standby-current`，设置：
  - `RDK_STANDBY_MODE=1`：`/healthz` 与 `/readyz` 如实标注 `"role": "standby"`；仍完整执行治理 `restoreGate` 校验（不伪造 readiness），但跳过周期性清理循环，不与主进程竞争；同时跳过 `RDK_OTLP_GRPC_PORT`（`18094`）绑定，避免端口冲突。
  - `RDK_SSH_LOG_STATE_DIR=/var/lib/d-obs/ssh-logs-standby`：与主进程采集状态目录隔离。
  - 继承 `/etc/systemd/system/d-obs.service.d/` 全部环境 drop-in，零配置漂移。
- **零停机滚动发布顺序（`ops/deploy.sh` 自动启用）**：
  1. 先切换 `/opt/d-obs/standby-current` 到新 release 并重启 `d-obs-standby`，等待 `http://127.0.0.1:18193/readyz == 200` 且 `/ops-observability == 200`（若新版本启动或就绪失败，立即回滚备槽，**主槽 `18093` 全程零触碰**）。
  2. 再原子切换 `/opt/d-obs/current` 到新 release 并重启主 `d-obs.service`；重启窗口内 Nginx 自动无感切流至已预热就绪的新版热备槽 `18193`，公网 **0 个 502**。
  3. 验证主槽 `18093` 的 `/readyz == 200` 与 `/ops-observability == 200`（失败自动回滚主槽，同时热备继续兜底）。
  4. 暂停 `rdk-observability-worker.timer`、等待在跑 oneshot 自然排空后，原子同步 `/opt/rdk-observability/current` 并恢复定时器。

## 2. 多机高可用演进路径

当需要跨机容灾（主机级故障切换）时，扩展形态如下：

```text
             ┌──────────────┐
             │ 外部探针/入口 │
             └──────┬───────┘
                    │
        ┌───────────┴───────────┐
        │ 负载均衡 / 健康检查     │
        └───────┬────────┬──────┘
                │        │
          d-obs web A  d-obs web B
                │        │
                └────┬───┘
                     │
        PostgreSQL primary → standby
                     │
                 单活跃 worker
```

### 跨机 HA 必须满足的条件

- Web 实例无本地状态依赖；session、告警配置、行动队列和遥测控制面都走中心库。
- Worker 通过租约或数据库 advisory lock 保证同一环境只有一个评估者，避免重复通知。
- PostgreSQL 使用流复制、明确 WAL 保留和故障切换演练；小时级备份与异机恢复继续保留。
- `/readyz` 与 `/status` 纳入外部探针，切换时同时验证 OTLP、状态页、告警写入和设备心跳。
- 发布使用同一 release SHA；先灰度 Web，再切换 Worker，最后执行真实浏览器 E2E 冒烟验证。
