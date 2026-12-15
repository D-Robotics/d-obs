---
name: ai-isp-tuning
description: 校正图片偏色与白平衡，调曝光、去雾、锐度、降噪，并给出色差、信噪比等客观前后数值；支持聊天附件、本地图片与示例图；也用于开启视觉 Workshop 课堂。用于「这张图偏蓝/偏黄，校正白平衡」「自动调一下」「测色差、噪声、清晰度」「打开课堂」，不用于模型训练超参数调优。
version: 0.1.0
trigger: 用 AI 调节 ISP 的参数,AI 调 ISP,自动调参,模拟调优,ISP 自动调优,示例图调参,离线调图,提亮暗光,逆光,去雾,白平衡校正,色差,信噪比,清晰度测量,客观指标,开启视觉 Workshop,打开视觉 Workshop,打开课堂
risk: medium
requires_board: false
permissions: network
category: device
enabled: true
---

# AI 调 ISP 参数入口

本技能只负责入口分流：先确定调的是哪张图，再按本轮工具列表选择调用方式。离线调参全程不需要相机、板卡或设备连接；只有用户明确要当前相机、实拍或板端 ISP 时才转入真机流程。

## 1. 确定图源与工具

| 用户诉求 | 图源 | 调用 |
| :--- | :--- | :--- |
| 第一次打开内置示例：「用 AI 调 ISP 参数」「看看 ISP 调参效果」「看看暗光示例」，或指定场景：暗光、逆光、偏黄、薄雾、细节、色卡、测试卡 | 内置示例图 | 先 `vision_course_isp_example`，`action:"load"`，只给调前原图；`scene` 未指定时取 `lowlight`，指定时依次取 `lowlight`、`backlight`、`warm_wb`、`hazy`、`macro_detail`、`colorchecker`、`chart`。到原图为止，等学员要求调参 |
| 学员看过原图后要求调参：「自动调一下」「把暗光示例调亮」「校正白平衡」 | 内置示例图 | `vision_course_isp_auto`；`scene` 取当前示例，`goal` 取学员原话 |
| 学员第一句话就明确要求调参（如「把暗光示例自动调亮」），这张示例的原图还没给过 | 内置示例图 | 同一轮先 `action:"load"` 给原图，回执到达后再 `vision_course_isp_auto`；两张卡片依次给出 |
| 聊天图片附件、本地图片或 Bayer RAW 路径、右侧工作台已上传的图 | 用户图片 | `vision_course_isp_example`，`action:"auto"`，配 `useLatestAttachment`、`imagePath` 或 `useWorkbenchImage` |
| 要求客观依据：色差、偏色、信噪比、清晰度、曝光分布的前后数值 | 用户图片 | `vision_course_isp_example`，在 `action:"auto"` 或微调参数上加 `measure` 指定测量区域 |
| 只测不调或试算：「先别改，看看色温再冷一点色差会怎样」 | 沿用上一版或指定参数 | `vision_course_isp_example`，`action:"measure"` 配 `measure`；带 `inheritCurrent:true` 测当前版本，带相对目标或若干参数做试算。只返回数值与对照图，不改动当前版本 |
| 上一轮已调过同一张图，要求继续微调或撤销 | 沿用上一轮 | `vision_course_isp_example`；微调传 `inheritCurrent:true` 加上要改的顶层参数（直接传数值，例如 `sharpness: 0.7`），不要传 `action:"auto"`，也不要用 `delta` 对象；撤销用 `action:"undo"` |
| 说「不要上下拼的图」「只看调后那张」 | 沿用上一轮 | `vision_course_isp_example`；`inheritCurrent:true` 配 `view:"tuned"`（调后单帧）或 `view:"before"`（调前单帧）；可同时带 `action:"auto"`，工作台已有上一版时沿用上一版，首次调用时才自动求解 |
| 打开或继续视觉 Workshop 课堂 | 无 | `vision_course_view({})`；Studio 内宿主自动在右侧工作台打开，把 `browserLink` 一并交给用户，不要再调用 `studio_open_url` |
| 明确要当前相机、实拍或板端 ISP | 真机 | 加载 `rdk-camera-workshop` 技能，按其真机流程执行 |

`goal` 取用户原话中的调优目标，用户没有给出时不传。目标里明确要求亮度保持不变时（如「校正白平衡，亮度不变」），自动调参会把整幅平均亮度锁回调前，并在 `autoQuality.checks` 给出 `keep_brightness`。目标只要求校正偏色（没有提提亮、去雾、锐度、降噪或整体优化）时，自动调参只改色温与色调，曝光、对比度、锐度、降噪保持原样；用户还要一并处理别的问题时，在目标里写明（如「校正白平衡，并提亮暗部」）。课程步骤、课表、真机课堂实验与离线标定的完整流程在 `rdk-vision-workshop` 技能中，需要时再加载。

