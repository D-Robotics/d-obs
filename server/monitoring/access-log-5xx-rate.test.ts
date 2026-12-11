import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import {
  DEFAULT_ALERT_CONFIG,
  LOWER_IS_WORSE_ALERT_RULE_KEYS,
  alertConfigFromFileState,
  alertConfigFileStateFromText,
  alertRuleObjectTarget,
  normalizeStoredAlertConfig,
} from './alert-config.js';
import { remediationPlaybooksForRule } from './alert-remediation.js';
import { resolveAlertMonitoringTarget } from './alert-metric-snapshot.js';
import { OPS_OBSERVABILITY_ALERT_DETAIL_SCRIPT } from './observability-page-script-alert-detail.js';
import { OPS_OBSERVABILITY_ALERT_EVIDENCE_SCRIPT } from './observability-page-alert-evidence.js';
import { OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT } from './observability-page-signal-logs.js';
import { OPS_OBSERVABILITY_GATEWAY_SCRIPT } from './observability-page-gateway.js';
import { OPS_OBSERVABILITY_UI_HELPERS_SCRIPT } from './observability-page-script-ui-helpers.js';
import { collectAlertEvidence } from './studio-alert-evidence.js';
import {
  ACCESS_LOG_5XX_RATE_FAILURE_TITLE,
  ACCESS_LOG_5XX_RATE_OBSERVATION_QUERY,
  ACCESS_LOG_5XX_RATE_TITLE,
  type AccessLog5xxRateRow,
  accessLog5xxRateWindow,
  aggregateAccessLog5xxRate,
  buildAccessLog5xxRateObservation,
  collectAccessLog5xxRateObservation,
} from './access-log-5xx-rate.js';
import { ACCESS_LOG_5XX_BODY_PATTERN } from '../observability/ai-ecosystem-logs-store.js';
import { reconcileAlertState, type AlertWorkerState } from './studio-alert-state.js';

type Signature = { method: string; category: string; status: string };

/** 2026-12-11 14:26:37Z（北京时间 22:26:37）：任意一次评估时刻。 */
const NOW = Date.parse('2026-12-11T14:26:37.000Z');
const END = Date.parse('2026-12-11T14:26:00.000Z');
const MINUTE = 60_000;
const WINDOW_LABEL = '最近 10 个整分钟（截至 2026-12-11 22:26:00 北京时间）';
/** 风暴签名：2026-12-10～12-11 生产 503 风暴的主体。 */
const STORM: Signature = { method: 'POST', category: 'api', status: '503' };
/** 平静期出现的另一签名。 */
const CALM: Signature = { method: 'GET', category: 'api', status: '503' };
const OTHER_PAGE: Signature = { method: 'GET', category: 'page', status: '500' };
const NOT_FOUND: Signature = { method: 'GET', category: 'api', status: '404' };

/** 生产峰值桶：10 分钟共 12691 次，单分钟 1268～1271 次。 */
const STORM_MINUTES = [1269, 1270, 1268, 1269, 1271, 1269, 1270, 1268, 1269, 1268];

/**
 * 与 ACCESS_LOG_5XX_RATE_OBSERVATION_QUERY 的返回行同形：列名保持 SQL 别名，
 * received_ms 按 pg 驱动返回 bigint 的形态以字符串给出。minuteIndex = 0 为窗口内最近的一个整分钟。
 */
function group(
  minuteIndex: number,
  count: number,
  signature: Signature | null,
  options: { errorLevel?: boolean; endMs?: number } = {},
): AccessLog5xxRateRow {
  const endMs = options.endMs ?? END;
  return {
    received_ms: String(endMs - (minuteIndex + 1) * MINUTE),
    error_level: options.errorLevel ?? (signature !== null),
    method: signature?.method ?? null,
    category: signature?.category ?? null,
    status: signature?.status ?? null,
    line_count: count,
  };
}

function aggregate(rows: readonly AccessLog5xxRateRow[], endMs = END) {
  return aggregateAccessLog5xxRate(rows, accessLog5xxRateWindow(endMs, 10));
}

