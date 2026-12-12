/**
 * 事故证据血缘（纯构建）回归：统一引用的来源推导、空壳分类、两份快照 + 三条留痕的节点与关系、
 * 哈希与 evidenceDigest 一致、留痕校验摘要如实报告断链与未命中的证据哈希。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TRAIL_GENESIS,
  evidenceDigest,
  sealTrailRecord,
  verifyTrailChain,
  type TrailRecord,
} from './loop-trail-chain.js';
import {
  LINEAGE_KINDS,
  LINEAGE_RELATIONS,
  buildIncidentLineage,
  classifyEvidence,
  correlatedSignalRef,
  evidenceSources,
  lineageRefKey,
  summarizeTrailVerification,
  type LineageEdge,
  type LineageNode,
  type LineageRef,
} from './incident-lineage.js';

const OPENED = '2026-12-12T01:00:00.000Z';
const DRILLABLE_AT = '2026-12-12T01:03:00.000Z';
const EMPTY_AT = '2026-12-12T01:10:00.000Z';
const STREAM = 'incident:tool-failure-repeat';
const GROUP = 'group:["设备文件传输","account-a","1.4.6","desktop"]';
const METRIC = 'metric:工具调用失败数（每 5 分钟）';
const ROUTE = 'route:/v1/chat/completions';

const drillable = {
  windowStart: '2026-12-12T00:53:00.000Z', windowEnd: DRILLABLE_AT, capturedAt: DRILLABLE_AT,
  eventCount: 6, runCount: 2, totalGroups: 1, applicability: 'business', source: 'evaluation',
  groups: [{ accountId: 'account-a', appVersion: '1.4.6', clientType: 'desktop', module: '设备文件传输', failureCount: 6, runCount: 2 }],
  samples: [
    { eventId: 'event-a', occurredAt: DRILLABLE_AT, accountId: 'account-a', appVersion: '1.4.6', clientType: 'desktop', module: 'agent-tool', toolName: 'device_file_download_to_local', failureCategory: 'not_found', failureDetail: 'File not found' },
    { eventId: 'event-b', occurredAt: DRILLABLE_AT, accountId: null, appVersion: null, clientType: null, module: 'agent-tool', toolName: 'read_file', failureCategory: 'timeout', failureDetail: null },
  ],
  metricSnapshot: {
    title: '工具调用失败数（每 5 分钟）', unit: '次', windowLabel: '近 1 小时', source: 'ops-events',
    points: [{ t: '2026-12-12T00:58:00.000Z', v: 3 }, { t: '2026-12-12T01:03:00.000Z', v: 9 }], threshold: 5,
  },
  gatewayTraffic: { minSamples: 20, routes: [{ route: '/v1/chat/completions', total: 25, failed: 6, timeout: 2, empty: 2, brokenStream: 1, firstContentSamples: 17, firstContentP95Ms: 8000 }] },
};

/** 生产里 54% 的快照长这样：只有计数，没有样本、分组与指标快照。 */
const emptyShell = {
  windowStart: '2026-12-12T01:00:00.000Z', windowEnd: EMPTY_AT, eventCount: 4, runCount: 1, totalGroups: 0,
  groups: [], samples: [], applicability: 'business',
};

function trail(actions: string[], evidenceHash?: string): TrailRecord[] {
  const records: TrailRecord[] = [];
  let prevHash = TRAIL_GENESIS;
  actions.forEach((action, index) => {
    const record = sealTrailRecord({
      stream: STREAM, seq: index + 1, prevHash, at: `2026-12-12T01:0${index}:00.000Z`,
      actor: { type: 'system', ref: 'alert-worker' }, action,
      subject: { kind: 'incident', key: 'tool-failure-repeat', objectId: 'service/rdkstudio-web', tenantId: 'platform' },
      detail: `${action} #${index + 1}`,
      ...(action === 'evidence_captured' && evidenceHash ? { evidence: { hash: evidenceHash, eventCount: 6 } } : {}),
    });
    records.push(record);
    prevHash = record.hash;
  });
  return records;
}

const incident = {
  alertKey: 'tool-failure-repeat', title: '工具调用连续失败', severity: 'critical', status: 'open',
  firstSeenAt: OPENED, lastSeenAt: DRILLABLE_AT, resolvedAt: null, objectId: 'service/rdkstudio-web', tenantId: 'platform',
};

