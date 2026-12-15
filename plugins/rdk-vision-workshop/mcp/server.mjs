#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { plan, guideMarkdown, tuningHandoffMarkdown } from './course.mjs';
import { guideCourse, guideSchema } from './guide.mjs';
import { labels, steps, stepEntries } from './steps.mjs';
import { recomputeCalibrationDemo } from './upstream-calibration.mjs';
import { calibrationActionSchema, calibrationStatusSchema, validateCalibrationAction, validateCalibrationStatus } from './calibration-chat.mjs';
import { ISP_EXAMPLE_PRESETS, ISP_EXAMPLE_SCENES, ispExample } from './isp-example.mjs';
import { publishImage, studioMediaDir, workbenchBuild, workbenchSession } from './workbench-session.mjs';

const plugin=JSON.parse(readFileSync(new URL('../plugin.json',import.meta.url),'utf8'));
const emptySchema={type:'object',properties:{},additionalProperties:false};
// A measurement region in source-image pixels; an item without coordinates means the whole image.
const regionSchema={type:'object',additionalProperties:false,properties:{id:{type:'string',minLength:1,maxLength:40},x:{type:'number'},y:{type:'number'},width:{type:'number'},height:{type:'number'}}};
const regionList={type:'array',items:regionSchema};
const measureObject={type:'object',additionalProperties:false,properties:{tone:{anyOf:[{type:'boolean'},regionList]},neutral:regionList,snr:regionList,edge:regionList,chart:regionList}};
const thresholdsObject={type:'object',additionalProperties:false,properties:{castDeltaE2000:{type:'number',minimum:0},snrDb:{type:'number',minimum:0},edgeCyclesPerPixel:{type:'number',minimum:0},clippedHighPct:{type:'number',minimum:0},clippedLowPct:{type:'number',minimum:0}},description:'验收线，可只传其中几项；不传用默认值（ΔE2000 2、信噪比 30 dB、MTF50 0.25 周期/像素、裁切 0.5%）'};
const ispParamObject={type:'object',additionalProperties:false,properties:{exposureEv:{type:'number'},shadows:{type:'number'},highlights:{type:'number'},gamma:{type:'number'},brightness:{type:'number'},contrast:{type:'number'},saturation:{type:'number'},wbShift:{type:'number'},wbTint:{type:'number'},denoise:{type:'number'},sharpness:{type:'number'}}};
const viewSchema={...guideSchema,properties:{...guideSchema.properties,
  presentation:{type:'string',enum:['auto','studio','browser'],description:'默认 auto：在 Studio 桌面内由宿主自动在右侧工作台打开本机页面，并同时返回浏览器链接；不在 Studio 内（如命令行）只返回浏览器链接。browser：只返回浏览器链接。'},
}};
const stageIds=[...new Set([...plan.schedule,...plan.parallel].map(s=>s.id).concat(Object.keys(steps)))];
const readOnly={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const tools=[
  { name:'vision_course_plan',description:'读取飞书 180 分钟课堂时间表、并行训练窗口与阶段要求。',inputSchema:emptySchema,annotations:readOnly },
  { name:'vision_course_stage',description:'查看当前阶段的操作和所需回执。',inputSchema:{type:'object',properties:{stageId:{type:'string',enum:stageIds}},required:['stageId'],additionalProperties:false},annotations:readOnly },
  { name:'vision_course_next',description:'按时钟、已有回执和 RoboGO Run 引导下一步，记录 A/B/C 完成路径。只读规划。',inputSchema:guideSchema,annotations:readOnly },
  { name:'vision_course_view',description:'打开或继续本机课堂工作台，返回本机浏览器链接并保留原实验进度。无需选择板卡或相机。在 Studio 内默认同时在右侧工作台打开；只要浏览器链接时传 presentation:"browser"。',inputSchema:viewSchema,annotations:readOnly },
  { name:'vision_course_sync',description:'同步当前 Studio 工作台。空参数读取最新进度；有 patch 时把本轮真实工具回执转交给学员界面。本工具只更新实验记录。',inputSchema:{type:'object',properties:{patch:guideSchema,clearBlockers:{type:'array',items:{type:'string'}}},additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false} },
  { name:'vision_course_camera',description:'在当前已关联的相机实验里拍照、采集 RAW/ISP/渲染三图或重试渲染。用于「帮我拍张照」「采集基线图」。拍摄异步执行，调用回执仅表示开始。照片、三图和原件下载在返回的工作台，可通过只读 vision_course_camera_status 查询验收状态。',inputSchema:{type:'object',properties:{action:{type:'string',enum:['photo','baseline','retake','render']},scene:{type:'string',minLength:1,maxLength:100}},required:['action'],additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false} },
  { name:'vision_course_camera_status',description:'查询当前实验的相机实验关联、最近一次预检、已归档照片和三图进度。用户要在 Studio 聊天看本轮照片时，传入拍照回执中的 photoRequestId。photoPreview 为 ready 时 Studio 直接展示已归档照片，pending 时可稍后查询，capture_failed 时检查 capture.errors.photo。空参数只查状态。实验关联以 cameraBinding 为准，baselineRequested 为 false 时尚无三图采集记录。此工具不会重新探测或采集。',inputSchema:{type:'object',properties:{photoRequestId:{type:'string',pattern:'^[a-f0-9-]{36}$'}},additionalProperties:false},annotations:readOnly },
  { name:'vision_course_preflight',description:'检查相机服务、X5 板端连接、已开启相机流的实时帧。run:true 发起检查，空参数读取本轮状态。仅查询相机，不调参、不启动采流、不重启或烧录。',inputSchema:{type:'object',properties:{run:{type:'boolean'}},additionalProperties:false},annotations:readOnly },
  { name:'vision_course_calibration_recompute',description:'用本机配置的 isp-calibration-tool Git 仓库，从固定提交重新运行合成 RAW 离线标定示例并返回实算指标和参数表哈希。只运行合成数据。若工具报告源码未配置，使用 vision_course_calibration_demo 查看课堂参考结果。',inputSchema:emptySchema,annotations:readOnly },
  { name:'vision_course_calibration_demo',description:'查看课堂离线标定示例。返回 GitHub isp-calibration-tool 固定提交对合成 RAW 的实际计算结果、参数文件哈希和预览图。用于「看看亮度和色彩是怎么标定出来的」或「看李乔龙的标定工具课堂示例」。',inputSchema:emptySchema,annotations:readOnly },
  { name:'vision_course_calibration_status',description:'读取当前课堂工作台所关联实验的离线标定引擎（ISPStudio / ispcal-lsc / NumPy）、已归档 RAW、色卡测量资产和任务。空参数读总览；查指定任务传 experimentId 和 taskId，选 task（进度）、result（参数摘要 + Studio 聊天气泡直接渲染 BLC/LSC/CCM/AWB 图表）或 apply_plan（只读 SDK 应用条件与上板工具提示）。',inputSchema:calibrationStatusSchema,annotations:readOnly },
  { name:'vision_course_calibration',description:'仅在学员明确要求时操作当前本组离线标定任务：create_dark（至少3张遮光暗场 RAW 算 BLC，需 darkConfirmed:true）、create_lsc（至少3张平场 RAW + 照度计读数 + 黑电平 + 网格，支持 ispcal-lsc/ispstudio/numpy）、create_awb（至少2组不同光源灰卡 RAW + ROI + 黑电平）、create_ccm（引用已归档色卡测量 assetId）、run（运行离线计算）。不直接写板卡；上板应用需在核对 apply_plan 后用相机插件 vision_calibration_apply。',inputSchema:calibrationActionSchema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false} },
  { name:'vision_course_isp_auto',description:'对内置示例图自动调 ISP，无需连接板卡或相机；用于学员已经看过原图、要求调参之后，第一次打开示例图先用 vision_course_isp_example 的 action:"load" 只给原图。scene 必填（lowlight 暗光、backlight 逆光、warm_wb 偏黄、hazy 薄雾、macro_detail 细节、colorchecker 色卡、chart 经典测试卡），goal 可选且取学员原话，不要替学员补充病灶。一次调用返回实算前后图（上调前、下调后）、参数、指标、autoQuality 与 workbenchSynced。在上一轮结果上继续微调用 vision_course_isp_example。',inputSchema:{type:'object',properties:{scene:{type:'string',enum:ISP_EXAMPLE_SCENES},goal:{type:'string',minLength:1,maxLength:240}},required:['scene'],additionalProperties:false},annotations:readOnly },
  { name:'vision_course_isp_example',description:'只读自然语言 11 参数线性域图片 ISP 调试（纯 JS 零 Python 依赖）。支持 7 场景（lowlight/backlight/warm_wb/hazy/macro_detail/colorchecker/chart）、任意本地图或 10/12-bit Bayer RAW（imagePath）、右侧工作台已传图（useWorkbenchImage）或最新聊天图片附件（useLatestAttachment）。第一次打开某张示例图或图片时先传 action:"load"：只把调前原图作为 Studio 卡片返回，不调参、不出对照图，回执 original 与 metrics.before 是原图的诊断和数值（可配 measure 测原图并按验收线判定），工作台以默认参数显示这张图；学员看过原图、要求调参后再用 action:"auto" 或 vision_course_isp_auto。action:"recommend" 只给建议、原因与试算指标，保留当前工作台状态；action:"auto" 自动求解并生成对照图、11 项参数（exposureEv/shadows/highlights/gamma/brightness/contrast/saturation/wbShift/wbTint/denoise/sharpness）、多轮增量微调（`inheritCurrent:true` 加上要改的顶层参数，如 `sharpness: 0.7`；`delta` 须为对象）、撤销（action:"undo"）；measure 对指定的灰卡、平坦区、刀口或整幅图做客观前后对比（色差、信噪比、MTF50、曝光分布），并在某项被调坏时列出；action:"auto" 或目标要求校正白平衡时，neutral 区域同时作为白平衡基准，按它一次解出色温 wbShift 与色调 wbTint（回执 neutralAnchor）；objective.acceptance 给出各区域相对验收线的判定（thresholds 可改），reportPath 把本轮数值写成 JSON 报告，action:"measure" 只测量不应用（配 measure，可带 inheritCurrent、相对目标或若干参数做试算）；查询当前工作台参数（action:"inspect"）与成图导出（outputPath 只写调后单帧，compareOutputPath 写上下对照拼图，savedOutput.kind 标明类型）；view:"tuned"/"before" 让 Studio 卡片只显示调后/调前单帧（默认 compare 为上调前、下调后的对照拼图）；返回真彩前后对照图、量化指标与诊断，工作台已有上一版参数时另报 regressions（相对上一版变差的指标），并与右侧工作台双向实时同步。仅传 scene/gamma 时保持原版精确 Gamma 曲线。不连相机。',inputSchema:{type:'object',properties:{action:{type:'string',enum:['load','tune','auto','recommend','undo','inspect','measure']},mode:{type:'string',enum:['auto','lab','gamma']},scene:{type:'string',enum:ISP_EXAMPLE_SCENES},imagePath:{type:'string',minLength:1,maxLength:512},useWorkbenchImage:{anyOf:[{type:'boolean'},{type:'string',enum:['true','false']}]},useLatestAttachment:{anyOf:[{type:'boolean'},{type:'string',enum:['true','false']}]},preset:{type:'string',enum:ISP_EXAMPLE_PRESETS},inheritCurrent:{anyOf:[{type:'boolean'},{type:'string',enum:['true','false']}]},view:{type:'string',enum:['compare','tuned','before']},delta:ispParamObject,parameters:{...ispParamObject,description:'11 项 ISP 参数的对象写法，等价于把这些参数写在顶层；用于 action:"measure" 试算时与顶层写法相同'},exposureEv:{type:'number',minimum:-2,maximum:2},shadows:{type:'number',minimum:-100,maximum:100},highlights:{type:'number',minimum:-100,maximum:100},gamma:{type:'number',minimum:0.55,maximum:1.45},brightness:{type:'number',minimum:-60,maximum:60},contrast:{type:'number',minimum:0.5,maximum:1.8},saturation:{type:'number',minimum:0,maximum:2},wbShift:{type:'number',minimum:-50,maximum:50},wbTint:{type:'number',minimum:-50,maximum:50},denoise:{type:'number',minimum:0,maximum:1},sharpness:{type:'number',minimum:0,maximum:2},rawWidth:{type:'integer',minimum:4,maximum:8192},rawHeight:{type:'integer',minimum:4,maximum:8192},bayerPattern:{type:'string',enum:['RGGB','BGGR','GRBG','GBRG']},bitDepth:{type:'integer',enum:[8,10,12,16]},blackLevel:{type:'number',minimum:0,maximum:4095},goal:{type:'string',minLength:1,maxLength:240},outputPath:{type:'string',minLength:1,maxLength:512},compareOutputPath:{type:'string',minLength:1,maxLength:512},reportPath:{type:'string',minLength:1,maxLength:512},measure:{anyOf:[measureObject,{type:'string',enum:['workbench'],description:'使用右侧工作台当前图片上标注的测量区域'}],description:'客观测量区域，坐标用输入图像素；chart 框住整张 24 色卡（6×4，左上角是第一块）；"workbench" 表示用工作台里框选的区域'},thresholds:thresholdsObject},additionalProperties:false},annotations:readOnly },
  { name:'vision_course_isp',description:'真实 X5 相机硬件 ISP 调试。save 保存期初快照（任何调参前必须先保存）；auto_plan 只读采帧分析并给出硬件量化后的多参数建议（不写板）；multi_apply 安全联调多项硬件参数（values 支持 exposureUs/gain/redGain/blueGain/brightness/contrast/saturation/hue，自动按需切手动 AE/AWB、硬件步进量化、独立回读并拍调前/调后实拍计算客观指标，支持连续多轮迭代）；gamma_prepare/gamma_apply/gamma_discard/gamma/decision 用于两轮 Gamma；learner_options/learner_apply/learner_decision 用于课堂单项练习；revert 恢复原值；restore 恢复并停流。multi_apply 可带 measure（帧像素坐标的中性区、平坦区、刀口或整幅图）与 thresholds：调前调后实拍用与离线调参同一套客观测量，结果在该轮记录的 objective（色差 ΔE2000、信噪比、MTF50、曝光分布、验收判定）。异步受理后查询 vision_course_isp_status（传 trial 可在聊天直接展示真机调前/调后对照图）。',inputSchema:{type:'object',properties:{action:{type:'string',enum:['save','gamma','gamma_prepare','gamma_apply','gamma_discard','decision','reload','revert','restore','learner_options','learner_apply','learner_decision','auto_plan','multi_apply']},goal:{type:'string',minLength:1,maxLength:180},round:{type:'integer',enum:[1,2]},choice:{type:'string',enum:['keep','restore']},reason:{type:'string',minLength:1,maxLength:180},field:{type:'string',pattern:'^[a-zA-Z]{1,40}$'},expected:{type:'number'},value:{type:'number'},values:{type:'object',properties:{exposureUs:{type:'number'},gain:{type:'number'},redGain:{type:'number'},blueGain:{type:'number'},brightness:{type:'number'},contrast:{type:'number'},saturation:{type:'number'},hue:{type:'number'}},additionalProperties:false},measure:{...measureObject,description:'multi_apply 可带：帧像素坐标的测量区域，调前调后实拍用与离线路径同一套客观测量'},thresholds:thresholdsObject,trial:{type:'integer',minimum:1},candidateId:{type:'string',pattern:'^[a-f0-9-]{36}$'}},required:['action'],additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false} },
  { name:'vision_course_isp_status',description:'查询实验原始快照、单项实操、恢复、独立回读与停流进度。要在聊天显示调前调后实拍，按回执传一个 Gamma round 或单项 trial。ispPreview 为 ready 时已交付对照图。空参数只查状态。',inputSchema:{type:'object',properties:{round:{type:'integer',enum:[1,2]},trial:{type:'integer',minimum:1}},additionalProperties:false},annotations:readOnly },
  { name:'vision_course_detection_status',description:'在 Studio 聊天展示当前实验选定模型最近一张已校验的板端检测归档帧、类别和置信度。只读，不启动检测。持续预览使用返回的工作台地址。',inputSchema:emptySchema,annotations:readOnly },
];

