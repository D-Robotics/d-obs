import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('local workbench authenticates the standalone MCP connector and rejects a public credential file', { timeout: 20000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'camera-local-auth-'));
  const credentialFile = path.join(root, 'credential');
  const configFile = path.join(root, 'config.json');
  const credential = 'fixture-local-camera-admin-0123456789';
  let child;
  const start = () => {
    child = spawn(process.execPath, ['--import', 'tsx', 'tools/vision-workshop-local.mts', configFile], { stdio: ['ignore', 'pipe', 'pipe'] });
    return child;
  };
  try {
    await writeFile(credentialFile, credential, { mode: 0o600 });
    // Reserve a free port through the OS; release before spawning the listener.
    const { createServer } = await import('node:net');
    const reservation = createServer();
    reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    await writeFile(configFile, JSON.stringify({ port, stateDir: path.join(root, 'state'), adapters: [], adminCredentialFile: credentialFile }), { mode: 0o600 });
    start();
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const deadline = Date.now() + 8000;
    while (!stdout.includes('Camera workbench:')) {
      if (child.exitCode !== null || Date.now() > deadline) throw new Error('Workbench startup failed: ' + stderr.replaceAll(credential, '[private]'));
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    const invoke = token => fetch(`http://127.0.0.1:${port}/api/ops/vision-workshop/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': token, 'x-rdk-ops-action': 'observability' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const denied = await invoke('wrong-fixture-credential');
    assert.equal(denied.status, 403); await denied.body.cancel();
    const anonymous = await fetch(`http://127.0.0.1:${port}/api/ops/observability/vision-workshop/experiments`);
    assert.equal(anonymous.status, 403); await anonymous.body.cancel();
    const page = await fetch(`http://127.0.0.1:${port}/ops-observability/vision-workshop`);
    const html = await page.text();
    assert.match(html, /data-local-operator-login="true"/);
    assert.match(html, /id="localAccessForm"/);
    assert.ok(!html.includes(credential));
    const accepted = await invoke(credential);
    assert.equal(accepted.status, 200);
    const body = await accepted.json();
    assert.ok(body.result.tools.some(tool => tool.name === 'vision_camera_probe'));
    assert.ok(!JSON.stringify(body).includes(credential));
    let ended = once(child, 'exit'); child.kill('SIGTERM'); await ended;
    await chmod(credentialFile, 0o644);
    start();
    child.stdout.resume(); child.stderr.resume();
    const [code] = await once(child, 'exit');
    assert.notEqual(code, 0);
  } finally {
    if (child && child.exitCode === null) { const ended = once(child, 'exit'); child.kill('SIGTERM'); await ended; }
    await rm(root, { recursive: true, force: true });
  }
});
