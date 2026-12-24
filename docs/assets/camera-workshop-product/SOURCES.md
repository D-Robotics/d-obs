# 产品图文版素材来源

本目录素材全部来自 2026-12-22 ~ 12-24 的 RDK X5 + USB UVC 真机记录，未使用生成式图片。

| 文件 | 来源 | 说明 |
| --- | --- | --- |
| `after-desk.png` | `.workbuddy/reports/vision-hil-20261222/degraded-online4/review.html`（reveal A=after / B=before，取 A）| 第 4 轮自动调参保留后的复拍帧 | 281,701 B · SHA-256 `fd51884e0c159d48…` |
| `after-workstation.png` | `.workbuddy/reports/vision-hil-20261222/degraded-online/review.html`（reveal A=after / B=before，取 A）| 第 1 轮自动调参保留后的复拍帧，还原为“调后” | 262,622 B · SHA-256 `366a42adff22a368…` |
| `before-after-desk.gif` | 由上述两帧用 PIL 合成 | 972×546，2 帧循环，字幕“显示屏与绿植场景” | 365,277 B · SHA-256 `122750a5db4e61b6…` |
| `before-after-workstation.gif` | 由上述两帧用 PIL 合成 | 972×546，2 帧循环，字幕“工位水杯与显示器场景” | 458,569 B · SHA-256 `1f16ea7279c3a23a…` |
| `before-desk.png` | `.workbuddy/reports/vision-hil-20261222/degraded-online4/review.html`（reveal A=after / B=before，取 B）| 第 4 轮退化起点真实帧 | 276,589 B · SHA-256 `f8fcca58ac9d3623…` |
| `before-workstation.png` | `.workbuddy/reports/vision-hil-20261222/degraded-online/review.html`（reveal A=after / B=before，取 B）| 第 1 轮退化起点真实帧，按 reveal 还原为“调前” | 259,499 B · SHA-256 `8fb9c8cc02a776c0…` |
| `compare.png` | `.workbuddy/reports/uvc-auto-tune-20261222/compare.png` | 原始归档对比图：基线 81.62 / 第 1 轮 89.38 / 第 2 轮拒绝并回滚 88.58 | 1,175,128 B · SHA-256 `5501363fb881ce9e…` |
| `lsc-heatmap.png` | `.workbuddy/reports/ispcal-replay-20261224/out/lsc_00.u16` | 33×33×4 平面 uint16 系数热力图（固定色标 1024–3602） | 43,488 B · SHA-256 `4a1ac95e695fdd74…` |
| `lsc-profiles.gif` | `lsc_00..06.u16` 共 7 组 | 940×1010，7 帧循环，逐组展示 4 平面 | 589,658 B · SHA-256 `78c1be358053c545…` |