function fixture() {
  const records = trail(['opened', 'escalated', 'evidence_captured'], evidenceDigest(drillable));
  return buildIncidentLineage({
    incident,
    occurrences: [{ openedAt: OPENED, resolvedAt: null, current: true, status: 'open', severity: 'critical', objectId: 'service/rdkstudio-web' }],
    snapshots: [{ occurredAt: DRILLABLE_AT, evidence: drillable }, { occurredAt: EMPTY_AT, evidence: emptyShell }],
    correlation: null,
    trail: [{ stream: STREAM, records, verification: verifyTrailChain(records) }],
  });
}

const node = (nodes: LineageNode[], kind: string, id: string) => nodes.find((item) => item.ref.kind === kind && item.ref.id === id);
const keys = (nodes: LineageNode[]) => nodes.map((item) => lineageRefKey(item.ref));
const hasEdge = (edges: LineageEdge[], from: string, relation: string, to: string) =>
  edges.some((edge) => lineageRefKey(edge.from) === from && edge.relation === relation && lineageRefKey(edge.to) === to);

test('引用种类覆盖事故域、证据域与各外部系统身份；五种关系是封闭词表', () => {
  for (const kind of ['incident', 'occurrence', 'rule', 'object', 'tenant', 'evidence', 'event', 'group', 'metric', 'log', 'device', 'trace', 'run', 'session', 'account', 'trail_record']) {
    assert.ok((LINEAGE_KINDS as readonly string[]).includes(kind), kind);
  }
  assert.deepEqual(LINEAGE_RELATIONS, ['occurrence_of', 'evidence_of', 'derived_from', 'scoped_to', 'transition_of']);
});

test('evidenceSources：样本→事件引用、分组→带计数的分组引用、指标快照→指标引用、网关流量→路由引用', () => {
  const sources = evidenceSources(drillable);
  assert.deepEqual(sources.map((source) => source.ref.kind), ['group', 'event', 'event', 'metric', 'route']);
  const [group, eventA, eventB, metric, route] = sources;
  assert.deepEqual(group!.ref, { kind: 'group', id: GROUP.slice(6), system: 'studio_ops_events' });
  assert.equal(group!.count, 6);
  assert.match(group!.label, /分组 · 模块 设备文件传输 · 账号 account-a · 版本 1\.4\.6 · desktop · 失败 6 次 \/ 2 个 run/);
  assert.deepEqual(eventA!.ref, { kind: 'event', id: 'event-a', system: 'studio_ops_events' });
  assert.equal(eventA!.count, 1);
  assert.equal(eventA!.at, DRILLABLE_AT);
  assert.equal(eventA!.accountId, 'account-a');
  assert.equal(eventB!.accountId, undefined);
  assert.equal(group!.accountId, 'account-a');
  assert.match(eventA!.label, /事件 · device_file_download_to_local · 模块 agent-tool · not_found/);
  assert.equal(eventB!.ref.id, 'event-b');
  assert.match(eventB!.label, /事件 · read_file · 模块 agent-tool · timeout/);
  // 没有 OTLP 指标名时，指标引用以快照标题为标识，system 记录数据来源。
  assert.deepEqual(metric!.ref, { kind: 'metric', id: '工具调用失败数（每 5 分钟）', system: 'ops-events' });
  assert.equal(metric!.count, 2);
  assert.match(metric!.label, /指标 工具调用失败数（每 5 分钟） · ops-events · 2 点/);
  assert.deepEqual(route!.ref, { kind: 'route', id: '/v1/chat/completions', system: 'gateway-audit' });
  assert.equal(route!.count, 25);
  assert.match(route!.label, /网关路由 \/v1\/chat\/completions · 请求 25 \/ 失败 6/);

  // 带 OTLP 指标名的快照用指标名做标识；租户事件样本落在租户事件表。
  const named = evidenceSources({
    ...emptyShell,
    metricSnapshot: { title: '中心库活跃连接数', unit: '个', windowLabel: '近 1 小时', source: 'postgres-metrics', points: [{ t: OPENED, v: 1 }, { t: DRILLABLE_AT, v: 2 }], metric: 'dobs.postgres.connections', seriesLabel: 'dobs.postgres.connections' },
  }, { tenantId: 'team-a' });
  assert.deepEqual(named[0]!.ref, { kind: 'metric', id: 'dobs.postgres.connections', system: 'postgres-metrics' });
  assert.equal(named[0]!.count, 2);
  assert.deepEqual(evidenceSources(drillable, { tenantId: 'team-a' }).slice(0, 3).map((source) => source.ref.system),
    ['studio_ops_events_tenant', 'studio_ops_events_tenant', 'studio_ops_events_tenant']);
  assert.deepEqual(evidenceSources(drillable, { tenantId: 'platform' })[1]!.ref.system, 'studio_ops_events');
});

