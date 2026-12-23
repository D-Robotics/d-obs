/**
 * Standalone workbench page for robot skill contracts and episode receipts.
 *
 * Boundary: the page only reads the ledger and confirms failure attribution.
 * It never triggers skill execution, sends robot commands or edits contracts.
 */
export function renderRobotEpisodePage(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>地听 · 机器人执行回执</title>
<style>
:root{--bg:#f5f7fa;--paper:#fff;--ink:#172b3a;--muted:#687988;--line:#dfe6ec;--accent:#147c73;--soft:#eaf5f2;--danger:#a73333;--warning:#82591b}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif}button,input,select,textarea{font:inherit}button{cursor:pointer}button:disabled{cursor:not-allowed;opacity:.5}.topbar{height:68px;padding:0 30px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);background:var(--paper);gap:16px}.brand{font-size:18px;font-weight:750;letter-spacing:-.5px}.brand span{font-size:12px;font-weight:500;color:var(--muted);margin-left:12px}.toplinks{display:flex;align-items:center;gap:18px;font-size:12px}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}.main{max-width:1320px;margin:auto;padding:30px 32px 48px}.hero{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-bottom:20px}h1{font-size:26px;line-height:1.35;letter-spacing:-.5px;margin:0 0 8px}h2{font-size:17px;margin:0 0 6px}h3{font-size:13px;margin:0 0 6px}p{margin:0 0 8px}.muted,.hint{color:var(--muted);font-size:12px}.eyebrow{color:var(--accent);font-size:11px;font-weight:700;letter-spacing:1px}.panel{border:1px solid var(--line);border-radius:12px;background:var(--paper);padding:20px;margin-bottom:16px;min-width:0}.panel-head{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap;margin-bottom:14px}.btn{border:1px solid var(--line);border-radius:8px;background:var(--paper);color:var(--ink);padding:8px 13px;font-weight:600;font-size:12px;min-height:36px}.btn:hover:enabled{border-color:var(--accent);color:var(--accent)}.btn.primary{background:var(--accent);color:#fff;border-color:var(--accent)}.btn.primary:hover:enabled{background:#116a62;color:#fff}.btn.small{min-height:28px;padding:4px 9px}.notice{border:1px solid #ead8b5;background:#fffaf1;color:var(--warning);padding:11px 14px;border-radius:9px;font-size:12px;margin-bottom:14px;white-space:pre-wrap;overflow-wrap:anywhere}.notice.bad{border-color:#eabfbd;background:#fff4f3;color:var(--danger)}.notice.ok{border-color:#c3e1d9;background:var(--soft);color:var(--accent)}.filters{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;align-items:end;margin-bottom:14px}.field{display:grid;gap:5px;font-size:11px;font-weight:600;color:var(--muted);min-width:0}.field select,.field input{width:100%;border:1px solid var(--line);border-radius:7px;color:var(--ink);background:var(--paper);padding:8px 9px;font-size:12px;min-height:36px}.actions{display:flex;gap:9px;align-items:center;flex-wrap:wrap}.cards{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px;margin-bottom:14px}.card{border:1px solid var(--line);border-radius:10px;padding:14px;background:var(--paper)}.card-label{font-size:11px;color:var(--muted)}.card-value{font-size:23px;font-weight:700;margin:4px 0}.card-note{font-size:11px;color:var(--muted)}.two-col{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:12px}th,td{padding:8px 9px;text-align:left;border-bottom:1px solid var(--line);white-space:nowrap}th{color:var(--muted);font-weight:600}.empty{padding:26px 16px;border:1px dashed var(--line);border-radius:9px;text-align:center;color:var(--muted);font-size:12px}.facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:12px 0}.fact-label{font-size:11px;color:var(--muted)}.fact-value{font-size:12px;overflow-wrap:anywhere;margin-top:2px}.code{font:11px/1.65 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bg);padding:10px;border-radius:7px;max-height:220px;overflow:auto}.badge{display:inline-flex;border:1px solid var(--line);border-radius:20px;font-size:10px;padding:2px 8px;color:var(--muted)}.badge.good{color:var(--accent);background:var(--soft)}.badge.bad{color:var(--danger)}.selected-row td{background:#f4faf8}.footer-note{font-size:11px;color:var(--muted);margin-top:16px}.lineage{padding:10px 12px;border-radius:8px;background:var(--bg);font-size:12px;margin-bottom:12px}
@media(max-width:1050px){.cards{grid-template-columns:repeat(3,minmax(0,1fr))}.filters{grid-template-columns:repeat(3,minmax(0,1fr))}.facts{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:760px){.topbar{height:58px;padding:0 16px}.brand span{display:none}.main{padding:20px 14px 36px}.cards,.filters,.facts,.two-col{grid-template-columns:1fr}.panel{padding:15px}}
</style>
</head>
<body>
<header class="topbar"><div class="brand">地听<span>机器人执行回执</span></div><nav class="toplinks"><a id="consoleLink" href="#">返回可观测中心</a><a id="visionLink" href="#">视觉工作台</a></nav></header>
<main class="main">
<div class="hero"><div><p class="eyebrow">ROBOT · EPISODE RECEIPTS</p><h1>机器人技能契约与 Episode 回执</h1><p class="muted">查看技能登记、执行回执、失败分布和同场景 sim / real 对照，并人工确认失败归因。</p></div><div class="actions"><button id="refresh" class="btn" type="button">刷新</button></div></div>
<div id="readOnlyNotice" class="notice" hidden>当前访问为只读，可查看回执与契约，不能提交人工确认。</div>
<div id="feedback" class="notice" role="status" aria-live="polite" hidden></div>
<div id="filters"></div>
<div id="summary"></div>
<div id="funnel"></div>
<div id="episodes"></div>
<div id="detail"></div>
<div id="layers"></div>
<div id="pairs"></div>
<div id="snapshots"></div>
<div id="benchmarks"></div>
<div id="diagnoses"></div>
<div id="skills"></div>
<p class="footer-note">本页面只读取登记台账并记录人工确认的失败归因；不会执行技能、下发动作命令、校验安全限位或召回归因。原始帧与传感器数据只以资产引用出现。</p>
</main>
<script>
${ROBOT_EPISODE_PAGE_SCRIPT}
</script>
</body>
</html>`;
}

export const ROBOT_EPISODE_PAGE_SCRIPT = `
const robotBase = location.pathname.replace(/\\/ops-observability\\/robot-episodes\\/?$/, '');
const robotApi = robotBase + '/api/ops/observability/robot-episodes';
const robotStatusLabels = { succeeded: '成功', failed: '失败', aborted: '中止', timeout: '超时' };
const robotEnvironmentLabels = { sim: '仿真', real: '真机' };
const robotDomainLabels = { model_decision: '模型决策', perception_input: '感知输入', hardware_link: '硬件链路', deployment_perf: '部署性能', interface_contract: '接口契约', environment: '环境', unknown: '未知' };
const robotFailureLabels = { collision: '碰撞', slip: '打滑', occlusion: '遮挡', perception_degraded: '感知退化', comm_interrupted: '通信中断', model_timeout: '模型超时', contact_force_anomaly: '接触力异常', grasp_failed: '抓取失败', localization_lost: '定位丢失', safety_intervention: '安全拦截', contract_violation: '契约违反', hardware_fault: '硬件故障', policy_error: '策略决策错误', unknown: '未知' };
const robotLayerLabels = { task: '任务决策 (Sys 2)', policy: '动作策略 (Sys 1)', control: '全身运控 (Sys 0)', unknown: '未知层' };
const robotDataSourceLabels = { real_robot: '真机', simulation: '仿真', teleoperation: '遥操作', human_video: '人类视频', synthetic: '合成', other: '其他' };
const robotFailureLayerDefaults = { collision: 'control', slip: 'control', occlusion: 'policy', perception_degraded: 'policy', comm_interrupted: 'control', model_timeout: 'policy', contact_force_anomaly: 'control', grasp_failed: 'policy', localization_lost: 'policy', safety_intervention: 'control', contract_violation: 'task', hardware_fault: 'control', policy_error: 'policy', unknown: 'unknown' };
const robotGateLabels = { pass: '通过', fail: '未通过', insufficient_data: '样本不足' };
const robotVerdictLabels = { healthy: '正常', perception_degraded: '感知退化', occlusion: '遮挡', inconclusive: '无法判定' };
const robotState = { capabilities: null, skills: [], episodes: [], summary: null, snapshots: [], benchmarks: [], diagnoses: [], lineage: null, revision: 0, selectedId: '', loading: false, busy: false, readOnly: false, error: '', filters: { environment: '', status: '', failureType: '', failureLayer: '', skillId: '' } };

function robotStorageGet(storage, key) { try { return storage.getItem(key) || ''; } catch { return ''; } }
function robotAuthHeaders(mutation) {
  const headers = {};
  let token = robotStorageGet(sessionStorage, 'd_obs_admin_token');
  try {
    const url = new URL(location.href);
    const fromUrl = url.searchParams.get('ops-token');
    if (fromUrl) { token = fromUrl; sessionStorage.setItem('d_obs_admin_token', token); url.searchParams.delete('ops-token'); history.replaceState(null, '', url); }
  } catch {}
  const session = robotStorageGet(sessionStorage, 'd_obs_sso_session');
  if (token) headers['x-admin-token'] = token;
  if (session) headers['x-rdk-sso-session'] = session;
  else if (!token) {
    const mirror = robotStorageGet(localStorage, 'rdk_sso_session_mirror');
    const cloud = robotStorageGet(localStorage, 'rdk_sso_session_mirror_cloud');
    if (mirror) headers['x-rdk-sso-session'] = mirror;
    if (cloud) headers['x-rdk-sso-session-cloud'] = cloud;
  }
  if (mutation) headers['X-RDK-Ops-Action'] = 'observability';
  return headers;
}
const robotErrorLabels = {
  robot_episode_identity_required: '当前访问没有运营身份，请返回可观测中心登录后再进入。',
  robot_episode_operator_scope_required: '租户成员不能查看运营级 Episode 台账。',
  robot_episode_read_only: '当前访问为只读，不能提交人工确认。',
  robot_episode_already_classified: '该 Episode 已有人工确认结果，不能重复确认。',
  robot_episode_revision_conflict: '台账已被其他操作更新，请刷新后重试。',
  platform_read_only_operation_denied: '当前访问为只读，不能提交人工确认。'
};
async function robotRequest(path, options) {
  const opts = options || {};
  const mutation = Boolean(opts.method && opts.method !== 'GET');
  const response = await fetch(robotApi + path, Object.assign({}, opts, {
    credentials: 'same-origin',
    headers: Object.assign({}, robotAuthHeaders(mutation), opts.body && typeof opts.body === 'string' ? { 'content-type': 'application/json' } : {}, opts.headers || {}),
  }));
  const data = await response.json().catch(function () { return null; });
  if (!response.ok || !data || data.ok === false) {
    const code = data && data.error ? String(data.error) : 'robot_episode_unavailable';
    const message = robotErrorLabels[code] || ('请求失败（' + response.status + '）：' + code);
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}
function robotEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
function robotAdd(parent, tag, className, text) { const node = robotEl(tag, className, text); parent.appendChild(node); return node; }
function robotSelect(labelText, value, options, onChange, disabled) {
  const label = robotEl('label', 'field', labelText);
  const select = document.createElement('select');
  options.forEach(function (item) {
    const option = document.createElement('option');
    option.value = item[0];
    option.textContent = item[1];
    select.appendChild(option);
  });
  select.value = value;
  select.disabled = Boolean(disabled);
  select.addEventListener('change', function () { onChange(select.value); });
  label.appendChild(select);
  label.control = select;
  return label;
}
function robotPercent(value) { return value === null || value === undefined ? '—' : Math.round(value * 1000) / 10 + '%'; }
function robotDuration(value) { return value === null || value === undefined ? '—' : value + ' ms'; }
function robotTime(value) { if (!value) return '—'; const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : String(value); }
function robotFailureLabel(type) { return (robotFailureLabels[type] || type) + ' (' + type + ')'; }
function robotLayerLabel(layer) { return robotLayerLabels[layer] || layer; }
function robotDefaultLayer(type) {
  const failureTypes = robotState.capabilities && robotState.capabilities.failureTypes ? robotState.capabilities.failureTypes : [];
  const found = failureTypes.find(function (item) { return item.failureType === type; });
  return (found && found.defaultLayer) || robotFailureLayerDefaults[type] || 'unknown';
}
function robotEffectiveLayer(episode) {
  if (episode.confirmedFailureLayer) return episode.confirmedFailureLayer;
  if (episode.failureLayer) return episode.failureLayer;
  const type = episode.confirmedFailureType || episode.failureType;
  return type ? robotDefaultLayer(type) : '';
}
function robotRatio(value) { return value === null || value === undefined ? '—' : Math.round(value * 1000) / 10 + '%'; }
function robotFeedback(message, ok) {
  const node = document.getElementById('feedback');
  if (!node) return;
  node.hidden = !message;
  node.className = 'notice' + (ok === true ? ' ok' : ' bad');
  node.textContent = message || '';
  node.setAttribute('role', ok === true ? 'status' : 'alert');
}
function robotQueryString() {
  const params = new URLSearchParams();
  if (robotState.filters.environment) params.set('environment', robotState.filters.environment);
  if (robotState.filters.status) params.set('status', robotState.filters.status);
  if (robotState.filters.failureType) params.set('failureType', robotState.filters.failureType);
  if (robotState.filters.failureLayer) params.set('failureLayer', robotState.filters.failureLayer);
  if (robotState.filters.skillId) params.set('skillId', robotState.filters.skillId);
  const text = params.toString();
  return text ? '?' + text : '';
}
function robotSummaryQuery() {
  const params = new URLSearchParams();
  if (robotState.filters.environment) params.set('environment', robotState.filters.environment);
  if (robotState.filters.skillId) params.set('skillId', robotState.filters.skillId);
  const text = params.toString();
  return text ? '?' + text : '';
}
function robotTable(parent, headers, rows, emptyText) {
  if (!rows.length) { robotAdd(parent, 'div', 'empty', emptyText); return null; }
  const wrap = robotAdd(parent, 'div', 'table-wrap');
  const table = robotAdd(wrap, 'table');
  const headRow = robotAdd(robotAdd(table, 'thead'), 'tr');
  headers.forEach(function (header) { robotAdd(headRow, 'th', '', header); });
  const body = robotAdd(table, 'tbody');
  const lines = [];
  rows.forEach(function (cells) {
    const row = robotAdd(body, 'tr');
    cells.forEach(function (cell) {
      const td = robotAdd(row, 'td');
      if (cell && typeof cell === 'object' && cell.node) td.appendChild(cell.node);
      else td.textContent = cell === null || cell === undefined ? '—' : String(cell);
    });
    lines.push(row);
  });
  return lines;
}
function robotRenderFilters() {
  const root = document.getElementById('filters');
  if (!root) return;
  root.replaceChildren();
  const panel = robotAdd(root, 'section', 'panel');
  const filters = robotAdd(panel, 'div', 'filters');
  const skillOptions = [['', '全部技能']];
  const seen = {};
  robotState.skills.forEach(function (skill) { if (!seen[skill.skillId]) { seen[skill.skillId] = true; skillOptions.push([skill.skillId, skill.skillId]); } });
  if (robotState.filters.skillId && !seen[robotState.filters.skillId]) skillOptions.push([robotState.filters.skillId, robotState.filters.skillId]);
  const disabled = robotState.busy || robotState.loading;
  filters.appendChild(robotSelect('环境', robotState.filters.environment, [['', '全部环境'], ['sim', '仿真 sim'], ['real', '真机 real']], function (value) { robotState.filters.environment = value; robotReload(); }, disabled));
  filters.appendChild(robotSelect('状态', robotState.filters.status, [['', '全部状态'], ['succeeded', '成功'], ['failed', '失败'], ['aborted', '中止'], ['timeout', '超时']], function (value) { robotState.filters.status = value; robotReload(); }, disabled));
  const failureOptions = [['', '全部失败类型']];
  const failureTypes = robotState.capabilities && robotState.capabilities.failureTypes ? robotState.capabilities.failureTypes : [];
  failureTypes.forEach(function (item) { failureOptions.push([item.failureType, robotFailureLabels[item.failureType] || item.failureType]); });
  filters.appendChild(robotSelect('失败类型', robotState.filters.failureType, failureOptions, function (value) { robotState.filters.failureType = value; robotReload(); }, disabled));
  const layerOptions = [['', '全部控制层'], ['task', '任务决策 (Sys 2)'], ['policy', '动作策略 (Sys 1)'], ['control', '全身运控 (Sys 0)'], ['unknown', '未知层']];
  filters.appendChild(robotSelect('失败层', robotState.filters.failureLayer, layerOptions, function (value) { robotState.filters.failureLayer = value; robotReload(); }, disabled));
  filters.appendChild(robotSelect('技能', robotState.filters.skillId, skillOptions, function (value) { robotState.filters.skillId = value; robotReload(); }, disabled));
  const actions = robotAdd(panel, 'div', 'actions');
  const refresh = robotAdd(actions, 'button', 'btn small', '刷新数据');
  refresh.type = 'button';
  refresh.disabled = robotState.loading || robotState.busy;
  refresh.addEventListener('click', function () { robotLoad(true); });
  robotAdd(actions, 'span', 'hint', '筛选会同时作用于列表与汇总；汇总始终按当前技能与环境统计。');
}
function robotRenderSummary() {
  const root = document.getElementById('summary');
  if (!root) return;
  root.replaceChildren();
  const summary = robotState.summary;
  if (!summary) return;
  const panel = robotAdd(root, 'section', 'panel');
  const head = robotAdd(panel, 'div', 'panel-head');
  const info = robotAdd(head, 'div');
  robotAdd(info, 'h2', '', '执行汇总');
  robotAdd(info, 'p', 'hint', '失败分布按人工确认优先、上报值其次统计；无样本指标显示为空值。');
  const cards = robotAdd(root, 'div', 'cards');
  const items = [
    ['回执总数', summary.total, '仿真 + 真机'],
    ['成功率', robotPercent(summary.successRate), summary.succeeded + ' 成功 / ' + summary.failed + ' 未成功'],
    ['延迟 P50 / P95', robotDuration(summary.latency.p50Ms) + ' / ' + robotDuration(summary.latency.p95Ms), '最大 ' + robotDuration(summary.latency.maxMs)],
    ['含恢复 Episode', summary.recovery.episodesWithRecovery, '累计恢复 ' + summary.recovery.totalRecoveries + ' 次'],
    ['生成时间', robotTime(summary.generatedAt).split(' ')[1] || '—', '修订 ' + robotState.revision],
  ];
  items.forEach(function (item) {
    const card = robotAdd(cards, 'div', 'card');
    robotAdd(card, 'div', 'card-label', item[0]);
    robotAdd(card, 'div', 'card-value', item[1]);
    robotAdd(card, 'div', 'card-note', item[2]);
  });
  const columns = robotAdd(panel, 'div', 'two-col');
  const left = robotAdd(columns, 'div');
  robotAdd(left, 'h3', '', '失败分布');
  robotTable(left, ['失败类型', '归因域', '次数'], summary.failureTypes.map(function (item) {
    return [robotFailureLabel(item.failureType), robotDomainLabels[item.domain] || item.domain, item.count];
  }), '暂无失败样本');
  const right = robotAdd(columns, 'div');
  robotAdd(right, 'h3', '', '环境对照');
  robotTable(right, ['环境', '总数', '成功', '成功率', 'P50', 'P95'], summary.byEnvironment.map(function (item) {
    return [robotEnvironmentLabels[item.environment] || item.environment, item.total, item.succeeded, robotPercent(item.successRate), robotDuration(item.p50Ms), robotDuration(item.p95Ms)];
  }), '暂无环境样本');
}
function robotRenderEpisodes() {
  const root = document.getElementById('episodes');
  if (!root) return;
  root.replaceChildren();
  const panel = robotAdd(root, 'section', 'panel');
  const head = robotAdd(panel, 'div', 'panel-head');
  const info = robotAdd(head, 'div');
  robotAdd(info, 'h2', '', 'Episode 回执');
  robotAdd(info, 'p', 'hint', '点击“查看”定位失败环节并确认归因；列表按接收时间倒序。');
  const rows = robotState.episodes.map(function (episode) {
    const action = robotEl('button', 'btn small', robotState.selectedId === episode.episodeId ? '已选中' : '查看');
    action.type = 'button';
    action.disabled = robotState.busy;
    action.addEventListener('click', function () { void robotSelectEpisode(episode.episodeId); });
    const failure = episode.confirmedFailureType || episode.failureType;
  const badge = robotEl('span', 'badge' + (episode.status === 'succeeded' ? ' good' : ' bad'), robotStatusLabels[episode.status] || episode.status);
    return [
      { node: badge },
      episode.episodeId,
      robotEnvironmentLabels[episode.environment] || episode.environment,
      episode.skillId + '@' + episode.skillVersion,
      episode.policyVersion || '—',
      failure ? robotFailureLabel(failure) : '—',
      failure ? robotLayerLabel(episode.confirmedFailureLayer || episode.failureLayer || robotDefaultLayer(failure)) : '—',
      episode.confirmedFailureType ? '人工确认' : (failure ? '上报' : '—'),
      episode.recoveryCount,
      robotDuration(episode.durationMs),
      { node: action },
    ];
  });
  const lines = robotTable(panel, ['状态', 'Episode', '环境', '技能/版本', '策略版本', '失败类型', '失败层', '归因来源', '恢复次数', '耗时', '操作'], rows, '还没有 Episode 回执。机器人侧完成技能契约登记后通过上报接口写入。');
  if (lines && robotState.selectedId) {
    robotState.episodes.forEach(function (episode, index) { if (episode.episodeId === robotState.selectedId && lines[index]) lines[index].className = 'selected-row'; });
  }
}
function robotRenderDetail() {
  const root = document.getElementById('detail');
  if (!root) return;
  root.replaceChildren();
  const episode = robotState.episodes.find(function (item) { return item.episodeId === robotState.selectedId; });
  if (!episode) return;
  const panel = robotAdd(root, 'section', 'panel');
  const head = robotAdd(panel, 'div', 'panel-head');
  const info = robotAdd(head, 'div');
  robotAdd(info, 'h2', '', 'Episode 详情 · ' + episode.episodeId);
  robotAdd(info, 'p', 'hint', '演练与排查依据：以下字段来自上报回执与人工确认，不含原始载荷。');
  const badge = robotEl('span', 'badge' + (episode.status === 'succeeded' ? ' good' : ' bad'), robotStatusLabels[episode.status] || episode.status);
  head.appendChild(badge);
  const facts = robotAdd(panel, 'div', 'facts');
  const entries = [
    ['任务', episode.taskId || '—'],
    ['机器人', episode.robotId],
    ['技能版本', episode.skillId + '@' + episode.skillVersion],
    ['策略 / 模型版本', episode.policyVersion || '—'],
    ['环境', robotEnvironmentLabels[episode.environment] || episode.environment],
    ['数据来源', episode.dataSource ? ((robotDataSourceLabels[episode.dataSource] || episode.dataSource) + ' (' + episode.dataSource + ')') : '—'],
    ['场景配对键', episode.scenarioKey || '—'],
    ['模型哈希', episode.modelHash || '—'],
    ['仿真 harness / seed', (episode.simHarnessVersion || '—') + ' / ' + (episode.simSeed || '—')],
    ['开始时间', robotTime(episode.startedAt)],
    ['结束时间', robotTime(episode.endedAt)],
    ['恢复 / 尝试', episode.recoveryCount + ' / ' + episode.attempts],
    ['Trace', episode.traceId ? episode.traceId + (episode.spanId ? ' / ' + episode.spanId : '') : '—'],
    ['上报失败类型', episode.failureType ? robotFailureLabel(episode.failureType) : '—'],
    ['生效失败类型', (episode.confirmedFailureType || episode.failureType) ? robotFailureLabel(episode.confirmedFailureType || episode.failureType) : '—'],
    ['上报失败层', episode.failureLayer ? robotLayerLabel(episode.failureLayer) : '—'],
    ['生效失败层', robotEffectiveLayer(episode) ? robotLayerLabel(robotEffectiveLayer(episode)) : '—'],
    ['生效归因域', episode.confirmedFailureDomain || episode.failureDomain || '—'],
    ['人工确认时间', episode.confirmedAt ? robotTime(episode.confirmedAt) : '—'],
    ['接收时间', robotTime(episode.receivedAt)],
  ];
  entries.forEach(function (item) {
    const fact = robotAdd(facts, 'div', 'fact');
    robotAdd(fact, 'div', 'fact-label', item[0]);
    robotAdd(fact, 'div', 'fact-value', item[1]);
  });
  robotAdd(panel, 'h3', '', '契约级参数');
  robotAdd(panel, 'pre', 'code', episode.params && Object.keys(episode.params).length ? JSON.stringify(episode.params, null, 2) : '未记录参数');
  robotAdd(panel, 'h3', '', '资产引用');
  robotTable(panel, ['资产 ID', '类型', 'SHA-256'], (episode.assetRefs || []).map(function (asset) {
    return [asset.assetId, asset.kind, asset.sha256 || '—'];
  }), '未登记资产引用');
  robotAdd(panel, 'h3', '', '分层耗时与跨层事件');
  robotAdd(panel, 'pre', 'code', JSON.stringify({
    layerLatencyMs: episode.layerLatencyMs || {},
    crossLayerEvents: episode.crossLayerEvents || { replans: 0, takeovers: 0, safetyStops: 0 },
  }, null, 2));
  robotAdd(panel, 'h3', '', '双向血缘');
  const lineage = robotState.lineage && robotState.lineage.episodeId === episode.episodeId ? robotState.lineage : null;
  if (!lineage) {
    robotAdd(panel, 'p', 'hint', '正在加载血缘或暂无血缘信息。');
  } else {
    robotTable(panel, ['冻结快照', '名称', '内容哈希', '创建时间'], (lineage.snapshots || []).map(function (item) {
      return [item.snapshotId, item.name, item.contentHash, robotTime(item.createdAt)];
    }), '未进入任何冻结数据集快照。');
    if ((lineage.benchmarks || []).length) {
      robotTable(panel, ['Benchmark', '名称', '基线策略', '运行数', '最近门禁', '最近候选'], lineage.benchmarks.map(function (item) {
        const latest = item.latestRun;
        return [item.benchmarkId, item.name, item.baselinePolicyVersion, item.runCount, latest ? (robotGateLabels[latest.gate.decision] || latest.gate.decision) : '未运行', latest ? latest.candidatePolicyVersion : '—'];
      }), '暂无关联 Benchmark');
    }
    if ((lineage.perceptionDiagnoses || []).length) {
      robotAdd(panel, 'div', 'lineage', '关联感知诊断：' + lineage.perceptionDiagnoses.map(function (item) { return item.diagnosisId + '（' + (robotVerdictLabels[item.verdict] || item.verdict) + '）'; }).join(' · '));
    }
  }
  if (episode.status === 'succeeded') return;
  if (episode.confirmedFailureType) {
    robotAdd(panel, 'div', 'lineage', '人工确认：' + robotFailureLabel(episode.confirmedFailureType) + ' · 失败层 ' + robotLayerLabel(episode.confirmedFailureLayer || robotDefaultLayer(episode.confirmedFailureType)) + ' · 归因域 ' + (robotDomainLabels[episode.confirmedFailureDomain] || episode.confirmedFailureDomain || '—') + ' · 确认值优先于上报值，且不可重复确认。');
    return;
  }
  robotAdd(panel, 'h3', '', '人工确认失败归因');
  if (robotState.readOnly) robotAdd(panel, 'p', 'hint', '当前为只读访问，不能提交确认。');
  const form = robotAdd(panel, 'div', 'actions');
  const failureTypes = robotState.capabilities && robotState.capabilities.failureTypes ? robotState.capabilities.failureTypes : [];
  const defaultType = episode.failureType || (failureTypes[0] && failureTypes[0].failureType) || 'unknown';
  let selectedType = defaultType;
  function defaultDomain(type) {
    const found = failureTypes.find(function (item) { return item.failureType === type; });
    return found ? found.defaultDomain : 'unknown';
  }
  let selectedDomain = defaultDomain(selectedType);
  let selectedLayer = episode.failureLayer || robotDefaultLayer(selectedType);
  const typeOptions = failureTypes.map(function (item) { return [item.failureType, robotFailureLabels[item.failureType] || item.failureType]; });
  const domainOptions = Object.keys(robotDomainLabels).map(function (key) { return [key, robotDomainLabels[key] + ' (' + key + ')']; });
  const layerOptions = ['task', 'policy', 'control', 'unknown'].map(function (key) { return [key, robotLayerLabels[key] + ' (' + key + ')']; });
  const layerField = robotSelect('失败发生层', selectedLayer, layerOptions, function (value) { selectedLayer = value; }, robotState.busy || robotState.readOnly);
  const layerSelect = layerField.control;
  const typeField = robotSelect('确认失败类型', selectedType, typeOptions, function (value) {
    selectedType = value;
    selectedDomain = defaultDomain(value);
    domainSelect.value = selectedDomain;
    selectedLayer = robotDefaultLayer(value);
    layerSelect.value = selectedLayer;
  }, robotState.busy || robotState.readOnly);
  const domainField = robotSelect('归因域（可选覆盖）', selectedDomain, domainOptions, function (value) { selectedDomain = value; }, robotState.busy || robotState.readOnly);
  const domainSelect = domainField.control;
  form.appendChild(typeField);
  form.appendChild(layerField);
  form.appendChild(domainField);
  const submit = robotAdd(form, 'button', 'btn primary', '确认归因');
  submit.type = 'button';
  submit.disabled = robotState.busy || robotState.readOnly;
  submit.addEventListener('click', function () { robotConfirm(episode, selectedType, selectedDomain, selectedLayer, submit); });
  robotAdd(form, 'span', 'hint', '确认后写入人工标签，不覆盖上报值，不自动重试或处置。');
}
function robotRenderFunnel() {
  const root = document.getElementById('funnel');
  if (!root) return;
  root.replaceChildren();
  const summary = robotState.summary;
  if (!summary || !summary.funnel) return;
  const funnel = summary.funnel;
  const panel = robotAdd(root, 'section', 'panel');
  const head = robotAdd(panel, 'div', 'panel-head');
  const info = robotAdd(head, 'div');
  robotAdd(info, 'h2', '', '闭环转化漏斗');
  robotAdd(info, 'p', 'hint', '看转化率而不是只看总量：上报 → 失败 → 人工确认 → 含证据 → 可复现样本。可复现要求已确认、有 scenarioKey/policyVersion/资产引用，仿真样本还需 harness 版本与 seed。');
  const columns = robotAdd(panel, 'div', 'two-col');
  const left = robotAdd(columns, 'div');
  robotAdd(left, 'h3', '', '失败样本转化');
  robotTable(left, ['阶段', '数量', '占失败比例'], [
    ['上报 Episode', funnel.total, '—'],
    ['失败 Episode', funnel.failures, robotRatio(funnel.total ? funnel.failures / funnel.total : null)],
    ['人工确认失败', funnel.confirmedFailures, robotRatio(funnel.confirmedRate)],
    ['含资产证据的失败', funnel.failuresWithAssets, robotRatio(funnel.failures ? funnel.failuresWithAssets / funnel.failures : null)],
    ['可复现失败样本', funnel.reproducibleFailures, robotRatio(funnel.reproducibleRate)],
  ], '暂无样本');
  const right = robotAdd(columns, 'div');
  robotAdd(right, 'h3', '', '溯源字段覆盖');
  const provenance = funnel.provenance || {};
  robotTable(right, ['字段', '覆盖数', '覆盖率'], [
    ['策略版本 policyVersion', provenance.withPolicyVersion || 0, robotRatio(funnel.total ? (provenance.withPolicyVersion || 0) / funnel.total : null)],
    ['模型哈希 modelHash', provenance.withModelHash || 0, robotRatio(funnel.total ? (provenance.withModelHash || 0) / funnel.total : null)],
    ['场景配对键 scenarioKey', provenance.withScenarioKey || 0, robotRatio(funnel.total ? (provenance.withScenarioKey || 0) / funnel.total : null)],
    ['资产引用 assetRefs', provenance.withAssets || 0, robotRatio(funnel.total ? (provenance.withAssets || 0) / funnel.total : null)],
  ], '暂无溯源样本');
}
function robotRenderLayers() {
  const root = document.getElementById('layers');
  if (!root) return;
  root.replaceChildren();
  const summary = robotState.summary;
  if (!summary) return;
  const panel = robotAdd(root, 'section', 'panel');
  const head = robotAdd(panel, 'div', 'panel-head');
  const info = robotAdd(head, 'div');
  robotAdd(info, 'h2', '', '分层观测');
  robotAdd(info, 'p', 'hint', 'Sys 2 任务决策 / Sys 1 动作策略 / Sys 0 全身运控；端侧只上报聚合计数与耗时，不上传高频原始流。');
  const columns = robotAdd(panel, 'div', 'two-col');
  const left = robotAdd(columns, 'div');
  robotAdd(left, 'h3', '', '失败层分布');
  robotTable(left, ['失败层', '次数'], (summary.failureLayers || []).map(function (item) {
    return [robotLayerLabel(item.layer), item.count];
  }), '暂无失败层样本');
  const right = robotAdd(columns, 'div');
  robotAdd(right, 'h3', '', '报告的分层耗时');
  robotTable(right, ['环境', '层', '样本', '平均耗时'], (summary.layerLatency || []).map(function (item) {
    return [robotEnvironmentLabels[item.environment] || item.environment, robotLayerLabel(item.layer), item.samples, robotDuration(item.avgMs)];
  }), '暂无分层耗时');
  const cross = summary.crossLayer || { replans: 0, takeovers: 0, safetyStops: 0, episodesWithIntervention: 0 };
  robotAdd(panel, 'div', 'lineage', '跨层事件：重规划 ' + cross.replans + ' 次 · 人工/安全接管 ' + cross.takeovers + ' 次 · 安全拦截 ' + cross.safetyStops + ' 次 · 涉及 ' + cross.episodesWithIntervention + ' 条 Episode');
}
function robotRenderPairs() {
  const root = document.getElementById('pairs');
  if (!root) return;
  root.replaceChildren();
  const summary = robotState.summary;
  if (!summary) return;
  const panel = robotAdd(root, 'section', 'panel');
  robotAdd(panel, 'h2', '', '同场景 sim / real 对照');
  robotAdd(panel, 'p', 'hint', '仅当同一 scenarioKey 在仿真与真机均有样本时出现；差值 = 真机成功率 − 仿真成功率。');
  robotTable(panel, ['场景配对键', '仿真样本', '仿真成功率', '仿真均耗时', '真机样本', '真机成功率', '真机均耗时', '成功率差值'], summary.simRealPairs.map(function (pair) {
    return [pair.scenarioKey, pair.sim.total, robotPercent(pair.sim.successRate), robotDuration(pair.sim.avgDurationMs), pair.real.total, robotPercent(pair.real.successRate), robotDuration(pair.real.avgDurationMs), pair.successRateDelta === null ? '—' : (Math.round(pair.successRateDelta * 1000) / 10 + ' pp')];
  }), '暂无同场景 sim / real 配对样本');
}
function robotRenderSkills() {
  const root = document.getElementById('skills');
  if (!root) return;
  root.replaceChildren();
  const panel = robotAdd(root, 'section', 'panel');
  const head = robotAdd(panel, 'div', 'panel-head');
  const info = robotAdd(head, 'div');
  robotAdd(info, 'h2', '', '已登记技能契约');
  robotAdd(info, 'p', 'hint', '契约仅登记声明：参数、前置条件、错误码、超时重试与安全限位；平台不执行、不校验限位。');
  robotTable(panel, ['技能', '版本', '展示名', '超时', '重试', '安全声明', '错误码数', '登记时间'], robotState.skills.map(function (skill) {
    return [
      skill.skillId,
      skill.version,
      skill.displayName || '—',
      skill.timeoutMs + ' ms',
      '最多 ' + skill.retry.maxAttempts + ' 次' + (skill.retry.idempotent ? ' · 幂等' : ''),
      skill.safety.approval + (skill.safety.emergencyStop ? ' · 急停' : ''),
      skill.errorCodes.length,
      robotTime(skill.registeredAt),
    ];
  }), '还没有技能契约。机器人侧先向技能接口登记契约，Episode 必须引用已登记版本。');
  robotState.skills.forEach(function (skill) {
    const details = robotAdd(panel, 'details', '');
    robotAdd(details, 'summary', 'hint', '查看 ' + skill.skillId + '@' + skill.version + ' 契约声明');
    const view = Object.assign({}, skill);
    delete view.contentHash;
    delete view.registeredAt;
    delete view.registeredBy;
    robotAdd(details, 'pre', 'code', JSON.stringify(view, null, 2));
  });
}
function robotRenderSnapshots() {
  const root = document.getElementById('snapshots');
  if (!root) return;
  root.replaceChildren();
  const panel = robotAdd(root, 'section', 'panel');
  const head = robotAdd(panel, 'div', 'panel-head');
  const info = robotAdd(head, 'div');
  robotAdd(info, 'h2', '', '冻结数据集快照');
  robotAdd(info, 'p', 'hint', '按显式 Episode 或过滤条件冻结当前回执；内容哈希固定、不可修改，可供 Benchmark 复现与外部投影。');
  robotTable(panel, ['快照', '名称', '选择方式', 'Episode 数', '内容哈希', '源修订', '创建时间'], robotState.snapshots.map(function (item) {
    const selection = item.selection && item.selection.kind === 'filter' ? '过滤条件' : '显式 ID';
    return [item.snapshotId, item.name, selection, item.episodeCount, item.contentHash, item.sourceRevision, robotTime(item.createdAt)];
  }), '还没有冻结快照。通过上报接口冻结失败样本为不可变数据集。');
}
function robotRenderBenchmarks() {
  const root = document.getElementById('benchmarks');
  if (!root) return;
  root.replaceChildren();
  const panel = robotAdd(root, 'section', 'panel');
  const head = robotAdd(panel, 'div', 'panel-head');
  const info = robotAdd(head, 'div');
  robotAdd(info, 'h2', '', 'Benchmark 与回归门禁');
  robotAdd(info, 'p', 'hint', '在冻结快照上对照基线策略与候选策略；平台只计算成功率、失败模式、恢复次数、延迟差值与门禁判定，不执行策略。');
  robotTable(panel, ['Benchmark', '名称', '快照', '基线策略', '最近候选', '门禁', '成功率差值', 'P95 差值', '运行数', '创建时间'], robotState.benchmarks.map(function (item) {
    const latest = item.latestRun;
    const gate = latest ? latest.gate : null;
    const gateBadge = latest ? robotEl('span', 'badge' + (gate.decision === 'pass' ? ' good' : gate.decision === 'fail' ? ' bad' : ''), robotGateLabels[gate.decision] || gate.decision) : '未运行';
    const successDelta = latest && latest.delta && latest.delta.successRate !== null && latest.delta.successRate !== undefined ? (Math.round(latest.delta.successRate * 1000) / 10 + ' pp') : '—';
    const p95Delta = latest && latest.delta && latest.delta.p95Ms !== null && latest.delta.p95Ms !== undefined ? robotDuration(latest.delta.p95Ms) : '—';
    return [item.benchmarkId, item.name, item.snapshotId, item.baselinePolicyVersion, latest ? latest.candidatePolicyVersion : '—', { node: gateBadge }, successDelta, p95Delta, item.runCount, robotTime(item.createdAt)];
  }), '还没有 Benchmark 定义。先冻结快照，再创建固定基线与阈值的门禁。');
  robotState.benchmarks.forEach(function (item) {
    const latest = item.latestRun;
    if (!latest) return;
    const reasons = latest.gate && latest.gate.reasons && latest.gate.reasons.length ? latest.gate.reasons.map(function (reason) { return reason.code + '：' + reason.detail; }).join('；') : '无门禁告警';
    const newTypes = latest.newFailureTypes && latest.newFailureTypes.length ? '新增失败类型：' + latest.newFailureTypes.join('、') : '';
    const line = latest.benchmarkId + ' · ' + latest.candidatePolicyVersion + ' · ' + (robotGateLabels[latest.gate.decision] || latest.gate.decision) + ' · ' + reasons + (newTypes ? ' · ' + newTypes : '');
    robotAdd(panel, 'div', 'lineage', line);
  });
}
function robotRenderDiagnoses() {
  const root = document.getElementById('diagnoses');
  if (!root) return;
  root.replaceChildren();
  const panel = robotAdd(root, 'section', 'panel');
  const head = robotAdd(panel, 'div', 'panel-head');
  const info = robotAdd(head, 'div');
  robotAdd(info, 'h2', '', '感知诊断回执');
  robotAdd(info, 'p', 'hint', '视觉工坊等感知诊断结果（结论、质量标记、标量指标、帧哈希）映射到闭合失败分类；不接收原始帧。');
  robotTable(panel, ['诊断', '来源', '结论', '映射失败类型', '质量标记', '帧哈希', '调整轮次', '目标达成', '接收时间'], robotState.diagnoses.map(function (item) {
    return [
      item.diagnosisId,
      item.source,
      robotVerdictLabels[item.verdict] || item.verdict,
      item.failureType ? robotFailureLabel(item.failureType) : '—',
      (item.qualityFlags || []).join('、') || '—',
      item.frameHash ? item.frameHash.slice(0, 12) + '…' : '—',
      item.adjustments,
      item.goalSatisfied ? '是' : '否',
      robotTime(item.receivedAt),
    ];
  }), '还没有感知诊断回执。视觉工坊 AI 调试结束时自动写入。');
}
function robotRender() {
  const readOnly = document.getElementById('readOnlyNotice');
  if (readOnly) readOnly.hidden = !robotState.readOnly;
  const refresh = document.getElementById('refresh');
  if (refresh) refresh.disabled = robotState.loading || robotState.busy;
  robotRenderFilters();
  robotRenderSummary();
  robotRenderFunnel();
  robotRenderEpisodes();
  robotRenderDetail();
  robotRenderLayers();
  robotRenderPairs();
  robotRenderSnapshots();
  robotRenderBenchmarks();
  robotRenderDiagnoses();
  robotRenderSkills();
}
async function robotSelectEpisode(episodeId) {
  if (robotState.busy) return;
  robotState.selectedId = episodeId;
  robotState.lineage = null;
  robotFeedback('', true);
  robotRender();
  try {
    robotState.lineage = await robotRequest('/episodes/' + encodeURIComponent(episodeId) + '/lineage');
  } catch {
    robotState.lineage = null;
  }
  robotRender();
}
async function robotReload() {
  if (robotState.loading || robotState.busy) return;
  robotState.error = '';
  robotState.loading = true;
  robotRender();
  try {
    const episodeQuery = robotQueryString();
    const summaryQuery = robotSummaryQuery();
    const results = await Promise.all([
      robotRequest('/skills'),
      robotRequest('/episodes' + episodeQuery),
      robotRequest('/summary' + summaryQuery),
      robotRequest('/snapshots'),
      robotRequest('/benchmarks'),
      robotRequest('/perception-diagnoses?limit=50'),
    ]);
    robotState.skills = results[0].skills || [];
    robotState.episodes = results[1].episodes || [];
    robotState.revision = results[1].revision || 0;
    robotState.summary = results[2].summary || null;
    robotState.snapshots = results[3].snapshots || [];
    robotState.benchmarks = results[4].benchmarks || [];
    robotState.diagnoses = results[5].diagnoses || [];
    const stillThere = robotState.episodes.some(function (item) { return item.episodeId === robotState.selectedId; });
    if (!stillThere) robotState.selectedId = robotState.episodes.length ? robotState.episodes[0].episodeId : '';
    robotState.lineage = null;
    if (robotState.selectedId) {
      try {
        robotState.lineage = await robotRequest('/episodes/' + encodeURIComponent(robotState.selectedId) + '/lineage');
      } catch {
        robotState.lineage = null;
      }
    }
  } catch (error) {
    robotState.error = String(error.message || error);
    robotFeedback(robotState.error, false);
  } finally {
    robotState.loading = false;
    robotRender();
  }
}
async function robotLoad(manual) {
  if (!robotState.capabilities) {
    try {
      const data = await robotRequest('/capabilities');
      robotState.capabilities = data.capabilities || null;
      robotState.readOnly = Boolean(data.readOnly || (data.capabilities && data.capabilities.readOnly));
    } catch (error) {
      robotState.error = String(error.message || error);
      robotFeedback(robotState.error, false);
      return;
    }
  }
  if (manual) robotFeedback('', true);
  await robotReload();
}
async function robotConfirm(episode, failureType, failureDomain, failureLayer, button) {
  if (robotState.busy || robotState.loading || robotState.readOnly) return;
  robotState.busy = true;
  if (button) button.disabled = true;
  robotFeedback('', true);
  try {
    const data = await robotRequest('/episodes/' + encodeURIComponent(episode.episodeId) + '/classification', {
      method: 'POST',
      body: JSON.stringify({ expectedRevision: robotState.revision, failureType: failureType, failureDomain: failureDomain, failureLayer: failureLayer }),
    });
    robotState.revision = data.revision || robotState.revision;
    robotFeedback('已确认 ' + episode.episodeId + ' 的失败归因为 ' + (robotFailureLabels[failureType] || failureType) + '（' + robotLayerLabel(failureLayer) + '）。', true);
    robotState.busy = false;
    await robotReload();
  } catch (error) {
    robotState.busy = false;
    robotFeedback(String(error.message || error), false);
    if (error.status === 409) await robotReload();
    else robotRender();
  }
}
(function robotInit() {
  const consoleLink = document.getElementById('consoleLink');
  if (consoleLink) consoleLink.href = robotBase + '/ops-observability';
  const visionLink = document.getElementById('visionLink');
  if (visionLink) visionLink.href = robotBase + '/ops-observability/vision-workshop';
  const refresh = document.getElementById('refresh');
  if (refresh) refresh.addEventListener('click', function () { robotLoad(true); });
  robotRender();
  void robotLoad(false);
})();
`;
