import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { DEFAULT_ALERT_CONFIG, type AlertConfig } from './alert-config.js';
import {
  BACKUP_FRESHNESS_RULE_KEY,
  buildBackupFreshnessObservation,
  collectBackupFreshnessObservation,
  dumpBackupAge,
  evaluateBackupFreshness,
  offsiteBackupAge,
  stateSnapshotBackupAge,
  type BackupAgeItem,
} from './backup-freshness.js';
import { reconcileAlertState } from './studio-alert-state.js';

const rule = DEFAULT_ALERT_CONFIG.rules[BACKUP_FRESHNESS_RULE_KEY];
const present = (ageMinutes: number): BackupAgeItem => ({ name: '数据库转储', status: 'present', ageMinutes });
const snapshot = (ageMinutes: number): BackupAgeItem => ({ name: '数据中心文件快照', status: 'present', ageMinutes });

beforeEach(() => {
  process.env.RDK_BACKUP_DIR = join(tmpdir(), 'd-obs-backup-freshness-test-not-present');
  process.env.RDK_DATA_CENTER_BACKUP_DIR = join(tmpdir(), 'd-obs-backup-freshness-test-not-present');
});
afterEach(() => {
  delete process.env.RDK_BACKUP_DIR;
  delete process.env.RDK_DATA_CENTER_BACKUP_DIR;
});

test('备份新鲜度：两项都在阈值内为正常；任一超时为异常，超时越久级别越高', () => {
  const fresh = evaluateBackupFreshness([present(35), snapshot(12)], rule);
  assert.equal(fresh.unhealthy, false); assert.equal(fresh.unknown, false); assert.equal(fresh.oldestAgeMinutes, 35);

  const warning = evaluateBackupFreshness([present(200), snapshot(12)], rule);
  assert.equal(warning.unhealthy, true); assert.equal(warning.severity, 'warning');

  const critical = evaluateBackupFreshness([present(30), snapshot(721)], rule);
  assert.equal(critical.unhealthy, true); assert.equal(critical.severity, 'critical');

  // 严重阈值以下的超时只到预警：720 分钟的严重线意味着备份已实质停止。
  assert.equal(evaluateBackupFreshness([present(600)], rule).severity, 'warning');
});

test('备份新鲜度：目录存在但没有任何产物按最严重处理（备份脚本空转的场景）', () => {
  const evaluation = evaluateBackupFreshness(
    [present(20), { name: '数据中心文件快照', status: 'missing', reason: 'no_snapshot_found' }], rule);
  assert.equal(evaluation.unhealthy, true); assert.equal(evaluation.severity, 'critical');
  assert.equal(evaluation.oldestAgeMinutes, null);
  assert.match(evaluation.summary, /数据中心文件快照无可用产物（no_snapshot_found）/);
});

test('备份新鲜度：未配置的目录不参与判定；全部未配置时为无法评估，不误报也不关闭在途事故', () => {
  const partial = evaluateBackupFreshness([present(40), { name: '数据中心文件快照', status: 'unknown', reason: 'snapshot_dir_not_present' }], rule);
  assert.equal(partial.unhealthy, false); assert.match(partial.summary, /数据中心文件快照未评估（snapshot_dir_not_present）/);

  const none = evaluateBackupFreshness(
    [{ name: '数据库转储', status: 'unknown', reason: 'backup_dir_not_present' }, { name: '数据中心文件快照', status: 'unknown', reason: 'snapshot_dir_not_present' }],
    rule);
  assert.equal(none.unknown, true); assert.equal(none.unhealthy, false);
  const observation = buildBackupFreshnessObservation(DEFAULT_ALERT_CONFIG, []);
  assert.equal(observation.unknown, true);

  // unknown 观测保留上一轮的确定性状态：仍在异常中的事故不会因此被关闭。
  const prior = { version: 1 as const, keys: { [BACKUP_FRESHNESS_RULE_KEY]: { active: true, notified: true, failureStreak: 5, successStreak: 0 } } };
  const reconciled = reconcileAlertState(prior, [observation]);
  assert.equal(reconciled.state.keys[BACKUP_FRESHNESS_RULE_KEY].active, true);
  assert.equal(reconciled.transitions.length, 0);
});

