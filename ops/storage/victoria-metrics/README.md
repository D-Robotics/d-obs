# VictoriaMetrics 高可用指标存储

生产机使用 VictoriaMetrics Cluster 接收 Prometheus `remote_write`：两个
三个 `vmstorage` 节点保存副本，两个 `vminsert` / `vmselect` 由 HAProxy 做故障转移，
`vminsert` 的复制因子为 2，`vmselect` 查询时按 15 秒去重。数据保留 90 天，Prometheus
本地 TSDB 仍然保留即时查询、规则评估和告警入口。

```text
Prometheus (scrape / rules / UI)
        │ remote_write
        ▼
  HAProxy :8480  ──┬─ vminsert-a ──┐
                   └─ vminsert-b ──┴─ replicationFactor=2 ──┬─ vmstorage-a
                                                             ├─ vmstorage-b
                                                             └─ vmstorage-c
  HAProxy :8481  ──┬─ vmselect-a ──┐
                   └─ vmselect-b ──┴─ PromQL / 长期历史
```

部署目录：`/opt/d-obs/storage/victoria-metrics`；数据目录：
`/var/lib/d-obs/victoria-metrics/{a,b}`。服务只绑定回环地址：

| 入口 | 用途 |
| --- | --- |
| `127.0.0.1:8480` | Prometheus remote_write |
| `127.0.0.1:8481` | 长期历史 PromQL（vmselect） |
| `127.0.0.1:8482` / `8483` / `8490` | vmstorage-a/b/c 自监控 |
| `127.0.0.1:8484` / `8488` | vminsert-a/b 自监控 |
| `127.0.0.1:8485` / `8489` | vmselect-a/b 自监控 |

验证：

```bash
docker compose ps
curl -fsS http://127.0.0.1:8480/metrics | grep vm_insert
curl -fsS http://127.0.0.1:8481/select/0/prometheus/api/v1/query \
  --get --data-urlencode 'query=up'
```

三个 storage 节点满足复制因子 2 在单个 storage 故障时继续写入双副本的要求；这套部署在同一台
服务器上，能够承受单个容器或单个 vmstorage 进程故障；它不能承受
服务器整机、机房或同一块物理磁盘损坏。跨主机 HA 需要把三个 vmstorage 放到不同主机/可用区，
并把备份写到独立对象存储。VictoriaMetrics 官方也明确建议对复制集群做独立备份。


## 生产单机部署（无 Docker 环境）

生产机（47.110.142.255）访问 `docker.io` 超时，因此设备时序面按 systemd 单机版部署，
与上面的集群 compose 并存、互不占端口：

```bash
# 1) 下载 v1.159.0 linux-amd64 二进制并安装到 /opt/victoria-metrics/
install -d /opt/victoria-metrics /var/lib/d-obs/victoria-metrics/single
install -m 0755 victoria-metrics-prod /opt/victoria-metrics/victoria-metrics-prod

# 2) 安装单元（仓库内文件 ops/storage/victoria-metrics/d-obs-victoriametrics.service）
cp ops/storage/victoria-metrics/d-obs-victoriametrics.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now d-obs-victoriametrics

# 3) 让 d-obs 把设备样本写一份到 TSDB（写入 /etc/d-obs.env 后重启 d-obs）
echo 'RDK_DEVICE_TSDB_URL=http://127.0.0.1:8428' >> /etc/d-obs.env
systemctl restart d-obs

# 4) 验证
curl -fsS http://127.0.0.1:8428/health
curl -fsS http://127.0.0.1:8428/api/v1/query --get \
  --data-urlencode 'query=count(rdk_device_cpu_percent)'
```

单机版参数：`-httpListenAddr=127.0.0.1:8428`（只绑回环）、`-retentionPeriod=90d`、
`-search.latencyOffset=2s`（否则新写入点 30 秒内查不到）、`-memory.allowedPercent=30`
（与 d-obs / PG 客户端共机时限内存）。数据目录 `/var/lib/d-obs/victoria-metrics/single`。

> 集群 compose 面向 Prometheus `remote_write`（8480/8481）；单机版 8428 直接给 d-obs
> 设备样本用，两者不要混配 `RDK_DEVICE_TSDB_URL` 与集群地址。

