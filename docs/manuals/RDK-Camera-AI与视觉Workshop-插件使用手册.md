# RDK Camera AI 与视觉 Pipeline Workshop 插件使用手册

> **适用版本**：`RDK Camera AI 1.5.11`（合包内含 `rdk-camera-workshop` + `rdk-vision-workshop v0.8.1` 双 MCP 服务）及官方 **RDKOS 3.5.0 一键启动包**  
> **适用宿主**：RDK Studio 桌面客户端（或兼容 stdio MCP 的宿主）  
> **更新日期**：2026-12-03

---

## 1. 产品定位与两种核心使用模式

**RDK Camera AI** 插件把「相机点亮 → 连续自然语言 ISP 调参 → 离线标定 → 板端 BPU 检测验收 → 恢复与成果打包」整合进 **RDK Studio** 单一界面中。左侧用自然语言发指令，右侧实时联动嵌入式可视化工作台，每一步均有真实回执、哈希留痕与安全审批边界。

| 使用模式 | 是否需要开发板/相机 | 适用场景 | 核心能力 |
| :--- | :---: | :--- | :--- |
| **模式 A：零硬件离线体验** | 不需要 | 课前预习、纯图像 ISP 调试、离线标定演示、效果演示 | 7 套典型病灶场景 + 任意本地照片多轮有状态连续 ISP 调参、2-Pass 自动诊断、一键撤销、保参高清导出、讲师八项 X5 真机分档对照、BLC/LSC/CCM/AWB 四合一离线标定 |
| **模式 B：真机全链路闭环** | 需要（RDK X5 + IMX415 或 UVC 相机） | 180 分钟视觉 Pipeline Workshop、日常工程点亮与真机调优 | 官方 RDKOS 3.5.0 一键启动包、CSI0/CSI2 自动探测、4K 点亮与三图基线、免外部 Key 两轮实机 Gamma、单项 ISP 实操、**统一预置 X5 INT8 模型控变量 BPU 验收**、恢复期初与个人成果 ZIP 打包 |

---

## 2. 安装、启用与连接自检

### 2.1 在 RDK Studio 中安装与启用插件

1. 打开 **RDK Studio**，点击左侧导航栏 **AI 能力 → 扩展中心**。
2. 点击 **添加 → 从目录导入插件**，选择解压后包含 `plugin.json` 的插件根目录（`rdk-camera-workshop`）。
3. 回到 **已安装** 列表，确认 **RDK Camera AI** 开关处于开启状态。
4. 切换到 **MCP** 页签，确认以下两个核心服务在线且无名称冲突：
   - `rdk-camera-workshop`：日常真机点亮、采流诊断、有界 AI 看图调优、原生 ISP、标定上板与交付打包
   - `rdk-vision-workshop`：180 分钟视觉课堂工作台、免硬件自然语言连续 ISP 实验室、课堂基线/Gamma/检测与离线标定

> **防冲突提示**：`RDK Camera AI` 合包已内置 `rdk-vision-workshop`。如果之前单独安装过独立的 `rdk-vision-workshop` 插件或手动注册过同名 MCP 服务，请仅保留一个启用版本（停用旧版或移除旧手动连接），避免 Studio 报 MCP 连接名称冲突。

### 2.2 权限边界说明（安全设计）

插件严格区分 **只读（`readonly`）** 与 **写操作（`approval`）**：
- **只读工具**（如查询状态、打开工作台、自然语言离线示例图调参、查看回读、查看检测图）自动放行，不会改动硬件状态。
- **写操作工具**（如点亮相机、实机控参、启动 AI 调优、应用 ISP/标定、同步实验记录）受 RDK Studio 审批权限保护，必须经用户确认后执行。

### 2.3 真机私有连接配置与自检（日常真机调试时）

使用 `rdk-camera-workshop` 连接 d-obs 视觉后端服务时，凭据与配置**一律保存在插件目录之外**（POSIX 权限 `0600`），默认路径 `~/.config/rdk-camera-workshop/connection.json`（也可用环境变量 `RDK_CAMERA_WORKSHOP_CONFIG` 指定绝对路径）：

```bash
# 1. 配置私有连接（支持 sso 或 admin 认证）
node mcp/setup.mjs configure \
  --url https://<你的服务地址>/dobs/api/ops/vision-workshop/mcp \
  --auth sso \
  --credential-file /绝对路径/私有会话凭据文件

# 2. 执行连接与工具目录自检（退出码 0 表示配置与服务均正常）
node mcp/setup.mjs doctor
```

> **注意**：`doctor` 返回 `connected` 仅表示服务与工具目录正常（`hardware: "unverified"`），不代表相机已经物理点亮；实际硬件状态须在对话中读取 `vision_workshop_runtime_status` 与 `vision_camera_probe`。如果只是使用 **官方 3.5.0 一键启动包**，启动脚本会自动接管本机轻量相机服务与默认实验绑定，无需手工配置远程凭据。

