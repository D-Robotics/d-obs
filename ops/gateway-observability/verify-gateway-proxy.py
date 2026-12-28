"""Isolated loopback test. Pass the path of an nginx 1.18.0 executable."""
import http.client, http.server, json, os, pathlib, socket, subprocess, sys, tempfile, threading, time
from contextlib import ExitStack

nginx=str(pathlib.Path(sys.argv[1]).resolve())
guard=[sys.executable,'-IB',str(pathlib.Path(__file__).resolve().with_name('nginx-fixture.py'))]
subprocess.run(guard+['preflight',nginx],check=True,stdout=subprocess.DEVNULL)
os.umask(0o077)
before='error timeout http_502 http_503 http_504 non_idempotent'
exact='error timeout http_503 http_504 non_idempotent'
after='error timeout'
def endpoint():
    s=socket.socket()
    s.bind(('127.0.0.1',0))
    return s
def run(policy,status):
    calls=[]
    received=[]
    class Fake(http.server.BaseHTTPRequestHandler):
        def log_message(self,*args): pass
        def do_POST(self):
            body=self.rfile.read(int(self.headers.get('Content-Length','0')))
            if self.path=='/healthy': received.append(len(body))
            calls.append((self.server.lane,self.path))
            code=status if self.path=='/glm' else 200
            self.send_response(code)
            if code==503:self.send_header('Retry-After','300')
            self.send_header('Content-Length','0')
            self.end_headers()
    with ExitStack() as stack:
        tmp=pathlib.Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='gw-proxy-',dir='/tmp')))
        (tmp/'logs').mkdir()
        ports=[]
        for lane in ['primary','standby']:
            if status==0 and lane=='primary':
                s=stack.enter_context(endpoint())
                ports.append(s.getsockname()[1])
                continue
            h=stack.enter_context(http.server.ThreadingHTTPServer(('127.0.0.1',0),Fake))
            ports.append(h.server_port)
            h.lane=lane
            threading.Thread(target=lambda server=h:server.serve_forever(0.025),daemon=True).start()
            stack.callback(h.shutdown)
        with endpoint() as s: port=s.getsockname()[1]
        cfg=f"""
daemon off;
master_process off;
worker_processes 1;
pid logs/isolated.pid;
error_log logs/error.log info;
events {{ worker_connections 64; }}
http {{
    access_log off;
    client_body_buffer_size 1k;
    # Override every compiled-in absolute nginx temp path, including during -t.
    client_body_temp_path body;
    proxy_temp_path proxy;
    fastcgi_temp_path fastcgi;
    uwsgi_temp_path uwsgi;
    scgi_temp_path scgi;
    upstream rdk_gateway {{
        server 127.0.0.1:{ports[0]} max_fails=1 fail_timeout=5s;
        server 127.0.0.1:{ports[1]} backup;
        keepalive 32;
    }}
    server {{
        listen 127.0.0.1:{port};
        location / {{
            proxy_http_version 1.1;
            proxy_connect_timeout 2s;
            proxy_next_upstream {policy};
            proxy_next_upstream_tries 2;
            proxy_buffering off;
            proxy_pass http://rdk_gateway;
        }}
    }}
}}
"""
        (tmp/'test.conf').write_text(cfg)
        args=[nginx,str(tmp),'test.conf']
        subprocess.run(guard+['check',*args],check=True,timeout=10,stdout=subprocess.DEVNULL)
        proc=subprocess.Popen(guard+['run',*args],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        try:
            for i in range(100):
                if proc.poll() is not None:raise RuntimeError(proc.stderr.read())
                try:
                    socket.create_connection(('127.0.0.1',port),timeout=.2).close()
                    break
                except OSError:time.sleep(.015)
            def post(path):
                c=http.client.HTTPConnection('127.0.0.1',port,timeout=3)
                # Force temporary body buffering on a successful synthetic request.
                c.request('POST',path,b' '*65536+b'{}' if path=='/healthy' else b'{}')
                r=c.getresponse()
                r.read()
                c.close()
                return r.status,r.getheader('Retry-After')
            first=post('/glm') if status else None
            second=post('/glm') if status else None
            healthy=post('/healthy')
            result=dict(policy=policy,modelStatus=status or 'primary connection refused',
                first=first,second=second,healthy=healthy,calls=calls,healthyBytes=received,
                noLive='no live upstreams' in (tmp/'logs/error.log').read_text())
            print(json.dumps(result),flush=True)
            if status==0 or policy==after:
                assert received==[65538], 'large request must reach exactly one upstream intact'
            if status==0:
                assert healthy[0]==200 and calls==[('standby','/healthy')]
            elif policy==after:
                assert first[0]==second[0]==status and healthy[0]==200 and not result['noLive']
                assert calls==[('primary','/glm'),('primary','/glm'),('primary','/healthy')]
                if status==503:assert first[1]==second[1]=='300'
            else:
                assert len([x for x in calls if x[1]=='/glm'])==3
                assert second[0]==healthy[0]==502 and result['noLive']
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=3)
            proc.stderr.close()
for mode in (before,exact,after):
    for status in (503,504,502,0):
        if mode==exact and status in (502,0):continue
        run(mode,status)