function observe(rows: readonly AccessLog5xxRateRow[], endMs = END) {
  return buildAccessLog5xxRateObservation(DEFAULT_ALERT_CONFIG, aggregate(rows, endMs));
}

/** 正常访问：只计入样本量。 */
const background = (minute: number, endMs = END, count = 3_000): AccessLog5xxRateRow =>
  group(minute, count, null, { endMs });

test('访问日志 5xx 速率：窗口以最近一个完整分钟为终点（不含），非法配置回落到 10 分钟', () => {
  assert.deepEqual(accessLog5xxRateWindow(NOW, 10), { startMs: END - 10 * MINUTE, endMs: END });
  assert.equal(accessLog5xxRateWindow(END, 10).endMs, END);
  assert.equal(accessLog5xxRateWindow(END - 1, 10).endMs, END - MINUTE);
  assert.equal(accessLog5xxRateWindow(NOW, 1_440).endMs - accessLog5xxRateWindow(NOW, 1_440).startMs, 1_440 * MINUTE);
  assert.deepEqual(accessLog5xxRateWindow(NOW, Number.NaN), accessLog5xxRateWindow(NOW, 10));
});

test('访问日志 5xx 速率：风暴回放（峰值桶 12691 次）判为异常且级别为严重，摘要给出最高签名与样本量', () => {
  const rows = [
    ...STORM_MINUTES.map((count, minute) => group(minute, count, STORM)),
    // 同一窗口内的平静期签名、正常访问与 4xx。
    ...STORM_MINUTES.map((_count, minute) => group(minute, 6, CALM)),
    ...STORM_MINUTES.map((_count, minute) => background(minute)),
    ...STORM_MINUTES.map((_count, minute) => group(minute, 40, NOT_FOUND, { errorLevel: false })),
  ];
  const result = aggregate(rows);
  assert.equal(result.sampleSize, 12_691 + 60 + 10 * 3_000 + 10 * 40);
  assert.equal(result.errorLines, 12_691 + 60);
  assert.equal(result.fiveXxTotal, 12_691 + 60);
  assert.equal(result.unparsedErrorLines, 0);
  assert.equal(result.truncated, false);
  assert.equal(result.signatures.length, 2);
  assert.equal(result.signatures[1]?.signature, 'GET api 503');
  assert.deepEqual(
    [result.top?.signature, result.top?.count, result.top?.peakPerMinute],
    ['POST api 503', 12_691, 1_271],
  );

  const observation = buildAccessLog5xxRateObservation(DEFAULT_ALERT_CONFIG, result);
  assert.equal(observation.key, 'access-5xx-rate');
  assert.equal(observation.title, ACCESS_LOG_5XX_RATE_TITLE);
  assert.equal(observation.unhealthy, true);
  assert.equal(observation.severity, 'critical');
  assert.equal(observation.unknown, undefined);
  assert.equal(observation.enabled, true);
  assert.equal(observation.openAfter, 2);
  assert.equal(observation.resolveAfter, 3);
  assert.equal(
    observation.summary,
    `${WINDOW_LABEL}入库访问日志 5xx 共 12751 次，最高签名 POST api 503 为 12691 次（单分钟峰值 1271 次）` +
      '；阈值 ≥150 / 严重 ≥1500；窗口内共检查访问日志 43151 行，其中错误级 12751 行',
  );
});

test('访问日志 5xx 速率：平静期回放（10 分钟峰值 68 次）判为正常', () => {
  const rows = [
    ...[6, 14, 6, 6, 7, 6, 5, 6, 6, 6].map((count, minute) => group(minute, count, CALM)),
    ...STORM_MINUTES.map((_count, minute) => background(minute)),
  ];
  const observation = observe(rows);
  assert.equal(observation.unhealthy, false);
  assert.equal(observation.severity, 'warning');
  assert.equal(observation.unknown, undefined);
  assert.match(observation.summary ?? '', /入库访问日志 5xx 共 68 次，最高签名 GET api 503 为 68 次（单分钟峰值 14 次）/);
  assert.match(observation.summary ?? '', /窗口内共检查访问日志 30068 行，其中错误级 68 行$/);
});

