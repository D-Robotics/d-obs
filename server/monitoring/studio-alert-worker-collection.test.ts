import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { searchBalancePredicate } from './search-balance.js';
import { DEFAULT_ALERT_CONFIG } from './alert-config.js';
import { normalizeAccessLogPath, summarizeAccessLogTemplates } from './access-log-path-template.js';

/** Execute the real collection and append statements without any probe IO. */
async function collectWithStubs(source: string, ttftDue: boolean) {
  const tree = ts.createSourceFile('studio-alert-worker.ts', source, ts.ScriptTarget.Latest, true);
  const cycle = tree.statements.find((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'runWorkerCycle');
  assert(cycle?.body);
  const statements = cycle.body.statements;
  const index = statements.findIndex(node => ts.isVariableStatement(node)
    && node.declarationList.declarations.some(declaration =>
      ts.isArrayBindingPattern(declaration.name)
      && declaration.name.elements.some(binding =>
        ts.isBindingElement(binding) && binding.name.getText(tree) === 'gatewayTarget')));
  assert(index >= 0, 'real collection tuple must be found');
  const append = statements[index + 1];
  assert(ts.isExpressionStatement(append)
    && ts.isCallExpression(append.expression)
    && append.expression.expression.getText(tree) === 'observations.push');
  const singleProbes = [
    ['collectDiskObservation', 'disk-space'],
    ['collectBackupFreshnessObservation', 'backup-freshness'],
    ['collectEdgeDeviceOfflineObservation', 'edge-device-offline'],
    ['collectNodeMemoryObservation', 'node-memory-pressure'],
    ['collectNodeLoadObservation', 'node-cpu-load'],
    ['collectHostTcpSynFloodObservation', 'host-tcp-syn-flood'],
    ['collectHostNetworkEgressObservation', 'host-network-egress-spike'],
    ['collectJournalObservation', 'service-crash-signature'],
    ['collectNginxObservation', 'nginx-5xx-log'],
    ['collectPostgresLogObservation', 'postgres-error-log'],
    ['collectGatewayTargetObservation', 'agent-model-target-degraded'],
    ['collectTelemetryGovernanceHealthObservation', 'telemetry-governance-health'],
  ] as const;
  const multiProbes = [
    ['collectNginxSecurityObservations', ['nginx-auth-abuse', 'nginx-cc-or-rate-limit', 'nginx-vuln-scan']],
    ['collectSshSecurityObservations', ['host-ssh-bruteforce', 'host-ssh-unexpected-login']],
  ] as const;
  const singleResults = new Map(singleProbes.map(([name, key]) => [name, { key, summary: name }]));
  const multiResults = new Map(
    multiProbes.map(([name, keys]) => [name, keys.map((key) => ({ key, summary: name }))]),
  );
  const calls: string[] = [];
  const gatewayHealth = { source: 'gateway-health' };
  const gatewayTtft = { source: 'gateway-ttft' };
  const context = {
    internalUrl: 'internal', publicUrl: 'public',
    config: { rules: {
      'internal-health': { threshold: 1000 }, 'public-health': { threshold: 1000 },
    } },
    observations: [] as Array<{ key: string }>,
    promInstantQuery: async () => 0,
    probeHttp: async (url: string) => ({ ok: true, elapsedMs: 1, summary: url }),
    probeManagedAgentGateway: async () => gatewayHealth,
    resolveDobsReadyzUrl: (url: string) => url + '/readyz',
    ttftProbeDue: () => ttftDue,
    probeManagedAgentGatewayTtft: async () => { calls.push('ttft'); return gatewayTtft; },
    ruleSeverity: () => 'warning',
    ruleObservation: (_config: unknown, observation: unknown) => observation,
    ...Object.fromEntries(singleProbes.map(([name]) => [name, async () => {
      calls.push(name);
      await Promise.resolve();
      return singleResults.get(name);
    }])),
    ...Object.fromEntries(multiProbes.map(([name]) => [name, async () => {
      calls.push(name);
      await Promise.resolve();
      return multiResults.get(name);
    }])),
  };
  const body = statements[index].getText(tree) + '\n' + append.getText(tree);
  const js = ts.transpile(body, { target: ts.ScriptTarget.ES2022 });
  const captured = await vm.runInNewContext(
    `(async () => { ${js}; return { gatewayHealth, gatewayTtft }; })()`, context,
  );
  assert.deepEqual(context.observations.map(row => row.key), [
    'internal-health',
    'public-health',
    'disk-space',
    'backup-freshness',
    'edge-device-offline',
    'node-memory-pressure',
    'node-cpu-load',
    'host-tcp-syn-flood',
    'host-network-egress-spike',
    'service-crash-signature',
    'nginx-5xx-log',
    'nginx-auth-abuse',
    'nginx-cc-or-rate-limit',
    'nginx-vuln-scan',
    'host-ssh-bruteforce',
    'host-ssh-unexpected-login',
    'postgres-error-log',
    'agent-model-target-degraded',
    'telemetry-governance-health',
  ], 'every local observation, including security, PostgreSQL, target health and telemetry governance, must reach snapshot/reconcile input once');
  for (const [name, result] of singleResults) {
    assert.equal(context.observations.filter(row => row === result).length, 1, name);
    assert.equal(calls.filter(call => call === name).length, 1, name);
  }
  for (const [name, list] of multiResults) {
    for (const result of list) {
      assert.equal(context.observations.filter(row => row === result).length, 1, `${name}:${result.key}`);
    }
    assert.equal(calls.filter(call => call === name).length, 1, name);
  }
  assert.equal(captured.gatewayHealth, gatewayHealth);
  if (ttftDue) assert.equal(captured.gatewayTtft, gatewayTtft);
  else assert.equal(captured.gatewayTtft.configured, false);
  assert.equal(calls.filter(call => call === 'ttft').length, ttftDue ? 1 : 0);
}

for (const ttftDue of [true, false]) {
  test(`worker preserves every actual probe result (TTFT due=${ttftDue})`, async () => {
    const source = await readFile(new URL('./studio-alert-worker.ts', import.meta.url), 'utf8');
    await collectWithStubs(source, ttftDue);
  });
}

test('metric-anomaly emits healthy and disabled observations so incidents recover and checkedAt stays fresh', async () => {
  const source = await readFile(new URL('./studio-alert-worker.ts', import.meta.url), 'utf8');
  const start = source.indexOf("const anomalyRule = config.rules['metric-anomaly'];");
  const end = source.indexOf("key: 'llm-token-budget'", start);
  assert(start > 0 && end > start, 'metric-anomaly block must exist');
  const snippet = source.slice(start, source.lastIndexOf('observations.push(', end));
  const js = ts.transpile(snippet, { target: ts.ScriptTarget.ES2022 });

  const runCase = async (enabled: boolean, anomalies: Array<{ score: number; metric: string; value: number; baseline: number; deviation: number }>) => {
    const observations: Array<{ key: string; unhealthy: boolean; severity: string; summary: string }> = [];
    const context = {
      config: {
        rules: {
          'metric-anomaly': { enabled, threshold: 6, criticalThreshold: 10, windowMinutes: 240, openAfter: 2, resolveAfter: 2 },
        },
      },
      observations,
      scanRecentMetricAnomalies: async () => anomalies,
      ruleSeverity: (_cfg: unknown, _key: string, score: number) => (score >= 10 ? 'critical' : 'warning'),
      ruleObservation: (_cfg: unknown, obs: { key: string; unhealthy: boolean; severity: string; summary: string }) => obs,
    };
    await vm.runInNewContext(`(async () => { ${js} })()`, context);
    return observations;
  };

  const disabledObs = await runCase(false, [{ score: 12, metric: 'x', value: 1, baseline: 0, deviation: 0.1 }]);
  assert.equal(disabledObs.length, 1);
  assert.equal(disabledObs[0]?.unhealthy, false);
  assert.match(disabledObs[0]?.summary ?? '', /停用/);

  const recoveredObs = await runCase(true, []);
  assert.equal(recoveredObs.length, 1);
  assert.equal(recoveredObs[0]?.key, 'metric-anomaly');
  assert.equal(recoveredObs[0]?.unhealthy, false);
  assert.match(recoveredObs[0]?.summary ?? '', /无指标统计异常/);

  const belowThresholdObs = await runCase(true, [{ score: 4.2, metric: 'dobs.redis.connected_clients', value: 7, baseline: 8.9, deviation: 0.3 }]);
  assert.equal(belowThresholdObs.length, 1);
  assert.equal(belowThresholdObs[0]?.unhealthy, false);
  assert.match(belowThresholdObs[0]?.summary ?? '', /未达告警阈值/);

  const triggeredObs = await runCase(true, [{ score: 11.2, metric: 'dobs.redis.connected_clients', value: 20, baseline: 8.9, deviation: 0.3 }]);
  assert.equal(triggeredObs.length, 1);
  assert.equal(triggeredObs[0]?.unhealthy, true);
  assert.equal(triggeredObs[0]?.severity, 'critical');
});

async function workerTree() {
  const source = await readFile(new URL('./studio-alert-worker.ts', import.meta.url), 'utf8');
  return ts.createSourceFile('studio-alert-worker.ts', source, ts.ScriptTarget.Latest, true);
}

const run = (js: string, context: Record<string, unknown>) =>
  vm.runInNewContext(`(async () => { ${js} })()`, context);

test('access-5xx-rate is appended once by the database observation pass, after the pool exists, and degrades to unknown without the database', async () => {
  const tree = await workerTree();
  const databasePass = tree.statements.find((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'collectDatabaseObservations');
  assert(databasePass?.body, 'database observation pass must exist');
  const cycle = tree.statements.find((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'runWorkerCycle');
  assert(cycle?.body, 'worker cycle must exist');
  // Flatten statements in source order: the pool and the database pass live inside the same try block.
  const statements: ts.Statement[] = [];
  const collectStatements = (node: ts.Node): void => {
    if (ts.isStatement(node)) statements.push(node);
    ts.forEachChild(node, collectStatements);
  };
  collectStatements(cycle.body);
  const poolCreation = statements.findIndex((node) =>
    ts.isExpressionStatement(node) && node.getText(tree).startsWith('p = await createPool()'));
  const passCall = statements.findIndex((node) =>
    ts.isVariableStatement(node) && node.getText(tree).startsWith('const databaseObservations = await collectDatabaseObservations(p, config)'));
  assert.ok(poolCreation >= 0 && poolCreation < passCall, 'the database pass runs on the cycle pool created before it');
  const imported = tree.statements.some((node) =>
    ts.isImportDeclaration(node) && node.importClause?.getText(tree).includes('collectAccessLog5xxRateObservation'));
  assert.ok(imported, 'the worker imports the access log collector');

  // Execute the real database pass: every query is stubbed, the access log collector is a stub.
  const config = structuredClone(DEFAULT_ALERT_CONFIG);
  config.rules['metric-anomaly'].enabled = false;
  const accessLogObservation = { key: 'access-5xx-rate', summary: 'stub' };
  const pool = { query: async (sql: string, params: unknown[]) => {
    if (!sql.includes('balance_events')) return { rows: [] };
    assert.ok(sql.includes(searchBalancePredicate()));
    assert.equal(params[4], 30);
    return { rows: [{ balance_events: 1 }] };
  } };
  const seenPools: unknown[] = [];
  const js = ts.transpile(databasePass.getText(tree), { target: ts.ScriptTarget.ES2022 });
  const result = await run(`${js}; return collectDatabaseObservations(p, config);`, {
    p: pool,
    config,
    process: { env: {} },
    console,
    ensureOpsEventSchema: async () => undefined,
    opsEventOccurrenceCountSql: () => 'occurrence_count',
    SSO_AUTH_EVENT_CODE_SQL: 'false',
    AI_RUN_OBSERVATION_QUERY: 'select 1',
    searchBalancePredicate,
    TOOL_FAILURE_OBSERVATION_QUERY: 'select 1',
    CLIENT_ERROR_NON_ACTIONABLE_API_CODES: [],
    number: (value: unknown) => Number(value) || 0,
    ruleObservation: (_config: unknown, observation: Record<string, unknown>) => observation,
    ruleSeverity: () => 'warning',
    toolFailureObservation: () => ({ key: 'tool-failure-repeat' }),
    buildLlmTokenBurstObservation: () => ({ key: 'llm-token-burst' }),
    scanRecentMetricAnomalies: async () => [],
    queryMetricSeries: async () => [],
    collectAccessLog5xxRateObservation: async (receivedPool: unknown, receivedConfig: unknown) => {
      seenPools.push(receivedPool);
      assert.equal(receivedConfig, config);
      return accessLogObservation;
    },
  });
  // Array.from copies the vm-realm array into this realm so strict comparison holds.
  const returned = Array.from(result as Array<{ key: string }>);
  assert.deepEqual(returned.map((row) => row.key), [
    'ai-run-degraded-rate',
    'metric-anomaly',
    'llm-token-budget',
    'llm-token-burst',
    'ai-auth-or-quota',
    'tool-failure-repeat',
    'deepseek-search-balance',
    'sso-infrastructure-failure',
    'api-5xx-spike',
    'process-unhandled-error',
    'evolution-worker-health',
    'access-5xx-rate',
  ], 'every database-backed observation, including the access log rule, must be returned to the cycle exactly once');
  assert.equal(returned.filter((row) => row.key === 'access-5xx-rate').length, 1);
  assert.equal(returned.at(-1), accessLogObservation);
  const balance = returned.find(row => row.key === 'deepseek-search-balance') as { unhealthy?: boolean };
  assert.equal(balance.unhealthy, true);
  assert.deepEqual(seenPools, [pool], 'the access log collector reuses the cycle pool');

  // Without the database the rule must still report an unknown observation from the cycle's fallback list.
  const fallbackKeys: string[] = [];
  const visit = (node: ts.Node): void => {
    // `for (const key of [...] as const)`: the literal is wrapped in an as-const assertion.
    const list = ts.isForOfStatement(node)
      ? (ts.isAsExpression(node.expression) ? node.expression.expression : node.expression)
      : undefined;
    if (list && ts.isArrayLiteralExpression(list)) {
      for (const element of list.elements) {
        if (ts.isStringLiteral(element)) fallbackKeys.push(element.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(cycle.body);
  assert.ok(fallbackKeys.includes('api-5xx-spike'), 'the fallback list must be the one covering the sibling database rules');
  assert.ok(fallbackKeys.includes('access-5xx-rate'), 'an open incident must neither be closed nor left stale when the database is down');
});

test('nginx-5xx-log summary states how many in-window access log lines were inspected', async () => {
  const tree = await workerTree();
  const names = new Set(['NGINX_MONTHS', 'parseNginxTimestamp', 'NGINX_DEVICE_VISIBILITY_503', 'collectNginxObservation']);
  const declarations = tree.statements.filter((node) =>
    (ts.isFunctionDeclaration(node) && names.has(node.name?.text ?? ''))
    || (ts.isVariableStatement(node) && node.declarationList.declarations.some((declaration) =>
      ts.isIdentifier(declaration.name) && names.has(declaration.name.text))));
  assert.equal(declarations.length, names.size, 'every helper the nginx collector depends on must be extracted from the real source');
  // Evaluation at 22:26:37 (+08:00); the rule window is five minutes.
  const now = Date.parse('2026-12-11T22:26:37+08:00');
  class FixedDate extends Date {
    static now(): number { return now; }
  }
  const line = (minute: number, second: number, status: number, path = '/rdkstudio/api/telemetry/run') =>
    `192.0.2.1 - - [11/Dec/2026:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}:00 +0800] "POST ${path} HTTP/1.1" ${status} 64 "-" "-"`;
  const stdout = [
    // Inside the window: 18 × 503 and 2 × 200.
    ...Array.from({ length: 18 }, (_value, index) => line(25, 21 + (index % 4), 503)),
    line(26, 10, 200), line(23, 5, 200),
    // Before the window, or unparseable: neither evaluated nor counted as inspected.
    line(21, 30, 503), line(14, 20, 503), 'malformed line without timestamp',
  ].join('\n');
  const config = { rules: { 'nginx-5xx-log': { enabled: true, windowMinutes: 5, threshold: 3, criticalThreshold: 8 } } };
  const js = ts.transpile(declarations.map((node) => node.getText(tree)).join('\n'), { target: ts.ScriptTarget.ES2022 });
  const observation = await run(`${js}; return collectNginxObservation(config);`, {
    Date: FixedDate,
    process: { env: {} },
    config,
    execFileAsync: async () => ({ stdout }),
    disabledObservation: () => assert.fail('the rule is enabled'),
    ruleObservation: (_config: unknown, input: unknown) => input,
    ruleSeverity: () => 'warning',
    sanitizeOpsSummary: (value: unknown) => String(value),
    summarizeAccessLogTemplates,
    normalizeAccessLogPath,
  }) as { key: string; unhealthy: boolean; summary: string };
  assert.equal(observation.key, 'nginx-5xx-log');
  assert.equal(observation.unhealthy, true);
  assert.equal(
    observation.summary,
    '5 分钟内 Nginx 5xx 18 次（502/503/504 共 18 次，主要模板 503 /rdkstudio/api/telemetry/run ×18），窗口内共检查访问日志 20 行',
  );
});
