// Two genuine gateway HTTP servers with synthetic upstream responses. No external calls.
import {openDirectory,createRouter} from './router.mjs';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {prepareNginx} from '../nginx-fixture.mjs';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import {join, resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

const ttl = 1_800_000;
const header = 'x-rdk-rsi-lease', recovery = 'x-rdk-auto-recovery';
const hash = value => createHash('sha256').update(value).digest('hex');
const identity = '/v1/rsi/identity', chat = '/v1/chat/completions';
const load = (root, file) => import(pathToFileURL(join(root, file)));

async function worker(slot, root, socket) {
  const target = {model:'deepseek-v4.1-flash', baseUrl:'https://fixture.invalid/v1',
    apiKey:'fixture-provider', routingMode:'weighted', weight:1, fallbacks:[],
    rsiIdentity:{platformId:'test'}, rsiCapabilities:{tools:true,vision:false,contextWindow:65536,maxOutputTokens:8192}};
  const user = key => ({key, enabled:true, limits:{}});
  writeFileSync('config.json',JSON.stringify({
    defaultTarget:target, modelMapping:{Moss:target}, availableModels:[{id:'Moss'}],
    ipWhitelist:['127.0.0.1'],userKeys:{alice:user('fixture-a'),bob:user('fixture-b')},
  }));
  mkdirSync('audit');
  Object.assign(process.env, {
    GATEWAY_HOST:'127.0.0.1', GATEWAY_PORT:'0', GATEWAY_CONFIG_FILE:resolve('config.json'),
    GATEWAY_IDLE_PROBES:'0', GATEWAY_FLAT_LOG:'0', GATEWAY_ADMIN_KEY_FILE:'/dev/null',
    GATEWAY_REDIS_URL_FILE:'/dev/null', GATEWAY_V2_CANARY_FILE:'/dev/null',
    GATEWAY_TARGET_HEALTH_FILE:resolve('state.json'), GATEWAY_AUDIT_DIR:resolve('audit'),
  });
  let elapsed=0, calls=0, requests=0, active=0, releaseStream;
  const now=()=>1_800_000_000_000+elapsed;
  const {GatewayAutoRoutingStore:Auto}=await load(root,'gateway-auto-routing.mjs');
  const {GatewayRsiContractStore:Rsi}=await load(root,'gateway-rsi-contract.mjs');
  for (const Store of [Auto,Rsi]) {
    const issue=Store.prototype.issue;
    Store.prototype.issue=function(...args) {
      this.now=now; // Advance only the lease clock. HTTP timeouts run at real speed.
      const result=issue.apply(this,args);

      return result;
    };
  }
  globalThis.fetch=async (url,init)=>{
    assert.equal(url, target.baseUrl+'/chat/completions');
    const {model,stream}=JSON.parse(init.body);
    calls++;
    if(stream) {
      const frame=(delta,finish_reason=null)=>'data: '+JSON.stringify({model,choices:[{index:0,delta,finish_reason}]})+'\n\n';
      const body=new ReadableStream({start(controller){
        const send=value=>controller.enqueue(new TextEncoder().encode(value));
        send(frame({role:'assistant',content:'first'}));
        releaseStream=()=>{
          send(frame({content:'last'})+frame({},'stop')+'data: [DONE]\n\n');
          controller.close();
          releaseStream=undefined;
        };
      }});
      return new Response(body,{headers:{'content-type':'text/event-stream'}});
    }
    return Response.json({model,choices:[{message:{role:'assistant',content:'OK'},finish_reason:'stop'}],usage:{total_tokens:2}});
  };
  const create=http.createServer;
  let gateway;
  http.createServer=(...args)=>(gateway=create(...args));
  await load(root,'gateway.mjs');
  if(!gateway.listening) await once(gateway,'listening');
  gateway.prependListener('request',(req,res)=>{
    res.setHeader('X-Test-Worker',slot);
    active++; requests++;
    res.once('close',()=>{ active--; });
  });
  process.on('message',({cmd,ms})=>{
    if(cmd==='tick') elapsed+=ms;
    if(cmd==='finish') releaseStream();
    process.send({calls, requests, active});
  });
  process.on('disconnect',()=>process.exit(0));
  process.send({port:gateway.address().port});
}

async function verify(root, nginx) {
  const startNginx=prepareNginx(nginx);
  // Only the audited offline map snapshot may be appended to this fixture.
  const snapshot=process.argv[4]?readFileSync(process.argv[4],'utf8'):null;
  if(snapshot!==null)assert.equal(hash(snapshot),'e98d61827eae819bb38d3054b42cf4bbe8309cbb2016008625a00d50f83d6166');
  const liveMap=snapshot?.split('map $uri ')[1];
  const dir=mkdtempSync('/tmp/rdk-lease-');
  const children=[],routers=[],dbs=[];
  const socket=join(dir,'lookup.sock');
  const waitMessage=async child=>{
    const [result]=await once(child,'message',{signal:AbortSignal.timeout(6000)});
    return result;
  };
  const start=async slot=>{
    const cwd=join(dir,slot);
    mkdirSync(cwd);
    const child=fork(process.argv[1],['--fixture',slot,root,socket],{
      cwd,env:{},stdio:['ignore','ignore','inherit','ipc'],
    });
    children.push(child);
    child.port=(await waitMessage(child)).port;
    child.ask=(cmd='stats',ms=0)=>{
      const message=waitMessage(child);
      child.send({cmd,ms});
      return message;
    };
    return child;
  };
  try {
    const old=await start('old'), fresh=await start('fresh');
    let ms=0;
    const advance=async n=>{ ms+=n;await Promise.all([old.ask('tick',n),fresh.ask('tick',n)]); };
    const now=()=>1_800_000_000_000+ms, file=join(dir,'route.db');
    let broken=false;
    for(let i=0;i<2;i++) {
      const db=openDirectory(file,i===0);
      dbs.push(db);
      if(i===0) db.prepare('UPDATE config SET legacy_until=?').run(now()+ttl);
      const router=createRouter({db:{prepare(sql){if(broken) throw Error('simulated read failure');return db.prepare(sql);},
        exec(sql){if(broken)throw Error('simulated write failure');return db.exec(sql);}},
        ports:{a:old.port,b:fresh.port},now});
      routers.push(router);
      router.server.listen(socket+i);await once(router.server,'listening');
    }
    const db=dbs[0];
    function select(lane) {
      db.prepare('UPDATE config SET lane=?, generation=generation+1').run(lane);
    }
    const test=http.createServer();
    test.listen(0,'127.0.0.1');
    await once(test,'listening');
    const port=test.address().port;
    await new Promise(done=>test.close(done));
    const base='http://127.0.0.1:'+port;
    mkdirSync(join(dir,'logs'));
    const config=join(dir,'fixture.conf');
    writeFileSync(config,[
      'pid logs/test.pid; error_log logs/error.log;',
      'daemon off; master_process off; events {}',
      'http { access_log off; client_body_temp_path body; proxy_temp_path proxy;',
      'fastcgi_temp_path fastcgi; uwsgi_temp_path uwsgi; scgi_temp_path scgi;',
      // Long identity paths must fit even with a 32-byte platform default.
      'map_hash_bucket_size 128;',
      'upstream rdk_gateway_rsi { server unix:'+socket+'0; server unix:'+socket+'1; keepalive 32; }',
      'upstream normal { server 127.0.0.1:'+old.port+'; }',
      'map $http_x_rdk_rsi_lease $route { "" normal; default rdk_gateway_rsi; }',
      ...(liveMap?['map $uri '+liveMap.replaceAll('$rdk_gateway_lease_route','$route')]:[]),
      'server { listen 127.0.0.1:'+port+';',
      'proxy_buffering off; proxy_next_upstream error timeout; proxy_next_upstream_tries 2;',
      'proxy_http_version 1.1; proxy_set_header Connection "";',
      'location = /v1/rsi/identity {proxy_pass http://rdk_gateway_rsi;}',
      'location / { proxy_pass http://$route; }',
      liveMap?'location /rdkstudio/gateway/ { proxy_pass http://$rdk_gateway_dispatch$rdk_gateway_forward_uri; } } }':
        'location /rdkstudio/gateway/ { proxy_pass http://rdk_gateway_rsi/; } } }',
    ].join('\n'));
    const proxy=startNginx(dir,'fixture.conf');
    children.push(proxy);
    const send=(path,opts={},baseUrl=base)=>fetch(baseUrl+path,{signal:AbortSignal.timeout(5000),
      ...opts,headers:{authorization:'Bearer fixture-a', ...opts.headers}});
    const discover=(run,tools=1,headers={})=>send(identity+'?model=Moss'+(run?
      '&auto_routing=1&run_id='+run+'&tools='+tools+'&vision=0&context_tokens=8192&max_output_tokens=1024':''),{headers});
    const issue=async (run,slot)=>{
      const res=await discover(run);
      const body=await res.json();
      assert.equal(res.status,200,JSON.stringify(body.error));
      assert.equal(res.headers.get('x-test-worker'),slot);
      return body;
    };
    const ask=(admission,run,{stream=false,key='fixture-a',baseUrl=base}={})=>send(chat,{
      method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key,
        [header]:admission.lease.id,...(run?{'x-rdk-auto-run-id':run}:{})},
      body:JSON.stringify({model:'Moss',stream,messages:[{role:'user',content:'synthetic'}],max_tokens:128}),
    },baseUrl);
    const success=async (admission,run,slot)=>{
      const response=await ask(admission,run);
      const result=await response.json();
      assert.equal(response.status,200,JSON.stringify(result.error));
      assert.equal(response.headers.get('x-test-worker'),slot);
      if(run) {
        assert.equal(response.headers.get(header),admission.lease.id);
        assert.equal(response.headers.get('x-rdk-rsi-contract'),admission.identity.contractVersion);
        assert.equal(response.headers.get('x-rdk-attempts'),'1');
        assert.equal(response.headers.get('x-rdk-actual-platform'),'test');
      }
      assert.equal(result.choices[0].message.content,'OK');
    };
    const expect409=async (p,code='gateway_auto_lease_unavailable')=>{
      const r=await p;
      assert.equal(r.status,409);
      const e=(await r.json()).error;
      assert.equal(e.code,code);
      if(code==='gateway_auto_lease_unavailable') assert.equal(e.stage,'capture');
    };
    for(let i=0;i<80;i++) {
      try { const r=await send('/health'); await r.text(); assert.equal(r.status,200); break; }
      catch(err) { if(i===79) throw err; await sleep(25); }
    }
    const publicBase=base+'/rdkstudio/gateway';
    const legacy=await send(identity+'?model=Moss',{},'http://127.0.0.1:'+old.port);
    const prior=await legacy.json();
    const a=await issue('test-a','old'), a1=await issue(null,'old');
    await success(a,'test-a','old');
    const stream=await ask(a,'test-a',{stream:true});
    assert.equal(stream.status,200);
    const reader=stream.body.getReader();
    const decoder=new TextDecoder();
    let wire=decoder.decode((await reader.read()).value);
    assert.match(wire,/first/);
    select('b');
    const b=await issue('test-b','fresh'), b1=await issue(null,'fresh');
    const alias=await send('/api/v1/rsi/identity?model=Moss',{},publicBase);
    assert.equal(alias.status,404);await alias.text();
    const pubId=await send(identity+'?model=Moss',{},publicBase);
    assert.equal(pubId.headers.get('x-test-worker'),'fresh');assert.equal(pubId.status,200);await pubId.text();
    const anon=await send(identity+'?model=Moss',{headers:{authorization:''}},publicBase);
    assert.equal(anon.status,401);await anon.text();
    console.log('PASS public identity maps to B, anonymous 401 and unsupported API alias 404 unchanged');
    assert.deepEqual((await issue('test-a','old')).lease,a.lease);
    await old.ask('finish');
    for(;;) {const chunk=await reader.read();if(chunk.done)break;wire+=decoder.decode(chunk.value);}
    assert.match(wire,/first.*last.*\[DONE\]/s);
    console.log('PASS actual SSE spans A to B, same lease, no truncation');
    await advance(38705);
    await success(prior,null,'old');
    await success(a1,null,'old');
    await success(a,'test-a','old');
    await success(b,'test-b','fresh');
    await success(b1,null,'fresh');
    const pub=await ask(b,'test-b',{baseUrl:publicBase});
    assert.equal(pub.status,200); await pub.text();
    assert.equal(pub.headers.get('x-test-worker'),'fresh');
    assert.equal((await old.ask()).calls,5); assert.equal((await fresh.ask()).calls,3);
    console.log('PASS v1, v2, pre-bootstrap, public prefix, loopback, one attempt each');
    const same=await Promise.all(Array.from({length:6},()=>issue('parallel','fresh')));
    assert.equal(new Set(same.map(r=>r.lease.id)).size,1);
    await expect409(ask(a,'test-a',{key:'fixture-b'}));
    await expect409(ask(a,'wrong-run'));
    await expect409(discover('test-a',0),'gateway_auto_run_requirements_changed');
    const other=await discover('test-a',1,{authorization:'Bearer fixture-b'});
    assert.equal(other.status,200);await other.text();
    assert.equal(other.headers.get('x-test-worker'),'fresh');
    assert.equal((await old.ask()).calls,5); assert.equal((await fresh.ask()).calls,3);
    console.log('PASS concurrent same-run admission, owner isolation, no model dispatch on refusal');
    routers.forEach(r=>r.refresh());broken=true;
    await success(a,'test-a','old');await success(b,'test-b','fresh');
    for(const req of [discover('new'),ask({lease:{id:'0'.repeat(64)}},'missing')]) {
      const fail=await req;
      assert.equal(fail.status,503); assert.equal(fail.headers.get('retry-after'),'2');
      assert.equal((await fail.json()).error.code,'gateway_lease_route_unavailable');
    }
    broken=false;
    assert.equal((await old.ask()).calls,6); assert.equal((await fresh.ask()).calls,4);
    console.log('PASS lookup outage serves cached bindings, unknown returns 503 with Retry-After and zero attempts');
    const s2=await ask(b,'test-b',{stream:true});
    assert.equal(s2.status,200);
    select('a');
    await fresh.ask('finish');
    assert.match(await s2.text(),/first.*last.*\[DONE\]/s);
    const after=await issue('after','old');
    await success(after,'after','old');
    await success(a,'test-a','old');await success(b,'test-b','fresh');
    assert.deepEqual((await issue('test-b','fresh')).lease,b.lease);
    assert.equal((await old.ask()).calls,8); assert.equal((await fresh.ask()).calls,6);
    console.log('PASS rollback B to A mid-stream, both generations retain ownership');
    await advance(ttl+1);
    await expect409(ask(a,'test-a'));
    await expect409(ask(b,'test-b'));
    assert.equal((await old.ask()).calls,8); assert.equal((await fresh.ask()).calls,6);
    const dead=once(fresh,'exit'); fresh.kill();await dead;
    const last=await issue('done','old'); await success(last,'done','old');
    console.log('PASS expired leases rejected, inactive process retired, active lane serves');
  } catch(error) {
    try {console.error(readFileSync(join(dir,'logs/error.log'),'utf8').slice(-800));} catch {}
    throw error;
  } finally {
    await Promise.all(children.map(async c=>{
      if(c.exitCode!==null || c.signalCode!==null) return;
      const exit=once(c,'exit'); c.kill(); await exit;
    }));
    for(const r of routers){r.server.closeAllConnections();r.server.close();}
    for(const db of dbs) db.close();
    rmSync(dir,{recursive:true,force:true});
  }
}
if(process.argv[2]==='--fixture') {
  assert.ok(process.send,'fixture workers need their parent IPC channel');
  await worker(...process.argv.slice(3));
}
else await verify(resolve(process.argv[2]),resolve(process.argv[3]));
