/** An evidence-backed workshop workspace. Hardware execution is deliberately gated by capabilities. */
import { renderVisionKnowledgeSection, VISION_WORKSHOP_KNOWLEDGE_SCRIPT } from './vision-workshop-knowledge-page.js';
import { VISION_AI_DEBUG_REQUIRED_OPERATIONS, VISION_WORKSHOP_EXPERIENCE_SCRIPT } from './vision-workshop-experience.js';
import { VISION_WORKSHOP_ACCEPTANCE_SCRIPT } from './vision-workshop-acceptance-page.js';

export function renderVisionWorkshopPage(options: { localOperatorLogin?: boolean } = {}): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>地听 · 相机接入与 AI 调试</title>
<style>
:root{--bg:#f5f7fa;--paper:#fff;--ink:#172b3a;--muted:#687988;--line:#dfe6ec;--accent:#147c73;--soft:#eaf5f2;--danger:#a73333;--warning:#82591b}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif}button,input,select,textarea{font:inherit}button,a,input,select,textarea,summary{outline-offset:4px}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:2px solid var(--accent)}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}button{cursor:pointer}button:disabled{cursor:not-allowed;opacity:.5}.topbar{height:68px;padding:0 30px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);background:var(--paper);gap:16px}.brand{font-size:18px;font-weight:750;letter-spacing:-.5px}.brand span{font-size:12px;font-weight:500;color:var(--muted);margin-left:12px}.toplinks{display:flex;align-items:center;gap:18px;font-size:12px}.shell{max-width:1480px;margin:auto;display:grid;grid-template-columns:248px minmax(0,1fr);min-height:calc(100vh - 68px)}.sidebar{padding:28px 18px;border-right:1px solid var(--line)}.side-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;padding:0 8px}.side-head h2{font-size:13px;margin:0}.count{font-size:11px;color:var(--muted)}.btn{border:1px solid var(--line);border-radius:8px;background:var(--paper);color:var(--ink);padding:9px 14px;font-weight:600;font-size:12px;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px}.btn:hover:enabled{border-color:var(--accent);color:var(--accent)}.btn.primary{background:var(--accent);color:white;border-color:var(--accent)}.btn.primary:hover:enabled{background:#116a62;color:white}.btn.small{min-height:30px;padding:5px 9px}.btn.full{width:100%}.experiment-list{display:grid;gap:6px;margin:14px 0}.experiment-item{width:100%;text-align:left;border:1px solid transparent;background:transparent;padding:12px;border-radius:9px;color:var(--ink)}.experiment-item:hover{background:#edf1f4}.experiment-item.active{background:var(--paper);border-color:var(--line);box-shadow:0 2px 8px #172b3a04}.experiment-item strong{font-size:13px;display:block;overflow-wrap:anywhere}.experiment-item small{display:block;color:var(--muted);font-size:11px;margin-top:4px}.sidebar-foot{font-size:11px;color:var(--muted);padding:16px 10px;border-top:1px solid var(--line);margin-top:22px}.main{padding:30px 36px 48px;min-width:0}.eyebrow{color:var(--accent);font-size:11px;font-weight:700;letter-spacing:1px;margin:0 0 8px}.hero{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-bottom:24px}h1{font-size:28px;line-height:1.35;letter-spacing:-.7px;margin:0 0 9px}h2{font-size:17px;line-height:1.45;margin:0 0 6px}h3{font-size:14px;margin:0 0 7px}p{margin:0 0 10px}.muted,.hint{color:var(--muted)}.hint{font-size:12px}.hero .muted{font-size:13px}.pills{display:flex;gap:7px;flex-wrap:wrap}.pill{padding:4px 9px;border:1px solid var(--line);border-radius:20px;font-size:11px;white-space:nowrap;background:var(--paper)}.notice{border:1px solid #ead8b5;background:#fffaf1;color:var(--warning);padding:12px 16px;border-radius:9px;font-size:12px;margin-bottom:18px}.notice strong{display:block;font-size:13px;margin-bottom:3px}.notice.bad{border-color:#eabfbd;background:#fff4f3;color:var(--danger)}.notice.ok{border-color:#c3e1d9;background:var(--soft);color:var(--accent)}.notice[hidden]{display:none}.feedback{white-space:pre-wrap;overflow-wrap:anywhere}.steps{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border:1px solid var(--line);border-radius:11px;background:var(--paper);overflow:hidden;margin-bottom:24px}.step{display:flex;align-items:center;gap:10px;min-height:72px;padding:14px 17px;border:0;border-right:1px solid var(--line);background:transparent;text-align:left;color:var(--muted)}.step:last-child{border-right:0}.step.active{background:var(--soft);color:var(--accent)}.step-num{display:flex;justify-content:center;align-items:center;flex:0 0 27px;height:27px;border-radius:50%;background:#edf1f5;font-size:12px;font-weight:700}.step.active .step-num{background:var(--accent);color:#fff}.step strong{display:block;font-size:13px}.step small{display:block;font-size:10px;margin-top:1px}.workspace{display:grid;gap:18px}.panel{border:1px solid var(--line);border-radius:12px;background:var(--paper);padding:23px}.panel-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-bottom:17px}.panel-head p{margin:0;font-size:12px;color:var(--muted)}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:15px}.grid.three{grid-template-columns:repeat(3,minmax(0,1fr))}.field{display:grid;gap:6px;font-size:12px;font-weight:600;min-width:0}.field.full{grid-column:1/-1}.field .hint{font-weight:400}.field input,.field select,.field textarea{width:100%;border:1px solid var(--line);border-radius:7px;color:var(--ink);background:var(--paper);padding:9px 10px;font-size:12px;font-weight:400;min-height:38px}.field textarea{resize:vertical;min-height:96px}.field input[type=file]{padding:7px;line-height:1.5;background:#f9fbfc}.actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:18px}.actions .hint{margin-left:2px}.meta-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}.meta-label{font-size:11px;color:var(--muted)}.meta-value{font-size:13px;font-weight:600;overflow-wrap:anywhere;margin-top:3px}.empty{padding:34px 18px;text-align:center;border:1px dashed var(--line);border-radius:9px;color:var(--muted);font-size:12px}.empty strong{display:block;color:var(--ink);font-size:14px;margin-bottom:6px}.checklist{padding:0;margin:18px 0 0;list-style:none;display:grid;gap:12px}.checklist li{display:flex;gap:10px;font-size:12px}.check-mark{color:var(--muted);font-size:15px}.checklist b{display:block;font-size:12px;font-weight:600}.checklist span span{display:block;color:var(--muted);margin-top:2px}.cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.asset-card{border:1px solid var(--line);border-radius:9px;padding:14px;min-width:0}.asset-card.selected{border-color:var(--accent);background:#f7fcfa}.asset-card .asset-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:8px}.asset-card h3{margin:0;font-size:13px;overflow-wrap:anywhere}.asset-card .hint{font-size:11px;overflow-wrap:anywhere}.image-wrap{background:#eef1f4;min-height:110px;display:flex;justify-content:center;align-items:center;border-radius:6px;overflow:hidden;margin:12px 0}.image-wrap img{display:block;width:100%;max-height:350px;object-fit:contain}.image-wrap .hint{padding:20px;text-align:center}.stats{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--muted);margin-top:8px}.candidate-summary{font-size:12px;margin:10px 0;white-space:pre-wrap;overflow-wrap:anywhere}.change-list{padding:0;list-style:none;margin:10px 0;display:grid;gap:6px;font-size:11px}.change-list li{padding:7px 9px;background:#f5f7fa;border-radius:5px;overflow-wrap:anywhere}.change-list b{font-weight:600}.advanced{margin-top:18px;border-top:1px solid var(--line);padding-top:14px}.advanced summary{cursor:pointer;color:var(--muted);font-size:12px}.advanced-body{padding-top:14px}.code-input{font-family:ui-monospace,SFMono-Regular,Menlo,monospace!important;min-height:160px!important}.rule-row{display:grid;grid-template-columns:minmax(100px,1.2fr) minmax(100px,1fr) 70px 70px 70px 36px;gap:8px;margin-bottom:8px}.rule-row input{width:100%;min-width:0;border:1px solid var(--line);border-radius:6px;padding:8px;font-size:11px}.rule-head{font-size:10px;color:var(--muted);margin-bottom:7px}.divider{height:1px;background:var(--line);margin:20px 0}.delivery{background:#f4faf8;border-color:#cee4dd}.delivery .panel-head{margin-bottom:12px}.delivery-status{font-size:12px;color:var(--muted)}.modal{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#102c4054;padding:24px;z-index:10}.modal[hidden]{display:none}.modal-card{width:580px;max-height:90vh;overflow:auto;background:var(--paper);border-radius:14px;padding:28px;box-shadow:0 18px 70px #142f4029}.modal-head{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px}.close{border:0;background:transparent;font-size:22px;color:var(--muted);line-height:1;cursor:pointer}.loading{color:var(--muted);font-size:12px;padding:30px 0}.footer-note{font-size:11px;color:var(--muted);margin-top:22px}.comparison{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.comparison figcaption{font-size:12px;color:var(--muted);padding-top:7px}figure{margin:0}.review-note{font-size:12px;padding:10px;background:#f5f7fa;border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere}.inline-label{display:inline-flex;gap:6px;align-items:center;color:var(--accent);font-size:11px}.hero .pill{background:transparent}.atomic-info{margin-top:20px;padding:15px 18px;border:1px solid var(--line);border-radius:9px;background:var(--paper)}.atomic-info summary{cursor:pointer;font-size:12px;color:var(--muted);font-weight:600}.atomic-body{padding-top:16px}.contract-code{display:block;font:11px/1.65 ui-monospace,SFMono-Regular,Menlo,monospace;padding:9px 11px;margin:5px 0 12px;background:#f5f7fa;border-radius:6px;overflow-wrap:anywhere;white-space:pre-wrap}.operation-list{margin:12px 0 0;padding:0;list-style:none;display:grid;gap:5px}.operation-list code{font:10px/1.7 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}.adapter-list{margin-top:12px;display:grid;gap:8px}.adapter-item{border:1px solid var(--line);border-radius:7px;padding:11px 13px}
.ai-debug-panel{border-color:#b7d7d0;background:linear-gradient(180deg,#f4fbf8,white 200px)}.ai-debug-panel textarea{min-height:92px}.ai-debug-panel .notice{margin-top:18px}.debug-best{margin:20px 0;padding:18px;border:1px solid var(--line);border-radius:9px;background:var(--paper)}.debug-iteration{margin:16px 0;background:var(--paper)}.manual-tools>summary{cursor:pointer;font-size:13px;font-weight:600;color:var(--muted)}.manual-tools .steps{margin-top:20px}.manual-tools .panel{box-shadow:none}.receipt-summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin:15px 0}.metrics-table{width:100%;border-collapse:collapse;font-size:12px;margin:12px 0}.metrics-table th,.metrics-table td{text-align:left;padding:9px;border-bottom:1px solid var(--line)}.review-note+.review-note{margin-top:9px}.zoom-preview{display:block!important;overflow:auto!important;max-height:550px}.zoom-crop{position:relative;overflow:hidden}.zoom-crop img{position:absolute;object-fit:fill!important;max-height:none!important;max-width:none!important}.scope-note{background:#f5f7fa;padding:10px;border-radius:7px}.histo-fig{grid-column:1/-1;margin-top:6px}.histo-fig svg{display:block;width:100%;max-width:320px;height:64px;background:var(--paper);border:1px solid var(--line);border-radius:6px}.histo-fig p{margin:4px 0 0}.target-fig{margin-top:12px;border-top:1px solid var(--line);padding-top:10px}.target-fig h3{margin:0 0 8px;font-size:13px}.target-fig label{display:block;margin:4px 0}.trend-svg{display:block;width:100%;max-width:560px;height:auto;background:var(--paper);border:1px solid var(--line);border-radius:6px;margin-top:8px}
#manualEngineeringTools,#deliveryReadiness,#deliveryReadiness form,#deliveryReadiness .advanced-body{min-width:0}#deliveryReadiness fieldset{min-inline-size:0}#deliveryReadiness legend{max-width:100%;white-space:normal;overflow-wrap:anywhere}#deliveryReadiness pre{max-width:100%;white-space:pre-wrap;overflow-wrap:anywhere}.acceptance-check{display:flex;align-items:center;gap:8px;overflow-wrap:anywhere}.field.acceptance-check input[type=checkbox]{width:16px;height:16px;min-height:0;flex:0 0 auto;padding:0;order:-1}
@media(max-width:1050px){.shell{grid-template-columns:205px minmax(0,1fr)}.main{padding:25px 22px}.step{padding:12px 10px;gap:7px}.meta-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.hero{flex-direction:column}.hero h1{font-size:25px}.grid.three{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:760px){.topbar{height:58px;padding:0 18px}.brand span{display:none}.toplinks{gap:12px}.shell{display:block}.sidebar{border-right:0;border-bottom:1px solid var(--line);padding:14px 18px}.side-head{margin-bottom:8px}.sidebar .btn.full{width:auto}.experiment-list{display:flex;overflow:auto;margin:10px 0 0}.experiment-item{flex:0 0 180px}.sidebar-foot{display:none}.main{padding:24px 18px}.steps{grid-template-columns:repeat(4,minmax(0,1fr))}.step{flex-direction:column;align-items:flex-start;gap:6px;padding:12px}.step small{display:none}.cards,.grid,.grid.three,.comparison{grid-template-columns:1fr}.panel{padding:18px}.rule-row{grid-template-columns:minmax(80px,1fr) minmax(70px,1fr) 48px 48px 48px 30px;gap:4px}.rule-row input{padding:6px 4px}.toplinks{font-size:11px}.panel-head{flex-wrap:wrap}}
.workspace{grid-template-columns:minmax(0,1fr)}.workspace>.panel,.workspace>details,.panel-head>div{min-width:0}.field input,.field select,.field textarea{min-width:0}.main p,.main code{overflow-wrap:anywhere}
.camera-controls-head h3{margin:0}.camera-controls-head+.hint{margin-top:8px}.camera-controls-grid .field{align-content:start}.camera-controls-grid input:disabled,.camera-controls-grid select:disabled{background:var(--bg);color:var(--ink)}
</style>
</head>
<body data-local-operator-login="${options.localOperatorLogin === true}">
<header class="topbar"><div class="brand">地听<span>视觉工程工作台</span></div><nav class="toplinks"><a id="logsLink" href="#">设备与日志</a><a id="consoleLink" href="#">返回可观测中心</a></nav></header>
<div class="shell">
<aside class="sidebar" aria-label="实验列表"><div class="side-head"><h2>我的实验</h2><span id="experimentCount" class="count">—</span></div><button id="newExperiment" class="btn full" type="button">＋ 新建实验</button><div id="experimentList" class="experiment-list"><span class="hint">正在读取实验…</span></div><div class="sidebar-foot">每轮采图、参数候选与评价保存在同一个实验中，便于复现和交付。</div></aside>
<main class="main">
<div class="hero"><div><p class="eyebrow">WORKSHOP · VISUAL ENGINEERING</p><h1>相机接入与 AI 调试</h1><p class="muted">检查相机接入、启动已有驱动、看图调试与验证结果。</p></div><div class="pills"><span class="pill">通用视觉原子能力</span><span class="pill">接入 → 出图 → 调试 → 验证</span></div></div>
<div id="hardwareNotice" class="notice"><strong>正在读取平台能力</strong>设备在线、相机点亮与参数应用状态以实际执行记录为准。</div>
<div id="feedback" class="notice feedback" role="status" aria-live="polite" hidden></div>
${options.localOperatorLogin ? `<section id="localAccess" class="panel" hidden aria-labelledby="localAccessTitle"><h2 id="localAccessTitle">登录本机相机工作台</h2><p>使用本机服务配置的管理员凭据。凭据只发送给当前工作台，验证通过后仅保存在当前标签页会话；不会放入链接。</p><form id="localAccessForm"><label class="field">本机管理员凭据<input id="localAccessToken" type="password" autocomplete="off" required></label><p id="localAccessError" class="notice bad" role="alert" hidden></p><button id="localAccessSubmit" class="btn primary" type="submit">验证并进入工作台</button></form><p class="hint">凭据由本机服务管理员配置；插件的私有连接与网页使用同一服务凭据。登录只读取权限与实验，不会操作相机。</p></section>` : ''}

<div id="workspace" class="workspace"><div class="loading">正在加载工作台…</div></div>
${renderVisionKnowledgeSection()}
<details class="atomic-info"><summary>可选插件包与宿主条件</summary><div id="pluginPackageLinks" class="atomic-body"><p class="hint">正在读取可用插件包；包是否存在不会影响实验和预览。</p></div></details>
<details class="atomic-info"><summary>AI / Agent 接入 · 原子能力</summary><div id="atomicCapabilities" class="atomic-body"><p class="hint">正在读取接口与适配器配置…</p></div></details>
<p class="footer-note">实际视频采集帧与 Bayer RAW 分别归档。RAW 布局预览只用于检查输入；参数候选需经实际应用、回读和画质评价后再用于交付。</p>
</main></div>
<div id="createModal" class="modal" hidden><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="createTitle"><div class="modal-head"><div><h2 id="createTitle">开始一个视觉实验</h2><p class="hint">记录实际相机与工作模式；未知信息可以留空。</p></div><button id="closeModal" type="button" class="close" aria-label="关闭">×</button></div><form id="createForm"><div class="grid"><label class="field full">实验名称<input id="experimentTitle" required maxlength="120" placeholder="例如：逆光场景画质调优"></label><label class="field full">已登记相机（可选）<select id="adapterTarget"><option value="">导入实验 · 不绑定设备适配器</option></select><span class="hint">选择后自动填写设备信息。安装插件不会自动连接相机，创建实验也不会启动设备。</span></label><details id="createDeviceDetails" class="field full"><summary>设备信息 · 选择已登记相机后自动填写</summary><div class="grid"><label class="field">板卡 / 设备平台（可选）<input id="experimentBoard" maxlength="100" placeholder="填写实际平台，未知可留空"></label><label class="field">相机厂商（可选）<input id="sensorVendor" maxlength="100" placeholder="填写实际厂商"></label><label class="field">Sensor 型号（可选）<input id="sensorModel" maxlength="100" placeholder="填写实际型号"></label><label class="field">SDK / 系统版本（可选）<input id="sdkVersion" maxlength="100" placeholder="填写实际版本"></label><label class="field">相机接口（可选）<input id="cameraInterface" maxlength="100" placeholder="填写实际接口"></label><label class="field">工作模式（可选）<input id="cameraMode" maxlength="100" placeholder="填写本次分辨率、帧率或SDK模式标识"></label></div></details><div id="createReadiness" class="field full hint" role="status"></div><p id="createCapacity" class="full hint" role="status" hidden></p><label class="field full">期望效果<textarea id="experimentGoal" required maxlength="2000" placeholder="描述场景、当前问题和期望效果，例如改善暗部噪声，同时保留边缘细节。"></textarea></label></div><div class="actions"><button id="createSubmit" type="submit" class="btn primary">创建实验</button><span class="hint">相机与 SDK 上下文由实验记录或选定适配器确定。</span></div><p id="createError" class="hint" role="alert" style="color:var(--danger);margin-top:12px"></p></form></section></div>
<script>${VISION_WORKSHOP_SCRIPT}</script>
</body></html>`;
}

export const VISION_WORKSHOP_SCRIPT = String.raw`(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const base = location.pathname.replace(/\/ops-observability\/vision-workshop\/?$/, '');
  const api = base + '/api/ops/observability/vision-workshop';
  const state = { experiments: [], experiment: null, capabilities: null, step: 0, busy: false, loadGeneration: 0, objectUrls: [], manualOpen: false, delivery: { report: null, error: '' }, engineering: { experimentId: null, readiness: null, readinessError: '', tasks: null, assets: [], engines: null, calibrationEngineError: '', calibrationError: '', calibrationLoading: false, section: '', calibrationDraft: null }, debug: { run: null, goal: '', experimentId: null, generation: 0, timer: null, objectUrls: [] }, controlReadbacks: {}, preview: { running: false, mayBeRunning: false, generation: 0, timer: null, url: null, frame: null, status: '' } };
  const createContextFields = { board: 'experimentBoard', sensorVendor: 'sensorVendor', sensorModel: 'sensorModel', sdkVersion: 'sdkVersion', cameraInterface: 'cameraInterface', cameraMode: 'cameraMode' };
  state.preview.inFlight = null;
  let manualCreateValues = null;
  const clean = value => value == null ? '' : String(value);
  const arr = value => Array.isArray(value) ? value : [];
  const idPath = id => encodeURIComponent(clean(id));
  const experimentPath = suffix => '/experiments/' + idPath(state.experiment.id) + (suffix || '');
  const profile = () => arr(state.capabilities && state.capabilities.deviceAdapters).find(item => state.experiment && item.id === state.experiment.targetId);
  const supports = operation => Boolean(profile() && arr(profile().operations).includes(operation));
  const deviceActionAllowed = operation => {
    const remaining = state.engineering.readiness?.deviceHistory?.ordinaryRemaining;
    return supports(operation) && (!Number.isInteger(remaining) || remaining > 0 || ['controls_get', 'preview_frame', 'restore_tuning', 'preview_stop'].includes(operation));
  };
  const latestRun = operation => arr(state.experiment && state.experiment.deviceRuns).slice().reverse().find(run => run.operation === operation);
  const latestResult = operation => { const run = latestRun(operation); return run && run.status === 'completed' && run.evidence && run.evidence.result || null; };
  const controlWrites = ['bringup', 'controls_set', 'apply_tuning', 'tuning_load', 'calibration_apply', 'restore_tuning'];
  const lastControlRun = experiment => arr(experiment.deviceRuns).findLast(run => run.operation === 'controls_get' || controlWrites.includes(run.operation));
  const controlRunKey = run => run ? run.id || [run.operation, run.status, run.createdAt].join(':') : '';
  const lastDebugChange = experiment => arr(experiment.aiDebugRuns).reduce((latest, run) => {
    const time = run.updatedAt || run.createdAt || '';
    return time > latest ? time : latest;
  }, '');
  const VISION_AI_DEBUG_REQUIRED_OPERATIONS = ${JSON.stringify(VISION_AI_DEBUG_REQUIRED_OPERATIONS)};
  ${VISION_WORKSHOP_EXPERIENCE_SCRIPT}
  async function deviceRequest(operation, input = {}) { const experimentId = state.experiment.id; let response;
    const pendingPreview = state.preview.inFlight;
    if (pendingPreview && operation !== 'preview_frame') { try { await pendingPreview; } catch (error) { if (!['preview_stop', 'restore_tuning'].includes(operation)) throw error; } }
    if (controlWrites.includes(operation)) state.controlReadbacks[experimentId] = null;
    try { response = await request(experimentPath('/device/' + operation), { method: 'POST', body: JSON.stringify(input) }); }
    catch (error) { if (operation === 'controls_get') state.controlReadbacks[experimentId] = null; const receipt = error.receipt; if (receipt && receipt.error === 'vision_recovery_recording_failed' && receipt.operation === operation && receipt.recovery && receipt.recovery.experimentId === experimentId) {
      if (operation === 'preview_stop' && receipt.recovery.status === 'stopped' && receipt.result && receipt.result.running === false) { resetPreview(); state.preview.status = '设备已确认停止；本次停止回执保存未确认。请先恢复平台存储或新建实验，再探测设备。'; }
    } throw error; }
    if (['controls_get', 'controls_set'].includes(operation) && response.result?.controls) {
      state.controlReadbacks[experimentId] = {
        result: response.result, readAt: new Date().toISOString(),
        deviceRunKey: controlRunKey(response.deviceRun || lastControlRun(state.experiment)),
        debugChange: lastDebugChange(state.experiment),
      };
    }
    return response;
  }
  const make = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = clean(text); return node; };
  const append = (parent, ...nodes) => { nodes.forEach(node => parent.appendChild(node)); return parent; };
  function storageGet(storage, key) { try { return storage.getItem(key) || ''; } catch { return ''; } }
  const localOperatorLogin = document.body.dataset.localOperatorLogin === 'true';
  let initializationGeneration = 0;
  function authHeaders(mutation, contentType) {
    const headers = {};
    let token = storageGet(sessionStorage, 'd_obs_admin_token');
    try { const url = new URL(location.href); const fromUrl = url.searchParams.get('ops-token'); if (fromUrl) { token = fromUrl; sessionStorage.setItem('d_obs_admin_token', token); url.searchParams.delete('ops-token'); history.replaceState(null, '', url); } } catch {}
    const session = localOperatorLogin && token ? '' : storageGet(sessionStorage, 'd_obs_sso_session');
    if (token) headers['x-admin-token'] = token;
    if (session) headers['x-rdk-sso-session'] = session;
    else if (!(localOperatorLogin && token)) { const mirror = storageGet(localStorage, 'rdk_sso_session_mirror'); const cloud = storageGet(localStorage, 'rdk_sso_session_mirror_cloud'); if (mirror) headers['x-rdk-sso-session'] = mirror; if (cloud) headers['x-rdk-sso-session-cloud'] = cloud; }
    if (mutation) headers['X-RDK-Ops-Action'] = 'observability';
    if (contentType) headers['content-type'] = contentType;
    return headers;
  }
  async function readBinaryFile(response) {
    const limit = 193 * 1048576; // Server ZIP payload limit is 192 MiB plus bounded archive headers.
    const rawLength = response.headers.get('content-length'); const encoded = response.headers.get('content-encoding');
    const declared = rawLength === null ? null : /^\d+$/.test(rawLength) ? Number(rawLength) : NaN;
    if (declared !== null && (!Number.isSafeInteger(declared) || declared < 0 || declared > limit)) { await response.body?.cancel().catch(() => {}); throw new Error('文件声明大小无效或超过 193 MiB，未下载。'); }
    const reader = response.body?.getReader(); if (!reader) throw new Error('未获得可读取的文件内容。');
    const chunks = []; let total = 0;
    try {
      while (true) { const part = await reader.read(); if (part.done) break; total += part.value.byteLength; if (total > limit) throw new Error('文件实际大小超过 193 MiB，未下载。'); chunks.push(part.value); }
    } catch (error) { await reader.cancel().catch(() => {}); throw error; }
    finally { reader.releaseLock(); }
    if (!total) throw new Error('文件内容为空，未下载。');
    if ((!encoded || encoded === 'identity') && declared !== null && total !== declared) throw new Error('文件实际字节与声明大小不符，未下载。');
    // Keep the bounded body in memory before creating the download Blob. The
    // browser network Blob loader failed on a real 62 MB archive despite HTTP 200.
    const bytes = new Uint8Array(total); let offset = 0; chunks.forEach(chunk => { bytes.set(chunk, offset); offset += chunk.byteLength; });
    return new Blob([bytes.buffer], { type: response.headers.get('content-type') || 'application/octet-stream' });
  }
  async function request(path, options = {}) {
    const mutation = options.method && options.method !== 'GET';
    const requestActor = JSON.stringify(authHeaders(false));
    const binaryContext = options.binary ? { actor: JSON.stringify(authHeaders(false)), experiment: path.startsWith('/experiments/') ? state.experiment?.id : null } : null;
    const response = await fetch(api + path, { ...options, credentials: 'same-origin', headers: { ...authHeaders(mutation, options.body && typeof options.body === 'string' ? 'application/json' : ''), ...(options.headers || {}) } });
    if (options.binary && response.ok) { const blob = await readBinaryFile(response); if (binaryContext.actor !== JSON.stringify(authHeaders(false)) || binaryContext.experiment !== null && binaryContext.experiment !== state.experiment?.id) throw new Error('当前实验或登录身份已切换，未保存旧上下文文件。请在当前实验重新下载。'); return blob; }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.ok === false) { const detail = data && (data.message || data.error); const message = typeof detail === 'string' ? detail : JSON.stringify(detail || '请求未返回有效数据'); const denied = response.status === 401 || response.status === 403; if (denied && localOperatorLogin && requestActor === JSON.stringify(authHeaders(false)) && $('localAccess')) $('localAccess').hidden = false; const error = new Error((denied ? localOperatorLogin ? '请在本页使用本机管理员凭据登录。 ' : '当前账号未获得工作台权限，请返回可观测中心登录。 ' : '') + operatorError(message, data && data.error)); error.status = response.status; error.receipt = data; throw error; }
    return data;
  }
  function feedback(message, ok = false) { const node = $('feedback'); node.hidden = !message; node.className = 'notice feedback ' + (ok ? 'ok' : 'bad'); node.textContent = message; node.setAttribute('role', ok ? 'status' : 'alert'); }
  function revokeImages() { state.objectUrls.forEach(url => URL.revokeObjectURL(url)); state.objectUrls = []; }
  function button(text, handler, primary = false, disabled = false) { const node = make('button', 'btn' + (primary ? ' primary' : ''), text); node.type = 'button'; node.disabled = disabled || state.busy; node.addEventListener('click', handler); return node; }
  function field(label, control, full = false, hint = '') { const node = make('label', 'field' + (full ? ' full' : ''), label); node.appendChild(control); if (hint) node.appendChild(make('span', 'hint', hint)); return node; }
  function input(type, value = '', placeholder = '') { const node = make('input'); node.type = type; node.value = clean(value); if (placeholder) node.placeholder = placeholder; return node; }
  function select(options, value = '') { const node = make('select'); options.forEach(option => { const item = make('option', '', option[1]); item.value = clean(option[0]); node.appendChild(item); }); node.value = clean(value); return node; }
  function panel(title, description) { const node = make('section', 'panel'); const head = make('div', 'panel-head'); const info = make('div'); append(info, make('h2', '', title), make('p', '', description)); head.appendChild(info); node.appendChild(head); return node; }
  function empty(title, description) { const node = make('div', 'empty'); append(node, make('strong', '', title), make('span', '', description)); return node; }
  function meta(label, value) { const node = make('div'); append(node, make('div', 'meta-label', label), make('div', 'meta-value', value || '未记录')); return node; }
  function date(value) { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : ''; }
  function candidateLabel(candidate) { return candidate.name || candidate.title || ('候选 ' + (arr(state.experiment.candidates).findIndex(item => item.id === candidate.id) + 1)); }
  function sampleLabel(sample) { return sample.filename || sample.scene || 'Raw 样本'; }
  function experimentListEntry(experiment) { const counts = experiment.counts || { samples: arr(experiment.samples).length, cameraFrames: arr(experiment.cameraFrames).length, candidates: arr(experiment.candidates).length }; return { id: experiment.id, title: experiment.title, targetId: experiment.targetId, sensorModel: experiment.sensorModel, createdAt: experiment.createdAt, updatedAt: experiment.updatedAt, selectedCandidateId: experiment.selectedCandidateId, counts }; }
  function collectionStatus(experiment) { const counts = experimentListEntry(experiment).counts; const samples = counts.samples; const frames = counts.cameraFrames; const candidates = counts.candidates; return experiment.selectedCandidateId ? '已选择交付候选' : candidates ? candidates + ' 份参数候选' : samples ? samples + ' 张 RAW 样本' : frames ? frames + ' 张实际相机画面' : '等待采集或导入真实样本'; }
  const MODEL_ERROR_TEXT = { vision_model_no_adjustment: '模型未提出可应用的参数调整：可补充目标卡评估帧或更换与当前基线匹配的画面后重试。', vision_model_invalid_output: '模型输出未通过服务端校验（参数路径、范围或格式），本次未生成候选；可重试一次。', vision_model_unavailable: '看图模型暂不可用；核对网关配置与网络后重试。', vision_model_busy: '已有候选正在生成，请等待完成后再试。' };
  function operatorError(message, code) {
    if (code === 'vision_device_archive_capacity' || message === 'vision_device_archive_capacity') return readinessReason('vision_device_archive_capacity');
    if (code === 'vision_device_transport_failed' || message === 'vision_device_transport_failed') return readinessReason('vision_device_transport_failed'); if (message === 'vision_ai_debug_history_capacity') return '当前实验剩余操作记录不足以完成所选轮数。请减少轮数，或先核对原始参数恢复并停止相机，再新建实验继续。'; if (message === 'vision_recovery_recording_failed') return '设备已完成本次停止或参数恢复并通过对应校验，但平台回执保存未确认；本次不能作为已归档验收。请勿重复发送设备操作，先恢复存储空间或新建实验，先核对已有记录，再重新探测并留证。'; if (/^vision_calibration_ccm_(quantization|coefficient|encoded|zero_matrix)_/.test(message)) return 'CCM 系数无法按当前 SDK 精度激活；本次尚未写入设备。请核对系数范围、编码规则和全零矩阵，不能用缓存回读代替真实生效。'; if (/^vision_calibration_awb_(normalization|normalized)_/.test(message)) return '白平衡相对增益无法按当前 SDK 范围编码；本次尚未写入设备。请核对已声明的共同倍率与亮度条件，不能直接截断各通道增益。'; if (/^vision_calibration_ccm_mode_/.test(message)) return 'CCM 模式绑定与当前 SDK 不匹配；缓存矩阵的回读不能证明它已参与处理。本次尚未写入设备，请核对匹配版本的手动模式绑定。'; if (/^vision_calibration_processing_/.test(message)) return '当前 ISP 处理状态与标定时声明的白平衡、镜头阴影或偏移条件不一致；本次尚未写入设备。请核对采集条件和 SDK 应用前提。'; if (message === 'vision_device_history_capacity') return '本实验操作记录已满。请先恢复原始版本并停止相机，再新建实验继续；已有记录会保留，恢复和停止仍可执行。'; if (message === 'vision_calibration_pipeline_probe_required' || message === 'vision_calibration_pipeline_profile_changed') return '标定处理步骤未探测或已变更；本次尚未写入设备。请重新探测，核对应用前提后再应用。'; if (/^vision_calibration_pipeline_/.test(message)) return '标定处理步骤与当前 SDK 或工厂参数不匹配；本次尚未写入设备。请核对板端绑定和兼容组件，再重新探测。'; if (message === 'vision_storage_full') return '相机服务存储空间不足；请先恢复服务端空间，再刷新实验核对已有记录。'; if (message === 'vision_camera_bringup_required') return '相机尚未点亮或板端服务刚重启；请先执行点亮，再修改控制值。本次尚未尝试写入。'; if (/^vision_calibration_input_binding_/.test(message)) return '标定输入绑定尚未正确配置；本次尚未写入设备。请在设备侧补齐匹配的输入条件，再重新探测。'; if (/^vision_calibration_input_/.test(message)) return '标定输入信息与原任务或设备条件不符；本次尚未写入设备。请核对素材、位深和工作模式，用当前计算器生成匹配结果。'; if (/^vision_calibration_sdk_/.test(message)) return '标定 SDK 绑定与当前运行库或原始效果库不匹配；本次尚未写入设备。请核对 SDK 版本、绑定与原始版本。'; if (message === 'vision_calibration_lsc_input_offset_mismatch') return '镜头阴影校正使用的黑电平与设备绑定的计算域不符；本次尚未写入设备。请核对该处理阶段的黑电平，再重新计算。'; if (/^vision_calibration_lsc_/.test(message)) return '镜头阴影校正网格与当前 SDK 尺寸或源算法定义不匹配；本次尚未写入设备。请核对标定网格和设备侧绑定，再重新探测。'; if (message === 'vision_calibration_mapping_rejected') return '标定映射阶段未通过，本次尚未写入设备；请核对 SDK、只读字段与数值范围。'; const text = MODEL_ERROR_TEXT[message]; return text || message; }
  async function mutation(action, success) {
    if (state.busy) return;
    state.busy = true; feedback('');
    const controls = document.querySelectorAll('#workspace button, #workspace input, #workspace select, #workspace textarea');
    const states = Array.from(controls).map(node => [node, node.disabled]); states.forEach(item => { item[0].disabled = true; });
    let completed = false; let refreshed = false;
    try { await action(); completed = true; await loadExperiment(state.experiment.id); refreshed = true; feedback(success, true); }
    catch (error) { if (!completed) { await loadExperiment(state.experiment.id).catch(() => {}); refreshed = true; } feedback((completed ? '操作已保存，但刷新失败。请刷新实验确认结果。 ' : '') + operatorError(clean(error.message))); }
    finally { state.busy = false; states.forEach(item => { item[0].disabled = item[1]; }); if (refreshed) renderWorkspace(); }
  }
  function renderSidebar() {
    $('experimentCount').textContent = clean(state.experiments.length);
    const list = $('experimentList'); list.replaceChildren();
    if (!state.experiments.length) { list.appendChild(make('p', 'hint', '还没有实验，先记录本次调优目标。')); return; }
    state.experiments.forEach(experiment => { const node = make('button', 'experiment-item' + (state.experiment && state.experiment.id === experiment.id ? ' active' : '')); node.type = 'button'; append(node, make('strong', '', experiment.title || '未命名实验'), make('small', '', collectionStatus(experiment))); node.addEventListener('click', () => { if (state.busy) return; feedback(''); loadExperiment(experiment.id).catch(error => feedback(clean(error.message))); }); list.appendChild(node); });
  }
  async function loadExperiment(id) {
    if ((state.preview.running || state.preview.mayBeRunning) && state.experiment && state.experiment.id !== id) { await requestPreviewStop(); resetPreview(); }
    const generation = ++state.loadGeneration;
    const response = await request('/experiments/' + idPath(id));
    if (generation !== state.loadGeneration) return;
    const incoming = response.experiment || response;
    const reports = await Promise.allSettled([request('/experiments/' + idPath(incoming.id) + '/readiness'), request('/experiments/' + idPath(incoming.id) + '/delivery')]);
    if (generation !== state.loadGeneration) return;
    const readback = state.controlReadbacks[incoming.id];
    if (readback && (readback.deviceRunKey !== controlRunKey(lastControlRun(incoming)) || readback.debugChange !== lastDebugChange(incoming))) {
      state.controlReadbacks[incoming.id] = null;
    }
    if (state.experiment && incoming.id !== state.experiment.id) resetPreview(); state.experiment = incoming; syncDebugExperiment(incoming);
    if (state.engineering.experimentId !== incoming.id) state.engineering = { experimentId: incoming.id, readiness: null, readinessError: '', tasks: null, assets: [], engines: null, calibrationEngineError: '', calibrationError: '', calibrationLoading: false, section: '', calibrationDraft: null };
    state.engineering.readiness = reports[0].status === 'fulfilled' ? reports[0].value.readiness || null : null;
    state.engineering.readinessError = state.engineering.readiness ? '' : reports[0].status === 'rejected' ? clean(reports[0].reason.message) : '未返回阶段证据';
    const delivery = reports[1].status === 'fulfilled' && reports[1].value.delivery;
    const validDelivery = delivery && delivery.contract === 'rdk.vision-workshop.delivery.v1' && delivery.experimentId === incoming.id && typeof delivery.workshopReady === 'boolean' && Array.isArray(delivery.blockers) && delivery.blockers.every(item => typeof item === 'string');
    state.delivery = { report: validDelivery ? delivery : null, error: validDelivery ? '' : reports[1].status === 'rejected' ? clean(reports[1].reason.message) : '交付回执与当前实验不匹配或格式无效' };
    const index = state.experiments.findIndex(item => item.id === state.experiment.id);
    if (index >= 0) state.experiments[index] = experimentListEntry(state.experiment); else state.experiments.unshift(experimentListEntry(state.experiment));
    renderSidebar(); renderWorkspace();
  }
  function renderCapabilities() {
    const node = $('hardwareNotice');
    const ready = state.capabilities && (arr(state.capabilities.deviceAdapters).length > 0 || ['bringup', 'capture', 'apply'].some(key => state.capabilities[key] && state.capabilities[key].status === 'available'));
    node.className = 'notice'; node.replaceChildren();
    append(node, make('strong', '', ready ? '已登记相机连接 · 在线与出图需检查' : '尚未登记相机连接'), make('span', '', ready ? '选择相机后查看实际可用操作，再检查设备连接。通用视觉原子能力以该设备回执为准。' : '可以先导入真实样本。要操作相机，需准备板端驱动与设备服务，并在平台登记连接。'));
  }
  function renderAtomicCapabilities() {
    const node = $('atomicCapabilities'); if (!node) return; node.replaceChildren();
    const capabilities = state.capabilities || {};
    append(node, make('p', 'hint', '网页与 Agent 共用同一组原子接口。先读取能力目录，再按 operationId 调用；设备操作需绑定服务端 targetId，并匹配 Sensor 与 SDK。'), make('div', 'meta-label', 'HTTP API'), make('code', 'contract-code', api), make('div', 'meta-label', 'MCP endpoint'), make('code', 'contract-code', base + (capabilities.mcpEndpoint || '/api/ops/vision-workshop/mcp')), make('p', 'hint', 'MCP 工具：vision_workshop_capabilities · vision_workshop_execute。请求继承现有账号权限；原子操作 ID 保持目录中的原值。'));
    const modelStatus = capabilities.modelEnabled === true ? '模型已启用 · 输入为实际样本统计与基础参数' : capabilities.modelEnabled === false ? '模型尚未启用' : '模型启用状态未确认';
    node.appendChild(make('p', 'hint', modelStatus));
    const adapters = arr(capabilities.deviceAdapters); const list = make('div', 'adapter-list');
    if (!adapters.length) list.appendChild(make('p', 'hint', '当前未配置板端适配器。导入实验可继续完成样本、候选和评价归档。'));
    adapters.forEach(profile => { const item = make('div', 'adapter-item'); append(item, make('h3', '', profile.label || profile.id), make('p', 'hint', '配置 ID：' + clean(profile.id) + ' · ' + clean(profile.board || '平台未记录') + ' · ' + clean(profile.sensorVendor || '厂商未记录') + ' / ' + clean(profile.sensorModel || '型号未记录') + ' · SDK ' + clean(profile.sdkVersion || '未记录')), make('p', 'hint', '配置能力：' + arr(profile.operations).join(' / '))); list.appendChild(item); });
    node.appendChild(list); if (adapters.length) node.appendChild(make('p', 'hint', '以上仅是适配器配置记录，不能证明设备在线、相机已点亮或参数已应用。'));
    const operations = arr(capabilities.atomicOperations); if (operations.length) { const detail = make('details', 'advanced'); detail.appendChild(make('summary', '', '查看原子操作目录 · ' + operations.length + ' 项')); const operationList = make('ul', 'operation-list'); operations.forEach(operation => { const item = make('li'); item.appendChild(make('code', '', operation)); operationList.appendChild(item); }); detail.appendChild(operationList); node.appendChild(detail); }
  }
  function renderWorkspace() {
    revokeImages();
    document.querySelectorAll('[data-step]').forEach(node => { const active = Number(node.dataset.step) === state.step; node.classList.toggle('active', active); node.setAttribute('aria-current', active ? 'step' : 'false'); });
    const root = $('workspace'); root.replaceChildren();
    if (!state.experiment) { const node = panel('从一个真实场景开始', '先选择已登记相机并描述目标；也可创建文件导入实验。'); connectionPreparation(node); node.appendChild(empty('尚未选择实验', '绑定已配置设备后探测、预览和采集，或导入真实 Raw 与 ISP 输出。')); const actions = make('div', 'actions'); actions.appendChild(button('创建第一个实验', openCreate, true)); node.appendChild(actions); root.appendChild(node); return; }
    const experiment = state.experiment;
    const context = make('div', 'panel'); const head = make('div', 'panel-head'); const title = make('div'); append(title, make('h2', '', experiment.title), make('p', '', experiment.goal)); append(head, title, button('刷新实验', () => loadExperiment(experiment.id).then(() => feedback('实验已刷新', true)).catch(error => feedback(error.message)))); context.appendChild(head); const metadata = make('div', 'meta-grid'); append(metadata, meta('板卡 / 设备平台', experiment.board), meta('相机厂商', experiment.sensorVendor), meta('Sensor', experiment.sensorModel), meta('SDK / 系统', experiment.sdkVersion), meta('相机接口', experiment.cameraInterface), meta('工作模式', experiment.cameraMode), meta('执行适配器', experiment.targetId), meta('最近更新', date(experiment.updatedAt || experiment.createdAt))); const deviceDetails = make('details', 'advanced'); append(deviceDetails, make('summary', '', '设备信息与实验版本'), metadata); context.appendChild(deviceDetails); root.appendChild(context);
    renderCameraReadiness(root);
    if (profile()) renderLiveCamera(root);
    renderEngineeringFlow(root);
    renderAiDebug(root); const manual = make('details', 'panel manual-tools'); manual.id = 'manualEngineeringTools'; manual.open = state.manualOpen; manual.appendChild(make('summary', '', '手动工具 · 设备、RAW、效果库、标定与交付')); manual.addEventListener('toggle', () => { state.manualOpen = manual.open; }); const navigation = make('nav', 'steps'); navigation.setAttribute('aria-label', '手动实验步骤'); const names = ['启动与预览', '相机采图', '参数调优', '评估与交付']; names.forEach((name, index) => { const item = make('button', 'step' + (index === state.step ? ' active' : '')); item.type = 'button'; item.dataset.step = clean(index); append(item, make('span', 'step-num', String(index + 1).padStart(2, '0')), make('strong', '', name)); item.addEventListener('click', () => setStep(index)); navigation.appendChild(item); }); manual.appendChild(navigation); const body = make('div', 'workspace'); [renderBringup, renderSamples, renderTuning, renderEvaluation][state.step](body); if (debugActive(state.debug.run)) { body.querySelectorAll('button,input,select,textarea').forEach(control => { control.disabled = true; }); body.prepend && body.prepend(make('p', 'hint', 'AI 正在使用当前相机，手动设备操作在本轮结束后开放。')); } manual.appendChild(body); root.appendChild(manual);
  }
  async function loadPluginPackages() {
    const node = $('pluginPackageLinks'); if (!node) return;
    try { const response = await request('/plugin-packages'); const packages = arr(response.packages).filter(item => ['platform', 'studio'].includes(item.kind) && typeof item.name === 'string' && typeof item.version === 'string' && Number.isSafeInteger(item.bytes) && item.bytes > 0 && /^[a-f0-9]{64}$/.test(item.sha256) && item.downloadPath === '/api/ops/observability/vision-workshop/plugin-packages/' + item.kind + '/download'); node.replaceChildren();
      if (!packages.length) { node.appendChild(make('p', 'hint', '暂无经过核对的可下载插件包；实验可以继续。')); return; }
      packages.forEach(item => { const card = make('div', 'adapter-item'); append(card, make('h3', '', item.name + ' · ' + item.version), make('p', 'hint', (item.bytes / 1048576).toFixed(2) + ' MiB · SHA-256 ' + item.sha256)); arr(item.requirements).forEach(requirement => card.appendChild(make('p', 'hint', requirement))); if (item.kind === 'studio') card.appendChild(make('p', 'hint', '需要包含原生相机插件界面和工具装配的兼容本机 / 桌面 Studio；多账号云端桥接当前不可用。导入 ZIP 不会升级旧客户端。')); card.appendChild(button('下载' + (item.kind === 'studio' ? ' Studio ' : '平台 ') + '插件包', async () => { try { const blob = await request('/plugin-packages/' + item.kind + '/download', { binary: true }); if (blob.size !== item.bytes || await digestBytes(await blob.arrayBuffer()) !== item.sha256) throw new Error('插件包字节或哈希与显示版本不符，未下载。'); saveLocalBlob(blob, 'rdk-camera-workshop-' + item.kind + '.zip'); feedback('插件包哈希已核对并下载；仍需按宿主条件安装和配置。', true); } catch (error) { feedback(clean(error.message)); } })); node.appendChild(card); });
    } catch { node.replaceChildren(make('p', 'hint', '可选插件包暂不可用；实验、预览和已有工具可以继续。')); }
  }
  function engineeringEntry(step, section = '') { state.engineering.section = section; setStep(step); const node = $(section || 'manualEngineeringTools'); if (node) { if (node.tagName.toLowerCase() === 'details') node.open = true; node.scrollIntoView && node.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }
  function renderEngineeringFlow(root) {
    const node = panel('从接入到交付 · 本实验路线', '按真实条件推进；可以返回任一步补材料。以下仅投影本实验已保存的证据，不会自动操作设备或证明当前在线。'); node.id = 'engineeringFlow';
    const readiness = state.engineering.readiness; const statuses = { unavailable: '当前未提供', configured: '接口已配置 · 待执行', observed: '已有记录 · 待现场核对', failed: '最近执行失败', pending: '待补材料或执行', available: '入口可用 · 未验收' };
    if (!readiness) node.appendChild(make('p', 'notice bad', '阶段证据尚未确认，请刷新实验。' + (state.engineering.readinessError ? '读取错误：' + state.engineering.readinessError : '')));
    if (readiness && readiness.recovery && readiness.recovery.status === 'unconfirmed') node.appendChild(make('p', 'notice bad', readinessReason(readiness.recovery.reason || 'vision_ai_debug_recovery_required')));
    if (readiness && readiness.recovery && readiness.recovery.status === 'confirmed' && readiness.recovery.streamVerification !== 'verified') node.appendChild(make('p', 'hint', '参数回读已确认；设备流的新帧核验尚未记录，不能据此确认当前出图正常。'));
    const rows = [
      ['connection', '1 · 接线、驱动与出图', 0, '', '人工核对排线、电压、板型和 SDK；配置字段一致不能证明 SDK 运行兼容、点亮或真实画面。'],
      ['samples', '2 · 场景与真实 RAW', 1, '', supports('capture_raw') ? '按场景实采 RAW 并检查真实布局；视频帧单独归档。' : '当前设备未提供 RAW 实采时，可导入外部真实 RAW；PNG、JPEG 和 YUYV 不能改名当 Bayer。'],
      ['calibration', '3 · 离线标定与采集条件', 2, 'calibrationTools', '准备遮光暗场、均匀平场、灰卡或色卡证据。计算结果不等于上板或画质通过。'],
      ['baseline', '4 · SDK 效果库与原始版本', 2, 'effectLibraryTools', '先保存可恢复原始版本，再加载匹配 Sensor、模式和 SDK 的效果库。'],
      ['isp', '5 · 候选、处理与比较', 2, '', '只调整允许的参数；同 RAW 的基础和候选输出用于受控比较，实际应用后独立回读。'],
      ['delivery', '6 · 评价、恢复与导出', 3, '', '工程师评价后选择交付候选。未达标也可导出记录，原参数恢复与画质分别确认。'],
    ];
    const list = make('div', 'cards'); rows.forEach(([id, title, step, section, hint]) => { const ownStage = arr(readiness && readiness.stages).find(item => item.id === id); const pipeline = id === 'connection' && arr(readiness && readiness.stages).find(item => item.id === 'pipeline' && item.status === 'failed'); const stage = ownStage && ownStage.status === 'failed' ? ownStage : pipeline || ownStage; const card = make('article', 'asset-card'); card.appendChild(button(title, () => engineeringEntry(step, section))); append(card, make('p', stage && stage.status === 'failed' ? 'notice bad' : 'hint', stage ? statuses[stage.status] || '状态未确认' : '阶段证据未读取'), make('p', 'hint', hint)); if (stage) { card.appendChild(make('p', stage.status === 'failed' ? 'notice bad' : 'hint', readinessReason(stage.reason))); card.appendChild(make('p', 'hint', '已存证据：' + arr(stage.evidenceIds).length + ' 条')); if (arr(stage.missingOperations).length || stage.reason) { const detail = make('details', 'advanced'); append(detail, make('summary', '', '能力缺口与诊断'), make('p', 'hint', arr(stage.missingOperations).length ? '缺少操作：' + stage.missingOperations.join(' / ') : '该状态仅来自保存记录'), make('code', 'contract-code', stage.reason)); card.appendChild(detail); } } list.appendChild(card); }); node.appendChild(list); root.appendChild(node);
  }
  const debugActive = run => Boolean(run && ['queued', 'running'].includes(run.status));
  function stopDebugPolling() { state.debug.generation++; if (state.debug.timer !== null) clearTimeout(state.debug.timer); state.debug.timer = null; }
  function revokeDebugImages() { state.debug.objectUrls.forEach(url => URL.revokeObjectURL(url)); state.debug.objectUrls = []; }
  function syncDebugExperiment(experiment) {
    if (state.debug.experimentId !== experiment.id) { stopDebugPolling(); revokeDebugImages(); state.debug.experimentId = experiment.id; state.debug.run = null; state.debug.goal = ''; state.manualOpen = false; }
    const runs = arr(experiment.aiDebugRuns); const latest = runs.findLast(debugActive) || runs[runs.length - 1]; if (latest) state.debug.run = latest;
    if (!state.debug.goal) state.debug.goal = state.debug.run && state.debug.run.goal || experiment.goal || '';
    if (debugActive(state.debug.run) && state.debug.timer === null) scheduleDebugPoll();
  }
  function scheduleDebugPoll() { const generation = state.debug.generation; const experimentId = state.debug.experimentId; const runId = state.debug.run && state.debug.run.id; if (!runId || !debugActive(state.debug.run)) return; state.debug.timer = setTimeout(() => pollDebugRun(generation, experimentId, runId), 1500); }
  async function pollDebugRun(generation, experimentId, runId) {
    state.debug.timer = null; if (state.debug.generation !== generation || state.debug.experimentId !== experimentId || !state.debug.run || state.debug.run.id !== runId) return;
    if (state.busy || document.hidden) { scheduleDebugPoll(); return; }
    try {
      const response = await request('/experiments/' + idPath(experimentId) + '/ai-debug/runs/' + idPath(runId)); if (state.debug.generation !== generation || state.debug.experimentId !== experimentId) return;
      const changed = JSON.stringify(response.run) !== JSON.stringify(state.debug.run); state.debug.run = response.run;
      const index = arr(state.experiment.aiDebugRuns).findIndex(run => run.id === runId); if (!Array.isArray(state.experiment.aiDebugRuns)) state.experiment.aiDebugRuns = []; if (index >= 0) state.experiment.aiDebugRuns[index] = response.run; else state.experiment.aiDebugRuns.push(response.run);
      if (changed) { const target = $('aiDebugPanel'); if (target) renderAiDebugPanel(target); }
      if (!debugActive(response.run)) { await loadExperiment(experimentId); return; }
    } catch (error) { const status = $('aiDebugPollStatus'); if (status) { status.textContent = '进度读取失败：' + clean(error.message) + '。本页会继续查询；设备任务状态尚未确认。'; status.setAttribute('role', 'alert'); } }
    if (state.debug.generation === generation && state.debug.experimentId === experimentId && debugActive(state.debug.run)) scheduleDebugPoll();
  }
  async function startAiDebug(goal, maxRounds) {
    if (!cameraAdmission().ready || state.engineering.readiness && state.engineering.readiness.aiDebug && state.engineering.readiness.aiDebug.canStart === false || debugActive(state.debug.run)) { feedback('当前实验的调试或恢复条件尚未确认，请先检查连接与实际回读。'); return; }
    const availableRounds = state.engineering.readiness && state.engineering.readiness.aiDebug && state.engineering.readiness.aiDebug.maxRoundsAvailable;
    if (Number.isInteger(availableRounds) && maxRounds > availableRounds) { const estimate = arr(state.engineering.readiness.aiDebug.archiveCapacity && state.engineering.readiness.aiDebug.archiveCapacity.rounds).find(round => round.maxRounds === maxRounds); feedback(readinessReason(estimate && estimate.reason || 'vision_ai_debug_history_capacity')); return; }
    if (!goal.trim()) { feedback('请描述希望改善的画面问题和需要保留的细节。'); return; }
    state.debug.goal = goal.trim(); await mutation(async () => {
      if (state.preview.running || state.preview.mayBeRunning) { await requestPreviewStop(); resetPreview(); }
      state.controlReadbacks[state.experiment.id] = null;
      const response = await request(experimentPath('/ai-debug'), { method: 'POST', body: JSON.stringify({ goal: state.debug.goal, maxRounds }) }); stopDebugPolling(); state.debug.run = response.run; state.debug.experimentId = state.experiment.id;
    }, 'AI 调试已启动，正在读取实际画面与相机参数。');
    if (debugActive(state.debug.run) && state.debug.timer === null) scheduleDebugPoll();
  }
  async function cancelAiDebug() {
    const run = state.debug.run; if (!debugActive(run) || run.cancelRequested) return;
    await mutation(async () => { const response = await request(experimentPath('/ai-debug/runs/' + idPath(run.id) + '/cancel'), { method: 'POST', body: '{}' }); state.debug.run = response.run; }, '已请求停止；正在结束当前操作并恢复原始参数，请等待最终回执。');
    if (debugActive(state.debug.run) && state.debug.timer === null) scheduleDebugPoll();
  }
  function debugControlValue(controls, key) { const value = controls && controls[key]; return value && typeof value === 'object' ? value.value : value; }
  function debugAssessment(value) {
    const node = make('div', 'review-note'); if (!value) { node.appendChild(make('p', 'hint', '本轮视觉判断尚未返回。')); return node; }
    if (typeof value === 'string') { node.appendChild(make('p', '', value)); return node; }
    const issueNames = { exposure: '曝光', color: '颜色', blur: '模糊 / 细节', noise: '噪点 / 颗粒', scene: '场景不可用', acceptable: '当前效果可接受', unknown: '尚不能判断' };
    if (value.issue) node.appendChild(make('strong', '', 'AI 观察：' + (issueNames[value.issue] || clean(value.issue))));
    if (value.reason) node.appendChild(make('p', '', value.reason)); const regressionNames = { noise: '噪点或颗粒增加', detail: '文字或边缘细节丢失', color: '颜色退化', exposure: '曝光退化' }; const regressions = arr(value.regressions); if (regressions.length) node.appendChild(make('p', 'notice bad', 'AI 观察到画质回退：' + regressions.map(item => regressionNames[item] || clean(item)).join('、') + '。该轮不应作为改善结果保留。'));
    const observations = []; if (typeof value.improved === 'boolean') observations.push(value.improved ? 'AI 判断当前画面有改善' : 'AI 尚未确认改善'); if (typeof value.sceneUsable === 'boolean') observations.push(value.sceneUsable ? '画面内容可用于判断' : '画面内容不足以判断'); if (typeof value.goalSatisfied === 'boolean') observations.push(value.goalSatisfied ? 'AI 判断达到本次目标' : '本次目标仍需继续验证'); if (observations.length) node.appendChild(make('p', 'hint', observations.join(' · '))); return node;
  }
  function debugFrameFigure(frame, label, emptyText = '等待实际采集画面') {
    const figure = make('figure'); const target = make('div', 'image-wrap'); target.debugImage = true; append(figure, target, make('figcaption', '', label + (frame && frame.frameHash ? ' · ' + clean(frame.frameHash).slice(0, 12) : '')));
    if (frame && frame.frameId) loadImage(experimentPath('/frames/' + idPath(frame.frameId)), target, label); else target.appendChild(make('span', 'hint', emptyText)); return figure;
  }
  function renderAiDebugPanel(target) {
    revokeDebugImages(); target.replaceChildren(); const run = state.debug.run; const active = debugActive(run); const configured = state.capabilities && state.capabilities.aiDebug; const ready = cameraAdmission().ready && !(state.engineering.readiness && state.engineering.readiness.aiDebug && state.engineering.readiness.aiDebug.canStart === false);
    const head = make('div', 'panel-head'); append(head, append(make('div'), make('p', 'eyebrow', 'AI · 看图与实际工具调试'), make('h2', '', '告诉 AI，你希望画面怎样改善'), make('p', '', 'AI 读取实际画面和控制范围，选择小幅调整，回读参数并重新采图对比；每轮判断与动作均留存。'))); target.appendChild(head);
    const goal = make('textarea'); goal.value = state.debug.goal; goal.maxLength = 2000; goal.disabled = active || state.busy; goal.placeholder = '例如：画面亮部过曝，减轻偏色，同时保留文字和物体边缘；看不清内容时先说明原因。'; goal.addEventListener('input', () => { state.debug.goal = goal.value; }); target.appendChild(field('希望改善的画面问题', goal, true));
    const capacityRounds = state.engineering.readiness && state.engineering.readiness.aiDebug && state.engineering.readiness.aiDebug.maxRoundsAvailable;
    const availableRounds = Number.isInteger(capacityRounds) && capacityRounds >= 0 && capacityRounds <= 6 ? capacityRounds : 6;
    const choices = [1, 2, 3, 4, 5, 6].filter(count => count <= availableRounds); const defaultRounds = choices.filter(count => count <= 4).at(-1) || 1;
    const rounds = select(choices.length ? choices.map(count => [count, '最多 ' + count + ' 轮']) : [[1, '当前记录额度不足']], defaultRounds); rounds.disabled = active || state.busy || !availableRounds; const actions = make('div', 'actions'); append(actions, rounds, button(active ? 'AI 正在调试…' : '让 AI 开始调试', () => startAiDebug(goal.value, Number(rounds.value)), true, !ready || active), button(active && run.cancelRequested ? '正在停止并恢复…' : '停止并恢复原始参数', cancelAiDebug, false, !active || Boolean(run && run.cancelRequested))); rounds.setAttribute('aria-label', 'AI 调试最多轮数'); target.appendChild(actions);
    if (availableRounds < 6 && !active) {
      target.appendChild(make('p', 'hint', availableRounds ? '按当前实验记录与图像额度，可开始最多 ' + availableRounds + ' 轮；需要更多轮数时可新建实验继续。' : '当前实验记录或图像存储额度不足。先核对原始参数恢复并停止相机，再新建实验继续；已有证据保留。'));
      target.appendChild(button('新建续调实验', () => { const exp = state.experiment; $('experimentTitle').value = clean(exp.title).slice(0, 110) + '（续调）'; $('experimentGoal').value = clean(exp.goal); $('adapterTarget').value = exp.targetId || ''; syncCreateAdapter(); openCreate(); if ($('createReadiness')) $('createReadiness').textContent = '仅带入设备与目标。先核对原始参数恢复并停止相机；新实验需要重新探测、保存基线并重新留证，验收状态从头核对。'; }));
    }
    if (!ready) target.appendChild(make('p', 'hint', cameraAdmission().recoveryUnconfirmed ? readinessReason(cameraAdmission().streamFailed ? 'vision_ai_debug_stream_recovery_required' : cameraAdmission().recoveryReason || 'vision_ai_debug_recovery_required') : state.engineering.readiness && state.engineering.readiness.aiDebug && state.engineering.readiness.aiDebug.reason ? readinessReason(state.engineering.readiness.aiDebug.reason) : !state.engineering.readiness ? '调试与恢复条件尚未读取；请刷新实验确认状态。' : latestRun('probe') && latestRun('probe').status !== 'completed' ? '先重新检查设备连接，确认实际探测结果。' : configured && configured.reason ? configured.reason : !profile() ? '先新建实验并选择实际相机适配器；AI 调试需要看图模型与相机采集、参数控制接口。' : '看图调试模型或设备原子能力尚未准备好，手动工具仍可使用。'));
    target.appendChild(make('p', 'hint', '视频前后两次采集可能受场景或运动变化影响。AI 视觉判断独立标记为模型评价，不计作人工评分或完整 ISP 画质验收。'));
    if (!run) { target.appendChild(empty('准备读取真实画面', '开始后，AI 会自行探测、读取控制并采图，无需填写参数 JSON。')); return; }
    const outcome = debugOutcome(run);
    const labels = { queued: '等待开始', running: '正在看图与调试', completed: '运行已完成', failed: '执行失败', canceled: '已停止', interrupted: '运行已中断' };
    target.appendChild(make('p', 'hint', '本次运行目标：' + clean(run.goal)));
    const progress = make('div', 'notice' + outcome.tone); progress.id = 'debugOutcome'; progress.setAttribute('role', outcome.tone === ' bad' ? 'alert' : 'status');
    append(progress, make('strong', '', outcome.title), make('p', '', '下一步：' + outcome.next), make('span', '', (labels[run.status] || run.status) + ' · ' + arr(run.iterations).length + ' 次视觉判断 · ' + clean(run.adjustmentCount || 0) + ' 次实际调整 / 最多 ' + clean(run.maxRounds) + ' 次' + (run.phase ? ' · ' + clean(run.phase) : '')));
    target.appendChild(progress);
    const resultSummary = make('div', 'receipt-summary'); append(resultSummary, meta('本次最终参数', outcome.device), meta('本次终态画面', outcome.image), meta('副作用 · AI 观察', outcome.effects), meta('画质验收', '尚未完成项目验收')); target.appendChild(resultSummary);
    if (!active) target.appendChild(make('p', 'review-note', '最终配置的 AI 观察：' + outcome.observation));
    if (run.goalSatisfied === false && !active) target.appendChild(make('p', 'hint', '本次目标尚未达到。运行结束和参数回读一致不代表画质已经达标。'));
    const pollStatus = make('p', 'hint'); pollStatus.id = 'aiDebugPollStatus'; pollStatus.setAttribute('role', 'status'); target.appendChild(pollStatus);
    const reasons = { model_completed: 'AI 结束本次观察。', scene_requires_user_action: '画面内容不足以继续判断，请检查取景、遮挡和光照。', adjustment_budget_completed: '已完成允许的调整次数。', no_meaningful_adjustment: '没有可验证的有效参数变化。', repeated_adjustment_without_improvement: '同一个参数方向两次未见改善，本次停止继续试调。', model_restore_original: 'AI 选择恢复原始参数。', user_cancel_restored_original: '用户停止运行，已尝试恢复原始参数。', error_restored_original: '执行失败，已尝试恢复原始参数。', restoration_unconfirmed: '参数恢复尚未确认，请查看错误并恢复原始参数。', process_interrupted_restoration_unconfirmed: '服务中断，参数恢复尚未确认。', original_scene: '原始画面', operator_restored_original: '已由操作者恢复运行前参数。', no_verified_usable_improvement_original_retained: '未确认可用改善，保留原始参数。', model_selected_best_retained: '保留 AI 选择的最佳参数并完成实际回读。' }; if (run.stopReason) target.appendChild(make('p', 'review-note', '停止原因：' + (reasons[run.stopReason] || run.stopReason))); if (run.error && run.status !== 'canceled') { const code = typeof run.error === 'string' ? run.error : run.error.code; const description = code === 'vision_ai_debug_snapshot_changed' ? '相机回读与本轮预期的 ISP 配置不一致，已停止后续试调。' + (run.final && run.final.restored && !run.restorationError ? '原参数已回读确认恢复，可重新启动调试。' : '请先核对原参数恢复状态。') : operatorError(run.error); target.appendChild(make('p', 'notice bad', '执行错误：' + description)); } if (run.restorationError) target.appendChild(make('p', 'notice bad', '恢复未确认：' + clean(run.restorationError) + '。当前设备参数不能视为已经恢复。')); if (outcome.confirmed) target.appendChild(make('p', 'review-note', '最终设备状态：' + outcome.device + '。' + (reasons[run.final.reason] || run.final.reason || '')));
    if (!active && outcome.confirmed) {
      const finalScene = make('div', 'debug-best'); append(finalScene, make('h3', '', '最终设备实际画面'), make('p', 'hint', outcome.streamVerification !== 'verified' ? '历史记录未保存设备流的新帧核验；参数回读一致不能证明当前出图正常。' : run.final.restored ? '此图在恢复原始参数并回读后重新采集。' : '此图在最终参数回读后重新采集；画质仍为未验收。'));
      const figures = make('div', 'comparison'); append(figures, debugFrameFigure(run.original, '运行前实际画面'), debugFrameFigure(run.final.imageError ? null : run.final, '最终现场新采集', run.final.imageError ? '终态采图失败，请重新采图确认当前画面。' : '未获得终态画面，请重新采图。')); finalScene.appendChild(figures); target.appendChild(finalScene);
    }
    if (run.final && run.final.imageError) target.appendChild(make('p', 'notice bad', '最终新画面采集失败：' + run.final.imageError + '。历史推荐图不能当作当前设备画面。'));
    const best = run.best; if (best) {
      const summary = make('details', 'advanced'); append(summary, make('summary', '', outcome.confirmed && run.final.restored ? 'AI 曾推荐的历史观察（当前设备已恢复）' : '历史 AI 推荐 · 与当前设备状态分别确认'), make('p', '', reasons[best.reason] || best.reason || '模型推荐仍需人工确认。'));
      const figures = make('div', 'comparison'); append(figures, debugFrameFigure(run.original, '运行前实际画面'), debugFrameFigure(best, '历史 AI 推荐画面 · 不代表当前设备画面')); summary.appendChild(figures); target.appendChild(summary);
    }
    const history = make('details', 'advanced'); history.appendChild(make('summary', '', '查看每轮判断、参数回读与图像 · ' + arr(run.iterations).length + ' 轮')); target.appendChild(history);
    const names = { exposureUs: '曝光', gain: '增益', brightness: '亮度', contrast: '对比度', saturation: '饱和度', hue: '色调', gamma: 'Gamma', sharpness: '锐度', whiteBalanceTemperature: '白平衡色温', autoExposure: '自动曝光', autoWhiteBalance: '自动白平衡', autoColorProcessing: '自动色彩处理' };
    arr(run.iterations).slice().reverse().forEach(iteration => {
      const blocked = arr(iteration.blockedRepeatedAdjustments).length > 0;
      const card = make('article', 'asset-card debug-iteration'); const actionNames = { adjust: '调整并验证', keep: '保留当前效果', restore: '恢复参数', stop: '结束观察' }; append(card, make('h3', '', '第 ' + clean(iteration.index) + ' 轮 · ' + (blocked ? '停止重复试调' : actionNames[iteration.action] || '等待动作')), make('p', 'hint', '来源：AI 视觉判断' + (iteration.model ? ' · ' + iteration.model : '') + ' · ' + date(iteration.createdAt)));
      if (iteration.notes) card.appendChild(make('p', 'candidate-summary', iteration.notes)); card.appendChild(debugAssessment(iteration.assessment));
      const changes = Object.entries(iteration.requestedValues || {}); if (changes.length) { const table = make('table', 'metrics-table'); const heading = make('tr'); ['控制项', '调整前', 'AI 请求', '实际回读'].forEach(text => heading.appendChild(make('th', '', text))); table.appendChild(heading); changes.forEach(([key, value]) => { const row = make('tr'); const after = debugControlValue(iteration.readback || iteration.after && iteration.after.controls, key); append(row, make('td', '', names[key] || key), make('td', '', clean(debugControlValue(iteration.before && iteration.before.controls, key))), make('td', '', clean(value)), make('td', '', after === undefined ? '等待回读' : clean(after))); table.appendChild(row); }); card.appendChild(table); }
      const patches = arr(iteration.requestedPatches); if (patches.length) {
        const table = make('table', 'metrics-table'); const heading = make('tr'); ['原生 ISP 字段', 'AI 请求值', '选择原因'].forEach(text => heading.appendChild(make('th', '', text))); table.appendChild(heading);
        patches.forEach(patch => { const row = make('tr'); append(row, make('td', '', clean(patch.path)), make('td', '', clean(patch.value)), make('td', '', clean(patch.reason))); table.appendChild(row); }); card.appendChild(table);
        card.appendChild(make('p', 'hint', iteration.readbackHash ? iteration.after && iteration.after.tuningHash === iteration.readbackHash ? '完整配置回读与调整后新帧一致；画质仍取实际图像评估。' : '完整配置已回读，尚未获得匹配的新帧验证。' : '尚未取得完整配置回读。'));
      }
      const figures = make('div', 'comparison'); append(figures, debugFrameFigure(iteration.before, '本轮调整前'), debugFrameFigure(iteration.after, '本轮调整后', blocked ? '重复同向的候选未写入相机。' : iteration.action === 'adjust' ? active ? '等待实际采集画面' : '本轮未获得可归档的调整后画面，请查看运行结果。' : '本轮仅判断、保留或恢复，没有新的调整后采集。')); card.appendChild(figures); history.appendChild(card);
    });
    if (!active && run.original) { const recovery = make('div', 'actions'); append(recovery, button('恢复本次运行前的参数', () => mutation(async () => { state.controlReadbacks[state.experiment.id] = null; const response = await request(experimentPath('/ai-debug/runs/' + idPath(run.id) + '/restore-original'), { method: 'POST', body: '{}' }); state.debug.run = response.run || run; }, '本次运行前的参数已恢复，请查看实际回读记录。')), button('下载本次实验记录', () => download(experimentPath('/bundle'), 'vision-ai-debug.zip'))); target.appendChild(recovery); }
  }
  function renderAiDebug(root) { const target = make('section', 'panel ai-debug-panel'); target.id = 'aiDebugPanel'; root.appendChild(target); renderAiDebugPanel(target); }
  function receiptSummary(result) {
    const node = make('div', 'receipt-summary'); if (!result) return node;
    const facts = result.facts || result; const labels = { board: '板卡', sensorModel: '相机', camera: '相机', cameraName: '相机', device: '设备', cameraInterface: '接口', interface: '接口', driver: '驱动', rawSupported: 'Bayer RAW 采集', supportsRaw: 'Bayer RAW 采集', bayerRaw: 'Bayer RAW 采集', socIsp: '板卡原生 ISP', socIspSupported: 'SoC ISP 调优', supportsSocIsp: 'SoC ISP 调优', width: '宽度', height: '高度', fps: '帧率', sdkVersion: 'SDK', passed: '检查通过', running: '正在运行' }; let count = 0; const hidden = {};
    Object.entries(facts).forEach(([key, value]) => { if (count < 8 && ['string', 'number', 'boolean'].includes(typeof value) && clean(value).length <= 120 && !['driverInfo', 'formats', 'appliedHash', 'readbackHash', 'contentBase64', 'sha256'].includes(key)) { count++; node.appendChild(meta(labels[key] || key, typeof value === 'boolean' ? value ? '是' : '否' : clean(value))); } else if (key !== 'contentBase64') hidden[key] = value; });
    arr(result.checks).slice(0, 8).forEach(check => node.appendChild(make('p', 'hint', (check.passed === false || check.status === 'failed' ? '未通过 · ' : '') + clean(check.name || check.title || check.id).slice(0, 80) + ' ' + clean(check.detail || check.message).slice(0, 160))));
    if (Object.keys(hidden).length) { const details = make('details', 'advanced'); details.appendChild(make('summary', '', '查看设备原始回执')); details.appendChild(make('code', 'contract-code', JSON.stringify(hidden, null, 2).slice(0, 12000))); node.appendChild(details); } return node;
  }
  function renderDeviceHistory(root) {
    const runs = arr(state.experiment.deviceRuns); if (!runs.length) return;
    const labels = { probe: '探测', pipeline_validate: '媒体链路检查', bringup: '相机点亮', capture_raw: 'RAW 采集', capture_frame: '画面留样', process_raw: 'ISP 处理', apply_tuning: '参数应用', restore_tuning: '恢复参数', preview_start: '开始预览', preview_stop: '停止预览', controls_get: '读取相机参数', controls_set: '设置并回读相机参数', tuning_get: 'SDK 参数回读', tuning_load: 'SDK 效果库加载', tuning_export: 'SDK 效果库导出', calibration_apply: 'SDK 标定映射与回读' };
    const history = make('details', 'atomic-info'); history.appendChild(make('summary', '', '设备执行记录 · ' + runs.length + ' 次')); const body = make('div', 'atomic-body');
    runs.slice().reverse().slice(0, 30).forEach(run => { const row = make('div', 'review-note'); append(row, make('strong', '', (labels[run.operation] || run.operation) + ' · ' + (run.status === 'completed' ? '执行完成' : '失败 / 结果未确认')), make('div', 'hint', date(run.createdAt) + ' · ' + clean(run.adapterId))); const result = run.evidence && run.evidence.result; if (result) row.appendChild(receiptSummary(result)); if (run.evidence && run.evidence.code) row.appendChild(make('div', 'hint', run.evidence.code)); body.appendChild(row); }); history.appendChild(body); root.appendChild(history);
  }
  function resetPreview() { const preview = state.preview; preview.running = false; preview.mayBeRunning = false; preview.generation++; if (preview.timer !== null) clearTimeout(preview.timer); if (preview.url) URL.revokeObjectURL(preview.url); preview.url = null; preview.frame = null; preview.status = ''; }
  function drawPreview(target) {
    target.setAttribute('aria-busy', state.preview.inFlight ? 'true' : 'false');
    target.replaceChildren(); if (state.preview.url) { const image = make('img'); image.src = state.preview.url; image.alt = '设备实时预览'; target.appendChild(image); } else target.appendChild(make('span', 'hint', '暂无实时画面'));
    const status = $('previewStatus'); if (status) status.textContent = state.preview.status || '预览未启动';
  }
  async function pollPreview(generation, experimentId) {
    if (!state.preview.running || state.preview.generation !== generation || state.experiment.id !== experimentId) return;
    if (state.busy) { state.preview.timer = setTimeout(() => pollPreview(generation, experimentId), 1200); return; }
    try {
      const cursor = state.preview.frame && state.preview.frame.evidence && state.preview.frame.evidence.sdkTimestampNs;
      const read = deviceRequest('preview_frame', typeof cursor === 'string' && /^[1-9][0-9]{0,19}$/.test(cursor) ? { afterSdkTimestampNs: cursor } : {}); state.preview.inFlight = read; const readingTarget = $('livePreview'); if (readingTarget) readingTarget.setAttribute('aria-busy', 'true');
      let response; try { response = await read; } finally { if (state.preview.inFlight === read) { state.preview.inFlight = null; const finishedTarget = $('livePreview'); if (finishedTarget) finishedTarget.setAttribute('aria-busy', 'false'); } } const frame = response.frame || response.result && response.result.frame || response.result;
      if (!state.preview.running || state.preview.generation !== generation || state.experiment.id !== experimentId) return;
      if (!frame || !['image/png', 'image/jpeg'].includes(frame.mimeType) || typeof frame.contentBase64 !== 'string') throw new Error('设备未返回有效预览帧');
      const bytes = Uint8Array.from(atob(frame.contentBase64), char => char.charCodeAt(0)); const url = URL.createObjectURL(new Blob([bytes], { type: frame.mimeType })); if (state.preview.url) URL.revokeObjectURL(state.preview.url); state.preview.url = url; state.preview.frame = frame; state.preview.status = '实际画面 · ' + clean(frame.width) + ' × ' + clean(frame.height) + (frame.receivedAt && frame.receivedAtSource === 'platform_receipt_after_sdk_frame_validation' ? ' · 平台接收 ' + date(frame.receivedAt) : frame.createdAt || frame.capturedAt ? ' · 设备时间（未校时）' : '');
      const target = $('livePreview'); if (target) drawPreview(target);
    } catch (error) { if (!state.preview.running || state.preview.generation !== generation || state.experiment.id !== experimentId) return; state.preview.running = false; state.preview.status = '预览读取失败：' + clean(error.message) + '。板端可能仍在开流；请先停止预览，确认成功后再重开。'; if (state.preview.url) URL.revokeObjectURL(state.preview.url); state.preview.url = null; state.preview.frame = null; const target = $('livePreview'); if (target) drawPreview(target); feedback(state.preview.status); }
    if (state.preview.running && state.preview.generation === generation) state.preview.timer = setTimeout(() => pollPreview(generation, experimentId), 200);
  }
  async function startPreview() { if (state.preview.running || state.preview.mayBeRunning) return; await mutation(async () => { state.preview.mayBeRunning = true; state.preview.status = '启动结果尚未确认；若请求失败，请先停止预览，确认成功后再重开。'; await deviceRequest('preview_start'); resetPreview(); state.preview.mayBeRunning = true; state.preview.running = true; state.preview.status = '已启动，正在读取实际画面…'; }, '预览已启动。'); if (state.preview.running) await pollPreview(state.preview.generation, state.experiment.id); }
  async function requestPreviewStop() {
    state.preview.running = false; state.preview.mayBeRunning = true; state.preview.generation += 1;
    if (state.preview.timer) clearTimeout(state.preview.timer); state.preview.timer = null;
    if (state.preview.url) URL.revokeObjectURL(state.preview.url); state.preview.url = null; state.preview.frame = null;
    state.preview.status = '正在停止预览…'; const target = $('livePreview'); if (target) drawPreview(target);
    try { return await deviceRequest('preview_stop'); }
    catch (error) { if (state.preview.mayBeRunning) state.preview.status = '预览停止尚未确认；请核对设备状态后再试。'; throw error; }
  }
  async function stopPreview() { await mutation(async () => { await requestPreviewStop(); resetPreview(); state.preview.status = '设备已确认停止。'; }, '预览已停止。'); }
  function renderCameraControls(node) {
    const experimentId = state.experiment.id;
    const cached = state.controlReadbacks[experimentId];
    const run = lastControlRun(state.experiment);
    const savedRead = run && run.status === 'completed' && lastDebugChange(state.experiment) <= clean(run.createdAt) &&
      ['controls_get', 'controls_set'].includes(run.operation) && run.evidence?.result;
    const result = cached === undefined ? savedRead : cached?.result;
    const controls = result?.controls;
    const read = button('读取相机参数', async () => {
      const restoreFocus = document.activeElement === read;
      await mutation(() => deviceRequest('controls_get'), '当前参数与设备支持范围已读取。');
      if (restoreFocus && document.activeElement === document.body && state.experiment?.id === experimentId) $('readCameraControls')?.focus();
    }, false, !deviceActionAllowed('controls_get'));
    read.id = 'readCameraControls';
    const actions = make('div', 'actions camera-controls-head');
    append(actions, make('h3', '', '相机参数'), read);
    node.appendChild(actions);
    if (!controls || !Object.keys(controls).length) {
      node.appendChild(make('p', 'hint', !supports('controls_get') ? '当前实验未提供设备参数回读。'
        : cached === null || (run && !savedRead) ? '设备状态可能已变化。重新读取参数后再调整。'
        : '尚未读取相机参数。完成设备接入后，可读取当前值、范围和权限。'));
      return;
    }
    node.appendChild(make('p', 'hint', '上次成功回读：' + date(cached?.readAt || run?.createdAt) + '。应用其他参数版本后，请重新读取。'));
    const labels = { exposureUs: '曝光时间', gain: '增益', analogGain: '模拟增益', digitalGain: '数字增益', brightness: '亮度', contrast: '对比度', saturation: '饱和度', hue: '色调', redGain: '红通道增益', blueGain: '蓝通道增益', gamma: 'Gamma', sharpness: '锐度', whiteBalanceTemperature: '白平衡色温', autoExposure: '自动曝光', autoWhiteBalance: '自动白平衡', autoColorProcessing: '自动色彩处理' };
    const form = make('form');
    const grid = make('div', 'grid three camera-controls-grid');
    const fields = {};
    const canWrite = deviceActionAllowed('controls_set') && !state.busy && !debugActive(state.debug.run);
    Object.entries(controls).forEach(([key, descriptor]) => {
      if (!descriptor || !['number', 'boolean'].includes(typeof descriptor.value)) return;
      const boolean = typeof descriptor.value === 'boolean';
      const control = boolean ? select([['true', '启用'], ['false', '关闭']], clean(descriptor.value)) : input('number', descriptor.value);
      if (!boolean) {
        control.min = clean(descriptor.min);
        control.max = clean(descriptor.max);
        control.step = clean(descriptor.step || 'any');
      }
      const writable = canWrite && descriptor.writable === true && descriptor.active !== false;
      control.disabled = !writable;
      if (writable) fields[key] = { control, descriptor };
      const modeLocked = descriptor.active === false && !descriptor.qualificationRequired;
      const stateLabel = writable ? '可调' : modeLocked ? '当前模式锁定' : '只读';
      const reason = cameraControlReadOnlyReason(descriptor, key, controls);
      const microseconds = key === 'exposureUs' && /^(?:us|[µμ]s)$/.test(clean(descriptor.unit));
      const unit = boolean ? '' : microseconds ? 'µs' : clean(descriptor.unit);
      const readback = boolean ? (descriptor.value ? '启用' : '关闭')
        : microseconds ? (descriptor.value / 1000).toFixed(2) + ' ms（精确值 ' + clean(descriptor.value) + ' µs）' : clean(descriptor.value);
      const range = boolean ? '' : ' · 范围 ' + clean(descriptor.min) + ' – ' + clean(descriptor.max);
      grid.appendChild(field((labels[key] || key) + (unit ? '（' + unit + '）' : ''), control, false,
        '实际回读：' + readback + range + ' · ' + stateLabel + (reason ? ' · ' + reason : '')));
    });
    form.appendChild(grid);
    const keys = Object.keys(fields);
    const submit = make('button', 'btn', '设置参数并回读'); submit.type = 'submit'; submit.disabled = !keys.length;
    const submitActions = make('div', 'actions');
    append(submitActions, submit, make('span', 'hint', keys.length ? '只提交改变的值；实际生效值由设备回读。' : '当前没有可直接写入的参数。'));
    form.appendChild(submitActions);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (state.busy || !keys.length) return;
      const values = {};
      for (const key of keys) {
        const { control, descriptor } = fields[key];
        const inputValue = control.value.trim();
        if (inputValue === '') { feedback('请填写参数：' + (labels[key] || key)); control.focus(); return; }
        const value = typeof descriptor.value === 'boolean' ? inputValue === 'true' : Number(inputValue);
        if (typeof value === 'number' && (!Number.isFinite(value) || value < descriptor.min || value > descriptor.max)) {
          feedback('参数超出设备支持范围：' + (labels[key] || key)); control.focus(); return;
        }
        if (value !== descriptor.value) values[key] = value;
      }
      if (!Object.keys(values).length) { feedback('参数值未改变。', true); return; }
      mutation(() => deviceRequest('controls_set', { values }), '参数已设置，并已读取实际值。');
    });
    node.appendChild(form);
  }
  function renderBringup(root) {
    const node = panel('01 · 启动已有驱动与预览', '探测设备后，用已适配的驱动和模式启动相机。MIPI 相机开流后再检查链路与真实画面；此操作不会生成新相机驱动。');
    const run = latestRun('bringup'); const pending = make('div', 'notice' + (run && run.status === 'completed' ? ' ok' : '')); append(pending, make('strong', '', run ? '点亮状态：' + (run.status === 'completed' ? '设备检查通过' : '最近检查失败 / 结果未确认') : '点亮状态：未经平台确认'), make('span', '', profile() ? '操作仅调用本实验绑定的适配器，驱动与媒体模式由适配器确定。' : '本实验未绑定执行适配器，可继续导入实际采集文件。设备操作请新建实验并选择适配器。')); node.appendChild(pending);
    const actions = make('div', 'actions'); append(actions, button('探测相机', () => mutation(() => deviceRequest('probe'), '设备事实已归档。'), false, !deviceActionAllowed('probe')), button('检查媒体链路', () => mutation(() => deviceRequest('pipeline_validate'), '媒体链路检查通过。'), false, !deviceActionAllowed('pipeline_validate')), button('启动已有驱动', () => mutation(() => deviceRequest('bringup'), '已有驱动启动回执已保存，请检查媒体链路和实际预览。'), true, !deviceActionAllowed('bringup'))); node.appendChild(actions);
    const probe = latestResult('probe'); if (probe) { node.appendChild(make('p', 'hint', '上次探测回执 · ' + date(latestRun('probe').createdAt))); node.appendChild(receiptSummary(probe)); if (probe.baseline) node.appendChild(button('保存设备当前参数为基线', () => mutation(async () => { const response = await deviceRequest('probe'); const current = response.result && response.result.baseline; if (!current) throw new Error('本次探测未返回可保存的实际基础配置。'); await request(experimentPath('/baseline'), { method: 'POST', body: JSON.stringify(current) }); }, '实际设备当前参数已重新读取并保存为基础配置。'))); }
    const logs = make('a', 'btn small', '打开设备日志'); logs.href = base + '/ops-observability#devices/logs'; node.appendChild(logs); root.appendChild(node);
    if (!profile()) renderLiveCamera(root);
    renderFrames(root); renderDeviceHistory(root); const next = make('div', 'actions'); next.appendChild(button('进入相机采图', () => setStep(1))); root.appendChild(next);
  }
  function renderLiveCamera(root) {
    const preview = panel('实际画面与相机控制', '相机参数以设备回读为准。离开页面前请停止预览。');
    const image = make('div', 'image-wrap'); image.id = 'livePreview';
    const status = make('p', 'hint', state.preview.status || '预览未启动'); status.id = 'previewStatus';
    append(preview, image, status);
    drawPreview(image);
    const experimentId = state.experiment.id;
    const archiveScene = input('text', captureSceneDrafts.get(experimentId) || '');
    archiveScene.maxLength = 120;
    archiveScene.addEventListener('input', () => captureSceneDrafts.set(experimentId, archiveScene.value));
    preview.appendChild(field('归档画面的实际场景（可选）', archiveScene, true, '验收图像须与保存标准的场景一致。'));
    const actions = make('div', 'actions');
    append(actions,
      button('开始实时预览', startPreview, true, !deviceActionAllowed('preview_start') || !deviceActionAllowed('preview_frame') || state.preview.running || state.preview.mayBeRunning),
      button('停止实时预览', stopPreview, false, !deviceActionAllowed('preview_stop')),
      button('保存当前画面', () => mutation(() => deviceRequest('capture_frame', archiveScene.value.trim() ? { scene: archiveScene.value.trim() } : {}), '实际相机画面已保存，来源为视频采集，未标记为 RAW。'), false, !deviceActionAllowed('capture_frame')));
    preview.appendChild(actions);
    renderCameraControls(preview);
    if (debugActive(state.debug.run)) {
      preview.querySelectorAll('button,input,select').forEach(control => { control.disabled = true; });
      preview.appendChild(make('p', 'hint', 'AI 正在使用当前相机。本轮结束后可预览和读取参数。'));
    }
    root.appendChild(preview);
  }
  function renderTargetTrend(card) {
    const pngFrames = arr(state.experiment.cameraFrames).filter(frame => frame.mimeType === 'image/png');
    if (pngFrames.length < 2) return;
    const wrap = card.visionTrendFig || (card.visionTrendFig = (() => { const node = make('details', 'target-fig'); card.appendChild(node); return node; })());
    if (!wrap.textContent) {
      wrap.appendChild(make('summary', '', '目标卡 ΔE 趋势（勾选 2–16 张同一照明档位的目标卡帧）'));
      const list = make('div');
      pngFrames.forEach(frame => { const label = make('label'); const box = input('checkbox'); box.value = frame.id; append(label, box, make('span', 'hint', ' ' + (frame.scene || frame.filename || frame.id) + ' · ' + date(frame.createdAt || frame.capturedAt))); list.appendChild(label); });
      wrap.appendChild(list);
      wrap.appendChild(button('绘制 ΔE 趋势', async () => {
        const chosen = Array.from(list.querySelectorAll('input')).filter(box => box.checked).map(box => box.value);
        if (chosen.length < 2) { feedback('请至少勾选 2 张目标卡帧。'); return; }
        try {
          const response = await request(experimentPath('/target-trend'), { method: 'POST', body: JSON.stringify({ frameIds: chosen }) });
          renderTrendSvg(wrap, response.series);
        } catch (error) { feedback('目标卡趋势不可用：' + clean(error.message)); }
      }));
    }
    wrap.open = true;
  }
  function renderTrendSvg(container, series) {
    container.querySelectorAll('.trend-svg,.trend-hint').forEach(node => node.remove());
    const ns = 'http://www.w3.org/2000/svg'; const width = 560; const height = 140; const pad = 24;
    const values = series.map(point => Number(point.meanDeltaE) || 0); const peak = Math.max(...values, 1);
    const step = (width - pad * 2) / Math.max(series.length - 1, 1);
    const points = values.map((value, index) => clean(pad + index * step) + ',' + clean(height - pad - value / peak * (height - pad * 2)));
    const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height); svg.setAttribute('class', 'trend-svg'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', '目标卡 ΔE 趋势');
    [0, peak / 2, peak].forEach(tick => { const y = clean(height - pad - tick / peak * (height - pad * 2)); const line = document.createElementNS(ns, 'line'); line.setAttribute('x1', clean(pad)); line.setAttribute('x2', clean(width - pad)); line.setAttribute('y1', y); line.setAttribute('y2', y); line.setAttribute('stroke', 'var(--line)'); line.setAttribute('stroke-width', '1'); svg.appendChild(line); const text = document.createElementNS(ns, 'text'); text.setAttribute('x', clean(4)); text.setAttribute('y', y); text.setAttribute('font-size', '10'); text.setAttribute('fill', 'var(--muted)'); text.textContent = tick.toFixed(1); svg.appendChild(text); });
    const trace = document.createElementNS(ns, 'polyline'); trace.setAttribute('points', points.join(' ')); trace.setAttribute('fill', 'none'); trace.setAttribute('stroke', '#c2410c'); trace.setAttribute('stroke-width', '2'); svg.appendChild(trace);
    values.forEach((value, index) => { const dot = document.createElementNS(ns, 'circle'); dot.setAttribute('cx', clean(pad + index * step)); dot.setAttribute('cy', clean(height - pad - value / peak * (height - pad * 2))); dot.setAttribute('r', '3'); dot.setAttribute('fill', '#7fa8a0'); svg.appendChild(dot); });
    container.appendChild(svg);
    container.appendChild(make('p', 'hint', '曲线为各帧色块平均 ΔE76（按采集时间升序，右侧更晚）。数值下降仅表示这些采样色块更接近参考值；须核对真实测试卡、照明和图像参数版本，才能判断调参效果，不能据此判定整体画质通过。' + series.length + ' 帧 · 末帧 ' + values[values.length - 1].toFixed(2) + '。'));
  }
  function renderTargetAnalysis(card, analysis) {
    const fig = card.visionTargetFig || (card.visionTargetFig = (() => { const node = make('div', 'target-fig'); card.appendChild(node); return node; })());
    fig.replaceChildren();
    append(fig, make('h3', '', '目标卡客观评估（d-obs 目标卡 v1）'));
    const summary = make('div', 'receipt-summary');
    append(summary, meta('色块平均 ΔE76', Number(analysis.meanDeltaE).toFixed(2)), meta('色块最大 ΔE76', Number(analysis.maxDeltaE).toFixed(2)), meta('灰阶最大 L 偏差', Number(analysis.grayMaxLumaDelta).toFixed(2)), meta('白平衡偏移 a*/b*', Number(analysis.whiteBalanceOffset.aStar).toFixed(2) + ' / ' + Number(analysis.whiteBalanceOffset.bStar).toFixed(2)));
    fig.appendChild(summary);
    const details = make('details'); details.appendChild(make('summary', '', '逐色块明细（' + arr(analysis.patches).length + ' 块 · 采样 ' + analysis.sampledPixels + ' 像素）'));
    const table = make('table', 'metrics-table'); const head = make('tr'); ['色块', '参考 RGB', '实测 RGB', 'ΔE76'].forEach(text => { const th = make('th', '', text); th.setAttribute('scope', 'col'); head.appendChild(th); }); table.appendChild(head);
    arr(analysis.patches).forEach(patch => { const row = make('tr'); append(row, make('td', '', patch.name), make('td', '', patch.reference.r + ',' + patch.reference.g + ',' + patch.reference.b), make('td', '', Math.round(patch.observed.r) + ',' + Math.round(patch.observed.g) + ',' + Math.round(patch.observed.b)), make('td', '', Number(patch.deltaE).toFixed(2))); table.appendChild(row); });
    details.appendChild(table); fig.appendChild(details);
    fig.appendChild(make('p', 'hint', '目标卡需满幅正对拍摄（制作与照明要求见协议文档）；' + arr(analysis.limitations).join(' ')));
  }
  function histogramFigure(observed) {
    const luma = arr(observed.lumaHistogram); const channels = observed.channelHistograms || {};
    if (!luma.length) return null;
    const peak = Math.max(...luma, ...arr(channels.r), ...arr(channels.g), ...arr(channels.b)) || 1;
    const ns = 'http://www.w3.org/2000/svg'; const barWidth = 240 / luma.length;
    const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 240 64'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', '采样码值分布直方图');
    luma.forEach((ratio, index) => { const height = Math.max(ratio > 0 ? 1.5 : 0, ratio / peak * 56); const bar = document.createElementNS(ns, 'rect'); bar.setAttribute('x', clean(index * barWidth)); bar.setAttribute('y', clean(60 - height)); bar.setAttribute('width', clean(Math.max(barWidth - 0.6, 0.4))); bar.setAttribute('height', clean(height)); bar.setAttribute('fill', '#7fa8a0'); svg.appendChild(bar); });
    const traces = { r: '#c2410c', g: '#15803d', b: '#2368b5' };
    Object.keys(traces).forEach(key => { const series = arr(channels[key]); if (series.length !== luma.length) return; const trace = document.createElementNS(ns, 'polyline'); trace.setAttribute('points', series.map((ratio, index) => clean(index * barWidth + barWidth / 2) + ',' + clean(60 - ratio / peak * 56)).join(' ')); trace.setAttribute('fill', 'none'); trace.setAttribute('stroke', traces[key]); trace.setAttribute('stroke-width', '1'); svg.appendChild(trace); });
    const figure = make('div', 'histo-fig'); figure.appendChild(svg); figure.appendChild(make('p', 'hint', '柱为亮度、线为 R/G/B 的采样码值占比（0–255 分 ' + luma.length + ' 桶）；未校准，不构成画质评分。'));
    return figure;
  }
  function renderFrames(root) {
    const frames = arr(state.experiment.cameraFrames); if (!frames.length) return;
    const node = panel('相机实际画面留样', '这些是独立视频采集帧，可人工观察调整前后变化；场景与输入不保证完全相同，不能作为同一 RAW 的 ISP 对比。'); const cards = make('div', 'cards');
    frames.slice().reverse().forEach(frame => { const card = make('article', 'asset-card'); append(card, make('h3', '', frame.filename || frame.id), make('p', 'hint', (frame.scene || '实际视频画面') + ' · ' + frame.width + ' × ' + frame.height + ' · ' + date(frame.createdAt || frame.capturedAt)), make('p', 'hint', '设备采集 · ' + clean(frame.hash).slice(0, 12))); const image = make('div', 'image-wrap'); const actions = make('div', 'actions'); const statistics = make('div', 'receipt-summary'); let armed = false; const remove = button('删除留样', () => { if (!armed) { armed = true; remove.textContent = '确认删除（不可恢复）'; remove.setAttribute('aria-label', '确认删除留样 ' + (frame.filename || frame.id)); return; } mutation(() => request(experimentPath('/frames/delete'), { method: 'POST', body: JSON.stringify({ frameIds: [frame.id] }) }), '留样已删除，存储额度已回收。'); }); append(actions, button('查看采集画面', () => loadImage(experimentPath('/frames/' + idPath(frame.id)), image, '实际相机画面')), button('读取画面统计', async () => { try { const response = await request(experimentPath('/frames/' + idPath(frame.id) + '/analysis')); const observed = response.statistics; statistics.replaceChildren(); append(statistics, meta('平均亮度码值', Number(observed.meanLuma).toFixed(4)), meta('亮度变化（非噪声）', Number(observed.stdLuma).toFixed(4)), meta('近黑码值占比', Number(observed.nearBlackRatio).toFixed(4)), meta('近白码值占比', Number(observed.nearWhiteRatio).toFixed(4))); const figure = histogramFigure(observed); if (figure) statistics.appendChild(figure); card.appendChild(make('p', 'hint', '只描述当前处理后画面的码值分布，不能作为同一 RAW 对比或完整画质验收。')); } catch (error) { feedback('图像统计不可用：' + clean(error.message)); } }, false, frame.mimeType !== 'image/png'), button('按测试卡评估', async () => { try { const response = await request(experimentPath('/frames/' + idPath(frame.id) + '/target-analysis'), { method: 'POST' }); renderTargetAnalysis(card, response.analysis); } catch (error) { feedback('目标卡评估不可用：' + clean(error.message)); } }, false, frame.mimeType !== 'image/png'), remove); append(card, image, statistics, actions); cards.appendChild(card); }); node.appendChild(cards); renderTargetTrend(node); root.appendChild(node);
  }
  function sampleMetadataForm() {
    const controls = { file: input('file'), scene: input('text', '', '例如：逆光、暗光或短曝光'), width: input('number', '', '按实际采集填写'), height: input('number', '', '按实际采集填写'), bitDepth: select([['', '请选择实际位深'], [8, '8 bit'], [10, '10 bit'], [12, '12 bit'], [14, '14 bit'], [16, '16 bit']]), bayer: select([['', '请选择实际 Bayer 排列'], ['RGGB', 'RGGB'], ['GRBG', 'GRBG'], ['GBRG', 'GBRG'], ['BGGR', 'BGGR']]), packing: select([['', '请选择实际数据布局'], ['unpacked16le', '16 位小端容器'], ['mipi-raw10', 'MIPI RAW10 打包'], ['mipi-raw12', 'MIPI RAW12 打包']]), stride: input('number', '', '每行实际字节数'), blackLevel: input('number', '', '采集配置的黑电平'), whiteLevel: input('number', '', '采集配置的白电平'), exposureUs: input('number'), gain: input('number') };
    controls.file.accept = '.raw,.bin,application/octet-stream'; controls.file.required = true; controls.scene.required = true; controls.scene.maxLength = 120; ['width', 'height', 'bitDepth', 'bayer', 'packing', 'stride', 'blackLevel', 'whiteLevel'].forEach(key => { controls[key].required = true; }); controls.width.min = controls.height.min = controls.stride.min = '1'; controls.blackLevel.min = '0'; controls.whiteLevel.min = '1'; controls.exposureUs.min = '0'; controls.gain.min = '0'; controls.gain.step = 'any';
    const grid = make('div', 'grid three'); append(grid, field('Raw 文件', controls.file, true, '导入真机采集的原始文件。元数据需来自实际采集配置，不能只依据相机型号推断。当前解包仅支持下方已实现的 Bayer 布局。'), field('采集场景', controls.scene), field('宽度（像素）', controls.width), field('高度（像素）', controls.height), field('有效位深', controls.bitDepth), field('Bayer 排列', controls.bayer), field('数据布局', controls.packing), field('Stride（字节 / 行）', controls.stride), field('Black level', controls.blackLevel), field('White level', controls.whiteLevel), field('曝光时间（μs，可选）', controls.exposureUs), field('增益（可选）', controls.gain)); return { controls, grid };
  }
  function renderSamples(root) {
    const node = panel('02 · 采集与留存实际样本', '按场景采集实际输入。视频画面与 Bayer RAW 分别记录，后续处理与评估使用对应的证据。');
    if (profile()) { const capture = make('div', 'grid'); const scene = input('text', '', '例如：逆光、暗光、眩光、短曝光'); capture.appendChild(field('设备采集场景', scene)); node.appendChild(capture); const deviceActions = make('div', 'actions'); append(deviceActions, button('从设备采集 RAW', () => { if (!scene.value.trim()) { feedback('请填写本次采集场景。'); return; } mutation(() => deviceRequest('capture_raw', { scene: scene.value.trim() }), '真实 RAW 与采集元数据已归档。'); }, true, !deviceActionAllowed('capture_raw')), button('保存视频画面', () => mutation(() => deviceRequest('capture_frame', { scene: scene.value.trim() || undefined }), '实际视频画面已保存，不是 Bayer RAW。'), false, !deviceActionAllowed('capture_frame'))); node.appendChild(deviceActions); node.appendChild(make('p', 'hint', supports('capture_raw') ? 'RAW 格式、曝光和增益由实际 SDK 返回；页面不会推测 Bayer 数据。' : '当前适配器没有 Bayer RAW 采集能力。视频画面可留样，后续 RAW / ISP 实验需要支持 RAW 的相机和 SDK。')); const importDetails = make('details', 'advanced'); importDetails.appendChild(make('summary', '', '导入外部真实 RAW')); node.appendChild(importDetails); node.visionImportTarget = importDetails; }
    const form = make('form'); const { controls, grid } = sampleMetadataForm(); form.appendChild(grid); const submit = make('button', 'btn primary', '导入 Raw 样本'); submit.type = 'submit'; submit.disabled = state.busy; const actions = make('div', 'actions'); append(actions, submit, make('span', 'hint', '采集动作在板端完成，上传后保留样本和元数据。')); form.appendChild(actions);
    form.addEventListener('submit', event => { event.preventDefault(); const file = controls.file.files && controls.file.files[0]; if (!file) { feedback('请选择真实 Raw 文件。'); return; } const metadata = { filename: file.name, scene: controls.scene.value.trim(), width: Number(controls.width.value), height: Number(controls.height.value), bitDepth: Number(controls.bitDepth.value), bayer: controls.bayer.value, packing: controls.packing.value, stride: Number(controls.stride.value), blackLevel: Number(controls.blackLevel.value), whiteLevel: Number(controls.whiteLevel.value) }; if (controls.exposureUs.value) metadata.exposureUs = Number(controls.exposureUs.value); if (controls.gain.value) metadata.gain = Number(controls.gain.value); if (file.size !== metadata.stride * metadata.height) { feedback('Raw 文件大小必须等于 stride × height。请确认导入的是单帧，以及真实的行步长与高度。'); return; } const limit = state.capabilities && state.capabilities.limits && state.capabilities.limits.maxRawBytes; if (limit && file.size > limit) { feedback('Raw 文件超过本次上传上限：' + Math.round(limit / 1048576) + ' MB。'); return; } mutation(() => request(experimentPath('/samples'), { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-vision-sample': encodeURIComponent(JSON.stringify(metadata)) }, body: file }), 'Raw 样本已导入。'); }); (node.visionImportTarget || node).appendChild(form);
    const storageLimits = (state.capabilities && state.capabilities.limits) || {}; const storageUsed = Number(state.experiment.bytesStored || 0); const storageCap = Number(storageLimits.maxExperimentBytes || 0);
    node.appendChild(make('p', 'hint', '实验存储额度 已用 ' + (storageUsed / 1048576).toFixed(1) + ' MB' + (storageCap ? ' / 上限 ' + Math.round(storageCap / 1048576) + ' MB' : '') + '（含 Raw、结果图与相机帧）· 相机帧 ' + arr(state.experiment.cameraFrames).length + ' / 128。删除未被引用的留样可回收额度。'));
    root.appendChild(node); renderFrames(root);
    const samples = arr(state.experiment.samples); const gallery = panel('已导入样本', samples.length ? samples.length + ' 份 RAW 样本记录 · 点击预览检查排列与尺寸' : '上传后显示采集条件与布局预览。');
    if (!samples.length) gallery.appendChild(empty('还没有 Raw 样本', '建议覆盖逆光、暗光与细节场景。')); else { const cards = make('div', 'cards'); samples.forEach(sample => { const card = make('article', 'asset-card'); const metadata = sample.metadata || sample; append(card, make('h3', '', sampleLabel(sample)), make('p', 'hint', metadata.scene || '场景未填写')); const stats = make('div', 'stats'); append(stats, make('span', '', metadata.width + ' × ' + metadata.height), make('span', '', metadata.bitDepth + ' bit · ' + metadata.bayer), make('span', '', metadata.packing)); card.appendChild(stats); const image = make('div', 'image-wrap'); image.appendChild(make('span', 'hint', 'Raw 布局预览，不代表 ISP 输出')); card.appendChild(image); const actions = make('div', 'actions'); actions.appendChild(button('查看 Raw 预览', () => loadImage(experimentPath('/samples/' + idPath(sample.id) + '/preview.png'), image, 'Raw 布局预览：' + sampleLabel(sample)))); card.appendChild(actions); cards.appendChild(card); }); gallery.appendChild(cards); } if (samples.length || !profile() || supports('capture_raw')) root.appendChild(gallery);
  }
  async function loadImage(path, target, alt, generation = state.loadGeneration, inspection = null) {
    const requestId = (target.visionPreviewRequest || 0) + 1; target.visionPreviewRequest = requestId; target.replaceChildren(make('span', 'hint', '正在读取图像…'));
    try { const blob = await request(path, { binary: true }); if (generation !== state.loadGeneration || requestId !== target.visionPreviewRequest || !target.isConnected) return; const url = URL.createObjectURL(blob); (target.debugImage ? state.debug.objectUrls : state.objectUrls).push(url); const image = make('img'); image.src = url; image.alt = alt; image.loading = 'lazy'; if (inspection) { const crop = make('div', 'zoom-crop'); crop.style.width = inspection.roi.width * inspection.zoom + 'px'; crop.style.height = inspection.roi.height * inspection.zoom + 'px'; image.style.width = inspection.width * inspection.zoom + 'px'; image.style.height = inspection.height * inspection.zoom + 'px'; image.style.left = -inspection.roi.x * inspection.zoom + 'px'; image.style.top = -inspection.roi.y * inspection.zoom + 'px'; crop.appendChild(image); target.classList.add('zoom-preview'); target.replaceChildren(crop); } else target.replaceChildren(image); }
    catch (error) { if (generation !== state.loadGeneration || requestId !== target.visionPreviewRequest || !target.isConnected) return; target.replaceChildren(make('span', 'hint', '预览不可用：' + clean(error.message))); }
  }
  function ruleEditor(rules) {
    const wrap = make('div'); const heading = make('div', 'rule-row rule-head'); ['参数路径', '显示名称', '最小值', '最大值', '步长（可选）', ''].forEach(text => heading.appendChild(make('span', '', text))); wrap.appendChild(heading); const rows = make('div'); wrap.appendChild(rows);
    function add(rule = {}) { const row = make('div', 'rule-row'); const path = input('text', rule.path || '', '/module/value'); const label = input('text', rule.label || '', '参数名称'); const min = input('number', rule.min == null ? '' : rule.min); const max = input('number', rule.max == null ? '' : rule.max); const step = input('number', rule.step == null ? '' : rule.step); step.min = '0'; step.step = min.step = max.step = 'any'; path.required = label.required = min.required = max.required = true; [[path, '参数路径'], [label, '参数显示名称'], [min, '参数最小值'], [max, '参数最大值'], [step, '参数步长（可选）']].forEach(item => item[0].setAttribute('aria-label', item[1])); const remove = button('×', () => row.remove()); remove.className = 'btn small'; remove.setAttribute('aria-label', '删除参数规则'); append(row, path, label, min, max, step, remove); row.visionControls = { path, label, min, max, step }; rows.appendChild(row); }
    arr(rules).forEach(add); const actions = make('div', 'actions'); actions.appendChild(button('＋ 添加允许调节的参数', () => add())); wrap.appendChild(actions);
    return { node: wrap, read: () => Array.from(rows.children).map(row => ({ path: row.visionControls.path.value.trim(), label: row.visionControls.label.value.trim(), min: Number(row.visionControls.min.value), max: Number(row.visionControls.max.value), ...(row.visionControls.step.value ? { step: Number(row.visionControls.step.value) } : {}) })) };
  }
  function renderTuning(root) {
    renderEffectLibrary(root); renderCalibrationTools(root);
    const baseline = state.experiment.baseline;
    const node = panel('03 · 基础配置与参数候选', '保存实际设备或 SDK 的基础配置，在设备支持的参数范围内生成候选，再应用并评估。');
    const form = make('form'); const file = input('file'); file.accept = '.json,application/json'; form.appendChild(field(baseline ? '替换基础 tuning（JSON）' : '导入基础 tuning（JSON）', file, true, '使用主办方提供或项目已验证的配置。导入不会在板端应用。'));
    if (baseline) { const summary = make('div', 'notice'); append(summary, make('strong', '', '基础 tuning 已保存'), make('div', '', '保存时间：' + (date(baseline.createdAt) || '未记录') + ' · 配置哈希：' + clean(baseline.hash).slice(0, 12)), make('div', '', '这是已保存版本，不代表设备当前参数。' + arr(baseline.rules).length + ' 项参数允许调节；更新基线后，旧候选不用于当前交付。')); form.appendChild(summary); }
    const advanced = make('details', 'advanced'); advanced.appendChild(make('summary', '', '高级设置 · 配置内容与参数范围')); const body = make('div', 'advanced-body'); const text = make('textarea', 'code-input'); text.value = baseline ? JSON.stringify(baseline.tuning || baseline.config, null, 2) : ''; text.placeholder = '也可以在此粘贴实际 tuning JSON'; append(body, field('配置 JSON', text, true), make('p', 'hint', '只允许 AI 修改下面列出的数值路径。范围与步长由设备或 SDK 的实际参数定义确定。')); const rules = ruleEditor(baseline && baseline.rules); body.appendChild(rules.node); advanced.appendChild(body); form.appendChild(advanced);
    const actions = make('div', 'actions'); const submit = make('button', 'btn', baseline ? '保存基础配置与范围' : '保存基础配置'); submit.type = 'submit'; submit.disabled = state.busy; actions.appendChild(submit); form.appendChild(actions);
    file.addEventListener('change', async () => { const chosen = file.files && file.files[0]; if (!chosen) return; try { text.value = JSON.stringify(JSON.parse(await chosen.text()), null, 2); advanced.open = true; } catch (error) { feedback('无法读取 tuning JSON：' + clean(error.message)); } });
    form.addEventListener('submit', event => { event.preventDefault(); let config; try { config = JSON.parse(text.value); } catch (error) { feedback('请导入有效的 tuning JSON：' + clean(error.message)); advanced.open = true; return; } const allowed = rules.read(); if (!allowed.length) { feedback('请在高级设置中登记允许调节的参数路径和范围。'); advanced.open = true; return; } mutation(() => request(experimentPath('/baseline'), { method: 'POST', body: JSON.stringify({ config, rules: allowed }) }), '基础 tuning 与参数范围已保存。'); }); node.appendChild(form); root.appendChild(node);
    const generate = panel('描述本轮期望效果', 'AI 根据保存样本的统计、基础配置和目标提出范围内的参数变化。UVC 使用处理后画面统计，RAW 使用 Bayer 输入统计；均需实际应用和人工评价。'); const goal = make('textarea'); goal.value = state.experiment.goal || ''; goal.maxLength = 2000; generate.appendChild(field('期望效果', goal, true)); const chartFrames = arr(state.experiment.cameraFrames).filter(frame => frame.mimeType === 'image/png'); const chartSelect = select([['', '不使用目标卡'], ...chartFrames.map(frame => [frame.id, (frame.scene || frame.filename || '相机帧') + ' · ' + date(frame.createdAt || frame.capturedAt)])]); generate.appendChild(field('目标卡评估帧（可选）', chartSelect, false, '满幅拍摄的 d-obs 目标卡 v1 PNG（制作与照明要求见协议文档）。提供后 AI 可参考服务端计算的逐色块 ΔE 与白平衡偏移定向提参；不提供则与现状一致。')); const modelConfigured = !state.capabilities || state.capabilities.modelEnabled !== false; const rawCount = arr(state.experiment.samples).length; const frameCount = arr(state.experiment.cameraFrames).filter(frame => baseline && frame.mimeType === 'image/png' && frame.tuningHash === baseline.hash).length; const sampleCount = rawCount || Math.min(frameCount, 16); const available = Boolean(baseline && sampleCount && sampleCount <= 16 && modelConfigured); const generateActions = make('div', 'actions'); const create = button('生成 AI 参数候选', () => mutation(() => request(experimentPath('/candidates'), { method: 'POST', body: JSON.stringify({ goal: goal.value.trim(), ...(chartSelect.value ? { targetAnalysisFrameId: chartSelect.value } : {}) }) }), '候选已生成，请在实际设备或 ISP 中应用并验证效果。'), true, !available); append(generateActions, create, make('span', 'hint', available ? '生成过程中请等待模型返回；结果不会自动应用到设备。' : !modelConfigured ? '模型网关尚未启用，请先完成服务端模型配置。' : sampleCount > 16 ? '当前模型一次最多分析 16 张样本，请使用较小的实验样本集。' : '先保存真实 Raw，或保存与当前基础参数版本匹配的视频画面。')); generate.appendChild(generateActions); root.appendChild(generate);
    const candidates = arr(state.experiment.candidates); const gallery = panel('参数候选', candidates.length ? candidates.length + ' 份候选 · 真实效果请前往评估步骤记录' : '每份候选保留基线、样本与修改理由。');
    if (!candidates.length) gallery.appendChild(empty('还没有参数候选', '导入样本与基础配置后生成第一份候选。')); else { const cards = make('div', 'cards'); candidates.forEach(candidate => cards.appendChild(candidateCard(candidate))); gallery.appendChild(cards); } root.appendChild(gallery);
  }
  function candidateCurrent(candidate) { const baseline = state.experiment.baseline; return !baseline || !candidate.baselineHash || candidate.baselineHash === baseline.hash; }
  async function readJsonFile(file, limit) {
    if (!file || !Number.isFinite(file.size) || file.size <= 0 || file.size > limit) throw new Error('请选择实际 JSON 文件，且大小不超过 ' + limit / 1048576 + ' MiB。');
    const parsed = JSON.parse(await file.text()); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('文件必须是 JSON 对象，不能包含命令或本机文件路径。'); return parsed;
  }
  async function digestBytes(bytes) { if (!globalThis.crypto || !crypto.subtle) throw new Error('当前浏览器无法校验文件哈希，请使用 HTTPS 或本机安全连接。'); return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map(value => value.toString(16).padStart(2, '0')).join(''); }
  function saveLocalBlob(blob, filename) { const url = URL.createObjectURL(blob); const link = make('a'); link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
  function saveJsonCopy(value, filename) { saveLocalBlob(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }), filename); }
  function renderEffectLibrary(root) {
    const node = panel('SDK 效果库与原始参数', '已保存基线不是实时读数，启动相机也不会更新它。每轮写入前读取 SDK 参数并保存本轮原始基线，记下版本供恢复。实际读回仅覆盖 SDK 已公开的模块；完整效果库另行导出保存。'); node.id = 'effectLibraryTools';
    const identity = cameraAdmission().identity; const canRestore = Boolean(state.experiment.baseline && supports('restore_tuning')); const unconfirmed = state.engineering.readiness && state.engineering.readiness.recovery.status === 'unconfirmed' || state.debug.run && state.debug.run.restorationError;
    const actions = make('div', 'actions'); append(actions,
      button('读取 SDK 参数并保存基线', () => mutation(() => deviceRequest('tuning_get'), '公开 SDK 模块已实际读回并保存基线；硬件资格和画质仍需核对。'), false, !identity || !deviceActionAllowed('tuning_get')),
      button('导出当前 SDK 效果库', () => mutation(async () => { const response = await deviceRequest('tuning_export'); const artifact = response.artifact; if (!artifact || artifact.mimeType !== 'application/json' || typeof artifact.contentBase64 !== 'string' || artifact.contentBase64.length > 24 * 1048576) throw new Error('设备未返回有界 SDK 效果库文件。'); const bytes = Uint8Array.from(atob(artifact.contentBase64), char => char.charCodeAt(0)); if (!bytes.length || bytes.length > 16 * 1048576 || await digestBytes(bytes) !== artifact.sha256) throw new Error('SDK 效果库文件哈希不匹配，未下载。'); saveLocalBlob(new Blob([bytes], { type: artifact.mimeType }), artifact.filename || 'sdk-effect-library.json'); }, 'SDK 效果库实际字节已校验并下载；请保留原始版本用于恢复。'), false, !identity || !deviceActionAllowed('tuning_export')));
    node.appendChild(actions);
    if (!profile() || !['tuning_get', 'tuning_load', 'tuning_export'].some(supports)) node.appendChild(make('p', 'notice', '当前设备未提供原生 SDK 效果库接口。UVC 控制配置不能作为完整 ISP tuning 文件；仍可在下方保存基础数值配置。'));
    const detail = make('details', 'advanced'); detail.appendChild(make('summary', '', '加载已准备的 SDK 效果库')); const form = make('form'); const file = input('file'); file.accept = '.json,application/json'; const confirm = input('checkbox'); append(form, field('匹配当前 Sensor 与模式的效果库文件', file, true), field('已保存原始效果库，并核对相机、SDK 和模式', confirm, true));
    form.appendChild(make('p', 'hint', '此操作会写设备。先读取并保存可恢复基线、导出原始效果库；加载回执不代表所有私有模块或画质已验收。最大 16 MiB。'));
    const load = make('button', 'btn', '加载 SDK 效果库并回读'); load.type = 'submit'; load.disabled = !identity || !deviceActionAllowed('tuning_load') || !canRestore || Boolean(unconfirmed) || state.busy; form.appendChild(load);
    form.addEventListener('submit', event => { event.preventDefault(); if (load.disabled || !confirm.checked) { feedback('先保存可恢复的原始版本并确认设备与 SDK 条件；恢复未确认时不能继续加载。'); return; } const chosen = file.files && file.files[0]; mutation(async () => { await readJsonFile(chosen, 16 * 1048576); const bytes = new Uint8Array(await chosen.arrayBuffer()); let binary = ''; for (let index = 0; index < bytes.length; index += 8192) binary += String.fromCharCode(...bytes.subarray(index, index + 8192)); await deviceRequest('tuning_load', { contentBase64: btoa(binary), sha256: await digestBytes(bytes) }); }, 'SDK 加载与公开模块独立回读已记录；请重新采图并验收效果。'); }); detail.appendChild(form); node.appendChild(detail); renderDeviceHistory(node); root.appendChild(node);
  }
  function calibrationRoute(suffix) { return experimentPath('/calibration' + suffix); }
  function calibrationConfigured() { return arr(state.capabilities && state.capabilities.atomicOperations).some(operation => /POST .*\/experiments\/:id\/calibration\/tasks$/.test(operation)); }
  function calibrationMapping(operation) { return state.engineering.readiness && state.engineering.readiness.calibrationMapping && state.engineering.readiness.calibrationMapping[operation] || { status: 'unknown' }; }
  function calibrationMappingText(mapping, operation) {
    const label = clean(operation).toUpperCase();
    if (mapping.status === 'declared') return '最近设备探测已声明 ' + label + ' 绑定；' + (mapping.preparation ? '应用时先切换 DPCC 为工厂 AUTO，再关闭 GE 和 DPCC；完整原始版本用于恢复。' : '') + (operation === 'ccm' ? '需核对手动模式和固定 WB/LSC 条件，编码后检查系数误差与灰阶；系数缓存不代表已生效。' : operation === 'awb' ? '相对增益若需以共同倍率编码，亮度也会变化；应用后检查曝光与截断。' : '') + '实际 SDK 应用和画质仍待验证。';
    if (mapping.reason === 'saved_sdk_binding_missing') return '最近设备探测未配置 ' + label + ' 绑定；设备侧补齐匹配映射后重新探测。离线计算仍可继续。';
    if (mapping.reason === 'native_sdk_runtime_unavailable') return '最近设备探测显示原生 SDK 不可用；请修复板端服务后重新探测。';
    if (mapping.status === 'unavailable') return '当前相机没有匹配的 ' + label + ' 应用接口；离线计算仍可继续。';
    return '尚无有效的 ' + label + ' 板端绑定探测记录；先探测标定映射，核对本次设备与 SDK。';
  }
  async function refreshCalibration(render = true) {
    const experimentId = state.experiment.id; const engineering = state.engineering; engineering.engines = null; engineering.calibrationEngineError = ''; engineering.calibrationLoading = true; if (render) renderWorkspace();
    try { const responses = await Promise.all([request(calibrationRoute('/tasks')), request(calibrationRoute('/assets')), request(calibrationRoute('/engines')).catch(error => ({ error: clean(error.message) }))]); if (state.experiment.id !== experimentId || state.engineering !== engineering) return; if (!Array.isArray(responses[0].tasks) || !Array.isArray(responses[1].assets)) throw new Error('标定记录未返回有效列表'); state.engineering.tasks = responses[0].tasks; state.engineering.assets = responses[1].assets; state.engineering.engines = responses[2] && Array.isArray(responses[2].engines) ? responses[2].engines : null; state.engineering.calibrationEngineError = state.engineering.engines ? '' : responses[2].error || '引擎列表未返回有效数据'; state.engineering.calibrationError = ''; }
    catch (error) { if (state.experiment.id !== experimentId || state.engineering !== engineering) return; state.engineering.tasks = null; state.engineering.calibrationError = clean(error.message); }
    finally { if (state.experiment.id === experimentId && state.engineering === engineering) { state.engineering.calibrationLoading = false; if (render) renderWorkspace(); } }
  }
  function renderCalibrationTools(root) {
    const node = panel('离线标定 · 真实材料与任务', 'BLC / LSC / AWB / CCM / Gamma / NP / CA 使用已有 RAW、记录的线性色卡测量或参考曲线。CPU 计算完成只代表得到 SDK 中性数值；其中 Gamma/NP/CA 暂无上板绑定，全部上板和画质仍未验证。'); node.id = 'calibrationTools';
    const available = calibrationConfigured(); const actions = make('div', 'actions'); actions.appendChild(button(state.engineering.calibrationLoading ? '正在读取标定记录…' : '读取标定任务与测量资产', () => refreshCalibration(), false, !available || state.engineering.calibrationLoading)); actions.appendChild(button('探测板端标定映射', () => mutation(() => deviceRequest('probe'), '设备探测记录已更新；绑定声明、SDK 应用和画质验收分别核对。'), false, !cameraAdmission().identity || !deviceActionAllowed('probe') || state.busy)); node.appendChild(actions);
    if (!available) node.appendChild(make('p', 'notice', '当前服务未声明离线标定接口；请核对执行服务版本与算法依赖。'));
    if (state.engineering.calibrationError) node.appendChild(make('p', 'notice bad', '标定记录读取失败：' + state.engineering.calibrationError + '。任务状态尚未确认。'));
    if (state.engineering.calibrationEngineError) node.appendChild(make('p', 'notice bad', '计算引擎检查失败：' + state.engineering.calibrationEngineError + '。请重新检查；不会替换已选引擎。'));
    const draft = state.engineering.calibrationDraft ||= { operation: 'blc', engine: 'numpy', taskFile: null };
    const preparation = make('details', 'advanced'); preparation.open = state.engineering.section === 'calibrationTools'; preparation.appendChild(make('summary', '', '准备标定输入并创建任务')); const operation = select([['blc', 'BLC · 遮光暗场'], ['lsc', 'LSC · 均匀平场'], ['awb', 'AWB · 多光源灰卡'], ['ccm', 'CCM · 线性色卡测量'], ['gamma', 'Gamma · 参考曲线与色调'], ['noise', 'NP · 暗场与两档平场噪声'], ['ca', 'CA · 点阵图色差']], draft.operation); const conditions = make('p', 'notice');
    const requirements = { blc: '实际遮光暗场：至少 3 帧，记录已遮光、曝光、模拟增益与 Sensor 模式，检查漏光与漂移。', lsc: '均匀平场：至少 3 帧，四通道黑电平、网格、实际曝光与增益，并提供独立照度计网格测量；普通白墙照片不能代替均匀照明证据。', awb: '至少两组记录光源的灰卡 RAW：逐帧注明光源 ID、色温和灰卡 ROI，并提供四通道黑电平；不能从照片推测色温或采集条件。', ccm: '先导入真实线性色卡测量资产：原图 ID、ROI、线性 RGB、参考编码、D65 白点、记录光源，并明确训练 / 留出色块；普通 JPEG 均值不是线性色卡测量。', gamma: '无需 RAW：由参考传递曲线 sRGB / Rec.709 / linear / custom 与可选 PCHIP 色调控制点生成 12 位 LUT（65/129/257 节点）；这是风格与编码选择，不是唯一物理答案。任务文件 inputs 必须为空数组。', noise: '暗场至少 3 帧（遮光）+ 平场至少 6 帧且曝光/增益恰为两档（每档 ≥2 帧）：按帧间方差拟合 variance = floor² + gain·signal，输出四通道噪声底与转换增益；被处理过的 UVC 画面不适用。', ca: '点阵图线性 RAW 1–8 帧：在 Gr/Gb/R/B 平面做亚像素质心，拟合 R/B 相对绿色的多项式偏移模型；需覆盖视场且对焦清晰，饱和与离焦不被软件验证。' };
    const engineLabels = [['numpy', 'NumPy · 现有算法'], ['ispstudio', 'ISPStudio · 源码标定算法'], ['ispcal-lsc', '李乔龙 · 镜头阴影校正']];
    const engine = select(engineLabels, draft.engine);
    const engineStatus = make('p', 'hint');
    const mappingInfo = make('p', 'hint');
    append(preparation, engineStatus, mappingInfo);
    const engines = arr(state.engineering.engines);
    const engineFor = id => engines.find(item => item.id === id);
    const canCompute = id => id === 'numpy' || (engineFor(id)?.available === true && (id === 'ispcal-lsc' ? operation.value === 'lsc' : id === 'ispstudio' ? !['noise', 'ca'].includes(operation.value) : true));
    const form = make('form');
    const file = input('file'); file.accept = '.json,application/json';
    append(form, field('标定类型', operation), field('计算引擎', engine), conditions,
      field('已记录采集条件的任务输入文件', file, true, 'JSON 只包含 inputs 与可选 options，引用本实验 sampleId 或测量 artifactId；采集条件与来源必须来自实际记录，不在页面自动补造。最大 1 MiB。'));
    const selectedFile = make('p', 'hint');
    const showSelectedFile = () => { selectedFile.textContent = draft.taskFile ? '已选择：' + clean(draft.taskFile.name) + '（仅保留在当前实验页面）' : '尚未选择任务文件。'; }; showSelectedFile();
    file.addEventListener('change', () => { draft.taskFile = file.files && file.files[0] || null; showSelectedFile(); }); form.appendChild(selectedFile);
    const submit = make('button', 'btn', '创建离线标定任务'); submit.type = 'submit';
    const updatePreparation = () => {
      mappingInfo.textContent = calibrationMappingText(calibrationMapping(operation.value), operation.value);
      const selected = engine.value;
      const status = engineFor(selected);
      Array.from(engine.children).forEach(option => { option.disabled = !canCompute(option.value); });
      conditions.textContent = requirements[operation.value] + (selected === 'ispstudio' ? (['noise', 'ca'].includes(operation.value) ? ' ISPStudio 适配器只覆盖 BLC/LSC/CCM/AWB/Gamma；NP 与 CA 请用 NumPy 引擎。' : ' ISPStudio：LSC 网格至少 6×6；CCM 至少 18 个彩色训练块及独立留出块。') :
        selected === 'ispcal-lsc' ? ' 李乔龙的工具只计算 LSC，网格至少 6×6。计算完成后还需核对 X5 的下发配置。' : '');
      const ispcal = engineFor('ispcal-lsc');
      const availableIspstudio = engineFor('ispstudio');
      engineStatus.textContent = selected === 'ispcal-lsc' && operation.value !== 'lsc' ? '请将标定类型切到 LSC，或选择其他计算引擎。' :
        selected !== 'numpy' && !status?.available ? (state.engineering.engines === null ? '请先读取标定任务，检查计算引擎。' : '所选计算引擎未就绪，请检查相机服务配置。') :
        status?.sourceCommit ? '已就绪 · 源码提交 ' + clean(status.sourceCommit) :
        status?.sourceSha256 ? 'ISPStudio 已就绪 · 源码 ' + clean(status.sourceSha256) :
        operation.value === 'lsc' && !ispcal?.available && state.engineering.engines !== null ? '李乔龙的计算引擎未就绪，请检查相机服务配置。' :
        availableIspstudio?.available ? 'ISPStudio 已就绪 · 源码 ' + clean(availableIspstudio.sourceSha256) : '';
      submit.disabled = !available || state.busy || state.engineering.calibrationLoading || !canCompute(selected);
    };
    engine.addEventListener('change', () => { draft.engine = engine.value; updatePreparation(); });
    operation.addEventListener('change', () => { draft.operation = operation.value; updatePreparation(); });
    updatePreparation();
    form.addEventListener('submit', event => { event.preventDefault(); if (submit.disabled) return; const chosen = file.files && file.files[0] || draft.taskFile; draft.taskFile = chosen; const route = calibrationRoute('/tasks'); const requestedOperation = operation.value; const requestedEngine = engine.value; mutation(async () => { const input = await readJsonFile(chosen, 1048576); if (Object.keys(input).some(key => !['inputs', 'options'].includes(key)) || !Array.isArray(input.inputs) || (requestedOperation === 'gamma' ? input.inputs.length !== 0 : !input.inputs.length) || input.inputs.length > 32 || input.inputs.some(item => !item || typeof item !== 'object' || Object.keys(item).some(key => !['sampleId', 'artifactId', 'capture'].includes(key)) || Boolean(item.sampleId) === Boolean(item.artifactId))) throw new Error('任务文件仅接受 1–32 份已有 sampleId / artifactId 及明确采集条件，不接受命令或文件路径。'); await request(route, { method: 'POST', body: JSON.stringify({ operation: requestedOperation, engine: requestedEngine, ...input }) }); draft.taskFile = null; await refreshCalibration(false); }, '离线任务已保存，尚未计算或写设备。'); }); form.appendChild(submit); preparation.appendChild(form);
    const materials = make('details', 'advanced'); materials.appendChild(make('summary', '', '本实验可引用的样本与测量 ID')); arr(state.experiment.samples).forEach(sample => materials.appendChild(make('p', 'hint', sampleLabel(sample) + ' · sampleId: ' + sample.id))); arr(state.engineering.assets).forEach(asset => materials.appendChild(make('p', 'hint', '色卡测量 artifactId: ' + asset.id + ' · 仅记录来源，质量未验收'))); preparation.appendChild(materials);
    const measurement = make('details', 'advanced'); measurement.appendChild(make('summary', '', '导入 CCM 线性色卡测量')); const assetForm = make('form'); const assetFile = input('file'); assetFile.accept = '.json,application/json'; assetForm.appendChild(field('记录的 measurement JSON 文件', assetFile, true, '包含 {measurement: ...}，原图与 ROI 必须属于当前实验；不得上传路径、凭据或伪造采集记录。')); const importAsset = make('button', 'btn', '保存线性色卡测量'); importAsset.type = 'submit'; importAsset.disabled = !available || state.busy; assetForm.appendChild(importAsset); assetForm.addEventListener('submit', event => { event.preventDefault(); if (importAsset.disabled) return; mutation(async () => { const input = await readJsonFile(assetFile.files && assetFile.files[0], 1048576); if (Object.keys(input).length !== 1 || !input.measurement) throw new Error('测量文件只能包含实际 measurement 记录。'); await request(calibrationRoute('/assets'), { method: 'POST', body: JSON.stringify(input) }); await refreshCalibration(false); }, '测量资产已归档，输入与光源真实性仍需工程师核对。'); }); measurement.appendChild(assetForm); preparation.appendChild(measurement); node.appendChild(preparation);
    const statuses = { queued: '待显式计算 · 不会自动排队运行', running: '正在计算', completed: '已计算 · 未上板 / 未验收', failed: '计算失败', interrupted: '执行中断 · 未自动续跑' };
    if (state.engineering.tasks === null) node.appendChild(make('p', 'hint', '任务记录尚未读取；不能视为没有失败或已有标定结果。'));
    arr(state.engineering.tasks).slice().reverse().forEach(task => { const card = make('article', 'asset-card'); append(card, make('h3', '', clean(task.operation).toUpperCase() + ' · ' + (statuses[task.status] || '状态未确认')), make('p', task.error ? 'notice bad' : 'hint', task.error ? operatorError(task.error) : '引擎 ' + (task.engine || 'numpy') + ' · 输入 ' + arr(task.inputs).length + ' 份 · ' + date(task.updatedAt || task.createdAt))); if (arr(task.inputs).some(item => item.source === 'synthetic-fixture' || item.capture && item.capture.source === 'synthetic-fixture')) card.appendChild(make('p', 'notice', '包含合成 fixture 采集条件，仅用于算法联调，不能作为真实相机标定或上板证据。')); const tools = make('div', 'actions'); tools.appendChild(button('执行离线计算', () => mutation(async () => { try { await request(calibrationRoute('/tasks/' + idPath(task.id) + '/run'), { method: 'POST', body: '{}' }); } finally { await refreshCalibration(false); } }, '离线计算回执已保存；结果不是厂商完整效果库，硬件与画质尚未验证。'), false, state.busy || task.status === 'running'));
      const mapping = calibrationMapping(task.operation); card.appendChild(make('p', 'hint', calibrationMappingText(mapping, task.operation))); const completed = task.status === 'completed'; append(tools, button('下载标定结果 JSON', async () => { try { const response = await request(calibrationRoute('/tasks/' + idPath(task.id) + '/result')); if (!response.result || response.result.status !== 'computed' || response.result.format !== 'sdk-neutral-calibration-values-v1') throw new Error('标定结果未返回有效计算回执，不能导出为成功结果。'); saveJsonCopy(response.result, 'calibration-' + task.operation + '-result.json'); feedback('已下载 SDK 中性结果的 JSON 副本；原结果文件哈希在任务记录中，不能作为已验收 ISP 效果库。', true); } catch (error) { feedback(clean(error.message)); } }, false, !completed), button('查看 SDK 应用前提', async () => { try { const response = await request(calibrationRoute('/tasks/' + idPath(task.id) + '/apply-plan')); plan.replaceChildren(make('p', 'notice', calibrationMappingText(response.plan.runtimeMapping || { status: response.plan.mappingAvailability === 'configured-adapter' ? 'unknown' : 'unavailable' }, task.operation) + ' 规划不会写设备。'), make('p', 'hint', '应用前保存完整原始版本，核对通道顺序、单位、范围与私有模块；应用后独立回读并用留出实拍验收画质。')); } catch (error) { feedback(clean(error.message)); } }, false, !completed)); const plan = make('div'); const illuminant = input('text', '', 'AWB 填任务记录中的光源 ID'); if (task.operation === 'awb') card.appendChild(field('应用的记录光源 ID', illuminant));
      tools.appendChild(button('应用标定并核对 SDK 回读', () => { if (task.operation === 'awb' && !/^[A-Za-z0-9_-]{1,128}$/.test(illuminant.value)) { feedback('请明确选择任务中记录的 AWB 光源 ID。'); return; } mutation(() => deviceRequest('calibration_apply', { taskId: task.id, ...(task.operation === 'awb' ? { options: { illuminantId: illuminant.value } } : {}) }), '标定映射与公开 SDK 模块回读已记录；请重新采图，硬件资格和画质尚未验收。'); }, false, !completed || mapping.status === 'unavailable' || !cameraAdmission().identity || !deviceActionAllowed('calibration_apply') || !deviceActionAllowed('restore_tuning') || !state.experiment.baseline || Boolean(state.debug.run && state.debug.run.restorationError) || Boolean(state.engineering.readiness && state.engineering.readiness.recovery.status === 'unconfirmed'))); append(card, tools, plan); node.appendChild(card); }); root.appendChild(node);
  }
  function candidateApplied(candidate) { const run = arr(state.experiment.deviceRuns).slice().reverse().find(item => ['apply_tuning', 'restore_tuning', 'controls_set'].includes(item.operation)); const result = run && run.evidence && run.evidence.result; return Boolean(run && run.status === 'completed' && result && result.appliedHash === candidate.hash && result.readbackHash === candidate.hash); }
  function candidateCard(candidate) {
    const selected = state.experiment.selectedCandidateId === candidate.id; const current = candidateCurrent(candidate); const card = make('article', 'asset-card' + (selected ? ' selected' : '')); const head = make('div', 'asset-head'); append(head, make('h3', '', candidateLabel(candidate)), make('span', 'pill', selected ? '已选择' : current ? '待验证候选' : '基线已更新')); card.appendChild(head); card.appendChild(make('p', 'candidate-summary', candidate.summary || candidate.rationale || candidate.goal || '查看参数变化，并在真实 ISP 上验证。'));
    const baseline = arr(state.experiment.baselineHistory).find(item => item.hash === candidate.baselineHash) || state.experiment.baseline;
    const changes = arr(candidate.patches); if (changes.length) { const list = make('ul', 'change-list'); changes.forEach(change => { const li = make('li'); let before = baseline && baseline.tuning; clean(change.path).slice(1).split('/').forEach(key => { before = before && before[key.replace(/~1/g, '/').replace(/~0/g, '~')]; }); const rule = baseline && arr(baseline.rules).find(item => item.path === change.path); append(li, make('b', '', (rule && rule.label) || change.path || '参数变化'), make('span', '', '  ' + clean(before) + ' → ' + clean(change.value))); if (change.reason) li.appendChild(make('div', 'hint', change.reason)); list.appendChild(li); }); card.appendChild(list); }
    card.appendChild(make('p', 'hint', (candidate.source === 'model' ? 'AI 生成' + (candidate.model ? ' · ' + candidate.model : '') : candidate.source === 'diagnostic' ? '诊断桩（不代表 AI 运行）' + (candidate.diagnosticSource ? ' · ' + candidate.diagnosticSource : '') : '人工录入') + (candidate.hash ? ' · 版本 ' + candidate.hash.slice(0, 12) : '')));
    if (candidate.source === 'diagnostic') card.appendChild(make('p', 'notice', '此参数仅供硬件接口连通性诊断，不可用于 AI 调试结论或最终交付。'));
    card.appendChild(make('p', 'hint', (candidateApplied(candidate) ? '参数应用与回读一致，完整画质待验收。' : '候选未经平台上板确认。') + (current ? '' : ' 此候选不对应当前基础配置。'))); const actions = make('div', 'actions'); if (profile()) { append(actions, button('应用候选并回读', () => mutation(() => deviceRequest('apply_tuning', { candidateId: candidate.id }), '候选参数已应用并回读匹配，画质仍需评价。'), true, !current || !deviceActionAllowed('apply_tuning')), button('采集候选效果', () => mutation(() => deviceRequest('capture_frame', { candidateId: candidate.id }), '当前候选的实际相机画面已留样。'), false, !current || !deviceActionAllowed('capture_frame') || !candidateApplied(candidate))); } actions.appendChild(button('下载候选 tuning', () => download(experimentPath('/tuning') + '?candidateId=' + idPath(candidate.id), 'candidate_tuning.json'))); card.appendChild(actions); return card;
  }
  function renderOutputProcessing(root) {
    const samples = arr(state.experiment.samples); const candidates = arr(state.experiment.candidates);
    const node = panel('04 · 获取真实输出', 'RAW 使用匹配的 ISP SDK 处理；UVC 在应用参数后重新采集实际画面。');
    if (profile()) {
      const grid = make('div', 'grid'); const sample = select(samples.map(item => [item.id, sampleLabel(item)])); const candidate = select([['', '当前基础 tuning'], ...candidates.map(item => [item.id, candidateLabel(item)])]); append(grid, field('待处理 RAW', sample), field('SDK 处理使用的参数', candidate)); node.appendChild(grid);
      const actions = make('div', 'actions'); append(actions, button('在 SDK 中处理 RAW', () => { const body = { sampleId: sample.value }; if (candidate.value) body.candidateId = candidate.value; mutation(() => deviceRequest('process_raw', body), '实际 ISP 输出已归档。'); }, true, !deviceActionAllowed('process_raw') || !samples.length || !state.experiment.baseline), button('采集当前视频画面', () => mutation(() => deviceRequest('capture_frame'), '实际视频画面已归档，不是同一 RAW 的 ISP 输出。'), false, !deviceActionAllowed('capture_frame'))); node.appendChild(actions);
      if (!supports('process_raw')) { grid.hidden = true; actions.children[0].hidden = true; node.appendChild(make('p', 'hint', '当前设备支持视频画面采集。RAW 离线 ISP 处理需要对应的相机和 SDK。')); }
    }
    const form = make('form'); const sample = select(samples.map(item => [item.id, sampleLabel(item)])); const candidate = select([['', '基础 tuning 输出'], ...candidates.map(item => [item.id, candidateLabel(item)])]); const file = input('file'); file.accept = 'image/png,image/jpeg'; const grid = make('div', 'grid'); append(grid, field('关联 Raw 样本', sample), field('使用的参数', candidate), field('真实 ISP 结果图', file, true, '图像尺寸须与关联 Raw 相同。上传表示保存外部运行结果，平台尚未确认其板端运行。')); form.appendChild(grid);
    const submit = make('button', 'btn', '上传结果图'); submit.type = 'submit'; submit.disabled = !samples.length || state.busy; const actions = make('div', 'actions'); append(actions, submit, make('span', 'hint', samples.length ? '先保存基线，再保存同一 Raw 的候选输出。' : '导入外部 ISP 输出前须保存对应 RAW。')); form.appendChild(actions);
    form.addEventListener('submit', event => { event.preventDefault(); const chosen = file.files && file.files[0]; if (!chosen) { feedback('请选择实际 ISP 输出的 PNG 或 JPEG 图像。'); return; } const metadata = { sampleId: sample.value, filename: chosen.name }; if (candidate.value) metadata.candidateId = candidate.value; mutation(() => request(experimentPath('/results'), { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-vision-result': encodeURIComponent(JSON.stringify(metadata)) }, body: chosen }), 'ISP 输出已归档，可开始评价。'); });
    if (profile()) { const detail = make('details', 'advanced'); detail.appendChild(make('summary', '', '导入外部真实 ISP 输出')); detail.appendChild(form); node.appendChild(detail); } else node.appendChild(form); root.appendChild(node);
  }
  function pairEligibility(left, right) {
    if (!left || !right) return '请选择两张真实结果图。';
    if (left.id === right.id) return '左右选择了同一张图，请选择两个不同的结果图。';
    if (left.isCameraFrame || right.isCameraFrame) return '独立视频采集帧：输入和场景可能变化。可以人工观察，不能作为同一 RAW 的客观参数对比。';
    if (left.sampleId !== right.sampleId) return '当前两张图来自不同 Raw 样本，无法用于同一场景的参数效果对比。';
    if (left.candidateId || !right.candidateId) return '客观对比需要左侧为基础配置输出，右侧为候选输出。';
    const candidate = arr(state.experiment.candidates).find(item => item.id === right.candidateId); if (!candidate || left.tuningHash !== candidate.baselineHash || right.tuningHash !== candidate.hash) return '图像参数版本与候选基线不匹配，不能保存客观对比。';
    if (left.mimeType !== 'image/png' || right.mimeType !== 'image/png') return '客观统计只支持 8-bit 非交错 PNG；JPEG 仍可进行人工评价。'; return '';
  }
  function renderMetricRecord(record) {
    const node = make('article', 'asset-card'); const metrics = record.metrics || {}; append(node, make('h3', '', '客观观察 · ' + date(record.createdAt)), make('p', 'hint', clean(record.baselineImageId) + ' → ' + clean(record.candidateImageId)));
    const roi = metrics.baseline && metrics.baseline.roi; if (roi) node.appendChild(make('p', 'hint', 'ROI：(' + roi.x + ', ' + roi.y + ') · ' + roi.width + ' × ' + roi.height + ' · 样本像素 ' + clean(metrics.baseline.sampledPixels)));
    const rows = [['meanLuma', '平均亮度码值'], ['stdLuma', '亮度变化（非噪声）'], ['nearBlackRatio', '近黑码值占比'], ['nearWhiteRatio', '近白码值占比']]; const table = make('table', 'metrics-table'); const heading = make('tr'); ['观察项', '基础', '候选', '变化'].forEach(value => heading.appendChild(make('th', '', value))); table.appendChild(heading);
    const number = value => Number.isFinite(value) ? Number(value).toFixed(4) : '未记录'; rows.forEach(([key, label]) => { const row = make('tr'); append(row, make('td', '', label), make('td', '', number(metrics.baseline && metrics.baseline[key])), make('td', '', number(metrics.candidate && metrics.candidate[key])), make('td', '', number(metrics.delta && metrics.delta[key]))); table.appendChild(row); }); node.appendChild(table); node.appendChild(make('p', 'hint', '数值变化不表示改善或达标，仍需结合实际场景与人工评价。')); return node;
  }
  ${VISION_WORKSHOP_ACCEPTANCE_SCRIPT}
  function deliveryReady() { const report = state.delivery.report; return Boolean(report && report.workshopReady === true && !report.blockers.length); }
  function renderDeliveryStatus(root) {
    const node = panel('交付核对 · 以保存证据为准', '选择参数版本、查看验收与恢复记录。这里只读取本实验记录，不操作相机，也不替代独立画质认证。'); node.id = 'deliveryReadiness';
    const report = state.delivery.report;
    if (!report) { node.appendChild(make('p', 'notice bad', '交付状态未确认。' + clean(state.delivery.error) + '；仍可下载实验记录，不能据此宣布验收完成。')); root.appendChild(node); return; }
    const ready = deliveryReady(); const notice = make('div', 'notice' + (ready ? '' : ' bad')); notice.setAttribute('role', ready ? 'status' : 'alert');
    append(notice, make('strong', '', ready ? '本项目的验收与重载记录齐备' : '尚未满足交付条件'), make('p', '', ready ? '仅表示项目记录与目标设备重载条件通过；测量真实性和独立画质认证仍未验证。' : '先补齐下面的缺口。导出实验记录不会改变验收结论。')); node.appendChild(notice);
    const blockers = { device_adapter_required: '尚未绑定实际设备。', acceptance_plan_required: '尚未保存场景、照明与验收标准。', delivery_target_required: '尚未选择交付参数版本。', current_acceptance_record_required: '当前参数版本缺少匹配的验收记录。', acceptance_required_criteria_missing: '验收标准缺少必验项目。', acceptance_record_invalid: '验收记录未通过格式或版本核对。', acceptance_scene_mismatch: '验收图像场景与保存的标准不一致。', acceptance_criteria_failed: '存在未通过的必验项目。', acceptance_measurements_missing: '必验项目缺少实际测量或观察结果。', acceptance_post_reload_frame_required: '缺少重载后、匹配当前版本的验收新帧。', bringup_evidence_required: '尚未记录当前设备的实际点亮。', applied_config_and_new_frame_required: '缺少参数实际应用与同配置新帧。', original_baseline_restore_and_new_frame_required: '缺少完整原参数恢复与终态新帧。', device_recovery_unconfirmed: '设备恢复或写入结果未确认，先核对实际状态。', standalone_tuning_reload_unverified: '厂商 tuning 尚未通过新 SDK 会话的独立重载。', vendor_artifact_archive_required: '厂商 tuning 的实际文件尚未归档。' };
    if (report.blockers.length) { const list = make('ul', 'checklist'); report.blockers.forEach(code => list.appendChild(make('li', '', blockers[code] || '待核对的条件：' + clean(code)))); node.appendChild(list); }
    const quality = report.quality || {}; const tuning = report.tuning || {}; const restoration = report.restoration || {};
    const qualityNames = { not_configured: '未设置标准', pending: '等待验收记录', scene_mismatch: '场景不匹配', recorded_fail: '已记录未通过', incomplete: '记录不完整', recorded_pass: '操作者已记录通过 · 独立验证未完成' };
    const reloadNames = { unverified: '未验证', not_recorded: '未记录', target_reload_recorded: '已有目标重载 · 新会话未确认', fresh_session_reload_recorded: '新 SDK 会话独立重载已记录' };
    const summary = make('div', 'receipt-summary'); append(summary, meta('项目画质记录', qualityNames[quality.status] || '未确认'), meta('厂商文件重载', reloadNames[tuning.independentDeployment] || '未确认'), meta('原版恢复', restoration.status === 'original_restoration_recorded' ? '完整恢复与新帧已记录' : '未确认'), meta('独立画质认证', '未验证')); node.appendChild(summary);
    const plan = report.acceptancePlan;
    if (plan) {
      node.appendChild(make('p', 'hint', '验收场景：' + clean(plan.scene) + ' · 照明与固定条件：' + clean(plan.lighting)));
      const criteria = arr(plan.criteria); const label = id => { const item = criteria.find(item => item.id === id); return item ? item.label : clean(id); };
      if (arr(quality.failedCriteria).length) node.appendChild(make('p', 'notice bad', '未通过：' + quality.failedCriteria.map(label).join('；')));
      if (arr(quality.missingCriteria).length) node.appendChild(make('p', 'hint', '尚缺结果：' + quality.missingCriteria.map(label).join('；')));
    }
    const targets = arr(report.targets); const sources = { candidate: '模型／工程候选', 'ai-run': 'AI 运行版本', 'vendor-library': '厂商 tuning 文件' };
    const target = select([['', '选择本实验已保存的参数版本'], ...targets.map(item => [item.id, (sources[item.source] || '参数版本') + ' · ' + clean(item.label) + ' · ' + clean(item.hash).slice(0, 12)])], report.selectedTargetId || '');
    target.disabled = !targets.length || state.busy; node.appendChild(field('验收绑定的参数版本', target, true, '版本切换只更新交付选择；不会加载设备，旧版本验收不能自动延用。'));
    const save = button('保存验收绑定版本', () => { if (save.disabled || !targets.some(item => item.id === target.value)) return; mutation(() => request(experimentPath('/delivery-target'), { method: 'POST', body: JSON.stringify({ targetId: target.value }) }), '交付参数版本已更新；请核对该版本对应的验收与重载证据。'); }, false, !target.value || target.value === report.selectedTargetId);
    target.addEventListener('change', () => { save.disabled = state.busy || !targets.some(item => item.id === target.value) || target.value === report.selectedTargetId; });
    const actions = make('div', 'actions'); append(actions, save, button('下载调优手册（含验收状态）', () => download(experimentPath('/handbook'), 'vision-workshop-handbook.md')));
    const artifact = arr(report.vendorArtifacts).find(item => item.id === tuning.artifactId && item.hash === tuning.candidateSha256);
    if (artifact && /^[a-f0-9]{64}$/.test(artifact.hash) && Number.isSafeInteger(artifact.byteLength) && artifact.byteLength > 0 && artifact.byteLength <= 16 * 1048576) actions.appendChild(button('下载厂商 tuning JSON', async () => { try { const blob = await request(experimentPath('/vendor-artifacts/' + idPath(artifact.id) + '/download'), { binary: true }); if (blob.size !== artifact.byteLength || await digestBytes(await blob.arrayBuffer()) !== artifact.hash) throw new Error('厂商 tuning 字节或哈希与归档版本不符，未下载。'); saveLocalBlob(blob, 'vendor-tuning.json'); feedback('厂商 tuning 文件哈希已核对；画质验收状态以上方记录为准。', true); } catch (error) { feedback(clean(error.message)); } }));
    node.appendChild(actions); renderAcceptanceForms(node, report); root.appendChild(node);
  }
  function renderEvaluation(root) {
    const experiment = state.experiment; const candidates = arr(experiment.candidates); const images = [...arr(experiment.processedImages), ...arr(experiment.cameraFrames).map(frame => ({ ...frame, isCameraFrame: true }))]; const evaluations = arr(experiment.evaluations);
    renderDeliveryStatus(root); renderOutputProcessing(root);
    const comparison = panel('画质对比与人工评价', images.length ? '并排查看实际输出，以相同局部区域检查细节、色彩、曝光并记录每轮问题。' : '保存真实结果图后可查看、评分并留下调优记录。');
    if (!images.length) comparison.appendChild(empty('还没有 ISP 结果图', 'RAW 布局预览不参与画质评分；支持视频采集的相机可先保存实际画面。'));
    else {
      const defaultRight = images.findLast(image => image.candidateId === experiment.selectedCandidateId && image.candidateId) || images.findLast(image => image.candidateId) || images[images.length - 1]; const currentCandidate = candidates.find(candidate => candidate.id === defaultRight.candidateId); const matchingBaseline = currentCandidate && images.findLast(image => !image.candidateId && image.tuningHash === currentCandidate.baselineHash && (!defaultRight.sampleId || image.sampleId === defaultRight.sampleId)); const defaultLeft = matchingBaseline || images.findLast(image => !image.candidateId && image.id !== defaultRight.id) || images.find(image => image.id !== defaultRight.id) || images[0]; const controls = make('div', 'grid'); const left = select(images.map(image => [image.id, imageLabel(image)]), defaultLeft.id); const right = select(images.map(image => [image.id, imageLabel(image)]), defaultRight.id); append(controls, field('左侧结果', left), field('右侧结果', right)); comparison.appendChild(controls);
      const inspection = make('div', 'grid three'); const zoom = select([['fit', '适应窗口'], [1, '1 × 原始像素'], [2, '2 ×'], [4, '4 ×'], [8, '8 ×']], 'fit'); const scope = select([['full', '完整画面'], ['roi', '指定局部 ROI']], 'full'); append(inspection, field('查看倍率', zoom), field('观察区域', scope));
      const initial = images.find(image => image.id === left.value) || images[0]; const rectangle = { x: input('number', 0), y: input('number', 0), width: input('number', initial.width || ''), height: input('number', initial.height || '') }; Object.entries(rectangle).forEach(([key, control]) => { control.min = key === 'x' || key === 'y' ? '0' : '1'; control.step = '1'; control.disabled = true; inspection.appendChild(field('ROI ' + key, control)); }); inspection.style.marginTop = '14px'; comparison.appendChild(inspection);
      const figures = make('div', 'comparison'); figures.style.marginTop = '16px'; const a = make('figure'); const b = make('figure'); append(figures, a, b); comparison.appendChild(figures); const warning = make('p', 'hint scope-note'); comparison.appendChild(warning);
      function readRoi(image) { const roi = scope.value === 'roi' ? Object.fromEntries(Object.entries(rectangle).map(([key, node]) => [key, Number(node.value)])) : { x: 0, y: 0, width: image.width, height: image.height }; if (![roi.x, roi.y, roi.width, roi.height].every(Number.isSafeInteger) || roi.x < 0 || roi.y < 0 || roi.width < 1 || roi.height < 1 || roi.x + roi.width > image.width || roi.y + roi.height > image.height) throw new Error('ROI 必须是两张图范围内的整数矩形。'); return roi; }
      function renderSide(selected, figure) {
        const image = images.find(item => item.id === selected.value); figure.replaceChildren(); if (!image) return; const target = make('div', 'image-wrap'); append(figure, target, make('figcaption', '', imageLabel(image) + (image.isCameraFrame ? ' · 视频采集' : image.source === 'runner' ? ' · SDK 执行' : ' · 外部导入')));
        let roi; try { roi = image.width && image.height ? readRoi(image) : null; } catch (error) { target.appendChild(make('span', 'hint', error.message)); return; } const path = image.isCameraFrame ? '/frames/' : '/results/'; loadImage(experimentPath(path + idPath(image.id)), target, imageLabel(image), state.loadGeneration, roi && (scope.value === 'roi' || zoom.value !== 'fit') ? { roi, width: image.width, height: image.height, zoom: Number(zoom.value) || 1 } : null);
      }
      const compare = button('保存当前区域的客观统计', () => {
        const l = images.find(image => image.id === left.value); const r = images.find(image => image.id === right.value); const reason = pairEligibility(l, r); if (reason) { feedback(reason); return; } let roi; try { roi = scope.value === 'roi' ? readRoi(l) : undefined; if (roi) readRoi(r); } catch (error) { feedback(error.message); return; }
        mutation(() => request(experimentPath('/comparisons'), { method: 'POST', body: JSON.stringify({ baselineImageId: l.id, candidateImageId: r.id, ...(roi ? { roi } : {}) }) }), '当前区域的客观观察已保存，不代表画质达标。');
      });
      function refreshComparison() { const l = images.find(image => image.id === left.value); const r = images.find(image => image.id === right.value); const reason = pairEligibility(l, r); warning.textContent = reason || '同一 RAW 与匹配参数版本：可以记录输出码值统计，数值变化不表示画质好坏。'; compare.disabled = Boolean(reason) || state.busy; renderSide(left, a); renderSide(right, b); }
      [left, right, zoom].forEach(node => node.addEventListener('change', refreshComparison)); scope.addEventListener('change', () => { Object.values(rectangle).forEach(node => { node.disabled = scope.value !== 'roi'; }); refreshComparison(); }); Object.values(rectangle).forEach(node => node.addEventListener('change', refreshComparison)); const compareActions = make('div', 'actions'); compareActions.appendChild(compare); comparison.appendChild(compareActions); refreshComparison();
      const review = make('form'); const imageSelect = select(images.map(image => [image.id, imageLabel(image)]), right.value); const rating = select([[1, '1 · 很差'], [2, '2 · 较差'], [3, '3 · 可用'], [4, '4 · 良好'], [5, '5 · 优秀']], 3); const notes = make('textarea'); notes.required = true; notes.maxLength = 2000; notes.placeholder = '记录场景、噪声观察、纹理、边缘、颜色或曝光变化，并写下下一轮需要改进的问题。';
      const reviewGrid = make('div', 'grid'); append(reviewGrid, field('评价的真实结果图', imageSelect), field('主观画质评分', rating), field('评价依据', notes, true)); review.appendChild(reviewGrid); const submit = make('button', 'btn', '保存评价'); submit.type = 'submit'; submit.disabled = state.busy; const actions = make('div', 'actions'); append(actions, submit, button('继续下一轮调优', () => setStep(2))); review.appendChild(actions);
      review.addEventListener('submit', event => { event.preventDefault(); if (!notes.value.trim()) { feedback('请记录本轮评价依据与剩余问题。'); return; } mutation(() => request(experimentPath('/evaluations'), { method: 'POST', body: JSON.stringify({ imageId: imageSelect.value, rating: Number(rating.value), notes: notes.value.trim() }) }), '本轮评价已保存，可继续调整参数。'); }); comparison.appendChild(make('div', 'divider')); comparison.appendChild(review);
      if (evaluations.length) { const history = make('details', 'advanced'); history.appendChild(make('summary', '', '已保存评价 · ' + evaluations.length + ' 条')); const body = make('div', 'advanced-body'); evaluations.slice().reverse().forEach(review => { const image = images.find(item => item.id === review.imageId); const item = make('div', 'review-note'); append(item, make('strong', '', (image ? imageLabel(image) : '结果图') + ' · ' + review.rating + ' / 5'), make('div', 'hint', date(review.createdAt) + ' · 人工评价'), make('div', '', review.notes)); body.appendChild(item); }); history.appendChild(body); comparison.appendChild(history); }
    } root.appendChild(comparison);
    const comparisons = arr(experiment.comparisons); if (comparisons.length) { const observations = panel('保存的客观观察', '同一 RAW 的输出统计保留区域、图像与参数版本，便于比较多轮实验。'); comparisons.slice().reverse().forEach(record => observations.appendChild(renderMetricRecord(record))); root.appendChild(observations); }
    const delivery = panel('选择并导出交付成果', '导出参数版本、实际采集图像、设备操作证据与每轮评价，留存复现步骤。'); delivery.classList.add('delivery'); const eligible = candidates.filter(candidate => candidateCurrent(candidate) && images.some(image => image.candidateId === candidate.id && evaluations.some(review => review.imageId === image.id))); const selection = select([['', '选择已完成评价的候选'], ...eligible.map(candidate => [candidate.id, candidateLabel(candidate)])], experiment.selectedCandidateId || ''); delivery.appendChild(field('交付候选', selection, true));
    const selected = candidates.find(item => item.id === experiment.selectedCandidateId); delivery.appendChild(make('p', 'delivery-status', selected ? '当前选择：' + candidateLabel(selected) + '。参数应用与画质验收状态分别记录。' : eligible.length ? '选择已评价候选后导出参数文件；未选择候选仍可导出实验记录。' : '至少有一份候选完成真实结果图与人工评价后，才能选择交付候选。实验记录可随时导出。'));
    const includeRaw = select([['0', '仅 RAW 清单与哈希'], ['1', '包含原始 RAW 文件']], '0'); if (arr(experiment.samples).length) delivery.appendChild(field('交付包中的 RAW', includeRaw)); const actions = make('div', 'actions'); const saveSelection = button('保存候选选择', () => mutation(() => request(experimentPath('/selection'), { method: 'POST', body: JSON.stringify({ candidateId: selection.value }) }), '交付候选已选择。'), false, !selection.value); selection.addEventListener('change', () => { saveSelection.disabled = !selection.value || state.busy; }); append(actions, saveSelection, button('下载 tuning 文件', () => download(experimentPath('/tuning'), 'candidate_tuning.json'), false, !selected), button(deliveryReady() ? '下载调优交付包' : '下载实验记录（未验收）', () => download(experimentPath('/bundle') + (includeRaw.value === '1' ? '?includeRaw=1' : ''), 'vision-workshop.zip'), true));
    if (profile()) {
      const saved = experiment.baseline;
      const baselines = [...(saved ? [saved] : []), ...arr(experiment.baselineHistory).filter(base => base.id !== (saved && saved.id))];
      const baselineLabel = base => (date(base.createdAt) || '保存时间未记录') + ' · ' + clean(base.hash).slice(0, 12);
      const restoreVersion = select([...(saved ? [['baseline:' + saved.id, '已保存基线 · ' + baselineLabel(saved)]] : [['', '尚未保存基线']]), ...baselines.filter(base => base !== saved).map(base => ['baseline:' + base.id, '历史基线 · ' + baselineLabel(base)]), ...candidates.map(candidate => ['candidate:' + candidate.id, candidateLabel(candidate)])], saved ? 'baseline:' + saved.id : '');
      delivery.appendChild(field('恢复到已保存参数版本', restoreVersion, false, '按所选版本写入并回读。已保存基线不一定是本轮写入前的原始参数，请核对保存时间与配置哈希。'));
      const restoreHash = make('p', 'hint feedback');
      const showRestoreHash = () => { const version = restoreVersion.value.startsWith('baseline:') ? baselines.find(base => base.id === restoreVersion.value.slice(9)) : candidates.find(candidate => 'candidate:' + candidate.id === restoreVersion.value); restoreHash.textContent = version ? '恢复目标配置哈希：' + clean(version.hash) : '请选择已保存的参数版本。'; };
      restoreVersion.addEventListener('change', showRestoreHash); showRestoreHash(); delivery.appendChild(restoreHash);
      actions.appendChild(button('恢复所选参数并回读', () => { const input = restoreVersion.value.startsWith('baseline:') ? { baselineId: restoreVersion.value.slice(9) } : restoreVersion.value.startsWith('candidate:') ? { candidateId: restoreVersion.value.slice(10) } : null; if (!input) { feedback('请明确选择已保存的参数版本。'); return; } mutation(() => deviceRequest('restore_tuning', input), '已恢复所选参数版本，实际回读匹配。'); }, false, !deviceActionAllowed('restore_tuning') || !saved));
    }
    renderTargetTrend(delivery);
    delivery.appendChild(actions); root.appendChild(delivery); renderDeviceHistory(root);
  }
  function imageLabel(image) { const candidate = arr(state.experiment.candidates).find(item => item.id === image.candidateId); const sample = arr(state.experiment.samples).find(item => item.id === image.sampleId); const frame = image.isCameraFrame || arr(state.experiment.cameraFrames).some(item => item.id === image.id); if (frame) return (candidate ? candidateLabel(candidate) : '采集画面') + ' · ' + (image.scene || image.filename || '实际视频') + (image.capturedAt || image.createdAt ? ' · ' + date(image.createdAt || image.capturedAt) : ''); return (candidate ? candidateLabel(candidate) : '基础输出') + ' · ' + (image.filename || (sample ? sampleLabel(sample) : '结果图')); }
  async function download(path, name) { try { feedback(''); const blob = await request(path, { binary: true }); const url = URL.createObjectURL(blob); const anchor = make('a'); anchor.href = url; anchor.download = name; document.body.appendChild(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); feedback('文件已准备下载。候选参数请以真实 ISP 验证结果为准。', true); } catch (error) { feedback('下载失败：' + clean(error.message)); } }
  function setStep(step) { if (state.busy) return; state.manualOpen = true; state.step = step; feedback(''); renderWorkspace(); }
  function syncCreateAdapter() {
    const target = $('adapterTarget'); const profile = arr(state.capabilities && state.capabilities.deviceAdapters).find(item => item.id === target.value);
    if (profile) {
      if (!manualCreateValues) manualCreateValues = Object.fromEntries(Object.entries(createContextFields).map(([key, id]) => [key, $(id).value]));
      Object.entries(createContextFields).forEach(([key, id]) => { $(id).value = clean(profile[key]); $(id).disabled = true; });
    } else {
      Object.entries(createContextFields).forEach(([key, id]) => { $(id).disabled = false; if (manualCreateValues) $(id).value = manualCreateValues[key] || ''; }); manualCreateValues = null;
    }
    const status = $('createReadiness'); if (status) status.textContent = profile ? '设备信息已自动填写。创建后先检查连接；参数是否生效与画质是否达标分别验证。' : '当前选择文件导入实验。要调试真实相机，请选择已登记相机；列表为空时先完成设备接入。';
    const details = $('createDeviceDetails'); if (details) details.open = !profile;
  }
  function configureAdapterChoices() {
    const target = $('adapterTarget'); const profiles = arr(state.capabilities && state.capabilities.deviceAdapters); const previous = target.value;
    target.replaceChildren(); const none = make('option', '', '导入实验 · 不绑定设备适配器'); none.value = ''; target.appendChild(none);
    profiles.forEach(profile => { const option = make('option', '', (profile.label || profile.id) + ' · ' + (profile.sensorModel || '型号未记录') + ' · SDK ' + (profile.sdkVersion || '未记录')); option.value = clean(profile.id); target.appendChild(option); });
    target.value = profiles.some(profile => profile.id === previous) ? previous : ''; target.disabled = !profiles.length; syncCreateAdapter();
  }
  $('adapterTarget').addEventListener('change', syncCreateAdapter);
  let previousFocus = null;
  let createCapacityRequest = 0;
  function showCreateCapacity(capacity) {
    const node = $('createCapacity');
    const remaining = Math.min(capacity?.globalRemaining ?? Infinity, capacity?.accountRemaining ?? Infinity);
    const blocked = capacity?.status === 'blocked' && typeof capacity.nextAction === 'string';
    node.textContent = blocked ? capacity.nextAction : Number.isSafeInteger(remaining) && remaining > 0 ? '按当前额度还可创建 ' + remaining + ' 个实验。' : '';
    node.hidden = !node.textContent;
  }
  async function refreshCreateCapacity() {
    const generation = ++createCapacityRequest;
    const result = await request('/experiment-capacity').catch(() => null);
    if (result && generation === createCapacityRequest && !$('createModal').hidden) showCreateCapacity(result.experimentCreationCapacity);
  }
  function openCreate() { if (state.busy) return; const profiles = arr(state.capabilities && state.capabilities.deviceAdapters); if (!$('adapterTarget').value && profiles.length === 1) { $('adapterTarget').value = profiles[0].id; syncCreateAdapter(); } previousFocus = document.activeElement; $('createModal').hidden = false; $('createError').textContent = ''; showCreateCapacity(null); void refreshCreateCapacity(); $('experimentTitle').focus(); }
  function closeCreate() { if ($('createSubmit').disabled) return; $('createModal').hidden = true; if (previousFocus && previousFocus.focus) previousFocus.focus(); }
  $('newExperiment').addEventListener('click', openCreate); $('closeModal').addEventListener('click', closeCreate);
  $('createModal').addEventListener('click', event => { if (event.target === $('createModal')) closeCreate(); });
  document.addEventListener('keydown', event => { if ($('createModal').hidden) return; if (event.key === 'Escape') closeCreate(); if (event.key === 'Tab') { const controls = Array.from($('createModal').querySelectorAll('button,input,select,textarea')).filter(node => !node.disabled); const first = controls[0]; const last = controls[controls.length - 1]; if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); } } });
  $('createForm').addEventListener('submit', async event => { event.preventDefault(); const submit = $('createSubmit'); if (submit.disabled) return; submit.disabled = true; $('createError').textContent = ''; try { const targetId = $('adapterTarget').value; if (targetId && !arr(state.capabilities && state.capabilities.deviceAdapters).some(profile => profile.id === targetId)) throw new Error('请选择服务端已配置的执行适配器。'); const cameraFields = targetId ? { targetId } : Object.fromEntries(Object.entries(createContextFields).map(([key, id]) => [key, $(id).value.trim()]).filter(([, value]) => value)); const response = await request('/experiments', { method: 'POST', body: JSON.stringify({ title: $('experimentTitle').value.trim(), goal: $('experimentGoal').value.trim(), ...cameraFields }) }); const experiment = response.experiment || response; state.step = 0; await loadExperiment(experiment.id); submit.disabled = false; closeCreate(); $('createForm').reset(); manualCreateValues = null; syncCreateAdapter(); feedback(targetId ? '设备实验已创建，先查看接入检查，再验证真实画面。' : '文件导入实验已创建，可导入真实样本。', true); } catch (error) { if (error.receipt?.error === 'quota_exceeded') { createCapacityRequest++; showCreateCapacity(null); } $('createError').textContent = clean(error.message); } finally { submit.disabled = false; } });
  document.querySelectorAll('[data-step]').forEach(node => node.addEventListener('click', () => setStep(Number(node.dataset.step))));
  $('consoleLink').href = base + '/ops-observability'; $('logsLink').href = base + '/ops-observability#devices/logs';
  async function initialize() {
    const generation = ++initializationGeneration;
    const results = await Promise.allSettled([request('/capabilities'), request('/experiments?view=index&limit=100&offset=0')]);
    if (generation !== initializationGeneration) return;
    if (results[0].status === 'fulfilled') { state.capabilities = results[0].value.capabilities || results[0].value; renderCapabilities(); renderAtomicCapabilities(); configureAdapterChoices(); } else { $('hardwareNotice').replaceChildren(make('strong', '', '通用视觉原子能力 · 状态未确认'), make('span', '', '能力目录读取失败，无法确认适配器是否配置。')); $('atomicCapabilities').replaceChildren(make('p', 'hint', '接口目录读取失败，请刷新后重试。')); }
    if (results[1].status === 'rejected') {
      if (localOperatorLogin && [401, 403].includes(results[1].reason.status)) { $('newExperiment').disabled = true; $('experimentList').replaceChildren(make('p', 'hint', '登录后显示当前账号的实验。')); $('workspace').replaceChildren(); $('hardwareNotice').replaceChildren(make('strong', '', '请先登录本机工作台'), make('span', '', '登录后读取已登记设备和实验；不会自动启动相机。')); feedback(''); return; }
      $('experimentList').replaceChildren(make('p', 'hint', '实验列表加载失败')); $('workspace').replaceChildren(empty('工作台暂时无法加载', clean(results[1].reason.message))); feedback(clean(results[1].reason.message)); return;
    }
    $('newExperiment').disabled = false;
    state.experiments = arr(results[1].value.experiments).map(experimentListEntry); renderSidebar();
    if (state.experiments.length) { try { await loadExperiment(state.experiments[0].id); } catch (error) { $('workspace').replaceChildren(empty('实验加载失败', clean(error.message))); feedback(clean(error.message)); } } else renderWorkspace();
    if (results[0].status === 'rejected') feedback('能力状态读取失败，板端执行状态未确认。 ' + clean(results[0].reason.message));
  }
  if (localOperatorLogin && $('localAccessForm')) {
    $('consoleLink').hidden = true; $('logsLink').hidden = true;
    $('localAccessForm').addEventListener('submit', async event => {
      event.preventDefault(); const submit = $('localAccessSubmit'); if (submit.disabled) return;
      const field = $('localAccessToken'); const token = field.value.trim(); field.value = '';
      const error = $('localAccessError'); error.hidden = true;
      if (!token || /[\x00-\x20\x7f]/.test(token) || token.length > 4096) { error.textContent = '请输入有效的本机管理员凭据。'; error.hidden = false; return; }
      submit.disabled = true; initializationGeneration++;
      try {
        await request('/capabilities', { headers: { 'x-admin-token': token, 'x-rdk-sso-session': '', 'x-rdk-sso-session-cloud': '' } });
        sessionStorage.setItem('d_obs_admin_token', token);
        $('localAccess').hidden = true; feedback(''); await initialize(); await loadPluginPackages();
      } catch (failure) { error.textContent = failure.status === 401 || failure.status === 403 ? '凭据未通过验证，请核对本机服务的配置。' : '登录未完成，请检查服务连接或浏览器会话存储。'; error.hidden = false; $('localAccess').hidden = false; }
      finally { submit.disabled = false; }
    });
  }
  window.addEventListener('pagehide', () => { revokeImages(); resetPreview(); stopDebugPolling(); revokeDebugImages(); });
  ${VISION_WORKSHOP_KNOWLEDGE_SCRIPT}
  initialize().catch(error => feedback('工作台加载失败：' + clean(error.message)));
  loadPluginPackages();
})();`;
