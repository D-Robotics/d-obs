/**
 * 端口适配器闸门：对外 I/O 只允许出现在登记的适配器模块里。
 *
 * 领域逻辑直接对外发请求（HTTP、子进程、原生套接字）会让内核与具体外部系统绑死，换一个
 * 提供方或加一层重试就得改业务代码。这里把「谁可以对外说话」钉成一份名单：
 *  - 名单之外的模块出现对外 I/O 即失败——应经由端口（接口）调用适配器，例如
 *    server/monitoring/prometheus-query-port.ts；
 *  - 名单之内的模块不再有对外 I/O 时也失败——名单只能缩短，防止它退化成一份过时的白名单。
 * 名单是既有状态的如实登记，不代表这些模块已经完成适配器化。
 * 对全局 fetch 的识别按语法树判定：把 fetch 当值转交、经 globalThis 访问同样算对外 I/O。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

/** 允许直接对外 I/O 的模块（相对 server/，按字典序）。 */
const OUTBOUND_ADAPTERS: readonly string[] = [
  'analytics-cloud-forward.ts',
  'central-telemetry-http-client.ts',
  'credits/gateway-admin-client.ts',
  'credits/managed-agent-credential.ts',
  'model-chat-port.ts',
  'monitoring/alert-notification-channels.ts',
  'monitoring/alert-remediation-runner.ts',
  'monitoring/alert-remediation.ts',
  'monitoring/alert-signal-hygiene.ts',
  'monitoring/device-tsdb.ts',
  'monitoring/dsh-synthetic-probe-client.ts',
  'monitoring/edge-llm-service.ts',
  'monitoring/feishu-ops-app.ts',
  'monitoring/gateway-audit-traffic.ts',
  'monitoring/gateway-health-probe.ts',
  'monitoring/grafana-assistant-routes.ts',
  'monitoring/observability-routes.ts',
  'monitoring/platform-assistant-tasks.ts',
  'monitoring/prometheus-query-port.ts',
  'monitoring/scan-guard-executor.ts',
  'monitoring/security-alert-collectors.ts',
  'monitoring/semantic-engine-query.ts',
  'monitoring/semantic-engine-routes.ts',
  'monitoring/ssh-log-collector.ts',
  'monitoring/sso-relay.ts',
  'monitoring/studio-alert-worker.ts',
  'monitoring/synthetic-probes.ts',
  'observability/collector-queue-purge.ts',
  'observability/collector-relay-forwarder.ts',
  'plugins/plugin-mcp-client.ts',
  'storage.ts',
  'supabase-conversation.ts',
  'vision-workshop/vision-workshop-calibration.ts',
  'vision-workshop/vision-workshop-device.ts',
];

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listSourceFiles(full, out);
    else if (/\.ts$/.test(entry.name) && !/\.test\.ts$|\.d\.ts$|\.spec\./.test(entry.name)) out.push(full);
  }
  return out;
}

/**
 * 对全局 fetch 的引用：直接调用、作为值转交（如 `fetchImpl ?? fetch`）、经 globalThis 访问。
 * 注释与字符串里的 fetch 不算；只出现在类型位置（typeof fetch）与作为声明名、对象属性名时不算。
 * 局部同名参数的使用会被保守地计入——这类文件应当改名，而不是放宽闸门。
 */
function referencesGlobalFetch(file: string, source: string): boolean {
  if (!/\bfetch\b/.test(source)) return false;
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  let found = false;
  const declaresName = (parent: ts.Node): boolean => !!(parent as { name?: unknown }).name;
  const visit = (node: ts.Node): void => {
    if (found || ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node) && node.text === 'fetch') {
      const parent = node.parent;
      const asMember = !!parent && ts.isPropertyAccessExpression(parent) && parent.name === node;
      const asDeclaration = !!parent && declaresName(parent) && (parent as { name?: unknown }).name === node;
      if (!parent || (asMember && parent.expression.getText(parsed) === 'globalThis') || (!asMember && !asDeclaration)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
}

// Only named, in-memory address helpers are safe. Inspect the imported name,
// not a local alias, and keep namespace/default imports behind the gate.
const localNetHelpers = new Set(['BlockList', 'isIP', 'isIPv4', 'isIPv6']);
function importsNetworkIO(file: string, source: string): boolean {
  if (!source.includes('node:net')) return false;
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  return parsed.statements.some((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
        || statement.moduleSpecifier.text !== 'node:net') return false;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) return false;
    const bindings = clause.namedBindings;
    if (clause.name || !bindings || ts.isNamespaceImport(bindings)) return true;
    return bindings.elements.some((item) =>
      !item.isTypeOnly && !localNetHelpers.has((item.propertyName ?? item.name).text));
  });
}

