# RDK Camera AI · 产品文档

> 对比版图文文档（真机调前/调后动图、与人工调参及手动标定工具的能力对比、实测数据）：[camera-workshop-product.html](camera-workshop-product.html)

| 项 | 内容 |
| --- | --- |
| 产品名称 | rdk-camera-workshop（RDK Camera AI / 地瓜相机调试助手） |
| 当前版本 | **1.3.1** |
| 作者 / 维护 | D-Robotics |
| 形态 | RDK Studio 插件 / 兼容 MCP 宿主连接器 + d-obs 视觉服务端 |
| 一句话定位 | 在 Studio 或兼容 MCP 宿主里，用自然语言完成相机点亮、有界调参、**确定性自动调参**、客观评分、**A/B 盲评**、恢复与交付的可审计执行与测量系统。 |

---

## 1. 产品定位

### 1.1 解决什么问题

相机调试与 ISP 调优长期依赖资深工程师：查规格、配模式、开流、试参、对比、恢复，一轮以小时计，试错过程不可追溯，不同人调出的结果也难以复现。

本产品把这条链组织为 **59 个服务端原子工具 + 6 个连接器侧本地工具**，由 AI 在显式授权与硬边界内执行：

- 工程师说目标（「画面偏暗、偏暖，改善一下」），系统完成：解析目标 → 读取真实控制范围 → 一次写入多项控制 → 独立回读 → 采新帧 → 0–100 客观评分 → 未达标自动回退重试或回滚；
- 每次写入前有资格/快照检查，写入后有独立回读，随时可恢复原始配置；
- 全程哈希留痕，调参结果、前后帧、盲评页与投票可归档、可复算、可交付；
- 客观评分与主观盲评分开呈现，模型判断、统计分数与人工评分互不冒充。

### 1.2 目标用户

| 用户 | 典型诉求 |
| --- | --- |
| 相机/ISP 工程师 | 接入新相机、定位 MIPI/UVC 出图问题、系统调曝光/降噪/锐化/白平衡 |
| 机器人产品/测试工程师 | 换摄像头后快速把画面调到可用，并留下可复核的前后证据 |
| 课堂/培训组织者 | 标准化演示「调前/调后」，用盲评页收集学员真实主观判断 |
| 平台/运维 | 多工位连接自检、能力发现、交付包与验收记录归档 |

### 1.3 设计原则

1. **证据优先**：只认真实回执、独立回读与新帧哈希；没有证据就报缺口。
2. **硬边界**：模型只能改实际 SDK/控制面允许的字段；未授权、未建模的能力保持只读。
3. **诚实评价**：客观评分、盲评、模拟预览都是决策辅助，不等于人工画质验收或物理标定。
4. **可复现**：确定性求解器 + 固定权重 + 归档哈希；同一输入得到同一结果。

---

## 2. 1.3.1 更新亮点