const content=data=>({content:[{type:'text',text:JSON.stringify(data)}],isError:false});
const reply=(req,body)=>({jsonrpc:'2.0',id:req.id,...body});
const rpcError=(req,code,message)=>reply(req,{error:{code,message}});
const ERROR_HINTS={
  open_workbench_first:'本机课堂工作台尚未打开。先调用 vision_course_view 启动工作台并交给 studio_open_url，再同步记录。',
  camera_unconfigured:'尚未配置相机服务连接（~/.config/rdk-camera-workshop/connection.json）。请先在相机插件完成连接设置与自检，再重试。',
  camera_credential_missing:'相机连接配置存在，但凭据文件缺失。请先在相机插件重新登录或写入凭据，再重试。',
  camera_configuration_invalid:'相机连接配置文件或权限无效（需绝对路径、0600 权限、合法 MCP 地址与凭据）。请运行相机插件自检修复。',
  camera_auth_required:'相机服务认证失败（401/403）。请检查 Studio SSO 登录态或管理员令牌，重新登录后重试。',
  camera_binding_required:'当前课堂工作台尚未绑定本组相机实验。请打开工作台「相机与预检」关联实验，或通过 vision_course_sync 写入 camera.experimentId。',
  camera_binding_invalid:'传入的 experimentId 与工作台当前绑定的相机实验不一致，或当前实验已切换。请先调用 vision_course_camera_status 确认最新绑定。',
  camera_isp_stream_required:'相机当前未处于实时采流状态（或 pipeline_validate 未通过）。请先在相机插件启动预览/采流，再执行 ISP 读取或调试。',
  camera_isp_snapshot_missing:'尚未保存本实验期初 ISP 快照。请先调用 vision_course_isp({action:"save"}) 保存原始配置，确保随时可一键恢复。',
  camera_isp_snapshot_changed:'板端实时 ISP 配置或期初基线与记录不一致（可能有外部修改或重新采流）。请先核对当前配置并按需恢复期初快照。',
  camera_recovery_required:'上一次 ISP 写入或恢复尚未确认闭合。严禁继续发起新写入，请先调用 vision_course_isp({action:"revert"}) 或 restore 核对并恢复期初快照。',
  camera_capture_busy:'本组相机正在执行另一项操作（预检、采图、ISP 调试或板端检测）。请等待当前操作结束并通过对应 *_status 查询进度后再试。',
  vision_device_busy:'板端相机设备正忙（HTTP 429，本次未写入硬件）。请等待数秒待并发请求完成后直接重试，切勿强行重置。',
  vision_device_archive_capacity:'当前实验的设备操作归档条数已达上限。先核对 ISP 已恢复且已停流，再在同设备上新建实验继续并保留旧归档。',
  vision_device_history_capacity:'当前实验的操作历史已达上限。先核对 ISP 已恢复且已停流，再在同设备上新建实验继续并保留旧归档。',
  vision_recovery_recording_failed:'板端 SDK 恢复已确认成功，但服务端写回恢复记录失败。切勿盲目重试写入或覆盖快照，请立即联系助教核对实验记录。',
  vision_calibration_illuminant_selection_required:'AWB 多光源标定结果包含多个色温/光源，上板应用时必须传 options: { illuminantId: "<光源ID>" }（可先查标定 result 查看可用光源列表）。',
  vision_calibration_roi_bounds_or_bayer_alignment_invalid:'AWB 灰卡 ROI 必须满足 width≥4、height≥4 且 x/y/width/height 均为偶数（2×2 Bayer 对齐），且不能超出图像边界。',
  robogo_login_required:'RoboGO OAuth 授权尚未完成或已失效。请在工作台「训练与量化」点击「连接 RoboGO」完成授权后重试。',
  board_launcher_locked:'板端检测已有另一任务持有设备锁或上次运行未释放锁。请确认无并发检测运行并核对归档目录后再试。',
  invalid_measure:'measure 的写法：{ tone: true 或 [{…}], neutral/snr/edge/chart: [{ id, x, y, width, height }] }，每类最多 8 个区域，坐标用输入图的像素；不带坐标表示整幅图。也可以传 "workbench" 使用右侧工作台里框选的区域。',
  nothing_to_inherit:'当前没有可沿用的上一版：本机没有同一图源的调参记录（或图源已更换）。请传完整的 11 项参数，或去掉 inheritCurrent 后重新自动调参；同一图源先调一轮，之后才能增量微调。',
  camera_archive_quota_full:'当前账号的证据归档存储配额已满。请联系助教清理旧归档或扩容后再试。',
};
const invalid=(req,error)=>{
  const hint=error.hint??ERROR_HINTS[error.message];
  return reply(req,{result:{content:[{type:'text',text:JSON.stringify({error:error.message,...(hint?{hint}:{})})}],isError:true}});
};