test('evidenceSources：没有 eventId 的样本不编造事件，归入所在维度的分组并计数', () => {
  const sources = evidenceSources({
    ...emptyShell,
    groups: [{ accountId: 'account-a', appVersion: '1.4.6', clientType: 'desktop', module: '设备文件传输', failureCount: 6, runCount: 2 }],
    samples: [
      // 与已列出的分组同维度：沿用该分组的失败数，不另造来源、不重复累加。
      { occurredAt: OPENED, accountId: 'account-a', appVersion: '1.4.6', clientType: 'desktop', module: '设备文件传输', toolName: 'read_file' },
      // 没有对应分组：按无事件标识的样本数聚合成一个分组来源。
      { occurredAt: OPENED, accountId: null, appVersion: null, clientType: null, module: 'agent-tool', toolName: 'read_file' },
      { occurredAt: OPENED, accountId: null, appVersion: null, clientType: null, module: 'agent-tool', toolName: 'write_file' },
    ],
  });
  assert.deepEqual(sources.map((source) => [source.ref.kind, source.count]), [['group', 6], ['group', 2]]);
  assert.equal(sources.some((source) => source.ref.kind === 'event'), false);
  assert.match(sources[1]!.label, /分组 · 模块 agent-tool · 无事件标识的失败样本 2 条/);
  assert.deepEqual(sources.map((source) => source.ref.id), ['["设备文件传输","account-a","1.4.6","desktop"]', '["agent-tool","","",""]']);
  // 形状不合法的输入不产生任何来源。
  assert.deepEqual(evidenceSources(null), []);
  assert.deepEqual(evidenceSources({ samples: 'nope', groups: [null, 7] }), []);
});

test('classifyEvidence：有样本、分组或指标快照即可下钻，只有计数的是空壳', () => {
  assert.equal(classifyEvidence(drillable), 'drillable');
  assert.equal(classifyEvidence({ ...emptyShell, samples: [{ eventId: 'e' }] }), 'drillable');
  assert.equal(classifyEvidence({ ...emptyShell, groups: [{ module: 'm' }] }), 'drillable');
  assert.equal(classifyEvidence({ ...emptyShell, metricSnapshot: { title: 't', points: [] } }), 'drillable');
  assert.equal(classifyEvidence(emptyShell), 'counts_only');
  assert.equal(classifyEvidence({ ...emptyShell, totalGroups: 9 }), 'counts_only', '只有分组计数、没有分组明细仍是空壳');
  assert.equal(classifyEvidence({ ...emptyShell, gatewayTraffic: { routes: [{ route: '/v1/messages', total: 3, failed: 1 }] } }), 'counts_only',
    '口径与生产统计一致：只有网关流量不算可下钻');
  assert.equal(classifyEvidence(undefined), 'counts_only');
});

