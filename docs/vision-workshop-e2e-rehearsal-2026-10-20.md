# 四小时视觉 Workshop：真实环境实跑记录

日期：2026-10-20。整体状态：**未跑通完整主线，已完成真实 Studio Agent 接入和官方模型 BPU 静态图支线**。不是四小时整课通过回执。

## 本轮执行环境

使用用户正在运行的 RDK Studio 1.4.4、真实登录会话和已在线的 X5 SSH。板端 Ubuntu 22.04.5、RDK 3.5.0、内核 6.1.83。本轮没有合成登录或 fixture 硬件。

将 `rdk-vision-workshop` 0.1.0 实际导入当前用户插件目录，并通过 Studio 已认证 MCP 配置接口新增只读课程连接。原有 duck-lab、学习平台云连接与 d-obs-agent 配置逐项比对保留，禁用列表保持原值。

## 按阶段核对的实际结果

| 环节 | 本轮结果 | 证据与限制 |
| --- | --- | --- |
| 课程插件 | 通过 | 当前用户实例已安装并启用；原生检测发现 2 个只读工具 |
| 真实 Studio Agent | 部分通过 | Run `7a1f4632-de69-4bb8-b5c6-c903ba41b687` 实际调用课程计划、live 阶段、算力、数据集与板端命令，终态 completed_partial |
| X5 连接 | 通过 | 经过 Studio 同账号的板端执行接口实读系统、依赖和文件，不只看 UI 在线灯 |
| 相机点亮与 ISP | 未执行 | 检查时 host2 为 user/init/start=0；随后确认另一活跃任务“检查局域网开发板相机”正在处理同一设备曝光/增益实验，不能由短暂空闲推断已经交接独占 |
| 相机原生入口 | 未接通 | 当前安装实例的 `/api/vision-workshop/capabilities` 返回 404；课程插件本身不增加原生相机工作区或相机 SDK 服务 |
| 检测数据 | 未就绪 | 当前 Studio 本地 Duck Lab 数据集列表为空，没有选定本课已标注检测数据；不拿机器人轨迹或旧现场图冒充训练集 |
| GPU 微调 | 未执行 | 两个登记资源只声明 microduck-rl。实际健康测试一个在线、一个离线；在线资源 CUDA/GPU/显存字段仍为 null。说明尚无选定的 YOLO 训练环境，不代表物理 GPU 不存在 |
| 导出与 PTQ | 未执行 | Mac 为 arm64，无 Docker 命令和 horizon_tc_ui；X5 无 torch/ultralytics/onnx，未找到转换工程。尚未选定兼容 X5 的转换主机和模型制品 |
| BPU 静态图 | **备用模型支线通过** | 经 Studio 板端命令接口运行已有官方 YOLO11n，11 个检测框，实际输出/前后处理/文件哈希均留证；不是本组训练模型 |
| 调优相机实时检测 | 未执行 | 尚未交接相机独占，也没有本轮 ISP→检测管线回读与新帧证据 |
| 交付与释放 | 部分完成 | 图、日志、哈希与阻塞回执已保存；本轮未启动相机或常驻推流，BPU 单次进程已结束，未修改系统模型和官方示例 |

## 实际 BPU 检测结果

![X5 BPU 官方预训练 YOLO11n 静态图输出](assets/workshop-handbook/x5-bpu-static-20261020.jpg)

图注：本轮真实 X5 BPU 输出。输入为板端官方 `kite.jpg`，不是现场相机帧；5 个 person、6 个 kite，共 11 框。它只能验证备用模型推理支线，不证明现场相机、训练、量化或任务精度通过。

- 实际模型：`yolo11n_detect_bayese_640x640_nv12.bin`，输入为 NV12，逻辑尺寸 640×640，6 个输出头。
- Python 实际输入 buffer 为 uint8 `[1, 960, 640, 1]`，与 NV12 的 1.5 倍平面布局对应；不能把 buffer 布局误写成网络 RGB 输入尺寸。
- BPU Platform 1.3.6，HBRT 3.15.55.0，DNN Runtime 1.24.5；日志实际报告 X5，绑 BPU core 0。
- 单次模型 `forward` 测得约 **15.8 ms**，不含采集、预处理、后处理、编码与传输，不据此换算实时 FPS。
- 模型 SHA-256：`1cbe63d90aecaf094349b8ec3199a000c7041ed7a62b5aee163673d3047024c4`。
- 结果图 SHA-256：`089e8a397852748aea3ec1cbe48f412325fb7d50638bcd1a87fd6e05442a1c20`；经 Studio 文件下载接口取回后独立核验相同。

实际复用板端官方 `YoloV11` 类的预处理、forward、解码、NMS 与画框；没有重写输出头，也没有修改 `/app`。审查原脚本后确认 nashe 下载分支是“模型路径不存在时”才触发，并非无条件覆盖。传入已经存在的 bayese 绝对路径即可；不需要凭先前摘要盲改官方脚本。

## 真实 Agent 的执行失败也保留

第二轮 Studio Run `a3ab94c5-fabb-4e1c-b5d7-ce460694a2fc` 没有完成 BPU 推理，终态 completed_partial：

1. 当前轮工具装配不含 `device_exec`，实际调用得到 Unknown tool；上一轮能用不能证明下一轮仍可用。
2. 转到本机 `exec` 后报 `sandbox-exec: sandbox_apply: Operation not permitted`，退出码 71。没有关闭沙箱或放宽保护来绕过。
3. Duck Lab 板端 Agent 返回 `SIM2REAL_BOARD_AGENT_NOT_CONFIGURED`；临时设备登记连接被拒后，该 Agent 已删除其创建的登记。

随后由本次操作员通过同一真实账号的 Studio `/api/devices/:id/exec` 和文件下载接口执行 BPU 支线，保留该 API 自身的权限和命令检查。这是 **Studio 设备接口执行成功**，不能写成 **第二轮原生 Agent 自主完成推理**。相机、训练、PTQ 的缺口也没有因此消失。

## 原始证据与继续条件

[机器可读的实跑回执](assets/workshop-handbook/e2e-receipt-20261020.json)记录阶段状态、Run ID、模型与图哈希、清理范围。完整本机证据位于 `~/.codex/task-artifacts/vision-workshop-e2e-20261020/`，包括 `static-report.json`、`static-execution.json`、`studio-agent-bpu-failure.json`、`e2e-receipt.json` 和执行脚本。会话凭据仅在内存读取，没有复制到证据或插件。

继续主线需要明确三项：同一相机的独占交接；已有视觉训练 GPU 项目和标注数据位置；匹配 X5 的 PTQ 环境。还需修复 Studio 每轮工具装配，重新验收真实 Agent 的执行路径。当前不能承诺四小时内整课完成；环境准备应在课前完成，再测一次同一组合的逐段耗时。