const session=workbenchSession(process.env.RDK_VISION_COURSE_SESSION_DIR);

async function imageResult(status,images,preview) {
  const mediaDir=studioMediaDir();
  if(mediaDir) {
    try {
      const {bytes,sha256,label,mimeType='image/png'}=preview;
      const image=await publishImage(mediaDir,{mimeType,sha256},bytes,label);
      return content({...status,__type:'studio_local_preview',ok:true,...image});
    } catch {
      // Plain MCP image blocks also work outside Studio.
    }
  }
  const result=content(status);
  for(const {bytes,mimeType='image/png'} of images) result.content.push({type:'image',mimeType,data:bytes.toString('base64')});
  return result;
}

const calibrationDemoRoot=new URL('../web/calibration-demo/',import.meta.url);
function calibrationDemo() {
  const status=JSON.parse(readFileSync(new URL('result.json',calibrationDemoRoot),'utf8'));
  const bytes=readFileSync(new URL('preview.png',calibrationDemoRoot));
  if(createHash('sha256').update(bytes).digest('hex')!==status.sha256['preview.png']) {
    throw new Error('calibration_demo_preview_mismatch');
  }
  return {status,preview:{bytes,sha256:status.sha256['preview.png'],label:'标定输入预览 · D65 合成平场'}};
}

