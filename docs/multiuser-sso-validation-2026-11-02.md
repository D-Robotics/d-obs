# 本机多账号与租户权限复验

2026-11-02。证据目录：`.codex/artifacts/multiuser-sso-20261102/`。

本轮启动真实 `server/main.ts`、新建私有 PostgreSQL 16.14，以及仅回环的合成 HTTP SSO 上游。
没有替换鉴权中间件。登录经平台标准表单／`/api/ops/auth/login`，身份经真实 relay 恢复，租户角色来自实际数据库成员关系。
上游账号和租户明确命名为合成验收数据；这不代表生产 SSO、真实业务或相机验收。

## 账号与范围

| 合成账号 | 实际权限 |
| --- | --- |
| ops | 唯一进入平台管理员 allowlist 的账号 |
| alice | acceptance-a 的 owner、acceptance-b 的 member |
| bob | 仅 acceptance-a 的 member |
| carol | 仅 acceptance-b 的 owner |
| outsider | 身份有效，无租户关系 |

只用临时管理员 token 经正常 API 创建两个租户和四条初始成员关系。浏览器再由 Alice 在 A 租户新增 fixture-guest，
随后独立 PG 快照及 Bob 页面均读到该记录。没有在 SQL 中直接注入角色，也没有把 member 加入全局管理员名单。
业务看板属于平台管理员域，本轮验证 member 深链回落，未把全局共享看板误作租户看板。

## 结果

- 64 次运行断言通过，含重启后的重复验证，0 失败：五账号标准登录和身份、owner/member 角色、跨租户拒绝、拒绝越权授权、全局配置写入拒绝、最后一名 owner 不可降级、探针 token 不可读组员名单、member 不可轮换 token，以及负向写入未落库。
- 浏览器 10 项 DOM 检查及 1 项独立 PG 回执核对通过：Alice 切换到 B 后无添加／角色操作，Bob 换号后仅有 A 租户、无前一租户 Carol 数据；手机 390px 无横向溢出，“更多”内有唯一退出入口；管理员看板深链回落总览。
- 真实 Web 与 PG 均重启一次，成员快照前后相同。Bob 刷新及新标签仍为只读，并保留浏览器新增组员。无租户账号得到明确账号 ID 和开通说明，不显示组员名单，随后正常退出。
- 实际 PG `fsync=on`、`full_page_writes=on`。运行所用 server/shared 源码哈希前后相同，本轮没有产品代码改动，因此没有重复运行已完成的全服务门禁。

保留 `runtime.json`、`browser-evidence.json`、`browser-checks.json`、三张界面截图及脱敏 Web/PG 日志。
首次证据校验错误地把增量 AX 文件当完整快照，导致 owner 文案断言失败；该校验失败单独保留，未归因于产品。
最终新增组员采用实际 CUA 操作回执、随后 Bob 的 DOM 与独立 PG 成员快照交叉核对，不补造缺失 AX 内容。

## 清理与限制

临时密码和 token 均置于 0700 私有目录内的 0600 文件，未进入保留日志或命令参数。
已停止自己创建的 Web、PG 和合成 SSO，删除私有 cluster／状态／凭据，关闭两个验收标签并重置视口；Web 端口已拒绝连接。
相机本机服务与现有插件安装未改动。

本轮补齐一条本机多角色路径；生产 SSO、角色变更中的在途请求、所有模块业务、Qoder 原生 Agent、板卡及物理画质条件仍不能据此判通过。

![member 只读视图](../.codex/artifacts/multiuser-sso-20261102/member-readonly-desktop.png)
