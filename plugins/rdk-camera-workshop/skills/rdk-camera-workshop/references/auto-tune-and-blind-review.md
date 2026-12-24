# UVC / 图片确定性自动调参与盲评（1.3.0）

本文覆盖 `vision_auto_tune_*` 六个工具：在线确定性多参数调参、离线方案/评估/模拟预览、A/B 盲评页与投票汇总。
适用于 USB UVC / 普通 V4L2 相机（有真实 `controls_get`/`controls_set`/`capture_frame`）与已归档 PNG 帧。
MIPI/原生 ISP 仍走 `vision_ai_debug_*` 与 `vision_isp_*`；没有 Bayer RAW 的 UVC 相机不做 BLC/LSC/CCM/AWB 标定。

## 1. 工具与边界

| 工具 | 是否访问设备 | 用途 |
| --- | --- | --- |
| `vision_auto_tune_run` | 是（写控制并回读） | 确定性求解 → 一次写入多项控制 → 复拍评分 → 不达标即回滚/重试 |
| `vision_auto_tune_plan` | 否 | 读归档帧统计与记录的控制范围，给出目标解析、建议改动与客观评分 |
| `vision_auto_tune_evaluate` | 否 | 比较两张归档帧的客观评分、回归项与“是否值得保留” |
| `vision_auto_tune_preview` | 否 | 在归档帧上按近似模型渲染候选 PNG（`simulated`），返回预测评分；不代表真机复拍 |
| `vision_auto_tune_review` | 否 | 生成自包含 A/B 盲评 HTML（随机左右顺序、隐藏调前/调后）与仅组织者可见的 `reveal` |
| `vision_auto_tune_review_summary` | 否 | 汇总本地导出投票（或按 `reviewId` 使用服务端已保存的 reveal 与持久化投票），输出胜率、置信度加权胜率、一致率与 Wilson 95 区间 |

共同门禁：

- 在线运行要求实验已绑定真实适配器，`probe`、`controls_get`、`controls_set`、`capture_frame` 齐备且原始快照可恢复；缺项返回 `vision_auto_tune_atomic_unavailable`，快照缺失返回 `vision_auto_tune_snapshot_required`。
- 采帧必须是带哈希的真实 PNG（`vision_auto_tune_frame_invalid` 表示不是真实相机像素）；写入后独立回读不一致返回 `vision_device_readback_mismatch`。
- 在线写入后的目标状态必须能按 `tuningHash` 恢复并复核；回滚失败不掩盖，保留错误回执。
- 所有工具都不构成人工画质验收：客观评分与盲评是决策辅助，不是验收证书。

## 2. 在线调参闭环（`vision_auto_tune_run`）

一次运行（`maxRounds` 默认 2、最多 3）：

1. `probe` 定格实际控制范围与语义；`controls_get` 取当前值与可写态；`capture_frame` 取前帧并记录完整配置哈希。
2. 按目标文本解析目标（如“提亮/压暗”“偏暖/偏冷”“增强对比”“提升饱和度”“锐化/柔化”“改善暗部细节”），映射到**实际存在且可写**的语义控制：brightness / contrast / gamma / saturation / sharpness / exposureUs / gain / temperature / redGain / blueGain。缺少 brightness 时用 exposureUs（先关 autoExposure）与 gain 兜底；缺少白平衡温度时用 redGain/blueGain（先关 autoWhiteBalance）；不会写不存在的键。
3. 一次 `controls_set` 写入本轮全部候选值（按每项实际 step 对齐），立即独立回读确认，再复拍、评分。
4. 若评分未达保留阈值或触发回归，按 `1 → 0.5 → 0.25` 逐步缩小改动幅度重试（每轮最多 3 次尝试）；仍不通过则恢复本轮之前的最优快照并复拍复核，写入被拒候选的 `after` 与 `restored` 证据。
5. 循环直到 `stopReason` 为 `within_target`、`max_rounds_reached` 或 `rollback_on_regression`；成功时 `kept` 为 `improved` 或 `original`。

**采帧稳定化**（板端 `vision-uvc-camera.py`，默认 `settleMs=400`、`medianFrames=3`，各自可配 0–2000 ms / 1–7 帧）：

- 开流与每次写控件后启动稳定窗口，窗口内不发布帧，避免 AE/AWB 过渡帧被采到；
- 等待连续帧均值差 ≤ 0.004 判定收敛，再取逐像素中位合成返回，降低 USB 帧抖动与冷启动首帧偏差。
- 脚本单测与板端部署状态见 `tools/vision-uvc-camera.test.py`；稳定化前后的真机复测数据见第 5 节。

## 3. 客观评分口径（0–100）

各分量归一到 0–1 后按权重加权，乘 100 得总分：