test('buildIncidentLineage：两份快照（一份可下钻、一份仅计数）与三条留痕的节点与关系', () => {
  const records = trail(['opened', 'escalated', 'evidence_captured'], evidenceDigest(drillable));
  const lineage = fixture();
  assert.deepEqual(lineage.subject, { kind: 'incident', id: 'tool-failure-repeat', system: 'studio_alert_incidents', label: '工具调用连续失败' });
  assert.deepEqual(
    { snapshots: lineage.coverage.snapshots, drillable: lineage.coverage.drillable, countsOnly: lineage.coverage.countsOnly },
    { snapshots: 2, drillable: 1, countsOnly: 1 },
  );
  assert.match(lineage.coverage.summary, /2 份证据快照：1 份可下钻，1 份只有计数（空壳）。/);

  // 节点：事故、规则、发生批次、对象、租户、两份快照、各来源、三条留痕；同一引用只出现一次。
  const { nodes, edges } = lineage;
  assert.equal(new Set(keys(nodes)).size, nodes.length);
  assert.deepEqual(keys(nodes), [
    'incident:tool-failure-repeat', 'rule:tool-failure-repeat', 'occurrence:tool-failure-repeat@2026-12-12T01:00:00.000Z',
    'object:service/rdkstudio-web', 'tenant:platform',
    `evidence:tool-failure-repeat@${DRILLABLE_AT}`, GROUP, 'account:account-a', 'event:event-a', 'event:event-b', METRIC, ROUTE,
    `evidence:tool-failure-repeat@${EMPTY_AT}`,
    'trail_record:incident:tool-failure-repeat#1', 'trail_record:incident:tool-failure-repeat#2', 'trail_record:incident:tool-failure-repeat#3',
  ]);
  assert.equal(nodes[0]!.ref.kind, 'incident');
  assert.equal(nodes[0]!.at, OPENED);
  assert.deepEqual(nodes[0]!.incident, {
    title: '工具调用连续失败', severity: 'critical', status: 'open', firstSeenAt: OPENED, lastSeenAt: DRILLABLE_AT,
    resolvedAt: null, objectId: 'service/rdkstudio-web', tenantId: 'platform',
  });
  assert.deepEqual(node(nodes, 'occurrence', 'tool-failure-repeat@2026-12-12T01:00:00.000Z')?.occurrence, {
    openedAt: OPENED, resolvedAt: null, current: true, status: 'open', severity: 'critical', objectId: 'service/rdkstudio-web',
  });

  const drillableNode = node(nodes, 'evidence', `tool-failure-repeat@${DRILLABLE_AT}`)!;
  assert.equal(drillableNode.at, DRILLABLE_AT);
  assert.equal(drillableNode.evidence?.classification, 'drillable');
  assert.equal(drillableNode.evidence?.source, 'evaluation');
  assert.equal(drillableNode.evidence?.capturedAt, DRILLABLE_AT);
  assert.deepEqual(drillableNode.evidence?.window, { start: '2026-12-12T00:53:00.000Z', end: DRILLABLE_AT });
  assert.deepEqual(drillableNode.evidence?.counts, { events: 6, runs: 2, samples: 2, groups: 1, sources: 5 });
  assert.match(drillableNode.ref.label!, /证据快照 · 可下钻（样本 2、分组 1、指标快照、网关路由 1） · 2026-12-12T01:03:00\.000Z/);
  const emptyNode = node(nodes, 'evidence', `tool-failure-repeat@${EMPTY_AT}`)!;
  assert.equal(emptyNode.evidence?.classification, 'counts_only');
  assert.equal(emptyNode.evidence?.source, null);
  assert.deepEqual(emptyNode.evidence?.counts, { events: 4, runs: 1, samples: 0, groups: 0, sources: 0 });
  assert.match(emptyNode.ref.label!, /证据快照 · 仅计数（事件 4 \/ run 1，无可下钻来源）/);

  // 关系：发生 → 事故；事故 → 规则 / 对象 / 租户；两份快照 → 这次发生；来源由快照得出；留痕按哈希顺序相接。
  const subject = 'incident:tool-failure-repeat';
  const occurrence = 'occurrence:tool-failure-repeat@2026-12-12T01:00:00.000Z';
  const drillableKey = `evidence:tool-failure-repeat@${DRILLABLE_AT}`;
  const emptyKey = `evidence:tool-failure-repeat@${EMPTY_AT}`;
  assert.ok(hasEdge(edges, occurrence, 'occurrence_of', subject));
  assert.ok(hasEdge(edges, subject, 'derived_from', 'rule:tool-failure-repeat'));
  assert.ok(hasEdge(edges, subject, 'scoped_to', 'object:service/rdkstudio-web'));
  assert.ok(hasEdge(edges, occurrence, 'scoped_to', 'object:service/rdkstudio-web'));
  assert.ok(hasEdge(edges, subject, 'scoped_to', 'tenant:platform'));
  assert.ok(hasEdge(edges, drillableKey, 'evidence_of', occurrence));
  assert.ok(hasEdge(edges, emptyKey, 'evidence_of', occurrence));
  for (const source of [GROUP, 'event:event-a', 'event:event-b', METRIC, ROUTE]) assert.ok(hasEdge(edges, drillableKey, 'derived_from', source), source);
  assert.equal(edges.filter((edge) => edge.from.kind === 'evidence' && edge.relation === 'derived_from' && lineageRefKey(edge.from) === emptyKey).length, 0,
    '空壳快照没有任何来源');
  assert.equal(edges.find((edge) => lineageRefKey(edge.to) === GROUP)?.count, 6);
  assert.equal(edges.find((edge) => lineageRefKey(edge.to) === ROUTE)?.count, 25);
  assert.equal(edges.find((edge) => lineageRefKey(edge.to) === METRIC)?.count, 2);
  assert.equal(edges.find((edge) => lineageRefKey(edge.to) === 'event:event-a')?.count, undefined, '单条事件不带计数');
  // 账号是样本 / 分组自带的身份：有 accountId 的来源归属到账号节点，没有的不编造。
  assert.deepEqual(node(nodes, 'account', 'account-a')?.ref, { kind: 'account', id: 'account-a', system: 'studio_ops_events', label: '账号 account-a' });
  assert.ok(hasEdge(edges, GROUP, 'scoped_to', 'account:account-a'));
  assert.ok(hasEdge(edges, 'event:event-a', 'scoped_to', 'account:account-a'));
  assert.equal(hasEdge(edges, 'event:event-b', 'scoped_to', 'account:account-a'), false, 'event-b 没有账号维度');
  assert.equal(nodes.some((item) => item.ref.kind === 'account' && item.ref.id !== 'account-a'), false);
  // 边的端点是节点的规范引用（kind + id）。
  assert.deepEqual(edges.find((edge) => edge.relation === 'occurrence_of'), {
    from: { kind: 'occurrence', id: 'tool-failure-repeat@2026-12-12T01:00:00.000Z' }, relation: 'occurrence_of', to: { kind: 'incident', id: 'tool-failure-repeat' },
  });

  const trailKey = (seq: number) => `trail_record:${STREAM}#${seq}`;
  assert.ok(hasEdge(edges, trailKey(2), 'transition_of', trailKey(1)));
  assert.ok(hasEdge(edges, trailKey(3), 'transition_of', trailKey(2)));
  assert.equal(edges.filter((edge) => edge.relation === 'transition_of').length, 2, '首条记录接的是创世哈希，没有前驱');
  for (const seq of [1, 2, 3]) assert.ok(hasEdge(edges, trailKey(seq), 'evidence_of', subject));
  // 留痕以 evidenceDigest 引用证据：那条记录由它引用的快照得出。
  assert.ok(hasEdge(edges, trailKey(3), 'derived_from', drillableKey));
  assert.equal(edges.filter((edge) => edge.relation === 'derived_from' && edge.from.kind === 'trail_record').length, 1);
  assert.deepEqual(node(nodes, 'trail_record', `${STREAM}#3`)?.trail, {
    stream: STREAM, seq: 3, hash: records[2]!.hash, prevHash: records[1]!.hash, at: '2026-12-12T01:02:00.000Z', action: 'evidence_captured',
    actor: { type: 'system', ref: 'alert-worker' }, detail: 'evidence_captured #3', evidenceHash: evidenceDigest(drillable),
  });
  assert.equal(node(nodes, 'trail_record', `${STREAM}#3`)?.at, '2026-12-12T01:02:00.000Z');
});

