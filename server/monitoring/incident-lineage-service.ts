/**
 * 事故证据血缘的读取编排（I/O）：事故行（含对象身份与租户归属校验）→ 最近的证据快照 →
 * 跨信号关联 → 留痕链（读取 + 校验）。图本身由 incident-lineage.ts 纯构建；这里只负责取数、
 * 租户隔离与降级声明，不新增任何表——血缘全部来自既有数据与留痕链。
 *
 * 租户隔离与事故域其他读面同一口径：租户身份（组员 / 探针 token）恒为本租户，管理员可用
 * ?tenant= 切视角；作用域内读不到这次发生就当事故不存在（返回 null，由路由回 incident_not_found，
 * 不泄露存在性）。
 */
import { getOpsIncident, getOpsIncidentOccurrence, tenantScopeFromAlertKey } from './observability-store.js';
import { getOpsObservabilityPool, type OpsObservabilityPool } from './ops-observability-pool.js';
import { listAlertEvidenceSnapshots } from './studio-alert-evidence-store.js';
import { findLoopTrailStreams, loopTrailStream, readLoopTrail, verifyLoopTrail } from './loop-trail-store.js';
import {
  buildIncidentLineage,
  summarizeTrailVerification,
  type EvidenceCoverage,
  type LineageEdge,
  type LineageNode,
  type LineageOccurrenceInput,
  type LineageRef,
  type LineageTrailInput,
  type TrailVerification,
} from './incident-lineage.js';
import type { CorrelatedIncident, IncidentCorrelation } from './incident-correlate.js';

export const LINEAGE_SNAPSHOTS_MAX = 50;
/** 单条流读进图的留痕记录上限；校验（verifyLoopTrail）仍按存储自己的读取上限覆盖整条流。 */
const LINEAGE_TRAIL_RECORDS_MAX = 500;
const LINEAGE_TRAIL_STREAMS_MAX = 8;

export interface IncidentLineageOptions {
  /** 租户作用域：租户身份恒为本租户；管理员的 ?tenant= 视角可为空（全局）。非空时事故必须属于该租户。 */
  tenantScope: string | null;
  /** 请求方是租户身份（组员 / 探针 token）：跨信号关联只取租户自有来源，留痕只认租户名下的流。 */
  tenantIdentity: boolean;
  /** 最近证据快照份数（1–50）。 */
  snapshots: number;
  /**
   * 指定某次发生（已归档或当前）的开始时间，精确到毫秒的 ISO 时间；给出时一并纳入图。
   * 存储只按开始时间逐次暴露已归档的发生（getOpsIncidentOccurrence），没有清单接口。
   */
  openedAt?: string | null;
  nowMs?: number;
}

export interface IncidentLineagePayload {
  subject: LineageRef<'incident'>;
  coverage: EvidenceCoverage;
  nodes: LineageNode[];
  edges: LineageEdge[];
  verification: { trail: TrailVerification | null; warnings: string[] };
  generatedAt: string;
}

/** 跨信号关联由路由层注入（与 correlate 接口同一实现）；tenantId 非空表示只取该租户自有的来源。 */
export type IncidentLineageCorrelator = (
  incident: CorrelatedIncident,
  options: { tenantId: string | null },
) => Promise<IncidentCorrelation>;

type IncidentOccurrence = NonNullable<Awaited<ReturnType<typeof getOpsIncidentOccurrence>>>;