| 能力 | 说明 |
| --- | --- |
| MIPI RAW 采集清单 | 新增技能参考《MIPI RAW 采集清单》：按 ISP Lab 与上游 `x5.py` 的命名/数量/灯型约定，列出 BLC、NP、LSC、CCM、AWB、CA 的采集前提、交付与留证边界；明确 UVC 不适用 |
| ISP Lab 外部参考 | 记录 `hackathon.d-robotics.cc/isp-lab/`（Arm v3.52 · Linear Bayer）的输入、模块、逐码核验、参考工程、JSON/PDF 交付与 24 小时会话边界；作为 MIPI 实拍后的外部对照，不替代 X5 上板复验 |
| 1.3.0 能力 | 在线/离线确定性自动调参、A/B 盲评、采帧稳定化、X5 回灌探针实测与文档（见下） |
| 在线确定性多参数自动调参 | `vision_auto_tune_run`：目标解析 → 一次写入多项实际可写控制 → 独立回读 → 复拍评分；未达保留阈值或出现裁切/亮度/白平衡回归时按 1 → 0.5 → 0.25 缩小改动幅度重试，仍无改善则回滚到最优快照并复核 |
| 离线三件套 | `vision_auto_tune_plan`（方案与评分）、`vision_auto_tune_evaluate`（前后对照与回归项）、`vision_auto_tune_preview`（`simulated` 候选 PNG 预览） |
| A/B 盲评与汇总 | `vision_auto_tune_review` 生成随机左右顺序的自包含盲评 HTML 与组织者 reveal；`vision_auto_tune_review_summary` 输出胜率、置信度加权胜率、一致率、Wilson 95 区间 |
| 采帧稳定化 | 板端 UVC 服务增加 `settleMs`（默认 400 ms）与 `medianFrames`（默认 3）：开流/写控件后等待 AE/AWB 收敛并取逐像素中位，消除冷启动首帧偏差与帧间抖动 |
| X5 回灌读回探针实测 | 在 RDK X5 上用现有模板跑通上游 `replay.c` + `verify_replay.py`：7 组 LSC（30,492 系数）与模板逐字节一致、ALSC 曲线 float32 精确匹配 |
| 文档与技能 | 新增技能参考《UVC 自动调参与盲评》；ISPStudio 参考补充上游 X5 调校文件路径与回灌实测；发行清单增加 UVC/自动调参/盲评关键词与示例 |

---

## 3. 系统组成与架构

```
┌──────────────────────────────┐     ┌──────────────────────────────────────┐
│ RDK Studio / 兼容 MCP 宿主     │     │ 其他 MCP 宿主（stdio 连接器）           │
│ 原生 companion（本机回环）       │     │ node mcp/bridge.mjs                  │
└──────────────┬───────────────┘     └──────────────┬───────────────────────┘
               │  MCP HTTP + 认证                     │
               ▼                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ d-obs 视觉服务（vision-workshop，MCP: /api/ops/vision-workshop/mcp）      │
│  59 个服务端工具：实验/知识/点亮/控制/AI 调试/自动调参/盲评/ISP/标定/交付     │
│  实验账本 · 资产哈希 · 恢复围栏 · 质量分析 · 盲评与投票存储                  │
└──────────────┬──────────────────────────────────────────────────────────┘
               │  设备适配器 + 设备 runner（token 鉴权、单任务串行）
               ▼
┌──────────────────────────────┐   SSH 隧道     ┌─────────────────────────────────┐
│ 本机 device runner (54329)    │ ────────────▶ │ RDK X5 板端相机服务               │
│ + HTTP/SDK adapter           │               │ · UVC: /userdata/uvc-workshop/   │
│                              │               │   vision-uvc-camera.py (53280)   │
│                              │               │ · X5 原生: imx415 daemon (53279)  │
└──────────────────────────────┘               │ · ISPStudio / ispcal-lsc 标定引擎  │
                                               └─────────────────────────────────┘
```

| 组件 | 职责 |
| --- | --- |
| 插件清单与技能 | `plugin.json`、`skills/rdk-camera-workshop/SKILL.md` 与参考文档；给出工具路由、门禁与诚实汇报规范 |
| 连接器 `mcp/bridge.mjs` | 6 个连接器侧工具：连接配置自检、插件版本、一键点亮流程、AI 调参前后图、单帧预览、效果库下载 |
| 连接助手 `mcp/setup.mjs` | `configure` / `doctor` 命令行自检与多工位批量核验，统一 JSON 输出与错误码建议 |
| d-obs 视觉服务 | 59 个工具的实现、实验账本、控制面语义归一化、质量统计、自动调参求解器、盲评页与汇总、标定任务与交付 |
| 设备 runner | 固定契约 `rdk.vision-device-runner.v1`：`/capabilities`、`/execute`，Bearer token、单任务、超时与清理 |
| 板端相机服务 | UVC：V4L2 采集、控件读写回读、采帧稳定化；X5 原生：34 个 SDK 模块快照/读回、RAW 回灌、恢复 |

