import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const root = await mkdtemp(path.join(os.tmpdir(), 'client-observation-receipt-'));
let receipt = { ok: false, deferred: true };
let responseStatus = 202;
const receivedBatches = [];
const server = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  receivedBatches.push(JSON.parse(body));
  response.writeHead(responseStatus, { 'content-type': 'application/json' });
  response.end(JSON.stringify(receipt));
});
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.RDK_DATA_DIR = root;
  process.env.RDK_STUDIO_DEPLOYMENT_PROFILE = 'desktop';
  process.env.RDK_CREDITS_CENTRAL_URL = `http://127.0.0.1:${server.address().port}`;
  delete process.env.RDK_ACCOUNT_CLOUD_ORIGIN;
  delete process.env.RDK_CHAT_CREDITS_DB_URL;
  await writeFile(path.join(root, 'managed-moss-key.json'), JSON.stringify({ 'fixture-user': { sid: 'fixture-session' } }));
  const { reportClientErrorsToCentral } = await import('./central-telemetry-http-client.ts');
  const events = [{ schema: 'rdk.studio.client-error.v1', source: 'ipc_failure', message: 'permission failed', occurredAt: new Date().toISOString() }];
  assert.equal(await reportClientErrorsToCentral('fixture-user', events), false, '202 deferred must remain in the browser queue');
  receipt = { ok: true, accepted: 0 };
  assert.equal(await reportClientErrorsToCentral('fixture-user', events), false, 'partial receipt cannot delete the batch');
  receipt = { ok: true };
  assert.equal(await reportClientErrorsToCentral('fixture-user', events), false, 'missing receipt cannot delete the batch');
  receipt = { ok: true, accepted: 1 };
  assert.equal(await reportClientErrorsToCentral('fixture-user', events), true);
  responseStatus = 409;
  receipt = { ok: false, code: 'account_scope_mismatch' };
  assert.equal(await reportClientErrorsToCentral('fixture-user', events), false, 'downstream account mismatch cannot acknowledge the batch');
  assert.equal(receivedBatches.length, 5);
  assert(receivedBatches.every((batch) => batch.expectedAccountScope === 'fixture-user'));
  assert(receivedBatches.every((batch) => JSON.stringify(batch.events) === JSON.stringify(events)));
  console.log('client observation relay receipts: passed (deferred, partial, absent and durable)');
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
