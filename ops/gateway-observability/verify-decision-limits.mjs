// Exercise the released automatic dispatcher with local streams. No user data, credentials or external requests.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
const root = resolve(process.argv[2]);
const load = name => import(pathToFileURL(join(root, name+'.mjs')));
const {handleAutoRouting} = await load('gateway-auto-routing');
const {normalizeZhipuChatRequest} = await load('gateway-zhipu-request');
const {withAnswerBudget} = await load('response-policy');
const model = 'glm-5.3-flash', origin = 'https://open.bigmodel.cn/api/paas/v4';
const frame = (delta, finish_reason = null, usage) => 'data: ' + JSON.stringify({
  model, choices: [{index:0, delta, finish_reason}], usage,
})+'\n\n';
const first = frame({reasoning_content:'still working'});
const done = frame({content:'ok'}, 'stop')+'data: [DONE]\n\n';
async function check({ms, action, body = {}, baseUrl = origin, age = 0, foreign = false, transport} = {}) {
  const header = 'x-rdk-decision-timeout-ms';
  const req = Object.assign(new EventEmitter(), { method: 'POST', headers:ms == null ? {} : {[header]:String(ms)},
    rawHeaders:ms == null ? [] : [header,String(ms)] });
  const headers={}, writes=[], requests=[], events=[], slots=[], charges=[];
  const res = Object.assign(new EventEmitter(), {
    setHeader(k,v){headers[k.toLowerCase()]=v;},getHeader(k){return headers[k.toLowerCase()];},
    writeHead(status,h){this.statusCode=status;this.headersSent=true;Object.assign(headers,h);},
    write(chunk){writes.push(chunk);return action!=='blocked';},
    end(chunk){if(chunk) writes.push(chunk);this.writableEnded=true;this.emit('finish');}
  });
  const autoIdentity={modelId:model,platformId:'fixture'}, target={model,autoIdentity,baseUrl};
  const lease={owner:'fixture',id:'fixture',locked:{...autoIdentity},targets:[target],identity:{contractVersion:'1'},
    capabilities:{tools:true,maxOutputTokens:16384,contextWindow:262144},expiresAt:Date.now()+30000};
  const input={model:'Moss',messages:[{role:'user',content:'test'}],stream:true,max_completion_tokens:16384,
    tools:[{type:'function',function:{name:foreign?'read_file':'turn_decision'}}],...body};
  const store={permits:()=>true,commit(){}};
  let cancelled=false, upstreamSignal,interval,timer;
  const services={available:()=>true,order:a=>a,acquireGlobal:()=>({release(){slots.push('global');}}),
    acquireTarget:()=>({release(){slots.push('target');}}),authenticatedUser:()=>({userId:'fixture'}),
    prepare:(b,t)=>normalizeZhipuChatRequest({...withAnswerBudget(b,t),model},t.baseUrl+'/chat/completions',false),
    async fetch(t,b,signal){
      requests.push(b);upstreamSignal=signal;
      if (transport) return transport(signal);
      if (action === 'json') return Response.json({model,choices:[{message:{content:'ok'},finish_reason:'stop'}],usage:{completion_tokens:128000,total_tokens:128007}});
      const stream = new ReadableStream({
        start(c) {
          const send=s=>c.enqueue(Buffer.from(s));
          send(first);
          if(action==='over') send(frame({content:'over'},null,{completion_tokens:128000,total_tokens:128007}));
          if(action==='close'||action==='held') {
            // The proxy may leave the gateway response open after Studio has stopped waiting.
            interval=setInterval(()=>send(first),8);
            if(action==='close') setTimeout(()=>{res.destroyed=true;res.emit('close');},18);
            timer=setTimeout(()=>{clearInterval(interval);send(done);c.close();},250);
          } else {send(done);c.close();}
        },
        cancel(){cancelled=true;clearInterval(interval);clearTimeout(timer);}
      });
      return new Response(stream,{headers:{'content-type':'text/event-stream'}});
    },record(){},failure(){},success(){},usage:n=>charges.push(n),complete:e=>events.push(e?.code??'ok')};
  try {
    await handleAutoRouting({req,res,lease,body:input,store,services,startedAt:Date.now()-age});
  } finally {clearTimeout(timer);clearInterval(interval);}
  assert.equal(events.length,1);
  assert.equal(req.listenerCount('aborted'),0);assert.equal(res.listenerCount('close'),0);assert.equal(res.listenerCount('drain'),0);
  if(requests.length)assert.deepEqual(slots.sort(),['global','target']);
  return {wire:requests[0],n:requests.length,output:writes.join(''),event:events[0],cancelled,aborted:upstreamSignal?.aborted,charges};
}