---

## 4. 能力全景

### 4.1 服务端工具域（59 个，v1.3.0 实测 `tools/list`）

| 域 | 数量 | 工具 |
| --- | --- | --- |
| 工作台与连接 | 3 | `vision_workshop_runtime_status`、`vision_workshop_capabilities`、`vision_workshop_execute` |
| 实验与知识 | 5 | `vision_experiment_create/get/list`、`vision_camera_knowledge_search/get` |
| 点亮与采流 | 7 | `vision_camera_probe`、`vision_pipeline_validate`、`vision_camera_bringup`、`vision_camera_capture_frame`、`vision_camera_preview_start/stop/frame` |
| 控制与诊断 | 7 | `vision_camera_controls_get/set`、`vision_camera_capabilities`、`vision_camera_readiness`、`vision_camera_workflow`、`vision_camera_stream_analyze`、`vision_camera_response_analyze` |
| AI 有界调试 | 4 | `vision_ai_debug_start`、`vision_ai_debug_status`、`vision_ai_debug_cancel`、`vision_ai_debug_restore_original` |
| **自动调参与盲评** | 6 | `vision_auto_tune_run/plan/evaluate/preview/review/review_summary` |
| 图像测量 | 2 | `vision_image_evaluate`、`vision_image_compare` |
| 原生 ISP 与 RAW | 9 | `vision_isp_tuning_get/load/export`、`vision_isp_apply`、`vision_isp_restore`、`vision_isp_generate`、`vision_isp_process_raw`、`vision_raw_capture`、`vision_tuning_baseline_import` |
| 离线标定 | 11 | `vision_calibration_engines`、`vision_calibration_asset_import/list`、`vision_calibration_task_create/get/list/run/result`、`vision_calibration_apply_plan`、`vision_calibration_apply`、`vision_calibration_auto` |
| 交付与验收 | 5 | `vision_acceptance_plan_save`、`vision_acceptance_record`、`vision_workshop_delivery`、`vision_delivery_target_select`、`vision_workshop_export` |

连接器侧另有 6 个本地/桥接工具：`vision_connection_status`、`vision_plugin_version`、`vision_camera_bringup_flow`、`vision_ai_debug_preview`、`vision_camera_frame_preview`、`vision_isp_tuning_download`。

### 4.2 能力域说明

| 域 | 能做什么 | 关键约束 |
| --- | --- | --- |
| 连接与诊断 | 连接状态自检与修复提示、能力目录、运行时状态、`doctor` 探活与批量核验 | 连接成功 ≠ 相机已点亮；`hardware: unverified` |
| 点亮与采流 | 探测、管线校验、点亮、预览启停、取帧、抓帧 | 必须真实新帧 + 哈希才报“出图”；无驱动时如实报告缺口 |
| 控制与调参 | 曝光/白平衡/色彩等控制读写；有界 AI 调参 `vision_ai_debug_start`（1–6 轮）；**确定性自动调参**与盲评（1.3.0） | 写前核对可写态与快照；写后独立回读；每轮有上限 |
| 测量与验收 | 前后帧分析、亮度直方图、RGB 分布、白平衡 B/G·R/G 比值、24 色块 ΔE76、验收计划与记录 | 只录入操作者实际提供的观察或测量，不代填分数 |
| RAW 与标定 | RAW 采集（资格门禁）、RAW 回灌、BLC/LSC/CCM/AWB 离线标定任务、应用计划与授权上板 | 输入必须为真实测量资产；缺 SDK 映射返回 `sdk_mapping_required`；UVC 无 Bayer RAW |
| X5 原生调校 | X5 调校文件（`sc132gs_tuning.json`）生成与回灌读回探针（上游工具链，2026-12-24 实测） | 合成 RAW 仅验证功能链；物理标定需实拍 RAW |

