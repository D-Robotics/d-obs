/** Standalone investigation workspace backed by the protected gateway audit and alert evidence reads. */
export function renderSemanticInvestigationPage(): string {
  return String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>地听 · 语义排查</title>
<style>
html {color-scheme:light dark}
body {margin:0;background:light-dark(#faf9f6,#1b1d1f)}
#dobs-ontology-preview {box-sizing:border-box;max-width:1220px;margin:20px auto}
html.ob-embed body {background:transparent}
html.ob-embed #dobs-ontology-preview {max-width:none;margin:0;border:0;border-radius:0}
html.ob-embed #dobs-ontology-preview .ob-chrome {display:none}
html.ob-embed #dobs-ontology-preview .ob-body {padding:14px 16px 20px}
html.ob-embed #dobs-ontology-preview #ob-gateway-link {display:none}
@media(max-width:1260px) {body {padding-inline:14px} html.ob-embed body {padding-inline:0}}
@media(max-width:550px) {body {padding-inline:0} #dobs-ontology-preview {margin:0;border:0;border-radius:0}}
</style>
<script>
try {
  const params = new URLSearchParams(location.search);
  if (params.get('embed') === '1') document.documentElement.classList.add('ob-embed');
  const queryTheme = params.get('theme');
  const theme = (queryTheme === 'light' || queryTheme === 'dark') ? queryTheme : localStorage.getItem('ops-theme');
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.style.colorScheme = theme;
    document.documentElement.dataset.theme = theme;
  }
} catch {}
</script>
</head>
<body>
<section id="dobs-ontology-preview" lang="zh-CN" aria-label="地听语义排查工作台">
  <header class="ob-chrome">
    <div class="ob-brand"><span class="ob-mark" aria-hidden="true">听</span><strong>地听</strong><span class="ob-separator" aria-hidden="true">/</span><span class="ob-brand-platform">可观测平台</span></div>
    <div class="ob-chrome-actions"><span class="ob-demo" id="ob-source">连接网关审计</span><a id="ob-console-link" href="../ops-observability">返回工作台 <span aria-hidden="true">↗</span></a></div>
  </header>
  <main class="ob-body">
    <noscript><p role="status">开启 JavaScript 后可读取并筛选网关审计。</p></noscript>
    <header class="ob-page-title">
      <div><div class="ob-breadcrumb">语义排查</div><h1>模型网关请求调查</h1></div>
      <div class="ob-period"><span>审计窗口</span><span id="ob-window-range">等待读取</span></div>
    </header>
    <div class="ob-controls">
      <label>数据来源<select id="ob-mode"><option value="live">实时网关审计</option><option value="alert">网关质量告警快照</option></select></label>
      <label>接口<select id="ob-route" disabled><option value="">全部接口</option></select></label>
      <button id="ob-refresh" type="button">刷新</button>
      <a id="ob-gateway-link" href="../ops-observability#gateway">打开网关工作区 ↗</a>
    </div>
    <p id="ob-load-status" class="ob-status" role="status">正在读取受保护的网关证据…</p>
    <div id="ob-workspace" hidden>
    <section class="ob-ask" aria-labelledby="ob-ask-title">
      <div class="ob-ask-heading"><h2 id="ob-ask-title">问网关数据</h2><span>NVIDIA Auto Ontology</span></div>
      <p class="ob-ask-hint" id="ob-ask-hint">可查询最近同步的网关审计窗口和最新质量告警快照。</p>
      <form id="ob-ask-form">
        <label for="ob-ask-input">你的问题</label>
        <textarea id="ob-ask-input" rows="2" maxlength="1500" aria-describedby="ob-ask-hint" placeholder="例如，最近一个审计窗口里哪个接口的失败率最高？" required></textarea>
        <div class="ob-ask-actions">
          <button class="ob-ask-submit" id="ob-ask-submit" type="submit">查询数据</button>
          <button id="ob-ask-cancel" type="button" hidden>取消等待</button>
          <button type="button" data-ask-example="最新的网关质量告警快照里，确认执行了多少次 Fallback，其中多少次成功？">试问告警切换次数</button>
        </div>
      </form>
      <p id="ob-ask-status" role="status" hidden></p>
      <div id="ob-ask-result" tabindex="-1" hidden></div>
    </section>
    <details id="ob-engine" class="ob-engine">
      <summary>NVIDIA Auto Ontology <span>查看引擎与 SQL 回执</span></summary>
      <div id="ob-engine-receipt" aria-live="polite"></div>
    </details>
    <div class="ob-questions" role="group" aria-label="排查问题">
      <button type="button" data-question="fallback" aria-pressed="true">Fallback 是否生效</button>
      <button type="button" data-question="impact" aria-pressed="false">失败路由</button>
      <button type="button" data-question="cause" aria-pressed="false">超时根因</button>
    </div>

    <section class="ob-findings" aria-label="当前审计窗口的排查结论">
      <div id="ob-finding" aria-live="polite"></div>
      <a class="ob-jump" id="ob-jump" href="#ob-evidence-title">查看证据 <span aria-hidden="true">↓</span></a>
    </section>
    <section class="ob-investigation" aria-labelledby="ob-graph-title">
      <div class="ob-visual">
        <div class="ob-visual-header"><div><h2 id="ob-graph-title">切换证据链</h2><p id="ob-graph-scope"></p></div><span class="ob-visual-instruction">点选节点查看统计口径</span></div>
        <div class="ob-graph" aria-label="模型网关已结束请求、Fallback 与请求结果">
          <svg viewBox="0 0 1000 250" preserveAspectRatio="none" aria-hidden="true" class="ob-edges">
            <path data-edge="fallback" class="ob-edge observed" d="M267 120 C313 120 308 89 362 89"/>
            <path data-edge="recovered" class="ob-edge good" d="M630 76 C688 76 675 52 734 52"/>
            <path data-edge="fallback-error" class="ob-edge bad" d="M630 87 C685 87 679 135 734 135"/>
            <path data-edge="partial" class="ob-edge missing" d="M267 135 C324 135 304 213 362 213"/>
          </svg>
          <span class="ob-edge-label ob-edge-attempt" aria-hidden="true">执行</span>
          <button type="button" class="ob-node ob-node-primary" data-node="primary" aria-pressed="false">
            <span class="ob-node-label"><span class="ob-node-symbol" aria-hidden="true">↳</span>已结束请求</span><span data-node-count="primary"></span>
          </button>
          <button type="button" class="ob-node ob-node-fallback" data-node="fallback" aria-pressed="false">
            <span class="ob-node-label"><span class="ob-node-symbol" aria-hidden="true">↪</span>Fallback</span><span data-node-count="fallback"></span>
          </button>
          <button type="button" class="ob-node ob-node-recovered" data-node="recovered" aria-pressed="false">
            <span class="ob-node-label"><span class="ob-node-symbol ob-good" aria-hidden="true">✓</span>切换后成功</span><strong data-node-count="recovered"></strong>
          </button>
          <button type="button" class="ob-node ob-node-failed" data-node="fallback-error" aria-pressed="false">
            <span class="ob-node-label"><span class="ob-node-symbol ob-bad" aria-hidden="true">×</span>未确认成功</span><strong data-node-count="fallback-error"></strong>
          </button>
          <button type="button" class="ob-node ob-node-partial" data-node="partial" aria-pressed="false">
            <span class="ob-node-label"><span class="ob-node-symbol ob-warn" aria-hidden="true">?</span>执行状态未知</span><strong data-node-count="partial"></strong>
          </button>
        </div>
        <div class="ob-graph-legend" aria-label="连线图例"><span><i class="ob-legend-line"></i>已观测执行</span><span><i class="ob-legend-line ob-legend-missing"></i>执行待验证</span></div>
      </div>
      <aside id="ob-definition" aria-label="节点的语义口径与证据来源">
        <details id="ob-meaning" open>
          <summary>语义口径与来源 <span id="ob-meaning-title"></span></summary>
          <div id="ob-meaning-body" aria-live="polite"></div>
        </details>
      </aside>
    </section>

    <section class="ob-evidence" aria-labelledby="ob-evidence-title">
      <div class="ob-evidence-top">
        <div><h2 id="ob-evidence-title">请求审计样本</h2><p id="ob-evidence-summary" aria-live="polite"></p></div>
        <div class="ob-filter-actions"><button type="button" id="ob-clear-time" hidden></button></div>
      </div>
      <div class="ob-timeline-area">
        <div class="ob-timeline-top"><strong>失败样本时间分布</strong><div class="ob-timeline-legend"><span><i class="ob-bad"></i>其他失败</span><span><i class="ob-warn"></i>超时</span></div></div>
        <div id="ob-timeline" class="ob-timeline" role="group" aria-label="按等长时段筛选失败样本"></div>
      </div>
      <div class="ob-evidence-bottom">
        <div id="ob-list"></div>
        <aside id="ob-trace" aria-label="请求审计样本详情" aria-live="polite"></aside>
      </div>
    </section>
    </div>
  </main>
</section>

<style>
#dobs-ontology-preview {
  color-scheme:inherit;
  --surface:light-dark(#faf9f6,#1b1d1f);
  --paper:light-dark(#fffefa,#222426);
  --ink:light-dark(#242521,#eeece7);
  --muted:light-dark(#666861,#aaa9a1);
  --line:light-dark(#e4e1d9,#373a3a);
  --focus:light-dark(#c2410c,#f97316);
  --focus-wash:light-dark(#fdf2eb,#342318);
  --positive:light-dark(#00875a,#6ee7b7);
  --negative:light-dark(#b42318,#fca5a5);
  --warning:light-dark(#9a5b13,#fdba74);
  --graph-bg:#1c1e21; --graph-text:#f4f3ef; --graph-muted:#b5b3ac;
  --graph-line:#3a3d42; --graph-node:#25282c; --graph-selected:#38261a;
  --graph-accent:#fb923c; --graph-good:#6ee7b7; --graph-bad:#fca5a5; --graph-warn:#fcd34d;
  background:var(--surface); color:var(--ink); border:1px solid var(--line); border-radius:18px; overflow:hidden;
  font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif; text-align:left; width:100%;
}
#dobs-ontology-preview *, #dobs-ontology-preview *::before, #dobs-ontology-preview *::after {box-sizing:border-box}
#dobs-ontology-preview [hidden] {display:none!important}
#dobs-ontology-preview h1,#dobs-ontology-preview h2,#dobs-ontology-preview h3,#dobs-ontology-preview p {margin:0; color:inherit}
#dobs-ontology-preview button {font:inherit; color:inherit; cursor:pointer; text-align:inherit}
#dobs-ontology-preview button:focus-visible {outline:2px solid var(--focus); outline-offset:3px}
#dobs-ontology-preview code {font:500 .92em/1.4 ui-monospace,SFMono-Regular,Consolas,monospace; color:inherit; padding:0; background:none; overflow-wrap:anywhere}
#dobs-ontology-preview .ob-chrome {padding:10px clamp(13px,2.6vw,26px); min-height:52px; background:var(--paper); border-bottom:1px solid var(--line); display:flex; justify-content:space-between; align-items:center; gap:10px}
#dobs-ontology-preview .ob-brand {display:flex; align-items:center; gap:8px; color:var(--muted); white-space:nowrap; font-size:12px}
#dobs-ontology-preview .ob-brand strong {color:var(--ink); font-size:16px; letter-spacing:-.05em}
#dobs-ontology-preview .ob-mark {background:var(--focus-wash); color:var(--focus); width:27px; height:27px; border-radius:7px; display:grid; place-items:center; font-size:16px; font-weight:780; letter-spacing:-.1em}
#dobs-ontology-preview .ob-separator {opacity:.52; margin:0 3px}
#dobs-ontology-preview .ob-demo {white-space:nowrap; color:var(--warning); font-size:11px; display:flex; gap:6px; align-items:center; padding:3px 8px; border:1px solid var(--line); border-radius:20px}
#dobs-ontology-preview .ob-chrome-actions {display:flex;align-items:center;gap:10px}
#dobs-ontology-preview #ob-console-link {color:var(--focus);font-size:12px;font-weight:650;white-space:nowrap;text-decoration:none}
#dobs-ontology-preview #ob-console-link:hover {text-decoration:underline}
#dobs-ontology-preview #ob-console-link:focus-visible {outline:2px solid var(--focus);outline-offset:3px;border-radius:2px}
@media(max-width:390px) {
  #dobs-ontology-preview .ob-brand-platform,#dobs-ontology-preview .ob-separator {display:none}
}
@media(pointer:coarse) {
  #dobs-ontology-preview #ob-console-link {padding:12px 0}
}
#dobs-ontology-preview .ob-demo span {width:5px; height:5px; background:currentColor; border-radius:50%}
#dobs-ontology-preview .ob-body {padding:18px clamp(12px,2.6vw,26px) 24px; min-width:0}
#dobs-ontology-preview .ob-page-title {display:flex; flex-wrap:wrap; justify-content:space-between; align-items:flex-end; gap:10px 16px; margin-bottom:14px}
#dobs-ontology-preview .ob-breadcrumb {display:flex; flex-wrap:wrap; align-items:center; gap:8px; color:var(--muted); font-size:12px; margin-bottom:4px}
#dobs-ontology-preview h1 {font-size:clamp(24px,4vw,35px); letter-spacing:-.05em; font-weight:750; line-height:1.2}
#dobs-ontology-preview .ob-period {display:flex; gap:7px; align-items:baseline; flex-wrap:wrap; padding:5px 0; font-size:12px; color:var(--muted); font-variant-numeric:tabular-nums}
#dobs-ontology-preview .ob-period time {color:var(--ink); font-weight:650}
#dobs-ontology-preview .ob-period small {font-size:11px}
#dobs-ontology-preview .ob-questions {display:flex; gap:4px; flex-wrap:wrap; border-bottom:1px solid var(--line); margin-bottom:13px}
#dobs-ontology-preview .ob-questions button {position:relative; border:0; border-radius:6px 6px 0 0; background:none; padding:8px 12px; color:var(--muted); font-size:13px; font-weight:650}
#dobs-ontology-preview .ob-questions button:hover {background:var(--focus-wash)}
#dobs-ontology-preview .ob-questions button[aria-pressed=true] {color:var(--focus)}
#dobs-ontology-preview .ob-questions button[aria-pressed=true]::after {content:""; position:absolute; bottom:-1px; height:2px; left:10px; right:10px; background:currentColor; border-radius:2px}
#dobs-ontology-preview .ob-investigation {display:grid; grid-template-columns:minmax(0,2.25fr) minmax(235px,1fr); border:1px solid var(--line); border-radius:14px; overflow:hidden; background:var(--paper); margin-bottom:13px}
#dobs-ontology-preview .ob-visual {min-width:0; padding:13px 17px 12px; color:var(--graph-text); background:radial-gradient(ellipse at 49% 36%,#24203d 0%,var(--graph-bg) 80%)}
#dobs-ontology-preview .ob-visual-header {display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; column-gap:10px}
#dobs-ontology-preview h2 {font-size:15px; font-weight:670; letter-spacing:-.025em}
#dobs-ontology-preview .ob-visual-instruction {font-size:11px;color:var(--graph-muted)}
#dobs-ontology-preview .ob-graph {position:relative; height:206px; margin-top:5px; background-image:radial-gradient(#464360 0.6px,transparent 0.7px); background-size:16px 16px; background-position:center}
#dobs-ontology-preview .ob-edges {position:absolute; inset:0; width:100%; height:100%; pointer-events:none}
#dobs-ontology-preview .ob-edge {fill:none; stroke:#767493; stroke-width:1.5; vector-effect:non-scaling-stroke; transition:stroke .2s,opacity .2s; opacity:.88}
#dobs-ontology-preview .ob-edge.configured {stroke-dasharray:3 4; stroke:var(--graph-accent); opacity:.73}
#dobs-ontology-preview .ob-edge.missing {stroke-dasharray:2 4; stroke:var(--graph-warn); opacity:.64}
#dobs-ontology-preview .ob-edge[data-active=true] {stroke:var(--graph-accent); opacity:1; stroke-width:2}
#dobs-ontology-preview .ob-edge.good[data-active=true] {stroke:var(--graph-good)}
#dobs-ontology-preview .ob-edge.bad[data-active=true] {stroke:var(--graph-bad)}
#dobs-ontology-preview .ob-edge.missing[data-active=true] {stroke:var(--graph-warn)}
#dobs-ontology-preview .ob-edge-label {position:absolute; color:var(--graph-muted); font-size:10px; background:var(--graph-bg); line-height:1.4; pointer-events:none}
#dobs-ontology-preview .ob-edge-attempt {left:29%; top:35.5%}
#dobs-ontology-preview .ob-node {position:absolute; width:27%; display:grid; align-content:center; gap:3px; padding:8px 10px; border:1px solid var(--graph-line); border-radius:9px; color:var(--graph-text); background:var(--graph-node); min-height:58px; transform:translateY(-50%); transition:background .2s,border-color .2s; overflow-wrap:anywhere}
#dobs-ontology-preview .ob-node:hover {background:#2c2a44;border-color:#807d9e}
#dobs-ontology-preview .ob-node:focus-visible {outline-color:var(--graph-accent)}
#dobs-ontology-preview .ob-node[data-inspected=true] {background:#27223f;border-color:#7b67b8}
#dobs-ontology-preview .ob-node[aria-pressed=true] {background:var(--graph-selected);border-color:var(--graph-accent);box-shadow:0 0 0 2px #b5a1ff25}
#dobs-ontology-preview .ob-node-primary {left:0;top:48%}
#dobs-ontology-preview .ob-node-fallback {left:36%;top:32%}
#dobs-ontology-preview .ob-node-recovered {left:73%;top:21%}
#dobs-ontology-preview .ob-node-failed {left:73%;top:54%}
#dobs-ontology-preview .ob-node-partial {left:36%;top:85%}
#dobs-ontology-preview .ob-node-label {display:flex;align-items:center;gap:4px;color:var(--graph-muted);font-size:11px;font-weight:630}
#dobs-ontology-preview .ob-node strong {font-size:14px; font-weight:720; letter-spacing:-.03em; line-height:1.16}
#dobs-ontology-preview .ob-node-primary [data-node-count], #dobs-ontology-preview .ob-node-fallback [data-node-count] {font:650 14px/1.25 ui-monospace,SFMono-Regular,Consolas,monospace}
#dobs-ontology-preview .ob-node > span:last-child:not(.ob-node-label) {color:var(--graph-muted);font-size:11px}
#dobs-ontology-preview .ob-node-symbol {font-size:12px;color:var(--graph-accent);font-weight:760; flex:none}
#dobs-ontology-preview .ob-node-symbol.ob-good {color:var(--graph-good)}
#dobs-ontology-preview .ob-node-symbol.ob-bad {color:var(--graph-bad)}
#dobs-ontology-preview .ob-node-symbol.ob-warn {color:var(--graph-warn)}
#dobs-ontology-preview .ob-graph-legend {display:flex; gap:5px 14px; flex-wrap:wrap; color:var(--graph-muted); font-size:11px}
#dobs-ontology-preview .ob-graph-legend > span,#dobs-ontology-preview .ob-timeline-legend > span {display:flex;align-items:center;gap:6px}
#dobs-ontology-preview .ob-legend-line {width:15px;border-top:1.5px solid var(--graph-muted)}
#dobs-ontology-preview .ob-legend-dashed {border-top-style:dashed;border-color:var(--graph-accent)}
#dobs-ontology-preview .ob-legend-missing {border-top-style:dotted;border-color:var(--graph-warn)}
#dobs-ontology-preview #ob-definition {padding:15px 16px;min-width:0}
#dobs-ontology-preview .ob-label {display:block;color:var(--muted);font-size:11px;font-weight:670;margin-bottom:4px}
#dobs-ontology-preview #ob-finding h3 {font-size:16px;font-weight:740;line-height:1.35}
#dobs-ontology-preview #ob-definition h3 {font-size:13px;font-weight:680}
#dobs-ontology-preview #ob-finding p,#dobs-ontology-preview #ob-definition p {color:var(--muted);font-size:12px;margin-top:5px}
#dobs-ontology-preview #ob-definition code {display:block;color:var(--focus);font-size:10.5px;margin-top:5px}
#dobs-ontology-preview .ob-hero-value {display:flex;gap:7px;align-items:baseline;margin:1px 0 3px}
#dobs-ontology-preview .ob-hero-value b {font-size:34px;line-height:1.1;letter-spacing:-.06em;font-variant-numeric:tabular-nums;color:var(--focus)}
#dobs-ontology-preview .ob-hero-value span {font-size:11px;color:var(--muted);font-weight:620}
#dobs-ontology-preview .ob-evidence {border:1px solid var(--line);border-radius:13px;background:var(--paper);overflow:hidden}
#dobs-ontology-preview .ob-evidence-top {display:flex;justify-content:space-between;align-items:center;gap:8px;padding:11px 15px 8px}
#dobs-ontology-preview #ob-evidence-summary {color:var(--muted);font-size:12px;margin-top:2px}
#dobs-ontology-preview .ob-filter-actions button,#dobs-ontology-preview .ob-more {border:0;background:none;color:var(--focus);font-size:12px;font-weight:660;border-radius:5px;padding:5px 8px;white-space:nowrap}
#dobs-ontology-preview .ob-filter-actions button:hover,#dobs-ontology-preview .ob-more:hover {background:var(--focus-wash)}
#dobs-ontology-preview .ob-timeline-area {margin:0 15px 9px;padding:6px 11px 5px;background:var(--surface);border-radius:7px}
#dobs-ontology-preview .ob-timeline-top {display:flex;justify-content:space-between;align-items:baseline;gap:4px 9px;flex-wrap:wrap;font-size:11px;color:var(--muted)}
#dobs-ontology-preview .ob-timeline-legend {display:flex;flex-wrap:wrap;gap:3px 9px}
#dobs-ontology-preview .ob-timeline-legend i {width:6px;height:6px;border-radius:2px;background:currentColor}
#dobs-ontology-preview .ob-good {color:var(--positive)}
#dobs-ontology-preview .ob-bad {color:var(--negative)}
#dobs-ontology-preview .ob-warn {color:var(--warning)}
#dobs-ontology-preview .ob-timeline {display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:3px;margin-top:3px}
#dobs-ontology-preview .ob-bin {padding:2px 2px 1px;border:0;border-radius:6px;background:none;display:grid;gap:2px;justify-items:center;min-width:0;transition:background .18s}
#dobs-ontology-preview .ob-bin:hover,#dobs-ontology-preview .ob-bin[aria-pressed=true] {background:var(--focus-wash)}
#dobs-ontology-preview .ob-bin[aria-pressed=true] .ob-bin-time {color:var(--focus);font-weight:700}
#dobs-ontology-preview .ob-bin-bars {height:62px;width:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;border-bottom:1px solid var(--line);padding-bottom:1px}
#dobs-ontology-preview .ob-bin-stack {width:min(58%,68px);display:flex;flex-direction:column;justify-content:flex-end;overflow:hidden;border-radius:4px 4px 0 0}
#dobs-ontology-preview .ob-bin-stack i {display:block;background:currentColor}
#dobs-ontology-preview .ob-bin-total {font:600 10px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--muted)}
#dobs-ontology-preview .ob-bin-time {font:500 11px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--muted)}
#dobs-ontology-preview .ob-evidence-bottom {border-top:1px solid var(--line);display:grid;grid-template-columns:minmax(0,1.5fr) minmax(210px,1fr)}
#dobs-ontology-preview #ob-list,#dobs-ontology-preview #ob-trace {min-width:0}
#dobs-ontology-preview #ob-trace {border-left:1px solid var(--line);padding:12px 15px;background:var(--surface)}
#dobs-ontology-preview #ob-trace h3 {font-size:13px;font-weight:700}
#dobs-ontology-preview #ob-trace p {font-size:12px;color:var(--muted);margin-top:4px}
#dobs-ontology-preview .ob-list-head {display:grid;grid-template-columns:minmax(0,.74fr) minmax(0,1.26fr) minmax(0,.68fr);gap:5px;color:var(--muted);font-size:11px;padding:6px 14px;border-bottom:1px solid var(--line)}
#dobs-ontology-preview .ob-row {display:grid;grid-template-columns:minmax(0,.74fr) minmax(0,1.26fr) minmax(0,.68fr);align-items:center;gap:5px;width:100%;padding:6px 14px;border:0;border-bottom:1px solid var(--line);background:none;font-size:12px}
#dobs-ontology-preview .ob-row:hover,#dobs-ontology-preview .ob-row[aria-pressed=true] {background:var(--focus-wash)}
#dobs-ontology-preview .ob-row[aria-pressed=true] {box-shadow:inset 2px 0 var(--focus)}
#dobs-ontology-preview .ob-row small {font-size:10px;color:var(--muted);margin-left:5px;white-space:nowrap}
#dobs-ontology-preview .ob-more {margin:4px 6px}
#dobs-ontology-preview .ob-empty {margin:0;padding:12px 15px;font-size:13px;color:var(--muted)}
#dobs-ontology-preview .ob-steps {list-style:none;padding:0;margin:8px 0 0}
#dobs-ontology-preview .ob-steps li {position:relative;border-left:1px solid var(--line);padding:0 0 7px 9px;margin-left:3px;font-size:12px;color:var(--muted)}
#dobs-ontology-preview .ob-steps li:last-child {padding-bottom:0}
#dobs-ontology-preview .ob-steps li::before {content:"";position:absolute;left:-4px;top:4px;width:7px;height:7px;background:var(--paper);border:1.5px solid var(--focus);border-radius:50%}
#dobs-ontology-preview .ob-steps strong {display:block;color:var(--ink);font-size:12px;font-weight:660}
@media (max-width:735px) {
  #dobs-ontology-preview .ob-investigation {grid-template-columns:1fr}
  #dobs-ontology-preview #ob-definition {border-top:1px solid var(--line)}
}
@media (max-width:520px) {
  #dobs-ontology-preview .ob-body {padding-top:13px}
  #dobs-ontology-preview .ob-visual {padding:11px 10px}
  #dobs-ontology-preview .ob-graph {height:174px}
  #dobs-ontology-preview .ob-node {padding:6px 4px;gap:2px}
  #dobs-ontology-preview .ob-node-label,#dobs-ontology-preview .ob-node > span:last-child:not(.ob-node-label) {font-size:10px}
  #dobs-ontology-preview .ob-node-primary strong,#dobs-ontology-preview .ob-node-fallback strong {font-size:10px}
  #dobs-ontology-preview .ob-edge-label {display:none}
  #dobs-ontology-preview #ob-definition {padding:10px}
  #dobs-ontology-preview #ob-finding h3 {font-size:14px}
  #dobs-ontology-preview .ob-hero-value b {font-size:27px}
  #dobs-ontology-preview .ob-hero-value {flex-wrap:wrap;gap:1px 5px}
  #dobs-ontology-preview .ob-evidence-bottom {grid-template-columns:1fr}
  #dobs-ontology-preview #ob-trace {border-left:0;border-bottom:1px solid var(--line);padding-top:9px}
  #dobs-ontology-preview .ob-row small {display:block;margin-left:0}
  #dobs-ontology-preview .ob-row code {overflow-wrap:anywhere}
}
@media (max-width:360px) {
  #dobs-ontology-preview .ob-questions button {padding-inline:7px;font-size:12px}
  #dobs-ontology-preview .ob-node-symbol {display:none}
}
@media (pointer:coarse) {
  #dobs-ontology-preview .ob-questions button,#dobs-ontology-preview .ob-row,#dobs-ontology-preview .ob-filter-actions button,#dobs-ontology-preview .ob-more {min-height:44px}
}
@media (prefers-reduced-motion:reduce) {
  #dobs-ontology-preview * {transition:none!important}
}

#dobs-ontology-preview .ob-findings {display:flex;align-items:center;gap:14px;padding:12px 16px;margin-bottom:12px;border:1px solid var(--line);border-radius:12px;background:var(--paper)}
#dobs-ontology-preview #ob-finding {display:grid;grid-template-columns:minmax(118px,auto) minmax(0,1fr);align-items:center;gap:15px;flex:1;min-width:0}
#dobs-ontology-preview .ob-finding-value {border-right:1px solid var(--line);padding-right:15px}
#dobs-ontology-preview .ob-finding-scope {color:var(--muted);font-size:11px}
#dobs-ontology-preview .ob-jump {display:inline-flex;align-items:center;gap:5px;color:var(--focus);font-size:12px;font-weight:670;text-decoration:none;white-space:nowrap;padding:7px 8px;border-radius:6px;background:var(--focus-wash)}
#dobs-ontology-preview .ob-jump:hover {text-decoration:underline}
#dobs-ontology-preview .ob-jump:focus-visible {outline:2px solid var(--focus);outline-offset:2px}
#dobs-ontology-preview #ob-evidence-title {scroll-margin-top:16px}
#dobs-ontology-preview #ob-graph-scope {font-size:11px;color:var(--graph-muted);margin-top:2px}
#dobs-ontology-preview .ob-edge[data-available=false]:not(.configured) {opacity:.24}
#dobs-ontology-preview .ob-node[data-empty=true][aria-pressed=false] {border-color:#3f3d58;background:#1b1b2d}
#dobs-ontology-preview #ob-meaning > summary {display:none}
#dobs-ontology-preview .ob-status-note {color:var(--warning);font-size:10px;white-space:nowrap;margin-left:5px}
#dobs-ontology-preview #ob-definition h3 code {display:inline;color:inherit;font-size:12px}
#dobs-ontology-preview .ob-field {margin-top:10px;padding-top:8px;border-top:1px solid var(--line)}
#dobs-ontology-preview .ob-field .ob-label {margin-bottom:1px}
#dobs-ontology-preview .ob-field #ob-node-source {display:block;font-size:12px;color:var(--ink)}
#dobs-ontology-preview .ob-filter-actions {display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px}
#dobs-ontology-preview .ob-filter-actions button {border:1px solid var(--line);background:var(--surface)}
@media (max-width:520px) {
  #dobs-ontology-preview .ob-findings {gap:6px;align-items:flex-start;position:relative;padding:10px;margin-bottom:10px}
  #dobs-ontology-preview #ob-finding {display:block}
  #dobs-ontology-preview .ob-finding-value {border:0;padding:0;margin-bottom:4px}
  #dobs-ontology-preview .ob-finding-value .ob-hero-value {padding-right:83px}
  #dobs-ontology-preview .ob-jump {position:absolute;right:10px;top:13px}
  #dobs-ontology-preview .ob-visual-instruction {display:none}
  #dobs-ontology-preview .ob-node-primary strong,#dobs-ontology-preview .ob-node-fallback strong {display:none}
  #dobs-ontology-preview .ob-node {min-height:47px}
  #dobs-ontology-preview .ob-field {margin-top:6px;padding-top:5px}
  #dobs-ontology-preview #ob-meaning > summary {display:list-item;cursor:pointer;font-size:12px;color:var(--ink);font-weight:670;padding:4px 0}
  #dobs-ontology-preview #ob-meaning > summary span {color:var(--muted);font-size:11px;font-weight:500;margin-left:6px}
  #dobs-ontology-preview #ob-meaning[open] #ob-meaning-body {padding-top:6px}
  #dobs-ontology-preview .ob-status-note {display:block;margin-left:0}
  #dobs-ontology-preview .ob-evidence-top {flex-wrap:wrap}
  #dobs-ontology-preview .ob-filter-actions {justify-content:flex-start}
}
@media (pointer:coarse) and (max-width:520px) {
  #dobs-ontology-preview .ob-jump {padding-block:12px;top:8px}
}
#dobs-ontology-preview .ob-controls {display:flex;flex-wrap:wrap;gap:8px 12px;align-items:flex-end;margin-bottom:12px}
#dobs-ontology-preview .ob-controls label {display:grid;gap:3px;font-size:11px;color:var(--muted);min-width:0}
#dobs-ontology-preview .ob-controls select,#dobs-ontology-preview .ob-controls button {font:inherit;color:var(--ink);background:var(--paper);border:1px solid var(--line);border-radius:6px;min-height:33px;padding:4px 7px;max-width:100%}
#dobs-ontology-preview .ob-controls select {font-size:13px}
#dobs-ontology-preview .ob-controls a {color:var(--focus);font-size:12px;font-weight:630;padding:8px 0}
#dobs-ontology-preview .ob-status {margin:8px 0 12px;padding:11px 13px;background:var(--paper);border:1px solid var(--line);border-radius:8px;color:var(--muted)}
#dobs-ontology-preview .ob-status[data-kind=warn] {color:var(--warning)}
#dobs-ontology-preview .ob-engine {margin-bottom:12px;padding:0 12px;background:var(--paper);border:1px solid var(--line);border-radius:8px}
#dobs-ontology-preview .ob-engine summary {padding:8px 0;color:var(--ink);font-size:12px;font-weight:670;cursor:pointer}
#dobs-ontology-preview .ob-engine summary span {font-weight:500;color:var(--muted);margin-left:5px}
#dobs-ontology-preview .ob-ask {margin-bottom:12px;padding:13px 15px;background:var(--paper);border:1px solid var(--line);border-radius:12px}
#dobs-ontology-preview .ob-ask-heading {display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
#dobs-ontology-preview .ob-ask-heading span,#dobs-ontology-preview .ob-ask-hint {color:var(--muted);font-size:12px}
#dobs-ontology-preview .ob-ask-hint {margin-top:3px}
#dobs-ontology-preview #ob-ask-form {display:grid;gap:6px;margin-top:10px}
#dobs-ontology-preview #ob-ask-form label {font-size:12px;font-weight:650}
#dobs-ontology-preview #ob-ask-input {font:inherit;color:var(--ink);background:var(--surface);border:1px solid var(--line);border-radius:8px;min-width:0;width:100%;padding:8px;resize:vertical}
#dobs-ontology-preview #ob-ask-input:focus-visible,#dobs-ontology-preview #ob-ask-result:focus-visible {outline:2px solid var(--focus);outline-offset:2px}
#dobs-ontology-preview .ob-ask-actions {display:flex;gap:7px;align-items:center;flex-wrap:wrap}
#dobs-ontology-preview .ob-ask-actions button {padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:var(--surface);font-size:12px}
#dobs-ontology-preview .ob-ask-actions .ob-ask-submit {background:var(--focus);border-color:var(--focus);color:light-dark(#fff,#1d2131);font-weight:700}
#dobs-ontology-preview .ob-ask-actions button:disabled {opacity:.6;cursor:wait}
#dobs-ontology-preview #ob-ask-status {margin-top:8px;color:var(--muted);font-size:12px}
#dobs-ontology-preview #ob-ask-status[data-kind=warn] {color:var(--warning)}
#dobs-ontology-preview #ob-ask-result {margin-top:10px;padding-top:10px;border-top:1px solid var(--line);display:grid;gap:7px;min-width:0;overflow-wrap:anywhere}
#dobs-ontology-preview #ob-ask-result h3 {font-size:13px}
#dobs-ontology-preview #ob-ask-result .ob-query-answer {white-space:pre-wrap;font-size:13px}
#dobs-ontology-preview #ob-ask-result details {background:var(--surface);border:1px solid var(--line);border-radius:7px;padding:7px 9px;font-size:12px}
#dobs-ontology-preview #ob-ask-result summary {font-weight:650;cursor:pointer}
#dobs-ontology-preview #ob-ask-result pre {margin:6px 0 0;white-space:pre-wrap}
#dobs-ontology-preview .ob-query-evidence {padding-left:18px;margin:5px 0 0;display:grid;gap:3px}
#dobs-ontology-preview .ob-query-evidence a {color:var(--focus);font-size:12px;margin-left:6px}
#dobs-ontology-preview .ob-query-table-scroll {overflow:auto;max-width:100%;margin-top:5px}
#dobs-ontology-preview .ob-query-table-scroll table {width:100%;border-collapse:collapse;text-align:left;font-variant-numeric:tabular-nums}
#dobs-ontology-preview .ob-query-table-scroll th,#dobs-ontology-preview .ob-query-table-scroll td {border-bottom:1px solid var(--line);padding:5px;vertical-align:top;min-width:82px}
@media(max-width:520px) {#dobs-ontology-preview #ob-ask-input {font-size:16px}}
@media(pointer:coarse) {#dobs-ontology-preview .ob-ask-actions button {min-height:44px}}
#dobs-ontology-preview #ob-engine-receipt {padding:0 0 10px;font-size:12px;display:grid;gap:5px}
#dobs-ontology-preview #ob-engine-receipt pre {margin:3px 0 0;padding:8px;border-radius:6px;background:var(--surface);white-space:pre-wrap}
#dobs-ontology-preview #ob-engine-receipt code {overflow-wrap:anywhere}
#dobs-ontology-preview .ob-demo {color:var(--focus)}
#dobs-ontology-preview .ob-row code {font-size:11px;overflow-wrap:anywhere}
@media(max-width:520px) {
  #dobs-ontology-preview .ob-controls label {flex:1 1 125px}
  #dobs-ontology-preview .ob-controls select {width:100%;font-size:16px}
}
@media(pointer:coarse) {
  #dobs-ontology-preview .ob-controls select,#dobs-ontology-preview .ob-controls button {min-height:44px}
}
</style>

<script>
(() => {
  'use strict';
  const root = document.getElementById('dobs-ontology-preview');
  const find = (key) => root.querySelector('#ob-' + key);
  const consolePath = location.pathname.replace(/\/semantic-investigation\/?$/, '');
  const base = consolePath.replace(/\/ops-observability$/, '');
  const consoleLink = find('console-link');
  consoleLink.href = consolePath;
  find('gateway-link').href = consolePath + '#gateway';
  const narrow = matchMedia('(max-width: 520px)');
  const branches = {
    primary: ['已结束请求','该接口在审计窗口内符合网关统计口径的已完成请求。','Gateway Audit · route.total'],
    fallback: ['确认执行 Fallback','只有网关结束事件明确记录 fallbackHops > 0，才计入执行。','Gateway Audit · end.fallbackHops > 0'],
    recovered: ['切换后成功','确认执行 Fallback，且网关记录请求正常结束。','Gateway Audit · fallbackSuccessful'],
    'fallback-error': ['切换后未确认成功','确认执行过 Fallback，但审计没有记录请求最终成功。','Gateway Audit · fallbackRequests − fallbackSuccessful'],
    partial: ['切换执行未知','该请求缺少有效的 Fallback 执行字段，无法判定是否切换。','Gateway Audit · total − fallbackObserved'],
  };
  const labels = {
    empty_response:'空回复', incomplete_stream:'流中断', reasoning_only:'只有推理内容',
    upstream_timeout:'上游超时', stream_idle_timeout:'流空闲超时', upstream_error:'上游错误',
    capacity_rejected:'容量拒绝', network_error:'网络错误', no_content:'无正文',
    proxy_5xx:'代理 5xx', http_5xx:'HTTP 5xx',
  };
  const timeFormat = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai',hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const dateFormat = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai',hour12:false,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const num = new Intl.NumberFormat('zh-CN');
  const pct = new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1});
  const count = (x) => Number.isSafeInteger(x) && x >= 0 ? x : 0;
  const isTimeout = (sample) => ['upstream_timeout','stream_idle_timeout'].includes(sample.reason);
  const node = (tag, text, cls) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (cls) element.className = cls;
    return element;
  };
  const state = {mode:'live',question:'fallback',route:'',branch:'fallback',bin:null,selection:null,data:null,seq:0,controller:null};
  let askController = null;
  let askIdentity = null;
  const latest = new URLSearchParams(location.search).get('at');
  if (latest) {
    state.mode = 'alert';
    find('mode').value = 'alert';
  }

  function auth() {
    const headers = {'x-rdk-ops-read-only':'1'};
    let tenant = '';
    try {
      const admin = sessionStorage.getItem('d_obs_admin_token') || localStorage.getItem('d_obs_admin_token');
      if (admin) headers['x-admin-token'] = admin;
      else {
        tenant = sessionStorage.getItem('d_obs_active_tenant') || '';
        if (sessionStorage.getItem('d_obs_tenant_token')) tenant ||= 'tenant-token';
      }
      const ownSession = sessionStorage.getItem('d_obs_sso_session');
      const session = ownSession || localStorage.getItem('rdk_sso_session_mirror');
      const cloud = !ownSession && localStorage.getItem('rdk_sso_session_mirror_cloud');
      if (session) headers['x-rdk-sso-session'] = session;
      if (cloud) headers['x-rdk-sso-session-cloud'] = cloud;
    } catch {}
    return {headers,tenant,identity:JSON.stringify([headers,tenant])};
  }

  function report(message, kind='notice') {
    const status = find('load-status');
    status.textContent = message;
    status.dataset.kind = kind;
    status.hidden = !message;
  }
  function validWindow(from,to) {
    const start = typeof from === 'string' ? Date.parse(from) : NaN;
    const end = typeof to === 'string' ? Date.parse(to) : NaN;
    return Number.isFinite(start) && Number.isFinite(end) && end > start && end - start <= 86_400_000 ? {start,end} : null;
  }
  function unpack(data, mode) {
    const evidence = mode === 'alert' ? data.evidence : data;
    const window = validWindow(evidence?.windowStart,evidence?.windowEnd);
    if (!window) throw new Error('bad-response');
    const traffic = mode === 'alert' ? data.gatewayTraffic : data.traffic;
    if (!traffic) return {window,unavailable:true,routes:[],samples:[],links:{},source:'历史快照',occurredAt:data.occurredAt};
    if (!Array.isArray(traffic.routes) || !Number.isFinite(window.end)) throw new Error('bad-response');
    const routes = traffic.routes.filter(row => typeof row?.route === 'string').slice(0,12);
    const routeNames = new Set(routes.map(row => row.route));
    const samples = (Array.isArray(traffic.failureSamples) ? traffic.failureSamples : []).filter(row =>
      routeNames.has(row?.route) && Number.isFinite(row.startedAtMs) && row.startedAtMs >= window.start && row.startedAtMs < window.end
    ).slice(0,20).map((sample,index) => ({...sample,index}));
    return {
      window,routes,samples,links:mode === 'alert' ? (data.traceLinks || {}) : {},
      source:mode === 'live' ? '实时网关审计' : evidence.source === 'historical-reconstruction' ? '历史审计回溯' : '网关告警快照',
      occurredAt:mode === 'alert' ? data.occurredAt : null,
      stale:mode === 'live' && data.stale !== false
    };
  }
  async function load() {
    state.controller?.abort();
    const seq = ++state.seq;
    const context = auth();
    if (askIdentity !== null && askIdentity !== context.identity) resetAsk();
    state.data = null;
    state.controller = new AbortController();
    const mode = state.mode;
    find('window-range').textContent = '等待读取';
    find('workspace').hidden = true;
    find('engine').open = false;
    find('engine-receipt').replaceChildren();
    find('route').disabled = true;
    find('refresh').disabled = true;
    find('source').textContent = '连接网关审计';
    report('正在读取受保护的网关证据…');
    const endpoint = mode === 'live' ? '/api/ops/observability/gateway/traffic' :
      '/api/ops/observability/alerts/gateway-request-quality/evidence?view=gateway-traffic' +
      (latest ? '&at=' + encodeURIComponent(latest) : '');
    try {
      if (context.tenant) throw new Error('denied');
      const response = await fetch(base+endpoint,{headers:context.headers,credentials:'same-origin',cache:'no-store',
        signal:AbortSignal.any([state.controller.signal,AbortSignal.timeout(12000)])});
      if (response.status === 403 || response.status === 401) throw new Error('denied');
      if (response.status === 404 && mode === 'alert') throw new Error('missing-alert');
      if (!response.ok) throw new Error('unavailable');
      const payload = await response.json();
      if (payload.ok !== true) throw new Error('bad-response');
      if (seq !== state.seq) return;
      if (auth().identity !== context.identity) throw new Error('identity');
      const data = unpack(payload,mode);
      state.data = data;
      state.bin = null;
      state.selection = null;
      const routeControl = find('route');
      routeControl.replaceChildren(new Option('全部接口',''),...data.routes.map(row=>new Option(row.route,row.route)));
      if (!data.routes.some(row=>row.route===state.route)) state.route = '';
      routeControl.value = state.route;
      routeControl.disabled = data.routes.length === 0;
      find('window-range').textContent = dateFormat.format(data.window.start) + ' – ' + timeFormat.format(data.window.end) + ' UTC+8';
      find('source').textContent = data.source;
      if (data.unavailable) {
        report('该告警快照没有可用的网关审计统计。请选择实时网关审计。','empty');
        return;
      }
      if (data.stale) report('审计采集已超过新鲜度阈值。以下为可读取记录，当前状态仍待确认。','warn');
      else if (!data.routes.length) report('该窗口没有符合网关审计统计口径的已结束请求。','empty');
      else report('');
      find('workspace').hidden = false;
      render();
    } catch (error) {
      if (seq !== state.seq) return;
      find('source').textContent = '数据未加载';
      const hints = {
        denied:'使用平台运营管理员身份进入工作台，并切换到平台视角后重试。',
        'missing-alert':'找不到对应的网关质量告警快照。可切换到实时网关审计。',
        identity:'读取期间登录身份或视角发生变化，请重试。',
      };
      report(hints[error.message] || '暂时无法读取网关审计。请稍后刷新重试。','warn');
    } finally {
      if (seq === state.seq) find('refresh').disabled = false;
    }
  }

  function routeStats() {
    const rows = state.data.routes.filter(row => !state.route || row.route === state.route);
    return rows.reduce((total,row)=>{
      total.requests += count(row.total);
      total.failures += count(row.failed);
      total.timeouts += count(row.timeout);
      total.observed += count(row.fallbackObserved);
      total.executed += count(row.fallbackRequests);
      total.success += count(row.fallbackSuccessful);
      return total;
    },{requests:0,failures:0,timeouts:0,observed:0,executed:0,success:0});
  }
  function renderFinding(stats) {
    let label = '确认执行后的成功率';
    let value = stats.executed ? pct.format(stats.success/stats.executed) : '—';
    let title = stats.executed ? num.format(stats.success)+' 个请求在切换后成功' : stats.observed ? '未观测到 Fallback 执行' : '当前窗口没有可用的 Fallback 执行记录';
    let detail = '已确认执行 '+num.format(stats.executed)+' 次 · 有执行状态 '+num.format(stats.observed)+' / '+num.format(stats.requests)+' 条请求。';
    if (state.question === 'impact') {
      label = '请求失败率';
      value = stats.requests ? pct.format(stats.failures/stats.requests) : '—';
      const leading = state.data.routes.filter(row=>!state.route || row.route===state.route).toSorted((a,b)=>count(b.failed)-count(a.failed))[0];
      title = num.format(stats.failures)+' 条请求失败';
      detail = count(leading?.failed) ? '当前范围失败最多的接口是 '+leading.route+'，共 '+num.format(leading.failed)+' 条。' : '当前范围未观察到符合审计口径的失败。';
    }
    if (state.question === 'cause') {
      label = '根因';
      value = '待验证';
      title = '观测到 '+num.format(stats.timeouts)+' 条超时请求';
      detail = '审计类型包括上游超时与流空闲超时。判断原因还需要关联链路或上游服务证据。';
    }
    const top = node('div',undefined,'ob-finding-value');
    const key = node('div',undefined,'ob-hero-value');
    key.append(node('b',value),node('span',label));
    top.append(node('span','当前窗口结论','ob-finding-scope'),key);
    const body = node('div',undefined,'ob-finding-body');
    body.append(node('h3',title),node('p',detail));
    find('finding').replaceChildren(top,body);
  }

  function renderGraph(stats) {
    const totals = {primary:stats.requests,fallback:stats.executed,recovered:stats.success,'fallback-error':stats.executed-stats.success,partial:stats.requests-stats.observed};
    find('graph-scope').textContent = (state.route||'全部接口')+' · '+num.format(stats.requests)+' 条已结束请求';
    root.querySelectorAll('[data-node]').forEach(button=>{
      const key = button.dataset.node;
      button.setAttribute('aria-pressed',String(key === state.branch));
      button.dataset.empty = String(!totals[key]);
      button.querySelector('[data-node-count]').textContent = num.format(totals[key])+' '+(key==='fallback'?'次':'条');
    });
    root.querySelectorAll('[data-edge]').forEach(edge=>{
      const key = edge.dataset.edge;
      edge.dataset.active = String(key===state.branch || (key==='fallback' && ['recovered','fallback-error'].includes(state.branch)));
      edge.dataset.available = String(totals[key]>0);
    });
    const [title,meaning,source] = branches[state.branch];
    find('meaning-title').textContent = title;
    const field = node('div',undefined,'ob-field');
    field.append(node('span','证据来源','ob-label'),node('code',source));
    find('meaning-body').replaceChildren(node('span','语义口径','ob-label'),node('h3',title),node('p',meaning),field);
  }

  function binFor(stamp) {
    const {start,end} = state.data.window;
    return Math.min(4,Math.floor((stamp-start)*5/(end-start)));
  }
  function binBounds(bin) {
    const {start,end} = state.data.window;
    const elapsed = (end-start)/5;
    return [start+bin*elapsed,start+(bin+1)*elapsed];
  }
  function scopedSamples() {
    return state.data.samples.filter(row=>(!state.route || row.route===state.route) && (state.question!=='cause' || isTimeout(row)));
  }
  function renderTimeline(samples) {
    const bins = Array.from({length:5},(_,index)=>samples.filter(sample=>binFor(sample.startedAtMs)===index));
    const peak = Math.max(1,...bins.map(bin=>bin.length));
    find('timeline').replaceChildren(...bins.map((rows,index)=>{
      const [from,to] = binBounds(index);
      const timeouts = rows.filter(isTimeout).length;
      const button = node('button',undefined,'ob-bin');
      button.type = 'button';
      button.dataset.bin = index;
      button.setAttribute('aria-pressed',String(state.bin===index));
      button.setAttribute('aria-label',timeFormat.format(from)+'–'+timeFormat.format(to)+'，'+rows.length+' 条失败样本，含 '+timeouts+' 条超时');
      const bars = node('span',undefined,'ob-bin-bars');
      const stack = node('span',undefined,'ob-bin-stack');
      for (const [kind,value] of [['warn',timeouts],['bad',rows.length-timeouts]]) {
        if (!value) continue;
        const segment = node('i',undefined,'ob-'+kind);
        segment.style.height = (value*44/peak)+'px';
        stack.append(segment);
      }
      bars.append(node('span',rows.length||'','ob-bin-total'),stack);
      button.append(bars,node('span',timeFormat.format(from).slice(0,5),'ob-bin-time'));
      return button;
    }));
  }

  function renderList(samples, selected) {
    const list = find('list');
    if (!samples.length) {
      list.replaceChildren(node('p','该范围未返回失败样本。可调整接口或时段。','ob-empty'));
      return;
    }
    const heading = node('div',undefined,'ob-list-head');
    heading.append(node('span','请求开始'),node('span','接口'),node('span','失败类型'));
    list.replaceChildren(heading,...samples.map(sample=>{
      const button = node('button',undefined,'ob-row');
      button.type = 'button';
      button.dataset.sample = sample.index;
      button.setAttribute('aria-pressed',String(selected?.index===sample.index));
      button.setAttribute('aria-controls','ob-trace');
      button.append(node('code',timeFormat.format(sample.startedAtMs)),node('code',sample.route),node('span',labels[sample.reason]||'请求失败',isTimeout(sample)?'ob-warn':'ob-bad'));
      return button;
    }));
  }

  function renderSample(sample) {
    const panel = find('trace');
    panel.hidden = narrow.matches && !sample;
    if (!sample) {
      panel.replaceChildren(node('span','样本证据','ob-label'),node('p','当前范围无可核对的失败样本。'));
      return;
    }
    const link = typeof sample.sampleRef==='string' && /^[a-f0-9]{64}$/.test(sample.sampleRef) ? state.data.links[sample.sampleRef] : null;
    const runRef = typeof link?.runRef==='string' && /^run-[a-f0-9]{16}$/.test(link.runRef) ? link.runRef : null;
    const checks = [
      ['网关审计', (labels[sample.reason]||'请求失败') + (sample.status ? ' · HTTP '+sample.status : '')],
      ['请求时序', sample.durationMs === null ? '审计未提供总耗时' : '总耗时 '+num.format(sample.durationMs)+' ms'],
      ['Trace 关联', runRef || (state.mode==='live' ? '实时接口只返回审计样本。告警快照可提供已验证的关联。' : '本次读取未返回可验证的 Trace 关联。')],
    ];
    const steps = node('ol',undefined,'ob-steps');
    for(const [title,detail] of checks) {
      const item = node('li');
      item.append(node('strong',title),document.createTextNode(detail));
      steps.append(item);
    }
    panel.replaceChildren(node('span','样本证据','ob-label'),node('h3',sample.route),steps);
  }
  function render() {
    if (!state.data) return;
    root.querySelectorAll('[data-question]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.question===state.question)));
    const stats = routeStats();
    renderFinding(stats);
    renderGraph(stats);
    const samples = scopedSamples();
    const visible = state.bin===null ? samples : samples.filter(sample=>binFor(sample.startedAtMs)===state.bin);
    const selected = visible.find(row=>row.index===state.selection) || visible[0];
    const button = find('clear-time');
    button.hidden = state.bin===null;
    if (state.bin!==null) button.textContent = binBounds(state.bin).map(value=>timeFormat.format(value)).join('–')+' ×';
    const summary = num.format(visible.length)+' 条失败样本 · 接口最多返回 20 条';
    find('evidence-summary').textContent = summary;
    renderTimeline(samples);
    const list = find('list');
    const panel = find('trace');
    list.after(panel);
    renderList(visible,selected);
    if (narrow.matches && selected) list.querySelector('[aria-pressed=true]').after(panel);
    renderSample(selected);
  }
  root.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button) return;
    if(button.id==='ob-refresh') {void load();return;}
    if(!state.data) return;
    const focused = document.activeElement===button;
    if(button.dataset.question) {state.question=button.dataset.question;state.selection=null;}
    else if(button.dataset.node) {state.branch=button.dataset.node;renderGraph(routeStats());return;}
    else if(button.dataset.bin!==undefined) state.bin=state.bin===Number(button.dataset.bin)?null:Number(button.dataset.bin);
    else if(button.dataset.sample!==undefined) state.selection=Number(button.dataset.sample);
    else if(button.id==='ob-clear-time') state.bin=null;
    else return;
    render();
    if(!focused) return;
    const replacement=button.dataset.bin!==undefined?root.querySelector('[data-bin="'+button.dataset.bin+'"]'):
      button.dataset.sample!==undefined?root.querySelector('[data-sample="'+button.dataset.sample+'"]'):
      button.id==='ob-clear-time'?root.querySelector('[data-bin]'):null;
    replacement?.focus({preventScroll:true});
  });
  find('route').addEventListener('change',event=>{
    state.route=event.target.value;state.selection=null;render();
  });
  find('mode').addEventListener('change',event=>{state.mode=event.target.value;void load();});
  function askStatus(message, kind='info') {
    const status = find('ask-status');
    status.textContent = message;
    status.dataset.kind = kind;
    status.hidden = !message;
  }
  function askBusy(busy) {
    find('ask-submit').disabled = busy;
    find('ask-cancel').hidden = !busy;
  }
  function resetAsk() {
    askController?.abort();
    askController = null;
    askIdentity = null;
    find('ask-input').value = '';
    find('ask-result').replaceChildren();
    find('ask-result').hidden = true;
    askBusy(false);
    askStatus('');
  }
  function disclosure(title, content) {
    const block = node('details');
    block.append(node('summary',title),content);
    return block;
  }
  function showQueryResult(data, question) {
    const output = find('ask-result');
    const evidence = data.evidence;
    const windows = node('ul',undefined,'ob-query-evidence');
    for (const window of evidence.windows) {
      const title = window.kind==='live_window' ? '同步审计窗口' : '质量告警快照';
      const label = title+' · '+dateFormat.format(new Date(window.start))+'–'+dateFormat.format(new Date(window.end))+' UTC+8';
      const item = node('li',label);
      if (window.occurredAt) {
        const link = node('a','查看对应告警');
        link.href = consolePath+'/semantic-investigation?at='+encodeURIComponent(window.occurredAt);
        item.append(link);
      }
      windows.append(item);
    }
    windows.append(node('li','来源 '+evidence.source+' · '+evidence.tables.join('、')));
    windows.append(node('li','同步 '+dateFormat.format(new Date(evidence.publishedAt))+' · 回执 '+data.receiptId));
    output.replaceChildren(node('h3',question),node('strong',data.status==='executed'?'已执行查询':'未执行 SQL'),
      node('p',data.answer,'ob-query-answer'));
    if (data.status === 'executed') {
      const results = node('div',undefined,'ob-query-table-scroll');
      if (data.rows.length) {
        const table = node('table');
        const head = node('thead'), labels = node('tr');
        for (const label of data.columns) {
          const cell = node('th',label);
          cell.scope = 'col';
          labels.append(cell);
        }
        head.append(labels);
        const tbody = node('tbody');
        for (const row of data.rows) {
          const tr = node('tr');
          for (const value of row) tr.append(node('td',value===null?'空值':String(value)));
          tbody.append(tr);
        }
        table.append(head,tbody);
        results.append(table);
      } else results.append(node('p','SQL 已执行，返回 0 行。'));
      const rowLabel = '结果行 · '+num.format(data.totalRows)+' 行'+(data.totalRows>data.rows.length?'（显示前 '+data.rows.length+' 行）':'');
      const rows = disclosure(rowLabel,results);
      rows.open = true;
      const sql = node('pre');
      sql.append(node('code',data.sql));
      output.append(rows,disclosure('实际执行的 SQL',sql));
    }
    output.append(disclosure('可用证据窗口',windows));
    output.hidden = false;
    output.focus({preventScroll:true});
  }
  const queryErrors = {
    invalid_semantic_question:'请输入 1–1500 字的问题。',
    semantic_source_refreshing:'网关数据正在同步，请稍后重试。',
    semantic_source_changed:'查询期间网关数据更新了。请重试以获得同一批次的结果。',
    semantic_source_stale:'网关数据同步已超时，暂时无法查询。',
    semantic_engine_timeout:'查询超时，问题已保留。请重试。',
    semantic_engine_busy:'有查询正在运行，请稍后再试。',
    semantic_execution_unverified:'引擎未返回可核对的 SQL 和结果行，未展示查询结论。请重试。',
  };
  root.querySelector('[data-ask-example]').addEventListener('click',event=>{
    find('ask-input').value = event.currentTarget.dataset.askExample;
    find('ask-input').focus();
  });
  find('ask-cancel').addEventListener('click',()=>{
    const controller = askController;
    if (!controller) return;
    askController = null;
    controller.abort();
    askBusy(false);
    askStatus('已取消等待。问题已保留。');
    find('ask-submit').focus();
  });
  find('ask-form').addEventListener('submit',async event=>{
    event.preventDefault();
    const question = find('ask-input').value.trim();
    if (askController) return;
    if (!question) {askStatus(queryErrors.invalid_semantic_question,'warn');return;}
    const context = auth();
    const controller = new AbortController();
    askIdentity = context.identity;
    askController = controller;
    find('ask-result').hidden = true;
    askBusy(true);
    askStatus('正在查找语义并执行只读查询…');
    try {
      const response = await fetch(base+'/api/ops/observability/semantic-investigation/ontology/query',{
        method:'POST',headers:{...context.headers,'Content-Type':'application/json','x-rdk-ops-action':'observability-context'},
        credentials:'same-origin',cache:'no-store',body:JSON.stringify({question}),
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(110_000)]),
      });
      const data = await response.json();
      if (askController !== controller) return;
      if (auth().identity !== context.identity) {resetAsk();return;}
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        askStatus('使用平台运营管理员身份并切换到平台视角后重试。','warn');
        return;
      }
      if (!response.ok || !data.ok) {
        askStatus(queryErrors[data.error]||'查询暂未完成，问题已保留。请稍后重试。','warn');
        return;
      }
      showQueryResult(data,question);
      askStatus('');
    } catch (error) {
      if (askController === controller) askStatus(error.name==='TimeoutError'?queryErrors.semantic_engine_timeout:
        '查询暂未完成，问题已保留。请稍后重试。','warn');
    } finally {
      if (askController === controller) {askController = null;askBusy(false);}
    }
  });
  find('engine').addEventListener('toggle',async (event)=>{
    if (!event.target.open || !state.data) return;
    const panel = find('engine-receipt');
    panel.replaceChildren(node('p','正在读取引擎状态和已验证回执…'));
    const context = auth();
    const current = state.seq;
    try {
      const response = await fetch(base+'/api/ops/observability/semantic-investigation/ontology',{
        headers:context.headers,credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(5500),
      });
      if (!response.ok) throw new Error('engine_unavailable');
      const {ok,ready,receipt} = await response.json();
      if (current !== state.seq || auth().identity !== context.identity || !event.target.open) return;
      if (!ok || !receipt?.proof) throw new Error('engine_unavailable');
      const proof = receipt.proof;
      const sql = node('pre');
      sql.append(node('code',proof.sql));
      panel.replaceChildren(
        node('strong',(ready?'引擎在线':'引擎当前未就绪')+' · v'+receipt.engineVersion+' · '+receipt.termCount+' 个术语'),
        node('p','上次验证 '+dateFormat.format(new Date(receipt.verifiedAt))+' · 回执中的历史窗口 '+dateFormat.format(new Date(proof.start))+'–'+timeFormat.format(new Date(proof.end))+' UTC+8'),
        node('p','引擎生成并执行以下 SQL：确认切换 '+proof.executed+' 次，其中 '+proof.successful+' 次成功。已与直接数据库查询核对。'),
        sql,
      );
    } catch {
      if (current === state.seq && event.target.open) panel.replaceChildren(node('p','暂时无法读取引擎验证回执。可收起后重试。'));
    }
  });
  find('jump').addEventListener('click',event=>{
    event.preventDefault();
    find('evidence-title').scrollIntoView({block:'start'});
    (root.querySelector('[data-sample][aria-pressed=true]')||root.querySelector('[data-bin]'))?.focus({preventScroll:true});
  });
  function fit() {find('meaning').open=!narrow.matches;render();}
  narrow.addEventListener('change',fit);
  window.addEventListener('pageshow',event=>{if(event.persisted) void load();});
  window.addEventListener('storage',event=>{
    if (event.key === 'ops-theme' && (event.newValue === 'light' || event.newValue === 'dark')) {
      document.documentElement.style.colorScheme = event.newValue;
      document.documentElement.dataset.theme = event.newValue;
    }
    if (event.key === 'rdk_sso_session_mirror' || event.key === 'rdk_sso_session_mirror_cloud' || event.key === 'd_obs_admin_token' || event.key === null) void load();
  });
  window.addEventListener('message',event=>{
    if (event.origin !== location.origin || !event.data || event.data.type !== 'dobs-theme') return;
    if (event.data.theme === 'light' || event.data.theme === 'dark') {
      document.documentElement.style.colorScheme = event.data.theme;
      document.documentElement.dataset.theme = event.data.theme;
    }
  });
  find('meaning').open=!narrow.matches;
  void load();
})();
</script>
</body>
</html>`;
}
