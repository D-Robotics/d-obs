"""Owned standalone main + real HTTP SSO fixture; no production identity/database."""
import argparse,hashlib,json,os,secrets,shutil,socket,subprocess,sys,threading,time,urllib.request
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path

parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--workspace',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
root=args.workspace.resolve();out=args.out.resolve()
assert json.loads((root/'package.json').read_text())['name']=='rdk-d-obs'
assert shutil.disk_usage(root).free>180*1024*1024
out.mkdir(parents=True,exist_ok=False)
private=Path.home()/'.local/state'/('d-obs-sso-logout-'+secrets.token_hex(8));private.mkdir(parents=True,mode=0o700,exist_ok=False)
password=secrets.token_hex(24);p=private/'password';p.write_text(password);p.chmod(0o600)
state={'failLogout':False,'sessions':{},'clouds':{},'calls':[]};lock=threading.Lock()
user={'id':'synthetic-sso-admin','name':'隔离退出验收账号','email':'fixture@example.invalid'}
report={'status':'starting','scope':'actual standalone main and browser; synthetic HTTP SSO upstream, no production SSO, no database/hardware/model','restarts':[],'sources':{n:hashlib.sha256((root/n).read_bytes()).hexdigest()for n in ['server/main.ts','server/monitoring/sso-relay.ts','server/monitoring/observability-routes.ts','server/monitoring/observability-page-script-a.ts','server/monitoring/observability-page-ui.ts']}}
web=None;web_log=None
def save():
    report['upstreamCalls']=state['calls'];(out/'runtime.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*_):pass
    def send(self,status,body,cookies=()):
        self.send_response(status);self.send_header('content-type','application/json');self.send_header('cache-control','no-store')
        for cookie in cookies:self.send_header('set-cookie',cookie)
        self.end_headers();self.wfile.write(json.dumps(body).encode())
    def identities(self):
        cookies=dict(x.strip().split('=',1)for x in self.headers.get('cookie','').split(';')if '='in x)
        candidates=[self.headers.get('x-rdk-sso-session',''),cookies.get('rdk_sso_session',''),self.headers.get('x-rdk-sso-session-cloud',''),state['clouds'].get(cookies.get('rdk_sso_web_session',''),'')]
        return [x for x in candidates if x]
    def do_GET(self):
        with lock:
            ids=self.identities();active=next((x for x in ids if state['sessions'].get(x)),None)
            state['calls'].append({'operation':'me','authenticated':bool(active)});save()
            if self.path=='/api/sso/me':self.send(200,{'user':user if active else None,**({'sessionId':active}if active else {})})
            else:self.send(404,{'ok':False})
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers.get('content-length',0)))or b'{}')
        with lock:
            if self.path=='/api/sso/direct/login':
                if body.get('userName')!='logout-fixture' or body.get('password')!=password:
                    state['calls'].append({'operation':'login','status':401});save();self.send(401,{'ok':False,'error':'invalid_fixture_credentials'});return
                sid=secrets.token_hex(32);cloud='synthetic-cloud-'+secrets.token_hex(16);state['sessions'][sid]=True;state['clouds'][cloud]=sid
                state['calls'].append({'operation':'login','status':200});save()
                self.send(200,{'ok':True,'user':user,'sessionId':sid},[f'rdk_sso_session={sid}; Path=/; HttpOnly; SameSite=Lax',f'rdk_sso_web_session={cloud}; Path=/; HttpOnly; SameSite=Lax']);return
            if self.path=='/api/sso/logout':
                status=503 if state['failLogout']else 200;state['calls'].append({'operation':'logout','status':status,'hasSessionHeader':bool(self.headers.get('x-rdk-sso-session')),'hasCookie':bool(self.headers.get('cookie'))});save()
                if status==503:self.send(status,{'ok':False,'error':'synthetic_upstream_unavailable'});return
                for sid in self.identities():state['sessions'][sid]=False
                self.send(200,{'ok':True},['rdk_sso_session=; Path=/; HttpOnly; Max-Age=0','rdk_sso_web_session=; Path=/; HttpOnly; Max-Age=0']);return
            self.send(404,{'ok':False})