## 设备指标时序面（`rdk_device_*`）

边缘设备（RDK 板卡上的 edge-agent）心跳样本除了写 PostgreSQL `studio_device_samples`
（设备注册、命令、最新快照仍用它），还会 best-effort 写一份到 VictoriaMetrics，供
长期历史查询、Grafana 面板与 PromQL 使用。d-obs 服务端配置（全部可选；不配则保持
原有 PostgreSQL-only 行为）：

| 变量 | 说明 | 示例 |
| --- | --- | --- |
| `RDK_DEVICE_TSDB_URL` | 单机版基地址（写入/查询共用） | `http://127.0.0.1:8428` |
| `RDK_DEVICE_TSDB_WRITE_URL` | 写入地址覆盖（集群） | `http://127.0.0.1:8480/insert/0/api/v1/import` |
| `RDK_DEVICE_TSDB_QUERY_URL` | 查询地址覆盖（集群） | `http://127.0.0.1:8481/select/0/prometheus` |
| `RDK_DEVICE_TSDB_TIMEOUT_MS` | 单次请求超时，默认 3000（200-30000） | |
| `RDK_DEVICE_TSDB_DISABLED` | 设为 `1` 时关闭时序库接入 | |

写入协议为 VictoriaMetrics JSON lines import（`/api/v1/import`）：同一心跳内按 series
聚合，一次请求发完；series 名为 `rdk_device_<key>`，标签为
`metric=<原始指标键> device tenant model firmware agent_version`。
`/api/ops/observability/devices/:deviceId/samples` 在配置后优先读 VictoriaMetrics
（`/api/v1/query_range` 标签选择器回填宽表），无数据或查询失败自动回退 PostgreSQL。
Grafana 侧新增数据源 `ops/grafana/provisioning/datasources/victoriametrics.yml` 与
`ops/grafana/dashboards/edge-fleet.json` 中的 CPU / 温度 / 内存磁盘 / BPU / 网络 / 负载 PSI 面板。

本地单机验证（无需 Docker）：

```bash
curl -L -o /tmp/vm.tar.gz \
  https://github.com/VictoriaMetrics/VictoriaMetrics/releases/download/v1.159.0/victoria-metrics-darwin-arm64-v1.159.0.tar.gz
tar xzf /tmp/vm.tar.gz -C /tmp
/tmp/victoria-metrics-prod -storageDataPath=/tmp/vm-data -httpListenAddr=127.0.0.1:8428 -retentionPeriod=30d -search.latencyOffset=2s
# 另开终端启动 d-obs（示例）：
RDK_DEVICE_TSDB_URL=http://127.0.0.1:8428 npm start
# 等一次心跳后查询：
curl -s 'http://127.0.0.1:8428/api/v1/query' --get --data-urlencode 'query=rdk_device_cpu_percent{device="rdk-x5-01"}'
```

保留期：单机建议 `-retentionPeriod=7d` 起（1s 原始热存），长期降采样由 vmalert /
recording rules 或 `-retentionPeriod` 分层承担（后续 P0/P1 推进）。

集群 compose 已在两个 `vmselect` 上固定 `-search.latencyOffset=2s`（单机版请显式加同一参数）。
注意集群 `vmselect` 现有 `-dedup.minScrapeInterval=15s` 面向 Prometheus scrape；若要让设备 1s/5s
原始样本在集群上不被去重，需要为该查询面单独的 vmselect（或用更小的去重间隔），否则长历史
查询可能只看到 15s 间隔的点（样本仍完整存储在 vmstorage 中）。

### 可见性延迟（务必配置）

VictoriaMetrics 默认 `-search.latencyOffset=30s`：刚写入的点 **30 秒内查不到**（为乱序
写入与缓存对齐留的默认值）。设备遥测是 5s 心跳 + 分钟级故障注入诊断，30s 会让
`/samples` 轮询路径白等半分钟（benchmark 实测：默认值下检测延迟 +30s）。
单机/集群部署请显式设 `-search.latencyOffset=2s`（至少 1~2 个心跳周期），或在查询端
通过 `latency_offset` 参数覆盖；`benchmarks/report.md` 的检测延迟数字是在 2s 下测的。