test('访问日志 5xx 速率：阈值按单一签名判定，别的签名单独出现时保持正常', () => {
  // 另一签名 10 分钟共 100 次：低于预警阈值 150。
  const below = observe(STORM_MINUTES.map((_count, minute) => group(minute, 10, OTHER_PAGE)));
  assert.equal(below.unhealthy, false);
  assert.equal(below.severity, 'warning');
  assert.match(below.summary ?? '', /入库访问日志 5xx 共 100 次，最高签名 GET page 500 为 100 次/);

  // 多个签名各自都未达阈值时，即使合计超过严重阈值也不触发：口径是单一签名，不是全站总数。
  // 11 个签名各 140 次（每分钟 14 次），合计 1540 次。
  const split = observe(
    Array.from({ length: 11 }, (_value, index) => 500 + index).flatMap((status) =>
      STORM_MINUTES.map((_count, minute) => group(minute, 14, { method: 'GET', category: 'page', status: String(status) })),
    ),
  );
  assert.equal(split.unhealthy, false);
  assert.match(split.summary ?? '', /入库访问日志 5xx 共 1540 次，最高签名 GET page 500 为 140 次/);

  // 同一签名 10 分钟 150 次即达预警，1500 次即达严重。
  const warning = observe(STORM_MINUTES.map((_count, minute) => group(minute, 15, STORM)));
  assert.equal(warning.unhealthy, true);
  assert.equal(warning.severity, 'warning');
  const critical = observe(STORM_MINUTES.map((_count, minute) => group(minute, 150, STORM)));
  assert.equal(critical.unhealthy, true);
  assert.equal(critical.severity, 'critical');
});

test('访问日志 5xx 速率：窗口外的分钟不参与判定，包括更早的整分钟与当前未完整的分钟', () => {
  const rows = [
    ...STORM_MINUTES.map((count, minute) => group(minute, count, STORM)),
    // 窗口起点之前的整分钟：更大的风暴也不计入。
    group(10, 20_000, STORM),
    group(25, 30_000, STORM),
    // 当前未完整的分钟（晚于窗口终点）。
    { ...group(-1, 9_999, STORM), received_ms: String(END + 20_000) },
    // 非法行：负数、非整数与无法识别的时间。
    group(0, -5, STORM),
    group(0, 2.5, STORM),
    { ...group(0, 7_777, STORM), received_ms: 'not-a-time' },
  ];
  const observation = observe(rows);
  assert.equal(observation.unhealthy, true);
  assert.match(observation.summary ?? '', /最高签名 POST api 503 为 12691 次（单分钟峰值 1271 次）/);
  assert.match(observation.summary ?? '', /窗口内共检查访问日志 12691 行，其中错误级 12691 行$/);
});

test('访问日志 5xx 速率：窗口内没有入库访问日志时给出 unknown 观测，且不会关闭仍在异常中的事故', () => {
  const empty = observe([]);
  assert.equal(empty.unhealthy, false);
  assert.equal(empty.unknown, true);
  assert.match(empty.summary ?? '', /^最近 10 个整分钟（截至 2026-12-11 22:26:00 北京时间）窗口内没有入库的访问日志，无法评估 5xx 速率；访问日志采集链路可能中断$/);

  const storm = observe(STORM_MINUTES.map((count, minute) => group(minute, count, STORM)));
  let state: AlertWorkerState = { version: 1, keys: {} };
  state = reconcileAlertState(state, [storm], new Date(END - MINUTE)).state;
  const opened = reconcileAlertState(state, [storm], new Date(END));
  assert.equal(opened.transitions[0]?.kind, 'opened');
  const unknown = reconcileAlertState(opened.state, [empty], new Date(END + MINUTE));
  assert.equal(unknown.transitions.length, 0);
  assert.equal(unknown.state.keys['access-5xx-rate']?.active, true);
});

