import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { ACCOUNT_DIAGNOSTICS_SCRIPT } from './observability-page-account-diagnostics.js';
import { publicInferenceDiagnostics } from './account-run-diagnostics.js';

function render(client: Record<string, unknown>, extra = {}, retries: number | undefined = 1) {
  const text: string[] = [];
  const make = () => ({ appendChild() {}, replaceChildren() {} });
  const row = {
    elapsed_ms: 90500, retry_count: retries,
    inference_diagnostics: publicInferenceDiagnostics({
      client: { version: 1, route: 'custom', ...client },
      stage: 'request', elapsedMs: 45001, reason: 'first_chunk_timeout', attempts: 1, ...extra,
    }),
  };
  runInNewContext(ACCOUNT_DIAGNOSTICS_SCRIPT + '\nshowAccountDiagnostics(make(),row,"失败",true)', {
    make, row, when: () => '', add: (_parent: unknown, _tag: string, _style: string, label: string) => {
      text.push(label);
      return make();
    },
  });
  return text.join(' ');
}

test('custom timeout distinguishes dispatches, retries, last request and run duration', () => {
  const view = render({ sentMs: 0, requestCount: 2, endpointScope: 'loopback', endpointRef: '0123456789abcdef' });
  assert.match(view, /等待响应头超时/);
  assert.match(view, /本机.*0123456789abcdef/);
  assert.match(view, /本轮请求次数 2 次/);
  assert.match(view, /本轮重试次数 1 次/);
  assert.match(view, /本轮总耗时 90500 ms/);
  assert.match(view, /最后一次请求耗时 45001 ms/);
  assert.match(view, /实际模型 未确认/);
  assert.doesNotMatch(view, /网关请求 ID|网关运行摘要/);
  assert.match(render({}, { requestId: 'service-id' }), /服务请求 ID service-id/);
  assert.match(render({ requestCount: 3 }, {}, 0), /本轮请求次数 3 次 本轮重试次数 0 次/);
  assert.match(render({ sentMs: 1 }), /本轮请求次数 未记录 本轮重试次数 1 次/);
});

test('ambiguous transport or received headers must not imply a pre-header timeout', () => {
  for (const client of [{}, { sentMs: 0, wireHeadersMs: 3 }, { sentMs: 0, httpStatus: 200 },
    { sentMs: 0, firstContentMs: 5 }, { sentMs: 0, log: [{ event: 'headers', atMs: 2 }] }]) {
    assert.doesNotMatch(render(client), /等待响应头超时/);
  }
  assert.match(render({ sentMs: 0, wireHeadersMs: 2 }), /等待响应交付/);
  assert.match(render({ sentMs: 0 }, { firstByteMs: 0 }), /等待首段输出/);
  assert.doesNotMatch(render({ sentMs: 1 }, { stage: 'prepare' }), /等待响应头超时/);
});

test('old and malformed custom fields never echo hosts or unsafe labels', () => {
  const view = render({ endpointScope: 'sensitive', requestCount: 'sensitive' }, { gatewayHost: 'sensitive' });
  assert.doesNotMatch(view, /sensitive/);
  assert.match(view, /服务地址 未记录/);
});
