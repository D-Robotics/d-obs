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

test('offsite verifies the uploaded bytes and sidecar before retention, fails closed on SSH rejection', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'offsite-'));
  try {
    const local = path.join(tmp, 'local');
    const remote = path.join(tmp, 'other');
    const marker = path.join(tmp, 'pruned');
    execFileSync('mkdir', ['-p', remote]);
    const stub = (name, body) => {
      const dest = path.join(tmp, name);
      writeFileSync(dest, '#!/bin/bash\nset -eu\n' + body + '\n', {mode:0o700});
      return dest;
    };
    const dump = stub('dump','head -c 4096 /dev/zero');
    const restore = stub('restore','true');
    stub('ssh', [
      'cmd="${!#}"',
      'case "$cmd" in',
      '  cd*) bash -c "$cmd" ;;',
      '  find*) [ "$CASE" != prune ] || exit 1; touch "$MARKER" ;;',
      '  *) exit 5 ;;',
      'esac',
    ].join('\n'));
    stub('rsync', [
      '[[ "$4" == "-e" && "$5" == *IdentitiesOnly* && "$5" == *StrictHostKeyChecking=yes* ]]',
      'if [ "$CASE" = deny ]; then echo "Permission denied (publickey)." >&2; exit 255; fi',
      'cp "$6" "$7" "$TARGET/"',
      'if [ "$CASE" = corrupt ]; then echo x >>"$TARGET/${6##*/}"; fi',
      'if [ "$CASE" = sidecar ]; then echo x >>"$TARGET/${7##*/}"; fi',
    ].join('\n'));
    for (const [variant,reason] of [['deny','ssh_key_rejected'],['corrupt','remote_checksum_failed'],
        ['sidecar','remote_checksum_failed'],['prune','remote_prune_failed'],['ok','']]) {
      const run = spawnSync('bash',[SCRIPT_PATH],{encoding:'utf8',env:{
        PATH:tmp+':'+process.env.PATH, CASE:variant, MARKER:marker,TARGET:remote,PGDUMP_BIN:dump,PGRESTORE_BIN:restore,
        BACKUP_DIR:local,RDK_CHAT_CREDITS_DB_URL:'postgresql://example/sample',BACKUP_OFFSITE_DEST:'backup@other:'+remote,
        BACKUP_OFFSITE_SSH:'backup@other',BACKUP_OFFSITE_DIR:remote,BACKUP_OFFSITE_SSH_KEY:dump,
      }});
      assert.equal(run.status,reason?1:0,run.stderr);
      const status=JSON.parse(readFileSync(path.join(local,'offsite-status.json'),'utf8'));
      assert.equal(status.reason,reason,variant);
      assert.equal(status.ok,!reason);
      assert.equal(readdirSync(tmp).includes('pruned'),!reason);
    }
  } finally { rmSync(tmp,{recursive:true,force:true}); }
});
