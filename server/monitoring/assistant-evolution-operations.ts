import type { PlatformOperationMetadata } from './platform-operation-metadata.js';

export const ASSISTANT_EVOLUTION_API = '/api/ops/observability/evolution/playbooks';
export const ASSISTANT_EVOLUTION_CONTRACT = 'rdk.assistant-evolution.v1';

export const ASSISTANT_EVOLUTION_OPERATIONS: Record<string, PlatformOperationMetadata> = {
  [`GET ${ASSISTANT_EVOLUTION_API}/overview`]: {
    group: '学习与进化',
    tenantAccessible: false,
    description:
      '查看当前管理员账号的平台助手自进化策略版本、运行时注入开关、三组回放门禁、实时痛点信号及线上命中实效对比。',
  },
  [`GET ${ASSISTANT_EVOLUTION_API}/signals`]: {
    group: '学习与进化',
    tenantAccessible: false,
    description:
      '扫描当前管理员账号的真实助手任务（失败、点踩、工具报错与好评工作流）及工具失败收件箱，返回可提炼的痛点信号。',
  },
};

export const ASSISTANT_EVOLUTION_EXCLUSIONS: Record<string, string> = Object.fromEntries(
  ['/propose', '/replay', '/accept', '/reject', '/rollback', '/runtime', '/simulate'].map(
    (suffix) => [
      `POST ${ASSISTANT_EVOLUTION_API}${suffix}`,
      '助手策略提案、回放验收、上线生效、回退与试跑通过自我进化页面显式完成，助手只读查看自身进化状态。',
    ],
  ),
);