---

## 5. 核心工作流

### 5.1 UVC / 图片确定性自动调参（在线）

```
vision_auto_tune_run(experimentId, goal, maxRounds?)
  1. probe 定格真实控制范围与语义；controls_get 取当前值/可写态；采前帧（带哈希）
  2. 目标解析：亮度/对比/gamma/饱和度/锐化/色温/曝光/增益 → 只映射实际存在的控制
  3. 一次 controls_set 写多项（按 step 对齐）→ 独立回读 → 稳定化后复拍 → 评分
  4. 未达保留阈值或有回归：按 1 → 0.5 → 0.25 缩小幅度重试（每轮最多 3 次）
  5. 仍不通过：恢复最优快照并复核；结束返回 rounds、per-round after/restored、stopReason
```

- `stopReason`：`within_target` / `max_rounds_reached` / `rollback_on_regression`；`kept`：`improved` / `original`。
- 默认 `maxRounds=2`（最多 3），保留阈值 `minScoreGain=1.5`。
- 客观评分 0–100：exposure 0.34 / contrast 0.20 / whiteBalance 0.13 / clipping 0.13 / tone 0.13 / detail 0.07；回归项 `highlights`、`shadows`、`exposure`、`white_balance` 任一命中即不保留。
- 目标为“保持原值”也是合法结论：无改善不强行保留候选。

### 5.2 离线：方案、评估、模拟预览

| 工具 | 输入 | 输出 | 注意 |
| --- | --- | --- | --- |
| `vision_auto_tune_plan` | 归档帧、目标 | 目标解析、建议改动、客观评分 | 每项改动标实际控制与理由 |
| `vision_auto_tune_evaluate` | 两张归档帧 | 前后评分、回归项、是否值得保留 | 不要求同源，可复核任意对照 |
| `vision_auto_tune_preview` | 归档帧、候选参数 | `simulated` PNG、模拟统计、预测评分 | 近似模型：亮度/对比/gamma/饱和度/色温/曝光增益/锐化；未建模对焦、降噪、色相旋转 |

### 5.3 A/B 盲评与投票汇总

```
vision_auto_tune_review(beforeFrameId, afterFrameId?)  →  reviewId + 自包含 review.html + 仅组织者可见 reveal
评审本地打开 HTML → 选 A / 几乎一样 / B + 置信度 1–5 → 导出 JSON 票
vision_auto_tune_review_summary(reviewId | reveal+votes)  →  胜率 / 置信度加权 / 高置信票 / 一致率 / Wilson 95
```

- 左右顺序随机，页面不泄露调前/调后；汇总按 reveal 纠正方向。
- 按 `reviewerId` / `voteId` 去重；输出必须带票数、平票数、样本量与区间，不接受“只报胜率”。

### 5.4 有界 AI 看图调优（`vision_ai_debug_*`）

适用于 UVC 通用控制与原生 ISP 数值规则：模型看当前帧与统计 → 提出有界补丁（原生路径每轮 ≤3 个规则叶子）→ 执行器应用 → 独立回读 → 新帧 → 前后对照。轮数用尽、模型判断无改善或回归时恢复原始配置；`restored` 与哈希回读必须闭环。

### 5.5 离线标定与上板（BLC / LSC / CCM / AWB + Gamma / NP / CA 离线计算）

```
vision_calibration_engines → asset_import/list → task_create → task_run → task_result
→ apply_plan（先看 SDK 映射与写出计划）→ 授权后 calibration_apply → 上板后拍新帧核对
```

