"""Single execution boundary for local Nginx fixtures. Never run operational reloads here."""
import os
from pathlib import Path
import re
import stat
import sys

HOST_MARKERS = (
    '/usr/local/sbin/rdk-gateway-rollout',
    '/etc/nginx/conf.d/00-rdk-gateway-upstream.conf',
    '/etc/systemd/system/rdk-gateway-ecs.service',
    '/var/lib/rdk-gateway-ecs', '/opt/rdk-gateway-ecs', '/etc/d-obs.env',
)
TEMP_DIRS = {'client_body': 'body', 'proxy': 'proxy', 'fastcgi': 'fastcgi',
             'uwsgi': 'uwsgi', 'scgi': 'scgi'}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def preflight(binary):
    require(os.getuid() and os.geteuid(), 'root is not allowed')
    if sys.platform.startswith('linux'):
        caps = re.search(r'^CapEff:\s*(\w+)', Path('/proc/self/status').read_text(), re.M)
        require(caps and int(caps[1], 16) == 0, 'effective capabilities are not allowed')
    for marker in HOST_MARKERS:
        try:
            os.lstat(marker)
        except FileNotFoundError:
            continue
        raise ValueError('gateway or production service detected')
    nginx = Path(binary).resolve(strict=True)
    mode = nginx.stat().st_mode
    require(nginx.is_file() and os.access(nginx, os.X_OK) and not mode & (stat.S_ISUID | stat.S_ISGID),
            'expected an unprivileged executable')
    if hasattr(os, 'listxattr'):
        require('security.capability' not in os.listxattr(nginx), 'privileged binary')
    return nginx


def validate(prefix, filename):
    root = Path(prefix)
    require(root.parent.resolve(strict=True) == Path('/tmp').resolve(strict=True)
            and re.fullmatch(r'(gw-close|gw-proxy|rdk-lease)-[\w-]+', root.name),
            'expected a fresh test prefix')
    conf = root / filename
    require(filename in ('test.conf', 'fixture.conf'), 'unexpected config file')
    for path in (root, root / 'logs', conf):
        info = path.lstat()
        require(info.st_uid == os.geteuid() and not info.st_mode & 0o022
                and not stat.S_ISLNK(info.st_mode), 'unsafe owner or permissions')
    require(root.is_dir() and not root.stat().st_mode & 0o077 and (root / 'logs').is_dir(),
            'expected private test directories')
    require(conf.is_file() and conf.stat().st_nlink == 1, 'unsafe configuration')
    # Parse the small, unquoted fixture templates only. No live config includes.
    text = re.sub(r'#.*', '', conf.read_text()).replace('""', 'empty')
    text = text.replace('"$status $body_bytes_sent $upstream_status"', 'format')
    require(not any(c in text for c in ('"', "'", chr(92))), 'unexpected quoting')
    fields = {}
    for segment in re.split('[;{}]', text):
        words = segment.split()
        if words:
            fields.setdefault(words[0], []).append(words[1:])
    allowed = {'daemon', 'master_process', 'worker_processes', 'events', 'worker_connections',
               'http', 'server', 'listen', 'location', 'log_format', 'access_log', 'error_log',
               'pid', 'client_body_buffer_size', 'upstream', 'keepalive', 'map', 'map_hash_bucket_size', 'default',
               'empty', 'proxy_http_version', 'proxy_next_upstream', 'proxy_next_upstream_tries',
               'proxy_buffering', 'proxy_set_header', 'proxy_connect_timeout', 'proxy_pass',
               '/rdkstudio/gateway/v1/rsi/identity', '/rdkstudio/gateway/api/v1/rsi/identity',
               '~^/rdkstudio/gateway(?<rdk_gateway_forward_suffix>/.*)$'}
    allowed.update(k + '_temp_path' for k in TEMP_DIRS)
    require(not (set(fields) - allowed), 'foreign directive in fixture')
    for module, local in TEMP_DIRS.items():
        require(fields.get(module + '_temp_path') == [[local]], 'missing or unsafe ' + module + ' temp path')
    require(fields.get('daemon') == [['off']] and fields.get('master_process') == [['off']],
            'test process must stay in foreground')
    require(len(fields.get('listen', [])) == 1 and
            re.fullmatch(r'127\.0\.0\.1:[1-9][0-9]{0,4}', fields['listen'][0][0]),
            'fixture must listen on loopback')
    for server in fields.get('server', []):
        if server:
            require(re.fullmatch(r'127\.0\.0\.1:[1-9][0-9]{0,4}', server[0]) or
                    server[0] in ('unix:' + str(root / 'lookup.sock0'), 'unix:' + str(root / 'lookup.sock1')),
                    'foreign upstream')
    for args in fields.get('proxy_pass', []):
        require(args[0] in ('http://rdk_gateway', 'http://rdk_gateway_rsi', 'http://rdk_gateway_rsi/',
                            'http://$route', 'http://$rdk_gateway_dispatch$rdk_gateway_forward_uri') or
                re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}', args[0]), 'foreign proxy')
    for key, allowed in (('pid', ('logs/test.pid', 'logs/isolated.pid')),
                         ('error_log', ('logs/test.log', 'logs/error.log')),
                         ('access_log', ('off', 'logs/a.log'))):
        require(len(fields.get(key, [])) == 1 and fields[key][0][0] in allowed,
                'unsafe ' + key)
    for path in [root / name for name in TEMP_DIRS.values()] + list((root / 'logs').iterdir()):
        try:
            info = path.lstat()
        except FileNotFoundError:
            continue
        require(info.st_uid == os.geteuid() and
                (stat.S_ISDIR(info.st_mode) if path.parent == root else
                 stat.S_ISREG(info.st_mode) and info.st_nlink == 1), 'unsafe fixture storage')
    return root.resolve(strict=True)


def main(args):
    action, binary, *rest = args
    nginx = preflight(binary)
    if action == 'preflight':
        print(sys.executable)
        return
    require(action in ('check', 'run'), 'unknown action')
    prefix, filename = rest
    root = validate(prefix, filename)
    os.umask(0o077)
    os.chdir(root)
    argv = [str(nginx), '-p', str(root) + '/', '-c', filename]
    # Recheck for each invocation. exec keeps the child PID for normal cleanup.
    os.execve(nginx, argv + (['-t'] if action == 'check' else []),
              {'PATH': os.defpath, 'HOME': str(root), 'TMPDIR': str(root)})


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except (OSError, ValueError, IndexError) as exc:
        sys.exit('Nginx fixture refused: ' + str(exc))
