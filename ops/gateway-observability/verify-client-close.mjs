// HTTP/2 cancellation experiment, with synthetic requests and a fake upstream.
// Run against the unpacked gateway and Nginx compiled with http_v2_module.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {prepareNginx} from './nginx-fixture.mjs';
import http from 'node:http';
import http2 from 'node:http2';
import {mkdtempSync,readFileSync,readdirSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';

const release=resolve(process.argv[2]), nginx=resolve(process.argv[3]);
const startNginx=prepareNginx(nginx);
const cwd=process.cwd(),dir=mkdtempSync('/tmp/gw-close-');
const model='deepseek-v4.1-flash';
const target={model,apiKey:'fixture-target',routingMode:'single',baseUrl:'https://test.invalid/v1'};
const controllers=[];
let gateway,proxy,session,code=1;
async function eventually(fn) {
  for(let i=0;i<300;i++) {if(fn())return;await sleep(10);}
  throw Error('condition not reached');
}
try {
  process.chdir(dir);
  mkdirSync('logs');mkdirSync('audit');
  process.env={GATEWAY_HOST:'127.0.0.1',GATEWAY_PORT:'0',GATEWAY_ADMIN_KEY_FILE:'/dev/null',
    GATEWAY_REDIS_URL_FILE:'/dev/null',GATEWAY_V2_CANARY_FILE:'/dev/null',GATEWAY_IDLE_PROBES:'0',
    GATEWAY_FLAT_LOG:'0',GATEWAY_AUDIT_DIR:join(dir,'audit'),GATEWAY_CONFIG_FILE:join(dir,'config.json'),
    GATEWAY_TARGET_HEALTH_FILE:join(dir,'test-state.json')};
  writeFileSync('config.json',JSON.stringify({defaultTarget:target,modelMapping:{[model]:target},
    availableModels:[{id:model}],ipWhitelist:['127.0.0.1'],userKeys:{fixture:{key:'fixture-only',enabled:true,limits:{}}}}));
  const reserve=http.createServer();
  reserve.listen(0,'127.0.0.1');await once(reserve,'listening');
  const port=reserve.address().port;
  await new Promise(r=>reserve.close(r));
  let released=0,attempts=0;
  const candidate=process.argv[4]==='candidate';
  const alerts=[];
  const warn=console.warn;
  console.warn=(...args)=>{
    if(String(args[0]).includes('[ALERT] sse_empty_body ')) alerts.push(attempts);
    else warn(...args);
  };
  const frame=(delta,finish_reason=null)=>'data: '+JSON.stringify({model,choices:[{delta,finish_reason,index:0}]})+'\n\n';
  // Abort before the first headers but do not suppress real provider issues.
  const invalid=[
    ['blank',frame({content:'   '},'stop')+'data: [DONE]\n\n'],
    ['missing_done',frame({content:'partial'},'stop')],
    ['truncated',frame({content:'partial'},'length')+'data: [DONE]\n\n'],
    ['error_frame',frame({content:'text'},'stop')+'data: {"error":{"message":"fixture"}}\n\ndata: [DONE]\n\n'],
  ];
  const last=3+invalid.length;
  const cancelEarly=i=>i===0 || (i>=3&&i<last);
  globalThis.fetch=async (url,init)=>{
    assert.equal(url,target.baseUrl+'/chat/completions');
    assert.equal(JSON.parse(init.body).model,model);
    const n=attempts++;
    if(cancelEarly(n))await eventually(()=>released>n);
    const body=new ReadableStream({start(c){
      if(n===last){c.error(new Error('synthetic upstream body failure'));return;}
      const send=chunk=>c.enqueue(new TextEncoder().encode(chunk));
      if(n>=3){send(invalid[n-3][1]);c.close();return;}
      send(frame({role:'assistant',content:'first'}));
      const finish=()=>{send(frame({content:'last'})+frame({},'stop')+'data: [DONE]\n\n');c.close();};
      controllers[n]=finish;
      if(n!==1)finish();
    }});
    return new Response(body,{headers:{'content-type':'text/event-stream'}});
  };
  const create=http.createServer;
  http.createServer=(...args)=>(gateway=create(...args));
  await import(pathToFileURL(join(release,'gateway.mjs')));
  if(!gateway.listening)await once(gateway,'listening');
  let closed=0;
  gateway.prependListener('request',(_,res)=>res.once('close',()=>{closed++;}));
  writeFileSync('test.conf',[
    'pid logs/test.pid; error_log logs/test.log;',
    'daemon off; master_process off; events {}',
    'http { log_format test "$status $body_bytes_sent $upstream_status"; access_log logs/a.log test;',
    // A distro nginx can use absolute defaults outside -p, even during -t.
    'client_body_temp_path body; proxy_temp_path proxy; fastcgi_temp_path fastcgi;',
    'uwsgi_temp_path uwsgi; scgi_temp_path scgi;',
    'server { listen 127.0.0.1:'+port+' http2; location / { proxy_buffering off; proxy_http_version 1.1;',
    'proxy_set_header Connection ""; proxy_set_header X-Real-IP $remote_addr; proxy_set_header X-Forwarded-For $remote_addr;',
    'proxy_next_upstream error timeout; proxy_next_upstream_tries 2; proxy_pass http://127.0.0.1:'+gateway.address().port+'; } } }',
  ].join('\n'));
  proxy=startNginx(dir,'test.conf');
  await eventually(()=>readdirSync('logs').includes('test.pid') &&
    Number(readFileSync('logs/test.pid','utf8').trim())===proxy.pid);
  await sleep(60);
  session=http2.connect('http://127.0.0.1:'+port);
  await once(session,'connect');
  for(let i=0;i<=last;i++) {
    const stream=session.request({':method':'POST',':path':'/v1/chat/completions',
      authorization:'Bearer fixture-only','content-type':'application/json'});
    let wire='';
    stream.on('data',c=>{wire+=c;});
    const finished=once(stream,'close');
    stream.end(JSON.stringify({model,stream:true,max_tokens:128,messages:[{role:'user',content:'fixture'}]}));
    await eventually(()=>attempts===i+1);
    if(i===1)await eventually(()=>wire.includes('first'));
    if(i===1||cancelEarly(i))stream.close(http2.constants.NGHTTP2_CANCEL);
    await finished;
    await eventually(()=>closed===i+1);
    if(cancelEarly(i)){assert.equal(wire,'');released=i+1;}
    if(i===1){assert.doesNotMatch(wire,/\[DONE\]/);controllers[1]();}
    if(i===2)assert.match(wire,/first.*last.*\[DONE\]/s);
    await sleep(350);
  }
  const events=readdirSync('audit').flatMap(f=>readFileSync('audit/'+f,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)));
  const ends=events.filter(e=>e.type==='end');
  const access=readFileSync('logs/a.log','utf8').trim().split('\n');
  assert.equal(ends.length,last+1);
  assert.equal(attempts,last+1);
  for(const [i,end] of ends.entries()){
    const upstream=events.filter(e=>e.type==='attempt_end'&&e.request_id===end.request_id);
    assert.equal(upstream.length,1);
    if(i>=3 && i<last){
      assert.equal(end.outcome,'client_disconnected');
      assert.equal(end.responseBytes,0);
      if(candidate)assert.equal(end.disconnectStage,'before_body');
      assert.ok(alerts.includes(i+1));
      console.log('PASS retained empty response signal:',invalid[i-3][0]);
      continue;
    }
    if(i===last){
      assert.equal(upstream[0].reason,'upstream_body_error');
      assert.equal(end.responseBytes,0);
      assert.notEqual(end.outcome,'success');
      assert.notEqual(end.outcome,'client_disconnected');
      const retained=Array.from({length:last-2},(_,k)=>k+4);
      assert.deepEqual(alerts,candidate?retained:[1,...retained]);
      console.log('PASS genuine upstream body error retained; duplicate empty alert on abort:',alerts.includes(1));
      continue;
    }
    assert.ok(upstream[0].done&&upstream[0].finish);
    if(candidate)assert.equal(end.disconnectStage,['before_body','partial_content',undefined][i]);
    assert.equal(end.outcome,i<2?'client_disconnected':'success');
    assert.equal(end.meaningful,i>0);
    assert.equal(end.done,i===2);
    assert.equal(end.finish,i===2);
    const status=Number(access[i].split(' ')[0]);
    assert.equal(status,i===0?499:200);
    console.log('PASS',JSON.stringify({scenario:['before_headers','mid_stream','next_request'][i],status,
      outcome:end.outcome,bytes:end.responseBytes,done:end.done,upstreamDone:upstream[0].done,attempts:end.attempts}));
  }
  code=0;
} catch(e) {console.error(e);}
finally {
  session?.destroy();
  if(proxy?.pid&&proxy.exitCode===null&&proxy.signalCode===null){const exit=once(proxy,'exit');proxy.kill();await exit;}
  gateway?.closeAllConnections();gateway?.close();
  process.chdir(cwd);rmSync(dir,{recursive:true,force:true});
  process.exit(code);
}
