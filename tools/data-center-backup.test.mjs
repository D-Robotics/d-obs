import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { mkdtemp, rm, mkdir, readFile, readdir, cp, symlink, writeFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { backupDataCenter, resolveExtraStateDirs } from './data-center-backup.mjs';
import { DataCenterService } from '../server/monitoring/data-center-service.js';
import { CollectionWorkspaceService } from '../server/monitoring/collection-workspace-service.js';

test('consistent data snapshot restores real bytes and retains only managed backup directories', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'data-center-backup-test-'));
  try {
    const state = join(dir, 'state'), backups = join(dir, 'backups');
    const service = new DataCenterService({ dataDir: state });
    const bytes = Buffer.from('fixture real sample'); const sha256 = createHash('sha256').update(bytes).digest('hex');
    const asset = await service.uploadAsset('fixture:alice', { title: 'fixture', kind: 'document', source: 'cloud', project: 'test', filename: 'sample.txt', mimeType: 'text/plain', sha256 }, bytes);
    const dataset = await service.createDataset('fixture:alice', { name: 'fixture', project: 'test', assetIds: [asset.id] });
    await mkdir(backups); await mkdir(join(backups, 'unrelated')); await symlink(state, join(backups, 'unrelated-link'));
    const first = await backupDataCenter({ stateDir: state, backupDir: backups, keep: 1, now: new Date('2026-10-12T01:00:00.000Z') });
    assert.equal(first.assets, 1); assert.equal(first.manifestSha256, createHash('sha256').update(await readFile(join(backups, first.snapshot, 'manifest.json'))).digest('hex'));
    const restoredDir = join(dir, 'restored'); await cp(join(backups, first.snapshot), restoredDir, { recursive: true });
    const restored = new DataCenterService({ dataDir: restoredDir });
    assert.deepEqual((await restored.readAsset('fixture:alice', asset.id)).data, bytes);
    assert.equal((await restored.getDataset('fixture:alice', dataset.id)).assets[0].sha256, sha256);
    const second = await backupDataCenter({ stateDir: state, backupDir: backups, keep: 1, now: new Date('2026-10-12T02:00:00.000Z') });
    const entries = await readdir(backups); assert.ok(entries.includes(second.snapshot)); assert.ok(!entries.includes(first.snapshot));
    assert.ok(entries.includes('unrelated')); assert.ok(entries.includes('unrelated-link'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('backup refuses unsafe directory relationships and symlink destinations', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'data-center-backup-unsafe-'));
  try {
    const state = join(dir, 'state'); await mkdir(state); const elsewhere = join(dir, 'elsewhere'); await mkdir(elsewhere); const link = join(dir, 'link'); await symlink(elsewhere, link);
    for (const backupDir of [state, join(state, 'snapshots'), dir, link]) await assert.rejects(backupDataCenter({ stateDir: state, backupDir }));
    assert.deepEqual(await readdir(elsewhere), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('combined snapshot restores immutable collection versions/receipts and revokes ingest credentials', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'data-center-collection-backup-')); let collection, restoredCollection;
  try {
    const state = join(dir, 'state'), backups = join(dir, 'backups'); const data = new DataCenterService({ dataDir: state }); const owner = 'sso:alice'; const bytes = Buffer.from('actual captured output\n');
    const task = await data.createTask(owner, { title: 'receive', project: 'test', kind: 'log', source: 'edge', targetId: 'x5', expectedCount: 1 }); const credential = await data.rotateCollectionToken(owner, task.id);
    const upstreamId = randomUUID(); let starts = 0;
    const driver = { moduleId: 'ssh-logs', version: '1.0.0', describe: () => ({ moduleId: 'ssh-logs', version: '1.0.0', mode: 'pull', label: 'Logs', description: 'fixture', available: true, targets: [], configSchema: { fields: [] }, canStart: true, canStop: true }), validate: () => ({}), start: async () => { starts++; return { upstreamId }; }, inspect: async () => ({ state: 'completed', recordCount: 1, byteCount: bytes.length }), export: async () => ({ filename: 'capture.log', mimeType: 'text/plain', kind: 'log', bytes }) };
    collection = new CollectionWorkspaceService({ stateDir: join(state, 'collection-workspace'), drivers: [driver], pollIntervalMs: 0, archive: async (actor, _run, pipeline, artifact) => { const asset = await data.uploadAsset(actor, { title: 'captured', project: pipeline.project, source: pipeline.source, kind: artifact.kind, filename: artifact.filename, mimeType: artifact.mimeType, sha256: createHash('sha256').update(artifact.bytes).digest('hex') }, artifact.bytes); const dataset = await data.createDataset(actor, { name: 'run', project: pipeline.project, assetIds: [asset.id] }); return { assetIds: [asset.id], datasetId: dataset.id }; } });
    const input = { name: 'logs', project: 'test', source: 'edge', moduleId: 'ssh-logs', moduleVersion: '1.0.0', config: {}, createDataset: true }; const pipeline = await collection.savePipeline(owner, input); await collection.savePipeline(owner, { ...input, pipelineId: pipeline.id, name: 'new version' }); const run = await collection.startRun(owner, pipeline.id, 1); const completed = await collection.finalizeRun(owner, run.id);
    const snapshot = await backupDataCenter({ stateDir: state, backupDir: backups }); assert.equal(starts, 1); const restored = join(dir, 'restored'); await cp(join(backups, snapshot.snapshot), restored, { recursive: true });
    const restoredData = new DataCenterService({ dataDir: restored }); restoredCollection = new CollectionWorkspaceService({ stateDir: join(restored, 'collection-workspace'), drivers: [], archive: async () => { throw new Error('must not execute'); }, pollIntervalMs: 0 });
    assert.equal((await restoredCollection.listPipelines(owner))[0].versions.length, 2); assert.deepEqual((await restoredCollection.getRun(owner, run.id)).assetIds, completed.assetIds); assert.deepEqual((await restoredData.readAsset(owner, completed.assetIds[0])).data, bytes); assert.equal((await restoredData.getDataset(owner, completed.datasetId)).assetIds[0], completed.assetIds[0]);
    await assert.rejects(restoredData.validateCollectionToken(task.id, credential.token)); await data.validateCollectionToken(task.id, credential.token); assert.equal((await lstat(join(restored, 'collection-workspace', 'manifest.json'))).mode & 0o777, 0o600);
  } finally { await collection?.dispose(); await restoredCollection?.dispose(); await rm(dir, { recursive: true, force: true }); }
});

test('corrupt collection state aborts combined backup before publishing a snapshot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'data-center-corrupt-collection-backup-')); let collection;
  try {
    const state = join(dir, 'state'), backups = join(dir, 'backups'); const data = new DataCenterService({ dataDir: state }); await data.overview('sso:alice');
    const collectionDir = join(state, 'collection-workspace'); collection = new CollectionWorkspaceService({ stateDir: collectionDir, drivers: [], archive: async () => ({ assetIds: [] }), pollIntervalMs: 0 }); await collection.listPipelines('sso:alice'); await writeFile(join(collectionDir, 'manifest.json'), '{broken');
    await assert.rejects(backupDataCenter({ stateDir: state, backupDir: backups })); assert.deepEqual(await readdir(backups), []);
  } finally { await collection?.dispose(); await rm(dir, { recursive: true, force: true }); }
});

