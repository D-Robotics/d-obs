import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PrometheusQueryError,
  prometheusBaseUrl,
  prometheusMatrixSeries,
  prometheusVectorSeries,
  queryPrometheus,
  type PrometheusFetch,
  type PrometheusQuery,
  type PrometheusQueryTarget,
} from './prometheus-query-port.js';

type Call = { url: URL; init: RequestInit };

function upstream(status: number, body: unknown, headers: Record<string, string> = {}): { fetch: PrometheusFetch; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: (async (input: string | URL, init?: RequestInit) => {
      calls.push({ url: new URL(input), init: init ?? {} });
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', ...headers },
      });
    }) as unknown as PrometheusFetch,
  };
}

async function failure(target: PrometheusQueryTarget, query: PrometheusQuery): Promise<PrometheusQueryError> {
  try {
    await queryPrometheus(target, query);
  } catch (error) {
    assert.ok(error instanceof PrometheusQueryError, `应为 PrometheusQueryError，实际为 ${String(error)}`);
    return error;
  }
  throw new Error('应当失败却成功了');
}

test('即时与范围查询的地址、参数与请求头由端口统一生成', async () => {
  const instant = upstream(200, { status: 'success', data: { result: [] } });
  await queryPrometheus(
    { baseUrl: '  http://prom.test:9090/dobs/prometheus// ', fetchImpl: instant.fetch, timeoutMs: 1_500 },
    { kind: 'instant', query: 'up{job="a b"}' },
  );
  assert.equal(instant.calls.length, 1);
  assert.equal(instant.calls[0]!.url.pathname, '/dobs/prometheus/api/v1/query');
  assert.deepEqual([...instant.calls[0]!.url.searchParams], [['query', 'up{job="a b"}']]);
  assert.equal(instant.calls[0]!.init.redirect, undefined);

  const at = upstream(200, { status: 'success', data: { result: [] } });
  await queryPrometheus({ baseUrl: 'http://prom.test', fetchImpl: at.fetch, timeoutMs: 1_500 }, { kind: 'instant', query: 'up', timeSec: 1_700_000_000.5 });
  assert.deepEqual([...at.calls[0]!.url.searchParams], [['query', 'up'], ['time', '1700000000.5']]);

  const range = upstream(200, { status: 'success', data: { result: [] } });
  await queryPrometheus(
    { baseUrl: 'http://prom.test/', fetchImpl: range.fetch, timeoutMs: 1_500, redirect: 'error' },
    { kind: 'range', query: 'rate(x[5m])', startSec: 10, endSec: 20, stepSeconds: 15 },
  );
  const call = range.calls[0]!;
  assert.equal(String(call.url), 'http://prom.test/api/v1/query_range?query=rate%28x%5B5m%5D%29&start=10&end=20&step=15');
  assert.deepEqual(call.init.headers, { accept: 'application/json' });
  assert.equal(call.init.redirect, 'error');
  assert.ok(call.init.signal instanceof AbortSignal);
});

test('请求未到达上游、上游报错与响应体不可解析是三种可区分的失败', async () => {
  const unreachable = await failure(
    { baseUrl: 'http://prom.test', fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as unknown as PrometheusFetch, timeoutMs: 1_500 },
    { kind: 'instant', query: 'up' },
  );
  assert.equal(unreachable.failure, 'prometheus_unreachable');
  assert.equal(unreachable.status, null);
  assert.equal(unreachable.message, 'prometheus_unreachable');

  const bad = upstream(400, { status: 'error', errorType: 'bad_data', error: 'parse error' });
  const badData = await failure({ baseUrl: 'http://prom.test', fetchImpl: bad.fetch, timeoutMs: 1_500 }, { kind: 'instant', query: 'up{' });
  assert.equal(badData.failure, 'prometheus_query_failed');
  assert.equal(badData.status, 400);
  assert.deepEqual(badData.payload, { status: 'error', errorType: 'bad_data', error: 'parse error' });

  const outage = upstream(503, 'Service Unavailable', { 'content-type': 'text/plain' });
  const failed = await failure({ baseUrl: 'http://prom.test', fetchImpl: outage.fetch, timeoutMs: 1_500 }, { kind: 'instant', query: 'up' });
  assert.equal(failed.failure, 'prometheus_query_failed');
  assert.equal(failed.status, 503);
  assert.equal(failed.payload, null);

  const malformed = upstream(200, 'not json', { 'content-type': 'text/plain' });
  const invalid = await failure({ baseUrl: 'http://prom.test', fetchImpl: malformed.fetch, timeoutMs: 1_500 }, { kind: 'instant', query: 'up' });
  assert.equal(invalid.failure, 'prometheus_response_invalid');
  assert.equal(invalid.status, 200);
});

test('未注入实现时在调用时刻取全局 fetch，替换全局 fetch 的测试方式继续有效', async () => {
  const saved = globalThis.fetch;
  let calls = 0;
  (globalThis as { fetch: unknown }).fetch = async () => {
    calls += 1;
    return Response.json({ status: 'success', data: { result: [] } });
  };
  try {
    await queryPrometheus({ baseUrl: 'http://prom.test', timeoutMs: 1_500 }, { kind: 'instant', query: 'up' });
  } finally {
    (globalThis as { fetch: unknown }).fetch = saved;
  }
  assert.equal(calls, 1);
});

test('序列解析：结果缺省为空数组，形状不符报响应无效，标签不是对象时按空标签处理', () => {
  assert.deepEqual(prometheusVectorSeries({}), []);
  assert.deepEqual(prometheusMatrixSeries({ data: { result: null } }), []);
  assert.deepEqual(
    prometheusVectorSeries({ data: { result: [{ metric: { job: 'a' }, value: [1, '2.5'] }, { value: [1, '3'] }] } }),
    [{ labels: { job: 'a' }, value: [1, '2.5'] }, { labels: {}, value: [1, '3'] }],
  );
  assert.deepEqual(
    prometheusMatrixSeries({ data: { result: [{ metric: 'bad', values: [[1, '1']] }] } }),
    [{ labels: {}, values: [[1, '1']] }],
  );
  for (const payload of [{ data: { result: 'bad' } }, { data: { result: [null] } }, { data: { result: [[]] } }]) {
    assert.throws(() => prometheusVectorSeries(payload), PrometheusQueryError);
  }
});

test('根地址规范化：去空白与全部末尾斜杠，未配置为空串', () => {
  assert.equal(prometheusBaseUrl(' http://a// '), 'http://a');
  assert.equal(prometheusBaseUrl(undefined), '');
  assert.equal(prometheusBaseUrl('   '), '');
});