test('证据快照哈希等于 evidenceDigest；留痕校验摘要如实报告断链与未命中的证据哈希', () => {
  const lineage = fixture();
  assert.equal(node(lineage.nodes, 'evidence', `tool-failure-repeat@${DRILLABLE_AT}`)?.evidence?.hash, evidenceDigest(drillable));
  assert.equal(node(lineage.nodes, 'evidence', `tool-failure-repeat@${EMPTY_AT}`)?.evidence?.hash, evidenceDigest(emptyShell));
  assert.equal(evidenceDigest({ ...drillable, eventCount: 6 }), evidenceDigest(drillable), '规范化 JSON：键的书写顺序不影响指纹');
  assert.notEqual(evidenceDigest(emptyShell), evidenceDigest({ ...emptyShell, eventCount: 5 }));

  const records = trail(['opened', 'escalated', 'evidence_captured'], evidenceDigest(drillable));
  const intact = summarizeTrailVerification([{ stream: STREAM, records }], lineage.nodes);
  assert.deepEqual(intact, {
    streams: [STREAM], records: 3, ok: true, brokenAt: null, failure: null,
    linkedEvidence: 1, unmatchedEvidence: [], boundary: intact.boundary,
  });
  assert.match(intact.boundary, /尾部被截断或整条链被删除不在可证明范围内/);

  // 改写第 3 条记录：哈希在第 3 条对不上；伪造的证据引用落不到已读快照上，成为未命中的哈希。
  const tampered = records.map((record, index) => (index === 2 ? { ...record, evidence: { hash: evidenceDigest({ ...emptyShell, eventCount: 9 }), eventCount: 9 } } : record));
  const broken = summarizeTrailVerification([{ stream: STREAM, records: tampered }], lineage.nodes);
  assert.equal(broken.ok, false);
  assert.equal(broken.brokenAt, 3);
  assert.equal(broken.failure, 'hash_mismatch');
  assert.equal(broken.linkedEvidence, 0, '伪造的证据引用不算命中');
  assert.deepEqual(broken.unmatchedEvidence, [evidenceDigest({ ...emptyShell, eventCount: 9 })]);
  // 多条流：取最早的断点；调用方给的 verification 结果原样采信。
  const other = sealTrailRecord({ ...records[0]!, stream: 'incident:other', seq: 2, prevHash: TRAIL_GENESIS });
  assert.equal(summarizeTrailVerification([
    { stream: 'incident:other', records: [other] },
    { stream: STREAM, records: tampered },
  ]).brokenAt, 1);
  assert.equal(summarizeTrailVerification([{ stream: STREAM, records: tampered, verification: { ok: true, records: 3, brokenAt: null, failure: null } }]).ok, true);
  assert.deepEqual(summarizeTrailVerification([], lineage.nodes), {
    streams: [], records: 0, ok: true, brokenAt: null, failure: null, linkedEvidence: 0, unmatchedEvidence: [], boundary: intact.boundary,
  });
});

