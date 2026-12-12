/**
 * 事故证据血缘（纯构建，无 I/O）：把一次事故的「规则 → 对象 → 证据快照 → 证据来源」、
 * 跨信号关联与「处置留痕链」拼成一张图。存储读取在 incident-lineage-service.ts 与路由层完成。
 *
 * 统一引用（LineageRef）：图里每个节点都用同一套 { kind, id, system?, label? } 说话——
 * 不管底下的标识来自事故表、证据快照、OTLP 指标、日志、设备注册表还是留痕链。外部系统各自的
 * 字符串前缀（`metric:…`、`log:<ts>:<service>`、`device:<id>`）在这里落成按 kind 可解析的引用；
 * 引用相等只看 kind + id，system 说明这个 id 在哪个存储里可以回查。
 *
 * 节点只在该标识真实存在时才产生：trace / run / session 这类引用已在词表里，但证据快照与留痕
 * 都不带可核验的标识（运行链路走受治理保护的不透明 locator），所以当前输入不产生这类节点。
 *
 * 如实声明：血缘只陈述「读到了什么」。证据快照是空壳（只有计数）时，节点与 coverage 直接标成
 * counts_only，不拿计数冒充可下钻的来源；留痕校验只证明读到的记录自写入后未被改动。
 */
import type { CorrelationEvidence, CorrelationScope } from './incident-correlate.js';
import {
  evidenceDigest,
  verifyTrailChain,
  type TrailVerifyFailure,
  type TrailVerifyResult,
} from './loop-trail-chain.js';

// —— 统一引用 ——

/** 引用种类：覆盖事故域、证据域与各外部系统的身份；节点只在该标识真实存在时才产生，不编造 id。 */
export const LINEAGE_KINDS = [
  'incident', 'occurrence', 'rule', 'object', 'tenant', 'evidence',
  'event', 'group', 'metric', 'route', 'log', 'device',
  'trace', 'run', 'session', 'account', 'trail_record',
] as const;
export type LineageKind = (typeof LINEAGE_KINDS)[number];

export interface LineageRef<K extends LineageKind = LineageKind> {
  kind: K;
  /** 该种类内的标识：事故 = alert_key，证据 = `<alertKey>@<occurredAt>`，事件 = eventId，留痕 = `<stream>#<seq>`…… */
  id: string;
  /** 产生该标识、可回查它的存储或系统（如 studio_alert_incidents、studio_ops_events）。 */
  system?: string;
  /** 可读名称；不参与引用相等。 */
  label?: string;
}

/** 引用的规范字符串形式 `<kind>:<id>`，用于把边接到节点上。 */
export function lineageRefKey(ref: Pick<LineageRef, 'kind' | 'id'>): string {
  return `${ref.kind}:${ref.id}`;
}

/** 各类引用默认所属的存储；指标来源沿用快照自带的 source（prometheus / otlp-metrics / ops-events…）。 */
export const LINEAGE_SYSTEMS = {
  incident: 'studio_alert_incidents',
  occurrence: 'studio_alert_incident_occurrences',
  rule: 'alert-config',
  object: 'studio_obs_object_registry',
  tenant: 'studio_obs_tenants',
  evidence: 'studio_alert_evidence_snapshots',
  events: 'studio_ops_events',
  tenantEvents: 'studio_ops_events_tenant',
  routes: 'gateway-audit',
  trail: 'studio_alert_loop_trail',
  anomalyMetric: 'studio_observability_metric_series',
  log: 'studio_observability_logs',
  device: 'studio_devices',
} as const;

/** 事件样本按租户落在两张表（与 studio-alert-evidence.ts alertEvidenceEventSource 同口径）。 */
function eventSystem(tenantId: string | null): string {
  return tenantId && tenantId !== 'platform' ? LINEAGE_SYSTEMS.tenantEvents : LINEAGE_SYSTEMS.events;
}

// —— 关系 ——

