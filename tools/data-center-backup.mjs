#!/usr/bin/env node
/**
 * Consistent snapshots of data-center metadata and immutable blobs, plus extra local
 * state directories (vision workshop experiments and calibration ledgers) that live
 * only on the host disk.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { DataCenterService } from '../server/monitoring/data-center-service.js';
import { CollectionWorkspaceService, COLLECTION_WORKSPACE_CONTRACT } from '../server/monitoring/collection-workspace-service.js';

const managed = /^data-center-\d{8}T\d{9}Z-[0-9a-f-]{36}$/;
const EXTRA_STATE_MAX_BYTES = 1024 * 1024 * 1024;
const EXTRA_STATE_MAX_FILES = 20_000;

/** 未入库的本地状态目录：视觉工作台目录恒在清单内，缺失时如实记为 absent；其余经环境变量追加（name=path;name=path）。 */
export function resolveExtraStateDirs(env = process.env) {
  const dirs = [{ name: 'vision-workshop', path: String(env.RDK_VISION_STATE_DIR ?? '').trim() || join(homedir(), '.local', 'state-d-obs', 'vision-workshop') }];
  for (const item of String(env.RDK_DATA_CENTER_BACKUP_EXTRA_DIRS ?? '').split(';')) {
    const index = item.indexOf('='); const name = index > 0 ? item.slice(0, index).trim() : ''; const path = index > 0 ? item.slice(index + 1).trim() : '';
    if (/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name) && path) dirs.push({ name, path });
  }
  return dirs;
}

async function copyFileWithHash(from, to) {
  const hash = createHash('sha256'); let bytes = 0;
  const meter = new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); bytes += chunk.length; this.push(chunk); callback(); } });
  await pipeline(createReadStream(from), meter, createWriteStream(to, { flags: 'wx', mode: 0o600 }));
  return { sha256: hash.digest('hex'), bytes };
}

/**
 * 这些目录由在线服务直接写盘，没有可供备份进程复用的锁协议，因此以「流式复制并校验」
 * 代替加锁：复制时逐文件计算哈希，复制后复核源文件的大小与修改时间，期间被改写的文件
 * 重试一次，仍在变化则标记 unstable。锁文件与符号链接不纳入快照。
 */
async function snapshotExtraState(source, output, limits) {
  const root = resolve(source);
  try { const stat = await lstat(root); if (!stat.isDirectory() || stat.isSymbolicLink()) return { status: 'skipped', reason: 'unsafe_directory' }; }
  catch (error) { if (error?.code === 'ENOENT') return { status: 'absent' }; throw error; }
  const files = []; const skipped = []; let bytes = 0;
  try {
    let count = 0;
    const walk = async (directory, relative) => {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const from = join(directory, entry.name); const rel = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) { skipped.push({ path: rel, reason: 'symlink' }); continue; }
        if (entry.isDirectory()) { await walk(from, rel); continue; }
        if (!entry.isFile()) { skipped.push({ path: rel, reason: 'not_regular_file' }); continue; }
        if (entry.name.endsWith('.lock')) { skipped.push({ path: rel, reason: 'lock_file' }); continue; }
        const before = await lstat(from);
        if (before.size > limits.maxBytes - bytes) throw Object.assign(new Error('extra_state_too_large'), { code: 'extra_state_too_large' });
        if (count + 1 > limits.maxFiles) throw Object.assign(new Error('extra_state_too_many_files'), { code: 'extra_state_too_many_files' });
        bytes += before.size; count += 1;
        const target = join(output, rel); await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        const digest = await copyFileWithHash(from, target);
        const after = await lstat(from);
        let unstable = false;
        if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
          await rm(target, { force: true });
          const again = await lstat(from); const retry = await copyFileWithHash(from, target); const settled = await lstat(from);
          digest.sha256 = retry.sha256; digest.bytes = retry.bytes;
          unstable = settled.size !== again.size || settled.mtimeMs !== again.mtimeMs;
        }
        files.push({ path: rel, ...digest, ...(unstable ? { unstable: true } : {}) });
      }
    };
    await walk(root, '');
    return { status: 'copied', files, skipped, bytes };
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    if (error?.code === 'extra_state_too_large' || error?.code === 'extra_state_too_many_files') return { status: 'skipped', reason: error.code, files: [], skipped };
    throw error;
  }
}

function overlaps(a, b) { return a === b || a.startsWith(b + '/') || b.startsWith(a + '/'); }