test('备份新鲜度：按真实目录读取最新快照的年龄，忽略非受管目录', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'backup-freshness-snapshots-'));
  try {
    const latest = 'data-center-20261212T005900000Z-11111111-1111-4111-8111-111111111111';
    for (const name of ['unrelated', latest]) await mkdir(join(dir, name));
    await writeFile(join(dir, latest, 'extras.json'), '{}');
    const age = stateSnapshotBackupAge(Date.now(), dir);
    assert.equal(age.status, 'present'); assert.equal(age.latest, latest);
    // 刚写入的快照年龄为 0：修改时间不会晚于「现在」，也不会因此得出负数。
    assert.equal(age.ageMinutes, 0);
    await rm(join(dir, latest), { recursive: true });
    const missing = stateSnapshotBackupAge(Date.now(), dir);
    assert.equal(missing.status, 'missing'); assert.equal(missing.reason, 'no_snapshot_found');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('备份新鲜度：数据库转储沿用就绪探针的目录与判定，目录缺失时不评估', () => {
  const missing = dumpBackupAge(Date.now());
  assert.equal(missing.status, 'unknown'); assert.equal(missing.reason, 'backup_dir_not_present');
  const disabledConfig: AlertConfig = { ...DEFAULT_ALERT_CONFIG, rules: { ...DEFAULT_ALERT_CONFIG.rules,
    [BACKUP_FRESHNESS_RULE_KEY]: { ...rule, enabled: false } } };
  const disabled = collectBackupFreshnessObservation(disabledConfig);
  assert.equal(disabled.enabled, false); assert.equal(disabled.unhealthy, false); assert.equal(disabled.summary, '规则已停用');
});

test('备份新鲜度：默认配置即启用，阈值为 180 / 720 分钟，连续 1 轮开事故、1 轮恢复', () => {
  assert.equal(rule.enabled, true); assert.equal(rule.threshold, 180); assert.equal(rule.criticalThreshold, 720);
  assert.equal(rule.openAfter, 1); assert.equal(rule.resolveAfter, 1);
  const observation = buildBackupFreshnessObservation(DEFAULT_ALERT_CONFIG, [present(10), snapshot(10)]);
  assert.equal(observation.key, BACKUP_FRESHNESS_RULE_KEY); assert.equal(observation.title, '备份新鲜度');
  assert.equal(observation.unhealthy, false);
});


test('异地备份：未配置不评估；成功状态计入年龄；缺失或失败按缺产物告警并带原因', async () => {
  const now = Date.now();
  assert.equal(offsiteBackupAge(now, { configured: false }).status, 'unknown');

  const dir = await mkdtemp(join(tmpdir(), 'backup-freshness-offsite-'));
  try {
    await writeFile(join(dir, 'offsite-status.json'), JSON.stringify({
      ok: true, reason: '', at: new Date(now - 90 * 60_000).toISOString(),
    }));
    const ok = offsiteBackupAge(now, { dir, configured: true });
    assert.equal(ok.status, 'present');
    assert.equal(ok.ageMinutes, 90);

    await writeFile(join(dir, 'offsite-status.json'), JSON.stringify({
      ok: false, reason: 'ssh_key_unreadable', at: new Date(now).toISOString(),
    }));
    const failed = offsiteBackupAge(now, { dir, configured: true });
    assert.equal(failed.status, 'missing');
    assert.equal(failed.reason, 'offsite_failed:ssh_key_unreadable');
    const evaluation = evaluateBackupFreshness([present(10), snapshot(10), failed], rule);
    assert.equal(evaluation.unhealthy, true);
    assert.equal(evaluation.severity, 'critical');
    assert.match(evaluation.summary, /异地备份无可用产物（offsite_failed:ssh_key_unreadable）/);

    const absent = offsiteBackupAge(now, { dir: join(dir, 'not-there'), configured: true });
    assert.equal(absent.status, 'missing');
    assert.equal(absent.reason, 'offsite_status_missing');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
