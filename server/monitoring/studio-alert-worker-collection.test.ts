import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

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
  const telemetryGovernance = { key: 'telemetry-governance-health', summary: 'governance' };
  const context = {
    internalUrl: 'internal', publicUrl: 'public',
    resolveDobsReadyzUrl: (url: string) => url,
    config: { rules: {
      'internal-health': { threshold: 1000 }, 'public-health': { threshold: 1000 },
    } },
    observations: [] as Array<{ key: string }>,
    promInstantQuery: async () => 0,
    probeHttp: async (url: string) => ({ ok: true, elapsedMs: 1, summary: url }),
    probeManagedAgentGateway: async () => gatewayHealth,
    ttftProbeDue: () => ttftDue,
    probeManagedAgentGatewayTtft: async () => { calls.push('ttft'); return gatewayTtft; },
    resolveDobsReadyzUrl: (url: string) => url,
    collectTelemetryGovernanceHealthObservation: async () => {
      calls.push('collectTelemetryGovernanceHealthObservation');
      return telemetryGovernance;
    },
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
  ], 'every local observation, including security, PostgreSQL, target health and governance health, must reach snapshot/reconcile input once');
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
  assert.equal(context.observations.filter(row => row === telemetryGovernance).length, 1, 'telemetry-governance');
  assert.equal(calls.filter(call => call === 'collectTelemetryGovernanceHealthObservation').length, 1);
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
