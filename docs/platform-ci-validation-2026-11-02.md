# 全平台本机验证与依赖修复

2026-11-02。本轮从相机专项扩展到整个服务器、工具、插件、实际 PostgreSQL、干净安装与编译入口。**整体目标仍未最终验收，未发布生产服务。** 这是 macOS/arm64 本机验证，不冒充 GitHub Ubuntu runner、真实生产账号或现场画质结果。

## 修复内容

初次生产依赖审计返回 4 个受影响依赖条目：3 个 high、1 个 moderate。最终锁文件及实际安装树更新为：

| 依赖 | 原安装版本 | 最终版本 |
|---|---|---|
| undici | 7.30.0 | 7.30.1 |
| Zod | 根 3.25.76；若干嵌套 4.6.5 | 4.6.7，去重后的统一安装树 |
| body-parser | 1.20.8 | 1.20.9 |
| qs | 6.16.0 | 6.16.2 |

修复版本参照 [undici 维护者公告](https://github.com/advisories/GHSA-4w7w-5xrc-9h26)、[body-parser 维护者公告](https://github.com/advisories/GHSA-27r3-jxmh-p828) 和 [Zod 边界检查补丁](https://github.com/colinhacks/zod/commit/a0ebf970f2d752e5f58527cd2942ff48be4f46bd)。最终 `npm audit --omit=dev --audit-level=high` 返回 0 个已知依赖漏洞；这是当次审计结果，不是安全认证。

实际使用 Zod 4 的主入口，按[官方迁移说明](https://zod.dev/v4/changelog)修正所有单参数 record schema。告警规则用 `partialRecord(enum, ruleSchema)` 保留原来的稀疏键语义；未知规则及字段、非数值控制、身份与恢复限制仍按原约束拒绝。没有改用旧兼容入口或放宽验证来消除审计告警。

另复现了独立服务的监听错误：启动日志宣称本机，实际 socket 却为 `::`、接收所有接口。默认 HTTP 已改为 `127.0.0.1`，需要其他监听地址时显式设置 `RDK_OBSERVABILITY_HOST`；日志使用真实绑定端口并正确格式化 IPv6。修复前、修复后的默认地址及显式 `::1` 均有实际入口进程/socket/HTTP 回执，README 同步并修正了旧地址笔误。

## 检查结果

| 门禁 | 实际结果与范围 |
|---|---|
| 全量服务器源码测试 | 216 个文件、1,854 项：1,830 通过、24 个数据库条件用例在无 DB 进程中跳过、0 失败。隔离应用凭据，运行期间源码未变。 |
| Node 22 覆盖率冒烟 | 官方校验和验证的 Node 22.23.4；27 批覆盖全部 216 个文件，每文件恰好一次，同样 1,830 通过/24 条件跳过/0 失败；各批覆盖率摘要保留。不声明未合并的全局覆盖率百分比。 |
| 真实 PostgreSQL | PostgreSQL 16.14，独立临时 cluster、随机 loopback 端口、fsync/full_page_writes 开启。12 个文件分两阶段 81+9=90 项通过、0 跳过。全部 24 个数据库条件用例已按名称逐项对应到成功记录。包含真实持久化/重启、去重、tombstone、多副本、工作进程租约、共享看板、助手确认/持久任务、租户权限、设备令牌轮换与价格写入。 |
| 工具与插件 | Node 22 下 17 个测试文件、155 项通过、0 跳过。 |
| Python | Python 3.12.16，14 个文件、288 项通过，无跳过；含实际冻结 ISPStudio 数值源、相机/ISP wrapper 及隔离发布控制器测试。 |
| 构建与干净安装 | Node 22 实际 tsc 编译、proto 和已审阅的 CPU runtime 闭包；编译 JS 入口的健康、权限与 ISPStudio 引擎 source identity 通过。另在完整隔离副本执行干净 `npm ci`、typecheck、标准 `npm run build`，再启动该副本编译入口，全部通过。共享工作区的 node_modules 没有被这次 clean install 清空。 |
| Doctor | CI/开发模式通过并保留缺数据库/认证等 warnings；无配置的 production 模式明确返回失败，未把它写成生产就绪。 |
| 最终审计 | 生产依赖已知漏洞总数 0。 |

## 失败、资源与隔离记录

第一次扩展 PG 验收时，设备/价格用例正确拒绝共用已有 fixture 表。其失败后未关闭控制连接的测试进程保持存活；核对明确失败结果及 owned PID 后结束该失败进程，让其余用例完成。没有放宽空库保护；最终改用专用新库复验通过。

首次单进程 Node 22 coverage 与数据库并行时遇到真实 ENOSPC。失败日志保留，不计通过；核对已终止进程及归属后，只清理本轮 Node 临时运行时和明确命名的失败 coverage 目录（141 个原始覆盖文件、约 133 MB）。随后数据库、构建和覆盖率顺序执行；每个覆盖率批次结束都清理自己的临时文件。没有删除项目、共享缓存或其他会话数据。

第一次干净安装验收副本仅带 server/shared，漏掉被测试引用的 `tools/d-obs-log-bridge.d.mts`。保留类型检查失败日志，补齐实际工具/插件源码闭包后重新执行成功，没有移除测试或改弱 tsconfig。

最终临时数据库、编译目录、干净安装副本及 Node 22 二进制均已清理；正式服务使用的系统 Node 没有替换。可复用流程已补入发布技能的 `references/full-ci-resource-bounds.md`。

## 本机平台与板端复验

重载本机工作台后，19 个真实实验保留，匿名请求 403，私有入口文件身份保持不变。实际新 PNG：

- 帧 `5770a631-bff5-4787-b354-ba92b6f209d2`，3840×2160，501,726 字节。
- 下载字节 SHA-256：`21fe5e5a22cbf172eaf1c2085aa67fbff2712f94d602c33f740b426c61aea422`。
- 帧绑定参数哈希：`53a1c1a209759db6a1fa315cea7dd1798928cbbda16f47d0eaa90dd0963b923a`；本轮没有 ISP 调参或真实视觉模型调用。
- 停止后实际 probe：streaming=false、cleanupRequired=false、writeOutcome=idle。

已安装 Qoder 副本的 75 项 manifest 字节/哈希校验通过；从实际安装副本 stdio 发现 50 个工具，并经平台完成新板端 probe 与 readiness。四项标定映射仍准确显示空绑定的 unavailable，没有自动启用诊断绑定。板端仅一个正常 sunrise UID 1000 daemon，journal=restored、cleanupRequired=false，相机/ISP/native 身份保持原版本。

证据及源码/制品身份位于 `.codex/artifacts/platform-ci-20261102/validation-summary.json`，旁边保留最终结果、各次失败、资源恢复和清理记录。安装桥成功不等于 Qoder 原生 Agent 成功；PNG 不是 Bayer RAW。

## 尚未满足的整体要求

现场暗场、平场、独立照度、灰卡和色卡仍不可用；物理 RAW/CFA/INCK 资格、完整真实 AI 画质验收、Qoder 原生 Agent、真实生产 SSO/跨模块业务、物理断连/板端重启和长期稳定性仍未全部通过。本轮本机软件检查不能替代这些要求，不能宣布整个平台与插件全部交付完成。
