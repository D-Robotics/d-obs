/** 访问日志路径模板化与聚合：动态段折叠、计数排序、去重模板数。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { normalizeAccessLogPath, summarizeAccessLogTemplates } from './access-log-path-template.js';

test('动态段折叠：数字/UUID/十六进制/长 token 归一化，普通路径保持不变', () => {
  assert.equal(normalizeAccessLogPath('/api/devices/123/diagnostics'), '/api/devices/:id/diagnostics');
  assert.equal(
    normalizeAccessLogPath('/api/runs/0f8fad5b-d9cb-469f-a165-70867728950e/traces'),
    '/api/runs/:uuid/traces',
  );
  assert.equal(normalizeAccessLogPath('/api/assets/deadbeefcafebabe/raw'), '/api/assets/:hex/raw');
  assert.equal(normalizeAccessLogPath('/api/session/AbCdEf1234567890XyZ'), '/api/session/:token');
  assert.equal(normalizeAccessLogPath('/rdkstudio/api/telemetry/run'), '/rdkstudio/api/telemetry/run');
  assert.equal(normalizeAccessLogPath('/'), '/');
});

test('同源聚合：按 状态码+路径模板 计数并降序返回，distinct 含未展示模板', () => {
  const { templates, distinct } = summarizeAccessLogTemplates([
    { status: 502, path: '/api/runs/12/traces' },
    { status: 502, path: '/api/runs/34/traces' },
    { status: 502, path: '/api/runs/56/traces' },
    { status: 503, path: '/api/devices/1/diagnostics' },
    { status: 503, path: '/api/devices/2/diagnostics' },
    { status: 500, path: '/api/assets' },
  ]);
  assert.equal(distinct, 3);
  assert.deepEqual(templates[0], {
    status: 502,
    path: '/api/runs/:id/traces',
    template: '502 /api/runs/:id/traces',
    count: 3,
  });
  assert.equal(templates[1]!.count, 2);
  assert.equal(templates[2]!.count, 1);
  const limited = summarizeAccessLogTemplates(
    Array.from({ length: 4 }, (_, i) => ({ status: 500, path: `/api/x/${i}` })),
    1,
  );
  assert.equal(limited.templates.length, 1);
  assert.equal(limited.distinct, 1);
});