| 分量 | 权重 | 关注点 |
| --- | --- | --- |
| exposure | 0.34 | 平均亮度相对目标（默认 0.47；压暗目标 0.40、提亮目标 0.53，锁亮度时取源帧均值）的偏差 |
| contrast | 0.20 | 亮度标准差相对目标（默认 0.23） |
| whiteBalance | 0.13 | 优先低饱和中性像素的 R/G、B/G 偏离；无中性像素时回退通道均值 |
| clipping | 0.13 | 近白/近黑裁切占比惩罚（高光、暗部） |
| tone | 0.13 | p05/p50/p95 分位影调形状 |
| detail | 0.07 | 边缘梯度代理，平坦区噪声代理高于 0.008 时扣分；提高锐度前会拒绝高噪声画面 |

回归项（任一命中即判不通过，即使总分略升）：`highlights`、`shadows`、`exposure`（锁亮度或亮度暴露评分明显下降）、`white_balance`。
保留阈值：`minScoreGain` 默认 1.5 分；未达阈值不算改善，“保持原值”是合法结论。

## 4. 离线三件套与盲评流程

**离线**：`vision_auto_tune_plan` 只读归档帧给出方案与评分 → 可选 `vision_auto_tune_preview` 渲染 `simulated` PNG 看方向（模型覆盖亮度/对比/gamma/饱和度/色温/曝光增益/锐化反锐化掩模；未建模对焦、降噪、色相旋转）→ 用户确认后如需真机效果，必须另走在线 `vision_auto_tune_run` 复拍。
`vision_auto_tune_evaluate` 可对任何两张归档帧做同口径对比（不要求由本工具产生）。

**盲评**：

1. `vision_auto_tune_review` 传 `beforeFrameId`（必填）/ `afterFrameId`（默认取调后帧），返回 `reviewId`、`page`（自包含 HTML）、`images` 与 `reveal`，并把 reveal 与图像哈希保存到服务端；左右顺序随机，页面不泄露标签。
2. 评审在本地浏览器打开 HTML，选择 A / 更好 / 几乎一样 / B 并给 1–5 置信度，导出 JSON 票（`preference`、`confidence`、`notes`、`reviewerId`、`voteId` 等）。
3. `vision_auto_tune_review_summary` 传 `reviewId` + 导出票（或 `reveal` + `votes` 离线汇总）。按 `reveal` 把 A/B 纠正为 after/before，按 `reviewerId`/`voteId` 去重，输出：`totalVotes`、`afterWins`、`beforeWins`、`ties`、`decisiveWinRate`、`confidenceWeightedWinRate`、`meanConfidence`、`highConfidence`（置信 ≥4）、一致率、`majority`（`after`/`before`/`tie`/`no_decisive_votes`）与 `wilson95DecisiveWinRate`。
4. 解读规则：单票、平票、单人多次、窄场景都不构成普遍结论；Wilson 区间仅作样本量参考。总结里必须给原始票数与区间，不能只报“胜率 100%”。

## 5. 真机验证记录（2026-12-22 ~ 12-24，RDK X5 + Microdia Integrated_Webcam_HD，USB UVC 1280×720@30 MJPG）

- **采帧稳定化**：连续抓帧亮度标准差 0.03386 → 0.00015；冷启动首帧偏差 0.091 → −0.00047；HIL `--online` 9/9 通过。
- **在线闭环**：三轮退化起点真机运行均自动找到改善并保留（客观增益 +13.2、+24.8、+13.7），结束后控件回读回到基线；一次极端起点（brightness −44 / gamma 64）触发 `rollback_on_regression` 安全回滚，未计为改善样本。
- **真人盲评（同一评审，5 票）**：2 票平局（离线模拟对、正常场景真机前后对）；3 票决定性全部选 after，置信 4 / 3 / 5，对应三个不同退化起点；3/3 决定性票 Wilson 95 = [0.4385, 1]，为小样本。
- **评分口径**：主观观感 6.5 → 8.0（依据上述 3 张决定性票）；整体保守 8.3；UVC 场景 8.8；ISP 调试 9.0；RAW 标定 4.0（受限于本板/本镜头无 Bayer RAW 与 `calibration_apply`）。
- 归档：`.workbuddy/reports/vision-hil-20261222/{offline,stabilized-online,degraded-online,degraded-online2,degraded-online4}/`，各含 `review.html`、`meta.json`、`vote-*.json`、`vote-summary.json`。

## 6. 常见误用

- 把客观评分提升或盲评单票当作画质验收、标定通过或恢复成功。
- 在 UVC 上跑 `vision_calibration_*` 期待 BLC/LSC/CCM/AWB：本链路没有 Bayer RAW，标定引擎对 UVC 不适用。
- 把 `vision_auto_tune_preview` 的 PNG 当作真机复拍结果（回执带 `simulated`）。
- 忽略 `stopReason=rollback_on_regression` 后继续用同一退化起点重复采集投票。
- 汇总时用手工“偏好比例”代替指标输出，或隐去 Wilson 下限、样本量与票源（单人/多人）。
