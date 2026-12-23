#!/usr/bin/env node
/**
 * Render a self-contained, interactive HTML diagnosis report for WorkBuddy.
 *
 * Usage:
 *   node scripts/render-diagnosis.mjs --input diagnosis.json --out report.html [--open]
 *   node scripts/render-diagnosis.mjs --input diagnosis.json --out report.html --json
 *
 * The input schema is documented in
 * skills/diagnose-board/references/report-schema.md. Rendering never fetches
 * remote resources: the HTML is one file that works offline and in the
 * WorkBuddy preview panel.
 *
 * Layout: a layered report (结论 → 信号 → 假设 → 证据 → 时间线 → 缺口 → 修复 → 原始数据)
 * with a sticky outline rail on the left, one numbered block per layer, and
 * progressive disclosure for secondary detail (raw fragments, extra hypotheses).
 *
 * Visual layer (v3): health ring, signal mix bar, inline trend charts, link
 * topology diagram, per-signal sparklines and an icon set. Every visual is
 * derived from the same normalized data — no decoration without data.
 */
import { readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPORT_VERSION = '3.3.0';
const MAX_INPUT_BYTES = 1024 * 1024;

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = value => (Array.isArray(value) ? value : []);
const str = (value, max = 6000) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)).slice(0, max);
const finite = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const refList = value => list(value).map(item => str(item, 120).trim()).filter(Boolean).slice(0, 12);
function slugify(value) {
  return str(value, 80).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}
const LAYER_ANCHORS = {
  verdict: 'layer-verdict', overview: 'layer-verdict', signals: 'layer-signals', hypotheses: 'layer-hypotheses',
  evidence: 'layer-evidence', timeline: 'layer-timeline', gaps: 'layer-gaps', actions: 'layer-actions', raw: 'layer-raw',
};
const LAYER_NAMES = {
  'layer-verdict': '01 结论', 'layer-signals': '02 关键信号', 'layer-hypotheses': '03 根因假设', 'layer-evidence': '04 证据链',
  'layer-timeline': '05 事件时间线', 'layer-gaps': '06 数据缺口', 'layer-actions': '07 修复计划', 'layer-raw': '08 原始数据',
};
/* Two-level outline: 8 flat layers are grouped into 4 questions so the sidebar
 * shows 4 rows by default and only expands the group you are reading. */
const NAV_GROUPS = [
  { id: 'judge', label: '判断', hint: '发生了什么', layers: ['layer-verdict', 'layer-signals'] },
  { id: 'cause', label: '归因', hint: '为什么', layers: ['layer-hypotheses', 'layer-evidence'] },
  { id: 'course', label: '过程', hint: '怎么演变 · 还缺什么', layers: ['layer-timeline', 'layer-gaps'] },
  { id: 'act', label: '行动', hint: '下一步 · 可复核', layers: ['layer-actions', 'layer-raw'] },
];
const GROUP_OF_LAYER = Object.fromEntries(NAV_GROUPS.flatMap(group => group.layers.map(layer => [layer, group])));