test('断链的留痕只在 prevHash 真正接上时相连；形状不合法的记录不进图', () => {
  const records = trail(['opened', 'escalated', 'resolved']);
  const lineage = buildIncidentLineage({
    incident,
    trail: [{ stream: STREAM, records: [records[2], records[0], { seq: 'x' }, null] }],
  });
  const trailNodes = lineage.nodes.filter((item) => item.ref.kind === 'trail_record');
  assert.deepEqual(trailNodes.map((item) => item.trail?.seq), [1, 3], '按序号升序');
  // 第 3 条的前序哈希指向第 2 条，而第 2 条已被抽走：没有 transition_of 边，由 verification 指出断点。
  assert.equal(lineage.edges.filter((edge) => edge.relation === 'transition_of').length, 0);
  assert.equal(summarizeTrailVerification([{ stream: STREAM, records: [records[0]!, records[2]!] }]).brokenAt, 2);
});

test('证据快照按时间落到各自的发生批次；跨信号关联条目进入图并标注对象 / 时间作用域', () => {
  const reopened = '2026-12-12T02:00:00.000Z';
  const archivedEnd = '2026-12-12T01:30:00.000Z';
  const laterSnapshot = '2026-12-12T02:05:00.000Z';
  const lineage = buildIncidentLineage({
    incident: { ...incident, alertKey: 't.acme.disk-space', title: '磁盘将满', objectId: 'host/prod-1@acme', tenantId: 'acme', firstSeenAt: reopened },
    occurrences: [
      { openedAt: reopened, resolvedAt: null, current: true, status: 'open', severity: 'warning', objectId: 'host/prod-1@acme' },
      { openedAt: OPENED, resolvedAt: archivedEnd, current: false, status: 'resolved', severity: 'warning', objectId: 'host/prod-1@acme' },
    ],
    snapshots: [{ occurredAt: '2026-12-12T01:05:00.000Z', evidence: emptyShell }, { occurredAt: laterSnapshot, evidence: drillable }],
    correlation: {
      window: { fromMs: Date.parse(reopened), toMs: Date.parse(reopened) + 3_600_000 },
      objectId: 'host/prod-1@acme',
      evidence: [
        { ref: 'metric:system.disk.used', kind: 'metric-anomaly', label: 'system.disk.used 最新 96 偏离基线 40±2（z=27）', scope: 'time' },
        { ref: 'log:1765399200000:rdstudio-access', kind: 'log-error', label: '[ERROR] rdstudio-access: upstream timed out', scope: 'time' },
        { ref: 'device:edge-01', kind: 'device-offline', label: '边缘设备 edge-01 离线（最近心跳 从未）', scope: 'object' },
      ],
    },
    trail: null,
  });
  const current = 'occurrence:t.acme.disk-space@2026-12-12T02:00:00.000Z';
  const archived = 'occurrence:t.acme.disk-space@2026-12-12T01:00:00.000Z';
  assert.ok(hasEdge(lineage.edges, current, 'transition_of', archived), '后一次发生接在前一次之后');
  assert.ok(hasEdge(lineage.edges, 'evidence:t.acme.disk-space@2026-12-12T01:05:00.000Z', 'evidence_of', archived), '重开前的快照属于已归档的那次发生');
  assert.ok(hasEdge(lineage.edges, `evidence:t.acme.disk-space@${laterSnapshot}`, 'evidence_of', current));
  assert.ok(hasEdge(lineage.edges, `evidence:t.acme.disk-space@${laterSnapshot}`, 'evidence_of', archived) === false);
  assert.equal(node(lineage.nodes, 'rule', 'disk-space')?.ref.id, 'disk-space', '租户命名空间键去掉 t.<tenantId>. 前缀才是规则键');
  assert.equal(lineage.nodes.some((item) => item.ref.kind === 'rule' && item.ref.id === 't.acme.disk-space'), false);
  assert.match(node(lineage.nodes, 'occurrence', 't.acme.disk-space@2026-12-12T01:00:00.000Z')?.ref.label ?? '', /已归档发生 · 2026-12-12T01:00:00\.000Z → 2026-12-12T01:30:00\.000Z/);
  assert.match(node(lineage.nodes, 'occurrence', 't.acme.disk-space@2026-12-12T02:00:00.000Z')?.ref.label ?? '', /当前发生 · 2026-12-12T02:00:00\.000Z → 进行中/);
  // 租户快照里的事件来源指向租户事件表。
  assert.ok(hasEdge(lineage.edges, `evidence:t.acme.disk-space@${laterSnapshot}`, 'derived_from', 'event:event-a'));
  assert.equal(node(lineage.nodes, 'event', 'event-a')?.ref.system, 'studio_ops_events_tenant');

  assert.deepEqual(node(lineage.nodes, 'metric', 'system.disk.used')?.ref, {
    kind: 'metric', id: 'system.disk.used', system: 'studio_observability_metric_series', label: 'system.disk.used 最新 96 偏离基线 40±2（z=27）',
  });
  assert.deepEqual(node(lineage.nodes, 'metric', 'system.disk.used')?.correlation, {
    kind: 'metric-anomaly', scope: 'time', window: { fromMs: Date.parse(reopened), toMs: Date.parse(reopened) + 3_600_000 },
  });
  assert.deepEqual(node(lineage.nodes, 'log', '1765399200000:rdstudio-access')?.ref.system, 'studio_observability_logs');
  assert.deepEqual(node(lineage.nodes, 'device', 'edge-01')?.ref.system, 'studio_devices');
  assert.equal(node(lineage.nodes, 'device', 'edge-01')?.correlation?.scope, 'object');
  // 关联条目是当前这次发生的证据；只有对象作用域条目同时归属到它命中的对象。
  for (const key of ['metric:system.disk.used', 'log:1765399200000:rdstudio-access', 'device:edge-01']) {
    assert.ok(hasEdge(lineage.edges, key, 'evidence_of', current), key);
    assert.ok(hasEdge(lineage.edges, key, 'evidence_of', archived) === false, key);
  }
  assert.ok(hasEdge(lineage.edges, 'device:edge-01', 'scoped_to', 'object:host/prod-1@acme'));
  assert.ok(hasEdge(lineage.edges, 'metric:system.disk.used', 'scoped_to', 'object:host/prod-1@acme') === false);
  assert.ok(hasEdge(lineage.edges, 'incident:t.acme.disk-space', 'scoped_to', 'tenant:acme'));
});