test('extra state directories: absent is reported, present is copied with hashes and restores byte-identical', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'data-center-extra-backup-'));
  try {
    const state = join(dir, 'state'), backups = join(dir, 'backups');
    const data = new DataCenterService({ dataDir: state }); await data.overview('fixture:alice');
    const absent = await backupDataCenter({ stateDir: state, backupDir: backups, extraDirs: [{ name: 'vision-workshop', path: join(dir, 'missing') }] });
    assert.equal(absent.extras[0].status, 'absent');
    assert.equal(absent.extras[0].name, 'vision-workshop');

    const vision = join(dir, 'vision-workshop');
    await mkdir(join(vision, 'assets'), { recursive: true }); await mkdir(join(vision, 'calibration', 'owner', 'exp'), { recursive: true });
    const bytes = Buffer.from('manifest with experiments and hashes'); const asset = Buffer.alloc(200_000, 7);
    await writeFile(join(vision, 'manifest.json'), bytes); await writeFile(join(vision, 'assets', 'a.png'), asset);
    await writeFile(join(vision, 'calibration', 'owner', 'exp', 'ledger.json'), '{"jobs":1}');
    await writeFile(join(vision, 'store.lock'), 'pid'); await symlink('/etc/hostname', join(vision, 'assets', 'escape'));
    const copied = await backupDataCenter({ stateDir: state, backupDir: backups, extraDirs: [{ name: 'vision-workshop', path: vision }] });
    assert.equal(copied.extras[0].status, 'copied'); assert.equal(copied.extras[0].files, 3);
    assert.equal(copied.extras[0].skippedLinks, 2, '锁文件与符号链接不纳入快照'); assert.equal(copied.extras[0].unstable, 0);
    assert.equal(copied.extras[0].bytes, bytes.length + asset.length + '{"jobs":1}'.length);

    // 恢复演练：按 extras.json 逐文件校验哈希后，数据与源目录逐字节一致。
    const snapshot = join(backups, copied.snapshot);
    const inventory = JSON.parse(await readFile(join(snapshot, 'extras.json'), 'utf8'));
    assert.equal(inventory.directories[0].files.length, 3);
    const restoredDir = join(dir, 'restored-vision'); await cp(join(snapshot, 'extras', 'vision-workshop'), restoredDir, { recursive: true });
    for (const file of inventory.directories[0].files) {
      const content = await readFile(join(restoredDir, file.path));
      assert.equal(createHash('sha256').update(content).digest('hex'), file.sha256, file.path);
    }
    assert.deepEqual(await readFile(join(restoredDir, 'assets', 'a.png')), asset);
    await assert.rejects(lstat(join(restoredDir, 'store.lock')));
    // 数据中心本身的快照与恢复不受附加目录影响。
    const restoredData = new DataCenterService({ dataDir: await (async () => { const target = join(dir, 'restored-data'); await cp(snapshot, target, { recursive: true }); return target; })() });
    assert.ok(await restoredData.overview('fixture:alice'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('extra state directories: size cap and unsafe paths skip the directory without failing the data-center snapshot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'data-center-extra-limits-'));
  try {
    const state = join(dir, 'state'), backups = join(dir, 'backups');
    const data = new DataCenterService({ dataDir: state }); await data.overview('fixture:alice');
    const vision = join(dir, 'vision-workshop'); await mkdir(vision); await writeFile(join(vision, 'big.bin'), Buffer.alloc(5_000));
    const capped = await backupDataCenter({ stateDir: state, backupDir: backups, extraDirs: [{ name: 'vision-workshop', path: vision }], extraLimits: { maxBytes: 4_096 } });
    assert.equal(capped.extras[0].status, 'skipped'); assert.equal(capped.extras[0].reason, 'extra_state_too_large');
    await assert.rejects(lstat(join(backups, capped.snapshot, 'extras', 'vision-workshop')));
    await symlink(vision, join(dir, 'linked'));
    const unsafe = await backupDataCenter({ stateDir: state, backupDir: backups, extraDirs: [{ name: 'inside', path: join(state, 'blobs') }, { name: 'linked', path: join(dir, 'linked') }] });
    assert.ok(unsafe.extras.every((item) => item.status === 'skipped' && item.reason === 'unsafe_directory'));
    assert.ok(unsafe.snapshot);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('resolveExtraStateDirs always lists the vision workshop directory and honours RDK_VISION_STATE_DIR / extra pairs', () => {
  const defaults = resolveExtraStateDirs({});
  assert.equal(defaults[0].name, 'vision-workshop'); assert.match(defaults[0].path, /state-d-obs\/vision-workshop$/);
  const configured = resolveExtraStateDirs({ RDK_VISION_STATE_DIR: '/srv/vision', RDK_DATA_CENTER_BACKUP_EXTRA_DIRS: 'assistant=/var/lib/assistant;bad name=/x;=y;nope' });
  assert.equal(configured[0].path, '/srv/vision');
  assert.deepEqual(configured.slice(1), [{ name: 'assistant', path: '/var/lib/assistant' }]);
});

test('backup script actually runs when started through a symlinked release path (production timer layout)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'data-center-backup-symlink-'));
  try {
    const state = join(dir, 'state'), backups = join(dir, 'backups');
    const data = new DataCenterService({ dataDir: state }); await data.overview('fixture:alice');
    const current = join(dir, 'current'); await symlink(resolve('.'), current);
    const script = join(current, 'tools', 'data-center-backup.mjs');
    const env = { ...process.env, RDK_DATA_CENTER_STATE_DIR: state, RDK_DATA_CENTER_BACKUP_DIR: backups,
      RDK_DATA_CENTER_BACKUP_KEEP: '2', RDK_DATA_CENTER_BACKUP_EXTRA_DIRS: '', RDK_VISION_STATE_DIR: join(dir, 'no-vision-state') };
    const run = spawnSync(process.execPath, ['--import', 'tsx', script], { encoding: 'utf8', env, timeout: 60_000 });
    assert.equal(run.status, 0, run.stderr);
    const result = JSON.parse(run.stdout.trim().split('\n').at(-1));
    assert.match(result.snapshot, /^data-center-/);
    assert.equal(result.extras[0].name, 'vision-workshop'); assert.equal(result.extras[0].status, 'absent');
    const entries = await readdir(backups);
    assert.ok(entries.includes(result.snapshot), '经软链路径启动时必须真正产出快照，而不是空转退出');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
