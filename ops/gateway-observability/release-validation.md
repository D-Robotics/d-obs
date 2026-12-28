# 模型网关发布验证

## 在开发机或独立 CI 验证

以普通用户从仓库根目录执行。RELEASE 指向解包后的候选副本。测试需要 Python 3、Node 22.23 或兼容版本和带 HTTP/2 的本机 Nginx。使用冻结分流配置时，Nginx 还要支持 PCRE 命名捕获。无需生产凭据或真实模型。

```sh
set -eu
p=ops/gateway-observability
python3 -IB "$p/verify-gateway-release.py" "$RELEASE" "$NGINX"
```

验证客户端断开补丁时，可附加 `--before "$BASE"`，用未修正版本复现旧告警。验证生产分流模板时，附加 `--map-snapshot "$SNAPSHOT"`，提供已冻结且符合租约控制器原始摘要的配置副本。摘要不符直接停止。不要把整套线上配置或凭据复制到测试区。

- [离线入口](verify-gateway-release.py)先检查执行身份和主机，再运行隔离回归、代理重试与大请求、租约切换和回滚、HTTP/2 取消场景。任一步失败均以非零状态退出。代理测试使用 1 KiB 请求体缓冲区，验证合成的 65,538 字节请求在正常路径和连接失败切备路径都完整到达一个上游。
- [公共检查](nginx-fixture.py)在配置校验与进程启动前分别执行。拒绝 root、Linux 有效特权、生产标志、无法检查的主机和越界存储。所有监听使用回环地址。五个临时路径都要显式指向私有目录，日志与 PID 也限定在该目录。Nginx 只继承本地路径变量。直接调用原来的三个脚本也会执行检查。
- CI 运行 [test-nginx-fixture.py](test-nginx-fixture.py)。它不需要真实 Nginx。完整的离线发布回归还要使用候选副本和实际 Nginx。打包测试工具时保留目录层级和公共检查文件。禁止复用历史交付包中的旧版测试脚本。

## 生产机只读检查

当前 RDK Studio 网关主机使用 `www-data` 和 `/var/lib/nginx` 下的五个 0700 目录。即使 `nginx -t` 和 `nginx -T` 也可能按配置调整目录属主。不要用测试配置在生产机上运行它们。

生产入口 `rdk-gateway-rollout storage-status` 仅打印目录快照。[发布入口](guarded-rollout.py)在其他命令执行前后自动核验快照，检查失败会以非零状态退出。若执行后才发现漂移，先核实已执行的动作，不要直接重放命令。安装时在仅 root 可写的独立版本目录内放置本入口、检查器、原有发布入口 `rollout-base` 及其纯十六进制摘要 `rollout-base.sha256`。核对原入口及候选状态后原子切换命令链接，保留原文件供回退。不要将已包装的入口再次当作原始入口。

在本地将 GATEWAY_HOST 设为已配置好主机指纹和认证的 SSH 目标。下列函数只通过标准输入传入[只读检查脚本](check-nginx-storage.py)，不在生产机落盘。每个切换阶段前后各执行一次，并比较结果。

```sh
set -eu
umask 077
proof=$(mktemp -d)
gateway_storage_snapshot() {
  ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$GATEWAY_HOST" 'python3 -IB -' \
    < ops/gateway-observability/check-nginx-storage.py
}
gateway_storage_snapshot > "$proof/before.json"
# 在已获授权的范围内执行本阶段操作。
gateway_storage_snapshot > "$proof/after.json"
cmp "$proof/before.json" "$proof/after.json"
```

检查器只读目录元数据。目录丢失、被替换为软链接、属主或权限不符合基线都返回失败。快照另包含组和 inode，便于比较前后是否发生替换。异常时保留现场、停止下一阶段、核对工作进程和入口错误，不做递归改权或自动重试。快照不能证明客户端最终收到响应，还需核对入口状态、网关请求终态和用户运行记录。

继续发布时沿用现有租约保护流程。不得跳过排空检查或重放用户请求。