/** 发出对外请求的原语：HTTP 客户端、子进程、原生套接字。只引入类型（如 ServerResponse）不算。 */
function outboundPrimitives(file: string, source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"](node:child_process|node:dgram|node:tls|undici|node:undici)['"]/g)) {
    if (!/^import\s+type\s/.test(match[0])) found.push(match[2]!);
  }
  for (const match of source.matchAll(/import\s+\{([^}]*)\}\s+from\s+['"](node:https?)['"]/g)) {
    if (/\b(request|get|Agent|globalAgent)\b/.test(match[1]!)) found.push(match[2]!);
  }
  for (const match of source.matchAll(/import\s+\*\s+as\s+\w+\s+from\s+['"](node:https?|node:child_process|undici)['"]/g)) found.push(match[1]!);
  if (importsNetworkIO(file, source)) found.push('node:net');
  if (referencesGlobalFetch(file, source)) found.push('fetch');
  return [...new Set(found)];
}

const relative = (file: string): string => path.relative(serverRoot, file).split(path.sep).join('/');

test('本地 IP 判定不访问网络，套接字、混合导入和别名仍须登记', () => {
  const detect = (source: string) => outboundPrimitives('probe.ts', source);
  assert.deepEqual(detect("import { BlockList, isIPv4, isIP as family, isIPv6 } from 'node:net';"), []);
  assert.deepEqual(detect("import { type Socket, isIP } from 'node:net';"), []);
  assert.deepEqual(detect("import type { Socket } from 'node:net';"), []);
  for (const source of [
    "import { createConnection } from 'node:net';",
    "import { isIP, Socket as Client } from 'node:net';",
    "import { connect as isIP } from 'node:net';",
    "import * as net from 'node:net';",
    "import net from 'node:net';",
  ]) assert.deepEqual(detect(source), ['node:net'], source);
});

test('对外 I/O 的识别：值转交与 globalThis 访问算数，类型位置、声明名与注释不算', () => {
  const detect = (source: string) => outboundPrimitives('probe.ts', source);
  for (const source of [
    'await fetch(url);',
    'const send = fetch;',
    '(deps.fetch ?? fetch)(url);',
    'input.fetchImpl ?? globalThis.fetch.bind(globalThis),',
  ]) assert.deepEqual(detect(source), ['fetch'], source);
  assert.deepEqual(detect("import { request } from 'node:https';"), ['node:https']);
  assert.deepEqual(detect("import { execFile } from 'node:child_process';"), ['node:child_process']);
  assert.deepEqual(detect("import type { ServerResponse } from 'node:http';"), []);
  assert.deepEqual(detect("import { type ServerResponse } from 'node:http';"), []);
  assert.deepEqual(
    detect([
      '// 用全局 fetch 注入',
      '/* fetch */',
      "type FetchLike = typeof fetch;",
      'const message = \'fetch failed\';',
      'const options = { fetch: send, timeoutMs: 1000 };',
      'async function run(deps: { fetch?: FetchLike }) { return (deps.fetch ?? send)(url); }',
    ].join('\n')),
    [],
  );
});

test('对外 I/O 只出现在登记的适配器模块里；登记名单只能缩短', () => {
  assert.deepEqual([...OUTBOUND_ADAPTERS], [...new Set(OUTBOUND_ADAPTERS)].sort(), '登记名单须去重并按字典序排列');
  const isPageModule = (file: string) => /page/.test(path.basename(file));
  const direct = new Map<string, string[]>();
  for (const file of listSourceFiles(serverRoot)) {
    if (file === fileURLToPath(import.meta.url) || isPageModule(file)) continue;
    const primitives = outboundPrimitives(file, readFileSync(file, 'utf8'));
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
});
