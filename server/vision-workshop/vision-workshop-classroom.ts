/** Classroom navigation is a read-only projection of the existing workflow. */
import type { buildVisionCameraWorkflow } from './vision-workshop-workflow.js';
import type { VisionDeviceProfile, VisionDeviceOperation } from './vision-workshop-domain-types.js';

export function buildVisionWorkshopClassroom(workflow: ReturnType<typeof buildVisionCameraWorkflow>, profile?: VisionDeviceProfile) {
  const definitions: Array<[string, string, string, VisionDeviceOperation, Record<string, unknown>?]> = [
    ['connection', '连接与身份核对', 'Connection and identity', 'probe'],
    ['pipeline', '点亮与新帧', 'Bringup and fresh images', 'bringup'],
    ['baseline', '保存原始 ISP 快照', 'Save original ISP snapshot', 'tuning_get'],
    ['samples', '规范采集 Bayer RAW', 'Capture Bayer RAW', 'capture_raw', { scene: 'Workshop fixed scene' }],
    ['isp', 'ISP 参数回读', 'Read ISP parameters', 'controls_get'],
    ['evaluation', '留存效果评估图', 'Archive evaluation image', 'capture_frame', { scene: 'Workshop evaluation scene' }],
    ['delivery', '导出 SDK tuning', 'Export SDK tuning', 'tuning_export'],
  ];
  const writes = new Set(['bringup', 'capture_raw', 'capture_frame', 'tuning_export']);
  return { contract: 'rdk.vision-workshop-classroom.v1' as const, experimentId: workflow.experimentId,
    evidenceSource: workflow.evidenceSource, target: { identityMatches: workflow.identity.identityMatches },
    recovery: workflow.recovery, hardwareVerification: 'unverified', qualityVerification: 'unverified',
    steps: definitions.map(([id, zh, en, operation, inputs], index) => {
      const stage = workflow.stages.find(entry => entry.id === id);
      return { id, index: index + 1, title: { zh, en }, operation, inputs: inputs ?? {},
        status: stage?.status ?? 'pending', operationConfigured: Boolean(profile?.operations.includes(operation)),
        deviceWriteBlocked: workflow.blockedBy.includes('vision_device_busy') || writes.has(operation) && workflow.recovery.status === 'unconfirmed',
        evidenceIds: stage?.evidenceIds ?? [],
        instruction: { zh: '按讲师操作稿使用 Studio 对话完成本阶段；下方按钮用于明确执行本阶段的单次操作。',
          en: 'Follow the instructor script using Studio chat. The button below performs one explicit operation.' } };
    }) };
}
