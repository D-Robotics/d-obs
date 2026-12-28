// Only lease-bound traffic from the private Nginx upstream. Never retry a request.
import {DatabaseSync} from 'node:sqlite';
import {createHash, randomUUID} from 'node:crypto';
import {chmodSync, renameSync, writeFileSync, rmSync, statSync} from 'node:fs';
import {createServer, request} from 'node:http';
import {pipeline} from 'node:stream';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const ttl=1800000, opaque=/^[a-f0-9]{64}$/, runRE=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const hash=s=>createHash('sha256').update(s).digest('hex');
const leaseHeader='x-rdk-rsi-lease', recoverHeader='x-rdk-auto-recovery';
const lanes=['a','b'];
const valid=s=>{ if (!lanes.includes(s)) throw Error('bad lane'); return s; };
function transaction(db,fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result=fn(); db.exec('COMMIT'); return result; }
  catch(e) { try {db.exec('ROLLBACK');} catch {} throw e; }
}
export function openDirectory(file,initialize=false) {
  const db=new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=300; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');
  if(initialize) db.exec('PRAGMA journal_mode=WAL;'+
    'CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY CHECK(id=1),lane TEXT NOT NULL,legacy_until INTEGER NOT NULL,generation INTEGER NOT NULL);'+
    "INSERT OR IGNORE INTO config VALUES(1,'a',0,0);"+
    'CREATE TABLE IF NOT EXISTS pins(kind TEXT,ref TEXT,lane TEXT NOT NULL,until INTEGER NOT NULL,owner TEXT,PRIMARY KEY(kind,ref));'+
    'CREATE INDEX IF NOT EXISTS expiry ON pins(until);'+
    'CREATE TABLE IF NOT EXISTS pending(id TEXT PRIMARY KEY,lane TEXT NOT NULL,run TEXT,owner TEXT,kind TEXT,until INTEGER NOT NULL);');
  return db;
}
export function createRouter({db,ports,heartbeat,now=Date.now}) {
  const active={a:0,b:0};
  const stats={served:{a:0,b:0},failures:0,cacheHits:0,upstreamErrors:0,issued:0};
  const cache=new Map();
  let stopped=false, lastError=0;
  const query=(sql,...args)=>db.prepare(sql).get(...args);
  const update=(sql,...args)=>db.prepare(sql).run(...args);
  const config=()=>{
    const c=query('SELECT * FROM config WHERE id=1');
    valid(c.lane);
    if(!Number.isSafeInteger(c.legacy_until)||c.legacy_until<=0)throw Error('not bootstrapped');
    return c;
  };
  function failed() { stats.failures++; lastError=now(); }
  function refresh() {
    let state;
    try {
      state=config();
      const rows=db.prepare("SELECT ref,lane,until FROM pins WHERE kind='lease' AND until>? LIMIT 8193").all(now());
      if(rows.length>8192) throw Error('capacity');
      for(const row of rows) {valid(row.lane);cache.set(row.ref,row);}
      for(const [ref,row] of cache) if(row.until<=now()) cache.delete(ref);
      if(cache.size>8192) cache.clear();
    } catch {failed();state=null;}
    if(heartbeat) {
      try {
        writeFileSync(heartbeat+'.tmp',JSON.stringify({at:now(),pid:process.pid,active,stats,lastError,state}),{mode:0o600});
        renameSync(heartbeat+'.tmp',heartbeat);
      } catch {failed();}
    }
  }
  refresh();
  const timer=setInterval(refresh,1000);
  timer.unref();
  const pin=(kind,ref)=>ref && query('SELECT lane,until FROM pins WHERE kind=? AND ref=? AND until>?',kind,ref,now());
  function register(kind,ref,lane,until,owner) {
    const prior=pin(kind,ref);
    if(prior && prior.lane!==lane) throw Error('routing conflict');
    update('INSERT OR REPLACE INTO pins VALUES(?,?,?,?,?)',kind,ref,valid(lane),until,owner);
  }
  function chatLane(token) {
    const ref=opaque.test(token)?hash(token):null;
    try {
      const c=config(), p=pin('lease',ref);
      if(p) {
        if(cache.size<8192) cache.set(ref,p);
        return valid(p.lane);
      }
      // All tokens predating the fence were issued by A. No fallback POST.
      return now()<c.legacy_until?'a':c.lane;
    } catch(e) {
      failed();
      const p=ref && cache.get(ref);
      if(p && p.until>now()) {stats.cacheHits++;return valid(p.lane);}
      throw e;
    }
  }
  function reserve(req,url) {
    const id=randomUUID(), value=url.searchParams.get('run_id');
    const auto=url.searchParams.has('auto_routing');
    const owner=hash((req.headers.authorization||'').replace(/^Bearer\s+/i,'').trim());
    const run=auto && value && runRE.test(value)?hash(owner+hash(value).slice(0,16)):null;
    const recovery=req.headers[recoverHeader];
    return transaction(db,()=>{
      const c=config(), t=now();
      update('DELETE FROM pins WHERE until<=?',t);
      update('DELETE FROM pending WHERE until<=?',t);
      const current=pin('run',run) || (run && query('SELECT lane FROM pending WHERE run=? LIMIT 1',run));
      const parent=opaque.test(recovery||'') && pin('recovery',hash(recovery));
      const lane=valid(recovery ? parent?.lane??(t<c.legacy_until?'a':c.lane) : current?.lane??c.lane);
      if(query('SELECT count(*) AS n FROM pending').n>=256) throw Error('admissions busy');
      const kind=auto?'run':'v1';
      const total=query("SELECT count(*) AS n FROM pins WHERE kind=?",kind).n;
      const owned=query("SELECT count(*) AS n FROM pins WHERE kind=? AND owner=?",kind,owner).n;
      const inflight=query('SELECT count(*) AS n FROM pending WHERE kind=? AND owner=?',kind,owner).n;
      if(!current && (total>=2048 || owned+inflight>=(auto?128:8))) return {limited:true,auto};
      update('INSERT INTO pending VALUES(?,?,?,?,?,?)',id,lane,run,owner,kind,t+60000);
      return {id,run,owner,lane,auto};
    });
  }
  function complete(ticket,data) {
    const {id,run,owner,lane,auto}=ticket;
    const {id:token,expiresAt:until}=data.lease;
    if(!opaque.test(token)||!Number.isSafeInteger(until)||until<=now()||until>now()+ttl+1000||
       (auto?(data.version!==2||!run):data.version!==1)) throw Error('invalid admission');
    const ref=hash(token);
    transaction(db,()=>{
      if(!query('SELECT id FROM pending WHERE id=? AND until>?',id,now())) throw Error('lost reservation');
      register('lease',ref,lane,until,owner);
      register(auto?'run':'v1',auto?run:ref,lane,until,owner);
      update('DELETE FROM pending WHERE id=?',id);
    });
    cache.set(ref,{lane,until});
    stats.issued++;
  }
  const server=createServer({requestTimeout:65000,headersTimeout:15000},(req,res)=>{
    let lane,ticket,up,reply,finished=false;
    const error=(status=503,code='gateway_lease_route_unavailable')=>{
      if(res.destroyed||res.writableEnded)return;
      if(res.headersSent) {res.destroy();return;}
      res.writeHead(status,{'content-type':'application/json','cache-control':'no-store',
        'access-control-allow-origin':'*',...(status===503||status===429?{'retry-after':'2'}:{})});
      res.end(JSON.stringify({error:{code,status,source:'gateway',retryable:false,message:'Lease route unavailable'}}));
    };
    const cleanup=()=>{
      if(finished)return;
      finished=true;
      if(lane)active[lane]--;
      if(ticket?.id && !ticket.committed && reply && reply.statusCode!==200) {
        try{update('DELETE FROM pending WHERE id=?',ticket.id);}catch{failed();}
      }
      if(!res.writableFinished){up?.destroy();reply?.destroy();}
    };
    res.once('close',cleanup);
    try {
      if(stopped) return error();
      const url=new URL(req.url,'http://localhost');
      const identity=url.pathname==='/v1/rsi/identity';
      const supported=['/v1/rsi/identity','/v1/chat/completions','/api/v1/rsi/identity','/api/v1/chat/completions'];
      if(!supported.includes(url.pathname)||req.url.split('?')[0]!==url.pathname) return error(404,'gateway_route_not_found');
      if(identity && req.method==='GET' && req.headers.authorization) {
        ticket=reserve(req,url);
        if(ticket.limited)return error(429,ticket.auto?'gateway_auto_capacity_exceeded':'gateway_rsi_capacity_exceeded');
        lane=ticket.lane;
      } else if (req.method==='POST' && url.pathname==='/v1/chat/completions') {
        lane=chatLane(req.headers[leaseHeader]);
      } else lane=valid(config().lane);
      active[lane]++; stats.served[lane]++;
      const headers={...req.headers};
      for(const field of ['connection','proxy-connection','upgrade','keep-alive','te','trailer','transfer-encoding','expect'])delete headers[field];
      up=request({hostname:'127.0.0.1',port:ports[lane],method:req.method,path:req.url,headers,agent:false},async response=>{
        reply=response;
        response.on('error',()=>error());
        try {
          const out={...response.headers};
          for(const field of ['connection','keep-alive','transfer-encoding','trailer','upgrade']) delete out[field];
          if(ticket && response.statusCode===200) {
            const parts=[]; let bytes=0;
            for await(const chunk of response) {
              if((bytes+=chunk.length)>1048576)throw Error('admission too large');
              parts.push(chunk);
            }
            const body=Buffer.concat(parts);
            complete(ticket,JSON.parse(body.toString()));
            ticket.committed=true;
            res.writeHead(200,out);res.end(body);return;
          }
          if(opaque.test(out[recoverHeader]||'')) {
            // An optional recovery must never turn an already dispatched chat into a retry.
            try { register('recovery',hash(out[recoverHeader]),lane,now()+20000,null); }
            catch {failed();delete out[recoverHeader];}
          }
          res.writeHead(response.statusCode,out);
          pipeline(response,res,()=>{});
        } catch {failed();response.destroy();error();}
      });
      up.on('error',()=>{stats.upstreamErrors++;error();});
      up.setTimeout(ticket?10000:3600000,()=>up.destroy());
      req.on('error',()=>up.destroy());
      req.pipe(up);
    } catch {failed();up?.destroy();error();}
  });
  server.keepAliveTimeout=65000;
  server.on('close',()=>clearInterval(timer));
  return {server,stats,active,refresh,drain(){stopped=true;server.close();}};
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const slot=process.argv[2];
  if(!['1','2'].includes(slot)) throw Error('invalid slot');
  process.umask(0o077);
  const dir=process.env.STATE_DIRECTORY, run=process.env.RUNTIME_DIRECTORY;
  const file=join(dir,'routes.db'), socket=join(run,slot+'.sock');
  if(slot==='1' && process.argv[3]==='init') {openDirectory(file,true).close();process.exit(0);}
  if(!statSync(file).isFile()) throw Error('missing route directory');
  const db=openDirectory(file);
  const router=createRouter({db,ports:{a:3110,b:3111},heartbeat:join(run,slot+'.json')});
  rmSync(socket,{force:true});
  router.server.listen(socket,()=>chmodSync(socket,0o660));
  process.on('SIGTERM',()=>router.drain());
}
