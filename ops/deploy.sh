#!/usr/bin/env bash
#
# d-obs 一键发布：本机构建 → 打包 → 上传 → 双向校验 → 备槽预热 → 零停机主备热切 → 健康检查（失败自动回滚）
#
# 用法：
#   ops/deploy.sh --tag tenant-id-ux                      # 用当前 HEAD 零停机发布（若远端已装 d-obs-standby 自动启用）
#   ops/deploy.sh --tag tenant-id-ux --dry-run            # 只在本机构建打包，不碰服务器
#   ops/deploy.sh --tag hotfix --allow-dirty              # 允许带未提交改动发布（会打警告）
#   ops/deploy.sh --tag deps --with-deps                  # package.json 变了：连本地 node_modules 一起传
#   ops/deploy.sh --tag vision --with-vision-plugins      # 同时重打并黑盒校验 studio.zip / classroom.zip 一并发布
#   ops/deploy.sh --tag full --e2e-smoke                  # 发布完成后自动对公网跑真实无头浏览器 E2E 冒烟
#   ops/deploy.sh --tag simple --no-standby               # 跳过热备槽预热，直接切主进程
#
# 为什么这么写（每条都是踩过的坑）：
#   * 默认拒绝脏工作区。发布产物必须能对应到一个 commit，否则「线上 == HEAD」无法证明，
#     事后没人能说清线上跑的到底是哪份代码。
#   * 依赖不从本地上传。服务器到 npm registry 不通，但每次传 180MB node_modules 又太慢；
#     改为在服务器上 `cp -al` 硬链上一版 node_modules（秒级）。硬链而不是软链：删旧 release
#     不会把新 release 的依赖一起删掉。package.json 只比对 dependencies/devDependencies 段
#     （scripts 等变更不该触发全量依赖重传）。
#   * 上传前后都校验 sha256。曾经因为 `tar --czf`（少一个横杠）失败被 `2>/dev/null` 吞掉，
#     scp 了一个上一轮的旧包，却对外宣称发布成功。所以这里所有命令都不吞 stderr，
#     并且「本地算哈希 → 服务器上核对解压前/后的文件」。
#   * 切软链后健康检查不过就自动滚回上一版，不留半死状态。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST="root@47.110.142.255"
PORT="18093"
STANDBY_PORT="18193"
PUBLIC_URL="https://rdkstudio.d-robotics.cc/dobs/ops-observability"
TAG=""
DRY_RUN=0
ALLOW_DIRTY=0
WITH_DEPS=0
WITH_VISION_PLUGINS=0
USE_STANDBY=1
RUN_E2E_SMOKE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG="${2:?--tag 需要值}"; shift 2 ;;
    --host) HOST="${2:?--host 需要值}"; shift 2 ;;
    --port) PORT="${2:?--port 需要值}"; shift 2 ;;
    --standby-port) STANDBY_PORT="${2:?--standby-port 需要值}"; shift 2 ;;
    --public-url) PUBLIC_URL="${2:?--public-url 需要值}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --allow-dirty) ALLOW_DIRTY=1; shift ;;
    --with-deps) WITH_DEPS=1; shift ;;
    --with-vision-plugins) WITH_VISION_PLUGINS=1; shift ;;
    --no-standby) USE_STANDBY=0; shift ;;
    --e2e-smoke) RUN_E2E_SMOKE=1; shift ;;
    -h|--help) sed -n '2,25p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

say() { printf '\033[1m== %s\033[0m\n' "$*"; }

# ---------------------------------------------------------------- 本机前置检查
cd "$ROOT"
command -v git >/dev/null || { echo "缺少 git" >&2; exit 1; }
export COPYFILE_DISABLE=1
# macOS 未内置 C.UTF-8，遇到该环境变量时切到 en_US.UTF-8，避免 bsdtar 与 perl shasum panic。
if [ "$(uname -s)" = "Darwin" ]; then
  if [ "${LC_ALL:-}" = "C.UTF-8" ] || [ "${LANG:-}" = "C.UTF-8" ] || [ "${LC_CTYPE:-}" = "C.UTF-8" ]; then
    export LC_ALL="en_US.UTF-8" LANG="en_US.UTF-8" LC_CTYPE="en_US.UTF-8"
  fi