test('访问日志 5xx 速率：错误级但不符合访问记录格式的行与分组截断都在摘要中注明', () => {
  const result = aggregate([
    ...STORM_MINUTES.map((count, minute) => group(minute, count, STORM)),
    group(0, 3, null, { errorLevel: true }),
    group(1, 2, { method: 'POST', category: 'api', status: 'abc' }),
  ]);
  assert.equal(result.unparsedErrorLines, 5);
  assert.equal(result.errorLines, 12_696);
  assert.equal(result.fiveXxTotal, 12_691);
  assert.match(
    buildAccessLog5xxRateObservation(DEFAULT_ALERT_CONFIG, result).summary ?? '',
    /其中错误级 12696 行，另有 5 行错误级日志不符合 5xx 访问记录格式$/,
  );

  const truncated = aggregateAccessLog5xxRate(
    Array.from({ length: 2_000 }, (): AccessLog5xxRateRow => ({
      received_ms: String(END - MINUTE),
      error_level: false,
      method: null,
      category: null,
      status: null,
      line_count: 1,
    })),
    accessLog5xxRateWindow(END, 10),
  );
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.sampleSize, 2_000);
  assert.match(
    buildAccessLog5xxRateObservation(DEFAULT_ALERT_CONFIG, truncated).summary ?? '',
    /；分组结果已达 2000 组上限，计数可能偏低$/,
  );
});

test('访问日志 5xx 速率：采集器用调用方连接池按整分钟窗口查询；查询失败时给出巡检失败观测', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const observation = await collectAccessLog5xxRateObservation(
    {
      query: async (sql, params = []) => {
        calls.push({ sql, params });
        return { rows: STORM_MINUTES.map((count, minute) => group(minute, count, STORM)) };
      },
    },
    DEFAULT_ALERT_CONFIG,
    { nowMs: NOW },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.sql, ACCESS_LOG_5XX_RATE_OBSERVATION_QUERY);
  assert.deepEqual(calls[0]?.params, ['2026-12-11T14:26:00.000Z', 10, ACCESS_LOG_5XX_BODY_PATTERN]);
  assert.match(calls[0]?.sql ?? '', /received_at >= \$1::timestamptz - make_interval\(mins => \$2::int\)/);
  assert.match(calls[0]?.sql ?? '', /received_at < \$1::timestamptz/);
  assert.match(calls[0]?.sql ?? '', /and service = 'rdstudio-access'/);
  assert.match(calls[0]?.sql ?? '', /limit 2000$/);
  assert.equal(observation.unhealthy, true);
  assert.equal(observation.severity, 'critical');

  const failing = await collectAccessLog5xxRateObservation(
    { query: async () => { throw new Error('relation "studio_observability_logs" does not exist token=SECRET'); } },
    DEFAULT_ALERT_CONFIG,
    { nowMs: NOW },
  );
  assert.equal(failing.key, 'access-5xx-rate');
  assert.equal(failing.title, ACCESS_LOG_5XX_RATE_FAILURE_TITLE);
  assert.equal(failing.unhealthy, true);
  assert.equal(failing.severity, 'warning');
  assert.equal(failing.unknown, undefined);
  assert.equal(failing.enabled, true);
  assert.equal(failing.openAfter, 2);
  assert.equal(failing.resolveAfter, 3);
  assert.equal(failing.summary, 'relation "studio_observability_logs" does not exist token=[REDACTED]');
  assert.doesNotMatch(failing.summary ?? '', /SECRET/);

  const empty = await collectAccessLog5xxRateObservation(
    { query: async () => ({ rows: [] }) },
    DEFAULT_ALERT_CONFIG,
    { nowMs: NOW },
  );
  assert.equal(empty.unknown, true);
  assert.equal(empty.unhealthy, false);
});

