import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { test } from 'node:test';
import {
  buildDeviceTsdbImportPayload,
  deviceTsdbConfig,
  deviceTsdbMetricName,
  escapePromqlLabelValue,
  queryDeviceSamplesFromTsdb,
  writeDeviceSamplesToTsdb,
} from './device-tsdb.js';
import { queryDeviceSamples } from './device-registry.js';

type StubHandler = (req: IncomingMessage, body: string, res: ServerResponse) => void;

async function startStub(handler: StubHandler): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

test('device tsdb config resolves single-node, cluster overrides, timeout and disable switch', () => {
  assert.equal(deviceTsdbConfig({}), null);
  assert.deepEqual(deviceTsdbConfig({ RDK_DEVICE_TSDB_URL: 'http://127.0.0.1:8428/' }), {
    writeUrl: 'http://127.0.0.1:8428/api/v1/import',
    queryUrl: 'http://127.0.0.1:8428',
    timeoutMs: 3000,
  });
  assert.deepEqual(
    deviceTsdbConfig({
      RDK_DEVICE_TSDB_WRITE_URL: 'http://127.0.0.1:8480/insert/0/api/v1/import',
      RDK_DEVICE_TSDB_QUERY_URL: 'http://127.0.0.1:8481/select/0/prometheus/',
      RDK_DEVICE_TSDB_TIMEOUT_MS: '50',
    }),
    {
      writeUrl: 'http://127.0.0.1:8480/insert/0/api/v1/import',
      queryUrl: 'http://127.0.0.1:8481/select/0/prometheus',
      timeoutMs: 3000,
    },
  );
  assert.equal(deviceTsdbConfig({ RDK_DEVICE_TSDB_URL: 'http://127.0.0.1:8428', RDK_DEVICE_TSDB_DISABLED: '1' }), null);
});

test('metric names stay Prometheus-safe and PromQL label values are escaped', () => {
  assert.equal(deviceTsdbMetricName('cpu_percent'), 'rdk_device_cpu_percent');
  assert.equal(deviceTsdbMetricName('app.fps'), 'rdk_device_app_fps');
  assert.equal(deviceTsdbMetricName('robot_battery_voltage_v'), 'rdk_device_robot_battery_voltage_v');
  assert.equal(deviceTsdbMetricName(''), 'rdk_device_unknown');
  assert.equal(escapePromqlLabelValue('a"b\\c'), 'a\\"b\\\\c');
});

test('import payload groups samples into one series per metric with original keys preserved', () => {
  const payload = buildDeviceTsdbImportPayload(
    [
      { ts: 1700000000000, metrics: { cpu_percent: 31.5, 'app.fps': 29.9, bad: Number.NaN } },
      { ts: 1700000005000, metrics: { cpu_percent: 33, 'app.fps': 30.1 } },
    ],
    { deviceId: 'rdk-x5-01', tenantId: 'platform', model: 'RDK X5', firmware: 'fw-1', agentVersion: '1.4.0' },
  );
  const lines = payload.trim().split('\n').map((line) => JSON.parse(line) as {
    metric: Record<string, string>;
    values: number[];
    timestamps: number[];
  });
  assert.equal(lines.length, 2);
  const cpu = lines.find((line) => line.metric.__name__ === 'rdk_device_cpu_percent');
  assert.ok(cpu);
  assert.equal(cpu.metric.metric, 'cpu_percent');
  assert.equal(cpu.metric.device, 'rdk-x5-01');
  assert.equal(cpu.metric.tenant, 'platform');
  assert.equal(cpu.metric.model, 'RDK X5');
  assert.equal(cpu.metric.firmware, 'fw-1');
  assert.equal(cpu.metric.agent_version, '1.4.0');
  assert.deepEqual(cpu.values, [31.5, 33]);
  assert.deepEqual(cpu.timestamps, [1700000000000, 1700000005000]);
  const fps = lines.find((line) => line.metric.__name__ === 'rdk_device_app_fps');
  assert.ok(fps);
  assert.equal(fps.metric.metric, 'app.fps');
  assert.equal(buildDeviceTsdbImportPayload([], { deviceId: 'rdk-x5-01' }), '');
});