fi

HEAD_SHA="$(git rev-parse HEAD)"
HEAD_SHORT="$(git rev-parse --short HEAD)"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[ -n "$TAG" ] || TAG="$HEAD_SHORT"

if [ -n "$(git status --porcelain)" ]; then
  if [ "$ALLOW_DIRTY" = "1" ]; then
    echo "警告：工作区有未提交改动，本次发布的产物无法用 commit 复现（HEAD=${HEAD_SHORT}）" >&2
  else
    echo "工作区有未提交改动，拒绝发布。先提交，或显式加 --allow-dirty（并自行承担线上无法溯源）。" >&2
    git status --short >&2
    exit 1
  fi
fi

RELEASE="${TAG}-$(date +%Y%m%d-%H%M%S)"
say "发布 ${RELEASE}（${BRANCH} @ ${HEAD_SHORT}）"

# ---------------------------------------------------------------- 构建 + 打包
say "构建"
npm run build:clean

STAGE="$(mktemp -d)"
TGZ="$(mktemp -t d-obs-rel).tgz"
cleanup() { rm -rf "$STAGE"; }
trap cleanup EXIT

cp -R "$ROOT/dist/server" "$ROOT/dist/shared" "$STAGE/"
cp "$ROOT/package.json" "$STAGE/"
# ops/ 与 tools/ 一并随包：systemd 单元（备份 timer、探针、保留期清理）引用
# /opt/d-obs/current/{ops,tools} 下的脚本，发布必须保持它们与代码同版本。
cp -R "$ROOT/ops" "$ROOT/tools" "$STAGE/"
find "$STAGE" -name '*.d.ts' -delete
if [ "$WITH_DEPS" = "1" ]; then
  say "打包依赖（本地 node_modules 整树）"
  cp -R "$ROOT/node_modules" "$STAGE/node_modules"
fi
if [ "$WITH_VISION_PLUGINS" = "1" ]; then
  say "打包并黑盒自检 Vision 插件分发包"
  mkdir -p "$STAGE/plugins/vision-workshop-packages"
  npm run vision:package -- --output "$STAGE/plugins/vision-workshop-packages"
fi

# --no-xattrs：macOS 的 bsdtar 会把 com.apple.provenance 塞进扩展头，远端 GNU tar
# 解压时刷一屏 "Ignoring unknown extended header keyword" 噪音，容易盖住真正的报错。
tar --no-xattrs --exclude='.DS_Store' --exclude='.git' -czf "$TGZ" -C "$STAGE" .
[ -s "$TGZ" ] || { echo "打包失败：$TGZ 为空" >&2; exit 1; }

# 入口必须在包里 —— 这是「scp 了旧包/空包」的第一道闸
tar -tzf "$TGZ" | grep -qx './server/main.js' || { echo "包内缺少 ./server/main.js，拒绝上传" >&2; exit 1; }
tar -tzf "$TGZ" | grep -qx './package.json' || { echo "包内缺少 ./package.json，拒绝上传" >&2; exit 1; }
JS_COUNT="$(tar -tzf "$TGZ" | grep -c '\.js$' || true)"
HASH="$(LC_ALL=C shasum -a 256 "$TGZ" | awk '{print $1}')"
say "包就绪：${TGZ}（${JS_COUNT} 个 js，$(du -h "$TGZ" | cut -f1)，sha256 ${HASH:0:12}…）"

REMOTE_TGZ="/tmp/d-obs-${RELEASE}.tgz"
if [ "$DRY_RUN" = "1" ]; then
  say "dry-run：跳过上传与远端操作。远端将执行："
  cat <<EOF
  scp $TGZ $HOST:$REMOTE_TGZ
  远端: 校验 sha256=$HASH
  远端: mkdir -p /opt/d-obs/releases/$RELEASE && tar -xzf $REMOTE_TGZ -C 该目录
  远端: 硬链上一版 node_modules（package.json 一致时）与保留 plugins/vision-workshop-packages
  远端: （若存在 d-obs-standby）先切 /opt/d-obs/standby-current 并等待 127.0.0.1:$STANDBY_PORT/readyz=200
  远端: 原子切 /opt/d-obs/current 并重启 d-obs（期间流量自动切到已预热备槽，0 个 502）
  远端: 健康检查 http://127.0.0.1:$PORT/readyz 与 /ops-observability 必须 200，否则自动回滚
  远端: 暂停 worker timer、等待 oneshot 排空后同步 /opt/rdk-observability/current 并恢复 timer
