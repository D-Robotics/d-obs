#!/usr/bin/env bash
#
# d-obs 中心库备份：pg_dump custom 格式 + 完整性校验 + sha256 + 保留期清理 + 可选异地。
#
# 用法（生产，systemd timer 驱动；也可手动执行）：
#   RDK_CHAT_CREDITS_DB_URL='postgres://user@localhost:5432/d_obs' ops/backup/pg-backup.sh
#
# 环境变量：
#   RDK_CHAT_CREDITS_DB_URL   必填，与 /etc/d-obs.env 同源
#   BACKUP_DIR                备份目录（默认 /var/backups/d-obs，权限 0700）
#   BACKUP_KEEP_DAYS          本地保留天数（默认 14，只清理本脚本命名模式的文件）
#   BACKUP_OFFSITE_DEST       可选，异地目标（rsync 语法的 host:path，配了就 rsync 推送）
#   BACKUP_OFFSITE_SSH        可选，异地清理用的 ssh 目标（如 root@host）
#   BACKUP_OFFSITE_SSH_KEY    可选，异地传输/清理用的专用私钥
#   BACKUP_OFFSITE_DIR        可选，异地清理扫描的目录（同 DEST 的 path 段）
#   BACKUP_OFFSITE_KEEP_DAYS  异地保留天数（默认 3；异地盘通常比本机小）
#   PG_DOCKER                 PG 跑在容器里时填容器名（如 rdk-credits-pg），
#                             pg_dump/pg_restore 经 docker exec 执行，dump 走 stdout 落盘
#   PGDUMP_BIN / PGRESTORE_BIN 显式二进制覆盖（优先于 PG_DOCKER；宿主机直装 PG 时才需要）
#
# 为什么这么写（与 ops/deploy.sh 同一套哲学）：
#   * 备份后立即 pg_restore --list 校验目录可读 —— 没过完整性闸门的"备份成功"不算成功；
#   * sha256 sidecar 与产物绑定，异地传输后可核；
#   * 清理只认自己的命名前缀，绝不碰目录里别的东西；
#   * 任何一步失败立即退出非零，journald 能看到，timer 的 Persistent=true 会补跑。
set -euo pipefail

DB_URL="${RDK_CHAT_CREDITS_DB_URL:-}"
[ -n "$DB_URL" ] || { echo "[db-backup] 缺少 RDK_CHAT_CREDITS_DB_URL" >&2; exit 2; }

# Node pg 驱动使用的 uselibpqcompat 等非 libpq 查询参数会导致 pg_dump 报错；剥离后保留其余参数。
sanitize_libpq_url() {
  python3 - "$1" <<'PY'
import sys
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
u = urlsplit(sys.argv[1])
qs = [(k, v) for k, v in parse_qsl(u.query, keep_blank_values=True) if k.lower() != 'uselibpqcompat']
print(urlunsplit((u.scheme, u.netloc, u.path, urlencode(qs), u.fragment)))
PY
}
LIBPQ_DB_URL="$(sanitize_libpq_url "$DB_URL")"

BACKUP_DIR="${BACKUP_DIR:-/var/backups/d-obs}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
OFFSITE="${BACKUP_OFFSITE_DEST:-}"
OFFSITE_SSH="${BACKUP_OFFSITE_SSH:-}"
OFFSITE_SSH_KEY="${BACKUP_OFFSITE_SSH_KEY:-}"
OFFSITE_DIR="${BACKUP_OFFSITE_DIR:-}"
OFFSITE_KEEP_DAYS="${BACKUP_OFFSITE_KEEP_DAYS:-3}"
OFFSITE_REQUIRED="${BACKUP_OFFSITE_REQUIRED:-0}"
PG_DOCKER="${PG_DOCKER:-}"
DOCKER_MODE=0

PGDUMP="pg_dump"; PGRESTORE="pg_restore"
if [ -n "${PGDUMP_BIN:-}" ]; then
  PGDUMP="$PGDUMP_BIN"; PGRESTORE="${PGRESTORE_BIN:-pg_restore}"
elif [ -n "$PG_DOCKER" ] && docker inspect -f '{{.State.Running}}' "$PG_DOCKER" 2>/dev/null | grep -qx 'true'; then
  DOCKER_MODE=1