test('writeDeviceSamplesToTsdb posts JSON lines to /api/v1/import and surfaces HTTP failures', async () => {
  const calls: Array<{ method?: string; url?: string; body: string }> = [];
  let status = 204;
  const stub = await startStub((req, body, res) => {
    calls.push({ method: req.method, url: req.url, body });
    res.statusCode = status;
    res.end();
  });
  try {
    const written = await writeDeviceSamplesToTsdb(
      [{ ts: 1700000000000, metrics: { cpu_percent: 12.5 } }],
      { deviceId: 'rdk-x5-01' },
      { env: { RDK_DEVICE_TSDB_URL: stub.url } },
    );
    assert.equal(written, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.method, 'POST');
    assert.equal(calls[0]?.url, '/api/v1/import');
    const line = JSON.parse(calls[0]?.body.trim() ?? '{}') as { metric: Record<string, string>; values: number[] };
    assert.equal(line.metric.__name__, 'rdk_device_cpu_percent');
    assert.equal(line.metric.device, 'rdk-x5-01');
    assert.deepEqual(line.values, [12.5]);

    status = 500;
    await assert.rejects(
      () => writeDeviceSamplesToTsdb(
        [{ ts: 1700000000000, metrics: { cpu_percent: 12.5 } }],
        { deviceId: 'rdk-x5-01' },
        { env: { RDK_DEVICE_TSDB_URL: stub.url } },
      ),
      /device_tsdb_import_failed:500/,
    );
  } finally {
    await stub.close();
  }
});

test('query range merges series back into wide device samples and drops out-of-range points', async () => {
  const fromMs = 1700000000000;
  const toMs = fromMs + 600_000;
  let seenQuery = '';
  const stub = await startStub((req, _body, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/v1/query') {
      // 强制走 query_range 兼容路径（模拟导出总量超限）
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'success', data: { result: [{ value: [0, '999999'] }] } }));
      return;
    }
    seenQuery = url.searchParams.get('query') ?? '';
    assert.equal(url.pathname, '/api/v1/query_range');
    assert.equal(url.searchParams.get('step'), '5s');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      status: 'success',
      data: {
        resultType: 'matrix',
        result: [
          {
            metric: { __name__: 'rdk_device_cpu_percent', metric: 'cpu_percent', device: 'rdk-x5-01' },
            values: [[fromMs / 1000, '31.5'], [(fromMs + 5000) / 1000, '33']],
          },
          {
            metric: { __name__: 'rdk_device_temp_c', metric: 'temp_c', device: 'rdk-x5-01' },
            values: [[fromMs / 1000, '61.2'], [(fromMs + 5000) / 1000, '62.8'], [(fromMs - 60_000) / 1000, '1']],
          },
          {
            metric: { __name__: 'rdk_device_other', metric: 'bad key', device: 'rdk-x5-01' },
            values: [[fromMs / 1000, '9']],
          },
        ],
      },
    }));
  });
  try {
    const samples = await queryDeviceSamplesFromTsdb(
      'rdk-x5-01',
      { fromMs, toMs, maxPoints: 120 },
      { env: { RDK_DEVICE_TSDB_URL: stub.url } },
    );
    assert.equal(seenQuery, '{device="rdk-x5-01"}');
    assert.deepEqual(samples, [
      { ts: fromMs, metrics: { cpu_percent: 31.5, temp_c: 61.2 } },
      { ts: fromMs + 5000, metrics: { cpu_percent: 33, temp_c: 62.8 } },
    ]);

    const tenantSelector = await queryDeviceSamplesFromTsdb(
      'rdk-x5-01',
      { fromMs, toMs, maxPoints: 120, tenantId: 'platform' },
      { env: { RDK_DEVICE_TSDB_URL: stub.url } },
    );
    assert.equal(tenantSelector?.length, 2);
    assert.equal(seenQuery, '{device="rdk-x5-01",tenant="platform"}');
  } finally {
    await stub.close();
  }
});