EOF
  exit 0
fi

# ---------------------------------------------------------------- 上传 + 远端校验
say "上传"
scp -q "$TGZ" "$HOST:$REMOTE_TGZ"
printf '%s\n' "$HASH" > "$TGZ.sha256"
scp -q "$TGZ.sha256" "$HOST:${REMOTE_TGZ}.sha256"

say "远端发布"
if ssh "$HOST" \
  "RELEASE='$RELEASE' REMOTE_TGZ='$REMOTE_TGZ' HASH='$HASH' PORT='$PORT' STANDBY_PORT='$STANDBY_PORT' WITH_DEPS='$WITH_DEPS' WITH_VISION_PLUGINS='$WITH_VISION_PLUGINS' USE_STANDBY='$USE_STANDBY' bash -s" <<'REMOTE'
set -euo pipefail
REL_DIR="/opt/d-obs/releases/$RELEASE"
CUR_LINK="/opt/d-obs/current"
STANDBY_LINK="/opt/d-obs/standby-current"

say() { printf '\033[1m== %s\033[0m\n' "$*"; }

atomic_switch() {
  local target="$1"
  local link_path="$2"
  local tmp_link="${link_path}.tmp.$$.$RANDOM"
  ln -s "$target" "$tmp_link"
  mv -Tf "$tmp_link" "$link_path"
}

probe_instance() {
  local unit="$1"
  local check_port="$2"
  local i
  for i in $(seq 1 25); do
    sleep 1
    if systemctl is-active --quiet "$unit" \
       && [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$check_port/readyz" || true)" = "200" ] \
       && [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$check_port/ops-observability" || true)" = "200" ]; then
      return 0
    fi
  done
  return 1
}

[ -f "$REMOTE_TGZ" ] || { echo "上传的包不存在：$REMOTE_TGZ" >&2; exit 1; }
ACTUAL="$(sha256sum "$REMOTE_TGZ" | awk '{print $1}')"
if [ "$ACTUAL" != "$HASH" ]; then
  echo "sha256 不一致，拒绝解压：本地=$HASH 服务器=$ACTUAL" >&2
  echo "（上传被截断或被中间设备改写，重跑一次发布即可）" >&2
  exit 1
fi
say "sha256 校验通过"

PREV="$(readlink -f "$CUR_LINK")"
[ -d "$PREV" ] || { echo "current 软链异常：$PREV" >&2; exit 1; }

if [ -e "$REL_DIR" ]; then echo "release 目录已存在：$REL_DIR" >&2; exit 1; fi
mkdir "$REL_DIR"
tar -xzf "$REMOTE_TGZ" -C "$REL_DIR"
[ -f "$REL_DIR/server/main.js" ] || { echo "解压后缺少 server/main.js" >&2; exit 1; }
[ -f "$REL_DIR/package.json" ] || { echo "解压后缺少 package.json" >&2; exit 1; }
say "解压完成：$REL_DIR"

# 依赖：package.json 未变则硬链上一版（快、且不会因删旧 release 断链）
if [ "$WITH_DEPS" != "1" ]; then
  if [ ! -d "$PREV/node_modules" ]; then
    echo "上一版没有 node_modules，无法复用；请用 --with-deps 发布" >&2; exit 1
  fi
  deps_of() {
    python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps({"dependencies":d.get("dependencies",{}),"devDependencies":d.get("devDependencies",{})},sort_keys=True))' "$1"
  }
  if [ "$(deps_of "$REL_DIR/package.json")" != "$(deps_of "$PREV/package.json")" ]; then
    echo "package.json 与上一版不同（依赖可能变了），拒绝复用旧 node_modules。" >&2
    echo "确认本地 node_modules 已装好后，用 --with-deps 重新发布。" >&2
    exit 1
  fi
  cp -al "$PREV/node_modules" "$REL_DIR/node_modules"
  say "复用依赖（硬链自 ${PREV}）"
