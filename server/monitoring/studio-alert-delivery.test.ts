/**
 * 告警投递深链回归：「查看看板」入口（飞书卡按钮 / {{dashboardUrl}} 模板变量 /
 * webhook payload）必须携带 #alert=<key> 深链，看板端解析后直达该策略的告警详情。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AlertConfig } from './alert-config.js';
import {
  alertDetailDeepLink,
  buildFeishuAlertCard,
} from './studio-alert-delivery.js';
import type { AlertTransition } from './studio-alert-state.js';

const config = {
  global: { environmentLabel: 'production / 47110' },
  notification: {
    titlePrefix: 'RDK Studio',
    actionGuide: '查看看板、服务日志与依赖健康状态。',
    dashboardUrl: 'http://127.0.0.1:47110/ops-observability#alerts',
  },
} as unknown as AlertConfig;

const transition: AlertTransition = {
  kind: 'opened',
  key: 'nginx-5xx-log',
  title: 'Nginx 5xx 日志异常',
  severity: 'critical',
  summary: '5 分钟内 Nginx 5xx 18 次（502/503/504 共 15 次）',
  at: '2026-09-24T07:22:03.000Z',
  firstSeenAt: '2026-09-24T07:21:03.000Z',
  failureStreak: 2,
};

function cardElements(card: Record<string, unknown>): Array<Record<string, unknown>> {
  const body = card.body as { elements?: Array<Record<string, unknown>> } | undefined;
  return body?.elements ?? (card.elements as Array<Record<string, unknown>>);
}

function cardButtons(card: Record<string, unknown>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const walk = (nodes: unknown) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      const rec = node as Record<string, unknown>;
      if (rec.tag === 'button') out.push(rec);
      if (Array.isArray(rec.columns)) walk(rec.columns);
      if (Array.isArray(rec.elements)) walk(rec.elements);
      if (Array.isArray(rec.actions)) walk(rec.actions);
    }
  };
  walk(cardElements(card));
  return out;
}

function buttonUrl(button: Record<string, unknown>): string | undefined {
  const behaviors = button.behaviors as Array<{ type?: string; default_url?: string }> | undefined;
  return behaviors?.find((b) => b.type === 'open_url')?.default_url ?? (button.url as string | undefined);
}

function cardText(card: Record<string, unknown>): string {
  return JSON.stringify(card);
}

test('alertDetailDeepLink：剥离既有锚点后生成 #alert=<key> 深链', () => {
  assert.equal(
    alertDetailDeepLink(config, 'nginx-5xx-log'),
    'http://127.0.0.1:47110/ops-observability#alert=nginx-5xx-log',
  );
});

test('飞书卡采用 Card JSON 2.0，「查看看板」按钮携带 #alert=<key> 深链', () => {
  const card = buildFeishuAlertCard(transition, config);
  assert.equal(card.schema, '2.0');
  const viewButton = cardButtons(card).find(
    (button) =>
      (button.text as { content?: string } | undefined)?.content === '查看看板',
  );
  assert.ok(viewButton, '卡片应包含「查看看板」按钮');
  assert.equal(
    buttonUrl(viewButton),
    'http://127.0.0.1:47110/ops-observability#alert=nginx-5xx-log',
  );
});

test('飞书告警卡的本次时间和首次发现时间使用北京时间，正确跨日', () => {
  const card = buildFeishuAlertCard({
    ...transition,
    at: '2026-11-25T16:00:44.000Z',
    firstSeenAt: '2026-11-25T15:59:44.000Z',
  }, config);
  const text = cardText(card);
  assert.ok(text.includes('2026-11-26 00:00:44 北京时间'));
  assert.ok(text.includes('2026-11-25 23:59:44 北京时间'));
  assert.ok(text.includes('已持续 1 分钟'));
});

test('飞书恢复卡显示北京时间和事故持续时长', () => {
  const card = buildFeishuAlertCard({
    ...transition,
    kind: 'resolved',
    key: 'api-5xx-spike',
    title: '应用错误激增',
    severity: 'warning',
    at: '2026-11-25T12:06:44.000Z',
    durationMinutes: 12,
    successStreak: 3,
  }, config);
  const text = cardText(card);
  assert.ok(text.includes('2026-11-25 20:06:44 北京时间'));
  assert.ok(text.includes('12 分钟'));
  assert.ok(text.includes('连续正常 3 次'));
});

test('飞书告警卡按级别着色，状态徽章与正文保留级别，严重阈值优先', () => {
  const cases = [
    { key: 'llm-token-budget', severity: 'warning', template: 'blue', level: '低级' },
    { key: 'api-5xx-spike', severity: 'warning', template: 'orange', level: '中级' },
    { key: 'llm-token-budget', severity: 'critical', template: 'red', level: '高级' },
  ] as const;
  const statuses = [
    ['opened', ''],
    ['reminder', ' · 持续'],
    ['escalated', ' · 升级'],
  ] as const;
  for (const { key, severity, template, level } of cases) {
    for (const [kind, suffix] of statuses) {
      const card = buildFeishuAlertCard({ ...transition, key, severity, kind }, config);
      const header = card.header as {
        template: string;
        title: { content: string };
        text_tag_list: Array<{ text: { content: string }; color: string }>;
      };
      assert.equal(header.template, template);
      assert.equal(header.text_tag_list[0]?.text.content, `${level}${suffix}`);
      assert.equal(header.text_tag_list[0]?.color, template);
      assert.ok(cardText(card).includes(`<font color='${template}'>${level}</font>`));
    }
  }
});

test('恢复卡与测试卡保留独立的状态徽章且不展示告警级别', () => {
  const recovery = buildFeishuAlertCard({ ...transition, kind: 'resolved' }, config);
  const testCard = buildFeishuAlertCard(transition, config, { forceTest: true });
  for (const [card, template, status] of [[recovery, 'green', '恢复'], [testCard, 'blue', '测试']] as const) {
    const header = card.header as {
      template: string;
      text_tag_list: Array<{ text: { content: string }; color: string }>;
    };
    assert.equal(header.template, template);
    assert.equal(header.text_tag_list[0]?.text.content, status);
    assert.ok(!cardText(card).includes('级别 / 状态'));
  }
});

test('携带监控曲线快照时，飞书告警卡内嵌原生 VChart 图表组件并直达实时 PromQL 曲线', () => {
  const card = buildFeishuAlertCard({
    ...transition,
    key: 'node-memory-pressure',
    title: '本机内存压力',
    metricSnapshot: {
      title: '主机内存使用率',
      unit: '%',
      windowLabel: '近 1 小时',
      source: 'prometheus',
      promql: 'max(100*(1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes))',
      windowMinutes: 60,
      points: [
        { t: '2026-11-30T11:30:00.000Z', v: 70 },
        { t: '2026-11-30T11:45:00.000Z', v: 88 },
        { t: '2026-11-30T12:00:00.000Z', v: 93.5 },
      ],
      threshold: 90,
      criticalThreshold: 95,
    },
  }, config);
  const elements = cardElements(card);
  const chart = elements.find((el) => el.tag === 'chart');
  assert.ok(chart, '应包含原生 chart 组件');
  assert.equal(chart.preview, true);
  assert.ok(cardText(card).includes('监控曲线快照 · 主机内存使用率'));
  assert.ok(cardText(card).includes('93.5%'));
  const metricsBtn = cardButtons(card).find(
    (b) => (b.text as { content?: string })?.content === '查看指标趋势',
  );
  assert.ok(metricsBtn, '有曲线快照时应提供「查看指标趋势」按钮');
  const url = buttonUrl(metricsBtn) ?? '';
  assert.ok(
    url.startsWith('http://127.0.0.1:47110/ops-observability#signals/promql?query='),
    `应直达实时 PromQL 查询而非静态 #metrics，实际：${url}`,
  );
  assert.ok(url.includes('minutes=60'));
  for (const el of elements) {
    if (el.tag === 'column_set') {
      assert.equal('padding' in el, false, 'Feishu Card 2.0 column_set 不允许直接设置 padding');
    }
  }
});

test('不同告警规则的飞书卡按场景生成精准跳转按钮（日志/网关/SLO/自定义策略）', () => {
  const nginxCard = buildFeishuAlertCard(transition, config);
  const nginxBtn = cardButtons(nginxCard).find(
    (b) => (b.text as { content?: string })?.content === '查看 5xx 日志',
  );
  assert.equal(
    buttonUrl(nginxBtn!),
    'http://127.0.0.1:47110/ops-observability#signals/logs?service=rdstudio-access&severity=17&minutes=60',
  );

  const gwCard = buildFeishuAlertCard({ ...transition, key: 'gateway-request-quality' }, config);
  const gwBtn = cardButtons(gwCard).find(
    (b) => (b.text as { content?: string })?.content === '查看网关监控',
  );
  assert.equal(buttonUrl(gwBtn!), 'http://127.0.0.1:47110/ops-observability#gateway');

  const modelCard = buildFeishuAlertCard({ ...transition, key: 'agent-model-target-degraded' }, config);
  const modelBtn = cardButtons(modelCard).find(
    (b) => (b.text as { content?: string })?.content === '查看模型池',
  );
  assert.equal(buttonUrl(modelBtn!), 'http://127.0.0.1:47110/ops-observability#gateway/model-pool');
});