- 引擎：`numpy`（7 种 operation）、`ispstudio`（BLC/LSC/CCM/AWB/Gamma）、`ispcal-lsc`（ISPStudio 源码引擎，pin `889d1a02`，仅 LSC）。
- 离线计算覆盖 7 项：BLC / LSC / CCM / AWB 已有 SDK `calibrationBindings` 与 `calibration_apply` 分支；**Gamma / NP（噪声模型）/ CA（点阵色差）为 2026-12-24 新增，仅可离线计算（`noise` 用 `operation: "noise"`），没有上板绑定**，`apply-plan.runtimeMapping.reason = offline_compute_only_sdk_apply_not_adapted`，页面以黄色标“可计算、未上板”。
- 一键链 `vision_calibration_auto` 顺序 BLC→LSC→NP→CCM→AWB→Gamma→CA：NP 需显式 `engines.noise` 或 `options.noise`（暗场 + 两档平场），Gamma 需显式 `engines.gamma` 或 `options.gamma`，CA 需 `materials.dotChart`；未给出时步骤不变。
- 结果状态分 `computed`（算法计算）与实机确认；无 `calibrationBindings` / `calibration_apply` 时如实报告“未上板”。
- UVC 相机没有 Bayer RAW，标定引擎对 UVC 不适用（这是相机/接口限制，不是算法缺陷）。
- 接 MIPI 后的实拍 Linear RAW 备料按 [MIPI RAW 采集清单](../plugins/rdk-camera-workshop/skills/rdk-camera-workshop/references/mipi-raw-capture-checklist.md)；外部对照可用 [ISP Lab Web](https://hackathon.d-robotics.cc/isp-lab/)（Arm v3.52 · Linear Bayer，输出 `static_calibrations(Linear ISP).json` + PDF，结果 24 小时会话内可见）。它不做连线/采帧/自动调参/盲评，也不直接产出 X5 tuning JSON；上板仍走 `x5.py` 转换或匹配 SDK 的 `calibration_apply`，且需实拍复验。

### 5.6 X5 调校文件与回灌读回探针（2026-12-24 实测）

- 上游 `workbench/ispcal/x5.py`：SC132GS Linear 1088×1280 BGGR RAW10 → `sc132gs_tuning.json`（更新线性 ABLS 与 33×33 四平面 LSC，保留模板其余策略）。
- 上游 `workbench/tools/x5/replay.c` + `verify_replay.py`：dummy camera + ISP DDR 输入回灌，核对 `hbn_isp_get_lsc_calib_data` 读回；本板编译需 `-I/usr/include`。
- 本板实测（合成均匀 RAW，24 帧）：`replay_rc=0`、7 组 LSC 与模板逐字节一致、`ALSC_3` 线性 10 档曲线 float32 匹配、`y_mean=156.90`、`y_block_cv=0.0856`、清理五项 rc=0。
- 边界：合成 RAW 只证明“模板→回灌→读回”功能链，`frame_binding_proven=false`，不构成物理标定。

### 5.7 交付与验收

`vision_acceptance_plan_save` 保存场景、照明、必验项与阈值；`vision_acceptance_record` 绑定操作者实测与图像/参数哈希；`vision_workshop_delivery` / `vision_workshop_export` 打包 `delivery.json`、调优手册、前后帧、版本证据与恢复记录。

---

## 6. 真机实测与评分（2026-12-22 ~ 12-24）

测试平台：RDK X5（OS 3.5.0，multimedia 3.0.5-dev3.0.4）+ Microdia Integrated_Webcam_HD（USB UVC，0c45:64ab，1280×720@30 MJPG），本机 d-obs 视觉服务 + 隧道 + runner。

| 验证项 | 结果 |
| --- | --- |
| 采帧稳定化 | 连续抓帧亮度标准差 0.03386 → 0.00015；冷启动首帧偏差 0.091 → −0.00047；HIL `--online` 9/9 通过 |
| 在线确定性调参（退化起点） | 三轮全部找到改善并保留：客观增益 +13.2 / +24.8 / +13.7，结束后控件回读回基线 |
| 安全回滚 | 极端起点（brightness −44 / gamma 64）触发 `rollback_on_regression` 安全回滚，不计改善样本 |
| 真人盲评（同一评审，5 票） | 2 平（离线模拟对、正常场景真机对）；3 决定性全选 after（置信 4 / 3 / 5）；3/3 决定性票 Wilson 95 = [0.4385, 1] |
| 上游 X5 回灌探针 | `replay_rc=0`；7 组 LSC（30,492 系数）与模板逐字节一致；ALSC 10 档曲线/interMode/damping float32 匹配；本机离线复核 `frame_hash_checked=true` |
| 标定引擎 | `numpy` / `ispstudio` / `ispcal-lsc` 均 available；本板缺 `calibration_apply` 绑定、无 MIPI 模组 |

**评分口径（自评，非第三方评测）**

| 维度 | 分数 | 依据 |
| --- | --- | --- |
| 整体保守 | **8.3 / 10** | 平台+插件+算法整体，含硬件不可达项 |
| UVC 实际场景 | **8.8 / 10** | 在线自动调参闭环 + 盲评 + 稳定化，有真机证据 |
| ISP 调试 | **9.0 / 10** | 有界 AI 调试、确定性自动调参、回读/恢复/证据闭环完整 |
| 主观观感 | **8.0 / 10** | 5 张真人票（3 张决定性支持 after），单评审小样本 |
| RAW / 标定 | **4.0 / 10** | 算法与引擎可用，但受限于本板无 MIPI 模组、无 Bayer RAW 采集与 `calibration_apply` |

---

## 7. 适用硬件与诚实边界

### 7.1 已验证范围

- **RDK X5 + USB UVC 相机**：当前主力验证路径（点亮/取帧/控件/在线自动调参/盲评/恢复）。
- **RDK X5 原生 IMX415 路径**：代码、34 个 SDK 模块映射、17 个设备操作与构建契约已有；本板 IMX415 模组当前 I²C 无应答（−207），实机未点亮。
- **S100 + USB UVC**：早期流程验证（出图、控参、恢复、导出）。
- **离线标定引擎**：`numpy` / `ispstudio` / `ispcal-lsc` 可计算；真实上板依赖匹配 SDK 的 `calibration_apply` 与私有绑定。

### 7.2 明确的边界

1. **不承诺任意场景调好画质**。确定性调参与评分基于亮度、对比、白平衡、裁切、影调与边缘统计；复杂多光源、构图变化或对焦问题仍需人工判断。
2. **客观评分 ≠ 人工验收**。评分 0–100 是优化目标函数；盲评是辅助；单人/单场景小样本不作普遍结论。
3. **UVC 无 Bayer RAW**。UVC 相机在摄像头内部完成去马赛克与 ISP，BLC/LSC/CCM/AWB 标定与 RAW 回灌不适用于 UVC；需要这些能力必须接入可输出 Bayer RAW 的 MIPI 模组。
4. **参数写入受证据治理**。原生 ISP 写入需要真实快照、`modeReadbackEvidence`、私有字段策略与 `calibrationBindings`；未配置时相应能力只读，这是防误写设计。
5. **不做新 Sensor 驱动自动生成**。新型号接入需要按工作表核对电气/时序/SDK 资料，再经用户授权的开发工具补丁与实机验证。
6. **合成素材只验证功能链**。回灌探针用合成 RAW 通过不构成镜头阴影标定或画质验收；需实拍 RAW 与留出画面验证。
7. **模拟预览不是真机复拍**。回执标 `simulated`，不能代替在线运行。
8. **ISP Lab 是外部参考**。`ISP Lab` 为浏览器会话式 Web 工具，结果仅当前浏览器可见、保留 24 小时且无公开机器对机 API；它只做 Arm 线性静态表，不替代本平台的设备闭环、X5 调校或实拍验收。

---

## 8. 快速开始

### 8.1 Studio 原生（推荐）

1. 在 Studio 插件中心启用 `rdk-camera-workshop`（原生 companion 走本机回环 d-obs，无需手动配置 stdio）。
2. 确认 d-obs 视觉服务与设备 runner 运行、板端相机服务可达（UVC 隧道 / X5 原生通道）。
3. 在对话中说：「先用 UVC 摄像头取一帧并读出可调参数」「把画面调亮一点、确认不过曝，给我前后对照」。

### 8.2 独立连接器（stdio）

```sh
# 配置（配置与凭据放插件外，0600）
node plugins/rdk-camera-workshop/mcp/setup.mjs configure \
  --url <d-obs MCP 地址> --auth sso --credential-file <私有凭据文件>
# 自检
node plugins/rdk-camera-workshop/mcp/setup.mjs doctor
```

`doctor` 返回 `connected` 表示配置与服务契约校验通过，`hardware: unverified` 表示还需真实设备回执；`chains` 列出 8 条工作流的工具齐备度。

### 8.3 典型指令

| 你说 | 系统执行 |
| --- | --- |
| 「列出我能调的参数」 | `vision_camera_probe` / `controls_get` + `vision_camera_capabilities` |
| 「自动调一下，给我评分和盲评页」 | `vision_auto_tune_run` → 必要时 `vision_auto_tune_review` |
| 「只离线分析这两张图」 | `vision_auto_tune_plan` / `evaluate` / `preview`（不访问设备） |
| 「用 AI 看图调优，最多 2 轮，保留原配置」 | `vision_ai_debug_start(maxRounds=2)` → `status` → 必要时恢复 |
| 「做离线标定并把结果安全上板」 | `vision_calibration_*` 全链；缺映射时报告缺口 |
| 「接了 MIPI 模组，要采哪些 RAW」 | 读取《MIPI RAW 采集清单》给出 BLC/NP/LSC/CCM/AWB/CA 采集与命名方案 |
| 「把这次调优交付」 | `vision_workshop_delivery` / `export` |

### 8.4 回执要点（示例）

`vision_auto_tune_run` 回执中值得核对：`hardwareVerification: "verified"`、`kept: "improved" | "original"`、`stopReason`、每轮 `rounds[].attempts[]` 的 `scale`/`evaluation`/`accepted`，以及 `rounds[].restored`（回滚后的帧哈希、`tuningHash`、统计与评分）。回执里只有 `simulated` 的预览与 `frame_binding_proven: false` 的合成回灌不能当作真机画质或物理标定证据。

---

## 9. 质量与测试

| 范围 | 结果 |
| --- | --- |
| 技能参考与工具一致性 | 技能引用的 59 个服务端工具 + 6 个连接器工具已与运行中 `tools/list` 核对 |
| 自动调参服务端测试 | `vision-workshop-auto-tune.test.ts` 等 5 个相关文件 129 项通过（2026-12-22） |
| 连接器与连接助手 | bridge + setup 58 项通过（含路径/权限/超限/重定向等对抗用例） |
| 稳定化与设备 runner | `vision-uvc-camera.test.py` 12 项、`vision-workshop-device-runner.test.mjs` 14 项通过 |
| X5 回灌探针 | 上游 `test_verify_replay` 4/4；板端实测与本机离线复核通过（2026-12-24） |
| 真机端到端 | UVC 在线闭环、盲评、恢复、HIL 9/9 |

> 单测通过不代表新硬件或画质通过；每个结论以对应设备/素材的真实回执为准。

### 9.1 产品化打包与发行

单一真源为 `plugins/rdk-camera-workshop`（相机插件）与 `plugins/rdk-vision-workshop`（180 分钟课程），
由 `tools/package-vision-distribution.mts` 统一构建 Studio 双包并做黑盒自检：

```bash
# 构建 studio.zip + classroom.zip（示例：Studio 扩展版本 1.5.29）
npm run vision:package -- --output output/vision-distribution-1529 \
  --studio-version 1.5.29 --classroom-version 1.5.9-rc.28
# 单独校验已有产物
npm run vision:verify -- --dir output/vision-distribution-1529
```

- **产物**：`studio.zip`（105 个文件、1,887,325 字节、SHA-256 `7caa78da…`）与 `manifest.json`
  （`rdk.vision-plugin-packages.v1`）；同批 `classroom.zip`（105 个文件、1,887,353 字节、
  SHA-256 `513c3e6f…`、`classroom-manifest.json`）。已发布副本在 `plugins/vision-workshop-packages/`。
- **自检内容**：ZIP CRC32 与 `SOURCE-MANIFEST.json` 逐文件字节/SHA-256 核对；manifest 版本/字节/SHA
  校验；真实拉起 `rdk-camera-workshop`（`mcp/bridge.mjs`）核对 `initialize.serverInfo.version`、
  `vision_plugin_version` 与 `plugin.json` 一致；真实拉起 `rdk-vision-workshop`（`mcp/server.mjs`）
  核对 17 个工具权限与 `tools/list` 一致；敏感路径/密钥扫描。
- **版本矩阵**：相机插件源码 `1.3.1`（`cameraSourceVersion`）、课程源码 `0.8.1`
  （`courseSourceVersion`）、Studio 扩展包 `1.5.29`（打包时写入 `plugin.json` / `bridge.mjs` 的发布版本）、
  课堂包 `1.5.9-rc.28`。
- **不含**：私有 SDK、连接配置、凭据、板端驱动；安装不升级 Studio 桌应用，不登记设备或接通云端账号。
- **升级/回滚**：在 Studio 导入含 `plugin.json` 的解压目录（或插件中心安装包）；回滚用上一版
  `studio.zip`（1.5.28 仍可从 Git 历史取回），同时核对 `manifest.json` 的字节与 SHA-256。

---

## 10. 版本记录

| 版本 | 主要变化 |
| --- | --- |
| 1.3.1 / Studio 包 1.5.29 | 重新产品化打包（studio.zip 105 文件，黑盒自检通过）；新增《MIPI RAW 采集清单》；记录 ISP Lab Web（Arm v3.52）外部参考与边界 |
| 1.3.0 | 在线/离线确定性自动调参与盲评；采帧稳定化；X5 回灌探针实测与文档；工具域/参考文档整理 |
| 1.2.0 | 新型号接入方法、下一步原子动作、SDK 帧计数诊断、AI 原生 ISP 字段决策、团队经验 |
| 1.1.x | 平台与 Studio 插件包、离线标定入口、恢复围栏 |
| 1.0.x | 基础点亮、采流、控制、AI 调试、交付验收 |

---

## 11. 路线图

| 方向 | 说明 | 前置条件 |
| --- | --- | --- |
| 物理 RAW 标定闭环 | SC132GS/IMX415 实拍暗场/平场/色卡 → `sc132gs_tuning.json` → 上板回灌读回 → 实拍复验 | MIPI 模组 + 实拍 RAW + 匹配 SDK 绑定 |
| MIPI RAW 采集与外部对照 | 按《MIPI RAW 采集清单》备料，用 ISP Lab / 上游引擎交叉核对静态表，再转 X5 tuning 上板 | MIPI 模组 + 实拍 RAW + 独立照度计 |
| 多评审盲评 | 引入第二评审与多场景票，报告 Wilson 区间与一致率 | 组织与流程 |
| 跨机型通用性 | 第二台不同型号 UVC 回归，验证控制语义归一化 | 第二台相机 |
| 画质目标增强 | 色相、对焦、降噪等维度；场景化调参目标 | 实测数据与模型扩展 |
| 平台化 | 多工位批量自检、结果看板、交付包归档检索 | 平台侧配套 |

---

*文档版本：1.3.1（2026-12-24）。工具与能力以运行中 `vision_workshop_runtime_status` / `vision_workshop_capabilities` 的真实回执为准；本产品文档不替代实机与独立画质验收。*
