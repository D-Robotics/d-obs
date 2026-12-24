# D-014 可观测凭据韧性：OTLP 续签已恢复、异地备份待授权、RDS 备份核查记风险

- 状态：生效（异地备份与 RDS 控制台核查待外部授权）
- 日期：2026-12-24

## 背景与核查结果

1. **OTLP attestation 续签**：生产 `/opt/d-obs-otel-attestation-renew/renew.sh` 由 `/etc/cron.d/otel-attestation-renew` 每月 1、16 日 04:17 执行。2026-12-11 与 2026-12-16 04:17 均续签成功（`[renew] OK`），`/etc/rdstudio-otel/scope-isolation-evidence.json` 当前 `validUntil=2027-01-19T20:17:35Z`。12-11 遗留的「12-08 过期未续签」已关闭，下一次自动续签为 2027-01-01 04:17。
2. **异地备份**：生产已生成专用密钥 `/root/.ssh/id_ed25519_backup`（ed25519，comment `d-obs-offsite-backup-20261222`），目标 `root@180.76.137.70:/var/backups/d-obs` 仍 `Permission denied (publickey)`，`/var/backups/d-obs/offsite-status.json` 为 `{"ok":false,"reason":"rsync_failed"}`；本地小时级备份与保留期清理正常（最新产物 2026-12-24 10:16，约 557 MB/份）。
3. **RDS 备份与 PITR**：中心库为阿里云 RDS PostgreSQL 16.10（`pgm-bp18i41s61s2t97y.pg.rds.aliyuncs.com`）。只读查询：`archive_mode=on`、`wal_level=replica`、`archive_timeout=300`，`pg_stat_replication` 存在 `standby1`；但 `pg_stat_archiver.archived_count=0`、`archive_command` 为空。生产机无 RAM 角色（元数据 404）、无 aliyun CLI 与控制台凭据，无法核查或修改自动备份保留/PITR。

## 决策

1. **OTLP**：按已恢复处理，不再阻塞发布；`docs/onboarding.md` 的 cron 说明同步为每月 1、16 日。
2. **异地备份**：保留现有显式失败告警（`backup-freshness` 持续 critical，`offsite-status.json` 可见），不静默跳过，也不临时改到训练节点；待有 `180.76.137.70` 权限的人在 `/root/.ssh/authorized_keys` 追加生产公钥行后自动恢复（公钥见生产 `/root/.ssh/id_ed25519_backup.pub`）。
3. **RDS**：不把控制台核查作为发布阻塞项，已知风险记录在案；补偿控制为 RDS 高可用（`standby1`）＋每小时 `pg_dump`（custom 格式、`pg_restore --list` 校验、sha256、本地保留 14 天）。拿到阿里云 RAM/控制台凭据后补查自动备份保留与 PITR，并更新本记录。