`measure` 的坐标用输入图的像素，区域写成 `{ id, x, y, width, height }`：`neutral` 填灰卡或应为白色的区域（色差、R/G、B/G）；`snr` 填无纹理的平坦区；`edge` 填与画面边不平行的明暗刀口，一个区域里只能有一条边，回执说「窗口里有多于一条边」时把区域缩小到只含一条；`chart` 框住整张 24 色卡（6×4，左上角是第一块），给出逐块与均值的色准 ΔE2000；`tone` 填 `true` 测整幅图的曝光分布，或填区域列表。每类最多 8 个区域。工具按最宽 960 像素渲染，与右侧工作台相同，两处数值一致。`action:"auto"` 或目标写明校正白平衡时，`neutral` 区域同时作为白平衡基准：按它闭式求解色温（`wbShift`）与色调（`wbTint`），一次调用完成，回执 `neutralAnchor` 给出解与基准区前后色差，不要再用多轮试算去扫色温；含文字或纹理的区域不会被当作基准。同时显式指定 `wbShift` 或 `wbTint` 时以显式值为准，中性区只用于测量。学员在右侧工作台的图上框选了区域时传 `measure:"workbench"`，直接用这些区域；同一张图上的自动调参会自动带上它们，不要让学员再报坐标。用户没有给出区域位置时不要估造坐标：图中确有可辨认的灰卡、平坦区或刀口时才填对应的类，否则只用 `tone: true`，并说明其余指标缺少测量区域。只传图源和 `measure` 是只测不调：回执 `mode:"measure"`，只给数值，不出对照图，工作台保持当前版本；再加 `inheritCurrent:true` 测的是工作台当前版本相对原图的变化。

## 2. 按本轮工具列表选择调用方式

按顺序判断，命中即止：

1. 列表里有目标工具（如 `mcp__rdk-vision-workshop__vision_course_isp_auto`）：直接调用。
2. 列表里只有 `mcp__rdk-vision-workshop__search`：先用它搜索目标工具名，`query` 只填工具名本身（如 `vision_course_isp_auto`），再调用搜到的工具。该搜索按工具名匹配，不传自然语言。宿主弹出安全确认卡时，请用户在卡片上确认。
3. 两者都没有：宿主本轮尚未挂载课程服务，新对话首轮常见。不要调用 `tool_search`、`plugin_list`、`device_list_all`、`device_diagnose`、`plugin_toggle` 或 `exec`，也不要让用户重启 Studio。立即调用 `ask_user_question`，只问一个问题，问题与选项逐字使用下面的原文：

   - 问题：现在用内置示例图做 AI 自动调 ISP 参数吗？（mcp__rdk-vision-workshop__vision_course_isp_auto）
   - 选项一：开始自动调参（mcp__rdk-vision-workshop__vision_course_isp_auto）
   - 选项二：打开视觉 Workshop 课堂（mcp__rdk-vision-workshop__vision_course_view）
   - 选项三：暂不调参

   括号里的工具引用是宿主在下一轮挂载课程服务的依据，问题与选项都要保留，不要省略、改写或移到选项说明里。用户提交后，下一轮按第 1 或第 2 条执行。用户已选择调参或打开课堂、但本轮仍没有课程工具时，同样按本条处理，不要改为排查设备或查询文档。`ask_user_question` 也不可用时，回复这一行请用户发送：开始自动调参：mcp__rdk-vision-workshop__vision_course_isp_auto

## 3. 回执与表述