export function escapeHtml(value) {
  return str(value, 200_000)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const LEVELS = {
  critical: { label: '严重', badge: 'badge-danger', tone: 'danger' },
  warning: { label: '需关注', badge: 'badge-warn', tone: 'warn' },
  healthy: { label: '正常', badge: 'badge-ok', tone: 'ok' },
  unknown: { label: '证据不足', badge: 'badge-muted', tone: 'muted' },
};
const EVIDENCE_STATUS = {
  ok: { label: '已取得', badge: 'badge-ok' },
  warn: { label: '部分', badge: 'badge-warn' },
  error: { label: '失败', badge: 'badge-danger' },
  missing: { label: '缺失', badge: 'badge-muted' },
};
const RISK = {
  'read-only': { label: '只读检查', badge: 'badge-ok' },
  write: { label: '写操作', badge: 'badge-warn' },
  deploy: { label: '部署', badge: 'badge-danger' },
  hardware: { label: '硬件动作', badge: 'badge-danger' },
};
const TIMELINE_KINDS = {
  info: { cls: 'tl-info', label: '信息' },
  ok: { cls: 'tl-ok', label: '正常' },
  warn: { cls: 'tl-warn', label: '注意' },
  error: { cls: 'tl-error', label: '异常' },
};
const ACTION_PHASES = [
  { key: 'read-only', label: '阶段 1 · 只读排查', note: '不改动平台与设备，可直接执行' },
  { key: 'write', label: '阶段 2 · 变更操作', note: '写操作必须经你确认后再提交' },
  { key: 'deploy', label: '阶段 3 · 部署与真机验证', note: '部署与硬件动作必须经你确认' },
];
const NODE_STATUS = {
  ok: { label: '正常', tone: 'ok' },
  warn: { label: '需关注', tone: 'warn' },
  danger: { label: '异常', tone: 'danger' },
  muted: { label: '未知', tone: 'muted' },
};

/* ---------- icon set (inline, no external assets) ---------- */
const ICONS = {
  verdict: '<path d="M12 3l7 3v6c0 4.4-3 7.9-7 9-4-1.1-7-4.6-7-9V6z"/><path d="M9 12l2 2 4-4"/>',
  signals: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  hypotheses: '<path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.3 1 2.1h5c0-.8.4-1.6 1-2.1A6 6 0 0 0 12 3z"/><path d="M9.5 19h5M10.5 22h3"/>',
  evidence: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
  timeline: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  gaps: '<path d="M12 4l8.5 15h-17z"/><path d="M12 10v4M12 17h.01"/>',
  actions: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="M4 6l1.2 1.2L7.5 5M4 12l1.2 1.2L7.5 11M4 18l1.2 1.2L7.5 17"/>',
  raw: '<path d="M9 8l-5 4 5 4M15 8l5 4-5 4"/>',
  board: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"/>',
  agent: '<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 8V4M9 13h.01M15 13h.01"/>',
  cloud: '<path d="M7 18a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 9.5a4.3 4.3 0 0 1-.5 8.5z"/>',
  platform: '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/>',
  link: '<path d="M4 12h13M12 7l5 5-5 5"/>',
  trend: '<path d="M4 17l5-6 4 3 6-8"/><path d="M15 6h4v4"/>',
  spark: '<path d="M12 3v3M12 18v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M3 12h3M18 12h3M4.9 19.1L7 17M17 7l2.1-2.1"/><circle cx="12" cy="12" r="3.2"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
};
function icon(name, cls = '') {
  const body = ICONS[name] || ICONS.spark;
  return `<svg class="ico${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

function formatNumber(value, unit = '', ratioHint = false) {
  if (value === null) return '—';
  if (ratioHint || unit === 'ratio') return `${trim(value * 100)}%`;
  if (unit === '%') return `${trim(value)}%`;
  if (unit) return `${trim(value)} ${unit}`;
  return trim(value);
}
function trim(value) {
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 1000) / 1000);
}
function formatAxis(value, unit = '', ratioHint = false) {
  if (ratioHint || unit === 'ratio') return `${Math.round(value * 1000) / 10}%`;
  const rounded = Math.round(value * 10) / 10;
  return unit === '%' ? `${rounded}%` : unit ? `${rounded} ${unit}` : String(rounded);
}
function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return str(value, 40);
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
function formatShortTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return str(value, 20);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function formatClock(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return str(value, 20);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function normalizeReport(input) {
  if (!isRecord(input)) throw new Error('diagnosis_report_invalid');
  const subjectInput = isRecord(input.subject) ? input.subject : {};
  const window = isRecord(subjectInput.timeWindow) ? subjectInput.timeWindow : {};
  const subject = {
    runId: str(subjectInput.runId, 200),
    projectId: str(subjectInput.projectId, 200),
    modelId: str(subjectInput.modelId, 200),
    artifactId: str(subjectInput.artifactId, 200),
    deviceId: str(subjectInput.deviceId, 200),
    target: str(subjectInput.target, 200),
    from: str(window.from, 60),
    to: str(window.to, 60),
  };
  const verdictInput = isRecord(input.verdict) ? input.verdict : {};
  const level = Object.hasOwn(LEVELS, verdictInput.level) ? verdictInput.level : 'unknown';
  const confidenceInput = verdictInput.confidence;
  const confidence = typeof confidenceInput === 'number' && Number.isFinite(confidenceInput)
    ? clamp(confidenceInput, 0, 1)
    : { high: 0.85, medium: 0.55, low: 0.25 }[confidenceInput] ?? null;
  const verdict = {
    level,
    headline: str(verdictInput.headline, 300) || '未给出结论',
    summary: str(verdictInput.summary, 4000),
    confidence,
  };
  const signals = list(input.signals).filter(isRecord).map((item, index) => {
    const value = finite(item.value);
    const threshold = finite(item.threshold);
    const direction = item.direction === 'below' ? 'below' : 'above';
    const breached = typeof item.breached === 'boolean'
      ? item.breached
      : value !== null && threshold !== null && (direction === 'above' ? value > threshold : value < threshold);
    const unit = str(item.unit, 20);
    const ratio = unit === 'ratio';
    return {
      id: str(item.id, 80) || `signal-${index + 1}`,
      label: str(item.label, 160) || `信号 ${index + 1}`,
      value, threshold, direction, breached, unit, ratio,
      evidence: str(item.evidence, 2000),
      source: str(item.source, 120),
      display: str(item.display, 60),
      history: list(item.history).map(finite).filter(point => point !== null).slice(0, 64),
      refs: refList(item.refs),
    };
  });
  const timeline = list(input.timeline).filter(isRecord).map((item, index) => ({
    at: str(item.at, 60),
    until: str(item.until, 60),
    title: str(item.title, 200) || `事件 ${index + 1}`,
    detail: str(item.detail, 2000),
    source: str(item.source, 120),
    kind: Object.hasOwn(TIMELINE_KINDS, item.kind) ? item.kind : 'info',
    refs: refList(item.refs),
  }));
  const evidence = list(input.evidence).filter(isRecord).map((item, index) => ({
    source: str(item.source, 80) || '未知来源',
    tool: str(item.tool, 200) || '—',
    time: str(item.time, 60),
    summary: str(item.summary, 1000) || `证据 ${index + 1}`,
    detail: str(item.detail, 8000),
    status: Object.hasOwn(EVIDENCE_STATUS, item.status) ? item.status : 'ok',
    refs: refList(item.refs),
  }));
  const hypotheses = list(input.hypotheses).filter(isRecord).map(item => {
    const raw = item.confidence;
    const score = typeof raw === 'number' && Number.isFinite(raw)
      ? clamp(raw, 0, 1)
      : { high: 0.85, medium: 0.55, low: 0.25 }[raw] ?? 0.5;
    return {
      title: str(item.title, 300) || '未命名假设',
      score,
      basis: list(item.basis).map(value => str(value, 600)).filter(Boolean),
      missing: list(item.missing).map(value => str(value, 600)).filter(Boolean),
      nextCheck: str(item.nextCheck, 800),
      refs: refList(item.refs),
    };
  });
  const actions = list(input.actions).filter(isRecord).map((item, index) => {
    const risk = Object.hasOwn(RISK, item.risk) ? item.risk : 'read-only';
    return {
      order: index + 1,
      title: str(item.title, 300) || `步骤 ${index + 1}`,
      detail: str(item.detail, 2000),
      risk,
      requiresConfirmation: typeof item.requiresConfirmation === 'boolean' ? item.requiresConfirmation : risk !== 'read-only',
      command: str(item.command, 1000),
      status: str(item.status, 40) || 'recommended',
      refs: refList(item.refs),
    };
  });
  const gaps = list(input.gaps).map(value => {
    if (isRecord(value)) return { text: str(value.text ?? value.title, 1000), refs: refList(value.refs) };
    return { text: str(value, 1000), refs: [] };
  }).filter(item => item.text);
  const sources = list(input.sources).filter(isRecord).map(item => ({
    name: str(item.name, 80) || '来源',
    connected: item.connected === true,
    note: str(item.note, 400),
    refs: refList(item.refs),
  }));
  const series = list(input.series).filter(isRecord).map((item, index) => {
    const points = list(item.points).filter(isRecord).map(point => ({
      t: str(point.t, 60),
      v: finite(point.v),
    })).filter(point => point.v !== null).slice(0, 400);
    return {
      id: str(item.id, 80) || `series-${index + 1}`,
      label: str(item.label, 160) || `趋势 ${index + 1}`,
      unit: str(item.unit, 20),
      threshold: finite(item.threshold),
      direction: item.direction === 'below' ? 'below' : 'above',
      source: str(item.source, 160),
      note: str(item.note, 300),
      signalId: str(item.signalId, 80),
      refs: refList(item.refs),
      points,
    };
  }).filter(item => item.points.length >= 2);
  const topologyInput = isRecord(input.topology) ? input.topology : {};
  const topology = {
    title: str(topologyInput.title, 120) || '链路拓扑',
    nodes: list(topologyInput.nodes).filter(isRecord).map((item, index) => ({
      id: str(item.id, 80) || `node-${index + 1}`,
      label: str(item.label, 120) || `节点 ${index + 1}`,
      role: str(item.role, 120),
      detail: str(item.detail, 300),
      icon: Object.hasOwn(ICONS, item.icon) ? item.icon : 'spark',
      status: Object.hasOwn(NODE_STATUS, item.status) ? item.status : 'muted',
      target: str(item.target, 120),
      metrics: list(item.metrics).filter(isRecord).map(metric => ({
        label: str(metric.label, 40),
        value: str(metric.value, 60),
        tone: Object.hasOwn(NODE_STATUS, metric.tone) ? metric.tone : 'muted',
      })).filter(metric => metric.label && metric.value).slice(0, 4),
      refs: refList(item.refs),
    })),
    links: list(topologyInput.links).filter(isRecord).map(item => ({
      from: str(item.from, 80),
      to: str(item.to, 80),
      label: str(item.label, 120),
      status: Object.hasOwn(NODE_STATUS, item.status) ? item.status : 'muted',
    })),
  };
  const healthInput = isRecord(input.health) ? input.health : {};
  const health = {
    score: finite(healthInput.score) === null ? null : clamp(Math.round(healthInput.score), 0, 100),
    note: str(healthInput.note, 300),
  };
  /* every item gets a stable anchor so it can be deep-linked from anywhere */
  const used = new Set();
  const anchorOf = (prefix, raw, index) => {
    const base = slugify(raw) || String(index + 1);
    let id = `${prefix}-${base}`;
    let n = 2;
    while (used.has(id)) id = `${prefix}-${base}-${n++}`;
    used.add(id);
    return id;
  };
  signals.forEach((item, index) => { item.anchor = anchorOf('sig', item.id, index); });
  timeline.forEach((item, index) => { item.anchor = anchorOf('tl', '', index); });
  evidence.forEach((item, index) => { item.anchor = anchorOf('ev', '', index); });
  hypotheses.forEach((item, index) => { item.anchor = anchorOf('hyp', '', index); });
  actions.forEach((item, index) => { item.anchor = anchorOf('act', '', index); });
  gaps.forEach((item, index) => { item.anchor = anchorOf('gap', '', index); });
  series.forEach((item, index) => { item.anchor = anchorOf('series', item.id, index); });
  topology.nodes.forEach((item, index) => { item.anchor = anchorOf('node', item.id, index); });
  sources.forEach((item, index) => { item.anchor = anchorOf('src', item.name, index); });
  const evidenceSources = [...new Set(evidence.map(item => item.source))].map((name, index) => ({ name, anchor: anchorOf('evsrc', name, index) }));
  const signalById = new Map(signals.map(item => [item.id, item]));
  series.forEach(item => {
    if (!item.signalId) return;
    const signal = signalById.get(item.signalId);
    if (!signal) return;
    if (!signal.refs.includes(`series:${item.id}`)) signal.refs.push(`series:${item.id}`);
    if (!item.refs.includes(`signal:${signal.id}`)) item.refs.push(`signal:${signal.id}`);
  });
  return {
    title: str(input.title, 200) || '机器人诊断报告',
    kind: str(input.kind, 40) || 'diagnosis',
    generatedAt: str(input.generatedAt, 60) || new Date().toISOString(),
    subject, verdict, signals, timeline, evidence, hypotheses, actions, gaps, sources, series, topology, health,
    evidenceSources,
  };
}

/* ---------- derived metrics ---------- */
export function computeHealthBreakdown(report) {
  if (report.health.score !== null) {
    return { score: report.health.score, external: true, items: [] };
  }
  const total = report.signals.length;
  const breached = report.signals.filter(signal => signal.breached).length;
  const lowHypotheses = report.hypotheses.filter(item => item.score < 0.45).length;
  const items = [];
  let score = 100;
  if (total) {
    const penalty = (breached / total) * 45;
    score -= penalty;
    items.push({
      key: 'signals', label: '超阈信号占比', href: 'layer-signals',
      detail: `${breached} / ${total} 项超过建议阈值`, weight: '按占比 × 45 分',
      penalty: Math.round(penalty * 10) / 10,
    });
  }
  const gapPenalty = Math.min(report.gaps.length, 5) * 4;
  score -= gapPenalty;
  items.push({
    key: 'gaps', label: '证据缺口', href: 'layer-gaps',
    detail: `${report.gaps.length} 条缺口`, weight: '每条 4 分，最多计 5 条',
    penalty: gapPenalty,
  });
  const hypPenalty = Math.min(lowHypotheses, 3) * 4;
  score -= hypPenalty;
  items.push({
    key: 'hypotheses', label: '低置信假设', href: 'layer-hypotheses',
    detail: `${lowHypotheses} 条置信度低于 45%`, weight: '每条 4 分，最多计 3 条',
    penalty: hypPenalty,
  });
  if (report.verdict.confidence !== null) {
    const penalty = (1 - report.verdict.confidence) * 12;
    score -= penalty;
    items.push({
      key: 'confidence', label: '结论置信度', href: 'layer-verdict',
      detail: `置信度 ${Math.round(report.verdict.confidence * 100)}%`, weight: '缺口部分 × 12 分',
      penalty: Math.round(penalty * 10) / 10,
    });
  }
  if (!total && !report.evidence.length) {
    score -= 20;
    items.push({ key: 'empty', label: '无信号且无证据', href: 'layer-evidence', detail: '没有任何可判读的数据', weight: '固定 20 分', penalty: 20 });
  }
  return { score: Math.round(clamp(score, 5, 100)), external: false, items };
}
export function computeHealth(report) {
  return computeHealthBreakdown(report).score;
}
function snapshotDetail(snapshot, id) {
  const lines = [];
  if (id === 'temp' && isRecord(snapshot.thermal)) {
    for (const zone of list(snapshot.thermal.zones)) {
      if (isRecord(zone) && str(zone.type, 80)) lines.push(`${str(zone.type, 80)}: ${finite(zone.celsius) ?? '?'}°C`);
    }
  }
  if (id === 'process') {
    for (const item of list(snapshot.topProcesses)) {
      if (!isRecord(item)) continue;
      lines.push(`pid ${finite(item.pid) ?? '?'}  cpu ${finite(item.cpuPercent) ?? '?'}%  rss ${finite(item.rssMb) ?? '?'} MB  ${str(item.command, 200)}`);
    }
  }
  if (id === 'dmesg' && isRecord(snapshot.logs)) lines.push(...list(snapshot.logs.dmesg).map(line => str(line, 500)).filter(Boolean));
  if (id === 'journal' && isRecord(snapshot.logs)) lines.push(...list(snapshot.logs.journal).map(line => str(line, 500)).filter(Boolean));
  if (id === 'network') {
    for (const item of list(snapshot.network)) {
      if (!isRecord(item)) continue;
      lines.push(`${str(item.name, 40)} [${str(item.state, 20) || '?'}] rxErr ${finite(item.rxErrors) ?? 0} rxDrop ${finite(item.rxDrops) ?? 0} txErr ${finite(item.txErrors) ?? 0} txDrop ${finite(item.txDrops) ?? 0}`);
    }
  }
  if (id === 'pressure' && isRecord(snapshot.pressure)) {
    lines.push(`cpu=${finite(snapshot.pressure.cpu10) ?? '-'}  io=${finite(snapshot.pressure.io10) ?? '-'}  memory=${finite(snapshot.pressure.memory10) ?? '-'}`);
  }
  return lines.join('\n');
}

/**
 * 把 edge-setup.mjs snapshot 的输出合并进诊断 JSON（返回新对象，不修改入参）：
 * - findings → evidence（source=board-snapshot），原始分区温度 / Top 进程 / dmesg / journal 写入 detail
 * - 关键板端数值 → 带阈值的 signals（温度 / 磁盘 / 内存 / PSI / 负载 / 最高 CPU 进程）
 * - 缺失项 → gaps；sources 登记 board-snapshot
 * 已存在的同 id 信号、同 tool 证据不会重复添加（手写内容优先）。
 */
export function mergeSnapshot(input, snapshot) {
  if (!isRecord(input) || !isRecord(snapshot)) return input;
  const host = str(snapshot.host, 80);
  const latency = finite(snapshot.latencyMs);
  const when = str(snapshot.capturedAt, 60) || new Date().toISOString();
  const out = { ...input };
  const signals = list(input.signals).slice();
  const evidence = list(input.evidence).slice();
  const gaps = list(input.gaps).slice();
  const sources = list(input.sources).slice();
  const hasSignal = id => signals.some(item => isRecord(item) && str(item.id, 80) === id);
  const hasEvidence = tool => evidence.some(item => isRecord(item) && str(item.tool, 200) === tool);
  const pushSignal = (id, def) => { if (!hasSignal(id)) signals.push({ id, source: 'board-snapshot', ...def }); };

  const thermal = isRecord(snapshot.thermal) ? snapshot.thermal : {};
  const thermalMax = finite(thermal.maxC);
  if (thermalMax !== null) {
    const zoneText = list(thermal.zones).filter(isRecord).map(zone => `${str(zone.type, 60)} ${finite(zone.celsius) ?? '?'}°C`).join(' · ');
    pushSignal('snapshot-temp-c', {
      label: '最高分区温度', value: thermalMax, threshold: 80, unit: '°C', direction: 'above',
      evidence: `板卡快照最高 ${thermalMax}°C${zoneText ? `（${zoneText}）` : ''}`,
    });
  }
  const diskPct = finite(isRecord(snapshot.disk) ? snapshot.disk.percent : null);
  if (diskPct !== null) {
    pushSignal('snapshot-disk-percent', {
      label: '根分区使用率', value: diskPct, threshold: 90, unit: '%', direction: 'above',
      evidence: `根分区已用 ${diskPct}%${finite(snapshot.disk.availGb) !== null ? `，剩余 ${finite(snapshot.disk.availGb)} GB` : ''}`,
    });
  }
  const memPct = finite(isRecord(snapshot.memory) ? snapshot.memory.usedPercent : null);
  if (memPct !== null) {
    pushSignal('snapshot-mem-percent', {
      label: '内存使用率', value: memPct, threshold: 95, unit: '%', direction: 'above',
      evidence: `已用 ${memPct}%（可用 ${finite(snapshot.memory.availableMb) ?? '?'} / 共 ${finite(snapshot.memory.totalMb) ?? '?'} MB）`,
    });
  }
  if (isRecord(snapshot.pressure)) {
    const entries = [['cpu', finite(snapshot.pressure.cpu10)], ['io', finite(snapshot.pressure.io10)], ['memory', finite(snapshot.pressure.memory10)]]
      .filter(([, value]) => value !== null);
    if (entries.length) {
      const peak = entries.reduce((best, entry) => (entry[1] > best[1] ? entry : best));
      pushSignal('snapshot-psi-max', {
        label: 'PSI 压力峰值（some avg10）', value: peak[1], threshold: 50, direction: 'above',
        evidence: entries.map(([name, value]) => `${name}=${value}`).join(' · '),
      });
    }
  }
  const cpu = isRecord(snapshot.cpu) ? snapshot.cpu : {};
  const load1 = finite(cpu.load1);
  const cores = finite(cpu.cores);
  if (load1 !== null && cores !== null && cores > 0) {
    pushSignal('snapshot-load1', {
      label: '1 分钟负载', value: load1, threshold: cores * 2, direction: 'above',
      evidence: `${cores} 核，阈值按 2×核数计；load ${load1} / ${finite(cpu.load5) ?? '?'} / ${finite(cpu.load15) ?? '?'}`,
    });
  }
  const busiest = list(snapshot.topProcesses).find(isRecord);
  const busyCpu = busiest ? finite(busiest.cpuPercent) : null;
  if (busyCpu !== null) {
    pushSignal('snapshot-busiest-proc', {
      label: '最高 CPU 进程占用', value: busyCpu, threshold: 50, unit: '%', direction: 'above',
      evidence: `${str(busiest.command, 160)}（pid ${finite(busiest.pid) ?? '?'}），RSS ${finite(busiest.rssMb) ?? '?'} MB`,
    });
  }

  if (str(snapshot.model, 120) && !hasEvidence('snapshot:host')) {
    evidence.push({
      source: 'board-snapshot', tool: 'snapshot:host', time: when,
      summary: `板卡 ${str(snapshot.model, 120)} / ${str(snapshot.os, 120) || '未知系统'} / 内核 ${str(snapshot.kernel, 80) || '?'}${host ? `（${host}）` : ''}`,
      detail: [
        `hostname: ${str(snapshot.hostname, 80) || '-'}`,
        `arch: ${str(snapshot.arch, 40) || '-'}`,
        `uptime: ${finite(snapshot.uptimeS) ?? '?'} s`,
        `node: ${str(snapshot.node, 40) || '-'}  python3: ${str(snapshot.python3, 60) || '-'}`,
        `clockSkewSeconds: ${finite(snapshot.clockSkewSeconds) ?? '-'}`,
        latency !== null ? `latencyMs: ${latency}` : '',
      ].filter(Boolean).join('\n'),
      status: 'ok',
    });
  }
  const statusMap = { ok: 'ok', warn: 'warn', danger: 'error', error: 'error', missing: 'missing' };
  for (const finding of list(snapshot.findings).filter(isRecord)) {
    const fid = str(finding.id, 80) || 'finding';
    const tool = `snapshot:${fid}`;
    if (hasEvidence(tool)) continue;
    evidence.push({
      source: 'board-snapshot',
      tool,
      time: when,
      summary: `${str(finding.label, 160) || fid}：${str(finding.detail, 1000)}`,
      detail: snapshotDetail(snapshot, fid),
      status: statusMap[str(finding.status, 20)] || 'ok',
    });
  }

  const missingNotes = [];
  if (thermalMax === null) missingNotes.push('板卡快照未取得任何 thermal_zone 温度（/sys/class/thermal 不存在或不可读）');
  if (!isRecord(snapshot.pressure)) missingNotes.push('内核未启用或未暴露 PSI（/proc/pressure 不可读），缺少 cpu/io/memory 阻塞压力数据');
  if (isRecord(snapshot.logs) && finite(snapshot.logs.dmesgMatchCount) === null) missingNotes.push('dmesg 不可读（非 root 或内核限制），缺少内核日志证据');
  if (isRecord(snapshot.logs) && finite(snapshot.logs.journalErrorCount) === null) missingNotes.push('journalctl 不可读，缺少 systemd 日志证据');
  if (!list(snapshot.topProcesses).length) missingNotes.push('快照未取得 Top 进程列表，无法定位高占用进程');
  for (const text of missingNotes) {
    if (!gaps.some(item => (isRecord(item) ? str(item.text, 1000) : str(item, 1000)) === text)) gaps.push(text);
  }
  if (!sources.some(item => isRecord(item) && str(item.name, 80) === 'board-snapshot')) {
    sources.push({
      name: 'board-snapshot',
      connected: true,
      note: `SSH 单次深度快照${host ? ` ${host}` : ''}${latency !== null ? `（${latency} ms）` : ''}；findings=${list(snapshot.findings).length}，告警 ${finite(snapshot.warnings) ?? 0} 项`,
    });
  }
  return { ...out, signals, evidence, gaps, sources };
}

function healthGrade(score) {
  if (score >= 85) return { label: '健康', tone: 'ok' };
  if (score >= 70) return { label: '需关注', tone: 'warn' };
  if (score >= 50) return { label: '有风险', tone: 'danger' };
  return { label: '严重', tone: 'danger' };
}

function signalValueText(signal) {
  if (signal.display) return signal.display;
  if (signal.value === null) return '—';
  return formatNumber(signal.value, signal.unit, signal.ratio);
}
function signalThresholdText(signal) {
  if (signal.threshold === null) return '';
  return formatNumber(signal.threshold, signal.unit, signal.ratio);
}
function signalDeltaText(signal) {
  if (signal.value === null || signal.threshold === null) return '';
  const delta = formatNumber(Math.abs(signal.value - signal.threshold), signal.unit, signal.ratio);
  if (signal.direction === 'below') return signal.breached ? `低于门槛 ${delta}` : `高于门槛 ${delta}`;
  return signal.breached ? `超出阈值 ${delta}` : `距阈值余量 ${delta}`;
}
function signalBar(signal) {
  if (signal.value === null || signal.threshold === null) {
    return `<div class="bar-empty">${signal.value === null ? '未取得数值' : '未配置阈值'}</div>`;
  }
  const scale = Math.max(Math.abs(signal.value), Math.abs(signal.threshold), 1e-9) * 1.25;
  const valuePct = clamp(Math.abs(signal.value) / scale * 100, 0, 100);
  const thresholdPct = clamp(Math.abs(signal.threshold) / scale * 100, 0, 100);
  const fillClass = signal.breached ? 'bar-fill danger' : 'bar-fill ok';
  return `<div class="bar" role="img" aria-label="当前值 ${escapeHtml(signalValueText(signal))}，阈值 ${escapeHtml(signalThresholdText(signal))}">
    <div class="bar-track"><div class="${fillClass}" style="width:${valuePct.toFixed(1)}%"></div><div class="bar-threshold" style="left:${thresholdPct.toFixed(1)}%"></div></div>
    <div class="bar-scale"><span>0</span><span class="bar-thr-label" style="left:${thresholdPct.toFixed(1)}%">${escapeHtml(signalThresholdText(signal))}</span>${thresholdPct <= 68 ? `<span>${escapeHtml(formatNumber(scale, signal.unit === 'ratio' ? '' : signal.unit, signal.ratio))}</span>` : ''}</div>
  </div>`;
}
function sparkline(values, breached) {
  if (values.length < 2) return '';
  const width = 120;
  const height = 30;
  const pad = 3;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values.map((value, index) => {
    const x = pad + (index / (values.length - 1)) * (width - pad * 2);
    const y = height - pad - ((value - min) / span) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const last = points[points.length - 1].split(',');
  return `<div class="spark" title="最近 ${values.length} 个值：${escapeHtml(formatNumber(min, ''))} – ${escapeHtml(formatNumber(max, ''))}">
    <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
      <polyline class="spark-line${breached ? ' danger' : ''}" points="${points.join(' ')}"/>
      <circle class="spark-dot${breached ? ' danger' : ''}" cx="${last[0]}" cy="${last[1]}" r="2.6"/>
    </svg>
    <span class="spark-range">${min === max ? '持平' : `${escapeHtml(formatNumber(min, ''))}–${escapeHtml(formatNumber(max, ''))}`}</span>
  </div>`;
}
function scriptJson(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}
function confidenceLabel(score) {
  if (score >= 0.75) return '高';
  if (score >= 0.45) return '中';
  return '低';
}

/* ---------- navigation: ref index, resolvers, chips ---------- */
function buildRefIndex(report) {
  const byRef = new Map();
  const byAnchor = new Map();
  const put = (anchor, label, kindLabel) => {
    const entry = { href: anchor, label, kind: kindLabel, title: `${kindLabel}：${label}` };
    byAnchor.set(anchor, entry);
    return entry;
  };
  const add = (token, entry) => { if (token) byRef.set(String(token).toLowerCase(), entry); };
  report.signals.forEach((item, index) => {
    const entry = put(item.anchor, item.label, '信号');
    add(`signal:${item.id}`, entry); add(`signal:${item.label}`, entry); add(`sig:${index + 1}`, entry);
  });
  report.evidence.forEach((item, index) => {
    const entry = put(item.anchor, item.tool, '证据');
    add(`evidence:${index + 1}`, entry); add(`ev:${index + 1}`, entry); add(`evidence:${item.tool}`, entry);
  });
  report.hypotheses.forEach((item, index) => {
    const entry = put(item.anchor, item.title.length > 34 ? `${item.title.slice(0, 34)}…` : item.title, '假设');
    add(`hyp:${index + 1}`, entry); add(`hypothesis:${index + 1}`, entry);
  });
  report.gaps.forEach((item, index) => {
    const entry = put(item.anchor, item.text.length > 34 ? `${item.text.slice(0, 34)}…` : item.text, '缺口');
    add(`gap:${index + 1}`, entry);
  });
  report.actions.forEach((item, index) => {
    const entry = put(item.anchor, item.title.length > 34 ? `${item.title.slice(0, 34)}…` : item.title, '动作');
    add(`action:${index + 1}`, entry); add(`act:${index + 1}`, entry);
  });
  report.timeline.forEach((item, index) => {
    const entry = put(item.anchor, item.title.length > 34 ? `${item.title.slice(0, 34)}…` : item.title, '事件');
    add(`timeline:${index + 1}`, entry); add(`tl:${index + 1}`, entry);
  });
  report.series.forEach((item, index) => {
    const entry = put(item.anchor, item.label, '趋势');
    add(`series:${item.id}`, entry); add(`series:${item.label}`, entry); add(`series:${index + 1}`, entry);
  });
  report.topology.nodes.forEach((item, index) => {
    const entry = put(item.anchor, item.label, '节点');
    add(`node:${item.id}`, entry); add(`node:${item.label}`, entry); add(`node:${index + 1}`, entry);
  });
  report.sources.forEach(item => {
    const entry = put(item.anchor, item.name, '数据源');
    add(`source:${item.name}`, entry);
  });
  report.evidenceSources.forEach(group => {
    const entry = put(group.anchor, group.name, '证据来源');
    add(`evsrc:${group.name}`, entry);
  });
  for (const [key, anchor] of Object.entries(LAYER_ANCHORS)) {
    const entry = put(anchor, LAYER_NAMES[anchor] || anchor, '章节');
    add(`layer:${key}`, entry);
  }
  return { byRef, byAnchor };
}
function resolveRef(index, ref) {
  const raw = str(ref, 120).trim();
  if (!raw) return null;
  const direct = index.byAnchor.get(raw);
  if (direct) return direct;
  const cut = raw.indexOf(':');
  if (cut < 0) return null;
  const kind = raw.slice(0, cut).trim().toLowerCase();
  const key = raw.slice(cut + 1).trim();
  if (!kind || !key) return null;
  return index.byRef.get(`${kind}:${key}`.toLowerCase()) || null;
}
function renderRefs(refs, ctx) {
  if (!ctx) return '';
  const seen = new Set();
  const items = [];
  for (const ref of list(refs)) {
    const entry = resolveRef(ctx.refIndex, ref);
    if (!entry || seen.has(entry.href)) continue;
    seen.add(entry.href);
    items.push(entry);
  }
  if (!items.length) return '';
  return `<div class="refs">${items.map(entry => `<a class="ref-chip" href="#${escapeHtml(entry.href)}" title="${escapeHtml(entry.title)}">${icon('link')}<span class="ref-kind">${escapeHtml(entry.kind)}</span><span class="ref-text">${escapeHtml(entry.label)}</span></a>`).join('')}</div>`;
}
/** Map a free-text source label (e.g. "d-obs GET /api/...") onto an evidence anchor. */
function matchEvidence(report, text) {
  const value = str(text, 160).trim();
  if (!value) return null;
  const lower = value.toLowerCase();
  let best = null;
  const consider = (score, entry) => { if (entry && (!best || score > best.score)) best = { score, entry }; };
  for (const group of report.evidenceSources) {
    const name = group.name.toLowerCase();
    if (name && lower.includes(name)) consider(name.length + 1, { href: group.anchor, label: group.name, title: `证据来源：${group.name}` });
  }
  for (const item of report.evidence) {
    const tool = item.tool.toLowerCase();
    if (!tool) continue;
    const head = tool.split(/[(\s]/)[0];
    if (tool.includes(lower) || (head.length > 3 && lower.includes(head))) {
      consider(Math.min(lower.length, tool.length), { href: item.anchor, label: item.tool, title: `证据：${item.tool}` });
    }
  }
  return best ? best.entry : null;
}
function sourceChip(text, ctx, cls = 'signal-source') {
  const value = str(text, 160) || '来源未标注';
  const match = ctx ? matchEvidence(ctx.report, value) : null;
  if (!match) return `<span class="${cls}">${escapeHtml(value)}</span>`;
  return `<a class="${cls} chip-link" href="#${escapeHtml(match.href)}" title="跳到${escapeHtml(match.title)}">${icon('link')}<span>${escapeHtml(value)}</span></a>`;
}

/* ---------- visual blocks ---------- */
function renderHealthRing(score, note, breakdown) {
  const grade = healthGrade(score);
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const dash = circumference * (score / 100);
  const rows = (breakdown?.items || []).map(item => `<li class="health-row">
      <a class="health-row-label" href="#${escapeHtml(item.href)}" title="跳到对应信息层">${escapeHtml(item.label)}</a>
      <span class="health-row-detail">${escapeHtml(item.detail)}<em>${escapeHtml(item.weight)}</em></span>
      <span class="health-row-penalty${item.penalty > 0 ? ' hit' : ''}">${item.penalty > 0 ? `−${item.penalty}` : '0'}</span>
    </li>`).join('');
  const deduction = breakdown && !breakdown.external
    ? `<details class="health-why">
        <summary>指数怎么算的</summary>
        <div class="health-why-body">
          <div class="health-bar" role="img" aria-label="满分 100，扣分合计 ${Math.round(100 - score)}">
            <span class="health-bar-keep" style="width:${score}%"></span>
            ${(breakdown.items || []).filter(item => item.penalty > 0).map(item => `<span class="health-bar-cut" style="width:${Math.min(item.penalty, 100 - score)}%" title="${escapeHtml(item.label)} −${item.penalty}"></span>`).join('')}
          </div>
          <ul class="health-rows">${rows}</ul>
          <p class="health-foot">满分 100，逐项扣减后取整，下限 5 分。这是本报告的自评口径，不是平台官方 SLA。</p>
        </div>
      </details>`
    : breakdown?.external
      ? '<p class="health-foot">该指数由数据源直接给出，未做本地折算。</p>'
      : '';
  return `<div class="health tone-${grade.tone}">
    <a class="health-ring-link" href="#layer-signals" title="查看关键信号">
      <svg class="health-ring" viewBox="0 0 132 132" role="img" aria-label="健康指数 ${score} / 100，${grade.label}">
        <circle class="health-track" cx="66" cy="66" r="${radius}"/>
        <circle class="health-value" cx="66" cy="66" r="${radius}" stroke-dasharray="${dash.toFixed(1)} ${circumference.toFixed(1)}" transform="rotate(-90 66 66)"/>
      </svg>
      <div class="health-center">
        <div class="health-score">${score}</div>
        <div class="health-max">/ 100</div>
      </div>
    </a>
    <div class="health-meta">
      <div class="health-label">健康指数</div>
      <div class="health-grade">${grade.label}</div>
      ${note ? `<div class="health-note">${escapeHtml(note)}</div>` : ''}
      ${deduction}
    </div>
  </div>`;
}

function renderSignalMix(report) {
  const total = report.signals.length;
  if (!total) return '';
  const breached = report.signals.filter(signal => signal.breached).length;
  const unknown = report.signals.filter(signal => signal.value === null).length;
  const ok = total - breached - unknown;
  const pct = count => ((count / total) * 100).toFixed(1);
  const segments = [
    ['超阈', breached, 'seg-danger'],
    ['阈值内', ok, 'seg-ok'],
    ['未取得', unknown, 'seg-muted'],
  ].filter(([, count]) => count > 0);
  return `<div class="mix" role="img" aria-label="信号分布：超阈 ${breached}，阈值内 ${ok}，未取得 ${unknown}">
    <div class="mix-bar">${segments.map(([label, count, cls]) => `<span class="mix-seg ${cls}" style="width:${pct(count)}%" title="${label} ${count} 项"></span>`).join('')}</div>
    <div class="mix-legend">${segments.map(([label, count, cls]) => `<span class="mix-item"><i class="mix-dot ${cls}"></i>${label}<b>${count}</b><em>${Math.round((count / total) * 100)}%</em></span>`).join('')}</div>
  </div>`;
}

function seriesDomain(report) {
  const stamps = [];
  for (const item of report.series) {
    for (const point of item.points) {
      const ms = Date.parse(point.t);
      if (Number.isNaN(ms)) return { useTime: false, tMin: 0, tMax: 0 };
      stamps.push(ms);
    }
  }
  if (!stamps.length) return { useTime: false, tMin: 0, tMax: 0 };
  return { useTime: true, tMin: Math.min(...stamps), tMax: Math.max(...stamps) };
}
function renderTrendChart(item, index, ctx, domain) {
  const width = 560;
  const height = 190;
  const padLeft = 56;
  const padRight = 16;
  const padTop = 20;
  const padBottom = 28;
  const values = item.points.map(point => point.v);
  const dataMin = Math.min(...values);
  const dataMax = Math.max(...values);
  const span = dataMax - dataMin || Math.abs(dataMax) || 1;
  /* the y domain follows the data only: a far-away threshold must not flatten the curve */
  const min = dataMin - span * 0.2;
  const max = dataMax + span * 0.2;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const stamps = item.points.map(point => Date.parse(point.t));
  const timed = Boolean(domain?.useTime) && stamps.every(stamp => !Number.isNaN(stamp));
  const tSpan = timed ? domain.tMax - domain.tMin : 0;
  const xAt = i => (timed && tSpan > 0
    ? padLeft + ((stamps[i] - domain.tMin) / tSpan) * plotW
    : padLeft + (item.points.length === 1 ? plotW / 2 : (i / (item.points.length - 1)) * plotW));
  const yAt = value => padTop + (1 - (value - min) / (max - min)) * plotH;
  const linePath = item.points.map((point, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)} ${yAt(point.v).toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L${xAt(item.points.length - 1).toFixed(1)} ${(padTop + plotH).toFixed(1)} L${xAt(0).toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`;
  const last = item.points[item.points.length - 1];
  const lastValue = last.v;
  const breached = item.threshold !== null && (item.direction === 'above' ? lastValue > item.threshold : lastValue < item.threshold);
  const tone = breached ? 'danger' : 'ok';
  const seriesNo = (index % 6) + 1;
  const gradId = `trend-grad-${index}`;
  const unit = item.unit === 'ratio' ? '' : item.unit;
  const fmt = value => formatNumber(value, unit, item.unit === 'ratio');
  const axis = value => formatAxis(value, unit, item.unit === 'ratio');
  const dense = item.points.length > 14;
  const gridValues = [min + (max - min) * 0.1, min + (max - min) * 0.5, min + (max - min) * 0.9];
  const thresholdInside = item.threshold !== null && item.threshold >= min && item.threshold <= max;
  const thresholdAbove = item.threshold !== null && item.threshold > max;
  const thresholdY = thresholdInside ? yAt(item.threshold) : thresholdAbove ? padTop : padTop + plotH;
  const thresholdNote = item.threshold === null ? ''
    : thresholdInside ? `阈值 ${fmt(item.threshold)}`
      : thresholdAbove ? `阈值 ${fmt(item.threshold)} ↑ 高于当前区间` : `阈值 ${fmt(item.threshold)} ↓ 低于当前区间`;
  const thresholdLine = item.threshold === null ? '' : `<line class="chart-thr${breached ? ' breach' : ''}" x1="${padLeft}" x2="${width - padRight}" y1="${thresholdY.toFixed(1)}" y2="${thresholdY.toFixed(1)}"/>
    <text class="chart-thr-label${breached ? ' breach' : ''}" x="${width - padRight - 2}" y="${(thresholdY - 6).toFixed(1)}" text-anchor="end">${escapeHtml(thresholdNote)}</text>`;
  const delta = item.threshold === null ? null : Math.abs(lastValue - item.threshold);
  const deltaText = delta === null ? '未配置阈值'
    : breached ? `${item.direction === 'below' ? '低于' : '超出'} ${fmt(delta)}` : `余量 ${fmt(delta)}`;
  const dots = item.points.map((point, i) => {
    const isLast = i === item.points.length - 1;
    const radius = isLast ? 4 : dense ? 1.8 : 2.8;
    const key = timed ? String(stamps[i]) : String(i);
    return `<circle class="chart-dot${isLast ? ' last' : ''}${dense ? ' dense' : ''}" cx="${xAt(i).toFixed(1)}" cy="${yAt(point.v).toFixed(1)}" r="${radius}" data-r="${radius}" data-key="${escapeHtml(key)}" data-x="${xAt(i).toFixed(1)}" data-label="${escapeHtml(formatClock(point.t) || `第 ${i + 1} 点`)}" data-value="${escapeHtml(fmt(point.v))}"><title>${escapeHtml(formatClock(point.t) || `第 ${i + 1} 点`)} · ${escapeHtml(fmt(point.v))}</title></circle>`;
  }).join('');
  const axisTicks = timed && tSpan > 0
    ? [domain.tMin, domain.tMin + tSpan / 2, domain.tMax]
    : [stamps[0], stamps[Math.floor((stamps.length - 1) / 2)], stamps[stamps.length - 1]];
  const axisLabels = timed && tSpan > 0
    ? [formatClock(new Date(axisTicks[0]).toISOString()), formatClock(new Date(axisTicks[1]).toISOString()), formatClock(new Date(axisTicks[2]).toISOString())]
    : [formatClock(item.points[0].t), formatClock(item.points[Math.floor((item.points.length - 1) / 2)].t), formatClock(last.t)];
  return `<figure class="chart-card s${seriesNo} tone-${tone}" id="${escapeHtml(item.anchor)}" data-anchor data-series="${seriesNo}" data-keymode="${timed ? 'time' : 'index'}">
    <figcaption class="chart-head">
      <div class="chart-title"><i class="series-dot" aria-hidden="true"></i><span>${escapeHtml(item.label)}</span><span class="badge ${breached ? 'badge-danger' : 'badge-ok'}">${breached ? '超过阈值' : '阈值内'}</span></div>
      <div class="chart-stat"><b>${escapeHtml(fmt(lastValue))}</b><span>最新</span></div>
      <div class="chart-stat"><span>区间</span><b>${escapeHtml(fmt(dataMin))} – ${escapeHtml(fmt(dataMax))}</b></div>
      <div class="chart-stat"><span>样本</span><b>${item.points.length}</b></div>
      <div class="chart-stat"><span>阈值</span><b>${escapeHtml(deltaText)}</b></div>
    </figcaption>
    <div class="chart-body">
      <svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(item.label)} 趋势，${item.points.length} 个点，最新 ${escapeHtml(fmt(lastValue))}">
        <defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="currentColor" stop-opacity=".28"/><stop offset="100%" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
        ${gridValues.map(value => `<line class="chart-grid-line" x1="${padLeft}" x2="${width - padRight}" y1="${yAt(value).toFixed(1)}" y2="${yAt(value).toFixed(1)}"/><text class="chart-axis" x="${padLeft - 8}" y="${(yAt(value) + 3).toFixed(1)}" text-anchor="end">${escapeHtml(axis(value))}</text>`).join('')}
        <line class="chart-base" x1="${padLeft}" x2="${width - padRight}" y1="${(padTop + plotH).toFixed(1)}" y2="${(padTop + plotH).toFixed(1)}"/>
        <path class="chart-area" fill="url(#${gradId})" d="${areaPath}"/>
        <path class="chart-line" d="${linePath}"/>
        ${thresholdLine}
        <line class="chart-cursor" x1="0" x2="0" y1="${padTop}" y2="${(padTop + plotH).toFixed(1)}"/>
        ${dots}
        <text class="chart-axis" x="${padLeft}" y="${height - 8}">${escapeHtml(axisLabels[0] || '')}</text>
        <text class="chart-axis" x="${padLeft + plotW / 2}" y="${height - 8}" text-anchor="middle">${escapeHtml(axisLabels[1] || '')}</text>
        <text class="chart-axis" x="${width - padRight}" y="${height - 8}" text-anchor="end">${escapeHtml(axisLabels[2] || '')}</text>
      </svg>
    </div>
    <div class="chart-foot">
      <span class="chart-readout" aria-live="polite">移动鼠标或聚焦数据点读数</span>
      ${item.source ? sourceChip(item.source, ctx, 'chip') : ''}
      ${item.note ? `<span class="chart-note">${escapeHtml(item.note)}</span>` : ''}
    </div>
    ${renderRefs(item.refs, ctx)}
  </figure>`;
}
function renderTrends(report, ctx) {
  if (!report.series.length) return '';
  const domain = seriesDomain(report);
  const shared = domain.useTime && domain.tMax > domain.tMin;
  return `<div class="trend-block">
    <div class="sub-head">${icon('trend')}<h3>指标趋势</h3><span class="count-pill">${report.series.length} 条曲线</span>${shared ? '<span class="sub-note">所有曲线共用同一时间轴，任一图表移动鼠标会同步读数</span>' : ''}</div>
    <div class="chart-grid">${report.series.map((item, index) => renderTrendChart(item, index, ctx, domain)).join('')}</div>
  </div>`;
}

function resolveNodeTarget(node, ctx) {
  if (!ctx) return null;
  if (node.target) {
    const explicit = resolveRef(ctx.refIndex, node.target);
    if (explicit) return explicit;
  }
  return matchEvidence(ctx.report, node.label);
}
function renderTopology(report, ctx) {
  const { nodes, links, title } = report.topology;
  if (nodes.length < 2) return '';
  const linkFor = (from, to) => links.find(link => link.from === from && link.to === to) || links.find(link => link.from === from) || null;
  const counts = nodes.reduce((acc, node) => { acc[node.status] = (acc[node.status] || 0) + 1; return acc; }, {});
  const summary = Object.entries(NODE_STATUS)
    .filter(([key]) => counts[key])
    .map(([key, meta]) => `<span class="topo-sum tone-${meta.tone}"><i></i>${meta.label} ${counts[key]}</span>`)
    .join('');
  const parts = [];
  nodes.forEach((node, index) => {
    const status = NODE_STATUS[node.status];
    const target = resolveNodeTarget(node, ctx);
    const tag = target ? 'a' : 'div';
    const attrs = target ? ` href="#${escapeHtml(target.href)}" title="跳到${escapeHtml(target.title)}"` : '';
    parts.push(`<${tag} class="topo-node tone-${status.tone}" id="${escapeHtml(node.anchor)}" data-anchor${attrs}>
      <div class="topo-icon">${icon(node.icon)}</div>
      <div class="topo-body">
        <div class="topo-label">${escapeHtml(node.label)}</div>
        ${node.role ? `<div class="topo-role">${escapeHtml(node.role)}</div>` : ''}
        ${node.detail ? `<div class="topo-detail">${escapeHtml(node.detail)}</div>` : ''}
        ${node.metrics.length ? `<dl class="topo-metrics">${node.metrics.map(metric => `<div class="topo-metric tone-${NODE_STATUS[metric.tone].tone}"><dt>${escapeHtml(metric.label)}</dt><dd>${escapeHtml(metric.value)}</dd></div>`).join('')}</dl>` : ''}
        ${renderRefs(node.refs, ctx)}
      </div>
      <span class="topo-status">${status.label}</span>
      ${target ? `<span class="topo-jump">${icon('link')}查看</span>` : ''}
    </${tag}>`);
    const next = nodes[index + 1];
    if (!next) return;
    const link = linkFor(node.id, next.id);
    const linkStatus = NODE_STATUS[link?.status || node.status];
    parts.push(`<div class="topo-link tone-${linkStatus.tone}" aria-hidden="true">
      ${link?.label ? `<span class="topo-link-label">${escapeHtml(link.label)}</span>` : ''}
      <span class="topo-line"></span>
      ${icon('link', 'topo-arrow')}
    </div>`);
  });
  return `<div class="topo-block">
    <div class="sub-head">${icon('spark')}<h3>${escapeHtml(title)}</h3><span class="count-pill">${nodes.length} 个节点</span><span class="topo-sums">${summary}</span></div>
    <div class="topo">${parts.join('')}</div>
  </div>`;
}

function groupActions(actions) {
  const phases = ACTION_PHASES.map(phase => ({ ...phase, items: [] }));
  for (const action of actions) {
    const key = action.risk === 'read-only' ? 'read-only' : action.risk === 'write' ? 'write' : 'deploy';
    phases.find(phase => phase.key === key).items.push(action);
  }
  const flat = [];
  let order = 0;
  for (const phase of phases) {
    phase.items = phase.items.map(action => ({ ...action, displayOrder: ++order }));
    flat.push(...phase.items);
  }
  return { phases: phases.filter(phase => phase.items.length), flat };
}

function layer(id, no, kicker, title, lead, meta, body, iconName = 'spark') {
  return `<section class="layer" id="${id}" data-layer="${id}">
    <header class="layer-head">
      <span class="layer-no" aria-hidden="true">${no}</span>
      <div class="layer-heading">
        <div class="layer-kicker">${icon(iconName)}<span>${escapeHtml(kicker)}</span></div>
        <h2>${escapeHtml(title)}</h2>
        ${lead ? `<p class="layer-lead">${escapeHtml(lead)}</p>` : ''}
      </div>
      ${meta ? `<div class="layer-meta">${meta}</div>` : ''}
    </header>
    ${body}
  </section>`;
}
function tocItem(id, no, label, badge) {
  return `<a class="toc-item" href="#${id}" data-target="${id}"><span class="toc-no">${no}</span><span class="toc-label">${escapeHtml(label)}</span>${badge ? `<span class="toc-badge">${escapeHtml(badge)}</span>` : ''}</a>`;
}
function tocGroup(group, items, badge) {
  return `<div class="toc-group" data-group="${group.id}">
      <button type="button" class="toc-group-head" aria-expanded="false" aria-controls="tocg-${group.id}" title="${escapeHtml(`${group.label} · ${group.hint}`)}">
        <span class="toc-chev" aria-hidden="true">${icon('chevron')}</span>
        <span class="toc-group-label">${escapeHtml(group.label)}</span>
        <span class="toc-group-hint">${escapeHtml(group.hint)}</span>
        ${badge ? `<span class="toc-badge toc-group-badge">${escapeHtml(badge)}</span>` : ''}
      </button>
      <div class="toc-group-body" id="tocg-${group.id}">${items.join('')}</div>
    </div>`;
}

function renderSignalRow(signal, ctx) {
  const delta = signalDeltaText(signal);
  const thresholdText = signal.threshold === null ? '未配置阈值' : `建议阈值 ${signalThresholdText(signal)}`;
  const badge = signal.breached
    ? '<span class="badge badge-danger">超过阈值</span>'
    : '<span class="badge badge-ok">阈值内</span>';
  return `<article class="signal-row ${signal.breached ? 'is-breached' : 'is-ok'}" id="${escapeHtml(signal.anchor)}" data-anchor>
    <div class="signal-row-main">
      <div class="signal-id">
        <h3>${escapeHtml(signal.label)}</h3>
        ${sourceChip(signal.source || '来源未标注', ctx)}
      </div>
      <div class="signal-metric">
        <div class="signal-value">${escapeHtml(signalValueText(signal))}</div>
        <div class="signal-threshold">${escapeHtml(thresholdText)}${delta ? ` · ${escapeHtml(delta)}` : ''}</div>
      </div>
      <div class="signal-bar-cell">${signalBar(signal)}${sparkline(signal.history, signal.breached)}</div>
      <div class="signal-status">${badge}</div>
    </div>
    <p class="signal-evidence">${escapeHtml(signal.evidence || '未提供证据说明')}</p>
    ${renderRefs(signal.refs, ctx)}
  </article>`;
}
function renderSignals(report, ctx) {
  if (!report.signals.length) return '<p class="empty">报告未包含信号数据。</p>';
  const breached = report.signals.filter(signal => signal.breached);
  const ok = report.signals.filter(signal => !signal.breached);
  const group = (title, dotClass, items) => `<section class="sig-group">
      <div class="sig-group-head"><span class="dot ${dotClass}" aria-hidden="true"></span>${title}<span class="sig-group-count">${items.length} 项</span></div>
      <div class="signal-panel">${items.map(item => renderSignalRow(item, ctx)).join('')}</div>
    </section>`;
  return [
    renderSignalMix(report),
    breached.length ? group('超过建议阈值', 'dot-danger', breached) : '',
    ok.length ? group('阈值内', 'dot-ok', ok) : '',
  ].join('');
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return '不到 1 分钟';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
  const days = Math.floor(hours / 24);
  return `${days} 天 ${hours % 24} 小时`;
}
function renderTimeline(report, ctx) {
  if (!report.timeline.length) return '<p class="empty">未记录时间线事件。</p>';
  const ordered = [...report.timeline].sort((a, b) => {
    const left = Date.parse(a.at); const right = Date.parse(b.at);
    return (Number.isNaN(left) ? 0 : left) - (Number.isNaN(right) ? 0 : right);
  });
  const stamps = ordered.map(item => Date.parse(item.at)).filter(stamp => !Number.isNaN(stamp));
  const windowFrom = Date.parse(report.subject.from);
  const windowTo = Date.parse(report.subject.to);
  const tMin = Math.min(...[windowFrom, ...stamps].filter(stamp => !Number.isNaN(stamp)));
  const tMax = Math.max(...[windowTo, ...stamps].filter(stamp => !Number.isNaN(stamp)));
  const span = tMax - tMin;
  const strip = span > 0 ? `<div class="tl-strip" role="img" aria-label="${ordered.length} 个事件在时间窗内的分布">
      <div class="tl-strip-track">${ordered.map(item => {
        const stamp = Date.parse(item.at);
        if (Number.isNaN(stamp)) return '';
        const left = clamp(((stamp - tMin) / span) * 100, 0, 100);
        return `<a class="tl-tick ${TIMELINE_KINDS[item.kind].cls}" href="#${escapeHtml(item.anchor)}" style="left:${left.toFixed(2)}%" title="${escapeHtml(`${formatShortTime(item.at) || ''} ${item.title}`)}"></a>`;
      }).join('')}</div>
      <div class="tl-strip-axis"><span>${escapeHtml(formatShortTime(new Date(tMin).toISOString()) || '')}</span><span>${ordered.length} 个事件</span><span>${escapeHtml(formatShortTime(new Date(tMax).toISOString()) || '')}</span></div>
    </div>` : '';
  return `${strip}<ol class="timeline">${ordered.map((item, index) => {
    const kind = TIMELINE_KINDS[item.kind];
    const start = Date.parse(item.at);
    const declaredEnd = Date.parse(item.until);
    const next = ordered[index + 1];
    const nextStamp = next ? Date.parse(next.at) : NaN;
    const end = !Number.isNaN(declaredEnd) ? declaredEnd : (!Number.isNaN(nextStamp) && !Number.isNaN(start) ? nextStamp : NaN);
    const duration = !Number.isNaN(start) && !Number.isNaN(end) && end > start ? end - start : 0;
    const explicit = !Number.isNaN(declaredEnd);
    const showDuration = duration > 0 && (explicit || duration >= 60000);
    return `<li class="tl-item ${kind.cls}" id="${escapeHtml(item.anchor)}" data-anchor>
      <time class="tl-time" datetime="${escapeHtml(item.at)}">${escapeHtml(formatShortTime(item.at) || '时间未知')}</time>
      <div class="tl-rail" aria-hidden="true">${showDuration ? `<span class="tl-span" style="height:calc(100% - 18px)"></span>` : ''}<span class="tl-dot"></span></div>
      <div class="tl-card">
        <div class="tl-title">${escapeHtml(item.title)}</div>
        ${item.detail ? `<p class="tl-detail">${escapeHtml(item.detail)}</p>` : ''}
        <div class="tl-meta"><span class="badge badge-muted tl-kind">${kind.label}</span>${showDuration ? `<span class="tl-duration">${explicit ? '持续' : '至下一事件'} ${escapeHtml(formatDuration(duration))}</span>` : ''}${item.source ? sourceChip(item.source, ctx, 'chip') : ''}</div>
        ${renderRefs(item.refs, ctx)}
      </div>
    </li>`;
  }).join('')}</ol>`;
}

function renderEvidence(report, ctx) {
  if (!report.evidence.length) return '<p class="empty">未收集到证据条目。</p>';
  const numbers = evidenceNumbers(report);
  const groups = report.evidenceSources.map(group => ({ ...group, items: report.evidence.filter(item => item.source === group.name) }));
  const sources = groups.map(group => group.name);
  const counts = new Map(groups.map(group => [group.name, group.items.length]));
  const filters = ['全部', ...sources];
  const body = groups.map(group => `<section class="ev-group" id="${escapeHtml(group.anchor)}" data-anchor data-source="${escapeHtml(group.name)}">
      <header class="ev-group-head"><span class="ev-group-name">${escapeHtml(group.name)}</span><span class="ev-group-count">${group.items.length} 条</span></header>
      <div class="ev-grid">${group.items.map(item => `
        <article class="ev-card status-${item.status}" id="${escapeHtml(item.anchor)}" data-anchor>
          <div class="ev-card-head">
            <code class="ev-tool"><span class="ev-no">E${numbers.get(item.anchor)}</span>${escapeHtml(item.tool)}</code>
            <span class="badge ${EVIDENCE_STATUS[item.status].badge}">${EVIDENCE_STATUS[item.status].label}</span>
          </div>
          <div class="ev-time">${escapeHtml(formatTime(item.time) || '时间未知')}</div>
          <p class="ev-summary">${escapeHtml(item.summary)}</p>
          ${item.detail ? `<details class="ev-detail"><summary>查看原始片段</summary><pre class="detail-pre">${escapeHtml(item.detail)}</pre></details>` : ''}
          ${renderRefs(item.refs, ctx)}
        </article>`).join('')}</div>
    </section>`).join('');
  return `<div class="ev-toolbar">
      <div class="filter-row" role="group" aria-label="按来源筛选证据">
        ${filters.map((name, index) => `<button type="button" class="filter-btn${index === 0 ? ' active' : ''}" data-evidence-filter="${escapeHtml(name)}">${escapeHtml(name)}<span class="filter-count">${name === '全部' ? report.evidence.length : counts.get(name)}</span></button>`).join('')}
      </div>
      <span class="section-note">共 ${report.evidence.length} 条 · 来自 ${sources.length} 个来源</span>
    </div>
    <div class="ev-groups">${body}</div>`;
}

function renderHypothesisCard(item, index, ctx) {
  const pct = Math.round(item.score * 100);
  return `<article class="hyp-card${index === 0 ? ' primary' : ''}" id="${escapeHtml(item.anchor)}" data-anchor>
    <div class="hyp-rank" aria-hidden="true">#${index + 1}</div>
    <div class="hyp-body">
      <div class="hyp-head">
        <h3>${escapeHtml(item.title)}</h3>
        <span class="badge badge-info">置信度 ${confidenceLabel(item.score)} · ${pct}%</span>
      </div>
      <div class="meter" aria-hidden="true"><span style="width:${pct}%"></span></div>
      ${item.basis.length || item.missing.length ? `<div class="hyp-cols${item.missing.length ? '' : ' single'}">
        ${item.basis.length ? `<div class="hyp-col"><h4>支持依据</h4><ul class="basis">${item.basis.map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ul></div>` : ''}
        ${item.missing.length ? `<div class="hyp-col missing-col"><h4>缺失证据</h4><ul class="missing">${item.missing.map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ul></div>` : ''}
      </div>` : ''}
      ${item.nextCheck ? `<div class="hyp-next"><span class="hyp-next-label">下一步验证</span><p>${escapeHtml(item.nextCheck)}</p></div>` : ''}
      ${renderRefs(item.refs, ctx)}
    </div>
  </article>`;
}
function evidenceNumbers(report) {
  return new Map(report.evidence.map((item, index) => [item.anchor, index + 1]));
}
function renderHypothesisMatrix(report, ctx) {
  if (!report.hypotheses.length || !report.evidence.length) return '';
  const numbers = evidenceNumbers(report);
  const rows = report.hypotheses.slice(0, 4).map((hyp, index) => {
    const hits = new Set();
    for (const ref of hyp.refs) {
      const entry = resolveRef(ctx.refIndex, ref);
      if (entry && numbers.has(entry.href)) hits.add(entry.href);
    }
    return { hyp, no: index + 1, hits };
  });
  const columns = report.evidence
    .map((item, index) => ({ item, no: index + 1 }))
    .filter(column => rows.some(row => row.hits.has(column.item.anchor)));
  if (!columns.length) return '';
  const orphan = report.evidence.filter(item => !rows.some(row => row.hits.has(item.anchor)));
  const body = rows.map(row => {
    const cells = columns.map(column => {
      const on = row.hits.has(column.item.anchor);
      return on
        ? `<td><a class="mx-cell on" href="#${escapeHtml(column.item.anchor)}" title="证据 E${column.no} · ${escapeHtml(column.item.tool)}" aria-label="假设 ${row.no} 引用了证据 E${column.no}"></a></td>`
        : '<td><span class="mx-cell" aria-hidden="true"></span></td>';
    }).join('');
    const cover = row.hits.size;
    const pct = Math.round((cover / report.evidence.length) * 100);
    const shortTitle = row.hyp.title.length > 26 ? `${row.hyp.title.slice(0, 26)}…` : row.hyp.title;
    return `<tr>
      <th scope="row"><a class="mx-row" href="#${escapeHtml(row.hyp.anchor)}"><span class="mx-rank">#${row.no}</span><span>${escapeHtml(shortTitle)}</span></a></th>
      ${cells}
      <td class="mx-cover"><b>${cover}/${report.evidence.length}</b><span class="mx-bar" aria-hidden="true"><i style="width:${pct}%"></i></span></td>
    </tr>`;
  }).join('');
  return `<div class="matrix">
    <div class="sub-head">${icon('link')}<h3>假设 × 证据覆盖</h3><span class="count-pill">${rows.length} × ${columns.length}</span><span class="sub-note">实心格表示该假设显式引用了这条证据；覆盖率按全部 ${report.evidence.length} 条证据计</span></div>
    <div class="matrix-scroll">
      <table class="mx-table">
        <thead><tr><th scope="col">假设</th>${columns.map(column => `<th scope="col"><a href="#${escapeHtml(column.item.anchor)}" title="${escapeHtml(column.item.tool)}">E${column.no}</a></th>`).join('')}<th scope="col">覆盖</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
    ${orphan.length ? `<p class="mx-orphan">未被任何假设引用：${orphan.map(item => `<a href="#${escapeHtml(item.anchor)}" title="${escapeHtml(item.tool)}">E${numbers.get(item.anchor)}</a>`).join('、')}</p>` : ''}
  </div>`;
}
function renderHypotheses(report, ctx) {
  if (!report.hypotheses.length) return '<p class="empty">尚未形成根因假设。</p>';
  const primary = report.hypotheses.slice(0, 2);
  const rest = report.hypotheses.slice(2);
  return `${renderHypothesisMatrix(report, ctx)}<div class="hyp-list">${primary.map((item, index) => renderHypothesisCard(item, index, ctx)).join('')}${rest.length ? `<details class="more"><summary>其余假设（${rest.length}）</summary><div class="hyp-list">${rest.map((item, index) => renderHypothesisCard(item, index + 2, ctx)).join('')}</div></details>` : ''}</div>`;
}

function renderActions(grouped, ctx) {
  if (!grouped.flat.length) return '<p class="empty">未给出下一步动作。</p>';
  return grouped.phases.map(phase => `<section class="phase">
      <header class="phase-head">
        <h3 class="phase-name">${escapeHtml(phase.label)}</h3>
        <span class="phase-count">${phase.items.length} 步</span>
        <span class="phase-note">${escapeHtml(phase.note)}</span>
      </header>
      <div class="phase-list">${phase.items.map(item => `
        <article class="action-card risk-${item.risk}" id="${escapeHtml(item.anchor)}" data-anchor>
          <div class="action-num" aria-hidden="true">${item.displayOrder}</div>
          <div class="action-body">
            <div class="action-head">
              <h3>${escapeHtml(item.title)}</h3>
              <div class="action-badges">
                <span class="badge ${RISK[item.risk].badge}">${RISK[item.risk].label}</span>
                ${item.requiresConfirmation ? '<span class="badge badge-warn">需人工确认</span>' : '<span class="badge badge-ok">可直接执行</span>'}
              </div>
            </div>
            ${item.detail ? `<p class="action-detail">${escapeHtml(item.detail)}</p>` : ''}
            ${item.command ? `<div class="command-box"><code>${escapeHtml(item.command)}</code><button type="button" class="copy-btn" data-copy="${escapeHtml(item.command)}">复制</button></div>` : ''}
            ${renderRefs(item.refs, ctx)}
          </div>
        </article>`).join('')}</div>
    </section>`).join('');
}

function renderGaps(report, ctx) {
  if (!report.gaps.length) return '<p class="empty">未标注证据缺口。</p>';
  return `<div class="gap-list">${report.gaps.map((gap, index) => `<div class="gap-item" id="${escapeHtml(gap.anchor)}" data-anchor><span class="gap-no" aria-hidden="true">${index + 1}</span><div class="gap-body"><p>${escapeHtml(gap.text)}</p>${renderRefs(gap.refs, ctx)}</div></div>`).join('')}</div>`;
}

function renderSources(report) {
  if (!report.sources.length) return '';
  return `<div class="source-list">${report.sources.map(item => {
    const group = report.evidenceSources.find(entry => entry.name === item.name);
    const tag = group ? 'a' : 'div';
    const attrs = group ? ` href="#${escapeHtml(group.anchor)}" title="查看 ${escapeHtml(item.name)} 的证据"` : '';
    return `<${tag} class="source-row" id="${escapeHtml(item.anchor)}" data-anchor${attrs}>
      <span class="dot ${item.connected ? 'dot-ok' : 'dot-warn'}" aria-hidden="true"></span>
      <div class="source-info">
        <div class="source-name">${escapeHtml(item.name)}<span class="source-state">${item.connected ? '已连接' : '未连接'}</span></div>
        ${item.note ? `<div class="source-note">${escapeHtml(item.note)}</div>` : ''}
      </div>
    </${tag}>`;
  }).join('')}</div>`;
}

export function renderDiagnosisReport(input) {
  const report = normalizeReport(input);
  const level = LEVELS[report.verdict.level];
  const breached = report.signals.filter(signal => signal.breached).length;
  const grouped = groupActions(report.actions);
  const healthScore = computeHealth(report);
  const healthBreakdown = computeHealthBreakdown(report);
  const ctx = { report, refIndex: buildRefIndex(report) };
  const metaItems = [
    ['runId', report.subject.runId, true],
    ['projectId', report.subject.projectId, true],
    ['modelId', report.subject.modelId, true],
    ['artifactId', report.subject.artifactId, true],
    ['deviceId', report.subject.deviceId, true],
    ['目标', report.subject.target, false],
    ['时间窗', report.subject.from || report.subject.to ? `${formatTime(report.subject.from)} → ${formatTime(report.subject.to)}` : '', false, true],
  ].filter(([, value]) => value);
  const metaHtml = metaItems.length
    ? `<dl class="meta-grid">${metaItems.map(([key, value, mono, span]) => `<div class="meta-item${span ? ' span-2' : ''}"><dt>${escapeHtml(key)}</dt><dd${mono ? ' class="mono"' : ''}>${escapeHtml(value)}</dd></div>`).join('')}</dl>`
    : '';
  const kindLabel = { sim2real: 'Sim2Real 诊断', board: '板端诊断', run: '训练诊断', incident: '事故诊断', diagnosis: '综合诊断' }[report.kind] || report.kind;
  const summaryText = [
    `【${report.title}】${level.label}：${report.verdict.headline}`,
    report.verdict.summary,
    breached ? `命中信号：${report.signals.filter(s => s.breached).map(s => `${s.label} ${signalValueText(s)}（阈值 ${signalThresholdText(s)}）`).join('；')}` : '',
    report.hypotheses.length ? `根因假设：${report.hypotheses.map(h => `${h.title}（${confidenceLabel(h.score)}）`).join('；')}` : '',
    grouped.flat.length ? `下一步：${grouped.flat.map(a => `${a.displayOrder}. ${a.title}`).join('；')}` : '',
  ].filter(Boolean).join('\n');
  const confidenceBadge = report.verdict.confidence !== null
    ? `<span class="badge badge-muted">置信度 ${confidenceLabel(report.verdict.confidence)} · ${Math.round(report.verdict.confidence * 100)}%</span>`
    : '';
  const navBadges = {
    'layer-verdict': level.label,
    'layer-signals': `${breached}/${report.signals.length}`,
    'layer-hypotheses': String(report.hypotheses.length),
    'layer-evidence': String(report.evidence.length),
    'layer-timeline': String(report.timeline.length),
    'layer-gaps': String(report.gaps.length),
    'layer-actions': String(report.actions.length),
    'layer-raw': 'JSON',
  };
  const groupBadges = {
    judge: level.label,
    cause: `${report.hypotheses.length} 假设`,
    course: `${report.timeline.length} 事件`,
    act: `${report.actions.length} 动作`,
  };

  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="auto">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(report.title)}</title>
<style>
:root{--bg:#f1f4f9;--card:#ffffff;--card-2:#f7f9fc;--text:#111827;--muted:#667085;--border:#e1e6ef;--accent:#2f6bff;--accent-soft:#edf3ff;--ok:#067647;--ok-bg:#e9fbf1;--warn:#b54708;--warn-bg:#fff6e6;--danger:#c0261c;--danger-bg:#fdeeee;--info:#175cd3;--info-bg:#eaf3ff;--shadow:0 1px 2px rgba(16,24,40,.05),0 8px 24px -12px rgba(16,24,40,.18);--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--sans:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
html[data-theme="dark"]{--bg:#0a0d12;--card:#141921;--card-2:#1a212b;--text:#e9ecf1;--muted:#98a2b3;--border:#27303c;--accent:#7aa7ff;--accent-soft:#18233a;--ok:#4ade80;--ok-bg:#10241a;--warn:#fbbf24;--warn-bg:#2a200d;--danger:#f87171;--danger-bg:#2c1616;--info:#7aa7ff;--info-bg:#16213a;--shadow:0 1px 2px rgba(0,0,0,.4),0 12px 28px -14px rgba(0,0,0,.7)}
@media (prefers-color-scheme:dark){html[data-theme="auto"]{--bg:#0a0d12;--card:#141921;--card-2:#1a212b;--text:#e9ecf1;--muted:#98a2b3;--border:#27303c;--accent:#7aa7ff;--accent-soft:#18233a;--ok:#4ade80;--ok-bg:#10241a;--warn:#fbbf24;--warn-bg:#2a200d;--danger:#f87171;--danger-bg:#2c1616;--info:#7aa7ff;--info-bg:#16213a;--shadow:0 1px 2px rgba(0,0,0,.4),0 12px 28px -14px rgba(0,0,0,.7)}}
/* series identity colours deliberately avoid the red / green / orange status hues */
:root{--s1:#2f6bff;--s2:#0891b2;--s3:#7c3aed;--s4:#db2777;--s5:#4f46e5;--s6:#64748b}
html[data-theme="dark"]{--s1:#7aa7ff;--s2:#22d3ee;--s3:#a78bfa;--s4:#f472b6;--s5:#818cf8;--s6:#94a3b8}
@media (prefers-color-scheme:dark){html[data-theme="auto"]{--s1:#7aa7ff;--s2:#22d3ee;--s3:#a78bfa;--s4:#f472b6;--s5:#818cf8;--s6:#94a3b8}}
.s1{--series:var(--s1)}.s2{--series:var(--s2)}.s3{--series:var(--s3)}.s4{--series:var(--s4)}.s5{--series:var(--s5)}.s6{--series:var(--s6)}
*{box-sizing:border-box}
@media (prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.6 var(--sans);-webkit-font-smoothing:antialiased}
.ico{width:16px;height:16px;flex:none;display:block}
.page{width:100%;max-width:1200px;margin:0 auto;padding:20px 26px 56px}
.topbar{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:12px;padding:10px 26px;margin:0;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--border)}
.crumb{display:flex;align-items:center;gap:8px;min-width:0;flex:1}
.crumb-no{font:600 11px/1 var(--mono);color:var(--accent);background:var(--accent-soft);border-radius:6px;padding:5px 7px;flex:none}
.crumb-group{font-size:11.5px;color:var(--muted);white-space:nowrap;flex:none;padding-right:8px;border-right:1px solid var(--border)}
.crumb-label{font-size:13.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.btn.sb-toggle{display:none}
.sb-toggle svg{width:16px;height:16px}
.brand{display:flex;align-items:center;gap:10px;font-weight:600;font-size:13px;color:var(--muted);letter-spacing:.02em;min-width:0}
.brand-mark{width:30px;height:30px;border-radius:9px;background:linear-gradient(135deg,var(--accent),color-mix(in srgb,var(--accent) 60%,#7c3aed));display:grid;place-items:center;flex:none;box-shadow:0 4px 12px -4px color-mix(in srgb,var(--accent) 60%,transparent)}
.brand-mark svg{width:17px;height:17px;display:block;color:#fff}
.top-actions{display:flex;gap:8px;flex-wrap:wrap}
.btn{appearance:none;border:1px solid var(--border);background:var(--card);color:var(--text);border-radius:9px;padding:7px 12px;font:13px/1 var(--sans);cursor:pointer;display:inline-flex;align-items:center;gap:6px;min-height:34px}
.btn:hover{border-color:var(--accent);color:var(--accent)}
.btn svg{width:14px;height:14px}
.btn-sm{padding:5px 10px;min-height:30px;font-size:12px}
.badge{display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:3px 9px;font-size:12px;font-weight:600;line-height:1.5;white-space:nowrap}
.badge-danger{background:var(--danger-bg);color:var(--danger)}
.badge-warn{background:var(--warn-bg);color:var(--warn)}
.badge-ok{background:var(--ok-bg);color:var(--ok)}
.badge-info{background:var(--info-bg);color:var(--info)}
.badge-muted{background:var(--card-2);color:var(--muted);border:1px solid var(--border)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--muted);flex:none;display:inline-block}
.dot-ok{background:var(--ok)}.dot-danger{background:var(--danger)}.dot-warn{background:var(--warn)}.dot-info{background:var(--info)}
.chip{display:inline-flex;align-items:center;border:1px solid var(--border);background:var(--card-2);border-radius:6px;padding:2px 8px;font-size:12px;color:var(--muted);white-space:nowrap}
.tone-ok{--tone:var(--ok)}.tone-warn{--tone:var(--warn)}.tone-danger{--tone:var(--danger)}.tone-muted{--tone:var(--muted)}.tone-info{--tone:var(--info)}

/* ---------- Layer 01: verdict hero ---------- */
.hero{position:relative;overflow:hidden;scroll-margin-top:76px;display:grid;grid-template-columns:minmax(0,1.55fr) minmax(320px,1fr);gap:24px;align-items:start;background:radial-gradient(120% 140% at 0% 0%,color-mix(in srgb,var(--tone) 14%,transparent) 0%,transparent 58%),radial-gradient(90% 120% at 100% 0%,color-mix(in srgb,var(--accent) 12%,transparent) 0%,transparent 60%),var(--card);border:1px solid var(--border);border-radius:18px;box-shadow:var(--shadow);padding:26px;margin-bottom:18px;border-top:4px solid var(--tone,var(--border));scroll-margin-top:16px}
.hero.level-danger{--tone:var(--danger)}.hero.level-warn{--tone:var(--warn)}.hero.level-ok{--tone:var(--ok)}.hero.level-muted{--tone:var(--muted)}
.eyebrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.layer-chip{font:600 11px/1 var(--sans);letter-spacing:.04em;color:var(--accent);background:var(--accent-soft);padding:5px 9px;border-radius:6px}
.kind{font-size:12px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--muted)}
h1{font-size:27px;line-height:1.26;margin:0 0 12px;font-weight:680;letter-spacing:-.015em;overflow-wrap:anywhere}
.headline{font-size:17px;font-weight:600;margin:0 0 10px;line-height:1.45;overflow-wrap:anywhere;padding-left:12px;border-left:3px solid var(--tone,var(--accent))}
.summary{color:var(--muted);margin:0;font-size:14px;line-height:1.7;overflow-wrap:anywhere}
.meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px 16px;margin:18px 0 0;padding:14px 0 0;border-top:1px solid var(--border)}
.meta-item{min-width:0}
.meta-item.span-2{grid-column:span 2}
.meta-item dt{font-size:11px;color:var(--muted);letter-spacing:.03em;margin-bottom:2px;text-transform:uppercase}
.meta-item dd{margin:0;font-size:12.5px;overflow-wrap:anywhere}
.mono{font-family:var(--mono);font-size:12px}
.snapshot{background:color-mix(in srgb,var(--card) 84%,transparent);border:1px solid var(--border);border-radius:16px;padding:18px;display:flex;flex-direction:column;gap:16px;min-width:0}
.snapshot-head{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600;color:var(--muted);letter-spacing:.05em}
.snapshot-head .ico{color:var(--accent)}
.health{position:relative;display:grid;grid-template-columns:104px minmax(0,1fr);gap:14px;align-items:start;background:var(--card);border:1px solid var(--border);border-radius:14px;padding:12px 14px}
.health-ring-link{position:relative;display:block;text-decoration:none;color:inherit}
.health-ring{width:104px;height:104px;display:block}
.health-track{fill:none;stroke:var(--card-2);stroke-width:10}
.health-value{fill:none;stroke:var(--tone);stroke-width:10;stroke-linecap:round}
.health-center{position:absolute;left:14px;top:12px;width:104px;height:104px;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none}
.health-score{font-size:30px;font-weight:700;line-height:1;letter-spacing:-.02em;color:var(--tone)}
.health-max{font-size:11px;color:var(--muted);margin-top:2px}
.health-meta{min-width:0}
.health-label{font-size:11.5px;color:var(--muted);letter-spacing:.04em}
.health-grade{display:inline-block;margin-top:4px;font-size:15px;font-weight:650;color:var(--tone)}
.health-note{font-size:11.5px;color:var(--muted);margin-top:5px;line-height:1.5;overflow-wrap:anywhere}
.health-why{margin-top:8px}
.health-why summary{cursor:pointer;font-size:11.5px;color:var(--accent);list-style:none;font-weight:600;display:inline-flex;align-items:center;gap:4px}
.health-why summary::-webkit-details-marker{display:none}
.health-why summary::before{content:"+";font-weight:700}
.health-why[open] summary::before{content:"−"}
.health-why-body{margin-top:8px;display:flex;flex-direction:column;gap:8px}
.health-bar{display:flex;height:8px;border-radius:99px;overflow:hidden;background:var(--card-2);border:1px solid var(--border)}
.health-bar-keep{background:var(--tone);display:block;height:100%}
.health-bar-cut{background:color-mix(in srgb,var(--danger) 55%,var(--card-2));display:block;height:100%}
.health-rows{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.health-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;align-items:baseline;font-size:11.5px;line-height:1.45}
.health-row-label{color:var(--accent);text-decoration:none;font-weight:600;white-space:nowrap}
.health-row-label:hover{text-decoration:underline}
.health-row-detail{color:var(--muted);min-width:0;overflow-wrap:anywhere}
.health-row-detail em{font-style:normal;opacity:.75;margin-left:6px}
.health-row-penalty{font:600 11.5px/1 var(--mono);color:var(--muted);white-space:nowrap}
.health-row-penalty.hit{color:var(--danger)}
.health-foot{font-size:11px;color:var(--muted);margin:0;line-height:1.5}
.kpis{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.kpi{position:relative;background:var(--card);border:1px solid var(--border);border-radius:12px;padding:11px 13px 11px 15px;min-width:0;overflow:hidden}
.kpi::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--tone,var(--accent));opacity:.8}
.kpi-label{font-size:11.5px;color:var(--muted);margin-bottom:3px}
.kpi-value{font-size:24px;font-weight:680;line-height:1.15;letter-spacing:-.015em}
.kpi-value small{font-size:13px;color:var(--muted);font-weight:500}
.kpi-sub{font-size:11.5px;color:var(--muted);margin-top:3px;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.confidence .kpi-label{margin-bottom:6px}
.meter{height:6px;border-radius:99px;background:var(--card-2);border:1px solid var(--border);overflow:hidden}
.meter span{display:block;height:100%;background:linear-gradient(90deg,color-mix(in srgb,var(--accent) 65%,transparent),var(--accent));border-radius:99px}
.snapshot-sources{padding-top:12px;border-top:1px solid var(--border)}
.hero-sources{margin-top:16px;padding-top:14px;border-top:1px solid var(--border)}
.snapshot-label{font-size:11px;font-weight:600;color:var(--muted);letter-spacing:.05em;margin-bottom:8px}
.source-list{display:flex;flex-direction:column;gap:9px}
.source-row{display:flex;gap:8px;align-items:flex-start}
.source-row .dot{margin-top:5px}
.source-info{min-width:0}
.source-name{font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.source-state{font-size:11px;font-weight:500;color:var(--muted)}
.source-note{font-size:11.5px;color:var(--muted);margin-top:1px;overflow-wrap:anywhere}

/* ---------- App shell: full-height sidebar + independent content ---------- */
.app{display:grid;grid-template-columns:272px minmax(0,1fr);align-items:start;min-height:100vh}
.sidebar{position:sticky;top:0;height:100vh;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:16px;padding:16px 14px 18px;background:var(--card);border-right:1px solid var(--border);scrollbar-width:thin}
.sb-brand{padding:0 4px}
.sb-report{background:var(--card-2);border:1px solid var(--border);border-radius:14px;padding:12px 13px;display:flex;flex-direction:column;gap:7px}
.sb-kind{font-size:11px;color:var(--muted);letter-spacing:.05em}
.sb-title{font-size:13.5px;font-weight:650;line-height:1.45;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.sb-badges{display:flex;gap:6px;flex-wrap:wrap}
.sb-health{display:flex;align-items:baseline;gap:6px;font-size:11.5px;color:var(--muted);border-top:1px solid var(--border);padding-top:8px}
.sb-health b{font:700 17px/1 var(--sans);color:var(--tone)}
.sb-nav{display:flex;flex-direction:column;min-height:0}
.rail-label{font-size:11px;font-weight:600;letter-spacing:.08em;color:var(--muted);text-transform:uppercase;padding:0 8px;margin-bottom:6px}
.toc{display:flex;flex-direction:column;gap:2px}
.toc-group{display:flex;flex-direction:column}
.toc-group-head{display:flex;align-items:center;gap:6px;width:100%;padding:8px 10px;border:0;border-radius:10px;background:transparent;color:var(--text);font:600 13px/1.35 var(--sans);text-align:left;cursor:pointer}
.toc-group-head:hover{background:var(--card-2)}
.toc-group-head:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.toc-chev{display:inline-flex;flex:none;color:var(--muted);transition:transform .18s ease}
.toc-chev .ico{width:13px;height:13px}
.toc-group.open .toc-chev{transform:rotate(90deg)}
.toc-group-label{flex:none}
.toc-group-hint{flex:1;min-width:0;font-weight:400;font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.toc-group-badge{font-weight:600}
.toc-group.open .toc-group-hint,.toc-group.open .toc-group-badge{display:none}
.toc-group-body{display:none;flex-direction:column;gap:2px;padding:2px 0 6px 12px;margin-left:9px;border-left:1px solid var(--border)}
.toc-group.open .toc-group-body{display:flex}
.toc-group-body .toc-item{padding:6px 9px;font-size:12.5px}
.toc-group-body .toc-item.active::before{left:-13px;top:6px;bottom:6px}
.toc-item{position:relative;display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;color:var(--muted);text-decoration:none;font-size:13px;border:1px solid transparent;line-height:1.35}
.toc-item:hover{background:var(--card-2);color:var(--text)}
.toc-item.active{background:var(--accent-soft);color:var(--accent);font-weight:600;border-color:color-mix(in srgb,var(--accent) 24%,transparent)}
.toc-item.active::before{content:"";position:absolute;left:-14px;top:8px;bottom:8px;width:3px;border-radius:0 3px 3px 0;background:var(--accent)}
.toc-no{font:600 11px/1 var(--mono);opacity:.7;flex:none}
.toc-label{flex:1;min-width:0}
.toc-badge{font:600 10.5px/1 var(--sans);background:var(--card);border:1px solid var(--border);border-radius:999px;padding:2px 6px;color:var(--muted);flex:none}
.toc-item.active .toc-badge{background:var(--card);color:var(--accent);border-color:transparent}
.rail-legend{display:flex;flex-direction:column;gap:7px;padding:12px 10px 0;border-top:1px solid var(--border);margin-top:auto}
.rail-legend .rail-label{padding:0;margin-bottom:2px}
.legend-row{display:flex;align-items:center;gap:8px;font-size:11.5px;color:var(--muted)}
.main{min-width:0;display:block}
.content{min-width:0;display:flex;flex-direction:column;gap:16px}
.scrim{position:fixed;inset:0;z-index:35;background:rgba(9,13,20,.46);opacity:0;pointer-events:none;transition:opacity .2s ease}
.scrim.show{opacity:1;pointer-events:auto}

/* ---------- Layer shell ---------- */
.layer{background:var(--card);border:1px solid var(--border);border-radius:18px;box-shadow:var(--shadow);padding:22px 24px;scroll-margin-top:76px}
.layer-head{display:flex;gap:14px;align-items:flex-start;padding-bottom:14px;margin-bottom:18px;border-bottom:1px solid var(--border)}
.layer-no{font:600 11.5px/1 var(--mono);color:var(--accent);background:var(--accent-soft);border-radius:9px;padding:7px 8px;letter-spacing:.03em;flex:none;margin-top:2px}
.layer-heading{flex:1;min-width:0}
.layer-kicker{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--muted);letter-spacing:.05em;margin-bottom:3px}
.layer-kicker .ico{width:14px;height:14px;color:var(--accent)}
h2{font-size:19px;margin:0;font-weight:650;letter-spacing:-.01em;line-height:1.35}
.layer-lead{margin:4px 0 0;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.layer-meta{flex:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.section-note{font-size:12px;color:var(--muted)}
h3{font-size:14px;margin:0;font-weight:600;line-height:1.45;overflow-wrap:anywhere}
h4{font-size:11.5px;margin:0 0 6px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}
.empty{color:var(--muted);font-size:13px;margin:0}
.count-pill{font-size:11.5px;color:var(--muted);border:1px solid var(--border);background:var(--card-2);border-radius:999px;padding:2px 9px;white-space:nowrap}
.sub-head{display:flex;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap}
.sub-head .ico{color:var(--accent)}
.sub-head h3{font-size:14px;white-space:nowrap}
.trend-block{margin-bottom:20px}
.topo-block{grid-column:1 / -1;margin-top:4px;padding-top:18px;border-top:1px solid var(--border)}

/* ---------- signal mix ---------- */
.mix{margin-bottom:18px}
.mix-bar{display:flex;height:10px;border-radius:99px;overflow:hidden;background:var(--card-2);border:1px solid var(--border)}
.mix-seg{display:block;height:100%}
.seg-danger{background:var(--danger)}.seg-ok{background:var(--ok)}.seg-muted{background:var(--muted);opacity:.45}
.mix-legend{display:flex;gap:16px;flex-wrap:wrap;margin-top:9px}
.mix-item{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)}
.mix-item b{color:var(--text);font-weight:650}
.mix-item em{font-style:normal;opacity:.75}
.mix-dot{width:8px;height:8px;border-radius:3px;display:inline-block}

/* ---------- Layer 02: signals ---------- */
.sig-group + .sig-group{margin-top:18px}
.sig-group-head{display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:12px;font-weight:600;color:var(--muted)}
.sig-group-head .dot{width:7px;height:7px}
.sig-group-count{font-weight:500;opacity:.85}
.signal-panel{border:1px solid var(--border);border-radius:14px;overflow:hidden;background:var(--card)}
.signal-row{padding:14px 16px;position:relative}
.signal-row + .signal-row{border-top:1px solid var(--border)}
.signal-row.is-breached{box-shadow:inset 3px 0 0 var(--danger)}
.signal-row.is-ok{box-shadow:inset 3px 0 0 var(--ok)}
.signal-row-main{display:grid;grid-template-columns:minmax(170px,1.15fr) 152px minmax(150px,1fr) auto;gap:16px;align-items:center}
.signal-id{min-width:0}
.signal-source{font-size:11px;color:var(--muted);font-family:var(--mono);margin-top:3px;overflow-wrap:anywhere}
.signal-metric{min-width:0}
.signal-value{font-size:23px;font-weight:680;line-height:1.15;letter-spacing:-.015em}
.signal-threshold{font-size:11px;color:var(--muted);margin-top:3px;white-space:nowrap}
.signal-bar-cell{min-width:0}
.signal-status{text-align:right}
.signal-evidence{margin:8px 0 0;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.bar-track{position:relative;height:8px;border-radius:99px;background:var(--card-2);border:1px solid var(--border);overflow:hidden}
.bar-fill{height:100%;border-radius:99px}
.bar-fill.danger{background:linear-gradient(90deg,color-mix(in srgb,var(--danger) 55%,transparent),var(--danger))}
.bar-fill.ok{background:linear-gradient(90deg,color-mix(in srgb,var(--ok) 50%,transparent),var(--ok))}
.bar-threshold{position:absolute;top:-1px;bottom:-1px;width:2px;background:var(--text);opacity:.55}
.bar-scale{position:relative;display:flex;justify-content:space-between;font-size:10px;color:var(--muted);margin-top:4px;height:13px}
.bar-thr-label{position:absolute;transform:translateX(-50%);color:var(--text);opacity:.8;font-weight:600}
.bar-empty{font-size:12px;color:var(--muted)}
.spark{display:flex;align-items:center;gap:8px;margin-top:6px}
.spark svg{width:96px;height:24px;overflow:visible}
.spark-line{fill:none;stroke:var(--ok);stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}
.spark-line.danger{stroke:var(--danger)}
.spark-dot{fill:var(--ok)}
.spark-dot.danger{fill:var(--danger)}
.spark-range{font-size:10.5px;color:var(--muted);white-space:nowrap}
.note-details{margin-top:16px;border-top:1px dashed var(--border);padding-top:12px}
.note-details summary{cursor:pointer;font-size:12.5px;font-weight:600;color:var(--muted)}
.note-details summary:hover{color:var(--accent)}
.note-details ul{margin:8px 0 0;padding-left:18px;font-size:12.5px;color:var(--muted)}
.note-details li{margin-bottom:3px}

/* ---------- trend charts ---------- */
.chart-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:12px}
.chart-card{margin:0;border:1px solid var(--border);border-radius:14px;background:var(--card);padding:14px 16px;color:var(--series,var(--tone));display:flex;flex-direction:column;gap:10px;min-width:0}
.chart-head{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto auto;gap:14px;align-items:center}
.chart-title{display:flex;align-items:center;gap:7px;font-size:13.5px;font-weight:650;color:var(--text);min-width:0;flex-wrap:wrap}
.chart-title span{overflow-wrap:anywhere}
.chart-title .ico{color:var(--series)}
.series-dot{width:9px;height:9px;border-radius:3px;background:var(--series);flex:none;display:inline-block}
.chart-stat{display:flex;flex-direction:column;align-items:flex-end;font-size:11px;color:var(--muted);line-height:1.35}
.chart-stat b{font-size:13px;color:var(--text);font-weight:650;white-space:nowrap}
.chart-body{position:relative}
.chart{width:100%;height:auto;display:block;overflow:visible}
.chart-grid-line,.chart-grid{stroke:var(--border);stroke-width:1;stroke-dasharray:3 4}
.chart-base{stroke:var(--border);stroke-width:1}
.chart-line{fill:none;stroke:currentColor;stroke-width:2.2;stroke-linejoin:round;stroke-linecap:round}
.chart-area{stroke:none}
.chart-thr{stroke:var(--text);stroke-width:1.2;stroke-dasharray:5 4;opacity:.5}
.chart-thr-label{font:600 10.5px var(--sans);fill:var(--muted)}
.chart-axis{font:10.5px var(--mono);fill:var(--muted)}
.chart-dot{fill:var(--card);stroke:currentColor;stroke-width:2;cursor:pointer}
.chart-dot.dense{stroke-width:1.4;opacity:.85}
.chart-dot.last{stroke-width:2.4}
.chart-dot.is-hover{fill:currentColor;stroke:var(--card);stroke-width:2}
.chart-cursor{stroke:var(--muted);stroke-width:1;stroke-dasharray:2 3;opacity:0;pointer-events:none}
.chart-card.is-synced .chart-cursor{opacity:.75}
.chart-thr.breach{stroke:var(--danger);opacity:.85}
.chart-thr-label.breach{fill:var(--danger)}
.chart-readout{font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.chart-readout.active{color:var(--text);font-weight:600}
.chart-foot{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:2px}
.chart-note{font-size:11.5px;color:var(--muted);overflow-wrap:anywhere}
.sub-note{font-size:11.5px;color:var(--muted)}

/* ---------- topology ---------- */
.topo{display:flex;align-items:stretch;gap:8px;flex-wrap:wrap}
.topo-node{flex:1 1 176px;min-width:0;display:flex;gap:10px;align-items:flex-start;background:var(--card);border:1px solid var(--border);border-top:3px solid var(--tone);border-radius:12px;padding:12px 14px;position:relative}
.topo-icon{width:32px;height:32px;border-radius:9px;background:color-mix(in srgb,var(--tone) 14%,transparent);color:var(--tone);display:grid;place-items:center;flex:none}
.topo-icon .ico{width:18px;height:18px}
.topo-body{min-width:0;flex:1}
.topo-label{font-size:13px;font-weight:650;padding-right:44px;line-height:1.35}
.topo-role{font-size:11px;color:var(--muted);font-family:var(--mono);margin-top:3px;overflow-wrap:anywhere}
.topo-detail{font-size:12px;color:var(--muted);margin-top:5px;line-height:1.5;overflow-wrap:anywhere}
.topo-status{position:absolute;right:10px;top:10px;font-size:10.5px;font-weight:600;color:var(--tone);background:color-mix(in srgb,var(--tone) 12%,transparent);border-radius:999px;padding:1px 7px;white-space:nowrap}
.topo-link{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;min-width:50px;color:var(--tone);flex:none}
.topo-line{width:26px;height:2px;border-radius:2px;background:repeating-linear-gradient(90deg,currentColor 0 5px,transparent 5px 9px);opacity:.75}
.topo-link-label{font-size:10.5px;color:var(--muted);white-space:nowrap}
.topo-arrow{width:14px;height:14px}
.topo-sums{display:inline-flex;gap:10px;flex-wrap:wrap}
.topo-sum{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;color:var(--muted)}
.topo-sum i{width:7px;height:7px;border-radius:2px;background:var(--tone);display:inline-block}
.topo-metrics{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0 0}
.topo-metric{display:flex;flex-direction:column;gap:1px;background:var(--card-2);border:1px solid var(--border);border-left:2px solid var(--tone);border-radius:7px;padding:4px 7px;min-width:0}
.topo-metric dt{font-size:10px;color:var(--muted);white-space:nowrap}
.topo-metric dd{margin:0;font:600 11.5px/1.3 var(--mono);color:var(--text);white-space:nowrap}

/* ---------- Layer 03: hypotheses ---------- */
.matrix{margin-bottom:16px}
.matrix-scroll{overflow-x:auto;border:1px solid var(--border);border-radius:12px;background:var(--card)}
.mx-table{border-collapse:collapse;width:100%;font-size:12px}
.mx-table th,.mx-table td{padding:7px 8px;text-align:center;border-bottom:1px solid var(--border)}
.mx-table thead th{font:600 11px/1 var(--mono);color:var(--muted);background:var(--card-2);white-space:nowrap}
.mx-table thead th a{color:var(--accent);text-decoration:none}
.mx-table thead th a:hover{text-decoration:underline}
.mx-table tbody tr:last-child th,.mx-table tbody tr:last-child td{border-bottom:0}
.mx-table th[scope="row"]{text-align:left;font-weight:500;min-width:180px}
.mx-row{display:flex;align-items:center;gap:7px;color:var(--text);text-decoration:none}
.mx-row:hover{color:var(--accent)}
.mx-rank{font:600 11px/1 var(--mono);color:var(--muted);flex:none}
.mx-cell{display:inline-block;width:16px;height:16px;border-radius:5px;border:1px solid var(--border);background:var(--card-2);vertical-align:middle}
a.mx-cell.on{background:var(--accent);border-color:var(--accent)}
a.mx-cell.on:hover{box-shadow:0 0 0 3px var(--accent-soft)}
.mx-cover{white-space:nowrap;min-width:86px}
.mx-cover b{font:600 11.5px/1 var(--mono);color:var(--text);display:block;margin-bottom:4px}
.mx-bar{display:block;height:4px;border-radius:99px;background:var(--card-2);overflow:hidden}
.mx-bar i{display:block;height:100%;background:var(--accent)}
.mx-orphan{margin:8px 0 0;font-size:11.5px;color:var(--muted)}
.mx-orphan a{color:var(--accent);text-decoration:none;font-family:var(--mono)}
.mx-orphan a:hover{text-decoration:underline}
.hyp-list{display:flex;flex-direction:column;gap:12px}
.hyp-card{display:grid;grid-template-columns:40px minmax(0,1fr);gap:14px;border:1px solid var(--border);border-radius:14px;padding:16px;background:var(--card)}
.hyp-card.primary{border-color:color-mix(in srgb,var(--accent) 38%,var(--border));box-shadow:inset 3px 0 0 var(--accent);background:linear-gradient(90deg,color-mix(in srgb,var(--accent) 5%,transparent),transparent 40%)}
.hyp-rank{width:34px;height:34px;border-radius:10px;background:var(--card-2);border:1px solid var(--border);display:grid;place-items:center;font:600 12px/1 var(--mono);color:var(--muted);margin-top:1px}
.hyp-card.primary .hyp-rank{background:var(--accent-soft);border-color:transparent;color:var(--accent)}
.hyp-body{min-width:0}
.hyp-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start;margin-bottom:8px}
.hyp-head h3{font-size:15px}
.hyp-card .meter{margin-bottom:14px}
.hyp-cols{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.hyp-cols.single{grid-template-columns:1fr}
.hyp-col{min-width:0;background:var(--card-2);border:1px solid var(--border);border-radius:10px;padding:10px 12px}
.hyp-col ul{margin:0;padding:0;list-style:none;font-size:12.5px;color:var(--muted)}
.hyp-col li{position:relative;padding-left:17px;margin-bottom:5px;overflow-wrap:anywhere;line-height:1.55}
.hyp-col li:last-child{margin-bottom:0}
.hyp-col li::before{position:absolute;left:0;top:0;font-weight:700;font-size:11.5px}
.hyp-col .basis li::before{content:"✓";color:var(--ok)}
.hyp-col .missing li::before{content:"!";color:var(--warn);left:3px}
.hyp-col.missing-col h4{color:var(--warn)}
.hyp-next{display:grid;grid-template-columns:auto minmax(0,1fr);gap:10px;align-items:start;margin-top:12px;background:var(--accent-soft);border-radius:10px;padding:10px 12px}
.hyp-next-label{font-size:11.5px;font-weight:600;color:var(--accent);white-space:nowrap;padding-top:1px}
.hyp-next p{margin:0;font-size:12.5px;overflow-wrap:anywhere;line-height:1.55}
details.more{margin-top:2px}
details.more > summary{cursor:pointer;font-size:12.5px;font-weight:600;color:var(--accent);padding:4px 0 8px}

/* ---------- Layer 04: evidence ---------- */
.ev-toolbar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px}
.filter-row{display:flex;gap:6px;flex-wrap:wrap}
.filter-btn{appearance:none;border:1px solid var(--border);background:var(--card);color:var(--muted);border-radius:999px;padding:4px 11px;font:12px/1.5 var(--sans);cursor:pointer;display:inline-flex;align-items:center;gap:6px}
.filter-btn:hover{color:var(--text)}
.filter-btn.active{background:var(--accent-soft);border-color:var(--accent);color:var(--accent);font-weight:600}
.filter-count{font-size:11px;background:var(--card-2);border:1px solid var(--border);border-radius:999px;padding:0 5px;line-height:1.5;color:var(--muted)}
.filter-btn.active .filter-count{background:var(--card);border-color:transparent;color:var(--accent)}
.ev-group + .ev-group{margin-top:18px}
.ev-group-head{display:flex;align-items:center;gap:8px;margin-bottom:8px}
.ev-group-name{font-size:13px;font-weight:650}
.ev-group-count{font-size:11.5px;color:var(--muted)}
.ev-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:10px}
.ev-card{border:1px solid var(--border);border-left:3px solid var(--ok);border-radius:12px;padding:12px 14px;background:var(--card);display:flex;flex-direction:column;gap:5px;min-width:0}
.ev-card.status-warn{border-left-color:var(--warn)}
.ev-card.status-error{border-left-color:var(--danger)}
.ev-card.status-missing{border-left-color:var(--muted)}
.ev-card-head{display:flex;justify-content:space-between;gap:8px;align-items:flex-start}
.ev-tool{font:600 12px/1.45 var(--mono);overflow-wrap:anywhere;min-width:0}
.ev-no{display:inline-block;font:600 10.5px/1 var(--mono);color:var(--muted);background:var(--card-2);border:1px solid var(--border);border-radius:5px;padding:2px 4px;margin-right:6px}
.ev-time{font-size:11px;color:var(--muted);font-family:var(--mono)}
.ev-summary{margin:0;font-size:13px;overflow-wrap:anywhere;line-height:1.55}
.ev-detail{margin-top:2px}
.ev-detail summary{cursor:pointer;font-size:12px;color:var(--accent);list-style:none;font-weight:500}
.ev-detail summary::-webkit-details-marker{display:none}
.ev-detail summary::before{content:"▸ ";font-size:11px}
.ev-detail[open] summary::before{content:"▾ "}
.detail-pre{white-space:pre-wrap;word-break:break-word;font:12px/1.55 var(--mono);margin:8px 0 0;max-height:260px;overflow:auto;background:var(--card-2);border:1px solid var(--border);border-radius:8px;padding:10px}

/* ---------- Layer 05: timeline ---------- */
.timeline{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.tl-strip{margin-bottom:16px}
.tl-strip-track{position:relative;height:22px;border-radius:8px;background:var(--card-2);border:1px solid var(--border)}
.tl-tick{position:absolute;top:3px;width:4px;height:14px;margin-left:-2px;border-radius:2px;background:var(--info);text-decoration:none}
.tl-tick.tl-ok{background:var(--ok)}.tl-tick.tl-warn{background:var(--warn)}.tl-tick.tl-error{background:var(--danger)}
.tl-tick:hover{box-shadow:0 0 0 3px var(--accent-soft)}
.tl-strip-axis{display:flex;justify-content:space-between;font:10.5px/1.5 var(--mono);color:var(--muted);margin-top:5px}
.tl-span{position:absolute;top:22px;bottom:-12px;width:6px;border-radius:3px;background:color-mix(in srgb,var(--info) 30%,transparent);left:50%;transform:translateX(-50%)}
.tl-ok .tl-span{background:color-mix(in srgb,var(--ok) 30%,transparent)}
.tl-warn .tl-span{background:color-mix(in srgb,var(--warn) 30%,transparent)}
.tl-error .tl-span{background:color-mix(in srgb,var(--danger) 30%,transparent)}
.tl-duration{font-size:11px;color:var(--muted);font-family:var(--mono)}
.tl-item{display:grid;grid-template-columns:88px 18px minmax(0,1fr);gap:10px;padding-bottom:12px}
.tl-item:last-child{padding-bottom:0}
.tl-time{font:11px/1.6 var(--mono);color:var(--muted);text-align:right;padding-top:10px;white-space:nowrap}
.tl-rail{position:relative;display:flex;justify-content:center}
.tl-rail::before{content:"";position:absolute;top:12px;bottom:-22px;width:2px;background:var(--border);left:50%;transform:translateX(-50%)}
.tl-item:last-child .tl-rail::before{display:none}
.tl-dot{width:10px;height:10px;border-radius:50%;background:var(--info);margin-top:13px;z-index:1;box-shadow:0 0 0 3px var(--card);position:relative}
.tl-ok .tl-dot{background:var(--ok)}
.tl-warn .tl-dot{background:var(--warn)}
.tl-error .tl-dot{background:var(--danger)}
.tl-card{background:var(--card-2);border:1px solid var(--border);border-radius:10px;padding:10px 12px;min-width:0}
.tl-warn .tl-card{border-left:3px solid var(--warn)}
.tl-error .tl-card{border-left:3px solid var(--danger)}
.tl-ok .tl-card{border-left:3px solid var(--ok)}
.tl-title{font-weight:600;font-size:13.5px;overflow-wrap:anywhere}
.tl-detail{margin:4px 0 0;font-size:12.5px;color:var(--muted);overflow-wrap:anywhere;line-height:1.55}
.tl-meta{display:flex;gap:6px;align-items:center;margin-top:7px;flex-wrap:wrap}
.tl-kind{font-size:11px;padding:1px 7px}

/* ---------- Layer 06: gaps ---------- */
.gap-list{display:flex;flex-direction:column;gap:8px}
.gap-item{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:10px;background:var(--warn-bg);border:1px solid color-mix(in srgb,var(--warn) 22%,transparent)}
.gap-no{width:20px;height:20px;border-radius:50%;background:var(--warn);color:var(--card);font:700 11px/20px var(--sans);text-align:center;flex:none;margin-top:1px}
.gap-item p{margin:0;font-size:13px;overflow-wrap:anywhere;line-height:1.55}

/* ---------- Layer 07: repair plan ---------- */
.phase + .phase{margin-top:20px}
.phase-head{display:flex;align-items:center;gap:10px;margin-bottom:10px;flex-wrap:wrap}
.phase-name{font-size:13px;font-weight:650}
.phase-count{font-size:11px;color:var(--muted);border:1px solid var(--border);background:var(--card-2);border-radius:999px;padding:1px 8px}
.phase-note{font-size:12px;color:var(--muted)}
.phase-list{display:flex;flex-direction:column;gap:10px}
.action-card{display:grid;grid-template-columns:28px minmax(0,1fr);gap:12px;border:1px solid var(--border);border-left:3px solid var(--ok);border-radius:12px;padding:14px 16px;background:var(--card)}
.action-card.risk-write{border-left-color:var(--warn)}
.action-card.risk-deploy,.action-card.risk-hardware{border-left-color:var(--danger)}
.action-num{width:26px;height:26px;border-radius:50%;background:var(--card-2);border:1px solid var(--border);display:grid;place-items:center;font-size:12px;font-weight:600;flex:none;margin-top:1px}
.action-body{min-width:0}
.action-head{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:flex-start;margin-bottom:6px}
.action-badges{display:flex;gap:6px;flex-wrap:wrap}
.action-detail{margin:0 0 8px;color:var(--muted);font-size:12.5px;overflow-wrap:anywhere;line-height:1.55}
.command-box{display:flex;gap:8px;align-items:center;background:var(--card-2);border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin-top:8px}
.command-box code{font:12px/1.5 var(--mono);flex:1;min-width:0;overflow-wrap:anywhere}
.copy-btn{appearance:none;border:1px solid var(--border);background:var(--card);color:var(--muted);border-radius:6px;padding:3px 8px;font:12px var(--sans);cursor:pointer;flex:none}
.copy-btn:hover{color:var(--accent);border-color:var(--accent)}

/* ---------- Layer 08: raw ---------- */
.raw-details summary{cursor:pointer;font-size:13px;font-weight:600;color:var(--accent);padding:2px 0 10px}
.raw-pre{white-space:pre-wrap;word-break:break-word;font:12px/1.6 var(--mono);background:var(--card-2);border:1px solid var(--border);border-radius:12px;padding:14px;max-height:480px;overflow:auto;margin:0}
.footer{margin-top:22px;padding-top:14px;border-top:1px solid var(--border);display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;color:var(--muted);font-size:12px}
.toast{position:fixed;left:50%;bottom:24px;transform:translate(-50%,10px);background:var(--text);color:var(--bg);padding:8px 14px;border-radius:8px;font-size:13px;opacity:0;pointer-events:none;transition:opacity .15s,transform .15s;z-index:20}
.toast.show{opacity:1;transform:translate(-50%,0)}

/* ---------- navigation: anchors, cross refs, jump chips ---------- */
[data-anchor]{scroll-margin-top:84px}
.is-target{outline:2px solid var(--accent);outline-offset:-2px;animation:target-fade 2.2s ease-out forwards}
@keyframes target-fade{0%,55%{outline-color:var(--accent)}100%{outline-color:transparent}}
.refs{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.ref-chip{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--border);background:var(--card-2);border-radius:999px;padding:2px 9px;font-size:11.5px;line-height:1.6;color:var(--accent);text-decoration:none;max-width:100%}
.ref-chip{max-width:min(100%,420px)}
.ref-kind{flex:none;font-weight:600;color:var(--text);opacity:.72}
.ref-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.ref-chip .ico{width:12px;height:12px}
.ref-chip:hover{background:var(--accent-soft);border-color:var(--accent)}
.chip-link{color:var(--accent);text-decoration:none;cursor:pointer}
.chip-link:hover{background:var(--accent-soft);border-color:var(--accent)}
.signal-source.chip-link{display:inline-flex;align-items:center;gap:5px}
.signal-source.chip-link .ico{width:11px;height:11px}
a.kpi{display:block;text-decoration:none;color:inherit;transition:border-color .15s,box-shadow .15s,transform .15s}
a.kpi:hover{border-color:var(--accent);box-shadow:var(--shadow);transform:translateY(-1px)}
a.health{text-decoration:none;color:inherit;transition:border-color .15s}
a.health:hover{border-color:var(--accent)}
a.topo-node{text-decoration:none;color:inherit;transition:border-color .15s,box-shadow .15s}
a.topo-node:hover{border-color:var(--accent);box-shadow:var(--shadow)}
.topo-jump{position:absolute;right:10px;bottom:9px;display:inline-flex;align-items:center;gap:4px;font-size:10.5px;color:var(--accent)}
.topo-jump .ico{width:11px;height:11px}
a.source-row{text-decoration:none;color:inherit;border-radius:8px}
a.source-row:hover{background:var(--card-2)}
.gap-body{min-width:0;flex:1}
.back-top{color:var(--accent);text-decoration:none;font-weight:600}
.back-top:hover{text-decoration:underline}

@media (max-width:1020px){
  .app{grid-template-columns:minmax(0,1fr)}
  .sidebar{position:fixed;top:0;left:0;bottom:0;width:284px;max-width:84vw;height:100%;z-index:40;transform:translateX(-104%);transition:transform .22s ease;box-shadow:var(--shadow);border-right:1px solid var(--border)}
  .sidebar.open{transform:none}
  .btn.sb-toggle{display:inline-flex}
  .topbar{padding:9px 16px}
  .page{padding:16px 16px 44px}
  .hero{grid-template-columns:1fr;padding:20px}
  .content{gap:14px}
  .topo{flex-direction:column;align-items:stretch}
  .topo-link{min-width:0;flex-direction:row;justify-content:flex-start;padding:2px 0 2px 22px;gap:8px}
  .topo-line{width:22px}
}
@media (max-width:760px){
  .page{padding:14px 12px 40px}
  .topbar{padding:8px 12px;gap:8px}
  .top-actions{gap:6px}
  .top-actions .btn span{display:none}
  .top-actions .btn{padding:7px 9px}
  .crumb-label{font-size:13px}
  .crumb-group{display:none}
  h1{font-size:22px}
  .hero-main{min-width:0}
  .layer{padding:18px 16px}
  .layer-head{flex-wrap:wrap}
  .meta-grid{grid-template-columns:1fr 1fr}
  .meta-item.span-2{grid-column:span 2}
  .kpis{grid-template-columns:1fr 1fr}
  .health{grid-template-columns:88px minmax(0,1fr)}
  .health-ring{width:88px;height:88px}
  .health-center{width:88px;height:88px}
  .health-score{font-size:25px}
  .signal-row-main{grid-template-columns:minmax(0,1fr) auto;gap:8px 12px}
  .signal-id{grid-column:1;grid-row:1}
  .signal-status{grid-column:2;grid-row:1}
  .signal-metric{grid-column:1/-1;grid-row:2;display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
  .signal-threshold{white-space:normal}
  .signal-bar-cell{grid-column:1/-1;grid-row:3}
  .chart-grid{grid-template-columns:1fr}
  .chart-head{grid-template-columns:minmax(0,1fr) auto;gap:8px}
  .chart-stat:nth-child(3),.chart-stat:nth-child(4){display:none}
  .chart-head{grid-template-columns:minmax(0,1fr) auto auto;gap:10px}
  .mx-table th[scope="row"]{min-width:132px}
  .mx-table th,.mx-table td{padding:6px 5px}
  .mx-cover{min-width:52px}
  .mx-bar{display:none}
  .tl-time{font-size:10.5px}
  .hyp-card{grid-template-columns:34px minmax(0,1fr);gap:10px;padding:14px}
  .hyp-cols{grid-template-columns:1fr}
  .hyp-head{flex-direction:column;gap:6px}
  .tl-item{grid-template-columns:18px minmax(0,1fr);gap:8px}
  .tl-time{grid-column:2;grid-row:1;text-align:left;padding-top:0;margin-bottom:2px}
  .tl-rail{grid-column:1;grid-row:1 / span 2}
  .tl-rail::before{top:8px}
  .tl-dot{margin-top:5px}
  .tl-card{grid-column:2;grid-row:2}
  .ev-grid{grid-template-columns:1fr}
}
@media print{
  body{background:#fff}
  .topbar,.sidebar,.scrim,.sb-toggle,.ev-toolbar,.copy-btn,.toast,.chart-readout,.ref-chip,.topo-jump,.back-top{display:none!important}
  .app{display:block}
  .page{max-width:none;padding:0}
  .hero,.layer,.signal-panel,.hyp-card,.action-card,.ev-card,.tl-card{box-shadow:none}
  .layer{break-inside:avoid-page;border-color:#d0d5dd}
  .content{gap:12px}
}
</style>
</head>
<body>
<div class="app">
  <aside class="sidebar" id="sidebar" aria-label="报告导航">
    <div class="brand sb-brand">
      <span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 8V4M9 13h.01M15 13h.01M9 16.5c1.6 1 4.4 1 6 0"/></svg></span>
      RDK 平台 · 诊断报告
    </div>
    <div class="sb-report">
      <div class="sb-kind">${escapeHtml(kindLabel)}</div>
      <div class="sb-title">${escapeHtml(report.title)}</div>
      <div class="sb-badges"><span class="badge ${level.badge}">${level.label}</span>${confidenceBadge}</div>
      <a class="sb-health tone-${healthGrade(healthScore).tone}" href="#layer-signals" title="查看关键信号">健康指数 <b>${healthScore}</b> / 100 · ${escapeHtml(healthGrade(healthScore).label)}</a>
    </div>
    <nav class="sb-nav" aria-label="报告结构">
      <div class="rail-label">报告结构</div>
      <div class="toc">
        ${NAV_GROUPS.map(group => tocGroup(group, group.layers.map(id => {
          const [no, ...rest] = (LAYER_NAMES[id] || id).split(' ');
          return tocItem(id, no, rest.join(' ') || id, navBadges[id]);
        }), groupBadges[group.id])).join('\n        ')}
      </div>
    </nav>
    <div class="rail-legend">
      <div class="rail-label">图例</div>
      <div class="legend-row"><span class="dot dot-danger"></span>超过阈值 / 异常</div>
      <div class="legend-row"><span class="dot dot-ok"></span>阈值内 / 正常</div>
      <div class="legend-row"><span class="dot dot-warn"></span>证据缺口 / 需确认</div>
    </div>
  </aside>
  <div class="scrim" id="scrim" aria-hidden="true"></div>
  <div class="main">
    <header class="topbar">
      <button type="button" class="btn btn-sm sb-toggle" id="sbToggle" aria-label="打开报告导航" aria-expanded="false" aria-controls="sidebar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
      <div class="crumb" id="crumb" aria-live="polite"><span class="crumb-no">01</span><span class="crumb-group">判断</span><span class="crumb-label">结论</span></div>
      <div class="top-actions">
      <button type="button" class="btn" id="themeToggle" aria-label="切换主题"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v2M12 19v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M3 12h2M19 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/><circle cx="12" cy="12" r="4"/></svg><span id="themeLabel">深色</span></button>
      <button type="button" class="btn" id="copySummary"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg><span>复制摘要</span></button>
      <button type="button" class="btn" id="printBtn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg><span>打印 / PDF</span></button>
      </div>
    </header>
    <div class="page">
  <section class="hero level-${level.tone}" id="layer-verdict" data-layer="layer-verdict" aria-label="诊断结论">
    <div class="hero-main">
      <div class="eyebrow">
        <span class="layer-chip">01 · 结论</span>
        <span class="kind">${escapeHtml(kindLabel)}</span>
        <span class="badge ${level.badge}">${level.label}</span>
        ${confidenceBadge}
      </div>
      <h1>${escapeHtml(report.title)}</h1>
      <p class="headline">${escapeHtml(report.verdict.headline)}</p>
      ${report.verdict.summary ? `<p class="summary">${escapeHtml(report.verdict.summary)}</p>` : ''}
      ${metaHtml}
      ${report.sources.length ? `<div class="hero-sources"><div class="snapshot-label">数据源</div>${renderSources(report)}</div>` : ''}
    </div>
    <aside class="snapshot" aria-label="诊断快照">
      <div class="snapshot-head">${icon('verdict')}诊断快照</div>
      ${renderHealthRing(healthScore, report.health.note, healthBreakdown)}
      <div class="kpis">
        <a class="kpi tone-danger" href="#layer-signals" title="跳到 02 关键信号"><div class="kpi-label">命中信号</div><div class="kpi-value">${breached}<small> / ${report.signals.length}</small></div><div class="kpi-sub">${breached ? '超过建议阈值' : '全部在阈值内'}</div></a>
        <a class="kpi tone-ok" href="#layer-evidence" title="跳到 04 证据链"><div class="kpi-label">证据条目</div><div class="kpi-value">${report.evidence.length}</div><div class="kpi-sub">来自 ${report.evidenceSources.length} 个来源</div></a>
        <a class="kpi tone-info" href="#layer-hypotheses" title="跳到 03 根因假设"><div class="kpi-label">根因假设</div><div class="kpi-value">${report.hypotheses.length}</div><div class="kpi-sub">${report.hypotheses[0] ? `首要：${escapeHtml(report.hypotheses[0].title.slice(0, 26))}` : '尚未形成'}</div></a>
        <a class="kpi tone-warn" href="#layer-gaps" title="跳到 06 数据缺口"><div class="kpi-label">证据缺口</div><div class="kpi-value">${report.gaps.length}</div><div class="kpi-sub">${report.gaps.length ? '结论已标注缺口' : '无'}</div></a>
      </div>
      ${report.verdict.confidence !== null ? `<div class="confidence"><div class="kpi-label">结论置信度 ${Math.round(report.verdict.confidence * 100)}%</div><div class="meter" aria-hidden="true"><span style="width:${Math.round(report.verdict.confidence * 100)}%"></span></div></div>` : ''}
    </aside>
    ${renderTopology(report, ctx)}
  </section>

  <div class="content">
      ${layer('layer-signals', '02', '偏离在哪里', '关键信号与阈值',
        `${breached} 项超过建议阈值，${report.signals.length - breached} 项在阈值内；超阈信号带「超过阈值」标记并排在前面，曲线颜色只表示指标身份。`,
        `<span class="count-pill">${report.signals.length} 项信号</span>`,
        `${renderTrends(report, ctx)}${renderSignals(report, ctx)}<details class="note-details"><summary>判读口径</summary><ul><li>动作 MAE 建议阈值 0.25；终止（done/fall）占比建议阈值 0.5；全零观测占比建议阈值 0.3。</li><li>板端回放样本少于 120 条时结论应为“证据不足”，不要据此重训。</li><li>数值来自工具返回；未取得的信号显示“—”，不会用推测填充。</li></ul></details>`,
        'signals')}
      ${layer('layer-hypotheses', '03', '为什么会这样', '根因假设',
        '按可能性从高到低排列；首要假设展开，支持依据与缺失证据分开标注。',
        `<span class="count-pill">${report.hypotheses.length} 条假设</span>`,
        renderHypotheses(report, ctx),
        'hypotheses')}
      ${layer('layer-evidence', '04', '凭什么判断', '证据链',
        '按来源分组，先看摘要；需要核对时再展开原始片段。',
        `<span class="count-pill">${report.evidence.length} 条证据</span>`,
        renderEvidence(report, ctx),
        'evidence')}
      ${layer('layer-timeline', '05', '如何演变', '事件时间线',
        '平台侧与可观测侧按时间对齐，左侧为时间，右侧为事件与来源。',
        `<span class="count-pill">${report.timeline.length} 个事件</span>`,
        renderTimeline(report, ctx),
        'timeline')}
      ${layer('layer-gaps', '06', '还缺什么', '数据缺口',
        '这些缺口会降低结论置信度；补齐前不要把假设当成定论。',
        `<span class="count-pill">${report.gaps.length} 项缺口</span>`,
        renderGaps(report, ctx),
        'gaps')}
      ${layer('layer-actions', '07', '下一步做什么', '修复与验证计划',
        '按阶段推进：先只读排查，再经你确认后变更、部署与真机验证。',
        `<span class="count-pill">${report.actions.length} 个步骤</span>`,
        renderActions(grouped, ctx),
        'actions')}
      ${layer('layer-raw', '08', '可复核', '原始诊断数据',
        '报告归一化后的完整 JSON，可用于复核或再次渲染。',
        `<button type="button" class="btn btn-sm" id="copyRaw">复制 JSON</button>`,
        `<details class="raw-details"><summary>展开完整诊断 JSON</summary><pre class="raw-pre" id="rawJson">${escapeHtml(JSON.stringify(report, null, 2))}</pre></details>`,
        'raw')}
  </div>

  <footer class="footer">
    <span>生成于 ${escapeHtml(formatTime(report.generatedAt))} · 报告版本 ${REPORT_VERSION}</span>
    <span>只读证据汇总；写操作、部署与硬件动作必须经人工确认后执行。</span>
    <a class="back-top" href="#layer-verdict">回到顶部</a>
  </footer>
    </div>
  </div>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script>
(function(){
  var root=document.documentElement;
  var params=new URLSearchParams(location.search);
  var stored=params.get('theme'); try{if(!stored)stored=localStorage.getItem('rdk-report-theme');}catch(e){}
  if(stored!=='light'&&stored!=='dark'&&stored!=='auto')stored='auto';
  function applyTheme(theme){root.setAttribute('data-theme',theme);var dark=theme==='dark'||(theme==='auto'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.getElementById('themeLabel').textContent=dark?'浅色':'深色';}
  applyTheme(stored||'auto');
  document.getElementById('themeToggle').addEventListener('click',function(){var dark=root.getAttribute('data-theme')==='dark'||(root.getAttribute('data-theme')==='auto'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);var next=dark?'light':'dark';try{localStorage.setItem('rdk-report-theme',next);}catch(e){}applyTheme(next);});
  var tocLinks=[].slice.call(document.querySelectorAll('.toc-item'));
  var tocGroups=[].slice.call(document.querySelectorAll('.toc-group'));
  var crumbNo=document.querySelector('#crumb .crumb-no');
  var crumbGroup=document.querySelector('#crumb .crumb-group');
  var crumbLabel=document.querySelector('#crumb .crumb-label');
  var pinnedGroups={};
  function setGroupOpen(group,open){if(!group)return;group.classList.toggle('open',open);var head=group.querySelector('.toc-group-head');if(head)head.setAttribute('aria-expanded',open?'true':'false');}
  tocGroups.forEach(function(group){
    var head=group.querySelector('.toc-group-head'); if(!head)return;
    head.addEventListener('click',function(){
      var open=!group.classList.contains('open');
      pinnedGroups[group.getAttribute('data-group')]=open;
      setGroupOpen(group,open);
    });
  });
  function setActive(id){
    tocLinks.forEach(function(link){link.classList.toggle('active',link.getAttribute('data-target')===id);});
    var current=tocLinks.filter(function(link){return link.getAttribute('data-target')===id;})[0];
    if(!current)return;
    var group=current.closest('.toc-group');
    if(group){
      setGroupOpen(group,true);
      tocGroups.forEach(function(node){
        if(node===group)return;
        if(!pinnedGroups[node.getAttribute('data-group')])setGroupOpen(node,false);
      });
      if(crumbGroup){var gl=group.querySelector('.toc-group-label');if(gl)crumbGroup.textContent=gl.textContent;}
    }
    if(crumbNo&&crumbLabel){
      var no=current.querySelector('.toc-no'),label=current.querySelector('.toc-label');
      if(no)crumbNo.textContent=no.textContent;
      if(label)crumbLabel.textContent=label.textContent;
    }
  }
  setActive('layer-verdict');
  var sidebar=document.getElementById('sidebar'),scrim=document.getElementById('scrim'),sbToggle=document.getElementById('sbToggle');
  function setDrawer(open){
    if(!sidebar||!scrim||!sbToggle)return;
    sidebar.classList.toggle('open',open);
    scrim.classList.toggle('show',open);
    document.body.style.overflow=open?'hidden':'';
    sbToggle.setAttribute('aria-expanded',open?'true':'false');
    sbToggle.setAttribute('aria-label',open?'关闭报告导航':'打开报告导航');
  }
  if(sbToggle)sbToggle.addEventListener('click',function(){setDrawer(!sidebar.classList.contains('open'));});
  if(scrim)scrim.addEventListener('click',function(){setDrawer(false);});
  document.addEventListener('keydown',function(event){if(event.key==='Escape')setDrawer(false);});
  tocLinks.forEach(function(link){link.addEventListener('click',function(){setActive(link.getAttribute('data-target'));setDrawer(false);});});
  if('IntersectionObserver' in window){
    var spy=new IntersectionObserver(function(entries){entries.forEach(function(entry){if(entry.isIntersecting)setActive(entry.target.id);});},{rootMargin:'-12% 0px -72% 0px',threshold:0});
    tocLinks.forEach(function(link){var el=document.getElementById(link.getAttribute('data-target'));if(el)spy.observe(el);});
  }
  function openAncestors(el){var node=el;while(node&&node!==document.body){if(node.tagName==='DETAILS'&&!node.open)node.open=true;node=node.parentNode;}}
  function setEvidenceFilter(name){
    document.querySelectorAll('[data-evidence-filter]').forEach(function(btn){btn.classList.toggle('active',btn.getAttribute('data-evidence-filter')===name);});
    document.querySelectorAll('.ev-group').forEach(function(group){group.hidden=!(name==='全部'||group.getAttribute('data-source')===name);});
  }
  function flash(el){document.querySelectorAll('.is-target').forEach(function(node){node.classList.remove('is-target');});el.classList.add('is-target');clearTimeout(flash.timer);flash.timer=setTimeout(function(){el.classList.remove('is-target');},2200);}
  function jumpTo(id,push){
    var el=document.getElementById(id); if(!el) return false;
    openAncestors(el);
    var group=el.closest('.ev-group');
    if(group&&group.hidden) setEvidenceFilter('全部');
    if(id.indexOf('evsrc-')===0&&group) setEvidenceFilter(group.getAttribute('data-source'));
    var far=Math.abs(el.getBoundingClientRect().top)>2400;
    try{el.scrollIntoView({block:'start',behavior:far?'instant':'smooth'});}catch(e){el.scrollIntoView();}
    flash(el);
    var layer=el.closest('[data-layer]'); if(layer) setActive(layer.id);
    if(push!==false){try{history.replaceState(null,'','#'+id);}catch(e){}}
    return true;
  }
  var tabMap={overview:'layer-verdict',signals:'layer-signals',hypotheses:'layer-hypotheses',timeline:'layer-timeline',evidence:'layer-evidence',gaps:'layer-gaps',actions:'layer-actions',raw:'layer-raw'};
  var tab=params.get('tab');
  if(tab&&tabMap[tab]){setTimeout(function(){jumpTo(tabMap[tab],false);},0);}
  if(location.hash&&location.hash.length>1){setTimeout(function(){jumpTo(decodeURIComponent(location.hash.slice(1)),false);},0);}
  window.addEventListener('hashchange',function(){if(location.hash.length>1)jumpTo(decodeURIComponent(location.hash.slice(1)),false);});
  function toast(message){var el=document.getElementById('toast');el.textContent=message;el.classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(function(){el.classList.remove('show');},1600);}
  function copy(text){if(navigator.clipboard&&navigator.clipboard.writeText){return navigator.clipboard.writeText(text).then(function(){toast('已复制');},function(){fallbackCopy(text);});}fallbackCopy(text);}
  function fallbackCopy(text){var area=document.createElement('textarea');area.value=text;area.style.position='fixed';area.style.opacity='0';document.body.appendChild(area);area.select();try{document.execCommand('copy');toast('已复制');}catch(e){toast('复制失败，请手动选择');}document.body.removeChild(area);}
  document.addEventListener('click',function(event){
    var target=event.target.closest('[data-copy]'); if(target){copy(target.getAttribute('data-copy'));return;}
    var filter=event.target.closest('[data-evidence-filter]'); if(filter){setEvidenceFilter(filter.getAttribute('data-evidence-filter'));return;}
    var link=event.target.closest('a[href^="#"]'); if(link){var id=link.getAttribute('href').slice(1); if(id){event.preventDefault();jumpTo(id,true);setDrawer(false);}}
  });
  /* shared time cursor: hovering or focusing one point reads every chart at the same instant */
  var chartCards=[].slice.call(document.querySelectorAll('.chart-card'));
  function chartDots(card){return [].slice.call(card.querySelectorAll('.chart-dot'));}
  function keyMode(card){return card.getAttribute('data-keymode')==='time'?'time':'index';}
  function nearestDot(card,key){
    var dots=chartDots(card),best=null,bestGap=Infinity;
    dots.forEach(function(dot){
      var value=parseFloat(dot.getAttribute('data-key'));
      var gap=Math.abs(value-parseFloat(key));
      if(!isNaN(value)&&!isNaN(gap)&&gap<bestGap){bestGap=gap;best=dot;}
    });
    return best;
  }
  function syncCharts(source,key){
    var mode=keyMode(source);
    var sourceDots=chartDots(source);
    var sourceIndex=sourceDots.indexOf(nearestDot(source,key));
    var fraction=sourceDots.length>1&&sourceIndex>=0?sourceIndex/(sourceDots.length-1):0;
    chartCards.forEach(function(card){
      var dot;
      if(keyMode(card)===mode) dot=nearestDot(card,key);
      else {var dots=chartDots(card);dot=dots.length?dots[Math.round(fraction*(dots.length-1))]:null;}
      var cursor=card.querySelector('.chart-cursor');
      var readout=card.querySelector('.chart-readout');
      chartDots(card).forEach(function(node){node.classList.remove('is-hover');node.setAttribute('r',node.getAttribute('data-r')||'3');});
      if(!dot){card.classList.remove('is-synced');if(cursor)cursor.setAttribute('opacity','0');if(readout){readout.textContent=readout.getAttribute('data-default')||'';readout.classList.remove('active');}return;}
      dot.classList.add('is-hover'); dot.setAttribute('r','5');
      card.classList.add('is-synced');
      if(cursor){var x=dot.getAttribute('cx');cursor.setAttribute('x1',x);cursor.setAttribute('x2',x);cursor.setAttribute('opacity','');}
      if(readout){readout.textContent=dot.getAttribute('data-label')+' · '+dot.getAttribute('data-value');readout.classList.add('active');}
    });
  }
  function clearCharts(){
    chartCards.forEach(function(card){
      var cursor=card.querySelector('.chart-cursor'),readout=card.querySelector('.chart-readout');
      card.classList.remove('is-synced');
      chartDots(card).forEach(function(node){node.classList.remove('is-hover');node.setAttribute('r',node.getAttribute('data-r')||'3');});
      if(cursor)cursor.setAttribute('opacity','0');
      if(readout){readout.textContent=readout.getAttribute('data-default')||'';readout.classList.remove('active');}
    });
  }
  chartCards.forEach(function(card){
    var readout=card.querySelector('.chart-readout');
    if(readout)readout.setAttribute('data-default',readout.textContent);
    var svg=card.querySelector('svg.chart'); if(!svg)return;
    chartDots(card).forEach(function(dot){
      dot.setAttribute('tabindex','0');
      dot.addEventListener('focus',function(){syncCharts(card,dot.getAttribute('data-key'));});
      dot.addEventListener('blur',clearCharts);
    });
    card.addEventListener('mousemove',function(event){
      var box=svg.getBoundingClientRect(); if(!box.width)return;
      var view=svg.viewBox&&svg.viewBox.baseVal; if(!view||!view.width)return;
      var x=(event.clientX-box.left)/box.width*view.width;
      var dots=chartDots(card),best=null,gap=Infinity;
      dots.forEach(function(dot){var d=Math.abs(parseFloat(dot.getAttribute('cx'))-x);if(d<gap){gap=d;best=dot;}});
      if(!best)return;
      syncCharts(card,best.getAttribute('data-key'));
    });
    card.addEventListener('mouseleave',clearCharts);
  });
  document.getElementById('copySummary').addEventListener('click',function(){copy(${scriptJson(summaryText)});});
  document.getElementById('copyRaw').addEventListener('click',function(){copy(document.getElementById('rawJson').textContent);});
  document.getElementById('printBtn').addEventListener('click',function(){window.print();});
  var opened=[];
  window.addEventListener('beforeprint',function(){document.querySelectorAll('details').forEach(function(d){if(!d.open){opened.push(d);d.open=true;}});});
  window.addEventListener('afterprint',function(){opened.forEach(function(d){d.open=false;});opened=[];});
  window.addEventListener('widget:themechange',function(){applyTheme(stored||'auto');});
})();
</script>
</body>
</html>`;
}

const HELP = `Render an interactive diagnosis report for WorkBuddy.
Usage: node scripts/render-diagnosis.mjs --input <diagnosis.json> --out <report.html> [--snapshot <snapshot.json>] [--open] [--json]
  --input     诊断 JSON（字段见 skills/diagnose-board/references/report-schema.md）
  --out       输出 HTML 路径
  --snapshot  edge-setup.mjs snapshot --json 的输出；自动把 findings 转成 evidence、
              关键板端数值转成带阈值的 signals，并补 gaps / sources（手写条目优先）
  --open      macOS 上用默认浏览器打开生成的报告
  --json      在 stdout 打印渲染摘要 JSON
  --help      显示帮助`;

export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help')) { process.stdout.write(HELP + '\n'); return 0; }
  const option = name => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : undefined; };
  const input = option('--input');
  const out = option('--out');
  const snapshotPath = option('--snapshot');
  if (!input || !out) { process.stderr.write(HELP + '\n'); return 2; }
  const inputPath = path.resolve(input);
  const outPath = path.resolve(out);
  const info = await stat(inputPath);
  if (!info.isFile() || info.size > MAX_INPUT_BYTES) { process.stderr.write('diagnosis_input_invalid: 文件不存在或超过 1MB\n'); return 1; }
  let data;
  try { data = JSON.parse(await readFile(inputPath, 'utf8')); }
  catch { process.stderr.write('diagnosis_input_invalid: JSON 解析失败\n'); return 1; }
  if (snapshotPath) {
    const snapPath = path.resolve(snapshotPath);
    let snapInfo;
    try { snapInfo = await stat(snapPath); } catch { process.stderr.write('snapshot_input_invalid: 快照文件不存在\n'); return 1; }
    if (!snapInfo.isFile() || snapInfo.size > 4 * 1024 * 1024) { process.stderr.write('snapshot_input_invalid: 快照文件无效或超过 4MB\n'); return 1; }
    let snapshot;
    try { snapshot = JSON.parse(await readFile(snapPath, 'utf8')); }
    catch { process.stderr.write('snapshot_input_invalid: 快照 JSON 解析失败\n'); return 1; }
    if (!isRecord(snapshot) || snapshot.ok === false) { process.stderr.write('snapshot_input_invalid: 不是有效的 edge-setup snapshot 输出\n'); return 1; }
    data = mergeSnapshot(data, snapshot);
  }
  let html;
  try { html = renderDiagnosisReport(data); }
  catch (error) { process.stderr.write(`${error.message}: 需要对象类型的诊断数据\n`); return 1; }
  await writeFile(outPath, html, 'utf8');
  const normalized = normalizeReport(data);
  if (argv.includes('--json')) {
    process.stdout.write(JSON.stringify({ ok: true, out: outPath, bytes: Buffer.byteLength(html), signals: normalized.signals.length, breached: normalized.signals.filter(item => item.breached).length, evidence: normalized.evidence.length, actions: normalized.actions.length, series: normalized.series.length, health: computeHealth(normalized) }, null, 2) + '\n');
  } else {
    process.stdout.write(`report: ${outPath} (${Buffer.byteLength(html)} bytes)\n`);
  }
  if (argv.includes('--open') && process.platform === 'darwin') {
    const { spawn } = await import('node:child_process');
    spawn('open', [outPath], { detached: true, stdio: 'ignore' }).unref();
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code ?? 0; }).catch(error => { process.stderr.write(`[rdk-platform] ${error.message}\n`); process.exitCode = 1; });
}
