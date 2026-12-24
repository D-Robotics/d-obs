# MIPI 模组 Linear RAW 采集清单（对接 ISP Lab / 上游 x5.py）

适用时机：板卡已接入可输出 Bayer RAW 的 MIPI 模组，准备做物理标定（BLC / NP / LSC / CCM / AWB / CA）
或准备交给上游 `isp-calibration-tool` 的 `workbench/ispcal/x5.py` 生成 `sc132gs_tuning.json`。
当前仅 USB UVC 摄像头时**不要**套用本清单，也不要用合成 RAW 代替实拍。

## 0. 采集前固定项

- 同一模组、同一镜头、同一分辨率与同一采集模式；整批素材中途不改镜头、焦距、光源位置。
- 保存**扣黑前**的 Linear Bayer 数据（不要用 ISP 出图的 NV12/YUYV/JPEG 冒充 RAW）。
- 记录每帧的：Sensor 型号、分辨率、Bayer 排列、有效位深、封装/字节序/对齐、增益档位、曝光时间、
  灯型（或色温）、照度计读数（LSC 必填）、黑电平、采集时间、板端与 SDK 版本、原始文件 SHA-256。
- 通过平台原子接口采集（适配器声明支持时用 `vision_raw_capture`），不要板端 shell 拼路径，
  不把第三方工具目录、命令或固件 JSON 当作采集参数。

## 1. 命名规则（与 ISP Lab、上游 x5 约定兼容）

建议格式：

```
<width>x<height>_<BAYER>_RAW<bits>_<container>_<endian>_<alignment>_<用途>[_<灯型>][_<倍率>].raw
```

示例：

- `1088x1280_BGGR_RAW10_uint16_LE_LSB_BLC_1x.raw`
- `1088x1280_BGGR_RAW10_uint16_LE_LSB_LSC_A.raw`
- `1088x1280_BGGR_RAW10_uint16_LE_LSB_CCM_D65.raw`
- `1920x1080_RGGB_RAW12_uint16_LE_LSB_AWB_H.raw`

说明：

- 文件名里的格式、用途、灯型、倍率只是**提示**；真实解析结果以工具预检（preflight）和采集记录为准，
  分辨率、Bayer、位深、封装、字节序、对齐方式都要和采集记录一致。
- 灯型可用 `A`、`H`、`TL84`、`D50`、`D65`、`D75`、`CWF`。
- ISP Lab 一批上限：≤64 帧、合计 ≤768 MiB、单帧 ≤256 MiB，文件名 ≤220 字节且不含路径字符。
- 不要靠文件名/帧号推断增益；倍率必须来自实际采集记录。

## 2. 要采哪些帧

| 用途 | 命名示例 | 采集条件 | 最低量 |
| --- | --- | --- | --- |
| 黑电平 BLC | `BLC_1x`、`BLC_2x`、`BLC_4x` | 完全遮光，逐档调增益，记录对应增益与曝光 | 至少 3 档（含 1×）；上游 `x5.py` 建议 1/2/4/8/16× |
| 噪声 NP | `NP_BRIGHT1`、`NP_BRIGHT2`、`NP_DARK` | 同一曝光与增益下采两亮一暗 | 一组 3 帧 |
| 镜头阴影 LSC | `LSC_A`、`LSC_TL84`、`LSC_D65` | 均匀照亮全画面，每灯型独立；记录独立照度计读数与四通道黑电平 | 每灯型至少 3 帧；网格 ≥6×6 |
| 颜色 CCM | `CCM_A`、`CCM_TL84`、`CCM_D65` | 正对完整 24 色卡，避免反光与过曝；固定 WB/曝光并记录 | 每灯型至少 1 张；留出块与训练块分开 |
| 白平衡 AWB | `AWB_A`、`AWB_TL84`、`AWB_D65`，补 `AWB_D75`、`AWB_D50`、`AWB_H`、`AWB_CWF` | 灰卡/白卡 ROI 明确，记录 CCT 与实际光源 | 至少 2 个光源，每组至少 3 帧 |
| 色差 CA | `CA` | 黑色圆点阵列覆盖画面中心与四角 | 至少 1 张 |

上游 `x5.py` 的最小集（SC132GS Linear 1088×1280 BGGR RAW10）：1/2/4/8/16 倍黑场 +
A/TL84/D65 平场；其余模块（NP/CCM/AWB/CA）只为 ISP Lab 的完整 `static_calibrations` 报告准备。

## 3. 标定路径选择

1. **在线 ISP Lab**：`https://hackathon.d-robotics.cc/isp-lab/`（Arm v3.52 · Linear Bayer）
   - 浏览器上传 Linear RAW → 核对 preflight 推断的格式/用途/灯型/增益 → 计算 → 参数预览与修改表 →
     交付 `static_calibrations(Linear ISP).json` + `report.pdf`。
   - 支持额外传参考工程（`.mat` / `.txt` / `static_calibrations*.json`，≤8 个、合计 ≤16 MiB），
     也支持对话询问或生成采集清单 PDF。
   - 结果只当前浏览器可见、保留 24 小时；没有公开机器对机 API，适合人工核对或对照。
   - 覆盖 BLC / NP / Gamma / CA / LSC / CCM / AWB，并与 Arm 原函数同参逐码核验；缺失模块标
     `missing` / `partial`，不能当完整标定。
2. **上游 X5 路径**：`workbench/ispcal/x5.py` 生成 `sc132gs_tuning.json`（ABLS + 33×33 四平面 LSC）→
   `workbench/tools/x5/replay.c` + `verify_replay.py` 在板上回灌读回 → 实拍新帧复验。
3. **本平台离线引擎**：`vision_calibration_*`（`numpy` / `ispstudio` / `ispcal-lsc`），结果状态区分
   `computed` 与上板确认；无匹配 SDK 绑定时如实报告未上板。

ISP Lab 的 `static_calibrations(Linear ISP).json` 不是 X5 的 tuning JSON；要上板仍需转换或走
`calibration_apply`。二者与本地引擎的结果都只代表计算与核验，不代表实拍画质验收。

## 4. 交付与留证

- 原始 RAW 与其 SHA-256、采集记录、命名清单放同一归档目录，不覆盖原件。
- 标定产物（`static_calibrations*.json`、`report.pdf`、`sc132gs_tuning.json`、verify 输出）记录工具、
  版本/引擎摘要、输入哈希和时间；回灌探针产物与离线复核结果一起保留。
- 终态必须补：上板回读、实拍新帧、前后/场景对比、恢复回执；缺这些不得报“物理标定完成”或“画质通过”。
- 合成 RAW 只能验证“模板→回灌→读回”功能链（`frame_binding_proven=false`），不能替代实拍 RAW。

## 5. 常见错误

- 把 UVC 的 MJPG/YUYV 出图当 RAW，或把 ISP 输出当 Linear RAW。
- 平场没盖满画面/有反光/有暗角以外的遮挡；色卡过曝或偏角；黑场不是遮光而是找黑块。
- 换灯不换白平衡或不记 CCT；LSC 没有独立照度计读数；CCM 没留出块。
- 用文件名猜增益/曝光，不记录实际采集条件；一批里混不同分辨率或 Bayer。
- 看到 Web 显示“已生成”就跳过实拍复验；忽略 `missing` / `partial` 与 `frame_binding_proven=false`。
