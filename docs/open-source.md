# 开源与生态边界

d-obs 的开源策略分为两层：

1. **核心平台与协议**：Apache-2.0，优先兼容 OpenTelemetry OTLP、Prometheus exposition、
   Phoenix/Langfuse/OpenInference 语义、Grafana JSON 和 MCP。核心数据模型不依赖某一家
   模型供应商。
2. **部署适配器**：RDK Studio SSO、D-Robotics 模型网关、生产通知渠道和内部数据库表属于
   部署适配层，可以由部署方替换，不应成为核心协议的隐式前提。

## 可替换边界

- 采集：OTLP HTTP JSON、HTTP protobuf、gRPC、设备 heartbeat、Prometheus scrape。
- 存储：PostgreSQL 是默认小规模实现；Prometheus/VictoriaMetrics 承担长期指标历史；在
  指标日增或查询延迟达到门槛后，可替换为专用分析存储。
- 身份：固定 API token、服务/租户 ingest token、SSO adapter 三种方式都通过统一 principal
  进入平台。
- 执行：行动环只调用白名单剧本，不允许把任意 shell 或脚本下发到设备。

## 发布一个可复现环境

发布前应提供：Node.js 22、PostgreSQL、Prometheus/Grafana（可选）、最小 OTLP 示例、
环境变量样例和不含敏感数据的演示数据库。生产专用依赖必须在文档中标出，不能让默认
`npm ci` 隐式依赖未公开的内部仓库。

## 贡献门槛

提交前运行 `npm run typecheck`、`npm test`、`npm run build`。涉及协议、隐私、告警或设备
命令的改动必须同时更新 schema、文档和回归测试。

## 机器人数据回放与可视化（Foxglove / Lichtblick / Rerun）

- **回放产物用开放格式**：事件导出、抓拍片段统一用 MCAP（开放容器格式），不绑定任何单一 viewer
  的私有格式或云端 API；查看器可替换。
- **Lichtblick 只替代 Foxglove 的本地回放层**：它是 Foxglove Studio 的开源分支（MPL-2.0，
  开放核心模式），可直接替代的部分是——本地拖入 MCAP / ROS 1/2 bag 回放，3D 场景、相机
  图像、曲线图、Raw Messages、诊断面板，自定义布局与面板扩展，以及实时连接运行中的 ROS
  节点；免费、数据留在本机、无需账号。**替代不了**的是 Foxglove 的数据平台层（车队级录制
  上传、索引、跨设备检索、语义搜索、Automations），以及商业版在渲染性能（曲线 4x、状态
  切换 40x、WebGPU 解码）和 AI 辅助布局 / MCP 接入等能力。MPL-2.0 下部分功能可能只对
  付费版开放，不能假设 Lichtblick 与 Foxglove 商业版同级。
- **因此分工是**：单会话本地回放默认推荐 Lichtblick（或 Foxglove 桌面版），文档与导出物不
  强制依赖任何一家；车队级录制管理、事件包索引与检索这一层不由 Lichtblick 提供，也**不引入
  Foxglove 云端作为依赖**——它和我们的「事件包 + 车队视图」是同一层，由 d-obs 自己承担；
  跨工具协作的接口就是 MCAP 文件 + 标准附件（快照、报告、命令回执）。
