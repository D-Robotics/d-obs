// Build an overlay in a NEW directory. Never edit the source or deploy from here.
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
const [source,output] = process.argv.slice(2);
assert.ok(source && output && resolve(source)!==resolve(output),'expected BASE NEW_OVERLAY');
const sha = data => createHash('sha256').update(data).digest('hex');
const base = {
  'gateway-auto-routing.mjs':'dbc945e32d0aafcd812dbb35cfe61507e088550704c655bccc78be557418ff2f',
  'gateway-zhipu-request.mjs':'0e917d1ef9c1480bf93780e475d875352545395f8198cc0a2254d567234ceea5',
  'output-budget.mjs':'f0b9278ae52a5dc7ee94c698276b621ba9f886594a4e611ea10256e5e6e9ed0f',
};
const router = 'gateway-auto-routing.mjs';
let code;
for (const [name,digest] of Object.entries(base)) {
  const data=await readFile(join(source,name),'utf8');
  assert.equal(sha(data),digest,'unexpected release file '+name);
  if(name===router) code=data;
}
function replace(from,to) {
  assert.equal(code.split(from).length,2,'ambiguous patch site: '+from);
  code=code.replace(from,()=>to);
}
code="import {decisionWindow,nativeOutputLimit,enforceUsage} from './decision-limits.mjs';\n"+code;
replace('const recovery=lease.recovery;\n  const control=new AbortController(),deadline=startedAt+DISPATCH.deadlineMs;',
  `const recovery=lease.recovery;
  let windowMs;
  try { windowMs=decisionWindow(req,body,DISPATCH.deadlineMs); }
  catch(error) { services.complete?.(error);sendAutoRoutingError(res,error);return; }
  const control=new AbortController(),deadline=startedAt+(windowMs??DISPATCH.deadlineMs);`);
replace('const remaining=()=>recovery ? store.recoveryRemaining(recovery) : deadline-Date.now();',
  `const remaining=()=>!recovery ? deadline-Date.now() : windowMs===undefined
    ? store.recoveryRemaining(recovery) : Math.min(store.recoveryRemaining(recovery),deadline-Date.now());`);
replace('const abort=()=>attemptControl.abort(control.signal.reason);',
  `const abort=()=>{
        attemptControl.abort(control.signal.reason);
        // A wrapped response may no longer be linked to the fetch signal.
        void reader?.cancel(control.signal.reason).catch(()=>{});
      };`);
// The abort listener may run synchronously during registration.
const variables='let upstream,reader,attemptSemantic=false,firstByteMs=null,sent=false,usefulChatOutput=false;';
replace(variables,'');
replace('const abort=()=>{\n        attemptControl.abort',variables+'\n      const abort=()=>{\n        attemptControl.abort');
replace('const prepared=preserveIntent(scoped,services.prepare(prepareAutoThinking(guarded,target),target),target,lease);',
  'const prepared=nativeOutputLimit(preserveIntent(scoped,services.prepare(prepareAutoThinking(guarded,target),target),target,lease),target,windowMs!==undefined);');
replace('committed=true;clearTimeout(budgetTimer);','committed=true;if(windowMs===undefined)clearTimeout(budgetTimer);');
// Do not hold slots until an idle timeout when downstream backpressure
// or an uninterrupted sequence of already buffered deltas masks expiry.
replace("res.off('close',close);};res.once('drain',drain);res.once('close',close);",
  "res.off('close',close);control.signal.removeEventListener('abort',close);};res.once('drain',drain);res.once('close',close);control.signal.addEventListener('abort',close,{once:true});if(control.signal.aborted)close();");
replace('const read=()=>withTimeout(reader.read()',`const verifyDeadline=()=>{
          if(windowMs!==undefined && remaining()<=0 && !control.signal.aborted)control.abort(dispatchTimeout());
          control.signal.throwIfAborted();
        };
        const read=()=>withTimeout(reader.read()`);
replace('const next=await read();if(next.done)break;pending=', 'const next=await read();verifyDeadline();if(next.done)break;pending=');
replace('const next=await read();if(next.done)break;bytes+=','const next=await read();verifyDeadline();if(next.done)break;bytes+=');
replace('if(data)budget.inspect(event,true);','if(data){enforceUsage(event.usage,prepared,target,services);budget.inspect(event,true);}');
replace('if(recovery)filterRecoveryChoices(value.choices);','enforceUsage(value.usage,prepared,target,services);if(recovery)filterRecoveryChoices(value.choices);');
replace('lastFailure=error;\n        if(sent && !control.signal.aborted)',
  `if(control.signal.aborted)throw control.signal.reason;
        lastFailure=error;
        if(sent && !control.signal.aborted)`);
replace("outcomeError=committed?fault(error.code==='gateway_auto_reasoning_only'?",
  `outcomeError=committed && !['gateway_auto_dispatch_timeout','gateway_auto_cancelled','gateway_auto_output_budget_exhausted'].includes(error.code)?fault(error.code==='gateway_auto_reasoning_only'?`);
const helper='decision-limits.mjs';
const files = {[router]:code,[helper]:await readFile(new URL(helper,import.meta.url),'utf8')};
await mkdir(output);
for (const [name,data] of Object.entries(files)) await writeFile(join(output,name),data,{flag:'wx'});
console.log(JSON.stringify({base,overlay:Object.fromEntries(Object.entries(files).map(([k,v])=>[k,sha(v)]))},null,2));
