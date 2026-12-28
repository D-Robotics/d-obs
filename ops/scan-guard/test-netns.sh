#!/bin/bash
# Run exclusively in a fresh network namespace. Never touches the caller's rules.
set -euo pipefail
if [[ -z "${GUARD_PARENT:-}" ]];then
  export GUARD_PARENT=$(readlink /proc/self/ns/net)
  exec unshare -n -- bash "$0"
fi
test "$(readlink /proc/self/ns/net)" != "$GUARD_PARENT"
test "$(readlink /proc/self/ns/net)" != "$(readlink /proc/1/ns/net)"
test -z "$(nft list tables)"
test "$(ip -o link show |wc -l)" = 1
cd "$(dirname "$0")"
nft -f guard.nft
unshare -n -- sleep 45 &
client=$!
trap 'kill "$client" "${server:-}" 2>/dev/null || true' EXIT
sleep .2
test "$(readlink /proc/$client/ns/net)" != "$(readlink /proc/self/ns/net)"
ip link add dtest type veth peer name ctest
ip link set ctest netns "$client"
ip addr add 192.0.2.1/24 dev dtest
ip link set dtest up
peer(){ nsenter -t "$client" -n -- "$@"; }
peer ip link set ctest up
peer ip addr add 192.0.2.11/24 dev ctest
peer ip addr add 192.0.2.12/24 dev ctest
python3 - <<'PY' &
from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler
import threading
class Echo(BaseHTTPRequestHandler):
 def handle(self):
  while self.connection.recv(1): self.connection.sendall(b'Y')
for port in (80,443,2222):
 threading.Thread(target=ThreadingHTTPServer(('192.0.2.1',port),Echo).serve_forever).start()
PY
server=$!
sleep .4
probe(){
 peer python3 - "$1" <<'PY'
import socket,sys
for addr in ('192.0.2.11','192.0.2.12'):
 for port in (80,443,2222):
  deny=sys.argv[1]=='blocked' and addr.endswith('.11') and port!=2222
  try:
   with socket.create_connection(('192.0.2.1',port),timeout=.45,source_address=(addr,0)) as s:
    s.sendall(b'X')
    if s.recv(1)!=b'Y' or deny: raise RuntimeError('unexpected access')
  except TimeoutError:
   if not deny: raise
print(sys.argv[1], '6 checks passed')
PY
}
probe before
peer python3 - <<'PY' &
import socket,time
with socket.create_connection(('192.0.2.1',443),timeout=2,source_address=('192.0.2.11',0)) as s:
 for n in range(20):
  s.sendall(b'X')
  if s.recv(1)!=b'Y': raise RuntimeError('existing session lost')
  time.sleep(.12)
print('existing session survived')
PY
established=$!
sleep .3
node --input-type=module <<'NODE'
import {nftFirewall} from '../../dist/server/monitoring/scan-guard-executor.js';
const fw=nftFirewall();
if(fw.list().size)throw Error('not empty');
fw.add('192.0.2.11');
if(!(fw.list().get('192.0.2.11')>=1795))throw Error('no ttl');
NODE
probe blocked
wait "$established"
nft delete element ip dobs_scan_guard temporary '{ 192.0.2.11 }'
probe released
nft create element ip dobs_scan_guard temporary '{ 192.0.2.11 timeout 3s }'
probe blocked
sleep 3.2
probe expired
nft list chain ip dobs_scan_guard web_input |grep 'counter packets'