/**
 * occurrence_of：X 是 Y 的一次发生（发生批次 → 事故）。
 * evidence_of：X 是 Y 的证据（证据快照 / 关联信号 / 留痕记录 → 事故或某次发生）。
 * derived_from：X 由 Y 得出（事故 → 规则；证据快照 → 证据来源；留痕记录 → 它引用的证据快照）。
 * scoped_to：X 归属于 Y（事故 / 发生 / 对象作用域信号 → 对象或租户）。
 * transition_of：X 在 Y 之后发生（留痕按哈希顺序相接；后一次发生接在前一次之后）。
 */
export const LINEAGE_RELATIONS = ['occurrence_of', 'evidence_of', 'derived_from', 'scoped_to', 'transition_of'] as const;
export type LineageRelation = (typeof LINEAGE_RELATIONS)[number];

export interface LineageEdge {
  from: LineageRef;
  relation: LineageRelation;
  to: LineageRef;
  /** 这条边代表的底层记录数（分组的失败数、路由的请求数、指标快照的点数）；单条记录省略。 */
  count?: number;
}

// —— 节点上承载的事实（按 ref.kind 取用） ——

export interface IncidentFacts {
  title: string;
  severity: string;
  status: string;
  firstSeenAt: string;
  lastSeenAt: string | null;
  resolvedAt: string | null;
  objectId: string | null;
  tenantId: string | null;
}

export interface OccurrenceFacts {
  openedAt: string;
  resolvedAt: string | null;
  current: boolean;
  status: string;
  severity: string;
  objectId: string | null;
}

/** drillable = 带样本、分组或指标快照，能下钻到来源；counts_only = 空壳，只有计数。 */
export type EvidenceClassification = 'drillable' | 'counts_only';

export interface EvidenceFacts {
  /** evidenceDigest(evidence)：读取内容的规范化 JSON 的 sha256；留痕记录用同一指纹引用证据。 */
  hash: string;
  occurredAt: string;
  capturedAt: string | null;
  classification: EvidenceClassification;
  source: 'evaluation' | 'historical-reconstruction' | null;
  window: { start: string | null; end: string | null };
  counts: { events: number; runs: number; samples: number; groups: number; sources: number };
}

export interface TrailFacts {
  stream: string;
  seq: number;
  hash: string;
  prevHash: string;
  at: string;
  action: string;
  actor: { type: string; ref: string };
  detail: string | null;
  /** 该记录引用的证据内容哈希（TrailEvidenceRef.hash）；没有则 null。 */
  evidenceHash: string | null;
}

export interface CorrelationFacts {
  /** 跨信号关联的原始类别：metric-anomaly / log-error / device-offline */
  kind: string;
  scope: CorrelationScope;
  window: { fromMs: number; toMs: number };
}

export interface LineageNode {
  ref: LineageRef;
  /** 该节点代表的事实发生时间（ISO 8601）；没有单一时间点的节点省略。 */
  at?: string;
  incident?: IncidentFacts;
  occurrence?: OccurrenceFacts;
  evidence?: EvidenceFacts;
  trail?: TrailFacts;
  correlation?: CorrelationFacts;
}

export interface EvidenceCoverage {
  /** 读到的证据快照份数。 */
  snapshots: number;
  /** 可下钻的份数（带样本、分组或指标快照）。 */
  drillable: number;
  /** 空壳份数（只有计数，没有任何可下钻的来源）。 */
  countsOnly: number;
  /** 给人看的一句话结论。 */
  summary: string;
}

// —— 取值小工具：快照 JSON 来自历史行，形状不保证 ——

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 取数组里的对象行；非对象条目（null、数字、嵌套数组）不是一条记录，直接丢弃。 */
function rows(value: unknown, limit: number): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, limit).flatMap((item) => (item && typeof item === 'object' && !Array.isArray(item) ? [item as Record<string, unknown>] : []));
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
}

function count(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(parsed))) : 0;
}

