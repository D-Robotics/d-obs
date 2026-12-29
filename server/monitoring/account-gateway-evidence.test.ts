import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountGatewayEvidence } from './account-gateway-evidence.js';

const ref = 'a'.repeat(16), owner = 'b'.repeat(16), id = '1'.repeat(32);
const now = Date.now();
const row = {
  started_at: new Date(now - 45_000), completed_at: new Date(now), outcome: 'error', error_category: 'timeout',
  inference_diagnostics: { stage: 'request', reason: 'first_chunk_timeout', gatewayRunRef: ref, elapsedMs: 45_000 },
};
const input = { row, owners: [owner] };
test('custom service receipts cannot be mistaken for production gateway request IDs', async () => {
  const custom = { ...row, inference_diagnostics: {
    ...row.inference_diagnostics, client: { route: 'custom', version: 1 }, requestId: id,
  } };
  assert.deepEqual(await accountGatewayEvidence([{ ...input, row: custom }], ''), [null]);
});

function fixture(db: string, rows: unknown[]) {
  const r = spawnSync('python3', ['-I', '-c', `
import json, sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
 db.executescript("""
 CREATE TABLE requests(id TEXT PRIMARY KEY, user, started, source, endpoint, method, node, status, proxy_status, outcome, ended, first_content_ms, duration_ms);
 CREATE INDEX requests_time ON requests(started);
 CREATE TABLE events(request_id, at, type, data);
 CREATE INDEX events_request ON events(request_id,at);
 CREATE TABLE attempts(request_id, started, actual_model, duration_ms, reason, finished);
 """)
 for item in json.loads(sys.argv[2]):
  rid, ts = item['id'], item['at']
  db.execute('insert into requests values(?,?,?,?,?,?,?,?,?,?,?,?,?)',
    (rid,item['owner'],ts,'live',item['endpoint'],'POST','3111',item['status'],item['status'],item['outcome'],1,360,item['duration']))
  auto=dict(gatewayRun=item['ref'],owner=item['owner'],model=item['model'],platform='fixture',upstreamRequested=True)
  db.execute('insert into events values(?,?,?,?)',(rid,ts,'end',json.dumps(dict(auto=auto,private='never-return'))))
  db.execute('insert into attempts values(?,?,?,?,?,1)',(rid,ts,item['model'],550,'completed'))
`, db, JSON.stringify(rows)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}
const chat = { id, owner, ref, at: now - 44_900, endpoint: '/v1/chat/completions',
  model: 'model-real', duration: 600, status: 200, outcome: 'success' };

test('gateway lookup verifies owner, time, route and final request before disclosing evidence', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dobs-gw-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'audit.db');
  fixture(path, [chat, { ...chat, id: '2'.repeat(32), endpoint: '/v1/rsi/identity' },
    { ...chat, id: '3'.repeat(32), at: now - 600_000 }, { ...chat, id: '4'.repeat(32), ref: 'f'.repeat(16) }]);
  const withFields = (fields: object) => ({ ...input, row: { ...row,
    inference_diagnostics: { ...row.inference_diagnostics, ...fields } } });
  const [match, other, differentId, conflict, after, absent] = await accountGatewayEvidence([
    input, { ...input, owners: ['d'.repeat(16)] }, withFields({ requestId: '4'.repeat(32) }),
    withFields({ actualModel: 'different' }), withFields({ firstByteMs: 300, stage: 'response', requestId: id }),
    withFields({ gatewayRunRef: 'c'.repeat(16) }),
  ], path);
  assert.equal(match?.status, 'matched');
  assert.equal(match?.model, 'model-real');
  assert.equal(match?.requestId, id);
  assert.equal(match?.durationMs, 600);
  assert.equal(match?.node, '3111');
  assert.equal(match?.phase, 'before_headers');
  assert.equal(after?.phase, 'after_headers');
  assert.equal(other?.status, 'not_found');
  assert.equal(differentId?.status, 'not_found');
  assert.equal(conflict?.status, 'conflict');
  assert.equal(absent?.status, 'not_found');
  assert.doesNotMatch(JSON.stringify(match), /never-return|bbbbbbbb/);
  assert.doesNotMatch(JSON.stringify([conflict, other, absent]), /model-real/);
  assert.equal((await accountGatewayEvidence([input], path + '.missing'))[0]?.status, 'unavailable');
  assert.equal((await accountGatewayEvidence([withFields({ gatewayRunRef: undefined })], path))[0], null);
});

test('a shared run digest never resolves multiple requests by nearest timestamp', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dobs-gw-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'multi.db');
  fixture(path, [chat, { ...chat, id: '2'.repeat(32), model: 'other-model' }]);
  const [ambiguous, exact] = await accountGatewayEvidence([input, { ...input, row: { ...row,
    inference_diagnostics: { ...row.inference_diagnostics, requestId: id } } }], path);
  assert.equal(ambiguous?.status, 'ambiguous');
  assert.equal(ambiguous?.model, undefined);
  assert.equal(exact?.model, chat.model);
});

test('upstream, proxy and late first content are distinct from a stalled local reader', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dobs-gw-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'failures.db');
  fixture(path, [chat, { ...chat, id: '2'.repeat(32), outcome: 'upstream_timeout', status: 504 },
    { ...chat, id: '3'.repeat(32), duration: 46_000 }, { ...chat, id: '4'.repeat(32), model: 'sk-private' }]);
  const alter = spawnSync('python3', ['-I', '-c', `
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
 db.execute('update requests set proxy_status=502 where id=?', ('1'*32,))
 db.execute('update attempts set actual_model=null where request_id=?', ('2'*32,))
 db.execute('update requests set first_content_ms=45500 where id=?', ('3'*32,))
`,path]);
  assert.equal(alter.status, 0);
  const results = await accountGatewayEvidence(['1','2','3','4'].map(key => ({ ...input, row: { ...row,
    inference_diagnostics: { ...row.inference_diagnostics, requestId: key.repeat(32) } } })), path);
  assert.deepEqual(results.slice(0,3).map(x => x?.phase), ['proxy', 'upstream', 'late_content']);
  assert.equal(results[1]?.model, undefined, 'a failed route alone cannot confirm the actual model');
  assert.doesNotMatch(JSON.stringify(results), /sk-private/);
});
