import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Script, runInNewContext } from 'node:vm';
import { workbenchDirectory, DIRECTORY_SCRIPT } from './observability-page-directory.js';
import { COMPARISON_SCRIPT } from './observability-page-comparison.js';
import { SIMPLIFY_SCRIPT } from './observability-page-simplify.js';
import { OPS_OBSERVABILITY_HTML as html } from './observability-page.js';
import { getObservabilityPageAssets } from './observability-page-assets.js';

test('every workspace leaf is indexed once, including nested routes and old names', () => {
  const pages = Object.values(workbenchDirectory).flat();
  const index = new Map(pages.map(row => [row[0], row]));
  assert.equal(index.size, pages.length);
  assert.equal(new Set(pages.map(row => row[1])).size, pages.length);
  const literal = html.match(/const viewModuleChildren = (\{[\s\S]*?\n\s*\});/)?.[1];
  assert.ok(literal);
  const children = runInNewContext('(' + literal + ')') as Record<string, string[]>;
  for (const [, key] of html.matchAll(/<section id="view-([\w-]+)"/g)) {
    for (const leaf of children[key]?.map(child => key + '/' + child) || [key]) {
      assert.ok(index.has(leaf), leaf);
    }
  }
  for (const [, leaf] of html.matchAll(/ data-module-tab="([\w/-]+)"/g)) assert.ok(index.has(leaf), leaf);
  assert.deepEqual(workbenchDirectory['常用'].map(row => row[0]), ['overview','alerts/center','actions','investigate','service-levels']);
  for(const [route,oldName] of [['actions','事故副驾待办'],['service-levels','错误预算'],['signals/logs','日志查询'],['platform/general','平台配置']]){
    assert.ok(index.get(route)?.join(' ').includes(oldName));
  }
});

