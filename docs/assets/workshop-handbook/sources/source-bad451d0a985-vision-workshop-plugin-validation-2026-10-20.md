# 四小时视觉 Workshop 插件：Studio 集成验收记录

日期：2026-10-20。结论：课程编排插件 0.1.0 的软件集成通过；四小时整课实机验收未完成。

## 本次实际做了什么

新建 `plugins/rdk-vision-workshop`，包含一个课程技能、两个只读 MCP 工具、240 分钟时间表、逐阶段证据要求、操作稿和 ISP 到检测管线的交接要求。插件调用方法复用宿主已接入的设备/开发能力，不内置训练引擎，也不冒充相机原子服务。

使用本机已安装的 `/Applications/RDK Studio.app` 1.4.4。为避免与其它正在运行的任务争用，启动该发行包的真实后端和界面，使用独立配置/数据目录与本地合成 SSO。界面运行在内嵌浏览器；没有启动第二个原生 Electron 窗口。没有复制用户凭据，没有修改当前用户配置，没有操作硬件。

## 验收结果

| 项目 | 结果与证据边界 |
| --- | --- |
| 插件导入与启用 | 实际 Studio 插件中心导入，显示 0.1.0、1 技能、1 MCP 服务并启用 |
| 安装完整性 | 实际安装副本全部源文件与包内 SHA-256 清单一致 |
| 可移植安装 | 导入后改名移走源目录，后续调用使用安装副本 |
| 技能解析 | 发行包自带 SkillRegistry 显式传入插件技能目录后匹配成功；自动技能路由未通过 |
| 原生 MCP | 通过 Studio 配置接口保存显式连接，再由发行包原生 Moss loader 发现并执行两个工具 |
| 界面检测 | 设置→MCP 服务显示“可用”“已发现 2 个工具”，权限均 readonly，其余默认 deny |
| 正向调用 | vision_course_plan 返回 240 分钟与完整操作/交接说明；vision_course_stage(live) 返回 tuning_in_detection_pipeline 证据要求 |
| 错误路径 | 非法阶段被拒绝；Moss 将服务器错误包装为 MCP_CONNECTION_FAILED，保留 unknown_stage 原因 |
| 执行状态 | 所有返回保持 planning_only / not_executed，没有生成硬件成功回执 |
| 真实 LLM Agent | 未执行：隔离合成账号显示配额 0，且未连接板卡；未伪造设备绕过宿主条件 |
| GPU / PTQ / BPU / 调优相机检测 | 本次均未执行，不以插件可调用代表模型或画质验收 |

![真实发行包界面中的插件导入结果](assets/workshop-handbook/studio-plugin-installed-final.png)

图注：Studio 1.4.4 独立配置、合成登录的真实界面；证明插件导入，不证明实机成绩。

![原生 MCP 配置检测发现两个工具](assets/workshop-handbook/studio-mcp-two-tools.png)

图注：显式配置后实际检测结果。1 个 MCP 服务提供 2 个工具，数量含义不同。

## 发现的宿主兼容性问题

本机安装版能够扫描并展示插件，但在本次环境中，原生 Moss 路径没有自动装配该插件的 MCP 与技能。不能仅根据插件中心的数量宣称 Agent 已接入。

包内提供 `mcp/studio-config.mjs`，从稳定的安装目录运行，输出当前目录对应的 MCP 配置，再在 Studio 设置→MCP 服务导入。生成器只输出配置，不读取凭据、不写宿主配置。导入时保留其它 MCP 服务。`vision_course_plan` 同时返回完整操作稿，使尚未自动加载技能的宿主能通过工具取得课程方法；这不等于自动技能路由已修复。

## 可复核制品

正式包：`rdk-vision-workshop-0.1.0.zip`。

SHA-256：`7fe2b99027fbf2663cc03989c3b12be308efabc1fdaaa477b519a9876b7154dc`。

源代码与安装说明：`plugins/rdk-vision-workshop/README.md`。构建器：`tools/package-vision-workshop.py`。源测试：`node --test plugins/rdk-vision-workshop/mcp/server.test.mjs`，3 项通过。

本机完整证据目录：`~/.codex/task-artifacts/vision-workshop-plugin-20261020/`，正式 ZIP 在 `final/`；最终宿主回执 `installed-studio-host-final.json`，原生日志 `host-check-final-rerun.log`。初次无显式配置的回执为 `installed-studio-host-report.json`；最终回执的 beforeExplicitMcpRegistration 已包含上次保存的配置，不能用它证明自动注入。

## 距离课堂可用还差什么

下一轮必须在独占的真实 X5 与相机、正常 Studio 账号和预配置 GPU/转换主机上执行：真实 Agent 调用→点亮与新图→ISP A/B/A 和恢复→本组数据短训→导出与 PTQ→BPU 静态图→检测管线加载所选 tuning、独立回读和新图→实时框与计时→最终恢复与制品。按手册 240 分钟预算逐段记录实际耗时；当前不承诺这条组合链路已经通过。
