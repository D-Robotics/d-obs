/**
 * 架构适应度：表结构的两处真源（运行时 ensure*Schema 与 tools/*.sql）之间的差集必须与基线完全一致。
 *
 * 差集本身是既成事实（中心库表由运行时幂等补建、治理表由迁移文件供给），
 * 这里守的是「不悄悄扩大」：新增一张只落在一边的表，必须同步另一边，或显式改基线。
 * 同一张表在多个模块里各写一份 CREATE TABLE 是漂移的常见源头，同样按基线钉住。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const CREATE_TABLE = /create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?([A-Za-z_"][A-Za-z0-9_".]*)/gi;

function tablesIn(files: string[], base: string): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>();
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(CREATE_TABLE)) {
      const name = match[1].replace(/"/g, '').split('.').pop()!.toLowerCase();
      if (name.length < 3 || name === 'if') continue;
      if (!owners.has(name)) owners.set(name, new Set());
      owners.get(name)!.add(path.relative(base, file));
    }
  }
  return owners;
}

const runtimeTables = tablesIn(
  walk(path.join(repoRoot, 'server')).filter((f) => f.endsWith('.ts') && !/\.test\.ts$|\.d\.ts$/.test(f)),
  path.join(repoRoot, 'server'),
);
const sqlTables = tablesIn(
  walk(path.join(repoRoot, 'tools')).filter((f) => f.endsWith('.sql')),
  repoRoot,
);

const RUNTIME_ONLY = [
  'agent_run_records',
  'chat_feedback',
  'conversation_turns',
  'credit_account',
  'credit_daily_reservation',
  'credit_gateway_key_provision_intent',
  'credit_setting',
  'credit_user_key',
  'studio_alert_configuration_audit',
  'studio_alert_evidence_snapshots',
  'studio_alert_incident_activity',
  'studio_alert_incident_occurrences',
  'studio_alert_maintenance_windows',
  'studio_assistant_mutation_claims',
  'studio_daily_usage',
  'studio_device_commands',
  'studio_evolution_runs',
  'studio_evolution_worker_status',
  'studio_experience_summaries',
  'studio_north_star_snapshots',
  'studio_obs_object_bindings',
  'studio_obs_object_registry',
  'studio_obs_tenant_members',
  'studio_ops_events',
  'studio_sli_samples',
].sort();

const SQL_ONLY = [
  'agent_run_observability',
  'studio_remediation_runs',
  'studio_telemetry_audit',
  'studio_telemetry_deletion_ledger',
  'studio_telemetry_payload_grants',
  'studio_telemetry_payloads',
  'studio_trace_backend_mappings',
].sort();

const MULTI_OWNER_TABLES = [
  'studio_alert_checks',
  'studio_alert_incidents',
  'studio_alert_notifications',
  'studio_ops_events',
].sort();

test('运行时建表与 tools/*.sql 的差集与基线一致', () => {
  assert.ok(runtimeTables.size >= 50 && sqlTables.size >= 30, `表数量异常：runtime=${runtimeTables.size} sql=${sqlTables.size}`);
  const runtimeOnly = [...runtimeTables.keys()].filter((name) => !sqlTables.has(name)).sort();
  const sqlOnly = [...sqlTables.keys()].filter((name) => !runtimeTables.has(name)).sort();
  assert.deepEqual(runtimeOnly, RUNTIME_ONLY, '仅运行时建的表发生变化：新表请同步进 tools/*.sql，或显式更新基线');
  assert.deepEqual(sqlOnly, SQL_ONLY, '仅在 SQL 文件建的表发生变化：请确认运行时是否也需要，或显式更新基线');
});

test('同一张表只在一个模块里声明建表语句', () => {
  const multiOwner = [...runtimeTables.entries()]
    .filter(([, owners]) => owners.size > 1)
    .map(([name]) => name)
    .sort();
  assert.deepEqual(multiOwner, MULTI_OWNER_TABLES, '出现新的多处建表声明');
  for (const name of MULTI_OWNER_TABLES) {
    assert.ok(runtimeTables.get(name)!.size <= 2, `${name} 的建表声明增至 ${runtimeTables.get(name)!.size} 处`);
  }
});