elif command -v pg_dump >/dev/null 2>&1 && command -v pg_restore >/dev/null 2>&1; then
  PGDUMP="pg_dump"; PGRESTORE="pg_restore"
else
  # 兜底：若旧 PG_DOCKER 已迁移到云 RDS，尝试复用本机运行中的 postgres 工具容器
  FALLBACK_PG="$(docker ps --format '{{.Names}}' 2>/dev/null | grep -i postgres | head -n 1 || true)"
  if [ -n "$FALLBACK_PG" ] && docker exec "$FALLBACK_PG" which pg_dump >/dev/null 2>&1; then
    PG_DOCKER="$FALLBACK_PG"
    DOCKER_MODE=1
    echo "[db-backup] 提示：使用运行中容器 ${PG_DOCKER} 内的 pg_dump 执行备份"
  else
    echo "[db-backup] 未找到可用的 pg_dump（宿主机或运行中容器）" >&2
    exit 2
  fi
fi

# run_pg <tool> [args...]：宿主机二进制，或 docker exec 进 PG 容器。
run_pg() {
  if [ "$DOCKER_MODE" = "1" ]; then docker exec -i "$PG_DOCKER" "$@"; else "$@"; fi
}

umask 077
mkdir -p "$BACKUP_DIR"
OFFSITE_STATUS_FILE="$BACKUP_DIR/offsite-status.json"
write_offsite_status() {
  local ok="$1" reason="${2:-}"
  local tmp
  tmp="$(mktemp "$OFFSITE_STATUS_FILE.XXXXXXXX")" || exit 1
  printf '{"ok":%s,"reason":"%s","at":"%s"}\n' "$ok" "$reason" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$tmp" || exit 1
  mv -f "$tmp" "$OFFSITE_STATUS_FILE" || exit 1
}

STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$BACKUP_DIR/d-obs-db-$STAMP.dump"

echo "[db-backup] 开始备份（custom 格式经 stdout 落盘，容器/宿主机均适用）"
run_pg "$PGDUMP" --format=custom "$LIBPQ_DB_URL" > "$OUT"

SIZE="$(wc -c < "$OUT" | tr -d ' ')"
[ "$SIZE" -gt 1024 ] || { echo "[db-backup] 备份过小（${SIZE}B），疑似失败，保留现场退出" >&2; exit 1; }

# 完整性闸门：custom 格式的目录必须能完整列出，截断/损坏的 dump 在这里被拦下。
# 容器模式：pg_restore 看不到宿主机文件，把 dump 拷进容器临时目录校验后删除。
if [ "$DOCKER_MODE" = "1" ]; then
  docker cp "$OUT" "$PG_DOCKER:/tmp/.d-obs-backup-verify.dump"
  docker exec "$PG_DOCKER" pg_restore --list /tmp/.d-obs-backup-verify.dump > /dev/null
  docker exec "$PG_DOCKER" rm -f /tmp/.d-obs-backup-verify.dump
else
  "$PGRESTORE" --list "$OUT" > /dev/null
fi

HASH="$(sha256sum "$OUT" | awk '{print $1}')"
printf '%s  %s\n' "$HASH" "$(basename "$OUT")" > "$OUT.sha256"

echo "[db-backup] 完成：${OUT}（$(du -h "$OUT" | cut -f1)，sha256 ${HASH:0:12}…）"