export async function dispatch(req) {
  if (!req || req.jsonrpc!=='2.0' || typeof req.method!=='string') return rpcError(req??{},-32600,'Invalid request');
  if (req.id===undefined) return null;
  const respond=result=>reply(req,{result});
  try {
    if (req.method==='initialize') return respond({protocolVersion:'2024-11-05',capabilities:{tools:{listChanged:false}},serverInfo:{name:plugin.name,version:plugin.version}});
    if (req.method==='ping') return respond({});
    if (req.method==='tools/list') return respond({tools});
    if (req.method!=='tools/call') return rpcError(req,-32601,'Method not found');
    const {name,arguments:args={}}=req.params??{};
    if (!args || typeof args!=='object'||Array.isArray(args)) throw new Error('invalid_arguments');
    if (name==='vision_course_plan') {
      if (Object.keys(args).length) throw new Error('invalid_arguments');
      return respond(content({...plan,guideMarkdown,tuningHandoffMarkdown}));
    }
    if (name==='vision_course_stage') {
      if (Object.keys(args).some(k=>k!=='stageId')) throw new Error('invalid_arguments');
      if (!stageIds.includes(args.stageId)) throw new Error('unknown_stage');
      const scheduled=[...plan.schedule,...plan.parallel].find(s=>s.id===args.stageId);
      const action=steps[args.stageId];
      return respond(content({schema:plan.schema,executionStatus:'planning_only',
        stage:{id:args.stageId,...scheduled,...action,...(stepEntries[args.stageId]?{entry:stepEntries[args.stageId]}:{}),
          requiredEvidence:(action?.fields??[]).map(key=>({key,label:labels[key]}))}}));
    }
    if (name==='vision_course_next') return respond(content(guideCourse(plan,args)));
    if (name==='vision_course_view') {
      const {presentation='auto',...progress}=args;
      if (!['auto','studio','browser'].includes(presentation)) throw new Error('invalid_arguments');
      guideCourse(plan,progress);
      const allowPrevious=Object.keys(progress).length===0;
      const url=await session.open({allowPrevious});
      if (!allowPrevious) await session.sync({patch:progress});
      const current=await session.sync(undefined,{allowPrevious});
      const legacy=current.workbenchBuild!==workbenchBuild;
      const nextStep=guideCourse(plan,current.resume).nextStep;
      const browserLink=`[打开课堂工作台（本机浏览器）](${url})`;
      // The host only injects the media dir for Studio desktop; its navigation hook opens
      // `studioNavigation` with target "local" verbatim, without rewriting 127.0.0.1.
      const openInStudio=presentation==='studio'||(presentation==='auto'&&Boolean(studioMediaDir()));
      const openInstruction=!openInStudio
        ?'直接把 browserLink 发给学员，用这台电脑的浏览器打开，不要调用 studio_open_url。若点击无响应，复制包含 # 后片段的完整地址。'
        :'宿主会按 studioNavigation 自动在右侧工作台打开本机页面，不要再调用 studio_open_url；同时给出 browserLink，右侧页面打不开时用这台电脑的浏览器打开。';
      return respond(content({url,...(legacy?{previousWorkbench:true}:{}),title:'视觉 Pipeline · 课堂工作台',scope:'this_computer',
        ...(openInStudio?{studioNavigation:{url,target:'local'},openInStudio:{url,target:'local'}}:{}),browserLink,nextStep,
        ...(current.recentUiEvents?.length?{recentUiEvents:current.recentUiEvents}:{}),
        instruction:(legacy?'原实验仍运行旧界面。可继续原实验。需要新版界面时请先导出进度和成果，关闭旧工作台并重启 RDK Studio 后再打开工作台。':'')+openInstruction+'请按 nextStep 给出当前一个动作和验收条件。仅打开课堂时无需连接设备或启动采集。'}));
    }
    if (name==='vision_course_sync') {
      if (Object.keys(args).some(key=>!['patch','clearBlockers'].includes(key))) throw new Error('invalid_arguments');
      const body=Object.keys(args).length?{patch:args.patch??{},clearBlockers:args.clearBlockers}:undefined;
      const updated=await session.sync(body);
      return respond(content({...guideCourse(plan,updated.resume),revision:updated.revision,
        ...(updated.recentUiEvents?.length?{recentUiEvents:updated.recentUiEvents}:{})}));
    }
    if (name==='vision_course_camera') {
      if (!Object.hasOwn(args,'action')||Object.keys(args).some(key=>!['action','scene'].includes(key))) throw new Error('invalid_arguments');
      return respond(content(await session.camera(args)));
    }
    if (name==='vision_course_camera_status') {
      if (Object.keys(args).some(key=>key!=='photoRequestId')||
          Object.hasOwn(args,'photoRequestId')&&(typeof args.photoRequestId!=='string'||!/^[a-f0-9-]{36}$/.test(args.photoRequestId))) {
        throw new Error('invalid_arguments');
      }
      return respond(content(await session.cameraStatus(args.photoRequestId)));
    }
    if (name==='vision_course_preflight') {
      if(Object.keys(args).some(k=>k!=='run')||args.run!==undefined&&typeof args.run!=='boolean') throw new Error('invalid_arguments');
      return respond(content(await session.preflight(args.run)));
    }
    if(name==='vision_course_calibration_recompute') {
      if(Object.keys(args).length) throw new Error('invalid_arguments');
      return respond(content(await recomputeCalibrationDemo()));
    }
    if(name==='vision_course_calibration_demo') {
      if(Object.keys(args).length) throw new Error('invalid_arguments');
      const {status,preview}=calibrationDemo();
      return respond(await imageResult(status,[preview],preview));
    }
    if(name==='vision_course_calibration_status') {
      return respond(content(await session.calibration(validateCalibrationStatus(args))));
    }
    if(name==='vision_course_calibration') {
      return respond(content(await session.calibration(validateCalibrationAction(args),true)));
    }
    if(name==='vision_course_isp_auto'||name==='vision_course_isp_example') {
      const builtInAuto=name==='vision_course_isp_auto';
      if(builtInAuto&&(!ISP_EXAMPLE_SCENES.includes(args.scene)||
          Object.keys(args).some(key=>key!=='scene'&&key!=='goal')||
          (args.goal!==undefined&&(typeof args.goal!=='string'||!args.goal.trim()||args.goal.length>240)))) {
        throw new Error('invalid_arguments');
      }
      const needWbImage=args.useWorkbenchImage===true||args.action==='inspect'||args.action==='load'||
        (!args.scene&&!args.imagePath&&args.useLatestAttachment!==true&&(args.inheritCurrent===true||args.delta!==undefined||['auto','recommend'].includes(args.action)||args.mode==='auto'||args.preset==='auto'||Boolean(args.goal)));
      const workbenchPractice=builtInAuto||args.action==='undo'?null:await session.readPractice(needWbImage).catch(()=>null);
      const outcome=ispExample(builtInAuto?{...args,action:"auto"}:args,{workbenchPractice});
      if(outcome.undoRequested) {
        const undone=await session.undoPractice();
        if(!undone?.ok) throw Object.assign(new Error(undone?.error??'practice_undo_unavailable'),{hint:'当前工作台没有可撤销的上一版 ISP 参数记录。'});
        return respond(content({mode:'undo',ok:true,deviceUsed:false,restored:undone.practice}));
      }
      const {status,images,preview,practiceSync}=outcome;
      if(!preview||!images?.length) return respond(content(status));
      const sync=practiceSync?await session.syncPractice(practiceSync).catch(()=>({synced:false})):{synced:false};
      const receipt={
        ...status,
        comparison:outcome.comparison??{generated:true,layout:'before_top_after_bottom'},
        workbenchSynced:sync?.synced===true,
        ...(sync?.synced?{historyCount:sync.practice?.historyCount,canUndo:sync.practice?.canUndo}:{}),
        // No workbench is open: the round is kept on this machine, so the next one can still inherit or undo.
        ...(!sync?.synced&&sync?.recorded?{practiceRecorded:true,historyCount:sync.practice?.historyCount,canUndo:sync.practice?.canUndo}:{}),
      };
      return respond(await imageResult(receipt,images,preview));
    }
    if(name==='vision_course_isp') {
      if(!Object.hasOwn(args,'action')||Object.keys(args).some(k=>!['action','goal','round','choice','reason','field','expected','value','values','trial','candidateId','measure','thresholds'].includes(k))) throw new Error('invalid_arguments');
      return respond(content(await session.isp(args)));
    }
    if(name==='vision_course_isp_status') {
      const keys=Object.keys(args);
      if(keys.length>1||keys.some(key=>key!=='round'&&key!=='trial')||
          Object.hasOwn(args,'round')&&![1,2].includes(args.round)||
          Object.hasOwn(args,'trial')&&(!Number.isSafeInteger(args.trial)||args.trial<1)) throw new Error('invalid_arguments');
      return respond(content(await session.isp(undefined,keys.length?args:undefined)));
    }
    if(name==='vision_course_detection_status') {
      if(Object.keys(args).length) throw new Error('invalid_arguments');
      return respond(content(await session.detection()));
    }
    throw new Error('unknown_tool');
  } catch(error) {
    return invalid(req,error);
  }
}

const entry=process.argv[1];
if (entry && existsSync(entry) && import.meta.url===pathToFileURL(realpathSync(entry)).href) {
  if (process.argv.length===3 && process.argv[2]==='--classroom-link') {
    try {
      console.log(await session.open({allowPrevious:true}));
    } catch(error) {
      console.error('无法取得课堂工作台链接。',error.message);
      process.exitCode=1;
    }
  } else {
    const rx=createInterface({input:process.stdin,crlfDelay:Infinity});
    rx.on('line',async line=>{
      let input;
      try { input=JSON.parse(line); } catch { process.stdout.write(JSON.stringify(rpcError({id:null},-32700,'Parse error'))+'\n'); return; }
      const result=await dispatch(input);
      if (result) process.stdout.write(JSON.stringify(result)+'\n');
    });
  }
}