test('empty tsdb result returns null and queryDeviceSamples falls back or serves tsdb when configured', async () => {
  const fromMs = 1700000000000;
  const toMs = fromMs + 60_000;
  let empty = true;
  const stub = await startStub((_req, _body, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      status: 'success',
      data: {
        result: empty
          ? []
          : [{
            metric: { __name__: 'rdk_device_cpu_percent', metric: 'cpu_percent', device: 'rdk-x5-01' },
            values: [[fromMs / 1000, '42']],
          }],
      },
    }));
  });
  const previous = process.env.RDK_DEVICE_TSDB_URL;
  try {
    const config = { env: { RDK_DEVICE_TSDB_URL: stub.url } };
    assert.equal(await queryDeviceSamplesFromTsdb('rdk-x5-01', { fromMs, toMs }, config), null);

    empty = false;
    process.env.RDK_DEVICE_TSDB_URL = stub.url;
    const samples = await queryDeviceSamples('rdk-x5-01', { fromMs, toMs, maxPoints: 120 });
    assert.deepEqual(samples, [{ ts: fromMs, metrics: { cpu_percent: 42 } }]);
  } finally {
    if (previous === undefined) delete process.env.RDK_DEVICE_TSDB_URL;
    else process.env.RDK_DEVICE_TSDB_URL = previous;
    await stub.close();
  }
});


test('tsdb export keeps real sample timestamps and never forward-fills the 1s grid', async () => {
  const fromMs = 1700000000000;
  const toMs = fromMs + 60_000;
  const calls: string[] = [];
  const stub = await startStub((req, _body, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    calls.push(url.pathname);
    if (url.pathname === '/api/v1/query') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'success', data: { result: [{ value: [0, '4'] }] } }));
      return;
    }
    if (url.pathname === '/api/v1/export') {
      assert.equal(url.searchParams.get('match[]'), '{device="rdk-x5-01"}');
      res.end(
        JSON.stringify({
          metric: { __name__: 'rdk_device_cpu_percent', metric: 'cpu_percent', device: 'rdk-x5-01' },
          values: [31.5, 33],
          timestamps: [fromMs, fromMs + 5000],
        }) + '\n',
      );
      return;
    }
    res.statusCode = 404;
    res.end('unexpected');
  });
  try {
    const samples = await queryDeviceSamplesFromTsdb(
      'rdk-x5-01',
      { fromMs, toMs, maxPoints: 500 },
      { env: { RDK_DEVICE_TSDB_URL: stub.url } },
    );
    // 只有 2 个真实采样点：不会出现 5s 心跳被网格铺成 60 个点
    assert.deepEqual(samples, [
      { ts: fromMs, metrics: { cpu_percent: 31.5 } },
      { ts: fromMs + 5000, metrics: { cpu_percent: 33 } },
    ]);
    assert.deepEqual(calls, ['/api/v1/query', '/api/v1/export']);
    assert.ok(samples && samples.length < 10);
  } finally {
    await stub.close();
  }
});

test('tsdb export buckets only occupied time buckets when rows exceed maxPoints', async () => {
  const fromMs = 1700000000000;
  const toMs = fromMs + 10_000;
  const stub = await startStub((req, _body, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/v1/query') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'success', data: { result: [{ value: [0, '25'] }] } }));
      return;
    }
    // 25 个样本挤在前 0.3 秒（10ms 间隔），之后 9 秒多没有任何样本
    res.end(
      JSON.stringify({
        metric: { __name__: 'rdk_device_cpu_percent', metric: 'cpu_percent', device: 'rdk-x5-01' },
        values: Array.from({ length: 25 }, (_, i) => i),
        timestamps: Array.from({ length: 25 }, (_, i) => fromMs + i * 10),
      }) + '\n',
    );
  });
  try {
    const samples = await queryDeviceSamplesFromTsdb(
      'rdk-x5-01',
      { fromMs, toMs, maxPoints: 20 },
      { env: { RDK_DEVICE_TSDB_URL: stub.url } },
    );
    assert.ok(samples);
    assert.ok(samples.length <= 20);
    // 最大的桶时间戳仍远小于 toMs：空窗不会被伪造的点填满
    assert.ok(samples[samples.length - 1].ts < fromMs + 5000);
  } finally {
    await stub.close();
  }
});
