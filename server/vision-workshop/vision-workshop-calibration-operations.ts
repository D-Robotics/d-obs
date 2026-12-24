/** Pure reviewed calibration declarations; no handler/store/process imports. */
import type { PlatformOperationMetadata } from '../monitoring/platform-operation-types.js';
import { VISION_WORKSHOP_API } from './vision-workshop-operations.js';
const VISION_CALIBRATION_API = VISION_WORKSHOP_API + '/experiments/:id/calibration';
const meta = (description: string, body?: Record<string, string>): PlatformOperationMetadata => ({ tenantAccessible: false, group: '视觉 Workshop', description, ...(body ? { body } : {}) });
export const VISION_CALIBRATION_OPERATIONS: Record<string, PlatformOperationMetadata> = {
  ['GET ' + VISION_CALIBRATION_API + '/engines']: meta('检查本服务 NumPy / ISPStudio 离线引擎依赖与源码哈希；不读取设备，不代表标定或画质通过。'),
  ['POST ' + VISION_CALIBRATION_API + '/assets']: meta('导入有账户与原图归属证据的色卡线性RGB测量JSON；文件哈希不证明测量或光源正确。', { measurement: '明确的色卡ROI、原资产ID、线性RGB测量、参考sRGB/linear-sRGB、D65白点与记录光源，不接受文件路径。' }),
  ['GET ' + VISION_CALIBRATION_API + '/assets']: meta('列出本身份实验色卡测量资产及原图哈希。'),
  ['POST ' + VISION_CALIBRATION_API + '/tasks']: meta('创建BLC/LSC/CCM/AWB/Gamma/NP/CA离线标定任务，解析本身份已有Raw/测量资产及输入哈希；不连接设备。', { operation: 'blc/lsc/ccm/awb/gamma/noise/ca：blc/lsc/awb/ccm 输出可对接SDK绑定；gamma 为参考OETF+PCHIP tone曲线LUT（无输入）；noise 需暗场+两档平场；ca 需点阵图RAW，输出多项式偏移模型；后三者仅离线计算，暂无SDK上板分支。', engine: 'numpy（默认）或 ispstudio；后者创建时固定服务器依赖源码哈希，变化后明确失败。', inputs: '1–32个{sampleId,capture}或CCM单个{artifactId}；只能引用本实验资产。', options: '算法数值门限；LSC/AWB必须提供四通道blackLevels，LSC还需网格；gamma可用reference/customCurve/tonePoints/bitDepth/lutNodes；noise可用lutSize/maxFitSignalFraction；ca可用dotPolarity/minDots/maxDots/polynomialOrder/maxShiftPx/maxResidualPx；ISPStudio网格至少6×6，CCM至少18个彩色训练块及独立留出块。' }),
  ['GET ' + VISION_CALIBRATION_API + '/tasks']: meta('读取持久离线任务的真实状态；重启后的中断任务保持interrupted。'),
  ['GET ' + VISION_CALIBRATION_API + '/tasks/:taskId']: meta('读取本身份任务及输入、执行、失败、输出哈希证据。'),
  ['POST ' + VISION_CALIBRATION_API + '/tasks/:taskId/run']: meta('由固定服务器Python算法执行离线标定，重新校验实际输入字节；失败/缺NumPy明确记录，不伪造结果，最长120秒。', {}),
  ['GET ' + VISION_CALIBRATION_API + '/tasks/:taskId/result']: meta('读取经过文件哈希核对的SDK中性标定值、统计及输入profile；平台独立对照原任务。MCP大表返回明确哈希摘要与完整鉴权REST地址，摘要不能作系数；应用直接引用taskId。旧归档缺profile保持未知，硬件及画质均unverified。'),
  ['GET ' + VISION_CALIBRATION_API + '/tasks/:taskId/apply-plan']: meta('生成身份、输入/输出lineage和SDK转换约束规划，按最近同设备/SDK探测逐项报告绑定。MCP大表只返回哈希摘要与完整鉴权REST地址；应用引用taskId。规划不写设备，旧回执缺字段保持unknown，声明不代表SDK资格。'),
  ['POST ' + VISION_CALIBRATION_API + '/auto']: meta('按 BLC→LSC→NP→CCM→AWB→Gamma→CA 顺序一键执行本实验已归档素材的离线标定链，逐项返回任务ID、结果摘要与失败原因；不连接设备、不写硬件、不代表画质验收。', { materials: 'dark/flat/gray/chart/dotChart 素材分组；曝光与增益取自已归档 Raw 元数据，sensorMode 缺省取实验 cameraMode；NP 与 Gamma 仅在 engines 或 options 中显式请求时执行。', engines: '可选各步骤引擎，缺省 numpy。', options: '各步骤数值门限；LSC 网格可用 materials.flat.grid；LSC/AWB 黑电平缺省自动沿用本链 BLC 结果。' }),
};
