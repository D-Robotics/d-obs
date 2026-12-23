import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_PATH = path.join(REPO_ROOT, 'ops', 'backup', 'pg-backup.sh');

test('pg-backup.sh passes bash syntax check and strips uselibpqcompat before pg_dump', () => {
  execFileSync('bash', ['-n', SCRIPT_PATH], { stdio: 'pipe' });

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'd-obs-pg-backup-test-'));
  try {
    const fakeBinDir = path.join(tmp, 'bin');
    const outDir = path.join(tmp, 'backups');
    const capturedArgFile = path.join(tmp, 'captured-url.txt');
    const fakeDump = path.join(fakeBinDir, 'pg_dump');
    const fakeRestore = path.join(fakeBinDir, 'pg_restore');

    execFileSync('mkdir', ['-p', fakeBinDir]);
    writeFileSync(
      fakeDump,
      `#!/usr/bin/env bash
printf '%s' "$2" > "${capturedArgFile}"
head -c 2048 /dev/zero | tr '\\0' 'P'
`,
    );
    writeFileSync(
      fakeRestore,
      `#!/usr/bin/env bash
[ "$1" = "--list" ] && [ -s "$2" ] && echo "TOC OK"
`,
    );
    chmodSync(fakeDump, 0o755);
    chmodSync(fakeRestore, 0o755);

    const run = spawnSync('bash', [SCRIPT_PATH], {
      env: {
        ...process.env,
        RDK_CHAT_CREDITS_DB_URL:
          'postgresql://user:pass@rds.example.com:5432/rdk_credits?sslmode=require&uselibpqcompat=true&application_name=dobs',
        BACKUP_DIR: outDir,
        PGDUMP_BIN: fakeDump,
        PGRESTORE_BIN: fakeRestore,
        BACKUP_OFFSITE_DEST: 'root@offsite.invalid:/var/backups/d-obs',
        BACKUP_OFFSITE_SSH_KEY: path.join(tmp, 'missing_key'),
      },
      encoding: 'utf8',
    });
    const out = run.stdout;

    assert.equal(run.status, 1, '配置了异地备份但私钥不可读时必须显式失败，不能静默跳过');
    assert.match(out, /\[db-backup\] 完成：/);
    assert.match(run.stderr, /异地备份已配置但私钥/);
    const offsiteStatus = JSON.parse(readFileSync(path.join(outDir, 'offsite-status.json'), 'utf8'));
    assert.equal(offsiteStatus.ok, false);
    assert.equal(offsiteStatus.reason, 'ssh_key_unreadable');
    const passedUrl = readFileSync(capturedArgFile, 'utf8');
    assert.equal(passedUrl.includes('uselibpqcompat'), false, 'uselibpqcompat must be stripped');
    assert.equal(passedUrl.includes('sslmode=require'), true, 'sslmode must be preserved');
    assert.equal(passedUrl.includes('application_name=dobs'), true, 'valid libpq params must be preserved');
    const files = readdirSync(outDir);
    assert.equal(files.some((f) => f.endsWith('.dump')), true);
    assert.equal(files.some((f) => f.endsWith('.dump.sha256')), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