test('shipped assets include the directory and preserve the existing router and controls', () => {
  const assets = getObservabilityPageAssets();
  const js = assets.js.raw.toString();
  for(const source of [DIRECTORY_SCRIPT,COMPARISON_SCRIPT,SIMPLIFY_SCRIPT]){
    new Script(source);
    assert.ok(js.includes(source));
    assert.doesNotMatch(source,/\b(?:fetch|XMLHttpRequest|innerHTML|localStorage|sessionStorage)\b/);
  }
  assert.match(assets.css.raw.toString(),/#calmRail/);
  assert.match(assets.htmlShellTemplate,/id="moduleTabs"/);
});

test('directory respects the router, role restrictions and unavailable modules', () => {
  const start=DIRECTORY_SCRIPT.indexOf('function permitted(');
  const end=DIRECTORY_SCRIPT.indexOf('\n        }',start);
  assert.ok(start>0&&end>start);
  const predicate=DIRECTORY_SCRIPT.slice(start,end+10);
  const env={
    external:{}, document:{body:{classList:{contains:()=>false}}}, opsTenantMode:false, opsMemberMode:false, viewNames:['overview','alerts'],
    resolveViewRequest:(key:string)=>({name:key.split('/')[0],source:key==='alerts/other'?'alerts/center':key}),
    $:(id:string)=>id==='view-alerts',commandAllowed:({view}:{view:string})=>view!=='alerts/rules',
  };
  const allowed=runInNewContext('('+predicate+')',env) as (key:string)=>boolean;
  assert.equal(allowed('alerts/center'),true);
  for(const key of ['alerts/other','alerts/rules','overview','unknown'])assert.equal(allowed(key),false);
  env.opsMemberMode=true;
  assert.equal(allowed('actions'),false);
  env.opsMemberMode=false;env.opsTenantMode=true;
  assert.equal(allowed('alerts/center'),false);
});

test('text brand is shared by header and login, rule names are distinct and searchable by former names', () => {
  assert.match(html, /class="diting-wordmark">地听</);
  assert.doesNotMatch(html, /ditingBrandLogo|elephant-orange|diting-brand-logo/);
  const rows = workbenchDirectory['告警设置'];
  assert.ok(rows.some(([route, label, aliases]) => route === 'alerts/rules' && label === '内置告警规则' && aliases.includes('告警策略')));
  assert.ok(rows.some(([route, label, aliases]) => route === 'alerts/strategies' && label === '自定义告警规则' && aliases.includes('自定义策略')));
});

test('objective readings distinguish missing samples, exhausted budgets and near-perfect service', () => {
  const start = COMPARISON_SCRIPT.indexOf('function objectiveReading(');
  const end = COMPARISON_SCRIPT.indexOf('function displayObjectives(', start);
  assert.ok(start > 0 && end > start);
  const read = runInNewContext('(' + COMPARISON_SCRIPT.slice(start, end) + ')');
  const healthy = {status:'healthy',targetPercent:99.9,compliancePercent:99.9959,minimumSamples:10,sampleCount:100,burnRate:{fast:0,slow:null}};
  assert.equal(read(healthy).value, '99.9959%');
  assert.equal(read(healthy).fast, 0);
  assert.equal(read(healthy).slow, null);
  for (const patch of [{status:'no_data'}, {compliancePercent:null}, {dataAvailable:false}, {sampleCount:9}, {status:'unknown'}]) {
    const row = read({...healthy,...patch});
    assert.equal(row.value, '—');
    assert.equal(row.category, '样本不足');
    assert.equal(row.delta, null);
  }
  for (const status of ['budget_exhausted','sla_breached']) {
    const row = read({...healthy,status,compliancePercent:99.8999});
    assert.equal(row.category, '未达标');
    assert.equal(row.value, '99.8999%');
    assert.ok(row.delta > 0);
  }
  assert.equal(read({...healthy,status:'at_risk'}).category, '预算告急');
});

test('desktop shortcuts target known routes and recheck permissions at the destination', () => {
  const snippet = DIRECTORY_SCRIPT.slice(DIRECTORY_SCRIPT.indexOf('function canJump('),
    DIRECTORY_SCRIPT.indexOf('function jump('));
  const context = {
    desktop: { matches: true },
    permitted: (route: string) => route !== 'unavailable',
    gatewayPlatformAvailable: () => false,
  };
  const canJump = runInNewContext('(' + snippet.trim() + ')', context) as (item: { view: string }) => boolean;
  assert.equal(canJump({ view: 'database' }), true);
  assert.equal(canJump({ view: 'gateway/overview' }), false);
  context.gatewayPlatformAvailable = () => true;
  assert.equal(canJump({ view: 'gateway/overview' }), true);
  assert.equal(canJump({ view: 'unavailable' }), false);
  context.desktop.matches = false;
  assert.equal(canJump({ view: 'database' }), false);
});

test('tool suggestions match task aliases without invoking exports or reading rows', () => {
  const raw = DIRECTORY_SCRIPT.slice(DIRECTORY_SCRIPT.indexOf('const shortcutsByIntent='),
    DIRECTORY_SCRIPT.indexOf("const suggestions=add"));
  const search = DIRECTORY_SCRIPT.slice(DIRECTORY_SCRIPT.indexOf('function showIntents('),
    DIRECTORY_SCRIPT.indexOf("let expanded='';"));
  const hits: string[] = [];
  const show = runInNewContext(raw + search + 'showIntents', {
    byRoute: new Map(Object.values(workbenchDirectory).flat().map(row => [row[0], row])),
    desktop: { matches: true }, current: () => 'database',
    canJump: () => true, suggestions: { replaceChildren() { hits.length = 0; } },
    add: (_: unknown, tag: string, cls: string, name: string) => {
      assert.equal(tag, 'button'); hits.push(name); return { dataset: {} };
    },
  }) as (q: string) => void;
  for (const [q, label] of [['数据库 外键','表关系图'],['autovacuum','表维护状态'],
    ['csv','导出表清单'],['网关回执','网关检查详情'],['路由回退','网关请求质量']]) {
    show(q);
    assert.deepEqual(hits, [label]);
  }
  show('不存在的操作');
  assert.equal(hits.length, 0);
  const jump = DIRECTORY_SCRIPT.slice(DIRECTORY_SCRIPT.indexOf('function jump('), DIRECTORY_SCRIPT.indexOf('function showIntents('));
  assert.doesNotMatch(jump, /target\.click|exportDatabaseTable|openDatabaseTableDetail/);
});
