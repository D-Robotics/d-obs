import type { PlatformOperationMetadata } from './platform-operation-types.js';

export const ROBOT_EPISODE_API = '/api/ops/observability/robot-episodes';
export const ROBOT_EPISODE_CONTRACT = 'rdk.robot-episode.v1';

const failureTypeHint = '固定失败分类：collision/slip/occlusion/perception_degraded/comm_interrupted/model_timeout/contact_force_anomaly/grasp_failed/localization_lost/safety_intervention/contract_violation/hardware_fault/policy_error/unknown。';
const failureLayerHint = '失败发生控制层：task（Sys 2 任务决策）/policy（Sys 1 动作策略）/control（Sys 0 全身运控）/unknown；省略按 failureType 默认映射。';

export const ROBOT_EPISODE_OPERATIONS: Record<string, PlatformOperationMetadata> = {
  [`GET ${ROBOT_EPISODE_API}/capabilities`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '查看机器人技能契约与 Episode 回执台账的固定范围、失败分类、配对口径和限额；平台只记录事实，不执行技能。',
  },
  [`GET ${ROBOT_EPISODE_API}/skills`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '列出当前运营身份已登记的技能契约（skillId、版本、参数 schema、前置条件、错误码、超时重试与安全限位声明）。',
  },
  [`POST ${ROBOT_EPISODE_API}/skills`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '登记一个技能契约版本；同 skillId+version 内容相同幂等返回，内容不同返回冲突。只登记声明，不执行也不下发。',
    body: {
      skillId: '必填技能标识，1–128 字符，字母数字开头，允许 . _ : -。',
      version: '必填版本号，1–64 字符。',
      displayName: '可选展示名。',
      description: '可选说明，≤2000 字符。',
      parameters: '必填参数表（≤32 项）：每项 {type:number|string|boolean|enum|object, required?, description?, enum?, minimum?, maximum?}。',
      preconditions: '必填前置条件字符串数组（≤16 条，每条 ≤200 字符）。',
      errorCodes: '必填技能错误码数组（≤32 项）：每项 {code, description, retryable}。',
      timeoutMs: '必填超时毫秒数，1–600000。',
      retry: '必填 {maxAttempts:1–5, backoffMs:0–60000, idempotent:boolean}。',
      safety: '必填安全声明 {approval:none|operator|two_person|safety_controller, emergencyStop:boolean, limits?:{maxLinearSpeedMps?, maxAngularSpeedRadps?, maxForceN?, maxPayloadKg?}}；仅登记，不在此强制。',
    },
  },
  [`GET ${ROBOT_EPISODE_API}/episodes`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '按条件列出当前运营身份的 Episode 执行回执，最近接收优先。',
    query: {
      status: '可选 succeeded/failed/aborted/timeout。',
      failureType: failureTypeHint,
      failureLayer: '可选 task/policy/control/unknown，按生效层过滤。',
      skillId: '可选技能标识。',
      environment: '可选 sim 或 real。',
      scenarioKey: '可选场景配对键。',
      robotId: '可选机器人标识。',
      limit: '可选返回条数，1–200，默认 100。',
    },
  },
  [`POST ${ROBOT_EPISODE_API}/episodes`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '上报一条 Episode 执行回执；技能版本必须已登记。同 episodeId 同内容幂等，不同内容冲突；只接受标量参数与资产引用。',
    body: {
      episodeId: '必填幂等键，1–128 字符。',
      robotId: '必填机器人标识。',
      skillId: '必填已登记技能标识。',
      skillVersion: '必填已登记技能版本。',
      environment: '必填 sim 或 real；同一 scenarioKey 跨环境即可对照。',
      startedAt: '必填 ISO 时间。',
      endedAt: '必填 ISO 时间，不早于 startedAt。',
      status: '必填 succeeded/failed/aborted/timeout；非 succeeded 必须提供 failureType，succeeded 不得提供。',
      failureType: `可选（非成功必填）。${failureTypeHint}`,
      taskId: '可选任务标识；policyVersion 可选策略/模型版本；scenarioKey 可选配对键。',
      modelHash: '可选模型/策略产物内容哈希（≤128，字母数字开头，允许 . _ : / + -），用于复现而非仅版本字符串。',
      dataSource: '可选数据来源：real_robot/simulation/teleoperation/human_video/synthetic/other。',
      simHarnessVersion: '可选仿真 harness 版本；simSeed 可选仿真 seed（0–2147483647 或 ≤128 字符串）；仿真样本可复现判定需要两者。',
      failureLayer: `可选。${failureLayerHint}`,
      recoveryCount: '可选恢复次数 0–100；attempts 可选尝试次数 1–100。',
      traceId: '可选关联 traceId；spanId 可选 spanId。',
      params: '可选契约级标量参数表（≤24 项，值为字符串≤200/有限数/布尔）；不接受自由文本或原始载荷。',
      layerLatencyMs: '可选分层耗时（毫秒，0–600000）：{task?, policy?, control?}，只接受数值。',
      crossLayerEvents: '可选跨层事件计数：{replans?, takeovers?, safetyStops?}，各 0–100000 的整数。',
      assetRefs: '可选资产引用数组（≤32 项）：{assetId, kind:raw_frame|video|rosbag|pointcloud|log|trajectory|other, sha256?}。',
    },
  },
  [`GET ${ROBOT_EPISODE_API}/episodes/:episodeId`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '读取单条 Episode 回执及人工确认后的失败归因。',
  },
  [`POST ${ROBOT_EPISODE_API}/episodes/:episodeId/classification`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '人工确认一条失败 Episode 的失败类型与归因域；只能确认一次，不覆盖既有标签，不自动重试或处置。',
    body: {
      expectedRevision: '必填台账修订号，来自列表或详情响应。',
      failureType: `必填。${failureTypeHint}`,
      failureDomain: '可选归因域覆盖：model_decision/perception_input/hardware_link/deployment_perf/interface_contract/environment/unknown；省略按失败类型默认映射。',
      failureLayer: `可选控制层覆盖。${failureLayerHint}`,
    },
  },
  [`GET ${ROBOT_EPISODE_API}/summary`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '汇总 Episode 成功率、失败类型与失败层分布、恢复次数、延迟分位、分层耗时、跨层事件、闭环转化漏斗及同场景 sim/real 对照；无样本时明确返回空值。',
    query: {
      skillId: '可选只看某技能。',
      environment: '可选只看 sim 或 real。',
    },
  },
  [`GET ${ROBOT_EPISODE_API}/snapshots`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '列出已冻结的不可变 Episode 数据集快照元数据（内容哈希、源修订号、条数与创建时间）。',
  },
  [`POST ${ROBOT_EPISODE_API}/snapshots`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '按显式 episodeIds 或过滤条件冻结当前 Episode 为不可变快照，写入独立内容寻址文件；同 snapshotId 同请求幂等，不同请求冲突。',
    body: {
      snapshotId: '必填快照幂等键，1–128 字符。',
      name: '必填快照名称，≤200 字符。',
      description: '可选说明，≤1000 字符。',
      episodeIds: '可选显式 Episode ID 数组（1–2000，不可重复）；与 filter 二选一。',
      filter: '可选过滤条件（与 episodeIds 二选一，至少命中 1 条）：{status?, failureType?, failureLayer?, skillId?, environment?, scenarioKey?, robotId?, policyVersion?, confirmedOnly?, reproducibleOnly?}。',
    },
  },
  [`GET ${ROBOT_EPISODE_API}/snapshots/:snapshotId`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '读取一个冻结快照的完整内容（含冻结的 Episode 记录），校验内容哈希；不可修改或删除。',
  },
  [`GET ${ROBOT_EPISODE_API}/benchmarks`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '列出 Benchmark 定义及其最新一次回归门禁运行摘要。',
  },
  [`POST ${ROBOT_EPISODE_API}/benchmarks`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '基于冻结快照创建 Benchmark 定义（固定基线策略与门禁阈值）；同 benchmarkId 同内容幂等，不同内容冲突。',
    body: {
      benchmarkId: '必填 Benchmark 幂等键，1–128 字符。',
      name: '必填展示名，≤200 字符。',
      description: '可选说明，≤1000 字符。',
      snapshotId: '必填已冻结快照 ID。',
      baselinePolicyVersion: '必填基线策略/模型版本。',
      thresholds: '可选门禁阈值：{minSuccessRateDelta?: -1..1(默认-0.05), maxP95LatencyDeltaMs?: 0..600000, maxAvgRecoveryDelta?: 0..100, failOnNewFailureType?: boolean(默认true), requireSameScenarioCoverage?: boolean(默认true), minSamplesPerPolicy?: 1..1000(默认1)}。',
    },
  },
  [`GET ${ROBOT_EPISODE_API}/benchmarks/:benchmarkId/runs`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '列出一个 Benchmark 的回归门禁运行记录（不可变，含基线/候选指标、差值与门禁原因）。',
  },
  [`POST ${ROBOT_EPISODE_API}/benchmarks/:benchmarkId/runs`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '在冻结快照上对照基线策略与候选策略，输出成功率、失败模式、恢复次数、延迟差值与门禁判定（pass/fail/insufficient_data）；不执行策略或调度评测。',
    body: {
      runId: '可选幂等键，1–128 字符；省略自动生成。',
      candidatePolicyVersion: '必填候选策略/模型版本。',
    },
  },
  [`GET ${ROBOT_EPISODE_API}/episodes/:episodeId/lineage`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '查询单条 Episode 的双向血缘：进入哪些冻结快照、关联哪些 Benchmark 与门禁运行，以及关联的感知诊断回执。',
  },
  [`POST ${ROBOT_EPISODE_API}/perception-diagnoses`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '写入一条感知诊断回执（如视觉工坊 AI 调试），映射到闭合失败分类；同 diagnosisId 同内容幂等，不同内容冲突；不接受原始帧。',
    body: {
      diagnosisId: '必填幂等键，1–128 字符。',
      source: '必填来源：vision_workshop 或 other。',
      verdict: '必填结论：healthy/perception_degraded/occlusion/inconclusive；后两者映射为对应 failureType 与 perception_input 域。',
      experimentId: '可选视觉工坊实验 ID；runId 可选调试运行 ID。',
      episodeId: '可选关联 Episode ID；robotId 可选机器人标识。',
      frameId: '可选诊断帧 ID；frameHash 可选帧 SHA-256（64 位十六进制）。',
      model: '可选诊断模型名称，≤200 字符。',
      qualityFlags: '可选质量标记数组：overexposed/underexposed/color_cast/noise/defocus/occlusion/low_contrast/motion_blur。',
      failurePhase: '可选失败阶段：snapshot/capture/model/apply/restore。',
      metrics: '可选标量指标表（≤24 项）：值为字符串≤200/有限数/布尔。',
      adjustments: '可选调整轮次 0–100；goalSatisfied 可选是否达成目标。',
      startedAt: '可选开始时间；endedAt 可选结束时间（ISO，不早于开始时间）。',
      evidenceRefs: '可选资产引用数组（≤32 项）：{assetId, kind, sha256?}。',
    },
  },
  [`GET ${ROBOT_EPISODE_API}/perception-diagnoses`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '按来源、结论、实验、运行或关联 Episode 列出感知诊断回执，最近接收优先。',
    query: {
      source: '可选 vision_workshop 或 other。',
      verdict: '可选 healthy/perception_degraded/occlusion/inconclusive。',
      experimentId: '可选实验 ID。',
      runId: '可选运行 ID。',
      episodeId: '可选关联 Episode ID。',
      limit: '可选返回条数，1–200，默认 100。',
    },
  },
  [`GET ${ROBOT_EPISODE_API}/perception-diagnoses/:diagnosisId`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '读取单条感知诊断回执。',
  },
  [`GET ${ROBOT_EPISODE_API}/export`]: {
    group: '机器人执行',
    tenantAccessible: false,
    description: '导出可移植账本包（技能、Episode、快照内容、Benchmark、门禁运行、感知诊断及清单哈希），用于对象存储归档或 PostgreSQL 投影；sinceRevision=0 为全量，否则仅返回该修订号之后的增量。',
    query: {
      sinceRevision: '可选上次导出返回的修订号（≥0，默认 0 表示全量）。',
    },
  },
};
