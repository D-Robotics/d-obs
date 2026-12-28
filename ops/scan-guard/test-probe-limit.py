"""Exercise only a disposable local Nginx and static dummy files. No host config or reload."""
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
NGINX = os.environ.get("NGINX_BIN", "nginx")


def exercise(trusted):
    with tempfile.TemporaryDirectory(prefix="probe-limit-") as temp:
        root = Path(temp)
        (root / "logs").mkdir()
        (root / "dobs-probe-trusted.geo").write_text("127.0.0.1/32 1;\n" if trusted else "192.0.2.0/24 1;\n")
        for name in ("probe-http.conf", "probe-limit.conf"):
            (root / name).write_bytes((HERE / name).read_bytes())
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        (root / "nginx.conf").write_text(f"""
daemon off;
master_process off;
error_log logs/error.log crit;
events {{ worker_connections 64; }}
http {{
    include probe-http.conf;
    access_log logs/access.log combined;
    server {{
        listen 127.0.0.1:{port};
        include probe-limit.conf;
        location / {{ root public; try_files /ok =404; }}
    }}
}}
""")
        (root / "public").mkdir()
        (root / "public/ok").write_text("local")
        args = [NGINX, "-p", temp + "/", "-c", "nginx.conf"]
        subprocess.run(args + ["-t"], check=True)
        proc = subprocess.Popen(args)
        try:
            http = HTTPConnection("127.0.0.1", port, timeout=3)
            for _ in range(100):
                if proc.poll() is not None:
                    raise RuntimeError("temporary Nginx exited")
                try:
                    http.connect()
                    break
                except ConnectionRefusedError:
                    time.sleep(0.02)
            else:
                raise RuntimeError("temporary Nginx not ready")

            def get(path):
                http.request("GET", path)
                res = http.getresponse()
                res.read()
                return res.status

            business = ["/", "/app/login", "/rdkstudio/", "/rdkstudio/api/tasks",
                        "/assets/workbench.js", "/app/?next=/actuator/health", "/actuator-docs"]
            probes = ["/actuator/health", "/cgi-bin/", "/wp-login.php"]
            codes = []
            for index in range(36):
                codes.append(get(probes[index % len(probes)]))
                assert get(business[index % len(business)]) == 200
            assert codes[:6] == [200] * 6
            assert set(codes) == ({200} if trusted else {200, 429})
            time.sleep(1.1)
            assert get(probes[0]) == 200
            http.close()
            print(json.dumps(dict(trusted=trusted, limited=codes.count(429), normal=36, recovered=True)))
        finally:
            proc.terminate()
            proc.wait(timeout=5)
        log = (root / "logs/access.log").read_text()
        assert len(log.splitlines()) == 73 and log.count('" 429 ') == codes.count(429)
        if not trusted and os.environ.get("PROBE_TEST_LOG"):
            Path(os.environ["PROBE_TEST_LOG"]).write_text(log)


if __name__ == "__main__":
    exercise(False)
    exercise(True)
