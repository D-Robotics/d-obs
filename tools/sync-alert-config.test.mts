import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { syncAlertConfig, type AlertConfigSyncDeps } from './sync-alert-config.mts';

const BASE_DOC = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify(
    {
      version: 1,
      updatedAt: '2026-12-02T12:00:00.000Z',
      global: { enabled: true },
      notification: { feishuWebhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-token-never-print' },
      security: { sshTrustedIps: ['10.0.0.0/8'], nginxTrustedIps: [] },
      rules: { 'disk-space': { enabled: true, threshold: 90, criticalThreshold: 95 } },
      ...overrides,
    },
    null,
    2,
  ) + '\n';

test('syncAlertConfig --status reports divergence without leaking secrets', async () => {
  const pgText = BASE_DOC({ security: { sshTrustedIps: ['10.0.0.0/8', '192.0.2.1'], nginxTrustedIps: [] } });
  const fileText = BASE_DOC({ security: { sshTrustedIps: ['10.0.0.0/8'], nginxTrustedIps: [] } });
  const deps: AlertConfigSyncDeps = {
    pgEnabled: () => true,
    readPg: async () => pgText,
    writePg: async () => { throw new Error('must not write in status mode'); },
    readDisk: async () => fileText,
    writeDisk: async () => { throw new Error('must not write in status mode'); },
  };
  const report = await syncAlertConfig({ mode: 'status', filePath: '/tmp/fake-config.json' }, deps);
  assert.equal(report.authoritativeSource, 'postgres');
  assert.equal(report.parity, 'diverged');
  assert.deepEqual(report.diffTopKeys, ['security']);
  assert.deepEqual(report.diffRuleKeys, []);
  assert.equal(report.pg.securityAllowlistCount, 2);
  assert.equal(report.file.securityAllowlistCount, 1);
  assert.equal(JSON.stringify(report).includes('secret-token-never-print'), false);
});

test('syncAlertConfig --file-to-pg supports dry-run, validates schema, and writes PG when applied', async () => {
  const writes: Array<{ text: string; by: string }> = [];
  let pgText: string | null = BASE_DOC({ updatedAt: '2026-12-01T00:00:00.000Z' });
  const fileText = BASE_DOC({ updatedAt: '2026-12-02T13:00:00.000Z' });
  const deps: AlertConfigSyncDeps = {
    pgEnabled: () => true,
    readPg: async () => pgText,
    writePg: async (text, by) => { writes.push({ text, by }); pgText = text; },
    readDisk: async () => fileText,
    writeDisk: async () => null,
  };
  const dry = await syncAlertConfig({ mode: 'file-to-pg', dryRun: true, filePath: '/tmp/fake.json' }, deps);
  assert.equal(dry.applied, false);
  assert.equal(writes.length, 0);

  const real = await syncAlertConfig({ mode: 'file-to-pg', dryRun: false, filePath: '/tmp/fake.json' }, deps);
  assert.equal(real.applied, true);
  assert.equal(real.parity, 'in_sync');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].by, 'cli-sync-file-to-pg');
  assert.equal(pgText, fileText);
});

test('syncAlertConfig --file-to-pg rejects invalid security IP before touching PG', async () => {
  const badText = BASE_DOC({ security: { sshTrustedIps: ['not-an-ip!!'], nginxTrustedIps: [] } });
  let written = false;
  await assert.rejects(
    syncAlertConfig(
      { mode: 'file-to-pg', filePath: '/tmp/bad.json' },
      {
        pgEnabled: () => true,
        readPg: async () => BASE_DOC(),
        writePg: async () => { written = true; },
        readDisk: async () => badText,
        writeDisk: async () => null,
      },
    ),
  );
  assert.equal(written, false);
});

test('syncAlertConfig --pg-to-file atomically writes 0600 file and keeps 0600 backup', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'alert-sync-'));
  const filePath = path.join(dir, 'config.json');
  const oldDisk = BASE_DOC({ updatedAt: '2026-12-01T00:00:00.000Z' });
  const pgText = BASE_DOC({ updatedAt: '2026-12-02T15:00:00.000Z', security: { sshTrustedIps: ['203.0.113.9'], nginxTrustedIps: [] } });
  try {
    await writeFile(filePath, oldDisk, { mode: 0o600 });
    const report = await syncAlertConfig(
      { mode: 'pg-to-file', filePath },
      {
        pgEnabled: () => true,
        readPg: async () => pgText,
        writePg: async () => { throw new Error('must not write PG'); },
        readDisk: async (p) => readFile(p, 'utf8'),
        writeDisk: async (p, text) => {
          const bak = `${p}.bak-test`;
          await writeFile(bak, await readFile(p, 'utf8'), { mode: 0o600 });
          await writeFile(p, text, { mode: 0o600 });
          return bak;
        },
      },
    );
    assert.equal(report.applied, true);
    assert.equal(report.parity, 'in_sync');
    assert.ok(report.backupPath);
    assert.equal(await readFile(filePath, 'utf8'), pgText);
    assert.equal(await readFile(report.backupPath, 'utf8'), oldDisk);
    assert.equal((await stat(filePath)).mode & 0o777, 0o600);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
