/** Read-only compatibility check against the specified Studio checkout. No user config writes. */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
// @ts-expect-error Standalone plugin JavaScript.
import { studioConfig } from '../plugins/d-obs-agent/mcp/studio-config.mjs';
const studio = path.resolve(process.argv[2] ?? '../rdstudio-web-master');
const requireStudio = createRequire(path.join(studio, 'package.json'));
const { Client } = await import(pathToFileURL(requireStudio.resolve('@modelcontextprotocol/sdk/client/index.js')).href);
const { StdioClientTransport } = await import(pathToFileURL(requireStudio.resolve('@modelcontextprotocol/sdk/client/stdio.js')).href);
const { parseImportedMcpServers } = await import(pathToFileURL(path.join(studio, 'src/components/settings/mcp-server-payload.ts')).href);
const dir = await mkdtemp(path.join(tmpdir(), 'dobs-studio-mcp-'));
let requests = 0;
const server = createServer((req, res) => {
  requests++;
  assert.equal(req.headers['x-rdk-ops-read-only'], '1');
  assert.equal(req.headers['x-admin-token'], 'local-smoke-token');
  assert.equal(req.url, '/dobs/api/ops/observability/assistant/capabilities');
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ ok: true, readOnlyExecutionSupported: true, taskPersistenceSupported: true, modelEnabled: false, operations: [] }));
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const addr = server.address(); assert.ok(addr && typeof addr !== 'string');
const client = new Client({ name: 'studio-compatibility-smoke', version: '1' });
try {
  await writeFile(path.join(dir, 'token'), 'local-smoke-token', { mode: 0o600 });
  await writeFile(path.join(dir, 'connection.json'), JSON.stringify({ url: `http://127.0.0.1:${addr.port}/dobs/api/ops/mcp`, auth: { type: 'admin', credentialFile: path.join(dir, 'token') } }), { mode: 0o600 });
  const generated = studioConfig({ connectionFile: path.join(dir, 'connection.json') });
  const imported = parseImportedMcpServers(JSON.stringify(generated));
  assert.equal(imported.ok, true); assert.equal(imported.count, 1);
  const config = imported.servers['d-obs-agent'];
  assert.equal(config.requestTimeoutMs, 270000); assert.equal(config.permissions.default, 'deny');
  assert.equal(Object.keys(config.permissions.tools).length, 5);
  await client.connect(new StdioClientTransport({ command: config.command, args: config.args, env: { ...process.env, ...config.env }, stderr: 'pipe' }));
  const catalog = await client.listTools();
  assert.equal(catalog.tools.length, 5);
  assert.ok(catalog.tools.some((tool: any) => tool.name === 'dobs_ask'));
  const result = await client.callTool({ name: 'dobs_status', arguments: {} });
  assert.equal(result.isError, false);
  assert.equal(JSON.parse(result.content[0].text).connected, true);
  assert.equal(requests, 1);
  console.log(JSON.stringify({ studioImport: 'passed', sdkStdioHandshake: 'passed', toolDiscovery: 5, authenticatedReadOnlyCall: 'passed', production: 'unverified', userConfiguration: 'unchanged' }));
} finally {
  await client.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
}