function iso(value: unknown): string | null {
  const ms = Date.parse(String(value ?? ''));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * 读一次发生（同一条查询带租户归属过滤）。键或时间不符合查询形状时按「读不到」处理；
 * 数据库错误照常上抛，由路由回 503——不把存储故障伪装成事故不存在。
 */
async function readOccurrence(alertKey: string, openedAt: string, tenantScope: string | null): Promise<IncidentOccurrence | null> {
  try {
    return await getOpsIncidentOccurrence(alertKey, openedAt, tenantScope, null);
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    if (reason === 'invalid_incident_key' || reason === 'invalid_incident_occurrence') return null;
    throw error;
  }
}

/** 读留痕链：管理员读稳定流名 incident:<alertKey> 并按主体反查补充；租户身份只认租户名下的流。 */
async function readTrail(
  pool: OpsObservabilityPool,
  alertKey: string,
  options: IncidentLineageOptions,
): Promise<{ trail: LineageTrailInput[]; available: boolean }> {
  try {
    const streams = new Set<string>();
    if (!options.tenantIdentity) {
      try {
        streams.add(loopTrailStream('incident', alertKey));
      } catch {
        // 键不符合流标识形状时只靠主体反查。
      }
    }
    const found = await findLoopTrailStreams(pool, {
      kind: 'incident',
      key: alertKey,
      tenantId: options.tenantIdentity && options.tenantScope ? options.tenantScope : undefined,
    });
    for (const stream of found) streams.add(stream);
    const trail: LineageTrailInput[] = [];
    for (const stream of [...streams].sort().slice(0, LINEAGE_TRAIL_STREAMS_MAX)) {
      const [records, verification] = await Promise.all([
        readLoopTrail(pool, stream, LINEAGE_TRAIL_RECORDS_MAX),
        verifyLoopTrail(pool, stream),
      ]);
      if (records.length) trail.push({ stream, records, verification });
    }
    return { trail, available: true };
  } catch {
    return { trail: [], available: false };
  }
}

/**
 * 读取并构建一次事故的证据血缘；事故不存在（或在给定租户作用域内不可见）时返回 null。
 * 留痕不可读不阻断血缘：verification.trail 为 null 并带 trail_unavailable 警示。
 */
export async function loadIncidentLineage(
  alertKey: string,
  options: IncidentLineageOptions,
  deps: { correlate: IncidentLineageCorrelator },
): Promise<IncidentLineagePayload | null> {
  const base = await getOpsIncident(alertKey);
  if (!base) return null;
  // 对象身份在事故行的完整映射上（mapIncidentRow.objectId）：按当前这次发生的开始时间取回，
  // 同一条查询带租户过滤——租户作用域下读不到即视为不存在。
  const openedAt = iso(base.firstSeenAt);
  const occurrence = openedAt ? await readOccurrence(alertKey, openedAt, options.tenantScope) : null;
  if (options.tenantScope && !occurrence) return null;
  // 调用方点名的那次发生同样要在作用域内读得到；与当前这次相同则不重复。
  const requested = options.openedAt ? await readOccurrence(alertKey, options.openedAt, options.tenantScope) : null;
  if (options.openedAt && !requested) return null;
  const occurrences: LineageOccurrenceInput[] = [];
  for (const item of [occurrence, requested]) {
    if (!item || occurrences.some((known) => known.openedAt === item.incident.firstSeenAt)) continue;
    occurrences.push({
      openedAt: item.incident.firstSeenAt ?? '',
      resolvedAt: item.incident.resolvedAt,
      current: item.current,
      status: item.incident.status,
      severity: item.incident.severity,
      objectId: item.incident.objectId,
    });
  }
  const tenantId = options.tenantScope ?? tenantScopeFromAlertKey(alertKey);
  const incident: CorrelatedIncident = { ...base, objectId: occurrence?.incident.objectId ?? null };

  const pool = await getOpsObservabilityPool();
  const [correlation, snapshots, trail] = await Promise.all([
    deps.correlate(incident, { tenantId: options.tenantIdentity ? tenantId : null }),
    listAlertEvidenceSnapshots(pool, alertKey, tenantId, options.snapshots),
    readTrail(pool, alertKey, options),
  ]);
  const lineage = buildIncidentLineage({
    incident: { ...incident, tenantId },
    occurrences,
    snapshots,
    correlation: { ...correlation, objectId: incident.objectId ?? null },
    trail: trail.trail,
  });
  return {
    subject: lineage.subject,
    coverage: lineage.coverage,
    nodes: lineage.nodes,
    edges: lineage.edges,
    verification: {
      trail: trail.available ? summarizeTrailVerification(trail.trail, lineage.nodes) : null,
      warnings: trail.available ? [] : ['trail_unavailable'],
    },
    generatedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
  };
}