---

## 3. 免硬件核心体验：在 RDK Studio 内自然语言连续 ISP 调图

打开一个新的干净 Agent 任务，在 RDK Studio 左侧直接发送：

> 打开课堂工作台，一步步带我体验视觉 Workshop

Studio 会调用 `vision_course_view` 并在右侧无缝嵌入本机课堂工作台。进入 **示例图练习 / ISP 图像调试实验室** 后，即可直接用自然语言与右侧工作台实时联动调图（通过 SSE 无闪烁同步滑块、响应曲线与渲染画面）。

### 3.1 内置 7 套典型病灶场景与本地照片支持

| 场景 ID | 场景说明 | 典型调试目标 |
| :--- | :--- | :--- |
| `lowlight` | 暗光机器人工作台 | 提亮暗部机械结构、提升 WDR，同时压制右上角台灯不过曝 |
| `backlight` | 逆光通道机器人 HDR | 压缩高光溢出、拉起逆光主体层次 |
| `warm_wb` | 2800K 暖黄灯光室内桌面 | 精准纠偏色温（冷暖偏移）、还原白纸与瓷杯中性白 |
| `hazy` | 起雾泛白智慧仓库 | 去灰加对比、恢复暗角与货架边缘清晰度 |
| `macro_detail` | 多色精密零件与刻度尺 | 校验锐度边界，观察过锐白边光晕与噪点放大副作用 |
| `colorchecker` | 24 色卡 + 21 阶灰阶 + 西门子星 | 综合核查灰阶线性、白平衡与色彩饱和度 |
| `chart` | 经典合成测试卡（默认） | 教学讲解 Gamma 与曲线变化原理 |
| **本地图片** | 传入任意本机照片路径 `imagePath` | 配合自动诊断对真实拍摄照片做物理像素分析与多轮连续调优 |

### 3.2 多轮有状态连续调参机制

在同一个 RDK Studio 对话中对同一张图连续下达指令时，插件会自动维护当前调参状态与历史栈：

1. **首轮 2-Pass 自动诊断**：模型先分析图像亮度分位、暗部占比（`<16`）、高光裁切（`>248`）、饱和度、边缘锐度与灰平衡，再自动给出推荐的 10 参数线性域（合包 1.5.11）/ 7 参数基础值（曝光 EV、暗部 WDR、高光保护、Gamma、亮度、对比度、饱和度、白平衡冷暖、2DNR 降噪、锐度 USM）。
2. **增量微调不丢前序参数**：后续轮次自动继承上一轮全部参数（`inheritCurrent: true` / 相对增量 `delta`），只修改你提到的一项或几项，绝不会把前面辛辛苦苦调好的白平衡或曝光重置回默认值。
3. **副作用告警与一键秒级撤销**：当某项参数被拉过头（例如把锐度推到 `1.95` 产生明显白边光晕）时，助手会结合像素统计给出退化告警；直接说「撤销上一步」（`action: "undo"` / `undo: true`），右侧滑块与预览画面一秒弹回上一版干净参数。
4. **保参高清导出与可视化核验**：在右侧工作台可自由拖动**卷帘对照**、开启 **2.5× 同步放大镜**、查看**实时响应曲线**与**双层 RGB/亮度直方图**；满意后可直接点「下载调优图」或在对话中指定 `outputPath` 保留当前全部参数导出高清成图（附 SHA-256）。

### 3.3 可直接复制的 RDK Studio 对话提示词

| 目标 | 推荐自然语言提示词 |
| :--- | :--- |
| 启动工作台 | `打开视觉 Workshop 课堂工作台，查看当前工位状态` |
| 首轮暗光自动诊断 | `帮我把暗光机器人工作台（lowlight）做自动诊断调优，把暗部机械结构救亮，但不要让右上角台灯过曝` |
| 切换暖黄桌面去黄 | `切换到暖黄灯光桌面场景（warm_wb），自动去黄还原白纸和瓷杯的中性白` |
| 保持前序参数单参微调 | `保持前面调好的白平衡和曝光不要重置，把锐度调高到 1.95 看看极限过锐副作用` |
| 一键撤销 | `锐度太高出现白边了，撤销上一步，恢复上一版干净参数` |
| 调试本地照片并导出 | `帮我自动诊断并调优这张照片 /Users/你的路径/test.jpg，满意后导出到 /Users/你的路径/out.jpg` |

---

## 4. 进阶模块：讲师八项实拍对照与四合一离线标定

在右侧嵌入式工作台内无需切换应用，即可直接体验两大工程级进阶模块：

