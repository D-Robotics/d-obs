"""Offline gateway proxy, lease and cancellation regression runner."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('release', type=Path, help='Unpacked candidate with disconnect handling')
    parser.add_argument('nginx', type=Path, help='Local HTTP/2 capable Nginx')
    parser.add_argument('--before', type=Path, help='Optional old build for reproducing the duplicate alert')
    parser.add_argument('--map-snapshot', type=Path, help='Optional frozen original lease map')
    opts = parser.parse_args()
    nginx = opts.nginx.resolve(strict=True)
    python = [sys.executable, '-IB']
    # Reject privileged execution and production hosts before setting up any servers.
    subprocess.run(python + [HERE/'nginx-fixture.py', 'preflight', nginx],
                   stdout=subprocess.DEVNULL, check=True)
    node = shutil.which('node')
    if not node:
        sys.exit('Node is required')
    js = [node, '--no-warnings']
    release = opts.release.resolve(strict=True)
    tasks = [python + [HERE/'test-nginx-fixture.py'],
             python + [HERE/'verify-gateway-proxy.py', nginx],
             js + [HERE/'verify-lease-drain.mjs', release, nginx] +
             ([opts.map_snapshot.resolve(strict=True)] if opts.map_snapshot else [])]
    if opts.before:
        tasks.append(js + [HERE/'verify-client-close.mjs', opts.before.resolve(strict=True), nginx, 'baseline'])
    tasks.append(js + [HERE/'verify-client-close.mjs', release, nginx, 'candidate'])
    for task in tasks:
        subprocess.run(task, check=True, env={'PATH': os.path.dirname(sys.executable)+':'+os.defpath})
    print('PASS offline gateway release checks')


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as exc:
        sys.exit(exc.returncode or 1)