test('GLM receives its native limit, including the smaller of two caps', async()=>{
  for(const [body,expected] of [[{},16384],[{max_tokens:256},256],[{max_tokens:8192,max_completion_tokens:2048},2048]]) {
    const r=await check({body});assert.equal(r.event,'ok');
    assert.equal(r.wire.max_tokens,expected);assert.equal(r.wire.max_completion_tokens,undefined);
  }
  const r=await check({ms:500,body:{max_tokens:2048,thinking:{type:'disabled'},enable_thinking:false}});
  assert.equal(r.wire.thinking.type,'enabled');assert.equal(r.wire.reasoning_effort,'low');
});
test('no dialect rewrite for lookalike origins; regular generations are not on a repair clock', async()=>{
  const r=await check({baseUrl:'https://open.bigmodel.cn.invalid/api/paas/v4',foreign:true});
  assert.equal(r.wire.max_completion_tokens,16384);assert.equal(r.wire.max_tokens,undefined);
  const ordinary=await check({foreign:true,age:59900,action:'held'});
  assert.equal(ordinary.event,'ok');assert.match(ordinary.output,/\[DONE\]/);
});
test('the remaining window covers reasoning after commit even with a connected proxy', async()=>{
  for (const args of [{ms:100,age:35},{age:59920}]) {
    const r=await check({...args,action:'held'});
    assert.equal(r.n,1);assert.equal(r.event,'gateway_auto_dispatch_timeout');
    assert.ok(r.aborted && r.cancelled);assert.doesNotMatch(r.output,/\[DONE\]/);
  }
});
test('client close cancels the active reader, without a retry',async()=>{
  const r=await check({ms:500,action:'close'});
  assert.equal(r.n,1);assert.ok(r.cancelled && r.aborted);
  assert.notEqual(r.event,'ok');assert.doesNotMatch(r.output,/\[DONE\]/);
});
test('expired, malformed or enlarged repair windows cannot dispatch',async()=>{
  for (const args of [{ms:25,age:500},{ms:0},{ms:'20ms'},{ms:60001}]) {
    const r=await check(args);assert.equal(r.n,0);assert.notEqual(r.event,'ok');
  }
});
test('over-budget usage never becomes a successful stream or a retry',async()=>{
  for (const action of ['over','json']) {
    const r=await check({action,body:{stream:action!=='json'}});
    assert.equal(r.n,1);assert.equal(r.event,'gateway_auto_output_budget_exhausted');assert.deepEqual(r.charges,[128007]);
    assert.doesNotMatch(r.output,/\[DONE\]|"content":"over"/);
  }
});

test('the upstream HTTP socket closes even if the downstream proxy stays open', async () => {
  let closed = false, count = 0, ticks = 0;
  const server = createServer((req, res) => {
    count++;
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    res.write(first);
    const stream = setInterval(() => { ticks++; res.write(first); }, 12);
    const watchdog = setTimeout(() => res.end(done), 3000);
    res.on('close', () => { closed = !res.writableEnded; clearInterval(stream); clearTimeout(watchdog); });
  });
  await new Promise((resolve, reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const start = Date.now();
  try {
    const url = 'http://127.0.0.1:'+server.address().port+'/stream';
    const r = await check({ms:450,transport: signal => fetch(url,{signal})});
    assert.equal(r.event,'gateway_auto_dispatch_timeout');
    assert.doesNotMatch(r.output,/\[DONE\]/);
    assert.equal(count,1);
    while (!closed && Date.now()-start < 2000) await new Promise(resolve => setTimeout(resolve,10));
    assert.ok(ticks > 1 && closed && Date.now()-start < 2000);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a blocked downstream writer cannot extend the window', async () => {
  const start=Date.now();
  const r=await check({ms:80,action:'blocked'});
  assert.equal(r.event,'gateway_auto_dispatch_timeout');
  assert.equal(r.n,1);assert.ok(Date.now()-start < 2000);
  assert.doesNotMatch(r.output,/\[DONE\]/);
});