1. **讲师八项 X5 真机分档实拍对照**
   - 涵盖**曝光、增益、对比度、锐度、白平衡、亮度、饱和度、色调**共 8 组带真实回读哈希的 RDK X5 分档实拍样张，可拖动卷帘直观对比高/低分档的真实成像差异。
2. **四合一离线标定工坊（演示 + 本组真实标定）**
   - **LSC（镜头阴影校正）**：对比 D65 平场校正前后边角亮度衰减（例如 `62.5% → 99.4%`），实时拖动平场强度滑块与采样区可视化。
   - **BLC（黑电平校正）**：展示 Bayer `R / Gr / Gb / B` 四通道 8×8 黑电平计算方法（例如 `80 / 90 / 100 / 110 DN`）；真实本组 BLC 任务必须先由操作员物理遮黑镜头并明确确认 `darkConfirmed: true`。
   - **CCM（色彩校正矩阵）**：基于 24 色卡实时拖动矩阵强度（`0% ↔ 100%`），观察色差 `ΔE00` 变化。
   - **AWB（多光源白平衡曲线）**：在钨丝灯 A（`2849K`）、荧光灯、日光（`5000K` / `6494K`）间切换，观察 `R/G/B` 通道增益随色温的实时变化。
   - **安全上板门禁**：课堂标定工具 `vision_course_calibration` 永不直接写硬件；需要上板时，先查 `apply_plan` 核对 SDK 映射前提，经用户二次确认后由相机插件 `vision_calibration_apply` 执行上板与独立回读。

---

## 5. 180 分钟视觉 Pipeline Workshop 真机主线（官方 RDKOS 3.5.0）

适用于烧录了**官方 RDKOS 3.5.0 镜像**的 **RDK X5 + IMX415** 开发板：无需定制母盘、无需板卡联网、无需分发外部模型 API Key。

### 5.1 课程主线策略（统一预置模型优先 + 数据集重训进阶选做）

- **课堂主线（必做，控制变量验收 ISP 收益）**：一键启动包内置经过校验的 **12 MB 统一预置 X5 INT8 检测模型**（`park / qrcode / obstacle` 三类 + `preset-model.bin` + SHA-256 清单 + 官方 `ultralytics_yolo_det.py` 含零 `scipy` 纯 NumPy fallback）。学员先完成 ISP 调优，再用**同一个锁死权重的预置模型**分别跑「原始 ISP vs 调优后 ISP」的 BPU 实时检测，零重训即可用检测框与置信度直观验收 ISP 收益。
- **进阶 / 异步选做（A 路径：RoboGO 重训）**：若需新增自定义目标类别或体验完整训练量化流程，可在主线完成后通过 RoboGO 发起异步训练（如 YOLOv8s 640×640）并经 PTQ 量化生成 X5 INT8 `.bin` 上板对比，不阻塞课堂节奏。

### 5.2 学员 3 步快速启动

1. **硬件连接**：开发板断电状态下接好 IMX415（支持 **CSI0 2-lane** 与 **CSI2 4-lane** 自动探测），上电并用可传数据的 Type-C 线（默认 `192.168.128.10`）或网线连上电脑。
2. **运行一键启动包**（约 10 秒完成板端同步并自动转入后台，首次会提示输入板卡密码，官方镜像通常为 `sunrise`）：
   - **macOS / Linux**：
     ```bash
     ./start-workshop.sh            # 默认 Type-C 192.168.128.10；局域网加 --host <板卡IP>
     ./status-workshop.sh           # 查看后台相机服务与端口状态
     ./stop-workshop.sh             # 课后停止服务
     ```
   - **Windows**：双击 `start-workshop.bat`（查状态 `status-workshop.bat`，停止 `stop-workshop.bat`）。
3. **打开 RDK Studio 开始实操**：工作台将自动绑定默认实验并自动发现板端预置 BPU 启动配置（`board-launcher.json`），直接输入：
   > 开始 180 分钟视觉 Workshop，打开课堂工作台，一步步带我完成

### 5.3 真机主线标准步骤

1. **工位连接预检**：核对相机服务、X5 板端连接与首帧出图。
2. **4K 点亮与三图基线**：采得清晰 4K 首帧，保存期初原始 ISP 快照（所有写入前的必做保护）。
3. **两轮免 Key Gamma 调优 + 单项 ISP 实操**：
   - 未配外部模型 Key 时，本地亮度分位分析器自动生成有界 Gamma 曲线；
   - 第 1 轮先按示范目标完成盲选、写理由并揭晓参数，保留后先 `revert` 回期初再开始第 2 轮；
   - 单项 ISP 仅调整当前设备回读可写的字段，一次改一个值并核对独立回读。
