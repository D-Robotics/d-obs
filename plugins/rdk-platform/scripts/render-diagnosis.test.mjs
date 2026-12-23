import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeReport, renderDiagnosisReport, escapeHtml, computeHealth, computeHealthBreakdown, mergeSnapshot } from './render-diagnosis.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const samplePath = path.join(here, '..', 'skills', 'diagnose-board', 'references', 'sample-report.json');

test('renders the sample report with interactive controls and all sections', async () => {
  const data = JSON.parse(await readFile(samplePath, 'utf8'));
  const html = renderDiagnosisReport(data);
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /MicroDuck 行走策略真机步态异常诊断/);
  assert.match(html, /建议重训：动作误差/);
  assert.match(html, /class="toc"/);
  assert.match(html, /id="layer-signals"/);
  assert.match(html, /id="layer-hypotheses"/);
  assert.match(html, /id="layer-evidence"/);
  assert.match(html, /id="layer-timeline"/);
  assert.match(html, /id="layer-gaps"/);
  assert.match(html, /id="layer-actions"/);
  assert.match(html, /id="layer-raw"/);
  assert.match(html, /data-target="layer-evidence"/);
  assert.match(html, /id="themeToggle"/);
  assert.match(html, /data-evidence-filter="学习平台"/);
  assert.match(html, /data-copy="/);
  assert.match(html, /signal-value">0\.41</);
  assert.match(html, /阈值 0\.25/);
  assert.match(html, /signal-value">62%</);
  assert.match(html, /badge-danger">超过阈值/);
  assert.match(html, /需人工确认/);
  assert.match(html, /class="sig-group"/);
  assert.match(html, /class="hyp-card primary"/);
  assert.match(html, /class="ev-group" id="evsrc-[^"]+" data-anchor data-source="学习平台"/);
  assert.match(html, /class="phase"/);
  assert.match(html, /class="tl-item tl-warn"/);
  assert.doesNotMatch(html, /https?:\/\/(?!127\.0\.0\.1)/, 'report must not reference remote assets');
});

test('computes breach state and defaults when fields are missing', () => {
  const report = normalizeReport({
    signals: [
      { label: 'ratio', value: 0.4, threshold: 0.3 },
      { label: 'samples', value: 80, threshold: 120, direction: 'below' },
      { label: 'unknown', value: null, threshold: 1 },
    ],
  });
  assert.equal(report.verdict.level, 'unknown');
  assert.equal(report.signals[0].breached, true);
  assert.equal(report.signals[1].breached, true);
  assert.equal(report.signals[2].breached, false);
  const html = renderDiagnosisReport({});
  assert.match(html, /未给出结论/);
  assert.match(html, /报告未包含信号数据/);
  assert.match(html, /尚未形成根因假设/);
});

test('escapes user-controlled strings to prevent script injection', () => {
  const payload = {
    title: '<img src=x onerror=alert(1)>',
    verdict: { level: 'critical', headline: '<script>alert("x")</script>' },
    signals: [{ label: '<b>x</b>', value: 1, threshold: 0.5, evidence: '"><svg onload=alert(1)>' }],
    evidence: [{ source: '<i>src</i>', tool: '<script>', summary: 'a & b', detail: '</pre><script>alert(2)</script>' }],
    hypotheses: [{ title: '<script>h</script>', basis: ['<img src=x>'] }],
    actions: [{ title: '<script>a</script>', risk: 'write', command: '"><script>alert(3)</script>' }],
    gaps: ['<script>gap</script>'],
    sources: [{ name: '<script>s</script>', connected: true }],
  };
  const html = renderDiagnosisReport(payload);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<svg onload/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;alert/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.equal(escapeHtml(`<&>"'`), '&lt;&amp;&gt;&quot;&#39;');
});

test('renders the visual layer: health ring, signal mix, trend charts and topology', () => {
  const report = normalizeReport({
    verdict: { level: 'warning', confidence: 'high' },
    signals: [
      { label: '温度', value: 62, threshold: 80, unit: '°C', history: [58, 60, 62] },
      { label: '磁盘', value: 85, threshold: 80, unit: '%' },
      { label: '未知', value: null, threshold: 1 },
    ],
    series: [
      { id: 'temp', label: '温度趋势', unit: '°C', threshold: 80, points: [{ t: '2026-12-22T08:00:00Z', v: 58 }, { t: '2026-12-22T08:01:00Z', v: 62 }] },
      { id: 'short', label: '单点', points: [{ t: '2026-12-22T08:00:00Z', v: 1 }] },
    ],
    topology: {
      nodes: [
        { id: 'board', label: '板卡', icon: 'board', status: 'warn' },
        { id: 'dobs', label: 'd-obs', icon: 'cloud', status: 'ok' },
      ],
      links: [{ from: 'board', to: 'dobs', label: '心跳', status: 'ok' }],
    },
  });
  assert.equal(report.series.length, 1, 'series with fewer than 2 points is dropped');
  assert.equal(report.topology.nodes.length, 2);
  assert.deepEqual(report.signals[0].history, [58, 60, 62]);
  const html = renderDiagnosisReport(report);
  assert.match(html, /class="health tone-/);
  assert.match(html, /health-score">\d+</);
  assert.match(html, /class="mix"/);
  assert.match(html, /class="chart-card s\d tone-/);
  assert.match(html, /class="chart-line"/);
  assert.match(html, /class="chart-thr/);
  assert.match(html, /data-label="\d{2}:\d{2}" data-value="62 °C"/);
  assert.match(html, /class="topo-node tone-warn"/);
  assert.match(html, /class="topo-link tone-ok"/);
  assert.match(html, /class="spark-line"/);
  assert.match(html, /class="bar-scale"/);
  assert.doesNotMatch(html, /单点/);
  assert.doesNotMatch(html, /https?:\/\/(?!127\.0\.0\.1)/);
});

test('computes a bounded health score from signals, gaps and confidence', () => {
  const healthy = computeHealth(normalizeReport({ verdict: { confidence: 'high' }, signals: [{ value: 1, threshold: 2 }] }));
  const broken = computeHealth(normalizeReport({
    verdict: { confidence: 'low' },
    signals: [{ value: 3, threshold: 2 }, { value: 4, threshold: 2 }],
    gaps: ['a', 'b', 'c', 'd', 'e', 'f'],
  }));
  assert.ok(healthy > broken);
  assert.ok(healthy <= 100 && broken >= 5);
  const explicit = computeHealth(normalizeReport({ health: { score: 42 } }));
  assert.equal(explicit, 42);
});

test('escapes visual-layer fields to prevent injection', () => {
  const html = renderDiagnosisReport({
    series: [{ label: '<script>alert(1)</script>', unit: '<b>', points: [{ t: '<i>', v: 1 }, { t: 'x', v: 2 }] }],
    topology: { nodes: [{ label: '<img src=x onerror=alert(2)>', role: '<script>', status: 'ok' }, { label: 'b', status: 'ok' }] },
    health: { note: '<script>alert(3)</script>' },
    signals: [{ label: 's', value: 1, threshold: 2, history: [1, 2] }],
  });
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('wires the navigation layer: anchors, cross refs, source chips and deep links', () => {
  const report = normalizeReport({
    verdict: { level: 'warning', confidence: 'high' },
    signals: [
      { id: 'temp-c', label: '温度', value: 62, threshold: 80, unit: '°C', source: 'd-obs devices/x5/samples', refs: ['evidence:1', 'action:1'] },
      { id: 'disk', label: '磁盘', value: 85, threshold: 80, unit: '%', source: 'edge-setup inspect' },
    ],
    series: [{ id: 'temp_c', label: '温度趋势', signalId: 'temp-c', source: 'd-obs devices/x5/samples', points: [{ t: '2026-12-22T08:00:00Z', v: 58 }, { t: '2026-12-22T08:01:00Z', v: 62 }] }],
    evidence: [
      { source: 'd-obs', tool: 'GET /api/ops/observability/devices/x5/samples', summary: 'samples' },
      { source: '板端 SSH', tool: 'edge-setup inspect --host 192.168.128.10', summary: 'inspect' },
    ],
    hypotheses: [{ title: '假设 A', confidence: 'high', refs: ['signal:temp-c', 'gap:1'] }],
    gaps: [{ text: '缺少断电重启验证', refs: ['evidence:2'] }],
    actions: [{ title: '查看占用', risk: 'read-only', refs: ['signal:disk'] }],
    timeline: [{ at: '2026-12-22T08:00:00Z', title: '事件', source: 'd-obs /api/edge/heartbeat', kind: 'warn' }],
    sources: [{ name: 'd-obs', connected: true }, { name: '板端 SSH', connected: true }],
    topology: {
      nodes: [
        { id: 'board', label: '板卡', status: 'warn', target: 'layer:signals' },
        { id: 'dobs', label: 'd-obs', status: 'ok' },
      ],
      links: [{ from: 'board', to: 'dobs', label: '心跳', status: 'ok' }],
    },
  });
  const html = renderDiagnosisReport(report);

  // every item carries a stable anchor
  assert.match(html, /id="sig-temp-c" data-anchor/);
  assert.match(html, /id="sig-disk" data-anchor/);
  assert.match(html, /id="ev-1" data-anchor/);
  assert.match(html, /id="hyp-1" data-anchor/);
  assert.match(html, /id="gap-1" data-anchor/);
  assert.match(html, /id="act-1" data-anchor/);
  assert.match(html, /id="tl-1" data-anchor/);
  assert.match(html, /id="series-temp-c" data-anchor/);
  assert.match(html, /id="node-board" data-anchor/);
  assert.match(html, /id="src-d-obs" data-anchor/);
  assert.match(html, /id="evsrc-d-obs" data-anchor/);

  // explicit cross refs render as chips pointing at real anchors
  assert.match(html, /class="ref-chip" href="#ev-1"/);
  assert.match(html, /class="ref-chip" href="#act-1"/);
  assert.match(html, /class="ref-chip" href="#sig-temp-c"/);
  assert.match(html, /class="ref-chip" href="#gap-1"/);
  assert.match(html, /class="ref-chip" href="#ev-2"/);
  assert.match(html, /class="ref-chip" href="#sig-disk"/);

  // series <-> signal are linked automatically through signalId
  assert.match(html, /href="#series-temp-c"/);
  assert.match(html, /href="#sig-temp-c" title="信号：温度"/);

  // source chips resolve onto evidence anchors
  assert.match(html, /class="signal-source chip-link" href="#evsrc-d-obs"/);
  assert.match(html, /class="signal-source chip-link" href="#ev-2"/);
  assert.match(html, /class="chip chip-link" href="#evsrc-d-obs"/);

  // snapshot KPIs, health ring, topology node and source rows are links
  assert.match(html, /<a class="kpi tone-danger" href="#layer-signals"/);
  assert.match(html, /<a class="kpi tone-ok" href="#layer-evidence"/);
  assert.match(html, /<a class="kpi tone-info" href="#layer-hypotheses"/);
  assert.match(html, /<a class="kpi tone-warn" href="#layer-gaps"/);
  assert.match(html, /<a class="health-ring-link" href="#layer-signals"/);
  assert.match(html, /<a class="topo-node tone-warn" id="node-board" data-anchor href="#layer-signals"/);
  assert.match(html, /<a class="source-row" id="src-d-obs" data-anchor href="#evsrc-d-obs"/);
  assert.match(html, /class="back-top" href="#layer-verdict"/);

  // unresolved refs are dropped rather than rendered as dead links
  assert.doesNotMatch(html, /href="#"/);
  assert.doesNotMatch(html, /https?:\/\/(?!127\.0\.0\.1)/);
});

test('navigation survives hostile input and unknown refs', () => {
  const html = renderDiagnosisReport({
    signals: [{ id: '<script>x</script>', label: '<b>t</b>', value: 1, threshold: 2, source: '<img src=x onerror=alert(1)>', refs: ['evidence:99', 'nope:1', '<script>'] }],
    evidence: [{ source: '<i>s</i>', tool: '<script>alert(1)</script>', summary: 'x' }],
    gaps: [{ text: '<script>gap</script>', refs: ['signal:<img src=x>'] }],
    topology: { nodes: [{ id: 'a', label: '<svg onload=alert(2)>', target: 'layer:signals' }, { id: 'b', label: 'b' }] },
  });
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<svg onload/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /href="#"/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
});

test('renders the app shell: full-height sidebar, sticky bar, drawer and breadcrumb', () => {
  const report = normalizeReport({
    title: '骨架测试',
    verdict: { level: 'warning', confidence: 'high', headline: 'h' },
    signals: [{ id: 'temp', label: '温度', value: 62, threshold: 80, unit: '°C' }],
    evidence: [{ source: 'd-obs', tool: 'GET /x', summary: 's' }],
    sources: [{ name: 'd-obs', connected: true }],
  });
  const html = renderDiagnosisReport(report);

  // shell skeleton
  assert.match(html, /<div class="app">/);
  assert.match(html, /<aside class="sidebar" id="sidebar"/);
  assert.match(html, /<div class="scrim" id="scrim"/);
  assert.match(html, /<div class="main">/);
  assert.match(html, /<div class="page">/);

  // sidebar carries identity + outline; content no longer nests an old rail
  assert.match(html, /class="brand sb-brand"/);
  assert.match(html, /class="sb-report"/);
  assert.match(html, /class="sb-health tone-[a-z]+" href="#layer-signals"/);
  assert.match(html, /<nav class="sb-nav"/);
  assert.doesNotMatch(html, /class="rail"/);
  assert.doesNotMatch(html, /class="layout"/);

  // mobile drawer + breadcrumb wiring
  assert.match(html, /id="sbToggle"[^>]*aria-controls="sidebar"/);
  assert.match(html, /id="crumb"/);
  assert.match(html, /function setDrawer\(open\)/);
  assert.match(html, /setDrawer\(false\)/);
  assert.match(html, /event\.key==='Escape'/);

  // desktop must not show the hamburger, and .main must stay block so .page cannot blow up the viewport
  assert.match(html, /\.btn\.sb-toggle\{display:none\}/);
  assert.match(html, /\.main\{min-width:0;display:block\}/);
  assert.match(html, /\.page\{width:100%;max-width:1200px/);

  // sidebar stays sticky on desktop and becomes a fixed drawer on narrow screens
  assert.match(html, /\.sidebar\{position:sticky;top:0;height:100vh/);
  assert.match(html, /\.sidebar\{position:fixed;top:0;left:0;bottom:0;width:284px/);
});

test('groups the eight layers into a two-level outline with an accordion', () => {
  const report = normalizeReport({
    title: '分组测试',
    verdict: { level: 'critical', confidence: 'high', headline: 'h' },
    signals: [{ id: 'temp', label: '温度', value: 92, threshold: 80, unit: '°C' }],
    hypotheses: [{ title: 'h1', score: 0.7 }],
    evidence: [{ source: 'd-obs', tool: 'GET /x', summary: 's' }],
    timeline: [{ time: '2026-01-01T00:00:00Z', title: 't' }],
    gaps: ['g'],
    actions: [{ title: 'a', phase: 'read-only' }],
  });
  const html = renderDiagnosisReport(report);

  // four question groups, every layer still reachable exactly once
  assert.match(html, /class="toc-group" data-group="judge"/);
  assert.match(html, /class="toc-group" data-group="cause"/);
  assert.match(html, /class="toc-group" data-group="course"/);
  assert.match(html, /class="toc-group" data-group="act"/);
  assert.equal(html.match(/class="toc-item"/g).length, 8);
  for (const id of ['layer-verdict', 'layer-signals', 'layer-hypotheses', 'layer-evidence', 'layer-timeline', 'layer-gaps', 'layer-actions', 'layer-raw']) {
    assert.match(html, new RegExp(`data-target="${id}"`));
  }

  // group heads are real buttons with aria wiring; bodies start collapsed
  assert.match(html, /<button type="button" class="toc-group-head" aria-expanded="false" aria-controls="tocg-judge"/);
  assert.match(html, /id="tocg-judge"/);
  assert.match(html, /\.toc-group-body\{display:none/);
  assert.match(html, /\.toc-group\.open \.toc-group-body\{display:flex\}/);

  // collapsed groups still carry a summary badge; open groups hide the redundant hint
  assert.match(html, /toc-group-badge">严重/);
  assert.match(html, /toc-group-badge">1 假设/);
  assert.match(html, /toc-group-badge">1 事件/);
  assert.match(html, /toc-group-badge">1 动作/);
  assert.match(html, /\.toc-group\.open \.toc-group-hint,\.toc-group\.open \.toc-group-badge\{display:none\}/);

  // accordion: only the group you read is expanded, manual pins survive, breadcrumb carries the group
  assert.match(html, /function setGroupOpen\(group,open\)/);
  assert.match(html, /pinnedGroups\[group\.getAttribute\('data-group'\)\]=open/);
  assert.match(html, /setActive\('layer-verdict'\)/);
  assert.match(html, /class="crumb-group">判断</);
  assert.match(html, /crumbGroup\.textContent=gl\.textContent/);
});

test('CLI writes the report and prints a JSON summary', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rdk-report-'));
  try {
    const out = path.join(dir, 'report.html');
    const { stdout } = await promisify(execFile)(process.execPath, [
      path.join(here, 'render-diagnosis.mjs'), '--input', samplePath, '--out', out, '--json',
    ]);
    const summary = JSON.parse(stdout);
    assert.equal(summary.ok, true);
    assert.equal(summary.signals, 4);
    assert.equal(summary.breached, 3);
    assert.equal(summary.evidence, 6);
    assert.equal(summary.actions, 4);
    const html = await readFile(out, 'utf8');
    assert.match(html, /<!DOCTYPE html>/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI rejects invalid input without writing output', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rdk-report-bad-'));
  try {
    const bad = path.join(dir, 'bad.json');
    const out = path.join(dir, 'out.html');
    await writeFile(bad, '[1,2,3]', 'utf8');
    const result = await promisify(execFile)(process.execPath, [
      path.join(here, 'render-diagnosis.mjs'), '--input', bad, '--out', out,
    ]).then(() => ({ code: 0 }), error => ({ code: error.code, stderr: String(error.stderr) }));
    assert.equal(result.code, 1);
    assert.match(result.stderr, /diagnosis_report_invalid/);
    await assert.rejects(readFile(out, 'utf8'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('trend charts get series identity, a data-only y domain and a shared time cursor', () => {
  const report = normalizeReport({
    verdict: { level: 'warning', confidence: 'high' },
    series: [
      { id: 'a', label: 'A', unit: '°C', threshold: 80, points: [{ t: '2026-12-22T08:00:00Z', v: 58 }, { t: '2026-12-22T08:10:00Z', v: 62 }] },
      { id: 'b', label: 'B', unit: '%', threshold: 40, points: [{ t: '2026-12-22T08:00:00Z', v: 21 }, { t: '2026-12-22T08:10:00Z', v: 23 }] },
    ],
  });
  const html = renderDiagnosisReport(report);

  // identity colour per series, status kept in a badge rather than the line colour
  assert.match(html, /class="chart-card s1 tone-ok"[^>]*data-series="1"/);
  assert.match(html, /class="chart-card s2 tone-ok"[^>]*data-series="2"/);
  assert.match(html, /class="series-dot"/);
  assert.match(html, /\.s1\{--series:var\(--s1\)\}/);
  assert.match(html, /badge-ok">阈值内/);

  // a threshold far above the data must not stretch the axis: it is annotated at the plot edge
  assert.match(html, /阈值 80 °C ↑ 高于当前区间/);
  assert.doesNotMatch(html, /class="chart-axis"[^>]*>8[01] °C/);

  // shared time axis + cursor wiring
  assert.match(html, /data-keymode="time"/);
  assert.match(html, /所有曲线共用同一时间轴/);
  assert.match(html, /class="chart-cursor"/);
  assert.match(html, /function syncCharts\(source,key\)/);
  assert.match(html, /function clearCharts\(\)/);
  assert.match(html, /card\.classList\.add\('is-synced'\)/);

  // the readout is plain text, not a chip that looks clickable
  assert.match(html, /\.chart-readout\{font-size:11\.5px;color:var\(--muted\);white-space:nowrap/);
  assert.doesNotMatch(html, /\.chart-readout\{[^}]*border-radius:999px/);
});

test('health index exposes its own derivation instead of an opaque number', () => {
  const report = normalizeReport({
    verdict: { level: 'warning', confidence: 'high' },
    signals: [{ label: '温度', value: 92, threshold: 80, unit: '°C' }, { label: '磁盘', value: 40, threshold: 80, unit: '%' }],
    gaps: ['缺一条证据'],
    hypotheses: [{ title: 'h', confidence: 0.3 }],
  });
  const breakdown = computeHealthBreakdown(report);
  assert.equal(breakdown.score, computeHealth(report));
  assert.equal(breakdown.external, false);
  assert.deepEqual(breakdown.items.map(item => item.key), ['signals', 'gaps', 'hypotheses', 'confidence']);
  assert.equal(breakdown.items[0].penalty, 22.5);

  const html = renderDiagnosisReport(report);
  assert.match(html, /<details class="health-why">/);
  assert.match(html, /<summary>指数怎么算的<\/summary>/);
  assert.match(html, /class="health-bar-keep"/);
  assert.match(html, /health-row-label" href="#layer-signals"/);
  assert.match(html, /health-row-penalty hit">−22\.5/);
  assert.match(html, /满分 100，逐项扣减后取整/);

  // an externally supplied score must not pretend to have a local derivation
  const external = renderDiagnosisReport(normalizeReport({ health: { score: 77 }, signals: [{ value: 1, threshold: 2 }] }));
  assert.match(external, /该指数由数据源直接给出/);
  assert.doesNotMatch(external, /<details class="health-why">/);
});

test('hypotheses get an evidence coverage matrix and evidence cards get E-numbers', () => {
  const report = normalizeReport({
    verdict: { level: 'warning', confidence: 'high' },
    evidence: [
      { source: 'd-obs', tool: 'GET /a', summary: 'a' },
      { source: 'd-obs', tool: 'GET /b', summary: 'b' },
      { source: 'SSH', tool: 'inspect', summary: 'c' },
      { source: 'SSH', tool: 'dmesg', summary: 'd' },
    ],
    hypotheses: [
      { title: '假设一', confidence: 0.8, refs: ['evidence:GET /a', 'evidence:inspect'] },
      { title: '假设二', confidence: 0.4, refs: ['evidence:GET /b'] },
    ],
  });
  const html = renderDiagnosisReport(report);
  assert.match(html, /class="matrix"/);
  assert.match(html, /假设 × 证据覆盖/);
  assert.match(html, /a class="mx-cell on" href="#ev-1"/);
  assert.match(html, /class="mx-cell" aria-hidden/);
  assert.match(html, /<b>2\/4<\/b>/);
  assert.match(html, /<b>1\/4<\/b>/);
  assert.match(html, /class="ev-no">E1</);
  assert.match(html, /class="ev-no">E4</);
  // evidence nobody cites is called out rather than silently dropped
  assert.match(html, /未被任何假设引用：<a href="#ev-4"/);
  // every matrix link resolves
  for (const href of [...html.matchAll(/class="mx-cell on" href="#([^"]+)"/g)].map(match => match[1])) {
    assert.ok(html.includes(`id="${href}"`), `matrix link ${href} must resolve`);
  }
});

test('timeline shows a density strip, durations and topology nodes carry metrics', () => {
  const report = normalizeReport({
    verdict: { level: 'warning', confidence: 'high' },
    subject: { timeWindow: { from: '2026-12-22T08:00:00Z', to: '2026-12-22T09:00:00Z' } },
    timeline: [
      { at: '2026-12-22T08:10:00Z', kind: 'warn', title: '开始', until: '2026-12-22T08:40:00Z' },
      { at: '2026-12-22T08:40:00Z', kind: 'ok', title: '恢复' },
      { at: '2026-12-22T08:40:30Z', kind: 'info', title: '收尾' },
    ],
    topology: {
      nodes: [
        { id: 'a', label: '板卡', status: 'warn', metrics: [{ label: '温度', value: '62 °C', tone: 'ok' }] },
        { id: 'b', label: '中心', status: 'ok' },
      ],
      links: [{ from: 'a', to: 'b', label: '心跳', status: 'ok' }],
    },
  });
  const html = renderDiagnosisReport(report);
  assert.match(html, /class="tl-strip"/);
  assert.match(html, /class="tl-tick tl-warn"/);
  assert.match(html, /持续 30 分钟/);
  // sub-minute gaps to the next event are noise and stay hidden
  assert.doesNotMatch(html, /至下一事件 不到 1 分钟/);
  assert.match(html, /class="topo-metrics"/);
  assert.match(html, /class="topo-metric tone-ok"><dt>温度<\/dt><dd>62 °C<\/dd>/);
  assert.match(html, /class="topo-sum tone-ok"><i><\/i>正常 1/);
});

test('mergeSnapshot turns board snapshot findings into evidence, signals, gaps and sources', () => {
  const snapshot = {
    ok: true, host: '192.168.128.10', latencyMs: 981,
    model: 'Radxa Dragon Q6A', hostname: 'rdk-x5-01', os: 'Ubuntu 22.04', kernel: '6.1.83', arch: 'aarch64',
    uptimeS: 4000, node: 'v22.12.0', python3: 'Python 3.10.12', clockSkewSeconds: 1,
    cpu: { cores: 8, load1: 3.2, load5: 2.1, load15: 1.4 },
    memory: { totalMb: 7900, availableMb: 3000, usedPercent: 62.1 },
    disk: { totalGb: 100, usedGb: 85.1, availGb: 14.9, percent: 85.1, inodePercent: 12 },
    thermal: { zones: [{ type: 'thermal-cpu', celsius: 71.2 }, { type: 'thermal-ddr', celsius: 64 }], maxC: 71.2 },
    pressure: null,
    topProcesses: [{ pid: 991, cpuPercent: 57.3, rssMb: 120.4, command: 'python3 vision-uvc-camera.py' }],
    logs: { oomKill: 0, dmesgMatchCount: 2, dmesg: ['uvcvideo: Failed to resubmit video URB (-19)'], journalErrorCount: 4, journal: ['ntpd: name resolution error'] },
    network: [{ name: 'eth0', state: 'up', rxErrors: 0, rxDrops: 0, txErrors: 0, txDrops: 0 }],
    findings: [
      { id: 'temp', status: 'ok', label: '温度 < 80°C', detail: '最高 71.2°C' },
      { id: 'disk', status: 'warn', label: '根分区容量', detail: '根分区已用 85.1%' },
      { id: 'process', status: 'warn', label: '高 CPU 进程', detail: '进程 python3 占用 57.3%' },
      { id: 'dmesg', status: 'warn', label: '内核日志异常', detail: '匹配 2 条' },
      { id: 'clockwise', status: 'danger', label: '时钟', detail: '偏差 1 天' },
    ],
    warnings: 3,
  };
  const merged = mergeSnapshot({
    title: 'X5 诊断',
    verdict: { level: 'warning', headline: '相机进程占满 CPU' },
    signals: [{ id: 'manual-temp', label: '手写温度', value: 70, threshold: 80 }],
    evidence: [{ source: 'd-obs', tool: 'snapshot:temp', summary: '手写证据优先' }],
    gaps: ['已有缺口'],
  }, snapshot);

  // 手写证据优先：同 tool 不重复
  assert.equal(merged.evidence.filter(item => item.tool === 'snapshot:temp').length, 1);
  assert.equal(merged.evidence.find(item => item.tool === 'snapshot:temp').source, 'd-obs');
  // findings → evidence，danger 映射 error，detail 带原始日志/进程
  const disk = merged.evidence.find(item => item.tool === 'snapshot:disk');
  assert.equal(disk.status, 'warn');
  const dmesg = merged.evidence.find(item => item.tool === 'snapshot:dmesg');
  assert.match(dmesg.detail, /Failed to resubmit video URB/);
  const proc = merged.evidence.find(item => item.tool === 'snapshot:process');
  assert.match(proc.detail, /vision-uvc-camera\.py/);
  assert.equal(merged.evidence.find(item => item.tool === 'snapshot:clockwise').status, 'error');
  assert.ok(merged.evidence.find(item => item.tool === 'snapshot:host'));

  // 关键数值 → 带阈值 signals（快照信号不受手写 signal 影响）
  const temp = merged.signals.find(item => item.id === 'snapshot-temp-c');
  assert.equal(temp.value, 71.2);
  assert.equal(temp.threshold, 80);
  assert.equal(merged.signals.find(item => item.id === 'snapshot-load1').threshold, 16);
  assert.ok(merged.signals.find(item => item.id === 'snapshot-busiest-proc').value === 57.3);
  assert.ok(!merged.signals.some(item => item.id === 'snapshot-psi-max')); // pressure=null 不造假信号

  // 缺失项进 gaps，sources 登记 board-snapshot
  assert.ok(merged.gaps.includes('已有缺口'));
  assert.ok(merged.gaps.some(item => String(item).includes('PSI')));
  assert.ok(merged.sources.some(item => item.name === 'board-snapshot' && item.connected === true));

  // 合并后的报告可正常渲染，且快照证据出现
  const html = renderDiagnosisReport(merged);
  assert.match(html, /snapshot:host/);
  assert.match(html, /board-snapshot/);
  assert.match(html, /高 CPU 进程/);
});
