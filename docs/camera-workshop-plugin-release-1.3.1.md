# RDK Camera AI 1.3.1 / Studio 扩展 1.5.29 发布记录

日期：2026-12-24　仓库：`d-obs`（本地 `main`）

## 1. 发布结论

已从仓库单一真源重新构建并黑盒自检通过，可交付物为 `studio.zip`（Studio 扩展包，含相机插件 1.3.1 与 180 分钟课程 0.8.1）。

| 项 | 值 |
| --- | --- |
| 相机插件源码版本 | `1.3.1` |
| 课程插件源码版本 | `0.8.1` |
| Studio 扩展包版本 | `1.5.29`（上一版 1.5.28） |
| 课堂包版本 | `1.5.9-rc.28` |
| `studio.zip` 文件数 | 105 |
| `studio.zip` 字节数 | 1,887,325 |
| `studio.zip` SHA-256 | `7caa78dae21dc4943a079f790e00300dd461218e4a52994a928d4d3313aa33ef` |
| `classroom.zip` 字节数 / SHA-256 | 1,887,353 / `513c3e6f4d16a01f3491bfdc6b01a5c6700a9136b8157acf50e9f315d21b2877` |
| 发布目录 | `plugins/vision-workshop-packages/`（`studio.zip`、`classroom.zip`、`manifest.json`、`PRODUCT-GUIDE.md`） |

## 2. 构建与自检

```bash
npm run vision:package -- --output output/vision-distribution-1529 \
  --studio-version 1.5.29 --classroom-version 1.5.9-rc.28
npm run vision:verify -- --dir output/vision-distribution-1529
```

构建脚本 `tools/package-vision-distribution.mts` 已自动完成并通过：

1. ZIP CRC32 与 `SOURCE-MANIFEST.json` 逐文件字节/SHA-256 核对（105 文件，含 `plugin.json`、`.mcp.json`、技能与参考、课程资源、板端脚本）。
2. `manifest.json` 的版本、字节数、SHA-256 复核。
3. 解包后真实拉起 `rdk-camera-workshop`（`mcp/bridge.mjs`）：`initialize.serverInfo.version`、`vision_plugin_version` 与 `plugin.json` 均为 `1.5.29`。
4. 解包后真实拉起 `rdk-vision-workshop`（`mcp/server.mjs`）：版本一致，17 个课程工具与 `.mcp.json` 权限一致。
5. 敏感路径/密钥扫描与包内链接完整性检查。

## 3. 相对 1.5.28 包的内容变化

- `SKILL.md` 由 1.2.0 更新到 1.3.1：新增在线/离线确定性自动调参、盲评、采帧稳定化、MIPI RAW 采集清单、ISP Lab 外部参考；触发词补充自动调参/盲评/RAW 采集/标定。
- 新增 `skills/rdk-camera-workshop/references/auto-tune-and-blind-review.md`、`mipi-raw-capture-checklist.md`。
- `ispstudio-calibration.md` 增上游 X5 回灌读回探针实测（2026-12-24）与 ISP Lab Web 外部参考。
- 打包后 `plugin.json` / `bridge.mjs` 的发布版本为 1.5.29；`SOURCE-MANIFEST.json` 记录 `cameraSourceVersion=1.3.1`、`courseSourceVersion=0.8.1`。

## 4. 产品文档

- 主文档：`docs/camera-workshop-plugin-product-guide.md`（27 KB，11 章 + 9.1 产品化打包与发行）。
- 随包副本：`plugins/vision-workshop-packages/PRODUCT-GUIDE.md`（与主文档同内容）。
- 关键参考：`plugins/rdk-camera-workshop/skills/rdk-camera-workshop/references/auto-tune-and-blind-review.md`、`mipi-raw-capture-checklist.md`、`ispstudio-calibration.md`。

## 5. 安装、升级与回滚

- 安装/升级：RDK Studio 插件中心导入 `studio.zip`，或解压后导入包含 `plugin.json` 的 `rdk-camera-workshop/` 目录并启用。
- 不含私有 SDK、连接配置、凭据、板端驱动；不升级 Studio 桌应用、不登记设备、不接通云端账号。
- 回滚：取上一版 `studio.zip`（1.5.28，Git 历史可恢复）并同步 `manifest.json`，核对字节数与 SHA-256 后重新导入。
- 发布前核验：`npm run vision:verify -- --dir plugins/vision-workshop-packages`。

## 6. 未完成与边界

- 未推送到 `origin/main`；本记录对应本地提交。
- 母版层物理标定仍未完成：无 MIPI 模组与实拍 Linear RAW；清单已就绪，ISP Lab/上游 X5 路径均为待硬件条件。
- 多评审盲评、第二台不同型号 UVC 交叉验证未做。