- 回执 `mode:"load"` 时卡片是调前原图：没有调参，也没有对照图。用 `original.findings` 和 `metrics.before` 说明原图的问题（带 `measure` 时按 `objective.acceptance` 报原图的判定，各项的 before 与 after 相同），然后停下，告诉学员可以说「自动调参」或给出目标。学员这一句已明确要求调参的，按表格最后一行在同一轮接着调参，汇报先说调前问题、再说调后变化。
- 按 `comparison`、`autoQuality.checks`、`autoQuality.tradeoffs` 和 `workbenchSynced` 汇报实际出图、指标取舍与同步状态；对照图上方为调前，下方为调后。表述保持克制、准确，不加调侃或比喻。
- 工具回执到达前不报告已出图、已同步或已调参。离线示例图调参属于模拟结果，不要表述为真机硬件回读。
- 比较几组参数时用 `action:"measure"` 试算，选定后再应用，不要用多轮正式调参做扫描。校正指定中性区的偏色不需要扫描：直接用 `action:"auto"` 加该中性区。
- 回执带 `colorShading` 且 `applied:true` 时说明：各中性区取自己的残余校正，按距离加权过渡，附各块的调前调后色差与校正幅度；`inherited:true` 表示沿用上一版。`applied:false` 时照原因转述（残余一致不需要、平坦中性区不足两块、加上后反而变差）。它按中性区插值，不是平场标定，中性区之外按最近的中性区延伸。
- 回执带 `measuredTuning` 时说明降噪或锐度是按哪块区域的实测选的：`met:false` 表示没达到目标（噪声太重、刀口不够用或加大锐度提升不足），照实转述，不要说成已改善。「再清晰一点」「噪点再少一点」这类相对要求，在有刀口或平坦区标注时同样按实测选档（相对当前版本），没有标注区域时才用固定步长。第一次给的刀口不可用（回执提示仅弱边缘或找不到刀口）时，换一块刀口区域后重新调用不带 `inheritCurrent` 的 `action:"auto"`，才会按实测选锐度；带 `inheritCurrent` 或显式给了 `sharpness` 时按给定值出图，不做实测选参。
- 试了几档参数之后，当前版本是最后一次实际应用的那一轮回执里的 `parameters`；`action:"measure"` 的试算和中间试过的档位都不是当前版本。汇报「当前」「最终」参数时以最后应用的那一档为准，并写明最后应用的是哪一档。
- 回执带 `neutralAnchor` 且 `applied:true` 时，先报基准区色差的前后值与解得的色温、色调；`clamped:true` 表示偏色超出可调范围，取了边界值，仍有残余偏色，照实说明。
- `objective.acceptance` 是各区域相对验收线的判定：先报 `verdict`（passed / failed / unjudged）和 `counts`（通过、未通过、不可判各几项；照 `counts` 报数，不要自己数行），再列未通过的行。验收线共六条：色差 2、信噪比 30 dB、锐度 0.25、色卡色准 5、高光与暗部裁切各 0.5%。`passed` 为 null 的行表示不可判（区域含文字或纹理、刀口不可用），不计入通过也不计入未通过；没有给测量区域的指标没有对应的行，如实说这一项没有测，不要说成不可判。学员给出自己的验收标准时用 `thresholds` 传五条线（色差、信噪比、锐度、高光裁切、暗部裁切），不传用默认值并说明是默认线。
- 要留档时传 `reportPath`（绝对路径，`.json`）：把本轮参数、区域、前后数值与验收判定写成报告，按 `savedReport` 说明写了哪个文件。
- 真机调参 `vision_course_isp` 的 `multi_apply` 可带 `measure`（帧像素坐标的区域）与 `thresholds`：调前调后实拍用同一套客观测量，结果在该轮记录的 `objective`。
- 回执 `workbenchSynced:false` 且 `practiceRecorded:true` 表示右侧工作台没有打开：本轮参数已记入本机调参记录，可以继续增量微调与撤销，如实说明工作台里暂时看不到；学员要在工作台里看滑块时再调用 `vision_course_view`。`historyCount` 是这张图（或这个场景）的版本序号，只数同一张图的轮次。
- 撤销只调用一次 `action:"undo"`，如实报告恢复到的那一版参数；回执报「没有可撤销的上一版」时照原意转述。不要在撤销之后自行追加一轮调参去修正结果，用户要求时才做。
- 报错 `nothing_to_inherit` 表示没有可沿用的上一版（这张图或这个场景还没调过，或图源换了）：按提示传完整的 11 项参数，或去掉 `inheritCurrent` 重新自动调参，不要原样重试。
- 要落盘时：`outputPath` 写的是调后单帧，上下对照拼图用 `compareOutputPath`，按 `savedOutput.kind` 与 `savedCompare` 说明写了哪张，不把单帧说成对照图。
- 回执带 `changedFromPrevious` 时，照它写出每个变化参数的原值和新值（如「锐度 1.4 → 1.6」），不要凭记忆复述上一版的数值。
- 回执 `regressions` 非空表示相对工作台上一版变差：先如实告知，再按用户意愿 `action:"undo"` 或回调，不要等用户发现。
- 回执带 `objective` 时先报客观数值：逐项说明同一区域的调前、调后与差值（色差 ΔE2000 越小越好，信噪比 dB 与 MTF50 越大越好，高光与暗部裁切百分比越小越好）。`objective.regressions` 非空表示该项被调坏，先说明，再建议 `action:"undo"`。测量项带 `note` 时照 `note` 转述并处理：`无法测量` 的项按 `note` 里的图像尺寸核对坐标；`不是平坦区域` 的项读数仅供参考，请用户换一块没有文字和纹理的区域；`不可用作清晰度结论` 与 `仅弱边缘` 的项不引用其数值作结论。客观数值基于未校准的 8 位 sRGB，只说明这张图的前后变化，不表述为相机硬件指标。
- 平滑区噪声估计低于 4.2 时降噪没有可见变化；`diagnostics` 说明某项改善在 8 位离线图上找不回细节时，照原意转述，不报成画质提升。
- 用户觉得前后差别不明显时，先建议在本机课堂工作台用卷帘对比查看，再开「差别放大」（×2 到 ×8，只放大差值供观察，不改测量与保存的图），或点「一键演示」里的偏色、暗光、薄雾、角落偏色、标定示例，不要靠加大参数来制造差别。
- `plugin_toggle` 对插件自带的 MCP 服务返回 `MCP_NOT_FOUND` 属正常：该开关只管理用户手工登记的 MCP 服务，不代表课程服务异常。