upstream=ThreadingHTTPServer(('127.0.0.1',0),Handler)
thread=threading.Thread(target=upstream.serve_forever,daemon=True);thread.start()
with socket.socket()as s:s.bind(('127.0.0.1',0));webport=s.getsockname()[1]
env={k:os.environ[k]for k in ['PATH','HOME','TMPDIR','LANG','LC_ALL','TERM','USER','LOGNAME','SHELL']if k in os.environ}
env.update(NODE_ENV='test',PORT=str(webport),RDK_OBSERVABILITY_HOST='127.0.0.1',RDK_SSO_RELAY_BASE_URL='http://127.0.0.1:'+str(upstream.server_port),RDK_FLYWHEEL_ADMIN_USER_IDS=user['id'])
for name,child in [('RDK_PLUGIN_STATE_DIR','plugins'),('RDK_COLLECTION_WORKSPACE_STATE_DIR','collection'),('RDK_DATA_CENTER_STATE_DIR','data-center'),('RDK_VISION_STATE_DIR','vision'),('RDK_SSH_LOG_STATE_DIR','ssh'),('RDK_ALERT_CONFIG_PATH','alerts.json'),('RDK_ALERT_STATE_PATH','alert-state.json')]:env[name]=str(private/child)
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def start():
    global web,web_log
    web_log=(private/'web.log').open('a');os.chmod(private/'web.log',0o600)
    web=subprocess.Popen(['node','--import',str(root/'node_modules/tsx/dist/loader.mjs'),str(root/'server/main.ts')],cwd=private,env=env,stdout=web_log,stderr=subprocess.STDOUT)
    deadline=time.monotonic()+30
    while time.monotonic()<deadline:
        if web.poll()is not None:raise RuntimeError('owned_main_exited')
        try:
            with opener.open('http://127.0.0.1:'+str(webport)+'/healthz',timeout=1)as r:
                if r.status==200:break
        except OSError:time.sleep(.1)
    else:raise RuntimeError('owned_main_not_ready')
    report.update(status='ready_for_browser',webPort=webport,webPid=web.pid);save()
def stop():
    global web_log
    if web and web.poll()is None:
        web.terminate()
        try:web.wait(timeout=15)
        except subprocess.TimeoutExpired:web.kill();web.wait();report['forcedCleanup']=True
    if web_log:web_log.close();web_log=None
try:
    assert shutil.disk_usage(root).free>180*1024*1024
    start();print(json.dumps({'status':'ready_for_browser','url':'http://127.0.0.1:'+str(webport)+'/ops-observability','pid':web.pid,'credentialFile':str(private/'password')}),flush=True)
    for line in sys.stdin:
        command=line.strip()
        if command=='fail_logout':state['failLogout']=True
        elif command=='allow_logout':state['failLogout']=False
        elif command=='snapshot':pass
        elif command=='restart':
            old=web.pid;stop();start();report['restarts'].append({'oldPid':old,'newPid':web.pid,'sameSyntheticUpstream':True})
        elif command=='stop':report['status']='completed_browser_observation';break
        else:raise ValueError('unknown_observation_command')
        save();print(json.dumps({'command':command,'status':report['status'],'activeSyntheticSessions':sum(bool(x)for x in state['sessions'].values()),'upstreamCalls':state['calls']}),flush=True)
    else:report['status']='incomplete_input_closed'
finally:
    stop();upstream.shutdown();upstream.server_close();thread.join(timeout=5)
    if (private/'web.log').exists():
        text=(private/'web.log').read_text()
        for value in [password,*state['sessions'],*state['clouds']]:text=text.replace(value,'[REDACTED_FIXTURE_CREDENTIAL]')
        (out/'web.log').write_text(text)
    shutil.rmtree(private);report['privateStateRemoved']=True;report['upstreamStopped']=True;save()
    print(json.dumps({'status':report['status'],'privateStateRemoved':True,'upstreamStopped':True}),flush=True)
