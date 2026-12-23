---
name: RDK X5 YOLO Web 黄金路径
description: 在已连接的 RDK X5 上启动摄像头、BPU YOLO 检测与浏览器实时预览，并用结构化后置条件验收网页和检测输出。当用户要求“跑 YOLO/摄像头实时检测/网页看检测框/X5 vision demo”时使用。触发词：YOLO/目标检测/网页检测框/X5 vision/camera detection/web preview。不适用：离线图片推理、非 X5 平台、只询问模型原理。
version: 0.1.0
trigger: YOLO,目标检测,网页检测框,X5 vision,camera detection,web preview
risk: medium
permissions: device_exec,network
delegate_preference: board
requires_board: true
approval_level: confirm
cooldown_seconds: 0
scheduler_template: none
category: Procedure
primary_intent: deploy-model
example_query: 在这台 X5 上跑摄像头 YOLO，并让我从网页看到检测框
teaching_anchor: x5-yolo-web-postconditions
must_cite:
  - 进程存在不等于演示成功；网页、数据端口和检测 topic 都要通过验收。
  - X5 的 BPU 模型与架构绑定，不得拿 X3 模型替代。
---

# RDK X5 YOLO Web 黄金路径

## 适用场景

- 在 X5 上把 USB 或 MIPI 摄像头接入 TROS YOLO 示例。
- 用户需要在浏览器实时看到检测框，而不是只看终端日志。
- 已经启动示例，但需要判断“到底能不能演示”。

## 成功合同

只有 `device_workflow_verify` 对 `x5-yolo-web` 返回 `VERDICT: PASS` 才能报告完成。成功至少包含：

- 板型为 X5，存在可用 `/dev/video*`。
- 相机、DNN、websocket 三类 ROS 节点均在运行。
- 8000 网页端口和 8080 数据端口监听，板端本机请求 8000 成功。
- 存在检测输出 topic；若用户要求完整实机验收，`live` 级别还必须收到一条真实检测消息。

## 执行流程

1. **只读预检**
   - 调用 `device_diagnose` 确认板型与 SSH 可达。
   - 调用 `device_cameras` 确认摄像头节点、格式和占用者。
   - 不确定 USB/MIPI 时，根据设备清单选择；不得盲目并行启动两套相机节点。
2. **说明影响并启动**
   - 向用户说明将停止冲突的演示进程并启动相机、DNN、websocket 进程；用户本轮已明确要求运行该演示时，可视为对这些可逆进程变更的授权。
   - 用精确进程名停止旧实例，禁止宽泛 `pkill -f yolo`。
   - 在 `/app/ai_inference/03_mono2d_body_detection/ros2_ws` 下 source `/opt/tros/humble/setup.bash`。
   - USB 相机使用 `CAM_TYPE=usb`，MIPI 使用 `CAM_TYPE=mipi`；启动 `dnn_node_example.launch.py`，配置文件用 `config/yolov8workconfig.json`，图像尺寸 640×480。
   - 后台运行时保存 PID 和日志路径，等待 5–8 秒再验收。
3. **确定性验收**
   - 先调用 `device_workflow_verify`：`{"scenario":"x5-yolo-web","evidence_level":"readiness"}`。
   - readiness PASS 后给出 `http://<板端IP>:8000`，并明确 8080 是数据端口，不是用户首页。
   - 用户在镜头前放置目标后，调用 `device_workflow_verify`：`{"scenario":"x5-yolo-web","evidence_level":"live","live_timeout_seconds":12}`。
4. **失败恢复**
   - 相机失败：检查占用者、像素格式和 USB/MIPI 选择，不反复重启同一命令。
   - 网页失败：分别检查 8000、8080 与 websocket 日志。
   - topic 有但无 live 消息：检查相机帧输入、模型配置和 DNN 日志；保持 PARTIAL，不得报告成功。

## 工具映射

- `device_diagnose`：板型、资源与网络预检。
- `device_cameras`：只读相机枚举和占用诊断。
- `device_exec`：启动/停止可逆演示进程、读取日志。
- `device_workflow_verify`：唯一的黄金路径完成验收工具。

## 输出要求

- 报告 `VERDICT`、通过检查数、网页 URL、日志路径和未通过项。
- 区分 `readiness` 与 `live` 证据；没有 live 消息时只说“服务就绪”，不说“真实检测已通过”。
- 失败时保留关键日志尾部和一个最小下一步。

## 禁止事项

### Mutation 工具清单

- 本 skill 会触发 `device_exec` 启停板端演示进程；`device_diagnose`、`device_cameras`、`device_workflow_verify` 为只读工具。

### 硬禁忌

- 禁止只凭进程、PID 或“launch 没报错”宣布完成。
- 禁止下载或替换架构不匹配的 BPU 模型。
- 禁止未经说明改写系统服务、网络配置或持久化开机启动。
