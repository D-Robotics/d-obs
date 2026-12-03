import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerVisionPluginPackageRoutes } from './vision-workshop-packages.js';
import { VISION_WORKSHOP_API } from './vision-workshop-operations.js';

test('published plugin downloads enforce identity, fixed kinds, exact bytes and integrity', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vision-published-packages-'));
  const bytes = Buffer.from('controlled fixture zip bytes');
  const item = { kind: 'platform', name: '相机工作坊', version: '1.1.1', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), requirements: ['trusted local host'] };
  const manifest = { schema: 'rdk.vision-plugin-packages.v1', packages: [item] };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest)); await writeFile(join(dir, 'platform.zip'), bytes);
  const app = express(); const router = express.Router();
  registerVisionPluginPackageRoutes(router, { packageDir: dir, access: (req, res, next) => { if (!req.header('x-fixture-owner')) res.status(401).json({ ok: false }); else next(); }, owner: req => req.header('x-fixture-owner') ?? 'ops-admin' });
  app.use('/dobs', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/dobs' + VISION_WORKSHOP_API + '/plugin-packages';
  const headers = { 'x-fixture-owner': 'alice' };
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); await rm(dir, { recursive: true, force: true }); });
  assert.equal((await fetch(base)).status, 401);
  assert.equal((await fetch(base + '/platform/download', { headers: { 'x-fixture-owner': 'ops-admin' } })).status, 403);
  const metadata = await (await fetch(base, { headers })).json() as { packages: unknown[] }; assert.deepEqual(metadata.packages, [{ ...item, downloadPath: VISION_WORKSHOP_API + '/plugin-packages/platform/download' }]);
  const response = await fetch(base + '/platform/download', { headers }); assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/zip'); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal((await fetch(base + '/__proto__/download', { headers })).status, 404);
  assert.equal((await fetch(base + '/studio/download', { headers })).status, 404);
  await writeFile(join(dir, 'platform.zip'), Buffer.from('changed'));
  assert.equal((await fetch(base, { headers })).status, 503);
  assert.equal((await fetch(base + '/platform/download', { headers })).status, 404);
  await rm(join(dir, 'platform.zip')); await symlink(join(dir, 'manifest.json'), join(dir, 'platform.zip'));
  assert.equal((await fetch(base + '/platform/download', { headers })).status, 404);
});

test('plugin package list degrades per entry when a declared package file is missing', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vision-partial-packages-'));
  const studioBytes = Buffer.from('studio fixture zip');
  const studio = { kind: 'studio', name: 'RDK Camera AI · Studio', version: '1.3.0', bytes: studioBytes.length, sha256: createHash('sha256').update(studioBytes).digest('hex'), requirements: ['RDK Studio'] };
  const platform = { kind: 'platform', name: '相机工作坊平台包', version: '1.2.1', bytes: 11, sha256: 'a'.repeat(64), requirements: ['d-obs'] };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ schema: 'rdk.vision-plugin-packages.v1', packages: [platform, studio] }));
  await writeFile(join(dir, 'studio.zip'), studioBytes);
  const app = express(); const router = express.Router();
  registerVisionPluginPackageRoutes(router, { packageDir: dir, access: (_req, _res, next) => next(), owner: () => 'alice' });
  app.use('/dobs', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/dobs' + VISION_WORKSHOP_API + '/plugin-packages';
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); await rm(dir, { recursive: true, force: true }); });
  const metadata = await (await fetch(base)).json() as { packages: Array<{ kind: string }> };
  assert.deepEqual(metadata.packages.map(entry => entry.kind), ['studio']);
  assert.equal((await fetch(base + '/studio/download')).status, 200);
  assert.equal((await fetch(base + '/platform/download')).status, 404);
});