test('同一引用从两处出现时合成一个节点：快照里的指标与关联到的异常是同一个指标', () => {
  const lineage = buildIncidentLineage({
    incident,
    snapshots: [{ occurredAt: DRILLABLE_AT, evidence: { ...emptyShell, metricSnapshot: { ...drillable.metricSnapshot, metric: 'tool.failure.count' } } }],
    correlation: {
      window: { fromMs: 1, toMs: 2 }, objectId: 'service/rdkstudio-web',
      evidence: [{ ref: 'metric:tool.failure.count', kind: 'metric-anomaly', label: 'tool.failure.count 最新 9 偏离基线 1±0.2（z=40）', scope: 'time' }],
    },
  });
  const metrics = lineage.nodes.filter((item) => item.ref.kind === 'metric' && item.ref.id === 'tool.failure.count');
  assert.equal(metrics.length, 1);
  assert.deepEqual(metrics[0]!.correlation, { kind: 'metric-anomaly', scope: 'time', window: { fromMs: 1, toMs: 2 } });
  assert.equal(lineage.edges.filter((edge) => lineageRefKey(edge.to) === 'metric:tool.failure.count' || lineageRefKey(edge.from) === 'metric:tool.failure.count').length, 2,
    '一条 derived_from（来自快照）、一条 evidence_of（来自关联）');
});