OFFSITE_FAILED=0
if [ -n "$OFFSITE" ]; then
  if [ -n "$OFFSITE_SSH_KEY" ] && [ ! -r "$OFFSITE_SSH_KEY" ]; then
    echo "[db-backup] 错误：异地备份已配置但私钥 ${OFFSITE_SSH_KEY} 不存在或不可读；本地备份仍有效，异地副本未更新" >&2
    write_offsite_status false ssh_key_unreadable
    OFFSITE_FAILED=1
  else
    SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=3)
    if [ -n "$OFFSITE_SSH_KEY" ]; then
      SSH_OPTS+=(-o IdentitiesOnly=yes -i "$OFFSITE_SSH_KEY")
    fi
    # rsync parses its own remote-shell string. Quote embedded apostrophes by doubling them.
    SSH_CMD=ssh
    for arg in "${SSH_OPTS[@]}"; do
      SSH_CMD+=" '${arg//\'/\'\'}'"
    done
    offsite_sync() {
      local host="${OFFSITE%%:*}" dir="${OFFSITE#*:}" file="${OUT##*/}" err verified
      dir="${dir%/}"
      if [[ "$OFFSITE" != *:* || ! "$host" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$ ||
            ! "$dir" =~ ^/?[a-zA-Z0-9_.-]+(/[a-zA-Z0-9_.-]+)*$ || "/$dir/" == */../* ||
            ! "$OFFSITE_KEEP_DAYS" =~ ^[0-9]+$ ||
            ( -n "$OFFSITE_SSH" && "$host" != "$OFFSITE_SSH" ) ||
            ( -n "$OFFSITE_DIR" && "$dir" != "${OFFSITE_DIR%/}" ) ]]; then
        write_offsite_status false offsite_config_invalid
        return 1
      fi
      # No interactive fallback, and no raw SSH diagnostics or hostnames in the journal.
      if ! err="$(LC_ALL=C rsync -a --checksum --timeout=180 -e "$SSH_CMD" "$OUT" "$OUT.sha256" "$host:$dir/" 2>&1)"; then
        case "$err" in
          *"Permission denied (publickey"*) write_offsite_status false ssh_key_rejected ;;
          *"Host key verification failed"*|*"REMOTE HOST IDENTIFICATION HAS CHANGED"*) write_offsite_status false ssh_host_untrusted ;;
          *"No space left on device"*) write_offsite_status false offsite_disk_full ;;
          *) write_offsite_status false rsync_failed ;;
        esac
        return 1
      fi
      # Re-read the remote bytes and the sidecar. Bind both to the local digest
      # before pruning any older generation. Never execute paths from a sidecar.
      if ! verified="$(ssh "${SSH_OPTS[@]}" "$host" "cd '$dir' && sha256sum '$file' && cat '$file.sha256'")" ||
         [[ "$verified" != "$HASH  $file"$'\n'"$HASH  $file" ]]; then
        write_offsite_status false remote_checksum_failed
        return 1
      fi
      if [ -n "$OFFSITE_SSH" ] && [ -n "$OFFSITE_DIR" ]; then
        if ! ssh "${SSH_OPTS[@]}" "$host" \
          "find '$dir' -maxdepth 1 -type f -regextype posix-extended -regex '.*/d-obs-db-[0-9]{8}-[0-9]{6}\.dump(\.sha256)?' -mtime +$OFFSITE_KEEP_DAYS -delete"; then
          write_offsite_status false remote_prune_failed
          return 1
        fi
      fi
      write_offsite_status true ""
    }
    if offsite_sync; then
      echo "[db-backup] 异地完成，已回读核对 SHA-256"
    else
      OFFSITE_FAILED=1
    fi
  fi
elif [ "$OFFSITE_REQUIRED" = 1 ]; then
  write_offsite_status false offsite_not_configured
  OFFSITE_FAILED=1
fi

# 保留期：只清理本脚本产物，别的东西（手动拷贝、别的工具的文件）不动。
PRUNED="$(find "$BACKUP_DIR" -maxdepth 1 -name 'd-obs-db-*.dump' -mtime +"$KEEP_DAYS" -print -delete | wc -l | tr -d ' ')"
PRUNED_SHA="$(find "$BACKUP_DIR" -maxdepth 1 -name 'd-obs-db-*.dump.sha256' -mtime +"$KEEP_DAYS" -print -delete | wc -l | tr -d ' ')"
echo "[db-backup] 本地保留 ${KEEP_DAYS} 天内备份；本轮清理 dump=${PRUNED} sha256=${PRUNED_SHA}"
echo "[db-backup] 现有备份：$(ls -1t "$BACKUP_DIR"/d-obs-db-*.dump 2>/dev/null | wc -l | tr -d ' ') 份"

if [ "$OFFSITE_FAILED" = "1" ]; then
  echo "[db-backup] 失败（异地备份）：本地备份与清理已完成；异地状态见 ${OFFSITE_STATUS_FILE}" >&2
  exit 1
fi
