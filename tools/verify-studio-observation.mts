/** Owned source integration: actual Electron IPC + renderer collector -> HTTP -> PostgreSQL -> log mirror.
 * Requires a Studio checkout, Electron/Playwright/esbuild there, and local initdb/postgres binaries.
 * Uses only a fresh temporary database, hidden window and profile; no board or user session.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer as httpServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const option = (name: string) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const studio = await realpath(option('--studio-root') || path.resolve('../rdstudio-web-master'));
const output = path.resolve(option('--out') || `artifacts/studio-observation-${Date.now()}`);
await mkdir(output, { recursive: true });
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'studio-observation-')));
const requireStudio = createRequire(path.join(studio, 'package.json'));
const { _electron } = requireStudio('playwright');
const { build } = requireStudio('esbuild');
const { Pool } = requireStudio('pg');
const report: Record<string, unknown> = { scope: 'owned source fixture; excludes packaged release, real SSO and physical Type-C hardware', studio, output };
let database: ReturnType<typeof spawn> | undefined;
let electron: any;
let pool: any;
let server: ReturnType<typeof httpServer> | undefined;
let databaseExit: Promise<unknown> | undefined;
let databaseLog = '';
let electronLog = '';
const selectedSources = [
  ...['shared/client-error-telemetry.ts', 'server/central-telemetry-http-client.ts', 'server/monitoring/ops-event-store.ts', 'server/monitoring/client-error-telemetry.ts', 'src/utils/client-error-telemetry.ts', 'src/utils/operation-observation.ts',
    'src/utils/observed-fetch.ts', 'src/hooks/useToastStore.ts', 'src/utils/console-log-capture.ts', 'src/utils/jsonApiRequest.ts', 'src/utils/apiBase.ts',
    'electron/managers/client-error-telemetry-manager.mjs', 'electron/managers/ipc-utils.mjs', 'electron/managers/ipc-observation.mjs']
    .map((file) => path.join(studio, file)),
  ...['shared/client-error-telemetry.ts', 'server/central-telemetry-http-client.ts', 'server/monitoring/client-error-telemetry.ts', 'server/monitoring/ops-event-store.ts', 'server/monitoring/ops-event-log-mirror.ts']
    .map((file) => path.resolve(file)),
];
const sourceHashes = async () => Object.fromEntries(await Promise.all(selectedSources.map(async (file) => [file, createHash('sha256').update(await readFile(file)).digest('hex')])));
const initialHashes = await sourceHashes();
report.sourceHashes = initialHashes;
try {
  const reserved = netServer();
  await new Promise<void>((resolve) => reserved.listen(0, '127.0.0.1', resolve));
  const address = reserved.address();
  assert(address && typeof address === 'object');
  const port = address.port;
  await new Promise<void>((resolve) => reserved.close(() => resolve()));
  const data = path.join(root, 'postgres');
  const initialized = spawnSync('initdb', ['-D', data, '-A', 'trust', '--username=observation_fixture', '--no-locale', '-E', 'UTF8'], { encoding: 'utf8' });
  assert.equal(initialized.status, 0, initialized.stderr || String(initialized.error));
  database = spawn('postgres', ['-D', data, '-k', root, '-h', '127.0.0.1', '-p', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  databaseExit = new Promise((resolve) => database!.once('exit', (code, signal) => resolve({ code, signal })));
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Owned PostgreSQL startup timed out')), 15000);
    const consume = (chunk: Buffer) => {
      databaseLog += chunk.toString();
      if (databaseLog.includes('database system is ready to accept connections')) { clearTimeout(timeout); resolve(); }
    };
    database!.stdout!.on('data', consume); database!.stderr!.on('data', consume);
    database!.once('error', reject);
    database!.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Owned PostgreSQL exited ${code}`)); });
  });
  process.env.RDK_CHAT_CREDITS_DB_URL = `postgresql://observation_fixture@127.0.0.1:${port}/postgres`;
  process.env.NODE_ENV = 'production';
  pool = new Pool({ connectionString: process.env.RDK_CHAT_CREDITS_DB_URL, allowExitOnIdle: true });
  await pool.query(`create table public.studio_ops_events (
    id uuid primary key default gen_random_uuid(), occurred_at timestamptz not null, component text not null,
    event_code text not null, outcome text not null, severity_hint text not null, fingerprint text not null,
    safe_summary text, metadata jsonb not null, correlation jsonb not null,
    tenant_id text not null default 'platform', created_at timestamptz not null default now())`);
  const consumerContract = await import('../shared/client-error-telemetry.js');
  const producerContract = await import(pathToFileURL(path.join(studio, 'shared/client-error-telemetry.ts')).href);
  assert.deepEqual(consumerContract.CLIENT_ERROR_SOURCES, producerContract.CLIENT_ERROR_SOURCES);
  const store = await import('../server/monitoring/ops-event-store.js');
  store.configureOpsEventPoolForTest(pool);
  const receiver = await import('../server/monitoring/client-error-telemetry.js');
  let deliveries = 0;
  let deferred = false;
  let replayBody: unknown;
  server = httpServer(async (request, response) => {
    try {
      if (request.url === '/bundle.js') { response.setHeader('content-type', 'text/javascript'); response.end(await readFile(path.join(root, 'bundle.js'))); return; }
      if (request.url === '/api/telemetry/client-errors') {
        let text = ''; for await (const chunk of request) text += chunk;
        const events = receiver.normalizeClientErrorTelemetryBatch(JSON.parse(text));
        replayBody = JSON.parse(text);
        deliveries++;
        // First delivery stays in the real client queue until the user retries.
        if (!deferred) { deferred = true; response.writeHead(202, { 'content-type': 'application/json' }); response.end('{"deferred":true}'); return; }
        const ok = await receiver.persistClientErrorTelemetry(events, 'owned-fixture-user');
        response.writeHead(ok ? 202 : 503, { 'content-type': 'application/json' }); response.end(JSON.stringify({ ok, accepted: ok ? events.length : 0 })); return;
      }
      if (request.url?.startsWith('/api/typec/')) {
        const envelope = request.url.endsWith('envelope');
        response.writeHead(envelope ? 200 : 503, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: false, verified: false, code: 'SSH_CONNECT_TIMEOUT', error: 'SSH failed host=192.168.8.1 password=fixture-secret' })); return;
      }
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Owned observation fixture</h1><button id="run">Run failed operations</button><p id="state">ready</p><script type="module" src="/bundle.js"></script></body></html>');
    } catch (error) { response.writeHead(500); response.end(String(error)); }
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const webAddress = server.address(); assert(webAddress && typeof webAddress === 'object');
  const origin = `http://127.0.0.1:${webAddress.port}`;
  const imports = (file: string) => JSON.stringify(path.join(studio, file));
  await build({ stdin: { contents: `
    import { startClientErrorTelemetry, flushClientErrors } from ${imports('src/utils/client-error-telemetry.ts')};
    import { appendStudioLog } from ${imports('src/utils/console-log-capture.ts')};
    import { jsonApiRequest } from ${imports('src/utils/jsonApiRequest.ts')};
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { ToastProvider, useToastStore } from ${imports('src/hooks/useToastStore.ts')};
    const validation = document.createElement('div'); document.body.appendChild(validation);
    function ValidationProbe() {
      const { addToast, toasts } = useToastStore();
      return React.createElement('div', null,
        React.createElement('button', { onClick: () => addToast('Select a Type-C interface', 'warning') }, 'Validate missing interface'),
        React.createElement('span', null, toasts[0]?.message || ''));
    }
    createRoot(validation).render(React.createElement(ToastProvider, null, React.createElement(ValidationProbe)));
    sessionStorage.setItem('rdk_sso_user_snapshot', JSON.stringify({ id: 'owned-fixture-user' }));
    startClientErrorTelemetry();
    window.fixtureFlush = flushClientErrors;
    document.querySelector('#run').onclick = async () => {
      appendStudioLog('info', '[TypeC] 开始闪连流程');
      const envelope = await window.rdkDesktop.fixtureFailure();
      if (envelope.ok !== false) throw new Error('IPC result was changed');
      try { await window.rdkDesktop.fixtureThrow(); } catch (error) { if (!error.message.includes('fixture IPC exception')) throw error; }
      for (const endpoint of ['failure', 'envelope']) {
        try { await jsonApiRequest('/api/typec/' + endpoint, undefined, { retry: false, suppressErrorDispatch: true }); } catch {}
      }
      await fetch('/api/typec/native');
      appendStudioLog('error', '[TypeC] SSH 验证失败 host=192.168.8.1 password=fixture-secret');
      console.warn('[fixture] connection failed');
      appendStudioLog('info', '[TypeC] SSH 验证成功');
      document.querySelector('#state').textContent = 'failures observed; waiting for periodic IPC drain';
    };`, resolveDir: studio, sourcefile: 'owned-observation-entry.ts', loader: 'ts' }, bundle: true, format: 'esm', platform: 'browser', outfile: path.join(root, 'bundle.js'), define: { 'import.meta.env': JSON.stringify({ DEV: false, BASE_URL: '/', VITE_APP_VERSION: '1.3.6' }), 'process.env.NODE_ENV': '"production"' } });
  const main = `const { app, BrowserWindow, ipcMain } = require('electron');
    app.setPath('userData', ${JSON.stringify(path.join(root, 'profile'))});
    let window;
    app.whenReady().then(async () => {
    const { installDesktopClientErrorCapture } = await import(${JSON.stringify(pathToFileURL(path.join(studio, 'electron/managers/client-error-telemetry-manager.mjs')).href)});
    const { ipcHandle } = await import(${JSON.stringify(pathToFileURL(path.join(studio, 'electron/managers/ipc-utils.mjs')).href)});
    installDesktopClientErrorCapture({ app, ipcMain, getMainWindow: () => window });
    ipcHandle('fixture-failure', () => ({ ok: false, error: 'Type-C permission failed password=fixture-secret', output: 'private-output' }));
    ipcHandle('fixture-throw', () => { throw new Error('fixture IPC exception'); });
    window = new BrowserWindow({ show: false, width: 900, height: 600, webPreferences: { preload: ${JSON.stringify(path.join(root, 'preload.cjs'))}, contextIsolation: true, sandbox: true } });
    window.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith(${JSON.stringify(origin + '/')}) }));
    await window.loadURL(${JSON.stringify(origin)});
    app.on('window-all-closed', () => app.quit());
    }).catch((error) => { console.error(error); app.exit(1); });`;
  await writeFile(path.join(root, 'main.cjs'), main);
  const channels = requireStudio(path.join(studio, 'electron/managers/ipc-channels.cjs')).IPC_CHANNELS;
  await writeFile(path.join(root, 'preload.cjs'), `const { contextBridge, ipcRenderer } = require('electron'); contextBridge.exposeInMainWorld('rdkDesktop', { apiBase: ${JSON.stringify(origin)}, fixtureFailure: () => ipcRenderer.invoke('fixture-failure'), fixtureThrow: () => ipcRenderer.invoke('fixture-throw'), drainClientErrors: () => ipcRenderer.invoke(${JSON.stringify(channels.clientErrorsDrain)}) });`);
  const { ELECTRON_RUN_AS_NODE: _nodeMode, ...electronEnvironment } = process.env;
  electron = await _electron.launch({ executablePath: requireStudio('electron'), args: [path.join(root, 'main.cjs')], env: electronEnvironment, timeout: 30000 });
  const child = electron.process();
  child.stdout?.on('data', (chunk: Buffer) => { electronLog += chunk.toString(); });
  child.stderr?.on('data', (chunk: Buffer) => { electronLog += chunk.toString(); });
  report.electronPid = child.pid;
  report.electronVersion = await electron.evaluate(({ app }: any) => app.getVersion());
  const page = await electron.firstWindow();
  const pageErrors: string[] = [];
  page.on('pageerror', (error: Error) => pageErrors.push(error.message));
  await page.getByRole('button', { name: 'Validate missing interface' }).click();
  await page.getByText('Select a Type-C interface', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Run failed operations' }).click();
  await page.waitForFunction(() => document.querySelector('#state')?.textContent?.includes('failures observed'));
  await page.waitForFunction(() => Object.values(localStorage).some((value) => value.includes('ipc_failure')), undefined, { timeout: 45000 });
  await page.evaluate(async () => { await (window as any).fixtureFlush(); });
  await page.evaluate(async () => { await (window as any).fixtureFlush(); });
  const result = await pool.query('select event_code, outcome, safe_summary, metadata, correlation from public.studio_ops_events order by created_at');
  const records = result.rows;
  assert(records.some((row: any) => row.metadata.code === 'ui_feedback'));
  assert(records.some((row: any) => row.metadata.source === 'ipc_failure'));
  assert(records.some((row: any) => row.metadata.source === 'electron_main'));
  assert(records.filter((row: any) => row.metadata.source === 'api_error').length >= 3);
  assert(records.some((row: any) => row.event_code === 'client_error'));
  assert(records.some((row: any) => row.event_code === 'client_observation' && row.outcome === 'ok'));
  assert(records.every((row: any) => row.correlation.user_id === 'owned-fixture-user'));
  assert(!/fixture-secret|private-output|192\.168\.8\.1/.test(JSON.stringify(records)));
  const count = records.length;
  const replay = receiver.normalizeClientErrorTelemetryBatch(replayBody);
  assert.equal(await receiver.persistClientErrorTelemetry(replay, 'owned-fixture-user'), true);
  assert.equal(Number((await pool.query('select count(*) from public.studio_ops_events')).rows[0].count), count);
  // A stale occurrence must dedupe by recent receipt, even after a lost ACK.
  const stale = receiver.normalizeClientErrorTelemetryBatch({ events: [{
    source: 'operation_log', level: 'error', message: 'offline TypeC failure',
    occurredAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(), eventId: 'offline-retry-fixture-001',
  }] });
  assert.equal(await receiver.persistClientErrorTelemetry(stale, 'owned-fixture-user'), true);
  assert.equal(await receiver.persistClientErrorTelemetry(stale, 'owned-fixture-user'), true);
  assert.equal(Number((await pool.query('select count(*) from public.studio_ops_events')).rows[0].count), count + 1);
  const offlineRow = (await pool.query("select occurred_at from public.studio_ops_events where metadata->>'event_id' = 'offline-retry-fixture-001'")).rows[0];
  assert(Date.now() - new Date(offlineRow.occurred_at).getTime() > 60 * 60_000);
  report.staleRetryDeduplicated = true;
  const { mirrorOpsEventsToLogs } = await import('../server/monitoring/ops-event-log-mirror.js');
  const mirrored: any[] = [];
  await mirrorOpsEventsToLogs(pool, null, async (_owner, rows) => { mirrored.push(...rows); return rows.length; });
  assert(mirrored.some((row) => row.attributes['event.code'] === 'client_observation'));
  assert.equal(pageErrors.length, 0, JSON.stringify(pageErrors));
  await page.screenshot({ path: path.join(output, 'fixture.png') });
  assert.deepEqual(await sourceHashes(), initialHashes, 'Selected source files changed during the owned run');
  report.result = 'passed'; report.records = records; report.deliveries = deliveries; report.mirrored = mirrored.length;
  report.bundleSha256 = createHash('sha256').update(await readFile(path.join(root, 'bundle.js'))).digest('hex');
} catch (error) { report.result = 'failed'; report.error = error instanceof Error ? error.stack : String(error); process.exitCode = 1; }
finally {
  if (electron) { const child = electron.process(); await electron.close(); report.electronExit = { code: child.exitCode, signal: child.signalCode }; }
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  if (pool) await pool.end();
  if (database && database.exitCode === null) database.kill('SIGTERM');
  if (databaseExit) report.postgresExit = await databaseExit;
  await writeFile(path.join(output, 'postgres.log'), databaseLog);
  await writeFile(path.join(output, 'electron.log'), electronLog);
  await writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
  await rm(root, { recursive: true, force: true });
}
console.log(JSON.stringify({ result: report.result, output, error: report.error, records: Array.isArray(report.records) ? report.records.length : 0 }));
