---
name: rdk-model-quant-deploy
description: RDK 开源算法模型量化与 TROS 端侧部署工作流，把 YOLO 等开源模型从源码/权重/ONNX 走到板型匹配的 .bin/.hbm，再用 TROS dnn_node 或官方算法包完成部署和验收。触发词：模型量化/算法部署/YOLO26/YOLO/ONNX/hb_mapper/dnn_node/BPU部署/TROS部署。不适用：只查询 Model Zoo 性能或下载现成模型（rdk-model-zoo）、只跑预装 demo（rdk-robot-dev/rdk-x5-ai-detect）、训练/标注数据集。
version: 0.1.0
trigger: 模型量化,算法部署,YOLO26,YOLO,ONNX,hb_mapper,dnn_node,BPU部署,TROS部署,开源算法部署
risk: medium
permissions: workspace_read,workspace_write,device_exec,network
delegate_preference: local
requires_board: true
approval_level: confirm
cooldown_seconds: 0
scheduler_template: app_development
category: Deploy
primary_intent: deploy-model
example_query: 帮我把这个 YOLO 模型量化成 RDK 可跑的模型，并接到 TROS dnn_node 上板验证
---

# RDK Model Quantization And Deployment

## 适用场景
- 用户给出 YOLO/检测/分割/分类等开源算法仓库、权重或 ONNX，需要量化并部署到 RDK。
- 已有量化产物但 TROS `dnn_node` / launch / workconfig 没接好。
- 需要从“能导出模型”走到“板端 BPU 真实加载并有可见输出”。

## 输入清单
- 目标板型、BPU 架构、RDK OS、TROS 版本。
- 模型来源：仓库 URL、commit/tag、权重、输入尺寸、类别数、预处理/后处理。
- 量化环境：主机 Docker/toolchain 版本、校准数据路径、期望输出格式。
- 部署目标：纯推理、摄像头输入、Web 展示、ROS topic 输出或集成 pipeline。

## 执行流程
1. **先分流**
   - 只是问现成模型和性能：转用 `rdk-model-zoo`。
   - 只是体验官方算法：转用 `rdk-robot-dev` 或板型专用 AI skill。
   - 需要自有/开源模型转换、配置、部署：继续本 skill。
2. **板型和模型格式锁定**
   - 读取或探测板型，明确 BPU 架构；`.bin/.hbm` 不跨架构复用。
   - 核对官方 Model_deploy 文档、Model Zoo 近似 demo 和 TROS dnn_node 配置样例。
3. **导出与量化**
   - 在主机工作区准备模型导出脚本；导出 ONNX 后先做 shape/opset/算子检查。
   - 使用目标板型匹配的 Horizon toolchain：先 checker，再准备 50-100 张代表性校准图片，再 makertbin。
   - 保留量化日志、checker 结果、输入输出节点名和最终模型 hash。
4. **TROS 集成**
   - 复用官方 `dnn_node_example` 或对应算法包的 workconfig/launch 结构。
   - 明确模型路径、输入宽高、类别文件、前后处理参数、topic 名称。
   - 若需要代码改动，最小化改动后构建；不要把 demo 临时脚本当成最终交付。
5. **上板验证**
   - 上传模型和配置到板端安全目录，例如 `/userdata/models/<task>/` 或项目工作目录。
   - 启动 TROS pipeline，采集 `ros2 node list`、`ros2 topic list`、推理日志、BPU 使用率或 `hb_eval_perf` 证据。
   - 成功标准必须是用户可感知现象：检测框、topic 消息、Web 页面、fps 或日志中的模型加载成功。

## 工具映射
| 场景 | Moss | 外部 agent |
|------|------|------------|
| 官方资料核对 | `rdk_doc_search_local` / `web_fetch` | 读取 SKILL.md 后用原生网络或用户提供资料 |
| 主机代码/脚本 | `read` / `edit` / `exec` | 原生 coding agent 能力 |
| 板端部署 | `device_exec` / `device_file_*` | RDK MCP board tools |
| 长任务执行 | `todo_write` + `device_exec` / `device_file_*` 分步执行并验收 | 分步 `device_exec` + 文件工具 |
| 显式板端 Agent 委派 | `board_openclaw_delegate` | 不适用，除非外部 agent 自带同等能力 |

## 输出要求
- 给出板型到模型格式的映射结论。
- 给出量化命令、配置文件、模型产物路径、部署命令和验收命令。
- 区分“官方 demo 已跑通”“自有模型已量化”“TROS pipeline 已接通”三个里程碑。

## 禁止事项
- 本 skill 会触发的 mutation：本地脚本/配置写入、模型文件生成、板端文件写入、板端进程启动。
- 禁止把 ONNX 导出成功当作 BPU 部署成功。
- 禁止跨板型复用 `.bin/.hbm` 或编造 fps/精度。
- 禁止跳过 checker、校准数据和板端加载日志。