test('访问日志 5xx 速率：规则停用时给出停用观测且不查询', async () => {
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  config.rules['access-5xx-rate'].enabled = false;
  let queries = 0;
  const observation = await collectAccessLog5xxRateObservation(
    { query: async () => { queries += 1; return { rows: [] }; } },
    config,
    { nowMs: NOW },
  );
  assert.equal(queries, 0);
  assert.equal(observation.key, 'access-5xx-rate');
  assert.equal(observation.title, '访问日志 5xx 速率（按方法·类别·状态）');
  assert.equal(observation.enabled, false);
  assert.equal(observation.unhealthy, false);
  assert.equal(observation.summary, '规则已停用');
});

type Profile = (minute: number) => { storm?: number; calm?: number; other?: number };

/**
 * 逐分钟回放：每分钟评估一次，窗口为截至该分钟的 10 个整分钟（另含每分钟 3000 行正常访问），
 * 观测交给真实状态机。minute 自 0 起计，评估 e 的窗口覆盖 minute e-10 … e-1。
 */
function replay(profile: Profile, evaluations: number) {
  const firstMinute = END - evaluations * MINUTE;
  let state: AlertWorkerState = { version: 1, keys: {} };
  const transitions: Array<{ kind: string; severity: string; evaluation: number; summary: string }> = [];
  const summaries: string[] = [];
  for (let evaluation = 1; evaluation <= evaluations; evaluation += 1) {
    const endMs = firstMinute + evaluation * MINUTE;
    const rows: AccessLog5xxRateRow[] = [];
    for (let minute = 1; minute <= 10; minute += 1) {
      const counts = profile(evaluation - minute);
      if (counts.storm) rows.push(group(minute - 1, counts.storm, STORM, { endMs }));
      if (counts.calm) rows.push(group(minute - 1, counts.calm, CALM, { endMs }));
      if (counts.other) rows.push(group(minute - 1, counts.other, OTHER_PAGE, { endMs }));
      rows.push(background(minute - 1, endMs));
    }
    const observation = observe(rows, endMs);
    const result = reconcileAlertState(state, [observation], new Date(endMs), { remindersEnabled: false });
    state = result.state;
    summaries.push(observation.summary ?? '');
    for (const transition of result.transitions) {
      transitions.push({ kind: transition.kind, severity: transition.severity, evaluation, summary: transition.summary });
      if (transition.kind !== 'resolved') {
        // 通知投递成功后的状态写回（同 studio-alert-notification-policy 的 deliverAndRecordTransition）。
        const keyState = state.keys[transition.key]!;
        Object.assign(keyState, {
          notified: true,
          lastNotifiedAt: transition.at,
          lastAttemptAt: transition.at,
          ...(transition.severity === 'critical' ? { criticalNotified: true, lastCriticalAttemptAt: transition.at } : {}),
        });
      }
    }
  }
  return { state, transitions, summaryAt: (evaluation: number) => summaries[evaluation - 1] ?? '' };
}

test('访问日志 5xx 速率：逐分钟回放生产 503 风暴（每分钟 1269 次，持续 26 分钟），第 2 轮评估即以严重级别开事故，风暴停后连续 3 轮正常才关闭', () => {
  const calm = { calm: 6 };
  const result = replay((minute) => (minute >= 20 && minute <= 45 ? { ...calm, storm: 1_269 } : calm), 70);

  // 恢复通知的级别取自当轮观测（平静期为 warning），这是状态机的既有口径。
  assert.deepEqual(
    result.transitions.map((transition) => `${transition.evaluation}:${transition.kind}:${transition.severity}`),
    ['22:opened:critical', '58:resolved:warning'],
  );
  assert.match(result.summaryAt(20), /入库访问日志 5xx 共 60 次，最高签名 GET api 503 为 60 次/);
  // 第 21 分钟的评估窗口首次含风暴分钟（第 20 分钟）：只计 1 次异常，尚不开事故。
  assert.match(result.summaryAt(21), /入库访问日志 5xx 共 1329 次，最高签名 POST api 503 为 1269 次/);
  assert.match(result.transitions[0]!.summary, /入库访问日志 5xx 共 2598 次，最高签名 POST api 503 为 2538 次（单分钟峰值 1269 次）/);
  assert.match(result.summaryAt(30), /最高签名 POST api 503 为 12690 次/);
  // 第 56 分钟起窗口内不再有风暴分钟；连续 3 轮正常后在第 58 分钟关闭。
  assert.match(result.summaryAt(55), /最高签名 POST api 503 为 1269 次/);
  assert.match(result.summaryAt(56), /入库访问日志 5xx 共 60 次，最高签名 GET api 503 为 60 次/);
  assert.match(result.transitions[1]!.summary, /^事故持续 37 分钟，连续 3 次检查正常$/);
});