test('plugin package manifest accepts prerelease semver versions such as rc builds', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vision-prerelease-packages-'));
  const studioBytes = Buffer.from('studio rc zip bytes');
  const studio = { kind: 'studio', name: 'RDK Camera AI · Studio', version: '1.5.9-rc.26', bytes: studioBytes.length, sha256: createHash('sha256').update(studioBytes).digest('hex'), requirements: ['RDK Studio'] };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ schema: 'rdk.vision-plugin-packages.v1', packages: [studio] }));
  await writeFile(join(dir, 'studio.zip'), studioBytes);
  const app = express(); const router = express.Router();
  registerVisionPluginPackageRoutes(router, { packageDir: dir, access: (_req, _res, next) => next(), owner: () => 'alice' });
  app.use('/dobs', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/dobs' + VISION_WORKSHOP_API + '/plugin-packages';
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); await rm(dir, { recursive: true, force: true }); });
  const metadata = await (await fetch(base)).json() as { packages: Array<{ kind: string; version: string }> };
  assert.deepEqual(metadata.packages.map(entry => [entry.kind, entry.version]), [['studio', '1.5.9-rc.26']]);
  const res = await fetch(base + '/studio/download');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') ?? '', /rdk-camera-workshop-studio-1\.5\.9-rc\.26\.zip/);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), studioBytes);
});

test('classroom lesson and plugin endpoints enforce owner guard, exact sha256 integrity, and security headers', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vision-classroom-packages-'));
  const lessonBytes = Buffer.from('<!doctype html><title>offline lesson</title>\n', 'utf8');
  const pluginBytes = Buffer.from('classroom slim zip fixture');
  const classroomManifest = {
    schema: 'rdk.vision-workshop-classroom.v1',
    lesson: { bytes: lessonBytes.length, sha256: createHash('sha256').update(lessonBytes).digest('hex') },
    plugin: { bytes: pluginBytes.length, sha256: createHash('sha256').update(pluginBytes).digest('hex') },
  };
  await writeFile(join(dir, 'classroom-manifest.json'), JSON.stringify(classroomManifest));
  await writeFile(join(dir, 'classroom.html'), lessonBytes);
  await writeFile(join(dir, 'classroom.zip'), pluginBytes);
  const app = express(); const router = express.Router();
  registerVisionPluginPackageRoutes(router, {
    packageDir: dir,
    access: (req, res, next) => { if (!req.header('x-fixture-owner')) res.status(401).json({ ok: false }); else next(); },
    owner: req => req.header('x-fixture-owner') ?? 'ops-admin',
  });
  app.use('/dobs', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/dobs' + VISION_WORKSHOP_API;
  const headers = { 'x-fixture-owner': 'alice' };
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); await rm(dir, { recursive: true, force: true }); });

  assert.equal((await fetch(base + '/classroom')).status, 401);
  assert.equal((await fetch(base + '/classroom/plugin', { headers: { 'x-fixture-owner': 'ops-admin' } })).status, 403);

  const lessonRes = await fetch(base + '/classroom', { headers });
  assert.equal(lessonRes.status, 200);
  assert.match(lessonRes.headers.get('content-type') ?? '', /text\/html/);
  assert.match(lessonRes.headers.get('content-security-policy') ?? '', /sandbox allow-scripts/);
  assert.equal(lessonRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(lessonRes.headers.get('etag'), '"' + classroomManifest.lesson.sha256 + '"');
  assert.deepEqual(Buffer.from(await lessonRes.arrayBuffer()), lessonBytes);

  const pluginRes = await fetch(base + '/classroom/plugin', { headers });
  assert.equal(pluginRes.status, 200);
  assert.equal(pluginRes.headers.get('content-type'), 'application/zip');
  assert.match(pluginRes.headers.get('content-disposition') ?? '', /RDK-Camera-AI-Workshop\.zip/);
  assert.equal(pluginRes.headers.get('etag'), '"' + classroomManifest.plugin.sha256 + '"');
  assert.deepEqual(Buffer.from(await pluginRes.arrayBuffer()), pluginBytes);

  await writeFile(join(dir, 'classroom.zip'), Buffer.from('tampered classroom bytes'));
  assert.equal((await fetch(base + '/classroom/plugin', { headers })).status, 503);
});