function iso(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

interface GroupDimensions {
  module: string;
  accountId: string;
  appVersion: string;
  clientType: string;
}

function dimensions(row: Record<string, unknown>): GroupDimensions {
  return {
    module: text(row.module, 160) || 'unknown',
    accountId: text(row.accountId, 160),
    appVersion: text(row.appVersion, 64),
    clientType: text(row.clientType, 32),
  };
}

/** 分组的身份就是它的维度组合；用规范化 JSON 数组表示，不用分隔符拼接，避免维度值里含分隔符时撞键。 */
function groupKey(dims: GroupDimensions): string {
  return JSON.stringify([dims.module, dims.accountId, dims.appVersion, dims.clientType]);
}

function groupLabel(prefix: string, dims: GroupDimensions, tail: string): string {
  const parts = [dims.accountId && `账号 ${dims.accountId}`, dims.appVersion && `版本 ${dims.appVersion}`, dims.clientType].filter(Boolean);
  return `${prefix} · 模块 ${dims.module}${parts.length ? ` · ${parts.join(' · ')}` : ''} · ${tail}`;
}

// —— 证据来源 ——

export interface EvidenceSource {
  ref: LineageRef;
  label: string;
  /** 该来源代表的底层记录数：事件 1、分组 = 失败数、路由 = 请求总数、指标 = 快照点数。 */
  count: number;
  /** 单条事件的发生时间；聚合类来源省略。 */
  at?: string;
  /** 这条来源所属的账号（样本或分组的 accountId）；没有账号维度则省略。 */
  accountId?: string;
}

/**
 * 从一份证据快照推导可回查的来源：samples → 事件引用（eventId，带工具/模块名）；groups → 带计数的分组引用；
 * metricSnapshot → 指标引用（指标名 + 数据来源）；gatewayTraffic → 网关路由引用。
 * 不编造 id：没有 eventId 的样本归入它所在维度的分组来源——该分组已列出时沿用其失败数，
 * 否则新建一个按「无事件标识的样本数」计的分组来源。
 */
export function evidenceSources(evidence: unknown, options: { tenantId?: string | null } = {}): EvidenceSource[] {
  const raw = record(evidence);
  const system = eventSystem(options.tenantId ?? null);
  const sources: EvidenceSource[] = [];
  const groups = new Set<string>();
  const anonymous = new Map<string, { dims: GroupDimensions; total: number }>();

  for (const group of rows(raw.groups, 8)) {
    const dims = dimensions(group);
    const key = groupKey(dims);
    if (groups.has(key)) continue;
    groups.add(key);
    sources.push({
      ref: { kind: 'group', id: key, system },
      label: groupLabel('分组', dims, `失败 ${count(group.failureCount)} 次 / ${count(group.runCount)} 个 run`),
      count: count(group.failureCount),
      ...(dims.accountId ? { accountId: dims.accountId } : {}),
    });
  }

  for (const sample of rows(raw.samples, 20)) {
    const dims = dimensions(sample);
    const eventId = text(sample.eventId, 160);
    const tool = text(sample.toolName, 160);
    const category = text(sample.failureCategory, 80);
    const occurredAt = iso(sample.occurredAt);
    if (eventId) {
      sources.push({
        ref: { kind: 'event', id: eventId, system },
        label: `事件 · ${tool || dims.module}${tool ? ` · 模块 ${dims.module}` : ''}${category ? ` · ${category}` : ''}`,
        count: 1,
        ...(occurredAt ? { at: occurredAt } : {}),
        ...(dims.accountId ? { accountId: dims.accountId } : {}),
      });
      continue;
    }
    const key = groupKey(dims);
    if (!groups.has(key)) {
      const known = anonymous.get(key);
      anonymous.set(key, { dims, total: (known?.total ?? 0) + 1 });
    }
  }
  for (const [key, { dims, total }] of anonymous) {
    sources.push({
      ref: { kind: 'group', id: key, system },
      label: groupLabel('分组', dims, `无事件标识的失败样本 ${total} 条`),
      count: total,
      ...(dims.accountId ? { accountId: dims.accountId } : {}),
    });
  }

  const metric = record(raw.metricSnapshot);
  if (Object.keys(metric).length) {
    const name = text(metric.metric, 160) || text(metric.title, 80);
    const source = text(metric.source, 32);
    const series = text(metric.seriesLabel, 80);
    const points = rows(metric.points, 48).length;
    if (name) {
      sources.push({
        ref: { kind: 'metric', id: name, ...(source ? { system: source } : {}) },
        label: `指标 ${text(metric.title, 80) || name}${series && series !== name ? ` · 序列 ${series}` : ''} · ${source || '未知来源'} · ${points} 点`,
        count: points,
      });
    }
  }

  for (const route of rows(record(raw.gatewayTraffic).routes, 8)) {
    const path = text(route.route, 120);
    if (!path) continue;
    const total = count(route.total);
    sources.push({
      ref: { kind: 'route', id: path, system: LINEAGE_SYSTEMS.routes },
      label: `网关路由 ${path} · 请求 ${total} / 失败 ${count(route.failed)}`,
      count: total,
    });
  }
  return sources;
}

/** 可下钻 = 有样本、分组或指标快照；否则是只有计数的空壳（与生产统计口径一致）。 */
export function classifyEvidence(evidence: unknown): EvidenceClassification {
  const raw = record(evidence);
  const hasSamples = Array.isArray(raw.samples) && raw.samples.length > 0;
  const hasGroups = Array.isArray(raw.groups) && raw.groups.length > 0;
  const hasMetric = raw.metricSnapshot != null && typeof raw.metricSnapshot === 'object' && !Array.isArray(raw.metricSnapshot);
  return hasSamples || hasGroups || hasMetric ? 'drillable' : 'counts_only';
}

// —— 图 ——

class LineageGraph {
  readonly nodes: LineageNode[] = [];
  readonly edges: LineageEdge[] = [];
  private readonly nodeIndex = new Map<string, LineageNode>();
  private readonly edgeIndex = new Set<string>();

  /** 同一 kind:id 只保留首次出现的节点（标签与 system 取首次出现），后到的事实只补空位。 */
  add(node: LineageNode): LineageRef {
    const key = lineageRefKey(node.ref);
    const existing = this.nodeIndex.get(key);
    if (existing) {
      if (existing.at === undefined && node.at !== undefined) existing.at = node.at;
      if (existing.correlation === undefined && node.correlation) existing.correlation = node.correlation;
      return existing.ref;
    }
    this.nodeIndex.set(key, node);
    this.nodes.push(node);
    return node.ref;
  }

  edge(from: LineageRef, relation: LineageRelation, to: LineageRef, countValue?: number): void {
    const key = `${lineageRefKey(from)}|${relation}|${lineageRefKey(to)}`;
    if (this.edgeIndex.has(key)) return;
    this.edgeIndex.add(key);
    this.edges.push({
      from: { kind: from.kind, id: from.id },
      relation,
      to: { kind: to.kind, id: to.id },
      ...(countValue === undefined ? {} : { count: countValue }),
    });
  }
}

/** 跨信号关联条目（ref/kind/label）→ 统一引用；类别不在已知范围内时不产生节点。 */
const CORRELATED_SIGNALS: Record<string, { kind: LineageKind; system: string }> = {
  'metric-anomaly': { kind: 'metric', system: LINEAGE_SYSTEMS.anomalyMetric },
  'log-error': { kind: 'log', system: LINEAGE_SYSTEMS.log },
  'device-offline': { kind: 'device', system: LINEAGE_SYSTEMS.device },
};

/** 去掉外部系统自己的前缀（`metric:` / `log:` / `device:`），留下该种类内的标识。 */
export function correlatedSignalRef(item: CorrelationEvidence): LineageRef | null {
  const target = CORRELATED_SIGNALS[item.kind];
  if (!target) return null;
  const separator = item.ref.indexOf(':');
  const id = text(separator > 0 ? item.ref.slice(separator + 1) : item.ref, 240);
  if (!id) return null;
  return { kind: target.kind, id, system: target.system, label: item.label };
}

// —— 输入 / 输出 ——

export interface LineageIncidentInput {
  alertKey: string;
  title?: string;
  severity?: string;
  status?: string;
  firstSeenAt: string;
  lastSeenAt?: string | null;
  resolvedAt?: string | null;
  /** 事故所属监控对象；没有对象身份的事故不产生 object 节点。 */
  objectId?: string | null;
  tenantId?: string | null;
}

export interface LineageOccurrenceInput {
  /** 这次发生的开始时间（事故行的 first_seen_at）。 */
  openedAt: string;
  resolvedAt?: string | null;
  current?: boolean;
  status?: string;
  severity?: string;
  objectId?: string | null;
}

export interface LineageSnapshotInput {
  occurredAt: string;
  evidence: unknown;
}

export interface LineageTrailInput {
  stream: string;
  /** readLoopTrail 读回的记录（TrailRecord）；形状不合法的记录不进图，由 verification 指出。 */
  records: readonly unknown[];
  /** verifyLoopTrail 的结果；缺省按 records 就地校验。 */
  verification?: TrailVerifyResult;
}

export interface IncidentLineageInput {
  incident: LineageIncidentInput;
  /** 当前与已归档的发生批次；给出时证据快照按时间落到各自的那次发生上。 */
  occurrences?: readonly LineageOccurrenceInput[];
  snapshots?: readonly LineageSnapshotInput[];
  correlation?: {
    window: { fromMs: number; toMs: number };
    evidence: readonly CorrelationEvidence[];
    /** 关联时使用的事故对象；对象作用域条目的 scoped_to 边指向它。 */
    objectId?: string | null;
  } | null;
  trail?: readonly LineageTrailInput[] | null;
}

export interface IncidentLineage {
  subject: LineageRef<'incident'>;
  nodes: LineageNode[];
  edges: LineageEdge[];
  coverage: EvidenceCoverage;
}

function coverageSummary(coverage: Pick<EvidenceCoverage, 'snapshots' | 'drillable' | 'countsOnly'>): string {
  if (!coverage.snapshots) return '没有读到证据快照：这次事故当前无法下钻到任何证据来源。';
  if (!coverage.drillable) return `${coverage.countsOnly} 份证据快照都只有计数（空壳），没有可下钻的证据来源。`;
  if (!coverage.countsOnly) return `${coverage.drillable} 份证据快照都可下钻到证据来源。`;
  return `${coverage.snapshots} 份证据快照：${coverage.drillable} 份可下钻，${coverage.countsOnly} 份只有计数（空壳）。`;
}

export function buildIncidentLineage(input: IncidentLineageInput): IncidentLineage {
  const incident = input.incident;
  const alertKey = text(incident.alertKey, 160);
  const tenantId = text(incident.tenantId, 160);
  const firstSeenAt = iso(incident.firstSeenAt) ?? '';
  const graph = new LineageGraph();
  const objectRef = (objectId: unknown): LineageRef | null => {
    const id = text(objectId, 200);
    if (!id) return null;
    return graph.add({ ref: { kind: 'object', id, system: LINEAGE_SYSTEMS.object, label: id } });
  };

  // 事故（主体）
  const subject: LineageRef<'incident'> = {
    kind: 'incident', id: alertKey, system: LINEAGE_SYSTEMS.incident, label: text(incident.title, 160) || alertKey,
  };
  const incidentRef = graph.add({
    ref: subject,
    ...(firstSeenAt ? { at: firstSeenAt } : {}),
    incident: {
      title: subject.label ?? alertKey,
      severity: text(incident.severity, 32),
      status: text(incident.status, 32),
      firstSeenAt,
      lastSeenAt: iso(incident.lastSeenAt),
      resolvedAt: iso(incident.resolvedAt),
      objectId: text(incident.objectId, 200) || null,
      tenantId: tenantId || null,
    },
  });

  // 规则：租户命名空间键 t.<tenantId>.<rule> 的规则部分才是规则键（与 resolveAlertMonitoringTarget 同口径）。
  const ruleKey = text(alertKey.replace(/^t\.[^.]+\./, ''), 160);
  if (ruleKey) {
    graph.add({ ref: { kind: 'rule', id: ruleKey, system: LINEAGE_SYSTEMS.rule, label: `规则 ${ruleKey}` } });
    graph.edge(incidentRef, 'derived_from', { kind: 'rule', id: ruleKey });
  }

  // 发生批次：按开始时间升序；后一次发生接在前一次之后（事故重开时旧行归档）。
  const occurrences = (input.occurrences ?? [])
    .map((occurrence) => ({ occurrence, openedAt: iso(occurrence.openedAt) }))
    .filter((item): item is { occurrence: LineageOccurrenceInput; openedAt: string } => item.openedAt !== null)
    .sort((left, right) => Date.parse(left.openedAt) - Date.parse(right.openedAt));
  const occurrenceNodes: Array<{ ref: LineageRef; openedAt: string; resolvedAt: string | null }> = [];
  occurrences.forEach(({ occurrence, openedAt }, index) => {
    const resolvedAt = iso(occurrence.resolvedAt);
    const current = occurrence.current ?? index === occurrences.length - 1;
    const ref = graph.add({
      ref: {
        kind: 'occurrence', id: `${alertKey}@${openedAt}`, system: LINEAGE_SYSTEMS.occurrence,
        label: `${current ? '当前发生' : '已归档发生'} · ${openedAt} → ${resolvedAt ?? (current ? '进行中' : '—')}`,
      },
      at: openedAt,
      occurrence: {
        openedAt,
        resolvedAt,
        current,
        status: text(occurrence.status, 32) || text(incident.status, 32),
        severity: text(occurrence.severity, 32) || text(incident.severity, 32),
        objectId: text(occurrence.objectId, 200) || null,
      },
    });
    graph.edge(ref, 'occurrence_of', incidentRef);
    const object = objectRef(occurrence.objectId);
    if (object) graph.edge(ref, 'scoped_to', object);
    if (index > 0) graph.edge(ref, 'transition_of', occurrenceNodes[index - 1]!.ref);
    occurrenceNodes.push({ ref, openedAt, resolvedAt });
  });

  const incidentObject = objectRef(incident.objectId);
  if (incidentObject) graph.edge(incidentRef, 'scoped_to', incidentObject);
  if (tenantId) {
    graph.add({
      ref: { kind: 'tenant', id: tenantId, system: LINEAGE_SYSTEMS.tenant, label: tenantId === 'platform' ? '平台' : `租户 ${tenantId}` },
    });
    graph.edge(incidentRef, 'scoped_to', { kind: 'tenant', id: tenantId });
  }

  /** 证据快照属于哪次发生：开始时间不晚于快照、且那次发生尚未结束（或恰在结束时刻）；都对不上时挂在事故本身。 */
  const occurrenceTarget = (atMs: number): LineageRef => {
    let target: LineageRef | null = null;
    for (const node of occurrenceNodes) {
      const openedMs = Date.parse(node.openedAt);
      const resolvedMs = node.resolvedAt ? Date.parse(node.resolvedAt) : null;
      if (openedMs <= atMs && (resolvedMs === null || atMs <= resolvedMs)) target = node.ref;
    }
    return target ?? incidentRef;
  };

  // 证据快照与来源：哈希按读取到的内容重算（evidenceDigest），空壳直接标 counts_only。
  const coverage = { snapshots: 0, drillable: 0, countsOnly: 0 };
  const evidenceByHash = new Map<string, LineageRef[]>();
  for (const snapshot of input.snapshots ?? []) {
    const raw = record(snapshot.evidence);
    const classification = classifyEvidence(raw);
    const hash = evidenceDigest(snapshot.evidence);
    const occurredAt = iso(snapshot.occurredAt) ?? '';
    const samples = rows(raw.samples, 20).length;
    const groups = rows(raw.groups, 8).length;
    const hasMetric = Object.keys(record(raw.metricSnapshot)).length > 0;
    const routes = rows(record(raw.gatewayTraffic).routes, 8).length;
    const sources = evidenceSources(raw, { tenantId: tenantId || null });
    const snapshotSource = raw.source === 'evaluation' || raw.source === 'historical-reconstruction' ? raw.source : null;
    const ref = graph.add({
      ref: {
        kind: 'evidence', id: `${alertKey}@${occurredAt}`, system: LINEAGE_SYSTEMS.evidence,
        label: [
          '证据快照',
          classification === 'drillable'
            ? `可下钻（样本 ${samples}、分组 ${groups}${hasMetric ? '、指标快照' : ''}${routes ? `、网关路由 ${routes}` : ''}）`
            : `仅计数（事件 ${count(raw.eventCount)} / run ${count(raw.runCount)}，无可下钻来源）`,
          occurredAt,
        ].join(' · '),
      },
      ...(occurredAt ? { at: occurredAt } : {}),
      evidence: {
        hash,
        occurredAt,
        capturedAt: iso(raw.capturedAt),
        classification,
        source: snapshotSource,
        window: { start: iso(raw.windowStart), end: iso(raw.windowEnd) },
        counts: { events: count(raw.eventCount), runs: count(raw.runCount), samples, groups, sources: sources.length },
      },
    });
    graph.edge(ref, 'evidence_of', occurredAt ? occurrenceTarget(Date.parse(occurredAt)) : incidentRef);
    evidenceByHash.set(hash, [...(evidenceByHash.get(hash) ?? []), ref]);
    for (const source of sources) {
      const target = graph.add({ ref: { ...source.ref, label: source.label }, ...(source.at ? { at: source.at } : {}) });
      graph.edge(ref, 'derived_from', target, source.ref.kind === 'event' ? undefined : source.count);
      // 账号是样本 / 分组自带的身份维度：有就成节点，没有不编造。
      if (source.accountId) {
        const account = graph.add({
          ref: { kind: 'account', id: source.accountId, system: source.ref.system, label: `账号 ${source.accountId}` },
        });
        graph.edge(target, 'scoped_to', account);
      }
    }
    coverage.snapshots += 1;
    if (classification === 'drillable') coverage.drillable += 1;
    else coverage.countsOnly += 1;
  }

  // 跨信号关联：条目是事故当前这次发生的证据；对象作用域条目同时归属到它命中的对象。
  const correlation = input.correlation;
  const correlationTarget = occurrenceNodes[occurrenceNodes.length - 1]?.ref ?? incidentRef;
  if (correlation) {
    for (const item of correlation.evidence) {
      const ref = correlatedSignalRef(item);
      if (!ref) continue;
      graph.add({
        ref,
        correlation: {
          kind: item.kind,
          scope: item.scope === 'object' ? 'object' : 'time',
          window: { fromMs: correlation.window.fromMs, toMs: correlation.window.toMs },
        },
      });
      graph.edge(ref, 'evidence_of', correlationTarget);
      if (item.scope === 'object') {
        const object = objectRef(correlation.objectId ?? incident.objectId);
        if (object) graph.edge(ref, 'scoped_to', object);
      }
    }
  }

  // 留痕链：同一流内按序号相接；只有 prevHash 真的接上一条哈希时才连 transition_of（断链由 verification 指出）。
  const trails = [...(input.trail ?? [])].sort((left, right) => left.stream.localeCompare(right.stream));
  for (const stream of trails) {
    const streamId = text(stream.stream, 248);
    if (!streamId) continue;
    const entries = stream.records
      .map(record)
      .filter((entry) => Number.isSafeInteger(entry.seq) && typeof entry.hash === 'string' && typeof entry.at === 'string')
      .sort((left, right) => Number(left.seq) - Number(right.seq));
    let previous: { ref: LineageRef; hash: string } | null = null;
    for (const entry of entries) {
      const seq = Number(entry.seq);
      const actor = record(entry.actor);
      const evidenceHash = typeof record(entry.evidence).hash === 'string' ? String(record(entry.evidence).hash) : null;
      const at = iso(entry.at) ?? '';
      const action = text(entry.action, 64);
      const ref = graph.add({
        ref: { kind: 'trail_record', id: `${streamId}#${seq}`, system: LINEAGE_SYSTEMS.trail, label: `留痕 #${seq} · ${action}` },
        ...(at ? { at } : {}),
        trail: {
          stream: streamId,
          seq,
          hash: String(entry.hash),
          prevHash: text(entry.prevHash, 64),
          at,
          action,
          actor: { type: text(actor.type, 32), ref: text(actor.ref, 200) },
          detail: text(entry.detail, 800) || null,
          evidenceHash,
        },
      });
      graph.edge(ref, 'evidence_of', incidentRef);
      if (previous && entry.prevHash === previous.hash) graph.edge(ref, 'transition_of', previous.ref);
      if (evidenceHash) for (const evidence of evidenceByHash.get(evidenceHash) ?? []) graph.edge(ref, 'derived_from', evidence);
      previous = { ref, hash: String(entry.hash) };
    }
  }

  return {
    subject,
    nodes: graph.nodes,
    edges: graph.edges,
    coverage: { ...coverage, summary: coverageSummary(coverage) },
  };
}

// —— 留痕校验摘要 ——

export const TRAIL_VERIFICATION_BOUNDARY =
  '哈希链只证明读到的记录自写入后未被改动；尾部被截断或整条链被删除不在可证明范围内（需链外见证，如异地备份）。';

export interface TrailVerification {
  streams: string[];
  records: number;
  ok: boolean;
  /** 首条对不上的记录序号；链完整时为 null。多条流时取最早的断点。 */
  brokenAt: number | null;
  failure: TrailVerifyFailure | null;
  /** 留痕记录以内容哈希引用、且在已读证据快照里找到的记录数。 */
  linkedEvidence: number;
  /** 留痕记录引用、但不在已读快照里的证据哈希（早于读取范围或内容对不上），最多 20 个。 */
  unmatchedEvidence: string[];
  boundary: string;
}

/** 汇总各条流的校验结果，并核对留痕引用的证据哈希是否落在已读快照里。 */
export function summarizeTrailVerification(
  trail: readonly LineageTrailInput[],
  nodes: readonly LineageNode[] = [],
): TrailVerification {
  const hashes = new Set(nodes.flatMap((node) => (node.evidence ? [node.evidence.hash] : [])));
  const streams = [...trail].sort((left, right) => left.stream.localeCompare(right.stream));
  let records = 0;
  let ok = true;
  let brokenAt: number | null = null;
  let failure: TrailVerifyFailure | null = null;
  let linkedEvidence = 0;
  const unmatched = new Set<string>();
  for (const stream of streams) {
    const result = stream.verification ?? verifyTrailChain(stream.records);
    records += stream.records.length;
    if (!result.ok) {
      ok = false;
      if (result.brokenAt !== null && (brokenAt === null || result.brokenAt < brokenAt)) brokenAt = result.brokenAt;
      failure ??= result.failure;
    }
    for (const entry of stream.records) {
      const hash = record(record(entry).evidence).hash;
      if (typeof hash !== 'string') continue;
      if (hashes.has(hash)) linkedEvidence += 1;
      else unmatched.add(hash);
    }
  }
  return {
    streams: streams.map((stream) => stream.stream),
    records,
    ok,
    brokenAt,
    failure,
    linkedEvidence,
    unmatchedEvidence: [...unmatched].slice(0, 20),
    boundary: TRAIL_VERIFICATION_BOUNDARY,
  };
}