test('访问日志 5xx 速率：逐分钟回放平静期（峰值 68 次）与别的签名，70 轮评估均不开事故', () => {
  const calm = replay((minute) => ({ calm: minute === 30 ? 14 : 6 }), 70);
  assert.deepEqual(calm.transitions, []);
  assert.equal(calm.state.keys['access-5xx-rate']?.active, false);
  assert.equal(calm.state.keys['access-5xx-rate']?.failureStreak, 0);
  assert.match(calm.summaryAt(39), /入库访问日志 5xx 共 68 次，最高签名 GET api 503 为 68 次（单分钟峰值 14 次）/);

  const other = replay(() => ({ other: 10 }), 70);
  assert.deepEqual(other.transitions, []);
  assert.match(other.summaryAt(70), /入库访问日志 5xx 共 100 次，最高签名 GET page 500 为 100 次/);
});

test('访问日志 5xx 速率：默认配置即启用，存量配置缺少该规则时按内置默认值生效', () => {
  const rule = DEFAULT_ALERT_CONFIG.rules['access-5xx-rate'];
  assert.deepEqual(
    {
      enabled: rule.enabled,
      windowMinutes: rule.windowMinutes,
      threshold: rule.threshold,
      criticalThreshold: rule.criticalThreshold,
      openAfter: rule.openAfter,
      resolveAfter: rule.resolveAfter,
    },
    { enabled: true, windowMinutes: 10, threshold: 150, criticalThreshold: 1500, openAfter: 2, resolveAfter: 3 },
  );

  // 生产形态的存量配置：只写了旧规则，没有 access-5xx-rate。
  const stored = {
    version: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
    rules: { 'nginx-5xx-log': { enabled: true, windowMinutes: 5, threshold: 3, criticalThreshold: 8 } },
  };
  const loaded = alertConfigFromFileState(alertConfigFileStateFromText(`${JSON.stringify(stored)}\n`));
  assert.deepEqual(loaded.rules['access-5xx-rate'], DEFAULT_ALERT_CONFIG.rules['access-5xx-rate'], '缺少的规则按内置默认值生效，无需迁移配置');
  assert.equal(loaded.rules['nginx-5xx-log'].windowMinutes, 5);
  assert.deepEqual(loaded.preservedRules, {});

  // 存量配置显式写了该规则时以配置为准，未写的字段仍取默认值。
  const tuned = normalizeStoredAlertConfig({
    ...stored,
    rules: { ...stored.rules, 'access-5xx-rate': { enabled: false, threshold: 300 } },
  });
  assert.equal(tuned.rules['access-5xx-rate'].enabled, false);
  assert.equal(tuned.rules['access-5xx-rate'].threshold, 300);
  assert.equal(tuned.rules['access-5xx-rate'].criticalThreshold, 1500);
});

