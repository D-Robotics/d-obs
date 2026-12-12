/**
 * 端口适配器闸门：对外 I/O 只允许出现在登记的适配器模块里。
 *
 * 领域逻辑直接对外发请求（HTTP、子进程、原生套接字）会让内核与具体外部系统绑死，换一个
 * 提供方或加一层重试就得改业务代码。这里把「谁可以对外说话」钉成一份名单：
 *  - 名单之外的模块出现对外 I/O 即失败——应经由端口（接口）调用适配器，例如
 *    server/model-chat-port.ts 与 server/monitoring/ 下各适配器；
 *  - 名单之内的模块不再有对外 I/O 时也失败——名单只能缩短，防止它退化成一份过时的白名单。
 * 名单是既有状态的如实登记，不代表这些模块已经完成适配器化。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

/** 允许直接对外 I/O 的模块（相对 server/，按字典序）。 */
const OUTBOUND_ADAPTERS: readonly string[] = [
  'analytics-cloud-forward.ts',
  'central-telemetry-http-client.ts',
  'credits/gateway-admin-client.ts',
  'credits/managed-agent-credential.ts',
  'monitoring/alert-notification-channels.ts',
  'monitoring/alert-remediation-runner.ts',
  'monitoring/alert-remediation.ts',
  'monitoring/alert-strategy-engine.ts',
  'monitoring/feishu-ops-app.ts',
  'monitoring/gateway-audit-traffic.ts',
  'monitoring/gateway-signal-observations.ts',
  'monitoring/grafana-assistant-routes.ts',
  'monitoring/observability-routes.ts',
  'monitoring/observability-signals-routes.ts',
  'monitoring/platform-assistant-tasks.ts',
  'monitoring/security-alert-collectors.ts',
  'monitoring/semantic-engine-query.ts',
  'monitoring/semantic-engine-routes.ts',
  'monitoring/ssh-log-collector.ts',
  'monitoring/sso-relay.ts',
  'monitoring/studio-alert-worker.ts',
  'monitoring/synthetic-probes.ts',
  'observability/collector-queue-purge.ts',
  'observability/copilot-model.ts',
  'observability/platform-assistant-model.ts',
  'plugins/plugin-mcp-client.ts',
  'storage.ts',
  'vision-workshop/vision-workshop-ai-model.ts',
  'vision-workshop/vision-workshop-calibration.ts',
];

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listSourceFiles(full, out);
    else if (/\.ts$/.test(entry.name) && !/\.test\.ts$|\.d\.ts$|\.spec\./.test(entry.name)) out.push(full);
  }
  return out;
}

/** 发出对外请求的原语：HTTP 客户端、子进程、原生套接字。只引入类型（如 ServerResponse）不算。 */
function outboundPrimitives(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"](node:child_process|node:net|node:dgram|node:tls|undici|node:undici)['"]/g)) {
    if (!/^import\s+type\s/.test(match[0])) found.push(match[2]);
  }
  for (const match of source.matchAll(/import\s+\{([^}]*)\}\s+from\s+['"](node:https?)['"]/g)) {
    if (/\b(request|get|Agent|globalAgent)\b/.test(match[1])) found.push(match[2]);
  }
  for (const match of source.matchAll(/import\s+\*\s+as\s+\w+\s+from\s+['"](node:https?|node:child_process|undici)['"]/g)) found.push(match[1]);
  if (/(?<![.\w$/])fetch\s*\(/.test(source)) found.push('fetch');
  return [...new Set(found)];
}

const relative = (file: string): string => path.relative(serverRoot, file).split(path.sep).join('/');

test('对外 I/O 只出现在登记的适配器模块里；登记名单只能缩短', () => {
  assert.deepEqual([...OUTBOUND_ADAPTERS], [...new Set(OUTBOUND_ADAPTERS)].sort(), '登记名单须去重并按字典序排列');
  const isPageModule = (file: string) => /page/.test(path.basename(file));
  const direct = new Map<string, string[]>();
  for (const file of listSourceFiles(serverRoot)) {
    if (file === fileURLToPath(import.meta.url) || isPageModule(file)) continue;
    const primitives = outboundPrimitives(readFileSync(file, 'utf8'));
    if (primitives.length) direct.set(relative(file), primitives);
  }
  const unregistered = [...direct.keys()].filter((file) => !OUTBOUND_ADAPTERS.includes(file)).sort();
  assert.deepEqual(
    unregistered,
    [],
    `以下模块绕过端口直接对外 I/O：\n${unregistered.map((file) => `  ${file} (${direct.get(file)!.join(', ')})`).join('\n')}\n应经由端口调用适配器；确需新增适配器时，把模块登记进 OUTBOUND_ADAPTERS 并在提交说明里写明理由。`,
  );
  const retired = OUTBOUND_ADAPTERS.filter((file) => !direct.has(file));
  assert.deepEqual(
    retired,
    [],
    `以下模块已不再直接对外 I/O，请从登记名单中移除：${retired.join(', ')}`,
  );
  assert.ok(OUTBOUND_ADAPTERS.length >= 20, `登记名单数量异常：${OUTBOUND_ADAPTERS.length}`);
});