fi

# 保留线上分发包（studio.zip / classroom.zip / classroom.html / manifests）
if [ "$WITH_VISION_PLUGINS" = "1" ]; then
  # 保留既有的 classroom.html 并补充 classroom-manifest.json 的 lesson 字段
  if [ -f "$PREV/plugins/vision-workshop-packages/classroom.html" ] && [ ! -f "$REL_DIR/plugins/vision-workshop-packages/classroom.html" ]; then
    cp -al "$PREV/plugins/vision-workshop-packages/classroom.html" "$REL_DIR/plugins/vision-workshop-packages/classroom.html"
    if [ -f "$PREV/plugins/vision-workshop-packages/classroom-manifest.json" ] && [ -f "$REL_DIR/plugins/vision-workshop-packages/classroom-manifest.json" ]; then
      python3 - "$PREV/plugins/vision-workshop-packages/classroom-manifest.json" "$REL_DIR/plugins/vision-workshop-packages/classroom-manifest.json" <<'PY'
import json, sys
prev = json.load(open(sys.argv[1]))
curr = json.load(open(sys.argv[2]))
if 'lesson' in prev and 'lesson' not in curr:
    curr['lesson'] = prev['lesson']
    with open(sys.argv[2], 'w') as f:
        json.dump(curr, f, ensure_ascii=False, indent=2)
PY
    fi
  fi
  say "已装载新版 Vision 插件包并保留 classroom.html"
elif [ -d "$PREV/plugins" ] && [ ! -d "$REL_DIR/plugins" ]; then
  cp -al "$PREV/plugins" "$REL_DIR/plugins"
  say "沿用上一版 plugins 分发目录（硬链自 $PREV/plugins）"
fi

# rdstudio Collector is a separate systemd service on the same host. Install
# the guarded renderer and its preflight timer from the same release so a
# renderer/capability digest drift cannot turn a restart into a crash loop.
install -d /etc/systemd/system/rdstudio-otel-collector.service.d
install -m 0750 "$REL_DIR/ops/rdstudio-otel/render-config-safe.sh" /usr/local/sbin/rdstudio-otel-render-config
install -m 0644 "$REL_DIR/ops/rdstudio-otel/rdstudio-otel-collector-safe-render.conf" /etc/systemd/system/rdstudio-otel-collector.service.d/zz-dobs-safe-render.conf
install -m 0644 "$REL_DIR/ops/rdstudio-otel/rdstudio-otel-preflight.service" /etc/systemd/system/rdstudio-otel-preflight.service
install -m 0644 "$REL_DIR/ops/rdstudio-otel/rdstudio-otel-preflight.timer" /etc/systemd/system/rdstudio-otel-preflight.timer
systemctl daemon-reload
systemctl enable --now rdstudio-otel-preflight.timer
if ! systemctl start rdstudio-otel-preflight.service; then
  echo "rdstudio OTLP preflight failed，中止发布（未触碰在线进程）" >&2
  exit 1
fi

STANDBY_ACTIVE=0
if [ "$USE_STANDBY" = "1" ] && systemctl list-unit-files --no-pager d-obs-standby.service 2>/dev/null | grep -q '^d-obs-standby\.service'; then
  STANDBY_ACTIVE=1
  PREV_STANDBY="$(readlink -f "$STANDBY_LINK" 2>/dev/null || echo "$PREV")"
  say "阶段 1/2：预热热备槽 d-obs-standby (:${STANDBY_PORT}) 到 ${RELEASE}（主槽保持在线）"
  atomic_switch "releases/$RELEASE" "$STANDBY_LINK"
  if ! systemctl restart d-obs-standby || ! probe_instance d-obs-standby "$STANDBY_PORT"; then
    echo "热备槽就绪失败，立即回滚 standby-current 到 ${PREV_STANDBY}（主槽未受影响）" >&2
    journalctl -u d-obs-standby -n 20 --no-pager >&2 || true
    atomic_switch "$PREV_STANDBY" "$STANDBY_LINK"
    systemctl restart d-obs-standby || true
    exit 1
  fi
  say "热备槽就绪通过（/readyz=200 & /ops-observability=200），开始主槽零停机切换"