4. **预置 X5 INT8 模型 BPU 实时检测对照**：先用课程静态样张核对模型加载与 SHA-256（验证 `obstacle` 等检测输出），再在调前与调后 ISP 画面下运行实时相机 BPU 检测并留存带框帧与回执。
5. **恢复期初与个人成果打包**：恢复原始 ISP 快照并采终态新帧确认恢复生效，最后导出个人成果 ZIP（含个人操作手册、参数清单、实拍对照图、模型来源与 SHA-256 证据）。

---

## 6. 日常真机相机调试与新 Sensor 适配（`rdk-camera-workshop`）

除 180 分钟课堂外，`rdk-camera-workshop` 还提供完整的日常工程调试原子工具链：

| 高频任务 | 推荐工具调用顺序 | 关键验收门禁 |
| :--- | :--- | :--- |
| **一键点亮建基线** | `vision_camera_bringup_flow(experimentId)`（内部串联 `probe` 恢复围栏检查 → `bringup` → `pipeline_validate` → `capture_frame` → `controls_get`） | 核对首帧哈希、可写参数清单；若遇恢复围栏立即先恢复再继续 |
| **实机有界 AI 看图调优** | `vision_camera_readiness` → `vision_camera_controls_get` → `vision_ai_debug_start(goal, maxRounds)` → 轮询 `vision_ai_debug_status` → `vision_ai_debug_preview` | 核对实写轮数 `adjustmentCount`（1–6 轮）、原尺寸锐度/噪点遥测与独立回读；退化时执行 `vision_ai_debug_restore_original` |
| **原生 ISP 导出与按 ID 复载** | `vision_isp_tuning_get` → `vision_isp_tuning_export` → `vision_isp_tuning_load(artifactId)` | 按归档 ID 校验哈希复载，不依赖口头转述；写后必做独立回读 |
| **新 Sensor 适配缺口评估** | `vision_camera_knowledge_search/get` → `vision_workshop_runtime_status` → `vision_experiment_create`（省略 `targetId`）→ `vision_camera_workflow` | 输出真实 `missingAdaptation` 工程清单，不借用其他 Sensor 适配器 |
| **异常恢复与交付验收** | `vision_isp_restore(baselineId)` / `vision_ai_debug_restore_original` → `vision_camera_capture_frame` → `vision_workshop_delivery` | 确认参数恢复哈希与终态新帧双闭环，导出交付 ZIP |

---

## 7. 常见报错自愈与排障速查

| 错误码 / 现象 | 常见原因 | 推荐处理方式 |
| :--- | :--- | :--- |
| Studio 提示 `MCP 连接名称冲突` | 同时启用了合包与旧版独立 `rdk-vision-workshop` | 扩展中心停用重复版本，并在 MCP 设置中移除旧手动连接 |
| `open_workbench_first` | 课堂本机工作台尚未启动 | 先在对话中让助手调用 `vision_course_view` 打开工作台再重试 |
| `camera_isp_snapshot_missing` | 修改实机 ISP 前未保存期初快照 | 先执行 `vision_course_isp({ action: "save" })` 并确认快照就绪 |
| `camera_recovery_required` / `camera_gamma_round_locked` | 上一轮调优尚未结案或待恢复 | 查 `vision_course_isp_status`，完成 `decision` / `revert` / `restore` 后再继续 |
| `camera_capture_busy` | 已有预检、拍照或 ISP 任务执行中 | 轮询状态等待当前任务结束，勿重复并发触发 |
| `vision_calibration_blocked_light_dark_capture_required` | 暗场 BLC 采集缺少遮黑确认 | 物理遮黑镜头后明确告知助手再传 `darkConfirmed: true` |
| Type-C 连不上 `192.168.128.10` | 数据线仅支持充电，或板卡未完成启动 | 换支持数据传输的 Type-C 线、等上电约 30 秒，或改插网线加 `--host <IP>` |
| 写入超时或中途断连 | 写入可能已在板端生效但回执丢失 | **禁止盲目重试写入**，先查 `deviceRuns` 与 `controls_get` 核对真实状态 |

---

## 8. 诚实的能力边界

1. **模拟不等于真机**：免硬件 `vision_course_isp_example` 用于学习 ISP 原理与离线修图，不连接硬件，也不可冒充真机 ISP 回读。
2. **点亮仅限已适配驱动**：插件不会仅凭硬件 Datasheet 自动生成、编译并部署新 Sensor 驱动或设备树；未适配型号需按 `missingAdaptation` 清单完成工程适配后再实机点亮。
3. **写操作受证据与审批治理**：未满足读回证据或未通过审批时控制面保持只读；「无改善并恢复原值」是有效且安全的实验结论，而非故障。
4. **模型判断不替代工程验收**：AI 判断 `improved/done`、客观亮度统计变化或标定算法运行完成，均不自动等同于最终实机画质认证，终态以真实新帧、独立回读与人工验收为准。