/** 从页面脚本文本中按花括号配对取出一个具名函数，在独立上下文里求值，返回值经 JSON 转回本领域。 */
function pageFunction(source: string, name: string): (...args: unknown[]) => unknown {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} must exist in the page script`);
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let index = bodyStart; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}' && (depth -= 1) === 0) {
      end = index;
      break;
    }
  }
  assert.ok(end > bodyStart, `${name} must be a complete function`);
  const fn = vm.runInNewContext(`${source.slice(start, end + 1)}; ${name}`, { URLSearchParams }) as (
    ...args: unknown[]
  ) => unknown;
  return (...args: unknown[]) => JSON.parse(JSON.stringify(fn(...args))) as unknown;
}

test('访问日志 5xx 速率：规则绑定网关对象、归为基础设施证据，并挂接 5xx 访问日志证据链接与既有自愈剧本', async () => {
  assert.equal(alertRuleObjectTarget('access-5xx-rate'), 'gateway/nginx', '与 nginx-5xx-log 同属公网入口网关对象');
  assert.equal(LOWER_IS_WORSE_ALERT_RULE_KEYS.has('access-5xx-rate'), false, '次数越多越糟');
  const noQuery = { query: async () => { throw new Error('must not query'); } };
  const evidence = await collectAlertEvidence(noQuery, 'access-5xx-rate', 10, new Date(END).toISOString());
  assert.equal(evidence.applicability, 'infrastructure');
  assert.equal(evidence.windowStart, new Date(END - 10 * MINUTE).toISOString());

  // 自愈沿用 nginx-5xx-log 的白名单剧本（重启主服务、重载 Nginx），不新增剧本。
  assert.deepEqual(remediationPlaybooksForRule('access-5xx-rate').map((playbook) => playbook.id), ['restart-app', 'reload-nginx']);

  // 通知卡片与告警详情抽屉的实时视图深链一致：按 service=rdstudio-access 过滤的 5xx 日志。
  const target = { label: '查看 5xx 日志', hash: 'signals/logs?service=rdstudio-access&severity=17&minutes=60' };
  assert.deepEqual(resolveAlertMonitoringTarget({ alertKey: 'access-5xx-rate' }), target);
  const alertDetailMonitoringTarget = pageFunction(OPS_OBSERVABILITY_ALERT_DETAIL_SCRIPT, 'alertDetailMonitoringTarget');
  assert.deepEqual(alertDetailMonitoringTarget('access-5xx-rate'), { label: target.label, route: target.hash });
  assert.deepEqual(alertDetailMonitoringTarget('nginx-5xx-log'), { label: target.label, route: target.hash });

  // 证据抽屉：按告警窗口查看 5xx 访问日志；网关概况的「公网入口」列出该检查；策略列表的条件文案按单一签名表述。
  assert.match(
    OPS_OBSERVABILITY_ALERT_EVIDENCE_SCRIPT,
    /alertEvidenceHasScopedInvestigation\(key\)\{\s*return alertEvidenceCanOpenEvent\(\)&&\[[^\]]*'nginx-5xx-log','access-5xx-rate',[^\]]*\]\.includes\(key\);/,
  );
  assert.match(
    OPS_OBSERVABILITY_SIGNAL_LOGS_SCRIPT,
    /mountAlertLogLink\(root,key,evidence,returnToEvidence\)\{[\s\S]{0,400}!\['nginx-5xx-log','access-5xx-rate','api-5xx-spike'\]\.includes\(key\)/,
  );
  assert.match(
    OPS_OBSERVABILITY_GATEWAY_SCRIPT,
    /\['公网入口', \[[\s\S]*?\['nginx-5xx-log','Nginx 5xx','incident'\],\['access-5xx-rate','访问日志 5xx 速率','incident'\]/,
  );
  assert.match(
    OPS_OBSERVABILITY_UI_HELPERS_SCRIPT,
    /if \(def\.key === 'access-5xx-rate'\) \{\s*return rule\.windowMinutes \+ ' 分钟内单一「方法·类别·状态码」签名的入库访问日志 5xx ≥ ' \+ rule\.threshold \+ ' 次';/,
  );
  assert.match(OPS_OBSERVABILITY_UI_HELPERS_SCRIPT, /if \(def\.key === 'access-5xx-rate'\) return '中心库访问日志';/);
});