fi

say "阶段 2/2：原子切换主槽 /opt/d-obs/current 并重启 d-obs"
atomic_switch "releases/$RELEASE" "$CUR_LINK"
if ! systemctl restart d-obs || ! probe_instance d-obs "$PORT"; then
  echo "主槽健康检查未通过，自动回滚到 $PREV" >&2
  journalctl -u d-obs -n 20 --no-pager >&2 || true
  atomic_switch "$PREV" "$CUR_LINK"
  systemctl restart d-obs || true
  sleep 3
  echo "已回滚：current -> $(readlink -f "$CUR_LINK")，active=$(systemctl is-active d-obs)" >&2
  exit 1
fi

rm -f "$REMOTE_TGZ" "$REMOTE_TGZ.sha256"

# 告警 worker 与 Web 同库同版：暂停 timer、等待在跑 oneshot 自然排空后切换软链并恢复 timer。
WORKER_LINK=/opt/rdk-observability/current
if [ -d /opt/rdk-observability ] && [ "$(readlink -f "$WORKER_LINK" 2>/dev/null || true)" != "$REL_DIR" ]; then
  PREV_WORKER="$(readlink -f "$WORKER_LINK" 2>/dev/null || true)"
  TIMER_WAS_ACTIVE=0
  if systemctl is-active --quiet rdk-observability-worker.timer 2>/dev/null; then
    TIMER_WAS_ACTIVE=1
    systemctl stop rdk-observability-worker.timer
  fi
  for _ in $(seq 1 60); do
    st="$(systemctl show -p ActiveState --value rdk-observability-worker.service 2>/dev/null || echo inactive)"
    case "$st" in
      inactive|failed) break ;;
      *) sleep 1 ;;
    esac
  done
  atomic_switch "$REL_DIR" "$WORKER_LINK"
  if [ "$TIMER_WAS_ACTIVE" = "1" ]; then
    systemctl start rdk-observability-worker.timer
  fi
  say "worker 同步：${WORKER_LINK} -> ${REL_DIR}（上一版 ${PREV_WORKER}）"
fi

say "发布成功（zero_downtime_standby=${STANDBY_ACTIVE}）"
echo "current  -> $(readlink -f "$CUR_LINK")"
if [ "$STANDBY_ACTIVE" = "1" ]; then
  echo "standby  -> $(readlink -f "$STANDBY_LINK")"
fi
echo "上一版   -> $PREV"
echo "回滚命令 -> ln -sfn $PREV $CUR_LINK && systemctl restart d-obs && ln -sfn $PREV /opt/rdk-observability/current"
echo "release 数：$(ls -1 /opt/d-obs/releases | wc -l)，占用 $(du -sh /opt/d-obs/releases | cut -f1)"
REMOTE
then
  say "完成：$RELEASE"
  if [ "$RUN_E2E_SMOKE" = "1" ]; then
    say "执行公网真实浏览器 E2E 冒烟：$PUBLIC_URL"
    npm run ops:e2e-smoke -- --url "$PUBLIC_URL"
  fi
  echo "回滚点：上一版 release 仍在 /opt/d-obs/releases（建议保留 current + 上一个，其余可删）"
else
  # 远端拒绝了这次发布（sha256 不符 / 依赖不允许复用 / 健康检查回滚等）：
  # 清掉服务器上的上传包，别在 /tmp 里越堆越多；未切换的 release 目录留着便于排查。
  ssh "$HOST" "rm -f '$REMOTE_TGZ' '${REMOTE_TGZ}.sha256'" || true
  echo "发布未完成（见上面的远端报错）。服务器 /tmp 的上传包已清理；" >&2
  echo "若留下了半成品 release 目录，确认无用后删：rm -rf /opt/d-obs/releases/$RELEASE" >&2
  exit 1
fi
