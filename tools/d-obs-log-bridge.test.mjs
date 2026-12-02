import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSourceSpecs, parseStudioAccessLine, redactLogBody, buildOtlpPayload, pgLinePriority} from './d-obs-log-bridge.mjs';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';

test('source lists preserve every severity and separate multiple sources', () => {
  const sources = parseSourceSpecs('/var/log/nginx/error.log#nginx#ERROR,WARN,/var/log/nginx/access.log#rdstudio-access#INFO,WARN,ERROR');
  assert.equal(sources.length, 2);
  assert.deepEqual([...sources[0].levels], ['ERROR','WARN']);
  assert.deepEqual([...sources[1].levels], ['INFO','WARN','ERROR']);
  assert.deepEqual([...parseSourceSpecs('pg#postgresql#ERROR,FATAL,PANIC,WARNING')[0].levels], ['ERROR','FATAL','PANIC','WARNING']);
  assert.equal(parseSourceSpecs('a#first,b#second').length, 2);
  assert.deepEqual(parseSourceSpecs(''), []);
});

test('PostgreSQL PANIC, FATAL and WARNING retain their severity', () => {
  for (const level of ['PANIC','FATAL','ERROR']) assert.equal(pgLinePriority(`2026-10-20 UTC [1] ${level}: fixture`),'3');
  assert.equal(pgLinePriority('2026-10-20 UTC [1] WARNING: fixture'),'4');
});

const access = (target, status = '200', method = 'GET') => `192.0.2.123 - private-user [20/Oct/2026:18:00:00 +0800] "${method} ${target} HTTP/1.1" ${status} 123 "https://private.example/?token=SECRET" "private-agent"`;

test('credentials are redacted before truncation and OTLP transmission', () => {
  const examples = [
    'upstream Authorization: Bearer SENSITIVE auth failed',
    '{"apiKey":"SENSITIVE","password":"SENSITIVE with spaces","status":503}',
    'retry token=SENSITIVE db=postgres://user:SENSITIVE@host/db',
    'GET https://host/path?key=SENSITIVE&signature=SENSITIVE',
    'Cookie: session=SENSITIVE; other=SENSITIVE',
    '-----BEGIN RSA PRIVATE KEY-----\nSENSITIVE\n-----END RSA PRIVATE KEY-----',
    'x'.repeat(990)+' password=SENSITIVE',
    JSON.stringify({password:'prefix"SENSITIVE',apiKey:'prefix\\"SENSITIVE',accessToken:'prefix"SENSITIVE'}),
  ];
  for (const body of examples) {
    assert.doesNotMatch(redactLogBody(body), /SENSITIVE/);
    const payload=buildOtlpPayload([{unit:'fixture',body,timeMs:1,priority:'3'}]);
    assert.doesNotMatch(JSON.stringify(payload),/SENSITIVE/);
  }
  assert.equal(redactLogBody('provider unavailable status=503 duration=25ms'), 'provider unavailable status=503 duration=25ms');
});

test('access collection strips identities, arbitrary paths, query and headers', () => {
  const record = parseStudioAccessLine(access('/rdkstudio/api/accounts/private@example.com?token=SECRET'));
  assert.equal(record.timeMs, Date.parse('2026-10-20T10:00:00Z'));
  assert.equal(record.message, 'studio.access method=GET category=api status=200 bytes=123');
  assert.equal(record.priority, '6');
  assert.doesNotMatch(JSON.stringify(record), /SECRET|private|192\.0\.2/);
  assert.equal(parseStudioAccessLine(access('/rdkstudio/assets/app.js', '404')).priority, '4');
  assert.equal(parseStudioAccessLine(access('/rdkstudio/', '503')).priority, '3');
});

test('receiver requests, other apps and malformed records cannot become raw access logs', () => {
  for (const target of ['/dobs/api/ops/observability/logs','/api/ops/observability/logs','/rdkstudio-other/','https://evil.example/rdkstudio/','/lab/']) {
    assert.equal(parseStudioAccessLine(access(target)), null);
  }
  for (const line of ['raw SECRET', access('/rdkstudio/').replace('Oct','Bad'), access('/rdkstudio/').replace('200 123','999 123')]) {
    assert.equal(parseStudioAccessLine(line), null);
  }
});

test('real daemon delivers INFO/WARN/ERROR summaries and existing warning source without raw access data', {timeout:15000}, async () => {
  const dir = await mkdtemp(join(tmpdir(),'studio-access-fixture-'));
  const received=[];
  const server=createServer(async(req,res)=>{
    let raw=''; for await(const chunk of req) raw+=chunk;
    received.push(JSON.parse(raw)); res.setHeader('content-type','application/json'); res.end('{}');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  let child,closed;
  try {
    const bin=join(dir,'bin'); await mkdir(bin);
    await writeFile(join(bin,'journalctl'),'#!/bin/sh\nexit 0\n',{mode:0o700});
    const accessFile=join(dir,'access.log'),errorFile=join(dir,'error.log');
    await writeFile(accessFile,[access('/rdkstudio/api/private?token=SECRET'),access('/rdkstudio/','404'),access('/rdkstudio/','503'),access('/dobs/v1/logs')].join('\n')+'\n');
    await writeFile(errorFile,'2026/10/20 18:00:00 [warn] existing warning source\n');
    child=spawn(process.execPath,[resolve('tools/d-obs-log-bridge.mjs')],{env:{PATH:bin+':'+process.env.PATH,RDK_LOG_BRIDGE_TOKEN:'fixture',RDK_LOG_BRIDGE_UNITS:'fixture',RDK_LOG_BRIDGE_ENDPOINT:`http://127.0.0.1:${server.address().port}`,RDK_LOG_BRIDGE_FILES:`${errorFile}#nginx#ERROR,WARN,${accessFile}#rdstudio-access#INFO,WARN,ERROR`,RDK_LOG_BRIDGE_STATE_DIR:join(dir,'state'),RDK_COLLECTION_BRIDGE_CONFIG:join(dir,'config.json'),RDK_LOG_BRIDGE_POLL_MS:'1000',RDK_LOG_BRIDGE_FLUSH_MS:'1000'},stdio:['ignore','ignore','pipe']});
    let stderr='';child.stderr.on('data',x=>{stderr+=x;});closed=once(child,'close');
    const records=()=>received.flatMap(p=>p.resourceLogs).flatMap(r=>r.scopeLogs).flatMap(s=>s.logRecords);
    const deadline=Date.now()+9000;
    while(records().length<4&&Date.now()<deadline&&child.exitCode===null) await new Promise(r=>setTimeout(r,50));
    assert.equal(records().length,4,stderr);
    const summaries=records().filter(r=>r.body.stringValue.startsWith('studio.access'));
    assert.deepEqual(summaries.map(r=>r.severityText).sort(),['ERROR','INFO','WARN']);
    assert.ok(records().some(r=>r.body.stringValue==='existing warning source'));
    assert.doesNotMatch(JSON.stringify(received),/SECRET|private-user|private@example|192\.0\.2|private-agent|https:\/\/private/);
  } finally {
    if(child&&child.exitCode===null){child.kill('SIGTERM');const kill=setTimeout(()=>child.kill('SIGKILL'),1500);await closed;clearTimeout(kill);}
    await new Promise(r=>server.close(r)); await rm(dir,{recursive:true,force:true});
  }
});