test('没有给出发生批次时证据直接挂在事故上；未知类别的关联条目不产生节点', () => {
  const lineage = buildIncidentLineage({
    incident: { alertKey: 'host-ssh-bruteforce', firstSeenAt: OPENED },
    snapshots: [{ occurredAt: DRILLABLE_AT, evidence: emptyShell }],
    correlation: { window: { fromMs: 0, toMs: 1 }, evidence: [{ ref: 'future:1', kind: 'future-signal', label: 'x', scope: 'time' }] },
  });
  assert.deepEqual(keys(lineage.nodes), ['incident:host-ssh-bruteforce', 'rule:host-ssh-bruteforce', `evidence:host-ssh-bruteforce@${DRILLABLE_AT}`],
    '没有对象与租户身份就不产生对应节点，不编造引用');
  assert.ok(hasEdge(lineage.edges, `evidence:host-ssh-bruteforce@${DRILLABLE_AT}`, 'evidence_of', 'incident:host-ssh-bruteforce'));
  assert.equal(correlatedSignalRef({ ref: 'future:1', kind: 'future-signal', label: 'x', scope: 'time' }), null);
  assert.equal(correlatedSignalRef({ ref: 'device:', kind: 'device-offline', label: 'x', scope: 'time' }), null, '空标识不成引用');
});

test('没有证据快照时 coverage 明说无法下钻；空壳事故的结论不留给读者去猜', () => {
  const lineage = buildIncidentLineage({ incident });
  assert.deepEqual(lineage.coverage, { snapshots: 0, drillable: 0, countsOnly: 0, summary: '没有读到证据快照：这次事故当前无法下钻到任何证据来源。' });
  const shells = buildIncidentLineage({ incident, snapshots: [{ occurredAt: EMPTY_AT, evidence: emptyShell }, { occurredAt: DRILLABLE_AT, evidence: {} }] });
  assert.equal(shells.coverage.countsOnly, 2);
  assert.equal(shells.coverage.drillable, 0);
  assert.match(shells.coverage.summary, /2 份证据快照都只有计数（空壳），没有可下钻的证据来源。/);
  assert.equal(shells.edges.filter((edge) => edge.relation === 'derived_from' && edge.from.kind === 'evidence').length, 0);
  const all = buildIncidentLineage({ incident, snapshots: [{ occurredAt: DRILLABLE_AT, evidence: drillable }] });
  assert.match(all.coverage.summary, /1 份证据快照都可下钻到证据来源。/);
  const ref: LineageRef = { kind: 'incident', id: 'x' };
  assert.equal(lineageRefKey(ref), 'incident:x');
});