export async function backupDataCenter({ stateDir, backupDir, keep = 24, now = new Date(), extraDirs = resolveExtraStateDirs(), extraLimits }) {
  if (!stateDir || !backupDir || !Number.isSafeInteger(keep) || keep < 1 || keep > 168 || !Number.isFinite(now.getTime())) throw new Error('invalid_backup_options');
  const limits = {
    maxBytes: Number(process.env.RDK_DATA_CENTER_BACKUP_EXTRA_MAX_BYTES) > 0 ? Number(process.env.RDK_DATA_CENTER_BACKUP_EXTRA_MAX_BYTES) : EXTRA_STATE_MAX_BYTES,
    maxFiles: EXTRA_STATE_MAX_FILES, ...(extraLimits ?? {}),
  };
  const source = resolve(stateDir); const destination = resolve(backupDir);
  if (destination === source || destination.startsWith(source + '/') || source.startsWith(destination + '/')) throw new Error('invalid_backup_directory');
  await mkdir(destination, { recursive: true, mode: 0o700 });
  const stat = await lstat(destination); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('unsafe_backup_directory');
  await chmod(destination, 0o700);
  const name = 'data-center-' + now.toISOString().replace(/[-:.]/g, '') + '-' + randomUUID();
  const staging = join(destination, '.' + name + '.pending');
  const service = new DataCenterService({ dataDir: source });
  let collection;
  try {
    const collectionDir = join(source, 'collection-workspace');
    try {
      const configured = await lstat(collectionDir);
      if (!configured.isDirectory() || configured.isSymbolicLink()) throw new Error('unsafe_collection_state_directory');
      collection = new CollectionWorkspaceService({ stateDir: collectionDir, drivers: [], archive: async () => { throw new Error('backup_execution_forbidden'); }, pollIntervalMs: 0 });
    } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    const perform = async () => {
      const result = await service.backupState(staging);
      if (collection) {
        // Fixed lock order: collection metadata first, then data assets. Do not
        // re-enter a collection service method while holding its lock.
        const descriptor = await open(join(collectionDir, 'manifest.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
        let content;
        try { const stat = await descriptor.stat(); if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('unsafe_collection_manifest'); content = await descriptor.readFile(); } finally { await descriptor.close(); }
        const output = join(staging, 'collection-workspace'); await mkdir(output, { mode: 0o700 });
        for (const [filename, data] of [['manifest.json', content], ['initialized', Buffer.from(COLLECTION_WORKSPACE_CONTRACT)]]) {
          const file = await open(join(output, filename), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
          try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
        }
        const directory = await open(output, constants.O_RDONLY); try { await directory.sync(); } finally { await directory.close(); }
      }
      return result;
    };
    const result = collection ? await collection.withExclusiveStorageLock(perform) : await perform();
    // 额外状态目录在同一份快照内各自成目录，逐文件哈希写入 extras.json 供恢复时校验。
    const directories = [];
    for (const extra of extraDirs) {
      const safe = resolve(extra.path);
      if (overlaps(safe, destination) || overlaps(safe, source)) { directories.push({ name: extra.name, status: 'skipped', reason: 'unsafe_directory' }); continue; }
      directories.push({ name: extra.name, ...(await snapshotExtraState(safe, join(staging, 'extras', extra.name), limits)) });
    }
    const summary = await open(join(staging, 'extras.json'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await summary.writeFile(JSON.stringify({ version: 1, completedAt: result.completedAt, directories })); await summary.sync(); } finally { await summary.close(); }
    const manifest = await readFile(join(staging, 'manifest.json'));
    const sha256 = createHash('sha256').update(manifest).digest('hex');
    await rename(staging, join(destination, name));
    const directory = await open(destination, constants.O_RDONLY); try { await directory.sync(); } finally { await directory.close(); }
    const snapshots = [];
    for (const entry of await readdir(destination)) {
      if (!managed.test(entry)) continue;
      const item = await lstat(join(destination, entry));
      if (item.isDirectory() && !item.isSymbolicLink()) snapshots.push(entry);
    }
    snapshots.sort().reverse();
    for (const old of snapshots.slice(keep)) await rm(join(destination, old), { recursive: true });
    return { snapshot: name, assets: result.assets, manifestSha256: sha256, completedAt: result.completedAt,
      extras: directories.map((item) => ({ name: item.name, status: item.status, ...(item.reason ? { reason: item.reason } : {}),
        files: item.files?.length ?? 0, unstable: item.files?.filter((file) => file.unstable).length ?? 0, skippedLinks: item.skipped?.length ?? 0, bytes: item.bytes ?? 0 })) };
  } catch (error) { await rm(staging, { recursive: true, force: true }); throw error; }
  finally { await collection?.dispose(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length > 2) throw new Error('environment_configuration_required');
    const result = await backupDataCenter({ stateDir: process.env.RDK_DATA_CENTER_STATE_DIR,
      backupDir: process.env.RDK_DATA_CENTER_BACKUP_DIR || '/var/backups/d-obs-data-center',
      keep: process.env.RDK_DATA_CENTER_BACKUP_KEEP ? Number(process.env.RDK_DATA_CENTER_BACKUP_KEEP) : 24 });
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch { process.stderr.write('data_center_backup_failed\n'); process.exitCode = 1; }
}
